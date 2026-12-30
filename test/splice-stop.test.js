// bun test: the pane draws while its rows are built again after a stopped draw. Herdr stops a draw
// that runs past its time, at any call. A stop as a turn's new rows are put in (spliceRows) left the
// rows, their sizes and their index apart, and the build of every row that follows can take several
// draws: until it was done the list was drawn from rows whose sizes did not match. Here the stop is
// an error thrown at one chosen call, and every build after it takes several draws.
import { expect, test } from "bun:test";
import { letGoNow } from "../mods/agent-threads/endwin.js";
import { draw, dropTimers, scripted, settleRows, setup } from "./render-harness.js";

setup();

const STOP = new Error("stopped by Herdr");
const TURNS = 40;
const events = () => Array.from({ length: TURNS }, (_, i) => {
  const ts = new Date(Date.UTC(2026, 10, 1, 8) + i * 60000).toISOString();
  const t = Array.from({ length: 12 }, (_, k) => `Reply ${i}, paragraph ${k}: the cart total rounds per line.`).join("\n\n");
  return [{ k: "p", o: "human", t: `Prompt ${i}: check the cart total ${i}.`, ts }, { k: "t", t }, { k: "d", ts }];
}).flat();
const agree = (v) => v.baseRows.length === v.baseSizes.length && v.baseSizes.every((h) => h > 0)
  && v.baseIndex.size === v.baseRows.length && v.baseRows.every((r, i) => v.baseIndex.get(r.key) === i);

// Throws once from the object's method, at its first call that when() takes.
function stopIn(o, name, when = () => true) {
  const st = { hit: false };
  o[name] = function (...a) {
    if (!st.hit && when(...a)) { st.hit = true; delete o[name]; throw STOP; }
    return Object.getPrototypeOf(this)[name].apply(this, a);
  };
  return st;
}
const PLACES = {
  "before the rows": (v) => stopIn(v.baseRows, "splice", (...a) => a.length > 2),
  "between the rows and their sizes": (v) => stopIn(v.baseSizes, "splice", (...a) => a.length > 2),
  "between the sizes and the index": (v) => stopIn(v.baseIndex, "set"),
};

for (const [where, stop] of Object.entries(PLACES)) for (const [what, first, again] of [
  ["opened", false, false], ["closed", true, false], ["opened and closed again before the next draw", false, true],
]) {
  test(`a card ${what}, its draw stopped ${where}: every draw until the rows are built again works, and the rows end right`, async () => {
    const { v, cx } = await scripted(events());
    v.debug = false;
    const key = `0:${TURNS - 3}`;
    if (first) v.toggle(key, cx);
    settleRows(v, cx);
    dropTimers(v, cx);
    const st = stop(v);
    v.toggle(key, cx);
    expect(() => draw(v, cx)).toThrow(STOP);
    expect(st.hit).toBe(true);
    if (again) v.toggle(key, cx);
    // Every build ends its slice at once.
    v.buildMax = () => 0;
    let during = 0;
    for (let k = 0; k < 2000; k++) {
      draw(v, cx);
      expect(agree(v)).toBe(true);
      if (!v.rowJob) break;
      during++;
    }
    expect(during).toBeGreaterThan(1);
    const open = v.open.has(key);
    expect(open).toBe(!first && !again);
    expect(v.baseRows.some((r) => r.key.startsWith(`md:${key}:`))).toBe(open);
    // The same rows as a build nothing stopped.
    const got = v.baseRows.map((r, i) => `${r.key} ${v.baseSizes[i]}`);
    delete v.buildMax;
    v.rowsKey = null;
    settleRows(v, cx);
    expect(got).toEqual(v.baseRows.map((r, i) => `${r.key} ${v.baseSizes[i]}`));
  }, 30000);
}

test("a draw stopped as the second of two cards goes in, or as an open card's rows change with no more of them: the rows stay in step until all are built again", async () => {
  for (const how of ["two", "same"]) {
    const { v, cx } = await scripted(events());
    v.debug = false;
    const turns = v.current().turns;
    const [low, high] = [`0:${TURNS - 8}`, `0:${TURNS - 3}`];
    if (how === "same") v.toggle(high, cx);
    settleRows(v, cx);
    dropTimers(v, cx);
    const n = v.baseRows.length;
    let puts = 0;
    if (how === "two") for (const k of [low, high]) v.toggle(k, cx);
    else {
      const t = turns[TURNS - 4];
      t.after = [`${t.after[0]} ${"A longer last paragraph of the same reply. ".repeat(20)}`];
      v.unshape(t);
      v.callVer = (v.callVer ?? 0) + 1;
    }
    const st = stopIn(v.baseSizes, "splice", (...a) => a.length > 2 && ++puts === (how === "two" ? 2 : 1));
    expect(() => draw(v, cx)).toThrow(STOP);
    expect(st.hit).toBe(true);
    if (how === "same") expect(v.baseRows.length).toBe(n);
    v.buildMax = () => 0;
    let during = 0;
    for (let k = 0; k < 2000; k++) { draw(v, cx); expect(agree(v)).toBe(true); if (!during) expect(v.baseRows.every((r, i) => v.height(r) === v.baseSizes[i])).toBe(true); if (!v.rowJob) break; during++; }
    expect(during).toBeGreaterThan(1);
  }
}, 60000);

test("the session refused, or its oldest turns let go, between a stopped draw and the next: the pane draws, and no turn that went is kept for the splice", async () => {
  for (const how of ["refused", "trimmed"]) {
    const { v, cx } = await scripted(events());
    v.debug = false;
    const key = `0:${TURNS - 3}`;
    settleRows(v, cx);
    dropTimers(v, cx);
    stopIn(v.baseSizes, "splice", (...a) => a.length > 2);
    v.toggle(key, cx);
    expect(() => draw(v, cx)).toThrow(STOP);
    expect(v.splicePut).toBeTruthy();
    const s = v.current();
    if (how === "refused") v.refuse(s);
    else { const k = letGoNow(s, 5); expect(k).toBe(5); v.trimmedAll(s, k); }
    v.buildMax = () => 0;
    for (let k = 0; k < 300; k++) {
      draw(v, cx);
      if (how === "trimmed") {
        expect(agree(v)).toBe(true);
        expect(v.baseRows.every((r, i) => v.height(r) === v.baseSizes[i])).toBe(true);
      }
      if (!v.rowJob) break;
    }
    expect([v.splicing, v.splicePut]).toEqual([false, null]);
  }
}, 30000);
