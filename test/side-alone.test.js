// bun test: a side pane (y, the Inspector; v, the Pinned column) opened from a Chat that has a
// terminal under it leaves that terminal in the window. A px size has no axis in Herdr: before the
// split the Chat sits in a column, so a px sent then is its height. The figures are from a run of
// Herdr 0.1.21: a Chat 1500 px wide in a window 1300 px high, and the new pane 0 px wide beside
// the Chat's px, where no terminal shares the row.
import { afterEach, expect, test } from "bun:test";
import { fixture, H, log, makeCx, pane, setup, settle, state, Threads } from "./render-harness.js";

setup();

const real = Date.now;
afterEach(() => { Date.now = real; });

const sent = () => log.filter(([k, n]) => k === "run" && /^(pane\.(split|close)|layout\.resize)$/.test(n)).map(([, n, a]) => [n.split(".")[1], a.pane ?? a.id, a.px ?? (a.weight != null ? `weight ${a.weight}` : null)].filter((x) => x != null));
const measured = (id, w) => { state.shared["threads.width"] = { ...(state.shared["threads.width"] ?? {}), [id]: w }; };

// The Chat p2 of terminal t4 at 1500 px, with the terminal p6 under it.
async function chat(w = 1498) {
  const { v, cx } = await pane(fixture("--extra", "2"));
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p6", tab: "A", terminal: "t6" });
  v.width = v.paneW = w;
  v.pinAutoDone = true;
  let now = real();
  Date.now = () => now;
  H.log = [];
  const t = { v, cx, tick: (ms) => { now += ms; } };
  t.come = (id) => state.panes.push({ pane: id, tab: "A", terminal: null, mod: "agent-threads" });
  t.gone = (id) => { state.panes = state.panes.filter((p) => p.pane !== id); };
  // The new pane's width once it holds still, with polls on the way.
  t.settle = (id, width) => { if (width != null) measured(id, width); for (let i = 0; i < 40 && v.splitAsk; i++) { v.settleSplit(cx); t.tick(50); } cx.flush?.(0); };
  return t;
}
async function inspector(width, w, dockAsk = null) {
  const t = await chat(w);
  t.v.dockAsk = dockAsk;
  t.v.openTraj(t.cx);
  t.come("p3");
  t.settle("p3", width);
  return t;
}
async function column(width) {
  const t = await chat();
  t.v.openPinned(t.cx);
  t.come("p3");
  t.settle("p3", width);
  return t;
}

test("y and v split first, so the Chat's px after it is a width in a column too", async () => {
  for (const open of ["openTraj", "openPinned"]) {
    const { v, cx } = await chat();
    v[open](cx);
    expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500]]);
  }
});

test("the Inspector in a row with no terminal takes its width from the Chat, which fills the rest", async () => {
  await inspector(0);
  expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", "weight 1000"], ["resize", "p3", 560], ["resize", "p2", "weight 1"]]);
});

test("the Pinned column in a row with no terminal does the same, and is not landed on a weight", async () => {
  const { v, cx, tick } = await column(0);
  const [, , col, rest, ...more] = sent();
  expect(col).toEqual(["resize", "p3", 440]);
  expect(rest).toEqual(["resize", "p2", "weight 1"]);
  expect(more).toEqual([]);
  // The column's own poll, long after both stand still.
  const p = new Threads();
  const c = makeCx();
  p.init({ ...state.props, view: "pinned" }, c);
  await settle(p);
  p.myPane = "p3";
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
  measured("p2", 1057);
  p.paneW = 438;
  p.firstSizeAt = Date.now();
  H.log = [];
  for (let i = 0; i < 60; i++) { tick(100); p.pairPoll(c); }
  expect(sent()).toEqual([]);
  v.poll(cx);
  expect(sent()).toEqual([]);
});

test("with a terminal in the row, the Inspector and the column are sized as before", async () => {
  // The Chat gives what the other panes of the tab need to keep 200 px each.
  await inspector(810);
  expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", "weight 1000"], ["resize", "p3", 560], ["resize", "p2", 1352]]);
  await column(120);
  expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", 440]]);
  expect(state.shared["threads.sideAlone"]).toBe(undefined);
});

test("a column whose width never comes is sized as before, after 0.6 s", async () => {
  const { v, cx, tick, come } = await chat();
  v.openPinned(cx);
  come("p3");
  v.settleSplit(cx);
  tick(500);
  v.settleSplit(cx);
  expect(sent().length).toBe(2);
  tick(200);
  v.settleSplit(cx);
  expect(sent().slice(2)).toEqual([["resize", "p3", 440]]);
});

test("closed, a side pane of such a row sends the Chat no size: Herdr gives the room back", async () => {
  for (const [open, map] of [[inspector, "threads.trajByTerminal"], [column, "threads.pinnedByTerminal"]]) {
    const { v, cx, gone, tick } = await open(0);
    state.shared[map] = { t4: { pane: "p3" } };
    for (let i = 0; i < 5; i++) { v.poll(cx); cx.flush?.(0); tick(100); }
    expect(state.shared["threads.sideAlone"]).toEqual({ t4: { chat: "p2", ids: ["p3"] } });
    H.log = [];
    gone("p3");
    for (let i = 0; i < 40; i++) { v.poll(cx); cx.flush?.(0); tick(100); }
    expect(sent()).toEqual([]);
    expect(state.shared["threads.sideAlone"]).toEqual({});
  }
});

test("back from the bottom of the tab with no room there, the Inspector shows in the Chat, which keeps its height", async () => {
  const { v } = await inspector(0, 420, "right");
  expect(v.traj).toBe(true);
  expect(sent().slice(-2)).toEqual([["close", "p3"], ["resize", "p2", "weight 1"]]);
});

test("what an earlier Chat of the terminal left behind does not keep a width from the next one", async () => {
  const { v, cx, gone, tick } = await chat();
  state.shared["threads.sideAlone"] = { t4: { chat: "p1", ids: ["p0"] } };
  v.openTraj(cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  measured("p3", 810);
  for (let i = 0; i < 40; i++) { v.poll(cx); cx.flush?.(0); tick(50); }
  H.log = [];
  gone("p3");
  for (let i = 0; i < 40; i++) { v.poll(cx); cx.flush?.(0); tick(50); }
  expect(sent()[0]?.slice(0, 2)).toEqual(["resize", "p2"]);
});
