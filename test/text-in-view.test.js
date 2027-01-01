// The turns in view have their text while the list is still being built: a long session's build
// takes many draws, and a reader who jumped looked at empty bubbles until its end.
import { test, expect } from "bun:test";
import { draw, dropTimers, scripted, setup, simList } from "./render-harness.js";
import { apply } from "../mods/agent-threads/core/turns.js";

setup();

// Ten minutes apart, so over several days: a build keeps rows only then (keptFrom).
const TURNS = 400;
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9) + s * 1000).toISOString();
const turns = (from, to) => Array.from({ length: to - from }, (_, k) => {
  const i = from + k;
  return [
    { k: "p", o: "human", t: `Step ${i + 1} of the cart page`, ts: at(600 * i) },
    { k: "t", t: `Step ${i + 1} is done. ${"The totals agree with the cart. ".repeat(12)}` },
    { k: "d", ms: 3000, ts: at(600 * i + 3) },
  ];
}).flat();
// A session whose rows are all in the list with no text yet, as after a load whose draws were
// stopped, at turn `n`: the jump there gave up its wait for them (scrollWait, textSince).
async function blankAt(n) {
  const { v, cx, s } = await scripted(turns(0, TURNS));
  const sim = simList(v);
  v.probeDue = () => [];
  v.width = 560; v.rootH = 700; v.listH = 600;
  v.shapeBudget = -1;
  draw(v, cx);
  for (let k = 0; v.rowJob && k < 100; k++) { cx.flush(0); draw(v, cx); }
  v.command(`search:#${n}`, cx);
  v.command("escape", cx);
  for (let k = 0; k < 60 && (v.rowJob || v.scrollTo); k++) { v.scrollWait = v.textSince = 1; cx.flush(120); draw(v, cx); }
  cx.flush(120);
  draw(v, cx);
  expect(v.staleRows.length).toBeGreaterThan(TURNS / 2);
  expect(inView(v).some((r) => r.key === `0:${n}`)).toBe(true);
  expect(blanks(v)).toBe(inView(v).length);
  dropTimers(v, cx);
  return { v, cx, s, sim };
}
const inView = (v) => v.rowsMemo.slice(...v.viewRange).filter((r) => r.kind === "turn");
const texts = (v) => v.baseRows.filter((r) => r.kind === "turn" && !r.shape.blank).length;
const blanks = (v) => inView(v).filter((r) => r.shape.blank).length;
// A build of every row, a few in each draw, whose time for texts is spent.
function build(v, cx) {
  v.rowsKey = null;
  v.buildMax = () => 0;
  draw(v, cx);
  expect(v.rowJob).toBeTruthy();
  v.shapeBudget = 12;
  v.shapeSpent = 100;
}

test("the turns in view get their text while a build goes on", async () => {
  const { v, cx } = await blankAt(200);
  build(v, cx);
  expect(blanks(v)).toBeGreaterThan(0);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  expect([inView(v).length > 0, blanks(v)]).toEqual([true, 0]);
  for (const r of inView(v)) expect(v.baseSizes[v.baseIndex.get(r.key)]).toBe(v.height(r));
  expect(inView(v)[0].shape.reply.join(" ")).toContain("is done.");
  // The build's own time for texts is as spent as it was.
  expect(v.shapeSpent).toBe(100);
});

// shapeBudget 0: a time for texts that is spent by one turn's.
// The first draw prepares one text (shapeInView), which the second then has for nothing.
test("a build's draws after its first give the turns in view a time of their own, once each", async () => {
  const { v, cx } = await blankAt(200);
  v.rowsKey = null;
  v.buildMax = () => 0;
  v.shapeBudget = 0;
  const seen = [];
  let last = null;
  for (let k = 0; k < 4; k++) { draw(v, cx); v.rows(); v.rows(); cx.flush(0); seen.push(texts(v)); last ??= inView(v).at(-1); }
  // One left for a later draw is not touched.
  expect([last.shape.blank, v.baseRows.includes(last)]).toEqual([true, true]);
  expect(v.rowJob).toBeTruthy();
  expect(seen).toEqual([0, 2, 3, 4]);
});

