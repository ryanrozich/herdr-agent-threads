// One request at a time for a thing (a session's older turns, endwin.js; its older rows,
// ledgerfeed.js), and what is done when the one under way is lost.
//
// Herdr ends work that went on too long without a break, and the work of a pane that closes,
// without a word: no catch or finally of it comes. A mark that says "one is out" then stayed for
// good, no other was asked for, and the Chat let none of its turns go (letGo waits for the rows).
// So a request says who asks and when it last gave a sign, and one that is lost is not under way.
import { REOPEN_STALL } from "./budget.js";

// Between two replies the work is done in one go, which Herdr stops after about 50 ms. A reply may
// take as long as a pane's own call to another machine has.
export const WORK_LOST_MS = 5000;
export const ASK_LOST_MS = REOPEN_STALL;

// Whether o has a request under way that is not lost. o.out: one was begun and has not ended.
// o.sign: who asked (pane), when it last gave a sign (at), and how many replies it waits for (asks).
export function isOut(o) {
  if (!o?.out) return false;
  const by = o.sign;
  if (!by) return true;
  return !by.pane?.forgotten && Date.now() - by.at <= (by.asks > 0 ? ASK_LOST_MS : WORK_LOST_MS);
}
// Begins one for o with the pane's calls io. Returns io with a sign of life at each call that
// waits (waits: their names) and a live() that is false once another has taken its place, and
// end(), which says whether it was still this one's to end.
export function goOut(o, io, waits) {
  const by = { pane: io.pane ?? null, at: Date.now(), asks: 0 };
  o.out = true;
  o.sign = by;
  const mine = () => o.sign === by;
  const own = { ...io, live: () => mine() && io.live() };
  for (const name of waits) {
    if (!io[name]) continue;
    own[name] = async (...a) => {
      by.asks++;
      by.at = Date.now();
      try { return await io[name](...a); } finally { by.asks--; by.at = Date.now(); }
    };
  }
  return { io: own, end: () => { if (!mine()) return false; o.out = false; o.sign = null; return true; } };
}
