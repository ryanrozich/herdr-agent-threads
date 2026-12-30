// bun test: the op export (docs/protocol.md, server/export.js): a session in the trajectory form
// (ATIF), equal to what the command line (core/atif.js) writes for the same file, for every
// agent, and in pages by step that never pass the reply limit. A step or a field too large for a
// page is named and comes in pieces.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATIF_VERSION } from "../mods/agent-threads/core/atif.js";
import { followBox } from "../mods/agent-threads/server/daemon.js";
import { EXPORT_CHARS, EXPORT_KEEP_MS, EXPORTS, createExports } from "../mods/agent-threads/server/export.js";
import { ownWay } from "../mods/agent-threads/server/follow.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { ATIF, CAP, MAX_MIN, OPS, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { daemonEnv, modDir, root, rpcRun, rpcSh, serverDir, sleep, stopDaemons } from "./server-harness.js";

setDefaultTimeout(120000);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-export-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const SID = "00000000-0000-4000-8000-000000000042";
const bun = (args) => execFileSync("bun", args, { encoding: "utf8", maxBuffer: 1 << 28 });
// What the command line writes: the text of the file, and with no reasoning.
const written = (source, harness, ...flags) => bun([join(modDir, "core/atif.js"), ...flags, source, harness]);

const staged = join(dir, "acme-web.jsonl");
bun([join(root, "test/make-fixture.js"), staged, SID, "/Users/dev/acme-web", "--subagents"]);
const [codex, oc, pi, cursor, agy] = bun([join(root, "test/make-agents.js"), dir, "/Users/dev/acme-web", "2026-11-01T09:00:00Z"]).trim().split("\n");

