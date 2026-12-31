// bun test: the list of turns, on the render harness (test/render-harness.js): rows built and
// reshaped over several frames, the jump to the newest turn, sticking to the bottom, the key
// sheet, a press on a turn, the outline and the search's steps. Moved whole from
// render.test.js, in the order they had there; helpers that more than one render file uses are
// in test/render-shared.js.
import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  afterPress,
  draw,
  drawRange,
  dropTimers,
  fixture,
  frame,
  H,
  handlerAfterId,
  herdrVersion,
  keyEv,
  lastList,
  log,
  makeCx,
  mdSources,
  pane,
  paneWith,
  pinPane,
  rec,
  root,
  scripted,
  scrolled,
  settle,
  settleRows,
  setup,
  sliced,
  state,
  theme,
  views,
} from "./render-harness.js";
import {
  afterId,
  at,
  atBottom,
  longSession,
  quotePane,
  rowSig,
  runningFixture,
  settleCx,
} from "./render-shared.js";

setup();

// A transcript cut before its third prompt, and the rest, to append as a live session would.
function grownFixture() {
  const file = fixture("--only", "3");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const prompts = lines.map((l, i) => [JSON.parse(l), i]).filter(([j]) => j.type === "user" && !j.isMeta && (typeof j.message?.content === "string" || j.message?.content?.some?.((c) => c.type === "text"))).map(([, i]) => i);
  const cut = prompts[2];
  writeFileSync(file, `${lines.slice(0, cut).join("\n")}\n`);
  return { file, rest: `${lines.slice(cut).join("\n")}\n` };
}


test("mdParts keeps the texts used last: a long reply on screen is not split again while the probe walks hundreds of others", async () => {
  const { v } = await pane(fixture());
  const big = `${"| a | b |\n|---|---|\n"}${"| one | two |\n".repeat(400)}`;
  const first = v.mdParts(big);
  for (let i = 0; i < 1000; i++) {
    v.mdParts(`text ${i}`);
    if (i % 100 === 0) expect(v.mdParts(big)).toBe(first);
  }
  expect(v.mdParts(big)).toBe(first);
  expect(v.mdMemo.size).toBeLessThanOrEqual(400);
  expect(v.mdMemo.has("text 0")).toBe(false);
});

test("a row Herdr stopped while it drew is drawn as plain text, blank if that is stopped too, and in full again after the wait", async () => {
  const { v } = await pane(fixture("--extra", "2"));
  const rows = v.rows();
  const i = rows.findIndex((r) => r.kind === "turn" && r.shape?.md);
  const r = rows[i];
  expect(i).toBeGreaterThanOrEqual(0);
  const views0 = () => views.filter((x) => String(x.id).includes(r.key)).length;
  let drawn = 0;
  const item = v.item.bind(v);
  v.item = (t, x, ...rest) => { if (x.key === r.key) drawn++; return item(t, x, ...rest); };
  // Drawn in full: its reply is a TextView, and no draw is left open.
  let n = views0();
  drawRange(v, i, i + 1);
  expect(views0()).toBeGreaterThan(n);
  expect(v.drawingRow).toBe(null);
  // Herdr stopped its draw (the mark is still set when the list draws next): plain text.
  v.drawingRow = { key: r.key, lite: false };
  n = views0();
  drawRange(v, i, i + 1);
  expect(v.cutRows.get(r.key)).toMatchObject({ n: 1, blank: false });
  expect(views0()).toBe(n);
  expect(drawn).toBe(2);
  // Herdr's list asks only for its first row after a stopped draw, so the list gets a new id.
  expect(v.listGen).toBe(1);
  // Stopped again while plain, found by the next render: blank, not drawn at all.
  v.drawingRow = { key: r.key, lite: true };
  v.render(makeCx());
  expect(v.drawingRow).toBe(null);
  expect(v.listGen).toBe(2);
  drawn = 0;
  drawRange(v, i, i + 1);
  expect(v.cutRows.get(r.key)).toMatchObject({ n: 2, blank: true });
  expect(v.cutRows.get(r.key).until - performance.now()).toBeGreaterThan(9000);
  expect(drawn).toBe(0);
  // After the wait it is drawn in full again.
  v.cutRows.get(r.key).until = 0;
  n = views0();
  drawRange(v, i, i + 1);
  expect(drawn).toBe(1);
  expect(views0()).toBeGreaterThan(n);
});

test("a render Herdr stopped is followed by frames that neither reshape nor measure, then by full ones; an error is not taken for a stop", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  let probes = 0;
  const probeDue = v.probeDue.bind(v);
  v.probeDue = () => { probes++; return probeDue(); };
  v.render(cx);
  expect(v.renderOpen).toBe(false);
  expect(probes).toBe(1);
  v.renderOpen = true;
  v.render(cx);
  expect(v.light).toBe(true);
  expect(v.shapeMax()).toBe(-1);
  expect(probes).toBe(1);
  expect(v.renderCuts).toBe(1);
  expect(state.shared["threads.cuts"]).toMatchObject({ renders: 1, rows: 0 });
  v.cutUntil = 0;
  v.render(cx);
  expect(v.light).toBe(false);
  expect(probes).toBe(2);
  v.frame = () => { throw new Error("broken"); };
  expect(() => v.render(cx)).toThrow("broken");
  expect(v.renderOpen).toBe(false);
});

test("a render Herdr stopped is asked for again, and counted even when the next one is stopped too", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  let notes = 0;
  cx.notifyHook = () => { notes++; };
  // The watch is the 120 ms timer set up with the pane, not a timer asked for in a render,
  // which may never run when Herdr stops that render.
  const tick = cx.everies.find((x) => x.ms === 120);
  cx.timers = [];
  v.render(cx);
  expect(cx.timers.some((x) => x.ms === 1500 || x.ms === 250)).toBe(false);
  // Finished: the watch asks for nothing (the same timer redraws for the sticky day).
  v.stickyDue = false;
  v.scrollSeenAt = 0;
  notes = 0;
  tick.fn(cx);
  expect(notes).toBe(0);
  // Stopped (renderOpen left set): the watch asks for the next render once 250 ms have
  // gone, and then no more than once each 250 ms.
  v.render(cx);
  v.renderOpen = true;
  v.stickyDue = false;
  v.scrollSeenAt = 0;
  notes = 0;
  tick.fn(cx);
  expect(notes).toBe(0);
  v.renderAt -= 300;
  // No poke yet counts from 0 on the clock, which a test run alone can reach the tick before
  // 250 ms past: the last poke is put as far back as the draw.
  v.cutPokeAt = v.renderAt;
  tick.fn(cx);
  tick.fn(cx);
  expect(notes).toBe(1);
  v.cutPokeAt -= 300;
  tick.fn(cx);
  expect(notes).toBe(2);
  // The next render fails before the end of its frame: the stop is published all the same.
  const frame = v.frame;
  v.frame = () => { throw new Error("interrupted"); };
  expect(() => v.render(cx)).toThrow("interrupted");
  expect(state.shared["threads.cuts"]).toMatchObject({ renders: 1 });
  v.frame = frame;
});

test("one reshaping budget a draw, and less of it when the rest of the draw is slow", async () => {
  // About the budgets themselves: the pane's own slices.
  const { v, cx } = await pane(fixture("--extra", "2"), { sliced: true });
  v.render(cx);
  // A quick draw leaves the whole budget for reshaping and for a slice of a rows build; a
  // slow one splits what is left of 30 ms between them, each down to its floor.
  v.frameBase = 5;
  expect([v.shapeMax(), v.buildMax()]).toEqual([12, 10]);
  v.frameBase = 20;
  expect([v.shapeMax(), v.buildMax()]).toEqual([5, 5]);
  v.frameBase = 34;
  expect([v.shapeMax(), v.buildMax()]).toEqual([2, 3]);
  // Inside a draw, a second ask for the rows keeps what the first spent.
  v.renderOpen = true;
  v.shapeFrame = v.renders;
  v.shapeSpent = 9;
  v.shapeStart();
  expect(v.shapeSpent).toBe(9);
  // Outside a draw (a test asking for rows), each ask starts it again.
  v.renderOpen = false;
  v.shapeStart();
  expect(v.shapeSpent).toBe(0);
  // A finished draw records its cost apart from reshaping.
  v.frameBase = null;
  v.render(cx);
  expect(v.frameBase).toBeGreaterThanOrEqual(0);
});

test("a scroll to a place waits for the rows to settle, but not for more than 2 s", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.render(cx);
  const keys = v.turnKeys(v.rows());
  const calls = [];
  v.scroll = { scroll_to_bottom() {}, scroll_to_item(i, how) { calls.push([i, how]); } };
  Object.defineProperty(v, "shapeLeft", { get: () => 5, set() {}, configurable: true });
  v.scrollTo = { key: keys[0], how: "top" };
  cx.timers = [];
  v.render(cx);
  expect(v.scrollTo).not.toBe(null);
  v.scrollWait = Date.now() - 2100;
  v.render(cx);
  expect(v.scrollTo).toBe(null);
  cx.flush(20);
  expect(calls.length).toBeGreaterThan(0);
});

test("the jump to the newest turn that a stopped render took on is asked for again", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.render(cx);
  // The stopped render consumed toBottom before Herdr threw its frame away.
  v.toBottom = true;
  v.renderWant = { toBottom: true, scrollTo: null };
  v.toBottom = false;
  v.renderOpen = true;
  let asked = null;
  const frame = v.frame.bind(v);
  v.frame = (c, light) => { asked = v.toBottom; return frame(c, light); };
  v.render(cx);
  expect(asked).toBe(true);
});

test("rows left unshaped by stopped renders: past the draw's time the rest are not looked at, and the newest come first when following", async () => {
  const { v, cx } = await longSession(450);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  const s = v.current();
  // As after a load whose renders were all stopped: every row built, none shaped.
  for (const t of s.turns) v.unshape(t);
  v.staleRows = v.baseRows.map((r, i) => (r.kind === "turn" ? i : -1)).filter((i) => i >= 0);
  const n = v.staleRows.length;
  expect(n).toBeGreaterThan(400);
  v.follow = true;
  // A draw has time for 10 reshapes.
  let calls = 0, done = 0;
  const shape = v.shape;
  v.shape = function (...a) { calls++; return shape.apply(this, a); };
  const reshape = v.reshape;
  v.reshape = function (...a) { done++; const out = reshape.apply(this, a); this.shapeSpent = done >= 10 ? 1e9 : 0; return out; };
  // The draw's time is the counted one above, not the clock: shape() also adds its own
  // elapsed time, which on a slow CI runner could pass the 2 to 12 ms limit by itself.
  v.shapeBudget = 1e6;
  v.shapeSpent = 0;
  done = 0;
  calls = 0;
  v.shapeInView = () => {};
  expect(v.reshapeStale("idle")).toBe(true);
  expect(done).toBe(10);
  expect(calls).toBeLessThan(15);
  expect(v.staleRows.length).toBe(n - 10);
  expect(v.shapeLeft).toBeGreaterThan(0);
  // The ten shaped are the newest ten.
  const shaped = v.baseRows.map((r, i) => (r.kind === "turn" && !r.shape?.blank && v.shapes.get(r.turn)?.key != null ? i : -1)).filter((i) => i >= 0);
  const turnRows = v.baseRows.map((r, i) => (r.kind === "turn" ? i : -1)).filter((i) => i >= 0);
  expect(shaped).toEqual(turnRows.slice(-10));
});

