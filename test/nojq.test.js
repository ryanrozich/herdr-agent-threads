// bun test: the jq programs in JavaScript (server/nojq.js), for a machine with Node and no jq.
// Each program gets the same input as its jq source, and both outputs must be the same values
// line by line (jq keeps a number as it was written, so 1.0 and 1 count as the same). The
// scripts take the Node path when jq is missing, or with THREADS_NOJQ=1, as here.
import { test, expect, setDefaultTimeout } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { modDir } from "./render-harness.js";

// Each test here starts many shells, jqs and Nodes one after another, which takes more than bun's
// 5 s on a machine with other work. The limit only ends a hung run.
setDefaultTimeout(60000);

const core = join(modDir, "core");
const NOJQ = join(modDir, "server/nojq.js");
const hasJq = spawnSync("sh", ["-c", "command -v jq"]).status === 0;
const tmp = () => mkdtempSync(join(tmpdir(), "threads-nojq-"));
const J = (x) => JSON.stringify(x);

// Output lines as comparable values: JSON parsed and written again, other text as it is.
const values = (out) => out.split("\n").filter((l) => l !== "").map((l) => { try { return J(JSON.parse(l)); } catch { return l; } });
function run(cmd, args, input, env = {}) {
  // THREADS_NOJQ is 0 unless a run sets it, so the jq side stays jq under THREADS_NOJQ=1 bun test.
  const r = spawnSync(cmd, args, { input, encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { out: r.stdout ?? "", err: r.stderr ?? "", code: r.status };
}
// jq's input: each line as a JSON string (core/lines.pl).
const asLines = (lines) => run("perl", [join(core, "lines.pl")], `${lines.join("\n")}\n`).out;
// The same program through jq and through nojq.js, over the same input.
function both(name, jqArgs, input, env = {}) {
  const a = run("jq", jqArgs, input, env);
  const b = run("node", [NOJQ, name, ...jqArgs], input, env);
  return { jq: values(a.out), node: values(b.out), codes: [a.code, b.code] };
}
function same(name, jqArgs, input, env = {}) {
  const r = both(name, jqArgs, input, env);
  expect(r.node).toEqual(r.jq);
  expect(r.codes[1]).toBe(r.codes[0]);
  return r.jq;
}
const prog = (file) => ["-c", "-f", join(core, file)];

const TS = "2026-11-01T09:00:00.000Z";
const big = "x".repeat(200010);
const emoji = "😀".repeat(30) + "é".repeat(100);
// Claude Code lines that reach each branch of extract.jq, and some that do not parse.
const CLAUDE = [
  { type: "user", message: { content: "Fix the build" }, uuid: "u1", timestamp: TS },
  { type: "user", message: { content: [{ type: "text", text: "with image" }, { type: "image", source: { media_type: "image/png" } }] }, uuid: "u2", imagePasteIds: [1], timestamp: TS },
  { type: "user", message: { content: [{ type: "image", source: "bad" }] }, uuid: "u3", timestamp: TS },
  { type: "user", message: { content: "<command-name>/review</command-name><command-args>42</command-args>" }, uuid: "u4", timestamp: TS },
  { type: "user", message: { content: "  <command-message>x</command-message>" }, uuid: "u5", timestamp: TS },
  { type: "user", message: { content: "<command-message>only</command-message>" }, origin: { kind: "sdk" }, uuid: "u6", timestamp: TS },
  { type: "user", message: { content: "<command-args>  </command-args>" }, origin: { kind: "human" }, timestamp: TS },
  { type: "user", message: { content: "[Request interrupted by user]" }, timestamp: TS },
  { type: "user", message: { content: "<task-notification><task-id>a1</task-id><status>completed</status><duration_ms>12</duration_ms><subagent_tokens>x</subagent_tokens></task-notification>" }, timestamp: TS },
  { type: "user", message: { content: "<task-notification><task-id>a2</task-id><status>failed</status></task-notification>" }, origin: { kind: "task-notification" }, timestamp: TS },
  { type: "user", message: { content: "<task-notification><task-id>a3</task-id><status>x</status></task-notification>" }, origin: "weird", timestamp: TS },
  { type: "user", message: { content: "hello peer" }, origin: { kind: "peer", name: "general-purpose" }, uuid: "u7", timestamp: TS },
  { type: "user", message: { content: "from a channel" }, origin: { kind: "channel" }, timestamp: TS },
  { type: "user", message: { content: "<local-command-stdout>x</local-command-stdout>" }, timestamp: TS },
  { type: "user", message: { content: "Another Claude session says hi" }, timestamp: TS },
  { type: "user", message: { content: "" }, timestamp: TS },
  { type: "user", message: { content: big }, timestamp: TS },
  { type: "user", message: { content: emoji }, timestamp: TS },
  { type: "user", isMeta: true, parentUuid: "p1", turnOrigin: "scheduled", message: { content: "tick" }, timestamp: TS },
  { type: "user", isMeta: true, parentUuid: "p2", message: { content: "skill text" }, timestamp: TS },
  { type: "user", isMeta: true, origin: { kind: "peer" }, message: { content: "peer meta" }, timestamp: TS },
  { type: "user", isCompactSummary: true, message: { content: "summary" }, timestamp: TS },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "  first   line\nsecond", is_error: true }] }, timestamp: TS },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: `${"word ".repeat(30)}` }] }, { type: "tool_result", tool_use_id: "t3", content: "x" }] }, timestamp: TS },
  { type: "user", toolUseResult: { agentId: "agent-1", status: "async_launched", resolvedModel: "m" }, message: { content: [{ type: "tool_result", tool_use_id: "t4", content: "launched" }] }, timestamp: TS },
  { type: "user", toolUseResult: { agentId: "agent-2", status: "teammate_spawned" }, message: { content: [{ type: "tool_result", tool_use_id: "t5", content: "" }] }, timestamp: TS },
  { type: "user", toolUseResult: "text", message: { content: [{ type: "tool_result", tool_use_id: "t6", content: [{ type: "text", text: "\n\n  " }] }] }, timestamp: TS },
  { type: "_x", ts: TS, ids: ["t7"], err: false, o: "ok then\\nmore" },
  { type: "_x", ts: TS, ids: ["t8", "t9"], err: true },
  { type: "_x", ts: null, ids: ["t10", 3], err: false },
  { type: "assistant", message: { id: "m1", model: "claude-x", content: [{ type: "thinking", thinking: "  hmm  " }, { type: "text", text: "Done." }, { type: "tool_use", name: "Bash", id: "t1", input: { command: "ls   -la\n\tdir" } }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 5 } }, effort: "high", timestamp: TS },
  { type: "assistant", apiBlockIndex: 1, message: { id: "m1", model: "claude-x", content: [{ type: "redacted_thinking" }, { type: "tool_use", name: "Read", id: "t2", input: { other: 1, note: "a note" } }, { type: "tool_use", name: "X", id: "t3", input: "str" }, { type: "tool_use", name: "Y", id: "t4" }], usage: { input_tokens: 1 } }, timestamp: TS },
  { type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "API Error" }] }, timestamp: TS },
  { type: "assistant", isApiErrorMessage: true, message: { content: "rate limited" }, timestamp: TS },
  { type: "assistant", message: { content: "not a list", stop_reason: "end_turn" }, timestamp: TS },
  { type: "system", subtype: "turn_duration", durationMs: 1500, timestamp: TS },
  { type: "system", subtype: "stop_hook_summary", timestamp: TS },
  { type: "system", subtype: "compact_boundary", timestamp: TS },
  { type: "attachment", attachment: { type: "queued_command", prompt: "queued one", origin: { kind: "human" } }, uuid: "q1", timestamp: TS },
  { type: "attachment", attachment: { type: "queued_command", prompt: [{ type: "text", text: "peer q" }], origin: { kind: "peer", name: "rev" } }, uuid: "q2" },
  { type: "attachment", attachment: { type: "queued_command", isMeta: true, prompt: "x", origin: { kind: "scheduled" }, timestamp: TS } },
  { type: "attachment", attachment: { type: "queued_command", prompt: "<task-notification><task-id>b</task-id><status>done</status></task-notification>" } },
  { type: "attachment", attachment: { type: "queued_command", prompt: "x", commandMode: "bash" } },
  { type: "attachment", attachment: "plain" },
  { type: "custom-title", customTitle: "My title" },
  { type: "agent-name", agentName: "reviewer" },
  { type: "agent-name", agentName: "" },
  { type: "user", isSidechain: true, message: { content: "side" }, timestamp: TS },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t11", content: "said\nagentId: abc_1\nmore" }, { type: "text", text: "fork prompt" }] }, timestamp: TS },
  { type: "user", isMeta: true, uuid: "skill-1", message: { content: "skill prompt" }, timestamp: TS },
];
const RAW_BAD = ["not json", "[1,2]", "null", "\"a string\"", "{\"type\":\"user\",\"message\":\"str\"}", "{\"type\":\"assistant\",\"message\":{\"model\":\"m\",\"content\":[]},\"timestamp\":1}"];

