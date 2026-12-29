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
// How long past its wait a follow's answer may take before the same is asked once more beside it.
// The first one still counts: a slow link brings it late, and a link that dropped never does.
const LATE_MS = 8000;
// How long Herdr lets a follow run past its wait: Herdr's own limit for any call. One that ran it
// out, with no answer to those sent after it either, means the machine can't be reached.
const ROOM_MS = 30000;
// How long Herdr refuses the follows, two at least, before the pane says so.
const REFUSED_MS = 3000;
// The one-second tick did not come for this long: the computer slept, or held the window up.
const ASLEEP_MS = 5000;
// While the agent works, a session with a follow out is read beside it only this long after its
// last read. The follow brings every change, and each new one has the file read again there, so
// this is for a change both missed.
export const SAFE_MS = 30000;

// How the follows of one session are asked for, by what became of the ones before.
export class FollowPace {
  // The follows out: each { cursor, due, end, got }, the newest last, and got its outcome.
  outs = [];
  // Whether the newest one is late, or none is out: the next is to be sent.
  due = true;
  misses = 0;
  refused = 0;
  since = 0;
  page = PAGE_MAX;
  wake = null;
  // When this last ran.
  seen = null;
  // The next follow: its wait and page, and how long Herdr lets it run (limit). wait: a test's own.
  next(working, wait = null) {
    const ms = wait ?? (working ? WAIT_WORK_MS : WAIT_MS);
    const wait_ms = this.misses ? Math.min(ms, WAIT_LOST_MS) : ms;
    return { wait_ms, page: this.page, limit: wait_ms + ROOM_MS };
  }
  // A follow sent from cursor as next() said (n). sent: its answer, which rejects when it failed.
  // stray: told of an answer that came after another one was taken in its place.
  add(cursor, n, sent, stray, now = Date.now()) {
    this.awake(now);
    const o = { cursor, due: now + n.wait_ms + LATE_MS, end: now + n.limit };
    o.got = sent.then((f) => ({ o, f }), (e) => ({ o, f: null, lost: Boolean(e?.lost) }));
    o.got.then((r) => { if (r.f && !this.outs.includes(o)) stray(r.f); });
    this.outs.push(o);
    this.due = false;
  }
  // The first outcome of those out, or null once the newest is late (tick).
  first() {
    return Promise.race([...this.outs.map((o) => o.got), new Promise((late) => { this.wake = () => late(null); })]);
  }
  // No answer can come while the computer sleeps, so that time counts against no follow: the
  // limits of those out move on by it, and refusals from before it are forgotten. The link has
  // most likely dropped too, so the newest is late at once.
  awake(now) {
    const gap = now - (this.seen ?? now);
    this.seen = now;
    if (gap <= ASLEEP_MS) return;
    for (const o of this.outs) o.end += gap;
    if (this.outs.length) this.outs.at(-1).due = now;
    this.refused = 0;
  }
  // Once a second.
  tick(now = Date.now()) {
    this.awake(now);
    if (!this.due && now >= (this.outs.at(-1)?.due ?? Number.POSITIVE_INFINITY)) this.wake?.();
  }
  // The newest is late, by a dropped link or by a page too large for it.
  late() {
    this.due = true;
    this.misses++;
    this.page = PAGE_MIN;
  }
  // Follow o could not run, or ran out of its limit. Whether the pane is to say so.
  missed(o, now = Date.now()) {
    this.awake(now);
    // (Herdr's clock and this one can differ a little.)
    if (now >= o.end - 1000) {
      if (o === this.outs.at(-1)) this.late();
      this.outs = this.outs.filter((x) => x !== o);
      return true;
    }
    // Herdr has no way there now, for the others out as for this one.
    this.outs = [];
    this.due = true;
    this.misses++;
    if (!this.refused++) this.since = now;
    return this.refused > 1 && now - this.since >= REFUSED_MS;
  }
  // One answered. Whether the ones before it did not.
  heard(paged) {
    const back = this.misses > 0;
    this.outs = [];
    this.due = true;
    this.misses = this.refused = 0;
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
// How long a turns request counts as young, in ms. The link may have lost an older one.
const YOUNG_MS = 10000;
// Whether a follow's page holds only a part of the turns asked for at `from`, still young.
export function partial(page, from, now = Date.now()) {
  return Boolean(page?.next || page?.turns?.some((t) => t.big)) && now - from < YOUNG_MS;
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
