// bun test: one daemon after a lock that a killed one left (issue 411), and a machine whose home
// is the root folder. Two daemons can find that lock dead at the same time: the slower one must
// not take away the lock and the socket the faster one has made meanwhile. Real daemons in homes
// of the test's own.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BOOT, bootArgs, coreDir } from "../mods/agent-threads/remote.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { daemonEnv, daemonPaths, rpcRun, sleep, startDaemon, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const homes = [];
const dirs = [];
afterAll(async () => {
  await stopDaemons(homes);
  for (const d of [...homes, ...dirs]) rmSync(d, { recursive: true, force: true });
});
async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (fn()) return true;
  return false;
}
// A short home (its socket fits under it) with the lock of a daemon that was killed: a pid that is
// gone, the WebSocket's file, and no socket.
async function staleHome() {
  const h = mkdtempSync("/tmp/atl-");
  homes.push(h);
  const p = await daemonPaths(h);
  const gone = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(p.lock, { recursive: true, mode: 0o700 });
  writeFileSync(p.pid, gone);
  writeFileSync(p.ws, "{}\n");
  return { h, p };
}
const ended = (d) => { let code; d.on("exit", (c) => { code = c; }); return () => code; };
const locks = (p) => readdirSync(dirname(p.lock)).filter((n) => n.includes(".lock"));

// Node modules that hold the daemon at one of its own steps, once: just before the call named, on
// a path of the lock or the socket, until the file "go" is there. The file "at" says it is there.
function heldAt(call) {
  const dir = mkdtempSync(join(tmpdir(), "threads-lock-"));
  dirs.push(dir);
  const file = join(dir, "hold.mjs");
  writeFileSync(file, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { existsSync, writeFileSync } = fs;
let held = false;
for (const name of ${JSON.stringify(call)}) {
  const real = fs[name];
  fs[name] = (path, ...rest) => {
    if (!held && /agent-threads-[^/]*\\.sock(\\.lock(\\/\\w+(\\.json)?)?)?$/.test(String(path))) {
      held = true;
      writeFileSync(${JSON.stringify(join(dir, "at"))}, name);
      const nap = new Int32Array(new SharedArrayBuffer(4));
      while (!existsSync(${JSON.stringify(join(dir, "go"))})) Atomics.wait(nap, 0, 0, 10);
    }
    return real(path, ...rest);
  };
}
syncBuiltinESMExports();
`);
  return { env: { NODE_OPTIONS: `--import=${file}` }, there: () => existsSync(join(dir, "at")), go: () => writeFileSync(join(dir, "go"), "") };
}

test("two daemons find one dead lock, and the slower one takes it away when the faster one has its own there already: the faster one stays, with its lock and socket", async () => {
  const { h, p } = await staleHome();
  // The slow one has found the lock dead, and stops just before its first change of the folder.
  const hold = heldAt(["renameSync", "unlinkSync"]);
  const slow = startDaemon({ ...daemonEnv(h, 60000), ...hold.env });
  const code = ended(slow);
  expect(await until(hold.there)).toBe(true);
  const env = daemonEnv(h, 60000);
  const first = await rpcRun(env, { op: "hello" });
  expect(first.code).toBe(0);
  const pid = first.reply.ok.pid;
  expect(pid).not.toBe(slow.pid);
  // The WebSocket's file is written a moment after the first reply: `rpc.sh --ws` waits for it too.
  expect(await until(() => existsSync(p.ws))).toBe(true);
  hold.go();
  // It sees whose lock it is, and leaves.
  expect(await until(() => code() !== undefined)).toBe(true);
  expect(code()).toBe(0);
  expect(readFileSync(p.pid, "utf8")).toBe(String(pid));
  expect(existsSync(p.sock)).toBe(true);
  expect(locks(p).length).toBe(1);
  const again = await rpcRun(env, { op: "hello" }, { start: false });
  expect(again.reply?.ok?.pid).toBe(pid);
  expect(existsSync(p.ws)).toBe(true);
});

test("two clients that find one dead lock at the same moment get their replies from one daemon, eight times over", async () => {
  for (let i = 0; i < 8; i++) {
    const { h, p } = await staleHome();
    const env = daemonEnv(h, 60000);
    const daemons = [];
    const [a, b] = await Promise.all(["a", "b"].map((id) => rpcRun(env, { op: "hello", id }, { started: (d) => daemons.push(d) })));
    expect([a.code, b.code]).toEqual([0, 0]);
    expect(b.reply.ok.pid).toBe(a.reply.ok.pid);
    expect(readFileSync(p.pid, "utf8")).toBe(String(a.reply.ok.pid));
    expect(locks(p).length).toBe(1);
    // The other client's daemon can still be starting. Once the first is stopped it would find no
    // lock and take it, so it has to have seen whose the lock is, and left, before that.
    const other = daemons.filter((d) => d.pid !== a.reply.ok.pid);
    expect(await until(() => other.every((d) => d.exitCode !== null))).toBe(true);
    expect(other.map((d) => d.exitCode)).toEqual(other.map(() => 0));
    await stopDaemons([h]);
    expect(locks(p)).toEqual([]);
  }
});

// A Node module that changes one call of the daemon's: body has the call's own function as real.
function changed(call, body) {
  const dir = mkdtempSync(join(tmpdir(), "threads-lock-"));
  dirs.push(dir);
  const file = join(dir, "change.mjs");
  writeFileSync(file, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = fs.${call};
const { rmdirSync } = fs;
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
let done = false;
fs.${call} = (path, ...rest) => { ${body} return real(path, ...rest); };
syncBuiltinESMExports();
`);
  return { NODE_OPTIONS: `--import=${file}` };
}

