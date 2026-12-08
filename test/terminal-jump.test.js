// bun test: t (and the palette's "Show the selected turn in the terminal") focuses the terminal
// and moves its view to the turn's prompt, on Herdr 0.1.19 and later (terminalRows, at most
// 128 rows a call; panes()[i].scroll; terminal.scroll {lines}). The search is bounded and
// sliced. The newest turn and an older Herdr are the plain focus; whatever else keeps the
// terminal where it is (the alternate screen, a prompt the history no longer holds, a message
// another agent sent) says why. The rows under "as Claude Code 2.1.336 draws" are the shapes
// read from that program in a real Herdr 0.1.20, with made-up text.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setup, pane, fixture, keyEv, H, draw, withoutRows } from "./render-harness.js";
import {
  needleOf, rowShows, rowText, rowCells, typed, laterRepeats, hiddenRepeat, newSearch, searchSlice, rowReader, scrollOf, linesTo, jumpTold, TOLD_MS, ROWS_PER_READ, MAX_READS,
} from "../mods/agent-threads/termjump.js";

setup();

const COLS = 80;
const row = (text, cols = COLS) => ({ cells: [...text.padEnd(cols, " ")].map((ch) => ({ text: ch === " " ? "" : ch, wide: false })), wrapped: false });
// A terminal's history as lines of text, read the way Herdr's terminalRows reads it.
function screen(lines, { cols = COLS } = {}) {
  const calls = [];
  const read = (from, count) => {
    calls.push([from, count]);
    if (!Number.isInteger(from) || !Number.isInteger(count) || from < 0 || count < 0) throw new Error("from and count must be nonnegative whole numbers");
    return { total: lines.length, rows: lines.slice(from, from + Math.min(count, ROWS_PER_READ)).map((l) => row(l, cols)) };
  };
  return { read, calls, lines };
}
const filler = (n, tag = "out") => Array.from({ length: n }, (_, i) => `  ${tag} line ${i}`);

test("the needle is the start of the prompt's first line, cut between words to fit a row", () => {
  expect(needleOf("fix the failing test", 80)).toEqual({ text: "fix the failing test", whole: true });
  expect(needleOf("\n\n  yes  \nmore", 80)).toEqual({ text: "yes", whole: true });
  const long = "please look at the checkout flow and tell me why the total is wrong on the last step";
  const n = needleOf(long, 80);
  expect(n.whole).toBe(false);
  expect(long.startsWith(n.text)).toBe(true);
  expect(n.text.length).toBeLessThanOrEqual(48);
  expect(long[n.text.length]).toBe(" ");
  // A narrow terminal holds less of it on the first row.
  expect(needleOf(long, 30).text.length).toBeLessThanOrEqual(22);
  // A quote's own mark is not part of what is looked for.
  expect(needleOf("> the reply said this\n\nand my comment", 80).text).toBe("the reply said this");
  expect(needleOf("   \n", 80)).toBe(null);
  expect(needleOf(null, 80)).toBe(null);
});

test("a row shows a prompt after the program's mark; a short prompt must be the whole row", () => {
  const long = needleOf("fix the failing test in checkout", 80);
  expect(rowShows("> fix the failing test in checkout", long)).toBe(true);
  // The needle is the prompt's whole line, so a row that says more is another prompt, or a reply.
  expect(rowShows("❯ fix the failing test in checkout and more", long)).toBe(false);
  expect(rowShows("  fix the failing test in checkout once the build is green", long)).toBe(false);
  expect(rowShows("      continue;", needleOf("continue", 80))).toBe(false);
  expect(rowShows("> continue", needleOf("continue", 80))).toBe(true);
  // A prompt longer than a row: the row holds its start and goes on.
  const cut = needleOf("please look at the checkout flow and tell me why the total is wrong on the last step", 80);
  expect(cut.whole).toBe(false);
  expect(rowShows("> please look at the checkout flow and tell me why the total is wrong on", cut)).toBe(true);
  expect(rowShows("│ > fix the failing test in checkout        │", long)).toBe(true);
  expect(rowShows("  fix the failing test in checkout", long)).toBe(true);
  expect(rowShows("● I will fix the failing test in checkout", long)).toBe(false);
  const short = needleOf("yes", 80);
  expect(rowShows("> yes", short)).toBe(true);
  expect(rowShows("│ > yes      │", short)).toBe(true);
  expect(rowShows("yes", short)).toBe(false);
  expect(rowShows("> yes please", short)).toBe(false);
  expect(rowShows("● yes", short)).toBe(false);
  expect(rowText(row("> hi", 6))).toBe("> hi  ");
});

