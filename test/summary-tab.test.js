// bun test: the Summary tab of a call in the Inspector's detail (summary.js, sumtab.js), and the tabs line that
// puts the names that do not fit in a menu (detail.js tabFit, tabview.js tabsLine). Made-up calls.
import { test, expect } from "bun:test";
import { frame, frameTree, scripted, setup, theme } from "./render-harness.js";
import { callView, rowTabs, tabFit, TAB_NAMES } from "../mods/agent-threads/detail.js";
import { clockText } from "../mods/agent-threads/core/timing.js";
import { tabOf } from "../mods/agent-threads/pagepane.js";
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
// short: a detail so low that its buttons are on the tabs line.
async function pane(n = 0, { width = 960, entry = read(), failed = false, short = false } = {}) {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Run the checks", ts: at(0) }, { k: "t", t: "Running them now.", ts: at(1) },
    { k: "u", n: "Bash", id: "toolu_0", in: "bun test", ts: at(2) }, { k: "x", id: "toolu_0", ts: at(5), f: false },
    { k: "u", n: "Bash", id: "toolu_1", in: "bun lint", ts: at(6) }, { k: "x", id: "toolu_1", ts: at(8), f: failed },
    { k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) },
  ]);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  Object.assign(v, { width, paneW: width, rootH: short ? 400 : 720, tlistH: short ? 165 : 526 });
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

