// calls.sh: one step group's calls, read from a transcript by id, for level 3.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const script = join(import.meta.dir, "../mods/agent-threads/core/calls.sh");
const run = (...args) => {
  const r = spawnSync("sh", [script, ...args], { encoding: "utf8" });
  return { code: r.status, lines: r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)), err: r.stderr };
};

function transcript() {
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-sh-"));
  const file = join(dir, "t.jsonl");
  const pad = "z".repeat(5 * 1024 * 1024);
  const lines = [
    { type: "assistant", timestamp: "2026-11-01T09:00:01.000Z", message: { content: [{ type: "tool_use", id: "toolu_x1", name: "Bash", input: { command: "bun test cart", description: "Run the tests" } }] } },
    // Claude Code repeats a request's calls on api-request-blob lines, with no time: skipped.
    { type: "api-request-blob", message: { content: [{ type: "tool_use", id: "toolu_x1", name: "Bash", input: { command: "repeated" } }] } },
    { type: "user", timestamp: "2026-11-01T09:00:03.000Z", message: { content: [{ type: "tool_result", tool_use_id: "toolu_x1", content: [{ type: "text", text: "a\nb\nc" }, { type: "image" }] }] } },
    { type: "assistant", timestamp: "2026-11-01T09:00:04.000Z", message: { content: [{ type: "tool_use", id: "toolu_x2", name: "Read", input: { file_path: "src/cart.ts" } }] } },
    { type: "user", timestamp: "2026-11-01T09:00:05.000Z", message: { content: [{ type: "tool_result", tool_use_id: "toolu_x2", content: "no such file", is_error: true }] } },
    { type: "system", timestamp: "2026-11-01T09:00:06.000Z", content: pad },
    { type: "assistant", timestamp: "2026-11-01T09:00:07.000Z", message: { content: [{ type: "tool_use", id: "toolu_x3", name: "WebFetch", input: { url: "https://example.com/docs" } }] } },
    { type: "user", timestamp: "2026-11-01T09:00:08.000Z", message: { content: [{ type: "tool_result", tool_use_id: "toolu_x3", content: "x".repeat(30000) }] } },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
  return { dir, file };
}

test("calls.sh reads each call's input and output by id, on the conversation's own lines, and writes nothing", () => {
  const { dir, file } = transcript();
  const r = run(file, "claude", "toolu_x1", "toolu_x2", "toolu_x3");
  expect(r.code).toBe(0);
  expect(r.lines.filter((l) => l.k === "in")).toEqual([
    { id: "toolu_x1", k: "in", ts: "2026-11-01T09:00:01.000Z", in: "bun test cart" },
    { id: "toolu_x2", k: "in", ts: "2026-11-01T09:00:04.000Z", in: "src/cart.ts" },
    { id: "toolu_x3", k: "in", ts: "2026-11-01T09:00:07.000Z", in: "https://example.com/docs" },
  ]);
  const outs = r.lines.filter((l) => l.k === "out");
  expect(outs[0]).toEqual({ id: "toolu_x1", k: "out", ts: "2026-11-01T09:00:03.000Z", err: false, out: "a\nb\nc\n[Image]", lines: 4 });
  expect(outs[1]).toMatchObject({ id: "toolu_x2", err: true, out: "no such file" });
  // Long output is clipped at 24 KB.
  expect(outs[2].out.length).toBe(24576);
  expect(readdirSync(dir)).toEqual(["t.jsonl"]);
});

test("calls.sh --tail reads only the file's last 4 MB; bad ids, a missing file and other agents fail", () => {
  const { file } = transcript();
  const r = run("--tail", file, "claude", "toolu_x1", "toolu_x3");
  expect(r.code).toBe(0);
  expect(r.lines.map((l) => `${l.id}:${l.k}`)).toEqual(["toolu_x3:in", "toolu_x3:out"]);
  expect(run(file, "claude", "toolu_x1;rm").code).toBe(2);
  expect(run(file, "claude", "").code).toBe(2);
  expect(run(file).code).toBe(2);
  expect(run(`${file}.gone`, "claude", "toolu_x1").code).toBe(3);
  expect(run(file, "cursor", "call_1").code).toBe(4);
  expect(run(file, "claude").lines).toEqual([]);
});

test("calls.sh reads a subagent call's task name from its description, from the synthetic fixture", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-agents-"));
  const file = join(dir, "f.jsonl");
  spawnSync("bun", [join(import.meta.dir, "make-fixture.js"), file, "00000000-0000-4000-8000-000000000009", "/tmp/threads-demo", "--subagents"], { encoding: "utf8" });
  const ids = [...readFileSync(file, "utf8").matchAll(/"id":"(toolu_\d+_Agent)"/g)].map((m) => m[1]);
  expect(ids.length).toBe(3);
  const r = run(file, "claude", ...ids);
  expect(r.code).toBe(0);
  expect(r.lines.filter((l) => l.k === "in").map((l) => l.in)).toEqual(["Review range math", "Check time zones", "Audit the tests"]);
  expect(r.lines.filter((l) => l.k === "out").every((l) => l.out.startsWith("Async agent launched successfully."))).toBe(true);
});

