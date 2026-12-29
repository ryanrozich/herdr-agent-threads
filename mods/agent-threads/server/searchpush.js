// agent-threads session server: a subscription to a search (subscribe's `search`, docs/protocol.md).
// createSearchPush gives take(), which index.js subscribe calls when the connection has credit:
// the next push ({ kind, since, ok }, ok as JSON text), or null when no match changed.
//
// It keeps the turns that match now (map: number to place) and the version they are of. The
// first look goes through the whole session, since a push says how many matches it has; each
// later one starts at the first turn that may have changed (searchHead), as a search with since
// does. Nothing is looked at while the connection has no credit, so what changes meanwhile is
// one look and one push. A look takes one slice of turns at a time and lets the server's other
// requests run between two; one that fits a slice is done inside take, so a session that moves
// all the time is still caught up with.
//
// A push after the first names what changed against the one before it (dirty). The server keeps
// nothing of a connection that is gone, and the old text of a turn is not kept either: a client
// that comes back with a cursor gets every match from the first turn that changed since, to put
// in place of its own (from). What does not fit in one push stays in dirty and goes out in the
// next ones (more); until the last of them the cursor is the one from before the first, so a
// client that loses its connection in between starts from there.
import { turnBy } from "../core/held.js";
import { matchPlace, searchHead } from "../core/turns.js";
import { SEARCH_PAGE_MAX, SEARCH_V, cursorOf, parseSeq } from "./protocol.js";
import { indexable } from "./searchindex.js";

// e: the session's entry (index.js). q, since: the request's words and cursor. stale(cursor),
// index, slice (turns a look takes at a time), dense (INDEX_DENSE) and pause (the wait between
// two slices): the server's own. live(): the subscription is still wanted. notify(): there may
// be something to take. retry(fn): runs fn in a while. A push names at most page turns, which
// keeps it under the reply limit.
export function createSearchPush({ e, q, since, gen, stale, index, slice, dense, pause, live, notify, retry = () => {}, page = SEARCH_PAGE_MAX }) {
  const map = new Map();
  // The matches the client holds that are not as in map: number to the place it has, or null.
  const dirty = new Map();
  // The version map is of, and the look under way: the version it began at, the last turn seen.
  let base = null;
  let seen = null;
  let look = null;
  let byIndex = false;
  let scanning = false;
  let retrying = false;
  // What the client holds is known (map and dirty), so a push names changes only; a push went
  // out; the last one had more to follow.
  let known = false;
  let begun = false;
  let more = false;
  // What the client was told: the session was read to its end, the file is gone.
  let loaded = null;
  let missing = Boolean(e.s.missing);

  function put(n, place) {
    const had = map.get(n) ?? null;
    if (had === place) return;
    if (!dirty.has(n)) dirty.set(n, had);
    else if (dirty.get(n) === place) dirty.delete(n);
    if (place) map.set(n, place); else map.delete(n);
  }
  function check(n) {
    const t = turnBy(e.s.turns, n);
    put(n, t ? matchPlace(e.s.turns, t, q) : null);
  }

  // One slice of the look: true once map is of the session as it is now.
  function step() {
    const s = e.s;
    if (base !== e.base) {
      // The first look, or the session was read again from its top.
      base = e.base;
      seen = look = null;
      known = false;
      map.clear();
      dirty.clear();
      byIndex = indexable(q);
      index.poke(e);
    }
    for (let left = slice; left > 0;) {
      if (!look) {
        if (seen === s.version) return true;
        look = { version: s.version, n: seen == null ? 0 : searchHead(s.turns, seen) };
      }
      if (look.n >= s.turns.length) {
        // A session whose last turns were read again can have fewer than before.
        for (const n of [...map.keys()]) if (n > s.turns.length) put(n, null);
        seen = look.version;
        look = null;
        byIndex = false;
        continue;
      }
      // The first look asks the index, where there is one, for the turns that can match, until
      // it names so many that passing them is faster (index.js scan).
      const cover = byIndex ? index.cover(e) : 0;
      const got = look.n < cover ? index.candidates(e, q, look.n, cover, left) : null;
      if (!got) { byIndex = false; check(look.n + 1); look.n++; left--; continue; }
      for (const n of got.list) check(n);
      byIndex = got.list.length * dense < got.end - look.n;
      look.n = got.end;
      left -= got.list.length + 1;
    }
    return false;
  }
  async function scan() {
    scanning = true;
    try { do await pause(); while (live() && !step()); } catch { failed(); return; } finally { scanning = false; }
    if (live()) notify();
  }
  // A look that threw goes on from the turn it threw at: at the next change, and in a while
  // without one. The search op answers such a fault with an error; a push has none.
  function failed() {
    if (retrying) return;
    retrying = true;
    retry(() => { retrying = false; notify(); });
  }

  // from: the client drops what it holds after that turn, so every match there is owed to it.
  function push(kind, from) {
    const s = e.s;
    const owed = from == null ? [...dirty.keys()] : [...map.keys()].filter((n) => n > from);
    owed.sort((a, b) => a - b);
    const turns = owed.slice(0, page);
    const rest = owed.length > page;
    const cursor = rest ? since : cursorOf(s, gen);
    const read = Boolean(s.loaded);
    const ev = { kind, since, ok: JSON.stringify({
      sv: SEARCH_V, from, matches: turns.filter((n) => map.has(n)).map((n) => ({ n, in: map.get(n) })), gone: turns.filter((n) => !map.has(n)),
      count: map.size, turns: s.turns.length, more: rest, cursor, loaded: read, missing: Boolean(s.missing),
    }) };
    if (from != null) {
      dirty.clear();
      for (const n of owed) dirty.set(n, null);
    }
    for (const n of turns) dirty.delete(n);
    known = begun = true;
    more = rest;
    since = cursor;
    loaded = read;
    return ev;
  }

  function next() {
    const s = e.s;
    // As a subscription to the turns (index.js): a stale cursor is answered also when the file
    // is gone, and a file that was gone when the client subscribed is no news.
    const late = since != null && (!known || base !== e.base) && stale(since);
    if (!s.missing) missing = false;
    else if (!late) {
      if (missing) return null;
      missing = true;
      // The client's own cursor: what changed since may not have been pushed.
      return { kind: "ended", since, ok: JSON.stringify({ cursor: since, missing: true }) };
    }
    if (scanning) return null;
    if (!step()) { scan(); return null; }
    if (!known) {
      if (since == null) return push(begun ? "replaced" : "matches", 0);
      if (stale(since)) return push("replaced", 0);
      // The client's own cursor: what it holds is of that version.
      const { version } = parseSeq(since.seq);
      if (version < s.version) return push("matches", searchHead(s.turns, version));
      dirty.clear();
      known = true;
      loaded = Boolean(s.loaded);
      return null;
    }
    return dirty.size || more || loaded !== Boolean(s.loaded) ? push("matches", null) : null;
  }
  // Nothing thrown here may reach the socket's loop, which has no one to answer.
  return function take() {
    try { return next(); } catch { failed(); return null; }
  };
}
