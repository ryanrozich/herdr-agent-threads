// The age of the terminal's program in the pane's question about agents (agentsview.js agentsAge,
// docs/protocol.md age): with it the server tells a helper at work from one that was cut off when
// an earlier program ended. The session is on another machine, whose server is test/server-route.js's.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { slug } from "../mods/agent-threads/session.js";
import { newWindow } from "./local-harness.js";
import { fakeMachine, fixture, H, makeCx, setup, Threads, unsliced } from "./render-harness.js";
import { fakeServers } from "./server-route.js";

setup();

const ID = "00000000-0000-4000-8000-000000000624";
const CWD = "/w/shop";
// A program that is there, so that its age can be asked for: this one.
const PID = process.pid;
const list = { count: 1, now: 1000, more: 0, runs: [], agents: [{ id: "a1", name: "Map the checkout", kind: "subagent", state: "done", at: 900, last: "Mapped." }] };

let made = [];
// Where opencode.sh looks before the home.
const DATA = process.env.XDG_DATA_HOME;
afterEach(() => {
  for (const x of made) x.close();
  made = [];
  if (DATA == null) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = DATA;
});
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// A pane on a session of machine m1. caps: what m1's server can do about agents.
// argv: of the program in the terminal. files(root): what else is in that machine's home.
async function pane(caps = {}, argv = ["claude"], files = () => {}) {
  // Not the machine as the test before left it.
  newWindow();
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  files(m.root);
  const fake = fakeServers();
  const hook = fake.hook("m1");
  const asked = [];
  H.rpcHook = async (at, req) => {
    // What the server can do, as the real one says it.
    if (req?.op === "hello") { const r = await hook(at, req); if (r?.ok) { const all = capabilities(); r.ok.capabilities = { ...all, agents: { ...all.agents, ...caps } }; } return r; }
    if (req?.op !== "agents") return hook(at, req);
    asked.push(req);
    return { id: req.id, v: req.v, ok: { ...list, now: Date.now() } };
  };
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: argv[0] }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: argv[0] === "claude" ? { key: "claude", name: "Claude Code" } : { key: "opencode", name: "OpenCode" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: argv[0], argv, pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  made.push(v, fake);
  v.waitMs = 300;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.prefsLoaded && v.current()?.loaded && !v.reading);
  expect([v.current()?.srv, v.agentsIo(v.current()).caps?.agents?.rev > 0]).toEqual([true, true]);
  // Asks now, and gives the question.
  const next = async () => { const n = asked.length; if (v.agv) v.agv.at = 0; v.agentsTick(cx); expect(await waitFor(() => asked.length > n && !v.agv.busy)).toBe(true); return asked.at(-1); };
  return { v, cx, asked, next, ps: () => H.log.filter((x) => x[0] === "exec-on" && x.includes("etime")).length };
}

test("the question says how long the terminal's program has run, which is asked for once a program", async () => {
  const { v, next, ps } = await pane();
  const up = () => process.uptime() * 1000;
  const n = ps();
  const { age } = await next();
  expect(Number.isInteger(age)).toBe(true);
  expect(Math.abs(age - up())).toBeLessThan(5000);
  await new Promise((r) => setTimeout(r, 1200));
  const later = (await next()).age;
  expect(later - age).toBeGreaterThan(1000);
  expect(ps() - n).toBe(1);
  // Another program in the terminal: asked for again. One that is not there has no age.
  v.res = { ...v.res, pid: 1 };
  expect((await next()).age).toBeGreaterThan(later);
  v.res = { ...v.res, pid: 99999993 };
  expect("age" in await next()).toBe(false);
});

test("while one agent is open the age is that of its session's program", async () => {
  const { v, cx, next } = await pane();
  await next();
  v.agentsToggle(cx);
  v.agentOpen("a1", cx);
  expect(Boolean(v.agentIn)).toBe(true);
  expect(Math.abs((await next()).age - process.uptime() * 1000)).toBeLessThan(5000);
});

test("no age where the terminal only shows what another process runs, nor for a server that does not know the field", async () => {
  const { v, next } = await pane();
  const was = v.res;
  for (const res of [{ ...was, via: "attach" }, { ...was, via: "argv" }, { ...was, pid: null }, { ...was, file: "/w/other.jsonl" }]) {
    v.res = res;
    expect("age" in await next()).toBe(false);
  }
  v.res = was;
  expect("age" in await next()).toBe(true);
  const old = await pane({ rev: 3 });
  expect("age" in await old.next()).toBe(false);
});

test("of the other agents: Codex by the file its own process has open, OpenCode unless it is attached to a server", async () => {
  const { v } = await pane();
  const { on, file } = v.current();
  const age = (path, res) => v.agentsAge.call({ agentIn: null, res: { pid: PID, file: path, ...res } }, { on, file: path }, {});
  const codex = file.replace(".claude/projects", ".codex/sessions/2026/12/31").replace(/[^/]*$/, `rollout-2026-12-31T10-00-00-${ID}.jsonl`);
  expect(await age(codex, { via: "open file" })).toBeGreaterThan(0);
  expect(await age(codex, { via: "daemon" })).toBe(null);
  const open = "/w/opencode.db#ses_1";
  expect(await age(open, { via: "folder" })).toBeGreaterThan(0);
  expect(await age(open, { via: "folder", attached: true })).toBe(null);
});

// A session as OpenCode 1.x keeps it, which works in the terminal's own program.
const opencode = (root) => {
  const dir = join(root, ".local/share/opencode");
  mkdirSync(dir, { recursive: true });
  process.env.XDG_DATA_HOME = join(root, ".local/share");
  const db = new Database(join(dir, "opencode.db"));
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  const t = Date.now();
  db.run("insert into session values ('ses_main0001', null, ?, 'Cart', ?, ?, null)", [CWD, t, t]);
  db.run("insert into message values ('msg_1', 'ses_main0001', ?, ?)", [t, JSON.stringify({ role: "user", time: { created: t } })]);
  db.run("insert into part values ('prt_1', 'msg_1', 'ses_main0001', ?)", [JSON.stringify({ type: "text", text: "Add up the cart" })]);
  db.close();
};

test("a terminal with opencode in it has an age, one with opencode attach has none", async () => {
  const own = await pane({}, ["opencode"], opencode);
  expect((await own.next()).age).toBeGreaterThan(0);
  const attached = await pane({}, ["opencode", "attach", "http://127.0.0.1:4096", "--dir", CWD], opencode);
  expect("age" in await attached.next()).toBe(false);
});

test("the question about one workflow run says it too", async () => {
  const { v, cx, asked, next } = await pane();
  await next();
  v.agentsToggle(cx);
  v.agentsRun("wf_1", cx);
  await waitFor(() => asked.some((x) => x.run));
  expect(asked.find((x) => x.run).age).toBeGreaterThan(0);
});
