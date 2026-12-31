// bun test: core/toolschema.sh, which reads the definition of the tool a call used, through jq
// and through Node, and core/toolschema.js, which makes the Schema tab's rows of it. Made-up
// sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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
  // Another namespace's tool of the same name is not this one (c3), but one with none is (below).
  expect(one(f, "codex", "c3")).toEqual({ k: "none" });
  expect(one(f, "codex", "c4")).toMatchObject({ ns: "chat", d: "sends a message" });
});

test("a Codex tool that has no namespace is found beside one of the same name that has one, before the call and after it", () => {
  const plain = item({ type: "additional_tools", tools: [fn("send", "plain", schema("p"))] });
  const chat = item({ type: "additional_tools", tools: [{ type: "namespace", name: "chat", tools: [fn("send", "chat", schema("room"))] }] });
  const sent = (namespace) => item({ type: "function_call", call_id: "c1", name: "send", arguments: "{}", ...(namespace ? { namespace } : {}) });
  const got = (...lines) => { const r = one(session(lines), "codex", "c1"); return [r.d, r.after]; };
  expect([got(plain, chat, sent()), got(chat, plain, sent()), got(plain, chat, sent("mail")), got(chat, plain, sent("chat")), got(sent("mail"), chat, plain)])
    .toEqual([["plain", false], ["plain", false], ["plain", false], ["chat", false], ["plain", true]]);
});

test("lines that only name a tool do not push out the one that defines it, in Codex and in Claude Code, with perl and without", () => {
  const old = { timestamp: "t", type: "compacted", payload: { message: "", replacement_history: [{ type: "additional_tools", tools: [] }, { type: "custom_tool_call", call_id: "c0", name: "exec", input: "x" }] } };
  const c = session([item({ type: "additional_tools", tools: [{ type: "namespace", name: "n", tools: [{ type: "custom", name: "exec", description: "runs" }] }] }), ...Array(9).fill(old), item({ type: "custom_tool_call", call_id: "c1", name: "exec", input: "x" })]);
  expect(one(c, "codex", "c1")).toMatchObject({ ns: "n", d: "runs" });
  const copies = { type: "attachment", attachment: { type: "deferred_tools_record", entries: [], toolInputCopies: [{ name: "Fetch" }] } };
  const f = session([{ type: "attachment", attachment: { type: "deferred_tools_record", entries: [def("Fetch", "gets", schema("url"))] } }, ...Array(9).fill(copies), ...Array(9).fill(snap([def("Fetch", "a subagent's", schema("s"))], { agentId: "a1" })), call("t1", "Fetch")]);
  expect(one(f, "claude", "t1")).toMatchObject({ d: "gets" });
});

