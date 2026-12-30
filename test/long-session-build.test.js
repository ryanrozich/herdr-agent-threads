// bun test: the rows of a session of thousands of turns are built in as few slices as the time
// allows, and a turn opened in it does not start the whole build again. In a real window Home in a
// session of 3,000 turns left the list where it was for minutes. Every slice counted the days of
// all the turns still to build, 15 ms of the 10 a slice has, so each slice built one turn. Then the
// rows waiting for their shape, put in a Set, took 60 to 100 ms: Herdr stopped the draw at 50, and
// every row was built anew, again and again. On the render harness (test/render-harness.js).
import { test, expect } from "bun:test";
import { inOrder, placesAfter } from "../mods/agent-threads/places.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { Threads, draw, dropTimers, scripted, settleRows, setup } from "./render-harness.js";

setup();

const ts = (n) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + n * 1000).toISOString();
const HOUR = 3600;
const ask = (i, every) => [{ k: "p", o: "human", t: `Ask ${i}`, ts: ts(i * every) }, { k: "t", t: `Reply ${i}.` }, { k: "d", ms: 1000, ts: ts(i * every + 5) }];
const dayRows = (rows) => rows.filter((r) => r.kind === "day").map((r) => [r.key, r.count]);

// n turns, one every so many seconds, whose rows are built a few turns a slice. looks: how often a
// build asked for a turn's day.
async function sliced(n, every, perSlice) {
  const { v, cx, s } = await scripted(Array.from({ length: n }, (_, i) => ask(i, every)).flat());
  v.debug = false;
  settleRows(v, cx);
  dropTimers(v, cx);
  const real = performance.now;
  let clock = real.call(performance) + 1e5;
  performance.now = () => clock;
  const o = { v, cx, s, looks: 0, slices: 0, back: () => { performance.now = real; delete v.turnRows; delete v.buildRows; } };
  for (const t of s.turns) {
    const day = t.day;
    Object.defineProperty(t, "day", { configurable: true, get: () => { o.looks++; return day; } });
  }
  v.buildMax = () => 10;
  v.turnRows = function (...a) { clock += 10 / perSlice; return Threads.prototype.turnRows.apply(this, a); };
  v.buildRows = function (...a) { o.slices++; return Threads.prototype.buildRows.apply(this, a); };
  o.start = () => { v.rowsKey = null; v.baseRows = null; v.rowJob = null; o.looks = 0; o.slices = 0; draw(v, cx); };
  o.end = () => { for (let k = 0; k < 400 && (v.rowJob || v.rowsKey == null); k++) { cx.flush(0); draw(v, cx); } expect(v.rowJob ?? null).toBe(null); };
  o.whole = () => { delete v.turnRows; const max = v.buildMax; v.buildMax = () => Infinity; try { return Threads.prototype.buildRows.call(v, v.status()); } finally { v.buildMax = max; } };
  return o;
}

test("a build in many slices looks at each turn's day a few times, not once for every slice after it", async () => {
  const o = await sliced(600, HOUR, 20);
  try {
    o.start();
    o.end();
    const { looks, slices } = o;
    expect(slices).toBeGreaterThan(15);
    // Counted in every slice, 600 turns in 30 slices were 9,000 looks more.
    expect(looks).toBeLessThan(600 * 5);
    expect(dayRows(o.v.baseRows)).toEqual(dayRows(o.whole()));
    expect(dayRows(o.v.baseRows).length).toBeGreaterThan(20);
    expect(dayRows(o.v.baseRows).reduce((n, [, c]) => n + c, 0)).toBe(600);
  } finally { o.back(); }
}, 60000);

test("a prompt that comes while the rows are built is in its day's count, and the build goes on", async () => {
  const o = await sliced(120, 1500, 10);
  try {
    o.start();
    const job = o.v.rowJob;
    // Far enough for the newest day's band to be begun.
    while (job.from.ti < 105) { o.cx.flush(0); draw(o.v, o.cx); }
    const { slices } = o;
    for (const e of ask(120, 1500)) apply(o.s, e);
    o.s.version++;
    o.end();
    expect(o.slices - slices).toBeLessThan(5);
    expect(dayRows(o.v.baseRows)).toEqual(dayRows(o.whole()));
    expect(dayRows(o.v.baseRows).reduce((n, [, c]) => n + c, 0)).toBe(121);
  } finally { o.back(); }
}, 60000);

test("a day that gains turns while the build has passed its band has them in its count, whatever the slices", async () => {
  // Days of 24 turns. The build stops in the last day; two turns come to it and thirty after them.
  for (const stopAt of [97, 105, 118]) {
    const o = await sliced(119, HOUR, 1);
    try {
      o.start();
      while (o.v.rowJob.from.ti < stopAt) { o.cx.flush(0); draw(o.v, o.cx); }
      for (let i = 119; i < 151; i++) for (const e of ask(i, HOUR)) apply(o.s, e);
      o.s.version++;
      o.end();
      expect([stopAt, dayRows(o.v.baseRows)]).toEqual([stopAt, dayRows(o.whole())]);
    } finally { o.back(); }
  }
}, 60000);

