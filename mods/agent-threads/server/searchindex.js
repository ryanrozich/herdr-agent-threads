// agent-threads session server: a trigram index of one session's searchable text, so a search
// of a very long session reads a few rows instead of every turn. It is a cache and nothing
// depends on it: index.js scans whenever there is no index, the index is not ready, the query
// is one it cannot answer, or anything here fails.
//
// One SQLite file per session in the folder the daemon names (cacheDir: the user's cache
// folder, agent-threads/search, 0700), made with Node's own node:sqlite. A runtime with no
// node:sqlite, or whose SQLite has no FTS5 with the trigram tokenizer (Node before 22.16, and
// 23), is found by trying once (probe), and the server then only scans.
//
// A row per turn: rowid is the turn's number, and its text is every text matchPlace looks at
// for that turn (core/turns.js searchTexts), lower-cased as the scan lower-cases. The rows
// table has a hash of each row's text, so a later server compares a turn with its row and
// writes only the rows that differ. A turn whose text
// is over rowMax characters is not indexed and is always looked at directly (big), so one
// write never holds the server long. An index can name a turn that does not match (SQLite
// folds a few letters the scan does not) and never leaves one out, so index.js checks each
// turn it names with matchPlace: the result is the scan's.
//
// The file is as private as the transcript. FTS5 keeps every three characters of a row with
// their place, so the turns' text can be read back from it (no copy of the text as such is
// stored, but that is no protection). So: the folder is 0700 and each file 0600, never beside
// a transcript; an index goes when its session file is gone, or its OpenCode session is deleted
// (at once in the server that reads the session, else the next time the folder is tidied), when
// it was not used in maxAgeMs (14 days), and when the index is turned off (capBytes 0:
// THREADS_SEARCH_INDEX=0).
//
// Which sessions: one whose file is minBytes or more. OpenCode keeps every session in one
// database, and its size here is a count of prompts, so there it is the bytes of the session's
// own rows (weigh), asked of the database in a process of its own that no search waits for.
//
// When it writes: only for a search. A search starts the first build and, later, one pass
// over the turns that changed since the last; a read of new lines writes nothing, so a turn
// that is still growing costs nothing until someone searches. A pass works in slices and
// waits between them (pause) until the server answers no request, so a search is not slowed
// by a build.
//
// Disk: the folder is kept to capBytes (2 GiB) of index files. Before a build the size is
// guessed from the text (EST bytes per character; text of ids and hashes takes several times
// that) and a session that would not fit gets no index. The folder is then measured every
// CHECK_SLICES slices and when a pass that wrote ends: the indexes least recently used go
// first, and an index that still does not fit is dropped. Between two measures it can pass
// the size by what CHECK_SLICES slices write (a few MB). The folder is tidied when an index
// opens and once an hour while a server reads sessions: files of an older index version,
// unused ones and ones whose session is gone are removed then. Every daemon (one per mod
// version) shares the folder, so a file another one has open is never removed (peek); it
// counts toward the size while it is there.
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { searchHead, searchTexts } from "../core/turns.js";
import { turnBy } from "../core/held.js";

// The version of the file's layout and of what a row's text is: another version's file is removed.
export const INDEX_V = 1;
// The session's size from which an index is built (test/search-index-bench.js has the
// numbers), the folder's most bytes, and how long an unused index stays.
export const MIN_BYTES = 200 * 1024 * 1024;
export const CAP_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_AGE_MS = 14 * 86400000;
// A turn with more text than this is looked at directly, never indexed (about 0.1 s to write).
export const ROW_MAX = 262144;
// The characters one slice of a build writes before it lets the server's requests run.
export const SLICE_CHARS = 65536;
// And at most this many rows, whatever their text.
export const SLICE_ROWS = 2000;
// Index bytes per character of text, for the estimate before a build (measured 2.8 to 3.4).
export const EST = 3.5;
// How long an OpenCode session found too small for an index is not asked about again.
export const WEIGH_MS = 600000;
const CHECK_SLICES = 8;
const TOUCH_MS = 3600000;
const NAME = /^([0-9a-f]{32})\.v(\d+)\.sqlite(-wal|-shm|-journal)?$/;

