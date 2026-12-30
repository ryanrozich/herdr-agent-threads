// bun test: a pane on a session read through a session server opens at the session's end and
// holds a window of it (mods/agent-threads/endwin.js, main.js pullEnd and olderCheck): the
// newest page first, the turns before it counted and not held, each row under the session's own
// number, the page before when the reader is near it or reaches for a turn (the first turn, a
// number, a pin, a search's older match), every turn under a Trajectory, the turns far from the
// view let go, a server replaced meanwhile, a page that fails, and the whole pull as before from
// a server of an older revision or one that refuses. The server is the real one, in this
// process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fakeMachine, draw, H } from "./render-harness.js";
import { cutHead, droppedOf } from "../mods/agent-threads/budget.js";
import { WIN_KEEP, winOf } from "../mods/agent-threads/endwin.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";
import { claudeOn, cleanup, endServer, ends, heldRead, idle, note, numbers, older, pageUntil, paneOn, place, prompts, pulls, range, replyLine, secondPane, session, turnLines, waitFor } from "./endwin-harness.js";

setup();
afterEach(cleanup);

test("a session of 130 turns opens with its newest 50 under the numbers 81 to 130, and is never read from its top", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(s.srv).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(droppedOf(s)).toBe(80);
  expect(numbers(v)).toEqual(Array.from({ length: 50 }, (_, i) => String(81 + i)));
  expect(note(v)).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  // The header counts the session's turns, not the ones held.
  expect(v.headerText()).toMatch(/^130 turns/);
  // A number of the session finds its turn: 100 is the 20th held, 12 is not held.
  expect(v.jumpKey(100)).toBe("0:20");
  expect(v.jumpKey(12)).toBe(null);
  expect(v.jumpKey(131)).toBe(null);
  // One page from the end, then only what changed since its cursor.
  expect(ends(st)).toEqual([expect.objectContaining({ from: "end", limit: 50 })]);
  expect(older(st)).toEqual([]);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
}, 60000);

test("the page before loads when the reader is near the oldest turn held, and the reader's turn keeps its place", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // Following the newest turn, the view's top far from the oldest turn held: nothing asked.
  place(v, "0:40", null, true);
  v.olderCheck(cx);
  expect(older(st)).toEqual([]);
  // The reader moves up to the third turn held (turn 83 of the session).
  place(v, "0:2", "0:3");
  const turn = s.turns[2];
  v.olderCheck(cx);
  expect(await waitFor(() => s.turns.length === 100 && idle(v))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ from: "end", before: 81, limit: 50 })]);
  expect(prompts(s)).toEqual(range(31, 130));
  expect(droppedOf(s)).toBe(30);
  expect(v.sel).toBe("0:53");
  expect(v.topKey).toBe("0:52");
  // The row at the top is held there: the list's offset would now land on other turns.
  expect(v.scrollTo?.key).toBe("0:52");
  expect(s.turns[52]).toBe(turn);
  expect(v.no(turn)).toBe("83");
  expect(note(v)).toBe("Showing the newest 100 of 130 turns. Older turns load as you scroll up");
  // The view's top is far from the oldest turn held again: nothing more is asked.
  place(v, "0:52", "0:53");
  v.olderCheck(cx);
  expect(older(st).length).toBe(1);
  // On to turn 1: the session is whole, with no line over it and nothing more to ask for.
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(note(v)).toBe(null);
  expect(numbers(v)[0]).toBe("1");
  expect(older(st).length).toBe(2);
  place(v, "0:1", "0:1");
  v.olderCheck(cx);
  expect(older(st).length).toBe(2);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
}, 60000);

test("a draw with the reader near the oldest turn held asks for the page before, after the draw", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.width = 600; v.paneW = 628; v.rootH = 700;
  v.follow = false;
  v.sel = "0:2";
  draw(v, cx);
  // Nothing is asked inside the draw: the timer it set asks.
  expect(older(st)).toEqual([]);
  cx.flush();
  expect(await waitFor(() => s.turns.length >= 100 && idle(v))).toBe(true);
  expect(older(st).length >= 1).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 82");
}, 60000);

test("a reader at the very top keeps the turn that was first, and the pages before do not come one after another", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(400));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  place(v, "tail:0", null);
  v.olderCheck(cx);
  expect(await waitFor(() => s.turns.length === 100 && idle(v))).toBe(true);
  // The row at the top is the turn that was first held, not the line over the page that came,
  // and the list is held there.
  expect(v.topKey).toBe("0:51");
  expect(v.scrollTo?.key).toBe("0:51");
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(older(st).length).toBe(1);
  // Once the list is there, the top row is far from the oldest turn held: still nothing.
  v.scrollTo = null;
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(older(st).length).toBe(1);
  expect(droppedOf(s)).toBe(300);
}, 60000);

