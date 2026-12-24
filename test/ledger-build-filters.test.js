// bun test: a filter turned on, and an arrow held, while a long session's rows are still being
// built reach every turn once the build is done: neither stops at the oldest turn built so far.
// Made-up sessions only.
import { test, expect } from "bun:test";
import { apply } from "../mods/agent-threads/core/turns.js";
import { ALL_ROWS, toggleFilter } from "../mods/agent-threads/ledger.js";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
// Turn i: a prompt, a call (failed in every third turn), a reply.
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "x", id: `toolu_${i}`, ts: ts(i), f: i % 3 === 0 },
  { k: "t", ts: ts(i), t: `reply ${i + 1}` },
  { k: "d", ts: ts(i), ms: 1000 },
];
const TURNS = 2000;
// A session of 2,000 turns in the Inspector, one turn built a draw, two draws in.
async function building() {
  const { v, cx, s } = await scripted([]);
  for (let i = 0; i < TURNS; i++) for (const e of turnOf(i)) apply(s, e);
  s.loaded = true;
  cx.timers = [];
  v.debug = false;
  v.width = 700;
  v.paneW = 700;
  v.sel = null;
  v.enterTraj();
  v.tsel = null;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  frame(v, cx);
  cx.flush(20, 1);
  frame(v, cx);
  expect(Boolean(v.ledgerJob)).toBe(true);
  expect(v.ledgerRows().filter((r) => r.kind === "trh").length).toBeLessThan(10);
  const done = () => {
    v.buildMax = () => 1e9;
    for (let k = 0; k < 50 && (v.ledgerJob || !v.ledgerMemo); k++) { frame(v, cx); cx.flush(20, 1); }
    frame(v, cx);
    expect(v.ledgerJob).toBeNull();
  };
  return { v, cx, s, done };
}
const heads = (v) => v.ledgerRows().filter((r) => r.kind === "trh").length;

test("Failed only, turned on while the rows are built, lists every failed call once they are", async () => {
  const { v, cx, done } = await building();
  v.tfilter = toggleFilter(ALL_ROWS, "failed");
  frame(v, cx);
  // So far it lists the failed calls of the turns built so far.
  expect(heads(v)).toBeLessThan(10);
  done();
  const rows = v.ledgerRows();
  expect(rows.filter((r) => r.kind === "tr").length).toBe(Math.ceil(TURNS / 3));
  expect(rows.filter((r) => r.kind === "tr").every((r) => r.failed === true)).toBe(true);
  expect(rows.find((r) => r.kind === "trh").n).toBe(1);
}, 60000);

test("The arrow that stopped at the oldest row built so far goes on past it once the rows are built", async () => {
  const { v, cx, done } = await building();
  // Up from the newest row to the top of what is built: the arrow stops there.
  for (let k = 0; k < 60; k++) v.ledgerAction("lprev", cx);
  const top = v.ledgerRows()[0];
  expect(v.tsel).toBe(top.key);
  v.ledgerAction("lprev", cx);
  expect(v.tsel).toBe(top.key);
  done();
  // The same row is still selected, and the arrow now goes to the turn before it.
  expect(v.tsel).toBe(top.key);
  const rows = v.ledgerRows();
  const at = rows.findIndex((r) => r.key === top.key);
  expect(at).toBeGreaterThan(1000);
  v.ledgerAction("lprev", cx);
  expect(v.tsel).toBe(rows[at - 1].key);
  // Home, which did nothing while the rows were built, reaches the first turn.
  v.ledgerAction("lfirst", cx);
  expect([v.tsel, v.ledgerRows()[0].kind, v.ledgerRows()[0].n]).toEqual([v.ledgerRows()[0].key, "trh", 1]);
}, 60000);

test("Home, End and the failed-call keys do nothing while the rows are built", async () => {
  const { v, cx } = await building();
  for (const k of ["lfirst", "llast", "lfail", "lfailBack", "luser", "luserBack"]) expect([k, v.ledgerAction(k, cx)]).toEqual([k, false]);
}, 60000);

// A long session's rows are listed on every draw, so with no filter set the list is the rows
// themselves, with no pass over them.
test("the pane lists a session's rows with no filter set without reading one of them", async () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
  const { v } = await scripted([{ k: "p", o: "human", t: "Fix the cart total", ts: at(0) }, { k: "u", n: "Read", id: "toolu_1", in: "src/cart/totals.ts", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: at(9) }]);
  v.enterTraj();
  const L = v.ledger();
  // Rows that count each read of one of them, by index or by a walk.
  let reads = 0;
  const p = new Proxy(L.rows, { get(o, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads++; return Reflect.get(o, k, r); } });
  v.ledger = () => ({ ...L, rows: p });
  v.ledgerShown = null;
  v.tfilter = ALL_ROWS;
  expect(v.ledgerRows()).toBe(p);
  expect(reads).toBe(0);
});
