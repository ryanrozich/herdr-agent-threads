// bun test: calls.sh --page, one page of a call's result or whole input by its place in
// characters, which the Inspector's detail reads a long text with where no session server pages
// it (mods/agent-threads/pages.js scriptPage). Through jq and through Node (server/nojq.js), for
// Claude Code, Codex, Pi, Antigravity and OpenCode. Made-up calls only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chars, scriptPage, OUT_CAP, IN_CAP, PAGE } from "../mods/agent-threads/pages.js";

setDefaultTimeout(TEST_LIMIT_MS);

const CALLS = join(import.meta.dir, "../mods/agent-threads/core/calls.sh");
const hasJq = spawnSync("sh", ["-c", "command -v jq"]).status === 0;
// jq, and Node in its place: the same pages either way.
const WAYS = [...(hasJq ? [{ THREADS_NOJQ: "0" }] : []), { THREADS_NOJQ: "1" }];
const TS = "2026-11-01T09:00:00.000Z";

function run(args, env = {}) {
  const r = spawnSync("sh", [CALLS, ...args], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { out: r.stdout ?? "", err: r.stderr ?? "", code: r.status };
}
const parsed = (out) => out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
function transcript(lines) {
  const f = join(mkdtempSync(join(tmpdir(), "threads-calls-page-")), "t.jsonl");
  writeFileSync(f, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return f;
}
// Every page of a part, from its start: the text they make, how many there were, and what the
// last one said of the result's lines.
function pages(file, harness, id, part, max, env) {
  let from = 0;
  let text = "";
  let lines = 0;
  for (let n = 1; n < 200; n++) {
    const r = run(["--detail", "--page", `${part}:${from}:${max}`, file, harness, id], env);
    expect(r.code).toBe(0);
    const p = scriptPage(r.out, id, part, from);
    expect(chars(p.text)).toBeLessThanOrEqual(max);
    text += p.text;
    lines = p.lines;
    if (p.next == null) return { text, n, lines };
    from = p.next;
  }
  throw new Error("the pages never ended");
}

// About 190,000 characters in 6,000 lines, with characters of three and four bytes, so a
// page's edge is counted in characters or it lands wrong.
const BIG = Array.from({ length: 6000 }, (_, i) => `row ${i} of the build log ✓ \u{1F9EA} ${"x".repeat(i % 37)}`).join("\n");
const CMD = `printf '%s' "${"long argument \u{1F9EA} ".repeat(2500)}"`;

const claude = [
  { type: "assistant", timestamp: TS, message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: CMD } }, { type: "tool_use", id: "t2", name: "Read", input: { file_path: "a.txt" } }] } },
  { type: "user", timestamp: TS, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: BIG }, { type: "tool_result", tool_use_id: "t2", content: "short\ntext\n" }] } },
];
const codex = [
  { type: "response_item", timestamp: TS, payload: { type: "function_call", call_id: "c1", name: "shell", arguments: JSON.stringify({ cmd: CMD }) } },
  { type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: BIG, metadata: { exit_code: 0 } }) } },
];
const pi = [
  { type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "toolCall", id: "p1", name: "bash", arguments: { command: CMD } }] } },
  { type: "message", timestamp: TS, message: { role: "toolResult", toolCallId: "p1", isError: false, durationMs: 12, content: [{ type: "text", text: BIG }] } },
];
const agy = [
  { type: "PLANNER_RESPONSE", step_index: 3, created_at: TS, tool_calls: [{ name: "run", args: { CommandLine: CMD } }] },
  { type: "GENERIC", step_index: 4, status: "DONE", created_at: TS, content: `Created At: 1\nCompleted At: 2026-11-01T09:00:05Z\n${BIG}` },
];
const CASES = [["claude", claude, "t1"], ["codex", codex, "c1"], ["pi", pi, "p1"], ["antigravity", agy, "s3.0"]];

test("a result is read whole in pages by its place in characters, the same through jq and through Node", () => {
  for (const [harness, lines, id] of CASES) {
    const f = transcript(lines);
    for (const env of WAYS) {
      const got = pages(f, harness, id, "out", PAGE, env);
      expect(got.text).toBe(BIG);
      expect(got.n).toBe(Math.ceil(chars(BIG) / PAGE));
      expect(got.lines).toBe(6000);
      // A page of another size starts where the one before ended, whatever the size.
      expect(pages(f, harness, id, "out", 50001, env).text).toBe(BIG);
    }
  }
}, 120000);

test("a whole input is read in pages too, with --detail", () => {
  for (const [harness, lines, id] of CASES) {
    const f = transcript(lines);
    for (const env of WAYS) {
      const got = pages(f, harness, id, "in", 20000, env);
      expect(got.text).toBe(CMD);
      expect(got.n).toBe(Math.ceil(chars(CMD) / 20000));
    }
  }
}, 120000);

