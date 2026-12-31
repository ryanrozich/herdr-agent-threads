// bun test: a Pi turn whose response failed and that Pi tries again by itself (core/again.js), and one
// stopped with Esc. Made-up sessions, in the shape Pi 1.12.0 writes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { newSession, apply, reply } from "../mods/agent-threads/core/turns.js";
import { at, both, call, failed, lineEvents, ms, omit, applied, result, rowsOf, said, shortened, text, user } from "./pi-session.js";

setDefaultTimeout(TEST_LIMIT_MS);

// Anthropic counts a response's tokens from its start, so one that failed has a count as well.
const counted = (l) => ({ ...l, message: { ...l.message, usage: { input: 100, output: 6, cacheRead: 0, cacheWrite: 0, totalTokens: 106 } } });
const FULL = "400: This model's maximum context length is 128000 tokens.";
// What the pane says of the newest turn after each line, read as the file grows: "runs" or "ended",
// its reply, and each call as its row says it.
function live(lines) {
  const s = newSession("s", "pi.jsonl");
  s.loaded = true;
  const out = lines.map((l) => {
    for (const e of lineEvents(l)) apply(s, e);
    const t = s.turns.at(-1);
    return [t.done ? "ended" : "runs", reply(t), rowsOf(s).steps.filter((r) => r.tool).map((r) => r.lk).join(" ")];
  });
  return { s, out };
}
// What a turn says once read, without the versions that tell a pane it changed.
const plain = (s) => JSON.parse(JSON.stringify(s.turns, (k, v) => (k === "v" ? undefined : v)));
// Both readers give the same events, and a file read as it grows the same turns as one read whole.
function read(lines) {
  const { a, b, s } = both(lines);
  expect(b).toEqual(a);
  const grown = live(lines);
  expect(plain(grown.s)).toEqual(plain(s));
  return { s, out: grown.out };
}

const RETRIED = [
  user(1, "Check the stock"),
  said(2, ["First a look.", call("c1", "ls")], "toolUse"), result(3, "c1"),
  failed(4), omit(4.1, 4),
  said(8, ["Running again.", call("c2", "make")], "toolUse"), result(10, "c2"),
  said(11, ["All good."]),
];
test("a turn Pi tries again runs on from the error, and the call it makes then is running", () => {
  const { s, out } = read(RETRIED);
  expect(out).toEqual([
    ["runs", "", ""], ["runs", "", "running"], ["runs", "", "tool"],
    ["ended", "", "tool"], ["runs", "", "tool"],
    ["runs", "", "tool running"], ["runs", "", "tool tool"], ["ended", "All good.", "tool tool"],
  ]);
  expect(s.turns.length).toBe(1);
  expect([s.turns[0].durationMs, s.turns[0].endTs, s.turns[0].interrupted, s.turns[0].errors]).toEqual([10000, ms(11), false, ["503: overloaded"]]);
});

test("a half answer Pi dropped leaves the reply once the next answer is there", () => {
  const { s, out } = read([
    user(1, "What is the total?"), failed(3, ["The total is"], "terminated"), omit(3.1, 3), said(7, ["The total is 42."]),
  ]);
  expect(out).toEqual([["runs", "", ""], ["ended", "The total is", ""], ["runs", "The total is", ""], ["ended", "The total is 42.", ""]]);
  expect([s.turns[0].afterBy, s.turns[0].durationMs]).toEqual(["e7", 6000]);
});

test("with every try failed the turn has failed, and keeps the last half answer there is", () => {
  const lines = [
    user(1, "Is the shop up?"), failed(2, ["Looking at"], "terminated"), omit(2.1, 2), failed(5, ["The shop is"], "terminated"), omit(5.1, 5),
    failed(9), omit(9.1, 9), failed(17),
  ];
  const { s, out } = read(lines);
  expect(out.at(-2)).toEqual(["runs", "The shop is", ""]);
  expect(out.at(-1)).toEqual(["ended", "The shop is", ""]);
  expect([s.turns[0].errors.length, s.turns[0].durationMs, s.turns[0].endTs]).toEqual([4, 16000, ms(17)]);
});

