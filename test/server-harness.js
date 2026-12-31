// Shared by the session server's tests (test/server-*.test.js) and the client's fakes
// (test/server-fake.js): the reference build of a session, a strict comparison of two sessions,
// the stdio server, the daemon's environment and its cleanup, and big fixtures. Nothing here
// imports a server file but protocol.js at load time, so a test fails at its expect, not at
// its import, on a commit where the server is not there yet.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, newSession, nextChunk, noteSkip, parseChunk, readCap, replaced, rewindTail } from "../mods/agent-threads/core/turns.js";
import { DROP, MOD_KEYS, fromWire } from "../mods/agent-threads/server/protocol.js";

export const root = join(import.meta.dir, "..");
export const modDir = join(root, "mods/agent-threads");
export const serverDir = join(modDir, "server");
export const rpcSh = join(modDir, "core/rpc.sh");
const CHUNK = 2 * 1024 * 1024;
const READ_CHUNK = 16 * 1024 * 1024;

// The reference: the read loop of Threads.read() (main.js, the loop that starts each read at
// CHUNK) over core/turns.js, with the extractors run by execFileSync, from the top to the end
// of the file.
export function refBuild(file, harness = "claude", { db = null, oid = null, env = process.env } = {}) {
  const s = newSession(file, file);
  if (harness === "cursor") s.clock = {};
  s.senders = null;
  const args = (offset, chunk) => {
    const core = join(modDir, "core");
    if (harness === "opencode") return [join(core, "opencode.sh"), "read", db, oid, String(offset), String(chunk)];
    if (harness === "claude") return [join(core, "extract.sh"), file, String(offset), String(chunk)];
    return [join(core, "extract.sh"), file, String(offset), String(chunk), harness];
  };
  let chunk = CHUNK;
  let cap = READ_CHUNK;
  for (let guard = 0; chunk && guard < 100000; guard++) {
    const c = parseChunk(execFileSync("sh", args(s.offset, chunk), { encoding: "utf8", maxBuffer: 1 << 28, env }));
    if (c.missing) { s.missing = true; break; }
    s.missing = false;
    if (replaced(s, c)) throw new Error("refBuild: the file was replaced while it was read");
    if (c.head && !s.head) s.head = c.head;
    s.size = c.size;
    if (c.rewind) rewindTail(s);
    if (c.skipped) { s.skipped = { lines: (s.skipped?.lines ?? 0) + 1, bytes: (s.skipped?.bytes ?? 0) + c.skipped }; noteSkip(s, c.skipped); }
    for (const e of c.events) apply(s, e);
    s.offset += c.used;
    if (s.offset < s.size) cap = readCap(cap, c.cut, chunk, CHUNK);
    chunk = nextChunk(s, c.used, chunk, Math.min(cap, chunk * 2));
  }
  s.loaded = true;
  s.error = null;
  return s;
}

