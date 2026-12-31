// bun test: a reader deep in a long open reply keeps their place, and its parts keep their heights,
// when the list is made again, turns are let go, the pane goes to another width and back, or Herdr
// stops a draw. And a session opens although one turn's text is too long for any draw to shape.
// Herdr stops a draw at about 50 ms, at any call, with no catch and no finally. Here a stop is an
// error, and the marks it leaves are put back by hand. Made-up sessions only, on Herdr's list as
// simList stands in for it.
import { afterEach, expect, test } from "bun:test";
import { cutHead } from "../mods/agent-threads/budget.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { MD_MAX, mdChunks } from "../mods/agent-threads/ui.js";
import { H, draw, dropTimers, fakeH, openAt, paneWith, probeFrame, scripted, settleRows, setup, simList, stillAt } from "./render-harness.js";
import { cleanup, session, sleep } from "./endwin-harness.js";

setup();
afterEach(() => { cleanup(); H.listWindow = null; H.drawBetweenAsks = false; });

const STOP = new Error("stopped by Herdr");
const LIST_H = 600;
const words = (n) => "words that wrap over the line ".repeat(n);
// Long runs of prose with a code block after every eighth paragraph, and a table.
const LONG = Array.from({ length: 60 }, (_, i) => {
  if (i % 9 === 8) return `\`\`\`js\n${Array.from({ length: 3 + i }, (_, j) => `const y${i}_${j} = ${j};`).join("\n")}\n\`\`\``;
  if (i % 13 === 6) return "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
  return `Paragraph ${i} of the long reply, for ACME-${i}. ${words(1 + ((i * 7) % 25))}`;
}).join("\n\n");
const at = (i, s = 0) => new Date(Date.UTC(2026, 10, 1, 8, i, s)).toISOString();
const turnOf = (i, text) => [{ k: "p", o: "human", t: `Prompt ${i}`, ts: at(i) }, { k: "t", t: text }, { k: "d", ms: 1000, ts: at(i, 5) }];
const short = (i) => Array.from({ length: 1 + (i % 4) }, (_, k) => `Paragraph ${k} of reply ${i}. ${words(3 + k)}`).join("\n\n");

// A Chat of n turns, the one at `long` with the long reply, at its end. Each part's measure is near
// its estimate, the same for one part at one width. Each layout names its rows by their turn's
// prompt, since a trim gives every turn a new number.
async function chat(n = 14, long = 11) {
  const { v, cx, s } = await scripted(Array.from({ length: n }, (_, i) => turnOf(i, i === long ? LONG : short(i))).flat());
  Object.assign(v, { debug: false, listH: LIST_H });
  const sim = simList(v);
  Object.assign(v.scroll, { offset: () => ({ y: sim.off }), viewport_size: () => ({ height: v.listH }), content_size: () => ({ height: sim.content() }) });
  const push = sim.frames.push.bind(sim.frames);
  sim.frames.push = (f) => push({ ...f, keys: f.keys.map((k, i) => { const t = v.rowsMemo[i]?.turn; return t ? String(k).replace(/(^|:)\d+:\d+(?=:|$)/, `$1<${t.prompt}>`) : String(k); }) });
  const { probed } = v;
  v.probed = function (key, sig, size, cx) {
    const r = this.baseRows?.[this.baseIndex?.get(key.replace(/^(cmd|wyou):/, ""))];
    const part = r && (key.startsWith("cmd:") ? this.cmdFor(r) : r);
    let x = Number(sig.split("|")[0]);
    for (const c of key.replace(/\d+:\d+/, "")) x = (x * 31 + c.charCodeAt(0)) % 1009;
    probed.call(this, key, sig, part ? { ...size, height: Math.max(20, this.estimate(part) * (0.9 + (0.2 * x) / 1009)) * this.zoom() } : size, cx);
  };
  openAt(v, cx, sim, 650);
  const turn = s.turns[long];
  const c = { v, cx, s, sim, turn, key: () => `0:${s.turns.indexOf(turn) + 1}` };
  c.frames = (k) => { const from = sim.frames.length; for (; k > 0; k--) probeFrame(v, cx); return sim.frames.slice(from); };
  c.parts = () => v.baseRows.filter((r) => r.turn === turn && ["md", "codehead", "code"].includes(r.kind));
  v.toggle(c.key(), cx);
  c.frames(20);
  return c;
}
// The rows on screen in a layout: each one's top, in px from the list's top edge.
function onScreen(f) {
  const out = new Map();
  let y = -f.off;
  f.keys.forEach((k, i) => { if (y + f.sizes[i] > 0 && y < LIST_H) out.set(k, Math.round(y)); y += f.sizes[i]; });
  return out;
}
// The reader scrolled to px below the top of the long reply's part j, and what is on screen there.
function readAt({ v, sim, frames, parts }, j, px) {
  const f = sim.last();
  const i = v.rowIndex(parts()[j].key);
  sim.wheel(f.off - f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - px);
  frames(6);
  return onScreen(sim.last());
}
const tall = ({ v, parts }) => parts().findIndex((r) => r.kind === "md" && v.baseSizes[v.baseIndex.get(r.key)] > 450);

