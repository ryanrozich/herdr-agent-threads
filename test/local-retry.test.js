// bun test: how long the window waits before it opens another link to this computer's session
// server after one went down (localsrv.js retryAfter). A link that never came up is a failure
// that may never clear (an hc that cannot run, a server that does not start), and each try
// costs a hello, a terminal start and a wait: the wait is 10 minutes after the first, and
// doubles for each one after it, up to 4 hours. A link that comes up ends the count, and so
// does the switch turned on by hand. The pane shows its session with its own reader all the
// while. The server is the real daemon in a home of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { setup, fixture, localMachine, H } from "./render-harness.js";
import { cleanup, expected, hellos, localPane, newWindow, onReader, onServer, refuseStart, servers, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { WS_RETRY_MAX, WS_RETRY_MS, clearLocalNo, localLink, retryAfter, setLocalNo } from "../mods/agent-threads/localsrv.js";

setup();
afterEach(cleanup);

const MIN = 60 * 1000;
const link = () => windowState().ws ?? null;
const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const tick = () => new Promise((r) => setTimeout(r, 0));
// The link went down min minutes ago, and the pane reads: whether another link was opened for
// it. Either way the pane ends on its own reader, the link (the old or the new) down.
async function readAfter(v, cx, min) {
  const was = link();
  was.downAt = Date.now() - min * MIN;
  v.read(cx);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  return link() !== was;
}

test("the wait is 10 minutes after one failed try, doubles for each after it, and stops at 4 hours", () => {
  expect(WS_RETRY_MS).toBe(10 * MIN);
  expect(WS_RETRY_MAX).toBe(240 * MIN);
  expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map((n) => retryAfter(n) / MIN)).toEqual([10, 10, 20, 40, 80, 160, 240, 240, 240]);
});

test("with an hc that cannot be run, the window asks this computer again after 10 minutes, then after 20, then after 40, and no sooner", async () => {
  localMachine();
  H.hcRunHook = (on) => { if (on == null) throw new Error("hc: command not found"); return null; };
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect([hellos(), localStarts().length, windowState().wsFails]).toEqual([1, 1, 1]);
  // One failed try: 9 minutes on nothing is asked, 11 minutes on the computer is asked again.
  expect(await readAfter(v, cx, 9)).toBe(false);
  expect(hellos()).toBe(1);
  expect(await readAfter(v, cx, 11)).toBe(true);
  expect([hellos(), localStarts().length, windowState().wsFails]).toEqual([2, 2, 2]);
  // Two in a row: 20 minutes.
  expect(await readAfter(v, cx, 19)).toBe(false);
  expect(hellos()).toBe(2);
  expect(await readAfter(v, cx, 21)).toBe(true);
  expect([hellos(), localStarts().length, windowState().wsFails]).toEqual([3, 3, 3]);
  // Three: 40 minutes.
  expect(await readAfter(v, cx, 39)).toBe(false);
  expect(hellos()).toBe(3);
  expect(await readAfter(v, cx, 41)).toBe(true);
  expect([hellos(), localStarts().length, windowState().wsFails]).toEqual([4, 4, 4]);
  // However many: never over 4 hours.
  windowState().wsFails = 30;
  expect(await readAfter(v, cx, 239)).toBe(false);
  expect(hellos()).toBe(4);
  expect(await readAfter(v, cx, 241)).toBe(true);
  expect([hellos(), windowState().wsFails]).toEqual([5, 31]);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  expect(windowState().localNo ?? null).toBeNull();
}, 120000);

