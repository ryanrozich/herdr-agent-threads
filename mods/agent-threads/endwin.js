// agent-threads: a session read through a session server opens at its end, and the pane holds a
// window of it: the newest turns, with the ones before them counted and not held (budget.js
// droppedOf, the same count a trim by the memory guard keeps). The turns before come back in
// pages as the reader reaches them (turns { from: "end", before }, revision 3 of turns), and
// the pane lets go of the ones far from the view once every reader is back at the newest turn.
// No Herdr imports and no timers: main.js gives each read what it needs of the pane as io, and
// asks here what to do (olderPlan, letGo). Tested under bun (test/endwin.test.js).
//
// io: ask(fields) sends one turns request for the session and resolves to its ok, or to null
// when the read stopped meanwhile, or throws (an error reply has a code). big(n) fetches a turn
// too large for one reply. mark(t) marks a turn by the sender rules. live() is whether the read
// still stands. sleep(ms) waits. tick() asks for a draw and beats the read's heart. shifted(k)
// moves every pane's keys after k turns went from the front (k below zero: came; a function:
// what each number moves by, tailShift). guard() is the window's memory guard, true when the
// read is to stop. done() gives the window's read turn back and tells the other panes on the
// session. caps: the server's capabilities (hello).
import { claimRead, cutHead, deadRead, dropRead, droppedOf, dropLook, forgetSize, freshSums, growHead, headDone, measure, mendHead, openTail, releaseRead, sharers, shiftKey, startOf, sumsBefore, tailNote, tailOf, takeSums, dropApart } from "./budget.js";
import { feedAgain, feedReset } from "./ledgerfeed.js";
import { goOut, isOut, noteOf } from "./oneout.js";
import { LIMIT_MAX, MOD_KEYS, fromWire, parseSeq } from "./server/protocol.js";
import { checkSums, restSums, sumsDue, sumsOk } from "./oldsums.js";
import { apartOf, firstKey, heldBefore, turnBy } from "./core/held.js";
import { answerOf, loadPin, passed, pinnedApart, pinsById, timeless, wantPin } from "./pinload.js";
// The hidden agent messages among the turns not held.
import { hiddenDue, rulesSig, setHidden, takeHidden } from "./budget.js";
import { hitBig, hitsHeld, hitsKept, HITS_NEAR, loadHit, nextHit, wantHit } from "./olderhits.js";
import { apply } from "./core/turns.js";
import { ownTs } from "./core/ids.js";
import { keepText } from "./textkeep.js";

// How many turns a page holds, how many when the pane reaches for a turn far back or wants every
// turn (a Trajectory with no rows from the server: the server's most), how many turns the
// pane keeps when it lets go of the ones far from the view, how near the oldest turn held (in
// turns) the reader is for the page before to be asked for, how full the window's budget may be
// for one more page, how many times the first page is asked for while the server has nothing to
// show, the pause before a tail that came back the same is asked for again, and the pauses
// after a page before that failed (the last one from then on).
export const WIN_PAGE = 50;
// The fewest a page is asked for with, after pages whose work Herdr stopped (pageOlder).
const WIN_LEAST = 10;
export const WIN_BULK = LIMIT_MAX;
export const WIN_KEEP = 200;
export const OLDER_NEAR = 8;
export const OLDER_ROOM = 0.8;
export const END_TRIES = 3;
export const END_AGAIN_MS = 250;
export const OLDER_WAIT = Object.freeze([1000, 5000, 30000]);
// How many pages in a row may be another server's or another file's before a session above the
// one a pane reads is no longer asked for: it is opened again after each but the last (reopen).
export const OTHER_TRIES = 3;
// How often opening one again looks whether the pane's own read has ended, in ms.
const REOPEN_MS = 40;
// The revision of turns that has before (server/protocol.js capabilities).
export const END_REV = 3;
// Over a link to another machine a page is held to bytes too (fill, revision 4 of turns), since a
// page of 50 whole turns can take longer than Herdr lets a call run: FAR_FILL for the first page
// and one a reader is near, FAR_BULK for one that reaches back, and no reply there over FAR_MAX (a
// larger turn comes in pieces of that). A session opened so has few turns, so the pages before
// come after it unasked, FAR_PAGES of them at most, until it holds FAR_TURNS, and on to a whole
// page while all it holds fits the pane, where there is nothing to scroll.
export const FAR_FILL = 96 * 1024;
export const FAR_BULK = 384 * 1024;
export const FAR_MAX = 384 * 1024;
export const FAR_PAGES = 4;
export const FAR_TURNS = 20;
export const FAR_REV = 4;
export const farOk = (caps) => (caps?.turns?.rev ?? 0) >= FAR_REV;
// A turns request (f) for a session on machine on, held to those bytes.
export function farAsk(on, caps, f) {
  if (!on || !farOk(caps)) return f;
  return f.from === "end" ? { ...f, fill: f.limit > WIN_PAGE ? FAR_BULK : FAR_FILL, max: FAR_MAX } : { ...f, max: FAR_MAX };
}
// The revision of turns whose page from the end counts the hidden ones among the turns it leaves out
// by the rules a request carries (senders, rest.hidden), which io.count gives: { senders, sig }, the
// pane's rules as a request takes them and their name (budget.js rulesSig), or null for none. Then
// the least time between two asks for that count alone, and how many in a row may bring nothing.
export const COUNT_REV = 6;
export const countOk = (caps) => (caps?.turns?.rev ?? 0) >= COUNT_REV;
export const COUNT_GAP = 1000;
export const COUNT_TRIES = 3;
const LINKS = ["answeredIn", "answeredBy"];
// The keys whose numbers are not a turn's (budget.js shiftKey's own list).
const NOT_A_TURN = /^(day|hid|pday|pins|tail|empty|div|sess|old):/;

// The servers that refused a request from the end their hello said they take, by the
// capabilities object of that hello: a new hello is a new object, and is asked again.
const OFF = new WeakSet();
// Whether a server with these capabilities is asked from the end: its turns has before.
export const endOk = (caps) => Boolean(caps) && typeof caps === "object" && (caps.turns?.rev ?? 0) >= END_REV && !OFF.has(caps);
export function endOff(caps) { if (caps && typeof caps === "object") OFF.add(caps); }
// What a failed request from the end means: "lost" (no reply line: the server is gone, which
// the read's own handling takes), "stop" (ended with its pane), "later" (worth asking again:
// a timeout, a read that failed) or "off" (this server does not answer it: endOff).
const LATER = new Set(["timeout", "read_failed", "internal", "bad_cursor"]);
export function endRetry(e) {
  if (!e?.code) return "lost";
  if (e.code === "cancelled") return "stop";
  return e.retry === "later" || e.retry === "restart" || (e.retry == null && LATER.has(e.code)) ? "later" : "off";
}

// A session's window state, kept here and not on the session: out (a page before is asked
// for), fails and wait (the pause after one that failed, until that time), errs (how many failed
// in a row, whatever was reached for between), floor (the number
// of a turn a pane reaches back for, 0 for none), land (what to do once it is held), by (the
// pane that reaches, null for a reach that is nobody's) and at (that pane's count of its
// reader's moves when it reached, main.js readerMoved). others: the pages in a row that were
// another server's or another file's; halt: at OTHER_TRIES of those, by pane, its reader's moves
// when it stopped asking for a session above the one it reads (halted), or null.
const WIN = new WeakMap();
export function winOf(s) {
  let w = WIN.get(s);
  if (!w) WIN.set(s, (w = { out: false, fails: 0, errs: 0, wait: 0, floor: 0, land: null, by: null, at: 0, others: 0, halt: null }));
  return w;
}
// The session starts over, or is the local reader's again: no window, and no tail. An opening
// that is out (reopen) is over with it, so the next read of s, in any pane, does not wait for it.
export function forgetWin(s) {
  const by = WIN.get(s)?.again;
  if (by?.pane?.mem) letRead(s, by);
  WIN.delete(s);
  if (s) delete s.endTail;
}

// The read (by) that reads s again while its panes keep the turns they have, until it ends: they
// say so (main.js catchingUp), and no page before is asked for meanwhile, since the turns held
// are the old server's.
export function catchUp(s, by) { winOf(s).again = by; }
export function caughtUp(s, by) { const w = WIN.get(s); if (w?.again === by) w.again = null; }
export const catching = (s) => busy(WIN.get(s));
// Not by a pane that has closed (reopen): its task may have ended with the pane, with no end of
// the read, and the other panes on s would wait for it for good. Nor by one with no sign of life
// for a while, which Herdr stopped in the middle (budget.js deadRead).
const busy = (w) => Boolean(w?.again && !w.again.pane?.forgotten && !deadRead(w.again));

