// bun test: a session above a /clear, held by its end (endwin.js), whose server was replaced or
// whose file is another one. Nothing reads such a session, so the page before that finds it out
// has it opened again (reopen), with every pane's turns, place and reach kept. One whose pages go
// on being another server's stops being asked for after OTHER_TRIES until a reader asks again.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { setup, fakeMachine, H } from "./render-harness.js";
import { claimRead, droppedOf, holdSession } from "../mods/agent-threads/budget.js";
import { OTHER_TRIES, catching, winOf } from "../mods/agent-threads/endwin.js";
import { failure, parseSeq } from "../mods/agent-threads/server/protocol.js";
import { ID2, claudeOn, cleanup, endServer, ends, idle, older, pageUntil, paneOn, place, prompts, range, secondPane, session, sleep, waitFor } from "./endwin-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);
afterEach(cleanup);
const runOf = (s) => parseSeq(s.cursor?.seq)?.gen;
const free = (v, s) => idle(v, s) && !catching(s);

// A pane showing a session of n turns (its newest 50 held) above a /clear, its reader at the end.
async function above(n = 130) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const old = v.current();
  claudeOn(m, session(3, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && v.current() !== old && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  expect(droppedOf(old)).toBe(n - 50);
  v.olderWait = [20, 20, 20];
  return { st, v, cx, old, now: v.current(), file };
}
// As the pane's draws and its 1 s timer do, until `until` holds or ms are over.
async function ticks(v, cx, until, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end && !until();) { v.olderCheck(cx); await sleep(20); }
  return until();
}
// Every reply about the session with this id is of a server that started just now.
function everNew(id) {
  const hook = H.rpcHook;
  let run = 0;
  H.rpcHook = async (on, req) => {
    const r = await hook(on, req);
    const c = r?.ok?.cursor;
    if (req.op === "turns" && req.file.includes(id) && c) c.seq = c.seq.replace(/^[^.]+/, `other-${++run}`);
    return r;
  };
}
const oldId = (old) => old.id;

test("Home on a session above a /clear whose server was replaced loads and selects its first turn", async () => {
  const { st, v, cx, old, now } = await above();
  const held = old.turns.slice();
  st.replace();
  v.action("first", cx);
  expect(await pageUntil(v, cx, () => droppedOf(old) === 0, null, 40, old)).toBe(true);
  expect(prompts(old)).toEqual(range(1, 130));
  expect(v.sel).toBe("0:1");
  expect(runOf(old)).toBe("endwin-2");
  // The turns it held are the ones it had, not built again, and the current session is as it was.
  expect(held.every((t, i) => old.turns[80 + i] === t)).toBe(true);
  expect(prompts(now)).toEqual(["later 1", "later 2", "later 3"]);
  expect([winOf(old).others, catching(old)]).toEqual([0, false]);
});

test("scrolling up in it brings the page before, and the row the reader is on stays", async () => {
  const { st, v, cx, old } = await above();
  st.replace();
  place(v, "0:2", "0:3");
  const at = [v.topKey, v.sel].map((k) => v.findTurn(k).prompt);
  expect(await ticks(v, cx, () => droppedOf(old) === 30 && free(v, old))).toBe(true);
  expect([v.topKey, v.sel].map((k) => v.findTurn(k).prompt)).toEqual(at);
  expect(v.follow).toBe(false);
});