test("the first turn, a number and a pin before the turns held bring the pages before until they are held", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(droppedOf(s)).toBe(650);
  // "#640" and Enter: one page, as large as the way to the turn, and the turn is selected.
  v.setQuery("#640", cx);
  expect(v.filterCount()).toBe("turn 640 · Enter loads it");
  v.action("open", cx);
  expect(await waitFor(() => droppedOf(s) === 639 && idle(v))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ before: 651, limit: 11 })]);
  expect(v.sel).toBe("0:1");
  expect(v.findTurn(v.sel).prompt).toBe("prompt 640");
  expect(v.follow).toBe(false);
  // A pin made on turn 600 while the session was whole: going to it loads back to it.
  v.pinStore.sessions[v.sessionKey(s)] = { at: 1, pins: [{ id: "1|none|1", n: 600, text: "prompt 600", at: 1, seen: { len: 0, fu: 0 } }] };
  v.pinVer = (v.pinVer ?? 0) + 1;
  expect(v.pinnedAll().map((p) => p.state)).toEqual(["beyond"]);
  v.goPin(0, cx);
  expect(await waitFor(() => droppedOf(s) === 599 && idle(v))).toBe(true);
  expect(v.pinnedAll().map((p) => p.state)).not.toContain("beyond");
  // The first turn: pages of the server's most until it is held.
  v.sel = `0:${s.turns.length}`;
  v.action("first", cx);
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0)).toBe(true);
  expect(prompts(s)).toEqual(range(1, 700));
  expect(v.sel).toBe("0:1");
  expect(older(st).map((r) => r.limit)).toEqual([11, 40, 500, 99]);
  expect(note(v)).toBe(null);
}, 60000);

test("a Trajectory beside the Chat, on a server from before the ledger op, brings every turn before, in pages of the server's most, and nothing is let go", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1", { noLedger: true });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(droppedOf(s)).toBe(650);
  const side = await secondPane("m1/t4", "trajectory");
  expect(side.v.trajPane).toBe(true);
  expect(side.v.current()).toBe(s);
  expect(note(v)).toBe("Loading older turns, 50 of 700");
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0)).toBe(true);
  expect(prompts(s)).toEqual(range(1, 700));
  expect(older(st).map((r) => r.limit)).toEqual([500, 150]);
  // The Chat follows the newest turn, and still nothing goes.
  place(v, "0:690", "0:700", true);
  v.olderCheck(cx);
  expect(s.turns.length).toBe(700);
  expect(note(v)).toBe(null);
}, 60000);

test("a Trajectory pane that reads the session itself, on a server from before the ledger op, asks for all of it, as before", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { noLedger: true });
  const { v } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(ends(st)).toEqual([]);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
}, 60000);

test("the turns far from the view are let go once the reader is back at the newest turn", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // The reader goes back seven pages, to 400 turns held.
  expect(await pageUntil(v, cx, () => s.turns.length >= 400, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(s.turns.length).toBe(400);
  const newest = s.turns.at(-1);
  // Still up there: nothing goes.
  place(v, "0:200", "0:200");
  v.olderCheck(cx);
  expect(s.turns.length).toBe(400);
  // Back at the newest turn, following it.
  place(v, "0:390", "0:400", true);
  v.olderCheck(cx);
  expect(s.turns.length).toBe(WIN_KEEP);
  expect(droppedOf(s)).toBe(500);
  expect(s.turns.at(-1)).toBe(newest);
  expect(v.sel).toBe("0:200");
  expect(prompts(s)).toEqual(range(501, 700));
  expect(note(v)).toBe("Showing the newest 200 of 700 turns. Older turns load as you scroll up");
}, 60000);

test("a turn written while the pane holds a window is added under the next number", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(130));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  appendFileSync(file, turnLines(131, 131));
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 51 && idle(v))).toBe(true);
  expect(droppedOf(s)).toBe(80);
  expect(numbers(v).at(-1)).toBe("131");
  expect(v.headerText()).toMatch(/^131 turns/);
  expect(note(v)).toBe("Showing the newest 51 of 131 turns. Older turns load as you scroll up");
}, 60000);