test("the jump to the newest turn goes to the end every frame while the rows settle", async () => {
  const { v, cx } = await longSession(450);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  let bottoms = 0;
  v.scroll = { scroll_to_bottom() { bottoms++; }, scroll_to_item() {} };
  Object.defineProperty(v, "shapeLeft", { get: () => 5, set() {}, configurable: true });
  v.toBottom = true;
  // In the same frame, and for as long as they take.
  v.scrollWait = Date.now() - 60000;
  for (let f = 0; f < 3; f++) draw(v, cx);
  expect(bottoms).toBe(3);
  expect(v.toBottom).toBe(true);
});

test("a long session's rows are built over several frames, the old rows shown till then, and come out as one build would make them", async () => {
  // About the slices themselves: the pane's own.
  const { v, cx } = await longSession(450);
  sliced(v);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  const whole = rowSig(v);
  expect(whole.filter((r) => r.startsWith("day|")).length).toBe(3);
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  // Each reading of the clock moves it 2 ms: a slice is over after a few readings.
  performance.now = () => (fake += 2);
  try {
    v.rowsKey = null;
    v.rowBuild = null;
    const old = v.baseRows;
    draw(v, cx);
    expect(v.rowJob).not.toBe(null);
    expect(v.baseRows).toBe(old);
    let slices = 1;
    for (; slices < 400 && v.rowJob; slices++) draw(v, cx);
    expect(slices).toBeGreaterThan(2);
    expect(v.baseRows).not.toBe(old);
  } finally { performance.now = realPerf; }
  settleRows(v, cx);
  expect(rowSig(v)).toEqual(whole);
});

test("a rebuild sizes its rows inside the slice's time too, and the rows on screen stay until every new row has its height", async () => {
  // About the slices themselves: the pane's own.
  const { v, cx } = await longSession(450);
  sliced(v);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  const whole = rowSig(v);
  const height = v.height.bind(v);
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  let per = 0;
  let most = 0;
  // Building costs nothing on this clock, and each row's height 1 ms.
  performance.now = () => fake;
  let building = false;
  const step = v.buildStep.bind(v);
  v.buildStep = (...a) => { building = true; try { return step(...a); } finally { building = false; } };
  v.height = (r) => { fake += 1; if (building) per++; return height(r); };
  try {
    v.width = 520;
    const old = v.baseRows;
    draw(v, cx);
    expect(v.rowJob?.sizing).toBeTruthy();
    expect(v.baseRows).toBe(old);
    let slices = 1;
    for (; slices < 400 && v.rowJob; slices++) { per = 0; draw(v, cx); most = Math.max(most, per); }
    // A slice sizes 32 rows past its time at most, or the last few (SIZE_REST, 64) with them.
    expect(slices).toBeGreaterThan(5);
    expect(most).toBeLessThanOrEqual(96);
    expect(v.baseRows).not.toBe(old);
  } finally { performance.now = realPerf; v.height = height; v.buildStep = step; }
  v.width = 545;
  settleRows(v, cx);
  expect(rowSig(v)).toEqual(whole);
});

test("a long session whose read ends while its first rows still build selects the newest turn when the build is done", async () => {
  // The read's end selects the newest turn, but on a long session or a slow machine the first
  // rows build is still going over several frames then, so there is no turn to select yet.
  // Each reading of the clock moves it 2 ms here, so the build takes several slices anywhere.
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  performance.now = () => (fake += 2);
  let p;
  try { p = await pane(fixture("--extra", "300"), { sliced: true }); } finally { performance.now = realPerf; }
  const { v, cx } = p;
  expect(v.rowJob).not.toBe(null);
  expect(v.sel).toBe(null);
  expect(v.follow).toBe(true);
  let toEnd = 0;
  v.scroll = { scroll_to_bottom() { toEnd++; }, scroll_to_item() {} };
  settleRows(v, cx);
  cx.flush(16);
  expect(v.rowJob).toBe(null);
  const keys = v.turnKeys(v.rows());
  expect(keys.length).toBeGreaterThan(300);
  expect(v.sel).toBe(keys.at(-1));
  expect(v.follow).toBe(true);
  expect(toEnd).toBeGreaterThan(0);
});

test("a new turn in a long session rebuilds only from the last mark: the rows match a full build", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx, s } = await longSession(450);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  const froms = [];
  const build = v.buildRows.bind(v);
  v.buildRows = (status, from, until) => { froms.push(from?.ti ?? 0); return build(status, from, until); };
  const ts = new Date(Date.UTC(2026, 10, 3, 20, 0)).toISOString();
  apply(s, { k: "p", o: "human", t: "One more prompt about the tax line.", ts });
  apply(s, { k: "t", t: "The tax is now rounded once per cart." });
  apply(s, { k: "d", ts });
  s.version++;
  settleRows(v, cx);
  expect(froms.length).toBeGreaterThan(0);
  expect(froms[0]).toBeGreaterThan(300);
  const kept = rowSig(v);
  expect(kept.at(-1)).toContain("0:451");
  // From nothing: the same rows and heights, day counts included.
  v.rowBuild = null;
  v.rowsKey = null;
  froms.length = 0;
  settleRows(v, cx);
  expect(froms[0]).toBe(0);
  expect(rowSig(v)).toEqual(kept);
});

test("the probe takes the parts nearest the top of the pane first, walking out both ways", async () => {
  const { v, cx } = await longSession(300);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  v.meas = new Map();
  v.probeTries = new Map();
  v.probeQuiet = null;
  const turns = v.baseRows.filter((r) => r.kind === "turn");
  const mid = turns[150];
  v.topKey = mid.key;
  const at = v.baseIndex.get(mid.key);
  const due = v.probeDue();
  expect(due.length).toBe(16);
  expect(v.probeLeft).toBeGreaterThan(0);
  expect(due.every(([r]) => Math.abs(v.baseIndex.get(r.key.replace(/^cmd:/, "")) - at) <= 16)).toBe(true);
  // All measured: nothing due, within a few frames (the walk ends its pass, then one pass
  // finds nothing), and then the next call does not walk the rows again.
  for (const r of v.probeRows) v.meas.set(r.key, { sig: v.partSig(r), h: 20 });
  v.measVer = (v.measVer ?? 0) + 1;
  for (let i = 0; i < 6 && v.probeLeft !== 0; i++) expect(v.probeDue().length).toBe(0);
  expect(v.probeLeft).toBe(0);
  const visit = v.partSig.bind(v);
  let sigs = 0;
  v.partSig = (...a) => { sigs++; return visit(...a); };
  expect(v.probeDue().length).toBe(0);
  expect(sigs).toBe(0);
});

test("the Jump to latest pill floats while the end of the list is off screen, with a dot when a turn came in below", async () => {
  const { appendFileSync } = await import("node:fs");
  const { file, rest } = grownFixture();
  const { v, cx } = await pane(file);
  expect(v.current().turns.length).toBe(2);
  v.width = 380;
  const pillIds = () => { H.rec = []; v.pillView(theme); const ids = rec.filter((e) => e[0] === "id").map((e) => e[1]); H.rec = null; return ids; };
  // Reading the first turn, with the old last row still in view (as on the rig): no pill.
  v.sel = v.turnKeys(v.rows())[0];
  v.follow = false;
  drawRange(v, 0);
  expect(v.pillShown()).toBe(false);
  appendFileSync(file, rest);
  v.read(cx);
  await settle(v);
  expect(v.current().turns.length).toBe(3);
  // The next draw decides; the new row is off screen.
  expect(v.unseen).toBe("pending");
  v.stickyDue = false;
  drawRange(v, 0, v.rows().length - 1);
  expect(v.unseen).toBe(true);
  expect(v.stickyDue).toBe(true);
  // The end is off screen: the pill shows, with its dot, and the toast sits above it.
  expect(v.pillShown()).toBe(true);
  expect(pillIds()).toEqual(expect.arrayContaining(["th-latest-pill", "th-latest-pill-dot"]));
  H.rec = []; v.pillView(theme); const tip = rec.find((e) => e[0] === "tooltip")?.[1]; H.rec = null;
  expect(tip).toBe("New below · jump to latest (End)");
  // Left to right: the dot, a down arrow, then the label.
  H.rec = []; v.pillView(theme); const order = rec; H.rec = null;
  const at = (f) => order.findIndex(f);
  const dotAt = at((e) => e[0] === "id" && e[1] === "th-latest-pill-dot");
  const arrowAt = at((e) => e[0] === "svg" && String(e[1]).endsWith("/arrow-down.svg"));
  const labelAt = at((e) => e[0] === "child" && e[1] === "Jump to latest");
  expect(dotAt).toBeGreaterThan(-1);
  expect(arrowAt).toBeGreaterThan(dotAt);
  expect(labelAt).toBeGreaterThan(arrowAt);
  v.toast = { text: "x", at: 1 };
  H.rec = []; v.toastView(theme); const tb = rec.find((e) => e[0] === "bottom")?.[1]; H.rec = null;
  v.prefs = { ...v.prefs, keyHints: true };
  v.footerH = 38;
  H.rec = []; v.toastView(theme); const tb2 = rec.find((e) => e[0] === "bottom")?.[1]; H.rec = null;
  // Above the key hints and the status line (24 px).
  expect(tb2).toBe(38 + 24 + 6 + 28 + 10);
  expect(tb).toBeGreaterThan(38);
  v.toast = null;
  // Not in the outline or the Pinned view, and never in the header.
  v.outline = true;
  expect(v.pillShown()).toBe(false);
  v.outline = false;
  expect(v.headerButtons().some((b) => b[0] === "th-latest")).toBe(false);
  expect(v.sel).toBe(v.turnKeys(v.rows())[0]); // the selection stays where the reader is
  // A draw that reaches the end of the list clears it, and asks the timer to redraw.
  v.stickyDue = false;
  draw(v, cx);
  expect(v.unseen).toBe(false);
  expect(v.stickyDue).toBe(true);
  expect(v.pillShown()).toBe(false);
  // Off screen again with nothing new: the pill, no dot.
  drawRange(v, 0, v.rows().length - 1);
  expect(v.pillShown()).toBe(true);
  expect(pillIds()).not.toContain("th-latest-pill-dot");
  // End clears it too.
  v.unseen = true;
  v.action("latest", cx);
  expect(v.unseen).toBe(false);
});

