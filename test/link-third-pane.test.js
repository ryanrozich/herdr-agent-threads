// bun test: a pane whose read was out over the window's link when the pane that opened it closed.
// Another pane's 1 s timer ends that link, and Herdr counts what is begun in there, the next link
// too, for the pane whose timer it is: seen in Herdr 0.1.21, a Chat and its Inspector on one
// session, where the Chat's link said "up" and read nothing more once the Inspector closed. So a
// pane opens a link on a timer of its own only. The server is the real daemon (localMachine).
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
// What each pane begins on its own cx from here on.
function begun(p) {
  const out = { n: 0 };
  const { spawn, timer } = p.cx;
  p.cx.spawn = (...a) => { out.n++; return spawn.apply(p.cx, a); };
  p.cx.timer = { ...timer, after: (...a) => { out.n++; return timer.after(...a); } };
  return out;
}
// The link's reads of turns stay without an answer until it closes, as ones on their way do.
function hold(l) {
  const { request, close } = l;
  const waits = [];
  l.request = function (op, ...r) { return op === "turns" ? new Promise((_, no) => waits.push(no)) : request.call(this, op, ...r); };
  l.close = function () { for (const no of waits.splice(0)) no(Object.assign(new Error("lost"), { lost: true })); close.call(this); };
  return waits;
}

test("a Chat's read is out as the link's pane closes: its Inspector's timer ends the link and opens none for the Chat, which does so on its own and goes on once the Inspector closes", async () => {
  localMachine();
  const f = fixture("--only", "6");
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const chat = localPane(f);
  expect(await waitFor(() => onServer(chat.v))).toBe(true);
  const insp = localPane(f);
  expect(await waitFor(() => settled(insp.v))).toBe(true);
  const old = link();
  // The Inspector took the session as the Chat had read it, and follows nothing: so in the window
  // too, until the session grows.
  old.unsubscribe(insp.v);
  insp.v.wsSubbed = null;
  expect([chat.v.wsSubbed === chat.v.current(), old.following(chat.v)]).toEqual([true, true]);
  const waits = hold(old);
  chat.v.read(chat.cx);
  expect(await waitFor(() => waits.length > 0, 5000)).toBe(true);
  a.v.close();
  const n = begun(chat);
  second(insp);
  await sleep(100);
  expect([old.state, link(), chat.v.reading, n.n]).toEqual(["down", null, true, 0]);
  second(chat);
  expect(link()?.owner === chat.v).toBe(true);
  expect(await ticks(() => onServer(chat.v) && link()?.up, chat)).toBe(true);
  insp.v.close();
  appendFileSync(f, turnText(1));
  expect(await waitFor(() => settled(chat.v) && chat.v.current().turns.length === 7)).toBe(true);
  expect(turnsOf(chat.v.current())).toEqual(expected(f));
}, 90000);

test("two panes' reads are out: each goes on at its own timer, over one link", async () => {
  localMachine();
  const files = [fixture("--only", "6"), fixture("--only", "4")];
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const [b, c] = files.map((f) => localPane(f));
  expect(await waitFor(() => onServer(b.v) && onServer(c.v))).toBe(true);
  // A third one on b's session, which it does not follow.
  const d = localPane(files[0]);
  expect(await waitFor(() => settled(d.v))).toBe(true);
  const waits = hold(link());
  b.v.read(b.cx);
  expect(await waitFor(() => waits.length > 0, 5000)).toBe(true);
  a.v.close();
  const [nb, nc] = [begun(b), begun(c)];
  second(d);
  await sleep(50);
  expect([link(), nb.n, nc.n]).toEqual([null, 0, 0]);
  second(c);
  await sleep(50);
  expect([link()?.owner === c.v, nb.n]).toEqual([true, 0]);
  second(b);
  expect(await ticks(() => onServer(b.v) && onServer(c.v), c)).toBe(true);
  expect(link().owner === c.v).toBe(true);
  expect([b, c].map((p) => turnsOf(p.v.current()))).toEqual(files.map((f) => expected(f)));
}, 90000);

test("the switch is turned off while a pane waits for its own timer: no link is opened, and the pane reads with its own reader", async () => {
  localMachine();
  const f = fixture("--only", "6");
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const chat = localPane(f);
  expect(await waitFor(() => onServer(chat.v))).toBe(true);
  const insp = localPane(f);
  expect(await waitFor(() => settled(insp.v))).toBe(true);
  const waits = hold(link());
  chat.v.read(chat.cx);
  expect(await waitFor(() => waits.length > 0, 5000)).toBe(true);
  a.v.close();
  second(insp);
  await sleep(50);
  chat.v.serverLocal = false;
  second(chat);
  expect(await waitFor(() => settled(chat.v))).toBe(true);
  expect([link(), Boolean(chat.v.current().srv)]).toEqual([null, false]);
  expect(turnsOf(chat.v.current())).toEqual(expected(f));
}, 60000);

// A clock and timers of the test's own.
function quietLink() {
  const t = { now: 1000, timers: [] };
  const l = new WsLink({ info: null, connect: null, sleep: () => new Promise(() => {}), spawn: () => {}, now: () => t.now, after: (ms, fn) => t.timers.push({ at: t.now + ms, fn }) });
  l.state = "up";
  l.sock = { write: () => Promise.resolve(), close() { t.closed = true; } };
  return { t, l };
}

test("the timer for an overdue reply went with another pane: the owner's own timer asks for one again, and lets go of the socket once the reply is overdue", async () => {
  const { t, l } = quietLink();
  l.request("turns", { wait_ms: 1000 }).catch((e) => { t.err = e; });
  expect(t.timers.map((x) => x.at)).toEqual([10000]);
  // In time, or a moment late: the timer that is out is left alone.
  t.now = 9000;
  l.tend();
  t.now = 10500;
  l.tend();
  expect([t.timers.length, l.state]).toEqual([1, "up"]);
  // It never ran. A message has been read since, so the reply is not overdue yet.
  l.heardAt = 9000;
  t.now = 12500;
  l.tend();
  expect([t.timers.map((x) => x.at), l.state]).toEqual([[10000, 17000], "up"]);
  // That one is lost as well.
  t.now = 19500;
  l.tend();
  await sleep(0);
  expect([t.closed, l.state, t.err?.lost]).toEqual([true, "retrying", true]);
  // With nothing out there is nothing to ask for.
  const q = quietLink();
  q.l.tend();
  expect(q.t.timers.length).toBe(0);
});