// The folder the indexes go in: the user's cache folder, as the daemon's run folder falls
// back to (~/.cache/agent-threads).
export function cacheDir(env = process.env) {
  const xdg = env.XDG_CACHE_HOME;
  const home = env.HOME ?? homedir();
  const base = xdg?.startsWith("/") ? xdg : process.platform === "darwin" ? join(home, "Library", "Caches") : join(home, ".cache");
  return join(base, "agent-threads", "search");
}

// node:sqlite's DatabaseSync when this runtime can hold a trigram index, else null. Node 22
// to 24 print an ExperimentalWarning when the module loads; that one line is kept off stderr.
let probed;
export function probe() {
  probed ??= (async () => {
    const emit = process.emitWarning;
    process.emitWarning = (w, ...rest) => (/sqlite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram', content='', contentless_delete=1)");
        db.prepare("INSERT INTO t(rowid, x) VALUES (?, ?)").run(7, "the cart total");
        db.prepare("DELETE FROM t WHERE rowid = ?").run(7);
        db.prepare("INSERT INTO t(rowid, x) VALUES (?, ?)").run(7, "the cart total");
        const hit = db.prepare("SELECT rowid FROM t WHERE t MATCH ? AND rowid > ? AND rowid <= ? ORDER BY rowid LIMIT ?").all('"art tot"', 0, 9, 5);
        return hit.length === 1 && Number(hit[0].rowid) === 7 ? DatabaseSync : null;
      } finally { db.close(); }
    } catch { return null; } finally { process.emitWarning = emit; }
  })();
  return probed;
}

// A row's text: what matchPlace reads for the turn, lower-cased piece by piece as it does. A
// NUL becomes a line end, since SQLite's text ends at one: a query with no NUL still finds
// everything it found before.
export function rowText(turns, turn) {
  const text = searchTexts(turns, turn).map((x) => String(x ?? "").toLowerCase()).join("\n");
  return text.includes("\u0000") ? text.replaceAll("\u0000", "\n") : text;
}
// Whether the index can answer for q: three characters or more once lower-cased, and no NUL.
export function indexable(q) {
  const needle = String(q).toLowerCase();
  if (needle.includes("\u0000")) return false;
  let n = 0;
  for (const _ of needle) if (++n >= 3) return true;
  return false;
}
const phrase = (q) => `"${String(q).toLowerCase().replaceAll('"', '""')}"`;
const hashOf = (text) => createHash("sha1").update(text).digest().subarray(0, 12);
const same = (a, b) => a != null && b != null && a.length === b.length && a.every((x, i) => x === b[i]);

// The index file's name for a session: a hash of what addresses it, and the index version.
export function nameOf(e) {
  const key = createHash("sha256").update([e.harness, e.file, e.db ?? "", e.oid ?? "", ...(e.side ? ["agent"] : [])].join("\u0000")).digest("hex").slice(0, 32);
  return `${key}.v${INDEX_V}.sqlite`;
}

// The folder, made 0700; false when it is a link, not a folder or another user's.
function ownFolder(dir) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    const uid = typeof process.getuid === "function" ? process.getuid() : st.uid;
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid) return false;
    if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
    return true;
  } catch { return false; }
}
// Removes one index's files (the database and SQLite's own beside it), named by NAME only.
function dropFiles(dir, name) {
  if (!NAME.test(name)) return;
  for (const tail of ["", "-wal", "-shm", "-journal"]) { try { unlinkSync(join(dir, `${name}${tail}`)); } catch {} }
}
// Marks an index as used now (the order the folder lets go of them in), and keeps it ours alone.
function touch(dir, name) {
  if (!NAME.test(name)) return;
  try { const t = new Date(); utimesSync(join(dir, name), t, t); chmodSync(join(dir, name), 0o600); } catch {}
}

// Whether the folder is there and this user's own (not a link): nothing is removed from another.
function isOwn(dir) {
  try {
    const st = lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink() && (typeof process.getuid !== "function" || st.uid === process.getuid());
  } catch { return false; }
}
// The one place an index's file is opened.
function openDb(Db, dir, name) {
  return new Db(join(dir, name));
}
// What an index's file says without taking it: { held: true } when a server has it open (its
// lock refuses the read), else { meta } with its meta rows, or {} for a file SQLite cannot read
// or one that is gone (another server removed it), which opening it would make again, empty.
function peek(Db, dir, name) {
  let db = null;
  try {
    statSync(join(dir, name));
    db = openDb(Db, dir, name);
    db.exec("PRAGMA busy_timeout = 0");
    return { meta: Object.fromEntries(db.prepare("SELECT k, v FROM meta").all().map((r) => [r.k, r.v])) };
  } catch (err) {
    return /locked|busy/i.test(String(err?.message)) ? { held: true } : {};
  } finally { try { db?.close(); } catch {} }
}
// Whether the session file an index was made for (meta's file) is gone.
function lost(file) {
  if (typeof file !== "string" || !file.startsWith("/")) return false;
  try { statSync(file); return false; } catch (err) { return err?.code === "ENOENT" || err?.code === "ENOTDIR"; }
}

