// bun test: what a client learns on connecting, and how a request is ended early. hello names
// the versions the server speaks and, for each op, its revision and limits; a client naming no
// shared version is told which exist; today's hello still gets every field it got; version 2
// refuses a field it does not know by name. cancel ends a request in flight on its own
// connection, a deadline ends one by time, a closed connection ends everything it started, and
// every error says whether to try again.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODES, DEADLINE_MAX, OPS, RETRY, VERSIONS, WS_OPS, capabilities, check, checkWs, failure } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { parseServerHello } from "../mods/agent-threads/remote.js";
import { daemonEnv, daemonPaths, root, rpcRun, serve, sleep, stopDaemons } from "./server-harness.js";

const S = serve();
const homes = [];
const servers = [];
afterAll(async () => { await S.close(); for (const s of servers) s.close(); await stopDaemons(homes); });

const FIXTURE = join(root, "test/fixtures/session.jsonl");
const LINES = readFileSync(FIXTURE, "utf8").trimEnd().split("\n");
function session() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srvc-"));
  const file = join(dir, "00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(file, `${LINES.join("\n")}\n`);
  return { file, harness: "claude" };
}
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const sent = async (c, req) => JSON.parse(await c.handle(JSON.stringify({ v: 1, ...req })));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

test("hello naming versions 1 and 2 answers the version picked, each op with its revision and limits, the reply limit and the error codes", async () => {
  const r = await S.ask({ op: "hello", versions: [1, 2] });
  expect(r?.v).toBe(2);
  expect(r?.ok?.v).toBe(2);
  expect(r?.ok?.versions).toEqual([1, 2]);
  expect(r?.ok?.cap).toBe(1048576);
  expect(r?.ok?.codes).toEqual(CODES);
  expect(r?.ok?.deadline_max).toBe(DEADLINE_MAX);
  const caps = r?.ok?.capabilities ?? {};
  expect(Object.keys(caps).sort()).toEqual([...OPS].sort());
  for (const op of OPS) expect(Number.isInteger(caps[op]?.rev) && caps[op].rev >= 1).toBe(true);
  expect(caps.calls.max_ids).toBe(20);
  expect(caps.follow.wait_max).toBe(25000);
  expect(caps.turns.max_min).toBe(65536);
  expect(caps.turns.max_max).toBe(1048576);
  // On a line there are no pushes; the WebSocket's hello lists its three ops and the kinds.
  expect(r?.ok?.pushes).toEqual([]);
  const ws = capabilities(true);
  for (const op of WS_OPS) expect(ws[op]?.rev).toBe(1);
  expect(ws.subscribe.credits_max).toBe(6);
});

test("a client that speaks no shared version gets bad_version naming versions 1 and 2", async () => {
  expect(VERSIONS).toEqual([1, 2]);
  const r = await S.ask({ op: "hello", versions: [9] });
  expect(r?.error?.code).toBe("bad_version");
  expect(r?.error?.versions).toEqual([1, 2]);
  expect(r?.error?.message).toContain("1 and 2");
  expect(r?.error?.retry).toBe("no");
  const one = await S.ask({ op: "open", v: 9, file: FIXTURE, harness: "claude" });
  expect(one?.error?.code).toBe("bad_version");
  expect(one?.error?.versions).toEqual([1, 2]);
  // The highest shared one is picked, whatever the order and whatever else is named.
  expect((await S.ask({ op: "hello", versions: [9, 1] }))?.ok?.v).toBe(1);
  expect((await S.ask({ op: "hello", versions: [] }))?.error?.code).toBe("bad_request");
});

test("today's hello with v 1 still holds every field it held", async () => {
  const r = await S.ask({ op: "hello", hash: "0123abcd" });
  expect(r?.v).toBe(1);
  const ok = r?.ok ?? {};
  expect(ok.server).toBe("agent-threads");
  expect(ok.v).toBe(1);
  expect(ok.hash).toBe("dev");
  expect(typeof ok.gen).toBe("string");
  expect(typeof ok.node).toBe("string");
  expect(Number.isInteger(ok.pid)).toBe(true);
  expect(ok.cap).toBe(1048576);
  expect(ok.ops.slice(0, 7)).toEqual(["hello", "open", "turns", "turn", "detail", "calls", "follow"]);
});