test("extract.jq and its Node copy give the same events for every kind of Claude Code line", () => {
  if (!hasJq) return;
  const input = asLines([...CLAUDE.map(J), ...RAW_BAD]);
  same("extract", [...prog("extract.jq"), "--arg", "reasoning", "0"], input);
  same("extract", [...prog("extract.jq"), "--arg", "reasoning", "1"], input);
  same("extract", [...prog("extract.jq"), "--arg", "reasoning", "0"], input, { THREADS_SIDECHAIN: "1", THREADS_FORK: "1", THREADS_SKILL: "skill-1" });
  // A line jq stops on (a message that is a string) stops the Node copy the same way: nothing
  // from that line, and exit 5 when it is the last.
  const r = both("extract", [...prog("extract.jq")], asLines([J(CLAUDE[0]), J({ type: "user", message: "str", timestamp: TS })]));
  expect(r.codes).toEqual([5, 5]);
  expect(r.node).toEqual(r.jq);
  expect(r.jq.length).toBe(1);
});

const CODEX = [
  { type: "event_msg", timestamp: TS, ordinal: 4, payload: { type: "item_completed", turn_id: "turn1", item: { type: "UserMessage", content: [{ type: "input_text", text: "Do it" }, { type: "local_image", path: "/tmp/a.PNG" }, { type: "image", image_url: "data:image/webp;base64,xx" }, { type: "image", image_url: 3 }] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "item_completed", item: { type: "UserMessage", content: [] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: { total_token_usage: { total_tokens: 99 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 }, model_context_window: 200000 } } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1, cached_input_tokens: 4 } } } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: null } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: { total_token_usage: { total_tokens: 99 }, last_token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 44 }, model_context_window: 200000 } } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: { last_token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } } },
  { type: "event_msg", timestamp: TS, payload: { type: "token_count", info: { last_token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: "44" } } } },
  { type: "event_msg", timestamp: TS, payload: { type: "item_completed", item: { type: "AgentMessage", phase: "final_answer", delivery: "async", content: [{ type: "Text", text: "By the way" }] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "item_completed", item: { type: "AgentMessage", phase: "commentary", delivery: "async", content: [{ type: "Text", text: "Still here" }] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "item_completed", item: { type: "AgentMessage", phase: "final_answer", content: [{ type: "Text", text: "Answer" }] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "item_completed", item: { type: "AgentMessage", delivery: "async", content: [] } } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete", duration_ms: 5, error: { message: "Stopped", codex_error_info: "other" } } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete", duration_ms: 5, error: "Stopped" } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete", duration_ms: 5, error: { message: 3 } } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete", duration_ms: 5, error: 3 } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_started", turn_attribution: { turn_trigger: "goal" } } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete", duration_ms: 1234 } },
  { type: "event_msg", timestamp: TS, payload: { type: "task_complete" } },
  { type: "event_msg", timestamp: TS, payload: { type: "turn_aborted" } },
  { type: "event_msg", timestamp: TS, payload: { type: "error", message: { code: 1 } } },
  { type: "event_msg", timestamp: TS, payload: { type: "thread_name_updated", thread_name: "Name" } },
  { type: "response_item", timestamp: TS, payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Answer" }, { type: "Text", text: "more" }] } },
  { type: "response_item", timestamp: TS, payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "" }] } },
  { type: "response_item", timestamp: TS, payload: { type: "reasoning", summary: [{ type: "summary_text", text: "  think  " }], content: [] } },
  { type: "response_item", timestamp: TS, payload: { type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: "raw" }] } },
  { type: "response_item", timestamp: TS, payload: { type: "reasoning", summary: [] } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call", name: "exec_command", call_id: "c1", arguments: J({ cmd: "npm   test" }) } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call", name: "shell", call_id: "c2", arguments: J({ command: ["bash", "-lc", "echo hi"] }) } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c3", arguments: "not json" } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c3b", arguments: "null" } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c3c", arguments: J({ code: "line1\nline2", other: 1 }) } },
  { type: "response_item", timestamp: TS, payload: { type: "custom_tool_call", name: "apply_patch", call_id: "c4", input: "*** Begin Patch\n*** Update File: a.js\n*** Add File: b.js\n" } },
  { type: "response_item", timestamp: TS, payload: { type: "custom_tool_call", name: "exec", call_id: "c5", input: 'run({cmd: "git \\"status\\""})' } },
  { type: "response_item", timestamp: TS, payload: { type: "custom_tool_call", name: "exec", call_id: "c6", input: "\n\n  first real line\nnext" } },
  { type: "response_item", timestamp: TS, payload: { type: "local_shell_call", call_id: "c7", action: { command: ["ls", "-la"] } } },
  { type: "response_item", timestamp: TS, payload: { type: "web_search_call", action: { query: "weather" } } },
  { type: "response_item", timestamp: TS, payload: { type: "agent_message", author: "/root/worker", content: [{ type: "input_text", text: "status" }] } },
  { type: "response_item", timestamp: TS, metadata: { inherited_user_message: true }, payload: { type: "agent_message", content: [{ type: "text", text: "old" }] } },
  { type: "response_item", timestamp: TS, payload: { type: "agent_message", author: "", content: [{ type: "text", text: "anon" }] } },
  { type: "_x", timestamp: TS, payload: { call_id: "c1", f: true } },
  { type: "_x", timestamp: TS, payload: { call_id: 5 } },
  { type: "turn_context", payload: { model: "gpt-x", effort: "high" } },
  { type: "turn_context", payload: {} },
  { type: "compacted", timestamp: TS },
  { type: "response_item", timestamp: TS, payload: { type: "message", role: "assistant", content: [{ text: "no type" }] } },
];
test("extract-codex.jq and its Node copy give the same events", () => {
  if (!hasJq) return;
  const input = asLines([...CODEX.map(J), ...RAW_BAD]);
  same("extract-codex", [...prog("extract-codex.jq"), "--arg", "reasoning", "0"], input);
  same("extract-codex", [...prog("extract-codex.jq"), "--arg", "reasoning", "1"], input);
  same("an", ["-cn", "--arg", "t", "😀".repeat(90), '{k: "an", t: $t[0:80]}'], "");
});

