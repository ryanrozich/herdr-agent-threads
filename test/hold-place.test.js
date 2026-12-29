// bun test: a Chat whose reader is not at the newest message keeps what is on screen where it is,
// to the px, while the older turns of a long session come in above it and are measured. The list
// keeps its offset in px, so a scroll back a frame later showed other parts of the session first,
// and a page that came in that frame took one of those for the reader's place, and lost it.
// Made-up sessions only, on Herdr's list as simList stands in for it.
import { afterEach, expect, test } from "bun:test";
import { H, fakeMachine, openAt, probeFrame, setup, simList } from "./render-harness.js";
import { claudeOn, cleanup, endServer, heldRead, idle, paneOn, session, sleep, waitFor } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

const LIST_H = 600;
const reply = (k) => Array.from({ length: 3 + (k % 9) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(2 + ((k * 7 + i) % 11))}`).join("\n\n");

// A long session with only its file's tail read, at its end; the rest comes with held.release().
// Each layout names its rows by their turn's prompt, since older turns give every turn a new
// number.
async function chat() {
  const held = heldRead();
  const m = fakeMachine("m1");
  claudeOn(m, session(400, { reply }));
  endServer("m1", { opts: held.opts });
  const { v, cx } = await paneOn("m1/t4", (v) => v.current()?.turns.length > 0);
  v.debug = false;
  v.listH = LIST_H;
  const sim = simList(v);
  const push = sim.frames.push.bind(sim.frames);
  sim.frames.push = (f) => push({ ...f, keys: f.keys.map((k) => String(k).replace(/(^|:)0:(\d+)(?=:|$)/, (_, a, n) => `${a}${v.current().turns[n - 1]?.prompt}`)) });
  openAt(v, cx, sim, 650);
  expect(Boolean(v.current().endTail)).toBe(true);
  const wheels = new Set();
  const wheel = (dy) => { sim.wheel(dy); wheels.add(sim.frames.length); };
  return { v, cx, sim, held, wheel, wheels, few: v.current().turns.length };
}
// The rows on screen in a layout: each one's top and bottom, in px from the list's top edge.
function onScreen(f) {
  const out = new Map();
  let y = -f.off;
  f.keys.forEach((k, i) => { if (y + f.sizes[i] > 0 && y < LIST_H) out.set(k, [y, y + f.sizes[i]]); y += f.sizes[i]; });
  return out;
}
// The layouts since `from`, with no wheel before them, that moved what was on screen: by how many
// px (the least of the rows both show, by either edge), or "gone" with no row in common.
function moves({ sim, wheels }, from) {
  const out = [];
  for (let i = from; i < sim.frames.length; i++) {
    if (wheels.has(i)) continue;
    const [a, b] = [onScreen(sim.frames[i - 1]), onScreen(sim.frames[i])];
    const by = [...a].filter(([k]) => b.has(k)).flatMap(([k, [y, z]]) => [b.get(k)[0] - y, b.get(k)[1] - z]);
    if (!by.length) out.push("gone");
    else { const least = by.reduce((x, y) => (Math.abs(y) < Math.abs(x) ? y : x)); if (Math.abs(least) > 1) out.push(Math.round(least)); }
  }
  return out;
}
// The rest of the session read, drawn until its rows are measured. each: run before every frame.
async function load(c, each = () => {}) {
  const { v, cx, held } = c;
  held.release();
  let still = 0;
  expect(await waitFor(() => {
    each();
    probeFrame(v, cx);
    still = !v.current().endTail && idle(v) && !v.rowJob && v.probeLeft === 0 ? still + 1 : 0;
    return still > 10;
  }, 30000)).toBe(true);
  expect(v.current().turns.length).toBeGreaterThan(c.few + 8);
}

for (const [name, act] of [
  ["scrolled up a little", (c) => c.wheel(200)],
  ["scrolled up further", (c) => c.wheel(900)],
  ["at the end with a message clicked", ({ v }) => { v.sel = v.turnKeys(v.allRows()).at(-1); v.follow = false; }],
]) test(`older turns that come in above move nothing for a reader ${name}`, async () => {
  const c = await chat();
  act(c);
  probeFrame(c.v, c.cx);
  const from = c.sim.frames.length;
  await load(c);
  expect(moves(c, from)).toEqual([]);
  expect(c.v.follow).toBe(false);
}, 60000);

test("only the reader's own scroll moves the list while older turns come in, up to the oldest held", async () => {
  const c = await chat();
  c.wheel(900);
  probeFrame(c.v, c.cx);
  const from = c.sim.frames.length;
  let n = 0;
  await load(c, () => { if (n++ % 3 === 0 && n < 60) c.wheel(60); });
  // On up, through the px row 0 had over while the rows above were measured (stayPad).
  const { v, cx } = c;
  const had = v.current().turns.length;
  expect(v.stayPad).toBeGreaterThan(0);
  for (let i = 0; i < 150 && v.current().turns.length < had + 100; i++) {
    c.wheel(400);
    probeFrame(v, cx);
    if (i % 5 === 0) { await sleep(5); await waitFor(() => { probeFrame(v, cx); return idle(v); }, 5000); }
  }
  expect(v.current().turns.length).toBeGreaterThanOrEqual(had + 100);
  expect(moves(c, from)).toEqual([]);
  expect(v.stayPad).toBe(0);
}, 60000);

test("back at the newest message no blank px are left above", async () => {
  const c = await chat();
  c.wheel(900);
  probeFrame(c.v, c.cx);
  await load(c);
  expect(c.v.stayPad).toBeGreaterThan(0);
  c.v.jumpLatest();
  for (let i = 0; i < 4; i++) probeFrame(c.v, c.cx);
  expect(c.v.stayPad).toBe(0);
  expect(c.sim.last().end).toBe(true);
}, 60000);
