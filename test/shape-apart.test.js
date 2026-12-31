// bun test: the rows of a very long session get their shape while the Chat stands far back, on a
// computer where a draw alone takes longer than it should. Each draw then shaped two or three turns,
// and 3,000 of them kept Herdr busy for minutes. Every ms is counted, not measured. Made-up turns only.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { H, Threads, fakeH, fixture, keyEv, pane, setup, simList, sliced } from "./render-harness.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { apartFirst, shapeApart } from "../mods/agent-threads/shapeapart.js";

setup();
const realNow = performance.now;
afterEach(() => { performance.now = realNow; setSystemTime(); H.listWindow = null; });

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const N = 900;
const turn = (k) => {
  const at = T0 - (N - k + 1) * 60000;
  return [
    { k: "p", o: "human", t: `Prompt ${k}: check the cart total again`, ts: new Date(at).toISOString() },
    { k: "t", t: `Reply ${k}. ${"The totals agree with the cart. ".repeat(3 + (k % 9))}`, ts: new Date(at + 1).toISOString() },
    { k: "d", ms: 1, ts: new Date(at + 2).toISOString() },
  ];
};

// A Chat on turn 41 of 900, all held and none shaped but the ones in view, drawn by a counted clock:
// `drawMs` a draw and 1 ms for a turn's shape. until() runs draws and timers in their order.
async function farBack(drawMs) {
  const { v, cx } = await pane(fixture("--only", "1"));
  sliced(v);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  const s = newSession("00000000-0000-4000-8000-00000000000c", v.current().file);
  for (let k = 1; k <= N; k++) for (const e of turn(k)) apply(s, e);
  let T = 0;
  const spend = (ms) => { T += ms; setSystemTime(new Date(T0 + T)); };
  performance.now = () => T;
  spend(0);
  let inDraw = false;
  let longest = 0;
  for (const [name, ms] of [["reshape", 1], ["turnRows", 0.02], ["height", 0.02]]) {
    v[name] = function (...a) { spend(ms); return Threads.prototype[name].apply(this, a); };
  }
  // What a draw takes apart from the shapes: spent within it, where the mod's own clock sees it.
  v.syncOutEditors = function (...a) { spend(drawMs); return Threads.prototype.syncOutEditors.apply(this, a); };
  const q = [];
  let dirty = true;
  let draws = 0;
  cx.timers = [];
  cx.timer.after = (ms, fn) => { q.push({ at: T + ms, fn }); };
  cx.notifyHook = () => { dirty = true; };
  v.shapeNext = v.buildNext = v.probeNext = false;
  let due = [];
  v.probeDue = function () { const d = Threads.prototype.probeDue.call(this); due.push(...d); return d; };
  const draw = () => {
    dirty = false;
    due = [];
    draws++;
    inDraw = true;
    v.render(cx);
    inDraw = false;
    for (const [p, sig] of due) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
  };
  s.loaded = true;
  v.sessions = [s];
  const until = (done, max) => {
    const end = T + max;
    while (!done()) {
      if (T >= end) return false;
      if (dirty) { draw(); continue; }
      const next = q.filter((x) => x.at <= T).sort((a, b) => a.at - b.at)[0];
      if (next) { q.splice(q.indexOf(next), 1); const t = T; next.fn(cx); longest = Math.max(longest, T - t); }
      else spend(Math.min(end, ...q.map((x) => x.at)) - T);
    }
    return true;
  };
  expect(until(() => !v.openActive() && !v.rowJob && v.rows().length > N, 60000)).toBe(true);
  // The opening is over, as after every session read from its file: what it leaves stays on the pane.
  v.opening ??= { list: v.sessions, at: Date.now(), painted: true, done: true, pct: null, peek: false, v: null, stats: null, newest: null, mtime: null };
  expect(v.openActive()).toBe(false);
  v.readerMoved();
  Object.assign(v, { sel: "0:41", follow: false, toBottom: false, scrollTo: { key: "0:41", how: "center" } });
  cx.notify();
  expect(until(() => !v.scrollTo && !v.anchor, 10000)).toBe(true);
  // Where turn 41 is on screen.
  const y = () => { const i = v.rows().findIndex((r) => r.key === "0:41"); let a = 0; for (let k = 0; k < i; k++) a += v.slotsMemo[k]; return a - sim.off; };
  // The timers due now, with no draw between them.
  const timers = () => { for (let k = 0; k < 6; k++) { spend(5); for (const x of q.filter((x) => x.at <= T)) { q.splice(q.indexOf(x), 1); x.fn(cx); } } };
  return { v, cx, s, sim, until, y, timers, now: () => T, draws: () => draws, longest: () => longest, reset: () => { draws = 0; longest = 0; }, inDraw: () => inDraw };
}

