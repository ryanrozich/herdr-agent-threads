// bun test: the Trajectory of a session the pane holds by its end (endwin.js). The rows of the
// turns it does not hold come from the session's server (ledgerfeed.js, the ledger op), and the
// turns stay out of the pane: opening it asks for no page before, a pick of a row of a turn
// that is not held brings the turns back to it, the turns far from the view are let go once
// their rows are here, and a server with no ledger op (or one whose ledger fails) has every
// turn brought as before. The server is the real one, in this process (endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, rmSync } from "node:fs";
import { setup, fakeMachine, draw, frame, H, handlerAfterId, pane } from "./render-harness.js";
import { ID2, claudeOn, cleanup, endServer, heldRead, idle, note, older, paneOn, pageUntil, place, prompts, range, secondPane, session, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { BUDGET, droppedOf, holdSession, leaveWindow, openTail, rowsOf, shedRows, windowBytes, windowState } from "../mods/agent-threads/budget.js";
import { WIN_KEEP } from "../mods/agent-threads/endwin.js";
import { feedOf, feedPull, feedReady } from "../mods/agent-threads/ledgerfeed.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";
import { COMPACT_W, compactRow, detailOf, ledgerTotals } from "../mods/agent-threads/ledger.js";

setup();
afterEach(cleanup);

const ledgers = (st) => st.reqs.filter((r) => r.op === "ledger");
// The pulls: each one's first page, whatever pages follow it.
const pulls = (st) => ledgers(st).filter((r) => !r.next);
// The pane's checks run as its draws and its 1 s timer ask for them (olderCheck), until `until`.
// also: another pane on the session, checked in the same rounds.
async function checkUntil(v, cx, until, tries = 40, also = null) {
  const s = v.current();
  for (let i = 0; i < tries && !until(); i++) {
    v.olderCheck(cx);
    also?.v.olderCheck(also.cx);
    await waitFor(() => (!feedOf(s).out && idle(v)) || until(), 5000);
    await waitFor(() => !feedOf(s).out && idle(v), 5000);
  }
  return until();
}
const heads = (v) => v.ledger().rows.filter((r) => r.kind === "trh");
// Each heading's number as its row shows it.
const nos = (v) => heads(v).map((r) => r.no ?? r.n);
const seq = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
// The status line's words, as drawn: the texts in the element th-status's groups.
function foot(v, cx) {
  const out = [];
  let id = "";
  for (const e of frame(v, cx)) {
    if (e[0] === "id") id = String(e[1]);
    else if (e[0] === "child" && typeof e[1] === "string" && id.startsWith("th-status-")) out.push(e[1]);
  }
  return out;
}
const WAITS = "The timeline shows once the whole session is read";
const strip = (v, cx) => (frame(v, cx).some((e) => e[0] === "child" && e[1] === WAITS) ? "waits" : "shown");
const wide = (v) => Object.assign(v, { width: 900, paneW: 900, rootH: 600, tlHidden: false });
async function chatAndSide(n, st = {}) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "trajectory");
  return { v, cx, side: side.v, scx: side.cx, s: v.current(), st, file };
}

test("while only the session's end is read the Inspector gives no figure of it, and its timeline waits for the whole session", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { fat: 200 }));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const { v: side, cx: scx } = await secondPane("m1/t4", "trajectory");
    const s = side.current();
    expect(s.endTail).toBeTruthy();
    expect(foot(side, scx)).toEqual(["Loading totals…"]);
    wide(side);
    expect(strip(side, scx)).toBe("waits");
    held.release();
    expect(await waitFor(() => !s.endTail && idle(side), 30000)).toBe(true);
    expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
    expect(foot(side, scx)[0]).toBe("700 turns · 1,400 steps");
    expect(strip(side, scx)).toBe("shown");
  } finally { held.release(); }
}, 90000);

test("while the whole session's rows are built after its end alone, the list and the figures of the end are not taken for the session's", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { fat: 200 }));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const { v: side, cx: scx } = await secondPane("m1/t4", "trajectory");
    const s = side.current();
    wide(side);
    expect(foot(side, scx)).toEqual(["Loading totals…"]);
    held.release();
    expect(await waitFor(() => !s.endTail && idle(side), 30000)).toBe(true);
    // A turn a draw from here.
    side.buildMax = () => -1;
    const seen = new Set();
    for (let i = 0; i < 20; i++) seen.add(JSON.stringify([foot(side, scx), strip(side, scx)]));
    expect(side.ledgerJob).toBeTruthy();
    expect([...seen]).toEqual([JSON.stringify([["700 turns", "Loading totals…"], "waits"])]);
  } finally { held.release(); }
}, 90000);

test("a clear while only the session's end was read: that one is never read further, so no figure shows and nothing says it is loading", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { fat: 200 }));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail, "trajectory");
    wide(v);
    const was = v.current();
    expect(foot(v, cx)).toEqual(["Loading totals…"]);
    claudeOn(m, session(3, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
    v.lookSoon(cx);
    expect(await waitFor(() => v.sessions.length === 2 && v.current() !== was)).toBe(true);
    held.release();
    expect(await waitFor(() => { if (!v.reading) v.read(cx); return v.current().loaded && !v.current().endTail; })).toBe(true);
    expect(was.endTail).toBeTruthy();
    expect(await waitFor(() => { draw(v, cx); return !v.ledgerJob; })).toBe(true);
    expect(foot(v, cx)).toEqual([]);
    expect(strip(v, cx)).toBe("shown");
  } finally { held.release(); }
}, 90000);