test("a half answer stays when the tries after it fail or are stopped before a word, though they count tokens", () => {
  const half = [user(1, "When is it open?"), counted(failed(2, ["Open until ten, and"], "terminated")), omit(2.1, 2), counted(failed(4, [], "terminated"))];
  const { s, out } = read([...half, omit(4.1, 4), counted(failed(8, [], "terminated"))]);
  expect(out.slice(1)).toEqual([["ended", "Open until ten, and", ""], ["runs", "Open until ten, and", ""], ["ended", "Open until ten, and", ""], ["runs", "Open until ten, and", ""], ["ended", "Open until ten, and", ""]]);
  expect([s.turns[0].errors.length, s.turns[0].durationMs]).toEqual([3, 7000]);
  const stopped = read([...half.slice(0, 3), counted(said(5, [], "aborted"))]).s.turns[0];
  expect([reply(stopped), stopped.interrupted, stopped.durationMs]).toEqual(["Open until ten, and", true, 4000]);
  // Nor does it go for one cut at the output limit before a word.
  expect(read([...half, omit(4.1, 4), counted(said(8, [], "length"))]).out.at(-1)[1]).toBe("Open until ten, and");
  // It goes with the first word or call of a later try, and when one ends well with neither.
  expect(read([...half, omit(4.1, 4), counted(said(8, ["Until ten."]))]).out.at(-1)[1]).toBe("Until ten.");
  expect(read([...half, omit(4.1, 4), counted(said(8, [call("c1", "ls")], "toolUse"))]).out.at(-1)).toEqual(["runs", "", "running"]);
  expect(read([...half, omit(4.1, 4), counted(said(8, []))]).out.at(-1)).toEqual(["ended", "", ""]);
});

test("a prompt after a failed turn is a turn of its own, whether Pi was waiting to try again or not", () => {
  for (const waiting of [true, false]) {
    const { s } = read([user(1, "Is it up?"), failed(3), ...(waiting ? [omit(3.1, 3)] : []), user(300, "And now?"), said(302, ["Yes."])]);
    expect(s.turns.map((t) => [t.prompt, reply(t), t.done, t.durationMs, t.endTs, t.answeredBy, t.answeredIn])).toEqual([
      ["Is it up?", "", true, 2000, ms(3), null, null], ["And now?", "Yes.", true, 2000, ms(302), null, null],
    ]);
  }
});

test("a session too long for the model: the turn runs on once Pi works on it again", () => {
  const { s, out } = read([user(1, "Read them"), failed(2, [], FULL), omit(2.1, 2), shortened(9), said(12, ["Now it fits.", call("c1", "ls")], "toolUse"), result(13, "c1"), said(14, ["Read."])]);
  expect(out.map((x) => x[0])).toEqual(["runs", "ended", "ended", "ended", "runs", "runs", "ended"]);
  expect([s.turns[0].compactions, s.turns[0].durationMs]).toEqual([1, 13000]);
});

test("a turn stays failed where Pi could not shorten the session, and where the person shortens it", () => {
  expect(read([user(1, "Read them"), failed(2, [], FULL), omit(2.1, 2)]).out.at(-1)[0]).toBe("ended");
  // /compact after an error Pi did not try again, and after one it had left out but could not mend.
  for (const lines of [[failed(2)], [failed(2, [], FULL), omit(2.1, 2)]]) {
    const { s, out } = read([user(1, "Read them"), ...lines, shortened(60)]);
    expect(out.at(-1)[0]).toBe("ended");
    expect([s.turns[0].durationMs, s.turns[0].compactions, s.turns[0].errors.length]).toEqual([1000, 1, 1]);
    expect(read([user(1, "Read them"), ...lines, shortened(60), user(90, "Again"), said(92, ["Read."])]).s.turns.map((t) => [reply(t), t.durationMs])).toEqual([["", 1000], ["Read.", 2000]]);
  }
});

test("an edit of another entry, or one with new words, does not open the turn", () => {
  const other = { ...omit(3, 2), targetId: "e1" };
  const words = { ...omit(3, 2), replacement: { content: [text("shorter")] } };
  for (const edit of [other, words]) expect(read([user(1, "Go"), failed(2), edit]).out.at(-1)[0]).toBe("ended");
});

