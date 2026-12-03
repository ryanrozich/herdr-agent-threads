// bun test: a split asked for by y (the Trajectory) or v (the Pinned column) always ends. The
// poll ends it (settleSplit), and so does the next press, so a split that failed or was
// dropped never leaves the key dead when no poll ran after the ask's time passed.
import { test, expect } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeMachine, fixture, H, keyEv, log, makeCx, pane, pinPane, setup, state, Threads, unsliced } from "./render-harness.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const splits = () => log.filter(([, n]) => n === "pane.split").map((x) => x[2]);

// A Chat 700 px wide that knows its own pane, on a terminal here.
async function chat() {
  const { v, cx } = await pane(fixture("--extra", "2"));
  return ready(v, cx, "t4", "p2");
}
function ready(v, cx, terminal, id) {
  state.shared["threads.byTerminal"] = { [terminal]: { pane: id } };
  v.width = 700;
  v.paneW = 700;
  // The fixture's pins would open the Pinned column by themselves.
  v.pinAutoDone = true;
  H.log = [];
  return { v, cx };
}
// The same Chat on a session on machine m1: found there, read there, and past its opening.
const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
async function chatOn(address) {
  const m = fakeMachine(address.split("/")[0]);
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--extra", "2"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  for (let i = 0; i < 1200 && !(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving); i++) await new Promise((r) => setTimeout(r, 25));
  return ready(v, cx, address, "p0");
}
// The clock moved on by ms for fn, with no poll and no timer run in between.
function later(ms, fn) {
  const real = Date.now;
  const at = real() + ms;
  Date.now = () => at;
  try { return fn(); } finally { Date.now = real; }
}

test("y asks again once a split that never came is past its time, with no poll in between", async () => {
  const { v, cx } = await chat();
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  expect(v.splitAsk).not.toBe(null);
  // Pressed again at once: the ask is under way, so no second split.
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  // The split never made a pane, and nothing polled. Past its 4 s, y asks again.
  later(4100, () => v.key(keyEv("y"), cx));
  expect(splits().length).toBe(2);
  expect(splits()[1]).toMatchObject({ pane: "p2", direction: "right", props: { terminal: "t4", view: "trajectory" } });
  // And again after that one's time: no press is ever the last.
  later(8300, () => v.key(keyEv("y"), cx));
  expect(splits().length).toBe(3);
});

test("on a session read on another machine, y splits, and asks again once that split is past its time", async () => {
  const { v, cx } = await chatOn("m1/t4");
  // The session is the one on m1, read there, and the opening's loading state is over.
  expect(v.res).toMatchObject({ kind: "found", on: "m1" });
  expect(v.current()?.on).toBe("m1");
  expect(v.current()?.loaded).toBe(true);
  expect(v.openActive()).toBe(false);
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  expect(splits()[0]).toMatchObject({ pane: "p0", direction: "right", props: { terminal: "m1/t4", view: "trajectory" } });
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  later(4100, () => v.key(keyEv("y"), cx));
  expect(splits().length).toBe(2);
}, 60000);

test("an ask ended by a press that cannot split again leaves the Chat on a weight, as the poll's ending does", async () => {
  const { v, cx } = await chat();
  v.key(keyEv("y"), cx);
  expect(splits().length).toBe(1);
  // The ask put the Chat at a px width.
  expect(log.filter(([, n, a]) => n === "layout.resize" && a.id === "p2" && a.px != null).length).toBe(1);
  // The pane is narrow by the next press: the Trajectory shows in the Chat's pane, no split.
  v.width = 400;
  v.paneW = 400;
  H.log = [];
  later(4100, () => {
    v.key(keyEv("y"), cx);
    expect(v.splitAsk).toBe(null);
    expect(v.traj).toBe(true);
    expect(splits()).toEqual([]);
    v.poll(cx);
  });
  const sent = log.filter(([, n, a]) => n === "layout.resize" && a.id === "p2");
  expect(sent.length).toBe(1);
  expect(sent[0][2].weight).toBeGreaterThan(0);
});

test("an ask ended by a press that splits again keeps the Chat at its px width", async () => {
  const { v, cx } = await chat();
  v.key(keyEv("y"), cx);
  H.log = [];
  later(4100, () => { v.key(keyEv("y"), cx); v.poll(cx); });
  expect(splits().length).toBe(1);
  expect(log.filter(([, n, a]) => n === "layout.resize" && a.id === "p2" && a.weight != null)).toEqual([]);
});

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

test("y whose press ends the room probe with no room leaves the keyboard in the Chat, on the Trajectory there", async () => {
  const { v, cx } = await chat();
  v.key(keyEv("y"), cx);
  // The pane came and measures a room of 20 px: too little for a Trajectory beside the Chat
  // and the tab's two terminals.
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" }, { pane: "a9", tab: "A", terminal: "t9" });
  state.shared["threads.width"] = { p3: 20 };
  v.key(keyEv("y"), cx);
  expect(v.splitAsk?.made).toBe("p3");
  H.log = [];
  // No poll since. The next press ends the probe: the pane closes and the Trajectory shows here.
  later(2000, () => v.key(keyEv("y"), cx));
  expect(v.splitAsk).toBe(null);
  expect(v.traj).toBe(true);
  expect(log.filter(([, n]) => n === "pane.close").map((x) => x[2])).toEqual([{ pane: "p3" }]);
  // The closing pane is still listed and in the map: it gets no focus, and no second split.
  expect(log.filter(([, n]) => n === "pane.focus").map((x) => x[2])).toEqual([{ pane: "p2" }]);
  expect(splits()).toEqual([]);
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
