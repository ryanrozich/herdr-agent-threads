// bun test: the Inspector detail's width (issue 398). A reader drags the detail's inner edge to
// make it wider or narrower, the width is kept for the pane's dock in settings.json, a double
// press puts the dock's own width back, and the list beside it keeps a width it can be read at.
// Also the second tab's name, Output. The layout and the settings as data first, then the pane
// on the render harness (test/render-harness.js). Made-up calls only.
import { test, expect } from "bun:test";
import { frame, H, handlerAfterId, lacking, scripted, settingsWrites, setup } from "./render-harness.js";
import { callView, tabLabels } from "../mods/agent-threads/detail.js";
import { trajLayout, detailFit, ledgerCols, DETAIL_W, DETAIL_MIN, LIST_MIN, DOCK_SIDE_MIN, DOCK_DETAIL_MIN } from "../mods/agent-threads/ledger.js";

setup();

const { parseExtras, parseDetailWidth, parseTrajectory, detailWidthPatch, settingsText, parseSettings } = await import("../mods/agent-threads/settings.js");
const { EDGE_W, EDGE_TIP } = await import("../mods/agent-threads/detail-edge.js");
const { keySheet } = await import("../mods/agent-threads/ui.js");

// ---- the layout, as data (ledger.js) ----

const shape = (w, dock, open, kept) => { const L = trajLayout(w, dock, open, kept); return [L.side, L.detailW, L.listW]; };

test("detailFit: a sized detail is whole px, never under 240 px, and never leaves the list under 340 px", () => {
  expect([DETAIL_MIN, LIST_MIN, DETAIL_W]).toEqual([240, 340, 300]);
  // The list's least is the narrowest list the bottom dock already has beside its detail.
  expect(LIST_MIN).toBe(DOCK_SIDE_MIN - DOCK_DETAIL_MIN);
  expect([detailFit(1200, 500), detailFit(1200, 420.4), detailFit(1200, 419.5)]).toEqual([500, 420, 420]);
  // One px each side of both ends.
  expect([detailFit(1200, 241), detailFit(1200, 240), detailFit(1200, 239), detailFit(1200, -50)]).toEqual([241, 240, 240, 240]);
  expect([detailFit(1200, 859), detailFit(1200, 860), detailFit(1200, 861), detailFit(1200, 5000)]).toEqual([859, 860, 860, 860]);
  expect(detailFit(900, 5000)).toBe(560);
});

test("trajLayout: a detail the reader sized has that width beside the list in both docks, and the list has the rest", () => {
  for (const dock of ["right", "bottom"]) {
    expect([dock, ...shape(1200, dock, true, 500)]).toEqual([dock, "right", 500, 700]);
    // As far as it goes each way: the list keeps 340 px, the detail 240.
    expect([dock, ...shape(1200, dock, true, 5000)]).toEqual([dock, "right", 860, 340]);
    expect([dock, ...shape(1200, dock, true, 10)]).toEqual([dock, "right", 240, 960]);
    // Closed, the list has the pane, and the width waits for the detail.
    expect([dock, ...shape(1200, dock, false, 500)]).toEqual([dock, "right", 500, 1200]);
  }
  // Wider than the bottom dock's own most (640 px): the reader's width stands.
  expect(shape(1700, "bottom", true, 800)).toEqual(["right", 800, 900]);
  // At the bottom dock's narrowest with a side detail there is room for its own 360 px, and for less.
  expect(shape(700, "bottom", true, 500)).toEqual(["right", 360, 340]);
  expect(shape(700, "bottom", true, 280)).toEqual(["right", 280, 420]);
});

test("trajLayout: with no width of the reader's, and where the detail is not beside the list, the layout is the dock's own", () => {
  for (const kept of [null, undefined, Number.NaN, Infinity, "500"]) {
    expect([String(kept), ...shape(1200, "right", true, kept)]).toEqual([String(kept), "right", 300, 900]);
    expect([String(kept), ...shape(1700, "bottom", true, kept)]).toEqual([String(kept), "right", 600, 1100]);
  }
  // Under the list (the right dock under 900 px) and with no detail (the bottom dock under 700): no width to keep.
  expect(shape(899, "right", true, 500)).toEqual(["under", null, 899]);
  expect(shape(900, "right", true, 500)).toEqual(["right", 500, 400]);
  expect(shape(699, "bottom", true, 500)).toEqual(["none", null, 699]);
  // A width the pane has no room for is held to it, and comes back in a wider pane.
  expect([shape(900, "right", true, 700), shape(1400, "right", true, 700)]).toEqual([["right", 560, 340], ["right", 700, 700]]);
});

test("trajLayout: beside a sized detail the list's start and bar columns go by the list's width, on the right as along the bottom", () => {
  const cols = (w, dock, kept) => { const L = trajLayout(w, dock, true, kept); return [L.listW, L.cols.start, L.cols.bar, L.cols.filters, L.cols.detailRight]; };
  for (const dock of ["right", "bottom"]) {
    // The start column from 420 px of list and the bar from 500, 1 px each side; the filter bar by the pane.
    expect([dock, ...cols(1000, dock, 581)]).toEqual([dock, 419, false, false, true, true]);
    expect([dock, ...cols(1000, dock, 580)]).toEqual([dock, 420, true, false, true, true]);
    expect([dock, ...cols(1000, dock, 501)]).toEqual([dock, 499, true, false, true, true]);
    expect([dock, ...cols(1000, dock, 500)]).toEqual([dock, 500, true, true, true, true]);
  }
  // The right dock's own width leaves the list 600 px or more: its columns are the pane's, as before.
  for (const w of [900, 960, 1400]) expect(trajLayout(w, "right").cols).toEqual(ledgerCols(w));
});