// The newest turn the pane held (old) that is also in the turns that take their place (fresh), as
// its place in each: told by its time and prompt. The newest of all can be gone, when it grew too
// large for one reply. With none in both, the newest of each are taken for the same one.
function newestBoth(old, fresh) {
  for (let j = old.length - 1; j >= 0; j--) {
    for (let i = fresh.length - 1; i >= 0; i--) if (ownTs(fresh[i]) === ownTs(old[j]) && fresh[i].prompt === old[j].prompt) return [j, i];
  }
  return [old.length - 1, fresh.length - 1];
}
// How far that turn moved: the count of turns now before it, less the count before.
export function endShift(old, fresh) {
  if (!old.length) return 0;
  const [j, i] = newestBoth(old, fresh);
  return i - j;
}
// How far the keys of the tail s shows move when fresh takes its place (io.shifted): a number,
// or, where the turns held do not all move alike, what each turn's number moves by. They do not
// when turns were left out (s.endTail.at, at): a turn older than one that came back moves one
// less than the turns after it. at: a tail's numbers for the turns held, back from the newest
// one, the turns left out counted; the turns of a tail with none left out, or of the session, are
// numbered by their place. A turn that fresh does not have goes. tailN: how many turns of fresh
// came by where the tail ended (main.js shadowIn), when that is known.
export function tailShift(s, fresh, at = null, tailN = null) {
  const old = s.turns;
  const was = s.endTail?.at;
  const n = old.length;
  const delta = tailN == null ? endShift(old, fresh) : tailN - n;
  if (!n || !fresh.length || !(was || at)) return -delta || 0;
  // By the end of was, since the budget may have let go of the tail's first turns.
  const from = (i) => (was ? was[was.length - n + i] : i);
  const [j, i] = tailN == null ? newestBoth(old, fresh) : [n - 1, tailN + (was ? was.at(-1) : -1)];
  const by = (at ? at[i] : i) - from(j);
  const moves = old.map((_, x) => x - (at ? at.indexOf(from(x) + by) : from(x) + by));
  // Alike: a number, so that 0 is no move at all (openEnd).
  if (moves.every((m) => m === moves[0])) return moves[0];
  return (k) => moves[k - 1] ?? -delta;
}
// Pane p's place in turns that are not in what takes the tail's place, ahead of its keys moving by
// k (tailShift; hold.js trimmed): the newest turn, as a rule, when it grew too large for one reply
// while the reader was in it. The selection, the rows at the top and the jumps on their way go to
// the nearest turn before it that stays, or the view would go to the tail's first turn. With none
// before it, they go with the turn as in a trim. What was opened in the turn goes too.
const PLACE = ["sel", "selAuto", "topKey", "placeBase", "tsel", "tselAuto", "tnewest", "tscrollTo", "ttop"];
export function stepBack(p, si, k) {
  if (typeof k !== "function") return;
  const near = (key) => {
    if (key == null || shiftKey(key, si, k) != null) return key;
    let n = turnIn(key, si) - 1;
    while (n > 0 && n - k(n) < 1) n--;
    return n > 0 ? `${si}:${n}` : key;
  };
  for (const f of PLACE) if (p[f] != null) p[f] = near(p[f]);
  for (const f of ["scrollTo", "tback"]) if (p[f]?.key != null) p[f] = { ...p[f], key: near(p[f].key) };
}

// ---- the end of a file on another machine, read with no server (main.js read) ----
// The harnesses whose file is read by bytes (server/index.js has the same for its own tail).
const TAILS = new Set(["claude", "codex", "pi", "antigravity"]);
export const tailable = (harness) => TAILS.has(harness);
// Session t is to be read from byte at, in the middle of its file. Its first turn stands for the
// one that began before there: it has no prompt, and takes what the end of the file holds of it.
export function startTail(t, at) {
  t.offset = at;
  apply(t, { k: "p", o: "human", t: "", ts: null });
  t.seed = t.version;
}
// A row the Trajectory's reader was on before s was read again (main.js trajPlace) goes once a tail
// is shown: its key has the whole session's number, and the tail's keys move when the whole session
// comes. The list's end is the end of both, and stays.
function tailPlaces(s) {
  for (const p of sharers(s)) if (p.tback?.again === s && !p.tback.end) p.tback = null;
}
// The turns of t, read so to the end of the file, shown in s as a server's tail is (openEnd):
// numbered from 1, with s.endTail, until the whole session takes their place. Whether there are
// any: the turn from before is shown only when it is all there is.
export function showTail(s, t) {
  const partial = t.turns.length === 1;
  if (partial && !(t.turns[0].v > t.seed)) return false;
  if (!partial) cutHead(t, 1);
  forgetWin(s);
  forgetSize(s);
  forgetSize(t);
  // When the session started is not known from its end, and nothing of the whole file is read yet.
  Object.assign(s, t, { offset: 0, startedAt: null, open: [], calls: new Map(), xTurn: null, updateAt: null, guess: null });
  delete s.seed;
  openTail(s, 0);
  if (partial) s.turns[0].headless = true;
  s.endTail = { size: t.offset, partial, left: 0 };
  tailPlaces(s);
  measure(s);
  return true;
}
// Whether a tail shown so goes on as the tail of a server with these capabilities: every pane on
// s takes a session by its end from it. Else the session starts over.
export const tailKept = (p, s, caps) => Boolean(s.endTail && s.turns.length && endOk(caps) && !everyTurn(p, s) && !sideOn(s, p));

// The count of hidden turns a page brought for the ones not held of s, asked with rules c
// (io.count): kept with them, in the same go as the page's turns, so no draw has one without the
// other. Whether there was one that is the pane's to take: an older server gives none, nor one
// that ran out of time, and another server's or another file's is of other turns.
function takeCount(s, r, c) {
  if (!c || !r?.cursor || otherOf(s, r) || r.rest?.count !== droppedOf(s) || !Number.isInteger(r.rest.hidden)) return false;
  setHidden(s, r.rest.hidden, c.sig, parseSeq(r.cursor.seq).version);
  return true;
}
const otherOf = (s, r) => parseSeq(r.cursor.seq)?.gen !== parseSeq(s.cursor?.seq)?.gen || (r.cursor.head ?? null) !== (s.cursor.head ?? null);
const rulesOf = (c) => (c ? { senders: c.senders } : {});

// The newest page of session s, asked of its server before anything else. "page": the
// session's newest turns by their numbers, with its count and cursor: the pane holds those,
// counts the ones before as never here (budget.js openTail), and the read goes on from the
// cursor. "tail": the server has not read the file whole, and sent the newest turns of its
// last bytes, numbered back from the newest: the pane shows them numbered from 1 (s.endTail)
// and asks again with the tail's size, until the page with the real numbers takes their place,
// the keys of every pane on the session moved by how many turns are now before them
// (tailShift). "wait": nothing to show yet. "later": the server said to ask again. false: it
// does not answer from the end after all (endOff), or the file is gone. null: the read stopped.
// A tail's turn too large for one reply has no number turn takes: it is left out until the
// session is read. was: how many turns were counted before the ones held when the session was
// last open (a server that was replaced): the panes' keys move by the difference.
export async function openEnd(s, io, limit = WIN_PAGE, was = null) {
  let r;
  const c = io.count?.() ?? null;
  try {
    r = await io.ask({ from: "end", limit, ...(s.endTail && s.turns.length ? { after: s.endTail.size } : {}), ...rulesOf(c) });
  } catch (e) {
    const why = endRetry(e);
    if (why === "lost") throw e;
    if (why === "stop" || !io.live()) return io.live() ? "later" : null;
    if (why === "later") return "later";
    endOff(io.caps);
    return false;
  }
  if (r == null || !io.live()) return null;
  if (r.from !== "end" || !Array.isArray(r.turns)) { endOff(io.caps); return false; }
  if (r.missing) return false;
  const tail = r.count == null;
  const head = fromWire(r.session ?? {});
  delete head.openN;
  for (const k of MOD_KEYS) delete head[k];
  // What the server has read so far, for the loading card's percentage and the tail's line.
  const progress = () => Object.assign(s, { offset: head.offset ?? s.offset, size: head.size ?? s.size });
  if (tail && !r.tail) {
    if (!s.turns.length) progress();
    return "wait";
  }
  // The same tail as the pane shows: nothing to put in its place. The server holds such a
  // request until its wait runs out; one that answers at once is not asked again in the same
  // breath.
  if (tail && s.endTail && s.turns.length && r.tail.size === s.endTail.size) {
    progress();
    io.done();
    io.tick();
    await io.sleep(END_AGAIN_MS);
    return io.live() ? "tail" : null;
  }
  const cut = tail ? 0 : Math.max(0, (r.turns[0]?.n ?? (r.count ?? 0) + 1) - 1);
  const shift = tail ? r.turns.length + 1 : -cut;
  // A tail turn left out moves every number after it: no link by number is kept then.
  const holes = tail ? r.turns.filter((w) => w?.big).length : 0;
  const fresh = [];
  for (const w of r.turns) {
    let t;
    if (w?.big) {
      if (tail) continue;
      t = await io.big(w.n);
      if (!t || !io.live()) return null;
    } else t = fromWire(w);
    t.n = fresh.length + 1;
    for (const f of LINKS) if (t[f]) t[f] = !holes && t[f] + shift >= 1 ? t[f] + shift : null;
    fresh.push(t);
  }
  const old = s.turns.slice();
  const at = holes ? r.turns.filter((w) => !w?.big).map((w) => w.n) : null;
  const moved = tailShift(s, fresh, at);
  const shown = s.version;
  Object.assign(s, head);
  s.srvV = head.version ?? 0;
  if (tail || old.length) {
    // A tail's versions are its own, not the session's: every turn takes a version of the
    // pane's, above what it showed, and so do the turns that take a tail's place. The
    // server's later ones land above that (vbase).
    s.version = shown + 1;
    s.vbase = s.version - s.srvV;
    for (const t of fresh) t.v = s.version;
  } else {
    // The session's own page, with nothing shown before: the server's versions, as in a pull.
    s.version = shown;
    if (s.version > s.srvV + (s.vbase ?? 0)) s.vbase = s.version - s.srvV;
    for (const t of fresh) t.v = (t.v ?? 0) + (s.vbase ?? 0);
    s.version = Math.max(s.version, s.srvV + (s.vbase ?? 0));
  }
  for (const t of fresh) io.mark(t);
  keepText(s, old, fresh);
  s.turns.length = 0;
  for (const t of fresh) s.turns.push(t);
  s.open = [];
  s.calls = new Map();
  s.xTurn = null;
  for (const k of ["updateAt", "guess"]) s[k] = null;
  openTail(s, cut, tail ? null : (r.rest?.first ?? null), tail ? null : restSums(r.rest, cut));
  if (tail) {
    // The one turn sent began before the tail: its message is not known yet (core/words.js messageOf).
    if (r.tail.partial && s.turns.length === 1) s.turns[0].headless = true;
    s.endTail = { size: r.tail.size, partial: Boolean(r.tail.partial), left: holes, ...(at ? { at } : {}) };
    // With was, the page after it moves every key by the turns before it, which is right for one that
    // has the whole session's number.
    if (was == null) tailPlaces(s);
    s.cursor = null;
  } else {
    delete s.endTail;
    s.cursor = r.cursor;
    takeCount(s, r, c);
    const w = WIN.get(s);
    if (w) Object.assign(w, { fails: 0, wait: 0 });
    if (s.on && cut && farOk(io.caps)) winOf(s).more = FAR_PAGES;
  }
  // Every pane on the session names its turns by their new numbers, now.
  const k = was != null ? cut - was : old.length ? moved : 0;
  if (k) io.shifted(k);
  measure(s);
  if (io.guard()) return null;
  io.done();
  if (tail) io.tick();
  return tail ? "tail" : "page";
}
// openEnd, asked again while the server has nothing to show yet or says to ask later, END_TRIES
// times at most. null: the read stopped. "tail" or "page": as openEnd. false: the whole pull.
export async function openAtEnd(s, io, limit = WIN_PAGE, was = null) {
  let got = "wait";
  for (let i = 0; i < END_TRIES && (got === "wait" || got === "later"); i++) {
    if (got === "later") {
      await io.sleep(END_AGAIN_MS);
      if (!io.live()) return null;
    }
    got = await openEnd(s, io, limit, was);
    if (got === "wait" || got === "later") io.tick();
  }
  return got === "wait" || got === "later" ? false : got;
}

