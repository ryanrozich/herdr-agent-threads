// bun test: single turns held beside a session's run of turns (core/held.js, budget.js putApart),
// with none of the turns between: their numbers, their weight and the panes' keys as turns come
// and go. No pane puts one there yet. Made-up sessions only.
import { expect, test } from "bun:test";
import { allHeld, apartOf, firstNo, holds, setApart, turnBy } from "../mods/agent-threads/core/held.js";
import { contentOf, countsBefore, cutHead, droppedOf, dropApart, fileBytes, forgetFile, forgetSize, growHead, gut, headDone, idsBefore, mapKey, measure, mendHead, noteFile, openTail, putApart, sessionBytes, shiftKey, startOf, sumsBefore, trim, turnBytes } from "../mods/agent-threads/budget.js";
import { fileKey } from "../mods/agent-threads/remote.js";
import { setup, Threads } from "./render-harness.js";

setup();
// It takes Herdr's packages in, which setup() stands in for (hold.js, landdue.js, shared.js).
const { HoldMethods } = await import("../mods/agent-threads/hold.js");

// Turn n of the whole session, with text of its own size.
const turn = (n, more = {}) => ({ n, v: 1, ts: 1793520000000 + n * 1000, prompt: `prompt ${n} ${"x".repeat(Math.max(0, n))}`, sender: { kind: "you" }, steps: [], after: [], ...more });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
// A session of `of` turns that holds the ones from `from` on, numbered from 1.
function open(from = 101, of = 150) {
  const s = { file: "/tmp/made-up.jsonl", srv: true, turns: range(from, of).map((n) => ({ ...turn(n), n: n - from + 1 })), version: 1, calls: new Map(), agents: new Map(), agentIds: new Map(), open: [], settled: 0 };
  openTail(s, from - 1);
  measure(s);
  return s;
}
const whole = (s) => [...allHeld(s.turns)].map((t) => t.n + droppedOf(s));
const named = (s) => [...allHeld(s.turns)].every((t) => t.prompt.startsWith(`prompt ${t.n + droppedOf(s)} `));
// The estimate kept up to date is the one a new count of every turn gives.
function weighs(s) {
  const kept = sessionBytes(s, 4);
  let sum = 0;
  for (const t of allHeld(s.turns)) { const [text, fixed] = turnBytes(t); sum += text + 4 * fixed; }
  sum += 4 * 140 * s.calls.size;
  expect(kept).toBe(sum);
  // Its number moved, not its text: none is measured again (past its time, measure stops at the second).
  expect(measure(s, 0)).not.toBeNull();
  expect(sessionBytes(s, 4)).toBe(sum);
}

test("a turn from before the run is found by its number below 1, and the run is as it was", () => {
  const s = open();
  const [a, b] = [turn(40), turn(100)];
  const v = s.version;
  expect([putApart(s, b), putApart(s, a)]).toEqual([true, true]);
  expect([a.n, b.n]).toEqual([-60, 0]);
  expect([turnBy(s.turns, -60) === a, turnBy(s.turns, 0) === b, holds(s, a), holds(s, b)]).toEqual([true, true, true, true]);
  expect([turnBy(s.turns, -59), turnBy(s.turns, 51), holds(s, { ...a })]).toEqual([undefined, undefined, false]);
  expect([s.turns.length, firstNo(s.turns), droppedOf(s)]).toEqual([50, 1, 100]);
  expect(whole(s)).toEqual([40, 100, ...range(101, 150)]);
  expect(s.version).toBeGreaterThan(v);
  expect([a.v, b.v].every((x) => x > v && x <= s.version)).toBe(true);
  weighs(s);
});

test("a turn the run holds, or none of the session's, is not put beside it, and one of the same number is replaced", () => {
  const s = open();
  expect([turn(101), turn(150), turn(151), turn(0), turn(-3)].map((t) => putApart(s, t))).toEqual([false, false, false, false, false]);
  expect(apartOf(s.turns)).toBeNull();
  const [old, fresh] = [turn(40), turn(40, { latest: "a later reply" })];
  putApart(s, old);
  putApart(s, fresh);
  expect(turnBy(s.turns, -60)).toBe(fresh);
  expect(whole(s)).toEqual([40, ...range(101, 150)]);
  weighs(s);
});

