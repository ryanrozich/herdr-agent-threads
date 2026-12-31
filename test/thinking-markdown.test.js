// bun test: the Inspector's Thinking tab draws Markdown as the Chat draws a reply (mdView), with
// nothing of the text lost: line breaks and <tags> stay, and a cut leaves no code block open
// (thinkmd.js). Made-up transcripts only.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frame, scripted, setup, views } from "./render-harness.js";
import { TAB_MD, tabMd, words } from "./thinking-words.js";
import { apply, newSession, parseChunk } from "../mods/agent-threads/core/turns.js";
import { thinkingFromWire, thinkingWire } from "../mods/agent-threads/core/thinking.js";
import { thinkCut, thinkPage, thinkPieces } from "../mods/agent-threads/thinkmd.js";

setup();

const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-think-md-"));
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const claude = (thinking) => [
  { type: "user", timestamp: at(0), sessionId: "s", message: { role: "user", content: "Count the shelves" } },
  { type: "assistant", timestamp: at(1), sessionId: "s", message: { id: "m1", role: "assistant", model: "model-a", stop_reason: "end_turn", content: [{ type: "thinking", thinking }, { type: "text", text: "Done." }] } },
];
const codex = (summary) => [
  ["session_meta", { id: "00000000-0000-4000-8000-000000000001", cwd: "/work/demo" }],
  ["turn_context", { model: "model-b", effort: "medium" }],
  ["event_msg", { type: "item_completed", turn_id: "turn-0001", item: { type: "UserMessage", content: [{ type: "text", text: "Count the shelves" }] } }],
  ["response_item", { type: "reasoning", summary: summary.map((text) => ({ type: "summary_text", text })) }],
  ["response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Done." }] }],
  ["event_msg", { type: "task_complete", duration_ms: 6000 }],
].map(([type, payload], k) => ({ timestamp: at(k), ordinal: k + 1, type, payload }));
const thinkMd = (text) => [...thinkPieces(text)].join("\n\n");
let files = 0;
// The Inspector with the reply's Thinking tab shown and read.
async function tab(lines, harness = "claude") {
  const name = harness === "codex" ? `rollout-2026-11-01T09-00-00-00000000-0000-4000-8000-00000000000${++files}.jsonl` : `${++files}.jsonl`;
  const file = join(dir, name);
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const s = newSession(`s${files}`, file);
  const r = parseChunk(execFileSync("sh", [extractor, file, "0", String(1 << 20), harness], { encoding: "utf8" }));
  for (const e of r.events) apply(s, e);
  Object.assign(s, { size: r.size, offset: r.used, loaded: true });
  const { v, cx } = await scripted([]);
  Object.assign(v, { sessions: [s], width: 960, paneW: 960 });
  v.enterTraj();
  Object.assign(v, { rootH: 720, tlistH: 526, tdetail: true, dtabs: { model: "thinking" } });
  frame(v, cx);
  v.tsel = v.ledgerRows().find((x) => x.lk === "reply").key;
  frame(v, cx);
  v.twant.at -= 1000;
  cx.everies.find((x) => x.ms === 120).fn(cx);
  for (let k = 0; k < 1000 && v.thinkEntry()?.busy; k++) await Bun.sleep(5);
  return { v, cx, draw: () => frame(v, cx) };
}

const RICH = "**Counting**\n\nThe plan names `shelf-b` twice:\n\n1. Read it.\n   - Twice.\n\n## Then\n\n```js\nconst n = 1;\n```\n\nSee [the guide](https://example.com/guide).";

test("the tab draws the model's Markdown with the Chat's view, selectable, and not as plain text", async () => {
  const { draw } = await tab(claude(RICH));
  const c = draw();
  expect(tabMd(c).map((x) => x.replace(/ {2}$/gm, ""))).toEqual([RICH]);
  const plain = c.filter((e) => e[0] === "child" && typeof e[1] === "string" && e[1].includes("**"));
  expect(plain).toEqual([]);
  const view = views.findLast((x) => x.id?.startsWith(TAB_MD));
  expect(view.calls).toContainEqual(["selectable", true]);
});

test("Codex: each part of a summary starts with its bold line, a paragraph of its own", async () => {
  const { draw } = await tab(codex(["**Reading the list**\n\nThree shelves.", "**Comparing**\n\nOne is short."]), "codex");
  const [md] = tabMd(draw());
  expect(md.split(/\n\n+/).map((x) => x.trim())).toEqual(["**Reading the list**", "Three shelves.", "**Comparing**", "One is short."]);
});

