// The Inspector's timeline of a Cursor session: the agent writes no end of a turn, and a prompt's
// time not always, so a turn's length is only what the pane saw. It has none there, and is as wide
// as the turns nobody watched. Its heading in the list still says how long it took. Made-up
// sessions only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { headParts, ledgerBuild } from "../mods/agent-threads/ledger.js";
import { timelineModel } from "../mods/agent-threads/timeline.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const T = Date.UTC(2026, 10, 5, 18, 43);
// The headings of a session. turns: { at: when the pane saw the prompt, ts: the time the agent
// wrote, took: ms to its end, or null for the turn still running }. As their readers have it:
// Cursor's gives a prompt its time and an end none, Claude Code's gives both.
function heads(harness, turns) {
  const s = newSession(harness, "/w/chat.jsonl");
  if (harness === "cursor") s.clock = {};
  turns.forEach(({ at = null, ts = null, took = 4000 }, i) => {
    apply(s, { k: "p", o: "human", t: `Count shelf ${i}`, ...(ts != null ? { ts: new Date(ts).toISOString() } : {}), ...(at != null ? { at } : {}) });
    const end = harness !== "cursor" && ts != null && took != null ? { ts: new Date(ts + took).toISOString() } : {};
    apply(s, { k: "t", t: `Shelf ${i} has 12 boxes.`, ...end });
    if (took != null) apply(s, { k: "d", ...(at != null ? { at: at + took } : {}), ...end });
  });
  const hs = ledgerBuild([s]).totals.heads;
  return turns.at(-1).took === null ? [...hs.slice(0, -1), { ...hs.at(-1), going: true }] : hs;
}
const at = (hs, now = T + 600000, prev = null) => timelineModel(prev, hs, 840, "clock", now);
const widths = (M) => M.geo.turns.map((t) => Math.round(t.w * 1000) / 1000);

test("a turn only first seen is as wide as the others, with no seconds on it, and the list still says 4s", () => {
  const hs = heads("cursor", [{}, {}, {}, {}, { at: T }, {}, {}]);
  const M = at(hs);
  expect(new Set(widths(M)).size).toBe(1);
  expect([M.L.ticks, M.L.labels.map((l) => l.total ?? null)]).toEqual([[], Array(7).fill(null)]);
  expect(hs.map((h) => headParts(h).total)).toEqual(["no times", "no times", "no times", "no times", "4s", "no times", "no times"]);
});

test("where every turn was seen, none is wider for having taken longer", () => {
  expect(new Set(widths(at(heads("cursor", [{ at: T, took: 2000 }, { at: T + 60000, took: 50000 }, { at: T + 200000, took: 9000 }])))).size).toBe(1);
});

test("a running turn only first seen takes no room of its own, and nothing moves while it runs or as it ends", () => {
  const before = [{}, {}, { at: T, took: 4000 }];
  const hs = heads("cursor", [...before, { at: T + 60000, took: null }]);
  expect([hs[3].t0, hs[3].seen]).toEqual([T + 60000, true]);
  const M = at(hs, T + 61000);
  expect([M.geo.live, M.geo.room, M.grow, new Set(widths(M)).size]).toEqual([-1, 0, [], 1]);
  expect(M.L.labels.at(-1).total).toBe("running");
  const later = at(hs, T + 900000, M);
  expect(later.geo).toBe(M.geo);
  expect(widths(at(heads("cursor", [...before, { at: T + 60000, took: 840000 }]), T + 900000, later))).toEqual(widths(M));
});

test("the same where the prompts carry their own time: only the end is what the pane saw", () => {
  const MIN = 60000;
  const old = [{ ts: T }, { ts: T + MIN }, { ts: T + 2 * MIN }, { ts: T + 3 * MIN }];
  const seen = { ts: T + 5 * MIN, at: T + 5 * MIN + 20000 };
  const ended = heads("cursor", [...old, seen]);
  expect(headParts(ended.at(-1)).total).toBe("4s");
  const M = at(ended);
  expect([new Set(widths(M)).size, M.L.ticks]).toEqual([1, []]);
  // Running, whether the pane saw its prompt come or was opened after it.
  for (const last of [{ ...seen, took: null }, { ts: seen.ts, took: null }]) {
    const R = at(heads("cursor", [...old, last]), T + 9 * MIN);
    expect([R.geo.live, R.grow, new Set(widths(R)).size]).toEqual([-1, [], 1]);
  }
});

test("a turn whose end the agent wrote is as wide as it took", () => {
  const M = at(heads("claude", [{ ts: T, took: 4000 }, { ts: T + 60000, took: 40000 }]));
  const [a, b] = widths(M);
  expect([b > 5 * a, M.L.ticks.length > 0, M.L.labels.at(-1).total]).toEqual([true, true, "40s"]);
});
