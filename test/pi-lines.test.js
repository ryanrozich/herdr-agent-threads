// bun test: a Pi line is read by its own fields, whatever its arguments, results and summaries hold,
// and each of several calls of one answer has its own time (core/extract.sh, core/together.js).
// Made-up sessions, in the shape Pi 1.12.0 writes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { reply } from "../mods/agent-threads/core/turns.js";
import { toolTime } from "../mods/agent-threads/core/timing.js";
import nojq from "../mods/agent-threads/server/nojq.js";
import { applied, at, both, call, entry, lineEvents, message, ms, result, rowsOf, said, shortened, text, user } from "./pi-session.js";

setDefaultTimeout(TEST_LIMIT_MS);

// Both readers give the same events, and so does a read line by line.
function read(lines) {
  const { a, b, s } = both(lines);
  expect(b).toEqual(a);
  expect(lines.filter((l) => typeof l !== "string").flatMap(lineEvents)).toEqual(a);
  return { a, s };
}
const calls = (s, turn) => rowsOf(s, turn).steps.filter((r) => r.tool);
const nested = (sec, isError, extra = {}) => ({ role: "toolResult", toolCallId: "in1", toolName: "bash", content: [text("inner")], isError, durationMs: 7, timestamp: ms(sec), ...extra });

test("a shortened session counts it where Pi shortened it, with the system prompt Pi writes in that line", () => {
  const { s } = read([
    user(1, "First"), said(2, ["One."]), user(3, "Second"), said(4, ["Two."]),
    { ...shortened(5), systemMessage: { role: "system", content: "", sections: { preamble: "You are Pi." }, timestamp: ms(1) } },
    user(6, "Third"), said(7, ["Three."]),
  ]);
  expect(s.turns.map((t) => t.compactions)).toEqual([0, 1, 0]);
});

test("an answer is there whatever its call's arguments hold", () => {
  for (const role of ["system", "bashExecution", "toolResult"]) {
    const args = { message: { role, toolCallId: "other" }, entries: [{ type: "message", id: "a1", message: { role } }] };
    const { s } = read([user(1, "Ask"), said(2, ["Asking.", call("c1", args, "ask")], "toolUse"), result(3, "c1", "yes", { details: args }), said(4, ["Yes."])]);
    expect([s.turns[0].tools, Object.keys(s.turns[0].usage), s.turns[0].steps[0].t, reply(s.turns[0])]).toEqual([1, ["e2", "e4"], "Asking.", "Yes."]);
    expect(calls(s).map((r) => [r.lk, r.out])).toEqual([["tool", "yes"]]);
  }
  // A whole result in the arguments, with an end like the one Pi gives a line.
  const { s } = read([user(1, "Ask"), said(2, ["Asking.", call("c1", { m: nested(1, true, { nestedCalls: { calls: [], complete: true } }) }, "ask")], "toolUse"), result(3, "c1", "yes"), said(4, ["Yes."])]);
  expect([s.turns[0].tools, calls(s).map((r) => [r.lk, r.out])]).toEqual([1, [["tool", "yes"]]]);
});

const WHOLE = { isError: false, durationMs: 7, timestamp: 5, nestedCalls: { calls: [] } };
// Results whose details, nested calls or text hold an isError or a time of their own.
const INNER = [
  { details: { results: [{ messages: [nested(2, true)] }] } },
  { details: { results: [{ messages: [nested(2, true, { nestedCalls: { calls: [], complete: true } })] }] } },
  { details: {}, nestedCalls: { calls: [{ id: "c1/1", name: "x", status: "error", arguments: { isError: true, timestamp: 5, nestedCalls: 2, list: [{ isError: true, timestamp: 5 }] }, durationMs: 3 }], complete: true } },
  { content: [text('"isError":true,"timestamp":5}}')] },
  { details: {}, nestedCalls: { calls: [{ id: "c1/1", name: "x", status: "ok", arguments: WHOLE, durationMs: 3 }], complete: true } },
  { details: {}, nestedCalls: { calls: [{ id: "c1/1", name: "x", status: "ok", arguments: { list: [WHOLE, { isError: false, timestamp: 5 }] } }], complete: true } },
  { details: { results: [{ messages: [nested(2, true, WHOLE)] }] }, nestedCalls: { calls: [], complete: true } },
  { details: {}, nestedCalls: { calls: [{ id: "c1/1", name: "x", status: "error", arguments: {}, durationMs: 3 }], complete: true } },
];
test("a call that worked has not failed for a call inside it that did, nor the other way", () => {
  for (const inner of INNER) for (const isError of [false, true]) {
    const own = { toolCallId: "c1", toolName: "subagent", content: [text("done")], ...inner };
    const { nestedCalls, ...rest } = own;
    const line = entry(9, "message", { message: { role: "toolResult", ...rest, isError, durationMs: 900, timestamp: ms(9), ...(nestedCalls ? { nestedCalls } : {}) } });
    const swapped = JSON.parse(JSON.stringify(line, (k, v) => (k === "isError" && typeof v === "boolean" ? !v : v)));
    for (const [l, want] of [[line, isError], [swapped, !isError]]) {
      // Pi's own shape is made short, so jq does not parse the result, but for one with nested
      // calls that holds another isError: which is its own is then for jq to say.
      const sure = !nestedCalls || JSON.stringify(l).split('"isError":').length === 2;
      expect(nojq.BYTES["pre-pi"]()(`${JSON.stringify(l)}\n`)).toStartWith(sure ? '{"type":"_x"' : '{"type":"message"');
      const { a } = read([user(1, "Go"), said(2, [call("c1", {}, "subagent")], "toolUse"), l]);
      expect(a.filter((e) => e.k === "x").map((e) => [e.id, e.f, e.ms])).toEqual([["c1", want, 900]]);
    }
  }
});

