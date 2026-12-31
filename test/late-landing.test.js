// A jump down whose next draw comes late: the landing's timers (16, 48 and 120 ms) run with no
// draw between them, and the turn is still put where the jump points.
import { test, expect, afterEach } from "bun:test";
import { H, draw, openAt, scripted, settleList, setup, simList } from "./render-harness.js";

setup();
afterEach(() => { H.listWindow = null; });

const LIST_H = 600;
const turn = (i) => {
  const ts = new Date(Date.UTC(2026, 10, 1, 9) + i * 1000).toISOString();
  return [{ k: "p", o: "human", t: `Prompt ${i}: check order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the order is fine.` }, { k: "d", ts }];
};
// A settled chat of 300 turns, read at turn 100.
async function chat() {
  const { v, cx } = await scripted(Array.from({ length: 300 }, (_, i) => turn(i)).flat());
  v.debug = false;
  v.probeDue = () => [];
  v.width = 560; v.rootH = 700; v.listH = LIST_H;
  const sim = simList(v);
  openAt(v, cx, sim, 562);
  v.command("search:#101", cx);
  v.command("escape", cx);
  settleList(v, cx, sim);
  cx.timers = [];
  return { v, cx, sim };
}
const TO = "0:150";
const jumps = {
  rail: (v, cx) => v.railJump(TO, cx),
  outline: (v, cx) => { v.setOutline(true); draw(v, cx); v.leaveOutline(TO); },
  number: (v, cx) => { v.command("search:#150", cx); v.command("escape", cx); },
};
// The turn's top and height on screen, from the last layout.
function where(sim) {
  const f = sim.last();
  const i = f.keys.indexOf(TO);
  return { y: Math.round(f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off), h: f.sizes[i] };
}
// The draws up to the one that takes the jump's scroll: a turn just opened is shaped first.
function takeJump(v, cx) {
  cx.timers = [];
  draw(v, cx);
  for (let k = 0; v.scrollTo && k < 20; k++) { cx.flush(0); draw(v, cx); }
  expect(v.scrollTo).toBe(null);
}
// The jump, the draw that takes it, then no draw for `gap` ms while the timers come due in
// order; then a draw every 16 ms. Gives the turn's place after each draw past the gap.
async function jump(how, gap) {
  const { v, cx, sim } = await chat();
  jumps[how](v, cx);
  takeJump(v, cx);
  let now = 0;
  const due = new Map();
  const stamp = () => { for (const x of cx.timers) if (!due.has(x)) due.set(x, now + x.ms); };
  const advance = (ms) => {
    stamp();
    const end = now + ms;
    for (;;) {
      const [x] = cx.timers.filter((t) => due.get(t) <= end).sort((a, b) => due.get(a) - due.get(b));
      if (!x) break;
      cx.timers.splice(cx.timers.indexOf(x), 1);
      now = due.get(x);
      x.fn(cx);
      stamp();
    }
    now = end;
  };
  const seen = [];
  advance(gap);
  for (let k = 0; k < 12; k++) { draw(v, cx); seen.push(where(sim)); advance(16); }
  return { v, seen };
}

for (const how of ["rail", "outline"]) {
  test(`a jump down with the ${how} lands the turn on screen when the next draw is late`, async () => {
    const { v, seen } = await jump(how, 130);
    for (const at of seen) {
      expect(at.y).toBeGreaterThanOrEqual(0);
      expect(at.y).toBeLessThan(LIST_H);
    }
    // Where the landing points: level with the rail's tick, say, and not only somewhere on screen.
    expect(seen.at(-1).y).toBe(v.landed.y);
  });
}

// The draw comes between the 48 ms timer and the 120 ms one, so the landing's lift is still on
// for it: the turn shows that much lower for those frames, and level with the tick once it is off.
test("a jump whose draw comes while the lift is still on keeps the turn on screen", async () => {
  const { v, seen } = await jump("rail", 70);
  expect(v.landed.lift).toBeGreaterThan(0);
  expect(seen.filter((at) => at.y < 0 || at.y >= LIST_H)).toEqual([]);
  expect(seen.at(-1).y).toBe(v.landed.y);
});

// The timers of one delay, run as they come due.
const run = (cx, ms) => { const q = cx.timers.filter((x) => x.ms === ms); cx.timers = cx.timers.filter((x) => x.ms !== ms); for (const x of q) x.fn(cx); };

test("a jump whose draw is held between the last two timers lands where it points", async () => {
  const { v, cx, sim } = await chat();
  jumps.rail(v, cx);
  takeJump(v, cx);
  run(cx, 16);
  draw(v, cx);
  run(cx, 48);
  run(cx, 120);
  // Coming from below, the late landing's own frame has its lift on; the next is without it.
  draw(v, cx);
  run(cx, 0);
  draw(v, cx);
  expect(where(sim).y).toBe(v.landed.y);
});

test("a jump down by number is centred as ever when the next draw is late", async () => {
  const { seen } = await jump("number", 130);
  const { y, h } = seen.at(-1);
  expect(Math.abs(y - (LIST_H - h) / 2)).toBeLessThanOrEqual(1);
});

test("a wheel before the late draw keeps the reader's place", async () => {
  const { v, cx, sim } = await chat();
  jumps.rail(v, cx);
  takeJump(v, cx);
  run(cx, 16); run(cx, 48);
  sim.wheel(40);
  draw(v, cx);
  // The landing is not made: the turn is not put level with the tick under the reader's wheel.
  expect(where(sim).y).not.toBe(v.landed.y);
  expect(v.landLate).toBe(null);
});
