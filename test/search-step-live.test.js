// bun test: on a live session a step through a search's matches moves one place in the
// numbering the field shows. The place is counted from the newest match, so each match that
// came in moved every place by one: a press after two had come in showed "3 of 10" become
// "6 of 12". While the selection is on a match the count it was numbered in holds (main.js
// heldCount), and the field says how many matches came in since. On the render harness
// (test/render-harness.js), on a staged session.
import { test, expect } from "bun:test";

import { draw, scripted, setup } from "./render-harness.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + s * 1000).toISOString();
const has = (n) => n % 4 === 0;
const turn = (n, hit) => [
  { k: "p", o: "human", t: hit ? `Open the settings card, take ${n}` : `Tidy the cart page, take ${n}`, ts: at(2 * n) },
  { k: "t", t: `Done with take ${n}.` }, { k: "d", ms: 1000, ts: at(2 * n + 1) },
];
// A pane on a session of 40 turns, every 4th naming the settings: 10 matches, searched for.
async function searched() {
  const r = await scripted(Array.from({ length: 40 }, (_, i) => turn(i + 1, has(i + 1))).flat());
  r.v.width = 900;
  r.v.debug = false;
  r.n = 40;
  // A turn comes in, as a read of a live session brings one.
  r.add = (hit) => { r.n++; for (const e of turn(r.n, hit)) apply(r.s, e); return `0:${r.n}`; };
  r.frames = (k = 3) => { for (let i = 0; i < k; i++) { draw(r.v, r.cx); r.cx.flush(0); } return r.v.filterCount(); };
  r.press = (name) => { expect(r.v.action(name, r.cx)).toBe(true); return [r.v.sel, r.v.filterCount()]; };
  r.frames();
  r.v.setQuery("settings", r.cx);
  expect(r.frames()).toBe("1 of 10 · newest first");
  expect(r.v.sel).toBe("0:40");
  return r;
}

test("a step moves one place when matches came in since the place was drawn", async () => {
  const r = await searched();
  r.press("olderMatch");
  expect(r.press("olderMatch")).toEqual(["0:32", "3 of 10 · newest first"]);
  // Two matches come in, and the press lands before the next draw.
  r.add(true);
  r.add(true);
  const [sel, count] = r.press("olderMatch");
  expect(sel).toBe("0:28");
  expect(count.startsWith("4 of 10 · newest first")).toBe(true);
  // The draws after it keep the place, and say what came in.
  expect(r.frames()).toBe("4 of 10 · newest first · 2 new");
  expect(r.v.sel).toBe("0:28");
});

test("matches that come in while the reader is on a match renumber nothing, and each press is one place", async () => {
  const r = await searched();
  r.press("olderMatch");
  r.press("olderMatch");
  r.add(true);
  r.add(false);
  r.add(true);
  expect(r.frames()).toBe("3 of 10 · newest first · 2 new");
  expect(r.press("olderMatch")).toEqual(["0:28", "4 of 10 · newest first · 2 new"]);
  r.add(true);
  expect(r.frames()).toBe("4 of 10 · newest first · 3 new");
  expect(r.press("newerMatch")).toEqual(["0:32", "3 of 10 · newest first · 3 new"]);
  expect(r.press("newerMatch")).toEqual(["0:36", "2 of 10 · newest first · 3 new"]);
  expect(r.press("newerMatch")).toEqual(["0:40", "1 of 10 · newest first · 3 new"]);
  // To the oldest and its end: the new matches change neither.
  for (let i = 0; i < 9; i++) r.press("olderMatch");
  expect(r.press("olderMatch")).toEqual(["0:4", "10 of 10 · first mention · 3 new"]);
});

test("the newer step at the newest match counted takes the new matches in and goes to the first of them", async () => {
  const r = await searched();
  const a = r.add(true);
  r.add(false);
  const b = r.add(true);
  expect(r.frames()).toBe("1 of 10 · newest first · 2 new");
  expect(r.press("newerMatch")).toEqual([a, "2 of 12 · newest first"]);
  expect(r.press("newerMatch")).toEqual([b, "1 of 12 · newest first"]);
  expect(r.press("newerMatch")).toEqual([b, "1 of 12 · newest first"]);
  expect(r.frames()).toBe("1 of 12 · newest first");
});

