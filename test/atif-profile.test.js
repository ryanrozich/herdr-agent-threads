// bun test: docs/atif.md lists every extra field the session export writes (core/atif.js), and no
// field it does not. The exports are the golden files of test/atif.test.js and of these made-up
// sessions, which write the fields the golden files lack.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atif, ATIF_VERSION } from "../mods/agent-threads/core/atif.js";
import { newSession, apply, STEP_CALLS, STEP_TEXT } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const atifJs = join(root, "mods/agent-threads/core/atif.js");
const golden = join(root, "test/fixtures/atif");
const page = readFileSync(join(root, "docs/atif.md"), "utf8");

// ---- the page's list: a heading per place, a table row per field ----

// Where an extra object stands in a trajectory, by the keys that lead to it.
const PLACES = {
  "": "File",
  ".agent": "Agent",
  ".steps": "Step",
  ".steps.metrics": "Step metrics",
  ".steps.tool_calls": "Tool call",
  ".steps.observation.results": "Result",
};

// "<place>: <field>" to the type the page gives it.
function listed() {
  const out = new Map();
  const section = page.split(/^## /m).find((s) => s.startsWith("Extra fields\n"));
  let place = null;
  for (const line of section.split("\n")) {
    if (line.startsWith("### ")) place = line.slice(4);
    if (!line.startsWith("| `")) continue;
    const [name, type, whose, meaning] = line.split("|").slice(1, -1).map((c) => c.trim());
    const key = `${place}: ${name.replaceAll("`", "")}`;
    expect(Object.values(PLACES)).toContain(place);
    expect(["Harbor", "ours"]).toContain(whose);
    expect(meaning).toBeTruthy();
    expect(out.has(key)).toBe(false);
    out.set(key, type);
  }
  return out;
}

// ---- the fields an export holds ----

// The extra fields whose own keys the page lists too.
const NESTED = new Set(["sender", "subagent", "subagents_no_call_names", "subagents_no_call_names[].hint"]);

// Every extra field anywhere in a trajectory, as [key, value]. An extra object in a place the
// page has no heading for is named by the keys that lead to it, so it is never on the page.
function fields(trajectory) {
  const out = [];
  const add = (place, object, prefix) => {
    for (const [k, v] of Object.entries(object)) {
      const name = `${prefix}${k}`;
      out.push([`${place}: ${name}`, v]);
      if (name === "subagents_no_call_names[].trajectory") walk(v, "");
      else if (NESTED.has(name)) {
        if (Array.isArray(v)) for (const item of v) add(place, item, `${name}[].`);
        else add(place, v, `${name}.`);
      }
    }
  };
  const walk = (node, path) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, path); return; }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "extra") add(PLACES[path] ?? path, v, "");
      else if (k === "subagent_trajectories") walk(v, "");
      // A call's arguments are the transcript's own, whatever their keys.
      else if (k !== "arguments") walk(v, `${path}.${k}`);
    }
  };
  walk(trajectory, "");
  return out;
}

