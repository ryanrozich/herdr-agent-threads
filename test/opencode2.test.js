// bun test: opencode.sh over a synthetic OpenCode 2.x database (session_v2 and session_message),
// built here in the shape OpenCode 2.2.5 writes, with made-up text. A 2.x message is one row
// typed user, assistant, idle, system or compaction, and a reply belongs to the prompt before it.
// From 2.4 a reply's texts and calls are rows of session_part (parts, seen with 2.7.0).
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, rewindTail, parseChunk, replaced, reply, stats } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const script = join(root, "mods/agent-threads/core/opencode.sh");
const imager = join(root, "mods/agent-threads/image.sh");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEBgIApD5fRAAAAABJRU5ErkJggg==";
const SID = "ses_0002demo";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);

// old: also make 1.x's tables, empty, as a database 2.x migrated keeps them.
// table: false for one of before 2.2.1, which has no session_part.
function open({ old = false, table = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "threads-oc2-"));
  const path = join(dir, "opencode.db");
  const db = new Database(path);
  db.run(`create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text,
    time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)`);
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  if (table) db.run("create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text, primary key (message_id, ordinal))");
  if (old) {
    db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
    db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
    db.run("create table part (id text primary key, message_id text, session_id text, data text)");
    db.run("insert into session values (?, null, '/home/dev/shop', 'Stale 1.x copy', 1, 2, null)", [SID]);
  }
  db.run("insert into session_v2 values (?, 'prj', null, '/home/dev/shop', 'Cart rounding', ?, ?, null, ?, null)", [SID, T0, T0 + 9000, T0 + 100]);
  return { db, path, seq: 0 };
}
function row(o, id, type, t, data, sid = SID) {
  o.seq += 3;
  o.db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [id, sid, type, o.seq, T0 + t, T0 + t, JSON.stringify({ time: { created: T0 + t }, ...data })]);
}
const user = (o, id, text, t, files = []) => row(o, id, "user", t, { text, files, agents: [] });
const idle = (o, id, t, outcome = "succeeded") => row(o, id, "idle", t, { outcome });
const tokens = (input, output, read = 0, write = 0, reasoning = 0) => ({ input, output, reasoning, cache: { read, write } });
function assistant(o, id, t, content, { finish = "stop", done = t + 1000, usage = tokens(10, 5), error, model = "glm-5.3-flash-free", variant = "default" } = {}) {
  row(o, id, "assistant", t, {
    time: { created: T0 + t, ...(done == null ? {} : { completed: T0 + done }) },
    agent: "build", model: { id: model, providerID: "opencode", variant }, content,
    ...(finish ? { finish } : {}), cost: 0, tokens: usage, ...(error ? { error } : {}),
  });
}
// A reply as 2.7.0 writes it: the message's own content is empty.
function parts(o, id, t, content, opts) {
  assistant(o, id, t, [], opts);
  content.forEach((p, i) => { o.db.run("insert into session_part values (?, ?, ?, ?, ?, ?, ?, ?)", [id, SID, i, p.type, p.id ?? null, T0 + t, T0 + t, JSON.stringify(p)]); });
}
const text = (t) => ({ type: "text", text: t });
const tool = (name) => ({ type: "tool", id: "call_1", name, state: { status: "completed", input: { command: "SECRET-ARGS" }, content: [text("SECRET-OUT")] } });
const thought = { type: "reasoning", text: "SECRET-THOUGHT" };

function read(o, s = newSession(SID, `${o.path}#${SID}`)) {
  for (let guard = 0; guard < 20; guard++) {
    const out = execFileSync("sh", [script, "read", o.path, SID, String(s.offset), "40"], { encoding: "utf8" });
    const r = parseChunk(out);
    if (replaced(s, r)) {
      Object.assign(s, newSession(SID, `${o.path}#${SID}`));
      continue;
    }
    if (r.head && !s.head) s.head = r.head;
    s.size = r.size;
    if (r.rewind) rewindTail(s);
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    if (s.offset >= r.size || r.used === 0) break;
  }
  return s;
}

