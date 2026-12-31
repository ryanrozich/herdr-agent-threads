// bun test: a short Inspector list that opens at the newest turn shows that turn to its last row
// when it fits, not its heading in the middle with the reply under the edge. A turn with more rows
// than the list has room for keeps its heading in the middle. Made-up sessions only.
import { test, expect } from "bun:test";
import { apply } from "../mods/agent-threads/core/turns.js";
import * as ledger from "../mods/agent-threads/ledger.js";
import { frame, H, scripted, setup } from "./render-harness.js";

setup();

const { LEDGER_ROW } = ledger;

// The view's height, in rows: each test sets it.
let VIEW = 0;
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}` },
  { k: "d", ts: ts(i), ms: 1000 },
];
const add = (s, from, to) => { for (let i = from; i < to; i++) for (const e of turnOf(i)) apply(s, e); };

// What Herdr's list does with its place: the stand-in of traj-follow.test.js, which says where each
// part of it comes from.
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
  // Draws until the build is done and no scroll is waiting, with the timers each draw asks for.
  list.settle = () => {
    for (let k = 0; k < 600; k++) {
      list.layout();
      cx.flush(20, 1);
      if (!v.ledgerJob && !list.ask && v.ledgerMemo) { list.layout(); return; }
    }
    throw new Error("the list never settled");
  };
  list.shows = (f) => list.rows.some((r, j) => r && f(r) && j * LEDGER_ROW >= list.off && (j + 1) * LEDGER_ROW <= list.off + VIEW);
  return list;
}
// The Trajectory pane beside a Chat (props().view "trajectory"), one turn built a draw, before its
// first draw. turns: how many the session has then; loaded: whether it is read whole.
async function trajPane(turns, loaded = true) {
  const { v, cx, s } = await scripted([]);
  add(s, 0, turns);
  s.loaded = loaded;
  cx.timers = [];
  v.width = 700;
  v.paneW = 700;
  v.sel = null;
  v.enterTraj();
  v.trajPane = true;
  v.terminal = "t-traj";
  v.tsel = null;
  v.tscrollTo = null;
  v.tlistH = VIEW;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  return { v, cx, s, list: herdrList(v, cx) };
}
// The rows in view, whole, of the newest turn: "heading", and its kinds of row after it.
const seen = (s, list) => list.rows.filter((r, j) => r?.turn === s.turns.at(-1) && j * LEDGER_ROW >= list.off && (j + 1) * LEDGER_ROW <= list.off + VIEW).length;
const heading = (s, list) => list.shows((r) => r.kind === "trh" && r.turn === s.turns.at(-1));
const of = (s, list) => list.rows.filter((r) => r?.turn === s.turns.at(-1)).length;

test("a list of seven rows opens with the newest turn's heading and its last row in view", async () => {
  VIEW = 7 * LEDGER_ROW;
  const { s, list } = await trajPane(40);
  list.settle();
  expect(of(s, list)).toBe(5);
  expect(heading(s, list)).toBe(true);
  expect(seen(s, list)).toBe(5);
}, 20000);

test("the same with exactly the turn's rows of room, and part of a row more", async () => {
  for (const rows of [5, 5.4, 8.9]) {
    VIEW = rows * LEDGER_ROW;
    const { s, list } = await trajPane(40);
    list.settle();
    expect([rows, heading(s, list), seen(s, list)]).toEqual([rows, true, 5]);
  }
}, 40000);

test("a turn that comes in while the reader is at the newest is shown to its last row too", async () => {
  VIEW = 7 * LEDGER_ROW;
  const { s, list } = await trajPane(40);
  list.settle();
  add(s, 40, 41);
  s.version++;
  list.settle();
  expect(s.turns.length).toBe(41);
  expect(heading(s, list)).toBe(true);
  expect(seen(s, list)).toBe(5);
}, 20000);

test("a newest turn with more rows than there is room for keeps its heading in view", async () => {
  VIEW = 4 * LEDGER_ROW;
  const { s, list } = await trajPane(40);
  list.settle();
  expect(heading(s, list)).toBe(true);
}, 20000);

test("an older turn asked for is still shown in the middle", async () => {
  VIEW = 7 * LEDGER_ROW;
  const { v, s, list } = await trajPane(40);
  list.settle();
  const key = "0:39";
  v.tsel = key;
  v.tscrollTo = key;
  list.settle();
  const j = list.rows.findIndex((r) => r?.key === key);
  expect(s.turns.length).toBe(40);
  expect(list.off).toBe((j - 3) * LEDGER_ROW);
}, 20000);
