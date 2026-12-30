// bun test: the probe, which measures parts out of view, inside a draw's time, and what a stopped
// draw costs the parts it was to measure. Herdr stops a draw at about 50 ms and runs no catch
// after it. Here the clock is moved by hand (wait), so a busy machine changes nothing, and the stop
// is an error that leaves the draw open as Herdr does. On the render harness
// (test/render-harness.js), with made-up turns (scripted).
import { afterEach, test, expect } from "bun:test";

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
// The pane's clock, standing still but for wait, from when a pane is ready (unmeasured).
const real = performance.now;
let clock = 0;
const wait = (ms) => { clock += ms; };
const byHand = () => { clock = Math.max(clock, real.call(performance)); performance.now = () => clock; };
afterEach(() => { performance.now = real; });

// A pane whose rows are built and shaped and none of them measured. probed(k) runs as the pane
// builds the part k in the probe; run.draw draws once, answers the sizes of the parts it laid out
// when it was not stopped, and runs the timers it set. Stops are counted.
async function unmeasured(turns, probed = () => {}) {
  performance.now = real;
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
  byHand();
  return { v, run };
}
const stop = () => { throw new Error(STOP); };

test("a draw measures parts only while it has the time: sixteen parts of 10 ms each are not all built in one draw, and every one is measured in the end", async () => {
  const { v, run } = await unmeasured(60, () => wait(10));
  let most = 0;
  for (let k = 0; k < 200 && v.probeLeft !== 0; k++) { run.draw(); most = Math.max(most, run.built.length); }
  expect([most > 0, most <= 3, run.missing()]).toEqual([true, true, []]);
}, 60000);

test("a part that costs nearly nothing leaves room for the others: a draw still measures many at once", async () => {
  const { v, run } = await unmeasured(60);
  let most = 0;
  for (let k = 0; k < 200 && v.probeLeft !== 0; k++) { run.draw(); most = Math.max(most, run.built.length); }
  expect([most > 4, run.missing()]).toEqual([true, []]);
}, 60000);

