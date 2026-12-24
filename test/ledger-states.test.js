// bun test: two states the Inspector's first build left open (core/ledger.js ledgerTurn,
// ledger.js detailOf). A foreground subagent that got no result and no state, in a turn that is
// not running, says "no result"; and the last turn read so far of a session still being read
// leaves its "Calls" line blank until its calls are read. Made-up turns only.
import { test, expect } from "bun:test";
import { detailOf, ledgerTurn, rowTimes } from "../mods/agent-threads/ledger.js";
import { fmtTime } from "../mods/agent-threads/core/turns.js";

const T0 = Date.parse("2026-11-01T09:00:00Z");
// A turn in the reader's shape: steps are [text] or [calls], each call [name, input, at, rt].
function turn(n, steps, o = {}) {
  const out = [];
  for (const st of steps) {
    if (typeof st === "string") { out.push({ k: "text", t: st, at: T0 + 1000 }); continue; }
    out.push({
      k: "group", calls: st.map((c) => c[0]), count: st.length, ids: st.map((_, i) => `call_${n}_${out.length}_${i}`),
      info: st.map(([, input, at, rt]) => ({ in: input, at: at == null ? null : T0 + at, rt: rt == null ? null : T0 + rt, f: null })),
      ...(o.agent ? { agent: true } : {}),
    });
  }
  return {
    n, prompt: `Prompt ${n}`, ts: T0, endTs: o.end === undefined ? T0 + 60000 : o.end, done: o.done ?? true,
    after: o.reply === null ? [] : [o.reply ?? "Done."], afterAt: T0 + 55000, steps: out, usage: { m: { i: 100, o: 50, cr: 0, cc: 0 } },
    ...(o.interrupted ? { interrupted: true } : {}),
  };
}
const rowsOf = (...a) => { const o = ledgerTurn(...a); return [o.head, ...o.steps]; };
const fields = (r) => Object.fromEntries(detailOf(r).fields);

// A turn whose one foreground subagent began 2 s in and never returned; the reader kept no
// record of its run (no state, no tokens, no time).
const killed = () => turn(21, [[["Agent", "Audit the cart tests", 2000, null]]], { done: false, end: null, reply: null, agent: true });
const NONE = { agents: new Map(), agentIds: new Map() };

test("A foreground subagent killed while it ran says no result in a pane where the agent is gone", () => {
  const sub = rowsOf(NONE, killed(), 0, false, { ends: true }).find((r) => r.tool === "Agent");
  expect(sub).toMatchObject({ lk: "subagent", status: "no result", noResult: true, open: true, failed: false, lastAt: T0 + 2000 });
  expect(sub.sub.state).toBeNull();
  // Its row has no duration, and its detail says so once, with the last activity.
  expect(rowTimes(sub).dur).toBe("");
  const f = fields(sub);
  expect([f.Result, f["Last activity"], f.Took]).toEqual(["No result", fmtTime(T0 + 2000), undefined]);
  // A turn marked interrupted says that too.
  const cut = rowsOf(NONE, { ...killed(), interrupted: true, endTs: T0 + 40000 }, 0, false, { ends: true }).find((r) => r.tool === "Agent");
  expect(fields(cut).Result).toBe("No result: the turn was interrupted");
});

test("The same subagent in a running turn, or one still being read, claims nothing", () => {
  const live = rowsOf(NONE, killed(), 0, true, { ends: true }).find((r) => r.tool === "Agent");
  expect(live).toMatchObject({ lk: "subagent", status: null, open: true });
  expect(live.noResult).toBeUndefined();
  const reading = rowsOf(NONE, killed(), 0, false, { ends: true, reading: true }).find((r) => r.tool === "Agent");
  expect(reading.status).toBeNull();
  expect([reading.noResult, reading.open]).toEqual([undefined, undefined]);
});

test("A subagent that returned, one with a recorded state, and an agent that writes no result times are as they were", () => {
  // Returned with a state: completed, not no result.
  const done = turn(22, [[["Agent", "Audit the cart tests", 2000, 50000]]], { agent: true });
  const s = { agents: new Map([[done.steps[0].ids[0], { st: "completed", tok: 41000, ms: 48000 }]]), agentIds: new Map() };
  expect(rowsOf(s, done, 0, false, { ends: true }).find((r) => r.tool === "Agent")).toMatchObject({ status: null, sub: { state: "completed", tokens: 41000 }, dur: 48000 });
  // A recorded state that is no end (killed by the person): its own words, not no result.
  const t = killed();
  const k = { agents: new Map([[t.steps[0].ids[0], { st: "killed", tok: null, ms: null }]]), agentIds: new Map() };
  const stopped = rowsOf(k, t, 0, false, { ends: true }).find((r) => r.tool === "Agent");
  expect([stopped.status, stopped.sub.state, stopped.noResult]).toEqual([null, "killed", undefined]);
  // An agent that writes no result times: a call with no end is an ordinary row there.
  const plain = rowsOf(NONE, killed(), 0, false, { ends: false }).find((r) => r.tool === "Agent");
  expect([plain.status, plain.noResult, plain.open]).toEqual([null, undefined, undefined]);
});

test("The last turn read so far leaves its Calls line blank until its calls are read", () => {
  // Read up to the prompt: no call of the turn has been read yet.
  const t = turn(30, [], { done: false, end: null, reply: null });
  const head = rowsOf(NONE, t, 0, false, { reading: true })[0];
  expect(head).toMatchObject({ reading: true, calls: 0 });
  expect(fields(head).Calls).toBe("");
  // With a call read, it counts it.
  const one = turn(31, [[["Read", "notes.md", 2000, 2500]]], { done: false, end: null, reply: null });
  expect(fields(rowsOf(NONE, one, 0, false, { reading: true })[0]).Calls).toBe("1");
});

test("A turn read to its end with no call still says none", () => {
  const t = turn(32, []);
  const head = rowsOf(NONE, t, 0, false, { reading: true })[0];
  expect(head.reading).toBe(false);
  expect(fields(head).Calls).toBe("none");
  expect(fields(rowsOf(NONE, t, 0)[0]).Calls).toBe("none");
});
