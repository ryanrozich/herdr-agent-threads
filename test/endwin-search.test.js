// bun test: a search of a session the pane holds by its end (endwin.js) when its server gives
// no result (the search fails, or the server has none): the pane searches the turns it holds
// and says that is what the count covers. It does not load the session to search it.
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine, draw } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, note, older, paneOn, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";

setup();
afterEach(cleanup);

const walrus = (k) => (k === 12 || k === 660 || k === 690 ? `reply ${k} with a walrus` : `reply ${k}`);
async function searched(st, q = "walrus") {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { reply: walrus }));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.width = 600; v.paneW = 628; v.rootH = 700;
  v.setQuery(q, cx);
  // What the field says once the rows are built and any search has answered.
  const says = async (text) => { await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return v.filterCount() === text && idle(v); }, 5000); return v.filterCount(); };
  return { v, cx, s, st, says };
}

test("a search the server fails is made of the turns held, says so, and loads no older turn", async () => {
  const { v, cx, s, st, says } = await searched({ failSearch: true });
  expect(await says("1 of 2 · in the newest 50 turns")).toBe("1 of 2 · in the newest 50 turns");
  expect(st.reqs.some((r) => r.op === "search")).toBe(true);
  expect(v.searchView(s, "walrus")).toBe(null);
  // Draws and checks go on: still nothing comes.
  for (let i = 0; i < 5; i++) { draw(v, cx); cx.flush(0); v.olderCheck(cx); await waitFor(() => idle(v), 2000); }
  expect(older(st)).toEqual([]);
  expect(droppedOf(s)).toBe(650);
  expect(s.turns.length).toBe(50);
  expect(note(v)).toBe("Showing the newest 50 of 700 turns. Older turns load as you scroll up");
  // A step says where it is among the turns held, and not that the oldest there is the first.
  for (let i = 0; i < 2 && v.findTurn(v.sel)?.prompt !== "prompt 660"; i++) v.action("olderMatch", cx);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 660");
  expect(await says("2 of 2 · in the newest 50 turns")).toBe("2 of 2 · in the newest 50 turns");
  // One more step back has no result to reach by: nothing loads.
  v.action("olderMatch", cx);
  await waitFor(() => idle(v), 2000);
  expect(older(st)).toEqual([]);
}, 60000);

test("a search with no match among the turns held says where it looked", async () => {
  const { st, says } = await searched({ failSearch: true }, "prompt 12 ");
  expect(await says("No matches in the newest 50 turns")).toBe("No matches in the newest 50 turns");
  expect(older(st)).toEqual([]);
}, 60000);

test("a search the server answers counts the whole session, with no words about the turns held", async () => {
  const { v, s, st, says } = await searched({});
  expect(await says("1 of 3 · newest first")).toBe("1 of 3 · newest first");
  expect(v.searchPart()).toBe("");
  expect(older(st)).toEqual([]);
  expect(s.turns.length).toBe(50);
}, 60000);
