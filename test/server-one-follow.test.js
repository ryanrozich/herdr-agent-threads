// bun test: the daemon's one long-lived client (server/follow.js) and the box core/rpc.sh sends
// requests through. With it up a request starts no Node (the client's node is a program that
// only fails, and the reply still comes); requests at once with the same id each get their own
// reply; without the client, or once it is gone, a request goes the old way (server/rpc.js);
// the box goes with the daemon.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followBox } from "../mods/agent-threads/server/daemon.js";
import { withId } from "../mods/agent-threads/server/follow.js";
import { bigFixture, daemonEnv, daemonPaths, rpcRun, sleep, stopDaemons } from "./server-harness.js";

const homes = [];
afterAll(() => stopDaemons(homes));
function home() {
  const h = mkdtempSync(join(tmpdir(), "threads-one-"));
  homes.push(h);
  return h;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const boxOf = (h) => followBox({ env: { HOME: h }, hash: "dev" });
const pidIn = (box) => { try { return Number(readFileSync(join(box, "pid"), "utf8").trim()) || null; } catch { return null; } };
// A daemon for HOME h, and its client's box once the client reads it (its pid is written).
async function up(h, env = daemonEnv(h, 20000)) {
  const first = await rpcRun(env, { op: "hello" });
  expect(first.code).toBe(0);
  const box = boxOf(h);
  for (let i = 0; i < 100 && !pidIn(box); i++) await sleep(50);
  return { env, box, daemon: first.reply.ok.pid };
}
// A node that only fails: a request answered with it started no Node of its own.
const NO_NODE = "false";

test("with the client up, a request is answered with no Node start", async () => {
  const h = home();
  const { env, box, daemon } = await up(h);
  expect(alive(pidIn(box))).toBe(true);
  const r = await rpcRun(env, { op: "hello", id: "w1" }, { node: NO_NODE, start: false });
  expect(r.code).toBe(0);
  expect(r.stdout.trim().split("\n").length).toBe(1);
  expect(r.reply?.id).toBe("w1");
  expect(r.reply?.ok?.pid).toBe(daemon);
  // An error reply comes back the same way, and nothing of the request stays in the box.
  const bad = await rpcRun(env, { op: "nope", id: 7 }, { node: NO_NODE, start: false });
  expect(bad.code).toBe(0);
  expect(bad.reply).toMatchObject({ id: 7, error: { code: "unknown_op" } });
  expect(readdirSync(box).sort()).toEqual(["in", "pid"]);
}, 30000);

test("requests at once with the same id each get their own reply", async () => {
  const h = home();
  const { env } = await up(h);
  const asks = Array.from({ length: 12 }, (_, i) => rpcRun(env, { op: i % 2 ? "nope" : "hello", id: 1 }, { node: NO_NODE, start: false }));
  const got = await Promise.all(asks);
  got.forEach((r, i) => {
    expect(r.code).toBe(0);
    expect(r.reply?.id).toBe(1);
    expect(Boolean(r.reply?.error)).toBe(i % 2 === 1);
    expect(Boolean(r.reply?.ok)).toBe(i % 2 === 0);
  });
}, 30000);

test("a request with no id, and one that is not JSON, answer as they do without the client", async () => {
  const h = home();
  const { env } = await up(h);
  const none = await rpcRun(env, '{"v":1,"op":"hello"}', { node: NO_NODE, start: false });
  expect(none.reply?.id).toBe(null);
  expect(none.reply?.ok?.server).toBe("agent-threads");
  // Not JSON: the client does not send it, and server/rpc.js does, as before.
  const bad = await rpcRun(env, "{nope", { start: false });
  expect(bad.code).toBe(0);
  expect(bad.reply?.error?.code).toBe("bad_json");
}, 30000);

// Larger than a pipe holds at once, so the reply is written as the shell reads it.
test("a session's turns come through the client as they do through server/rpc.js", async () => {
  const h = home();
  const { env } = await up(h);
  const req = { op: "turns", file: bigFixture(20), harness: "claude", since: null, next: null, wait_ms: 20000, id: "t" };
  const box = await rpcRun(env, req, { node: NO_NODE, start: false });
  const old = await rpcRun({ ...env, THREADS_FOLLOW: "off" }, req, { start: false });
  expect(box.code).toBe(0);
  expect(box.reply?.ok?.turns?.length).toBeGreaterThan(3);
  expect(box.stdout.length).toBeGreaterThan(70000);
  expect(box.reply.ok.turns).toEqual(old.reply.ok.turns);
  expect(box.reply.ok.cursor).toEqual(old.reply.ok.cursor);
}, 30000);

test("with the client switched off the daemon makes no box and a request goes the old way", async () => {
  const h = home();
  const env = { ...daemonEnv(h, 20000), THREADS_FOLLOW: "off" };
  const first = await rpcRun(env, { op: "hello" });
  expect(first.code).toBe(0);
  await sleep(300);
  expect(existsSync(boxOf(h))).toBe(false);
  const r = await rpcRun(env, { op: "hello" }, { node: NO_NODE, start: false });
  expect(r.code).not.toBe(0);
}, 30000);

test("once the client is gone a request goes the old way, and does not wait on the box", async () => {
  const h = home();
  const { env, box, daemon } = await up(h);
  process.kill(pidIn(box), "SIGKILL");
  for (let i = 0; i < 60 && alive(pidIn(box)); i++) await sleep(50);
  const t0 = Date.now();
  const r = await rpcRun(env, { op: "hello", id: "after" }, { start: false });
  expect(r.code).toBe(0);
  expect(r.reply?.id).toBe("after");
  expect(r.reply?.ok?.pid).toBe(daemon);
  expect(Date.now() - t0).toBeLessThan(5000);
}, 30000);

test("the client and its box go with the daemon", async () => {
  const h = home();
  const { box, daemon } = await up(h, daemonEnv(h, 600));
  const client = pidIn(box);
  expect(client).toBeGreaterThan(0);
  const p = await daemonPaths(h);
  for (let i = 0; i < 100 && (alive(daemon) || alive(client) || existsSync(box)); i++) await sleep(50);
  expect(alive(daemon)).toBe(false);
  expect(alive(client)).toBe(false);
  expect(existsSync(box)).toBe(false);
  expect(existsSync(p.sock)).toBe(false);
}, 30000);

test("a reply goes back with the id its request came with", () => {
  expect(withId('{"id":12,"v":1,"ok":{"id":3}}', "a")).toBe('{"id":"a","v":1,"ok":{"id":3}}');
  expect(withId('{"id":12,"v":1,"ok":{}}', 4)).toBe('{"id":4,"v":1,"ok":{}}');
  expect(withId('{"id":12,"v":1,"ok":{}}', undefined)).toBe('{"id":null,"v":1,"ok":{}}');
  expect(withId('{"id":12,"v":1,"ok":{}}', { a: 1 })).toBe('{"id":null,"v":1,"ok":{}}');
});
