// bun test: age in the op agents (docs/protocol.md): how long the program that runs a session has
// run. What has no end and wrote last before the program began was cut off, and is not at work.
// Everything here is made up.
import { Database } from "bun:sqlite";
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { cutOf } from "../mods/agent-threads/server/agents.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { capabilities, check } from "../mods/agent-threads/server/protocol.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-age-"));
const server = createServer({});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const MIN = 60000;
const put = (path, lines) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join("")); };
async function ask(more) {
  const r = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", ...more })));
  expect(r.error).toBeUndefined();
  return r.ok;
}
const stands = (r) => Object.fromEntries(r.agents.map((a) => [a.id, a.state]));

// A Claude Code agent whose last line is so many minutes old; end: its last message ended its turn.
let made = 0;
function claude() {
  const base = join(dir, `s${++made}`);
  return {
    file: `${base}.jsonl`,
    // touched: how many minutes ago its file was last written, where that is not its last message.
    agent(id, min, { end = false, error = false, run = null, meta = {}, touched = min } = {}) {
      const at = join(base, "subagents", ...(run ? ["workflows", run] : []), `agent-${id}`);
      const timestamp = new Date(Date.now() - min * MIN).toISOString();
      put(`${at}.jsonl`, [{ type: "user", timestamp, message: { role: "user", content: "Go" } }, { type: "assistant", timestamp, ...(error ? { isApiErrorMessage: true } : {}), message: { role: "assistant", model: "m", stop_reason: end ? "end_turn" : "tool_use", content: [{ type: "text", text: "Looking." }] } }]);
      utimesSync(`${at}.jsonl`, Date.now() / 1000 - touched * 60, Date.now() / 1000 - touched * 60);
      writeFileSync(`${at}.meta.json`, JSON.stringify({ description: id, ...meta }));
    },
    journal(run, min) { const at = join(base, "subagents/workflows", run, "journal.jsonl"); put(at, [{ type: "started", agentId: "x", label: "x" }]); utimesSync(at, Date.now() / 1000 - min * 60, Date.now() / 1000 - min * 60); },
    ended: (run, status) => put(join(base, "workflows", `${run}.json`), [{ status }]),
    ask(more = {}) { return ask({ file: `${base}.jsonl`, harness: "claude", ...more }); },
  };
}

test("an agent with no end that wrote last before the program began is stopped, and the counts say so; the rest stand as before", async () => {
  const S = claude();
  S.agent("old", 90);
  S.agent("new", 5);
  S.agent("done", 90, { end: true });
  S.agent("failed", 90, { error: true });
  // Written just now, with a last message that is old: copies of its caller's records.
  S.agent("copied", 90, { touched: 6 });
  S.agent("mate", 90, { meta: { taskKind: "in_process_teammate", name: "mate" } });
  expect(stands(await S.ask())).toEqual({ old: "open", new: "open", done: "done", failed: "failed", copied: "open", mate: "open" });
  const r = await S.ask({ age: 30 * MIN });
  expect(stands(r)).toEqual({ old: "stopped", new: "open", done: "done", failed: "failed", copied: "open", mate: "stopped" });
  expect(r.states).toEqual({ open: 2, done: 1, failed: 1, stopped: 2 });
  // The head counts those a reply has no room for too.
  const few = await S.ask({ age: 30 * MIN, limit: 1 });
  expect([few.agents.map((a) => a.id), few.states]).toEqual([["new"], r.states]);
  // The same files, asked about without it, or by a program that runs longer: as before.
  expect((await S.ask({ age: 100 * MIN })).states.stopped).toBe(0);
  expect((await S.ask()).states.stopped).toBe(0);
});

