// bun test: the op agents for a Codex session (docs/protocol.md, server/agents-codex.js): its
// subagents, from the rollout files Codex writes them to. Everything here is made up, in the shape
// Codex's own source gives a rollout.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { codexTail, createCodexAgents, metaOf } from "../mods/agent-threads/server/agents-codex.js";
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
  // Also when the older one is met after it.
  const next = h.put(D1, 3, [first(3, 10, 1), says(60, "Newer.")], 60);
  h.put(D2, 3, [first(3, 10, 1), says(20, "Older.")], 20);
  expect((await h.ask(main)).agents.find((a) => a.id === uuid(3)).file).toBe(next);
});

test("what a fork copied from its parent is not taken for the agent's own", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  h.put(D1, 2, [first(2, 10, 1, { meta: { subagent_history_start_ordinal: 5 } }), starts(1, 1), { ...context(1), ordinal: 2 }, says(2, "The parent's words.", 3), ends(3, {}, 4)], 11);
  expect((await h.ask(main)).agents.map((a) => [a.state, a.last, a.at, a.model])).toEqual([["open", null, T0 + 11e3, null]]);
});

test("an agent's own records begin at the place its first line names, that one with them", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  h.put(D1, 2, [first(2, 10, 1, { meta: { subagent_history_start_ordinal: 5 } }), says(2, "The parent's words.", 4), says(12, "Its own.", 5)], 12);
  expect((await h.ask(main)).agents.map((a) => a.last.text)).toEqual(["Its own."]);
});

const out = (s, size) => line(s, "response_item", { type: "function_call_output", call_id: "c", output: "x".repeat(size) });

test("the model is found where the end of the file does not say it, and is not the parent's", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  const own = { ...context(11, "gpt-5.5-mini", "low"), ordinal: 7 };
  // Behind a copied history, and over 2 MB before the end.
  const a = h.put(D1, 2, [first(2, 10, 1, { meta: { subagent_history_start_ordinal: 5 } }), { ...context(1, "the-parents"), ordinal: 2 }, out(2, 1500000), starts(11, 6), own, out(12, 1200000), out(13, 1200000), says(14, "Still at it.")], 14);
  const get = async () => (await h.ask(main)).agents.map((x) => [x.model, x.effort, x.last.text]);
  expect(await get()).toEqual([["gpt-5.5-mini", "low", "Still at it."]]);
  // Another one is taken once it is there, and kept when the file goes on for long.
  appendFileSync(a, `${JSON.stringify(context(20, "gpt-5.5-codex", "high"))}\n`);
  expect(await get()).toEqual([["gpt-5.5-codex", "high", "Still at it."]]);
  appendFileSync(a, [out(21, 1200000), says(22, "Later.")].map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect(await get()).toEqual([["gpt-5.5-codex", "high", "Later."]]);
  // The one nearer the end, not the first, when both parts read of the end are needed.
  h.put(D1, 3, [first(3, 10, 1), context(10, "first"), context(11, "second"), out(12, 200000), says(13, "Hm.")], 13);
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(3)).model).toBe("second");
  // A later turn with another model, its end far behind it: not the first, nor one read before.
  // Its line is so long that it is read in parts, with the name in the middle.
  const { payload, ...head } = context(12, "sécond");
  const pad = "é".repeat(1300001);
  const two = [first(6, 10, 1), context(10, "first"), out(11, 1500000), { ...head, pad, payload, more: pad }, out(13, 1500000), says(14, "Mm.")];
  const d = h.put(D1, 6, two.slice(0, 3), 13);
  const six = async () => (await h.ask(main)).agents.find((x) => x.id === uuid(6)).model;
  expect(await six()).toBe("first");
  appendFileSync(d, two.slice(3).map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect(await six()).toBe("sécond");
  h.put(D1, 7, [first(7, 10, 1), ...two.slice(1)], 13);
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(7)).model).toBe("sécond");
  // A line that has the word many times is read once.
  const said = h.put(D1, 8, [first(8, 10, 1), context(11, "third"), { ...out(12, 10), many: Array(3000).fill("turn_context"), pad: "x".repeat(400000) }], 13);
  const t = Date.now();
  expect((await h.ask(main)).agents.find((x) => x.file === said).model).toBe("third");
  expect(Date.now() - t).toBeLessThan(1500);
  // None said yet, and then one.
  const b = h.put(D1, 4, [first(4, 10, 1), says(11, "No model yet.")], 11);
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(4)).model).toBe(null);
  appendFileSync(b, [context(20, "late"), out(21, 1200000), says(22, "Now.")].map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(4)).model).toBe("late");
  // The line that says it was half written when the file was read.
  const half = `${JSON.stringify(context(12, "in two parts"))}\n`;
  const c = h.put(D1, 5, [first(5, 10, 1), says(11, "Wait.")], 11);
  appendFileSync(c, half.slice(0, 60));
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(5)).model).toBe(null);
  appendFileSync(c, half.slice(60) + [out(21, 1200000), says(22, "Now.")].map((l) => `${JSON.stringify(l)}\n`).join(""));
  expect((await h.ask(main)).agents.find((x) => x.id === uuid(5)).model).toBe("in two parts");
});

