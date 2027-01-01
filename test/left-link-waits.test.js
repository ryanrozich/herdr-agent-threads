// bun test: a pane waits for the window's link to this computer's server, and the pane that opened that link
// closes before it is up. Herdr makes every pane twice at an update, so there it is the first link in about one
// of five. The one that waits asks for the next link. It used to hear that there is no server, and read a
// session of thousands of turns whole by itself before it went over. The server is the real daemon in a home of
// the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { setup, fixture, localMachine, H } from "./render-harness.js";
import { cleanup, expected, localPane, onReader, onServer, sleep, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { upOrNext } from "../mods/agent-threads/localsrv.js";

setup();
afterEach(cleanup);

const link = () => windowState().ws ?? null;
const second = ({ v, cx }) => { if (!v.forgotten) for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); };
async function ticks(f, panes, s = 40) {
  for (let i = 0; i < s; i++) { if (f()) return true; await sleep(500); panes.forEach(second); }
  return Boolean(f());
}
// The files that a pane read by itself.
const own = [];
// A pane whose link does not come up, and n more that wait for it.
async function waiting(n) {
  localMachine();
  own.length = 0;
  H.extractHook = async (args) => { own.push(args[1]); return null; };
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => link()?.state === "opening", 5000)).toBe(true);
  const l = link();
  l.settle = () => {};
  const rest = [];
  for (let i = 0; i < n; i++) {
    const file = fixture("--only", String(6 + i));
    rest.push({ ...localPane(file), file });
  }
  for (const { v } of rest) expect(await waitFor(() => v.reading && v.readWaiting, 5000)).toBe(true);
  expect([link() === l, l.state]).toEqual([true, "opening"]);
  return { a, l, rest };
}

test("the pane whose link another one waits for closes: that one waits for the next link, and reads nothing by itself", async () => {
  const { a, l, rest: [b] } = await waiting(1);
  a.v.close();
  second(b);
  await sleep(50);
  expect([l.state, link()?.owner === b.v, b.v.reading, own]).toEqual(["down", true, true, []]);
  expect(await ticks(() => onServer(b.v), [b])).toBe(true);
  expect([own, turnsOf(b.v.current())]).toEqual([[], expected(b.file)]);
}, 60000);

test("two wait, and the next link's pane closes too: the last one asks in its own timer each time, and reads nothing by itself", async () => {
  const { a, rest: [b, c] } = await waiting(2);
  a.v.close();
  second(b);
  // Held open before anything else can run: up within the first wait, nobody would wait for it any more.
  for (let i = 0; i < 20 && !link(); i++) await null;
  const next = link();
  next.settle = () => {};
  await sleep(50);
  expect([next.owner === b.v, c.v.linkWaits.length, next.waiters.length]).toEqual([true, 1, 2]);
  second(c);
  await sleep(50);
  expect([link() === next, c.v.linkWaits.length, next.waiters.length]).toEqual([true, 0, 3]);
  b.v.close();
  second(c);
  await sleep(50);
  expect([next.state, link()?.owner === c.v, own]).toEqual(["down", true, []]);
  expect(await ticks(() => onServer(c.v), [c])).toBe(true);
  expect([own, turnsOf(c.v.current())]).toEqual([[], expected(c.file)]);
}, 60000);

test("the session server is turned off while a pane waits: it reads by itself, and asks for no link", async () => {
  const { a, rest: [b] } = await waiting(1);
  a.v.close();
  b.v.serverLocal = false;
  second(b);
  expect(await ticks(() => onReader(b.v), [b])).toBe(true);
  expect([link(), own.every((f) => f === b.file), own.length > 0, turnsOf(b.v.current())]).toEqual([null, true, true, expected(b.file)]);
}, 60000);

test("the left link's own start gives up before any other pane's timer ends that link: no failure, and nobody reads by itself", async () => {
  localMachine();
  own.length = 0;
  H.extractHook = async (args) => { own.push(args[1]); return null; };
  // Herdr says it started the terminal, and nothing runs in it, until the first pane has closed.
  let gone = false;
  H.hcRunHook = (on) => (on == null && !gone ? { code: 0, stdout: "{}\n", stderr: "" } : null);
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => H.terminalStarts.length === 1, 5000)).toBe(true);
  const l = link();
  const file = fixture("--only", "6");
  const b = localPane(file);
  expect(await waitFor(() => b.v.reading && b.v.readWaiting, 5000)).toBe(true);
  gone = true;
  a.v.close();
  // No timer of the other pane runs: the link is down all the same.
  expect(await waitFor(() => l.state === "down", 3000)).toBe(true);
  await sleep(100);
  expect([own, windowState().wsFails ?? 0, windowState().wsDownAt ?? null]).toEqual([[], 0, null]);
  // It asks in its own timer.
  expect([link(), b.v.linkWaits.length]).toEqual([null, 1]);
  expect(await ticks(() => onServer(b.v), [b])).toBe(true);
  expect([own, turnsOf(b.v.current())]).toEqual([[], expected(file)]);
}, 60000);

test("a left link that comes up after all is not the window's any more: the next one is asked for", async () => {
  const says = (up, left) => upOrNext({ left, ready: () => Promise.resolve(up) }, () => "next");
  expect(await Promise.all([says(true), says(false), says(true, true), says(false, true)])).toEqual([true, false, "next", "next"]);
});
