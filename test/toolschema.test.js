// bun test: core/toolschema.sh, which reads the definition of the tool a call used, through jq
// and through Node, and core/toolschema.js, which makes the Schema tab's rows of it. Made-up
// sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modDir } from "./render-harness.js";
import { parseHas, parseSchema, paramRows, typeOf, headOf, schemaView, mayKeepSchema, PARAMS_MAX } from "../mods/agent-threads/core/toolschema.js";

// Each test starts many shells one after another; the limit only ends a hung run.
setDefaultTimeout(60000);

const SCRIPT = join(modDir, "core/toolschema.sh");
const hasJq = spawnSync("sh", ["-c", "command -v jq"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "threads-toolschema-"));
let files = 0;
const session = (lines) => { const f = join(dir, `s${++files}.jsonl`); writeFileSync(f, `${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`); return f; };
const sh = (args, env = {}) => { const r = spawnSync("sh", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env } }); return { out: r.stdout, err: r.stderr, code: r.status }; };
// The answer through jq and through Node, which must be the same.
function one(file, harness, id) {
  const node = sh(["one", file, harness, id], { THREADS_NOJQ: "1" });
  expect([node.err, node.code]).toEqual(["", 0]);
  const got = JSON.parse(node.out);
  if (hasJq) {
    const jq = sh(["one", file, harness, id]);
    expect([jq.err, jq.code]).toEqual(["", 0]);
    expect(got).toEqual(JSON.parse(jq.out));
  }
  return got;
}
const SECRET = "SYSTEM PROMPT: never leave the session";
const schema = (...names) => ({ type: "object", properties: Object.fromEntries(names.map((n) => [n, { type: "string", description: `the ${n}` }])), required: names.slice(0, 1) });
const def = (name, description, s) => ({ name, description, input_schema: s });
const snap = (tools, more = {}) => ({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: [SECRET], tools: tools.map((x) => ({ name: x.name, description: x.description, schema: x })) }, ...more });
const shape = (tools, more = {}) => ({ type: "api-request-shape", shape: { system: SECRET, tools }, ...more });
const call = (id, name, more = {}) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "tool_use", id, name, input: {} }] }, ...more });

test("a Claude Code call gets the newest definition before it, though the tool changed before and after", () => {
  const f = session([snap([def("Bash", "first", schema("a"))]), call("t1", "Bash"), shape([def("Bash", "second", schema("b")), def("Read", "reads", schema("path"))]), call("t2", "Bash"), snap([def("Bash", "third", schema("c"))]), call("t3", "Read")]);
  expect(one(f, "claude", "t1")).toEqual({ k: "schema", name: "Bash", ns: null, d: "first", dlen: 5, s: schema("a"), f: null, after: false });
  expect(one(f, "claude", "t2")).toMatchObject({ d: "second", s: schema("b"), after: false });
  expect(one(f, "claude", "t3")).toMatchObject({ name: "Read", d: "reads", s: schema("path") });
});

test("nothing of the system prompt or of another tool is printed, by either program", () => {
  const f = session([snap([def("Bash", "runs", schema("a")), def("Other", "OTHER TOOL", schema("z"))]), shape([def("Bash", "runs", schema("a")), def("Other", "OTHER TOOL", schema("z"))]), call("t1", "Bash")]);
  for (const env of [{}, { THREADS_NOJQ: "1" }]) {
    for (const args of [["one", f, "claude", "t1"], ["one", f, "claude", "no-such-call"], ["has", f, "claude"]]) {
      const r = sh(args, env);
      expect([r.code, r.out.includes("SYSTEM"), r.out.includes("OTHER"), r.err]).toEqual([0, false, false, ""]);
    }
  }
});

test("a tool brought in later is read from the record that brought it, and one written only after the call says so", () => {
  const f = session([
    snap([def("Bash", "runs", schema("a"))]),
    { type: "attachment", attachment: { type: "deferred_tools_delta", surfacedDefinitions: [{ name: "Fetch", listing: "x", definition: def("Fetch", "gets a page", schema("url")) }] } },
    { type: "attachment", attachment: { type: "deferred_tools_record", entries: [{ ...def("Watch", "waits", schema("until")), defer_loading: true }] } },
    call("t1", "Fetch"), call("t2", "Watch"), call("t3", "Late"), call("t4", "Never"),
    snap([def("Late", "came late", schema("x"))]), snap([def("Late", "later still", schema("y"))]),
  ]);
  expect(one(f, "claude", "t1")).toMatchObject({ d: "gets a page", s: schema("url"), after: false });
  expect(one(f, "claude", "t2")).toMatchObject({ d: "waits", after: false });
  expect(one(f, "claude", "t3")).toMatchObject({ d: "came late", after: true });
  expect(one(f, "claude", "t4")).toEqual({ k: "none" });
  expect(one(f, "claude", "t9")).toEqual({ k: "none" });
});

