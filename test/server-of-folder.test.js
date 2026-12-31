// bun test: a machine's session server that is gone when the mod is updated. What the window knows of the
// machine lives on over the update, its folder of scripts with it (main.js machineOf). The server started
// again there runs from that folder, so it goes by that folder's hash, not by the new version's: under the
// new one's name it answered no hello of the new version, and held the name against the new server.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, fakeMachine, fixture, H, makeCx, modDir, setup, unsliced } from "./render-harness.js";
import { sleep } from "./local-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();
const T = "m1/t4";
let shown = [];
let m = null;
const servers = () => [...(m?.terms?.entries() ?? [])];
const ended = async () => { for (const [, c] of servers()) c.kill("SIGTERM"); return until(() => servers().length === 0); };
afterEach(async () => { for (const v of shown) v.close(); shown = []; await ended(); m = null; });
async function until(f, ms = 25000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return true;
  return false;
}

// Machine m1 with a session of three turns and a server of its own.
function there() {
  const [id, cwd, pid] = ["00000000-0000-4000-8000-000000000029", "/w/shop", 99999995];
  m = fakeMachine("m1", { server: true });
  const dir = join(m.root, ".claude/projects", slug(cwd));
  for (const d of [dir, join(m.root, ".claude/sessions")]) mkdirSync(d, { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${id}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd }));
  H.state = {
    terminals: [{ address: T, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: T, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: T, debug: true }, shared: { "threads.byTerminal": { [T]: { pane: "p0" } } },
  };
  H.hcBy = { [T]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd }, cwd }) };
}
// The mod evaluated again, as Herdr does after an update; changed: one of its scripts is another text.
async function build(changed) {
  if (changed) H.recordFiles[join(app, "mods/agent-threads/core/remote.sh")] = `${readFileSync(join(modDir, "core/remote.sh"), "utf8")}\n# another version\n`;
  const dir = join(mkdtempSync(join(tmpdir(), "threads-old-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  return (await import(join(dir, "main.js"))).default;
}
async function open(Build) {
  const v = unsliced(new Build());
  shown.push(v);
  v.waitMs = 1000;
  v.testCx = makeCx();
  v.init(H.state.props, v.testCx);
  expect(await until(() => v.current()?.loaded && v.current().turns.length === 3 && !v.reading)).toBe(true);
  return v;
}
const known = () => windowState().machines.get("m1");
// Whether a start is on this test's machine: a closed pane of the test before may still ask for one.
const ours = (args) => args.some((x) => String(x).startsWith(`${m.root}/`));
// The pane is closed and the server ends, unseen: what the pane still does about it, which Herdr ends with
// the pane, starts nothing and leaves no mark on what the window knows.
async function gone(v) {
  const { m: was } = known();
  const before = { ...was };
  v.close();
  H.rpcHook = () => new Promise(() => {});
  let refused = 0;
  H.hcRunHook = async (_on, args) => { if (ours(args)) refused++; return { code: 1, stdout: "", stderr: "refused\n" }; };
  expect(await ended()).toBe(true);
  // The request it had under way finds the server gone, some two seconds later, and asks for a new one.
  expect(await until(() => refused)).toBe(true);
  expect(await until(() => ![...windowState().asks.by.keys()].some((k) => k.startsWith("start ")))).toBe(true);
  H.hcRunHook = null;
  H.rpcHook = null;
  windowState().serverOffs?.clear();
  Object.assign(was, before);
}
const hashOf = (dir) => dir.split("/core-").at(-1);

// Each server started since goes by the hash of the folder it runs from.
function namedByFolder(at) {
  const starts = H.terminalStarts.slice(at).filter((s) => ours(s.argv));
  expect(starts.length).toBeGreaterThan(0);
  for (const s of starts) expect(s.name).toBe(`agent-threads-server-${hashOf(s.argv[1].split("/core/")[0]).slice(0, 8)}`);
}

test("a server started again from the old version's folder goes by that folder's name, and the new version's starts beside it", async () => {
  there();
  const one = await open(await build(false));
  const old = hashOf(known().m.dir);
  expect([servers().length, one.current().srv]).toEqual([1, true]);
  await gone(one);
  const at = H.terminalStarts.length;
  const Build = await build(true);
  const two = await open(Build);
  namedByFolder(at);
  expect(H.terminalStarts.slice(at).some((s) => ours(s.argv) && s.name.endsWith(old.slice(0, 8)))).toBe(true);
  expect(two.current().srv).toBe(true);
  // The ten minutes over, the new version's scripts and server are used.
  known().at = 0;
  await open(Build);
  // It shows the session the first one holds before the machine has answered.
  expect(await until(() => known().m)).toBe(true);
  expect([hashOf(known().m.dir) === old, known().m.server]).toEqual([false, true]);
}, 90000);

test("a server that gave no answer before the update is asked again, and started, from its own folder", async () => {
  there();
  const one = await open(await build(false));
  const { m: was } = known();
  await gone(one);
  // As a call it did not answer leaves it (rpcOn).
  Object.assign(was, { server: false, serverWhy: "no answer" });
  const at = H.terminalStarts.length;
  const Build = await build(true);
  const two = await open(Build);
  windowState().serverOffs?.clear();
  two.serverCheck(two.testCx);
  expect(await until(() => known().m?.server)).toBe(true);
  namedByFolder(at);
}, 90000);

test("while the old version's server starts, the new version's start is one of its own", async () => {
  there();
  const one = await open(await build(false));
  const old = hashOf(known().m.dir);
  await gone(one);
  const at = H.terminalStarts.length;
  // The old one's start takes until the new one's has been asked for.
  let go;
  const held = new Promise((r) => { go = r; });
  H.hcRunHook = async (_on, args) => { if (args.some((x) => x.includes(old))) await held; return null; };
  const Build = await build(true);
  const two = unsliced(new Build());
  shown.push(two);
  two.waitMs = 1000;
  two.init(H.state.props, makeCx());
  expect(await until(() => H.terminalStarts.length > at)).toBe(true);
  // A pane that asks what the machine is meanwhile, as one does once the ten minutes are over.
  known().at = 0;
  const three = unsliced(new Build());
  shown.push(three);
  three.init(H.state.props, makeCx());
  expect(await until(() => known().m?.server && hashOf(known().m.dir) !== old)).toBe(true);
  go();
  namedByFolder(at);
  expect(await until(() => servers().length === 2)).toBe(true);
}, 90000);