test("rows kept from the middle of a day, and the prompts after them built one a slice: the day counts all its turns", async () => {
  const o = await sliced(120, 1500, 1);
  try {
    settleRows(o.v, o.cx);
    o.slices = 0;
    for (let i = 120; i < 126; i++) for (const e of ask(i, 1500)) apply(o.s, e);
    o.s.version++;
    draw(o.v, o.cx);
    const { ti, before } = o.v.rowJob.from;
    expect([ti > 50, before > 1]).toEqual([true, true]);
    o.end();
    expect(o.slices).toBeGreaterThan(3);
    expect(dayRows(o.v.baseRows)).toEqual(dayRows(o.whole()));
    expect(dayRows(o.v.baseRows).reduce((n, [, c]) => n + c, 0)).toBe(126);
  } finally { o.back(); }
}, 60000);

test("a turn opened while other rows wait for their shape is put in place, and those rows move with it", async () => {
  const o = await sliced(60, 60, 1000);
  try {
    const { v, cx } = o;
    settleRows(v, cx);
    const at = (i) => v.baseIndex.get(`0:${i}`);
    const waiting = [50, 40, 30, 20, 10];
    v.staleRows = waiting.map(at);
    const rows = v.baseRows;
    o.slices = 0;
    v.shapeMax = () => -1;
    v.open.add("0:30");
    const key = v.rowsKey;
    // Herdr's engine takes 30 us for each number put in a Set: none for the rows that wait.
    const Real = globalThis.Set;
    let numbers = 0;
    globalThis.Set = class extends Real { add(x) { if (typeof x === "number") numbers++; return super.add(x); } };
    try { v.rows(); } finally { globalThis.Set = Real; }
    expect(numbers).toBe(0);
    expect(v.rowsKey === key).toBe(false);
    // The same list with one turn's rows changed: no build of every row.
    expect([v.baseRows === rows, o.slices]).toEqual([true, 0]);
    const kept = v.staleRows.map((i) => v.baseRows[i]);
    expect(kept.filter((r) => r.turn.n !== 30).map((r) => r.key)).toEqual(["0:10", "0:20", "0:40", "0:50"]);
    expect(v.staleRows).toEqual([...v.staleRows].sort((x, y) => x - y));
  } finally { o.back(); }
}, 60000);

test("places move with the rows put in, and come back in order", () => {
  expect(placesAfter([1, 4, 5, 6, 9], 4, 6, 3, [0, 2])).toEqual([1, 4, 6, 12]);
  expect(placesAfter([], 0, 0, 0, [])).toEqual([]);
  expect(placesAfter([0, 1, 2], 0, 0, -1, [])).toEqual([0, 1]);
  const same = [1, 2, 3];
  expect(inOrder(same)).toBe(same);
  expect([inOrder([]), inOrder([7])]).toEqual([[], [7]]);
  const back = [9, 5, 1];
  expect([inOrder(back), back]).toEqual([[1, 5, 9], [9, 5, 1]]);
  expect(inOrder([9, 5, 10, 11])).toEqual([5, 9, 10, 11]);
  // As a Set and a sort gave them.
  let x = 7;
  const rnd = (n) => { x = (x * 48271) % 2147483647; return x % n; };
  for (let k = 0; k < 3000; k++) {
    const n = 2 + rnd(30);
    const a = rnd(n);
    const z = a + rnd(n - a);
    const size = 1 + rnd(5);
    const d = size - (z - a + 1);
    const places = Array.from({ length: n }, (_, i) => i).filter(() => rnd(2));
    const fresh = Array.from({ length: size }, (_, i) => i).filter(() => rnd(2));
    const moved = new Set();
    for (const i of places) { if (i < a) moved.add(i); else if (i > z) moved.add(i + d); }
    for (const i of fresh) moved.add(a + i);
    expect(placesAfter(places, a, z, d, fresh)).toEqual([...moved].sort((p, q) => p - q));
  }
});

test("a turn closed again before its shape is made waits for it in its new place", async () => {
  const o = await sliced(20, 60, 1000);
  try {
    const { v, cx } = o;
    v.toggle("0:8", cx);
    settleRows(v, cx);
    v.shapes.delete(v.findTurn("0:8"));
    v.staleRows = [];
    v.shapeMax = () => -1;
    v.open.delete("0:8");
    v.rows();
    expect(v.staleRows.map((i) => v.baseRows[i].key)).toEqual(["0:8"]);
  } finally { o.back(); }
}, 60000);
