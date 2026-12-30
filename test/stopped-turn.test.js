// bun test: the Chat's line for a newest turn with no end record. It counts a clock only with
// evidence that the turn is live (main.js turnStopped); otherwise it reads "No result" with the
// time of the last recorded activity. Everything here is made up.
import { afterAll, beforeAll, test, expect, setSystemTime } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fmtTime } from "../mods/agent-threads/core/turns.js";
import { itemWords, makeCx, pane, settle, settleRows, setup, state, Threads, unsliced } from "./render-harness.js";

setup();

const ID = "00000000-0000-4000-8000-0000000000f9";
const NOW = Date.UTC(2026, 10, 1, 9, 0, 30);
beforeAll(() => { setSystemTime(new Date(NOW)); });
afterAll(() => { setSystemTime(); });
// The transcript was cut off mid turn, days ago: a prompt and one tool call, no end record.
const T0 = NOW - 3 * 86400000;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const LINES = [
  { type: "user", uuid: "u1", timestamp: at(0), sessionId: ID, message: { role: "user", content: "Why does the cart test fail?" } },
  { type: "assistant", uuid: "a1", timestamp: at(7), sessionId: ID, message: { id: "msg_1", role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "bun test cart" } }], stop_reason: "tool_use" } },
];
const LAST = T0 + 7000;

function transcript() {
  const file = join(mkdtempSync(join(tmpdir(), "threads-stopped-")), `${ID}.jsonl`);
  writeFileSync(file, `${LINES.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}
// A pane that follows terminal t4, with Herdr's status for it as given.
async function followed(status) {
  const { v, cx } = await pane(transcript());
  state.terminals[0].status = status;
  v.rowsKey = null;
  settleRows(v, cx);
  return { v, cx };
}
const words = (v, kind) => itemWords(v, v.rows().find((r) => r.kind === kind)).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" | ");
// The turn's line, as the unselected row and the selected card draw it.
function lines(v, cx) {
  return [null, "0:1"].map((sel) => {
    v.sel = sel;
    settleRows(v, cx);
    return words(v, sel ? "working" : "wrow");
  });
}
const CLOCK = /\d+:\d\d:\d\d|Working/;
const NO_RESULT = `No result · ${fmtTime(LAST)} · 1 tool call`;

test("a turn whose agent is gone reads No result with its last activity, and counts nothing", async () => {
  const { v, cx } = await followed("idle");
  v.res = { ...v.res, ended: "exited", endedAt: NOW };
  v.rowsKey = null;
  for (const text of lines(v, cx)) {
    expect(text).toContain(NO_RESULT);
    expect(text).not.toMatch(CLOCK);
    expect(text).not.toContain("so far");
  }
  const card = v.railCard({ key: "0:1", live: true, turns: [{ turn: v.sessions[0].turns[0] }] });
  expect([card.reply, card.rest.startsWith("now")]).toEqual([`No result · ${fmtTime(LAST)}`, false]);
});

test("a turn that is still running keeps its counting clock", async () => {
  const { v, cx } = await followed("working");
  for (const text of lines(v, cx)) expect(text).toMatch(/Working for 72:00:00 · 1 tool call so far/);
});

test("a transcript opened with no terminal is read, and its turn reads No result", async () => {
  await pane(transcript());
  const file = transcript();
  state.terminals = [];
  state.panes = [{ pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }];
  state.props = { transcript: file, debug: true };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(state.props, cx);
  await settle(v);
  settleRows(v, cx);
  for (const text of lines(v, cx)) {
    expect(text).toContain(NO_RESULT);
    expect(text).not.toMatch(CLOCK);
  }
  expect(v.ledger().going).toBe(false);
});
