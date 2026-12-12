// bun test: this computer's sessions read through its own session server over a WebSocket
// (slice 2, phase 4), by the settings card's switch "Read this computer's sessions through the
// server" (serverLocal in settings.json, on unless it holds false: test/local-default.test.js
// has the default itself). Off, a local pane reads as it always has and opens no WebSocket. On,
// the mod starts the server here as a background terminal (as it does on another machine),
// reads its port and token (core/rpc.sh --ws),
// connects once for the window, and a local pane reads its session through it (turns) and
// follows it by the server's pushes (subscribe). A server that cannot start, or a connection
// that drops and cannot come back, leaves the pane on the reader it always had.
// The WebSocket is the harness's stand-in for gpui-kit's, as measured: a ninth unread message
// closes it, a write's promise settles 60 ms late, and nothing reconnects by itself. The
// server is the real one (server/daemon.js), run in a home of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, paneWith, localMachine, ownOf, wsSockets, wsLog, wsOpts, app, theme, H } from "./render-harness.js";
import { refBuild } from "./server-harness.js";

setup();

const SETTINGS = join(app, "data/agent-threads/settings.json");
const LABEL = "Read this computer's sessions through the server";

let views = [];
afterEach(async () => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  // The servers this test started here: each is a terminal's program (hcRun), ended by its pid.
  for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 40 && H.local?.terms?.size; i++) await sleep(50);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(25); }
  return Boolean(f());
}
const msg = (e) => { try { return JSON.parse(e.data); } catch { return {}; } };
const written = (op) => wsLog.filter((e) => e.kind === "write" && msg(e).op === op);
const turnsOf = (s) => (s?.turns ?? []).map((t) => [t.n, t.prompt, t.tools, t.after?.length ?? 0]);
// What the reader makes of the file now (test/server-harness.js refBuild, the read loop over
// the same extractor), to hold a pane's turns against.
const expected = (file) => turnsOf(refBuild(file, "claude"));
// One whole turn (a prompt, its reply, its end) with ids of its own, made up.
function turnText(k) {
  const at = new Date(Date.UTC(2026, 10, 6, 11, k, 0)).toISOString();
  const lines = [
    { type: "user", uuid: `wl-u-${k}`, timestamp: at, sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: `Price the cart line ${k}` } },
    { type: "assistant", uuid: `wl-a-${k}`, timestamp: at, sessionId: "s", message: { id: `wl-m-${k}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `Line ${k} costs 4.20.` }], usage: { input_tokens: 3, output_tokens: 9 } } },
    { type: "system", subtype: "turn_duration", durationMs: 900, uuid: `wl-d-${k}`, timestamp: at, sessionId: "s" },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

// The switch on in settings.json, as the card writes it.
const switchOn = () => { H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: true })}\n`; };
// A local pane on file, with a short reconnect schedule.
async function localPane(file, prep) {
  const { v, cx } = await paneWith(file, (cx, v) => { v.wsBackoff = [20, 40, 80, 160, 320, 640]; prep?.(cx, v); }, 0);
  views.push(v);
  return { v, cx };
}
const settled = (v) => Boolean(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving);
// Read through the server and following it: loaded, read through it, and subscribed.
const onServer = (v, subs = 1) => settled(v) && v.current()?.srv === true && written("subscribe").length >= subs;

test("off in the settings: the card has the switch under Session server, off, and a local pane reads as before with no WebSocket", async () => {
  localMachine();
  // As the card writes it when the switch is turned off; with no file the server is the default.
  H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: false })}\n`;
  const file = fixture("--only", "3");
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => settled(v))).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().srv ?? false).toBe(false);
  expect(v.current().error ?? null).toBeNull();
  expect(wsSockets.length).toBe(0);
  expect(wsLog).toEqual([]);
  expect(H.log.filter((e) => e[0] === "exec-local")).toEqual([]);
  expect(H.terminalStarts).toEqual([]);
  // The card: a Session server section with the switch, off.
  v.width = 545; v.paneW = 573; v.rootH = 700;
  v.action("settings", cx);
  H.rec = [];
  v.settingsCard(theme);
  const card = H.rec;
  H.rec = null;
  const strs = card.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(strs).toContain("Session server");
  expect(strs).not.toContain("Beta");
  expect(strs).toContain(LABEL);
  expect(strs.indexOf(LABEL)).toBeGreaterThan(strs.indexOf("Session server"));
  const own = ownOf(card, "th-set-server");
  expect(own.length > 0).toBe(true);
  expect(own.some((e) => e[0] === "justify_end")).toBe(false);
}, 60000);

test("on, with a server that cannot start: the pane reads with the local reader, as before", async () => {
  localMachine();
  switchOn();
  // Herdr refuses to start the server's terminal here.
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  const file = fixture("--only", "3");
  const { v } = await localPane(file);
  expect(await waitFor(() => settled(v) && H.terminalStarts.some((s) => s.on == null))).toBe(true);
  expect(H.terminalStarts.filter((s) => s.on == null).map((s) => s.argv.slice(-1))).toEqual([["--daemon"]]);
  expect(await waitFor(() => settled(v))).toBe(true);
  expect(v.current().srv ?? false).toBe(false);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(wsSockets.length).toBe(0);
}, 60000);

test("on: every request's reply is read while its write's promise has not settled", async () => {
  localMachine();
  switchOn();
  // Each request's write settles only once its reply has been read (wsOpts.afterReply), however
  // long the server takes: a link that waited for a write before reading would get no reply.
  wsOpts.afterReply = true;
  const file = fixture("--only", "3");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  const reqs = wsLog.filter((e) => e.kind === "write" && msg(e).id != null).map((e) => ({ id: msg(e).id, op: msg(e).op, sock: e.sock }));
  expect(reqs.map((r) => r.op)).toContain("hello");
  expect(reqs.map((r) => r.op)).toContain("turns");
  expect(reqs.map((r) => r.op)).toContain("subscribe");
  const at = (kind, id, sock) => wsLog.find((e) => e.kind === kind && e.sock === sock && msg(e).id === id)?.t ?? Number.POSITIVE_INFINITY;
  // The subscribe may have just gone out when the pane counts as following: every reply is in
  // once each write has settled.
  expect(await waitFor(() => reqs.every((r) => at("settled", r.id, r.sock) < Number.POSITIVE_INFINITY), 10000)).toBe(true);
  expect(reqs.filter((r) => !(at("read", r.id, r.sock) <= at("settled", r.id, r.sock)))).toEqual([]);
  // And it follows: an appended turn comes through the same link.
  appendFileSync(file, turnText(300));
  expect(await waitFor(() => settled(v) && v.current().turns.length === expected(file).length)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(wsSockets.length).toBe(1);
}, 60000);

test("on: 20 appends while the pane is too busy to read do not close the connection, and come in batches", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "2");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const before = v.current().turns.length;
  const sock = wsSockets[0];
  sock.hold(true);
  for (let k = 0; k < 20; k++) { appendFileSync(file, turnText(k)); await sleep(40); }
  await sleep(1500);
  expect(sock.closed).toBe(false);
  expect(sock.peak).toBeLessThanOrEqual(8);
  sock.hold(false);
  expect(await waitFor(() => settled(v) && v.current().turns.length === before + 20)).toBe(true);
  expect(sock.closed).toBe(false);
  expect(wsSockets.length).toBe(1);
  const pushes = wsLog.filter((e) => e.kind === "read" && msg(e).push != null);
  expect(pushes.length).toBeGreaterThan(0);
  expect(pushes.length).toBeLessThan(20);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("on: a server that restarts is connected to again, and no turn written meanwhile is lost", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "2");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const before = v.current().turns.length;
  // The server ends (its terminal's program), and three turns are written while it is down.
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  await waitFor(() => wsSockets[0]?.closed, 5000);
  for (let k = 0; k < 3; k++) appendFileSync(file, turnText(100 + k));
  expect(await waitFor(() => wsSockets.length >= 2 && onServer(v, 2) && v.current().turns.length === before + 3, 30000)).toBe(true);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(H.terminalStarts.filter((s) => s.on == null).length).toBe(2);
}, 60000);

test("on: a connection that drops and cannot come back leaves the pane on the local reader, its turns whole", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  // From now on Herdr refuses to start the server again, and the running one ends.
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  expect(await waitFor(() => settled(v) && v.current().srv === false, 30000)).toBe(true);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
  // The local reader goes on from there.
  appendFileSync(file, turnText(200));
  v.read(cx);
  expect(await waitFor(() => settled(v) && v.current().turns.length === expected(file).length)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("on, with Herdr's terminals given an XDG_RUNTIME_DIR the window's own calls do not have: the pane still reads through the server", async () => {
  // As on macOS: the core gives the server's terminal an XDG_RUNTIME_DIR, while the app's own
  // calls (hello, --ws) have none. A short folder, so the socket path stays under 100 bytes.
  const xdg = realpathSync(mkdtempSync("/tmp/thx-"));
  try {
    localMachine({ termEnv: { XDG_RUNTIME_DIR: xdg } });
    switchOn();
    const file = fixture("--only", "3");
    const { v } = await localPane(file);
    expect(await waitFor(() => onServer(v), 20000)).toBe(true);
    expect(turnsOf(v.current())).toEqual(expected(file));
    expect(H.terminalStarts.filter((s) => s.on == null).length).toBe(1);
    expect(wsSockets.length).toBe(1);
  } finally {
    for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
    for (let i = 0; i < 40 && H.local?.terms?.size; i++) await sleep(50);
    rmSync(xdg, { recursive: true, force: true });
  }
}, 60000);

test("on: a push older than the pane's cursor is not taken, so the pane keeps its newest turn", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "2");
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const before = v.current().turns.length;
  // One turn written: its push brings the pane from its cursor to the next.
  appendFileSync(file, turnText(300));
  expect(await waitFor(() => settled(v) && v.current().turns.length === before + 1)).toBe(true);
  const pushes = wsLog.filter((e) => e.kind === "read" && msg(e).push != null && msg(e).ok);
  expect(pushes.length).toBeGreaterThan(0);
  const old = msg(pushes.at(-1));
  // A second turn: the pane moves on past that push.
  appendFileSync(file, turnText(301));
  expect(await waitFor(() => settled(v) && v.current().turns.length === before + 2)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  // The older push read late (it waited in a read already out): the pane is not taken back.
  v.wsPush = { since: old.since, ok: old.ok, file: v.current().file };
  v.read(cx);
  await sleep(300);
  expect(await waitFor(() => settled(v))).toBe(true);
  expect(v.current().turns.length).toBe(before + 2);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("on, then off: the window lets its connection go, and no server is started again here", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(H.terminalStarts.filter((s) => s.on == null).length).toBe(1);
  // The card's switch, written to settings.json as on disk.
  H.keepSettings = true;
  v.action("serverLocal", cx);
  expect(await waitFor(() => settled(v) && v.current().srv === false)).toBe(true);
  expect(v.serverLocal).toBe(false);
  // The server ends (as it does after its idle time once nothing follows through it).
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  await waitFor(() => wsSockets[0]?.closed, 5000);
  await sleep(1500);
  expect(wsSockets[0].closed).toBe(true);
  expect(wsSockets.length).toBe(1);
  expect(H.terminalStarts.filter((s) => s.on == null).length).toBe(1);
  expect(globalThis.__agentThreadsWindow?.ws ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("on: falling back to the local reader keeps the pane's turns shown until the reader has read the file again", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const shown = turnsOf(v.current());
  expect(shown.length).toBeGreaterThan(0);
  // The local reader takes a while for each chunk, and the server cannot come back.
  H.extractHook = async () => { await sleep(150); return null; };
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  let least = shown.length;
  let card = false;
  const look = () => {
    const s = v.current();
    least = Math.min(least, s.turns.length);
    if (!s.loaded && s.turns.length === 0) card = true;
    return settled(v) && s.srv === false;
  };
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  expect(await waitFor(look, 30000)).toBe(true);
  expect(least).toBe(shown.length);
  expect(card).toBe(false);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("on: a server that answers again after a fallback takes the pane back with its turns shown throughout", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  // The server ends and cannot start again: the pane falls back to the local reader.
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  expect(await waitFor(() => settled(v) && v.current().srv === false, 30000)).toBe(true);
  const shown = turnsOf(v.current());
  expect(shown).toEqual(expected(file));
  // It can start again, and the time before a link that went down is opened again has passed.
  H.hcRunHook = null;
  globalThis.__agentThreadsWindow.ws.downAt = 0;
  let least = shown.length;
  let card = false;
  const look = () => {
    const s = v.current();
    least = Math.min(least, s.turns.length);
    if (!s.loaded) card = true;
    return onServer(v, 2);
  };
  // On a busy machine the server can take longer to start than the link waits, and the link
  // goes down again: the wait is passed once more, and the pane reads again.
  const again = () => {
    const link = globalThis.__agentThreadsWindow.ws;
    if (link?.state === "down" && !v.reading) { link.downAt = 0; v.read(cx); }
    return look();
  };
  v.read(cx);
  expect(await waitFor(again, 60000)).toBe(true);
  expect(least).toBe(shown.length);
  expect(card).toBe(false);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
  // And it follows through the server from there.
  appendFileSync(file, turnText(400));
  expect(await waitFor(() => settled(v) && v.current().turns.length === expected(file).length)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 90000);

test("on: a fallback read that finds the transcript gone keeps the pane's turns and marks it missing", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const shown = turnsOf(v.current());
  expect(shown.length).toBeGreaterThan(0);
  // The server cannot come back, and the transcript is gone by the time the local reader reads.
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  rmSync(file);
  expect(await waitFor(() => settled(v) && v.current().missing === true, 30000)).toBe(true);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(shown);
}, 60000);

test("on: a transcript that comes back after a fallback read found it gone is read again from its start", async () => {
  localMachine();
  switchOn();
  // The newest prompt is still open: its reply is written after the transcript comes back.
  const [prompt, ...reply] = turnText(300).trimEnd().split("\n");
  const file = fixture("--only", "3");
  appendFileSync(file, `${prompt}\n`);
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const shown = turnsOf(v.current());
  const held = readFileSync(file, "utf8");
  H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null);
  for (const child of H.local.terms.values()) child.kill("SIGTERM");
  rmSync(file);
  expect(await waitFor(() => settled(v) && v.current().missing === true, 30000)).toBe(true);
  expect(turnsOf(v.current())).toEqual(shown);
  // The same transcript comes back, and the open prompt's reply is written.
  writeFileSync(file, held);
  appendFileSync(file, `${reply.join("\n")}\n`);
  v.read(cx);
  expect(await waitFor(() => settled(v) && !v.current().missing && v.current().srv === false, 30000)).toBe(true);
  expect(await waitFor(() => settled(v) && JSON.stringify(turnsOf(v.current())) === JSON.stringify(expected(file)), 5000)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  // The reply is the prompt's own, not a background update.
  const ref = refBuild(file, "claude").turns.at(-1);
  const last = v.current().turns.at(-1);
  expect([last?.latest ?? null, last?.updates?.length ?? 0]).toEqual([ref?.latest ?? null, ref?.updates?.length ?? 0]);
  expect(v.current().error ?? null).toBeNull();
}, 60000);

test("on: the Thinking and Steps tabs' reads go to the server over the same connection", async () => {
  localMachine();
  switchOn();
  const file = fixture("--only", "3");
  const { v } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const turn = v.current().turns[0];
  // What the tabs' timers call (tabview.js thinkTick, stepsTick), with the wants they hold.
  const thought = await v.thinkAsk({ srv: true, on: null, file, ts: turn.ts ?? null, n: 1, prompt: turn.prompt });
  expect([thought?.found, thought?.missing, thought?.cells instanceof Map]).toEqual([true, false, true]);
  const steps = await v.stepsAsk({ srv: true, on: null, sfile: file, agent: "a0000000000000001" });
  expect(steps).toEqual({ missing: true, total: 0, calls: 0, fails: 0, ended: false, steps: [] });
  expect([written("thinking").length, written("steps").length]).toEqual([1, 1]);
  expect(msg(written("thinking")[0])).toMatchObject({ op: "thinking", file: realpathSync(file) === file ? file : msg(written("thinking")[0]).file, harness: "claude", n: 1 });
  // A session not read through the server asks nothing.
  expect(await v.thinkAsk({ srv: false, on: null, file, ts: null, n: 1, prompt: null })).toBe(null);
  expect(written("thinking").length).toBe(1);
}, 60000);