for (const px of [0, 40, 400]) test(`a list made again after a stopped row keeps a reader ${px} px into a tall part of an open reply there, in every layout`, async () => {
  const c = await chat();
  H.drawBetweenAsks = true;
  const place = readAt(c, tall(c), px);
  expect([...place.values()][0]).toBe(-px || 0);
  // The row at the top was stopped as it was drawn.
  Object.assign(c.v, { drawingRow: { key: c.v.topKey, lite: false }, listOpen: true });
  const gen = c.v.listGen ?? 0;
  const laid = c.frames(8).map((f) => JSON.stringify([...onScreen(f)]));
  expect(laid).toEqual(laid.map(() => JSON.stringify([...place])));
  expect([c.v.listGen - gen, c.v.scrollTo ?? null, c.v.landLate ?? null]).toEqual([1, null, null]);
}, 60000);

test("the reader's wheel after the stopped draw moves the place kept for the new list", async () => {
  const c = await chat();
  readAt(c, tall(c), 300);
  Object.assign(c.v, { drawingRow: { key: c.v.topKey, lite: false }, listOpen: true });
  c.sim.wheel(-50);
  c.frames(6);
  expect([...onScreen(c.sim.last()).values()][0]).toBe(-350);
}, 60000);

// Herdr lays a list out once its draw has returned, and may be asked for another draw before that.
test("rows above that change before the new list is laid out move nothing on screen", async () => {
  const c = await chat();
  const { v, cx } = c;
  const place = [...readAt(c, tall(c), 300)];
  Object.assign(v, { drawingRow: { key: v.topKey, lite: false }, listOpen: true });
  const window = H.listWindow;
  H.listWindow = () => null;
  v.render(cx);
  H.listWindow = window;
  v.baseSizes[1] += 500;
  v.fitKey = null;
  c.frames(6);
  expect([...onScreen(c.sim.last())]).toEqual(place);
}, 60000);

// The landing cuts a row short for one layout. Another draw before that layout has it takes the cut back.
for (const grow of [0, -20]) for (const wheel of [0, -50]) test(`a second draw before the new list is laid out keeps the place: rows above ${grow} px, wheel ${wheel}`, async () => {
  const c = await chat();
  const { v, cx, sim } = c;
  const [key, y] = [...readAt(c, tall(c), 300)][0];
  Object.assign(v, { drawingRow: { key: v.topKey, lite: false }, listOpen: true });
  v.baseSizes[1] += grow;
  v.fitKey = null;
  const window = H.listWindow;
  H.listWindow = () => null;
  v.render(cx);
  H.listWindow = window;
  if (wheel) sim.wheel(wheel);
  c.frames(8);
  expect([onScreen(sim.last()).get(key), v.landLate ?? null]).toEqual([y + wheel, null]);
}, 60000);

test("a trim, or a new turn, moves nothing for a reader deep in an open reply, whose parts are in every layout", async () => {
  const c = await chat();
  c.v.buildMax = () => 0; // a turn of the build in each draw
  const place = JSON.stringify([...readAt(c, tall(c), 200)]);
  const all = c.parts().length;
  const steps = { trim: () => c.v.trimmedAll(c.s, cutHead(c.s, 5)), "new turn": () => { for (const e of turnOf(20, short(3))) apply(c.s, e); c.s.version++; } };
  for (const [what, act] of Object.entries(steps)) {
    act();
    let over = 0;
    for (let k = 0; k < 40; k++) {
      const [f] = c.frames(1).slice(-1);
      if (c.v.rowJob) over++;
      expect([what, k, c.parts().length, JSON.stringify([...onScreen(f)])]).toEqual([what, k, all, place]);
    }
    expect(over).toBeGreaterThan(0);
  }
}, 60000);