function session(opts) {
  const o = open(opts);
  user(o, "msg_u1", "Why does the cart test fail?", 0);
  row(o, "msg_s1", "system", 50, { text: "Injected by OpenCode" });
  assistant(o, "msg_a1", 100, [thought, text("Looking at it."), tool("shell")], { finish: "tool-calls", usage: tokens(50, 10, 20, 5, 3) });
  assistant(o, "msg_a2", 2000, [text("It rounds tax per line.")], { done: 4000, usage: tokens(60, 20, 40, 0), variant: "high" });
  idle(o, "msg_i1", 4001);
  return o;
}

test("2.x: builds a finished turn from session_message", () => {
  const s = read(session());
  expect(s.title).toBe("Cart rounding");
  expect(s.turns.length).toBe(1);
  const [t] = s.turns;
  expect(t.prompt).toBe("Why does the cart test fail?");
  expect(reply(t)).toBe("It rounds tax per line.");
  expect(t.tools).toBe(1);
  // The call has no times here; its result still says that it ended.
  expect(t.steps).toEqual([{ k: "text", t: "Looking at it.", cut: false, by: 0 }, { k: "group", calls: ["shell"], ids: ["call_1"], info: [{ in: null, at: null, rt: null, f: null, done: true }], count: 1 }]);
  expect(t.model).toBe("glm-5.3-flash-free");
  expect(t.effort).toBe("high");
  expect(t.by).toBe("build"); // the OpenCode agent that replied
  expect(t.durationMs).toBe(4000);
  expect(t.done).toBe(true);
  const st = stats(t);
  expect(st.cacheRead).toBe(60);
  expect(st.input).toBe(110);
  expect(st.cacheWrite).toBe(5);
  expect(s.offset).toBe(1);
});

test("2.x: 1.x's old tables, left behind by the migration, are not read", () => {
  const s = read(session({ old: true }));
  expect(s.title).toBe("Cart rounding");
  expect(s.turns.map((t) => t.prompt)).toEqual(["Why does the cart test fail?"]);
});

test("2.x: a running turn is read again and replaced, then settles on its stop", () => {
  const o = session();
  const s = read(o);
  user(o, "msg_u2", "Now fix it", 10000);
  assistant(o, "msg_a3", 10100, [text("Working on")], { finish: null, done: null, usage: tokens(0, 0) });
  read(o, s);
  expect(s.turns.length).toBe(2);
  expect(s.turns[1].done).toBeFalsy();
  expect(s.offset).toBe(1);
  o.db.run("update session_message set data = ? where id = 'msg_a3'", [JSON.stringify({
    time: { created: T0 + 10100, completed: T0 + 12000 }, model: { id: "m", variant: "default" },
    content: [text("Fixed the rounding.")], finish: "stop", tokens: tokens(5, 5),
  })]);
  read(o, s);
  expect(s.turns.length).toBe(2);
  expect(reply(s.turns[1])).toBe("Fixed the rounding.");
  expect(s.turns[1].done).toBe(true);
  expect(s.turns[1].durationMs).toBe(2000);
  expect(s.offset).toBe(2);
});

test("2.x: a turn that ends on a tool call is finished by its idle row", () => {
  const o = open();
  user(o, "msg_u1", "Check it", 0);
  assistant(o, "msg_a1", 100, [tool("shell")], { finish: "tool-calls", done: 900 });
  let s = read(o);
  expect(s.turns[0].done).toBeFalsy();
  idle(o, "msg_i1", 1000);
  s = read(o);
  expect(s.turns[0].done).toBe(true);
  expect(s.offset).toBe(1);
});

test("2.x: a queued prompt gets its row after the turn before it, and keeps its own reply", () => {
  const o = open();
  user(o, "msg_u1", "First", 0);
  assistant(o, "msg_a1", 100, [text("Answer one")]);
  user(o, "msg_u2", "Second, sent while the first ran", 1200);
  assistant(o, "msg_a2", 1300, [text("Answer two")]);
  idle(o, "msg_i1", 2400);
  const s = read(o);
  expect(s.turns.map((t) => [t.prompt, reply(t), t.done])).toEqual([
    ["First", "Answer one", true],
    ["Second, sent while the first ran", "Answer two", true],
  ]);
});

