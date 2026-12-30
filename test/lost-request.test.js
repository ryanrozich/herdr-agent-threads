// bun test: a request for a session's older rows (ledgerfeed.js feedPull) or older turns (endwin.js
// pageOlder) that is lost (oneout.js). Herdr ends work that takes too long, and the work of a pane
// that closes, with no catch or finally: the note that one is out stayed for good, so no other was
// asked for and the Chat let none of its turns go. Work that Herdr stopped is made here by
// beginning a request and doing nothing more with it.
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, place, prompts, range, secondPane, session, waitFor } from "./endwin-harness.js";
import { droppedOf, openTail } from "../mods/agent-threads/budget.js";
import { WIN_KEEP, letGo, olderPlan, pageOlder, reach, winOf } from "../mods/agent-threads/endwin.js";
import { FEED_LEAST, FEED_PAGE, feedAgents, feedOf, feedPull, feedReady, feedReset, feedStale, feedWants } from "../mods/agent-threads/ledgerfeed.js";
import { ASK_LOST_MS, WORK_LOST_MS, goOut, isOut } from "../mods/agent-threads/oneout.js";

setup();
const realNow = Date.now;
afterEach(() => { Date.now = realNow; cleanup(); });
const later = (ms) => { const more = Date.now() + ms - realNow(); Date.now = () => realNow() + more; };
const io0 = (pane = {}) => ({ pane, live: () => !pane.forgotten, ask: async () => null });
const stopped = (o, pane) => { goOut(o, io0(pane), []); };

test("a request is under way until it ends, gives no sign for too long, or its pane closes", async () => {
  const o = { out: false };
  expect(isOut(o)).toBe(false);
  let open;
  const pane = {};
  const { io, end } = goOut(o, { ...io0(pane), ask: () => new Promise((r) => { open = r; }) }, ["ask"]);
  expect([isOut(o), io.live()]).toEqual([true, true]);
  // At work, it is lost after a few seconds; waiting for a reply, it has as long as a call has.
  const reply = io.ask();
  later(WORK_LOST_MS + 1);
  expect(isOut(o)).toBe(true);
  later(ASK_LOST_MS - WORK_LOST_MS - 100);
  expect(isOut(o)).toBe(true);
  open("reply");
  expect(await reply).toBe("reply");
  later(WORK_LOST_MS - 100);
  expect(isOut(o)).toBe(true);
  later(200);
  expect(isOut(o)).toBe(false);
  // Another takes its place: the first is not live any more, and does not end the other.
  const next = goOut(o, io0(), []);
  expect([isOut(o), io.live(), end(), isOut(o)]).toEqual([true, false, false, true]);
  expect([next.end(), isOut(o), o.out]).toEqual([true, false, false]);
  // A reply that never comes, and a pane that closes meanwhile.
  goOut(o, { ...io0(pane), ask: () => new Promise(() => {}) }, ["ask"]).io.ask();
  later(ASK_LOST_MS - 100);
  expect(isOut(o)).toBe(true);
  pane.forgotten = true;
  expect(isOut(o)).toBe(false);
  pane.forgotten = false;
  later(200);
  expect(isOut(o)).toBe(false);
});

// ---- the older rows ----
const CAPS = { ledger: { rev: 1 }, turns: { rev: 3 } };
function held(n, keep) {
  const s = { srv: true, loaded: true, cursor: { seq: "g1.1" }, turns: Array.from({ length: keep }, (_, i) => ({ n: i + 1 })), agentVer: 0 };
  openTail(s, n - keep);
  return s;
}
// A made-up server of n turns, all their rows in one page. gate: a promise its replies wait for.
function rowServer(n, pane = {}, o = {}) {
  const reqs = [];
  return {
    pane, caps: CAPS, senders: null, reqs, live: () => !pane.forgotten, sleep: async () => {}, tick: () => {},
    ask: async (_op, f) => {
      reqs.push(f);
      const word = o.word ?? "p";
      if (o.gate) await o.gate;
      const rows = [];
      for (let k = 1; k <= n; k++) rows.push({ kind: "trh", key: `0:${k}`, n: k, si: 0, calls: 0, cnt: { steps: 1 }, failKeys: [], userKeys: [] }, { kind: "tr", key: `tr:0:${k}:0`, n: k, si: 0, lk: "you", text: `${word} ${k}` });
      return { lv: 1, rows, partial: false, loaded: true, next: null, seq: "g1.5" };
    },
  };
}

