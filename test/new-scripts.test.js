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
  const on = { hello: null, root: m.root };
  H.rpcHook = (...a) => (on.hello && a[1]?.op === "hello" ? on.hello() : serve(...a));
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
async function build(changed = false) {
  const script = join(app, "mods/agent-threads/core/remote.sh");
  if (changed) H.recordFiles[script] = `${readFileSync(join(modDir, "core/remote.sh"), "utf8")}`.replace("\n", '\n[ -e "$HOME/silent" ] && exit 9\n');
  const dir = join(mkdtempSync(join(tmpdir(), "threads-new-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  return (await import(join(dir, "main.js"))).default;
}
async function open(Build) {
  const v = unsliced(new Build());
  shown.push(v);
  v.waitMs = 1000;
  v.init(H.state.props, makeCx());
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
  on.hello = async () => { asked++; await held; on.hello = null; return H.rpcHook("m1", { v: 1, id: "h", op: "hello" }); };
  await open(await build(true));
  expect(folder()).toBe(old);
  expect(await until(() => asked > 0)).toBe(true);
  expect(folder()).toBe(old);
  answer();
  expect(await until(() => folder() !== old)).toBe(true);
  const at = H.log.length;
  await open(await build(true));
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
  const Build = await build(true);
  await open(Build);
  expect(await until(() => was.due > 0)).toBe(true);
  rmSync(join(root, "silent"));
  const at = H.log.length;
  await open(Build);
  expect([folder(), hellos(at)]).toEqual([old, 0]);
  later(31000);
  await open(Build);
  expect(await until(() => folder() !== old)).toBe(true);
}, 60000);

test("a machine that cannot take the new scripts is read with the old ones, and not asked at every call", async () => {
  const { root } = there();
  await open(await build());
  const [old, was] = [folder(), windowState().machines.get("m1")];
  chmodSync(join(root, ".cache/agent-threads"), 0o500);
  const Build = await build(true);
  await open(Build);
  expect(await until(() => was.due === undefined)).toBe(true);
  const at = H.log.length;
  await open(Build);
  chmodSync(join(root, ".cache/agent-threads"), 0o700);
  expect([folder(), hellos(at)]).toEqual([old, 0]);
}, 60000);
