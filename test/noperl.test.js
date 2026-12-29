// A machine without perl used to read nothing from a Claude Code or Codex session, and no
// call's output from any session: the line filters before jq were perl alone, an empty pipe
// read as a chunk with no events, and the pane showed a session with no prompts or replies.
// Node now runs the same filters there (server/nojq.js), and with neither perl nor Node the
// lines go to jq as they are.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each test here starts many shells, jqs and Nodes one after another, which takes more than bun's
// 5 s on a machine with other work. The limit only ends a hung run.
setDefaultTimeout(60000);

const core = join(import.meta.dir, "../mods/agent-threads/core");
const nojq = join(import.meta.dir, "../mods/agent-threads/server/nojq.js");
const fixture = join(import.meta.dir, "fixtures/session.jsonl");

// A PATH with every program this one has but the ones whose names match.
function pathWithout(re) {
  const bin = mkdtempSync(join(tmpdir(), "threads-noperl-"));
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) if (!re.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  return bin;
}
const noPerl = pathWithout(/^perl/);
const noPerlNoNode = pathWithout(/^(perl|node$|nodejs$)/);
const has = (bin, name) => spawnSync("sh", ["-c", `command -v ${name}`], { env: { ...process.env, PATH: bin } }).status === 0;
const sh = (script, args, env = {}) => {
  const r = spawnSync("sh", [join(core, script), ...args], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env }, maxBuffer: 1 << 26 });
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
};
// The chunk line says perl was not found, and nothing else differs.
const plain = (ev) => ev.map((e) => (e.k === "chunk" ? { ...e, noperl: undefined } : e));