// The page of turns just before the ones the pane holds of s, at most limit of them, put before
// them (budget.js growHead): the turns held keep their place in every pane on the session,
// under numbers moved up by the page's count, and a reader who is not following keeps the row
// at the top. "came": the page is in. "moved": the session changed while the page was out (a
// trim, a restart, a pane that closed, a read that brought the pane past the state the page was
// made from, or the budget letting the session go once the page was in), and nothing was done,
// or nothing is left to do. "wait": that server has not read
// the session to its end (a new one, after the old one's idle exit). "failed": no page came.
// "other": it is another server's or another file's, which a read finds out. "off": this server
// does not answer a page before a number (endOff): the session is read whole again.
export async function loadOlder(s, io, limit = WIN_PAGE) {
  mendPage(s, io.pane, io.shifted);
  const cut = droppedOf(s);
  if (cut < 1 || s.endTail || !s.cursor) return "moved";
  // The window the page is asked for: a restart makes a new one, which may count as many turns
  // before the ones it holds as this one did.
  const win = WIN.get(s);
  const same = () => io.live() && WIN.get(s) === win && droppedOf(s) === cut && Boolean(s.cursor) && !s.endTail && Boolean(s.srv);
  // What the page's cursor says of the pane's, as the pane's is now: "other" for another
  // server's or another file's, "moved" for a page made before the state the pane has read to
  // (a read since may have skipped a change to one of its turns, as one the pane did not hold:
  // the page would put the turn back as it was), else null. main.js wsTake holds a push to the same.
  const fits = (r) => {
    const a = parseSeq(s.cursor.seq);
    const b = parseSeq(r.cursor?.seq);
    if (!a || !b || a.gen !== b.gen || (r.cursor.head ?? null) !== (s.cursor.head ?? null)) return "other";
    return b.version < a.version ? "moved" : null;
  };
  let r;
  const c = io.count?.() ?? null;
  try {
    r = await io.ask({ from: "end", before: cut + 1, limit: Math.max(1, Math.min(limit, cut, LIMIT_MAX)), ...rulesOf(c) });
  } catch (e) {
    if (!io.live()) return "moved";
    const why = endRetry(e);
    if (why === "off") { endOff(io.caps); return "off"; }
    return why === "stop" ? "moved" : "failed";
  }
  if (r == null || !same()) return "moved";
  if (r.from !== "end" || !Array.isArray(r.turns)) { endOff(io.caps); return "off"; }
  if (r.count == null) return "wait";
  const off = fits(r);
  if (off) return off;
  const k = r.turns.length;
  if (!k || r.turns[k - 1]?.n !== cut || r.turns[0]?.n !== cut - k + 1) return "failed";
  const base = cut - k;
  const vbase = s.vbase ?? 0;
  const rules = s.senders;
  const older = [];
  for (const w of r.turns) {
    const t = w?.big ? await io.big(w.n, io.live) : fromWire(w);
    if (!t || !same()) return "moved";
    t.v = (t.v ?? 0) + vbase;
    // A link is to a later turn, by its number: one the pane holds, or one of this page.
    for (const f of LINKS) if (t[f]) t[f] = Math.max(0, t[f] - base) || null;
    io.mark(t);
    older.push(t);
  }
  // The turns put before and every pane's keys and rows moved with them are one step, and Herdr
  // stops work that goes on too long since its last wait: it begins with none of that time spent.
  await io.sleep(0);
  // The cursor again, after that wait and the ones for a large turn: a read may have moved it meanwhile.
  if (!same() || fits(r)) return "moved";
  // The senders' rules changed meanwhile: only the turns held were marked by the new ones (remark).
  if (s.senders !== rules) for (const t of older) io.mark(t);
  if (!growHead(s, older)) return "moved";
  freshSums(s, restSums(r.rest, base));
  takeCount(s, r, c);
  mendPage(s, io.pane, io.shifted);
  // The room was looked at before the page was asked for, not the page's size: the budget's
  // guard now, as after a chunk of a read, so a page of large turns on a session nothing else
  // is reading does not stay over it. True: the session was let go.
  if (io.guard()) return "moved";
  io.done();
  return "came";
}
// The keys of every pane on s move with a page that came. Also at the start of a draw (main.js
// render) and of the next page, when Herdr stopped the work before that: a draw notes the reader's
// place by the numbers it finds, so with some of them new already, the place moved twice, and the
// Chat went a page up.
export function mendPage(s, pane, shifted) {
  const k = mendHead(s);
  if (!k) return;
  // A pane whose top row is the line over the turns (the reader is at the very top) keeps the
  // turn that was first there: kept on that line, it would be at the top of the page that
  // came, and ask for the one before it, and so on to turn 1 with no scroll.
  for (const p of panesOn(s, pane)) {
    const si = p.sessions.indexOf(s);
    if (si >= 0 && (p.topKey == null || p.topKey === `tail:${si}` || p.topKey === `skip:${si}:head`)) p.topKey = firstKey(s, si);
  }
  headDone(s);
  shifted(-k);
}
// One page before for session s, with the window's bookkeeping around it: one request at a
// time for a session, whichever of its panes asked, and a pause after one that failed. The
// answer is loadOlder's, with pause (ms until the next ask after a failure, else 0) and land
// (what the asking pane was reaching for, once it is held: { n, ...what reach was given }). A
// reach of another pane's is left for that pane to land (paneCheck), and one that no longer
// stands (its reader moved, its pane went) ends here.
export async function pageOlder(s, pane, limit = WIN_PAGE, waits = OLDER_WAIT) {
  const w = winOf(s);
  if (isOut(w)) return { got: "moved", pause: 0, land: null };
  const { io, end } = goOut(w, pane, ["ask", "big"]);
  const most = Math.min(limit, Math.max(WIN_LEAST, limit >> noteOf(w).lost));
  let got = "failed";
  let own = true;
  try { got = await loadOlder(s, io, most); } catch { got = "failed"; } finally { own = end(); }
  // The window this was asked for is gone (a restart), or this page was taken for lost and another
  // is out: the state is not this page's to change.
  if (WIN.get(s) !== w || !own) return { got: got === "came" ? "came" : "moved", pause: 0, land: null };
  // The keys first, before a jump that waited for the page is given its turn's.
  mendPage(s, io.pane, io.shifted);
  let pause = 0;
  if (got === "other") w.others++;
  else if (got === "failed" || got === "came") w.others = 0;
  if (got === "failed") w.errs++; else if (got === "came") w.errs = 0;
  if (got === "failed" || got === "other" || got === "wait") {
    w.fails++;
    pause = got === "wait" ? END_AGAIN_MS : waits[Math.min(w.fails, waits.length) - 1];
    w.wait = Date.now() + pause;
  } else if (got === "came") Object.assign(w, { fails: 0, wait: 0, halt: null, ...(w.more ? { more: w.more - 1 } : {}) });
  if (w.floor && (got === "off" || !stands(s, w))) unreach(s);
  return { got, pause, land: landed(s, io.pane) };
}