test("a page's line says how long the whole result is, and a read with no --page only when the result fills it", () => {
  const f = transcript(claude);
  for (const env of WAYS) {
    const page = parsed(run(["--detail", "--page", "out:100:50", f, "claude", "t1"], env).out);
    const out = page.find((x) => x.k === "out");
    expect(out.chars).toBe(chars(BIG));
    expect(out.lines).toBe(6000);
    expect(out.out).toBe([...BIG].slice(100, 150).join(""));
    // The whole input on a page of the output is the first read's: its first 16,384 characters.
    expect(chars(page.find((x) => x.k === "whole").in)).toBe(IN_CAP);
    const plain = parsed(run(["--detail", f, "claude", "t1"], env).out);
    const first = plain.find((x) => x.k === "out");
    // A result that fills the first read says how long it is; a short one has no such field.
    expect(Object.keys(first)).toEqual(["id", "k", "ts", "err", "out", "lines", "chars"]);
    expect(first.chars).toBe(chars(BIG));
    expect(Object.keys(parsed(run(["--detail", f, "claude", "t2"], env).out).find((x) => x.k === "out"))).toEqual(["id", "k", "ts", "err", "out", "lines"]);
    expect(first.out).toBe([...BIG].slice(0, OUT_CAP).join(""));
    const whole = plain.find((x) => x.k === "whole");
    expect(Object.keys(whole)).toEqual(["id", "k", "in", "len"]);
    expect(chars(whole.in)).toBe(IN_CAP);
    expect(whole.len).toBe(chars(CMD));
    // A page past the end is empty, and still says how long the result is.
    const past = parsed(run(["--detail", "--page", `out:${chars(BIG) + 5}:50`, f, "claude", "t1"], env).out).find((x) => x.k === "out");
    expect(past.out).toBe("");
    expect(past.chars).toBe(chars(BIG));
    // A short result is one page.
    expect(scriptPage(run(["--detail", "--page", `out:0:${PAGE}`, f, "claude", "t2"], env).out, "t2", "out", 0)).toEqual({ text: "short\ntext\n", next: null, lines: 3 });
  }
});

test("a page that is not <in|out>:<from>:<max> is refused, and an inherited one is not used", () => {
  const f = transcript(claude);
  for (const bad of ["out:0", "out:x:5", "mid:0:5", "out:0:0", "out::5", "out:5:", "out:1:2:3", "out:-1:5", "in:0:5 ", ""]) {
    const r = run(["--detail", "--page", bad, f, "claude", "t1"]);
    expect([bad, r.code]).toEqual([bad, 2]);
    expect(r.out).toBe("");
  }
  // The page is the option's alone: one left in the environment changes nothing.
  for (const env of WAYS) {
    const r = parsed(run(["--detail", f, "claude", "t1"], { ...env, THREADS_PART: "out", THREADS_FROM: "7", THREADS_MAX: "9" }).out).find((x) => x.k === "out");
    expect(chars(r.out)).toBe(OUT_CAP);
    expect(r.out).toBe([...BIG].slice(0, OUT_CAP).join(""));
  }
});

test("an OpenCode result is read whole in pages", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-page-oc-"));
  const path = join(dir, "opencode.db");
  const db = new Database(path);
  const SID = "ses_0001page";
  const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/shop', 'Cart rounding', 1000, 9000, null)", [SID]);
  db.run("insert into message values (?, ?, ?, ?)", ["msg_u1", SID, T0, JSON.stringify({ role: "user" })]);
  db.run("insert into message values (?, ?, ?, ?)", ["msg_a1", SID, T0 + 100, JSON.stringify({ role: "assistant", parentID: "msg_u1" })]);
  db.run("insert into part values (?, ?, ?, ?)", ["prt_0001", "msg_a1", SID, JSON.stringify({ type: "tool", tool: "bash", callID: "call_big", state: { status: "completed", input: { command: "cat build.log" }, output: BIG, title: "x", time: { start: T0 + 100, end: T0 + 200 } } })]);
  db.close();
  const f = `${path}#${SID}`;
  const got = pages(f, "opencode", "call_big", "out", PAGE);
  expect(got.text).toBe(BIG);
  expect(got.n).toBe(Math.ceil(chars(BIG) / PAGE));
  expect(got.lines).toBe(6000);
  // With no --page: the first 24 KB, and how long the whole result is.
  const first = parsed(run([f, "opencode", "call_big"]).out).find((x) => x.k === "out");
  expect(first.out).toBe([...BIG].slice(0, OUT_CAP).join(""));
  expect(first.chars).toBe(chars(BIG));
}, 60000);
