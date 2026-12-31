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
async function until(f) {
  for (const end = Date.now() + 25000; Date.now() < end; await sleep(10)) if (f()) return true;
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
const hashOf = (dir) => dir.split("/core-").at(-1);

// Each server started since goes by the hash of the folder it runs from.
function namedByFolder(at) {
  const starts = H.terminalStarts.slice(at);
  expect(starts.length).toBeGreaterThan(0);
  for (const s of starts) expect(s.name).toBe(`agent-threads-server-${hashOf(s.argv[1].split("/core/")[0]).slice(0, 8)}`);
}

test("a server started again from the old version's folder goes by that folder's name, and the new version's starts beside it", async () => {
  there();
  const one = await open(await build(false));
  const old = hashOf(known().m.dir);
  expect([servers().length, one.current().srv]).toEqual([1, true]);
  one.close();
  expect(await ended()).toBe(true);
  const at = H.terminalStarts.length;
  const Build = await build(true);
  const two = await open(Build);
  namedByFolder(at);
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
  one.close();
  expect(await ended()).toBe(true);
  // As a call it did not answer leaves it (rpcOn).
  Object.assign(was, { server: false, serverWhy: "no answer" });
  const Build = await build(true);
  const two = await open(Build);
  const at = H.terminalStarts.length;
  windowState().serverOffs?.clear();
  two.serverCheck(two.testCx);
  expect(await until(() => was.server)).toBe(true);
  expect(known().m).toBe(was);
  namedByFolder(at);
}, 90000);