const CLIP = "/var/folders/ab/cd/T/pi-clipboard-00000000-0000-4000-8000-000000000077.png";
const PI = [
  { type: "message", id: "e1", timestamp: TS, message: { role: "user", content: [{ type: "text", text: `look ${CLIP}and this /tmp/pi-clipboard-00000000-0000-4000-8000-000000000077.JPG` }, { type: "image", mimeType: "image/gif" }] } },
  { type: "message", id: "e2", timestamp: TS, message: { role: "user", content: "plain prompt" } },
  { type: "message", id: 3, timestamp: TS, message: { role: "user", content: [{ type: "image", mimeType: "image/png" }] } },
  { type: "message", id: "e4", timestamp: TS, message: { role: "user", content: "" } },
  { type: "message", id: "e5", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text: "reply" }, { type: "toolCall", name: "bash", id: "tc1" }, { type: "text", text: "" }], stopReason: "stop", model: "m", thinkingLevel: "high", usage: { input: 1, output: 2, cacheRead: 3, totalTokens: 6 } } },
  { type: "message", id: "e5b", timestamp: TS, message: { role: "assistant", content: [{ type: "thinking", thinking: "\n plan \n" }, { type: "thinking", thinking: "[Reasoning redacted]", redacted: true }, { type: "thinking", thinking: "[Reasoning redacted]" }, { type: "thinking", thinking: "Part [Reasoning redacted]", redacted: true }, { type: "thinking", thinking: "quotes [Reasoning redacted]" }, { type: "thinking", thinking: "" }, { type: "thinking" }, { type: "thinking", thinking: { a: 1 } }, { type: "thinking", thinking: big }], stopReason: "toolUse" } },
  { type: "message", id: "e6", timestamp: TS, message: { role: "assistant", content: [], stopReason: "error", errorMessage: "boom", usage: { totalTokens: "5" } } },
  { type: "message", id: "e7", timestamp: TS, message: { role: "assistant", content: [], stopReason: "aborted", usage: { totalTokens: 0 } } },
  { type: "message", id: "e7a", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text: "half" }, { type: "toolCall", name: "bash", id: "tc2" }], stopReason: "error" } },
  { type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text: "cut" }, { type: "toolCall", name: "bash", id: "tc3" }], stopReason: "length" } },
  { type: "context_edit", targetId: "e7a", replacement: null }, { type: "context_edit", targetId: "e7a", replacement: { content: "x" } },
  { type: "context_edit", targetId: "e7a", replacement: false }, { type: "context_edit", targetId: "e7a" }, { type: "context_edit", targetId: 7, replacement: null }, { type: "context_edit", replacement: null },
  { type: "message", id: "e8", timestamp: TS, message: { role: "assistant", content: [{ type: "toolCall" }], stopReason: "toolUse", thinkingLevel: "off", usage: { totalTokens: 9 } } },
  { type: "message", id: "e9", timestamp: TS, message: { role: "toolResult", content: [] } },
  { type: "message", id: "e9a", timestamp: TS, message: { role: "toolResult", toolCallId: "c9", content: [{ type: "text", text: "\n  two   words\nnext" }], isError: true } },
  { type: "message", id: "e9b", timestamp: TS, message: { role: "toolResult", toolCallId: "c9", content: "plain" } },
  { type: "message", id: "e9c", timestamp: TS, message: { role: "toolResult", toolCallId: 7, content: [{ type: "image" }], isError: "yes" } },
  { type: "_x", ts: TS, ids: ["c9"], err: false, o: "x".repeat(200) },
  { type: "_x", ts: TS, ids: ["c9"], err: false, o: `${"---\n \t\n".repeat(45)}  cart   total: 3  \nmore` },
  { type: "_x", ts: TS, ids: ["c9"], err: false, o: "===\n\n***" },
  // A first line's spacing: one space, two, a tab, a carriage return, a no-break space, a space at either end.
  ...["one space", "two  spaces", "a\ttab", "a return\r", "no\u00a0break", " leading", "trailing "].map((o) => ({ type: "_x", ts: TS, ids: ["c9"], err: false, o })),
  { type: "message", id: "e9d", timestamp: TS, message: { role: "toolResult", toolCallId: "c9", content: `${"~~~\r\n".repeat(90)}\u00a0 é1  two \r\nmore` } },
  { type: "_x", ts: null, ids: ["c9"], err: null },
  { type: "_x", ids: [], err: true },
  { type: "_x", ids: "c9" },
  { type: "compaction", timestamp: TS },
  { type: "session_info", name: "Named" },
  { type: "session_info", name: "" },
  { type: "model_change", modelId: "pi-m" },
  { type: "message", timestamp: TS },
];
test("extract-pi.jq and its Node copy give the same events", () => {
  if (!hasJq) return;
  const input = asLines([...PI.map(J), ...RAW_BAD]);
  same("extract-pi", prog("extract-pi.jq"), input);
  same("extract-pi", [...prog("extract-pi.jq"), "--arg", "reasoning", "0"], input);
  const out = same("extract-pi", [...prog("extract-pi.jq"), "--arg", "reasoning", "1"], input);
  expect(out.filter((l) => l.includes('"k":"h"')).length).toBe(9);
});