test("an answer cut at the output limit goes when Pi asks again, and stays when it does not", () => {
  const cut = [user(1, "Write it all"), said(5, ["Chapter one, and"], "length")];
  expect(read(cut).out.at(-1)).toEqual(["ended", "Chapter one, and", ""]);
  const { out } = read([...cut, omit(5.1, 5), shortened(9), said(12, ["Chapter one. The end."])]);
  expect(out.slice(2)).toEqual([["ended", "Chapter one, and", ""], ["ended", "Chapter one, and", ""], ["ended", "Chapter one. The end.", ""]]);
  // Pi goes on with no edit where the cut answer has calls: it says they failed, and drops nothing.
  const { s } = read([user(1, "Write it"), said(5, ["Writing.", call("c1", "cat")], "length"), result(5.1, "c1", "cut off", { isError: true }), said(9, ["Done in two parts."])]);
  expect([reply(s.turns[0]), s.turns[0].steps.map((x) => x.t ?? x.calls.join()), s.turns[0].durationMs]).toEqual(["Done in two parts.", ["Writing.", "bash"], 8000]);
});

test("Pi before 0.87 wrote no edit: the turn runs on from its next work", () => {
  const { out } = read(RETRIED.filter((l) => l.type !== "context_edit"));
  expect(out.map((x) => x[0])).toEqual(["runs", "runs", "runs", "ended", "runs", "runs", "ended"]);
  expect(read([user(1, "Total?"), failed(3, ["The total is"]), said(7, ["The total is 42."])]).out.at(-1)).toEqual(["ended", "The total is 42.", ""]);
  // Stopped while it answered again.
  const { s } = read([user(1, "Total?"), failed(3), said(7, [], "aborted")]);
  expect([s.turns[0].interrupted, s.turns[0].durationMs]).toEqual([true, 6000]);
});

test("a call a failed response was still writing is not listed", () => {
  const { s, out } = read([user(1, "Write it"), failed(3, ["Writing.", call("c1", {}, "write")], "terminated"), omit(3.1, 3), said(9, ["Once more.", call("c2", {}, "write")], "toolUse")]);
  expect(out.at(-1)).toEqual(["runs", "", "running"]);
  expect([s.turns[0].tools, s.turns[0].steps.map((x) => x.t ?? x.ids.join())]).toEqual([1, ["Once more.", "c2"]]);
});

test("the read for the Thinking tab has the same turns, without the dropped response's thinking", () => {
  const think = (t) => ({ type: "thinking", thinking: t });
  const lines = [user(1, "Total?"), failed(3, [think("Half a thought"), "The total is"]), omit(3.1, 3), failed(6, [think("Another")]), omit(6.1, 6), said(9, [think("Adding up."), "The total is 42."])];
  const { a, b, s } = both(lines, { reasoning: true });
  expect(b).toEqual(a);
  expect([reply(s.turns[0]), s.turns[0].reasoning]).toEqual(["The total is 42.", ["Adding up."]]);
  // An empty answer drops the failed one's thinking as it drops its words.
  const none = both([...lines.slice(0, 3), counted(said(9, []))], { reasoning: true }).s.turns[0];
  expect([reply(none), none.reasoning]).toEqual(["", []]);
  // The words stay as long as in a read without thinking.
  const half = lines.slice(0, 5);
  expect(reply(both(half, { reasoning: true }).s.turns[0])).toBe(reply(both(half).s.turns[0]));
});

test("a Pi turn stopped with Esc ran until then", () => {
  const { s } = read([user(1, "Build it"), said(2, ["Building.", call("c1", "make")], "toolUse"), result(3.5, "c1", "Command aborted", { isError: true }), said(3.6, [], "aborted"), user(60, "What happened?"), said(61, ["Stopped."])]);
  const { head, steps } = rowsOf(s, s.turns[0]);
  expect([s.turns[0].interrupted, s.turns[0].durationMs, head.total]).toEqual([true, 2600, 2600]);
  expect(steps.at(-1)).toMatchObject({ lk: "stop", start: 2600 });
});

test("a stop another agent writes gives no time, since its line can come later", () => {
  const s = applied([{ k: "p", o: "human", ts: at(1), t: "Build it" }, { k: "t", t: "Building." }, { k: "i", ts: at(500) }]);
  expect([s.turns[0].interrupted, s.turns[0].durationMs, s.turns[0].endTs]).toEqual([true, 0, null]);
});

test("an answer finished before the failed response stays the reply's", () => {
  // An extension had Pi go on after its answer, and that response failed.
  const { s } = read([user(1, "Total?"), said(3, ["The total is 42."]), failed(5), omit(5.1, 5), said(9, ["And 3 left."])]);
  expect(reply(s.turns[0])).toBe("The total is 42.\n\nAnd 3 left.");
});
