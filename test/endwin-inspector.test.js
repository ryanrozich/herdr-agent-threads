// bun test: the Trajectory of a session the pane holds by its end (endwin.js). The rows of the
// turns it does not hold come from the session's server (ledgerfeed.js, the ledger op), and the
// turns stay out of the pane: opening it asks for no page before, a pick of a row of a turn
// that is not held brings the turns back to it, the turns far from the view are let go once
// their rows are here, and a server with no ledger op (or one whose ledger fails) has every
// turn brought as before. The server is the real one, in this process (endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fakeMachine, draw, frame, handlerAfterId } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, note, older, paneOn, pageUntil, place, prompts, range, secondPane, session, turnLines, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { WIN_KEEP } from "../mods/agent-threads/endwin.js";
import { feedOf, feedReady } from "../mods/agent-threads/ledgerfeed.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";
import { COMPACT_W, compactRow, detailOf } from "../mods/agent-threads/ledger.js";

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
async function chatAndSide(n, st = {}) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "trajectory");
  return { v, cx, side: side.v, scx: side.cx, s: v.current(), st, file };
}

test("a Trajectory beside the Chat lists every turn of a 700-turn session while the pane holds its newest 50, and asks for no page before", async () => {
  const { v, side, scx, s, st } = await chatAndSide(700);
  expect(droppedOf(s)).toBe(650);
  expect(side.current()).toBe(s);
  // Until the rows come, the list has the held turns' rows and its counts wait.
  expect(side.ledger().feeding).toBe(true);
  expect(side.ledgerHeld(side.ledger())).toBe(true);
  expect(nos(side)).toEqual(seq(651, 700));
  expect(await checkUntil(side, scx, () => feedReady(s))).toBe(true);
  const L = side.ledger();
  expect(L.feeding).toBe(false);
  expect(side.ledgerHeld(L)).toBe(false);
  expect(nos(side)).toEqual(seq(1, 700));
  expect(L.totals.turns).toBe(700);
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
