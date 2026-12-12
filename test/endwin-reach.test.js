// bun test: a pane reaching back for a turn before the ones it holds of a session held by its
// end (mods/agent-threads/endwin.js reach, paneCheck): the reach ends when its reader goes
// elsewhere, it lands in the pane that made it whichever pane's page brought the turn, it says
// so once when the window has no room, and it works for a session a /clear put above a newer
// one, whose number a "#N" jump does not take for the newer session's. The server is the real
// one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine } from "./render-harness.js";
import { BUDGET, droppedOf, windowState } from "../mods/agent-threads/budget.js";
import { WIN_KEEP, winOf } from "../mods/agent-threads/endwin.js";
import { ID2, claudeOn, cleanup, endServer, idle, older, pageUntil, paneOn, place, prompts, range, secondPane, session, waitFor } from "./endwin-harness.js";

setup();
afterEach(cleanup);

// The pane after a /clear in its terminal: a new transcript in the folder, which the claude's
// record names, looked up as a follow's "new" has it looked up.
async function cleared(m, v, cx, src) {
  const was = v.current();
  claudeOn(m, src, ID2);
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && v.current() !== was && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  expect(v.sessions[0]).toBe(was);
  return v.current();
}

test("a reader who goes elsewhere while the pages for an older turn come is left where they went", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(droppedOf(s)).toBe(650);
  // Home: the first page of the way to turn 1 is out.
  let open;
  st.gate = new Promise((r) => { open = r; });
  place(v, "0:40", "0:50", true);
  expect(v.action("first", cx)).toBe(true);
  expect(await waitFor(() => older(st).length === 1)).toBe(true);
  expect(winOf(s).floor).toBe(1);
  // End, before that page lands.
  expect(v.action("latest", cx)).toBe(true);
  st.gate = null;
  open();
  expect(await waitFor(() => s.turns.length === 550 && idle(v))).toBe(true);
  // The page that was out came in above the turns held. The reach is over, no other page is
  // asked for, and the reader is at the newest turn, following it.
  expect(winOf(s).floor).toBe(0);
  expect(v.follow).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 700");
  expect(v.scrollTo ?? null).toBe(null);
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(older(st).length).toBe(1);
  expect(v.follow).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 700");
  // Back at the newest turn, the turns that page brought are let go again.
  expect(s.turns.length).toBe(WIN_KEEP);

  // The same with a page that fails: the reader picks another turn during the pause, and the
  // page is not asked for again on their behalf.
  v.olderWait = [30, 60, 90];
  st.failOlder = 1;
  expect(v.action("first", cx)).toBe(true);
  expect(await waitFor(() => older(st).length === 2 && idle(v))).toBe(true);
  expect(winOf(s).floor).toBe(1);
  v.action("prev", cx);
  const picked = v.sel;
  expect(await waitFor(() => winOf(s).wait <= Date.now())).toBe(true);
  expect(v.olderNow()).toBe(true);
  v.olderCheck(cx);
  await waitFor(() => idle(v));
  expect(winOf(s).floor).toBe(0);
  expect(older(st).length).toBe(2);
  expect(v.sel).toBe(picked);
  expect(v.olderNow()).toBe(false);
}, 60000);

test("with two panes on one session, the turn reached for lands in the pane that reached, whichever pane's page brought it", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const a = await paneOn("m1/t4");
  const s = a.v.current();
  const b = await secondPane("m1/t4");
  expect(b.v.current()).toBe(s);
  // Pane b's reader is near the oldest turn held, and its page is out.
  let open;
  st.gate = new Promise((r) => { open = r; });
  place(b.v, "0:1", "0:2");
  b.v.olderCheck(b.cx);
  expect(await waitFor(() => older(st).length === 1)).toBe(true);
  // Pane a reaches for turn 640 meanwhile: "#640" and Enter. One request at a time: none of its own.
  place(a.v, "0:40", "0:50", true);
  a.v.setQuery("#640", a.cx);
  a.v.action("open", a.cx);
  expect(winOf(s).floor).toBe(640);
  expect(winOf(s).by).toBe(a.v);
  expect(older(st).length).toBe(1);
  st.gate = null;
  open();
  expect(await waitFor(() => droppedOf(s) === 600 && idle(b.v))).toBe(true);
  // Pane b's page holds turn 640. It lands nothing in pane b, whose reader keeps turn 652
  // selected and the row at the top.
  expect(b.v.findTurn(b.v.sel).prompt).toBe("prompt 652");
  expect(b.v.scrollTo?.how).toBe("top");
  expect(b.v.follow).toBe(false);
  expect(winOf(s).floor).toBe(640);
  // Pane a's own check lands it there, with no page more.
  expect(a.v.olderNow()).toBe(true);
  a.v.olderCheck(a.cx);
  expect(a.v.findTurn(a.v.sel).prompt).toBe("prompt 640");
  expect(a.v.follow).toBe(false);
  expect(a.v.scrollTo).toMatchObject({ key: a.v.sel, how: "center" });
  expect(winOf(s).floor).toBe(0);
  expect(b.v.findTurn(b.v.sel).prompt).toBe("prompt 652");
  await waitFor(() => idle(a.v));
  expect(older(st).length).toBe(1);
}, 60000);

