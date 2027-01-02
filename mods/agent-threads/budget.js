// agent-threads: the window's memory guard, as data (no Herdr imports), tested under bun
// (test/budget.test.js). Herdr runs every mod of a window in one QuickJS VM of 256 MiB, every
// Threads pane included, and once it is full every pane and Herdr's own mods throw together
// (Null"null"). The VM gives a mod no memory figure, so each pane estimates what its sessions
// hold (measure), the panes of a window add theirs up in one registry on globalThis (one VM is
// one window, and module scope is not enough: a hot reload evaluates the mod again beside the
// old one), and past BUDGET a session keeps only its newest turns (trim) or a side pane reads
// nothing. The same registry lets one read run at a time (takeRead) and lets a new copy of the
// mod release what the copies it replaces still hold (releaseOlder).
import { carryIds, givenId, giveId, idFits, turnId } from "./core/ids.js";
import { allHeld, apartOf, setApart, turnBy } from "./core/held.js";
import { agentBy, hiddenBy, lessSums, turnSums } from "./core/turns.js";
import { harnessOfFile } from "./harness.js";
import { fileKey } from "./remote.js";

const MiB = 1024 * 1024;
// All Threads panes of a window together, in estimated VM bytes (sessionBytes). 256 MiB VM, less
// 13 MiB with no Threads pane (rig), less 24 MiB for one read in flight (a 4 MiB chunk: its
// 6 MiB of extractor output, the lines split from it and their events; one read at a time),
// leaves 219. QuickJS-NG collects cycles only when its heap passes 1.5 times what was live after
// the last collection (quickjs.c js_trigger_gc), and an allocation at the limit fails with no
// collection first, so live memory has to stay under 256 / 1.5 = 170 MiB for a collection to
// run before the limit: 170 - 13 - 24 = 133, and Herdr's own mods and other mods need room
// too. 144 fits the made-up 3,300-turn session (295 MB) in a Chat with a Pinned or a
// Trajectory pane (rig, Herdr 0.1.18: Chat 80 MiB, Pinned 46, Trajectory 50 over the 13), and
// turns the third pane away: 13 + 144 = 157 live, 236 at the collection line.
export const BUDGET = 144 * MiB;
// The largest extractor call while the window holds over half the budget (16 MiB otherwise).
export const TIGHT_CHUNK = 4 * MiB;
// A trim keeps the newest turns that fit in this share of the room, not all of it: a live
// session at the budget would otherwise trim on every chunk it writes, each time with a new
// build of every row (and of the Trajectory's), for a turn or two.
export const TRIM_TO = 0.85;
// What a pane holds for a session: its text once (twice the characters for a wide string),
// plus its fixed costs (objects, arrays, records) times the pane's weight: the Chat adds shapes
// and rows, the Trajectory its ledger rows, the Pinned pane shapes of what it reads. From the rig
// rows above and measure() of the same made-up session (test/make-big.js real: 164 B of text and
// 3,534 B fixed a turn, 0.5 and 11.1 MiB at 3,300 turns): chat (80 - 0.5) / 11.1 = 7.15, pinned
// (46 - 0.5) / 11.1 = 4.1, trajectory (50 - 0.5) / 11.1 = 4.45. test/budget.test.js checks it.
export const PANE_WEIGHT = Object.freeze({ chat: 7.15, pinned: 4.1, trajectory: 4.45 });

// What QuickJS-NG spends past the characters: a string's header and malloc's, an object, a
// usage record, a step, a call.
const STR = 24;
const PER_TURN = 1200;
const PER_USAGE = 200;
const PER_STEP = 200;
const PER_CALL = 100;
const PER_INFO = 140;
// A string with a character above U+00FF is kept at two bytes a character.
const WIDE = /[^\x00-\xff]/;
const chars = (x) => (typeof x === "string" ? (WIDE.test(x) ? 2 * x.length : x.length) : 0);
const many = (a) => { let n = 0; if (Array.isArray(a)) for (const x of a) n += chars(x); return n; };
const count = (a) => (Array.isArray(a) ? a.length : 0);

// One turn's estimate, [text, fixed]: the bytes of its texts, and of everything else.
export function turnBytes(t) {
  let text = chars(t.prompt) + many(t.after) + chars(t.latest) + many(t.latestParts) + many(t.updates) + many(t.errors) + many(t.reasoning);
  let strings = 1 + count(t.after) + count(t.latestParts) + count(t.updates) + count(t.errors) + count(t.reasoning);
  let fixed = PER_TURN + (t.usage ? Object.keys(t.usage).length * PER_USAGE : 0);
  for (const st of t.steps ?? []) {
    fixed += PER_STEP;
    text += chars(st.t) + chars(st.r);
    if (st.k !== "group") continue;
    fixed += st.calls.length * PER_CALL;
    text += many(st.calls) + many(st.ids);
    strings += count(st.calls) + count(st.ids);
    if (st.info) for (const i of st.info) if (i) { fixed += PER_INFO; text += chars(i.in) + chars(i.o); }
  }
  return [text, fixed + strings * STR];
}

// Each turn's last estimate, [text, fixed, the turn's version then], and each session's:
// { text, fixed, dropped, gone }, where dropped is the turns trim() let go and gone their estimate.
const SIZES = new WeakMap();
const META = new WeakMap();
const meta = (s) => { let m = META.get(s); if (!m) META.set(s, (m = { text: 0, fixed: 0, dropped: 0, gone: [0, 0] })); return m; };
const clock = () => globalThis.performance?.now?.() ?? Date.now();

// Measures the turns that changed since their last measure (a turn takes the session's version
// when it changes, turns.js apply) and returns the session's estimate. With until (a time on
// performance.now's clock), it stops once past it, after one turn at least, and returns null;
// the next call goes on.
export function measure(s, until = Infinity) {
  const m = meta(s);
  let text = 0;
  let fixed = s.calls?.size ? s.calls.size * PER_INFO : 0;
  let done = 0;
  for (const t of allHeld(s.turns)) {
    let b = SIZES.get(t);
    if (!b || b[2] !== t.v) {
      if (done++ && until !== Infinity && clock() > until) return null;
      const [x, f] = turnBytes(t);
      SIZES.set(t, (b = [x, f, t.v]));
    }
    text += b[0];
    fixed += b[1];
  }
  m.text = text;
  m.fixed = fixed;
  return m;
}
const weigh = (text, fixed, w) => text + w * fixed;
export function sessionBytes(s, w) {
  const m = META.get(s);
  return (m ? weigh(m.text, m.fixed, w) : 0) + rowsOf(s);
}