test("the search goes back from the newest row, 128 rows a call, and passes over later repeats", () => {
  const lines = [...filler(300), "> run the tests again", ...filler(200), "> run the tests again", ...filler(150)];
  const first = 300;
  const second = 501;
  const needle = needleOf("run the tests again", COLS);
  let sc = screen(lines);
  let s = searchSlice(newSearch(needle, 0, lines.length), sc.read);
  expect([s.done, s.row]).toEqual([true, second]);
  expect(sc.calls.every(([, count]) => count <= ROWS_PER_READ)).toBe(true);
  expect(sc.calls[0]).toEqual([lines.length - ROWS_PER_READ, ROWS_PER_READ]);
  // The older of the two: one later turn says the same.
  sc = screen(lines);
  s = searchSlice(newSearch(needle, 1, lines.length), sc.read);
  expect(s.row).toBe(first);
  // No such row: every row is read once, then it stops.
  sc = screen(filler(300));
  s = searchSlice(newSearch(needle, 0, 300), sc.read);
  expect([s.done, s.row, s.why]).toEqual([true, null, "none"]);
  expect(sc.calls).toEqual([[172, 128], [44, 128], [0, 44]]);
});

test("the search stops at its bound of reads, and at a terminal with no view", () => {
  const lines = ["> the very first prompt of the day", ...filler(MAX_READS * ROWS_PER_READ + 500)];
  const sc = screen(lines);
  const s = searchSlice(newSearch(needleOf("the very first prompt of the day", COLS), 0, lines.length), sc.read);
  expect([s.done, s.row, s.why]).toEqual([true, null, "bound"]);
  expect(sc.calls.length).toBe(MAX_READS);
  const gone = searchSlice(newSearch(needleOf("anything at all here", COLS), 0, 500), () => null);
  expect([gone.done, gone.row, gone.why, gone.reads]).toEqual([true, null, "view", 1]);
  const threw = searchSlice(newSearch(needleOf("anything at all here", COLS), 0, 500), () => { throw new Error("no"); });
  expect([threw.done, threw.why]).toEqual([true, "view"]);
});

test("a slice gives up its turn when its time is spent and the next one goes on from there", () => {
  const lines = ["> start the migration now", ...filler(600)];
  const sc = screen(lines);
  const s = newSearch(needleOf("start the migration now", COLS), 0, lines.length);
  let slices = 0;
  while (!s.done && slices < 50) { searchSlice(s, sc.read, () => true); slices++; }
  expect(s.row).toBe(0);
  expect(slices).toBe(5);
  // Each slice after the first reads again the 8 rows the last one stopped at, then goes on.
  expect(sc.calls).toEqual([[473, 128], [473, 8], [345, 128], [345, 8], [217, 128], [217, 8], [89, 128], [89, 8], [0, 89]]);
  expect(s.reads).toBe(sc.calls.length);
});

test("a history that moved between two slices ends the search, and no newer copy is taken", () => {
  // A full history: the same prompt three times, and 100 old rows drop out as 100 new ones
  // come in between the first slice and the second, so every row's number moves down by 100.
  const text = "> run it again";
  let lines = [...filler(300), text, ...filler(200, "a"), text, ...filler(100, "b"), text, ...filler(20, "c")];
  const s = newSearch(needleOf("run it again", COLS), 2, lines.length);
  const read = (from, count) => screen(lines).read(from, count);
  searchSlice(s, read, () => true);
  expect(s.done).toBe(false);
  lines = [...lines.slice(100), ...filler(100, "new")];
  while (!s.done) searchSlice(s, read, () => true);
  expect([s.row, s.why]).toEqual([null, "moved"]);
  // A history that did not move is searched to the oldest copy.
  const still = newSearch(needleOf("run it again", COLS), 2, lines.length);
  while (!still.done) searchSlice(still, read, () => true);
  expect(still.row).toBe(lines.indexOf(text));
});

test("a slice does not stop on rows that all read the same, which could not show a move", () => {
  // Two copies of one prompt in a history of blank rows. A slice whose time is up after the
  // first call would keep 8 blank rows, and blank rows read the same after any move: with 128
  // old rows gone and 128 blank ones come in, the search went on to the newer copy.
  const text = "> run it again";
  const lines = [...Array(20).fill(""), text, ...Array(279).fill(""), text, ...Array(99).fill("")];
  const sc = screen(lines);
  const s = newSearch(needleOf("run it again", COLS), 1, lines.length);
  searchSlice(s, sc.read, () => true);
  expect([s.done, s.row, s.anchor]).toEqual([true, 20, null]);
  expect(sc.calls).toEqual([[272, 128], [144, 128], [16, 128]]);
  // It reads on for 8 more calls at most; then it stops where it is.
  const blank = Array(5000).fill("");
  const sb = screen(blank);
  const b = newSearch(needleOf("run it again", COLS), 0, blank.length);
  searchSlice(b, sb.read, () => true);
  expect([b.done, sb.calls.length, b.anchor?.length]).toEqual([false, 9, 8]);
  // Rows that differ stop it at once, as before.
  const mixed = [...filler(600)];
  const sm = screen(mixed);
  const m = newSearch(needleOf("run it again", COLS), 0, mixed.length);
  searchSlice(m, sm.read, () => true);
  expect([m.done, sm.calls.length]).toEqual([false, 1]);
});

