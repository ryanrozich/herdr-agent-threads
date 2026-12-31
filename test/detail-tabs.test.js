// bun test: the Trajectory detail's tabs at every width and place, its buttons in a short pane,
// and its scroll position, on the render harness (test/render-harness.js). Made-up calls only.
import { test, expect } from "bun:test";
import { frame, frameTree, overlays, scripted, setup } from "./render-harness.js";
import * as detail from "../mods/agent-threads/detail.js";

const { callView } = detail;
const detailButtons = (h, w, extra) => detail.detailButtons?.(h, w, extra) ?? null;

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const out = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const entry = (n) => ({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: out(n), lines: n, err: false });
// The places a detail is drawn in: [name, width, in a Trajectory pane, its dock].
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom by hand", 1213, true, "right"], ["bottom", 1213, true, "bottom"]];
// A Trajectory there, the detail open on the first of three calls, each read and n lines long;
// bodyH is the height the detail's place has (the list's, beside it).
// row: what the first call's row has over what its events say.
async function detailPane([, w, trajPane, dock], { n = 120, bodyH = 526, rootH = 720, row = null, tool = "Bash" } = {}) {
  // A text first: the call straight after it has no thinking of its own, so no Thinking tab
  // (test/thinking-tab.test.js has the calls that do).
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }, { k: "t", t: "Running them.", ts: at(0.5) }];
  for (let i = 0; i < 3; i++) ev.push({ k: "u", n: tool, id: `toolu_${i}`, in: "bun test", ts: at(i + 1) }, { k: "x", id: `toolu_${i}`, ts: at(i + 1.5), f: false });
  ev.push({ k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) });
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = trajPane;
  v.trajDock = dock;
  v.rootH = rootH;
  v.tlistH = bodyH;
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  const real = v.ledgerRows;
  if (row) v.ledgerRows = function (...a) { const rs = real.apply(this, a); Object.assign(rs.find((r) => r.tool), row); return rs; };
  const rows = () => v.ledgerRows().filter((r) => r.tool);
  for (const r of [rows()[2], rows()[1], rows()[0]]) {
    v.tsel = r.key;
    frame(v, cx);
    v.calls.set(v.dwant.key, { ...entry(n), view: callView(entry(n), true) });
  }
  return { v, cx, rows };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));
// The click on the element with this id: the first one recorded after it.
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
// The pane's 120 ms timer, once the selection has settled: it makes the pages of a text that
// one window does not hold (pagepane.js pageTick), and the draws after it show them.
const tick = (v, cx) => { v.dwant.at -= 200; cx.everies.find((x) => x.ms === 120).fn(cx); };
// A Herdr that says where the detail's scroll area is: 400 px of the result in view from y.
const scrolledTo = (v, y, rows) => Object.assign(v.dpage.result.handle, { offset: () => ({ x: 0, y }), viewport_size: () => ({ width: 500, height: 400 }), content_size: () => ({ width: 500, height: rows * 19 }) });
// The heights of the two spaces around the rows drawn: the rows left out above, and below.
const spaces = (c) => c.slice(idx(c, "th-traj-out-win"), idx(c, "th-traj-out-box")).filter((e) => e[0] === "h").map((e) => e[1]);
// The scroll area's own identity: Herdr keeps a position for each.
const scrollId = (c) => c.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll")).map((e) => e[1]);

