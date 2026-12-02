// bun test: sessions on another machine through the real session server (slice 2, phase 1):
// server/daemon.js started on demand by core/rpc.sh on each fake machine (fakeMachine's server
// option), with its socket under the machine's home and a 2 s idle time. A pane there reads the
// same session as a pane here, and two windows share the one server a machine runs.
import { test, expect, afterAll } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, pane, Threads, H, modDir } from "./render-harness.js";
import { sessionDiff, daemonPaths } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { REMOTE_FILES, coreHash } from "../mods/agent-threads/remote.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const HASH = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]));
const CLIENT_KEYS = ["srv", "cursor", "vbase", "srvV"];
function differs(a, b) {
  const strip = (s) => (s ? Object.fromEntries(Object.entries(s).filter(([k]) => !CLIENT_KEYS.includes(k))) : s);
  return sessionDiff(strip(a), strip(b));
}

// Every machine's server stopped (SIGTERM to the pid in its lock), so none outlives the file.
const homes = [];
afterAll(async () => {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const home of homes) {
    const p = await daemonPaths(home, HASH);
    let pid = null;
    try { pid = Number(readFileSync(p?.pid ?? "", "utf8").trim()) || null; } catch { pid = null; }
    if (pid && alive(pid)) { try { process.kill(pid, "SIGTERM"); } catch { /* gone meanwhile */ } }
    for (let i = 0; i < 60 && pid && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  }
});
function serverMachine(name) {
  const m = fakeMachine(name, { server: true });
  homes.push(m.root);
  return m;
}
function claudeOn(m, src, id = ID) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: id, cwd: CWD }));
  return file;
}
async function paneOn(address) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await quiet(v);
  return { v, cx };
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
async function localOf(src) {
  const { v } = await pane(src);
  const s = v.current();
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  return s;
}
const extracts = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/extract.sh"));

test("with the real server on m1, a pane there reads the same session as a pane here", async () => {
  const src = fixture("--agents", "--subagents");
  const want = await localOf(src);
  const m = serverMachine("m1");
  claudeOn(m, src);
  const { v } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  expect(differs(v.current(), want)).toBe(null);
  expect(extracts()).toEqual([]);
}, 60000);

test("two windows reading two sessions on m1 start one server there", async () => {
  const m = serverMachine("m1");
  claudeOn(m, fixture("--only", "2"));
  await paneOn("m1/t4");
  const one = windowState().machines?.get("m1")?.m;
  delete globalThis.__agentThreadsWindow;
  claudeOn(m, fixture("--only", "3"), "00000000-0000-4000-8000-00000000000a");
  const { v } = await paneOn("m1/t5");
  const two = windowState().machines?.get("m1")?.m;
  expect(v.current()?.srv).toBe(true);
  expect(one?.server).toBe(true);
  expect(two?.server).toBe(true);
  expect(typeof one?.serverPid).toBe("number");
  expect(two?.serverPid).toBe(one?.serverPid);
  expect(two?.serverGen).toBe(one?.serverGen);
}, 60000);
