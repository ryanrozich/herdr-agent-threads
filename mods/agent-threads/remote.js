// agent-threads: sessions on another machine, as pure functions (no Herdr imports), so the
// tests run them under bun. A terminal on another machine has an address "<machine>/tN"
// (Herdr's terminals() list, and hc get); the mod reads its session with exec and
// readTextFile given { on: machine }. Local behaviour and every local key are unchanged: each
// function here gives what the mod used before when the machine is null.
import { capsOf } from "./server/protocol.js";

// "m1/t4" -> { on: "m1", term: "t4" }; "t4" -> { on: null, term: "t4" }. It splits at the last
// slash, so a machine name with dots or slashes in it ("peer.test", "a/b") stays whole. An
// address with nothing after the slash, or nothing before it, is not a remote one.
export function splitAddress(address) {
  const a = typeof address === "string" ? address : "";
  const at = a.lastIndexOf("/");
  if (at <= 0 || at === a.length - 1) return { on: null, term: a };
  return { on: a.slice(0, at), term: a.slice(at + 1) };
}

// The key of a transcript file across machines: the path when it is local, "<machine>:<path>"
// when it is not. A local path starts with "/" and an OpenCode file is "<db>#<id>", so no
// remote key equals a local one.
export function fileKey(on, file) {
  return on ? `${on}:${file}` : file;
}

// The pins key of a session: "claude:<id>" as before when local, "<machine>|claude:<id>" when
// not. parsePins keeps any key, so an existing pins.json loads unchanged.
export function sessionKeyOn(on, harness, id) {
  const k = `${harness}:${id}`;
  return on ? `${on}|${k}` : k;
}

// A 64-bit FNV-1a over the scripts the mod runs on a machine, as 16 hex digits. It names the
// folder the scripts are put in there, so a changed script gives a new folder. texts is a
// list of [name, text] (or an object of name: text); the pairs are taken sorted by name, and
// each name and text is ended with a NUL, so moving bytes from one to the next changes it.
// Herdr's runtime has neither TextEncoder nor (to be safe) BigInt, so the hash is kept as two
// 32-bit halves and the text is walked as UTF-8 by hand: a lone surrogate counts as U+FFFD, as
// TextEncoder has it. Times the prime 2^40 + 0x1b3: the low half times 0x1b3, its carry, and the
// low half shifted 8 into the high half (2^40 is 2^8 past it).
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
export function coreHash(texts) {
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
      times(); // the NUL that ends it (0 xor h is h)
    }
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

// What `remote.sh hello <hash>` printed, as { home, os, hashOk, missing, have }, or null when
// it is not that answer. home must be an absolute path; missing and have keep only names.
// ok says whether sessions can be read there: jq is the one tool that is required, and Node 18
// or later does in its place (core/lines.sh then runs the jq programs under Node).
const names = (x) => (Array.isArray(x) ? x.filter((n) => typeof n === "string" && /^[A-Za-z0-9_.+-]+$/.test(n)) : []);
export function parseHello(stdout) {
  let j;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  if (typeof j.home !== "string" || !j.home.startsWith("/")) return null;
  const home = j.home.replace(/\/+$/, "") || "/";
  const missing = names(j.missing);
  return { home, os: typeof j.os === "string" ? j.os : "", hashOk: j.hash_ok === true, missing, have: names(j.have), ok: !missing.includes("jq") || names(j.have).includes("node") };
}

