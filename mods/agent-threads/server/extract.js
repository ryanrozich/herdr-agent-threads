// agent-threads session server: core/extract.sh's read of one chunk of a transcript, in
// JavaScript in the server's own process, where the script starts about 30 for every line an
// agent writes. extractChunk({ file, offset, max, harness, env, ms }) resolves to the text the
// script would print, or to null for whatever this does not read exactly as the script does:
// the caller then runs the script (index.js extract). That is an agent other than those in
// READERS, an extractor switch in env (SWITCHES), a line over LINE_MAX, a line that does not
// parse, bytes that are not UTF-8, half a surrogate pair, a number put in a text that jq writes
// another way, one too large for a double, and any error. Two differences are left in: an
// object put in a text has its number-like keys first, and a line nested thousands of levels
// deep is read, not dropped.
//
// The programs are nojq.js's, the ones a machine with no jq runs. A read of up to HERE_MAX runs
// here. A longer one runs in a worker thread, this same file, so no request waits for it; the
// worker ends WORKER_IDLE_MS after its last read and gives its memory back.
// test/server-extract.test.js compares both readers.
import { isUtf8 } from "node:buffer";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const { BYTES, JqError, PER_LINE, written } = createRequire(import.meta.url)("./nojq.js");

export const HERE_MAX = 256 * 1024;
export const WORKER_IDLE_MS = 5000;
// extract.sh's line_max, its default output ceiling, and the least a chunk is halved from.
const LINE_MAX = 64 * 1024 * 1024;
const OUT_MAX = 6291456;
const HALF_MIN = 65536;
// THREADS_SCRIPT_READ=1 turns this reader off. The others change what the script reads.
const SWITCHES = ["THREADS_SCRIPT_READ", "THREADS_LINE_MAX", "THREADS_SIDECHAIN", "THREADS_SHORT_ALL", "THREADS_FORK", "THREADS_SKILL"];
// Each agent read here, as extract.sh reads it: drop, the lines its grep leaves out; short, its
// perl filter; events, its jq program; head and headBytes, what names the file's contents.
const READERS = {
  claude: {
    drop: /^\{"type":"([^uasc]|u[^s]|a[^gst]|ag[^e]|s[^y]|c[^u])|"attachment":\{"type":"([^q]|q[^u])/,
    short: BYTES["pre-claude"]([], {}),
    events: PER_LINE.extract,
    head: /"uuid":"([0-9a-f-]*)"/,
    headBytes: 65536,
  },
};
// A whole pair, or an escaped backslash: a u after that one starts no escape.
const PAIR = /\\\\|\\u[dD][89abAB][0-9A-Fa-f]{2}\\u[dD][c-fC-F][0-9A-Fa-f]{2}/g;
const HALF = /\\u[dD][89a-fA-F]/;
const STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/g;
const NUMBER = /-?\d[\d.eE+-]*/g;

function readAt(fd, offset, length) {
  const b = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, b, got, length - got, offset + got);
    if (n <= 0) break;
    got += n;
  }
  return b.subarray(0, got);
}

// Whether jq writes the values of this line into a text as JSON.stringify does. jq keeps a
// number's digits as they are in the file (1.50) and writes its exponent its own way (1E-7), and
// some versions escape U+007F.
function writtenAsJq(line) {
  if (line.includes("\x7f") || /\\u007f/i.test(line)) return false;
  return (line.replace(STRING, "").match(NUMBER) ?? []).every((n) => !/e/i.test(n) && String(Number(n)) === n);
}

// A number too large for a double (1e309): JSON.stringify writes null for it, and jq 1E+309.
const HUGE = /\d[eE]\+?\d{3}|\d{309}/;
const huge = (line) => HUGE.test(line) && HUGE.test(line.replace(STRING, ""));

