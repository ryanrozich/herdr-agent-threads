// bun test: a call's Trajectory row shows its input, an arrow and the first line of its result
// (issue 393): the words (detail.js), the Claude Code reader keeping the line (core/extract.sh),
// and the row as drawn (render harness). Made-up calls only.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameTree, scripted, setup } from "./render-harness.js";
import * as detail from "../mods/agent-threads/detail.js";
import * as turns from "../mods/agent-threads/core/turns.js";

setup();

const words = (input, out, cols) => detail.rowWords?.(input, out, cols) ?? null;
const cols = (...a) => detail.rowCols?.(...a) ?? null;
const P = "/home/dev/code/acme-web/src/cart/totals.ts";
const R = "export function orderTotal(cart) {";

test("A call's row gives its input its room first, whole when it fits, and the result the rest", () => {
  // The columns a row has for its words, from the list's width: 600 px with the start and the bar,
  // the list beside the detail in a 1,000 px pane (700), and 420 px with the start alone.
  expect([cols(600, { start: true, bar: true }, "Bash"), cols(700, { start: true, bar: true }, "Edit"), cols(420, { start: true }, "Edit"), cols(Number.NaN, {}, "Bash")])
    .toEqual([47, 61, 32, Infinity]);
  expect(words(P, R, 60)).toBe(`${P} → export functio…`);
  expect(words(P, R, 79)).toBe(`${P} → ${R}`);
  expect(words(P, R)).toBe(`${P} → ${R}`);
  expect(words("ls -d ~/code/acme-web", "/home/dev/code/acme-web", 60)).toBe("ls -d ~/code/acme-web → /home/dev/code/acme-web");
});

test("A path cut keeps its end", () => {
  expect(words(P, null, 24)).toBe("…/src/cart/totals.ts");
  expect(words(P, null, 12)).toBe("…/totals.ts");
  // A name longer than the room keeps its last characters.
  expect(words("/x/a-very-long-file-name.tsx", null, 10)).toBe("…-name.tsx");
  // A result that is a path, too.
  expect(words("ls -d ~/code/acme-web", "/home/dev/code/acme-web", 34)).toBe("ls -d ~/code/acme-web → …/acme-web");
  // A link is cut at a "/" of its path, never inside its "//".
  expect(words("gh pr create --fill", "https://github.com/acme/acme-web/pull/482", 61)).toBe("gh pr create --fill → …/acme/acme-web/pull/482");
  // Any other text keeps its start.
  expect(words("bun run build --filter acme-web --out dist/storefront", null, 20)).toBe("bun run build --fil…");
});

test("The arrow shows only with some result text", () => {
  // No room for the result: the input alone, with no arrow.
  expect(words(P, R, 47)).toBe(P);
  expect(words(P, R, 52)).toBe(P);
  expect(words(P, R, 53)).toBe(`${P} → export…`);
  const cmd = "bun run build --filter acme-web --out dist/storefront --sourcemap";
  expect(words(cmd, "Built dist/storefront in 4.1s", 47)).toBe(`${cmd.slice(0, 46).trimEnd()}…`);
  // A short result shows whole in fewer columns than a cut one needs.
  expect(words("x".repeat(40), "ok", 45)).toBe(`${"x".repeat(40)} → ok`);
  // No result text: no arrow.
  expect([words("ls", null, 40), words("ls", " \n\n  ", 40), words("ls", "", 40)]).toEqual(["ls", "ls", "ls"]);
  expect(words("", "done", 10)).toBe("→ done");
  // A line with no words in it (a bare "…", a rule) is no result text: the next line with words is.
  expect([words("ls", "…", 40), words("ls", "---", 40)]).toEqual(["ls", "ls"]);
  expect(words("cat notes", "…\n3 files", 40)).toBe("cat notes → 3 files");
});

test("A call with no result yet shows its input alone", () => {
  // Uncut: with nothing after it, the input has the row's room.
  expect(words("bun run e2e --grep checkout", null)).toBe("bun run e2e --grep checkout");
  expect(words("ls", "")).toBe("ls");
  expect(words("ls", " \n\n  ")).toBe("ls");
});

test("A result over several lines shows its first line", () => {
  expect(words("git commit -am wip", "\n3 files changed\n 12 insertions(+)")).toBe("git commit -am wip → 3 files changed");
  expect(words("cat notes", "   \n\t  first   words  here \nsecond")).toBe("cat notes → first words here");
});

