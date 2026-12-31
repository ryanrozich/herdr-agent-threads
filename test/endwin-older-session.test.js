// bun test: a session above a /clear, held by its end (endwin.js), whose server was replaced or
// whose file is another one. Nothing reads such a session, so the page before that finds it out
// has it opened again (reopen), with every pane's turns, place and reach kept. One whose pages go
// on being another server's stops being asked for after OTHER_TRIES until a reader asks again.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, makeCx, unsliced, H, Threads } from "./render-harness.js";
import { REOPEN_STALL, claimRead, deadRead, dropRead, droppedOf, holdRead, holdSession, readerOf, takeRead } from "../mods/agent-threads/budget.js";
import { OTHER_TRIES, WIN_KEEP, catching, forgetWin, letGo, pageOlder, winOf } from "../mods/agent-threads/endwin.js";
import { failure, parseSeq } from "../mods/agent-threads/server/protocol.js";
import { CWD, ID2, claudeOn, cleanup, endServer, ends, idle, older, pageUntil, paneOn, place, prompts, range, secondPane, session, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);
// The clock, moved on by later(ms) for waits no test can sit through.
const real = Date.now;
let clock = null;
function later(ms) {
  const was = clock?.ahead ?? 0;
  clock ??= spyOn(Date, "now").mockImplementation(() => real() + clock.ahead);
  clock.ahead = was + ms;
}
const more = [];
afterEach(() => { clock?.mockRestore(); clock = null; for (const v of more.splice(0)) v.close(); cleanup(); });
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
  return { m, st, v, cx, old, now: v.current(), file };
}
// As the pane's draws and its 1 s timer do, until `until` holds or ms are over.
async function ticks(v, cx, until, ms = 15000) {
  // By the real clock: a test moves the other one on (later).
  for (const end = real() + ms; real() < end && !until();) { v.olderCheck(cx); await sleep(20); }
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
// Every page before is of another server run; a session opened again is not.
function pagesNew(id) {
  const hook = H.rpcHook;
  let run = 0;
  H.rpcHook = async (on, req) => {
    const r = await hook(on, req);
    const c = r?.ok?.cursor;
    if (req.op === "turns" && req.before != null && req.file.includes(id) && c) c.seq = c.seq.replace(/^[^.]+/, `other-${++run}`);
    return r;
  };
}
// A pane on another terminal of the machine, whose agent has the older session again: its
// current one.
async function onOlder(m, id) {
  const pid = 99999996;
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: CWD }));
  H.state.terminals.push({ address: "m1/t5", status: "idle", name: "claude" });
  H.state.panes.push({ pane: "b0", tab: "A", terminal: "m1/t5", program: { key: "claude", name: "Claude Code" } });
  H.hcBy["m1/t5"] = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd: CWD }, cwd: CWD });
  const v = unsliced(new Threads());
  more.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  const was = H.state.props;
  H.state.props = { terminal: "m1/t5", debug: true };
  v.init(H.state.props, cx);
  expect(await waitFor(() => !v.resolving && v.prefsLoaded && Boolean(v.current()?.loaded) && !v.reading)).toBe(true);
  H.state.props = was;
  v.olderWait = [20, 20, 20];
  return { v, cx };
}
// The first page of an opening of session id waits until release().
function held(id) {
  const hook = H.rpcHook;
  const g = { hits: 0, release: null };
  const p = new Promise((r) => { g.release = r; });
  H.rpcHook = async (on, req) => {
    if (!g.hits && req.op === "turns" && req.from === "end" && req.before == null && req.file.includes(id)) { g.hits++; await p; }
    return hook(on, req);
  };
  return g;
}

