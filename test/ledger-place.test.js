// bun test: the Trajectory's place in its list while the list grows or is built again: at the
// newest turn when nothing was moved, and, in the cases tested here, on the row the reader was at.
// After a trim the list is built again from the newest turn on, as it always was, and the row is
// asked for once when that build ends, unless the reader moved since the trim.
// A reader who moved during the first build keeps the row at the view's top while older turns
// come in over it. Made-up sessions only.
import { test, expect } from "bun:test";
import * as budget from "../mods/agent-threads/budget.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import * as ledger from "../mods/agent-threads/ledger.js";
import { frame, H, scripted, setup } from "./render-harness.js";

setup();

const { LEDGER_ROW } = ledger;

const VIEW = 20 * LEDGER_ROW;
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}` },
  { k: "d", ts: ts(i), ms: 1000 },
];
const add = (s, from, to) => { for (let i = from; i < to; i++) for (const e of turnOf(i)) apply(s, e); };

// A stand-in for what Herdr's list does with its place, here and not in render-harness.js. Taken
// from Herdr's public source at v0.1.17, vendor/gpui-kit/crates/base/src/virtual_list.rs (the
// file is the same at v0.1.16 and v0.1.18): in each layout (prepaint), first the last
// scroll_to_item asked for is applied, by its index in the list of that layout ("center": the
// row's middle at the view's middle; else the least move that shows it), and an index past the
// list's end is dropped; then the offset is held between 0 and the content's height less the
// view's. The content's height is that layout's count times the row height (one number for all
// rows). Between layouts the offset is kept in px from the list's top, whatever rows it holds.
// The row callback is asked first for row 0 alone (measure_item), then for the rows in view: from
// the first whose bottom is past the top edge, to two past the first whose bottom is past the
// bottom edge, or to the end (visible_range).
// The callback belongs to the render that made the list: Herdr calls it in the layout after that
// render, again in each layout with no render between, and, when it stops a render, in a layout
// of the list kept from the render before (crates/shell/src/view.rs rebuild and draw, v0.1.18).
// With no rows it calls neither the measure nor the rows; the ask is dropped and the offset goes
// to 0 (virtual_list.rs measure_item and prepaint, v0.1.18).
// Not taken: pixel snapping, the gap, the zoom, the horizontal axis, scroll_to_bottom, and the
// wheel's own path (a wheel here moves the offset, held at the next layout, and calls the list
// box's wheel handler if the pane has one).
function herdrList(v, cx) {
  const list = { off: 0, ask: null, rows: [] };
  v.tscroll = { scroll_to_bottom() {}, scroll_to_item(j, how) { list.ask = { j, how }; } };
  let calls = [];
  // The list of the last render that ended, and of the one under way.
  let kept = null;
  let made = null;
  H.listWindow = (n) => { made = { n, draw: H.lastList.draw, rows: v.ledgerShown.shown }; return null; };
  list.paint = () => {
    const { n, draw, rows } = kept;
    // The rows as drawn, which the list's keys name.
    list.rows = rows;
    if (!n) { list.ask = null; list.off = 0; return; }
    draw({ start: 0, end: 1 });
    const at = list.ask;
    list.ask = null;
    if (at && at.j < n) {
      const top = at.j * LEDGER_ROW;
      if (at.how === "center") list.off = top + LEDGER_ROW / 2 - VIEW / 2;
      else if (top < list.off) list.off = top;
      else if (top + LEDGER_ROW > list.off + VIEW) list.off = top + LEDGER_ROW - VIEW;
    }
    list.off = Math.max(0, Math.min(list.off, n * LEDGER_ROW - VIEW));
    const before = (edge) => Math.min(n, Math.floor(edge / LEDGER_ROW));
    const past = before(list.off + VIEW);
    draw({ start: before(list.off), end: past === n ? n : Math.min(n, past + 2) });
  };
  list.layout = () => {
    made = null;
    calls = frame(v, cx);
    if (made) { kept = made; list.paint(); }
  };
  list.wheel = (px) => {
    list.off = Math.max(0, list.off + px);
    const i = calls.findIndex((c) => c[0] === "id" && c[1] === "th-traj-listbox");
    const on = calls.slice(i + 1, i + 16).find((c) => c[0] === "on_scroll_wheel");
    on?.at(-1)({ delta: { x: 0, y: -px } }, cx);
  };
  list.click = (key) => {
    const i = calls.findIndex((c) => c[0] === "id" && c[1] === "th-traj-listbox");
    calls.slice(i + 1).find((c) => c[0] === "on_item_click").at(-1)(key, cx);
  };
  // Draws until the build is done and no scroll is waiting, with the timers each draw asks for.
  list.settle = () => {
    for (let k = 0; k < 600; k++) {
      list.layout();
      cx.flush(20, 1);
      if (!v.ledgerJob && !list.ask && v.ledgerMemo) { list.layout(); return; }
    }
    throw new Error("the list never settled");
  };
  // The row at the view's top, as its turn and its place in it: a trim gives turns new numbers.
  const place = (r) => ({ turn: r?.turn, at: list.rows.filter((x) => x?.turn === r?.turn).indexOf(r) });
  list.top = () => place(list.rows[Math.floor(list.off / LEDGER_ROW)]);
  list.top0 = () => list.rows[Math.floor(list.off / LEDGER_ROW)];
  list.shows = (f) => list.rows.some((r, j) => r && f(r) && j * LEDGER_ROW >= list.off && (j + 1) * LEDGER_ROW <= list.off + VIEW);
  return list;
}
// A Trajectory in the pane, one turn built a draw, before its first draw. turns: how many the
// session has then; loaded: whether it is read whole.
async function ledgerPane(turns, loaded = true) {
  const { v, cx, s } = await scripted([]);
  add(s, 0, turns);
  s.loaded = loaded;
  cx.timers = [];
  v.width = 700;
  v.paneW = 700;
  v.sel = null;
  v.enterTraj();
  v.tsel = null;
  v.tscrollTo = null;
  v.tlistH = VIEW;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  return { v, cx, s, list: herdrList(v, cx) };
}
const newest = (s) => (r) => r.kind === "trh" && r.turn === s.turns[s.turns.length - 1];
// The oldest turns go, as the window's guard lets them go.
function letGo(v, s, n) {
  budget.measure(s);
  const had = s.turns.length;
  for (let i = 0; had - s.turns.length < n && i < 200; i++) {
    const k = budget.trim(s, budget.sessionBytes(s, 1) - 1, 1);
    if (k) v.trimmedAll(s, k);
  }
  expect(had - s.turns.length).toBe(n);
}
// The same, in one trim, as the guard does it: the turns that went keep the numbers they had. In
// letGo each step gives those still there new ones. Every turn here has as many calls waiting.
function letGoAtOnce(v, s, n) {
  budget.measure(s);
  const had = s.turns.length;
  const of = (t) => { const [text, fixed] = budget.turnBytes(t); return text + fixed; };
  const total = budget.sessionBytes(s, 1);
  const calls = (total - s.turns.reduce((a, t) => a + of(t), 0)) / had;
  const gone = s.turns.slice(0, n);
  const k = budget.trim(s, total - gone.reduce((a, t) => a + of(t) + calls, 0) + 1, 1);
  if (k) v.trimmedAll(s, k);
  expect([k, had - s.turns.length, gone.map((t) => t.n)]).toEqual([n, n, gone.map((_t, i) => i + 1)]);
}
// The same row, told apart by object: a deep comparison of two turns could pass on equal words.
const same = (a, b) => Boolean(a.turn) && a.turn === b.turn && a.at === b.at;

// The reader at row 180 of 300, built and laid out.
async function placed(row = 180) {
  const p = await ledgerPane(60);
  p.list.settle();
  p.list.wheel(-p.list.off);
  p.list.wheel(row * LEDGER_ROW);
  p.list.settle();
  expect(p.list.off).toBe(row * LEDGER_ROW);
  return p;
}

// ---- (1) the first draw's scroll, on a list that then grows ----

test("opened on a session whose rows take several draws to build: once they are built, the newest turn is in view", async () => {
  const { s, list } = await ledgerPane(60);
  list.layout();
  expect(list.rows.length).toBeLessThan(20);
  list.settle();
  expect(list.rows.length).toBeGreaterThan(200);
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("opened while the session is read: once it is read, the newest turn is in view", async () => {
  const { s, list } = await ledgerPane(5, false);
  list.settle();
  for (let n = 15; n <= 65; n += 10) { add(s, n - 10, n); list.settle(); }
  s.loaded = true;
  s.version++;
  list.settle();
  expect(s.turns.length).toBe(65);
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("opened while the session is read, on rows that take several draws to build: once they are built, the newest turn is in view", async () => {
  const { v, s, list } = await ledgerPane(60, false);
  list.layout();
  expect(list.rows.length).toBeLessThan(20);
  list.settle();
  expect(v.unread()).toBe(true);
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("the last turns come in as the read ends: once they are built, the newest turn is in view", async () => {
  const { s, list } = await ledgerPane(5, false);
  list.settle();
  add(s, 5, 65);
  s.loaded = true;
  s.version++;
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

// Holds on main too (a pin).
test("the list is taken to the selected row at a build's end once", async () => {
  const { v, cx, list } = await ledgerPane(60);
  // Not settle: a list taken there again in every draw would never settle.
  for (let k = 0; k < 200 && (k < 3 || v.ledgerJob); k++) { list.layout(); cx.flush(20, 1); }
  expect(v.ledgerJob).toBeNull();
  list.layout();
  cx.flush(20, 1);
  list.layout();
  // The list's offset as Herdr keeps it, moved with no event the pane sees.
  list.off = 40 * LEDGER_ROW;
  list.layout();
  list.layout();
  expect(list.off).toBe(40 * LEDGER_ROW);
}, 20000);

// The state alone: the row a key or the timeline picks is asked for besides, and taken up as any ask.
for (const [name, move] of [
  ["a key", (v) => v.ledgerAction("lprev", null)],
  ["a press on the timeline", (v, list) => v.tlPick({ key: list.rows[0].key, turn: list.rows[0].key })],
]) {
  test(`${name} counts as the reader's move`, async () => {
    const { v, list } = await ledgerPane(60);
    list.settle();
    expect(v.tmoved).toBe(false);
    move(v, list);
    expect([v.tmoved, v.tback, v.tend]).toEqual([true, null, null]);
  }, 20000);
}

