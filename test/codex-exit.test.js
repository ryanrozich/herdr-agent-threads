// bun test: a Codex call's failure mark goes by its commands' own exit codes (#1033). Codex's
// exec tool prints what its script chose to print, so a text that speaks of an exit code marked a
// call that worked, and a failed command whose code was not printed marked none. Each command
// that ends writes a line of its own with its code, and the list (extract.sh, core/turns.js) and
// the opened call (calls.sh) both read it, in perl (core/codex-lines.pl) and in Node
// (server/codexlines.js). Rollouts are built here line by line, with made-up commands.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const mod = join(import.meta.dir, "../mods/agent-threads");
const dir = mkdtempSync(join(tmpdir(), "threads-codex-exit-"));
let files = 0;

const item = (type, payload) => ({ type, payload });
const ask = item("event_msg", { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", content: [{ type: "text", text: "Sort the shelf" }] } });
const call = (id, name = "exec") => item("response_item", { type: "custom_tool_call", status: "completed", call_id: id, name, input: "text(await run())" });
const shell = (id) => item("response_item", { type: "local_shell_call", call_id: id, action: { type: "exec", command: ["ls"] } });
const out = (id, text, head = "Script completed\nWall time 0.1 seconds\nOutput:\n") => item("response_item", { type: "custom_tool_call_output", call_id: id, output: [{ type: "input_text", text: head }, { type: "input_text", text }] });
const ran = (code, text = "bun test shelf", said = "", more = {}) => item("event_msg", { type: "item_completed", thread_id: "s", turn_id: "t1", item: {
  type: "CommandExecution", id: "exec-1", command: ["/bin/zsh", "-lc", text], cwd: "/w", parsed_cmd: [{ type: "unknown", cmd: text }],
  source: "unified_exec_startup", status: code === 0 ? "completed" : "failed", aggregated_output: said, exit_code: code, duration: { secs: 0, nanos: 1 }, ...more } });
const end = item("event_msg", { type: "task_complete", duration_ms: 5000 });

function rollout(items) {
  const f = join(dir, `rollout-${files++}.jsonl`);
  const at = (n) => `2026-01-02T03:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000Z`;
  writeFileSync(f, items.map((x, n) => `${JSON.stringify({ timestamp: at(n), ordinal: n, ...x })}\n`).join(""));
  return f;
}
const filter = (how, name, text, env = {}) => (how === "perl"
  ? execFileSync("perl", [join(mod, "core/codex-lines.pl"), ...name], { input: text, encoding: "utf8", env: { ...process.env, ...env } })
  : execFileSync("node", [join(mod, "server/nojq.js"), `${name[0]}-codex`, ...name.slice(1)], { input: text, encoding: "utf8", env: { ...process.env, ...env } }));

// The marks of a rollout's calls, by id: the list's, and the opened call's. The list reads in
// steps of size bytes.
function marks(f, ids, size = 1 << 20) {
  const s = newSession("s", f);
  for (let offset = 0, n = 0; n < 1000; n++) {
    const r = parseChunk(execFileSync("sh", [join(mod, "core/extract.sh"), f, String(offset), String(size), "codex"], { encoding: "utf8" }));
    for (const e of r.events) apply(s, e);
    if (!r.used) break;
    offset += r.used;
  }
  const list = {};
  for (const t of s.turns) for (const g of t.steps) (g.ids ?? []).forEach((id, i) => { list[id] = g.info[i].f; });
  const opened = Object.fromEntries(execFileSync("sh", [join(mod, "core/calls.sh"), f, "codex", ...ids], { encoding: "utf8" })
    .split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.k === "out").map((e) => [e.id, e.err]));
  return { list, opened };
}
function both(items, want, size) {
  const { list, opened } = marks(rollout([ask, ...items, end]), Object.keys(want), size);
  expect(list).toEqual(want);
  expect(opened).toEqual(want);
}

test("a call whose commands all worked is not marked, whatever its output says", () => {
  both([call("a"), ran(0), out("a", '{"chunk_id":"9","exit_code":1,"output":"an old report"}\nProcess exited with code 1')], { a: false });
});

test("a call with a failed command is marked, though its script printed only the command's text", () => {
  both([call("a"), ran(0), ran(2), ran(0), out("a", "two books are missing")], { a: true });
});

test("a search that finds nothing is no failure, and a test run that ends with 1 is one", () => {
  both([
    call("a"), ran(1, "rg teapot shelf"), out("a", '{"exit_code":1,"output":""}'),
    call("b"), ran(1, "bun test shelf"), out("b", "1 fail"),
  ], { a: false, b: true });
});

test("a command that ends with no call open marks none", () => {
  both([call("a"), ran(0), out("a", "started"), ran(1), call("b"), ran(0), out("b", "done")], { a: false, b: false });
});

test("a call with no command lines goes by its output, as before", () => {
  both([
    call("a"), out("a", '{"chunk_id":"9","exit_code":2,"output":"no such shelf"}'),
    call("b"), out("b", "sorted"),
    call("c"), ran(0), out("c", "sorted"),
    call("d"), out("d", "TypeError", "Script failed\nWall time 0.1 seconds\nOutput:\n"),
  ], { a: true, b: false, c: false, d: true });
});

test("a script that failed after its commands worked is marked: the tool says so itself", () => {
  both([
    call("a"), ran(0), out("a", "TypeError: no shelf", "Script failed\nWall time 0.1 seconds\nOutput:\n"),
    call("b"), ran(0), item("response_item", { type: "custom_tool_call_output", call_id: "b", output: "aborted by user after 3.0s" }),
    // The same words further down are the script's own text.
    call("c"), ran(0), out("c", "Script failed\nnot this one"),
  ], { a: true, b: true, c: false });
});

test("a command belongs to the newest open call that runs commands", () => {
  both([
    call("a"), call("agent", "spawn_agent"), ran(3), out("agent", "started"), out("a", "x"),
    call("b"), out("b", "still running"), call("w", "wait"), ran(3), out("w", "x"),
    shell("l"), ran(3), item("response_item", { type: "function_call_output", call_id: "l", output: "x" }),
    call("s", "sleep"), ran(3), out("s", "x"),
    call("old"), call("new"), ran(3), out("new", "x"), ran(0), out("old", "x"),
  ], { a: true, agent: false, b: false, w: true, l: true, s: false, old: false, new: true });
});

test("a call read in many small steps gets the same mark", () => {
  const items = [];
  const want = {};
  for (let i = 0; i < 12; i++) {
    items.push(call(`c${i}`), ran(0), ran(i % 3 === 1 ? 2 : 0, "sort shelf", "x".repeat(300)), ran(0), out(`c${i}`, "x"));
    want[`c${i}`] = i % 3 === 1;
  }
  both(items, want, 1500);
});

test("the opened call takes its own commands only, also when another call is asked for", () => {
  const f = rollout([ask, call("a"), ran(2), out("a", "x"), call("b"), ran(0), out("b", "x"), end]);
  for (const [id, err] of [["a", true], ["b", false]]) expect(marks(f, [id]).opened).toEqual({ [id]: err });
});

// What ended with 1, and whether that is a failure.
const LET_OFF = [
  "rg teapot", "grep -q teapot shelf.txt", "egrep x f", "ag x", "ack x", "/usr/bin/grep x f", "command grep x f", "LC_ALL=C grep x f", "A='b c' rg x",
  "git grep teapot", "git -C shelf diff --exit-code", "git --no-pager diff --quiet", "diff a.txt b.txt", "cmp a b", "diff <(sort a) <(sort b)",
  "cd shelf && rg teapot", "cd shelf &&\n  rg 'a|b' src", "echo looking; rg \"cup; bowl && plate\" src", "cat shelf.txt | grep teapot", "bun test; rg teapot",
  "false || rg teapot", "rg a && rg b", "rg teapot 2>&1", "rg teapot 2>/dev/null", "rg teapot \\\n  src", "rg teapot # then the cups", "set -e\ncd shelf\nrg teapot", "rg \"a\\\"b\"",
  "rg teapot\n", "rg $(cat names) src", "trap 'rm -f tmp.txt' EXIT; rg teapot", "set -u; bun test; rg teapot",
];
const FAILED = [
  "bun test", "ls nowhere", "test -f shelf", "false", "", "node -e 'process.exit(1)' # rg", "rg teapot | head -1", "rg teapot; bun test", "bun test && rg teapot", "bun test && cd shelf && rg teapot",
  "! rg teapot", "grep x f && exit 1", "check || exit 1; rg teapot", "for f in a b; do rg x $f; done", "if true; then rg x; fi", "(cd shelf && bun test)",
  "set -e; bun test; rg teapot", "set -euo pipefail\nbun test | rg teapot", "cat <<X\nrg\nX\nrg teapot", "echo `date`; rg teapot", "echo 'open; rg teapot", "rg (teapot", "git status", "git log --grep=x",
  "xargs grep x", "rgx teapot", "echo grep", "A=$(bun test) && rg teapot",
  "set -u -e; bun test; rg teapot", "set -x +u -eo pipefail; bun test; rg teapot", "trap 'exit 1' EXIT; rg teapot",
];
test("only a named search or comparison that gave the code 1 is let off, in perl and in Node alike", () => {
  const texts = [...LET_OFF, ...FAILED];
  // A call's line before each: commands one after another are told as one.
  const input = texts.map((t, i) => `${JSON.stringify(call(`c${i}`))}\n${JSON.stringify(ran(1, t))}\n`).join("");
  for (const how of ["perl", "node"]) {
    const got = filter(how, ["pre", ""], input).split("\n").filter((l) => l.startsWith('{"type":"_y"')).map((l) => JSON.parse(l).payload.f);
    expect(got.length).toBe(texts.length);
    expect(texts.filter((_, i) => !got[i])).toEqual(LET_OFF);
  }
});

test("every other code counts, a search's own too, and so does a search that never ran: no such folder, or the shell refused", () => {
  for (const [line, f] of [
    [ran(2, "rg teapot"), true], [ran(143, "rg teapot"), true], [ran(-1, "rg teapot"), true], [ran(0, "bun test"), false],
    [ran(1, "cd nowhere && rg x", "zsh:cd:1: no such file or directory: nowhere"), true], [ran(1, "cd nowhere && rg x", "bash: line 1: cd: nowhere: No such file or directory"), true],
    // The shell's own word at the start of a line: a pattern that matches no file, a file it cannot open.
    [ran(1, "rg x src/*.jsx", "zsh:1: no matches found: src/*.jsx"), true], [ran(1, "echo a\nrg x src/*.jsx", "a\nzsh:2: no matches found: src/*.jsx\n"), true],
    [ran(1, "grep x < gone", "/bin/bash: line 1: gone: No such file or directory"), true], [ran(1, "rg x > /no/y", "sh: 1: cannot create /no/y: Directory nonexistent"), true],
    [ran(1, "cat log.txt; rg x", "the log says zsh:1: no matches found"), false], [ran(1, "cat log.txt; rg x", "run.sh: 3 books"), false],
    [ran(1, "rg x", "", { command: ["rg", "x"] }), true],
    [ran(null, "rg x", "", { status: "declined" }), true], [ran(null, "rg x", "", { status: "completed" }), false],
    // The words in a command's text or output are not the line's own.
    [ran(0, 'echo \'"exit_code":2\'', '"exit_code":3'), false],
  ]) for (const how of ["perl", "node"]) expect(JSON.parse(filter(how, ["pre", ""], `${JSON.stringify(line)}\n`))).toEqual({ type: "_y", payload: { f } });
});

test("perl and Node print the same bytes for a rollout, for the list and for the opened call", () => {
  const f = rollout([
    item("session_meta", { id: "s" }), ask, item("response_item", { type: "reasoning", summary: [] }), call("a"), ran(0, "echo é \\ \"x\""), ran(0), ran(1), ran(0), out("a", "é"),
    call("b"), ran(1, "rg é"), out("b", "x", "Script failed\n"), ran(2), call("w", "wait"), ran(0), out("w", "x"), call("n"), out("n", "tool failed"),
    item("compacted", { message: "", replacement_history: [{ type: "function_call", name: "exec", call_id: "a" }] }), end,
  ]);
  const text = execFileSync("cat", [f], { encoding: "utf8" });
  for (const [name, env] of [[["pre", ""], {}], [["pre", "1"], {}], [["pre", ""], { THREADS_FROM_ORDINAL: "5" }], [["pick"], { IDS: "a w " }], [["pick"], { IDS: "b n " }], [["pick"], { IDS: "a", THREADS_LINE_MAX: "300" }]]) {
    const perl = filter("perl", name, text, env);
    expect(perl).not.toBe("");
    expect(filter("node", name, text, env)).toBe(perl);
  }
  // Commands that end one after another reach the reader as one line for each change for the worse.
  expect(filter("perl", ["pre", ""], text).split("\n").filter((l) => l.startsWith('{"type":"_y"')).map((l) => JSON.parse(l).payload.f)).toEqual([false, true, false, true, false]);
});

test("the opened call keeps its text and its length through the mark", () => {
  const f = rollout([ask, call("a"), ran(2), out("a", "é\nlast"), end]);
  for (const env of [{}, { THREADS_NOJQ: "1" }]) {
    const got = execFileSync("sh", [join(mod, "core/calls.sh"), f, "codex", "a"], { encoding: "utf8", env: { ...process.env, ...env } }).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(got.map((e) => e.k)).toEqual(["in", "out"]);
    expect(got[1]).toMatchObject({ err: true, out: "Script completed\nWall time 0.1 seconds\nOutput:\n\né\nlast", lines: 6, ts: "2026-01-02T03:00:03.000Z" });
  }
});