// ---- the Inspector's rows of turns not held (ledgerfeed.js) ----
// A session's rows from its server are part of its estimate: counted once however many panes list
// them. A session's take at most ROWS_MAX, and a window's none past ROWS_ROOM of the budget, and they
// go before any turn does (shedRows): a turn is what the Chat shows, a row can be asked for again.
// The rows of a session no Inspector lists now (listsRows) stay for the next one to open while there
// is room, and are the first to go: they never keep another session's out (rowsRoom, makeRoom).
export const ROWS_MAX = BUDGET / 4;
export const ROWS_ROOM = 0.9;
// One row's estimate: the server's object, which is the pane's too (ledgerfeed.js make), with a
// slot a field and its texts. The sizes are set by what a stand-alone QuickJS-NG 0.19 allocates
// for made-up rows (1,149 and 937 B a row for two sorts, and 643 and 529 for a copy), room an object
// keeps to grow included; not measured in Herdr.
const PER_OBJ = 160;
const PER_SLOT = 32;
const inRow = (x) => {
  if (typeof x === "string") return STR + chars(x);
  if (!x || typeof x !== "object") return 0;
  let n = PER_OBJ;
  for (const k in x) n += PER_SLOT + inRow(x[k]);
  return n;
};
// ADDED: the fields the pane adds to it (no, old, a heading's steps), and the room they make it keep.
const ADDED = 4;
export function rowBytes(r) {
  let n = PER_OBJ + ADDED * PER_SLOT;
  for (const k in r) n += PER_SLOT + inRow(r[k]);
  return n;
}
// A copy of a row for a second place among the sessions: the object alone, as its texts and what
// is in it are the row's.
export const copyBytes = (r) => PER_OBJ + PER_SLOT * Object.keys(r).length;
// Each session's rows: { bytes(), fit(max) (the oldest go until the rest are at most max), clear() }.
const ROWS = new WeakMap();
export const keepRows = (s, rows) => { ROWS.set(s, rows); };
export const rowsOf = (s) => ROWS.get(s)?.bytes() ?? 0;
// The rows of every session of the window.
export function windowRows() {
  let n = 0;
  for (const r of windowState().shared?.values() ?? []) if (liveHolders(r).length) n += rowsOf(r.s);
  return n;
}
// Whether an Inspector is on the session of record r: one in a pane of its own, or a Chat showing it.
const listsRows = (r) => liveHolders(r).some((h) => h.kind === "trajectory" || Boolean(deref(h)?.traj));
// The records with rows no Inspector lists, but for the one of s.
const idleRows = (s = null) => [...(windowState().shared?.values() ?? [])].filter((r) => r.s !== s && rowsOf(r.s) > 0 && liveHolders(r).length && !listsRows(r));
// How many bytes the rows of s may take now, with what else the window holds.
export function rowsRoom(s) {
  const idle = idleRows(s).reduce((n, r) => n + rowsOf(r.s), 0);
  return Math.max(0, Math.min(ROWS_MAX, BUDGET * ROWS_ROOM - (windowBytes() - rowsOf(s) - idle)));
}
// The same for a pull that brings rows of s: where the window is past ROWS_ROOM, the rows no
// Inspector lists go first.
export function makeRoom(s) {
  dropIdle(() => windowBytes() - BUDGET * ROWS_ROOM, s);
  return rowsRoom(s);
}
// Lets go of the rows no Inspector lists, a session's whole at a time (one that opens on it asks for
// them again), while over() is above 0.
function dropIdle(over, s = null) {
  for (const r of idleRows(s)) {
    if (!(over() > 0)) return;
    ROWS.get(r.s).clear();
    for (const p of sharers(r.s)) p.rowsWent?.();
  }
}
// Lets go of rows until `over` bytes went or none are left, and has the panes that list them draw:
// the ones no Inspector lists, then the oldest of the session with the most (TRIM_TO of what may
// stay, so the next chunk does not ask again).
export function shedRows(over) {
  if (!(over > 0)) return;
  const all = windowRows();
  dropIdle(() => over - (all - windowRows()));
  over -= all - windowRows();
  const left = [...(windowState().shared?.values() ?? [])].filter((r) => rowsOf(r.s) > 0 && liveHolders(r).length).sort((a, b) => rowsOf(b.s) - rowsOf(a.s));
  for (const r of left) {
    if (!(over > 0)) return;
    const was = rowsOf(r.s);
    ROWS.get(r.s).fit(Math.max(0, was - over) * TRIM_TO);
    over -= was - rowsOf(r.s);
    for (const p of sharers(r.s)) p.rowsWent?.();
  }
}
// Whether `more` bytes fit in the window, once the rows that can make room for them went. With
// too few rows for that, none go.
export function fits(more) {
  const over = windowBytes() + more - BUDGET;
  if (over > 0 && windowRows() >= over) shedRows(over);
  return windowBytes() + more <= BUDGET;
}
// A session read again from the top (main.js restart) starts with no estimate.
export const forgetSize = (s) => { META.delete(s); setApart(s.turns, null); };

// What the loading state says of a session that its turns do not: the file's last write
// (mtime) and the newest prompt at its end (newest). The session's, not a pane's: the pane that
// reads it looks once, for every pane on it (main.js openPeek). by: the read that looked: one that
// was cut short (its pane closed) or failed is taken up by the next read. While the read goes on
// a look is made again (next), so a card that comes up late in a long read is not as old as the
// read's first chunk: LOOK_EVERY ms after the last, and never sooner than ten times what reading
// the file's end took, so on a slow connection the session itself is what is read. A read has one
// such read of the end out at a time (out: whose has not answered); one that never answers holds
// up its own read's looks, not the next read's. Weak, and nothing in it holds the session.
export const LOOK_EVERY = 10000;
const LOOKS = new WeakMap();
export const lookOf = (s) => LOOKS.get(s) ?? null;
export function openLook(s, by) {
  let k = LOOKS.get(s);
  if (!k) LOOKS.set(s, (k = { by: null, out: null, next: 0, peeked: false, mtime: null, newest: null }));
  if (by) { Object.assign(k, { by, again: false }); lookRest(k, 0); }
  return k;
}
// The look k answered, or came to nothing, after ms.
export function lookRest(k, ms) { k.next = clock() + Math.max(LOOK_EVERY, 10 * ms); }
export const dropLook = (s) => { LOOKS.delete(s); };
// The same file is read from the top again: what was found of it stays until the next look, which
// is due at once.
export function oldLook(s) {
  const k = LOOKS.get(s);
  if (k) k.again = true;
}
// Whether the read `by` is to look at s: nobody has, an earlier read's look came to nothing, or
// the last one is old.
export function lookDue(s, by) {
  const k = LOOKS.get(s);
  if (!k || k.again || (k.by !== by && !(k.peeked && k.mtime != null))) return true;
  return k.out !== by && clock() >= k.next;
}
// When the session started, in ms: its first timed turn's time, also once a trim let it go. A time
// that could not be read is NaN (turns.js), which is no time. A time only first seen (tsSeen,
// turns.js clockStart) is when the session started only on the session's own first turn. atStart:
// turns[0] is that turn, none before it having been let go.
const firstTime = (turns, atStart) => turns.find((t, i) => Number.isFinite(t.ts) && (!t.tsSeen || (atStart && !i)))?.ts ?? null;
export const startOf = (s) => META.get(s)?.start ?? firstTime(s.turns, !droppedOf(s));

// Turns that only got a new number (growHead gives every turn held one): the version that gave it,
// and the one the turn's content has had since before.
const MOVED = new WeakMap();
// The version of a turn's content: t.v, but for a turn that only got a new number since.
export const contentOf = (t) => { const m = MOVED.get(t); return m && m.v === t.v ? m.was : t.v; };

