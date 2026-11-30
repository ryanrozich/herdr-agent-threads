// bun test: the Trajectory's place in its list while the list grows or is built again: at the
// newest turn when nothing was moved, and, in the cases tested here, on the row the reader was at.
// Not for a reader who moved during the first build (an issue of its own): rows then come in
// over the row they were at. Made-up sessions only.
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
for (const [name, row, trims] of [
  ["a little under the turns that went", 62, [10]],
  ["in the middle, after a large trim", 210, [30]],
  ["near the list's end", 270, [10]],
  ["in the middle, after two trims with no draw between them", 180, [10, 10]],
]) {
  test(`after a trim the reader's row lands at the view's top: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    list.wheel(-list.off);
    list.wheel(row * LEDGER_ROW);
    list.settle();
    const top = list.top();
    expect(list.off).toBe(row * LEDGER_ROW);
    for (const n of trims) letGo(v, s, n);
    expect(s.turns.includes(top.turn)).toBe(true);
    list.settle();
    expect(same(list.top(), top)).toBe(true);
  }, 20000);
}

test("a draw Herdr stops as it asks for the reader's row after a trim: the next draw asks again", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(180 * LEDGER_ROW);
  list.settle();
  const top = list.top();
  letGo(v, s, 10);
  const ask = v.tscroll.scroll_to_item;
  let stops = 0;
  const STOP = new Error("stopped by Herdr");
  v.tscroll.scroll_to_item = (...a) => { if (!stops++) throw STOP; ask(...a); };
  // Herdr's stop runs no catch: the render is left open (test/stop-calls.test.js).
  try { list.layout(); } catch (e) { if (e !== STOP) throw e; v.renderOpen = true; }
  expect(stops).toBe(1);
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
  expect([v.ttop, v.ttopTo]).toEqual([null, null]);
}, 20000);

test("a pick lets go of the row at the list's top, and a layout of the kept list gives it none", async () => {
  const { v, cx, s, list } = await ledgerPane(60);
  list.settle();
  expect(typeof v.ttop).toBe("string");
  v.pick({ path: s.file }, cx);
  list.paint();
  expect([v.ttop, v.ttopTo]).toEqual([null, null]);
}, 20000);

// ---- a trim past the rows the list has ----

test("a trim that lets go of every turn the list has: the newest turn shows in the next draw", async () => {
  const { v, s, list } = await ledgerPane(5, false);
  list.settle();
  add(s, 5, 60);
  letGo(v, s, 50);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect(list.rows.some(newest(s))).toBe(true);
}, 20000);

test("a trim that leaves the list less than a view of rows: the newest turn shows in the next draw", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  v.tlistH = VIEW;
  add(s, 60, 100);
  letGo(v, s, 58);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect(list.rows.some(newest(s))).toBe(true);
}, 20000);

// Holds on the head before too (a pin): a view of rows is enough to keep them.
test("a trim that leaves the list a view of rows keeps them on screen", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  v.tlistH = VIEW;
  letGo(v, s, 56);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect(list.rows.length * LEDGER_ROW).toBe(VIEW);
}, 20000);

// The reader at the list's end, and 40 turns in one chunk of which the trim leaves less than a
// view of the rows that were there: the newest turn is in view once the build has ended too.
for (const [name, moved] of [["who never moved", false], ["who wheeled there", true]]) {
  test(`a trim that leaves less than a view of rows: a reader at the end, ${name}, is still at the newest turn when the build ends`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    v.tlistH = VIEW;
    if (moved) { list.wheel(-40 * LEDGER_ROW); list.layout(); list.wheel(400 * LEDGER_ROW); list.layout(); }
    expect([v.tend, v.tmoved]).toEqual([true, moved]);
    add(s, 60, 100);
    letGo(v, s, 58);
    list.layout();
    list.layout();
    expect(Boolean(v.ledgerJob)).toBe(true);
    list.settle();
    expect(list.shows(newest(s))).toBe(true);
  }, 20000);
}

// Holds on the head before too (a pin): a reader up in the list is not taken to the newest turn.
test("a trim that leaves less than a view of rows: a reader who was not at the end is not taken there", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  v.tlistH = VIEW;
  list.wheel(-list.off);
  list.layout();
  expect(v.tend).toBe(false);
  add(s, 60, 100);
  letGo(v, s, 58);
  list.settle();
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

test("with a filter that hides every row the trim left: the newest turn shows in the next draw", async () => {
  const { v, s, list } = await ledgerPane(5);
  for (let i = 5; i < 65; i++) for (const e of turnOf(i)) if (e.k !== "u") apply(s, e);
  list.settle();
  v.tlistH = VIEW;
  v.tfilter = { ...ledger.ALL_ROWS, input: false, model: false };
  list.layout();
  expect(list.rows.length).toBeGreaterThan(0);
  add(s, 65, 105);
  letGo(v, s, 10);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect(list.rows.some(newest(s))).toBe(true);
}, 20000);

// ---- a wheel between a trim and the next draw ----

// The wheel lays out the kept list, then the next draw comes: the reader's row is the wheel's.
for (const [name, px, trims] of [
  ["up", -40, [10]],
  ["down", 20, [10]],
  ["up, and a second trim before the draw", -20, [10, 10]],
]) {
  test(`a wheel after a trim, before the next draw, is not undone: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    list.wheel(-list.off);
    list.wheel(180 * LEDGER_ROW);
    list.settle();
    letGo(v, s, trims[0]);
    list.wheel(px * LEDGER_ROW);
    list.paint();
    const top = list.top();
    for (const n of trims.slice(1)) letGo(v, s, n);
    expect(s.turns.includes(top.turn)).toBe(true);
    list.settle();
    expect(same(list.top(), top)).toBe(true);
  }, 20000);
}