test("an open reply's rows come in together, in the order of its text", async () => {
  const c = await chat();
  c.v.toggle(c.key(), c.cx);
  c.frames(4);
  expect(c.parts().length).toBe(0);
  c.v.toggle(c.key(), c.cx);
  c.v.buildMax = () => 0;
  let n = 0;
  for (let k = 0; k < 6 && !n; k++) { draw(c.v, c.cx); n = c.parts().length; }
  const text = c.parts().map((r) => (r.kind === "codehead" ? "" : r.src ?? r.seg.text));
  let from = 0;
  for (const x of text.filter(Boolean)) { const i = LONG.indexOf(x.slice(0, 60), from); expect(i).toBeGreaterThanOrEqual(from); from = i; }
  c.frames(6);
  expect([n > 20, c.parts().length]).toEqual([true, n]);
}, 60000);

test("a reader on the code block of an open reply stays there while the prose above gets its links in later draws", async () => {
  const c = await chat();
  const code = c.parts().findIndex((r) => r.kind === "codehead");
  const [top] = readAt(c, code, 0).keys();
  // One part's links in each draw.
  let left = 0;
  c.v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "ACME-(\\d+)", url: "https://example.com/ACME-$1" }] }));
  const { render } = c.v;
  c.v.render = function (cx) { left = 1; return render.call(this, cx); };
  const { linkOne } = c.v;
  c.v.linkOne = function (md) { left--; return linkOne.call(this, md); };
  c.v.shapeMax = () => (left > 0 ? 1e9 : -1);
  const linked = () => c.parts().slice(0, code).filter((r) => r.links > 0).length;
  const seen = new Set();
  for (let k = 0; k < 80; k++) { const f = c.frames(1).at(-1); seen.add(linked()); expect(onScreen(f).get(top)).toBe(0); }
  expect(seen.size).toBeGreaterThan(1);
  expect(linked()).toBe(c.parts().slice(0, code).filter((r) => r.kind === "md" && r.src.includes("ACME-")).length);
}, 60000);

test("a part measured for a width the pane has just left has that height when the pane goes back before its rows are built", async () => {
  const c = await chat();
  const { v, cx } = c;
  const r = c.parts()[tall(c)];
  const sig = v.partSig(r);
  // Not measured yet.
  v.meas.delete(r.key);
  v.baseSizes[v.baseIndex.get(r.key)] = v.height(r);
  v.sizesVer++;
  v.buildMax = () => 0;
  const est = v.height(r);
  // One layout has the pane's new width first and then the part's size.
  stillAt(v, 1000);
  v.fitColumn();
  Object.getPrototypeOf(v).probed.call(v, r.key, sig, { width: 300, height: (est - 44) * v.zoom() }, cx);
  draw(v, cx);
  draw(v, cx);
  expect(Boolean(v.rowJob)).toBe(true);
  stillAt(v, 650);
  c.frames(60);
  const row = v.baseRows[v.baseIndex.get(r.key)];
  expect([v.partSig(row) === sig, v.baseSizes[v.baseIndex.get(r.key)]]).toEqual([true, est - 44]);
}, 60000);

test("a pane back at its width before the rows for the other are built moves nothing, and draws no more", async () => {
  const c = await chat();
  const { v, cx } = c;
  const place = JSON.stringify([...readAt(c, tall(c), 200)]);
  v.buildMax = () => 0;
  stillAt(v, 1000);
  draw(v, cx);
  draw(v, cx);
  expect(Boolean(v.rowJob)).toBe(true);
  stillAt(v, 650);
  expect(c.frames(20).map((f) => JSON.stringify([...onScreen(f)])).filter((x) => x !== place)).toEqual([]);
  // The next frame is asked for by a 0 ms timer while rows are to be built.
  dropTimers(v, cx);
  draw(v, cx);
  expect([Boolean(v.rowJob), cx.timers.filter((t) => t.ms === 0).length]).toEqual([false, 0]);
}, 60000);