// ---- the hidden agent messages among the turns not held, asked for alone ----
// Each page brings their count (takeCount). It is asked for by itself when there is none for the
// rules the turns are marked by now, or it is not sure (budget.js hiddenDue), as a page of one
// turn, the oldest held, as a summary: the turns that page leaves out are the ones not held.
// One request at a time for a session, COUNT_GAP apart at least while they bring what they can: the
// count, or a server's word that it got further with it (rest.counted, which ends at the number of
// turns). One that brought neither is asked again with the pauses of a page that failed, and
// COUNT_TRIES answers in a row with neither end it, until the rules change or the session moves
// on. No answer, or one that says "later", does not count to that end. Another server's or
// another file's answer has a session above the one a pane reads opened again (checkOne, reopen).
// o.count: whether the pane has a use for it (main.js endOpts).
export function countDue(s, o) {
  if (!o.count || !countOk(o.caps) || !canPage(s, o.caps) || !hiddenDue(s)) return false;
  const w = WIN.get(s);
  const y = w?.tally;
  if (busy(w) || isOut(y)) return false;
  if (!y || y.sig !== rulesSig(s.senders)) return true;
  return Date.now() >= y.wait && (y.bad < COUNT_TRIES || y.seq !== s.cursor.seq);
}
// Whether the count came, or "other": it is another server's or another file's. tally: fails, the
// asks in a row that brought nothing (the pause), and bad, those of them that were answered (the end).
export async function countOlder(s, io, waits = OLDER_WAIT) {
  const c = io.count?.() ?? null;
  if (!c) return false;
  const w = winOf(s);
  if (w.tally?.sig !== c.sig) w.tally = { sig: c.sig, fails: 0, bad: 0, counted: 0, wait: 0 };
  const y = w.tally;
  y.seq = s.cursor.seq;
  // One that is lost, or went with its pane, has no end, and the next takes its place (oneout.js).
  const { io: own, end } = goOut(y, io, ["ask"]);
  let r = null;
  let bad = 1;
  try { r = await own.ask({ from: "end", before: droppedOf(s) + 2, limit: 1, summary: true, ...rulesOf(c) }); } catch (e) { if (endRetry(e) !== "off") bad = 0; }
  // The window this was asked for is gone (opened again, a restart), or another ask is out, as for
  // a page (pageOlder).
  if (!end() || WIN.get(s) !== w) return false;
  // Other rules by now: a number by the old ones does not take the place of one there is, and the
  // pane looks again.
  if (c.sig !== rulesSig(s.senders)) return true;
  const got = takeCount(s, r, c);
  const other = Boolean(r?.cursor && s.cursor) && otherOf(s, r);
  const counted = r?.rest?.counted ?? 0;
  // How far it got is held against the last word on the same state: a turn that changed starts it over.
  if (got || (!other && counted > (r?.cursor?.seq === y.of ? y.counted : 0))) Object.assign(y, { fails: 0, bad: 0, counted: got ? 0 : counted, of: r.cursor.seq });
  else Object.assign(y, { fails: y.fails + 1, bad: y.bad + bad });
  y.wait = Date.now() + (y.fails ? waits[Math.min(y.fails, waits.length) - 1] : COUNT_GAP);
  return other ? "other" : got;
}

// The panes that show s: the one asking, and every other pane of the window on it.
function panesOn(s, pane = null) {
  const all = sharers(s);
  if (pane && !all.includes(pane)) all.unshift(pane);
  return all;
}
// Whether a pane that looks at every turn is on s: a Trajectory, or a Chat showing its
// Trajectory. Those keep every turn before coming, and nothing is let go.
export function sideOn(s, pane = null) {
  return panesOn(s, pane).some((p) => everyTurn(p, s));
}
// Whether pane p looks at every turn of s, so holds them all: a Trajectory (in its own pane, or
// a Chat showing it) whose rows for the turns not held do not come from the session's server
// (main.js fedBy, ledgerfeed.js).
function everyTurn(p, s) {
  if (pinsOnly(p) || (!p.traj && !beside(p))) return false;
  return !p.fedBy?.(s);
}
// A Pinned pane looks at its pinned turns. Each comes by itself (pinload.js), or on an older server
// the turns from the oldest of them on are held.
const pinsOnly = (p) => p.mem?.kind === "pinned";
// Whether p is a side pane, but for one that shows an agent of its session: that is a Chat (agentsview.js).
const beside = (p) => Boolean(p.mem && p.mem.kind !== "chat" && !p.agentIn);
const pinsOf = (p, s) => (pinsOnly(p) ? p.pinnedAll().filter((x) => x.s === s) : []);
// Whether the turns before are on their way to Pinned pane p, for a pin of s it does not hold:
// that pin is still looked for, not gone.
export function pinsComing(p, s) {
  if (!pinsOnly(p) || !droppedOf(s)) return false;
  const { caps, room } = p.endOpts(s);
  return room && canPage(s, caps);
}
// The pin Pinned pane p asks for now by itself, or null. o: endOpts.
function pinDue(p, s, o) {
  if (!pinsOnly(p) || !o.room || !pinsById(o.caps) || !canPage(s, o.caps)) return null;
  // The one its reader went to first (main.js goPin).
  const pins = pinsOf(p, s);
  const go = pins.filter((x) => x.pin.id === p.pinGo?.id);
  return wantPin(WIN.get(s), go) ?? wantPin(WIN.get(s), pins);
}
// What is known of a pin of s that is not held (pinload.js pins), and a count that moves with it.
export const pinHad = (s, pin) => WIN.get(s)?.pins?.get(pin.id)?.had;
// Whether pin comes by itself from the server of caps, and not with the pages before.
const comesAlone = (s, caps, pin) => pinsById(caps) && !timeless(pin) && pinHad(s, pin) !== "page";
// A read of s brought turn n of the whole session (pinload.js passed).
export const passedBy = (s, n) => passed(WIN.get(s), n);
export const pinSeen = (s) => WIN.get(s)?.pinSeen ?? 0;
// The reader of Pinned pane p goes to a pin that is on its way by itself: whether it is. They are
// taken there once it is held, unless they moved meanwhile.
export function pinGo(p, s, pin) {
  const o = p.endOpts(s);
  if (!pinsOnly(p) || !comesAlone(s, o.caps, pin) || !o.room || !canPage(s, o.caps) || pinHad(s, pin) === "big") return false;
  p.pinGo = { id: pin.id, at: movesOf(p) };
  return true;
}
async function pullPin(p, s, pin, cx) {
  const got = await loadPin(s, winOf(s), pin, { ...p.endIo(s, cx), win: () => WIN.get(s), waits: p.olderWait ?? OLDER_WAIT, reads: p.current() === s });
  if (p.forgotten) return;
  // What the server said of it is every pane's: another Pinned pane on s says so too.
  if (pinHad(s, pin) != null) p.tellSharers(s);
  const go = p.pinGo;
  if (go?.id === pin.id && (pinHad(s, pin) != null || pinsOf(p, s).some((x) => x.pin === pin && x.turn))) {
    p.pinGo = null;
    if (movesOf(p) === go.at) paneLand(p, s, { pin }, cx);
  }
  if (got === "read") p.read(cx);
  if (!p.resting) cx.notify();
  if (!got) return;
  await cx.sleep(got === "read" ? END_AGAIN_MS : got);
  if (!p.forgotten && !p.resting) cx.notify();
}
// The turns beside the run that no Pinned pane on s has a pin on, and no Chat's search lists, go:
// pinnedApart, over all of them.
function pinsKept(s, p) {
  if (!apartOf(s.turns)) return null;
  const panes = panesOn(s, p);
  return pinnedApart(s, panes.flatMap((x) => pinsOf(x, s)), panes.flatMap((x) => [...hitsKept(s, x.hitView?.(s)), ...(x.hitsDrawn?.(s) ?? [])]));
}

