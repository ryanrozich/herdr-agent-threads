// bun test: listing the Inspector's rows with no filter set walks no row (core/ledger.js
// filterRows): the count of steps is worked out only when something reads it. Made-up rows only.
import { test, expect } from "bun:test";
import { ALL_ROWS, filterRows, toggleFilter } from "../mods/agent-threads/core/ledger.js";
import { scripted, setup } from "./render-harness.js";

setup();

const rows = (turns) => Array.from({ length: turns }, (_, t) => [
  { kind: "trh", key: `h${t}` },
  { kind: "tr", key: `u${t}`, lk: "you" },
  { kind: "tr", key: `c${t}`, lk: "tool", failed: t % 3 === 0 },
  { kind: "tr", key: `r${t}`, lk: "reply" },
]).flat();
// Rows that count each read of one of them, by index or by a walk.
function counted(list) {
  let reads = 0;
  const p = new Proxy(list, { get(o, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads++; return Reflect.get(o, k, r); } });
  return { p, reads: () => reads };
}

test("with no filter set the rows are listed with no pass over them", () => {
  const { p, reads } = counted(rows(5600));
  const out = filterRows(p, ALL_ROWS);
  expect(out.rows).toBe(p);
  expect(reads()).toBe(0);
  // Null and a filter with every lane on are no filter too.
  expect(filterRows(p, null).rows).toBe(p);
  expect(filterRows(p, { ...ALL_ROWS }).rows).toBe(p);
  expect(reads()).toBe(0);
});

test("the count of steps is still there for a caller that reads it, and is right", () => {
  const list = rows(40);
  const { p, reads } = counted(list);
  const out = filterRows(p, ALL_ROWS);
  expect(out.n).toBe(120);
  expect(reads()).toBe(160);
  expect(out).toEqual({ rows: list, n: 120 });
  expect(JSON.parse(JSON.stringify(filterRows([{ kind: "tr" }, { kind: "note" }], ALL_ROWS)))).toEqual({ rows: [{ kind: "tr" }, { kind: "note" }], n: 1 });
});

test("a filter that is set lists and counts as before", () => {
  const list = rows(6);
  const failed = filterRows(list, toggleFilter(ALL_ROWS, "failed"));
  expect([failed.n, failed.rows.map((r) => r.key)]).toEqual([2, ["h0", "c0", "h3", "c3"]]);
  const user = filterRows(list, toggleFilter(ALL_ROWS, "user"));
  expect([user.n, user.rows.length]).toEqual([6, 12]);
  expect(filterRows(list, toggleFilter(ALL_ROWS, "tools")).n).toBe(12);
});

test("the pane lists a session's rows with no filter set without reading one of them", async () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
  const { v } = await scripted([{ k: "p", o: "human", t: "Fix the cart total", ts: at(0) }, { k: "u", n: "Read", id: "toolu_1", in: "src/cart/totals.ts", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: at(9) }]);
  v.enterTraj();
  const L = v.ledger();
  const { p, reads } = counted(L.rows);
  v.ledger = () => ({ ...L, rows: p });
  v.ledgerShown = null;
  v.tfilter = ALL_ROWS;
  expect(v.ledgerRows()).toBe(p);
  expect(reads()).toBe(0);
});
