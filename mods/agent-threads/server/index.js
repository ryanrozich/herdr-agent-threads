// agent-threads session server: the sessions it holds and the ops that serve them, with no
// transport. createServer({ hash, gen, now }) returns { handle(line), connection(), close() }:
// handle takes one request line (or an object) and resolves to its one reply line, without the
// newline. serve.js (stdio), daemon.js (a Unix socket) and ws.js (its WebSocket) carry the
// lines, each of their connections through a connection() of its own: cancel ends a request
// the same connection has in flight, and closing the connection ends all of them.
//
// Each session is built as the mod's own reader builds it (main.js Threads.read), from the
// same extractors, and nothing of the budget: the server only reads transcripts, and
// the one file of a person's it writes is the mod's pins.json (pins.js). A Claude Code transcript is read in this process (extract.js), the rest, and what
// that leaves, by the scripts run as child processes.
import { spawn } from "node:child_process";
import { readFile, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, hiddenBy, matchPlace, parseChunk, searchHead, newSession, remarkSenders, turnSums } from "../core/turns.js";
import { CHUNK, READ_CHUNK, readSession } from "../core/read.js";
import { turnBy } from "../core/held.js";
import { turnIds } from "../core/ids.js";
import { ALL_ROWS, agentWritesEnds, filterRows, ledgerItems, ledgerJoin, ledgerTotals, ledgerTurn, readingTurn, sessionHasEnds } from "../core/ledger.js";
import { countSender, parseSenders } from "../core/senders.js";
import { AGENT_READS, AGENTS_DEFAULT, CAP, CHECK_MAX, CODES, DEADLINE_MAX, NO_AGENT, OPS, PUSH_KINDS, VERSIONS, WAIT_DEFAULT, LIMIT_DEFAULT, PROMPT_START, SEARCH_V, SEARCH_PAGE, callOf, capabilities, check, idOf, cursorOf, failure, nextToken, parseNext, parseSeq, reply, toWire, versionOf, wireSession, LEDGER_V, LEDGER_PAGE, LEDGER_LISTS, ledgerToken, parseLedgerToken, wireRow, wireTotals } from "./protocol.js";
import { createSearchIndex, indexable } from "./searchindex.js";
import { createSearchPush } from "./searchpush.js";
import { watchSession, watchFolder } from "./watch.js";
import { HERE_MAX, extractChunk } from "./extract.js";
import { imagePage, imageStore } from "./image.js";
import { createExports } from "./export.js";
import { agentEvent, createAgents, cutOf } from "./agents.js";
import { createCodexAgents } from "./agents-codex.js";
import { opencodeAgents } from "./agents-opencode.js";
import { pinsKey, pinsOf, pinsRead, savePins } from "./pins.js";
import { readThinking, seekArgs, thinkArgs, thinkChunks, thinkingWire, PROMPT_HEAD } from "../core/thinking.js";
import { forkOffset, newSteps, readSteps, stepsWire, subFile } from "../core/steps.js";
import { claudePaths, findSession, foundWire, labelOf } from "../core/locate.js";

export { CHUNK, READ_CHUNK };
// An extractor's output is under 6 MiB; this only keeps a runaway from taking the machine.
const MAX_BUFFER = 256 * 1024 * 1024;
// calls.sh's stderr in a reply, and an extractor's in an error message.
const ERR_CHARS = 2000;
const READ_ERR_CHARS = 200;
// How long one extractor call may run (a 16 MiB chunk takes about 1.5 s).
const RUN_MS = 120000;
// How long an extractor that was told to end has to remove its temporary files.
const END_MS = 2000;
// How many scripts read sessions for the first time at once. The rest wait, first come first
// served; a script's time (RUN_MS) counts from its own start. One that has run for PLACE_MS keeps
// no other out any more: with four that hang, the next waits for that long and not for RUN_MS.
export const EXTRACTORS = 4;
const PLACE_MS = 5000;
// How long a server that closes lets its scripts end by themselves.
const CLOSE_MS = 1000;
// How long a session's watchers stay after its last follow returned.
const WATCH_KEEP_MS = 30000;
// The least time between two reads that a followed session's changes start: the first change
// after a quiet time is read at once, and those of a burst together, so a line every few
// milliseconds does not make a push each.
export const READ_GAP_MS = 250;
// How long a search's subscription waits after a fault before it looks again (searchpush.js).
const SEARCH_RETRY_MS = 1000;
// The same for a fork whose caller's transcript could not be read (ownFrom).
const FORK_RETRY_MS = 2000;
// How long after its deadline a search that has not answered is given up.
const SEARCH_LATE_MS = 1000;
// The sessions held stay while they take no more than KEEP_BYTES of memory together (heldBytes).
// Past it the ones unused for ACTIVE_MS go, the one asked for longest ago first; one with a
// follow out, a read or a marking going stays, and counts as used when that ends. A cursor
// from before is answered as replaced (retired below). KEEP_MS: how long a call's result is
// kept after its last request, and an unused session's search index stays open (its file is
// locked to every other server meanwhile).
export const KEEP_BYTES = 256 * 1024 * 1024;
const KEEP_MS = 600000;
// How many subagent transcripts' reads are kept for the steps op.
const STEP_READS = 4;
const ACTIVE_MS = 60000;
// The memory a session takes, from its turns' sizes (sizeOf): HELD_BASE, HELD_TURNS times the
// sizes, and HELD_ROWS times them again once its ledger rows are made. Set above what Node's
// heap grew by for six sessions of 37 to 580 MB, which took 0.9 to 34 MB with their rows.
const HELD_BASE = 512 * 1024;
const HELD_TURNS = 3;
const HELD_ROWS = 1.5;
// The big turns kept as text per session, so every piece of one comes from one version of it.
const SNAPS = 2;
// The search streams whose newest seq is remembered; past it the oldest is let go.
const STREAMS = 256;

// How many turns a search looks at before it lets the server's other requests run.
export const SEARCH_SLICE = 200;

// detail, revision 2: how many calls' results are kept for their later pages, the bytes of
// output they may hold between them (the newest is kept whatever its size), and the least room
// a page's output has beside its fields, which the input gives way to.
const DETAILS = 4;
const DETAIL_BYTES = 64 * 1024 * 1024;
const DETAIL_ROOM = 8192;
// The ledger: how many turns' rows one request builds at most (2,000 turns took about 70 ms),
// and how many it builds before it lets the server's other requests run.
export const LEDGER_TURNS = 2000;
export const LEDGER_SLICE = 200;
// A push's room for its own fields beside the turns reply it carries, and the start of that
// reply's line, which the push leaves out (subscribe).
const PUSH_ROOM = 1024;
// How long the server marks or counts turns by sender rules before it lets other requests in:
// a rule may take many steps on a prompt (core/senders.js senderCost), so marking goes on after
// a pause, and one senders.check stops there and says where to go on from.
const SENDERS_MS = 25;
// How long a page from the end waits, at most, for the count of the hidden turns it leaves out
// (hiddenOf), and how many lists of rules a session keeps such a count for.
const COUNT_MS = 500;
const COUNT_LISTS = 4;
const PUSH_PREFIX = '{"id":null,"v":1,"ok":';
// A search with an index asks it for INDEX_FIRST turns first, and goes on by scan when the
// index names one turn in INDEX_DENSE or more of those it answered for (see search).
export const INDEX_FIRST = 32;
export const INDEX_DENSE = 16;

// turns { from: "end" } on a file the server has not read to its end: a file over TAIL_MIN
// bytes has its last TAIL_SPAN bytes read once, beside the read from the top, and after that
// only what the file gains. A smaller file is one read anyway. TAIL_POLL: how often a request
// that waits for more than the tail it has looks at the file's size.
export const TAIL_MIN = 8 * 1024 * 1024;
export const TAIL_SPAN = 2 * 1024 * 1024;
const TAIL_POLL = 500;
// OpenCode's database and Cursor's transcripts are not read by bytes from the end (as the
// pane's own look at a file's end, main.js openPeek).
const TAIL_HARNESSES = new Set(["claude", "codex", "pi", "antigravity"]);
// Room in a page from the end for its rest and tail fields, which are filled after the turns.
const END_ROOM = 320;

const CORE = join(dirname(fileURLToPath(import.meta.url)), "..", "core");
const script = (name) => join(CORE, name);

class ReadFailed extends Error {
  constructor(code, stderr) {
    // A script by its name alone: a long path to core/ would leave no room for the reason.
    super(`The extractor stopped (exit ${code}): ${String(stderr ?? "").replaceAll(`${CORE}/`, "").trim().slice(0, READ_ERR_CHARS) || "no message"}`);
    this.code = code;
  }
}

