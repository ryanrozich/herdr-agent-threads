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
  // Ending anywhere in a number, a word or an escape.
  const all = String.raw`{"a":[-10.25E+17,1e5,true,null],"\u00e9\n":"\\x\"\u12aF"}`;
  for (let n = 1; n <= all.length; n++) expect([n, jsonPieces(all.slice(0, n), true)?.map((p) => p[1]).join("")]).toEqual([n, all.slice(0, n)]);
  expect(kinds("[2.5E-", true)).toEqual(["mark:[", "num:2.5E-"]);
  for (const x of ["[1.", "[1e]", "[1.]", String.raw`["\x"]`, String.raw`["\u12"]`]) expect([x, jsonRows(x)]).toEqual([x, null]);
  expect([jsonRows('\ufeff{"a":1}'), jsonPeek('\ufeff{"a":1}', 40, 6)]).toEqual([null, null]);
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
    // No emoji is cut in two.
    for (const l of lines) expect(l.text.isWellFormed()).toBe(true);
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
  // Wide characters are measured one by one, so a step has fewer of them: many short texts, and lines
  // of 200 columns.
  const texts = JSON.stringify(Array.from({ length: 640 }, () => "两个杯子在架子上，".repeat(22)));
  let n = 0;
  const count = (g) => { n = 0; for (;;) { n++; const r = g.next(); if (r.done) return r.value; } };
  const rows = count(rowsIn(texts));
  expect(n).toBeGreaterThan(8);
  count(linesIn(rows, new Set(), 200));
  expect(n).toBeGreaterThan(15);
  // So are signs of one column that a text of plain letters does not have, and an emoji's two halves.
  for (const [x, few] of [["\ufffd", 20], ["🙂", 20]]) {
    count(linesIn(jsonRows(JSON.stringify([x.repeat(131000 / x.length)])), new Set(), 400));
    expect([x, n > few]).toEqual([x, true]);
  }
});

const at = (n) => new Date(Date.UTC(2026, 10, 1, 9, 0) + n * 1000).toISOString();
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
const words = (c, id) => c.slice(idx(c, id)).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

