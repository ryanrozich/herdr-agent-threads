// bun test: this computer's session server is there and says nothing. Its process was stopped
// (not ended), or what it sends no longer arrives: the socket stays open, so nothing tells the
// link it is gone. The link waits for a reply only so long (wslink.js: the request's own wait
// and a slack after it), then drops the socket as one that closed. A server that answers again
// is connected to again and the pane's read ends through it; one that still says nothing has
// the pane read with its own reader, its turns shown throughout and no error. The panes' timers
// run on the clock here, as in Herdr, and the link's two bounds are made short once it is up.
// The server is the real daemon in a home of the test's own (localMachine). The link alone, on
// a clock of the test's own: test/wslink-quiet.test.js.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fixture, localMachine, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, localPane, onReader, onServer, servers, turnText, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();
// A stopped server takes no signal but the one that lets it go on, so that one comes first.
afterEach(async () => {
  for (const child of servers()) { try { child.kill("SIGCONT"); } catch { /* gone */ } }
  await cleanup();
});

const link = () => windowState().ws ?? null;
const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
// The pane's one-shot timers run when they are due, as Herdr runs them: the harness keeps them
// for a test to run by hand, and the link's waits are timers.
const clocked = (_v, cx) => { cx.timer.after = (ms, fn) => { setTimeout(() => fn(cx), ms).unref?.(); }; };
// A request's wait here is 2 s (main.js SERVER_PULL_MS), so a reply is overdue 2.3 s on.
const SLACK = 300;

test("what the server sends stops arriving on a socket that stays open: the socket is replaced after the request's 2 s and the slack, and the pane's read of a fourth turn ends through the server, with no error and no read of its own", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file, clocked);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const l = link();
  l.replySlackMs = SLACK;
  H.extractCalls = [];
  // From here nothing is read from the socket, as if the server had gone quiet.
  wsSockets[0].hold(true);
  appendFileSync(file, turnText(300));
  const t0 = Date.now();
  v.read(cx);
  let least = 3;
  let error = null;
  expect(await waitFor(() => {
    const s = v.current();
    least = Math.min(least, s.turns.length);
    error ??= s.error ?? null;
    return wsSockets.length === 2 && onServer(v) && s.turns.length === 4;
  }, 40000)).toBe(true);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(2000 + SLACK - 50);
  expect(least).toBe(3);
  expect(error).toBeNull();
  expect(wsSockets[0].closed).toBe(true);
  expect(wsSockets[0].why).toBe("closed by the mod");
  expect(wsSockets[1].closed).toBe(false);
  // The same link, up again, on the server that was running all along.
  expect(link()).toBe(l);
  expect(l.state).toBe("up");
  expect(localStarts().length).toBe(1);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(H.extractCalls).toEqual([]);
}, 90000);

test("a server whose process is stopped, not ended, under a pane following 3 turns: the pane keeps them, reads the fourth with its own reader, and shows no error", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file, clocked);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const l = link();
  l.replySlackMs = SLACK;
  l.openMs = 1500;
  H.extractCalls = [];
  // Stopped as Ctrl-Z in its terminal stops it: the process lives and its socket stays open.
  expect(servers().length).toBe(1);
  servers()[0].kill("SIGSTOP");
  appendFileSync(file, turnText(300));
  v.read(cx);
  let least = 3;
  let error = null;
  expect(await waitFor(() => {
    const s = v.current();
    least = Math.min(least, s.turns.length);
    error ??= s.error ?? null;
    return onReader(v) && s.turns.length === 4;
  }, 60000)).toBe(true);
  expect(least).toBe(3);
  expect(error).toBeNull();
  expect(l.state).toBe("down");
  expect(wsSockets[0].closed).toBe(true);
  expect(wsSockets[0].why).toBe("closed by the mod");
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(H.extractCalls.length).toBeGreaterThan(0);
  // The server that was up and went quiet is no failed try: the window asks again in 10 minutes.
  expect(windowState().wsFails ?? 0).toBe(0);
  // A pane opened now waits for nothing: it reads with its own reader at once.
  const t1 = Date.now();
  const b = localPane(fixture("--only", "6"), clocked);
  expect(await waitFor(() => onReader(b.v), 20000)).toBe(true);
  expect(Date.now() - t1).toBeLessThan(10000);
  expect(b.v.current().turns.length).toBe(6);
  expect(b.v.current().error ?? null).toBeNull();
  expect(link()).toBe(l);
}, 120000);

test("a stopped server is still stopped when the link's wait is over: the next link's one try ends after its bound, and the pane is on its own reader again with no error", async () => {
  localMachine();
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file, clocked);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const l = link();
  l.replySlackMs = SLACK;
  l.openMs = 1500;
  servers()[0].kill("SIGSTOP");
  appendFileSync(file, turnText(300));
  v.read(cx);
  expect(await waitFor(() => onReader(v) && v.current().turns.length === 4, 60000)).toBe(true);
  expect(l.state).toBe("down");
  // Ten minutes on a read opens a new link, with the bound a link has by itself (15 s): the
  // read waits no longer than that for it.
  l.downAt = 0;
  appendFileSync(file, turnText(301));
  const t0 = Date.now();
  v.read(cx);
  expect(await waitFor(() => link() !== l)).toBe(true);
  const l2 = link();
  expect(await waitFor(() => l2.state === "down" && onReader(v) && v.current().turns.length === 5, 60000)).toBe(true);
  expect(Date.now() - t0).toBeLessThan(25000);
  expect(v.current().error ?? null).toBeNull();
  expect(turnsOf(v.current())).toEqual(expected(file));
  // That one never came up: a failed try.
  expect(windowState().wsFails).toBe(1);
  expect(wsSockets.length).toBe(1);
}, 180000);
