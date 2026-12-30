// bun test: the pane that opened the window's link to this computer's server closes, as the Chat
// does when e moves the Inspector. Herdr drops what is begun while a pane closes: a task, a timer
// or a call that another pane asks for in there never gets an answer. So the other panes hear of
// it from their own 1 s timers, and read then. A link that will never open is let go too, so that
// a read, or Retry, gets a new one. The server is the real daemon in a home of the test's own
// (localMachine), over the harness's stand-in for gpui-kit's WebSocket.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fixture, localMachine } from "./render-harness.js";
import { cleanup, expected, localPane, onServer, settled, sleep, turnText, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { WsLink } from "../mods/agent-threads/wslink.js";

setup();
afterEach(cleanup);

const link = () => windowState().ws ?? null;
const second = ({ v, cx }) => { if (!v.forgotten) for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); };
async function ticks(f, p, s = 20) {
  for (let i = 0; i < s; i++) { if (f()) return true; await sleep(1000); second(p); }
  return Boolean(f());
}
// Two panes on two sessions: the first one opened the link.
async function two() {
  localMachine();
  const f2 = fixture("--only", "6");
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(f2);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(link().owner).toBe(a.v);
  return { a, b, f2 };
}
// Closes pane a as Herdr does: what pane b begins on the way is dropped, and counted.
function closing(a, b) {
  const { spawn, timer } = b.cx;
  let begun = 0;
  b.cx.spawn = () => { begun++; return new Promise(() => {}); };
  b.cx.timer = { ...timer, after: () => { begun++; } };
  a.v.close();
  Object.assign(b.cx, { spawn, timer });
  return begun;
}

test("the pane that opened the link closes: the other one begins nothing in there, and on its own timer it reads, opens a link of its own and gets the next turn", async () => {
  const { a, b, f2 } = await two();
  const old = link();
  expect(closing(a, b)).toBe(0);
  expect([link(), old.up]).toEqual([null, true]);
  expect(await ticks(() => onServer(b.v) && link()?.up, b)).toBe(true);
  expect([old.state, link().owner === b.v, windowState().wsLeft.length]).toEqual(["down", true, 0]);
  expect(b.v.current().error ?? null).toBe(null);
  appendFileSync(f2, turnText(1));
  expect(await waitFor(() => settled(b.v) && b.v.current().turns.length === 7)).toBe(true);
  expect(turnsOf(b.v.current())).toEqual(expected(f2));
}, 90000);

test("a read is out over the link as its pane closes: the other pane's read goes on, and it comes back to the server", async () => {
  const { a, b, f2 } = await two();
  const old = link();
  // The request stays without an answer, as one on its way does.
  const request = old.request;
  old.request = function (op, ...r) { return op === "turns" ? new Promise((_, no) => { (this.waits ??= []).push(no); }) : request.call(this, op, ...r); };
  const drop = old.close;
  old.close = function () { for (const no of this.waits ?? []) no(Object.assign(new Error("lost"), { lost: true })); drop.call(this); };
  b.v.read(b.cx);
  expect(await waitFor(() => old.waits?.length > 0, 5000)).toBe(true);
  expect(closing(a, b)).toBe(0);
  expect(b.v.reading).toBe(true);
  expect(await ticks(() => onServer(b.v) && link()?.up, b)).toBe(true);
  expect(b.v.current().error ?? null).toBe(null);
  expect(turnsOf(b.v.current())).toEqual(expected(f2));
}, 90000);

test("the only pane closes: its link is closed with it", async () => {
  localMachine();
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const mine = link();
  a.v.close();
  expect([mine.state, link(), windowState().wsLeft?.length ?? 0]).toEqual(["down", null, 0]);
}, 60000);

test("a link that stays opening past its limit is let go: what waits for it goes on, and the next read opens another", async () => {
  const { a, b, f2 } = await two();
  a.v.close();
  // A link whose timer and server's answer went with a closed pane, as before the change.
  second(b);
  windowState().ws?.close();
  const never = () => new Promise(() => {});
  const dead = new WsLink({ info: never, connect: never, sleep: never, spawn: (fn) => fn(), after: () => {} });
  dead.start();
  windowState().ws = dead;
  b.v.wsSubbed = null;
  let up = null;
  b.v.wsUp(b.cx).then((x) => { up = x; });
  second(b);
  await sleep(50);
  expect([link() === dead, up]).toEqual([true, null]);
  // Its own limit is 15 s, and 3 s are left to it on top.
  dead.openAt -= 17000;
  second(b);
  await sleep(50);
  expect([link() === dead, up]).toEqual([true, null]);
  dead.openAt -= 1500;
  second(b);
  await sleep(50);
  expect([link() === dead, up]).toEqual([false, false]);
  b.v.retryRead(b.cx);
  expect(await ticks(() => onServer(b.v) && link()?.up, b)).toBe(true);
  expect(turnsOf(b.v.current())).toEqual(expected(f2));
}, 90000);