test("Input and Output are tabs in every place a call's detail is drawn, whatever the dock prop says", async () => {
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p);
    let c = frame(v, cx);
    expect([p[0], has(c, "th-traj-tabs"), v.trajReport().call.tabs]).toEqual([p[0], true, true]);
    expect([p[0], has(c, "th-traj-in-label"), has(c, "th-traj-out-label")]).toEqual([p[0], false, false]);
    expect([p[0], body(c)[0], body(c).includes("bun test")]).toEqual([p[0], "$ bun test", false]);
    // ] from Output is Timing, the last tab, and ] from it goes round to Summary, then Input.
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    expect([p[0], v.dtab, body(frame(v, cx))[0]]).toEqual([p[0], "timing", "This call"]);
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    expect([p[0], v.dtab]).toEqual([p[0], "summary"]);
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    expect([p[0], v.dtab]).toEqual([p[0], "input"]);
    c = frame(v, cx);
    // Input holds the input alone, tall or short: the call's fields are the Timing tab's.
    const placed = (tall) => {
      const b = body(c);
      expect([p[0], tall, has(c, "th-traj-detail-fields"), b[0], b.includes("Turn")]).toEqual([p[0], tall, false, "bun test", false]);
      expect([p[0], tall, b.filter((x) => x === "bun test").length, b.filter((x) => /line \d/.test(x))]).toEqual([p[0], tall, 1, []]);
    };
    placed(true);
    const short = await detailPane(p, { bodyH: 165, rootH: 400 });
    short.v.dtab = "input";
    c = frame(short.v, short.cx);
    placed(false);
  }
});

test("the call's turn, start, time and result are on the Timing tab, tall or short, and on no other tab", async () => {
  for (const p of PLACES) {
    for (const [bodyH, rootH, tall] of [[526, 720, true], [165, 400, false]]) {
      const { v, cx } = await detailPane(p, { bodyH, rootH });
      const NAMES = ["Turn", "Started", "Ended", "Took", "Result"];
      expect([p[0], tall, NAMES.filter((x) => frameTree(v, cx)("th-traj-detail-scroll").includes(x))]).toEqual([p[0], tall, []]);
      v.dtab = "input";
      expect([p[0], tall, frameTree(v, cx)("th-traj-detail-scroll")]).toEqual([p[0], tall, ["bun test"]]);
      v.dtab = "timing";
      const c = frame(v, cx);
      const b = frameTree(v, cx)("th-traj-detail-scroll");
      expect([p[0], tall, NAMES.map((x) => b.filter((y) => y === x).length), b.includes("bun test")]).toEqual([p[0], tall, [1, 1, 1, 1, 1], false]);
      // A sheet has nothing to copy or open: no buttons, on a line of their own or on the tabs'.
      expect([p[0], tall, has(c, "th-traj-detail-buttons"), has(c, "th-traj-detail-copy"), has(c, "th-traj-detail-view")]).toEqual([p[0], tall, false, false, false]);
    }
  }
});

test("Output starts with one dim line of the call's state, only when there is one", async () => {
  for (const p of PLACES) {
    for (const [row, want] of [
      [{ interrupted: true, noResult: true }, "The turn was interrupted"],
      [{ sub: { state: "async_launched", tokens: 1200 } }, "Subagent async_launched · 1.2k tok"],
      [{ interrupted: true, noResult: true, sub: { state: "running", tokens: null } }, "The turn was interrupted · Subagent running"],
      [null, null],
      // A subagent with nothing recorded has no state to show.
      [{ sub: { state: null, tokens: null } }, null],
    ]) {
      const { v, cx } = await detailPane(p, { row });
      const c = frame(v, cx);
      const i = idx(c, "th-traj-out-state-line");
      expect([p[0], want, i >= 0]).toEqual([p[0], want, want != null]);
      expect([p[0], want, body(c)[0]]).toEqual([p[0], want, want ?? "$ bun test"]);
      if (i >= 0) {
        // One line: cut with a tooltip that has all of it, in the dim colour.
        const e = c.slice(i, i + 8).map((x) => x[0]);
        expect([p[0], e.includes("truncate"), e.includes("tooltip"), c.slice(i, i + 8).some((x) => x[0] === "text_color" && x[1] === "#777777")]).toEqual([p[0], true, true, true]);
      }
    }
  }
});