test("no dot when the new end of the list draws on screen, or when the list follows the newest turn", async () => {
  const { appendFileSync } = await import("node:fs");
  for (const how of ["bottom", "follow"]) {
    const { file, rest } = grownFixture();
    const { v, cx } = await pane(file);
    v.follow = how === "follow";
    if (how === "bottom") v.sel = v.turnKeys(v.rows())[0];
    appendFileSync(file, rest);
    v.read(cx);
    await settle(v);
    expect(v.current().turns.length).toBe(3);
    v.stickyDue = false;
    draw(v, cx); // every row on screen
    expect(v.unseen).toBe(false); // the dot never showed
    // The rail redraws (its last turn on screen is the new one), not the dot.
    expect(v.railSeen.endsWith(`|${v.turnKeys(v.rows()).at(-1)}`)).toBe(true);
    if (how === "follow") expect(v.sel).toBe(v.turnKeys(v.rows()).at(-1));
  }
  // The reply to the newest turn counts as new too: its turn ends.
  const { v } = await scripted([{ k: "p", o: "human", t: "Fix the cart total", ts: at(0) }]);
  const before = v.newestSig();
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  apply(v.current(), { k: "t", t: "Fixed." });
  apply(v.current(), { k: "d", ms: 900, ts: at(1) });
  v.noteNew(before);
  expect(v.unseen).toBe("pending");
  v.noteNew(v.newestSig());
  expect(v.unseen).toBe("pending"); // nothing new since: unchanged
});

// Stick to the bottom, as a chat does: at the bottom the view stays pinned while a reply
// grows; scrolled up nothing moves; scrolling back down follows again.

test("stick to the bottom: at the bottom a growing reply keeps the view pinned to the end", async () => {
  const { appendFileSync } = await import("node:fs");
  const { file, rest } = runningFixture();
  const { v, cx } = await pane(file);
  expect(v.current().turns.length).toBe(3);
  expect(v.follow).toBe(true);
  atBottom(v, cx); // every row on screen: at the bottom
  expect(v.rows().at(-1).kind).toBe("tail");
  appendFileSync(file, rest);
  v.read(cx);
  await settle(v);
  expect(v.current().turns.length).toBe(3); // the same turn, its reply grown
  expect(v.toBottom).toBe(true);
  // Rows that grew some other way (a part measured taller) with the end off screen: back down,
  // and a later frame with the same rows (the terminal beside it drawing) does not undo that.
  atBottom(v, cx);
  v.sizesVer = (v.sizesVer ?? 0) + 1;
  drawRange(v, 0, v.rows().length - 1);
  expect(v.stickStep).toBe("repin");
  drawRange(v, 0, v.rows().length - 1);
  expect(v.stickStep).toBe("repin");
  v.applyStick();
  expect(v.toBottom).toBe(true);
  expect(v.follow).toBe(true);
  // The same rows with the end off screen and no scroll of the person's (the list got shorter
  // for a frame, or the pane's own scroll): following stays on.
  atBottom(v, cx);
  drawRange(v, 0, v.rows().length - 1);
  expect(v.stickStep ?? null).toBe(null);
  expect(v.follow).toBe(true);
});

test("stick to the bottom: scrolled up nothing moves, and scrolling back down follows again", async () => {
  const { appendFileSync } = await import("node:fs");
  const { file, rest } = grownFixture();
  const { v, cx } = await pane(file);
  atBottom(v, cx);
  const sel = v.sel;
  const n = () => v.rows().length;
  // The person scrolls up: the top row moves, the rows are the same. Following stops.
  drawRange(v, 1);
  scrolled(v, 0, n() - 1);
  expect(v.stickStep).toBe("unstick");
  expect(v.stickyDue).toBe(true);
  v.applyStick();
  expect(v.follow).toBe(false);
  // A new turn comes in: nothing moves, the selection stays, and the latest button gets its dot.
  appendFileSync(file, rest);
  v.read(cx);
  await settle(v);
  expect(v.current().turns.length).toBe(3);
  expect(v.toBottom).toBe(false);
  expect(v.sel).toBe(sel);
  expect(v.unseen).toBe("pending");
  drawRange(v, 0, n() - 1);
  expect(v.unseen).toBe(true);
  expect(v.stickStep ?? null).toBe(null);
  // The list gets taller with no scroll (a closed search field): the end shows, but nothing
  // follows and the selection stays.
  drawRange(v, 0);
  expect(v.stickStep ?? null).toBe(null);
  drawRange(v, 0, n() - 1);
  // Scrolling back down until the end shows: following starts again, on the newest turn,
  // with no scroll of the pane's own.
  scrolled(v, 1, n() - 1);
  scrolled(v, 2);
  expect(v.stickStep).toBe("restick");
  v.applyStick();
  expect(v.follow).toBe(true);
  expect(v.sel).toBe(v.turnKeys(v.rows()).at(-1));
  expect(v.toBottom).toBe(false);
  expect(v.unseen).toBe(false);
  // While a reply streams in the rows change on most frames: a scroll up still stops
  // following, and a scroll back down that reaches the end on a frame with new rows follows.
  atBottom(v, cx);
  drawRange(v, 2);
  scrolled(v, 1); // the person scrolls: the top row moves, the rows are the same
  v.sizesVer = (v.sizesVer ?? 0) + 1; // a read grew the reply
  drawRange(v, 1, n() - 1);
  expect(v.stickStep).toBe("unstick");
  // A read before the step is applied asked for the bottom: dropped with it.
  v.toBottom = true;
  v.applyStick();
  expect(v.follow).toBe(false);
  expect(v.toBottom).toBe(false);
  scrolled(v, 2, n() - 1); // scrolling back down
  v.sizesVer += 1;
  drawRange(v, 2);
  expect(v.stickStep).toBe("restick");
  v.applyStick();
  expect(v.follow).toBe(true);
});

test("stick to the bottom: arrows, opening a turn and a scroll of the pane's own are not fought", async () => {
  const { v, cx } = await pane(fixture("--only", "3"));
  atBottom(v, cx);
  const n = () => v.rows().length;
  // A step up at the bottom: the move stops following, and the end still on screen does not undo it.
  v.action("prev", cx);
  expect(v.follow).toBe(false);
  drawRange(v, 0);
  expect(v.stickStep ?? null).toBe(null);
  // Opening the newest turn: following stops, and the card growing below does not pull down.
  v.action("next", cx);
  expect(v.follow).toBe(true);
  atBottom(v, cx);
  v.toggle(v.sel, cx);
  expect(v.follow).toBe(false);
  // The pane's own scroll to the card is pending, then lands: the top row moves, the end comes
  // back on screen, and none of it counts as the person's.
  drawRange(v, 0, n() - 1);
  drawRange(v, 1);
  expect(v.stickStep ?? null).toBe(null);
  v.scrollTo = null;
  v.scrollBusyUntil = Date.now() + 500;
  drawRange(v, 0, n() - 1);
  drawRange(v, 1);
  expect(v.stickStep ?? null).toBe(null);
  // A key after a frame drops that frame's step: End wins over a scroll seen just before it.
  v.stickStep = "unstick";
  v.action("latest", cx);
  expect(v.stickStep).toBe(null);
  expect(v.follow).toBe(true);
  // A wheel scroll up while following stops it at once; a scroll down does not.
  v.listWheel({ delta: { x: 0, y: -30 } });
  expect(v.follow).toBe(true);
  v.listWheel({ delta: { x: 0, y: 30 } });
  expect(v.follow).toBe(false);
});

test("stick to the bottom: a list that fits, the Pinned view and the outline do not follow a growing reply", async () => {
  const { appendFileSync } = await import("node:fs");
  // A wheel over a list that fits the pane scrolls nothing, so it does not stop following.
  const { v, cx } = await pane(fixture("--only", "2"));
  v.listH = 2000;
  draw(v, cx);
  expect(v.rows()[0].kind).toBe("spacer");
  v.listWheel({ delta: { x: 0, y: 30 } });
  expect(v.follow).toBe(true);
  // A growing read pins the list, but not the Pinned view or the outline.
  for (const where of ["pinned", "outline"]) {
    const { file, rest } = runningFixture();
    const { v, cx } = await pane(file);
    draw(v, cx);
    if (where === "pinned") v.view = "pinned";
    else v.outline = true;
    v.follow = true;
    v.toBottom = false;
    appendFileSync(file, rest);
    v.read(cx);
    await settle(v);
    expect(v.toBottom).toBe(false);
  }
});

