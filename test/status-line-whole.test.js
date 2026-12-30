// bun test: the status line of a session the pane holds in part. Its tool calls, tokens and cache
// hit are of the whole session where every turn was read, and say which turns they are of where
// not, as the turns beside them are of the whole session. Made-up sessions only.
import { test, expect } from "bun:test";
import * as budget from "../mods/agent-threads/budget.js";
import { apply, newSession, sessionStats } from "../mods/agent-threads/core/turns.js";
import { statusGroups, statusWidth } from "../mods/agent-threads/ui.js";
import { fixture, frame, pane, setup } from "./render-harness.js";

setup();
const T0 = Date.UTC(2026, 10, 1, 9);
function add(s, from, to) {
  for (let i = from; i < to; i++) {
    const ts = new Date(T0 + i * 60000).toISOString();
    for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "u", id: `call${i}`, n: "Read" }, { k: "m", id: `m${i}`, m: "claude-opus-5-5", u: { i: 100 + i, o: 50, cr: 1000 * (i % 4), cc: 70 } },
      { k: "t", t: `reply ${i}` }, { k: "d", ms: 1000 }]) apply(s, { ...e, ts });
  }
  budget.measure(s);
  return s;
}
const made = (n) => Object.assign(add(newSession("made-up-status", "/made/up/status.jsonl"), 0, n), { loaded: true });
const cut = (s, keep) => { for (let i = 0; s.turns.length > keep && i < 500; i++) budget.trim(s, budget.sessionBytes(s, 1) - 1, 1); };
async function lineOf(s, w = 900) {
  const { v, cx } = await pane(fixture("--only", "1"));
  Object.assign(v, { sessions: [s], width: w, paneW: w });
  return { v, texts: () => { frame(v, cx); return v.statusGroupsShown().map((g) => g.text); } };
}

test("a session that let go of its oldest turns counts them, and goes on counting", async () => {
  const s = made(60);
  const whole = await lineOf(made(60)).then((l) => l.texts());
  expect(whole[0]).toBe("60 turns · 60 tool calls");
  const line = await lineOf(s);
  expect(line.texts()).toEqual(whole);
  cut(s, 20);
  s.version++;
  expect(line.texts()).toEqual(whole);
  add(s, 60, 75);
  s.version++;
  expect(line.texts()).toEqual(await lineOf(made(75)).then((l) => l.texts()));
}, 30000);

test("a session opened at its end says which turns its tool calls and tokens are of", async () => {
  const s = made(50);
  budget.openTail(s, 2950);
  const [turns, tokens, context] = (await lineOf(s)).texts();
  expect(turns).toBe("3,000 turns · 50 tool calls in the newest 50");
  expect(tokens).toEndWith("% cache hit in the newest 50 turns");
  expect(context).toEndWith(" context");
  // Its end alone, before the numbers are in.
  const t = Object.assign(made(5), { endTail: true });
  expect((await lineOf(t)).texts().slice(0, 2)).toEqual(["5 turns · 5 tool calls so far", expect.stringMatching(/ cache hit so far$/)]);
  // Also once the memory budget let go of some of that end.
  const u = Object.assign(made(30), { endTail: true });
  cut(u, 10);
  expect((await lineOf(u)).texts().slice(0, 2)).toEqual([expect.stringMatching(/ tool calls so far$/), expect.stringMatching(/ cache hit so far$/)]);
  const one = made(1);
  budget.openTail(one, 99);
  expect((await lineOf(one)).texts()[0]).toBe("100 turns · 1 tool call in the newest turn");
}, 30000);

test("the words are part of the line's width, and never stand without a figure they are of", () => {
  const s = { turns: 3000, hidden: 0, ...sessionStats(made(50).turns), note: " in the newest 50 turns" };
  for (let w = 900; w > 0; w -= 10) {
    const groups = statusGroups(s, w);
    if (groups.length > 1) expect(statusWidth(groups)).toBeLessThanOrEqual(w);
    for (const g of groups) expect(g.text.includes("in the newest")).toBe(/tool|token/.test(g.text));
  }
  expect(statusGroups({ ...s, note: "" }, 900).some((g) => g.text.includes("newest"))).toBe(false);
});