test("a session taken back to an earlier point keeps the agents of its days before", async () => {
  const h = home();
  h.put(D1, 1, [first(1, 0)], 10);
  h.put(D1, 2, [first(2, 10, 1), says(11, "From the first day.")], 11);
  const day = "2027/01/20";
  const now = h.put(day, 1, [first(1, 0)], 21 * 86400, `_${uuid(77)}`);
  expect((await h.ask(now)).agents.map((a) => a.id)).toEqual([uuid(2)]);
});

test("an agent's own agent that began days after the session was last written is listed", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 10);
  h.put(D1, 2, [first(2, 10, 1), says(11, "I go on for days.")], 6 * 86400);
  h.put("2027/01/05", 3, [first(3, 6 * 86400, 2), says(6 * 86400, "Late.")], 9 * 86400);
  h.put("2027/01/08", 4, [first(4, 9 * 86400, 3), says(9 * 86400, "Later still.")], 9 * 86400);
  expect((await h.ask(main)).agents.map((a) => a.id).sort()).toEqual([uuid(2), uuid(3), uuid(4)]);
});

test("an agent that writes all the time does not hold the answer, and each day is looked in once", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 10);
  // Each one started by the one before it, a day later.
  const N = 40;
  for (let i = 2; i < N; i++) h.put(new Date(T0 + (i - 1) * 86400e3).toISOString().slice(0, 10).replaceAll("-", "/"), i, [first(i, 10, i - 1), says(11, "Hm.")], (i - 1) * 86400);
  expect((await h.ask(main)).count).toBe(N - 2);
  const a = h.at(D1, 90);
  h.put(D1, 90, [first(90, 10, 1), says(11, "Busy.")], 11);
  const busy = setInterval(() => { appendFileSync(a, `${JSON.stringify(says(12, "On it."))}\n`); }, 1);
  try {
    const t = Date.now();
    expect((await h.ask(main)).count).toBe(N - 1);
    expect(Date.now() - t).toBeLessThan(3000);
  } finally { clearInterval(busy); }
});

test("an agent whose file is met before that of the one that started it is listed", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 86400);
  h.put(D1, 3, [first(3, 20, 2)], 20);
  h.put(D2, 2, [first(2, 10, 1)], 10);
  expect((await h.ask(main)).agents.map((a) => [a.id, a.up])).toEqual([[uuid(3), uuid(2)], [uuid(2), null]]);
});

test("a day folder that is a link is left out", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 86400);
  h.put(D2, 2, [first(2, 10, 1)], 10);
  const day = join(h.base, D2);
  expect((await h.ask(main)).count).toBe(1);
  renameSync(day, join(h.base, "elsewhere"));
  symlinkSync(join(h.base, "elsewhere"), day);
  expect((await h.ask(main)).count).toBe(0);
  // Nor one of a month.
  h.put("2027/01/01", 3, [first(3, 20, 1)], 20);
  h.touch(main, 2 * 86400);
  expect((await h.ask(main)).count).toBe(1);
  renameSync(join(h.base, "2027/01"), join(h.base, "other"));
  symlinkSync(join(h.base, "other"), join(h.base, "2027/01"));
  expect((await h.ask(main)).count).toBe(0);
});

test("one odd record leaves the others, and a first line of over 1 MB is read", async () => {
  const h = home();
  const main = h.put(D1, 1, [first(1, 0)], 100);
  h.put(D1, 2, [first(2, 10, 1, { meta: { base_instructions: { text: "y".repeat(3000000) } } }), says(11, "Fine."), line(12, "event_msg", { type: ["task_started"] }), line(13, "response_item", { type: "custom_tool_call", name: ["exec"], input: { a: 1 } }), line(14, "response_item", { type: 7 }), { type: "event_msg", payload: null }], 14);
  h.put(D1, 3, [first(3, 10, 1, { spawn: { agent_path: ["x"], agent_nickname: 5, agent_role: {} } }), says(11, "Also.")], 11);
  expect((await h.ask(main)).agents.map((a) => [a.id, a.name, a.state])).toEqual([[uuid(2), uuid(2), "open"], [uuid(3), uuid(3), "open"]]);
});