// ---- a search's matches before the turns held (olderhits.js) ----
// Whether pane p's reader is near the oldest match listed, as nearOldest is for the turns held.
function nearHits(p, s, v) {
  const si = p.sessions.indexOf(s);
  const first = hitsHeld(s, v).slice(0, HITS_NEAR).map((t) => `${si}:${t.n}`);
  const near = (key) => key === `tail:${si}` || first.some((k) => key === k || String(key).endsWith(`:${k}`));
  return (p.bottomShown === false && !p.toBottom && !p.scrollTo && near(p.topKey)) || (!p.follow && near(p.sel));
}
// The match pane p asks for now, by its number, or 0. o: endOpts.
function hitDue(p, s, o) {
  const v = o.room && canPage(s, o.caps) ? p.hitView?.(s) : null;
  return v ? wantHit(WIN.get(s), s, v, Boolean(p.hitGo) || nearHits(p, s, v)) : 0;
}
// The reader of pane p steps back past the oldest match listed of s: whether the next one comes by
// itself. They are taken there once it is held, unless they moved meanwhile.
export function hitGo(p, s) {
  const o = p.endOpts(s);
  const n = o.room && canPage(s, o.caps) ? nextHit(s, p.hitView?.(s)) : 0;
  if (!n || hitBig(WIN.get(s), n)) return false;
  p.hitGo = { s, n, at: movesOf(p), q: p.query };
  return true;
}
// What came of it: null while it is on its way or with none, else what is done now: the key to go
// to, or "" when there is none. One the pane does not show after all (a server that does not say so) is
// passed over for the next.
function hitCame(p, s) {
  const go = p.hitGo;
  if (!go || go.s !== s) return null;
  if (movesOf(p) !== go.at || p.query !== go.q) return "";
  // It came with a page meanwhile, another pane's: it is in the run.
  const here = go.n - droppedOf(s);
  if (here >= 1 && s.turns[here - 1] && p.showsHit(s, s.turns[here - 1])) return `${p.sessions.indexOf(s)}:${here}`;
  const v = p.hitView?.(s);
  if (v?.pending) return null;
  if (!v || hitBig(WIN.get(s), go.n)) return "";
  const t = hitsHeld(s, v).findLast((x) => x.n + droppedOf(s) <= go.n && p.showsHit(s, x));
  if (t) return `${p.sessions.indexOf(s)}:${t.n}`;
  return nextHit(s, v) ? null : "";
}
function hitLand(p, s) {
  const key = hitCame(p, s);
  if (key == null) return false;
  p.hitGo = null;
  if (key) Object.assign(p, { sel: key, follow: false, toBottom: false, scrollTo: { key, how: "center", flash: true } });
  return true;
}
async function pullHit(p, s, n, cx) {
  const got = await loadHit(s, winOf(s), n, { ...p.endIo(s, cx), win: () => WIN.get(s), waits: p.olderWait ?? OLDER_WAIT });
  if (p.forgotten) return;
  hitLand(p, s);
  if (!p.resting) cx.notify();
  if (!got) return;
  await cx.sleep(got);
  if (!p.forgotten && !p.resting) cx.notify();
}
// The numbers below 1 whose keys pane p keeps when the turns held of s move: of the turns beside
// the run, and for a Pinned pane of its pins, which are asked for again after a restart. None for
// a Chat, whose list has no row for them, nor its Inspector's (ledgerfeed.js: "old:0:40").
export function apartKeys(p, s) {
  if (p.mem?.kind === "chat") return null;
  const apart = apartOf(s?.turns);
  if (!s || !pinsOnly(p) || !pinsById(p.endOpts(s).caps)) return apart;
  const cut = droppedOf(s);
  return new Set([...(apart?.keys() ?? []), ...p.pinsIn(s).filter((x) => x.n != null && pinHad(s, x) !== false && pinHad(s, x) !== "big").map((x) => x.n - cut)]);
}
// The turn (of the whole session) that Pinned pane p needs the pages before to reach: its oldest
// pin that is not held, or 0. A pin whose number is of a turn held that is not its turn (the way
// turns are counted changed since) can be anywhere before, so it looks through them, to turn 1.
function pinFloor(p, s) {
  const cut = droppedOf(s);
  let first = 0;
  const { caps } = p.endOpts(s);
  for (const { pin, turn } of cut ? pinsOf(p, s) : []) {
    if (comesAlone(s, caps, pin) || (turn && !timeless(pin))) continue;
    const n = !timeless(pin) && pin.n >= 1 && pin.n <= cut ? pin.n : 1;
    if (!first || n < first) first = n;
  }
  return first;
}
// How many of the oldest turns held of s Pinned pane p can do without: the ones before its oldest
// pin that does not come by itself, none while the turn of one of those is not found. One that does
// is held beside the run when the turns around it go (pinsAt).
function pinSpare(p, s) {
  if (!pinsOnly(p)) return Infinity;
  const { caps } = p.endOpts(s);
  return Math.min(...pinsOf(p, s).filter((x) => !comesAlone(s, caps, x.pin)).map(({ pin, turn }) => (timeless(pin) || !turn ? 0 : turn.n < 1 ? Infinity : heldBefore(s.turns, turn.n))), Infinity);
}
// The turns of the run that stay beside it when the k oldest go: the pins of every Pinned pane on s,
// and the turns with the answers to them.
function pinsAt(s, p, k) {
  const w = winOf(s);
  const keep = new Set();
  for (const { pin, turn } of panesOn(s, p).flatMap((x) => pinsOf(x, s))) {
    if (!turn) continue;
    for (const t of [turn, turnBy(s.turns, answerOf(turn))]) if (t?.n >= 1 && t.n <= k) keep.add(t);
    // It is as new as the run is, so the server is not asked for it.
    if (keep.has(turn)) (w.pins ??= new Map()).set(pin.id, { fails: 0, ...w.pins.get(pin.id), had: true });
  }
  return keep;
}
// Whether the page before the turns held of s can be asked for at all: a session read through
// a server whose turns has before, read to its end, with turns counted before the ones held.
export function canPage(s, caps) {
  return Boolean(s?.srv && s.loaded && s.cursor && !s.endTail && droppedOf(s) > 0 && endOk(caps));
}
// Whether pane p still gets the pages before the turns held of s: not once it gave up on them
// (halted).
export const pagesOn = (p, s, caps) => canPage(s, caps) && !halted(p, WIN.get(s));
// Pane by reaches back for turn n of the whole session (a jump to its number, the first turn, a
// pin, a search's older match): the pages before come until it is held, and land says what that
// pane does then. The reach is that reader's for as long as they do nothing else: a key, a
// click, a scroll or the search field after it ends it (stands), so a turn that comes late
// never pulls the reader from where they went since. With no pane (a window opened again,
// keepPlaces) it is nobody's, and any pane's pages serve it. False when n is held already, or
// is no turn before the ones held.
export function reach(s, n, land = null, by = null) {
  const cut = droppedOf(s);
  if (!Number.isInteger(n) || n < 1 || n > cut) return false;
  Object.assign(winOf(s), { floor: n, land, by, at: by ? movesOf(by) : 0, fails: 0, wait: 0, others: 0 });
  return true;
}
// The place kept for pane p over an update (place.js) needs turn n of s: asked for beside the places of other
// panes and after a reader's own reach, and again when that took its place. false when it does not come.
const PLACE_TRIES = 3;
export function reachPlace(p, s, n) {
  const w = winOf(s);
  if (!canPage(s, p.endOpts(s).caps)) return false;
  const on = Boolean(w.floor) && stands(s, w);
  const others = on ? w.land?.places : [];
  if (!others || others.some((x) => x.p === p)) return true;
  p.keepAsked = (p.keepAsked ?? 0) + 1;
  if (p.keepAsked > PLACE_TRIES) return false;
  return reach(s, on ? Math.min(n, w.floor) : n, { places: [...others, { p, sel: n, top: 0, moves: p.readerMoves ?? 0 }] });
}
// Pane p waits for no place any more.
export function leaveReach(p) {
  for (const s of p.sessions) {
    const w = WIN.get(s), rest = w?.land?.places?.filter((x) => x.p !== p);
    if (!rest || rest.length === w.land.places.length) continue;
    if (rest.length) Object.assign(w, { floor: firstOf(rest), land: { places: rest } });
    else unreach(s);
  }
}
// The reach ends: nothing is reached for, but the places of other panes that waited for it
// (kept, renewIn), which are nobody's reach from here on (also when their turns are held by now:
// landed gives them back).
export function unreach(s) {
  const w = WIN.get(s);
  if (!w) return;
  const kept = w.kept?.length ? w.kept : null;
  Object.assign(w, { floor: kept ? firstOf(kept) : 0, land: kept ? { places: kept } : null, by: null, kept: null });
}
// The first turn that places (placesOf) name.
const firstOf = (places) => Math.min(...places.flatMap((x) => [x.sel, x.top].filter(Boolean)));
// How many times pane p's reader moved, in its Chat (readerMoves) or its Trajectory (tmoves): a
// reach is its reader's until either counts on.
const movesOf = (p) => (p.readerMoves ?? 0) + (p.tmoves ?? 0);
// Whether pane p stopped asking for the turns before of a session above the one it reads
// (OTHER_TRIES), and its reader has not moved since.
const halted = (p, w) => Boolean(w?.halt?.has(p)) && w.halt.get(p) === movesOf(p);
// Whether the reach on s (w.floor) still stands: its pane is still on s and its reader has not
// moved since. One that is nobody's stands while a pane whose place it keeps does.
function stands(s, w) {
  const on = (p) => !p.forgotten && p.sessions.includes(s);
  if (w.land?.places) return w.land.places.some((x) => on(x.p) && (x.p.readerMoves ?? 0) === x.moves);
  return !w.by || (on(w.by) && movesOf(w.by) === w.at);
}
// Counts a move of pane p's reader that leaves its Chat where it is, or on its way (main.js leaveTraj).
export function stillOn(s, p) {
  const w = WIN.get(s);
  const on = w?.floor && w.by === p && stands(s, w);
  p.readerMoved();
  if (on) w.at = movesOf(p);
}
// The turn reached for on s is held: what pane p does then ({ n, ...what reach was given }),
// and the reach is over. null while it is not held, and for a reach that is another pane's.
function landed(s, p) {
  const w = WIN.get(s);
  if (!w?.floor || w.floor <= droppedOf(s) || (w.by && w.by !== p)) return null;
  const land = { ...(w.land ?? {}), n: w.floor };
  unreach(s);
  return land;
}
// Whether pane p has a reach on s to end (it no longer stands) or to land (its turn is held).
function reachDue(p, s) {
  const w = WIN.get(s);
  return Boolean(w?.floor) && (!stands(s, w) || (w.floor > droppedOf(s) && (!w.by || w.by === p)));
}
// What to ask for now, for pane p on session s: { limit } (a page before, of that many turns),
// { stop: n } (the pane reaches for turn n and the window has no room: the caller says so and
// ends the reach, unreach), or null. It changes nothing, so a draw can ask it. all: every turn
// before is wanted wherever the reader is (a Trajectory with no rows from the server). A Pinned
// pane wants the turns back to its oldest pin that does not come by itself (pinFloor). room:
// whether the window's budget has room for one more page. A reach counts for the pane that
// made it only (and one that is nobody's for every pane): another pane asks by its own reader.
export function olderPlan(p, s, { caps, all = false, room = true } = {}) {
  if (!canPage(s, caps)) return null;
  const cut = droppedOf(s);
  const w = WIN.get(s);
  if (isOut(w) || busy(w) || (w?.wait ?? 0) > Date.now() || halted(p, w)) return null;
  // A turn reached for that is held already is no reach (its pane lands it, paneCheck).
  const floor = w?.floor && w.floor <= cut && (!w.by || w.by === p) && stands(s, w) ? w.floor : 0;
  if (floor) return room ? { limit: Math.min(WIN_BULK, cut - floor + 1) } : { stop: floor };
  if (!room) return null;
  if (all || sideOn(s, p)) return { limit: WIN_BULK };
  if (pinsOnly(p)) {
    const pin = pinFloor(p, s);
    return pin ? { limit: Math.min(WIN_BULK, cut - pin + 1) } : null;
  }
  // The list of a search its server answered has each older match by itself (hitDue).
  if (!p.hitView?.(s) && nearOldest(p, s)) return { limit: WIN_PAGE };
  return moreAfter(p, s, w) ? { limit: WIN_PAGE - s.turns.length } : null;
}
// Whether the pages before a first page held to bytes (FAR_FILL) still come unasked for pane p.
function moreAfter(p, s, w) {
  if (w?.more == null || s.turns.length >= WIN_PAGE || p.current() !== s) return false;
  if (w.more > 0 && s.turns.length < FAR_TURNS) return true;
  const top = p.topKey;
  const si = p.sessions.indexOf(s);
  return Boolean(p.bottomShown && !p.toBottom && !p.scrollTo && !p.query && p.view !== "pinned" && (top === `tail:${si}` || top === `skip:${si}:head` || (turnIn(top, si) > 0 && !heldBefore(s.turns, turnIn(top, si)))));
}
// The number of the turn of session si a key names: a turn's key, or a part's with the turn's
// "si:n" after its prefix (budget.js shiftKey). 0 for any other row, or another session's.
function turnIn(key, si) {
  if (typeof key !== "string" || NOT_A_TURN.test(key)) return 0;
  const m = /(^|:)(\d+):(\d+)(?=:|$)/.exec(key);
  return m && Number(m[2]) === si ? Number(m[3]) : 0;
}
// Whether pane p's reader is near the oldest turn held of s: the row at the top of its list,
// or the selected turn of a reader who is not following, is one of the first OLDER_NEAR turns
// or the line over them (which is nearer the top than any turn).
function nearOldest(p, s) {
  const si = p.sessions.indexOf(s);
  const near = (key) => key === `tail:${si}` || key === `skip:${si}:head` || (turnIn(key, si) > 0 && heldBefore(s.turns, turnIn(key, si)) < OLDER_NEAR);
  // A list on its way somewhere (to its newest turn as it opens, to a turn after a page came)
  // is not at the row its top shows yet. And the top row counts only while the end of the list
  // is off screen: a list short enough to fit (few turns shown, a search's matches) has its
  // top and its end on screen at once, with no reader near anything. Its top would ask for
  // page after page, to turn 1, and for the same pages again each time letGo cut them.
  const top = p.bottomShown === false && !p.toBottom && !p.scrollTo && near(p.topKey);
  return top || (!p.follow && near(p.sel));
}
// How many of the oldest turns held of s the window lets go of now (budget.js cutHead), 0 for
// none: every pane on it is a Chat following the newest turn with the end of its list on
// screen and no search, nothing reaches back, no page is out, and more than WIN_KEEP and a
// page are held. A Pinned pane's pins stay held (pinSpare). They come back as the reader reaches
// them, so only a session that can page.
export function letGo(s, caps, pane = null, feed = true) {
  if (!s?.srv || !s.loaded || !s.cursor || s.endTail || !endOk(caps)) return 0;
  let extra = s.turns.length - WIN_KEEP;
  if (extra <= WIN_PAGE) return 0;
  const w = WIN.get(s);
  if (isOut(w) || busy(w) || w?.floor) return 0;
  for (const p of panesOn(s, pane)) extra = Math.min(extra, pinSpare(p, s));
  if (extra <= WIN_PAGE) return 0;
  for (const p of panesOn(s, pane)) {
    if (everyTurn(p, s)) return 0;
    // A Trajectory whose older rows come from the server: the turn of its selected row stays
    // held, and the rows of the turns that go are here first (fedFor), unless only asked
    // whether the turns would go (feed false).
    if (p.traj && (p.fedKeeps?.(s, extra) || (feed && p.fedFor?.(s, extra) === false))) return 0;
    // A Trajectory in its own pane has no Chat list to be at the end of.
    if (beside(p)) continue;
    if (p.current() !== s || !p.follow || p.bottomShown === false || p.query || p.view === "pinned") return 0;
  }
  return extra;
}
// Lets go of them, for pane p: how many went (the caller moves the panes' keys, as after a trim).
export const letGoNow = (s, k, p = null) => cutHead(s, k, k ? pinsAt(s, p, k) : null);

