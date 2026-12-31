// bun test: what opening the window's link to this computer's session server asks of this
// computer before the first message can be asked for (main.js localWsInfo). Each call is a
// process start or several, one after another, so a server that runs takes one call. A server
// ended with no time to clean up leaves its port file behind: `core/rpc.sh --ws` connects to its
// socket first, so the next window starts one server and its link comes up. A Node that is
// missing or too old costs no call more than the look for the scripts, in place or not, and is kept for the hour. The
// server is the real daemon in a home of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { setup, fixture, localMachine, machineEnv, noNode, oldNode, H } from "./render-harness.js";
import { cleanup, expected, localPane, newWindow, onReader, onServer, refuseStart, serverCalls, servers, stopServers, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { paths } from "../mods/agent-threads/server/daemon.js";

setup();
afterEach(cleanup);

const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const link = () => windowState().ws ?? null;
const cache = () => join(H.local.root, ".cache/agent-threads");
const coreFolder = () => join(cache(), readdirSync(cache()).find((n) => n.startsWith("core-")));
// The files of the daemon whose scripts are in place here.
const runFiles = () => paths({ env: machineEnv(H.local), hash: coreFolder().split("core-").pop() });
// A new window: what the calls and the starts are counted from.
function fresh() { newWindow(); H.log = []; return localStarts().length; }
async function killServers() {
  for (const child of servers()) child.kill("SIGKILL");
  expect(await waitFor(() => servers().length === 0)).toBe(true);
}

test("a new window whose server runs opens its link with one call, and so does the pane that stays when the one that opened it closes", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const z = localPane(file);
  expect(await waitFor(() => onServer(z.v), 30000)).toBe(true);
  const n0 = fresh();
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  expect(serverCalls()).toEqual(["remote.sh"]);
  expect(turnsOf(a.v.current())).toEqual(expected(file));
  const b = localPane(file);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(serverCalls()).toEqual(["remote.sh"]);
  const was = link();
  H.log = [];
  a.v.close();
  // The pane that stays finds it on its own 1 s timer (localsrv.js endLeft), which no test runs by itself.
  const second = () => { for (const x of b.cx.everies) if (x.ms === 1000) x.fn(b.cx); };
  for (let i = 0; i < 15 && !(link() && link() !== was && link().up); i++) { await new Promise((r) => setTimeout(r, 1000)); second(); }
  expect(Boolean(link() && link() !== was && link().up)).toBe(true);
  expect(serverCalls()).toEqual(["remote.sh"]);
  expect(localStarts().length).toBe(n0);
}, 60000);

test("a server killed with no time to clean up leaves its port file, and the next window starts one server and its link comes up", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  a.v.close();
  const port = readFileSync(runFiles().ws, "utf8");
  await killServers();
  expect(readFileSync(runFiles().ws, "utf8")).toBe(port);
  // What the call itself says of it.
  const r = spawnSync("sh", [join(coreFolder(), "core/rpc.sh"), "--ws"], { env: machineEnv(H.local), encoding: "utf8" });
  expect([r.status, r.stdout]).toEqual([7, ""]);
  const n0 = fresh();
  const b = localPane(file);
  expect(await waitFor(() => onServer(b.v), 30000)).toBe(true);
  expect(localStarts().length).toBe(n0 + 1);
  expect(link().up).toBe(true);
  expect(windowState().wsFails ?? 0).toBe(0);
  expect(turnsOf(b.v.current())).toEqual(expected(file));
}, 90000);

test("a server that is not running and cannot be started is one failed try, with one start asked for", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  a.v.close();
  await stopServers();
  refuseStart();
  const n0 = fresh();
  const b = localPane(file);
  expect(await waitFor(() => onReader(b.v) && link()?.state === "down")).toBe(true);
  expect(serverCalls()).toEqual(["remote.sh"]);
  expect(localStarts().length).toBe(n0 + 1);
  expect(windowState().wsFails).toBe(1);
  expect(windowState().localNo ?? null).toBeNull();
}, 60000);

test("with the scripts in place from before, a Node that has gone, is too old or does not run is one call, and the answer is kept for the hour", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  a.v.close();
  await stopServers();
  const broken = oldNode();
  writeFileSync(join(broken.split(":")[0], "node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  for (const [path, why] of [[noNode(), "no node"], [oldNode(), "old node"], [broken, "no node"]]) {
    H.local.path = path;
    const n0 = fresh();
    const b = localPane(file);
    expect(await waitFor(() => onReader(b.v) && windowState().localNo != null)).toBe(true);
    expect(windowState().localNo.why).toBe(why);
    expect(serverCalls()).toEqual(["remote.sh"]);
    expect(localStarts().length).toBe(n0);
    expect(windowState().wsFails ?? 0).toBe(0);
    b.v.close();
  }
}, 60000);

test("scripts that went missing from their folder are put back, and the link comes up", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  a.v.close();
  await stopServers();
  rmSync(join(coreFolder(), ".hash"));
  const n0 = fresh();
  const b = localPane(file);
  expect(await waitFor(() => onServer(b.v), 30000)).toBe(true);
  // One hello (not a second one after it), then the scripts' write.
  expect(serverCalls().slice(0, 2)).toEqual(["remote.sh", "sh"]);
  expect(serverCalls().filter((x) => x === "remote.sh").length).toBe(1);
  expect(existsSync(join(coreFolder(), ".hash"))).toBe(true);
  expect(localStarts().length).toBe(n0 + 1);
}, 60000);