test("an open reply still getting its links gets them all when the pane goes to another width and back meanwhile", async () => {
  const c = await chat();
  const { v, cx } = c;
  let left = 0;
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "ACME-(\\d+)", url: "https://example.com/ACME-$1" }] }));
  const { render, linkOne } = v;
  v.render = function (cx) { left = 1; return render.call(this, cx); };
  v.linkOne = function (md) { left--; return linkOne.call(this, md); };
  v.shapeMax = () => (left > 0 ? 1e9 : -1);
  const want = c.parts().filter((r) => r.kind === "md" && r.src.includes("ACME-")).length;
  const linked = () => c.parts().filter((r) => r.links > 0).length;
  c.frames(3);
  expect(linked()).toBeLessThan(want);
  // The width changes before the timer that asks for the rest of the links runs.
  for (let k = 0; k < 9 && !(v.otherLeft > 0 && v.rowsKey !== "again"); k++) v.render(cx);
  v.buildMax = () => 0;
  stillAt(v, 1000);
  v.render(cx);
  expect([Boolean(v.rowJob?.owed), v.rowsKey === "again"]).toEqual([true, false]);
  stillAt(v, 650);
  c.frames(80);
  expect([linked(), v.rowJob ?? null]).toEqual([want, null]);
}, 60000);

for (const kind of ["an open turn's part", "a closed turn's reply"]) test(`a size Herdr stops halfway is used all the same: ${kind}`, async () => {
  const { v, cx } = await scripted(Array.from({ length: 8 }, (_, i) => turnOf(i, short(i))).flat());
  v.debug = false;
  v.width = 493;
  v.toggle("0:5", cx);
  settleRows(v, cx);
  dropTimers(v, cx);
  const open = kind.startsWith("an open");
  const rowKey = open ? "md:0:5:0" : "0:3";
  const r = v.baseRows[v.baseIndex.get(rowKey)];
  const part = open ? r : v.cmdFor(r);
  const est = v.height(r);
  const h = v.estimate(part) - 13;
  const { height } = v;
  v.height = (x) => { if (x.key === rowKey) throw STOP; return height.call(v, x); };
  expect(() => v.probed(part.key, v.partSig(part), { width: 300, height: h * v.zoom() }, cx)).toThrow(STOP);
  delete v.height;
  settleRows(v, cx);
  expect([v.measured(open ? part : v.cmdFor(v.baseRows[v.baseIndex.get(rowKey)])), v.baseSizes[v.baseIndex.get(rowKey)]]).toEqual([h, est - 13]);
}, 60000);

test("a pane back at a width again and again has its parts' measures there each time", async () => {
  const c = await chat();
  const none = [];
  for (let k = 0; k < 6; k++) for (const w of [440, 1000, 800, 650]) {
    stillAt(c.v, w);
    c.frames(12);
    none.push(c.parts().filter((r) => r.kind === "md" && c.v.measured(r) == null).length);
  }
  expect(none).toEqual(none.map(() => 0));
}, 60000);

test("a word longer than a view stays whole in every fence of one block", () => {
  const word = "x".repeat(5000);
  // A fence whose own lines leave no room, then one with the word; and a table whose header does.
  const head = `\`\`\`${"a".repeat(MD_MAX)}`;
  for (const md of [`${head}\none\n\`\`\`\n\`\`\`js\n${word}\n\`\`\``, `| ${"h".repeat(MD_MAX)} | b |\n|---|---|\n| 1 | 2 |\n\`\`\`js\n${word}\n\`\`\``]) {
    expect(mdChunks(md).filter((x) => x.includes(word)).length).toBe(1);
  }
});

test("a trimmed session read again from the top: the scrolls of a card opened just before are not made", async () => {
  const c = await chat();
  const { v, cx, s, sim } = c;
  v.trimmedAll(s, cutHead(s, 4));
  c.frames(10);
  cx.timers = [];
  const all = Array.from({ length: 14 }, (_, i) => turnOf(i, short(i))).flat();
  v.toggle(`0:${s.turns.length - 5}`, cx);
  for (let k = 0; k < 40 && !cx.timers.some((t) => t.ms === 48); k++) { v.render(cx); if (v.scrollTo) v.scrollTo.until = 0; }
  const late = cx.timers.filter((t) => t.ms === 48);
  expect(late.length).toBe(1);
  const asked = () => { const n = sim.asks; late[0].fn(cx); return sim.asks - n; };
  v.restart(s, true);
  const before = asked();
  for (const e of all) apply(s, e);
  Object.assign(s, { loaded: true, version: s.version + 1 });
  for (let k = 0; k < 3; k++) v.render(cx);
  expect([before, asked()]).toEqual([0, 0]);
}, 60000);

