// bun test: the session server's WebSocket on this computer (slice 2, phase 4). The daemon
// listens on 127.0.0.1 only, on a port of its own, and writes the port and a token to a 0600
// file in its lock folder, which `core/rpc.sh --ws` prints. A connection's first message is
// hello with that token: any other first message, or a wrong token, gets bad_token and the
// connection is closed. subscribe { file, harness, cursor, credits } sends the session's
// changes as pushes ({ push: seq, sub, kind, since, ok }), at most `credits` the client has not
// acknowledged (ack { upto }); what changes meanwhile is merged into the next push.
// The pane's side, through gpui-kit's WebSocket as measured, is test/ws-local.test.js.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFile } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv, daemonPaths, root, rpcSh, sleep, startDaemon, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const homes = [];
const sockets = [];
afterAll(async () => {
  for (const c of sockets) { try { c.ws.close(); } catch { /* closed */ } }
  await stopDaemons(homes);
});

const until = async (f, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(20); }
  return Boolean(f());
};

// What the daemon's WebSocket file holds, or null when it is not written within 3 s. The file is
// there a moment before its text is, so it is read until it holds the whole.
async function wsInfoOf(file) {
  let info = null;
  await until(() => { try { info = JSON.parse(readFileSync(file, "utf8")); } catch { info = null; } return info; });
  return info;
}

// A daemon in a home of its own, and what its WebSocket file holds once written.
async function daemon() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "threads-ws-")));
  homes.push(home);
  const env = daemonEnv(home, 20000);
  startDaemon(env);
  const p = await daemonPaths(home);
  const file = `${p.lock}/ws.json`;
  return { home, env, p, file, info: await wsInfoOf(file) };
}

// A plain WebSocket client (Bun's) that keeps every message it gets, parsed.
function wsOpen(port) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    const c = { ws, got: [], closed: false };
    sockets.push(c);
    ws.onmessage = (ev) => { try { c.got.push(JSON.parse(String(ev.data))); } catch { c.got.push({ text: String(ev.data) }); } };
    ws.onclose = () => { c.closed = true; };
    ws.onopen = () => resolve(c);
    ws.onerror = () => resolve(c);
  });
}
const send = (c, msg) => { try { c.ws.send(JSON.stringify(msg)); } catch { /* closed */ } };
async function ask(c, msg) {
  send(c, msg);
  await until(() => c.got.some((m) => m.id === msg.id));
  return c.got.find((m) => m.id === msg.id) ?? null;
}

