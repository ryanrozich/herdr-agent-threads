// bun test: with this computer's sessions read through its session server by default, every
// way the server can fail to come up, or go away, leaves the pane showing its session with its
// own reader: a Herdr without the websocket module, a connect that is refused, an hc that
// cannot start a terminal, a cache folder that cannot be written, a start that takes longer
// than the mod waits, and a server that stops and cannot be started again. A pane never shows
// fewer turns on the way. Only the missing module marks the computer as unable to run a server,
// as Node's absence does (test/local-nonode.test.js): the others are failed tries, asked again
// after a wait that grows (test/local-retry.test.js). The server is the real daemon in a home
// of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, localMachine, wsModule, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, hellos, localPane, onReader, onServer, refuseStart, serverCalls, servers, settled, sleep, turnText, turnsOf, waitFor } from "./local-harness.js";
import { session, turnLines, prompts, range, pageUntil } from "./endwin-harness.js";
import { droppedOf, windowState } from "../mods/agent-threads/budget.js";
import { LOCAL_NO_MS } from "../mods/agent-threads/localsrv.js";

setup();
afterEach(async () => { wsModule(true); await cleanup(); });

const tick = (cx, ms) => { for (const x of cx.everies) if (x.ms === ms) x.fn(cx); };
const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const cache = () => join(H.local.root, ".cache/agent-threads");
const link = () => windowState().ws ?? null;
// Reads again once the link's wait is over, until the pane is on the server: on a busy machine
// the server can take longer to start than the link waits, and the link goes down once more.
const backOn = (v, cx) => () => {
  if (link()?.state === "down" && !v.reading) { link().downAt = 0; v.read(cx); }
  return onServer(v);
};

test("a Herdr without the websocket module: the pane reads with its own reader, nothing is written or started on this computer, and the window keeps that answer until the switch is turned off and on", async () => {
  localMachine();
  H.keepSettings = true;
  wsModule(false);
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  // The module was asked for before anything else: no hello, no scripts, no terminal, no socket.
  expect(serverCalls()).toEqual([]);
  expect(existsSync(cache())).toBe(false);
  expect(localStarts()).toEqual([]);
  expect(wsSockets.length).toBe(0);
  // The window keeps the answer as it keeps a missing Node, and it is no failed try (retryAfter).
  expect(windowState().localNo?.why).toBe("no websocket");
  expect(windowState().wsFails ?? 0).toBe(0);
  // Inside the hour a read asks nothing, of the module or of this computer, even with the
  // link's own wait over; neither does a second pane.
  link().downAt = 0;
  appendFileSync(file, turnText(300));
  v.read(cx);
  expect(await waitFor(() => onReader(v) && v.current().turns.length === 4)).toBe(true);
  const b = localPane(fixture("--only", "6"));
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect(link()?.state ?? "down").toBe("down");
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
  // The module there (a newer Herdr would be another window; here the stand-in is put back) and
  // the switch turned off and on: the pane is taken back by the server, its turns shown.
  wsModule(true);
  let least = 4;
  v.action("serverLocal", cx);
  expect(await waitFor(() => onReader(v) && !v.prefsSaving)).toBe(true);
  expect(windowState().localNo?.why).toBe("no websocket");
  v.action("serverLocal", cx);
  expect(windowState().localNo ?? null).toBeNull();
  const on = backOn(v, cx);
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return on(); }, 60000)).toBe(true);
  expect(least).toBe(4);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(localStarts().length).toBeGreaterThanOrEqual(1);
}, 90000);