// --detail, for the Trajectory's detail: each call's whole input beside the 400-character
// summary, as {"id","k":"whole","in","len"}. A shell call's command, a string input as it is,
// else compact JSON, cut at 16,384 characters, with its whole length. Made-up calls only.
function detailFile(lines) {
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-detail-"));
  const file = join(dir, "t.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}
const wholes = (r) => r.lines.filter((l) => l.k === "whole");

test("calls.sh --detail prints a Claude Code call's whole input: the command of a shell call, else compact JSON, cut at 16,384 characters", () => {
  const long = `bun test ${"x".repeat(20000)}`;
  const edit = { file_path: "src/cart.ts", old_string: "a\nb", new_string: "c" };
  const file = detailFile([
    { type: "assistant", timestamp: "2026-11-01T09:00:01.000Z", message: { content: [
      { type: "tool_use", id: "toolu_d1", name: "Bash", input: { command: "cd /work/demo && bun test cart", description: "Run the tests" } },
      { type: "tool_use", id: "toolu_d2", name: "Edit", input: edit },
      { type: "tool_use", id: "toolu_d3", name: "Bash", input: { command: long } },
    ] } },
    { type: "user", timestamp: "2026-11-01T09:00:02.000Z", message: { content: [{ type: "tool_result", tool_use_id: "toolu_d1", content: "ok" }] } },
  ]);
  const r = run("--detail", file, "claude", "toolu_d1", "toolu_d2", "toolu_d3");
  expect(r.code).toBe(0);
  expect(wholes(r)).toEqual([
    { id: "toolu_d1", k: "whole", in: "cd /work/demo && bun test cart", len: 30 },
    { id: "toolu_d2", k: "whole", in: JSON.stringify(edit), len: JSON.stringify(edit).length },
    { id: "toolu_d3", k: "whole", in: long.slice(0, 16384), len: long.length },
  ]);
  // The summary and the result lines are as without the flag, and no "raw" or "args" line.
  const plain = run(file, "claude", "toolu_d1", "toolu_d2", "toolu_d3");
  expect(r.lines.filter((l) => l.k !== "whole")).toEqual(plain.lines);
  expect(wholes(plain)).toEqual([]);
  expect(r.lines.some((l) => l.k === "args" || "raw" in l)).toBe(false);
  // With --tail too, in either order.
  expect(wholes(run("--tail", "--detail", file, "claude", "toolu_d1"))).toEqual([wholes(r)[0]]);
  expect(wholes(run("--detail", "--tail", file, "claude", "toolu_d1"))).toEqual([wholes(r)[0]]);
});

test("calls.sh --detail reads Codex, Pi and Antigravity calls' whole input too", () => {
  const codex = detailFile([
    { timestamp: "2026-11-01T09:00:01.000Z", type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "call_d1", arguments: '{"cmd":"cd /work/demo && make","yield_time_ms":1000}' } },
    { timestamp: "2026-11-01T09:00:02.000Z", type: "response_item", payload: { type: "function_call", name: "view", call_id: "call_d2", arguments: '{"path":"a.ts","range":[1,9]}' } },
    { timestamp: "2026-11-01T09:00:03.000Z", type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: "call_d3", input: "*** Begin Patch\n*** Add File: b.ts\n+x\n*** End Patch" } },
  ]);
  expect(wholes(run("--detail", codex, "codex", "call_d1", "call_d2", "call_d3")).map((l) => [l.id, l.in])).toEqual([
    ["call_d1", "cd /work/demo && make"],
    ["call_d2", '{"path":"a.ts","range":[1,9]}'],
    ["call_d3", "*** Begin Patch\n*** Add File: b.ts\n+x\n*** End Patch"],
  ]);
  const pi = detailFile([
    { type: "message", timestamp: "2026-11-01T09:00:01.000Z", message: { role: "assistant", content: [
      { type: "toolCall", id: "pc_1", name: "bash", arguments: { command: "ls cart" } },
      { type: "toolCall", id: "pc_2", name: "read", arguments: { path: "cart.ts", limit: 9 } },
    ] } },
  ]);
  expect(wholes(run("--detail", pi, "pi", "pc_1", "pc_2")).map((l) => [l.id, l.in])).toEqual([["pc_1", "ls cart"], ["pc_2", '{"path":"cart.ts","limit":9}']]);
  const agy = detailFile([
    { type: "PLANNER_RESPONSE", step_index: 3, created_at: "2026-11-01T09:00:01.000Z", status: "DONE",
      tool_calls: [{ name: "run_command", args: { CommandLine: "npm test", Cwd: "/work/demo" } }, { name: "view_file", args: { Path: "a.ts" } }] },
  ]);
  expect(wholes(run("--detail", agy, "antigravity", "s3.0", "s3.1")).map((l) => [l.id, l.in])).toEqual([["s3.0", "npm test"], ["s3.1", '{"Path":"a.ts"}']]);
});