test("a reach the window has no room for ends at once, and its pane says so once", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  const says = [];
  const say = v.say.bind(v);
  v.say = (text, ...rest) => { says.push(text); return say(text, ...rest); };
  // Other panes' sessions fill the window's budget past four fifths.
  const other = { bytes: Math.floor(BUDGET * 0.85), shares: false };
  windowState().panes.add(other);
  try {
    expect(v.endLine(s)).toBe("Showing the newest 50 of 700 turns. This window has no room for older ones");
    place(v, "0:40", "0:50", true);
    expect(v.action("first", cx)).toBe(true);
    expect(says).toEqual(["#1 is older than this window can hold"]);
    expect(v.toast?.text).toBe("#1 is older than this window can hold");
    expect(winOf(s).floor).toBe(0);
    // The reach is over: later checks say nothing more and ask for nothing, also with the
    // reader at the oldest turn held.
    v.olderCheck(cx);
    place(v, "0:1", "0:1");
    expect(v.olderNow()).toBe(false);
    v.olderCheck(cx);
    await waitFor(() => idle(v));
    expect(says.length).toBe(1);
    expect(older(st)).toEqual([]);
    expect(s.turns.length).toBe(50);
  } finally {
    windowState().panes.delete(other);
  }
  // With room again the same key loads back to turn 1.
  expect(v.endLine(s)).toBe("Showing the newest 50 of 700 turns. Older turns load as you scroll up");
  expect(v.action("first", cx)).toBe(true);
  expect(await pageUntil(v, cx, () => droppedOf(s) === 0)).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 1");
  expect(says.length).toBe(1);
}, 60000);

test("a session held by its end that a /clear put above a new one still loads its older turns", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const old = v.current();
  expect(droppedOf(old)).toBe(80);
  const now = await cleared(m, v, cx, session(3, { id: ID2, prompt: (k) => `later ${k}` }));
  expect(prompts(now)).toEqual(["later 1", "later 2", "later 3"]);
  // The old session keeps its line over its turns, and what the line says still holds.
  expect(v.endLine(old)).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  expect(older(st)).toEqual([]);
  // The reader scrolls up to the top of the old session.
  place(v, "tail:0", null);
  expect(v.olderNow()).toBe(true);
  v.olderCheck(cx);
  expect(await waitFor(() => old.turns.length === 100 && idle(v, old))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ from: "end", before: 81, limit: 50 })]);
  expect(prompts(old)).toEqual(range(31, 130));
  expect(prompts(now)).toEqual(["later 1", "later 2", "later 3"]);
  expect(v.endLine(old)).toBe("Showing the newest 100 of 130 turns. Older turns load as you scroll up");
  // Home is the first turn of the oldest session shown: it loads back to it.
  place(v, "1:1", "1:3", true);
  expect(v.action("first", cx)).toBe(true);
  expect(await pageUntil(v, cx, () => droppedOf(old) === 0, null, 20, old)).toBe(true);
  expect(prompts(old)).toEqual(range(1, 130));
  expect(v.sel).toBe("0:1");
  expect(v.findTurn(v.sel).prompt).toBe("prompt 1");
  expect(v.follow).toBe(false);
  expect(v.endLine(old)).toBe(null);
  expect(older(st).map((r) => [r.before, r.limit])).toEqual([[81, 50], [31, 30]]);
}, 60000);

test("a number before the turns held of the newest session is that session's turn, not an older session's of the same number", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(8, { prompt: (k) => `first ${k}` }));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const old = v.current();
  expect(old.turns.length).toBe(8);
  const s = await cleared(m, v, cx, session(130, { id: ID2 }));
  expect(prompts(s)).toEqual(range(81, 130));
  expect(droppedOf(s)).toBe(80);
  // Turn 100 of the new session is held. Its turn 5 is not: "#5" is still that turn, which
  // loads, and never the old session's fifth turn.
  expect(v.jumpKey(100)).toBe("1:20");
  expect(v.jumpKey(5)).toBe(null);
  v.setQuery("#5", cx);
  expect(v.filterCount()).toBe("turn 5 · Enter loads it");
  expect(!v.sel || v.findTurn(v.sel).prompt !== "first 5").toBe(true);
  v.action("open", cx);
  expect(await waitFor(() => droppedOf(s) === 4 && idle(v))).toBe(true);
  expect(older(st)).toEqual([expect.objectContaining({ before: 81, limit: 76 })]);
  expect(v.sel).toBe("1:1");
  expect(v.findTurn(v.sel).prompt).toBe("prompt 5");
  expect(old.turns.length).toBe(8);
  // A number no session has is still no turn.
  v.setQuery("#131", cx);
  expect(v.filterCount()).toBe("no turn 131");
  // Home with the oldest session held whole: its first turn, with nothing to load.
  v.setQuery("", cx);
  v.action("first", cx);
  expect(v.findTurn(v.sel).prompt).toBe("first 1");
  await waitFor(() => idle(v));
  expect(older(st).length).toBe(1);
}, 60000);