test("pages that are always another server's are asked for three times, and again only when the reader asks", async () => {
  const { st, v, cx, old } = await above();
  everNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(OTHER_TRIES);
  expect(prompts(old)).toEqual(range(81, 130));
  // Home again: at once, and three more at most.
  v.action("first", cx);
  v.olderCheck(cx);
  expect(await ticks(v, cx, () => older(st).length >= 2 * OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(2 * OTHER_TRIES);
});

test("after the stop a scroll near the oldest turn asks again, once the pause is over", async () => {
  const { st, v, cx, old } = await above();
  everNew(oldId(old));
  place(v, "0:2", "0:3");
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 200);
  expect(older(st).length).toBe(OTHER_TRIES);
  const w = winOf(old);
  w.wait = Date.now() + 60000;
  v.readerMoved();
  await ticks(v, cx, () => false, 200);
  expect(older(st).length).toBe(OTHER_TRIES);
  w.wait = 0;
  expect(await ticks(v, cx, () => older(st).length > OTHER_TRIES)).toBe(true);
});

test("a session above a /clear whose file is gone keeps its turns and is asked for three times", async () => {
  const { st, v, cx, old, file } = await above();
  rmSync(file);
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(OTHER_TRIES);
  expect(prompts(old)).toEqual(range(81, 130));
});

test("with no room in the window for the copy, the session stays as it was", async () => {
  const { st, v, cx, old } = await above();
  st.replace();
  const guard = v.pullGuard.bind(v);
  v.pullGuard = (s, io) => (io?.of ? (io.over = true) : guard(s, io));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  expect([old.loaded, runOf(old), droppedOf(old)]).toEqual([true, "endwin-1", 80]);
  expect(prompts(old)).toEqual(range(81, 130));
  // Room again: Home gets there.
  v.pullGuard = guard;
  v.action("first", cx);
  expect(await pageUntil(v, cx, () => droppedOf(old) === 0, null, 40, old)).toBe(true);
});

test("two panes on the older session: it is opened again once, and the other pane's place stays", async () => {
  const { st, v, cx, old } = await above();
  const b = await secondPane("m1/t4");
  if (!b.v.sessions.includes(old)) { holdSession(b.v.mem, old.id, old.file, () => old, old.on ?? null); b.v.sessions.unshift(old); }
  b.v.olderWait = [20, 20, 20];
  place(b.v, "0:20", "0:22");
  const at = [b.v.topKey, b.v.sel].map((k) => b.v.findTurn(k).prompt);
  st.replace();
  const from = st.reqs.length;
  v.action("first", cx);
  expect(await ticks(v, cx, () => { b.v.olderCheck(b.cx); return droppedOf(old) === 0; })).toBe(true);
  const firsts = ends({ reqs: st.reqs.slice(from) }).filter((r) => r.before == null && r.file === older(st)[0].file);
  expect(firsts.length).toBe(1);
  expect([b.v.topKey, b.v.sel].map((k) => b.v.findTurn(k).prompt)).toEqual(at);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 1");
});

test("a server that is away is not given up: five time-outs, then the page", async () => {
  const { st, v, cx, old } = await above();
  st.failOlder = 5;
  v.action("first", cx);
  expect(await ticks(v, cx, () => droppedOf(old) === 0)).toBe(true);
  expect(older(st).length).toBe(6);
});

test("a time-out between two pages of another server starts the count again", async () => {
  const { st, v, cx, old } = await above();
  everNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= 2 && free(v, old))).toBe(true);
  expect(winOf(old).others).toBe(2);
  st.failOlder = 1;
  expect(await ticks(v, cx, () => older(st).length >= 3 + OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(3 + OTHER_TRIES);
});

test("a server that gives no answer to the opening leaves the session as it was, and it is tried again", async () => {
  const { st, v, cx, old } = await above();
  st.replace();
  const hook = H.rpcHook;
  let refused = 0;
  H.rpcHook = async (on, req) => (req.op === "turns" && req.before == null && req.file.includes(oldId(old)) && refused < 1 ? (refused++, failure(req.id, "timeout", "made up")) : hook(on, req));
  v.action("first", cx);
  expect(await ticks(v, cx, () => refused === 1 && free(v, old))).toBe(true);
  expect(prompts(old)).toEqual(range(81, 130));
  expect(old.loaded).toBe(true);
  expect(await ticks(v, cx, () => droppedOf(old) === 0)).toBe(true);
});

test("while another pane reads the session it is not opened again beside that read", async () => {
  const { st, v, cx, old } = await above();
  const b = await secondPane("m1/t4");
  if (!b.v.sessions.includes(old)) { holdSession(b.v.mem, old.id, old.file, () => old, old.on ?? null); b.v.sessions.unshift(old); }
  expect(claimRead(b.v.mem, old, 7)).toBe(true);
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= 1 && free(v, old))).toBe(true);
  expect(runOf(old)).toBe("endwin-1");
  expect(ends(st).filter((r) => r.before == null && r.file === older(st)[0].file).length).toBe(1);
});

test("a pane that closes while it opens the session again leaves it free for the other pane", async () => {
  const { st, v, cx, old } = await above();
  const b = await secondPane("m1/t4");
  if (!b.v.sessions.includes(old)) { holdSession(b.v.mem, old.id, old.file, () => old, old.on ?? null); b.v.sessions.unshift(old); }
  b.v.olderWait = [20, 20, 20];
  st.replace();
  // The opening's first page never comes, as for a pane whose task ended with it.
  const hook = H.rpcHook;
  let stuck = false;
  H.rpcHook = (on, req) => (!stuck && req.op === "turns" && req.before == null && req.file.includes(oldId(old)) ? ((stuck = true), new Promise(() => {})) : hook(on, req));
  v.action("first", cx);
  expect(await ticks(v, cx, () => stuck)).toBe(true);
  expect(catching(old)).toBe(true);
  v.close();
  expect(catching(old)).toBe(false);
  b.v.action("first", b.cx);
  expect(await ticks(b.v, b.cx, () => droppedOf(old) === 0)).toBe(true);
  expect(b.v.findTurn(b.v.sel).prompt).toBe("prompt 1");
});
