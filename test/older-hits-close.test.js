// bun test: a search closed on an older match (mods/agent-threads/hitview.js hitsDrawn). The rows of the
// search stay on screen until the new ones are built, which takes several draws in a long session. The
// older matches were let go at once, so those rows lost them: three lines "turns hidden" and no match
// between them. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { draw, fakeMachine, H, openAt, keyEv, probeFrame, setup, simList } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, sleep } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { winOf } from "../mods/agent-threads/endwin.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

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

test("with the new rows long in coming, the list still goes to the match", async () => {
  const at = [40, 900, 2965, 2980];
  const m = fakeMachine("m1");
  claudeOn(m, session(3000, { reply: (k) => `reply ${k}${at.includes(k) ? " with a quokka" : ""}\n\nmore of it\n\nand its end` }));
  endServer("m1", {});
  const { v, cx } = await paneOn("m1/t4");
  Object.assign(v, { debug: false, listH: 600 });
  const sim = simList(v);
  openAt(v, cx, sim, 650);
  const s = v.current();
  const frames = async (until, n = 1500) => {
    let ok = 0;
    for (let i = 0; i < n && ok < 12; i++) {
      // Any wait for the rows to settle is over at once.
      if (v.scrollWait) v.scrollWait = 1;
      probeFrame(v, cx); v.olderCheck(cx); await sleep(3);
      ok = until() ? ok + 1 : 0;
    }
    expect(ok).toBe(12);
  };
  const quiet = () => !v.rowJob && v.probeLeft === 0 && idle(v, s) && !winOf(s).pinOut && !v.olderNow();
  v.setQuery("quokka", cx);
  await frames(quiet);
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  await frames(quiet);
  expect(v.no(v.findTurn(v.sel))).toBe("900");
  // No build ends until the turns around the match are held, and for some draws after that.
  const build = v.buildStep;
  v.buildStep = function (...a) { if (!this.rowJob) { this.buildMax = () => 0; build.apply(this, a); } };
  v.setQuery("", cx);
  await frames(() => droppedOf(s) < 900 && list(v).includes(859));
  delete v.buildStep;
  delete v.buildMax;
  await frames(quiet);
  expect(v.no(v.findTurn(v.sel))).toBe("900");
  expect(v.topKey).toMatch(/^\d+:-?\d+$/);
  expect(Math.abs(Number(v.no(v.findTurn(v.topKey))) - 900)).toBeLessThan(6);
}, 90000);

test("a search closed while the list only keeps its place stays on the turn selected", async () => {
  const { v, cx, s } = await searched();
  const sel = v.sel;
  expect(v.no(v.findTurn(sel))).toBe("2980");
  // As a page of another pane on the session leaves it, with the first match at the top (hold.js keepRow).
  v.scrollTo = { key: `0:${40 - droppedOf(s)}`, how: "top", keep: true };
  v.setQuery("", cx);
  await drawn(v, cx, () => !list(v).includes(859) && !apartOf(s.turns) && !v.rowJob && idle(v, s));
  expect(v.sel).toBe(sel);
  expect(droppedOf(s)).toBe(2950);
}, 60000);

test("the Trajectory in the Chat's place does not hold the matches of a search it closed", async () => {
  const { v, cx, s } = await searched();
  v.enterTraj();
  await drawn(v, cx, () => !apartOf(s.turns));
}, 60000);

test("while the turns load back to a pinned match of a closed search none is selected, and the pin key makes no second pin", async () => {
  const { v, cx, s } = await searched();
  v.action("olderMatch", cx);
  const pins = () => v.pinsIn(s).map((p) => p.n);
  v.key(keyEv("p"), cx);
  expect([v.no(v.findTurn(v.sel)), pins()]).toEqual(["900", [900]]);
  v.setQuery("", cx);
  expect([v.sel, v.follow, droppedOf(s)]).toEqual([null, false, 2950]);
  v.key(keyEv("p"), cx);
  expect(pins()).toEqual([900]);
  await drawn(v, cx, () => droppedOf(s) < 900 && !apartOf(s.turns) && idle(v, s));
  expect([v.no(v.findTurn(v.sel ?? "0:0")), pins(), v.follow]).toEqual(["900", [900], false]);
}, 60000);
