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
//
// Herdr ends a mod's work that runs for about half a second without a break, and in its
// interpreter the mod's scripts take a good part of that. So add() is written as one flat loop
// (no call per byte), and a caller with many texts takes a break between them (main.js readCore).
export function hasher() {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  const add = (str) => {
    let h = hi;
    let l = lo;
    let p = 0;
    const n = str.length;
    for (let i = 0; i < n; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0x80) {
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
          const d = str.charCodeAt(i + 1);
          if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
        }
        if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
        // The bytes before the last one; the last goes through the line every ASCII byte does.
        const lead = c < 0x800 ? [0xc0 | (c >> 6)] : c < 0x10000 ? [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63)] : [0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63)];
        for (const x of lead) {
          l = (l ^ x) >>> 0;
          p = l * 0x1b3;
          h = (Math.imul(h, 0x1b3) + Math.floor(p / 0x100000000) + (l << 8)) >>> 0;
          l = p >>> 0;
        }
        c = 0x80 | (c & 63);
      }
      l = (l ^ c) >>> 0;
      p = l * 0x1b3;
      h = (h * 0x1b3 + (p - (p >>> 0)) / 0x100000000 + l * 0x100) >>> 0;
      l = p >>> 0;
    }
    // The NUL that ends it (0 xor l is l).
    p = l * 0x1b3;
    hi = (Math.imul(h, 0x1b3) + Math.floor(p / 0x100000000) + (l << 8)) >>> 0;
    lo = p >>> 0;
  };
  return { add, hex: () => hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0") };
}
// One run of a job for all who ask while it is under way: share(start) gives its answer. A run ends
// without a word when the pane that began it closes, or when Herdr stopped it: it never settles, and
// no catch or finally of it runs. So the job is started anew, for those who wait too, by the next to
// ask once the run is older than ms, and by share.again(), from a pane's 1 s timer after another one
// closed (share.left). Never from the closing pane: what is asked of Herdr meanwhile ends with it.
export function sharedRun(ms, now = Date.now) {
  let cur = null;
  const go = (c, start) => {
    const n = (c.n = (c.n ?? 0) + 1);
    Object.assign(c, { at: now(), start });
    const over = (say) => (v) => { if (cur === c) cur = null; say(v); };
    // A run that failed says so only when no newer one is out.
    start().then(over(c.yes), (e) => { if (c.n === n) over(c.no)(e); });
  };
  const share = (start) => {
    if (!cur) {
      const c = (cur = {});
      c.ans = new Promise((yes, no) => Object.assign(c, { yes, no }));
      go(c, start);
      return c.ans;
    }
    const { ans } = cur;
    if (now() - cur.at >= ms) go(cur, start);
    return ans;
  };
  share.left = false;
  share.again = () => { share.left = false; if (cur) go(cur, cur.start); };
  return share;
}
// The order the names are hashed in, whatever order they come in.
export const hashOrder = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
export function coreHash(texts) {
  const pairs = (Array.isArray(texts) ? texts : Object.entries(texts ?? {})).map(([n, t]) => [String(n), String(t ?? "")]);
  pairs.sort((x, y) => hashOrder(x[0], y[0]));
  const h = hasher();
  for (const [name, text] of pairs) { h.add(name); h.add(text); }
  return h.hex();
}