test("rows are asked for again after a pull that Herdr stopped, in smaller pages", async () => {
  const s = held(40, 10);
  const io = rowServer(40);
  stopped(feedOf(s), {});
  expect([feedWants(s, CAPS), await feedPull(s, io)]).toEqual([false, "busy"]);
  later(WORK_LOST_MS + 1);
  expect(feedWants(s, CAPS)).toBe(true);
  expect(await feedPull(s, io)).toBe("ok");
  expect([feedReady(s), feedOf(s).out]).toEqual([true, false]);
  expect(io.reqs.map((r) => r.limit)).toEqual([FEED_PAGE / 2]);
  // Stopped again and again: never fewer than FEED_LEAST.
  for (let i = 0; i < 6; i++) {
    stopped(feedOf(s), {});
    later(WORK_LOST_MS + 1);
    feedStale(s, 1);
    await feedPull(s, io);
  }
  expect(io.reqs.at(-1).limit).toBe(FEED_LEAST);
});

test("rows are asked for at once after the pane that asked has closed, in pages as before", async () => {
  const s = held(40, 10);
  const gone = {};
  const first = feedPull(s, { ...rowServer(40, gone), ask: () => new Promise(() => {}) });
  expect(feedWants(s, CAPS)).toBe(false);
  gone.forgotten = true;
  expect(feedWants(s, CAPS)).toBe(true);
  const io = rowServer(40);
  expect(await feedPull(s, io)).toBe("ok");
  expect(io.reqs[0].limit).toBe(FEED_PAGE);
  expect(feedReady(s)).toBe(true);
  expect(await Promise.race([first, "none"])).toBe("none");
});

test("a reply that comes after its pull was taken for lost changes nothing", async () => {
  const s = held(40, 10);
  let open;
  const old = feedPull(s, rowServer(40, {}, { gate: new Promise((r) => { open = r; }), word: "old" }));
  later(ASK_LOST_MS + 1);
  let open2;
  const now = feedPull(s, rowServer(40, {}, { gate: new Promise((r) => { open2 = r; }), word: "new" }));
  feedStale(s, 9);
  open();
  expect(await old).toBe("stop");
  // The one under way now still is, with the turn that changed meanwhile.
  expect([isOut(feedOf(s)), feedOf(s).hi, feedOf(s).late]).toEqual([true, 0, 9]);
  open2();
  expect(await now).toBe("ok");
  expect(feedOf(s).groups[1].steps[0].text).toBe("new 1");
  expect(feedOf(s).redo).toBe(9);
  // A subagent's news waits for the pull under way, and not for a lost one.
  stopped(feedOf(s), {});
  s.agentVer++;
  feedAgents(s);
  expect(feedOf(s).agentVer).toBe(0);
  later(WORK_LOST_MS + 1);
  feedAgents(s);
  expect(feedOf(s).agentVer).toBe(1);
});

test("a turn that changed while a pull was out is asked for again after that pull was lost", async () => {
  const s = held(40, 10);
  await feedPull(s, rowServer(40));
  stopped(feedOf(s), {});
  feedOf(s).late = 7;
  later(WORK_LOST_MS + 1);
  const io = rowServer(40, {}, { word: "new" });
  expect(await feedPull(s, io)).toBe("ok");
  expect([6, 7, 30].map((n) => feedOf(s).groups[n].steps[0].text)).toEqual(["p 6", "new 7", "new 30"]);
  // A session that starts over while a pull is out keeps the note of who asked.
  stopped(feedOf(s), {});
  feedReset(s);
  expect(isOut(feedOf(s))).toBe(true);
  later(WORK_LOST_MS + 1);
  expect(isOut(feedOf(s))).toBe(false);
});

// ---- in the panes ----
async function chatOn(n, st = {}) {
  const m = fakeMachine("m1");
  claudeOn(m, session(n));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  return { v, cx, s: v.current(), st };
}
async function check(list, until, tries = 40) {
  for (let i = 0; i < tries && !until(); i++) {
    for (const { v, cx } of list) v.olderCheck(cx);
    await waitFor(() => list.every(({ v }) => idle(v)) || until(), 1000);
    await waitFor(() => until(), 30);
  }
  return until();
}

