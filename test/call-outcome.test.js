// bun test: what the Inspector says came of a call, and how long it took, in the session of an
// agent whose calls the reader knows by name alone (OpenCode, Antigravity, Cursor: no result and
// no time in its events). It is never "ok" for want of a record, and what the pane's own read of
// the call says (core/calls.sh, as the Chat's open group reads it) is said in the detail too.
import { test, expect } from "bun:test";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { callTiming, clockText, resultText, turnTiming } from "../mods/agent-threads/core/timing.js";
import { callRead, callView } from "../mods/agent-threads/detail.js";
import { detailOf, headParts, ledgerTurn } from "../mods/agent-threads/ledger.js";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const T0 = Date.UTC(2026, 0, 2, 9, 0, 0);
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
// The events of a turn as opencode.sh gives them: calls with a name and an id, no "x" line.
const EVENTS = [
  { k: "p", o: "human", ts: at(0), t: "Run the tests" }, { k: "t", t: "Running them." },
  { k: "u", n: "shell", id: "c1" }, { k: "u", n: "shell", id: "c2" }, { k: "u", n: "Shell" },
  { k: "t", a: 1, t: "One fails." }, { k: "d", ms: 29000, ts: at(29) },
];
const field = (d, name) => d.fields.find(([k]) => k === name)?.[1];
const rowsOf = (sheet) => Object.fromEntries(sheet.blocks[0].rows.map((r) => [r.label, r.value]));
function built(events = EVENTS) {
  const s = newSession("made-up", "made-up");
  for (const e of events) apply(s, e);
  const { head } = ledgerTurn(s, s.turns[0], 0, false, {});
  return { head, calls: head.steps.filter((r) => r.tool) };
}

test("a call with no recorded result or time says 'not recorded', never 'ok'", () => {
  const { head, calls } = built();
  expect(calls.length).toBe(3);
  for (const r of calls) {
    expect([field(detailOf(r), "Took"), field(detailOf(r), "Result")]).toEqual(["not recorded", "not recorded"]);
    expect(rowsOf(callTiming(head, r))).toEqual({ Turn: "1", Result: "not recorded" });
  }
});

test("a call of an agent that writes result times says what it said before, whatever the read of it says", () => {
  const { calls } = built([
    { k: "p", o: "human", ts: at(0), t: "Go" }, { k: "u", n: "Bash", id: "a", ts: at(1) }, { k: "x", id: "a", ts: at(3), f: false },
    { k: "u", n: "Bash", id: "b", ts: at(4) }, { k: "x", id: "b", f: false }, { k: "u", n: "Bash", id: "c", ts: at(5) }, { k: "x", id: "c", ts: at(6), f: true }, { k: "d", ts: at(9) },
  ]);
  expect(calls.map((r) => resultText(r))).toEqual(["ok", "No result", "failed"]);
  // The row's own record wins over the read of the call.
  expect(resultText(calls[0], { failed: true, good: false, ms: 5 })).toBe("ok");
});

test("what the pane read of the call is said: failed, ok, or not recorded where the read does not say, with its time", () => {
  const { head, calls } = built();
  const say = (read) => [field(detailOf(calls[0], read), "Took"), field(detailOf(calls[0], read), "Result"), detailOf(calls[0], read).kind, rowsOf(callTiming(head, calls[0], read))];
  expect(say({ failed: true, good: false, ms: 3000 })).toEqual(["3s", "failed", "failed", { Turn: "1", Took: "3.0s", Result: "failed" }]);
  expect(say({ failed: false, good: true, ms: 3000 })).toEqual(["3s", "ok", "tool", { Turn: "1", Took: "3.0s", Result: "ok" }]);
  expect(say({ failed: false, good: false, ms: null })).toEqual(["not recorded", "not recorded", "tool", { Turn: "1", Result: "not recorded" }]);
  expect(callTiming(head, calls[0], { failed: true, good: false, ms: null }).blocks[0].rows.at(-1).bad).toBe(true);
});

test("a read call's outcome and time: from its own time, else its two time stamps, and none before its result", () => {
  expect(callRead({ out: "x", err: false, good: true, ms: 1500 })).toEqual({ failed: false, good: true, ms: 1500 });
  expect(callRead({ out: "", err: true, good: false, ms: null, inTs: at(1), outTs: at(3) })).toEqual({ failed: true, good: false, ms: 2000 });
  expect(callRead({ out: "x", err: false, good: false, ms: null })).toEqual({ failed: false, good: false, ms: null });
  expect([callRead(null), callRead({ input: "ls" })]).toEqual([null, null]);
});