test("a later prompt too long to read whole that may show the same words is told", () => {
  const you = (prompt) => ({ prompt, sender: { kind: "you" } });
  const needle = needleOf("run the tests", COLS);
  // The line is past the 20 lines read, so it is not counted, but it is seen.
  const long = you(`first do these:\n${Array.from({ length: 30 }, (_, i) => `step ${i}`).join("\n")}\nrun the tests\nthen push`);
  expect(laterRepeats([long], needle)).toBe(0);
  expect(hiddenRepeat([long], needle)).toBe(true);
  expect(hiddenRepeat([you(`look\n${"x".repeat(2100)}\nrun the tests`)], needle)).toBe(true);
  // A line that only holds the words is no row of the prompt, and a short prompt has no rest.
  expect(hiddenRepeat([you(`first:\n${"step\n".repeat(30)}now run the tests again\n`)], needle)).toBe(false);
  expect(hiddenRepeat([you("run the tests"), you("two things:\nrun the tests")], needle)).toBe(false);
  // Another agent's message was not typed in the terminal; this turn's own long prompt counts.
  expect(hiddenRepeat([{ ...long, sender: { kind: "hc", name: "seat-a" } }], needle)).toBe(false);
  expect(hiddenRepeat([], needle, long.prompt.replace("first do these:", "run the tests"))).toBe(true);
  // 300 pasted logs of about 280 KB each cost little.
  const big = Array.from({ length: 4000 }, (_, i) => `2026-01-01 12:00:00 ERROR line ${i} something went wrong in the module`).join("\n");
  const t0 = performance.now();
  expect(hiddenRepeat(Array.from({ length: 300 }, () => you(`look at this log\n${big}`)), needle)).toBe(false);
  expect(performance.now() - t0).toBeLessThan(500);
  // One very long line that holds the words 50 times is looked at once, not once for each.
  const line = you(`look\n${"x".repeat(60000)}${" run the tests".repeat(50)}`);
  const t1 = performance.now();
  expect(hiddenRepeat(Array.from({ length: 300 }, () => line), needle)).toBe(false);
  expect(performance.now() - t1).toBeLessThan(500);
});

test("later turns that say the same are counted, typed ones only", () => {
  const you = (prompt) => ({ prompt, sender: { kind: "you" } });
  // A short prompt is only itself; a longer one is also the start of a later, longer prompt,
  // as it is on that prompt's row.
  const short = needleOf("go on", COLS);
  expect(laterRepeats([you("go on"), you("go on with the rest"), you("  go on  "), { prompt: "go on", sender: { kind: "agent" } }, you("stop")], short)).toBe(2);
  const needle = needleOf("run the tests", COLS);
  // A needle that is its whole line is not the start of a longer prompt's row.
  expect(laterRepeats([you("run the tests"), you("run the tests again\nplease"), you("now run the tests")], needle)).toBe(1);
  expect(laterRepeats([], needle)).toBe(0);
  // A prompt a sender rule names was typed in the terminal too; an hc message was not.
  const ruled = { prompt: "run the tests", sender: { kind: "peer", name: "planner", rule: 1 } };
  expect([typed(ruled), typed(you("x")), typed({ prompt: "x", sender: { kind: "hc", name: "seat-a" } }), typed({ prompt: "x", sender: { kind: "peer", name: "helper-a" } }), typed({ prompt: "x", sender: { kind: "scheduled" } })]).toEqual([true, true, false, false, false]);
  expect(laterRepeats([ruled, { prompt: "run the tests", sender: { kind: "hc", name: "seat-a" } }], needle)).toBe(1);
  // A later prompt's other lines show on rows of their own, and so do this prompt's own.
  expect(laterRepeats([you("two things:\nrun the tests\nthen push")], needle)).toBe(1);
  expect(laterRepeats([you("two things:\nrun the tests again and paste the output")], needle)).toBe(0);
  expect(laterRepeats([], needle, "run the tests\nrun the tests\nand say what failed")).toBe(1);
});

test("a later prompt's second line that says the same is passed over", () => {
  const needle = needleOf("run the tests again", COLS);
  const lines = ["> run the tests again", ...filler(50), "> two things:", "  run the tests again", "  and paste the output", ...filler(20)];
  const later = [{ prompt: "two things:\nrun the tests again\nand paste the output", sender: { kind: "you" } }];
  expect(searchSlice(newSearch(needle, laterRepeats(later, needle), lines.length), screen(lines).read).row).toBe(0);
  // One that only starts the same is not the prompt's row at all.
  const longer = ["> run the tests again", ...filler(50), "> two things:", "  run the tests again and paste the output", ...filler(20)];
  const more = [{ prompt: "two things:\nrun the tests again and paste the output", sender: { kind: "you" } }];
  expect(searchSlice(newSearch(needle, laterRepeats(more, needle), longer.length), screen(longer).read).row).toBe(0);
});