// ---- the kept widths in settings.json (settings.js) ----

test("parseDetailWidth: a px width for each dock, rounded; anything else is none, with a note when it is there and not used", () => {
  const none = { right: null, bottom: null };
  for (const t of [null, undefined, {}, { dock: "bottom" }, { detailWidth: null }, { detailWidth: {} }, { detailWidth: { right: null } }]) expect(parseDetailWidth(t)).toEqual({ widths: none, notes: [] });
  expect(parseDetailWidth({ detailWidth: { right: 420.4, bottom: 560 } })).toEqual({ widths: { right: 420, bottom: 560 }, notes: [] });
  expect(parseDetailWidth({ detailWidth: { bottom: 560 } })).toEqual({ widths: { right: null, bottom: 560 }, notes: [] });
  // A dock the mod does not have is passed over; a value that is no width is said.
  expect(parseDetailWidth({ detailWidth: { right: "wide", bottom: -4, top: 9 } })).toEqual({
    widths: none,
    notes: ['trajectory.detailWidth.right "wide" is not a px width; using the default', "trajectory.detailWidth.bottom -4 is not a px width; using the default"],
  });
  expect(parseDetailWidth({ detailWidth: { right: 0 } }).notes).toEqual(["trajectory.detailWidth.right 0 is not a px width; using the default"]);
  for (const d of [[420], "420", 420]) expect(parseDetailWidth({ detailWidth: d })).toEqual({ widths: none, notes: ["trajectory.detailWidth is not an object; using the default widths"] });
  // A trajectory that is no object has parseTrajectory's note alone.
  expect(parseDetailWidth("bottom")).toEqual({ widths: none, notes: [] });
});

test("parseExtras: the kept widths come beside the Trajectory's object, which stays as it was, and their notes are with its notes", () => {
  for (const text of [null, "", "{}", '{"trajectory": {"dock": "bottom"}}']) expect(parseExtras(text).detailWidth).toEqual({ right: null, bottom: null });
  const x = parseExtras('{"trajectory": {"dock": "bottom", "height": 412, "detailWidth": {"right": 420}}}');
  expect([x.trajectory, x.detailWidth, x.trajNotes]).toEqual([{ dock: "bottom", height: 412 }, { right: 420, bottom: null }, []]);
  // parseTrajectory's own answer has no new key.
  expect(parseTrajectory({ dock: "bottom", height: 412, detailWidth: { right: 420 } })).toEqual({ dock: "bottom", height: 412, notes: [] });
  const bad = parseExtras('{"trajectory": {"height": 120, "detailWidth": {"right": "wide"}}}');
  const notes = ["trajectory.height 120 is under 270 px; using 270", 'trajectory.detailWidth.right "wide" is not a px width; using the default'];
  expect([bad.detailWidth, bad.trajNotes, bad.notes.slice(-2)]).toEqual([{ right: null, bottom: null }, notes, notes]);
});

test("detailWidthPatch: sets or takes away one dock's width and keeps everything else the file's trajectory object holds", () => {
  const file = { textSize: 15, trajectory: { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 500 } } };
  const was = JSON.stringify(file);
  expect(detailWidthPatch("right", 420)(file)).toEqual({ trajectory: { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 500, right: 420 } } });
  expect(detailWidthPatch("bottom", 640)(file)).toEqual({ trajectory: { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 640 } } });
  // Taken away: the dock's key goes, and with no width left the detailWidth key goes too.
  expect(detailWidthPatch("right", null)({ trajectory: { detailWidth: { bottom: 500, right: 420 } } })).toEqual({ trajectory: { detailWidth: { bottom: 500 } } });
  expect(detailWidthPatch("bottom", null)(file)).toEqual({ trajectory: { dock: "bottom", height: 412, later: 1 } });
  expect(detailWidthPatch("right", null)(file)).toEqual({ trajectory: { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 500 } } });
  // The file as given is not changed.
  expect(JSON.stringify(file)).toBe(was);
  // No trajectory object yet, or one that is no object, or widths that are none: a new one.
  for (const f of [{}, { trajectory: null }, { trajectory: "bottom" }, { trajectory: ["bottom"] }]) expect(detailWidthPatch("right", 420)(f)).toEqual({ trajectory: { detailWidth: { right: 420 } } });
  expect(detailWidthPatch("right", 420)({ trajectory: { dock: "right", detailWidth: [500] } })).toEqual({ trajectory: { dock: "right", detailWidth: { right: 420 } } });
});

test("settingsText: an extra that is a function is given the file being written over, so a width goes in beside the file's other keys", () => {
  const kept = JSON.stringify({ textSize: 15, someday: true, trajectory: { dock: "bottom", height: 412, later: 1 } });
  const out = JSON.parse(settingsText(parseSettings(kept).values, kept, detailWidthPatch("right", 420)));
  expect([out.textSize, out.someday, out.trajectory]).toEqual([15, true, { dock: "bottom", height: 412, later: 1, detailWidth: { right: 420 } }]);
  // Read back, it is the width, and the Trajectory's other values are as they were.
  const x = parseExtras(JSON.stringify(out));
  expect([x.trajectory, x.detailWidth, x.notes]).toEqual([{ dock: "bottom", height: 412 }, { right: 420, bottom: null }, []]);
  // An extra that is an object is written as it is, as before.
  expect(JSON.parse(settingsText(parseSettings(kept).values, kept, { quoteKey: "y" })).quoteKey).toBe("y");
  // A fresh install's first write has the width and the rule a fresh install ships.
  const first = JSON.parse(settingsText(parseSettings(null).values, null, detailWidthPatch("bottom", 560)));
  expect([first.trajectory, Array.isArray(first.links) && first.links.length > 0]).toEqual([{ detailWidth: { bottom: 560 } }, true]);
});

