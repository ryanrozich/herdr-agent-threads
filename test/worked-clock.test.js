// bun test: the Inspector's status line counts the time worked with the clock while a turn runs,
// so it agrees with the turn's own "Working for" line through a long call with no event
// (core/ledger.js workedAt, ledger.js ledgerStatus, and the line as drawn under a held clock).
// Made-up turns only.
import { test, expect } from "bun:test";
import { frame, H, scripted, setup } from "./render-harness.js";
import { ledgerStatus, workedAt } from "../mods/agent-threads/ledger.js";
import * as core from "../mods/agent-threads/core/ledger.js";

setup();

const T0 = Date.UTC(2026, 10, 1, 9, 0);
const MIN = 60000;
// Two ended turns of 2 and 3 minutes, then a third that began at T0 with its newest event
// 16 seconds in.
const done = (n, total) => ({ kind: "trh", key: `0:${n}`, calls: 0, cnt: {}, total, span: total, going: false, t0: T0 - 60 * MIN * (3 - n) });
const live = (span = 16000, going = true) => ({ kind: "trh", key: "0:3", calls: 1, cnt: {}, total: null, span, going, t0: T0 });
const totals = (...heads) => core.ledgerTotals(heads);

test("The time worked counts a running turn to now, not to its newest event", () => {
  const t = totals(done(1, 2 * MIN), done(2, 3 * MIN), live());
  expect(t.worked).toBe(5 * MIN + 16000);
  // No clock given, or no running turn: the events' own figure.
  expect([workedAt(t, true), workedAt(t, false, T0 + 90000), workedAt(t, true, Number.NaN)]).toEqual([t.worked, t.worked, t.worked]);
  // 16 s in, and a minute later with no new event.
  expect(workedAt(t, true, T0 + 16000)).toBe(5 * MIN + 16000);
  expect(workedAt(t, true, T0 + 76000)).toBe(5 * MIN + 76000);
  // The pane's function is the data layer's.
  expect(workedAt).toBe(core.workedAt);
});

test("A clock behind the session's never takes time the events recorded", () => {
  const t = totals(done(1, 2 * MIN), live(40000));
  expect(workedAt(t, true, T0 + 5000)).toBe(2 * MIN + 40000);
  expect(workedAt(t, true, T0 - 3 * MIN)).toBe(2 * MIN + 40000);
});

test("An ended newest turn, a turn with no start and a session with no turn keep the events' figure", () => {
  const ended = totals(done(1, 2 * MIN), live(16000, false));
  expect(workedAt(ended, true, T0 + 10 * MIN)).toBe(ended.worked);
  const noStart = totals({ ...live(), t0: null, span: null });
  expect(workedAt(noStart, true, T0 + 10 * MIN)).toBe(0);
  expect(workedAt(core.newTotals(), true, T0)).toBe(0);
});

test("The status line's worked time moves with the clock while a turn runs, and says so far", () => {
  const t = totals(done(1, 2 * MIN), done(2, 3 * MIN), live());
  const text = (now, going = true) => ledgerStatus(t, 800, going, now).at(-1).text;
  expect(text(T0 + 16000)).toBe("5m 16s worked so far");
  expect(text(T0 + 76000)).toBe("6m 16s worked so far");
  expect(text(null)).toBe("5m 16s worked so far");
  // A session whose only turn has just begun, with no step timed yet, shows the clock's time.
  const fresh = totals(live(0));
  expect(ledgerStatus(fresh, 800, true).some((g) => g.key === "worked")).toBe(false);
  expect(ledgerStatus(fresh, 800, true, T0 + 9000).at(-1).text).toBe("9s worked so far");
});

test("When the turn ends the line drops so far and keeps the newest event's time", () => {
  const t = totals(done(1, 2 * MIN), { ...live(16000, false), total: 16000 });
  expect(ledgerStatus(t, 800, false, T0 + 10 * MIN).at(-1).text).toBe("2m 16s worked");
});

// The line as drawn, under a held clock: a session whose one turn runs a long call.
test("The Inspector's foot counts on by a minute when no event arrives for a minute", async () => {
  const at = (s) => new Date(T0 + s * 1000).toISOString();
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Run the soak test", ts: at(0) }, { k: "t", t: "Starting it." }, { k: "u", n: "Bash", id: "toolu_1", in: "bun run soak", ts: at(16) }]);
  v.debug = false;
  v.width = 800;
  v.paneW = 800;
  v.res = { ...v.res, kind: "found", guess: false, ended: null };
  v.status = () => "working";
  v.enterTraj();
  v.rootH = 720;
  // The foot's own element calls in a whole frame of the pane, and the words among them.
  let foot = null;
  const draw = v.ledgerFoot;
  v.ledgerFoot = function (...a) {
    const from = H.rec?.length ?? 0;
    const out = draw.apply(this, a);
    if (H.rec) foot = H.rec.slice(from);
    return out;
  };
  const real = Date.now;
  const shown = (now) => {
    foot = null;
    Date.now = () => now;
    try { frame(v, cx); } finally { Date.now = real; }
    return foot?.filter((e) => e[0] === "child" && typeof e[1] === "string" && e[1].includes("worked")).map((e) => e[1]) ?? null;
  };
  try {
    expect(v.ledger().going).toBe(true);
    expect(shown(T0 + 16000)).toEqual(["16s worked so far"]);
    // A minute on, the session unchanged.
    expect(shown(T0 + 76000)).toEqual(["1m 16s worked so far"]);
    // It agrees with the turn's own clock, which counts from the turn's start.
    expect(v.ledger().totals.heads.at(-1).t0).toBe(T0);
  } finally { Date.now = real; }
});
