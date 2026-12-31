// agent-threads session server on a Unix socket: `node server/daemon.js`, started by the mod as a
// background terminal (core/rpc.sh --daemon). One daemon per mod version (the hash of its
// core-<hash> folder), held to one by a lock folder with its pid; it serves each connection a
// reply line per request line, ends what a connection still has out when it closes, and exits
// after THREADS_SERVER_IDLE_MS (10 minutes) with no request and no follow waiting. When only
// subscriptions on the WebSocket are left it asks their clients first, and exits when none answers
// within ASK_MS. A client that never said it answers keeps it (ws.js someoneThere).
// Once it listens it starts one long-lived client of its own socket (follow.js), which core/rpc.sh
// sends requests through; it ends with the daemon, and is started again if it ends before.
//
// It writes only in its run folder: the folder itself, the lock and pid, the socket, and the
// WebSocket's port and token, a 0600 file in the lock folder (ownDir, writePid, writeWs,
// dropOwn, takeOver, dropOld, each from paths(), test/server-readonly.test.js). The WebSocket (ws.js) listens on
// 127.0.0.1 only, for the mod on the same computer (another machine's panes read over exec and
// never use it); `core/rpc.sh --ws` prints that file. The folder is
// $XDG_RUNTIME_DIR when it is set, absolute, ours and mode 0700, else ~/.cache/agent-threads/run
// (0700); core/rpc.sh, which starts the daemon and every client, leaves XDG_RUNTIME_DIR out, so
// both ends agree when the terminal's environment and the app's differ. A socket path over 100 bytes (macOS takes 104, and its temp folders are long) moves
// to /tmp/agent-threads-<uid>/<h>-<hash>.sock, h from the home, refused when that folder is a
// link or another user's.
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { connect, createServer as listen } from "node:net";
import { fileURLToPath } from "node:url";
import { createServer, KEEP_BYTES } from "./index.js";
import { CAP_BYTES, MIN_BYTES, cacheDir } from "./searchindex.js";
import { appHomeOf } from "./pins.js";
import { listenWs } from "./ws.js";

export const IDLE_MS = 600000;
// How long a client has to say it is there (never longer than the idle time).
export const ASK_MS = 60000;
const SOCK_MAX = 100;
// A lock folder younger than this is a daemon starting up (its socket not listening yet), not a
// dead one.
const LOCK_YOUNG_MS = 2000;
// How long the socket of the daemon named in the lock has to take a connection.
const ANSWER_MS = 2000;
// The long-lived client is started again this long after it ends; one that ended sooner than
// FOLLOW_SHORT_MS failed, and after FOLLOW_TRIES of those in a row it is not started again.
const FOLLOW_AGAIN_MS = 500;
const FOLLOW_SHORT_MS = 5000;
const FOLLOW_TRIES = 5;

// The hash of the core-<hash> folder this file runs from, else "dev" (the repo).
export function hashOf(url) {
  const m = /\/core-([0-9a-f]+)\/server\/[a-z]+\.js$/.exec(fileURLToPath(url));
  return m ? m[1] : "dev";
}
export const HASH = hashOf(import.meta.url);