// Lets go of the oldest turns until the session is at most bytes at weight w, keeping at least
// the newest turn; the rest are numbered again from 1, so turns[n - 1] stays the turn numbered
// n. The turns beside the run go first: they can be asked for again, and the run is what a Chat
// shows. Returns how many of the run went.
// OpenCode's turns past the last settled one come again with each read by the pane itself (turns.js
// rewindTail), so one let go would be counted twice: they stay, and a session nearly all unsettled
// is trimmed less, or not at all. It is asked once a chunk and nothing is built again for a 0.
export function trim(s, bytes, w) {
  const m = meta(s);
  for (const t of [...(apartOf(s.turns)?.values() ?? [])]) if (weigh(m.text, m.fixed, w) > bytes) dropApart(s, (x) => x === t);
  const most = Math.min(s.turns.length - 1, harnessOfFile(s.file) === "opencode" && !s.srv ? s.settled ?? 0 : Infinity);
  if (most < 1 || weigh(m.text, m.fixed, w) <= bytes) return 0;
  let k = 0;
  let text = m.text;
  let fixed = m.fixed;
  const calls = callsBy(s);
  while (k < most && weigh(text, fixed, w) > bytes) {
    const t = s.turns[k++];
    const b = SIZES.get(t) ?? [0, 0];
    text -= b[0];
    fixed -= b[1] + (calls.get(t) ?? 0) * PER_INFO;
  }
  return cutHead(s, k);
}
// The calls still waiting for their output are counted for the session (measure): each turn's
// go with it.
function callsBy(s) {
  const calls = new Map();
  if (s.calls) for (const c of s.calls.values()) if (c.turn) calls.set(c.turn, (calls.get(c.turn) ?? 0) + 1);
  return calls;
}
// Lets go of the k oldest turns (trim's part once it has chosen k, and a window that lets go of
// turns far from the view, endwin.js), keeping at least the newest turn. Those of them in keep
// (a set of turns) stay, beside the run. Returns how many left the run.
export function cutHead(s, k, keep = null) {
  const m = meta(s);
  k = Math.min(Math.max(0, Math.floor(k)), s.turns.length - 1);
  if (k < 1) return 0;
  if (m.step) mendHead(s);
  const calls = callsBy(s);
  let text = m.text;
  let fixed = m.fixed;
  for (let i = 0; i < k; i++) {
    const t = s.turns[i];
    if (keep?.has(t)) continue;
    const b = SIZES.get(t) ?? [0, 0];
    text -= b[0];
    fixed -= b[1] + (calls.get(t) ?? 0) * PER_INFO;
  }
  const stay = keep ? s.turns.slice(0, k).filter((t) => keep.has(t)) : [];
  for (const t of stay) giveId(t, turnId(s.turns, t, m.ids));
  cutHidden(s, m, k);
  const went = s.turns.splice(0, k);
  // The first timed turn to go is where the session started, whatever goes later.
  m.start ??= firstTime(went, !m.dropped);
  const dropped = new Set(went);
  for (const t of stay) dropped.delete(t);
  // What the turns that went add to the counts so far (countsBefore), while every one is known.
  // asked: a character for each of them, oldest first, "1" where it was counted as a prompt (lessTurns).
  if (!m.dropped || m.counts) m.counts = { ...countTurns(went, m.counts), asked: (m.counts?.asked ?? "") + went.map((t) => (isPrompt(t) ? "1" : "0")).join("") };
  // A repeated prompt keeps its count among the whole session's (core/ids.js), so pins match.
  m.ids = carryIds(went, s.turns, m.ids);
  s.version++;
  setApart(s.turns, [...(apartOf(s.turns)?.values() ?? []), ...stay]);
  moveApart(s, -k);
  // A later turn a turn was answered in keeps its number less k (turns.js linkAnswer, closeOpen).
  for (const [i, t] of s.turns.entries()) {
    t.n = i + 1;
    t.v = s.version;
    if (t.answeredIn) t.answeredIn = Math.max(0, t.answeredIn - k) || null;
    if (t.answeredBy) t.answeredBy = Math.max(0, t.answeredBy - k) || null;
    const b = SIZES.get(t);
    if (b) b[2] = t.v;
  }
  letTurns(s, dropped);
  dropAgents(s);
  if (s.settled) s.settled = Math.max(0, s.settled - k);
  m.gone = [m.gone[0] + m.text - text, m.gone[1] + m.fixed - fixed];
  m.text = text;
  m.fixed = fixed;
  m.dropped += k;
  return k;
}
// What else the session has of the turns in went, which it let go of: the calls still waiting for
// their output, the turns still open, and the turn its last update was of.
function letTurns(s, went) {
  if (s.calls) for (const [id, c] of s.calls) if (went.has(c.turn)) s.calls.delete(id);
  if (s.open) s.open = s.open.filter((t) => !went.has(t));
  for (const key of ["updateAt", "guess"]) if (went.has(s[key]?.turn)) s[key] = null;
  if (went.has(s.xTurn)) s.xTurn = null;
}
// ---- turns held beside the run (core/held.js) ----
// Turn t of the session, numbered as in the whole of it, is held beside the run: a pin's, from
// before the turns held. In place of one of that number. false when the run has its number, or no
// session does.
// id: its stable id (core/ids.js), which the run cannot tell.
export function putApart(s, t, id = null) {
  // A page that Herdr stopped first: put back after, it would leave this turn out (mendHead).
  mendHead(s);
  const cut = droppedOf(s);
  if (!(t.n >= 1 && t.n <= cut)) return false;
  outApart(s, (x) => x.n === t.n - cut);
  s.version++;
  moveOne(t, -cut, s.version);
  giveId(t, id);
  setApart(s.turns, [...(apartOf(s.turns)?.values() ?? []), t]);
  const [x, f] = turnBytes(t);
  SIZES.set(t, [x, f, t.v]);
  weighed(s, x, f);
  return true;
}
// Turn t of the session as it is now, numbered as in the whole of it, in place of the one of that
// number beside the run. One with another time or prompt is another turn (an agent wrote the
// session again): the one held goes. Whether one was held.
export function takeApart(s, t) {
  const old = turnBy(s.turns, t.n - droppedOf(s));
  if (!old || old.n > 0) return false;
  const id = givenId(old);
  if (id && !idFits(id, t)) dropApart(s, (x) => x === old);
  else putApart(s, t, id);
  return true;
}
// Lets go of the turns beside the run that which says. Returns how many went.
export function dropApart(s, which = () => true) {
  mendHead(s);
  const n = outApart(s, which);
  if (n) dropAgents(s);
  return n;
}
// The same for one whose place another copy of it takes, which names its subagents too.
function outApart(s, which) {
  const all = [...(apartOf(s.turns)?.values() ?? [])];
  const went = new Set(all.filter(which));
  if (!went.size) return 0;
  const calls = callsBy(s);
  setApart(s.turns, all.filter((t) => !went.has(t)));
  for (const t of went) { const b = SIZES.get(t) ?? [0, 0]; weighed(s, -b[0], -b[1] - (calls.get(t) ?? 0) * PER_INFO); }
  letTurns(s, went);
  s.version++;
  return went.size;
}
// The session's estimate, and that of what it let go, once text and fixed came to be held (below
// zero: went).
function weighed(s, text, fixed) {
  const m = meta(s);
  m.text = Math.max(0, m.text + text);
  m.fixed = Math.max(0, m.fixed + fixed);
  m.gone = m.dropped ? [Math.max(0, m.gone[0] - text), Math.max(0, m.gone[1] - fixed)] : [0, 0];
}
// The turns beside the run once every number moved by k.
function moveApart(s, k) {
  const all = apartOf(s.turns);
  if (!all) return;
  for (const t of all.values()) moveOne(t, k, s.version);
  setApart(s.turns, [...all.values()]);
}
function moveOne(t, k, v) {
  t.n += k;
  t.v = v;
  // The turns it was answered in can be beside the run too, or not held: the number says which.
  for (const f of ["answeredIn", "answeredBy"]) if (t[f] != null) t[f] += k;
  const b = SIZES.get(t);
  if (b) b[2] = v;
}
// The subagent records a trim leaves (turns.js "r", kept by call id in s.agents and by agent id
// in s.agentIds): the ones a call of a turn still held names, or a session that launches
// subagents for days would keep one for every launch it ever made, counted by no estimate. Read
// from the turns that stay, not the ones that went, so a launch no step lists (a wake-up's
// calls, a call past a step's limit) goes too, and a subagent a later turn sent on stays.
// A record no launch has named (a background command's notification) stays, under turns.js's
// own cap. One still running whose turn went stays until it ends, so its notification is still
// known for a subagent's (turns.js noteAt): the newest AGENTS_WAITING of them, and it goes at
// the first trim after it ends. agentIds is made anew, since core/trajectory.js keeps a lookup
// by the map itself.
export const AGENTS_WAITING = 200;
export function dropAgents(s) {
  if (!s.agents?.size && !s.agentIds?.size) return;
  if (s.agents?.size) {
    const named = new Set();
    for (const t of allHeld(s.turns)) {
      for (const g of Array.isArray(t.wakes) ? [t, ...t.wakes] : [t]) {
        for (const st of g?.steps ?? []) if (st.ids) for (const id of st.ids) if (id) named.add(id);
      }
    }
    for (const id of [...s.agents.keys()]) if (!named.has(id)) s.agents.delete(id);
  }
  if (!s.agentIds?.size) return;
  // Also when no call's record went: one kept while it ran has ended since.
  const held = new Set(s.agents?.values() ?? []);
  const all = [...s.agentIds];
  // The newest call's record can go while an older call of the same subagent is held: that one
  // takes its place, so the subagent stays known.
  const older = new Map([...held].map((a) => [a.of, a]));
  for (const e of all) if (!held.has(e[1]) && e[1].st !== "running" && older.has(e[0])) e[1] = older.get(e[0]);
  let waiting = 0;
  const keep = new Set();
  for (let i = all.length - 1; i >= 0; i--) {
    const a = all[i][1];
    if (!a.id || held.has(a) || (a.st === "running" && ++waiting <= AGENTS_WAITING)) keep.add(all[i]);
  }
  if (keep.size < all.length || all.some(([k, a]) => s.agentIds.get(k) !== a)) s.agentIds = new Map(all.filter((e) => keep.has(e)));
}
// A pane's key for a row, part or turn after trim(s) let go of k turns of session si: the
// turn's "si:n" in it (a turn's key, or the first two numbers after a part's prefix, as
// "md:0:12:3") moves down by k, a key of a turn that went is null, and any other key (another
// session's, a day band's, the hidden-rows note's, the session's own notes) stays as it is.
// A key whose prefix is followed by a session index and a number that is not a turn's (a day,
// a count of rows) would be read as a turn's and moved: its prefix goes here.
// "old:": a row of a turn the pane does not hold, named by the whole session's number
// (ledgerfeed.js), which no trim moves.
// k: a number, or a function of a turn's number for turns that do not all move by the same
// (endwin.js tailShift). apart: the turns held beside the run after it (core/held.js apartOf),
// whose keys stay with their number below 1.
export const movedBy = (k, n) => (typeof k === "function" ? k(n) : k);
const NOT_A_TURN = /^(day|hid|pday|pins|tail|empty|div|sess|old):/;
export function shiftKey(key, si, k, apart = null) {
  if (typeof key !== "string" || NOT_A_TURN.test(key)) return key;
  const m = /(^|:)(\d+):(-?\d+)(?=:|$)/.exec(key);
  if (!m || Number(m[2]) !== si) return key;
  const n = Number(m[3]) - movedBy(k, Number(m[3]));
  if (n < 1 && !apart?.has(n)) return null;
  return `${key.slice(0, m.index)}${m[1]}${si}:${n}${key.slice(m.index + m[0].length)}`;
}
// A pane's key as another pane holds it, where the two do not hold the same sessions or the
// same turns of them (a Chat opened in another's stead, dock.js keepLand). to: for each session
// index the key's pane had, { si, by } (its index in this pane, and how far its turns' numbers
// moved), or null for a session this pane does not show. A turn's "si:n" in the key is written
// for this pane; a key of a session not shown, or of a turn before the run (one held beside it
// too), is null. A
// key with a session's index and no turn's number (NOT_A_TURN) is kept only where nothing
// moved, and a key with neither stays as it is.
export function mapKey(key, to) {
  if (typeof key !== "string") return null;
  const same = to.every((x, i) => x && x.si === i && x.by === 0);
  if (NOT_A_TURN.test(key)) return same ? key : null;
  const m = /(^|:)(\d+):(-?\d+)(?=:|$)/.exec(key);
  if (!m) return key;
  const x = to[Number(m[2])];
  if (!x) return null;
  const n = Number(m[3]) + x.by;
  if (n < 1) return null;
  return `${key.slice(0, m.index)}${m[1]}${x.si}:${n}${key.slice(m.index + m[0].length)}`;
}
// A pane's key after its list of sessions was put in another order (hold.js lastAgain): at gives a
// session's new index for its old one, or null for one that went. Turns keep their numbers, so a
// key with only its session's index ("tail:1", "sess:1", "day:0:...", "old:0:5") moves too. The
// Pinned view's own rows are numbered by pin, not by session.
export function seatKey(key, at) {
  if (typeof key !== "string" || /^(pday|pins):/.test(key)) return key;
  const m = /(^|:)(\d+)(?=:|$)/.exec(key);
  if (!m) return key;
  const si = at(Number(m[2]));
  return si == null ? null : `${key.slice(0, m.index)}${m[1]}${si}${key.slice(m.index + m[0].length)}`;
}
// { shown, of } for a session trim() cut, else null; and the line the list shows over it.
export function tailOf(s) {
  const d = META.get(s)?.dropped ?? 0;
  return d ? { shown: s.turns.length, of: d + s.turns.length } : null;
}
// How many of the session's oldest turns trim() let go: a turn numbered n in the tail is turn
// n + droppedOf(s) of the whole session.
export const droppedOf = (s) => META.get(s)?.dropped ?? 0;
// A session opened at its end (endwin.js openEnd): the k turns before the ones it holds were
// never here, and count as let go, so turns[n - 1] is turn n + k of the whole session. start:
// when the session started (its first timed turn is not held). sums: those turns' (core/turns.js
// turnSums), where the server gave them.
export function openTail(s, k, start = null, sums = null) {
  const m = meta(s);
  m.dropped = Math.max(0, Math.floor(k) || 0);
  m.gone = [0, 0];
  m.ids = null;
  m.counts = m.dropped && sums ? { turns: m.dropped, prompts: null, sums } : null;
  m.hid = null;
  m.step = null;
  setApart(s.turns, null);
  if (m.dropped && start != null && Number.isFinite(start)) m.start = start;
  else delete m.start;
}
// ---- the hidden agent messages among the turns not held ----
// How many of the turns not held (droppedOf) are agent messages with no reply of their own, which
// a pane that hides agent messages does not count as shown: m.hid, { n, sig, v, stale }. The
// session's server says it with each page from the end (endwin.js), and the turns that go from here
// are counted as they go. sig: the sender rules it is by. One by other rules than the session's
// turns are marked by (s.senders) is no number, so new rules forget it, and two panes on one
// session with rules of their own do not ask in turn. v: the server's version of the session it is
// of. stale: a turn among them changed since, so it is asked for again and stands until then.
const RULE_SIGS = new WeakMap();
export function rulesSig(rules) {
  if (!rules?.length) return "[]";
  let sig = RULE_SIGS.get(rules);
  if (!sig) RULE_SIGS.set(rules, (sig = JSON.stringify(rules.map((r) => [r.re.source, Boolean(r.named)]))));
  return sig;
}
const hidOf = (s) => { const h = META.get(s)?.hid; return h && h.sig === rulesSig(s.senders) ? h : null; };
// 0 for a session held whole, null when it is not known.
export const hiddenBefore = (s) => (droppedOf(s) ? hidOf(s)?.n ?? null : 0);
export const hiddenDue = (s) => droppedOf(s) > 0 && (hidOf(s)?.stale ?? true);
export function setHidden(s, n, sig, v) {
  const m = meta(s);
  m.hid = { n, sig, v, stale: v < (m.passed ?? 0) };
}
// A turn not held changed, at the server's version v.
export function hiddenMoved(s, v) {
  const m = meta(s);
  m.passed = Math.max(m.passed ?? 0, v);
  if (m.hid && !(v <= m.hid.v)) m.hid.stale = true;
}
// The copy t of session s took its place (endwin.js renewIn), read from another server: its number
// is s's now, when both leave out as many turns.
export function takeHidden(s, t) {
  Object.assign(meta(s), { hid: droppedOf(t) === droppedOf(s) ? META.get(t)?.hid ?? null : null, passed: META.get(t)?.passed ?? 0 });
}
// The k oldest turns are about to go (cutHead). They are counted as they are here, by the session's
// rules and not by their marks, which a pass of new rules (main.js remark) may not have reached
// yet: any later change of a turn not held asks again. So does an agent message among them whose
// reply can be a person's not held before it, and so not its own (core/turns.js agentReplied):
// one with none held before it but turns it answers and work that started by itself.
function cutHidden(s, m, k) {
  const was = m.dropped ? hidOf(s) : { n: 0, stale: false };
  if (!was) { m.hid = null; return; }
  const rules = s.senders ?? [];
  const hidden = (t) => hiddenBy(rules, t, s.turns);
  let n = was.n;
  for (let i = 0; i < k; i++) if (s.turns[i] && hidden(s.turns[i])) n++;
  const first = s.turns.find((t) => !t.self);
  const open = (t) => t?.n <= k && agentBy(rules, t) && !hidden(t);
  const stale = was.stale || (m.dropped > 0 && (open(first) || open(turnBy(s.turns, first?.answeredIn ?? first?.answeredBy))));
  m.hid = { n, sig: rulesSig(s.senders), v: -1, stale };
}
// The other way from cutHead(): older, the turns just before the ones held (oldest first), are
// put before them and numbered from 1, and the held ones are numbered on from them. The counts
// carried for a repeated prompt (ids) were of the turns let go as they were then: they go, so a
// turn that is back is not counted twice (a repeat within one second across the new edge is
// counted from the turns held). A turn held beside the run that is among them goes, for the one
// that came. The turns that came are taken off the counts of the ones still gone, whose own calls
// and tokens cannot have changed: only a session's last turn takes more (core/turns.js applyOne; OpenCode: staleSums, freshSums).
// Returns how many came: 0 when there are more than were let go.
export function growHead(s, older) {
  const k = older.length;
  if (!k || k > droppedOf(s)) return 0;
  const m = meta(s);
  // Herdr may stop this in the middle, and the page is asked for again then. So the turns that come
  // are measured first, a held turn takes its number from its place (one that has it already is not
  // moved twice), and the count of the turns gone changes together with the list. What is left to do
  // until the panes' keys have moved too is in m.step (mendHead).
  if (m.step) mendHead(s);
  const v = s.version + 2;
  let text = 0;
  let fixed = 0;
  for (let i = 0; i < k; i++) {
    const t = older[i];
    t.n = i + 1;
    t.v = v;
    const [x, f] = turnBytes(t);
    SIZES.set(t, [x, f, t.v]);
    text += x;
    fixed += f;
  }
  outApart(s, (t) => t.n + k >= 1);
  const counts = m.counts && m.dropped > k ? lessTurns(m.counts, older) : null;
  const gone = m.dropped > k ? [Math.max(0, m.gone[0] - text), Math.max(0, m.gone[1] - fixed)] : [0, 0];
  m.step = { k, come: false, apart: [...(apartOf(s.turns)?.values() ?? [])].map((t) => [t, t.n]) };
  number(s, k, v);
  moveApart(s, k);
  // From here to the end nothing is called that Herdr could stop in.
  s.turns.unshift(...older);
  m.step.come = true;
  m.dropped -= k;
  if (s.settled) s.settled += k;
  m.text += text;
  m.fixed += fixed;
  m.gone = gone;
  m.ids = null;
  m.counts = counts;
  m.hid = null;
  if (!m.dropped) delete m.start;
  return k;
}
// The turns held numbered by their places, from k + 1 on, at the version v.
function number(s, k, v) {
  s.version = v;
  for (let i = 0; i < s.turns.length; i++) {
    const t = s.turns[i];
    const n = i + 1 + k;
    const to = { n, v };
    for (const f of ["answeredIn", "answeredBy"]) if (t[f]) to[f] = t[f] + n - t.n;
    MOVED.set(t, { v, was: contentOf(t) });
    Object.assign(t, to);
    const b = SIZES.get(t);
    if (b) b[2] = v;
  }
}
// After a page that Herdr stopped (growHead). One that is not in the list yet: the turns take the
// numbers they had, which every pane's keys still go by. One that is: its number of turns, by which
// the keys are still to move (endwin.js mendPage), else 0.
export function mendHead(s) {
  const m = META.get(s);
  if (!m?.step) return 0;
  if (m.step.come) return m.step.k;
  const v = s.version + 1;
  number(s, 0, v);
  for (const [t, n] of m.step.apart) moveOne(t, n - t.n, v);
  setApart(s.turns, m.step.apart.map(([t]) => t));
  m.step = null;
  return 0;
}
export function headDone(s) { meta(s).step = null; }
// Whether a turn is one of the prompts the loading card counts: a person typed it.
export const isPrompt = (t) => t.sender?.kind === "you" && !t.cmd;
// The counts of turns read: { turns, prompts, sums (core/turns.js turnSums) }, added onto old,
// the counts of the turns before them. prompts is null where those are a server's, which gives
// the sums alone (openTail).
export function countTurns(turns, old = null) {
  let prompts = old ? old.prompts : 0;
  if (prompts != null) for (const t of turns) if (isPrompt(t)) prompts++;
  return { turns: (old?.turns ?? 0) + turns.length, prompts, sums: turnSums(turns, 0, turns.length, old?.sums ?? null) };
}
// old without the turns that came back, its newest. Of the prompts those go that were counted as the
// turns went (asked): sender rules may have changed since, so what the turns are now does not say it.
function lessTurns(old, turns) {
  const c = countTurns(turns);
  const left = { turns: old.turns - c.turns, prompts: null, sums: lessSums(old.sums, c.sums) };
  if (old.prompts == null) return left;
  const back = old.asked.slice(left.turns);
  return { ...left, prompts: old.prompts - (back.split("1").length - 1), asked: old.asked.slice(0, left.turns) };
}
// Those of the turns the session let go of, or null when none went or not all of them are known:
// a session opened at its end never had its first turns.
export const countsBefore = (s) => { const c = droppedOf(s) ? META.get(s)?.counts : null; return c && c.prompts != null ? c : null; };
// The sums of the turns before the ones held, whether they were read here or a server gave them
// (openTail). null when none are gone or these are not known.
export const sumsBefore = (s) => (droppedOf(s) ? META.get(s)?.counts?.sums ?? null : null);
// A turn before the ones held changed. In OpenCode a running turn takes more calls and tokens also
// with a prompt queued after it, so the sums that have it are not right any more: not known, until
// a page from the server brings them again (freshSums). In the other agents only the last turn does.
export function staleSums(s) {
  const m = META.get(s);
  if (m && harnessOfFile(s.file) === "opencode") m.counts = null;
}
// The sums of the turns still gone, as the server gave them with the page that just came
// (endwin.js loadOlder): they go before what is left of the older ones (growHead). A server from
// before turns revision 5 gives none: an OpenCode turn of the page may have changed since it was
// added up, so what is left of those is not known either.
export function freshSums(s, sums) {
  const m = meta(s);
  if (!sums) staleSums(s);
  else if (m.dropped) m.counts = { prompts: null, ...m.counts, turns: m.dropped, sums };
}
// s goes on with the turns of its copy t (endwin.js renewIn), as many of them gone: the sums t has
// are s's where s has none. In OpenCode always, or none: one of those turns may have changed while
// the server was away (staleSums).
export function takeSums(s, t) {
  const m = meta(s);
  const was = m.counts;
  staleSums(s);
  if (!droppedOf(s) || droppedOf(s) !== droppedOf(t)) return;
  m.counts ??= META.get(t)?.counts ?? null;
  if (m.counts && was?.prompts != null) m.counts = { ...m.counts, prompts: was.prompts, asked: was.asked };
}
// The fingerprint counts of the turns trim() let go (core/ids.js carryIds), or null.
export const idsBefore = (s) => META.get(s)?.ids ?? null;
export const tailNote = (t) => `This session is too large to show in full: showing the newest ${t.shown.toLocaleString()} of ${t.of.toLocaleString()} turns`;

