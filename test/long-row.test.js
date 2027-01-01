// bun test: a closed turn whose reply is very long is one row, hundreds of screens high. Herdr
// stops the draw that splits its text, and the row must neither be stopped again and again nor
// leave the list empty while it waits (longrow.js). On the render harness.
import { afterEach, test, expect } from "bun:test";

import { H, fixture, pane, setup, makeCx, theme } from "./render-harness.js";
import { mdChunks, ROW, rowHeight, splitTables } from "../mods/agent-threads/ui.js";

setup();
// After the harness, which stands in for Herdr's own modules.
const { plainMd, splitOn, textsReady } = await import("../mods/agent-threads/longrow.js");

const real = performance.now;
afterEach(() => { performance.now = real; });

const para = (i) => `Part ${i}. ${"The cart total is checked again after each change of the tax rate. ".repeat(8)}`;
const TEXT = Array.from({ length: 350 }, (_, i) => para(i)).join("\n\n");
const H_ROW = 77400;

// The pane with one long reply among its rows, drawn with the row's top y px under the list's top.
async function longPane(high = H_ROW, md = TEXT, ask = null) {
  const { v } = await pane(fixture("--extra", "2"));
  const rows = v.rows().slice();
  const i = rows.findIndex((r) => r.kind === "turn" && r.shape?.md);
  expect(i).toBeGreaterThanOrEqual(0);
  const r = rows[i] = { ...rows[i], shape: { ...rows[i].shape, md } };
  if (ask) { r.turn = { ...r.turn, prompt: ask.text }; r.shape.p = ask.lines; }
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
      longest: words.reduce((a, w) => (w.length > a.length ? w : a), ""),
      end: v.plainAt.foot,
      heights: own.filter((e) => e[0] === "h").map((e) => e[1]),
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

// Steps taken on a clock that gives each draw one or two: how many draws, and the chunks.
function steps(text) {
  let clock = 0;
  performance.now = () => (clock += 7);
  const p = { drawingRow: {} };
  let parts = null;
  let draws = 0;
  while (!parts && draws < 200) { parts = splitOn(p, text); draws++; }
  performance.now = real;
  return { parts, draws };
}
const CODE = Array.from({ length: 6000 }, (_, i) => (i % 3 ? `  a${i};` : "")).join("\n");

test("a long code block is split in steps too, each piece a block of its own", () => {
  for (const mark of ["```", "  ~~~~"]) {
    const text = `${para(0)}\n\n${mark}js\n${CODE}\n${mark}\n\n${TEXT.slice(0, 60000)}`;
    const { parts, draws } = steps(text);
    // A short line costs far more than its characters: 6,000 of them are no three steps.
    expect(draws).toBeGreaterThan(8);
    const got = parts.filter((x) => x.includes("  a"));
    // The code's lines stand between its own marks; the text after it may share its last chunk.
    for (const x of got) expect(x.split(mark).map((s) => s.includes("  a"))).toEqual([false, true, false]);
    expect(parts.filter((x) => !x.includes("  a") && x.includes(mark))).toEqual([]);
    expect(got.join("\n").match(/a\d+;/g)).toEqual(CODE.match(/a\d+;/g));
    expect(parts.join("\n").match(/Part \d+/g)).toEqual(text.match(/Part \d+/g));
  }
});

test("a long table, and a long list with no blank line, are split in steps too", () => {
  const rows = Array.from({ length: 900 }, (_, i) => `| row ${i} | ${"word ".repeat(10)}|`);
  const table = steps(`${para(0)}\n\n| a | b |\n|---|---|\n${rows.join("\n")}\n\n${TEXT.slice(0, 20000)}`);
  expect(table.draws).toBeGreaterThan(3);
  const got = table.parts.filter((x) => x.includes("| row "));
  for (const x of got) expect(x.startsWith("| a | b |\n|---|---|\n| row ")).toBe(true);
  expect(got.join("\n").match(/row \d+/g)).toEqual(rows.map((x) => /row \d+/.exec(x)[0]));
  const items = Array.from({ length: 6000 }, (_, i) => `- item ${i}`);
  const list = steps(items.join("\n"));
  expect(list.draws).toBeGreaterThan(3);
  expect(list.parts.join("\n").split("\n").filter(Boolean)).toEqual(items);
});

test("no piece is an empty code box or a table's head alone, wherever a step ends", () => {
  const tail = "Some words here for a line of text.\n\n".repeat(300);
  const fill = "b ".repeat(200);
  const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
  const empty = (x) => /(^|\n)```js\n\s*```/.test(x) || /\|---\|---\|\s*(\n\n|$)/.test(x);
  const bad = [];
  for (let n = 30; n < 110; n++) {
    const code = lines(n, (i) => `  a${i} ${fill};`);
    for (const [what, text] of [
      ["code", `\`\`\`js\n${code}\n\`\`\``],
      ["code with a blank last line", `\`\`\`js\n${code}\n\n\`\`\``],
      ["table", `| a | b |\n|---|---|\n${lines(n, (i) => `| r${i} | ${fill} |`)}`],
    ]) if (splitOn({}, `${text}\n\n${tail}`).some(empty)) bad.push(`${what} ${n}`);
  }
  expect(bad).toEqual([]);
});

test("the parts of a reply with many tables are split in one draw's time, not in one each", () => {
  const texts = Array.from({ length: 12 }, (_, i) => ({ text: `Nr ${i}. ${TEXT.slice(0, 16000)}` }));
  let clock = 0;
  performance.now = () => (clock += 3);
  const memo = new Map();
  const p = { mdParts(md, until) { const got = memo.get(md) ?? splitOn(p, md, until); if (got) memo.set(md, got); return got; } };
  let draws = 0;
  for (let ok = false; !ok && draws < 60; draws++) {
    const from = clock;
    ok = textsReady(p, texts);
    expect(clock - from).toBeLessThan(40);
    // Once the time is over no other part is begun.
    expect(p.mdJobs.size).toBeLessThan(2);
  }
  expect(memo.size).toBe(12);
  expect(draws).toBeGreaterThan(2);
  expect(draws).toBeLessThan(60);
});

test("a reply is cut at its tables with no blank line at a part's ends", () => {
  const got = splitTables("\n\n\none\n\ntwo\n\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\n\nthree\n  \n\n");
  expect(got).toEqual([{ text: "one\n\ntwo", table: false }, { text: "| a | b |\n|---|---|\n| 1 | 2 |", table: true }, { text: "three\n  ", table: false }]);
});

test("a step does not end between a table's head and its rule", () => {
  // A line of many lengths before the table, so that a step would end at each place around it.
  for (let n = 14900; n < 15010; n += 3) {
    const text = `${"x".repeat(n)}\n| a | b |\n|---|---|\n${"| one | two |\n".repeat(900)}\n${TEXT.slice(0, 9000)}`;
    for (const x of splitOn({}, text).filter((x) => x.includes("| one |"))) expect(x).toContain("| a | b |\n|---|---|\n| one |");
  }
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
  expect(end.text.length).toBe(12000);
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
      // Nothing of it is laid out before: its plain form has another height.
      if (!n) expect(c.v.probing.begun).toBe(0);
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

// A line of the plain text holds some 62 letters here and is 22 px high.
const tall = (s) => s.split("\n").reduce((a, l) => a + Math.max(1, Math.ceil(l.length / 62)), 0) * 22;

test("plain text stands in the view wherever the reader is, also beside short lines and in one long line", async () => {
  const texts = [
    `${TEXT.slice(0, 70000)}\n\n\`\`\`js\n${"  a;\n".repeat(10000)}\`\`\`\n\n${TEXT.slice(0, 80000)}`,
    `${TEXT.slice(0, 70000)}\n\n${"word ".repeat(12000)}\n\n${TEXT.slice(0, 70000)}`,
  ];
  for (const md of texts) {
    const high = tall(md);
    const c = await longPane(high, md);
    c.stop(false);
    const bare = [];
    for (let y = 0; y > -high + 800; y -= 1100) {
      const got = c.draw(y);
      const top = got.end ? high - tall(got.longest) : got.pad;
      if (top > -y + 10 || top + tall(got.longest) < -y + 790) bare.push(y);
    }
    expect(bare).toEqual([]);
  }
});

test("a reply with a wide table stays whole in its plain form until each of its parts is split", async () => {
  const row = (x) => `|${` ${x} |`.repeat(8)}`;
  const md = `${TEXT.slice(0, 90000)}\n\n${row("name")}\n${row("---")}\n${row("a cell with many words in it, one after the other")}\n\n${TEXT.slice(0, 90000)}`;
  const c = await longPane(H_ROW, md);
  c.v.pw = () => 1400;
  expect(c.v.tableExtra(c.r)).toBeGreaterThan(0);
  let clock = real.call(performance);
  performance.now = () => (clock += 7);
  let plain = 0;
  let got = c.draw(-H_ROW / 4);
  for (; !got.views && plain < 100; got = c.draw(-H_ROW / 4)) {
    plain++;
    expect(got.words.filter((w) => w.length > 300).length).toBe(1);
    expect(got.pad).toBeGreaterThan(H_ROW / 4 - 800);
    expect(got.pad).toBeLessThanOrEqual(H_ROW / 4);
  }
  expect(plain).toBeGreaterThan(2);
  expect(got.words.filter((w) => w.length > 300).length).toBe(0);
  // Stopped, it is plain and whole as well, though its parts are split.
  c.stop(false);
  got = c.draw(-H_ROW / 4);
  expect([got.views, got.words.filter((w) => w.length > 300).length]).toEqual([0, 1]);
});

test("a long message over a long reply does not push the plain text out of the view", async () => {
  const lines = 400;
  const ask = { lines, text: Array.from({ length: lines }, (_, i) => `Ask ${i}. ${"please look at the cart page ".repeat(2)}`).join("\n") };
  const c = await longPane(H_ROW, TEXT, ask);
  // What stands over the reply: the height of a closed row with no reply, less what comes under one.
  const over = rowHeight(lines, 0, 0, c.v.rt().line, Boolean(c.r.turn.agent)) - ROW.GAP - ROW.ACTS - ROW.PAD_B;
  expect(over).toBeGreaterThan(8000);
  c.stop(false);
  c.draw(-over);
  expect(c.v.plainAt.over).toBe(over);
  for (let y = -over; y > -H_ROW + 1600; y -= 1700) {
    const got = c.draw(y);
    expect(got.end).toBe(false);
    // The text starts just over the view, and is the reply's at that place (pad may be the row's own PAD_T).
    const top = y + over + got.pad;
    expect([y, top <= ROW.PAD_T, top > -800]).toEqual([y, true, true]);
    const part = Number(/Part (\d+)/.exec(got.longest)[1]);
    // Near the end it starts earlier, so that it fills the view.
    const place = (-y - over) / (H_ROW - over);
    if (place < 0.93) expect(Math.abs(part / 350 - place)).toBeLessThan(0.02);
  }
  // Stopped in its plain form too: the message stands at its place, and the reply under it.
  c.stop(true);
  for (let y = -40; y > -over; y -= 1300) {
    const got = c.draw(y);
    const words = got.words.filter((w) => w.length > 300);
    expect(words.length).toBe(2);
    expect(got.heights).toContain(over);
    const first = Number(/Ask (\d+)/.exec(words[0])[1]);
    const seen = (-y / over) * lines;
    expect([y, first <= seen, first > seen - 45 || seen > 0.5 * lines]).toEqual([y, true, true]);
    expect(words[1].startsWith(para(0))).toBe(true);
  }
  // At the row's foot only the reply's end.
  const foot = c.draw(-H_ROW + 700);
  expect([foot.end, foot.words.filter((w) => w.length > 300).length]).toEqual([true, 1]);
  // A message folded to one line is another row: only the work line stands over the reply.
  c.r.fold = "folded";
  const folded = c.draw(-40);
  expect(c.v.plainAt.over).toBe(ROW.GAP + ROW.LINE + ROW.GAP);
  expect(folded.words.some((w) => w.includes("Ask "))).toBe(false);
});
