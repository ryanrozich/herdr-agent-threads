// bun test: the calls' times and outcomes in the Inspector's list for OpenCode (1.x and 2.x) and
// Antigravity, whose sessions keep them on the call itself. Made-up sessions only.
import { afterAll, test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { setup } from "./render-harness.js";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newSession, apply, parseChunk } from "../mods/agent-threads/core/turns.js";
import { ledgerTurn } from "../mods/agent-threads/core/ledger.js";
import { runLines } from "../mods/agent-threads/server/nojq.js";
import { callTiming, resultText, turnTiming } from "../mods/agent-threads/core/timing.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
// The pane's part, which needs the harness's gpui-kit.
const { TabViewMethods } = await import("../mods/agent-threads/tabview.js");

const core = join(import.meta.dir, "..", "mods/agent-threads/core");
const root = mkdtempSync(join(tmpdir(), "threads-calltimes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = () => mkdtempSync(join(root, "s-"));
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const SID = "ses_0003demo";

function follow(s, out) {
  const r = parseChunk(out);
  for (const e of r.events) apply(s, e);
  s.offset += r.used;
  s.loaded = true;
  return s;
}
// Each call's row: its name, start and time taken in ms, kind, and what came of it.
const rows = (s, live = false) => {
  const { head } = ledgerTurn(s, s.turns[0], 0, live, {});
  return { head, calls: head.steps.filter((r) => r.tool).map((r) => [r.tool, r.start, r.dur, r.lk, resultText(r)]) };
};
const readOpenCode = (path) => follow(newSession(SID, `${path}#${SID}`), execFileSync("sh", [join(core, "opencode.sh"), "read", path, SID, "0", "40"], { encoding: "utf8" }));

// tools: [name, status, exit, start, end, extra time], in ms from the prompt.
const TOOLS = [
  ["bash", "completed", 0, 100, 2100],
  ["bash", "completed", 1, 2200, 2450],
  ["bash", "completed", null, 2500, 2600],
  ["read", "completed", null, 2700, 2706],
  ["webfetch", "error", null, 2800, 2900],
  ["bash", "running", null, 3000, null],
];
const WANT = [
  ["bash", 100, 2000, "tool", "ok"],
  ["bash", 2200, 250, "failed", "failed"],
  ["bash", 2500, 100, "tool", "not recorded"],
  ["read", 2700, 6, "tool", "ok"],
  ["webfetch", 2800, 100, "failed", "failed"],
  ["bash", 3000, null, "running", "Running, no result yet"],
];

// A session with these calls, as 1.x and 2.x keep it.
function db1(tools) {
  const path = join(dir(), "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/shop', 'Widgets', 1, 2, null)", [SID]);
  const msg = (id, t, data) => db.run("insert into message values (?, ?, ?, ?)", [id, SID, T0 + t, JSON.stringify(data)]);
  const part = (id, mid, data) => db.run("insert into part values (?, ?, ?, ?)", [id, mid, SID, JSON.stringify(data)]);
  msg("msg_u1", 0, { role: "user" });
  part("prt_0", "msg_u1", { type: "text", text: "Count the widgets" });
  msg("msg_a1", 50, { role: "assistant", parentID: "msg_u1", time: { created: T0 + 50 } });
  tools.forEach(([tool, status, exit, start, end], i) => part(`prt_${i + 1}`, "msg_a1", { type: "tool", tool, callID: `call_${i}`,
    state: { status, input: { command: "SECRET-ARGS" }, output: "SECRET-OUT", metadata: exit == null ? {} : { exit }, time: { ...(start == null ? {} : { start: T0 + start }), ...(end == null ? {} : { end: T0 + end }) } } }));
  db.close();
  return path;
}
function db2(tools) {
  const path = join(dir(), "opencode.db");
  const db = new Database(path);
  db.run("create table session_v2 (id text primary key, directory text, title text, parent_id text, time_created integer, time_updated integer, time_archived integer, time_busy integer)");
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, data text)");
  db.run("insert into session_v2 values (?, '/home/dev/shop', 'Widgets', null, 1, 2, null, 1)", [SID]);
  const row = (id, seq, type, t, data) => db.run("insert into session_message values (?, ?, ?, ?, ?, ?)", [id, SID, type, seq, T0 + t, JSON.stringify(data)]);
  row("msg_u1", 1, "user", 0, { text: "Count the widgets", files: [] });
  row("msg_a1", 2, "assistant", 50, { time: { created: T0 + 50 }, content: tools.map(([name, status, exit, start, end], i) => ({ type: "tool", id: `call_${i}`, name,
    state: { status, input: { command: "SECRET-ARGS" }, content: [], metadata: exit == null ? {} : { exit } },
    // The last two have no time.ran, so their time.created stands.
    time: { ...(start == null ? {} : i < 4 ? { created: T0 + start - 40, ran: T0 + start } : { created: T0 + start }), ...(end == null ? {} : { completed: T0 + end }) } })) });
  db.close();
  return path;
}

test("OpenCode 1.x: the list has each call's start, time and outcome", () => {
  const path = db1(TOOLS);
  const { head, calls } = rows(readOpenCode(path), true);
  expect(calls).toEqual(WANT);
  expect([head.timed, head.fails]).toEqual([true, 2]);
});

test("OpenCode 2.x: the same, and a call starts when it ran, not when the model began to write it", () => {
  const path = db2(TOOLS);
  expect(rows(readOpenCode(path), true).calls).toEqual(WANT);
  // The call's own read says the same time.
  const out = execFileSync("sh", [join(core, "calls.sh"), `${path}#${SID}`, "opencode", "call_1"], { encoding: "utf8" }).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  expect(out.find((x) => x.k === "out").ms).toBe(250);
});

// A shell command the person typed after "!" is a call too, by a row of its own. One that still runs
// has no times: a read cannot come back to it once another turn came after it, and it would have a
// start without an end for good.
test("OpenCode 2.x: a typed shell command has its times and its outcome once it has ended", () => {
  const row = (id, seq, status, exit, ended = true) => [id, SID, "shell", seq, T0 + seq * 1000, JSON.stringify({ command: "SECRET-ARGS", status, ...(exit == null ? {} : { exit }),
    time: { created: T0 + seq * 1000, ...(status === "running" || !ended ? {} : { completed: T0 + seq * 1000 + 250 }) } })];
  const shell = (...ends) => {
    const path = db2([]);
    const db = new Database(path);
    db.run("delete from session_message");
    ends.forEach(([status, exit, ended], i) => db.run("insert into session_message values (?, ?, ?, ?, ?, ?)", row(`msg_s${i}`, i + 1, status, exit, ended)));
    db.close();
    const s = readOpenCode(path);
    return s.turns.map((t, i) => ledgerTurn(s, t, i, i === s.turns.length - 1, {}).head.steps.filter((r) => r.tool).map((r) => [r.start, r.dur, r.lk, resultText(r)])[0]);
  };
  expect(shell(["exited", 0], ["exited", 2], ["running"])).toEqual([[0, 250, "tool", "ok"], [0, 250, "failed", "failed"], [null, null, "running", "Running, no result yet"]]);
  // It ran on while another turn came: no times, and its own read says what came of it.
  expect(shell(["running"], ["exited", 0])[0]).toEqual([null, null, "tool", "not recorded"]);
  // It ended and its end time is missing: the same as the last row and with another after it.
  const last = shell(["exited", 0, false])[0];
  expect(last).toEqual([null, null, "tool", "not recorded"]);
  expect(shell(["exited", 0, false], ["exited", 0])[0]).toEqual(last);
});

// A finished call with no time to use: its end is missing or before its start (the clock was set
// back), or its start is.
const ODD = [
  ["read", "completed", null, 100, null],
  ["bash", "completed", 0, 5000, 4500],
  ["webfetch", "error", null, null, 5600],
  ["read", "completed", null, null, null],
  ["bash", "completed", 1, null, null],
  ["task", "completed", null, 6000, null],
  ["bash", "running", null, null, null],
  ["bash", "completed", 0, 7000, 7100],
  ["read", "running", null, 8000, null],
];
for (const [name, db] of [["1.x", db1], ["2.x", db2]]) test(`OpenCode ${name}: a finished call with no usable time is never one with no result, and a failed one is failed`, () => {
  const s = readOpenCode(db(ODD));
  const { head, calls } = rows(s);
  expect(calls).toEqual([
    ["read", 100, null, "tool", "not recorded"],
    ["bash", 5000, null, "tool", "not recorded"],
    ["webfetch", null, null, "failed", "failed"],
    ["read", null, null, "tool", "not recorded"],
    ["bash", null, null, "failed", "failed"],
    ["Agent", 6000, null, "subagent", "not recorded"],
    // These two never ended.
    ["bash", null, null, "noresult", "No result"],
    ["bash", 7000, 100, "tool", "ok"],
    ["read", 8000, null, "noresult", "No result"],
  ]);
  expect(head.fails).toBe(2);
  const took = (r) => callTiming(head, r, null, "opencode").blocks[0].rows.filter((x) => ["Ended", "Took"].includes(x.label));
  const [read] = head.steps.filter((r) => r.tool);
  expect(took(read)).toEqual([{ label: "Took", value: "not recorded" }]);
  // The call as the pane reads it for its detail says how it came out.
  expect([{ good: true }, { failed: true }].map((x) => resultText(read, x))).toEqual(["ok", "failed"]);
  // The same turn while it runs: only the calls that did not end run.
  expect(rows(s, true).calls.map((r) => r[3])).toEqual(["tool", "tool", "failed", "tool", "failed", "subagent", "running", "tool", "running"]);
});

test("the Timing tab says whose times it shows", () => {
  const s = readOpenCode(db1([["bash", "completed", 0, 100, 2100], ["task", "completed", null, 3000, 9000]]));
  const h = ledgerTurn(s, s.turns[0], 0, false, {}).head;
  const [bash, task] = h.steps.filter((r) => r.tool);
  const note = (r, agent) => callTiming(h, r, null, agent).blocks[0].note;
  for (const agent of ["opencode", "antigravity"]) expect(note(bash, agent)).toBe("The times are the session's own: when the call began and when it ended.");
  expect(note(task, "opencode")).toBe("The start is the session's own time stamp. Took is the time until the subagent's call came back.");
  // The other agents' words are as they were.
  for (const agent of ["claude", "codex", "cursor", null]) {
    expect(note(bash, agent)).toBe("The times are the session's own time stamps: when the call's line and its result's line were written.");
    expect(note(task, agent)).toBe("The start is the session's own time stamp. Took is the subagent's own figure for how long it ran.");
  }
  // The tab knows the agent by the session's file.
  const pane = { sessions: [s], headOf: () => h, dsheet: null };
  expect(TabViewMethods.prototype.tabSheet.call(pane, bash, "timing").blocks[0].note).toBe(note(bash, "opencode"));
});

test("Antigravity: past 5,000 calls the oldest leaves the list, never one that still runs", () => {
  const s = newSession("a", "a");
  const u = (i) => ({ k: "u", n: "run_command", id: `s${i}.0`, r: `r${i}`, ts: new Date(T0 + i * 1000).toISOString() });
  const x = (i) => ({ k: "x", id: `r${i}`, at: null, ts: new Date(T0 + i * 1000 + 500).toISOString(), f: null });
  for (let i = 0; i < 4999; i++) {
    if (i % 100 === 0) apply(s, { k: "p", o: "human", ts: new Date(T0 + i * 1000).toISOString(), t: `Shelf ${i}` });
    apply(s, u(i)); apply(s, x(i));
  }
  // One step's four calls, the 5,000th to the 5,003rd, whose results come after all of them.
  apply(s, { k: "p", o: "human", ts: new Date(T0 + 4999e3).toISOString(), t: "The last shelf" });
  for (const i of [5000, 5001, 5002, 5003]) apply(s, u(i));
  for (const i of [5000, 5001, 5002, 5003]) apply(s, x(i));
  expect(rows({ ...s, turns: [s.turns.at(-1)] }).calls.map((r) => r[2])).toEqual([500, 500, 500, 500]);
  expect(s.calls.size).toBe(5000);
});

const at = (sec) => `2026-01-05T15:07:${String(sec).padStart(2, "0")}Z`;
// agy writes these two in the machine's own zone.
const own = (sec) => `2026-01-05T09:07:${String(sec).padStart(2, "0")}-06:00`;
const line = (o) => `${JSON.stringify(o)}\n`;
const ask = line({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(0), content: "<USER_REQUEST>\nCount the widgets\n</USER_REQUEST>" });
const plan = (step, sec, names, args = {}) => line({ step_index: step, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(sec), tool_calls: names.map((name) => ({ name, args })) });
const result = (step, status, sec, content, type = "GENERIC") => line({ step_index: step, source: "MODEL", type, status, created_at: at(sec), content });
const times = (a, b) => `Created At: ${own(a)}\n${b == null ? "" : `Completed At: ${own(b)}\n`}`;

// Both copies of the extractor: jq's and Node's.
for (const [name, env] of [["jq", {}], ["Node", { THREADS_NOJQ: "1" }]]) {
  const read = (f, s = newSession("a", f)) => follow(s, execFileSync("sh", [join(core, "extract.sh"), f, String(s.offset), String(1 << 20), "antigravity"], { encoding: "utf8", env: { ...process.env, ...env } }));
  const file = (body) => {
    const f = join(dir(), "antigravity-cli", "brain", "00000000-0000-4000-8000-000000000922", ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body);
    return f;
  };

  test(`Antigravity (${name}): each call gets the times and failure of its own result step, from its time lines`, () => {
    const f = file(ask + plan(1, 1, ["run_command", "write_to_file", "view_file", "run_command"])
      + result(2, "DONE", 9, `${times(3, 9)}SECRET-OUT "type":"X"\nCompleted At: ${own(50)}`) + result(3, "DONE", 11, "SECRET-OUT", "CODE_ACTION")
      + result(4, "ERROR", 12, times(12, 12)) + result(5, "RUNNING", 13, `${times(13)}SECRET-OUT`));
    const s = read(f);
    const { head, calls } = rows(s, true);
    expect(calls).toEqual([
      ["run_command", 3000, 6000, "tool", "not recorded"],
      // No time lines: from the model's step to the result's.
      ["write_to_file", 1000, 10000, "tool", "not recorded"],
      ["view_file", 12000, 0, "failed", "failed"],
      ["run_command", 1000, null, "running", "Running, no result yet"],
    ]);
    expect([head.timed, head.fails]).toEqual([true, 1]);
    expect(JSON.stringify(s.turns)).not.toContain("SECRET");
    // The running call ends in a later read, and its step written again replaces what it said.
    appendFileSync(f, result(5, "ERROR", 20, times(13, 20)));
    expect(rows(read(f, s)).calls[3]).toEqual(["run_command", 13000, 7000, "failed", "failed"]);
    appendFileSync(f, result(5, "DONE", 25, times(13, 25)));
    expect(rows(read(f, s)).calls[3]).toEqual(["run_command", 13000, 12000, "tool", "not recorded"]);
  });

  test(`Antigravity (${name}): a time that is none is left out, and a call whose input holds a step's type stays`, () => {
    const s = read(file(ask + plan(1, 1, ["run_command", "run_command"], { note: { type: "GENERIC" } })
      + result(2, "DONE", 9, "Created At: 0\nCompleted At: 0\nSECRET-OUT") + result(3, "DONE", 8, times(9, 5))));
    const { head, calls } = rows(s);
    expect(calls).toEqual([["run_command", 1000, 8000, "tool", "not recorded"], ["run_command", null, null, "tool", "not recorded"]]);
    expect(turnTiming(head).blocks[0].rows.find((r) => r.label === "In tools").value).toBe("at least 8.0s");
  });

  test(`Antigravity (${name}): a result with no time at all still ends its call, and fails it`, () => {
    const bare = (step, status) => line({ step_index: step, source: "MODEL", type: "GENERIC", status, content: "SECRET-OUT" });
    const untimed = line({ step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "view_file", args: {} }] });
    const f = file(ask + plan(1, 1, ["run_command", "run_command", "run_command"]) + bare(2, "DONE") + bare(3, "ERROR") + untimed + bare(6, "FAILED"));
    const s = read(f);
    expect(rows(s).calls).toEqual([
      ["run_command", 1000, null, "tool", "not recorded"], ["run_command", 1000, null, "failed", "failed"],
      // Its result never came.
      ["run_command", 1000, null, "noresult", "No result"], ["view_file", null, null, "failed", "failed"],
    ]);
    // Its step written again with a time: the time counts, in a read that follows as in a fresh one.
    appendFileSync(f, result(2, "DONE", 9, times(3, 9)) + result(4, "DONE", 12, times(10, 12)));
    expect(rows(read(f, s)).calls.map((r) => r[2])).toEqual([6000, null, 2000, null]);
    // done stands only on the two that still have no time.
    expect(s.turns[0].steps.flatMap((g) => g.info ?? []).map((x) => x.done ?? false)).toEqual([false, true, false, true]);
    expect(JSON.stringify(s.turns.map(({ v, ...t }) => t))).toBe(JSON.stringify(read(f).turns.map(({ v, ...t }) => t)));
  });
}

