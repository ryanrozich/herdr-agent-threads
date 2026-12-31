// bun test: a Pinned pane on a long session read through the session server brings the turns back
// to its oldest pin and no further (mods/agent-threads/endwin.js). Before, it brought every turn
// of the session, wherever its pins were, and nothing was let go while it was open. The real
// server code answers, on a fake machine (test/endwin-harness.js), as one from before a turn could be
// asked for by its id (turn revision 2): a newer one gives each pin by itself (test/pins-alone.test.js).
// Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { fakeMachine, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, heldRead, ID2, idle, older, pageUntil, paneOn, place, pulls, prompts, range, secondPane, session, sleep, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { newPin } from "../mods/agent-threads/pins.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";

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
async function wholeTurns(n, src = session(n)) {
  const m = fakeMachine("m0");
  claudeOn(m, src);
  endServer("m0", { rev: 2 });
  const { v } = await paneOn("m0/t4");
  const turns = v.current().turns.slice();
  expect(turns.length).toBe(n);
  cleanup();
  return turns;
}
async function chatAndPins(n, st = {}, src = session(n)) {
  const m = fakeMachine("m1");
  claudeOn(m, src);
  endServer("m1", Object.assign(st, { turnRev: 2 }));
  const chat = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "pinned");
  const s = chat.v.current();
  expect(side.v.current()).toBe(s);
  expect(side.v.mem.kind).toBe("pinned");
  return { m, st, s, chat, side };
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
  const st = endServer("m1", { turnRev: 2 });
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

test("a pin that is gone loads the session once, says so then, and nothing goes back and forth", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [{ ...pinOn(all, 690), id: "2026-01-01T00:00:00.000Z|0|0" }]);
  // While turns are still to come, the pin is being looked for: "gone" would offer to unpin it.
  expect(w.side.v.pinnedAll()[0].state).toBe("loading");
  await settle(w);
  expect(droppedOf(w.s)).toBe(0);
  expect(w.side.v.pinnedAll()[0].state).toBe("gone");
  const asked = older(w.st).length;
  // The Chat follows the newest turn, so without the pin the oldest would go.
  place(w.chat.v, null, null, true);
  await settle(w);
  expect([droppedOf(w.s), older(w.st).length]).toEqual([0, asked]);
});

test("fewer than a page of turns before the oldest pin stay, so they do not go a few at a time", async () => {
  const all = await wholeTurns(700);
  const w = await chatAndPins(700);
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 420)]);
  await settle(w);
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 440)]);
  place(w.chat.v, null, null, true);
  await settle(w);
  expect(droppedOf(w.s)).toBe(419);
});

test("a pin of a session above a /clear loads that session's turns, and none of the new one's", async () => {
  const all = await wholeTurns(300);
  const w = await chatAndPins(300);
  claudeOn(w.m, session(300, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
  for (const { v, cx } of [w.chat, w.side]) {
    v.lookSoon(cx);
    expect(await waitFor(() => v.sessions.length === 2 && v.current() !== w.s && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  }
  const now = w.side.v.current();
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 200)]);
  await settle(w);
  expect(w.side.v.pinnedAll().map((p) => p.turn?.prompt)).toEqual(["prompt 200"]);
  expect([droppedOf(w.s), droppedOf(now)]).toEqual([199, 250]);
});

test("an open pin stays open while the session server is replaced", async () => {
  const all = await wholeTurns(500);
  // Replies of 64 KiB hold some 40 of these turns, so the pin is several pages back.
  const w = await chatAndPins(500, { max: 65536 }, session(500, { reply: (k) => `reply ${k} ${"words ".repeat(250)}` }));
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 300)]);
  expect(await pageUntil(w.side.v, w.side.cx, () => w.side.v.pinnedAll()[0].turn)).toBeTruthy();
  await settle(w);
  const cut = droppedOf(w.s);
  const { key } = w.side.v.pinnedAll()[0];
  place(w.side.v, key, key, true);
  w.side.v.open.add(key);
  const run = () => parseSeq(w.s.cursor?.seq)?.gen;
  const was = run();
  const seen = new Set();
  const opened = () => [...w.side.v.open].map((k) => w.side.v.findTurn(k)?.prompt).join();
  w.st.replace();
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => { seen.add(`${droppedOf(w.s)} ${opened()}`); return run() !== was && idle(w.chat.v, w.s); })).toBe(true);
  await settle(w);
  seen.add(`${droppedOf(w.s)} ${opened()}`);
  expect([...seen]).toEqual([`${cut} prompt 300`]);
});

