// bun test: a closed turn whose reply is very long is one row, hundreds of screens high. Herdr
// stops the draw that splits its text, and the row must neither be stopped again and again nor
// leave the list empty while it waits (longrow.js). On the render harness.
import { afterEach, test, expect } from "bun:test";

import { H, fixture, pane, setup, makeCx, theme } from "./render-harness.js";
import { mdChunks } from "../mods/agent-threads/ui.js";

setup();
// After the harness, which stands in for Herdr's own modules.
const { plainMd, splitOn } = await import("../mods/agent-threads/longrow.js");

const real = performance.now;
afterEach(() => { performance.now = real; });

const para = (i) => `Part ${i}. ${"The cart total is checked again after each change of the tax rate. ".repeat(8)}`;
const TEXT = Array.from({ length: 350 }, (_, i) => para(i)).join("\n\n");
const H_ROW = 77400;

// The pane with one long reply among its rows, drawn with the row's top y px under the list's top.
async function longPane(high = H_ROW) {
  const { v } = await pane(fixture("--extra", "2"));
  const rows = v.rows().slice();
  const i = rows.findIndex((r) => r.kind === "turn" && r.shape?.md);
  expect(i).toBeGreaterThanOrEqual(0);
  const r = rows[i] = { ...rows[i], shape: { ...rows[i].shape, md: TEXT } };
  const slots = rows.map((_, k) => (k === i ? high : 40));
  v.listH = 800;
  v.noteTopDay = () => {}; // asks for a draw of its own here, as the place is set by hand
  const cx = makeCx();
  const draw = (y) => {
    v.offNow = () => i * 40 - y;
    const own = [];
    H.rec = own;
    try { v.listItems(theme, rows, slots, { start: i, end: i + 1 }, true, false, cx); } finally { H.rec = null; }
    const words = own.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
    return {
      views: own.filter((e) => e[0] === "TextView" && String(e[1]).includes(r.key)).length,
      text: words.find((w) => w.includes("The cart total")) ?? "",
      foot: own.filter((e) => e[0] === "justify_end").length,
      pad: Math.max(0, ...own.filter((e) => e[0] === "pt").map((e) => e[1])),
      words,
    };
  };
  const stop = (lite) => { v.drawingRow = { key: r.key, lite }; };
  return { v, cx, r, draw, stop };
}

test("a long text is split in steps, and a stopped draw goes on where the last one came to", () => {
  let clock = 0;
  performance.now = () => (clock += 7);
  const p = { drawingRow: { key: "0:1" } };
  let parts = null;
  let draws = 0;
  const at = [];
  while (!parts && draws < 100) { parts = splitOn(p, TEXT); draws++; at.push(p.mdJobs.get(TEXT)?.at ?? TEXT.length); }
  expect(draws).toBeGreaterThan(2);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(new Set(at).size).toBe(at.length);
  expect(p.splitDue).toBe(true);
  expect(parts.join("\n\n").replace(/\n+/g, "\n")).toBe(TEXT.replace(/\n+/g, "\n"));
  expect(Math.max(...parts.map((x) => x.length))).toBeLessThanOrEqual(3500);
  expect(p.mdJobs.size).toBe(0);
});

test("out of a row's draw the split goes on to the end, and a shorter text splits as before", () => {
  let clock = 0;
  performance.now = () => (clock += 7);
  expect(splitOn({}, TEXT).length).toBeGreaterThan(50);
  const short = TEXT.slice(0, 15000);
  expect(splitOn({ drawingRow: {} }, short)).toEqual(mdChunks(short));
});

