// bun test: what one appended write costs a local pane, counted without a Herdr window, on the
// local reader and through this computer's session server over its WebSocket (the beta switch).
// Herdr's folder watcher is stood in for by the call it makes when the session's file changes
// (fileWritten). Counted for each write: reads the pane starts, messages and bytes it parses,
// requests it sends, turns it puts in place again, and draws it asks for.
// THREADS_COUNT_PRINT=1 prints the table.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, paneWith, localMachine, wsLog, wsSockets, app, H, state } from "./render-harness.js";

setup();

const SETTINGS = join(app, "data/agent-threads/settings.json");
const WRITES = 12;

let views = [];
afterEach(async () => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 40 && H.local?.terms?.size; i++) await sleep(50);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(25); }
  return Boolean(f());
}
const msg = (e) => { try { return JSON.parse(e.data); } catch { return {}; } };
const settled = (v) => Boolean(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving);

// One running turn, written a line at a time: its prompt, then a reply that grows.
const at = (k) => new Date(Date.UTC(2026, 10, 6, 12, 0, k)).toISOString();
const promptLine = () => `${JSON.stringify({ type: "user", uuid: "wc-u", timestamp: at(0), sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: "Price every line of the cart" } })}\n`;
const replyLine = (k) => `${JSON.stringify({ type: "assistant", uuid: `wc-a-${k}`, timestamp: at(k), sessionId: "s", message: { id: `wc-m-${k}`, role: "assistant", content: [{ type: "text", text: `Line ${k} costs 4.20. ${"The cart line is priced from the list. ".repeat(20)}` }], usage: { input_tokens: 3, output_tokens: 9 } } })}\n`;

// Appends WRITES lines to file, the watcher's call after each, and counts what the pane did.
async function count(server) {
  localMachine();
  // Written either way: with no file the server is the default.
  H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: server })}\n`;
  const file = fixture("--only", "3");
  const { v, cx } = await paneWith(file, (_cx, v) => { v.wsBackoff = [20, 40, 80]; }, 0);
  views.push(v);
  const ready = () => settled(v) && (!server || (v.current()?.srv === true && wsLog.some((e) => e.kind === "write" && msg(e).op === "subscribe")));
  expect(await waitFor(ready)).toBe(true);
  await sleep(300);
  const s = v.current();
  const n = { reads: 0, pulls: 0, draws: 0, placed: 0, same: 0 };
  const read = v.read.bind(v);
  v.read = (...a) => { if (!v.reading) n.reads++; return read(...a); };
  const pull = v.serverPull.bind(v);
  v.serverPull = async (...a) => {
    n.pulls++;
    const was = [...s.turns];
    const text = was.map((t) => JSON.stringify([t.v, t.prompt, t.after?.length ?? 0, t.tools]));
    const r = await pull(...a);
    s.turns.forEach((t, i) => {
      if (t === was[i]) return;
      n.placed++;
      if (text[i] === JSON.stringify([t.v, t.prompt, t.after?.length ?? 0, t.tools])) n.same++;
    });
    return r;
  };
  cx.notifyHook = () => { n.draws++; };
  const ws0 = wsLog.length;
  const log0 = H.log.length;
  appendFileSync(file, promptLine());
  for (let k = 1; k <= WRITES; k++) {
    const want = s.version;
    appendFileSync(file, replyLine(k));
    // Herdr's watcher sees the write a moment after the server's own does.
    await sleep(15);
    (v.fileWritten ?? v.read).call(v, cx);
    expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
    await sleep(120);
  }
  expect(await waitFor(() => settled(v))).toBe(true);
  await sleep(300);
  const ws = wsLog.slice(ws0);
  const got = ws.filter((e) => e.kind === "read");
  const sent = ws.filter((e) => e.kind === "write");
  const per = (x) => Math.round((x / WRITES) * 100) / 100;
  return {
    reads: per(n.reads), pulls: per(n.pulls), draws: per(n.draws),
    execs: per(H.log.slice(log0).filter((e) => String(e[0]).startsWith("exec")).length),
    pushes: per(got.filter((e) => msg(e).push != null).length),
    replies: per(got.filter((e) => msg(e).push == null).length),
    parsed: Math.round(got.reduce((a, e) => a + e.data.length, 0) / WRITES),
    asks: per(sent.filter((e) => msg(e).op === "turns").length),
    acks: per(sent.filter((e) => msg(e).op === "ack").length),
    placed: per(n.placed), same: per(n.same),
    last: s.turns.at(-1)?.after?.length ?? null,
  };
}

test("one appended write, through the server: one push, one read, no request, and no turn put in place twice", async () => {
  const r = await count(true);
  if (process.env.THREADS_COUNT_PRINT) console.log("server", JSON.stringify(r));
  // The push stands for the read: nothing is asked of the server again for the same write.
  expect(r.asks).toBeLessThanOrEqual(0.2);
  expect(r.replies).toBeLessThanOrEqual(0.2);
  expect(r.pulls).toBeLessThanOrEqual(1.2);
  expect(r.draws).toBeLessThanOrEqual(1.2);
  expect(r.same).toBeLessThanOrEqual(0.2);
  expect(r.pushes).toBeGreaterThanOrEqual(1);
}, 90000);

test("a push that ends where the pane already is starts no read, asks nothing and draws nothing", async () => {
  localMachine();
  H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: true })}\n`;
  const file = fixture("--only", "3");
  const { v, cx } = await paneWith(file, (_cx, v) => { v.wsBackoff = [20, 40, 80]; }, 0);
  views.push(v);
  const subscribed = () => wsLog.some((e) => e.kind === "write" && msg(e).op === "subscribe");
  expect(await waitFor(() => settled(v) && v.current()?.srv === true && subscribed())).toBe(true);
  const s = v.current();
  const want = s.version;
  appendFileSync(file, promptLine());
  expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
  await sleep(200);
  const push = msg(wsLog.filter((e) => e.kind === "read" && msg(e).push != null && msg(e).ok?.turns).at(-1));
  const turns = [...s.turns];
  const asked = () => wsLog.filter((e) => e.kind === "write" && msg(e).op === "turns").length;
  const asks = asked();
  let draws = 0;
  cx.notifyHook = () => { draws++; };
  // The same push once more, with no read out: dropped where it comes in.
  v.wsPushed(s, push, cx);
  expect(v.reading).toBe(false);
  expect(v.wsPush ?? null).toBeNull();
  expect(draws).toBe(0);
  // Held from while a read was out, which brought its turns: the next read takes nothing.
  v.wsPush = { since: push.since, ok: push.ok, file: s.file };
  v.read(cx);
  expect(await waitFor(() => settled(v))).toBe(true);
  await sleep(150);
  expect(asked()).toBe(asks);
  expect(s.turns.every((t, i) => t === turns[i])).toBe(true);
  // The watcher's call while the server pushes asks nothing either.
  v.fileWritten(cx);
  expect(v.reading).toBe(false);
  await sleep(150);
  expect(asked()).toBe(asks);
}, 60000);