// Empties a session in place: a pane that closed or was replaced gives its turns back now, even
// if something still reaches the session (an object in a cycle waits for a collection, and the
// collector may not run before the VM is full; see BUDGET). Turns hold no turn and no pane, so
// once out of their array nothing keeps them. A few steps a session, whatever its size: this runs
// as a new module is evaluated, inside the reload's time.
export function gut(s) {
  if (Array.isArray(s.turns)) { setApart(s.turns, null); s.turns.length = 0; }
  for (const k of ["calls", "agents", "agentIds"]) s[k]?.clear?.();
  ROWS.get(s)?.clear();
  for (const k of Object.keys(s)) delete s[k];
}

// ---- the window registry ---------------------------------------------------------------------

// One per VM, so one per window. v is the layout's version: a later build that changes it must
// still read this one (a reload puts the new code beside the old in the same VM).
const KEY = "__agentThreadsWindow";
// This evaluation of the module: a hot reload makes a new one.
const GEN = {};
export function windowState() {
  let w = globalThis[KEY];
  if (w?.v !== 1) globalThis[KEY] = w = { v: 1, panes: new Set(), files: new Map(), lock: null, queue: [] };
  return w;
}
const deref = (e) => (typeof e.ref?.deref === "function" ? e.ref.deref() : e.ref);

