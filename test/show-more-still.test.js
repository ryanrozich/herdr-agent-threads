// The Inspector's Message and Thinking tabs: a press on Show more leaves the text where it is. The
// line "Showing the first ..." goes in the draw that has text past the old end, not a draw before
// it, which would leave the page shorter than it was. Made-up sessions only.
import { expect, test } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";
import { MSG_MD, TAB_MD, tabMd } from "./thinking-words.js";
import { thinkPage } from "../mods/agent-threads/thinkmd.js";

setup();
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
const paras = (n, from = 0) => Array.from({ length: n }, (_, i) => `Shelf ${from + i}. ${"twelve boxes and ".repeat(12)}one more.`).join("\n\n");
// A clock by which each draw has time for one piece.
const slow = () => { let t = 0; return () => (t += 10); };
const own = (md) => md;
const all = (page, text, ver = "a") => { do thinkPage(page, text, ver, own, slow()); while (page.job); return page; };

// What stands on screen after each draw until the page is whole: whether the line is there, how
// much text, and in how many pieces.
function draws(page, text, ver = "a") {
  const out = [];
  do { thinkPage(page, text, ver, own, slow()); out.push([page.shown < text.length, page.list.join("\n\n").length, page.list.length]); } while (page.job);
  return out;
}

test("the line stays as long as the old text does, and goes with the first piece past it", () => {
  const text = paras(80);
  const page = all({ n: 6000 }, text);
  const [first, had, pieces] = [page.shown, page.list.join("\n\n").length, page.list.length];
  expect(first).toBeLessThan(6000);
  page.n *= 4;
  const seen = draws(page, text);
  // Some draws had only the old text, or its last piece whole.
  expect(seen.filter(([line]) => line).length).toBeGreaterThan(1);
  for (const [line, chars, n] of seen) {
    expect(chars).toBeGreaterThanOrEqual(had);
    expect(line).toBe(n <= pieces);
  }
  expect([page.shown, seen.at(-1)[0]]).toEqual([text.length, false]);
});

test("with more still to come the figure changes as the text does", () => {
  const text = paras(400);
  const page = all({ n: 6000 }, text);
  const first = page.shown;
  page.n *= 4;
  thinkPage(page, text, "a", own, slow());
  expect(page.shown).toBe(first);
  // New link rules, and a draw Herdr stopped, in the middle of it: the page goes on to its new end.
  thinkPage(page, text, "b", own, slow());
  expect(page.shown).toBe(first);
  page.cut = true;
  while (page.job) thinkPage(page, text, "b", own, slow());
  expect(page.shown).toBeGreaterThan(20000);
  expect(page.list.join("\n\n").match(/Shelf \d+/g)).toEqual(text.slice(0, page.shown).match(/Shelf \d+/g));
});

test("a text shown whole that goes on never gets the line for a draw", () => {
  const text = paras(20);
  const page = all({ n: 24000 }, text);
  expect(page.shown).toBe(text.length);
  const longer = `${text}\n\n${paras(5, 20)}`;
  expect(draws(page, longer).map(([line]) => line)).not.toContain(true);
});

// One tab of the reply's detail in the pane, where each draw has time for one piece.
async function pressed({ text, thinking = null, tab, button, id }) {
  const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}Z`;
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Count the shelves", ts: ts(0) }, { k: "t", t: text }, { k: "d", ms: 9000, ts: ts(9) }]);
  Object.assign(v, { width: 960, paneW: 960 });
  if (thinking) v.thinkEntry = () => ({ st: "ok", found: true, cells: { get: () => ({ text: thinking, held: 0 }), values: () => [] } });
  v.enterTraj();
  Object.assign(v, { rootH: 720, tlistH: 526, tdetail: true, dtabs: { model: tab } });
  frame(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.lk === "reply").key;
  const linkOne = v.linkOne.bind(v);
  v.linkOne = (md) => { const t0 = performance.now(); while (performance.now() - t0 < 8); return linkOne(md); };
  let c = frame(v, cx);
  while (v.dthinkN.job) c = frame(v, cx);
  const look = () => [idx(c, button) >= 0, tabMd(c, id).join("\n\n").length];
  const before = look();
  press(c, button, cx);
  const seen = [];
  do { c = frame(v, cx); seen.push(look()); } while (v.dthinkN.job);
  return { before, seen };
}

test("in the Message tab the line and the button stay until the new text is there", async () => {
  const { before, seen } = await pressed({ text: paras(80), tab: "message", button: "th-traj-detail-all", id: MSG_MD });
  expect([before[0], seen[0][0], seen.at(-1)[0]]).toEqual([true, true, false]);
  for (const [line, chars] of seen) expect(chars).toBeGreaterThan(line ? before[1] - 1 : before[1] + 200);
});

test("and in the Thinking tab", async () => {
  const { before, seen } = await pressed({ text: "Done.", thinking: paras(200), tab: "thinking", button: "th-traj-think-all", id: TAB_MD });
  expect([before[0], seen[0][0], seen.at(-1)[0]]).toEqual([true, true, false]);
  for (const [line, chars] of seen) expect(chars).toBeGreaterThan(line ? before[1] - 1 : before[1] + 200);
});