test("? opens a sheet of every key, grouped; Esc, ? or the close button shuts it, and the footer's ? keybindings opens it", async () => {
  const { keySheet } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await quotePane();
  v.width = 545;
  expect(v.footerHints().at(-1)).toEqual(["?", "keybindings"]);
  v.key(keyEv("?", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.keysOpen).toBe(true);
  const c = frame(v, cx);
  const ids = c.filter((e) => e[0] === "id").map((e) => e[1]);
  expect(ids).toEqual(expect.arrayContaining(["th-keys", "th-keys-list", "th-keys-close"]));
  const texts = c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  for (const [group, items] of keySheet("q")) {
    expect(texts).toContain(group);
    for (const [, what] of items) expect(texts).toContain(what);
  }
  // Esc closes it before anything else it would back out of (here the open turn).
  if (!v.open.has(v.sel)) v.toggle(v.sel, cx);
  v.key(keyEv("escape"), cx);
  expect(v.keysOpen).toBe(false);
  expect(v.open.has(v.sel)).toBe(true);
  // ? again closes it; Shift-/ is the same key.
  v.key(keyEv("/", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.keysOpen).toBe(true);
  v.key(keyEv("?", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.keysOpen).toBe(false);
  // The footer's "? keybindings" (with the key hints on) and the sheet's close button.
  v.prefs = { ...v.prefs, keyHints: true };
  const f = frame(v, cx);
  handlerAfterId(f, "th-keys-hint", "on_click")({}, cx);
  expect(v.keysOpen).toBe(true);
  const g = frame(v, cx);
  // An icon button sets more styles between its id and its handler than handlerAfterId scans.
  const at = g.findIndex((e) => e[0] === "id" && e[1] === "th-keys-close");
  g.slice(at).find((e) => e[0] === "on_click").at(-1)({}, cx);
  expect(v.keysOpen).toBe(false);
  // While the search field has the keyboard, ? types.
  v.action("filter", cx);
  v.key(keyEv("?", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.keysOpen).toBe(false);
  // Opening settings closes the sheet, and the sheet closes settings.
  v.action("escape", cx);
  v.action("keys", cx);
  v.action("settings", cx);
  expect([v.keysOpen, v.settingsOpen]).toEqual([false, true]);
  v.action("keys", cx);
  expect([v.keysOpen, v.settingsOpen]).toEqual([true, false]);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.keysOpen).toBe(true);
  // The card is as tall as its keys in a tall pane, and fits between header and footer in a short one.
  v.footerH = 38;
  // Six groups (the settings card's keys among them), 37 rows.
  v.rootH = 1400;
  expect(v.keySheetH(keySheet("q"))).toBe(36 + 20 + 6 * 22 + 37 * 25 + 5 * 12 + 8);
  v.rootH = 500;
  // Above the key hints and the status line (24 px).
  expect(v.keySheetH(keySheet("q"))).toBe(500 - 46 - 38 - 24 - 6);
});

// A press on the list, the pointer's moves while it is held, and the click the list sends on
// the release, as Herdr delivers them (window px).
function gesture(v, cx, key, { from = { x: 200, y: 500 }, to = from, count = 1 } = {}) {
  const calls = frame(v, cx);
  const ev = (p) => ({ position: p, local_position: p, bounds: { width: v.width, height: 800 }, modifiers: {} });
  handlerAfterId(calls, "threads-body", "on_mouse_down")({ ...ev(from), button: "left", click_count: count }, cx);
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    handlerAfterId(calls, "threads-body", "on_mouse_move")(ev({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }), cx);
  }
  v.click(key, cx);
}

test("a drag that selects text never closes or collapses anything; a click that does not move still does", async () => {
  const { v, cx } = await pane(fixture("--extra", "1", "--latest"));
  const t = v.current().turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `0:${t.n}`;
  v.open = new Set([key]);
  v.full.add(`l:${key}`);
  const lt = () => v.rows().find((r) => r.kind === "latest");
  expect(lt().all).toBe(true);
  // The owner's case: a drag up through the open update, released on it, on its Show less, on the
  // card's head or on the message above. Each one leaves everything as it was.
  for (const target of [lt().key, key, `you:${key}`, `rhead:${key}`]) {
    v.sel = null;
    gesture(v, cx, target, { from: { x: 120, y: 620 }, to: { x: 380, y: 410 } });
    expect(v.full.has(`l:${key}`)).toBe(true);
    expect(v.open.has(key)).toBe(true);
    expect(v.full.has(key)).toBe(false);
    // The turn is selected, so c and q act on it.
    expect(v.sel).toBe(key);
  }
  // A sideways drag along one line counts too.
  gesture(v, cx, lt().key, { from: { x: 100, y: 500 }, to: { x: 112, y: 500 } });
  expect(v.full.has(`l:${key}`)).toBe(true);
  // A double press selects a word and a triple press a paragraph: neither toggles.
  for (const count of [2, 3]) {
    gesture(v, cx, lt().key, { count });
    expect(v.full.has(`l:${key}`)).toBe(true);
    gesture(v, cx, key, { count });
    expect(v.open.has(key)).toBe(true);
  }
  // A press that moves a pixel or two is still a click: Show less closes the update, and a
  // click on the head closes the card.
  gesture(v, cx, lt().key, { from: { x: 200, y: 500 }, to: { x: 202, y: 501 } });
  expect(v.full.has(`l:${key}`)).toBe(false);
  gesture(v, cx, key);
  expect(v.open.has(key)).toBe(false);
  // A click after a drag is a click again: the next press starts afresh.
  gesture(v, cx, key, { from: { x: 120, y: 620 }, to: { x: 380, y: 410 } });
  expect(v.open.has(key)).toBe(false);
  gesture(v, cx, key);
  afterPress(cx);
  expect(v.open.has(key)).toBe(true);
});

// Issue 131: the first press of a double press on a closed turn's reply opened the turn, so
// the second press landed on whatever text took the reply's place, often the turn above.
test("a press on a closed turn selects it at once and opens it after the wait; a second press or a drag keeps it closed", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  draw(v, cx);
  const keys = v.turnKeys(v.rows());
  const closed = keys.filter((k) => !v.open.has(k) && v.rows().find((r) => r.key === k)?.kind === "turn");
  expect(closed.length).toBeGreaterThanOrEqual(3);
  const [a, b, c] = closed;
  v.sel = keys.find((k) => !closed.includes(k)) ?? null;
  // A single press: selected now, opened only once the wait is over.
  cx.timers = [];
  gesture(v, cx, a);
  expect([v.sel, v.open.has(a)]).toEqual([a, false]);
  expect(cx.timers.map((x) => x.ms)).toContain(300);
  afterPress(cx);
  expect(v.open.has(a)).toBe(true);
  // A double press: the first release would open it, the second press keeps it closed, and the
  // second release selects the turn under it, as a selection does.
  cx.timers = [];
  gesture(v, cx, b);
  gesture(v, cx, b, { count: 2 });
  afterPress(cx);
  expect([v.sel, v.open.has(b)]).toEqual([b, false]);
  // The second press lands on the turn above after all: nothing opens, that turn is selected.
  cx.timers = [];
  gesture(v, cx, c);
  gesture(v, cx, b, { count: 2 });
  afterPress(cx);
  expect([v.sel, v.open.has(b), v.open.has(c)]).toEqual([b, false, false]);
  // A press, then a drag before the wait is over: nothing opens.
  cx.timers = [];
  gesture(v, cx, c);
  gesture(v, cx, c, { from: { x: 120, y: 620 }, to: { x: 380, y: 410 } });
  afterPress(cx);
  expect(v.open.has(c)).toBe(false);
  // A press on another closed turn during the wait opens the first at once; the second
  // follows after its own wait.
  cx.timers = [];
  gesture(v, cx, b);
  gesture(v, cx, c);
  expect([v.open.has(b), v.open.has(c), v.sel]).toEqual([true, false, c]);
  afterPress(cx);
  expect(v.open.has(c)).toBe(true);
  // Enter opens at once: only the pointer waits.
  v.toggle(c, cx);
  v.toggle(b, cx);
  v.sel = b;
  v.key(keyEv("enter"), cx);
  expect(v.open.has(b)).toBe(true);
});

// From the review of #172: a key or a search after a press wins over the pending open.
test("a key or a search after a press on a closed turn wins: the turn is not opened behind it", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  draw(v, cx);
  const keys = v.turnKeys(v.rows());
  const closed = keys.filter((k) => !v.open.has(k) && v.rows().find((r) => r.key === k)?.kind === "turn");
  const [a, b] = closed;
  // Press, then j: j moves on, and the pressed turn stays closed.
  cx.timers = [];
  gesture(v, cx, a);
  v.key(keyEv("j"), cx);
  const moved = v.sel;
  expect(moved).not.toBe(a);
  afterPress(cx);
  expect([v.open.has(a), v.sel]).toEqual([false, moved]);
  // Press, Enter, Enter: opened by the first Enter, closed by the second, and left closed.
  cx.timers = [];
  gesture(v, cx, a);
  v.key(keyEv("enter"), cx);
  expect(v.open.has(a)).toBe(true);
  v.key(keyEv("enter"), cx);
  expect(v.open.has(a)).toBe(false);
  afterPress(cx);
  expect(v.open.has(a)).toBe(false);
  // Press, then Esc: closed.
  cx.timers = [];
  gesture(v, cx, a);
  v.key(keyEv("escape"), cx);
  afterPress(cx);
  expect(v.open.has(a)).toBe(false);
  // Press, then a command bound in keys.json (it comes through nextCommand, not key()): it
  // moves on, and the pressed turn stays closed.
  cx.timers = [];
  gesture(v, cx, a);
  v.command("next", cx);
  const next = v.sel;
  expect(next).not.toBe(a);
  afterPress(cx);
  expect([v.open.has(a), v.sel]).toEqual([false, next]);
  // Press, then a search started from its button (no key reaches the panel): closed.
  cx.timers = [];
  gesture(v, cx, b);
  v.action("filter", cx);
  afterPress(cx);
  expect(v.open.has(b)).toBe(false);
  v.filtering = false;
  // Press, then the turn is hidden by a search kept from before: not opened.
  v.filtering = true;
  cx.timers = [];
  gesture(v, cx, b);
  const other = v.findTurn(a).prompt.split(/\s+/).find((w) => w.length > 4 && !v.findTurn(b).prompt.includes(w) && !v.replyText(v.findTurn(b)).includes(w));
  v.query = other;
  v.rowsKey = null;
  expect(v.rows().some((r) => r.key === b)).toBe(false);
  afterPress(cx);
  expect(v.open.has(b)).toBe(false);
});

test("opening a turn scrolls to its card once its parts are measured, or after 400 ms when they never are", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--latest", "--langs"));
  const calls = [];
  v.scroll = { scroll_to_bottom() {}, scroll_to_item(i, how) { calls.push([i, how]); } };
  v.render(cx);
  cx.flush();
  const key = v.turnKeys(v.rows()).at(-3);
  v.toggle(key, cx);
  expect(v.scrollTo).toMatchObject({ key, how: "card" });
  expect(v.scrollTo.until).toBeGreaterThan(Date.now());
  // Still measuring: no scroll, and the pane looks again in 60 ms.
  calls.length = 0;
  cx.timers = [];
  v.render(cx);
  expect(v.scrollTo).toMatchObject({ key, how: "card" });
  expect(cx.timers.map((x) => x.ms)).toContain(60);
  cx.flush();
  expect(calls).toEqual([]);
  // A measure that never comes: once the wait is over it scrolls anyway, from the estimates.
  v.scrollTo.until = Date.now() - 1;
  v.render(cx);
  cx.flush();
  expect(v.scrollTo).toBe(null);
  expect(calls.at(-1)).toEqual([v.rows().findIndex((r) => r.key === key), "top"]);
});