test("2.x: an aborted turn reads as interrupted, and a provider error shows", () => {
  const o = open();
  user(o, "msg_u1", "Stop me", 0);
  assistant(o, "msg_a1", 100, [text("Rivers are")], { finish: "error", done: 300, error: { type: "aborted", message: "Step interrupted" } });
  idle(o, "msg_i1", 310, "interrupted");
  user(o, "msg_u2", "Fail me", 5000);
  assistant(o, "msg_a2", 5100, [], { finish: "error", done: 5200, error: { type: "provider.error", message: "bad key" }, usage: tokens(0, 0) });
  idle(o, "msg_i2", 5210, "failed");
  const s = read(o);
  expect(s.turns[0].interrupted).toBe(true);
  expect(s.turns[0].errors).toEqual([]);
  expect(s.turns[1].interrupted).toBeFalsy();
  expect(s.turns[1].errors).toContain("bad key");
  expect(s.offset).toBe(2);
});

test("2.x: a compaction takes no row and counts on the turn before it", () => {
  const o = session();
  row(o, "msg_c1", "compaction", 6000, { status: "completed", reason: "manual", summary: "SECRET-SUMMARY" });
  idle(o, "msg_i2", 6500);
  user(o, "msg_u2", "Next", 7000);
  assistant(o, "msg_a3", 7100, [text("Sure.")]);
  const s = read(o);
  expect(s.turns.map((t) => t.prompt)).toEqual(["Why does the cart test fail?", "Next"]);
  expect(s.turns[0].compactions).toBe(1);
  expect(s.offset).toBe(3);
});

test("2.x: a turn with no usage shows no tokens rather than made-up ones", () => {
  const o = open();
  user(o, "msg_u1", "Hello", 0);
  assistant(o, "msg_a1", 50, [text("Hi")], { usage: tokens(0, 0) });
  const s = read(o);
  expect(stats(s.turns[0]).tokens).toBe(0);
  expect(s.turns[0].model).toBeFalsy();
});

test("2.x: nothing but named fields leaves the database", () => {
  const o = session();
  user(o, "msg_u9", "", 7000, [{ data: PNG, mime: "image/png", source: { type: "inline" }, name: "clipboard" }]);
  row(o, "msg_c1", "compaction", 8000, { status: "completed", summary: "SECRET-SUMMARY" });
  const out = execFileSync("sh", [script, "read", o.path, SID, "0", "40"], { encoding: "utf8" });
  expect(out).not.toContain("SECRET");
  expect(out).not.toContain(PNG);
  expect(out).not.toContain("Injected by OpenCode");
});

test("2.x: image.sh decodes a prompt's inline files", () => {
  const o = open();
  user(o, "msg_0001user", "What colour?", 0, [
    { data: PNG, mime: "image/png", source: { type: "inline" }, name: "clipboard", mention: { text: "[Image 1]", start: 0, end: 9 } },
    { data: "aGk=", mime: "text/plain", source: { type: "inline" }, name: "note.txt" },
  ]);
  assistant(o, "msg_a1", 100, [text("Red.")]);
  const s = read(o);
  expect(s.turns[0].images.map((i) => i.mt)).toEqual(["image/png"]);
  expect(s.turns[0].imgLine).toBe("msg_0001user");
  const cache = mkdtempSync(join(tmpdir(), "threads-img-"));
  const got = JSON.parse(execFileSync("sh", [imager, `${o.path}#${SID}`, "msg_0001user", cache, SID, "opencode"], { encoding: "utf8" }).trim());
  expect(got.file).toBe("msg_0001user-0.png");
  expect(readFileSync(join(cache, SID, got.file)).toString("base64")).toBe(PNG);
});