// born: the order panes joined in; a copy a reload replaced joined before its replacement.
export function joinWindow(pane, kind) {
  const w = windowState();
  w.born = (w.born ?? 0) + 1;
  const e = { gen: GEN, ref: typeof WeakRef === "function" ? new WeakRef(pane) : pane, kind, bytes: 0, pane: null, beat: Date.now(), born: w.born };
  w.panes.add(e);
  return e;
}
// A pane that leaves lets go of the sessions it held: the last holder of one empties it.
export function leaveWindow(e) {
  const w = windowState();
  w.panes.delete(e);
  dropRead(e);
  for (const r of [...(w.shared?.values() ?? [])]) if (r.holders.has(e)) letSession(e, r.s);
}
// The window's estimate: each shared session once, at BASE plus its holders' views, and the
// bytes of any entry that holds none (a test's stand-in). except: a pane, whose sessions (with
// every other pane's view of them) are left out.
export function windowBytes(except = null) {
  let n = 0;
  const w = windowState();
  for (const e of w.panes) if (e !== except && !e.shares) n += e.bytes;
  for (const r of w.shared?.values() ?? []) if (!(except && r.holders.has(except)) && liveHolders(r).length) n += sessionBytes(r.s, weightOf(r));
  return n;
}
// The settings card's memory line: the window's estimate beside the guard's limit, in MiB (one
// decimal under 10), or null when there is no estimate to show (none made yet, or not a number).
// What it says is the mod's own estimate, not what Herdr reads of its process.
const mib = (b) => { const n = b / MiB; return n < 10 ? String(Math.max(0.1, +n.toFixed(1))) : String(Math.round(n)); };
export function memoryLine(bytes, budget = BUDGET) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || !(bytes > 0)) return null;
  return {
    text: `Memory: about ${mib(bytes)} of ${mib(budget)} MiB`,
    tip: `What the Threads panes of this window hold, by the mod's own estimate. Past ${mib(budget)} MiB a session keeps only its newest turns.`,
  };
}
// On each pane's 1 s timer: a pane collected with no close() (a WeakRef that comes back empty)
// leaves the registry, so its last estimate does not count against the budget for good.
export function pruneWindow() {
  let n = 0;
  for (const e of [...windowState().panes]) {
    if (e.ref && typeof e.ref.deref === "function" && e.ref.deref() === undefined) { leaveWindow(e); n++; }
  }
  // A shared session whose holders all left the registry with no letSession (a reload's copies
  // released or collected before this prune): no pane shows it, so it is emptied now rather
  // than when a pane next opens the transcript.
  const m = windowState().shared;
  for (const r of [...(m?.values() ?? [])]) {
    if (liveHolders(r).length) continue;
    m.delete(r.key);
    SHARE.delete(r.s);
    try { gut(r.s); } catch (err) { failed(err); }
  }
  return n;
}
// A copy that threw while emptying itself: counted, with its message, for the debug report.
function failed(err) {
  const w = windowState();
  w.releaseErrors = (w.releaseErrors ?? 0) + 1;
  w.releaseError = String(err?.message ?? err);
}
// The largest whole-session estimate any pane has made for a transcript, as [text, fixed], for a
// side pane to judge before it reads (fileBytes, at its own weight). A session read to its end
// is the file as it is now: its estimate stands, smaller or not (a transcript replaced by a
// shorter one at the same path). Retry lets the estimate go (forgetFile) and reads to see.
export function noteFile(s) {
  const m = META.get(s);
  if (!m || !s.file) return;
  const f = windowState().files;
  const k = fileKey(s.on, s.file);
  const was = f.get(k);
  const now = [m.text + m.gone[0], m.fixed + m.gone[1]];
  if (!was || s.loaded || now[1] > was[1]) { f.delete(k); f.set(k, now); }
  if (f.size > 64) f.delete(f.keys().next().value);
}
export function forgetFile(file) { windowState().files.delete(file); }
export function fileBytes(file, w) {
  const b = windowState().files.get(file);
  return b ? weigh(b[0], b[1], w) : 0;
}

