// bun test: the lines of a very long reply are counted over several draws, so that its turn has its
// words soon after a jump to it and not at the end of a long session's build (longturn.js).
import { afterEach, expect, test } from "bun:test";

import { fixture, pane, setup } from "./render-harness.js";
import { mdPreview } from "../mods/agent-threads/ui.js";

setup();
const { inSteps, replyPer, wholePreview, wordsReady } = await import("../mods/agent-threads/longturn.js");

const real = performance.now;
afterEach(() => { performance.now = real; });

const para = (i) => `Part ${i}. ${"The cart total is checked again after each change of the tax rate. ".repeat(6)}`;
const PROSE = Array.from({ length: 400 }, (_, i) => para(i)).join("\n\n");
const CODE = `\`\`\`js\n${Array.from({ length: 4000 }, (_, i) => (i % 9 ? `  a${i};` : "")).join("\n")}\n\`\`\``;
const LINES = 100000;
// What these tests need of a pane, and the characters in its line.
const bare = () => ({ width: 560, prefs: { textSize: 14 }, chars: () => 70, filterText: () => "" });
const PER = replyPer(bare());
// A clock that gives a draw one step, or a few.
const tick = (by) => { let clock = 0; performance.now = () => (clock += by); return () => clock; };

test("a reply counted in steps is the same as one counted in one go", () => {
  for (const text of [PROSE, `${PROSE.slice(0, 20000)}\n\n${CODE}\n\n- one\n- two\n\n\n${PROSE}\n\n\n`, `${CODE.slice(0, -4)}`, PROSE.replace(/\n/g, "\r\n"), "\n\n  \n"]) {
    tick(1);
    const p = bare();
    const turn = {};
    let got = null;
    let calls = 0;
    while (!got && calls < 500) { got = wholePreview(p, turn, text, LINES, 1); calls++; }
    expect(got).toEqual(mdPreview(text, LINES, PER, text.length));
    expect(calls).toBeGreaterThan(text.length > 1000 ? 5 : 0);
  }
});

test("line ends of other systems are read as new lines", () => {
  expect(mdPreview("one\r\ntwo\rthree\r\n", LINES, PER).md).toBe("one\ntwo\nthree");
});

test("a stop in the middle of a step loses that step alone", () => {
  const whole = mdPreview(PROSE, LINES, PER, PROSE.length);
  const p = bare();
  const turn = {};
  let calls = 0;
  // Herdr's stop comes at any place: here where a step looks at the clock, and below within its lines.
  performance.now = () => { if (calls++ % 3 === 1) throw new Error("interrupted"); return calls; };
  let got = null;
  let tries = 0;
  const places = [];
  while (!got && tries < 500) {
    tries++;
    try { got = wholePreview(p, turn, PROSE, LINES, 1); } catch { /* the next draw goes on */ }
    const at = p.longTurns.get(turn).at?.at ?? 0;
    places.push(at);
    // Lines a stopped step had put in already.
    if (!got && p.longTurns.get(turn).out) p.longTurns.get(turn).out.push("left by a stop");
  }
  expect(places.filter(Boolean)).toEqual(places.filter(Boolean).sort((a, b) => a - b));
  expect(got).toEqual(whole);
});

// The pane, and one of its closed turns with this reply.
async function longTurn(text) {
  const { v } = await pane(fixture("--extra", "3"));
  const r = v.rows().find((x) => x.kind === "turn" && x.shape?.md);
  const { replyText } = v;
  v.replyText = function (x) { return x === r.turn ? text : replyText.call(this, x); };
  v.shapes.delete(r.turn);
  v.shapeBudget = 12;
  return { v, turn: r.turn };
}

test("a turn with a very long reply takes no more of a draw than the draw has for texts, and has its words soon", async () => {
  const { v, turn } = await longTurn(PROSE);
  const at = tick(3);
  let draws = 0;
  let sh;
  do {
    v.shapeSpent = 0;
    const from = at();
    sh = v.shape(turn);
    draws++;
    expect(at() - from).toBeLessThan(40);
    expect(Boolean(sh.blank)).toBe(v.shapeStale);
    // What it took is not there for other turns in this draw.
    if (sh.blank) expect(v.shapeSpent).toBeGreaterThan(9);
  } while (sh.blank && draws < 50);
  expect(draws).toBeGreaterThan(2);
  expect(draws).toBeLessThan(15);
  expect(sh.reply.length).toBe(PROSE.split("\n").length);
  // Once it is there it costs nothing, and its reply is not held against it.
  v.shapeSpent = 0;
  expect(v.shape(turn)).toBe(sh);
  expect(v.shapeChars(turn, PROSE)).toBe(turn.prompt.length);
  // No time left in the draw: nothing is counted.
  const other = await longTurn(PROSE);
  other.v.shapeSpent = 1000;
  expect(wordsReady(other.v, other.turn, PROSE, LINES)).toBe(false);
  expect(other.v.longTurns?.get(other.turn)).toBe(undefined);
});