test("a page before that fails is asked for again after a pause, and the turns held stay", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { failOlder: 1 });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.olderWait = [30, 60, 90];
  place(v, "0:1", "0:2");
  v.olderCheck(cx);
  expect(await waitFor(() => older(st).length === 1 && idle(v))).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(droppedOf(s)).toBe(80);
  expect(s.error ?? null).toBeNull();
  expect(await waitFor(() => winOf(s).wait <= Date.now())).toBe(true);
  expect(await pageUntil(v, cx, () => s.turns.length === 100, () => place(v, "0:1", "0:2"))).toBe(true);
  expect(prompts(s)).toEqual(range(31, 130));
  expect(older(st).length).toBe(2);
}, 60000);

test("a pane closed while a page before is out leaves the session as it was", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  let open;
  const st = endServer("m1", { gate: new Promise((r) => { open = r; }) });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  place(v, "0:1", "0:2");
  v.olderCheck(cx);
  expect(await waitFor(() => older(st).length === 1)).toBe(true);
  expect(winOf(s).out).toBe(true);
  v.close();
  open();
  await waitFor(() => !winOf(s).out, 3000);
  // The session went with its last pane, or is as it was: never a page put before nothing.
  expect((s.turns ?? []).length <= 50).toBe(true);
}, 60000);

test("a server whose hello gives turns as revision 2 is asked for the whole session, as before", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { rev: 2 });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(ends(st)).toEqual([]);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  expect(note(v)).toBe(null);
  place(v, "0:1", "0:1");
  v.olderCheck(cx);
  expect(ends(st)).toEqual([]);
}, 60000);

test("a server that refuses the request from the end is asked for the whole session, and not from the end again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { refuse: true });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(ends(st).length).toBe(1);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  v.read(cx);
  await waitFor(() => idle(v));
  expect(ends(st).length).toBe(1);
}, 60000);

test("a server that says to ask later three times is asked for the whole session", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { later: 3 });
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(ends(st).length).toBe(3);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
}, 60000);

test("a server replaced since the session opened gives the pane its window again, with the reader's turn in place", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  place(v, "0:2", "0:3");
  v.olderCheck(cx);
  expect(await waitFor(() => s.turns.length === 100 && idle(v))).toBe(true);
  expect(v.sel).toBe("0:53");
  place(v, "0:50", "0:53");
  // Its daemon ended and another started, with nothing read: the pane's cursor is not its own.
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v))).toBe(true);
  // Opened at its end again, with as many turns as were held, and never read from its top.
  expect(prompts(s)).toEqual(range(31, 130));
  expect(droppedOf(s)).toBe(30);
  expect(v.sel).toBe("0:53");
  expect(v.findTurn(v.sel).prompt).toBe("prompt 83");
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
  expect(note(v)).toBe("Showing the newest 100 of 130 turns. Older turns load as you scroll up");
}, 60000);

