// The age of the terminal's program in the pane's question about agents (agentsview.js agentsAge,
// docs/protocol.md age): with it the server tells a helper at work from one that was cut off when
// an earlier program ended. The session is on another machine, whose server is test/server-route.js's.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { etimeMs } from "../mods/agent-threads/harness.js";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { slug } from "../mods/agent-threads/session.js";
import { newWindow } from "./local-harness.js";
import { fakeMachine, fixture, H, makeCx, setup, Threads, unsliced } from "./render-harness.js";
import { procTools } from "./proc-tools.js";
import { fakeServers } from "./server-route.js";

setup();

const LOCATE = join(import.meta.dir, "../mods/agent-threads/locate.sh");
const ID = "00000000-0000-4000-8000-000000000624";
const CWD = "/w/shop";
// A program that is there, so that its age can be asked for: this one.
const PID = process.pid;
const reply = (state) => ({ count: 1, now: Date.now(), more: 0, runs: [], states: { open: 0, done: 0, failed: 0, stopped: 0, [state]: 1 }, agents: [{ id: "a1", name: "Map the checkout", kind: "subagent", state, at: 900, last: { kind: "text", name: null, text: "Mapped." } }] });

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
// path: that machine's PATH. on.reply: what its server says.
async function pane(caps = {}, argv = ["claude"], files = () => {}, path = undefined) {
  // Not the machine as the test before left it.
  newWindow();
  const m = fakeMachine("m1", { path });
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  files(m.root);
  const fake = fakeServers();
  const hook = fake.hook("m1");
  const asked = [];
  const on = { reply: () => reply("open") };
  H.rpcHook = async (at, req) => {
    // What the server can do, as the real one says it.
    if (req?.op === "hello") { const r = await hook(at, req); if (r?.ok) { const all = capabilities(); r.ok.capabilities = { ...all, agents: { ...all.agents, ...caps } }; } return r; }
    if (req?.op !== "agents") return hook(at, req);
    asked.push(req);
    return { id: req.id, v: req.v, ok: on.reply(req) };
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
  return { v, cx, on, asked, next, ps: () => H.log.filter((x) => x[0] === "exec-on" && x.includes("age") && x.some((y) => String(y).endsWith("/locate.sh"))).length };
}

test("the question says how long the terminal's program has run, which is not asked for each time", async () => {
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
  // Another program in the terminal: asked for again. Where none is there, there is no age.
  v.res = { ...v.res, pid: 1 };
  expect((await next()).age).toBeGreaterThan(later);
  expect(ps() - n).toBe(2);
  v.res = { ...v.res, pid: 99999993, root: "/w" };
  expect("age" in await next()).toBe(false);
});

test("another program in the terminal is a reason to ask at once, and only once", async () => {
  const { v, cx, asked, next } = await pane();
  await next();
  const n = asked.length;
  v.agentsTick(cx);
  await new Promise((r) => setTimeout(r, 200));
  expect(asked.length).toBe(n);
  v.res = { ...v.res, pid: 1 };
  v.agentsTick(cx);
  expect(await waitFor(() => asked.length > n && !v.agv.busy)).toBe(true);
  v.agentsTick(cx);
  await new Promise((r) => setTimeout(r, 200));
  // Once as it was known before, and once with the new program's age.
  expect(asked.slice(n).map((x) => "age" in x)).toEqual([false, true]);
});

test("the age is looked up only when an agent or a run seems to be at work", async () => {
  const { on, next, ps } = await pane();
  const n = ps();
  on.reply = () => reply("done");
  expect("age" in await next()).toBe(false);
  expect(ps() - n).toBe(0);
  on.reply = (req) => ({ ...reply("done"), runs: [{ run: "wf_1", name: "Review", state: "open", count: 1, states: { open: 0, done: 1, failed: 0, stopped: 0 }, started: 1, at: 2 }], ...(req.age == null ? {} : { count: 2 }) });
  expect((await next()).age).toBeGreaterThan(0);
  expect(ps() - n).toBe(1);
});

test("a slow lookup does not hold back the list", async () => {
  const bin = mkdtempSync(join(tmpdir(), "threads-age-"));
  const gate = join(bin, "go");
  writeFileSync(join(bin, "ps"), `#!/bin/sh\nn=0; while [ ! -e '${gate}' ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done\nexec '${Bun.which("ps")}' "$@"\n`, { mode: 0o755 });
  const { v, cx, on, asked } = await pane({}, ["claude"], () => { writeFileSync(gate, ""); }, `${bin}:${process.env.PATH}`);
  unlinkSync(gate);
  on.reply = (req) => reply(req.age == null ? "open" : "stopped");
  v.agv = null;
  const n = asked.length;
  v.agentsTick(cx);
  expect(await waitFor(() => v.agv?.all)).toBe(true);
  expect([v.agv.all.agents[0].state, Boolean(v.agv.busy)]).toEqual(["open", true]);
  writeFileSync(gate, "");
  expect(await waitFor(() => !v.agv.busy)).toBe(true);
  expect([v.agv.all.agents[0].state, asked.length - n]).toEqual(["stopped", 2]);
});

test("answers that take seconds make the pane ask once each time, with the age as it is then", async () => {
  const { v, cx, on, asked, next } = await pane();
  await next();
  const real = Date.now;
  let more = 0;
  Date.now = () => real() + more;
  try {
    on.reply = () => { more += 6000; return reply("open"); };
    const n = asked.length;
    await next();
    await next();
    expect(asked.length - n).toBe(2);
    // Nor twice where no age is known, however long that stays so.
    const { began } = v.agv;
    v.agv.began = null;
    await next();
    expect(asked.length - n).toBe(3);
    v.agv.began = began;
    // The run's question goes out after the list's answer.
    v.agentsToggle(cx);
    v.agentsRun("wf_1", cx);
    expect(await waitFor(() => asked.some((x) => x.run) && !v.agv.busy)).toBe(true);
    const i = asked.findIndex((x) => x.run);
    expect(asked[i].age - asked[i - 1].age).toBeGreaterThan(5900);
  } finally { Date.now = real; }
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

test("of two programs on one session the older one counts", async () => {
  const { v, next } = await pane();
  // Process 1 is older than any. First it is on a session of its own, then on this one.
  const file = join(v.res.root, "sessions/1.json");
  writeFileSync(file, JSON.stringify({ pid: 1, sessionId: ID.replace("624", "625"), cwd: CWD }));
  expect(Math.abs((await next()).age - process.uptime() * 1000)).toBeLessThan(5000);
  writeFileSync(file, JSON.stringify({ pid: 1, sessionId: ID, cwd: CWD }));
  v.agv.aged -= 300000;
  expect((await next()).age).toBeGreaterThan(process.uptime() * 1000 + 5000);
});

test("a slow answer makes the program no younger, and one that fails leaves the machine as it was", async () => {
  const { v } = await pane();
  const s = v.current();
  const real = Date.now;
  let gone = 0;
  Date.now = () => real() + gone;
  try {
    const a = {};
    const asked = v.agentsAge(s, a);
    // The answer comes 20 s later.
    gone = 20000;
    expect(await asked).toBeGreaterThan(process.uptime() * 1000 + 15000);
  } finally { Date.now = real; }
  // The link drops for one question: the machine is not greeted anew after it.
  const m = H.machines.m1;
  const n = H.log.length;
  delete H.machines.m1;
  try { expect(await v.agentsAge(s, {})).toBe(null); } finally { H.machines.m1 = m; }
  expect(await v.agentsAge(s, {})).toBeGreaterThan(0);
  expect(H.log.slice(n).filter((x) => x[0] === "exec-on" && x.includes("hello"))).toEqual([]);
  // What was known stays known when a later one fails.
  const a = {};
  await v.agentsAge(s, a);
  a.aged -= 300000;
  delete H.machines.m1;
  try { expect(await v.agentsAge(s, a)).toBeGreaterThan(0); } finally { H.machines.m1 = m; }
});

const spawned = [];
afterEach(() => { for (const p of spawned.splice(0)) p.kill(); tools = null; });
let tools = null;
const etime = async (...args) => { const p = Bun.spawn(["sh", LOCATE, "age", ...args.map(String)], { env: { ...process.env, PATH: tools?.path ?? process.env.PATH }, stdout: "pipe", stderr: "ignore" }); const out = await new Response(p.stdout).text(); return (await p.exited) === 0 ? etimeMs(out) : null; };

test("of the other agents: Codex by who has the session's file open, OpenCode unless another runs", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "threads-age-")));
  const file = join(dir, `rollout-2026-12-31T10-00-00-${ID}.jsonl`);
  writeFileSync(file, "");
  tools = procTools();
  expect(await etime("codex", PID, file)).toBe(null);
  const fd = openSync(file, "a");
  tools.add(PID, { files: [file] });
  try { expect(Math.abs(await etime("codex", PID, file) - process.uptime() * 1000)).toBeLessThan(5000); } finally { closeSync(fd); }
  tools = procTools();
  // An older program has it open too, and then only that one.
  // A shell under its name: some sleep programs run under none but their own.
  symlinkSync(Bun.which("sh"), join(dir, "codex"));
  const older = Bun.spawn(["sh", "-c", 'exec 3>>"$1"; exec "$2" -c "read x"', "sh", file, join(dir, "codex")], { stdin: "pipe" });
  spawned.push(older);
  tools.add(older, { name: "codex", files: [file] });
  await new Promise((r) => setTimeout(r, 3000));
  const own = Bun.spawn(["sh", "-c", 'exec 3>>"$1"; exec sleep 60', "sh", file]);
  spawned.push(own);
  tools.add(own, { name: "sleep", files: [file] });
  await waitFor(() => Bun.spawnSync(["ps", "-o", "comm=", "-p", String(own.pid)]).stdout.toString().includes("sleep"));
  expect(await etime("codex", own.pid, file)).toBeGreaterThan(2000);
  symlinkSync(Bun.which("sh"), join(dir, "opencode"));
  const other = Bun.spawn([join(dir, "opencode"), "-c", "read x"], { cwd: dir, stdin: "pipe" });
  spawned.push(other);
  tools.add(other, { name: "opencode" });
  await waitFor(() => Bun.spawnSync(["ps", "-o", "comm=", "-p", String(other.pid)]).stdout.toString().includes("opencode"));
  // It is a child of this process, so it is asked for one that is not its parent.
  expect(await etime("opencode", 1)).toBe(null);
  // Its own process and its child are no other one.
  writeFileSync(join(dir, "pgrep"), `#!/bin/sh\nprintf '%s\\n' ${PID} ${other.pid}\n`, { mode: 0o755 });
  const alone = (pid) => Bun.spawnSync(["sh", LOCATE, "age", "opencode", `${pid}`], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }).exitCode;
  expect([alone(PID), alone(other.pid)]).toEqual([0, 1]);
  for (const bad of [["claude", PID, dir, ""], ["claude", PID, dir, "a.*"], ["claude", "1 2", dir, ID], ["pi", PID, dir]]) expect(await etime(...bad)).toBe(null);
});

