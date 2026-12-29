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
// in place of its own (from).
import { turnBy } from "../core/held.js";
import { matchPlace, searchHead } from "../core/turns.js";
import { SEARCH_PAGE_MAX, SEARCH_V, cursorOf, parseSeq } from "./protocol.js";
import { indexable } from "./searchindex.js";

// e: the session's entry (index.js). q, since: the request's words and cursor. stale(cursor),
// index, slice (turns a look takes at a time), dense (INDEX_DENSE) and pause (the wait between
// two slices): the server's own. live(): the subscription is still wanted. notify(): there may
// be something to take. A push names at most page turns, which keeps it under the reply limit.
export function createSearchPush({ e, q, since, gen, stale, index, slice, dense, pause, live, notify, page = SEARCH_PAGE_MAX }) {
  const map = new Map();
  // The matches the client holds that are not as in map: number to the place it has, or null.
  const dirty = new Map();
  // The version map is of, and the look under way: the version it began at, the last turn seen.
  let base = null;
  let seen = null;
  let look = null;
  let byIndex = false;
  let scanning = false;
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
      if (!got) { byIndex = false; check(++look.n); left--; continue; }
      for (const n of got.list) check(n);
      byIndex = got.list.length * dense < got.end - look.n;
      look.n = got.end;
      left -= got.list.length + 1;
    }
    return false;
  }
  async function scan() {
    scanning = true;
    try { do await pause(); while (live() && !step()); } finally { scanning = false; }
    if (live()) notify();
  }

  const byNumber = (a, b) => a - b;
  function push(kind, from) {
    const s = e.s;
    let turns = from == null ? [...dirty.keys()] : [...map.keys()].filter((n) => n > from);
    turns.sort(byNumber);
    // More changes than one push names: every match from the first of them on, in their place.
    if (from == null && turns.length > page) return push(kind, turns[0] - 1);
    let next = null;
    if (turns.length > page) { turns = turns.slice(0, page); next = turns[page - 1]; }
    const cursor = cursorOf(s, gen);
    const ok = {
      sv: SEARCH_V, from, matches: turns.filter((n) => map.has(n)).map((n) => ({ n, in: map.get(n) })), gone: turns.filter((n) => !map.has(n)),
      count: map.size, turns: s.turns.length, next, cursor, loaded: Boolean(s.loaded), missing: false,
    };
    const ev = { kind, since, ok: JSON.stringify(ok) };
    since = cursor;
    told();
    return ev;
  }
  function told() {
    dirty.clear();
    loaded = Boolean(e.s.loaded);
  }

  return function take() {
    const s = e.s;
    if (s.missing) {
      if (missing) return null;
      missing = true;
      return { kind: "ended", since, ok: JSON.stringify({ cursor: cursorOf(s, gen), missing: true }) };
    }
    missing = false;
    if (scanning) return null;
    if (!step()) { scan().catch(() => {}); return null; }
    if (since == null) return push("matches", 0);
    if (stale(since)) return push("replaced", 0);
    if (loaded == null) {
      // The client's own cursor: what it holds is of that version.
      const { version } = parseSeq(since.seq);
      if (version < s.version) return push("matches", searchHead(s.turns, version));
      told();
      return null;
    }
    return dirty.size || loaded !== Boolean(s.loaded) ? push("matches", null) : null;
  };
}