// The detail's own widths: 300 px on the right, 360 to 640 along the bottom, the pane's under it.
const head = (c) => c.slice(idx(c, "th-traj-detail"), idx(c, "th-traj-tabs"));
test("under 340 px the heading leaves out the time and the start, which are on the Timing tab; from 340 px it has them", async () => {
  for (const [p, figs] of [[["right", 960, false, "right"], false], [["bottom by hand", 1213, true, "right"], false], [["under", 339, false, "right"], false], [["under", 340, false, "right"], true], [["bottom", 1213, true, "bottom"], true]]) {
    const { v, cx } = await detailPane(p);
    const h = head(frame(v, cx));
    expect([p, has(h, "th-traj-detail-fig-0"), has(h, "th-traj-detail-fig-1")]).toEqual([p, figs, figs]);
    v.dtab = "timing";
    const b = body(frame(v, cx));
    expect([p, b.includes("Started"), b.includes("Took")]).toEqual([p, true, true]);
  }
});

test("a title the heading cuts has a tooltip with the whole name, and one that fits has none", async () => {
  const long = "mcp__linear_workspace_tools__create_issue_with_a_long_name";
  for (const p of PLACES.filter((x) => x[0] !== "under")) {
    for (const [tool, tip] of [[long, true], ["Bash", false]]) {
      const { v, cx } = await detailPane(p, { tool });
      const tips = head(frame(v, cx)).filter((e) => e[0] === "tooltip").map((e) => e[1]);
      expect([p[0], tool, tips.includes(tool)]).toEqual([p[0], tool, tip]);
    }
  }
});

// A 12 px line is 19 px: 1.618 of the size, rounded, whatever the font.
// 34 (heading) + 32 (tabs) + 35 (buttons) + 16 (the body's padding) + 8 lines of 19 px.
const FLOOR = 34 + 32 + 35 + 16 + 8 * 19;

test("a body of 8 lines or more keeps the button line; under 8 lines the buttons go to the tabs line", () => {
  expect(detailButtons(FLOOR, 400)).toBe("line");
  expect(detailButtons(FLOOR - 1, 400)).toBe("words");
  // Where the tabs line has no room for the words, icons.
  // The tabs line: 20 px of padding, four 6 px gaps, and Input, "Output 123456", Copy and Viewer,
  // each 16 px and its characters at 0.62 of 12 px: 316.4 px.
  expect(detailButtons(FLOOR - 1, 317)).toBe("words");
  expect(detailButtons(FLOOR - 1, 316)).toBe("icons");
  expect(detailButtons(FLOOR, 300)).toBe("line");
  // What the tabs past Input and Output take of the line moves the width words need.
  expect([detailButtons(FLOOR - 1, 383, 67), detailButtons(FLOOR - 1, 384, 67)]).toEqual(["icons", "words"]);
});

test("on each side of the threshold the buttons are drawn once, where the rule says, with the tabs kept", async () => {
  const bottom = PLACES.at(-1);
  for (const [bodyH, line] of [[FLOOR, true], [FLOOR - 1, false], [165, false]]) {
    const { v, cx } = await detailPane(bottom, { bodyH, rootH: bodyH + 156 });
    const c = frame(v, cx);
    const ids = c.filter((e) => e[0] === "id").map((e) => e[1]);
    const n = (id) => ids.filter((x) => x === id).length;
    expect([bodyH, n("th-traj-tabs"), n("th-traj-detail-buttons"), n("th-traj-detail-copy"), n("th-traj-detail-view")]).toEqual([bodyH, 1, line ? 1 : 0, 1, 1]);
    // On the tabs line they come after the Output tab and before the body; else after the body.
    const copy = idx(c, "th-traj-detail-copy");
    expect([bodyH, copy > idx(c, "th-traj-tab-result"), copy < idx(c, "th-traj-detail-body")]).toEqual([bodyH, true, !line]);
  }
});

test("the list's detail, whose height is the pane's, has its buttons on the tabs line in a short pane too", async () => {
  // The detail is 42% of the pane: 269 px, the least with a button line, at 640 px; 268 at 638.
  for (const [rootH, line] of [[720, true], [640, true], [638, false], [400, false]]) {
    const { v, cx } = await detailPane(PLACES[0], { rootH });
    expect([rootH, has(frame(v, cx), "th-traj-detail-buttons")]).toEqual([rootH, line]);
  }
});

