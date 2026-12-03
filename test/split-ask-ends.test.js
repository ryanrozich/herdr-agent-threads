// bun test: a split asked for by y (the Trajectory) or v (the Pinned column) always ends. The
// poll ends it (settleSplit), and so does the next press, so a split that failed or was
// dropped never leaves the key dead when no poll ran after the ask's time passed.
import { test, expect } from "bun:test";
import { fixture, H, keyEv, log, pane, pinPane, setup, state } from "./render-harness.js";

setup();

const splits = () => log.filter(([, n]) => n === "pane.split").map((x) => x[2]);

// A Chat 700 px wide that knows its own pane, on a terminal here or on another machine.
async function chat(terminal = "t4") {
  const { v, cx } = await pane(fixture("--extra", "2"));
  if (terminal !== "t4") {
    state.terminals[0].address = terminal;
    state.panes[0].terminal = terminal;
    state.props = { ...state.props, terminal };
    v.terminal = terminal;
  }
  state.shared["threads.byTerminal"] = { [terminal]: { pane: "p2" } };
  v.width = 700;
  v.paneW = 700;
  // The fixture's pins would open the Pinned column by themselves.
  v.pinAutoDone = true;
  H.log = [];
  return { v, cx };
}
// The clock moved on by ms for fn, with no poll and no timer run in between.
function later(ms, fn) {
  const real = Date.now;
  const at = real() + ms;
  Date.now = () => at;
  try { return fn(); } finally { Date.now = real; }
}

for (const terminal of ["t4", "m1/t4"]) {
  test(`y asks again once a split that never came is past its time, with no poll in between (${terminal})`, async () => {
    const { v, cx } = await chat(terminal);
    v.key(keyEv("y"), cx);
    expect(splits().length).toBe(1);
    expect(v.splitAsk).not.toBe(null);
    // Pressed again at once: the ask is under way, so no second split.
    v.key(keyEv("y"), cx);
    expect(splits().length).toBe(1);
    // The split never made a pane, and nothing polled. Past its 4 s, y asks again.
    later(4100, () => v.key(keyEv("y"), cx));
    expect(splits().length).toBe(2);
    expect(splits()[1]).toMatchObject({ pane: "p2", direction: "right", props: { terminal, view: "trajectory" } });
    // And again after that one's time: no press is ever the last.
    later(8300, () => v.key(keyEv("y"), cx));
    expect(splits().length).toBe(3);
  });
}

test("y goes to a Trajectory pane that came with no poll since, and does not split a second one", async () => {
  const { v, cx } = await chat();
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  H.log = [];
  v.key(keyEv("y"), cx);
  expect(splits()).toEqual([]);
  expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p3" } });
  expect(log.filter(([, n]) => n === "pane.focus").map((x) => x[2])).toEqual([{ pane: "p3" }]);
  // Its room probe ends by its own time as well, so nothing holds the next ask.
  later(5000, () => v.settleSplit(cx));
  expect(v.splitAsk).toBe(null);
});

test("v asks again once the Pinned column's split that never came is past its time, with no poll in between", async () => {
  const { v, cx } = await pinPane("--extra", "2");
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.width = 900;
  v.paneW = 900;
  v.pinAutoDone = true;
  v.splitAsk = null;
  H.log = [];
  v.key(keyEv("v"), cx);
  expect(splits().length).toBe(1);
  v.key(keyEv("v"), cx);
  expect(splits().length).toBe(1);
  later(4100, () => v.key(keyEv("v"), cx));
  expect(splits().length).toBe(2);
  expect(splits()[1]).toMatchObject({ pane: "p2", props: { view: "pinned" } });
});

test("a split whose time has passed does not hold y for the Trajectory when v asked for it", async () => {
  const { v, cx } = await chat();
  v.splitAsk = { before: state.panes.map((p) => p.pane), px: 380, back: null, until: Date.now() - 1, row: null, stack: false };
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  expect(v.splitAsk.map).toBe("threads.trajByTerminal");
});