test("a subagent's own record, a line quoted in a message, a broken line and a provider's own tool are no definition", () => {
  const quoted = { type: "user", message: { role: "user", content: `${JSON.stringify(snap([def("Bash", "quoted", schema("q"))]))} t1` } };
  const f = session([
    snap([def("Bash", "the right one", schema("a")), { name: "advisor" }]), snap([def("Bash", "a subagent's", schema("s"))], { agentId: "a1" }), shape([def("Bash", "a subagent's", schema("s"))], { agentId: "a1" }),
    quoted, '{"type":"attachment","attachment":{"type":"prompt_snapshot","tools":[{"name":"Bash"', call("t1", "Bash"), call("t2", "advisor"),
  ]);
  expect(one(f, "claude", "t1")).toMatchObject({ d: "the right one" });
  expect(one(f, "claude", "t2")).toEqual({ k: "none" });
});

const item = (payload) => ({ timestamp: "2026-11-01T09:00:00.000Z", type: "response_item", payload });
const fn = (name, description, parameters) => ({ type: "function", name, description, strict: false, parameters });
test("a Codex call is matched by its namespace, and a custom tool has its format in place of parameters", () => {
  const f = session([
    item({ type: "additional_tools", tools: [
      { type: "custom", name: "exec", description: "runs a script", format: { type: "grammar", syntax: "lark", definition: "start: X" } },
      { type: "namespace", name: "mail", description: "MAIL", tools: [fn("send", "sends a mail", schema("to"))] },
      { type: "namespace", name: "chat", description: "CHAT", tools: [fn("send", "sends a message", schema("room"))] },
    ] }),
    item({ type: "custom_tool_call", call_id: "c1", name: "exec", input: "x" }),
    item({ type: "function_call", call_id: "c2", name: "send", namespace: "mail", arguments: "{}" }),
    item({ type: "function_call", call_id: "c3", name: "send", namespace: "post", arguments: "{}" }),
    item({ type: "function_call", call_id: "c4", name: "send", arguments: "{}" }),
  ]);
  expect(one(f, "codex", "c1")).toEqual({ k: "schema", name: "exec", ns: null, d: "runs a script", dlen: 13, s: null, f: { type: "grammar", syntax: "lark", definition: "start: X" }, after: false });
  expect(one(f, "codex", "c2")).toMatchObject({ ns: "mail", d: "sends a mail", s: schema("to") });
  // Another namespace's tool of the same name is not this one.
  expect(one(f, "codex", "c3")).toEqual({ k: "none" });
  expect(one(f, "codex", "c4")).toMatchObject({ ns: "chat", d: "sends a message" });
});

test("a definition too large to show, and a long description, are cut and say so", () => {
  const f = session([snap([def("Big", "é".repeat(200010), { type: "object", properties: { a: { type: "string", description: "x".repeat(1000001) } } })]), call("t1", "Big")]);
  const got = one(f, "claude", "t1");
  expect([got.d.length, got.dlen, got.s, got.big]).toEqual([200000, 200010, null, true]);
  const v = schemaView({ st: "ok", tool: parseSchema(JSON.stringify(got)) });
  expect([v.none, v.lines]).toEqual([null, ["Only the start of the description was read", "The definition is too large to show"]]);
});

test("has: true with a definition in the session, false for an older session, a quoted record or another agent, and bad arguments fail", () => {
  const with1 = session([snap([def("Bash", "runs", schema("a"))])]);
  const old = session([call("t1", "Bash"), { type: "user", message: { content: JSON.stringify(snap([])) } }]);
  const codex = session([item({ type: "additional_tools", tools: [] })]);
  const has = (...a) => { const r = sh(["has", ...a]); expect(r.code).toBe(0); return parseHas(r.out); };
  expect([has(with1, "claude"), has(session([shape([])]), "claude"), has(old, "claude"), has(codex, "codex"), has(with1, "codex"), has(with1, "pi")]).toEqual([true, true, false, true, false, false]);
  expect([sh(["one", with1, "claude", "a b"]).code, sh(["one", with1, "pi", "t1"]).code, sh(["one", join(dir, "gone"), "claude", "t1"]).code, sh(["has", join(dir, "gone"), "claude"]).code, sh([]).code]).toEqual([2, 2, 3, 3, 2]);
  expect(["claude", "codex", "opencode", "pi", "cursor", "antigravity"].map(mayKeepSchema)).toEqual([true, true, false, false, false, false]);
});