test("a page before moves them with the run, and one that the page reaches is in the run, once", () => {
  const s = open();
  const [a, b] = [turn(40, { answeredIn: 42, answeredBy: 45 }), turn(90, { answeredIn: 100 })];
  putApart(s, a);
  putApart(s, b);
  expect([a.answeredIn, a.answeredBy, b.answeredIn]).toEqual([-58, -55, 0]);
  const page = range(81, 100).map((n) => turn(n));
  expect(growHead(s, page)).toBe(20);
  expect(whole(s)).toEqual([40, ...range(81, 150)]);
  expect(named(s)).toBe(true);
  expect([a.n, a.answeredIn, a.answeredBy, holds(s, a)]).toEqual([-40, -38, -35, true]);
  expect([holds(s, b), turnBy(s.turns, 10) === page[9]]).toEqual([false, true]);
  weighs(s);
  // A link to the turn just before the run, number 0, moves too.
  const c = turn(60, { answeredIn: 80 });
  putApart(s, c);
  expect(c.answeredIn).toBe(0);
  growHead(s, [turn(80)]);
  expect(c.answeredIn).toBe(1);
  expect(growHead(s, range(1, 79).map((n) => turn(n)))).toBe(79);
  expect(apartOf(s.turns)).toBeNull();
  expect(whole(s)).toEqual(range(1, 150));
  weighs(s);
});

// The next time t gets a number, Herdr stops the work.
function stop(t) {
  const n = t.n;
  const put = (value) => Object.defineProperty(t, "n", { configurable: true, enumerable: true, writable: true, value });
  Object.defineProperty(t, "n", { configurable: true, enumerable: true, get: () => n, set: () => { put(n); throw new Error("interrupted"); } });
}
test("a page that Herdr stopped while it came leaves every number and link as it was, and comes whole the next time", () => {
  const page = () => range(81, 100).map((n) => turn(n));
  // A turn of the run has the version of its content too: its rows are not made again for a number.
  const all = (s) => [...allHeld(s.turns)].map((t) => [t.n, t.answeredIn ?? null, t.answeredBy ?? null, holds(s, t) && t.n > 0 ? contentOf(t) : 0]);
  for (const at of ["run", "first beside it", "second beside it"]) for (const again of ["the page alone", "a draw first"]) {
    const s = open();
    const [a, b] = [turn(40, { answeredIn: 42, answeredBy: 120 }), turn(60, { answeredIn: 80 })];
    putApart(s, a);
    putApart(s, b);
    Object.assign(s.turns[3], { answeredIn: 9, answeredBy: 50 });
    measure(s);
    const was = all(s);
    stop(at === "run" ? s.turns[30] : at === "first beside it" ? a : b);
    expect(() => growHead(s, page())).toThrow("interrupted");
    expect(all(s)).not.toEqual(was);
    if (again === "a draw first") {
      expect(mendHead(s)).toBe(0);
      expect([at, all(s)]).toEqual([at, was]);
      expect(s.turns.every((t) => t.v === s.version)).toBe(true);
      weighs(s);
      // Once: the next draw finds nothing to do.
      const v = s.version;
      expect([mendHead(s), s.version]).toEqual([0, v]);
    }
    expect(growHead(s, page())).toBe(20);
    expect(all(s).filter(([n]) => n < 1 || n > 20)).toEqual(was.map(([n, i, by, v]) => [n + 20, i == null ? null : i + 20, by == null ? null : by + 20, v]));
    expect([at, whole(s), named(s)]).toEqual([at, [40, 60, ...range(81, 150)], true]);
    weighs(s);
    // The panes' keys are to move by it once.
    expect(mendHead(s)).toBe(20);
    headDone(s);
    expect(mendHead(s)).toBe(0);
  }
});

test("once the list has the page, no call is left at which Herdr could stop before its figures are right", () => {
  const sums = { tools: 100, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, any: true, context: null, window: null };
  const s = open();
  openTail(s, 100, null, sums);
  const { max } = Math;
  let called = 0;
  Math.max = (...x) => { if (s.turns.length > 50) called++; return max(...x); };
  try { expect(growHead(s, range(81, 100).map((n) => turn(n, { tools: 1 })))).toBe(20); } finally { Math.max = max; }
  expect([called, droppedOf(s), sumsBefore(s).tools]).toEqual([0, 80, 80]);
});