test("the turn's heading gives the time it took where the session has it, and 'no times' where it has none", () => {
  expect(headParts(built().head).total).toBe("29s");
  expect(field(detailOf(built().head), "Took")).toBe("29s");
  expect(headParts(built([{ k: "p", o: "human", t: "Go" }, { k: "u", n: "Shell" }, { k: "d" }]).head).total).toBe("no times");
});

test("a turn the pane timed itself (Cursor) says the time it watched, as the Chat does, not one from its prompt's minute", () => {
  // The prompt's stamp is the minute it was written in; the pane saw it 50 s later, for 12 s.
  const s = Object.assign(newSession("made-up", "made-up"), { clock: {} });
  const events = [{ k: "p", o: "human", t: "Go", ts: at(0), at: T0 + 50000 }, { k: "u", n: "Shell" }, { k: "t", a: 1, t: "Done." }, { k: "d", at: T0 + 62000 }];
  for (const e of events) apply(s, e);
  const { head } = ledgerTurn(s, s.turns[0], 0, false, {});
  expect(s.turns[0].durationMs).toBe(12000);
  expect([headParts(head).total, field(detailOf(head), "Took"), head.total]).toEqual(["12s", "12s", 12000]);
  // Also for the row as the session server sends it, which has no turn.
  for (const h of [{ ...head, n: 1 }, { ...head, n: 1, turn: undefined, steps: [] }]) {
    const said = rowsOf(turnTiming(h));
    expect([said.Took, said.Ended]).toEqual(["12s", clockText(T0 + 62000)]);
  }
});

test("the last call of a running turn has the result the pane read, once it ended, and is running before that", () => {
  const s = newSession("made-up", "made-up");
  for (const e of [{ k: "p", o: "human", ts: at(0), t: "Go" }, { k: "u", n: "shell", id: "c1" }]) apply(s, e);
  const { head } = ledgerTurn(s, s.turns[0], 0, true, {});
  const r = head.steps.find((x) => x.tool);
  expect(r.lk).toBe("running");
  const say = (read) => [field(detailOf(r, read), "Took"), field(detailOf(r, read), "Result"), detailOf(r, read).kind, rowsOf(callTiming(head, r, read))];
  const running = ["still running", "Running, no result yet", "running", { Turn: "1", Result: "Running, no result yet" }];
  expect(say(null)).toEqual(running);
  expect(say(callRead({ st: "wait", input: "ls" })).slice(1)).toEqual(running.slice(1));
  expect(say({ failed: true, good: false, ms: 3000 })).toEqual(["3s", "failed", "failed", { Turn: "1", Took: "3.0s", Result: "failed" }]);
  expect(say({ failed: false, good: true, ms: 3000 })).toEqual(["3s", "ok", "tool", { Turn: "1", Took: "3.0s", Result: "ok" }]);
});

test("while the call is being read its outcome is blank, and 'not recorded' is said only once the read says nothing", () => {
  const { calls } = built();
  expect([resultText(calls[0], callRead({ st: "wait" })), field(detailOf(calls[0], callRead({ st: "wait" })), "Took")]).toEqual(["", ""]);
  expect([callRead({ st: "err" }), resultText(calls[0], callRead({ st: "err" }))]).toEqual([null, "not recorded"]);
});

test("in the pane: a failed call's detail says failed on its heading and its Timing tab once it is read, as the Chat does", async () => {
  const { v, cx, s } = await scripted(EVENTS);
  s.file = "/made/up/opencode.db#ses_madeup1";
  Object.assign(v, { debug: false, width: 900, paneW: 900, rootH: 720, tlistH: 526 });
  v.enterTraj();
  Object.assign(v, { trajPane: true, trajDock: "right", tdetail: true, dtab: "timing" });
  frame(v, cx);
  const row = v.ledgerRows().find((r) => r.tool);
  v.tsel = row.key;
  frame(v, cx);
  const words = () => frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  const detail = (w) => w.slice(w.lastIndexOf("This call"));
  const put = (e) => v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
  put({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: "1 fail", lines: 1, err: true, good: false, ms: 3000 });
  let w = words();
  expect(detail(w).slice(0, 7)).toEqual(["This call", "Turn", "1", "Took", "3.0s", "Result", "failed"]);
  expect(w.slice(0, w.lastIndexOf("This call"))).toContain("Failed");
  // Read again with another outcome: the tab follows.
  put({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: "12 pass", lines: 1, err: false, good: true, ms: 4000 });
  w = words();
  expect(detail(w).slice(0, 7)).toEqual(["This call", "Turn", "1", "Took", "4.0s", "Result", "ok"]);
});
