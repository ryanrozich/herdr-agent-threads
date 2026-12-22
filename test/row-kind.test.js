// bun test: from 900 px an Inspector row starts with its kind's word on a tinted pill, and under
// 900 px with the kind's icon on its small tinted square: the form and the column as data
// (ledger.js rowMark, TAG_W), the words' columns (detail.js rowCols), and the rows as drawn on
// the render harness. Made-up calls only.
import { test, expect } from "bun:test";
import { frame, H, handlerAfterId, scripted, setup } from "./render-harness.js";
import { LEDGER_KINDS, MARK_W, TAG_W, WIDE_MIN, rowMark, tagWidth, trajInks } from "../mods/agent-threads/ledger.js";
import { rowCols } from "../mods/agent-threads/detail.js";
import { alpha } from "../mods/agent-threads/ui.js";

setup();

test("A row's mark is the icon square under 900 px and the kind's word from 900 px", () => {
  expect(WIDE_MIN).toBe(900);
  expect([rowMark(899), rowMark(900), rowMark(1440)]).toEqual([{ form: "icon", w: 16 }, { form: "word", w: TAG_W }, { form: "word", w: TAG_W }]);
  expect([rowMark(0), rowMark(Number.NaN), rowMark(undefined)].map((m) => m.form)).toEqual(["icon", "icon", "icon"]);
  expect(MARK_W).toBe(16);
});

test("Every kind has a word, and the column holds the longest", () => {
  const tags = Object.values(LEDGER_KINDS).map((k) => k.tag);
  expect(tags.every((x) => typeof x === "string" && x.length > 0)).toBe(true);
  for (const x of tags) expect(tagWidth(x)).toBeLessThanOrEqual(TAG_W);
  // "Subagent", eight characters of 11 px text and the pill's 12 px of padding.
  expect([tagWidth("Subagent"), TAG_W]).toEqual([67, 67]);
  expect([LEDGER_KINDS.you.tag, LEDGER_KINDS.context.tag, LEDGER_KINDS.text.tag, LEDGER_KINDS.tool.tag, LEDGER_KINDS.failed.tag]).toEqual(["User", "Context", "Model", "Tool", "Failed"]);
});

test("A row's words give the word its room: 51 px, seven columns", () => {
  const cols = { start: true, bar: true };
  const icon = rowCols(700, cols, "Edit");
  expect(icon).toBe(61);
  expect(rowCols(700, { ...cols, markW: TAG_W }, "Edit")).toBe(54);
  // The icon square's own width, or none given, takes nothing more.
  expect([rowCols(700, { ...cols, markW: 16 }, "Edit"), rowCols(700, { ...cols, markW: undefined }, "Edit")]).toEqual([icon, icon]);
});

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// One turn with a message, a text, a call, a failed call and a reply, in an Inspector w px wide:
// in the Chat's own pane, or in a pane of its own on the right or along the bottom. Each row's
// element calls in the last frame, by the row's key.
async function listOf(w, { pane = false, bottom = false } = {}) {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Fix the cart total", ts: at(0) }, { k: "t", t: "Looking at the cart." },
    { k: "u", n: "Read", id: "toolu_1", in: "src/cart/totals.ts", ts: at(1) }, { k: "x", id: "toolu_1", ts: at(2), f: false },
    { k: "u", n: "Bash", id: "toolu_2", in: "bun test cart", ts: at(3) }, { k: "x", id: "toolu_2", ts: at(9), f: true },
    { k: "t", t: "The rounding was wrong." }, { k: "d", ms: 20000, ts: at(20) },
  ]);
  v.debug = false;
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = pane || bottom;
  v.trajDock = bottom ? "bottom" : "right";
  v.tdetail = false;
  v.rootH = 720;
  const drawn = new Map();
  const real = v.ledgerRow;
  v.ledgerRow = function (t, r, ...rest) {
    const from = H.rec?.length ?? 0;
    const out = real.call(this, t, r, ...rest);
    if (H.rec) drawn.set(r?.key, { t, cols: rest[1], calls: H.rec.slice(from) });
    return out;
  };
  const c = frame(v, cx);
  return { v, cx, c, drawn, rows: v.ledgerRows().filter((r) => r.kind === "tr") };
}
const words = (calls) => calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const tagOf = (lk) => LEDGER_KINDS[lk].tag;
// Whether a row drew the 16 px tinted square of the icon form.
const square = (calls) => calls.some((e, i) => e[0] === "size" && e[1] === 16 && calls[i + 1]?.[0] === "rounded");
// The colour of the text set last before a word.
const inkOf = (calls, word) => calls.slice(0, calls.findIndex((e) => e[0] === "child" && e[1] === word)).filter((e) => e[0] === "text_color").at(-1)?.[1];

test("At 900 px each row starts with its kind's word in the kind's colour, and no icon square", async () => {
  const { drawn, rows } = await listOf(900);
  expect(rows.map((r) => r.lk)).toEqual(["you", "text", "tool", "failed", "reply"]);
  for (const r of rows) {
    const d = drawn.get(r.key);
    const tag = tagOf(r.lk);
    const dark = true;
    const ink = trajInks(d.t, dark)[LEDGER_KINDS[r.lk].ink];
    expect([r.lk, words(d.calls).filter((x) => x === tag).length]).toEqual([r.lk, 1]);
    expect([r.lk, square(d.calls)]).toEqual([r.lk, false]);
    expect([r.lk, inkOf(d.calls, tag)]).toEqual([r.lk, ink]);
    // The pill's tint is the same ink at 16%, in a column TAG_W px wide.
    expect(d.calls).toContainEqual(["bg", alpha(ink, 0.16)]);
    expect(d.calls).toContainEqual(["w", TAG_W]);
  }
  // A failed call's word is in the blocked colour.
  const failed = drawn.get(rows.find((r) => r.lk === "failed").key);
  expect(inkOf(failed.calls, "Failed")).toBe(failed.t.blocked);
  // The words have the columns the word leaves.
  expect(drawn.get(rows[2].key).cols.markW).toBe(TAG_W);
});

test("At 899 px each row starts with the icon square and no word", async () => {
  const { drawn, rows } = await listOf(899);
  for (const r of rows) {
    const d = drawn.get(r.key);
    expect([r.lk, square(d.calls)]).toEqual([r.lk, true]);
    expect([r.lk, words(d.calls).includes(tagOf(r.lk))]).toEqual([r.lk, false]);
    expect(d.cols.markW).toBeUndefined();
  }
});

test("The pane's width decides in a pane of its own, on the right and along the bottom", async () => {
  for (const [w, opts, word] of [[900, { pane: true }, true], [899, { pane: true }, false], [1440, { bottom: true }, true], [900, { bottom: true }, true], [899, { bottom: true }, false], [600, { bottom: true }, false]]) {
    const { drawn, rows } = await listOf(w, opts);
    const d = drawn.get(rows[2].key);
    expect([w, opts, words(d.calls).includes("Tool"), square(d.calls)]).toEqual([w, opts, word, !word]);
  }
});

test("A 1 px size change across 900 px counts both ways, in every pane", async () => {
  for (const opts of [{}, { pane: true }, { bottom: true }]) {
    for (const [from, to] of [[900, 899], [899, 900]]) {
      const { v, cx, c, drawn, rows } = await listOf(from, opts);
      handlerAfterId(c, "threads-root", "on_size_change")({ width: to, height: 720 }, cx);
      expect([opts, from, v.paneW]).toEqual([opts, from, to]);
      frame(v, cx);
      expect([opts, to, words(drawn.get(rows[2].key).calls).includes("Tool")]).toEqual([opts, to, to === 900]);
    }
  }
});