test("a step ends at no blank line inside fenced code", () => {
  const code = `\`\`\`js\n${"const a = 1;\n\n".repeat(1500)}\`\`\``;
  const text = `${para(0)}\n\n${code}\n\n${TEXT}`;
  const whole = mdChunks(text);
  const fenced = (list) => list.filter((x) => x.includes("const a = 1;"));
  const got = splitOn({}, text);
  expect(fenced(got).length).toBe(fenced(whole).length);
  for (const x of fenced(got)) expect((x.match(/^```/gm) ?? []).length % 2).toBe(0);
});

test("a long row draws plain text until it is split, asks for the next draw, and then has its Markdown", async () => {
  const c = await longPane();
  let clock = real.call(performance);
  performance.now = () => (clock += 7);
  const first = c.draw(30);
  expect(first.views).toBe(0);
  expect(first.text.startsWith("Part 0. ")).toBe(true);
  // The place on screen is the same in the second draw, so only the split asks for another.
  c.v.stickyDue = false;
  expect(c.draw(30).views).toBe(0);
  expect(c.v.stickyDue).toBe(true);
  let last = first;
  for (let k = 0; k < 60 && !last.views; k++) last = c.draw(30);
  expect(last.views).toBeGreaterThan(50);
  expect(last.text).toBe("");
  c.v.stickyDue = false;
  c.draw(30);
  expect(c.v.stickyDue).toBe(false);
});

test("a stopped long row shows its text from the top when its top is in view, not at its foot", async () => {
  const c = await longPane();
  c.stop(false);
  const got = c.draw(30);
  expect(c.v.cutRows.get(c.r.key)).toMatchObject({ n: 1, blank: false });
  expect(got.text.startsWith("Part 0. ")).toBe(true);
  expect(got.text.length).toBeLessThanOrEqual(12000);
  expect(got.words.length).toBeGreaterThan(1);
});

test("a stopped long row shows the part the reader is at: the middle in its place, the end at the foot", async () => {
  const c = await longPane();
  c.stop(false);
  const mid = c.draw(-H_ROW / 2);
  const n = Number(/Part (\d+)\./.exec(mid.text)[1]);
  expect(n).toBeGreaterThan(160);
  expect(n).toBeLessThan(175);
  expect(mid.pad).toBeGreaterThan(H_ROW / 2 - 1600);
  expect(mid.pad).toBeLessThanOrEqual(H_ROW / 2);
  const end = c.draw(-H_ROW + 700);
  expect(end.text.endsWith(para(349))).toBe(true);
  expect(end.pad).toBeLessThan(100);
  // At the row's foot, one more than where the same row stands at its top.
  expect(end.foot).toBe(c.draw(30).foot + 1);
});

test("the end of a long row not split yet stands at its foot as well", async () => {
  const c = await longPane();
  let clock = real.call(performance);
  performance.now = () => (clock += 7);
  const end = c.draw(-H_ROW + 700);
  expect(end.views).toBe(0);
  expect(end.text.endsWith(para(349))).toBe(true);
  const top = c.draw(30);
  expect(top.views).toBe(0);
  expect(end.foot).toBe(top.foot + 1);
});

test("a long row whose height is only guessed yet, and short, shows its start, and no more than a part", async () => {
  const c = await longPane(757);
  c.stop(false);
  const got = c.draw(31);
  expect(got.text.startsWith("Part 0. ")).toBe(true);
  expect(got.text.length).toBeLessThanOrEqual(12000);
});

test("a long row stopped in its plain form too still shows its text", async () => {
  const c = await longPane();
  c.stop(true);
  const got = c.draw(30);
  expect(c.v.cutRows.get(c.r.key)).toMatchObject({ n: 1, blank: true });
  expect(got.text.startsWith("Part 0. ")).toBe(true);
});

test("the reply is measured out of view only once its text is split, a few steps in each draw", async () => {
  const row = (x) => `|${` ${x} |`.repeat(8)}`;
  const wide = `${row("name")}\n${row("---")}\n${row("a cell with many words in it, one after the other")}`;
  for (const text of [TEXT, `${TEXT}\n\n${wide}\n\n${TEXT}`]) {
    const c = await longPane();
    const part = { kind: "cmd", key: `cmd:${c.r.key}`, turn: c.r.turn, md: text };
    c.v.pw = () => 1400; // room for a table wider than the reading line
    expect(c.v.tableExtra(part) > 0).toBe(text !== TEXT);
    let clock = real.call(performance);
    performance.now = () => (clock += 3);
    const measured = () => {
      const from = c.v.renderAt = clock;
      c.v.probeTries = new Map([["k", 1]]);
      c.v.probing = { keys: ["k"], begun: 0, inPart: false, from: 0, end: 0, alone: true };
      H.rec = [];
      c.v.probe(theme, [[part, "sig"]]);
      const n = H.rec.filter((e) => e[0] === "TextView").length;
      H.rec = null;
      expect(clock - from).toBeLessThan(60); // the clock goes on by 3 at each look
      return n;
    };
    expect(measured()).toBe(0);
    // Not reached, so it is no try, of which a part has three.
    expect(c.v.probeTries.size).toBe(0);
    let draws = 1;
    while (!measured() && draws < 100) draws++;
    expect(draws).toBeGreaterThan(3);
    expect(draws).toBeLessThan(60);
    performance.now = real;
  }
});

test("a short text is drawn plainly in full, as before", () => {
  const own = [];
  H.rec = own;
  plainMd({ plainAt: { y: 0, h: 100, H: 800, long: false, foot: true } }, "one\ntwo");
  H.rec = null;
  expect(own.filter((e) => e[0] === "child").map((e) => e[1])).toEqual(["one\ntwo"]);
});
