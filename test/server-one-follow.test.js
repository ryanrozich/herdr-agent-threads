// bun test: the daemon's one long-lived client (server/follow.js) and the box core/rpc.sh sends
// requests through. With it up a request starts no Node (the client's node is a program that
// only fails, and the reply still comes); requests at once with the same id each get their own
// reply; without the client, or once it is gone, a request goes the old way (server/rpc.js);
// the box goes with the daemon. A box left behind, a reply cut short and a request ended by a
// signal neither hang nor leave anything; a client that ends is started again; and a request
// answers the same through the client as without it.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packedArgs } from "../mods/agent-threads/remote.js";
import { followBox } from "../mods/agent-threads/server/daemon.js";
import { innerId, innerOf, outgoing, ownWay, withId } from "../mods/agent-threads/server/follow.js";
import { bigFixture, daemonEnv, daemonPaths, rpcRun, rpcSh, sleep, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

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

// ps reads every process of the machine for one named pid, so on Linux, where /proc has the
// pid's own words, a request runs none. The ps here is a stand-in that records each call.
test.skipIf(process.platform !== "linux")("on Linux a request runs no ps, and still tells the client from another process", async () => {
  const h = home();
  const { env, box, daemon } = await up(h);
  const bin = mkdtempSync(join(tmpdir(), "threads-one-ps-"));
  const calls = join(bin, "calls");
  writeFileSync(calls, "");
  const real = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "ps"), `#!/bin/sh\necho "$*" >> "${calls}"\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "ps"), 0o755);
  const seen = { ...env, PATH: `${bin}:${env.PATH}` };
  for (let i = 0; i < 3; i++) {
    const r = await rpcRun(seen, { op: "hello", id: `p${i}` }, { node: NO_NODE, start: false });
    expect([r.code, r.reply?.id, r.reply?.ok?.pid]).toEqual([0, `p${i}`, daemon]);
  }
  expect(readFileSync(calls, "utf8")).toBe("");
  // The pid is another process's now: the request goes the old way, and is answered.
  const pid = pidIn(box);
  const other = spawn("sleep", ["30"], { stdio: "ignore" });
  try {
    writeFileSync(join(box, "pid"), String(other.pid));
    expect((await rpcRun(seen, { op: "hello" }, { node: NO_NODE, start: false })).code).not.toBe(0);
    const r = await rpcRun(seen, { op: "hello", id: "old" }, { start: false });
    expect([r.code, r.reply?.id]).toEqual([0, "old"]);
    expect(readFileSync(calls, "utf8")).toBe("");
  } finally { other.kill("SIGKILL"); writeFileSync(join(box, "pid"), String(pid)); }
}, 30000);

test("with -z a long reply is the same line packed, and plain where it is short or the machine has no gzip", async () => {
  const h = home();
  const { env } = await up(h);
  const file = bigFixture(1);
  const ask = (req, over = {}, ...more) => execFileSync("sh", [rpcSh, JSON.stringify({ v: 1, id: 1, ...req }), ...more], { env: { ...env, THREADS_NODE: NO_NODE, ...over }, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
  const turns = { op: "turns", file, harness: "claude", from: "end", limit: 20 };
  const plain = ask(turns);
  expect(plain.length).toBeGreaterThan(4096);
  expect(JSON.parse(plain).ok.turns.length).toBeGreaterThan(0);
  const packed = ask(turns, {}, "-z");
  expect(packed.startsWith("gz:")).toBe(true);
  expect(packed.length).toBeLessThan(plain.length);
  expect(execFileSync("sh", packedArgs(packed), { encoding: "utf8", maxBuffer: 1 << 28 })).toBe(plain);
  // A short reply stays as it is.
  expect(ask({ op: "hello" }, {}, "-z").startsWith("{")).toBe(true);
  // A machine without gzip: a PATH with every tool here but that one.
  const bin = join(h, "bin");
  mkdirSync(bin);
  for (const t of ["sh", "cat", "ps", "head", "mkfifo", "rm", "sleep", "dirname", "tr", "base64", "false"]) symlinkSync(execFileSync("sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).trim(), join(bin, t));
  expect(ask(turns, { PATH: bin }, "-z")).toBe(plain);
}, 60000);

test("with the client up, --ws is still printed by server/rpc.js, and a shell with an XDG_RUNTIME_DIR of its own still finds the box", async () => {
  const h = home();
  const { env, box, daemon } = await up(h);
  // --ws is no request: it never goes in the box, and prints the daemon's WebSocket file.
  let info = null;
  for (let i = 0; i < 100 && !info; i++) {
    try { info = JSON.parse(execFileSync("sh", [rpcSh, "--ws"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); } catch { await sleep(50); }
  }
  expect(info?.pid).toBe(daemon);
  expect(info?.host).toBe("127.0.0.1");
  expect(readdirSync(box).sort()).toEqual(["in", "pid"]);
  // A Herdr terminal on macOS has an XDG_RUNTIME_DIR the app's own calls do not: core/rpc.sh
  // leaves it out, so the box under the home is the one it uses, with no Node start.
  const xdg = mkdtempSync(join(tmpdir(), "threads-one-xdg-"));
  const r = await rpcRun({ ...env, XDG_RUNTIME_DIR: xdg }, { op: "hello", id: "x1" }, { node: NO_NODE, start: false });
  expect(r.code).toBe(0);
  expect(r.reply?.id).toBe("x1");
  expect(r.reply?.ok?.pid).toBe(daemon);
  expect(readdirSync(xdg)).toEqual([]);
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

test("a request the server refuses for its id, and one that is not JSON, answer as they do without the client", async () => {
  const h = home();
  const { env } = await up(h);
  const off = { ...env, THREADS_FOLLOW: "off" };
  // No id, an id that is not a string or a number, and one too long: the server's own refusal.
  for (const line of ['{"v":1,"op":"hello"}', '{"v":1,"op":"hello","id":{"a":1}}', JSON.stringify({ v: 1, op: "hello", id: "x".repeat(300) })]) {
    const box = await rpcRun(env, line, { start: false });
    const old = await rpcRun(off, line, { start: false });
    expect(box.code).toBe(0);
    expect(box.reply?.error?.code).toBe("bad_request");
    expect(box.reply).toEqual(old.reply);
  }
  // Not JSON: the client does not send it, and server/rpc.js does, as before.
  const bad = await rpcRun(env, "{nope", { start: false });
  expect(bad.code).toBe(0);
  expect(bad.reply?.error?.code).toBe("bad_json");
}, 30000);

test("a detail that names its call in its id answers as it does without the client", async () => {
  const h = home();
  const { env } = await up(h);
  const off = { ...env, THREADS_FOLLOW: "off" };
  const file = bigFixture(1);
  // A string id names the call and goes through the client. A number names none: the server
  // refuses it, and it goes the old way for that refusal.
  for (const id of ["toolu_x", 5]) {
    const line = JSON.stringify({ v: 1, op: "detail", id, file, harness: "claude" });
    const box = await rpcRun(env, line, { ...(typeof id === "string" ? { node: NO_NODE } : {}), start: false });
    const old = await rpcRun(off, line, { start: false });
    expect(box.code).toBe(0);
    expect(box.reply?.id).toBe(id);
    expect(box.reply).toEqual(old.reply);
  }
  expect(Boolean((await rpcRun(env, JSON.stringify({ v: 1, op: "detail", id: "toolu_x", file, harness: "claude" }), { node: NO_NODE, start: false })).reply?.ok)).toBe(true);
  expect(outgoing({ op: "detail", id: "c", call: "d" }, 3)).toEqual({ op: "detail", id: 3, call: "d" });
  expect(outgoing({ op: "detail", id: "c" }, 3)).toEqual({ op: "detail", id: 3, call: "c" });
  expect(outgoing({ op: "hello", id: "c" }, 3)).toEqual({ op: "hello", id: 3 });
  // Version 2 and revision 2 take the call from `call` only: none is added, and the server
  // refuses the request as it does on a connection of its own.
  expect(outgoing({ v: 2, op: "detail", id: "c" }, 3)).toEqual({ v: 2, op: "detail", id: 3 });
  expect(outgoing({ v: 1, op: "detail", id: "c", rev: 2 }, 3)).toEqual({ v: 1, op: "detail", id: 3, rev: 2 });
  for (const more of [{ v: 2 }, { v: 1, rev: 2 }]) {
    const line = JSON.stringify({ op: "detail", id: "toolu_x", file, harness: "claude", ...more });
    const box = await rpcRun(env, line, { node: NO_NODE, start: false });
    const old = await rpcRun(off, line, { start: false });
    expect(box.reply?.error?.code).toBe("bad_request");
    expect(box.reply).toEqual(old.reply);
  }
}, 30000);

test("a cancel goes on a connection of its own, so it ends no other pane's request", async () => {
  const h = home();
  const { env } = await up(h);
  const off = { ...env, THREADS_FOLLOW: "off" };
  expect(ownWay({ v: 1, id: "c", op: "cancel", target: 1 })).toBe(true);
  expect(ownWay({ v: 1, id: "c", op: "hello" })).toBe(false);
  expect(ownWay({ v: 1, id: 5, op: "detail" })).toBe(true);
  expect(ownWay({ v: 1, id: "t", op: "detail" })).toBe(false);
  expect(ownWay({ v: 1, id: 5, op: "detail", call: "t" })).toBe(false);
  // A follow waits through the client, where its id is the client's first count after hello's.
  const file = bigFixture(1);
  const opened = await rpcRun(env, { op: "open", id: "o", file, harness: "claude" }, { node: NO_NODE, start: false });
  const waiting = rpcRun(env, { op: "follow", id: "f", file, harness: "claude", cursor: opened.reply.ok.cursor, wait_ms: 1500 }, { node: NO_NODE, start: false });
  await sleep(300);
  // A cancel naming every count the client can have used so far finds none, with or without it.
  for (let target = 1; target <= 6; target++) {
    const line = JSON.stringify({ v: 1, id: "c", op: "cancel", target });
    const box = await rpcRun(env, line, { start: false });
    expect(box.reply?.ok).toEqual({ target, found: false });
    expect(box.reply).toEqual((await rpcRun(off, line, { start: false })).reply);
  }
  // The follow ran to its own end.
  expect((await waiting).reply?.ok?.woke).toBe("timeout");
}, 30000);

test("a reply with its own id back in is no longer than the one the server measured", async () => {
  const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
  const ids = [5, 12345, 1.5e300, "a", "pane-12:turns", "é".repeat(128), "x".repeat(256), "\"".repeat(100), "$&"];
  for (const k of [1, 42, 99999, 1234567890]) {
    for (const id of ids) {
      const inner = innerId(k, id);
      expect(inner).not.toBe(null);
      expect(bytes(inner)).toBeGreaterThanOrEqual(bytes(id));
      // The server takes it as an id, and the reply finds its request and its own id again.
      expect(typeof inner === "number" || (typeof inner === "string" && inner.length <= 256)).toBe(true);
      const line = `{"id":${JSON.stringify(inner)},"v":1,"ok":{"id":3}}`;
      expect(innerOf(line)).toBe(k);
      expect(withId(line, id)).toBe(`{"id":${JSON.stringify(id)},"v":1,"ok":{"id":3}}`);
      expect(Buffer.byteLength(withId(line, id))).toBeLessThanOrEqual(Buffer.byteLength(line));
    }
  }
  // A short id keeps the client's count as it is.
  expect(innerId(7, 5)).toBe(7);
  expect(innerId(7, "a")).toBe("7");
  // An id longer on the line than any the server takes goes the old way.
  expect(innerId(1, "\u0001".repeat(256))).toBe(null);
  expect(innerOf('{"id":null,"v":1}')).toBeNaN();
  // Through the client, the longest id comes back as it went, with no Node start.
  const h = home();
  const { env } = await up(h);
  for (const id of ["x".repeat(256), "\u0001".repeat(256), 12345]) {
    const r = await rpcRun(env, { op: "hello", id }, id === "\u0001".repeat(256) ? { start: false } : { node: NO_NODE, start: false });
    expect(r.code).toBe(0);
    expect(r.reply?.id).toBe(id);
  }
}, 30000);

// A box whose pid is a live process that is not the client: left by a client that had no time to
// clean up, its pid since given to another process.
test("a box left behind, its pid now another process's, is not waited on", async () => {
  const h = home();
  const box = boxOf(h);
  mkdirSync(box, { recursive: true });
  execFileSync("mkfifo", [join(box, "in")]);
  const other = spawn("sleep", ["30"], { stdio: "ignore" });
  try {
    writeFileSync(join(box, "pid"), String(other.pid));
    const t0 = Date.now();
    const r = await rpcRun(daemonEnv(h, 20000), { op: "hello" }, { start: false });
    expect(r.code).toBe(7);
    expect(r.stdout).toBe("");
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(readdirSync(box).sort()).toEqual(["in", "pid"]);
  } finally { other.kill("SIGKILL"); }
}, 30000);

// A stand-in client: it takes one request, writes the start of a reply larger than it finishes,
// and ends. core/rpc.sh sees it gone, and must not print what it got.
const CUT_SHORT = `
const fs = require("node:fs");
const box = process.argv[2];
fs.mkdirSync(box, { recursive: true });
require("node:child_process").execFileSync("mkfifo", [box + "/in"]);
const fd = fs.openSync(box + "/in", fs.constants.O_RDWR);
fs.writeFileSync(box + "/pid", String(process.pid));
const b = Buffer.alloc(32);
const n = b.toString("utf8", 0, fs.readSync(fd, b)).trim();
const out = fs.openSync(box + "/r." + n, "w");
fs.writeSync(out, '{"id":1,"v":1,"ok":{"turns":[');
process.exit(0);
`;
test("a reply cut short by the client going away is not printed, and the request goes the old way", async () => {
  const h = home();
  const box = boxOf(h);
  const dir = mkdtempSync(join(tmpdir(), "threads-cut-"));
  writeFileSync(join(dir, "follow.js"), CUT_SHORT);
  const fake = spawn("node", [join(dir, "follow.js"), box, "x"], { stdio: "ignore" });
  for (let i = 0; i < 100 && !pidIn(box); i++) await sleep(50);
  expect(pidIn(box)).toBe(fake.pid);
  const t0 = Date.now();
  // No daemon answers, so the old way ends 7, which is what makes the mod start the server.
  const r = await rpcRun(daemonEnv(h, 20000), { op: "hello" }, { start: false });
  expect(r.stdout).toBe("");
  expect(r.code).toBe(7);
  // The stand-in ends only once it has taken the request, so the request went to it.
  expect(fake.exitCode).toBe(0);
  expect(Date.now() - t0).toBeLessThan(6000);
  expect(readdirSync(box).sort()).toEqual(["in", "pid"]);
}, 30000);

// A request that waits: a follow at the end of a session nothing writes to.
async function waiting(env) {
  const file = bigFixture(1);
  const turns = await rpcRun(env, { op: "turns", file, harness: "claude", since: null, next: null }, { start: false });
  const line = JSON.stringify({ v: 1, id: 1, op: "follow", file, harness: "claude", cursor: turns.reply.ok.cursor, wait_ms: 20000 });
  const p = spawn("sh", [rpcSh, line], { env, stdio: "ignore" });
  const done = new Promise((res) => p.on("exit", (code, sig) => res({ code, sig, at: Date.now() })));
  return { p, done };
}
const inBox = (box) => readdirSync(box).sort();
// A waiting request the daemon's client has taken from the box: its q file was there and is
// gone. core/rpc.sh makes the reply's pipe, writes the q file, starts its watcher and its reader,
// sets its signal trap, and only then tells the client, which removes the q file. So from here
// the trap is set. The pipe alone says less: a signal between the pipe and the trap ends the
// shell with no trap run (seen in CI as exit code null where 7 was expected). The box is
// watched from before the request starts, so the q file is not missed however slow this
// process is.
async function taken(env, box) {
  const seen = new Set();
  const w = watch(box, (_, name) => { if (name) seen.add(String(name)); });
  try {
    const r = await waiting(env);
    const q = `q.${r.p.pid}`;
    const gone = () => seen.has(q) && !existsSync(join(box, q));
    for (let i = 0; i < 1000 && !gone(); i++) await sleep(10);
    expect(gone()).toBe(true);
    return r;
  } finally { w.close(); }
}

test("a request ended by a signal ends at once and leaves nothing in the box", async () => {
  const h = home();
  const { env, box } = await up(h);
  const { p, done } = await taken(env, box);
  expect(inBox(box)).toEqual(["in", "pid", `r.${p.pid}`]);
  const t0 = Date.now();
  p.kill("SIGTERM");
  const end = await done;
  expect(end.code).toBe(7);
  expect(end.at - t0).toBeLessThan(2000);
  expect(inBox(box)).toEqual(["in", "pid"]);
  // The next request is answered as before.
  expect((await rpcRun(env, { op: "hello" }, { node: NO_NODE, start: false })).code).toBe(0);
}, 30000);

test("a request killed outright has its pipe cleared from the box by its own watcher", async () => {
  const h = home();
  const { env, box } = await up(h);
  const { p, done } = await taken(env, box);
  expect(inBox(box)).toEqual(["in", "pid", `r.${p.pid}`]);
  p.kill("SIGKILL");
  await done;
  for (let i = 0; i < 80 && inBox(box).length > 2; i++) await sleep(50);
  expect(inBox(box)).toEqual(["in", "pid"]);
}, 30000);

test("a client that ends while the daemon lives is started again", async () => {
  const h = home();
  const { env, box, daemon } = await up(h);
  const first = pidIn(box);
  process.kill(first, "SIGKILL");
  for (let i = 0; i < 100 && (pidIn(box) === first || !pidIn(box)); i++) await sleep(50);
  const second = pidIn(box);
  expect(second).not.toBe(first);
  expect(alive(second)).toBe(true);
  const r = await rpcRun(env, { op: "hello", id: "again" }, { node: NO_NODE, start: false });
  expect(r.code).toBe(0);
  expect(r.reply?.ok?.pid).toBe(daemon);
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
  // A "$" in an id is part of the id, whatever follows it.
  for (const id of ["a$&b", "a$$b", "a$`b", "a$'b", "$1"]) expect(JSON.parse(withId('{"id":12,"v":1,"ok":{}}', id)).id).toBe(id);
});

test("the box is under the home with one trailing slash left off, as core/rpc.sh names it", () => {
  const under = "/.cache/agent-threads/run/follow-dev";
  expect(boxOf("/home/u")).toBe(`/home/u${under}`);
  expect(boxOf("/home/u/")).toBe(`/home/u${under}`);
  expect(boxOf("/")).toBe(under);
  // The shell's own rule, read from the script: ${HOME%/}.
  const sh = readFileSync(join(import.meta.dir, "..", "mods", "agent-threads", "core", "rpc.sh"), "utf8");
  expect(sh).toContain('box="${HOME%/}/.cache/agent-threads/run/follow-$h"');
});