test("Antigravity: words after the time on a time line are output, also with neither perl nor Node", () => {
  const f = join(dir(), "transcript_full.jsonl");
  writeFileSync(f, ask + plan(1, 1, ["run_command", "run_command"])
    + result(2, "DONE", 9, `Created At: ${own(3)} SECRET-OUT\nCompleted At: ${own(8)}`) + result(3, "DONE", 11, `Created At: ${own(4)}\nCompleted At: ${own(10)} SECRET-OUT\n`));
  const bin = join(dir(), "bin");
  mkdirSync(bin);
  for (const d of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(d); } catch { continue; }
    for (const n of names) if (!/^(perl|node$|nodejs$)/.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(d, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  const read = (env) => execFileSync("sh", [join(core, "extract.sh"), f, "0", String(1 << 20), "antigravity"], { encoding: "utf8", env: { ...process.env, ...env } }).replace(',"noperl":true', "");
  const bare = read({ PATH: bin });
  expect(bare).not.toContain("SECRET");
  expect(bare.split("\n").filter((l) => l.includes('"k":"x"')).map((l) => JSON.parse(l)).map((e) => [e.at, e.ts])).toEqual([[null, at(9)], [own(4), at(11)]]);
  for (const env of [{}, { THREADS_NOJQ: "1" }]) expect(read(env)).toBe(bare);
  // The same program in Node, over the whole lines too.
  const whole = readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.stringify(l)).join("\n");
  expect(runLines("extract-agy", whole, {}).out).toEqual(bare.trim().split("\n").slice(2));
});
