// bun test: a session opens while its agent keeps writing, on a slow computer. Every ms here is
// counted, not measured: the clock moves only by what the pane's work is given to cost, so a run
// is the same on any machine. Made-up turns only, on Herdr's list as simList stands in for it.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { H, Threads, fakeH, fixture, pane, setup, simList, sliced } from "./render-harness.js";

setup();
const realNow = performance.now;
afterEach(() => { performance.now = realNow; setSystemTime(); H.listWindow = null; });

// What a draw apart from its rows, a turn's rows built and a turn shaped cost, in ms.
const SLOW = { draw: 28, built: 0.4, shaped: 12 };
const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
// One turn as the reader gives it: its prompt, its reply, its end.
const turn = (k, at) => [
  { k: "p", o: "human", t: `Prompt ${k}: check the cart total again`, ts: new Date(at).toISOString() },
  { k: "t", t: `Reply ${k}. ${"The totals agree with the cart. ".repeat(3 + (k % 9))}`, ts: new Date(at + 1).toISOString() },
  { k: "d", ms: 1, ts: new Date(at + 2).toISOString() },
];

// Opens a session of n turns at 0 ms. cost: what a draw apart from its rows, a turn's rows built
// and a turn shaped take, in ms. every: something is written each that many ms: a new turn, its
// parts `apart` ms from each other, or with grow the next step of one running turn. at: turns
// written at these ms only. flip: the terminal goes from working to idle or back each that many
// ms. place: the pane opens at this turn, kept from the Chat it stands in for (dock.js). whole: go
// on until every row has its text, too: a long session's list shows before (textwait.js). Gives
// the ms until the list shows, and with whole until then (null past max), the turns written that
// it does not show yet, as it first shows (late) and at the end (behind), and the most time the rows took in one draw.
async function open({ n = 300, cost = SLOW, every = 0, apart = 0, grow = false, at = [], flip = 0, place = null, whole = false, max = 60000 } = {}) {
  const { v, cx } = await pane(fixture("--only", "1"));
  sliced(v);
  v.debug = false;
  v.listH = 600;
  simList(v);
  const s = newSession("00000000-0000-4000-8000-00000000000b", v.current().file);
  for (let k = 1; k <= n; k++) for (const e of turn(k, T0 - (n - k + 1) * 60000)) apply(s, e);
  if (grow) apply(s, turn(n + 1, T0)[0]);
  let T = 0;
  const spend = (ms) => { T += ms; setSystemTime(new Date(T0 + T)); };
  performance.now = () => T;
  spend(0);
  for (const [name, ms] of [["reshape", cost.shaped], ["turnRows", cost.built]]) {
    v[name] = function (...a) { spend(ms); return Threads.prototype[name].apply(this, a); };
  }
  // Timers run by due time, and a notify asks for a draw, as in Herdr.
  let q = [];
  let dirty = true;
  cx.timers = [];
  cx.timer.after = (ms, fn) => { q.push({ at: T + ms, fn }); };
  cx.notifyHook = () => { dirty = true; };
  v.shapeNext = v.buildNext = v.probeNext = false;
  // The parts the probe draws report their heights after the draw.
  let due = [];
  v.probeDue = function () { const d = Threads.prototype.probeDue.call(this); due.push(...d); return d; };
  let most = 0;
  const draw = () => {
    dirty = false;
    due = [];
    spend(cost.draw);
    const t = T;
    v.render(cx);
    most = Math.max(most, T - t);
    for (const [p, sig] of due) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
  };
  // Armed by a draw before the session is read, which it then is.
  s.loaded = false;
  v.sessions = [s];
  draw();
  expect(v.openActive()).toBe(true);
  s.loaded = true;
  s.version++;
  dirty = true;
  let k = n;
  const write = () => {
    k++;
    const at = new Date(T0 + T).toISOString();
    const events = grow ? [{ k: "t", t: `Step ${k}. ${"Reading the next cart module. ".repeat(12)}`, ts: at }, { k: "u", n: "Bash", id: `c${k}`, in: "bun test", ts: at }] : turn(k, T0 + T);
    events.forEach((e, i) => { q.push({ at: T + i * apart, fn: () => { apply(s, e); cx.notify(); } }); });
    q.push({ at: T + every, fn: write });
  };
  if (every) q.push({ at: every, fn: write });
  for (const ms of at) q.push({ at: ms, fn: () => { for (const e of turn(++k, T0 + T)) apply(s, e); cx.notify(); } });
  let status = "working";
  if (flip) v.status = () => status;
  const turnOver = () => { status = status === "working" ? "idle" : "working"; cx.notify(); q.push({ at: T + flip, fn: turnOver }); };
  if (flip) q.push({ at: flip, fn: turnOver });
  if (place) v.keepPlace = { sel: `0:${place}`, scrollTo: { key: `0:${place}`, how: "center" } };
  const behind = () => s.turns.at(-1).n - v.baseRows.findLast((r) => r.turn).turn.n;
  const going = () => v.openActive() || (whole && v.baseRows.some((r) => r.shape?.blank));
  let shown = null;
  let late = null;
  while (going() && T < max) {
    if (dirty) draw();
    if (!v.openActive() && shown == null) { shown = Math.round(T); late = behind(); }
    if (!going()) break;
    const now = q.filter((x) => x.at <= T).sort((a, b) => a.at - b.at);
    if (now.length) { q = q.filter((x) => x.at > T); for (const x of now) x.fn(cx); }
    else if (!dirty) spend(Math.min(...q.map((x) => x.at)) - T);
  }
  // The agent stops writing: draws until nothing asks for one, and the turns still not shown.
  const finish = () => {
    q = q.filter((x) => x.fn !== write && x.fn !== turnOver);
    for (let i = 0; i < 400 && (dirty || q.length); i++) {
      if (dirty) draw();
      const next = q;
      q = [];
      for (const x of next) x.fn(cx);
    }
    return behind();
  };
  return { ms: going() ? null : Math.round(T), shown, late, behind: behind(), blank: v.baseRows.some((r) => r.shape?.blank), most, finish, sel: v.sel, status: () => [v.rowBuild.other.split("|")[1], status] };
}
// The list took three times as long to show, or never did on a slower computer: each write
// started a build of the rows, and the older rows had what time was left to be shaped in.
for (const [what, how] of [["new turns", { every: 700 }], ["turns that run a while", { every: 700, apart: 230 }], ["one long running turn", { every: 200, grow: true }]]) {
  test(`a session opens about as soon while its agent writes ${what} as when nobody writes`, async () => {
    const quiet = await open({ whole: true });
    const live = await open({ ...how, whole: true });
    // A build of the rows more, at the most.
    expect(live.shown).toBeLessThan(quiet.shown + 1000);
    // Long before the last row has its text, which it gets all the same, with the agent's writes
    // drawn in between: up to about four times as long.
    expect(quiet.ms).toBeGreaterThan(quiet.shown + 5000);
    expect(live.ms).not.toBeNull();
    expect(live.ms).toBeLessThan(quiet.ms * 4);
    // What was written while it opened is in the list as it first shows, but for what came in the
    // last moments, and in the end no row is blank.
    expect(live.late).toBeLessThanOrEqual(1);
    expect(live.behind).toBeLessThanOrEqual(1);
    expect(live.blank).toBe(false);
    // No draw does more than the longest one of the quiet session: Herdr stops a longer one.
    expect(live.most).toBeLessThanOrEqual(quiet.most + 0.01);
    // The rest comes in after, as in any open session.
    expect(live.finish()).toBe(0);
  }, 30000);
}

