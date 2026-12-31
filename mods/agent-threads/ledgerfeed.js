// agent-threads: the Inspector's rows for the turns a pane does not hold. A session read through
// a session server is held by its end (endwin.js): the newest turns, with the ones before them
// counted and not held. The Inspector lists every turn of the session, so it used to bring every
// turn before into the pane. Here it gets the rows of those turns from the server instead (the
// ledger op, which makes them with core/ledger.js as the pane does), and the pane goes on making
// the rows of the turns it holds. The turns stay out of the pane; only their rows come.
// No Herdr imports and no timers: main.js gives a pull what it needs as io, and asks here what
// to do (feedWants, feedList). Tested under bun (test/ledgerfeed.test.js).
//
// io: ask(op, fields) sends one request for the session and resolves to its ok, or throws (an
// error reply has a code). live() is whether the pane still shows the session. sleep(ms) waits.
// pane: the pane that asks, whose work ends when it closes (oneout.js).
// far: the server is on another machine, so the first pages are kept small (FEED_FIRST).
// senders: the pane's sender rules as the settings file has them, which the server marks the
// turns by before it makes the rows (open { senders }), or null to send none.
// fmtCount: Herdr's own toLocaleString puts no commas in a number.
import { fmtCount } from "./core/turns.js";
import { addTotals, dropLast, newTotals } from "./core/ledger.js";
import { ROWS_MAX, copyBytes, droppedOf, keepRows, rowBytes } from "./budget.js";
import { goOut, isOut } from "./oneout.js";
import { parseSeq } from "./server/protocol.js";

// How many rows a page asks for (the server's most; a page also ends at the reply's bytes), how
// long a request waits for the server's read, how many times in a row a page is asked for again
// while the server still makes the rows, the pause between two of those, and the pauses after a
// pull that failed (the last one from then on).
export const FEED_PAGE = 5000;
// A page after pulls that Herdr stopped has half the rows for each of them, FEED_HALVES times at most.
// After FEED_ANEW of them in a row the rows here go: with none, each page is kept as it comes, and
// not all of them at once at the end of the pull.
export const FEED_HALVES = 4;
export const FEED_ANEW = 3;
// The most bytes each of a pull's first pages takes from another machine, in order; the later
// ones take what a reply holds (1 MiB). Over a slow link a full page takes seconds, and the
// newest rows the pane lacks are in the first: a page starts at the newest turn, so one of 64 KiB
// can hold only turns the pane has.
export const FEED_FIRST = Object.freeze([262144, 524288]);
export const FEED_WAIT_MS = 2000;
export const FEED_TRIES = 60;
export const FEED_AGAIN_MS = 100;
export const FEED_PAUSE = Object.freeze([1000, 5000, 30000]);
// After this many pulls in a row that failed, the server's rows are given up for (feedOff).
export const FEED_FAILS = 3;
// How much more room than when rows went for lack of it before the older ones are asked for again.
// Room for the most a session's rows may take (ROWS_MAX) is enough too, when it is FEED_LAST more:
// a list cut near that most has no FEED_MORE to wait for, and one cut at it is not asked for again.
export const FEED_MORE = 8 * 1024 * 1024;
export const FEED_LAST = 1024 * 1024;
// The revision of ledger a server needs (server/protocol.js capabilities).
export const FEED_REV = 1;

// The servers whose ledger a pull found it cannot use, by the capabilities object of their
// hello: a new hello is a new object, and is asked again.
const OFF = new WeakSet();
// Whether a server with these capabilities gives the rows: it has the ledger op.
export const feedOk = (caps) => Boolean(caps) && typeof caps === "object" && (caps.ledger?.rev ?? 0) >= FEED_REV && !OFF.has(caps);
export function feedOff(caps) { if (caps && typeof caps === "object") OFF.add(caps); }

