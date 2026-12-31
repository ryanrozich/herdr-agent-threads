// bun test: the window's link is opened in a timer of its own pane. An answer the panes share (the mod's
// scripts after an update) comes inside the timer of the pane that asked first, and Herdr counts what is
// begun in there for that pane: a Chat's pushes were then read at once and drawn half a second later.
import { afterEach, expect, test } from "bun:test";
import { setup } from "./render-harness.js";
import { sleep } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { localLink } from "../mods/agent-threads/localsrv.js";

setup();
afterEach(() => { windowState().ws?.close(); windowState().ws = null; windowState().wsFails = 0; windowState().wsDownAt = null; });

// Whose timer runs. What waits for a promise goes on in the timer that settles it, before the next one.
let turn = null;
const inTurn = async (who, fn) => { await sleep(0); turn = who; fn(); await new Promise((r) => queueMicrotask(r)); };
// A pane's cx: its sleeps end in timers of its own, when the test runs them.
function paneCx(who) {
  const cx = { waits: [], sleep: () => new Promise((r) => cx.waits.push(r)), spawn: (fn) => fn(cx) };
  cx.tick = () => inTurn(who, () => { for (const r of cx.waits.splice(0)) r(); });
  return cx;
}
// The link of pane "chat" with an answer the test gives. seen: whose timer each step of it was begun in.
function opening() {
  const seen = [];
  const cx = paneCx("chat");
  let answer;
  const shared = new Promise((yes, no) => { answer = { yes, no }; });
  const sock = { write: () => new Promise(() => {}), read: () => { seen.push(["read", turn]); return new Promise(() => {}); }, close() {} };
  const mod = async () => ({ WebSocket: { connect: async () => { seen.push(["connect", turn]); return sock; } } });
  turn = "chat";
  const link = localLink(cx, { after() {} }, { info: () => shared, mod, shown: () => true });
  return { seen, cx, answer, link };
}
const INFO = { host: "127.0.0.1", port: 1, token: "x", pid: 1, gen: "g" };

test("an answer that comes in another pane's timer: the link is opened in the next one of its own pane", async () => {
  const { seen, cx, answer } = opening();
  await cx.tick();
  await inTurn("far", () => answer.yes(INFO));
  await sleep(5);
  expect(seen).toEqual([]);
  await cx.tick();
  await sleep(5);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every(([, who]) => who === "chat")).toBe(true);
});

test("an answer that failed takes the link down, and one that never comes is waited for no longer than the link", async () => {
  const a = opening();
  await inTurn("far", () => a.answer.no(new Error("gone")));
  await a.cx.tick();
  await sleep(5);
  expect([a.seen, a.link.state]).toEqual([[], "down"]);
  windowState().ws = null;
  windowState().wsFails = 0;
  windowState().wsDownAt = null;
  const b = opening();
  await b.cx.tick();
  await sleep(5);
  expect(b.cx.waits.length).toBe(1);
  b.link.close();
  await b.cx.tick();
  await sleep(5);
  expect([b.cx.waits.length, b.seen]).toEqual([0, []]);
});