test("one dear part does not hold the others to one a draw for long", async () => {
  let dear = null;
  const { v, run } = await unmeasured(60, (k) => { dear ??= k; if (k === dear) wait(32); });
  const frame = v.frame;
  v.frame = function (...a) { wait(10); return frame.apply(this, a); };
  let draws = 0;
  for (; draws < 200 && v.probeLeft !== 0; draws++) run.draw();
  expect([draws < 30, run.missing()]).toEqual([true, []]);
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

test("something else that stops every draw: the probe rests after six, no part has lost its tries for it, no draw is asked for meanwhile, and all are measured once draws end again", async () => {
  let broken = true;
  const { v, run } = await unmeasured(300);
  // Stopped once the parts were chosen and before the first was built.
  const probe = v.probe;
  v.probe = function (...a) { if (broken) stop(); return probe.apply(this, a); };
  run.all(400);
  const restAt = performance.now();
  const stops = run.stops;
  const lost = [...v.probeTries.values()].filter((n) => n >= 3).length;
  broken = false;
  v.probeAbove = false;
  run.draw();
  // At rest: nothing is measured, nothing waits for a measure, and the pane asks for no draw.
  const rest = [run.due, v.probeLeft, v.probeAbove, v.partsWaiting(v.baseRows, 0, v.baseRows.length)];
  const first = v.probeCuts.until - restAt;
  v.probeCuts.until = 0;
  broken = true;
  const t0 = performance.now();
  run.draw();
  run.draw();
  const second = v.probeCuts.until - t0 > 1.5 * first;
  broken = false;
  v.probeCuts.until = 0;
  run.draw();
  run.all(400);
  expect([stops, lost, rest, second, run.missing()]).toEqual([6, 0, [0, 0, true, false], true, []]);
}, 60000);

test("a rest is for one layout: at another width the parts are measured at once", async () => {
  let broken = true;
  const { v, run } = await unmeasured(60);
  const probe = v.probe;
  v.probe = function (...a) { if (broken) stop(); return probe.apply(this, a); };
  run.all(400);
  broken = false;
  const base = v.sigBase();
  const at = [v.probeResting(base), v.probeResting(`${base}x`)];
  expect(at).toEqual([true, false]);
}, 60000);

// What stops a draw may have nothing to do with the parts in it. A repair that measured one part a
// draw after such a stop, or went on for ever, was worse than none.
for (const where of ["before", "after"]) {
  test(`every second draw stopped ${where} the probe, by something else: as many stops as draws it takes to measure sixteen parts at a time, and no part lost`, async () => {
    let n = 0;
    const { v, run } = await unmeasured(300);
    const frame = v.frame;
    v.frame = function (...a) { wait(10); return frame.apply(this, a); };
    const probe = v.probe;
    v.probe = function (...a) {
      const odd = n++ % 2 === 0;
      if (odd && where === "before") stop();
      const out = probe.apply(this, a);
      if (odd) stop();
      return out;
    };
    run.all(1000);
    expect([run.stops <= 24, run.missing()]).toEqual([true, []]);
  }, 60000);
}

test("every second draw stopped, by something else, while each part takes 10 ms: the probe goes on, and no part is lost", async () => {
  let n = 0;
  const { v, run } = await unmeasured(36, () => wait(10));
  const probe = v.probe;
  v.probe = function (...a) { if (n++ % 2 === 0) stop(); return probe.apply(this, a); };
  run.all(400);
  expect([run.stops > 6, run.missing()]).toEqual([true, []]);
}, 60000);

test("every second draw late before the probe begins: the parts wait for the draws that have time", async () => {
  let n = 0;
  const { v, run } = await unmeasured(200, (_k, r) => { wait(1.5); if (performance.now() - r.at > 50) stop(); });
  const frame = v.frame;
  v.frame = function (...a) { run.at = performance.now(); if (n++ % 2 === 0) wait(49); return frame.apply(this, a); };
  run.all(1000);
  expect([run.stops <= 8, run.missing()]).toEqual([true, []]);
}, 60000);

test("every draw late before the probe begins: parts are still measured, several at a time", async () => {
  const { v, run } = await unmeasured(60);
  const frame = v.frame;
  v.frame = function (...a) { wait(38); return frame.apply(this, a); };
  let draws = 0;
  for (; draws < 200 && v.probeLeft !== 0; draws++) run.draw();
  expect([draws < 100, run.missing()]).toEqual([true, []]);
}, 60000);

test("one part in five that no draw can measure: the stops end at a number that does not grow with the parts", async () => {
  const stops = [];
  for (const turns of [100, 300]) {
    const { run } = await unmeasured(turns, (k) => { if (Number(k.split(":").at(-1)) % 5 === 0) stop(); });
    run.all(1000);
    stops.push(run.stops);
  }
  expect([stops.every((x) => x <= 24), Math.abs(stops[0] - stops[1]) <= 4]).toEqual([true, true]);
}, 60000);

test("a part measured in time, in a draw something else then stops, loses no try: three such draws leave it to be measured", async () => {
  const { v, run } = await unmeasured(20, () => wait(20));
  const probe = v.probe;
  v.probe = function (...a) { const out = probe.apply(this, a); if (run.stops < 3) stop(); return out; };
  run.all(200);
  expect([run.stops, run.missing()]).toEqual([3, []]);
}, 60000);

test("a part stopped in a draw of its own loses a try; stopped in a draw that reshaped rows too, it loses none", async () => {
  const tries = [];
  for (const shaped of [0, 20]) {
    const { v, run } = await unmeasured(60, () => stop());
    const probe = v.probe;
    v.probe = function (...a) { this.shapeSpent = shaped; return probe.apply(this, a); };
    run.draw();
    v.probeStopped();
    tries.push([...v.probeTries.values()]);
  }
  expect(tries).toEqual([[1], []]);
}, 60000);

test("draws that reshape rows each time leave no part waiting for ever", async () => {
  const { v, run } = await unmeasured(20, () => wait(20));
  const probe = v.probe;
  v.probe = function (...a) { this.shapeSpent = 20; return probe.apply(this, a); };
  v.probeCost = 40;
  let k = 0;
  for (; k < 100 && !run.built.length; k++) run.draw();
  expect(k > 1 && k < 100).toBe(true);
}, 60000);

// An agent writes for hours, a part at a time, and now and then something else stops a draw. The
// stops, one here and one there, once added up to a rest, and new replies stayed at rough heights.
test("a new part every ten seconds with one draw in five stopped by something else: each is measured within a few draws, all day", async () => {
  const { v, run } = await unmeasured(40);
  run.all(100);
  let seed = 7;
  let broken = false;
  const probe = v.probe;
  v.probe = function (...a) { if (broken) stop(); return probe.apply(this, a); };
  const parts = v.baseRows.filter((r) => r.kind === "turn" && r.shape?.md != null);
  let late = 0;
  for (let k = 0; k < 600; k++) {
    wait(10000);
    const r = parts[k % parts.length];
    const key = v.cmdFor(r).key;
    v.meas.delete(key);
    v.measVer++;
    delete r.probeOk;
    v.probeEpoch = (v.probeEpoch ?? 0) + 1;
    v.probeTries.clear();
    v.probeQuiet = null;
    v.probeLeft = 1;
    for (let d = 0; d < 12 && run.missing().length; d++) { seed = (seed * 16807) % 2147483647; broken = seed % 5 === 0; run.draw(); }
    if (run.missing().length) late++;
  }
  expect([run.stops > 60, late]).toEqual([true, 0]);
}, 60000);

test("draws that take 40 ms before the probe begins: cheap parts are measured many at a time, in no more draws than without a clock", async () => {
  const { v, run } = await unmeasured(200, () => wait(0.3));
  const frame = v.frame;
  v.frame = function (...a) { wait(40); return frame.apply(this, a); };
  let draws = 0;
  for (; draws < 400 && v.probeLeft !== 0; draws++) run.draw();
  expect([draws <= 20, run.missing()]).toEqual([true, []]);
}, 60000);

test("a part that takes a draw past its end, which Herdr stops after the probe, is given up after three draws, and the others are measured", async () => {
  let dear = null;
  const { v, run } = await unmeasured(60, (k, r) => { if (dear == null && r.built.length === 3) dear = k; if (k === dear) wait(60); });
  const probe = v.probe;
  v.probe = function (...a) { const at = clock; const out = probe.apply(this, a); if (clock - at > 50) stop(); return out; };
  run.all(300);
  expect([run.stops >= 3 && run.stops <= 4, run.missing()]).toEqual([true, [dear]]);
}, 60000);

test("a draw that was late already and is then stopped by something else costs its one part no try", async () => {
  const { v, run } = await unmeasured(20, () => wait(4));
  const frame = v.frame;
  v.frame = function (...a) { wait(42); return frame.apply(this, a); };
  const probe = v.probe;
  v.probe = function (...a) { const out = probe.apply(this, a); if (run.stops < 3) stop(); return out; };
  run.all(200);
  expect([run.stops, run.missing()]).toEqual([3, []]);
}, 60000);

test("parts no draw can measure, far apart: each is given up, and the probe never rests for them", async () => {
  for (const [turns, every] of [[40, 13], [400, 50]]) {
    const bad = (k) => Number(k.split(":").at(-1)) % every === 0;
    const { v, run } = await unmeasured(turns, (k) => { if (bad(k)) stop(); });
    let rests = 0;
    for (let k = 0; k < 1000 && v.probeLeft !== 0; k++) { run.draw(); if (v.probeCuts?.until) rests++; }
    expect([rests, run.missing().every(bad), run.missing().length]).toEqual([0, true, Math.floor(turns / every)]);
  }
}, 60000);
