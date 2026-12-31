// bun test: what an Inspector does for one new turn. It goes to the newest turn as a Chat does, and
// builds no row of the Chat it does not show; and the selected row is found again when rows came in
// over it. The two panes share the session, read through the real session server. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { feedOf, feedReady } from "../mods/agent-threads/ledgerfeed.js";
import { ALL_ROWS } from "../mods/agent-threads/core/ledger.js";
import { claudeOn, cleanup, endServer, idle, paneOn, promptLine, replyLine, secondPane, session, waitFor } from "./endwin-harness.js";
import { draw, fakeMachine, setup } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
afterEach(cleanup);

const mate = (k) => `Another Claude session sent a message:\n<teammate-message teammate_id="helper-a" color="blue">\nlook at shelf ${k}\n</teammate-message>\n\nRules for the model.`;
const turn = (k, text = `prompt ${k}`, reply = `reply ${k}`) => `${promptLine(k, text)}\n${replyLine(k, reply)}\n`;

async function pair(n) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n));
  endServer("m1");
  const chat = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "trajectory");
  const both = () => { for (const p of [chat, side]) draw(p.v, p.cx); };
  // The Inspector's draws from here on: how often it built a row of a Chat.
  const made = [];
  const buildRows = side.v.buildRows;
  side.v.buildRows = function (...a) { made.push(this.sel); return buildRows.apply(this, a); };
  const add = async (text) => {
    appendFileSync(file, text);
    const newestNo = () => Number(side.v.no(side.v.current().turns.at(-1)));
    const n = newestNo() + 1;
    // The Chat reads it, as at a write of the file; the Inspector shares what it read.
    chat.v.read(chat.cx);
    expect(await waitFor(() => { both(); return newestNo() === n && idle(chat.v); }, 10000)).toBe(true);
    both();
  };
  // The rows of the turns not held come from the server: the list is whole before anything is added.
  expect(await waitFor(() => { both(); side.v.olderCheck(side.cx); return feedReady(side.v.current()) && !feedOf(side.v.current()).out && idle(side.v); }, 20000)).toBe(true);
  await add(turn(n + 1));
  made.length = 0;
  return { chat: chat.v, side: side.v, ccx: chat.cx, made, add, both };
}
const newest = (v) => `0:${v.current().turns.at(-1).n}`;
// The turn of the row the Inspector has selected.
const at = (v) => v.turnOfRow(v.ledgerRows()[v.ledgerSel(v.ledgerRows())].key);

test("a new turn: the Inspector goes to it, and builds no row of the Chat", async () => {
  const { chat, side, made, add } = await pair(80);
  for (const k of [82, 83, 84]) {
    await add(turn(k));
    expect([at(side), side.sel, chat.sel]).toEqual([newest(side), newest(side), newest(chat)]);
  }
  expect(made).toEqual([]);
});

test("a turn the Chat does not show, for its search or as an agent's: the Inspector goes to it all the same", async () => {
  const { chat, side, ccx, made, add, both } = await pair(80);
  for (const v of [chat, side]) v.prefs = { ...v.prefs, agentTurns: false };
  both();
  // An agent's message with no reply: hidden with the setting off.
  await add(turn(82, mate(82), " "));
  expect(side.current().turns.at(-1).agent).toBeTruthy();
  const shows = () => chat.turnKeys(chat.allRows());
  expect([shows().includes(newest(chat)), chat.sel === shows().at(-1)]).toEqual([false, true]);
  expect([at(side), side.sel]).toEqual([newest(side), newest(side)]);
  // A person's turn after it: both.
  await add(turn(83));
  expect([at(side), side.sel, chat.sel]).toEqual([newest(side), newest(side), newest(chat)]);
  // A search in the Chat that the next turn is not in.
  chat.setQuery("prompt 80", ccx);
  both();
  await add(turn(84));
  expect([shows().includes(newest(chat)), at(side), side.sel]).toEqual([false, newest(side), newest(side)]);
  // A filter in the Inspector that leaves the new turn no row but its heading.
  side.tfilter = { ...ALL_ROWS, input: false };
  await add(turn(85));
  expect([at(side), side.ledgerSel(side.ledgerRows()) >= 0]).toEqual([newest(side), true]);
  expect(made).toEqual([]);
});

test("the selected row is found at once when rows came in over it, and from the top where it is not", async () => {
  const { side: v } = await pair(80);
  let reads = 0;
  const list = (keys) => new Proxy(keys.map((key) => ({ key })), { get(o, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads++; return Reflect.get(o, k, r); } });
  const seq = (a, b) => Array.from({ length: b - a }, (_, i) => `k${a + i}`);
  const find = (keys, key) => { reads = 0; return v.ledgerAt(list(keys), key); };
  expect(find(seq(9000, 9200), "k9190")).toBe(190);
  expect([find(seq(0, 9200), "k9190"), reads < 10]).toEqual([9190, true]);
  // Rows came in over it and under it; it went from the list; the list got short; none at all.
  expect(find(seq(0, 9230), "k9190")).toBe(9190);
  expect(find(seq(0, 9100), "k9190")).toBe(-1);
  expect(find(seq(0, 40), "k20")).toBe(20);
  expect(find([], "k20")).toBe(-1);
  Object.assign(v, { tselAt: undefined, tselLeft: undefined });
  expect([find(seq(0, 40), undefined), find(seq(0, 40), "k39")]).toEqual([-1, 39]);
});