// One call in the Inspector with its detail open on a tab, its entry put in hand as a read leaves
// it. whole: the texts of the pages, where the entry has only their start. tick(): the 120 ms timer.
// says: whether Herdr says where the view is (view.y px down, 400 px tall), as it does from 0.1.18 on.
async function pane(tab, entry, { whole = {}, width = 900, says = true } = {}) {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Count the shelf", ts: at(0) }, { k: "u", n: "mcp__stock__list", id: "toolu_1", in: "north", ts: at(1) }, { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: at(9) }]);
  Object.assign(v, { debug: false, width, paneW: width, rootH: 720, tlistH: 526 });
  // The look for the tools' definitions, once a session (schemaview.js), is work of its own for the timer.
  v.schemaBusy = () => false;
  v.enterTraj();
  Object.assign(v, { tdetail: true, dtab: tab });
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  frame(v, cx);
  const put = (over) => { const c = { st: "ok", input: "north", whole: '{"shop":"north"}', wholeLen: 16, out: "ok", lines: 1, err: false, ...over }; v.calls.set(v.dwant.key, { ...c, view: callView(c, false) }); };
  put(entry);
  const view = { y: 0 };
  let released = 0;
  const tickJson = v.jsonTick;
  v.jsonTick = function (cx, w, c, make) { return tickJson.call(this, cx, w, c, () => Object.assign(make(), { release() { released++; } }, says ? { offset: () => ({ x: 0, y: view.y }), viewport_size: () => ({ width: 500, height: 400 }), content_size: () => ({ width: 500, height: 200000 }) } : {})); };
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
  return { v, cx, put, reads, rest, view, released: () => released, tick: () => { asked = 0; timer(cx); return asked; }, draw: () => frame(v, cx) };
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

// What comes over a link that another pane opened comes in that pane's timer, and a task begun in there is
// that pane's: its draws go there, and it ends with it (ownpane.js).
test("a long JSON output that comes over another pane's link is laid out and drawn in its own pane, also when that one closes", async () => {
  const big = JSON.stringify({ items: Array.from({ length: 1500 }, (_, i) => ({ sku: `cup-${i}`, count: i })) });
  for (const pages of [1, 3]) {
    const { v, cx, rest } = await pane("result", { out: big.slice(0, 24576), outMore: true });
    let theirs = false;
    const begun = [];
    const mine = cx.spawn;
    cx.spawn = (fn) => {
      begun.push(theirs ? "other" : "own");
      return theirs ? fn({ ...cx, notify() {}, sleep: () => new Promise(() => {}) }) : mine.call(cx, fn);
    };
    const asked = [];
    const step = Math.ceil(big.length / pages);
    // What goes on at once after the answer is still in the other pane's timer.
    const after = async () => { for (let i = 0; i < 40; i++) await null; theirs = false; };
    v.pageRead = async (_w, _part, key) => {
      asked.push(theirs ? "other" : "own");
      await new Promise((r) => setTimeout(r, 1));
      theirs = true;
      after();
      const from = Number(key) || 0;
      return { text: big.slice(from, from + step), next: from + step < big.length ? String(from + step) : null, lines: 1 };
    };
    await rest();
    expect([asked, begun.includes("other")]).toEqual([Array(pages).fill("own"), false]);
    expect(shown(v, "result")).toHaveLength(6004);
  }
});

test("a long JSON output is read whole and only the lines in view are drawn; one over the limit stays in pages", async () => {
  const big = JSON.stringify({ items: Array.from({ length: 1500 }, (_, i) => ({ sku: `cup-${i}`, count: i })) });
  const { v, cx, rest, reads, tick, view } = await pane("result", { out: big.slice(0, 24576), outMore: true }, { whole: { out: big } });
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
  view.y = 40000;
  expect([v.fastBusy(), tick()]).toEqual([true, 1]);
  c = await rest();
  expect(drawn(c)).toContain('"cup-526"');
  expect(drawn(c)).not.toContain('"cup-1"');
  // The scroll area follows the JSON's own handle, and the spaces above and below stand for the rest.
  expect(c.filter((y) => y[0] === "track_scroll").at(-1)[1]).toBe(e.handle);
  const inside = c.slice(idx(c, "th-traj-out-json")).filter((y) => y[0] === "h").map((y) => y[1]);
  const [above, below] = [inside.find((y) => y !== 19), inside.findLast((y) => y !== 19 && y > 1000)];
  expect(above + below + e.drawn.b * 19 - e.drawn.a * 19).toBe(6004 * 19);
  expect(above).toBe(e.drawn.a * 19);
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
  const { v, cx, put, rest, tick, released } = await pane("result", { out: OUT });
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
  // Nothing is kept once the pane is let go of.
  v.forget();
  expect([released() > 0, v.djson ?? null]).toEqual([true, null]);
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

// Lets a test hold a read's answer: answers.shift()(text) gives the oldest one.
function held(v) {
  const answers = [];
  v.pageRead = () => new Promise((ok) => { answers.push((text) => ok({ text, next: null, lines: 1 })); });
  return answers;
}
const many = (n, name = "cup") => JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ sku: `${name}-${i}`, count: i })) });
const some = (text) => ({ out: text.slice(0, 24576), outMore: true });

test("a long text whose 200th or 2,000th character is a decimal point is JSON like any other", async () => {
  for (const [place, long] of [[199, false], [1999, true]]) {
    const pad = '{"pad":"","price":1.25,"items":'.indexOf(".");
    const text = `{"pad":"${"p".repeat(place - pad)}","price":1.25,${many(long ? 1500 : 300).slice(1)}`;
    expect(text[place]).toBe(".");
    const { v, rest } = await pane("result", long ? some(text) : { out: text }, { whole: { out: text } });
    await rest();
    expect(shown(v, "result")).toContain('"price": 1.25,');
    expect(v.fastBusy()).toBe(v.jsonBusy());
  }
});

test("of a call read again and again, only the newest text's rows are drawn, whichever read ends first", async () => {
  const { v, cx, put, rest, tick, draw } = await pane("result", some(many(1500)), { whole: { out: many(1500) } });
  await rest();
  const answers = held(v);
  put(some(many(1400, "plate")));
  tick();
  // The rows before stay, and a press folds them, while the new text is read.
  draw();
  expect(shown(v, "result")).toHaveLength(6004);
  const pauses = [];
  cx.sleepHook = () => new Promise((r) => pauses.push(r));
  v.jsonFold(v.jsonNow("result"), 0, cx);
  put(some(many(1300, "bowl")));
  tick();
  expect(answers).toHaveLength(2);
  answers[1]('{"small":true}');
  await new Promise((r) => setTimeout(r, 0));
  answers[0](many(1400, "plate"));
  cx.sleepHook = null;
  for (let i = 0; i < 50; i++) { pauses.splice(0).forEach((r) => { r(); }); await new Promise((r) => setTimeout(r, 0)); }
  await rest();
  expect(shown(v, "result")).toEqual(["{", '"small": true', "}"]);
});