test("a workflow run nobody has written in since the program began is stopped, and one that goes on is open", async () => {
  const S = claude();
  S.agent("a", 90, { run: "wf_old" });
  S.agent("b", 90, { run: "wf_on" });
  S.agent("c", 5, { run: "wf_on" });
  S.agent("d", 90, { run: "wf_done", end: true });
  S.ended("wf_done", "completed");
  // One agent had its answer in, and the other was cut off.
  S.agent("e", 90, { run: "wf_half" });
  S.agent("f", 90, { run: "wf_half", end: true });
  // One whose file was written just now, though its last message is old.
  S.agent("h", 90, { run: "wf_file", touched: 5 });
  // It goes on in the new program, whose agents have not written yet.
  S.agent("g", 90, { run: "wf_again" });
  S.journal("wf_again", 1);
  const runs = async (more) => Object.fromEntries((await S.ask(more)).runs.map((r) => [r.run, [r.state, r.states.open, r.states.stopped]]));
  expect(await runs()).toEqual({ wf_old: ["open", 1, 0], wf_on: ["open", 2, 0], wf_done: ["done", 0, 0], wf_half: ["open", 1, 0], wf_file: ["open", 1, 0], wf_again: ["open", 1, 0] });
  expect(await runs({ age: 30 * MIN })).toEqual({ wf_old: ["stopped", 0, 1], wf_on: ["open", 1, 1], wf_done: ["done", 0, 0], wf_half: ["stopped", 0, 1], wf_file: ["open", 1, 0], wf_again: ["open", 0, 1] });
  expect(stands(await S.ask({ run: "wf_on", age: 30 * MIN }))).toEqual({ b: "stopped", c: "open" });
});

test("a Codex agent stands by the same rule", async () => {
  const day = join(dir, "codex/sessions/2026/12/31");
  const uuid = (n) => `00000000-0000-7000-8000-00000000000${n}`;
  // timed: its lines say when they were written; else the file's own time is all there is.
  const rollout = (n, min, up, end, timed = true) => {
    const timestamp = new Date(Date.now() - min * MIN).toISOString();
    const file = join(day, `rollout-2026-12-31T10-00-00-${uuid(n)}.jsonl`);
    put(file, [
      { timestamp, type: "session_meta", payload: { id: uuid(n), timestamp, source: up ? { subagent: { thread_spawn: { parent_thread_id: uuid(up), depth: 1 } } } : "cli" } },
      { ...(timed ? { timestamp } : {}), type: "event_msg", payload: { type: end ? "task_complete" : "task_started" } },
    ]);
    return file;
  };
  const file = rollout(1, 1);
  rollout(2, 90, 1);
  rollout(3, 5, 1);
  rollout(4, 90, 1, true);
  rollout(5, 5, 1, false, false);
  const by = (x) => ({ [uuid(2)]: x, [uuid(3)]: "open", [uuid(4)]: "done", [uuid(5)]: "open" });
  expect(stands(await ask({ file, harness: "codex" }))).toEqual(by("open"));
  const r = await ask({ file, harness: "codex", age: 30 * MIN });
  expect([stands(r), r.states]).toEqual([by("stopped"), { open: 2, done: 1, failed: 0, stopped: 1 }]);
});

// kinds: 1.x keeps a session in session and message; 2.x in session_v2 and session_message, and
// runs it in a service of its own.
let dbs = 0;
function opencode(two) {
  const path = join(dir, `oc${++dbs}.db`);
  const db = new Database(path);
  const [s, m] = two ? ["session_v2", "session_message"] : ["session", "message"];
  db.run(`create table ${s} (id text primary key, parent_id text, title text, time_created integer, time_updated integer${two ? ", time_busy integer, time_idle integer, idle_outcome text, agent text, model text" : ""})`);
  db.run(`create table ${m} (id text primary key, session_id text, time_created integer, data text${two ? ", type text, seq integer" : ""})`);
  if (!two) db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  const add = (id, min, finish, error) => {
    const t = Date.now() - min * MIN;
    db.run(`insert into ${s} (id, parent_id, title, time_created, time_updated) values (?, ?, ?, ?, ?)`, [id, id === "ses_main" ? null : "ses_main", id, t, t]);
    db.run(`insert into ${m} (id, session_id, time_created, data) values (?, ?, ?, ?)`, [`m_${id}`, id, t, JSON.stringify({ role: "assistant", finish, error, time: { created: t, completed: t } })]);
    if (two) { db.run(`update ${m} set type = 'assistant', seq = 1 where session_id = ?`, [id]); db.run(`update ${s} set time_busy = ?, time_idle = ? where id = ?`, [t, finish === "tool-calls" ? null : t, id]); if (error) db.run(`update ${s} set idle_outcome = 'failed' where id = ?`, [id]); }
  };
  add("ses_main", 1, "stop");
  add("ses_old", 90, "tool-calls");
  add("ses_new", 5, "tool-calls");
  add("ses_done", 90, "stop");
  add("ses_failed", 90, null, { name: "APIError", type: "APIError" });
  return { file: `${path}#ses_main`, db: path, oid: "ses_main", harness: "opencode" };
}

