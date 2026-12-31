// bun test: the op agents for an OpenCode session (docs/protocol.md, server/agents-opencode.js,
// core/opencode.sh agents): its subagents, from OpenCode's database. Everything here is made up, in
// the tables OpenCode's own source gives 2.x, 2.x before 2.4, and 1.x.
import { Database } from "bun:sqlite";
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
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

// Whose the prompts of a session are.
async function from(path, oid) {
  const r = (await server.handle(JSON.stringify({ id: "t", v: 2, file: path, db: path, oid, harness: "opencode", op: "turns" })).then(JSON.parse)).ok;
  return r.turns.map((t) => [t.prompt, t.sender.kind, t.sender.name ?? null]);
}
test("what the session that started it asks is the main agent's, and a person's own prompt stays theirs", async () => {
  const o = two();
  o.add("ses_a", "ses_main", "Look", 1);
  o.add("ses_b", "ses_a", "Look deeper", 1);
  o.row("ses_main", "user", 1, { text: "Add up the cart" });
  o.row("ses_a", "user", 2, { text: "Find the rules" });
  o.row("ses_b", "user", 3, { text: "Read one of them" });
  expect(await from(o.path, "ses_main")).toEqual([["Add up the cart", "you", null]]);
  expect(await from(o.path, "ses_a")).toEqual([["Find the rules", "peer", "main"]]);
  expect(await from(o.path, "ses_b")).toEqual([["Read one of them", "peer", null]]);
  // A person who opened the agent's session writes there too. 2.x says which are the agent's.
  const again = "You are a subagent spawned by another session.\nAnd once more";
  o.row("ses_a", "user", 4, { text: "Leave out the old ones" });
  o.row("ses_a", "user", 5, { text: again });
  expect(await from(o.path, "ses_a")).toEqual([["Find the rules", "peer", "main"], ["Leave out the old ones", "you", null], [again, "peer", "main"]]);
  // A note of OpenCode's own before the agent's first prompt is none, and a command typed there is a person's.
  o.add("ses_c", "ses_main", "Count", 1);
  o.row("ses_c", "synthetic", 2, { text: "A note." });
  o.row("ses_c", "user", 3, { text: "Count them" });
  o.row("ses_c", "idle", 4, { outcome: "succeeded" });
  o.row("ses_c", "shell", 5, { command: "ls", status: "exited" });
  expect(await from(o.path, "ses_c")).toEqual([["Count them", "peer", "main"], ["!ls", "you", null]]);
  o.db.close();
});

test("how each version of 2.x says that a helper has ended", async () => {
  const o = two();
  const stop = { finish: "stop", time: { created: T0, completed: T0 + 1000 } };
  const kid = (id, x, rows) => { o.add(id, "ses_main", id, 1, x); for (const [type, s, data] of rows) o.row(id, type, s, data); return id; };
  const want = {};
  const is = (state, id, x, rows) => { want[kid(id, x, rows)] = state; };
  // 2.0: the time it ended and how, and no idle row. A prompt after that, and it goes on.
  is("done", "ses_a", { idle: 9, outcome: "succeeded" }, [["user", 2, {}], ["assistant", 3, stop]]);
  is("failed", "ses_b", { idle: 9, outcome: "failed" }, [["user", 2, {}], ["assistant", 3, stop]]);
  is("stopped", "ses_c", { idle: 9, outcome: "interrupted" }, [["user", 2, {}]]);
  is("open", "ses_d", { idle: 9, outcome: "succeeded" }, [["user", 2, {}], ["assistant", 3, stop], ["user", 10, {}]]);
  is("open", "ses_m", { idle: 9, outcome: "succeeded" }, [["user", 2, {}], ["synthetic", 10, {}]]);
  is("open", "ses_n", { idle: 9, outcome: "succeeded" }, [["user", 2, {}], ["assistant", 10, stop]]);
  // Copied from 1.x: neither the times nor an idle row.
  is("done", "ses_e", {}, [["user", 2, {}], ["assistant", 3, stop]]);
  is("open", "ses_f", {}, [["user", 2, {}], ["assistant", 3, { finish: "tool-calls" }]]);
  is("stopped", "ses_g", {}, [["user", 2, {}], ["assistant", 3, { error: { type: "aborted" } }]]);
  is("failed", "ses_h", {}, [["user", 2, {}], ["assistant", 3, { error: { type: "provider" } }]]);
  is("open", "ses_i", {}, [["assistant", 3, stop], ["user", 4, {}]]);
  // From 2.2.2: at its first run, and started again.
  is("open", "ses_j", { busy: 1 }, [["user", 2, {}], ["assistant", 3, stop]]);
  is("open", "ses_k", { busy: 10, idle: 9, outcome: "succeeded" }, [["assistant", 3, stop]]);
  // One a person archived is still the session's.
  is("done", "ses_l", { busy: 1, idle: 9, outcome: "succeeded" }, []);
  o.db.run("update session_v2 set time_archived = 1 where id = 'ses_l'");
  expect(Object.fromEntries((await ask(o.path)).agents.map((a) => [a.id, a.state]).sort())).toEqual(want);
  o.db.close();
});