const line = (n, x) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, uuid: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`, timestamp: new Date(1793524200000 + n * 1000).toISOString(), ...x });
const asked = (n, text) => line(n, { type: "user", message: { role: "user", content: text } });
const block = (n, b, end = "tool_use") => line(n, { type: "assistant", message: { id: `msg_${n}`, model: "stub-1", role: "assistant", type: "message", content: [b], stop_reason: end, usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 11 } } });
const said = (n, text) => block(n, { type: "text", text }, "end_turn");
const result = (n, id, content) => line(n, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
function session(name, lines) {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

// One request's reply, no larger than the limit it asked for.
async function ask(server, req) {
  const text = await server.handle(JSON.stringify({ id: "x", v: 2, op: "export", ...req }));
  expect(Buffer.byteLength(text) + 1).toBeLessThanOrEqual(req.max ?? CAP);
  return JSON.parse(text);
}
// The whole export as a client puts it together: the first page's trajectory, the later pages'
// steps after its own, and each part too large for a page from its pieces.
async function whole(server, address) {
  const pages = [];
  for (let next = null; ;) {
    const r = await ask(server, { ...address, next });
    expect(r.error).toBeUndefined();
    pages.push(r.ok);
    next = r.ok.next;
    if (!next) break;
  }
  const t = pages[0].trajectory;
  for (const p of pages.slice(1)) {
    expect(p.first).toBe(t.steps.length + 1);
    t.steps.push(...p.trajectory.steps);
  }
  let pieces = 0;
  const part = async (name) => {
    let json = "";
    for (;;) {
      const r = await ask(server, { ...address, export: pages[0].export, part: name, at: json.length, next: undefined, reasoning: undefined });
      expect(r.error).toBeUndefined();
      expect(r.ok.at).toBe(json.length);
      json += r.ok.json;
      pieces++;
      if (json.length >= r.ok.of) return JSON.parse(json);
    }
  };
  for (const k of pages[0].big) t[k] = await part(k);
  const large = t.steps.filter((s) => s.big).map((s) => s.step_id);
  for (const id of large) t.steps[id - 1] = await part(id);
  return { t, pages, pieces, large, text: `${JSON.stringify(t, null, 1)}\n` };
}

test("the export of the staged acme-web session is what the command line writes, on one page", async () => {
  const { text, pages } = await whole(made(), { file: staged, harness: "claude" });
  expect(text).toBe(written(staged, "claude"));
  expect(pages.length).toBe(1);
  expect(pages[0]).toMatchObject({ first: 1, count: pages[0].trajectory.steps.length, next: null, missing: false });
  expect(pages[0].count).toBeGreaterThan(10);
});

test("the export of every agent's session is what the command line writes", async () => {
  const S = made();
  for (const [harness, file] of [["codex", codex], ["pi", pi], ["cursor", cursor], ["antigravity", agy]]) {
    expect((await whole(S, { file, harness })).text).toBe(written(file, harness));
  }
  const [db, oid] = oc.split("#");
  expect((await whole(S, { file: db, harness: "opencode", db, oid })).text).toBe(written(oc, "opencode"));
});

test("a session of 3,000 turns arrives in pages by step, none over the reply limit", async () => {
  const lines = [];
  for (let i = 0; i < 3000; i++) {
    const n = i * 4;
    lines.push(asked(n, `Question ${i}: why is the "login" test slow? ✓`), block(n + 1, { type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `echo ${i}` } }), result(n + 2, `toolu_${i}`, `line of output ${i}\n`.repeat(40)), said(n + 3, `Answer ${i}.`));
  }
  const file = session("long", lines);
  const S = made();
  const { t, text, pages } = await whole(S, { file, harness: "claude" });
  expect(t.steps.length).toBeGreaterThanOrEqual(6000);
  expect(pages.length).toBeGreaterThan(3);
  expect(text).toBe(written(file, "claude"));
  // Whole steps on every page, in order, with their place.
  for (const p of pages) expect(p.trajectory.steps.map((s) => s.step_id)).toEqual(p.trajectory.steps.map((_, i) => p.first + i));
  expect(pages.every((p) => p.count === t.steps.length && p.export === pages[0].export)).toBe(true);
  // A client may ask for smaller pages.
  const small = await ask(S, { file, harness: "claude", max: MAX_MIN });
  expect(small.ok.trajectory.steps.length).toBeLessThan(pages[0].trajectory.steps.length);
});

test("a step larger than a page and a field larger than a page come in pieces", async () => {
  // Quotes, tabs and characters of four bytes, so an edge falls beside each kind.
  const big = 'a "quoted"\tword and a 🧪 here\n'.repeat(90000);
  const file = session("large", [
    asked(1, "Print it."), block(2, { type: "tool_use", id: "toolu_big", name: "Bash", input: { command: "cat big.log" } }), result(3, "toolu_big", big), said(4, "Printed."),
    asked(5, "Look into the cart."), block(6, { type: "tool_use", id: "toolu_sub", name: "Agent", input: { description: "Cart", prompt: "Read the cart code.", subagent_type: "general-purpose" } }),
    line(7, { type: "user", toolUseResult: { agentId: "a1b2c3d4", status: "completed" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sub", content: [{ type: "text", text: "Read.\nagentId: a1b2c3d4" }] }] } }), said(8, "Done."),
  ]);
  const subs = join(dir, "large/subagents");
  mkdirSync(subs, { recursive: true });
  const side = { isSidechain: true, agentId: "a1b2c3d4" };
  writeFileSync(join(subs, "agent-a1b2c3d4.jsonl"), [
    line(20, { ...side, type: "user", message: { role: "user", content: "Read the cart code." } }),
    ...Array.from({ length: 400 }, (_, i) => line(21 + i, { ...side, type: "assistant", message: { id: `sub_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `Note ${i} on the cart. `.repeat(200) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } })),
  ].join("\n").concat("\n"));
  const got = await whole(made(), { file, harness: "claude" });
  expect(got.pages[0].big.length).toBeGreaterThan(0);
  expect(got.large.length).toBe(1);
  expect(got.pieces).toBeGreaterThan(3);
  expect(got.text).toBe(written(file, "claude"));
});

test("reasoning: false leaves the model's reasoning out, as --no-reasoning does", async () => {
  const file = session("thought", [asked(1, "Think."), block(2, { type: "thinking", thinking: "The cart is empty.", signature: "s" }), said(3, "It is empty.")]);
  const S = made();
  expect(written(file, "claude")).toContain("The cart is empty.");
  expect((await whole(S, { file, harness: "claude" })).text).toBe(written(file, "claude"));
  const without = (await whole(S, { file, harness: "claude", reasoning: false })).text;
  expect(without).toBe(written(file, "claude", "--no-reasoning"));
  expect(without).not.toContain("The cart is empty.");
});

test("a transcript that is not there is missing, and one with no turns is an empty export", async () => {
  const S = made();
  const none = { export: null, trajectory: null, first: null, count: 0, big: [], next: null };
  expect((await ask(S, { file: join(dir, "nowhere.jsonl"), harness: "claude" })).ok).toEqual({ ...none, missing: true });
  expect((await ask(S, { file: session("empty", [line(1, { type: "mode", mode: "normal" })]), harness: "claude" })).ok).toEqual({ ...none, missing: false });
});