// The first difference between two values, as "path: what", or null when they are the same:
// Maps, Sets and typed arrays by content, arrays with their own non-index keys, an object key
// holding undefined the same as no key, NaN equal to NaN.
function diff(a, b, path) {
  if (a === b) return null;
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) return null;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return `${path}: ${show(a)} vs ${show(b)}`;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map)) return `${path}: a Map on one side only`;
    if (a.size !== b.size) return `${path}: Map size ${a.size} vs ${b.size}`;
    const bk = [...b.keys()];
    let i = 0;
    for (const [k, v] of a) {
      if (diff(k, bk[i], `${path}<key ${i}>`)) return `${path}: Map keys differ at ${i}`;
      const d = diff(v, b.get(bk[i]), `${path}{${String(k)}}`);
      if (d) return d;
      i++;
    }
    return null;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set)) return `${path}: a Set on one side only`;
    return diff([...a], [...b], `${path}<set>`);
  }
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!(ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) || a.constructor !== b.constructor) return `${path}: typed array on one side only`;
    return diff([...a], [...b], path);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: an array on one side only`;
  if (Array.isArray(a) && a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = diff(a[k], b[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}
const show = (x) => { const t = typeof x === "string" ? JSON.stringify(x.slice(0, 60)) : String(x); return t.length > 80 ? `${t.slice(0, 80)}...` : t; };

// Every final of a turn is the same object as one of its steps, at the same place on both sides.
function finalsDiff(a, b, path) {
  if (!Array.isArray(a.finals) && !Array.isArray(b.finals)) return null;
  for (let i = 0; i < (a.finals?.length ?? 0); i++) {
    const ja = a.steps?.indexOf(a.finals[i]) ?? -1;
    const jb = b.steps?.indexOf(b.finals?.[i]) ?? -1;
    if (ja !== jb) return `${path}.finals[${i}]: is steps[${ja}] vs steps[${jb}]`;
  }
  return null;
}

// null when a and b are the same session as a pane sees it: the turns (every key, v included),
// every header key but MOD_KEYS and DROP, the version, and the open turns by number. Else the
// first difference.
export function sessionDiff(a, b) {
  if (!a || !b) return `a session is missing: ${Boolean(a)} vs ${Boolean(b)}`;
  if (a.version !== b.version) return `version ${a.version} vs ${b.version}`;
  if ((a.turns?.length ?? -1) !== (b.turns?.length ?? -1)) return `turns ${a.turns?.length} vs ${b.turns?.length}`;
  for (let i = 0; i < a.turns.length; i++) {
    const d = diff(a.turns[i], b.turns[i], `turns[${i}]`) ?? finalsDiff(a.turns[i], b.turns[i], `turns[${i}]`);
    if (d) return d;
  }
  const skip = new Set([...MOD_KEYS, ...DROP, "openN"]);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip.has(k)) continue;
    const d = diff(a[k], b[k], `session.${k}`);
    if (d) return d;
  }
  const open = (s) => (s.open ?? []).map((t) => t.n);
  return diff(open(a), open(b), "open");
}
export const sameSession = (a, b) => sessionDiff(a, b) === null;

// A session as a client puts it together from a header and turns in wire form, on top of the
// turns it has (have): turns by number, cut to count, then the header, whose { $turn: n } are
// those turns.
export function assemble(header, wireTurns, count = wireTurns.length, have = []) {
  const turns = [...have];
  for (const w of wireTurns) { const t = fromWire(w); turns[t.n - 1] = t; }
  turns.length = count;
  const h = fromWire(header, turns);
  const openN = h.openN ?? [];
  delete h.openN;
  return { ...h, turns, open: openN.map((n) => turns[n - 1]) };
}

// The stdio server (server/serve.js) in a fresh HOME: ask(req) resolves to its reply, matched by
// id, with the reply line's bytes (newline included) as reply.$bytes, or null when no reply comes
// within ms (the process ended, or it never started). close() ends stdin.
export function serve(env = {}) {
  const home = env.HOME ?? mkdtempSync(join(tmpdir(), "threads-srv-"));
  let proc = null;
  const waiting = new Map();
  const lines = [];
  let buf = "";
  let seq = 0;
  try {
    proc = spawn("node", [join(serverDir, "serve.js")], { env: { ...ownEnv(home), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    proc.on("error", () => {});
    proc.stdin.on("error", () => {});
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      buf += d;
      let i = buf.indexOf("\n");
      while (i >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        i = buf.indexOf("\n");
        lines.push(line);
        let r = null;
        try { r = JSON.parse(line); } catch { continue; }
        Object.defineProperty(r, "$bytes", { value: Buffer.byteLength(line) + 1, enumerable: false });
        const w = waiting.get(r.id);
        if (w) { waiting.delete(r.id); clearTimeout(w.t); w.resolve(r); }
      }
    });
    proc.on("exit", () => { for (const w of waiting.values()) { clearTimeout(w.t); w.resolve(null); } waiting.clear(); });
  } catch { proc = null; }
  const ask = (req, ms = 30000) => new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve(null);
    const r = typeof req === "string" ? req : JSON.stringify({ v: 1, id: req.id ?? `q${++seq}`, ...req });
    const id = typeof req === "string" ? null : JSON.parse(r).id;
    const t = setTimeout(() => { waiting.delete(id); resolve(null); }, ms);
    waiting.set(id, { resolve, t });
    proc.stdin.write(`${r}\n`);
  });
  const close = () => new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve(proc?.exitCode ?? null);
    proc.once("exit", (code) => resolve(code));
    proc.stdin.end();
    setTimeout(() => { try { proc.kill("SIGTERM"); } catch {} }, 5000).unref();
  });
  return { ask, close, home, lines, proc };
}

// Every turn of a session through turns (paged by next, big turns pieced by turn): the header,
// the wire turns, the count, the cursor, and every reply's bytes. null when a reply is missing.
export async function pullAll(ask, addr, { max, since = null } = {}) {
  const pages = [];
  const wire = [];
  let next = null;
  let first = null;
  do {
    const r = await ask({ op: "turns", ...addr, since, next, ...(max ? { max } : {}) });
    if (!r?.ok) return { error: r?.error ?? "no reply", pages };
    first ??= r;
    pages.push(r);
    for (const t of r.ok.turns) {
      if (!t.big) { wire.push(t); continue; }
      // Every piece after the first names the first one's version (tv), and must come back of
      // it and move on, so a test never joins two versions of a turn.
      let json = "";
      let of = 1;
      let tv = null;
      while (json.length < of) {
        const p = await ask({ op: "turn", ...addr, n: t.n, at: json.length, ...(tv != null ? { tv } : {}) });
        if (!p?.ok) return { error: p?.error ?? "no reply", pages };
        pages.push(p);
        if (tv != null && p.ok.tv !== tv) return { error: `turn ${t.n} came back of version ${p.ok.tv}, not ${tv}`, pages };
        if (!p.ok.json && json.length < p.ok.of) return { error: `turn ${t.n} made no progress at ${json.length}`, pages };
        tv ??= p.ok.tv;
        json += p.ok.json;
        of = p.ok.of;
      }
      wire.push(JSON.parse(json));
    }
    next = r.ok.next;
  } while (next);
  const last = pages.filter((p) => p.ok.turns).at(-1);
  return { header: last.ok.session, wire, count: last.ok.count, cursor: first.ok.cursor, pages, first, session: assemble(last.ok.session, wire, last.ok.count) };
}

// A big made-up transcript (test/make-big.js) in this run's temp folder, made once per size and
// mode.
const bigs = new Map();
export function bigFixture(mb, mode = "real") {
  const key = `${mb}:${mode}`;
  if (bigs.has(key) && existsSync(bigs.get(key))) return bigs.get(key);
  const out = join(mkdtempSync(join(tmpdir(), "threads-big-out-")), `big-${mb}-${mode}.jsonl`);
  execFileSync("bun", [join(root, "test/make-big.js"), out, String(mb), mode], { stdio: "ignore" });
  bigs.set(key, out);
  return out;
}

// This run's environment with a HOME of its own, and none of this computer's XDG folders: the
// person's OpenCode sessions are under XDG_DATA_HOME, their search index under XDG_CACHE_HOME.
export const ownEnv = (home) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("XDG_"))), HOME: home });

// The environment of a daemon in its own HOME: no XDG_RUNTIME_DIR, so the socket goes under the
// HOME (or /tmp when that path is too long), and a short idle time.
export const daemonEnv = (home, idleMs = 2000) => ({ ...ownEnv(home), THREADS_SERVER_IDLE_MS: String(idleMs) });

// The daemon as the mod starts it on a machine, a terminal's program: `sh core/rpc.sh --daemon`,
// in the foreground of the process returned (sh hands over to node, so its pid is the daemon's).
export function startDaemon(env) {
  const p = spawn("sh", [rpcSh, "--daemon"], { env, stdio: "ignore" });
  p.on("error", () => {});
  return p;
}
// core/rpc.sh with one request: { code, stdout, stderr, reply (parsed, or null) }. As the mod
// does, a call that finds no daemon (exit 7) starts one (startDaemon) and asks again until it
// answers, or until that daemon exits with an error; start: false only asks. started is given the
// process of a daemon it starts, which another daemon may answer for. The 15 s end a wait
// for a daemon that never answers: on a busy machine one took more than 3 s to start.
export async function rpcRun(env, req, { node, start = true, started = null } = {}) {
  let r = await rpcOnce(env, req, node);
  if (r.code !== 7 || !start || node) return r;
  const d = startDaemon(env);
  started?.(d);
  let failed = false;
  d.on("exit", (code) => { failed = code !== 0; });
  for (const until = Date.now() + 15000; r.code === 7 && !failed && Date.now() < until;) {
    await new Promise((res) => setTimeout(res, 50));
    r = await rpcOnce(env, req, node);
  }
  return r;
}
function rpcOnce(env, req, node) {
  const line = typeof req === "string" ? req : JSON.stringify({ v: 1, id: 1, ...req });
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const p = spawn("sh", [rpcSh, line], { env: node ? { ...env, THREADS_NODE: node } : env, stdio: ["ignore", "pipe", "pipe"] });
    // Decoded over the reads, not each read by itself: a character whose bytes came in two reads
    // was two broken ones, and where the reads fall depends on the length of the paths in the reply.
    p.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
    p.stderr.setEncoding("utf8").on("data", (d) => { err += d; });
    p.on("error", () => resolve({ code: -1, stdout: out, stderr: err, reply: null }));
    p.on("close", (code) => {
      let reply = null;
      try { reply = JSON.parse(out); } catch {}
      resolve({ code, stdout: out, stderr: err, reply });
    });
  });
}

// The daemon's files for a HOME (server/daemon.js paths), or null while daemon.js is not there.
export async function daemonPaths(home, hash = "dev") {
  const d = await import("../mods/agent-threads/server/daemon.js").catch(() => null);
  return d?.paths ? d.paths({ env: { HOME: home }, hash }) : null;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
// Stops the daemons the tests started, one per HOME in homes: SIGTERM to the pid in its lock,
// then waits up to 3 s for the socket to go.
export async function stopDaemons(homes) {
  for (const home of homes) {
    const p = await daemonPaths(home);
    if (!p) continue;
    let pid = null;
    try { pid = Number(readFileSync(p.pid, "utf8").trim()) || null; } catch {}
    if (pid && alive(pid)) { try { process.kill(pid, "SIGTERM"); } catch {} }
    for (let i = 0; i < 60 && (existsSync(p.sock) || (pid && alive(pid))); i++) await new Promise((r) => setTimeout(r, 50));
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
