// bun test: the session server as a background terminal on the machine. Herdr's exec ends every
// process a call leaves behind (seen with herdr-core 0.1.17 and 0.1.18), so a daemon started by
// a call never outlives it. core/rpc.sh no longer starts one: with none it exits 7, and the mod
// starts the server as a Herdr terminal there (hc run --bg --rm, named
// agent-threads-server-<hash>), which Herdr keeps alive, then asks again. The name is the one
// server lock: a terminal already listed by that name is waited for, not started again. A start
// that fails or does not answer within 3 s leaves the pane on slice 1's reader. The fake
// machine (render-harness.js) kills what an exec leaves behind and keeps a terminal's program.
import { test, expect, afterAll } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, startOn, nameTaken, fixture, makeCx, unsliced, pane, Threads, H, modDir } from "./render-harness.js";
import { daemonEnv, daemonPaths, rpcRun, sessionDiff, sleep, startDaemon, stopDaemons } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { REMOTE_FILES, coreHash, coreDir } from "../mods/agent-threads/remote.js";
import { harnessOf, unreadOf } from "../mods/agent-threads/harness.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const HASH = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]));
const NAME = `agent-threads-server-${HASH.slice(0, 8)}`;
const CLIENT_KEYS = ["srv", "cursor", "vbase", "srvV"];
function differs(a, b) {
  const strip = (s) => (s ? Object.fromEntries(Object.entries(s).filter(([k]) => !CLIENT_KEYS.includes(k))) : s);
  return sessionDiff(strip(a), strip(b));
}

// Every server the tests started, stopped by the pid in its lock.
const homes = [];
const devHomes = [];
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function lockPid(home) {
  const p = await daemonPaths(home, HASH);
  try { return Number(readFileSync(p?.pid ?? "", "utf8").trim()) || null; } catch { return null; }
}
afterAll(async () => {
  for (const home of homes) {
    const pid = await lockPid(home);
    if (pid && alive(pid)) { try { process.kill(pid, "SIGTERM"); } catch { /* gone meanwhile */ } }
    for (let i = 0; i < 60 && pid && alive(pid); i++) await sleep(50);
  }
  await stopDaemons(devHomes);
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
async function paneOn(address, more = []) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }, ...more],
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
  for (let i = 0; i < n; i++) { if (f()) return true; await sleep(25); }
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
const execsOn = (on) => H.log.filter((e) => e[0] === "exec-on" && e[1] === on);
const rpcs = (on = "m1") => execsOn(on).filter((e) => String(e[3]).endsWith("/core/rpc.sh")).map((e) => JSON.parse(e[4]));
const extracts = (on = "m1") => execsOn(on).filter((e) => String(e[3]).endsWith("/core/extract.sh"));
const hcRuns = () => H.log.filter((e) => e[0] === "hc" && e[1] === "run");
function moreLines(n) {
  return readFileSync(fixture("--only", String(n)), "utf8").split("\n").filter(Boolean).map((l) => l.replaceAll("00000000-0000-4000-9000-0000000000", "00000000-0000-4000-9000-0000000001"));
}

test("with no server on m1, the pane starts one as a background terminal named for the mod version and reads through it", async () => {
  const src = fixture("--agents", "--subagents");
  const want = await localOf(src);
  const m = serverMachine("m1");
  claudeOn(m, src);
  const { v } = await paneOn("m1/t4");
  const dir = coreDir(m.root, HASH);
  expect(hcRuns()).toEqual([["hc", "run", "--on", "m1", "--bg", "--no-parent", "--rm", "--name", NAME, "--json", "sh", `${dir}/core/rpc.sh`, "--daemon"]]);
  expect(NAME.length).toBeLessThanOrEqual(32);
  expect(v.current()?.srv).toBe(true);
  expect(differs(v.current(), want)).toBe(null);
  expect(extracts()).toEqual([]);
  // The server is the terminal's own program, and every call met that one server.
  const rec = windowState().machines?.get("m1")?.m;
  expect(rec?.server).toBe(true);
  expect(rec?.serverPid).toBe(H.terminalStarts[0].pid);
  expect(await lockPid(m.root)).toBe(H.terminalStarts[0].pid);
  // The terminal runs no agent: its program, node on server/daemon.js, is no harness the mod reads.
  const fg = { name: "node", argv: ["node", `${dir}/server/daemon.js`] };
  expect(harnessOf(fg, null)).toBe(null);
  expect(unreadOf(fg, null)).toBe(null);
}, 60000);