test("parameters: types, required ones, limits, and an object's own parameters under it", () => {
  const s = {
    type: "object", required: ["path", "edits"], $defs: { Edit: { type: "object", required: ["old"], properties: { old: { type: "string", minLength: 1 }, all: { type: "boolean", default: false } } } },
    properties: {
      path: { type: "string", description: " The file " },
      edits: { type: "array", minItems: 1, maxItems: 64, items: { $ref: "#/$defs/Edit" } },
      mode: { enum: ["a", "b", 3] }, limit: { type: "integer", minimum: 1, maximum: 9007199254740991 }, tags: { type: "array", items: { type: "string", enum: ["x", "y"] } },
      who: { anyOf: [{ type: "string" }, { type: "null" }], default: null }, any: {}, fixed: { const: "v" },
    },
  };
  const rows = paramRows(s).params.map((p) => [p.depth, p.name, p.type, p.need, p.limits]);
  expect(rows).toEqual([
    [0, "path", "string", true, ""], [0, "edits", "list of objects", true, "1 to 64 items"], [1, "old", "string", true, "At least 1 characters"], [1, "all", "boolean", false, "Default false"],
    [0, "mode", "string or number", false, 'One of "a", "b", 3'], [0, "limit", "integer", false, "At least 1"], [0, "tags", "list of strings", false, 'One of "x", "y"'],
    [0, "who", "string or null", false, "Default null"], [0, "any", "any", false, ""], [0, "fixed", "string", false, 'Always "v"'],
  ]);
  expect(paramRows(s).params[0].text).toBe("The file");
  expect([typeOf({ type: ["string", "null"] }), typeOf({ type: "array" }), typeOf({ type: "array", items: { type: "array", items: { type: "number" } } }), typeOf(null)]).toEqual(["string or null", "list", "list of lists of numbers", "any"]);
});

test("parameters: a schema that holds itself ends, a very long list is cut and counted, and odd ones do not throw", () => {
  const tree = { type: "object", properties: { name: { type: "string" }, kids: { type: "array", items: { $ref: "#" } } } };
  expect(paramRows(tree).params.map((p) => [p.depth, p.name])).toEqual([[0, "name"], [0, "kids"]]);
  const loop = { type: "object", properties: { a: { $ref: "#/$defs/A" } }, $defs: { A: { $ref: "#/$defs/A" } } };
  expect(paramRows(loop).params.length).toBe(1);
  const many = paramRows({ type: "object", properties: Object.fromEntries(Array.from({ length: PARAMS_MAX + 7 }, (_, i) => [`p${i}`, { type: "string" }])) });
  expect([many.params.length, many.more]).toEqual([PARAMS_MAX, 7]);
  for (const s of [null, undefined, true, [], "x", {}, { properties: null }, { properties: { a: null, b: true } }, { type: "object", properties: { a: { $ref: 5, enum: "x", anyOf: {} } }, required: "a" }]) expect(() => paramRows(s)).not.toThrow();
});

test("the words with nothing to show, with no parameters, and for one written after the call", () => {
  const ok = (x) => schemaView({ st: "ok", tool: parseSchema(JSON.stringify({ k: "schema", name: "T", ns: null, d: "d", dlen: 1, s: null, f: null, after: false, ...x })) });
  expect(schemaView(null)).toEqual({ note: "Reading…" });
  expect(schemaView({ st: "ok", tool: parseSchema('{"k":"none"}') })).toEqual({ note: "This session keeps no definition of this tool" });
  expect([schemaView({ st: "err" }).note, schemaView({ st: "err" }, "m1").note]).toEqual(["The tool's definition could not be read", "The tool's definition could not be read on m1"]);
  expect([ok({ s: { type: "object", properties: {} } }).none, ok({ s: { type: "object", additionalProperties: {} } }).none, ok({ s: schema("a") }).none]).toEqual(["No parameters", "Takes parameters of any name", null]);
  expect([ok({ after: true }).lines, ok({ f: { type: "text" } }).heading]).toEqual([["Written to the session after this call"], "Input format"]);
  expect(() => parseSchema("{}")).toThrow();
});

test("a long description's head ends at a line or a word, never inside a character", () => {
  expect(headOf("short", 600)).toBe("short");
  expect(headOf(`${"word ".repeat(200)}`, 602)).toBe("word ".repeat(120).trim());
  expect(headOf(`${"a".repeat(500)}\n${"b".repeat(500)}`, 600)).toBe("a".repeat(500));
  expect(headOf(`${"a".repeat(9)}😀`, 10)).toBe("a".repeat(9));
});