const CURSOR = [
  { role: "user", message: { content: [{ type: "text", text: "<timestamp>Thursday, Nov 5, 2026, 12:43 PM (UTC-6)</timestamp>\n<user_query>\nFix it\n</user_query>" }] } },
  { role: "user", message: { content: [{ type: "text", text: "<timestamp>Monday, Sept 7, 2026, 1:05 AM (UTC+5:30)</timestamp>\nno query tag" }] } },
  { role: "user", message: { content: [{ type: "text", text: "<timestamp>Bad, Foo 7, 2026, 1:05 AM (UTC)</timestamp>" }] } },
  { role: "user", message: { content: [{ type: "text", text: "<timestamp>Friday, Dec 12, 2026, 12:00 AM (UTC)</timestamp>x" }] } },
  { role: "assistant", message: { content: [{ type: "text", text: "Answer\n\n[REDACTED]" }, { type: "text", text: "[REDACTED]" }, { type: "tool_use", name: "Shell" }, { type: "tool_use" }] } },
  { role: "assistant", message: { content: [{ type: "text", text: "trailing\n\n[REDACTED]\n" }] } },
  { type: "turn_ended", status: "aborted" },
  { type: "turn_ended", status: "error", error: { m: 1 } },
  { type: "turn_ended", status: "success" },
];
test("extract-cursor.jq and its Node copy give the same events, times included", () => {
  if (!hasJq) return;
  const out = same("extract-cursor", prog("extract-cursor.jq"), asLines([...CURSOR.map(J), ...RAW_BAD]));
  expect(out.some((l) => l.includes('"ts":"2026-11-05T18:43:00Z"'))).toBe(true);
  same("cursor-title", ["-r", 'select(.k == "p") | .t | gsub("\\\\s+"; " ") | .[0:100]'], run("node", [NOJQ, "extract-cursor"], asLines(CURSOR.map(J))).out);
});

