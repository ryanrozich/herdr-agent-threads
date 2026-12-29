// bun test: a count given again, lower, in the loading chart's series (core/burn.js): the
// buckets drain, and the model's total loses the exact amount, past float32's whole numbers
// too. Made-up sessions only.
import { test, expect } from "bun:test";

import { BURN, newBurn, burnTokens } from "../mods/agent-threads/core/burn.js";
import { newSession, apply, sessionStats } from "../mods/agent-threads/core/turns.js";

const T0 = Date.UTC(2026, 10, 20, 9, 0);
const held = (b, slot) => Array.from({ length: BURN.N }, (_, i) => b.data[i * BURN.COLS + slot]);

test("a count corrected to zero after a total past float32's whole numbers leaves a total of zero", () => {
  const b = newBurn();
  burnTokens(b, T0, "opus 5.5", 2 ** 25);
  for (let k = 0; k < 10; k++) burnTokens(b, T0, "opus 5.5", 1);
  expect(b.tot[0]).toBe(33554442);
  expect(held(b, 0)[0]).toBe(33554432);
  burnTokens(b, T0 + 600000, "opus 5.5", -33554442);
  expect(held(b, 0).every((x) => x === 0)).toBe(true);
  expect(b.tot[0]).toBe(0);
});

test("an ordinary correction takes the amount off the total and the earlier bucket", () => {
  const b = newBurn();
  burnTokens(b, T0, "opus 5.5", 100);
  burnTokens(b, T0 + 600000, "opus 5.5", -50);
  expect(b.tot[0]).toBe(50);
  expect(held(b, 0)[0]).toBe(50);
});

test("an id given again as zero leaves the chart's total at the status line's tokens", () => {
  const s = newSession("s", "f.jsonl");
  const iso = (ms) => new Date(ms).toISOString();
  const count = (o, ms) => apply(s, { k: "m", id: "a", m: "claude-opus-5-5", u: { i: 0, o, cr: 0, cc: 0 }, ts: iso(ms) });
  apply(s, { k: "p", o: "human", t: "Sum the cart", ts: iso(T0) });
  // One token more at a time, so each is rounded away in the bucket.
  for (let k = 0; k <= 10; k++) count(2 ** 25 + k, T0 + 1000 + k);
  expect(s.burn.tot[0]).toBe(2 ** 25 + 10);
  count(0, T0 + 600000);
  expect(sessionStats(s.turns).tokens).toBe(0);
  expect(s.burn.tot[0]).toBe(0);
});
