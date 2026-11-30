// bun test: a search's set of matches (hits) against what changes under it: a cut-off prompt
// answered later, a scroll to the end still to come, a draw stopped after a step landed, a trim,
// and the reader moving the list before a new search's selection lands.
import { test, expect } from "bun:test";
import * as T from "../mods/agent-threads/core/turns.js";
import { measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";
import { isShown } from "../mods/agent-threads/ui.js";
import { frame, heldClock, scripted, settleRows, setup } from "./render-harness.js";

setup();

const ts = "2026-11-01T08:00:00.000Z";
const prompt = (t) => ({ k: "p", o: "human", t, ts });
const say = (t) => ({ k: "t", t });
const end = () => ({ k: "d", ms: 1000, ts });
const replied = (t, r = "Done.") => [prompt(t), say(r), end()];
const cut = (t) => [prompt(t), { k: "e", t: "You've hit your usage limit." }, end()];
const own = () => [{ k: "w", o: "scheduled-task", ts }, say("A check that started by itself."), end()];
const feed = (s, evs) => { for (const e of evs) T.apply(s, e); };
// The shown turns that match q, newest first, checked one by one; and the set's, by its places.
const direct = (v, q) => {
  const out = [];
  v.sessions.forEach((s, si) => s.turns.forEach((t, ti) => {
    if (T.threadMatches(s.turns, t, q) && isShown(t, { agentTurns: v.prefs.agentTurns, live: v.isLive(s, si, ti), turns: s.turns })) out.unshift(`${si}:${t.n}`);
  }));
  return out;
};
const placed = (v) => { const h = v.hitsNow(); const out = []; for (let p = h.top - 1; p >= h.bot; p--) out.push(h.by.get(p)); return out; };
// The scan held off (no turn checked), and let go to run to its end in one slice.
const holdScan = (v) => { v.scanHits = () => 0; };
const letScan = (v) => { delete v.scanHits; v.scanMax = () => Infinity; };
// Slices of 31 checks each: the time read at the 32nd is always past.
const shortSlices = (v) => { v.scanMax = () => -1; };
const held = (name, fn, ms = 60000) => test(name, async () => { const p = await scripted([]); await fn(p); }, ms);

held("a prompt a limit cut off, answered past work that started by itself, is counted and placed", ({ v, s }) => heldClock(() => {
  feed(s, [...cut("The first one."), ...own(), prompt("Another one.")]);
  letScan(v);
  v.query = "zebra";
  expect([s.turns.map((t) => Boolean(t.self)), placed(v)]).toEqual([[false, true, false], []]);
  feed(s, [say("The zebra list."), end()]);
  expect(s.turns[0].answeredIn).toBe(3);
  expect(direct(v, "zebra")).toEqual(["0:3", "0:1"]);
  expect(placed(v)).toEqual(["0:3", "0:1"]);
}));

// Two things: a guard on the walk back over such rows (it reads each row once a call at the
// most, and none of them is matched again), and the place of the prompt above them all, which a
// walk that stops at such a row loses.
held("a turn growing under 5,000 rows that started by themselves reads them in two passes at most, and checks none again", ({ v, s }) => heldClock(() => {
  feed(s, [...cut("The first one.")]);
  for (let i = 0; i < 5000; i++) feed(s, own());
  feed(s, [prompt("Another one.")]);
  letScan(v);
  v.query = "zebra";
  v.hitsNow();
  let reads = 0;
  let checks = 0;
  for (const t of s.turns) {
    const self = t.self;
    Object.defineProperty(t, "self", { configurable: true, get() { reads++; return self; } });
  }
  const check = v.hitCheck;
  v.hitCheck = function (...a) { checks++; return check.apply(this, a); };
  feed(s, [{ k: "m", id: "a", u: { in: 1, out: 1 } }]);
  reads = 0;
  v.hitsNow();
  expect(s.turns.length).toBe(5002);
  // Each turn checked has threadMatches read back over those rows too, as it did before: one
  // pass for that, and one for the walk.
  expect([checks, reads <= 2 * s.turns.length + 20]).toEqual([1, true]);
  feed(s, [say("The zebra list."), end()]);
  expect(placed(v)).toEqual(direct(v, "zebra"));
  expect(placed(v)).toEqual(["0:5002", "0:1"]);
}));

const zebras = (n, at) => Array.from({ length: n }, (_, i) => replied(`Turn ${i}: ${at(i) ? "the zebra list" : "nothing here"}.`)).flat();

held("a step to another match drops a scroll to the end still to come", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(6, (i) => i % 2 === 1));
  letScan(v);
  v.sel = "0:6";
  v.action("search:zebra", cx);
  v.follow = true;
  v.toBottom = true;
  v.action("olderMatch", cx);
  expect([v.sel, v.toBottom, v.scrollTo?.key]).toEqual(["0:4", false, "0:4"]);
}));