test("the text stays when the build's rows come in", async () => {
  const { v, cx } = await blankAt(200);
  build(v, cx);
  // Past the rows in view with none of their texts, so the build has them empty.
  for (let k = 0; k < TURNS && v.rowJob.from.row <= v.baseIndex.get("0:215"); k++) { v.textAt = v.renders + 1; cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  expect(blanks(v)).toBeGreaterThan(0);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(blanks(v)).toBe(0);
  let done = false;
  for (let k = 0; k < TURNS && !done; k++) {
    cx.flush(0);
    draw(v, cx);
    done = !v.rowJob;
    expect(blanks(v)).toBe(0);
  }
  expect(done).toBe(true);
});

test("with no build, the turns in view get their text before those above them", async () => {
  const { v, cx } = await blankAt(200);
  v.shapeBudget = 0;
  const n = blanks(v);
  const seen = [];
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); seen.push(blanks(v)); }
  expect(v.rowJob).toBe(null);
  expect(seen.at(-1)).toBeLessThan(n);
  expect(v.baseRows.find((r) => r.key === "0:2").shape.blank).toBe(true);
});

test("a turn with images waits for the build, which makes their row, and those after it do not", async () => {
  const { v, cx } = await blankAt(200);
  const [first] = inView(v);
  first.turn.images = [{ path: "/tmp/a.png" }];
  build(v, cx);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  expect(inView(v).filter((r) => r.shape.blank).map((r) => r.key)).toEqual([first.key]);
});

test("a build for a new width leaves the turns in view as they are until its rows come in", async () => {
  const { v, cx } = await blankAt(200);
  v.shapeBudget = 1e9;
  for (let k = 0; k < 20 && v.staleRows.length; k++) { cx.flush(0); draw(v, cx); }
  expect(blanks(v)).toBe(0);
  const was = new Map(inView(v).map((r) => [r.key, r.shape]));
  v.width = 420;
  build(v, cx);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  const rows = inView(v).filter((r) => was.has(r.key));
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect(r.shape).toBe(was.get(r.key));
});

// A piece of the session comes in, and the build keeps the rows before it. Its first two draws only
// size them, the second with the texts in view, and Herdr stops the third in a row's height: the
// kept rows are taken over again, now with their text, and so are their heights.
test("a row's height goes with its text when Herdr stops a build that keeps it", async () => {
  const { v, cx, s } = await blankAt(200);
  for (const e of turns(TURNS, 2 * TURNS)) apply(s, e);
  const real = performance.now;
  const { buildRows, buildMax, height } = v;
  let t = 0, building = false;
  v.shapeBudget = 12;
  v.buildMax = () => 0.5;
  v.buildRows = function (...a) { building = true; try { return buildRows.apply(this, a); } finally { building = false; } };
  performance.now = () => (building ? t : (t += 1));
  try {
    draw(v, cx);
    expect([Boolean(v.rowJob?.sizing), Boolean(v.rowJob?.from.own)]).toEqual([true, false]);
    cx.flush(0);
    draw(v, cx);
    expect([Boolean(v.rowJob?.sizing), Boolean(v.rowJob?.from.own), blanks(v)]).toEqual([true, false, 0]);
    v.height = () => { throw new Error("stopped"); };
    expect(() => draw(v, cx)).toThrow("stopped");
    v.renderOpen = true;
  } finally {
    performance.now = real;
    Object.assign(v, { buildRows, buildMax, height });
  }
  expect([v.rowJob.sizing, Boolean(v.rowJob.from.own)]).toEqual([null, false]);
  for (let k = 0; k < 3000 && (v.rowJob || v.cutUntil > performance.now()); k++) { cx.flush(1e4); draw(v, cx); }
  expect(v.rowJob).toBe(null);
  expect(inView(v).length).toBeGreaterThan(0);
  expect(v.baseRows.map((r, i) => [r.key, v.baseSizes[i]]).filter(([, h], i) => h !== v.height(v.baseRows[i]))).toEqual([]);
});