test("an hour after a Herdr without the websocket module said so, the module is asked for again, and still nothing is started without it", async () => {
  localMachine();
  wsModule(false);
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  const first = link();
  const said = windowState().localNo;
  expect(said?.why).toBe("no websocket");
  // The hour over (the answer's time and the link's put back by hand): a read opens a link,
  // which asks for the module, gets none, and the window keeps the answer for another hour.
  said.at -= LOCAL_NO_MS;
  first.downAt -= LOCAL_NO_MS;
  v.read(cx);
  expect(await waitFor(() => link() !== first && link()?.state === "down" && onReader(v))).toBe(true);
  expect(windowState().localNo?.why).toBe("no websocket");
  expect(windowState().localNo).not.toBe(said);
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("a websocket module whose connect is refused: the server was started, the pane reads with its own reader, and it is a failed try, not an answer kept for the hour", async () => {
  localMachine();
  wsModule("refuse");
  const file = fixture("--only", "3");
  const { v } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  expect(localStarts().length).toBe(1);
  expect(wsSockets.length).toBe(0);
  expect(windowState().localNo ?? null).toBeNull();
  expect(windowState().wsFails).toBe(1);
}, 60000);

test("an hc that cannot be run: the scripts are in place, no server starts, and the pane reads with its own reader", async () => {
  localMachine();
  H.hcRunHook = (on) => { if (on == null) throw new Error("hc: command not found"); return null; };
  const file = fixture("--only", "3");
  const { v } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  expect(existsSync(cache())).toBe(true);
  expect(servers().length).toBe(0);
  expect(wsSockets.length).toBe(0);
  expect(windowState().localNo ?? null).toBeNull();
}, 60000);

test("a cache folder that cannot be written: nothing is started, and the pane reads with its own reader", async () => {
  localMachine();
  // ~/.cache is a file here, so no folder can be made under it.
  writeFileSync(join(H.local.root, ".cache"), "not a folder\n");
  const file = fixture("--only", "3");
  const { v } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  // hello, then the write that failed: no request to a server, and no terminal.
  expect(serverCalls()).toEqual(["remote.sh", "sh"]);
  expect(localStarts()).toEqual([]);
  expect(windowState().machines?.get(null)?.m?.unwritable).toBe(true);
  expect(windowState().localNo ?? null).toBeNull();
}, 60000);

test("a server that does not answer within 3 s of its start: the pane waits that long, then reads with its own reader", async () => {
  localMachine();
  // Herdr says the terminal started, and no server ever listens.
  H.hcRunHook = (on) => (on == null ? { code: 0, stdout: `${JSON.stringify({ address: "s1", state: "live" })}\n`, stderr: "" } : null);
  const file = fixture("--only", "3");
  const t0 = Date.now();
  const { v } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down", 20000)).toBe(true);
  const took = Date.now() - t0;
  expect(took).toBeGreaterThanOrEqual(2900);
  expect(took).toBeLessThan(15000);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  expect(localStarts().length).toBe(1);
  expect(wsSockets.length).toBe(0);
  expect(windowState().localNo ?? null).toBeNull();
}, 60000);

test("a pane showing 200 turns through the server keeps its 200 turns when the server stops for good, and goes on with its own reader", async () => {
  localMachine();
  const file = session(200);
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const s = v.current();
  // It opened at its end: the reader goes to the first turn, and the pane holds all 200.
  expect(droppedOf(s)).toBeGreaterThan(0);
  v.action("first", cx);
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0)).toBe(true);
  expect(prompts(s)).toEqual(range(1, 200));
  // The server stops, and Herdr refuses to start it again.
  refuseStart();
  let least = 200;
  let blank = false;
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => { least = Math.min(least, s.turns.length); if (!s.loaded) blank = true; return onReader(v); }, 40000)).toBe(true);
  expect(least).toBe(200);
  expect(blank).toBe(false);
  expect(v.current()).toBe(s);
  expect(s.error ?? null).toBeNull();
  expect(prompts(s)).toEqual(range(1, 200));
  expect(droppedOf(s)).toBe(0);
  // And it goes on reading: a turn written now is read by the pane's own reader.
  H.extractCalls = [];
  appendFileSync(file, turnLines(201, 201));
  v.read(cx);
  expect(await waitFor(() => settled(v) && s.turns.length === 201)).toBe(true);
  expect(prompts(s)).toEqual(range(1, 201));
  expect(H.extractCalls.length).toBeGreaterThan(0);
  expect(s.srv ?? false).toBe(false);
}, 120000);

test("a pane holding the newest 50 of 200 turns never shows fewer when the server stops for good, and ends with all 200 from its own reader", async () => {
  localMachine();
  const file = session(200);
  const { v } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const s = v.current();
  expect(prompts(s)).toEqual(range(151, 200));
  refuseStart();
  let least = 50;
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => { least = Math.min(least, s.turns.length); return onReader(v); }, 40000)).toBe(true);
  expect(least).toBe(50);
  expect(s.error ?? null).toBeNull();
  expect(droppedOf(s)).toBe(0);
  expect(prompts(s)).toEqual(range(1, 200));
}, 120000);

test("two panes on two sessions share the one link, and both keep their turns on their own readers when the server stops for good", async () => {
  localMachine();
  const f1 = fixture("--only", "3");
  const f2 = fixture("--only", "6");
  const a = localPane(f1);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(f2);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  // One hello of this computer, one server, one connection for the window.
  expect(hellos()).toBe(1);
  expect(localStarts().length).toBe(1);
  expect(wsSockets.length).toBe(1);
  refuseStart();
  const least = [3, 6];
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => {
    least[0] = Math.min(least[0], a.v.current().turns.length);
    least[1] = Math.min(least[1], b.v.current().turns.length);
    return onReader(a.v) && onReader(b.v);
  }, 40000)).toBe(true);
  expect(least).toEqual([3, 6]);
  expect(turnsOf(a.v.current())).toEqual(expected(f1));
  expect(turnsOf(b.v.current())).toEqual(expected(f2));
  expect(a.v.current().error ?? null).toBeNull();
  expect(b.v.current().error ?? null).toBeNull();
  expect(wsSockets.length).toBe(1);
  expect(link()?.state).toBe("down");
}, 120000);

test("the server ends while the window rests: once the window is on screen the pane reads through the new server, still holding a window of its session", async () => {
  localMachine();
  const file = session(130);
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const s = v.current();
  expect(prompts(s)).toEqual(range(81, 130));
  // The window goes off screen: the pane rests.
  H.windowVisible = false;
  tick(cx, 1000);
  expect(v.resting).toBe(true);
  // The server ends (as after its idle time), and a turn is written meanwhile.
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => wsSockets[0]?.closed === true, 5000)).toBe(true);
  appendFileSync(file, turnLines(131, 131));
  // The link connects again by itself, to a server started again; the resting pane reads nothing.
  expect(await waitFor(() => wsSockets.length >= 2 && link()?.up === true, 30000)).toBe(true);
  await sleep(500);
  expect(prompts(s).at(-1)).toBe("prompt 130");
  expect(v.reading ?? false).toBe(false);
  // On screen again: one read, through the new server, from the end.
  H.windowVisible = true;
  tick(cx, 1000);
  expect(v.resting).toBe(false);
  expect(await waitFor(() => onServer(v) && prompts(s).at(-1) === "prompt 131", 30000)).toBe(true);
  expect(v.current()).toBe(s);
  expect(s.error ?? null).toBeNull();
  expect(droppedOf(s) + s.turns.length).toBe(131);
  expect(s.turns.length).toBeLessThan(131);
  expect(prompts(s)).toEqual(range(droppedOf(s) + 1, 131));
  expect(localStarts().length).toBe(2);
}, 120000);
