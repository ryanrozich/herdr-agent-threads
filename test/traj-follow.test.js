// bun test: the Trajectory follows new turns on its own while its reader is at its newest, and stays
// where its reader scrolled up to when one comes in. A reader is at the newest while the end of
// its whole list was in view at a layout and they have not moved the list since (a wheel, a key,
// a click, or a turn picked in the Chat). The Chat's own move to a new turn as it follows is
// marked so (auto), and the Trajectory takes it only at its newest; a turn picked in the Chat is
// taken as before. Made-up sessions only; the list stand-in is the one in ledger-place.test.js.
import { test, expect } from "bun:test";
import * as budget from "../mods/agent-threads/budget.js";
import { turnId } from "../mods/agent-threads/core/ids.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import * as ledger from "../mods/agent-threads/ledger.js";
import { fixture, frame, H, keyEv, makeCx, scripted, settle, settleRows, setup, state, Threads, unsliced } from "./render-harness.js";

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
const newest = (s) => (r) => r.kind === "trh" && r.turn === s.turns[s.turns.length - 1];
const newestKey = (s) => `0:${s.turns.length}`;
// A new turn read in, as a read of the live session brings it.
const comeIn = (s) => { add(s, s.turns.length, s.turns.length + 1); s.version++; };
// What the Chat on the same terminal writes for its selected turn (syncSel): its follow's own move
// (auto), or a turn the reader picked there.
const fromChat = (v, key, at, auto) => {
  state.shared["threads.turnSel"] = { [v.terminal]: { key, id: turnId(v.current().turns, v.findTurn(key)), by: "chat-copy", at: Date.now() + at, pane: "chat", ...(auto ? { auto: true } : {}) } };
  v.syncSel();
};
// The pane at its newest: built, laid out at the list's end, the newest turn selected.
async function atNewest(turns = 40) {
  const p = await trajPane(turns);
  p.list.settle();
  expect(p.list.shows(newest(p.s))).toBe(true);
  return p;
}
// The reader scrolled up by wheel to row 60 of the list.
async function scrolledUp(turns = 40) {
  const p = await atNewest(turns);
  p.list.wheel(-p.list.off);
  p.list.wheel(60 * LEDGER_ROW);
  p.list.settle();
  expect(p.list.off).toBe(60 * LEDGER_ROW);
  expect(p.list.shows(newest(p.s))).toBe(false);
  return p;
}

// ---- (1) at its newest, the Trajectory follows on its own ----

test("at its newest with no Chat following, a new turn is shown and selected in the Trajectory", async () => {
  const { v, s, list } = await atNewest();
  delete state.shared["threads.turnSel"];
  comeIn(s);
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
  expect(v.tsel).toBe(newestKey(s));
  // Sent to the Chat as the follow's own move, which a Chat scrolled up leaves.
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), pane: "trajectory", auto: true });
  // And the next one, the list being at the newest still.
  comeIn(s);
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
  expect(v.tsel).toBe(newestKey(s));
}, 20000);

test("at its newest, with the Chat's follow selecting the new turn too, the Trajectory shows and selects it", async () => {
  const { v, s, list } = await atNewest();
  comeIn(s);
  fromChat(v, newestKey(s), 1000, true);
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
}, 20000);

test("scrolled up and back down to the list's end by wheel, the reader is at its newest again: a new turn is shown and selected", async () => {
  const { v, s, list } = await scrolledUp();
  list.wheel(400 * LEDGER_ROW);
  list.settle();
  comeIn(s);
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
}, 20000);

test("opened beside a following Chat, before its first layout, the Trajectory takes the Chat's newest turn", async () => {
  const { v, s, list } = await trajPane(40);
  fromChat(v, newestKey(s), 1000, true);
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
  // Taken, it is not sent back as the Trajectory's own.
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]?.by).toBe("chat-copy");
  // The Chat's next one before the first layout: taking the first left it at its newest.
  comeIn(s);
  fromChat(v, newestKey(s), 2000, true);
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("at its newest, a click on another row in view selects it, and it stays selected over the next draws", async () => {
  const { v, s, list } = await atNewest();
  const before = `0:${s.turns.length - 1}`;
  expect(list.shows((r) => r.kind === "trh" && r.key === before)).toBe(true);
  list.click(before);
  list.settle();
  list.settle();
  expect(v.tsel).toBe(before);
}, 20000);

