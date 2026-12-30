// The tool calls and tokens of an OpenCode session's turns before the ones a pane holds, kept
// right as those turns change. A running turn takes more also with prompts queued after it, and the
// server makes every turn from the running one on again at each read (core/turns.js rewindTail), so
// a read brings those before the ones held too, changed or not. They are not kept, so what each
// added is not known: the same read asks for the older turns' sums again, once, at its end.
import { droppedOf, freshSums, staleSums } from "./budget.js";
import { SUMS_REV, restSums } from "./endwin.js";
import { harnessOfFile } from "./harness.js";
import { parseSeq } from "./server/protocol.js";

// The sessions whose read brought such a turn. Until it ends, the sums stand as of the read before.
const MOVED = new WeakSet();
export function sumsMoved(s) {
  if (harnessOfFile(s.file) === "opencode") MOVED.add(s);
}
// How often the sums are asked for in one read when the turns before the ones held become more or
// fewer while the request is out (a trim, a page the reader scrolled up for).
const TRIES = 3;
// Before the read takes the cursor of its last page (last), so a read cut short brings the turns
// again. The page asked for is the first turn held, as a summary: what it leaves out (rest) is the
// turns before. Without an answer made from this state or a later one, the sums are not known.
export async function askSums(s, last, io) {
  if (!MOVED.has(s)) return;
  let sums = null;
  for (let i = 0; i < TRIES && !sums; i++) {
    const cut = droppedOf(s);
    if (!cut || !((io.caps?.turns?.rev ?? 0) >= SUMS_REV)) break;
    let r = null;
    try { r = await io.ask({ from: "end", before: cut + 2, limit: 1, summary: true }); } catch { /* not known, below */ }
    if (!io.live()) return;
    if (droppedOf(s) !== cut) continue;
    if (!r || !fits(r.cursor, last.cursor)) break;
    sums = restSums(r.rest, cut);
    if (!sums) break;
  }
  MOVED.delete(s);
  if (sums) freshSums(s, sums);
  else staleSums(s);
}
// Whether cursor b is of the same file and server as a, and not from before it.
function fits(b, a) {
  const p = parseSeq(a?.seq);
  const q = parseSeq(b?.seq);
  return Boolean(p && q && p.gen === q.gen && q.version >= p.version && (b.head ?? null) === (a.head ?? null));
}