// Every index in the folder: { name, bytes, used, v }, by its files that match NAME.
export function listIndexes(dir) {
  const out = new Map();
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m) continue;
    let st;
    try { st = statSync(join(dir, n)); } catch { continue; }
    const name = `${m[1]}.v${m[2]}.sqlite`;
    const g = out.get(name) ?? { name, bytes: 0, used: 0, v: Number(m[2]) };
    g.bytes += st.size;
    g.used = Math.max(g.used, st.mtimeMs);
    out.set(name, g);
  }
  return [...out.values()];
}

// Removes indexes of an older version, ones unused for maxAgeMs and (sessions true) ones whose
// session file is gone, then the least recently used until the folder is within cap. Never one
// named in keep (open in this server), and, given Db, never one another server has open (a
// newer version's is left to that version's server). Returns the bytes left, kept ones included.
export function tidy(dir, { cap = CAP_BYTES, maxAgeMs = MAX_AGE_MS, now = Date.now(), keep = [], Db = null, sessions = false } = {}) {
  if (!isOwn(dir)) return 0;
  let all = listIndexes(dir);
  const seen = new Map();
  const look = (g) => {
    if (!seen.has(g.name)) seen.set(g.name, Db ? peek(Db, dir, g.name) : {});
    return seen.get(g.name);
  };
  const gone = (g) => {
    if (keep.includes(g.name) || look(g).held) return;
    dropFiles(dir, g.name);
    all = all.filter((x) => x !== g);
  };
  for (const g of [...all]) {
    if (g.v < INDEX_V || now - g.used > maxAgeMs) gone(g);
    else if (sessions && g.v === INDEX_V && !keep.includes(g.name) && lost(look(g).meta?.file)) gone(g);
  }
  const total = () => all.reduce((sum, g) => sum + g.bytes, 0);
  for (const g of [...all].sort((a, b) => a.used - b.used)) {
    if (total() <= cap) break;
    gone(g);
  }
  return total();
}