test("turns let go, or a session opened again, after such a stop go by the right numbers", () => {
  const stopped = () => {
    const s = open();
    Object.assign(s.turns[40], { answeredIn: 45 });
    stop(s.turns[30]);
    expect(() => growHead(s, range(81, 100).map((n) => turn(n)))).toThrow("interrupted");
    return s;
  };
  // The links of a turn without its new number yet, and of one with it, are both of the numbers now.
  const cut = stopped();
  Object.assign(cut.turns[20], { answeredIn: 25 + 20 });
  expect(cutHead(cut, 10)).toBe(10);
  expect([cut.turns[10].answeredIn, cut.turns[30].answeredIn]).toEqual([15, 35]);
  expect([whole(cut), named(cut), mendHead(cut)]).toEqual([range(111, 150), true, 0]);
  const again = stopped();
  openTail(again, 100);
  const v = again.version;
  expect([mendHead(again), again.version]).toEqual([0, v]);
});

test("a turn that comes beside the run, or goes from there, after such a stop stays so", () => {
  for (const at of [5, 30, 49]) {
    const s = open();
    putApart(s, turn(40));
    putApart(s, turn(60));
    stop(s.turns[at]);
    expect(() => growHead(s, range(81, 100).map((n) => turn(n)))).toThrow("interrupted");
    expect(putApart(s, turn(50))).toBe(true);
    expect(dropApart(s, (t) => t.prompt.startsWith("prompt 60 "))).toBe(1);
    mendHead(s);
    expect([whole(s), named(s), apartOf(s.turns).size]).toEqual([[40, 50, ...range(101, 150)], true, 2]);
    weighs(s);
    expect(growHead(s, range(81, 100).map((n) => turn(n)))).toBe(20);
    headDone(s);
    expect([whole(s), named(s)]).toEqual([[40, 50, ...range(81, 150)], true]);
    weighs(s);
  }
});

test("turns that leave the run stay beside it when they are to be kept, with their weight", () => {
  const s = open(1, 150);
  const keep = new Set([s.turns[39], s.turns[89], s.turns[139]]);
  const [a, b, c] = keep;
  // Two calls still wait for their output, one of a turn that goes and one of a turn that stays.
  s.calls.set("call-go", { turn: s.turns[40] }).set("call-stay", { turn: a });
  measure(s);
  expect(cutHead(s, 100, keep)).toBe(100);
  expect(whole(s)).toEqual([40, 90, ...range(101, 150)]);
  expect(named(s)).toBe(true);
  expect([a, b, c].map((t) => holds(s, t))).toEqual([true, true, true]);
  expect([a.n, b.n, c.n]).toEqual([-60, -10, 40]);
  expect([...s.calls.keys()]).toEqual(["call-stay"]);
  weighs(s);
  // Those that went before stay as more go.
  expect(cutHead(s, 20)).toBe(20);
  expect(whole(s)).toEqual([40, 90, ...range(121, 150)]);
  weighs(s);
});

test("over the budget the turns beside the run go first, oldest first, and the run after them", () => {
  const s = open();
  for (const n of [40, 60, 90]) putApart(s, turn(n));
  const all = sessionBytes(s, 4);
  expect(trim(s, all, 4)).toBe(0);
  expect(whole(s).slice(0, 3)).toEqual([40, 60, 90]);
  expect(trim(s, all - 1, 4)).toBe(0);
  expect(whole(s).slice(0, 3)).toEqual([60, 90, 101]);
  weighs(s);
  const k = trim(s, all / 2, 4);
  expect(k).toBeGreaterThan(0);
  expect(apartOf(s.turns)).toBeNull();
  expect(whole(s)).toEqual(range(101 + k, 150));
  expect(sessionBytes(s, 4)).toBeLessThanOrEqual(all / 2);
  // A run of one turn is not cut, but what is beside it goes.
  const one = open(150, 150);
  putApart(one, turn(40));
  expect(trim(one, 1, 4)).toBe(0);
  expect(whole(one)).toEqual([150]);
});