test("version 2 refuses a request field it does not know by name, and version 1 still ignores it", async () => {
  const addr = { file: FIXTURE, harness: "claude" };
  const r = await S.ask({ op: "turns", v: 2, ...addr, sinse: null, next: null });
  expect(r?.v).toBe(2);
  expect(r?.error?.code).toBe("bad_request");
  expect(r?.error?.message).toContain('"sinse"');
  const old = await S.ask({ op: "turns", ...addr, sinse: null, next: null });
  expect(old?.ok?.turns?.length).toBeGreaterThan(0);
  // A version 2 request with only fields the op has is served, and answered as version 2.
  const two = await S.ask({ op: "turns", v: 2, ...addr, since: null, next: null });
  expect(two?.v).toBe(2);
  expect(two?.ok?.turns?.length).toBe(old.ok.turns.length);
  // detail names its call in `call` only: the request's own id is no longer read for it.
  expect(check({ id: "toolu_1", v: 2, op: "detail", ...addr })?.code).toBe("bad_request");
  expect(check({ id: "toolu_1", v: 1, op: "detail", ...addr })).toBe(null);
  expect(checkWs({ id: 1, v: 2, op: "subscribe", ...addr, cursor: null, credit: 2 })?.message).toContain('"credit"');
});

test("a cancelled follow answers cancelled within 1 second", async () => {
  const addr = session();
  const cursor = (await S.ask({ op: "open", ...addr }))?.ok?.cursor;
  expect(cursor).toBeTruthy();
  const follow = S.ask({ id: "f-1", op: "follow", ...addr, cursor, wait_ms: 20000 });
  await sleep(300);
  const at = Date.now();
  const c = await S.ask({ op: "cancel", target: "f-1" });
  const r = await follow;
  expect(Date.now() - at).toBeLessThan(1000);
  expect(c?.ok).toEqual({ target: "f-1", found: true });
  expect(r?.id).toBe("f-1");
  expect(r?.error?.code).toBe("cancelled");
  expect(r?.error?.retry).toBe("no");
  // A request that is not in flight (already answered, or never sent) is not an error.
  expect((await S.ask({ op: "cancel", target: "f-1" }))?.ok).toEqual({ target: "f-1", found: false });
  expect((await S.ask({ op: "cancel" }))?.error?.code).toBe("bad_request");
}, 30000);

test("cancel ends only requests of its own connection", async () => {
  const server = made();
  const addr = session();
  const a = server.connection();
  const b = server.connection();
  const cursor = (await sent(a, { id: 1, op: "open", ...addr })).ok.cursor;
  const follow = sent(a, { id: "f", op: "follow", ...addr, cursor, wait_ms: 1500 });
  await sleep(100);
  expect((await sent(b, { id: 2, op: "cancel", target: "f" })).ok.found).toBe(false);
  expect((await follow).ok?.woke).toBe("timeout");
}, 30000);

test("closing a connection ends the follows it started", async () => {
  const server = made();
  const addr = session();
  const conn = server.connection();
  const cursor = (await sent(conn, { id: 1, op: "open", ...addr })).ok.cursor;
  const one = sent(conn, { id: "f-1", op: "follow", ...addr, cursor, wait_ms: 20000 });
  const two = sent(conn, { id: "f-2", op: "follow", ...addr, cursor, wait_ms: 20000 });
  await sleep(200);
  expect(server.waiting()).toBe(true);
  const at = Date.now();
  conn.close();
  expect(server.waiting()).toBe(false);
  expect((await one).error?.code).toBe("cancelled");
  expect((await two).error?.code).toBe("cancelled");
  expect(Date.now() - at).toBeLessThan(1000);
}, 30000);

test("the daemon lets go of a follow whose connection closed, and idles out", async () => {
  const h = mkdtempSync(join(tmpdir(), "thc-"));
  homes.push(h);
  const env = daemonEnv(h, 500);
  const addr = session();
  const open = await rpcRun(env, { op: "open", ...addr });
  const pid = (await rpcRun(env, { op: "hello" })).reply?.ok?.pid;
  expect(open.reply?.ok?.cursor).toBeTruthy();
  const p = await daemonPaths(h);
  const c = connect(p.sock);
  c.on("error", () => {});
  await new Promise((r) => c.once("connect", r));
  c.write(`${JSON.stringify({ id: "f", v: 1, op: "follow", ...addr, cursor: open.reply.ok.cursor, wait_ms: 25000 })}\n`);
  await sleep(300);
  c.destroy();
  // With the follow still held the daemon would stay for its 25 s.
  for (let i = 0; i < 160 && pid && alive(pid); i++) await sleep(50);
  expect(pid > 0 && !alive(pid)).toBe(true);
  expect(existsSync(p.sock)).toBe(false);
}, 30000);