const AGY = [
  { type: "USER_INPUT", step_index: 0, created_at: TS, content: "meta\n<USER_REQUEST>\nDo the thing\n</USER_REQUEST>\nThe user changed setting `Model Selection` from A to Gemini 3 Pro (High). Next" },
  { type: "USER_INPUT", step_index: 1, content: "The user changed setting `Model Selection` from A to B.\nrest" },
  { type: "USER_INPUT", step_index: 2, content: "The user changed setting `Model Selection` from A to " },
  { type: "USER_INPUT", source: "SYSTEM", content: "skip" },
  { type: "PLANNER_RESPONSE", step_index: 3, created_at: TS, content: "Answer", input_tokens: 5, output_tokens: 6 },
  { type: "PLANNER_RESPONSE", step_index: 4, content: "", tool_calls: [{ name: "run_command", args: {} }, "bad", { args: {} }], cache_read_tokens: 1 },
  { type: "PLANNER_RESPONSE", step_index: "5", status: "ERROR", error: "failed", tool_calls: [{ name: "x" }] },
  { type: "PLANNER_RESPONSE", step_index: 6, content: "Next.", tool_calls: { k: { name: "x" } } },
  { type: "GENERIC", step_index: 5, content: "out" },
];
test("extract-agy.jq and its Node copy give the same events", () => {
  if (!hasJq) return;
  same("extract-agy", prog("extract-agy.jq"), asLines([...AGY.map(J), ...RAW_BAD]));
});

