// bun test: older turns coming into a Chat (budget.js growHead), stopped by Herdr at any point of it.
// The turns held get new numbers then, one after the other, and the keys of the reader's place go by
// them. The Chat draws before the page is asked for again, and the reader stays at their turn.
// Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { loadOlder, pageOlder, paneCheck, reach } from "../mods/agent-threads/endwin.js";
import { listMade, oldLaid } from "../mods/agent-threads/oldlist.js";
import { claudeOn, cleanup, endServer, paneOn, session } from "./endwin-harness.js";
import { draw, fakeMachine, H, setup, simList } from "./render-harness.js";

setup();
afterEach(() => { cleanup(); H.listWindow = null; });

const reply = (k) => Array.from({ length: 3 + (k % 5) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(4)}`).join("\n\n");

// A Chat of 300 turns, the newest 50 held, its reader at held turn 30.
async function reading() {
  const m = fakeMachine("m1");
  claudeOn(m, session(300, { reply }));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  Object.assign(v, { debug: false, listH: 600, width: 560 });
  const sim = simList(v);
  sim.off = 1e9;
  v.askEnd();
  const draws = (k) => { for (; k > 0; k--) { draw(v, cx); cx.flush(200); } };
  draws(30);
  const s = v.current();
  v.follow = false;
  v.toBottom = false;
  v.scrollTo = { key: "0:30", how: "top" };
  draws(20);
  const turn = s.turns[29];
  // The px of the turn's row from the list's top edge, under the number it has in the list.
  const y = () => {
    const f = sim.last();
    const i = f.keys.indexOf(`0:${s.turns.indexOf(turn) + 1}`);
    return i < 0 ? null : Math.round(f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off);
  };
  return { v, cx, s, sim, draws, turn, y, page: (most = 500) => pageOlder(s, v.endIo(s, cx), most) };
}
// The next time t gets a number, Herdr stops the work.
function stopAt(t) {
  const n = t.n;
  const set = (value) => Object.defineProperty(t, "n", { configurable: true, enumerable: true, writable: true, value });
  Object.defineProperty(t, "n", { configurable: true, enumerable: true, get: () => n, set: () => { set(n); throw new Error("interrupted"); } });
}
// The same right before the list of turns has the page.
function stopList(s) {
  s.turns.unshift = () => { delete s.turns.unshift; throw new Error("interrupted"); };
}
// The same once it has, before the first key moved.
function stopKeys(s, v) {
  v.sessions.indexOf = (...x) => {
    if (s.turns.length > 50) { delete v.sessions.indexOf; throw new Error("interrupted"); }
    return Array.prototype.indexOf.apply(v.sessions, x);
  };
}
const stops = {
  "at the first turn held": (s) => stopAt(s.turns[0]),
  "before the reader's turn": (s) => stopAt(s.turns[10]),
  "at the reader's turn": (s) => stopAt(s.turns[29]),
  "after the reader's turn": (s) => stopAt(s.turns[35]),
  "at the last turn held": (s) => stopAt(s.turns[49]),
  "once every turn has its number": stopList,
  "once the list has the page": stopKeys,
};
for (const [where, stop] of Object.entries(stops)) test(`a page of older turns stopped ${where}: the reader stays at their turn`, async () => {
  const { v, s, draws, turn, y, page } = await reading();
  expect(y()).toBe(0);
  stop(s, v);
  const got = await page().then((r) => r.got);
  draws(3);
  const between = y();
  const nums = s.turns.every((t, i) => t.n === i + 1);
  for (let k = 0; k < 20 && s.turns.length < 300; k++) { await page(); draws(3); }
  draws(20);
  if (process.env.SHOW) console.log(`${where.padEnd(32)} got ${got} between ${between} nums ${nums} | after ${y()} turns ${s.turns.length} nums ${s.turns.every((t, i) => t.n === i + 1)} place ${v.stay?.head} turn ${turn.n}`);
  expect([between, nums]).toEqual([0, true]);
  expect([s.turns.length, turn.n, y()]).toEqual([300, 280, 0]);
  expect(s.turns.every((t, i) => t.n === i + 1)).toBe(true);
}, 60000);

test("a page stopped before the keys moved, and the next one with no draw in between: the reader stays at their turn", async () => {
  const { v, s, draws, turn, y, page } = await reading();
  stopKeys(s, v);
  expect((await page(100)).got).toBe("failed");
  expect(s.turns.length).toBe(150);
  expect((await page(100)).got).toBe("came");
  draws(20);
  expect([s.turns.length, turn.n, y()]).toEqual([250, 230, 0]);
}, 60000);

test("a jump that waited for the page goes to its turn, also when the keys had not moved as the page came", async () => {
  const at = async (go) => {
    const c = await reading();
    await go(c);
    for (let k = 0; k < 30; k++) { c.draws(2); await new Promise((done) => setTimeout(done, 5)); }
    return c.v.no(c.v.findTurn(c.v.sel));
  };
  expect(await at(({ v, cx, s }) => { v.reachFor(s, 100, cx); })).toBe("100");
  expect(await at(({ v, cx, s }) => { stopKeys(s, v); v.reachFor(s, 100, cx); })).toBe("100");
  // As Herdr stops: nothing after the stop runs, and the 1 s timer looks for the jump before a draw.
  expect(await at(async ({ v, cx, s }) => {
    reach(s, 100, { jump: true }, v);
    stopKeys(s, v);
    await expect(loadOlder(s, v.endIo(s, cx), 200)).rejects.toThrow("interrupted");
    paneCheck(v, cx);
  })).toBe("100");
}, 60000);

test("the keys that a draw moves are moved under its stop watch: one stopped there is asked for again", async () => {
  const { v, cx, s, draws } = await reading();
  stopKeys(s, v);
  await expect(loadOlder(s, v.endIo(s, cx), 100)).rejects.toThrow("interrupted");
  const watched = [];
  const { trimmedAll } = v;
  v.trimmedAll = function (...a) { watched.push(v.renderOpen); return trimmedAll.apply(this, a); };
  draws(2);
  expect(watched).toEqual([true]);
}, 60000);

test("the list drawn before the page came, laid out once more as the next draw is stopped: the reader stays at their turn", async () => {
  for (const pages of [1, 2]) for (const wheel of [0, 60]) for (const open of [true, false]) {
    const { v, cx, sim, draws, turn, y, page } = await reading();
    const old = H.lastList;
    for (let k = 0; k < pages; k++) expect((await page(100)).got).toBe("came");
    // Herdr stops the next draw before it has asked its list for anything, and shows the old one again.
    const { rows } = v;
    v.rows = () => { throw new Error("interrupted"); };
    expect(() => draw(v, cx)).toThrow("interrupted");
    v.rows = rows;
    v.renderOpen = open; // a stop runs no catch, so its watch stays set; an error's does not
    H.lastList = old;
    if (wheel) sim.wheel(-wheel);
    old.draw(H.listWindow(old.keys.length));
    draws(20);
    expect([pages, wheel, open, turn.n, y()]).toEqual([pages, wheel, open, 30 + 100 * pages, 0 - wheel]);
    cleanup();
    H.listWindow = null;
  }
}, 60000);

test("a list from before the turns got new numbers is read for its offset, and for nothing else", () => {
  let read = 0;
  const p = { renderOpen: false, scrollAsk: null, stay: null, trackOff: () => { read++; } };
  const slots = [40, 40];
  listMade(p, slots);
  expect([oldLaid(p, slots, {}), read]).toEqual([false, 0]);
  p.keyMoves = 1;
  expect([oldLaid(p, slots, {}), read]).toEqual([true, 1]);
  listMade(p, slots);
  expect([oldLaid(p, slots, {}), read]).toEqual([false, 1]);
});