test("a helper that failed says why, in 2.x and in 1.x, and one that was stopped says what it did", async () => {
  const o = two();
  o.add("ses_a", "ses_main", "Break", 1, { updated: 9, busy: 1, idle: 9, outcome: "failed" });
  o.says("ses_a", 2, [text("Starting.")], { error: { type: "provider", message: "The key is not valid.\nLook at it." } });
  o.add("ses_b", "ses_main", "Break later", 1, { updated: 8, busy: 1, idle: 8, outcome: "failed" });
  o.says("ses_b", 2, [text("Starting.")]);
  o.row("ses_b", "idle", 8, { outcome: "failed", error: { message: "The process ended." } });
  o.add("ses_c", "ses_main", "Stop", 1, { updated: 7, busy: 1, idle: 7, outcome: "interrupted" });
  o.says("ses_c", 2, [text("On it.")], { error: { type: "aborted", message: "aborted" } });
  o.add("ses_d", "ses_main", "Break in silence", 1, { updated: 6, busy: 1, idle: 6, outcome: "failed" });
  o.says("ses_d", 2, [text("Last words.")]);
  expect((await ask(o.path)).agents.map((a) => a.last.text)).toEqual(["The key is not valid.", "The process ended.", "On it.", "Last words."]);
  o.db.close();
});

test("a row that is not JSON is passed over, and a title that begins like a new session's is a title", async () => {
  const o = two();
  o.add("ses_a", "ses_main", "New session cookie rules", 1, { updated: 9 });
  o.says("ses_a", 2, [text("Here.")], { finish: "stop" });
  const id = o.row("ses_a", "assistant", 3);
  o.db.run("update session_message set data = '{broken' where id = ?", [id]);
  o.db.run("insert into session_part values (?, 'ses_a', 5, 'text', '{broken')", [id]);
  o.db.run("update session_v2 set model = 'glm' where id = 'ses_a'");
  o.add("ses_b", "ses_main", "Not begun", 1);
  o.db.run("update session_v2 set model = 'glm' where id = 'ses_b'");
  expect((await ask(o.path)).agents.map((a) => [a.name, a.state, a.model, a.last?.text])).toEqual([["New session cookie rules", "done", "glm-5.3", "Here."], ["Not begun", "open", null, undefined]]);
  o.db.close();
});

test("a look at the database that fails is an error, whichever it is, and no answer", () => {
  const o = two();
  o.add("ses_a", "ses_main", "Break", 1, { busy: 1, idle: 9, outcome: "failed" });
  o.db.close();
  const script = join(import.meta.dir, "../mods/agent-threads/core/opencode.sh");
  const real = execFileSync("sh", ["-c", "command -v sqlite3"], { encoding: "utf8" }).trim();
  const bin = mkdtempSync(join(dir, "bin-"));
  const go = (fails) => {
    writeFileSync(join(bin, "sqlite3"), `#!/bin/sh\ncase "$*" in *${fails}*) echo "database is locked" >&2; exit 5 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    return spawnSync("sh", [script, "agents", o.path, "ses_main"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  };
  const good = go("nothing-like-this");
  expect([good.status, good.stdout.includes('"state":"failed"')]).toEqual([0, true]);
  for (const look of ["sqlite_master", "pragma_table_info", "recursive"]) {
    const r = go(look);
    expect([look, r.status === 0, r.stdout]).toEqual([look, false, ""]);
  }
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
  msg("ses_d", 2, reply({ error: { name: "APIError", data: { message: "Too many requests" } } }));
  add("ses_e", "ses_main", "Written to again", 5);
  msg("ses_e", 2, reply());
  msg("ses_e", 3, { role: "user" }, [text("Once more")]);
  add("ses_f", "ses_main", "Not begun", 4);
  msg("ses_main", 0, { role: "user" }, [text("Round it")]);
  expect([await from(path, "ses_main"), await from(path, "ses_a")]).toEqual([[["Round it", "you", null]], [["Find them", "peer", "main"]]]);
  expect(await from(path, "ses_e")).toEqual([["Once more", "peer", "main"]]);
  msg("ses_e", 4, { role: "user" }, [text("Mine")]);
  expect(await from(path, "ses_e")).toEqual([["Once more", "peer", "main"], ["Mine", "you", null]]);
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
  expect(r.agents[3].last.text).toBe("Too many requests");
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
