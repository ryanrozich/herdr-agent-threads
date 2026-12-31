// A question one pane asks for all panes of the window (what a machine is, and whether its session server answers, main.js
// machineOf; starting one there, startServer), and what is done when its answer never comes.
//
// Herdr ends a pane's work without a word when the pane closes, or when that work ran too long without
// a break: what it waited for never settles, and no catch or finally of it runs. The panes that waited
// for the same answer then stood at "Finding…" for good, and so did every pane opened within the next
// ten minutes. So a question is known by who asks it (owner, the pane's entry in the window's registry),
// by the evaluation of the mod it is asked in (load), and by when it is late (due, moved on by each of its
// steps: askStep). One whose pane has gone, that another evaluation asked, or that is late, is lost: the
// next to ask asks again, and the panes that wait get its lost answer from the 1 s timer of any pane
// (sweepAsks). Never from the closing pane itself: what is asked of Herdr while a pane closes counts as
// that pane's, and ends with it (localsrv.js leaveLink).
import { windowState } from "./budget.js";

// by: the question under way for each key. out: every one still waited for, those a newer one stands
// in for included.
const asks = () => (windowState().asks ??= { by: new Map(), out: new Set() });
// Room for one command on top of its own time, which is Herdr's 30 s where it has none.
const ASK_ROOM_MS = 15000;
export const ASK_MS = 30000 + ASK_ROOM_MS;

// This evaluation of the mod. An update evaluates it again and ends the work of the copies before it, so
// what another evaluation asked is lost, also with no owner to tell by: a start of this computer's server
// held the panes after an update until their link ran out of time (15 s), and one of another machine's
// until it was late.
const LOAD = {};
const lostAsk = (a) => a.load !== LOAD || Date.now() > a.due || Boolean(a.owner && !windowState().panes.has(a.owner));
const current = (key) => { const a = asks().by.get(key); return a && !lostAsk(a) ? a : null; };

// The answer to question key: the one under way, or start()'s. lost: what those who wait get if it is
// lost. An answer that comes after that changes nothing.
export function askOnce(key, start, { owner = null, lost = null } = {}) {
  const was = current(key);
  if (was) return was.ans;
  const { by, out } = asks();
  const a = { load: LOAD, due: Date.now() + ASK_MS, owner, lost, ans: null, end: null };
  let fail;
  const done = () => { out.delete(a); if (by.get(key) === a) by.delete(key); };
  a.ans = new Promise((yes, no) => { a.end = (v) => { done(); yes(v); }; fail = (e) => { done(); no(e); }; });
  by.set(key, a);
  out.add(a);
  start().then(a.end, fail);
  return a.ans;
}
// Whether ans is the answer to a question still under way that is not lost. One that an older copy of the
// mod asked in this window is not known here, so it counts as lost.
export const asking = (ans) => [...asks().out].some((a) => a.ans === ans && !lostAsk(a));
export const askOwner = (key) => current(key)?.owner ?? null;
// The question goes on to its next command, which may take ms (copying the scripts, three minutes): the
// limit is that one's, so a long step does not lengthen the ones after it.
export function askStep(key, ms = 30000) {
  const a = asks().by.get(key);
  if (a) a.due = Date.now() + ms + ASK_ROOM_MS;
}
// The next to ask asks anew, whatever is under way. Those who wait for that still get its answer.
export function askAnew(key) { asks().by.delete(key); }
// From each pane's 1 s timer: those who wait for a lost question get its lost answer now.
// One whose pane is still there was late: that pane's own lookup has ended with it (lookLost).
export function sweepAsks() {
  for (const a of [...asks().out]) if (lostAsk(a)) { if (a.owner) a.owner.askLate = true; a.end(a.lost); }
}

// ---- a pane's own lookup ----

// How long a pane's lookup may give no sign before it is taken for lost and made again: twice as long
// each time in a row, up to LOOK_STALL_MAX_MS, so that one on a very slow link still comes to its end.
export const LOOK_STALL_MS = 45000;
const LOOK_STALL_MAX_MS = 360000;
export const LOOK_LOST = "Herdr gave no answer to the lookup";
// Whether v's lookup, begun or last heard of at v.lookAt, is lost. One that waits for a question under
// way is as good as that question, which has a limit of its own. The pane whose question was late has lost
// its lookup with it, also when another pane has asked again meanwhile.
export function lookLost(v, key) {
  const late = Boolean(v.mem?.askLate);
  if (late) v.mem.askLate = false;
  if (!v.resolving) return false;
  if (!late && current(key)) { v.lookAt = Date.now(); return false; }
  if (!late && Date.now() - (v.lookAt ?? 0) < Math.min(LOOK_STALL_MAX_MS, LOOK_STALL_MS * 2 ** (v.lookStalls ?? 0))) return false;
  v.lookStalls = (v.lookStalls ?? 0) + 1;
  return true;
}
