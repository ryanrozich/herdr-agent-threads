// bun test: the search trace (main.js traceAdd), on the try branch: what each press of the
// older or newer step did, and every change of the selection that no press made while a
// search is on, kept as keys and numbers only, in the debug report and on the clipboard by the
// palette's "Copy the search trace". On the render harness, on a staged session.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

import { draw, scripted, setup, state } from "./render-harness.js";
import { turnId } from "../mods/agent-threads/core/ids.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + s * 1000).toISOString();
const turn = (n) => [
  { k: "p", o: "human", t: n % 4 === 0 ? `Open the settings card, take ${n}` : `Tidy the cart page, take ${n}`, ts: at(2 * n) },
  { k: "t", t: `Done with take ${n}.` }, { k: "d", ms: 1000, ts: at(2 * n + 1) },
];
// A pane on a session of 40 turns, every 4th naming the settings: 10 matches, searched for.
async function searched() {
  const r = await scripted(Array.from({ length: 40 }, (_, i) => turn(i + 1)).flat());
  r.v.width = 900;
  r.v.debug = false;
  r.frames = (k = 3) => { for (let i = 0; i < k; i++) { draw(r.v, r.cx); r.cx.flush(0); } return r.v.filterCount(); };
  r.frames();
  r.v.setQuery("settings", r.cx);
  expect(r.frames()).toBe("1 of 10 · newest first");
  r.v.trace.length = 0;
  return r;
}
const bare = (e) => { const { t, ...rest } = e; expect(typeof t).toBe("number"); return rest; };

test("a press of the older step is traced with its place and selection before and after", async () => {
  const { v, cx, frames } = await searched();
  expect(v.action("olderMatch", cx)).toBe(true);
  expect(v.trace.map(bare)).toEqual([{ e: "press", d: -1, sel: ["0:40", "0:36"], at: [1, 2], n: [10, 10], rows: 10, held: false, over: null, whole: true, pending: false, job: false, cuts: 0, draws: 6, moved: true }]);
  frames(2);
  expect(v.action("newerMatch", cx)).toBe(true);
  expect(bare(v.trace[1])).toMatchObject({ e: "press", d: 1, sel: ["0:36", "0:40"], at: [2, 1], n: [10, 10], draws: 2 });
  // The draws around a press add nothing.
  frames(3);
  expect(v.trace.length).toBe(2);
});

test("a draw Herdr stopped since the press before is counted on the next press", async () => {
  const { v, cx, frames } = await searched();
  v.action("olderMatch", cx);
  // As a stopped draw leaves the pane: its render still open at the next one.
  v.renderOpen = true;
  frames(1);
  v.action("olderMatch", cx);
  expect(v.trace.map((e) => [e.e, e.cuts, e.at])).toEqual([["press", 0, [1, 2]], ["press", 1, [2, 3]]]);
});

test("a selection the other pane's turn moved is traced with the pane it came from", async () => {
  const { v, cx } = await searched();
  v.terminal = "t4";
  v.trajPaneOpen = () => ({ pane: "p-traj" });
  const id = turnId(v.current().turns, v.findTurn("0:28"));
  state.shared["threads.turnSel"] = { t4: { key: "0:28", id, by: "other", at: Date.now() + 1000, pane: "trajectory" } };
  expect(v.syncSel()).toBe(true);
  expect(v.sel).toBe("0:28");
  expect(v.trace.map(bare)).toEqual([{ e: "sel", by: "syncSel:trajectory", sel: ["0:40", "0:28"] }]);
  // The press after it starts from there.
  v.action("olderMatch", cx);
  expect(bare(v.trace[1])).toMatchObject({ e: "press", sel: ["0:28", "0:24"], at: [4, 5] });
});

test("a selection moved by nothing the trace names is noted at the next draw, and a row's press as a click", async () => {
  const { v, cx, frames } = await searched();
  v.sel = "0:20";
  frames(1);
  v.click("0:12", cx);
  expect(v.trace.map(bare)).toEqual([{ e: "sel", by: "unseen:draw", sel: ["0:40", "0:20"] }, { e: "sel", by: "click", sel: ["0:20", "0:12"] }]);
});

test("with no search on nothing is traced, and the trace keeps its last 200 entries", async () => {
  const { v, cx, frames } = await searched();
  for (let i = 0; i < 130; i++) { v.action("olderMatch", cx); v.action("newerMatch", cx); }
  expect(v.trace.length).toBe(200);
  expect(v.trace.every((e) => e.e === "press")).toBe(true);
  v.setQuery("", cx);
  v.trace.length = 0;
  v.action("prev", cx);
  v.action("olderMatch", cx);
  frames(2);
  expect(v.trace).toEqual([]);
});

test("the trace holds no word of the session or the search, in the debug report and on the clipboard", async () => {
  const { v, cx } = await searched();
  v.terminal = "t4";
  v.action("olderMatch", cx);
  v.action("olderMatch", cx);
  expect(v.action("searchTrace", cx)).toBe(true);
  const copied = JSON.parse(cx.clip);
  expect(copied.searchTrace.length).toBe(2);
  expect(copied.searchTrace[1]).toMatchObject({ e: "press", at: [2, 3] });
  expect(state.shared["threads.searchTrace"].t4.length).toBe(2);
  for (const word of ["settings", "cart", "take", "Done"]) expect(cx.clip).not.toContain(word);
  // Copying it is no press and no move.
  expect(v.trace.length).toBe(2);
  v.debug = true;
  v.report();
  expect(state.shared["threads.debug"].t4.searchTrace.length).toBe(2);
  // The palette has the entry that copies it.
  const manifest = JSON.parse(readFileSync(new URL("../mods/agent-threads/mod.json", import.meta.url), "utf8"));
  expect(manifest.palette.find((p) => p.title === "Copy the search trace")?.command).toBe("agent-threads.searchTrace");
});