test("from a server with no ledger op the turns come in pages: the figures and the timeline wait for the last one", async () => {
  const { side, scx, s } = await chatAndSide(700, { noLedger: true });
  wide(side);
  const seen = new Set();
  expect(await checkUntil(side, scx, () => { seen.add(JSON.stringify([droppedOf(s) > 0, foot(side, scx), strip(side, scx)])); return droppedOf(s) === 0; })).toBe(true);
  expect([...seen].filter((x) => x.startsWith("[true"))).toEqual([JSON.stringify([true, ["700 turns", "Loading totals…"], "waits"])]);
  expect(foot(side, scx)[0]).toBe("700 turns · 1,400 steps");
  expect(strip(side, scx)).toBe("shown");
}, 60000);

test("a very long session's rows are listed a slice a draw, the held turns' first, and the finished list is kept", async () => {
  const { side, scx, s } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  const want = side.ledger();
  // Drawn anew, with no time for a slice: a turn at least each draw.
  Object.assign(side, { ledgerMemo: null, ledgerJob: null, ledgerShown: null, buildMax: () => -1 });
  feedOf(s).lists.clear();
  draw(side, scx);
  const first = side.ledgerPart(side.ledgerJob);
  expect(first.partial).toBe(true);
  let draws = 1;
  while (!side.ledgerMemo && draws < 2000) { draw(side, scx); draws++; }
  expect(draws).toBeGreaterThan(200);
  expect(draws).toBeLessThan(710);
  const L = side.ledger();
  expect([L.partial, L.feeding]).toEqual([false, false]);
  expect(L.rows.map((r) => r.key)).toEqual(want.rows.map((r) => r.key));
  expect(L.totals).toEqual(want.totals);
  expect(L.totals).toEqual(ledgerTotals(L.rows));
  // A turn that is written does not make the rows of the turns not held again.
  const old = feedOf(s).lists.get(0).rows;
  s.version++;
  draws = 0;
  while ((side.ledgerJob || !draws) && draws < 2000) { draw(side, scx); draws++; }
  expect(draws).toBeLessThanOrEqual(50);
  expect(side.ledger().rows.length).toBe(2100);
  expect(feedOf(s).lists.get(0).rows).toBe(old);
}, 60000);

