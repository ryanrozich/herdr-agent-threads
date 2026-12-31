// bun test: JSON in a call's input and output in the Inspector's detail (jsonrows.js, jsonview.js), in
// colours and folded, and its short pieces on Summary. Made-up calls.
import { test, expect } from "bun:test";
import { frame, scripted, setup, svgs, theme } from "./render-harness.js";
import { callView } from "../mods/agent-threads/detail.js";
import { summaryOf } from "../mods/agent-threads/summary.js";
import { chars } from "../mods/agent-threads/pages.js";
import { jsonPieces, jsonRows, jsonLines, lineAt, wrapPieces, widthOf, rowsIn, linesIn, jsonPeek } from "../mods/agent-threads/jsonrows.js";

setup();
// After the harness, which stands in for Herdr's kit.
const { JSON_MAX, jsonInks } = await import("../mods/agent-threads/jsonview.js");

const said = (rows) => rows.map((r) => " ".repeat(r.d * 2) + r.s.map((p) => p[1]).join(""));
// The lines of rows with some folded, as { i, d, text } each.
const laid = (rows, folds, cols) => { const lay = jsonLines(rows, new Set(folds), cols); return lay.row.map((_, n) => { const l = lineAt(rows, lay, n); return { ...l, text: l.s.map((p) => p[1]).join("") }; }); };
const kinds = (text, cut) => jsonPieces(text, cut)?.filter((p) => p[0]).map((p) => `${p[0]}:${p[1]}`);

test("one value a row, set in, as the text is written: long numbers, names that come twice and escapes stay", () => {
  const src = '{"id":12345678901234567890,"a":1.0,"a":"x\\n\\u00e9","list":[{"b":true},[],{}],"none":null}';
  expect(said(jsonRows(src))).toEqual(["{", '  "id": 12345678901234567890,', '  "a": 1.0,', '  "a": "x\\n\\u00e9",', '  "list": [', "    {", '      "b": true', "    },", "    [],", "    {}", "  ],", '  "none": null', "}"]);
  expect(jsonRows(src).map((r) => r.s.map((p) => p[1]).join("")).join("").replaceAll(": ", ":")).toBe(src);
  expect(jsonRows(src).filter((r) => r.end >= 0).map((r) => [r.end, r.n])).toEqual([[12, 5], [10, 3], [7, 1]]);
});

test("a random value has the rows JSON.stringify writes", () => {
  let s = 7;
  const rnd = (n) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
  const make = (d) => { const k = rnd(d > 4 ? 5 : 8); return k < 1 ? null : k < 2 ? rnd(2) === 1 : k < 3 ? rnd(1000) / 8 - 40 : k < 5 ? ["a", "", 'q"\\', "é😀", "line\nend", "{[,:]}"][rnd(6)] : k < 6 ? Array.from({ length: rnd(4) }, () => make(d + 1)) : Object.fromEntries(Array.from({ length: rnd(4) }, (_, i) => [`k${i}"`, make(d + 1)])); };
  for (let i = 0; i < 400; i++) {
    const v = [make(0), make(0)];
    for (const text of [JSON.stringify(v), JSON.stringify(v, null, 3)]) {
      expect(said(jsonRows(text)).join("\n")).toBe(JSON.stringify(v, null, 2));
      // Any start of it is taken as the start of a JSON text, and nothing of it is lost.
      const n = 1 + rnd(text.length);
      expect(jsonPieces(text.slice(0, n), true).map((p) => p[1]).join("")).toBe(text.slice(0, n));
    }
  }
});

