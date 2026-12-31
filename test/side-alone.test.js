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
  t.runs = (ms) => { for (let i = 0; i < ms; i += 50) { t.tick(50); cx.flush(50, 1); } };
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
  expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", "weight 1000"], ["resize", "p2", "weight 1"], ["resize", "p3", 560]]);
  // A narrower Chat keeps 240 px: the panes in other rows of the tab need nothing of this one.
  await inspector(0, 698);
  expect(sent().slice(-2)).toEqual([["resize", "p2", "weight 1"], ["resize", "p3", 460]]);
});

test("the Pinned column in a row with no terminal does the same, and is not landed on a weight", async () => {
  const { v, cx, tick } = await column(0);
  // Next to no width is looked at once more, at a weight that would take a terminal's room.
  expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", "weight 1000"], ["resize", "p3", 440], ["resize", "p2", "weight 1"]]);
  // The column's own poll, long after both stand still.
  const props = state.props;
  state.props = { ...props, view: "pinned" };
  const p = new Threads();
  const c = makeCx();
  p.init(state.props, c);
  await settle(p);
  state.props = props;
  p.myPane = "p3";
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
  measured("p2", 1057);
  p.paneW = 438;
  p.weightsOk = true;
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
  for (const w of [9, 120]) {
    await column(w);
    expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500], ["resize", "p3", 440]]);
  }
  expect(state.shared["threads.sideAlone"]).toBe(undefined);
});