test("older turns come after a page that Herdr stopped, and the ones far from the view go again", async () => {
  const { v, cx, s } = await chatOn(700);
  const want = () => olderPlan(v, s, v.endOpts(s));
  place(v, "0:1", "0:1");
  stopped(winOf(s), v);
  expect([want(), (await pageOlder(s, v.endIo(s, cx), 50)).got]).toEqual([null, "moved"]);
  expect(await check([{ v, cx }], () => s.turns.length > 50, 2)).toBe(false);
  later(WORK_LOST_MS + 1);
  expect(await check([{ v, cx }], () => s.turns.length > 50)).toBe(true);
  expect(prompts(s)).toEqual(range(701 - s.turns.length, 700));
  reach(s, 301, { why: "jump" }, v);
  expect(await check([{ v, cx }], () => s.turns.length >= 400)).toBe(true);
  place(v, "0:390", "0:400", true);
  stopped(winOf(s), v);
  expect(letGo(s, v.endOpts(s).caps, v)).toBe(0);
  later(WORK_LOST_MS + 1);
  expect(await check([{ v, cx }], () => s.turns.length === WIN_KEEP)).toBe(true);
}, 60000);

test("a page that comes after it was taken for lost does not put its turns in twice", async () => {
  const st = {};
  const { v, cx, s } = await chatOn(700, st);
  let open;
  st.gate = new Promise((r) => { open = r; });
  const old = pageOlder(s, v.endIo(s, cx), 50);
  later(ASK_LOST_MS + 1);
  st.gate = null;
  expect((await pageOlder(s, v.endIo(s, cx), 50)).got).toBe("came");
  stopped(winOf(s), v);
  open();
  expect((await old).got).toBe("moved");
  expect(isOut(winOf(s))).toBe(true);
  expect(prompts(s)).toEqual(range(601, 700));
  // Nor does its failure put off the next page.
  later(WORK_LOST_MS + 1);
  let fail;
  st.gate = new Promise((_, no) => { fail = no; });
  const bad = pageOlder(s, v.endIo(s, cx), 50);
  later(ASK_LOST_MS + 1);
  stopped(winOf(s), v);
  fail(new Error("a made-up failure"));
  expect((await bad).got).toBe("moved");
  expect([winOf(s).fails, winOf(s).wait]).toEqual([0, 0]);
}, 60000);

test("the Chat goes on letting go of old turns after Herdr stopped the Inspector's pull", async () => {
  const { v, cx, s } = await chatOn(700);
  const { v: side, cx: scx } = await secondPane("m1/t4", "trajectory");
  const both = [{ v, cx }, { v: side, cx: scx }];
  expect(await check(both, () => feedReady(s))).toBe(true);
  reach(s, 301, { why: "jump" }, v);
  expect(await check(both, () => s.turns.length >= 400)).toBe(true);
  place(v, "0:390", "0:400", true);
  stopped(feedOf(s), side);
  expect(await check(both, () => s.turns.length < 400, 3)).toBe(false);
  later(WORK_LOST_MS + 1);
  expect(await check(both, () => s.turns.length === WIN_KEEP)).toBe(true);
  expect(droppedOf(s)).toBe(500);
}, 60000);

test("an Inspector opened after another was closed in the middle of its pull lists every turn", async () => {
  const st = {};
  const { v, cx, s } = await chatOn(700, st);
  st.ledgerGate = new Promise(() => {});
  const one = await secondPane("m1/t4", "trajectory");
  one.v.olderCheck(one.cx);
  expect(await waitFor(() => st.reqs.some((r) => r.op === "ledger"), 3000)).toBe(true);
  expect(feedOf(s).out).toBe(true);
  one.v.close();
  st.ledgerGate = null;
  const two = await secondPane("m1/t4", "trajectory");
  expect(two.v.current()).toBe(s);
  expect(await check([{ v, cx }, two], () => feedReady(s), 8)).toBe(true);
  expect(two.v.ledger().rows.filter((r) => r.kind === "trh").length).toBe(700);
}, 60000);