// ---- the second tab's name ----

test("the detail's second tab is named Output: its label with the line count, and its lines on the key sheet", () => {
  expect(tabLabels(callView({ st: "ok", input: "ls", out: "a\nb", lines: 36 }))).toEqual({ input: "Input", result: "Output 36" });
  expect(tabLabels(null)).toEqual({ input: "Input", result: "Output" });
  const rows = keySheet("q", { ledger: true, call: "tabs" }).flatMap(([, list]) => list).map(([, what]) => what);
  expect(rows).toContain("The detail's previous or next tab");
  expect(rows).toContain("Open the call's output in the viewer");
  expect(rows.filter((x) => /\bResult\b|call's result/.test(x))).toEqual([]);
});

// ---- the pane ----

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const out = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const entry = (n) => ({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: out(n), lines: n, err: false });
// The places a detail is beside the list in: [name, width, in an Inspector pane, its dock, the
// dock its width is kept for, the dock's own detail width there].
const CHAT = ["in the Chat's own pane", 960, false, "right", "right", 300];
const RIGHT = ["a pane on the right", 1094, true, "right", "right", 300];
const BY_HAND = ["a pane moved to the bottom by hand", 1213, true, "right", "right", 300];
const BOTTOM = ["a pane along the bottom", 1213, true, "bottom", "bottom", 360];
const BESIDE = [CHAT, RIGHT, BY_HAND, BOTTOM];
const UNDER = ["under the list", 600, false, "right", "right", null];
// An Inspector there, the detail open on the first of three calls, each read and 120 lines long.
async function detailPane([, w, trajPane, dock]) {
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }];
  for (let i = 0; i < 3; i++) ev.push({ k: "u", n: "Bash", id: `toolu_${i}`, in: "bun test", ts: at(i + 1) }, { k: "x", id: `toolu_${i}`, ts: at(i + 1.5), f: false });
  ev.push({ k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) });
  const { v, cx } = await scripted(ev);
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
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  const rows = () => v.ledgerRows().filter((r) => r.tool);
  for (const r of [rows()[2], rows()[1], rows()[0]]) {
    v.tsel = r.key;
    frame(v, cx);
    v.calls.set(v.dwant.key, { ...entry(120), view: callView(entry(120), true) });
  }
  // The folder watch and the command loop never end: what a test waits for is what follows.
  cx.pending = [];
  return { v, cx, rows };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const layout = (v) => v.trajReport().layout;
// The pointer, as Herdr sends it: a press on the edge, moves and the release anywhere in the
// window (the pane's root has those two only while the edge is held). x is in window px.
const edge = (v, cx) => ({
  press: (x, count = 1) => handlerAfterId(frame(v, cx), "th-traj-detail-edge", "on_mouse_down")({ button: "left", click_count: count, position: { x, y: 300 } }, cx),
  move: (x, held = "left") => frame(v, cx).find((e) => e[0] === "on_window_mouse_move")[1]({ position: { x, y: 310 }, ...(held ? { pressed_button: held } : {}) }, cx),
  up: () => frame(v, cx).find((e) => e[0] === "on_window_mouse_up")[2]({ button: "left", click_count: 1, position: { x: 0, y: 0 } }, cx),
});
const watching = (c) => [c.some((e) => e[0] === "on_window_mouse_move"), c.some((e) => e[0] === "on_window_mouse_up")];
// Every save the pane has started, and the read that follows the last.
const settled = async (cx) => { for (let i = 0; i < 4; i++) { const p = cx.pending; cx.pending = []; await Promise.all(p); } };
const written = () => settingsWrites.map((x) => JSON.parse(x).trajectory);
// A drag from x 1000 by dx px with its release, saved and read back.
async function dragBy(v, cx, dx) {
  const e = edge(v, cx);
  e.press(1000);
  e.move(1000 + dx);
  e.up();
  await settled(cx);
}

// The detail reads the output to its end, so there is no cut line and no second Open in viewer:
// the one way into the viewer is the button under the text.
test("on the Output tab the way into the viewer and Copy say output in their tooltips, and the cut line's button is gone", async () => {
  for (const p of [...BESIDE, UNDER]) {
    const { v, cx } = await detailPane(p);
    const c = frame(v, cx);
    const tipOf = (id) => {
      const i = idx(c, id);
      let end = c.findIndex((e, j) => j > i && e[0] === "id");
      if (end < 0) end = c.length;
      return i < 0 ? null : c.slice(i, end).find((e) => e[0] === "tooltip")?.[1] ?? null;
    };
    expect([p[0], v.trajReport().call.tab, v.trajReport().call.labels.result]).toEqual([p[0], "result", "Output 120"]);
    expect([p[0], tipOf("th-traj-out-more"), tipOf("th-traj-detail-view"), tipOf("th-traj-detail-copy")]).toEqual([p[0], null, "Open the output in the viewer (o)", "Copy the output"]);
  }
});