test("only the start of a prompt is looked at, however much was pasted under it", () => {
  // 300 later prompts of about 280 KB each. Every line of every one was worked through in the
  // key's own frame (seconds); now the first 2,000 characters of each are.
  const big = Array.from({ length: 4000 }, (_, i) => `2026-01-01 12:00:00 ERROR line ${i} something went wrong in the module`).join("\n");
  const one = { prompt: `look at this log\n${big}`, sender: { kind: "you" } };
  const later = Array.from({ length: 300 }, () => one);
  const needle = needleOf("run the tests again", COLS);
  const t0 = performance.now();
  expect(laterRepeats(later, needle)).toBe(0);
  expect(needleOf(`${" \n".repeat(50)}look at this log\n${big}`, COLS)).toEqual({ text: "look at this log", whole: true });
  expect(performance.now() - t0).toBeLessThan(250);
  // A line past the part looked at is not counted.
  expect(laterRepeats([{ prompt: `look\n${"x".repeat(2100)}\nrun the tests again`, sender: { kind: "you" } }], needle)).toBe(0);
});

test("a prompt in wide characters is cut by the cells it takes, so its first row holds the needle", () => {
  const prompt = "请帮我看一下结账流程为什么最后一步的总金额不对然后告诉我应该怎么修复这个问题以及需要改哪些文件谢谢你";
  const n = needleOf(prompt, COLS);
  // 48 cells at most: 24 characters of two cells each.
  expect([n.whole, [...n.text].length]).toEqual([false, 24]);
  // Herdr gives a wide character as one cell marked wide: an 80 column row holds 39 after "> ".
  const cells = (text) => ({ cells: [...text].map((ch) => ({ text: ch === " " ? "" : ch, wide: ch.codePointAt(0) > 0x2e80 })), wrapped: true });
  const first = cells(`> ${prompt.slice(0, 39)}`);
  expect(rowCells(first)).toBe(80);
  expect(rowShows(rowText(first), n)).toBe(true);
  expect(needleOf("继续", COLS)).toEqual({ text: "继续", whole: true });
});

test("the view moves so the row is one under its top, and no further than the history's end", () => {
  expect(linesTo(500, { total: 1000, offset: 960, len: 40 })).toBe(-461);
  expect(linesTo(100, { total: 1000, offset: 20, len: 40 })).toBe(79);
  expect(linesTo(990, { total: 1000, offset: 960, len: 40 })).toBe(0);
  expect(linesTo(0, { total: 1000, offset: 960, len: 40 })).toBe(-960);
});

test("an older Herdr is told by what it lacks: no terminalRows, no scroll report", () => {
  expect(rowReader({})).toBe(null);
  expect(rowReader(null)).toBe(null);
  expect(rowReader({ terminalRows: 1 })).toBe(null);
  const f = () => null;
  expect(rowReader({ terminalRows: f })).toBe(f);
  expect(scrollOf({ pane: "p1" })).toBe(null);
  expect(scrollOf({ pane: "p1", scroll: null })).toBe(null);
  expect(scrollOf({ pane: "p1", scroll: { total: "x", offset: 0, len: 4 } })).toBe(null);
  expect(scrollOf({ pane: "p1", scroll: { total: 90, offset: 50, len: 40, from_bottom: 0 } })).toEqual({ total: 90, offset: 50, len: 40, from_bottom: 0 });
});

