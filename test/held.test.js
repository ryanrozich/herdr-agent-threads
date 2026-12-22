// bun test: a session's turns by number (core/held.js), the one place that says what a turn's
// number means in the array that holds it.
import { expect, test } from "bun:test";
import { firstKey, firstNo, heldBefore, holds, placeOf, turnBy } from "../mods/agent-threads/core/held.js";

const run = (k) => Array.from({ length: k }, (_, i) => ({ n: i + 1 }));

test("a turn is found by its number, and its place in the array comes from the number", () => {
  const turns = run(5);
  expect(turnBy(turns, 1)).toBe(turns[0]);
  expect(turnBy(turns, 5)).toBe(turns[4]);
  expect(turnBy(turns, 6)).toBeUndefined();
  expect(turnBy(turns, 0)).toBeUndefined();
  expect(turnBy(null, 1)).toBeUndefined();
  for (const t of turns) expect(turns[placeOf(turns, t.n)]).toBe(t);
});

test("a session holds a turn only when it is the very one of that number", () => {
  const s = { turns: run(3) };
  expect(holds(s, s.turns[1])).toBe(true);
  expect(holds(s, { n: 2 })).toBe(false);
  expect(holds(s, null)).toBe(false);
  expect(holds(null, s.turns[1])).toBe(false);
});

test("the oldest turn held gives the first number, the first key and how many are held before a turn", () => {
  const s = { turns: run(4) };
  expect(firstNo(s.turns)).toBe(1);
  expect(firstNo([])).toBe(1);
  expect(firstKey(s, 2)).toBe("2:1");
  expect(firstKey({ turns: [] }, 0)).toBe("0:1");
  expect(heldBefore(s.turns, 1)).toBe(0);
  expect(heldBefore(s.turns, 4)).toBe(3);
});
