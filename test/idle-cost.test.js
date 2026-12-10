// bun test: what one open pane costs a minute while nothing happens, and while its session
// gains a turn a second (test/idle-bench.js counts it with no Herdr window), and that a pane
// whose 120 ms timer has stopped still does that timer's work when there is some.
// THREADS_IDLE_BENCH=1 prints the counts as a table.
import { test, expect } from "bun:test";
import { setup, pane, fixture, H, hostReads, keyEv, makeCx, Threads } from "./render-harness.js";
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

// A wheel over the list as Herdr sends it: the handler runs, and no draw is asked for.
const wheel = (v, cx) => v.listWheel({ delta: { y: 30 } }, cx);
// The list's own drawing pass for a scrolled frame, which no draw of the pane comes with.
const listPass = (cx, start, end) => H.lastList.draw({ start, end }, cx);
// Each second of the clock's phase: the 1 s clock is at most that far away.
const PHASES = [10050, 10250, 10450, 10650, 10850, 10990];

test("the day pill of a wheel scroll in an idle pane is taken down although nothing else happens", async () => {
  const r = await idleRun({ seconds: 20, turns: 40, at: [[10100, (v, cx) => { wheel(v, cx); expect(v.scrollSeenAt).toBeGreaterThan(0); }]] });
  expect(r.v.scrollSeenAt).toBe(0);
  expect(r.askedAt.some((t) => t >= 10100 + 1500 && t <= 10100 + 1500 + 130)).toBe(true);
  expect(r.live).toEqual([1000, 5000]);
}, 60000);

test("a wheel scroll in an idle pane starts the 120 ms timer, and what the list's pass asks is drawn within 130 ms", async () => {
  for (const off of PHASES) {
    let live = null;
    const r = await idleRun({ seconds: 20, turns: 40, at: [[off, (v, cx) => { wheel(v, cx); live = cx.live(); v.stickyDue = true; }]] });
    expect(live).toEqual([120, 1000, 5000]);
    expect(r.askedAt[0] - off).toBeLessThanOrEqual(130);
  }
}, 120000);

test("a scroll with no wheel (the list's bar) in an idle pane is drawn within 130 ms", async () => {
  for (const off of PHASES) {
    const r = await idleRun({ seconds: 20, turns: 40, at: [[off, (v, cx) => {
      v.stickyDue = false;
      listPass(cx, 3, 6);
      // The rows on screen changed: the rail's highlight is owed a draw.
      expect(v.stickyDue).toBe(true);
    }]] });
    expect(r.askedAt[0] - off).toBeLessThanOrEqual(130);
    expect(r.live).toEqual([1000, 5000]);
  }
}, 120000);

test("the list's pass in an idle pane that changes nothing starts no timer", async () => {
  let live = null;
  await idleRun({ seconds: 20, turns: 40, at: [[10100, (v, cx) => {
    listPass(cx, 3, 6);
    // That one's draw is done and its timer gone; the same rows laid out again owe nothing.
    v.stickyDue = false;
    v.fastStop();
    listPass(cx, 3, 6);
    expect(v.stickyDue).toBe(false);
    live = cx.live();
  }]] });
  expect(live).toEqual([1000, 5000]);
}, 60000);

test("a key or a click in an idle pane starts the 120 ms timer before the draw it asks for", async () => {
  const live = [];
  await idleRun({ seconds: 20, at: [
    [10100, (v, cx) => { v.key(keyEv("j"), cx); live.push(cx.live()); }],
    [15100, (v, cx) => { expect(cx.live()).toEqual([1000, 5000]); v.click("no-such-row", cx); live.push(cx.live()); }],
  ] });
  expect(live).toEqual([[120, 1000, 5000], [120, 1000, 5000]]);
}, 60000);

