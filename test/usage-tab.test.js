// bun test: the Inspector detail's Usage tab in the pane, on the render harness
// (test/render-harness.js): where it shows, what it draws, the keys and clicks that reach it, and
// that the tab picked stays for the next row of the same kind. Made-up sessions only.
import { test, expect } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";
import { MSG_MD, tabMd } from "./thinking-words.js";
import { callView } from "../mods/agent-threads/detail.js";
import { keySheet } from "../mods/agent-threads/ui.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const m = (id, i, cc, cr, o) => ({ k: "m", id, m: "model-a", e: "high", ts: at(1), u: { i, o, cr, cc } });
// The places a detail is drawn in: [name, width, in an Inspector pane, its dock].
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom", 1213, true, "bottom"]];
// Two turns, each a text, a call and a reply, with a count for each of its two responses.
function events({ counts = true } = {}) {
  const ev = [];
  for (let n = 1; n <= 2; n++) {
    const b = n * 100;
    ev.push({ k: "p", o: "human", t: `Prompt ${n}`, ts: at(b) });
    ev.push({ k: "t", t: `Looking at ${n}.`, ts: at(b + 1), id: `msg_${n}a` });
    if (counts) ev.push(m(`msg_${n}a`, n * 100, 10, 1000, 5));
    ev.push({ k: "u", n: "Bash", id: `toolu_${n}`, in: "bun test", ts: at(b + 2) }, { k: "x", id: `toolu_${n}`, ts: at(b + 3), f: false });
    ev.push({ k: "t", t: `Done with ${n}.`, ts: at(b + 4), a: 1, id: `msg_${n}b` });
    if (counts) ev.push(m(`msg_${n}b`, n * 100, 20, 2000, 7));
    ev.push({ k: "s", ts: at(b + 5) }, { k: "d", ms: 5000, ts: at(b + 5) });
  }
  return ev;
}
async function pane([, w, trajPane, dock] = PLACES[1], opts = {}) {
  const { v, cx } = await scripted(events(opts));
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
  const rows = () => v.ledgerRows();
  // Select the row of turn n that is a heading ("head") or of this kind.
  const sel = (n, what) => {
    const r = rows().find((x) => x.turn?.n === n && (what === "head" ? x.kind === "trh" : x.kind === "tr" && x.lk === what));
    v.tsel = r.key;
    return frame(v, cx);
  };
  return { v, cx, rows, sel };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));
const tabs = (c) => (has(c, "th-traj-tabs") ? words(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))) : null);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
const USAGE_2 = [
  "This turn", "New input", "400", "Cache write", "30", "Cache read", "3,000", "Output", "12", "Total", "442",
  "From cache", "87.4% of the prompt", "Model", "model-a · high", "Responses", "2 model responses", "Context", "2,220 tokens at the end of the turn",
  "Total is new input, cache writes and output. Cache reads are not in it.",
  "Session so far", "New input", "600", "Cache write", "60", "Cache read", "6,000", "Output", "24", "Total", "684",
  "From cache", "90% of the prompt", "Responses", "4 model responses", "Summed over turns 1 to 2.",
];

test("a turn's heading has the tabs Turn, Usage and Timing in every place its detail is drawn, opens on Turn, and ] shows its tokens by kind", async () => {
  for (const p of PLACES) {
    const { v, cx, sel } = await pane(p);
    let c = sel(2, "head");
    expect([p[0], tabs(c)]).toEqual([p[0], ["Turn", "Usage", "Timing"]]);
    // Turn is the detail as it was: the turn's fields.
    expect([p[0], body(c).slice(0, 4)]).toEqual([p[0], ["Started", body(c)[1], "Calls", "1"]]);
    expect(v.trajReport().tabs).toMatchObject({ kind: "turn", list: ["turn", "usage", "timing"], tab: "turn", sheet: null });
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    c = frame(v, cx);
    // The detail's body from its first word (under the list, the pane's header and foot come after it).
    expect([p[0], body(c).slice(0, USAGE_2.length)]).toEqual([p[0], USAGE_2]);
    expect(v.trajReport().tabs).toMatchObject({ kind: "turn", tab: "usage", sheet: { none: null } });
    // Round the end, and back the other way.
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    expect(v.trajReport().tabs.tab).toBe("timing");
    expect(v.ledgerAction("ltabNext", cx)).toBe(true);
    expect(v.trajReport().tabs.tab).toBe("turn");
    expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
    expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
    expect(v.trajReport().tabs.tab).toBe("usage");
  }
});