// The events of whole lines as JSON lines, with their size in bytes, or null (see the top).
function eventsOf(b, reader) {
  if (!isUtf8(b) || b.includes(0)) return null;
  const out = [];
  let size = 0;
  let failed = false;
  const emit = (x) => { const j = JSON.stringify(x); size += Buffer.byteLength(j) + 1; out.push(j); };
  for (let at = 0; at < b.length;) {
    const end = b.indexOf(10, at) + 1;
    // Each byte as one character, as the script's grep and perl see a line.
    const raw = b.latin1Slice(at, end);
    const text = reader.drop.test(raw) ? "" : reader.short(raw);
    if (text !== "" && text.trim() !== "") {
      failed = false;
      if (HALF.test(text) && HALF.test(text.replace(PAIR, " "))) return null;
      if (huge(text)) return null;
      let l;
      try { l = JSON.parse(text === raw ? b.utf8Slice(at, end) : Buffer.from(text, "latin1").toString("utf8")); } catch { return null; }
      if (l !== null && typeof l === "object" && !Array.isArray(l)) {
        written.n = 0;
        try { reader.events(l, emit, { reasoning: "0" }, {}); } catch (e) {
          if (!(e instanceof JqError)) throw e;
          failed = true;
        }
        if (written.n > 0 && !writtenAsJq(text)) return null;
      }
    }
    at = end;
  }
  // The script fails when jq stopped on the last line.
  return failed ? null : { out, size };
}

// One chunk, read and parsed at once.
export function extractSync({ file, offset, max, harness }) {
  const reader = READERS[harness];
  let fd = null;
  try {
    const st = statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) return st ? null : '{"k":"missing"}\n';
    fd = openSync(file, "r");
    const { size } = fstatSync(fd);
    const first = readAt(fd, 0, Math.min(reader.headBytes, size));
    if (first.includes(0)) return null;
    const top = `{"k":"file","size":${size},"head":"${reader.head.exec(first.latin1Slice())?.[1] ?? ""}"}\n`;
    if (offset >= size) return `${top}{"k":"chunk","used":0}\n`;
    let want = Math.min(max, LINE_MAX);
    const b = readAt(fd, offset, Math.min(want, size - offset));
    for (let cut = ""; ; cut = ',"cut":true') {
      const piece = b.subarray(0, want);
      const used = piece.lastIndexOf(10) + 1;
      if (used === 0 && piece.length >= LINE_MAX) return null;
      const r = eventsOf(piece.subarray(0, used), reader);
      if (!r) return null;
      if (r.size > OUT_MAX && want > HALF_MIN) { want = Math.floor(want / 2); continue; }
      return `${top}{"k":"chunk","used":${used}${cut}}\n${r.out.length ? `${r.out.join("\n")}\n` : ""}`;
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// The worker and the reads it has not answered, each by its id. It holds the process open only
// while it has one.
let worker = null;
let idle = null;
let ids = 0;
const waiting = new Map();
function endWorker() {
  const w = worker;
  worker = null;
  clearTimeout(idle);
  for (const done of [...waiting.values()]) done(null);
  w?.terminate();
}
function inWorker(ask, ms) {
  return new Promise((resolve) => {
    clearTimeout(idle);
    if (!worker) {
      const w = worker = new Worker(new URL(import.meta.url), { workerData: { extract: true } });
      w.on("message", ({ id, out }) => waiting.get(id)?.(out));
      // An error (out of memory, say) or an early exit: what it had goes to the script.
      for (const ev of ["error", "exit"]) w.on(ev, () => { if (worker === w) endWorker(); });
    }
    const id = ++ids;
    const timer = setTimeout(endWorker, ms);
    waiting.set(id, (out) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(out);
      if (waiting.size || !worker) return;
      worker.unref();
      idle = setTimeout(endWorker, WORKER_IDLE_MS);
      idle.unref();
    });
    worker.ref();
    worker.postMessage({ id, ask });
  });
}

export async function extractChunk({ file, offset, max, harness, env = {}, ms }) {
  if (!Object.hasOwn(READERS, harness) || offset < 0 || SWITCHES.some((k) => env[k])) return null;
  const ask = { file, offset, max, harness };
  let left = 0;
  try { left = statSync(file).size - offset; } catch {}
  if (Math.min(left, max) <= HERE_MAX) return extractSync(ask);
  try { return await inWorker(ask, ms); } catch { return null; }
}

if (!isMainThread && workerData?.extract) parentPort.on("message", ({ id, ask }) => parentPort.postMessage({ id, out: extractSync(ask) }));