test("the row picked stays picked in every draw while turns come into the pane and go from it", async () => {
  const { v, cx, side, scx, s } = await chatAndSide(1500);
  expect(await checkUntil(side, scx, () => feedReady(s), 80)).toBe(true);
  draw(side, scx);
  side.tsel = "old:0:100";
  // The row shown as picked, in each draw until the list is whole. A look at the clock takes long
  // enough here that the whole list does not fit in one draw() (two slices), and the held turns do.
  const picked = () => {
    const real = performance.now;
    let t = real.call(performance);
    const seen = [];
    side.buildMax = () => 50;
    performance.now = () => (t += 0.12);
    try {
      do {
        draw(side, scx);
        const shown = side.ledgerShown.shown;
        seen.push(shown[side.ledgerSel(shown)]?.key);
      } while (side.ledgerJob && seen.length < 100);
    } finally { performance.now = real; side.buildMax = () => 1e9; }
    return [...new Set(seen)];
  };
  expect(picked()).toEqual(["old:0:100"]);
  const cut = droppedOf(s);
  expect(await pageUntil(v, cx, () => droppedOf(s) < cut, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(picked()).toEqual(["old:0:100"]);
  expect(await pageUntil(v, cx, () => s.turns.length >= 300, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(picked()).toEqual(["old:0:100"]);
  place(v, "0:290", "0:300", true);
  expect(await checkUntil(v, cx, () => s.turns.length === 200, 40, { v: side, cx: scx })).toBe(true);
  expect(picked()).toEqual(["old:0:100"]);
  expect(nos(side)).toEqual(seq(1, 1500));
}, 60000);

test("a Trajectory beside the Chat lists every turn of a 700-turn session while the pane holds its newest 50, and asks for no page before", async () => {
  const { v, side, scx, s, st } = await chatAndSide(700);
  expect(droppedOf(s)).toBe(650);
  expect(side.current()).toBe(s);
  // Until the rows come, the list has the held turns' rows and its counts wait.
  expect(side.ledger().feeding).toBe(true);
  expect(foot(side, scx)).toEqual(["700 turns", "Loading totals…"]);
  s.error = "made up";
  expect(foot(side, scx)).toEqual(["700 turns"]);
  s.error = null;
  expect(side.ledgerHeld(side.ledger())).toBe(true);
  expect(nos(side)).toEqual(seq(651, 700));
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  const L = side.ledger();
  expect(L.feeding).toBe(false);
  expect(side.ledgerHeld(L)).toBe(false);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(L.totals.turns).toBe(700);
  expect(foot(side, scx)[0]).toBe("700 turns · 1,400 steps");
  expect(L.rows.length).toBe(2100);
  expect(L.rows.slice(0, 3).map((r) => [r.key, r.text ?? null])).toEqual([["old:0:1", null], ["old:0:1:0", "prompt 1"], ["old:0:1:1", "reply 1"]]);
  expect(L.rows.at(-1).key).toBe("tr:0:50:1");
  // The turns stayed out of the pane.
  expect(s.turns.length).toBe(50);
  expect(older(st)).toEqual([]);
  expect(pulls(st).length).toBe(1);
  expect(note(v)).toBe("Showing the newest 50 of 700 turns. Older turns load as you scroll up");
  // It draws, and each row says its turn's number in the whole session, held or not.
  draw(side, scx);
  expect(compactRow(L.rows[1], COMPACT_W - 1).num).toBe("#1");
  expect(compactRow(L.rows.at(-1), COMPACT_W - 1).num).toBe("#700");
  expect(detailOf(L.rows[0]).title).toBe("Turn 1");
  expect(detailOf(L.rows.at(-3)).title).toBe("Turn 700");
  expect(detailOf(L.rows.at(-1)).fields.find((f) => f[0] === "Turn")[1]).toBe("700");
  // The timeline has every turn too, and a press on one that is not held selects its row.
  Object.assign(side, { width: 900, paneW: 900, rootH: 600 });
  let c = frame(side, scx);
  handlerAfterId(c, "th-traj-listbox", "on_size_change")({ width: 900, height: 400 }, scx);
  c = frame(side, scx);
  for (let k = 0; k < 50 && side.tlJob; k++) c = frame(side, scx);
  const M = side.tlModel;
  expect(M.heads.length).toBe(700);
  expect(M.L.index.get("old:0:1")).toBe(0);
  expect(side.tlSame(M.heads[0], false)).toBe(true);
  expect(side.tlSame(M.heads[0], true)).toBe(true);
  expect(side.tlSame(M.heads.at(-1), true)).toBe(true);
  expect(side.tlPick({ key: "old:0:649:1", turn: "old:0:649" })).toBe(true);
  expect(side.tsel).toBe("old:0:649:1");
  // Nothing more is asked for while nothing changes.
  side.olderCheck(scx);
  v.olderCheck(scx);
  expect(pulls(st).length).toBe(1);
}, 60000);

test("the rows from m1 come in a small page first and are listed as they come, down from the newest, with the counts waiting", async () => {
  const st = {};
  const seen = [];
  const { side, scx, s } = await chatAndSide(6000, st);
  scx.notifyHook = () => { const L = side.ledger(); seen.push([nos(side)[0], nos(side).length, L.feeding, side.ledgerHeld(L)]); };
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  scx.notifyHook = null;
  const asked = ledgers(st);
  expect(asked.length).toBeGreaterThan(2);
  // A page whose rows are not made yet is asked for again at the same size.
  expect(asked.map((r) => r.max ?? null).filter((x, i, l) => x !== l[i - 1])).toEqual([262144, 524288, null]);
  // Each page's rows were listed before the last came, every turn from the first shown on.
  const part = seen.filter((x) => x[2] && x[1] > 50);
  expect(part.length).toBeGreaterThan(0);
  expect(part[0][0]).toBeGreaterThan(1);
  expect(part.every((x) => x[1] === 6000 - x[0] + 1 && x[3])).toBe(true);
  expect(nos(side)).toEqual(seq(1, 6000));
  expect(side.ledgerHeld(side.ledger())).toBe(false);
  expect(s.turns.length).toBe(50);
}, 60000);

test("a Trajectory pane that reads the session itself opens at its end and lists every turn", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(droppedOf(s)).toBe(80);
  expect(await checkUntil(v, cx, () => feedReady(s))).toBe(true);
  expect(nos(v)).toEqual(seq(1, 130));
  expect(s.turns.length).toBe(50);
  expect(older(st)).toEqual([]);
}, 60000);

test("the row of a turn that is not held, picked, brings the turns back to it, and it stays selected under the turn's own key", async () => {
  const { v, cx, side, scx, s, st } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(side.ledgerClick("old:0:600:1", scx)).toBe(true);
  expect(side.tsel).toBe("old:0:600:1");
  expect(await checkUntil(side, scx, () => droppedOf(s) < 600)).toBe(true);
  expect(droppedOf(s)).toBe(599);
  expect(older(st).map((r) => r.limit)).toEqual([51]);
  expect(side.tsel).toBe("tr:0:1:1");
  const shown = side.ledgerRows();
  expect(shown[side.ledgerSel(shown)].text).toBe("reply 600");
  expect(nos(side)).toEqual(seq(1, 700));
  // The turn is one the Chat can show now, as any turn picked there.
  expect(side.findTurn(side.turnOfRow(side.tsel)).prompt).toBe("prompt 600");
  expect(side.selIdOf(side.turnOfRow(side.tsel))).not.toBe(null);
  expect(v.findTurn("0:1").prompt).toBe("prompt 600");
  // No rows were asked for again: the pane makes the rows of the turns it holds.
  expect(pulls(st).length).toBe(1);
  // Up and down go on across the turns held and not.
  side.ledgerAction("lprev", scx);
  expect(side.tsel).toBe("tr:0:1:0");
  side.ledgerAction("lprev", scx);
  side.ledgerAction("lprev", scx);
  expect(side.tsel).toBe("old:0:599:1");
  void cx;
}, 60000);

test("the heading of a turn that is not held gives its Timing from the row the server sent, under the session's own number", async () => {
  const { side, scx, s } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  const h = heads(side).find((r) => r.old && r.no === 600);
  expect([h.turn, h.n]).toEqual([undefined, 600]);
  const sheet = side.tabSheet(h, "timing");
  expect(sheet.none).toBe(null);
  expect(sheet.blocks[0].rows.map((r) => r.label)).toContain("Started");
  // A step of that turn finds its own heading, not the first one the server sent.
  const step = side.ledger().rows.find((r) => r.key === "old:0:600:1");
  expect(side.headOf(step)).toBe(h);
  // Its counts are in the turn, which is not here: no sheet until the turn is back.
  expect(side.tabSheet(h, "usage")).toBe(null);
}, 60000);

test("a pick of another row ends the reach for the row picked before it", async () => {
  const { side, scx, s, st } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  // Turn 100 is two pages away. The reader picks a row of a turn held before the first is in.
  expect(side.ledgerClick("old:0:100:1", scx)).toBe(true);
  expect(side.ledgerClick("tr:0:50:1", scx)).toBe(true);
  await checkUntil(side, scx, () => false, 12);
  expect(older(st).length).toBeLessThan(2);
  expect(droppedOf(s)).toBeGreaterThan(100);
  expect(nos(side)).toEqual(seq(1, 700));
}, 60000);

test("the turns far from the view are let go with a Trajectory open, once their rows are here, and the list keeps every turn", async () => {
  const { v, cx, side, scx, s, st } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  // The Chat's reader goes back to 400 turns held: the pane makes those turns' rows.
  expect(await pageUntil(v, cx, () => s.turns.length >= 400, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(heads(side).filter((r) => r.old).length).toBe(300);
  // The Trajectory's reader is on one of the oldest turns held: nothing goes.
  side.tsel = "tr:0:5:1";
  place(v, "0:390", "0:400", true);
  const both = { v: side, cx: scx };
  expect(await checkUntil(v, cx, () => s.turns.length < 400, 3, both)).toBe(false);
  // On a newer one: the rows of the turns that go come first, then the turns go.
  side.tsel = "tr:0:250:1";
  side.tselAuto = "0:150";
  side.ttop = "0:120";
  expect(await checkUntil(v, cx, () => s.turns.length === WIN_KEEP, 40, both)).toBe(true);
  expect(droppedOf(s)).toBe(500);
  expect(pulls(st).length).toBe(2);
  expect(side.tsel).toBe("tr:0:50:1");
  expect(side.tselAuto).toBe("old:0:450");
  expect(side.ttop).toBe("old:0:420");
  expect(side.ledger().feeding).toBe(false);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(heads(side).filter((r) => r.old).length).toBe(500);
  const shown = side.ledgerRows();
  expect(shown[side.ledgerSel(shown)].text).toBe("reply 550");
  draw(side, scx);
}, 60000);

test("a turn written while the Trajectory lists a session held by its end is added, with no rows asked for again", async () => {
  const { side, scx, s, st, file } = await chatAndSide(300);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  appendFileSync(file, turnLines(301, 301));
  side.read(scx);
  expect(await waitFor(() => s.turns.length === 51 && idle(side), 10000)).toBe(true);
  await checkUntil(side, scx, () => false, 2);
  expect(nos(side)).toEqual(seq(1, 301));
  expect(side.ledger().feeding).toBe(false);
  expect(pulls(st).length).toBe(1);
}, 60000);

test("a server whose ledger fails is asked again after a pause, and after three failures every turn is brought as before", async () => {
  const { v, cx, side, scx, s, st } = await chatAndSide(300, { failLedger: 1 });
  side.olderCheck(scx);
  expect(await waitFor(() => feedOf(s).fails === 1 && !feedOf(s).out, 5000)).toBe(true);
  // Within the pause nothing is asked.
  side.olderCheck(scx);
  expect(pulls(st).length).toBe(1);
  expect(older(st)).toEqual([]);
  feedOf(s).wait = 0;
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 300));
  expect(older(st)).toEqual([]);
  cleanup();

  const b = await chatAndSide(300, { failLedger: 99 });
  for (let i = 0; i < 3; i++) {
    feedOf(b.s).wait = 0;
    b.side.olderCheck(b.scx);
    expect(await waitFor(() => feedOf(b.s).fails === i + 1 && !feedOf(b.s).out, 5000)).toBe(true);
  }
  expect(b.side.fedBy(b.s)).toBe(false);
  expect(await pageUntil(b.side, b.scx, () => droppedOf(b.s) === 0)).toBe(true);
  expect(prompts(b.s)).toEqual(range(1, 300));
  expect(nos(b.side)).toEqual(seq(1, 300));
  expect(b.side.ledger().rows.some((r) => r.old)).toBe(false);
  void v; void cx;
}, 60000);

test("the pane gives the server its sender rules before it asks for the rows", async () => {
  const { side, scx, s, st } = await chatAndSide(120);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  const at = st.reqs.findIndex((r) => r.op === "ledger");
  const open = st.reqs.slice(0, at).filter((r) => r.op === "open" && r.senders != null);
  expect(open.map((r) => r.senders)).toEqual([[]]);
}, 60000);

test("a server replaced while the Trajectory lists a session held by its end gives the rows again, and the selected row stays", async () => {
  const { v, cx, side, scx, s, st } = await chatAndSide(130);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  side.tsel = "old:0:20:1";
  side.tscrollTo = "tr:0:3:0";
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v))).toBe(true);
  expect(droppedOf(s)).toBe(80);
  expect(side.tsel).toBe("old:0:20:1");
  expect(side.tscrollTo).toBe("tr:0:3:0");
  // The rows it had were another server's: they stay listed, and are asked for again.
  expect(nos(side)).toEqual(seq(1, 130));
  expect(pulls(st).length).toBe(1);
  expect(await checkUntil(side, scx, () => pulls(st).length === 2 && !feedOf(s).out)).toBe(true);
  expect(feedOf(s)).toMatchObject({ gen: "endwin-2", redo: 0, lo: 1, hi: 80 });
  expect(nos(side)).toEqual(seq(1, 130));
  expect(pulls(st).length).toBe(2);
  const shown = side.ledgerRows();
  expect(shown[side.ledgerSel(shown)].text).toBe("reply 20");
}, 60000);