test("a text that is no JSON object or list has no rows, and neither has the start of one", () => {
  for (const x of ["", "ok", "12", '"a"', "[INFO] started", "[1] first", "{a: 1}", "[1,]", "{,}", '{"a" 1}', '{"a":1}}', "[1 2]", "{'a': 1}", "[01]", '["a\nb"]', "[}", "{]"]) {
    expect([x, jsonRows(x)]).toEqual([x, null]);
    if (!["", "ok"].includes(x)) expect([x, jsonPieces(`${x} and more`, true)]).toEqual([x, null]);
  }
  for (const x of ["[1", '{"a":', "[1,", "{"]) expect([jsonRows(x), jsonPieces(x, true) !== null]).toEqual([null, true]);
  expect(kinds('{"a":[tr', true)).toEqual(["name:\"a\"", "mark::", "mark:[", "word:tr"].toSpliced(0, 0, "mark:{"));
  expect(kinds('{"na', true)).toEqual(["mark:{", 'name:"na']);
});

test("a folded object or list is one line with how many entries it has, and what is in it is left out", () => {
  const rows = jsonRows('{"a":[1,2,{"b":3}],"c":{"d":4},"e":5}');
  const show = (...folds) => laid(rows, folds, 60).map((l) => l.text);
  expect(show(1)).toEqual(["{", '"a": [ 3 items ],', '"c": {', '"d": 4', "},", '"e": 5', "}"]);
  expect(show(1, 8)).toEqual(["{", '"a": [ 3 items ],', '"c": { 1 name },', '"e": 5', "}"]);
  expect(show(0)).toEqual(["{ 3 names }"]);
  // One folded inside a folded one stays so for when the outer one opens.
  expect(show(1, 4)).toEqual(show(1));
});

test("a long row goes on in lines no wider than the detail, wide characters counted as two", () => {
  const long = "word ".repeat(30) + "漢字😀".repeat(20);
  const rows = jsonRows(JSON.stringify({ deep: { deeper: { note: long } } }));
  for (const cols of [20, 38, 80]) {
    const lines = laid(rows, [], cols);
    for (const l of lines) expect(widthOf(l.text) + l.d).toBeLessThanOrEqual(cols);
    expect(lines.map((l) => l.text).join("")).toContain(long);
  }
  expect(["abc", "é…—", "漢字", "カナ", "😀"].map(widthOf)).toEqual([3, 3, 4, 4, 2]);
  expect(wrapPieces([["text", "abcdef"]], 4, 2).map((l) => l[0][1])).toEqual(["abcd", "ef"]);
});

test("the start of a JSON text is in colours, one value a line where all of it fits, and else as it is written", () => {
  const say = (x) => x.lines.map((l) => " ".repeat(l.d) + l.s.map((p) => p[1]).join(""));
  const small = jsonPeek('{"a":1,"b":[true]}', 40, 6);
  expect([small.all, say(small)]).toEqual([true, ["{", '  "a": 1,', '  "b": [', "    true", "  ]", "}"]]);
  expect(say(jsonPeek('{"a":1,"b":[true,2]}', 40, 6))).toEqual(['{"a":1,"b":[true,2]}']);
  // A long one ends inside a name, a text, a number, wherever the last line is full.
  const long = JSON.stringify({ items: Array.from({ length: 50 }, (_, i) => ({ sku: `cup-${i}`, count: i * 1000 })) });
  for (let cols = 10; cols < 60; cols++) {
    const p = jsonPeek(long, cols, 4);
    const text = say(p).join("");
    expect([p.all, p.lines.length, text.at(-1), long.startsWith(text.slice(0, -1))]).toEqual([false, 4, "…", true]);
    for (const l of say(p)) expect(l.length).toBeLessThanOrEqual(cols);
  }
  expect([jsonPeek("bun test", 40, 6), jsonPeek("[INFO] started", 40, 6)]).toEqual([null, null]);
  // The start of a longer text is never said to be all of it.
  expect(jsonPeek('{"a":1}', 40, 6, true).all).toBe(false);
});

