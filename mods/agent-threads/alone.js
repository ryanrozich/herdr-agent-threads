// A side pane (the Inspector, the Pinned column) in a row with no terminal in it: the Chat has a
// pane over or under it, so the split makes a row of the Chat and the side pane alone. Herdr takes
// a px size along the split a pane sits in, and a mod cannot read the tree. So the Chat's px goes
// after the split (splitKeep), when it is a width wherever the Chat sits, and what the new pane
// then measures says whether a terminal shares the row: with the Chat at its px a terminal leaves
// room, and with none there is nothing left. In such a row the side pane has a px and the Chat the
// rest by weight. As the last side pane closes the row goes, and Herdr gives the Chat the height
// the row had, whatever size the Chat had in it (seen on Herdr 0.1.21): nothing is sent then.
import { panes, run, setShared, shared } from "herdr";
import { PANE_FRAME } from "./shared.js";

const WIDTH_KEY = "threads.width";
// By terminal: the Chat's pane and the side panes (ids) open with it in a row with no terminal.
// Shared, so an update of the mod keeps it. The Chat's pane, because one that closes takes its side
// panes with it and leaves this behind: the terminal's next Chat may sit in another row.
const ALONE_KEY = "threads.sideAlone";
// A side pane this narrow, inside its frame, has no room beside the Chat's px: no terminal does.
const NO_ROOM = 8;
// How long the column waits for its first width before it is sized as if a terminal were there.
const FIRST_WIDTH = 1500;
// The column's second look: next to no width is certain once it stays so at a weight that would
// take a terminal's room, whose own weight may be in the hundreds after a drag.
const LOOK_WEIGHT = 1000;
const LOOK_MS = 400;
// How often, and for how long at most, a key pressed meanwhile waits for the widths just sent.
const KEY_LOOK = 50;
const KEY_WAIT = 1000;
// The narrowest side pane w leaves, and the widest Pinned column (main.js resizeColumn).
const SIDE_MIN = 200;
const PIN_MAX = 640;

// The split, then the px the target's Chat keeps through it (null: none). Both go in one turn of
// the script, so nothing is drawn between them.
export function splitKeep(split, chat, px) {
  run("pane.split", split);
  if (px != null) run("layout.resize", { id: chat, px });
}

export const noRest = (w) => Number.isFinite(w) && w <= NO_ROOM;

// The Pinned column just split off (a.made): its width, once its own first width says whether a
// terminal shares the row. a.stack: one under the other, so no px at all.
export function settleColumn(t, a, cx) {
  // Closed meanwhile: the ask ends, and the Chat, at a px until now, is weighed again.
  if (!panes().some((p) => p.pane === a.made)) { t.weighAt = Date.now() + 500; ended(t, a, cx); return; }
  const me = t.me();
  if (a.back) { run("pane.focus", { pane: a.back }); a.back = null; }
  const now = Date.now();
  const w = shared(WIDTH_KEY)?.[a.made];
  a.madeAt ??= now;
  if (!a.stack) {
    let wait = !Number.isFinite(w) && now - a.madeAt < FIRST_WIDTH;
    if (noRest(w)) {
      if (!a.lookAt) { a.lookAt = now; run("layout.resize", { id: a.made, weight: LOOK_WEIGHT }); }
      wait = now - a.lookAt < LOOK_MS;
    }
    if (wait) {
      if (cx?.timer && !t.columnTimer) { t.columnTimer = true; t.after(cx, 30, (cx) => {
        t.columnTimer = false;
        // Ended by a press with no timer of its own (splitBusy).
        if (t.splitAsk !== a) keptKeys(t, a, cx);
        else t.settleSplit(cx);
      }); }
      return;
    }
  }
  a.sent = me && noRest(w) ? a.want : a.px;
  ended(t, a, cx);
  if (a.stack) return;
  if (me && noRest(w)) {
    run("layout.resize", { id: a.made, px: a.want });
    fillRow(t, me.pane, a.made, cx);
    return;
  }
  if (me && a.chat != null) run("layout.resize", { id: me.pane, px: a.chat });
  run("layout.resize", { id: a.made, px: a.px });
  // Split off the Trajectory with the row's room known: the column onto a weight once it holds its
  // px, the Chat and the Trajectory held where they are. Its weights share the terminals' room and
  // its own: T, and what the Chat gave.
  const r = a.row;
  if (r && me) t.rowPlan = { probe: a.made, t: a.px, S: r.S, Rr: r.T + (r.m - r.chat), held: { [me.pane]: r.chat, [r.trajPane]: r.traj }, at: now };
}