test("a drag ending on Collapse under a long reply or on the strip under it does nothing; a click on Collapse closes the turn", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const turn = v.sessions.at(-1).turns.at(-1);
  turn.after = [readFileSync(join(root, "test/fixtures/long-reply.md"), "utf8").trim()];
  v.unshape(turn);
  const key = `${v.sessions.length - 1}:${turn.n}`;
  v.open = new Set([key]);
  v.rowsKey = null;
  const fold = v.rows().find((r) => r.kind === "fold");
  expect(fold.key).toBe(`fold:${key}`);
  gesture(v, cx, fold.key, { from: { x: 150, y: 300 }, to: { x: 260, y: 700 } });
  expect(v.open.has(key)).toBe(true);
  // The action bar: a drag that ends on Copy reply copies nothing.
  const copies = [];
  v.copyReply = (id) => copies.push(id);
  v.sel = key;
  v.pressX = v.barGeom(turn).copy[0] + 4;
  gesture(v, cx, `cp:${key}`, { from: { x: 150, y: 300 }, to: { x: 160, y: 720 } });
  expect(copies).toEqual([]);
  // Without the drag the same release on Collapse closes the turn, which stays selected.
  gesture(v, cx, fold.key);
  expect(v.open.has(key)).toBe(false);
  expect(v.sel).toBe(key);
  expect(v.scrollTo).toMatchObject({ key, how: "top" });
});
// The selected turn's fill and its bar, as drawn this frame.
function fillAndBar(calls) {
  return { fill: calls.filter(([n, x]) => n === "bg" && x === theme.selected).length, bar: calls.filter(([n, x]) => n === "w" && x === 2).length };
}

test("the selected turn has its bar and no fill, so Herdr's highlight always shows; a drag still notes the text selection", async () => {
  const { v, cx } = await pane(fixture("--extra", "1", "--latest"));
  const t = v.current().turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `0:${t.n}`;
  v.open = new Set([key]);
  v.sel = key;
  v.full.add(`l:${key}`);
  const md = v.rows().find((r) => r.kind === "md");
  const before = fillAndBar(frame(v, cx));
  expect(before.fill).toBe(0);
  expect(before.bar).toBeGreaterThan(0);
  // The drag starts: the fill goes as soon as the press has moved, before the release.
  let calls = frame(v, cx);
  const ev = (p) => ({ position: p, local_position: p, bounds: { width: v.width, height: 800 }, modifiers: {} });
  handlerAfterId(calls, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 600 }), button: "left", click_count: 1 }, cx);
  handlerAfterId(calls, "threads-body", "on_mouse_move")(ev({ x: 121, y: 601 }), cx);
  expect(v.textSel ?? null).toBe(null);
  handlerAfterId(calls, "threads-body", "on_mouse_move")(ev({ x: 300, y: 450 }), cx);
  expect(v.textSel).toBe(key);
  const now = fillAndBar(frame(v, cx));
  expect(now.fill).toBe(0);
  expect(now.bar).toBe(before.bar);
  // The release, and c, q and ? after it, keep it off: the highlight stays to copy and quote.
  v.click(md.key, cx);
  for (const name of ["copy", "quote", "keys", "keys"]) v.action(name, cx);
  expect(fillAndBar(frame(v, cx)).fill).toBe(0);
  // A click that does not move clears Herdr's selection; still no fill.
  gesture(v, cx, md.key);
  expect(v.textSel).toBe(null);
  expect(fillAndBar(frame(v, cx))).toEqual(before);
  // A double press (a word) lifts it at once; a key that moves on brings it back.
  calls = frame(v, cx);
  handlerAfterId(calls, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 600 }), button: "left", click_count: 2 }, cx);
  expect(v.textSel).toBe(key);
  v.action("prev", cx);
  expect(v.textSel).toBe(null);
  // A drag that ends in another open turn leaves that turn selected without a fill.
  const other = v.current().turns.find((x) => x.n !== t.n && v.replyText(x));
  const okey = `0:${other.n}`;
  v.open.add(okey);
  v.sel = key;
  gesture(v, cx, `md:${okey}:0`, { from: { x: 120, y: 600 }, to: { x: 300, y: 300 } });
  expect(v.sel).toBe(okey);
  expect(v.textSel).toBe(okey);
  expect(fillAndBar(frame(v, cx)).fill).toBe(0);
});

test("before Herdr 0.1.13, where the formatted reply cannot be selected, a drag notes no text selection and draws no fill", async () => {
  const was = herdrVersion;
  H.herdrVersion = "0.1.12";
  try {
    const { v, cx } = await pane(fixture("--extra", "1"));
    const key = `0:${v.current().turns.at(-1).n}`;
    v.open = new Set([key]);
    v.sel = key;
    gesture(v, cx, key, { from: { x: 120, y: 600 }, to: { x: 300, y: 450 } });
    expect(v.textSel ?? null).toBe(null);
    expect(fillAndBar(frame(v, cx)).fill).toBe(0);
  } finally { H.herdrVersion = was; }
});

// ---- the outline (o) ---------------------------------------------------------------------

test("o shows the outline: one row per turn under the same day bands, with the search and the agents toggle applied", async () => {
  const { outlineHeight } = await import("../mods/agent-threads/ui.js");
  // Six turns 12 hours apart from 1 Nov 09:12 UTC span three or four local days.
  const { v, cx } = await pane(fixture("--only", "6", "--gap", "43200"));
  draw(v, cx);
  const turns = v.turnKeys(v.rows());
  const daysBefore = v.rows().filter((r) => r.kind === "day").map((r) => r.key);
  v.key(keyEv("o"), cx);
  expect(v.outline).toBe(true);
  draw(v, cx);
  const rows = v.rows().filter((r) => r.kind !== "spacer" && r.kind !== "gap");
  expect(rows.filter((r) => r.kind === "line").map((r) => r.key)).toEqual(turns);
  expect(rows.every((r) => r.kind === "line" || r.kind === "day")).toBe(true);
  expect(rows.filter((r) => r.kind === "day").map((r) => r.key)).toEqual(daysBefore);
  // Each row is one reading line high, and the list is given that height.
  for (const r of rows.filter((x) => x.kind === "line")) expect(v.height(r)).toBe(outlineHeight(v.prefs.textSize));
  expect(outlineHeight(14)).toBe(30);
  expect(lastList.sizes.filter((h) => h === 30).length).toBe(turns.length);
  const snap = state.shared["threads.debug"].t4;
  expect(snap.outline).toBe(true);
  expect(snap.rows.filter((x) => x.startsWith("line#")).length).toBe(turns.length);
  expect(snap.detail.find((d) => d.startsWith("line#1 "))).toContain("| Add alt text to the product images");
  // A search: only the matching turns, no day bands, the match marked.
  v.query = "Playwright";
  draw(v, cx);
  expect(v.rows().filter((r) => r.kind === "line").map((r) => r.turn.n)).toEqual([2, 3]);
  expect(v.rows().some((r) => r.kind === "day")).toBe(false);
  v.query = "";
  // Opening the outline again with o, and closing it with o.
  v.key(keyEv("o"), cx);
  expect(v.outline).toBe(false);
  expect(v.rows().some((r) => r.kind === "line")).toBe(false);
  // The agents toggle decides which turns show.
  const { v: w, cx: wx } = await pane(fixture("--only", "2", "--agents"));
  w.prefs = { ...w.prefs, agentTurns: false };
  // An agent turn with a reply of its own shows while agent messages are hidden; one without
  // stays hidden.
  const quiet = w.current().turns.find((t) => t.agent);
  quiet.after = [];
  w.current().version++;
  w.action("outline", wx);
  const own = w.rows().filter((r) => r.kind === "line").length;
  expect(w.rows().some((r) => r.kind === "line" && r.turn === quiet)).toBe(false);
  w.setAgents(true, wx);
  const all = w.rows().filter((r) => r.kind === "line");
  expect(all.length).toBeGreaterThan(own);
  expect(all.some((r) => r.turn.agent)).toBe(true);
  draw(w, wx);
  expect(state.shared["threads.debug"].t4.detail.some((d) => d.startsWith("line#") && d.includes(" agent:"))).toBe(true);
});

test("in the outline Enter, Space or a click opens that turn in the list at its head; Esc and o go back to where the list was", async () => {
  const { v, cx } = await pane(fixture("--only", "8"));
  draw(v, cx);
  const keys = v.turnKeys(v.rows());
  // Reading turn 3, open, with the list's top in its reply.
  v.sel = keys[2];
  v.toggle(keys[2], cx);
  v.topKey = v.rows().find((r) => r.kind === "md" && r.key.includes(`:${keys[2]}`))?.key ?? keys[2];
  const top = v.topKey;
  v.action("outline", cx);
  expect(v.rows().some((r) => r.kind === "head")).toBe(false); // open cards fold into their rows
  // Up, Down, j and k move in it.
  v.key(keyEv("down"), cx);
  v.key(keyEv("j"), cx);
  expect(v.sel).toBe(keys[4]);
  v.key(keyEv("k"), cx);
  v.key(keyEv("up"), cx);
  v.key(keyEv("up"), cx);
  expect(v.sel).toBe(keys[1]);
  // Esc: the list as it was, turn 3 selected and open, its reply at the top.
  v.key(keyEv("escape"), cx);
  expect(v.outline).toBe(false);
  expect(v.sel).toBe(keys[2]);
  expect(v.open.has(keys[2])).toBe(true);
  expect(v.scrollTo).toMatchObject({ key: top, how: "land" });
  // o leaves it the same way.
  v.action("outline", cx);
  v.action("next", cx);
  v.key(keyEv("o"), cx);
  expect([v.outline, v.sel]).toEqual([false, keys[2]]);
  // Enter: turn 6 opens in the list, selected, with its head at the top.
  v.action("outline", cx);
  v.sel = keys[5];
  v.key(keyEv("enter"), cx);
  expect(v.outline).toBe(false);
  expect(v.sel).toBe(keys[5]);
  expect(v.open.has(keys[5])).toBe(true);
  expect(v.scrollTo).toMatchObject({ key: keys[5], how: "head" });
  expect(v.rows().find((r) => r.key === keys[5]).kind).toBe("head");
  // Space does the same.
  v.action("outline", cx);
  v.sel = keys[0];
  v.key(keyEv("space"), cx);
  expect([v.outline, v.sel, v.open.has(keys[0])]).toEqual([false, keys[0], true]);
  // A click on a row too.
  v.action("outline", cx);
  draw(v, cx);
  v.pressMoved = 0; v.pressCount = 1;
  v.click(keys[7], cx);
  expect([v.outline, v.sel, v.open.has(keys[7])]).toEqual([false, keys[7], true]);
  expect(v.scrollTo).toMatchObject({ key: keys[7], how: "head" });
  // With nothing selected it opens on the newest turn, at the bottom; Esc while following
  // the newest turn goes back to the bottom.
  v.sel = null;
  v.follow = true;
  v.action("outline", cx);
  expect(v.sel).toBe(keys[7]);
  v.action("escape", cx);
  expect([v.outline, v.follow, v.toBottom]).toEqual([false, true, true]);
});