test("with no new match the newer step at the newest match stays, and its button says so", async () => {
  const r = await searched();
  const { tooltips } = await import("./render-harness.js");
  expect(tooltips(r.v, r.cx)).toContain("No newer match");
  expect(r.press("newerMatch")).toEqual(["0:40", "1 of 10 · newest first"]);
  r.add(true);
  r.frames();
  expect(tooltips(r.v, r.cx)).not.toContain("No newer match");
  expect(tooltips(r.v, r.cx)).toContain("Newer match (Shift n)");
});

test("a selection off the counted matches, other words and a trim each take the new matches in", async () => {
  const r = await searched();
  r.press("olderMatch");
  const a = r.add(true);
  expect(r.frames()).toBe("2 of 10 · newest first · 1 new");
  // The reader selects the match that came in.
  r.v.sel = a;
  expect(r.frames()).toBe("1 of 11 · newest first");
  // Other words, then the same again: counted afresh.
  r.press("olderMatch");
  r.add(true);
  expect(r.frames()).toBe("2 of 11 · newest first · 1 new");
  r.v.setQuery("settings card", r.cx);
  expect(r.frames()).toBe("3 of 12 · newest first");
  // A trim numbers every turn again: the count starts over, on the same turn.
  r.add(true);
  expect(r.frames()).toBe("3 of 12 · newest first · 1 new");
  const prompt = r.v.findTurn(r.v.sel).prompt;
  measure(r.s);
  const k = trim(r.s, Math.floor(sessionBytes(r.s, 1) * 0.8), 1);
  expect(k).toBeGreaterThan(0);
  r.v.trimmedAll(r.s, k);
  const count = r.frames(6);
  expect(r.v.findTurn(r.v.sel).prompt).toBe(prompt);
  // The match that came in is numbered now, and the trim let go of the oldest match.
  expect(count).toBe("4 of 11 · newest first");
});

test("in a pane under 420 px the new matches show as a plus", async () => {
  const r = await searched();
  r.add(true);
  r.frames();
  r.v.paneW = 400;
  expect(r.v.pw()).toBeLessThan(420);
  expect(r.v.filterCount()).toBe("1 of 10 +1");
});

test("the newer step before the rows hold the match that came in leaves the place and its number", async () => {
  const r = await searched();
  // The rows from before the turn came in, as while a long session's rows are still being
  // built: the count is whole at the press, and the rows do not hold the new match yet.
  const before = r.v.allRows().slice();
  const a = r.add(true);
  const real = r.v.allRows;
  r.v.allRows = () => before;
  const [sel, count] = r.press("newerMatch");
  r.v.allRows = real;
  expect(sel).toBe("0:40");
  expect(count.startsWith("1 of 10 · newest first")).toBe(true);
  expect(r.frames()).toBe("1 of 10 · newest first · 1 new");
  expect(r.press("newerMatch")).toEqual([a, "1 of 11 · newest first"]);
});

test("the same words typed again after the field was cleared are counted afresh", async () => {
  const r = await searched();
  r.press("olderMatch");
  r.add(true);
  r.add(true);
  expect(r.frames()).toBe("2 of 10 · newest first · 2 new");
  // Cleared as the field's own button clears it, then the same words again.
  r.v.query = "";
  r.frames();
  r.v.setQuery("settings", r.cx);
  expect(r.frames()).toBe("4 of 12 · newest first");
});

// With the session server's search (the try branch has both): a count taken while a server's
// first result is still out is of the pages that have come so far.
test("a count taken while a server's first result is out is not held as the numbering", async () => {
  const r = await searched();
  const v = r.v;
  const whole = v.findNow();
  expect(whole.set.size).toBe(10);
  v.held = null;
  v.heldOver = null;
  let out = true;
  v.searchPending = () => out;
  // Two pages in: the count is whole for what it has, and the selection is on one of its matches.
  const part = { ...whole, set: new Set(["0:40", "0:36"]), hit: 2 };
  expect(v.heldCount(part)).toBe(part);
  expect(v.held).toBe(null);
  // The result is in: its count is the numbering, not the two matches from before.
  out = false;
  expect(v.heldCount(whole)).toBe(whole);
  expect(v.held).toBe(whole);
  expect(r.frames()).toBe("1 of 10 · newest first");
});