// A session's rows from its server, kept here and not on the session. groups: turn number (the
// whole session's) to { n, head, steps, bytes, made }, the server's own rows; made: the rows of
// each place among a pane's sessions that listed them (make: the first has the group's own, the
// others copies), or null. lo and hi: every turn from lo to hi has its rows here (0 and 0 for none). redo:
// the lowest turn whose rows may have changed since (0 for none); they stay shown until a pull brings them again. out: a pull is under way,
// its last sign (sign), unless it is lost (oneout.js); lost and again: how many were lost, and how many in a row.
// loose: up to this turn, rows above hi may still be here (tidy, stopped in the middle).
// fails and wait: the pause after one that failed. gen: the server run the rows are of. sent:
// the sender rules the server was last given. ver: counts every change, for a pane's memo.
// bytes: the rows' estimate (budget.js rowBytes), which the window's memory budget counts. cap: the
// lowest turn whose rows are listed, with the ones before it left out for lack of room (0 for
// none left out), and capRoom: how many bytes there were for the rows then.
// lists: the rows as a place lists them (feedList), until one of them changes.
// subs: the turns with a subagent's row that has no end yet (a late notice changes it).
const FEEDS = new WeakMap();
const clock = () => globalThis.performance?.now?.() ?? Date.now();
// Turns by number: an object, not a Map. In Herdr's script engine a Map finds a number the slower
// the more it holds (16 us with 1,300, 24 us with 2,000; an object takes under 1 us), so a draw
// that looked up every turn ran past the 50 ms Herdr gives it, and so did each one after it.
const byTurn = () => Object.create(null);
const fresh = () => ({ groups: byTurn(), lo: 0, hi: 0, loose: 0, redo: 0, late: 0, out: false, sign: null, lost: 0, again: 0, fails: 0, wait: 0, gen: null, sent: null, ver: 0, bytes: 0, cap: 0, capRoom: 0, subs: new Set(), agentVer: null, lists: new Map() });
export function feedOf(s) {
  let f = FEEDS.get(s);
  if (!f) {
    f = fresh();
    FEEDS.set(s, f);
    keepRows(s, { bytes: () => f.bytes, fit: (max) => fit(f, max), clear: () => feedReset(s) });
  }
  return f;
}
function put(f, n, g) {
  f.bytes += g.bytes - (f.groups[n]?.bytes ?? 0);
  f.groups[n] = g;
  cutLists(f, n);
}
function drop(f, n) {
  f.bytes -= f.groups[n]?.bytes ?? 0;
  delete f.groups[n];
  f.subs.delete(n);
  cutLists(f, n);
}
// The rows of turn n and later leave the lists made so far (feedList), which go on from there: when
// turns come into the pane or go from it, only the rows of those turns are listed anew, so the
// row the reader has stays listed.
function cutLists(f, n) {
  for (const [si, l] of f.lists) {
    if (n >= l.n) continue;
    if (n <= l.lo || l.busy) { f.lists.delete(si); continue; }
    l.busy = true;
    while (l.n > n) {
      l.rows.length -= 1 + l.totals.heads[l.totals.heads.length - 1].steps.length;
      dropLast(l.totals);
      l.n--;
    }
    l.busy = false;
  }
}
// Lets go of the oldest turns' rows until the rest are at most max bytes: the list starts at the
// first turn left (cap).
function fit(f, max) {
  if (f.bytes <= max || !f.lo) return;
  while (f.lo <= f.hi && f.bytes > max) drop(f, f.lo++);
  f.cap = f.lo;
  f.capRoom = max;
  if (f.lo > f.hi) { f.lo = 0; f.hi = 0; f.redo = 0; }
  if (f.redo) f.redo = Math.max(f.redo, f.lo);
  f.ver++;
}
// The session started over (its file was replaced, or its server): its rows are another's.
export function feedReset(s) {
  const f = FEEDS.get(s);
  if (!f) return;
  const { out, sign, lost, again, ver } = f;
  Object.assign(f, fresh(), { out, sign, lost, again, ver: ver + 1, stop: out });
}