test("a pin on a repeated prompt of a turn with no time is told apart by the whole session", async () => {
  const src = () => {
    const file = session(700, { prompt: (k) => (k % 10 ? `prompt ${k}` : "continue") });
    writeFileSync(file, readFileSync(file, "utf8").replace(/"timestamp":"[^"]*",/g, ""));
    return file;
  };
  const all = await wholeTurns(700, src());
  expect(newPin(all, all[299], 1).id.startsWith("-|")).toBe(true);
  const w = await chatAndPins(700, {}, src());
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 300)]);
  await settle(w);
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.n])).toEqual([[300, 300]]);
  const asked = older(w.st).length;
  place(w.chat.v, null, null, true);
  await settle(w);
  expect([droppedOf(w.s), older(w.st).length]).toEqual([0, asked]);
});

test("a pin keeps its number while only the end of the session's file is read", async () => {
  const all = await wholeTurns(700);
  const held = heldRead();
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  endServer("m1", { opts: held.opts, turnRev: 2 });
  const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.turns.length > 0, "pinned");
  const s = v.current();
  expect(Boolean(s.endTail)).toBe(true);
  setPins([v], s, [pinOn(all, 695)]);
  expect(v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[695, "prompt 695"]]);
  held.release();
  for (let i = 0; i < 40 && s.endTail; i++) {
    v.read(cx);
    await sleep(100);
    await waitFor(() => !v.reading);
  }
  expect(Boolean(s.endTail)).toBe(false);
  expect(v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[695, "prompt 695"]]);
});

test("a pin's digit pressed while its turns are on their way opens it once they are in", async () => {
  const all = await wholeTurns(700);
  let go;
  const w = await chatAndPins(700, { gate: new Promise((r) => { go = r; }) });
  setPins([w.chat.v, w.side.v], w.s, [pinOn(all, 200)]);
  w.side.v.olderCheck(w.side.cx);
  expect(await waitFor(() => older(w.st).length === 1)).toBe(true);
  expect(w.side.v.pinnedAll()[0].state).toBe("loading");
  w.side.v.goPin(0, w.side.cx);
  go();
  expect(await pageUntil(w.side.v, w.side.cx, () => w.side.v.pinnedAll()[0].turn && w.side.v.open.size)).toBeTruthy();
  const { key } = w.side.v.pinnedAll()[0];
  expect([w.side.v.sel, [...w.side.v.open]]).toEqual([key, [key]]);
  expect(w.side.v.findTurn(key).prompt).toBe("prompt 200");
});

test("a pin made before the session's numbers were known is looked for from the newest turns back, and gets its number", async () => {
  const all = await wholeTurns(700);
  let go;
  const w = await chatAndPins(700, { gate: new Promise((r) => { go = r; }) });
  setPins([w.chat.v, w.side.v], w.s, [{ ...pinOn(all, 300), n: null }, { ...pinOn(all, 690), n: null }]);
  // The one among the turns held has its number at once.
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.state])).toEqual([[null, "loading"], [690, "quiet"]]);
  w.side.v.olderCheck(w.side.cx);
  expect(await waitFor(() => older(w.st).length === 1)).toBe(true);
  // Its digit has no turn to reach for yet.
  const said = [];
  w.side.v.say = (t) => said.push(t);
  w.side.v.goPin(0, w.side.cx);
  expect(said).toEqual(["Still reading this session"]);
  go();
  await settle(w);
  expect(w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt])).toEqual([[300, "prompt 300"], [690, "prompt 690"]]);
  // The one page that holds it, and the turns before it let go again.
  expect(older(w.st).map((q) => q.before)).toEqual([651]);
  expect(droppedOf(w.s)).toBe(299);
});