test("a second window while the terminal's server runs starts no other and meets the same server", async () => {
  const m = serverMachine("m1");
  claudeOn(m, fixture("--only", "2"));
  await paneOn("m1/t4");
  const one = windowState().machines?.get("m1")?.m;
  delete globalThis.__agentThreadsWindow;
  claudeOn(m, fixture("--only", "3"), "00000000-0000-4000-8000-00000000000a");
  const { v } = await paneOn("m1/t5");
  const two = windowState().machines?.get("m1")?.m;
  expect(hcRuns().length).toBe(1);
  expect(v.current()?.srv).toBe(true);
  expect(one?.server).toBe(true);
  expect(two?.serverPid).toBe(one?.serverPid);
  expect(two?.serverGen).toBe(one?.serverGen);
}, 60000);

test("a server terminal already listed by its name on m1 is waited for, not started again", async () => {
  const m = serverMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  const dir = coreDir(m.root, HASH);
  // Another window's start, its program coming up 300 ms after the pane's first hello.
  let started = null;
  const later = (async () => {
    await waitFor(() => rpcs().some((r) => r.op === "hello"), 800);
    await sleep(300);
    started = startOn(m, NAME, ["sh", `${dir}/core/rpc.sh`, "--daemon"]);
  })();
  const { v } = await paneOn("m1/t4", [{ address: "m1/t9", status: null, name: NAME }]);
  await later;
  expect(hcRuns()).toEqual([]);
  expect(v.current()?.srv).toBe(true);
  expect(windowState().machines?.get("m1")?.m?.serverPid).toBe(started?.child.pid);
}, 60000);

// Two windows racing to start m1's server, the other window's terminal not yet in this one's
// list: Herdr refuses this window's start with its name_taken error, and the pane waits for the
// other window's server instead of dropping to slice 1's reader.
test("a start Herdr refuses because another window's terminal took the name meets that window's server", async () => {
  const m = serverMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  const dir = coreDir(m.root, HASH);
  let started = null;
  H.hcRunHook = (_on, args) => {
    started ??= startOn(m, NAME, ["sh", `${dir}/core/rpc.sh`, "--daemon"]);
    return { code: 1, stdout: "", stderr: nameTaken(args[args.indexOf("--name") + 1]) };
  };
  const { v } = await paneOn("m1/t4");
  expect(H.terminalStarts.length).toBe(1);
  expect(v.current()?.srv).toBe(true);
  const rec = windowState().machines?.get("m1")?.m;
  expect(rec?.server).toBe(true);
  expect(rec?.serverPid).toBe(started?.child.pid);
  expect(extracts()).toEqual([]);
}, 60000);

test("a start Herdr refuses leaves the pane on slice 1's reader at once, with the same turns", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  const m = serverMachine("m1");
  claudeOn(m, src);
  H.hcRunHook = () => ({ code: 1, stdout: "", stderr: "hc: cannot start it\n" });
  const { v } = await paneOn("m1/t4");
  expect(H.terminalStarts.length).toBe(1);
  expect(rpcs().filter((r) => r.op === "hello").length).toBe(1);
  expect(v.current()?.srv ?? false).toBe(false);
  expect(windowState().machines?.get("m1")?.m?.serverWhy).toBe("no daemon");
  expect(extracts().length).toBeGreaterThan(0);
  expect(v.current()?.turns.length).toBe(want.turns.length);
}, 60000);

test("a started server on m1 that does not answer within 10 s leaves the pane on slice 1's reader", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  const m = serverMachine("m1");
  claudeOn(m, src);
  // Herdr says it started, but nothing runs.
  H.hcRunHook = (on) => ({ code: 0, stdout: `${JSON.stringify({ address: `${on}/s1`, state: "live" })}\n`, stderr: "" });
  const t0 = Date.now();
  const { v } = await paneOn("m1/t4");
  expect(H.terminalStarts.length).toBe(1);
  expect(rpcs().filter((r) => r.op === "hello").length).toBeGreaterThan(1);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(10000);
  expect(v.current()?.srv ?? false).toBe(false);
  expect(extracts().length).toBeGreaterThan(0);
  expect(v.current()?.turns.length).toBe(want.turns.length);
}, 60000);

