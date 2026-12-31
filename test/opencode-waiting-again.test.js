// bun test: an OpenCode session with 60 waiting prompts read again (issue #952). Every poll gives
// all of them again, so a read that brings nothing new must change nothing (core/read.js SAID), and
// one that finishes must be seen. A synthetic database, read by the real core/opencode.sh.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSession } from "../mods/agent-threads/core/read.js";
import { newSession, reply as answerOf } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);
const script = join(import.meta.dir, "../mods/agent-threads/core/opencode.sh");
const SID = "ses_0001again";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const key = (kind, i) => `msg_${kind}${String(i).padStart(4, "0")}`;
function put(o, id, t, data, text) {
  o.db.run("insert or replace into message values (?, ?, ?, ?)", [id, SID, T0 + t, JSON.stringify(data)]);
  o.db.run("insert or replace into part values (?, ?, ?, ?)", [`prt_${id}`, id, SID, JSON.stringify({ type: "text", text })]);
}
const ask = (o, i) => put(o, key("u", i), i * 1000, { role: "user" }, `Prompt ${i}`);
const reply = (o, i, done) => put(o, key("v", i), i * 1000 + 1, { role: "assistant", parentID: key("u", i), time: { created: T0 + i * 1000 + 1, ...(done ? { completed: T0 + i * 1000 + 500 } : {}) }, ...(done ? { finish: "stop" } : {}) }, `Reply ${i}`);
// `settled` finished turns, one that runs, and 60 prompts that wait behind it.
function session(settled) {
  const dir = mkdtempSync(join(tmpdir(), "threads-oc-again-"));
  dirs.push(dir);
  const o = { path: join(dir, "opencode.db") };
  o.db = new Database(o.path);
  o.db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  o.db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  o.db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  o.db.run("insert into session values (?, null, '/w/shop', 'Checkout', ?, ?, null)", [SID, T0, T0]);
  o.db.transaction(() => {
    for (let i = 0; i < settled + 61; i++) ask(o, i);
    for (let i = 0; i < settled; i++) reply(o, i, true);
    reply(o, settled, false);
  })();
  return o;
}
// One poll: the outputs of its calls, and how many of them were applied.
function poll(o, s) {
  const outs = [];
  let applied = 0;
  const it = readSession(s, { restart: () => { throw new Error("started over"); } });
  let r = it.next();
  while (!r.done) {
    if (r.value.k === "chunk") applied++;
    if (r.value.k !== "call") { r = it.next(); continue; }
    if (outs.length > 9) throw new Error("the read does not end");
    outs.push(execFileSync("sh", [script, "read", o.path, SID, String(s.offset), String(r.value.chunk)], { encoding: "utf8" }));
    r = it.next(outs.at(-1));
  }
  return { outs, applied, end: r.value.end };
}

for (const settled of [0, 4]) {
  test(`60 waiting prompts read again with nothing new change nothing (${settled} finished before)`, () => {
    const o = session(settled);
    const s = newSession(SID, `${o.path}#${SID}`);
    const one = poll(o, s);
    expect([one.end, s.turns.length, s.offset]).toEqual(["read", settled + 61, settled]);
    const v = s.version;
    const turns = [...s.turns];
    for (let i = 0; i < 2; i++) {
      const again = poll(o, s);
      expect([again.end, again.applied, again.outs.length]).toEqual(["read", 0, 1]);
      expect(again.outs[0]).toBe(poll(o, s).outs[0]);
      expect(s.version).toBe(v);
    }
    s.turns.forEach((t, i) => { expect(t).toBe(turns[i]); });
  });

  test(`one of 60 waiting prompts that finishes is seen, wherever it waits (${settled} finished before)`, () => {
    // The running one, one in the first 40, and one past them.
    for (const n of [settled, settled + 20, settled + 50]) {
      const o = session(settled);
      const s = newSession(SID, `${o.path}#${SID}`);
      poll(o, s);
      const v = s.version;
      reply(o, n, true);
      poll(o, s);
      expect(s.version).toBeGreaterThan(v);
      expect(s.offset).toBe(n + 1);
      expect(s.turns.map((t) => t.prompt)).toEqual(Array.from({ length: settled + 61 }, (_, i) => `Prompt ${i}`));
      expect(answerOf(s.turns[n])).toBe(`Reply ${n}`);
      const w = s.version;
      expect([poll(o, s).applied, s.version]).toEqual([0, w]);
    }
  });
}

test("a client of the session server is sent no turn again while 60 prompts wait, and then the one that finished", async () => {
  const o = session(4);
  const srv = createServer({ hash: "test", gen: "g-oc-again" });
  servers.push(srv);
  const addr = { v: 1, file: `${o.path}#${SID}`, harness: "opencode", db: o.path, oid: SID };
  const call = async (req) => { const r = JSON.parse(await srv.handle({ id: 1, ...addr, ...req })); expect(r.error).toBeUndefined(); return r.ok; };
  await call({ op: "open" });
  const all = await call({ op: "turns" });
  expect(all.turns.length).toBe(65);
  for (let i = 0; i < 2; i++) {
    const none = await call({ op: "turns", since: all.cursor });
    expect([none.turns.length, none.cursor.seq]).toEqual([0, all.cursor.seq]);
  }
  reply(o, 4, true);
  const more = await call({ op: "turns", since: all.cursor });
  expect(more.turns.map((t) => t.n)).toContain(5);
  expect(more.cursor.seq).not.toBe(all.cursor.seq);
});