// The list waits once for the rows of what was written since they were built (openLate).
test("what is written while a session opens is in the list as it first shows, but for the last moment's", async () => {
  const live = await open({ every: 250 });
  expect(live.late).toBeLessThanOrEqual(1);
}, 30000);

// Writes that come faster than the pane can take them in still do not hold the opening.
test("a session opens while its agent writes faster than the pane can draw the turns", async () => {
  const cost = { draw: 60, built: 1, shaped: 25 };
  const quiet = await open({ n: 60, cost });
  const live = await open({ n: 60, cost, every: 100 });
  expect(live.ms).not.toBeNull();
  expect(live.ms).toBeLessThan(quiet.ms * 4);
  expect(live.finish()).toBe(0);
}, 30000);

// The agent's last turn was left out until something else drew the pane: written as the list was
// about to show, it was held back by a draw that then ended the opening and asked for no other.
for (const [what, place] of [["at its end", null], ["at a place kept from another Chat", 20]]) {
  test(`the last turn written while a session opens ${what} always comes in`, async () => {
    const how = { n: 60, place };
    const { ms } = await open({ ...how, at: [500] });
    const lost = [];
    let before = 0;
    // Twice in each draw's time, over the last draws before the list shows.
    for (let t = ms - 280; t <= ms + 28; t += SLOW.draw / 2) {
      const live = await open({ ...how, at: [500, t] });
      expect(live.ms).not.toBeNull();
      if (place) expect(live.sel).toBe(`0:${place}`);
      if (live.behind > 0) before++;
      if (live.finish() !== 0) lost.push(t);
    }
    // Some of them were in fact held back as the list showed.
    expect(before).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  }, 60000);
}

// The terminal's status is in every row's key, so each change of it built them all again.
for (const [what, how] of [["", {}], [" with each turn", { every: 700 }]]) {
  test(`a session opens about as soon while its agent goes from working to idle and back${what}`, async () => {
    const quiet = await open({ whole: true });
    const live = await open({ ...how, flip: how.every ? 350 : 700 });
    expect(live.ms).not.toBeNull();
    expect(live.ms).toBeLessThan(quiet.shown + 1000);
    expect(live.most).toBeLessThanOrEqual(quiet.most + 0.01);
    expect(live.finish()).toBe(0);
    const [shown, is] = live.status();
    expect(shown).toBe(is);
  }, 60000);
}
