// The pane's side of the session server's search (server/protocol.js, op "search", sv 1): what
// the server found for a session and a query, kept up as the session changes.
// Pure: no imports and no timers, so it loads in Herdr and under a test alike.
//
// view(key, q, stamp) is what the pane draws a search from, or null when the server has
// nothing for that query (the pane then searches by itself, as it does with no server):
// { set, hidden, upTo, pending }. set holds the matching turn numbers, the whole session's: a
// pane that let go of its oldest turns adds how many went to its own turn's number
// (turnMatch's off). hidden holds the ones of set the server says are agent messages with no
// reply of their own, which a pane that hides agent messages does not show; an older server
// says none. For exactly this state of the session, upTo is null. For an older state of it (a
// live session moves on at each write), upTo is how many turns that result covers: the pane
// looks at the turns after them by itself, a handful, until the next result is in. pending is
// true while the first search for the query is out: set is what its pages have brought so
// far, and the pane says it is still searching instead of walking the session in a draw.
// get(key, q, stamp) is the set for exactly that query and state, or null.
//
// fetch(key, q, stamp, send, need) asks the server, page by page, and resolves true once a
// new result is in. need is how many turns of the session the pane has seen: a reply from a
// server that has not read the whole session, or that has read fewer turns than that, is no
// result, since it would hide the matches it never looked at. With a result for the query
// already kept, the request carries since, that result's cursor, and the server looks only at
// what changed after it (the reply's from is how many of the oldest turns it left out, whose
// matches are kept). A session that moved on under a scan (changed, or a later page with
// another cursor) is brought up to date the same way, in the same fetch, so a session written
// more often than a whole scan takes still gets a result. A fetch for another query takes the
// running one's place: its higher seq ends the older scan on the server, and the older fetch
// resolves false. A fetch for the same query and a newer state waits for the running one
// (wants is false), and the caller asks again after it (wait says how long until then).
// leave(key, q) ends a running search for any other query, as when the reader types on (the
// next words are asked for after a pause, SEARCH_PAUSE_MS), when the field goes back to words
// whose result is kept, or when it is cleared.
// drop(key) lets go of a session's result and ends its running search (the session started
// over: its turn numbers are another transcript's), and clear() does so for every session (the
// pane closed).

// The search method's version this client speaks.
export const SEARCH_SV = 1;
// The most pages one search reads (a page holds up to the server's page of matches).
const MAX_PAGES = 1000;
// The most times one fetch asks for what changed under its own scan.
const MAX_ROUNDS = 6;
// How long a session's search is not asked again after one that failed or that just started, in ms.
const GAP_MS = 1000;
// How long the typing in the search field pauses before a server is asked, in ms: longer than
// the gap between two letters of a quick, even hand. At 60 words a minute (5 letters a second)
// the mean gap is already this long, so an ordinary uneven hand still asks for some half words,
// each ended by the next letter. A longer pause would hold up every search's result by as much.
export const SEARCH_PAUSE_MS = 200;
// The sessions whose results are kept; past it the oldest is let go.
const KEEP = 8;

