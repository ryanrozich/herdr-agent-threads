// bun test: a call's Trajectory row shows its input, an arrow and the first line of its result
// (issue 393): the words (detail.js), the Claude Code reader keeping the line (core/extract.sh),
// and the row as drawn (render harness). Made-up calls only.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameTree, scripted, setup } from "./render-harness.js";
import * as detail from "../mods/agent-threads/detail.js";

setup();

const words = (input, out) => detail.rowWords?.(input, out) ?? null;
const IN = detail.ROW_INPUT_MAX ?? null;
const OUT = detail.ROW_RESULT_MAX ?? null;

test("A call's row reads its input, an arrow and its result, each cut to a set length", () => {
  expect(words("ls -d ~/code/acme-web", "/home/dev/code/acme-web")).toBe("ls -d ~/code/acme-web → /home/dev/code/acme-web");
  expect([IN, OUT]).toEqual([24, 24]);
  const long = words("bun run build --filter acme-web --out dist/storefront", "Built dist/storefront in 4.1s (212 files, 1.8 MB)");
  expect(long).toBe(`${"bun run build --filter acme-web".slice(0, 23)}… → ${"Built dist/storefront in 4.1s".slice(0, 23)}…`);
  const [a, b] = long.split(" → ");
  expect([[...a].length, [...b].length]).toEqual([24, 24]);
  // Just at the length: nothing is cut.
  expect(words("x".repeat(24), "y".repeat(24))).toBe(`${"x".repeat(24)} → ${"y".repeat(24)}`);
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
function xEvents(results) {
  const dir = mkdtempSync(join(tmpdir(), "threads-rowres-"));
  const file = join(dir, "s.jsonl");
  const base = { isSidechain: false, userType: "external", cwd: "/work/acme-web", sessionId: "00000000-0000-4000-8000-000000000042", version: "2.1.316" };
  const lines = [JSON.stringify({ ...base, type: "user", message: { role: "user", content: "Run it" }, uuid: "u0", timestamp: "2026-11-01T09:00:00Z" })];
  results.forEach((content, i) => {
    lines.push(JSON.stringify({ ...base, type: "assistant", message: { id: `m${i}`, role: "assistant", type: "message", model: "claude-opus-5-5", content: [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `step ${i}` } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `a${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
    lines.push(JSON.stringify({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: `toolu_${i}`, type: "tool_result", content }] }, toolUseResult: { stdout: "x" }, uuid: `r${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
  });
  writeFileSync(file, `${lines.join("\n")}\n`);
  const out = execFileSync("sh", [extractor, file, "0", String(1 << 20), "claude"], { encoding: "utf8" });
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
  ]);
  expect(x.map((e) => e.o ?? null)).toEqual(["/home/dev/code/acme-web", "3 files changed", "said \"hi\" twice", null, `${"é".repeat(71)}${"\u{1F600}".repeat(9)}`, "a".repeat(80), `c${"\u0001".repeat(79)}`, `xx${"\u{1F600}".repeat(78)}`]);
  expect(x.map((e) => e.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => `toolu_${i}`));
});

// The row as drawn: "Bash", then the words with the arrow.
async function rowWordsDrawn(events) {
  const { v, cx } = await scripted(events);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.rootH = 720;
  const row = v.ledgerRows().find((r) => r.tool);
  return frameTree(v, cx)(row.key);
}
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
test("The Trajectory row of a call with a result shows the arrow, and one still running does not", async () => {
  const done = await rowWordsDrawn([{ k: "p", o: "human", t: "Where is it?", ts: at(0) },
    { k: "u", n: "Bash", id: "toolu_1", in: "ls -d ~/code/acme-web", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(1.5), f: false, o: "/home/dev/code/acme-web" },
    { k: "t", t: "There." }, { k: "d", ms: 9000, ts: at(9) }]);
  expect(done?.filter((w) => w === "Bash" || w.startsWith("ls "))).toEqual(["Bash", "ls -d ~/code/acme-web → /home/dev/code/acme-web"]);
  const running = await rowWordsDrawn([{ k: "p", o: "human", t: "Where is it?", ts: at(0) },
    { k: "u", n: "Bash", id: "toolu_1", in: "ls -d ~/code/acme-web", ts: at(1) }]);
  expect(running?.filter((w) => w === "Bash" || w.startsWith("ls "))).toEqual(["Bash", "ls -d ~/code/acme-web"]);
});