// A PATH with the tools the script uses and no perl.
const bare = join(dir, "bare");
mkdirSync(bare);
for (const t of ["sh", "awk", "cat", "dirname", "grep", "head", "od", "tail", "tr", "wc", "node", "jq"]) {
  const at = spawnSync("sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim();
  if (at) symlinkSync(at, join(bare, t));
}
// The answer with perl, which must be the one without it.
const both = (f, harness, id) => {
  expect(spawnSync("/bin/sh", ["-c", "command -v perl"], { env: { PATH: bare } }).status).not.toBe(0);
  const got = one(f, harness, id);
  for (const env of [{ PATH: bare }, { PATH: bare, THREADS_NOJQ: "1" }]) {
    const r = sh(["one", f, harness, id], env);
    expect([r.err, JSON.parse(r.out)]).toEqual(["", got]);
  }
  return got;
};
test("Codex: many other namespaces with a tool of the same name do not hide the call's own, before the call or after it", () => {
  const ns = (name) => item({ type: "additional_tools", tools: [{ type: "namespace", name, tools: [fn("search", name, schema(name))] }] });
  const others = Array.from({ length: 9 }, (_, i) => ns(`s${i}`));
  const plain = item({ type: "additional_tools", tools: [fn("search", "plain", schema("p"))] });
  const sent = (namespace) => item({ type: "function_call", call_id: "c1", name: "search", arguments: "{}", ...(namespace ? { namespace } : {}) });
  const got = (...lines) => { const r = both(session(lines), "codex", "c1"); return [r.d, r.after]; };
  expect([got(ns("mail"), ...others, sent("mail")), got(plain, ...others, sent()), got(sent("mail"), ...others, ns("mail"))]).toEqual([["mail", false], ["plain", false], ["mail", true]]);
});

test("Claude Code: the newest of many versions before the call counts, else the first after it", () => {
  const v = (from, n) => Array.from({ length: n }, (_, i) => snap([def("Bash", `v${from + i}`, schema("a"))]));
  const got = (...lines) => { const r = both(session(lines), "claude", "t1"); return [r.d, r.after]; };
  expect([got(...v(0, 9), call("t1", "Bash"), ...v(9, 9)), got(call("t1", "Bash"), ...v(0, 9))]).toEqual([["v8", false], ["v0", true]]);
});

test("Claude Code: a subagent's many definitions, a schema that has the word agentId, a mark in the call's own input, and lines cut off", () => {
  const good = snap([def("Bash", "own", schema("a"))]);
  const subs = Array(9).fill(snap([def("Bash", "a subagent's", schema("s"))], { agentId: "a1" }));
  expect(both(session([good, ...subs, call("t1", "Bash")]), "claude", "t1").d).toBe("own");
  const word = snap([def("Bash", "newer", schema("a")), def("Other", "o", { type: "object", properties: {}, examples: [{ agentId: "a1" }] })]);
  expect(both(session([good, word, call("t1", "Bash")]), "claude", "t1").d).toBe("newer");
  const marked = JSON.parse(JSON.stringify(call("t1", "Bash")));
  marked.message.content.find((b) => b.type === "tool_use").input = { filter: { type: "prompt_snapshot" }, name: "x" };
  expect(both(session([good, marked]), "claude", "t1").d).toBe("own");
  expect(both(session([good, ...Array(9).fill(JSON.stringify(good).slice(0, -20)), call("t1", "Bash")]), "claude", "t1").d).toBe("own");
});

test("a call with many names in its input hands on no other tool's lines", () => {
  const c = JSON.parse(JSON.stringify(call("t1", "Bash")));
  c.message.content.find((b) => b.type === "tool_use").input = { rows: Array.from({ length: 500 }, (_, i) => ({ name: `T${i}` })) };
  const f = session([...Array.from({ length: 30 }, (_, i) => snap([def(`T${i}`, "other", schema("a"))])), snap([def("Bash", "own", schema("a"))]), c]);
  const r = spawnSync("perl", [join(modDir, "core/toolschema.pl"), f, "t1"], { env: { ...process.env, IDS: '"type":"prompt_snapshot"' }, encoding: "utf8" });
  expect(r.stdout.trim().split("\n").length).toBe(2);
  // Of a hundred versions the newest few, and no compaction.
  const long = session([...Array.from({ length: 100 }, (_, i) => snap([def("Bash", `v${i}`, schema("a"))])), call("t1", "Bash")]);
  const got = spawnSync("perl", [join(modDir, "core/toolschema.pl"), long, "t1"], { env: { ...process.env, IDS: '"type":"prompt_snapshot"' }, encoding: "utf8" });
  expect(got.stdout.trim().split("\n").length).toBe(5);
  const old = { timestamp: "t", type: "compacted", payload: { replacement_history: [{ type: "additional_tools", tools: [fn("send", "old", schema("a"))] }] } };
  const codex = session([item({ type: "additional_tools", tools: [fn("send", "d", schema("a"))] }), old, item({ type: "function_call", call_id: "c1", name: "send", arguments: "{}" })]);
  const few = spawnSync("perl", [join(modDir, "core/toolschema.pl"), codex, "c1"], { env: { ...process.env, IDS: '"type":"additional_tools"' }, encoding: "utf8" });
  expect(few.stdout.trim().split("\n").length).toBe(2);
});

test("a transcript that cannot be read is an error, not a tool without a definition", () => {
  for (const env of [{}, { THREADS_NOJQ: "1" }]) expect(sh(["one", join(dir, "gone.jsonl"), "claude", "t1"], env).code).not.toBe(0);
  // Read in part, then lost.
  const lost = join(dir, "lost");
  mkdirSync(lost);
  const perl = spawnSync("sh", ["-c", "command -v perl"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(lost, "perl"), `#!/bin/sh\ncase $1 in *toolschema.pl) exit 3 ;; esac\nexec ${perl} "$@"\n`, { mode: 0o755 });
  const f = session([snap([def("Bash", "d", schema("a"))]), call("t1", "Bash")]);
  for (const env of [{}, { THREADS_NOJQ: "1" }]) expect(sh(["one", f, "claude", "t1"], { ...env, PATH: `${lost}:${process.env.PATH}` }).code).not.toBe(0);
});

test("a line with half an emoji in it counts, and a backslash before such letters is left alone", () => {
  const f = session([snap([def("Bash", "old", schema("a"))]),
    JSON.stringify(snap([def("Bash", "new CUT \\\\ud83d end 😀", schema("b"))])).replace("CUT", "\\ud83d cut"), call("t1", "Bash")]);
  expect(one(f, "claude", "t1").d).toBe("new \ufffd cut \\\\ud83d end 😀");
});

test("an emoji written as two escapes stays whole beside a half one", () => {
  const line = JSON.stringify(snap([def("Bash", "HALF then PAIR", schema("a"))])).replace(/HALF/g, "\\ud83d").replace(/PAIR/g, "\\ud83d\\ude00");
  expect(one(session([line, call("t1", "Bash")]), "claude", "t1").d).toBe("\ufffd then 😀");
});

// jq 1.6 (Debian 12, Ubuntu 22.04) prints a second answer after first() or a break under "?".
test("one answer is printed, and the programs end by no break", () => {
  const f = session([snap([def("Bash", "one", schema("a"))]), call("t1", "Bash"), snap([def("Bash", "two", schema("b"))]), call("t1", "Bash")]);
  for (const env of [{}, { THREADS_NOJQ: "1" }]) expect(sh(["one", f, "claude", "t1"], env).out.trim().split("\n").length).toBe(1);
  const code = readFileSync(SCRIPT, "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  expect(code).not.toMatch(/\b(first|limit|until)\(|\b(label|break) \$/);
});

test("has: from an offset on only what comes after it counts, a mark cut in two there too", () => {
  const line = `${JSON.stringify(snap([def("Bash", "runs", schema("a"))]))}\n`;
  const f = join(dir, "grown.jsonl");
  writeFileSync(f, line + JSON.stringify(call("t1", "Bash")).repeat(20));
  const has = (from) => parseHas(sh(["has", f, "claude", String(from)]).out);
  expect([has(0), has(line.indexOf("prompt_snapshot") + 4), has(line.length + 200), has(10 ** 9)]).toEqual([true, true, false, false]);
  expect(sh(["has", f, "claude", "1x"]).code).toBe(2);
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
      mode: { enum: ["a", "b", 3] }, limit: { type: "integer", minimum: 1, maximum: 9007199254740991, default: 120000 }, tags: { type: "array", items: { type: "string", enum: ["x", "y"] } },
      who: { anyOf: [{ type: "string" }, { type: "null" }], default: null }, any: {}, fixed: { const: "v" }, heat: { type: "number", minimum: 0.1, maximum: 1.5, default: 0.7 },
    },
  };
  const rows = paramRows(s).params.map((p) => [p.depth, p.name, p.type, p.need, p.limits]);
  expect(rows).toEqual([
    [0, "path", "string", true, ""], [0, "edits", "list of objects", true, "1 to 64 items"], [1, "old", "string", true, "At least 1 character"], [1, "all", "boolean", false, "Default false"],
    [0, "mode", "string or number", false, 'One of "a", "b", 3'], [0, "limit", "integer", false, "Default 120,000 · At least 1"], [0, "tags", "list of strings", false, 'Each one of "x", "y"'],
    [0, "who", "string or null", false, "Default null"], [0, "any", "any", false, ""], [0, "fixed", "string", false, 'Always "v"'], [0, "heat", "number", false, "Default 0.7 · 0.1 to 1.5"],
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

const rowsOf = (props, more = {}) => paramRows({ type: "object", properties: props, ...more }).params.map((p) => [p.name, p.type, p.limits]);
test("parameters: a choice says only what holds for every way it may go", () => {
  expect(rowsOf({
    open: { anyOf: [{ enum: ["x", "y"] }, { type: "string" }] }, both: { anyOf: [{ enum: ["x"] }, { enum: ["y"] }] }, consts: { oneOf: [{ const: "x" }, { const: "y" }, { type: "null" }] },
    ref: { allOf: [{ $ref: "#/$defs/E" }], description: "d" }, zero: { type: "number", minimum: 0 }, below: { type: "number", minimum: -90 }, one: { type: "string", maxLength: 1 }, free: { anyOf: [{ type: "string" }, {}] },
  }, { $defs: { E: { type: "string", enum: ["p", "q"] } } })).toEqual([
    ["open", "string", ""], ["both", "string", 'One of "x", "y"'], ["consts", "string or null", 'One of "x", "y" or null'],
    ["ref", "string", 'One of "p", "q"'], ["zero", "number", "At least 0"], ["below", "number", "At least -90"], ["one", "string", "At most 1 character"], ["free", "any", ""],
  ]);
});

test("parameters: parts that hold together give the narrower limit, a list's items speak of each, and true is any value", () => {
  expect(rowsOf({
    min: { allOf: [{ type: "integer", minimum: 5 }, { minimum: 1 }] }, common: { allOf: [{ enum: ["a", "b"] }, { enum: ["b", "c"] }] }, any: { anyOf: [{ enum: ["x"] }, true] },
    each: { type: "array", items: { enum: ["x"] } }, mixed: { type: ["string", "array"], items: { enum: ["b"] } }, sole: { anyOf: [{ type: "string", maxLength: 9 }, { type: "null" }] },
    when: { type: "string", format: "date-time" }, code: { type: "string", pattern: "^[a-z]+$" }, map: { type: "object", additionalProperties: { type: "string" } },
  })).toEqual([
    ["min", "integer", "At least 5"], ["common", "string", 'Always "b"'], ["any", "any", ""], ["each", "list of strings", 'Each "x"'], ["mixed", "string or list of strings", ""],
    ["sole", "string or null", "At most 9 characters"], ["when", "string", "Format date-time"], ["code", "string", "Pattern ^[a-z]+$"], ["map", "object", "Any names, each with string"],
  ]);
});

test("parameters: lists of hundreds of allowed values on many parameters leave the later ones whole", () => {
  for (const [params, values] of [[40, 500], [20, 1000], [100, 200], [190, 5000]]) {
    const E = { type: "string", enum: Array.from({ length: values }, (_, i) => `v${i}`) };
    const got = paramRows({ type: "object", $defs: { E }, properties: { ...Object.fromEntries(Array.from({ length: params }, (_, i) => [`e${i}`, i % 2 ? { $ref: "#/$defs/E" } : { anyOf: [{ $ref: "#/$defs/E" }, { type: "null" }] }])), last: { type: "string", description: "the words", maxLength: 9 } } });
    expect([got.params.at(-1), got.deep, got.over]).toEqual([{ name: "last", type: "string", need: false, text: "the words", limits: "At most 9 characters", depth: 0 }, false, false]);
  }
  // One value of very many characters, compared over and over: ended, and said.
  const V = { enum: ["x".repeat(900000)] };
  const t = performance.now();
  const huge = paramRows({ type: "object", $defs: { V }, properties: Object.fromEntries(Array.from({ length: 190 }, (_, i) => [`p${i}`, { allOf: Array(10).fill({ $ref: "#/$defs/V" }) }])) });
  expect([performance.now() - t < 1000, huge.over]).toEqual([true, true]);
  expect(schemaView({ st: "ok", tool: { ...huge, name: "T" } }).lines).toEqual(["This definition is too large to list in full"]);
});

test("parameters: an object that shares a part with the one around it, and names beside a reference, are listed", () => {
  const rows = (s) => paramRows(s).params.map((p) => [p.name, p.type, p.need, p.depth]);
  const $defs = { Base: { type: "object", required: ["id"], properties: { id: { type: "string" } } } };
  const Base = { $ref: "#/$defs/Base" };
  const S = { type: "string" };
  expect(rows({ $defs, allOf: [Base], properties: { author: { allOf: [Base, { properties: { email: S } }] } } })).toEqual([["author", "object", false, 0], ["id", "string", true, 1], ["email", "string", false, 1], ["id", "string", true, 0]]);
  expect(rows({ $defs, ...Base, required: ["extra"], properties: { extra: S } })).toEqual([["id", "string", true, 0], ["extra", "string", true, 0]]);
  expect(rows({ $defs, properties: { p: { ...Base, properties: { extra: S } } } })).toEqual([["p", "object", false, 0], ["id", "string", true, 1], ["extra", "string", false, 1]]);
  // One that holds itself is still listed once.
  expect(rows({ $defs: { N: { type: "object", properties: { kids: { type: "array", items: { $ref: "#/$defs/N" } } } } }, $ref: "#/$defs/N" })).toEqual([["kids", "list of objects", false, 0]]);
});

test("parameters: null beside a fixed value, a map with set names, and types and patterns that hold together", () => {
  const S = { type: "string" };
  expect(rowsOf({
    k: { anyOf: [{ const: "x" }, { type: "null" }] }, l: { type: "array", items: { anyOf: [{ enum: ["x", "y"] }, { type: "null" }] } }, few: { type: "object", propertyNames: { enum: ["x", "y"] }, additionalProperties: S },
    form: { type: "object", propertyNames: { pattern: "^x-" }, additionalProperties: S }, c: { allOf: [{ enum: ["a", "b"] }, { const: "a" }] }, t: { allOf: [S, { type: ["string", "null"] }] }, p: { allOf: [{ pattern: "^a" }, { pattern: "b$" }], type: "string" }, n: { allOf: [{ type: "number" }, { type: "integer" }] },
  })).toEqual([
    ["k", "string or null", 'Always "x" or null'], ["l", "list of (string or null)", 'Each one of "x", "y" or null'], ["few", "object", 'Names "x", "y", each with string'],
    ["form", "object", "Names of a set form, each with string"], ["c", "string", 'Always "a"'], ["t", "string", ""], ["p", "string", "Pattern ^a and b$"], ["n", "integer", ""],
  ]);
});

test("parameters: a map that takes any name says so, though the schema says that a name is a string", () => {
  const S = { type: "string" };
  const map = (more) => ({ type: "object", additionalProperties: S, ...more });
  expect(rowsOf({ a: map({ propertyNames: S }), b: map({ propertyNames: {} }), c: map({ patternProperties: { "^x-": {} } }), n: { anyOf: [{ enum: ["a", null] }, { type: "null" }] } }).map((r) => r[2])).toEqual(["Any names, each with string", "Any names, each with string", "Any names", 'One of "a", null']);
  expect([map({ propertyNames: S }), map({ propertyNames: { pattern: "^x" } }), map({ patternProperties: { "^x-": {} } }), { type: "object", patternProperties: { "^x-": {} }, additionalProperties: false }].map((s) => paramRows(s).open)).toEqual(["any", "form", "any", "form"]);
});

test("parameters: many under one of the tool's own do not push out its later ones", () => {
  const S = { type: "string" };
  const ids = [0, 1, 2, 3, 4, 5];
  const Base = { type: "object", properties: { id: S } };
  const $defs = { Base, ...Object.fromEntries(ids.map((i) => [`T${i}`, { allOf: [{ $ref: "#/$defs/Base" }, { type: "object", properties: Object.fromEntries(ids.map((k) => [`to${k}`, { $ref: `#/$defs/T${k}` }])) }] }])) };
  const got = paramRows({ $defs, type: "object", properties: { a: { $ref: "#/$defs/T0" }, last: S } });
  expect([got.params.length, got.params.at(-1).name, got.params.filter((p) => !p.depth).length, got.more > 0]).toEqual([PARAMS_MAX, "last", 2, true]);
  // An enum of very many numbers, referred to over and over, ends too.
  const E = { enum: Array.from({ length: 100000 }, (_, i) => i) };
  const t = performance.now();
  paramRows({ type: "object", $defs: { E }, properties: Object.fromEntries(Array.from({ length: 190 }, (_, i) => [`p${i}`, { anyOf: Array(30).fill({ $ref: "#/$defs/E" }) }])) });
  expect(performance.now() - t).toBeLessThan(1500);
});

test("parameters: a way that lists nothing still counts for what is required, and a required name nowhere described is listed", () => {
  const need = (s) => paramRows(s).params.map((p) => [p.name, p.need]);
  const a = { type: "object", required: ["a"], properties: { a: { type: "string" } } };
  expect(need({ type: "object", properties: { b: {} }, anyOf: [{ properties: { a: {} }, required: ["a"] }, { required: ["b"] }] })).toEqual([["b", false], ["a", false]]);
  expect(need({ oneOf: [a, { type: "object" }] })).toEqual([["a", false]]);
  expect(need({ anyOf: [a, { type: "null" }] })).toEqual([["a", true]]);
  expect(need({ type: "object", required: ["a", "z"], properties: { a: {} } })).toEqual([["a", true], ["z", true]]);
});

test("parameters: those of a choice of objects and of allOf are listed, and required only where every way requires them", () => {
  const way = (kind, more, required) => ({ type: "object", required, properties: { kind: { const: kind, description: "Which" }, ...more } });
  const s = { type: "object", oneOf: [way("a", { path: { type: "string" } }, ["kind", "path"]), way("b", { url: { type: "string" } }, ["kind"])] };
  expect(paramRows(s).params.map((p) => [p.name, p.type, p.need, p.limits, p.text])).toEqual([["kind", "string", true, 'One of "a", "b"', "Which"], ["path", "string", false, "", ""], ["url", "string", false, "", ""]]);
  const all = { allOf: [way("a", {}, ["kind"]), { $ref: "#/$defs/More" }], $defs: { More: { type: "object", required: ["n"], properties: { n: { type: "integer" } } } } };
  expect(paramRows(all).params.map((p) => [p.name, p.need])).toEqual([["kind", true], ["n", true]]);
  expect([paramRows({ type: "object", patternProperties: { "^x": {} } }).open, paramRows({ type: "object" }).open, paramRows(true).open, paramRows({ type: "object", additionalProperties: true }).open]).toEqual(["form", null, null, "any"]);
});

test("parameters: a schema that refers to itself many times over is read in moments, and what is left out is said", () => {
  for (const key of ["anyOf", "oneOf", "allOf"]) for (const b of [2, 25, 400]) {
    const V = { [key]: Array.from({ length: b }, () => ({ $ref: "#/$defs/V" })) };
    for (const v of [V, { ...V, items: { $ref: "#/$defs/V" } }, { type: "object", properties: { a: V, b: V, c: V } }]) {
      const t = performance.now();
      paramRows({ type: "object", properties: { v: { $ref: "#/$defs/V" }, w: v }, $defs: { V: v } });
      expect(performance.now() - t).toBeLessThan(1000);
    }
  }
  // Many references to one object with thousands of names.
  const Big = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, 1]));
  const t = performance.now();
  paramRows({ type: "object", properties: Object.fromEntries(Array.from({ length: 190 }, (_, i) => [`p${i}`, { oneOf: Array(80).fill({ $ref: "#/$defs/Big" }) }])), $defs: { Big } });
  expect(performance.now() - t).toBeLessThan(1000);
  let deep = { type: "string" };
  for (let i = 9; i > 0; i--) deep = { type: "object", properties: { [`l${i}`]: deep } };
  const got = paramRows(deep);
  expect([got.params.map((p) => p.name), got.deep]).toEqual([["l1", "l2", "l3", "l4", "l5"], true]);
  expect(schemaView({ st: "ok", tool: { ...got, name: "T" } }).lines).toEqual(["Some parameters stand too deep to list"]);
  expect(paramRows({ type: "object", properties: { a: { type: "string" } } }).deep).toBe(false);
});

test("a parameter's own long text and a long input format are cut, and end so", () => {
  const long = "word ".repeat(5000).trim();
  const t = parseSchema(JSON.stringify({ k: "schema", name: "T", ns: null, d: "", dlen: 0, s: { type: "object", properties: { a: { description: long } } }, f: { type: "grammar", definition: long }, after: false }));
  expect([t.params[0].text.length < 1005, t.params[0].text.endsWith("word…"), t.format.text.length < 8005, t.format.text.endsWith("word…")]).toEqual([true, true, true, true]);
});

test("the words with nothing to show, with no parameters, and for one written after the call", () => {
  const ok = (x) => schemaView({ st: "ok", tool: parseSchema(JSON.stringify({ k: "schema", name: "T", ns: null, d: "d", dlen: 1, s: null, f: null, after: false, ...x })) });
  expect(schemaView(null)).toEqual({ note: "Reading…" });
  expect(schemaView({ st: "ok", tool: parseSchema('{"k":"none"}') })).toEqual({ note: "This session keeps no definition of this tool" });
  expect([schemaView({ st: "err" }).note, schemaView({ st: "err" }, "m1").note]).toEqual(["The tool's definition could not be read", "The tool's definition could not be read on m1"]);
  expect([ok({ s: { type: "object", properties: {} } }).none, ok({ s: { type: "object", additionalProperties: {} } }).none, ok({ s: schema("a") }).none]).toEqual(["None listed", "Any name is allowed", null]);
  expect([ok({ after: true }).lines, ok({ f: { type: "text" } }).heading]).toEqual([["Written to the session after this call"], "Input format"]);
  expect(() => parseSchema("{}")).toThrow();
});

test("a long description's head ends at a line or a word, never inside a character", () => {
  expect(headOf("short", 600)).toBe("short");
  expect(headOf(`${"word ".repeat(200)}`, 602)).toBe("word ".repeat(120).trim());
  expect(headOf(`${"a".repeat(500)}\n${"b".repeat(500)}`, 600)).toBe("a".repeat(500));
  expect(headOf(`${"a".repeat(9)}😀`, 10)).toBe("a".repeat(9));
});
