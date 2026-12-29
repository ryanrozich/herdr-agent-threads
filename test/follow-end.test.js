// bun test: a Chat that follows shows the end of the session in every layout, not a frame later:
// as replies come in below, and as the older turns of a long session come in above while the
// agent goes on writing. The list keeps its offset in px, so a scroll to the end one frame after
// the rows changed showed another part of the session first.
// Made-up sessions only, on Herdr's list as simList stands in for it.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { H, fakeMachine, openAt, probeFrame, setup, simList, stillAt } from "./render-harness.js";
import { claudeOn, cleanup, endServer, heldRead, idle, paneOn, session, sleep, turnLines, waitFor } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

const LIST_H = 600;
// Replies of many sizes, most of them taller than a line and some taller than the list.
const reply = (k) => Array.from({ length: 3 + (k % 9) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(2 + ((k * 7 + i) % 11))}`).join("\n\n");
// How far each layout since `from` is off the end of the list, in px.
const slips = (sim, from) => sim.frames.slice(from).map((f) => Math.round(Math.max(0, f.sizes.reduce((a, b) => a + b, 0) - LIST_H) - f.off));

async function chat(n, st, until) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n, { reply }));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4", until);
  v.debug = false;
  v.listH = LIST_H;
  return { file, v, cx, sim: simList(v) };
}
// Turns a to b written one by one, with frames drawn after each as it is read.
async function write({ file, v, cx }, a, b) {
  for (let k = a; k <= b; k++) {
    appendFileSync(file, turnLines(k, k, { reply }));
    v.read(cx);
    for (let i = 0; i < 5; i++) { await sleep(20); probeFrame(v, cx); }
  }
}
const drawnUntil = (v, cx, done) => waitFor(() => { probeFrame(v, cx); return done() && idle(v); }, 30000);

test("replies that come in while the Chat follows leave every layout at the end", async () => {
  const c = await chat(130, {});
  openAt(c.v, c.cx, c.sim, 650);
  const from = c.sim.frames.length;
  await write(c, 131, 136);
  expect(await drawnUntil(c.v, c.cx, () => c.v.current().turns.at(-1).prompt === "prompt 136")).toBe(true);
  expect(slips(c.sim, from).filter((x) => Math.abs(x) > 1)).toEqual([]);
  expect(c.v.follow).toBe(true);
}, 60000);

test("older turns that come in above while the agent writes leave every layout at the end", async () => {
  const held = heldRead();
  const c = await chat(400, { opts: held.opts }, (v) => v.current()?.turns.length > 0);
  const { v, cx, sim } = c;
  // Only the file's tail is read so far.
  expect(Boolean(v.current().endTail)).toBe(true);
  const few = v.current().turns.length;
  openAt(v, cx, sim, 650);
  const from = sim.frames.length;
  await write(c, 401, 403);
  held.release();
  await write(c, 404, 408);
  expect(await drawnUntil(v, cx, () => !v.current().endTail && v.current().turns.at(-1).prompt === "prompt 408")).toBe(true);
  expect(v.current().turns.length).toBeGreaterThan(few + 8);
  expect(slips(sim, from).filter((x) => Math.abs(x) > 1)).toEqual([]);
  expect(v.follow).toBe(true);
}, 60000);

test("a reader who scrolled up is not pulled to the end by what comes in", async () => {
  const c = await chat(130, {});
  openAt(c.v, c.cx, c.sim, 650);
  c.sim.wheel(900);
  probeFrame(c.v, c.cx);
  const { key } = c.sim.last();
  await write(c, 131, 134);
  expect(await drawnUntil(c.v, c.cx, () => c.v.current().turns.at(-1).prompt === "prompt 134")).toBe(true);
  expect(c.sim.last().end).toBe(false);
  expect(c.sim.last().key).toBe(key);
  expect(c.v.follow).toBe(false);
}, 60000);

// What a new row takes is known only once the probe has drawn it: its estimate has a spare line.
// Shown at the estimate first, the list went up too far and dropped back a frame or two later.
test("each turn that comes in moves the Chat up once, never up and back", async () => {
  const c = await chat(130, {});
  const { v, cx, sim } = c;
  // Every part takes a line less than its estimate, as one whose text wraps no sooner.
  const { probed } = v;
  v.probed = function (key, sig, size, cx) {
    const r = this.baseRows?.[this.baseIndex?.get(key.replace(/^(cmd|wyou):/, ""))];
    const part = r && (key.startsWith("cmd:") ? this.cmdFor(r) : r);
    probed.call(this, key, sig, part ? { ...size, height: Math.max(20, this.estimate(part) - 22) * this.zoom() } : size, cx);
  };
  openAt(v, cx, sim, 650);
  for (let k = 131; k <= 136; k++) {
    const from = sim.frames.length - 1;
    await write(c, k, k);
    expect(await drawnUntil(v, cx, () => v.current().turns.at(-1).prompt === `prompt ${k}`)).toBe(true);
    for (let i = 0; i < 4; i++) probeFrame(v, cx);
    // The turn that was the last one, by its key at the start.
    const key = sim.frames[from].keys.at(-2);
    const tops = sim.frames.slice(from).map((f) => Math.round(f.sizes.slice(0, f.keys.indexOf(key)).reduce((a, b) => a + b, 0) - f.off));
    const moves = tops.slice(1).map((y, i) => y - tops[i]).filter(Boolean);
    expect({ k, moves: moves.length, up: moves.every((d) => d < 0) }).toEqual({ k, moves: 1, up: true });
  }
}, 60000);

test("what comes in shows within a few draws even when a height never comes", async () => {
  const c = await chat(130, {});
  const { v, cx, sim } = c;
  openAt(v, cx, sim, 650);
  // As an answer whose text is another one in every draw: always a part with no measure yet.
  v.partsWaiting = () => true;
  const rows = sim.last().keys.length;
  appendFileSync(c.file, turnLines(131, 131, { reply }));
  v.read(cx);
  await waitFor(() => v.current().turns.at(-1).prompt === "prompt 131", 10000);
  const from = Date.now();
  const shown = await waitFor(() => { probeFrame(v, cx); return sim.last().keys.length > rows; }, 3000);
  expect([shown, Date.now() - from < 1500]).toEqual([true, true]);
}, 60000);
