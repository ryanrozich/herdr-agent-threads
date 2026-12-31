// bun test: the export attaches every call of a long run to its step. A helper that makes more
// than STEP_CALLS calls with no text between them has each of them in its trajectory, with its
// result; the pane's reader still names the first STEP_CALLS only. Made-up sessions.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, STEP_CALLS } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const atifJs = join(import.meta.dir, "../mods/agent-threads/core/atif.js");
const SID = "00000000-0000-4000-8000-000000000044";
const AGENT = "a0000000000000044";
const CALLS = 212;

// A Claude Code session whose one Agent call started a helper, which made CALLS calls, one per
// reply, each with its result and no text between them.
function session(dir) {
  let n = 0;
  const line = (side, type, message, more = {}) => ({
    type, sessionId: SID, uuid: `00000000-0000-4000-a000-${String(++n).padStart(12, "0")}`,
    timestamp: new Date(Date.UTC(2026, 10, 1, 9) + n * 1000).toISOString(),
    ...(side ? { isSidechain: true, agentId: AGENT } : {}), message, ...more,
  });
  const call = (side, id, name, input) => line(side, "assistant", { id: `msg_${id}`, role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" });
  const result = (side, id, content, more) => line(side, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, more);
  const said = (side, id, text) => line(side, "assistant", { id, role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text }], stop_reason: "end_turn" });
  const prompt = "Read every file of the booking module.";

  const main = [
    line(false, "user", { role: "user", content: "Check the booking module." }, { origin: { kind: "human" } }),
    call(false, "toolu_agent", "Agent", { description: "Read the module", prompt }),
    result(false, "toolu_agent", "All read.", { toolUseResult: { status: "completed", agentId: AGENT } }),
    said(false, "msg_done", "The module is fine."),
  ];
  const helper = [line(true, "user", { role: "user", content: prompt })];
  for (let i = 1; i <= CALLS; i++) {
    helper.push(call(true, `toolu_read_${i}`, "Read", { file_path: `src/booking/part${i}.ts` }), result(true, `toolu_read_${i}`, `part ${i}`));
  }
  helper.push(said(true, "msg_back", "All read."));

  const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
  const file = join(dir, `${SID}.jsonl`);
  mkdirSync(join(dir, SID, "subagents"), { recursive: true });
  writeFileSync(file, jsonl(main));
  writeFileSync(join(dir, SID, "subagents", `agent-${AGENT}.jsonl`), jsonl(helper));
  return file;
}

test("atif: a helper's calls past STEP_CALLS are all in its trajectory, each with its result", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-helper-calls-"));
  try {
    const t = JSON.parse(execFileSync("bun", [atifJs, session(dir)], { encoding: "utf8", maxBuffer: 64 << 20 }));
    const helper = t.subagent_trajectories[0];
    const want = Array.from({ length: CALLS }, (_, i) => `toolu_read_${i + 1}`);
    expect(helper.steps.flatMap((s) => s.tool_calls ?? []).map((c) => c.tool_call_id)).toEqual(want);
    const results = helper.steps.flatMap((s) => s.observation?.results ?? []);
    expect(results.map((r) => [r.source_call_id, r.content])).toEqual(want.map((id, i) => [id, `part ${i + 1}`]));
    expect(results.filter((r) => r.extra?.no_result || !r.extra?.result_ts)).toEqual([]);
    expect(helper.steps.filter((s) => s.extra?.calls_not_listed)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the pane's reader still names only the first STEP_CALLS calls of a run", () => {
  const s = newSession("s", "f");
  apply(s, { k: "p", o: "human", t: "Check the booking module." });
  for (let i = 0; i < CALLS; i++) apply(s, { k: "u", n: "Read", id: `toolu_read_${i}` });
  const [group] = s.turns[0].steps;
  expect([group.calls.length, group.ids.length, group.count]).toEqual([STEP_CALLS, STEP_CALLS, CALLS]);
});
