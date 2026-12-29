// Following a session on another machine through its session server (main.js followRemote): how
// a follow is asked for, and when the pane reads beside it. Pure: no pane, no calls.
import { parseSeq } from "./server/protocol.js";

// The most bytes of turns a follow brings back with a change (server/protocol.js follow: page).
// A larger change comes page by page, as any read.
export const PAGE_MAX = 262144;
// While the agent works, a session with a follow out is read beside it only this long after its
// last read. The follow brings every change, and each new one has the file read again there, so
// this is for a change both missed.
export const SAFE_MS = 30000;

// Whether cursor a is past cursor b: of a later version of the session, or of another server run.
function pastCursor(a, b) {
  const x = parseSeq(a?.seq);
  const y = parseSeq(b?.seq);
  return Boolean(x && y) && (x.gen !== y.gen || x.version > y.version);
}
// When each session's turns were last read to the end from its server.
const pulls = new WeakMap();
export const notePull = (s, at = Date.now()) => { pulls.set(s, at); };
// Whether the 5 s timer reads session s while its agent works. out: the follow waiting for it now
// ({ s, cursor }), or null. A follow from a cursor the pane is past would have been answered: its
// link lost it, so nothing says the next change comes through it.
export function readDue(s, out, now = Date.now()) {
  if (!out || out.s !== s || pastCursor(s.cursor, out.cursor)) return true;
  return now - (pulls.get(s) ?? 0) >= SAFE_MS;
}