test("a line in another order than Pi's reads the same as one in Pi's order", () => {
  const body = { toolCallId: "c1", toolName: "bash", content: [text("ok")], details: { isError: true } };
  const { id, parentId, ...bare } = message(3, {});
  const odd = [
    message(3, { ...body, isError: false, role: "toolResult" }),
    message(3, { role: "toolResult", isError: false, ...body }),
    { ...bare, message: { role: "toolResult", ...body, isError: false, timestamp: ms(3) }, id, parentId },
    message(3, { role: "toolResult", ...body, isError: false, later: { isError: true } }),
    { ...entry(3, "message", {}), message: { role: "toolResult", ...body, isError: false, timestamp: ms(3), later: { isError: true } } },
  ];
  for (const l of odd) {
    const { a } = read([user(1, "Go"), said(2, [call("c1", "ls")], "toolUse"), l]);
    expect(a.filter((e) => e.k === "x").map((e) => [e.id, e.ts, e.f, e.o])).toEqual([["c1", at(3), false, "ok"]]);
  }
  // One that does not say whether it failed, though its details do of another.
  const { a } = read([user(1, "Go"), said(2, [call("c1", "ls")], "toolUse"), message(3, { role: "toolResult", ...body })]);
  expect(a.at(-1).f).toBeNull();
  // A system prompt or a shell line in another order shows nothing either.
  for (const role of ["system", "bashExecution"]) expect(read([message(1, { content: "SECRET", role }), message(2, { role, content: "SECRET" })]).a).toEqual([]);
});

const TWO = [user(1, "Both"), said(2, [call("c1", "sleep 1"), call("c2", "sleep 2"), call("c3", "pwd")], "toolUse")];
test("calls that ran at the same time have each its own time", () => {
  const { s } = read([...TWO, result(4.05, "c1", "", { durationMs: 1010 }), result(4.051, "c2", "", { durationMs: 2012 }), result(4.052, "c3", "", { durationMs: 3 }), said(5, ["Done."])]);
  expect(calls(s).map((r) => [r.start, r.dur])).toEqual([[1000, 1010], [1000, 2012], [1000, 3]]);
  expect(toolTime(calls(s))).toBe(2012);
});

test("calls that ran one after another have each its own start", () => {
  const { s } = read([...TWO, result(3, "c1", "", { durationMs: 990 }), result(5, "c2", "", { durationMs: 1990 }), result(5.5, "c3", "", { durationMs: 480 }), said(6, ["Done."])]);
  expect(calls(s).map((r) => [r.start, r.dur])).toEqual([[1000, 990], [2010, 1990], [4020, 480]]);
  expect(toolTime(calls(s))).toBe(3460);
});

test("a call that ran second is not taken for one that ran beside the first for a millisecond of rounding", () => {
  // It began as the first ended, at 4 s: 5.9996 s, which Pi rounds up, with its line's time cut down.
  const { s } = read([...TWO, result(4, "c1", "", { durationMs: 1999 }), result(9.999, "c2", "", { durationMs: 6000 }), result(11, "c3", "", { durationMs: 1000 })]);
  expect(calls(s).map((r) => [r.start, r.dur])).toEqual([[1000, 1999], [3000, 5999], [9000, 1000]]);
});

test("the calls after one that was refused begin after it, though it has no time of its own", () => {
  const { s } = read([...TWO, result(62, "c1", "refused", { isError: true }), result(64, "c2", "", { durationMs: 1990 }), result(65, "c3", "", { durationMs: 990 })]);
  expect(calls(s).map((r) => [r.start, r.dur])).toEqual([[1000, 60000], [61010, 1990], [63010, 990]]);
});

test("a call alone in its answer, and one with no time of its own, end when their result was written", () => {
  // Alone: it waited for the person's yes, which is not in Pi's figure.
  const { s } = read([user(1, "Go"), said(2, [call("c1", "ls")], "toolUse"), result(30, "c1", "", { durationMs: 40 }), said(31, [call("c1", "ls"), call("c2", "ls")], "toolUse"), result(33, "c1"), result(33.001, "c2", "", { durationMs: 1200 }), said(34, ["Done."])]);
  expect(calls(s).map((r) => [r.start, r.dur])).toEqual([[1000, 28000], [30000, 2000], [30000, 1200]]);
  expect(applied([{ k: "x", id: "none", ts: at(1), ms: 5 }]).turns).toEqual([]);
});
