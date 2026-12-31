// bun test: OpenCode prompts with no typed text (/review and other commands that run as a subagent,
// a shell command after "!"), and a turn that a refused tool call ended.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { fields, read, store, T0 } from "./opencode-store.js";
import { matches, reply } from "../mods/agent-threads/core/turns.js";
import { frame, pane, settleRows, setup } from "./render-harness.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);

const NEXT = "Summarize the task tool output above and continue with your task.";
const SHELL = "The following tool was executed by the user";
const REFUSED = "The user rejected permission to use this specific tool call.";
const command = (o, t, name) => o.user(t, { type: "subtask", agent: "build", description: "review changes", command: name, model: { providerID: "acme", modelID: "small" }, prompt: "You are a code reviewer." });
// A read in the pane's way, on from s, held against one from the top.
const follow = (o, s) => {
  const next = read(o, read(o, s));
  expect(fields(next)).toEqual(fields(read(o)));
  return next;
};
const words = (v, cx) => frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("/review as the first prompt is a turn with its name, while it runs and after", async () => {
  const o = store();
  const p = command(o, 0, "review");
  const call = o.reply(p, 50, null, [{ tool: "task", status: "running" }], { tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } });
  let s = follow(o);
  expect(s.turns.map((t) => [t.prompt, t.done, t.tools])).toEqual([["/review", false, 1]]);
  o.set(call, { finish: "tool-calls", time: { completed: T0 + 5000 } });
  s = follow(o, s);
  const g = o.own(5100, NEXT);
  s = follow(o, s);
  expect(s.turns[0].done).toBe(false);
  o.reply(g, 5110, 8000, ["No problems found."]);
  s = follow(o, s);
  expect(s.turns.map((t) => [t.prompt, t.sender.kind, t.done, t.tools, t.durationMs, reply(t)])).toEqual([["/review", "you", true, 1, 8000, "No problems found."]]);
  expect(matches(s.turns[0], "/review")).toBe(true);
  const { v, cx } = await pane(o.file);
  settleRows(v, cx);
  expect(words(v, cx)).toEqual(expect.arrayContaining(["/review", "Worked for 8s"]));
});

test("/review after another prompt is a turn of its own, and the one before it stays as it was", () => {
  const o = store();
  const p = o.prompt(0, "Fix the rounding");
  o.reply(p, 100, 2000, [{}, {}]);
  o.reply(p, 2100, 4000, ["Fixed."]);
  let s = follow(o);
  const was = fields(s)[0];
  o.reply(command(o, 10000, "check-money"), 10050, 12000, [{ tool: "task" }]);
  s = follow(o, s);
  o.reply(o.own(12100, NEXT), 12110, 15000, [{}, {}]);
  s = follow(o, s);
  expect([s.turns[1].prompt, s.turns[1].tools, s.turns[1].done]).toEqual(["/check-money", 3, false]);
  expect(fields(s)[0]).toEqual(was);
});

test("/review stopped while its subagent runs is an interrupted turn", () => {
  const o = store();
  const p = command(o, 0, "review");
  o.reply(p, 50, 5000, [{ tool: "task", status: "error", error: "Cancelled" }]);
  const s = follow(o);
  expect(s.turns.map((t) => [t.prompt, t.done, t.interrupted])).toEqual([["/review", true, true]]);
  // The same word from another tool says nothing of the turn.
  const x = store();
  x.reply(x.prompt(0, "Fix the rounding"), 50, 5000, [{ status: "error", error: "Cancelled" }]);
  expect(follow(x).turns[0].done).toBe(false);
});