test("2.x: sessions lists a folder's root sessions from session_v2, with when their turn began", () => {
  const o = session({ old: true });
  o.db.run("insert into session_v2 values ('ses_child', 'prj', ?, '/home/dev/shop', 'A subagent', 1, 1, null, null, null)", [SID]);
  o.db.run("insert into session_v2 values ('ses_gone', 'prj', null, '/home/dev/shop', 'Archived', 1, 1, 5, null, null)");
  o.db.run("insert into session_v2 values ('ses_else', 'prj', null, '/home/dev/other', 'Elsewhere', 1, 1, null, null, null)");
  o.db.run("insert into session_v2 values ('ses_new', 'prj', null, '/home/dev/shop', null, 50, 60, null, null, null)");
  const out = execFileSync("sh", [script, "sessions", o.path, "/home/dev/shop", "/x/it's"], { encoding: "utf8" });
  const rows = out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  expect(rows).toEqual([
    { id: SID, created: T0, updated: T0 + 9000, busy: T0 + 100, title: "Cart rounding", first: "Why does the cart test fail?" },
    { id: "ses_new", created: 50, updated: 60, busy: null, title: null, first: null },
  ]);
});

test("2.x: reads change nothing and refuse a bad id", () => {
  const o = session();
  o.db.close();
  const before = statSync(o.path).mtimeMs;
  const bytes = readFileSync(o.path).toString("base64");
  execFileSync("sh", [script, "read", o.path, SID, "0", "40"]);
  execFileSync("sh", [script, "sessions", o.path, "/home/dev/shop"]);
  expect(statSync(o.path).mtimeMs).toBe(before);
  expect(readFileSync(o.path).toString("base64")).toBe(bytes);
  let code = 0;
  try { execFileSync("sh", [script, "read", o.path, "ses'; drop table session_message;--", "0", "40"], { stdio: "pipe" }); }
  catch (e) { code = e.status; }
  expect(code).toBe(2);
});

test("2.x level 3: calls carry their ids, and calls.sh reads each one's input, output, error and duration from session_message", () => {
  const o = open({ old: true });
  user(o, "msg_u1", "Fix the cart total", 0);
  const call = (id, name, input, state, created, completed) => ({ type: "tool", id, name, state: { input, ...state }, time: { created: T0 + created, completed: T0 + completed } });
  assistant(o, "msg_a1", 100, [
    call("call_s1", "shell", { command: "bun test cart" }, { status: "completed", content: [text("1 fail"), text("expected 3")], metadata: { exit: 1, truncated: false } }, 100, 2600),
    call("call_r1", "read", { filePath: "src/gone.ts" }, { status: "error", error: { type: "unknown", message: "File not found" } }, 2700, 2706),
  ], { finish: "tool-calls" });
  assistant(o, "msg_a2", 3000, [text("Fixed.")]);
  idle(o, "msg_i1", 4100);
  o.db.close();
  const s = read(o);
  expect(s.turns[0].steps.find((x) => x.k === "group").ids).toEqual(["call_s1", "call_r1"]);
  const got = execFileSync("sh", [join(root, "mods/agent-threads/core/calls.sh"), `${o.path}#${SID}`, "opencode", "call_s1", "call_r1"], { encoding: "utf8" })
    .split("\n").filter(Boolean).map((l) => JSON.parse(l));
  expect(got.filter((x) => x.k === "in").map((x) => [x.id, x.in])).toEqual([["call_s1", "bun test cart"], ["call_r1", "src/gone.ts"]]);
  const outs = got.filter((x) => x.k === "out");
  // The shell call completed, but its command exited 1, so it failed.
  expect(outs.map((x) => [x.id, x.err, x.out, x.lines, x.ms])).toEqual([["call_s1", true, "1 fail\nexpected 3", 2, 2500], ["call_r1", true, "File not found", 1, 6]]);
  expect(outs[0].ts).toBe("2026-01-02T03:00:02.600Z");
  // A quote in an id or session id is refused before any SQL runs.
  expect(() => execFileSync("sh", [script, "calls", o.path, SID, "call'1"], { stdio: "pipe" })).toThrow();
  expect(() => execFileSync("sh", [script, "calls", o.path, "ses'x", "call_1"], { stdio: "pipe" })).toThrow();
});

