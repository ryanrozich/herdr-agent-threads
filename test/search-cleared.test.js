// bun test: a cleared search leaves the reader at the turn they were at. The list holds its place
// in px, so with every turn back in it the same px is another part of the session: a real Herdr
// showed turn 1 after Esc on a match at the session's end. On test/render-harness.js.
import { test, expect } from "bun:test";

import { draw, openAt, scripted, settleList, setup, simList } from "./render-harness.js";

setup();

const TURNS = 30;
// The newest turn with a match.
const LAST = 25;
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + s * 1000).toISOString();

// Every fifth turn up to LAST is about the checkout.
async function searched() {
  const ev = [];
  for (let n = 1; n <= TURNS; n++) {
    ev.push({ k: "p", o: "human", t: n % 5 === 0 && n <= LAST ? `Run the checkout test, take ${n}` : `Step ${n} of the cart page`, ts: at(60 * n) });
    ev.push({ k: "t", t: `Step ${n} is done.\n\nThe tests pass, and the page keeps its total.`, ts: at(60 * n + 2) }, { k: "d", ms: 3000, ts: at(60 * n + 3) });
  }
  const { v, cx } = await scripted(ev);
  const sim = simList(v);
  v.listH = 600;
  openAt(v, cx, sim, 700);
  v.action("filter", cx);
  type(v, cx, "checkout");
  settleList(v, cx, sim);
  v.action("open", cx);
  return { v, cx, sim };
}

// What the field does as a reader types: its text, then its change event.
function type(v, cx, text) { v.input.text = text; v.input.handlers.change?.({}, cx); }

// How much of the turn's first row is in view, in px.
function inView(sim, key, h) {
  const f = sim.last();
  const i = f.keys.indexOf(key);
  expect(i).toBeGreaterThan(-1);
  let y = -f.off;
  for (let k = 0; k < i; k++) y += f.sizes[k];
  return Math.min(y + f.sizes[i], h) - Math.max(y, 0);
}

const clears = {
  "Esc in the list": (v, cx) => { expect(v.action("escape", cx)).toBe(true); },
  "the field emptied by hand": (v, cx) => type(v, cx, ""),
  "an empty search from a command": (v, cx) => { v.action("search:", cx); },
};

for (const [name, clear] of Object.entries(clears)) {
  test(`${name}: the match the reader was at is still on screen`, async () => {
    const { v, cx, sim } = await searched();
    v.action("olderMatch", cx);
    settleList(v, cx, sim);
    expect(v.sel).toBe("0:20");
    clear(v, cx);
    settleList(v, cx, sim);
    expect(v.filterText()).toBe("");
    expect(sim.last().keys.filter((k) => /^0:\d+$/.test(k)).length).toBe(TURNS);
    expect(v.sel).toBe("0:20");
    expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
  });
}

test("a reader who wheeled away from the selected match keeps the match on screen, not the selected one", async () => {
  const { v, cx, sim } = await searched();
  expect(v.sel).toBe(`0:${LAST}`);
  sim.wheel(5000);
  settleList(v, cx, sim);
  expect(inView(sim, "0:5", v.listH)).toBeGreaterThan(20);
  expect(v.onScreen(v.sel)).toBe(false);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect(inView(sim, "0:5", v.listH)).toBeGreaterThan(20);
  expect(v.sel).toBe(`0:${LAST}`);
});

test("a reader on the last match is still at it, though newer turns come back below it", async () => {
  const { v, cx, sim } = await searched();
  v.action("prev", cx);
  settleList(v, cx, sim);
  v.action("next", cx);
  settleList(v, cx, sim);
  expect([v.sel, v.follow]).toEqual([`0:${LAST}`, true]);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect(v.follow).toBe(false);
  // It is open: its message is the row after its head.
  expect(inView(sim, `you:0:${LAST}`, v.listH)).toBeGreaterThan(20);
});

test("a search taken back letter by letter keeps the match on screen", async () => {
  const { v, cx, sim } = await searched();
  v.action("olderMatch", cx);
  settleList(v, cx, sim);
  for (let q = "checkou"; ; q = q.slice(0, -1)) {
    type(v, cx, q);
    settleList(v, cx, sim);
    expect(v.sel).toBe("0:20");
    expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
    if (!q) break;
  }
});

