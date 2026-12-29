// bun test: a result whose first line is very long and has no letter or digit costs the read
// nothing to speak of. jq's search for the first line with a word (first_line, in
// core/extract.jq and core/extract-pi.jq) tried every character of such a line as a place to
// start, each try to the line's end: 4.5 s for 10,000 dashes and 67 s for 40,000 on jq 1.7. It
// now starts only where a line starts. jq sees a whole result only where no filter has made it
// short (no perl and no Node on the PATH), so that is how these run; the first 600 characters a
// filter keeps were never slow. The limit here is not a speed to keep: the read ends in well
// under a second, and without the fix in more than a minute, so 20 s tells the two apart on
// any machine. Made-up sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
// A PATH with every program this one has but perl and Node (as test/pi-results.test.js).
function pathWithout(re) {
  const bin = mkdtempSync(join(tmpdir(), "threads-first-line-"));
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) if (!re.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  return bin;
}
const jqOnly = pathWithout(/^(perl|node$|nodejs$)/);
const LIMIT_MS = 20000;
// A wordless first line of 40,000 characters, then the line with words.
const RULE = `${"-".repeat(40000)}\n  cart   total: 3  \nmore`;
// And one with no word anywhere: no first line, and no slower.
const BARE = `${"=".repeat(40000)}\n${"-".repeat(40000)}`;

// The reader runs as its own process group, so at the limit the jq it started ends with it and
// a slow search fails the test at the limit, not minutes later.
async function firstLines(file, agent) {
  const p = spawn("sh", [extractor, file, "0", String(1 << 22), agent], { env: { ...process.env, PATH: jqOnly, THREADS_NOJQ: "0" }, stdio: ["ignore", "pipe", "ignore"], detached: true });
  let out = "";
  p.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
  let late = false;
  const timer = setTimeout(() => { late = true; try { process.kill(-p.pid, "SIGKILL"); } catch { /* ended meanwhile */ } }, LIMIT_MS);
  await new Promise((res) => p.on("close", res));
  clearTimeout(timer);
  // Ended by the limit: the search was the slow one.
  expect(late).toBe(false);
  return out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.k === "x").map((e) => e.o ?? null);
}

test("a Claude Code result with a 40,000 character first line of no words is read at once, with its first worded line", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-line-claude-")), "s.jsonl");
  const base = { isSidechain: false, userType: "external", cwd: "/work/acme-web", sessionId: "00000000-0000-4000-8000-000000000043", version: "2.1.316" };
  const lines = [JSON.stringify({ ...base, type: "user", message: { role: "user", content: "Run it" }, uuid: "u0", timestamp: "2026-11-01T09:00:00Z" })];
  [RULE, BARE].forEach((content, i) => {
    lines.push(JSON.stringify({ ...base, type: "assistant", message: { id: `m${i}`, role: "assistant", type: "message", model: "claude-opus-5-5", content: [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `step ${i}` } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `a${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
    lines.push(JSON.stringify({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: `toolu_${i}`, type: "tool_result", content }] }, toolUseResult: { stdout: "x" }, uuid: `r${i}`, timestamp: `2026-11-01T09:00:0${i + 1}Z` }));
  });
  writeFileSync(file, `${lines.join("\n")}\n`);
  expect(await firstLines(file, "claude")).toEqual(["cart total: 3", null]);
}, 60000);

test("a Pi result with a 40,000 character first line of no words is read at once, with its first worded line", async () => {
  const at = (sec) => `2026-01-02T03:00:${String(sec).padStart(2, "0")}.000Z`;
  const line = (sec, message) => `${JSON.stringify({ type: "message", id: `e${sec}`, parentId: null, timestamp: at(sec), message: { timestamp: Date.parse(at(sec)), ...message } })}\n`;
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-line-pi-")), "2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000019.jsonl");
  writeFileSync(file, [
    `${JSON.stringify({ type: "session", version: 3, id: "00000000-0000-7000-8000-000000000019", timestamp: at(0), cwd: "/home/dev/shop" })}\n`,
    line(1, { role: "user", content: [{ type: "text", text: "Why does the cart test fail?" }] }),
    line(2, { role: "assistant", content: [{ type: "toolCall", id: "c_rule", name: "bash", arguments: { command: "bun test cart" } }, { type: "toolCall", id: "c_bare", name: "bash", arguments: { command: "ls" } }], model: "stub-1", stopReason: "toolUse", usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10 } }),
    line(3, { role: "toolResult", toolCallId: "c_rule", toolName: "bash", content: [{ type: "text", text: RULE }], details: {}, isError: false }),
    line(4, { role: "toolResult", toolCallId: "c_bare", toolName: "bash", content: [{ type: "text", text: BARE }], details: {}, isError: false }),
    line(5, { role: "assistant", content: [{ type: "text", text: "It rounds tax per line." }], model: "stub-1", stopReason: "stop", usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10 } }),
  ].join(""));
  expect(await firstLines(file, "pi")).toEqual(["cart total: 3", null]);
}, 60000);