test("a long text's rows and lines are made in many small steps, whatever is in it", () => {
  const long = [Array.from({ length: 40000 }, (_, i) => i % 10), { note: "两个杯子在架子上，".repeat(9000) }, { note: "x".repeat(100000) }, { note: "two words ".repeat(10000) }];
  for (const v of long) {
    const text = JSON.stringify(v);
    let steps = 0;
    const drain = (g) => { for (;;) { steps++; const r = g.next(); if (r.done) return r.value; } };
    const lay = drain(linesIn(drain(rowsIn(text)), new Set(), 38));
    expect(steps).toBeGreaterThan(8);
    expect(lay.row.length).toBeGreaterThan(2000);
  }
});

const at = (n) => new Date(Date.UTC(2026, 10, 1, 9, 0) + n * 1000).toISOString();
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
const words = (c, id) => c.slice(idx(c, id)).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

// One call in the Inspector with its detail open on a tab, its entry put in hand as a read leaves
// it. whole: the texts of the pages, where the entry has only their start. tick(): the 120 ms timer.
async function pane(tab, entry, { whole = {}, width = 900 } = {}) {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Count the shelf", ts: at(0) }, { k: "u", n: "mcp__stock__list", id: "toolu_1", in: "north", ts: at(1) }, { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: at(9) }]);
  Object.assign(v, { debug: false, width, paneW: width, rootH: 720, tlistH: 526 });
  v.enterTraj();
  Object.assign(v, { tdetail: true, dtab: tab });
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  frame(v, cx);
  const put = (over) => { const c = { st: "ok", input: "north", whole: '{"shop":"north"}', wholeLen: 16, out: "ok", lines: 1, err: false, ...over }; v.calls.set(v.dwant.key, { ...c, view: callView(c, false) }); };
  put(entry);
  const reads = [];
  v.pageRead = async (_w, part, key, max) => { reads.push([part, key]); const t = whole[part]; const from = Number(key) || 0; return { text: t.slice(from, from + max), next: from + max < chars(t) ? from + max : null, lines: 1 }; };
  v.dwant.at -= 1000;
  const timer = cx.everies.find((x) => x.ms === 120).fn;
  // Ticks, and a frame each time the pane asks for one, until nothing is left to do.
  let asked = 0;
  cx.notifyHook = () => { asked++; };
  const rest = async (c = frame(v, cx)) => {
    for (let i = 0; i < 800; i++) {
      timer(cx);
      await new Promise((r) => setTimeout(r, 0));
      if (asked) { asked = 0; c = frame(v, cx); } else if (!v.jsonBusy()) return c;
    }
    throw new Error("the view never came to rest");
  };
  return { v, cx, put, reads, rest, tick: () => { asked = 0; timer(cx); return asked; }, draw: () => frame(v, cx) };
}
const shown = (v, tab) => { const e = v.jsonNow(tab); return e?.lay.row.map((_, n) => lineAt(e.rows, e.lay, n).s.map((p) => p[1]).join("")); };
const OUT = '{"ok":true,"items":[{"sku":"cup-12","count":31}],"next":null}';

test("an output that is JSON is drawn a value a line, each kind in its colour, and a press folds a list and opens it again", async () => {
  const { v, cx, rest, draw } = await pane("result", { out: OUT });
  let c = await rest();
  const lines = ["{", '"ok": true,', '"items": [', "{", '"sku": "cup-12",', '"count": 31', "}", "],", '"next": null', "}"];
  expect(shown(v, "result")).toEqual(lines);
  const ink = jsonInks(theme);
  const colour = (x) => { const i = c.findIndex((e) => e[0] === "child" && e[1] === x); return c.slice(0, i).findLast((e) => e[0] === "text_color")[1]; };
  expect(['"sku"', '"cup-12"', "31", "true", "null"].map(colour)).toEqual([ink.name, ink.text, ink.num, ink.word, ink.word]);
  expect(new Set(Object.values(ink)).size).toBe(5);
  const fold = c.filter((e) => e[0] === "id" && String(e[1]).includes("-fold-")).map((e) => e[1]);
  expect(fold).toHaveLength(3);
  press(c, fold[1], cx);
  c = draw();
  expect(shown(v, "result")).toEqual(["{", '"ok": true,', '"items": [ 1 item ],', '"next": null', "}"]);
  expect(svgs(c)).toContain("chevron-right.svg");
  press(c, fold[1], cx);
  draw();
  expect(shown(v, "result")).toEqual(lines);
});

