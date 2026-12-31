// bun test: an Antigravity planner step written PENDING and again DONE at the same step_index.
// The PENDING text is a draft: the pane (Chat and the Trajectory) and the ATIF export never show
// it. Its tool calls stay. Synthetic transcripts, with made-up words.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newSession, apply, parseChunk, reply } from "../mods/agent-threads/core/turns.js";
import { trajectories } from "../mods/agent-threads/core/trajectory.js";
import { problems } from "./atif-schema.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "..", "mods/agent-threads/core");
const ID = "00000000-0000-4000-8000-000000000108";
const at = (sec) => `2026-01-05T15:07:${String(sec).padStart(2, "0")}Z`;
const line = (o) => `${JSON.stringify(o)}\n`;
const user = (step, text, sec) => line({ step_index: step, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(sec), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
const plan = (step, status, sec, content, calls = []) => line({ step_index: step, source: "MODEL", type: "PLANNER_RESPONSE", status, created_at: at(sec),
  content, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, ...(calls.length ? { tool_calls: calls.map((name) => ({ name, args: {} })) } : {}) });

function file(body) {
  const f = join(mkdtempSync(join(tmpdir(), "threads-agydraft-")), "brain", ID, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, body);
  return f;
}
// One read of what the file has past the session's offset, as the pane follows it.
function read(f, env = {}, s = newSession(ID, f)) {
  const r = parseChunk(execFileSync("sh", [join(core, "extract.sh"), f, String(s.offset), String(1 << 20), "antigravity"], { encoding: "utf8", env: { ...process.env, ...env } }));
  for (const e of r.events) apply(s, e);
  s.offset += r.used;
  s.loaded = true;
  return s;
}
const exportOf = (f) => JSON.parse(execFileSync("bun", [join(core, "atif.js"), f, "antigravity"], { encoding: "utf8" }));
const everything = (f, s) => [s.turns, trajectories(s), exportOf(f)].map((x) => JSON.stringify(x));

// Both copies of the extractor: jq's and Node's.
for (const [name, env] of [["jq", {}], ["Node", { THREADS_NOJQ: "1" }]]) {
  test(`antigravity (${name}): a PENDING draft is replaced by the DONE text in Chat, the Trajectory and ATIF`, () => {
    const f = file(user(0, "Name the widget", 0) + plan(1, "PENDING", 1, "DRAFT-WORDS"));
    const s = read(f, env);
    expect(reply(s.turns[0])).toBe("");
    expect(s.turns[0].done).toBe(false);
    for (const x of everything(f, s)) expect(x).not.toContain("DRAFT-WORDS");

    appendFileSync(f, plan(1, "DONE", 4, "It is the gizmo."));
    read(f, env, s);
    expect(reply(s.turns[0])).toBe("It is the gizmo.");
    expect(s.turns[0].done).toBe(true);
    expect(s.turns[0].durationMs).toBe(4000);
    for (const x of everything(f, s)) {
      expect(x).toContain("It is the gizmo.");
      expect(x).not.toContain("DRAFT-WORDS");
    }
    expect(problems(exportOf(f))).toEqual([]);
  });

  test(`antigravity (${name}): a PENDING step keeps its tool calls without its text, and a draft never finished stays hidden`, () => {
    const f = file(user(0, "Read the widget", 0) + plan(1, "PENDING", 1, "DRAFT-BESIDE-CALL", ["view_file"])
      + user(2, "Never mind", 2) + plan(3, "PENDING", 3, "DRAFT-UNFINISHED") + user(4, "Stop", 4) + plan(5, "DONE", 5, "Stopped."));
    const s = read(f, env);
    expect(s.turns[0].toolNames).toEqual({ view_file: 1 });
    expect(s.turns[0].steps).toEqual([{ k: "group", calls: ["view_file"], ids: ["s1.0"], info: [{ in: null, at: Date.parse(at(1)), rt: null, f: null }], count: 1 }]);
    expect(s.turns.map((t) => reply(t))).toEqual(["", "", "Stopped."]);
    for (const x of everything(f, s)) expect(x).not.toContain("DRAFT-");
    expect(exportOf(f).steps.flatMap((st) => st.tool_calls ?? []).map((c) => c.tool_call_id)).toEqual(["s1.0"]);
  });
}