const left = (v) => v.staleRows?.length ?? 0;

test("the rows out of view get their shape between the draws when a draw takes too long", async () => {
  const p = await farBack(38);
  const { v } = p;
  const n = left(v);
  expect(n).toBeGreaterThan(500);
  const t = p.now();
  p.reset();
  expect(p.until(() => !left(v), 60000)).toBe(true);
  // 2 ms a turn and a draw for 70 of them. It was a draw for two or three turns, and 34 ms a turn.
  expect(p.now() - t).toBeLessThan(n * 3);
  expect(p.draws()).toBeLessThan(n / 40);
  // And no turn of it holds a key or the wheel up for long.
  expect(p.longest()).toBeLessThan(20);
  expect(v.rows().filter((r) => r.shape?.blank)).toEqual([]);
}, 60000);

test("the turn in view stays where it is meanwhile", async () => {
  const p = await farBack(38);
  const { v } = p;
  p.until(() => false, 300);
  const y = p.y();
  const seen = new Set();
  const render = v.render;
  v.render = function (...a) { const r = render.apply(this, a); seen.add(Math.round(p.y() - y)); return r; };
  expect(p.until(() => !left(v), 60000)).toBe(true);
  p.until(() => false, 500);
  expect([...seen].filter((d) => Math.abs(d) > 1)).toEqual([]);
}, 60000);

test("a key in between moves the selection in the next draw", async () => {
  const p = await farBack(38);
  const { v, cx } = p;
  p.until(() => false, 100);
  expect(left(v)).toBeGreaterThan(100);
  v.key(keyEv("down"), cx);
  cx.notify();
  const t = p.now();
  p.reset();
  expect(p.until(() => p.draws() > 0, 1000)).toBe(true);
  expect([v.sel, p.now() - t < 80]).toEqual(["0:42", true]);
}, 60000);

test("a quick draw shapes the rows itself, as before", async () => {
  const p = await farBack(4);
  const { v } = p;
  const at = [];
  const shape = v.reshape;
  v.reshape = function (...a) { at.push(p.inDraw()); return shape.apply(this, a); };
  expect(p.until(() => !left(v), 60000)).toBe(true);
  expect(at.filter((x) => !x)).toEqual([]);
}, 60000);

test("rows that come into view without their shape meanwhile get it at once", async () => {
  const p = await farBack(38);
  const { v, cx, sim } = p;
  p.until(() => false, 100);
  expect(left(v)).toBeGreaterThan(100);
  // As the wheel does it: the list at another place, and a draw.
  v.readerMoved();
  sim.off = v.slotsMemo.slice(0, 700).reduce((a, b) => a + b, 0);
  cx.notify();
  const seen = () => v.rows().slice(...v.viewRange).filter((r) => r.turn);
  const t = p.now();
  p.reset();
  expect(p.until(() => p.draws() > 0 && !v.scrollAsk && seen()[0]?.turn.n > 600 && !seen().some((r) => r.shape?.blank), 2000)).toBe(true);
  // Two draws: one that finds them, one that shows them. Not the 400 ms the others may wait.
  expect([p.now() - t < 120, p.draws()]).toEqual([true, 2]);
  expect(left(v)).toBeGreaterThan(100);
}, 60000);

