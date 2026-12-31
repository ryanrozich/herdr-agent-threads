// bun test: two panes on this computer, the first of which opened the window's link. A new turn of the
// second one's session comes over that link, so in the first pane's timer, and Herdr gives a draw asked
// for in there to the first: the second read the turn and showed it with its next own draw, seconds later.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { fixture, localMachine, setup } from "./render-harness.js";
import { cleanup, localPane, onServer, turnText, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

// Whose timer runs, null for a pane's own; and which pane each draw asked for went to.
let turn = null;
const drawn = [];
// A pane whose cx has Herdr's rule: a task belongs to the pane in whose timer it was begun, and its
// notify() draws that one. tick: its clock, once.
function pane(who, file) {
  let clockCx;
  const { v, cx } = localPane(file, (_v, cx) => {
    const as = (w) => Object.assign(Object.create(cx), { notify: () => drawn.push(w) });
    clockCx = as(who);
    cx.notify = clockCx.notify;
    cx.spawn = (fn) => fn(as(turn ?? who));
  });
  return { v, tick: () => { for (const e of cx.everies.filter((x) => x.ms === 1000)) e.fn(clockCx); } };
}

test("a new turn that comes over the link another pane opened is drawn in the pane it belongs to", async () => {
  localMachine();
  const files = [fixture("--only", "3"), fixture("--only", "6")];
  const first = pane("first", files[0]);
  expect(await waitFor(() => onServer(first.v))).toBe(true);
  const second = pane("second", files[1]);
  expect(await waitFor(() => onServer(second.v))).toBe(true);
  expect(windowState().ws.owner).toBe(first.v);
  first.tick();
  second.tick();
  const pushed = second.v.wsPushed;
  second.v.wsPushed = function (...a) { turn = "first"; try { return pushed.apply(this, a); } finally { turn = null; } };
  const had = second.v.current().turns.length;
  drawn.length = 0;
  appendFileSync(files[1], turnText(1));
  expect(await waitFor(() => second.v.current().turns.length > had && !second.v.reading)).toBe(true);
  expect(drawn).toContain("second");
});