test("a column whose width never comes is sized as before, after 1.5 s", async () => {
  const { v, cx, tick, come } = await chat();
  v.openPinned(cx);
  come("p3");
  v.settleSplit(cx);
  tick(1400);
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
  // What goes to the Chat goes before the close, which leaves it alone in its column.
  expect(sent().slice(-3)).toEqual([["resize", "p2", "weight 1"], ["resize", "p3", 200], ["close", "p3"]]);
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

// A terminal whose own weight is in the hundreds (as a drag may leave it) gives the new column next
// to nothing at the split's weight.
test("a column with no width at first, that a second look finds beside a terminal, is sized as before", async () => {
  const { v, cx, come, settle } = await chat();
  v.openPinned(cx);
  come("p3");
  measured("p3", 0);
  v.settleSplit(cx);
  expect(sent().slice(2)).toEqual([["resize", "p3", "weight 1000"]]);
  settle("p3", 410);
  expect(sent().slice(3)).toEqual([["resize", "p3", 440]]);
  expect(state.shared["threads.sideAlone"]).toBe(undefined);
});

// The Chat found its weight beside a terminal 400 px wide, and was split down after that.
test("what the Chat knows of its row from before does not hide that no terminal shares it now", async () => {
  const known = async () => {
    const t = await chat();
    t.v.weightNow = 3.75;
    t.v.weighLine = { a: 1 / 1900, b: 1 / 1900 };
    t.v.openPinned(t.cx);
    // The whole width through the split, not the one the old row asks for.
    expect(sent()).toEqual([["split", "p2"], ["resize", "p2", 1500]]);
    t.come("p3");
    return t;
  };
  (await known()).settle("p3", 0);
  expect(sent().slice(-2)).toEqual([["resize", "p3", 440], ["resize", "p2", "weight 1"]]);
  // With the terminal still there, the Chat gives what it gave before.
  (await known()).settle("p3", 260);
  const [, , give, col, ...more] = sent();
  expect(give[1]).toBe("p2");
  expect(give[2]).toBeLessThan(1500);
  expect(col).toEqual(["resize", "p3", 440]);
  expect(more).toEqual([]);
});

test("w, - and = in such a row size the side pane, and the Chat keeps filling the rest", async () => {
  for (const [open, map, px] of [[inspector, "threads.trajByTerminal", 560], [column, "threads.pinnedByTerminal", 440]]) {
    const { v, cx } = await open(0);
    state.shared[map] = { t4: { pane: "p3" } };
    measured("p2", 1495 - px);
    measured("p3", px - 2);
    H.log = [];
    v.resizeColumn(-1, cx);
    expect(sent().length).toBe(1);
    expect(sent()[0][1]).toBe("p3");
    H.log = [];
    v.fitToReading(cx);
    expect(sent()).toEqual([["resize", "p3", state.shared["threads.width"].p2 + state.shared["threads.width"].p3 + 4 - v.readingPx()]]);
  }
});

test("a column closed before its first width ends the ask, and the keys work again", async () => {
  const { v, cx, come, gone } = await chat();
  v.openPinned(cx);
  come("p3");
  v.settleSplit(cx);
  expect(v.splitAsk).not.toBe(null);
  gone("p3");
  v.settleSplit(cx);
  expect(v.splitAsk).toBe(null);
  expect(v.weighAt).toBeGreaterThan(0);
});

test("while it waits, the column is this Chat's at once, and no other pane is taken for it", async () => {
  const { v, cx, come, settle } = await chat();
  v.openPinned(cx);
  come("p3");
  v.settleSplit(cx);
  expect(state.shared["threads.pinnedByTerminal"].t4).toEqual({ pane: "p3" });
  state.panes.unshift({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
  settle("p3", 0);
  expect(sent().filter((x) => x[1] === "p9")).toEqual([]);
  expect(sent().slice(-2)).toEqual([["resize", "p3", 440], ["resize", "p2", "weight 1"]]);
});

test("y pressed while the column waits does not end the wait", async () => {
  const { v, cx, come, settle } = await chat();
  v.openPinned(cx);
  come("p3");
  v.settleSplit(cx);
  v.openTraj(cx);
  expect(sent().length).toBe(2);
  settle("p3", 0);
  expect(sent().at(-1)).toEqual(["resize", "p2", "weight 1"]);
});

test("a column a pin opened gives the keyboard back at once", async () => {
  const { v, cx, come } = await chat();
  v.openPinned(cx, true);
  come("p3");
  v.settleSplit(cx);
  v.settleSplit(cx);
  expect(log.filter(([, n]) => n === "pane.focus").map((x) => x[2])).toEqual([{ pane: "p2" }]);
});

test("both side panes in such a row: closed one after the other, neither close sends the Chat a size", async () => {
  const { v, cx, gone, tick, come, settle } = await column(0);
  measured("p2", 1057);
  measured("p3", 438);
  v.width = v.paneW = 1057;
  v.openTraj(cx);
  come("p4");
  settle("p4", 0);
  expect(state.shared["threads.sideAlone"].t4.ids).toEqual(["p3", "p4"]);
  const polls = () => { for (let i = 0; i < 30; i++) { v.poll(cx); cx.flush?.(0); tick(100); } };
  polls();
  for (const [id, left] of [["p3", { t4: { chat: "p2", ids: ["p4"] } }], ["p4", {}]]) {
    H.log = [];
    gone(id);
    polls();
    expect(sent().filter((x) => x[1] === "p2")).toEqual([]);
    expect(state.shared["threads.sideAlone"]).toEqual(left);
  }
});

test("the Inspector moved to the bottom of the tab leaves such a row though its pane is still there", async () => {
  const { v, cx, tick } = await inspector(0);
  const polls = () => { for (let i = 0; i < 10; i++) { v.poll(cx); cx.flush?.(0); tick(100); } };
  polls();
  H.log = [];
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p3", dock: "bottom" } };
  polls();
  expect(sent().filter((x) => x[1] === "p2")).toEqual([]);
  expect(state.shared["threads.sideAlone"]).toEqual({});
});

const waiting = async () => {
  const t = await chat();
  t.v.openPinned(t.cx);
  t.come("p3");
  t.v.settleSplit(t.cx);
  return t;
};

test("y or w pressed while the column waits is done once both panes report the widths they were sent", async () => {
  for (const [name, says] of [["openTraj", ["split", "p2"]], ["fitToReading", ["resize", "p3", 597]]]) {
    const { v, cx, settle, runs } = await waiting();
    let drawn = 0;
    cx.notify = () => { drawn++; };
    v[name](cx);
    v[name](cx);
    runs(200);
    expect(drawn).toBe(0);
    settle("p3", 0);
    H.log = [];
    runs(500);
    // Not yet: the column still reports the width it had.
    expect(sent()).toEqual([]);
    // Nor while the Chat's width still changes.
    measured("p3", 438);
    for (const w of [1300, 1200, 1100]) { measured("p2", w); runs(50); }
    expect(sent()).toEqual([]);
    measured("p2", 1057);
    expect(drawn).toBe(0);
    runs(150);
    expect(sent()[0]).toEqual(says);
    expect(sent().filter((x) => x[0] === says[0] && x[1] === says[1]).length).toBe(1);
    expect(drawn).toBeGreaterThan(0);
  }
});

test("a key kept for a width that never comes is done after a second", async () => {
  const { v, cx, settle, runs } = await waiting();
  v.openTraj(cx);
  settle("p3", 0);
  H.log = [];
  runs(1200);
  expect(sent()[0]).toEqual(["split", "p2"]);
});

test("a key kept is not lost when another press ends the wait", async () => {
  const { v, cx, runs } = await waiting();
  v.fitToReading(cx);
  measured("p3", 300);
  // As y's press does it: no timer to hand.
  v.splitBusy(null);
  expect(v.splitAsk).toBe(null);
  measured("p3", 438);
  H.log = [];
  runs(400);
  expect(sent()).toContainEqual(["resize", "p2", v.readingPx()]);
});

test("the width w leaves the side pane is not kept as one the reader chose, and has the column's limit", async () => {
  for (const [w2, px, words] of [[1057, 597, /reading width, 902 px/], [2157, 640, /goes no further/]]) {
    const { v, cx, tick } = await column(0);
    state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
    state.shared["threads.pinWidth"] = { px: 440 };
    measured("p2", w2);
    measured("p3", 438);
    H.log = [];
    v.fitToReading(cx);
    const to = sent()[0][2];
    expect(to).toBe(px);
    expect(v.toast.text).toMatch(words);
    const props = state.props;
    state.props = { ...props, view: "pinned" };
    const p = new Threads();
    p.init(state.props, makeCx());
    await settle(p);
    state.props = props;
    p.firstSizeAt = 1;
    tick(5000);
    const kept = (paneW) => { p.paneW = paneW; p.shareWidth(); return state.shared["threads.pinWidth"].px; };
    expect(kept(to - 2)).toBe(440);
    // One the reader drags is.
    expect(kept(500)).toBe(502);
  }
});

test("w beside a terminal goes the usual way", async () => {
  const { v, cx } = await column(300);
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
  measured("p2", 1057);
  measured("p3", 438);
  H.log = [];
  v.fitToReading(cx);
  expect(sent()[0].slice(0, 2)).toEqual(["resize", "p2"]);
});

// Herdr takes up to 300 ms to apply a weight, more on a busy computer.
test("the second look waits 0.4 s for the width a terminal leaves", async () => {
  const { v, cx, come, tick } = await chat();
  v.openPinned(cx);
  come("p3");
  measured("p3", 0);
  v.settleSplit(cx);
  tick(350);
  v.settleSplit(cx);
  expect(sent().length).toBe(3);
  measured("p3", 410);
  v.settleSplit(cx);
  expect(sent().slice(3)).toEqual([["resize", "p3", 440]]);
});

test("with the column closed before its width came, y still opens the Inspector, and w sends the Chat no px", async () => {
  for (const [name, split] of [["openTraj", true], ["fitToReading", false]]) {
    const { v, cx, gone, runs } = await waiting();
    v[name](cx);
    gone("p3");
    v.settleSplit(cx);
    H.log = [];
    runs(300);
    expect(sent().some((x) => x[0] === "split")).toBe(split);
    if (!split) expect(sent().filter((x) => typeof x[2] === "number")).toEqual([]);
  }
});

test("w pressed before the split has made its pane is not undone when the column is sized", async () => {
  const { v, cx, come, settle, runs } = await chat();
  v.openPinned(cx);
  H.log = [];
  v.fitToReading(cx);
  expect(sent()).toEqual([]);
  come("p3");
  settle("p3", 300);
  measured("p3", 438);
  runs(300);
  expect(sent().filter((x) => x[1] === "p2").at(-1)).toEqual(["resize", "p2", v.readingPx()]);
});

test("w kept for a split that never comes is done when the ask runs out", async () => {
  const { v, cx, runs } = await chat();
  v.openPinned(cx);
  v.fitToReading(cx);
  H.log = [];
  for (let i = 0; i < 6; i++) { runs(1000); v.splitBusy(cx); }
  expect(sent()).toContainEqual(["resize", "p2", v.readingPx()]);
});

test("a key pressed just after the column is sized waits for the widths too, and one pressed later does not", async () => {
  const { v, cx, runs } = await column(0);
  H.log = [];
  v.openTraj(cx);
  runs(100);
  expect(sent()).toEqual([]);
  measured("p2", 1057);
  measured("p3", 438);
  runs(150);
  expect(sent()[0]).toEqual(["split", "p2"]);
  const u = await column(0);
  measured("p2", 1057);
  measured("p3", 438);
  H.log = [];
  u.v.openTraj(u.cx);
  expect(sent()[0]).toEqual(["split", "p2"]);
});

test("a key pressed for a second column is not dropped with the first, closed one", async () => {
  const { v, cx, come, gone, settle, runs } = await waiting();
  v.fitToReading(cx);
  gone("p3");
  v.settleSplit(cx);
  v.openPinned(cx);
  v.fitToReading(cx);
  come("p5");
  settle("p5", 300);
  measured("p5", 438);
  H.log = [];
  runs(300);
  expect(sent()).toContainEqual(["resize", "p2", v.readingPx()]);
});

test("w and y pressed while the column waits: y reads the widths w left", async () => {
  const { v, cx, settle, runs } = await waiting();
  v.fitToReading(cx);
  v.openTraj(cx);
  settle("p3", 0);
  measured("p2", 1057);
  measured("p3", 438);
  H.log = [];
  runs(300);
  // w alone: the column still reports its old width, and then the Chat does.
  expect(sent()).toEqual([["resize", "p3", 597]]);
  measured("p3", 595);
  runs(300);
  expect(sent().length).toBe(1);
  measured("p2", 900);
  runs(150);
  expect(sent()[1]).toEqual(["split", "p2"]);
});

test("a key kept waits for the Chat's new width too, not only for the column's", async () => {
  const { v, cx, settle, runs } = await waiting();
  measured("p2", 1498);
  v.openTraj(cx);
  settle("p3", 0);
  measured("p3", 438);
  H.log = [];
  runs(300);
  expect(sent()).toEqual([]);
  measured("p2", 1057);
  runs(150);
  expect(sent()[0]).toEqual(["split", "p2"]);
});

test("beside a terminal, w kept with y runs while the Inspector opens, as one pressed then does", async () => {
  const { v, cx, come, settle, runs } = await waiting();
  v.openTraj(cx);
  v.fitToReading(cx);
  settle("p3", 300);
  measured("p3", 438);
  H.log = [];
  runs(150);
  expect(sent()[0]).toEqual(["split", "p2"]);
  come("p4");
  v.settleSplit(cx);
  runs(150);
  expect(v.splitAsk?.made).toBe("p4");
  expect(sent()).toContainEqual(["resize", "p2", v.readingPx()]);
});

test("w right after the Inspector opened in such a row waits for the widths", async () => {
  const { v, cx, runs } = await inspector(0);
  measured("p2", 1498);
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p3" } };
  H.log = [];
  v.fitToReading(cx);
  runs(200);
  expect(sent()).toEqual([]);
  measured("p2", 937);
  measured("p3", 558);
  runs(150);
  expect(sent()).toEqual([["resize", "p3", 937 + 558 + 4 - v.readingPx()]]);
});

test("- and = before the column has the width it was sent are done from that one, in the Chat and in the column", async () => {
  // first: what the split gives it, beside a terminal some width of its own.
  for (const [inColumn, first] of [[false, 0], [true, 0], [false, 268], [true, 268]]) {
    const { v, cx, settle, runs } = await waiting();
    measured("p2", 1498);
    measured("p3", first);
    let by = v;
    let its = cx;
    if (inColumn) {
      const props = state.props;
      state.props = { ...props, view: "pinned" };
      by = new Threads();
      its = makeCx();
      by.init(state.props, its);
      state.props = props;
      by.me = () => state.panes.find((p) => p.pane === "p3");
      by.mainPane = () => state.panes.find((p) => p.pane === "p2");
      by.firstSizeAt = Date.now();
    }
    const both = (ms) => { for (let i = 0; i < ms; i += 50) { runs(50); if (inColumn) its.flush(50, 1); } };
    H.log = [];
    by.resizeColumn(40, its);
    by.resizeColumn(40, its);
    if (!first) both(100);
    expect(sent().filter((x) => x[1] === "p3" && typeof x[2] === "number")).toEqual([]);
    expect(state.shared["threads.pinWidth"]?.px).toBe(undefined);
    settle("p3", first);
    both(100);
    expect(sent().filter((x) => x[1] === "p3" && typeof x[2] === "number")).toEqual([["resize", "p3", 440]]);
    expect(state.shared["threads.pinWidth"]?.px).toBe(undefined);
    measured("p2", 1057);
    measured("p3", 438);
    both(100);
    expect(sent().filter((x) => x[1] === "p3" && typeof x[2] === "number").map((x) => x[2])).toEqual([440, 480, 520]);
    expect(state.shared["threads.pinWidth"].px).toBe(520);
  }
});

test("= still widens a column that has stood at no width for long", async () => {
  const { v, cx, runs } = await column(0);
  measured("p2", 1057);
  runs(2000);
  measured("p3", 0);
  H.log = [];
  v.resizeColumn(40, cx);
  expect(sent().filter((x) => x[1] === "p3").length).toBe(1);
});

test("in such a row w kept with y waits until the Inspector has its width", async () => {
  const { v, cx, come, settle, runs } = await waiting();
  v.openTraj(cx);
  v.fitToReading(cx);
  settle("p3", 0);
  measured("p2", 1057);
  measured("p3", 438);
  H.log = [];
  runs(150);
  expect(sent()[0]).toEqual(["split", "p2"]);
  come("p4");
  v.settleSplit(cx);
  runs(150);
  expect(v.splitAsk?.made).toBe("p4");
  expect(sent().filter((x) => x[1] === "p2" && x[2] === v.readingPx())).toEqual([]);
  const at = v.fitToReading;
  let done = 0;
  v.fitToReading = (c) => { done++; return at.call(v, c); };
  settle("p4", 0);
  runs(200);
  expect(done).toBe(0);
  measured("p2", 500);
  measured("p4", sent().filter((x) => x[1] === "p4").at(-1)[2] - 2);
  runs(150);
  expect(done).toBe(1);
});

test("= in a column whose sent width never comes is done after a second, and at once in one long open", async () => {
  const { v, cx, runs } = await column(268);
  measured("p2", 1057);
  H.log = [];
  v.resizeColumn(40, cx);
  runs(500);
  expect(sent().filter((x) => x[1] === "p3")).toEqual([]);
  runs(700);
  expect(sent().filter((x) => x[1] === "p3").length).toBe(1);
  H.log = [];
  v.resizeColumn(40, cx);
  expect(sent().filter((x) => x[1] === "p3").length).toBe(1);
});

test("= while the Inspector is measured waits for its width, in the Chat and in the Inspector", async () => {
  const { v, cx, come, settle, runs } = await chat();
  v.openTraj(cx);
  come("p3");
  measured("p2", 1498);
  measured("p3", 0);
  v.settleSplit(cx);
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p3" } };
  const steps = () => sent().filter((x) => x[1] === "p3" && typeof x[2] === "number").map((x) => x[2]);
  v.resizeColumn(40, cx);
  // A pane of its own, with a clock of its own: its timers run on that one (ownCx).
  const its = makeCx();
  const own = Object.assign(Object.create(v), { trajPane: true, splitAsk: null, sized: null, firstSizeAt: Date.now(), ownCx: its, me: () => state.panes.find((p) => p.pane === "p3"), mainPane: () => state.panes.find((p) => p.pane === "p2") });
  own.resizeColumn(40, its);
  runs(50);
  its.flush(50, 1);
  expect(steps()).toEqual([]);
  settle("p3", 0);
  measured("p2", 937);
  measured("p3", 558);
  runs(100);
  expect(steps()).toEqual([560, 600]);
  its.flush(50, 1);
  expect(steps()).toEqual([560, 600, 640]);
});