test("where the tabs line is too narrow for words, the buttons are icons with tooltips and still work", async () => {
  // 300 px, the right dock's detail, in a short pane.
  const { v, cx } = await detailPane(["right", 1094, true, "right"], { bodyH: 165 });
  const c = frame(v, cx);
  const line = c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"));
  expect(["Copy", "Viewer", "Open in viewer"].filter((x) => words(line).includes(x))).toEqual([]);
  expect(line.filter((e) => e[0] === "tooltip").map((e) => e[1])).toEqual(["Copy the output", "Open the output in the viewer (o)"]);
  press(c, "th-traj-detail-copy", cx);
  expect(cx.clip).toBe(out(120));
  const n = overlays.length;
  press(c, "th-traj-detail-view", cx);
  expect(overlays.length).toBe(n + 1);
});

test("where the buttons are goes by the pane's height: no body, tab, call or redraw moves them", async () => {
  for (const bodyH of [FLOOR, FLOOR - 1]) {
    const { v, cx, rows } = await detailPane(PLACES.at(-1), { bodyH });
    const seen = new Set();
    const look = () => seen.add(has(frame(v, cx), "th-traj-detail-buttons"));
    for (const n of [1, 60, 120]) {
      for (const k of [...v.calls.keys()]) v.calls.set(k, { ...entry(n), view: callView(entry(n), true) });
      for (const tab of ["input", "result"]) {
        v.dtab = tab;
        for (let i = 0; i < 3; i++) { v.tsel = rows()[i].key; look(); look(); }
      }
    }
    // A call with no read yet, and one with no output.
    v.calls.clear();
    look();
    expect([bodyH, [...seen]]).toEqual([bodyH, [bodyH === FLOOR]]);
  }
});

test("a result of more rows than one window has every row to scroll to, with no read and no cut line; a short one has no line either", async () => {
  const all = out(200).split("\n");
  for (const p of PLACES) {
    // 200 lines, all of them read: more than the detail's window of 160 rows.
    const { v, cx } = await detailPane(p, { n: 200 });
    let reads = 0;
    v.pageRead = async () => { reads++; throw new Error("no read"); };
    tick(v, cx);
    // On a Herdr that does not say where the view is: which rows these are, and Later to the rest.
    let c = frame(v, cx);
    expect([p[0], words(c.slice(idx(c, "th-traj-out-page")))[0], has(c, "th-traj-out-later"), has(c, "th-traj-out-earlier")]).toEqual([p[0], "Rows 1 to 160 of 200", true, false]);
    expect([p[0], frameTree(v, cx)("th-traj-out-text")]).toEqual([p[0], [all.slice(0, 160).join("\n")]]);
    press(c, "th-traj-out-later", cx);
    c = frame(v, cx);
    expect([p[0], words(c.slice(idx(c, "th-traj-out-page")))[0], has(c, "th-traj-out-later"), has(c, "th-traj-out-earlier")]).toEqual([p[0], "Rows 41 to 200 of 200", false, true]);
    expect([p[0], frameTree(v, cx)("th-traj-out-text")]).toEqual([p[0], [all.slice(40).join("\n")]]);
    // On one that does: the rows at the view between two spaces as tall as the rows left out,
    // and no line under them. At the top the 40 rows left out are below, at the end above.
    const at = await detailPane(p, { n: 200 });
    at.v.pageRead = v.pageRead;
    tick(at.v, at.cx);
    scrolledTo(at.v, 0, 200);
    c = frame(at.v, at.cx);
    expect([p[0], spaces(c), has(c, "th-traj-out-page")]).toEqual([p[0], [0, 40 * 19], false]);
    expect([p[0], frameTree(at.v, at.cx)("th-traj-out-text")]).toEqual([p[0], [all.slice(0, 160).join("\n")]]);
    scrolledTo(at.v, 200 * 19 - 400, 200);
    c = frame(at.v, at.cx);
    expect([p[0], spaces(c), has(c, "th-traj-out-page")]).toEqual([p[0], [40 * 19, 0], false]);
    expect([p[0], frameTree(at.v, at.cx)("th-traj-out-text")]).toEqual([p[0], [all.slice(40).join("\n")]]);
    // Nothing says cut, nothing was read, and a result one window holds has no pages at all.
    expect([p[0], has(c, "th-traj-out-cut"), has(c, "th-traj-out-more"), reads]).toEqual([p[0], false, false, 0]);
    const whole = await detailPane(p, { n: 12 });
    tick(whole.v, whole.cx);
    const w = frame(whole.v, whole.cx);
    expect([p[0], has(w, "th-traj-out-win"), has(w, "th-traj-out-page"), has(w, "th-traj-out-cut")]).toEqual([p[0], false, false, false]);
  }
});