test("a stop at the very end of the count does not spoil what is counted", () => {
  // Blank lines over more than a step, at the cut: they are taken off at the end.
  const text = `\`\`\`js\n${`${"x".repeat(30)}\n`.repeat(900)}\`\`\`\n${"\n".repeat(1000)}end`;
  const lines = 901;
  const whole = mdPreview(text, lines, PER, text.length);
  expect(whole.cut).toBe(true);
  const p = bare();
  const turn = {};
  expect(inSteps(p, turn, text)).toBe(true);
  p.longTurns = new WeakMap([[turn, { text, per: PER, step: 10000, line: 32, over: null, done: null }]]);
  const { join } = Array.prototype;
  let stops = 2;
  Array.prototype.join = function (...a) { if (stops-- > 0) throw new Error("interrupted"); return join.apply(this, a); };
  let got = null;
  try {
    for (let i = 0; i < 4 && !got; i++) try { got = wholePreview(p, turn, text, lines); } catch (e) { if (e.message !== "interrupted") throw e; }
  } finally { Array.prototype.join = join; }
  expect(got).toEqual(whole);
});

test("a very long message with a very long reply has its words too, once the reply is counted", async () => {
  const { v, turn } = await longTurn(PROSE);
  turn.prompt = "kaz vel orin tam ".repeat(12000);
  v.shapeRate = 1e-3; // learned before: 200 ms for this message, more than any draw has for texts
  tick(0.01);
  let sh = null;
  for (let draw = 0; draw < 60 && !(sh && !sh.blank); draw++) { v.shapeSpent = 0; sh = v.shape(turn); }
  expect(Boolean(sh.blank)).toBe(false);
});

test("stops of its draws do not leave a turn with a very long reply at the start of its text", async () => {
  const { v, turn } = await longTurn(PROSE);
  // Herdr stops a draw that has read 300 of the reply's 799 lines. Its stop runs no finally, so the
  // turn being shaped stays set (shapecut.js). After two such stops a turn was held at 40 lines.
  const exec = RegExp.prototype.exec;
  let read = 0;
  let stops = 0;
  let was = null;
  RegExp.prototype.exec = function (s) {
    if (typeof s === "string" && s.startsWith("Part ") && ++read > 300) { was = v.shaping; throw new Error("interrupted"); }
    return exec.call(this, s);
  };
  let sh = null;
  try {
    for (let draw = 0; draw < 12 && !(sh && !sh.blank); draw++) {
      read = 0;
      v.shapeSpent = 0;
      v.shapeBudget = 1e6; // a draw that does not see its own end coming
      try { sh = v.shape(turn); } catch { stops++; v.shaping = was; }
    }
  } finally { RegExp.prototype.exec = exec; }
  expect(stops).toBeGreaterThan(0);
  expect(sh.reply.length).toBe(PROSE.split("\n").length);
});

test("another width, or more text, is counted anew", async () => {
  const p = bare();
  const turn = {};
  const one = wholePreview(p, turn, PROSE, LINES);
  expect(wholePreview(p, turn, PROSE, LINES)).toBe(one);
  // In a draw with no time left only what is counted as it is now is ready.
  Object.assign(p, { shapeMax: () => 12, shapeSpent: 12 });
  const ready = (text) => wordsReady(p, turn, text, LINES);
  expect(ready(PROSE)).toBe(true);
  p.width = 300;
  expect(ready(PROSE)).toBe(false);
  const per = replyPer(p);
  expect(per).toBeLessThan(PER);
  expect(wholePreview(p, turn, PROSE, LINES).lines).toBe(mdPreview(PROSE, LINES, per, PROSE.length).lines);
  const more = `${PROSE}\n\nOne more.`;
  expect([ready(PROSE), ready(more)]).toEqual([true, false]);
  expect(wholePreview(p, turn, more, LINES).md.endsWith("One more.")).toBe(true);
});

test("only a long reply that is drawn whole is counted in steps", async () => {
  const { v, turn } = await longTurn(PROSE);
  expect(inSteps(v, turn, PROSE)).toBe(true);
  expect(inSteps(v, turn, PROSE.slice(0, 9000))).toBe(false);
  expect(inSteps(v, turn, PROSE, true)).toBe(false);
  expect(inSteps(v, { ...turn, interrupted: true }, PROSE)).toBe(false);
  const { prefs } = v;
  v.prefs = { ...prefs, truncate: true };
  expect(inSteps(v, turn, PROSE)).toBe(false);
  v.prefs = prefs;
  v.filterText = () => "cart";
  expect(inSteps(v, turn, PROSE)).toBe(false);
});