test("Home on a session above a /clear whose server was replaced loads and selects its first turn", async () => {
  const { st, v, cx, old, now } = await above();
  const held = old.turns.slice();
  st.replace();
  // The clock held, so the comparing is not cut short (ALIKE_MS) by a stall of the test machine.
  const still = spyOn(performance, "now").mockReturnValue(performance.now());
  try {
    v.action("first", cx);
    expect(await pageUntil(v, cx, () => droppedOf(old) === 0, null, 40, old)).toBe(true);
  } finally { still.mockRestore(); }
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

test("a session that opens again well, but whose pages stay another server's, is asked for three times too", async () => {
  const { st, v, cx, old } = await above();
  st.replace();
  pagesNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  expect(runOf(old)).toBe("endwin-2");
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(OTHER_TRIES);
});

test("a pane that comes after the others stopped has the session opened again when its reader scrolls up", async () => {
  const { st, v, cx, old } = await above();
  const hook = H.rpcHook;
  everNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 200);
  H.rpcHook = hook;
  st.replace();
  const b = await secondPane("m1/t4");
  if (!b.v.sessions.includes(old)) { holdSession(b.v.mem, old.id, old.file, () => old, old.on ?? null); b.v.sessions.unshift(old); }
  b.v.olderWait = [20, 20, 20];
  winOf(old).wait = 0;
  place(b.v, "0:2", "0:3");
  expect(await ticks(b.v, b.cx, () => droppedOf(old) < 80)).toBe(true);
});

test("a pane whose current session it is does not follow it while another pane opens it again", async () => {
  const { m, st, v, cx, old } = await above();
  const b = await onOlder(m, oldId(old));
  expect(b.v.current()).toBe(old);
  for (const x of [cx, b.cx]) x.sleepHook = sleep;
  await sleep(300);
  const g = held(oldId(old));
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  expect(readerOf(old)).toBe(v);
  // The follow that was out ends with the server; none goes on from the old cursor.
  await sleep(500);
  const n = st.reqs.length;
  await sleep(1500);
  expect(st.reqs.slice(n).filter((r) => r.op === "follow" && r.file.includes(oldId(old))).length).toBe(0);
  g.release();
  expect(await ticks(v, cx, () => droppedOf(old) === 0)).toBe(true);
  expect(b.v.current().turns.length).toBe(130);
});

test("an opening that Herdr stops in the middle holds the session for 150 s at most", async () => {
  const { m, st, v, cx, old, file } = await above();
  const b = await onOlder(m, oldId(old));
  const g = held(oldId(old));
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  const by = winOf(old).again;
  expect([catching(old), readerOf(old)]).toEqual([true, v]);
  by.at = Date.now() - REOPEN_STALL - 1;
  expect([deadRead(by), catching(old), readerOf(old)]).toEqual([true, false, null]);
  // The other pane reads what the session gained.
  appendFileSync(file, turnLines(131, 131));
  b.v.read(b.cx);
  expect(await waitFor(() => old.turns.at(-1).prompt === "prompt 131" && !b.v.reading)).toBe(true);
  expect(runOf(old)).toBe("endwin-2");
  // The answer that comes after all changes nothing.
  const turns = old.turns.slice();
  g.release();
  await sleep(200);
  expect(old.turns).toEqual(turns);
  expect([catching(old), readerOf(old)]).toEqual([false, null]);
});

test("an opening whose answer comes after 150 s is over: it puts nothing in the turns' place", async () => {
  const { st, v, cx, old } = await above();
  const g = held(oldId(old));
  st.replace();
  v.olderWait = [60000];
  v.action("first", cx);
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  expect(await waitFor(() => !v.reading)).toBe(true);
  // As the call that is out set it (heldAsk), whatever a read of the current session did since.
  v.readWaiting = true;
  winOf(old).again.at = Date.now() - REOPEN_STALL - 1;
  g.release();
  expect(await waitFor(() => winOf(old).again == null)).toBe(true);
  expect([runOf(old), readerOf(old)]).toEqual(["endwin-1", null]);
  // Nor does it leave its wait for a reply behind in the pane (watchRead).
  expect([v.reading, v.readWaiting]).toEqual([false, false]);
  expect(prompts(old)).toEqual(range(81, 130));
});

test("a pane that says it is updating is told when another pane's opening ends with nothing", async () => {
  const { m, st, v, cx, old } = await above();
  const b = await onOlder(m, oldId(old));
  const hook = H.rpcHook;
  let release;
  let out = false;
  const gate = new Promise((r) => { release = r; });
  st.replace();
  H.rpcHook = async (on, req) => {
    if (req.op === "follow") return new Promise(() => {});
    if (req.op !== "turns" || req.before != null || !req.file.includes(oldId(old))) return hook(on, req);
    out = true;
    await gate;
    return failure(req.id, "internal", "made up");
  };
  v.olderWait = [60000];
  v.action("first", cx);
  expect(await ticks(v, cx, () => out)).toBe(true);
  expect(b.v.catchingUp()).toBe(true);
  b.v.shareDue = false;
  release();
  expect(await waitFor(() => !catching(old))).toBe(true);
  expect([b.v.catchingUp(), b.v.shareDue]).toEqual([false, true]);
});

test("Home gets to the first turn though the server was replaced twice before, each time as the reader went away", async () => {
  const { st, v, cx, old } = await above(300);
  for (let i = 0; i < 2; i++) {
    st.replace();
    const g = held(oldId(old));
    place(v, "0:2", "0:3");
    v.readerMoved();
    expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
    place(v, "0:30", "0:31");
    v.readerMoved();
    g.release();
    expect(await waitFor(() => free(v, old))).toBe(true);
  }
  expect(winOf(old).others).toBe(2);
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => droppedOf(old) === 0 && free(v, old))).toBe(true);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 1");
});