const tmp = mkdtempSync(join(tmpdir(), "threads-noperl-files-"));
const big = "é😀\\\"x".repeat(400);
// A Claude Code session whose results reach each branch of the filter: one call with text, a
// text cut at 600 characters inside a character and an escape, two calls on a line, an error,
// a subagent's launch result, and a result line with no id.
function claudeSession() {
  const f = join(tmp, "claude.jsonl");
  const user = (content, ts, extra = {}) => JSON.stringify({ type: "user", message: { role: "user", content }, uuid: `u${ts}`, timestamp: `2026-01-02T03:00:${ts}.000Z`, ...extra });
  const asst = (content, ts) => JSON.stringify({ type: "assistant", message: { id: `m${ts}`, model: "stub-1", role: "assistant", type: "message", content, usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `a${ts}`, timestamp: `2026-01-02T03:00:${ts}.000Z` });
  const use = (id) => ({ type: "tool_use", id, name: "Bash", input: { command: `echo ${id}` } });
  const res = (id, content, extra = {}) => ({ type: "tool_result", tool_use_id: id, content, ...extra });
  writeFileSync(f, `${[
    user("Run the checks", "01"),
    asst([{ type: "text", text: "Running." }, use("toolu_a"), use("toolu_b"), use("toolu_c"), use("toolu_d"), use("toolu_e")], "02"),
    user([res("toolu_a", "ok, done é")], "03"),
    user([res("toolu_b", JSON.parse(`"${big}"`))], "04"),
    user([res("toolu_c", [{ type: "text", text: "first" }]), res("toolu_d", "second", { is_error: true })], "05"),
    user([res("toolu_e", "launched")], "06", { toolUseResult: { agentId: "agent_1", status: "async_launched" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "no id" }] }, timestamp: "2026-01-02T03:00:07.000Z" }),
    JSON.stringify({ type: "file-history-snapshot", snapshot: {} }),
    asst([{ type: "text", text: "All green, é." }], "08"),
  ].join("\n")}\n`);
  return f;
}
// A Codex rollout with a passing output, a failing one, one with no call id, a line the
// reader drops and a reasoning line.
function codexSession() {
  const f = join(tmp, "codex.jsonl");
  const line = (ts, type, payload, extra = {}) => JSON.stringify({ timestamp: `2026-01-02T03:00:${ts}Z`, ...extra, type, payload });
  writeFileSync(f, `${[
    line("00", "session_meta", { id: "s1", cwd: "/tmp/threads-demo" }, { ordinal: 0 }),
    line("01", "event_msg", { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", content: [{ type: "input_text", text: "Count the files, é" }] } }, { ordinal: 1 }),
    line("02", "response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Thinking it over" }] }, { ordinal: 2 }),
    line("03", "response_item", { type: "function_call", name: "shell", call_id: "call_1", arguments: JSON.stringify({ cmd: "ls" }) }, { ordinal: 3 }),
    line("04", "response_item", { type: "function_call_output", call_id: "call_1", output: "Process exited with code 0\nOutput:\n3 files, é" }, { ordinal: 4 }),
    line("05", "response_item", { type: "custom_tool_call", name: "exec", call_id: "call_2", input: "x" }, { ordinal: 5 }),
    line("06", "response_item", { type: "custom_tool_call_output", call_id: "call_2", output: JSON.stringify({ output: "boom", metadata: { exit_code: 2 } }) }, { ordinal: 6 }),
    line("07", "response_item", { type: "function_call_output", output: "no id" }, { ordinal: 7 }),
    line("08", "event_msg", { type: "token_usage_record", n: 1 }, { ordinal: 8 }),
    line("09", "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "There are 3 files." }] }, { ordinal: 9 }),
  ].join("\n")}\n`);
  return f;
}

test("the test's own paths hide what they say they hide", () => {
  expect(has(noPerl, "perl")).toBe(false);
  expect(has(noPerl, "node")).toBe(true);
  expect(has(noPerlNoNode, "perl")).toBe(false);
  expect(has(noPerlNoNode, "node")).toBe(false);
  expect(has(noPerlNoNode, "jq")).toBe(true);
});

for (const [name, file, harness] of [["the staged session", fixture, "claude"], ["a session that reaches every branch", claudeSession(), "claude"]]) {
  test(`without perl, Node reads the same events from a Claude Code session (${name})`, () => {
    const withPerl = sh("extract.sh", [file, "0", "8000000", harness]);
    expect(withPerl.some((e) => e.k === "p")).toBe(true);
    expect(withPerl.some((e) => e.k === "x")).toBe(true);
    for (const env of [{ PATH: noPerl }, { PATH: noPerl, THREADS_NOJQ: "1" }]) {
      const got = sh("extract.sh", [file, "0", "8000000", harness], env);
      expect(got.find((e) => e.k === "chunk").noperl).toBe(true);
      expect(plain(got)).toEqual(plain(withPerl));
    }
  });
}

test("without perl, Node reads the same events from a Codex session, with reasoning and from an ordinal too", () => {
  const f = codexSession();
  for (const [args, env] of [[[], {}], [["reasoning"], {}], [[], { THREADS_FROM_ORDINAL: "5" }]]) {
    const withPerl = sh("extract.sh", [f, "0", "8000000", "codex", ...args], env);
    expect(withPerl.filter((e) => e.k === "x").map((e) => [e.id, e.f])).toEqual(env.THREADS_FROM_ORDINAL ? [["call_2", true]] : [["call_1", false], ["call_2", true]]);
    for (const more of [{ PATH: noPerl }, { PATH: noPerl, THREADS_NOJQ: "1" }]) {
      expect(plain(sh("extract.sh", [f, "0", "8000000", "codex", ...args], { ...env, ...more }))).toEqual(plain(withPerl));
    }
  }
});

// With neither, jq reads the lines whole. Every event must still be the same as with perl,
// but for two things only the filter makes: a Codex call's result event (its time and failed
// mark), and, for a Claude Code line with more than one result, the one failed mark the
// filter gives the whole line (jq then has each result's own).
test("with neither perl nor Node, jq reads the same events but a Codex call's result and a shared failed mark", () => {
  const same = (ev, harness) => plain(ev)
    .filter((e) => !(harness === "codex" && e.k === "x"))
    .map((e) => (e.k === "x" ? { ...e, f: undefined } : e));
  for (const [f, harness, args, env] of [
    [fixture, "claude", [], {}], [claudeSession(), "claude", [], {}], [claudeSession(), "claude", ["reasoning"], {}],
    [codexSession(), "codex", [], {}], [codexSession(), "codex", ["reasoning"], {}], [codexSession(), "codex", [], { THREADS_FROM_ORDINAL: "5" }],
  ]) {
    const withPerl = sh("extract.sh", [f, "0", "8000000", harness, ...args], env);
    const got = sh("extract.sh", [f, "0", "8000000", harness, ...args], { ...env, PATH: noPerlNoNode });
    expect(withPerl.filter((e) => e.k === "p" || e.k === "t").length).toBeGreaterThan(env.THREADS_FROM_ORDINAL ? 0 : 1);
    expect(withPerl.some((e) => e.k === "u")).toBe(true);
    expect(got.find((e) => e.k === "chunk").noperl).toBe(true);
    expect(same(got, harness)).toEqual(same(withPerl, harness));
    if (harness === "claude") {
      // A result alone on its line has the same failed mark on every path.
      const alone = (ev) => ev.filter((e) => e.k === "x" && ["toolu_a", "toolu_b", "toolu_e"].includes(e.id)).map((e) => [e.id, e.f]);
      expect(alone(got)).toEqual(alone(withPerl));
    }
  }
});

// A subagent's rollout starts with a copy of its parent's history, and the ATIF export reads
// from the subagent's own first line (THREADS_FROM_ORDINAL). jq cannot tell the lines apart
// after the fact, so the last stand-in keeps the same lines by their ordinal.
test("with neither perl nor Node, a Codex read from an ordinal leaves out the lines before it", () => {
  const f = join(tmp, "codex-sub.jsonl");
  const line = (n, type, payload) => JSON.stringify({ timestamp: `2026-01-02T03:00:0${n}Z`, ordinal: n, type, payload });
  const prompt = (n, text) => line(n, "event_msg", { type: "item_completed", turn_id: `t${n}`, item: { type: "UserMessage", content: [{ type: "input_text", text }] } });
  const reply = (n, text) => line(n, "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text }] });
  writeFileSync(f, `${[
    line(0, "session_meta", { id: "s2", cwd: "/tmp/threads-demo" }),
    prompt(1, "Parent prompt"),
    line(2, "response_item", { type: "function_call", name: "shell", call_id: "call_1", arguments: JSON.stringify({ cmd: "ls" }) }),
    reply(3, "Parent reply"),
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "No ordinal" }] } }),
    prompt(5, "Own prompt"),
    line(6, "response_item", { type: "function_call", name: "shell", call_id: "call_2", arguments: JSON.stringify({ cmd: "pwd" }) }),
    reply(12, "Done."),
  ].join("\n")}\n`);
  const shown = (ev) => ev.filter((e) => e.k === "p" || e.k === "t" || e.k === "u").map((e) => [e.k, e.t ?? e.id]);
  for (const from of ["5", "6", "12", "13", "0"]) {
    const withPerl = sh("extract.sh", [f, "0", "8000000", "codex"], { THREADS_FROM_ORDINAL: from });
    const got = sh("extract.sh", [f, "0", "8000000", "codex"], { THREADS_FROM_ORDINAL: from, PATH: noPerlNoNode });
    expect(shown(got)).toEqual(shown(withPerl));
    if (from === "5") expect(shown(got)).toEqual([["p", "Own prompt"], ["u", "call_2"], ["t", "Done."]]);
  }
  // A value that is not a number is no ordinal: the whole file, as with perl.
  const all = sh("extract.sh", [f, "0", "8000000", "codex"], { THREADS_FROM_ORDINAL: "x", PATH: noPerlNoNode });
  expect(shown(all).length).toBe(7);
});

test("without perl, a call's input and output are read the same", () => {
  for (const [f, harness, ids] of [[claudeSession(), "claude", "toolu_a toolu_d"], [codexSession(), "codex", "call_1 call_2"]]) {
    const withPerl = sh("calls.sh", [f, harness, ...ids.split(" ")]);
    expect(withPerl.length).toBeGreaterThan(1);
    for (const env of [{ PATH: noPerl }, { PATH: noPerl, THREADS_NOJQ: "1" }, { PATH: noPerlNoNode }]) {
      expect(sh("calls.sh", [f, harness, ...ids.split(" ")], env)).toEqual(withPerl);
    }
  }
});

test("the id filter keeps a line's bytes as they are, drops a line over the limit, and reads past a piece of 1 MB", () => {
  const long = `{"id":"toolu_a","t":"${"é😀".repeat(300000)}"}`;
  const input = `${long}\n{"id":"toolu_b"}\n{"id":"toolu_a","t":"short"}\n{"id":"toolu_a"}`;
  const run = (env) => spawnSync("node", [nojq, "pick-ids"], { input, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 1 << 26 }).stdout;
  expect(run({ IDS: " toolu_a  toolu_zz " })).toBe(`${long}\n{"id":"toolu_a","t":"short"}\n{"id":"toolu_a"}`);
  expect(run({ IDS: "toolu_a", THREADS_LINE_MAX: "100" })).toBe(`{"id":"toolu_a","t":"short"}\n{"id":"toolu_a"}`);
  expect(run({ IDS: "" })).toBe(input);
});
