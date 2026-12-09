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
// moves every pane's keys after k turns went from the front (k below zero: came). guard() is
// the window's memory guard, true when the read is to stop. done() gives the window's read turn
// back and tells the other panes on the session. caps: the server's capabilities (hello).
import { cutHead, droppedOf, growHead, measure, openTail, sharers, tailNote, tailOf } from "./budget.js";
import { LIMIT_MAX, MOD_KEYS, fromWire, parseSeq } from "./server/protocol.js";

// How many turns a page holds, how many when the pane reaches for a turn far back or wants every
// turn (a Trajectory, a search with no server to ask: the server's most), how many turns the
// pane keeps when it lets go of the ones far from the view, how near the oldest turn held (in
// turns) the reader is for the page before to be asked for, how full the window's budget may be
// for one more page, how many times the first page is asked for while the server has nothing to
// show, the pause before a tail that came back the same is asked for again, and the pauses
// after a page before that failed (the last one from then on).
export const WIN_PAGE = 50;
export const WIN_BULK = LIMIT_MAX;
export const WIN_KEEP = 200;
export const OLDER_NEAR = 8;
export const OLDER_ROOM = 0.8;
export const END_TRIES = 3;
export const END_AGAIN_MS = 250;
export const OLDER_WAIT = Object.freeze([1000, 5000, 30000]);
// The revision of turns that has before (server/protocol.js capabilities).
export const END_REV = 3;
const LINKS = ["answeredIn", "answeredBy"];
// The keys whose numbers are not a turn's (budget.js shiftKey's own list).
const NOT_A_TURN = /^(day|hid|pday|pins|tail|empty|div|sess):/;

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
// for), fails and wait (the pause after one that failed, until that time), floor (the number
// of a turn the pane reaches back for, 0 for none) and land (what to do once it is held).
const WIN = new WeakMap();
export function winOf(s) {
  let w = WIN.get(s);
  if (!w) WIN.set(s, (w = { out: false, fails: 0, wait: 0, floor: 0, land: null }));
  return w;
}
// The session starts over, or is the local reader's again: no window, and no tail.
export function forgetWin(s) {
  WIN.delete(s);
  if (s) delete s.endTail;
}

// How far the newest turn the pane held (old) moved in the turns that take their place (fresh):
// the count of turns now before it, less the count before. Told by its time and prompt; with
// no such turn, the newest of each are taken for the same one.
export function endShift(old, fresh) {
  const o = old[old.length - 1];
  if (!o) return 0;
  for (let i = fresh.length - 1; i >= 0; i--) if (fresh[i].ts === o.ts && fresh[i].prompt === o.prompt) return i - (old.length - 1);
  return fresh.length - old.length;
}