// The session's server is another one, on the same file: the rows here stay shown until a pull
// from it brings every one again. A pull still out was the old server's, and stops.
export function feedAgain(s) {
  const f = FEEDS.get(s);
  if (!f) return;
  if (f.out) f.stop = true;
  Object.assign(f, { gen: null, sent: null, fails: 0, wait: 0, redo: f.hi ? f.lo : 0 });
}

// ---- keys ----
// A row of a turn the pane does not hold is named by the whole session's number, which no trim
// and no page moves: "old:<session>:<number>" for a heading, "old:<session>:<number>:<i>" for a
// step. (A held turn's rows are "<session>:<n>" and "tr:<session>:<n>:<i>", n counted from the
// oldest turn held, core/ledger.js.) budget.js shiftKey and endwin.js leave "old:" keys alone.
const OLD = /^old:(\d+):(\d+)(?::(.+))?$/;
export const isOld = (key) => typeof key === "string" && key.startsWith("old:");
// { si, n, i } of an old key (i: the step's place, undefined for a heading), or null.
export function oldParts(key) {
  const m = typeof key === "string" ? OLD.exec(key) : null;
  return m ? { si: Number(m[1]), n: Number(m[2]), i: m[3] } : null;
}
export const oldKey = (si, n, i) => (i == null ? `old:${si}:${n}` : `old:${si}:${n}:${i}`);
// The heading's key of an old row's turn.
export function oldTurn(key) {
  const p = oldParts(key);
  return p ? oldKey(p.si, p.n) : null;
}
// The server's key for a row ("0:<n>", "tr:0:<n>:<i>"), or another place's old key, as this pane's
// old key in session si.
function fromWireKey(key, si) {
  const old = oldParts(key);
  if (old) return oldKey(si, old.n, old.i);
  const p = String(key).split(":");
  if (p[0] === "tr") return oldKey(si, Number(p[2]), p.slice(3).join(":"));
  return oldKey(si, Number(p[1]));
}
// A key after the turns held changed: an old key whose turn is held now (cut: the turns before
// the ones held) becomes that turn's own key, and any other key is as it was.
export function heldKey(key, cut) {
  const p = oldParts(key);
  if (!p || p.n <= cut) return key;
  return p.i == null ? `${p.si}:${p.n - cut}` : `tr:${p.si}:${p.n - cut}:${p.i}`;
}
// A held turn's key before k turns go from the front of session si (before: how many were not
// held until now): the old key of a turn that goes, and any other key as it was.
export function goneKey(key, si, k, before) {
  if (typeof key !== "string" || isOld(key)) return key;
  const p = key.split(":");
  const step = p[0] === "tr";
  const at = step ? 1 : 0;
  if (!/^\d+$/.test(p[at] ?? "") || !/^\d+$/.test(p[at + 1] ?? "") || (!step && p.length !== 2) || Number(p[at]) !== si) return key;
  const n = Number(p[at + 1]);
  if (n > k) return key;
  return step ? oldKey(si, n + before, p.slice(3).join(":")) : oldKey(si, n + before);
}