test("beside the list the detail has an edge to drag, a 5 px strip over its left border with a tooltip; under the list it has none", async () => {
  for (const p of BESIDE) {
    const { v, cx } = await detailPane(p);
    const c = frame(v, cx);
    const i = idx(c, "th-traj-detail-edge");
    expect([p[0], i >= 0, layout(v).detailW]).toEqual([p[0], true, p[5]]);
    // The strip's own calls: up to the next element's id.
    let end = c.findIndex((e, j) => j > i && e[0] === "id");
    if (end < 0) end = c.length;
    const own = c.slice(i, end);
    const arg = (name) => own.find((e) => e[0] === name)?.[1];
    expect([p[0], arg("right"), arg("w"), arg("top"), arg("bottom"), arg("tooltip")]).toEqual([p[0], p[5] - EDGE_W, EDGE_W, 0, 0, EDGE_TIP]);
    expect([EDGE_W, EDGE_TIP]).toEqual([5, "Drag to resize the detail · double-click to reset"]);
    expect([p[0], own.some((e) => e[0] === "absolute"), own.some((e) => e[0] === "cursor_col_resize")]).toEqual([p[0], true, true]);
    // The row that holds the list and the detail places it.
    const body = c.slice(idx(c, "th-traj-body"));
    expect([p[0], body.slice(0, 12).some((e) => e[0] === "relative")]).toEqual([p[0], true]);
    // Nothing follows the pointer until the edge is pressed.
    expect([p[0], ...watching(c)]).toEqual([p[0], false, false]);
    // The detail closed: no edge.
    v.tdetail = false;
    expect([p[0], has(frame(v, cx), "th-traj-detail-edge")]).toEqual([p[0], false]);
  }
  const { v, cx } = await detailPane(UNDER);
  expect([layout(v).side, has(frame(v, cx), "th-traj-detail"), has(frame(v, cx), "th-traj-detail-edge")]).toEqual(["under", true, false]);
});

test("issue 398: a drag of the edge 120 px to the left makes the detail 120 px wider and the list 120 px narrower, in every place the detail is beside the list", async () => {
  for (const p of BESIDE) {
    const { v, cx } = await detailPane(p);
    const [, w, , , , own] = p;
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: own, listW: w - own }]);
    const e = edge(v, cx);
    e.press(1000);
    // The press alone moves nothing, and now the pane follows the pointer in the whole window.
    expect([p[0], layout(v), ...watching(frame(v, cx))]).toEqual([p[0], { side: "right", detailW: own, listW: w - own }, true, true]);
    e.move(940);
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: own + 60, listW: w - own - 60 }]);
    e.move(880);
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: own + 120, listW: w - own - 120 }]);
    // The detail and its edge are drawn at that width while the edge is held.
    const c = frame(v, cx);
    const wOf = (id) => c.slice(idx(c, id)).find((x) => x[0] === "w")[1];
    expect([p[0], wOf("th-traj-detail"), c.slice(idx(c, "th-traj-detail-edge")).find((x) => x[0] === "right")[1]]).toEqual([p[0], own + 120, own + 120 - EDGE_W]);
    // To the right it narrows.
    e.move(1030);
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: own - 30, listW: w - own + 30 }]);
  }
});

test("issue 398: the detail keeps the width the reader gave it: for another call, after the release, in the settings file and in a pane opened later", async () => {
  for (const p of BESIDE) {
    H.recordFiles = {};
    settingsWrites.length = 0;
    H.keepSettings = true;
    const { v, cx, rows } = await detailPane(p);
    const [, w, , , dock, own] = p;
    const e = edge(v, cx);
    e.press(1000);
    e.move(880);
    // Nothing is written while the edge is held.
    await settled(cx);
    expect([p[0], settingsWrites.length]).toEqual([p[0], 0]);
    e.up();
    const wide = { side: "right", detailW: own + 120, listW: w - own - 120 };
    // At once, before the save has run.
    expect([p[0], layout(v), v.trajReport().detailKept, ...watching(frame(v, cx))]).toEqual([p[0], wide, own + 120, false, false]);
    await settled(cx);
    // One write, with the width under the pane's dock.
    expect([p[0], written()]).toEqual([p[0], [{ detailWidth: { [dock]: own + 120 } }]]);
    expect([p[0], layout(v), v.prefsError]).toEqual([p[0], wide, null]);
    // Another call selected, and the detail closed and shown again.
    v.tsel = rows()[1].key;
    frame(v, cx);
    expect([p[0], layout(v)]).toEqual([p[0], wide]);
    v.tdetail = false;
    expect([p[0], layout(v)]).toEqual([p[0], { ...wide, listW: w }]);
    v.tdetail = true;
    expect([p[0], layout(v)]).toEqual([p[0], wide]);
    // A pane opened later, as after a restart, reads the file.
    const later = await detailPane(p);
    expect([p[0], layout(later.v), later.v.trajReport().detailKept]).toEqual([p[0], wide, own + 120]);
  }
});

test("issue 398: dragged as far left as it goes the list keeps 340 px, and as far right the detail keeps 240 px; the width kept is the one shown", async () => {
  for (const p of BESIDE) {
    H.recordFiles = {};
    settingsWrites.length = 0;
    H.keepSettings = true;
    const { v, cx } = await detailPane(p);
    const [, w, , , dock] = p;
    const e = edge(v, cx);
    e.press(1000);
    e.move(-4000);
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: w - 340, listW: 340 }]);
    // The list there shows what a 340 px pane shows: no start column, no bar, its rows sized by 340 px.
    const r = v.trajReport();
    expect([p[0], r.cols.start, r.cols.bar, r.cols.detailRight, v.rowW()]).toEqual([p[0], false, false, true, 340]);
    e.move(6000);
    expect([p[0], layout(v)]).toEqual([p[0], { side: "right", detailW: 240, listW: w - 240 }]);
    e.move(-4000);
    e.up();
    await settled(cx);
    expect([p[0], written()]).toEqual([p[0], [{ detailWidth: { [dock]: w - 340 } }]]);
  }
});

