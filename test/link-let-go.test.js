// bun test: what a pane on this computer's session server lets go of (issue 418). A pane that
// goes from a local session to one on another machine, or to one another pane already reads,
// ends its subscription to the session it left, so the server follows only what panes show. The
// switch turned off while the window still looks for the server starts no server afterwards,
// and a link opened meanwhile still gets one. A link no pane has a use for is let go, and a session
// whose follower closed is followed by the pane that still shows it, so a server that ends after
// its idle time is not started again and again. The server is the real daemon in a home of the
// test's own (localMachine), over the harness's stand-in for gpui-kit's WebSocket.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, fakeMachine, localMachine, wsLog, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, hellos, localPane, msg, newWindow, onReader, onServer, serverCalls, settled, sleep, turnText, turnsOf, waitFor, written } from "./local-harness.js";
import { claudeOn, session } from "./endwin-harness.js";
import { claimRead, droppedOf, releaseRead, windowState } from "../mods/agent-threads/budget.js";

setup();
afterEach(cleanup);

const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const link = () => windowState().ws ?? null;
// The server's name for the subscription a pane got: its subscribe's reply.
const subOf = (file) => {
  const id = written("subscribe").findLast((m) => m.file === file)?.id;
  return wsLog.filter((e) => e.kind === "read").map(msg).find((m) => m.id === id)?.ok?.sub ?? null;
};
const pushesOf = (sub) => wsLog.filter((e) => e.kind === "read").map(msg).filter((m) => m.push != null && m.sub === sub).length;
// Whether the server said it ended that subscription.
const ended = (sub) => {
  const id = written("unsubscribe").find((m) => m.sub === sub)?.id;
  return id != null && wsLog.some((e) => e.kind === "read" && msg(e).id === id && msg(e).ok?.sub === sub);
};
// The pane shows the session at file, on this computer or on machine on, as a lookup would bring it.
function show(v, cx, file, on = null) {
  v.resolveGen = (v.resolveGen ?? 0) + 1;
  Object.assign(v, { pinned: file, pinnedOn: on, pinnedVia: "picked" });
  v.resolve(cx);
}

test("a pane that goes to a session on another machine ends its subscription, and what is written to the one it left is no longer pushed", async () => {
  localMachine();
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(await waitFor(() => subOf(file) != null)).toBe(true);
  const sub = subOf(file);
  // It is followed: a turn comes as a push.
  appendFileSync(file, turnText(1));
  expect(await waitFor(() => pushesOf(sub) > 0 && settled(v) && v.current().turns.length === 4)).toBe(true);
  show(v, cx, there, "m1");
  expect(await waitFor(() => v.current()?.on === "m1" && settled(v), 30000)).toBe(true);
  expect(v.current().turns.length).toBe(4);
  expect(await waitFor(() => ended(sub), 5000)).toBe(true);
  const before = pushesOf(sub);
  appendFileSync(file, turnText(2));
  await sleep(1500);
  expect(pushesOf(sub)).toBe(before);
}, 90000);

test("a pane that goes to a session another pane already shows ends its subscription to the one it left, and follows again when it comes back", async () => {
  localMachine();
  const f1 = fixture("--only", "3");
  const f2 = fixture("--only", "6");
  const a = localPane(f1);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(f2);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(await waitFor(() => subOf(f1) != null && subOf(f2) != null)).toBe(true);
  const [one, two] = [subOf(f1), subOf(f2)];
  a.v.pick({ path: f2 }, a.cx);
  expect(await waitFor(() => settled(a.v) && a.v.current() === b.v.current())).toBe(true);
  expect(await waitFor(() => ended(one), 5000)).toBe(true);
  // The other pane's subscription is its own.
  expect(ended(two)).toBe(false);
  const before = pushesOf(one);
  appendFileSync(f1, turnText(1));
  appendFileSync(f2, turnText(2));
  expect(await waitFor(() => pushesOf(two) > 0 && settled(b.v) && b.v.current().turns.length === 7)).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(f2));
  expect(pushesOf(one)).toBe(before);
  a.v.pick({ path: f1 }, a.cx);
  expect(await waitFor(() => onServer(a.v) && a.v.current().file === f1 && a.v.current().turns.length === 4)).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(f1));
  expect(written("subscribe").filter((x) => x.file === f1).length).toBe(2);
}, 90000);

// Turns the switch off as soon as `when` holds (a call has just gone out: it takes a process).
async function offWhen(v, cx, when) {
  for (const end = Date.now() + 15000; Date.now() < end && !when();) await sleep(1);
  expect(when()).toBe(true);
  v.action("serverLocal", cx);
}
const wsAsks = () => serverCalls().filter((x) => x === "--ws").length;
const scripts = () => { const d = join(H.local.root, ".cache/agent-threads"); return existsSync(d) ? readdirSync(d).filter((n) => n.startsWith("core-")) : []; };

