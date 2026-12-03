// The pane's side of the session server's search (server/protocol.js, op "search", sv 1): what
// the server found for a session and a query, kept until the session or the query changes.
// Pure: no imports and no timers, so it loads in Herdr and under a test alike.
//
// get(key, q, stamp) gives the matching turn numbers as a Set, or null while there is none for
// exactly that query and that state of the session: the pane then searches by itself, as it
// does with no server. The numbers are the whole session's: a pane that let go of its oldest
// turns adds how many went to its own turn's number (turnMatch's off).
//
// fetch(key, q, stamp, send, need) asks the server, page by page, and resolves true once a
// new result is in. need is how many turns of the session the pane has seen: a reply from a
// server that has not read the whole session, that has read fewer turns than that, or whose
// session changed under the scan is no result, since it would hide the matches it never
// looked at. A fetch for another query takes the running one's place: its higher seq ends the
// older scan on the server, and the older fetch resolves false. A fetch for the same query and
// a newer state waits for the running one (wants is false), and the caller asks again after it
// (wait says how long until then).

// The search method's version this client speaks.
export const SEARCH_SV = 1;
// The most pages one search reads (a page holds up to the server's page of matches).
const MAX_PAGES = 1000;
// How long a session's search is not asked again after one that failed or that just started, in ms.
const GAP_MS = 1000;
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
      e = { q: null, stamp: null, set: null, job: null, at: -Infinity };
      this.byKey.set(key, e);
      while (this.byKey.size > KEEP) this.byKey.delete(this.byKey.keys().next().value);
    }
    return e;
  }
  get(key, q, stamp) {
    const e = this.byKey.get(key);
    return e?.set && e.q === q && e.stamp === stamp ? e.set : null;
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
  // How long until a search of this session may be asked again for the same query, in ms.
  wait(key) {
    const e = this.byKey.get(key);
    return e ? Math.max(0, this.gap - (this.now() - e.at)) : 0;
  }
  // send(fields) sends one search request and resolves to its ok, or throws (an error's code
  // on the thrown value). Resolves true when the result for (q, stamp) is now kept.
  async fetch(key, q, stamp, send, need = 0) {
    if (!this.wants(key, q, stamp)) return false;
    const e = this.entry(key);
    const job = { q, stamp, seq: ++this.seq };
    e.job = job;
    e.asked = q;
    e.at = this.now();
    const set = new Set();
    try {
      let after = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const ok = await send({ q, stream: this.stream, seq: job.seq, after, sv: SEARCH_SV });
        if (e.job !== job) return false;
        if (!ok || ok.sv !== SEARCH_SV || !Array.isArray(ok.matches)) return false;
        // A scan of part of the session, or of two states of it, is not the session's result.
        if (ok.loaded !== true || ok.changed || !(ok.turns >= need)) return false;
        for (const m of ok.matches) if (Number.isInteger(m?.n)) set.add(m.n);
        if (ok.next == null) {
          e.q = q; e.stamp = stamp; e.set = set;
          return true;
        }
        if (!Number.isInteger(ok.next) || ok.next <= after) return false;
        after = ok.next;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (e.job === job) e.job = null;
    }
  }
  drop(key) { this.byKey.delete(key); }
  clear() { this.byKey.clear(); }
}

// Whether the search matches a turn: by the server's result when there is one, else by the
// pane's own code (local, the fallback). A sender's name is the pane's own (its sender rules),
// so it is looked at here either way.
// off is how many of the session's oldest turns the pane let go of (budget.js droppedOf): the
// pane numbers the rest again from 1, and the server's numbers are the whole session's.
export function turnMatch(set, turn, q, local, off = 0) {
  if (!q) return true;
  if (!set) return local();
  return set.has(turn.n + off) || Boolean(turn.sender?.name?.toLowerCase().includes(q.toLowerCase()));
}