test("line breaks and tags stay as the model wrote them, code is left alone, and a price is no formula", async () => {
  const text = "One line\nand the next, with a <shelf> and `<b>`\nfrom $4 to $5\n\n    <indented>\n\n```\n<div>\n  x  \n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<https://example.com/a> ends it, 1 < 2";
  expect(thinkMd(text)).toBe("One line  \nand the next, with a \\<shelf> and `<b>`  \nfrom $4 to $5  \n\n    <indented>\n\n```\n<div>\n  x  \n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<https://example.com/a> ends it, 1 < 2  ");
  expect(thinkMd("a \\<b>")).toBe("a \\<b>  ");
  const { draw } = await tab(claude(text));
  expect(tabMd(draw())[0]).toContain("from \\$4 to \\$5");
});

test("a long text: every piece draws on its own, with no code block left open, a table's head on each part of it, and nothing missing", () => {
  const code = "const shelf = 1;\n".repeat(600);
  const rows = Array.from({ length: 300 }, (_, i) => `| shelf ${i} | ${i} |`).join("\n");
  const words = Array.from({ length: 4000 }, (_, i) => `word${i}`).join(" ");
  const text = `Before.\n\n\`\`\`js\n${code}\`\`\`\n\nAfter **it**.\n\n| Shelf | Books |\n|---|---|\n${rows}\n\n${words}\n\n1. One\n\n    Under one.`;
  const pieces = [...thinkPieces(text)];
  expect(pieces.length).toBeGreaterThan(8);
  for (const p of pieces) expect([p.length < 8200, (p.match(/^```/gm) ?? []).length % 2]).toEqual([true, 0]);
  const all = pieces.join("\n");
  expect(all.match(/const shelf = 1;/g).length).toBe(600);
  expect(all.match(/^\| shelf \d+ \|/gm).length).toBe(300);
  for (const p of pieces.filter((x) => /^\| shelf/m.test(x))) expect(p).toMatch(/^\| Shelf \| Books \|\n\|---\|---\|$/m);
  expect(all.match(/word\d+/g).length).toBe(4000);
  // What belongs to a list item is not cut from it: alone it would be code by its indent.
  expect(pieces.at(-1)).toContain("1. One  \n\n    Under one.");
});

test("tags, line breaks and code stay as written in tables, list items and quotes", () => {
  const cases = [
    // A table's cells.
    ["| A | B |\n|---|---|\n| <shelf> | Vec<String> |", "| A | B |\n|---|---|\n| \\<shelf> | Vec\\<String> |"],
    ["| one <a>\n| two", "| one \\<a>  \n| two  "],
    // A list item's second paragraph is no code by its indent, a line further in is.
    ["1. One\n\n    Use <b>\n    two", "1. One  \n\n    Use \\<b>  \n    two  "],
    ["- One\n\n      <b>", "- One  \n\n      <b>"],
    // A code block on a bullet's own line, and in a quote.
    ["- ```js\n  a <b\n  ```\n\nAfter <b>", "- ```js\n  a <b\n  ```\n\nAfter \\<b>  "],
    ["> ```html\n> <div>\n> ```\nAfter <b>", "> ```html\n> <div>\n> ```\nAfter \\<b>  "],
    // Inline code over two lines or with a backquote in it, and a backslash of the text's own.
    ["`a <b>\nc <d>` and ``x ` <e>``", "`a <b>\nc <d>` and ``x ` <e>``  "],
    ["a \\<b> c \\\\<d>", "a \\<b> c \\\\\\<d>  "],
    // Markdown takes these for the address of a link, and draws nothing of them.
    ["Plan:\n\n[TODO]: later\n- [1]: https://example.com", "Plan:  \n\n\\[TODO]: later  \n- \\[1]: https://example.com  "],
    ["[a\nb]: http://example.com", "\\[a  \nb]: http://example.com  "],
    // A line that leaves out the marks and indent around it is still of the paragraph.
    ["- one\ntwo <b>", "- one  \n      two \\<b>  "],
    ["> says\n    ```js\nafter <b>\n\n## More", "> says  \n>     ```js  \n>     after \\<b>  \n\n## More  "],
    ["> Title\n> ===\nafter <b>", "> Title  \n> ===  \nafter \\<b>  "],
    // A tab after a bullet, and a bullet with nothing after it.
    ["-\tOne\n\n\tUse <b>\n\ttwo", "-   One  \n\n    Use \\<b>  \n    two  "],
    ["-\n[TODO]: later", "-\n\\[TODO]: later  "],
    // Backquotes that open no code, and a table's rule that makes no table.
    ["\\`<b>\\` and \\``<c>`", "\\`\\<b>\\` and \\``<c>`  "],
    ["| A | B |\n|---|\n| <b> |", "| A | B |  \n|---|  \n| \\<b> |  "],
    // A code block left open ends with the item it is in.
    ["- ```js\n  <b>\nAfter <b>", "- ```js\n  <b>\n  ```\nAfter \\<b>  "],
  ];
  for (const [text, md] of cases) expect([...thinkPieces(text)]).toEqual([md]);
});

test("a long code block in a list item goes on as code in the next piece, and an emoji is never cut in two", () => {
  const pieces = [...thinkPieces(`1. One\n   - Two\n\n     \`\`\`js\n${"     let n = 1;\n".repeat(400)}     \`\`\`\n     Under two.\n   - Three`)];
  expect(pieces.length).toBe(3);
  expect(pieces[0].endsWith("     let n = 1;\n     ```")).toBe(true);
  expect(pieces[1].startsWith("```js\nlet n = 1;\n")).toBe(true);
  expect(pieces[2].endsWith("let n = 1;\n```\nUnder two.  \n- Three  ")).toBe(true);
  const left = [...thinkPieces(`1. \`\`\`js\n${"   let n = 1;\n".repeat(300)}\nAfter <b>\n\n## More`)];
  expect([left.length, left[1].endsWith("let n = 1;\n\n```\nAfter \\<b>  \n\n## More  ")]).toEqual([2, true]);
  for (const text of [`- item\n${"and a line of it\n".repeat(4000)}`, `- ${"word ".repeat(10000)}`, "\n".repeat(30000)]) {
    for (const p of thinkPieces(text)) expect(p.length).toBeLessThan(17000);
  }
  // A table's head is never left alone at a piece's end.
  expect([...thinkPieces(`${"x".repeat(2480)}\n\n| A | B |\n|---|---|\n| 1 | 2 |`)].length).toBe(1);
  const faces = `x${"\u{1F600}".repeat(20000)}`;
  expect(thinkCut(faces, 24000)).toBe(23999);
  for (const p of thinkPieces(faces)) expect(p.isWellFormed()).toBe(true);
});

test("Show more: a cut inside a code block closes it, and the text is cut at a paragraph, a line or a word", async () => {
  const { draw } = await tab(claude(`Before.\n\n\`\`\`js\n${"const shelf = 1;\n".repeat(3000)}\`\`\``));
  let c = draw();
  for (let k = 0; k < 50 && tabMd(c).length < 9; k++) c = draw();
  for (const p of tabMd(c)) expect((p.match(/^```/gm) ?? []).length).toBe(2);
  expect(words(c).filter((x) => x.startsWith("Showing the first ") || x === "Show more").length).toBe(2);
  expect([thinkCut("short", 24000), thinkCut("One two three.\n\nFour five", 18), thinkCut(`${"x ".repeat(50)}yyyyyyyyyyyy`, 105), thinkCut("x".repeat(100), 50)]).toEqual([5, 14, 99, 50]);
});

test("a long text is made some at a time, the first of it at once, and Show more or new link rules move nothing already drawn", () => {
  const text = Array.from({ length: 400 }, (_, i) => `Thought ${i}. ${"and so on ".repeat(20)}`).join("\n\n");
  let t = 0;
  // Each look at the clock is 4 ms later: two pieces a draw.
  const clock = () => (t += 4);
  const page = { n: 24000 };
  const step = (ver = "a") => thinkPage(page, text, ver, (md) => `${ver}${md}`, clock);
  step();
  expect([page.list.length, Boolean(page.job)]).toEqual([2, true]);
  while (page.job) step();
  const first = page.list;
  expect(first.length).toBeGreaterThan(8);
  page.n *= 4;
  step();
  expect([page.list.length, page.list.slice(0, first.length - 1)]).toEqual([first.length, first.slice(0, -1)]);
  while (page.job) step();
  expect(page.list.length).toBeGreaterThan(30);
  const { length } = page.list;
  step("b");
  expect([page.list.length, page.list[0][0], page.list[5][0]]).toEqual([length, "b", "a"]);
  while (page.job) step("b");
  // Herdr stops a draw in the middle of a piece: the next draws make all of it.
  const whole = page.list.length;
  page.ver = null;
  step("b");
  const kept = page.made.length;
  expect(() => thinkPage(page, text, "b", () => { throw new Error("interrupted"); }, clock)).toThrow("interrupted");
  let again = 0;
  thinkPage(page, text, "b", (md) => { again++; return `b${md}`; }, () => 0 * again);
  expect([kept > 0, again]).toEqual([true, whole - kept]);
  expect([page.list.length, page.list.every((x) => x[0] === "b")]).toEqual([whole, true]);
});

test("the note a reader puts after a text it cut is not drawn as code", () => {
  const long = `\`\`\`\n${"code\n".repeat(100)}\`\`\``;
  const cut = thinkingFromWire(thinkingWire({ found: true, cells: new Map([[1, { text: long, held: 0 }]]) }, 200)).cells.get(1).text;
  const md = thinkMd(cut);
  expect(md).toMatch(/\n```\n\n\[The rest of this turn's thinking is not shown: /);
  expect(thinkMd("~~~\ncode\n\n… (cut at 200 KB)")).toBe("~~~\ncode\n\n~~~\n\n… (cut at 200 KB)  ");
});

test("the tab stands still while the turn is read again: the same views, and the Markdown is made once", async () => {
  const { v, draw } = await tab(claude(RICH));
  const ids = (c) => c.filter((e) => e[0] === "TextView" && String(e[1]).startsWith(TAB_MD)).map((e) => e[1]);
  const a = draw();
  const page = v.dthinkN;
  let made = 0;
  const one = v.linkOne;
  v.linkOne = (md) => { made++; return one.call(v, md); };
  // As thinkTick leaves it while a read is out, then with a new answer of the same words.
  v.dthink = { ...v.dthink, busy: 9, busyAt: Date.now() };
  const b = draw();
  v.dthink = { ...v.dthink, busy: null, cells: new Map([...v.dthink.cells].map(([k, x]) => [k, { ...x }])) };
  const c = draw();
  expect([ids(b), ids(c), tabMd(c)]).toEqual([ids(a), ids(a), tabMd(a)]);
  expect([made, v.dthinkN === page]).toEqual([0, true]);
});

test("the link rules make the links they make in a reply, and new rules are taken at once", async () => {
  const { v, draw } = await tab(claude("It is SHELF-12 again."));
  expect(tabMd(draw())[0]).toContain("It is SHELF-12 again.");
  v.linkOne = (md) => ({ md: md.replace("SHELF-12", "[SHELF-12](https://example.com/12)"), links: 1 });
  v.linksVer = (v.linksVer ?? 0) + 1;
  expect(tabMd(draw())[0]).toContain("[SHELF-12](https://example.com/12)");
});

test("the 120 ms timer asks for the draws a long text still needs, once each, and stops when it is all there", async () => {
  const { v, cx, draw } = await tab(claude(Array.from({ length: 200 }, (_, i) => `Thought ${i}. ${"and so on ".repeat(10)}`).join("\n\n")));
  let asked = 0;
  const { notify } = cx;
  cx.notify = () => { asked++; };
  try {
    draw();
    // Five pieces left, each of them all a draw has time for. A fast machine had the text's own
    // pieces done in the first draw, so what a draw goes on from is set too.
    v.dthinkN.was = [];
    v.dthinkN.job = (function* five() {
      for (let k = 0; k < 5; k++) { const t0 = performance.now(); while (performance.now() - t0 < 8); yield `Part ${k}.`; }
    })();
    // A hidden window keeps no timer for them.
    v.resting = true;
    expect(v.thinkBusy()).toBe(false);
    v.resting = false;
    expect(v.thinkBusy()).toBe(true);
    v.thinkTick(cx);
    v.thinkTick(cx);
    expect([asked, v.thinkBusy()]).toEqual([1, false]);
    // A draw comes only when the timer asked for one.
    for (let k = 0; k < 20 && asked; k++) { asked = 0; draw(); v.thinkTick(cx); }
    expect(v.dthinkN.list.at(-1)).toBe("Part 4.");
    asked = 0;
    v.thinkTick(cx);
    expect([v.dthinkN.job, asked, v.thinkBusy()]).toEqual([null, 0, false]);
    // Out of the Inspector the text is let go.
    v.traj = false;
    v.thinkTick(cx);
    expect([v.dthinkN, v.dthink]).toEqual([null, null]);
  } finally { cx.notify = notify; }
});

test("a text that was replaced, not added to, shows nothing of the one before", () => {
  const page = { n: 24000 };
  const old = "Old words.\n\n".repeat(1500);
  const tick = () => { let t = 0; return () => (t += 10); };
  do thinkPage(page, old, "a", (md) => md, tick()); while (page.job);
  thinkPage(page, "New words.\n\n".repeat(1500), "a", (md) => md, tick());
  expect([page.list.length, page.list.some((x) => x.includes("Old"))]).toEqual([1, false]);
});
