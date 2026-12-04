// bun test: what one open pane costs a minute while nothing happens, and while its session
// gains a turn a second (test/idle-bench.js counts it with no Herdr window), and that a pane
// whose 120 ms timer has stopped still does that timer's work when there is some.
// THREADS_IDLE_BENCH=1 prints the counts as a table.
import { test, expect } from "bun:test";
import { setup, pane, fixture, H, hostReads } from "./render-harness.js";
import { idleRun, table } from "./idle-bench.js";

setup();

const tickAll = (cx, ms) => { for (const x of cx.everies) if (x.ms === ms) x.fn(cx); };
const reads = () => hostReads.panes + hostReads.terminals + hostReads.settings;

test("an idle pane runs its clock and its 5 s timer only, and asks Herdr for its lists once a second", async () => {
  const r = await idleRun();
  if (process.env.THREADS_IDLE_BENCH) console.log(`\n${table([["idle", r]])}\n`);
  expect(r.fires).toEqual({ "every 1000 ms": 60, "every 5000 ms": 12 });
  expect(r.live).toEqual([1000, 5000]);
  expect(r.asked).toBe(0);
  expect(r.drawn).toBe(0);
  expect(r.execs).toBe(0);
  // The pane list, the terminal list and the settings once each a second, and the first two
  // once more at each run of the 5 s timer.
  expect(r.host).toBeLessThanOrEqual(60 * 3 + 12 * 2);
}, 60000);

test("a pane whose session gains a turn a second shows every turn, with the 120 ms timer running", async () => {
  const r = await idleRun({ append: true });
  if (process.env.THREADS_IDLE_BENCH) console.log(`\n${table([["a turn a second", r]])}\n`);
  expect(r.turns).toBe(60);
  expect(r.shown).toBe(8 + 60);
  expect(r.live).toEqual([120, 1000, 5000]);
  expect(r.fires["every 120 ms"]).toBeGreaterThan(450);
  expect(r.host).toBeLessThan(4000);
}, 120000);

test("on a Herdr whose timers give no handle, the 120 ms timer never stops", async () => {
  const r = await idleRun({ handles: false, seconds: 20 });
  expect(r.live).toEqual([120, 1000, 5000]);
  expect(r.fires["every 120 ms"]).toBeGreaterThan(160);
}, 60000);

test("a draw another pane's read asks of an idle pane is asked for within a second and a quarter", async () => {
  const r = await idleRun({ seconds: 30, at: [[10100, (v) => { v.shareDue = true; }]] });
  expect(r.askedAt.length).toBeGreaterThan(0);
  expect(r.askedAt[0]).toBeGreaterThan(10100);
  expect(r.askedAt[0]).toBeLessThanOrEqual(10100 + 1000 + 250);
  expect(r.v.shareDue).toBe(false);
  // Started for that draw, the timer stopped again.
  expect(r.live).toEqual([1000, 5000]);
}, 60000);

test("a write to an idle pane's session starts the 120 ms timer at once", async () => {
  let live = null;
  const r = await idleRun({ seconds: 20, at: [[10100, (v, cx) => { v.fileWritten(cx); live = cx.live(); }]] });
  expect(live).toEqual([120, 1000, 5000]);
  expect(r.live).toEqual([1000, 5000]);
}, 60000);

test("a draw Herdr stopped in an idle pane is asked for again", async () => {
  // The stop: the draw's mark left set, and the timer the draw asked for never run.
  const r = await idleRun({ seconds: 30, at: [[10100, (v) => { v.renderOpen = true; v.renderAt = performance.now(); }]] });
  expect(r.askedAt.length).toBeGreaterThan(0);
  expect(r.askedAt[0]).toBeLessThanOrEqual(10100 + 1000 + 250);
  expect(r.v.renderOpen).toBe(false);
  expect(r.v.renderCuts).toBe(1);
}, 60000);

test("the day pill of a scroll is taken down although nothing else happens", async () => {
  const r = await idleRun({ seconds: 20, at: [[10100, (v, cx) => { v.scrollSeenAt = Date.now(); cx.notify(); }]] });
  expect(r.v.scrollSeenAt).toBe(0);
  expect(r.askedAt.some((t) => t >= 10100 + 1500 && t <= 10100 + 1500 + 250)).toBe(true);
}, 60000);

test("one tick of the clock reads Herdr's pane list once, and code outside a tick or a draw reads it at each call", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  const p0 = hostReads.panes;
  tickAll(cx, 1000);
  expect(hostReads.panes - p0).toBe(1);
  // Outside: a pane list a test (or Herdr) replaced between two calls is the one read.
  expect(v.pane()?.pane).toBe("p1");
  H.state.panes = [{ pane: "p9", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, H.state.panes[1]];
  expect(v.pane()?.pane).toBe("p9");
  const before = reads();
  v.render(cx);
  const draw = reads() - before;
  expect(draw).toBeGreaterThan(0);
  expect(draw).toBeLessThanOrEqual(3);
});
