// The loop that reads a session from its offset to the end of its file, chunk by chunk, in one
// place for whoever runs the extractor. Plain JavaScript with no Herdr imports.
//
// readSession is a generator: it holds the order of the steps and calls nothing itself, so a
// caller that waits for the extractor, one that does not, and one that has to pause within a
// chunk all run the same steps. It yields what it needs, and the caller goes on with next():
//   { k: "call", s, chunk, grown }  one extractor call for s from s.offset, at most chunk bytes.
//       next(stdout), or throw(error) when it failed. A caller may lower chunk on the object
//       before it goes on. grown: chunk is the size grown to after one that was used, not one
//       a longer line needs.
//   { k: "step" }  every STEP lines parsed or events applied: a place to pause.
//   { k: "chunk", s, used, events, skipped, noPerl }  a chunk is in s, and s.offset is past it.
//       events: how many it had. skipped: the bytes of a line it left out as too long to read,
//       which ends at s.offset, or 0. noPerl: the extractor had no perl.
// It returns { s, end }: end is "read", or "missing" when the file is gone (s.missing). It throws
// what the caller threw once a call has failed twice in a row.
//
// s.partial is true while s holds part of a chunk whose offset is not moved yet. A caller that
// stops there, or gets a throw with it set, must start the session over before it is read again,
// or that part is applied twice.
import { apply, newChunk, nextChunk, noteSkip, parseLine, readCap, replaced, rewindTail } from "./turns.js";

// A read's first call takes CHUNK, so its first turns come at once, and each later one twice
// the last, up to READ_CHUNK. main.js has the same two (test/server-protocol.test.js compares).
export const CHUNK = 2 * 1024 * 1024;
export const READ_CHUNK = 16 * 1024 * 1024;
// The least a call that failed is tried again with.
const RETRY_MIN = 1024 * 1024;
const STEP = 16;
const isStep = (i) => i % STEP === STEP - 1;

// restart(s): starts s over from the top (a replaced file), and gives the session to go on with
// when that is another one. seen: s was read in full before, so a prompt or an end of turn that
// turns up now happened now (s.clock, Cursor). lapsed(): asked as each chunk is in, whether
// nothing watched s for a while, so its prompts were not seen arriving. now: that time, in ms.
// event(e): the event to apply in place of e, or null for none.
export function* readSession(s, { restart, seen = false, lapsed = () => false, now = Date.now, event = null }) {
  let chunk = CHUNK;
  let cap = READ_CHUNK;
  let grown = false;
  let retried = false;
  while (chunk) {
    const ask = { k: "call", s, chunk, grown };
    let c;
    try {
      const lines = (yield ask).split("\n");
      chunk = ask.chunk;
      c = newChunk();
      for (let i = 0; i < lines.length; i++) {
        parseLine(c, lines[i]);
        if (isStep(i)) yield { k: "step" };
      }
    } catch (err) {
      // One more try with a quarter of the bytes before the error.
      if (retried) throw err;
      retried = true;
      chunk = Math.max(RETRY_MIN, Math.floor(ask.chunk / 4));
      continue;
    }
    retried = false;
    if (c.missing) { s.missing = true; return { s, end: "missing" }; }
    s.missing = false;
    if (replaced(s, c)) {
      // Transcripts only grow. A shorter file, or one that starts differently, was replaced.
      s = restart(s) ?? s;
      chunk = CHUNK;
      cap = READ_CHUNK;
      grown = false;
      continue;
    }
    if (c.head && !s.head) s.head = c.head;
    s.size = c.size;
    s.partial = true;
    if (c.rewind) rewindTail(s);
    // A line too long to read was left out: counted, and noted after the turn it fell in.
    if (c.skipped) { s.skipped = { lines: (s.skipped?.lines ?? 0) + 1, bytes: (s.skipped?.bytes ?? 0) + c.skipped }; noteSkip(s, c.skipped); }
    if (s.clock && seen) {
      const at = now();
      const away = lapsed();
      for (const e of c.events) if ((e.k === "p" && !away) || e.k === "d" || e.k === "i") e.at = at;
    }
    for (let i = 0; i < c.events.length; i++) {
      const e = event ? event(c.events[i]) : c.events[i];
      if (e) apply(s, e);
      if (isStep(i)) yield { k: "step" };
    }
    s.offset += c.used;
    s.partial = false;
    if (s.offset < s.size) cap = readCap(cap, c.cut, chunk, CHUNK);
    grown = c.used > 0;
    chunk = nextChunk(s, c.used, chunk, Math.min(cap, chunk * 2));
    const done = { k: "chunk", s, used: c.used, events: c.events.length, skipped: c.skipped ?? 0, noPerl: c.noPerl === true };
    // The chunk's events go before the caller waits on anything.
    c = null;
    yield done;
  }
  return { s, end: "read" };
}
