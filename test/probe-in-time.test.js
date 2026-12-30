// bun test: the probe, which measures parts out of view, inside a draw's time, and what a stopped
// draw costs the parts it was to measure. Herdr stops a draw at about 50 ms and runs no catch
// after it. Here the price of a part is a wait put on the test's pane, and the stop an error that
// leaves the draw open as Herdr does, so the times are the test's own. On the render harness
// (test/render-harness.js), with made-up turns (scripted).
import { test, expect } from "bun:test";

import { H, scripted, setup, sliced } from "./render-harness.js";

setup();

const STOP = "stopped by Herdr";
function events(n) {
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1, 8, 0) + i * 20000).toISOString();
    ev.push({ k: "p", o: "human", t: `Turn ${i}: check the cart total for order ${i}.`, ts });
    ev.push({ k: "t", t: `Done for order ${i}. The totals round per line.` });
    ev.push({ k: "d", ms: 1000, ts });
  }
  return ev;
}
const wait = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };

// A pane whose rows are built and shaped and none of them measured. probed(k) runs as the pane
// builds the part k in the probe; run.draw draws once, answers the sizes of the parts it laid out
// when it was not stopped, and runs the timers it set. Stops are counted.
async function unmeasured(turns, probed = () => {}) {
  const { v, cx } = await scripted(events(turns));
  v.debug = false;
  v.width = 560; v.rootH = 1100; v.listH = 1000;
  H.listWindow = (k) => ({ start: Math.max(0, k - 14), end: k });
  v.shapeBudget = Infinity;
  for (let k = 0; k < 400; k++) { v.render(cx); cx.flush(0); if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0)) break; }
  v.shapeBudget = null;
  v.meas = new Map(); v.measVer = (v.measVer ?? 0) + 1;
  v.probeTries = new Map(); v.probeQuiet = null; v.probeWalk = null; v.probeEpoch = (v.probeEpoch ?? 0) + 1;
  for (const r of v.baseRows) delete r.probeOk;
  sliced(v);
  const run = { stops: 0, built: [], due: 0 };
  const partContent = v.partContent;
  let inProbe = null;
  const probe = v.probe;
  v.probe = function (t, due) { run.due = due.length; inProbe = new Map(due.map((d) => [d[0], d[1]])); try { return probe.call(this, t, due); } finally { inProbe = null; } };
  v.partContent = function (t, r, ...a) {
    if (inProbe?.has(r)) { run.built.push([r.key, inProbe.get(r)]); probed(r.key, run); }
    return partContent.call(this, t, r, ...a);
  };
  // What the pane has noted of the draw as the stop falls: an error, unlike a stop, runs its catch.
  let noted = null;
  const frame = v.frame;
  v.frame = function (...a) { try { return frame.apply(this, a); } catch (e) { noted = this.probing; throw e; } };
  run.draw = () => {
    run.built = [];
    run.due = 0;
    v.cutUntil = 0;
    try { v.render(cx); } catch (e) {
      if (e?.message !== STOP) throw e;
      run.stops++;
      v.renderOpen = true;
      v.probing = noted;
      cx.timers = [];
      return false;
    }
    for (const [key, sig] of run.built) v.probed(key, sig, { width: 300, height: 40 * v.zoom() }, cx);
    cx.flush(0);
    return true;
  };
  run.all = (max) => { for (let k = 0; k < max && v.probeLeft !== 0; k++) run.draw(); };
  // The turns whose reply has no measure in the end.
  run.missing = () => v.baseRows.filter((r) => r.kind === "turn" && r.shape?.md != null && !(v.measured(v.cmdFor(r)) > 0)).map((r) => v.cmdFor(r).key);
  v.probeLeft = 1;
  return { v, run };
}
const stop = () => { throw new Error(STOP); };

test("a draw measures parts only while it has the time: sixteen parts of 10 ms each are not all built in one draw, and every one is measured in the end", async () => {
  const { v, run } = await unmeasured(60, () => wait(10));
  let most = 0;
  for (let k = 0; k < 200 && v.probeLeft !== 0; k++) { run.draw(); most = Math.max(most, run.built.length); }
  expect([most > 0, most <= 4, run.missing()]).toEqual([true, true, []]);
}, 60000);

test("a part that costs nearly nothing leaves room for the others: a draw still measures many at once", async () => {
  const { v, run } = await unmeasured(60);
  let most = 0;
  for (let k = 0; k < 200 && v.probeLeft !== 0; k++) { run.draw(); most = Math.max(most, run.built.length); }
  expect([most > 4, run.missing()]).toEqual([true, []]);
}, 60000);

test("three draws stopped in the probe leave no part unmeasured", async () => {
  const { run } = await unmeasured(60, (_k, r) => { if (r.stops < 3 && r.built.length === Math.min(3, r.due)) stop(); });
  run.all(200);
  expect([run.stops, run.missing()]).toEqual([3, []]);
}, 60000);

test("a part no draw can measure is given up after three draws of its own, and every other part is measured", async () => {
  let bad = null;
  const { run } = await unmeasured(60, (k, r) => { if (bad == null && r.built.length === 3) bad = k; if (k === bad) stop(); });
  run.all(300);
  expect([run.stops >= 3 && run.stops <= 4, run.missing()]).toEqual([true, [bad]]);
}, 60000);

test("something else that stops every draw: the probe rests after eight, no part has lost its tries for it, and all are measured once draws end again", async () => {
  let broken = true;
  const { v, run } = await unmeasured(300);
  // Stopped once the parts were chosen and before the first was built.
  const probe = v.probe;
  v.probe = function (...a) { if (broken) stop(); return probe.apply(this, a); };
  run.all(400);
  const stops = run.stops;
  const lost = [...v.probeTries.values()].filter((n) => n >= 3).length;
  broken = false;
  expect(run.draw()).toBe(true);
  const resting = run.due;
  v.probeRest.until = 0;
  v.probeLeft = 1;
  run.all(400);
  expect([stops, lost, resting, run.missing()]).toEqual([8, 0, 0, []]);
}, 60000);

test("the opening does not wait for parts while the probe rests", async () => {
  const { v, run } = await unmeasured(60, () => stop());
  const rows = v.baseRows;
  const waiting = v.partsWaiting(rows, 0, rows.length);
  v.probeRest = { base: v.sigBase(), until: performance.timeOrigin + performance.now() + 60000 };
  expect([waiting, v.partsWaiting(rows, 0, rows.length), run.stops]).toEqual([true, false, 0]);
}, 60000);
