// agent-threads session server: the sessions it holds and the ops that serve them, with no
// transport. createServer({ hash, gen, now }) returns { handle(line), close() }: handle takes
// one request line (or an object) and resolves to its one reply line, without the newline.
// serve.js (stdio) and daemon.js (a Unix socket) carry the lines.
//
// Each session is built as the mod's own reader builds it (main.js Threads.read), from the
// same extractors run as child processes, and nothing of the budget: the server only reads
// transcripts and writes nothing.
import { execFile } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, newSession, nextChunk, noteSkip, parseChunk, readCap, replaced, rewindTail } from "../core/turns.js";
import { ALL_ROWS, agentWritesEnds, filterRows, ledgerItems, ledgerJoin, ledgerTotals, ledgerTurn, readingTurn, sessionHasEnds } from "../core/ledger.js";
import { CAP, V, WAIT_DEFAULT, OPS, LEDGER_V, LEDGER_PAGE, LEDGER_LISTS, ledgerToken, parseLedgerToken, wireRow, wireTotals, callOf, check, idOf, cursorOf, failure, nextToken, parseNext, parseSeq, reply, toWire, wireSession } from "./protocol.js";
import { watchSession, watchFolder } from "./watch.js";

// The read loop's chunk sizes, as main.js has them (test/server-protocol.test.js compares).
export const CHUNK = 2 * 1024 * 1024;
export const READ_CHUNK = 16 * 1024 * 1024;
// An extractor's output is under 6 MiB; this only keeps a runaway from taking the machine.
const MAX_BUFFER = 256 * 1024 * 1024;
// calls.sh's stderr in a reply, and an extractor's in an error message.
const ERR_CHARS = 2000;
const READ_ERR_CHARS = 200;
// How long one extractor call may run (a 16 MiB chunk takes about 1.5 s).
const RUN_MS = 120000;
// How long a session's watchers stay after its last follow returned.
const WATCH_KEEP_MS = 30000;
// Sessions no request asked for in KEEP_MS are let go, and past IDLE_KEEP sessions unused for
// ACTIVE_MS the oldest go first; one with a follow out or a read going stays. A cursor from
// before is answered as replaced (retired below).
const KEEP_MS = 600000;
const ACTIVE_MS = 60000;
const IDLE_KEEP = 4;
// The big turns kept as text per session, so every piece of one comes from one version of it.
const SNAPS = 2;
// The ledger: how many turns' rows one request builds at most (2,000 turns took about 70 ms),
// and how many it builds before it lets the server's other requests run.
export const LEDGER_TURNS = 2000;
export const LEDGER_SLICE = 200;
// A push's room for its own fields beside the turns reply it carries, and the start of that
// reply's line, which the push leaves out (subscribe).
const PUSH_ROOM = 1024;
const PUSH_PREFIX = '{"id":null,"v":1,"ok":';

const CORE = join(dirname(fileURLToPath(import.meta.url)), "..", "core");
const script = (name) => join(CORE, name);

class ReadFailed extends Error {
  constructor(code, stderr) {
    super(`The extractor stopped (exit ${code}): ${String(stderr ?? "").trim().slice(0, READ_ERR_CHARS) || "no message"}`);
    this.code = code;
  }
}

// An extractor that runs past ms is ended, with every process it started (its own process
// group), and gives exit 124, so a stalled read fails and lets go of its session.
function run(args, env, ms = RUN_MS) {
  return new Promise((resolve) => {
    let timer = null;
    let settled = false;
    const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); resolve(r); };
    const child = execFile("sh", args, { encoding: "utf8", maxBuffer: MAX_BUFFER, env, detached: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") || (err && typeof err.code !== "number" ? String(err.message) : "") });
    });
    timer = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
      done({ code: 124, stdout: "", stderr: `the extractor ran past ${ms} ms` });
    }, ms);
  });
}

// What one chunk of the session takes to read, as main.js readArgs (no output ceiling).
function readArgs(e, offset, chunk) {
  if (e.harness === "opencode") return [script("opencode.sh"), "read", e.db, e.oid, String(offset), String(chunk)];
  if (e.harness === "claude") return [script("extract.sh"), e.file, String(offset), String(chunk)];
  return [script("extract.sh"), e.file, String(offset), String(chunk), e.harness];
}