test("a link that comes up ends the count: when its server then stops for good, the window asks again after 10 minutes", async () => {
  localMachine();
  let broken = true;
  H.hcRunHook = (on) => { if (on == null && broken) throw new Error("hc: command not found"); return null; };
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(await readAfter(v, cx, 11)).toBe(true);
  expect(windowState().wsFails).toBe(2);
  // hc runs again, and the wait is over: the pane is taken by the server. On a busy machine the
  // server can take longer to start than the link waits, so the read is asked until it is.
  broken = false;
  expect(await waitFor(() => {
    if (link()?.state === "down" && !v.reading) { link().downAt = 0; v.read(cx); }
    return onServer(v);
  }, 60000)).toBe(true);
  expect(windowState().wsFails).toBe(0);
  // The server stops and cannot be started again: the link that was up goes down, which is no
  // failed try.
  refuseStart();
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => onReader(v) && link()?.state === "down", 40000)).toBe(true);
  expect(windowState().wsFails).toBe(0);
  const asked = hellos();
  expect(await readAfter(v, cx, 9)).toBe(false);
  expect(hellos()).toBe(asked);
  expect(await readAfter(v, cx, 11)).toBe(true);
  expect(hellos()).toBe(asked + 1);
  expect(windowState().wsFails).toBe(1);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
}, 180000);

test("the pane that opened a link that never came up closes: the pane that stays does not ask this computer again inside the wait, and does after it", async () => {
  localMachine();
  H.hcRunHook = (on) => { if (on == null) throw new Error("hc: command not found"); return null; };
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onReader(a.v) && link()?.state === "down")).toBe(true);
  const file = fixture("--only", "6");
  const b = localPane(file);
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect([hellos(), windowState().wsFails]).toEqual([1, 1]);
  expect(link().owner).toBe(a.v);
  a.v.close();
  expect(link()).toBeNull();
  // Inside the 10 minutes: the pane's read asks nothing.
  b.v.read(b.cx);
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect(link()).toBeNull();
  expect(hellos()).toBe(1);
  // Eleven minutes after the link went down: asked again, on this pane's link.
  windowState().wsDownAt = Date.now() - 11 * MIN;
  b.v.read(b.cx);
  expect(await waitFor(() => onReader(b.v) && link()?.state === "down")).toBe(true);
  expect(link().owner).toBe(b.v);
  expect([hellos(), windowState().wsFails]).toEqual([2, 2]);
  expect(turnsOf(b.v.current())).toEqual(expected(file));
  expect(b.v.current().error ?? null).toBeNull();
}, 120000);

// localLink on its own: a cx that runs tasks at once, an owner whose timers never run.
const fakeCx = () => ({ sleep: () => tick(), spawn: (fn) => fn() });
const owner = { after() {} };
const wsOk = async () => ({ WebSocket: { connect: () => Promise.reject(new Error("refused")) } });

test("the count takes a link that went down without coming up, and not one closed first, nor one whose answer the window keeps for the hour", async () => {
  newWindow();
  const w = windowState();
  // No info: down, one failed try.
  const a = localLink(fakeCx(), owner, { info: async () => null, mod: wsOk, shown: () => true });
  expect(await a.ready()).toBe(false);
  await tick();
  expect(w.wsFails).toBe(1);
  expect(w.localNo ?? null).toBeNull();
  expect(w.wsDownAt).toBe(a.downAt);
  // The same link is given again inside its wait, and a new one after it.
  expect(localLink(fakeCx(), owner, { info: async () => null, mod: wsOk, shown: () => true })).toBe(a);
  a.downAt = Date.now() - 11 * MIN;
  // Closed while it was still asking (the switch turned off, its pane closed): no failed try.
  let answer;
  const b = localLink(fakeCx(), owner, { info: () => new Promise((r) => { answer = r; }), mod: wsOk, shown: () => true });
  expect(b).not.toBe(a);
  await tick();
  b.close();
  expect(await b.ready()).toBe(false);
  answer(null);
  await tick();
  expect(w.wsFails).toBe(1);
  // Node's absence, which info says (main.js localWsInfo): the hour's answer, no failed try.
  w.ws = null;
  w.wsDownAt = null;
  const c = localLink(fakeCx(), owner, { info: async () => { setLocalNo("no node"); return null; }, mod: wsOk, shown: () => true });
  expect(await c.ready()).toBe(false);
  await tick();
  expect(w.wsFails).toBe(1);
  expect(w.localNo?.why).toBe("no node");
  expect(w.wsDownAt).toBe(c.downAt);
  // The switch turned on by hand lets all of it go.
  // The down link is still the window's (another pane is on it), and inside its wait.
  w.ws = c;
  expect(localLink(fakeCx(), owner, { info: async () => null, mod: wsOk, shown: () => true })).toBe(c);
  clearLocalNo();
  expect([w.wsFails, w.localNo, w.wsDownAt]).toEqual([0, null, null]);
  // So the next pane to ask opens a new link at once, not the down one for its ten minutes.
  let again = 0;
  const d = localLink(fakeCx(), owner, { info: async () => { again++; return null; }, mod: wsOk, shown: () => true });
  expect(d).not.toBe(c);
  expect(await d.ready()).toBe(false);
  expect(again).toBe(1);
});

