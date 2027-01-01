// agent-threads: the reader's place in the Chat over an update of the mod. Herdr evaluates the new
// module beside the old one and then puts new copies in the panes' places. Before the new module empties
// the old copies (budget.js releaseOlder), a Chat's place is taken as for a dock move (dock.js keepState)
// and kept in the window's registry, where the copy that comes for its terminal finds it (restoreKeep).
// It stays there after that: Herdr often replaces the new copies again within half a second, and says
// nothing to the ones that go.
import { droppedOf, windowState } from "./budget.js";
import { leaveReach, reachPlace } from "./endwin.js";
import { landingDue } from "./landdue.js";
import { TALL_TOP, TOP_BAND } from "./shared.js";

// How long a place waits for the copy that takes it. Longer, a Chat opened anew would go there.
const OVER_FRESH_MS = 10000;
const places = () => (windowState().places ??= new Map());
// The Inspector of a terminal has a place of its own beside its Chat's.
const sideOf = (terminal) => `${terminal}|side`;
const fresh = (key, now) => (places().get(key) ?? []).filter((x) => now - x.at < OVER_FRESH_MS);

// How long after it went there, and after its scroll was taken, a place is still on its way.
const LANDING_MS = 3000;
const BUSY_MS = 500; // main.js scrollBusyUntil, from when the pane took a scroll of its own
// The place pane p was given and has not come to yet, or null. None once its reader moved, or chose another turn.
function waiting(p, now) {
  const moves = p.readerMoves ?? 0;
  if (p.keepBack) return p.keepFrom == null || p.keepFrom.moves === moves ? p.keepBack : null;
  if (p.keepPlace) return p.keepPlace.was ?? null;
  // Its list can still be laid out at its end, so what it shows is not its place yet. In a long session
  // that lasts: its scroll waits for the text of the rows it lands on, seconds after a stopped draw.
  const went = p.keepWent;
  if (!went || went.moves !== moves || went.sel !== p.sel) return null;
  const coming = (p.landN ?? 0) === went.landN ? Boolean(p.scrollTo) : landingDue(p) || now - ((p.scrollBusyUntil ?? 0) - BUSY_MS) < LANDING_MS;
  return now - went.at < LANDING_MS || coming ? went.was : null;
}
// An update replaces pane p. One that has not come to its place yet (it was replaced itself, while it
// opened) hands that place on, from now on; one from a dock move without its height, which was another pane's. One whose turns have no numbers yet has none to give.
// A copy of 1.5.0 or older names no height itself: it is read from the list it laid out, or the Chat would
// go to the turn before its reader's, whose last line is still under the header.
export function keepOver(p, now = Date.now()) {
  if (!p?.terminal || p.forgotten || p.pinnedPane) return;
  if (p.trajPane) { const view = p.sideView?.(now); if (view || p.tmoves) put(sideOf(p.terminal), p, view && { ...view, over: true }, now); return; }
  const own = p.sessions?.length && p.sessions.every((s) => s.loaded && !s.endTail);
  const given = waiting(p, now), k = given ?? (own ? { anchor: anchorOf(p), ...p.keepState() } : null);
  if (!k && !p.readerMoves) return;
  put(p.terminal, p, k ? { ...k, over: true, anchor: given && !given.over ? null : k.anchor } : null, now);
}
function put(key, p, k, now) {
  const pane = p.mem?.pane ?? k?.pane ?? null;
  const rest = fresh(key, now).filter((x) => x.pane !== pane);
  places().set(key, k ? [...rest, { ...k, pane, at: now }] : rest);
}
// The place for the new Chat of a terminal. A new copy does not know its pane yet: with two Chats on the
// terminal none is taken, or one of them would go to the other's.
export function placeOver(terminal, now = Date.now(), side = false) {
  const all = fresh(side ? sideOf(terminal) : terminal, now);
  return new Set(all.map((x) => x.pane).filter(Boolean)).size > 1 ? null : all.at(-1) ?? null;
}