test("the outline marks pins, keeps working narrow, has its own footer, gives way to a pin's return, and is not in the Pinned column", async () => {
  const { v, cx } = await pinPane("--only", "6");
  draw(v, cx);
  const keys = v.turnKeys(v.rows());
  v.action("outline", cx);
  v.sel = keys[3];
  v.action("pin", cx);
  draw(v, cx);
  let detail = state.shared["threads.debug"].t4.detail;
  expect(detail.find((d) => d.startsWith("line#4 "))).toMatch(/ pin1 /);
  expect(detail.find((d) => d.startsWith("line#3 "))).not.toMatch(/ pin/);
  expect(v.outline).toBe(true); // pinning keeps the outline
  // The footer: move, open, back to the list, filter and pin.
  v.width = 545;
  expect(v.footerHints().map(([k, l]) => `${k} ${l}`)).toEqual(["↑↓ move", "↵ open", "Esc list", "/ filter", "p unpin", "? keybindings"]);
  // Under 300 px the time gives way, and every row still draws.
  v.width = 240;
  draw(v, cx);
  detail = state.shared["threads.debug"].t4.detail;
  expect(detail.filter((d) => d.startsWith("line#")).every((d) => d.includes("(no time)"))).toBe(true);
  expect(v.footerHints().at(-1)).toEqual(["?", "keybindings"]);
  v.width = 380;
  // 1 returns to the pin in the list, at its place: the outline gives way.
  v.sel = keys[0];
  v.action("go:1", cx);
  expect(v.outline).toBe(false);
  expect(v.sel).toBe(keys[3]);
  expect(v.open.has(keys[3])).toBe(true);
  // s opens Select view on the turn, in the list.
  v.action("outline", cx);
  v.sel = keys[1];
  v.action("select", cx);
  expect([v.outline, v.selecting]).toEqual([false, keys[1]]);
  v.action("escape", cx);
  // The Pinned view in the same pane: o shows all turns, as an outline.
  v.setView("pinned");
  expect(v.action("outline", cx)).toBe(true);
  expect(v.view).toBe("all");
  expect(v.rows().some((r) => r.kind === "line")).toBe(true);
  v.action("outline", cx);
  // The Pinned column has no outline: o does nothing there.
  v.pinnedPane = true;
  v.view = "pinned";
  expect(v.action("outline", cx)).toBe(false);
  expect(v.rows().some((r) => r.kind === "line")).toBe(false);
  // Its ? sheet leaves o out, and Esc does not name the outline there.
  v.action("keys", cx);
  let texts = frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(texts).toContain("Show or hide agent messages");
  expect(texts).not.toContain("Outline: one row per turn");
  expect(texts).toContain("Back out: search, Select view, settings, the open turn");
  v.action("keys", cx);
  // The main pane's sheet still lists it.
  v.pinnedPane = false;
  v.view = "all";
  v.action("keys", cx);
  texts = frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(texts).toContain("Outline: one row per turn");
  expect(texts).toContain("Back out: search, Select view, settings, the open turn, the outline");
});

// The owner's report: Reply lines minus in a long session showed "This view could not be
// re-rendered" (interrupted in shape): every collapsed row was reshaped in one draw. Now a
// draw reshapes for at most SHAPE_MS, rows in view first, and the next frames go on.
test("a settings change in a long session reshapes rows over several frames, the ones in view first", async () => {
  // Agent messages with no reply of their own: hidden, and never shaped, till the toggle below.
  // About the slices themselves: the pane's own.
  const { v, cx } = await paneWith(fixture("--busy", "130", "--quiet"), (_cx, view) => sliced(view), 1000);
  v.width = 545;
  v.prefs = { ...v.prefs, truncate: true }; // so Reply lines changes the rows
  draw(v, cx);
  // With debug off, as a person runs the pane. (The debug report's timing pass no longer
  // builds the rows.)
  v.debug = false;
  // Every row built and shaped before the change below, on any machine: on the real clock a
  // slow one left rows unshaped here, and the counts below came out otherwise.
  v.shapeBudget = Infinity;
  settleRows(v, cx);
  v.shapeBudget = null;
  const shown = () => v.rows().filter((r) => r.kind === "turn" && !r.live);
  expect(shown().length).toBeGreaterThan(100);
  // Reshaped for Reply lines 2: the turn's shape key has the new count, and the row draws it.
  const fresh = (r) => v.shapes.get(r.turn)?.key?.split("|")[4] === "2" && r.shape === v.shapes.get(r.turn).memo && !r.shape.blank;
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  // Each reading of the clock moves it 0.25 ms, so a reshape costs about 0.5 ms and a frame
  // reshapes about 24 rows.
  performance.now = () => (fake += 0.25);
  // The scroll's waits (2 s at most while rows settle, 400 ms for the probe) are on Date.now:
  // stopped, so the frames below take no time however slow the machine is.
  const realDate = Date.now;
  const today = realDate();
  Date.now = () => today;
  // The list draws the rows of one screen at its end, as Herdr does: drawing all 1,305 rows in
  // each of the 40 frames below took 3 s on one CPU, and the same frames run either way.
  H.listWindow = (n) => ({ start: Math.max(0, n - 24), end: n });
  try {
    // The pane shows the turns from 20 rows above the end.
    const before = shown();
    v.topKey = before[before.length - 20].key;
    v.action("replyLines:2", cx);
    // The reshaping time a draw gets follows the last draw's cost on the real clock: start
    // from a quick one, so the counts below do not depend on how busy the machine is. On a slow
    // machine the draws above may leave a frame queued: dropTimers drops it with its mark.
    v.frameBase = 0;
    dropTimers(v, cx);
    // A scroll asked for now waits for the reshaping, and a return's wait for the probe
    // (until) starts after it.
    v.scrollTo = { key: before[5].key, how: "center", until: Date.now() - 1 };
    draw(v, cx);
    // The rows are built over a few frames (BUILD_MS on this clock), the old ones shown till then.
    for (let k = 0; k < 50 && v.rowJob; k++) draw(v, cx);
    expect(v.rowJob).toBe(null);
    let rows = shown();
    const first = rows.filter(fresh).length;
    // Some rows, not all, in the first frame, and a frame queued to go on.
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(rows.length);
    expect(v.shapeLeft).toBeGreaterThan(0);
    expect(cx.timers.some((x) => x.ms === 0)).toBe(true);
    expect(v.scrollTo?.key).toBe(before[5].key);
    expect(v.scrollTo.until).toBeGreaterThan(Date.now());
    // The rows from the top of the pane down were among the first; rows further up wait.
    expect(rows.slice(-20).every(fresh)).toBe(true);
    expect(rows.slice(40, 80).some(fresh)).toBe(false);
    // Only the queued frames go on with it (cx.flush runs the timer, which drops the rows).
    let frames = 0;
    for (; frames < 200 && v.shapeLeft > 0; frames++) { cx.flush(0); draw(v, cx); }
    expect(frames).toBeGreaterThan(1);
    expect(v.shapeLeft).toBe(0);
    rows = shown();
    expect(rows.every(fresh)).toBe(true);
    // Then the return waits for the probe until its deadline, and runs.
    draw(v, cx);
    expect(v.scrollTo?.key).toBe(before[5].key);
    v.scrollTo.until = Date.now() - 1;
    draw(v, cx);
    expect(v.scrollTo).toBe(null);
    // Agent messages on: rows never shaped before draw blank for a frame, then fill in.
    v.action("agents", cx);
    dropTimers(v, cx);
    draw(v, cx);
    for (let k = 0; k < 50 && v.rowJob; k++) draw(v, cx);
    expect(shown().some((r) => r.shape.blank)).toBe(true);
    for (let k = 0; k < 400 && v.shapeLeft > 0; k++) { cx.flush(0); draw(v, cx); }
    expect(v.shapeLeft).toBe(0);
    expect(shown().some((r) => r.shape.blank || r.shape !== v.shapes.get(r.turn)?.memo)).toBe(false);
  } finally { performance.now = realPerf; Date.now = realDate; H.listWindow = null; }
  // The heights match a reshape done in one go, with no budget.
  const keep = shown().map((r) => r.shape.height);
  for (const t of v.current().turns) v.unshape(t);
  v.rowsKey = null;
  v.shapeBudget = Infinity;
  expect(shown().map((r) => r.shape.height)).toEqual(keep);
  expect(v.shapeLeft).toBe(0);
});

// ---- search steps (TRD-37) ----
// Eight turns, four of which hold "checkout test": #2, #4, #5 and #7. The search steps through
// them newest first: n (olderMatch) back in time, Shift n (newerMatch) forward, no wrap.
const STEPS = [2, 4, 5, 7];
async function stepPane() {
  const ev = [];
  for (let n = 1; n <= 8; n++) {
    ev.push({ k: "p", o: "human", t: STEPS.includes(n) ? `Run the checkout test again, take ${n}` : `Tidy the cart page, take ${n}`, ts: at(2 * n) });
    ev.push({ k: "t", t: `Done with take ${n}.` }, { k: "d", ms: 1000, ts: at(2 * n + 1) });
  }
  const r = await scripted(ev);
  r.v.width = 900;
  return r;
}

