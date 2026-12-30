// bun test: Home in the Inspector right after a click on a row, in a session of which the panes hold
// the newest turns only. The turns before come in, which gives the clicked turn another number. The
// Chat sent it again for that, as if its reader had just picked it, and took the Inspector back off
// the first turn. The session server is the real one, in this process. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { pageOlder } from "../mods/agent-threads/endwin.js";
import { claudeOn, cleanup, endServer, ID, idle, paneOn, secondPane, turnLines, waitFor } from "./endwin-harness.js";
import { fakeMachine, frame, setup, state } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
afterEach(cleanup);
const SEL = "threads.turnSel";
const sent = () => state.shared[SEL]?.["m1/t4"] ?? null;
const no = (v, key) => { const t = v.findTurn(key); return t ? t.n + droppedOf(v.current()) : null; };

async function both(n) {
  const m = fakeMachine("m1");
  const file = join(mkdtempSync(join(tmpdir(), "threads-home-")), `${ID}.jsonl`);
  writeFileSync(file, turnLines(1, n));
  claudeOn(m, file);
  const st = endServer("m1");
  const chat = await paneOn("m1/t4");
  const insp = await secondPane("m1/t4", "trajectory");
  chat.v.trajPaneOpen = () => ({ pane: "p-traj" });
  expect([Boolean(chat.v.trajPane), Boolean(insp.v.trajPane)]).toEqual([false, true]);
  expect(chat.v.current()).toBe(insp.v.current());
  const draw = () => { for (const x of [chat, insp]) { x.cx.flush(10000, 1); frame(x.v, x.cx); x.v.syncSel(); } };
  expect(await waitFor(() => { draw(); return insp.v.ledgerShown && !insp.v.ledgerHeld(insp.v.ledger()) && insp.v.ledgerRows()[0]?.key === "old:0:1"; })).toBe(true);
  return { chat, insp, st, draw, s: chat.v.current() };
}

test("Home after a click on a row goes to the first turn, in the Inspector and in the Chat", async () => {
  const { chat, insp, draw, s } = await both(400);
  expect(droppedOf(s)).toBe(350);
  insp.v.ledgerClick("tr:0:45:0", insp.cx);
  draw();
  draw();
  expect(no(chat.v, chat.v.sel)).toBe(395);
  expect(insp.v.ledgerAction("lfirst", insp.cx)).toBe(true);
  expect(insp.v.tsel).toBe("old:0:1");
  // Each page in turn: the Inspector's pick stands.
  const seen = new Set();
  expect(await waitFor(() => { draw(); seen.add(droppedOf(s)); expect(["old:0:1", "0:1"]).toContain(insp.v.tsel); return droppedOf(s) === 0 && idle(insp.v); })).toBe(true);
  expect(seen.size).toBeGreaterThan(1);
  draw();
  expect(insp.v.tsel).toBe("0:1");
  expect(chat.v.sel).toBe("0:1");
  expect(sent()).toMatchObject({ key: "0:1", pane: "trajectory" });
});

test("a turn picked in the Chat while the first turn is on its way is taken by the Inspector", async () => {
  const { chat, insp, draw } = await both(120);
  insp.v.ledgerClick("tr:0:45:0", insp.cx);
  draw();
  draw();
  insp.v.ledgerAction("lfirst", insp.cx);
  chat.v.sel = "0:40";
  chat.v.syncSel();
  insp.v.syncSel();
  expect(no(insp.v, insp.v.tsel)).toBe(110);
});

test("a selected turn that gets another number is sent under it with the time of its pick", async () => {
  const { chat, insp, draw, s } = await both(120);
  insp.v.ledgerClick("tr:0:45:0", insp.cx);
  draw();
  const first = { ...sent() };
  expect(first).toMatchObject({ key: "0:45", pane: "trajectory" });
  expect((await pageOlder(s, chat.v.endIo(s, chat.cx), 500)).got).toBe("came");
  expect(await waitFor(() => { draw(); return droppedOf(s) === 0; })).toBe(true);
  draw();
  expect(sent()).toMatchObject({ key: "0:115", id: first.id, by: first.by, at: first.at, pane: "trajectory" });
  expect([chat.v.sel, insp.v.turnOfRow(insp.v.tsel)]).toEqual(["0:115", "0:115"]);
});

// The Inspector's turn, as it sends it.
const pickIn = (v, key, at = Date.now()) => { state.shared[SEL] = { [v.terminal]: { key, id: v.turnIdAt(key), by: "insp", at, pane: "trajectory" } }; };
async function chatOf(n) {
  const x = await both(n);
  x.insp.v.syncSel = () => false;
  expect((await pageOlder(x.s, x.chat.v.endIo(x.s, x.chat.cx), 500)).got).toBe("came");
  expect(await waitFor(() => { x.draw(); return droppedOf(x.s) === 0 && !x.chat.v.rowsLate(); })).toBe(true);
  x.chat.v.syncSel();
  return x.chat;
}

test("a Chat whose rows are still being built takes the Inspector's turn once they are, however long that is", async () => {
  const { v } = await chatOf(120);
  const [own, rows, index, build] = [v.sel, v.baseRows, v.baseIndex, v.rowBuild];
  expect(own).not.toBe("0:1");
  Object.assign(v, { baseRows: rows.slice(-8), baseIndex: new Map([...index].filter(([k]) => k !== "0:1")), rowBuild: null });
  const at = Date.now() - 60000;
  v.selSeenAt = at - 1;
  pickIn(v, "0:1", at);
  for (let i = 0; i < 3; i++) expect(v.syncSel()).toBe(false);
  expect(v.sel).toBe(own);
  expect(state.shared[SEL][v.terminal]).toMatchObject({ key: "0:1", by: "insp" });
  Object.assign(v, { baseRows: rows, baseIndex: index, rowBuild: build });
  expect(v.syncSel()).toBe(true);
  expect([v.sel, v.follow]).toEqual(["0:1", false]);
  expect(state.shared[SEL][v.terminal]).toMatchObject({ key: "0:1", by: "insp" });
});

test("while the Chat waits for its rows, its reader's own pick is sent and stands, and its follow's move is not", async () => {
  const { v } = await chatOf(120);
  const [index, build] = [v.baseIndex, v.rowBuild];
  const wait = () => Object.assign(v, { baseIndex: new Map([...index].filter(([k]) => k !== "0:1")), rowBuild: null });
  wait();
  pickIn(v, "0:1", Date.now() + 1000);
  v.sel = v.selAuto = "0:119";
  v.syncSel();
  expect(state.shared[SEL][v.terminal]).toMatchObject({ key: "0:1", by: "insp" });
  v.selAuto = null;
  v.sel = "0:60";
  v.syncSel();
  expect(state.shared[SEL][v.terminal]).toMatchObject({ key: "0:60", by: v.selId, pane: "chat" });
  Object.assign(v, { baseIndex: index, rowBuild: build });
  expect(v.syncSel()).toBe(false);
  expect(v.sel).toBe("0:60");
});

test("a turn the Chat hides stays selected in the Inspector: the Chat does not send its own back", async () => {
  const { v } = await chatOf(120);
  const own = v.sel;
  v.chatShows = () => false;
  pickIn(v, "0:30", Date.now() + 1000);
  for (let i = 0; i < 3; i++) v.syncSel();
  expect(v.sel).toBe(own);
  expect(state.shared[SEL][v.terminal]).toMatchObject({ key: "0:30", by: "insp" });
});
