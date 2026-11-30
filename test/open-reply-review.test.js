// bun test: an open reply against what changes under it: kept rows while a card waits, a stopped
// draw's marks, a trim, a stopped row's place, a measure that comes late, a placeholder's clicks
// and a split of code. On the render harness (test/render-harness.js), with made-up turns.
import { test, expect } from "bun:test";
import * as T from "../mods/agent-threads/core/turns.js";
import { measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";
import { MD_VIEW_CHARS, mdChunks } from "../mods/agent-threads/ui.js";
import { NOT_A_PLACE } from "../mods/agent-threads/pins.js";
import { draw, dropTimers, heldClock, scripted, settleRows, setup } from "./render-harness.js";

setup();

const day = (n) => `2026-11-0${n}T08:00:00.000Z`;
const paras = (n, what) => Array.from({ length: n }, (_, i) => `${what}, paragraph ${i + 1}: the cart total rounds per line and the route table lists each depot.`).join("\n\n");
// n turns: the last one on a later day, so a build can start at its day band.
const turns = (n, text = (i) => paras(80, `Reply ${i}`)) => Array.from({ length: n }, (_, i) => {
  const ts = day(i === n - 1 ? 2 : 1);
  return [{ k: "p", o: "human", t: `Turn ${i + 1}.`, ts }, { k: "t", t: text(i + 1) }, { k: "d", ms: 1000, ts }];
}).flat();
const feed = (s, evs) => { for (const e of evs) T.apply(s, e); };
const held = (name, fn) => test(name, async () => { const p = await scripted([]); await fn(p); }, 60000);
// Card k's builds leave work while waits.on, as a part out of time does. Each build is counted.
function holdCard(v, k) {
  const w = { on: false, built: 0 };
  const open = v.openReply;
  v.openReply = function (item, ...a) {
    const out = open.call(this, item, ...a);
    if (item.key === k) {
      w.built++;
      if (w.on) { this.shapeLeft = (this.shapeLeft ?? 0) + 1; this.otherLeft = (this.otherLeft ?? 0) + 1; }
    }
    return out;
  };
  return w;
}
// Draws while the pane has work left, at most max: how many it took.
function quiet(v, cx, max = 40) {
  let n = 1;
  draw(v, cx);
  for (; n < max && (v.rowJob || v.staleRows?.length || v.shapeLeft > 0); n++) { cx.flush(0); draw(v, cx); }
  return n;
}
// Turns 2 to n open and settled, then turn 1, its build with work left; the marks are dropped.
function waitingCard({ v, cx, s }, n, count) {
  feed(s, turns(count));
  v.follow = false;
  settleRows(v, cx);
  for (let i = 2; i <= n; i++) { v.toggle(`0:${i}`, cx); settleRows(v, cx); }
  const w = holdCard(v, "0:1");
  w.on = true;
  v.toggle("0:1", cx);
  draw(v, cx);
  expect([w.built > 0, v.shapeLeft > 0, v.cardWaits?.has("0:1")]).toEqual([true, true, true]);
  dropTimers(v, cx);
  w.on = false;
  w.built = 0;
  return w;
}
// Whether a build kept rows over the waiting card.
function keeps(v) {
  const k = { n: 0 };
  const kf = v.keptFrom;
  v.keptFrom = function (...a) { const out = kf.apply(this, a); if (out != null) k.n++; return out; };
  return k;
}

held("nine cards open, the first with work left: a turn that comes in leaves it built in a few draws, and none asked for after", (p) => heldClock(() => {
  const { v, cx, s } = p;
  const w = waitingCard(p, 9, 11);
  const k = keeps(v);
  feed(s, [{ k: "p", o: "human", t: "One more.", ts: day(3) }, { k: "t", t: "Done." }, { k: "d", ms: 1000, ts: day(3) }]);
  const n = quiet(v, cx);
  expect([v.open.size, k.n > 0, w.built > 0, n < 12, v.cardWaits?.size ?? 0]).toEqual([9, true, true, true, 0]);
}));

held("eight cards open and a turn running, the first card with work left: the running turn growing leaves it built in a few draws, and none asked for after", (p) => heldClock(() => {
  const { v, cx, s } = p;
  const w = waitingCard(p, 8, 10);
  feed(s, [{ k: "p", o: "human", t: "One more.", ts: day(3) }, { k: "t", t: "Working on it." }]);
  const k = keeps(v);
  const n = quiet(v, cx);
  expect([v.open.size, v.baseRows.some((r) => r.live), k.n > 0, w.built > 0, n < 12, v.cardWaits?.size ?? 0]).toEqual([8, true, true, true, true, 0]);
}));

// A read that finds the file shorter starts the session over, and the open turns stay open by
// their keys, those the file has no more too.
held("a session read again from a shorter file, with an open turn it has no more: a card with work left is built in a few draws, and none asked for after", (p) => heldClock(() => {
  const { v, cx, s } = p;
  feed(s, turns(6));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:5", cx);
  settleRows(v, cx);
  const w = holdCard(v, "0:1");
  w.on = true;
  v.toggle("0:1", cx);
  draw(v, cx);
  dropTimers(v, cx);
  v.restart(s);
  feed(s, turns(3));
  s.loaded = true;
  draw(v, cx);
  dropTimers(v, cx);
  expect([[...v.open].sort(), v.findTurn("0:5") ?? null, v.cardWaits?.has("0:1")]).toEqual([["0:1", "0:5"], null, true]);
  w.on = false;
  w.built = 0;
  feed(s, [{ k: "p", o: "human", t: "One more.", ts: day(3) }, { k: "t", t: "Done." }, { k: "d", ms: 1000, ts: day(3) }]);
  const n = quiet(v, cx);
  expect([w.built > 0, n < 12, v.cardWaits?.size ?? 0]).toEqual([true, true, 0]);
}));

// A card's own reply, its split out of time (shapeMax), so its placeholder stands; then time again.
const restOf = (v, n) => v.baseRows.some((r) => r.kind === "mdrest" && r.turn?.n === n);
function outOfTime({ v, cx }, key, n) {
  const max = v.shapeMax;
  v.shapeMax = () => -1;
  v.toggle(key, cx);
  draw(v, cx);
  expect([restOf(v, n), v.cardWaits?.has(key), v.otherLeft > 0]).toEqual([true, true, true]);
  v.shapeMax = max;
}

held("nine cards open, the first with its reply still to split: a draw stopped in the build of every row leaves it built in the draws after", (p) => heldClock(() => {
  const { v, cx, s } = p;
  feed(s, turns(11));
  v.follow = false;
  settleRows(v, cx);
  for (let i = 2; i <= 9; i++) { v.toggle(`0:${i}`, cx); settleRows(v, cx); }
  outOfTime(p, "0:1", 1);
  cx.flush(0);
  expect(v.againOpen).toBe(true);
  // Herdr's stop in buildStep's start, the splice refused before it, as over 8 cards are open.
  const STOP = new Error("stopped by Herdr");
  const own = v.shapeInView;
  v.shapeInView = () => { v.shapeInView = own; throw STOP; };
  expect(() => draw(v, cx)).toThrow("stopped by Herdr");
  expect([v.rowJob ?? null, restOf(v, 1)]).toEqual([null, true]);
  dropTimers(v, cx);
  draw(v, cx);
  // The light time after a stop is over.
  v.cutUntil = 0;
  settleRows(v, cx);
  expect([restOf(v, 1), v.cardWaits?.size ?? 0]).toEqual([false, 0]);
}));

held("nine cards open, the first built whole in a slice of a build the reader's next card drops: it is drawn in the draws after", (p) => heldClock(() => {
  const { v, cx, s } = p;
  feed(s, turns(600, (i) => paras(i < 10 ? 20 : 2, `Reply ${i}`)));
  v.follow = false;
  settleRows(v, cx);
  for (let i = 2; i <= 9; i++) { v.toggle(`0:${i}`, cx); settleRows(v, cx); }
  outOfTime(p, "0:1", 1);
  cx.flush(0);
  expect(v.againOpen).toBe(true);
  // Slices of a few turns each, from the first on: the first ones build card 1 whole.
  const max = v.buildMax;
  v.buildMax = () => -1;
  let built = false;
  const open = v.openReply;
  v.openReply = function (item, ...a) { const left = this.otherLeft ?? 0; const r = open.call(this, item, ...a); if (item.key === "0:1") built = (this.otherLeft ?? 0) === left; return r; };
  for (let i = 0; i < 20 && !built; i++) { draw(v, cx); cx.flush(0); }
  expect([built, v.rowJob != null, restOf(v, 1)]).toEqual([true, true, true]);
  v.buildMax = max;
  v.toggle("0:50", cx);
  draw(v, cx);
  settleRows(v, cx);
  expect([restOf(v, 1), v.cardWaits?.size ?? 0, v.open.size]).toEqual([false, 0, 10]);
}));

// The same key again: with it open, the draw asked for by a card's work left puts that card's
// rows in place (spliceRows), where a build of every row would do too, at its cost.
held("an open turn the session has no more does not make a card with work left build every row", (p) => heldClock(() => {
  const { v, cx, s } = p;
  feed(s, turns(6));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:5", cx);
  settleRows(v, cx);
  v.restart(s);
  feed(s, turns(3));
  s.loaded = true;
  settleRows(v, cx);
  expect([v.open.has("0:5"), v.findTurn("0:5") ?? null]).toEqual([true, null]);
  const w = holdCard(v, "0:1");
  w.on = true;
  v.toggle("0:1", cx);
  draw(v, cx);
  expect([w.built > 0, v.shapeLeft > 0]).toEqual([true, true]);
  w.on = false;
  w.built = 0;
  const took = [];
  const splice = v.spliceRows;
  v.spliceRows = function (...a) { const again = Boolean(this.againOpen); const r = splice.apply(this, a); if (again) took.push(r); return r; };
  quiet(v, cx);
  expect([w.built > 0, v.cardWaits?.size ?? 0]).toEqual([true, 0]);
  expect([took.length > 0, took.includes(false)]).toEqual([true, false]);
}));

held("Show all in one open turn's code and another turn opened before the same draw: both are drawn", (p) => heldClock(() => {
  const { v, cx, s } = p;
  const code = Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};`).join("\n");
  feed(s, turns(4, (i) => (i === 1 ? `One.\n\n\`\`\`js\n${code}\n\`\`\`\n\nTwo.` : paras(3, `Reply ${i}`))));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:1", cx);
  settleRows(v, cx);
  const box = () => v.baseRows.find((r) => r.kind === "code" && r.turn?.n === 1);
  const more = v.baseRows.find((r) => r.kind === "codeall");
  expect([box()?.shown, more != null]).toEqual([12, true]);
  v.click(more.key, cx);
  v.toggle("0:3", cx);
  settleRows(v, cx);
  expect([box()?.all, box()?.shown, v.baseRows.some((r) => r.kind === "md" && r.turn?.n === 3)]).toEqual([true, 30, true]);
}));