test("2.x: calls.sh gives the panel a result's first 24 KB, and the ATIF export (THREADS_WHOLE=1) the whole of it up to 4,194,304 characters, then a marker", () => {
  const o = open({ old: true });
  user(o, "msg_u1", "Read the logs", 0);
  const mid = `${"m".repeat(29990)}\nexit 1`;
  const huge = "h".repeat(4194404);
  const call = (id, out, at) => ({ type: "tool", id, name: "shell", state: { input: { command: `cat ${id}.log` }, status: "completed", content: [text(out)] }, time: { created: T0 + at, completed: T0 + at + 50 } });
  assistant(o, "msg_a1", 100, [call("call_mid", mid, 100), call("call_huge", huge, 200)], { finish: "tool-calls" });
  o.db.close();
  const outs = (env) => Object.fromEntries(execFileSync("sh", [join(root, "mods/agent-threads/core/calls.sh"), `${o.path}#${SID}`, "opencode", "call_mid", "call_huge"], { encoding: "utf8", maxBuffer: 1 << 26, env: { ...process.env, ...env } })
    .split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.k === "out").map((x) => [x.id, x.out]));
  const panel = outs({});
  expect([panel.call_mid.length, panel.call_huge.length]).toEqual([24576, 24576]);
  const whole = outs({ THREADS_WHOLE: "1" });
  expect(whole.call_mid).toBe(mid);
  expect(whole.call_huge).toBe(`${"h".repeat(4194304)}\n\n… (cut at 4,194,304 characters of 4194404)`);
});

const callsOf = (o, ...ids) => execFileSync("sh", [join(root, "mods/agent-threads/core/calls.sh"), `${o.path}#${SID}`, "opencode", ...ids], { encoding: "utf8" })
  .split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((x) => (x.k === "in" ? [x.id, x.in] : [x.id, x.out, x.err])).sort();
const bytesOf = (o) => Number(execFileSync("sh", [script, "bytes", o.path, SID], { encoding: "utf8" }));
const bash = (id, command, exit = 0) => ({ type: "tool", id, name: "shell", state: { status: "completed", input: { command }, content: [text(`out of ${command}`)], metadata: { exit } }, time: { created: T0 + 100, completed: T0 + 200 } });

test("2.4 and later: a reply's texts, calls and thinking are read from session_part, in order, and an older reply's from its message", () => {
  const o = open();
  user(o, "msg_u1", "Fix the rounding", 0);
  // More than ten parts, so that their order is by number.
  const many = Array.from({ length: 12 }, (_, i) => bash(`call_${i}`, `step ${i}`, i === 11 ? 1 : 0));
  parts(o, "msg_a1", 100, [thought, text("Looking."), ...many], { finish: "tool-calls" });
  assistant(o, "msg_a2", 2000, [text("In the old place."), bash("call_old", "ls")], { finish: "tool-calls" });
  parts(o, "msg_a3", 4000, [text("The rounding is fixed.")]);
  idle(o, "msg_i1", 5001);
  user(o, "msg_u2", "Thanks", 6000);
  parts(o, "msg_a4", 6100, [text("Still going")], { finish: null, done: null });
  const s = read(o);
  const [t, next] = s.turns;
  expect(t.steps.map((x) => x.t ?? x.ids)).toEqual(["Looking.", many.map((x) => x.id), "In the old place.", ["call_old"]]);
  expect([reply(t), t.tools, t.durationMs]).toEqual(["The rounding is fixed.", 13, 5000]);
  expect([next.done, next.after]).toEqual([false, ["Still going"]]);
  expect(callsOf(o, "call_11", "call_old")).toEqual([["call_11", "out of step 11", true], ["call_11", "step 11"], ["call_old", "ls"], ["call_old", "out of ls", false]]);
  const out = execFileSync("sh", [script, "read", o.path, SID, "0", "40"], { encoding: "utf8" });
  expect(out).not.toContain("SECRET-THOUGHT");
  expect(out).not.toContain("out of step");
  expect(execFileSync("sh", [script, "read", o.path, SID, "0", "40", "", "reasoning"], { encoding: "utf8" })).toContain("SECRET-THOUGHT");
  // The length of all of it, by which a session gets a search index or not.
  const was = bytesOf(o);
  o.db.run("insert into session_part values ('msg_a4', ?, 1, 'text', null, 0, 0, ?)", [SID, JSON.stringify(text("More."))]);
  expect(bytesOf(o) - was).toBe(JSON.stringify(text("More.")).length);
});