test("a wheel after a trim, before the next draw, onto a row that went: the first turn left is at the top", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(180 * LEDGER_ROW);
  list.settle();
  letGoAtOnce(v, s, 10);
  list.wheel(-160 * LEDGER_ROW);
  list.paint();
  list.settle();
  expect(list.top().turn === s.turns[0]).toBe(true);
}, 20000);

test("a wheel after a trim, before the next draw, to the list's end: the newest turn is in view", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(180 * LEDGER_ROW);
  list.settle();
  letGo(v, s, 10);
  list.wheel(400 * LEDGER_ROW);
  list.paint();
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("a wheel after a trim by a reader who was at the end, up, is kept", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  expect(v.tend).toBe(true);
  letGo(v, s, 10);
  list.wheel(-40 * LEDGER_ROW);
  list.paint();
  const top = list.top();
  list.settle();
  expect(same(list.top(), top)).toBe(true);
}, 20000);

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

test("a trim under a filter that leaves few rows, and the filter off again: the list is not taken to the newest turn when the build ends", async () => {
  const { v, s, list } = await ledgerPane(0);
  for (let i = 0; i < 58; i++) for (const e of turnOf(i)) if (e.k !== "u") apply(s, e);
  add(s, 58, 60);
  list.settle();
  v.tlistH = VIEW;
  for (const k of ["input", "model"]) v.ledgerFilter(k);
  list.layout();
  expect([list.rows.length > 0, list.rows.length < 20, v.tend]).toEqual([true, true, true]);
  letGo(v, s, 10);
  for (const k of ["input", "model"]) v.ledgerFilter(k);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  list.settle();
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

// ---- the timeline after a trim ----

test("after a trim the timeline waits for the rebuilt rows, and takes nothing from the moved ones", async () => {
  const { v, s, list } = await ledgerPane(60);
  v.width = 800;
  v.paneW = 800;
  v.tlHidden = false;
  const drawn = () => { for (let k = 0; k < 400 && (k === 0 || v.ledgerJob || v.tlJob || !v.tlModel); k++) list.layout(); };
  drawn();
  expect(Boolean(v.tlModel)).toBe(true);
  letGo(v, s, 10);
  list.layout();
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect([v.tlWait, v.tlModel ?? null, v.tlJob ?? null].map((x) => (x && typeof x === "object" ? "made" : x))).toEqual([true, null, null]);
  drawn();
  expect(v.tlModel?.heads.length).toBe(50);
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

test("a turn asked for in the same step as a trim, read with it and not in the moved rows, is shown once they are rebuilt", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  list.wheel(-list.off);
  list.wheel(180 * LEDGER_ROW);
  list.settle();
  add(s, 60, 62);
  letGo(v, s, 10);
  const turn = s.turns[51];
  v.tscrollTo = "0:52";
  list.settle();
  expect(list.shows((r) => r.turn === turn && r.kind === "trh")).toBe(true);
}, 20000);

// The reader moves while that ask waits: it is not taken up over the reader's move.
for (const [name, move] of [["a wheel", (_v, list) => list.wheel(-LEDGER_ROW)], ["a click", (v, list) => v.ledgerClick(list.top0().key)]]) {
  test(`a turn asked for that waits for the rebuilt rows is let go of at the reader's own move: ${name}`, async () => {
    const { v, s, list } = await ledgerPane(60);
    list.settle();
    list.wheel(-list.off);
    list.wheel(180 * LEDGER_ROW);
    list.settle();
    add(s, 60, 62);
    letGo(v, s, 10);
    v.tscrollTo = "0:52";
    list.layout();
    expect([Boolean(v.ledgerJob), v.tscrollTo]).toEqual([true, "0:52"]);
    move(v, list);
    list.layout();
    const top = list.top();
    list.settle();
    expect(same(list.top(), top)).toBe(true);
  }, 20000);
}

test("a click that opens the detail under the list keeps the ask for its row, and drops the one that waited", async () => {
  const { v, list } = await ledgerPane(60);
  v.width = 460;
  v.paneW = 460;
  list.settle();
  const key = v.ledgerRows()[v.ledgerSel(v.ledgerRows())].key;
  v.tscrollTo = "0:999";
  v.tdetail = false;
  expect(v.trajShape(false).side).toBe("under");
  v.ledgerClick(key);
  expect([v.detailOpen(), v.tscrollTo]).toEqual([true, key]);
}, 20000);

// The wheel ends only an ask that a draw has left waiting: one made since the last draw is newer
// than the list the reader wheels.
test("a wheel between an ask and its draw leaves the ask", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  const turn = s.turns[19];
  v.tscrollTo = "0:20";
  list.wheel(-LEDGER_ROW);
  list.settle();
  expect(list.shows((r) => r.kind === "trh" && r.turn === turn)).toBe(true);
}, 20000);

test("a wheel after a newer ask than the one that waits leaves the newer", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  add(s, 60, 62);
  letGo(v, s, 10);
  v.tscrollTo = "0:52";
  list.layout();
  expect(v.tscrollTo).toBe("0:52");
  const turn = s.turns[9];
  v.tscrollTo = "0:10";
  list.wheel(-LEDGER_ROW);
  list.settle();
  expect(list.shows((r) => r.kind === "trh" && r.turn === turn)).toBe(true);
}, 20000);

test("a second trim moves the ask that waits, and a wheel still ends it", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  add(s, 60, 62);
  letGo(v, s, 10);
  v.tscrollTo = "0:52";
  list.layout();
  letGo(v, s, 10);
  expect(v.tscrollTo).toBe("0:42");
  list.wheel(-LEDGER_ROW);
  expect(v.tscrollTo).toBeNull();
}, 20000);

