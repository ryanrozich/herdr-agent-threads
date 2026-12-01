// agent-threads: sessions on another machine, as pure functions (no Herdr imports), so the
// tests run them under bun. A terminal on another machine has an address "<machine>/tN"
// (Herdr's terminals() list, and hc get); the mod reads its session with exec and
// readTextFile given { on: machine }. Local behaviour and every local key are unchanged: each
// function here gives what the mod used before when the machine is null.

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
// ok says whether sessions can be read there: jq is the one tool that is required.
const names = (x) => (Array.isArray(x) ? x.filter((n) => typeof n === "string" && /^[A-Za-z0-9_.+-]+$/.test(n)) : []);
export function parseHello(stdout) {
  let j;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  if (typeof j.home !== "string" || !j.home.startsWith("/")) return null;
  const home = j.home.replace(/\/+$/, "") || "/";
  const missing = names(j.missing);
  return { home, os: typeof j.os === "string" ? j.os : "", hashOk: j.hash_ok === true, missing, have: names(j.have), ok: !missing.includes("jq") };
}

// Stubs (the tests come first).
export const REMOTE_FILES = [];
export const coreDir = () => "";
export const BOOT = "";
export const bootArgs = () => [];