test("with a filter that leaves a new turn no row, the list waits, and follows the next turn that has one", async () => {
  const { v, s, list } = await atNewest();
  // Calls alone: Input and Model off.
  v.ledgerFilter("input");
  v.ledgerFilter("model");
  list.settle();
  list.wheel(400 * LEDGER_ROW);
  list.settle();
  const sel = v.tsel;
  const off = list.off;
  // A turn with no call: no row with calls alone.
  const i = s.turns.length;
  for (const e of [{ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 }]) apply(s, e);
  s.version++;
  list.settle();
  expect([v.tsel, list.off]).toEqual([sel, off]);
  comeIn(s);
  list.settle();
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("a press on a step of the turn the Trajectory followed to is a pick: sent to the Chat again, unmarked", async () => {
  const { v, s, list } = await atNewest();
  comeIn(s);
  list.settle();
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), auto: true });
  const step = list.rows.find((r) => r?.kind === "tr" && r.turn === s.turns.at(-1));
  expect(list.shows((r) => r === step)).toBe(true);
  list.click(step.key);
  list.settle();
  expect(v.tsel).toBe(step.key);
  v.syncSel();
  const e = state.shared["threads.turnSel"]?.[v.terminal];
  expect(e?.key).toBe(newestKey(s));
  expect(e?.auto).toBeUndefined();
  // Sent once: the next poll sends nothing more.
  delete state.shared["threads.turnSel"];
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toBeUndefined();
}, 20000);

test("a press on the heading the Trajectory followed to is a pick: sent to the Chat again, unmarked", async () => {
  const { v, s, list } = await atNewest();
  comeIn(s);
  list.settle();
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), auto: true });
  list.click(newestKey(s));
  list.settle();
  expect(v.tsel).toBe(newestKey(s));
  v.syncSel();
  const e = state.shared["threads.turnSel"]?.[v.terminal];
  expect(e?.key).toBe(newestKey(s));
  expect(e?.auto).toBeUndefined();
}, 20000);

test("a key from the heading the Trajectory followed to onto its first step is a pick: sent to the Chat again, unmarked", async () => {
  const { v, s, list } = await atNewest();
  comeIn(s);
  list.settle();
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), auto: true });
  v.ledgerAction("lnext", null);
  list.settle();
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
  expect(v.tsel).not.toBe(newestKey(s));
  v.syncSel();
  const e = state.shared["threads.turnSel"]?.[v.terminal];
  expect(e?.key).toBe(newestKey(s));
  expect(e?.auto).toBeUndefined();
}, 20000);