// The Claude Code reader: a result line keeps the first line of its text, as "o" on the call's
// "x" event, at most 80 characters.
const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
function xEvents(results, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "threads-rowres-"));
  const file = join(dir, "s.jsonl");
  const base = { isSidechain: false, userType: "external", cwd: "/work/acme-web", sessionId: "00000000-0000-4000-8000-000000000042", version: "2.1.316" };
  const lines = [JSON.stringify({ ...base, type: "user", message: { role: "user", content: "Run it" }, uuid: "u0", timestamp: "2026-11-01T09:00:00Z" })];
  results.forEach((content, i) => {
    lines.push(JSON.stringify({ ...base, type: "assistant", message: { id: `m${i}`, role: "assistant", type: "message", model: "claude-opus-5-5", content: [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `step ${i}` } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `a${i}`, timestamp: `2026-11-01T09:00:${String(i + 1).padStart(2, "0")}Z` }));
    lines.push(JSON.stringify({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: `toolu_${i}`, type: "tool_result", content }] }, toolUseResult: { stdout: "x" }, uuid: `r${i}`, timestamp: `2026-11-01T09:00:${String(i + 1).padStart(2, "0")}Z` }));
  });
  // U+E000 in a result stands for an emoji written as its JSON escape pair, as some writers do.
  writeFileSync(file, `${lines.join("\n").replaceAll("\u{E000}", "\\ud83d\\ude00")}\n`);
  const out = execFileSync("sh", [extractor, file, "0", String(1 << 20), "claude"], { encoding: "utf8", env: { ...process.env, ...env } });
  return out.trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.k === "x");
}
test("The Claude Code reader keeps the first line of each call's result", () => {
  const x = xEvents([
    "/home/dev/code/acme-web",
    "\n3 files changed\n 12 insertions(+)",
    [{ type: "text", text: "said \"hi\" twice\nmore" }],
    "",
    `${"é".repeat(71)}${"\u{1F600}".repeat(100)}`,
    `${"a".repeat(200)}`,
    // The reader looks at the first 600 characters as written: a character or an escape
    // ("\u0001" is six) cut there is dropped.
    `c${"\u0001".repeat(200)}`,
    `xx${"\u{1F600}".repeat(200)}`,
    // An escape pair cut after its first half's escape and part of the second: the first half
    // goes too, so the line stays JSON and the result keeps its time and failure mark.
    `${"a".repeat(593)}\u{E000}${"b".repeat(50)}`,
    "x".repeat(80),
    // The row's rule: a line with no letter or digit (a rule, a bare "…") does not hide the next.
    "---\n3 files changed",
    "…",
    // An emoji near the end: 80 characters with the "…", more than 80 UTF-16 units.
    `${"a".repeat(78)}\u{1F600}bb`,
  ]);
  // A first line longer than 80 characters ends in "…" within them, so a wide row shows it as cut.
  expect(x.map((e) => e.o ?? null)).toEqual(["/home/dev/code/acme-web", "3 files changed", "said \"hi\" twice", null, `${"é".repeat(71)}${"\u{1F600}".repeat(8)}…`, `${"a".repeat(79)}…`, `c${"\u0001".repeat(78)}…`, `xx${"\u{1F600}".repeat(77)}…`, `${"a".repeat(79)}…`, "x".repeat(80), "3 files changed", null, `${"a".repeat(78)}\u{1F600}…`]);
  expect(x.map((e) => e.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => `toolu_${i}`));
});
// jq finds the line in one search of the result's start (extract.jq first_line), and Node's
// stand-in looks at each line in turn (server/nojq.js firstLine): the same line either way.
test("The first line with a word is the same from jq's one search as from a look at each line", () => {
  const results = [
    "one\r\ntwo\r\n",
    "\r\n\r\n  second   line\twith\ttabs  \r\nthird",
    "\t\t\n \n\u00a0\u00a0lead\u00a0and\u2003wide\u3000spaces\u00a0\nnext",
    `${"-------\n\n".repeat(60)}after the rules`,
    `${"=====\n".repeat(120)}too far to see`,
    "***\n日本語の行 です\nnext",
    "---\n٣ ملفات\nnext",
    "…\n→ 7\nnext",
    "\f\v form feed \v\f\nnext",
    "a\u2028b\u2029c\nnext",
    " \n\t\n",
    "\n\n\n",
    `   ${"word ".repeat(40)}`,
    "last line only, no newline",
    "x",
    "  x  ",
    "_\n__\n_a_",
    // Words one space apart are taken as they are; any other white space between or around
    // them is still made one space.
    "three plain words\nnext",
    "three  plain words\nnext",
    "three plain\twords\nnext",
    "three plain words \nnext",
    " three plain words\nnext",
    "three\u00a0plain words\nnext",
    "three plain\rwords\nnext",
  ];
  const jq = xEvents(results);
  const node = xEvents(results, { THREADS_NOJQ: "1" });
  expect(jq.map((e) => e.o ?? null)).toEqual(node.map((e) => e.o ?? null));
  expect(jq.map((e) => e.o ?? null)).toEqual([
    "one", "second line with tabs", "lead and wide spaces", "after the rules", null, "日本語の行 です", "٣ ملفات", "→ 7", "form feed", jq[9].o, null, null,
    `${"word ".repeat(16).slice(0, 79)}…`, "last line only, no newline", "x", "x", "_a_",
    "three plain words", "three plain words", "three plain words", "three plain words", "three plain words", "three plain words", "three plain words",
  ]);
  // The fifth result's word is past the 600 characters the reader keeps of a result.
  expect(jq[9].o.startsWith("a")).toBe(true);
});
test("The call's record keeps the reader's whole line, its \"…\" with it", () => {
  const s = turns.newSession("s", "s.jsonl");
  const o = `${"a".repeat(78)}\u{1F600}…`;
  for (const e of [{ k: "p", o: "human", t: "Run it", ts: "2026-11-01T09:00:00Z" }, { k: "u", n: "Bash", id: "toolu_1", in: "step 1", ts: "2026-11-01T09:00:01Z" },
    { k: "x", id: "toolu_1", ts: "2026-11-01T09:00:02Z", f: false, o }]) turns.apply(s, e);
  const info = s.turns.at(-1)?.steps?.find((g) => g.k === "group")?.info?.[0];
  expect(info?.o ?? null).toBe(o);
});

