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
// So many that end after one was lost, and the next asks for more again (lost goes down by one).
export const GOOD_ENDS = 8;
export const ASK_LOST_MS = REOPEN_STALL;

// Whether o has a request under way that is not lost. o.out: one was begun and has not ended.
// o.sign: who asked (pane), when it last gave a sign (at), how many replies it waits for (asks), and
// how long its work may be silent (room).
export function isOut(o) {
  if (!o?.out) return false;
  const by = o.sign;
  if (!by) return true;
  return !by.pane?.forgotten && Date.now() - by.at <= (by.asks > 0 ? ASK_LOST_MS : by.room);
}
// Begins one for o with the pane's calls io. Returns io with a sign of life at each call that
// waits (waits: their names) and at each live(), which is false once another has taken its place,
// and end(), which says whether it was still this one's to end. o.lost counts the ones lost whose
// pane was still there (its caller asks for less then), o.again the ones of them in a row.
export function goOut(o, io, waits) {
  if (o.out && !o.sign?.pane?.forgotten) {
    o.lost = (o.lost ?? 0) + 1;
    o.again = (o.again ?? 0) + 1;
    o.good = 0;
  }
  const by = { pane: io.pane ?? null, at: Date.now(), asks: 0, room: WORK_LOST_MS * 2 ** Math.min(o.again ?? 0, WORK_TIMES) };
  o.out = true;
  o.sign = by;
  const mine = () => o.sign === by;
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
    Object.assign(o, { out: false, sign: null, again: 0, good: o.lost ? (o.good ?? 0) + 1 : 0 });
    if (o.good >= GOOD_ENDS) { o.lost--; o.good = 0; }
    return true;
  };
  return { io: own, end };
}
