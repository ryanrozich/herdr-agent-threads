// bun test: where the Inspector's list ends up in three cases that lost it: its session read again
// from the start, one more wheel event at the list's end while a trim's rows are built, and a draw
// Herdr stops as it asks for a row. Made-up sessions only.
import { expect, test } from "bun:test";
import { measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { LEDGER_ROW } from "../mods/agent-threads/ledger.js";
import { frame, H, scripted, setup } from "./render-harness.js";

setup();

const VIEW = 20 * LEDGER_ROW;
const TURNS = 60;
const STOP = new Error("stopped by Herdr");
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const add = (s, from, to) => {
  for (let i = from; i < to; i++) for (const e of [
    { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` }, { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
    { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 },
  ]) apply(s, e);
};

// Herdr's list as test/ledger-place.test.js has it, where its source is named: the last ask is
// taken by its index at the next layout, the offset is kept in px between layouts and held to the
// content, and a draw that Herdr stops is followed by a layout of the list kept from before it.
function herdrList(v, cx) {
  const list = { off: 0, ask: null, rows: [] };
  v.tscroll = { scroll_to_bottom() {}, scroll_to_item(j, how) { list.ask = { j, how }; } };
  let calls = [];
  let kept = null;
  let made = null;
  H.listWindow = (n) => { made = { n, draw: H.lastList.draw, rows: v.ledgerShown.shown }; return null; };
  list.paint = () => {
    const { n, draw, rows } = kept;
    list.rows = rows;
    const at = list.ask;
    list.ask = null;
    if (!n) { list.off = 0; return; }
    draw({ start: 0, end: 1 });
    if (at && at.j < n) {
      const top = at.j * LEDGER_ROW;
      if (at.how === "center") list.off = top + LEDGER_ROW / 2 - VIEW / 2;
      else if (top < list.off) list.off = top;
      else if (top + LEDGER_ROW > list.off + VIEW) list.off = top + LEDGER_ROW - VIEW;
    }
    list.off = Math.max(0, Math.min(list.off, n * LEDGER_ROW - VIEW));
    const past = Math.min(n, Math.floor((list.off + VIEW) / LEDGER_ROW));
    draw({ start: Math.floor(list.off / LEDGER_ROW), end: past === n ? n : Math.min(n, past + 2) });
  };
  list.layout = () => { made = null; calls = frame(v, cx); if (made) { kept = made; list.paint(); } };
  // px: down is more.
  list.wheel = (px) => {
    list.off = Math.max(0, list.off + px);
    const i = calls.findIndex((c) => c[0] === "id" && c[1] === "th-traj-listbox");
    calls.slice(i + 1, i + 16).find((c) => c[0] === "on_scroll_wheel").at(-1)({ delta: { x: 0, y: -px } }, cx);
  };
  list.settle = () => {
    for (let k = 0; k < 600; k++) {
      list.layout();
      cx.flush(20, 1);
      if (!v.ledgerJob && !list.ask && v.ledgerMemo) { list.layout(); return; }
    }
    throw new Error("the list never settled");
  };
  list.shows = (turn) => list.rows.some((r, j) => r?.kind === "trh" && r.turn === turn && j * LEDGER_ROW >= list.off && (j + 1) * LEDGER_ROW <= list.off + VIEW);
  return list;
}
// An Inspector on a session of TURNS turns, one turn's rows built a draw. split: beside its Chat.
async function inspector(split = false) {
  const { v, cx, s } = await scripted([]);
  add(s, 0, TURNS);
  s.loaded = true;
  cx.timers = [];
  Object.assign(v, { width: 700, paneW: 700, sel: null });
  v.enterTraj();
  Object.assign(v, { trajPane: split, tlistH: VIEW, ledgerMemo: null, ledgerJob: null, buildMax: () => -1 });
  return { v, cx, s, list: herdrList(v, cx) };
}
const wheelTo = (list, row) => { list.wheel(-list.off); list.wheel(row * LEDGER_ROW); list.settle(); };
const pickTurn = (v, n) => { v.tsel = `0:${n}`; v.tscrollTo = v.tsel; v.trajMoved(); };
const last = (s) => s.turns[s.turns.length - 1];
function letGo(v, s, n) {
  measure(s);
  const had = s.turns.length;
  while (had - s.turns.length < n) v.trimmedAll(s, trim(s, sessionBytes(s, 1) - 1, 1));
}
// The session's turns come in again, a part at a time, with a draw or two between.
function readAgain(s, list, during = () => {}) {
  let at = 0;
  for (const n of [10, 30, TURNS]) { add(s, at, n); s.version++; at = n; list.layout(); list.layout(); during(n); }
  s.loaded = true;
  s.version++;
  list.settle();
}

const topRow = (list) => list.rows[Math.floor(list.off / LEDGER_ROW)]?.key;

for (const split of [false, true]) for (const [how, fresh] of [["Retry", true], ["a replaced file", false]]) {
  const pane = split ? "beside its Chat" : "in the Chat's pane";
  const again = async (move, turns = TURNS) => {
    const { v, s, list } = await inspector(split);
    list.settle();
    move(v, list);
    const was = { top: topRow(list), sel: v.tsel, follow: v.tfollow };
    v.restart(s, fresh);
    // A file read by its bytes: more to come until the last part.
    if (!fresh) s.size = turns;
    list.layout();
    let at = 0;
    for (const n of [10, 30, turns]) {
      add(s, at, n);
      s.version++;
      at = n;
      if (!fresh) s.offset = n;
      if (n === turns) s.loaded = true;
      list.settle();
    }
    return { v, s, list, was };
  };
  test(`${how}, an Inspector ${pane}, its reader at the newest turn: the newest turn is in view`, async () => {
    const { s, list } = await again(() => {});
    expect(list.shows(last(s))).toBe(true);
  }, 20000);
  test(`${how}, an Inspector ${pane}, its reader wheeled up: the same row is at the top`, async () => {
    const { list, was } = await again((_v, list) => wheelTo(list, 100));
    expect(topRow(list)).toBe(was.top);
  }, 20000);
  test(`${how}, an Inspector ${pane}, an older turn selected, and one new turn came: the turn stays selected, in view, and the list follows no more than before`, async () => {
    const { v, s, list, was } = await again((v, list) => { pickTurn(v, 20); list.settle(); }, TURNS + 1);
    expect([was.sel, was.follow]).toEqual(["0:20", false]);
    expect([v.tsel, v.tfollow, list.shows(s.turns[19])]).toEqual(["0:20", false, true]);
  }, 20000);
}

test("a file replaced by a shorter one, its reader wheeled up to a turn it no longer has: the list shows its newest turn", async () => {
  const { v, s, list } = await inspector();
  list.settle();
  wheelTo(list, 200);
  v.restart(s);
  add(s, 0, 25);
  list.settle();
  expect(list.shows(last(s))).toBe(true);
  expect(v.tback).toBeNull();
}, 20000);
test("a file replaced and read in one go, with no empty list drawn: a reader who wheeled up keeps their row", async () => {
  const { v, s, list } = await inspector();
  list.settle();
  wheelTo(list, 100);
  const top = topRow(list);
  v.restart(s);
  add(s, 0, TURNS);
  list.settle();
  expect(topRow(list)).toBe(top);
}, 20000);

test("a reader who wheels while the session is read again keeps the row they went to", async () => {
  const { v, s, list } = await inspector();
  list.settle();
  v.restart(s, true);
  list.layout();
  let row = null;
  readAgain(s, list, (n) => {
    if (n !== 30) return;
    // Until the rows of the turns read so far are all there.
    for (let k = 0; k < 100 && (v.ledgerJob || list.rows.length < 100); k++) list.layout();
    list.wheel(-60 * LEDGER_ROW);
    list.layout();
    row = list.rows[Math.floor(list.off / LEDGER_ROW)];
  });
  const at = list.rows[Math.floor(list.off / LEDGER_ROW)];
  expect([at.turn === row.turn, list.shows(last(s))]).toEqual([true, false]);
}, 20000);

for (const [when, draws] of [["before the next draw", 0], ["while the rows are built again", 2]]) {
  test(`a reader at the newest turn whose wheel goes on down after a trim, ${when}: the newest turn is in view`, async () => {
    const { v, s, list } = await inspector();
    list.settle();
    letGo(v, s, 10);
    for (let k = 0; k < draws; k++) list.layout();
    list.wheel(3);
    list.settle();
    expect(list.shows(last(s))).toBe(true);
  }, 20000);
}
test("a reader at the newest turn who wheels up after a trim is not taken back to it", async () => {
  const { v, s, list } = await inspector();
  list.settle();
  letGo(v, s, 10);
  list.layout();
  list.wheel(-40 * LEDGER_ROW);
  list.settle();
  expect(list.shows(last(s))).toBe(false);
}, 20000);

for (const [when, before] of [
  ["at a turn picked with the keys", (v, list) => { list.settle(); pickTurn(v, 20); }],
  ["at the first build's end", (v, list) => { v.tsel = "0:20"; for (let k = 0; k < 600 && v.ledgerJob?.next !== 0; k++) list.layout(); }],
]) {
  test(`a draw Herdr stops as it asks for the selected row, ${when}: the next draw asks again`, async () => {
    const { v, s, list } = await inspector();
    before(v, list);
    const ask = v.tscroll.scroll_to_item;
    let stops = 0;
    v.tscroll.scroll_to_item = (...a) => { if (!stops++) throw STOP; ask(...a); };
    // Herdr's stop runs no catch: the render is left open.
    try { list.layout(); } catch (e) { if (e !== STOP) throw e; v.renderOpen = true; }
    expect(stops).toBe(1);
    list.paint();
    list.settle();
    expect(list.shows(s.turns[19])).toBe(true);
  }, 20000);
}
test("a reader who wheels after a draw Herdr stopped at its ask is not taken to the row asked for", async () => {
  const { v, list } = await inspector();
  list.settle();
  pickTurn(v, 20);
  const ask = v.tscroll.scroll_to_item;
  v.tscroll.scroll_to_item = () => { throw STOP; };
  try { list.layout(); } catch (e) { if (e !== STOP) throw e; v.renderOpen = true; }
  v.tscroll.scroll_to_item = ask;
  list.paint();
  list.wheel(-60 * LEDGER_ROW);
  const off = list.off;
  list.settle();
  expect(list.off).toBe(off);
}, 20000);
