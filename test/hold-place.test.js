// bun test: a Chat whose reader is not at the newest message keeps what is on screen where it is,
// to the px, while the older turns of a long session come in above it and are measured. The list
// keeps its offset in px, so a scroll back a frame later showed other parts of the session first,
// and a page that came in that frame took one of those for the reader's place, and lost it.
// Made-up sessions only, on Herdr's list as simList stands in for it.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { H, draw, fakeMachine, openAt, probeFrame, setup, simList } from "./render-harness.js";
import { CWD, ID, claudeOn, cleanup, endServer, heldRead, idle, older, paneOn, promptLine, replyLine, session, sleep, turnLines, waitFor } from "./endwin-harness.js";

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
// The same on a session whose first page is held to bytes (endwin.js FAR_FILL): a few of its turns
// first, the pages before them after held.release(), with no scroll.
async function chatOfFew() {
  const m = fakeMachine("m1");
  claudeOn(m, session(60, { reply: (k) => `${reply(k)} ${"and on ".repeat(1700)}` }));
  let release;
  const st = endServer("m1", { gate: new Promise((r) => { release = r; }) });
  const { v, cx } = await paneOn("m1/t4");
  v.debug = false;
  v.listH = LIST_H;
  const sim = simList(v);
  const push = sim.frames.push.bind(sim.frames);
  sim.frames.push = (f) => push({ ...f, keys: f.keys.map((k) => String(k).replace(/(^|:)0:(\d+)(?=:|$)/, (_, a, n) => `${a}${v.current().turns[n - 1]?.prompt}`)) });
  openAt(v, cx, sim, 650);
  const wheels = new Set();
  return { v, cx, sim, st, held: { release }, wheel: (dy) => { sim.wheel(dy); wheels.add(sim.frames.length); }, wheels, few: v.current().turns.length };
}
// The rows on screen in a layout: each one's top and bottom, in px from the list's top edge.
function onScreen(f) {
  const out = new Map();
  let y = -f.off;
  f.keys.forEach((k, i) => { if (y + f.sizes[i] > 0 && y < LIST_H) out.set(k, [y, y + f.sizes[i]]); y += f.sizes[i]; });
  return out;
}
// The layouts since `from`, with no wheel before them, that moved what was on screen: by how many
// px, or "gone". Told by the first row of a turn on screen in the layout before, by its top edge: a
// row's text is drawn from its top. One cut by the edge that ends in the upper half of the view is
// not the row held (noteStay): the one under it is, which fills more of the view. (A day's line can
// go as older turns of that day come in.)
function moves({ sim, wheels }, from) {
  const out = [];
  for (let i = from; i < sim.frames.length; i++) {
    if (wheels.has(i)) continue;
    const [a, b] = [onScreen(sim.frames[i - 1]), onScreen(sim.frames[i])];
    const turns = [...a.keys()].filter((k) => /prompt|Prompt/.test(k));
    const [top, end] = a.get(turns[0]) ?? [0, 0];
    const first = (top < 0 && end < LIST_H / 2 ? turns[1] : null) ?? turns[0] ?? [...a.keys()][0];
    if (!b.has(first)) out.push("gone");
    else { const by = b.get(first)[0] - a.get(first)[0]; if (Math.abs(by) > 1) out.push(Math.round(by)); }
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

for (const [name, act] of [
  ["at the newest message", () => {}],
  ["scrolled up a little", (c) => c.wheel(200)],
  ["scrolled up further", (c) => c.wheel(900)],
]) test(`the pages that come after a first page held to bytes move nothing for a reader ${name}`, async () => {
  const c = await chatOfFew();
  expect(c.few).toBeGreaterThan(3);
  expect(c.few).toBeLessThan(12);
  act(c);
  // The turns held are measured first: what a row's own measure does to the rows round it is not
  // what this is about.
  for (let i = 0; i < 30; i++) { probeFrame(c.v, c.cx); await sleep(5); }
  const from = c.sim.frames.length;
  await load(c);
  expect(c.v.current().turns.length).toBeGreaterThanOrEqual(20);
  expect(older(c.st).length).toBeGreaterThan(0);
  expect(moves(c, from)).toEqual([]);
  expect(c.v.follow).toBe(name === "at the newest message");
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

test("a draw Herdr stops just after it laid the list out moves nothing for the reader", async () => {
  const c = await chat();
  c.wheel(900);
  probeFrame(c.v, c.cx);
  const from = c.sim.frames.length;
  const { v, cx, sim } = c;
  let own = 0;
  await load(c, () => {
    const off = sim.off;
    v.noteStay = () => { throw new Error("stopped"); };
    try { v.render(cx); } catch (e) { if (e.message !== "stopped") throw e; v.renderOpen = true; } finally { delete v.noteStay; }
    if (Math.abs(sim.off - off) > 1) own++;
  });
  expect(own).toBeGreaterThan(0);
  expect(moves(c, from)).toEqual([]);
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
  expect(Math.abs(c.sim.off - Math.max(0, c.sim.content() - LIST_H))).toBeLessThanOrEqual(1);
}, 60000);

// A reader up in the session with px over on row 0, which is out of view.
async function padded() {
  const c = await chat();
  c.wheel(900);
  probeFrame(c.v, c.cx);
  await load(c);
  expect(c.v.stayPad).toBeGreaterThan(0);
  return c;
}

// A turn halfway through what is loaded.
const mid = (v) => `0:${Math.round(v.current().turns.length / 2)}`;

for (const [name, go] of [
  ["the pins", (v, cx) => { v.sel = mid(v); expect(v.togglePin(v.sel, cx)).toBe(true); v.setView("pinned"); }],
  ["the outline", (v) => v.setOutline(true)],
  ["a search", (v) => { v.query = "prompt 3"; }],
]) test(`${name}, opened after older turns came in, start with no blank px`, async () => {
  const { v, cx } = await padded();
  go(v, cx);
  probeFrame(v, cx);
  v.rows();
  expect(v.stayPad).toBe(0);
  expect(v.slotsMemo[0]).toBe(Math.ceil(v.sizesMemo[0]));
}, 60000);

test("a jump's later asks do not take the reader to another turn after a trim gave the turns new numbers", async () => {
  const c = await padded();
  const { v, cx } = c;
  const s = v.current();
  cx.flush(200);
  v.scrollTo = { key: mid(v), how: "card" };
  draw(v, cx);
  cx.flush(16, 1);
  draw(v, cx);
  expect(cx.timers.some((x) => x.ms === 48)).toBe(true);
  const from = c.sim.frames.length;
  const k = 10;
  s.turns.splice(0, k);
  for (const t of s.turns) t.n -= k;
  v.trimmed(s, k);
  draw(v, cx);
  cx.flush(48, 1);
  for (let i = 0; i < 3; i++) draw(v, cx);
  expect(moves(c, from)).toEqual([]);
}, 60000);

// Each row of the last layout, by its key: its top in px from the list's top edge, and its height.
function places(sim) {
  const f = sim.last();
  let y = -f.off;
  return new Map(f.keys.map((k, i) => { const at = { y, h: f.sizes[i] }; y += f.sizes[i]; return [k.split(":")[0], at]; }));
}
// An open turn with a long message, a step group and a long code block, all rows measured, the
// reader still.
async function openTurn() {
  const words = "words that wrap over the line ";
  const code = Array.from({ length: 80 }, (_, i) => `const line${i} = ${i};`).join("\n");
  const file = claudeOn(fakeMachine("m1"), session(9, { reply }));
  const step = (i, type, content) => `${JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, 20)).toISOString(), type, message: type === "user" ? { role: type, content } : { id: `msg_s${i}`, model: "stub-1", role: type, type: "message", content, stop_reason: "tool_use" }, uuid: `00000000-0000-4000-a000-00000000000${i}` })}\n`;
  const steps = [1, 2, 3].map((i) => step(i, "assistant", [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `cart/part${i}.ts` } }]) + step(i + 3, "user", [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }]));
  appendFileSync(file, `${promptLine(10, Array.from({ length: 60 }, (_, i) => `Line ${i}. ${words}`).join("\n\n"))}\n${steps.join("")}${replyLine(10, `Intro.\n\n\`\`\`js\n${code}\n\`\`\`\n\n${words.repeat(200)}`)}\n${turnLines(11, 20, { reply })}`);
  endServer("m1", {});
  const { v, cx } = await paneOn("m1/t4", (v) => v.current()?.turns.length > 0);
  Object.assign(v, { debug: false, listH: LIST_H });
  const sim = simList(v);
  // Each part measured as high as the pane estimates it, so a part shown whole measures more.
  const probed = v.probed;
  v.probed = function (key, sig, size, cx) { const r = this.baseRows[this.baseIndex.get(key)]; probed.call(this, key, sig, r ? { ...size, height: this.estimate(r) * this.zoom() } : size, cx); };
  v.width = 650;
  expect(await waitFor(() => { probeFrame(v, cx); return Boolean(sim.last()); }, 10000)).toBe(true);
  openAt(v, cx, sim, 650);
  v.toggle("0:10", cx);
  v.toggleLine("0:10");
  expect(await waitFor(() => { probeFrame(v, cx); return !v.scrollTo && v.probeLeft === 0 && places(sim).has("ca") && places(sim).has("gp"); }, 10000)).toBe(true);
  for (let i = 0; i < 10; i++) probeFrame(v, cx);
  // Scrolled until the top of the row named is y px from the top edge.
  const put = (name, y) => { sim.wheel(y - places(sim).get(name).y); for (let i = 0; i < 4; i++) probeFrame(v, cx); expect(Math.abs(places(sim).get(name).y - y)).toBeLessThanOrEqual(1); };
  const click = (name) => { v.click(sim.last().keys.find((k) => k.startsWith(`${name}:`)), cx); for (let i = 0; i < 6; i++) probeFrame(v, cx); };
  return { sim, put, click };
}

for (const [what, name, row, y] of [
  ["Show all under a code block", "ca", "code", (p) => 100 - p.get("code").h],
  ["Show all of a long message", "you", "you", (p) => 200 - p.get("you").h],
  ["a step group cut by the top edge", "gp", "gp", () => -5],
]) test(`${what} opens below what is on screen, which stays`, async () => {
  const c = await openTurn();
  c.put(row, y(places(c.sim)));
  const [was, all] = [places(c.sim).get(row), c.sim.last().sizes.reduce((a, b) => a + b, 0)];
  c.click(name);
  expect(c.sim.last().sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(all + 20);
  expect(Math.abs(places(c.sim).get(row).y - was.y)).toBeLessThanOrEqual(1);
}, 60000);

test("Show less stays under the pointer", async () => {
  const c = await openTurn();
  c.click("ca");
  c.put("ca", 100);
  const { h } = places(c.sim).get("code");
  c.click("ca");
  expect(places(c.sim).get("code").h).toBeLessThan(h - 500);
  expect(Math.abs(places(c.sim).get("ca").y - 100)).toBeLessThanOrEqual(1);
}, 60000);

// Row 0 has px over, and the reader is less than a page from them, the row at the top edge partly
// above it: no scroll of Herdr's lands there exactly, so the px can only go once they show.
for (const [what, act] of [
  ["a taller pane", ({ v }) => { v.listH += 300; }],
  ["the reader's wheel", (c) => c.sim.wheel(30)],
]) test(`${what} near the blank px above the oldest turn moves the row on screen no further`, async () => {
  const c = await chat();
  c.wheel(900);
  probeFrame(c.v, c.cx);
  await load(c);
  const { v, cx, sim } = c;
  v.olderCheck = () => {};
  const top = () => sim.last().sizes[0];
  expect(v.stayPad).toBeGreaterThan(0);
  sim.wheel(sim.off - (v.stayPad + LIST_H + 200));
  for (let i = 0; i < 4; i++) probeFrame(v, cx);
  expect(v.stayPad).toBeGreaterThan(0);
  while (sim.off > top() + LIST_H - 40) { sim.wheel(40); probeFrame(v, cx); }
  const a = onScreen(sim.last());
  const off = sim.off;
  const from = sim.frames.length;
  act(c);
  const by = off - sim.off;
  for (let i = 0; i < 4; i++) probeFrame(v, cx);
  const [k, [y]] = [...a].find(([, [y]]) => y >= 0);
  expect(sim.frames.slice(from).map((f) => Math.round(onScreen(f).get(k)[0] - y - by))).toEqual(sim.frames.slice(from).map(() => 0));
}, 60000);