// How many of a search's matches (set: turn numbers of the whole session, search.js) are in
// turns before the ones held, and the newest of those, or 0. Not the ones in less (a Set, or
// null).
export function olderHits(set, cut, less = null) {
  let n = 0;
  if (set && cut > 0) for (const x of set) if (x <= cut && !less?.has(x)) n++;
  return n;
}
export function olderHit(set, cut, less = null) {
  let best = 0;
  if (set && cut > 0) for (const x of set) if (x <= cut && x > best && !less?.has(x)) best = x;
  return best;
}

const num = (n) => n.toLocaleString("en-US");
// The line over a session the pane holds the end of. One whose numbers are not known yet says
// the rest is being read, with how far the server is. One that pages says the older turns come
// as the reader scrolls, or that the window has no room for them, or (all: a Trajectory wants
// every turn) how far the loading is. Any other session the budget cut says so (budget.js
// tailNote). null for a session held whole.
export function endNote(s, { caps = null, room = true, all = false } = {}) {
  if (s.endTail) {
    const pct = s.size > 0 && s.offset >= 0 ? Math.min(99, Math.floor((100 * s.offset) / s.size)) : null;
    // A turn too large for one reply is not among them until then (openEnd).
    const left = s.endTail.left ? `. ${s.endTail.left === 1 ? "One very large turn is" : `${num(s.endTail.left)} very large turns are`} left out until then` : "";
    return `Showing the newest ${s.turns.length === 1 ? "turn" : `${num(s.turns.length)} turns`} while the rest of this session is read${pct == null ? "" : ` (${pct}%)`}${left}`;
  }
  const t = tailOf(s);
  if (!t) return null;
  if (!canPage(s, caps)) return tailNote(t);
  const head = `Showing the newest ${num(t.shown)} of ${num(t.of)} turns`;
  if (!room) return `${head}. This window has no room for older ones`;
  if (all) return `Loading older turns, ${num(t.shown)} of ${num(t.of)}`;
  return `${head}. Older turns load as you scroll up`;
}
// A turn's number as the pane shows it: the whole session's, whatever part of it is held, and
// "…" while only a tail is shown (its turns' numbers are not known yet). n: another turn's
// number among the ones held (a link), in place of the turn's own.
export function numOf(s, n) {
  if (!s) return String(n);
  return s.endTail ? "…" : String(n + droppedOf(s));
}
export const numLabel = (s, t) => `#${numOf(s, t.n)}`;
// Turn n, by the number its row shows, in the newest of pane p's sessions that has one: its key
// when the pane holds it, the session when it is before the turns held and loads back (reach),
// else null. A session that counts turn n among those it does not hold is the one that has it:
// an older session's turn of the same number is not what "#n" means. caps(s): its server's.
export function turnAt(p, n, caps) {
  for (let si = p.sessions.length - 1; si >= 0; si--) {
    const s = p.sessions[si];
    // A session shown by its tail does not know its turns' numbers yet: "#1" is not the first
    // turn of the tail. Nothing is turn n until the page with the numbers is in.
    if (s.endTail) return null;
    const cut = droppedOf(s);
    if (s.turns[n - cut - 1] || (pinsOnly(p) && apartOf(s.turns)?.has(n - cut))) return `${si}:${n - cut}`;
    // One of the turns this session does not hold: it loads back, or it cannot be gone to.
    // An older session's turn of the same number is never it.
    if (n >= 1 && n <= cut) return canPage(s, caps(s)) ? s : null;
  }
  return null;
}
// The words after a total that covers only the turns held: " in the newest 200 turns".
export function shownNote(s) {
  if (!s || s.endTail) return s?.endTail ? " so far" : "";
  const t = tailOf(s);
  return t ? ` in the newest ${num(t.shown)} turns` : "";
}
// Whether the pane can say what all of s adds up to: "whole" (every turn is held, or the ones
// before are summed: sumsBefore), "coming" (its end is shown while the rest of it is read, by a
// server that sends the sums with the page that takes the end's place, or by the pane itself, or
// its file is read by the pane and more of it is still to come: behind, main.js read) or
// "none" (an older server's, or a read that failed: until one gets there, nothing is on its way).
export function totalsOf(s, caps) {
  if (s.endTail || s.behind) return !s.error && !s.missing && (!s.srv || sumsOk(caps)) ? "coming" : "none";
  return !droppedOf(s) || sumsBefore(s) ? "whole" : "none";
}

// ---- the pane's part (main.js pullEnd, olderCheck, olderNow), kept here for main.js's size ----
// p is the pane. Of its own it gives: endIo(s, cx) (io above), endOpts(s) ({ caps, room, all }
// for olderPlan), say, trimmedAll, heldBytes, restart, read, goPin, pinnedList, findTurn and
// readerMoves (how many times its reader moved, main.js readerMoved).