test("2.x before 2.2.1: a database with no session_part is read, and its calls, and nothing is written to it", () => {
  const o = open({ table: false });
  user(o, "msg_u1", "Fix the rounding", 0);
  assistant(o, "msg_a1", 100, [text("Looking."), bash("call_1", "ls")], { finish: "tool-calls" });
  assistant(o, "msg_a2", 2000, [text("Fixed.")]);
  const s = read(o);
  expect([reply(s.turns[0]), s.turns[0].tools]).toEqual(["Fixed.", 1]);
  expect(callsOf(o, "call_1")).toEqual([["call_1", "ls"], ["call_1", "out of ls", false]]);
  expect(bytesOf(o)).toBeGreaterThan(0);
  expect(o.db.query("select name from sqlite_master where name = 'session_part'").all()).toEqual([]);
});

test("2.4 and later: when the look for session_part fails, the read and the calls fail too, and no turn is read as empty", () => {
  const o = open();
  user(o, "msg_u1", "Fix the rounding", 0);
  parts(o, "msg_a1", 100, [text("Looking."), bash("call_1", "ls")]);
  // A sqlite3 that fails this one look, as on a locked database.
  const bin = mkdtempSync(join(tmpdir(), "threads-oc2-bin-"));
  const real = execFileSync("sh", ["-c", "command -v sqlite3"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "sqlite3"), `#!/bin/sh\ncase "$*" in *"name='session_part'"*) echo "Error: database is locked" >&2; exit 5 ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  for (const args of [["read", o.path, SID, "0", "40"], ["calls", o.path, SID, "call_1"]]) {
    const r = spawnSync("sh", [script, ...args], { encoding: "utf8", env });
    expect([args[0], r.status, r.stdout]).toEqual([args[0], 3, ""]);
  }
});

// The database's own count of its steps (sqlite3's .stats), not the time, which depends on the
// machine. The indexes are the ones OpenCode 2.x makes.
for (const [where, write] of [["its messages", assistant], ["session_part", parts]]) test(`a read of 40 prompts from a long session with its replies in ${where} takes only their messages, not the whole session for each part of the answer`, () => {
  const o = open();
  o.db.run("create unique index session_message_session_seq_idx on session_message (session_id, seq)");
  o.db.run("create index session_message_session_type_seq_idx on session_message (session_id, type, seq)");
  o.db.run("create index session_message_session_time_created_id_idx on session_message (session_id, time_created, id)");
  o.db.run("create index session_message_time_created_idx on session_message (time_created)");
  o.db.transaction(() => {
    for (let i = 0; i < 600; i++) {
      user(o, `u${i}`, `prompt ${i}`, i * 10000);
      write(o, `a${i}`, i * 10000 + 1000, [text("Looking."), tool("bash")], { finish: "tool-calls" });
      write(o, `b${i}`, i * 10000 + 3000, [text(`reply ${i}`)]);
      idle(o, `i${i}`, i * 10000 + 5000);
    }
  })();
  const sql = readFileSync(join(root, "mods/agent-threads/core/opencode-read-v2.sql"), "utf8");
  const bind = Object.entries({ sid: `'${SID}'`, off: 300, win: 40, think: 1 }).flatMap(([k, v]) => ["-cmd", `.parameter set :${k} ${v}`]);
  const out = execFileSync("sqlite3", ["-readonly", "-batch", "-noheader", "-cmd", ".stats vmstep", ...bind, o.path], { encoding: "utf8", input: sql });
  expect(out.match(/"t":"prompt \d+"/g)).toEqual(Array.from({ length: 40 }, (_, i) => `"t":"prompt ${300 + i}"`));
  expect(out.match(/"t":"reply \d+"/g)).toEqual(Array.from({ length: 40 }, (_, i) => `"t":"reply ${300 + i}"`));
  // About 0.13 million; 0.6 to 10 million, by sqlite3's version, when each message looked for its
  // prompt. A sqlite3 before 3.37 prints no count.
  const steps = /VM-steps: (\d+)/.exec(out);
  if (steps) expect(Number(steps[1])).toBeLessThan(400000);
});