// Reads s from its offset to the end, chunk by chunk, as main.js Threads.read does (the loop at
// main.js:2903): parse, missing stops, a replaced file starts over, head, size, rewind, skipped,
// times stamped once loaded (Cursor), apply, offset. No budget, no slicing: the session is
// whole between two awaits. onChunk runs after each applied chunk.
export async function readTo(e, { now = Date.now, onChunk = null, restart } = {}) {
  const s = e.s;
  let chunk = CHUNK;
  let cap = READ_CHUNK;
  let retried = false;
  while (chunk) {
    let c;
    try {
      const r = await run(readArgs(e, s.offset, chunk), e.env, e.runMs);
      if (r.code !== 0) throw new ReadFailed(r.code, r.stderr);
      c = parseChunk(r.stdout);
    } catch (err) {
      // One more try with a quarter of the bytes before the error, as the mod does.
      if (retried) throw err;
      retried = true;
      chunk = Math.max(1 << 20, Math.floor(chunk / 4));
      continue;
    }
    retried = false;
    if (c.missing) { s.missing = true; break; }
    s.missing = false;
    if (replaced(s, c)) {
      restart(e);
      chunk = CHUNK;
      cap = READ_CHUNK;
      continue;
    }
    if (c.head && !s.head) s.head = c.head;
    s.size = c.size;
    if (c.rewind) rewindTail(s);
    if (c.skipped) { s.skipped = { lines: (s.skipped?.lines ?? 0) + 1, bytes: (s.skipped?.bytes ?? 0) + c.skipped }; noteSkip(s, c.skipped); }
    if (s.clock && s.loaded) {
      const at = now();
      for (const ev of c.events) if (ev.k === "p" || ev.k === "d" || ev.k === "i") ev.at = at;
    }
    for (const ev of c.events) apply(s, ev);
    s.offset += c.used;
    if (s.offset < s.size) cap = readCap(cap, c.cut, chunk, CHUNK);
    chunk = nextChunk(s, c.used, chunk, Math.min(cap, chunk * 2));
    onChunk?.();
  }
  s.loaded = true;
  s.error = null;
}

// A new session as the mod makes one: Cursor's turn times are the reader's own (main.js), and
// sender rules are the mod's, applied there (markTurn), so none here.
function freshSession(file, harness) {
  const s = newSession(file, file);
  if (harness === "cursor") s.clock = {};
  s.senders = null;
  return s;
}

// The page of turns a turns request gets: { n, big } markers for turns too large for one reply.
// base is the reply's bytes with no turns (the header, the newline, room for the next token),
// so a turn goes as big when it does not fit beside the header, however large that is.
function pageOf(s, from, since, max, base) {
  const parts = [];
  let used = base;
  let n = from;
  for (; n <= s.turns.length; n++) {
    const t = s.turns[n - 1];
    if (!t || (since != null && !(t.v > since))) continue;
    let json = JSON.stringify(toWire(t));
    let size = Buffer.byteLength(json) + 1;
    if (base + size > max) { json = JSON.stringify({ n: t.n, big: true }); size = Buffer.byteLength(json) + 1; }
    if (used + size > max && parts.length) break;
    parts.push(json);
    used += size;
  }
  return { parts, next: n <= s.turns.length ? n : null };
}

// A reply line with the turns' JSON put in as it is, so no turn is stringified twice.
function withList(id, ok, key, parts) {
  const mark = `@@${Math.random().toString(36).slice(2)}@@`;
  const line = JSON.stringify(reply(id, { ...ok, [key]: mark }));
  const list = `[${parts.join(",")}]`;
  return line.replace(JSON.stringify(mark), () => list);
}

// Starts the session over from the top (a replaced file), as main.js restart: the version goes
// on up, so a cursor from before it is replaced, and it is not loaded until that read ends.
export function restartSession(e) {
  const s = e.s;
  Object.assign(s, newSession(s.id, s.file), { version: s.version + 1, clock: s.clock, senders: null, loaded: false });
  e.base = s.version;
}

