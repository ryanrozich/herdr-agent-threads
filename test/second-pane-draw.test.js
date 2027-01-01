// bun test: two panes on this computer, the first of which opened the window's link. What comes over that
// link for the second one comes in the first pane's timer, and Herdr gives a task or timer begun in there to
// the first: a draw it asks for goes there, and it ends when the first closes (ownpane.js). The second read
// a new turn and showed it with its next own draw, seconds later.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { fixture, localMachine, setup } from "./render-harness.js";
import { cleanup, localPane, onServer, turnText, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

// Whose timer runs, null for a pane's own; which pane each draw asked for went to; whose each task begun is.
let turn = null;
const drawn = [];
const begun = [];
const inFirst = (fn) => { turn = "first"; try { return fn(); } finally { turn = null; } };
// A pane whose cx has Herdr's rule. tick: its clock, once. later(ms): its timers due by then.
function pane(who, file) {
  let clockCx;
  const timers = [];
  const { v, cx } = localPane(file, (_v, cx) => {
    const as = (w) => Object.assign(Object.create(cx), { notify: () => drawn.push(w) });
    clockCx = as(who);
    cx.notify = clockCx.notify;
    cx.spawn = (fn) => { begun.push(turn ?? who); return fn(as(turn ?? who)); };
    cx.timer.after = (ms, fn) => { timers.push({ ms, fn, cx: as(turn ?? who) }); };
  });
  return {
    v, cx,
    tick: () => { for (const e of cx.everies.filter((x) => x.ms === 1000)) e.fn(clockCx); },
    later: (ms) => { for (const t of timers.splice(0)) if (t.ms <= ms) t.fn(t.cx); else timers.push(t); },
  };
}
// Both panes, read and followed over the link the first opened. No clock of theirs has run yet.
async function two() {
  localMachine();
  const files = [fixture("--only", "3"), fixture("--only", "6")];
  const first = pane("first", files[0]);
  expect(await waitFor(() => onServer(first.v))).toBe(true);
  const second = pane("second", files[1]);
  expect(await waitFor(() => onServer(second.v))).toBe(true);
  expect(windowState().ws.owner).toBe(first.v);
  const pushed = second.v.wsPushed;
  second.v.wsPushed = function (...a) { return inFirst(() => pushed.apply(this, a)); };
  drawn.length = 0;
  begun.length = 0;
  return { first, second, file: files[1] };
}
async function newTurn({ second, file }, k) {
  const had = second.v.current().turns.length;
  appendFileSync(file, turnText(k));
  expect(await waitFor(() => second.v.current().turns.length > had && !second.v.reading)).toBe(true);
}

test("a new turn that comes over the link another pane opened is drawn in the pane it belongs to, in its first second too", async () => {
  const p = await two();
  await newTurn(p, 1);
  expect(drawn).toContain("second");
  expect(drawn).not.toContain("first");
});

test("a search open there is asked again for the new turn, and its result is drawn there", async () => {
  const p = await two();
  const { v } = p.second;
  v.query = "cart line";
  v.askSearch(p.second.cx);
  expect(await waitFor(() => v.srvSearch && !v.searchPending(v.filterText()))).toBe(true);
  drawn.length = 0;
  await newTurn(p, 2);
  const at = drawn.length;
  // The gap between two asks is a timer of the pane.
  expect(await waitFor(() => { p.second.later(5000); return drawn.length > at && !v.searchPending(v.filterText()); })).toBe(true);
  expect(drawn).not.toContain("first");
});

test("a lookup and a note that begin in the other pane's timer are drawn where they belong", async () => {
  const { second } = await two();
  inFirst(() => second.v.resolve(second.cx));
  expect(await waitFor(() => !second.v.resolving)).toBe(true);
  expect(drawn.length).toBeGreaterThan(0);
  inFirst(() => second.v.say("Copied", "check", second.cx));
  const at = drawn.length;
  second.later(2000);
  expect(second.v.toast).toBe(null);
  expect(drawn.length).toBeGreaterThan(at);
  expect(drawn).not.toContain("first");
});

test("the word of a new transcript begins nothing in the other pane's timer: the pane's own clock looks for it", async () => {
  const { second } = await two();
  second.v.wsPushed(second.v.current(), { kind: "new" });
  expect(begun).toEqual([]);
  second.tick();
  expect(begun).toContain("second");
  expect(begun).not.toContain("first");
});
