// bun test: text heights from Herdr's measureText where the running Herdr has one
// (mods/agent-threads/measure.js, and main.js mdHeight, mdExact and noReplyHeight). With a
// stand-in measureText the pane's first heights are its numbers; without one they are the
// estimates they were; and a measureText that throws or answers nonsense leaves the estimate
// and breaks no draw. The pane tests are on the render harness (test/render-harness.js), whose
// "herdr" stand-in has no measureText, as every released Herdr.
import { test, expect } from "bun:test";

import { draw, fixture, H, pane, setup, settleRows } from "./render-harness.js";
import { TextMeasure, mdItem, MEASURE_ITEMS, MEASURE_BYTES, MEASURE_FAULTS, MEASURE_REST_MS } from "../mods/agent-threads/measure.js";

setup();

// A measureText that answers `answer(item, opts, i)` per item and keeps its calls.
function stub(answer = () => ({ lines: 3, line_height: 21, height: 63.5, width: 400 })) {
  const calls = [];
  const fn = (items, opts) => { calls.push([items, opts]); return items.map((it, i) => answer(it, opts, i)); };
  return { fn, calls };
}
const MD_CHAR = 6.1;
// mdHeight's estimate, as main.js works it out with no measureText.
function estMd(v, md) {
  const w = v.prose();
  const { line } = v.rt();
  const cw = v.charW(MD_CHAR);
  const blocks = md.split(/\n{2,}/);
  let h = 0;
  for (const b of blocks) h += v.wrapped(b.replace(/[*_`#>]/g, ""), w, cw) * line;
  return h + ((blocks.length - 1) * v.paraGap() + line);
}
const readOpts = (v) => ({ size: v.rt().size, width: v.prose(), line_height: `${v.rt().line}px` });
const NO_REPLY = { interrupted: true, tools: 2, errors: [] };
const estNoReply = (v) => 6 + 21 * (v.wrapped(v.noReplyText(NO_REPLY), v.inner(), MD_CHAR) + 1);

// The turn before the newest with `text` as its reply, shaped afresh.
function replyTurn(v, cx, text) {
  draw(v, cx);
  const key = v.turnKeys(v.rows()).at(-2);
  const turn = v.findTurn(key);
  turn.after = [text];
  v.unshape(turn);
  return { key, turn };
}

// ---- measure.js: which Markdown it covers ----

test("mdItem: a paragraph of plain words is a string, and bold and italic are runs", () => {
  expect(mdItem("A plain paragraph, with commas and a full stop.")).toBe("A plain paragraph, with commas and a full stop.");
  expect(mdItem("  Trimmed at both ends. ")).toBe("Trimmed at both ends.");
  expect(mdItem("a snake_case_name stays as typed")).toBe("a snake_case_name stays as typed");
  expect(mdItem("Some **bold words** and *slanted words* here.")).toEqual({ runs: [
    { text: "Some " }, { text: "bold words", weight: 700 }, { text: " and " }, { text: "slanted words", italic: true }, { text: " here." },
  ] });
  expect(mdItem("***Both*** at the start")).toEqual({ runs: [{ text: "Both", weight: 700, italic: true }, { text: " at the start" }] });
  expect(mdItem("**All of it**")).toEqual({ runs: [{ text: "All of it", weight: 700 }] });
});

test("mdItem: anything but such a paragraph is null", () => {
  for (const md of [
    "", "   ", "# A heading", "## Another", "- a list item", "* a list item", "+ a list item", "1. first", "2) second", "> a quote",
    "two lines\nof one paragraph", "with `code` in it", "a [link](https://example.com)", "an ![image](x.png)", "a <b>tag</b>",
    "an escaped \\* star", "| a | table |", "~~struck~~", "costs $5", "an &amp; entity", "see https://example.com", "see www.example.com",
    "mail someone@example.com", "two  spaces", "a\ttab", "    four spaces in", "\tone tab in", "---", "***", "___", "===",
    "a lone * star", "an open **bold", "a ** spaced ** bold", "2 * 3 * 4", "**** four", "**bold*", "_slanted_ with underscores", "a trailing_",
    "word**(mark)**word", "**a *nested* one**",
  ]) expect([md, mdItem(md)]).toEqual([md, null]);
});

// ---- measure.js: the call ----

test("TextMeasure: with no measureText every height is null and nothing is called", () => {
  for (const read of [() => undefined, () => null, () => "measureText", () => 7, () => { throw new Error("no such export"); }]) {
    const tm = new TextMeasure(read);
    expect(tm.has).toBe(false);
    expect(tm.heights(["one", { runs: [{ text: "two" }] }], { size: 13, width: 300 })).toEqual([null, null]);
    expect(tm.report()).toMatchObject({ has: false, calls: 0, items: 0, failed: 0 });
  }
});

test("TextMeasure: it answers measureText's heights, item for item, and skips a null item", () => {
  const s = stub((it) => ({ lines: 1, line_height: 21, height: typeof it === "string" ? it.length : 99, width: 10 }));
  const tm = new TextMeasure(() => s.fn);
  expect(tm.has).toBe(true);
  const opts = { size: 13, width: 300, line_height: "21px" };
  expect(tm.heights(["four", null, { runs: [{ text: "x", weight: 700 }] }, "sixsix"], opts)).toEqual([4, null, 99, 6]);
  expect(s.calls).toEqual([[["four", { runs: [{ text: "x", weight: 700 }] }, "sixsix"], opts]]);
  expect(tm.report()).toMatchObject({ has: true, calls: 1, items: 3, failed: 0, rests: 0 });
  // Nothing to measure: no call.
  expect(tm.heights([null, null], opts)).toEqual([null, null]);
  expect(tm.heights([], opts)).toEqual([]);
  expect(s.calls.length).toBe(1);
});

test("TextMeasure: a call holds at most the items and the bytes measureText takes, and an item over the bytes is left out", () => {
  const s = stub(() => ({ lines: 1, line_height: 21, height: 21, width: 10 }));
  const tm = new TextMeasure(() => s.fn);
  const many = Array.from({ length: MEASURE_ITEMS * 2 + 5 }, (_x, i) => `item ${i}`);
  expect(tm.heights(many, { size: 13 })).toEqual(many.map(() => 21));
  expect(s.calls.map((c) => c[0].length)).toEqual([MEASURE_ITEMS, MEASURE_ITEMS, 5]);
  s.calls.length = 0;
  // Three texts of 12 KB: two fit in 32 KB, the third goes in a second call. "é" is two bytes.
  const big = "é".repeat(6 * 1024);
  expect(tm.heights([big, big, big], { size: 13 })).toEqual([21, 21, 21]);
  expect(s.calls.map((c) => c[0].length)).toEqual([2, 1]);
  s.calls.length = 0;
  const over = "x".repeat(MEASURE_BYTES + 1);
  expect(tm.heights(["a", over, { runs: [{ text: over }] }, "b"], { size: 13 })).toEqual([21, null, null, 21]);
  expect(s.calls.map((c) => c[0])).toEqual([["a", "b"]]);
  expect(tm.report().failed).toBe(0);
});

test("TextMeasure: a measureText that throws answers null, and after three in a row it rests for 30 s", () => {
  let clk = 1000;
  let n = 0;
  const tm = new TextMeasure(() => () => { n++; throw new Error("unknown option `lineHeight`"); }, () => clk);
  for (let k = 0; k < MEASURE_FAULTS; k++) {
    expect(tm.has).toBe(true);
    expect(tm.heights(["a", "b"], { size: 13 })).toEqual([null, null]);
  }
  expect(n).toBe(MEASURE_FAULTS);
  expect(tm.has).toBe(false);
  expect(tm.heights(["a"], { size: 13 })).toEqual([null]);
  expect(n).toBe(MEASURE_FAULTS);
  expect(tm.report()).toMatchObject({ has: false, failed: MEASURE_FAULTS, rests: 1, resting: true, last: "unknown option `lineHeight`" });
  clk += MEASURE_REST_MS - 1;
  expect(tm.has).toBe(false);
  clk += 1;
  expect(tm.has).toBe(true);
  tm.heights(["a"], { size: 13 });
  expect(n).toBe(MEASURE_FAULTS + 1);
});

test("TextMeasure: a call outside a draw is not a fault, and a good answer clears the count", () => {
  let mode = "outside";
  let n = 0;
  const tm = new TextMeasure(() => (items) => {
    n++;
    if (mode === "outside") throw new Error("needs a live host call; call it from render, init, an event handler or a task");
    if (mode === "bad") throw new Error("boom");
    return items.map(() => ({ lines: 1, line_height: 21, height: 21, width: 10 }));
  }, () => 0);
  for (let k = 0; k < 10; k++) expect(tm.heights(["a"], { size: 13 })).toEqual([null]);
  expect([n, tm.has, tm.report().failed]).toEqual([10, true, 0]);
  // Two faults, a good answer, two more: never three in a row, so no rest.
  for (const m of ["bad", "bad", "good", "bad", "bad"]) { mode = m; tm.heights(["a"], { size: 13 }); }
  expect(tm.report()).toMatchObject({ has: true, failed: 4, rests: 0 });
});

test("TextMeasure: an answer that is not a height is null, and counts as a fault", () => {
  const good = { lines: 2, line_height: 21, height: 42, width: 10 };
  for (const [answer, want] of [
    [() => "tall", [null, null]],
    [() => null, [null, null]],
    [() => [good], [null, null]],
    [() => [good, good, good], [null, null]],
    [() => [good, { ...good, height: Number.NaN }], [42, null]],
    [() => [good, { ...good, height: 0 }], [42, null]],
    [() => [good, { ...good, height: -21 }], [42, null]],
    [() => [good, { ...good, height: "42" }], [42, null]],
    [() => [good, { ...good, height: Number.POSITIVE_INFINITY }], [42, null]],
    [() => [good, { ...good, height: 1e9 }], [42, null]],
    [() => [good, { ...good, lines: 0 }], [42, null]],
    [() => [good, { ...good, lines: 1.5 }], [42, null]],
    [() => [good, { height: 42 }], [42, null]],
    [() => [good, null], [42, null]],
    [() => [good, 42], [42, null]],
  ]) {
    const tm = new TextMeasure(() => answer, () => 0);
    expect(tm.heights(["a", "b"], { size: 13 })).toEqual(want);
    expect(tm.report().failed).toBe(1);
  }
});

test("TextMeasure: a line height comes back as Herdr snaps it, or null", () => {
  const s = stub(() => ({ lines: 1, line_height: 9.58, height: 9.58, width: 0 }));
  const tm = new TextMeasure(() => s.fn);
  expect(tm.lineHeight({ size: 13, line_height: "9.75px" })).toBe(9.58);
  expect(s.calls).toEqual([[[""], { size: 13, line_height: "9.75px" }]]);
  for (const lh of [Number.NaN, 0, -1, "9.58", undefined, 1e9]) {
    expect(new TextMeasure(() => () => [{ lines: 1, line_height: lh, height: 9.58, width: 0 }]).lineHeight({ size: 13 })).toBe(null);
  }
  expect(new TextMeasure(() => undefined).lineHeight({ size: 13 })).toBe(null);
  expect(new TextMeasure(() => () => { throw new Error("boom"); }).lineHeight({ size: 13 })).toBe(null);
});

// ---- the pane, on a Herdr without measureText ----

test("without measureText the pane asks for none, and every height is the estimate it was", async () => {
  const { v, cx } = await pane(fixture());
  expect(v.measurer().has).toBe(false);
  const para = "A reply of one paragraph, long enough to wrap at a reading width, with **bold** and *slanted* words in it and then some more.";
  const mixed = `${para}\n\n- a list item\n- another one\n\nA last paragraph.`;
  expect(v.mdHeight(para)).toBe(estMd(v, para));
  expect(v.mdHeight(mixed)).toBe(estMd(v, mixed));
  expect(v.estimate({ kind: "noreply", turn: NO_REPLY })).toBe(estNoReply(v));
  const { turn } = replyTurn(v, cx, "One short reply.");
  const sh = v.shape(turn);
  expect(sh.md).toBe("One short reply.");
  expect(sh.mdEst).toBe(sh.r * v.rt().line);
  expect(sh.height).toBe(sh.mdBase + sh.mdEst);
  expect(v.mdExact("One short reply.")).toBe(null);
  expect(v.noReplyHeight("No final reply.", 300)).toBe(null);
  expect(v.measurer().report()).toMatchObject({ has: false, calls: 0 });
});

test("a list's heights are the same on a Herdr without measureText as with one that only fails", async () => {
  const { v, cx } = await pane(fixture("--latest", "--langs"));
  const open = () => {
    for (const k of v.turnKeys(v.rows())) v.open.add(k);
    v.mdHeights = null;
    for (const t of v.current().turns) v.unshape(t);
    v.rowsKey = null;
    settleRows(v, cx);
    return v.rows().map((r) => `${r.kind} ${v.height(r)}`);
  };
  const plain = open();
  expect(plain.some((x) => x.startsWith("md "))).toBe(true);
  for (const f of [() => { throw new Error("boom"); }, () => "nonsense", (items) => items.map(() => ({ lines: 1, height: -1 }))]) {
    v.textMeasure = new TextMeasure(() => f);
    expect(open()).toEqual(plain);
    expect(v.measurer().report().failed).toBeGreaterThan(0);
  }
});

// ---- the pane, with a measureText ----

test("with measureText a reply's paragraph takes its height, asked once per text with the styles it is drawn in", async () => {
  const { v } = await pane(fixture());
  const s = stub();
  v.textMeasure = new TextMeasure(() => s.fn);
  expect(v.mdHeight("A plain paragraph of words.")).toBe(63.5);
  expect(s.calls).toEqual([[["A plain paragraph of words."], readOpts(v)]]);
  // Kept: a second ask of the same text calls nothing.
  expect(v.mdHeight("A plain paragraph of words.")).toBe(63.5);
  expect(s.calls.length).toBe(1);
  expect(v.mdHeight("Some **bold** and *slanted* words.")).toBe(63.5);
  expect(s.calls[1][0]).toEqual([{ runs: [{ text: "Some " }, { text: "bold", weight: 700 }, { text: " and " }, { text: "slanted", italic: true }, { text: " words." }] }]);
});

test("with measureText, blocks it does not cover keep their estimate, the gaps and the spare line", async () => {
  const { v } = await pane(fixture());
  const s = stub();
  v.textMeasure = new TextMeasure(() => s.fn);
  const list = "- a list item\n- another one";
  const md = `First paragraph.\n\n${list}\n\nLast paragraph.`;
  const { line } = v.rt();
  const listEst = v.wrapped(list, v.prose(), v.charW(MD_CHAR)) * line;
  expect(v.mdHeight(md)).toBe(63.5 + listEst + 63.5 + (2 * v.paraGap() + line));
  // One call for the whole text, with only the paragraphs.
  expect(s.calls).toEqual([[["First paragraph.", "Last paragraph."], readOpts(v)]]);
  // Two paragraphs, both measured, on a Herdr that does not say its interface font size: the
  // gap between them is still an estimate, so the spare line stays.
  expect(v.mdHeight("One.\n\nTwo.")).toBe(63.5 + 63.5 + (v.paraGap() + line));
  // Nothing it covers: no call, and the estimate.
  const n = s.calls.length;
  expect(v.mdHeight(`# Heading\n\n${list}`)).toBe(estMd(v, `# Heading\n\n${list}`));
  expect(s.calls.length).toBe(n);
});

test("with measureText, a reply of only paragraphs takes Herdr's gap between them and no spare line", async () => {
  H.herdrSettings = { font_family: "Mono", ui_font_size: 13 };
  const { v, cx } = await pane(fixture());
  const s = stub((it) => (it === "" ? { lines: 1, line_height: 9.58, height: 9.58, width: 0 } : { lines: 3, line_height: 21, height: 63.5, width: 400 }));
  v.textMeasure = new TextMeasure(() => s.fn);
  expect(v.mdHeight("One.\n\nTwo.")).toBe(63.5 + 63.5 + (9.58 + 0));
  expect(v.mdHeight("One.\n\nTwo.\n\n**Three.**")).toBe(63.5 + 63.5 + 63.5 + (2 * 9.58 + 0));
  // The gap is asked for once, as a line height of three quarters of the interface font size.
  const gapAsks = s.calls.filter((c) => c[0].length === 1 && c[0][0] === "");
  expect(gapAsks).toEqual([[[""], { size: 13, line_height: "9.75px" }]]);
  // A block it does not cover: the estimate's gap and the spare line, as before.
  const list = "- a list item\n- another one";
  const { line } = v.rt();
  expect(v.mdHeight(`One.\n\n${list}`)).toBe(63.5 + v.wrapped(list, v.prose(), v.charW(MD_CHAR)) * line + (v.paraGap() + line));
  // A closed row whose reply is two paragraphs, and the same reply open.
  const text = "The first paragraph of the reply.\n\nThe second paragraph of the reply.";
  const { key, turn } = replyTurn(v, cx, text);
  const sh = v.shape(turn);
  expect(sh.md).toBe(text);
  expect(sh.mdEst).toBe(63.5 + 63.5 + 9.58);
  v.open.add(key);
  v.rowsKey = null;
  settleRows(v, cx);
  const md = v.rows().filter((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`));
  expect(md.map((r) => v.height(r))).toEqual([6 + (63.5 + 63.5 + (9.58 + 0))]);
  expect(s.calls.filter((c) => c[0][0] === "").length).toBe(1);
});

test("with measureText, a gap Herdr answers as nonsense leaves the estimate's gap and the spare line", async () => {
  H.herdrSettings = { font_family: "Mono", ui_font_size: 13 };
  const { v } = await pane(fixture());
  const s = stub((it) => (it === "" ? { lines: 1, line_height: Number.NaN, height: 9.58, width: 0 } : { lines: 3, line_height: 21, height: 63.5, width: 400 }));
  v.textMeasure = new TextMeasure(() => s.fn);
  expect(v.mdHeight("One.\n\nTwo.")).toBe(63.5 + 63.5 + (v.paraGap() + v.rt().line));
  expect(v.mdExact("One.\n\nTwo.")).toBe(null);
  expect(v.mdExact("One.")).toBe(63.5);
});

test("with measureText the reading face goes with the call on macOS", async () => {
  H.hostPlatform = "macos";
  const { v } = await pane(fixture());
  const s = stub();
  v.textMeasure = new TextMeasure(() => s.fn);
  expect(v.readFace()).toBe(".SystemUIFont");
  v.mdHeight("A plain paragraph of words.");
  expect(s.calls[0][1]).toEqual({ ...readOpts(v), font: ".SystemUIFont" });
});

test("with measureText a closed row's one-paragraph reply and the no-reply line take their heights", async () => {
  const { v, cx } = await pane(fixture());
  const s = stub((it) => ({ lines: 1, line_height: 20, height: it === "One short reply." ? 44.25 : 20.5, width: 100 }));
  v.textMeasure = new TextMeasure(() => s.fn);
  const { turn } = replyTurn(v, cx, "One short reply.");
  const sh = v.shape(turn);
  expect(sh.md).toBe("One short reply.");
  expect(sh.mdEst).toBe(44.25);
  expect(sh.height).toBe(sh.mdBase + 44.25);
  expect(s.calls.at(-1)).toEqual([["One short reply."], readOpts(v)]);
  // A reply of more than one paragraph keeps the row's estimate.
  turn.after = ["One short reply.\n\nAnd a second paragraph."];
  v.unshape(turn);
  const two = v.shape(turn);
  expect(two.md).toContain("\n");
  expect(two.mdEst).toBe(two.r * v.rt().line + two.reply.filter((l, i) => !l.trim() && two.reply[i - 1]?.trim()).length * Math.max(0, v.paraGap() - v.rt().line / 2));
  // The no-reply line: 12.5 px text at the card's text width, in the interface face.
  const before = s.calls.length;
  expect(v.estimate({ kind: "noreply", turn: NO_REPLY })).toBe(6 + 20.5);
  expect(s.calls.at(-1)).toEqual([[v.noReplyText(NO_REPLY)], { size: 12.5, width: v.inner() }]);
  expect(v.estimate({ kind: "noreply", turn: NO_REPLY })).toBe(6 + 20.5);
  expect(s.calls.length).toBe(before + 1);
});

test("with measureText an open reply's paragraphs are measured as its rows are built, and a pane with nothing new asks nothing more", async () => {
  const { v, cx } = await pane(fixture());
  const s = stub();
  v.textMeasure = new TextMeasure(() => s.fn);
  const { key } = replyTurn(v, cx, "The first paragraph of the reply.\n\nThe second paragraph of the reply.");
  v.open.add(key);
  v.rowsKey = null;
  settleRows(v, cx);
  const md = v.rows().filter((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`));
  // A run of paragraphs is one list item: each paragraph at its height, with the gap and the
  // spare line still estimates.
  expect(md.map((r) => r.src ?? r.md)).toEqual(["The first paragraph of the reply.\n\nThe second paragraph of the reply."]);
  expect(md.map((r) => v.height(r))).toEqual([6 + (63.5 + 63.5 + (v.paraGap() + v.rt().line))]);
  const asked = s.calls.flatMap((c) => c[0]);
  expect(asked).toContain("The first paragraph of the reply.");
  expect(asked).toContain("The second paragraph of the reply.");
  // Drawn again and again with nothing changed: no call.
  const n = s.calls.length;
  for (let k = 0; k < 5; k++) { draw(v, cx); cx.flush?.(); }
  settleRows(v, cx);
  expect(s.calls.length).toBe(n);
});

test("a measureText that throws or answers nonsense leaves the estimate, and the pane still draws", async () => {
  const { v, cx } = await pane(fixture());
  const para = "A paragraph the failing call is asked about.";
  for (const f of [() => { throw new Error("boom"); }, () => "nonsense", (items) => items.map(() => ({ lines: 1, line_height: 21, height: Number.NaN, width: 1 }))]) {
    v.textMeasure = new TextMeasure(() => f);
    v.mdHeights = null;
    expect(v.mdHeight(para)).toBe(estMd(v, para));
    expect(v.estimate({ kind: "noreply", turn: NO_REPLY })).toBe(estNoReply(v));
    const { key, turn } = replyTurn(v, cx, para);
    expect(v.shape(turn).mdEst).toBe(v.shape(turn).r * v.rt().line);
    v.open.add(key);
    v.rowsKey = null;
    expect(() => settleRows(v, cx)).not.toThrow();
    expect(() => draw(v, cx)).not.toThrow();
    expect(v.rows().some((r) => r.kind === "md")).toBe(true);
    v.open.delete(key);
  }
  // Three faults in a row and the pane stops asking for a while.
  let n = 0;
  v.textMeasure = new TextMeasure(() => () => { n++; throw new Error("boom"); });
  v.mdHeights = null;
  for (let k = 0; k < 6; k++) expect(v.mdHeight(`Paragraph number ${k}.`)).toBe(estMd(v, `Paragraph number ${k}.`));
  expect(n).toBe(MEASURE_FAULTS);
  expect(v.measurer().has).toBe(false);
});