// What `remote.sh hello <hash>` printed, as { home, os, hashOk, missing, have }, or null when
// it is not that answer. home must be an absolute path; missing and have keep only names.
// ok says whether sessions can be read there: jq is the one tool that is required, and Node 18
// or later does in its place (core/lines.sh then runs the jq programs under Node).
const names = (x) => (Array.isArray(x) ? x.filter((n) => typeof n === "string" && /^[A-Za-z0-9_.+-]+$/.test(n)) : []);
// Its first line: the lines after are the session server's (serverSaid).
export function parseHello(stdout) {
  let j;
  try { j = JSON.parse(String(stdout ?? "").trim().split("\n")[0]); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  if (typeof j.home !== "string" || !j.home.startsWith("/")) return null;
  const home = j.home.replace(/\/+$/, "") || "/";
  const missing = names(j.missing);
  return { home, os: typeof j.os === "string" ? j.os : "", hashOk: j.hash_ok === true, missing, have: names(j.have), ok: !missing.includes("jq") || names(j.have).includes("node") };
}

// The files the mod runs on a machine, by their path in the mod's folder: locate.sh, every
// script in core/, image.sh (not run there yet, but kept in the hash so a later part needs no new
// folder), and the session server, whose .js run there under Node: server/ and the core/ files
// it imports (core/turns.js, its core/held.js, core/again.js, core/together.js, core/ran.js, core/read.js, core/burn.js and core/senders.js for
// a session, core/ledger.js with its core/trajectory.js, core/words.js and core/ids.js for the
// ledger op, core/thinking.js and core/steps.js with its core/timing.js for the thinking and
// steps ops, core/atif.js for the export op, core/pinfile.js for the pins op, and core/locate.js
// for the locate op; the mod's other core/*.js run here only).
// test/remote-hello.test.js checks the list against the folders.
export const REMOTE_FILES = [
  "locate.sh", "image.sh",
  "core/again.js", "core/atif.js", "core/burn.js", "core/calls.sh", "core/codex-lines.pl", "core/ends.pl", "core/extract-agy.jq", "core/extract-codex.jq", "core/extract-cursor.jq",
  "core/extract-pi.jq", "core/extract.jq", "core/extract.sh", "core/held.js", "core/ids.js", "core/ledger.js", "core/lines.pl", "core/lines.sh", "core/locate.js",
  "core/opencode-calls-v2.sql", "core/opencode-calls.sql", "core/opencode-read-v2.sql", "core/opencode-read.sql",
  "core/opencode.sh", "core/pinfile.js", "core/ran.js", "core/read.js", "core/remote.sh", "core/rpc.sh", "core/senders.js", "core/steps.js", "core/thinking.js", "core/timing.js", "core/together.js", "core/toolschema.pl", "core/toolschema.sh", "core/trajectory.js", "core/turns.js", "core/words.js",
  "server/agents-codex.js", "server/agents-opencode.js", "server/agents.js", "server/codexlines.js", "server/daemon.js", "server/export.js", "server/exportrun.js", "server/extract.js", "server/follow.js", "server/image.js", "server/index.js", "server/nojq.js", "server/pins.js", "server/protocol.js", "server/rpc.js", "server/searchindex.js", "server/searchpush.js", "server/serve.js", "server/watch.js", "server/ws.js",
];

// Where the scripts for hash are kept on a machine whose home is home.
export const coreDir = (home, hash) => `${home === "/" ? "" : home}/.cache/agent-threads/core-${hash}`;
// The hash of the scripts in such a folder. After an update that can be the version before's (main.js
// machineOf): a server run from it goes by this hash, and answers to no other.
export const hashOfDir = (dir) => String(dir).split("/core-").at(-1);

// Puts the scripts on a machine, in one exec with no input: sh -c BOOT sh <dir> <hash> <name>
// <text> .... It writes only inside <dir>, which must be <home>/.cache/agent-threads/core-<hash>
// (or /.cache/..., for a home that is the root folder),
// and only the names in REMOTE_FILES' form (core/ and server/ one level deep): the folder made
// with mode 700, each file through a temp name and a rename, and .hash last, so a folder with
// .hash is whole. The mod's one write on another machine; test/readonly.test.js allows exactly
// this line.
export const BOOT = 'd=$1 h=$2; shift 2; case $h in "" | *[!0-9a-f]*) exit 2 ;; esac; case $d in /*/.cache/agent-threads/core-"$h" | /.cache/agent-threads/core-"$h") ;; *) exit 2 ;; esac; case $d in *..* | *[[:cntrl:]]*) exit 2 ;; esac; umask 077; mkdir -p "$d/core" "$d/server" || exit 3; while [ $# -ge 2 ]; do case $1 in locate.sh | image.sh | core/*.sh | core/*.jq | core/*.pl | core/*.sql | core/*.js | server/*.js) ;; *) exit 2 ;; esac; case $1 in *..* | core/*/* | server/*/*) exit 2 ;; esac; printf %s "$2" > "$d/$1.$$" && mv -f "$d/$1.$$" "$d/$1" || exit 3; shift 2; done; printf %s "$h" > "$d/.hash.$$" && mv -f "$d/.hash.$$" "$d/.hash"';

// The exec arguments that put texts ([name, text] pairs) in dir.
export const bootArgs = (dir, hash, texts) => ["-c", BOOT, "sh", dir, hash, ...texts.flat()];
// The same with the texts packed, for a slow link: sh -c UNBOOT sh <BOOT> <dir> <hash> <part> ...,
// the parts one stream, in base64, of every name and text, each ended by the character 036, which
// none has. One stream, since unpacking each text by itself runs four programs for each: a second
// or more on a busy machine. UNBOOT splits it into BOOT's own arguments and hands over to BOOT, so
// every check of the folder and of each name, and every write, is BOOT's and unchanged. It writes
// nothing itself, and exits 4, before BOOT starts, when the stream does not unpack whole (a
// machine without the tools): the texts are then sent as they are.
export const UNBOOT = 'b=$1 d=$2 h=$3; shift 3; a=$(printf %s "$@" | base64 --decode 2> /dev/null | gzip -dc 2> /dev/null) || exit 4; set -f; IFS=$(printf "\\036"); exec sh -c "$b" sh "$d" "$h" $a';
export const UNBOOT_NO = 4;
// Packs the texts on this computer; packedBoot makes the arguments of what that printed, in parts
// under the 128 KB Linux takes in one argument, or null when it is not base64.
export const packArgs = (texts) => ["-c", 'printf "%s\\036" "$@" | gzip -9c | base64 | tr -d "\\n"', "sh", ...texts.flat()];
export function packedBoot(dir, hash, stdout) {
  const all = String(stdout ?? "").trim();
  if (!/^[A-Za-z0-9+/=]+$/.test(all)) return null;
  return ["-c", UNBOOT, "sh", BOOT, dir, hash, ...all.match(/.{1,65536}/g)];
}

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

// What the session server said to the hello that went along with the machine's own (core/remote.sh
// hello <hash> <request>): a list of one answer or two (a second only when it differs), each a
// reply line, or the exit code core/rpc.sh ended with, as { code, stdout }. Empty when it was not
// asked: the scripts were not in place.
export function serverSaid(stdout) {
  return String(stdout ?? "").trim().split("\n").slice(1, 3).map((l) => {
    const code = /^\{"exit":(\d+)\}$/.exec(l)?.[1];
    return code != null ? { code: Number(code), stdout: "" } : { code: 0, stdout: l };
  });
}

// A reply core/rpc.sh packed (its -z): what this computer unpacks it with, in arguments of
// imageArgs' size, or null for a plain one. Every reply line starts with "{".
export const UNPACK = 'printf %s "$@" | base64 --decode | gunzip';
export const packedArgs = (stdout) => (String(stdout ?? "").startsWith("gz:") ? ["-c", UNPACK, "sh", ...imageArgs(String(stdout).slice(3).trim())] : null);
// The ops whose replies are asked for packed: not an image's, which is packed already, nor the
// short ones.
export const PACK_OPS = new Set(["turns", "follow", "turn", "calls", "detail", "search", "ledger", "thinking", "steps"]);

// ---- pasted images of a session on another machine ----
// The machine's session server gives each image in pages (op image, server/image.js); each page
// is handed to imagecache.sh on this computer, which keeps the finished file in the mod's image
// cache, in a folder of the machine's and session's own.

// The cache folder of a session on a machine: letters, digits, - and _ only, and never a
// local session's folder (its bare id).
export const imageFolder = (on, sid) => `on-${coreHash([["on", String(on)]]).slice(0, 8)}-${sid}`;
// A page's base64 as arguments of at most IMG_ARG characters each (a multiple of 4, so each is
// whole base64): one argument has a limit of its own on Linux.
export const IMG_ARG = 96000;
export function imageArgs(data) {
  const out = [];
  for (let i = 0; i < data.length; i += IMG_ARG) out.push(data.slice(i, i + IMG_ARG));
  return out;
}
const IMG_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const IMG_MAX = 52428800;
// What image.sh and imagecache.sh print, as [{ i, file, w, h } | { i, gone: true } | { i, at }].
export function imageLines(stdout) {
  return String(stdout ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && Number.isInteger(x.i ?? 0))
    .map((x) => (x.gone === true ? { i: x.i, gone: true }
      : /^[0-9A-Za-z_-]+-\d+\.(png|jpg|gif|webp)$/.test(String(x.file)) && Number.isInteger(x.i) ? { i: x.i, file: x.file, w: Number(x.w) || 0, h: Number(x.h) || 0 }
        : Number.isInteger(x.at) && x.i == null ? { at: x.at } : null))
    .filter(Boolean);
}
// The server's error codes that say an image will never load: the prompt's line or its image
// line is not in the transcript, or the image is past the prompt's last.
export const IMG_FINAL = ["read_failed", "bad_request"];
// imagecache.sh's exit for bytes that are all here and are no image.
const IMG_NOT_ONE = 6;
// A prompt's images, fetched into the cache: { files, failed, fail, final, lost }.
//   files   each image that is here now ({ i, file, w, h }) or gone there ({ i, gone: true })
//   fail    the images (i) that did not load and may on another try: an error reply of the
//           server's other than IMG_FINAL, a write that failed, pages that do not add up
//   final   the images that will not load however often they are asked for (IMG_FINAL, or bytes
//           the cache does not keep as an image)
//   lost    the machine gave no reply: nothing more was asked of it, and the images not yet
//           loaded are in fail
//   failed  whether any image is in fail or final
// The callbacks:
//   have()                         imagecache.sh have, as an exec result
//   ask(i, at)                     the server's image reply (its ok), or a throw: with the
//                                  server's code when it answered with an error, with none when
//                                  it did not answer
//   put(name, at, of, args)        imagecache.sh part, as an exec result
export async function fetchImages({ u, count, have, ask, put }) {
  const files = [];
  const fail = [];
  const final = [];
  let lost = false;
  // Why the images after this one are not asked for: "final" or "lost".
  let stop = null;
  const here = await have().catch(() => null);
  const got = new Map((here?.code === 0 ? imageLines(here.stdout) : []).filter((x) => x.file).map((x) => [x.i, x]));
  for (let i = 0; i < count; i++) {
    if (got.has(i)) { files.push(got.get(i)); continue; }
    if (stop) { (stop === "final" ? final : fail).push(i); continue; }
    let never = false;
    try {
      let at = 0;
      for (let page = 0; ; page++) {
        let ok;
        try { ok = await ask(i, at); } catch (e) {
          if (IMG_FINAL.includes(e?.code)) { stop = "final"; never = true; } else if (!e?.code) { stop = "lost"; lost = true; }
          throw e;
        }
        if (ok?.gone === true) { files.push({ i, gone: true }); break; }
        if (ok?.none === true) break;
        const ext = IMG_EXT[ok?.mt];
        if (!ext || !Number.isInteger(ok.of) || ok.of < 1 || ok.of > IMG_MAX || ok.at !== at || typeof ok.data !== "string" || !ok.data || ok.data.length % 4 || page > ok.of) throw new Error("not an image page");
        const r = await put(`${u}-${i}.${ext}`, at, ok.of, imageArgs(ok.data));
        if (r?.code === IMG_NOT_ONE) { never = true; throw new Error("not an image"); }
        const line = r?.code === 0 ? imageLines(r.stdout)[0] : null;
        if (line?.file) { files.push({ ...line, i }); break; }
        if (!line || !(line.at > at)) throw new Error("the page was not kept");
        at = line.at;
      }
    } catch { (never ? final : fail).push(i); }
  }
  return { files, failed: fail.length + final.length > 0, fail, final, lost };
}
