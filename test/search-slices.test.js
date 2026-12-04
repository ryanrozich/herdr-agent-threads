// bun test: a search on a long session does its matching in slices across draws, so no draw
// runs past Herdr's time for one (50 ms; past it Herdr stops the draw and shows "This view
// could not be re-rendered ... interrupted"). Before, the search field's count and its step
// buttons each walked every turn of the session in the draw, three to four walks a draw.
// Here the clock is the test's own: each read of a turn's prompt, the first thing a match
// reads, costs READ_MS, and nothing else costs anything. On the render harness
// (test/render-harness.js).
// The list draws the rows on screen, as Herdr's does (H.listWindow): with every row of 4,000
// drawn in each draw, one test took 15 to 20 s on a desktop and ran past its time on a slow
// runner. What is measured, the reads a search makes, is outside the list's items. Each test
// has a time of its own (SLOW) for a runner several times slower still.
import { afterEach, test, expect } from "bun:test";

import { draw, H, scripted, setup } from "./render-harness.js";

setup();

const DRAW_MS = 50;
const READ_MS = 0.05;
const TURNS = 4000;
const SLOW = 60000;
const ON_SCREEN = 40;
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + s * 1000).toISOString();
// Every 5th turn holds the words searched for: 800 matches in 4,000 turns.
const hasIt = (n) => n % 5 === 0;

afterEach(() => { H.listWindow = null; });

// A pane on a session of `turns` turns, of which the ones `has` names hold the words.
async function longPane(turns = TURNS, has = hasIt) {
  const ev = [];
  for (let n = 1; n <= turns; n++) {
    ev.push({ k: "p", o: "human", t: has(n) ? `Run the checkout test again, take ${n}` : `Tidy the cart page, take ${n}`, ts: at(2 * n) });
    ev.push({ k: "t", t: `Done with take ${n}.` }, { k: "d", ms: 1000, ts: at(2 * n + 1) });
  }
  const r = await scripted(ev);
  r.v.width = 900;
  r.v.debug = false;
  // The rows' own slice, as in Herdr: the harness builds every row in one go otherwise.
  r.v.buildMax = () => 10;
  H.listWindow = (n) => ({ start: Math.max(0, n - ON_SCREEN), end: n });
  // Every row built before the search starts, as on a session that has been open a while.
  draw(r.v, r.cx);
  for (let k = 0; k < 400 && r.v.rowJob; k++) { r.cx.flush(0); draw(r.v, r.cx); }
  return r;
}

// The test's clock: only a read of a turn's prompt moves it, while armed.
function costlyPrompts(s) {
  const real = performance.now;
  let T = real.call(performance);
  let armed = false;
  let reads = 0;
  performance.now = () => T;
  for (const turn of s.turns) {
    const p = turn.prompt;
    Object.defineProperty(turn, "prompt", { configurable: true, get() { if (armed) { T += READ_MS; reads++; } return p; }, set() {} });
  }
  return {
    // What fn cost on the test's clock, and how many prompts it read.
    timed(fn) { const t = T; const r0 = reads; armed = true; try { fn(); } finally { armed = false; } return { ms: T - t, reads: reads - r0 }; },
    done() { performance.now = real; },
  };
}

// Before the search was counted in slices there was nothing to wait for.
const searchDone = (v) => (v.searchDone ? v.searchDone() : true);

const settleSearch = (v, cx, clock) => {
  const draws = [];
  for (let k = 0; k < 400; k++) {
    draws.push(clock.timed(() => draw(v, cx)));
    cx.flush(0);
    if (!v.rowJob && searchDone(v) && !v.findLand) break;
  }
  return draws;
};

test("a search typed on a session of 4,000 turns keeps every draw inside Herdr's time, and ends with every match counted", async () => {
  const { v, cx, s } = await longPane();
  const clock = costlyPrompts(s);
  try {
    // Typing is not a draw, but Herdr times it too: the field's change is bounded as well.
    const typed = clock.timed(() => v.setQuery("checkout test", cx));
    expect(typed.ms).toBeLessThan(DRAW_MS);
    const draws = settleSearch(v, cx, clock);
    const worst = Math.max(...draws.map((d) => d.ms));
    expect(worst).toBeLessThan(DRAW_MS);
    // It took more than one draw: the work is spread, not left out.
    expect(draws.length).toBeGreaterThan(2);
    expect(searchDone(v)).toBe(true);
    expect(v.matchKeys().length).toBe(TURNS / 5);
    expect(v.sel).toBe(`0:${TURNS}`);
    expect(v.filterCount()).toBe(`1 of ${TURNS / 5} · newest first`);
  } finally { clock.done(); }
}, SLOW);

