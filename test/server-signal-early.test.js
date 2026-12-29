// bun test: a request to the session server that is ended by a signal before it has asked.
// core/rpc.sh makes its reply pipe and its request file in the server's box before it tells the
// server's client, and a signal in that stretch must leave neither behind. The first test sends
// the signal at the first moment anything exists (while the pipe is being made), by a stand-in
// mkfifo on the request's PATH, so it does not depend on timing. The second sends it the moment
// the pipe is seen in the box.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followBox } from "../mods/agent-threads/server/daemon.js";
import { bigFixture, daemonEnv, rpcRun, rpcSh, sleep, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const homes = [];
afterAll(() => stopDaemons(homes));
const inBox = (box) => readdirSync(box).sort();
// A daemon for a new HOME, its client's box, and the line of a request that would wait 20 s.
async function up() {
  const h = mkdtempSync(join(tmpdir(), "threads-early-"));
  homes.push(h);
  const env = daemonEnv(h, 60000);
  expect((await rpcRun(env, { op: "hello" })).code).toBe(0);
  const box = followBox({ env: { HOME: h }, hash: "dev" });
  const pid = () => { try { return Number(readFileSync(join(box, "pid"), "utf8").trim()) || null; } catch { return null; } };
  for (let i = 0; i < 200 && !pid(); i++) await sleep(50);
  expect(pid()).not.toBeNull();
  const file = bigFixture(1);
  const turns = await rpcRun(env, { op: "turns", file, harness: "claude", since: null, next: null }, { start: false });
  const line = JSON.stringify({ v: 1, id: 1, op: "follow", file, harness: "claude", cursor: turns.reply.ok.cursor, wait_ms: 20000 });
  return { h, env, box, line };
}
const run = (env, line) => {
  const p = spawn("sh", [rpcSh, line], { env, stdio: "ignore" });
  return { p, done: new Promise((res) => p.on("exit", (code, sig) => res({ code, sig }))) };
};

test("a request signalled while its reply pipe is being made ends with 7 and leaves nothing in the box", async () => {
  const { h, env, box, line } = await up();
  // A mkfifo that makes the pipe and then sends SIGTERM to the shell that ran it, and says so:
  // the signal is waiting when core/rpc.sh's mkfifo returns, the first moment a file exists.
  const real = execFileSync("sh", ["-c", "command -v mkfifo"], { encoding: "utf8" }).trim();
  const bin = mkdtempSync(join(tmpdir(), "threads-early-bin-"));
  const mark = join(h, "signalled");
  writeFileSync(join(bin, "mkfifo"), `#!/bin/sh\n"${real}" "$@" || exit 1\nkill -TERM "$PPID"\necho "$PPID" > "${mark}"\n`);
  chmodSync(join(bin, "mkfifo"), 0o755);
  const { p, done } = run({ ...env, PATH: `${bin}:${env.PATH}` }, line);
  const end = await done;
  // The stand-in ran for this request's shell, so the signal came where the test means it to.
  expect(readFileSync(mark, "utf8").trim()).toBe(String(p.pid));
  expect(end).toEqual({ code: 7, sig: null });
  expect(inBox(box)).toEqual(["in", "pid"]);
  // The next request is answered through the client as before.
  expect((await rpcRun(env, { op: "hello" }, { node: "false", start: false })).code).toBe(0);
}, 30000);

test("a request signalled the moment its reply pipe is in the box ends with 7 and leaves nothing", async () => {
  const { env, box, line } = await up();
  for (let k = 0; k < 8; k++) {
    const { p, done } = run(env, line);
    const t = Date.now();
    while (!existsSync(join(box, `r.${p.pid}`)) && Date.now() - t < 10000) await new Promise((r) => setImmediate(r));
    expect(existsSync(join(box, `r.${p.pid}`))).toBe(true);
    p.kill("SIGTERM");
    expect(await done).toEqual({ code: 7, sig: null });
    expect(inBox(box)).toEqual(["in", "pid"]);
  }
  expect((await rpcRun(env, { op: "hello" }, { node: "false", start: false })).code).toBe(0);
}, 60000);
