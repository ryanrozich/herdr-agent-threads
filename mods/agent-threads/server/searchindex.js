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
// for that turn (core/turns.js searchTexts), lower-cased as the scan lower-cases. The index
// keeps no text (contentless); the rows table has a hash of each row's text, so a later
// server compares a turn with its row and writes only the rows that differ. A turn whose text
// is over rowMax characters is not indexed and is always looked at directly (big), so one
// write never holds the server long. An index can name a turn that does not match (SQLite
// folds a few letters the scan does not) and never leaves one out, so index.js checks each
// turn it names with matchPlace: the result is the scan's.
//
// Disk: the folder holds at most capBytes (2 GiB) of index files. Before a build the size is
// estimated from the text (EST bytes per character) and a session that would not fit gets no
// index; during a build the folder is measured every CHECK_SLICES slices, the indexes least
// recently used go first, and a build that still does not fit is dropped. A file not used in
// maxAgeMs (14 days), or one of another index version, is removed when an index opens.
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { searchHead, searchTexts } from "../core/turns.js";

// The version of the file's layout and of what a row's text is: another version's file is removed.
export const INDEX_V = 1;
// The session file size from which an index is built (test/search-index-bench.js has the
// numbers), the folder's most bytes, and how long an unused index stays.
export const MIN_BYTES = 200 * 1024 * 1024;
export const CAP_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_AGE_MS = 14 * 86400000;
// A turn with more text than this is looked at directly, never indexed (about 0.1 s to write).
export const ROW_MAX = 262144;
// The characters one slice of a build writes before it lets the server's requests run.
export const SLICE_CHARS = 65536;
// Index bytes per character of text, for the estimate before a build (measured 2.8 to 3.4).
export const EST = 3.5;
const CHECK_SLICES = 32;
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
  const key = createHash("sha256").update([e.harness, e.file, e.db ?? "", e.oid ?? ""].join("\u0000")).digest("hex").slice(0, 32);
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

// Removes indexes of another version and ones unused for maxAgeMs, then the least recently
// used until the folder is within cap; never one named in keep (open in this server). Returns
// the bytes left, keep's included.
export function tidy(dir, { cap = CAP_BYTES, maxAgeMs = MAX_AGE_MS, now = Date.now(), keep = [] } = {}) {
  let all = listIndexes(dir);
  const gone = (g) => { dropFiles(dir, g.name); all = all.filter((x) => x !== g); };
  for (const g of [...all]) if (!keep.includes(g.name) && (g.v !== INDEX_V || now - g.used > maxAgeMs)) gone(g);
  const total = () => all.reduce((sum, g) => sum + g.bytes, 0);
  for (const g of [...all].sort((a, b) => a.used - b.used)) {
    if (total() <= cap) break;
    if (!keep.includes(g.name)) gone(g);
  }
  return total();
}