test("a layout still running for the rows before does not land on the new ones", async () => {
  const { v, cx, put, rest, tick, draw } = await pane("result", some(many(1500)), { whole: { out: many(1500) } });
  await rest();
  const answers = held(v);
  put(some(many(1400, "plate")));
  tick();
  draw();
  expect(shown(v, "result")).toHaveLength(6004);
  const pauses = [];
  cx.sleepHook = () => new Promise((r) => pauses.push(r));
  v.jsonFold(v.jsonNow("result"), 3, cx);
  expect(pauses.length).toBeGreaterThan(0);
  answers[0]('{"small":true}');
  cx.sleepHook = null;
  await new Promise((r) => setTimeout(r, 0));
  pauses.splice(0).forEach((r) => { r(); });
  for (let i = 0; i < 100; i++) await new Promise((r) => setTimeout(r, 0));
  await rest();
  expect(shown(v, "result")).toEqual(["{", '"small": true', "}"]);
});

test("a long text that grew only past its first part is read again", async () => {
  const [one, two] = [many(1500), many(1510)];
  const { v, put, rest } = await pane("result", { ...some(one), chars: one.length }, { whole: { out: one } });
  await rest();
  v.pageRead = async () => ({ text: two, next: null, lines: 1 });
  put({ ...some(two), chars: two.length });
  await rest();
  expect(shown(v, "result")).toHaveLength(6044);
});

test("a Herdr that does not say where the view is shows a long JSON text in pages, with their buttons, and a short one in colours", async () => {
  const text = many(1500);
  const { v, rest } = await pane("result", some(text), { whole: { out: text }, says: false });
  await rest();
  expect([v.jsonNow("result"), v.dpage?.result != null]).toEqual([null, true]);
  const short = await pane("result", { out: OUT }, { says: false });
  await short.rest();
  expect(shown(short.v, "result")).toHaveLength(10);
});

test("a read that fails after the view has moved leaves the pages, and nothing left to do", async () => {
  const { v, put, tick, draw, rest, view } = await pane("result", some(many(1500)), { whole: { out: many(1500) } });
  await rest();
  v.pageRead = () => new Promise((_, no) => { v.failRead = no; });
  put(some(many(1400, "plate")));
  tick();
  draw();
  view.y = 40000;
  v.failRead(new Error("gone"));
  await new Promise((r) => setTimeout(r, 0));
  v.pageRead = async () => ({ text: "x", next: null, lines: 1 });
  await rest();
  expect([v.jsonNow("result"), v.jsonBusy(), tick(), tick()]).toEqual([null, false, 0, 0]);
});

test("a text that comes back the same with another size keeps its folds", async () => {
  const text = many(1500);
  const { v, cx, put, rest } = await pane("result", { ...some(text), chars: text.length }, { whole: { out: text } });
  await rest();
  v.jsonFold(v.jsonNow("result"), 1, cx);
  await rest();
  expect(shown(v, "result")).toHaveLength(3);
  put({ ...some(text), chars: text.length + 1 });
  await rest();
  expect(shown(v, "result")).toHaveLength(3);
});

test("Summary says there is more only of an input summary that is cut", () => {
  const short = '{"city":"Oslo","days":3}';
  const input = (text) => {
    const c = { st: "ok", input: text, out: "ok", lines: 1, err: false };
    const view = { ...callView(c, false), summary: true };
    return summaryOf({ r: { key: "k", tool: true, text }, c: { ...c, view }, steps: [], timing: null, tabs: ["input", "result"], cols: 60 }).parts.find((x) => x.tab === "input");
  };
  const words = (x) => x.json.map((l) => l.s.map((y) => y[1]).join("")).join("\n");
  expect([input(short).cut, words(input(short)).includes("…")]).toEqual([false, false]);
  const long = JSON.stringify({ note: "cups ".repeat(200) }).slice(0, 400);
  expect([input(long).cut, words(input(long)).endsWith("…")]).toEqual([true, true]);
});