test("a text that takes longer than a draw has for texts waits for the build's end, and those after it do not", async () => {
  const { v, cx } = await blankAt(200);
  const [first] = inView(v);
  first.turn.prompt = "x ".repeat(50000);
  v.shapeLearn = () => {};
  v.shapeRate = 40 / 100000;
  build(v, cx);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  expect(inView(v).filter((r) => r.shape.blank).map((r) => r.key)).toEqual([first.key]);
  for (let k = 0; k < 2 * TURNS && (v.rowJob || v.staleRows.length); k++) { v.shapeSpent = 0; cx.flush(1e4); draw(v, cx); }
  expect(v.baseRows[v.baseIndex.get(first.key)].shape.blank).toBeFalsy();
});

test("a long text that is made already shows while the build goes on", async () => {
  const { v, cx } = await blankAt(200);
  const [first] = inView(v);
  first.turn.prompt = "x ".repeat(50000);
  v.shapeLearn = () => {};
  v.shapeRate = 40 / 100000;
  v.shapeBudget = 1e9;
  v.shapeSpent = 0;
  v.shape(first.turn);
  build(v, cx);
  for (let k = 0; k < 3; k++) { cx.flush(0); draw(v, cx); }
  expect(v.rowJob).toBeTruthy();
  expect(blanks(v)).toBe(0);
});

test("a reader part way down a turn keeps their place while the texts come in", async () => {
  const { v, cx, sim } = await blankAt(200);
  v.follow = false;
  sim.wheel(-47);
  draw(v, cx);
  draw(v, cx);
  const key = v.stay.key;
  const top = () => {
    const f = sim.last();
    return Math.round(f.sizes.slice(0, f.keys.indexOf(key)).reduce((a, b) => a + b, 0) - f.off);
  };
  const was = top();
  build(v, cx);
  const tops = [];
  for (let k = 0; k < 8; k++) { cx.flush(0); draw(v, cx); tops.push(top()); }
  expect([Boolean(v.rowJob), blanks(v)]).toEqual([true, 0]);
  expect(tops).toEqual(tops.map(() => was));
});

// The pause after a stopped draw: each draw in it is plain, and lays no text out of its own.
const pause = (v) => { v.cutUntil = performance.now() + 5000; v.shapeBudget = 12; };

test("the turns in view get their text in the plain draws after a stopped one, and no others do", async () => {
  const { v, cx } = await blankAt(200);
  const before = texts(v);
  pause(v);
  for (let k = 0; k < 3; k++) { draw(v, cx); expect(v.light).toBe(true); cx.flush(16); }
  expect([inView(v).length > 0, blanks(v)]).toEqual([true, 0]);
  expect(texts(v) - before).toBeLessThanOrEqual(inView(v).length + 4);
  // With all of them there, no more draws are asked for.
  dropTimers(v, cx);
  const has = texts(v);
  const asked = v.wordsAt.draw;
  draw(v, cx);
  expect([v.light, texts(v), v.wordsAt.draw]).toEqual([true, has, asked]);
});

test("a plain draw stopped over its text leaves the rest of the texts to the end of the pause", async () => {
  const { v, cx } = await blankAt(200);
  pause(v);
  // A text Herdr stops the draw for: nothing of it is kept.
  const textInView = v.textInView;
  let tries = 0;
  v.textInView = () => { tries++; };
  draw(v, cx);
  expect(tries).toBe(1);
  v.renderOpen = true;
  for (let k = 0; k < 4; k++) { draw(v, cx); cx.flush(16); }
  expect([v.light, tries]).toEqual([true, 1]);
  expect(blanks(v)).toBe(inView(v).length);
  // The next pause is another one.
  v.textInView = textInView;
  pause(v);
  for (let k = 0; k < 3; k++) { draw(v, cx); cx.flush(16); }
  expect([v.light, blanks(v)]).toEqual([true, 0]);
});

test("a reader who follows, and rows on their way to another width, get no text in a plain draw", async () => {
  for (const other of [(v) => { v.follow = true; }, (v) => { v.staleRows = []; }]) {
    const { v, cx } = await blankAt(200);
    pause(v);
    other(v);
    draw(v, cx);
    expect([v.light, v.wordsAt]).toEqual([true, undefined]);
  }
});