// ---- as Claude Code 2.1.336 draws -----------------------------------------------------------
// Rows read with terminalRows from that program in Herdr 0.1.20, in a terminal 57 cells wide
// (the text is made up). On the main screen: "❯ " before a prompt's first row, two spaces
// before its other rows, the words wrapped by the program (no row is marked as wrapping), a
// prompt of several lines drawn line for line with its empty line kept, "⏺ " before a reply,
// and the input box last, whose empty prompt row is a mark alone.
const CC_LONG = "Step 3: look at the search box again and tell me whether the totals still add up when a coupon is applied after the tax is rounded, since the last change moved the rounding into the cart reducer and I am not sure every caller was updated to read the new field rather than the old one";
const CC_LINES = "Step 5: three things about the e2e suite\n- the label is cut on a phone\n- the error text is grey on grey\n\nand say which one you would fix first";
const CC_PASTE = "\n\n<pasted_content id=\"3ab6\">\nWhat stands out in this made-up log? \n[13:00:1] made-up worker 1 finished its batch\n[13:00:2] made-up worker 2 finished its batch\n</pasted_content>";
const ccReply = (k, n = 6) => ["", `⏺ Answer ${k}: the cart works as before.`, "", ...Array.from({ length: n }, (_, i) => [`  ${i + 1}. Looked at part ${i + 1} of the cart in pass ${k};`, "     nothing to change there."]).flat(), "", "✻ Worked for 4s · done Tuesday 3:02 AM", ""];
const CC_BOX = ["─".repeat(57), "❯", "─".repeat(57), "  ⏸ manual mode on · ? for shortcuts", ""];
const CC_MAIN = [
  " ▐▛███▛█   Claude Code v2.1.336", "▝▜██████▀  Opus 5.5 · API Usage Billing", "",
  "❯ Step 1: check the cart once more", ...ccReply(1),
  "❯ Step 3: look at the search box again and tell me", "  whether the totals still add up when a coupon is", "  applied after the tax is rounded, since the last", "  change moved the rounding into the cart reducer and I",
  "  am not sure every caller was updated to read the new", "  field rather than the old one", ...ccReply(3),
  "❯ Step 5: three things about the e2e suite", "  - the label is cut on a phone", "  - the error text is grey on grey", "", "  and say which one you would fix first", ...ccReply(5),
  "❯ continue", ...ccReply(7),
  "❯ run the tests", ...ccReply(8), "  run the tests again once the branch is green", "",
  "❯ What stands out in this made-up log?", "  [13:00:1] made-up worker 1 finished its batch", "  [13:00:2] made-up worker 2 finished its batch", ...ccReply(9),
  "❯ continue", ...ccReply(17),
  "❯ run the tests", ...ccReply(18), "  run the tests again once the branch is green", "",
  "❯ Step 20: check the totals once more", ...ccReply(20),
  ...CC_BOX,
];
// The same program as it starts by default: it draws the full screen itself, and the rows are
// the screen's and no more (the end of the newest reply, then the input box).
const CC_FULL_SCREEN = [...ccReply(20, 12).slice(-28), ...CC_BOX];
const you = (prompt) => ({ prompt, sender: { kind: "you" } });

test("as Claude Code 2.1.336 draws: each prompt is found on its own first row", () => {
  const sc = screen(CC_MAIN, { cols: 57 });
  const cols = rowCells(sc.read(CC_MAIN.length - 1, 1).rows[0]);
  expect(cols).toBe(57);
  const said = ["Step 1: check the cart once more", CC_LONG, CC_LINES, "continue", "run the tests", CC_PASTE, "continue", "run the tests", "Step 20: check the totals once more"];
  const rowOf = (i) => {
    const needle = needleOf(said[i], cols);
    const later = said.slice(i + 1).map(you);
    expect(hiddenRepeat(later, needle, said[i])).toBe(false);
    return searchSlice(newSearch(needle, laterRepeats(later, needle, said[i]), CC_MAIN.length), sc.read).row;
  };
  const first = (text) => CC_MAIN.indexOf(text);
  expect(rowOf(0)).toBe(first("❯ Step 1: check the cart once more"));
  // A prompt longer than a row: its needle ends at a word and fits the row the program wrapped.
  expect(needleOf(CC_LONG, cols)).toEqual({ text: "Step 3: look at the search box again and tell me", whole: false });
  expect(rowOf(1)).toBe(first("❯ Step 3: look at the search box again and tell me"));
  expect(rowOf(2)).toBe(first("❯ Step 5: three things about the e2e suite"));
  // The same words typed twice: each turn goes to its own row, and the reply's line that
  // starts with them, and the input box's empty prompt row, are never taken.
  expect(rowOf(3)).toBe(first("❯ continue"));
  expect(rowOf(6)).toBe(CC_MAIN.lastIndexOf("❯ continue"));
  expect(rowOf(4)).toBe(first("❯ run the tests"));
  expect(rowOf(7)).toBe(CC_MAIN.lastIndexOf("❯ run the tests"));
  // Pasted text: the session record wraps it in tags the terminal does not draw.
  expect(needleOf(CC_PASTE, cols)).toEqual({ text: "What stands out in this made-up log?", whole: true });
  expect(rowOf(5)).toBe(first("❯ What stands out in this made-up log?"));
  expect(rowOf(8)).toBe(first("❯ Step 20: check the totals once more"));
});

test("as Claude Code 2.1.336 draws: a paste's closing tag and a later paste's lines are not counted as rows", () => {
  const needle = needleOf("[13:00:1] made-up worker 1 finished its batch", 57);
  // The later prompt shows that line indented under its first row: one match to pass over.
  expect(laterRepeats([you(CC_PASTE)], needle)).toBe(1);
  expect(needleOf("<pasted_content id=\"a1\">\n</pasted_content>", 57)).toBe(null);
});

test("as Claude Code 2.1.336 draws: on its full screen the rows are the screen's alone, so an older prompt is not among them", () => {
  const sc = screen(CC_FULL_SCREEN, { cols: 57 });
  expect(sc.read(0, 128).total).toBe(CC_FULL_SCREEN.length);
  const s = searchSlice(newSearch(needleOf("Step 1: check the cart once more", 57), 0, CC_FULL_SCREEN.length), sc.read);
  expect([s.row, s.why, s.reads]).toEqual([null, "none", 1]);
});