// Claude Code's tool search answers with the names of the tools it loaded, and a read of a picture
// with the picture: neither is text, and the detail said "No output" of both.
test("a result of tool names lists them, and one of an image says so", () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-calls-kinds-")), "t.jsonl");
  const result = (id, content) => ({ type: "user", timestamp: "2026-11-01T09:00:03.000Z", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } };
  writeFileSync(file, [
    result("toolu_1", [{ type: "tool_reference", tool_name: "WebFetch" }, { type: "tool_reference", tool_name: "mcp__stock__list" }]),
    result("toolu_2", [image]),
    result("toolu_3", [{ type: "text", text: "The shelf" }, image, image]),
    result("toolu_4", [{ type: "tool_reference" }, { type: "tool_reference", tool_name: 7 }, { type: "tool_reference", tool_name: "Read" }, { type: "other", text: "no" }, null, 3]),
    result("toolu_5", []),
  ].map((l) => `${JSON.stringify(l)}\n`).join(""));
  const out = (env) => spawnSync("sh", [script, file, "claude", "toolu_1", "toolu_2", "toolu_3", "toolu_4", "toolu_5"], { encoding: "utf8", env: { ...process.env, ...env } }).stdout
    .split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((l) => [l.id, l.out, l.lines]);
  const want = [["toolu_1", "WebFetch\nmcp__stock__list", 2], ["toolu_2", "[Image]", 1], ["toolu_3", "The shelf\n[Image]\n[Image]", 3], ["toolu_4", "Read", 1], ["toolu_5", "", 0]];
  expect(out({})).toEqual(want);
  // The same without jq (server/nojq.js).
  expect(out({ THREADS_NOJQ: "1" })).toEqual(want);
});
