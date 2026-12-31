// bun test: the op agents for a Codex session (docs/protocol.md, server/agents-codex.js): its
// subagents, from the rollout files Codex writes them to. Everything here is made up, in the shape
// Codex's own source gives a rollout.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { codexTail, metaOf } from "../mods/agent-threads/server/agents-codex.js";
import { createServer } from "../mods/agent-threads/server/index.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-codex-agents-"));
const server = createServer({});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const T0 = Date.UTC(2026, 11, 30, 23, 50, 0);
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const line = (s, type, payload, ordinal) => ({ timestamp: iso(s), ...(ordinal == null ? {} : { ordinal }), type, payload });
const uuid = (n) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const LONG = "You are a helpful agent. ".repeat(2000);
// A session's first line, as Codex orders it: who started it comes before the long system prompt.
const first = (n, s, up = null, more = {}) => line(s, "session_meta", {
  session_id: uuid(1), id: uuid(n), ...(up == null ? {} : { parent_thread_id: uuid(up) }), timestamp: iso(s), cwd: "/w/shop", originator: "codex_cli_rs", cli_version: "0.150.0",
  source: up == null ? "cli" : { subagent: { thread_spawn: { parent_thread_id: uuid(up), depth: 1, ...more.spawn } } }, base_instructions: { text: LONG }, ...more.meta,
});
const starts = (s, n) => line(s, "event_msg", { type: "task_started", turn_id: "t1" }, n);
const context = (s, model = "gpt-5.5-codex", effort = "medium") => line(s, "turn_context", { model, effort });
const says = (s, text, n) => line(s, "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text }] }, n);
const calls = (s, cmd) => line(s, "response_item", { type: "function_call", name: "exec_command", call_id: `c${s}`, arguments: JSON.stringify({ cmd }) });
const ends = (s, more = {}, n = undefined) => line(s, "event_msg", { type: "task_complete", turn_id: "t1", duration_ms: 1000, ...more }, n);
const stops = (s) => line(s, "event_msg", { type: "turn_aborted", turn_id: "t1", reason: "interrupted" });

let made = 0;
function home() {
  const base = join(dir, `h${++made}`, "sessions");
  const at = (day, n, tag = "") => join(base, day, `rollout-${day.replaceAll("/", "-")}T10-00-00-${uuid(n)}${tag}.jsonl`);
  const touch = (file, s) => utimesSync(file, T0 / 1000 + s, T0 / 1000 + s);
  const put = (day, n, lines, s, tag) => {
    const file = at(day, n, tag);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    touch(file, s);
    return file;
  };
  const ask = async (file, more = {}) => { const r = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", file, harness: "codex", ...more }))); expect(r.error).toBe(undefined); return r.ok; };
  return { base, at, put, touch, ask };
}
const [D1, D2, D3] = ["2026/12/30", "2026/12/31", "2027/01/01"];

test("a Codex session's subagents are listed newest first, with who they are, how they stand and their files", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0), starts(0), context(0), says(1, "I ask three agents.")], 900);
  const tax = h.put(D1, 2, [first(2, 10, 1, { spawn: { agent_path: "/root/find_tax_rules", agent_nickname: "Ada", agent_role: "explorer" } }), starts(10), context(10, "gpt-5.5-mini", "low"), says(20, "Two files.\nMore below."), ends(21)], 21);
  // Started after midnight, by the agent above.
  const deep = h.put(D2, 3, [first(3, 700, 2, { spawn: { agent_nickname: "Grace" } }), starts(700), context(700), says(701, "Looking."), calls(702, "rg taxRate")], 702);
  h.put(D2, 4, [first(4, 720, 1, { spawn: { agent_role: "worker" } }), starts(720), context(720), stops(730)], 730);
  h.put(D2, 5, [first(5, 740, 1), starts(740), context(740), ends(741, { error: { message: "usage limit" } })], 741);
  // Another session of a person's, and an agent of that one.
  h.put(D2, 8, [first(8, 750), says(751, "Not this one.")], 751);
  h.put(D2, 9, [first(9, 760, 8), says(761, "Nor this.")], 761);
  // A review runs in a thread of its own, and is no agent of the session's.
  h.put(D2, 7, [first(7, 770, 1, { meta: { source: { subagent: "review" } } }), says(771, "Looks right.")], 771);
  const r = await h.ask(main);
  expect([r.count, r.states, r.runs, r.run_count]).toEqual([4, { open: 1, done: 1, failed: 1, stopped: 1 }, [], 0]);
  expect(r.agents.map((a) => [a.id, a.name, a.type, a.state, a.up])).toEqual([
    [uuid(5), uuid(5), null, "failed", null],
    [uuid(4), "worker", "worker", "stopped", null],
    [uuid(3), "Grace", null, "open", uuid(2)],
    [uuid(2), "find_tax_rules", "explorer", "done", null],
  ]);
  expect(r.agents[2]).toEqual({
    id: uuid(3), kind: "subagent", name: "Grace", type: null, color: null, model: "gpt-5.5-codex", effort: "medium", up: uuid(2), call: null,
    state: "open", started: T0 + 700e3, at: T0 + 702e3, last: { kind: "call", name: "exec_command", text: "rg taxRate" }, file: deep,
  });
  expect(r.agents[3]).toMatchObject({ model: "gpt-5.5-mini", effort: "low", last: { kind: "text", name: null, text: "Two files." }, file: tax });
  // An agent's own agents: its file is a session's as any other.
  expect((await h.ask(tax)).agents.map((a) => [a.id, a.up])).toEqual([[uuid(3), null]]);
  // And its file opens as a session.
  const open = JSON.parse(await server.handle(JSON.stringify({ id: "o", v: 2, op: "open", file: tax, harness: "codex" })));
  expect(open.error).toBe(undefined);
  expect((await h.ask(main, { limit: 1 })).agents.map((a) => a.id)).toEqual([uuid(5)]);
  expect((await h.ask(main, { limit: 1 })).count).toBe(4);
});

