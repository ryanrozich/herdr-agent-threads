// agent-threads: a search's matches in turns before the ones held of a session held by its end
// (endwin.js). The session's server says which turns those are, by number (search.js). The newest
// of them are asked for one at a time (turn { n }) and held beside the run (core/held.js), with none
// of the turns between, and the Chat lists them over the run's own matches. No Herdr imports and no
// timers. Tested under bun (test/older-hits.test.js).
//
// v is what a pane's search has for a session (main.js hitView): { set, less, pending }: the numbers
// of the turns that match, the ones of them the pane does not show (a Set or null), and whether
// the first result is still out, when the newest match is not known yet.
//
// On the session's window w (endwin.js winOf): pinOut, the one request out for a single turn, which
// pinload.js asks by too, and hits, by turn number: { fails, at, big }: when it may be asked for
// again after a failure, and whether it did not fit the window's budget.
import { deadRead, droppedOf, putApart } from "./budget.js";
import { apartOf, turnBy } from "./core/held.js";
import { answerOf } from "./pinload.js";

// How many of the newest are held with no reader near them, and how near the oldest one listed
// a reader is when the next one is asked for.
export const HITS_FIRST = 20;
export const HITS_NEAR = 5;

// The matches before the ones held, newest first. Kept by result: a draw asks several times.
const LISTS = new WeakMap();
function before(s, v) {
  const cut = droppedOf(s);
  const key = `${cut}.${v.set.size}.${v.less?.size ?? ""}`;
  const was = LISTS.get(v.set);
  if (was?.key === key && was.less === v.less) return was.list;
  const list = [...v.set].filter((n) => n <= cut && !v.less?.has(n)).sort((a, b) => b - a);
  LISTS.set(v.set, { key, less: v.less, list });
  return list;
}
// The ones the list shows, oldest first: from the newest back to the first that is not held, so no
// match is missing between two of them. Kept until the turns beside the run change, which makes a
// new Map of them (core/held.js setApart): a draw asks for it at every row.
export function hitsHeld(s, v) {
  const apart = v && !v.pending ? apartOf(s.turns) : null;
  if (!apart) return [];
  const list = before(s, v);
  const kept = LISTS.get(v.set);
  if (kept.apart === apart) return kept.held;
  const out = [];
  for (const n of list) {
    const t = apart.get(n - droppedOf(s));
    if (!t) break;
    out.push(t);
  }
  return Object.assign(kept, { apart, held: out.reverse() }).held;
}
// The next one back, by its number in the session, or 0 with none left.
export const nextHit = (s, v) => (v && !v.pending ? before(s, v)[hitsHeld(s, v).length] ?? 0 : 0);
// The one to ask for now, or 0. near: a reader is near the oldest one listed, or goes to the next.
export function wantHit(w, s, v, near) {
  const n = nextHit(s, v);
  if (!n || (!near && hitsHeld(s, v).length >= HITS_FIRST)) return 0;
  if (w?.pinOut && !w.pinOut.pane.forgotten && !deadRead(w.pinOut)) return 0;
  const is = w?.hits?.get(n);
  return is?.big || (is?.at ?? 0) > Date.now() ? 0 : n;
}
// Whether a turn key ("<session>:<n>") is of a turn before the ones held.
export const apartKey = (key) => /^\d+:(0|-\d+)$/.test(key ?? "");
// Whether turn n came and did not fit. This ends the asking when there is room for few of them only
// because a trim lets the oldest go first (budget.js): the newest stays, and the next one back is
// the one marked. Were the newest let go first, two would be asked for in turn without end.
export const hitBig = (w, n) => Boolean(w?.hits?.get(n)?.big);
// The turns beside the run that stay for a search: the ones listed, and the ones with their
// answers. All of them while a result is out, which may have them again.
export function hitsKept(s, v) {
  const apart = v ? apartOf(s.turns) : null;
  if (!apart) return [];
  if (v.pending) return [...apart.values()];
  return hitsHeld(s, v).flatMap((t) => [t, apart.get(answerOf(t))]).filter(Boolean);
}

// Asks for turn n and holds it, with the turn that has its answer when that one is not held either.
// io: as pinload.js loadPin's. How long to wait before the next one, in ms. A reply by number does not say
// what its text is as of: one a read passed meanwhile (passed) is asked for again.
export async function loadHit(s, w, n, io) {
  const by = { pane: io.pane, at: Date.now(), passed: new Set() };
  w.pinOut = by;
  w.hits ??= new Map();
  const is = w.hits.get(n) ?? { fails: 0, at: 0, big: false };
  w.hits.set(n, is);
  const live = () => io.live() && io.win() === w && w.pinOut === by && droppedOf(s) > 0 && Boolean(s.cursor);
  const wait = (ms = io.waits[Math.min(++is.fails, io.waits.length) - 1]) => { is.at = Date.now() + ms; return ms; };
  const beat = () => { by.at = Date.now(); };
  try {
    const t = await io.turn({ n }, beat);
    if (!live()) return 0;
    if (!t) return wait();
    const a = answerOf(t);
    const more = a != null && a <= droppedOf(s) && !turnBy(s.turns, a - droppedOf(s)) ? await io.turn({ n: a }, beat) : null;
    if (!live()) return 0;
    if ([t, more].some((x) => x && by.passed.has(x.n))) return wait(0);
    const cut = droppedOf(s);
    // It came with a page meanwhile.
    if (n > cut) return 0;
    for (const x of [more, t]) {
      if (!x || x.n > cut) continue;
      io.mark(x);
      putApart(s, x);
    }
    if (io.guard()) return 0;
    if (apartOf(s.turns)?.has(n - cut)) w.hits.delete(n); else is.big = true;
    io.done();
    return 0;
  } catch {
    return live() ? wait() : 0;
  } finally {
    if (w.pinOut === by) w.pinOut = null;
  }
}