// Another pane of the window, holding all of its budget but `left` bytes.
const phantom = (left) => { const e = { gen: null, ref: null, kind: "chat", bytes: BUDGET - windowBytes() - left, pane: null, beat: Date.now() }; windowState().panes.add(e); return e; };
const said = (v, cx) => frame(v, cx).filter((c) => c[0] === "child" && typeof c[1] === "string" && /^Listing the newest/.test(c[1])).map((c) => c[1]);

test("the rows of the turns not held count in the window's memory estimate", async () => {
  const { side, scx, s } = await chatAndSide(700);
  const was = windowBytes();
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  // 1,950 rows, each at least as many bytes as its line on the wire (285 on average).
  expect(windowBytes() - was).toBeGreaterThan(1950 * 285);
  expect(said(side, scx)).toEqual([]);
}, 60000);

test("a window with little room lists the newest turns that fit and says so, and lists every turn once there is room again", async () => {
  const { side, scx, s } = await chatAndSide(700);
  const other = phantom(0.1 * BUDGET + 600000);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(windowBytes()).toBeLessThanOrEqual(0.9 * BUDGET);
  const listed = nos(side);
  expect(listed.length).toBeGreaterThan(60);
  expect(listed.length).toBeLessThan(600);
  expect(listed).toEqual(seq(701 - listed.length, 700));
  expect(side.ledgerHeld(side.ledger())).toBe(false);
  expect(said(side, scx)).toEqual([`Listing the newest ${listed.length} of 700 turns. The older ones do not fit in the memory the Inspector may use`]);
  // The figures of the turns listed are not the session's, and the rest does not come: none, in the
  // status line, the filter buttons and the count of failures.
  expect(foot(side, scx)).toEqual(["700 turns"]);
  const L = side.ledger();
  expect([side.failCount(L, [], -1), side.failCount({ ...L, totals: { ...L.totals, failed: 3 } }, [], -1)]).toEqual([null, "failed"]);
  Object.assign(side, { width: 1000, paneW: 1000 });
  const buttons = () => frame(side, scx).filter((e) => e[0] === "child" && typeof e[1] === "string" && /^(Input|Model|Failed only|\d+)$/.test(e[1])).map((e) => e[1]);
  expect(buttons()).toEqual(["Input", "Model", "Failed only"]);
  // It does not ask over and over for what it has no room for.
  expect(side.feedDue()).toEqual([]);
  other.bytes = 0;
  expect(side.feedDue()).toEqual([s]);
  expect(await checkUntil(side, scx, () => feedReady(s) && nos(side).length === 700)).toBe(true);
  expect(said(side, scx)).toEqual([]);
  expect(foot(side, scx)[0]).toBe("700 turns · 1,400 steps");
  expect(buttons().length).toBeGreaterThan(3);
}, 60000);