// A pane on this computer's server, loaded and with its subscribe answered.
async function followed() {
  localMachine();
  H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: true })}\n`;
  const file = fixture("--only", "3");
  const { v, cx } = await paneWith(file, (_cx, v) => { v.wsBackoff = [20, 40, 80]; }, 0);
  views.push(v);
  expect(await waitFor(() => settled(v) && v.current()?.srv === true && v.wsPushing())).toBe(true);
  await sleep(300);
  expect(await waitFor(() => settled(v))).toBe(true);
  const asked = () => wsLog.filter((e) => e.kind === "write" && msg(e).op === "turns").length;
  return { v, cx, file, s: v.current(), link: globalThis.__agentThreadsWindow.ws, asked };
}

test("a turn or status change in the terminal asks nothing while the server pushes, and asks once no push came for it", async () => {
  const { v, cx, asked } = await followed();
  v.poll(cx);
  await sleep(100);
  expect(await waitFor(() => settled(v))).toBe(true);
  const asks = asked();
  state.terminals[0].status = "working";
  v.poll(cx);
  await sleep(150);
  expect(asked()).toBe(asks);
  expect(v.wsOwed).toBeTruthy();
  // The wait ran out with no push (the server read nothing new, or could not): the pane asks.
  cx.flush(500);
  expect(v.wsOwed).toBeNull();
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
}, 60000);

test("a push that comes while the pane waits ends the wait: nothing is asked when the wait's time is up", async () => {
  const { v, cx, file, s, asked } = await followed();
  const asks = asked();
  const want = s.version;
  v.fileWritten(cx);
  expect(v.wsOwed).toBeTruthy();
  appendFileSync(file, promptLine());
  expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
  expect(v.wsOwed).toBeNull();
  cx.flush(500);
  await sleep(150);
  expect(asked()).toBe(asks);
}, 60000);

test("a change heard of just after a push is waited on too, and asked for when no push comes for it", async () => {
  const { v, cx, file, s, asked } = await followed();
  const want = s.version;
  appendFileSync(file, promptLine());
  expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
  const asks = asked();
  // A second write the server's watcher missed: only the pane's own watcher tells of it.
  v.fileWritten(cx);
  expect(v.wsOwed).toBeTruthy();
  expect(v.reading).toBe(false);
  cx.flush(500);
  expect(v.wsOwed).toBeNull();
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
}, 60000);

test("a run of writes whose pushes come before the watcher's calls asks once, after the last", async () => {
  const { v, cx, file, s, asked } = await followed();
  const asks = asked();
  appendFileSync(file, promptLine());
  for (let k = 1; k <= 4; k++) {
    const want = s.version;
    appendFileSync(file, replyLine(k));
    expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
    // The push of this write ended the wait the write before it left.
    expect(v.wsOwed).toBeNull();
    v.fileWritten(cx);
    expect(v.wsOwed).toBeTruthy();
  }
  expect(cx.timers.filter((x) => x.ms === 500).length).toBe(4);
  cx.flush(500);
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
  await sleep(150);
  expect(asked()).toBe(asks + 1);
}, 60000);

test("a late push that ends where the pane already is leaves the wait for a later write standing", async () => {
  const { v, cx, file, s, asked } = await followed();
  const want = s.version;
  appendFileSync(file, promptLine());
  expect(await waitFor(() => settled(v) && s.version > want)).toBe(true);
  await sleep(200);
  const push = msg(wsLog.filter((e) => e.kind === "read" && msg(e).push != null && msg(e).ok?.turns).at(-1));
  const asks = asked();
  v.fileWritten(cx);
  const owed = v.wsOwed;
  expect(owed).toBeTruthy();
  // The push of the earlier write once more: it brings nothing, so it answers nothing.
  v.wsPushed(s, push, cx);
  expect(v.wsOwed).toBe(owed);
  cx.flush(500);
  expect(v.wsOwed).toBeNull();
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
}, 60000);

test("a server that stops answering: the watcher's change has the pane ask once the wait is up", async () => {
  const { v, cx, file, asked } = await followed();
  const asks = asked();
  const sock = wsSockets.at(-1);
  sock.hold(true);
  appendFileSync(file, promptLine());
  v.fileWritten(cx);
  await sleep(200);
  expect(asked()).toBe(asks);
  cx.flush(500);
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(v.reading).toBe(true);
  sock.hold(false);
  expect(await waitFor(() => settled(v))).toBe(true);
}, 60000);

test("not followed by pushes, the watcher's change is read at once: a subscribe not answered, a link not up, an OpenCode session", async () => {
  const { v, cx, s, link, asked } = await followed();
  // The server never answered the subscribe (or refused it): no id, so no push can come.
  const sub = link.subs.get(v);
  const id = sub.id;
  sub.id = null;
  expect(v.wsPushing()).toBe(false);
  let asks = asked();
  v.fileWritten(cx);
  expect(v.wsOwed ?? null).toBeNull();
  expect(await waitFor(() => asked() === asks + 1)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
  sub.id = id;
  expect(v.wsPushing()).toBe(true);
  // The link is connecting again.
  link.state = "retrying";
  expect(v.wsPushing()).toBe(false);
  link.state = "up";
  // The server watches no file for an OpenCode session: it reads the database on a timer.
  const file = s.file;
  s.file = "/tmp/acme/opencode.db#ses_1";
  expect(v.wsPushing()).toBe(false);
  s.file = file;
  // A status change reads at once too, when no push will bring it.
  sub.id = null;
  v.poll(cx);
  await sleep(100);
  expect(await waitFor(() => settled(v))).toBe(true);
  asks = asked();
  state.terminals[0].status = "working";
  v.poll(cx);
  expect(v.reading).toBe(true);
  expect(await waitFor(() => asked() > asks)).toBe(true);
  expect(await waitFor(() => settled(v))).toBe(true);
  sub.id = id;
}, 60000);

test("one appended write, with the local reader: counted for comparison", async () => {
  const r = await count(false);
  if (process.env.THREADS_COUNT_PRINT) console.log("local", JSON.stringify(r));
  expect(r.pushes).toBe(0);
  expect(r.reads).toBeGreaterThanOrEqual(1);
}, 90000);
