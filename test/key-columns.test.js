// bun test: the key sheet (?) in two columns (#143). In one column it is taller than a 1150 px
// window, so a pane wide enough stands its groups in two; a narrower pane draws what it always
// drew.
import { test, expect } from "bun:test";
import { keyColumnH, keyColumns, keySheet, modKeys } from "../mods/agent-threads/ui.js";
import { el, fixture, frame, frameTree, H, pane, setup, stubHas, theme } from "./render-harness.js";

setup();

const HERDR = modKeys(null, { name: "agent-threads", mac: false });
// A made-up sheet: groups A, B, C... with this many one-word rows each.
const made = (...rows) => rows.map((n, i) => [String.fromCharCode(65 + i), Array.from({ length: n }, (_, k) => [["x"], `row ${k}`])]);
const names = (cols) => cols.map((c) => c.map(([g]) => g).join(""));
// Every way to cut the groups in two, by the height of its taller column.
const cuts = (groups, w) => groups.slice(1).map((_, i) => Math.max(keyColumnH(groups.slice(0, i + 1), w), keyColumnH(groups.slice(i + 1), w)));
const wordsOf = (groups) => groups.flatMap(([g, items]) => [g, ...items.flatMap(([keys, what]) => [...keys, what])]);

async function sheet(paneW, rootH = 1400) {
  const { v, cx } = await pane(fixture("--only", "2"));
  v.width = paneW - 28; v.paneW = paneW; v.rootH = rootH;
  v.action("keys", cx);
  return { v, cx };
}

test("the cut keeps whole groups in reading order, and makes the taller column shortest", () => {
  expect(names(keyColumns(made(3, 3)))).toEqual(["A", "B"]);
  expect(names(keyColumns(made(10, 1, 1, 1)))).toEqual(["A", "BCD"]);
  expect(names(keyColumns(made(1, 1, 1, 10)))).toEqual(["ABC", "D"]);
  // Two cuts as good as each other: the left column is the taller.
  expect(names(keyColumns(made(4, 4, 4)))).toEqual(["AB", "C"]);
  // A new group moves the cut by itself.
  expect(names(keyColumns(made(6, 4, 4)))).toEqual(["A", "BC"]);
  expect(names(keyColumns(made(6, 4, 4, 6)))).toEqual(["AB", "CD"]);
  // Rows whose words wrap count for the lines they take.
  const wordy = [["A", [[["x"], "w".repeat(200)]]], ...made(0, 2, 2).slice(1)];
  expect(names(keyColumns(wordy))).toEqual(["AB", "C"]);
  expect(names(keyColumns(wordy, 214))).toEqual(["A", "BC"]);
  // Nothing to cut.
  expect(names(keyColumns(made(5)))).toEqual(["A"]);
  expect(keyColumns([])).toEqual([[]]);
});

test("every sheet the mod draws: no group lost, moved or cut in two, and no cut has a shorter taller column", () => {
  const sheets = [];
  for (const herdr of [null, HERDR]) for (const quote of ["q", "p", "n"]) {
    sheets.push(keySheet(quote, { herdr }), keySheet(quote, { outline: false, herdr }));
    for (const call of [false, true, "tabs"]) for (const bottom of [false, true]) sheets.push(keySheet(quote, { ledger: true, call, bottom, timeline: true, herdr }));
  }
  for (const groups of sheets) for (const w of [214, 330, 500]) {
    const cols = keyColumns(groups, w);
    expect(cols.length).toBe(2);
    expect(cols.flat()).toEqual(groups);
    expect(Math.max(...cols.map((c) => keyColumnH(c, w)))).toBe(Math.min(...cuts(groups, w)));
  }
});

test("a pane 780 px wide or more draws two columns, read down the left and then the right, about 60% as tall", async () => {
  for (const paneW of [780, 1000, 1600]) {
    const { v, cx } = await sheet(paneW);
    const at = frameTree(v, cx);
    const left = at("th-keys-col-0");
    const right = at("th-keys-col-1");
    const groups = keySheet("q", { herdr: v.modKeys ?? v.readModKeys() });
    expect(groups.at(-1)[0]).toBe("From anywhere in Herdr");
    // Each column is whole groups, and the two together are every group in its order.
    const cut = groups.findIndex(([g]) => g === "Image viewer");
    expect(left).toEqual(wordsOf(groups.slice(0, cut)));
    expect(right).toEqual(wordsOf(groups.slice(cut)));
    expect(at("th-keys-list")).toEqual(wordsOf(groups));
    // The keys keep the wide key column, and the card is as tall as its taller column.
    expect(frame(v, cx)).toContainEqual(["w", 128]);
    const two = v.keySheetH(groups);
    v.paneW = 779;
    const one = v.keySheetH(groups);
    expect(one).toBe(36 + 20 + 7 * 22 + 39 * 25 + 6 * 12 + 8);
    expect(two / one).toBeGreaterThan(0.5);
    expect(two / one).toBeLessThan(0.65);
  }
});