// calls.sh's programs, run by calls.sh itself on a transcript, through jq and through Node.
function callsBoth(lines, harness, ids, env = {}) {
  const d = tmp();
  const f = join(d, "t.jsonl");
  writeFileSync(f, `${lines.map((l) => (typeof l === "string" ? l : J(l))).join("\n")}\n`);
  const a = run("sh", [join(core, "calls.sh"), f, harness, ...ids], "", env);
  const b = run("sh", [join(core, "calls.sh"), f, harness, ...ids], "", { ...env, THREADS_NOJQ: "1" });
  expect(values(b.out)).toEqual(values(a.out));
  expect(b.code).toBe(a.code);
  return values(a.out);
}
const ENVS = [{}, { THREADS_DETAIL: "1" }, { THREADS_ARGS: "1", THREADS_WHOLE: "1" }];
test("calls.sh reads the same calls through Node as through jq, for Claude Code, Codex, Pi and Antigravity", () => {
  if (!hasJq) return;
  const claude = [
    { type: "assistant", timestamp: TS, message: { content: [{ type: "tool_use", id: "t1", input: { command: "ls" } }, { type: "tool_use", id: "t2", input: { other: [1] } }, { type: "tool_use", id: "t3", input: "s" }, { type: "tool_use", id: "t4" }] } },
    { type: "user", timestamp: TS, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a\nb\n", is_error: true }, { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "x".repeat(30000) }] }, { type: "tool_result", tool_use_id: "t3", content: "" }] } },
    { type: "user", timestamp: TS, message: "t1 str" },
  ];
  const codex = [
    { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c1", arguments: J({ cmd: "npm test" }) } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c2", arguments: "{bad" } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c3", arguments: J({ command: ["bash", "-c", "x"] }) } },
    { type: "response_item", timestamp: TS, payload: { type: "custom_tool_call", call_id: "c4", input: "*** Update File: z.js\n" } },
    { type: "response_item", timestamp: TS, payload: { type: "local_shell_call", call_id: "c5", action: { command: ["ls"] } } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "c1", output: J({ output: "ok", metadata: { exit_code: 2 } }) } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "c2", output: "Process exited with code 1\nrest" } },
    { type: "response_item", timestamp: TS, payload: { type: "custom_tool_call_output", call_id: "c4", output: [{ type: "input_text", text: "done" }] } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "c3", output: { success: false } } },
    { type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "c5", output: "" } },
  ];
  const pi = [
    { type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "toolCall", id: "p1", arguments: { command: "ls" } }, { type: "toolCall", id: "p2", arguments: "{\"path\":\"/a\"}" }, { type: "toolCall", id: "p3", arguments: "{bad" }] } },
    { type: "message", timestamp: TS, message: { role: "toolResult", toolCallId: "p1", isError: false, durationMs: 12, content: [{ type: "text", text: "out" }] } },
    { type: "message", timestamp: TS, message: { role: "toolResult", toolCallId: "p2", content: "plain" } },
  ];
  const agy = [
    { type: "PLANNER_RESPONSE", step_index: 3, created_at: TS, tool_calls: [{ name: "run", args: { CommandLine: "ls -la" } }, { name: "view", args: { Path: "/a" } }] },
    { type: "GENERIC", step_index: 4, status: "DONE", created_at: TS, content: "Created At: 1\nCompleted At: 2026-11-01T09:00:05Z\nfile list" },
    { type: "GENERIC", step_index: 5, status: "ERROR", error: "denied", content: "Created At: 1" },
    { type: "GENERIC", step_index: 6, status: "RUNNING", content: "x" },
  ];
  for (const env of ENVS) {
    expect(callsBoth(claude, "claude", ["t1", "t2", "t3", "t4"], env).length).toBeGreaterThan(0);
    expect(callsBoth(codex, "codex", ["c1", "c2", "c3", "c4", "c5"], env).length).toBeGreaterThan(0);
    expect(callsBoth(pi, "pi", ["p1", "p2", "p3"], env).length).toBeGreaterThan(0);
    expect(callsBoth(agy, "antigravity", ["s3.0", "s3.1", "s5.0", "bad"], env).length).toBeGreaterThan(0);
  }
});

