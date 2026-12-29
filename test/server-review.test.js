// bun test: the session server's answers to a second review. An op that is an object, and an id
// too long to send back, still get one reply under the limit; a Set's or a Map's undefined comes
// back as undefined; a skipped line stamps the turn it lands on; a transcript read again from the
// top is not loaded until that read ends; an extractor that hangs ends with read_failed in place
// of holding the session; a lock with no pid that its daemon never finished is taken over; and
// the thin client sends nothing to a socket in a run folder that is a link.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as listen } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, noteSkip } from "../mods/agent-threads/core/turns.js";
import * as idx from "../mods/agent-threads/server/index.js";
import { CAP, fromWire, toWire } from "../mods/agent-threads/server/protocol.js";
import { daemonEnv, daemonPaths, root, rpcRun, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const homes = [];
const shortRoots = [];
afterAll(async () => {
  await stopDaemons(homes);
  for (const d of shortRoots) rmSync(d, { recursive: true, force: true });
});
function shortHome() {
  const h = mkdtempSync("/tmp/atr-");
  shortRoots.push(h);
  homes.push(h);
  return h;
}
const FIXTURE = join(root, "test/fixtures/session.jsonl");
const bytes = (s) => Buffer.byteLength(s) + 1;

test("an op that is an object with its own toString gets an unknown_op reply", async () => {
  const srv = idx.createServer();
  const out = await srv.handle('{"id":1,"v":1,"op":{"toString":1}}').catch(() => null);
  srv.close();
  let r = null;
  try { r = JSON.parse(out); } catch {}
  expect(r?.error?.code ?? null).toBe("unknown_op");
  expect(r?.id ?? null).toBe(1);
});

test("an id over 256 bytes is refused with a null id, and the reply stays under the limit", async () => {
  const srv = idx.createServer();
  const out = await srv.handle(JSON.stringify({ id: "x".repeat(CAP), v: 1, op: "hello" }));
  const short = await srv.handle(JSON.stringify({ id: "q".repeat(256), v: 1, op: "hello" }));
  srv.close();
  expect(bytes(out)).toBeLessThanOrEqual(CAP);
  const r = JSON.parse(out);
  expect(r.id).toBe(null);
  expect(r.error?.code ?? null).toBe("bad_request");
  // One of 256 bytes is still sent back as it is.
  expect(JSON.parse(short).id).toBe("q".repeat(256));
});

test("a Set's and a Map's undefined come back as undefined", () => {
  const back = (x) => fromWire(JSON.parse(JSON.stringify(toWire(x))));
  const set = back(new Set([undefined, null]));
  expect(set.size).toBe(2);
  expect(set.has(undefined)).toBe(true);
  const map = back(new Map([["a", undefined], [undefined, 1]]));
  expect(map.has("a")).toBe(true);
  expect(map.get("a")).toBe(undefined);
  expect(map.get(undefined)).toBe(1);
});

test("a skipped line takes the session's new version onto the turn it is counted on", () => {
  const s = newSession("x", "x");
  s.turns.push({ n: 1, v: 3 });
  s.version = 3;
  noteSkip(s, 100);
  expect(s.turns[0].skipped?.lines).toBe(1);
  expect(s.version).toBe(4);
  expect(s.turns[0].v).toBe(4);
});

test("a session read again from the top is not loaded until that read ends", () => {
  expect(typeof idx.restartSession).toBe("function");
  const s = newSession("f", "f");
  Object.assign(s, { loaded: true, version: 7, clock: {} });
  const e = { s, base: 0 };
  idx.restartSession?.(e);
  expect(e.s.loaded).toBe(false);
  expect(e.s.version).toBe(8);
  expect(e.base).toBe(8);
  expect(e.s.clock).toEqual({});
});

test("an extractor that hangs ends with read_failed, and the session is not held by it", async () => {
  // A wc that never answers: extract.sh's first step on the file waits on it.
  const bin = mkdtempSync(join(tmpdir(), "threads-srv-hang-"));
  writeFileSync(join(bin, "wc"), "#!/bin/sh\nsleep 4\n");
  chmodSync(join(bin, "wc"), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" };
  const srv = idx.createServer({ env, runMs: 300 });
  const t0 = Date.now();
  const out = JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, op: "turns", file: FIXTURE, harness: "claude", since: null, next: null, wait_ms: 3000 })));
  srv.close();
  expect(out.error?.code ?? null).toBe("read_failed");
  expect(Date.now() - t0).toBeLessThan(2500);
}, 20000);

test("a lock with no pid, left by a daemon that died before it wrote one, is taken over", async () => {
  const h = shortHome();
  const p = await daemonPaths(h);
  expect(p).not.toBe(null);
  mkdirSync(p.lock, { recursive: true, mode: 0o700 });
  const r = await rpcRun(daemonEnv(h), { op: "hello" });
  expect(r.code).toBe(0);
  expect(r.reply?.ok?.server).toBe("agent-threads");
}, 30000);

test("rpc.sh sends nothing to a socket in a run folder that is a link", async () => {
  const h = shortHome();
  const p = await daemonPaths(h);
  expect(p).not.toBe(null);
  // The run folder is a link to another folder, with a server listening at the socket's name.
  const real = mkdtempSync("/tmp/atl-");
  shortRoots.push(real);
  chmodSync(real, 0o700);
  mkdirSync(join(p.dir, ".."), { recursive: true });
  symlinkSync(real, p.dir);
  const heard = [];
  const fake = listen((c) => {
    c.setEncoding("utf8");
    c.on("data", (d) => { heard.push(d); c.write('{"id":1,"v":1,"ok":{"server":"not-ours"}}\n'); });
  });
  await new Promise((r) => fake.listen(join(real, p.sock.split("/").pop()), r));
  try {
    const r = await rpcRun(daemonEnv(h), { op: "hello" });
    expect(r.reply?.ok?.server ?? null).toBe(null);
    expect(r.code).toBe(7);
    expect(heard).toEqual([]);
  } finally {
    fake.close();
  }
}, 30000);
