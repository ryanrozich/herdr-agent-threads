// bun test: the Inspector detail's Timing tab as data (core/timing.js), with nothing else loaded
// but the reader and the Inspector's rows: where a turn's time went, its longest calls, its
// calls by tool, one call's times and wait, and what an agent whose session has no call times
// says. Made-up events only.
import { test, expect } from "bun:test";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { ledgerBuild } from "../mods/agent-threads/core/ledger.js";
import { turnTiming, callTiming, toolTime, toolCounts, tookText, clockText } from "../mods/agent-threads/core/timing.js";

const T0 = Date.UTC(2026, 10, 1, 14, 2);
const at = (s) => new Date(T0 + s * 1000).toISOString();
// The clock time s seconds into the session, in the zone the test runs in, written out here on
// its own so that the test does not ask the code what it should say.
const clock = (s) => {
  const d = new Date(T0 + s * 1000);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const session = (events) => { const s = newSession("s", "/x/s.jsonl"); for (const e of events) apply(s, e); return s; };
const call = (id, n, a, b, f = false) => [{ k: "u", n, id, in: "x", ts: at(a) }, { k: "x", id, ts: at(b), f }];
const head = (s, agent = "claude", n = 1) => ledgerBuild([s], { agent }).rows.find((r) => r.kind === "trh" && r.n === n);
const rowsOf = (b) => Object.fromEntries(b.rows.map((r) => [r.label, r.value]));
const block = (sheet, title) => sheet.blocks.find((b) => b.title === title);
const calls = (h) => h.steps.filter((r) => r.tool);

// A turn of 6m 12s: two calls that overlap (0:10 to 1:10 and 0:20 to 1:40, the second failed),
// one of 48s, and one of 50 ms.
const LONG = () => session([
  { k: "p", o: "human", t: "Go", ts: at(0) }, { k: "t", t: "Looking.", ts: at(5), id: "m1" },
  { k: "u", n: "Bash", id: "a", in: "x", ts: at(10) }, { k: "u", n: "Read", id: "b", in: "y", ts: at(20) },
  { k: "x", id: "a", ts: at(70), f: false }, { k: "x", id: "b", ts: at(100), f: true },
  ...call("c", "Bash", 200, 248), ...call("d", "Edit", 250, 250.05),
  { k: "t", t: "Done.", ts: at(370), a: 1, id: "m2" }, { k: "s", ts: at(372) }, { k: "d", ms: 372000, ts: at(372) },
]);

test("a turn's sheet has its start, end and time, split into the time in tools and the rest, with a shared stretch counted once", () => {
  const h = head(LONG());
  const sheet = turnTiming(h);
  // In tools: 0:10 to 1:40 once (90s), 48s and 0.05s. The two that overlap sum to 140s on their own.
  expect(toolTime(h.steps, h.total)).toBe(90000 + 48000 + 50);
  expect(rowsOf(sheet.blocks[0])).toEqual({ Started: clock(0), Ended: clock(372), Took: "6m 12s", "In tools": "2m 18s", "In the model": "3m 54s" });
  expect(sheet.blocks[0].note).toBe("In tools is the time some call was running, a stretch two calls share counted once. In the model is the rest of the turn.");
  expect(sheet.none).toBe(null);
});

test("a turn's sheet names its three longest calls, each with its list row's key, and its calls by tool", () => {
  const h = head(LONG());
  const sheet = turnTiming(h);
  const [bash, read, bash2] = calls(h);
  expect(block(sheet, "Longest calls").rows).toEqual([
    { label: "Read", value: "1m 20s · at 0:20 · failed", key: read.key, bad: true },
    { label: "Bash", value: "1m 00s · at 0:10", key: bash.key },
    { label: "Bash", value: "48s · at 3:20", key: bash2.key },
  ]);
  expect(block(sheet, "Calls by tool").rows).toEqual([{ label: "4 calls", value: "Bash 2, Edit 1, Read 1" }]);
  expect(toolCounts({ Read: 4, Bash: 8, Edit: 2, Zed: 0 })).toBe("Bash 8, Read 4, Edit 2");
  // One call: the block's title says so.
  const one = session([{ k: "p", o: "human", t: "Go", ts: at(0) }, ...call("a", "Bash", 1, 3), { k: "t", t: "Done.", ts: at(4), a: 1 }, { k: "d", ms: 4000, ts: at(4) }]);
  expect(turnTiming(head(one)).blocks.map((b) => b.title)).toEqual(["This turn", "Longest call", "Calls by tool"]);
});

test("a call's sheet has its turn, start, end, time, wait and result, and says where the times come from", () => {
  const h = head(LONG());
  const [bash, read, bash2, edit] = calls(h);
  const sheet = callTiming(h, bash);
  expect(sheet.blocks.length).toBe(1);
  expect(sheet.blocks[0].title).toBe("This call");
  // It waited from the text before it (0:05) to its start (0:10).
  expect(rowsOf(sheet.blocks[0])).toEqual({ Turn: "1", Started: `${clock(10)}, 0:10 into the turn`, Ended: clock(70), Took: "1m 00s", Waited: "5.0s", Result: "ok" });
  expect(sheet.blocks[0].note).toBe("The times are the session's own time stamps: when the call's line and its result's line were written.");
  // A call that started while another was running waited on nothing, and a failed one says so.
  expect(rowsOf(callTiming(h, read).blocks[0])).toMatchObject({ Waited: "none: it started while another call was running", Result: "failed", Took: "1m 20s" });
  expect(callTiming(h, read).blocks[0].rows.find((r) => r.label === "Result").bad).toBe(true);
  // After both ended: from the later end (1:40) to its start (3:20).
  expect(rowsOf(callTiming(h, bash2).blocks[0]).Waited).toBe("1m 40s");
  expect(rowsOf(callTiming(h, edit).blocks[0])).toMatchObject({ Took: "<0.1s", Waited: "2.0s" });
  // The turn's number is the one the heading has, which the pane sets past the turns it let go of.
  expect(rowsOf(callTiming({ ...h, n: 41 }, bash).blocks[0]).Turn).toBe("41");
});

test("a call with no result yet, and one the turn was interrupted before, say so and work out no end", () => {
  const going = session([{ k: "p", o: "human", t: "Go", ts: at(0) }, { k: "u", n: "Bash", id: "a", in: "x", ts: at(2) }]);
  const hg = ledgerBuild([going], { agent: "claude", going: true }).rows.find((r) => r.kind === "trh");
  const r = rowsOf(callTiming(hg, calls(hg)[0]).blocks[0]);
  expect([r.Started, r.Ended, r.Took, r.Result]).toEqual([`${clock(2)}, 0:02 into the turn`, undefined, "still running", "Running, no result yet"]);
  expect(rowsOf(turnTiming(hg).blocks[0]).Ended).toBe("still running");
  const cut = session([{ k: "p", o: "human", t: "Go", ts: at(0) }, { k: "u", n: "Bash", id: "a", in: "x", ts: at(2) }, { k: "d", ms: 5000, ts: at(5), i: 1 }, { k: "p", o: "human", t: "Next", ts: at(9) }]);
  const hc = head(cut);
  const c = rowsOf(callTiming(hc, calls(hc)[0]).blocks[0]);
  expect([c.Ended, c.Took, c.Result]).toEqual([undefined, undefined, hc.interrupted ? "No result: the turn was interrupted" : "No result"]);
});

test("an agent whose session has no time for its calls says so, on the turn and on the call, and shows no made-up time", () => {
  // Pi and Antigravity: a call's line has no time of its own.
  const s = session([{ k: "p", o: "human", t: "Go" }, { k: "u", n: "bash", id: "c1" }, { k: "x", id: "c1", f: false }, { k: "t", t: "Done.", id: "e1" }, { k: "d", ms: 0 }]);
  const h = head(s, "pi");
  const turn = turnTiming(h);
  expect(turn.blocks.map((b) => b.title)).toEqual(["This turn", "Calls by tool"]);
  expect(rowsOf(turn.blocks[0])).toEqual({ Started: "not recorded" });
  expect(turn.blocks[0].note).toBe("This agent's session records no time for its calls");
  const one = callTiming(h, calls(h)[0]);
  expect(rowsOf(one.blocks[0])).toEqual({ Turn: "1", Result: "ok" });
  expect(one.blocks[0].note).toBe("This agent's session records no time for its calls");
  // A turn with no calls at all has no such line.
  const none = session([{ k: "p", o: "human", t: "Hi", ts: at(0) }, { k: "t", t: "Hello.", ts: at(2), a: 1 }, { k: "d", ms: 2000, ts: at(2) }]);
  expect(turnTiming(head(none))).toEqual({ blocks: [{ title: "This turn", rows: [{ label: "Started", value: clock(0) }, { label: "Ended", value: clock(2) }, { label: "Took", value: "2.0s" }], note: null }], none: null });
});

test("times are written to a tenth under ten seconds, whole seconds after, and a clock time has its seconds", () => {
  expect([0, 99, 100, 4240, 9949, 9950, 42400, 372000, 3840000].map(tookText)).toEqual(["<0.1s", "<0.1s", "0.1s", "4.2s", "9.9s", "10s", "42s", "6m 12s", "1h 04m"]);
  expect([tookText(-1), tookText(Number.NaN), clockText(null)]).toEqual(["", "", ""]);
  expect(clockText(T0 + 11000)).toBe(clock(11));
  expect(turnTiming(null)).toEqual({ blocks: [], none: "Nothing recorded" });
  expect(callTiming(null, null)).toEqual({ blocks: [], none: "Nothing recorded" });
});