// The first item of the list with its top clear of the floating header, or where a jump puts a tall turn, and how far down it is ({ key, y }), as
// Herdr laid the list out last. null: none on the screen, as in the middle of a long one.
export function anchorOf(p) {
  const [rows, pre, [from, to]] = [p.rowsMemo ?? [], p.preArr, p.viewRange ?? [0, 0]];
  if (pre?.length !== rows.length + 1) return null;
  // A turn whose top is under the header, taller than the pane: the one before it shows only in that strip.
  let under = null;
  for (let i = from; i < Math.min(to, rows.length); i++) {
    const y = Math.round(pre[i] - (p.listOff ?? 0));
    // An item that comes along with the one before it (main.js landTop) is not landed on by itself.
    const led = (rows[i - 1]?.kind === "wtop" || rows[i - 1]?.kind === "afold") && rows[i - 1].turnKey === rows[i].key;
    if (led || y <= 0 || !/(^|:)\d+:-?\d+(?=:|$)/.test(rows[i].key)) continue;
    if (y >= TALL_TOP) return y < (p.listH || Infinity) ? { key: rows[i].key, y } : under;
    under = { key: rows[i].key, y: TOP_BAND };
  }
  return under;
}
// A key's session in pane p and its turn's number in the whole session, as the pane that kept it counted.
// A turn held apart, before the ones the pane holds, has 0 or less in its key (core/held.js).
function turnOf(p, k, key) {
  const m = typeof key === "string" ? /(?:^|:)(\d+):(-?\d+)(?=:|$)/.exec(key) : null;
  const was = m && k.sessions?.[Number(m[1])];
  const s = was?.id == null ? null : p.sessions.find((x) => x.id === was.id);
  return s ? { s, n: Number(m[2]) + (was.dropped ?? 0) } : null;
}
// How long a Chat waits for its place: turns that come later would move a reader who has settled at the end.
const WAIT_MS = 30000;
// What place k of pane p can do now, as placeState, "gone" too once its reader moved or it waited too long.
export function placeStep(p, k, now = Date.now()) {
  const from = (p.keepFrom ??= { at: now, moves: p.readerMoves ?? 0 });
  // Nothing is asked for in a hidden window, or while the list opens: that time does not count.
  if (p.resting || p.openActive()) from.at = now;
  const state = from.moves === (p.readerMoves ?? 0) ? placeState(p, k) : "gone";
  if (state === "wait" && now - from.at < WAIT_MS) return "wait";
  p.keepFrom = p.keepAsked = null;
  leaveReach(p);
  return state === "now" ? state : "gone";
}
// Whether pane p can go to place k now: "wait" while the turns it shows have no numbers (a long session's
// tail, endwin.js endTail) or the place's turns are loading back, "gone" when k has numbers of a tail that
// is no longer shown, else "now" (with what is held, when no more comes).
function placeState(p, k) {
  // The terminal went on in another session since (a /clear): the Chat is at that one's end.
  if (Array.isArray(k.sessions) && k.sessions.length && (k.sessions.at(-1)?.id ?? null) !== (p.current()?.id ?? null)) return "gone";
  for (const was of Array.isArray(k.sessions) ? k.sessions : []) {
    const s = p.sessions.find((x) => x.id === was.id);
    if (!s || (was.tail ?? null) === (s.endTail?.size ?? null)) continue;
    return was.tail == null ? "wait" : "gone";
  }
  const sel = k.follow ? null : turnOf(p, k, k.sel);
  if (!sel) return "now";
  const top = turnOf(p, k, k.topKey);
  const first = top?.s === sel.s ? Math.min(sel.n, top.n) : sel.n;
  if (first > droppedOf(sel.s)) return "now";
  // Not while the list opens: it stands at its end until then, where turns loaded back are let go again.
  return p.openActive() || reachPlace(p, sel.s, first) ? "wait" : "now";
}