test("rows go before any turn does when the window fills, and the reader's row moves to the first turn listed", async () => {
  const { v, side, scx, s } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 700));
  side.tsel = "old:0:3:1";
  side.ttop = "old:0:2";
  side.tend = false;
  phantom(-400000);
  expect(v.guard(s)).toBe(false);
  expect(s.turns.length).toBe(50);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  const listed = nos(side);
  expect(listed.length).toBeLessThan(700);
  expect(listed.length).toBeGreaterThan(50);
  expect(listed).toEqual(seq(listed[0], 700));
  expect(side.tsel).toBe(`old:0:${listed[0]}`);
  expect(side.tback.key).toBe(`old:0:${listed[0]}`);
  expect(side.shareDue).toBe(true);
  expect(side.feedDue()).toEqual([]);
  // With no room for any, the list has the turns held, and they stay.
  phantom(-feedOf(s).bytes);
  v.guard(s);
  expect(nos(side)).toEqual(seq(651, 700));
  expect(said(side, scx)).toEqual(["Listing the newest 50 of 700 turns. The older ones do not fit in the memory the Inspector may use"]);
  // The turns held do not wait for the rows of turns there is no room to list.
  expect(side.fedFor(s, 0)).toBe(true);
}, 60000);

test("a row picked keeps its place in the list's selection while its turn is on its way, though its row went to make room", async () => {
  const { v, side, scx, s } = await chatAndSide(700);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side).length).toBe(700);
  expect(side.ledgerClick("old:0:600:1", scx)).toBe(true);
  phantom(-feedOf(s).bytes);
  v.guard(s);
  expect(nos(side)).toEqual(seq(651, 700));
  expect(side.tsel).toBe("old:0:600:1");
  // Room for the turns again: the turn comes, and its row is the selected one.
  for (const e of windowState().panes) if (e.gen === null) e.bytes = 0;
  expect(await checkUntil(side, scx, () => droppedOf(s) < 600)).toBe(true);
  expect(side.tsel).toBe("tr:0:1:1");
}, 60000);