test("a turn beside the run is let go of by name, and a session that starts over or is emptied has none", () => {
  const s = open();
  const v = s.version;
  expect(dropApart(s)).toBe(0);
  expect(s.version).toBe(v);
  for (const n of [40, 60]) putApart(s, turn(n));
  const put = s.version;
  expect(dropApart(s, (t) => t.n + droppedOf(s) === 40)).toBe(1);
  expect(s.version).toBeGreaterThan(put);
  expect(whole(s)[0]).toBe(60);
  weighs(s);
  for (const over of [() => openTail(s, 100), () => forgetSize(s), () => { const { turns } = s; gut(s); s.turns = turns; }]) {
    const x = turn(60);
    setApart(s.turns, [x]);
    over();
    expect([apartOf(s.turns), turnBy(s.turns, x.n - 100)]).toEqual([null, undefined]);
  }
});

test("a pane's key moves with its turn into the run and out of it, and goes with a turn that is not held", () => {
  const s = open(1, 150);
  const t = s.turns[39];
  cutHead(s, 100, new Set([t]));
  const apart = apartOf(s.turns);
  expect(["0:40", "md:0:40:2.1", "0:40:3"].map((k) => shiftKey(k, 0, 100, apart))).toEqual(["0:-60", "md:0:-60:2.1", "0:-60:3"]);
  expect([shiftKey("0:41", 0, 100, apart), shiftKey("0:40", 0, 100), shiftKey("0:140", 0, 100, apart), shiftKey("1:40", 0, 100, apart)]).toEqual([null, null, "0:40", "1:40"]);
  // A page of 20 comes, then one that has the turn.
  growHead(s, range(81, 100).map((n) => turn(n)));
  expect(shiftKey("0:-60", 0, -20, apartOf(s.turns))).toBe("0:-40");
  growHead(s, range(31, 80).map((n) => turn(n)));
  expect(shiftKey("0:-40", 0, -50, apartOf(s.turns))).toBe("0:10");
  expect(turnBy(s.turns, 10).prompt).toStartWith("prompt 40 ");
  // One let go of meanwhile.
  expect(shiftKey("0:-40", 0, -20, null)).toBeNull();
  // As a key of another pane it is kept only for a turn of its run.
  expect([mapKey("0:-40", [{ si: 0, by: 0 }]), mapKey("0:-40", [{ si: 1, by: 60 }])]).toEqual([null, "1:20"]);
});

test("a page whose oldest turn is one beside the run has it in the run, once", () => {
  const s = open();
  const t = turn(90);
  putApart(s, t);
  expect(growHead(s, range(90, 100).map((n) => turn(n)))).toBe(11);
  expect([apartOf(s.turns), holds(s, t), whole(s)]).toEqual([null, false, range(90, 150)]);
  weighs(s);
});

test("what the session says of the turns before its run is the same with some of them kept", () => {
  const [a, b] = [open(1, 150), open(1, 150)];
  for (const s of [a, b]) { for (const n of [100, 101, 102]) Object.assign(s.turns[n - 1], { prompt: "again", ts: 1793520100000 }); s.loaded = true; measure(s); }
  const size = () => { noteFile(b); const x = fileBytes(fileKey(b.on, b.file), 4); forgetFile(fileKey(b.on, b.file)); return x; };
  const all = size();
  cutHead(a, 101);
  cutHead(b, 101, new Set([b.turns[0], b.turns[99], b.turns[100]]));
  expect(whole(b).slice(0, 4)).toEqual([1, 100, 101, 102]);
  expect(idsBefore(a).size).toBe(1);
  expect([countsBefore(b), idsBefore(b), startOf(b), droppedOf(b)]).toEqual([countsBefore(a), idsBefore(a), startOf(a), 101]);
  // The whole session's estimate counts each turn once, wherever it is held or not.
  expect(size()).toBe(all);
  dropApart(b, (t) => t.n + 101 === 100);
  expect(size()).toBe(all);
  putApart(b, { ...turn(100), prompt: "again" });
  expect(size()).toBe(all);
});

