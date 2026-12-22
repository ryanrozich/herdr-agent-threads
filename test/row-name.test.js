// bun test: a call's Inspector row cuts a tool name the row has no room for (issue 384), so the
// name stays inside the row and its time keeps its column: the name's fit (detail.js rowTool) and
// the row as drawn (render harness). Made-up calls only.
import { test, expect } from "bun:test";
import { frameTree, scripted, setup, tooltips } from "./render-harness.js";
import * as detail from "../mods/agent-threads/detail.js";
import * as ledger from "../mods/agent-threads/ledger.js";

setup();

const tool = (...a) => detail.rowTool?.(...a) ?? null;
const LONG = "mcp__acme_tracker__list_open_issues";

test("A tool's name shows whole where the row has the columns, and is cut to them where it has not", () => {
  // 300 px with no start and no bar: 196 px for the name, its gap and the words, 26 columns.
  expect(tool(LONG, 300, {})).toBe("mcp__acme_tracker__list_o…");
  expect([...tool(LONG, 300, {})].length).toBe(26);
  // 420 px with the start: 36 columns, so the 35 characters fit.
  expect(tool(LONG, 420, { start: true })).toBe(LONG);
  // One column fewer than the name needs cuts it.
  expect(tool("x".repeat(37), 420, { start: true })).toBe(`${"x".repeat(35)}…`);
  // The state after the words takes its room first.
  expect(tool(LONG, 420, { start: true }, "failed")).toBe("mcp__acme_tracker__list_open…");
  // Short names are as they were, at every width down to the compact row's.
  for (const w of [200, 300, 600, 1000]) expect([tool("Bash", w, {}), tool("Read", w, {})]).toEqual(["Bash", "Read"]);
  // No room at all keeps one column, and a width not known the whole name.
  expect(tool(LONG, 100, {})).toBe("…");
  expect(tool(LONG, Number.NaN, {})).toBe(LONG);
  expect(tool(null, 300, {})).toBe("");
  // Characters, not UTF-16 units: an emoji is one column's worth of the cut.
  expect(tool(`${"\u{1F600}".repeat(30)}`, 300, {})).toBe(`${"\u{1F600}".repeat(25)}…`);
});

test("The words after a cut name have the columns the cut name leaves", () => {
  const cols = { start: true };
  const name = tool("x".repeat(60), 420, cols);
  expect(detail.rowCols(420, cols, name)).toBe(0);
  // A name that fits leaves the words what they had.
  expect(detail.rowCols(420, cols, tool("Edit", 420, cols))).toBe(detail.rowCols(420, cols, "Edit"));
});

async function drawn(n, w, input = "state:open") {
  const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "What is open?", ts: at(0) }, { k: "u", n, id: "toolu_1", in: input, ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(2), f: false, o: "3 issues" }, { k: "t", t: "Three." }, { k: "d", ms: 9000, ts: at(9) }]);
  v.debug = false;
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.rootH = 720;
  const row = v.ledgerRows().find((r) => r.tool);
  return { words: frameTree(v, cx)(row.key), tips: tooltips(v, cx) };
}

test("A narrow Inspector's row cuts a long tool name, keeps its time and says the whole name in its tooltip", async () => {
  const { words, tips } = await drawn(LONG, 300);
  expect(words).toContain("mcp__acme_tracker__list_o…");
  expect(words).not.toContain(LONG);
  // The duration is still the row's last word.
  expect(words.at(-1)).toBe("1s");
  expect(tips).toContain(LONG);
});

test("A row with room shows the long name whole, with no tooltip for it", async () => {
  const { words, tips } = await drawn(LONG, 600);
  expect(words).toContain(LONG);
  expect(tips).not.toContain(LONG);
});

test("A short name's row is as it was, with no tooltip", async () => {
  const { words, tips } = await drawn("Read", 300, "src/cart/totals.ts");
  expect(words.slice(0, 2)).toEqual(["Read", "src/cart/totals.ts"]);
  expect(tips).not.toContain("Read");
});

// From 900 px the row's mark is the kind's word, 67 px in place of the 16 px square, so the name
// has 51 px less. The name is cut by the room that is left, and never runs under the next cell.
test("At 900 px, where the mark is the kind's word, a 50 character tool name is cut to the room the word leaves", async () => {
  const name = `mcp__acme_tracker__${"list_open_issues_by_label_x".padEnd(31, "y")}`;
  expect([...name].length).toBe(50);
  const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "What is open?", ts: at(0) }, { k: "u", n: name, id: "toolu_1", in: "state:open", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(2), f: false, o: "3 issues" }, { k: "t", t: "Three." }, { k: "d", ms: 9000, ts: at(9) }]);
  v.debug = false;
  for (const w of [900, 960, 1000]) {
    v.width = w;
    v.paneW = w;
    v.enterTraj();
    v.rootH = 720;
    const row = v.ledgerRows().find((r) => r.tool);
    const words = frameTree(v, cx)(row.key);
    const listW = v.trajShape().listW;
    const mark = ledger.rowMark(v.pw());
    expect([w, mark.form]).toEqual([w, "word"]);
    const cols = { ...ledger.ledgerCols(listW), markW: mark.w };
    const room = detail.rowCols(listW, cols, "", "", "");
    const shown = words.find((x) => typeof x === "string" && x.startsWith("mcp__acme"));
    // The name drawn is never wider than the room, and is cut exactly where the room is under 50.
    expect([w, [...shown].length <= room, shown !== name]).toEqual([w, true, room < 50]);
    // At 900 px the room is under 50 columns, though it would hold the name with the square mark.
    if (w === 900) expect([room < 50, detail.rowCols(listW, { ...cols, markW: 16 }, "", "", "") >= 50, shown.endsWith("…")]).toEqual([true, true, true]);
    // With the 16 px square the same row would have had 51 px, 7 columns, more.
    expect(detail.rowCols(listW, { ...cols, markW: 16 }, "", "", "") - room).toBe(7);
    expect(words.at(-1)).toBe("1s");
  }
});