// Where each pane on s is, by the session's own numbers: the selected turn, the turn at the top
// of the list of a reader who is not following, and the reader's moves so far. Taken while the
// panes' keys are the whole session's (main.js restart), before its turns come again. Not a pin that
// comes by itself: no page is asked for to have it back.
function placesOf(s, pane) {
  const out = [];
  for (const p of panesOn(s, pane)) {
    const si = p.sessions.indexOf(s);
    const alone = new Set(pinsOnly(p) ? p.pinsIn(s).filter((x) => comesAlone(s, p.endOpts(s).caps, x)).map((x) => x.n - droppedOf(s)) : []);
    const at = (key) => { const n = turnIn(key, si); return alone.has(n) ? 0 : n; };
    const x = { p, sel: at(p.sel), top: p.follow ? 0 : at(p.topKey), moves: p.readerMoves ?? 0 };
    if (x.sel || x.top) out.push(x);
  }
  return out;
}
// The session opened at its end again, and one reply did not hold as many turns as the panes
// held before (the server's most, or its reply's bytes): a reader whose turn is not among
// them gets the pages before until it is (a reach that is nobody's), and then has it selected
// and at the top again (paneLand). places: placesOf, from before.
const lostOf = (s, places) => { const cut = droppedOf(s); return (places ?? []).filter((x) => (x.sel && x.sel <= cut) || (x.top && x.top <= cut)); };
function keepPlaces(s, places) {
  const cut = droppedOf(s);
  const lost = lostOf(s, places);
  const floor = Math.min(...lost.flatMap((x) => [x.sel, x.top].filter((n) => n && n <= cut)));
  if (lost.length) reach(s, floor, { places: lost });
}

// A session with nothing read yet, in a Chat, on a server whose turns can be asked before a
// number: its newest page first (openAtEnd), and the read goes on from its cursor. While the
// server has not read the file whole, the pane shows the tail it sent and asks again
// (readAgain). A session that held turns and started over (main.js restart: back) opens with
// as many turns as it held, up to what one reply holds, its panes' keys moved to the new
// numbers, and loads back to each reader's turn when that is not among them (keepPlaces).
// Anything else (an older server, a refusal, nothing to show in time, a pane that looks at
// every turn) is the whole pull. null: the read stopped. "tail": a tail is shown. true: the
// page is in. false: the whole pull. io: makes the read's io, asked for only when the end is.
export async function paneOpen(p, s, caps, io) {
  if (s.cursor || s.srvKeep || !(s.endTail || (!s.turns.length && !droppedOf(s)))) return false;
  if (everyTurn(p, s) || !endOk(caps)) return false;
  const w = winOf(s);
  // Taken once: a tail shown meanwhile puts rows of its own numbers at the top of the list.
  if (w.back != null && !w.places) w.places = placesOf(s, p);
  const got = await openAtEnd(s, io(), w.back ? Math.min(WIN_BULK, Math.max(WIN_PAGE, w.back)) : WIN_PAGE, w.back != null ? 0 : null);
  if (got === null) return null;
  if (got === "tail") { p.readAgain = true; return "tail"; }
  const places = WIN.get(s)?.places;
  delete winOf(s).back;
  delete winOf(s).places;
  if (got === "page") { keepPlaces(s, places); return true; }
  // The tail it showed is not what a pull from the top goes on from.
  if (s.endTail || s.turns.length) p.restart(s, true);
  return false;
}
// ---- a server that was replaced: s keeps its turns while a copy of it (t) is read ----
// Opens the copy at its end, as paneOpen does a session with nothing read, with as many turns as
// s holds. A tail (the server has not read the file whole) is not shown: its turns have no
// numbers yet. Then the pages before, until the copy starts where s does, so no turn a reader
// looks at goes when the copy takes its place (renewIn). A pane that only follows waits for one
// page of those: that many turns came since. null: the read stopped. true: the copy is open at
// its end. false: the whole pull, into the copy, with nothing in it.
export async function renewOpen(p, s, t, caps, io) {
  if (everyTurn(p, s) || !endOk(caps)) return false;
  let got;
  do got = await openAtEnd(t, io, Math.min(WIN_BULK, Math.max(WIN_PAGE, s.turns.length))); while (got === "tail");
  if (got === null) return null;
  if (got !== "page") {
    forgetWin(t);
    forgetSize(t);
    Object.assign(t, { turns: [], cursor: null });
    return false;
  }
  for (let i = 0; droppedOf(t) > droppedOf(s) && (i === 0 || stays(s, p)); i++) {
    const more = await loadOlder(t, io, Math.min(WIN_BULK, droppedOf(t) - droppedOf(s)));
    if (!io.live() || io.guard()) return null;
    if (more !== "came") break;
  }
  return true;
}
// Whether a pane on s looks at turns before the newest: one that wants every turn, a Pinned pane
// with a pin of s that does not come by itself, or a reader who is not following.
const stays = (s, p) => sideOn(s, p) || panesOn(s, p).some((x) => (pinsOnly(x) ? pinSpare(x, s) < Infinity : !x.follow));

const clock = () => globalThis.performance?.now?.() ?? Date.now();
// Whether two values are the same, all the way down.
function alike(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || a.constructor !== b.constructor) return false;
  if (a instanceof Map || a instanceof Set) return a.size === b.size && alike([...a], [...b]);
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && alike(a[k], b[k]));
}
// Whether two turns are, but for their version (v, which is their session's) and the day the
// pane noted on one it drew (main.js buildRows).
const sameTurn = ({ v: _a, day: _b, ...a }, { v: _c, day: _d, ...b }) => alike(a, b);
// How long the comparing takes at most, in ms: it runs in one go with the swap.
export const ALIKE_MS = 8;
// The copy t, read, takes the place of s's turns, in one go: no frame is drawn between. On the
// same file, a turn that did not change stays the object it is, at its version, so its rows and
// their measures stay too, and every pane's place is still right. t's turns before the ones s
// holds are not taken. On another file, or with no turn in common (more came than one reply
// holds), every pane starts its list over (restartView), its place kept by the turns' numbers.
// Its panes that follow are held at the end while the new rows are measured (openHold). A
// reader whose turn is not in the copy after all gets it back page by page (keepPlaces). A turn
// a pane reaches back for (a jump asked for meanwhile) is still reached for after it, unless its
// reader has moved since (stands) or the file is another one, whose turn of that number it is not.
// Whether anything changed. The caller takes the header from the last reply (main.js linkHead).
export function renewIn(p, s, t) {
  const panes = panesOn(s, p);
  const places = placesOf(s, p);
  const cut = droppedOf(s);
  for (const x of places) for (const k of ["sel", "top"]) if (x[k]) x[k] += cut;
  const held = cut + s.turns.length;
  const start = droppedOf(t);
  const both = Math.min(held, start + t.turns.length);
  const [a, b] = [s.turns[both - cut - 1], t.turns[both - start - 1]];
  // One read by slice 1's reader has no cursor: its file's head is its own.
  const head = (s.cursor ?? s).head;
  const file = Boolean(head) && head === t.cursor?.head;
  const w = WIN.get(s);
  const reached = file && w?.floor && stands(s, w) ? { floor: w.floor, land: w.land, by: w.by, at: w.at, kept: w.kept ?? [] } : null;
  const same = file && Boolean(a && b) && ownTs(a) === ownTs(b) && a.prompt === b.prompt;
  let grew = false;
  if (same) {
    cutHead(t, cut - start);
    const k = letGoNow(s, Math.max(0, start - cut), p);
    if (k) p.trimmedAll(s, k);
    // Newest first: past the time, it is the older turns that are built again.
    const until = clock() + ALIKE_MS;
    const v = Math.max(s.version, t.version) + 1;
    const turns = t.turns.slice();
    for (let i = turns.length - 1; i >= 0; i--) {
      if (s.turns[i] && clock() < until && sameTurn(s.turns[i], turns[i])) { turns[i] = s.turns[i]; continue; }
      turns[i].v = v;
      grew = true;
    }
    if (turns.length !== s.turns.length) grew = true;
    s.turns.length = 0;
    for (const x of turns) s.turns.push(x);
    s.version = v;
    takeSums(s, t);
    feedAgain(s);
  } else {
    grew = true;
    for (const x of panes) x.restartView(s, x === p);
    if (cut) p.trimmedAll(s, -cut);
    forgetSize(s);
    feedReset(s);
    dropLook(s);
    s.version = Math.max(s.version, t.version) + 1;
    s.turns.length = 0;
    for (const x of t.turns) { x.v = s.version; s.turns.push(x); }
    openTail(s, start, tailStart(t), sumsBefore(t));
    if (start) p.trimmedAll(s, start);
    for (const x of panes) if (x.follow && x.current() === s) x.sel = null;
  }
  takeHidden(s, t);
  const more = WIN.get(t)?.more;
  forgetWin(s);
  forgetWin(t);
  if (more != null && droppedOf(s)) winOf(s).more = more;
  forgetSize(t);
  delete s.srvKeep;
  // The jump is the newer word on where that reader goes, so it is not replaced by the place
  // they had. The other panes get theirs back once the jump is over (unreach).
  const stay = places.filter((x) => !x.p.follow);
  if (reached) {
    const has = new Set([reached.by, ...(reached.land?.places ?? []).map((x) => x.p), ...reached.kept.map((x) => x.p)]);
    Object.assign(winOf(s), reached, { kept: [...reached.kept, ...lostOf(s, stay.filter((x) => !has.has(x.p)))] });
  } else keepPlaces(s, stay);
  if (grew) for (const x of panes) if (x.follow && x.current() === s) x.openHold = true;
  return grew;
}
const tailStart = (t) => (droppedOf(t) ? startOf(t) : null);