test("a call opens on Summary at every width, a tab picked stays for the next call, and a text opens as before", async () => {
  for (const width of [420, 600, 960, 1300]) {
    const { v, cx, draw } = await pane(0, { width, entry: null });
    const tab = () => { draw(); return v.trajReport().tabs.tab; };
    const calls = v.ledgerRows().filter((r) => r.tool);
    v.dtab = undefined;
    expect([width, tab(), has(draw(), "th-traj-sum-result")]).toEqual([width, "summary", true]);
    // No page of the output is read for it, not between two draws either, when the next call has not been drawn.
    expect([width, tabOf(v), tabOf({ dtab: undefined, dwant: { key: "x" } })]).toEqual([width, null, null]);
    // A tab picked on a call that has it, and the next call has not: Summary there too.
    v.dtab = "steps";
    expect([width, tab()]).toEqual([width, "summary"]);
    v.dtab = undefined;
    expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
    expect([width, tab()]).toEqual([width, "timing"]);
    v.dtab = undefined;
    v.calls.set(v.dwant.key, read());
    press(draw(), "th-traj-sum-result", cx);
    expect([width, tab()]).toEqual([width, "result"]);
    v.tsel = calls[1].key;
    expect([width, tab()]).toEqual([width, "result"]);
    v.tsel = v.ledgerRows().find((r) => r.lk === "text").key;
    expect([width, tab()]).toEqual([width, "message"]);
  }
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
  // A read that waits for another call's is a read under way, and a call that runs has no result yet.
  const part = (x) => { const w = body(); return w.slice(w.indexOf(x) + 1, w.indexOf(x) + 2); };
  v.calls.set(v.dwant.key, read({ out: null, lines: 0 }));
  expect(part("Output")).toEqual(["No result yet"]);
  v.dheld = v.dwant.key;
  expect(part("Output")).toEqual(["Reading…"]);
  v.dheld = null;
  v.calls.set(v.dwant.key, read({ st: "seen", out: null, lines: 0 }));
  expect(part("Output")).toEqual(["Could not read this call"]);
  const rows = v.ledgerRows;
  v.ledgerRows = function (...a) { const x = rows.apply(this, a); x.find((r) => r.tool).open = true; return x; };
  expect(part("Output")).toEqual(["No result yet"]);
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

// What the tab says of one call, as data. over: over the call's entry; row: over its list row.
const said = (over = {}, { row = {}, cols = 40, open, held, entry } = {}) => {
  const c = entry === null ? null : read(over);
  const { rows, parts } = summaryOf({ r: { key: "c", lk: "tool", text: "bun test", ...row }, c, steps: [], timing: null, tabs: rowTabs("call", {}), cols, open, held });
  return { rows, input: parts.find((p) => p.tab === "input"), output: parts.find((p) => p.tab === "result"), timing: parts.find((p) => p.tab === "timing") };
};

test("a long line cut short always says so, and the lines left are the text's own, not the detail's folded rows", () => {
  const long = "x".repeat(20000);
  for (let cols = 20; cols <= 160; cols++) {
    const { output, input } = said({ out: long, lines: 1, whole: "y".repeat(9000) }, { cols });
    expect([cols, output.cut, output.left, output.count, output.text.length]).toEqual([cols, true, 0, 1, cols * SUM_OUTPUT]);
    expect([cols, input.cut, input.left, input.text.length]).toEqual([cols, true, 0, cols * SUM_INPUT]);
  }
  // Five lines, the first of 2,000 characters: part of it shows, and four more lines are left.
  const { output } = said({ out: `${"x".repeat(2000)}\nb\nc\nd\ne`, lines: 5 }, { cols: 100 });
  expect([output.left, output.count, output.cut]).toEqual([4, 5, true]);
  // More lines than the read brought: the reader's count goes.
  expect(said({ out: lines(300), lines: 5000 }).output).toMatchObject({ left: 5000 - SUM_OUTPUT, count: 5000 });
});

test("an input of which only the start is held claims no count of lines, and an agent's summary of one says that it is that", () => {
  const { input } = said({ whole: lines(400), wholeLen: 40000 });
  expect([input.left, input.count, input.cut, input.say]).toEqual([null, 0, true, null]);
  expect(said({ whole: null, input: "bun test --all" }).input).toMatchObject({ text: "bun test --all", say: "The summary only" });
  expect(said().input.say).toBe(null);
  // A summary cut at its 400 characters does not know how many lines the input has.
  const cut = said({ whole: null, input: lines(60).slice(0, 400) }).input;
  expect([cut.left, cut.count, cut.say]).toEqual([null, 0, "The summary only"]);
});

test("while the whole input is still being read Summary says that it is reading, not that a summary is all there is", async () => {
  const input = async (over) => { const w = (await pane(0, { entry: read({ whole: null, ...over }) })).body(); return w.slice(w.indexOf("Input") + 1, w.indexOf("Output")); };
  expect(await input({ miss: "due" })).toEqual(["bun test", "Reading…"]);
  expect(await input({ miss: false })).toEqual(["bun test", "The summary only"]);
});

test("what is not there is said for what it is: reading, running, failed to read, interrupted, empty", () => {
  expect(said({}, { entry: null })).toMatchObject({ input: { text: "bun test", say: "Reading…" }, output: { text: null, say: "Reading…" }, timing: { say: "Reading…" } });
  // Its read waits for another call's.
  expect(said({ out: null, whole: null, input: null }, { held: true }).output.say).toBe("Reading…");
  expect(said({ out: null }, { open: true }).output.say).toBe("No result yet");
  expect(said({ st: "err", out: null }).output.say).toBe("Could not read this call");
  const stopped = said({ out: null }, { open: true, row: { lk: "noresult", interrupted: true } });
  expect([stopped.rows[0].value, stopped.output.say]).toEqual(["No result: the turn was interrupted", "No result"]);
  expect(said({ out: "", lines: 0 }).output).toMatchObject({ text: null, say: "No output" });
  expect(said({ whole: "", input: "" }, { row: { text: "" } }).input).toMatchObject({ text: null, say: "No input" });
  expect(said().timing.say).toBe("The list has no times for this call");
});

test("a failed call's result and output are marked, and a subagent's part says its state", () => {
  const bad = said({ err: true }, { row: { failed: true } });
  expect([bad.rows.at(-1).bad, bad.output.bad, bad.input.bad]).toEqual([true, true, false]);
  const good = said();
  expect([good.rows.at(-1).bad, good.output.bad]).toEqual([false, false]);
  const steps = (sub) => summaryOf({ r: { key: "c", lk: "subagent", text: "", sub }, c: null, steps: [], timing: null, tabs: ["steps"], cols: 40 }).parts.at(-1).say;
  expect([steps({ state: "completed", tokens: null }), steps({ state: null })]).toEqual(["Subagent completed", "Open the tab to read what the subagent did"]);
});

test("a background subagent whose end was not recorded has a Result that agrees with the output under it, on Summary and on Timing", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Look into it", ts: at(0) },
    { k: "u", n: "Agent", id: "toolu_0", in: "count the shelf", ts: at(2) }, { k: "x", id: "toolu_0", ts: at(3), f: false }, { k: "r", id: "toolu_0", a: "run_0", st: "async_launched" },
    { k: "t", t: "It runs now." }, { k: "d", ms: 9000, ts: at(9) },
  ]);
  Object.assign(v, { debug: false, width: 960, paneW: 960, rootH: 720, tlistH: 526 });
  v.enterTraj();
  Object.assign(v, { tdetail: true, dtab: "summary" });
  const r = v.ledgerRows().find((x) => x.tool);
  expect([r.lk, r.noResult, r.sub.bg]).toEqual(["subagent", true, true]);
  v.tsel = r.key;
  frame(v, cx);
  const words = (tab) => { v.dtab = tab; return frameTree(v, cx)("th-traj-detail-scroll"); };
  const result = (tab) => { const w = words(tab); return w[w.indexOf("Result") + 1]; };
  // With no output read, there is none to disagree with.
  v.calls.set(v.dwant.key, read({ out: null }));
  expect(result("summary")).toBe("No result");
  v.calls.set(v.dwant.key, read({ out: "The agent was started in the background.", lines: 1 }));
  expect(words("summary")).toContain("The agent was started in the background.");
  expect([result("summary"), result("timing")]).toEqual(["not recorded", "not recorded"]);
});