test("a double press on the edge puts the dock's own width back and takes the kept width out of the file; with none kept it writes nothing", async () => {
  for (const p of BESIDE) {
    H.recordFiles = {};
    settingsWrites.length = 0;
    H.keepSettings = true;
    const { v, cx } = await detailPane(p);
    const [, w, , , dock, own] = p;
    const e = edge(v, cx);
    // Nothing kept yet: the two presses and their releases change nothing and write nothing.
    e.press(1000);
    e.up();
    e.press(1000, 2);
    await settled(cx);
    expect([p[0], settingsWrites.length, layout(v), ...watching(frame(v, cx))]).toEqual([p[0], 0, { side: "right", detailW: own, listW: w - own }, false, false]);
    await dragBy(v, cx, -200);
    expect([p[0], layout(v).detailW, written().at(-1)]).toEqual([p[0], own + 200, { detailWidth: { [dock]: own + 200 } }]);
    // The double press: its first press starts a drag that never moves, its second resets.
    e.press(700);
    e.up();
    e.press(700, 2);
    expect([p[0], layout(v), v.trajReport().detailKept, ...watching(frame(v, cx))]).toEqual([p[0], { side: "right", detailW: own, listW: w - own }, null, false, false]);
    await settled(cx);
    expect([p[0], written()]).toEqual([p[0], [{ detailWidth: { [dock]: own + 200 } }, {}]]);
    expect([p[0], layout(v).detailW, parseExtras(H.recordFiles[v.prefsPath()]).detailWidth]).toEqual([p[0], own, { right: null, bottom: null }]);
  }
});

test("a press and a release with no move between keeps nothing and writes nothing", async () => {
  H.keepSettings = true;
  const { v, cx } = await detailPane(RIGHT);
  const e = edge(v, cx);
  e.press(1000);
  e.move(1000);
  e.up();
  await settled(cx);
  expect([settingsWrites.length, v.trajReport().detailKept, layout(v).detailW]).toEqual([0, null, 300]);
});

// The pane's width changed, as Herdr reports it.
const resize = (v, cx, w) => handlerAfterId(frame(v, cx), "threads-root", "on_size_change")({ width: w, height: 720 }, cx);
// A pane along the bottom 1,300 px wide: its detail is the dock's own 360 px, and 640 px at 1,800 px.
const BOTTOM_1300 = ["a pane along the bottom", 1300, true, "bottom", "bottom", 360];

test("a click on the edge whose pointer travels 4 px or less is not a drag: nothing moves, nothing is kept and nothing is written, in every place the detail is beside the list", async () => {
  for (const p of BESIDE) {
    H.recordFiles = {};
    settingsWrites.length = 0;
    H.keepSettings = true;
    const { v, cx } = await detailPane(p);
    const [, w, , , , own] = p;
    const still = { side: "right", detailW: own, listW: w - own };
    const e = edge(v, cx);
    // A px of the hand's travel, then the release.
    e.press(1000);
    e.move(1001);
    expect([p[0], layout(v), v.ddrag.w]).toEqual([p[0], still, null]);
    e.up();
    await settled(cx);
    expect([p[0], settingsWrites.length, v.trajReport().detailKept, layout(v)]).toEqual([p[0], 0, null, still]);
    // 4 px each way, and back and forth inside them.
    for (const xs of [[996], [1004], [999, 1003, 997, 1004, 996]]) {
      e.press(1000);
      for (const x of xs) {
        e.move(x);
        expect([p[0], x, layout(v)]).toEqual([p[0], x, still]);
      }
      e.up();
    }
    await settled(cx);
    expect([p[0], settingsWrites.length, v.trajReport().detailKept, layout(v), v.ddrag]).toEqual([p[0], 0, null, still, null]);
  }
});

test("after such a click along the bottom the detail is still the dock's own: it grows with the pane, from 360 px at 1,300 px to 640 px at 1,800 px", async () => {
  H.keepSettings = true;
  const { v, cx } = await detailPane(BOTTOM_1300);
  expect(layout(v)).toEqual({ side: "right", detailW: 360, listW: 940 });
  const e = edge(v, cx);
  for (const x of [1001, 999]) {
    e.press(1000);
    e.move(x);
    e.up();
  }
  await settled(cx);
  expect([settingsWrites.length, v.trajReport().detailKept, H.recordFiles[v.prefsPath()] ?? null]).toEqual([0, null, null]);
  resize(v, cx, 1800);
  expect(layout(v)).toEqual({ side: "right", detailW: 640, listW: 1160 });
  // A real drag there does keep a width, and the kept width is the one that no longer grows.
  await dragBy(v, cx, -5);
  expect([written(), layout(v).detailW]).toEqual([[{ detailWidth: { bottom: 645 } }], 645]);
  resize(v, cx, 1300);
  expect(layout(v).detailW).toBe(645);
});