test("an agent that is started later, or goes on, is there at the next request", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0), says(1, "One agent.")], 5);
  expect((await h.ask(main)).agents).toEqual([]);
  const a = h.put(D1, 2, [first(2, 10, 1), starts(10), context(10), says(11, "Done."), ends(12)], 12);
  expect((await h.ask(main)).agents.map((x) => x.state)).toEqual(["done"]);
  appendFileSync(a, [starts(20), says(21, "Once more.")].map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect((await h.ask(main)).agents.map((x) => [x.state, x.last.text])).toEqual([["open", "Once more."]]);
  // A first line not whole yet: not listed, and there once it is.
  const whole = `${JSON.stringify(first(3, 30, 1))}\n`;
  const half = h.at(D1, 3);
  writeFileSync(half, whole.slice(0, 30000));
  expect((await h.ask(main)).count).toBe(1);
  // Cut before the field that says whose agent it is.
  writeFileSync(half, whole.slice(0, whole.indexOf("parent_thread_id")));
  expect((await h.ask(main)).count).toBe(1);
  writeFileSync(half, whole);
  expect((await h.ask(main)).count).toBe(2);
});

test("a folder read before is read again when a file comes to it, and for one whose first line was not whole", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  const old = (s) => h.touch(dirname(main), s);
  h.put(D1, 2, [first(2, 10, 1), says(11, "One.")], 11);
  const whole = `${JSON.stringify(first(3, 30, 1))}\n`;
  writeFileSync(h.at(D1, 3), whole.slice(0, 30000));
  old(100);
  expect((await h.ask(main)).count).toBe(1);
  writeFileSync(h.at(D1, 3), whole);
  old(100);
  expect((await h.ask(main)).count).toBe(2);
  // A file that came in the same moment as the last read, with the folder's time as it was.
  const n = home();
  const it = n.put(D1, 1, [first(1, 0)], 100);
  const now = (Date.now() - T0) / 1000;
  n.touch(dirname(it), now);
  expect((await n.ask(it)).count).toBe(0);
  n.put(D1, 2, [first(2, 10, 1)], 11);
  n.touch(dirname(it), now);
  expect((await n.ask(it)).count).toBe(1);
  // Read as it stands from here on: a file that comes without the folder's time changing is not
  // looked for, and one that changes it is.
  h.put(D1, 4, [first(4, 40, 1)], 40);
  old(100);
  expect((await h.ask(main)).count).toBe(2);
  old(200);
  expect((await h.ask(main)).count).toBe(3);
  rmSync(h.at(D1, 4));
  old(300);
  expect((await h.ask(main)).count).toBe(2);
});