// ---- what is held ----
// Rows past the turns not held are the pane's own to make: the ones kept here for turns that
// are held now are let go, except the newest `ahead` of them, which a pane keeps for the turns
// it is about to let go (endwin.js letGo).
function tidy(f, cut) {
  // Turns before the first one listed are held now: the list starts with them.
  if (f.cap > cut + 1) { f.cap = cut + 1; f.ver++; }
  const to = Math.max(f.hi, f.loose);
  if (to <= cut) return;
  // What is here is said first: Herdr may stop the loop. The next call goes on with it.
  f.loose = to;
  if (f.hi > cut) {
    f.hi = cut;
    if (f.hi < f.lo) { f.lo = 0; f.hi = 0; }
    if (f.redo > f.hi) f.redo = 0;
    f.ver++;
  }
  for (let n = cut + 1; n <= to; n++) drop(f, n);
  f.loose = 0;
}
// Turns before the ones held of s came into the pane: their rows here are let go, since a
// change to a turn the pane holds is not told here (feedStale).
export function feedTidy(s) {
  const f = FEEDS.get(s);
  if (f) tidy(f, droppedOf(s));
}
// Whether the rows of every turn before the ones held of s are here (cut of them), but for the
// ones left out for lack of room (feedLeft).
export function feedReady(s, cut = droppedOf(s)) {
  const f = FEEDS.get(s);
  return cut <= 0 || Boolean(f && (f.cap > cut || (f.lo === (f.cap || 1) && f.hi >= cut)));
}
// The rows of turn n (its number in the whole session) as the server gave them, for a pane that takes
// the turn in (ledgerkeep.js): null when they are not here, may have changed since, or can change
// yet (a subagent's end comes late).
export function feedGroup(s, n) {
  const f = FEEDS.get(s);
  const g = n <= f?.hi ? f.groups[n] : null;
  return g?.head && !(f.redo && n >= f.redo) && !(f.late && n >= f.late) && !f.subs.has(n) && !g.steps.some((r) => r.sub) ? g : null;
}
// How many of the oldest turns of s are not listed, for lack of room in the window's budget.
export function feedLeft(s, cut = droppedOf(s)) {
  const f = FEEDS.get(s);
  return f?.cap ? Math.max(0, Math.min(f.cap - 1, cut)) : 0;
}
// The line over a list of n turns that leaves out the `left` before them.
export const feedNote = (n, left) => `Listing the newest ${fmtCount(n)} of ${fmtCount(n + left)} turns. The older ones do not fit in the memory the Inspector may use`;
// key, or, where it is a row of a turn left out of the list of s (a pane's session si), the
// heading of the first turn listed.
export function feedKept(s, si, key) {
  const p = oldParts(key);
  const f = FEEDS.get(s);
  if (!p || p.si !== si || !f || p.n >= f.cap) return key;
  return f.lo && f.lo <= droppedOf(s) ? oldKey(si, f.lo) : `${si}:1`;
}
// Whether there is room again for rows left out.
function roomAgain(f, room) {
  if (f.cap <= 1) return false;
  const now = room();
  return now >= f.capRoom + FEED_MORE || (now >= ROWS_MAX && now >= f.capRoom + FEED_LAST);
}
// What a pane's memo of the rows depends on.
export function feedStamp(s) {
  const f = FEEDS.get(s);
  return f ? `${f.ver}.${f.lo}.${f.hi}` : "-";
}
// Whether a pull is wanted now for s: it is read through a server to its end, turns before the
// ones held are not here or may have changed, none is under way, and no pause holds. upto: the
// highest turn wanted (the turns not held, and the ones a pane is about to let go). room(): how
// many bytes the rows of s may take now (budget.js rowsRoom).
export function feedWants(s, caps, upto = droppedOf(s), room = () => 0) {
  if (!s?.srv || !s.loaded || !s.cursor || s.endTail || !feedOk(caps) || upto <= 0) return false;
  const f = feedOf(s);
  if (isOut(f) || f.wait > Date.now()) return false;
  // out here is a pull that was lost: a turn that changed meanwhile is still to be asked for again.
  return !feedReady(s, upto) || f.redo > 0 || (f.out && f.late > 0) || roomAgain(f, room);
}
// Turn n of the whole session changed (the server sent it again): its rows and the later turns'
// here are asked for again. Shown as they are until then. While a pull is out the turn is noted
// too (late), whether its rows are here yet or not: the pull may bring them as they were before
// the change, and when it ends they are asked for again (feedPull).
export function feedStale(s, n) {
  const f = FEEDS.get(s);
  if (!f || !Number.isInteger(n) || n < 1) return;
  if (f.out) f.late = f.late ? Math.min(f.late, n) : n;
  if (!f.hi || n > f.hi) return;
  f.redo = f.redo ? Math.min(f.redo, n) : Math.max(n, f.lo);
}
// The session's subagent records changed (a launch, a notice): a row here that still waits for
// its subagent's end is asked for again, with the turns after it.
export function feedAgents(s) {
  const f = FEEDS.get(s);
  // Not while a pull is out: its rows may be from before the change, and the rows that wait for
  // a subagent are known only once they are in. The pull's end leaves the change to be seen.
  if (!f || isOut(f) || f.agentVer === (s.agentVer ?? 0)) return;
  f.agentVer = s.agentVer ?? 0;
  let low = 0;
  for (const n of f.subs) if (!low || n < low) low = n;
  if (low) feedStale(s, low);
}