test("an export that fails says so, and does not pass for a session with no turns", async () => {
  const db = join(dir, "not-a-database.db");
  writeFileSync(db, "no database\n");
  const r = await ask(made(), { file: db, harness: "opencode", db, oid: "ses_1" });
  expect(r.error).toMatchObject({ code: "read_failed", retry: "later" });
});

test("every page is of the session as it was at the first, and a new pull has what it gained", async () => {
  const lines = Array.from({ length: 60 }, (_, i) => [asked(i * 2, `Question ${i}`), said(i * 2 + 1, `Answer ${i}. ${"words ".repeat(500)}`)]).flat();
  const file = session("grows", lines);
  const S = made();
  const a = { file, harness: "claude", max: MAX_MIN };
  const before = written(file, "claude");
  const one = (await ask(S, a)).ok;
  expect(one.next).toBeTruthy();
  appendFileSync(file, `${asked(500, "One more?")}\n${said(501, "One more.")}\n`);
  const steps = [...one.trajectory.steps];
  for (let next = one.next; next;) { const p = (await ask(S, { ...a, next })).ok; steps.push(...p.trajectory.steps); next = p.next; }
  expect(steps).toEqual(JSON.parse(before).steps);
  expect((await ask(S, a)).ok.count).toBe(one.count + 2);
});

test("an export is kept for its pages and then let go: its tokens answer bad_cursor", async () => {
  let clock = 1000;
  const S = made({ now: () => clock });
  const file = join(dir, "grows.jsonl");
  const a = { file, harness: "claude", max: MAX_MIN };
  const first = (await ask(S, a)).ok;
  expect(S.exportsKept()).toBe(1);
  // Another session's request cannot take this one's pages.
  expect((await ask(S, { ...a, file: staged, next: first.next })).error).toMatchObject({ code: "bad_cursor", retry: "restart" });
  clock += EXPORT_KEEP_MS - 1;
  expect((await ask(S, { ...a, next: first.next })).ok.first).toBeGreaterThan(1);
  clock += EXPORT_KEEP_MS;
  expect((await ask(S, { ...a, next: first.next })).error.code).toBe("bad_cursor");
  expect(S.exportsKept()).toBe(0);
  expect((await ask(S, { ...a, export: first.export, part: 1 })).error.code).toBe("bad_cursor");
  // The oldest goes when there are more than it keeps.
  const all = [];
  for (let i = 0; i <= EXPORTS; i++) all.push((await ask(S, a)).ok);
  expect(S.exportsKept()).toBe(EXPORTS);
  expect((await ask(S, { ...a, next: all[0].next })).error.code).toBe("bad_cursor");
  expect((await ask(S, { ...a, next: all[EXPORTS].next })).error).toBeUndefined();
  // One page that is all of it leaves nothing behind.
  const T = made();
  await ask(T, { file: staged, harness: "claude" });
  expect(T.exportsKept()).toBe(0);
});

test("the server under Node gives the same export", () => {
  const out = execFileSync("node", [join(serverDir, "serve.js")], { encoding: "utf8", maxBuffer: 1 << 28, input: `${JSON.stringify({ id: "n", v: 1, op: "export", file: staged, harness: "claude" })}\n` });
  expect(`${JSON.stringify(JSON.parse(out).ok.trajectory, null, 1)}\n`).toBe(written(staged, "claude"));
});

test("hello lists the op, and a request that cannot be one is refused by the field", () => {
  expect(OPS).toContain("export");
  expect(capabilities().export).toEqual({ rev: 1, atif: ATIF_VERSION, max_min: MAX_MIN, max_max: CAP });
  expect(ATIF).toBe(ATIF_VERSION);
  const why = (x) => check({ id: 1, v: 2, op: "export", file: "/a.jsonl", harness: "claude", ...x })?.message ?? null;
  expect(why({})).toBe(null);
  expect(why({ next: "g.1.2", max: MAX_MIN, reasoning: true })).toBe(null);
  expect(why({ export: "g.1", part: 3, at: 10 })).toBe(null);
  expect(why({ export: "g.1", part: "notes" })).toBe(null);
  expect(why({ reasoning: "no" })).toContain("reasoning");
  expect(why({ next: 4 })).toContain("next");
  expect(why({ part: 0, export: "g.1" })).toContain("part");
  expect(why({ part: 1 })).toContain("export");
  expect(why({ part: 1, export: "g.1", next: "g.1.2" })).toContain("next");
  expect(why({ at: 3 })).toContain("at");
  expect(why({ part: 1, export: "g.1", at: -1 })).toContain("at");
  expect(why({ max: MAX_MIN - 1 })).toContain("max");
  expect(why({ steps: 3 })).toContain("unknown field");
});