test("only the days the session went on in are looked at, with one more at each end", async () => {
  const h = home();
  const main = h.put(D2, 1, [first(1, 0), says(1, "Hello.")], 3600);
  h.put(D1, 2, [first(2, 10, 1), says(11, "The day before, by this computer's time.")], 11);
  h.put(D3, 3, [first(3, 20, 1), says(21, "The day after.")], 21);
  h.put("2026/12/29", 4, [first(4, 30, 1), says(31, "Too early.")], 31);
  h.put("2027/01/04", 5, [first(5, 40, 1), says(41, "Too late.")], 41);
  expect((await h.ask(main)).agents.map((a) => a.id).sort()).toEqual([uuid(2), uuid(3)]);
  // The session goes on for days, over the turn of the year.
  h.touch(main, 5 * 86400);
  expect((await h.ask(main)).agents.map((a) => a.id).sort()).toEqual([uuid(2), uuid(3), uuid(5)]);
});

test("a thread taken back to an earlier point has two files and is listed once, by the one written last", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  h.put(D1, 2, [first(2, 10, 1), says(11, "The old way.")], 11);
  const now = h.put(D1, 2, [first(2, 10, 1), says(50, "The new way.")], 50, `_${uuid(77)}`);
  const r = await h.ask(main);
  expect(r.agents.map((a) => [a.file, a.last.text])).toEqual([[now, "The new way."]]);
});

test("what a fork copied from its parent is not taken for the agent's own", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  h.put(D1, 2, [first(2, 10, 1, { meta: { subagent_history_start_ordinal: 5 } }), starts(1, 1), context(1), says(2, "The parent's words.", 3), ends(3, {}, 4)], 11);
  expect((await h.ask(main)).agents.map((a) => [a.state, a.last, a.at])).toEqual([["open", null, T0 + 11e3]]);
});

test("a link, a file that is no session's, threads that name each other, and a missing file", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  const far = join(dir, "far.jsonl");
  writeFileSync(far, `${JSON.stringify(first(2, 10, 1))}\n`);
  symlinkSync(far, h.at(D1, 2));
  writeFileSync(h.at(D1, 3), 'not json "parent_thread_id":"x"\n');
  writeFileSync(h.at(D1, 4), "");
  h.put(D1, 5, [first(5, 10, 6)], 11);
  h.put(D1, 6, [first(6, 10, 5)], 11);
  h.put(D1, 7, [first(7, 10, 1, { meta: { cwd: '/w/"parent_thread_id":"x"' } })], 12);
  expect((await h.ask(main)).agents.map((a) => a.id)).toEqual([uuid(7)]);
  expect((await h.ask(h.at(D1, 5))).agents.map((a) => a.id)).toEqual([uuid(6)]);
  expect((await h.ask(h.at(D1, 99))).count).toBe(0);
});

test("what an agent did last is found before a long result", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  const out = (s, size) => line(s, "response_item", { type: "function_call_output", call_id: "c", output: "x".repeat(size) });
  h.put(D1, 2, [first(2, 10, 1), starts(10), context(10), calls(11, "cat big.txt"), out(12, 200000)], 12);
  expect((await h.ask(main)).agents.map((a) => [a.state, a.model, a.last?.text])).toEqual([["open", "gpt-5.5-codex", "cat big.txt"]]);
});

test("codexTail: each kind of call by name and in a few words, and the older names of a turn's end", () => {
  const last = (payload) => codexTail([JSON.stringify(line(1, "response_item", payload))]).last;
  expect(last({ type: "local_shell_call", action: { command: ["bash", "-lc", "ls src"] } })).toEqual({ kind: "call", name: "shell", text: "ls src" });
  expect(last({ type: "web_search_call", action: { query: "vat rounding" } })).toEqual({ kind: "call", name: "web_search", text: "vat rounding" });
  expect(last({ type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: cart/tax.ts\n" })).toEqual({ kind: "call", name: "apply_patch", text: "cart/tax.ts" });
  expect(last({ type: "function_call", name: "plan", arguments: "{" })).toEqual({ kind: "call", name: "plan", text: null });
  const end = (type) => codexTail([JSON.stringify(line(1, "event_msg", { type }))]).end;
  expect(["turn_complete", "turn_aborted", "turn_started", "token_count"].map(end)).toEqual(["done", "stopped", null, null]);
  expect(codexTail(["", "{", "null"])).toBe(null);
  expect([metaOf(null), metaOf({ type: "session_meta", payload: { id: "../x" } })]).toEqual([null, null]);
});