test("a file the server has not read whole shows its tail with no numbers, then the page with the session's own", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` }));
  const held = heldRead();
  const st = endServer("m1", { opts: held.opts });
  try {
    const { v } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const s = v.current();
    expect(s.loaded).toBe(true);
    const shown = s.turns.length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(400);
    expect(s.turns.at(-1).prompt).toBe("prompt 400");
    expect(droppedOf(s)).toBe(0);
    expect(new Set(numbers(v))).toEqual(new Set(["…"]));
    expect(note(v)).toMatch(/^Showing the newest \d+ turns while the rest of this session is read/);
    expect(v.headerText()).toMatch(/^Reading…/);
    // The reader selects the tail's newest turn but two before the numbers are known.
    v.follow = false;
    v.sel = `0:${shown - 2}`;
    // It asks again with the tail's size, and takes nothing from the top meanwhile.
    expect(await waitFor(() => ends(st).some((r) => r.after > 0))).toBe(true);
    expect(pulls(st)).toEqual([]);
    held.release();
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading, 30000)).toBe(true);
    expect(prompts(s)).toEqual(range(351, 400));
    expect(droppedOf(s)).toBe(350);
    expect(numbers(v).at(-1)).toBe("400");
    expect(v.findTurn(v.sel).prompt).toBe("prompt 398");
    expect(note(v)).toBe("Showing the newest 50 of 400 turns. Older turns load as you scroll up");
    expect(pulls(st).every((r) => r.since != null)).toBe(true);
  } finally {
    held.release();
  }
}, 90000);

// A tail of turns with turn 390 (over the 64 KiB a reply holds here) left out of it, in two panes.
async function tailWithout390() {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(400, { reply: (k) => `reply ${k} ${(k === 390 ? "y" : "x").repeat(k === 390 ? 70000 : 2000)}` }));
  const held = heldRead(256 * 1024);
  // A server from before a page is held to bytes: a newer one sends that turn whole (fill).
  endServer("m1", { opts: held.opts, max: 65536, rev: 3 });
  const { v } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
  const { v: w } = await secondPane("m1/t4");
  const s = v.current();
  expect(w.current()).toBe(s);
  expect(prompts(s)).toContain("prompt 389");
  expect(prompts(s)).not.toContain("prompt 390");
  expect(prompts(s)).toContain("prompt 391");
  const key = (k) => `0:${s.turns.findIndex((t) => t.prompt === `prompt ${k}`) + 1}`;
  const at = (p, k) => p.findTurn(k)?.prompt;
  return { held, file, v, w, s, key, at };
}

test("the selected turn and the turn at the top stay when the page with the numbers brings back a very large turn the tail left out", async () => {
  const { held, v, w, s, key, at } = await tailWithout390();
  try {
    place(v, key(388), key(389));
    v.open.add(key(387)).add(key(392));
    place(w, key(389), key(391));
    w.scrollTo = { key: key(389), how: "top" };
    held.release();
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading && !w.reading, 30000)).toBe(true);
    expect(prompts(s)).toContain("prompt 390");
    expect(at(v, v.sel)).toBe("prompt 389");
    expect(at(v, v.topKey)).toBe("prompt 388");
    expect([...v.open].map((k) => at(v, k)).sort()).toEqual(["prompt 387", "prompt 392"]);
    expect(at(w, w.sel)).toBe("prompt 391");
    expect(at(w, w.topKey)).toBe("prompt 389");
    expect(at(w, w.scrollTo.key)).toBe("prompt 389");
  } finally {
    held.release();
  }
}, 90000);

test("a tail that grows with a very large turn still left out leaves a scroll on its way, the search and the rows alone", async () => {
  const { held, file, v, s, key, at } = await tailWithout390();
  try {
    place(v, key(388), key(389));
    const find = { made: "up" };
    v.find = find;
    const { size } = s.endTail;
    const shown = prompts(s);
    appendFileSync(file, `${replyLine(400, "a little more")}\n`);
    expect(await waitFor(() => s.endTail?.size > size)).toBe(true);
    expect(s.endTail.left).toBe(1);
    expect(prompts(s)).toEqual(shown);
    // No turn took another number: the place in the row at the top is not scrolled to its start.
    expect(v.scrollTo).toBe(null);
    expect(v.find).toBe(find);
    expect(at(v, v.sel)).toBe("prompt 389");
  } finally {
    held.release();
  }
}, 90000);

test("the selected turn stays when the newest turn grows too large for a reply and leaves the tail", async () => {
  const { held, file, v, w, s, key, at } = await tailWithout390();
  try {
    place(v, key(397), key(398));
    place(w, key(398), key(399));
    appendFileSync(file, `${replyLine(400, "z".repeat(70000))}\n`);
    expect(await waitFor(() => s.endTail && s.turns.at(-1).prompt === "prompt 399")).toBe(true);
    expect(at(v, v.sel)).toBe("prompt 398");
    expect(at(v, v.topKey)).toBe("prompt 397");
    expect(at(w, w.sel)).toBe("prompt 399");
    held.release();
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading && !w.reading, 30000)).toBe(true);
    expect(prompts(s)).toContain("prompt 400");
    expect(at(v, v.sel)).toBe("prompt 398");
    expect(at(w, w.sel)).toBe("prompt 399");
  } finally {
    held.release();
  }
}, 90000);

test("a reader in the newest turn is on the turn before it, not at the first, when that turn grows too large for a reply and leaves the tail", async () => {
  const { held, file, v, w, s, key, at } = await tailWithout390();
  try {
    // One pane reads the turn, with it open; one is on its way to it from further up; and one
    // is a Trajectory with a step of it selected and its list there.
    const { v: x } = await secondPane("m1/t4", "trajectory", (p) => p.current()?.loaded);
    expect(x.current()).toBe(s);
    place(v, key(400), key(400));
    v.open.add(key(400));
    place(w, key(392), key(400));
    w.scrollTo = { key: key(400), how: "center" };
    const step = `tr:${key(400)}:0`;
    Object.assign(x, { tsel: step, ttop: step, tend: false, tback: null, tscrollTo: null });
    appendFileSync(file, `${replyLine(400, "z".repeat(70000))}\n`);
    expect(await waitFor(() => s.endTail && s.turns.at(-1).prompt === "prompt 399")).toBe(true);
    const seen = () => {
      expect(at(v, v.sel)).toBe("prompt 399");
      expect(at(v, v.scrollTo.key)).toBe("prompt 399");
      // The turn before was closed, and stays so.
      expect([...v.open]).toEqual([]);
      expect(at(w, w.sel)).toBe("prompt 399");
      expect(at(w, w.scrollTo.key)).toBe("prompt 399");
      expect(w.scrollTo.how).toBe("center");
      expect(at(x, x.tsel)).toBe("prompt 399");
      expect(at(x, x.tback.key)).toBe("prompt 399");
    };
    seen();
    held.release();
    expect(await waitFor(() => !s.endTail && s.loaded && [v, w, x].every((p) => !p.reading), 30000)).toBe(true);
    expect(prompts(s)).toContain("prompt 400");
    seen();
  } finally {
    held.release();
  }
}, 90000);

test("the selected turn stays when the server is gone and the pane's own reader brings back the turn the tail left out", async () => {
  const { held, v, w, s, key, at } = await tailWithout390();
  try {
    place(v, key(388), key(389));
    place(w, key(389), key(391));
    // The window's budget let go of the tail's first turns meanwhile.
    v.trimmedAll(s, cutHead(s, 3));
    expect(droppedOf(s)).toBe(3);
    expect(at(v, v.sel)).toBe("prompt 389");
    H.rpcHook = null;
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading && !w.reading, 30000)).toBe(true);
    expect(s.srv).toBe(false);
    expect(prompts(s)).toEqual(range(1, 400));
    expect(at(v, v.sel)).toBe("prompt 389");
    expect(at(v, v.topKey)).toBe("prompt 388");
    expect(at(w, w.sel)).toBe("prompt 391");
    expect(at(w, w.topKey)).toBe("prompt 389");
  } finally {
    held.release();
  }
}, 90000);

test("a search counts its matches in turns before the ones held, and a step past the oldest one held loads back to the next", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130, { reply: (k) => (k === 12 || k === 100 || k === 120 ? `reply ${k} with a walrus` : `reply ${k}`) }));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.width = 600; v.paneW = 628; v.rootH = 700;
  v.setQuery("walrus", cx);
  expect(await waitFor(() => { const view = v.searchView(s, "walrus"); return Boolean(view?.set) && !view.pending; })).toBe(true);
  // The server searched the whole session: turns 12, 100 and 120, one of them before the 50 held.
  expect([...v.searchView(s, "walrus").set].sort((a, b) => a - b)).toEqual([12, 100, 120]);
  expect(v.olderMatches()).toBe(1);
  // No turn before the ones held was loaded for the search.
  expect(older(st)).toEqual([]);
  expect(droppedOf(s)).toBe(80);
  // What the field says once the rows are built: a frame draws, and its timers run.
  const says = async (text) => { await waitFor(() => { draw(v, cx); cx.flush(0); return v.filterCount() === text; }, 5000); return v.filterCount(); };
  const at = () => v.findTurn(v.sel)?.prompt ?? null;
  // The matches the pane holds are turns 100 and 120, by the session's numbers and not by their
  // place among the 50 held.
  await says("1 of 3 · newest first");
  expect(v.matchKeys().map((k) => v.findTurn(k).prompt)).toEqual(["prompt 100", "prompt 120"]);
  // The older step: to the newest match first when none is selected, then back to turn 100,
  // the oldest match held. The count the reader sees includes the match not loaded.
  for (let i = 0; i < 2 && at() !== "prompt 100"; i++) v.action("olderMatch", cx);
  expect(at()).toBe("prompt 100");
  expect(await says("2 of 3 · newest first")).toBe("2 of 3 · newest first");
  expect(older(st)).toEqual([]);
  // One more step is past the oldest match held: the turns load back to turn 12, in one page as
  // large as the way there, and it is selected.
  expect(v.action("olderMatch", cx)).toBe(true);
  expect(await waitFor(() => droppedOf(s) === 11 && idle(v))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ from: "end", before: 81, limit: 69 })]);
  expect(at()).toBe("prompt 12");
  expect(v.follow).toBe(false);
  expect(v.olderMatches()).toBe(0);
  expect(await says("3 of 3 · first mention")).toBe("3 of 3 · first mention");
  // No match is before it: one more step reaches for nothing and stays. (The selection is
  // near the oldest turn held now, which asks for the page before in its own time.)
  v.action("olderMatch", cx);
  expect(winOf(s).floor).toBe(0);
  await waitFor(() => idle(v));
  expect(at()).toBe("prompt 12");
}, 60000);