test("the switch turned off while this computer is asked what it has: no scripts are written and no server is started", async () => {
  localMachine();
  H.keepSettings = true;
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  await offWhen(v, cx, () => hellos() === 1);
  expect(await waitFor(() => onReader(v))).toBe(true);
  await sleep(2000);
  expect(localStarts()).toEqual([]);
  expect(scripts()).toEqual([]);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("a window that is gone while this computer is asked what it has: nothing is written or started for it, though the next window has a link", async () => {
  localMachine();
  const { v } = localPane(fixture("--only", "3"));
  for (const end = Date.now() + 15000; Date.now() < end && hellos() !== 1;) await sleep(1);
  expect(hellos()).toBe(1);
  v.close();
  newWindow();
  windowState().ws = { state: "up", close() {} };
  await sleep(2000);
  expect(serverCalls().length).toBe(1);
  expect(localStarts()).toEqual([]);
  expect(scripts()).toEqual([]);
}, 60000);

test("the switch turned off while the server is asked for its port: no server is started", async () => {
  localMachine();
  H.keepSettings = true;
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  await offWhen(v, cx, () => wsAsks() === 1);
  expect(await waitFor(() => onReader(v))).toBe(true);
  await sleep(2000);
  expect(localStarts()).toEqual([]);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("the switch turned off and on again while the server is asked for its port: the new link gets its server, started once", async () => {
  localMachine();
  H.keepSettings = true;
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  await offWhen(v, cx, () => wsAsks() === 1);
  v.action("serverLocal", cx);
  const back = () => { if (link()?.state === "down" && !v.reading) { link().downAt = 0; v.read(cx); } return onServer(v); };
  expect(await waitFor(back, 60000)).toBe(true);
  expect(localStarts().length).toBe(1);
  expect(wsSockets.length).toBe(1);
}, 90000);

test("a start one link has asked for goes on for the link that joined it, after the first was let go", async () => {
  localMachine();
  H.keepSettings = true;
  const { v, cx } = localPane(fixture("--only", "3"));
  // Herdr takes its time to start the first link's server.
  let free = null;
  const gate = new Promise((r) => { free = r; });
  H.hcRunHook = async (on) => { if (on == null) await gate; return null; };
  await offWhen(v, cx, () => localStarts().length === 1);
  // The window's questions under way (onceask.js): this computer's start is looked up to be joined.
  const { by } = windowState().asks;
  let joined = 0;
  by.get = (key) => { if (key.startsWith("start ")) joined++; return Map.prototype.get.call(by, key); };
  const first = hellos();
  v.action("serverLocal", cx);
  expect(await waitFor(() => hellos() === first + 1)).toBe(true);
  // The second link's look is answered (the scripts are in place, no server yet): it joins.
  expect(await waitFor(() => joined === 1)).toBe(true);
  expect(link().state).toBe("opening");
  free();
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(localStarts().length).toBe(1);
  expect(windowState().wsFails ?? 0).toBe(0);
}, 60000);

test("a link that ran out of time is still the window's: the lookup it began starts the server, for the link after it", async () => {
  localMachine();
  const { v } = localPane(fixture("--only", "3"));
  for (const end = Date.now() + 15000; Date.now() < end && hellos() !== 1;) await sleep(1);
  expect(link().state).toBe("opening");
  link().settle("down");
  expect(await waitFor(() => localStarts().length === 1)).toBe(true);
  expect(await waitFor(() => onReader(v))).toBe(true);
}, 60000);

// A server that ends after 4 s with nothing asked or followed: long enough for a tick or two of the
// clock on a busy computer.
const IDLE = { termEnv: { THREADS_SERVER_IDLE_MS: "4000" } };
// Runs the panes' 1 s clocks for ms, as Herdr does, and gives how many servers were started here
// in all by then.
async function clocks(ms, ...panes) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    await sleep(1000);
    for (const { v, cx } of panes) if (!v.forgotten) for (const x of cx.everies) if (x.ms === 1000) x.fn(cx);
  }
  return localStarts().length;
}

test("the only local pane goes to another machine: the link is let go, its server is not started again, and the next local session opens a new link at once", async () => {
  localMachine(IDLE);
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  show(a.v, a.cx, there, "m1");
  expect(await clocks(14000, a)).toBe(1);
  expect(a.v.current().on).toBe("m1");
  expect(link()).toBeNull();
  expect(windowState().wsFails ?? 0).toBe(0);
  expect(windowState().wsDownAt ?? null).toBeNull();
  const f = fixture("--only", "6");
  a.v.pinnedOn = null;
  show(a.v, a.cx, f);
  expect(await waitFor(() => onServer(a.v) && a.v.current().file === f)).toBe(true);
  expect(localStarts().length).toBe(2);
}, 90000);

test("the pane that followed a session closes: the one that still shows it follows it, once, and gets the next turn as a push", async () => {
  localMachine(IDLE);
  const f1 = fixture("--only", "3");
  const f2 = fixture("--only", "6");
  const a = localPane(f1);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(f2);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  a.v.pick({ path: f2 }, a.cx);
  expect(await waitFor(() => settled(a.v) && a.v.current() === b.v.current())).toBe(true);
  // While the other pane follows it, this one does not.
  await clocks(3000, a, b);
  const subs = () => written("subscribe").filter((x) => x.file === f2).length;
  expect(subs()).toBe(1);
  const asks = written("turns").length;
  b.v.close();
  expect(await clocks(14000, a)).toBe(1);
  expect(subs()).toBe(2);
  expect(written("turns").length).toBe(asks);
  expect(onServer(a.v)).toBe(true);
  appendFileSync(f2, turnText(1));
  expect(await waitFor(() => settled(a.v) && a.v.current().turns.length === 7)).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(f2));
}, 90000);

test("the pane that followed a session moves to another machine: the one that still shows it follows it, and the server stays", async () => {
  localMachine(IDLE);
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const f1 = fixture("--only", "3");
  const a = localPane(f1);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(fixture("--only", "6"));
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  b.v.pick({ path: f1 }, b.cx);
  expect(await waitFor(() => settled(b.v) && b.v.current() === a.v.current() && !b.v.wsSubbed)).toBe(true);
  show(a.v, a.cx, there, "m1");
  expect(await clocks(14000, a, b)).toBe(1);
  expect(a.v.current().on).toBe("m1");
  expect(onServer(b.v)).toBe(true);
}, 90000);

test("a link in use is not let go: a session held by its end, one still being read, a request still out", async () => {
  localMachine();
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(there, () => { H.state.props.transcriptOn = "m1"; });
  expect(await waitFor(() => settled(b.v) && b.v.current().on === "m1", 30000)).toBe(true);
  const mine = link();
  const s = a.v.current();
  mine.unsubscribe(a.v);
  a.v.wsSubbed = null;
  expect(await waitFor(() => !mine.pending.size && !mine.queue.length)).toBe(true);
  const kept = () => {
    a.v.wsTend(a.cx);
    b.v.wsTend(b.cx);
    expect([mine.subs.size, link() === mine, mine.up]).toEqual([0, true, true]);
  };
  // Held by its end: neither followed nor let go of.
  s.endTail = { size: 1, partial: false, left: 0 };
  kept();
  // Not read yet, being read again (the read follows it as it ends), and the switch turned off.
  s.endTail = null;
  s.loaded = false;
  kept();
  s.loaded = true;
  expect(claimRead(a.v.mem, s, 999)).toBe(true);
  kept();
  releaseRead(a.v.mem, s, 999);
  a.v.serverLocal = false;
  kept();
  a.v.serverLocal = true;
  // No pane on a session of this computer, with a request out: it is answered first.
  a.v.close();
  const w = windowState();
  if (!w.ws) { b.v.serverLocal = true; await b.v.wsUp(b.cx); }
  const now = link();
  expect(now.up).toBe(true);
  const asked = now.request("hello", {}).then(() => "answered", (e) => (e.lost ? "lost" : "answered"));
  b.v.wsTend(b.cx);
  expect(link()).toBe(now);
  expect(await asked).toBe("answered");
  // Nor while an earlier session in a pane's list is held by its end.
  b.v.sessions.unshift({ endTail: { size: 1 } });
  b.v.wsTend(b.cx);
  expect(link()).toBe(now);
  b.v.sessions.shift();
  b.v.wsTend(b.cx);
  expect(link()).toBeNull();
}, 60000);

test("the link stays for an earlier session of this computer whose older turns are not loaded yet, with the pane on another machine", async () => {
  localMachine();
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const { v, cx } = localPane(session(200));
  expect(await waitFor(() => onServer(v) && droppedOf(v.current()) > 0, 30000)).toBe(true);
  const s = v.current();
  const mine = link();
  show(v, cx, there, "m1");
  expect(await waitFor(() => settled(v) && v.current().on === "m1", 30000)).toBe(true);
  expect(v.sessions.filter((x) => x === s).length).toBe(1);
  expect(await waitFor(() => !mine.subs.size && !mine.pending.size && !mine.queue.length)).toBe(true);
  v.wsTend(cx);
  expect(link()).toBe(mine);
  v.sessions = v.sessions.filter((x) => x !== s);
  v.wsTend(cx);
  expect(link()).toBeNull();
}, 60000);

// Nothing tells whether that build's start still runs: one that had ended with its pane held every
// pane at "Finding…" for good. One that does run costs nothing: Herdr refuses a second terminal of
// the same name, and the one there is waited for (startServer).
test("a start the build before a mod update has out is not waited for: the pane starts the server itself", async () => {
  localMachine();
  // As that build kept it: the bare promise of what its start gives.
  const starts = new Map([[null, new Promise(() => {})]]);
  const { v } = localPane(fixture("--only", "3"), () => { windowState().serverStarts = starts; });
  expect(await waitFor(() => onServer(v), 30000)).toBe(true);
  expect(localStarts().length).toBe(1);
}, 60000);
