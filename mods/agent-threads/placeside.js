// agent-threads: the Inspector's side of an update of the mod (place.js): the row its reader picked, where
// they scrolled, the filters, the detail and whether it follows. A row is kept by its session and its turn's
// number in the whole session, so it is found again whether the new pane holds that turn or lists it from
// its server (ledgerfeed.js).
import { droppedOf } from "./budget.js";
import { canPage, reach, unreach, winOf } from "./endwin.js";
import { LEDGER_ROW } from "./ledger.js";
import { heldKey, isOld, oldKey, oldParts } from "./ledgerfeed.js";

// How long a new Inspector waits for the session of its place, and how long a place it went to counts as
// on its way. After the first it stays at its newest turn.
const WAIT_MS = 30000;
const LANDING_MS = 3000;
const ROW = /^(?:(\d+):(\d+)|tr:(\d+):(\d+):(.+))$/;
const moves = (p) => p.tmoves ?? 0;

// Row key of pane p as { id, n, i }: its session, its turn's number in it, and its step. null for any other row,
// and for one of a session whose turns are not counted yet.
function wholeKey(p, key) {
  const m = typeof key === "string" ? ROW.exec(key) : null;
  const at = m ? { si: Number(m[1] ?? m[3]), n: Number(m[2] ?? m[4]), i: m[5] } : oldParts(key);
  const s = at && p.sessions[at.si];
  return s?.id == null || !s.loaded || s.endTail ? null : { id: s.id, n: at.n + (m ? droppedOf(s) : 0), i: at.i ?? null };
}
const same = (a, b) => a?.id === b?.id && a?.n === b?.n && a?.i === b?.i;
// The key pane p has for it now, or null.
function ownKey(p, row) {
  const si = row ? p.sessions.findIndex((s) => s.id === row.id) : -1;
  if (si < 0 || row.n > droppedOf(p.sessions[si]) + p.sessions[si].turns.length) return null;
  return heldKey(oldKey(si, row.n, row.i), droppedOf(p.sessions[si]));
}
// The row in the middle of the list, which brings the same rows on the screen when it is asked for there;
// null for a list its reader did not move, or whose middle is no turn's row.
function middle(p) {
  const rows = p.tmoved ? p.ledgerShown?.shown ?? [] : [];
  const top = p.tend ? rows.length : rows.findIndex((r) => r.key === p.ttop);
  if (top < 0) return null;
  // The next turn's row, where a divider between two sessions is in the middle.
  for (let j = Math.min(rows.length - 1, top + Math.ceil((p.tlistH ?? 0) / LEDGER_ROW / 2 - 0.5)); j < rows.length; j++) {
    const at = wholeKey(p, rows[j]?.key);
    if (at) return at;
  }
  return null;
}