// The files the mod runs on a machine, by their path in the mod's folder: locate.sh, every
// script in core/, image.sh (not run there yet, but kept in the hash so a later part needs no new
// folder), and the session server, whose .js run there under Node: server/ and the core/ files
// it imports (core/turns.js, core/burn.js and core/senders.js for a session, and core/ledger.js
// with its core/trajectory.js, core/words.js and core/ids.js for the ledger op; the mod's other
// core/*.js run here only).
// test/remote-hello.test.js checks the list against the folders.
export const REMOTE_FILES = [
  "locate.sh", "image.sh",
  "core/burn.js", "core/calls.sh", "core/ends.pl", "core/extract-agy.jq", "core/extract-codex.jq", "core/extract-cursor.jq",
  "core/extract-pi.jq", "core/extract.jq", "core/extract.sh", "core/ids.js", "core/ledger.js", "core/lines.pl", "core/lines.sh",
  "core/opencode-calls-v2.sql", "core/opencode-calls.sql", "core/opencode-read-v2.sql", "core/opencode-read.sql",
  "core/opencode.sh", "core/remote.sh", "core/rpc.sh", "core/senders.js", "core/trajectory.js", "core/turns.js", "core/words.js",
  "server/daemon.js", "server/follow.js", "server/index.js", "server/nojq.js", "server/protocol.js", "server/rpc.js", "server/serve.js", "server/watch.js", "server/ws.js",
];

// Where the scripts for hash are kept on a machine whose home is home.
export const coreDir = (home, hash) => `${home === "/" ? "" : home}/.cache/agent-threads/core-${hash}`;

// Puts the scripts on a machine, in one exec with no input: sh -c BOOT sh <dir> <hash> <name>
// <text> .... It writes only inside <dir>, which must be <home>/.cache/agent-threads/core-<hash>,
// and only the names in REMOTE_FILES' form (core/ and server/ one level deep): the folder made
// with mode 700, each file through a temp name and a rename, and .hash last, so a folder with
// .hash is whole. The mod's one write on another machine; test/readonly.test.js allows exactly
// this line.
export const BOOT = 'd=$1 h=$2; shift 2; case $h in "" | *[!0-9a-f]*) exit 2 ;; esac; case $d in /*/.cache/agent-threads/core-"$h") ;; *) exit 2 ;; esac; case $d in *..* | *[[:cntrl:]]*) exit 2 ;; esac; umask 077; mkdir -p "$d/core" "$d/server" || exit 3; while [ $# -ge 2 ]; do case $1 in locate.sh | image.sh | core/*.sh | core/*.jq | core/*.pl | core/*.sql | core/*.js | server/*.js) ;; *) exit 2 ;; esac; case $1 in *..* | core/*/* | server/*/*) exit 2 ;; esac; printf %s "$2" > "$d/$1.$$" && mv -f "$d/$1.$$" "$d/$1" || exit 3; shift 2; done; printf %s "$h" > "$d/.hash.$$" && mv -f "$d/.hash.$$" "$d/.hash"';

// The exec arguments that put texts ([name, text] pairs) in dir.
export const bootArgs = (dir, hash, texts) => ["-c", BOOT, "sh", dir, hash, ...texts.flat()];

// The mod's session server on a machine (server/, run through core/rpc.sh), protocol version 1
// (the server also speaks 2, for other clients; the mod stays on 1).
// A request is one JSON line { id, op, v, ...fields }; rpcReq makes one with an id of its own.
export const SERVER_V = 1;
let rpcId = 0;
export const rpcReq = (op, fields = {}) => ({ id: ++rpcId, op, v: SERVER_V, ...fields });
// What hello printed: { ok: true, gen, node, pid, caps } when it is this protocol's answer from
// the server of this mod's scripts (hash), else { ok: false, why }. caps: what the server can
// do, by op name (hello's capabilities; for a server from before them, its ops list as
// revision 1), so the mod sends an op only when the server has it.
export function parseServerHello(stdout, hash) {
  let j;
  try { j = JSON.parse(String(stdout ?? "").trim()); } catch { return { ok: false, why: "not JSON" }; }
  const ok = j?.ok;
  if (!j || j.v !== SERVER_V || !ok || typeof ok !== "object") return { ok: false, why: "version" };
  if (ok.server !== "agent-threads" || ok.v !== SERVER_V) return { ok: false, why: "version" };
  if (ok.hash !== hash) return { ok: false, why: "hash" };
  return { ok: true, gen: typeof ok.gen === "string" ? ok.gen : null, node: typeof ok.node === "string" ? ok.node : null, pid: Number.isInteger(ok.pid) ? ok.pid : null, caps: capsOf(ok) };
}
