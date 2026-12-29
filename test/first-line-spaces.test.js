// bun test: a result whose first line is very long, of words with runs of space between, costs
// the read nothing to speak of. The runs were made one over the whole line before it was cut to
// 80 characters (first_line, in core/extract.jq and core/extract-pi.jq), at a cost that grows with
// the square of the line: 4 to 9 s for 40,000 characters on jq 1.7, more than a minute for the
// 240,000 here. A subagent's launch result reaches jq uncut; other results do only where no filter
// has made them short (no perl and no Node on the PATH), so that is how these run. The limit is
// not a speed to keep: it tells well under a second from more than a minute on any machine.
// Made-up sessions only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
// A PATH with every program this one has but perl and Node (as test/first-line-long.test.js).
function pathWithout(re) {
  const bin = mkdtempSync(join(tmpdir(), "threads-first-spaces-"));
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) if (!re.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  return bin;
}
const LIMIT_MS = 20000;
const LINE = `${"cart  total   ".repeat(17200)}\nmore`;
const CUT = `${"cart total ".repeat(8).slice(0, 79)}…`;

// Ended as a process group at the limit, so a slow jq ends with its reader.
async function firstLine(file, agent) {
  const p = spawn("sh", [join(core, "extract.sh"), file, "0", String(1 << 22), agent], { env: { ...process.env, PATH: pathWithout(/^(perl|node$|nodejs$)/), THREADS_NOJQ: "0" }, stdio: ["ignore", "pipe", "ignore"], detached: true });
  let out = "";
  p.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
  let late = false;
  const timer = setTimeout(() => { late = true; try { process.kill(-p.pid, "SIGKILL"); } catch { /* ended meanwhile */ } }, LIMIT_MS);
  await new Promise((res) => p.on("close", res));
  clearTimeout(timer);
  expect(late).toBe(false);
  return out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.k === "x").map((e) => e.o ?? null);
}

test("a Claude Code result with a 240,000 character first line of words and runs of space is read at once", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-spaces-claude-")), "s.jsonl");
  const base = { isSidechain: false, userType: "external", cwd: "/work/acme-web", sessionId: "00000000-0000-4000-8000-000000000044", version: "2.1.316" };
  writeFileSync(file, [
    { ...base, type: "user", message: { role: "user", content: "Run it" }, uuid: "u0", timestamp: "2026-11-01T09:00:00Z" },
    { ...base, type: "assistant", message: { id: "m0", role: "assistant", type: "message", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "toolu_0", name: "Bash", input: { command: "step" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: "a0", timestamp: "2026-11-01T09:00:01Z" },
    { ...base, type: "user", message: { role: "user", content: [{ tool_use_id: "toolu_0", type: "tool_result", content: LINE }] }, toolUseResult: { stdout: "x" }, uuid: "r0", timestamp: "2026-11-01T09:00:02Z" },
  ].map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect(await firstLine(file, "claude")).toEqual([CUT]);
});

test("a Pi result with a 240,000 character first line of words and runs of space is read at once", async () => {
  const at = (sec) => `2026-01-02T03:00:0${sec}.000Z`;
  const line = (sec, message) => `${JSON.stringify({ type: "message", id: `e${sec}`, parentId: null, timestamp: at(sec), message: { timestamp: Date.parse(at(sec)), ...message } })}\n`;
  const usage = { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10 };
  const file = join(mkdtempSync(join(tmpdir(), "threads-first-spaces-pi-")), "2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000020.jsonl");
  writeFileSync(file, [
    `${JSON.stringify({ type: "session", version: 3, id: "00000000-0000-7000-8000-000000000020", timestamp: at(0), cwd: "/home/dev/shop" })}\n`,
    line(1, { role: "user", content: [{ type: "text", text: "Why does the cart test fail?" }] }),
    line(2, { role: "assistant", content: [{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "bun test cart" } }], model: "stub-1", stopReason: "toolUse", usage }),
    line(3, { role: "toolResult", toolCallId: "c0", toolName: "bash", content: [{ type: "text", text: LINE }], details: {}, isError: false }),
  ].join(""));
  expect(await firstLine(file, "pi")).toEqual([CUT]);
});

// The cut keeps what the row shows: the same words as when the whole line's runs were made one.
const CASES = [
  ["80 characters and nothing after, then spaces", `${"a".repeat(78)}   b${" ".repeat(300)}`, `${"a".repeat(78)} b`],
  ["81 characters, the last after a run of space", `${"a".repeat(79)}   b${" ".repeat(300)}`, `${"a".repeat(79)}…`],
  ["80 characters, a run of space, then more", `${"a".repeat(80)}   b${" ".repeat(300)}`, `${"a".repeat(79)}…`],
  ["300 spaces ahead of its words", `${" ".repeat(300)}cart \t  total`, "cart total"],
  ["300 spaces between two words", `cart${" ".repeat(300)}total`, "cart total"],
  ["80 characters with 39 runs of space, then spaces", `${"a  ".repeat(39)}bb${" ".repeat(500)}`, `${"a ".repeat(39)}bb`],
  ["81 characters with 39 runs of space", `${"a  ".repeat(39)}bbb${" ".repeat(500)}`, `${"a ".repeat(39)}b…`],
];
for (const [name, text, want] of CASES) {
  test(`a long first line reads as before: ${name}`, () => {
    for (const f of ["extract.jq", "extract-pi.jq"]) {
      const def = readFileSync(join(core, f), "utf8").match(/^def first_line:\n[\s\S]*?^ {2}else null end;$/m)?.[0];
      expect(def).toBeTruthy();
      const r = spawnSync("jq", [`${def} first_line`], { input: JSON.stringify(text), encoding: "utf8" });
      expect(JSON.parse(r.stdout)).toBe(want);
    }
  });
}