// ---- the rows, for a pane ----
// A subagent's row with no end yet (core/ledger.js ledgerTurn): its state may still change.
const waits = (r) => Boolean(r.sub) && (r.open === true || r.noResult === true || r.sub.state === "running" || r.sub.state === "async_launched");
// One turn's rows as the pane lists them in session si: the server's fields, under old keys,
// with no turn (it is not held), no: the turn's number, and the heading's steps.
// The first place to list them takes the server's own rows, changed in place, so each is held once;
// another place gets copies, which count in the estimate of f.
function make(f, g, si, first) {
  const row = (w) => Object.assign(first ? w : { ...w }, { key: fromWireKey(w.key, si), si, n: g.n, no: g.n, old: true });
  const steps = g.steps.map(row);
  const head = row(g.head);
  head.steps = steps;
  head.failKeys = (g.head.failKeys ?? []).map((k) => fromWireKey(k, si));
  head.userKeys = (g.head.userKeys ?? []).map((k) => fromWireKey(k, si));
  if (first) g.steps = steps;
  else {
    const more = steps.reduce((n, r) => n + copyBytes(r), copyBytes(head));
    g.bytes += more;
    f.bytes += more;
  }
  return { head, steps };
}
// The rows of the turns before the ones held of s, oldest first (each heading, then its steps),
// for a pane that has s at place si: { rows, totals (core/ledger.js), ready, done }. ready: they
// are all here; else rows has the ones here so far, down from the newest. A turn's rows are the
// same objects from one call to the next until the server sends them again. until: when to stop
// (clock), a turn at least each call; not done, the next call goes on from there, so a
// long session's list takes a few draws and not one longer than Herdr gives a draw. The list is
// kept, so a running turn's next change does not make it again. Its rows are not to be changed.
export function feedList(s, si, until = Infinity, cut = droppedOf(s)) {
  const f = FEEDS.get(s);
  const ready = feedReady(s, cut);
  const none = { rows: [], totals: newTotals(), ready, done: true };
  if (cut <= 0 || !f || !(ready || (f.lo > 0 && f.hi >= cut))) return none;
  const lo = ready ? f.cap || 1 : f.lo;
  let l = f.lists.get(si);
  // busy: Herdr stopped the draw in the middle of a turn, so the list may have half of it.
  if (!l || l.lo !== lo || l.n > cut + 1 || l.busy) f.lists.set(si, l = { lo, n: lo, rows: [], totals: newTotals(), busy: false });
  l.busy = true;
  while (l.n <= cut) {
    const g = f.groups[l.n];
    if (!g) { f.lists.delete(si); return { ...none, ready: false }; }
    const by = (g.made ??= new Map());
    let m = by.get(si);
    if (!m) { m = make(f, g, si, by.size === 0); by.set(si, m); }
    l.rows.push(m.head);
    for (const r of m.steps) l.rows.push(r);
    addTotals(l.totals, m.head);
    l.n++;
    if (l.n <= cut && clock() > until) break;
  }
  l.busy = false;
  return { rows: l.rows, totals: l.totals, ready, done: l.n > cut };
}
// Whether heading h (one feedList gave) is still the one listed for its turn.
export function feedHas(s, h) {
  const f = FEEDS.get(s);
  return Boolean(h?.old && f?.groups[h.no]?.made?.get(h.si)?.head === h);
}
// How far a pull has come, for a line that says so: { have, of } turns, or null with none wanted.
export function feedProgress(s, cut = droppedOf(s)) {
  const f = FEEDS.get(s);
  if (cut <= 0 || feedReady(s, cut)) return null;
  const have = f && f.hi >= cut && f.lo > 0 ? cut - f.lo + 1 : 0;
  return { have, of: cut };
}

