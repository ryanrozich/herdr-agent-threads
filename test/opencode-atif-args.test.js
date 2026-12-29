// bun test: the ATIF export (core/atif.js) of an OpenCode session keeps each call's arguments.
// OpenCode's reader gives only a short summary, so the export takes the whole input from
// calls.sh (opencode.sh calls). An object is the arguments, an empty one included. Any other
// value says "not JSON", and a call with no input says "not read". Both versions: 1.x's part
// table and 2.x's session_message table, each built here by hand with made-up words.
import { test, expect, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { problems } from "./atif-schema.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
const SID = "ses_000001";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const NESTED = { filePath: "widgets.txt", limit: 3, flags: [true, null], note: "two\nlines, \"quoted\" — é" };

// Each call's id, its stored input (undefined: the row has none), and what the export says.
const CALLS = [
  ["call_object", NESTED, NESTED, undefined],
  ["call_empty", {}, {}, undefined],
  ["call_text", "{\"filePath\":", {}, "not JSON"],
  ["call_list", ["a", "b"], {}, "not JSON"],
  ["call_number", 7, {}, "not JSON"],
  ["call_false", false, {}, "not JSON"],
  ["call_null", null, {}, "not read"],
  ["call_missing", undefined, {}, "not read"],
];

const state = (input) => ({ status: "completed", ...(input === undefined ? {} : { input }), time: { start: T0 + 100, end: T0 + 200 } });
const tokens = { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } };
const times = { created: T0 + 100, completed: T0 + 900 };

function v1(db) {
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/plinth', 'Widgets', ?, ?, null)", [SID, T0, T0 + 900]);
  let n = 0;
  const msg = (id, t, data) => db.run("insert into message values (?, ?, ?, ?)", [id, SID, T0 + t, JSON.stringify(data)]);
  const part = (mid, data) => db.run("insert into part values (?, ?, ?, ?)", [`prt_${String(++n).padStart(6, "0")}`, mid, SID, JSON.stringify(data)]);
  msg("msg_000001", 0, { role: "user" });
  part("msg_000001", { type: "text", text: "Count the widgets" });
  msg("msg_000002", 100, { role: "assistant", parentID: "msg_000001", modelID: "glm-5.3", tokens, time: times, finish: "stop" });
  for (const [id, input] of CALLS) part("msg_000002", { type: "tool", tool: "read", callID: id, state: { ...state(input), output: "ok" } });
}

function v2(db) {
  db.run(`create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text,
    time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)`);
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  db.run("insert into session_v2 values (?, 'prj', null, '/home/dev/plinth', 'Widgets', ?, ?, null, null, null)", [SID, T0, T0 + 900]);
  const row = (id, type, seq, data) => db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [id, SID, type, seq, T0 + seq, T0 + seq, JSON.stringify(data)]);
  row("msg_000001", "user", 1, { time: { created: T0 }, text: "Count the widgets" });
  row("msg_000002", "assistant", 2, {
    time: times, model: { id: "glm-5.3", providerID: "opencode" }, finish: "stop", tokens,
    content: CALLS.map(([id, input]) => ({ type: "tool", id, name: "read", state: { ...state(input), content: [{ type: "text", text: "ok" }] }, time: times })),
  });
}

for (const [version, build] of [["1.x", v1], ["2.x", v2]]) {
  test(`opencode ${version}: the ATIF export keeps each call's arguments, and notes the ones it cannot give`, () => {
    const dir = mkdtempSync(join(tmpdir(), "threads-ocargs-"));
    try {
      const path = join(dir, "opencode.db");
      const db = new Database(path);
      build(db);
      db.close();
      const t = JSON.parse(execFileSync("bun", [join(core, "atif.js"), `${path}#${SID}`, "opencode"], { encoding: "utf8" }));
      expect(problems(t)).toEqual([]);
      const calls = t.steps.flatMap((st) => st.tool_calls ?? []);
      expect(calls.map((c) => [c.tool_call_id, c.arguments, c.extra?.arguments_unread]))
        .toEqual(CALLS.map(([id, , args, note]) => [id, args, note]));

      // The panel's own read prints no arguments line: only the export asks for one.
      const env = { ...process.env };
      delete env.THREADS_ARGS;
      const panel = execFileSync("sh", [join(core, "calls.sh"), `${path}#${SID}`, "opencode", ...CALLS.map(([id]) => id)], { encoding: "utf8", env });
      expect(panel.trim().split("\n").map((l) => JSON.parse(l).k).filter((k) => k === "args")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