// Another session of the window with the rows of n turns not held, seven to a turn, on a Chat and an
// Inspector that are entries of the registry alone.
async function otherSession(k, n) {
  const entry = (kind) => { const e = { gen: null, ref: null, kind, bytes: 0, pane: null, beat: Date.now() }; windowState().panes.add(e); return e; };
  const chat = entry("chat");
  const insp = entry("trajectory");
  const s = holdSession(chat, `other-${k}`, `/other-${k}`, () => ({ srv: true, loaded: true, cursor: { seq: "g1.1" }, turns: [], agentVer: 0 }));
  holdSession(insp, `other-${k}`, `/other-${k}`, () => null);
  openTail(s, n);
  const rows = [];
  for (let i = 1; i <= n; i++) {
    rows.push({ kind: "trh", key: `0:${i}`, n: i, si: 0, calls: 7, failKeys: [], userKeys: [] });
    for (let j = 0; j < 7; j++) rows.push({ kind: "tr", key: `tr:0:${i}:${j}`, n: i, si: 0, lk: "tool", tool: "Bash", text: `made up text of a row ${"x".repeat(60)}`, start: 1000, dur: 500, failed: false });
  }
  expect(await feedPull(s, { caps: { ledger: { rev: 1 } }, live: () => true, sleep: async () => {}, ask: async () => ({ lv: 1, rows, partial: false, loaded: true, next: null, seq: "g1.1" }) })).toBe("ok");
  return { s, insp };
}

test("Inspectors open on other long sessions leave this one's list whole while the window has room", async () => {
  const { side, scx, s } = await chatAndSide(700);
  let sum = 0;
  for (let k = 0; k < 5; k++) sum += rowsOf((await otherSession(k, 1200)).s);
  expect(sum).toBeGreaterThan(BUDGET / 4);
  expect(windowBytes()).toBeLessThan(0.7 * BUDGET);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(said(side, scx)).toEqual([]);
}, 60000);

test("the rows of closed Inspectors stay while there is room, and make way for an open one's", async () => {
  const { side, scx, s } = await chatAndSide(700);
  const open = await otherSession("open", 100);
  const closed = [await otherSession("a", 500), await otherSession("b", 500)];
  for (const o of closed) leaveWindow(o.insp);
  expect(closed.every((o) => rowsOf(o.s) > 0)).toBe(true);
  const kept = rowsOf(open.s);
  // The window is full but for a little, and the closed ones' rows are much of what fills it.
  phantom(0.1 * BUDGET + 100000);
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(windowBytes()).toBeLessThanOrEqual(0.9 * BUDGET);
  // Only as many went as were needed, and never an open one's.
  expect(closed.map((o) => rowsOf(o.s) > 0)).toEqual([false, true]);
  expect(rowsOf(open.s)).toBe(kept);
}, 60000);

test("past the budget the rows no Inspector lists go first, then the oldest of the session with the most", async () => {
  const small = await otherSession("small", 100);
  const big = await otherSession("big", 400);
  const closed = await otherSession("closed", 50);
  leaveWindow(closed.insp);
  const [a, b, c] = [small, big, closed].map((o) => rowsOf(o.s));
  shedRows(c - 1);
  expect([small, big, closed].map((o) => rowsOf(o.s))).toEqual([a, b, 0]);
  shedRows(1000);
  expect(rowsOf(small.s)).toBe(a);
  expect(rowsOf(big.s)).toBeLessThan(b);
  expect(feedOf(big.s).hi).toBe(400);
}, 60000);

test("a Chat back from its own Inspector keeps the rows while there is room, and lets go of its list with them", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700));
  endServer("m1", {});
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.enterTraj();
  expect(await checkUntil(v, cx, () => feedReady(s))).toBe(true);
  expect(nos(v)).toEqual(seq(1, 700));
  shedRows(1);
  expect(feedOf(s).lo).toBeGreaterThan(1);
  expect(rowsOf(s)).toBeGreaterThan(0);
  v.leaveTraj();
  expect(rowsOf(s)).toBeGreaterThan(0);
  shedRows(1);
  expect(rowsOf(s)).toBe(0);
  expect(v.ledgerMemo).toBe(null);
  // Opened again, it asks for every turn's rows anew.
  v.enterTraj();
  expect(await checkUntil(v, cx, () => feedReady(s))).toBe(true);
  expect(nos(v)).toEqual(seq(1, 700));
}, 60000);