// A draw Herdr stopped after a scroll that waits asked for its draw at the 2 s limit, that timer lost.
held("a draw stopped with the timer of a scroll's 2 s limit lost asks for it again", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(4));
  v.follow = false;
  settleRows(v, cx);
  const w = holdCard(v, "0:1");
  w.on = true;
  v.toggle("0:1", cx);
  draw(v, cx);
  const limit = () => cx.timers.some((x) => /\.scrollLimitNext = (false|!1)/.test(String(x.fn)));
  expect([limit(), v.scrollTo?.key]).toEqual([true, "0:1"]);
  v.renderOpen = true;
  cx.timers = [];
  draw(v, cx);
  expect([v.scrollTo?.key, limit()]).toEqual(["0:1", true]);
}));

function trimNow(v, s) {
  measure(s);
  const k = trim(s, Math.floor(sessionBytes(s, 1) * 0.7), 1);
  expect(k >= 2).toBe(true);
  v.trimmedAll(s, k);
  return k;
}
held("a trim leaves no reply record with an old number in it, and the mark of a card with work left names its turn", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(20));
  v.follow = false;
  settleRows(v, cx);
  const w = holdCard(v, "0:18");
  w.on = true;
  v.toggle("0:18", cx);
  draw(v, cx);
  const keys = () => [...(v.partTurns ?? [])].flatMap(([key, m]) => [key, ...m.rows.keys(), ...[...m.rows.values()].map((r) => r.key)]);
  expect([keys().length > 2, [...v.cardWaits]]).toEqual([true, ["0:18"]]);
  const k = trimNow(v, s);
  expect(keys().filter((x) => !`:${x}:`.includes(`:0:${18 - k}:`))).toEqual([]);
  expect([...v.cardWaits]).toEqual([`0:${18 - k}`]);
}));

