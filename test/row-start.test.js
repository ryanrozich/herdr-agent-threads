// bun test: a step that began an hour or more into its turn shows its start on one line in the
// Inspector's list: the column is as wide as the list's longest turn needs (ledger.js startWidth
// and startCol), its text never wraps, and the row's words give up the room (detail.js rowCols).
// Made-up turns only.
import { test, expect } from "bun:test";
import { frame, H, scripted, setup } from "./render-harness.js";
import { ledgerTotals, startCol, startText, startWidth, START_W } from "../mods/agent-threads/ledger.js";
import { rowCols } from "../mods/agent-threads/detail.js";

setup();

const MIN = 60000;

test("The start column is 40 px until a time has seven characters, then as wide as the time", () => {
  expect(START_W).toBe(40);
  expect([0, 59 * MIN + 59000].map(startWidth)).toEqual([40, 40]);
  expect(startText(66 * MIN + 39000)).toBe("1:06:39");
  // Seven characters of 11.5 px monospace take 48.3 px: over the 40 the column had.
  expect(startWidth(66 * MIN + 39000)).toBe(53);
  expect(startWidth(60 * MIN)).toBe(53);
  expect(startWidth(12 * 60 * MIN)).toBe(60);
  // A width for every time holds the time: 6.9 px a character.
  for (const ms of [1000, 59 * MIN, 61 * MIN, 600 * MIN, 6000 * MIN]) expect(startWidth(ms)).toBeGreaterThanOrEqual(startText(ms).length * 6.9);
  expect([startWidth(null), startWidth(Number.NaN), startWidth(-5)]).toEqual([40, 40, 40]);
});

test("A list's start column goes by its longest turn", () => {
  const head = (span) => ({ kind: "trh", key: `0:${span}`, calls: 0, span, cnt: {} });
  expect(startCol(ledgerTotals([head(9000), head(59 * MIN)]))).toBe(40);
  expect(startCol(ledgerTotals([head(9000), head(66 * MIN), head(2000)]))).toBe(53);
  // A turn with no times, and no totals at all.
  expect(startCol(ledgerTotals([head(null)]))).toBe(40);
  expect([startCol(null), startCol({})]).toEqual([40, 40]);
  // The same totals with a turn more (a build adds headings as it goes) are measured again.
  const t = ledgerTotals([head(9000)]);
  expect(startCol(t)).toBe(40);
  t.heads.push(head(61 * MIN));
  expect(startCol(t)).toBe(53);
});

test("A row's words give the wider start its room", () => {
  const narrow = rowCols(600, { start: true, bar: true }, "Bash");
  expect(rowCols(600, { start: true, bar: true, startW: 40 }, "Bash")).toBe(narrow);
  // 13 px more for the start is two columns fewer (7.2 px each), rounded down.
  expect(rowCols(600, { start: true, bar: true, startW: 53 }, "Bash")).toBe(narrow - 2);
  // With no start column its width counts for nothing.
  expect(rowCols(400, { startW: 53 }, "Bash")).toBe(rowCols(400, {}, "Bash"));
});

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// A session of two turns in a 600 px Inspector: the first ran `long` seconds with a call that
// began `begin` seconds into it. Each row's element calls in the last frame, by the row's key.
async function listOf(long, begin) {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Run the long job", ts: at(0) }, { k: "u", n: "Bash", id: "toolu_1", in: "bun run soak", ts: at(1) }, { k: "x", id: "toolu_1", ts: at(begin - 1), f: false },
    { k: "u", n: "Bash", id: "toolu_2", in: "bun run report", ts: at(begin) }, { k: "x", id: "toolu_2", ts: at(begin + 5), f: false }, { k: "t", t: "Done." }, { k: "d", ms: long * 1000, ts: at(long) },
    { k: "p", o: "human", t: "And a quick one", ts: at(long + 10) }, { k: "u", n: "Read", id: "toolu_3", in: "notes.md", ts: at(long + 12) }, { k: "x", id: "toolu_3", ts: at(long + 13), f: false },
    { k: "t", t: "Read." }, { k: "d", ms: 5000, ts: at(long + 15) },
  ]);
  v.debug = false;
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.tdetail = false;
  v.rootH = 720;
  const drawn = new Map();
  const real = v.ledgerRow;
  v.ledgerRow = function (t, r, ...rest) {
    const from = H.rec?.length ?? 0;
    const out = real.call(this, t, r, ...rest);
    if (H.rec) drawn.set(r?.key, H.rec.slice(from));
    return out;
  };
  frame(v, cx);
  return { rows: v.ledgerRows().filter((r) => r.kind === "tr"), drawn };
}
// The start column of a row as drawn: its width, whether it may wrap, and its text.
function startOf(calls) {
  const i = calls.findIndex((e) => e[0] === "child" && typeof e[1] === "string" && /^\d+:\d\d(:\d\d)?$/.test(e[1]));
  if (i < 0) return null;
  const own = calls.slice(0, i);
  const from = own.findLastIndex((e) => e[0] === "flex_none");
  return { w: own.slice(from).find((e) => e[0] === "w")?.[1], nowrap: own.slice(from).some((e) => e[0] === "whitespace_nowrap"), text: calls[i][1] };
}

test("A step 1:06:39 into its turn has its time on one line, in a column wide enough for it", async () => {
  const { rows, drawn } = await listOf(4000, 3999);
  const late = rows.find((r) => r.text === "bun run report");
  expect(startOf(drawn.get(late.key))).toEqual({ w: 53, nowrap: true, text: "1:06:39" });
  // Every row of the list has the same column, the short turn's too, so the marks stay in a line.
  const all = rows.map((r) => startOf(drawn.get(r.key))).filter(Boolean);
  expect(all.length).toBeGreaterThan(4);
  expect(new Set(all.map((s) => s.w))).toEqual(new Set([53]));
  expect(all.every((s) => s.nowrap)).toBe(true);
});

test("A list whose turns all ran under an hour keeps the 40 px column", async () => {
  const { rows, drawn } = await listOf(3599, 3590);
  const late = rows.find((r) => r.text === "bun run report");
  expect(startOf(drawn.get(late.key))).toEqual({ w: 40, nowrap: true, text: "59:50" });
});
