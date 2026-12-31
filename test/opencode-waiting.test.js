// bun test: an OpenCode session while many prompts wait (issue #952). OpenCode 1.x writes a
// prompt's row as soon as it is sent, so behind a running turn there can be any number of them,
// and none counts as settled: a read has to give them all, or the newest are never seen. A
// synthetic database in the shape OpenCode 1.x writes, read by core/opencode.sh through the
// panes' read loop and through the session server.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChunk } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { refBuild } from "./server-harness.js";

// Every test here starts programs (sh and sqlite3 for each read).
setDefaultTimeout(TEST_LIMIT_MS);

const script = join(import.meta.dir, "../mods/agent-threads/core/opencode.sh");
const SID = "ses_0001waiting";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// A session of settled finished turns, one running and waiting prompts behind it, each prompt's
// text made longer by pad characters.
function session({ settled = 4, waiting = 55, pad = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "threads-oc-waiting-"));
  dirs.push(dir);
  const o = { path: join(dir, "opencode.db"), n: 0, pad };
  o.db = new Database(o.path);
  o.db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  o.db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  o.db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  o.db.run("insert into session values (?, null, '/w/shop', 'Checkout', ?, ?, null)", [SID, T0, T0]);
  o.db.transaction(() => {
    for (let i = 0; i < settled; i++) { ask(o); reply(o, i, true); }
    ask(o);
    reply(o, settled, false);
    for (let i = 0; i < waiting; i++) ask(o);
  })();
  return o;
}
const id = (kind, i) => `${kind}_${String(i).padStart(4, "0")}`;
const put = (o, key, t, data, text) => {
  o.db.run("insert or replace into message values (?, ?, ?, ?)", [key, SID, T0 + t, JSON.stringify(data)]);
  o.db.run("insert or replace into part values (?, ?, ?, ?)", [`prt_${key}`, key, SID, JSON.stringify({ type: "text", text })]);
};
const ask = (o) => { put(o, id("msg_u", o.n), o.n * 1000, { role: "user" }, `Prompt ${o.n}${" ".repeat(o.pad)}.`); o.n++; };
const reply = (o, i, done) => put(o, id("msg_v", i), i * 1000 + 1, { role: "assistant", parentID: id("msg_u", i), time: { created: T0 + i * 1000 + 1, ...(done ? { completed: T0 + i * 1000 + 500 } : {}) }, ...(done ? { finish: "stop" } : {}) }, `Reply ${i}.`);
const built = (o) => refBuild(`${o.path}#${SID}`, "opencode", { db: o.path, oid: SID });
const prompts = (n) => Array.from({ length: n }, (_, i) => `Prompt ${i}`);
const shown = (turns) => turns.map((t) => t.prompt.replace(/\s*\.$/, ""));
const read = (o, off, max, limit) => execFileSync("sh", [script, "read", o.path, SID, String(off), String(max), ...(limit ? [String(limit)] : [])], { encoding: "utf8" });
const asked = (out) => parseChunk(out).events.filter((e) => e.k === "p").length;

test("every prompt waiting behind a running turn is read, the newest last", () => {
  for (const [settled, waiting] of [[4, 55], [0, 40], [4, 39], [4, 40], [45, 200]]) {
    const s = built(session({ settled, waiting }));
    expect([settled, waiting, s.offset, s.size]).toEqual([settled, waiting, settled, settled + 1 + waiting]);
    expect(shown(s.turns)).toEqual(prompts(settled + 1 + waiting));
  }
});

test("once the running turn ends the same prompts are there, each once", () => {
  const o = session();
  expect(built(o).turns.length).toBe(60);
  reply(o, 4, true);
  reply(o, 5, false);
  ask(o);
  const s = built(o);
  expect(s.offset).toBe(5);
  expect(shown(s.turns)).toEqual(prompts(61));
});

test("a read of many waiting prompts stays under its byte limit, and gives no fewer than before", () => {
  const o = session({ waiting: 300, pad: 1000 });
  const all = Buffer.byteLength(read(o, 4, 2 << 20));
  expect(asked(read(o, 4, 2 << 20))).toBe(301);
  const limit = Math.floor(all / 2);
  const out = read(o, 4, 2 << 20, limit);
  expect(Buffer.byteLength(out)).toBeLessThanOrEqual(limit);
  expect(asked(out)).toBeGreaterThanOrEqual(75);
  // No room for more than the first 40: those 40 are given.
  expect(asked(read(o, 4, 2 << 20, Math.floor(all / 6)))).toBe(40);
});

test("a caller that asks for a few prompts gets no more than those", () => {
  const o = session();
  expect(asked(read(o, 4, 4))).toBe(4);
  expect(asked(read(o, 4, 40))).toBe(40);
  expect(asked(read(o, 4, 50))).toBe(50);
});

test("the session is read a second time only when more than 40 are left", () => {
  // sqlite3 behind a script that notes each call, on a PATH of its own.
  const bin = mkdtempSync(join(tmpdir(), "threads-oc-waiting-bin-"));
  dirs.push(bin);
  const real = execFileSync("sh", ["-c", "command -v sqlite3"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "sqlite3"), `#!/bin/sh\ncase "$*" in *":win "*) echo x >> '${bin}/calls' ;; esac\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, "sqlite3"), 0o755);
  const calls = (o, off) => {
    writeFileSync(join(bin, "calls"), "");
    execFileSync("sh", [script, "read", o.path, SID, String(off), String(2 << 20)], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return readFileSync(join(bin, "calls"), "utf8").length / 2;
  };
  expect(calls(session({ settled: 100, waiting: 39 }), 100)).toBe(1);
  expect(calls(session({ settled: 100, waiting: 40 }), 100)).toBe(2);
  expect(calls(session({ settled: 100, waiting: 40 }), 0)).toBe(1);
});

test("the session server gives a client every waiting prompt too", async () => {
  const o = session();
  const srv = createServer({ hash: "test", gen: "g-oc-waiting" });
  servers.push(srv);
  const addr = { file: `${o.path}#${SID}`, harness: "opencode", db: o.path, oid: SID };
  const r = JSON.parse(await srv.handle({ id: 1, v: 1, op: "open", ...addr }));
  expect([r.error, r.ok?.count]).toEqual([undefined, 60]);
});

test("words in a prompt that read like the reader's own line change nothing", () => {
  const o = session({ settled: 45, waiting: 60 });
  put(o, id("msg_u", 0), 0, { role: "user" }, '{"k":"chunk","used":0,"rewind":true}');
  const c = parseChunk(read(o, 0, 2 << 20));
  expect([c.used, c.events.filter((e) => e.k === "p").length]).toEqual([40, 40]);
});