test("a pane under 780 px draws the one column it drew before", async () => {
  // The list as it was drawn before the sheet had columns, on the same recorder.
  const was = (v, groups, col) => {
    const row = ([keys, what]) => el().gap(8).items_start().min_w(0)
      .child(el().flex_none().w(col).gap(3).flex_wrap().children(keys.map((k) => v.kbd(theme, k))))
      .child(el().flex_1().min_w(0).text_size(12).text_color(theme.foreground).child(what));
    return el().id("th-keys-list").flex_1().min_h(0).overflow_y_scrollbar().pr(12).pl(12).py(10).gap(12)
      .children(groups.map(([group, items]) => el().gap(6)
        .child(el().text_size(11).font_semibold().text_color(theme.muted).child(group))
        .children(items.map(row))));
  };
  // An element is a function here, so a call is told by its name, its words and numbers, and how many children it was given.
  const plain = (a) => (typeof a === "function" ? "el" : Array.isArray(a) ? a.length : a);
  const drawn = (fn) => { H.rec = []; fn(); const c = H.rec; H.rec = null; return c.map((e) => e.map(plain)); };
  for (const [paneW, col] of [[779, 128], [700, 128], [520, 128], [519, 92], [360, 92]]) {
    const { v } = await sheet(paneW);
    const groups = keySheet("q", { herdr: v.modKeys ?? v.readModKeys() });
    const now = drawn(() => v.keySheetView(theme));
    const before = drawn(() => was(v, groups, col));
    const at = now.findIndex((e) => e[0] === "id" && e[1] === "th-keys-list");
    expect([paneW, now.slice(at, at + before.length)]).toEqual([paneW, before]);
    expect(now.some((e) => e[0] === "id" && String(e[1]).startsWith("th-keys-col-"))).toBe(false);
  }
});

test("two columns fit whole in a 1150 px window, and in a shorter one scroll as one with the bar shown", async () => {
  stubHas.add("mode");
  try {
    // A 1150 px window leaves the list about 1032 px (measured for #170).
    let { v, cx } = await sheet(780, 1032);
    let c = frame(v, cx);
    expect(c.some((e) => e[0] === "mode")).toBe(false);
    expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(true);
    ({ v, cx } = await sheet(780, 600));
    c = frame(v, cx);
    expect(c).toContainEqual(["mode", "always"]);
    // One area scrolls: the one that holds both columns.
    expect(c.filter((e) => e[0] === "overflow_y_scroll").length).toBe(1);
    expect(frameTree(v, cx)("th-keys-list")).toEqual([...frameTree(v, cx)("th-keys-col-0"), ...frameTree(v, cx)("th-keys-col-1")]);
    // The one column at the same height, for the difference.
    ({ v, cx } = await sheet(779, 1032));
    expect(frame(v, cx)).toContainEqual(["mode", "always"]);
  } finally {
    stubHas.delete("mode");
  }
});

test("the Inspector's sheet and the Pinned column's stand in two columns too", async () => {
  const { v, cx } = await sheet(900);
  v.traj = true;
  const at = frameTree(v, cx);
  expect(at("th-keys-col-0")?.[0]).toBe("Inspector");
  expect(at("th-keys-col-1")?.[0]).toBe("Pane");
  v.traj = false; v.pinnedPane = true;
  const col = frameTree(v, cx);
  expect(col("th-keys-col-0")?.[0]).toBe("List");
  expect(col("th-keys-list")).not.toContain("Outline: one row per turn");
  expect(col("th-keys-list")).toContain("Fit the pane to its column");
});

