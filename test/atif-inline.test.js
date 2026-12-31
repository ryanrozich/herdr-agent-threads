// bun test: the export with the helpers' steps inline (core/atif.js --inline-helpers), as
// Harbor's Claude converter writes them: every helper step in the main step list, marked with
// its helper. The export without the option stays nested. Made-up sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inlineHelpers } from "../mods/agent-threads/core/atif.js";
import { problems } from "./atif-schema.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const atifJs = join(root, "mods/agent-threads/core/atif.js");
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
const run = (...args) => JSON.parse(execFileSync("bun", [atifJs, ...args], { encoding: "utf8", maxBuffer: 64 << 20 }));

// The synthetic Claude session with three Agent calls, two of which have a helper's transcript.
// `more` names further helpers' transcripts, which no call names.
function session(more = []) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-inline-")), "claude.jsonl");
  const sid = "00000000-0000-4000-8000-000000000042";
  execFileSync("bun", [join(root, "test/make-fixture.js"), file, sid, "/Users/dev/acme-web", "--subagents"]);
  const named = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .flatMap((l) => (l.toolUseResult?.agentId ? [l.toolUseResult.agentId] : [])).slice(0, 2);
  const subs = join(file.replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(subs, { recursive: true });
  [...named, ...more].forEach((agentId, k) => {
    let n = 0;
    const line = (type, sec, message) => ({ type, isSidechain: true, agentId, sessionId: sid, uuid: `00000000-0000-4000-a${k}00-${String(++n).padStart(12, "0")}`, timestamp: new Date(Date.UTC(2026, 10, 1, 10, k * 10, sec)).toISOString(), message });
    const said = (sec, content, stop) => line("assistant", sec, { id: `msg_${k}_${sec}`, role: "assistant", model: "claude-sonnet-5-5", content, stop_reason: stop, usage: { input_tokens: 4, output_tokens: 50 } });
    writeFileSync(join(subs, `agent-${agentId}.jsonl`), jsonl([
      line("user", 0, { role: "user", content: ["Review range math in src/calendar.", "Check time zones in src/calendar."][k] ?? "Look around." }),
      said(3, [{ type: "tool_use", id: `toolu_${k}`, name: "Grep", input: { pattern: "range" } }], "tool_use"),
      line("user", 5, { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${k}`, content: "range.ts:12" }] }),
      said(10, [{ type: "text", text: ["The range math is right.", "Time zones are handled."][k] ?? "Nothing more." }], "end_turn"),
    ]));
  });
  return { file, named };
}

const results = (t) => t.steps.flatMap((s) => s.observation?.results ?? []);
const helperSteps = (t) => t.steps.filter((s) => s.extra.is_sidechain);
const sum = (steps) => steps.reduce((a, s) => a + (s.metrics?.completion_tokens ?? 0), 0);

test("inline: every helper step is in the main step list, marked with its helper, in time order, each with its own time", () => {
  const { file, named } = session();
  const nested = run(file);
  const t = run("--inline-helpers", file);
  expect(problems(t)).toEqual([]);
  expect(t.steps).toHaveLength(26);
  expect(t.final_metrics.total_steps).toBe(26);
  expect(Object.hasOwn(t, "subagent_trajectories")).toBe(false);
  expect(results(t).filter((r) => r.subagent_trajectory_ref)).toEqual([]);
  expect(helperSteps(t).map((s) => s.extra.agent_id)).toEqual(named.flatMap((id) => [id, id, id]));
  expect(t.steps.filter((s) => !s.extra.is_sidechain && Object.hasOwn(s.extra, "agent_id"))).toEqual([]);
  const times = t.steps.map((s) => s.timestamp).filter(Boolean);
  expect(times).toEqual([...times].sort());
  const before = [nested, ...nested.subagent_trajectories].flatMap((x) => x.steps.map((s) => s.timestamp));
  expect(t.steps.map((s) => s.timestamp).sort()).toEqual(before.sort());
  // The totals are the nested export's, which count the helpers too.
  expect(t.final_metrics).toEqual({ ...nested.final_metrics, total_steps: 26 });
});

test("inline: without the option the export stays nested", () => {
  const t = run(session().file);
  expect(t.steps).toHaveLength(20);
  expect(t.subagent_trajectories.map((x) => x.steps.length)).toEqual([3, 3]);
  expect(results(t).filter((r) => r.subagent_trajectory_ref)).toHaveLength(2);
});

test("inline: a transcript no call names is inlined too, listed by its id and counted in the totals", () => {
  const stray = "a00000000000000ff";
  const t = run("--inline-helpers", session([stray]).file);
  expect(problems(t)).toEqual([]);
  expect(t.steps).toHaveLength(29);
  expect(helperSteps(t).filter((s) => s.extra.agent_id === stray)).toHaveLength(3);
  expect(t.extra.subagents_no_call_names.map((u) => Object.keys(u))).toEqual([["hint", "trajectory_id"]]);
  expect(t.extra.subagents_no_call_names[0].trajectory_id).toBe(stray);
  expect(t.final_metrics.total_completion_tokens).toBe(sum(t.steps));
  expect(t.notes).toContain("has its steps inline");
  expect(t.notes).not.toContain("not counted");
});

test("inline: a helper's own helper is marked with its own id, and no session's steps change order for a time that is missing or earlier", () => {
  const at = (sec) => `2026-11-01T09:00:${String(sec).padStart(2, "0")}.000Z`;
  const step = (message, sec, ...calls) => ({ message, ...(sec == null ? {} : { timestamp: at(sec) }), ...(calls.length ? { observation: { results: calls.map((id) => ({ subagent_trajectory_ref: [{ trajectory_id: id }] })) } } : {}), extra: {} });
  const t = inlineHelpers({
    steps: [step("ask", 1), step("call", 10, "child"), step("untimed", null), step("earlier", 2), step("end", 40)],
    subagent_trajectories: [{
      trajectory_id: "child",
      steps: [step("child untimed", null), step("child call", 20, "grand"), step("child end", 30)],
      subagent_trajectories: [{ trajectory_id: "grand", steps: [step("grand", 25)] }],
    }],
  });
  expect(t.steps.map((s) => [s.step_id, s.message, s.extra.agent_id])).toEqual([
    [1, "ask", undefined], [2, "call", undefined], [3, "untimed", undefined], [4, "earlier", undefined],
    [5, "child untimed", "child"], [6, "child call", "child"], [7, "grand", "grand"], [8, "child end", "child"], [9, "end", undefined],
  ]);
});
