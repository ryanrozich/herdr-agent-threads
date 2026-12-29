// Following a session on another machine through its session server (main.js followRemote): how
// a follow is asked for, and when the pane reads beside it. Pure: no pane, no calls.
import { parseSeq } from "./server/protocol.js";

// The most bytes of turns a follow brings back with a change (server/protocol.js follow: page).
// A larger change comes page by page, as any read.
const PAGE_MAX = 262144;
// The same for the follow after one that ran out of time, which a page too large for the link
// also does: the least the server takes. Doubled again with each page that comes.
const PAGE_MIN = 65536;
// How long a follow waits there, in ms: less while the agent works, since a link that drops
// without a word is found out only when the follow should have come back.
const WAIT_MS = 15000;
const WAIT_WORK_MS = 10000;
// After one that got no answer: the link is what is asked about, and a change comes at once.
const WAIT_LOST_MS = 2000;
// How long Herdr lets a follow run past its wait, for the call and its answer.
const ROOM_MS = 8000;
// How long a machine is silent, over two follows at least, before the pane says so.
const SILENT_MS = 3000;
// While the agent works, a session with a follow out is read beside it only this long after its
// last read. The follow brings every change, and each new one has the file read again there, so
// this is for a change both missed.
export const SAFE_MS = 30000;

// How the follows of one session are asked for, by what became of the ones before.
export class FollowPace {
  misses = 0;
  since = 0;
  page = PAGE_MAX;
  // The next follow: its wait and page, and how long Herdr lets it run (limit). wait: a test's own.
  next(working, wait = null) {
    const ms = wait ?? (working ? WAIT_WORK_MS : WAIT_MS);
    const wait_ms = this.misses ? Math.min(ms, WAIT_LOST_MS) : ms;
    return { wait_ms, page: this.page, limit: wait_ms + ROOM_MS };
  }
  // It could not run, or ran out of its limit (late). Whether the pane is to say so.
  missed(late, now = Date.now()) {
    if (!this.misses++) this.since = now;
    if (late) this.page = PAGE_MIN;
    return this.misses > 1 && now - this.since >= SILENT_MS;
  }
  // It answered. Whether the ones before it did not.
  heard(paged) {
    const back = this.misses > 0;
    this.misses = 0;
    if (paged) this.page = Math.min(PAGE_MAX, this.page * 2);
    return back;
  }
}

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