held("a new search's selection drops a scroll to the end still to come", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(6, (i) => i === 2));
  letScan(v);
  v.sel = "0:6";
  v.follow = true;
  v.toBottom = true;
  v.action("search:zebra", cx);
  expect([v.sel, v.toBottom, v.scrollTo?.key]).toEqual(["0:3", false, "0:3"]);
}));

// A 200-turn tail with no reply after the first turn, each slice 31 checks.
held("a step found by the check back in a tail drops a scroll to the end still to come", ({ v, cx, s }) => heldClock(() => {
  feed(s, replied("The first one."));
  for (let i = 0; i < 200; i++) feed(s, [prompt(`Turn ${i}: ${i === 139 || i === 149 ? "the zebra list" : "nothing here"}.`), end()]);
  letScan(v);
  v.sel = "0:151";
  v.action("search:zebra", cx);
  shortSlices(v);
  feed(s, [prompt("One more.")]);
  v.hitsNow();
  expect(v.hits.cur.tail != null && !v.hits.at.has("0:151")).toBe(true);
  v.toBottom = true;
  v.action("olderMatch", cx);
  expect([v.sel, v.toBottom, v.scrollTo?.key]).toEqual(["0:141", false, "0:141"]);
}));

// A draw stopped at its end, once the list has taken the landing's scroll, with the timers it
// asked for lost: what the next draw starts with.
function stoppedAfterLanding(v, cx) {
  const frame = v.frame;
  const r = {};
  v.frame = function (...a) { frame.apply(this, a); throw new Error("stopped"); };
  expect(() => v.render(cx)).toThrow("stopped");
  v.renderOpen = true;
  cx.timers = [];
  Object.assign(r, { sel: v.sel, taken: v.scrollTo == null && !v.toBottom });
  v.frame = function (...a) { r.next ??= { key: v.scrollTo?.key ?? null, toBottom: Boolean(v.toBottom) }; return frame.apply(this, a); };
  v.render(cx);
  delete v.frame;
  return r;
}
for (const end of [false, true]) for (const how of ["a step", "a new search's selection"]) {
  held(`${how} that lands inside a draw stopped after it, ${end ? "with the end asked for before it" : "its timers lost"}, has its scroll asked for again`, ({ v, cx, s }) => heldClock(() => {
    feed(s, zebras(40, (i) => i === 4 || (how === "a step" && i === 39)));
    holdScan(v);
    v.sel = "0:40";
    v.action("search:zebra", cx);
    if (how === "a step") v.action("olderMatch", cx);
    settleRows(v, cx);
    expect([v.sel, how === "a step" ? v.hits.step != null : v.hitsSelect != null]).toEqual(["0:40", true]);
    v.scrollTo = null;
    v.toBottom = end;
    letScan(v);
    expect(stoppedAfterLanding(v, cx)).toEqual({ sel: "0:5", taken: true, next: { key: "0:5", toBottom: false } });
  }));
}

// A chunk that adds 30 turns, then a trim that lets go of fewer: the same array, and longer.
function grownAndTrimmed(v, s) {
  const was = s.turns.length;
  feed(s, zebras(30, (i) => i % 7 === 3));
  measure(s);
  const k = trim(s, Math.floor(sessionBytes(s, 1) * 0.85), 1);
  expect([k >= 3, s.turns.length >= was]).toEqual([true, true]);
  v.trimmedAll(s, k);
  return k;
}
held("a trim of no more turns than its chunk added leaves the count and every place right", ({ v, s }) => heldClock(() => {
  feed(s, zebras(60, (i) => i % 7 === 3));
  letScan(v);
  v.query = "zebra";
  expect(placed(v)).toEqual(direct(v, "zebra"));
  grownAndTrimmed(v, s);
  expect(placed(v)).toEqual(direct(v, "zebra"));
}));

