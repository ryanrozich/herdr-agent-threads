// bun test: the op agents for an OpenCode session (docs/protocol.md, server/agents-opencode.js,
// core/opencode.sh agents): its subagents, from OpenCode's database. Everything here is made up, in
// the tables OpenCode's own source gives 2.x, 2.x before 2.4, and 1.x.
import { Database } from "bun:sqlite";
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { createServer } from "../mods/agent-threads/server/index.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-oc-agents-"));
const server = createServer({});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const T0 = Date.UTC(2026, 11, 31, 9, 0, 0);
const text = (t) => ({ type: "text", text: t });
let made = 0;
const ask = async (db, more = {}) => { const r = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", file: db, db, oid: "ses_main", harness: "opencode", ...more }))); expect(r.error).toBe(undefined); return r.ok; };

// form: "parts" (2.4 and newer), "content" (2.x before it) or "early" (no busy, idle, agent, model).
function two(form = "parts") {
  const path = join(dir, `oc${++made}.db`);
  const db = new Database(path);
  const late = form === "early" ? "" : ", time_busy integer, time_idle integer, idle_outcome text, agent text, model text";
  db.run(`create table session_v2 (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer${late})`);
  db.run("create index session_v2_parent_time_updated_idx on session_v2 (parent_id, time_updated)");
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  db.run("create unique index session_message_session_seq_idx on session_message (session_id, seq)");
  if (form === "parts") { db.run("create table session_part (message_id text, session_id text, ordinal integer, type text, data text)"); db.run("create index session_part_message_idx on session_part (message_id, ordinal)"); }
  let seq = 0;
  const o = {
    db, path,
    add(id, up, title, s, x = {}) {
      const at = (v) => (v == null ? null : T0 + v * 1000);
      db.run("insert into session_v2 (id, parent_id, title, time_created, time_updated) values (?, ?, ?, ?, ?)", [id, up, title, at(s), at(x.updated ?? s)]);
      if (form !== "early") db.run("update session_v2 set time_busy = ?, time_idle = ?, idle_outcome = ?, agent = ?, model = ? where id = ?", [at(x.busy), at(x.idle), x.outcome ?? null, x.agent ?? null, x.model ? JSON.stringify(x.model) : null, id]);
    },
    row(sid, type, s, data = {}) { const id = `msg_${++seq}`; db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [id, sid, type, seq, T0 + s * 1000, T0 + s * 1000, JSON.stringify(data)]); return id; },
    says(sid, s, content, x = {}) {
      const id = o.row(sid, "assistant", s, { agent: "explore", model: { id: "glm-5.3", providerID: "opencode", variant: "default" }, content: form === "parts" ? [] : content, ...x });
      if (form === "parts") content.forEach((c, i) => { db.run("insert into session_part values (?, ?, ?, ?, ?)", [id, sid, i, c.type, JSON.stringify(c)]); });
    },
  };
  o.add("ses_main", null, "Cart rounding", 0, { busy: 0 });
  return o;
}
const tool = (name, input) => ({ type: "tool", id: "call_1", name, state: { status: "running", input } });