test("a launcher's program is the one that has the file open, and one that ended counts no more", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "threads-age-")));
  const file = join(dir, `rollout-2026-12-31T10-00-00-${ID}.jsonl`);
  writeFileSync(file, "");
  tools = procTools();
  // The launcher starts the program, says its number and waits for it.
  const launcher = Bun.spawn(["sh", "-c", '(exec 3>>"$1"; exec sleep 60) & echo $!; wait', "sh", file], { stdout: "pipe" });
  spawned.push(launcher);
  const first = async (p) => Number(new TextDecoder().decode((await p.stdout.getReader().read()).value).trim());
  const child = await first(launcher);
  spawned.push({ kill: () => process.kill(child) });
  tools.add(launcher, { name: "sh" });
  tools.add(child, { parent: launcher.pid, name: "sleep", files: [file] });
  await waitFor(() => Bun.spawnSync(["ps", "-o", "comm=", "-p", String(child)]).stdout.toString().includes("sleep"));
  expect(await etime("codex", launcher.pid, file)).toBeGreaterThanOrEqual(0);
  // A record names a program that ended, whose parent never asks what became of it.
  const parent = Bun.spawn(["sh", "-c", "sleep 0 & echo $!; exec sleep 60"], { stdout: "pipe" });
  spawned.push(parent);
  const ended = await first(parent);
  expect(await waitFor(() => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(ended)]).stdout.toString().startsWith("Z"))).toBe(true);
  mkdirSync(join(dir, "sessions"));
  writeFileSync(join(dir, `sessions/${ended}.json`), JSON.stringify({ pid: ended, sessionId: ID }));
  expect(await etime("claude", 99999993, dir, ID)).toBe(null);
  expect(await etime("claude", PID, dir, ID)).toBeGreaterThanOrEqual(0);
});

