// bun test: a search closed on an older match (mods/agent-threads/hitview.js hitsDrawn). The rows of the
// search stay on screen until the new ones are built, which takes several draws in a long session. The
// older matches were let go at once, so those rows lost them: three lines "turns hidden" and no match
// between them. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { draw, fakeMachine, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, sleep, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { winOf } from "../mods/agent-threads/endwin.js";

setup();
afterEach(cleanup);

const list = (v) => (v.baseRows ?? []).map((r) => (r.turn ? `#${v.no(r.turn)}` : r.kind === "hidden" ? r.n : null)).filter((x) => x != null);
async function drawn(v, cx, until, n = 300) {
  for (let i = 0; i < n && !until(); i++) { draw(v, cx); cx.flush(0); v.olderCheck(cx); await sleep(5); }
  expect(until()).toBe(true);
}
async function searched() {
  const at = [40, 900, 2980];
  const m = fakeMachine("m1");
  claudeOn(m, session(3000, { reply: (k) => (at.includes(k) ? `reply ${k} with a quokka` : `reply ${k}`) }));
  endServer("m1", {});
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  Object.assign(v, { width: 600, paneW: 628, rootH: 700 });
  v.setQuery("quokka", cx);
  const rows = [39, "#40", 859, "#900", 2079, "#2980", 20];
  await drawn(v, cx, () => String(list(v)) === String(rows) && !winOf(s).pinOut);
  return { v, cx, s, rows };
}
// Draws in which the build of the new rows gets nowhere, until the call of what this returns.
function noTime(v) { v.buildStep = () => {}; return () => { delete v.buildStep; }; }

test("the rows of a search closed keep its older matches until the new rows are built", async () => {
  const { v, cx, s, rows } = await searched();
  const go = noTime(v);
  v.setQuery("", cx);
  for (let i = 0; i < 12; i++) { draw(v, cx); cx.flush(0); v.olderCheck(cx); await sleep(5); expect(list(v)).toEqual(rows); }
  // Then they go: nothing holds them any more.
  go();
  await drawn(v, cx, () => !list(v).includes(859) && !apartOf(s.turns) && idle(v, s));
  expect(droppedOf(s)).toBe(2950);
  expect(list(v).slice(-2)).toEqual(["#2999", "#3000"]);
}, 60000);

test("so they do while the turns around an older match come, a page at a time", async () => {
  const { v, cx, s, rows } = await searched();
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  expect(v.no(v.findTurn(v.sel))).toBe("40");
  // A build of its own, a few rows a draw: a jump waits for one that is under way.
  v.buildMax = () => 0;
  let seen = 0;
  v.setQuery("", cx);
  await drawn(v, cx, () => {
    // The search's rows as they were, or the new ones: never something in between.
    if (list(v).includes(859)) { seen++; expect(list(v)).toEqual(rows); }
    return droppedOf(s) < 40;
  });
  expect(seen).toBeGreaterThan(0);
  delete v.buildMax;
  await drawn(v, cx, () => !list(v).includes(859) && !apartOf(s.turns) && idle(v, s));
  expect(v.no(v.findTurn(v.sel))).toBe("40");
}, 60000);

test("a search closed before the step to an older match has landed still goes back to it", async () => {
  const { v, cx, s } = await searched();
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  expect(v.scrollTo?.key).toBe(v.sel);
  v.setQuery("", cx);
  await drawn(v, cx, () => !list(v).includes(859) && !apartOf(s.turns) && !v.rowJob && !v.scrollTo && idle(v, s));
  expect(v.no(v.findTurn(v.sel ?? "0:0"))).toBe("40");
  expect(v.follow).toBe(false);
  expect(droppedOf(s)).toBeLessThan(40);
}, 60000);