test("a wider detail shows more of a long line, and a failed output is drawn with the bar in the failed colour", async () => {
  const entry = read({ out: "x".repeat(20000), lines: 1, err: true });
  const text = async (width) => (await pane(1, { width, entry, failed: true })).body().find((x) => x.startsWith("xxx")).length;
  expect(await text(800)).toBeGreaterThan(await text(500));
  // The bar is the one thing Summary fills with that colour over what the pane does on Timing.
  const { v, draw } = await pane(1, { entry, failed: true });
  const fills = () => draw().filter((e) => e[0] === "bg" && e[1] === theme.blocked).length;
  const own = fills();
  v.dtab = "timing";
  expect(own - fills()).toBe(1);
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

// The pane with all seven tabs on its call.
const withSeven = (v) => {
  const real = v.rowTabs;
  v.rowTabs = function (...a) { const x = real.apply(this, a); return x.kind === "call" ? { ...x, tabs: seven, tab: seven.includes(this.dtab) ? this.dtab : "result" } : x; };
};

test("in a short detail with a menu the names have all the room Copy and Viewer leave, and the menu fits in the detail", async () => {
  const { v, cx, draw } = await pane(0, { short: true });
  withSeven(v);
  v.dtab = "result";
  let c = draw();
  const line = c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"));
  expect([has(line, "th-traj-tab-more"), has(line, "th-traj-detail-copy"), has(line, "th-traj-tab-result")]).toEqual([true, true, true]);
  // One part of the line grows: the names. A space before the buttons would take half their room.
  expect(line.filter((e) => e[0] === "flex_1").length).toBe(1);
  // The buttons' room is kept free of names: one name fewer than the same line without them.
  const shown = (l) => seven.filter((k) => has(l, `th-traj-tab-${k}`)).length;
  v.dtab = "timing";
  c = draw();
  expect(shown(line)).toBeLessThan(shown(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))));
  // Lower still: the menu goes up as far as it must.
  v.tlistH = 110;
  const places = () => draw().filter((e) => e[0] === "relative").length;
  const before = places();
  press(c, "th-traj-tab-more", cx);
  // The menu is placed in the detail, which is then the one relative element more.
  expect(places() - before).toBe(1);
  c = draw();
  const menu = c.slice(idx(c, "th-traj-tab-menu"));
  const rest = menu.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-tab-")).length - 1;
  expect(menu.find((e) => e[0] === "top")[1] + rest * 28 + 8).toBeLessThanOrEqual(110);
});

test("Esc closes the menu first and then the detail, and a detail opened again has no menu open", async () => {
  const { v, cx, draw } = await pane();
  withSeven(v);
  press(draw(), "th-traj-tab-more", cx);
  expect(has(draw(), "th-traj-tab-menu")).toBe(true);
  expect(v.ledgerAction("escape", cx)).toBe(true);
  expect([v.detailOpen(), has(draw(), "th-traj-tab-menu")]).toEqual([true, false]);
  press(draw(), "th-traj-tab-more", cx);
  press(draw(), "th-traj-detail-close", cx);
  expect(v.detailOpen()).toBe(false);
  v.toggleDetail(v.tsel);
  // A menu the wider detail has no need of is closed, so the next Esc closes the detail.
  press(draw(), "th-traj-tab-more", cx);
  expect(has(draw(), "th-traj-tab-menu")).toBe(true);
  const { rowTabs: all } = v;
  delete v.rowTabs;
  expect(has(draw(), "th-traj-tab-menu")).toBe(false);
  v.rowTabs = all;
  expect([v.detailOpen(), has(draw(), "th-traj-tab-menu")]).toEqual([true, false]);
  expect(v.ledgerAction("escape", cx)).toBe(true);
  expect(v.detailOpen()).toBe(false);
});

test("the menu opens from its button, a press on a name picks that tab, and a press beside it or a move to another row closes it", async () => {
  const { v, cx, draw, body } = await pane();
  withSeven(v);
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
