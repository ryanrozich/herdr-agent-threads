// A side pane (the Inspector, the Pinned column) in a row with no terminal in it: the Chat has a
// pane over or under it, so the split makes a row of the Chat and the side pane alone. Herdr takes
// a px size along the split a pane sits in, and a mod cannot read the tree. So the Chat's px goes
// after the split (splitKeep), when it is a width wherever the Chat sits, and what the new pane
// then measures says whether a terminal shares the row: with the Chat at its px a terminal leaves
// room, and with none there is nothing left. In such a row the Chat gives the side pane its room
// and fills the rest by weight, and as the side pane closes Herdr gives the room back, so no px or
// weight is sent for the Chat, which in a column would be its height.
import { panes, run, setShared, shared } from "herdr";

const WIDTH_KEY = "threads.width";
// By terminal: the Chat's pane and the side panes (ids) open with it in a row with no terminal.
// Shared, so an update of the mod keeps it. The Chat's pane, because one that closes takes its side
// panes with it and leaves this behind: the terminal's next Chat may sit in another row.
const ALONE_KEY = "threads.sideAlone";
// A side pane this narrow, inside its frame, has no room beside the Chat's px: no terminal does.
const NO_ROOM = 8;
// How long the column waits for its first width before it is sized as if a terminal were there.
const FIRST_WIDTH = 600;

// The split, then the px the target's Chat keeps through it (null: none). Both go in one turn of
// the script, so nothing is drawn between them.
export function splitKeep(split, chat, px) {
  run("pane.split", split);
  if (px != null) run("layout.resize", { id: chat, px });
}

export const noRest = (w) => Number.isFinite(w) && w <= NO_ROOM;

// The Pinned column just split off: true while its first width is still to come (t looks again by
// itself). Then a.alone says whether a terminal is in the row.
export function columnWaits(t, a, id, cx) {
  if (a.stack) return false;
  const w = shared(WIDTH_KEY)?.[id];
  a.madeAt ??= Date.now();
  if (!Number.isFinite(w) && cx?.timer && Date.now() - a.madeAt < FIRST_WIDTH) {
    if (!t.columnTimer) { t.columnTimer = true; t.after(cx, 30, (cx) => { t.columnTimer = false; t.settleSplit(cx); }); }
    return true;
  }
  a.alone = noRest(w);
  return false;
}

// The rest of the row by weight, whatever the window does.
export const restOfRow = (chat) => run("layout.resize", { id: chat, weight: 1 });

// The side pane id has its px: the Chat takes the rest.
export function fillRow(t, chat, id, cx) {
  restOfRow(chat);
  keep(t, chat, (ids) => [...ids.filter((x) => x !== id), id], cx);
}

export const aloneIn = (t, id) => Boolean(shared(ALONE_KEY)?.[t.terminal]?.ids.includes(id));

// A side pane of such a row is gone: true once, and its Chat is left as Herdr put it.
export function leftAlone(t, cx) {
  const open = (id) => panes().some((p) => p.pane === id);
  const rec = shared(ALONE_KEY)?.[t.terminal];
  if (!rec || rec.chat !== t.me()?.pane || rec.ids.every(open)) return false;
  keep(t, rec.chat, (ids) => ids.filter(open), cx);
  return true;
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