// For each session the pane shows that is read through a server (the one it follows, and an
// older one above it, after a /clear): asks for the page before what the pane holds when one
// is wanted (olderPlan: the reader is near the oldest turn held, reaches for a turn before it,
// or every turn is wanted), one request at a time for the session. With none wanted, the turns
// far from the view are let go once every reader is back at the newest (letGo). A page that
// fails leaves the turns held as they are and is asked for again after a pause; the session is
// read at once meanwhile, which says what the page could not (a server that is another one, a
// machine that is not reached). A session above the current one is not read: it is opened again
// (reopen) when its page is another server's or another file's. A reach that no longer stands ends here, whichever pane sees
// it, and one whose turn another pane's page brought is landed by its own pane.
export function paneCheck(p, cx) {
  if (p.resting || p.forgotten) return;
  for (const s of [...p.sessions]) if (s?.srv && s.loaded) checkOne(p, s, cx);
}
function checkOne(p, s, cx) {
  mendPage(s, p, (k) => p.trimmedAll(s, k));
  const w = WIN.get(s);
  if (w?.floor && !stands(s, w)) unreach(s);
  const held = landed(s, p);
  if (held) { paneLand(p, s, held, cx); cx.notify(); }
  checkSums(s, p, cx);
  const kept = pinsKept(s, p);
  if (kept && dropApart(s, (t) => !kept.has(t))) p.trimmedAll(s, 0);
  if (hitLand(p, s)) cx.notify();
  const o = p.endOpts(s);
  const pin = pinDue(p, s, o);
  if (pin) { cx.spawn((cx) => pullPin(p, s, pin, cx)); return; }
  const hit = hitDue(p, s, o);
  if (hit) { cx.spawn((cx) => pullHit(p, s, hit, cx)); return; }
  const plan = droppedOf(s) ? olderPlan(p, s, o) : null;
  if (plan?.stop) {
    // A reader's own reach is told so; a place kept from before (keepPlaces) just stays lost.
    const quiet = Boolean(w?.land?.places);
    unreach(s);
    if (!quiet) p.say(`#${plan.stop} is older than this window can hold`, "circle-x", cx, 4000);
    return;
  }
  if (!plan) {
    const k = o.all ? 0 : letGoNow(s, letGo(s, o.caps, p), p);
    if (k) { p.trimmedAll(s, k); for (const x of panesOn(s, p)) if (x.mem) x.mem.bytes = x.heldBytes(); }
    // No page to ask for, which would bring the count.
    if (countDue(s, o)) {
      cx.spawn(async (cx) => {
        const got = await countOlder(s, p.endIo(s, cx), p.olderWait);
        const y = WIN.get(s)?.tally;
        // Its tries go on in the new window while the count is still missing. The pages' own
        // (others) are not touched.
        if (got === "other" && !p.forgotten && p.current() !== s && y.bad < COUNT_TRIES && (await reopen(p, s, cx)) && hiddenDue(s)) winOf(s).tally = y;
        if (!got || p.forgotten) return;
        p.tellSharers(s);
        if (!p.resting) cx.notify();
      });
    }
    return;
  }
  // Its reader asks again, or the pane came after the others stopped: a new count.
  if (w?.others >= OTHER_TRIES) { w.others = 0; w.halt?.delete(p); }
  cx.spawn(async (cx) => {
    let { got, pause, land } = await pageOlder(s, p.endIo(s, cx), plan.limit, p.olderWait);
    if (p.forgotten) return;
    // A server that does not answer a page before a number after all: the whole session. An
    // older session keeps the turns it holds (nothing reads it again), under the line a trim has.
    // A read of it that is out stops first: its answer is of turns after ones no longer held.
    if (got === "off" && p.current() === s) {
      const at = p.trajPlace();
      p.restartView(s);
      p.tback = at;
      p.restart(s, true);
    }
    if ((got === "off" || got === "failed" || got === "other") && p.current() === s) p.read(cx);
    else if (got === "other") {
      // Open again: the page is asked for at once, by the draw below.
      const w = winOf(s);
      if (w.others < OTHER_TRIES) { if (await reopen(p, s, cx)) pause = 0; } else for (const x of panesOn(s, p)) if (x.current() !== s) (w.halt ??= new WeakMap()).set(x, movesOf(x));
      if (p.forgotten) return;
    }
    if (land && p.sessions.includes(s)) paneLand(p, s, land, cx);
    if (!p.resting) cx.notify();
    // The draw after the pause asks again, with no key pressed.
    if (!pause) return;
    await cx.sleep(pause);
    if (!p.forgotten && !p.resting) cx.notify();
  });
}
// Lets go of the claim on s and of the window's read turn that the opening by holds.
function letRead(s, by) { dropRead(by.pane.mem, by); releaseRead(by.pane.mem, s, by); }
// Opens s, a session above the one pane p reads, again from its server, which is another one than
// the turns it holds came from (or the file at its path is): into a copy that takes its place
// once it is read, as the current session's own read does (main.js renew), so every pane on s
// keeps its turns, its place and its reach. Whether it is open again: not when another pane
// reads s, the server gives no answer, the file is gone or the window has no room for the copy,
// and s stays as it is then.
async function reopen(p, s, cx) {
  const w = winOf(s);
  if (busy(w)) return false;
  // Its mark on s, on the claim and on the window's read turn, with the time of its last sign of
  // life: nothing watches it as watchRead does a pane's own read, so each runs out by itself.
  const by = { pane: p, at: Date.now() };
  let got = null;
  const live = () => !p.forgotten && !deadRead(by) && p.sessions.includes(s) && WIN.get(s)?.again === by;
  catchUp(s, by);
  try {
    // After the pane's own read. One that starts meanwhile (a push, the 1 s timer) goes beside it.
    while (live() && p.reading) { by.at = Date.now(); await cx.sleep(REOPEN_MS); }
    if (!live() || (p.mem && !claimRead(p.mem, s, by))) return false;
    // The pull says when it waits for a reply (main.js readWaiting), which is of the pane's own
    // read: one that is out meanwhile is not taken for stalled over it (watchRead).
    const beat = () => { by.at = Date.now(); if (p.reading) p.readWaiting = true; };
    got = await p.renew(s, cx, { gen: by, readId: by, live, beat, older: true });
  } catch {
    // As a page that failed: asked for again after the pause.
  } finally {
    if (p.mem) letRead(s, by);
    if (!p.reading) p.readWaiting = false;
    caughtUp(s, by);
    p.tellSharers(s);
  }
  // Its copy is not in s, so a window that is another one by now is another read's; or the
  // window's guard cut s right after it.
  if (WIN.get(s) === w || got == null) return false;
  // The count goes on in the new window: a page that comes ends it, and a server that is another
  // one in every reply does not have s opened again for ever.
  winOf(s).others = w.others;
  return true;
}
// Whether paneCheck has something to do now for a session the pane shows: a page, sums or a count
// to ask for, turns to let go, or a reach to end or land.
export function paneDue(p) {
  if (p.resting) return false;
  return p.sessions.some((s) => {
    if (!s?.srv || !s.loaded) return false;
    const o = p.endOpts(s);
    return Boolean(sumsDue(s) || reachDue(p, s) || pinsKept(s, p) || hitCame(p, s) != null || pinDue(p, s, o) || hitDue(p, s, o) || (droppedOf(s) && olderPlan(p, s, o)) || (!o.all && letGo(s, o.caps, p)) || countDue(s, o));
  });
}
// The turn reached for is held (reach). A pin is gone to as its key goes. The places kept
// from before a window opened again (keepPlaces) are given back to each pane whose reader has
// not moved since: its selected turn, and the turn at the top of its list. Any other turn is
// selected and shown in pane p.
function paneLand(p, s, land, cx) {
  const cut = droppedOf(s);
  if (land.places) {
    for (const x of land.places) {
      const si = x.p.sessions.indexOf(s);
      if (x.p.forgotten || si < 0 || (x.p.readerMoves ?? 0) !== x.moves) continue;
      // Kept over an update: it goes there as after a dock move, now that its turns are held.
      if (x.p.keepBack) { x.p.keepLand(); continue; }
      if (x.sel > cut) x.p.sel = `${si}:${x.sel - cut}`;
      if (x.top > cut && !x.p.follow) Object.assign(x.p, { toBottom: false, scrollTo: { key: `${si}:${x.top - cut}`, how: "top" } });
    }
    return;
  }
  if (land.pin) {
    const i = p.pinnedList().findIndex((x) => x.pin === land.pin);
    if (i >= 0) p.goPin(i, cx);
    return;
  }
  // The day before is looked for again, now that more turns are held (main.js dayStep).
  if (land.day) { p.goDay(-1, cx, land.day === true ? null : land.day); return; }
  const si = p.sessions.indexOf(s);
  const key = `${si}:${land.n - cut}`;
  if (si < 0 || !p.findTurn(key)) return;
  // A jump to a number shows a hidden agent message, as it does for a turn held (setQuery):
  // left hidden, the rows would move the selection to the nearest turn shown.
  if (land.jump) p.showJumped(key, cx);
  Object.assign(p, { sel: key, follow: false, toBottom: false, scrollTo: { key, how: "center", flash: true } });
}