test("Copy on a JSON output copies the text as it was written, folded or not", async () => {
  const { v, cx, rest } = await pane("result", { out: OUT });
  const c = await rest();
  press(c, c.find((e) => e[0] === "id" && String(e[1]).endsWith("-fold-0"))[1], cx);
  const now = frame(v, cx);
  press(now, "th-traj-detail-copy", cx);
  expect(cx.clip).toBe(OUT);
});

test("a text that is no JSON is drawn as before, and so is an input that is a command", async () => {
  for (const [tab, entry] of [["result", { out: "[1] ok\n[2] ok" }], ["result", { out: '{"a":1} and more' }], ["input", { whole: "bun test", input: "bun test" }]]) {
    const { v, rest } = await pane(tab, entry);
    const c = await rest();
    expect(v.jsonNow(tab)).toBeNull();
    expect(c.filter((e) => e[0] === "child").map((e) => e[1])).toContain(entry.out ?? entry.whole);
  }
});

test("a long JSON output is read whole and only the lines in view are drawn; one over the limit stays in pages", async () => {
  const big = JSON.stringify({ items: Array.from({ length: 1500 }, (_, i) => ({ sku: `cup-${i}`, count: i })) });
  const { v, cx, rest, reads, tick } = await pane("result", { out: big.slice(0, 24576), outMore: true }, { whole: { out: big } });
  let pauses = 0;
  cx.sleepHook = () => { pauses++; return new Promise((r) => setTimeout(r, 0)); };
  let c = await rest();
  expect(pauses).toBeGreaterThan(20);
  const e = v.jsonNow("result");
  expect([e.lay.row.length, reads]).toEqual([6004, [["out", null]]]);
  const drawn = (x) => x.filter((y) => y[0] === "child" && typeof y[1] === "string" && y[1].startsWith("\"cup-")).map((y) => y[1]);
  expect(drawn(c).length).toBeLessThan(80);
  // The view 40,000 px down: the timer asks for a frame, which draws the lines there.
  v.dwant.at -= 1000;
  expect(v.fastBusy()).toBe(false);
  Object.assign(e.handle, { offset: () => ({ x: 0, y: 40000 }), viewport_size: () => ({ width: 500, height: 400 }), content_size: () => ({ width: 500, height: 114076 }) });
  expect([v.fastBusy(), tick()]).toEqual([true, 1]);
  c = await rest();
  expect(drawn(c)).toContain('"cup-526"');
  expect(drawn(c)).not.toContain('"cup-1"');
  // Folding the list of a long text lays it out again and keeps nothing of what is in it.
  v.jsonFold(e, 1, cx);
  await rest();
  expect(shown(v, "result")).toEqual(["{", '"items": [ 1,500 items ]', "}"]);

  // Pages the session server cuts smaller are put together.
  const parts = await pane("result", { out: big.slice(0, 24576), outMore: true });
  let asks = 0;
  parts.v.pageRead = async (_w, _part, key) => { asks++; const from = Number(key ?? 0); return { text: big.slice(from, from + 30000), next: from + 30000 < big.length ? String(from + 30000) : null, lines: 1 }; };
  await parts.rest();
  expect([asks, parts.v.jsonNow("result").rows.length]).toEqual([2, 6004]);

  const huge = JSON.stringify(Array.from({ length: 30000 }, (_, i) => `cup-${i}`));
  expect(huge.length).toBeGreaterThan(JSON_MAX);
  const far = await pane("result", { out: huge.slice(0, 24576), outMore: true }, { whole: { out: huge } });
  await far.rest();
  expect(far.v.jsonNow("result")).toBeNull();
  const longer = await pane("result", { out: huge.slice(0, 24576), outMore: true });
  longer.v.pageRead = async (_w, _part, key) => { const from = Number(key ?? 0); return { text: huge.slice(from, from + 30000), next: from + 30000 < huge.length ? String(from + 30000) : null, lines: 1 }; };
  await longer.rest();
  expect(longer.v.jsonNow("result")).toBeNull();
  expect(far.v.trajReport().call.page.rows).toBeGreaterThan(60);
});