test("at its newest, a new agent turn the Chat hides is followed too: the Trajectory lists it", async () => {
  const { v, s, list } = await atNewest();
  const i = s.turns.length;
  for (const e of [{ k: "p", o: "peer", ts: ts(i), t: `note ${i + 1}` }, { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) }, { k: "d", ts: ts(i), ms: 1000 }]) apply(s, e);
  s.version++;
  list.settle();
  expect(s.turns.at(-1).agent).toBe(true);
  expect(v.newestTurn()).not.toBe(newestKey(s));
  expect(v.turnOfRow(v.tsel)).toBe(newestKey(s));
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

test("at its newest, the running turn read again as another object (as OpenCode does) is no new turn: the reader's row stays selected", async () => {
  const { v, s, list } = await atNewest();
  const step = list.rows.find((r) => r?.kind === "tr" && r.turn === s.turns.at(-1));
  list.click(step.key);
  list.settle();
  expect(v.tsel).toBe(step.key);
  const t = s.turns.at(-1);
  s.turns[s.turns.length - 1] = { ...t, steps: [...(t.steps ?? [])] };
  s.version++;
  list.settle();
  expect(s.turns.at(-1)).not.toBe(t);
  expect(v.tsel).toBe(step.key);
}, 20000);

// ---- (2) scrolled up, the Trajectory stays put ----

test("scrolled up, a new turn with no Chat following leaves the view and the selection where they are", async () => {
  const { v, s, list } = await scrolledUp();
  const top = list.top0();
  const sel = v.tsel;
  comeIn(s);
  list.settle();
  expect([list.off, list.top0(), v.tsel]).toEqual([60 * LEDGER_ROW, top, sel]);
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

test("scrolled up, a new turn the Chat's follow selects leaves the Trajectory's view and selection where they are", async () => {
  const { v, s, list } = await scrolledUp();
  const top = list.top0();
  const sel = v.tsel;
  comeIn(s);
  fromChat(v, newestKey(s), 1000, true);
  list.settle();
  comeIn(s);
  fromChat(v, newestKey(s), 2000, true);
  list.settle();
  expect([list.off, list.top0(), v.tsel]).toEqual([60 * LEDGER_ROW, top, sel]);
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

test("scrolled up, a turn picked in the Chat still brings the Trajectory to it, and a new turn then leaves it there", async () => {
  const { v, s, list } = await scrolledUp();
  fromChat(v, "0:3", 1000, false);
  list.settle();
  expect(v.turnOfRow(v.tsel)).toBe("0:3");
  expect(list.shows((r) => r.kind === "trh" && r.turn === s.turns[2])).toBe(true);
  const off = list.off;
  comeIn(s);
  list.settle();
  expect([list.off, v.turnOfRow(v.tsel)]).toEqual([off, "0:3"]);
}, 20000);

test("at its newest, a turn picked in the Chat away from the end moves the list there, and a new turn then leaves it there", async () => {
  const { v, s, list } = await atNewest();
  fromChat(v, "0:5", 1000, false);
  list.settle();
  expect(v.turnOfRow(v.tsel)).toBe("0:5");
  const off = list.off;
  expect(list.shows(newest(s))).toBe(false);
  comeIn(s);
  list.settle();
  expect([list.off, v.turnOfRow(v.tsel)]).toEqual([off, "0:5"]);
}, 20000);

// The oldest n turns go, as the window's guard lets them go (as in ledger-place.test.js).
function letGo(v, s, n) {
  budget.measure(s);
  const had = s.turns.length;
  for (let i = 0; had - s.turns.length < n && i < 200; i++) {
    const k = budget.trim(s, budget.sessionBytes(s, 1) - 1, 1);
    if (k) v.trimmedAll(s, k);
  }
  expect(had - s.turns.length).toBe(n);
}

test("scrolled up, a trim builds the rows again from the newest turn on: that is not the reader at the newest, and a new turn then leaves the list", async () => {
  const { v, s, list } = await scrolledUp();
  const top = list.top0()?.turn;
  letGo(v, s, 3);
  list.layout();
  expect(v.ledgerShown?.partial).toBe(true);
  list.settle();
  expect(list.top0()?.turn).toBe(top);
  comeIn(s);
  list.settle();
  expect(list.top0()?.turn).toBe(top);
  expect(list.shows(newest(s))).toBe(false);
}, 20000);

test("at its newest, a restart reads the same turns in again: no new turn came, so the selection stays", async () => {
  const { v, s, list } = await atNewest();
  const before = `0:${s.turns.length - 1}`;
  list.click(before);
  list.settle();
  expect(v.tsel).toBe(before);
  const n = s.turns.length;
  v.restart(s);
  add(s, 0, n);
  s.loaded = true;
  s.version++;
  list.settle();
  expect(s.turns.length).toBe(n);
  expect(v.tsel).toBe(before);
}, 20000);

test("a trim moves the Trajectory's own follow with its turn: sent again under its new number, it is still the follow's move", async () => {
  const { v, s, list } = await atNewest();
  comeIn(s);
  list.settle();
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), auto: true });
  letGo(v, s, 3);
  list.settle();
  v.syncSel();
  expect(state.shared["threads.turnSel"]?.[v.terminal]).toMatchObject({ key: newestKey(s), pane: "trajectory", auto: true });
}, 20000);

test("at its newest, a trim with the reader on another row near the end leaves that row selected", async () => {
  const { v, s, list } = await atNewest();
  const before = `0:${s.turns.length - 1}`;
  list.click(before);
  list.settle();
  const turn = v.findTurn(before);
  letGo(v, s, 3);
  list.settle();
  expect(v.findTurn(v.tsel)).toBe(turn);
}, 20000);

test("opened while the session is read, at its newest: the selection does not move with each chunk, and the newest turn is in view once it is read", async () => {
  const { v, s, list } = await trajPane(5, false);
  list.settle();
  const sel = v.tsel;
  for (let n = 15; n <= 45; n += 10) {
    add(s, n - 10, n);
    s.version++;
    list.settle();
    expect(v.unread()).toBe(true);
    expect(v.tsel).toBe(sel);
  }
  s.loaded = true;
  s.version++;
  list.settle();
  expect(list.shows(newest(s))).toBe(true);
}, 20000);

// ---- the Chat's side ----

// A Chat on the made-up session, following at its newest, with its Trajectory pane open.
async function chatPane(turns = 10) {
  const { v, cx, s } = await scripted([]);
  add(s, 0, turns);
  s.version++;
  v.width = 700;
  v.paneW = 700;
  v.terminal = "t-chat";
  v.trajPaneOpen = () => ({ pane: "p-traj" });
  delete state.shared["threads.turnSel"];
  v.jumpLatest(true);
  settleRows(v, cx);
  v.jumpLatest(true);
  v.syncSel();
  return { v, cx, s };
}
const sent = (v) => state.shared["threads.turnSel"]?.[v.terminal];

test("the Chat's follow marks the new turn it selects as its own move (auto); End, a reader's key, does not", async () => {
  const { v, cx, s } = await chatPane();
  // Another pane's read brought the turn in (followShared), as a read of its own does.
  v.shareSeen = v.shareMark(s, true);
  comeIn(s);
  expect(v.followShared(cx)).toBe(true);
  settleRows(v, cx);
  expect([v.sel, v.follow]).toEqual([newestKey(s), true]);
  v.syncSel();
  expect(sent(v)).toMatchObject({ key: newestKey(s), pane: "chat", auto: true });
  // The reader picks an older turn, then End.
  v.sel = "0:2";
  v.follow = false;
  v.syncSel();
  expect(sent(v).key).toBe("0:2");
  expect(sent(v).auto).toBeUndefined();
  v.key(keyEv("end"), cx);
  expect([v.sel, v.follow]).toEqual([newestKey(s), true]);
  v.syncSel();
  expect(sent(v).key).toBe(newestKey(s));
  expect(sent(v).auto).toBeUndefined();
}, 20000);

test("a following Chat whose rows were still being built marks the newest turn the build's end selects as the follow's move (auto)", async () => {
  const { v, cx, s } = await chatPane();
  v.followNewest();
  // The build selectNewest found going (latestDue), which ends after the new turn came in.
  v.latestDue = { sel: v.sel };
  comeIn(s);
  v.rows();
  v.latestAfterBuild();
  settleRows(v, cx);
  expect([v.sel, v.follow]).toEqual([newestKey(s), true]);
  v.syncSel();
  expect(sent(v)).toMatchObject({ key: newestKey(s), pane: "chat", auto: true });
}, 20000);

test("a following Chat whose followed agent turn ends hidden selects the turn before it as the follow's move (auto)", async () => {
  const { v, cx, s } = await chatPane();
  v.shareSeen = v.shareMark(s, true);
  // A running agent turn (shown while it runs), followed.
  const i = s.turns.length;
  for (const e of [{ k: "p", o: "peer", ts: ts(i), t: `note ${i + 1}` }, { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) }]) apply(s, e);
  s.version++;
  expect(v.followShared(cx)).toBe(true);
  settleRows(v, cx);
  expect(v.sel).toBe(newestKey(s));
  v.syncSel();
  expect(sent(v)).toMatchObject({ key: newestKey(s), auto: true });
  // It ends with no reply: hidden, and the Chat goes back to the turn before it.
  apply(s, { k: "d", ts: ts(i), ms: 1000 });
  s.version++;
  v.shareSeen = v.shareMark(s, true);
  v.rows();
  settleRows(v, cx);
  expect([v.sel, v.follow]).toEqual([`0:${i}`, true]);
  v.syncSel();
  expect(sent(v)).toMatchObject({ key: `0:${i}`, pane: "chat", auto: true });
}, 20000);

test("a Chat scrolled up away from its newest leaves the Trajectory's own move to a new turn, and takes a turn picked there", async () => {
  const { v, cx, s } = await chatPane();
  v.sel = "0:4";
  v.follow = false;
  v.syncSel();
  comeIn(s);
  settleRows(v, cx);
  expect(v.chatShows(newestKey(s))).toBe(true);
  const at = Date.now();
  const id = (k) => turnId(v.current().turns, v.findTurn(k));
  state.shared["threads.turnSel"] = { [v.terminal]: { key: newestKey(s), id: id(newestKey(s)), by: "traj-copy", at: at + 1000, pane: "trajectory", auto: true } };
  v.syncSel();
  expect([v.sel, v.follow]).toEqual(["0:4", false]);
  state.shared["threads.turnSel"] = { [v.terminal]: { key: "0:7", id: id("0:7"), by: "traj-copy", at: at + 2000, pane: "trajectory" } };
  expect(v.syncSel()).toBe(true);
  expect(v.sel).toBe("0:7");
}, 20000);

// ---- the Chat's follow through its reads, each way a new turn reaches it ----

// The extractor's answers for a made-up session of n turns, 1000 bytes each (as in share.test.js).
function fakeReader(file, n) {
  H.extractHook = async (args) => {
    if (args[1] !== file) return null;
    const off = Number(args[2]);
    const a = Math.floor(off / 1000);
    const b = Math.min(n, Math.floor((off + Number(args[3])) / 1000));
    const lines = [{ k: "file", size: n * 1000 }, { k: "chunk", used: Math.max(0, b - a) * 1000 }];
    for (let i = a; i < b; i++) lines.push({ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 });
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
}
// A Chat on file, on terminal t4, its Trajectory pane open (trajPaneOpen, here by hand).
function openChat(file) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  v.trajPaneOpen = () => ({ pane: "p-traj" });
  return { v, cx };
}
// What the Chat sends for its selected turn, sent now.
const sends = (v) => { delete state.shared["threads.turnSel"]; v.selSent = null; v.syncSel(); return state.shared["threads.turnSel"]?.t4 ?? null; };

test("a Chat following its own read selects the new turn as the follow's move (auto)", async () => {
  const file = fixture("--only", "1");
  fakeReader(file, 30);
  const chat = openChat(file);
  await settle(chat.v);
  expect([chat.v.sel, chat.v.follow]).toEqual(["0:30", true]);
  fakeReader(file, 33);
  chat.v.read(chat.cx);
  await settle(chat.v);
  expect([chat.v.sel, chat.v.follow]).toEqual(["0:33", true]);
  expect(sends(chat.v)).toMatchObject({ key: "0:33", pane: "chat", auto: true });
}, 20000);

test("a Chat that joins a session another pane read, following, selects its newest as the follow's move (auto)", async () => {
  const file = fixture("--only", "1");
  fakeReader(file, 30);
  const first = openChat(file);
  await settle(first.v);
  const chat = openChat(file);
  await settle(chat.v);
  expect(chat.v.current()).toBe(first.v.current());
  chat.v.followShared(chat.cx);
  expect([chat.v.sel, chat.v.follow]).toEqual(["0:30", true]);
  expect(sends(chat.v)).toMatchObject({ key: "0:30", pane: "chat", auto: true });
}, 20000);

test("a Chat following another pane's read of its session selects the new turn as the follow's move (auto)", async () => {
  const file = fixture("--only", "1");
  fakeReader(file, 30);
  const reader = openChat(file);
  await settle(reader.v);
  const chat = openChat(file);
  await settle(chat.v);
  chat.v.followShared(chat.cx);
  fakeReader(file, 33);
  reader.v.read(reader.cx);
  await settle(reader.v);
  expect(chat.v.followShared(chat.cx)).toBe(true);
  await settle(chat.v);
  expect([chat.v.sel, chat.v.follow]).toEqual(["0:33", true]);
  expect(sends(chat.v)).toMatchObject({ key: "0:33", pane: "chat", auto: true });
}, 20000);
