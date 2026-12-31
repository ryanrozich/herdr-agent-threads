// bun test: a jump in the Chat no layout has shown yet (landdue.js), when older turns come in or
// turns are let go before the next draw: every turn has a new number then, and the rows are still
// those before it. The list goes to the jump's turn under its new number. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { cutHead } from "../mods/agent-threads/budget.js";
import { pageOlder } from "../mods/agent-threads/endwin.js";
import { claudeOn, cleanup, endServer, paneOn, session } from "./endwin-harness.js";
import { draw, fakeMachine, H, setup, simList } from "./render-harness.js";

setup();
afterEach(() => { cleanup(); H.listWindow = null; });

const reply = (k) => Array.from({ length: 3 + (k % 5) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(4)}`).join("\n\n");

// A Chat at the end of 300 turns, the newest 50 held, that just landed a jump to held turn n.
async function jumped(n, { opened = false, scrollTo = null } = {}) {
  const m = fakeMachine("m1");
  claudeOn(m, session(300, { reply }));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  v.debug = false;
  v.listH = 600;
  v.width = 560;
  const sim = simList(v);
  sim.off = 1e9;
  v.askEnd();
  const draws = (k) => { for (; k > 0; k--) { draw(v, cx); cx.flush(200); } };
  draws(30);
  const s = v.current();
  const key = `0:${n}`;
  if (opened) { v.open.add(key); v.makeCode(key); draws(10); v.askEnd(); draw(v, cx); }
  v.follow = false;
  v.toBottom = false;
  v.sel = key;
  v.scrollTo = scrollTo ?? (opened ? { key: `md:${key}:0`, how: "land", or: [key] } : { key, how: "center" });
  draw(v, cx);
  expect(v.scrollTo).toBe(null);
  cx.timers = []; // stopped: what that draw asked for is lost
  const ends = () => { v.drawingRow = { key: "tail:0", lite: false }; draws(40); return sim.last(); };
  return { v, cx, s, sim, draws, turn: s.turns[n - 1], ends };
}
// Whether turn is on screen in the frame f, under the number it has now.
function shown(f, s, turn) {
  const mine = new RegExp(`(^|:)0:${s.turns.indexOf(turn) + 1}(:|$)`);
  let y = -f.off;
  for (let i = 0; i < f.keys.length; i++) {
    if (mine.test(String(f.keys[i])) && y + f.sizes[i] > 0 && y < 600) return true;
    y += f.sizes[i];
  }
  return false;
}

for (const n of [5, 40]) test(`every older turn comes in after a jump to turn ${n} of those held`, async () => {
  const { v, cx, s, turn, ends } = await jumped(n);
  expect((await pageOlder(s, v.endIo(s, cx), 500)).got).toBe("came");
  expect(s.turns.length).toBe(300);
  expect(v.scrollTo).toEqual({ key: `0:${250 + n}`, how: "center" });
  expect(shown(ends(), s, turn)).toBe(true);
}, 60000);

for (const opened of [false, true]) test(`turns let go after a jump to ${opened ? "the open reply of " : ""}turn 45`, async () => {
  const { v, s, turn, ends } = await jumped(45, { opened });
  v.trimmedAll(s, cutHead(s, 10));
  expect(v.scrollTo).toEqual(opened ? { key: "md:0:35:0", how: "land", or: ["0:35"] } : { key: "0:35", how: "center" });
  expect(shown(ends(), s, turn)).toBe(true);
}, 60000);

test("a reader at the top of the turns held, a row stopped, then a page: the same turn stays at its place", async () => {
  const { v, cx, s, turn, sim, draws } = await jumped(1);
  v.scrollTo = { key: "0:1", how: "top" };
  draws(20);
  const y = () => { const f = sim.last(); const mine = new RegExp(`(^|:)0:${s.turns.indexOf(turn) + 1}(:|$)`); let at = -f.off; for (let i = 0; i < f.keys.length; i++) { if (mine.test(String(f.keys[i]))) return Math.round(at); at += f.sizes[i]; } return null; };
  const before = y();
  expect(before).not.toBe(null);
  // Stopped in a row, and the list made again only measured its first one before the page came.
  v.drawingRow = { key: v.rows()[1].key, lite: false };
  const range = H.listWindow;
  H.listWindow = () => ({ start: 0, end: 1 });
  draw(v, cx);
  expect(v.landDue).toBe(null);
  H.listWindow = range;
  cx.timers = [];
  await pageOlder(s, v.endIo(s, cx), 50);
  expect(v.scrollTo).toMatchObject({ how: "top", keep: true });
  draws(20);
  expect(Math.abs(y() - before)).toBeLessThan(2);
}, 60000);

test("the jump's turn is let go: the row at the top is asked for", async () => {
  const { v, s } = await jumped(1);
  v.trimmedAll(s, cutHead(s, 10));
  expect(v.landDue).toBe(null);
  expect(v.scrollTo).toMatchObject({ how: "top", keep: true });
}, 60000);

test("a jump to a row that names no turn and is gone is not asked for again", async () => {
  const { v, s } = await jumped(5);
  v.landDue = { ...v.landDue, row: "no-such-row", key: "no-such-row" };
  v.trimmedAll(s, cutHead(s, 10));
  expect(v.scrollTo).toMatchObject({ how: "top", keep: true });
}, 60000);
