// bun test: the Inspector's list at the newest turn. Where the pane itself goes there (it opens, it
// follows, the turn gets a row) and the turn fits the list whole, its heading and its last row are
// in view: with the heading in the middle a short list had the reply under its edge. Where the
// reader moves the list, nothing of that. Made-up sessions only.
import { test, expect } from "bun:test";
import { apply } from "../mods/agent-threads/core/turns.js";
import { LEDGER_ROW } from "../mods/agent-threads/ledger.js";
import { frame, H, handlerAfterId, scripted, setup } from "./render-harness.js";

setup();

const TIMELINE = 98; // the strip above the list, in px
const ts = (i, k = 0) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000 + k * 1000).toISOString();
const start = (i) => [{ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` }];
const call = (i, c) => ({ k: "u", n: c % 2 ? "Bash" : "Read", id: `toolu_${i}_${c}`, ts: ts(i, c + 1) });
const end = (i, n) => [{ k: "t", ts: ts(i, n + 2), t: `reply ${i + 1}` }, { k: "d", ts: ts(i, n + 3), ms: 1000 }];
const turnOf = (i, n) => [...start(i), ...Array.from({ length: n }, (_, c) => call(i, c)), ...end(i, n)];
const put = (s, events) => { for (const e of events) apply(s, e); };

// The pane with 12 turns, the newest with that many calls (its rows: heading, prompt, calls,
// reply), before its first draw. rows: the room, in rows, that the list, the timeline and a detail
// under it share. Herdr's list is stood in for as in traj-follow.test.js, which says where each
// part comes from, and here with its size too. sizeFirst: Herdr reports a new size before it lays
// the list out, else after. timerFirst: a 16 ms timer runs before the draw a size asked for.
// slice: the rows are built a turn a draw, else all in the first one.
async function inspector({ calls, rows, sizeFirst = false, timerFirst = false, slice = true, timeline = false, trajPane = true }) {
  const { v, cx, s } = await scripted([]);
  for (let i = 0; i < 12; i++) put(s, turnOf(i, i === 11 ? calls : 2));
  s.loaded = true;
  cx.timers = [];
  v.width = 700;
  v.paneW = 700;
  v.sel = null;
  v.enterTraj();
  Object.assign(v, { trajPane, terminal: "t-traj", tsel: null, tscrollTo: null, tlistH: null, tlBase: null, tlHidden: !timeline, ledgerMemo: null, ledgerJob: null, turnLedger: new WeakMap() });
  if (slice) v.buildMax = () => -1;
  const l = { room: rows * LEDGER_ROW, off: 0, ask: null, rows: [], h: 0, lost: 0 };
  v.tscroll = { scroll_to_bottom() { l.ask = { end: true }; }, scroll_to_item(j, how) { l.ask = { j, how }; } };
  let kept = null;
  let made = null;
  let was = null;
  H.listWindow = (n) => { made = { n, draw: H.lastList.draw, rows: v.ledgerShown.shown }; return null; };
  l.layout = () => {
    made = null;
    v.rootH = l.room + 70;
    const drawn = frame(v, cx);
    if (made) kept = made;
    const under = v.detailOpen() && v.trajShape(false).side === "under" ? v.tdUnder ?? 0 : 0;
    l.h = Math.max(0, l.room - (v.tlSlot ? TIMELINE : 0) - under);
    const size = () => { if (was !== l.h) { was = l.h; handlerAfterId(drawn, "th-traj-listbox", "on_size_change")({ width: 700, height: l.h }, cx); } };
    if (sizeFirst) size();
    const { n, draw } = kept;
    l.rows = kept.rows;
    draw({ start: 0, end: 1 });
    const at = l.ask;
    l.ask = null;
    if (at?.end) l.off = n * LEDGER_ROW - l.h;
    else if (at && at.j < n) l.off = at.j * LEDGER_ROW + LEDGER_ROW / 2 - l.h / 2; // "center", the one the pane asks with
    l.off = Math.max(0, Math.min(l.off, n * LEDGER_ROW - l.h));
    const before = (edge) => Math.min(n, Math.floor(edge / LEDGER_ROW));
    const past = before(l.off + l.h);
    draw({ start: before(l.off), end: past === n ? n : Math.min(n, past + 2) });
    if (!sizeFirst) size();
    if (!l.seen().heading) l.lost++;
  };
  l.settle = () => {
    for (let k = 0; k < 400; k++) {
      l.layout();
      if (!timerFirst) l.layout();
      cx.flush(20, 1);
      if (!v.ledgerJob && !l.ask && v.ledgerMemo && k > 3) { l.layout(); l.layout(); return; }
    }
    throw new Error("the list never settled");
  };
  // Of the newest turn: how many rows it has, how many are in view whole, and if its heading is.
  l.seen = () => {
    const turn = s.turns.at(-1);
    const own = l.rows.map((r, j) => [r, j * LEDGER_ROW]).filter(([r]) => r?.turn === turn);
    const inView = own.filter(([, y]) => y >= l.off && y + LEDGER_ROW <= l.off + l.h);
    return { of: own.length, rows: inView.length, heading: inView.some(([r]) => r.kind === "trh") };
  };
  const add = (events) => { put(s, events); s.version++; };
  return { v, cx, s, l, add };
}

// Every order in which Herdr can report a size, lay the list out and run the 16 ms timer.
for (const slice of [true, false]) {
  test(`the list opens with the newest turn whole where it fits, and else with its heading, ${slice ? "built over several draws" : "built in one"}, under a timeline that comes in`, async () => {
    for (const sizeFirst of [false, true]) for (const timerFirst of [false, true]) for (const calls of [2, 5, 8]) for (let rows = 7; rows <= 16; rows++) {
      const { l } = await inspector({ calls, rows, sizeFirst, timerFirst, slice, timeline: true });
      l.settle();
      const seen = l.seen();
      const whole = seen.of * LEDGER_ROW <= l.h;
      expect([sizeFirst, timerFirst, calls, rows, seen.heading, !whole || seen.rows === seen.of]).toEqual([sizeFirst, timerFirst, calls, rows, true, true]);
    }
  }, 120000);
}

test("a turn that comes in and gets its rows one at a time stays in view whole while it fits", async () => {
  const { l, add } = await inspector({ calls: 2, rows: 8 });
  l.settle();
  const seen = [];
  for (const events of [start(12), ...Array.from({ length: 5 }, (_, c) => [call(12, c)]), end(12, 5)]) {
    add(events);
    l.settle();
    const { of, rows, heading } = l.seen();
    seen.push([of, rows, heading]);
  }
  expect(seen).toEqual([2, 3, 4, 5, 6, 7, 8].map((n) => [n, n, true]));
}, 30000);

test("a list made shorter keeps the newest turn whole while it fits, then its heading", async () => {
  const { l } = await inspector({ calls: 2, rows: 9 });
  l.settle();
  const seen = [];
  for (const rows of [7, 5, 4]) { l.room = rows * LEDGER_ROW; l.settle(); seen.push([rows, l.seen().heading, l.seen().rows === 5]); }
  expect(seen).toEqual([[7, true, true], [5, true, true], [4, true, false]]);
}, 30000);

test("the detail opened under the list on the newest turn's heading never leaves the heading out of view", async () => {
  for (const sizeFirst of [false, true]) for (const timerFirst of [false, true]) {
    const { v, cx, l } = await inspector({ calls: 5, rows: 12, sizeFirst, timerFirst });
    l.settle();
    l.lost = 0;
    v.ledgerAction("ldetail", cx);
    l.settle();
    expect([v.detailOpen(), l.lost, l.seen().heading]).toEqual([true, 0, true]);
  }
}, 30000);

test("a reader's own steps up the list put each row in the middle, the newest turn's heading too, and a new turn does not take them away", async () => {
  const { v, cx, l, add } = await inspector({ calls: 5, rows: 9 });
  l.settle();
  v.ledgerAction("llast", cx);
  l.settle();
  const from = l.off;
  const off = [];
  for (let k = 0; k < 8; k++) { v.ledgerAction("lprev", cx); l.settle(); off.push((l.off - from) / LEDGER_ROW); }
  // The heading is seven rows over the last one; the list's end gives the first four no way to move.
  expect(off).toEqual([0, 0, 0, 0, -1, -2, -3, -4]);
  v.ledgerAction("lnext", cx);
  l.settle();
  const heading = v.tsel;
  expect([l.rows.find((r) => r.key === heading).kind, (l.off - from) / LEDGER_ROW]).toEqual(["trh", -3]);
  add(turnOf(12, 2));
  l.settle();
  expect([v.tsel, (l.off - from) / LEDGER_ROW]).toEqual([heading, -3]);
}, 30000);

test("in the Chat's own pane the list stays with the turn it opened on when others come in", async () => {
  const { l, add } = await inspector({ calls: 2, rows: 9, trajPane: false });
  l.settle();
  const off = l.off;
  add(turnOf(12, 2));
  l.settle();
  expect(l.off).toBe(off);
}, 30000);

test("an older turn picked in the Chat is shown in the middle, also when it and all after it fit", async () => {
  const { v, l } = await inspector({ calls: 2, rows: 12 });
  l.settle();
  // As the Chat's pick arrives (syncSel).
  Object.assign(v, { tsel: "0:11", tscrollTo: "0:11", tfollow: false });
  l.settle();
  const at = l.rows.findIndex((r) => r.key === "0:11");
  expect(l.rows.length - at).toBe(10);
  expect(l.off).toBe((at + 0.5) * LEDGER_ROW - l.h / 2);
}, 30000);