test("a call read again with the same text keeps its folds, and one with another text starts open", async () => {
  const { v, cx, put, rest, tick } = await pane("result", { out: OUT });
  await rest();
  v.jsonFold(v.jsonNow("result"), 0, cx);
  // The timer may run before the frame the press asked for.
  tick();
  put({ out: OUT });
  await rest();
  expect(shown(v, "result")).toEqual(["{ 3 names }"]);
  v.jsonFold(v.jsonNow("result"), 0, cx);
  await rest();
  expect(shown(v, "result")).toHaveLength(10);
  put({ out: '{"ok":false}' });
  await rest();
  expect(shown(v, "result")).toEqual(["{", '"ok": false', "}"]);
  // Nothing is kept once the detail is of another call.
  const { handle } = v.jsonNow("result");
  let let_go = 0;
  handle.release = () => { let_go++; };
  v.jsonDrop();
  expect([let_go, v.jsonNow("result")]).toEqual([1, null]);
});

test("Summary has the start of a JSON input and output in colours, and nothing to fold", async () => {
  const { rest } = await pane("summary", { out: OUT });
  const c = await rest();
  const ink = jsonInks(theme, theme.raised);
  const from = c.slice(idx(c, "th-traj-sum-input-text"));
  expect(words(c, "th-traj-sum-input-text").slice(0, 5)).toEqual(["{", '"shop"', ": ", '"north"', "}"]);
  const i = from.findIndex((e) => e[0] === "child" && e[1] === '"shop"');
  expect(from.slice(0, i).findLast((e) => e[0] === "text_color")[1]).toBe(ink.name);
  expect(words(c, "th-traj-sum-result-text")).toContain('"cup-12"');
  expect(c.filter((e) => e[0] === "id" && String(e[1]).includes("-fold-"))).toEqual([]);
});

test("Summary says there is more wherever the coloured start leaves something out, and colours an input it has only the start of", () => {
  const of = (c, cols = 40) => summaryOf({ r: { key: "r", tool: "x", text: "" }, c: { st: "ok", err: false, lines: 1, out: "ok", ...c, view: callView({ st: "ok", err: false, lines: 1, out: "ok", ...c }, false) }, steps: [], timing: null, tabs: ["input", "result"], cols }).parts[0];
  // 237 characters fit 6 rows of 40 as plain text; in colours, a name moves to the next line whole.
  for (let n = 180; n < 260; n++) {
    const p = of({ input: "x", whole: JSON.stringify({ a: "b".repeat(20), names: "c".repeat(n - 40), d: 1 }), wholeLen: n });
    const said = p.json.map((l) => l.s.map((x) => x[1]).join("")).join("");
    expect([n, p.cut]).toEqual([n, said.endsWith("…")]);
  }
  expect(of({ input: "x", whole: JSON.stringify({ a: 1 }, null, 2), wholeLen: 10 })).toMatchObject({ cut: false, left: 0 });
  expect(of({ input: "x", whole: JSON.stringify(Array.from({ length: 30 }, (_, i) => i), null, 2), wholeLen: 200 })).toMatchObject({ cut: true, left: null });
  // An input known only by its first 400 characters ends inside a text.
  const start = JSON.stringify({ note: "d".repeat(900) }).slice(0, 400);
  const p = of({ input: start }, 100);
  expect([p.say, p.json?.at(-1).s.at(-1)[1]]).toEqual(["The summary only", "…"]);
});