test("a transcript replaced by another one: while the pane reads that one from its start, no figure of the part read shows, and the timeline waits", async () => {
  const f = session(900, { reply: (k) => `reply ${k} ${"x".repeat(9000)}` });
  const { v, cx } = await pane(f);
  v.traj = true;
  wide(v);
  expect(await waitFor(() => { draw(v, cx); return !v.ledgerJob; })).toBe(true);
  expect(foot(v, cx)[0]).toBe("900 turns · 1,800 steps");
  copyFileSync(session(700, { id: ID2, prompt: (k) => `other ${k}`, reply: (k) => `other ${k} ${"y".repeat(9000)}` }), f);
  v.read(cx);
  const s = v.current();
  const part = new Set();
  expect(await waitFor(() => {
    const reading = s.offset < s.size && s.turns.length < 700 && s.anew;
    const seen = JSON.stringify([foot(v, cx), strip(v, cx)]);
    if (reading) part.add(seen);
    return !v.reading && !v.ledgerJob && s.turns.length === 700;
  }, 30000)).toBe(true);
  expect([...part]).toEqual([JSON.stringify([["Loading totals…"], "waits"])]);
  expect(foot(v, cx)[0]).toBe("700 turns · 1,400 steps");
  expect(strip(v, cx)).toBe("shown");
}, 60000);

for (const fails of [false, true]) test(`a transcript that grew by more than one read: while the pane reads on, no figure of the part read shows${fails ? ", nor once that read failed" : ", and the whole session's come at the end"}`, async () => {
  const reply = (k) => `reply ${k} ${"x".repeat(60000)}`;
  const f = session(100, { reply });
  const { v, cx } = await pane(f);
  v.traj = true;
  wide(v);
  expect(await waitFor(() => { draw(v, cx); return !v.ledgerJob; })).toBe(true);
  expect(foot(v, cx)[0]).toBe("100 turns · 200 steps");
  copyFileSync(session(400, { reply }), f);
  const s = v.current();
  const part = new Set();
  let reads = 0;
  H.extractHook = async () => {
    if (s.turns.length > 100 && s.turns.length < 400) part.add(JSON.stringify([foot(v, cx), strip(v, cx)]));
    if (fails && reads++ > 1) throw new Error("made up");
    return null;
  };
  try {
    v.read(cx);
    expect(await waitFor(() => { draw(v, cx); return !v.reading && !v.ledgerJob; }, 30000)).toBe(true);
  } finally { H.extractHook = null; }
  expect([...part]).toEqual([JSON.stringify([["Loading totals…"], "waits"])]);
  if (fails) {
    expect(s.turns.length).toBeLessThan(400);
    expect(foot(v, cx)).toEqual([]);
  } else {
    expect(foot(v, cx)[0]).toBe("400 turns · 800 steps");
    expect(strip(v, cx)).toBe("shown");
  }
}, 60000);

test("a transcript replaced by another one that is deleted while the pane reads it: the turns read are never taken for the session's", async () => {
  const f = session(900, { reply: (k) => `reply ${k} ${"x".repeat(9000)}` });
  const { v, cx } = await pane(f);
  v.traj = true;
  wide(v);
  expect(await waitFor(() => { draw(v, cx); return !v.ledgerJob; })).toBe(true);
  copyFileSync(session(700, { id: ID2, prompt: (k) => `other ${k}`, reply: (k) => `other ${k} ${"y".repeat(9000)}` }), f);
  v.read(cx);
  const s = v.current();
  expect(await waitFor(() => s.anew && s.turns.length > 0, 30000)).toBe(true);
  rmSync(f);
  expect(await waitFor(() => { draw(v, cx); return !v.reading && !v.ledgerJob; }, 30000)).toBe(true);
  expect(s.missing).toBe(true);
  expect(s.turns.length).toBeLessThan(700);
  expect(foot(v, cx)).toEqual([]);
}, 60000);

test("a session read whole keeps its figures when its file is gone, also started over through a server that still has it", async () => {
  const { side, scx, s, file } = await chatAndSide(40);
  wide(side);
  const all = foot(side, scx);
  expect(all[0]).toBe("40 turns · 80 steps");
  rmSync(file);
  side.restart(s, true);
  side.read(scx);
  expect(await waitFor(() => s.loaded && idle(side) && s.turns.length === 40)).toBe(true);
  expect(s.missing).toBe(true);
  expect(await waitFor(() => { draw(side, scx); return !side.ledgerJob; })).toBe(true);
  expect(foot(side, scx)).toEqual(all);
}, 60000);