test("a dead lock that came with a container's image, which no process there can move, is removed and does not stop every start", async () => {
  const { h, p } = await staleHome();
  // overlayfs gives EXDEV for a folder of the image.
  const env = { ...daemonEnv(h, 60000), ...changed("renameSync", 'if (String(path).endsWith(".sock.lock")) fail("EXDEV");') };
  const { code, reply } = await rpcRun(env, { op: "hello" });
  expect(code).toBe(0);
  expect(readFileSync(p.pid, "utf8")).toBe(String(reply.ok.pid));
  expect(locks(p).length).toBe(1);
});

test("a daemon whose new lock is moved away before its pid is in it takes the lock again", async () => {
  const { h, p } = await staleHome();
  rmSync(p.lock, { recursive: true });
  const env = { ...daemonEnv(h, 60000), ...changed("writeFileSync", 'if (!done && String(path).endsWith(".sock.lock/pid")) { done = true; rmdirSync(String(path).slice(0, -4)); }') };
  const d = startDaemon(env);
  const code = ended(d);
  expect(await until(() => existsSync(p.sock) || code() !== undefined)).toBe(true);
  expect(code()).toBe(undefined);
  expect(readFileSync(p.pid, "utf8")).toBe(String(d.pid));
});

test("a machine whose home is the root folder takes the scripts under /.cache/agent-threads, and no other folder there", () => {
  // A stand-in mkdir that says what it was asked and makes nothing: BOOT ends there (exit 3).
  const bin = mkdtempSync(join(tmpdir(), "threads-root-"));
  dirs.push(bin);
  writeFileSync(join(bin, "mkdir"), `#!${Bun.which("sh")}\necho "$@"\nexit 1\n`, { mode: 0o755 });
  const boot = (dir, hash = "0123abcd") => {
    const args = bootArgs(dir, hash, [["core/x.sh", "x"]]);
    expect(args[1]).toBe(BOOT);
    const r = spawnSync("sh", args, { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
    return [r.status, r.stdout.trim()];
  };
  const dir = coreDir("/", "0123abcd");
  expect(dir).toBe("/.cache/agent-threads/core-0123abcd");
  expect(boot(dir)).toEqual([3, `-p ${dir}/core ${dir}/server`]);
  expect(boot(coreDir("/home/dev", "0123abcd"))[0]).toBe(3);
  for (const other of ["/.cache/agent-threads/core-ffff", "/.cache/agent-threads", "/etc/core-0123abcd", ".cache/agent-threads/core-0123abcd", "/.cache/agent-threads/core-0123abcd/..", "/.cache/x/agent-threads/core-0123abcd"])
    expect([other, ...boot(other)]).toEqual([other, 2, ""]);
});