test("where it cannot be told whether another OpenCode runs, there is no age", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-age-"));
  const age = (code) => {
    writeFileSync(join(dir, "pgrep"), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
    return Bun.spawnSync(["sh", LOCATE, "age", "opencode", `${PID}`], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }).exitCode;
  };
  expect([1, 2, 3, 127].map(age)).toEqual([0, 1, 1, 1]);
});

test("a slow lookup of the age puts off no question, and the count keeps up with an open list", async () => {
  const { v, cx, on, asked } = await pane();
  const real = Date.now;
  let more = 0;
  Date.now = () => real() + more;
  try {
    const { agentsAge } = v;
    v.agentsAge = async function (s, a, look) { if (look) more += 20000; return agentsAge.call(this, s, a, look); };
    on.reply = () => { more += 100; return reply("open"); };
    v.agv = null;
    v.agentsTick(cx);
    expect(await waitFor(() => v.agv?.all && !v.agv.busy)).toBe(true);
    expect(v.agv.took).toBeGreaterThanOrEqual(200);
    expect(v.agv.took).toBeLessThan(15000);
    // Nobody is at work, and the last answer is 3 s old: the next one can wait, but not with the list open.
    on.reply = () => reply("done");
    v.agv.at = 0;
    v.agentsTick(cx);
    expect(await waitFor(() => v.agv.all.states.done && !v.agv.busy)).toBe(true);
    v.agv.took = 0;
    more += 3000;
    const n = asked.length;
    v.agentsTick(cx);
    expect([asked.length - n, v.agv.busy]).toEqual([0, 0]);
    v.agentsSet({ at: Date.now(), own: false });
    v.agentsTick(cx);
    expect(v.agv.busy).toBeGreaterThan(0);
    expect(await waitFor(() => !v.agv.busy)).toBe(true);
    // One that fails after a long time is not asked again at once.
    on.reply = () => { more += 12000; throw Object.assign(new Error("no"), { code: "failed" }); };
    v.agv.at = 0;
    v.agentsTick(cx);
    expect(await waitFor(() => v.agv.err && !v.agv.busy)).toBe(true);
    expect(v.agv.took).toBeGreaterThanOrEqual(12000);
  } finally { Date.now = real; v.agentsSet(null); }
});

