// bun test: what a pane on a session held by its end keeps, and when it asks
// (mods/agent-threads/endwin.js): a list short enough to fit on screen asks for no page by its
// top row, a scroll by the wheel alone asks for one, a server replaced while the pane held more
// turns than one reply holds gives each reader their turn back, and a turn too large for one
// reply comes whole. The server is the real one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine, draw, drawRange, settleRows, H } from "./render-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { WIN_KEEP, winOf } from "../mods/agent-threads/endwin.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";
import { claudeOn, cleanup, endServer, ends, heldRead, idle, note, numbers, older, pageUntil, paneOn, place, prompts, pulls, range, session, waitFor } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

const whole = (x) => Boolean(x.current()?.loaded && !x.reading && !x.current().endTail && x.current().cursor);

test("a list short enough to fit on screen asks for no page by its top row, and what the pane let go stays gone", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // The whole list is on screen: the line over the turns at its top, its end at the bottom,
  // the pane following.
  const fits = () => place(v, "tail:0", `0:${s.turns.length}`, true);
  fits();
  expect(v.olderNow()).toBe(false);
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(older(st)).toEqual([]);
  // The same list with a turn picked in it (not following): still nothing by the top row.
  place(v, "tail:0", "0:30");
  v.bottomShown = true;
  expect(v.olderNow()).toBe(false);
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(older(st)).toEqual([]);
  // The reader loads 300 turns by going up a longer list, then is back at the end of one that fits.
  expect(await pageUntil(v, cx, () => s.turns.length >= 300, () => place(v, "0:1", "0:1"))).toBe(true);
  const asked = older(st).length;
  fits();
  v.olderCheck(cx);
  expect(s.turns.length).toBe(WIN_KEEP);
  // They stay gone: check after check asks for none of them back.
  for (let i = 0; i < 5; i++) {
    fits();
    expect(v.olderNow()).toBe(false);
    v.olderCheck(cx);
    await waitFor(() => idle(v));
  }
  expect(older(st).length).toBe(asked);
  expect(s.turns.length).toBe(WIN_KEEP);
  expect(note(v)).toBe("Showing the newest 200 of 700 turns. Older turns load as you scroll up");
}, 60000);

test("a scroll by the wheel alone that brings the first turn held to the top asks for the page before, with no key pressed", async () => {
  const m = fakeMachine("m1");
  // Turns of two days, so each day has its line in the list.
  claudeOn(m, session(130, { nextDay: 100 }));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.width = 600; v.paneW = 628; v.rootH = 700;
  // The rows on screen: the list's last six until the test says where the reader is.
  let win = null;
  H.listWindow = (n) => win ?? { start: Math.max(0, n - 6), end: n };
  settleRows(v, cx);
  expect(older(st)).toEqual([]);
  const rows = v.rows();
  // The day's line over the first turn held: with it at the top, turn 81 is the first turn on screen.
  const day = rows.findIndex((r, i) => r.kind === "day" && rows[i + 1]?.key === "0:1");
  expect(day >= 0 ? "found" : rows.slice(0, 12).map((r) => `${r.kind} ${r.key}`).join(", ")).toBe("found");
  const end = day + 6;
  expect(end).toBeLessThan(rows.length);
  // The reader has scrolled up there by the wheel: nothing selected near, not following.
  Object.assign(v, { follow: false, sel: null, toBottom: false, scrollTo: null });
  drawRange(v, day, end);
  drawRange(v, day, end);
  expect(v.topKey).toBe(rows[day].key);
  expect(v.bottomShown).toBe(false);
  Object.assign(v, { stickyDue: false, toBottom: false, scrollTo: null });
  expect(v.olderNow()).toBe(false);
  // One row more: the same turns are on screen, so nothing else asks for a draw of the pane.
  // The top row is the first turn held now, and the list's own draw asks for one.
  drawRange(v, day + 1, end);
  expect(v.topKey).toBe("0:1");
  expect(v.stickyDue).toBe(true);
  expect(older(st)).toEqual([]);
  // The 120 ms timer asks for the pane's draw, and that draw asks for the page after it.
  win = { start: day + 1, end };
  let asks = 0;
  cx.notifyHook = () => { asks++; };
  v.fastTick(cx);
  expect(asks).toBeGreaterThan(0);
  expect(v.stickyDue).toBe(false);
  draw(v, cx);
  expect(older(st)).toEqual([]);
  cx.flush(0);
  expect(await waitFor(() => s.turns.length === 100 && idle(v))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ from: "end", before: 81, limit: 50 })]);
}, 60000);

test("a server replaced while the pane held more turns than one reply holds gives the reader their turn back", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // The reader went back to the first turn: all 700 are held, none counted before them.
  v.action("first", cx);
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0)).toBe(true);
  expect(s.turns.length).toBe(700);
  // Reading near the top: turn 28 at the top of the list, turn 30 selected.
  place(v, "0:28", "0:30");
  const before = older(st).length;
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v))).toBe(true);
  // One reply holds the newest 500, asked for at its end and never from the top. The turns'
  // keys are their places among those: turn 230 is the 30th, and is not what is selected.
  expect(ends(st).filter((r) => r.before == null).at(-1)).toMatchObject({ limit: 500 });
  expect(prompts(s)).toEqual(range(201, 700));
  expect(v.jumpKey(230)).toBe("0:30");
  expect(!v.sel || v.findTurn(v.sel)?.prompt !== "prompt 230").toBe(true);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
  // The reader's two turns are before those: they load back with no key pressed, and the reader
  // has the same turn selected and the same turn at the top of the list.
  expect(winOf(s).floor).toBe(28);
  expect(await pageUntil(v, cx, () => winOf(s).floor === 0)).toBe(true);
  expect(older(st).slice(before)).toEqual([expect.objectContaining({ before: 201, limit: 173 })]);
  expect(droppedOf(s)).toBe(27);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 30");
  expect(v.findTurn(v.scrollTo.key).prompt).toBe("prompt 28");
  expect(v.scrollTo.how).toBe("top");
  expect(v.follow).toBe(false);
  expect(note(v)).toBe("Showing the newest 673 of 700 turns. Older turns load as you scroll up");
}, 60000);