test("a draw Herdr stopped whose own 120 ms timer never runs is asked for again within a second and a quarter", async () => {
  for (const off of PHASES) {
    // The first draw after the idle time: it starts the timer, and the stop takes both.
    const dead = { timer: { every: () => ({ cancel() {}, is_done: () => false }) } };
    const r = await idleRun({ seconds: 20, at: [[off, (v) => { v.fastWake(dead); v.renderOpen = true; v.renderAt = performance.now(); }]] });
    expect(r.askedAt[0] - off).toBeLessThanOrEqual(1250);
    expect(r.v.renderOpen).toBe(false);
    // A timer that runs took the dead one's place, did its 3 s and stopped.
    expect(r.fires["every 120 ms"]).toBeGreaterThan(10);
    expect(r.live).toEqual([1000, 5000]);
  }
}, 120000);

test("a 120 ms timer Herdr refused to make is made at the next need", async () => {
  let threw = null;
  const r = await idleRun({ seconds: 30, at: [[10100, (v) => {
    const said = console.log;
    console.log = () => {};
    try { v.fastWake({ timer: { every: () => { throw new RangeError("too many tasks"); } } }); } catch (e) { threw = e; } finally { console.log = said; }
    expect(v.fast).toBe(null);
    v.shareDue = true;
  }]] });
  expect(threw).toBe(null);
  expect(r.askedAt[0]).toBeLessThanOrEqual(10100 + 1000 + 250);
  expect(r.v.shareDue).toBe(false);
}, 60000);

test("a Trajectory detail not yet read is work for the 120 ms timer past its settle time, and a read one is not", async () => {
  const r = await idleRun({ seconds: 5 });
  const v = r.v;
  const s = v.sessions[0];
  v.traj = true;
  v.dwant = { key: "call-1", si: 0, file: s.file, on: s.on ?? null, at: -1e9 };
  // No entry yet (the timer that would have read it was never made): still work.
  v.calls.delete("call-1");
  expect(v.fastBusy()).toBe(true);
  v.calls.set("call-1", { st: "wait", waitAt: 0 });
  expect(v.fastBusy()).toBe(true);
  // Read, and its texts not looked at by the timer yet (a long one's pages are still to make,
  // pagepane.js): still work, so a timer Herdr refused to make is asked for again for them.
  v.calls.set("call-1", { st: "ok", whole: null, out: "done", ver: s.version, view: {} });
  expect(v.fastBusy()).toBe(true);
  // Looked at, with no pages to read: the timer may stop.
  v.detailTick(makeCx());
  expect(v.fastBusy()).toBe(false);
  // Another session took the place: nothing to read for this want.
  v.calls.delete("call-1");
  v.dwant = { ...v.dwant, file: "/elsewhere.jsonl" };
  expect(v.fastBusy()).toBe(false);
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

test("a scope a stopped draw left open answers nothing from its memo once Herdr's 50 ms stop has passed", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  const realDate = Date.now;
  let t = realDate.call(Date);
  Date.now = () => t;
  let late = null;
  let early = null;
  try {
    const inner = v.renderIn.bind(v);
    // Still inside the draw's scope, as code is that runs after a stop (Herdr's stop runs no
    // finally, so the scope never closes).
    v.renderIn = (cx) => {
      const out = inner(cx);
      const was = H.state.panes;
      H.state.panes = [{ pane: "p9", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, was[1]];
      t += 30;
      early = v.pane()?.pane;
      t += 20;
      late = v.pane()?.pane;
      H.state.panes = was;
      return out;
    };
    v.render(cx);
  } finally {
    Date.now = realDate;
    delete v.renderIn;
  }
  // 30 ms into a draw the first answer stands; at 50 ms, when Herdr stops a draw, it does not.
  expect(early).toBe("p1");
  expect(late).toBe("p9");
});

test("a pane with no terminal, as herdr-app check draws it, starts no repeating timer", async () => {
  await pane(fixture("--only", "2"));
  const props = H.state.props;
  H.state.props = {};
  try {
    const v = new Threads();
    const cx = makeCx();
    v.init(null, cx);
    expect(v.res.kind).toBe("none");
    v.render(cx);
    v.render(cx);
    // Herdr's check lets the pane go right after its first draw and warns of every repeating
    // timer still running then ("a reload stranded script tasks that will never settle").
    expect(cx.everies).toEqual([]);
    expect(v.fast ?? null).toBe(null);
  } finally {
    H.state.props = props;
  }
});