test("a search starts at its newest match; n and Shift n step through the matches newest first, and stop at either end", async () => {
  const { v, cx } = await stepPane();
  expect(STEPS).not.toContain(Number(v.sel.split(":")[1]));
  v.setQuery("checkout test", cx);
  // The newest match, #7, selected and centred (the next draw scrolls there).
  expect(v.sel).toBe("0:7");
  expect(v.scrollTo).toEqual({ key: "0:7", how: "center" });
  settleRows(v, cx);
  expect(v.filterCount()).toBe("1 of 4 · newest first");
  const step = (name) => { expect(v.action(name, cx)).toBe(true); settleRows(v, cx); return [v.sel, v.filterCount()]; };
  expect(step("olderMatch")).toEqual(["0:5", "2 of 4 · newest first"]);
  expect(step("olderMatch")).toEqual(["0:4", "3 of 4 · newest first"]);
  expect(step("olderMatch")).toEqual(["0:2", "4 of 4 · first mention"]);
  // At the oldest, n does nothing and nothing wraps; no notice either.
  const toasts = cx.toasts?.length ?? 0;
  expect(step("olderMatch")).toEqual(["0:2", "4 of 4 · first mention"]);
  expect(cx.toasts?.length ?? 0).toBe(toasts);
  expect(step("newerMatch")).toEqual(["0:4", "3 of 4 · newest first"]);
  expect(step("newerMatch")).toEqual(["0:5", "2 of 4 · newest first"]);
  expect(step("newerMatch")).toEqual(["0:7", "1 of 4 · newest first"]);
  expect(step("newerMatch")).toEqual(["0:7", "1 of 4 · newest first"]);
  // Under 420 px, the place alone, and "first" at the oldest.
  v.width = 400;
  expect(v.filterCount()).toBe("1 of 4");
  v.action("first", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:2");
  expect(v.filterCount()).toBe("4 of 4 · first");
  // With no search, n finds nothing to step to.
  v.setQuery("", cx);
  settleRows(v, cx);
  expect(v.action("olderMatch", cx)).toBe(false);
});

test("the search count: one match, none, hidden ones, no match selected, and new words that still match keep the place", async () => {
  const { v, cx } = await stepPane();
  v.setQuery("take 5", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  expect(v.filterCount()).toBe("1 of 1 · only mention");
  v.setQuery("walrus", cx);
  settleRows(v, cx);
  expect(v.filterCount()).toBe("No matches");
  // The selection left on a turn that is not a match: the count is the matches alone.
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  v.sel = "0:1";
  expect(v.filterCount()).toBe("4 matches");
  // Either step from there goes to the newest.
  v.action("olderMatch", cx);
  expect(v.sel).toBe("0:7");
  // New words that the selected turn still matches keep it selected.
  v.action("olderMatch", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  v.setQuery("checkout", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  expect(v.filterCount()).toBe("2 of 4 · newest first");
});

test("a turn that starts to match while the reader is on a match leaves them there, and the field says 1 new", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx, s } = await stepPane();
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  v.action("olderMatch", cx);
  settleRows(v, cx);
  expect(v.filterCount()).toBe("2 of 4 · newest first");
  apply(s, { k: "p", o: "human", t: "And the checkout test on mobile", ts: at(40) });
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  expect(v.filterCount()).toBe("2 of 4 · newest first · 1 new");
});

test("stepping away from the newest match and back leaves following off, so a newer match streaming in does not move the reader", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx, s } = await stepPane();
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  v.action("olderMatch", cx);
  settleRows(v, cx);
  v.action("newerMatch", cx);
  settleRows(v, cx);
  // Back on the newest match, #7, the last row the search shows: a step never follows.
  expect(v.sel).toBe("0:7");
  expect(v.follow).toBe(false);
  // A new last turn, #9, matches too: a step onto it does not follow either.
  apply(s, { k: "p", o: "human", t: "One more checkout test", ts: at(40) });
  settleRows(v, cx);
  expect(v.sel).toBe("0:7");
  expect(v.follow).toBe(false);
  expect(v.filterCount()).toBe("1 of 4 · newest first · 1 new");
  v.action("newerMatch", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:9");
  expect(v.follow).toBe(false);
  v.scrollTo = null;
  // A newer match streams in: the reader stays on #9 and nothing scrolls.
  apply(s, { k: "t", t: "Done with take 9." }, { k: "d", ms: 1000, ts: at(41) });
  apply(s, { k: "p", o: "human", t: "And the checkout test on mobile", ts: at(42) });
  settleRows(v, cx);
  expect(v.sel).toBe("0:9");
  expect(v.follow).toBe(false);
  expect(v.scrollTo).toBeNull();
  expect(v.filterCount()).toBe("1 of 5 · newest first · 1 new");
});

test("a turn already in the list whose reply starts to match leaves the reader where they are, and the field says 1 new", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx, s } = await stepPane();
  apply(s, { k: "p", o: "human", t: "Tidy the footer, take 9", ts: at(40) });
  settleRows(v, cx);
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  v.action("olderMatch", cx);
  settleRows(v, cx);
  expect([v.sel, v.filterCount()]).toEqual(["0:5", "2 of 4 · newest first"]);
  v.scrollTo = null;
  // #9 was not a match; its reply streams in and names the checkout test.
  apply(s, { k: "t", t: "The checkout test still fails on the footer." });
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  expect(v.follow).toBe(false);
  expect(v.scrollTo).toBeNull();
  expect(v.filterCount()).toBe("2 of 4 · newest first · 1 new");
});

test("in the Pinned view the search counts the pins it matches, and says No matches when it matches none of them", async () => {
  const { v, cx } = await stepPane();
  for (const k of ["0:1", "0:3"]) { v.sel = k; v.action("pin", cx); }
  v.setView("pinned");
  settleRows(v, cx);
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  expect(v.filterCount()).toBe("No matches");
  expect(v.matchPlace().n).toBe(0);
  v.setQuery("", cx);
  v.setView("all");
  v.sel = "0:5";
  v.action("pin", cx);
  v.setView("pinned");
  settleRows(v, cx);
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  expect(v.sel).toBe("0:5");
  expect(v.filterCount()).toBe("1 of 1 · only mention");
});

test("the search field's two step buttons: up is older, down is newer, and the one with nothing left that way is dimmed and does nothing", async () => {
  const { v, cx } = await stepPane();
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  const drawn = () => { H.rec = []; draw(v, cx); const c = rec; H.rec = null; return c; };
  let c = drawn();
  const older = () => afterId(c, "th-match-older");
  const newer = () => afterId(c, "th-match-newer");
  expect(older()).toContainEqual(["tooltip", "Older match (n)"]);
  // At the newest: down is dimmed and takes no press: no click, no pointer, no hover tint,
  // and its tooltip says why.
  expect(newer()).toContainEqual(["opacity", 0.35]);
  expect(newer()).toContainEqual(["tooltip", "No newer match"]);
  for (const m of ["on_click", "cursor_pointer", "hover"]) expect(newer().some((e) => e[0] === m)).toBe(false);
  expect(older().some((e) => e[0] === "opacity")).toBe(false);
  expect(older().some((e) => e[0] === "cursor_pointer")).toBe(true);
  expect(v.sel).toBe("0:7");
  older().find((e) => e[0] === "on_click").at(-1)({}, cx);
  expect(v.sel).toBe("0:5");
  c = drawn();
  expect(newer()).toContainEqual(["tooltip", "Newer match (Shift n)"]);
  expect(newer().some((e) => e[0] === "opacity")).toBe(false);
  expect(older().some((e) => e[0] === "opacity")).toBe(false);
  // No match: no step buttons.
  v.setQuery("walrus", cx);
  settleRows(v, cx);
  c = drawn();
  expect(older()).toBeNull();
  expect(newer()).toBeNull();
});

// TRD-37: a search match's fill, on every surface a match is drawn on, in a dark and a light
// theme. The backdrop of each surface is worked out here from the theme alone (what the row
// and the bubble paint under the text), not read from main.js, so a caller that passes the
// wrong backdrop fails. In the selected turn the fill is the strongest that keeps the text at
// 4.5:1 unrounded; where even 34% would not, it stays at 32%, main's floor for every match.
// Elsewhere it is 32%. A compact pin draws no match fill at all.
const LIGHT = { ...theme, background: "#ffffff", foreground: "#1b1b1e", muted: "#5f5f6b", dim: "#7a7a85", border: "#e3e3e8", raised: "#f5f5f7", chrome: "#f3f3f5", hover: "#0000000a", selected: "#00000012", accent: "#2563eb", popover: "#ffffff", working: "#996700" };
test("a match's fill on every surface it is drawn on, dark and light: 4.5:1 unrounded over the real backdrop, or main's 32% floor", async () => {
  const { mix, ratio } = await import("../mods/agent-threads/ui.js");
  const over = (c, bg) => (c.length === 9 ? mix(bg, c.slice(0, 7), parseInt(c.slice(7), 16) / 255) : c);
  const got = {};
  const check = (T, name, fills, ink, under, strong) => {
    got[`${T === theme ? "dark" : "light"} ${name}`] = fills.join(" ");
    expect([name, fills.length > 0]).toEqual([name, true]);
    for (const f of fills) {
      const a = parseInt(f.slice(7), 16);
      if (!strong) { expect([name, a]).toEqual([name, 0x52]); continue; }
      if (a === 0x52) expect([name, ratio(ink, mix(under, T.working, 0.34)) < 4.5]).toEqual([name, true]);
      else expect([name, ratio(ink, mix(under, T.working, a / 255)) >= 4.5]).toEqual([name, true]);
    }
  };
  for (const T of [theme, LIGHT]) {
    const { v, cx } = await stepPane();
    const fills = (r) => {
      H.rec = [];
      v.item(T, r, false, 100);
      const c = rec;
      H.rec = null;
      return c.filter((e) => e[0] === "bg" && String(e[1]).startsWith(T.working)).map((e) => e[1]);
    };
    const row = (k, kind = "turn") => v.rows().find((r) => r.key === k && r.kind === kind);
    const bubble = mix(T.background, T.foreground, 20 / 255); // plain: the text colour at 8%
    // The prompts: "checkout test" is in turns 5 and 7, and 7, the newest, is selected.
    v.setQuery("checkout test", cx);
    settleRows(v, cx);
    expect(v.sel).toBe("0:7");
    v.applyPrefs(JSON.stringify({ bubbleColor: "plain" }));
    settleRows(v, cx);
    check(T, "prompt in a plain bubble, selected", fills(row("0:7")), T.foreground, bubble, true);
    check(T, "prompt in a plain bubble, not selected", fills(row("0:5")), T.foreground, bubble, false);
    v.applyPrefs(JSON.stringify({}));
    settleRows(v, cx);
    check(T, "prompt in the default blue bubble, selected", fills(row("0:7")), "#ffffff", "#2563EB", true);
    check(T, "prompt in the default blue bubble, not selected", fills(row("0:5")), "#ffffff", "#2563EB", false);
    // The open turn's message, in either bubble.
    v.action("open", cx);
    settleRows(v, cx);
    const you = () => v.rows().find((r) => r.kind === "you" && r.turn.n === 7);
    check(T, "open turn's prompt in the default blue bubble", fills(you()), "#ffffff", "#2563EB", true);
    v.applyPrefs(JSON.stringify({ bubbleColor: "plain" }));
    settleRows(v, cx);
    check(T, "open turn's prompt in a plain bubble", fills(you()), T.foreground, bubble, true);
    v.action("open", cx);
    settleRows(v, cx);
    // Outline lines: the selected one is drawn on the selected fill.
    v.action("outline:on", cx);
    settleRows(v, cx);
    check(T, "outline line, selected", fills(row("0:7", "line")), T.foreground, over(T.selected, T.background), true);
    check(T, "outline line, not selected", fills(row("0:5", "line")), T.foreground, T.background, false);
    v.action("outline:off", cx);
    // Reply text, on the row's background (rows have no fill): every reply says "Done with",
    // and turn 7 stays selected.
    v.setQuery("Done with", cx);
    settleRows(v, cx);
    expect(v.sel).toBe("0:7");
    check(T, "reply text, selected", fills(row("0:7")), T.foreground, T.background, true);
    check(T, "reply text, not selected", fills(row("0:8")), T.foreground, T.background, false);
  }
  // A command's name in its bubble, the plain one and the default blue one.
  for (const T of [theme, LIGHT]) {
    const { v, cx } = await scripted([
      { k: "p", o: "human", t: "Tidy the cart page", ts: at(0) }, { k: "t", t: "Tidied." }, { k: "d", ms: 1000, ts: at(1) },
      { k: "p", o: "human", cmd: true, t: "/checkout-audit now", ts: at(2) }, { k: "t", t: "Audited." }, { k: "d", ms: 1000, ts: at(3) },
    ]);
    v.width = 900;
    v.setQuery("checkout", cx);
    settleRows(v, cx);
    const r = v.rows().find((x) => x.kind === "turn" && x.turn.cmd);
    expect(v.sel).toBe(r.key);
    const fills = () => { H.rec = []; v.item(T, r, false, 100); const c = rec; H.rec = null; return c.filter((e) => e[0] === "bg" && String(e[1]).startsWith(T.working)).map((e) => e[1]); };
    check(T, "command name in the default blue bubble", fills(), "#ffffff", "#2563EB", true);
    v.applyPrefs(JSON.stringify({ bubbleColor: "plain" }));
    settleRows(v, cx);
    check(T, "command name in a plain bubble", fills(), T.foreground, mix(T.background, T.foreground, 20 / 255), true);
  }
  // What each surface lands on. The plain bubble is lighter than the pane in the dark theme and
  // darker in the light one, so its fill differs from the reply text's (and from main's 32%).
  expect(got).toEqual(EXPECTED_FILLS);
});
const EXPECTED_FILLS = {
  // Dark: 52% (85) on the background, 48% (7a) on the selected fill, 46% (75) in the plain
  // bubble, and main's 32% floor in the blue bubble, where white is under 4.5:1 even at 34%.
  "dark reply text, selected": "#d7a00085",
  "dark reply text, not selected": "#d7a00052",
  "dark prompt in a plain bubble, selected": "#d7a00075",
  "dark prompt in a plain bubble, not selected": "#d7a00052",
  "dark prompt in the default blue bubble, selected": "#d7a00052",
  "dark prompt in the default blue bubble, not selected": "#d7a00052",
  "dark open turn's prompt in the default blue bubble": "#d7a00052",
  "dark open turn's prompt in a plain bubble": "#d7a00075",
  "dark outline line, selected": "#d7a0007a",
  "dark outline line, not selected": "#d7a00052",
  "dark command name in the default blue bubble": "#d7a00052",
  "dark command name in a plain bubble": "#d7a00075",
  // Light: 60% (99) everywhere the selected turn's text is, 32% elsewhere.
  "light reply text, selected": "#99670099",
  "light reply text, not selected": "#99670052",
  "light prompt in a plain bubble, selected": "#99670099",
  "light prompt in a plain bubble, not selected": "#99670052",
  "light prompt in the default blue bubble, selected": "#99670099",
  "light prompt in the default blue bubble, not selected": "#99670052",
  "light open turn's prompt in the default blue bubble": "#99670099",
  "light open turn's prompt in a plain bubble": "#99670099",
  "light outline line, selected": "#99670099",
  "light outline line, not selected": "#99670052",
  "light command name in the default blue bubble": "#99670099",
  "light command name in a plain bubble": "#99670099",
};

