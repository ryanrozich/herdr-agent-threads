// bun test: three things a Codex rollout says in one place only, each read there:
//   the size of the shortened context after a compaction, in a token_count that repeats the
//   running total with a last use of all zeros (it is no response, and must not empty the last one's);
//   a message the agent sends to the person by a tool while it works on (an AgentMessage item with
//   a delivery), which has no message line of its own;
//   an error stated only by the turn's end (task_complete's error).
// The shapes are codex-cli 0.172's and 0.179's, the text is made up. Each is read by the jq program
// and by its copy for a machine without jq.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answered, apply, nextChunk, newSession, parseChunk, reply, sessionStats, stats } from "../mods/agent-threads/core/turns.js";
import { atif } from "../mods/agent-threads/core/atif.js";
import { turnUsage } from "../mods/agent-threads/core/usage.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
const ID = "00000000-0000-7000-8000-000000000104";

let n = 0;
const line = (type, payload) => `${JSON.stringify({ timestamp: new Date(Date.UTC(2026, 0, 3, 7, 0, n)).toISOString(), ordinal: n++, type, payload })}\n`;
const ask = (text) => line("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "UserMessage", content: [{ type: "text", text }] } });
const say = (text, phase) => line("response_item", { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] });
const last = (input, cached, output, total = input + output) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: total });
const count = (total, use) => line("event_msg", { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: use, model_context_window: 500000 } });
const end = (more = {}) => line("event_msg", { type: "task_complete", turn_id: "turn-1", duration_ms: 4000, ...more });
const sent = (text, phase = "final_answer") => line("response_item", { type: "function_call", name: "send_message_to_user_async", call_id: "c1", arguments: JSON.stringify({ message: text }) })
  + line("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "AgentMessage", id: "a1", content: [{ type: "Text", text }], phase, delivery: "async" } })
  + line("response_item", { type: "function_call_output", call_id: "c1", output: '{"accepted":true}' });

function read(body, env = {}) {
  n = 1;
  const file = join(mkdtempSync(join(tmpdir(), "threads-codex-events-")), `rollout-2026-01-03T07-00-00-${ID}.jsonl`);
  writeFileSync(file, line("session_meta", { id: ID, cwd: "/work/demo" }) + line("turn_context", { model: "gpt-5.5-codex", effort: "high" }) + body);
  const s = newSession(ID, file);
  for (let chunk = 1 << 20; chunk;) {
    const r = parseChunk(execFileSync("sh", [join(core, "extract.sh"), file, String(s.offset), String(chunk), "codex"], { encoding: "utf8", env: { ...process.env, ...env } }));
    s.size = r.size;
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    chunk = nextChunk(s, r.used, chunk, 1 << 20);
  }
  return s;
}

for (const [how, env] of [["jq", {}], ["no jq", { THREADS_NOJQ: "1" }]]) {
  test(`a compaction leaves the last response its tokens, and the context has its new size (${how})`, () => {
    const before = ask("Sort the fig list.") + say("Reading it.", "commentary") + count(1000, last(900, 600, 100));
    const compacted = line("compacted", { message: "" }) + count(1000, last(0, 0, 0, 250));
    const s = read(before + compacted, env);
    expect(stats(s.turns[0])).toMatchObject({ input: 300, cacheRead: 600, output: 100, tokens: 400 });
    expect(turnUsage(s.turns[0])).toMatchObject({ responses: 1, context: 250, window: 500000 });
    expect(sessionStats(s.turns)).toMatchObject({ tokens: 400, context: 250 });
    expect(s.turns[0].compactions).toBe(1);
    // The next response's own prompt is the context again.
    const on = read(before + compacted + count(1500, last(460, 0, 40)) + say("Sorted.", "final_answer") + end(), env);
    expect(turnUsage(on.turns[0])).toMatchObject({ responses: 2, input: 760, output: 140, context: 460 });
  });

  test(`a compaction before a turn's first response is no response of that turn (${how})`, () => {
    const one = ask("Sort the fig list.") + count(1000, last(900, 600, 100)) + say("Sorted.", "final_answer") + end();
    const two = ask("Now the plum list.") + line("compacted", { message: "" }) + count(1000, last(0, 0, 0, 250));
    const s = read(one + two, env);
    expect(turnUsage(s.turns[1])).toMatchObject({ responses: 0, input: 0, output: 0, context: 250 });
    expect(sessionStats(s.turns)).toMatchObject({ tokens: 400, context: 250 });
    const on = read(one + two + count(1500, last(460, 0, 40)) + say("Sorted.", "final_answer") + end(), env);
    expect(on.turns.map((t) => turnUsage(t).responses)).toEqual([1, 1]);
    expect(atif(on, { agent: "codex" }).steps.flatMap((st) => st.metrics?.extra?.model_messages ?? [])).toEqual([1, 1]);
  });

  test(`a message sent to the person by a tool is in the reply, whole, before the turn ends and after (${how})`, () => {
    const text = `The plum list is ready.\n\n${"It has one plum on each line. ".repeat(10)}`.trim();
    const running = read(ask("Sort both lists.") + sent(text), env);
    expect(answered(running.turns[0])).toBe(true);
    expect(reply(running.turns[0])).toBe(text);
    const done = read(ask("Sort both lists.") + sent(text) + say("Both are sorted.", "final_answer") + end(), env);
    expect(reply(done.turns[0])).toBe(`${text}\n\nBoth are sorted.`);
    expect(done.turns[0].tools).toBe(1);
  });

  test(`an ordinary message's item adds nothing to its message (${how})`, () => {
    const item = line("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "AgentMessage", id: "a2", content: [{ type: "Text", text: "Sorted." }], phase: "final_answer" } });
    expect(reply(read(ask("Sort it.") + item + say("Sorted.", "final_answer") + end(), env).turns[0])).toBe("Sorted.");
  });

  test(`an error stated only by the turn's end is the turn's error, once (${how})`, () => {
    const error = { message: "This request was stopped by a rule.", codex_error_info: "other" };
    expect(read(ask("Peel it.") + end({ last_agent_message: null, error }), env).turns[0]).toMatchObject({ errors: [error.message], done: true });
    // Told by a line of its own too.
    expect(read(ask("Peel it.") + line("event_msg", { type: "error", message: error.message }) + end({ error }), env).turns[0].errors).toEqual([error.message]);
    expect(read(ask("Peel it.") + say("Peeled.", "final_answer") + end({ error: null }), env).turns[0].errors).toEqual([]);
    // A task without a prompt that fails after it is not this turn's.
    expect(read(ask("Peel it.") + say("Peeled.", "final_answer") + end() + end({ error }), env).turns[0].errors).toEqual([]);
  });
}
