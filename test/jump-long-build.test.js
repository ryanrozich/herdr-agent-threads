// bun test: a jump to a turn the list does not hold yet waits for the list. A scroll to a place
// waits 2 s at most for the rows to settle. The rows of a long session loaded back to its first
// turn took 13 s to build in a real Herdr on a busy machine: Home was taken after 2 s, found its
// turn in no row, and was dropped. The list never moved. On test/render-harness.js.
import { test, expect } from "bun:test";

import { draw, openAt, scripted, settleList, setup, simList } from "./render-harness.js";

setup();

const TURNS = 60;
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + s * 1000).toISOString();

// A search leaves only the newest turn in the list, then a jump goes to turn 3: the rows of
// every turn are built first, a slice a draw.
async function jumping() {
  const ev = [];
  for (let n = 1; n <= TURNS; n++) {
    ev.push({ k: "p", o: "human", t: n === TURNS ? "Run the checkout test" : `Step ${n} of the cart page`, ts: at(60 * n) });
    ev.push({ k: "t", t: `Step ${n} is done.` }, { k: "d", ms: 3000, ts: at(60 * n + 3) });
  }
  const { v, cx } = await scripted(ev);
  const sim = simList(v);
  v.listH = 600;
  openAt(v, cx, sim, 700);
  v.action("search:checkout", cx);
  settleList(v, cx, sim);
  expect(v.rowIndex("0:3")).toBe(-1);
  v.buildMax = () => 0;
  v.action("search:#3", cx);
  draw(v, cx);
  expect(v.rowJob).toBeTruthy();
  expect(v.rowIndex("0:3")).toBe(-1);
  return { v, cx, sim };
}

test("a jump whose turn is not in the list after 2 s is still made once the list has it", async () => {
  const { v, cx, sim } = await jumping();
  v.scrollWait = Date.now() - 5000;
  draw(v, cx);
  expect(v.rowJob).toBeTruthy();
  delete v.buildMax;
  settleList(v, cx, sim);
  const f = sim.last();
  const i = f.keys.indexOf("0:3");
  const y = f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off;
  expect(i).toBeGreaterThan(-1);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y).toBeLessThan(v.listH);
  expect(v.sel).toBe("0:3");
});

test("a wheel while the list is built ends the jump", async () => {
  const { v, cx, sim } = await jumping();
  v.scrollWait = Date.now() - 5000;
  draw(v, cx);
  expect(v.scrollTo).toBeTruthy();
  v.rowsMemo = v.rowsMemo?.filter((r) => r.kind !== "spacer");
  sim.wheel(-30);
  expect(v.scrollTo).toBe(null);
});

test("a jump to a turn that no list will hold is dropped once the rows are built", async () => {
  const { v, cx, sim } = await jumping();
  v.scrollTo = { key: "0:9999", how: "center" };
  delete v.buildMax;
  settleList(v, cx, sim);
  expect(v.scrollTo).toBe(null);
});