test("what is in view is measured before the rest gets its shape", async () => {
  const p = await farBack(38);
  const { v } = p;
  const waits = () => v.partsWaiting(v.rows(), ...v.viewRange);
  expect(p.until(() => v.apart === true, 5000)).toBe(true);
  expect([waits(), left(v) > 100]).toEqual([false, true]);
  // The probe waits with the others only as long as nothing in view is still to be measured.
  expect(apartFirst(v)).toBe(true);
  v.partsWaiting = () => true;
  expect(apartFirst(v)).toBe(false);
}, 60000);

test("one share: the next timer goes on, or a draw at once when a row in view had no shape", async () => {
  const p = await farBack(38);
  const { v } = p;
  expect(p.until(() => v.apart === true, 5000)).toBe(true);
  const share = () => { const said = []; v.apartAt = null; expect(shapeApart(v, { notify: () => said.push("draw") }, () => said.push("timer"))).toBe(true); return said; };
  expect(share()).toEqual(["timer"]);
  const i = v.rowsMemo.findIndex((r) => r.shape?.blank);
  expect(i).toBeGreaterThan(0);
  v.viewRange = [i, i + 2];
  expect(share()).toEqual(["draw"]);
}, 60000);

test("agent messages hidden while the rows get their shape are all folded", async () => {
  const p = await farBack(38);
  const { v, cx, s } = p;
  for (let k = 4; k <= N; k += 4) Object.assign(s.turns[k - 1], { agent: { name: "helper" } });
  v.changePrefs({ agentTurns: true }, cx);
  s.version++;
  cx.notify();
  expect(p.until(() => v.apart === true && left(v) > 500, 20000)).toBe(true);
  p.until(() => false, 60);
  // Hidden between two draws: the timers that are due come before the next draw.
  v.setAgents(false, cx);
  p.timers();
  cx.notify();
  expect(p.until(() => !left(v) && !v.rowJob, 60000)).toBe(true);
  p.until(() => false, 500);
  const whole = v.allRows().filter((r) => r.kind === "turn" && r.turn.agent && !r.fold);
  expect([v.allRows().filter((r) => r.kind === "afold").length, whole.map((r) => r.key)]).toEqual([N / 4, []]);
}, 60000);

test("a reader who follows gets them the same way, with the end on screen in every draw", async () => {
  const p = await farBack(38);
  const { v, cx, sim } = p;
  expect(p.until(() => v.apart === true, 5000)).toBe(true);
  v.key(keyEv("end"), cx);
  cx.notify();
  p.until(() => false, 300);
  const n = left(v);
  expect([v.follow, n > 500]).toEqual([true, true]);
  const off = [];
  const { render } = v;
  v.render = function (...a) { const r = render.apply(this, a); off.push(Math.round(v.slotsMemo.reduce((x, y) => x + y, 0) - v.listH - sim.off)); return r; };
  p.reset();
  expect(p.until(() => !left(v), 60000)).toBe(true);
  expect(p.draws()).toBeLessThan(n / 40);
  expect(off.filter((d) => Math.abs(d) > 1)).toEqual([]);
}, 60000);

test("a share that Herdr stops leaves the draws after it their own time", async () => {
  const p = await farBack(38);
  const { v, cx } = p;
  expect(p.until(() => v.apart === true, 5000)).toBe(true);
  const own = [];
  const { reshape } = v;
  let stops = 1;
  v.reshape = function (...a) {
    if (p.inDraw()) own.push(v.shapeMax());
    else if (stops-- > 0) throw new Error("stopped");
    return reshape.apply(this, a);
  };
  // Not caught in the share, as a stop is not.
  expect(() => p.until(() => false, 1000)).toThrow("stopped");
  // The draw after it, with rows to shape itself.
  v.reshapeDue = true;
  cx.notify();
  p.reset();
  expect(p.until(() => p.draws() > 0, 1000)).toBe(true);
  expect([own.length > 0, Math.max(...own)]).toEqual([true, 2]);
  // And the shapes go on.
  expect(p.until(() => !left(v), 60000)).toBe(true);
}, 60000);
