// bun test: Claude Code's turn_duration line sometimes gives far more time than its turn had: it
// counts from many turns before. The turn then shows the time there was, from where its work began
// to that line. A time that is up to three minutes past that is left as given.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { refBuild } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const at = (min, sec = 0) => new Date(Date.UTC(2026, 10, 6, 10, min, sec)).toISOString();
const MIN = 60000;
function session(...events) {
  const s = newSession("s", "f");
  for (const e of events) apply(s, e);
  return s;
}
const ask = (ts, t = "Check the cart totals") => ({ k: "p", o: "human", ts, t });
const wake = (ts, o = "auto-continuation") => ({ k: "p", o, ts, t: null });
const text = (ts, t = "They add up.") => ({ k: "t", t, ts });
const call = (ts) => ({ k: "u", n: "Bash", id: `c${ts}`, ts });
const stop = (ts) => ({ k: "s", ts });
const took = (ts, min) => ({ k: "d", ms: min * MIN, ts, c: 1 });
const mins = (s) => s.turns.map((t) => t.durationMs / MIN);

test("a turn of 10 minutes whose line says 4 hours took 10 minutes, and the ones beside it keep theirs", () => {
  expect(mins(session(ask(at(0)), text(at(1)), took(at(1), 1), ask(at(5)), call(at(6)), text(at(15)), stop(at(15)), took(at(15), 240), ask(at(20)), text(at(22)), took(at(22), 2)))).toEqual([1, 10, 2]);
});

test("through both readers of a session file", () => {
  const f = join(mkdtempSync(join(tmpdir(), "threads-long-")), "s.jsonl");
  writeFileSync(f, [
    { type: "user", uuid: "00000000-0000-4000-8000-000000000001", timestamp: at(0), origin: { kind: "human" }, message: { role: "user", content: "Check the cart totals" } },
    { type: "assistant", uuid: "00000000-0000-4000-8000-000000000002", timestamp: at(10), message: { id: "m1", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "They add up." }] } },
    { type: "system", subtype: "turn_duration", durationMs: 240 * MIN, uuid: "00000000-0000-4000-8000-000000000003", timestamp: at(10) },
  ].map((l) => `${JSON.stringify(l)}\n`).join(""));
  for (const THREADS_NOJQ of ["0", "1"]) expect(mins(refBuild(f, "claude", { env: { ...process.env, THREADS_NOJQ } }))).toEqual([10]);
});

test("a time that is shorter, or up to three minutes longer, is kept as given; one past that is not", () => {
  const one = (given) => mins(session(ask(at(0)), text(at(9)), took(at(9), given)));
  expect([3, 9, 12, 12.1].map(one)).toEqual([[3], [9], [12], [9]]);
});

test("another agent's time is kept as given", () => {
  const { c, ...d } = took(at(5), 240);
  expect(c).toBe(1);
  expect(mins(session(ask(at(0)), text(at(5)), d))).toEqual([240]);
});

test("a prompt sent while Claude works: the time counts from the first one, right or cut", () => {
  const two = (given, ...said) => mins(session(ask(at(0)), call(at(1)), ...said, ask(at(6), "And the taxes"), text(at(9)), stop(at(9)), took(at(9), given)));
  expect(two(9)).toEqual([0, 9]);
  expect(two(300)).toEqual([0, 9]);
  // The first one had a text by then.
  expect(two(9, text(at(3))).at(-1)).toBe(9);
  expect(two(300, text(at(3))).at(-1)).toBe(9);
});

test("a background wake-up's time is added to its turn, from the first line that woke it", () => {
  const first = [ask(at(0)), text(at(2)), took(at(2), 2), wake(at(30)), call(at(31))];
  expect(mins(session(...first, text(at(40)), took(at(40), 200)))).toEqual([12]);
  expect(mins(session(...first, wake(at(35)), text(at(40)), took(at(40), 10)))).toEqual([12]);
  // A person's prompt, or a notice, comes into it: the time is the new row's, from there too.
  expect(mins(session(...first, ask(at(35), "And the taxes"), text(at(40)), took(at(40), 10)))).toEqual([2, 10]);
  expect(mins(session(...first, wake(at(35), "task-notification"), text(at(40)), took(at(40), 10)))).toEqual([2, 10]);
});

test("a Stop hook sends Claude back, or a notice comes into a scheduled tick's work: a time from where that work began is right", () => {
  const back = [ask(at(0)), { ...text(at(4)), a: 1 }, stop(at(4)), call(at(5)), call(at(8))];
  expect(mins(session(...back, ask(at(9), "And the taxes"), text(at(20)), stop(at(20)), took(at(20), 20)))).toEqual([4, 20]);
  expect(mins(session(...back, ask(at(9), "And the taxes"), text(at(20)), stop(at(20)), took(at(20), 240)))).toEqual([4, 20]);
  const tick = [ask(at(0)), text(at(1)), took(at(1), 1), { k: "w", o: "scheduled", ts: at(10) }, call(at(11)), text(at(19)), wake(at(20), "task-notification"), text(at(25)), stop(at(25))];
  expect(mins(session(...tick, took(at(25), 15))).at(-1)).toBe(15);
  expect(mins(session(...tick, took(at(25), 240))).at(-1)).toBe(15);
});

test("work Claude was sent back to that has ended does not lend its start to a much later prompt", () => {
  const back = [ask(at(0)), { ...text(at(4)), a: 1 }, stop(at(4)), call(at(5))];
  const later = [ask(at(50), "And the taxes"), text(at(55)), took(at(55), 240)];
  for (const ended of [[stop(at(7))], [{ k: "i", ts: at(7) }], [{ k: "w", o: "scheduled", ts: at(6) }, stop(at(7))]]) {
    expect(mins(session(...back, ...ended, ...later)).at(-1)).toBe(5);
  }
});

test("a second line with no prompt between counts from the first", () => {
  expect(mins(session(ask(at(0)), text(at(5)), stop(at(5)), took(at(5), 5), text(at(7)), stop(at(7)), took(at(7), 240)))).toEqual([7]);
});

test("a stopped turn, or one with no line of its own, does not lend its start to the next", () => {
  expect(mins(session(ask(at(0)), call(at(1)), { k: "i", ts: at(2) }, ask(at(20)), text(at(25)), took(at(25), 240))).at(-1)).toBe(5);
  expect(mins(session(ask(at(0)), text(at(2)), stop(at(2)), ask(at(20)), text(at(25)), took(at(25), 240)))).toEqual([2, 5]);
});

test("a session read from its end, whose first row has no time: the next prompt's time is cut to its own", () => {
  expect(mins(session({ k: "p", o: "human", t: "" }, ask(at(0)), call(at(1)), text(at(10)), took(at(10), 240))).at(-1)).toBe(10);
});

test("lines with no time are taken as given", () => {
  expect(mins(session(ask(at(0)), text(at(5)), took(undefined, 240)))).toEqual([240]);
  expect(mins(session({ k: "p", o: "human", t: "Check the cart totals" }, text(undefined), { k: "d", ms: 240 * MIN, c: 1 }))).toEqual([240]);
});

test("a line stamped before its prompt gives no time below nothing", () => {
  expect(mins(session(ask(at(5)), text(at(5)), took(at(4), 240)))).toEqual([0]);
});