export class ServerSearch {
  constructor({ stream, now = Date.now, gap = GAP_MS } = {}) {
    this.stream = String(stream ?? `pane-${Math.random().toString(36).slice(2)}`);
    this.now = now;
    this.gap = gap;
    this.seq = 0;
    this.byKey = new Map();
  }
  entry(key) {
    let e = this.byKey.get(key);
    if (!e) {
      e = { q: null, stamp: null, set: null, hidden: null, cursor: null, turns: 0, job: null, at: -Infinity };
      this.byKey.set(key, e);
      while (this.byKey.size > KEEP) this.byKey.delete(this.byKey.keys().next().value);
    }
    return e;
  }
  get(key, q, stamp) {
    const e = this.byKey.get(key);
    return e?.set && e.q === q && e.stamp === stamp ? e.set : null;
  }
  view(key, q, stamp) {
    const e = this.byKey.get(key);
    if (!e || !q) return null;
    if (e.set && e.q === q) return { set: e.set, hidden: e.hidden, upTo: e.stamp === stamp ? null : e.turns, pending: false };
    if (e.job && e.job.q === q) return { set: e.job.set, hidden: e.job.hidden, upTo: null, pending: true };
    return null;
  }
  // The pane's sender rules (a settings file's list), sent with each search from here on, by
  // which the server says which matches are hidden. New ones ask for every result again, whole;
  // the ones held are drawn from until then.
  setRules(list) {
    const sig = JSON.stringify(list);
    if (sig === this.rulesSig) return;
    this.rulesSig = sig;
    this.rules = list;
    for (const e of this.byKey.values()) Object.assign(e, { stamp: null, cursor: null, job: null, asked: null });
  }
  // Whether fetch would ask now: no result and no running search for this query and state,
  // and the last one for it not started within the gap.
  wants(key, q, stamp) {
    if (!q || this.get(key, q, stamp)) return false;
    const e = this.byKey.get(key);
    if (!e) return true;
    if (e.job && e.job.q === q) return false;
    return e.asked !== q || this.now() - e.at >= this.gap;
  }
  // Whether only the gap keeps fetch from asking now: no result for this query and state, and
  // no search for the query running that the caller could ask after.
  held(key, q, stamp) {
    const e = this.byKey.get(key);
    return Boolean(q && e && !this.get(key, q, stamp) && !(e.job && e.job.q === q) && e.asked === q && this.now() - e.at < this.gap);
  }
  // How long until a search of this session may be asked again for the same query, in ms.
  wait(key) {
    const e = this.byKey.get(key);
    return e ? Math.max(0, this.gap - (this.now() - e.at)) : 0;
  }
  // send(fields) sends one search request and resolves to its ok, or throws (an error's code
  // on the thrown value). Resolves true when the result for (q, stamp) is now kept. A fetch
  // that fails lets go of the result it was to bring up to date, so the pane searches by itself.
  async fetch(key, q, stamp, send, need = 0) {
    if (!this.wants(key, q, stamp)) return false;
    const e = this.entry(key);
    const job = { q, stamp, seq: ++this.seq, set: new Set(), hidden: new Set() };
    e.job = job;
    e.asked = q;
    e.at = this.now();
    // What is kept for this query, and the cursor it is true for.
    let kept = e.set && e.q === q && e.cursor ? e.set : null;
    let keptHidden = kept ? e.hidden : null;
    let since = kept ? e.cursor : null;
    let done = false;
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let after = 0, first = null, moved = false, turns = 0, set = null, hidden = null;
        for (let page = 0; ; page++) {
          if (page >= MAX_PAGES) return false;
          const ok = await send({ q, stream: this.stream, seq: job.seq, after, sv: SEARCH_SV, ...(since && !after ? { since } : {}), ...(this.rules ? { senders: this.rules } : {}) });
          // The session's entry was let go of meanwhile (drop, clear, or pushed out by newer ones): no further page.
          if (this.byKey.get(key) !== e || e.job !== job) return false;
          if (!ok || ok.sv !== SEARCH_SV || !Array.isArray(ok.matches)) return false;
          // A scan of part of the session is not the session's result.
          if (ok.loaded !== true || !(ok.turns >= need)) return false;
          if (!set) {
            // The oldest turns the server left out keep the matches they had.
            const from = ok.from ?? 0;
            if (!Number.isInteger(from) || from < 0 || (from > 0 && !kept)) return false;
            set = new Set();
            hidden = new Set();
            if (from > 0) for (const n of kept) if (n <= from) { set.add(n); if (keptHidden.has(n)) hidden.add(n); }
            first = ok.cursor ?? null;
          } else if ((ok.cursor?.seq ?? null) !== (first?.seq ?? null)) moved = true;
          if (ok.changed) moved = true;
          for (const m of ok.matches) if (Number.isInteger(m?.n)) { set.add(m.n); if (m.hidden) hidden.add(m.n); }
          if (!kept) Object.assign(job, { set, hidden });
          turns = ok.turns;
          if (ok.next == null) break;
          if (!Number.isInteger(ok.next) || ok.next <= after) return false;
          after = ok.next;
        }
        if (!moved) {
          Object.assign(e, { q, stamp, set, hidden, cursor: first, turns });
          done = true;
          return true;
        }
        // The session moved on under the scan: what changed since the scan's start is asked next.
        if (!first) return false;
        kept = set;
        keptHidden = hidden;
        since = first;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (e.job === job) {
        e.job = null;
        if (!done && e.q === q) Object.assign(e, { q: null, stamp: null, set: null, hidden: null, cursor: null, turns: 0 });
      }
    }
  }
  // Ends a running search for another query (the field moved on, or was cleared): it asks for
  // no further page and keeps no result, and what is kept for the session stays.
  leave(key, q) {
    // It may be asked again at once: it brought no result, and going back to it is no write.
    const e = this.byKey.get(key);
    if (e?.job && e.job.q !== q) Object.assign(e, { job: null, asked: null });
  }
  drop(key) { this.byKey.delete(key); }
  clear() { this.byKey.clear(); }
}

// Whether the search matches a turn: by the server's result when there is one, else by the
// pane's own code (local, the fallback). A sender's name is the pane's own (its sender rules),
// so it is looked at here either way.
// off is how many of the session's oldest turns the pane let go of (budget.js droppedOf): the
// pane numbers the rest again from 1, and the server's numbers are the whole session's.
// upTo, when a number, is how many of the session's turns the result covers: a turn after
// them is looked at by the pane itself.
export function turnMatch(set, turn, q, local, off = 0, upTo = null) {
  if (!q) return true;
  if (!set) return local();
  if (upTo != null && turn.n + off > upTo) return local();
  return set.has(turn.n + off) || Boolean(turn.sender?.name?.toLowerCase().includes(q.toLowerCase()));
}

// How many of a search's matches (turn keys "si:n", oldest first) come after the turn of key,
// whether or not that turn is still one of them.
export function newSince(keys, key) {
  const [si, n] = key.split(":").map(Number);
  let i = keys.length;
  for (; i > 0; i--) {
    const [ksi, kn] = keys[i - 1].split(":").map(Number);
    if (ksi < si || (ksi === si && kn <= n)) break;
  }
  return keys.length - i;
}