held("a step kept when a trim renumbers the turns lands on the nearest older match under its new number", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(60, (i) => i === 40 || i === 59));
  settleRows(v, cx);
  holdScan(v);
  v.sel = "0:60";
  v.action("search:zebra", cx);
  v.action("olderMatch", cx);
  expect(v.hits.step?.key).toBe("0:60");
  const k = grownAndTrimmed(v, s);
  expect(v.sel).toBe(`0:${60 - k}`);
  letScan(v);
  settleRows(v, cx);
  expect(v.sel).toBe(`0:${41 - k}`);
}));

held("a new search's selection still to come when a trim renumbers the turns lands on the newest match", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(60, (i) => i === 40));
  settleRows(v, cx);
  holdScan(v);
  v.sel = "0:60";
  v.action("search:zebra", cx);
  expect(v.hitsSelect != null).toBe(true);
  grownAndTrimmed(v, s);
  letScan(v);
  settleRows(v, cx);
  expect(v.sel).toBe(direct(v, "zebra")[0]);
}));

// The prompt left open has a row with its reply after it, and is answered with a later prompt.
// The call that first sees it open is stopped in its last writes.
held("a turn left open below a finished one, first seen in a call stopped among its last writes, is placed when the next call comes after a later turn answered it", ({ v, s }) => heldClock(() => {
  feed(s, [...replied("One."), ...replied("Two.")]);
  letScan(v);
  v.query = "zebra";
  v.hitsNow();
  feed(s, [prompt("Three, left open."), prompt("Four."), say("Done."), prompt("Five.")]);
  expect(s.turns.map((t) => t.done)).toEqual([true, true, false, true, false]);
  const h = v.hits;
  const loaded = h.loaded;
  Object.defineProperty(h, "loaded", { configurable: true, get: () => loaded, set() { throw new Error("stopped"); } });
  expect(() => v.hitsNow()).toThrow("stopped");
  Object.defineProperty(h, "loaded", { configurable: true, writable: true, enumerable: true, value: loaded });
  // No call in between: a call that sees nothing new still notes the open turns, and hides it.
  feed(s, [say("The zebra list."), end()]);
  expect(s.turns[2].answeredBy).toBe(5);
  expect(direct(v, "zebra")).toEqual(["0:5", "0:3"]);
  expect(placed(v)).toEqual(["0:5", "0:3"]);
}));

// Text that comes after a row's end, with no prompt between: it is that row's reply, and so the
// answer of the rows that row answered, which no event touches again.
held("a reply that gains text after its end counts for the open turn it answered, below a finished one", ({ v, s }) => heldClock(() => {
  feed(s, [...replied("One."), ...replied("Two."), prompt("Three, left open."), prompt("Four."), say("Done."), prompt("Five.")]);
  letScan(v);
  v.query = "zebra";
  v.hitsNow();
  feed(s, [say("Nothing here."), end()]);
  expect([s.turns[2].answeredBy, s.turns.every((t) => t.done), placed(v)]).toEqual([5, true, []]);
  feed(s, [say("The zebra list.")]);
  expect(direct(v, "zebra")).toEqual(["0:5", "0:3"]);
  expect(placed(v)).toEqual(["0:5", "0:3"]);
}));

held("a reply that gains text after its end counts for the cut-off prompt it answered, above work that started by itself", ({ v, s }) => heldClock(() => {
  feed(s, [...cut("The first one."), ...own(), prompt("Another one."), say("Nothing here."), end()]);
  letScan(v);
  v.query = "zebra";
  expect([s.turns[0].answeredIn, placed(v)]).toEqual([3, []]);
  feed(s, [say("The zebra list.")]);
  expect(direct(v, "zebra")).toEqual(["0:3", "0:1"]);
  expect(placed(v)).toEqual(["0:3", "0:1"]);
}));

// Rows with no reply above a growing turn: the walk back over them gives up at the most turns a
// tail holds (2,500), since the set is found again then.
held("a turn growing under 6,000 rows with no reply reads no more of them than a tail holds before the set is found again", ({ v, s }) => heldClock(() => {
  for (let i = 0; i < 6000; i++) feed(s, cut(`Turn ${i}.`));
  feed(s, [prompt("Another one.")]);
  letScan(v);
  v.query = "zebra";
  v.hitsNow();
  holdScan(v);
  let reads = 0;
  for (const t of s.turns) {
    const done = t.done;
    Object.defineProperty(t, "done", { configurable: true, get() { reads++; return done; } });
  }
  s.version++;
  v.hitsNow();
  expect([s.turns.length, reads > 0, reads <= 2600]).toEqual([6001, true, true]);
}));

