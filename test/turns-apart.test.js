// bun test: single turns held beside a session's run of turns (core/held.js, budget.js putApart),
// with none of the turns between: their numbers, their weight and the panes' keys as turns come
// and go. No pane puts one there yet. Made-up sessions only.
import { expect, test } from "bun:test";
import { allHeld, apartOf, firstNo, holds, setApart, turnBy } from "../mods/agent-threads/core/held.js";
import { cutHead, droppedOf, dropApart, forgetSize, growHead, gut, mapKey, measure, openTail, putApart, sessionBytes, shiftKey, trim, turnBytes } from "../mods/agent-threads/budget.js";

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
  // Another pane's key: a turn beside the run is one it does not hold.
  expect([mapKey("0:-40", [{ si: 0, by: 0 }]), mapKey("0:-40", [{ si: 1, by: 60 }])]).toEqual([null, "1:20"]);
});

test("the subagents that a turn beside the run started stay known", () => {
  const s = open(1, 60);
  s.turns[9].steps = [{ k: "group", ids: ["call-a"], calls: [] }];
  s.turns[10].steps = [{ k: "group", ids: ["call-b"], calls: [] }];
  for (const id of ["a", "b"]) { const r = { id, st: "done" }; s.agents.set(`call-${id}`, r); s.agentIds.set(id, r); }
  cutHead(s, 30, new Set([s.turns[9]]));
  expect([[...s.agents.keys()], [...s.agentIds.keys()]]).toEqual([["call-a"], ["a"]]);
});
