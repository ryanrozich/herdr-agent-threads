// bun test: the calls' times and outcomes in the Inspector's list for OpenCode (1.x and 2.x) and
// Antigravity, whose sessions keep them on the call itself. Made-up sessions only.
import { afterAll, test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newSession, apply, parseChunk } from "../mods/agent-threads/core/turns.js";
import { ledgerTurn } from "../mods/agent-threads/core/ledger.js";
import { resultText, turnTiming } from "../mods/agent-threads/core/timing.js";

setDefaultTimeout(TEST_LIMIT_MS);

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

test("OpenCode 1.x: the list has each call's start, time and outcome", () => {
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
  TOOLS.forEach(([tool, status, exit, start, end], i) => part(`prt_${i + 1}`, "msg_a1", { type: "tool", tool, callID: `call_${i}`,
    state: { status, input: { command: "SECRET-ARGS" }, output: "SECRET-OUT", metadata: exit == null ? {} : { exit }, time: { start: T0 + start, ...(end == null ? {} : { end: T0 + end }) } } }));
  db.close();
  const { head, calls } = rows(readOpenCode(path), true);
  expect(calls).toEqual(WANT);
  expect([head.timed, head.fails]).toEqual([true, 2]);
});

test("OpenCode 2.x: the same, and a call starts when it ran, not when the model began to write it", () => {
  const path = join(dir(), "opencode.db");
  const db = new Database(path);
  db.run("create table session_v2 (id text primary key, directory text, title text, parent_id text, time_created integer, time_updated integer, time_archived integer, time_busy integer)");
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, data text)");
  db.run("insert into session_v2 values (?, '/home/dev/shop', 'Widgets', null, 1, 2, null, 1)", [SID]);
  const row = (id, seq, type, t, data) => db.run("insert into session_message values (?, ?, ?, ?, ?, ?)", [id, SID, type, seq, T0 + t, JSON.stringify(data)]);
  row("msg_u1", 1, "user", 0, { text: "Count the widgets", files: [] });
  row("msg_a1", 2, "assistant", 50, { time: { created: T0 + 50 }, content: TOOLS.map(([name, status, exit, start, end], i) => ({ type: "tool", id: `call_${i}`, name,
    state: { status, input: { command: "SECRET-ARGS" }, content: [], metadata: exit == null ? {} : { exit } },
    // The last two have no time.ran, so their time.created stands.
    time: { ...(i < 4 ? { created: T0 + start - 40, ran: T0 + start } : { created: T0 + start }), ...(end == null ? {} : { completed: T0 + end }) } })) });
  db.close();
  expect(rows(readOpenCode(path), true).calls).toEqual(WANT);
  // The call's own read says the same time.
  const out = execFileSync("sh", [join(core, "calls.sh"), `${path}#${SID}`, "opencode", "call_1"], { encoding: "utf8" }).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  expect(out.find((x) => x.k === "out").ms).toBe(250);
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
}
