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

test("a scroll by the wheel alone that brings the top row near the oldest turn held asks for the page before, with no key pressed", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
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
  // The ninth turn held, and the row over it, which is of the eighth.
  const ninth = rows.findIndex((r) => r.key === "0:9");
  expect(ninth).toBeGreaterThan(0);
  expect(rows[ninth - 1].key).toMatch(/(^|:)0:8(:|$)/);
  // The reader has scrolled up there by the wheel: nothing selected near, not following.
  Object.assign(v, { follow: false, sel: null, toBottom: false, scrollTo: null });
  drawRange(v, ninth, ninth + 5);
  drawRange(v, ninth, ninth + 5);
  expect(v.topKey).toBe("0:9");
  expect(v.bottomShown).toBe(false);
  Object.assign(v, { stickyDue: false, toBottom: false, scrollTo: null });
  expect(v.olderNow()).toBe(false);
  // One row more draws the list alone, not the pane. The turns on screen changed, so the list
  // asks for a draw of the pane, and a page before is due: the top row is the eighth turn held.
  drawRange(v, ninth - 1, ninth + 4);
  expect(v.topKey).toBe(rows[ninth - 1].key);
  expect(v.stickyDue).toBe(true);
  expect(v.olderNow()).toBe(true);
  expect(older(st)).toEqual([]);
  // The 120 ms timer asks for the pane's draw, and that draw asks for the page after it.
  win = { start: ninth - 1, end: ninth + 4 };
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
  // One reply holds the newest 500, asked for at its end and never from the top, and the page
  // before them comes too before any of it is shown: the reader's turns never go.
  expect(ends(st).filter((r) => r.before == null).at(-1)).toMatchObject({ limit: 500 });
  expect(older(st).slice(before)).toEqual([expect.objectContaining({ before: 201, limit: 200 })]);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
  expect(prompts(s)).toEqual(range(1, 700));
  expect(droppedOf(s)).toBe(0);
  expect(winOf(s).floor).toBe(0);
  expect([v.sel, v.topKey, v.scrollTo, v.follow]).toEqual(["0:30", "0:28", null, false]);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 30");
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
  // One reply held fewer turns than the pane had: the rest came before any of it was shown.
  expect(prompts(s)).toEqual(range(cut + 1, 300));
  expect(s.turns.length).toBe(held);
  expect(v.findTurn(v.sel).prompt).toBe(sel);
  expect(v.findTurn(v.topKey).prompt).toBe(top);
  expect(v.scrollTo).toBe(null);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);

  // Again, and a page before fails: the turns held are fewer, and the rest come back to the
  // reader's turn.
  st.failOlder = 1;
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-3" && idle(v))).toBe(true);
  expect(s.turns.length).toBeLessThan(held);
  expect(winOf(s).floor).toBe(cut + 8);
  expect(await pageUntil(v, cx, () => winOf(s).floor === 0)).toBe(true);
  expect(droppedOf(s)).toBe(cut + 7);
  expect(prompts(s)).toEqual(range(cut + 8, 300));
  expect(v.findTurn(v.sel).prompt).toBe(sel);
  expect(v.findTurn(v.scrollTo.key).prompt).toBe(top);

  // Again, and this time the reader presses End while the turns come back: they stay there.
  place(v, "0:8", "0:10");
  const from = droppedOf(s);
  st.failOlder = 1;
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-4" && idle(v))).toBe(true);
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

test("a server replaced by one that has not read the file yet leaves the window as it is until the read is done", async () => {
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
    // Its tail came, whose turns have no numbers yet: the pane keeps what it has, and says so.
    expect(await waitFor(() => ends(st).at(-1)?.after != null)).toBe(true);
    expect(s.endTail).toBe(undefined);
    expect(prompts(s)).toEqual(range(301, 400));
    expect(numbers(v).at(-1)).toBe("400");
    expect(v.catchingUp()).toBe(true);
    expect(v.headerText()).toBe("400 turns");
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
  // Turns 5 and 55 are over the 64 KiB a reply holds here, on a server whose page is not held to a
  // fill (revision 3), so it is of 50 turns.
  claudeOn(m, session(60, { reply: (k) => (k === 5 || k === 55 ? big(k) : `reply ${k}`) }));
  const st = endServer("m1", { max: 65536, rev: 3 });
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

test("a first page held to bytes stops at a turn too large for one reply, which comes in pieces, and the turns before it come after", async () => {
  const big = (k) => `reply ${k} ${"y".repeat(100000)}`;
  const m = fakeMachine("m1");
  // Turns 41 to 60 are each over the 64 KiB a reply holds here: a page that named them all would
  // have the pane fetch 2 MB before it showed a turn.
  claudeOn(m, session(60, { reply: (k) => (k > 40 ? big(k) : `reply ${k}`) }));
  const st = endServer("m1", { max: 65536 });
  const { v } = await paneOn("m1/t4", (v) => v.current()?.turns.length > 0);
  const s = v.current();
  expect(prompts(s)).toEqual(["prompt 60"]);
  expect([...new Set(st.reqs.filter((r) => r.op === "turn").map((r) => r.n))]).toEqual([60]);
  expect(st.reqs.filter((r) => r.op === "turn").every((r) => r.max > 0)).toBe(true);
  expect(JSON.stringify(s.turns[0])).toContain("y".repeat(100000));
  expect(numbers(v)).toEqual(["60"]);
}, 60000);

test("a server from before fill is asked as it was, for a page of 50 turns and no more", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(120, { reply: (k) => `reply ${k} ${"x".repeat(9000)}` }));
  const st = endServer("m1", { rev: 3 });
  const { v, cx } = await paneOn("m1/t4");
  expect(prompts(v.current())).toEqual(range(71, 120));
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(ends(st).length).toBe(1);
  expect(st.reqs.filter((r) => r.op === "turns" && ("fill" in r || "max" in r))).toEqual([]);
}, 60000);