test("a first line is read once, an agent's end only when it changed, and what is let go of is read again", async () => {
  // A file written over in place, with its size and time as they were: only a new read sees it.
  const swap = (file, from, to) => { writeFileSync(file, readFileSync(file, "utf8").replace(from, to)); };
  for (const [keep, seen] of [[undefined, "Ada"], [0, "Bob"]]) {
    const h = home();
    const main = h.put(D1, 1, [first(1, 0)], 100);
    const a = h.put(D1, 2, [first(2, 10, 1), says(11, "I am Ada.")], 11);
    h.put(D1, 3, [first(3, 10, 1), says(11, "Another.")], 10);
    h.touch(dirname(main), 100);
    const c = createCodexAgents({ keep });
    const get = async () => (await c.list(main, { limit: 9 })).agents.find((x) => x.id === uuid(2));
    expect((await get()).last.text).toBe("I am Ada.");
    swap(a, "I am Ada.", "I am Bob.");
    swap(a, '"cwd":"/w/shop"', '"cwd":"/w/pohs"');
    swap(a, uuid(1), uuid(8));
    swap(a, `"parent_thread_id":"${uuid(1)}","depth"`, `"parent_thread_id":"${uuid(8)}","depth"`);
    h.touch(a, 11);
    // A file came to the folder: this one's first line is still not read again.
    h.put(D1, 4, [first(4, 10, 1)], 9);
    h.touch(dirname(main), 200);
    expect((await get()).last.text).toBe(`I am ${seen}.`);
  }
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
  h.put(D1, 2, [first(2, 10, 1), starts(10), context(10), calls(11, "cat big.txt"), out(12, 200000)], 12);
  expect((await h.ask(main)).agents.map((a) => [a.state, a.model, a.last?.text])).toEqual([["open", "gpt-5.5-codex", "cat big.txt"]]);
});

test("codexTail: each kind of call by name and in a few words, and the older names of a turn's end", () => {
  const last = (payload) => codexTail([JSON.stringify(line(1, "response_item", payload))]).last;
  expect(last({ type: "local_shell_call", action: { command: ["bash", "-lc", "ls src"] } })).toEqual({ kind: "call", name: "shell", text: "ls src" });
  expect(last({ type: "web_search_call", action: { query: "vat rounding" } })).toEqual({ kind: "call", name: "web_search", text: "vat rounding" });
  expect(last({ type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: cart/tax.ts\n" })).toEqual({ kind: "call", name: "apply_patch", text: "cart/tax.ts" });
  // Codex makes most calls with a script: the words are the Chat's own for it.
  expect(last({ type: "custom_tool_call", name: "exec", input: 'const r = await tools.exec_command({cmd: "rg taxRate src"});\ntext(r)' })).toEqual({ kind: "call", name: "exec", text: "rg taxRate src" });
  expect(last({ type: "custom_tool_call", name: "exec", input: "\nawait tools.wait()\n" })).toEqual({ kind: "call", name: "exec", text: "await tools.wait()" });
  expect(last({ type: "local_shell_call", action: "ls" })).toEqual({ kind: "call", name: "shell", text: null });
  expect(last({ type: "function_call", name: "plan", arguments: "" })).toEqual({ kind: "call", name: "plan", text: null });
  const end = (type) => codexTail([JSON.stringify(line(1, "event_msg", { type }))]).end;
  expect(["turn_complete", "turn_aborted", "turn_started", "token_count"].map(end)).toEqual(["done", "stopped", null, null]);
  // Why it failed is what it said last.
  expect(codexTail([says(1, "Trying."), ends(2, { error: { message: "You've hit your usage limit.\nTry again later." } })].map((l) => JSON.stringify(l)))).toMatchObject({ end: "failed", last: { kind: "text", name: null, text: "You've hit your usage limit." } });
  expect(codexTail([says(1, "Trying."), ends(2, { error: { message: 5 } })].map((l) => JSON.stringify(l)))).toMatchObject({ end: "failed", last: { text: "Trying." } });
  expect(codexTail(["", "{", "null"])).toBe(null);
  expect([metaOf(null), metaOf({ type: "session_meta", payload: { id: "../x" } })]).toEqual([null, null]);
});