// The newest page of session s, asked of its server before anything else. "page": the
// session's newest turns by their numbers, with its count and cursor: the pane holds those,
// counts the ones before as never here (budget.js openTail), and the read goes on from the
// cursor. "tail": the server has not read the file whole, and sent the newest turns of its
// last bytes, numbered back from the newest: the pane shows them numbered from 1 (s.endTail)
// and asks again with the tail's size, until the page with the real numbers takes their place,
// the keys of every pane on the session moved by how many turns are now before them
// (endShift). "wait": nothing to show yet. "later": the server said to ask again. false: it
// does not answer from the end after all (endOff), or the file is gone. null: the read stopped.
// A tail's turn too large for one reply has no number turn takes: it is left out until the
// session is read. was: how many turns were counted before the ones held when the session was
// last open (a server that was replaced): the panes' keys move by the difference.
export async function openEnd(s, io, limit = WIN_PAGE, was = null) {
  let r;
  try {
    r = await io.ask({ from: "end", limit, ...(s.endTail && s.turns.length ? { after: s.endTail.size } : {}) });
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
  const holes = tail && r.turns.some((w) => w?.big);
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
  const delta = endShift(old, fresh);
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
  s.turns.length = 0;
  for (const t of fresh) s.turns.push(t);
  s.open = [];
  s.calls = new Map();
  s.xTurn = null;
  for (const k of ["updateAt", "guess"]) s[k] = null;
  openTail(s, cut, tail ? null : (r.rest?.first ?? null));
  if (tail) {
    s.endTail = { size: r.tail.size, partial: Boolean(r.tail.partial), left: holes };
    s.cursor = null;
  } else {
    delete s.endTail;
    s.cursor = r.cursor;
    const w = WIN.get(s);
    if (w) Object.assign(w, { fails: 0, wait: 0 });
  }
  // Every pane on the session names its turns by their new numbers, now.
  const k = was != null ? cut - was : old.length ? -delta : 0;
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
// trim, a restart, a pane that closed), and nothing was done. "wait": that server has not read
// the session to its end (a new one, after the old one's idle exit). "failed": no page came,
// or one of another server's or another file's, which a read finds out. "off": this server
// does not answer a page before a number (endOff): the session is read whole again.
export async function loadOlder(s, io, limit = WIN_PAGE) {
  const cut = droppedOf(s);
  if (cut < 1 || s.endTail || !s.cursor) return "moved";
  const same = () => io.live() && droppedOf(s) === cut && Boolean(s.cursor) && !s.endTail && Boolean(s.srv);
  let r;
  try {
    r = await io.ask({ from: "end", before: cut + 1, limit: Math.max(1, Math.min(limit, cut, LIMIT_MAX)) });
  } catch (e) {
    const why = endRetry(e);
    if (why === "off") { endOff(io.caps); return "off"; }
    return why === "stop" ? "moved" : "failed";
  }
  if (r == null || !same()) return "moved";
  if (r.from !== "end" || !Array.isArray(r.turns)) { endOff(io.caps); return "off"; }
  if (r.count == null) return "wait";
  const a = parseSeq(s.cursor.seq);
  const b = parseSeq(r.cursor?.seq);
  if (!a || !b || a.gen !== b.gen || (r.cursor.head ?? null) !== (s.cursor.head ?? null)) return "failed";
  const k = r.turns.length;
  if (!k || r.turns[k - 1]?.n !== cut || r.turns[0]?.n !== cut - k + 1) return "failed";
  const base = cut - k;
  const vbase = s.vbase ?? 0;
  const older = [];
  for (const w of r.turns) {
    const t = w?.big ? await io.big(w.n) : fromWire(w);
    if (!t || !same()) return "moved";
    t.v = (t.v ?? 0) + vbase;
    // A link is to a later turn, by its number: one the pane holds, or one of this page.
    for (const f of LINKS) if (t[f]) t[f] = Math.max(0, t[f] - base) || null;
    io.mark(t);
    older.push(t);
  }
  if (!growHead(s, older)) return "moved";
  // A pane whose top row is the line over the turns (the reader is at the very top) keeps the
  // turn that was first there: kept on that line, it would be at the top of the page that
  // came, and ask for the one before it, and so on to turn 1 with no scroll.
  for (const p of panesOn(s, io.pane)) {
    const si = p.sessions.indexOf(s);
    if (si >= 0 && (p.topKey == null || p.topKey === `tail:${si}` || p.topKey === `skip:${si}:head`)) p.topKey = `${si}:1`;
  }
  io.shifted(-k);
  io.done();
  return "came";
}
// One page before for session s, with the window's bookkeeping around it: one request at a
// time for a session, whichever of its panes asked, and a pause after one that failed. The
// answer is loadOlder's, with pause (ms until the next ask after a failure, else 0) and land
// (what the pane was reaching for, once it is held: { n, ...what reach was given }).
export async function pageOlder(s, io, limit, waits = OLDER_WAIT) {
  const w = winOf(s);
  if (w.out) return { got: "moved", pause: 0, land: null };
  w.out = true;
  let got = "failed";
  try { got = await loadOlder(s, io, limit); } catch { got = "failed"; } finally { w.out = false; }
  // The window this was asked for is gone (a restart): its state is not this page's to change.
  if (WIN.get(s) !== w) return { got: got === "came" ? "came" : "moved", pause: 0, land: null };
  let pause = 0;
  if (got === "failed" || got === "wait") {
    w.fails++;
    pause = got === "wait" ? END_AGAIN_MS : waits[Math.min(w.fails, waits.length) - 1];
    w.wait = Date.now() + pause;
  } else if (got === "came") Object.assign(w, { fails: 0, wait: 0 });
  let land = null;
  if (w.floor && (w.floor > droppedOf(s) || got === "off")) {
    if (w.floor > droppedOf(s)) land = { ...(w.land ?? {}), n: w.floor };
    Object.assign(w, { floor: 0, land: null });
  }
  return { got, pause, land };
}

// The panes that show s: the one asking, and every other pane of the window on it.
function panesOn(s, pane = null) {
  const all = sharers(s);
  if (pane && !all.includes(pane)) all.unshift(pane);
  return all;
}
// Whether a pane that looks at every turn is on s: a Trajectory or a Pinned pane, or a Chat
// showing its Trajectory. Those keep every turn before coming, and nothing is let go.
export function sideOn(s, pane = null) {
  return panesOn(s, pane).some((p) => p.traj || (p.mem && p.mem.kind !== "chat"));
}
// Whether the page before the turns held of s can be asked for at all: a session read through
// a server whose turns has before, read to its end, with turns counted before the ones held.
export function canPage(s, caps) {
  return Boolean(s?.srv && s.loaded && s.cursor && !s.endTail && droppedOf(s) > 0 && endOk(caps));
}
// The pane reaches back for turn n of the whole session (a jump to its number, the first
// turn, a pin, a search's older match): the pages before come until it is held, and land says
// what to do then. False when n is held already, or is no turn before the ones held.
export function reach(s, n, land = null) {
  const cut = droppedOf(s);
  if (!Number.isInteger(n) || n < 1 || n > cut) return false;
  Object.assign(winOf(s), { floor: n, land, fails: 0, wait: 0 });
  return true;
}
// The reach ends: nothing is reached for.
export function unreach(s) {
  const w = WIN.get(s);
  if (w) Object.assign(w, { floor: 0, land: null });
}
// What to ask for now, for pane p on session s: { limit } (a page before, of that many turns),
// { stop: n } (the pane reaches for turn n and the window has no room: the caller says so and
// ends the reach, unreach), or null. It changes nothing, so a draw can ask it. all: every turn
// before is wanted wherever the reader is (a Trajectory, a search no server answers). room:
// whether the window's budget has room for one more page.
export function olderPlan(p, s, { caps, all = false, room = true } = {}) {
  if (!canPage(s, caps)) return null;
  const cut = droppedOf(s);
  const w = WIN.get(s);
  if (w?.out || (w?.wait ?? 0) > Date.now()) return null;
  // A turn reached for that is held already is no reach (pageOlder ends it when a page lands).
  const floor = w?.floor && w.floor <= cut ? w.floor : 0;
  if (floor) return room ? { limit: Math.min(WIN_BULK, cut - floor + 1) } : { stop: floor };
  if (!room) return null;
  if (all || sideOn(s, p)) return { limit: WIN_BULK };
  const si = p.sessions.indexOf(s);
  // A turn's key, or a part's with the turn's "si:n" after its prefix (budget.js shiftKey); the
  // line over the turns is nearer the top than any of them.
  const near = (key) => {
    if (typeof key !== "string") return false;
    if (key === `tail:${si}` || key === `skip:${si}:head`) return true;
    if (NOT_A_TURN.test(key)) return false;
    const m = /(^|:)(\d+):(\d+)(?=:|$)/.exec(key);
    return Boolean(m) && Number(m[2]) === si && Number(m[3]) <= OLDER_NEAR;
  };
  // A list on its way somewhere (to its newest turn as it opens, to a turn after a page came)
  // is not at the row its top shows yet.
  const top = !p.toBottom && !p.scrollTo && near(p.topKey);
  return top || (!p.follow && near(p.sel)) ? { limit: WIN_PAGE } : null;
}
// How many of the oldest turns held of s the window lets go of now (budget.js cutHead), 0 for
// none: every pane on it is a Chat following the newest turn with the end of its list on
// screen and no search, nothing reaches back, no page is out, and more than WIN_KEEP and a
// page are held. They come back as the reader reaches them, so only a session that can page.
export function letGo(s, caps, pane = null) {
  if (!s?.srv || !s.loaded || !s.cursor || s.endTail || !endOk(caps)) return 0;
  const extra = s.turns.length - WIN_KEEP;
  if (extra <= WIN_PAGE) return 0;
  const w = WIN.get(s);
  if (w?.out || w?.floor) return 0;
  for (const p of panesOn(s, pane)) {
    if (p.traj || (p.mem && p.mem.kind !== "chat")) return 0;
    if (p.current() !== s || !p.follow || p.bottomShown === false || p.query || p.view === "pinned") return 0;
  }
  return extra;
}
// Lets go of them: how many went (the caller moves the panes' keys, as after a trim).
export const letGoNow = (s, k) => cutHead(s, k);

// How many of a search's matches (set: turn numbers of the whole session, search.js) are in
// turns before the ones held, and the newest of those, or 0.
export function olderHits(set, cut) {
  let n = 0;
  if (set && cut > 0) for (const x of set) if (x <= cut) n++;
  return n;
}
export function olderHit(set, cut) {
  let best = 0;
  if (set && cut > 0) for (const x of set) if (x <= cut && x > best) best = x;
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
    return `Showing the newest ${s.turns.length === 1 ? "turn" : `${num(s.turns.length)} turns`} while the rest of this session is read${pct == null ? "" : ` (${pct}%)`}`;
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
// The words after a total that covers only the turns held: " in the newest 200 turns".
export function shownNote(s) {
  if (!s || s.endTail) return s?.endTail ? " so far" : "";
  const t = tailOf(s);
  return t ? ` in the newest ${num(t.shown)} turns` : "";
}

// ---- the pane's part (main.js pullEnd, olderCheck, olderNow), kept here for main.js's size ----
// p is the pane. Of its own it gives: endIo(s, cx) (io above), endOpts(s) ({ caps, room, all }
// for olderPlan), say, trimmedAll, heldBytes, restart, read, goPin, pinnedList and findTurn.

// A session with nothing read yet, in a Chat, on a server whose turns can be asked before a
// number: its newest page first (openAtEnd), and the read goes on from its cursor. While the
// server has not read the file whole, the pane shows the tail it sent and asks again
// (readAgain). A session that held a window and started over (main.js restart: back) opens
// with as many turns as it held, its panes' keys moved to the new numbers. Anything else (an
// older server, a refusal, nothing to show in time, a pane that looks at every turn) is the
// whole pull. null: the read stopped. "tail": a tail is shown. true: the page is in. false:
// the whole pull. io: makes the read's io, asked for only when the end is.
export async function paneOpen(p, s, caps, io) {
  if (s.cursor || s.srvKeep || !(s.endTail || (!s.turns.length && !droppedOf(s)))) return false;
  if ((p.mem && p.mem.kind !== "chat") || p.traj || !endOk(caps)) return false;
  const w = winOf(s);
  const got = await openAtEnd(s, io(), w.back ? Math.min(WIN_BULK, Math.max(WIN_PAGE, w.back)) : WIN_PAGE, w.back != null ? 0 : null);
  if (got === null) return null;
  if (got === "tail") { p.readAgain = true; return "tail"; }
  delete winOf(s).back;
  if (got === "page") return true;
  // The tail it showed is not what a pull from the top goes on from.
  if (s.endTail || s.turns.length) p.restart(s, true);
  return false;
}
// Asks for the page before what the pane holds of its session when one is wanted (olderPlan:
// the reader is near the oldest turn held, reaches for a turn before it, or every turn is
// wanted), one request at a time for the session. With none wanted, the turns far from the
// view are let go once every reader is back at the newest (letGo). A page that fails leaves
// the turns held as they are and is asked for again after a pause; the session is read at once
// meanwhile, which says what the page could not (a server that is another one, a machine that
// is not reached).
export function paneCheck(p, cx) {
  const s = p.current();
  if (!s?.srv || p.resting || p.forgotten || !s.loaded) return;
  const o = p.endOpts(s);
  const plan = droppedOf(s) ? olderPlan(p, s, o) : null;
  if (plan?.stop) { unreach(s); p.say(`#${plan.stop} is older than this window can hold`, "circle-x", cx, 4000); return; }
  if (!plan) {
    const k = o.all ? 0 : cutHead(s, letGo(s, o.caps, p));
    if (k) { p.trimmedAll(s, k); for (const x of panesOn(s, p)) if (x.mem) x.mem.bytes = x.heldBytes(); }
    return;
  }
  cx.spawn(async (cx) => {
    const { got, pause, land } = await pageOlder(s, p.endIo(s, cx), plan.limit, p.olderWait);
    if (p.forgotten) return;
    // A server that does not answer a page before a number after all: the whole session.
    if (got === "off" && p.sessions.includes(s)) p.restart(s, true);
    if ((got === "off" || got === "failed") && p.current() === s) p.read(cx);
    if (land && p.current() === s) paneLand(p, s, land, cx);
    if (!p.resting) cx.notify();
    // The draw after the pause asks again, with no key pressed.
    if (!pause) return;
    await cx.sleep(pause);
    if (!p.forgotten && !p.resting) cx.notify();
  });
}
// Whether paneCheck has something to do for s now: a page to ask for, or turns to let go.
export function paneDue(p, s) {
  if (p.resting || !s.loaded) return false;
  const o = p.endOpts(s);
  return Boolean((droppedOf(s) && olderPlan(p, s, o)) || (!o.all && letGo(s, o.caps, p)));
}
// The turn the pane reached back for is held (reach): a pin is gone to as its key goes, any
// other turn is selected and shown.
function paneLand(p, s, land, cx) {
  if (land.pin) {
    const i = p.pinnedList().findIndex((x) => x.pin === land.pin);
    if (i >= 0) p.goPin(i, cx);
    return;
  }
  const si = p.sessions.indexOf(s);
  const key = `${si}:${land.n - droppedOf(s)}`;
  if (si < 0 || !p.findTurn(key)) return;
  Object.assign(p, { sel: key, follow: false, toBottom: false, scrollTo: { key, how: "center", flash: true } });
}