test("the edge follows the pointer once it has travelled more than 4 px, either way, and from then on near the start too", async () => {
  const { EDGE_SLOP } = await import("../mods/agent-threads/detail-edge.js");
  expect(EDGE_SLOP).toBe(4);
  H.keepSettings = true;
  const left = await detailPane(RIGHT);
  const e = edge(left.v, left.cx);
  e.press(1000);
  e.move(996);
  expect(layout(left.v).detailW).toBe(300);
  // The fifth px: the edge is under the pointer, not 4 px behind it.
  e.move(995);
  expect(layout(left.v)).toEqual({ side: "right", detailW: 305, listW: 789 });
  // Back inside the 4 px it still follows, to either side of the start.
  e.move(998);
  expect(layout(left.v).detailW).toBe(302);
  e.move(1003);
  expect(layout(left.v).detailW).toBe(297);
  e.move(998);
  e.up();
  await settled(left.cx);
  expect([written(), left.v.trajReport().detailKept]).toEqual([[{ detailWidth: { right: 302 } }], 302]);
  // To the right the same.
  H.recordFiles = {};
  settingsWrites.length = 0;
  const right = await detailPane(RIGHT);
  const r = edge(right.v, right.cx);
  r.press(1000);
  r.move(1004);
  expect(layout(right.v).detailW).toBe(300);
  r.move(1005);
  expect(layout(right.v).detailW).toBe(295);
  r.up();
  await settled(right.cx);
  expect(written()).toEqual([{ detailWidth: { right: 295 } }]);
});

test("in a zoomed window the 4 px are the pane's: at zoom 2 the pointer may travel 8 window px, and the edge follows from 10", async () => {
  H.keepSettings = true;
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  const { v, cx } = await detailPane(RIGHT);
  const e = edge(v, cx);
  for (const x of [992, 1008, 995]) {
    e.press(1000);
    e.move(x);
    expect([x, layout(v).detailW]).toEqual([x, 300]);
    e.up();
  }
  await settled(cx);
  expect(settingsWrites.length).toBe(0);
  e.press(1000);
  e.move(990);
  expect(layout(v).detailW).toBe(305);
  e.up();
  await settled(cx);
  expect(written()).toEqual([{ detailWidth: { right: 305 } }]);
});

test("a drag let go at the width it started from keeps nothing and writes nothing: the dock's own width is still the dock's own", async () => {
  H.keepSettings = true;
  const r = await detailPane(RIGHT);
  const e = edge(r.v, r.cx);
  e.press(1000);
  e.move(900);
  expect(layout(r.v).detailW).toBe(400);
  e.move(1000);
  // Held, it is drawn where the pointer is: back at the start.
  expect([layout(r.v).detailW, r.v.ddrag.w]).toEqual([300, 300]);
  e.up();
  await settled(r.cx);
  expect([settingsWrites.length, r.v.trajReport().detailKept, layout(r.v).detailW, ...watching(frame(r.v, r.cx))]).toEqual([0, null, 300, false, false]);
  // Along the bottom, out and back, the detail still grows with the pane.
  const b = await detailPane(BOTTOM_1300);
  const eb = edge(b.v, b.cx);
  eb.press(1000);
  eb.move(900);
  expect(layout(b.v).detailW).toBe(460);
  eb.move(1000);
  eb.up();
  await settled(b.cx);
  expect([settingsWrites.length, b.v.trajReport().detailKept, layout(b.v).detailW]).toEqual([0, null, 360]);
  resize(b.v, b.cx, 1800);
  expect(layout(b.v).detailW).toBe(640);
});

test("a drag let go where it started keeps nothing where the detail's own width is not whole px, and it still grows with the pane", async () => {
  const real = H.herdrSettings;
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  try {
    H.keepSettings = true;
    // 1,460.5 px along the bottom: the dock's own detail is what the list leaves past 1,100 px.
    const { v, cx } = await detailPane(["a pane along the bottom", 1460.5, true, "bottom"]);
    const own = { side: "right", detailW: 360.5, listW: 1100 };
    expect([v.zoom(), layout(v)]).toEqual([2, own]);
    // 40 px to the left and back, in window px at zoom 2.
    const e = edge(v, cx);
    e.press(1000);
    e.move(920);
    expect(layout(v).detailW).toBe(401);
    e.move(1000);
    e.up();
    await settled(cx);
    expect([settingsWrites.length, v.trajReport().detailKept, layout(v)]).toEqual([0, null, own]);
    // A resize comes in window px: 1,600 px of pane, and back.
    resize(v, cx, 3200);
    expect(layout(v)).toEqual({ side: "right", detailW: 500, listW: 1100 });
    resize(v, cx, 2921);
    expect(layout(v)).toEqual(own);
    // Let go 1 px from where it started, it is a width the reader gave: kept.
    e.press(1000);
    e.move(920);
    e.move(998);
    e.up();
    await settled(cx);
    expect([written(), layout(v).detailW]).toEqual([[{ detailWidth: { bottom: 362 } }], 362]);
  } finally { H.herdrSettings = real; }
});