// A session of 12 turns, turn 10 with a reply whose shape is stopped in every draw that takes it whole.
test("a turn whose text no draw can shape does not keep the Chat under its opening, and is shaped again once its text changes", async () => {
  const file = session(12, { reply: (k) => (k === 10 ? `${words(20)}\n\n`.repeat(60) : short(k)) });
  let whole = 0;
  let stops = 0;
  const { v, cx } = await paneWith(file, (cx, v) => {
    Object.assign(v, { listH: LIST_H, debug: false });
    // Timers run once their time is up, as the full draw after a stopped one comes by a timer.
    cx.timer.after = (ms, fn) => cx.timers.push({ ms, fn, at: Date.now() + ms });
    // The read selects the newest turn in its own time, which shapes the turns too: Herdr stops that as well.
    v.followNewest = () => {};
    const { reshape } = v;
    v.reshape = function (turn, live, q, P, why, text) {
      if (turn.prompt === "prompt 10" && !P.truncate) {
        whole++;
        const { shaping } = this;
        if (stops >= 0) throw Object.assign(new Error("stopped"), { stop: () => { this.shaping = shaping; } });
      }
      return reshape.call(this, turn, live, q, P, why, text);
    };
  }, 0);
  simList(v);
  stillAt(v, 650);
  const { probeDue } = v;
  const due = new Map();
  v.probeDue = function () { const d = probeDue.call(this); for (const [p, sig] of d) due.set(p.key, [p, sig]); return d; };
  // A draw where one was asked for, as Herdr draws, and after a stopped one (the 120 ms timer).
  let asked = true;
  cx.notifyHook = () => { asked = true; };
  const frame = async () => {
    due.clear();
    if (asked) try {
      asked = false;
      v.render(cx);
      for (const [p, sig] of due.values()) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
    } catch (e) { if (!e.stop) throw e; e.stop(); v.renderOpen = true; stops++; asked = true; }
    await sleep(10);
    const now = cx.timers.filter((t) => !(t.at > Date.now()));
    cx.timers = cx.timers.filter((t) => t.at > Date.now());
    for (const t of now) t.fn(cx);
  };
  const row = () => v.baseRows?.find((r) => r.kind === "turn" && r.turn.prompt === "prompt 10");
  for (const end = Date.now() + 8000; Date.now() < end && !(v.opening?.done && row()?.shape.md);) await frame();
  expect([v.current().error ?? null, v.opening.done, stops, row().shape.rMore, row().shape.md?.length > 1000]).toEqual([null, true, 2, true, true]);
  // Its text changes: whole again.
  stops = -1;
  whole = 0;
  row().turn.after = [`${v.replyText(row().turn)} And one word more.`];
  row().turn.v = ++v.current().version;
  for (let k = 0; k < 20; k++) await frame();
  expect([whole > 0, row().shape.rMore]).toEqual([true, false]);
}, 60000);

test("a draw stopped in its build after a long turn was shaped keeps that shape: it is not made again", async () => {
  const c = await chat();
  const { v } = c;
  const t = c.s.turns[12];
  t.after = [words(3000)];
  v.unshape(t);
  let made = 0;
  const { reshape } = v;
  v.reshape = function (...a) { if (a[0] === t) made++; return reshape.apply(this, a); };
  v.rowsKey = null;
  const { buildRows } = v;
  v.buildRows = () => { throw STOP; };
  expect(() => v.render(c.cx)).toThrow(STOP);
  v.renderOpen = true;
  expect(made).toBe(1);
  v.buildRows = buildRows;
  await sleep(270);
  c.frames(10);
  expect([made, v.baseRows.some((r) => r.turn === t && r.shape?.md?.length > 1000)]).toEqual([1, true]);
}, 60000);