test("what the toast says when the terminal was not scrolled, by reason", () => {
  expect(jumpTold("screen", 12)).toBe("the program draws the full screen itself, so there is no history to scroll to #12");
  expect(jumpTold("none", 582, 9649)).toBe("#582 is not in the 9,649 rows of history the terminal keeps");
  expect(jumpTold("none", 582)).toBe("#582 is not in its history");
  expect(jumpTold("bound", 3, 30000)).toBe("#3 is further back than Threads looks");
  expect(jumpTold("moved", 3)).toBe("its history moved, press t again");
  expect(jumpTold("unsure", 3)).toBe("#3 cannot be told from a later prompt");
  expect(jumpTold("sender", 4)).toBe("#4 was not typed in the terminal, so it has no row there");
  expect(jumpTold("prompt", 4)).toBe("#4 has no text to look for");
  expect(jumpTold("view", 4)).toBe("its rows could not be read");
  for (const quiet of ["newest", "herdr", "turn", "shown", undefined]) expect(jumpTold(quiet, 4)).toBe(null);
  expect(TOLD_MS).toBeGreaterThan(2000);
});

// ---- the pane ------------------------------------------------------------------------------

// A pane on a session of n turns beside a terminal whose history shows each prompt after 60
// rows of output, on Herdr 0.1.19 (a scroll report, terminalRows).
async function jumpPane(n = 6, { gap = 60 } = {}) {
  const { v, cx } = await pane(fixture("--only", String(n)));
  const turns = v.sessions[0].turns;
  const lines = [];
  const at = [];
  for (const t of turns) { at.push(lines.length); lines.push(`> ${String(t.prompt).split("\n")[0]}`, ...filler(gap, `reply ${t.n}`)); }
  const sc = screen(lines);
  H.termRows = (_t, from, count) => sc.read(from, count);
  // The whole search in the key's own frame, however slow this machine is; the tests of the
  // slices and of the time bound set their own.
  v.jumpSliceMs = 1e9;
  v.jumpMaxMs = 1e9;
  H.state.panes[0].scroll = { total: lines.length, offset: lines.length - 40, len: 40, from_bottom: 0 };
  H.log = [];
  return { v, cx, turns, sc, at, lines };
}
const ran = (name) => H.log.filter((e) => e[0] === "run" && e[1] === name).map((e) => e[2]);

test("t on an older turn focuses the terminal and scrolls it to that turn's prompt", async () => {
  const { v, cx, at, lines } = await jumpPane();
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([{ terminal: "t4", lines: at[1] - 1 - (lines.length - 40) }]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code · at #2");
  expect(v.lastJump).toMatchObject({ turn: 2, result: "shown", row: at[1] });
  // Every read is of this pane's terminal and within Herdr's cap.
  const reads = H.log.filter((e) => e[0] === "rows");
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every((e) => e[1] === "t4" && e[3] <= ROWS_PER_READ)).toBe(true);
  draw(v, cx);
  expect(H.state.shared["threads.debug"].t4.lastJump.result).toBe("shown");
});

test("the palette's entry runs the same command", async () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../mods/agent-threads/mod.json"), "utf8"));
  const entry = manifest.palette.find((p) => p.command === "agent-threads.focus");
  expect(entry?.title).toBe("Show the selected turn in the terminal");
  const { v, cx, at } = await jumpPane();
  v.sel = "0:3";
  v.command("focus", cx);
  expect(ran("terminal.scroll").length).toBe(1);
  expect(v.lastJump).toMatchObject({ turn: 3, result: "shown", row: at[2] });
});