for (const form of ["parts", "content"]) {
  test(`an OpenCode 2.x session's subagents are listed newest first, with who they are and how they stand (${form})`, async () => {
    const o = two(form);
    o.add("ses_a", "ses_main", "Find every tax rule", 1, { updated: 9, busy: 1, idle: 10, outcome: "succeeded", agent: "explore", model: { id: "glm-5.3-flash", providerID: "opencode", variant: "high" } });
    o.says("ses_a", 2, [text("Looking.")]);
    o.says("ses_a", 9, [tool("grep", { pattern: "tax" }), text("\n  Two files.\nMore below.")], { model: { id: "glm-5.3", variant: "high" } });
    o.add("ses_b", "ses_main", "Run the browser tests", 2, { updated: 20, busy: 12, idle: 11, outcome: "failed", agent: "general" });
    o.says("ses_b", 12, [text("Starting."), tool("bash", { command: "bun test", description: "Run the tests" })]);
    o.says("ses_b", 20, [{ type: "reasoning", text: "SECRET-THOUGHT" }]);
    o.add("ses_c", "ses_a", "Read the receipt", 3, { updated: 5, busy: 3, idle: 6, outcome: "interrupted", agent: "explore" });
    o.add("ses_d", "ses_main", "New session - 2026-12-31T09:00:04.000Z", 4, { updated: 4, busy: 4, idle: 5, outcome: "failed" });
    // Another session of a person's, and an agent of that one.
    o.add("ses_x", null, "Not this one", 6, { busy: 6 });
    o.add("ses_y", "ses_x", "Nor this", 7, { busy: 7 });
    const r = await ask(o.path);
    expect([r.count, r.states, r.runs, r.run_count]).toEqual([4, { open: 1, done: 1, failed: 1, stopped: 1 }, [], 0]);
    expect(Math.abs(r.now - Date.now())).toBeLessThan(TEST_LIMIT_MS);
    expect(r.agents.map((a) => [a.id, a.name, a.type, a.state, a.up])).toEqual([
      ["ses_b", "Run the browser tests", "general", "open", null],
      ["ses_a", "Find every tax rule", "explore", "done", null],
      ["ses_c", "Read the receipt", "explore", "stopped", "ses_a"],
      ["ses_d", "ses_d", null, "failed", null],
    ]);
    expect(r.agents[1]).toEqual({
      id: "ses_a", kind: "subagent", name: "Find every tax rule", type: "explore", color: null, model: "glm-5.3", effort: "high", up: null, call: null,
      state: "done", started: T0 + 1000, at: T0 + 10000, last: { kind: "text", name: null, text: "Two files." },
    });
    // Its newest reply has only thinking so far: the call before it.
    expect(r.agents[0].last).toEqual({ kind: "call", name: "bash", text: "Run the tests" });
    expect(r.agents[0].effort).toBe(null);
    expect(JSON.stringify(r)).not.toContain("SECRET");
    expect(r.agents[2].last).toBe(null);
    // The newest, with the count of all.
    const one = await ask(o.path, { limit: 1 });
    expect([one.agents.map((a) => a.id), one.count, one.states.failed]).toEqual([["ses_b"], 4, 1]);
    // An agent's own agents: it is a session as any other, by its id.
    expect((await ask(o.path, { oid: "ses_a" })).agents.map((a) => [a.id, a.up])).toEqual([["ses_c", null]]);
    const open = JSON.parse(await server.handle(JSON.stringify({ id: "o", v: 2, op: "open", file: o.path, db: o.path, oid: "ses_a", harness: "opencode" })));
    expect(open.error).toBe(undefined);
    o.db.close();
  });
}

test("a database whose sessions do not say busy and idle: by their messages", async () => {
  const o = two("early");
  for (const [id, last] of [["ses_a", "succeeded"], ["ses_b", "interrupted"], ["ses_c", "failed"], ["ses_d", null], ["ses_e", null]]) {
    o.add(id, "ses_main", `Task ${id}`, 1);
    o.row(id, "user", 1, { text: "Go" });
    if (id !== "ses_e") o.says(id, 2, [text("Here.")]);
    if (last) o.row(id, "idle", 3, { outcome: last });
  }
  // Written to again after it had ended.
  o.add("ses_f", "ses_main", "Task ses_f", 1);
  o.row("ses_f", "idle", 3, { outcome: "succeeded" });
  o.row("ses_f", "user", 4, { text: "Once more" });
  const r = await ask(o.path);
  expect(Object.fromEntries(r.agents.map((a) => [a.id, a.state]))).toEqual({ ses_a: "done", ses_b: "stopped", ses_c: "failed", ses_d: "open", ses_e: "open", ses_f: "open" });
  expect(r.agents.find((a) => a.id === "ses_a")).toMatchObject({ type: "explore", model: "glm-5.3", effort: null });
  o.db.close();
});