test("a newly selected call and the other tab start at the top: each has a scroll position of its own", async () => {
  for (const p of PLACES) {
    const { v, cx, rows } = await detailPane(p);
    const seen = [];
    for (const i of [0, 1, 2]) {
      for (const tab of ["result", "input"]) {
        v.tsel = rows()[i].key;
        v.dtab = tab;
        const ids = scrollId(frame(v, cx));
        expect([p[0], i, tab, ids.length]).toEqual([p[0], i, tab, 1]);
        seen.push(ids[0]);
      }
    }
    expect([p[0], new Set(seen).size]).toEqual([p[0], 6]);
  }
});

test("a poll, a redraw or a read that lands keeps the call's place: the same call and tab keep one scroll position", async () => {
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p);
    const ids = scrollId(frame(v, cx));
    // One area, with an id: with none, the rest would compare nothing.
    expect([p[0], ids.length]).toEqual([p[0], 1]);
    const [id] = ids;
    const same = () => expect([p[0], scrollId(frame(v, cx))]).toEqual([p[0], [id]]);
    same();
    v.sessions[0].version += 1;
    same();
    v.calls.set(v.dwant.key, { ...entry(121), view: callView(entry(121), true) });
    same();
    // A change of the pane's height, which may move the buttons, does not move the text.
    v.tlistH = 165;
    v.rootH = 400;
    same();
  }
});

test("the $ line has two lines where the body, as it really is, holds six: the buttons' place and the padding counted", async () => {
  const cmd = `npm run lint -- ${"src/panel ".repeat(40)}`.trim();
  // 34 + 32 + 16 + 6 lines of 19 px, with no button line in a pane this short.
  const two = 34 + 32 + 16 + 6 * 19;
  for (const [bodyH, rows] of [[two, 2], [two - 1, 1], [FLOOR - 1, 2], [FLOOR, 2]]) {
    const { v, cx } = await detailPane(["right", 1094, true, "right"], { bodyH });
    const e = { ...entry(3), input: cmd, whole: cmd, wholeLen: cmd.length };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    expect([bodyH, body(frame(v, cx))[0]]).toEqual([bodyH, detail.dollarText(cmd, 300, rows)]);
  }
});

test("on the tabs line the viewer's button says Viewer, with the same tooltip and press; the button line keeps Open in viewer", async () => {
  const tip = "Open the output in the viewer (o)";
  // The narrowest with words: 317 px and what Summary and Timing take of the line.
  const MIN = 317 + detail.tabsExtra(["summary", "input", "result", "timing"]);
  expect(MIN).toBe(459);
  // Under the list at that width and a pixel under it, and the bottom dock's 360 px detail.
  for (const [p, wordy] of [[["under", MIN, false, "right"], true], [["under", MIN - 1, false, "right"], false], [["bottom", 1213, true, "bottom"], false]]) {
    // 200 lines, more than one window draws: the viewer gets all of them.
    const { v, cx } = await detailPane(p, { bodyH: 165, rootH: 400, n: 200 });
    tick(v, cx);
    const c = frame(v, cx);
    const line = c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"));
    expect([p, words(line).slice(3), line.filter((e) => e[0] === "tooltip").map((e) => e[1])]).toEqual([p, ["Timing", ...(wordy ? ["Copy", "Viewer"] : [])], ["Copy the output", tip]]);
    const n = overlays.length;
    press(c, "th-traj-detail-view", cx);
    expect([p, overlays.length, overlays.at(-1).props.output.text]).toEqual([p, n + 1, out(200)]);
  }
  const { v, cx } = await detailPane(PLACES.at(-1));
  const c = frame(v, cx);
  expect(words(c.slice(idx(c, "th-traj-detail-view")))[0]).toBe("Open in viewer");
});