test("rows that come after two failures: the words are back with the first page", async () => {
  const { side, scx, s, st } = await chatAndSide(3000, { failLedger: 2 });
  wide(side);
  const f = feedOf(s);
  // The pane may have asked once by itself.
  expect(await waitFor(() => { if (!f.out && f.fails < 2) { f.wait = 0; side.olderCheck(scx); } return f.fails === 2 && !f.out; })).toBe(true);
  expect(st.failLedger).toBe(0);
  expect(foot(side, scx)).toEqual(["3,000 turns"]);
  const hook = H.rpcHook;
  let open;
  const gate = new Promise((r) => { open = r; });
  H.rpcHook = async (on, req) => { if (req.op === "ledger" && f.hi > 0) await gate; return hook(on, req); };
  f.wait = 0;
  side.olderCheck(scx);
  expect(await waitFor(() => f.hi > 0)).toBe(true);
  expect(f.out).toBe(true);
  expect(foot(side, scx)).toEqual(["3,000 turns", "Loading totals…"]);
  open();
  expect(await waitFor(() => feedReady(s) && !f.out, 20000)).toBe(true);
}, 60000);

test("a server that still reads the session is no failure: the words stay while its rows are asked for again and again", async () => {
  const { side, scx, s } = await chatAndSide(700);
  wide(side);
  const f = feedOf(s);
  expect(f.hi).toBe(0);
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => {
    const r = await hook(on, req);
    if (req.op === "ledger") r.ok.loaded = false;
    return r;
  };
  for (let i = 1; i <= 3; i++) {
    f.wait = 0;
    side.olderCheck(scx);
    expect(await waitFor(() => f.fails === i && !f.out)).toBe(true);
    expect(foot(side, scx)).toEqual(["700 turns", "Loading totals…"]);
  }
}, 60000);

for (const noLedger of [false, true]) {
  test(`a session before a clear whose older turns fail each time${noLedger ? ", from a server with no ledger op" : ""}: nothing says that they are loading`, async () => {
    const m = fakeMachine("m1");
    claudeOn(m, session(700));
    const st = endServer("m1", { noLedger });
    const { v, cx } = await paneOn("m1/t4");
    const was = v.current();
    claudeOn(m, session(3, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
    v.lookSoon(cx);
    expect(await waitFor(() => v.sessions.length === 2 && v.current() !== was && v.current().loaded && !v.reading)).toBe(true);
    st.failLedger = 1e9;
    st.failOlder = 1e9;
    v.command("inspector", cx);
    wide(v);
    const real = Date.now;
    let ahead = 0;
    Date.now = () => real() + ahead;
    const seen = [];
    const twice = [];
    try {
      for (let i = 0; i < 20; i++) {
        v.olderCheck(cx);
        await sleep(30);
        ahead += 31000;
        if (v.fedNow(was) && feedOf(was).errs >= 2) twice.push(foot(v, cx).join("|"));
        seen.push(foot(v, cx).join("|"));
      }
    } finally { Date.now = real; }
    expect(droppedOf(was)).toBeGreaterThan(0);
    // Two tries for the rows, two for the turns once the rows are given up, then the number alone.
    if (!noLedger) expect([...new Set(twice)]).toEqual(["703 turns"]);
    expect(seen.slice(8).every((x) => x === "703 turns")).toBe(true);
  }, 60000);
}

test("with a settings file that is no JSON since the pane opened, the rows of the turns not held are listed, and no sender rules are sent", async () => {
  const { side, scx, s, st } = await chatAndSide(200);
  // As a pane whose settings file never parsed has them (applyExtras leaves the rules alone),
  // and as any pane has them until its settings are read.
  Object.assign(side, { senderList: [], senderListVer: undefined, feedSendersMemo: undefined });
  side.applyPrefs("{ broken");
  expect(side.senderListVer).toBe(undefined);
  expect(side.feedSenders()).toBe(null);
  const at = st.reqs.length;
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(nos(side)).toEqual(seq(1, 200));
  expect(pulls(st).length).toBe(1);
  // The session's rules are every client's: a pane that read none must not take them off.
  expect(st.reqs.slice(at).filter((r) => r.senders != null)).toEqual([]);
  // A search goes out too, with no rules.
  side.searchSendersMemo = undefined;
  side.query = "reply 3";
  side.askSearch(scx);
  expect(await waitFor(() => st.reqs.some((r) => r.op === "search"))).toBe(true);
  expect(side.searchSenders()).toEqual([]);
  side.query = "";
  // Once a file brings some, they are sent, as one list for the same rules.
  side.setSenders([], [{ name: "bot", prefix: "[{name}]", on: true }], 1);
  expect(side.feedSenders()).toEqual([{ name: "bot", prefix: "[{name}]" }]);
  expect(side.feedSenders()).toBe(side.feedSenders());
}, 60000);

test("the first settings read take off the marks another client's sender rules left on rows that came before, also when they have no rule", async () => {
  const { side, scx, s, st } = await chatAndSide(200);
  Object.assign(side, { senderList: [], senderListVer: undefined, feedSendersMemo: undefined });
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  expect(feedOf(s).redo).toBe(0);
  const at = st.reqs.length;
  side.applyPrefs("{}");
  expect(feedOf(s).redo).toBe(1);
  expect(await checkUntil(side, scx, () => feedReady(s) && !feedOf(s).redo)).toBe(true);
  expect(st.reqs.slice(at).filter((r) => r.senders != null).map((r) => r.senders)).toEqual([[]]);
  expect(nos(side)).toEqual(seq(1, 200));
  // Read again with the same rules: nothing is asked for.
  side.applyPrefs("{}");
  expect(feedOf(s).redo).toBe(0);
}, 60000);