// remote.js coreHash, copied (remote.js is not put on machines): a 64-bit FNV-1a over [name,
// text] pairs, sorted by name, each part ended with a NUL, as two 32-bit halves.
function utf8(str, each) {
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) each(c);
    else if (c < 0x800) { each(0xc0 | (c >> 6)); each(0x80 | (c & 63)); }
    else if (c < 0x10000) { each(0xe0 | (c >> 12)); each(0x80 | ((c >> 6) & 63)); each(0x80 | (c & 63)); }
    else { each(0xf0 | (c >> 18)); each(0x80 | ((c >> 12) & 63)); each(0x80 | ((c >> 6) & 63)); each(0x80 | (c & 63)); }
  }
}
export function fnvHash(texts) {
  const pairs = (Array.isArray(texts) ? texts : Object.entries(texts ?? {})).map(([n, t]) => [String(n), String(t ?? "")]);
  pairs.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  const times = () => {
    const p = lo * 0x1b3;
    const carry = Math.floor(p / 0x100000000);
    hi = (Math.imul(hi, 0x1b3) + carry + (lo << 8)) >>> 0;
    lo = p >>> 0;
  };
  for (const [name, text] of pairs) {
    for (const part of [name, text]) {
      utf8(part, (b) => { lo = (lo ^ b) >>> 0; times(); });
      times();
    }
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

const uid = () => (typeof process.getuid === "function" ? process.getuid() : 0);
// A folder that is ours: a real folder (not a link), owned by this user, mode 0700.
export function ours(dir, needMode = true) {
  try {
    const st = lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink() && st.uid === uid() && (!needMode || (st.mode & 0o777) === 0o700);
  } catch { return false; }
}

// The folder the socket goes in, and its path; env and hash for tests (rpc.js and stopDaemons).
export function runDir({ env = process.env, hash = HASH } = {}) {
  const xdg = env.XDG_RUNTIME_DIR;
  const home = env.HOME ?? "";
  let dir = xdg?.startsWith("/") && ours(xdg) ? xdg : `${home === "/" ? "" : home}/.cache/agent-threads/run`;
  let sock = `${dir}/agent-threads-${hash}.sock`;
  if (Buffer.byteLength(sock) > SOCK_MAX) {
    dir = `/tmp/agent-threads-${uid()}`;
    sock = `${dir}/${fnvHash([["home", home]]).slice(0, 8)}-${hash}.sock`;
  }
  return { dir, sock };
}
export function paths(opts) {
  const { dir, sock } = runDir(opts);
  // old: where this process moves a dead daemon's lock before it removes it (takeOver).
  const old = `${sock}.lock.${process.pid}`;
  return { dir, sock, lock: `${sock}.lock`, pid: `${sock}.lock/pid`, ws: `${sock}.lock/ws.json`, old, oldPid: `${old}/pid`, oldWs: `${old}/ws.json` };
}

// The box of the daemon's long-lived client (follow.js), where core/rpc.sh leaves a request: a
// folder under the home whatever the run folder is, so a shell finds it with no Node.
export function followBox({ env = process.env, hash = HASH } = {}) {
  // One trailing slash off the home, as core/rpc.sh's ${HOME%/} does: the two must name the
  // same folder, since rpc.sh looks for the client by this path.
  const home = (env.HOME ?? "").replace(/\/$/, "");
  return `${home}/.cache/agent-threads/run/follow-${hash}`;
}

// The run folder, made 0700; false when it is a link or another user's.
function ownDir() {
  const p = paths();
  try { mkdirSync(p.dir, { recursive: true, mode: 0o700 }); } catch {}
  if (!ours(p.dir, false)) return false;
  if (!ours(p.dir)) { try { chmodSync(p.dir, 0o700); } catch { return false; } }
  return ours(p.dir);
}
// The lock: its folder made at once (atomic), then this daemon's pid in it. false when it was
// already there, or when another start that took it for a dead one's has moved it away (takeOver).
function writePid() {
  const p = paths();
  try { mkdirSync(p.lock, { mode: 0o700 }); } catch (e) { if (e.code === "EEXIST") return false; throw e; }
  try { writeFileSync(p.pid, String(process.pid), { mode: 0o600 }); } catch (e) { if (e.code === "ENOENT") return false; throw e; }
  return true;
}
// The WebSocket's host, port, token, pid and gen (wsInfo, set once it listens), in a 0600 file in
// the lock folder, for core/rpc.sh --ws. false when there is nothing to write yet.
let wsInfo = null;
function writeWs() {
  const p = paths();
  if (!wsInfo) return false;
  writeFileSync(p.ws, `${JSON.stringify(wsInfo)}\n`, { mode: 0o600 });
  chmodSync(p.ws, 0o600);
  return true;
}
// Removes this daemon's own files, those named in which: "sock", "pid", "lock" (the pid's
// with it: the WebSocket's file).
function dropOwn(which = ["sock", "pid", "lock"]) {
  const p = paths();
  if (which.includes("sock")) { try { unlinkSync(p.sock); } catch {} }
  if (which.includes("pid")) { try { unlinkSync(p.ws); } catch {} }
  if (which.includes("pid")) { try { unlinkSync(p.pid); } catch {} }
  if (which.includes("lock")) { try { rmdirSync(p.lock); } catch {} }
}

// Which lock folder is there, or null: its inode and the time something was last put in it, which
// a daemon's writes change and a rename does not.
function lockId(at = "lock") {
  try { const st = lstatSync(paths()[at]); return `${st.ino}.${st.mtimeMs}`; } catch { return null; }
}
// Takes away the dead daemon's lock that lockId named was. Two daemons can find one dead at the
// same time, and the first can hold a new lock by the time the second gets here, so the folder is
// moved to a name of this process's own, which only one of them can do, and looked at there: a
// lock that is not the dead one goes back to its daemon. The socket stays: only the daemon that
// holds the lock removes it (main).
// In a container made from an image that has the lock in it, overlayfs moves no such folder
// (EXDEV) but removes one, so it is removed where it is.
function takeOver(was) {
  const p = paths();
  dropOld();
  if (was == null || lockId() !== was) return;
  try { renameSync(p.lock, p.old); } catch (e) { if (e.code === "EXDEV") dropOwn(["pid", "lock"]); return; }
  if (lockId("old") === was) dropOld();
  else { try { renameSync(p.old, p.lock); } catch {} }
}
function dropOld() {
  const p = paths();
  try { unlinkSync(p.oldWs); } catch {}
  try { unlinkSync(p.oldPid); } catch {}
  try { rmdirSync(p.old); } catch {}
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
function lockOwner() {
  const p = paths();
  try { return Number(readFileSync(p.pid, "utf8").trim()) || null; } catch { return null; }
}
function lockAge() {
  try { return Date.now() - statSync(paths().lock).mtimeMs; } catch { return Number.POSITIVE_INFINITY; }
}

// Whether a daemon listens on the socket: false only when the connection is refused or there is
// no socket, so a daemon slow to accept is not taken for a dead one.
function answers(sock) {
  return new Promise((resolve) => {
    const c = connect(sock);
    const done = (ok) => { clearTimeout(t); c.destroy(); resolve(ok); };
    const t = setTimeout(() => done(true), ANSWER_MS);
    c.once("connect", () => done(true));
    c.once("error", (e) => done(e.code !== "ECONNREFUSED" && e.code !== "ENOENT"));
  });
}

// Takes the lock: true when held, "other" when a live daemon (or one starting) has it. A pid is
// not enough: a daemon ended with no time to clean up (SIGKILL, a power loss) leaves its lock, and
// after a reboot or once pids wrap, its pid can be any other process's. So a lock past
// LOCK_YOUNG_MS whose socket does not answer is a dead daemon's, whatever its pid.
// A young lock with no pid yet is a daemon between its mkdir and its pid write, or one that died
// there: it is waited on until it names a pid or is no longer young, so the second is taken over
// within the client's 3 s rather than left to block every start. LOCK_ROUNDS: how often it tries,
// since another start can move a lock away between two of its steps.
const LOCK_ROUNDS = 6;
async function takeLock() {
  for (let i = 0; i < LOCK_ROUNDS; i++) {
    if (writePid()) return true;
    const was = lockId();
    let pid = lockOwner();
    const until = Date.now() + LOCK_YOUNG_MS + 200;
    while (!pid && lockAge() < LOCK_YOUNG_MS && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
      pid = lockOwner();
    }
    if (!pid || alive(pid)) {
      if (lockAge() < LOCK_YOUNG_MS) return "other";
      if (pid && (await answers(paths().sock))) return "other";
    }
    // A dead daemon's lock (only daemons make it): it goes, and the lock is taken again.
    takeOver(was);
  }
  return false;
}

export function isMain(url) {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url)); } catch { return false; }
}