test("the newest turn only focuses the terminal, which stays at its input", async () => {
  const { v, cx } = await jumpPane();
  v.sel = "0:6";
  v.key(keyEv("t"), cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code");
  expect(v.lastJump.result).toBe("newest");
});

test("on the alternate screen t focuses the terminal and says there is no history to scroll", async () => {
  // What Herdr 0.1.20 reports for Claude Code 2.1.336 as it starts by default: a null scroll,
  // and terminalRows answering with the screen's own rows and nothing above them.
  const { v, cx } = await jumpPane();
  H.state.panes[0].scroll = null;
  H.termRows = (_t, from, count) => screen(CC_FULL_SCREEN, { cols: 57 }).read(from, count);
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code · the program draws the full screen itself, so there is no history to scroll to #2");
  expect(v.lastJump).toEqual({ turn: 2, result: "screen" });
  // The newest turn there is still the plain focus.
  v.sel = "0:6";
  v.key(keyEv("t"), cx);
  expect([v.toast.text, v.lastJump.result]).toEqual(["Focused t4 · Claude Code", "newest"]);
});

test("a terminal Herdr has no view of yet says its rows could not be read", async () => {
  const { v, cx } = await jumpPane();
  delete H.state.panes[0].scroll;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect([ran("terminal.scroll").length, v.toast.text, v.lastJump.result]).toEqual([0, "Focused t4 · Claude Code · its rows could not be read", "view"]);
});

test("on a Herdr before 0.1.19 t is the plain focus", async () => {
  // No terminalRows in Herdr's module at all, and no scroll report.
  let { v, cx } = await jumpPane();
  try {
    withoutRows();
    delete H.state.panes[0].scroll;
    v.sel = "0:2";
    v.key(keyEv("t"), cx);
    expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text]).toEqual([1, 0, "Focused t4 · Claude Code"]);
    expect(v.lastJump.result).toBe("herdr");
    // The same with a scroll report: what is missing is asked for before the report is.
    H.state.panes[0].scroll = { total: 400, offset: 360, len: 40, from_bottom: 0 };
    H.log = [];
    v.key(keyEv("t"), cx);
    expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text, v.lastJump.result]).toEqual([1, 0, "Focused t4 · Claude Code", "herdr"]);
  } finally { setup(); }
  // A terminalRows that is there and throws, and one that gives null (no view of the terminal).
  ({ v, cx } = await jumpPane());
  H.termRows = null;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text, v.lastJump.result]).toEqual([1, 0, "Focused t4 · Claude Code", "herdr"]);
  ({ v, cx } = await jumpPane());
  H.termRows = () => null;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect([ran("terminal.scroll").length, v.toast.text, v.lastJump.result]).toEqual([0, "Focused t4 · Claude Code · its rows could not be read", "view"]);
});

test("a prompt the history no longer holds leaves the terminal where it is, and says so", async () => {
  const { v, cx, lines } = await jumpPane();
  const kept = lines.slice(200);
  H.termRows = (_t, from, count) => screen(kept).read(from, count);
  H.state.panes[0].scroll = { total: kept.length, offset: kept.length - 40, len: 40, from_bottom: 0 };
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code · #1 is not in the 166 rows of history the terminal keeps");
  expect(v.lastJump).toMatchObject({ turn: 1, result: "none", total: 166 });
});

test("a prompt typed twice goes to its own row, not the later one", async () => {
  const { v, cx, turns } = await jumpPane();
  turns[1].prompt = "run it again";
  turns[4].prompt = "run it again";
  const lines = [];
  const at = [];
  for (const t of turns) { at.push(lines.length); lines.push(`> ${String(t.prompt).split("\n")[0]}`, ...filler(60, `reply ${t.n}`)); }
  H.termRows = (_t, from, count) => screen(lines).read(from, count);
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ result: "shown", row: at[1] });
  v.sel = "0:5";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ result: "shown", row: at[4] });
});

test("a turn whose words a long later prompt holds further down is not scrolled to, and says so", async () => {
  const { v, cx, turns } = await jumpPane();
  turns[1].prompt = "run it again";
  turns[4].prompt = `do these in order:\n${Array.from({ length: 30 }, (_, i) => `step ${i}`).join("\n")}\nrun it again`;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toEqual({ turn: 2, result: "unsure" });
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows").length).toBe(1);
  expect(v.toast.text).toBe("Focused t4 · Claude Code · #2 cannot be told from a later prompt");
});

test("a long history is searched a slice at a time, and a second t drops the first search", async () => {
  const { v, cx, at } = await jumpPane(6, { gap: 400 });
  v.jumpSliceMs = 0;
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  // One read in the key's own frame (after the one row read for the width), the rest in timers.
  expect(H.log.filter((e) => e[0] === "rows").length).toBe(2);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(v.termJump).not.toBe(null);
  for (let i = 0; i < 40 && v.termJump; i++) cx.flush(0, 1);
  expect(v.lastJump).toMatchObject({ turn: 1, result: "shown", row: at[0] });
  expect(v.lastJump.slices).toBeGreaterThan(5);
  expect(ran("terminal.scroll").length).toBe(1);
  // A second press while the first is still looking: only the second one scrolls.
  H.log = [];
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  v.sel = "0:5";
  v.key(keyEv("t"), cx);
  for (let i = 0; i < 80 && v.termJump; i++) cx.flush(0, 1);
  cx.flush(0);
  expect(ran("terminal.scroll").length).toBe(1);
  expect(v.lastJump).toMatchObject({ turn: 5, row: at[4] });
});

test("a search that runs out of time gives up without scrolling", async () => {
  const { v, cx } = await jumpPane(6, { gap: 400 });
  v.jumpSliceMs = 0;
  v.jumpMaxMs = 0;
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  expect(v.termJump).toBe(null);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(v.lastJump.result).toBe("bound");
  // The prompt may well be there, further back: the toast does not say it is gone.
  expect(v.toast.text).toBe("Focused t4 · Claude Code · #1 is further back than Threads looks");
});

