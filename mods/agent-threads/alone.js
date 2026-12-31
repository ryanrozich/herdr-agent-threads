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
// How often a key kept meanwhile looks for the widths just sent, and for how long at most.
const KEY_LOOK = 50;
const KEY_WAIT = 1000;
// The side pane that opened last: { id, px (what it was sent, null before that), at }. For the pane itself,
// which does not see the Chat's ask. One for the window, not kept over an update.
let opening = null;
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
  if (!panes().some((p) => p.pane === a.made)) { t.splitAsk = null; t.sized = { made: a.made }; t.weighAt = Date.now() + 500; return; }
  const me = t.me();
  if (a.back) { run("pane.focus", { pane: a.back }); a.back = null; }
  const now = Date.now();
  const w = shared(WIDTH_KEY)?.[a.made];
  if (!a.madeAt) opening = { id: a.made, px: null, at: (a.madeAt = now) };
  if (!a.stack) {
    let wait = !Number.isFinite(w) && now - a.madeAt < FIRST_WIDTH;
    if (noRest(w)) {
      if (!a.lookAt) { a.lookAt = now; run("layout.resize", { id: a.made, weight: LOOK_WEIGHT }); }
      wait = now - a.lookAt < LOOK_MS;
    }
    if (wait) {
      if (cx?.timer && !t.columnTimer) { t.columnTimer = true; t.after(cx, 30, (cx) => { t.columnTimer = false; t.settleSplit(cx); }); }
      return;
    }
  }
  t.splitAsk = null;
  if (a.stack) return;
  const alone = me && noRest(w);
  sized(t, a.made, alone ? a.want : a.px, me?.pane, alone || (a.chat != null && Math.abs(shared(WIDTH_KEY)?.[me?.pane] + PANE_FRAME - a.chat) > 2));
  if (alone) {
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

// The side pane made was just sent px. moves: that changes the Chat's width too.
export function sized(t, made, px, chat, moves) {
  t.sized = { made, px, chat, at: Date.now(), was: moves ? shared(WIDTH_KEY)?.[chat] : null };
  opening = { id: made, px, at: Date.now() };
}
const closed = (a) => !panes().some((p) => p.pane === a.made);
// Whether both panes report what they were sent: a width read before that is an old one.
function inPlace(a) {
  const w = shared(WIDTH_KEY) ?? {};
  return a.done ||= closed(a) || (Math.abs(w[a.made] + PANE_FRAME - a.px) <= 2 && !(a.was != null && w[a.chat] === a.was));
}
const waits = (a) => Boolean(a) && Date.now() - a.at < KEY_WAIT && !inPlace(a);

// A key (t[name]) that sizes or splits the row, pressed from v's press until the column is in place,
// or before the size sent last is: kept, and done after that, once for each key. False when there is
// nothing to wait for.
export function later(t, name, cx) {
  if (!cx?.timer || t.kept?.runs || t.splitAsk?.map) return false;
  if (!t.splitAsk && !t.kept && !waits(t.sized)) return false;
  if (!t.kept) watchKeys(t, t.kept = { keys: new Map(), runs: false }, cx);
  t.kept.keys.set(name, t.dockAsk);
  return true;
}
// One key at a time: the next one reads the widths the last one left.
function watchKeys(t, kept, cx) {
  const { keys } = kept;
  let from = null;
  let was = null;
  const look = (cx) => {
    // An ask has a limit of its own (until). The Inspector's beside a terminal is not waited for, as a
    // key pressed during it is not: w leaves that terminal more than after it.
    if (t.splitAsk && !(t.splitAsk.map && !fillsRow(t, t.me()?.pane))) { t.sized = from = was = null; t.after(cx, KEY_LOOK, look); return; }
    from ??= Date.now();
    const chat = shared(WIDTH_KEY)?.[t.me()?.pane];
    if (Date.now() - from < KEY_WAIT && (chat !== was || (t.sized && !inPlace(t.sized)))) { was = chat; t.after(cx, KEY_LOOK, look); return; }
    const [name, dock] = keys.entries().next().value;
    keys.delete(name);
    from = was = null;
    if (keys.size) t.after(cx, KEY_LOOK, look);
    else t.kept = null;
    // With the column gone the Chat may be alone in its column, where w's px would be a height.
    if (name === "fitToReading" && t.sized && closed(t.sized)) return;
    t.dockAsk = dock;
    kept.runs = true;
    try { t[name](cx); } finally { t.dockAsk = null; kept.runs = false; }
    cx.notify();
  };
  t.after(cx, KEY_LOOK, look);
}

// - and = while the side pane id opens: true, and the step is done once it has the width it was sent.
// The ones before are the split's, which a step would keep as the width the reader chose. For the
// column what the Chat sent it says so (opening), for an Inspector with no width yet its ask in the
// Chat, and in the Inspector itself its age.
export function stepLater(t, id, d, cx) {
  const w = shared(WIDTH_KEY)?.[id];
  const o = opening?.id === id ? opening : null;
  const comes = o && (o.px ? Date.now() - o.at < KEY_WAIT && !(Math.abs(w + PANE_FRAME - o.px) <= 2) : Date.now() - o.at < FIRST_WIDTH + LOOK_MS);
  const opens = cx?.timer && (comes || (noRest(w) && (t.pinnedPane || t.trajPane ? Date.now() - (t.firstSizeAt ?? 0) < FIRST_WIDTH : t.splitAsk?.made === id)));
  if (opens) t.after(cx, KEY_LOOK, (cx) => t.resizeColumn(d, cx));
  // The step writes both widths itself: nothing sent before it is waited for.
  else {
    t.sized = null;
    if (o) opening = null;
  }
  return Boolean(opens);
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
  sized(t, side, to, chat, Math.abs(w[side] + PANE_FRAME - to) > 2);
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
