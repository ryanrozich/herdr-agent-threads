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
import { apply, newSession, nextChunk, noteSkip, parseChunk, readCap, remarkSenders, replaced, rewindTail } from "../core/turns.js";
import { countSender, parseSenders } from "../core/senders.js";
import { CAP, CHECK_MAX, V, WAIT_DEFAULT, OPS, callOf, check, idOf, cursorOf, failure, nextToken, parseNext, parseSeq, reply, toWire, wireSession } from "./protocol.js";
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
// A push's room for its own fields beside the turns reply it carries, and the start of that
// reply's line, which the push leaves out (subscribe).
const PUSH_ROOM = 1024;
// How long the server marks or counts turns by sender rules before it lets other requests in:
// a rule may take many steps on a prompt (core/senders.js senderCost), so marking goes on after
// a pause, and one senders.check stops there and says where to go on from.
const SENDERS_MS = 25;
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
// the sender rules are those a client sent for the file with open (setSenders), or none: the
// mod then marks the turns it pulls itself (markTurn).
function freshSession(file, harness, senders = null) {
  const s = newSession(file, file);
  if (harness === "cursor") s.clock = {};
  s.senders = senders;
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
  Object.assign(s, newSession(s.id, s.file), { version: s.version + 1, clock: s.clock, senders: s.senders ?? null, loaded: false });
  e.base = s.version;
}

export function createServer({ hash = "dev", gen, now = Date.now, env = process.env, keepMs = KEEP_MS, runMs = RUN_MS, markMs = SENDERS_MS } = {}) {
  const GEN = gen ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
  const sessions = new Map();
  // The version each session let go of had, by file: one asked for again starts above it, so a
  // cursor or next token from before is stale.
  const retired = new Map();
  // The sender rules a client sent for a file with open, by file: { sig, rules, notes }. Kept
  // for the server's run, so a session let go of and named again is marked as it was.
  const senders = new Map();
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
      const s = freshSession(req.file, req.harness, senders.get(req.file)?.rules ?? null);
      s.version = retired.has(req.file) ? retired.get(req.file) + 1 : 0;
      e = { file: req.file, harness: req.harness, db: req.db ?? null, oid: req.oid ?? null, env, runMs, s, base: s.version, reading: null, again: false, follows: new Set(), watch: null, fresh: [], keep: null, snaps: new Map(), used: 0, marking: 0 };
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
    const idle = [...sessions.values()].filter((e) => e !== cur && !e.follows.size && !e.reading && !e.marking && t - e.used >= active).sort((a, b) => a.used - b.used);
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
  const pulled = (e, ms) => within(pull(e), ms);
  // Waits for a promise, at most ms; rejects when it failed within that time.
  async function within(p, ms) {
    let t = null;
    const timeout = new Promise((r) => { t = later(ms, r); });
    try { await Promise.race([p, timeout]); } finally { cancel(t); }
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

  // The file's sender rules from an open's senders list (the settings file's form), compiled by
  // the mod's own parseSenders. New rules mark the turns read so far again (turns.js
  // remarkSenders: a turn whose sender changes takes the session's next version, so every
  // client's cursor sees it), markMs at a time with other requests let in between, and the
  // turns read from then on as they are made. A later list for the same file ends an earlier
  // one's marking. The session is not let go of while it is marked (sweep). Returns the file's
  // rules; marking is the promise of the marking still going, or null.
  function setSenders(e, list) {
    const sig = JSON.stringify(list);
    let cur = senders.get(e.file);
    if (cur?.sig === sig) return cur;
    const p = parseSenders(list);
    const mine = { sig, rules: p.rules, notes: p.notes, marking: null };
    cur = mine;
    senders.set(e.file, mine);
    e.s.senders = mine.rules;
    e.marking++;
    let done = false;
    const mark = async () => {
      try {
        for (let i = 0; i < e.s.turns.length && senders.get(e.file) === mine && !closed;) {
          i = remarkSenders(e.s, mine.rules, i, performance.now() + markMs);
          if (i < e.s.turns.length) await new Promise((r) => setImmediate(r));
        }
      } finally {
        done = true;
        e.marking--;
        mine.marking = null;
        wake(e);
      }
    };
    // A session that takes one pass is marked before this returns.
    const going = mark();
    going.catch(() => {});
    if (!done) mine.marking = going;
    return cur;
  }

  async function open(req) {
    const e = entryOf(req);
    const ms = req.wait_ms ?? WAIT_DEFAULT;
    const start = now();
    let marked = null;
    if (req.senders != null) {
      const cur = setSenders(e, req.senders);
      marked = { rules: cur.rules.length, notes: cur.notes };
      // The marking is waited for like the read, within wait_ms between them, counted from
      // before the first pass: the turns marked after the reply take a later version, so the
      // client gets them as changes.
      const left = ms - (now() - start);
      if (cur.marking && left > 0) await within(cur.marking, left);
    }
    await pulled(e, marked ? Math.max(0, ms - (now() - start)) : ms);
    const s = e.s;
    return JSON.stringify(reply(req.id, { session: wireSession(s), count: s.turns.length, ...state(e), offset: s.offset, size: s.size ?? null, cursor: cursorOf(s, GEN), ...(marked ? { senders: marked } : {}) }));
  }

  // How many typed turns one rule matches, alone, and the newest of them (core/senders.js
  // countSender, the count the mod's settings card makes): from turn `from`, at most max turns
  // and SENDERS_MS a request. next is the turn to go on from, or null at the end.
  async function sendersCheck(req) {
    const p = parseSenders([{ ...req.rule, on: true }]).list[0];
    if (!p.rule) return JSON.stringify(failure(req.id, "bad_request", `rule: ${p.why ?? "not a rule"}`));
    const e = entryOf(req);
    // The turns the server holds, with no read of the file for each count (a card asks once an
    // edit): only a session not read to its end yet is waited for.
    if (!e.s.loaded) await pulled(e, req.wait_ms ?? WAIT_DEFAULT);
    const s = e.s;
    const from = Math.min((req.from ?? 1) - 1, s.turns.length);
    const c = countSender(s.turns, p.rule, from, req.max ?? CHECK_MAX, performance.now() + SENDERS_MS);
    return JSON.stringify(reply(req.id, { hits: c.hits, of: c.of, last: c.last, next: c.next < s.turns.length ? c.next + 1 : null, count: s.turns.length, ...state(e), cursor: cursorOf(s, GEN) }));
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
        case "hello": return JSON.stringify(reply(id, { server: "agent-threads", v: V, hash, gen: GEN, node: process.versions.node, pid: process.pid, cap: CAP, ops: OPS }));
        case "open": return await open(req);
        case "turns": return await turns(req);
        case "turn": return await turn(req);
        case "calls": return await calls(req, false);
        case "detail": return await calls(req, true);
        case "follow": return await follow(req);
        case "senders.check": return await sendersCheck(req);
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
