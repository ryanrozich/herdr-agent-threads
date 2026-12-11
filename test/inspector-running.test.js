// bun test: whether the Inspector counts the newest turn as running (issue 574). No working
// status is not a sign that a turn stopped: the status may not have reached the pane (a
// terminal on another machine), or may be late. So an open turn in the terminal's own session,
// with the agent's process alive, is running unless there is a sign that it stopped: a status
// that says the agent is not at work with the transcript still for a while (core/ledger.js
// stopSign, turnRunning). The header claims nothing either way for
// such a turn. Everything here is made up; the pane is the render harness's.
import { afterAll, beforeAll, test, expect, setSystemTime } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { stopSign, lastSeen, turnRunning, STOP_QUIET_MS } from "../mods/agent-threads/core/ledger.js";
import { pane, settleRows, setup, state } from "./render-harness.js";

setup();

const ID = "00000000-0000-4000-8000-0000000000f8";
// Times a few seconds old, so the turn is one that has just begun; OLD is a day earlier.
// The clock stands still at NOW while this file runs: how long the tests before took is then no
// part of how long a transcript has been still.
const NOW = Date.UTC(2026, 10, 1, 9, 0, 30);
beforeAll(() => { setSystemTime(new Date(NOW)); });
afterAll(() => { setSystemTime(); });
const T0 = NOW - 12000;
const OLD = 86400000;
let back = 0;
const at = (s) => new Date(T0 - back + s * 1000).toISOString();
const PROMPT = () => ({ k: "p", o: "human", t: "Why does the cart test fail?", ts: at(0) });
const call = () => ({ k: "u", n: "Bash", id: "toolu_1", in: "bun test cart", ts: at(3) });
const result = () => ({ k: "x", id: "toolu_1", ts: at(9) });
const text = () => ({ k: "t", t: "Looking at the totals.", ts: at(10) });
// The events of a turn that began `ago` ms before the usual one.
const made = (ago, ...fns) => { back = ago; const out = fns.map((f) => f()); back = 0; return out; };

// A pane on a made-up Claude Code session holding these events, with Herdr's status for its
// terminal as given.
async function live(events, status) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-going-")), `${ID}.jsonl`);
  writeFileSync(file, "");
  const { v, cx } = await pane(file);
  const s = newSession(ID, file);
  for (const e of events) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  // The pane has not seen this session yet (it opened on the empty file).
  v.quiet = null;
  state.terminals[0].status = status;
  v.rowsKey = null;
  settleRows(v, cx);
  return { v, cx, s };
}
// The while has passed with nothing new in the transcript.
const still = (v) => { v.turnStopped(); v.quiet.at -= STOP_QUIET_MS; };

test("the rule: a status that says not at work is a sign only with a still transcript", () => {
  for (const status of [null, "working", "blocked"]) expect(stopSign({ status, quiet: 600000 })).toBe(false);
  for (const status of ["idle", "done"]) {
    expect(stopSign({ status, quiet: STOP_QUIET_MS - 1 })).toBe(false);
    expect(stopSign({ status, quiet: STOP_QUIET_MS })).toBe(true);
  }
  const ok = { followed: true, alive: true, open: true };
  expect(turnRunning(ok)).toBe(true);
  expect(turnRunning({ ...ok, stopped: true })).toBe(false);
});

test("a turn's newest time is its prompt's, its calls' or their results'", () => {
  const s = newSession(ID, "/tmp/x.jsonl");
  for (const e of made(0, PROMPT, call)) apply(s, e);
  expect(lastSeen(s.turns[0])).toBe(T0 + 3000);
  apply(s, result());
  expect(lastSeen(s.turns[0])).toBe(T0 + 9000);
  expect(lastSeen(null)).toBe(null);
});

// The reader keeps a model message's time apart from the calls' (afterAt, endTs, a text step's
// at): a turn whose calls are old and whose text is new was seen at the text's time.
test("a turn's newest time is also its newest text's or model message's", () => {
  const s = newSession(ID, "/tmp/x.jsonl");
  for (const e of made(0, PROMPT, call, result)) apply(s, e);
  apply(s, { k: "t", t: "Looking at the totals.", ts: at(10) });
  expect(lastSeen(s.turns[0])).toBe(T0 + 10000);
  expect(lastSeen({ ts: 1, endTs: 7 })).toBe(7);
  expect(lastSeen({ ts: 1, afterAt: 5 })).toBe(5);
  expect(lastSeen({ ts: 1, steps: [{ k: "text", at: 4 }] })).toBe(4);
  expect(lastSeen({ ts: 1, wakes: [{ afterAt: 9, steps: [{ info: [{ at: 3, rt: 8 }] }] }] })).toBe(9);
});

// Shown with old calls and text a few seconds old, beside an idle status: still running.
test("an idle turn whose calls are old and whose text is new is running when the pane opens", async () => {
  const ev = made(60000, PROMPT, call, result);
  const { v } = await live([...ev, { k: "t", t: "Looking at the totals.", ts: at(10) }], "idle");
  expect(v.ledger().going).toBe(true);
});

// Seen as a possibility for a terminal on another machine: no status reaches the pane.
test("a Claude Code turn is running in the Inspector when no status has reached the pane", async () => {
  const { v } = await live(made(0, PROMPT, call), null);
  expect(v.agent().key).toBe("claude");
  expect(v.ledger().going).toBe(true);
  still(v);
  expect(v.ledger().going).toBe(true);
  // However old its lines are.
  const old = await live(made(OLD, PROMPT, call), null);
  expect(old.v.ledger().going).toBe(true);
});

test("a late status does not stop the Inspector's running turn", async () => {
  for (const status of ["idle", "done"]) {
    const { v } = await live(made(0, PROMPT, call), status);
    expect(v.ledger().going).toBe(true);
  }
});

test("an idle status and a still transcript: the turn is not running, until the transcript moves", async () => {
  const { v, s } = await live(made(0, PROMPT, call, result, text), "idle");
  expect(v.ledger().going).toBe(true);
  still(v);
  expect(v.ledger().going).toBe(false);
  apply(s, { k: "u", n: "Read", id: "toolu_2", in: "cart.js", ts: at(40) });
  s.version++;
  expect(v.ledger().going).toBe(true);
});

// A session killed in a call and resumed later: Claude Code is alive and idle, and the call
// never gets its result. It is not running, from the first draw.
test("an old turn left in a call, beside an idle agent, is not running when the pane opens", async () => {
  const { v } = await live(made(OLD, PROMPT, call), "idle");
  expect(v.ledger().going).toBe(false);
  expect(v.turnStopped()).toBe(true);
});

test("working and blocked are running, and an agent that exited is not", async () => {
  const { v } = await live(made(OLD, PROMPT, call, result, text), "working");
  expect(v.ledger().going).toBe(true);
  state.terminals[0].status = "blocked";
  expect(v.ledger().going).toBe(true);
  v.res = { ...v.res, ended: "exited", endedAt: Date.now() };
  expect(v.ledger().going).toBe(false);
});

// The header says Working or Needs you only when the status does, and Done only for a turn
// that ended: for an open turn with no such status it shows no word, for every agent.
test("the header claims nothing for an open turn whose status is missing or idle", async () => {
  for (const status of [null, "idle"]) {
    const { v } = await live(made(0, PROMPT, call), status);
    expect(v.agentStateNow()).toBe(null);
  }
  const { v } = await live(made(0, PROMPT, call), "working");
  expect(v.agentStateNow()?.word).toBe("Working");
});