// Releases the panes of an older evaluation of the module, as main.js is evaluated. Herdr
// reloads every copy of a mod in one pass when its files change, evaluating the new module
// first (gpui-kit watch.rs reload); it then cancels each old copy's tasks, drops its entities
// and its view, but a copy's objects come back only once nothing reaches them, and whatever sits
// in a cycle waits for a collection that may not come before the VM is full (see BUDGET).
// Emptied in place now, their sessions come back at once whatever still reaches them.
// leaving: called with each pane before it is emptied.
export function releaseOlder(leaving = null) {
  const w = windowState();
  let n = 0;
  for (const e of [...w.panes]) {
    if (e.gen === GEN) continue;
    w.panes.delete(e);
    n++;
    try { leaving?.(deref(e)); } catch (err) { failed(err); }
    try { deref(e)?.forget?.(); } catch (err) { failed(err); }
  }
  if (w.lock && w.lock.e.gen !== GEN) w.lock = null;
  w.queue = w.queue.filter((q) => q.e.gen === GEN);
  return n;
}
// Whether the copy of entry e has stopped: Herdr cancels a replaced copy's timers, so the task of its
// 1 s timer (clock) is done. That of a copy that runs is not, even after a call that threw or that Herdr
// stopped (seen on Herdr 0.1.21), however late its beat is. With no task to ask, a copy has stopped once
// it has not beaten for GHOST_MS.
export const GHOST_MS = 10000;
export const stopped = (e, now = Date.now()) => taskOver(e) ?? now - (e.beat ?? 0) > GHOST_MS;
// What the task says: true or false, or null with no task to ask.
function taskOver(e) {
  try { const over = e.clock?.is_done?.(); return typeof over === "boolean" ? over : null; } catch { return null; }
}
// The copies a reload of the same code replaced let go (no new module, so releaseOlder does not see
// them). Many updates end so: some 0.2 s after the new module's first copies come others of the same
// module. All that stopped go at once, from whichever pane's timer comes first: the read of one can
// wait for the link of another (localLink). One with no task to ask goes only from a newer copy in its
// Herdr pane, so a newer copy whose timer is held up is never emptied by an older one.
export function sweepGhosts(e, now = Date.now()) {
  let n = 0;
  for (const o of [...windowState().panes]) {
    if (o === e || !stopped(o, now)) continue;
    if (taskOver(o) == null && !(e.pane && o.pane === e.pane && (o.born ?? 0) < (e.born ?? 0))) continue;
    leaveWindow(o);
    n++;
    try { deref(o)?.forget?.(); } catch (err) { failed(err); }
  }
  return n;
}