test("extract.sh reads a session to the same output through Node, for each agent, with no jq to be found", () => {
  if (!hasJq) return;
  const d = tmp();
  const cases = [["claude", CLAUDE], ["codex", CODEX], ["pi", PI], ["cursor", CURSOR], ["antigravity", AGY]];
  for (const [harness, lines] of cases) {
    const f = join(d, `${harness}.jsonl`);
    writeFileSync(f, `${lines.map(J).join("\n")}\n`);
    const a = run("sh", [join(core, "extract.sh"), f, "0", "99999999", harness]);
    const b = run("sh", [join(core, "extract.sh"), f, "0", "99999999", harness], "", { THREADS_NOJQ: "1" });
    expect({ harness, out: values(b.out), code: b.code }).toEqual({ harness, out: values(a.out), code: a.code });
  }
});

test("locate.sh's lookups that read JSON find the same through Node: held session ids, Codex heads, background sessions, Pi labels", () => {
  if (!hasJq) return;
  const home = tmp();
  const claude = join(home, "claude");
  mkdirSync(join(claude, "sessions"), { recursive: true });
  // This test's own process is alive, so its record is held; a dead pid's is not.
  writeFileSync(join(claude, "sessions", `${process.pid}.json`), J({ sessionId: "live-1", kind: "bg", pid: process.pid, name: "Night\tjob" }));
  writeFileSync(join(claude, "sessions", "1.json"), J({ sessionId: "", kind: "bg" }));
  writeFileSync(join(claude, "sessions", "99999996.json"), J({ sessionId: "dead-1" }));
  const codex = join(home, "rollout-a.jsonl");
  writeFileSync(codex, `${J({ timestamp: TS, type: "session_meta", payload: { cwd: "/w", originator: "codex_cli", source: { subagent: {} } } })}\n{"more":1}\n`);
  const codex2 = join(home, "rollout-b.jsonl");
  writeFileSync(codex2, `${J({ timestamp: TS, payload: { thread_source: "user", timestamp: "2026-11-01T08:00:00Z" } })}\n`);
  utimesSync(codex, 1700000000, 1700000000);
  const pi = join(home, "pi.jsonl");
  writeFileSync(pi, `${J({ type: "session", id: "x" })}\n${J({ type: "message", message: { role: "user", content: [{ type: "text", text: "first prompt ".repeat(20) }] } })}\n${J({ type: "session_info", name: "Pi name" })}\n`);
  const pi2 = join(home, "pi2.jsonl");
  writeFileSync(pi2, `${J({ type: "message", message: { role: "user", content: "a string prompt" } })}\n`);
  const loc = (args, env = {}) => run("sh", [join(modDir, "locate.sh"), ...args], "", env);
  const cmp = (args) => {
    const a = loc(args);
    const b = loc(args, { THREADS_NOJQ: "1" });
    expect({ args, out: values(b.out), code: b.code }).toEqual({ args, out: values(a.out), code: a.code });
    return a.out;
  };
  expect(cmp(["held", claude, ""])).toContain("live-1");
  expect(cmp(["codex-meta", codex, codex2, join(home, "none.jsonl")])).toContain('"sub":true');
  expect(cmp(["claude-bg", join(claude, "sessions"), "live"])).toContain("live-1");
  expect(cmp(["pi-label", pi])).toContain("Pi name");
  expect(cmp(["pi-label", pi2])).toContain("a string prompt");
  // A folder name with a newline stays one path; a pipe among the records is passed over, not
  // waited on; a Codex file that cannot be opened gives no row.
  const odd = join(home, "odd\nname");
  mkdirSync(join(odd, "sessions"), { recursive: true });
  writeFileSync(join(odd, "sessions", `${process.pid}.json`), J({ sessionId: "live-2", kind: "bg", pid: process.pid }));
  expect(cmp(["held", odd, ""])).toContain("live-2");
  execFileSync("mkfifo", [join(odd, "sessions", "2.json")]);
  expect(cmp(["claude-bg", join(odd, "sessions"), "live"])).toContain("live-2");
  const shut = join(home, "rollout-c.jsonl");
  writeFileSync(shut, `${J({ payload: { cwd: "/x" } })}\n`, { mode: 0o000 });
  if (spawnSync("sh", ["-c", `[ -r "$1" ]`, "sh", shut]).status !== 0) expect(cmp(["codex-meta", shut])).toBe("");
});

test("lines.sh picks jq when it is there, Node 18 or later when it is not, and neither otherwise", () => {
  const pick = (env) => run("sh", ["-c", 'threads_core=$1; . "$threads_core/lines.sh"; threads_pick; echo "[$threads_jq]"', "sh", core], "", env).out.trim();
  expect(pick({})).toBe(hasJq ? "[jq]" : "[node]");
  expect(pick({ THREADS_NOJQ: "1" })).toBe("[node]");
  expect(pick({ THREADS_NOJQ: "1", THREADS_NODE: "/nonexistent/node" })).toBe("[]");
  // A node too old: one whose version check fails.
  const d = tmp();
  writeFileSync(join(d, "node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(pick({ THREADS_NOJQ: "1", THREADS_NODE: join(d, "node") })).toBe("[]");
});

test("nojq.js names a program it does not have and exits 2", () => {
  const r = run("node", [NOJQ, "nope"], "");
  expect(r.code).toBe(2);
  expect(r.err).toContain("no program nope");
  expect(execFileSync("node", [NOJQ, "raw"], { input: "a\"b\nc", encoding: "utf8" })).toBe('"a\\"b"\n"c"\n');
});
