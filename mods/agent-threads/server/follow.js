// agent-threads: the one long-lived client of this machine's session server, `node
// server/follow.js <box> <socket>`, started by the daemon (daemon.js) as its child. It keeps one
// connection to the daemon's socket for every pane's requests, so a request from another
// machine costs a shell and no Node start: core/rpc.sh leaves the request in the box, a 0700
// folder under the home, and reads the reply from a pipe of its own.
//
// The box: `in`, a named pipe this client reads one request number per line from; `pid`, this
// client's pid, written once it reads `in`; `q.<n>`, request n's one JSON line, written by
// core/rpc.sh and removed here once read; `r.<n>`, the named pipe core/rpc.sh made for the reply.
// Each request goes to the daemon with an id of this client's own, since two windows count
// their ids alike, and its reply goes back with the id it came with. A request that cannot be
// sent (bad JSON, no connection, an id the server would refuse), that goes on a connection of its
// own (ownWay: a cancel, an export's first page), or whose connection
// is lost is answered "!", and core/rpc.sh then sends it the old way (server/rpc.js), which
// also tells the mod when no daemon answers.
// A lost connection is opened again after BACKOFF_MS; after GIVE_UP_MS without one, or once the
// daemon that started it is gone, the client removes its box and exits.
// It writes only in its box (makeBox, dropBox, takeReq, answer; test/server-readonly.test.js).
import { execFileSync } from "node:child_process";
import { constants, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { Socket, connect } from "node:net";
import { dirname } from "node:path";
import { isMain, ours } from "./daemon.js";
import { MAX_ID, idOf, versionOf } from "./protocol.js";

export const BACKOFF_MS = [100, 250, 500, 1000, 2000, 5000];
export const GIVE_UP_MS = 30000;
// How long a reply waits for a reader that has not opened the pipe.
const READER_MS = 2000;
const NUM = /^[0-9]{1,10}$/;

// The box, made new (a box left by an earlier client goes), with `in` open for reading: its fd,
// or null when the folder above it is a link or another user's.
function makeBox(box) {
  const run = dirname(box);
  mkdirSync(run, { recursive: true, mode: 0o700 });
  if (!ours(run, false)) return null;
  rmSync(box, { recursive: true, force: true });
  mkdirSync(box, { mode: 0o700 });
  execFileSync("mkfifo", ["-m", "600", `${box}/in`], { stdio: "ignore" });
  const fd = openSync(`${box}/in`, constants.O_RDWR | constants.O_NONBLOCK);
  writeFileSync(`${box}/pid`, String(process.pid), { mode: 0o600 });
  return fd;
}
// Removes the box while it is still this client's.
function dropBox(box) {
  let pid = null;
  try { pid = Number(readFileSync(`${box}/pid`, "utf8").trim()) || null; } catch { pid = null; }
  if (pid === process.pid) rmSync(box, { recursive: true, force: true });
}
// Request n's line, removed from the box; null when it is not there.
function takeReq(box, n) {
  const file = `${box}/q.${n}`;
  let text = null;
  try { text = readFileSync(file, "utf8").trim(); } catch { text = null; }
  try { unlinkSync(file); } catch {}
  return text;
}
// Writes text as request n's reply, one line. The pipe is opened without waiting, so a requester
// that went away costs nothing (core/rpc.sh holds its end open from before it asks); one that has
// not opened its end yet is waited for, READER_MS at most.
function answer(box, n, text, since = Date.now()) {
  const file = `${box}/r.${n}`;
  let fd = null;
  try { fd = openSync(file, constants.O_WRONLY | constants.O_NONBLOCK); } catch (e) {
    if (e.code === "ENXIO" && Date.now() - since < READER_MS) { setTimeout(() => answer(box, n, text, since), 10); return; }
    try { unlinkSync(file); } catch {}
    return;
  }
  const out = new Socket({ fd, readable: false, writable: true });
  out.on("error", () => {});
  out.end(`${text}\n`);
}

// The id a request goes to the daemon with, for this client's count k: k itself, or k as a
// string of digits with zeros before it, as long on the line as the request's own id. The server
// keeps a reply under its limit with the id it was sent, so the reply with its own id back in
// is no longer than the one the server measured. null: the own id is longer on the line than
// any id the server takes (one full of escapes), and the request goes the old way.
export function innerId(k, id) {
  const own = Buffer.byteLength(JSON.stringify(id));
  const digits = String(k);
  if (digits.length >= own) return k;
  const chars = Math.max(digits.length, own - 2);
  return chars <= MAX_ID ? digits.padStart(chars, "0") : null;
}
// The count k an id of this client's stands for at the start of a reply line, or NaN.
const INNER = /^\{"id":(?:([0-9]+)|"([0-9]+)"),/;
export const innerOf = (line) => { const m = INNER.exec(line); return m ? Number(m[1] ?? m[2]) : Number.NaN; };

// The reply line with the id the request came with (a number or a string, else null, as the
// server gives it): the server writes the id first, so only the line's start is read.
export function withId(line, id) {
  const own = typeof id === "number" || typeof id === "string" ? id : null;
  // A function, so a "$" in the id is not read as a replacement pattern.
  return line.replace(INNER, () => `{"id":${JSON.stringify(own)},`);
}

// Whether a request goes the old way, a process and a connection of its own, and not through
// this client. cancel: it ends requests of its own connection only, and here every pane's
// requests share one, so a target could name another pane's request; on its own connection it
// finds none, as it always did through core/rpc.sh. A detail with no call to name, in `call`
// or in a string id: the server refuses it, and here this client's own id could pass for one.
// An export's first page: it may take minutes to write, and the others wait for it, so it has to
// end with the requester. The daemon sees that on a connection of its own only. Its later pages
// are kept and come at once.
export const ownWay = (req) => !req || typeof req !== "object" || Array.isArray(req) || idOf(req) === null || req.op === "cancel"
  || (req.op === "detail" && typeof req.call !== "string" && typeof req.id !== "string")
  || (req.op === "export" && req.next == null && req.part == null);

// The request as it goes to the daemon, with this client's id k. A detail of the first
// revision in version 1 that names its call in its id (protocol.js callOf) keeps that name as
// `call`, which the server reads first; version 2 and revision 2 take the call from `call`
// only, and are refused without one as they are on a connection of their own.
export function outgoing(req, k) {
  const out = { ...req, id: k };
  if (req.op === "detail" && typeof req.call !== "string" && versionOf(req) < 2 && req.rev !== 2) out.call = req.id;
  return out;
}

function main() {
  const [box, sock] = process.argv.slice(2);
  if (!box?.startsWith("/") || !sock?.startsWith("/")) { process.stderr.write("usage: follow.js <box> <socket>\n"); process.exit(2); }
  const fd = makeBox(box);
  if (fd == null) process.exit(7);
  const parent = process.ppid;
  const pending = new Map();
  let conn = null;
  let seq = 0;
  let tries = 0;
  let lostAt = Date.now();
  const quit = () => { dropBox(box); process.exit(0); };
  const open = () => {
    const c = connect(sock);
    let buf = "";
    c.setEncoding("utf8");
    c.once("connect", () => { conn = c; tries = 0; });
    c.on("data", (d) => {
      buf += d;
      let i = buf.indexOf("\n");
      while (i >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        i = buf.indexOf("\n");
        const k = innerOf(line);
        const p = pending.get(k);
        if (!p) continue;
        pending.delete(k);
        answer(box, p.n, withId(line, p.id));
      }
    });
    c.on("error", () => {});
    c.once("close", () => {
      if (conn === c) { conn = null; lostAt = Date.now(); }
      for (const p of pending.values()) answer(box, p.n, "!");
      pending.clear();
      if (Date.now() - lostAt > GIVE_UP_MS) quit();
      setTimeout(open, BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)]);
    });
  };
  const take = (n) => {
    if (!NUM.test(n)) return;
    const text = takeReq(box, n);
    let req = null;
    try { req = JSON.parse(text); } catch { req = null; }
    // A request whose id the server would refuse (none, or not one it sends back) is not sent
    // from here, since it would go with an id that passes: it goes the old way and gets the
    // server's own refusal.
    if (!conn || ownWay(req)) { answer(box, n, "!"); return; }
    const k = ++seq;
    const inner = innerId(k, req.id);
    if (inner === null) { answer(box, n, "!"); return; }
    pending.set(k, { n, id: req.id });
    conn.write(`${JSON.stringify(outgoing(req, inner))}\n`);
  };
  const inbox = new Socket({ fd, readable: true, writable: false });
  let buf = "";
  inbox.setEncoding("utf8");
  inbox.on("error", quit);
  inbox.on("data", (d) => {
    buf += d;
    let i = buf.indexOf("\n");
    while (i >= 0) {
      take(buf.slice(0, i));
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
    }
  });
  setInterval(() => { if (process.ppid !== parent) quit(); }, 250);
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, quit);
  open();
}

if (isMain(import.meta.url)) main();
