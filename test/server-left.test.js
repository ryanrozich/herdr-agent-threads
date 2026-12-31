// bun test: the session server ends also when the panes that read from it are gone and their
// WebSocket is still open. Herdr keeps a pane's socket when the pane's code is replaced by a version
// that does not know it, and the pane's subscription on it counts as a reader. So a server
// that has had no request for its idle time asks whether anyone is there: the window's link
// answers, also while the window rests, and a server that gets no answer ends. A client that did
// not say it answers is taken to be there. With the real daemon and the real link (wslink.js).
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { V, check } from "../mods/agent-threads/server/protocol.js";
import { WsLink } from "../mods/agent-threads/wslink.js";
import { daemonEnv, daemonPaths, root, sleep, startDaemon, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

// Longer than it takes to connect and follow, on a slow machine too.
const IDLE = 1200;
const homes = [];
const open = [];
afterAll(async () => { for (const ws of open) ws.close(); await stopDaemons(homes); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const ends = async (pid, ms) => { for (const end = Date.now() + ms; Date.now() < end && alive(pid);) await sleep(25); return !alive(pid); };

// A daemon with a home of its own, the file that says where its WebSocket is, and a session to
// follow. The file is looked for, and not rpc.sh asked again and again: on a slow machine those
// processes take longer than the idle time.
async function daemon() {
  const home = mkdtempSync(join(tmpdir(), "threads-left-"));
  homes.push(home);
  const at = (await daemonPaths(home)).ws;
  startDaemon(daemonEnv(home, IDLE));
  let info = null;
  for (const end = Date.now() + 30000; !info && Date.now() < end;) { await sleep(10); try { info = JSON.parse(readFileSync(at, "utf8")); } catch { /* not there yet, or half written */ } }
  expect(info?.pid).toBeGreaterThan(0);
  const file = join(home, "session.jsonl");
  copyFileSync(join(root, "test/fixtures/session.jsonl"), file);
  return { pid: info.pid, info, addr: { file, harness: "claude" } };
}
// A WebSocket as Herdr gives one: read() for the next message, write(), close(). Once pane.gone is
// set nothing that was asked of it comes back, as for a pane whose code no longer runs.
const herdrSocket = (pane) => (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  open.push(ws);
  const got = [];
  const waits = [];
  const next = () => { while (!pane.gone && got.length && waits.length) waits.shift().yes(got.shift()); };
  ws.onmessage = (m) => { got.push(m.data); next(); };
  ws.onclose = () => { if (!pane.gone) for (const w of waits.splice(0)) w.no(new Error("closed")); };
  ws.onerror = () => reject(new Error("no connection"));
  ws.onopen = () => resolve({ read: () => new Promise((yes, no) => { waits.push({ yes, no }); next(); }), write: async (t) => { pane.sent?.push(JSON.parse(t)); ws.send(t); }, close: () => ws.close() });
});
// A window's link that follows the session.
async function follow(d, pane) {
  const link = new WsLink({ info: async () => d.info, connect: herdrSocket(pane), sleep, spawn: (f) => { f(); } });
  expect(await link.start()).toBe(true);
  let turns = 0;
  link.subscribe("a pane", { addr: d.addr, cursor: () => null, push: () => { turns++; }, lost() {} });
  for (let i = 0; i < 400 && !turns; i++) await sleep(25);
  expect(turns).toBeGreaterThan(0);
  return link;
}

test("the server ends though the socket of a pane whose code no longer runs is still open", async () => {
  const d = await daemon();
  const pane = { gone: false };
  await follow(d, pane);
  pane.gone = true;
  expect(await ends(d.pid, 5 * IDLE)).toBe(true);
});

test("a pane that is there keeps the server, on screen and while its window rests", async () => {
  const d = await daemon();
  const pane = { gone: false, sent: [] };
  const link = await follow(d, pane);
  expect(await ends(d.pid, 2.5 * IDLE)).toBe(false);
  link.rest(true);
  pane.sent.length = 0;
  expect(await ends(d.pid, 2.5 * IDLE)).toBe(false);
  // Its answers acknowledge no push: a resting window holds those.
  expect(pane.sent.length).toBeGreaterThan(0);
  for (const m of pane.sent) expect(m).toEqual({ v: V, op: "ack", upto: 0 });
  link.close();
  expect(await ends(d.pid, 5 * IDLE)).toBe(true);
});

test("one pane of two that is there keeps the server", async () => {
  const d = await daemon();
  const pane = { gone: false };
  await follow(d, pane);
  pane.gone = true;
  const link = await follow(d, { gone: false });
  expect(await ends(d.pid, 2.5 * IDLE)).toBe(false);
  link.close();
  expect(await ends(d.pid, 5 * IDLE)).toBe(true);
});

// A client with no link of the mod's: what it was sent, and send(). It reads all and answers nothing.
async function client(d, hello = {}) {
  const ws = new WebSocket(`ws://${d.info.host}:${d.info.port}/`);
  open.push(ws);
  const got = [];
  ws.onmessage = (m) => got.push(JSON.parse(m.data));
  await new Promise((yes) => { ws.onopen = yes; });
  const c = { got, send: (m) => ws.send(JSON.stringify({ v: V, ...m })), close: () => ws.close(), asked: () => got.filter((m) => "ask" in m), said: (id) => got.find((m) => m.id === id), when: async (f) => { for (let i = 0; i < 400 && !f(); i++) await sleep(25); expect(Boolean(f())).toBe(true); } };
  c.send({ id: "h", op: "hello", token: d.info.token, ...hello });
  await c.when(() => c.said("h"));
  return c;
}
const subscribe = async (c, d) => { c.send({ id: "s", op: "subscribe", ...d.addr, cursor: null }); await c.when(() => c.got.some((m) => m.push === 1)); };

test("a client that did not say it answers is asked nothing, and keeps the server while it is connected", async () => {
  const d = await daemon();
  const c = await client(d);
  await subscribe(c, d);
  // One that is gone beside it, which could be asked: the first is there all the same.
  const gone = await client(d, { answers: true });
  await subscribe(gone, d);
  expect(await ends(d.pid, 2.5 * IDLE)).toBe(false);
  expect([...c.asked(), ...gone.asked()]).toEqual([]);
  c.close();
  expect(await ends(d.pid, 5 * IDLE)).toBe(true);
  expect(gone.asked()).toEqual([{ v: 1, ask: "there" }]);
});

test("a client that follows a session, or asks for anything, while the server asks the others keeps it", async () => {
  const d = await daemon();
  const other = await client(d, { answers: true });
  const gone = await client(d, { answers: true });
  await subscribe(gone, d);
  await gone.when(() => gone.asked().length === 1);
  other.send({ id: "o", op: "open", ...d.addr });
  await gone.when(() => gone.asked().length === 2);
  await subscribe(other, d);
  // Holding no subscription until now, it was not asked. From now on it is.
  expect(other.asked()).toEqual([]);
  await other.when(() => other.asked().length === 1);
  expect(await ends(d.pid, 5 * IDLE)).toBe(true);
});

test("hello takes answers in both versions, and only as a boolean", () => {
  for (const v of [1, 2]) {
    expect(check({ id: 1, v, op: "hello", answers: true })).toBe(null);
    expect(check({ id: 1, v, op: "hello", answers: "yes" })?.code).toBe("bad_request");
  }
});