test("a turn let go of from beside the run leaves nothing of it in the session", () => {
  const s = open(1, 60);
  const t = s.turns[9];
  t.steps = [{ k: "group", ids: ["call-a"], calls: [] }];
  const agent = { id: "a", st: "done" };
  s.calls.set("call-a", { turn: t });
  s.agents.set("call-a", agent);
  s.agentIds.set("a", agent);
  Object.assign(s, { open: [t], xTurn: t, updateAt: { turn: t }, guess: { turn: t } });
  measure(s);
  cutHead(s, 30, new Set([t]));
  expect([s.calls.size, s.agents.size, s.open.length, s.xTurn === t]).toEqual([1, 1, 1, true]);
  expect(dropApart(s)).toBe(1);
  expect([s.calls.size, s.agents.size, s.agentIds.size, s.open.length, s.xTurn, s.updateAt, s.guess]).toEqual([0, 0, 0, 0, null, null, null]);
  weighs(s);
});

test("a newer copy of the mod finds the turns an older one put beside the run", async () => {
  const s = open();
  putApart(s, turn(40));
  const newer = await import("../mods/agent-threads/core/held.js?newer");
  expect(newer.apartOf).not.toBe(apartOf);
  expect(newer.apartOf(s.turns)?.size).toBe(1);
  // Nothing that goes through the run or writes it out sees them.
  expect([Object.keys(s.turns).length, JSON.parse(JSON.stringify(s.turns)).length, apartOf(s.turns.slice())]).toEqual([50, 50, null]);
});

test("a pane's rows, calls and keys follow a turn out of the run and back in", () => {
  const s = open(1, 60);
  const t = s.turns[9];
  t.steps = [{ k: "group", ids: ["call-10"], calls: [] }];
  s.turns[10].steps = [{ k: "group", ids: ["call-11"], calls: [] }];
  const pre = `${fileKey(s.on, s.file)}#`;
  const p = Object.assign(Object.create(HoldMethods.prototype), { sessions: [s], calls: new Map([[`${pre}call-10`, 1], [`${pre}call-11`, 1]]), baseSizes: [], height: () => 1, putRows(rows) { this.baseRows = rows; } });
  p.baseRows = [...s.turns.map((x) => ({ kind: "head", key: `0:${x.n}`, si: 0, turn: x })), { kind: "md", key: "md:0:10:1", turnKey: "0:10", si: 0, turn: t }];
  const pane = { sessions: [s], sel: "0:10", topKey: "0:11", sweepLedger() {}, moveKeys(to) { this.sel = to(this.sel); this.topKey = to(this.topKey); } };
  const moved = (k) => { p.shiftRows(s, 0, k); p.dropTexts(s); Threads.prototype.shiftKeys.call(pane, 0, k); };
  cutHead(s, 30, new Set([t]));
  moved(30);
  expect([p.baseRows.length, p.baseRows[0].key, p.baseRows.at(-1).key, p.baseRows.at(-1).turnKey]).toEqual([32, "0:-20", "md:0:-20:1", "0:-20"]);
  expect(p.baseRows.every((r) => holds(s, r.turn))).toBe(true);
  expect([...p.calls.keys()]).toEqual([`${pre}call-10`]);
  expect([pane.sel, pane.topKey]).toEqual(["0:-20", null]);
  const page = range(5, 30).map((n) => turn(n));
  // The same turns as the ones that went, sent again.
  for (const x of page) Object.assign(x, { ts: 1793520000000 + x.n * 1000 });
  growHead(s, page);
  moved(-26);
  expect([p.baseRows.length, p.baseRows[0].key, p.baseRows.at(-1).key, pane.sel]).toEqual([32, "0:6", "md:0:6:1", "0:6"]);
  expect(p.baseRows.every((r) => holds(s, r.turn))).toBe(true);
});

test("the subagents that a turn beside the run started stay known", () => {
  const s = open(1, 60);
  s.turns[9].steps = [{ k: "group", ids: ["call-a"], calls: [] }];
  s.turns[10].steps = [{ k: "group", ids: ["call-b"], calls: [] }];
  for (const id of ["a", "b"]) { const r = { id, st: "done" }; s.agents.set(`call-${id}`, r); s.agentIds.set(id, r); }
  cutHead(s, 30, new Set([s.turns[9]]));
  expect([[...s.agents.keys()], [...s.agentIds.keys()]]).toEqual([["call-a"], ["a"]]);
});