test("a server gone mid-session (exit 7) is started again once, and the pane keeps reading through it", async () => {
  const src = fixture("--only", "3");
  const m = serverMachine("m1");
  const file = claudeOn(m, src);
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  const first = H.terminalStarts[0]?.pid;
  const n0 = v.current().turns.length;
  // The server ends (its idle time, or a person ending the terminal). The pane's waiting follow
  // may meet that at once and start the next one, so only the first's end is waited for.
  process.kill(first, "SIGTERM");
  expect(await waitFor(() => !alive(first), 200)).toBe(true);
  appendFileSync(file, `${moreLines(4).join("\n")}\n`);
  v.read(cx);
  expect(await waitFor(() => H.terminalStarts.length === 2 && v.current()?.turns.length > n0 && !v.reading, 800)).toBe(true);
  expect(v.current()?.srv).toBe(true);
  expect(windowState().machines?.get("m1")?.m?.server).toBe(true);
  expect(H.terminalStarts[1].pid).not.toBe(first);
  expect(extracts()).toEqual([]);
}, 60000);

test("core/rpc.sh with no daemon exits 7 and starts none; --daemon runs the server in the foreground until it idles out", async () => {
  const h = mkdtempSync(join(tmpdir(), "threads-term-"));
  devHomes.push(h);
  const none = await rpcRun(daemonEnv(h), { op: "hello" }, { start: false });
  expect(none.code).toBe(7);
  await sleep(300);
  const p = await daemonPaths(h);
  expect(existsSync(p.pid)).toBe(false);
  const d = startDaemon(daemonEnv(h, 800));
  let exit = null;
  d.on("exit", (code) => { exit = code; });
  let r = null;
  for (let i = 0; i < 60 && r?.code !== 0; i++) { await sleep(50); r = await rpcRun(daemonEnv(h), { op: "hello" }, { start: false }); }
  expect(r?.code).toBe(0);
  expect(r?.reply?.ok?.pid).toBe(d.pid);
  expect(await waitFor(() => exit !== null, 160)).toBe(true);
  expect(exit).toBe(0);
  expect(existsSync(p.sock)).toBe(false);
}, 30000);

// Found on the test Herdr, ending the server's terminal by hand: the window still listed it for
// a moment after it ended, so the restart waited on a server no one was starting.
test("a server terminal still listed by its name after it ended is started again once the list drops it", async () => {
  const m = serverMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  // Nothing runs under the name; the window drops the ended terminal 300 ms after the first hello.
  const later = (async () => {
    await waitFor(() => rpcs().some((r) => r.op === "hello"), 800);
    await sleep(300);
    H.state.terminals = H.state.terminals.filter((t) => t.name !== NAME);
  })();
  const { v } = await paneOn("m1/t4", [{ address: "m1/t9", status: null, name: NAME }]);
  await later;
  expect(hcRuns().length).toBe(1);
  expect(v.current()?.srv).toBe(true);
  expect(windowState().machines?.get("m1")?.m?.serverPid).toBe(H.terminalStarts[0]?.pid);
  expect(extracts()).toEqual([]);
}, 60000);

// A Herdr mod has no setTimeout or setInterval (the app's AGENTS.md; cx.timer is the timer), so
// a wait that uses one throws in Herdr though it passes here. Seen on the test Herdr: the start's
// wait for the server's first answer threw, and the restart after a server ended came only with
// the pane's next call. Every file main.js loads, followed through its relative imports.
test("no file the mod's window loads calls setTimeout or setInterval", () => {
  const seen = new Set();
  const calls = [];
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const text = readFileSync(join(modDir, rel), "utf8");
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    for (const m of code.matchAll(/\b(setTimeout|setInterval)\s*\(/g)) calls.push(`${rel}: ${m[1]}`);
    for (const m of text.matchAll(/\bfrom\s+"(\.{1,2}\/[^"]+)"/g)) visit(join(rel, "..", m[1]).replace(/^\.\//, ""));
  };
  visit("main.js");
  expect(seen.has("server/protocol.js")).toBe(true);
  expect(seen.has("server/daemon.js")).toBe(false);
  expect(calls).toEqual([]);
});