held("a step's check back that passed closed, cut-off turns starts again when a reply answers them with a match", ({ v, cx, s }) => heldClock(() => {
  feed(s, replied("The first one."));
  for (let i = 1; i <= 200; i++) feed(s, cut(i === 200 || i === 50 ? `Turn ${i}: the zebra list.` : `Turn ${i}: nothing here.`));
  letScan(v);
  v.sel = "0:201";
  v.action("search:zebra", cx);
  shortSlices(v);
  feed(s, [prompt("One more.")]);
  v.hitsNow();
  v.action("olderMatch", cx);
  expect([v.sel, v.hits.back?.key, v.hits.back?.ti < 199]).toEqual(["0:201", "0:201", true]);
  feed(s, [say("The zebra list for all of them."), end()]);
  expect(s.turns[199].answeredIn).toBe(202);
  for (let k = 0; k < 40 && v.sel === "0:201"; k++) v.scanStep(cx);
  expect(v.sel).toBe("0:200");
}));

const drag = (v) => {
  const rows = v.rows();
  Object.assign(v, { scrollTo: null, toBottom: false, pinningUntil: 0, scrollBusyUntil: 0, stickRows: rows, stickStart: 0, stickWheelN: v.wheelN ?? 0, stickAskN: v.askN ?? 0 });
  v.stickCheck(rows, true, 1);
};
const MOVES = {
  "a wheel": (v) => v.listWheel({ delta: { y: 40 } }),
  "the list's own bar": drag,
  "a jump to the first turn": (v, cx) => v.action("first", cx),
  "a wheel, then Enter,": (v, cx) => { v.listWheel({ delta: { y: 40 } }); v.action("open", cx); },
};
function waiting({ v, cx, s }) {
  feed(s, zebras(40, (i) => i === 4 || i === 20));
  settleRows(v, cx);
  holdScan(v);
  v.sel = "0:40";
  v.filtering = true;
  v.action("search:zebra", cx);
  expect(v.hitsSelect != null).toBe(true);
}
for (const [how, move] of Object.entries(MOVES)) held(`${how} before a new search's match is found calls its selection off`, (p) => heldClock(() => {
  const { v, cx } = p;
  waiting(p);
  const moves = v.readerMoves ?? 0;
  move(v, cx);
  expect((v.readerMoves ?? 0) > moves).toBe(true);
  const sel = v.sel;
  letScan(v);
  settleRows(v, cx);
  expect([v.hits.done, v.sel]).toEqual([true, sel]);
}));

// A guard: Enter hands the keys to the list, which is not a move away from the search.
held("Enter before a new search's match is found leaves its selection to land", (p) => heldClock(() => {
  const { v, cx } = p;
  waiting(p);
  v.action("open", cx);
  letScan(v);
  settleRows(v, cx);
  expect(v.sel).toBe("0:21");
}));

// What moves neither the list nor the selection leaves a new search's selection to land.
const STAYS = {
  "the search key": (v, cx) => v.action("filter", cx),
  "Enter, then the search key,": (v, cx) => { v.action("open", cx); v.action("filter", cx); },
  "Enter twice": (v, cx) => { v.action("open", cx); v.action("open", cx); },
  "a click back into the field": (v, cx) => {
    v.action("open", cx);
    const calls = frame(v, cx);
    const at = calls.findIndex((c) => c[0] === "id" && c[1] === "th-search-field");
    const down = calls.slice(at).find((c) => c[0] === "on_mouse_down");
    down[2]({}, cx);
  },
};
for (const [how, act] of Object.entries(STAYS)) held(`${how} before a new search's match is found leaves its selection to land`, (p) => heldClock(() => {
  const { v, cx } = p;
  waiting(p);
  settleRows(v, cx);
  const moves = v.readerMoves ?? 0;
  act(v, cx);
  expect((v.readerMoves ?? 0) > moves).toBe(true);
  letScan(v);
  settleRows(v, cx);
  expect([v.hits.done, v.sel]).toEqual([true, "0:21"]);
}));