test("with a width kept, a drag let go where it started writes nothing more, and one kept for a wider pane is not cut to the narrower pane it was shown in", async () => {
  H.keepSettings = true;
  const fits = await detailPane(RIGHT);
  await dragBy(fits.v, fits.cx, -120);
  expect([written(), layout(fits.v).detailW]).toEqual([[{ detailWidth: { right: 420 } }], 420]);
  const e = edge(fits.v, fits.cx);
  e.press(1000);
  e.move(1090);
  expect(layout(fits.v).detailW).toBe(330);
  e.move(1000);
  e.up();
  await settled(fits.cx);
  expect([settingsWrites.length, fits.v.trajReport().detailKept, layout(fits.v).detailW]).toEqual([1, 420, 420]);
  // 700 px kept, in a pane with room for 620: out and back, and a pull past the end it is already at.
  H.recordFiles = {};
  settingsWrites.length = 0;
  const narrow = await detailPane(CHAT);
  const text = JSON.stringify({ trajectory: { detailWidth: { right: 700 } } });
  H.recordFiles[narrow.v.prefsPath()] = text;
  narrow.v.applyPrefs(text);
  expect([layout(narrow.v).detailW, narrow.v.trajReport().detailKept]).toEqual([620, 700]);
  const n = edge(narrow.v, narrow.cx);
  n.press(1000);
  n.move(1100);
  expect(layout(narrow.v).detailW).toBe(520);
  n.move(1000);
  n.up();
  n.press(1000);
  n.move(700);
  expect(layout(narrow.v).detailW).toBe(620);
  // That pull was a drag, though the edge had nowhere to go: back near the start it follows the pointer.
  n.move(1003);
  expect(layout(narrow.v).detailW).toBe(617);
  n.move(1000);
  n.up();
  await settled(narrow.cx);
  expect([settingsWrites.length, narrow.v.trajReport().detailKept, layout(narrow.v).detailW, H.recordFiles[narrow.v.prefsPath()]]).toEqual([0, 700, 620, text]);
  // A drag that leaves it somewhere new is kept as before.
  await dragBy(narrow.v, narrow.cx, 100);
  expect([written(), narrow.v.trajReport().detailKept]).toEqual([[{ detailWidth: { right: 520 } }], 520]);
});

test("a move that reports no left button ends the drag as a release does: the width is kept, and later moves do nothing", async () => {
  H.keepSettings = true;
  const { v, cx } = await detailPane(RIGHT);
  const e = edge(v, cx);
  e.press(1000);
  e.move(900);
  const c = frame(v, cx);
  const move = c.find((x) => x[0] === "on_window_mouse_move")[1];
  const up = c.find((x) => x[0] === "on_window_mouse_up")[2];
  // The release came outside the window: the next move has no button, wherever it is.
  move({ position: { x: 300, y: 10 } }, cx);
  expect([layout(v).detailW, v.trajReport().detailKept, ...watching(frame(v, cx))]).toEqual([400, 400, false, false]);
  // Handlers of the frame before, called late, change nothing and save nothing more.
  move({ position: { x: 700, y: 10 }, pressed_button: "left" }, cx);
  up({ button: "left", click_count: 1, position: { x: 0, y: 0 } }, cx);
  await settled(cx);
  expect([layout(v).detailW, written()]).toEqual([400, [{ detailWidth: { right: 400 } }]]);
  // A right button held is not the edge's drag either.
  e.press(1000);
  e.move(900, "right");
  expect([layout(v).detailW, ...watching(frame(v, cx))]).toEqual([400, false, false]);
});

test("in a zoomed window the pointer's px are the window's: the edge moves by the pointer's travel over the zoom", async () => {
  H.keepSettings = true;
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  const { v, cx } = await detailPane(RIGHT);
  const e = edge(v, cx);
  e.press(1000);
  e.move(760);
  expect(layout(v)).toEqual({ side: "right", detailW: 420, listW: 674 });
  e.up();
  await settled(cx);
  expect(written()).toEqual([{ detailWidth: { right: 420 } }]);
});

test("each dock keeps its own width: a pane along the bottom and one on the right do not take each other's, and a pane moved to the bottom by hand has the right's", async () => {
  H.keepSettings = true;
  const b = await detailPane(BOTTOM);
  await dragBy(b.v, b.cx, -140);
  expect([layout(b.v).detailW, written().at(-1)]).toEqual([500, { detailWidth: { bottom: 500 } }]);
  // A pane on the right opened after it: its own 300 px, and its drag is written beside the bottom's.
  const r = await detailPane(RIGHT);
  expect([layout(r.v).detailW, r.v.trajReport().detailKept]).toEqual([300, null]);
  await dragBy(r.v, r.cx, -120);
  expect([layout(r.v).detailW, written().at(-1)]).toEqual([420, { detailWidth: { bottom: 500, right: 420 } }]);
  // The file as each kind of pane reads it.
  const text = H.recordFiles[r.v.prefsPath()];
  for (const [p, want] of [[BOTTOM, 500], [RIGHT, 420], [BY_HAND, 420], [CHAT, 420]]) {
    const { v } = await detailPane(p);
    v.applyPrefs(text);
    expect([p[0], layout(v).detailW]).toEqual([p[0], want]);
  }
  // A pane that was open through it takes the file's width when it reads the file.
  b.v.applyPrefs(text);
  expect(layout(b.v).detailW).toBe(500);
  // Resetting the right's leaves the bottom's.
  edge(r.v, r.cx).press(700, 2);
  await settled(r.cx);
  expect(written().at(-1)).toEqual({ detailWidth: { bottom: 500 } });
});

test("a width kept for a wider pane is held to a narrower one and never written over by it: the wider pane has it again", async () => {
  const text = JSON.stringify({ trajectory: { detailWidth: { right: 700 } } });
  const narrow = await detailPane(CHAT);
  narrow.v.applyPrefs(text);
  expect([layout(narrow.v), narrow.v.trajReport().detailKept]).toEqual([{ side: "right", detailW: 620, listW: 340 }, 700]);
  frame(narrow.v, narrow.cx);
  await settled(narrow.cx);
  expect(settingsWrites.length).toBe(0);
  const wide = await detailPane(BY_HAND);
  wide.v.applyPrefs(text);
  expect(layout(wide.v)).toEqual({ side: "right", detailW: 700, listW: 513 });
  // Under the list the kept width is not used, and the detail has the pane's width.
  const under = await detailPane(UNDER);
  under.v.applyPrefs(text);
  expect(layout(under.v)).toEqual({ side: "under", detailW: null, listW: 600 });
});