export function createServer({ hash = "dev", gen, now = Date.now, env = process.env, keepMs = KEEP_MS, runMs = RUN_MS, ledgerTurns = LEDGER_TURNS, ledgerSlice = LEDGER_SLICE } = {}) {
  const GEN = gen ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
  const sessions = new Map();
  // The version each session let go of had, by file: one asked for again starts above it, so a
  // cursor or next token from before is stale.
  const retired = new Map();
  const timers = new Set();
  let closed = false;
  let subs = 0;

  const later = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    timers.add(t);
    return t;
  };
  const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };
  const sleep = (ms) => new Promise((r) => later(ms, r));

  function entryOf(req) {
    let e = sessions.get(req.file);
    if (!e) {
      const s = freshSession(req.file, req.harness);
      s.version = retired.has(req.file) ? retired.get(req.file) + 1 : 0;
      e = { file: req.file, harness: req.harness, db: req.db ?? null, oid: req.oid ?? null, env, runMs, s, base: s.version, reading: null, again: false, follows: new Set(), watch: null, fresh: [], keep: null, snaps: new Map(), ledger: null, used: 0 };
      sessions.set(req.file, e);
    }
    e.used = now();
    sweep(e);
    return e;
  }
  // Lets go of the sessions no request wants (see KEEP_MS), never cur, the one being asked for.
  function sweep(cur) {
    const t = now();
    const active = Math.min(ACTIVE_MS, keepMs);
    const idle = [...sessions.values()].filter((e) => e !== cur && !e.follows.size && !e.reading && t - e.used >= active).sort((a, b) => a.used - b.used);
    idle.forEach((e, i) => { if (t - e.used >= keepMs || idle.length - i > IDLE_KEEP) forget(e); });
  }
  function forget(e) {
    if (e.watch) { e.watch(); e.watch = null; }
    cancel(e.keep);
    sessions.delete(e.file);
    retired.set(e.file, e.s.version);
  }

  // Reads what is new, once at a time: a pull asked for while one runs runs again after it.
  function pull(e) {
    if (e.reading) { e.again = true; return e.reading; }
    e.reading = (async () => {
      try {
        do {
          e.again = false;
          await readTo(e, { now, restart: restartSession, onChunk: () => wake(e) });
        } while (e.again && !closed);
      } finally {
        e.reading = null;
        wake(e);
      }
    })();
    e.reading.catch(() => {});
    return e.reading;
  }
  // Waits for a pull, at most ms; rejects when the pull failed within that time.
  async function pulled(e, ms) {
    let t = null;
    const timeout = new Promise((r) => { t = later(ms, r); });
    try { await Promise.race([pull(e), timeout]); } finally { cancel(t); }
  }

  // Whether a cursor is from another daemon, a version this one never had, before a restart,
  // another file's head, or past the end of a file that shrank.
  function stale(e, cursor) {
    if (!cursor) return true;
    const q = parseSeq(cursor.seq);
    const s = e.s;
    return !q || q.gen !== GEN || q.version > s.version || q.version < e.base
      || (cursor.head ?? null) !== (s.head ?? null) || cursor.offset > s.offset;
  }

  const state = (e) => ({ loaded: Boolean(e.s.loaded), missing: Boolean(e.s.missing) });

  async function open(req) {
    const e = entryOf(req);
    await pulled(e, req.wait_ms ?? WAIT_DEFAULT);
    const s = e.s;
    return JSON.stringify(reply(req.id, { session: wireSession(s), count: s.turns.length, ...state(e), offset: s.offset, size: s.size ?? null, cursor: cursorOf(s, GEN) }));
  }

  async function turns(req) {
    const e = entryOf(req);
    let from = 1;
    let version = null;
    if (req.next != null) {
      const t = parseNext(req.next);
      if (!t || t.gen !== GEN) return JSON.stringify(failure(req.id, "bad_cursor", "a next token from another server"));
      if (t.version < e.base) return JSON.stringify(failure(req.id, "bad_cursor", "the session was read again from the top while it was paged"));
      from = t.n;
      version = t.version;
    } else await pulled(e, req.wait_ms ?? WAIT_DEFAULT);
    return page(e, req, req.max ?? CAP, from, version);
  }
  // A turns reply line for the session as it is now, from turn `from` on, the turns changed
  // since req.since; version: the one page 1 had, for a later page. Also a push's body.
  function page(e, req, max, from, version) {
    const s = e.s;
    const repl = req.since != null && stale(e, req.since);
    const since = req.since == null || repl ? null : parseSeq(req.since.seq).version;
    // The cursor is the session's state at page 1; a later page's token carries that version.
    const v1 = version ?? s.version;
    const cursor = version == null ? cursorOf(s, GEN) : { head: s.head ?? null, offset: s.offset, seq: `${GEN}.${v1}` };
    const ok = { session: wireSession(s), count: s.turns.length, next: null, cursor, ...state(e), replaced: repl };
    const base = Buffer.byteLength(withList(req.id, ok, "turns", [])) + 1 + 64;
    const pg = pageOf(s, from, since, max, base);
    ok.next = pg.next ? nextToken(GEN, v1, pg.next) : null;
    const line = withList(req.id, ok, "turns", pg.parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session header alone is over the reply limit"));
    return line;
  }

  async function turn(req) {
    const e = entryOf(req);
    if (!e.s.loaded && !e.reading) await pulled(e, WAIT_DEFAULT);
    const s = e.s;
    if (req.n > s.turns.length) return JSON.stringify(failure(req.id, "bad_request", `turn ${req.n} is past the last, ${s.turns.length}`));
    // A later piece (at past 0, with the tv the first piece gave) is cut from the text that piece
    // was, kept in e.snaps, even when the turn changed since; the first piece, or one whose text
    // is no longer kept, from the turn as it is now, with its version as tv.
    const t = s.turns[req.n - 1];
    const key = (v) => `${req.n}.${v}`;
    const old = (req.at ?? 0) > 0 && req.tv != null ? e.snaps.get(key(req.tv)) : undefined;
    const tv = old === undefined ? t.v : req.tv;
    const all = old ?? JSON.stringify(toWire(t));
    if (old === undefined) {
      e.snaps.delete(key(tv));
      e.snaps.set(key(tv), all);
      while (e.snaps.size > SNAPS) e.snaps.delete(e.snaps.keys().next().value);
    }
    const at = Math.min(req.at ?? 0, all.length);
    const room = CAP - 1 - Buffer.byteLength(JSON.stringify(reply(req.id, { n: req.n, json: "", at, of: all.length, tv })));
    // As many chars as fit once escaped; never half a surrogate pair.
    let len = Math.min(all.length - at, room);
    let line = "";
    for (;;) {
      if (len > 0 && at + len < all.length) {
        const c = all.charCodeAt(at + len - 1);
        if (c >= 0xd800 && c <= 0xdbff) len--;
      }
      line = JSON.stringify(reply(req.id, { n: req.n, json: all.slice(at, at + len), at, of: all.length, tv }));
      const size = Buffer.byteLength(line) + 1;
      if (size <= CAP || len <= 1) break;
      len = Math.max(1, Math.floor(len * (CAP - 1024) / size));
    }
    return line;
  }

  // calls.sh as the mod runs it ([--tail] [--detail] file harness ids...). A stdout that does not
  // fit keeps whole lines, and every id with a line left out goes to rest, all its lines dropped.
  async function calls(req, detail) {
    const ids = detail ? [callOf(req)] : req.ids;
    const args = [script("calls.sh"), ...(req.tail ? ["--tail"] : []), ...(detail ? ["--detail"] : []), req.file, req.harness, ...ids];
    const r = await run(args, env, runMs);
    const ok = { code: r.code, stdout: r.stdout, stderr: r.stderr.slice(0, ERR_CHARS), rest: [] };
    let line = JSON.stringify(reply(req.id, ok));
    if (Buffer.byteLength(line) + 1 <= CAP) return line;
    const lines = r.stdout.split("\n").filter(Boolean);
    const lineId = (l) => { try { return String(JSON.parse(l).id); } catch { return null; } };
    let used = Buffer.byteLength(JSON.stringify(reply(req.id, { ...ok, stdout: "", rest: ids }))) + 1;
    const kept = [];
    const rest = new Set();
    for (const l of lines) {
      const size = Buffer.byteLength(JSON.stringify(l)) - 2 + 2;
      if (rest.size || used + size > CAP) { rest.add(lineId(l)); continue; }
      kept.push(l);
      used += size;
    }
    const out = kept.filter((l) => !rest.has(lineId(l)));
    ok.stdout = out.length ? `${out.join("\n")}\n` : "";
    ok.rest = ids.filter((id) => rest.has(id));
    line = JSON.stringify(reply(req.id, ok));
    return line;
  }

  // Follow: the session's watchers, kept while follows come.
  function wake(e) { for (const f of e.follows) f.check(); }
  function watchOn(e) {
    cancel(e.keep);
    e.keep = null;
    if (e.watch) return;
    const changed = () => { if (e.follows.size) pull(e).catch(() => {}); };
    const stops = [watchSession({ file: e.file, harness: e.harness, db: e.db }, changed)];
    if (e.harness !== "opencode") {
      stops.push(watchFolder(dirname(e.file), (paths) => {
        for (const p of paths) if (p !== e.file && !e.fresh.includes(p)) e.fresh.push(p);
        if (e.fresh.length) wake(e);
      }, { skip: basename(e.file) }));
    }
    e.watch = () => { for (const stop of stops) stop(); };
  }
  function watchDone(e) {
    if (e.follows.size || !e.watch) return;
    cancel(e.keep);
    e.keep = later(WATCH_KEEP_MS, () => { if (!e.follows.size && e.watch) { e.watch(); e.watch = null; e.fresh = []; } });
  }

  async function follow(req) {
    const e = entryOf(req);
    watchOn(e);
    const start = now();
    const wasMissing = Boolean(e.s.missing);
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const f = {};
      const finish = (woke) => {
        if (done) return;
        done = true;
        cancel(timer);
        e.follows.delete(f);
        const fresh = woke === "new" ? e.fresh.splice(0) : [];
        const s = e.s;
        resolve(JSON.stringify(reply(req.id, { woke, cursor: cursorOf(s, GEN), count: s.turns.length, fresh, replaced: stale(e, req.cursor) })));
        watchDone(e);
      };
      f.check = () => {
        if (done || closed) return finish("timeout");
        if (e.reading) return;
        const s = e.s;
        if (stale(e, req.cursor) || (s.version > parseSeq(req.cursor.seq).version && !s.missing)) return finish("change");
        if (s.missing && !wasMissing) return finish("missing");
        if (e.fresh.length) return finish("new");
      };
      e.follows.add(f);
      timer = later(Math.max(0, req.wait_ms - (now() - start)), () => finish("timeout"));
      // What is already on disk first: a cursor behind it returns at once.
      pull(e).then(f.check, () => f.check());
    });
  }

  // ledger: the Trajectory's rows, totals and filters, made by core/ledger.js as the pane makes
  // them (one session, in place 0), newest first in pages. The rows of a session's state (its
  // version and whether it is read to its end) are built once and kept on the session until
  // that state changes. Only the newest turn's rows differ with going, so every other turn is
  // built once for both, and two clients that say going differently go on from each other's
  // build. A request builds at most ledgerTurns turns, newest first, and lets the other
  // requests run every ledgerSlice: one that does not finish answers partial with no rows and a
  // next, and the build goes on only when the client asks again, so a client that stops asking
  // has cancelled.
  const breath = () => new Promise((r) => setImmediate(r));
  const ledgerKey = (s) => `${s.version}.${s.loaded ? 1 : 0}`;
  // { b, d }: the session's build, and d its rows for this going ({ rows, totals, views }), or
  // null when they are not all made yet.
  async function ledgerBuilt(e, going) {
    const g = going ? 1 : 0;
    let budget = ledgerTurns;
    for (;;) {
      const s = e.s;
      const key = ledgerKey(s);
      let b = e.ledger;
      if (!b || b.key !== key) {
        const all = ledgerItems([s]);
        // The agent is the session's (the pane's rule for a call with no result time). tails:
        // the newest turn's rows with going off and on; done: the whole list for each.
        b = e.ledger = { key, all, outs: new Array(all.length), at: all.length, ends: agentWritesEnds(e.harness) || sessionHasEnds(s), tails: [null, null], done: [null, null] };
      }
      if (b.done[g]) return { b, d: b.done[g] };
      const last = b.all.length - 1;
      // going is taken only for a turn that can be running: the newest of a session read to its
      // end, with no end of its own (the running rule's open, core/ledger.js turnRunning).
      const made = (i, live) => { const { x, turn } = b.all[i]; return ledgerTurn(x, turn, 0, live && Boolean(x.loaded) && !turn.done, { ends: b.ends, reading: readingTurn(x, turn) }); };
      let moved = false;
      while (b.at > 0 && budget > 0 && !moved) {
        const i = --b.at;
        if (i === last) b.tails[g] = made(i, going);
        else b.outs[i] = made(i, false);
        budget--;
        if (b.at > 0 && budget > 0 && (last - i + 1) % ledgerSlice === 0) {
          await breath();
          // A read that went on meanwhile changed the session: its rows are made again.
          moved = closed || e.ledger !== b || ledgerKey(e.s) !== key;
        }
      }
      if (closed) return { b, d: null };
      if (moved) continue;
      // Another request finished these rows meanwhile.
      if (b.done[g]) return { b, d: b.done[g] };
      if (b.at > 0) return { b, d: null };
      if (last >= 0) {
        b.tails[g] ??= made(last, going);
        b.outs[last] = b.tails[g];
      }
      const rows = ledgerJoin(b.all, b.outs);
      const totals = ledgerTotals(rows);
      const wire = wireTotals(totals);
      b.done[g] = { rows, totals: wire, size: Buffer.byteLength(JSON.stringify(wire)), views: new Map() };
      return { b, d: b.done[g] };
    }
  }
  async function ledger(req) {
    const e = entryOf(req);
    let end = null;
    const t = req.next != null ? parseLedgerToken(req.next) : null;
    const again = () => (t && t.version < e.base ? JSON.stringify(failure(req.id, "bad_cursor", "the session was read again from the top while it was paged")) : null);
    if (req.next != null) {
      if (!t || t.gen !== GEN) return JSON.stringify(failure(req.id, "bad_cursor", "a next token from another server"));
      if (again()) return again();
      end = t.end;
    } else await pulled(e, req.wait_ms ?? WAIT_DEFAULT);
    const going = req.going === true;
    const filter = { ...ALL_ROWS, ...(req.filter ?? {}) };
    const { b, d } = await ledgerBuilt(e, going);
    // The build lets other requests run: one of them may have read the session again from the top.
    if (again()) return again();
    e.used = now();
    const s = e.s;
    const seq = cursorOf(s, GEN).seq;
    const max = req.max ?? CAP;
    const ok = { lv: LEDGER_V, count: 0, totals: null, filter, listed: null, of: null, next: null, seq, partial: false, ...state(e) };
    if (!d) {
      // Not built yet: no rows, how far it is, and a next that asks for the same page again.
      Object.assign(ok, { partial: true, built: b.all.length - b.at, turns: b.all.length, next: ledgerToken(GEN, s.version, end) });
      return withList(req.id, ok, "rows", []);
    }
    const fk = JSON.stringify(filter);
    let view = d.views.get(fk);
    if (!view) { view = filterRows(d.rows, filter); d.views.set(fk, view); }
    // The totals' three lists of row keys grow with the session: past a quarter of the reply
    // they go as null, so a page always has room for rows (the filter still lists those rows).
    ok.totals = d.size > max / LEDGER_LISTS ? { ...d.totals, fails: null, users: null, partial: null } : d.totals;
    ok.listed = view.n;
    ok.of = view.rows.length;
    // The page: the rows before `end` in the list, the newest first, as many as limit and max
    // allow, sent in the list's order. A row too large for a reply goes as { kind, key, n, big }.
    const limit = req.limit ?? LEDGER_PAGE;
    const base = Buffer.byteLength(withList(req.id, ok, "rows", [])) + 1 + 64;
    const parts = [];
    let used = base;
    let i = Math.min(end ?? view.rows.length, view.rows.length);
    while (i > 0 && parts.length < limit) {
      const r = view.rows[i - 1];
      let json = JSON.stringify(wireRow(r));
      let size = Buffer.byteLength(json) + 1;
      if (base + size > max) { json = JSON.stringify({ kind: r.kind, key: r.key, n: r.turn?.n ?? r.n ?? null, big: true }); size = Buffer.byteLength(json) + 1; }
      if (used + size > max && parts.length) break;
      parts.push(json);
      used += size;
      i--;
    }
    parts.reverse();
    ok.count = parts.length;
    ok.next = i > 0 ? ledgerToken(GEN, s.version, i) : null;
    const line = withList(req.id, ok, "rows", parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session's totals alone are over the reply limit"));
    return line;
  }

  // A subscription, for a WebSocket connection (server/ws.js): the session's watchers stay on
  // while it lasts (it counts as a follow), and notify() is called whenever it may have
  // something to send. The connection calls take() when it has credit: the next event, made of
  // everything since the last one taken (so what happened while it had none is one event), or
  // null. Events: new (transcripts new in the folder), replaced (the subscriber's cursor is
  // stale), ended (the file is gone), and appended or updated, whose ok is what turns { since }
  // answers, as JSON text. close() ends it.
  function subscribe(req, notify) {
    const e = entryOf(req);
    watchOn(e);
    const sub = { id: ++subs, since: req.cursor ?? null, count: null, told: new Set(e.fresh), missing: Boolean(e.s.missing), done: false };
    sub.check = () => { if (!sub.done && !closed && !e.reading) notify(); };
    e.follows.add(sub);
    pull(e).then(sub.check, sub.check);
    const take = () => {
      if (sub.done || e.reading) return null;
      e.used = now();
      const s = e.s;
      const fresh = e.fresh.filter((p) => !sub.told.has(p));
      if (fresh.length) {
        for (const p of fresh) sub.told.add(p);
        return { kind: "new", since: sub.since, ok: JSON.stringify({ fresh, cursor: cursorOf(s, GEN) }) };
      }
      if (sub.since && stale(e, sub.since)) {
        const since = sub.since;
        sub.since = cursorOf(s, GEN);
        sub.count = s.turns.length;
        return { kind: "replaced", since, ok: JSON.stringify({ cursor: sub.since, count: s.turns.length }) };
      }
      if (s.missing) {
        if (sub.missing) return null;
        sub.missing = true;
        return { kind: "ended", since: sub.since, ok: JSON.stringify({ cursor: cursorOf(s, GEN), missing: true }) };
      }
      sub.missing = false;
      if (sub.since && s.version <= parseSeq(sub.since.seq).version) return null;
      const since = sub.since;
      const line = page(e, { id: null, since }, CAP - PUSH_ROOM, 1, null);
      if (!line.startsWith(PUSH_PREFIX)) return null;
      const grew = sub.count == null || s.turns.length > sub.count;
      sub.count = s.turns.length;
      sub.since = cursorOf(s, GEN);
      return { kind: grew ? "appended" : "updated", since, ok: line.slice(PUSH_PREFIX.length, -1) };
    };
    const close = () => {
      if (sub.done) return;
      sub.done = true;
      e.follows.delete(sub);
      watchDone(e);
    };
    return { id: sub.id, take, close };
  }

  async function handle(input) {
    let req = input;
    if (typeof input === "string") {
      try { req = JSON.parse(input); } catch { return JSON.stringify(failure(null, "bad_json", "the line is not JSON")); }
    }
    const id = idOf(req);
    const bad = check(req);
    if (bad) return JSON.stringify(failure(id, bad.code, bad.message));
    try {
      switch (req.op) {
        case "hello": return JSON.stringify(reply(id, { server: "agent-threads", v: V, hash, gen: GEN, node: process.versions.node, pid: process.pid, cap: CAP, ops: OPS, methods: { ledger: LEDGER_V } }));
        case "open": return await open(req);
        case "turns": return await turns(req);
        case "turn": return await turn(req);
        case "calls": return await calls(req, false);
        case "detail": return await calls(req, true);
        case "follow": return await follow(req);
        case "ledger": return await ledger(req);
      }
    } catch (err) {
      if (err instanceof ReadFailed) return JSON.stringify(failure(id, "read_failed", err.message));
      return JSON.stringify(failure(id, "internal", String(err?.message ?? err).slice(0, READ_ERR_CHARS)));
    }
    return JSON.stringify(failure(id, "unknown_op", "unknown op"));
  }

  function close() {
    closed = true;
    for (const e of sessions.values()) { for (const f of [...e.follows]) f.check(); if (e.watch) { e.watch(); e.watch = null; } }
    for (const t of timers) clearTimeout(t);
    timers.clear();
  }

  // Whether a follow waits (the daemon does not idle out meanwhile).
  const waiting = () => [...sessions.values()].some((e) => e.follows.size > 0);

  // How many sessions it holds now.
  const count = () => sessions.size;

  return { handle, close, waiting, count, subscribe, gen: GEN, sleep };
}