// ---- one read at a time -------------------------------------------------------------------------

// A read holds the window's turn while it runs the extractor and applies the chunk; others wait
// in order. A turn not renewed for LOCK_STALE (past the extractor's own 30 s stall) is taken as
// dead, and a waiter that stopped asking for QUEUE_STALE leaves the line. A turn whose extractor
// is still running (holdRead with inCall) is never taken for dead, as after a computer's sleep: the
// reading pane's own watch (main.js watchRead, EXEC_STALL) lets it go if the call never ends,
// and a pane that leaves the window lets it go too (leaveWindow). The opening
// again of a session above the current one has no such watch: its turn runs out (deadRead).
export const LOCK_STALE = 35000;
export const QUEUE_STALE = 2000;
// A read that marks its turn and its claim with an object ({ at }: the time of its last sign of
// life, endwin.js reopen) in place of a pane's read number is dead REOPEN_STALL after that, in
// a call or not: as long as a pane's own call to another machine has (main.js REMOTE_STALL).
export const REOPEN_STALL = 150000;
export const deadRead = (gen, now = Date.now()) => gen?.at != null && now - gen.at > REOPEN_STALL;
export function takeRead(e, gen, now = Date.now()) {
  const w = windowState();
  // A pane of a registry that was replaced (another layout's, a test's) is not held up.
  if (!w.panes.has(e)) return true;
  if (w.lock?.e === e) { w.lock = { e, gen, at: now }; return true; }
  if (w.lock && ((!w.lock.inCall && now - w.lock.at > LOCK_STALE) || deadRead(w.lock.gen, now))) w.lock = null;
  let q = w.queue.find((x) => x.e === e);
  if (q) q.at = now;
  else w.queue.push((q = { e, at: now }));
  w.queue = w.queue.filter((x) => now - x.at <= QUEUE_STALE && w.panes.has(x.e));
  if (w.lock || w.queue[0] !== q) return false;
  w.queue.shift();
  w.lock = { e, gen, at: now };
  return true;
}
// A read still at work (its heartbeat) keeps its turn fresh, so a long extractor call and the
// apply and measure after it are not taken for a dead turn (LOCK_STALE).
// inCall: whether its extractor call is in flight now (left as it was when not given).
export function holdRead(e, gen, now = Date.now(), inCall) {
  const w = windowState();
  if (w.lock?.e !== e || w.lock.gen !== gen) return;
  w.lock.at = now;
  if (inCall != null) w.lock.inCall = inCall;
}
// gen: only that read's turn (null: whatever the pane holds or waits for).
export function dropRead(e, gen = null) {
  const w = windowState();
  if (w.lock?.e === e && (gen == null || w.lock.gen === gen)) w.lock = null;
  if (gen == null) w.queue = w.queue.filter((x) => x.e !== e);
}