// A compact pin in the Pinned view draws its lines without marking matches, selected or not.
test("a compact pin draws no search match fill, selected or not", async () => {
  const { v, cx } = await stepPane();
  // Pins are kept across panes, so pin only what is not pinned yet.
  for (const k of ["0:5", "0:7"]) { v.sel = k; if (!v.isPinnedTurn(v.findTurn(k))) v.action("pin", cx); }
  v.setView("pinned");
  v.setQuery("checkout test", cx);
  settleRows(v, cx);
  const pins = v.rows().filter((r) => r.compact);
  expect(pins.map((r) => r.turn.n)).toEqual(expect.arrayContaining([5, 7]));
  expect(pins.some((r) => r.key === v.sel || r.turn === v.findTurn(v.sel))).toBe(true);
  for (const r of pins) {
    H.rec = [];
    v.item(theme, r, false, 100);
    const c = rec;
    H.rec = null;
    expect(c.filter((e) => e[0] === "bg" && String(e[1]).startsWith(theme.working))).toEqual([]);
  }
});

// Issue 112: an open bubble's long hyphenated token broke inside a word, since Herdr wraps
// that text itself and never after a "-". The drawn text gets HYPHEN_BREAK after the "-"s of
// a token too long for the line; the copy, the quote, search and the size estimates use the
// message itself.
test("an open coloured bubble draws a long hyphenated token with breaks, a plain one's Markdown never; copy, quote, search and the size use the message", async () => {
  const { HYPHEN_BREAK: B } = await import("../mods/agent-threads/ui.js");
  const TOKEN = "pre-merge-check-for-the-nightly-rounding-and-receipt-totals-run";
  const PROMPT = `Why does src/cart/rounding/order-total/receipt-sum/line-tax/per-item/helpers/median-of-three.js round down, and does ${TOKEN} see it?`;
  const { v, cx } = await quotePane();
  const key = v.sel;
  const turn = v.findTurn(key);
  const setPrompt = (p) => { turn.prompt = p; v.yous.delete(turn); v.unshape(turn); };
  const you = () => v.youMd(v.rows().find((r) => r.kind === "you" && r.turn === turn));
  setPrompt(PROMPT);
  // Blue (the default): plain text, the breaks only in what is drawn.
  expect(v.prefs.bubbleColor).toBe("blue");
  let y = you();
  expect(y.plain).toBe(true);
  expect(y.text).toBe(PROMPT);
  expect(y.parts[0].draw).toContain(TOKEN.replaceAll("-", `-${B}`));
  expect(y.parts[0].draw.replaceAll(B, "")).toBe(PROMPT);
  expect(y.parts[0].rows).toBeNull();
  H.rec = [];
  draw(v, cx);
  const drawn = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  H.rec = null;
  expect(drawn).toContain(y.parts[0].draw);
  expect(drawn).not.toContain(PROMPT);
  // The width and height estimates are those of the message: the same as for one with "_"
  // in place of each "-" (same lengths, no breaks).
  const est = { bw: y.bw, bodyH: y.bodyH, long: y.long };
  setPrompt(PROMPT.replaceAll("-", "_"));
  expect(you().parts[0].draw).toBe(PROMPT.replaceAll("-", "_"));
  expect({ bw: you().bw, bodyH: you().bodyH, long: you().long }).toEqual(est);
  setPrompt(PROMPT);
  // Search across a hyphen: still a match, the hit is the query's characters.
  v.setQuery("merge-check", cx);
  y = you();
  expect(y.hl).toBe(true);
  const hits = y.parts[0].rows.flat().filter((p) => p.hit);
  expect(hits.map((p) => p.t.replaceAll(B, ""))).toEqual(["merge-check"]);
  // Each word is an element that does not wrap inside: the long token is cut after its breaks.
  H.rec = [];
  draw(v, cx);
  const words = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  H.rec = null;
  expect(words).toContain(`nightly-${B}`);
  expect(words).toContain(`totals-${B}`);
  expect(words.filter((w) => w.includes(B)).every((w) => w.endsWith(B) || w === `merge-${B}check`)).toBe(true);
  v.setQuery("", cx);
  // Plain bubble: Markdown, which can be selected and which Herdr copies as drawn, so it gets
  // no breaks and keeps Herdr's mid-word break (option 2); the message is unchanged.
  v.action("bubbleColor:plain", cx);
  y = you();
  expect(y.plain).toBe(false);
  expect(y.text).toBe(PROMPT);
  expect(y.md.includes(B)).toBe(false);
  expect(y.md).toContain(TOKEN.replaceAll("-", "\\-"));
  mdSources.length = 0;
  draw(v, cx);
  const youMd = mdSources.filter(([id]) => id.startsWith("th-you-"));
  expect(youMd.length).toBeGreaterThan(0);
  expect(youMd.some(([, md]) => md.includes(B))).toBe(false);
  // The copy icon under the message copies it as typed.
  H.log = [];
  v.copyPrompt(key, cx);
  expect(cx.clip).toBe(PROMPT);
  // ⌘C on the drawn Markdown: Herdr copies it as drawn, which is the message, and the panel
  // never writes the clipboard on its own; q quotes it as typed.
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = `does ${TOKEN} see`;
  H.log = [];
  v.cmdUp({ modifiers: { platform: false } }, cx);
  cx.flush();
  expect(cx.clip).toBe(`does ${TOKEN} see`);
  expect(log.filter((e) => e[0] === "clipboard")).toEqual([]);
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(cx.clip).toBe(`> does ${TOKEN} see\n\n`);
  expect(cx.clip.includes(B)).toBe(false);
  v.action("bubbleColor:blue", cx);
});

// Issue 112 meets the pasted block (issue 93): a pasted block is drawn as code, and code keeps
// what was typed (as promptMd does for fenced and inline code), so its long hyphenated tokens
// get no HYPHEN_BREAK; the message's own text around it still does.
test("a pasted block keeps its long hyphenated tokens as typed, while the message around it gets breaks", async () => {
  const { HYPHEN_BREAK: B } = await import("../mods/agent-threads/ui.js");
  const TOKEN = "pre-merge-check-for-the-nightly-rounding-and-receipt-totals-run";
  const PROMPT = `Does ${TOKEN} see it? Output below.\n\n<pasted_content id="log">\nFAIL ${TOKEN} 2 of 40\nPASS lint\n</pasted_content>`;
  const { v } = await quotePane();
  const turn = v.findTurn(v.sel);
  turn.prompt = PROMPT;
  v.yous.delete(turn);
  v.unshape(turn);
  const y = v.youMd(v.rows().find((r) => r.kind === "you" && r.turn === turn));
  expect(y.plain).toBe(true);
  const paste = y.parts.find((p) => p.paste);
  const typed = y.parts.find((p) => !p.paste && !p.quote);
  expect(paste.draw).toBe(`FAIL ${TOKEN} 2 of 40\nPASS lint`);
  expect(paste.draw.includes(B)).toBe(false);
  expect(paste.rows).toBeNull();
  expect(typed.draw).toContain(TOKEN.replaceAll("-", `-${B}`));
});
