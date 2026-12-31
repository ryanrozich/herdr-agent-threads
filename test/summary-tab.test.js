// bun test: the Summary tab of a call in the Inspector's detail (summary.js, sumtab.js), and the tabs line that
// puts the names that do not fit in a menu (detail.js tabFit, tabview.js tabsLine). Made-up calls.
import { test, expect } from "bun:test";
import { frame, frameTree, scripted, setup } from "./render-harness.js";
import { callView, rowTabs, tabFit, TAB_NAMES } from "../mods/agent-threads/detail.js";
import { clockText } from "../mods/agent-threads/core/timing.js";
import { messageOf, peek, summaryOf, SUM_INPUT, SUM_OUTPUT } from "../mods/agent-threads/summary.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
const read = (over = {}) => {
  const c = { st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: lines(30), lines: 30, err: false, ...over };
  return { ...c, view: callView(c, true) };
};

// Two calls after a text, the second failed, the detail open on call n with Summary picked.
async function pane(n = 0, { width = 960, entry = read(), failed = false } = {}) {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Run the checks", ts: at(0) }, { k: "t", t: "Running them now.", ts: at(1) },
    { k: "u", n: "Bash", id: "toolu_0", in: "bun test", ts: at(2) }, { k: "x", id: "toolu_0", ts: at(5), f: false },
    { k: "u", n: "Bash", id: "toolu_1", in: "bun lint", ts: at(6) }, { k: "x", id: "toolu_1", ts: at(8), f: failed },
    { k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) },
  ]);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  Object.assign(v, { width, paneW: width, rootH: 720, tlistH: 526 });
  v.enterTraj();
  Object.assign(v, { tdetail: true, dtab: "summary" });
  v.tsel = v.ledgerRows().filter((r) => r.tool)[n].key;
  frame(v, cx);
  if (entry) v.calls.set(v.dwant.key, entry);
  return { v, cx, draw: () => frame(v, cx), body: (id = "th-traj-detail-scroll") => frameTree(v, cx)(id) };
}

test("Summary has the message before the call, its result, and the start of its input, its output and its times", async () => {
  const { body } = await pane();
  expect(body()).toEqual([
    "Message", "Running them now.", "Result", "ok",
    "Input", "bun test",
    "Output", "30 lines", lines(SUM_OUTPUT), `${30 - SUM_OUTPUT} more lines`,
    "Timing", "Started", `${clockText(Date.parse(at(2)))}, 0:02 into the turn`, "Took", "3.0s", "Waited", "1.0s",
  ]);
});

test("a failed call says so first, with its output before its input", async () => {
  const { body } = await pane(1, { failed: true, entry: read({ whole: "bun lint", out: "2 errors", lines: 1, err: true }) });
  const b = body();
  expect(b.slice(0, 6)).toEqual(["Message", "Running them now.", "Result", "failed", "Output", "2 errors"]);
  expect(b.indexOf("Input")).toBeGreaterThan(b.indexOf("Output"));
});

test("a heading, and the line that says how much more there is, open their own tab, and the message's line selects the message", async () => {
  for (const [id, tab] of [["th-traj-sum-input", "input"], ["th-traj-sum-result", "result"], ["th-traj-sum-result-more", "result"], ["th-traj-sum-timing", "timing"]]) {
    const { v, cx, draw } = await pane();
    press(draw(), id, cx);
    expect([id, v.dtab]).toEqual([id, tab]);
  }
  const { v, cx, draw } = await pane(1);
  press(draw(), "th-traj-sum-row-0", cx);
  expect(v.ledgerRows().find((r) => r.key === v.tsel).text).toBe("Running them now.");
});

test("Summary reads nothing of its own: a call not read yet shows the row's words and that it is reading, and no page is read", async () => {
  const { v, cx, draw, body } = await pane(0, { entry: null });
  const b = body();
  expect(b.slice(b.indexOf("Input"), b.indexOf("Timing"))).toEqual(["Input", "bun test", "Reading…", "Output", "Reading…"]);
  // A result longer than its first read has pages on Output, and none are asked for here.
  let asked = 0;
  v.pageRead = async () => { asked++; return null; };
  const long = "x".repeat(24576);
  v.calls.set(v.dwant.key, read({ out: long, lines: 1 }));
  draw();
  for (let i = 0; i < 5; i++) { v.dwant.at -= 200; cx.everies.find((x) => x.ms === 120).fn(cx); draw(); }
  await Promise.resolve();
  expect(asked).toBe(0);
});

