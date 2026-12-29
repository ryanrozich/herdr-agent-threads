// bun test: how much a draw or a key press walks in a long session, counted (rows read, rows
// built, ticks made), not timed. Made-up sessions only.
import { test, expect, mock } from "bun:test";
import { ALL_ROWS } from "../mods/agent-threads/core/ledger.js";
import { rowNear } from "../mods/agent-threads/ledger.js";
import { el, keyEv, scripted, settleRows, setup } from "./render-harness.js";

setup();

// The list without the harness's own pass over every row (it checks each key and height):
// Herdr asks for the rows in view only. Here they are the last ones, or those at view.at.
const kit = await import("gpui-base");
const view = { at: null };
mock.module("gpui-base", () => ({ ...kit, v_virtual_list: (_id, n, _sizes, _key, drawRows) => {
  const end = Math.min(n, view.at == null ? n : view.at + 20);
  if (n) drawRows({ start: Math.max(0, end - 20), end });
  return el;
} }));

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnsOf = (n) => Array.from({ length: n }, (_, i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}${i % 10 === 4 ? " walrus" : ""}` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}` },
  { k: "d", ts: ts(i), ms: 1000 },
]).flat();

// ---- the Inspector's selected row ----

// An Inspector over n turns, with every read of one of its rows counted.
async function inspector(n) {
  const { v, cx, s } = await scripted(turnsOf(n));
  Object.assign(v, { width: 700, paneW: 700, rootH: 900, tlistH: 480 });
  v.enterTraj();
  const calm = () => { for (let k = 0; k < 40; k++) { v.render(cx); cx.flush(120, 1); } };
  calm();
  let reads = 0;
  const seen = new WeakMap();
  const ledgerRows = v.ledgerRows;
  v.ledgerRows = function () {
    const rows = ledgerRows.call(this);
    if (!seen.has(rows)) seen.set(rows, new Proxy(rows, { get(o, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads++; return Reflect.get(o, k, r); } }));
    return seen.get(rows);
  };
  const count = (f) => { reads = 0; f(); return reads; };
  return { v, cx, s, calm, count };
}

test("the Inspector finds its selected row next to where it was: a draw or an arrow key reads a screen of rows, not the session", async () => {
  const { v, cx, calm, count } = await inspector(400);
  v.key(keyEv("end"), cx);
  calm();
  const rows = v.ledgerRows().length;
  expect(rows).toBeGreaterThan(1500);
  const draw = () => v.render(cx);
  expect(count(draw)).toBeLessThan(200);
  for (const key of ["up", "up", "down", "up"]) {
    const was = v.tsel;
    expect(count(() => { v.key(keyEv(key), cx); draw(); })).toBeLessThan(300);
    expect(v.tsel).not.toBe(was);
  }
  // In the middle of the list as at its end: a far move is one search, and then it is near.
  v.tsel = v.ledgerRows()[Math.floor(rows / 2)].key;
  draw();
  expect(count(() => { v.key(keyEv("up"), cx); draw(); })).toBeLessThan(300);
}, 60000);

test("the row the Inspector finds is the one a search from the top finds: after steps, jumps, a filter that hides it and a shorter list", async () => {
  const { v, cx, calm } = await inspector(60);
  // The rule itself, with no memory of the last place.
  const plain = (shown) => {
    const at = (k) => (k ? shown.findIndex((r) => r.key === k) : -1);
    let i = at(v.tsel);
    if (i < 0) i = at(v.turnOfRow(v.tsel));
    if (i < 0) i = shown.findLastIndex((r) => r.kind === "trh");
    return i;
  };
  const right = () => { const shown = v.ledgerRows(); const i = v.ledgerSel(shown); expect([v.tsel, i]).toEqual([v.tsel, plain(shown)]); return shown[i]; };
  let seed = 11;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let k = 0; k < 80; k++) {
    if (rnd(4) === 0) v.tsel = v.ledger().rows[rnd(v.ledger().rows.length)].key;
    else v.key(keyEv(["up", "down", "home", "end"][rnd(4)]), cx);
    v.render(cx);
    right();
  }
  // A call's row, with the calls filtered out: its turn's heading, and itself when they are back.
  const call = v.ledger().rows.find((r) => r.tool && r.turn.n === 30);
  v.tsel = call.key;
  expect(right().key).toBe(call.key);
  v.tfilter = { ...ALL_ROWS, tools: false };
  expect(v.ledgerRows().some((r) => r.key === call.key)).toBe(false);
  expect(right().key).toBe("0:30");
  v.tfilter = { ...ALL_ROWS };
  expect(right().key).toBe(call.key);
  // Fewer rows than the place it was at: found, and a row that went gives the newest heading.
  v.key(keyEv("end"), cx);
  v.render(cx);
  v.sessions[0].turns.length = 10;
  v.sessions[0].version++;
  calm();
  expect(right().key).toBe("0:10");
  v.tsel = "0:3";
  expect(right().key).toBe("0:3");
  v.tsel = null;
  expect(right().key).toBe("0:10");
  // From any place in the list, past its end too, and in one with no rows.
  const list = [{ key: "a" }, { key: "b" }, { key: "c" }];
  for (const at of [undefined, 0, 1, 2, 9]) expect(["a", "b", "c", "d", null].map((k) => rowNear(list, k, at))).toEqual([0, 1, 2, -1, -1]);
  expect(rowNear([], "a", 4)).toBe(-1);
}, 60000);

// ---- the rail's ticks and the pins ----

test("moving the selection makes no rail tick again; a pin put on or taken off does", async () => {
  const { v, cx } = await scripted(turnsOf(60));
  Object.assign(v, { width: 600, paneW: 628, rootH: 900, listH: 800, pinsRead: true });
  settleRows(v, cx);
  const all = () => { v.railTicks(); return v.railMemo.all; };
  const pinned = () => all().filter((x) => x.pinned).map((x) => x.key);
  v.sel = "0:50";
  settleRows(v, cx);
  // With no pin, and then with one.
  for (const pins of [[], ["0:58"]]) {
    for (const k of pins) { v.sel = k; const was = all(); v.action("pin", cx); expect(all() === was).toBe(false); }
    const was = all();
    for (const key of ["k", "k", "j", "k"]) {
      const sel = v.sel;
      v.key(keyEv(key), cx);
      settleRows(v, cx);
      expect(v.sel).not.toBe(sel);
      expect(all() === was).toBe(true);
      // The selection is on its own tick all the same.
      expect(v.railTicks().ticks.filter((x) => x.sel).map((x) => x.key)).toEqual([v.sel]);
    }
    expect(pinned()).toEqual(pins);
  }
  // One pin for another: as many pins, on other turns.
  const one = v.pinTurns;
  v.sel = "0:58";
  v.action("pin", cx);
  v.sel = "0:55";
  v.action("pin", cx);
  expect(pinned()).toEqual(["0:55"]);
  expect(v.pinTurns === one).toBe(false);
  v.action("pin", cx);
  expect(pinned()).toEqual([]);
}, 60000);