// The place Inspector p was given and has not shown yet, or null. None once its reader moved.
function waiting(p, now) {
  if (p.dockSaw?.over) return moves(p) ? null : p.dockSaw;
  const went = p.viewWent;
  if (!went || went.moves !== moves(p) || !same(wholeKey(p, p.tsel), went.was.row)) return null;
  return !went.landed || now - went.at < LANDING_MS || p.tback || p.tscrollTo != null || p.ledgerJob ? went.was : null;
}
// What Inspector p shows, for the one that comes after an update; null when it knows no session yet.
export function viewOf(p, now) {
  // The pane has these from the start, and changes to them count as no move of the list.
  const own = { filter: { ...p.tfilter }, detail: p.tdetail ?? null, tab: p.dtab, tabs: p.dtabs };
  const given = waiting(p, now);
  if (given) return { ...given, ...own };
  // A session before the current one can stay half read (a /clear while it loaded).
  const s = p.current();
  if (!s?.loaded || s.endTail) return null;
  return {
    ...own,
    row: wholeKey(p, p.tsel), auto: p.tsel != null && p.tselAuto === p.tsel, newest: wholeKey(p, p.tnewest), follow: p.tfollow !== false, moved: Boolean(p.tmoved),
    mid: middle(p),
  };
}
// New Inspector p takes it (dock.js restoreKeep). What the Chat picked before the update is old.
export function takeSide(p, k) {
  p.dockSaw = k;
  p.selSeenAt = k.at;
  p.tfilter = { ...p.tfilter, ...k.filter };
  p.tdetail = k.detail;
  if (k.tab) p.dtab = k.tab;
  if (k.tabs) p.dtabs = k.tabs;
}
// It goes to its row once it knows its session (dock.js dockSeat). true while it waits. picked: when the reader
// last picked a turn in the Chat, which goes over it.
export function seatSide(p, picked, now = Date.now()) {
  const k = p.dockSaw;
  if (p.viewFrom == null || p.resting) p.viewFrom = now;
  const s = p.sessions.find((x) => x.id === k.row?.id);
  const read = s ? s.loaded && !s.endTail : p.current()?.loaded;
  const on = !moves(p) && !(picked > k.at) && k.row && !(k.follow && k.auto);
  let row = on && read ? ownKey(p, k.row) : null;
  // A turn that is not held is loaded back, for the detail as after a pick, unless a pane is loading turns back
  // already. Its row is listed until then, but not from a server that has no rows to give (ledgerfeed.js): then the
  // pane goes there once the turn is held, and nowhere when it does not come (no room for it, or too late).
  const caps = isOld(row) ? p.endOpts(s).caps : null;
  const back = canPage(s, caps);
  const listed = !isOld(row) || p.fedBy(s);
  if (back && !winOf(s).floor && !p.viewAsked) p.viewAsked = reach(s, k.row.n, { row: true }, p);
  // What its server can do is not known while the link to it is made anew.
  if (on && (!read || (!listed && (winOf(s).floor || (s.srv && !caps)))) && now - p.viewFrom < WAIT_MS) return true;
  if (!listed) {
    row = null;
    if (winOf(s).by === p) unreach(s);
  }
  if (row != null) {
    p.tsel = row;
    p.tselAuto = k.auto ? row : null;
    p.tnewest = ownKey(p, k.newest) ?? p.tnewest ?? null;
    p.tfollow = k.follow;
    p.tmoved = k.moved;
    p.viewWent = { was: k, moves: moves(p), at: now, sent: false, landed: false };
  }
  p.dockSaw = p.viewFrom = p.viewAsked = null;
  return false;
}
// Its list goes where it was once it has that row (trajview.js ledgerList): after quick updates it can have none
// for some seconds, and a row asked for in an empty list is let go.
export function landSide(p, rows) {
  const went = p.viewWent;
  if (!went || went.landed || !rows.length) return;
  const mid = ownKey(p, went.was.mid);
  const listed = (key) => (key != null && p.ledgerAt(rows, key) >= 0 ? key : null);
  // The row in the middle can be gone for good, its turn undone: then the one they had picked.
  const key = listed(mid) ?? (mid == null || !p.ledgerShown?.partial ? listed(ownKey(p, went.was.row)) : null);
  const gone = went.moves !== moves(p) || !same(wholeKey(p, p.tsel), went.was.row);
  if (!gone && key != null) p.tscrollTo = key;
  else if (!gone && p.ledgerShown?.partial) return;
  went.landed = true;
}
// The turn a pane went back to is no pick: noted as sent (main.js syncSel), or it would take the other pane
// off its own place. true while it cannot be noted yet.
export function noteSent(p, key, auto) {
  const id = key ? p.selIdOf(key) : null;
  if (id) p.selSent = p.sentAs(key, id, auto);
  return !id;
}
export function sideDue(p) {
  const went = p.viewWent;
  if (!went || went.sent) return false;
  if (same(wholeKey(p, p.tsel), went.was.row) && noteSent(p, p.turnOfRow(p.tsel), p.tselAuto === p.tsel)) return true;
  went.sent = true;
  return false;
}
