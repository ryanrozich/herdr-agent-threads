// bun test: the session server's daemon and its thin client (core/rpc.sh, server/rpc.js). The
// first call finds none and starts it as the mod does (rpcRun), two starts at once leave one, it goes after its idle time and takes its
// socket and lock with it, the socket sits in a 0700 folder (or under /tmp when the path would
// be too long), a machine with no node gets exit 5, and the daemon serves the same session the
// mod builds. Each test's daemon has its own HOME and is stopped after the file (stopDaemons).
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreHash } from "../mods/agent-threads/remote.js";
import { daemonEnv, daemonPaths, pullAll, refBuild, root, rpcRun, sessionDiff, sleep, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const homes = [];
// Short HOMEs made under /tmp (the run's own temp folder is too long on macOS for a socket
// under the HOME), removed after the file.
const shortRoots = [];
afterAll(async () => {
  await stopDaemons(homes);
  for (const d of shortRoots) rmSync(d, { recursive: true, force: true });
});
function home() {
  const h = mkdtempSync(join(tmpdir(), "threads-srvd-"));
  homes.push(h);
  return h;
}
function shortHome() {
  const h = mkdtempSync("/tmp/atd-");
  shortRoots.push(h);
  homes.push(h);
  return h;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const uid = process.getuid();
const FIXTURE = join(root, "test/fixtures/session.jsonl");

test("rpc.sh with a daemon started for it prints its one reply line", async () => {
  const h = home();
  const r = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(r.code).toBe(0);
  expect(r.stdout.endsWith("\n")).toBe(true);
  expect(r.stdout.trim().split("\n").length).toBe(1);
  expect(r.reply?.ok?.server).toBe("agent-threads");
  expect(Number.isInteger(r.reply?.ok?.pid)).toBe(true);
  expect(r.reply?.ok?.pid).not.toBe(process.pid);
  const p = await daemonPaths(h);
  expect(p && existsSync(p.sock)).toBe(true);
  // The next call finds the same daemon.
  const again = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(again.reply?.ok?.pid).toBe(r.reply?.ok?.pid);
  expect(again.reply?.ok?.gen).toBe(r.reply?.ok?.gen);
}, 30000);

test("two rpc.sh calls at once, each starting a daemon, leave one daemon: the same pid and gen", async () => {
  const h = home();
  const [a, b] = await Promise.all([rpcRun(daemonEnv(h), { op: "hello", id: "a" }), rpcRun(daemonEnv(h), { op: "hello", id: "b" })]);
  expect(a.code).toBe(0);
  expect(b.code).toBe(0);
  expect(a.reply?.ok?.pid).toBeGreaterThan(0);
  expect(b.reply?.ok?.pid).toBe(a.reply?.ok?.pid);
  expect(b.reply?.ok?.gen).toBe(a.reply?.ok?.gen);
}, 30000);

test("the daemon exits after THREADS_SERVER_IDLE_MS and removes its socket and lock", async () => {
  const h = home();
  const r = await rpcRun(daemonEnv(h, 400), { op: "hello" });
  expect(r.code).toBe(0);
  const pid = r.reply?.ok?.pid;
  const p = await daemonPaths(h);
  expect(p && existsSync(p.lock)).toBe(true);
  for (let i = 0; i < 80 && pid && alive(pid); i++) await sleep(50);
  expect(pid > 0 && !alive(pid)).toBe(true);
  expect(existsSync(p.sock)).toBe(false);
  expect(existsSync(p.lock)).toBe(false);
}, 30000);

test("a HOME long enough to pass 100 bytes puts the socket under /tmp/agent-threads-<uid>/", async () => {
  const h = join(home(), "a-folder-name-long-enough-to-take-the-socket-path-past-one-hundred-bytes");
  mkdirSync(h);
  homes.push(h);
  const r = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(r.code).toBe(0);
  const p = await daemonPaths(h);
  expect(p?.sock.startsWith(`/tmp/agent-threads-${uid}/`)).toBe(true);
  expect(existsSync(p.sock)).toBe(true);
  expect(statSync(`/tmp/agent-threads-${uid}`).mode & 0o777).toBe(0o700);
  // The home's run folder holds no socket or lock: at most the box of the daemon's long-lived
  // client (server/follow.js), which is under the home whatever the run folder is.
  const run = join(h, ".cache/agent-threads/run");
  expect(existsSync(run) ? readdirSync(run).filter((f) => f !== "follow-dev") : []).toEqual([]);
}, 30000);

test("with a short HOME the socket is in ~/.cache/agent-threads/run, a folder of mode 0700", async () => {
  const h = shortHome();
  const r = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(r.code).toBe(0);
  const p = await daemonPaths(h);
  expect(p?.dir).toBe(join(h, ".cache/agent-threads/run"));
  expect(p?.sock).toBe(join(h, ".cache/agent-threads/run/agent-threads-dev.sock"));
  expect(existsSync(p.sock)).toBe(true);
  expect(statSync(p.dir).mode & 0o777).toBe(0o700);
}, 30000);

test("THREADS_NODE naming no program gives exit 5, and rpc.js with no request exit 2", async () => {
  const h = home();
  const r = await rpcRun(daemonEnv(h), { op: "hello" }, { node: "/nonexistent/node" });
  expect(r.code).toBe(5);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain("no node");
  const u = spawnSync("sh", [join(root, "mods/agent-threads/core/rpc.sh")], { env: daemonEnv(h), encoding: "utf8" });
  expect(u.status).toBe(2);
  expect(u.stdout).toBe("");
}, 30000);

test("a lock left by a dead daemon is taken over", async () => {
  const h = shortHome();
  const p = await daemonPaths(h);
  expect(p).not.toBe(null);
  // A pid that is gone: a process that has exited.
  const gone = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(p.lock, { recursive: true, mode: 0o700 });
  writeFileSync(p.pid, gone);
  const r = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(r.code).toBe(0);
  expect(String(r.reply?.ok?.pid)).not.toBe(gone);
}, 30000);

test("the FNV copy in daemon.js gives remote.js coreHash's value", async () => {
  const d = await import("../mods/agent-threads/server/daemon.js").catch(() => null);
  for (const texts of [[], [["home", "/Users/someone"]], [["b", "2"], ["a", "1"]], [["x", "café \u{1f600} \ud800"]]]) {
    expect(d?.fnvHash?.(texts)).toBe(coreHash(texts));
  }
});

test("the daemon serves the session the mod builds, through rpc.sh", async () => {
  const h = home();
  const env = daemonEnv(h);
  const ask = async (req) => (await rpcRun(env, { id: `q${Math.random()}`, ...req })).reply;
  const got = await pullAll(ask, { file: FIXTURE, harness: "claude" });
  expect(sessionDiff(got.session, refBuild(FIXTURE))).toBe(null);
}, 30000);
