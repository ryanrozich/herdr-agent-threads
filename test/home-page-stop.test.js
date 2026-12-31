// bun test: Home in the Chat of a long session with the Inspector beside it. The panes hold the
// newest turns only, and each page of older ones gives every turn another number: the keys of both
// panes move, then the rows of each. Herdr stops such work when it goes on too long since its last
// wait. Stopped while the Chat's rows moved, the Inspector kept its old key, which named another turn,
// and sent that as its reader's pick: the Chat went there and never reached the first turn.
// The session server is the real one, in this process. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { loadOlder, winOf } from "../mods/agent-threads/endwin.js";
import { claudeOn, cleanup, endServer, ID, idle, paneOn, secondPane, turnLines, waitFor } from "./endwin-harness.js";
import { fakeMachine, frame, setup } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
afterEach(cleanup);
const STOP = new Error("stopped by Herdr");
// The whole session's number of the turn a key names, of one that is not held too ("old:0:1").
const no = (v, key) => { const t = v.findTurn(v.turnOfRow(key)); return t ? t.n + droppedOf(v.current()) : Number(/^old:0:(\d+)$/.exec(key)?.[1] ?? 0); };

// The Chat and the Inspector on one session of n turns, both on turn at (counted among the ones held).
async function both(n, at) {
  const m = fakeMachine("m1");
  const file = join(mkdtempSync(join(tmpdir(), "threads-home-stop-")), `${ID}.jsonl`);
  writeFileSync(file, turnLines(1, n));
  claudeOn(m, file);
  // At most 64 KiB in one reply, so the first turn takes several pages.
  endServer("m1", { max: 65536 });
  const chat = await paneOn("m1/t4");
  const insp = await secondPane("m1/t4", "trajectory");
  chat.v.trajPaneOpen = () => ({ pane: "p-traj" });
  chat.v.olderWait = insp.v.olderWait = [1];
  const draw = () => { for (const x of [chat, insp]) { x.cx.flush(10000, 1); frame(x.v, x.cx); x.v.syncSel(); } };
  expect(await waitFor(() => { draw(); return insp.v.ledgerShown && !insp.v.ledgerHeld(insp.v.ledger()); })).toBe(true);
  insp.v.ledgerClick(`tr:0:${at}:0`, insp.cx);
  draw();
  draw();
  expect(no(chat.v, chat.v.sel)).toBe(at + droppedOf(chat.v.current()));
  return { chat, insp, draw, s: chat.v.current() };
}
// Throws once from the pane's method, in the first page that comes.
function stopIn(v, name) {
  const st = { hit: false };
  v[name] = () => { st.hit = true; delete v[name]; throw STOP; };
  return st;
}

for (const [where, name] of [["as its rows get their new numbers", "shiftRows"], ["as it lets the old rows go", "dropBuilt"], ["as it lets the texts go", "dropTexts"]]) {
  test(`Home in the Chat reaches the first turn when Herdr stops the first page's work ${where}`, async () => {
    const { chat, insp, draw, s } = await both(900, 45);
    const st = stopIn(chat.v, name);
    chat.v.action("first", chat.cx);
    const picks = [];
    const held = new Set();
    await waitFor(() => { draw(); held.add(droppedOf(s)); for (const x of [no(insp.v, insp.v.tsel), no(chat.v, chat.v.sel)]) if (!picks.includes(x)) picks.push(x); return droppedOf(s) === 0 && idle(chat.v); }, 25000);
    // Neither pane was on another turn on the way.
    expect(picks.filter((x) => x !== 895 && x !== 1)).toEqual([]);
    expect(droppedOf(s)).toBe(0);
    expect(held.size).toBeGreaterThan(2);
    expect(st.hit).toBe(true);
    draw();
    expect(chat.v.sel).toBe("0:1");
    expect(no(insp.v, insp.v.tsel)).toBe(1);
  });
}

test("a page of older turns begins to move the panes after a wait of its own, and looks again whether it still fits", async () => {
  const { chat, s } = await both(200, 45);
  const base = chat.v.endIo(s, chat.cx);
  const seen = [];
  const io = (more = {}) => ({
    ...base,
    ask: async (f) => { const r = await base.ask(f); seen.push("page"); return r; },
    mark: (t) => { if (seen.at(-1) !== "turns") seen.push("turns"); base.mark(t); },
    sleep: async () => { seen.push(`wait, ${s.turns.length} held`); },
    shifted: (k) => { seen.push("moved"); base.shifted(k); },
    ...more,
  });
  expect(await loadOlder(s, io(), 50)).toBe("came");
  expect(seen).toEqual(["page", "turns", "wait, 50 held", "moved"]);
  // The session was opened again meanwhile: the page is not put in.
  expect(await loadOlder(s, io({ sleep: async () => { s.cursor = null; } }), 50)).toBe("moved");
  expect(s.turns.length).toBe(100);
  expect(winOf(s)).toBeTruthy();
});

test("a page of older turns walks no turn's steps in either pane, unless calls of the session were read, and those are kept", async () => {
  const { chat, insp, s } = await both(200, 45);
  let walked = 0;
  for (const t of s.turns) { const { steps } = t; Object.defineProperty(t, "steps", { get: () => { walked++; return steps; }, configurable: true }); }
  const panes = [chat.v, insp.v];
  for (const v of panes) v.calls.clear();
  const rows = (k) => { for (const v of panes) { v.trimmedRows(s, k); expect(v.current()).toBe(s); } };
  rows(-50);
  expect(walked).toBe(0);
  // A call of a turn that is held stays, one of a turn that is not goes.
  const id = "toolu_held";
  s.turns[3] = Object.defineProperty(s.turns[3], "steps", { value: [{ ids: [id] }] });
  for (const v of panes) for (const x of [id, "toolu_gone"]) v.calls.set(v.callKey(s, x), { st: "ok" });
  rows(-50);
  for (const v of panes) expect([id, "toolu_gone"].map((x) => v.calls.has(v.callKey(s, x)))).toEqual([true, false]);
});

test("the rules for agent messages that change while a page waits to be put in hold for the page's turns too", async () => {
  const { chat, s } = await both(200, 45);
  const rules = [{ re: /^prompt 1[0-4]\d/, name: "Bot", named: false }];
  const io = { ...chat.v.endIo(s, chat.cx), sleep: async () => { chat.v.senders = rules; chat.v.remark(); } };
  expect(await loadOlder(s, io, 50)).toBe("came");
  expect(s.senders).toBe(rules);
  // Turns 101 to 149 match the rule, whether they were held or came with the page.
  const peers = s.turns.filter((t) => t.sender?.kind === "peer").map((t) => t.prompt);
  expect(peers).toEqual(Array.from({ length: 49 }, (_, i) => `prompt ${101 + i}`));
});
