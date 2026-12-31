// bun test: the Inspector detail's Timing tab in the pane, on the render harness
// (test/render-harness.js): where it shows, what it draws for a turn and for a call, the press
// that goes from a turn's longest call to its row, and what a session with no call times says.
// Made-up sessions only.
import { test, expect } from "bun:test";
import { frame, scripted, setup, theme } from "./render-harness.js";
import { callView } from "../mods/agent-threads/detail.js";

setup();

const T0 = Date.UTC(2026, 10, 1, 14, 2);
const at = (s) => new Date(T0 + s * 1000).toISOString();
const clock = (s) => {
  const d = new Date(T0 + s * 1000);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom", 1213, true, "bottom"]];
// One turn of 6m 12s: a text, two calls that overlap (the second failed), one of 48s, a reply.
const TIMED = [
  { k: "p", o: "human", t: "Go", ts: at(0) }, { k: "t", t: "Looking.", ts: at(5), id: "m1" },
  { k: "u", n: "Bash", id: "a", in: "bun test", ts: at(10) }, { k: "u", n: "Read", id: "b", in: "src/cart.ts", ts: at(20) },
  { k: "x", id: "a", ts: at(70), f: false }, { k: "x", id: "b", ts: at(100), f: true },
  { k: "u", n: "Bash", id: "c", in: "bun lint", ts: at(200) }, { k: "x", id: "c", ts: at(248), f: false },
  { k: "t", t: "Done.", ts: at(370), a: 1, id: "m2" }, { k: "s", ts: at(372) }, { k: "d", ms: 372000, ts: at(372) },
];
// The same turn as an agent writes it whose calls have no time of their own.
const UNTIMED = [{ k: "p", o: "human", t: "Go" }, { k: "u", n: "bash", id: "c1", in: "ls" }, { k: "x", id: "c1", f: false }, { k: "t", t: "Done.", id: "e1" }, { k: "d", ms: 0 }];
async function pane([, w, trajPane, dock] = PLACES[1], events = TIMED) {
  const { v, cx } = await scripted(events);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = trajPane;
  v.trajDock = dock;
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  // The first draw of an Inspector pane picks its own row: have it done before a test picks one.
  frame(v, cx);
  const rows = () => v.ledgerRows();
  const sel = (r) => { v.tsel = r.key; return frame(v, cx); };
  const head = () => rows().find((x) => x.kind === "trh");
  const calls = () => rows().filter((x) => x.kind === "tr" && x.tool);
  // A call's detail as read, so that its tabs draw.
  const read = (r) => {
    sel(r);
    const e = { st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: "ok", lines: 1, err: false, good: true };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    return frame(v, cx);
  };
  return { v, cx, rows, sel, head, calls, read };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));
const tabs = (c) => (has(c, "th-traj-tabs") ? words(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))) : null);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
const TURN = [
  "This turn", "Started", clock(0), "Ended", clock(372), "Took", "6m 12s", "In tools", "2m 18s", "In the model", "3m 54s",
  "In tools is the time some call was running, a stretch two calls share counted once. In the model is the rest of the turn.",
  "Longest calls", "Read", "1m 20s · at 0:20 · failed", "Bash", "1m 00s · at 0:10", "Bash", "48s · at 3:20",
  "Calls by tool", "3 calls", "Bash 2, Read 1",
];

test("a turn's heading has a Timing tab in every place its detail is drawn, with where the turn's time went", async () => {
  for (const p of PLACES) {
    const { v, cx, sel, head } = await pane(p);
    let c = sel(head());
    expect([p[0], tabs(c)]).toEqual([p[0], ["Turn", "Timing"]]);
    press(c, "th-traj-tab-timing", cx);
    c = frame(v, cx);
    expect([p[0], body(c).slice(0, TURN.length)]).toEqual([p[0], TURN]);
    expect(v.trajReport().tabs).toMatchObject({ kind: "turn", list: ["turn", "timing"], tab: "timing", sheet: { none: null } });
    // [ goes back to the turn's fields.
    expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
    expect(v.trajReport().tabs.tab).toBe("turn");
  }
});

test("a press on one of a turn's longest calls selects that call's row, and its detail shows", async () => {
  const { v, cx, sel, head, calls } = await pane();
  v.dtabs = { turn: "timing" };
  const c = sel(head());
  const [bash, read] = calls();
  // The first of the three is the failed Read of 1m 20s.
  const line = c.slice(idx(c, "th-traj-sheet-row-1-0"));
  expect(line.find((e) => e[0] === "tooltip")[1]).toBe("Go to this call");
  press(c, "th-traj-sheet-row-1-0", cx);
  expect([v.tsel, v.tscrollTo]).toEqual([read.key, read.key]);
  press(c, "th-traj-sheet-row-1-1", cx);
  expect(v.tsel).toBe(bash.key);
  // The rows above them (the turn's own figures) are not pressed.
  expect(c.slice(idx(c, "th-traj-sheet-row-0-0"), idx(c, "th-traj-sheet-row-0-1")).some((e) => e[0] === "on_click")).toBe(false);
});

