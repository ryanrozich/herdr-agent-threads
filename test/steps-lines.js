// Made-up Claude Code lines for the Steps tab's tests: a session with one subagent call, and
// that subagent's own transcript, as Claude Code writes them (every line of a subagent's file
// is marked isSidechain). Used by test/steps.test.js and test/steps-tab.test.js.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
export const AGENT = "a0000000000000042";
const user = (s, content, more = {}) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content }, ...more });
const said = (s, id, content, stop = "tool_use", more = {}) => ({ type: "assistant", timestamp: at(s), sessionId: "s", message: { id, role: "assistant", model: "model-a", content, stop_reason: stop }, ...more });
const text = (t) => ({ type: "text", text: t });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const result = (id, content, bad = false) => [{ type: "tool_result", tool_use_id: id, content, ...(bad ? { is_error: true } : {}) }];
export function write(file, lines) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}
// The session: turn 1, then a turn whose Agent call started the subagent. done: the call came
// back with what the subagent said; otherwise it was started in the background and is still
// running, with Claude Code's launch result (which names the subagent) and no report yet.
// named: false leaves the launch result out, as for a subagent in the foreground that has not
// answered: the session does not name it yet.
export function sessionLines({ done = true, named = true, agent = AGENT } = {}) {
  const lines = [
    user(0, "First"), said(1, "m0", [text("Done one.")], "end_turn"),
    user(100, "Review the range math"),
    said(101, "m1", [text("Starting a review."), use("toolu_agent", "Agent", { description: "Review range math", prompt: "Review the range math in src/calendar.", subagent_type: "general-purpose" })]),
  ];
  if (done) lines.push(
    user(400, result("toolu_agent", `The range math is sound.\nagentId: ${agent}`), { toolUseResult: { status: "completed", agentId: agent, totalDurationMs: 250000, totalTokens: 12300 } }),
    said(401, "m2", [text("The review found nothing.")], "end_turn"),
  );
  else if (named) lines.push(user(102, result("toolu_agent", `Async agent launched successfully. agentId: ${agent}`), { toolUseResult: { isAsync: true, status: "async_launched", agentId: agent, description: "Review range math", prompt: "Review the range math in src/calendar." } }));
  return lines;
}
// The subagent's own transcript: `calls` calls, a text before call 1, before call 5 and at the
// end (3 texts), each call 2 s long; the calls numbered in `failed` came back as errors.
// open: the last call has no result yet.
export function subLines({ calls = 12, failed = [7], open = false, agent = AGENT } = {}) {
  const side = { isSidechain: true, agentId: agent };
  const lines = [user(102, "Review the range math in src/calendar.", side)];
  for (let i = 1; i <= calls; i++) {
    const s = 103 + i * 3;
    const before = i === 1 ? [text("Reading the module.")] : i === 5 ? [text("Now the tests.")] : [];
    lines.push(said(s, `s${i}`, [...before, use(`toolu_s${i}`, i % 3 ? "Read" : "Bash", i % 3 ? { file_path: `src/calendar/part${i}.ts` } : { command: `bun test part${i}` })], "tool_use", side));
    if (!(open && i === calls)) lines.push(user(s + 2, result(`toolu_s${i}`, failed.includes(i) ? "1 fail" : "ok", failed.includes(i)), side));
  }
  if (!open) lines.push(said(103 + calls * 3 + 4, "s-end", [text("The range math is sound.")], "end_turn", side));
  return lines;
}
// Writes the session at <dir>/<name>.jsonl and, with sub given, its subagent's transcript
// where Claude Code puts it. Returns the session's file.
export function writeSession(dir, name, { session = {}, sub = {} } = {}) {
  const file = write(join(dir, `${name}.jsonl`), sessionLines(session));
  if (sub) write(join(dir, name, "subagents", `agent-${session.agent ?? AGENT}.jsonl`), subLines({ ...sub, agent: session.agent ?? AGENT }));
  return file;
}
export const subPath = (file, agent = AGENT) => join(file.replace(/\.jsonl$/, ""), "subagents", `agent-${agent}.jsonl`);
