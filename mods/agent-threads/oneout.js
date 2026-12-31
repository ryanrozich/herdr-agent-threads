// One request at a time for a thing (a session's older turns, endwin.js; its older rows,
// ledgerfeed.js), and what is done when the one under way is lost.
//
// Herdr ends work that went on too long without a break, and the work of a pane that closes,
// without a word: no catch or finally of it comes. A mark that says "one is out" then stayed for
// good, no other was asked for, and the Chat let none of its turns go (letGo waits for the rows).
// So a request says who asks and when it last gave a sign, and one that is lost is not under way.
import { REOPEN_STALL } from "./budget.js";

// Between two replies the work is done in one go, which Herdr stops after about 50 ms. A reply may
// take as long as a pane's own call to another machine has. Work that Herdr stops each time is begun
// again more and more seldom: the first limit doubles with each one lost in a row, WORK_TIMES times at most.
export const WORK_LOST_MS = 5000;
const WORK_TIMES = 5;
export const ASK_LOST_MS = REOPEN_STALL;
// How often a lost one makes the next ask for half as much, at most, and how many must end after that
// for the next to ask for more again.
export const LOST_MOST = 4;
export const GOOD_ENDS = 8;

// What is known of each thing's requests, kept here and not on the thing, whose fields are its own.
// by: the one begun last, until it ends: who asked (pane), when it last gave a sign (at), how many
// replies it waits for (asks), and how long its work may be silent (room). lost: how many were lost
// whose pane was still there, LOST_MOST at most, one less after GOOD_ENDS that end (good counts
// them). again: how many were lost in a row.
const NOTES = new WeakMap();
export function noteOf(o) {
  let n = NOTES.get(o);
  if (!n) NOTES.set(o, (n = { by: null, lost: 0, again: 0, good: 0 }));
  return n;
}

// Whether o has a request under way that is not lost. o.out: one was begun and has not ended.
export function isOut(o) {
  if (!o?.out) return false;
  const { by } = noteOf(o);
  if (!by) return true;
  return !by.pane?.forgotten && Date.now() - by.at <= (by.asks > 0 ? ASK_LOST_MS : by.room);
}
// Begins one for o with the pane's calls io. Returns io with a sign of life at each call that
// waits (waits: their names) and at each live(), which is false once another has taken its place,
// and end(), which says whether it was still this one's to end.
export function goOut(o, io, waits) {
  const note = noteOf(o);
  if (o.out && !note.by?.pane?.forgotten) {
    note.lost = Math.min(LOST_MOST, note.lost + 1);
    note.again++;
    note.good = 0;
  }
  const by = { pane: io.pane ?? null, at: Date.now(), asks: 0, room: WORK_LOST_MS * 2 ** Math.min(note.again, WORK_TIMES) };
  o.out = true;
  note.by = by;
  const mine = () => note.by === by;
  const own = { ...io, live: () => { by.at = Date.now(); return mine() && io.live(); } };
  for (const name of waits) {
    if (!io[name]) continue;
    own[name] = async (...a) => {
      by.asks++;
      by.at = Date.now();
      try { return await io[name](...a); } finally { by.asks--; by.at = Date.now(); }
    };
  }
  const end = () => {
    if (!mine()) return false;
    o.out = false;
    note.by = null;
    note.again = 0;
    if (note.lost && ++note.good >= GOOD_ENDS) { note.lost--; note.good = 0; }
    return true;
  };
  return { io: own, end };
}