test("a layout asked only to measure a row writes no place", async () => {
  const { v } = await placed();
  const was = v.ttop;
  expect(typeof was).toBe("string");
  H.lastList.draw({ start: 0, end: 1 });
  expect(v.ttop).toBe(was);
}, 20000);

// Holds on main too (a pin): the reader's wheel is not undone when the read ends.
test("the reader wheeled while the session was read: the row at the top stays there when the read ends", async () => {
  const { s, list } = await ledgerPane(40, false);
  list.settle();
  list.wheel(-30 * LEDGER_ROW);
  list.layout();
  const top = list.top();
  add(s, 40, 60);
  list.settle();
  s.loaded = true;
  s.version++;
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// A reader who moved during the first build (issue 355). Until the build is done the list holds
// the newest turns its first slice built (here one turn of 40 calls, two views of rows), and the
// draw that ends the build puts every older turn in over them.
async function building() {
  const p = await ledgerPane(60);
  const i = 60;
  apply(p.s, { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` });
  for (let c = 0; c < 40; c++) apply(p.s, { k: "u", n: "Read", id: `toolu_m${c}`, ts: ts(i) });
  for (const e of [{ k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 }]) apply(p.s, e);
  p.list.layout();
  p.cx.flush(20, 1);
  p.list.layout();
  expect(p.v.ledgerJob).toBeTruthy();
  expect(p.list.rows.length).toBeGreaterThan(2 * (VIEW / LEDGER_ROW));
  expect(p.list.rows.length).toBeLessThan(60);
  return p;
}
test("the reader wheeled while the first build went on: the row at the top stays there when the older turns come in over it", async () => {
  const { v, list } = await building();
  list.wheel(-6 * LEDGER_ROW);
  list.layout();
  const top = list.top();
  expect(top.turn).toBeTruthy();
  expect(v.ledgerJob).toBeTruthy();
  list.settle();
  expect(v.ledgerJob).toBeNull();
  expect(list.rows.length).toBeGreaterThan(300);
  expect(same(list.top(), top)).toBe(true);
  // Once: the list is not taken there again in later draws.
  list.off += 3 * LEDGER_ROW;
  list.layout();
  list.layout();
  expect(same(list.top(), top)).toBe(false);
}, 20000);

test("a second wheel during the build is the reader's too: the list ends where it took them", async () => {
  const { cx, list } = await building();
  list.wheel(-6 * LEDGER_ROW);
  list.layout();
  cx.flush(20, 1);
  list.wheel(-3 * LEDGER_ROW);
  list.layout();
  const top = list.top();
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

test("a wheel in the very draw that ends the build is not undone by the row from before it", async () => {
  const { v, cx, list } = await building();
  list.wheel(-6 * LEDGER_ROW);
  list.layout();
  const before = list.top();
  // The build's last slice is the next draw: the reader moves first.
  v.buildMax = () => 1e9;
  cx.flush(20, 1);
  list.wheel(-2 * LEDGER_ROW);
  list.settle();
  expect(v.ledgerJob).toBeNull();
  expect(same(list.top(), before)).toBe(false);
}, 20000);

test("a reader who did not move during the first build is on the newest turn when it ends, as before", async () => {
  const { v, s, list } = await building();
  expect(v.tmoved).toBe(false);
  list.settle();
  expect(v.tanchor).toBeNull();
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

// ---- (2) the place across a trim, whose rows are built again ----

test("a trim of the session leaves the row the reader was at, at the view's top", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(150 * LEDGER_ROW);
  list.settle();
  const top = list.top();
  letGo(v, s, 10);
  expect(s.turns.includes(top.turn)).toBe(true);
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

test("a trim with the list at the newest turn leaves it in view", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  v.ledgerAction("llast", null);
  list.settle();
  expect(list.shows((r) => r.turn === s.turns[59])).toBe(true);
  letGo(v, s, 10);
  list.settle();
  expect(list.shows((r) => r.turn === s.turns[49])).toBe(true);
}, 20000);

// Holds on main too (a pin): the list's top is the tail's first turn.
test("a trim that lets go of the row the reader was at leaves the first turn that is left at the top", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.settle();
  letGo(v, s, 10);
  list.settle();
  expect(list.top().turn === s.turns[0]).toBe(true);
}, 20000);

// Holds on main too (a pin): rows put after the view move nothing.
test("a new turn at the list's end leaves the row the reader was at, at the view's top", async () => {
  const { s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(150 * LEDGER_ROW);
  list.settle();
  const top = list.top();
  add(s, 60, 62);
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// ---- the row lands at the view's top, from either side ----

// Holds on main too: what the stub does with an ask, as Herdr's source does it. "top" is the
// least move that shows the row, so a row below the view lands at its bottom, and one in view
// stays where it is.
test("the stand-in for Herdr's list: an ask for a row above the view lands it at the top, one below at the bottom, one in view moves nothing", async () => {
  const { v, list } = await ledgerPane(60);
  list.settle();
  const from = (px, j) => {
    list.off = px;
    v.tscroll.scroll_to_item(j, "top");
    list.layout();
    return list.off;
  };
  const at = 100 * LEDGER_ROW;
  expect(from(at, 40)).toBe(40 * LEDGER_ROW);
  expect(from(at, 180)).toBe(181 * LEDGER_ROW - VIEW);
  expect(from(at, 110)).toBe(at);
  // Past the list's end: dropped.
  expect(from(at, 100000)).toBe(at);
}, 20000);

// The reader's row after a trim, wherever it then is from the offset the list was left with:
// near the first turn left (in view there), in the middle, and near the end (far below).
// trims: turns let go in each trim, all before the next draw.
for (const [name, row, trims, go = letGo] of [
  ["a little under the turns that went", 62, [10]],
  ["in the middle, after a large trim", 210, [30]],
  ["near the list's end", 270, [10]],
  ["in the middle, after two trims with no draw between them", 180, [10, 10]],
  ["in the middle, after one trim of many turns at once, as the guard makes it", 180, [10], letGoAtOnce],
]) {
  test(`after a trim the reader's row lands at the view's top: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    list.wheel(-list.off);
    list.wheel(row * LEDGER_ROW);
    list.settle();
    const top = list.top();
    expect(list.off).toBe(row * LEDGER_ROW);
    for (const n of trims) go(v, s, n);
    expect(s.turns.includes(top.turn)).toBe(true);
    list.settle();
    expect(same(list.top(), top)).toBe(true);
  }, 20000);
}

test("a draw Herdr stops as it asks for the reader's row after a trim: the next draw asks again", async () => {
  const { v, s, list } = await placed();
  const top = list.top();
  letGo(v, s, 10);
  // The rebuild's draws, up to the one that will end it.
  for (let k = 0; k < 600 && (!v.ledgerJob || v.ledgerJob.next > 0); k++) list.layout();
  expect(v.ledgerJob?.next).toBe(0);
  const ask = v.tscroll.scroll_to_item;
  let stops = 0;
  const STOP = new Error("stopped by Herdr");
  v.tscroll.scroll_to_item = (...a) => { if (!stops++) throw STOP; ask(...a); };
  // Herdr's stop runs no catch: the render is left open (test/stop-calls.test.js).
  try { list.layout(); } catch (e) { if (e !== STOP) throw e; v.renderOpen = true; }
  expect([stops, v.ledgerJob]).toEqual([1, null]);
  // Herdr lays out the list kept from the draw before, whose callback is the old one.
  list.paint();
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// A wheel lays the pane out again with no render between, with the rows from before the trim.
for (const [name, trims] of [["one trim", [10]], ["two trims", [10, 10]]]) {
  test(`a layout of the kept list between a trim and the next draw leaves the reader's row as it was: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    list.wheel(-list.off);
    list.wheel(180 * LEDGER_ROW);
    list.settle();
    const top = list.top();
    for (const n of trims) { letGo(v, s, n); list.paint(); }
    list.settle();
    expect(s.turns.includes(top.turn)).toBe(true);
    expect(same(list.top(), top)).toBe(true);
  }, 20000);
}

test("a restart lets go of the row at the list's top, and a layout of the kept list gives it none", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  expect(typeof v.ttop).toBe("string");
  v.restartView(s);
  list.paint();
  expect([v.ttop, v.tend]).toEqual([null, null]);
}, 20000);

test("a pick lets go of the row at the list's top, and a layout of the kept list gives it none", async () => {
  const { v, cx, s, list } = await ledgerPane(60);
  list.settle();
  expect(typeof v.ttop).toBe("string");
  v.pick({ path: s.file }, cx);
  list.paint();
  expect([v.ttop, v.tend]).toEqual([null, null]);
}, 20000);

// The reader at the list's end, and 40 turns in one chunk with the trim: the newest turn is in view
// once the build has ended, and not the selected row, which is far from it.
for (const [name, moved] of [["who never moved", false], ["who wheeled there", true]]) {
  test(`a reader at the list's end, ${name}, is at the newest turn when the build after a trim ends`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    if (moved) { list.wheel(-40 * LEDGER_ROW); list.layout(); list.wheel(400 * LEDGER_ROW); list.layout(); }
    expect(list.shows((r) => r === list.rows.at(-1))).toBe(true);
    v.tsel = "0:59";
    add(s, 60, 100);
    letGo(v, s, 20);
    expect(v.tsel).toBe("0:39");
    list.layout();
    list.layout();
    expect(Boolean(v.ledgerJob)).toBe(true);
    list.settle();
    expect(list.shows((r) => r === list.rows.at(-1) && r.turn === s.turns[79])).toBe(true);
  }, 20000);
}

// Holds on main too (a pin): a reader up in the list is not taken to the newest turn.
test("a reader who was not at the end is not taken there after a trim", async () => {
  const { v, s, list } = await placed(0);
  add(s, 60, 100);
  letGo(v, s, 58);
  list.settle();
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

// ---- a click between a trim and the next draw ----

// A press's hit box holds the key of the list drawn before the trim.
test("a click between a trim and the next draw selects no turn that took the number", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  v.tsel = "0:20";
  list.layout();
  list.click("0:30");
  expect(v.tsel).toBe("0:30");
  letGo(v, s, 10);
  const was = v.tsel;
  list.click("0:40");
  expect([was, v.tsel]).toEqual(["0:20", "0:20"]);
}, 20000);

// An earlier session's trim moves none of the newer one's keys.
test("a click between an earlier session's trim and the next draw counts on a row of the newer session, and on none of its own", async () => {
  const { v, s, list } = await ledgerPane(20);
  const s2 = newSession("00000000-0000-4000-8000-00000000000b", s.file);
  add(s2, 20, 60);
  s2.loaded = true;
  v.sessions.push(s2);
  list.settle();
  letGo(v, s, 5);
  list.click("1:10");
  expect(v.tsel).toBe("1:10");
  list.click("0:12");
  expect(v.tsel).toBe("1:10");
}, 20000);

// ---- a filter press is the reader's move ----

test("a filter pressed while the session is read: the list is not taken to the newest turn when the read ends", async () => {
  const { v, s, list } = await ledgerPane(40, false);
  list.settle();
  // Tools off and on again: the shorter list holds the offset, up in the longer one.
  for (let k = 0; k < 2; k++) { v.ledgerFilter("tools"); list.layout(); }
  const top = list.top();
  add(s, 40, 60);
  list.settle();
  s.loaded = true;
  s.version++;
  list.settle();
  expect(same(list.top(), top)).toBe(true);
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

// ---- the reader's own move since the trim ----

// Hold on main too (pins): the row from before is not asked for over the reader's move, which is
// made while the rebuild runs. The rows that come in move the list as they do on main.
for (const [name, move] of [
  ["a wheel", (_v, list) => list.wheel(-LEDGER_ROW)],
  // Not the selected row: that press opens the detail, and asks for the row.
  ["a click", (_v, list) => list.click(list.rows[2].key)],
  ["a key", (v) => v.ledgerAction("lprev", null)],
  ["a filter press", (v) => v.ledgerFilter("input")],
  ["a press on the timeline", (v, list) => v.tlPick({ key: list.top0().key, turn: list.top0().key })],
]) {
  test(`the reader moved while the rows were rebuilt after a trim: the row from before is not asked for: ${name}`, async () => {
    const { v, cx, s, list } = await placed();
    letGo(v, s, 10);
    list.layout();
    expect(Boolean(v.ledgerJob)).toBe(true);
    move(v, list);
    list.layout();
    cx.flush(20, 1);
    list.layout();
    expect(Boolean(v.ledgerJob)).toBe(true);
    const { off } = list;
    list.settle();
    expect([v.ledgerJob, list.off]).toEqual([null, off]);
  }, 20000);
}

// Holds on main too (a pin): the wheel comes before the trim's first draw, on the list from before.
test("the reader wheeled between a trim and the next draw: the row from before is not asked for", async () => {
  const { v, s, list } = await placed();
  letGo(v, s, 10);
  list.wheel(-LEDGER_ROW);
  list.paint();
  list.layout();
  const { off } = list;
  list.settle();
  expect(list.off).toBe(off);
}, 20000);

// Holds on main too (a pin). The list laid out between is from before the first trim: its numbers
// are no place for the second to keep, and the row from before the wheel is none either.
test("a trim, a wheel on the list from before it, and a second trim before the next draw: no row is asked for", async () => {
  const { v, s, list } = await placed();
  letGo(v, s, 10);
  list.wheel(-20 * LEDGER_ROW);
  list.paint();
  letGo(v, s, 10);
  list.layout();
  const { off } = list;
  list.settle();
  expect(list.off).toBe(off);
}, 20000);

test("the reader wheeled after a trim's build ended, and a second trim came: their new row is at the top when that build ends", async () => {
  const { v, s, list } = await placed();
  letGo(v, s, 10);
  list.settle();
  list.wheel(-30 * LEDGER_ROW);
  list.layout();
  const top = list.top();
  letGo(v, s, 5);
  list.settle();
  expect(s.turns.includes(top.turn)).toBe(true);
  expect(same(list.top(), top)).toBe(true);
}, 20000);

test("a second trim while the rows are rebuilt: the reader's row is at the top when the build ends", async () => {
  const { v, s, list } = await placed();
  const top = list.top();
  letGo(v, s, 10);
  list.layout();
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  letGo(v, s, 10);
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// Holds on main too (a pin): once the row has been shown, nothing asks for it again.
test("the row is asked for once: the list moves no more when the next turn comes in", async () => {
  const { v, s, list } = await placed();
  letGo(v, s, 10);
  list.settle();
  expect(v.ledgerJob).toBeNull();
  // The list's offset as Herdr keeps it, moved with no event the pane sees.
  list.off = 40 * LEDGER_ROW;
  add(s, s.turns.length, s.turns.length + 1);
  list.settle();
  expect(list.off).toBe(40 * LEDGER_ROW);
}, 20000);

// Holds on main too (a pin): the Chat's pick, taken up while the rows are rebuilt, is the newer ask.
test("a turn asked for while the rows are rebuilt, and shown: the row from before the trim is not asked for after it", async () => {
  const { v, cx, s, list } = await placed();
  letGo(v, s, 10);
  list.layout();
  v.tscrollTo = list.rows.find((r) => r.kind === "trh").key;
  list.layout();
  cx.flush(20, 1);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  const { off } = list;
  list.settle();
  expect(list.off).toBe(off);
}, 20000);

// The showing at a build's or a read's end asks again after 16 ms: not over a move made meanwhile.
for (const [name, loaded] of [["a build's end", true], ["a read's end", false]]) {
  test(`the reader wheels within the 16 ms after ${name}: the repeat does not take them back`, async () => {
    const { v, cx, s, list } = await ledgerPane(60, loaded);
    if (!loaded) { list.settle(); s.loaded = true; s.version++; }
    // Up to the draw that ends the build, with the timers of that draw alone.
    for (let k = 0; k < 200 && (!k || v.ledgerJob); k++) { cx.timers.splice(0); list.layout(); }
    const held = cx.timers.splice(0).filter((x) => x.ms === 16);
    expect([v.ledgerJob, v.unread(), held.length, list.shows(newest(s))]).toEqual([null, false, 1, true]);
    list.wheel(-40 * LEDGER_ROW);
    list.layout();
    const { off } = list;
    held[0].fn(cx);
    list.layout();
    expect(list.off).toBe(off);
  }, 20000);
}

// ---- whose session was trimmed ----

const second = (v, s) => {
  const s2 = newSession("00000000-0000-4000-8000-00000000000b", s.file);
  add(s2, 20, 60);
  s2.loaded = true;
  v.sessions.push(s2);
  return s2;
};
const at = (list, f) => { list.off = list.rows.findIndex(f) * LEDGER_ROW; list.paint(); };

test("an earlier session's trim leaves the reader's row in the newer one at the top", async () => {
  const { v, s, list } = await ledgerPane(40);
  const s2 = second(v, s);
  list.settle();
  at(list, (r) => r.kind === "trh" && r.turn === s2.turns[10]);
  const top = list.top();
  letGo(v, s, 20);
  list.settle();
  expect(top.turn === s2.turns[10]).toBe(true);
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// The first turn left of the session the row was in, not the list's first row.
for (const [name, trims] of [["one trim", [10]], ["the second trim, before the build ends", [2, 8]]]) {
  test(`a trim that lets go of the reader's row in the newer session leaves that session's first turn left at the top: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(40);
    const s2 = second(v, s);
    list.settle();
    at(list, (r) => r.kind === "trh" && r.turn === s2.turns[4]);
    expect(list.top().turn === s2.turns[4]).toBe(true);
    for (const n of trims) { letGo(v, s2, n); list.layout(); }
    expect(Boolean(v.ledgerJob)).toBe(true);
    list.settle();
    expect(list.top0().turn === s2.turns[0] && list.top0().kind === "trh").toBe(true);
  }, 20000);
}

// ---- what lets go of the row ----

for (const [name, go] of [["a restart", (v, _cx, s) => v.restartView(s)], ["a pick", (v, cx, s) => v.pick({ path: s.file }, cx)], ["the way into the Trajectory", (v) => v.enterTraj()]]) {
  test(`${name} lets go of the row a trim keeps`, async () => {
    const { v, cx, s } = await placed();
    letGo(v, s, 10);
    expect(typeof v.tback?.key).toBe("string");
    go(v, cx, s);
    expect([v.tback, v.tend]).toEqual([null, null]);
  }, 20000);
}

// A list that was never laid out has no place to keep.
test("a trim before the list was ever laid out: the selected row shows when the build ends, and none is asked for over it", async () => {
  const { v, s, list } = await ledgerPane(60);
  v.tsel = "0:30";
  const turn = s.turns[29];
  letGo(v, s, 10);
  expect(v.tback ?? null).toBeNull();
  list.settle();
  expect(list.shows((r) => r.kind === "trh" && r.turn === turn)).toBe(true);
}, 20000);

// ---- a move that is asked for, or under a cover ----

test("a wheel while the opening is under way counts as the reader's", async () => {
  const { v, s, list } = await ledgerPane(40, false);
  list.settle();
  v.opening = { list: v.sessions, done: false };
  list.wheel(-30 * LEDGER_ROW);
  list.layout();
  const top = list.top();
  add(s, 40, 60);
  list.settle();
  s.loaded = true;
  s.version++;
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

// Holds on the head before too (a pin).
for (const card of ["settingsOpen", "keysOpen"]) {
  test(`a wheel under the card counts as no move: ${card}`, async () => {
    const { v, list } = await ledgerPane(40, false);
    list.settle();
    v[card] = true;
    list.wheel(-30 * LEDGER_ROW);
    expect(v.tmoved).toBe(false);
    v[card] = false;
    list.wheel(-LEDGER_ROW);
    expect(v.tmoved).toBe(true);
  }, 20000);
}

// The first build's partial list: an ask it has no row for is spent, and waits for nothing.
test("an ask for a turn the newest turns alone do not hold is spent by the first draw", async () => {
  const { v, list } = await ledgerPane(60);
  v.tscrollTo = "0:5";
  list.layout();
  expect([v.ledgerShown.partial, v.tscrollTo ?? null]).toEqual([true, null]);
}, 20000);

test("a trim between a scroll and its 16 ms repeat: the repeat does not go to the turn that took the number", async () => {
  const { v, cx, s, list } = await ledgerPane(60);
  list.settle();
  v.tscrollTo = "0:30";
  cx.timers.splice(0);
  list.layout();
  const held = cx.timers.splice(0).filter((x) => x.ms === 16);
  expect(held.length).toBe(1);
  letGo(v, s, 10);
  // The rebuild ends before the timer runs, so that the key names a row again: another turn's.
  list.settle();
  expect(v.ledgerShown.shown.some((r) => r.key === "0:30")).toBe(true);
  list.ask = null;
  held[0].fn(cx);
  expect(list.ask).toBeNull();
}, 20000);

test("the 16 ms repeat of a scroll goes to the row asked for, by its key, also when rows came in over it meanwhile", async () => {
  const { v, cx, list } = await ledgerPane(60);
  list.layout();
  expect(v.ledgerShown.partial).toBe(true);
  // The reader presses the newest turn's heading while the list holds that turn alone.
  const key = list.rows[0].key;
  v.tscrollTo = key;
  v.tmoved = true;
  cx.timers.splice(0);
  list.layout();
  const held = cx.timers.splice(0);
  // The build ends before the timers of that draw run: every older turn is over the row now.
  for (let k = 0; k < 200 && v.ledgerJob; k++) list.layout();
  list.layout();
  const at = v.ledgerShown.shown.findIndex((r) => r.key === key);
  expect([v.ledgerJob, at > 0, held.some((x) => x.ms === 16)]).toEqual([null, true, true]);
  list.ask = null;
  for (const x of held) if (x.ms === 16) x.fn(cx);
  // The newest turn fits the list, so its last row is what is asked for (inspector-end.test.js).
  const shown = v.ledgerShown.shown;
  expect([shown.at(-1).turn === shown[at].turn, list.ask]).toEqual([true, { j: shown.length - 1, how: "center" }]);
}, 20000);

// A key or a press on the timeline asks for its row, and again after 16 ms: not over a wheel made
// meanwhile.
for (const [name, move] of [
  ["a key", (v) => v.ledgerAction("lprev", null)],
  ["a press on the timeline", (v, list) => v.tlPick({ key: list.rows[40].key, turn: list.rows[40].key })],
]) {
  test(`the reader wheels within the 16 ms after ${name}: the repeat does not take them back`, async () => {
    const { v, cx, list } = await ledgerPane(60);
    list.settle();
    move(v, list);
    cx.timers.splice(0);
    list.layout();
    const held = cx.timers.splice(0).filter((x) => x.ms === 16);
    expect(held.length).toBe(1);
    list.wheel(-120 * LEDGER_ROW);
    list.layout();
    const { off } = list;
    held[0].fn(cx);
    list.layout();
    expect(list.off).toBe(off);
  }, 20000);
}

// After a pick, the rows of the transcript before stay on screen while the new one's are built.
// They name its turns: they write no place for the new one, and a press on one selects nothing.
test("the rows of the transcript before a pick, drawn while the new one is built, write no place and select no turn", async () => {
  const { v, cx, s, list } = await ledgerPane(60);
  list.settle();
  const old = list.rows;
  v.pick({ path: s.file }, cx);
  const s2 = newSession("00000000-0000-4000-8000-00000000000c", s.file);
  add(s2, 0, 60);
  s2.loaded = true;
  v.sessions.push(s2);
  v.res = { kind: "found", ended: null };
  list.layout();
  expect([Boolean(v.ledgerJob), list.rows === old]).toEqual([true, true]);
  expect([v.ttop, v.tend]).toEqual([null, null]);
  v.tsel = null;
  list.click(old[30].key);
  expect(v.tsel).toBeNull();
}, 20000);