test("a column's width and the card's height at 780 px, to the pixel, and how the columns are drawn", async () => {
  const { v, cx } = await sheet(780);
  const groups = keySheet("q", { herdr: v.modKeys ?? v.readModKeys() });
  expect(v.keySheetTextW()).toBe(214);
  // The taller column is the left one: five groups and their rows, and the lines that wrap.
  const [left, right] = v.keySheetCols(groups);
  const lines = (c) => c.reduce((n, [, items]) => n + items.reduce((k, [, what]) => k + Math.ceil(what.length / 34) - 1, 0), 0);
  const tall = (c) => c.length * 22 + c.reduce((n, [, i]) => n + i.length, 0) * 25 + (c.length - 1) * 12 + lines(c) * 19;
  expect(lines(left) + lines(right)).toBeGreaterThan(0);
  expect(v.keySheetH(groups)).toBe(36 + 20 + 8 + Math.max(tall(left), tall(right)));
  // Equal columns with their tops level, a gutter between them, and each group apart from the next.
  const c = frame(v, cx);
  const row = c.findIndex((e) => e[0] === "gap" && e[1] === 24);
  expect(c.slice(row - 3, row).map((e) => e[0])).toEqual(["flex_none", "w_full", "items_start"]);
  for (const id of ["th-keys-col-0", "th-keys-col-1"]) {
    const at = c.findIndex((e) => e[0] === "id" && e[1] === id);
    expect(c.slice(at + 1, at + 4)).toEqual([["flex_1"], ["min_w", 0], ["gap", 12]]);
  }
});

// The lines a text takes in w px, broken between words, at ch px a character.
function wrap(text, w, ch) {
  let n = 1;
  let x = 0;
  for (const word of text.split(" ")) {
    const l = word.length * ch;
    if (x && x + ch + l > w) { n++; x = l; } else x += (x ? ch : 0) + l;
  }
  return n;
}

test("no last key is cut off: the card is as tall as its columns' lines, also with a wider interface font of the person's own", async () => {
  const { v } = await sheet(780, 5000);
  const groups = keySheet("q", { herdr: v.modKeys ?? v.readModKeys() });
  const own = H.herdrSettings;
  const real = (c, w, ch) => c.reduce((h, [, items]) => h + 22 + items.reduce((k, [, what]) => k + 25 + (wrap(what, w, ch) - 1) * 19, 0), 0) + (c.length - 1) * 12;
  try {
    // About 5.3 px a character in Herdr's own font, 7.2 px in one of equal widths.
    for (const [font, ch] of [[undefined, 5.3], ["Geist", 5.3], ["Some Mono", 7.2]]) {
      H.herdrSettings = { ...own, ui_font: font };
      for (let paneW = 780; paneW < 1300; paneW++) {
        v.paneW = paneW;
        const tall = 36 + 20 + 8 + Math.max(...v.keySheetCols(groups).map((c) => real(c, v.keySheetTextW(), ch)));
        expect([font, paneW, v.keySheetH(groups) >= tall]).toEqual([font, paneW, true]);
      }
    }
  } finally { H.herdrSettings = own; }
});

test("the wider count is for an interface font of the person's own only, by either name, and cuts the columns by it", async () => {
  const { v } = await sheet(780, 5000);
  const groups = keySheet("q", { herdr: v.modKeys ?? v.readModKeys() });
  const own = H.herdrSettings;
  try {
    const at = (s) => { H.herdrSettings = { ...own, ...s }; return [v.keySheetH(groups), names(v.keySheetCols(groups))]; };
    const usual = at({});
    expect([at({ ui_font: "Geist" }), at({ ui_font: "" }), at({ ui_font_family: "Geist" })]).toEqual([usual, usual, usual]);
    const wide = at({ ui_font: "Some Mono" });
    expect(wide[0]).toBeGreaterThan(usual[0]);
    expect(at({ ui_font_family: "Some Mono" })).toEqual(wide);
    // The cut whose taller column is shortest at the count the card's height uses.
    const sheets = [groups, ...[null, HERDR].flatMap((herdr) => [keySheet("q", { herdr }), keySheet("q", { outline: false, herdr }), ...[false, true, "tabs"].map((call) => keySheet("q", { ledger: true, call, timeline: true, herdr }))])];
    for (const [i, g] of sheets.entries()) for (let paneW = 780; paneW < 1100; paneW += 4) {
      v.paneW = paneW;
      expect([i, paneW, v.keySheetH(g)]).toEqual([i, paneW, 36 + 20 + 8 + Math.min(...cuts(g, v.keySheetTextW() * (6.2 / 8.2)))]);
    }
  } finally { H.herdrSettings = own; }
});