// The scrolls an open card asked for 16 and 48 ms on hold its rows from before the trim: under
// their old keys they are another turn's.
held("a trim between an open card's asks and its scrolls: they are not made on the turn that has its old number", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(20, (i) => paras(4, `Reply ${i}`)));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:10", cx);
  const waits = () => cx.timers.some((x) => x.ms === 48);
  for (let i = 0; i < 50 && !waits(); i++) { draw(v, cx); if (!waits()) cx.flush(0); }
  expect(waits()).toBe(true);
  trimNow(v, s);
  expect(v.findTurn("0:10") != null).toBe(true);
  // A draw between, which makes the rows a late scroll looks its row up in.
  draw(v, cx);
  expect([v.rowIndex("0:10") >= 0, waits()]).toEqual([true, true]);
  const asks = [];
  const own = v.ownAsk;
  v.ownAsk = function (i, how) { asks.push(this.rowsMemo?.[i]?.key ?? "?"); return own.call(this, i, how); };
  cx.flush(16, 1);
  cx.flush(48, 1);
  expect(asks.filter((k) => `:${k}:`.includes(":0:10:"))).toEqual([]);
}));

// The row that was at the top can be one the next build does not make: a placeholder. What this
// proves is that the pane asks for the turn's head then. Where Herdr's new list starts with no
// ask made is not seen by any test.
const askedKeys = (v) => {
  const asks = [];
  const ask = v.askScroll;
  v.askScroll = function (i, how) { asks.push([this.rowsMemo?.[i]?.key ?? "?", how]); return ask.call(this, i, how); };
  return asks;
};
const drawOn = (v, cx) => { draw(v, cx); for (const ms of [0, 16, 48, 120]) { cx.flush(ms, 1); draw(v, cx); } };
held("a stopped row draw with a placeholder at the top that the next build has no more asks for its turn's head", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(8));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:4", cx);
  settleRows(v, cx);
  drawOn(v, cx);
  dropTimers(v, cx);
  v.scrollTo = null;
  const asks = askedKeys(v);
  v.topKey = "mr:0:4:0";
  v.bottomShown = false;
  v.drawingRow = { key: "0:4", lite: false };
  drawOn(v, cx);
  expect([v.rowCuts > 0, asks.some(([k]) => k === "0:4")]).toEqual([true, true]);
}));