test("Retry in another pane while the session is opened again reads it at once", async () => {
  const { m, st, v, cx, old } = await above();
  const b = await onOlder(m, oldId(old));
  const g = held(oldId(old));
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  expect(readerOf(old)).toBe(v);
  b.v.retryRead(b.cx);
  expect(await waitFor(() => old.loaded && old.turns.length >= 50 && !b.v.reading, 5000)).toBe(true);
  // The opening is still out, and what it brings is dropped.
  const turns = old.turns.slice();
  g.release();
  await sleep(200);
  expect(old.turns.every((t, i) => t === turns[i])).toBe(true);
});

test("a session that starts over takes the claim and the read turn from its opening, and from nobody else", async () => {
  const { v, old } = await above();
  const b = await secondPane("m1/t4");
  const by = { pane: v, at: Date.now() };
  expect([claimRead(v.mem, old, by), takeRead(v.mem, by)]).toEqual([true, true]);
  holdRead(v.mem, by, Date.now(), true);
  winOf(old).again = by;
  expect(takeRead(b.v.mem, 1)).toBe(false);
  forgetWin(old);
  expect([readerOf(old), takeRead(b.v.mem, 1)]).toEqual([null, true]);
  // The turn is the other pane's now.
  holdRead(b.v.mem, 1, Date.now(), true);
  winOf(old).again = by;
  forgetWin(old);
  expect(takeRead(v.mem, by)).toBe(false);
  dropRead(b.v.mem, 1);
});

test("an opening that was dead when its answer came leaves the count of the one after it alone", async () => {
  const { st, v, cx, old } = await above();
  const g = held(oldId(old));
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  // The computer slept an hour: another opening does the work.
  later(3600e3);
  expect(await ticks(v, cx, () => droppedOf(old) === 0 && free(v, old))).toBe(true);
  expect(winOf(old).others).toBe(0);
  g.release();
  await sleep(200);
  expect([winOf(old).others, prompts(old).length]).toEqual([0, 130]);
});

// How the copy is read, a page from the end or the whole session (a Trajectory whose rows
// its server cannot send).
for (const whole of [false, true]) test(`large turns that come in many slow pieces do not have their opening taken for dead${whole ? ", nor in a read of the whole session" : ""}`, async () => {
  const { st, v, cx, old, file } = await above();
  st.max = 65536;
  appendFileSync(file, turnLines(131, 132, { reply: () => "z".repeat(600000) }));
  if (whole) { v.traj = true; v.fedBy = () => false; }
  const hook = H.rpcHook;
  let pieces = 0;
  H.rpcHook = async (on, req) => {
    const r = await hook(on, req.op === "turn" ? { ...req, max: 65536 } : req);
    if (req.op === "turn") { pieces++; later(60000); }
    return r;
  };
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => (runOf(old) === "endwin-2" || winOf(old).halt?.has(v)) && free(v, old))).toBe(true);
  expect([runOf(old), pieces > 3]).toEqual(["endwin-2", true]);
// One opening: its first page is of the whole session, or the newest page.
  const firsts = st.reqs.filter((q) => q.op === "turns" && q.before == null && !q.since && !q.next && q.file.includes(oldId(old)));
  expect(firsts.map((q) => q.from ?? "whole")).toEqual(whole ? ["end", "whole"] : ["end", "end"]);
});

test("a mark that a stopped read left on the session does not end another pane's follow", async () => {
  const { m, v, old, file } = await above();
  const b = await onOlder(m, oldId(old));
  expect(b.v.current()).toBe(old);
  winOf(old).again = {};
  for (const k of [131, 132]) {
    appendFileSync(file, turnLines(k, k));
    expect(await waitFor(() => old.turns.at(-1).prompt === `prompt ${k}`)).toBe(true);
  }
  expect(v.forgotten).not.toBe(true);
});

test("the window's read turn of an opening that stopped in a call goes to the next pane after 150 s", async () => {
  const { v } = await above();
  const b = await secondPane("m1/t4");
  const by = { pane: v, at: Date.now() };
  expect(takeRead(v.mem, by)).toBe(true);
  holdRead(v.mem, by, Date.now(), true);
  expect(takeRead(b.v.mem, 1)).toBe(false);
  by.at = Date.now() - REOPEN_STALL - 1;
  expect(takeRead(b.v.mem, 1)).toBe(true);
  dropRead(b.v.mem, 1);
});

test("a server that is away is not given up: five time-outs, then the page", async () => {
  const { st, v, cx, old } = await above();
  st.failOlder = 5;
  v.action("first", cx);
  expect(await ticks(v, cx, () => droppedOf(old) === 0)).toBe(true);
  expect(older(st).length).toBe(6);
});