test("once a search is counted, a draw reads no turn for it again, and a step reads none", async () => {
  const { v, cx, s } = await longPane();
  const clock = costlyPrompts(s);
  try {
    v.setQuery("checkout test", cx);
    settleSearch(v, cx, clock);
    // The rows on screen read their own prompts to draw; no draw reads anything like a walk.
    const quiet = clock.timed(() => { draw(v, cx); draw(v, cx); });
    expect(quiet.reads).toBeLessThan(200);
    const step = clock.timed(() => { expect(v.action("olderMatch", cx)).toBe(true); });
    expect(step.reads).toBeLessThan(200);
    expect(v.sel).toBe(`0:${TURNS - 5}`);
    expect(v.filterCount()).toBe(`2 of ${TURNS / 5} · newest first`);
  } finally { clock.done(); }
}, SLOW);

test("while a search is still counting, the field says so and never says there are no matches", async () => {
  const { v, cx, s } = await longPane();
  const clock = costlyPrompts(s);
  // On the test's clock, as every ask outside a draw runs a slice of its own.
  const count = () => { let text; clock.timed(() => { text = v.filterCount(); }); return text; };
  try {
    clock.timed(() => v.setQuery("checkout test", cx));
    expect(searchDone(v)).toBe(false);
    expect(count().startsWith("Searching")).toBe(true);
    // The newest match is found in the first slice, and the selection goes to it at once.
    expect(v.sel).toBe(`0:${TURNS}`);
    // A search with no match anywhere says so only once every turn has been looked at.
    clock.timed(() => v.setQuery("walrus", cx));
    expect(count()).toBe("Searching…");
    settleSearch(v, cx, clock);
    expect(count()).toBe("No matches");
  } finally { clock.done(); }
}, SLOW);

test("each letter typed starts the count again without a walk of the session in any draw", async () => {
  const { v, cx, s } = await longPane();
  const clock = costlyPrompts(s);
  try {
    const costs = [];
    for (const q of ["c", "ch", "che", "chec", "check", "checko", "checkou", "checkout"]) {
      costs.push(clock.timed(() => v.setQuery(q, cx)).ms);
      costs.push(clock.timed(() => draw(v, cx)).ms);
      cx.flush(0);
    }
    expect(Math.max(...costs)).toBeLessThan(DRAW_MS);
    settleSearch(v, cx, clock);
    expect(v.matchKeys().length).toBe(TURNS / 5);
  } finally { clock.done(); }
}, SLOW);

test("a turn that comes in during a search is counted, and the turns counted before are not read again", async () => {
  const { v, cx, s } = await longPane();
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  draw(v, cx);
  const clock = costlyPrompts(s);
  try {
    v.setQuery("checkout test", cx);
    settleSearch(v, cx, clock);
    apply(s, { k: "p", o: "human", t: "One more checkout test, the last", ts: at(2 * TURNS + 10) });
    apply(s, { k: "t", t: "Done." });
    apply(s, { k: "d", ms: 1000, ts: at(2 * TURNS + 11) });
    const draws = settleSearch(v, cx, clock);
    expect(Math.max(...draws.map((d) => d.ms))).toBeLessThan(DRAW_MS);
    // The count went on from what was known: far fewer reads than one walk of the session.
    expect(draws.reduce((n, d) => n + d.reads, 0)).toBeLessThan(TURNS / 2);
    // The reader's place holds: a match coming in moves neither the selection nor its number
    // (heldCount), and the field says one came in.
    expect(v.sel).toBe(`0:${TURNS}`);
    expect(v.filterCount()).toBe(`1 of ${TURNS / 5} · newest first · 1 new`);
    // The newer step takes it into the count.
    expect(v.action("newerMatch", cx)).toBe(true);
    expect(v.sel).toBe(`0:${TURNS + 1}`);
    expect(v.matchKeys().length).toBe(TURNS / 5 + 1);
    expect(v.filterCount()).toBe(`1 of ${TURNS / 5 + 1} · newest first`);
  } finally { clock.done(); }
}, SLOW);