test("a timer that fires after the search's time reads no more rows and does not scroll", async () => {
  const { v, cx } = await jumpPane(6, { gap: 400 });
  v.jumpSliceMs = 0;
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  expect(v.termJump).not.toBe(null);
  const reads = H.log.filter((e) => e[0] === "rows").length;
  v.jumpMaxMs = 0;
  cx.flush(0);
  expect(v.termJump).toBe(null);
  expect(H.log.filter((e) => e[0] === "rows").length).toBe(reads);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(v.lastJump.result).toBe("bound");
});

test("a history that moves under a sliced search leaves the terminal where it is, and says so", async () => {
  const { v, cx, lines } = await jumpPane(6, { gap: 400 });
  v.jumpSliceMs = 0;
  v.sel = "0:1";
  v.key(keyEv("t"), cx);
  const moved = [...lines.slice(100), ...filler(100, "new")];
  H.termRows = (_t, from, count) => screen(moved).read(from, count);
  for (let i = 0; i < 40 && v.termJump; i++) cx.flush(0, 1);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(v.lastJump.result).toBe("moved");
  expect(v.toast.text).toBe("Focused t4 · Claude Code · its history moved, press t again");
});

// The same pane with its own lines in the terminal: line(t) is a turn's prompt row, extra(t)
// rows after its reply.
async function shownAs(edit, line = (t) => `> ${String(t.prompt).split("\n")[0]}`, extra = () => []) {
  const { v, cx, turns } = await jumpPane();
  edit(turns);
  const lines = [];
  const at = [];
  for (const t of turns) { at.push(lines.length); lines.push(line(t), ...filler(30, `reply ${t.n}`), ...extra(t)); }
  H.termRows = (_t, from, count) => screen(lines).read(from, count);
  H.state.panes[0].scroll = { total: lines.length, offset: lines.length - 40, len: 40, from_bottom: 0 };
  return { v, cx, at };
}

test("a later reply that starts with the prompt's words is not taken for the prompt", async () => {
  const { v, cx, at } = await shownAs((turns) => { turns[1].prompt = "run the tests"; }, undefined,
    (t) => (t.n === 4 ? ["  run the tests again once the build is green", "      run the tests;"] : []));
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ result: "shown", row: at[1] });
  expect(v.toast.text).toBe("Focused t4 · Claude Code · at #2");
});

test("a prompt a sender rule names, typed twice, goes to its own row", async () => {
  const { v, cx, at } = await shownAs((turns) => {
    for (const i of [1, 4]) { turns[i].prompt = "From planner: status please"; turns[i].sender = { kind: "peer", name: "planner", rule: 1 }; }
  });
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ result: "shown", row: at[1] });
  v.sel = "0:5";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ result: "shown", row: at[4] });
});

test("a message another agent sent is only focused: no rows are read, and the toast says it was not typed there", async () => {
  for (const sender of [{ kind: "hc", name: "seat-a" }, { kind: "peer", name: "helper-a" }, { kind: "scheduled" }, { kind: "sdk" }]) {
    const { v, cx } = await shownAs((turns) => { turns[1].prompt = "check the build on the branch"; turns[1].sender = sender; },
      (t) => (t.n === 2 ? `> <hc from="seat-a">${t.prompt}</hc>` : `> ${String(t.prompt).split("\n")[0]}`));
    H.log = [];
    v.sel = "0:2";
    v.key(keyEv("t"), cx);
    expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
    expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
    expect(ran("terminal.scroll")).toEqual([]);
    expect(v.toast.text).toBe("Focused t4 · Claude Code · #2 was not typed in the terminal, so it has no row there");
    expect(v.lastJump).toMatchObject({ turn: 2, result: "sender" });
  }
});

test("in the Trajectory, t and the palette's entry show the turn of the selected row", async () => {
  const { v, cx, at } = await jumpPane();
  v.traj = true;
  v.tsel = "tr:0:3:1";
  v.command("focus", cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll").length).toBe(1);
  expect(v.lastJump).toMatchObject({ turn: 3, result: "shown", row: at[2] });
  expect(v.toast.text).toBe("Focused t4 · Claude Code · at #3");
  H.log = [];
  v.tsel = "0:2";
  v.key(keyEv("t"), cx);
  expect(v.lastJump).toMatchObject({ turn: 2, result: "shown", row: at[1] });
  // No row picked: the Trajectory is at its newest turn, and the terminal stays at its input.
  H.log = [];
  v.tsel = null;
  v.key(keyEv("t"), cx);
  expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text]).toEqual([1, 0, "Focused t4 · Claude Code"]);
});

test("a click on the agent's state only focuses the terminal, whatever turn is selected", async () => {
  const { v, cx } = await jumpPane();
  v.sel = "0:2";
  v.stateClick(cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
});