for (const before of [1, 2]) test(`a time-out after ${before} of another server's pages starts the count again`, async () => {
  const { st, v, cx, old } = await above();
  everNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= before && free(v, old))).toBe(true);
  expect(winOf(old).others).toBe(before);
  st.failOlder = 1;
  const all = before + 1 + OTHER_TRIES;
  expect(await ticks(v, cx, () => older(st).length >= all && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 400);
  expect(older(st).length).toBe(all);
});

test("once the session is open again the page is asked for at once, not after the pause of a failure", async () => {
  const { st, v, cx, old } = await above();
  v.olderWait = [60000];
  let long = 0;
  cx.sleepHook = (ms) => { if (ms === 60000) long++; return sleep(Math.min(ms, 5)); };
  st.replace();
  v.action("first", cx);
  expect(await ticks(v, cx, () => droppedOf(old) === 0 && free(v, old))).toBe(true);
  expect(long).toBe(0);
});

test("the opening waits for the pane's own read, and does not have a later one taken for stalled", async () => {
  const { st, v, cx, old, now } = await above();
  const g = held(oldId(old));
  st.replace();
  // A read of the current session is out when the page turns out to be another server's.
  v.reading = true;
  v.action("first", cx);
  expect(await ticks(v, cx, () => winOf(old).again != null)).toBe(true);
  // However long that read takes, the opening is not taken for dead and started anew.
  const by = winOf(old).again;
  for (let i = 0; i < 3; i++) { later(100000); await ticks(v, cx, () => false, 150); }
  expect([g.hits, winOf(old).again === by, catching(old)]).toEqual([0, true, true]);
  v.reading = false;
  expect(await ticks(v, cx, () => g.hits === 1)).toBe(true);
  // Another one starts beside the opening, and waits for its reply (watchRead).
  v.reading = true;
  v.readWaiting = true;
  g.release();
  expect(await waitFor(() => winOf(old).again == null)).toBe(true);
  expect(v.readWaiting).toBe(true);
  v.reading = false;
  v.readWaiting = false;
  expect(v.current()).toBe(now);
});

test("a page that comes for one pane ends the stop in the others", async () => {
  const { st, v, cx, old } = await above();
  const hook = H.rpcHook;
  everNew(oldId(old));
  v.action("first", cx);
  expect(await ticks(v, cx, () => older(st).length >= OTHER_TRIES && free(v, old))).toBe(true);
  await ticks(v, cx, () => false, 200);
  expect(winOf(old).halt.has(v)).toBe(true);
  H.rpcHook = hook;
  // The page itself comes from the server its turns are from.
  const w = winOf(old);
  w.wait = 0;
  expect((await pageOlder(old, v.endIo(old, cx), 50)).got).toBe("came");
  expect([winOf(old) === w, w.halt]).toEqual([true, null]);
});

test("the mark of an opening whose pane closed, or that is dead, does not keep turns from being let go", () => {
  const s = { srv: true, loaded: true, cursor: { seq: "g.1" }, turns: range(1, WIN_KEEP + 200).map((n) => ({ n })) };
  const caps = { turns: { rev: 4 } };
  const n = letGo(s, caps);
  expect(n).toBeGreaterThan(0);
  const by = { pane: {}, at: Date.now() };
  winOf(s).again = by;
  expect(letGo(s, caps)).toBe(0);
  by.pane.forgotten = true;
  expect(letGo(s, caps)).toBe(n);
  by.pane.forgotten = false;
  by.at -= REOPEN_STALL + 1;
  expect(letGo(s, caps)).toBe(n);
});

test("a server that gives no answer to the opening leaves the session as it was, and it is tried again", async () => {
  const { st, v, cx, old } = await above();
  st.replace();
  const hook = H.rpcHook;
  let refused = 0;
  H.rpcHook = async (on, req) => (req.op === "turns" && req.before == null && req.file.includes(oldId(old)) && refused++ < 1 ? failure(req.id, "timeout", "made up") : hook(on, req));
  v.action("first", cx);
  expect(await ticks(v, cx, () => refused >= 1 && free(v, old))).toBe(true);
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
  H.rpcHook = (on, req) => {
    if (stuck || req.op !== "turns" || req.before != null || !req.file.includes(oldId(old))) return hook(on, req);
    stuck = true;
    return new Promise(() => {});
  };
  v.action("first", cx);
  expect(await ticks(v, cx, () => stuck)).toBe(true);
  expect(catching(old)).toBe(true);
  v.close();
  expect(catching(old)).toBe(false);
  b.v.action("first", b.cx);
  expect(await ticks(b.v, b.cx, () => droppedOf(old) === 0)).toBe(true);
  expect(b.v.findTurn(b.v.sel).prompt).toBe("prompt 1");
});