test("a shell command after ! is a turn with its line and its one call, however often it is read", () => {
  const o = store();
  o.reply(o.prompt(0, "Hello"), 100, 2000, ["Hello yourself."]);
  let s = follow(o);
  const was = fields(s)[0];
  const none = { finish: undefined, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  const call = o.reply(o.own(5000, SHELL), 5010, null, [{ status: "running", input: { command: "git status" } }], none);
  s = follow(o, s);
  expect(s.turns.map((t) => [t.prompt, t.done, t.tools])).toEqual([["Hello", true, 0], ["!git status", false, 1]]);
  // OpenCode writes the reply's end before the call's, so the turn waits for that.
  o.set(call, { time: { completed: T0 + 6000 } });
  s = follow(o, s);
  expect([s.turns[1].done, s.offset]).toEqual([false, 1]);
  o.db.run("update part set data = json_set(data, '$.state.status', 'completed') where message_id = ?", [call]);
  s = follow(o, s);
  expect([s.turns[1].done, s.turns[1].durationMs, s.offset]).toEqual([true, 1000, 2]);
  for (const [t, line] of [[7000, "ls"], [9000, "git log\ngit diff"]]) o.reply(o.own(t, SHELL), t + 10, t + 500, [{ input: { command: line } }], none);
  s = follow(o, s);
  expect(s.turns.map((t) => [t.prompt, t.done, t.tools])).toEqual([["Hello", true, 0], ["!git status", true, 1], ["!ls", true, 1], ["!git log\ngit diff", true, 1]]);
  expect(fields(s)[0]).toEqual(was);
  expect(s.turns.every((t) => t.sender.kind === "you" && !t.cmd)).toBe(true);
});

test("a tool call refused without a word, or a question closed, ends the turn, and the next prompt has its own answer", () => {
  // The first wording is of 1.4 to 1.19, the second of 1.0 and 1.2.
  for (const error of [REFUSED, `${REFUSED} You may try again with different parameters.`, "The user dismissed this question"]) {
    const o = store();
    const p = o.prompt(0, "Clean up");
    const call = o.reply(p, 100, null, ["I remove the folder.", { status: "running", input: { command: "rm -r build" } }]);
    let s = follow(o);
    expect(s.turns[0].done).toBe(false);
    o.set(call, { finish: "tool-calls", time: { completed: T0 + 3000 } });
    o.db.run("update part set data = json_set(data, '$.state.status', 'error', '$.state.error', ?) where message_id = ? and json_extract(data, '$.type') = 'tool'", [error, call]);
    s = follow(o, s);
    expect([error, ...s.turns.map((t) => [t.done, t.interrupted, t.tools, t.durationMs])]).toEqual([error, [true, false, 1, 3000]]);
    const q = o.prompt(9000, "Then leave the folder");
    o.reply(q, 9100, 10000, ["I leave it."]);
    s = follow(o, s);
    expect(s.turns.map((t) => [t.prompt, reply(t), t.done, t.answeredBy, t.answeredIn])).toEqual([["Clean up", "", true, null, null], ["Then leave the folder", "I leave it.", true, null, null]]);
  }
});

test("a refusal with a message, a rule that denies a call, or a call that failed goes on", () => {
  for (const error of [
    "The user rejected permission to use this specific tool call with the following feedback: use bun run clean",
    "The user has specified a rule which prevents you from using this specific tool call. Here are some of the relevant rules []",
    "No such file"]) {
    const o = store();
    const p = o.prompt(0, "Clean up");
    o.reply(p, 100, 3000, [{ status: "error", error }]);
    let s = follow(o);
    expect([error, s.turns[0].done]).toEqual([error, false]);
    o.reply(p, 3100, 5000, ["Cleaned with bun."]);
    s = follow(o, s);
    expect([s.turns[0].done, s.turns[0].durationMs, reply(s.turns[0])]).toEqual([true, 5000, "Cleaned with bun."]);
  }
});

test("with OpenCode's continue_loop_on_deny the turn goes on after a refusal, and nothing of it is lost", () => {
  const o = store();
  const p = o.prompt(0, "Clean up");
  o.reply(p, 100, 3000, [{ status: "error", error: REFUSED }]);
  // The read falls between the refusal and the next reply.
  let s = follow(o);
  o.reply(p, 3100, null, [{ status: "running" }]);
  s = follow(o, s);
  expect([s.turns[0].done, s.turns[0].tools]).toEqual([false, 2]);
  o.reply(p, 4100, 6000, ["Left as it is."]);
  s = follow(o, s);
  expect([s.turns[0].done, s.turns[0].tools, reply(s.turns[0])]).toEqual([true, 2, "Left as it is."]);
});

test("a refusal that did not end the work leaves a turn running that was shortened before it", () => {
  const o = store();
  o.reply(o.prompt(0, "Clean up"), 100, 3000, [{}]);
  o.summary(o.shorten(3100), 3110, 4000);
  const q = o.prompt(3500, "And the prices");
  o.reply(q, 4100, 5000, [{ status: "error", error: REFUSED }]);
  let s = follow(o);
  expect(s.turns.map((t) => [t.done, t.answeredBy])).toEqual([[true, 2], [true, null]]);
  o.reply(q, 5100, null, [{ status: "running" }]);
  s = follow(o, s);
  expect(s.turns.map((t) => [t.done, t.answeredBy])).toEqual([[false, null], [false, null]]);
  o.reply(q, 6100, 7000, ["Both are right."]);
  s = follow(o, s);
  expect(s.turns.map((t) => [t.done, t.answeredBy])).toEqual([[true, 2], [true, null]]);
});