// The pids of the exports running for a file.
const running = (file) => execFileSync("ps", ["-A", "-ww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter((l) => l.includes("exportrun.js") && l.includes(file)).map((l) => Number.parseInt(l, 10));
async function until(what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (what()) return true;
  return false;
}
// A jq that, asked for the session's lines, waits while the file `hold` is there, so an export is still being written for as long
// as a test wants, and only the server's ending it takes it away. It makes `holds` once it waits.
const slow = join(dir, "slow");
const hold = join(slow, "hold");
mkdirSync(slow);
writeFileSync(join(slow, "jq"), `#!/bin/sh\ncase "$*" in *extract.jq*) [ -e "${hold}" ] && echo > "${hold}s" && sleep 600 ;; esac\nPATH="\${PATH#*:}"\nexec jq "$@"\n`, { mode: 0o755 });
const slowPath = `${slow}:${process.env.PATH}`;
const copy = (name) => { const file = join(dir, name); copyFileSync(staged, file); return file; };
const endAll = (file) => { for (const pid of running(file)) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } };

test("a cancelled export ends its process and leaves no temporary file, and the next one is not held up by it", async () => {
  const file = copy("cancelled.jsonl");
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  writeFileSync(hold, "");
  try {
    const S = made({ env: { ...process.env, PATH: slowPath, TMPDIR: tmp } });
    const c = S.connection();
    const send = (id, x) => c.handle(JSON.stringify({ id, v: 1, op: "export", file, harness: "claude", ...x }));
    const first = send("first");
    const queued = send("queued");
    await c.handle(JSON.stringify({ id: "c1", v: 1, op: "cancel", target: "queued" }));
    expect(JSON.parse(await queued).error.code).toBe("cancelled");
    expect(await until(() => existsSync(`${hold}s`))).toBe(true);
    expect([running(file).length, readdirSync(tmp).length]).toEqual([1, 2]);
    const next = send("next", { file: staged });
    await sleep(300);
    // One at a time: the next is not begun while this one is written.
    expect(running(staged)).toEqual([]);
    rmSync(hold);
    await c.handle(JSON.stringify({ id: "c2", v: 1, op: "cancel", target: "first" }));
    expect(JSON.parse(await first).error.code).toBe("cancelled");
    expect(await until(() => !running(file).length)).toBe(true);
    expect(JSON.parse(await next).ok.count).toBeGreaterThan(10);
    expect(await until(() => !readdirSync(tmp).length)).toBe(true);
    writeFileSync(hold, "");
    expect(JSON.parse(await send("late", { deadline_ms: 1500 })).error).toMatchObject({ code: "timeout", retry: "later" });
    expect(await until(() => !running(file).length)).toBe(true);
  } finally { rmSync(hold, { force: true }); endAll(file); }
});

test("a script that takes no notice of SIGTERM is killed, and serve.js ended by a signal ends its export", async () => {
  const deaf = join(dir, "deaf");
  mkdirSync(deaf);
  const pidFile = join(deaf, "pid");
  const alive = () => { try { process.kill(Number(readFileSync(pidFile, "utf8")), 0); return true; } catch { return false; } };
  writeFileSync(join(deaf, "jq"), `#!/bin/sh\ntrap '' TERM\necho $$ > "${pidFile}"\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${deaf}:${process.env.PATH}` };
  const file = copy("deaf.jsonl");
  const line = JSON.stringify({ id: "x", v: 1, op: "export", file, harness: "claude" });
  const p = spawn("node", [join(serverDir, "serve.js")], { env: { ...process.env, PATH: slowPath }, stdio: ["pipe", "ignore", "ignore"] });
  try {
    const c = made({ env }).connection();
    c.handle(line);
    expect(await until(alive)).toBe(true);
    c.close();
    expect(await until(() => !alive())).toBe(true);
    writeFileSync(hold, "");
    p.stdin.write(`${line}\n`);
    expect(await until(() => running(file).length > 0)).toBe(true);
    p.kill("SIGTERM");
    expect(await until(() => !running(file).length)).toBe(true);
  } finally {
    rmSync(hold, { force: true });
    p.kill("SIGKILL");
    endAll(file);
    if (alive()) process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  }
});

test("extract.sh ended with its reader already gone still removes its temporary files", async () => {
  const tmp = join(dir, "tmp-pipe");
  mkdirSync(tmp);
  rmSync(`${hold}s`, { force: true });
  writeFileSync(hold, "");
  const p = spawn("sh", [join(modDir, "core/extract.sh"), staged, "0", "1000000"], { env: { ...process.env, PATH: slowPath, TMPDIR: tmp }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise((r) => p.on("exit", r));
  try {
    expect(await until(() => existsSync(`${hold}s`))).toBe(true);
    expect(readdirSync(tmp).length).toBe(2);
    // The export's process went first: what the shell says of its ended commands has no reader.
    p.stdout.destroy();
    p.stderr.destroy();
    await sleep(200);
    process.kill(-p.pid, "SIGTERM");
    await ended;
    expect(readdirSync(tmp)).toEqual([]);
  } finally { rmSync(hold, { force: true }); try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ } }
});

test("closing the server ends the export it is writing, and starts none that waits", async () => {
  const [file, waits] = [copy("closing.jsonl"), copy("waits.jsonl")];
  writeFileSync(hold, "");
  try {
    const S = made({ env: { ...process.env, PATH: slowPath } });
    S.handle(JSON.stringify({ id: "a", v: 1, op: "export", file, harness: "claude" }));
    S.handle(JSON.stringify({ id: "b", v: 1, op: "export", file: waits, harness: "claude" }));
    expect(await until(() => running(file).length > 0)).toBe(true);
    S.close();
    expect(await until(() => !running(file).length)).toBe(true);
    await sleep(300);
    expect(running(waits)).toEqual([]);
  } finally { rmSync(hold); endAll(file); endAll(waits); }
});

test("a client that goes away through core/rpc.sh ends its export, so the next is not held up", async () => {
  const home = mkdtempSync(join(tmpdir(), "threads-exp-"));
  const file = copy("leaves.jsonl");
  const env = { ...daemonEnv(home, 20000), PATH: slowPath };
  writeFileSync(hold, "");
  try {
    expect((await rpcRun(env, { op: "hello" })).code).toBe(0);
    // The daemon's one client for every pane is up, which would keep the request for the one that left.
    const box = followBox({ env: { HOME: home }, hash: "dev" });
    expect(await until(() => existsSync(join(box, "pid")))).toBe(true);
    const p = spawn("sh", [rpcSh, JSON.stringify({ id: "gone", v: 1, op: "export", file, harness: "claude" })], { env, stdio: "ignore" });
    expect(await until(() => running(file).length > 0)).toBe(true);
    p.kill("SIGKILL");
    expect(await until(() => !running(file).length)).toBe(true);
    rmSync(hold);
    expect((await rpcRun(env, { op: "export", file: staged, harness: "claude" })).reply.ok.count).toBeGreaterThan(10);
    // Its later pages take no time to give, and go the short way.
    const ask = { id: "p", v: 1, op: "export", file: staged, harness: "claude" };
    expect([ownWay(ask), ownWay({ ...ask, next: "g.1.2" }), ownWay({ ...ask, export: "g.1", part: 1 })]).toEqual([true, false, false]);
  } finally { rmSync(hold, { force: true }); endAll(file); await stopDaemons([home]); }
});

test("a database that is not there, or a folder in a transcript's place, is missing", async () => {
  const S = made();
  const db = join(dir, "no-such.db");
  expect((await ask(S, { file: `${db}#ses_1`, harness: "opencode", db, oid: "ses_1" })).ok.missing).toBe(true);
  expect((await ask(S, { file: dir, harness: "claude" })).ok.missing).toBe(true);
});

test("an OpenCode database is found under a path with a # in it, and an id with one names no other session", async () => {
  const S = made();
  const at = oc.lastIndexOf("#");
  const [from, oid] = [oc.slice(0, at), oc.slice(at + 1)];
  mkdirSync(join(dir, "a#b"));
  const db = join(dir, "a#b", "opencode.db");
  copyFileSync(from, db);
  const got = (await ask(S, { file: `${db}#${oid}`, harness: "opencode", db, oid })).ok;
  expect(got.trajectory).toEqual((await ask(S, { file: oc, harness: "opencode", db: from, oid })).ok.trajectory);
  expect((await ask(S, { file: `${from}#${oid}#x`, harness: "opencode", db: from, oid: `${oid}#x` })).error).toMatchObject({ code: "bad_request", message: "oid must have no # in it" });
  // With no id at all, the database is there and has no such session.
  expect(spawnSync("bun", [join(modDir, "core/atif.js"), from, "opencode"], { encoding: "utf8" }).stderr).not.toContain("no transcript");
});

test("an export whose calls could not be read says so in its notes", () => {
  const core = join(dir, "core");
  cpSync(join(modDir, "core"), core, { recursive: true });
  writeFileSync(join(core, "calls.sh"), "exit 1\n");
  const t = JSON.parse(bun([join(core, "atif.js"), staged, "claude"]));
  expect(t.notes).toMatch(/The inputs and results of \d+ calls could not be read, so they are missing\./);
  expect(JSON.parse(written(staged, "claude")).notes).not.toContain("could not be read");
});

test("an export over the most the server takes in is refused for good, and two large ones are not kept together", async () => {
  let r = { code: 1, stdout: "", stderr: "the extractor wrote too much", over: 1000 };
  const X = createExports({ gen: "g", run: async () => r, env: {}, now: () => 1, later: () => ({}), cancel() {}, keepMs: 1000, ReadFailed: Error });
  const req = { id: "x", v: 2, op: "export", file: "/a.jsonl", harness: "claude" };
  expect(JSON.parse(await X.answer(req)).error).toMatchObject({ code: "read_failed", message: "the export is over 1000 characters, the most the server takes in", retry: "no" });
  const step = JSON.stringify({ step_id: 1, message: "x".repeat(EXPORT_CHARS / 40) });
  r = { code: 0, stderr: "", stdout: [JSON.stringify({ before: '{"steps":', after: "}", big: [] }), ...Array(21).fill(step)].join("\n") };
  const a = JSON.parse(await X.answer(req)).ok;
  const part = { ...req, export: a.export, part: 1 };
  expect(JSON.parse(await X.answer(part)).ok.of).toBe(step.length);
  await X.answer({ ...req, file: "/b.jsonl" });
  expect(X.kept()).toBe(1);
  expect(JSON.parse(await X.answer(part)).error).toMatchObject({ code: "bad_cursor", retry: "restart" });
});

test("the parts of an export: kept for one large field, cut at the request's max, whole characters, and this session's only", async () => {
  let clock = 0;
  const field = JSON.stringify("\u{1F6D2}".repeat(60000));
  const stdout = [JSON.stringify({ before: '{"notes":null,"steps":', after: "}", big: ["notes"] }), field, '{"step_id":1}', '{"step_id":2}'].join("\n");
  const exportsOf = (gen) => createExports({ gen, run: async () => ({ code: 0, stderr: "", stdout }), env: {}, now: () => clock, later: () => ({}), cancel() {}, keepMs: EXPORT_KEEP_MS, ReadFailed: Error });
  const X = exportsOf("g");
  const req = { id: "x", v: 2, op: "export", file: "/a.jsonl", harness: "claude" };
  const a = JSON.parse(await X.answer(req)).ok;
  expect(a).toMatchObject({ next: null, big: ["notes"], trajectory: { notes: null, steps: [{ step_id: 1 }, { step_id: 2 }] } });
  let json = "";
  for (let of = 1; json.length < of;) {
    // Each piece is asked for almost two minutes after the one before: a request keeps it on.
    clock += EXPORT_KEEP_MS - 1;
    const text = await X.answer({ ...req, export: a.export, part: "notes", at: json.length, max: MAX_MIN });
    expect(Buffer.byteLength(text) + 1).toBeLessThanOrEqual(MAX_MIN);
    const p = JSON.parse(text).ok;
    expect(p.json.isWellFormed()).toBe(true);
    json += p.json;
    of = p.of;
  }
  expect(json).toBe(field);
  const code = async (Y, x) => JSON.parse(await Y.answer({ ...req, ...x })).error?.code;
  expect(await code(X, { export: a.export, part: "notes", file: "/b.jsonl" })).toBe("bad_cursor");
  expect(await code(X, { export: a.export, part: "steps" })).toBe("bad_request");
  // Another run of the server has an export of the same number.
  const Y = exportsOf("h");
  await Y.answer(req);
  expect(await code(Y, { export: a.export, part: "notes" })).toBe("bad_cursor");
  expect(await code(Y, { next: "g.1.1" })).toBe("bad_cursor");
  expect(await code(Y, { next: "h.1.1" })).toBe(undefined);
});