// The indexes of one server. dir null (or no usable SQLite) means none: every call is then a
// no-op and cover() is 0. pause is the wait between two slices of a build.
export function createSearchIndex({ dir = null, minBytes = MIN_BYTES, capBytes = CAP_BYTES, maxAgeMs = MAX_AGE_MS, rowMax = ROW_MAX, sliceChars = SLICE_CHARS, now = Date.now, pause = () => new Promise((r) => setImmediate(r)), sqlite = probe } = {}) {
  // By session entry: { name, db, base, version, rows, big, ready, running, used, st }.
  const open = new Map();
  // Sessions that get no index while this server holds them, and why.
  const off = new WeakMap();
  let closed = false;
  let building = 0;

  const names = () => [...open.values()].map((ix) => ix.name);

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
    tidy(dir, { cap: capBytes, maxAgeMs, now: now(), keep: [...names(), name] });
    const head = e.s.head ?? "";
    const make = () => {
      const db = new Db(join(dir, name));
      try {
        // One server at a time: another that has the file open keeps it, and this one scans.
        db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 0");
        db.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS rows (n INTEGER PRIMARY KEY, h BLOB)");
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS t USING fts5(x, tokenize='trigram', content='', contentless_delete=1)");
        const meta = Object.fromEntries(db.prepare("SELECT k, v FROM meta").all().map((r) => [r.k, r.v]));
        if (meta.v == null) {
          const put = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
          put.run("v", String(INDEX_V));
          put.run("head", head);
        } else if (meta.v !== String(INDEX_V) || meta.head !== head) { db.close(); return null; }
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
        name, db, base: e.base, version: -1, rows: 0, wrote: 0, ready: false, running: false, dead: false, used: now(),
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
      return ix;
    } catch {
      // Held by another server, or not a database SQLite can use: scan.
      off.set(e, "open");
      return null;
    }
  }

  // Writes turn n's row when its text is not the row's already. Returns the text's length.
  function writeRow(ix, turns, n) {
    const turn = turns[n - 1];
    const text = turn ? rowText(turns, turn) : "";
    const big = text.length > rowMax;
    const h = big ? null : hashOf(text);
    const old = ix.st.get.get(n);
    if (old && (big ? old.h == null : same(old.h, h))) return big ? 0 : Math.ceil(text.length / 16);
    if (old && old.h != null) ix.st.del.run(n);
    if (!big) ix.st.add.run(n, text);
    ix.st.put.run(n, h);
    ix.wrote++;
    if (big) ix.big.add(n); else ix.big.delete(n);
    return big ? 0 : text.length;
  }

  // Brings the index up to the session: every turn from the first that may have changed since
  // the last pass, in slices. A row written in a pass is from the session at or after the
  // pass's start (version V), so once it ends the rows before searchHead(turns, V) are current.
  async function build(e, ix) {
    ix.running = true;
    building++;
    try {
      const live = () => !closed && !ix.dead && open.get(e) === ix && ix.base === e.base;
      while (live() && e.s.version !== ix.version) {
        const V = e.s.version;
        let i = Math.min(ix.rows, searchHead(e.s.turns, ix.version));
        let chars = 0;
        let slices = 0;
        ix.db.exec("BEGIN");
        while (i < e.s.turns.length) {
          chars += writeRow(ix, e.s.turns, ++i);
          if (chars < sliceChars) continue;
          ix.db.exec("COMMIT");
          chars = 0;
          if (++slices % CHECK_SLICES === 0 && tidy(dir, { cap: capBytes, maxAgeMs, now: now(), keep: names() }) > capBytes) return shut(e, { remove: true, why: "disk" });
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
        await pause();
      }
    } catch {
      shut(e, { remove: true, why: "error" });
    } finally {
      ix.running = false;
      building--;
    }
  }

  // Called when a session was searched (begin true) or read: a search starts the index of a
  // session that is due one, and either brings a started one up to date, in the background.
  // So a long session nobody searches costs nothing.
  function poke(e, begin = true) {
    if (closed || !dir || off.has(e)) return;
    const s = e.s;
    let ix = open.get(e);
    // The session was read again from its top (its file was replaced): the index goes.
    if (ix && ix.base !== e.base) { shut(e, { remove: true }); ix = null; }
    if (ix) {
      if (!ix.running && s.loaded && s.version !== ix.version) build(e, ix);
      return;
    }
    if (!begin || !s.loaded || s.missing || !((s.size ?? 0) >= minBytes) || e.starting) return;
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
    return Math.min(ix.rows, e.s.turns.length, searchHead(e.s.turns, ix.version));
  }

  // The turns after turn `after`, up to turn `upto`, that can hold q: at most max from the
  // index, and every big turn among them, in order. end is the last turn this answers for
  // (the next call's after). null when the index failed; the caller scans.
  function candidates(e, q, after, upto, max) {
    const ix = open.get(e);
    if (!ix?.ready) return null;
    try {
      const hits = ix.st.hits.all(phrase(q), after, upto, max).map((r) => Number(r.rowid));
      const end = hits.length >= max ? hits[hits.length - 1] : upto;
      const list = hits;
      for (const n of ix.big) if (n > after && n <= end) list.push(n);
      if (ix.big.size) list.sort((a, b) => a - b);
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
    return { off: off.get(e) ?? null, open: Boolean(ix), ready: Boolean(ix?.ready), running: Boolean(ix?.running), rows: ix?.rows ?? 0, wrote: ix?.wrote ?? 0, big: ix ? [...ix.big] : [], name: ix?.name ?? null, cover: cover(e) };
  }

  return { poke, cover, candidates, forget: (e) => shut(e), close, stateOf, busy: () => building > 0, enabled: Boolean(dir) };
}