// The row as drawn: the tool's name, then the words fitted to the list's width.
async function rowWordsDrawn(events, w = 600) {
  const { v, cx } = await scripted(events);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.rootH = 720;
  const row = v.ledgerRows().find((r) => r.tool);
  return frameTree(v, cx)(row.key);
}
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const ask = { k: "p", o: "human", t: "Where is it?", ts: at(0) };
const end = [{ k: "t", t: "There." }, { k: "d", ms: 9000, ts: at(9) }];
test("The Trajectory row of a call with a result shows the arrow, and one still running does not", async () => {
  const done = await rowWordsDrawn([ask, { k: "u", n: "Bash", id: "toolu_1", in: "ls -d ~/code/acme-web", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(1.5), f: false, o: "/home/dev/code/acme-web" }, ...end]);
  expect(done?.filter((w) => w === "Bash" || w.startsWith("ls "))).toEqual(["Bash", "ls -d ~/code/acme-web → /home/dev/code/acme-web"]);
  const running = await rowWordsDrawn([ask, { k: "u", n: "Bash", id: "toolu_1", in: "ls -d ~/code/acme-web", ts: at(1) }]);
  expect(running?.filter((w) => w === "Bash" || w.startsWith("ls "))).toEqual(["Bash", "ls -d ~/code/acme-web"]);
});
test("The Trajectory row fits its words to the list: the whole path first, then the result in the rest", async () => {
  const edit = [ask, { k: "u", n: "Edit", id: "toolu_1", in: P, ts: at(1) }, { k: "x", id: "toolu_1", ts: at(1.5), f: false, o: R }, ...end];
  const shown = async (w) => (await rowWordsDrawn(edit, w))?.find((s) => s.includes("totals.ts")) ?? null;
  // 1,000 px: the list beside the detail is 700 px, and each row starts with its kind's word
  // (67 px where the icon square had 16), so 54 columns of the 61.
  expect(await shown(1000)).toBe(`${P} → export f…`);
  // 600 px, 47 columns: the path fits, the result has no room, so no arrow.
  expect(await shown(600)).toBe(P);
  // 420 px, 32 columns: the path is cut and keeps its end.
  expect(await shown(420)).toBe("…/acme-web/src/cart/totals.ts");
});

// A long line with no word in it, such as a rule of dashes in a subagent's result (which reaches
// jq whole, with no cap): the search starts at the start of a line only. Started anywhere, it
// went over the line again from each of its characters: 40,000 dashes took a minute, where this
// takes a few hundredths of a second. Each reader's own first_line is run as it is written.
test("jq's search for the first line with a word goes over a long line with no word once", () => {
  for (const file of ["core/extract.jq", "core/extract-pi.jq"]) {
    const text = readFileSync(join(import.meta.dir, "../mods/agent-threads", file), "utf8");
    const def = text.match(/^def first_line:\n[\s\S]*?^  else null end;$/m)?.[0];
    expect(def, file).toBeTruthy();
    const run = (s) => JSON.parse(execFileSync("jq", ["-c", `${def} first_line`], { input: JSON.stringify(s), encoding: "utf8", timeout: 20000 }));
    expect(run(`${"-".repeat(40000)}\n7  files \nnext`), file).toBe("7 files");
    expect(run("-".repeat(40000)), file).toBe(null);
    expect(run(`${"-".repeat(40000)} x`), file).toBe(`${"-".repeat(79)}…`);
    // The first line is still found at the start of the text, after an empty line, and after \r\n.
    expect([run("one\ntwo"), run("\n\n two\nthree"), run("--\r\ntwo\r\n")], file).toEqual(["one", "two", "two"]);
  }
});
