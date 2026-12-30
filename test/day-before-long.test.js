// bun test: "[" goes to the first turn of the day before also when that turn is one of the older
// turns a long session has not loaded yet (issue #865). The server is the real one, in this
// process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { draw, setup, settleRows, sliced, fakeMachine } from "./render-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { winOf } from "../mods/agent-threads/endwin.js";
import { claudeOn, cleanup, endServer, idle, older, paneOn, promptLine, replyLine, session, sleep, waitFor } from "./endwin-harness.js";

setup();
afterEach(cleanup);

// A pane on a session of n turns whose turn k is of day dayOf(k), opened at its newest 50.
async function on(n, dayOf, st = {}) {
  const src = session(1);
  writeFileSync(src, `${Array.from({ length: n }, (_, i) => [promptLine(i + 1, `prompt ${i + 1}`, undefined, dayOf(i + 1)), replyLine(i + 1, `reply ${i + 1}`, undefined, dayOf(i + 1))].join("\n")).join("\n")}\n`);
  const m = fakeMachine("m1");
  claudeOn(m, src);
  const server = endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  return { v, cx, server, s: v.current() };
}
// The selected turn's own number in the session.
const at = (v) => { const t = v.findTurn(v.sel); return t ? t.n + droppedOf(v.current()) : null; };

test("the day before is in turns not loaded yet: they load, and the list goes to that day's first turn", async () => {
  const { v, cx, s, server } = await on(700, (k) => (k <= 20 ? 0 : k <= 90 ? 1 : 2));
  expect(droppedOf(s)).toBe(650);
  expect(v.action("prevDay", cx)).toBe(true);
  expect(await waitFor(() => at(v) === 21 && idle(v))).toBe(true);
  expect([v.follow, v.toBottom, v.scrollTo?.key ?? v.sel]).toEqual([false, false, v.sel]);
  expect(older(server).length).toBeLessThan(5);
}, 60000);

test("the day before is held in part: its first turn is gone to, not the oldest one held", async () => {
  const { v, cx } = await on(130, (k) => (k <= 40 ? 0 : k <= 100 ? 1 : 2));
  v.action("prevDay", cx);
  expect(await waitFor(() => at(v) === 41 && idle(v))).toBe(true);
  // And the one before it, the session's first.
  v.action("prevDay", cx);
  expect(await waitFor(() => at(v) === 1 && idle(v))).toBe(true);
  expect(v.action("prevDay", cx)).toBe(false);
}, 60000);

test("a day held whole is gone to at once, and nothing is asked for", async () => {
  const { v, cx, server } = await on(130, (k) => (k <= 40 ? 0 : k <= 95 ? 1 : k <= 110 ? 2 : 3));
  expect(v.action("prevDay", cx)).toBe(true);
  expect(at(v)).toBe(96);
  expect(older(server)).toEqual([]);
}, 60000);

test("a session of one day: the turns load to its first, and the reader stays where they are", async () => {
  const { v, cx, s } = await on(130, () => 0);
  v.action("prevDay", cx);
  expect(await waitFor(() => droppedOf(s) === 0 && idle(v))).toBe(true);
  await sleep(100);
  expect([at(v), v.follow]).toEqual([130, true]);
}, 60000);

test("a reader who moves on meanwhile is not pulled back", async () => {
  let go;
  const { v, cx, s } = await on(130, (k) => (k <= 40 ? 0 : 1), { gate: new Promise((r) => { go = r; }) });
  v.action("prevDay", cx);
  await sleep(100);
  v.action("prev", cx);
  const was = at(v);
  go();
  await waitFor(() => droppedOf(s) < 80 && idle(v), 3000);
  await sleep(200);
  expect(at(v)).toBe(was);
}, 60000);

test("a search shows its matches only: the day before is looked for among those, and nothing loads", async () => {
  const { v, cx, server } = await on(130, (k) => (k <= 100 ? 0 : 1));
  v.setQuery("prompt 1", cx);
  await waitFor(() => idle(v) && v.turnKeys(v.allRows()).length > 5);
  const n = older(server).length;
  v.action("prevDay", cx);
  await sleep(300);
  expect(older(server).length).toBe(n);
}, 60000);

test("the rows of a page that came are still being built: the day is found all the same", async () => {
  const { v, cx, s, server } = await on(700, (k) => (k <= 600 ? 0 : 1));
  sliced(v);
  v.buildMax = () => 1;
  settleRows(v, cx);
  v.action("prevDay", cx);
  for (let k = 0; k < 400 && !(at(v) === 1 && idle(v)); k++) { draw(v, cx); cx.flush(0); await sleep(5); }
  expect(at(v)).toBe(1);
  expect(droppedOf(s)).toBe(0);
  expect(older(server).length).toBeLessThan(6);
}, 60000);

test("no room for older turns, or none that come: the oldest turn held of the day before is shown", async () => {
  const full = await on(130, (k) => (k <= 100 ? 0 : 1));
  const opts = full.v.endOpts;
  full.v.endOpts = function (s) { return { ...opts.call(this, s), room: false }; };
  expect(full.v.action("prevDay", full.cx)).toBe(true);
  await sleep(200);
  expect([at(full.v), older(full.server).length, winOf(full.s).floor ?? 0]).toEqual([81, 0, 0]);
  cleanup();
  const failing = await on(130, (k) => (k <= 100 ? 0 : 1), { failOlder: 99 });
  expect(failing.v.action("prevDay", failing.cx)).toBe(true);
  await waitFor(() => older(failing.server).length > 0);
  expect(at(failing.v)).toBe(81);
}, 60000);

test("hidden agent messages are no turns to stop at, but one a pin went to is where the reader is", async () => {
  // Days of ten turns; every tenth turn, the first of its day, is an agent's message with no reply.
  const { v, cx, s } = await on(40, (k) => Math.floor((k - 1) / 10));
  for (const t of s.turns) if (t.n % 10 === 1) Object.assign(t, { agent: { name: "bot" }, finals: [], after: [] });
  s.version++;
  const go = (sel, name, visit = null) => { Object.assign(v, { sel, pinVisit: visit, follow: false, toBottom: false }); const did = v.action(name, cx); return [did, at(v)]; };
  expect(go("0:35", "prevDay")).toEqual([true, 22]);
  expect(go("0:25", "nextDay")).toEqual([true, 32]);
  // Turn 21 is hidden, and shown because a pin went to it.
  expect(go("0:21", "prevDay", "0:21")).toEqual([true, 12]);
  expect(go("0:21", "nextDay", "0:21")).toEqual([true, 32]);
}, 60000);

test("in a pane that has not landed anywhere yet, the page that comes ends without an error", async () => {
  const { v, cx, s } = await on(130, (k) => (k <= 80 ? 0 : k <= 100 ? 1 : 2));
  const errors = [];
  const spawn = cx.spawn;
  cx.spawn = (fn) => { const p = spawn(fn); p?.catch?.((e) => errors.push(String(e))); return p; };
  expect([v.landed, v.landN]).toEqual([undefined, undefined]);
  v.action("prevDay", cx);
  expect(await waitFor(() => droppedOf(s) < 80 && idle(v))).toBe(true);
  expect([at(v), errors]).toEqual([81, []]);
}, 60000);