// ---- the pull ----
// Puts the rows of one reply's page (the list's order, oldest first) into turns: got is turn
// number to { n, head, steps }, filled newest page first, so a turn cut by a page's end has its
// later steps already and gets the earlier ones before them.
function take(got, rows) {
  const cut = [];
  for (const w of rows) {
    const n = w?.n;
    if (!Number.isInteger(n) || n < 1 || w.big || (w.kind !== "trh" && w.kind !== "tr")) return false;
    const g = (got[n] ??= { n, head: null, steps: [], first: null, bytes: 0, made: null });
    g.bytes += rowBytes(w);
    if (w.kind === "trh") g.head = w;
    else {
      if (!g.first) { g.first = []; cut.push(g); }
      g.first.push(w);
    }
  }
  for (const g of cut) { g.steps = g.first.concat(g.steps); g.first = null; }
  return true;
}
// One pull: asks the server for the rows from the newest back to the first turn that is wanted
// (the lowest that may have changed, or the one after the newest held here), and keeps the rows
// of the turns up to `upto`. The pages come newest first, and each is kept as it comes when it
// joins the rows already here, so a long session's list fills from its end. Once the rows take
// what the window has for them (io.room, budget.js makeRoom), the oldest go and no more are asked
// for: the list has the newest turns that fit, and that is "ok" too. Resolves to "ok",
// "stop" (the pane went, or the session started over), "later" (the server has not read the
// session, or still makes the rows: asked again after a pause), "failed" (an error: a pause) or
// "off" (this server's rows cannot be used: the pane brings the turns as before).
export async function feedPull(s, pane, upto = droppedOf(s)) {
  const f = feedOf(s);
  if (isOut(f)) return "busy";
  // The one before was lost.
  if (f.out) settle(f);
  const { again } = f;
  const { io, end } = goOut(f, pane, ["ask", "sleep"]);
  const size = FEED_PAGE >> Math.min(f.lost, FEED_HALVES);
  if (f.again === FEED_ANEW && again < FEED_ANEW) feedReset(s);
  f.stop = false;
  // The subagent records as they are before the first row is asked for: a change during the
  // pull is one its rows may not have (feedAgents sees it after).
  const agents = s.agentVer ?? 0;
  const room = io.room ?? (() => Infinity);
  const live = () => io.live() && !f.stop && FEEDS.get(s) === f;
  const fail = (what) => {
    f.fails++;
    f.wait = Date.now() + FEED_PAUSE[Math.min(f.fails, FEED_PAUSE.length) - 1];
    return what;
  };
  try {
    tidy(f, Math.max(upto, droppedOf(s)));
    // The server marks the turns by the pane's sender rules before it makes their rows: a row
    // says whose message a prompt is, as the pane's own rows do.
    const sig = io.senders ? JSON.stringify(io.senders) : null;
    if (sig != null && f.sent !== sig) {
      await io.ask("open", { senders: io.senders, wait_ms: FEED_WAIT_MS });
      if (!live()) return "stop";
      f.sent = sig;
    }
    // Room again for the rows left out: the list is asked for whole.
    if (roomAgain(f, room)) f.cap = 0;
    const redo = f.redo;
    // The lowest turn this pull must reach: every turn from it to upto comes again. Turn 1 when
    // the rows here do not start at it (a pull that failed after its first pages): the turns
    // before them are still to come.
    const floor = f.hi && f.lo === (f.cap || 1) ? Math.min(redo || f.hi + 1, f.hi + 1) : 1;
    // The same once rows here have gone since (feedTidy, as the pane took their turns back):
    // the turn after the newest still here, so no turn between is left without rows.
    // Never a turn left out for lack of room.
    const lowest = () => Math.max(Math.min(floor, f.hi + 1), f.cap);
    const got = byTurn();
    let next = null;
    let tries = 0;
    let top = 0;
    let page = 0;
    for (;;) {
      const max = io.far ? FEED_FIRST[page] : null;
      const r = await io.ask("ledger", { going: false, limit: size, wait_ms: FEED_WAIT_MS, ...(max ? { max } : {}), ...(next ? { next } : {}) });
      if (!live()) return "stop";
      if (!r || r.lv == null || !Array.isArray(r.rows)) { feedOff(io.caps); return "off"; }
      const gen = parseSeq(r.seq)?.gen ?? null;
      if (f.gen && gen !== f.gen && (f.hi || next)) { feedReset(s); f.stop = false; return fail("later"); }
      f.gen = gen;
      // Not read to its end there, or the rows still being made: asked again, a few times.
      if (r.partial || r.loaded !== true) {
        if (r.loaded !== true || ++tries > FEED_TRIES) return fail("later");
        next = r.next ?? next;
        await io.sleep(FEED_AGAIN_MS);
        if (!live()) return "stop";
        continue;
      }
      tries = 0;
      // A row too large for a small page: that page again, and the later ones, at full size.
      if (max && r.rows.some((w) => w?.big)) { page = FEED_FIRST.length; continue; }
      page++;
      if (!take(got, r.rows)) { feedOff(io.caps); return "off"; }
      next = r.next ?? null;
      // The turns whose rows are whole now: every one with its heading, down from the newest.
      let low = Infinity;
      for (const g of Object.values(got)) { if (g.n > top) top = g.n; if (g.head && g.n < low) low = g.n; }
      if (low === Infinity) { if (!next) break; continue; }
      const cut = Math.max(upto, droppedOf(s));
      // Pages that do not join what is here yet and fill the room alone: the older rows go.
      if (f.hi && low > f.hi + 1) {
        let n = 0;
        for (const g of Object.values(got)) n += g.bytes;
        if (n > room()) fit(f, 0);
      }
      // This page joins what is here (or nothing is here): kept now, so the list has it.
      if (!f.hi || low <= f.hi + 1) {
        // From the lowest turn wanted on: the rows of the turns before it stay the ones they are.
        const from = Math.max(low, lowest());
        for (let n = from; n <= Math.min(top, cut); n++) {
          const g = got[n];
          if (!g?.head) { feedOff(io.caps); return "off"; }
          put(f, n, g);
          if (g.steps.some(waits)) f.subs.add(n); else f.subs.delete(n);
        }
        const hi = Math.min(top, cut);
        if (hi >= from) {
          f.lo = f.lo ? Math.min(f.lo, from) : from;
          f.hi = Math.max(f.hi, hi);
          f.ver++;
          fit(f, room());
          io.tick?.();
        }
        for (const g of Object.values(got)) if (g.n >= low) delete got[g.n];
        top = low - 1;
      }
      if (!next || low <= lowest()) break;
    }
    // The first row of the list came and turn 1 did not: not the list this pane can join.
    if (!next && f.hi && f.lo !== (f.cap || 1) && floor === 1) { feedReset(s); f.stop = false; feedOff(io.caps); return "off"; }
    f.redo = 0;
    f.fails = 0;
    f.wait = 0;
    f.agentVer ??= agents;
    return "ok";
  } catch (e) {
    if (!live()) return "stop";
    // A next token from before the session was read again, or another server's: from the top.
    if (e?.code === "bad_cursor") { feedReset(s); f.stop = false; return fail("later"); }
    // The server does not take the request (an op or a field it lacks, rules it refuses).
    if (e?.code === "bad_request" || e?.code === "unknown_op" || e?.code === "bad_version" || e?.code === "unsupported") { feedOff(io.caps); return "off"; }
    return fail("failed");
  } finally {
    if (end()) settle(f);
  }
}
// A turn marked changed while a pull was out (feedStale): its rows here may be the ones from
// before the change, so it and the turns after it are asked for again.
function settle(f) {
  if (f.late && f.late <= f.hi) { const n = Math.max(f.late, f.lo); f.redo = f.redo ? Math.min(f.redo, n) : n; }
  f.late = 0;
}
