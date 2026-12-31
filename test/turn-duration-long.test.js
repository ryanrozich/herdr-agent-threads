// bun test: Claude Code's turn_duration line sometimes gives far more time than its turn had: it
// counts from many turns before. The turn then shows the time there was, from its prompt (or the
// first prompt answered with it) to that line.
import { expect, test } from "bun:test";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";

const at = (min, sec = 0) => new Date(Date.UTC(2026, 10, 6, 10, min, sec)).toISOString();
const MIN = 60000;
function session(...events) {
  const s = newSession("s", "f");
  for (const e of events) apply(s, e);
  return s;
}
const ask = (ts, t = "Check the cart totals", o = "human") => ({ k: "p", o, ts, t });
const text = (ts, t = "They add up.") => ({ k: "t", t, ts });
const call = (ts) => ({ k: "u", n: "Bash", id: `c${ts}`, ts });
const times = (s) => s.turns.map((t) => t.durationMs);

test("a turn of 10 minutes whose line says 4 hours took 10 minutes, and the next one is its own", () => {
  const s = session(ask(at(0)), text(at(1)), { k: "d", ms: MIN, ts: at(1) }, ask(at(5)), call(at(6)), text(at(15)), { k: "s", ts: at(15) }, { k: "d", ms: 240 * MIN, ts: at(15) }, ask(at(20)), text(at(22)), { k: "d", ms: 2 * MIN, ts: at(22) });
  expect(times(s)).toEqual([MIN, 10 * MIN, 2 * MIN]);
});

test("a time that fits is kept as it is given: one with a pause, and one a moment longer than its lines", () => {
  const s = session(ask(at(0)), text(at(9)), { k: "d", ms: 3 * MIN, ts: at(9) }, ask(at(10)), text(at(11)), { k: "d", ms: MIN + 1500, ts: at(11) });
  expect(times(s)).toEqual([3 * MIN, MIN + 1500]);
});

test("a prompt sent while the first one had no reply: both are answered together, and the time counts from the first", () => {
  const s = session(ask(at(0)), call(at(1)), ask(at(4), "And the taxes"), text(at(6)), { k: "s", ts: at(6) }, { k: "d", ms: 6 * MIN, ts: at(6) });
  expect(s.turns[0].answeredBy).toBe(2);
  expect(times(s)).toEqual([0, 6 * MIN]);
  // Too long a time is cut there as well, not at the second prompt.
  const long = session(ask(at(0)), call(at(1)), ask(at(4), "And the taxes"), text(at(6)), { k: "s", ts: at(6) }, { k: "d", ms: 300 * MIN, ts: at(6) });
  expect(times(long)).toEqual([0, 6 * MIN]);
});

test("a prompt sent after the first one had its text: each turn has its own time, and the two do not overlap", () => {
  const s = session(ask(at(0)), text(at(3)), { k: "m", id: "m1", u: { i: 1, o: 1, cr: 0, cc: 0 }, ts: at(3) }, ask(at(4), "And the taxes"), text(at(6)), { k: "s", ts: at(6) }, { k: "d", ms: 6 * MIN, ts: at(6) });
  expect(times(s)).toEqual([3 * MIN, 2 * MIN]);
});

test("a background wake-up's time is added to its turn, cut to its own start", () => {
  const s = session(ask(at(0)), text(at(2)), { k: "d", ms: 2 * MIN, ts: at(2) }, { k: "p", o: "auto-continuation", ts: at(30), t: null }, text(at(31)), { k: "d", ms: 200 * MIN, ts: at(31) });
  expect(times(s)).toEqual([3 * MIN]);
});

test("lines with no time are taken as given", () => {
  const s = session({ k: "p", o: "human", t: "Check the cart totals" }, text(undefined), { k: "d", ms: 240 * MIN });
  expect(times(s)).toEqual([240 * MIN]);
});