test("an OpenCode 1.x agent stands by the same rule; a 2.x one goes on in its service, however young the terminal's program is", async () => {
  const [one, two] = [opencode(false), opencode(true)];
  const open = { ses_old: "open", ses_new: "open", ses_done: "done", ses_failed: "failed" };
  for (const s of [one, two]) expect(stands(await ask(s))).toEqual(open);
  const r = await ask({ ...one, age: 30 * MIN });
  expect([stands(r), r.states]).toEqual([{ ...open, ses_old: "stopped" }, { open: 1, done: 1, failed: 1, stopped: 1 }]);
  expect(stands(await ask({ ...two, age: 30 * MIN }))).toEqual(open);
});

test("5 s are allowed, and with no age nothing is cut off", () => {
  expect(cutOf(null)).toBe(0);
  expect(Math.abs(Date.now() - cutOf(MIN) - MIN - 5000)).toBeLessThan(TEST_LIMIT_MS);
  expect(cutOf(0)).toBeLessThanOrEqual(Date.now() - 5000);
  // A program that began this moment is not one whose age is not known.
  expect(cutOf(0)).toBeGreaterThan(Date.now() - 5000 - TEST_LIMIT_MS);
  // Nor is a time before 1970 one, for which the shell script has no form.
  expect(cutOf(1e15)).toBe(0);
});

test("an OpenCode 1.x agent that writes is at work, though its row has the time of its prompt", async () => {
  const s = opencode(false);
  const db = new Database(s.db);
  db.run("alter table message add column time_updated integer");
  db.run("alter table part add column time_updated integer");
  const now = Date.now();
  const row = (id) => db.run("insert into session (id, parent_id, title, time_created, time_updated) values (?, 'ses_main', ?, ?, ?)", [id, id, now - 90 * MIN, now - 90 * MIN]);
  const say = (id, sid, made, updated) => db.run("insert into message values (?, ?, ?, ?, ?)", [id, sid, now - made * MIN, JSON.stringify({ role: "assistant", time: { created: now - made * MIN } }), now - updated * MIN]);
  // By its message, by a part of it, and one whose message and part are old too.
  row("ses_message"); say("m1", "ses_message", 80, 4);
  row("ses_part"); say("m2", "ses_part", 80, 80);
  db.run("insert into part values ('p2', 'm2', 'ses_part', '{}', ?)", [now - 3 * MIN]);
  row("ses_still"); say("m3", "ses_still", 80, 80);
  db.run("insert into part values ('p3', 'm3', 'ses_still', '{}', ?)", [now - 70 * MIN]);
  const r = await ask({ ...s, age: 30 * MIN });
  expect(stands(r)).toMatchObject({ ses_message: "open", ses_part: "open", ses_still: "stopped", ses_old: "stopped" });
  const at = (id) => now - r.agents.find((x) => x.id === id).at;
  expect([at("ses_message"), at("ses_part"), at("ses_still")]).toEqual([4 * MIN, 3 * MIN, 70 * MIN]);
});

test("a line written 3 s before the program began is allowed, one of 10 s before is not", async () => {
  const S = claude();
  const began = Date.now() - 30 * MIN;
  S.agent("near", 30 + 3 / 60);
  S.agent("far", 30 + 10 / 60);
  expect(stands(await S.ask({ age: Date.now() - began }))).toEqual({ near: "open", far: "stopped" });
});

test("age is a whole number of milliseconds from 0, for every agent whose subagents are listed", () => {
  const { harnesses } = capabilities().agents;
  expect(harnesses).toContain("claude");
  for (const harness of harnesses) {
    const req = { id: "a", v: 2, op: "agents", harness, ...(harness === "opencode" ? { file: "/w/oc.db#ses_1", db: "/w/oc.db", oid: "ses_1" } : { file: "/w/s.jsonl" }) };
    for (const age of [undefined, 0, 90 * MIN]) expect(check({ ...req, age })).toBeNull();
    for (const age of [-1, 1.5, "1", {}]) expect(check({ ...req, age })?.message).toMatch(/age must be/);
  }
});