async function main() {
  if (!ownDir()) { process.stderr.write("agent-threads: the run folder is a link or not ours\n"); process.exit(7); }
  const got = await takeLock();
  if (got === "other") process.exit(0);
  if (!got) { process.stderr.write("agent-threads: could not take the lock\n"); process.exit(7); }
  dropOwn(["sock"]);
  const idleMs = Number(process.env.THREADS_SERVER_IDLE_MS) > 0 ? Number(process.env.THREADS_SERVER_IDLE_MS) : IDLE_MS;
  // The search index of a long session (searchindex.js): THREADS_SEARCH_INDEX=0 turns it off
  // (and its folder's files are removed), THREADS_SEARCH_INDEX_MIN_MB is the session size it
  // starts at and THREADS_SEARCH_INDEX_MAX_MB the size its folder is kept to.
  const mb = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) * 1048576 : fallback);
  const searchIndex = { dir: cacheDir(), minBytes: mb("THREADS_SEARCH_INDEX_MIN_MB", MIN_BYTES), capBytes: process.env.THREADS_SEARCH_INDEX === "0" ? 0 : mb("THREADS_SEARCH_INDEX_MAX_MB", CAP_BYTES) };
  // THREADS_SERVER_KEEP_MB: the memory the sessions it holds may take together (index.js).
  const server = createServer({ hash: HASH, searchIndex, appHome: appHomeOf(), keepBytes: mb("THREADS_SERVER_KEEP_MB", KEEP_BYTES) });
  let inflight = 0;
  let idle = null;
  let turn = 0;
  let quitting = false;
  let follow = null;
  let link = null;
  const quit = (code = 0) => {
    if (quitting) return;
    quitting = true;
    try { follow?.kill(); } catch {}
    const ending = server.close({ mute: true });
    link?.close();
    // Only while the lock is still this daemon's.
    if (lockOwner() === process.pid) dropOwn();
    // The scripts it runs end first; a client gets no reply meanwhile, as from a daemon that is gone.
    if (ending) ending.finally(() => process.exit(code));
    else process.exit(code);
  };
  const arm = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    turn++;
    if (quitting) return;
    // Armed while an index is built too (no request ends when it does), and checked again then.
    if (inflight === 0) idle = setTimeout(idled, idleMs);
  };
  // No request for idleMs. A request that comes while the clients are asked starts the time again (arm).
  const idled = async () => {
    if (!server.waiting()) { quit(0); return; }
    const mine = turn;
    const stay = server.building() || !link || (await link.someoneThere(Math.min(ASK_MS, idleMs)));
    if (mine !== turn) return;
    if (stay) arm();
    else quit(0);
  };
  // The long-lived client, one at a time (follow.js): requests from other machines reach the
  // socket through it, with no Node start each. Without it they come one process each, as before.
  // One that ends while the daemon lives is started again after FOLLOW_AGAIN_MS; after
  // FOLLOW_TRIES in a row that each ended within FOLLOW_SHORT_MS it is left off, and said so.
  let followFails = 0;
  const startFollow = () => {
    if (process.env.THREADS_FOLLOW === "off" || quitting) return;
    const at = Date.now();
    const c = spawn(process.execPath, [fileURLToPath(new URL("./follow.js", import.meta.url)), followBox(), paths().sock], { stdio: "ignore" });
    let over = false;
    const ended = () => {
      if (over) return;
      over = true;
      if (quitting || follow !== c) return;
      follow = null;
      followFails = Date.now() - at < FOLLOW_SHORT_MS ? followFails + 1 : 0;
      if (followFails >= FOLLOW_TRIES) { process.stderr.write("agent-threads: the long-lived client keeps ending, so each request starts its own process\n"); return; }
      setTimeout(startFollow, FOLLOW_AGAIN_MS);
    };
    follow = c;
    c.on("error", ended);
    c.once("exit", ended);
  };
  const sock = listen((conn) => {
    let buf = "";
    // The connection's own requests: one that closes (a client that went away) ends every
    // request it still has out, a follow first of all, so the daemon holds nothing for it.
    const requests = server.connection();
    conn.setEncoding("utf8");
    conn.on("error", () => {});
    conn.on("close", () => requests.close());
    conn.on("data", (d) => {
      buf += d;
      let i = buf.indexOf("\n");
      while (i >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        i = buf.indexOf("\n");
        if (!line.trim()) continue;
        inflight++;
        arm();
        requests.handle(line).then((out) => {
          if (!conn.destroyed) conn.write(`${out}\n`);
          inflight--;
          arm();
        });
      }
    });
  });
  sock.on("error", (e) => { process.stderr.write(`agent-threads: ${e.message}\n`); quit(7); });
  sock.listen(paths().sock, () => {
    arm();
    startFollow();
  });
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => quit(0));
  // The WebSocket for the mod here; without it the Unix socket still serves.
  const track = (p) => {
    inflight++;
    arm();
    return p.finally(() => { inflight--; arm(); });
  };
  listenWs(server, { track }).then((w) => {
    if (quitting) { w.close(); return; }
    link = w;
    wsInfo = { host: w.host, port: w.port, token: w.token, pid: process.pid, gen: server.gen };
    try { writeWs(); } catch (e) { process.stderr.write(`agent-threads: the WebSocket's file: ${e.message}\n`); }
  }, (e) => process.stderr.write(`agent-threads: no WebSocket: ${e.message}\n`));
}

if (isMain(import.meta.url)) main();