test("a down link let go by the window keeps its wait: no link is opened inside it, one is after it, and a link that comes up ends it", async () => {
  newWindow();
  const w = windowState();
  let asked = 0;
  const io = { info: async () => { asked++; return null; }, mod: wsOk, shown: () => true };
  const a = localLink(fakeCx(), owner, io);
  expect(await a.ready()).toBe(false);
  await tick();
  expect([asked, w.wsFails]).toEqual([1, 1]);
  // The pane that opened it closes: the window lets the link go (main.js forget).
  w.ws = null;
  const none = localLink(fakeCx(), owner, io);
  expect(await none.ready()).toBe(false);
  expect(none.up).toBe(false);
  expect(w.ws).toBeNull();
  expect(asked).toBe(1);
  // Nine minutes on still none, eleven minutes on a link is opened, and it is a second failure.
  w.wsDownAt = Date.now() - 9 * MIN;
  expect(await localLink(fakeCx(), owner, io).ready()).toBe(false);
  expect([asked, w.ws]).toEqual([1, null]);
  w.wsDownAt = Date.now() - 11 * MIN;
  const b = localLink(fakeCx(), owner, io);
  expect(w.ws).toBe(b);
  expect(await b.ready()).toBe(false);
  await tick();
  expect([asked, w.wsFails]).toEqual([2, 2]);
  // A link that comes up (a server that answers hello) ends the count and the wait: let go
  // while up, the next is opened at once.
  b.downAt = 0;
  const sock = () => {
    const q = [];
    let waiter = null;
    return {
      read: () => (q.length ? Promise.resolve(q.shift()) : new Promise((res, rej) => { waiter = { res, rej }; })),
      write(text) { const m = JSON.parse(text); const t = JSON.stringify({ v: m.v, id: m.id, ok: { v: m.v } }); if (waiter) { const x = waiter; waiter = null; x.res(t); } else q.push(t); return Promise.resolve(); },
      close() { if (waiter) { const x = waiter; waiter = null; x.rej(new Error("closed")); } },
    };
  };
  const up = { info: async () => ({ host: "127.0.0.1", port: 1, token: "t" }), mod: async () => ({ WebSocket: { connect: async () => sock() } }), shown: () => true };
  const c = localLink(fakeCx(), owner, up);
  expect(await c.ready()).toBe(true);
  await tick();
  expect([w.wsFails, w.wsDownAt]).toEqual([0, null]);
  w.ws = null;
  c.close();
  const d = localLink(fakeCx(), owner, up);
  expect(d).not.toBe(c);
  expect(await d.ready()).toBe(true);
  d.close();
});

test("a Herdr whose websocket import fails, or gives no WebSocket, is never asked for the server's info, and the window keeps that for the hour", async () => {
  for (const mod of [() => Promise.reject(new Error("no such module")), () => { throw new Error("no such module"); }, async () => ({}), async () => ({ WebSocket: null }), async () => ({ WebSocket: {} })]) {
    newWindow();
    const w = windowState();
    let asked = 0;
    const l = localLink(fakeCx(), owner, { info: async () => { asked++; return null; }, mod, shown: () => true });
    expect(await l.ready()).toBe(false);
    await tick();
    expect(asked).toBe(0);
    expect(w.localNo?.why).toBe("no websocket");
    expect(w.wsFails ?? 0).toBe(0);
  }
});