test("a press on a longest call that a filter leaves out of the list says so and moves nothing", async () => {
  const { v, cx, sel, head } = await pane();
  v.dtabs = { turn: "timing" };
  sel(head());
  v.ledgerFilter("tools");
  const c = frame(v, cx);
  const was = v.tsel;
  press(c, "th-traj-sheet-row-1-0", cx);
  expect([v.tsel, v.toast?.text]).toEqual([was, "That row is not in the list: a filter leaves it out"]);
});

test("a call has a Timing tab with its turn, start, end, time, wait and result, and Input has the input alone", async () => {
  for (const p of PLACES) {
    const { v, cx, calls, read } = await pane(p);
    let c = read(calls()[0]);
    expect([p[0], tabs(c).slice(0, 1), tabs(c).includes("Timing")]).toEqual([p[0], ["Summary"], true]);
    press(c, "th-traj-tab-timing", cx);
    c = frame(v, cx);
    const want = [
      "This call", "Turn", "1", "Started", `${clock(10)}, 0:10 into the turn`, "Ended", clock(70), "Took", "1m 00s", "Waited", "5.0s", "Result", "ok",
      "The times are the session's own time stamps: when the call's line and its result's line were written.",
    ];
    expect([p[0], body(c).slice(0, want.length)]).toEqual([p[0], want]);
    expect(v.trajReport().tabs).toMatchObject({ kind: "call", tab: "timing", sheet: { none: null } });
    // The pick stays for the next call, which failed: its result is in the failed colour.
    c = read(calls()[1]);
    const b = body(c);
    expect([p[0], b[b.indexOf("Result") + 1], b[b.indexOf("Waited") + 1]]).toEqual([p[0], "failed", "none: it started while another call was running"]);
    v.dtab = "input";
    c = frame(v, cx);
    expect([p[0], body(c)[0], body(c).includes("Started")]).toEqual([p[0], "bun test", false]);
  }
});

test("a session with no time for its calls says so on the turn's Timing tab and on the call's, and shows no time", async () => {
  const { v, cx, sel, head, calls, read } = await pane(PLACES[1], UNTIMED);
  v.dtabs = { turn: "timing" };
  let c = sel(head());
  expect(body(c).slice(0, 6)).toEqual(["This turn", "Started", "not recorded", "The list has no times for this agent's calls", "Calls by tool", "1 call"]);
  v.dtab = "timing";
  c = read(calls()[0]);
  // No Started, Ended, Took or Waited: only the turn, what the read says came of the call, and the line.
  expect(body(c).slice(0, 6)).toEqual(["This call", "Turn", "1", "Result", "ok", "The list has no times for this agent's calls"]);
  expect(frame(v, cx).some((e) => e[0] === "id" && e[1] === "th-traj-sheet-none")).toBe(false);
});

test("the timeline of a session with no time for its calls says so in its empty lanes, in one dim line; one with times has its bars and no line", async () => {
  const strip = async (events) => {
    const { v, cx } = await pane(PLACES[1], events);
    v.tlHidden = false;
    let c = frame(v, cx);
    for (let k = 0; k < 50 && !c.some((e) => e[0] === "id" && e[1] === "th-tl-lanes"); k++) c = frame(v, cx);
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-tl-none");
    // The line's own calls: up to its text.
    const line = at < 0 ? null : c.slice(at, c.findIndex((e, i) => i > at && e[0] === "child" && typeof e[1] === "string") + 1);
    return { lanes: c.some((e) => e[0] === "id" && e[1] === "th-tl-lanes"), bars: v.tlModel.L.spans.size, line };
  };
  const none = await strip(UNTIMED);
  expect([none.lanes, none.bars, none.line?.at(-1)]).toEqual([true, 0, ["child", "The list has no times for this agent's calls"]]);
  expect(none.line).toContainEqual(["text_color", theme.dim]);
  const timed = await strip(TIMED);
  expect([timed.lanes, timed.bars > 0, timed.line]).toEqual([true, true, null]);
  // Only a prompt so far, running or stopped: no bar either, and no call the line could speak of.
  for (const events of [TIMED.slice(0, 1), [TIMED[0], { k: "i" }]]) {
    const first = await strip(events);
    expect([first.lanes, first.bars, first.line]).toEqual([true, 0, null]);
  }
});

test("the Timing tab's sheet is made once for a row and again when the session has read on", async () => {
  const { v, cx, sel, head } = await pane();
  v.dtabs = { turn: "timing" };
  sel(head());
  const one = v.dsheet.sheet;
  frame(v, cx);
  expect(v.dsheet.sheet).toBe(one);
  // The session read on: the sheet is made again.
  v.sessions[0].version = (v.sessions[0].version ?? 0) + 1;
  frame(v, cx);
  expect(v.dsheet.sheet).not.toBe(one);
});
