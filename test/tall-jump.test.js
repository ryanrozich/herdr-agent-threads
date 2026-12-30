// A jump to a turn taller than the pane shows the turn from its question on: centred, the question
// was above the top edge. A turn that fits is centred as before.
import { test, expect } from "bun:test";
import { draw, openAt, scripted, settleList, setup, simList } from "./render-harness.js";

setup();

const LIST_H = 600;
const TOP_BAND = 32; // shared.js
const PLACE = TOP_BAND - 1; // where a tall turn lands (main.js landTall)
const TALL = new Set([1, 40, 50, 60, 100]);
const words = (i) => Array.from({ length: 40 }, (_, k) => `Line ${k} of the long reply ${i}.`).join("\n\n");
const turn = (i) => {
  const ts = new Date(Date.UTC(2026, 10, 1, 9) + i * 1000).toISOString();
  return [{ k: "p", o: "human", t: i === 40 ? `<hc from="qa">check ${i}</hc>` : `Prompt ${i}: check order ${i}.`, ts }, { k: "t", t: TALL.has(i) ? words(i) : `Reply ${i}: the order is fine.` }, { k: "d", ts }];
};
// A settled chat of 100 turns, read at turn `from`.
async function chat(from, width = 560) {
  const { v, cx } = await scripted(Array.from({ length: 100 }, (_, i) => turn(i + 1)).flat());
  v.debug = false;
  // The harness measures every reply as a short one (fakeH): the long ones are 900 px here, and
  // turns 40 and 60 are 560 and 590 px with their messages.
  const { probed } = v;
  v.probed = (key, sig, size, cx) => {
    const n = Number(/^\w+:0:(\d+)$/.exec(key)?.[1]);
    const r = v.rows().find((x) => x.key === `0:${n}`);
    const whole = { 40: 560, 60: 590 }[n];
    const height = whole ? whole - r.shape.mdBase + v.foldCut(r) : 900;
    return probed.call(v, key, sig, TALL.has(n) ? { ...size, height: height * v.zoom() } : size, cx);
  };
  v.width = width; v.rootH = 700; v.listH = LIST_H;
  const sim = simList(v);
  openAt(v, cx, sim, width + 2);
  go(v, cx, from);
  settleList(v, cx, sim);
  cx.timers = [];
  return { v, cx, sim };
}
const go = (v, cx, n) => { v.command(`search:#${n}`, cx); v.command("escape", cx); };
// The turn's top and height on screen, from the last layout.
function where(sim, n) {
  const f = sim.last();
  const i = f.keys.indexOf(`0:${n}`);
  return { y: Math.round(f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off), h: f.sizes[i] };
}
// The turn's place in each draw from the one that takes the jump on.
function places(v, cx, sim, n) {
  const seen = [];
  for (let k = 0; k < 30; k++) { draw(v, cx); if (!v.scrollTo) seen.push(where(sim, n).y); cx.flush(k % 2 ? 48 : 16); }
  return seen;
}

const jumps = {
  number: (to) => (v, cx) => go(v, cx, to),
  home: () => (v, cx) => v.command("first", cx),
  next: () => (v, cx) => v.command("next", cx),
  before: () => (v, cx) => v.command("prev", cx),
};
for (const [how, from, to] of [["number", 20, 50], ["number", 80, 50], ["home", 80, 1], ["next", 49, 50], ["before", 51, 50]]) {
  for (const width of [560, 1200]) {
    test(`a jump (${how}) from turn ${from} to ${to}, taller than the list, lands on its question at ${width} px`, async () => {
      const { v, cx, sim } = await chat(from, width);
      jumps[how](to)(v, cx);
      const seen = places(v, cx, sim, to);
      expect(v.sel).toBe(`0:${to}`);
      expect(where(sim, to).h).toBeGreaterThan(LIST_H);
      // On screen in every frame (going up, the first has it at the list's edge), and under the
      // floating top from the second on. The first turn is as far down as the list starts.
      expect(seen[0]).toBeGreaterThanOrEqual(0);
      expect(seen[0]).toBeLessThan(LIST_H / 2);
      expect([...new Set(seen.slice(1))]).toEqual([to === 1 ? TOP_BAND : PLACE]);
    }, 60000);
  }
}

test("a turn that fits is centred as before", async () => {
  const { v, cx, sim } = await chat(80);
  go(v, cx, 45);
  const y = places(v, cx, sim, 45).at(-1);
  expect(Math.abs(y - (LIST_H - where(sim, 45).h) / 2)).toBeLessThanOrEqual(1);
}, 60000);

test("steps down with a key held show each tall turn's question, and the draw after a step is the turn it went to", async () => {
  const { v, cx, sim } = await chat(48);
  for (const n of [49, 50, 51]) {
    v.command("next", cx);
    draw(v, cx);
    // No timer of the landing has run: the key repeats before.
    if (n === 50) expect(where(sim, 50).y).toBe(PLACE);
  }
  expect(v.sel).toBe("0:51");
  cx.flush(48);
  draw(v, cx);
  const { y, h } = where(sim, 51);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y + h).toBeLessThanOrEqual(LIST_H);
}, 60000);

test("a jump that waited, with its turn held on screen meanwhile, lands on the question too", async () => {
  const { v, cx, sim } = await chat(80);
  go(v, cx, 50);
  v.scrollTo.held = true;
  expect(places(v, cx, sim, 50).at(-1)).toBe(PLACE);
}, 60000);

test("a turn that fits the list but not the room under the floating top is not put under it", async () => {
  const { v, cx, sim } = await chat(80);
  go(v, cx, 60);
  const y = places(v, cx, sim, 60).at(-1);
  const { h } = where(sim, 60);
  expect([h < LIST_H, h > LIST_H - TOP_BAND, y]).toEqual([true, true, PLACE]);
}, 60000);

test("the line over an agent's message comes along, and counts to the turn's height", async () => {
  const { v, cx, sim } = await chat(80);
  go(v, cx, 40);
  places(v, cx, sim, 40);
  const { keys, sizes } = sim.last();
  const line = keys.indexOf("0:40") - 1;
  expect([v.rows()[line].kind, v.rows()[line].turnKey]).toEqual(["afold", "0:40"]);
  const { y, h } = where(sim, 40);
  expect(y).toBe(PLACE + sizes[line]);
  // It fits without the line, and not with it.
  expect([h <= LIST_H - TOP_BAND, h + sizes[line] > LIST_H - TOP_BAND]).toEqual([true, true]);
}, 60000);
