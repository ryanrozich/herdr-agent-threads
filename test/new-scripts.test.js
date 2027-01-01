// bun test: a machine of the window over an update of the mod (newscripts.js). What the window knows of it
// lives on, so its panes show their sessions at once; it is asked beside that, and the new scripts are used
// there as soon as they are in place, not ten minutes later.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, fakeMachine, fixture, H, makeCx, modDir, setup, unsliced } from "./render-harness.js";
import { sleep } from "./local-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();
const realNow = Date.now;
const T = "m1/t4";
let fake = null;
let shown = [];
const ticks = new Map();
// A pane's 1 s timer.
const tick = (v) => { const cx = ticks.get(v); for (const e of cx.everies) if (e.ms === 1000) e.fn(cx); };
afterEach(() => { Date.now = realNow; for (const v of shown) v.close(); shown = []; fake?.close(); fake = null; });
const later = (ms) => { const more = Date.now() + ms - realNow(); Date.now = () => realNow() + more; };
async function until(f) {
  for (const end = realNow() + 20000; realNow() < end; await sleep(10)) if (f()) return true;
  return false;
}

// Machine m1 with a session of three turns. on.hello, once set, answers in place of its server's hello.
function there() {
  const [id, cwd, pid] = ["00000000-0000-4000-8000-000000000029", "/w/shop", 99999995];
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(cwd));
  for (const d of [dir, join(m.root, ".claude/sessions")]) mkdirSync(d, { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${id}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd }));
  fake = fakeServers();
  const serve = fake.hook("m1");
  const on = { hello: null, root: m.root, serve: (req) => serve("m1", { v: 1, id: "h", ...req }) };
  H.rpcHook = (...a) => (on.hello && a[1]?.op === "hello" ? on.hello(a[1]) : serve(...a));
  H.state = {
    terminals: [{ address: T, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: T, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: T, debug: true }, shared: { "threads.byTerminal": { [T]: { pane: "p0" } } },
  };
  H.hcBy = { [T]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd }, cwd }) };
  return on;
}
// The mod evaluated again, as Herdr does after an update; with changed, one of its scripts is another text
// (which gives no answer on a machine whose home has the file "silent").
async function build(changed = "") {
  const script = join(app, "mods/agent-threads/core/remote.sh");
  if (changed) H.recordFiles[script] = `${readFileSync(join(modDir, "core/remote.sh"), "utf8")}`.replace("\n", `\n[ -e "$HOME/silent" ] && exit 9 # version ${changed}\n`);
  const dir = join(mkdtempSync(join(tmpdir(), "threads-new-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  return (await import(join(dir, "main.js"))).default;
}
async function open(Build) {
  const v = unsliced(new Build());
  shown.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  ticks.set(v, cx);
  v.init(H.state.props, cx);
  expect(await until(() => v.current()?.loaded && v.current().turns.length === 3 && !v.reading)).toBe(true);
  return v;
}
const since = (at) => H.log.slice(at).filter((e) => e[0] === "exec-on");
const folder = () => windowState().machines.get("m1").m.dir;
const hellos = (at) => since(at).filter((e) => e[4] === "remote.sh" || e.includes("hello")).length;

test("after an update with other scripts a pane shows its session before its machine has answered, and uses the new ones once it has", async () => {
  const on = there();
  await open(await build());
  const old = folder();
  let answer;
  const held = new Promise((r) => { answer = r; });
  let asked = 0;
  on.hello = async (req) => { asked++; await held; return on.serve(req); };
  await open(await build("B"));
  expect(folder()).toBe(old);
  expect(await until(() => asked > 0)).toBe(true);
  expect(folder()).toBe(old);
  answer();
  expect(await until(() => folder() !== old)).toBe(true);
  const at = H.log.length;
  await open(await build("B"));
  const ran = since(at).map((e) => /\/core-([0-9a-f]+)\//.exec(String(e[3]))?.[0]).filter(Boolean);
  expect(ran.length).toBeGreaterThan(0);
  expect(ran.every((d) => folder().endsWith(d.slice(0, -1)))).toBe(true);
}, 60000);

test("after an update with the same scripts the machine is not asked", async () => {
  there();
  await open(await build());
  const [old, at] = [folder(), H.log.length];
  await open(await build());
  await until(() => windowState().machines.get("m1").due === undefined);
  expect([folder(), windowState().machines.get("m1").due, hellos(at)]).toEqual([old, undefined, 0]);
}, 60000);

test("a machine that gave no answer is asked again half a minute later, and read with the old scripts until then", async () => {
  const { root } = there();
  await open(await build());
  const [old, was] = [folder(), windowState().machines.get("m1")];
  writeFileSync(join(root, "silent"), "");
  const Build = await build("B");
  await open(Build);
  expect(await until(() => was.due > 0)).toBe(true);
  rmSync(join(root, "silent"));
  const at = H.log.length;
  await open(Build);
  expect([folder(), hellos(at)]).toEqual([old, 0]);
  // A second time in a row it waits twice as long.
  writeFileSync(join(root, "silent"), "");
  later(31000);
  await open(Build);
  expect(await until(() => was.due > Date.now() + 45000)).toBe(true);
  rmSync(join(root, "silent"));
  later(61000);
  await open(Build);
  expect(await until(() => folder() !== old)).toBe(true);
}, 60000);

test("a machine that cannot take the new scripts is read with the old ones, and not asked at every call", async () => {
  const { root } = there();
  await open(await build());
  const [old, was] = [folder(), windowState().machines.get("m1")];
  chmodSync(join(root, ".cache/agent-threads"), 0o500);
  const Build = await build("B");
  await open(Build);
  expect(await until(() => was.due === undefined)).toBe(true);
  const at = H.log.length;
  await open(Build);
  chmodSync(join(root, ".cache/agent-threads"), 0o700);
  expect([folder(), hellos(at)]).toEqual([old, 0]);
}, 60000);

test("panes that open at once ask the machine once, and one that closes with the question leaves it to the next", async () => {
  const on = there();
  await open(await build());
  const old = folder();
  let asked = 0;
  on.hello = (req) => { asked++; return asked === 1 ? new Promise(() => {}) : on.serve(req); };
  const Build = await build("B");
  const three = await Promise.all([open(Build), open(Build), open(Build)]);
  expect(await until(() => asked > 0)).toBe(true);
  await sleep(300);
  expect([asked, folder()]).toEqual([1, old]);
  for (const v of three) v.close();
  await open(Build);
  expect(await until(() => folder() !== old)).toBe(true);
}, 60000);

test("a question lost with its pane does not hold back the answer to the one asked after it", async () => {
  const on = there();
  await open(await build());
  const old = folder();
  let answer;
  const held = new Promise((r) => { answer = r; });
  let asked = 0;
  on.hello = async (req) => { if (++asked === 1) await new Promise(() => {}); await held; return on.serve(req); };
  const Build = await build("B");
  const two = [await open(Build), await open(Build)];
  expect(await until(() => asked === 1)).toBe(true);
  const { owner } = windowState().asks.by.get("machine m1");
  const [asks, shares] = two[0].mem === owner ? two : two.toReversed();
  asks.close();
  await open(Build);
  expect(await until(() => asked === 2)).toBe(true);
  // The pane that shared the first question gets its lost answer.
  tick(shares);
  const was = windowState().machines.get("m1");
  expect(await until(() => was.due > 0)).toBe(true);
  answer();
  expect(await until(() => folder() !== old)).toBe(true);
}, 60000);

test("after two updates close together, a late answer to the first one's question does not put its scripts in use", async () => {
  const on = there();
  await open(await build());
  const old = folder();
  let answer;
  const held = new Promise((r) => { answer = r; });
  let first = null;
  on.hello = async (req) => { first ??= req.hash; if (req.hash === first) await held; return on.serve(req); };
  await open(await build("B"));
  expect(await until(() => first)).toBe(true);
  const Build = await build("C");
  answer();
  await sleep(500);
  expect(folder()).toBe(old);
  await open(Build);
  expect(await until(() => folder() !== old)).toBe(true);
  expect(folder().endsWith(first)).toBe(false);
}, 60000);

test("a machine forgotten while it is asked keeps what the next look found", async () => {
  const on = there();
  await open(await build());
  const old = folder();
  let answer;
  const held = new Promise((r) => { answer = r; });
  let asked = 0;
  on.hello = async (req) => { if (++asked === 1) await held; return on.serve(req); };
  const Build = await build("B");
  await open(Build);
  expect(await until(() => asked === 1)).toBe(true);
  // As a call that could not run there does (main.js forgetMachine).
  const was = windowState().machines.get("m1");
  windowState().machines.delete("m1");
  windowState().asks.by.delete("machine m1");
  await open(Build);
  const now = windowState().machines.get("m1");
  expect(await until(() => now.m)).toBe(true);
  const { m } = now;
  answer();
  await sleep(500);
  expect([windowState().machines.get("m1") === now, now.m === m, was.m.dir]).toEqual([true, true, old]);
}, 60000);

test("a machine whose new server does not run is read through the old one, and asked again half a minute later", async () => {
  const on = there();
  await open(await build());
  const [old, was] = [folder(), windowState().machines.get("m1")];
  expect(was.m.server).toBe(true);
  on.hello = (req) => (old.endsWith(req.hash) ? on.serve(req) : { code: 5, stdout: "", stderr: "no node\n" });
  const Build = await build("B");
  await open(Build);
  expect(await until(() => was.due > 0)).toBe(true);
  expect([folder(), was.m.server]).toEqual([old, true]);
  on.hello = null;
  windowState().noPack = true;
  later(31000);
  await open(Build);
  expect(await until(() => folder() !== old)).toBe(true);
  expect([was.m.server, windowState().noPack]).toEqual([true, undefined]);
}, 60000);
