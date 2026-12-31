// bun test: the op agents (docs/protocol.md, server/agents.js): a Claude Code session's subagents,
// teammates and workflow runs, from the files beside its transcript. Everything here is made up,
// in the shape Claude Code 2.1.358 writes.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { startOf, tailState } from "../mods/agent-threads/server/agents.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { AGENT_READS, AGENTS_DEFAULT, AGENTS_MAX, CAP, capabilities, check } from "../mods/agent-threads/server/protocol.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-agents-"));
const server = createServer({});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const T0 = Date.UTC(2026, 11, 31, 9, 0, 0);
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const user = (s, text) => ({ type: "user", isSidechain: true, timestamp: iso(s), message: { role: "user", content: text } });
const result = (s, id, text) => ({ type: "user", isSidechain: true, timestamp: iso(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const model = (s, content, stop, more = {}) => ({ type: "assistant", isSidechain: true, timestamp: iso(s), effort: "low", message: { role: "assistant", model: "claude-haiku-5-5", stop_reason: stop, content }, ...more });
const says = (s, text, stop = "end_turn") => model(s, [{ type: "text", text }], stop);
const calls = (s, name, input) => model(s, [{ type: "tool_use", id: `toolu_${s}`, name, input }], "tool_use");
const failed = (s, text) => model(s, [{ type: "text", text }], "stop_sequence", { isApiErrorMessage: true, effort: undefined, message: { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text }] } });
const after = { type: "attachment", isSidechain: true, attachment: { type: "todo_reminder" } };

let made = 0;
// A session whose transcript is file; put writes one agent's two files, last written at s.
function session() {
  const base = join(dir, `s${++made}`);
  mkdirSync(join(base, "subagents"), { recursive: true });
  const at = (id, run, ext) => join(base, "subagents", ...(run ? ["workflows", run] : []), `agent-${id}.${ext}`);
  const touch = (id, s, run) => utimesSync(at(id, run, "jsonl"), T0 / 1000 + s, T0 / 1000 + s);
  return {
    base, file: `${base}.jsonl`, touch, path: (id, run) => at(id, run, "jsonl"),
    put(id, meta, lines, s, run = null) {
      if (run) mkdirSync(join(base, "subagents/workflows", run), { recursive: true });
      if (meta) writeFileSync(at(id, run, "meta.json"), JSON.stringify(meta));
      writeFileSync(at(id, run, "jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
      touch(id, s, run);
    },
    ask: async (more = {}) => { const r = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", file: `${base}.jsonl`, harness: "claude", ...more }))); expect(r.error).toBeUndefined(); return r.ok; },
  };
}
const sub = (description, more = {}) => ({ agentType: "Explore", description, model: "haiku", toolUseId: `toolu_${description.length}`, spawnDepth: 1, ...more });

test("a session's subagents and teammates are listed newest first, with who they are and how they stand", async () => {
  const S = session();
  S.put("a1", sub("Map the checkout"), [user(0, "Map it"), says(1, "Looking."), calls(2, "Read", { file_path: "cart/total.ts" })], 10);
  S.put("a2", sub("Find every tax rule", { parentAgentId: "a1", spawnDepth: 2 }), [user(1, "Find"), calls(2, "Grep", { pattern: "taxRate" }), result(3, "toolu_2", "2 files")], 11);
  S.put("a3", sub("Check the receipt", { finished: true }), [user(0, "Check"), says(5, "It adds up rounded lines.\nMore below."), after], 5);
  S.put("a4", sub("Run the browser tests", { finished: true }), [user(0, "Run"), says(3, "Starting.", null), failed(4, "API Error: overloaded")], 4);
  S.put("areviewer-01", { agentType: "reviewer", description: "Review the search", name: "reviewer", taskKind: "in_process_teammate", color: "blue", model: "haiku", spawnDepth: 0 }, [user(0, "Read"), says(6, "One test is missing.")], 6);
  const r = await S.ask();
  expect([r.count, r.states, r.runs, r.run_count]).toEqual([5, { open: 2, done: 2, failed: 1, stopped: 0 }, [], 0]);
  expect(Math.abs(r.now - Date.now())).toBeLessThan(TEST_LIMIT_MS);
  expect(r.agents.map((a) => [a.id, a.kind, a.name, a.state, a.up])).toEqual([
    ["a2", "subagent", "Find every tax rule", "open", "a1"],
    ["a1", "subagent", "Map the checkout", "open", null],
    ["areviewer-01", "teammate", "reviewer", "done", null],
    ["a3", "subagent", "Check the receipt", "done", null],
    ["a4", "subagent", "Run the browser tests", "failed", null],
  ]);
  const by = Object.fromEntries(r.agents.map((a) => [a.id, a]));
  expect(by.a1).toEqual({ id: "a1", kind: "subagent", name: "Map the checkout", type: "Explore", color: null, model: "claude-haiku-5-5", effort: "low", up: null, call: "toolu_16", state: "open", started: T0, at: T0 + 2000, last: { kind: "call", name: "Read", text: "cart/total.ts" } });
  expect(by.a2.last).toEqual({ kind: "call", name: "Grep", text: "taxRate" });
  expect(by.a3.last).toEqual({ kind: "text", name: null, text: "It adds up rounded lines." });
  expect([by.a4.last.text, by.a4.model]).toEqual(["API Error: overloaded", "claude-haiku-5-5"]);
  expect([by["areviewer-01"].color, by["areviewer-01"].type]).toEqual(["blue", "reviewer"]);
});

test("an agent that goes on is read again: a teammate that is written to is open, and done once it has answered", async () => {
  const S = session();
  S.put("at-1", { name: "tester", taskKind: "in_process_teammate" }, [user(0, "Run them"), says(1, "All pass.")], 1);
  const one = async () => (await S.ask()).agents.map((a) => [a.state, a.last.text, a.at - T0]);
  expect(await one()).toEqual([["done", "All pass.", 1000]]);
  appendFileSync(S.path("at-1"), `${JSON.stringify(user(9, "Which ones?"))}\n`);
  expect(await one()).toEqual([["open", "All pass.", 9000]]);
  appendFileSync(S.path("at-1"), `${JSON.stringify(says(11, "Two of them."))}\n`);
  expect(await one()).toEqual([["done", "Two of them.", 11000]]);
});

test("a subagent that ended on a call's result is done once Claude Code has noted its end", async () => {
  const S = session();
  const lines = [user(0, "Read"), calls(1, "Read", { file_path: "a.ts" }), result(2, "toolu_1", "ok")];
  S.put("a1", sub("Read it"), lines, 1);
  expect((await S.ask()).agents[0].state).toBe("open");
  S.put("a1", sub("Read it", { finished: true }), lines, 1);
  expect((await S.ask()).agents[0].state).toBe("done");
});

test("a workflow run is one entry, and its agents come by its name with the run's own word on each", async () => {
  const S = session();
  const run = "wf_0001-abc";
  const flow = { agentType: "workflow-subagent", description: "wf", inWorkflowRun: true };
  // An agent that answers in a form ends on that call's result, and only the journal says so.
  S.put("w1", flow, [user(0, "Read"), calls(1, "StructuredOutput", { findings: [] }), result(2, "toolu_1", "ok"), after], 2, run);
  S.put("w2", flow, [user(0, "Read"), calls(1, "Bash", { command: "bun test", description: "Run the tests" })], 3, run);
  S.put("w3", flow, [user(0, "Read"), says(4, "Nothing found.", null)], 4, run);
  const log = [{ type: "launched" }, ...["w1", "w2", "w3"].map((agentId, i) => ({ type: "started", agentId, label: ["Correctness", "Tests", "Speed"][i] })), { type: "result", agentId: "w1", result: {} }, { type: "failed", agentId: "w3" }];
  writeFileSync(join(S.base, "subagents/workflows", run, "journal.jsonl"), log.map((l) => `${JSON.stringify(l)}\n`).join(""));
  S.put("a1", sub("Map"), [user(0, "Map"), says(1, "Done.")], 1);
  const r = await S.ask();
  expect([r.agents.map((a) => a.id), r.count]).toEqual([["a1"], 1]);
  const states = { open: 1, done: 1, failed: 1, stopped: 0 };
  expect([r.runs, r.run_count]).toEqual([[{ run, name: null, state: "open", count: 3, states, started: T0, at: T0 + 4000 }], 1]);
  const w = await S.ask({ run });
  expect([w.runs, w.count, w.states]).toEqual([[], 3, states]);
  expect(w.agents.map((a) => [a.id, a.kind, a.name, a.state, a.last.text])).toEqual([["w3", "workflow", "Speed", "failed", "Nothing found."], ["w2", "workflow", "Tests", "open", "Run the tests"], ["w1", "workflow", "Correctness", "done", null]]);
  // While it goes on its script has its name.
  mkdirSync(join(S.base, "workflows/scripts"), { recursive: true });
  writeFileSync(join(S.base, "workflows/scripts", `review-change-${run}.js`), "");
  expect((await S.ask()).runs[0]).toMatchObject({ name: "review-change", state: "open" });
  // Once it has ended its own file names it and says how, and an agent it left open was stopped.
  for (const [status, state] of [["completed", "done"], ["killed", "stopped"], ["failed", "failed"]]) {
    writeFileSync(join(S.base, "workflows", `${run}.json`), JSON.stringify({ workflowName: "review-change", status }));
    const [x] = (await S.ask()).runs;
    expect([x.name, x.state, x.states]).toEqual(["review-change", state, { open: 0, done: 1, failed: 1, stopped: 1 }]);
    expect((await S.ask({ run })).agents.map((a) => a.state)).toEqual(["failed", "stopped", "done"]);
  }
});

test("a run with no journal, or with an agent an error of the API ended, counts its agents as its list has them", async () => {
  const S = session();
  S.put("w1", {}, [user(0, "Read"), says(1, "Fine.")], 1, "wf_1");
  S.put("w2", {}, [user(0, "Read"), failed(2, "API Error: overloaded")], 2, "wf_1");
  expect((await S.ask()).runs[0].states).toEqual({ open: 0, done: 1, failed: 1, stopped: 0 });
});

test("an agent a person stopped is stopped, also when Claude Code has noted its end", async () => {
  const S = session();
  const lines = [user(0, "Go"), calls(1, "Bash", { command: "sleep 9" })];
  S.put("a1", sub("One"), [...lines, user(2, "[Request interrupted by user for tool use]")], 3);
  S.put("a2", sub("Two", { finished: true }), [...lines, user(2, [{ type: "text", text: "[Request interrupted by user]" }])], 2);
  S.put("a3", sub("Three"), [...lines, user(2, "They wrote [Request interrupted by user] there")], 1);
  expect((await S.ask()).agents.map((a) => a.state)).toEqual(["stopped", "stopped", "open"]);
});

test("what an agent said last and its model are found before two long results", async () => {
  const S = session();
  S.put("a1", sub("Read two"), [user(0, "Read"), calls(1, "Read", { file_path: "a.log" }), result(2, "toolu_1", "x".repeat(100000)), result(3, "toolu_1", "y")], 3);
  expect((await S.ask()).agents[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "low", at: T0 + 3000, last: { name: "Read", text: "a.log" } });
});

// Rights do not hold for root, so there is nothing to see as that user.
test.skipIf(process.getuid?.() === 0)("a file that did not change is not read again, and one that could not be read is", async () => {
  const S = session();
  const state = async () => (await S.ask()).agents.map((a) => [a.id, a.state]);
  S.put("a1", sub("One"), [user(0, "Go"), says(1, "Done.")], 2);
  expect(await state()).toEqual([["a1", "done"]]);
  S.put("a2", sub("Two"), [user(0, "Go"), says(1, "Done.")], 1);
  for (const id of ["a1", "a2"]) chmodSync(S.path(id), 0);
  expect(await state()).toEqual([["a1", "done"], ["a2", "open"]]);
  chmodSync(S.path("a2"), 0o600);
  expect(await state()).toEqual([["a1", "done"], ["a2", "done"]]);
});

test("a transcript's end is found past a last result far longer than the first read", async () => {
  const S = session();
  S.put("a1", sub("Read the log"), [user(0, "Read"), calls(1, "Read", { file_path: "big.log" }), result(2, "toolu_1", "x".repeat(300000)), after], 2);
  expect((await S.ask()).agents[0]).toMatchObject({ state: "open", at: T0 + 2000, last: { kind: "call", name: "Read", text: "big.log" } });
});

test("a link in place of a transcript, of a run or of the folder is not followed", async () => {
  const S = session();
  const other = session();
  other.put("b1", sub("Elsewhere"), [says(1, "Not this session's.")], 1);
  other.put("w1", sub("Elsewhere"), [says(1, "Not this session's.")], 1, "wf_1");
  S.put("a1", sub("Here"), [says(1, "Here.")], 1);
  symlinkSync(other.path("b1"), S.path("a2"));
  symlinkSync(join(other.base, "subagents/workflows"), join(S.base, "subagents/workflows"));
  const r = await S.ask();
  expect([r.agents.map((a) => a.id), r.count, r.run_count]).toEqual([["a1"], 1, 0]);
  expect((await S.ask({ run: "wf_1" })).agents).toEqual([]);
  // Nor one in place of the folder with what the runs' own files say.
  const R = session();
  R.put("w1", {}, [says(1, "Here.")], 1, "wf_1");
  mkdirSync(join(other.base, "workflows"));
  writeFileSync(join(other.base, "workflows/wf_1.json"), JSON.stringify({ workflowName: "elsewhere", status: "completed" }));
  symlinkSync(join(other.base, "workflows"), join(R.base, "workflows"));
  expect((await R.ask()).runs.map((x) => [x.name, x.state])).toEqual([[null, "open"]]);
  const T = session();
  rmSync(join(T.base, "subagents"), { recursive: true });
  symlinkSync(join(other.base, "subagents"), join(T.base, "subagents"));
  expect((await T.ask()).agents).toEqual([]);
});

test("files that say little are listed with what they say, and a session with none has none", async () => {
  const S = session();
  expect(await S.ask()).toEqual({ now: expect.any(Number), agents: [], count: 0, states: { open: 0, done: 0, failed: 0, stopped: 0 }, runs: [], run_count: 0 });
  S.put("a1", null, [], 3);
  S.put("a2", { agentType: "Explore" }, [user(0, "Go")], 2);
  writeFileSync(S.path("a3"), "not json\n{\"type\":\"assistant\"\n");
  writeFileSync(S.path("a3").replace(".jsonl", ".meta.json"), "[1,");
  S.touch("a3", 1);
  writeFileSync(join(S.base, "subagents/agent-bad name.jsonl"), "");
  expect((await S.ask()).agents.map((a) => [a.id, a.name, a.state, a.at - T0, a.last])).toEqual([["a1", "a1", "open", 3000, null], ["a2", "Explore", "open", 0, null], ["a3", "a3", "open", 1000, null]]);
  renameSync(join(S.base, "subagents"), join(S.base, "gone"));
  expect((await S.ask()).count).toBe(0);
});

test("limit gives the newest, count says how many there are, and no reply is over the byte limit", async () => {
  const S = session();
  const wide = "界".repeat(400);
  for (let i = 0; i < 520; i++) S.put(`a${i}`, sub(wide, { agentType: wide, toolUseId: wide }), [says(i, wide)], i);
  const few = await S.ask({ limit: 3 });
  expect([few.agents.map((a) => a.id), few.count, few.states.done]).toEqual([["a519", "a518", "a517"], 520, 520]);
  expect((await S.ask()).agents.length).toBe(AGENTS_DEFAULT);
  const line = await server.handle(JSON.stringify({ id: "a", v: 1, op: "agents", file: S.file, harness: "claude", limit: AGENTS_MAX }));
  expect(Buffer.byteLength(line)).toBeLessThan(CAP);
  const all = JSON.parse(line).ok;
  expect([all.agents[0].id, all.count, all.agents.length >= AGENTS_MAX / 4]).toEqual(["a519", 520, true]);
});

test("tailState: a call after a text is what comes last, and an open answer has not ended", () => {
  const of = (...l) => tailState(l.map((x) => JSON.stringify(x)));
  expect(of()).toBe(null);
  expect(of(after)).toBe(null);
  expect(of(user(0, "x"), says(1, "Half", null))).toMatchObject({ end: null, last: { kind: "text", text: "Half" } });
  expect(of(model(1, [{ type: "text", text: "I look." }, { type: "tool_use", id: "t", name: "Bash", input: { command: "ls\n-la" } }], "tool_use"))).toMatchObject({ end: null, last: { kind: "call", name: "Bash", text: "ls" } });
  expect(of(says(1, "Yes."), user(2, "And now?"))).toMatchObject({ end: null, at: T0 + 2000, last: { text: "Yes." } });
});

test("tailState: every way an answer can end, and a call that waits", () => {
  const end = (stop) => tailState([JSON.stringify(says(1, "x", stop))]).end;
  expect(["end_turn", "stop_sequence", "max_tokens", "refusal", "tool_use", "pause_turn", null].map(end)).toEqual(["done", "done", "done", "failed", null, null, null]);
});

test("startOf: the first time in the file, and none for a fork that begins with its caller's records", () => {
  const text = (...l) => l.map((x) => JSON.stringify(x)).join("\n");
  const own = [user(5, "Go"), says(6, "Yes.")];
  expect([startOf(text(...own)), startOf(text({ type: "mode" }, ...own)), startOf("")]).toEqual([T0 + 5000, T0 + 5000, null]);
  expect([startOf(text(...own), true), startOf(text({ type: "fork-context-ref" }, ...own), true)]).toEqual([null, T0 + 5000]);
});

test("an agent that is known to be a fork only later has no start time from then on", async () => {
  const S = session();
  const started = async () => (await S.ask()).agents.map((a) => a.started);
  S.put("af1", null, [user(1, "The caller's prompt"), says(2, "The caller's answer")], 9);
  expect(await started()).toEqual([T0 + 1000]);
  writeFileSync(S.path("af1").replace(/jsonl$/, "meta.json"), JSON.stringify(sub("Copied", { isFork: true })));
  expect(await started()).toEqual([null]);
});

test("the request's fields are checked, and hello names the op and its bounds", () => {
  const why = (x) => check({ id: 1, v: 2, op: "agents", file: "/w/s.jsonl", harness: "claude", ...x })?.message ?? null;
  expect(why({})).toBe(null);
  expect(why({ run: "wf_1", limit: AGENTS_MAX })).toBe(null);
  expect(why({ harness: "codex" })).toBe(null);
  expect(why({ harness: "codex", run: "wf_1" })).toContain("no workflow runs");
  expect(why({ harness: "pi" })).toContain("no transcript");
  expect(why({ file: "/w/s.txt" })).toContain(".jsonl");
  for (const run of ["", "../x", "a/b", 3]) expect(why({ run })).toContain("run");
  for (const limit of [0, AGENTS_MAX + 1, 1.5, "3"]) expect(why({ limit })).toContain("limit");
  expect(why({ agent: "a1" })).toContain("unknown field");
  expect(capabilities().agents).toEqual({ rev: 4, harnesses: ["claude", "codex", "opencode"], limit_default: AGENTS_DEFAULT, limit_max: AGENTS_MAX, reads: AGENT_READS });
});
