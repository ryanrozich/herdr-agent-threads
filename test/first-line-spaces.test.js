// bun test: a result whose first line is very long and has many runs of white space is read
// without a long wait. jq's first_line (core/extract.jq, core/extract-pi.jq) made the runs one
// space over the whole line before it cut it to 80 characters: 45 s for 160,000 characters.
// It now does so only over the line's start, and gives the same text. jq sees a whole result
// where there is no perl and no Node on the PATH, so that is how these run. The limit is not a
// speed to keep: it tells well under a second from most of a minute. Made-up sessions only.
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
// A PATH with every program this one has but perl and Node (as test/first-line-long.test.js).
function pathWithout(re) {
  const bin = mkdtempSync(join(tmpdir(), "threads-first-line-spaces-"));
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) if (!re.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  return bin;
}
const jqOnly = pathWithout(/^(perl|node$|nodejs$)/);
const LIMIT_MS = 20000;

// Each result, and the first line its row shows.
const CASES = [
  // 160,000 characters of words with runs of spaces.
  [`${"word  ".repeat(26667)}\nmore`, `${"word ".repeat(16).slice(0, 79)}…`],
  // A long run of spaces does not lose what comes after it, or make a line empty.
  [`name${" ".repeat(500)}value`, "name value"],
  [`${" ".repeat(500)}indented\t\ttotal`, "indented total"],
  // 80 characters are kept whole, with spaces after them or not; 81 are cut.
  [`${"a  ".repeat(39)}bb${" ".repeat(500)}`, `${"a ".repeat(39)}bb`],
  [`${"a  ".repeat(39)}bbb`, `${"a ".repeat(39)}b…`],
  [`${"x".repeat(80)}  y`, `${"x".repeat(79)}…`],
];

// The reader runs as its own process group, so at the limit the jq it started ends with it.
async function firstLines(file, agent) {
  const p = spawn("sh", [extractor, file, "0", String(1 << 22), agent], { env: { ...process.env, PATH: jqOnly, THREADS_NOJQ: "0" }, stdio: ["ignore", "pipe", "ignore"], detached: true });
  let out = "";
  p.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
  let late = false;
  const timer = setTimeout(() => { late = true; try { process.kill(-p.pid, "SIGKILL"); } catch { /* ended meanwhile */ } }, LIMIT_MS);
  await new Promise((res) => p.on("close", res));
  clearTimeout(timer);
  expect(late).toBe(false);
  return out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.k === "x").map((e) => e.o ?? null);
}

test("a Claude Code result with a very long first line of spaced words is read at once, and runs of space are one", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-line-spaces-claude-")), "s.jsonl");
  const base = { isSidechain: false, userType: "external", cwd: "/work/acme-web", sessionId: "00000000-0000-4000-8000-000000000044", version: "2.1.316" };
  const lines = [JSON.stringify({ ...base, type: "user", message: { role: "user", content: "Run it" }, uuid: "u0", timestamp: "2026-11-01T09:00:00Z" })];
  CASES.forEach(([content], i) => {
    lines.push(JSON.stringify({ ...base, type: "assistant", message: { id: `m${i}`, role: "assistant", type: "message", model: "claude-opus-5-5", content: [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `step ${i}` } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `a${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
    lines.push(JSON.stringify({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: `toolu_${i}`, type: "tool_result", content }] }, toolUseResult: { stdout: "x" }, uuid: `r${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
  });
  writeFileSync(file, `${lines.join("\n")}\n`);
  expect(await firstLines(file, "claude")).toEqual(CASES.map(([, first]) => first));
}, 60000);

test("a Pi result with a very long first line of spaced words is read at once, and runs of space are one", async () => {
  const at = (sec) => `2026-01-02T03:00:${String(sec).padStart(2, "0")}.000Z`;
  const line = (sec, message) => `${JSON.stringify({ type: "message", id: `e${sec}`, parentId: null, timestamp: at(sec), message: { timestamp: Date.parse(at(sec)), ...message } })}\n`;
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-line-spaces-pi-")), "2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000020.jsonl");
  writeFileSync(file, [
    `${JSON.stringify({ type: "session", version: 3, id: "00000000-0000-7000-8000-000000000020", timestamp: at(0), cwd: "/home/dev/shop" })}\n`,
    line(1, { role: "user", content: [{ type: "text", text: "Run it" }] }),
    line(2, { role: "assistant", content: CASES.map((_, i) => ({ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command: `step ${i}` } })), model: "stub-1", stopReason: "toolUse", usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10 } }),
    ...CASES.map(([text], i) => line(3 + i, { role: "toolResult", toolCallId: `c${i}`, toolName: "bash", content: [{ type: "text", text }], details: {}, isError: false })),
  ].join(""));
  expect(await firstLines(file, "pi")).toEqual(CASES.map(([, first]) => first));
}, 60000);
