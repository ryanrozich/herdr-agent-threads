// bun test: a Pinned pane on a long session read through the session server brings the turns back
// to its oldest pin and no further (mods/agent-threads/endwin.js). Before, it brought every turn
// of the session, wherever its pins were, and nothing was let go while it was open. The real
// server code answers, on a fake machine (test/endwin-harness.js). Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { fakeMachine, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, older, pageUntil, paneOn, place, pulls, prompts, range, secondPane, session, sleep, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { newPin } from "../mods/agent-threads/pins.js";

setup();
afterEach(cleanup);

// Pins on turns ns of a session of made-up turns, as if made while each was held: its id has the
// turn's time and prompt, which are those of the session's own lines.
const pinOn = (all, n) => ({ ...newPin(all, all[n - 1], 1), n });
function setPins(panes, s, pins) {
  for (const v of panes) {
    v.pinStore.sessions[v.sessionKey(s)] = { at: 1, pins };
    v.pinVer = (v.pinVer ?? 0) + 1;
  }
}
// The whole session's turns, read by a pane on a machine whose server has no pages.
async function wholeTurns(n) {
  const m = fakeMachine("m0");
  claudeOn(m, session(n));
  endServer("m0", { rev: 2 });
  const { v } = await paneOn("m0/t4");
  const turns = v.current().turns.slice();
  expect(turns.length).toBe(n);
  cleanup();
  return turns;
}
async function chatAndPins(n, st = {}) {
  const m = fakeMachine("m1");
  claudeOn(m, session(n));
  endServer("m1", st);
  const chat = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "pinned");
  const s = chat.v.current();
  expect(side.v.current()).toBe(s);
  expect(side.v.mem.kind).toBe("pinned");
  return { st, s, chat, side };
}
// What the panes ask on their own: some draws' worth of checks of both.
async function settle({ s, chat, side }) {
  let same = 0;
  for (let i = 0, was = -1; i < 40 && same < 3; i++) {
    side.v.olderCheck(side.cx);
    chat.v.olderCheck(chat.cx);
    await sleep(20);
    await waitFor(() => idle(chat.v, s));
    same = droppedOf(s) === was ? same + 1 : 0;
    was = droppedOf(s);
  }
}

test("a Pinned pane whose pins are among the turns held loads nothing", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 660), pinOn(all, 698)]);
  await settle(w);
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[660, "prompt 660"], [698, "prompt 698"]]);
  expect(older(w.st)).toEqual([]);
  expect(prompts(w.s)).toEqual(range(651, 700));
});

test("a Pinned pane loads back to its oldest pin, and no further", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 500), pinOn(all, 620)]);
  await settle(w);
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[500, "prompt 500"], [620, "prompt 620"]]);
  expect(droppedOf(w.s)).toBe(499);
  expect(older(w.st)).toEqual([expect.objectContaining({ before: 651, limit: 151 })]);
  // Its reader at its first row, the oldest turn held, asks for nothing before it.
  place(w.side.v, "0:1", "0:1");
  await settle(w);
  expect(droppedOf(w.s)).toBe(499);
});

test("a Pinned pane opened by itself takes the session by its end", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "pinned");
  const s = v.current();
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(s.turns.length).toBe(50);
  expect(droppedOf(s)).toBe(650);
  expect(pulls(st).filter((r) => !r.since)).toEqual([]);
});

test("a pin whose number is another turn's by now is looked for in the turns before, until it is found", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [{ ...pinOn(all, 300), n: 690 }]);
  expect(await pageUntil(w.side.v, w.side.cx, () => w.side.v.pinnedAll()[0].turn)).toBeTruthy();
  await settle(w);
  // The page that held it (the server's most, 500 turns) went back to turn 151. With the Chat at
  // the newest turn, the turns before the pin are let go again, and none before turn 151 was read.
  expect(droppedOf(w.s)).toBe(299);
  expect(older(w.st).map((q) => q.before)).toEqual([651]);
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[300, "prompt 300"]]);
});

test("turns before the oldest pin are let go with a Pinned pane open, and the pin's own stay", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 200)]);
  await settle(w);
  expect(droppedOf(w.s)).toBe(199);
  // The Chat's reader is at the newest turn: the pin holds every turn from its own on.
  place(w.chat.v, null, null, true);
  await settle(w);
  expect(droppedOf(w.s)).toBe(199);
  // The pin goes, and a newer one stays: the turns before the newest 200 go.
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 600)]);
  await settle(w);
  expect(prompts(w.s)).toEqual(range(501, 700));
  expect(w.side.v.pinnedAll().map((p) => p.turn?.prompt)).toEqual(["prompt 600"]);
  // A pin on turn 420 loads back to it, and keeps it.
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 420), pinOn(all, 600)]);
  await settle(w);
  expect(prompts(w.s)).toEqual(range(420, 700));
});