// The indexes of one server. dir null (or no usable SQLite) means none: every call is then a
// no-op and cover() is 0. pause is the wait between two slices of a build (index.js passes one
// that also waits until no request is being answered). capBytes 0 turns the index off: nothing
// is built and the folder's files are removed. rows(op, db, session) asks an OpenCode database
// (core/opencode.sh bytes and has) and resolves to a number, or null when it cannot say.
export function createSearchIndex({ dir = null, minBytes = MIN_BYTES, capBytes = CAP_BYTES, maxAgeMs = MAX_AGE_MS, rowMax = ROW_MAX, sliceChars = SLICE_CHARS, sliceRows = SLICE_ROWS, now = Date.now, pause = () => new Promise((r) => setImmediate(r)), sqlite = probe, rows = async () => null } = {}) {
  // By session entry: { name, db, base, version, rows, big, ready, running, used, st }.
  const open = new Map();
  // Sessions that get no index while this server holds them, and why.
  const off = new WeakMap();
  // What an OpenCode session's rows take, by entry: { base, bytes, at, asking } (weigh).
  const weights = new WeakMap();
  let closed = false;
  let building = 0;
  // node:sqlite's DatabaseSync once a probe gave it, and when the folder was last tidied.
  let DbOf = null;
  let tidied = Number.NEGATIVE_INFINITY;

  const names = () => [...open.values()].map((ix) => ix.name);
  // The session file an index is for: the one whose loss makes the index go.
  const fileOf = (e) => (e.harness === "opencode" ? e.db : e.file) ?? "";
  // Whether the session is gone: its file, or in OpenCode's database every prompt it had.
  const gone = (e) => Boolean(e.s?.missing) || (e.harness === "opencode" && e.s?.size === 0);
  // Measures the folder, letting go of what it may: whether it is within its size.
  const fits = () => tidy(dir, { cap: capBytes, maxAgeMs, now: now(), keep: names(), Db: DbOf }) <= capBytes;
  // Tidies the folder at most once in TOUCH_MS, and only when it has an index (so a machine
  // that never had one does not load SQLite for this).
  function keepHouse() {
    const t = now();
    if (t - tidied < TOUCH_MS) return;
    tidied = t;
    if (!isOwn(dir) || !listIndexes(dir).length) return;
    sqlite().then((Db) => {
      DbOf = Db ?? null;
      if (closed) return;
      tidy(dir, { cap: capBytes, maxAgeMs, now: now(), keep: names(), Db: DbOf, sessions: true });
      if (DbOf) dropDeleted(DbOf);
    }, () => {});
  }
  // The indexes of OpenCode sessions that were deleted: their database is still there, so tidy
  // keeps them, and the database is asked, one index at a time. No answer leaves the index.
  async function dropDeleted(Db) {
    for (const { name, v } of listIndexes(dir)) {
      const ours = () => closed || names().includes(name);
      if (v !== INDEX_V || ours()) continue;
      const { oid, file } = peek(Db, dir, name).meta ?? {};
      if (!oid) continue;
      const has = await rows("has", file, oid).catch(() => null);
      if (has === 0 && !ours() && !peek(Db, dir, name).held) dropFiles(dir, name);
    }
  }

  function shut(e, { remove = false, why = null } = {}) {
    const ix = open.get(e);
    if (why) off.set(e, why);
    if (!ix) return;
    open.delete(e);
    ix.dead = true;
    // The file's lock is given back before the close: a runtime that keeps a closed database
    // until its statements are collected would hold the lock on, and the next server would scan.
    try { ix.db.exec("PRAGMA journal_mode = DELETE; PRAGMA locking_mode = NORMAL; SELECT count(*) FROM meta"); } catch {}
    try { ix.db.close(); } catch {}
    if (remove) dropFiles(dir, ix.name);
  }

  function start(e, Db) {
    if (!ownFolder(dir)) { off.set(e, "folder"); return null; }
    const name = nameOf(e);
    DbOf = Db;
    tidied = now();
    tidy(dir, { cap: capBytes, maxAgeMs, now: now(), keep: [...names(), name], Db, sessions: true });
    const head = e.s.head ?? "";
    const make = () => {
      const db = openDb(Db, dir, name);
      try {
        // One server at a time: another that has the file open keeps it, and this one scans.
        db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 0");
        db.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS rows (n INTEGER PRIMARY KEY, h BLOB)");
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS t USING fts5(x, tokenize='trigram', content='', contentless_delete=1)");
        const meta = Object.fromEntries(db.prepare("SELECT k, v FROM meta").all().map((r) => [r.k, r.v]));
        if (meta.v != null && (meta.v !== String(INDEX_V) || meta.head !== head)) { db.close(); return null; }
        if (meta.v == null || (e.harness === "opencode" && meta.oid == null)) {
          const put = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
          put.run("v", String(INDEX_V));
          put.run("head", head);
          put.run("file", fileOf(e));
          if (e.harness === "opencode") put.run("oid", e.oid);
        }
        return db;
      } catch (err) { try { db.close(); } catch {} throw err; }
    };
    let db = null;
    try {
      // A file SQLite cannot use is removed and made again; one another server holds is left.
      try { db = make(); } catch (err) { if (/locked|busy/i.test(String(err?.message))) throw err; }
      // Another version's layout, or another file's head: the session file was replaced.
      if (!db) { dropFiles(dir, name); db = make(); }
      if (!db) throw new Error("the index could not be made");
      touch(dir, name);
      const ix = {
        name, db, base: e.base, version: -1, rows: 0, wrote: 0, slices: 0, ready: false, running: false, dead: false, used: now(),
        big: new Set(db.prepare("SELECT n FROM rows WHERE h IS NULL").all().map((r) => Number(r.n))),
        st: {
          get: db.prepare("SELECT h FROM rows WHERE n = ?"),
          put: db.prepare("INSERT OR REPLACE INTO rows (n, h) VALUES (?, ?)"),
          add: db.prepare("INSERT INTO t (rowid, x) VALUES (?, ?)"),
          del: db.prepare("DELETE FROM t WHERE rowid = ?"),
          past: db.prepare("SELECT n, h FROM rows WHERE n > ?"),
          cut: db.prepare("DELETE FROM rows WHERE n > ?"),
          hits: db.prepare("SELECT rowid FROM t WHERE t MATCH ? AND rowid > ? AND rowid <= ? ORDER BY rowid LIMIT ?"),
        },
      };
      open.set(e, ix);
      dropDeleted(Db);
      return ix;
    } catch {
      // Held by another server, or not a database SQLite can use: scan.
      off.set(e, "open");
      return null;
    }
  }

  // Writes turn n's row when its text is not the row's already. Returns the work it was, in
  // characters: the text's length when it was written or is too long for a row (it was joined
  // and measured all the same), a sixteenth of it when the row was current already.
  function writeRow(ix, turns, n) {
    const turn = turnBy(turns, n);
    const text = turn ? rowText(turns, turn) : "";
    const big = text.length > rowMax;
    const h = big ? null : hashOf(text);
    const old = ix.st.get.get(n);
    if (old && (big ? old.h == null : same(old.h, h))) return big ? text.length : Math.ceil(text.length / 16);
    if (old && old.h != null) ix.st.del.run(n);
    if (!big) ix.st.add.run(n, text);
    ix.st.put.run(n, h);
    ix.wrote++;
    if (big) ix.big.add(n); else ix.big.delete(n);
    return text.length;
  }

  // One pass: brings the index up to the session as it is when the pass starts, writing every
  // turn from the first that may have changed since the last pass, in slices. A row written in
  // a pass is from the session at or after the pass's start (version V), so once it ends the
  // rows before searchHead(turns, V) are current. What changes after that waits for the next
  // search to ask for a pass.
  async function build(e, ix) {
    ix.running = true;
    building++;
    try {
      const live = () => !closed && !ix.dead && open.get(e) === ix && ix.base === e.base;
      // The search that asked for this pass is answered before anything is written.
      await pause();
      if (!live() || e.s.version === ix.version) return;
      const V = e.s.version;
      const before = ix.wrote;
      let i = Math.min(ix.rows, searchHead(e.s.turns, ix.version));
      let chars = 0;
      let rows = 0;
      ix.db.exec("BEGIN");
      while (i < e.s.turns.length) {
        chars += writeRow(ix, e.s.turns, ++i);
        // A slice ends by its text or by its rows: a run of turns with next to no text lets
        // the server's other work in too.
        if (chars < sliceChars && ++rows < sliceRows) continue;
        ix.db.exec("COMMIT");
        chars = 0;
        rows = 0;
        if (++ix.slices % CHECK_SLICES === 0 && !fits()) return shut(e, { remove: true, why: "disk" });
        await pause();
        if (!live()) return;
        i = Math.min(i, e.s.turns.length);
        ix.db.exec("BEGIN");
      }
      // Rows of turns the session no longer has (a first pass over an older server's file).
      if (!ix.ready) {
        for (const r of ix.st.past.all(i)) { if (r.h != null) ix.st.del.run(Number(r.n)); ix.big.delete(Number(r.n)); }
        ix.st.cut.run(i);
      }
      ix.db.exec("COMMIT");
      ix.rows = i;
      ix.version = V;
      ix.ready = true;
      if (ix.wrote !== before && !fits()) shut(e, { remove: true, why: "disk" });
    } catch {
      shut(e, { remove: true, why: "error" });
    } finally {
      ix.running = false;
      building--;
    }
  }

  // The session's size in bytes, as far as it is known now. An OpenCode session's is asked for
  // here when it is not known, or was too small WEIGH_MS ago; the answer comes later, and one
  // large enough starts the index (poke). Once large enough it is not asked for again.
  function weigh(e) {
    if (e.harness !== "opencode") return e.s.size ?? 0;
    let w = weights.get(e);
    if (w?.base !== e.base) weights.set(e, w = { base: e.base, bytes: 0, at: Number.NEGATIVE_INFINITY, asking: false });
    if (w.asking || w.bytes >= minBytes || now() - w.at < WEIGH_MS) return w.bytes;
    w.asking = true;
    rows("bytes", e.db, e.oid).catch(() => null).then((n) => {
      Object.assign(w, { bytes: n ?? 0, at: now(), asking: false });
      // Not for a session let go of (forget) or read again from its top meanwhile.
      if (weights.get(e) === w && w.base === e.base && w.bytes >= minBytes) poke(e);
    });
    return w.bytes;
  }

  // Called when a session was searched (begin true) or read. A search starts the index of a
  // session that is due one, or one pass over what changed since the last, in the background.
  // A read writes nothing: it only lets go of an index whose session file was replaced or is
  // gone. So a long session nobody searches costs nothing, and neither does a turn that grows.
  function poke(e, begin = true) {
    if (closed || !dir) return;
    keepHouse();
    const s = e.s;
    let ix = open.get(e);
    // The session was read again from its top (its file was replaced), or it is gone: the
    // index goes, and its file with it.
    if (ix && (ix.base !== e.base || gone(e))) { shut(e, { remove: true }); ix = null; }
    if (off.has(e) || !begin) return;
    if (ix) {
      if (!ix.running && s.loaded && s.version !== ix.version) build(e, ix);
      return;
    }
    if (!(capBytes > 0) || !s.loaded || gone(e) || e.starting || !(weigh(e) >= minBytes)) return;
    e.starting = true;
    sqlite().then((Db) => {
      e.starting = false;
      if (closed || open.has(e) || off.has(e) || !e.s.loaded) return;
      if (!Db) { off.set(e, "sqlite"); return; }
      let chars = 0;
      for (const t of e.s.turns) chars += (t?.prompt?.length ?? 0) + (t?.after ?? []).reduce((sum, x) => sum + String(x ?? "").length, 0) + (t?.finals ?? []).reduce((sum, x) => sum + String(x?.t ?? "").length, 0);
      if (chars * EST > capBytes) { off.set(e, "disk"); return; }
      const made = start(e, Db);
      if (made) build(e, made);
    }, () => { e.starting = false; off.set(e, "sqlite"); });
  }

  // How many of the session's oldest turns the index answers for now (0: scan them all).
  function cover(e) {
    const ix = open.get(e);
    if (!ix?.ready || ix.dead || ix.base !== e.base) return 0;
    // searchHead walks the session's turns: its answer is kept for the session and the index
    // as they are (a search asks once a batch).
    const c = ix.cover;
    if (c && c.sv === e.s.version && c.len === e.s.turns.length && c.iv === ix.version && c.rows === ix.rows) return c.n;
    const n = Math.min(ix.rows, e.s.turns.length, searchHead(e.s.turns, ix.version));
    ix.cover = { sv: e.s.version, len: e.s.turns.length, iv: ix.version, rows: ix.rows, n };
    return n;
  }

  // The turns after turn `after`, up to turn `upto`, that can hold q: the ones the index names
  // and the big turns among them (a big turn has no row, so it is always looked at), in order,
  // at most max in all. end is the last turn this answers for (the next call's after). null
  // when the index failed; the caller scans.
  function candidates(e, q, after, upto, max) {
    const ix = open.get(e);
    if (!ix?.ready) return null;
    try {
      const hits = ix.st.hits.all(phrase(q), after, upto, max).map((r) => Number(r.rowid));
      let end = hits.length >= max ? hits[hits.length - 1] : upto;
      let list = hits;
      for (const n of ix.big) if (n > after && n <= end) list.push(n);
      if (ix.big.size) list.sort((a, b) => a - b);
      // With the big turns the list can be past max: it ends at its max-th turn, and the next
      // call goes on from there.
      if (list.length > max) { list = list.slice(0, max); end = list[max - 1]; }
      const t = now();
      if (t - ix.used > TOUCH_MS) { ix.used = t; touch(dir, ix.name); }
      return { list, end };
    } catch {
      shut(e, { remove: true, why: "error" });
      return null;
    }
  }

  function close() {
    closed = true;
    for (const e of [...open.keys()]) shut(e);
  }

  // For tests and the bench: what the index of a session is doing.
  function stateOf(e) {
    const ix = open.get(e);
    return { off: off.get(e) ?? null, open: Boolean(ix), ready: Boolean(ix?.ready), running: Boolean(ix?.running), rows: ix?.rows ?? 0, wrote: ix?.wrote ?? 0, slices: ix?.slices ?? 0, big: ix ? [...ix.big] : [], name: ix?.name ?? null, cover: cover(e), bytes: weights.get(e)?.bytes ?? null };
  }

  // The server lets go of the session: the index is closed, and stays for a later server
  // unless the session is gone.
  const forget = (e) => { weights.delete(e); shut(e, { remove: gone(e) }); };

  return { poke, cover, candidates, forget, close, stateOf, busy: () => building > 0, enabled: Boolean(dir) };
}