// A key (t[name]) that sizes or splits the row, pressed while the column waits for its width: done
// once the column has it, once for each key. False when no column waits.
export function later(t, name) {
  const a = t.splitAsk;
  if (!a?.made || a.map) return false;
  (t.keptKeys ??= new Map()).set(name, t.dockAsk);
  return true;
}
function ended(t, a, cx) {
  t.splitAsk = null;
  keptKeys(t, a, cx);
}
// The keys kept meanwhile, once the panes report the widths they were sent (a.sent, the column's)
// and the Chat holds still. With the column gone the Chat may be alone in its column, where w's px
// would be a height: w is dropped then.
function keptKeys(t, a, cx) {
  if (!t.keptKeys || !cx?.timer) return;
  const from = Date.now();
  let was = null;
  const look = (cx) => {
    const w = shared(WIDTH_KEY) ?? {};
    const gone = !panes().some((p) => p.pane === a.made);
    const chat = w[t.me()?.pane];
    const still = chat === was && (gone || a.stack || Math.abs(w[a.made] + PANE_FRAME - a.sent) <= 2);
    was = chat;
    if ((t.splitAsk || !still) && Date.now() - from < KEY_WAIT) { t.after(cx, KEY_LOOK, look); return; }
    const keys = t.keptKeys ?? [];
    t.keptKeys = null;
    for (const [name, dock] of keys) {
      if (gone && name === "fitToReading") continue;
      t.dockAsk = dock;
      try { t[name](cx); } finally { t.dockAsk = null; }
    }
    cx.notify();
  };
  t.after(cx, KEY_LOOK, look);
}

// The Chat takes the rest of the row by weight, whatever the window does, beside the side pane id.
export function fillRow(t, chat, id, cx) {
  run("layout.resize", { id: chat, weight: 1 });
  keep(t, chat, (ids) => [...ids.filter((x) => x !== id), id], cx);
}

const record = (t) => shared(ALONE_KEY)?.[t.terminal];
export const aloneIn = (t, id) => Boolean(record(t)?.ids.includes(id));
export const fillsRow = (t, chat) => record(t)?.chat === chat;

// w in such a row: the Chat gets its reading width from the side pane beside it, as far as that one
// goes. That width is not one the reader chose for the side pane (not: main.js shareWidth). False
// elsewhere.
export function fitAlone(t, chat, px, cx) {
  const traj = t.trajRightOpen();
  const side = (traj ?? t.pinnedPaneOpen())?.pane;
  const w = shared(WIDTH_KEY) ?? {};
  if (!fillsRow(t, chat) || !aloneIn(t, side) || !(w[chat] + w[side] > 0)) return false;
  const both = Math.round(w[chat] + w[side]) + 2 * PANE_FRAME;
  const to = Math.min(traj ? Infinity : PIN_MAX, Math.max(SIDE_MIN, both - px));
  const key = traj ? "threads.trajWidth" : "threads.pinWidth";
  setShared(key, { ...(shared(key) ?? {}), not: to });
  run("layout.resize", { id: side, px: to });
  t.say(both - to === px ? `Threads at the reading width, ${px} px` : `Threads at ${both - to} px: the pane beside it goes no further`, "fold-horizontal", cx);
  return true;
}

// A side pane of such a row is gone, or no side pane any more (moved to the bottom of the tab):
// true, and its Chat is left as Herdr put it.
export function leftAlone(t, cx) {
  const rec = record(t);
  if (!rec || rec.chat !== t.me()?.pane) return false;
  const on = [t.trajRightOpen()?.pane, t.pinnedPaneOpen()?.pane];
  const gone = rec.ids.filter((x) => !on.includes(x));
  if (gone.length) keep(t, rec.chat, (ids) => ids.filter((x) => !gone.includes(x)), cx);
  return gone.length > 0;
}

// Written after the drawing pass: the poll that asks runs in one.
function keep(t, chat, next, cx) {
  const put = () => {
    const map = { ...(shared(ALONE_KEY) ?? {}) };
    const was = map[t.terminal];
    const ids = next(was?.chat === chat ? was.ids : []);
    if (ids.length) map[t.terminal] = { chat, ids };
    else delete map[t.terminal];
    setShared(ALONE_KEY, map);
  };
  if (cx?.timer) t.after(cx, 0, put);
  else put();
}