test("a press on a tab shows it, and the tab picked stays for the next heading, apart from a text's and a call's", async () => {
  const { v, cx, sel } = await pane();
  let c = sel(1, "head");
  press(c, "th-traj-tab-usage", cx);
  c = frame(v, cx);
  expect(body(c)[2]).toBe("200");
  // The next heading opens on Usage too.
  c = sel(2, "head");
  expect(body(c)[2]).toBe("400");
  // A text the model wrote has its own pick: it opens on Message, with the row's fields and words.
  c = sel(2, "text");
  expect(tabs(c)).toEqual(["Message", "Usage", "Thinking"]);
  expect(tabMd(c, MSG_MD)).toEqual(["Looking at 2.  "]);
  expect(v.trajReport().tabs).toMatchObject({ kind: "model", list: ["message", "usage", "thinking"], tab: "message" });
  press(c, "th-traj-tab-usage", cx);
  c = frame(v, cx);
  expect(body(c).slice(0, 13)).toEqual(["This response", "New input", "200", "Cache write", "10", "Cache read", "1,000", "Output", "5", "Total", "215", "Context", "1,210 tokens in this response's prompt"]);
  expect(body(c)).toContain("Turn 2");
  // The reply is the same kind of row: it opens on Usage, with its own response's numbers.
  c = sel(2, "reply");
  expect(body(c).slice(0, 5)).toEqual(["This response", "New input", "200", "Cache write", "20"]);
  // A call keeps the tab calls open on, and has no Usage tab.
  c = sel(2, "tool");
  v.calls.set(v.dwant.key, { st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: "ok", lines: 1, err: false, view: callView({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: "ok", lines: 1 }, true) });
  c = frame(v, cx);
  expect(tabs(c)).toEqual(["Summary", "Input", "Output 1", "Timing"]);
  expect(v.trajReport().call.tab).toBe("result");
  expect(v.trajReport().tabs).toMatchObject({ kind: "call", list: ["summary", "input", "result", "timing"], tab: "result", sheet: null });
  // [ and ] on the call go round its own tabs, and leave the other kinds' picks alone.
  expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
  expect([v.dtab, v.dtabs]).toEqual(["input", { turn: "usage", model: "usage" }]);
  expect(v.ledgerAction("ltabNext", cx)).toBe(true);
  expect(v.dtab).toBe("result");
  // And the heading still has its pick.
  c = sel(1, "head");
  expect(body(c)[2]).toBe("200");
});

test("a prompt's row has no tabs, and [ and ] do nothing there", async () => {
  const { v, cx, sel } = await pane();
  const c = sel(1, "you");
  expect(tabs(c)).toBe(null);
  expect(v.trajReport().tabs).toMatchObject({ kind: null, list: [], tab: null });
  expect(v.ledgerAction("ltabNext", cx)).toBe(false);
  expect(v.detailHasTabs()).toBe(false);
});

test("a session with no token counts has no Usage tab: a heading opens on Turn beside Timing, and a text on Message", async () => {
  const { v, sel } = await pane(PLACES[1], { counts: false });
  // A pick made in a session that had counts does not show a tab this session lacks.
  v.dtabs = { turn: "usage", model: "usage" };
  let c = sel(2, "head");
  expect(tabs(c)).toEqual(["Turn", "Timing"]);
  expect(body(c).slice(0, 1)).toEqual(["Started"]);
  expect(v.trajReport().tabs).toMatchObject({ kind: "turn", list: ["turn", "timing"], tab: "turn" });
  c = sel(2, "text");
  expect(tabs(c)).toEqual(["Message", "Thinking"]);
  expect(v.trajReport().tabs).toMatchObject({ kind: "model", list: ["message", "thinking"], tab: "message" });
  expect(tabMd(c, MSG_MD)).toEqual(["Looking at 2.  "]);
});

test("in a detail 300 px wide the numbers are in a column of their own, at its right, in the pane's monospace font", async () => {
  const { v, cx, sel } = await pane(PLACES[1]);
  sel(2, "head");
  v.dtabs = { turn: "usage" };
  const c = frame(v, cx);
  const row = c.slice(idx(c, "th-traj-sheet-row-0-0"), idx(c, "th-traj-sheet-row-0-1"));
  // 300 px less the padding: the lines are 276 px, the label 96 and the number's column 96.
  expect(row.filter((e) => e[0] === "w").map((e) => e[1])).toEqual([276, 96, 96]);
  expect(row.some((e) => e[0] === "justify_end")).toBe(true);
  expect(row.some((e) => e[0] === "font_family")).toBe(true);
  // A line of words is not: its value takes the rest of the line.
  const model = c.slice(idx(c, "th-traj-sheet-row-0-6"), idx(c, "th-traj-sheet-row-0-7"));
  expect([words(model), model.some((e) => e[0] === "justify_end")]).toEqual([["Model", "model-a · high"], false]);
});

test("the sheet is made once and kept until the session moves", async () => {
  const { v, cx, sel } = await pane();
  v.dtabs = { turn: "usage" };
  sel(2, "head");
  const one = v.dsheet.sheet;
  frame(v, cx);
  expect(v.dsheet.sheet).toBe(one);
  // A count that grew in place (a response still arriving): the session's version moved, so
  // the next draw has it.
  v.sessions[0].turns[1].usage.msg_2b = { i: 800, o: 7, cr: 2000, cc: 20 };
  v.sessions[0].turns[1].usageLast = "msg_2b";
  v.sessions[0].version = (v.sessions[0].version ?? 0) + 1;
  let c = frame(v, cx);
  const two = v.dsheet.sheet;
  expect(two).not.toBe(one);
  expect(body(c)[2]).toBe("1,000");
  // Another count for the turn, with no version to say so: the count of counts does.
  v.sessions[0].turns[1].usage.msg_2c = { i: 1000, o: 1, cr: 0, cc: 0 };
  v.sessions[0].turns[1].usageLast = "msg_2c";
  c = frame(v, cx);
  expect(v.dsheet.sheet).not.toBe(two);
  expect(body(c)[2]).toBe("2,000");
});

test("the key sheet names [ and ] wherever the detail shows a row with tabs", async () => {
  const line = (g) => g.find(([name]) => name === "Inspector")[1].find(([keys]) => keys[0] === "[")?.[1] ?? null;
  expect(line(keySheet("q", { ledger: true, tabs: true }))).toBe("The detail's previous or next tab");
  expect(line(keySheet("q", { ledger: true, call: "tabs" }))).toBe("The detail's previous or next tab");
  expect(line(keySheet("q", { ledger: true, call: true }))).toBe(null);
  const { v, sel } = await pane();
  sel(2, "head");
  expect(v.detailHasTabs()).toBe(true);
  sel(2, "you");
  expect(v.detailHasTabs()).toBe(false);
  v.tdetail = false;
  sel(2, "head");
  expect(v.detailHasTabs()).toBe(false);
});