test("a server replaced while its replies hold few turns gives the reader their turn back, and a reader who moved meanwhile stays", async () => {
  // A reply holds 64 KiB here: about two dozen of these turns, where the pane asks for 50.
  const m = fakeMachine("m1");
  claudeOn(m, session(300, { reply: (k) => `reply ${k} ${"x".repeat(2400)}` }));
  const st = endServer("m1", { max: 65536 });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.turns.length).toBeGreaterThan(5);
  expect(s.turns.length).toBeLessThan(50);
  expect(s.turns.at(-1).prompt).toBe("prompt 300");
  expect(prompts(s)).toEqual(range(301 - s.turns.length, 300));
  // The reader goes back until 120 turns or more are held, and reads there: the tenth turn
  // held selected, the eighth at the top.
  expect(await pageUntil(v, cx, () => s.turns.length >= 120, () => place(v, "0:1", "0:1"))).toBe(true);
  const held = s.turns.length;
  const cut = droppedOf(s);
  place(v, "0:8", "0:10");
  const [top, sel] = [s.turns[7].prompt, s.turns[9].prompt];
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v))).toBe(true);
  // One reply held fewer turns than the pane had: the rest come back to the reader's turn.
  expect(s.turns.length).toBeLessThan(held);
  expect(winOf(s).floor).toBe(cut + 8);
  expect(await pageUntil(v, cx, () => winOf(s).floor === 0)).toBe(true);
  expect(droppedOf(s)).toBe(cut + 7);
  expect(prompts(s)).toEqual(range(cut + 8, 300));
  expect(v.findTurn(v.sel).prompt).toBe(sel);
  expect(v.findTurn(v.scrollTo.key).prompt).toBe(top);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);

  // Again, and this time the reader presses End while the turns come back: they stay there.
  place(v, "0:8", "0:10");
  const from = droppedOf(s);
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-3" && idle(v))).toBe(true);
  expect(winOf(s).floor).toBe(from + 8);
  v.action("latest", cx);
  const asked = older(st).length;
  expect(v.olderNow()).toBe(true);
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(winOf(s).floor).toBe(0);
  expect(older(st).length).toBe(asked);
  expect(v.follow).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 300");
}, 60000);

test("a server replaced by one that has not read the file yet shows the file's tail, then the window with the reader's turn", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` }));
  // The first server reads the file at once: the hold is for the one that takes its place.
  const held = heldRead();
  held.release();
  const st = endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", whole);
    const s = v.current();
    expect(prompts(s)).toEqual(range(351, 400));
    place(v, "0:2", "0:3");
    v.olderCheck(cx);
    expect(await waitFor(() => s.turns.length === 100 && idle(v))).toBe(true);
    place(v, "0:50", "0:53");
    expect(v.findTurn(v.sel).prompt).toBe("prompt 353");
    held.hold();
    st.replace();
    v.read(cx);
    expect(await waitFor(() => Boolean(s.endTail))).toBe(true);
    expect(s.turns.at(-1).prompt).toBe("prompt 400");
    expect(new Set(numbers(v))).toEqual(new Set(["…"]));
    expect(pulls(st).every((r) => r.since != null)).toBe(true);
    held.release();
    expect(await waitFor(() => whole(v) && parseSeq(s.cursor?.seq)?.gen === "endwin-2", 30000)).toBe(true);
    // As many turns as it held, under their numbers, with the reader's turn selected as before.
    expect(prompts(s)).toEqual(range(301, 400));
    expect(droppedOf(s)).toBe(300);
    expect(numbers(v).at(-1)).toBe("400");
    expect(v.findTurn(v.sel).prompt).toBe("prompt 353");
    expect(v.follow).toBe(false);
    expect(winOf(s).floor).toBe(0);
    expect(pulls(st).every((r) => r.since != null)).toBe(true);
  } finally {
    held.release();
  }
}, 90000);

test("a turn too large for one reply shows whole in the pane, from the newest page and from a page before", async () => {
  const big = (k) => `reply ${k} ${"y".repeat(70000)}`;
  const m = fakeMachine("m1");
  // Turns 5 and 55 are over the 64 KiB a reply holds here.
  claudeOn(m, session(60, { reply: (k) => (k === 5 || k === 55 ? big(k) : `reply ${k}`) }));
  const st = endServer("m1", { max: 65536 });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  const fetched = () => [...new Set(st.reqs.filter((r) => r.op === "turn").map((r) => r.n))];
  expect(prompts(s)).toEqual(range(11, 60));
  expect(fetched()).toEqual([55]);
  expect(s.turns[44].prompt).toBe("prompt 55");
  expect(JSON.stringify(s.turns[44])).toContain("y".repeat(70000));
  expect(numbers(v)[44]).toBe("55");
  place(v, "0:1", "0:1");
  v.olderCheck(cx);
  expect(await waitFor(() => droppedOf(s) === 0 && idle(v))).toBe(true);
  expect(prompts(s)).toEqual(range(1, 60));
  expect(fetched()).toEqual([55, 5]);
  expect(JSON.stringify(s.turns[4])).toContain("y".repeat(70000));
  expect(numbers(v)[4]).toBe("5");
  expect(note(v)).toBe(null);
}, 60000);