for (const older of [false, true]) {
  held(`a trim of ${older ? "an older" : "the"} session with a placeholder at the top that the next build has no more asks for its turn's head`, ({ v, cx, s }) => heldClock(() => {
    feed(s, turns(20, (i) => paras(4, `Reply ${i}`)));
    if (older) {
      const b = T.newSession("00000000-0000-4000-8000-00000000000b", `${s.file}.b`);
      feed(b, turns(2));
      b.loaded = true;
      v.sessions = [s, b];
    }
    v.follow = false;
    settleRows(v, cx);
    v.toggle("0:15", cx);
    settleRows(v, cx);
    drawOn(v, cx);
    dropTimers(v, cx);
    v.scrollTo = null;
    v.toBottom = false;
    v.topKey = "mr:0:15:0";
    const k = trimNow(v, s);
    const asks = askedKeys(v);
    settleRows(v, cx);
    drawOn(v, cx);
    expect(asks.some(([x]) => x === `0:${15 - k}`)).toBe(true);
  }));
}

// A part measured after the pane's width changed and before the next build: the height now
// worked out is for the new width, and the record says the old one's.
held("a part's measure that comes after the pane's width changed leaves no height of the new width kept for the old", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(4));
  v.follow = false;
  settleRows(v, cx);
  v.toggle("0:2", cx);
  settleRows(v, cx);
  const r = v.baseRows.find((x) => x.kind === "md" && x.key.startsWith("md:0:2:"));
  const was = { ...v.partHs.get(r) };
  const h0 = v.height(r);
  const { paneW, width } = v;
  v.paneW = 260;
  v.width = 260;
  expect([was.h > 0, v.height(r) === h0]).toEqual([true, false]);
  v.probed(r.key, "x|x|x|x|x", { width: 240, height: 900 }, cx);
  v.paneW = paneW;
  v.width = width;
  const e = v.partHs.get(r);
  expect(e == null || e.geo !== was.geo || e.h === was.h).toBe(true);
}));

held("the row that stands for an open reply's rest is no place to keep, and a click on it selects its turn", ({ v, cx, s }) => heldClock(() => {
  feed(s, turns(4));
  v.follow = false;
  settleRows(v, cx);
  v.sel = "0:4";
  v.click("mr:0:2:0", cx);
  expect([NOT_A_PLACE.has("mr"), v.sel]).toEqual([true, "0:2"]);
}));

// Text with no space and a mark in every few characters, past what one view holds.
const run = (what) => `${what}，`.repeat(Math.ceil((MD_VIEW_CHARS + 900) / (what.length + 1)));
test("a word over a view in a fence left open stays whole, as typed", () => {
  const word = run("total");
  expect(word.length > MD_VIEW_CHARS).toBe(true);
  expect(mdChunks(`\`\`\`js\n${word}`).some((x) => x.includes(word))).toBe(true);
});
test("a word over a view in a fence whose own lines leave too little room stays whole, and prose after it is still split at its marks", () => {
  const word = run("total");
  const prose = run("route");
  const parts = mdChunks(`\`\`\`${"x".repeat(1800)}\n${word}\n\`\`\`\n${prose}`);
  expect([parts.some((x) => x.includes(word)), parts.some((x) => x.includes(prose)), parts.some((x) => x.includes("route，"))]).toEqual([true, false, true]);
});
