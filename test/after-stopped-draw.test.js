// bun test: what the pane does once Herdr has stopped one of its draws. It draws plainly for a
// moment, then in full again, and it asks for that draw itself, wherever the stop fell. Herdr
// stops a draw with no error and no catch, and asks for no draw after it. Here the stop is an
// error that leaves the pane's marks as a stop does, and the clock is moved by hand. On the render
// harness (test/render-harness.js).
import { afterEach, test, expect } from "bun:test";

import { H, fixture, pane, scripted, setup } from "./render-harness.js";

setup();

const real = performance.now;
let clock = 0;
const wait = (ms) => { clock += ms; };
const byHand = () => { clock = Math.max(clock, real.call(performance)); performance.now = () => clock; };
afterEach(() => { performance.now = real; });

async function ready() {
  performance.now = real;
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.debug = false;
  for (let k = 0; k < 50; k++) { v.render(cx); cx.flush(0); }
  byHand();
  return { v, cx };
}
// How long after a stopped draw the pane draws in full again, in ms, asked every 10 ms.
function plainFor(v, cx) {
  v.renderOpen = true;
  v.render(cx);
  const from = clock;
  while (v.light) { wait(10); v.render(cx); }
  return Math.round(clock - from);
}

test("a stopped draw is followed by a quarter of a second of plain draws, not by five", async () => {
  const { v, cx } = await ready();
  v.renderOpen = true;
  v.render(cx);
  const plain = v.light;
  wait(260);
  v.render(cx);
  expect([plain, v.light]).toEqual([true, false]);
}, 60000);

test("stops one after another: the plain draws last twice as long each time, up to five seconds; five seconds with no stop halve it again", async () => {
  const { v, cx } = await ready();
  const waits = [];
  for (let k = 0; k < 7; k++) waits.push(plainFor(v, cx));
  // Halved once in that time, however many draws there are: the next stop doubles it again.
  wait(5100);
  for (let k = 0; k < 18; k++) v.render(cx);
  const after = plainFor(v, cx);
  for (let k = 0; k < 200; k++) { wait(300); v.render(cx); }
  expect([waits, after, plainFor(v, cx)]).toEqual([[250, 500, 1000, 2000, 4000, 5000, 5000], 5000, 250]);
}, 60000);

test("the draw after a stopped one, stopped before it has begun, is asked for again", async () => {
  const { v, cx } = await ready();
  v.renderOpen = true;
  const probeStopped = v.probeStopped;
  v.probeStopped = () => { throw new Error("stopped by Herdr"); };
  expect(() => v.render(cx)).toThrow("stopped by Herdr");
  v.probeStopped = probeStopped;
  let notes = 0;
  cx.notifyHook = () => { notes++; };
  v.stickyDue = false; v.scrollSeenAt = 0;
  wait(1000);
  v.fastTick(cx);
  expect([notes, v.fastBusy()]).toEqual([1, true]);
}, 60000);

// The render had returned, and Herdr stopped the pane as it drew the list's rows. Nothing asked
// for a draw then, and the list stayed blank until something else in the pane changed.
for (const where of ["in a row", "between two rows"]) {
  test(`a list stopped ${where}: the pane asks for a draw`, async () => {
    const { v, cx } = await ready();
    v.render(cx);
    const gen = v.listGen ?? 0;
    v.bottomShown = true;
    v.toBottom = false;
    v.listOpen = true;
    if (where === "in a row") v.drawingRow = { key: v.rows()[0].key, lite: false };
    let notes = 0;
    cx.notifyHook = () => { notes++; };
    v.stickyDue = false; v.scrollSeenAt = 0;
    wait(1000);
    const busy = v.fastBusy();
    v.fastTick(cx);
    v.render(cx);
    v.stickyDue = false; v.scrollSeenAt = 0;
    const asked = notes;
    const cut = where === "in a row" ? 1 : 0;
    // Only a list stopped in a row needs to be a new one, and be brought to its place again.
    expect([busy, asked, (v.listGen ?? 0) - gen, v.listOpen, v.drawingRow ?? null, v.cutRows?.size ?? 0]).toEqual([true, 1, cut, false, null, cut]);
  }, 60000);
}

// The list's callback stopped between two rows, with the timers its render asked for lost.
const listStop = (v, cx) => { v.listOpen = true; cx.timers = []; };
const idle = (v) => { v.stickyDue = false; v.scrollSeenAt = 0; };

test("a list stopped every time is asked for less and less often, and the reader's place stays", async () => {
  const { v, cx } = await ready();
  v.render(cx);
  const gen = v.listGen ?? 0;
  let notes = 0;
  cx.notifyHook = () => { notes++; };
  const at = [];
  let moved = false;
  // The harness draws the list within the render: this one is stopped each time.
  const listItems = v.listItems;
  v.listItems = () => { v.listOpen = true; return []; };
  listStop(v, cx);
  for (let ms = 0; ms < 60000; ms += 120) {
    idle(v);
    notes = 0;
    wait(120);
    v.fastTick(cx);
    if (!notes) continue;
    at.push(ms);
    v.scrollTo = null; v.toBottom = false;
    v.render(cx);
    moved ||= Boolean(v.scrollTo || v.toBottom);
  }
  const last = at.at(-1) - at.at(-2);
  // Drawn whole once, the next stop is asked for soon again.
  v.listItems = listItems;
  v.listRows = () => [];
  v.listItems({}, v.rows(), [], { start: 0, end: 2 }, false, false, cx);
  expect([at.length > 5 && at.length < 20, last >= 5000 && last < 5300, moved, v.listGen ?? 0, v.listWait]).toEqual([true, true, false, gen, 0]);
}, 60000);

