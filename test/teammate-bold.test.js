// bun test: **bold** in a message another agent sent (peerbold.js). Its bubble draws the words in
// bold without their marks, open and closed; the message itself, for copy and search, keeps what
// the agent wrote, and a person's own prompt shows as typed. Every name and word is made up.
import { expect, test } from "bun:test";
import { draw, H, scripted, settleRows, setup } from "./render-harness.js";

setup();

const { units } = await import("../mods/agent-threads/ui.js");
const { boldOf, boldLines, boldRows, bubbleBold, BOLD_MAX } = await import("../mods/agent-threads/peerbold.js");

const REPLY = "Two fixes are ready.\n\n**Merge both?** Yes.";
const peer = (text) => `Another Claude session sent a message:\n<teammate-message teammate_id="reviewer" color="blue">\n${text}\n</teammate-message>`;
const ts = (i) => `2026-11-02T09:0${i}:00.000Z`;
const turns = (text, o) => [
  { k: "p", o: "human", t: "Start a reviewer", ts: ts(0) }, { k: "t", t: "Started." }, { k: "d", ms: 9000, ts: ts(1) },
  { k: "p", o, t: o === "peer" ? peer(text) : text, ts: ts(2) }, { k: "t", t: "Merged." }, { k: "d", ms: 9000, ts: ts(3) },
];
// The calls on the element a text is drawn in: those since the text before it.
const own = (calls, i) => { const out = []; while (--i >= 0 && calls[i][0] !== "child" && calls[i][0] !== "children") out.push(calls[i][0]); return out; };
async function pane(text, origin = "peer", prefs = {}) {
  const { v, cx } = await scripted(turns(text, origin));
  v.prefs = { ...v.prefs, agentTurns: true, ...prefs };
  // Each text drawn, and whether its element is bold.
  const drawn = () => {
    settleRows(v, cx);
    H.rec = [];
    draw(v, cx);
    const calls = H.rec;
    H.rec = null;
    return calls.flatMap((e, i) => (e[0] === "child" && typeof e[1] === "string"
      ? [[e[1].replaceAll("\u00a0", " "), own(calls, i).includes("font_semibold")]] : []));
  };
  return { v, cx, drawn, open() { v.sel = "0:2"; v.action("open", cx); } };
}
// The bold words, each once (an open message is drawn word by word, and a second time to measure
// it), but the pane's own: a turn's heading, the sender's name.
const bold = (texts) => [...new Set(texts.filter(([s, b]) => b && !/^Turn #|reviewer$/i.test(s)).flatMap(([s]) => s.trim().split(" ")))].join(" ");

test("a teammate's message shows its bold words in bold, closed and open, and copies as written", async () => {
  const p = await pane(REPLY);
  const closed = p.drawn();
  expect(bold(closed)).toBe("Merge both?");
  expect(closed.filter(([s]) => s.includes("**"))).toEqual([]);
  p.open();
  const open = p.drawn();
  expect(bold(open)).toBe("Merge both?");
  // Word by word there, and the words after them are not bold.
  expect(open.filter(([w]) => /^(Merge|both\?|Yes\.) ?$/.test(w)).map(([w, b]) => `${w.trim()} ${b}`).slice(0, 3)).toEqual(["Merge true", "both? true", "Yes. false"]);
  expect(open.filter(([s]) => s.includes("**"))).toEqual([]);
  p.v.copyPrompt("0:2", p.cx);
  expect(p.cx.clip).toBe(REPLY);
});

test("a person's prompt shows its marks as typed", async () => {
  const p = await pane(REPLY, "human");
  p.drawn();
  expect(p.v.rows().find((r) => r.key === "0:2").shape.prompt.join("\n")).toBe(REPLY);
  p.open();
  expect(bold(p.drawn())).toBe("");
  expect(p.v.youMd(p.v.rows().find((r) => r.kind === "you")).text).toBe(REPLY);
});

test("a bubble on the Plain colour, drawn as Markdown, has them in bold too", async () => {
  const p = await pane(`${REPLY} Not 2 * 3 or src/**/x.`, "peer", { agentBubbleColor: "plain" });
  p.drawn();
  p.open();
  p.drawn();
  expect(p.v.youMd(p.v.rows().find((r) => r.kind === "you")).md).toBe("Two fixes are ready\\.\n\n**Merge both\\?** Yes\\. Not 2 \\* 3 or src\\/\\*\\*\\/x\\.");
});

test("a long message wraps sooner with bold words in it, so a line of them fits its bubble", async () => {
  const words = "ready merged checked cart total ".repeat(12).trim();
  const longest = async (text) => { const p = await pane(text); p.drawn(); return Math.max(...p.v.rows().find((r) => r.key === "0:2").shape.prompt.map((l) => l.length)); };
  const [plain, marked] = [await longest(words), await longest(`**${words}**`)];
  expect(marked).toBeLessThan(plain);
  expect(marked).toBeGreaterThan(plain * 0.8);
});

test("what counts as bold: marks round words, never a path, code, a sum or a mark with no partner", () => {
  const words = (s) => { const b = boldOf(s); return b && [b.text, boldLines([b.text], b)[0]?.filter((p) => p.b).map((p) => p.t) ?? []]; };
  expect(words("**Done:** all of it, (**really**).")).toEqual(["Done: all of it, (really).", ["Done:", "really"]]);
  for (const s of ["src/**/x and test/**/y", "`**kwargs**` stays", "2 ** 3 ** 4", "a**b**c", "**open", "****", "** spaced **", "\\**no**", "```\n**code**\n```"]) expect(words(s)).toBe(null);
  // Beside one that counts, the others stay as they are.
  expect(words("**Look** at src/**/x, `**k**` and **open")).toEqual(["Look at src/**/x, `**k**` and **open", ["Look"]]);
});

test("the bold words are found again in lines that were wrapped, broken and cut", () => {
  const b = boldOf("One **two three\u00a0four** five.\n> a quote\nSix **seven-eight** nine **ten**");
  expect(b.text).toBe("One two three\u00a0four five.\n> a quote\nSix seven-eight nine ten");
  const got = boldLines(["One two", "three four five.", "a quote", "Six seven-", "eight nine te…"], b);
  expect(got.map((l) => l?.filter((p) => p.b).map((p) => p.t.trim()))).toEqual([["two"], ["three four"], undefined, ["seven-"], ["eight", "te"]]);
  expect(got.map((l) => l?.map((p) => p.t).join("") ?? null)).toEqual(["One two", "three four five.", null, "Six seven-", "eight nine te…"]);
});

test("file patterns, sums, links, nested marks and marks that are not next to each other", () => {
  const as = (raw) => boldOf(raw)?.md.replaceAll("\ue000", "<b>").replaceAll("\ue001", "</b>") ?? raw;
  for (const raw of ["Run **/*.test.js and lib/** too", "**.js or dist/**", "**/cart** matches all", "{**.md,**.txt}", "**.js,**.ts", "(a+b)**(c) + (d)**(e)", "f(x)**2 and y**", "Use `` first, then `**k**` here", "`` a ``` **k** ``", "**A**/**B**", "***both***", "see **https://example.test/a** now"]) expect(as(raw)).toBe(raw);
  expect(as("**Step 1**\u2192 do it, then **Step 2** is next")).toBe("<b>Step 1</b>\u2192 do it, then <b>Step 2</b> is next");
  expect(as("**3**x faster than **before**")).toBe("**3**x faster than <b>before</b>");
  expect(as("Copy **.env** first")).toBe("Copy <b>.env</b> first");
  expect(as("a **b c **d** e")).toBe("a **b c <b>d</b> e");
  expect(as("**use `a**b` now**")).toBe("<b>use `a**b` now</b>");
  expect(as("**\u91cd\u70b9**\u5185\u5bb9 and **\u00fcber**")).toBe("<b>\u91cd\u70b9</b>\u5185\u5bb9 and <b>\u00fcber</b>");
  // A fence of any length, in a quote or a list, and a pasted block.
  for (const f of ["````\n```\n**k**\n```\n````", "> ```js\n> **k**\n> ```", "- a\n    ```\n    **k**\n    ```", "~~~\n```\n**k**\n~~~", "- ```sh\n  **k**\n  ```", "```\r\n**k**\r\n```\r"]) {
    expect(as(f)).toBe(f);
    expect(as(`${f}\n**after**`)).toBe(`${f}\n<b>after</b>`);
  }
  const paste = '**Look:**\n<pasted_content id="1">\n**k**\n</pasted_content>';
  expect(as(paste)).toBe(paste);
  expect(as(paste.replaceAll("\n", "\r\n"))).toBe(paste.replaceAll("\n", "\r\n"));
});

test("the marks are all that is ever taken out", () => {
  let seed = 623;
  const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const bits = ["**", "**", "**", "*", " ", " ", "a", "word", "`", "``", "\n", "/", ".", "> ", "```\n", "\ud83d\ude00", "\u00e9", "-", "\t", "\\", "x.js"];
  let some = 0;
  for (let k = 0; k < 12000; k++) {
    const raw = Array.from({ length: 2 + next(24) }, () => bits[next(bits.length)]).join("");
    const b = boldOf(raw);
    if (!b) continue;
    some++;
    expect(b.md.replace(/[\ue000\ue001]/g, "**")).toBe(raw);
    expect(b.md.replace(/[\ue000\ue001]/g, "")).toBe(b.text);
    expect(b.on.length).toBe(b.text.length);
    const lines = b.text.split("\n");
    boldLines(lines, b).forEach((l, i) => { if (l) expect(l.map((p) => p.t).join("")).toBe(lines[i]); });
  }
  expect(some).toBeGreaterThan(300);
});

test("a teammate's command, a prompt typed here that a sender rule marked, and a very long message show as written", async () => {
  const of = (more) => bubbleBold({ prompt: "**Merge** it", sender: { kind: "peer", name: "reviewer" }, ...more });
  expect(of({}).text).toBe("Merge it");
  expect(of({ cmd: true })).toBe(null);
  expect(of({ sender: { kind: "peer", name: "reviewer", rule: 0 } })).toBe(null);
  expect(of({ sender: { kind: "you" } })).toBe(null);
  expect(of({ prompt: `**Merge** ${"it ".repeat(BOLD_MAX / 3)}` })).toBe(null);
});

test("an open message draws only its lines with a bold word word by word, and a long path in one can wrap", async () => {
  const path = `src/${"deep/".repeat(40)}end.js`;
  const p = await pane(`${"one two three four five\n".repeat(60)}\n**Look** at ${path}\nafter it\n\nand on`);
  p.drawn();
  p.open();
  const { parts } = p.v.youMd(p.v.rows().find((r) => r.kind === "you"));
  expect(parts.length).toBe(1);
  const [before, line, after] = parts[0].rows;
  expect(before.split("\n").length).toBe(61);
  expect(after).toBe("after it\n\nand on");
  expect(line.map((x) => x.t).join("")).toBe(`Look at ${path}`);
  expect(Math.max(...line.flatMap((x) => x.t.split(" ")).map((w) => w.length))).toBeLessThan(100);
  expect(p.drawn().filter(([s]) => s.trim() === "three").length).toBe(0);
  // A letter as wide as two counts so: no piece of a line is wider than the break width.
  const parts2 = [{ lines: [`**${"\u91cd".repeat(100)}** ok`.replaceAll("**", ""), "", "**x**".replaceAll("**", "")] }];
  boldRows(parts2, boldOf(`**${"\u91cd".repeat(100)}** ok\n\n**x**`), 30, (s) => s);
  expect(Math.max(...parts2[0].rows[0].map((x) => units(x.t)))).toBeLessThanOrEqual(30 + units(" ok"));
  expect(parts2[0].rows[0].map((x) => x.t).join("")).toBe(parts2[0].lines[0]);
  // An empty line between two such lines keeps its height.
  expect(parts2[0].rows[1]).toBe(" ");
});

test("a message of the longest length is shaped fast, whatever its marks", () => {
  for (const bit of ["**a `b ", "**a** b ", "** ", "`", "**", "a**b** **", null]) {
    // The last: one long run of backticks, and one more later on its line.
    const raw = bit ? bit.repeat(Math.floor(BOLD_MAX / bit.length)) : `**a** b\n${"`".repeat(BOLD_MAX - 20)}x\``;
    // The best of three, so a busy machine does not count.
    const times = [0, 1, 2].map(() => {
      const t = performance.now();
      const b = boldOf(raw);
      if (b) boldLines(b.text.match(/[\s\S]{1,70}/g), b);
      return performance.now() - t;
    });
    expect(Math.min(...times)).toBeLessThan(40);
  }
});