test("OpenCode 1.x: the agent is taken from the title, and the state from the last message", async () => {
  const path = join(dir, "one.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  // 1.19 has 2.x's message table already, empty.
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  const add = (id, up, title, s) => db.run("insert into session values (?, ?, '/w/shop', ?, ?, ?, null)", [id, up, title, T0, T0 + s * 1000]);
  let n = 0;
  const msg = (sid, s, data, parts = []) => { const id = `msg_${String(++n).padStart(3, "0")}`; db.run("insert into message values (?, ?, ?, ?)", [id, sid, T0 + s * 1000, JSON.stringify(data)]); parts.forEach((p, i) => { db.run("insert into part values (?, ?, ?, ?)", [`prt_${id}_${i}`, id, sid, JSON.stringify(p)]); }); };
  const reply = (more) => ({ role: "assistant", agent: "explore", modelID: "kimi-k3", time: { completed: T0 + 5000 }, finish: "stop", ...more });
  add("ses_main", null, "Cart rounding", 0);
  add("ses_a", "ses_main", "Find the tax rules (@explore subagent)", 9);
  msg("ses_a", 1, { role: "user" }, [text("Find them")]);
  msg("ses_a", 2, reply(), [text("Two files.")]);
  add("ses_b", "ses_main", "Run the tests (@general subagent)", 8);
  msg("ses_b", 2, reply({ agent: "general", finish: "tool-calls" }), [{ type: "tool", tool: "bash", callID: "c1", state: { status: "running", input: { command: "bun test" } } }]);
  add("ses_c", "ses_main", "Stop me", 7);
  msg("ses_c", 2, reply({ finish: undefined, error: { name: "MessageAbortedError" } }));
  add("ses_d", "ses_main", "Break", 6);
  msg("ses_d", 2, reply({ error: { name: "APIError" } }));
  add("ses_e", "ses_main", "Written to again", 5);
  msg("ses_e", 2, reply());
  msg("ses_e", 3, { role: "user" }, [text("Once more")]);
  add("ses_f", "ses_main", "Not begun", 4);
  const r = await ask(path);
  expect(r.agents.map((a) => [a.id, a.name, a.type, a.state])).toEqual([
    ["ses_a", "Find the tax rules", "explore", "done"],
    ["ses_b", "Run the tests", "general", "open"],
    ["ses_c", "Stop me", "explore", "stopped"],
    ["ses_d", "Break", "explore", "failed"],
    ["ses_e", "Written to again", "explore", "open"],
    ["ses_f", "Not begun", null, "open"],
  ]);
  expect(r.agents.slice(0, 2).map((a) => [a.model, a.last])).toEqual([["kimi-k3", { kind: "text", name: null, text: "Two files." }], ["kimi-k3", { kind: "call", name: "bash", text: "bun test" }]]);
  db.close();
});

test("no agents, no such session, no database, sessions that name each other, and one that cannot be read", async () => {
  const o = two();
  expect(await ask(o.path)).toMatchObject({ agents: [], count: 0, states: { open: 0, done: 0, failed: 0, stopped: 0 } });
  expect((await ask(o.path, { oid: "ses_none" })).count).toBe(0);
  expect((await ask(join(dir, "none.db"))).count).toBe(0);
  o.add("ses_p", "ses_q", "P", 1, { busy: 1 });
  o.add("ses_q", "ses_p", "Q", 2, { busy: 2 });
  expect((await ask(o.path, { oid: "ses_p" })).agents.map((a) => a.id)).toEqual(["ses_q"]);
  o.db.close();
  const bad = join(dir, "bad.db");
  writeFileSync(bad, "no database at all, but long enough to be looked at as one ".repeat(40));
  const r = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", file: bad, db: bad, oid: "ses_main", harness: "opencode" })));
  expect(r.error?.code).toBe("read_failed");
  const no = JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op: "agents", file: o.path, db: o.path, oid: "x' or '1'='1", harness: "opencode" })));
  expect(no.error?.code).toBe("read_failed");
});