test("a text's start keeps to its rows, says how many lines are left, and costs no more for a long text", () => {
  expect(peek("a\nb\nc", 20, 2)).toEqual({ text: "a\nb", left: 1, cut: true });
  expect(peek("a\nb", 20, 2)).toEqual({ text: "a\nb", left: 0, cut: false });
  // Blank lines at the end of what is shown are counted and not drawn.
  expect(peek("a\n\nb\nc", 20, 2)).toEqual({ text: "a", left: 2, cut: true });
  // One long line is cut inside, with no whole line left.
  expect(peek("x".repeat(100), 10, 3)).toEqual({ text: `${"x".repeat(29)}…`, left: 0, cut: true });
  expect(peek(`${"x".repeat(9)}😀tail`, 10, 1).text).toBe(`${"x".repeat(9)}…`);
  // total: the lines the whole text has, where only its start is held.
  expect(peek("a\nb\nc", 20, 2, 500).left).toBe(498);
  const rows = peek(lines(5000), 40, SUM_INPUT, 5000);
  expect([rows.text.split("\n").length, rows.left]).toEqual([SUM_INPUT, 5000 - SUM_INPUT]);
});

test("a call belongs to the last text before it, or to what started the turn", () => {
  const row = (key, lk) => ({ key, lk, text: key });
  const steps = [row("p", "you"), row("c1", "tool"), row("t", "text"), row("c2", "tool")];
  expect(messageOf(steps, steps[1]).key).toBe("p");
  expect(messageOf(steps, steps[3]).key).toBe("t");
  expect(messageOf([row("c", "tool")], row("c", "tool"))).toBe(null);
  expect(messageOf(undefined, row("c", "tool"))).toBe(null);
});

test("Summary has a part for Steps and for Schema only on a call that has the tab, and no Schema part until it is read", () => {
  const r = { key: "c", lk: "subagent", text: "Count", sub: { state: "completed", tokens: null }, dur: 5, start: 1 };
  const of = (tabs, schema) => summaryOf({ r, c: null, steps: [], timing: null, tabs, cols: 40, schema }).parts.map((p) => p.tab);
  const all = rowTabs("call", { steps: true, schema: true });
  expect(all).toEqual(["summary", "input", "result", "steps", "schema", "timing"]);
  expect(of(rowTabs("call", {}), { name: "Bash" })).toEqual(["input", "result", "timing"]);
  expect(of(all, null)).toEqual(["input", "result", "steps", "timing"]);
  expect(of(all, { name: "Bash", line: "Runs a command", takes: ["command"] })).toEqual(["input", "result", "steps", "schema", "timing"]);
});

const seven = rowTabs("call", { steps: true, schema: true, thinking: true });
const names = seven.map((k) => TAB_NAMES[k]);
test("seven tabs keep one line at every width: the last names go to a menu, and the open tab never does", () => {
  expect(names).toEqual(["Summary", "Input", "Output", "Steps", "Schema", "Timing", "Thinking"]);
  for (let w = 240; w <= 900; w += 5) for (let on = 0; on < 7; on++) for (const more of [0, 60]) {
    const f = tabFit(names, w, on, more);
    expect([w, on, f.shown.includes(on), [...f.shown, ...f.rest].sort((a, b) => a - b)]).toEqual([w, on, true, [0, 1, 2, 3, 4, 5, 6]]);
    const px = f.shown.reduce((n, i) => n + names[i].length * f.size * 0.56 + 2 * f.px + f.gap, 0) + (f.rest.length ? 24 : 0);
    if (f.shown.length > 1) expect([w, on, more, px <= w - 20 - more]).toEqual([w, on, more, true]);
  }
  expect(tabFit(names, 300).rest.map((i) => names[i])).toEqual(["Timing", "Thinking"]);
  expect(tabFit(names, 300, 6).shown.map((i) => names[i])).toContain("Thinking");
  expect(tabFit(names, 600).rest).toEqual([]);
});

test("the menu opens from its button, a press on a name picks that tab, and a press beside it or a move to another row closes it", async () => {
  const { v, cx, draw, body } = await pane();
  const real = v.rowTabs;
  v.rowTabs = function (...a) { const x = real.apply(this, a); return x.kind === "call" ? { ...x, tabs: seven, tab: seven.includes(this.dtab) ? this.dtab : "result" } : x; };
  let c = draw();
  expect([has(c, "th-traj-tab-more"), has(c, "th-traj-tab-menu"), has(c, "th-traj-tab-thinking")]).toEqual([true, false, false]);
  press(c, "th-traj-tab-more", cx);
  expect(body("th-traj-tab-menu")).toEqual(["Timing", "Thinking"]);
  press(draw(), "th-traj-tab-catch", cx);
  expect(has(draw(), "th-traj-tab-menu")).toBe(false);
  press(draw(), "th-traj-tab-more", cx);
  press(draw(), "th-traj-tab-timing", cx);
  c = draw();
  expect([v.dtab, has(c, "th-traj-tab-menu"), has(c, "th-traj-tab-timing")]).toEqual(["timing", false, true]);
  press(draw(), "th-traj-tab-more", cx);
  v.trajMoved();
  expect(has(draw(), "th-traj-tab-menu")).toBe(false);
});