// A transcript of its own, from the shared fixture, that a test can append to.
function transcript() {
  const file = join(realpathSync(mkdtempSync(join(tmpdir(), "threads-wsfx-"))), "w.jsonl");
  copyFileSync(join(root, "test/fixtures/session.jsonl"), file);
  return file;
}
// One whole turn (a prompt, its reply, its end) with ids of its own, made up.
function turnText(k) {
  const at = new Date(Date.UTC(2026, 10, 5, 10, k, 0)).toISOString();
  const lines = [
    { type: "user", uuid: `ws-u-${k}`, timestamp: at, sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: `Check basket rule ${k}` } },
    { type: "assistant", uuid: `ws-a-${k}`, timestamp: at, sessionId: "s", message: { id: `ws-m-${k}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `Rule ${k} holds.` }], usage: { input_tokens: 3, output_tokens: 9 } } },
    { type: "system", subtype: "turn_duration", durationMs: 1200, uuid: `ws-d-${k}`, timestamp: at, sessionId: "s" },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

const runRpc = (env, ...args) => new Promise((resolve) => {
  execFile("sh", [rpcSh, ...args], { env, encoding: "utf8", timeout: 5000 }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
});

test("the daemon writes its WebSocket port and token in a 0600 file, and rpc.sh --ws prints them", async () => {
  const d = await daemon();
  expect(d.info !== null).toBe(true);
  expect(Number.isInteger(d.info?.port) && d.info.port > 0).toBe(true);
  expect(/^[0-9a-f]{48}$/.test(String(d.info?.token ?? ""))).toBe(true);
  expect(d.info?.host).toBe("127.0.0.1");
  expect(statSync(d.file).mode & 0o777).toBe(0o600);
  const r = await runRpc(d.env, "--ws");
  expect(r.code).toBe(0);
  let printed = null;
  try { printed = JSON.parse(r.stdout); } catch { printed = null; }
  expect(printed).toEqual(d.info);
}, 30000);

test("the WebSocket listens on 127.0.0.1 only", async () => {
  const d = await daemon();
  const port = d.info?.port ?? 0;
  expect(port > 0).toBe(true);
  const tcp = (host) => new Promise((resolve) => {
    let s;
    const done = (ok) => { clearTimeout(t); try { s.destroy(); } catch { /* gone */ } resolve(ok); };
    const t = setTimeout(() => done(false), 1500);
    try { s = connect({ host, port }); } catch { done(false); return; }
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
  expect(await tcp("127.0.0.1")).toBe(true);
  // Every other address this computer has, and IPv6's loopback, refuse it.
  const others = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && !String(a.address).startsWith("fe80")).map((a) => a.address);
  for (const host of [...others, "::1"]) expect([host, await tcp(host)]).toEqual([host, false]);
}, 30000);

test("a wrong token, or a request before hello, is refused with bad_token and the connection closed", async () => {
  const d = await daemon();
  const port = d.info?.port ?? 0;
  expect(port > 0).toBe(true);
  const wrong = await wsOpen(port);
  const r1 = await ask(wrong, { id: 1, v: 1, op: "hello", token: "0".repeat(48) });
  expect(r1?.error?.code).toBe("bad_token");
  expect(await until(() => wrong.closed)).toBe(true);
  const early = await wsOpen(port);
  const r2 = await ask(early, { id: 2, v: 1, op: "turns", file: transcript(), harness: "claude", since: null, next: null });
  expect(r2?.error?.code).toBe("bad_token");
  expect(r2?.ok).toBeUndefined();
  expect(await until(() => early.closed)).toBe(true);
  // The token from the file is let in.
  const right = await wsOpen(port);
  const r3 = await ask(right, { id: 3, v: 1, op: "hello", token: d.info?.token });
  expect([r3?.ok?.server, r3?.ok?.v]).toEqual(["agent-threads", 1]);
  expect(right.closed).toBe(false);
}, 30000);

test("subscribe sends at most `credits` unacknowledged pushes, and merges what changes meanwhile", async () => {
  const d = await daemon();
  const port = d.info?.port ?? 0;
  expect(port > 0).toBe(true);
  const file = transcript();
  const c = await wsOpen(port);
  expect((await ask(c, { id: 1, v: 1, op: "hello", token: d.info?.token }))?.ok?.v).toBe(1);
  const first = await ask(c, { id: 2, v: 1, op: "turns", file, harness: "claude", since: null, next: null });
  const base = first?.ok?.count ?? 0;
  expect(base > 0).toBe(true);
  const sub = await ask(c, { id: 3, v: 1, op: "subscribe", file, harness: "claude", cursor: first?.ok?.cursor, credits: 2 });
  expect(sub?.ok?.sub != null).toBe(true);
  for (let k = 0; k < 10; k++) { appendFileSync(file, turnText(k)); await sleep(60); }
  await sleep(1500);
  const pushes = () => c.got.filter((m) => m.push != null);
  // Two at most while none is acknowledged, each with the turns since the one before.
  expect(pushes().length >= 1 && pushes().length <= 2).toBe(true);
  expect(pushes().every((m) => m.sub === sub?.ok?.sub && ["appended", "updated"].includes(m.kind))).toBe(true);
  send(c, { v: 1, op: "ack", upto: pushes().at(-1)?.push ?? 0 });
  expect(await until(() => pushes().at(-1)?.ok?.count === base + 10, 5000)).toBe(true);
  // Every new turn came in some push, and far fewer pushes than appends.
  const seen = new Set(pushes().flatMap((m) => (m.ok?.turns ?? []).map((t) => t.n)));
  for (let n = base + 1; n <= base + 10; n++) expect([n, seen.has(n)]).toEqual([n, true]);
  expect(pushes().length).toBeLessThan(10);
  expect(c.closed).toBe(false);
}, 30000);

test("the daemon still idles out once its last WebSocket subscription ends, when its idle check came while it was held", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "threads-ws-")));
  homes.push(home);
  const env = daemonEnv(home, 1500);
  startDaemon(env);
  const p = await daemonPaths(home);
  const wsFile = `${p.lock}/ws.json`;
  const info = await wsInfoOf(wsFile);
  expect(info).not.toBe(null);
  const c = await wsOpen(info.port);
  expect((await ask(c, { id: 1, v: 1, op: "hello", token: info.token }))?.ok?.v).toBe(1);
  const sub = await ask(c, { id: 2, v: 1, op: "subscribe", file: transcript(), harness: "claude", cursor: null, credits: 4 });
  expect(sub?.ok?.sub != null).toBe(true);
  // Past the idle time while the subscription holds the daemon: its idle check finds it held.
  await sleep(2500);
  expect(existsSync(p.lock)).toBe(true);
  expect((await ask(c, { id: 3, v: 1, op: "unsubscribe", sub: sub?.ok?.sub }))?.ok?.sub).toBe(sub?.ok?.sub);
  // Nothing else is asked: the daemon ends on its own within its idle time and lets its lock go.
  expect(await until(() => !existsSync(p.lock), 5000)).toBe(true);
}, 30000);