test("the save goes on top of a file an editor changed meanwhile: the editor's keys and the other dock's width stay", async () => {
  H.keepSettings = true;
  const { v, cx } = await detailPane(RIGHT);
  v.applyPrefs(JSON.stringify({ textSize: 15 }));
  H.recordFiles[v.prefsPath()] = v.prefsRaw;
  // An editor writes the Trajectory's object as the drag ends.
  H.settingsStale = true;
  H.recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 16, trajectory: { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 500 } } });
  await dragBy(v, cx, -120);
  expect(settingsWrites.length).toBe(1);
  const w = JSON.parse(settingsWrites[0]);
  expect([w.textSize, w.trajectory]).toEqual([16, { dock: "bottom", height: 412, later: 1, detailWidth: { bottom: 500, right: 420 } }]);
  expect([v.prefsError, v.prefs.textSize, v.trajPrefs, layout(v).detailW]).toEqual([null, 16, { dock: "bottom", height: 412 }, 420]);
});

test("on a Herdr that cannot follow a drag past an element (before 0.1.18) there is no edge, the frame draws, and a width in the file still applies", async () => {
  lacking.add("on_window_mouse_move");
  lacking.add("on_window_mouse_up");
  for (const p of BESIDE) {
    const { v, cx } = await detailPane(p);
    v.applyPrefs(JSON.stringify({ trajectory: { detailWidth: { [p[4]]: 480 } } }));
    // A call of what that Herdr lacks throws, as Herdr's "not a function" does.
    expect(() => frame(v, cx)).not.toThrow();
    const c = frame(v, cx);
    expect([p[0], has(c, "th-traj-detail"), has(c, "th-traj-detail-edge"), layout(v).detailW]).toEqual([p[0], true, false, 480]);
  }
});

test("on a Herdr with no column-resize pointer the edge is drawn without one and drags the same", async () => {
  const { v, cx } = await detailPane(RIGHT);
  lacking.add("cursor_col_resize");
  expect(() => frame(v, cx)).not.toThrow();
  const c = frame(v, cx);
  expect([has(c, "th-traj-detail-edge"), c.some((e) => e[0] === "cursor_col_resize")]).toEqual([true, false]);
  const e = edge(v, cx);
  e.press(1000);
  e.move(900);
  expect(layout(v).detailW).toBe(400);
});

test("with a sized detail a 1 px change of the pane's width across one of the list's thresholds counts, on the right too; one across none waits", async () => {
  // [kept width, from px, to px, counts]: the list crosses 420 px (its start column) at 920 with a 500 px detail.
  for (const [kept, from, to, counts] of [[500, 919, 920, true], [500, 920, 919, true], [500, 999, 1000, true], [500, 949, 950, false], [null, 919, 920, false], [null, 999, 1000, false]]) {
    const { v, cx } = await detailPane(["a pane on the right", from, true, "right"]);
    if (kept) v.applyPrefs(JSON.stringify({ trajectory: { detailWidth: { right: kept } } }));
    const c = frame(v, cx);
    handlerAfterId(c, "threads-root", "on_size_change")({ width: to, height: 720 }, cx);
    expect([kept, from, to, v.paneW]).toEqual([kept, from, to, counts ? to : from]);
  }
});

test("debugDetailDrag is the drag and its release for the rig, which has no pointer, and debugDetailDrag:reset the double press; without debug neither acts", async () => {
  H.keepSettings = true;
  const { v, cx } = await detailPane(RIGHT);
  expect([v.ledgerAction("debugDetailDrag:-120", cx), layout(v).detailW]).toEqual([false, 300]);
  v.debug = true;
  expect([v.ledgerAction("debugDetailDrag:-120", cx), layout(v).detailW, v.ddrag]).toEqual([true, 420, null]);
  await settled(cx);
  expect(written()).toEqual([{ detailWidth: { right: 420 } }]);
  expect([v.ledgerAction("debugDetailDrag:80", cx), layout(v).detailW]).toEqual([true, 340]);
  await settled(cx);
  expect([v.ledgerAction("debugDetailDrag:reset", cx), layout(v).detailW]).toEqual([true, 300]);
  await settled(cx);
  expect(written()).toEqual([{ detailWidth: { right: 420 } }, { detailWidth: { right: 340 } }, {}]);
  // 4 px or less is a click, as with a pointer: it acts, and nothing moves or is written.
  expect([v.ledgerAction("debugDetailDrag:-4", cx), v.ledgerAction("debugDetailDrag:3", cx), layout(v).detailW, v.ddrag]).toEqual([true, true, 300, null]);
  // Not a number, another name, and no detail beside the list: nothing.
  expect([v.ledgerAction("debugDetailDrag:wide", cx), v.ledgerAction("debugDetail", cx), layout(v).detailW]).toEqual([false, false, 300]);
  v.tdetail = false;
  expect(v.ledgerAction("debugDetailDrag:-120", cx)).toBe(false);
  const under = await detailPane(UNDER);
  under.v.debug = true;
  expect(under.v.ledgerAction("debugDetailDrag:-120", under.cx)).toBe(false);
  await settled(cx);
  expect(settingsWrites.length).toBe(3);
});