test("a deadline shorter than a follow's wait answers timeout at the deadline", async () => {
  const addr = session();
  const cursor = (await S.ask({ op: "open", ...addr }))?.ok?.cursor;
  const at = Date.now();
  const r = await S.ask({ op: "follow", ...addr, cursor, wait_ms: 20000, deadline_ms: 300 });
  expect(r?.ok?.woke).toBe("timeout");
  expect(Date.now() - at).toBeLessThan(3000);
  expect((await S.ask({ op: "follow", ...addr, cursor, wait_ms: 0, deadline_ms: 0 }))?.error?.code).toBe("bad_request");
  expect((await S.ask({ op: "follow", ...addr, cursor, wait_ms: 0, deadline_ms: DEADLINE_MAX + 1 }))?.error?.code).toBe("bad_request");
}, 30000);

test("a read past its deadline answers what it has, marked partial; calls past it answers timeout", async () => {
  // An extractor that never answers: a stand-in sh on the PATH that sleeps.
  const bin = mkdtempSync(join(tmpdir(), "threads-slow-"));
  const real = Bun.which("sh");
  writeFileSync(join(bin, "sh"), `#!${real}\nexec sleep 5\n`, { mode: 0o755 });
  // runMs: the stand-in is ended a second in, so the test leaves no process behind.
  const server = made({ runMs: 1000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const conn = server.connection();
  const addr = session();
  const at = Date.now();
  const open = await sent(conn, { id: 1, op: "open", ...addr, deadline_ms: 200 });
  expect(Date.now() - at).toBeLessThan(5000);
  expect(open.ok?.loaded).toBe(false);
  expect(open.ok?.partial).toBe(true);
  expect(open.ok?.cursor).toBeTruthy();
  const calls = await sent(conn, { id: 2, op: "calls", ...addr, ids: ["toolu_x"], deadline_ms: 200 });
  expect(calls.error?.code).toBe("timeout");
  expect(calls.error?.retry).toBe("later");
  // A read that ends inside its deadline is not partial.
  const whole = await S.ask({ op: "open", ...addr, deadline_ms: 20000 });
  expect(whole?.ok?.loaded).toBe(true);
  expect(whole?.ok?.partial).toBe(undefined);
}, 30000);

test("an error says whether to try again: a failed read is read_failed with retry later", async () => {
  const bin = mkdtempSync(join(tmpdir(), "threads-fail-"));
  const real = Bun.which("sh");
  writeFileSync(join(bin, "sh"), `#!${real}\necho "no such reader" >&2\nexit 3\n`, { mode: 0o755 });
  const server = made({ env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const r = JSON.parse(await server.handle(JSON.stringify({ id: 1, v: 1, op: "open", ...session() })));
  expect(r.error?.code).toBe("read_failed");
  expect(r.error?.retry).toBe("later");
  // Every code has a retry value, one of the three.
  for (const code of CODES) {
    expect(["no", "later", "restart"]).toContain(RETRY[code]);
    expect(failure(1, code, "x").error.retry).toBe(RETRY[code]);
  }
  expect(RETRY.bad_cursor).toBe("restart");
}, 30000);

test("the mod reads what a server can do from its hello, and from an older server's ops list", async () => {
  const line = await made().handle(JSON.stringify({ id: 1, v: 1, op: "hello", hash: "dev" }));
  const h = parseServerHello(line, "dev");
  expect(h.ok).toBe(true);
  expect(Object.keys(h.caps).sort()).toEqual([...OPS].sort());
  expect(h.caps.cancel).toEqual({ rev: 1 });
  // A server from before capabilities: its ops, each as revision 1, and so no cancel.
  const old = JSON.stringify({ id: 1, v: 1, ok: { server: "agent-threads", v: 1, hash: "dev", gen: "g", node: "22.12.0", pid: 7, cap: 1048576, ops: ["hello", "open", "turns", "turn", "detail", "calls", "follow"] } });
  const o = parseServerHello(old, "dev");
  expect(o.ok).toBe(true);
  expect(o.caps.follow).toEqual({ rev: 1 });
  expect(o.caps.cancel).toBe(undefined);
  // The mod speaks version 1: a reply in another version is not taken.
  expect(parseServerHello(await made().handle(JSON.stringify({ id: 1, op: "hello", versions: [2] })), "dev")).toEqual({ ok: false, why: "version" });
});