test("a search whose newest match is far back goes to it in a later draw, once the count has reached it", async () => {
  // The newest 1,000 turns hold no match: the first slices find none.
  const { v, cx, s } = await longPane(TURNS, (n) => hasIt(n) && n <= TURNS - 1000);
  const clock = costlyPrompts(s);
  const count = () => { let text; clock.timed(() => { text = v.filterCount(); }); return text; };
  try {
    const was = v.sel;
    clock.timed(() => v.setQuery("checkout test", cx));
    // Nothing found yet: the selection stays, the move is still owed, and the field does not
    // say there is no match.
    expect(v.sel).toBe(was);
    expect(v.findLand).not.toBeNull();
    expect(v.find.newest).toBeNull();
    expect(count()).toBe("Searching…");
    let draws = 0;
    let worst = 0;
    for (; draws < 400 && v.sel === was; draws++) {
      worst = Math.max(worst, clock.timed(() => draw(v, cx)).ms);
      cx.flush(0);
      if (v.sel === was) expect(count().startsWith("Searching…")).toBe(true);
    }
    expect(draws).toBeGreaterThan(2);
    expect(v.sel).toBe(`0:${TURNS - 1000}`);
    expect(v.findLand).toBeNull();
    worst = Math.max(worst, ...settleSearch(v, cx, clock).map((d) => d.ms));
    expect(worst).toBeLessThan(DRAW_MS);
    expect(v.sel).toBe(`0:${TURNS - 1000}`);
    expect(v.filterCount()).toBe(`1 of ${(TURNS - 1000) / 5} · newest first`);

    // A move by the reader before the count reaches a match calls the search's own move off.
    v.setQuery("", cx);
    v.sel = was;
    clock.timed(() => v.setQuery("test again", cx));
    expect(v.findLand).not.toBeNull();
    v.sel = `0:${TURNS - 3}`;
    settleSearch(v, cx, clock);
    expect(v.sel).toBe(`0:${TURNS - 3}`);
    expect(v.filterCount()).toBe(`${(TURNS - 1000) / 5} matches`);
  } finally { clock.done(); }
}, SLOW);

test("a step from a match the count has not reached yet goes to the next match from there, not to the newest", async () => {
  // No match in turns 1,001 to 1,899: more turns than one slice looks at.
  const { v, cx, s } = await longPane(TURNS, (n) => hasIt(n) && !(n > 1000 && n < 1900));
  const clock = costlyPrompts(s);
  const step = (name) => { const c = clock.timed(() => { expect(v.action(name, cx)).toBe(true); }); expect(c.ms).toBeLessThan(DRAW_MS); return c; };
  try {
    clock.timed(() => v.setQuery("checkout test", cx));
    expect(v.sel).toBe(`0:${TURNS}`);
    // The reader selects a match far back, which the count (newest first) has not reached.
    v.sel = "0:2000";
    expect(v.find.set.has("0:2000")).toBe(false);
    step("olderMatch");
    expect(v.sel).toBe("0:1995");
    step("newerMatch");
    step("newerMatch");
    expect(v.sel).toBe("0:2005");
    // Across turns with no match, more than one press looks through: the selection stays
    // until a press finds the next match, and each press goes on from where the last stopped.
    v.sel = "0:1900";
    step("olderMatch");
    expect(v.sel).toBe("0:1900");
    let presses = 1;
    for (; presses < 40 && v.sel === "0:1900"; presses++) step("olderMatch");
    expect(v.sel).toBe("0:1000");
    expect(presses).toBeGreaterThan(2);
    // With no match selected, a step still goes to the newest match.
    v.sel = "0:2001";
    step("olderMatch");
    expect(v.sel).toBe(`0:${TURNS}`);
    // All of it while the count was still under way.
    expect(searchDone(v)).toBe(false);
    // Once counted, the place agrees with where the steps went.
    v.sel = "0:2005";
    settleSearch(v, cx, clock);
    expect(v.sel).toBe("0:2005");
    expect(v.action("olderMatch", cx)).toBe(true);
    expect(v.sel).toBe("0:2000");
  } finally { clock.done(); }
}, SLOW);

// What a settled search gives is what one walk gave before: the same keys in the same order,
// from threadMatches over the list's turns. A guard: it passes on the walk too.
test("a settled search has the keys one walk of the session gives, hidden agent matches counted apart", async () => {
  const { v, cx, s } = await longPane(600);
  const { threadMatches } = await import("../mods/agent-threads/core/turns.js");
  // Some matching turns are an agent's, hidden while agent messages are off.
  // An agent's message with no reply text is not kept on screen (ui.js isShown).
  for (const n of [10, 20, 30]) { const t = s.turns[n - 1]; t.agent = true; t.finals = []; t.after = []; t.v = ++s.version; }
  draw(v, cx);
  v.setQuery("checkout test", cx);
  for (let k = 0; k < 400 && (v.rowJob || !searchDone(v)); k++) { draw(v, cx); cx.flush(0); }
  const keys = v.turnKeys(v.allRows());
  const walk = keys.filter((k) => threadMatches(s.turns, v.findTurn(k), "checkout test"));
  expect(v.matchKeys()).toEqual(walk);
  expect(walk.length).toBe(120 - 3);
  expect(v.filterCount()).toBe("1 of 117 · newest first · 3 hidden");
}, SLOW);