// An extractor that runs past ms is ended, with every process it started, and gives exit 124,
// so a stalled read fails and lets go of its session. signal: the request's own (cancelled, or
// past its deadline), which ends it the same way, with exit 125. spawn, not execFile, which
// does not pass `detached` on: the script must lead a process group of its own for the group
// to be ended, or only the sh goes and its perl and jq read on. live: a set that holds the
// script's way to be signalled while it runs (createServer close).
function runGroup(args, env, ms = RUN_MS, signal = null, live = null) {
  return new Promise((resolve) => {
    let timer = null;
    let settled = false;
    let child = null;
    let stdout = "";
    let stderr = "";
    let size = 0;
    const send = (sig) => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
    // SIGTERM first: extract.sh then removes its temporary files, which hold what it read.
    let killer = null;
    const end = () => { send("SIGTERM"); killer ??= setTimeout(send, END_MS, "SIGKILL").unref(); };
    const stop = () => { end(); done({ code: 125, stdout: "", stderr: "the request was ended" }); };
    const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(r); };
    // lost: the script did not end by itself, or never began, so its code is no answer of its own.
    const failed = (message) => done({ code: 1, stdout, stderr: stderr || message, lost: true });
    try { child = spawn("sh", args, { env, detached: true }); } catch (err) { failed(String(err?.message ?? err)); return; }
    live?.add(send);
    const take = (stream, add) => {
      stream.setEncoding("utf8");
      stream.on("data", (d) => {
        size += d.length;
        if (size > MAX_BUFFER) { end(); done({ code: 1, stdout, stderr: `the extractor wrote more than ${MAX_BUFFER} characters`, over: MAX_BUFFER, lost: true }); return; }
        add(d);
      });
    };
    take(child.stdout, (d) => { stdout += d; });
    take(child.stderr, (d) => { stderr += d; });
    child.on("error", (err) => { if (child.pid == null) live?.delete(send); failed(String(err?.message ?? err)); });
    child.on("close", (code, sig) => {
      live?.delete(send);
      // A child of the sh can outlive it: the timer is for that one.
      try { if (killer) process.kill(-child.pid, 0); } catch { clearTimeout(killer); }
      if (typeof code === "number") done({ code, stdout, stderr });
      else failed(`the extractor was ended by ${sig ?? "a signal"}`);
    });
    timer = setTimeout(() => {
      end();
      done({ code: 124, stdout: "", stderr: `the extractor ran past ${ms} ms` });
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

// Whether a lookup script's end (r, as run gives it) is its own answer: 0 with what it found, or 1
// for nothing there. Any other code, and one that was killed or never started, is a failure. So is
// a shell in it that could not start a program (noStart), which then goes on as if that had
// printed nothing, and any message of opencode.sh, whose sqlite3 also fails with 1: but for a
// database with no table yet, which holds no session. etime's failure is a machine without ps:
// the process's age is then not known.
function answered(path, args, r) {
  if (r.lost || noStart(path, r.stderr)) return false;
  if (r.code === 0 || (args[0] === "etime" && r.code !== 124)) return true;
  if (!path.endsWith("opencode.sh")) return r.code === 1;
  return /\bno such table: session\b/.test(r.stderr) || (r.code === 1 && !r.stderr.trim());
}
// Whether the shell that ran the script at path said, in a line of its own, that it could not start
// a program: "<path>: 12: Cannot fork" (dash) or "<path>: fork: Resource temporarily unavailable"
// (bash, whose "fork: retry: …" before that is not the end of it).
const NO_START = /^(?:(?:line )?\d+: )?(?:[^\s:]+: )?(?:Cannot fork|Pipe call failed|cannot make pipe[^:]*: [^:]+|fork: (?!retry: )[^:]+)$/;
const noStart = (path, stderr) => stderr.split("\n").some((l) => l.startsWith(`${path}: `) && NO_START.test(l.slice(path.length + 2)));

// What one chunk of the session takes to read, as main.js readArgs (no output ceiling).
function readArgs(e, offset, chunk) {
  if (e.harness === "opencode") return [script("opencode.sh"), "read", e.db, e.oid, String(offset), String(chunk)];
  if (e.harness === "claude") return [script("extract.sh"), e.file, String(offset), String(chunk)];
  return [script("extract.sh"), e.file, String(offset), String(chunk), e.harness];
}

// Whether nothing watched e since `since`: no watch on its file, and longer ago than one is
// kept (WATCH_KEEP_MS). What is read then was not seen arriving (core/read.js lapsed).
const unwatched = (e, since, at) => !e.watch && since != null && at - since > WATCH_KEEP_MS;

// Reads e's session from its offset to the end (core/read.js). No budget and no pauses: the
// session is whole between two awaits. onChunk runs after each applied chunk.
export async function readTo(e, { now = Date.now, onChunk = null, restart } = {}) {
  const s = e.s;
  // As main.js does: asked as each chunk is in, and once more at the end, for a computer that
  // slept or a read that took long. From the last read's end, or from this one's start when a
  // gap is known already (e.lapsed).
  const since = e.lapsed === true || e.readAt == null ? now() : e.readAt;
  const lapsed = () => { if (unwatched(e, since, now())) e.lapsed = true; return e.lapsed === true; };
  const read = readSession(s, { now, seen: e.watched === true, lapsed, restart: () => { restart(e); }, event: e.event ?? null });
  try {
    let r = read.next();
    while (!r.done) {
      if (r.value.k === "call") {
        let out = null;
        let failed = null;
        try { out = await extract(e, r.value.chunk); } catch (err) { failed = err; }
        r = failed ? read.throw(failed) : read.next(out);
        continue;
      }
      if (r.value.k === "chunk") onChunk?.();
      r = read.next();
    }
  } catch (err) {
    // Part of a chunk is in and the offset has not moved: the session starts over, so no later
    // read adds that part twice and no client is sent half of it.
    if (s.partial) restart(e);
    throw err;
  }
  s.loaded = true;
  // From here on what turns up is seen as it happens, also in a file written again from the top
  // (restartSession: not loaded, but watched), as the pane has it.
  e.watched = true;
  // Still set: the file is read once more, and that read sees nothing arrive (pull).
  e.lapsed = unwatched(e, since, now());
  e.readAt = now();
  s.error = null;
}
// script: a tail's read (tailOf), which stays with the script. place: waits for one of the server's
// places (EXTRACTORS), for this chunk only, so a long session keeps no other out. A tail's read has
// none and waits for no other: it is what a client sees first, and small. Neither has the read
// of what a session gained since it was read to its end.
async function extract(e, chunk) {
  // A fork's own start is looked for again as long as nothing after it was read: its caller's
  // records can still be on their way into the file.
  if (e.ownFrom && (e.s.offset === 0 || e.s.offset === e.ownAt)) e.s.offset = e.ownAt = await e.ownFrom();
  const out = e.script ? null : await extractChunk({ file: e.file, offset: e.s.offset, max: chunk, harness: e.harness, env: e.env, ms: e.runMs });
  if (out !== null) return out;
  const read = () => (e.run ?? runGroup)(readArgs(e, e.s.offset, chunk), e.env, e.runMs);
  const r = await (e.place && !e.s.loaded ? e.place(read) : read());
  if (r.code !== 0) throw new ReadFailed(r.code, r.stderr);
  return r.stdout;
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
function pageOf(s, from, since, max, base, summary = false) {
  const parts = [];
  let used = base;
  let n = from;
  for (; n <= s.turns.length; n++) {
    const t = turnBy(s.turns, n);
    if (!t || (since != null && !(t.v > since))) continue;
    let json = JSON.stringify(summary ? summaryOf(t) : toWire(t));
    let size = Buffer.byteLength(json) + 1;
    if (base + size > max) { json = JSON.stringify({ n: t.n, big: true }); size = Buffer.byteLength(json) + 1; }
    if (used + size > max && parts.length) break;
    parts.push(json);
    used += size;
  }
  return { parts, next: n <= s.turns.length ? n : null };
}

// About the characters a turn's JSON takes, without making it: every string's length and a
// few for each key, number and bracket. Kept by the turn's version, so a session's sizes are
// added up once and then only for the turns that changed. finals are steps already counted.
const SIZES = new WeakMap();
function weigh(x) {
  if (typeof x === "string") return x.length + 2;
  if (x === null || typeof x !== "object") return 6;
  if (Array.isArray(x)) { let n = 2; for (const v of x) n += weigh(v) + 1; return n; }
  if (x instanceof Map) { let n = 12; for (const [k, v] of x) n += weigh(k) + weigh(v) + 4; return n; }
  if (x instanceof Set) { let n = 12; for (const v of x) n += weigh(v) + 1; return n; }
  if (ArrayBuffer.isView(x)) return 12 + x.length * 8;
  let n = 2;
  for (const k of Object.keys(x)) if (k !== "finals") n += k.length + 4 + weigh(x[k]);
  return n;
}
export function sizeOf(t) {
  const had = SIZES.get(t);
  if (had && had.v === t.v) return had.size;
  const size = weigh(t);
  SIZES.set(t, { v: t.v, size });
  return size;
}
// About the bytes of memory a session the server holds takes. The turns are added up again only
// when the session changed.
export function heldBytes(e) {
  const s = e.s;
  if (e.sized?.s !== s || e.sized.v !== s.version || e.sized.n !== s.turns.length) {
    let sum = 0;
    for (const t of s.turns) if (t) sum += sizeOf(t);
    e.sized = { s, v: s.version, n: s.turns.length, sum };
  }
  let snaps = 0;
  for (const x of e.snaps.values()) snaps += x.length * 2;
  return HELD_BASE + e.sized.sum * (HELD_TURNS + (e.ledger ? HELD_ROWS : 0)) + snaps;
}
// A turn with no reply text and no steps: its number, version, times, the start of its prompt,
// its size (sizeOf), how many tool calls it made, and which of FLAGS it has.
const FLAGS = ["agent", "cmd", "done", "interrupted", "self"];
export function summaryOf(t) {
  const flags = FLAGS.filter((k) => t[k]);
  if (t.errors?.length) flags.push("errors");
  return { n: t.n, v: t.v, ts: Number.isFinite(t.ts) ? t.ts : null, end: Number.isFinite(t.endTs) ? t.endTs : null, prompt: String(t.prompt ?? "").slice(0, PROMPT_START), size: sizeOf(t), tools: t.tools ?? 0, flags };
}
// What a page from the end leaves out, the turns before number `first`: how many, their sizes
// added up, the first and last of their times, and what they add up to in calls and tokens
// (core/turns.js turnSums, the one way the mod counts), so a client that holds only the turns
// after them can say what the whole session does. A time only first seen (tsSeen) is the first
// only on turn 1 (budget.js startOf).
function restOf(list, first) {
  let size = 0;
  let start = null;
  let last = null;
  for (let i = 0; i < first - 1; i++) {
    const t = list[i];
    if (!t) continue;
    size += sizeOf(t);
    if (start === null && Number.isFinite(t.ts) && (!t.tsSeen || !i)) start = t.ts;
    const at = Number.isFinite(t.endTs) ? t.endTs : t.ts;
    if (Number.isFinite(at)) last = at;
  }
  return { count: Math.max(0, first - 1), size, first: start, last, sums: turnSums(list.slice(0, Math.max(0, first - 1)).filter(Boolean)) };
}
// How many of a session's oldest turns are agent messages with no reply of their own by some
// sender rules (hiddenBy), as sums: sums[n] is how many of turns 1 to n. v: the session's version
// they are of. Whether a turn is one hangs on it and the turns before it, so of a session that
// moved on the turns before the first that changed keep theirs (searchHead).
const newCount = (list) => ({ rules: parseSenders(list).rules, v: 0, sums: [0] });
// The sum of turns 1 to n, counted on from where c ends until the clock passes until (one turn at
// least): null when it did not get there, and the next call goes on.
function countOn(s, c, n, until) {
  if (c.v !== s.version) {
    c.sums.length = Math.min(c.sums.length, searchHead(s.turns, c.v) + 1);
    c.v = s.version;
  }
  while (c.sums.length <= n) {
    const t = turnBy(s.turns, c.sums.length);
    c.sums.push(c.sums.at(-1) + (t && hiddenBy(c.rules, t, s.turns) ? 1 : 0));
    if (performance.now() >= until) break;
  }
  return c.sums[n] ?? null;
}
// The page of a list's turns that ends at number `last`, newest first until `limit` turns or
// the reply is full, given back oldest first. first: the number of its oldest turn (last + 1
// with none). A turn too large for one reply goes as { n, big }, as in pageOf.
// low: the lowest number taken. shift: added to every number sent (a tail's turns, tailPage).
// fill: the bytes past which no more turns are taken, the newest going whatever its size. A turn
// sent as big counts for all its bytes there, since the client fetches those next (not a tail's,
// which it cannot fetch).
function endPageOf(list, last, limit, max, base, summary, low = 1, shift = 0, fill = null) {
  const parts = [];
  let used = base;
  let took = base;
  let n = Math.min(last, list.length);
  for (; n >= low && parts.length < limit; n--) {
    const t = list[n - 1];
    if (!t) continue;
    const w = summary ? summaryOf(t) : toWire(t);
    if (shift) for (const k of ["n", "answeredBy", "answeredIn"]) if (typeof w[k] === "number") w[k] += shift;
    let json = JSON.stringify(w);
    let size = Buffer.byteLength(json) + 1;
    const whole = size;
    if (base + size > max) { json = JSON.stringify({ n: t.n + shift, big: true }); size = Buffer.byteLength(json) + 1; }
    const cost = shift ? size : whole;
    if (parts.length && (used + size > max || (fill != null && took + cost > fill))) break;
    took += cost;
    parts.push(json);
    used += size;
  }
  return { parts: parts.reverse(), first: n + 1 };
}

// A reply line with the turns' JSON put in as it is, so no turn is stringified twice.
function withList(req, ok, key, parts) {
  const mark = `@@${Math.random().toString(36).slice(2)}@@`;
  const line = JSON.stringify(reply(req.id, { ...ok, [key]: mark }, req.v));
  const list = `[${parts.join(",")}]`;
  return line.replace(JSON.stringify(mark), () => list);
}

// Starts the session over from the top (a replaced file), as main.js restart: the version goes
// on up, so a cursor from before it is replaced, and it is not loaded until that read ends.
export function restartSession(e) {
  const s = e.s;
  Object.assign(s, newSession(s.id, s.file), { version: s.version + 1, clock: s.clock, senders: s.senders ?? null, loaded: false, partial: false });
  e.base = s.version;
  e.event?.again();
  // The old file's tail is not the new file's.
  if (e.tail) e.tail = null;
  // Its ledger rows hold the old file's turns, which heldBytes does not count.
  if (e.ledger) e.ledger = null;
}

// What one session is held by: its agent, its file and, in OpenCode, its database and id. One
// path asked for as another agent's is another session, and so is one read as a subagent's own
// (side, server/agents.js find).
const keyOf = (x) => [x.harness, x.file, ...(x.harness === "opencode" ? [x.db ?? "", x.oid ?? ""] : x.side ? ["agent"] : [])].join("\u0000");

export function createServer({ hash = "dev", gen, now = Date.now, env = process.env, keepMs = KEEP_MS, keepBytes = KEEP_BYTES, runMs = RUN_MS, placeMs = PLACE_MS, exportMs, tailMin = TAIL_MIN, tailSpan = TAIL_SPAN, markMs = SENDERS_MS, countMs = COUNT_MS, ledgerTurns = LEDGER_TURNS, ledgerSlice = LEDGER_SLICE, searchSlice = SEARCH_SLICE, searchBreath, searchIndex = null, appHome = null } = {}) {
  const GEN = gen ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
  // By keyOf, as retired, senders and the search's streams are.
  const sessions = new Map();
  // The version each session let go of had: one asked for again starts above it, so a
  // cursor or next token from before is stale.
  const retired = new Map();
  // The sender rules a client sent for a session with open: { sig, rules, notes }. Kept
  // for the server's run, so a session let go of and named again is marked as it was.
  const senders = new Map();
  const timers = new Set();
  // What hello answers with stats: counts, sizes and times since the server started, of no
  // session by name. fresh: sessions read from nothing to their end (again: ones let go of
  // since their last read), with their files' bytes. memory: requests for a session that found
  // it read (had).
  const born = now();
  const fresh = { n: 0, again: 0, ms: 0, max_ms: 0, bytes: 0, failed: 0 };
  const dropped = { n: 0, bytes: 0 };
  let memory = 0;
  const had = (e) => Boolean(e.s.loaded && !e.s.missing);
  const stats = () => ({ up_ms: now() - born, fresh, memory, dropped, held: { n: sessions.size, bytes: [...sessions.values()].reduce((n, e) => n + heldBytes(e), 0) } });
  let closed = false;
  let muted = false;
  // The scripts running now, each as the function that signals its process group. None starts
  // once the server is closed.
  const live = new Set();
  const run = (args, env, ms, signal) => (closed ? Promise.resolve({ code: 125, stdout: "", stderr: "the server is closed", lost: true }) : runGroup(args, env, ms, signal, live));
  // One of the EXTRACTORS places, for as long as fn takes, or placeMs if that is less.
  let reads = 0;
  const line = [];
  const place = async (fn) => {
    if (reads < EXTRACTORS) reads++;
    else await new Promise((r) => line.push(r));
    // A place goes from one to the next in line.
    let mine = true;
    const give = () => { if (!mine) return; mine = false; if (line.length) line.shift()(); else reads--; };
    const timer = setTimeout(give, placeMs);
    timer.unref?.();
    try { return await fn(); } finally { clearTimeout(timer); give(); }
  };
  let subs = 0;
  let images = null;
  // The search index of a long session (searchindex.js). Only a server given a folder for it
  // keeps one (the daemon); without, and whenever an index is not there, a search scans.
  // A build waits between its slices until no request is being answered (active: every op
  // but a follow, which only waits), so a search or a read is not slowed by one.
  let active = 0;
  const resting = [];
  const rest = () => { if (active === 0 || closed) for (const r of resting.splice(0)) r(); };
  const quiet = () => new Promise((r) => setImmediate(() => { if (active === 0 || closed) r(); else resting.push(r); }));
  // What it asks of an OpenCode database (opencode.sh bytes and has): a number, or null.
  const rows = async (op, db, oid) => {
    const r = await run([script("opencode.sh"), op, db, oid], env, runMs);
    return r.code === 0 && /^\d+\s*$/.test(r.stdout) ? Number(r.stdout) : null;
  };
  const index = createSearchIndex({ now, pause: quiet, rows, ...(searchIndex ?? {}) });
  // The subagent transcripts read for steps, by file: { reader, at, q }. STEP_READS at most, the
  // one asked for longest ago let go first.
  const stepReads = new Map();

  const later = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    timers.add(t);
    return t;
  };
  const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };
  const sleep = (ms) => new Promise((r) => later(ms, r));
  // The session in the trajectory form (export.js), which asks nothing of the sessions held.
  const exports = createExports({ gen: GEN, run, env, now, later, cancel, keepMs, runMs: exportMs, ReadFailed });

  function entryOf(req) {
    const key = keyOf(req);
    let e = sessions.get(key);
    if (!e) {
      const s = freshSession(req.file, req.harness, senders.get(key)?.rules ?? null);
      s.version = retired.has(key) ? retired.get(key) + 1 : 0;
      if (req.side) s.agentRead = req.agent;
      e = { key, file: req.file, back: retired.has(key), spent: 0, done: null, harness: req.harness, db: req.db ?? null, oid: req.oid ?? null, ...sideOf(req.side ?? null), nextSide: null, of: req.of ?? null, ownAt: null, retry: null, why: null, runMs, run, place, s, base: s.version, reading: null, again: false, follows: new Set(), watch: null, fresh: [], keep: null, snaps: new Map(), ledger: null, used: 0, tail: null, failed: false, marking: 0, counts: new Map() };
      sessions.set(key, e);
    }
    // Its other file can be written after its transcript, and say then what it is.
    if (e.side && JSON.stringify(req.side) !== JSON.stringify(e.nextSide ?? e.side)) e.nextSide = req.side;
    e.used = now();
    sweep(e);
    return e;
  }
  // Lets go of the oldest sessions past the memory budget (see KEEP_BYTES), never cur, the one
  // asked for last. Called when a request names a session and when what one holds has grown or
  // its work has ended; while the sessions are past the budget it runs again, with no request,
  // once the next of them is unused long enough.
  let sweepTimer = null;
  function sweep(cur) {
    if (closed) return;
    const t = now();
    const active = Math.min(ACTIVE_MS, keepMs);
    const free = [...sessions.values()].filter((e) => e !== cur && !e.follows.size && !e.reading && !e.marking).sort((a, b) => a.used - b.used);
    let bytes = 0;
    for (const e of sessions.values()) bytes += heldBytes(e);
    let next = null;
    for (const e of free) {
      const unused = t - e.used;
      if (bytes > keepBytes && unused >= active) { const held = heldBytes(e); bytes -= held; dropped.n++; dropped.bytes += held; forget(e); }
      else if (bytes > keepBytes) next ??= active - unused;
      else if (unused >= keepMs) index.forget(e);
    }
    cancel(sweepTimer);
    sweepTimer = null;
    if (next != null) {
      sweepTimer = later(Math.max(1, next), () => { sweepTimer = null; sweep([...sessions.values()].reduce((a, b) => (b.used >= (a?.used ?? 0) ? b : a), null)); });
      sweepTimer.unref?.();
    }
    sweepDetails();
  }
  function forget(e) {
    if (e.watch) { e.watch(); e.watch = null; }
    cancel(e.keep);
    cancel(e.retry);
    e.tail = null;
    index.forget(e);
    sessions.delete(e.key);
    retired.set(e.key, e.s.version);
  }

  // A gap since the last read, noted before a follow puts a watch on the file.
  function lapse(e) {
    if (unwatched(e, e.readAt, now())) e.lapsed = true;
  }

  // Where a forked subagent's own records start, after the ones it copied from its caller
  // (extract.sh forkstart), or 0 when it has only a reference to them (Claude Code 2.1.358). With no
  // answer, or no caller to compare a copy with, nothing is read: from the top it would be the caller's chat.
  async function ownFrom(file, caller) {
    const r = await run([script("extract.sh"), file, "0", "0", "claude", "forkstart", caller], env, runMs);
    if (r.stdout.includes('"caller":false')) throw Object.assign(new ReadFailed(r.code, ""), { message: "The transcript this agent was forked from is not there" });
    if (r.code !== 0 || !/"k":"(fork|missing)"/.test(r.stdout)) throw new ReadFailed(r.code, r.stderr);
    return forkOffset(r.stdout);
  }
  // How an entry reads one of a session's agents (server/agents.js find), or a session itself.
  const sideOf = (side) => ({
    side, event: side ? agentEvent(side) : null, ownFrom: side?.caller ? () => ownFrom(side.path, side.caller) : null,
    env: side ? { ...env, THREADS_SIDECHAIN: "1", ...(side.skill ? { THREADS_SKILL: side.skill } : {}), ...(side.caller ? { THREADS_FORK: "1" } : {}) } : env,
  });

  // Reads what is new, once at a time: a pull asked for while one runs runs again after it.
  function pull(e) {
    lapse(e);
    if (e.reading) { e.again = true; return e.reading; }
    e.reading = (async () => {
      let t = 0;
      try {
        do {
          e.again = false;
          t = now();
          // With no request to say so (entryOf), a subscription looks itself whether the agent's other
          // file is another now.
          if (e.of && e.follows.size) {
            const side = await agentLists.find(e.of.file, e.of).catch(() => null);
            if (side && JSON.stringify(side) !== JSON.stringify(e.side)) e.nextSide = side;
          }
          if (e.nextSide) { Object.assign(e, sideOf(e.nextSide)); e.nextSide = null; if (e.s.head != null || e.s.offset) restartSession(e); }
          await readTo(e, { now, restart: restartSession, onChunk: () => { e.failed = false; wake(e); } });
          // From nothing: this file was not read to its end before (done: the base it then had).
          // Its time is that of the tries that failed on the way too (spent).
          if (e.done !== e.base && had(e)) {
            e.done = e.base;
            const ms = e.spent + now() - t;
            e.spent = 0;
            fresh.n++;
            if (e.back) fresh.again++;
            e.back = false;
            fresh.ms += ms;
            fresh.max_ms = Math.max(fresh.max_ms, ms);
            // An OpenCode session is rows of a database, and its size a count of them.
            if (e.harness !== "opencode") fresh.bytes += e.s.size ?? e.s.offset;
          }
          // Read to its end: the tail has nothing the session lacks (tailOf).
          e.failed = false;
          if (e.s.loaded) e.tail = null;
        } while ((e.again || (e.lapsed && e.s.clock)) && !closed);
      } catch (err) {
        // Kept until a read gets somewhere again, for a request the tail would answer (newest).
        e.failed = true;
        e.why = err;
        // Nothing written to a fork's file tells that its caller's can be read again.
        if (e.ownFrom && e.follows.size && !e.retry && !closed) e.retry = later(FORK_RETRY_MS, () => { e.retry = null; if (e.follows.size) pull(e); });
        if (e.done !== e.base) { fresh.failed++; e.spent += now() - t; }
        throw err;
      } finally {
        e.reading = null;
        e.used = now();
        wake(e);
        index.poke(e, false);
        // Its size is known only now.
        sweep(e);
      }
    })();
    e.reading.catch(() => {});
    return e.reading;
  }
  // Waits for a pull, at most ms, and no longer than the request lives (signal); rejects when
  // the pull failed within that time. The pull itself goes on: it is the session's, not the
  // request's. True when it was done in time.
  const pulled = (e, ms, signal = null) => within(pull(e), ms, signal);
  // Waits for a promise, at most ms and no longer than the request lives; rejects when it
  // failed within that time.
  async function within(p, ms, signal = null) {
    let t = null;
    let off = null;
    const timeout = new Promise((r) => { t = later(ms, r); });
    const ended = new Promise((r) => { off = () => r(); signal?.addEventListener("abort", off, { once: true }); });
    try { return await Promise.race([p.then(() => true), timeout, ended]) === true; } finally { cancel(t); signal?.removeEventListener("abort", off); }
  }
  // How long a request waits for a read: its wait_ms, and no longer than its deadline.
  const waitOf = (req) => Math.min(req.wait_ms ?? WAIT_DEFAULT, req.deadline_ms ?? DEADLINE_MAX);
  // partial: the request had a deadline and the read was not done when it was answered.
  const partial = (req, e) => (req.deadline_ms != null && !e.s.loaded ? { partial: true } : {});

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

  // The session's sender rules from an open's senders list (the settings file's form), compiled by
  // the mod's own parseSenders. New rules mark the turns read so far again (turns.js
  // remarkSenders: a turn whose sender changes takes the session's next version, so every
  // client's cursor sees it), markMs at a time with other requests let in between, and the
  // turns read from then on as they are made. A later list for the same session ends an earlier
  // one's marking. The session is not let go of while it is marked (sweep). Returns the file's
  // rules; marking is the promise of the marking still going, or null.
  function setSenders(e, list) {
    const sig = JSON.stringify(list);
    let cur = senders.get(e.key);
    if (cur?.sig === sig) return cur;
    const p = parseSenders(list);
    const mine = { sig, rules: p.rules, notes: p.notes, marking: null };
    cur = mine;
    senders.set(e.key, mine);
    e.s.senders = mine.rules;
    e.marking++;
    let done = false;
    const mark = async () => {
      try {
        for (let i = 0; i < e.s.turns.length && senders.get(e.key) === mine && !closed;) {
          i = remarkSenders(e.s, mine.rules, i, performance.now() + markMs);
          if (i < e.s.turns.length) await new Promise((r) => setImmediate(r));
        }
      } finally {
        done = true;
        e.marking--;
        e.used = now();
        mine.marking = null;
        wake(e);
        sweep(e);
      }
    };
    // A session that takes one pass is marked before this returns.
    const going = mark();
    going.catch(() => {});
    if (!done) mine.marking = going;
    return cur;
  }

  async function open(req, signal) {
    const e = entryOf(req);
    if (had(e)) memory++;
    const ms = waitOf(req);
    const start = now();
    let marked = null;
    if (req.senders != null) {
      const cur = setSenders(e, req.senders);
      marked = { rules: cur.rules.length, notes: cur.notes };
      // The marking is waited for like the read, within wait_ms between them, counted from
      // before the first pass: the turns marked after the reply take a later version, so the
      // client gets them as changes.
      const left = ms - (now() - start);
      if (cur.marking && left > 0) await within(cur.marking, left, signal);
    }
    await pulled(e, marked ? Math.max(0, ms - (now() - start)) : ms, signal);
    if (signal?.aborted) return null;
    const s = e.s;
    return JSON.stringify(reply(req.id, { session: wireSession(s), count: s.turns.length, ...state(e), ...partial(req, e), offset: s.offset, size: s.size ?? null, cursor: cursorOf(s, GEN), ...(marked ? { senders: marked } : {}) }, req.v));
  }

  // How many typed turns one rule matches, alone, and the newest of them (core/senders.js
  // countSender, the count the mod's settings card makes): from turn `from`, at most max turns
  // and SENDERS_MS a request. next is the turn to go on from, or null at the end.
  async function sendersCheck(req, signal = null) {
    const p = parseSenders([{ ...req.rule, on: true }]).list[0];
    if (!p.rule) return JSON.stringify(failure(req.id, "bad_request", `rule: ${p.why ?? "not a rule"}`, req.v));
    const e = entryOf(req);
    // The turns the server holds, with no read of the file for each count (a card asks once an
    // edit): only a session not read to its end yet is waited for.
    if (!e.s.loaded) await pulled(e, waitOf(req), signal);
    if (signal?.aborted) return null;
    const s = e.s;
    const from = Math.min((req.from ?? 1) - 1, s.turns.length);
    const c = countSender(s.turns, p.rule, from, req.max ?? CHECK_MAX, performance.now() + SENDERS_MS);
    return JSON.stringify(reply(req.id, { hits: c.hits, of: c.of, last: c.last, next: c.next < s.turns.length ? c.next + 1 : null, count: s.turns.length, ...state(e), cursor: cursorOf(s, GEN) }, req.v));
  }

  async function turns(req, signal) {
    const e = entryOf(req);
    // The first page only: the ones after it, and what is new since a cursor, are of the same
    // look at the session.
    if (had(e) && req.next == null && req.before == null && req.since == null) memory++;
    const end = req.from === "end";
    let from = 1;
    let version = null;
    if (req.next != null) {
      const t = parseNext(req.next);
      if (!t || t.gen !== GEN) return JSON.stringify(failure(req.id, "bad_cursor", "a next token from another server", req.v));
      if (t.version < e.base) return again(req);
      from = t.n;
      version = t.version;
      if (end) await counted(e, req, from - 1);
      if (t.version < e.base) return again(req);
    } else if (end && req.before != null) {
      // The page that ends before turn `before`, by its number (a client that holds the turns
      // from there on asks for the ones before them): of the session read to its end, so the
      // number is the session's own. Not read in time: no turns (notYet), and it is asked again.
      await pulled(e, waitOf(req), signal);
      await counted(e, req, req.before - 1);
      if (signal?.aborted) return null;
      if (!e.s.loaded && !e.s.missing) return notYet(e, req);
      return endPage(e, req, Math.min(req.before - 1, e.s.turns.length), null);
    } else if (end) {
      const tail = await newest(e, req, signal);
      if (signal?.aborted) return null;
      if (tail) return tailPage(e, req, tail);
      await counted(e, req, Infinity);
      if (!e.s.loaded && !e.s.missing) return notYet(e, req);
    } else await pulled(e, waitOf(req), signal);
    if (signal?.aborted) return null;
    // A page from the end ends before its token's turn, the oldest of the page that gave it.
    if (end) return endPage(e, req, req.next != null ? from - 1 : e.s.turns.length, version);
    return page(e, req, req.max ?? CAP, from, version);
  }
  const again = (req) => JSON.stringify(failure(req.id, "bad_cursor", "the session was read again from the top while it was paged", req.v));
  // The count that goes with a request's own sender rules (countOn), kept on the session by the
  // list: the pages of one client, and of others with its rules, go on from it. Nothing is marked
  // on the session, so clients with rules of their own do not mark it over each other.
  function countFor(e, list) {
    const sig = JSON.stringify(list);
    const c = e.counts.get(sig) ?? newCount(list);
    e.counts.delete(sig);
    e.counts.set(sig, c);
    while (e.counts.size > COUNT_LISTS) e.counts.delete(e.counts.keys().next().value);
    return c;
  }
  // For a page from the end whose request has rules: counts up to turn n, markMs at a time with
  // other requests let in between, for countMs at most. The page is made after it, of the
  // session as it is then, and takes its number with no pause (hiddenOf). A count that did not get
  // there is gone on with by the next request.
  async function counted(e, req, n) {
    if (req.senders == null) return;
    const c = countFor(e, req.senders);
    const until = performance.now() + countMs;
    while (e.s.loaded && countOn(e.s, c, Math.min(n, e.s.turns.length), performance.now() + markMs) == null) {
      if (performance.now() >= until) return;
      await searchPause();
    }
  }
  // rest's hidden for a page that starts at turn `first`, or nothing: with no rules, or
  // when the reply's cursor (v1) is of an older state than the turns. counted instead while the
  // count is not there yet: how many turns it has seen, so a client knows that it gets further.
  function hiddenOf(e, req, first, v1) {
    if (req.senders == null || e.s.version !== v1) return null;
    const c = countFor(e, req.senders);
    const hidden = countOn(e.s, c, first - 1, performance.now() + markMs);
    return hidden == null ? { counted: c.sums.length - 1 } : { hidden };
  }
  // For turns { from: "end" } with no token, within wait_ms: null once the session is read to
  // its end or the file is gone (the page is made of the session), and null when the wait runs
  // out with nothing to show (notYet). For a large file not yet read, its tail (tailOf) as
  // soon as that is read, while the read from the top goes on. A request that names the tail
  // it has (after, that tail's size) waits for a tail read past it, or for the whole session.
  // A read from the top that fails is this request's error too: while the last one failed and
  // none has got anywhere since, the tail does not answer in its place.
  // signal: the request's own; once it is ended the wait stops (turns answers nothing then).
  async function newest(e, req, signal = null) {
    const until = now() + waitOf(req);
    let off = null;
    const ended = new Promise((r) => { off = () => r(); signal?.addEventListener("abort", off, { once: true }); });
    try { return await newestWait(e, req, until, signal, ended); } finally { signal?.removeEventListener("abort", off); }
  }
  async function newestWait(e, req, until, signal, ended) {
    // Whether this request has asked for a read yet: a session already read to its end, or a
    // file that was missing, is read again first, as a plain turns does, for what it gained.
    let asked = false;
    for (;;) {
      if (signal?.aborted) return null;
      if (e.s.loaded || e.s.missing) {
        if (asked) return null;
        asked = true;
        await pulled(e, Math.max(0, until - now()), signal);
        continue;
      }
      asked = true;
      const top = pull(e);
      const tl = tailOf(e);
      const ready = Boolean(tl?.ready) && !e.failed;
      // A tail that is reading what the file gained answers once that is in.
      if (ready && !tl.reading && (req.after == null || tl.s.offset > req.after)) return tl;
      const left = until - now();
      if (left <= 0) return ready ? tl : null;
      let t = null;
      const timer = new Promise((r) => { t = later(tl?.ready ? Math.min(left, TAIL_POLL) : left, r); });
      try { await Promise.race([top, timer, ended, ...(tl?.reading ? [tl.reading] : [])]); } finally { cancel(t); }
    }
  }
  // The file's last bytes as a session of their own, for a file over tailMin not read to its
  // end: read once from tailSpan before the end, then only what the file has gained since, one
  // read at a time. null for a small or missing file, a harness not read by bytes, or a tail
  // read that failed (the read from the top then answers). Its first turn stands for the turn
  // that began before the tail: it has no prompt, and takes what the tail holds of that turn
  // (its steps, a notification for it), as the row above would in the whole session.
  function tailOf(e) {
    if (e.s.loaded || !TAIL_HARNESSES.has(e.harness) || e.side?.caller) return null;
    let size;
    try { size = statSync(e.file).size; } catch { return null; }
    let tl = e.tail;
    // A file shorter than the tail was read to is another file: its tail is read anew.
    if (tl && size < tl.s.offset) tl = e.tail = null;
    if (!tl) {
      if (!(size > tailMin)) return null;
      const s = freshSession(e.file, e.harness);
      s.offset = size - tailSpan;
      apply(s, { k: "p", o: "human", t: "", ts: null });
      tl = e.tail = { from: s.offset, s, seed: s.version, ready: false, dead: false, reading: null };
    }
    if (tl.dead) return null;
    if (!tl.reading && (!tl.ready || size > tl.s.offset)) {
      const te = { file: e.file, harness: e.harness, env: e.env, runMs: e.runMs, run, s: tl.s, script: true, event: e.side ? agentEvent(e.side) : null };
      // A file replaced while its tail is read has no tail to show, and a tail the session let
      // go of (read to its end, forgotten, the server closed) stops at its next chunk.
      const stop = (why) => { throw new Error(why); };
      tl.reading = readTo(te, { now, restart: () => stop("replaced"), onChunk: () => { if (closed || e.tail !== tl) stop("let go"); } })
        .then(() => { if (tl.s.missing) stop("missing"); tl.ready = true; })
        .catch(() => { tl.dead = true; })
        .finally(() => { tl.reading = null; });
    }
    return tl;
  }
  // A page of a tail's turns, the newest `limit`. How many turns come before the tail is not
  // known yet, so they are numbered back from the newest (-1, then -2), numbers no turn
  // request takes, and count is null. tail: where in the file the tail starts, how far it is
  // read, how many turns it holds, and partial when the only one is the turn that began before
  // the tail (no prompt, its newest part). A client shows them, and asks again with after.
  function tailPage(e, req, tl) {
    const s = e.s;
    const all = tl.s.turns;
    // Turn 1 is the one from before the tail: sent only when it is all there is.
    const partial = all.length === 1 && all[0].v > tl.seed;
    const low = all.length > 1 ? 2 : partial ? 1 : 2;
    const ok = { session: wireSession(s), count: null, next: null, cursor: cursorOf(s, GEN), ...state(e), replaced: false, from: "end",
      tail: { at: tl.from, size: tl.s.offset, turns: all.length - low + 1, partial }, rest: { count: null, size: null, bytes: tl.from, first: s.startedAt ?? null, last: null } };
    // A tail's turn cannot be fetched in pieces, so with a fill a large one still comes whole.
    const max = req.fill != null ? CAP : (req.max ?? CAP);
    const base = Buffer.byteLength(withList(req, ok, "turns", [])) + 1 + END_ROOM;
    const pg = endPageOf(all, all.length, req.limit ?? LIMIT_DEFAULT, max, base, req.summary === true, low, -(all.length + 1), req.fill);
    const line = withList(req, ok, "turns", pg.parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session header alone is over the reply limit", req.v));
    return line;
  }
  // The answer from the end while the session is not read to its end and no tail is ready (a
  // small file, a harness not read by bytes, a wait that ran out): no turns, since the newest
  // read so far are from the middle of the file. count and rest are null, as nothing is known.
  function notYet(e, req) {
    const s = e.s;
    const ok = { session: wireSession(s), count: null, next: null, cursor: cursorOf(s, GEN), ...state(e), replaced: false, from: "end", tail: null, rest: null };
    return withList(req, ok, "turns", []);
  }
  // A page from the end of the session as it is now: the turns up to number `last`, oldest
  // first, a next token for the page before them (null at turn 1), and rest, what the page
  // leaves out (restOf). version: the one the first page had, for a later page.
  function endPage(e, req, last, version) {
    const s = e.s;
    if (s.loaded) e.tail = null;
    const v1 = version ?? s.version;
    const cursor = version == null ? cursorOf(s, GEN) : { head: s.head ?? null, offset: s.offset, seq: `${GEN}.${v1}` };
    const ok = { session: wireSession(s), count: s.turns.length, next: null, cursor, ...state(e), replaced: false, from: "end", tail: null, rest: null };
    const max = req.max ?? CAP;
    const base = Buffer.byteLength(withList(req, ok, "turns", [])) + 1 + 64 + END_ROOM;
    const pg = endPageOf(s.turns, last, req.limit ?? LIMIT_DEFAULT, max, base, req.summary === true, 1, 0, req.fill);
    ok.next = pg.first > 1 ? nextToken(GEN, v1, pg.first) : null;
    ok.rest = { ...restOf(s.turns, pg.first), ...hiddenOf(e, req, pg.first, v1) };
    const line = withList(req, ok, "turns", pg.parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session header alone is over the reply limit", req.v));
    return line;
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
    const ok = { session: wireSession(s), count: s.turns.length, next: null, cursor, ...state(e), ...partial(req, e), replaced: repl };
    const base = Buffer.byteLength(withList(req, ok, "turns", [])) + 1 + 64;
    const pg = pageOf(s, from, since, max, base, req.summary === true);
    ok.next = pg.next ? nextToken(GEN, v1, pg.next) : null;
    const line = withList(req, ok, "turns", pg.parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session header alone is over the reply limit", req.v));
    return line;
  }

  // The turn numbered n, or the one whose stable id (core/ids.js) is turn_id, whatever n says: a
  // number can be of another turn by now. The first piece by id has the cursor its text is as of,
  // so a client that has read further since knows to ask again. Of a session read to its end, an
  // id among the turns held is answered from them; one that is not, only after what the file
  // gained is read, and with loaded false when that read was not done in time, so "no such turn"
  // is never said too early.
  async function turn(req, signal) {
    const e = entryOf(req);
    const byId = () => turnIds(e.s.turns, [req.turn_id]).get(req.turn_id)?.n ?? null;
    let n = req.n;
    // Whether this request's own read was done in time. Not e.reading: on a session that is
    // watched and grows, the next read is out as soon as this one ends.
    let read = true;
    if (req.turn_id != null) {
      n = e.s.loaded ? byId() : null;
      if (n == null) {
        read = false;
        await within(pull(e).then(() => { read = true; }), WAIT_DEFAULT, signal);
        n = byId();
      }
    } else if (!e.s.loaded && !e.reading) await pulled(e, WAIT_DEFAULT, signal);
    if (signal?.aborted) return null;
    const s = e.s;
    const more = req.turn_id != null && !(req.at > 0) ? { cursor: cursorOf(s, GEN), ...state(e), ...(n == null && !read ? { loaded: false } : {}) } : {};
    if (n == null) return JSON.stringify(reply(req.id, { n: null, json: "", at: 0, of: 0, tv: null, ...more }, req.v));
    if (n > s.turns.length) return JSON.stringify(failure(req.id, "bad_request", `turn ${n} is past the last, ${s.turns.length}`, req.v));
    // A later piece (at past 0, with the tv the first piece gave) is cut from the text that piece
    // was, kept in e.snaps, even when the turn changed since; the first piece, or one whose text
    // is no longer kept, from the turn as it is now, with its version as tv.
    const t = turnBy(s.turns, n);
    // Kept under the id where that is how it is asked for: its number can be another turn's by the
    // next piece, and two turns can have one version (sender rules mark many at once).
    const key = (v) => `${req.turn_id ?? n}.${v}`;
    const old = (req.at ?? 0) > 0 && req.tv != null ? e.snaps.get(key(req.tv)) : undefined;
    const tv = old === undefined ? t.v : req.tv;
    const all = old ?? JSON.stringify(toWire(t));
    if (old === undefined) {
      e.snaps.delete(key(tv));
      e.snaps.set(key(tv), all);
      while (e.snaps.size > SNAPS) e.snaps.delete(e.snaps.keys().next().value);
      sweep(e);
    }
    const at = Math.min(req.at ?? 0, all.length);
    const max = req.max ?? CAP;
    const room = max - 1 - Buffer.byteLength(JSON.stringify(reply(req.id, { n, json: "", at, of: all.length, tv, ...more }, req.v)));
    // As many chars as fit once escaped; never half a surrogate pair.
    let len = Math.min(all.length - at, room);
    let line = "";
    for (;;) {
      if (len > 0 && at + len < all.length) {
        const c = all.charCodeAt(at + len - 1);
        if (c >= 0xd800 && c <= 0xdbff) len--;
      }
      line = JSON.stringify(reply(req.id, { n, json: all.slice(at, at + len), at, of: all.length, tv, ...more }, req.v));
      const size = Buffer.byteLength(line) + 1;
      if (size <= max || len <= 1) break;
      len = Math.max(1, Math.floor(len * (max - 1024) / size));
    }
    return line;
  }

  // calls.sh as the mod runs it ([--tail] [--detail] file harness ids...). A stdout that does not
  // fit keeps whole lines, and every id with a line left out goes to rest, all its lines dropped.
  async function calls(req, detail, signal) {
    const ids = detail ? [callOf(req)] : req.ids;
    const args = [script("calls.sh"), ...(req.tail ? ["--tail"] : []), ...(detail ? ["--detail"] : []), req.file, req.harness, ...ids];
    const r = await run(args, env, runMs, signal);
    if (signal?.aborted) return null;
    const ok = { code: r.code, stdout: r.stdout, stderr: r.stderr.slice(0, ERR_CHARS), rest: [] };
    let line = JSON.stringify(reply(req.id, ok, req.v));
    if (Buffer.byteLength(line) + 1 <= CAP) return line;
    const lines = r.stdout.split("\n").filter(Boolean);
    const lineId = (l) => { try { return String(JSON.parse(l).id); } catch { return null; } };
    let used = Buffer.byteLength(JSON.stringify(reply(req.id, { ...ok, stdout: "", rest: ids }, req.v))) + 1;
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
    line = JSON.stringify(reply(req.id, ok, req.v));
    return line;
  }

  // detail, revision 2 (rev: 2): the call in fields, and its output in pages cut by bytes. The
  // output is read whole by calls.sh once (THREADS_WHOLE=2) and kept as bytes for the pages
  // after the first: a next token names that result and a place in it, so every page of one
  // pull is of one version of the output. A request with no token reads the transcript again,
  // unless the result it would read is kept, finished, and the file is as it was then.
  const details = new Map();
  let detailTok = 0;
  const stampOf = (file) => { try { const st = statSync(file); return `${st.ino}.${st.size}.${st.mtimeMs}.${st.ctimeMs}`; } catch { return null; } };
  const timeOf = (ts) => {
    const n = typeof ts === "number" ? ts : typeof ts === "string" ? Date.parse(ts) : Number.NaN;
    return Number.isFinite(n) ? n : null;
  };
  // The name of the call in a session this server holds, or null: the transcript's readers
  // give calls.sh no name, and the session's steps have it beside each id.
  function callName(req, id) {
    const e = sessions.get(keyOf(req));
    if (!e) return null;
    e.used = now();
    const turns = e.s.turns;
    for (let i = turns.length - 1; i >= 0; i--) {
      for (const st of turns[i]?.steps ?? []) {
        const j = st?.ids ? st.ids.indexOf(id) : -1;
        if (j >= 0) return typeof st.calls?.[j] === "string" ? st.calls[j] : null;
      }
    }
    return null;
  }
  // The fields of one call from calls.sh --detail's lines; of two lines of one kind the last
  // counts, as the pane reads them.
  function detailOf(id, stdout) {
    let call = null;
    let whole = null;
    let out = null;
    for (const l of stdout.split("\n")) {
      if (!l) continue;
      let x = null;
      try { x = JSON.parse(l); } catch { continue; }
      if (!x || x.id !== id) continue;
      if (x.k === "in") call = x;
      else if (x.k === "whole") whole = x;
      else if (x.k === "out") out = x;
    }
    const text = whole ? String(whole.in ?? "") : call ? String(call.in ?? "") : null;
    const started = timeOf(call?.ts);
    const ended = timeOf(out?.ts);
    const fields = {
      call: id,
      name: null,
      state: out ? (out.err === true ? "failed" : out.err === false ? "ok" : "unknown") : call ? "pending" : "none",
      input: text,
      input_chars: whole && Number.isInteger(whole.len) ? whole.len : null,
      input_cut: whole && Number.isInteger(whole.len) ? whole.len > [...text].length : null,
      started_ms: started,
      ended_ms: ended,
      duration_ms: Number.isFinite(out?.ms) ? out.ms : started != null && ended != null ? Math.max(0, ended - started) : null,
      lines: out ? Number(out.lines) || 0 : 0,
      missing: false,
    };
    return { fields, out: Buffer.from(out ? String(out.out ?? "") : "", "utf8") };
  }
  // A result still kept is let go keepMs after its last request, with no request to prompt it.
  let detailTimer = null;
  function watchDetails() {
    if (detailTimer || !details.size || closed) return;
    // At the time the one asked for longest ago is due.
    let first = Number.POSITIVE_INFINITY;
    for (const d of details.values()) first = Math.min(first, d.used);
    detailTimer = later(Math.max(1, first + keepMs - now()), () => { detailTimer = null; sweepDetails(); watchDetails(); });
    detailTimer.unref?.();
  }
  // Two reads of one call that gave the same thing (the name aside, which the session gives).
  const sameDetail = (a, b) => a.out.equals(b.out) && JSON.stringify({ ...a.fields, name: null }) === JSON.stringify({ ...b.fields, name: null });
  function keepDetail(d) {
    details.set(d.tok, d);
    watchDetails();
    let bytes = 0;
    for (const x of details.values()) bytes += x.out.length;
    for (const [tok, x] of details) {
      if (details.size <= DETAILS && bytes <= DETAIL_BYTES) break;
      if (x === d) continue;
      details.delete(tok);
      bytes -= x.out.length;
    }
  }
  // Lets go of the results no request asked for in keepMs.
  function sweepDetails() {
    const t = now();
    for (const [tok, d] of details) if (t - d.used >= keepMs) details.delete(tok);
  }
  async function detailFields(req, signal) {
    sweepDetails();
    const key = `${req.harness}\n${req.file}\n${req.call}\n${req.tail ? 1 : 0}`;
    let d = null;
    let at = 0;
    if (req.next != null) {
      const t = parseNext(req.next);
      d = t && t.gen === GEN ? details.get(t.version) : null;
      if (!d || d.key !== key || t.n > d.out.length || (d.out[t.n] & 0xc0) === 0x80) return JSON.stringify(failure(req.id, "bad_cursor", "a next token of another server run, or of a result no longer kept", req.v));
      at = t.n;
    } else {
      const stamp = stampOf(req.file);
      const done = (x) => x.fields.state !== "pending" && x.fields.state !== "none";
      for (const x of details.values()) if (x.key === key && stamp != null && x.stamp === stamp && done(x)) d = x;
      if (!d) {
        const args = [script("calls.sh"), ...(req.tail ? ["--tail"] : []), "--detail", req.file, req.harness, req.call];
        const r = await run(args, { ...env, THREADS_WHOLE: "2" }, runMs, signal);
        if (signal?.aborted) return null;
        // Exit 3: no transcript there, which is not an error (missing).
        // Exit 2: the readers do not take such an id, so no transcript has that call.
        // Exit 4: calls.sh has no reader for this agent's calls, so no later request does better.
        if (r.code === 4) return JSON.stringify(failure(req.id, "bad_request", `calls are not read for ${req.harness}`, req.v));
        if (r.code === 2) return JSON.stringify(failure(req.id, "bad_request", "call is not an id a call can have", req.v));
        if (r.code !== 0 && r.code !== 3) throw new ReadFailed(r.code, r.stderr);
        const got = { key, ...detailOf(req.call, r.code === 0 ? r.stdout : "") };
        got.fields.missing = r.code === 3;
        // The same result as one kept (the file grew, the call did not change): that one goes
        // on, so its tokens stand and the output is held once. A call with no result has no
        // later page and is read again each time, so nothing of it is kept.
        for (const x of details.values()) if (x.key === key && sameDetail(x, got)) d = x;
        if (d) d.stamp = stamp;
        else {
          d = { tok: ++detailTok, stamp, used: now(), ...got };
          if (done(d)) keepDetail(d);
        }
      }
      d.fields.name ??= callName(req, req.call);
    }
    d.used = now();
    // The one asked for last is the last to be let go.
    if (details.delete(d.tok)) details.set(d.tok, d);
    return detailPage(req, d, at);
  }
  // One page's reply line: the output's bytes from `at` on (or, from the end, the bytes that
  // end it), as many as fit under the limit once written as JSON, cut between two characters.
  function detailPage(req, d, at) {
    const max = req.max ?? CAP;
    const total = d.out.length;
    const fromEnd = req.from === "end" && req.next == null;
    let fields = d.fields;
    const lineOf = (output, start, next) => JSON.stringify(reply(req.id, { ...fields, output, at: start, of: total, next }, req.v));
    const token = (n) => nextToken(GEN, d.tok, n);
    const roomOf = () => max - 1 - Buffer.byteLength(lineOf("", total, token(total)));
    // An input that leaves the output no room gives way, by halves, never inside a character.
    let room = roomOf();
    while (room < DETAIL_ROOM && fields.input) {
      const chars = [...fields.input];
      fields = { ...fields, input: chars.slice(0, Math.floor(chars.length / 2)).join(""), input_cut: true };
      room = roomOf();
    }
    if (room < 4) return JSON.stringify(failure(req.id, "internal", "the call's fields alone are over the reply limit", req.v));
    const edge = (i) => { while (i > 0 && i < total && (d.out[i] & 0xc0) === 0x80) i--; return i; };
    let len = Math.min(fromEnd ? total : total - at, room);
    for (;;) {
      let start = at;
      let end = edge(at + len);
      if (fromEnd) {
        end = total;
        start = total - len;
        while (start < total && (d.out[start] & 0xc0) === 0x80) start++;
      }
      const line = lineOf(d.out.toString("utf8", start, end), start, end < total ? token(end) : null);
      const size = Buffer.byteLength(line) + 1;
      // A page with output left to give and none of it in it would never end the pull.
      const none = len > 0 && end === start;
      if (size <= max && !none) return line;
      // Not one character fits (a control character is written as six bytes): nothing can be
      // sent under this limit.
      if (len <= 1 || none) return JSON.stringify(failure(req.id, "internal", "the call's fields leave no room for a page under the reply limit", req.v));
      len = Math.max(1, Math.min(len - 1, Math.floor(len * (max - 1024) / size)));
    }
  }

  // One page of one pasted image of a prompt (server/image.js). It asks nothing of the session
  // held here: the prompt's line is found in the transcript by its id.
  async function image(req) {
    let ok;
    // The store's timer is one of this server's own (ended by close), and does not hold the
    // process open.
    images ??= imageStore({ now, live, later: (ms, fn) => { const t = later(ms, fn); t.unref?.(); return t; } });
    try { ok = await imagePage(req, images, env); }
    catch (err) { if (err instanceof RangeError) return JSON.stringify(failure(req.id, "bad_request", err.message, req.v)); throw err; }
    if (!ok) return JSON.stringify(failure(req.id, "read_failed", "the prompt's line or its images were not found", req.v, { retry: "no" }));
    return JSON.stringify(reply(req.id, ok, req.v));
  }

  // What a script of core/ prints (args: its name, then its arguments), for the two reads below,
  // which ask nothing of the session the server holds.
  const printed = async ([name, ...args], signal, as = env) => {
    const r = await run([script(name), ...args], as, runMs, signal);
    if (r.code !== 0) throw new ReadFailed(r.code, r.stderr);
    return r.stdout;
  };
  // One turn's thinking, by the Inspector's cell (core/thinking.js): the session is read again
  // from its start with reasoning, to the turn, and nothing of it is kept.
  async function thinking(req, signal) {
    const as = sideOf(req.side ?? null);
    const got = await readThinking({
      top: as.ownFrom ? await as.ownFrom() : 0, events: req.side ? () => agentEvent(req.side) : null,
      ...thinkChunks(req.harness), read: (offset, chunk) => printed(thinkArgs(req, offset, chunk), signal, as.env), ts: req.ts ?? null, n: req.n ?? null,
      // From the turn's own line where its time names one (extract.sh seek), not the file's top.
      seek: async (iso) => { const [name, ...args] = seekArgs(req, iso); return (await run([script(name), ...args], env, runMs, signal)).stdout; },
      prompt: req.prompt_head ?? null, head: req.prompt_head != null ? PROMPT_HEAD : null, alive: () => !signal.aborted,
    });
    if (!got) return null;
    const wire = thinkingWire(got);
    // More steps with thinking than one reply can name: the client reads the transcript itself.
    if (!wire) return JSON.stringify(failure(req.id, "internal", "the turn's steps with thinking alone are over the reply limit", req.v, { retry: "no" }));
    return JSON.stringify(reply(req.id, wire, req.v));
  }
  // The pins this machine keeps for a session (pins.js). appHome: Herdr's folder, which only a
  // server for a person is given (daemon.js, serve.js); without it there are none.
  function pins(req) {
    let got = null;
    // The code alone: a fault's own message has the file's whole path.
    try { got = pinsOf(pinsRead(appHome), pinsKey(req)); } catch (err) { got = { error: `pins.json cannot be read (${err.code ?? "no code"})` }; }
    if (got.error) return JSON.stringify(failure(req.id, "read_failed", got.error, req.v));
    const line = JSON.stringify(reply(req.id, { pins: got.pins, version: got.version }, req.v));
    return Buffer.byteLength(line) + 1 <= CAP ? line : JSON.stringify(failure(req.id, "read_failed", "the session's pins are over the reply limit", req.v));
  }
  // One at a time, by the lock on the file (pins.js), so of two saves at one version the second
  // finds the first's.
  async function pinsSave(req, signal) {
    let got = null;
    try { got = await savePins(appHome, pinsKey(req), req.version, req.pins, now(), { signal }); } catch (err) { got = { error: `pins.json cannot be saved (${err.code ?? "no code"})` }; }
    if (got.none) return JSON.stringify(failure(req.id, "bad_request", "this machine has no Herdr folder to keep pins in", req.v));
    if (got.error) return JSON.stringify(failure(req.id, "read_failed", got.error, req.v));
    if (got.stale) return JSON.stringify(failure(req.id, "conflict", `the pins changed: they are at version ${got.stale}`, req.v, { version: got.stale }));
    return JSON.stringify(reply(req.id, { pins: got.pins, version: got.version }, req.v));
  }

  // Which session an agent process is in (core/locate.js), by the lookup a pane runs for its own
  // terminal. Its scripts end with the request, and none starts after it.
  async function locate(req, signal) {
    const home = env.HOME || homedir();
    const homeEnv = { ...env, HOME: home };
    const folders = req.folders ?? [];
    const found = foundWire(await findSession({
      home, claude: claudePaths(home), key: (p) => p, tilde: (p) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p),
      read: (path) => new Promise((r, no) => {
        readFile(path, "utf8", (err, text) => { if (err && err.code !== "ENOENT" && err.code !== "ENOTDIR") no(new ReadFailed(err.code, err.message)); else r(err ? null : text); });
      }),
      script: async (name, args) => {
        const path = join(CORE, "..", name);
        const r = await run([path, ...args], homeEnv, runMs, signal);
        // One that was ended, or ran too long (124), found nothing out, which is not the same as
        // nothing there. But a name that can't be read is no name: the session is there without it.
        if (signal.aborted) throw new ReadFailed(r.code, r.stderr);
        if (!args[0].endsWith("-label") && !answered(path, args, r)) throw new ReadFailed(r.code, r.stderr);
        return r.code === 0 ? r.stdout.trim() : null;
      },
    }, { harness: req.harness ?? null, pid: req.pid ?? null, cwd: folders[0] ?? null, cwds: folders, argv: req.argv ?? [], title: req.title ?? null, current: req.current ?? null, shown: req.shown ?? null, left: req.left ?? null, strict: true }));
    // OpenCode's choices are named from its database. labels false: the client draws no names.
    if (req.harness !== "opencode" && req.labels !== false) for (const c of found.choices) if (c.label == null && !signal.aborted) c.label = await nameOf(c.file, req.harness ?? "claude", signal).catch(() => null);
    return JSON.stringify(reply(req.id, found, req.v));
  }
  // A session's title, or the start of its first prompt, from the start of its file, or null.
  async function nameOf(file, harness, signal) {
    const out = await extractChunk({ file, offset: 0, max: HERE_MAX, harness, env, ms: runMs })
      ?? await printed(["extract.sh", file, "0", String(HERE_MAX), ...(harness === "claude" ? [] : [harness])], signal);
    const s = newSession(file, file);
    for (const e of parseChunk(out).events) apply(s, e);
    return labelOf((s.title || s.turns.find((t) => t.prompt?.trim())?.prompt || "").replace(/\s+/g, " ").trim());
  }
  // The session's subagents, teammates and workflow runs (agents.js, and agents-codex.js and
  // agents-opencode.js for theirs), of its files or OpenCode's database alone: it asks
  // nothing of the session the server holds. A list over the reply limit is cut to its newest.
  const agentLists = createAgents();
  const codexLists = createCodexAgents();
  async function agents(req, signal) {
    const got = req.harness === "opencode" ? opencodeAgents(await printed(["opencode.sh", "agents", req.db, req.oid, String(req.limit ?? AGENTS_DEFAULT), String(cutOf(req.age))], signal))
      : await (req.harness === "codex" ? codexLists : agentLists).list(req.file, { run: req.run ?? null, limit: req.limit ?? AGENTS_DEFAULT, age: req.age ?? null });
    for (;;) {
      const line = JSON.stringify(reply(req.id, got, req.v));
      if (Buffer.byteLength(line) + 1 <= CAP) return line;
      const k = got.agents.length >= got.runs.length ? "agents" : "runs";
      got[k] = got[k].slice(0, Math.floor(got[k].length / 2));
    }
  }

  // What a subagent did (core/steps.js): its own transcript, read on from where the last request
  // for it ended, as its newest steps and the whole run's counts.
  async function steps(req, signal) {
    const file = subFile(req.file, req.harness, req.agent);
    let c = stepReads.get(file);
    if (!c) {
      c = { reader: newSteps(file), q: Promise.resolve(), at: 0 };
      stepReads.set(file, c);
      while (stepReads.size > STEP_READS) {
        let old = null;
        for (const [k, v] of stepReads) if (v !== c && (!old || v.at < stepReads.get(old).at)) old = k;
        stepReads.delete(old);
      }
    }
    c.at = now();
    // One read of a file at a time: a second request waits for the first and reads on from it.
    // A forked subagent's own records start after the ones it copied from its caller, the
    // session's file (extract.sh forkstart).
    const start = async () => (await run([script("extract.sh"), file, "0", "0", req.harness, "forkstart", req.file], env, runMs, signal)).stdout;
    const job = c.q.then(() => readSteps(c.reader, (offset, chunk) => printed(["extract.sh", file, String(offset), String(chunk), req.harness, "sidechain"], signal), () => !signal.aborted, start));
    c.q = job.catch(() => {});
    let ok;
    try { ok = await job; } catch (err) { if (stepReads.get(file) === c) stepReads.delete(file); throw err; }
    if (!ok) return null;
    return JSON.stringify(reply(req.id, stepsWire(c.reader), req.v));
  }

  // Follow: the session's watchers, kept while follows come.
  function wake(e) { for (const f of e.follows) f.check(); }
  function watchOn(e) {
    lapse(e);
    cancel(e.keep);
    e.keep = null;
    if (e.watch) return;
    let due = false;
    let last = Number.NEGATIVE_INFINITY;
    const changed = async () => {
      if (due || !e.follows.size) return;
      due = true;
      // A read under way ends first, so what it brought is sent before the next one starts.
      if (e.reading) await e.reading.catch(() => {});
      const left = last + READ_GAP_MS - performance.now();
      if (left > 0) await sleep(left);
      due = false;
      last = performance.now();
      if (e.follows.size && !closed) pull(e).catch(() => {});
    };
    const stops = [watchSession({ file: e.file, harness: e.harness, db: e.db }, changed)];
    if (e.side) stops.push(watchSession({ file: e.file.replace(/\.jsonl$/, ".meta.json"), harness: e.harness }, changed));
    if (e.harness !== "opencode" && !e.side) {
      stops.push(watchFolder(dirname(e.file), (paths) => {
        for (const p of paths) if (p !== e.file && !e.fresh.includes(p)) e.fresh.push(p);
        // Each subscription's own too: a follow that is told empties e.fresh.
        for (const f of e.follows) if (f.fresh) for (const p of paths) if (p !== e.file && !f.fresh.includes(p)) f.fresh.push(p);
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

  // signal: the request's own. Once it is cancelled the follow is let go with no reply of its
  // own (handle answers cancelled).
  async function follow(req, signal) {
    const e = entryOf(req);
    watchOn(e);
    const start = now();
    const wasMissing = Boolean(e.s.missing);
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const f = {};
      const drop = () => finish(null);
      const finish = (woke) => {
        if (done) return;
        done = true;
        cancel(timer);
        signal?.removeEventListener("abort", drop);
        e.follows.delete(f);
        e.used = now();
        sweep(e);
        const fresh = woke === "new" ? e.fresh.splice(0) : [];
        const s = e.s;
        const replaced = stale(e, req.cursor);
        // The turns the client would ask for next, in the same reply (page: its limit in bytes):
        // what turns answers to since: cursor. Not to a stale cursor, which has every turn sent.
        const body = woke === "change" && !replaced && req.page != null ? { page: JSON.parse(page(e, { ...req, since: req.cursor }, req.page, 1, null)).ok ?? null } : {};
        resolve(woke == null ? null : JSON.stringify(reply(req.id, { woke, cursor: cursorOf(s, GEN), count: s.turns.length, fresh, replaced, ...body }, req.v)));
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
      if (signal?.aborted) return drop();
      signal?.addEventListener("abort", drop, { once: true });
      // The wait, and no longer than the request's deadline.
      timer = later(Math.max(0, Math.min(req.wait_ms, req.deadline_ms ?? DEADLINE_MAX) - (now() - start)), () => finish("timeout"));
      // What is already on disk first: a cursor behind it returns at once.
      pull(e).then(f.check, () => f.check());
    });
  }

  // search: the newest seq of each stream (session and stream name). A scan looks at searchSlice
  // turns, then lets every other request run, and stops once its stream has a newer seq.
  const streams = new Map();
  // The scans under way, by stream.
  const scans = new Map();
  // The pause between two slices, a page's count's too (counted): one turn of the loop (a test
  // passes its own, to act in it).
  const searchPause = searchBreath ?? (() => new Promise((r) => setImmediate(r)));
  // signal: the request's own; once it is ended (cancel, a closed connection) the scan stops at
  // its next pause and handle answers for it. A deadline ends the scan itself, after the slice it
  // is in: it answers the matches so far (partial) and the next to go on from.
  async function search(req, signal = null) {
    const end = req.deadline_ms == null ? Infinity : now() + req.deadline_ms;
    const key = `${keyOf(req)}\u0000${req.stream}`;
    const gone = () => JSON.stringify(failure(req.id, "cancelled", "a newer search took this one's place", req.v));
    // The stream's newest seq: the one remembered, or that of a scan still under way when the
    // stream itself was let go of below, so a late older request does not end that scan.
    let newest = streams.get(key) ?? -1;
    for (const o of scans.get(key) ?? []) if (o.seq > newest) newest = o.seq;
    if (newest > req.seq) return gone();
    streams.delete(key);
    streams.set(key, req.seq);
    while (streams.size > STREAMS) streams.delete(streams.keys().next().value);
    // A scan under way is ended by the newer search itself (over), so one whose stream has
    // since been let go of above still ends.
    const mine = { seq: req.seq, over: false };
    const others = scans.get(key) ?? new Set();
    for (const o of others) if (o.seq < req.seq) o.over = true;
    scans.set(key, others.add(mine));
    const live = () => !closed && !mine.over && (streams.get(key) ?? req.seq) === req.seq;
    try {
      return await scan(req, live, gone, signal, end);
    } finally {
      others.delete(mine);
      if (!others.size && scans.get(key) === others) scans.delete(key);
    }
  }
  async function scan(req, live, gone, signal, end) {
    const e = entryOf(req);
    // The first page reads what is new on disk first, as turns does; a later page goes on from it.
    const read = (!e.s.loaded || !req.after) && await pulled(e, waitOf(req), signal);
    if (signal?.aborted) return null;
    if (!live()) return gone();
    const limit = req.limit ?? SEARCH_PAGE;
    const matches = [];
    // The request's own sender rules, not the session's: the search only answers by them, so
    // two clients with rules of their own do not mark the session over each other.
    // A rule may take many steps on a prompt, so with any a slice also ends by time (markMs), as
    // marking a session does.
    const rules = req.senders != null ? parseSenders(req.senders).rules : null;
    let until = performance.now() + markMs;
    const late = () => Boolean(rules?.length) && performance.now() >= until;
    const breathe = async () => { await searchPause(); until = performance.now() + markMs; };
    const found = (t, n, place) => matches.push({ n, in: place, ...(rules && hiddenBy(rules, t, s.turns) ? { hidden: true } : {}) });
    let s = e.s;
    const version = s.version;
    // The state the scan starts from: a later search with it as since looks at what changed.
    const cursor = cursorOf(s, GEN);
    // A first page with a since this server can go on from leaves out the turns that did not
    // change after it; a later page goes on from after.
    const from = req.after ? req.after : req.since != null && !stale(e, req.since) ? searchHead(s.turns, parseSeq(req.since.seq).version) : 0;
    let n = from;
    // Past the deadline. Looked at after a slice and never before the first, so every page goes on.
    let past = false;
    // A session with an index: the index names the turns that can hold q among the oldest it
    // answers for, each is checked as the scan checks it, and the scan below takes the rest
    // (the newest turns, all of them when the index stops answering, and the rest of the page
    // when the index names one turn in INDEX_DENSE or more: the index's cost is by the turns
    // it names, the scan's by the turns it passes, and there the scan is the faster). The
    // first ask is a small one, to find that out cheaply.
    index.poke(e);
    let batch = Math.min(searchSlice, INDEX_FIRST);
    while (indexable(req.q) && matches.length < limit) {
      const cover = index.cover(e);
      if (n >= cover) break;
      const got = index.candidates(e, req.q, n, cover, batch);
      if (!got) break;
      const n0 = n;
      // The turn a slice ended at by time: the index is asked again from there.
      let cut = false;
      for (const c of got.list) {
        const t = turnBy(s.turns, c);
        const place = t ? matchPlace(s.turns, t, req.q) : null;
        n = c;
        if (place) found(t, n, place);
        if (matches.length >= limit) break;
        if (late()) { cut = true; break; }
      }
      if (matches.length >= limit) break;
      const dense = got.list.length * INDEX_DENSE >= got.end - n0;
      batch = searchSlice;
      if (!cut) n = got.end;
      await breathe();
      if (signal?.aborted) return null;
      if (!live()) return gone();
      e.used = now();
      s = e.s;
      past = now() >= end;
      if (dense || past) break;
    }
    for (let looked = 0; !past && n < s.turns.length && matches.length < limit; ) {
      const t = s.turns[n++];
      const place = t ? matchPlace(s.turns, t, req.q) : null;
      if (place) found(t, n, place);
      if (++looked % searchSlice === 0 || late()) {
        await breathe();
        if (signal?.aborted) return null;
        if (!live()) return gone();
        e.used = now();
        s = e.s;
        past = now() >= end;
      }
    }
    // What a deadline kept out: turns not looked at, or lines of the file whose read still goes on
    // or failed since (a session held from before is loaded meanwhile, so that would not say it).
    const short = past && n < s.turns.length && matches.length < limit;
    const behind = !s.loaded || (!read && (e.reading != null || e.failed));
    // changed: the session moved on while this page was scanned, so its matches can be from
    // two states of it; a search with since set to this page's cursor looks at the difference.
    return JSON.stringify(reply(req.id, { sv: SEARCH_V, q: req.q, matches, count: matches.length, from, scanned: n, turns: s.turns.length, next: n < s.turns.length ? n : null, cursor, changed: s.version !== version, ...state(e), ...(short || (req.deadline_ms != null && behind) ? { partial: true } : {}) }, req.v));
  }

  // ledger: the Trajectory's rows, totals and filters, made by core/ledger.js as the pane makes
  // them (one session, in place 0), newest first in pages. The rows of a session's state (its
  // version and whether it is read to its end) are built once and kept on the session until
  // that state changes. Only the newest turn's rows differ with going, so every other turn is
  // built once for both, and two clients that say going differently go on from each other's
  // build. An older turn's rows are kept past that too, until the turn itself changes (made), so
  // a change costs the turns it touched, and a long build goes on while the agent works.
  // A request builds at most ledgerTurns turns, newest first, and lets the other
  // requests run every ledgerSlice: one that does not finish answers partial with no rows and a
  // next, and the build goes on only when the client asks again, so a client that stops asking
  // has cancelled.
  const breath = () => new Promise((r) => setImmediate(r));
  const ledgerKey = (s) => `${s.version}.${s.loaded ? 1 : 0}`;
  // { b, d }: the session's build, and d its rows for this going ({ rows, totals, views }), or
  // null when they are not all made yet.
  async function ledgerBuilt(e, going) {
    const g = going ? 1 : 0;
    let budget = ledgerTurns;
    for (;;) {
      const s = e.s;
      const key = ledgerKey(s);
      let b = e.ledger;
      if (!b || b.key !== key) {
        const all = ledgerItems([s]);
        // The agent is the session's (the pane's rule for a call with no result time). tails:
        // the newest turn's rows with going off and on; done: the whole list for each. kept:
        // the older turns' rows by turn, from the build before while the agent's answer holds.
        const ends = agentWritesEnds(e.harness) || sessionHasEnds(s);
        const kept = b?.ends === ends ? b.kept : new WeakMap();
        b = e.ledger = { key, all, outs: new Array(all.length), at: all.length, ends, tails: [null, null], done: [null, null], kept };
      }
      if (b.done[g]) return { b, d: b.done[g] };
      const last = b.all.length - 1;
      // going is taken only for a turn that can be running: the newest of a session read to its
      // end, with no end of its own (the running rule's open, core/ledger.js turnRunning).
      const make = (i, live) => { budget--; const { x, turn } = b.all[i]; return ledgerTurn(x, turn, 0, live && Boolean(x.loaded) && !turn.done, { ends: b.ends, reading: readingTurn(x, turn) }); };
      // An older turn's rows: the ones kept while its version is the same and, with a subagent
      // in it, no launch or notice came (agentVer), as main.js turnLedger; only new ones count
      // against the budget.
      const made = (i) => {
        const { x, turn } = b.all[i];
        const k = b.kept.get(turn);
        if (k && k.v === turn.v && (!k.sub || k.agentVer === x.agentVer)) return k.out;
        const out = make(i, false);
        b.kept.set(turn, { v: turn.v, out, sub: out.steps.some((r) => r.sub), agentVer: x.agentVer });
        return out;
      };
      let moved = false;
      while (b.at > 0 && budget > 0 && !moved) {
        const i = --b.at;
        if (i === last) b.tails[g] = make(i, going);
        else b.outs[i] = made(i);
        if (b.at > 0 && budget > 0 && (last - i + 1) % ledgerSlice === 0) {
          await breath();
          // A read that went on meanwhile changed the session: its rows are made again.
          moved = closed || e.ledger !== b || ledgerKey(e.s) !== key;
        }
      }
      if (closed) return { b, d: null };
      if (moved) continue;
      // Another request finished these rows meanwhile.
      if (b.done[g]) return { b, d: b.done[g] };
      if (b.at > 0) return { b, d: null };
      if (last >= 0) {
        b.tails[g] ??= make(last, going);
        b.outs[last] = b.tails[g];
      }
      const rows = ledgerJoin(b.all, b.outs);
      const totals = ledgerTotals(rows);
      const wire = wireTotals(totals);
      b.done[g] = { rows, totals: wire, size: Buffer.byteLength(JSON.stringify(wire)), views: new Map() };
      return { b, d: b.done[g] };
    }
  }
  // signal: the request's own; once it is ended the wait stops and handle answers for it.
  async function ledger(req, signal = null) {
    const e = entryOf(req);
    let end = null;
    const t = req.next != null ? parseLedgerToken(req.next) : null;
    const again = () => (t && t.version < e.base ? JSON.stringify(failure(req.id, "bad_cursor", "the session was read again from the top while it was paged", req.v)) : null);
    if (req.next != null) {
      if (!t || t.gen !== GEN) return JSON.stringify(failure(req.id, "bad_cursor", "a next token from another server", req.v));
      if (again()) return again();
      end = t.end;
    } else await pulled(e, waitOf(req), signal);
    if (signal?.aborted) return null;
    const going = req.going === true;
    const filter = { ...ALL_ROWS, ...(req.filter ?? {}) };
    const { b, d } = await ledgerBuilt(e, going);
    // The build lets other requests run: one of them may have read the session again from the top.
    if (again()) return again();
    e.used = now();
    sweep(e);
    const s = e.s;
    const seq = cursorOf(s, GEN).seq;
    const max = req.max ?? CAP;
    const ok = { lv: LEDGER_V, count: 0, totals: null, filter, listed: null, of: null, next: null, seq, partial: false, ...state(e) };
    if (!d) {
      // Not built yet: no rows, how far it is, and a next that asks for the same page again.
      Object.assign(ok, { partial: true, built: b.all.length - b.at, turns: b.all.length, next: ledgerToken(GEN, s.version, end) });
      return withList(req, ok, "rows", []);
    }
    const fk = JSON.stringify(filter);
    let view = d.views.get(fk);
    if (!view) { view = filterRows(d.rows, filter); d.views.set(fk, view); }
    // The totals' three lists of row keys grow with the session: past a quarter of the reply
    // they go as null, so a page always has room for rows (the filter still lists those rows).
    ok.totals = d.size > max / LEDGER_LISTS ? { ...d.totals, fails: null, users: null, partial: null } : d.totals;
    ok.listed = view.n;
    ok.of = view.rows.length;
    // The page: the rows before `end` in the list, the newest first, as many as limit and max
    // allow, sent in the list's order. A row too large for a reply goes as { kind, key, n, big }.
    const limit = req.limit ?? LEDGER_PAGE;
    const base = Buffer.byteLength(withList(req, ok, "rows", [])) + 1 + 64;
    const parts = [];
    let used = base;
    let i = Math.min(end ?? view.rows.length, view.rows.length);
    while (i > 0 && parts.length < limit) {
      const r = view.rows[i - 1];
      let json = JSON.stringify(wireRow(r));
      let size = Buffer.byteLength(json) + 1;
      if (base + size > max) { json = JSON.stringify({ kind: r.kind, key: r.key, n: r.turn?.n ?? r.n ?? null, big: true }); size = Buffer.byteLength(json) + 1; }
      if (used + size > max && parts.length) break;
      parts.push(json);
      used += size;
      i--;
    }
    parts.reverse();
    ok.count = parts.length;
    ok.next = i > 0 ? ledgerToken(GEN, s.version, i) : null;
    const line = withList(req, ok, "rows", parts);
    if (Buffer.byteLength(line) + 1 > max) return JSON.stringify(failure(req.id, "internal", "the session's totals alone are over the reply limit", req.v));
    return line;
  }

  // A request that names one of the session's agents, with that agent's transcript as its file:
  // from there on it is a session like any other. null when the transcript is not there; throws
  // when its meta.json does not say what it is.
  async function sided(req) {
    const side = await agentLists.find(req.file, { agent: req.agent, run: req.run ?? null }).catch((err) => { throw Object.assign(new ReadFailed(0, ""), { message: err.message }); });
    return side && { ...req, file: side.path, side, of: { file: req.file, agent: req.agent, run: req.run ?? null } };
  }

  // A subscription, for a WebSocket connection (server/ws.js): the session's watchers stay on
  // while it lasts (it counts as a follow), and notify() is called whenever it may have
  // something to send. The connection calls take() when it has credit: the next event, made of
  // everything since the last one taken (so what happened while it had none is one event), or
  // null. Events: new (transcripts new in the folder), replaced (the subscriber's cursor is
  // stale), ended (the file is gone), failed (a fork's caller cannot be read), and appended or
  // updated, whose ok is what turns { since } answers, as JSON text. close() ends it. With the request's search the events are that
  // search's (searchpush.js): matches, replaced and ended. about: what the reply says beside sub.
  function subscribe(req, notify) {
    const e = entryOf(req);
    watchOn(e);
    const sub = { id: ++subs, since: req.cursor ?? null, count: null, fresh: [], missing: Boolean(e.s.missing), done: false };
    sub.check = () => { if (!sub.done && !closed && !e.reading) notify(); };
    e.follows.add(sub);
    pull(e).then(sub.check, sub.check);
    const matches = req.search == null ? null : createSearchPush({
      e, q: req.search.q, since: sub.since, gen: GEN, stale: (c) => stale(e, c), index, slice: searchSlice, dense: INDEX_DENSE,
      pause: searchPause, live: () => !sub.done && !closed, notify: sub.check, retry: (fn) => later(SEARCH_RETRY_MS, fn),
    });
    const take = () => {
      if (sub.done || e.reading) return null;
      e.used = now();
      if (matches) return matches();
      const s = e.s;
      // A fork whose start is not known has no turns to tell of yet, and is not empty: why is said
      // once, and its turns come when they can be read.
      if (e.ownFrom && e.failed && !s.loaded) {
        if (sub.failed) return null;
        sub.failed = true;
        return { kind: "failed", since: sub.since, ok: JSON.stringify({ code: "read_failed", message: String(e.why?.message ?? "") }) };
      }
      sub.failed = false;
      if (sub.fresh.length) {
        const fresh = sub.fresh.splice(0);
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
      e.used = now();
      sweep(e);
      watchDone(e);
    };
    return { id: sub.id, about: matches ? { sv: SEARCH_V } : null, take, close };
  }

  // The ops that keep their own time: a deadline shortens their wait and they answer what they
  // have (open and the first page of turns with partial, follow with woke timeout). Any other
  // op past its deadline answers the error timeout. search keeps its own too, and gets the error
  // only when it has not answered SEARCH_LATE_MS after its deadline.
  const SELF_TIMED = ["open", "turns", "follow"];
  const ENDED = { cancelled: "the request was cancelled", timeout: "the request ran past its deadline" };

  // One connection's requests: handle(line) as the server's own, and close(), which ends every
  // request it has in flight. cancel { target } ends those in flight here under that id; each
  // answers the error cancelled. ws: the connection is a WebSocket's, so hello lists its ops.
  function connection({ ws = false } = {}) {
    // The requests in flight, by id: one id can be out more than once.
    const flights = new Map();
    const stopAll = (list, why) => { for (const c of [...(list ?? [])]) c.abort(why); };

    async function handle(input) {
      let req = input;
      if (typeof input === "string") {
        try { req = JSON.parse(input); } catch { return JSON.stringify(failure(null, "bad_json", "the line is not JSON")); }
      }
      const id = idOf(req);
      const v = versionOf(req);
      // A fault in the check is an answer too: a throw here would end the process.
      let bad = null;
      try { bad = check(req); } catch (err) { bad = { code: "bad_request", message: `the request cannot be checked: ${String(err?.message ?? err).slice(0, READ_ERR_CHARS)}` }; }
      if (bad) {
        const { code, message, ...more } = bad;
        return JSON.stringify(failure(id, code, message, v, more));
      }
      if (req.op === "hello") {
        return JSON.stringify(reply(id, { server: "agent-threads", v, hash, gen: GEN, node: process.versions.node, pid: process.pid, cap: CAP, ops: OPS, methods: { search: SEARCH_V, ledger: LEDGER_V }, versions: VERSIONS, capabilities: capabilities(ws), codes: CODES, deadline_max: DEADLINE_MAX, pushes: ws ? PUSH_KINDS : [], ...(req.stats ? { stats: stats() } : {}) }, v));
      }
      if (req.op === "cancel") {
        const list = flights.get(req.target);
        const found = Boolean(list?.size);
        stopAll(list, "cancelled");
        return JSON.stringify(reply(id, { target: req.target, found }, v));
      }
      const ctl = new AbortController();
      const signal = ctl.signal;
      if (!flights.has(id)) flights.set(id, new Set());
      flights.get(id).add(ctl);
      const timer = req.deadline_ms != null && !SELF_TIMED.includes(req.op) ? later(req.deadline_ms + (req.op === "search" ? SEARCH_LATE_MS : 0), () => ctl.abort("timeout")) : null;
      const ended = new Promise((r) => signal.addEventListener("abort", () => r(null), { once: true }));
      // A search index's build waits while this is answered (quiet above): a follow only waits.
      const counts = req.op !== "follow";
      if (counts) active++;
      const work = (async () => {
        if (AGENT_READS.includes(req.op) && req.agent != null) {
          const own = await sided(req);
          if (!own) return JSON.stringify(failure(id, "read_failed", NO_AGENT, v));
          req = own;
        }
        switch (req.op) {
          case "open": return open(req, signal);
          case "turns": return turns(req, signal);
          case "turn": return turn(req, signal);
          case "calls": return calls(req, false, signal);
          case "detail": return req.rev === 2 ? detailFields(req, signal) : calls(req, true, signal);
          case "follow": return follow(req, signal);
          case "search": return search(req, signal);
          case "senders.check": return sendersCheck(req, signal);
          case "ledger": return ledger(req, signal);
          case "image": return image(req);
          case "thinking": return thinking(req, signal);
          case "steps": return steps(req, signal);
          case "export": return exports.answer(req, signal);
          case "pins": return pins(req);
          case "pins.save": return pinsSave(req, signal);
          case "locate": return locate(req, signal);
          case "agents": return agents(req, signal);
        }
        return JSON.stringify(failure(id, "unknown_op", "unknown op", v));
      })();
      // Left behind once the request is ended: what it does after that is not the client's.
      work.catch(() => {});
      try {
        const line = await Promise.race([work, ended]);
        if (line == null || signal.aborted) {
          const why = signal.reason === "timeout" ? "timeout" : "cancelled";
          return JSON.stringify(failure(id, why, ENDED[why], v));
        }
        return line;
      } catch (err) {
        if (err instanceof ReadFailed) return JSON.stringify(failure(id, "read_failed", err.message, v));
        return JSON.stringify(failure(id, "internal", String(err?.message ?? err).slice(0, READ_ERR_CHARS), v));
      } finally {
        cancel(timer);
        if (counts) { active--; rest(); }
        const list = flights.get(id);
        list?.delete(ctl);
        if (list && !list.size) flights.delete(id);
      }
    }

    // The connection is gone: everything it started ends.
    function close() { for (const list of [...flights.values()]) stopAll(list, "cancelled"); }

    return { handle: async (input) => { const out = await handle(input); return muted ? new Promise(() => {}) : out; }, close };
  }
  // Requests with no connection of their own (tests, and one stdio stream) share this one.
  const shared = connection();
  const handle = (input) => shared.handle(input);

  // Ends the scripts it runs, too. Returns null, or with any still running a promise for when
  // they are gone: SIGTERM lets a script remove its temporary files, and one that has not ended
  // CLOSE_MS later gets SIGKILL. A process that exits after this waits for it (daemon.js, serve.js);
  // mute: it answers nothing from here on, as a server that is gone.
  function close({ mute = false } = {}) {
    closed = true;
    muted = mute;
    for (const e of sessions.values()) { for (const f of [...e.follows]) f.check(); if (e.watch) { e.watch(); e.watch = null; } }
    index.close();
    exports.close();
    rest();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const r of line.splice(0)) r();
    for (const send of live) send("SIGTERM");
    return live.size ? gone() : null;
  }
  async function gone() {
    for (const end = Date.now() + CLOSE_MS; live.size && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    for (const send of live) send("SIGKILL");
  }

  // building: whether a search index is being built. waiting: that, or a follow or a subscription holds
  // a session. The daemon stays while an index is built, and while a client that follows a session is
  // there (daemon.js idled).
  const building = () => index.busy();
  const waiting = () => building() || [...sessions.values()].some((e) => e.follows.size > 0);

  // How many sessions it holds now, and how many of them hold a tail.
  const count = () => sessions.size;
  const tails = () => [...sessions.values()].filter((e) => e.tail).length;
  // About the memory they take together.
  const held = () => [...sessions.values()].reduce((sum, e) => sum + heldBytes(e), 0);

  // How many calls' results it keeps for their later pages (detail, revision 2).
  const kept = () => details.size;
  // How many exports it keeps for theirs.
  const exportsKept = () => exports.kept();

  // What a session's search index is doing (tests and the bench), or null for one not held.
  const searchIndexOf = (file) => { const e = [...sessions.values()].find((x) => x.file === file); return e ? index.stateOf(e) : null; };

  return { handle, connection, close, waiting, building, count, held, kept, exportsKept, tails, sided, subscribe, gen: GEN, sleep, searchIndexOf };
}