// No turn matches, so the search's rows are empty; one that matches comes in before the scan ends.
held("the first turn's key with no row to go to, before a new search's match comes in, leaves its selection to land", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(10, () => false));
  v.follow = false;
  settleRows(v, cx);
  holdScan(v);
  v.sel = "0:10";
  v.filtering = true;
  v.action("search:zebra", cx);
  settleRows(v, cx);
  expect([v.turnKeys(v.allRows()), v.hitsSelect?.sel, v.sel]).toEqual([[], "0:10", "0:10"]);
  const moves = v.readerMoves ?? 0;
  v.action("first", cx);
  expect((v.readerMoves ?? 0) > moves).toBe(true);
  feed(s, replied("The zebra list."));
  letScan(v);
  settleRows(v, cx);
  expect(v.sel).toBe("0:11");
}));

// The file replaced and read again before a draw: the turn under the selected key is another
// turn, so a press kept from the old file must not go on from it.
held("a step kept when the file is replaced and read again is dropped, also when its turn's number matches again", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(60, (i) => i === 40 || i === 59));
  settleRows(v, cx);
  holdScan(v);
  v.sel = "0:60";
  v.action("search:zebra", cx);
  v.action("olderMatch", cx);
  expect(v.hits.step?.key).toBe("0:60");
  v.restart(s);
  feed(s, zebras(60, (i) => i === 20 || i === 59));
  letScan(v);
  settleRows(v, cx);
  expect(placed(v)).toEqual(["0:60", "0:21"]);
  expect(v.sel).toBe("0:60");
}));

// The cut (hitsCut) of a stopped slice, itself stopped: the places below the last whole slice's
// are empty and the set's oldest edge still below them.
held("an older step after a stop between the cut's last delete and its edge lands on the next older match", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(200, () => true));
  settleRows(v, cx);
  shortSlices(v);
  v.query = "zebra";
  const h = v.hitsNow();
  const edge = h.cur.bot;
  expect([h.done, h.bot]).toEqual([false, edge]);
  // A slice stopped before its one write of cur: its places are made.
  for (let i = 0; i < 20; i++) v.hitCheck(h, s, 0, h.cur.ti - i, false);
  expect(h.bot).toBe(edge - 20);
  const stop = new Error("stopped");
  const del = h.by.delete;
  h.by.delete = function (p) { del.call(this, p); if (p === edge - 1) throw stop; };
  expect(() => v.hitsCut(h)).toThrow("stopped");
  delete h.by.delete;
  expect([h.bot, h.by.has(edge - 1)]).toEqual([edge - 20, false]);
  v.sel = h.by.get(edge);
  const at = Number(v.sel.slice(2));
  v.action("olderMatch", cx);
  expect(v.sel).toBe(`0:${at - 1}`);
}));

held("picking another session lets the search's set of the old one go", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(6, () => true));
  letScan(v);
  v.action("search:zebra", cx);
  expect(v.hits.sessions[0] === s).toBe(true);
  v.resolve = () => {};
  v.pick({ path: "/made-up/other.jsonl" }, cx);
  expect(v.hits).toBe(null);
}));

held("a drag of the list's bar after a draw stopped with a step's landing in it is not taken back by the next draw", ({ v, cx, s }) => heldClock(() => {
  feed(s, zebras(40, (i) => i === 4 || i === 39));
  holdScan(v);
  v.sel = "0:40";
  v.action("search:zebra", cx);
  v.action("olderMatch", cx);
  settleRows(v, cx);
  v.scrollTo = null;
  letScan(v);
  const frame = v.frame;
  v.frame = function (...a) { frame.apply(this, a); throw new Error("stopped"); };
  expect(() => v.render(cx)).toThrow("stopped");
  v.renderOpen = true;
  cx.timers = [];
  expect([v.sel, v.scrollTo ?? null, v.renderWant.scrollTo?.key]).toEqual(["0:5", null, "0:5"]);
  const moves = v.readerMoves ?? 0;
  drag(v);
  expect(v.readerMoves).toBe(moves + 1);
  let next = null;
  v.frame = function (...a) { next ??= { key: this.scrollTo?.key ?? null }; return frame.apply(this, a); };
  v.render(cx);
  delete v.frame;
  expect(next).toEqual({ key: null });
}));