test("the longest of the times is taken, whatever form ps gives it in", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-age-"));
  const longest = (...times) => {
    writeFileSync(join(dir, "ps"), `#!/bin/sh\nprintf '%s\\n' ${times.map((t) => `'  ${t}'`).join(" ")}\n`, { mode: 0o755 });
    return Bun.spawnSync(["sh", LOCATE, "age", "claude", "7", "/w/none", ID], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }).stdout.toString().trim();
  };
  expect(longest("05:00", "23:59:59", "59:59")).toBe("23:59:59");
  expect(longest("23:59:59", "1-00:00:01", "05:00")).toBe("1-00:00:01");
  expect(longest("3-01:00:00", "2-23:00:00")).toBe("3-01:00:00");
  expect(longest("2-23:00:00", "3-01:00:00")).toBe("3-01:00:00");
  expect(longest("59:58", "01:00:00")).toBe("01:00:00");
});

test("the pane asks for each by what it is on, and not where it only shows what another process runs, or guesses", async () => {
  const { v } = await pane();
  const { on, file } = v.current();
  const asked = async (path, res) => {
    const n = H.log.length;
    await v.agentsAge.call(Object.assign(Object.create(v), { agentIn: null, res: { pid: PID, file: path, cwd: CWD, ...res } }), { on, file: path }, {});
    const x = H.log.slice(n).find((y) => y[0] === "exec-on" && y.includes("age"));
    return x ? x.slice(x.indexOf("age") + 1) : null;
  };
  const codex = file.replace(".claude/projects", ".codex/sessions/2026/12/31").replace(/[^/]*$/, `rollout-2026-12-31T10-00-00-${ID}.jsonl`);
  expect(await asked(codex, { via: "open file" })).toEqual(["codex", `${PID}`, codex]);
  expect(await asked(codex, { via: "daemon" })).toBe(null);
  expect(await asked(codex, { via: "argv" })).toBe(null);
  const open = "/w/opencode.db#ses_1";
  expect(await asked(open, { via: "folder" })).toEqual(["opencode", `${PID}`]);
  expect(await asked(open, { via: "folder", attached: true })).toBe(null);
  expect(await asked(open, { via: "folder", guess: true })).toBe(null);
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
  // As if no other opencode ran on this computer.
  const bin = mkdtempSync(join(tmpdir(), "threads-age-"));
  writeFileSync(join(bin, "pgrep"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const path = `${bin}:${process.env.PATH}`;
  const own = await pane({}, ["opencode"], opencode, path);
  expect((await own.next()).age).toBeGreaterThan(0);
  const attached = await pane({}, ["opencode", "attach", "http://127.0.0.1:4096", "--dir", CWD], opencode, path);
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