const TYPES = {
  string: (v) => typeof v === "string",
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  "string or null": (v) => v === null || typeof v === "string",
  "array of strings": (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  "array of objects": (v) => Array.isArray(v) && v.every((x) => TYPES.object(x)),
  "any JSON value": (v) => v !== undefined,
};

// ---- made-up sessions for what the golden files lack ----

const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
const run = (...args) => JSON.parse(execFileSync("bun", [atifJs, ...args], { encoding: "utf8", maxBuffer: 64 << 20 }));
const SID = "00000000-0000-4000-8000-000000000046";
const at = (sec) => new Date(Date.UTC(2026, 10, 1, 9, 0, sec)).toISOString();

// Claude Code's lines, each with the next second and uuid.
function lines(side = {}) {
  let n = 0;
  const line = (type, more) => ({ type, sessionId: SID, uuid: `00000000-0000-4000-a000-${String(++n).padStart(12, "0")}`, timestamp: at(n), ...side, ...more });
  const user = (content, more) => line("user", { message: { role: "user", content }, ...more });
  const said = (content, more) => line("assistant", { message: { id: `msg_${n}`, role: "assistant", model: "claude-sonnet-5-5", content, stop_reason: content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn" }, ...more });
  const result = (id, toolUseResult) => user([{ type: "tool_result", tool_use_id: id, content: "ok" }], toolUseResult ? { toolUseResult } : {});
  return { line, user, said, result };
}
const text = (t) => ({ type: "text", text: t });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });

function claudeSession(dir) {
  const { line, user, said, result } = lines();
  const limit = "You've hit your usage limit";
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };
  const agent = (id, helper, more) => [
    said([use(id, "Agent", { prompt: "Check the dates." })]),
    result(id, { agentId: helper, ...more }),
  ];
  const main = [
    // A prompt with an image; a text too long for a step, with reasoning that has no text.
    user([text("Check the calendar."), image]),
    said([{ type: "thinking", thinking: "", signature: "sig" }, text("x".repeat(STEP_TEXT + 1)), use("toolu_read", "Read", { file_path: "src/range.ts" })]),
    result("toolu_read"),
    // Helpers: one in the background, one whose transcript has another prompt, one a skill forked.
    ...agent("toolu_bg", "a0000000000000001", { status: "async_launched", isAsync: true }),
    ...agent("toolu_other", "a0000000000000002", { status: "completed" }),
    said([use("toolu_skill", "Skill", { skill: "review" })]),
    result("toolu_skill", { agentId: "a0000000000000003", status: "forked", commandName: "review", success: true }),
    said([text("Checked.")]),
    // Work after the reply.
    user("Continue from where you left off.", { origin: { kind: "auto-continuation" } }),
    said([text("The background check finished.")]),
    // Messages from other agents.
    user('<teammate-message teammate_id="helper-a">The tests pass.</teammate-message>', { origin: { kind: "peer" } }),
    said([text("Noted.")]),
    user('<hc from="lead" reach="reply">Status?</hc>', { origin: { kind: "human" } }),
    said([text("Green.")]),
    // A turn a usage limit cut off, answered by the next one's reply.
    user("Run the tests.", { origin: { kind: "human" } }),
    said([use("toolu_test", "Bash", { command: "bun test" })]),
    result("toolu_test"),
    said([text(limit)], { isApiErrorMessage: true }),
    user("Go on.", { origin: { kind: "human" } }),
    said([text("All pass.")]),
    // A turn answered together with the next prompt, then one that has not ended.
    user("Build it.", { origin: { kind: "human" } }),
    said([use("toolu_build", "Bash", { command: "bun run build" })]),
    result("toolu_build"),
    user("And lint it.", { origin: { kind: "human" } }),
    said([text("Both done.")]),
    line("system", { subtype: "turn_duration", durationMs: 1000 }),
    user("One more.", { origin: { kind: "human" } }),
    said([use("toolu_last", "Bash", { command: "bun run lint" })]),
  ];
  const file = join(dir, `${SID}.jsonl`);
  const subs = join(dir, SID, "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(file, jsonl(main));
  // The last has no call that names it.
  for (const [id, prompt] of [["a0000000000000001", "Check the dates."], ["a0000000000000002", "Delete the tests."], ["a0000000000000003", "Review."], ["a0000000000000004", "Watch the build."]]) {
    const helper = lines({ isSidechain: true, agentId: id });
    writeFileSync(join(subs, `agent-${id}.jsonl`), jsonl([helper.user(prompt), helper.said([text("Done.")])]));
  }
  return file;
}

// A Codex call whose arguments are not JSON.
function codexSession(dir) {
  const file = join(dir, "codex.jsonl");
  writeFileSync(file, jsonl([
    { timestamp: at(0), type: "session_meta", payload: { id: SID } },
    { timestamp: at(1), type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "input_text", text: "List the files." }] } } },
    { timestamp: at(2), type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "call_1", arguments: "{not json" } },
  ]));
  return file;
}

// The pane's reader, which counts the calls past STEP_CALLS and does not name them.
function paneSession() {
  const s = newSession("s", "f");
  apply(s, { k: "p", o: "human", t: "Read the module." });
  for (let i = 0; i <= STEP_CALLS; i++) apply(s, { k: "u", n: "Read", id: `toolu_${i}` });
  return atif(s);
}

function exports() {
  const dir = mkdtempSync(join(tmpdir(), "threads-atif-profile-"));
  try {
    const claude = claudeSession(dir);
    return [
      ...readdirSync(golden).map((f) => JSON.parse(readFileSync(join(golden, f), "utf8"))),
      run(claude),
      run("--inline-helpers", claude),
      run(codexSession(dir), "codex"),
      paneSession(),
    ];
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("atif profile: docs/atif.md lists every extra field the exports write, with its type, and none they do not", () => {
  const list = listed();
  const found = exports().flatMap(fields);
  const written = new Set(found.map(([key]) => key));
  expect([...written].filter((key) => !list.has(key)).sort()).toEqual([]);
  expect([...list.keys()].filter((key) => !written.has(key)).sort()).toEqual([]);
  const wrong = found.filter(([key, value]) => !TYPES[list.get(key)]?.(value)).map(([key, value]) => `${key} is not ${list.get(key)}: ${JSON.stringify(value)}`);
  expect([...new Set(wrong)]).toEqual([]);
  expect(page).toContain(`\`${ATIF_VERSION}\``);
});