// Turn 200's message, or its reply, is made long. rate: what an earlier long text took, in ms a character.
test("a long message in view waits for the end of the pause when it is the first one, or too long for a draw; a long reply does not", async () => {
  for (const [length, rate, waits, reply] of [[200000, null, true], [20000, null, false], [200000, 4e-5, false], [200000, 1e-4, true], [200000, null, false, true], [200000, 1e-4, false, true]]) {
    const { v, cx, s } = await blankAt(200);
    const turn = s.turns.find((x) => v.baseRows[v.baseIndex.get("0:200")].turn === x);
    const long = "word ".repeat(length / 5);
    const { replyText } = v;
    if (reply) v.replyText = function (x) { return x === turn ? long : replyText.call(this, x); };
    else turn.prompt = long;
    v.shapeRate = rate;
    pause(v);
    for (let k = 0; k < 4; k++) { draw(v, cx); cx.flush(16); }
    const left = inView(v).filter((r) => r.shape.blank).map((r) => r.key);
    // And the ones over it with it, as the jump that went to it is to be made again (landText).
    expect([length, rate, v.light, left]).toEqual([length, rate, true, waits ? ["0:198", "0:199", "0:200"] : []]);
    // Nothing asks for draws to try it again.
    dropTimers(v, cx);
    const asked = v.after;
    let asks = 0;
    v.after = (c, ms, fn) => { if (ms === 16) asks++; return asked.call(v, c, ms, fn); };
    draw(v, cx);
    expect([length, rate, asks]).toEqual([length, rate, 0]);
    if (rate || !waits) continue;
    // The guess is for the pause alone: a build over several draws (rows) gives it its text. Nothing of
    // the guess is kept on the pane, as a stop runs no finally that could take it back.
    v.cutUntil = 0;
    v.light = false;
    v.renders++;
    v.textInView(true);
    expect([length, v.baseRows[v.baseIndex.get("0:200")].shape.blank ?? false]).toEqual([length, false]);
  }
});

// Its lines are counted in steps, here a few in a draw: each draw of the pause asks for the next, and the
// last one for none.
test("a long reply in view is counted to its end in the pause", async () => {
  const { v, cx, s } = await blankAt(200);
  const turn = s.turns.find((x) => v.baseRows[v.baseIndex.get("0:200")].turn === x);
  const long = `${"word ".repeat(30)}\n\n`.repeat(1500);
  const { replyText } = v;
  v.replyText = function (x) { return x === turn ? long : replyText.call(this, x); };
  pause(v);
  // Room for its message, by FIRST_RATE, and not for the other turns.
  v.shapeBudget = 0.05;
  const asked = v.after;
  let asks = 0;
  v.after = (c, ms, fn) => { if (ms === 16) asks++; return asked.call(v, c, ms, fn); };
  let draws = 0;
  do { asks = 0; draw(v, cx); dropTimers(v, cx); draws++; } while (asks && draws < 200);
  expect([v.light, v.baseRows[v.baseIndex.get("0:200")].shape.blank ?? false]).toEqual([true, false]);
  expect(draws).toBeGreaterThan(3);
  expect(draws).toBeLessThan(200);
});

// A jump that landed before its text and was pushed away (landText): it is made again once that is there.
test("a turn that waits out of view to be jumped to again gets its text in the pause too", async () => {
  const { v, cx } = await blankAt(200);
  pause(v);
  for (let k = 0; k < 3; k++) { draw(v, cx); cx.flush(16); }
  const has = () => !v.baseRows[v.baseIndex.get("0:100")].shape.blank;
  expect([v.light, blanks(v), has()]).toEqual([true, 0, false]);
  v.landText = { key: "0:100", how: "center", landN: v.landN, wheels: v.wheelN ?? 0, moves: v.readerMoves ?? 0, holds: v.holds ?? 0, sel: v.sel };
  draw(v, cx);
  expect([v.light, has()]).toEqual([true, true]);
});

test("a jump that waits for its turn's text gets it in the pause", async () => {
  const { v, cx } = await blankAt(200);
  pause(v);
  for (let k = 0; k < 3; k++) { draw(v, cx); cx.flush(16); }
  v.landText = null;
  const has = () => !v.baseRows[v.baseIndex.get("0:100")].shape.blank;
  expect([v.light, blanks(v), has()]).toEqual([true, 0, false]);
  v.scrollTo = { key: "0:100", how: "center" };
  draw(v, cx);
  expect([v.light, has()]).toEqual([true, true]);
});