// The calls of reads out on one machine (on: null for this computer): FAR_READS at once, since
// Herdr's core there runs 16 programs at once for all who ask and refuses the next one, and each
// follow is one of them all the time. takeCall gives a call its place, or null when there is none,
// and dropCall gives it back once the call has ended: a read can go on before that, with the page a
// follow brought. A place whose pane left, or that is older than any call, is free (Herdr stops
// work with no finally). The panes that wait stand in one line for each machine, as for the read turn
// (takeRead), so one that reads page after page does not go before the others each time.
export const FAR_READS = 4;
export function takeCall(on, e, now = Date.now()) {
  const w = windowState();
  const c = { on: on ?? "", e, at: now };
  if (!w.panes.has(e)) return c;
  w.calls = (w.calls ?? []).filter((x) => w.panes.has(x.e) && now - x.at <= REOPEN_STALL);
  const line = (w.callQueue ??= []);
  const mine = line.find((x) => x.e === e && x.on === c.on);
  if (mine) mine.at = now;
  else line.push({ ...c });
  w.callQueue = line.filter((x) => now - x.at <= QUEUE_STALE && w.panes.has(x.e));
  const next = w.callQueue.findIndex((x) => x.on === c.on);
  if (w.callQueue[next].e !== e || w.calls.filter((x) => x.on === c.on).length >= FAR_READS) return null;
  w.callQueue.splice(next, 1);
  w.calls.push(c);
  return c;
}
export function dropCall(c) {
  const w = windowState();
  w.calls = w.calls?.filter((x) => x !== c);
}

// ---- one copy of a session per window ---------------------------------------------------------

// The panes of a window that show one transcript share one session object: one pane reads it
// (claimRead), the others follow its turns and keep only their own view of them (rows, keys,
// scroll). The weights split in two: what the session itself holds, counted once however many
// panes show it (BASE_WEIGHT, about a Pinned pane's, whose own rows are few), and what each pane
// builds on it (VIEW_WEIGHT). One pane on a session weighs what it did: BASE + VIEW = PANE_WEIGHT.
export const BASE_WEIGHT = 4;
export const VIEW_WEIGHT = Object.freeze(Object.fromEntries(Object.entries(PANE_WEIGHT).map(([k, w]) => [k, +(w - BASE_WEIGHT).toFixed(2)])));
// Each shared session's record: { key, s, holders: Set of registry entries, reader: { e, gen } }.
const SHARE = new WeakMap();
function records() {
  const w = windowState();
  if (!w.shared) w.shared = new Map();
  return w.shared;
}
// The holders still in the registry (one a test or a replaced registry dropped is not).
const liveHolders = (r) => { const p = windowState().panes; return [...r.holders].filter((h) => p.has(h)); };
const weightOf = (r) => BASE_WEIGHT + liveHolders(r).reduce((n, h) => n + (VIEW_WEIGHT[h.kind] ?? VIEW_WEIGHT.chat), 0);
// The session for (id, file) in the window: the one another pane holds, or make()'s, now held by
// entry e too. With no entry (a pane outside the registry), make()'s, unshared. on: the machine
// the file is on (null here), so the same path and id on two machines are two sessions.
export function holdSession(e, id, file, make, on = null) {
  if (!e) return make();
  const m = records();
  const key = `${id}\n${fileKey(on, file)}`;
  let r = m.get(key);
  if (r) for (const h of [...r.holders]) if (!windowState().panes.has(h)) r.holders.delete(h);
  if (!r?.holders.size) {
    r = { key, s: make(), holders: new Set(), reader: null };
    m.set(key, r);
    SHARE.set(r.s, r);
  }
  r.holders.add(e);
  e.shares = true;
  return r.s;
}
// Entry e lets go of s; the last holder empties it (gut), unless empty is false (a pane that
// moves to another transcript: what it was showing is left to the collector, as before). True
// when it was emptied.
export function letSession(e, s, empty = true) {
  const r = SHARE.get(s);
  if (!r) { if (empty) gut(s); return empty; }
  r.holders.delete(e);
  if (r.reader?.e === e) r.reader = null;
  // A holder no longer in the registry (released, or collected before a prune) holds nothing.
  for (const h of [...r.holders]) if (!windowState().panes.has(h)) r.holders.delete(h);
  if (r.holders.size) return false;
  if (records().get(r.key) === r) records().delete(r.key);
  SHARE.delete(s);
  if (empty) gut(s);
  return empty;
}
// Whether a pane other than entry e still holds s.
export const heldElsewhere = (s, e = null) => { const r = SHARE.get(s); return Boolean(r) && liveHolders(r).some((h) => h !== e); };
// Whether s is the window's (held through holdSession), not a pane's own.
export const isShared = (s) => SHARE.has(s);
// Every pane in the window that is live and not emptied.
export const windowPanes = () => [...windowState().panes].map(deref).filter((p) => p && !p.forgotten);
// The panes that hold s (live, not emptied), or none for a session not shared.
export function sharers(s) {
  const r = SHARE.get(s);
  if (!r) return [];
  const out = [];
  for (const h of liveHolders(r)) { const p = deref(h); if (p && !p.forgotten) out.push(p); }
  return out;
}
// Whether a Chat holds s: past the budget a Chat keeps the newest turns (trim), side panes
// alone let it go (refuse).
export const chatHolds = (s) => { const r = SHARE.get(s); return Boolean(r) && liveHolders(r).some((h) => h.kind === "chat"); };
// The weight s is counted at: BASE plus each holder's view; w for a session not shared.
export const shareWeight = (s, w) => { const r = SHARE.get(s); return r && liveHolders(r).length ? weightOf(r) : w; };
// What s holds, with every pane's view of it.
export const sharedBytes = (s, w) => sessionBytes(s, shareWeight(s, w));
// The read of s: one pane at a time. False while another pane in the registry reads it; else
// this read (gen) of entry e is its reader until releaseRead.
export function claimRead(e, s, gen, now = Date.now()) {
  const r = SHARE.get(s);
  if (!r || !e) return true;
  const cur = r.reader;
  // An older copy in the same Herdr pane that has not beaten for GHOST_MS is one a reload replaced:
  // Herdr stopped its tasks, so its read is over, swept or not. One with a task to ask loses its
  // read to the sweep alone, which closes its link too: taken before that, the read would wait on
  // the link of a copy that stopped, lose it to the sweep and go on without the server. One that
  // runs is a live pane (two Chats on one terminal can share a pane id) and keeps its read.
  const replaced = cur?.e.pane && cur.e.pane === e.pane && (cur.e.born ?? 0) < (e.born ?? 0) && taskOver(cur.e) == null && stopped(cur.e, now);
  if (cur && cur.e !== e && !replaced && readerAlive(r)) return false;
  r.reader = { e, gen };
  return true;
}
export function releaseRead(e, s, gen = null) {
  const r = SHARE.get(s);
  if (r?.reader?.e === e && (gen == null || r.reader.gen === gen)) r.reader = null;
}
// The pane reading s, or null.
export const readerOf = (s) => { const r = SHARE.get(s); return r && readerAlive(r) ? deref(r.reader.e) : null; };
// A reader still in the registry, holding the session, and a pane that is there and not emptied,
// whose read is not dead (deadRead).
function readerAlive(r) {
  const e = r.reader?.e;
  if (!e || deadRead(r.reader.gen) || !windowState().panes.has(e) || !r.holders.has(e)) return false;
  const p = deref(e);
  return Boolean(p) && !p.forgotten;
}
// For the debug report: how many panes hold s.
export const holdersOf = (s) => { const r = SHARE.get(s); return r ? liveHolders(r).length : 0; };
