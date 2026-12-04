// bun test: t (and the palette's "Show the selected turn in the terminal") focuses the terminal
// and moves its view to the turn's prompt, on Herdr 0.1.19 and later (terminalRows, at most
// 128 rows a call; panes()[i].scroll; terminal.scroll {lines}). The search is bounded and
// sliced, and everything else is the plain focus: the newest turn, the alternate screen, an
// older Herdr, a prompt the history no longer holds.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setup, pane, fixture, keyEv, H, draw } from "./render-harness.js";
import {
  needleOf, rowShows, rowText, laterRepeats, newSearch, searchSlice, rowReader, scrollOf, linesTo, ROWS_PER_READ, MAX_READS,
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
  expect(rowShows("❯ fix the failing test in checkout and more", long)).toBe(true);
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
  expect(slices).toBe(sc.calls.length);
  expect(sc.calls.map(([from]) => from)).toEqual([473, 345, 217, 89, 0]);
});

test("later turns that say the same are counted, typed ones only", () => {
  const you = (prompt) => ({ prompt, sender: { kind: "you" } });
  // A short prompt is only itself; a longer one is also the start of a later, longer prompt,
  // as it is on that prompt's row.
  const short = needleOf("go on", COLS);
  expect(laterRepeats([you("go on"), you("go on with the rest"), you("  go on  "), { prompt: "go on", sender: { kind: "agent" } }, you("stop")], short)).toBe(2);
  const needle = needleOf("run the tests", COLS);
  expect(laterRepeats([you("run the tests"), you("run the tests again\nplease"), you("now run the tests")], needle)).toBe(2);
  expect(laterRepeats([], needle)).toBe(0);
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

test("on the alternate screen t is the plain focus", async () => {
  const { v, cx } = await jumpPane();
  H.state.panes[0].scroll = null;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code");
  expect(v.lastJump.result).toBe("screen");
});

test("on a Herdr before 0.1.19 t is the plain focus", async () => {
  // No scroll report and no terminalRows.
  let { v, cx } = await jumpPane();
  delete H.state.panes[0].scroll;
  H.termRows = null;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text]).toEqual([1, 0, "Focused t4 · Claude Code"]);
  // A scroll report but a terminalRows that cannot be called.
  ({ v, cx } = await jumpPane());
  H.termRows = null;
  v.sel = "0:2";
  v.key(keyEv("t"), cx);
  expect([ran("pane.focus").length, ran("terminal.scroll").length, v.toast.text]).toEqual([1, 0, "Focused t4 · Claude Code"]);
  expect(v.lastJump.result).toBe("herdr");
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
  expect(v.toast.text).toBe("Focused t4 · Claude Code · #1 is not in its history");
  expect(v.lastJump).toMatchObject({ turn: 1, result: "none" });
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
});

test("a click on the agent's state only focuses the terminal, whatever turn is selected", async () => {
  const { v, cx } = await jumpPane();
  v.sel = "0:2";
  v.stateClick(cx);
  expect(ran("pane.focus")).toEqual([{ pane: "p1" }]);
  expect(ran("terminal.scroll")).toEqual([]);
  expect(H.log.filter((e) => e[0] === "rows")).toEqual([]);
});