// In drawn order (frameTree), not in the order the parts were made.
test("Output is the state line, the $ line, the text and the line that says which rows are shown, drawn in that order, tall and short", async () => {
  for (const p of PLACES) {
    for (const size of [{}, { bodyH: 165, rootH: 400 }]) {
      for (const [row, state] of [[{ interrupted: true, noResult: true }, ["The turn was interrupted"]], [null, []]]) {
        const { v, cx } = await detailPane(p, { ...size, row, n: 200 });
        tick(v, cx);
        const drawn = frameTree(v, cx)("th-traj-detail-scroll");
        expect([p[0], size, drawn]).toEqual([p[0], size, [...state, "$ bun test", callView(entry(200), true).result.text, "Rows 1 to 160 of 200", "Later"]]);
      }
    }
  }
});

test("Input is the input alone, as drawn, in a tall detail and in a short one", async () => {
  for (const p of PLACES) {
    for (const [size, tall] of [[{}, true], [{ bodyH: 165, rootH: 400 }, false]]) {
      const { v, cx } = await detailPane(p, size);
      v.dtab = "input";
      expect([p[0], tall, frameTree(v, cx)("th-traj-detail-scroll")]).toEqual([p[0], tall, ["bun test"]]);
    }
  }
});

test("the state line never gives up its height, and the title has an id of its own for its tooltip", async () => {
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p, { row: { sub: { state: "completed", tokens: 1200 } } });
    const c = frame(v, cx);
    const own = (id) => { const i = idx(c, id); return i < 0 ? [] : c.slice(i, c.findIndex((e, j) => j > i && e[0] === "child")).map((e) => e[0]); };
    expect([p[0], own("th-traj-out-state-line").includes("flex_none")]).toEqual([p[0], true]);
    expect([p[0], own("th-traj-detail-title").includes("truncate")]).toEqual([p[0], true]);
  }
  const long = "mcp__linear_workspace_tools__create_issue_with_a_long_name";
  for (const p of PLACES.filter((x) => x[0] !== "under")) {
    for (const [tool, tip] of [[long, [long]], ["Bash", []]]) {
      const { v, cx } = await detailPane(p, { tool });
      const c = frame(v, cx);
      const i = idx(c, "th-traj-detail-title");
      const end = c.findIndex((e, j) => j > i && e[0] === "child");
      const tips = c.slice(Math.max(i, 0), end).filter((e) => e[0] === "tooltip").map((e) => e[1]);
      expect([p[0], tool, i >= 0, tips]).toEqual([p[0], tool, true, tip]);
    }
  }
});

test("an interrupted call with no result says so once: its state line, and no No result yet under it", async () => {
  for (const p of PLACES) {
    for (const size of [{}, { bodyH: 165, rootH: 400 }]) {
      for (const [row, said] of [[{ interrupted: true, noResult: true }, ["The turn was interrupted"]], [{ noResult: true }, []]]) {
        const { v, cx } = await detailPane(p, { ...size, row });
        const none = { ...entry(1), out: undefined, lines: undefined };
        v.calls.set(v.dwant.key, { ...none, view: callView(none, true) });
        const drawn = () => frameTree(v, cx)("th-traj-detail-scroll");
        expect([p[0], size, drawn()]).toEqual([p[0], size, [...said, "$ bun test", ...(said.length ? [] : ["No result yet"])]]);
        // Reading, or failing to read, is still said, under the state line.
        v.calls.set(v.dwant.key, { st: "err" });
        expect([p[0], size, drawn().at(-1), drawn().length]).toEqual([p[0], size, "Could not read this call", said.length + 2]);
      }
    }
  }
});