for (const [name, go] of [["a restart", (v, _cx, s) => v.restartView(s)], ["a pick", (v, cx, s) => v.pick({ path: s.file }, cx)]]) {
  test(`${name} lets go of an ask that waits`, async () => {
    const { v, cx, s, list } = await ledgerPane(60);
    list.settle();
    add(s, 60, 62);
    letGo(v, s, 10);
    v.tscrollTo = "0:52";
    list.layout();
    expect(v.tscrollTo).toBe("0:52");
    go(v, cx, s);
    expect(v.tscrollTo).toBeNull();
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
  list.layout();
  list.ask = null;
  held[0].fn(cx);
  expect(list.ask).toBeNull();
}, 20000);

// ---- the moved rows ----

test("right after a trim the list still shows every turn that is left, under the keys the rebuild gives them, until it ends", async () => {
  const { v, s, list } = await ledgerPane(60);
  list.settle();
  letGo(v, s, 10);
  list.layout();
  expect(v.ledgerJob).toBeTruthy();
  const look = (rows) => rows.map((r) => [r.key, r.kind, r.n ?? null, r.failKeys ?? null, r.userKeys ?? null, r.steps?.map((x) => x.key) ?? null]);
  const moved = look(list.rows);
  expect(new Set(list.rows.map((r) => r.turn)).size).toBe(50);
  list.settle();
  expect(v.ledgerJob).toBeNull();
  expect(moved).toEqual(look(list.rows));
}, 20000);

test("the moved rows are copies: the rows they come from, another session's and a divider keep their own, and a heading holds its moved steps", () => {
  expect(typeof ledger.movedRows).toBe("function");
  const turn = (n) => ({ n });
  const [a, b, c] = [turn(1), turn(2), turn(1)];
  const rowsOf = (t, si) => {
    const key = `${si}:${t.n}`;
    const steps = [0, "stop"].map((i) => ({ kind: "tr", key: `tr:${key}:${i}`, turn: t, si }));
    return [{ kind: "trh", key, turn: t, si, n: t.n, failKeys: [`tr:${key}:0`], userKeys: [`tr:${key}:0`], steps }, ...steps];
  };
  const rows = [...rowsOf(a, 0), ...rowsOf(b, 0), { kind: "sess", key: "sess:1", si: 1, ts: null }, ...rowsOf(c, 1)];
  const was = JSON.stringify(rows);
  const out = ledger.movedRows(rows, 0, 1, new Set([b]), budget.shiftKey);
  expect(out.map((r) => r.key)).toEqual(["0:1", "tr:0:1:0", "tr:0:1:stop", "sess:1", "1:1", "tr:1:1:0", "tr:1:1:stop"]);
  expect([out[0].n, out[0].failKeys, out[0].userKeys]).toEqual([1, ["tr:0:1:0"], ["tr:0:1:0"]]);
  expect(out[0].steps[0] === out[1] && out[0].steps[1] === out[2]).toBe(true);
  expect(out[4] === rows[7]).toBe(true);
  expect(JSON.stringify(rows)).toBe(was);
});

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
  expect(list.ask).toEqual({ j: at, how: "center" });
}, 20000);