test("a list stopped after its render: the marks for the next draw are cleared, as their timers may be lost, and the next draw asks again", async () => {
  const { v, cx } = await ready();
  for (const k of ["buildNext", "shapeNext", "findNext", "probeNext", "countNext", "holdNext", "tlNext", "lightNext"]) v[k] = true;
  v.opening = { list: v.sessions, at: Date.now(), painted: true, done: false, next: true };
  v.openReady = () => false;
  listStop(v, cx);
  // A render that draws no list ends the wait for one too.
  v.listItems = () => [];
  v.render(cx);
  expect([v.listOpen, v.probeNext, v.buildNext, v.findNext, v.lightNext, v.opening.next, cx.timers.some((x) => x.ms === 16)]).toEqual([false, false, false, false, false, true, true]);
}, 60000);

test("a list Herdr repaints with no render between: one stopped in a row has the pane draw, and measuring its first row does not end the wait for the rest", async () => {
  const { v, cx } = await ready();
  v.render(cx);
  const rows = v.rows();
  idle(v);
  v.listOpen = true;
  v.listWait = 1000;
  v.drawingRow = { key: rows[1].key, lite: false };
  v.listRows = () => [];
  v.listItems({}, rows, [], { start: 0, end: 1 }, false, false, cx);
  const measured = [v.stickyDue, v.listOpen, v.listWait];
  // The rest drawn whole: what the stopped draw asked for may be lost, so the pane draws and asks anew.
  v.stickyDue = false;
  v.probeNext = true;
  v.listItems({}, rows, [], { start: 0, end: rows.length }, false, false, cx);
  expect([...measured, v.listOpen, v.listWait, v.probeNext, v.stickyDue]).toEqual([true, true, 1000, false, 0, false, true]);
}, 60000);

test("a jump asked for after a row was stopped is not put back to where the list was", async () => {
  const { v } = await ready();
  for (const end of [true, false]) {
    v.bottomShown = end;
    v.topKey = "t:0:1";
    v.toBottom = false;
    v.scrollTo = { key: "t:0:2", how: "top" };
    v.rowCut({ key: "t:0:1", lite: false });
    expect([v.scrollTo.key, v.toBottom]).toEqual(["t:0:2", false]);
  }
}, 60000);

test("a stop every half a second, at sixty draws a second: the plain draws are not cut short, and the stops stay rare", async () => {
  const { v, cx } = await ready();
  let full = 0;
  let stops = 0;
  for (let ms = 0; ms < 60000; ms += 16) {
    wait(16);
    v.render(cx);
    if (!v.light && ++full % 25 === 0) { v.renderOpen = true; stops++; }
  }
  expect(stops < 20).toBe(true);
}, 60000);

test("the mark for a list being drawn stands while its rows are drawn, and not after; an error is not taken for a stop", async () => {
  const { v } = await ready();
  const args = [{}, [], [], { start: 0, end: 0 }];
  let within = null;
  v.listRows = function () { within = this.listOpen; return []; };
  v.listItems(...args);
  const after = v.listOpen;
  v.listRows = () => { throw new Error("broken"); };
  expect(() => v.listItems(...args)).toThrow("broken");
  expect([within, after, v.listOpen]).toEqual([true, false, false]);
}, 60000);

test("plain draws ask for the full one to come, not for more plain ones", async () => {
  const { v, cx } = await scripted(Array.from({ length: 40 }, (_, i) => [
    { k: "p", o: "human", t: `Turn ${i}: check the cart total.`, ts: new Date(Date.UTC(2026, 10, 1, 8, i)).toISOString() },
    { k: "t", t: `Done for order ${i}.` }, { k: "d", ms: 1000, ts: new Date(Date.UTC(2026, 10, 1, 8, i, 5)).toISOString() }]).flat());
  v.debug = false;
  v.width = 560; v.rootH = 1100; v.listH = 1000;
  H.listWindow = (k) => ({ start: Math.max(0, k - 14), end: k });
  v.render(cx);
  byHand();
  v.probeLeft = 1;
  v.probeNext = false;
  // Rows left with their old shape as well.
  v.staleRows = [v.baseRows.findIndex((x) => x.kind === "turn" && !x.live)];
  v.renderOpen = true;
  // The opening's cover too: a list not shown yet.
  v.opening = { list: v.sessions, at: Date.now(), painted: true, done: false, next: false };
  v.openReady = () => false;
  cx.timers = [];
  v.render(cx);
  const soon = cx.timers.filter((x) => x.ms <= 16).length;
  // One for the full draw, and the reshaping's own.
  const due = cx.timers.filter((x) => x.ms > 200 && x.ms <= 251).length;
  expect([v.light, soon, due]).toEqual([true, 0, 2]);
}, 60000);