test("Esc before the step to a match is drawn: the list still goes to that match", async () => {
  const { v, cx, sim } = await searched();
  v.action("olderMatch", cx);
  settleList(v, cx, sim);
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  expect(v.sel).toBe("0:5");
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect(inView(sim, "0:5", v.listH)).toBeGreaterThan(20);
});

test("a search that finds nothing takes the reader back to where they were", async () => {
  const { v, cx, sim } = await searched();
  v.action("escape", cx);
  v.action("latest", cx);
  settleList(v, cx, sim);
  const sel = v.sel;
  sim.wheel(1500);
  settleList(v, cx, sim);
  expect(v.onScreen(sel)).toBe(false);
  const at = v.placeTurn();
  v.action("filter", cx);
  type(v, cx, "zzz");
  settleList(v, cx, sim);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect(inView(sim, at, v.listH)).toBeGreaterThan(20);
});

test("a reader who follows the session, and a search that moved nothing: the list still follows", async () => {
  const { v, cx, sim } = await searched();
  v.action("escape", cx);
  v.action("latest", cx);
  settleList(v, cx, sim);
  expect([v.follow, v.sel]).toEqual([true, `0:${TURNS}`]);
  v.action("filter", cx);
  type(v, cx, `take ${TURNS} and more`);
  settleList(v, cx, sim);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect([v.follow, sim.last().end]).toEqual([true, true]);
  type(v, cx, `Step ${TURNS} is done`);
  settleList(v, cx, sim);
  expect([v.follow, v.sel]).toEqual([true, `0:${TURNS}`]);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect([v.follow, sim.last().end]).toEqual([true, true]);
  draw(v, cx);
});

// The pane reads a line the session's file gained, as it does for a live session.
function newTurn(v) {
  const s = v.current();
  const was = s.turns.at(-1);
  s.turns.push({ ...was, n: was.n + 1, prompt: "One more thing", ts: was.ts + 60000 });
  s.version++;
}

test("a reader who follows, and a turn that comes in during a search: the list still follows after Esc", async () => {
  for (const q of ["zzz", `Step ${TURNS} is done`]) {
    const { v, cx, sim } = await searched();
    v.action("escape", cx);
    v.action("latest", cx);
    settleList(v, cx, sim);
    v.action("filter", cx);
    type(v, cx, q);
    settleList(v, cx, sim);
    newTurn(v);
    settleList(v, cx, sim);
    v.action("escape", cx);
    settleList(v, cx, sim);
    expect([q, v.follow, sim.last().end]).toEqual([q, true, true]);
  }
});

test("a letter too many, taken off again: the match the reader was at is back on screen", async () => {
  const { v, cx, sim } = await searched();
  v.action("olderMatch", cx);
  settleList(v, cx, sim);
  type(v, cx, "checkoutt");
  settleList(v, cx, sim);
  type(v, cx, "checkout");
  settleList(v, cx, sim);
  type(v, cx, "checkou");
  settleList(v, cx, sim);
  type(v, cx, "c");
  settleList(v, cx, sim);
  expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
  type(v, cx, "czz");
  settleList(v, cx, sim);
  type(v, cx, "c");
  settleList(v, cx, sim);
  expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
});

test("Esc on a letter too many: the match the reader had stepped to is back on screen", async () => {
  const { v, cx, sim } = await searched();
  v.action("olderMatch", cx);
  settleList(v, cx, sim);
  type(v, cx, "checkoutt");
  settleList(v, cx, sim);
  v.action("escape", cx);
  settleList(v, cx, sim);
  expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
});

test("a server's result that comes later than the wider search: the list goes to the reader's match with it", async () => {
  const { v, cx, sim } = await searched();
  v.action("olderMatch", cx);
  settleList(v, cx, sim);
  const pending = v.searchPending;
  const hits = v.hitOf;
  v.searchPending = (q) => Boolean(q);
  v.hitOf = () => false;
  type(v, cx, "c");
  settleList(v, cx, sim);
  expect(sim.last().keys).not.toContain("0:20");
  v.searchPending = pending;
  v.hitOf = hits;
  v.find = null;
  v.rowsKey = null;
  settleList(v, cx, sim);
  expect(v.sel).toBe("0:20");
  expect(inView(sim, "0:20", v.listH)).toBeGreaterThan(20);
});
