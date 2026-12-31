// bun test: a jump made just as the older turns of a very long session come in, on a slow computer
// where Herdr stops draws. The Chat stood at its end with the last turns only; with all of them its
// list is far longer, and the same px are other turns, with no text yet. Every ms is counted, not
// measured. Made-up turns only, on Herdr's list as simList stands in for it.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { H, Threads, fakeH, fixture, pane, setup, simList, sliced } from "./render-harness.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";

setup();
const realNow = performance.now;
afterEach(() => { performance.now = realNow; setSystemTime(); H.listWindow = null; });

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const N = 900;
const turn = (k) => {
  const at = T0 - (N - k + 1) * 60000;
  return [
    { k: "p", o: "human", t: `Prompt ${k}: check the cart total again`, ts: new Date(at).toISOString() },
    { k: "t", t: `Reply ${k}. ${"The totals agree with the cart. ".repeat(30 + (k % 9))}`, ts: new Date(at + 1).toISOString() },
    { k: "d", ms: 1, ts: new Date(at + 2).toISOString() },
  ];
};

// A Chat at the end of its last 50 turns, all with their text, drawn by a counted clock: 28 ms a
// draw, 0.4 ms to build a turn's rows and 12 ms for its text. older() brings the turns before them in.
async function atEnd() {
  const { v, cx } = await pane(fixture("--only", "1"));
  sliced(v);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  const s = newSession("00000000-0000-4000-8000-00000000000b", v.current().file);
  for (let k = 1; k <= N; k++) for (const e of turn(k)) apply(s, e);
  const all = s.turns;
  let T = 0;
  const spend = (ms) => { T += ms; setSystemTime(new Date(T0 + T)); };
  performance.now = () => T;
  spend(0);
  for (const [name, ms] of [["reshape", 12], ["turnRows", 0.4]]) {
    v[name] = function (...a) { spend(ms); return Threads.prototype[name].apply(this, a); };
  }
  let q = [];
  let dirty = true;
  cx.timers = [];
  cx.timer.after = (ms, fn) => { q.push({ at: T + ms, fn }); };
  cx.notifyHook = () => { dirty = true; };
  v.shapeNext = v.buildNext = v.probeNext = false;
  let due = [];
  v.probeDue = function () { const d = Threads.prototype.probeDue.call(this); due.push(...d); return d; };
  // Herdr stops a draw as it lays out its list, for each of `stops` left once the list holds every
  // turn. It lays out the list before it again then, which takes the scroll the stopped draw asked for.
  let laid = null;
  let stops = 0;
  const items = v.listItems;
  // Each list Herdr lays out: the turns on screen, and those of them with no text.
  const seen = [];
  v.listItems = function (...a) {
    laid = a;
    const on = a[1].slice(a[3].start, a[3].end).filter((r) => r.turn);
    seen.push({ keys: on.map((r) => r.key), blank: on.filter((r) => r.shape?.blank).map((r) => r.key) });
    return items.apply(this, a);
  };
  const window = H.listWindow;
  H.listWindow = (n) => { if (stops > 0 && n >= N) throw new Error("stopped"); return window(n); };
  const stopped = (before) => {
    stops--;
    v.renderOpen = true;
    const [t, rows, slots, , ...rest] = before;
    const pre = [0];
    for (const h of slots) pre.push(pre.at(-1) + h);
    const ask = sim.ask;
    sim.ask = null;
    const i = ask ? (ask.end ? rows.length - 1 : Math.min(ask.i, rows.length - 1)) : -1;
    if (i >= 0) sim.off = pre[i] < sim.off ? pre[i] : Math.max(sim.off, pre[i + 1] - v.listH);
    sim.off = Math.max(0, Math.min(sim.off, pre.at(-1) - v.listH));
    const past = pre.findIndex((y) => y > sim.off + v.listH);
    v.listItems(t, rows, slots, { start: pre.findIndex((y) => y > sim.off) - 1, end: past < 0 ? rows.length : Math.min(past + 1, rows.length) }, ...rest);
    q.push({ at: T + 120, fn: () => { dirty = true; } });
  };
  const draw = () => {
    dirty = false;
    due = [];
    spend(28);
    const before = laid;
    try { v.render(cx); } catch (e) { if (e.message !== "stopped") throw e; stopped(before); return; }
    for (const [p, sig] of due) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
  };
  s.turns = all.slice(-50);
  s.loaded = true;
  v.sessions = [s];
  // Draws and timers in their order until `done` says so. False when `max` ms went by first.
  const until = (done, max) => {
    const end = T + max;
    while (!done()) {
      if (T >= end) return false;
      if (dirty) { draw(); continue; }
      const now = q.filter((x) => x.at <= T).sort((a, b) => a.at - b.at);
      if (now.length) { q = q.filter((x) => x.at > T); for (const x of now) x.fn(cx); }
      else spend(Math.min(end, ...q.map((x) => x.at)) - T);
    }
    return true;
  };
  expect(until(() => !v.openActive() && !v.staleRows?.length, 60000)).toBe(true);
  until(() => false, 1000);
  const older = () => { s.turns = all; s.version++; cx.notify(); };
  return { v, until, older, seen, stop: (n) => { stops = n; }, left: () => stops };
}

// As the Inspector sends a turn picked in it (Home: the first one).
const pick = (v, key) => { v.readerMoved(); v.sel = key; v.follow = false; v.toBottom = false; v.scrollTo = { key, how: "center" }; };

for (const stops of [0, 1, 2]) {
  test(`a turn picked as the older ones come in: the Chat keeps its turns and their text until it goes there${stops ? `, also when Herdr stops ${stops} draw${stops > 1 ? "s" : ""} then` : ""}`, async () => {
    const p = await atEnd();
    const { v, seen } = p;
    const end = [`0:${N - 2}`, `0:${N - 1}`, `0:${N}`];
    expect(v.follow).toBe(true);
    expect(seen.at(-1)).toEqual({ keys: end, blank: [] });
    seen.length = 0;
    p.older();
    expect(p.until(() => v.rowJob, 5000)).toBe(true);
    pick(v, "0:1");
    // As after the last of several stops while they were read: no text is laid out for 5 s.
    v.cutWait = 5000;
    v.renderOpen = true;
    p.stop(stops);
    expect(p.until(() => seen.at(-1).keys.includes("0:1"), 20000)).toBe(true);
    expect(p.left()).toBe(0);
    // Its turns alone up to the landing, in every list, each with its text.
    const other = seen.slice(0, -1).filter((x) => x.blank.length || x.keys.join() !== end.join());
    expect(other).toEqual([]);
    // And there every turn has its text soon, with no new turn and nothing else asked for.
    p.until(() => false, 500);
    expect(seen.at(-1).keys[0]).toBe("0:1");
    expect(seen.at(-1).blank).toEqual([]);
    expect(v.staleRows.length).toBeGreaterThan(500);
  }, 60000);
}
