// The tool calls and tokens of the turns before the ones a pane holds, as a session server gives them
// (rest.sums), and how they stay right in OpenCode. There a running turn takes more also with
// prompts queued after it, and the server makes every turn from the running one on again when one
// changed (core/turns.js rewindTail), so a read brings those before the ones held too, changed or
// not. They are not kept, so what each added is not known: the sums are asked for again.
import { deadRead, droppedOf, freshSums, staleSums } from "./budget.js";
import { harnessOfFile } from "./harness.js";
import { parseSeq } from "./server/protocol.js";

// The revision of turns whose pages from the end say what the turns before them add up to.
const SUMS_REV = 5;
export const sumsOk = (caps) => (caps?.turns?.rev ?? 0) >= SUMS_REV;
// The sums a page's rest has of the cut turns before it, or null: an older server gives none.
const SUMS = ["tools", "input", "output", "cacheRead", "cacheWrite"];
export function restSums(rest, cut) {
  const a = rest?.count === cut ? rest.sums : null;
  return a && typeof a === "object" && SUMS.every((k) => Number.isFinite(a[k])) ? { context: null, window: null, ...a, any: a.any === true } : null;
}

// The sessions with such a turn since their sums were last asked for, and the question that is out for
// a session: the pane that asked (p) and when (at). Until the answer the sums stand as they were a
// moment ago, and past SLOW they are not known until it comes.
const MOVED = new WeakSet();
const OUT = new WeakMap();
const SLOW = 5000;
export function sumsMoved(s) {
  if (harnessOfFile(s.file) === "opencode") MOVED.add(s);
}
// Whether s's sums are to be asked for now. Not while a question is out, but one whose pane has closed
// may have ended with it, with no end of its own, and one can be lost (as endwin.js busy): it is due
// again, also when no turn came since.
export function sumsDue(s) {
  const o = OUT.get(s);
  return o ? Boolean(o.p.forgotten || deadRead(o)) : MOVED.has(s);
}
// Asked by pane p's draws and its timer (endwin.js paneCheck), beside a read and not in it: no read
// waits for the answer, on a machine that is slow to give it either.
export function checkSums(s, p, cx) {
  if (!sumsDue(s)) {
    const o = OUT.get(s);
    if (o && !o.slow && Date.now() - o.at > SLOW) { o.slow = true; staleSums(s); cx.notify(); p.tellSharers(s); }
    return;
  }
  const mine = { p, at: Date.now() };
  OUT.set(s, mine);
  cx.spawn(async (cx) => {
    try { await askSums(s, p.endIo(s, cx)); } finally { if (OUT.get(s) === mine) OUT.delete(s); }
    if (!p.forgotten && !p.resting) cx.notify();
    // The other panes on s show the same figures, and may have nothing else to draw for.
    p.tellSharers(s);
  });
}
// How often the sums are asked for at a time, when the turns before the ones held become more or
// fewer while the request is out (a trim, a page the reader scrolled up for), or a read gets past
// the state the answer is of.
const TRIES = 3;
// The page asked for is the first turn held, as a summary: what it leaves out (rest) is the turns
// before. A turn that comes meanwhile marks the session again. Without a good answer the sums are
// not known. A pane that closed leaves the question to another one on the session.
export async function askSums(s, io) {
  MOVED.delete(s);
  let sums = null;
  for (let i = 0; i < TRIES && !sums; i++) {
    const cut = droppedOf(s);
    if (!cut || !sumsOk(io.caps)) break;
    let r = null;
    try { r = await io.ask({ from: "end", before: cut + 2, limit: 1, summary: true }); } catch { /* not known, below */ }
    if (!io.live()) { MOVED.add(s); return; }
    // The pane reads s by itself by now, and has sums of its own.
    if (!s.srv) return;
    if (!r) break;
    if (droppedOf(s) !== cut) continue;
    const at = fits(r.cursor, s.cursor);
    if (at === "before") continue;
    sums = at ? restSums(r.rest, cut) : null;
    if (!sums) break;
  }
  if (sums) freshSums(s, sums);
  else staleSums(s);
}
// Whether cursor b, of a reply, is of the same file and server as the session's: then "before" when
// it is of a state before the session's, else "now".
function fits(b, a) {
  const p = parseSeq(a?.seq);
  const q = parseSeq(b?.seq);
  if (!p || !q || p.gen !== q.gen || (b.head ?? null) !== (a.head ?? null)) return null;
  return q.version < p.version ? "before" : "now";
}
