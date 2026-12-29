// bun test: how much a draw or a key press walks in a long session, counted (rows read, rows
// built, ticks made), not timed. Made-up sessions only.
import { test, expect, mock } from "bun:test";
import { ALL_ROWS } from "../mods/agent-threads/core/ledger.js";
import { rowNear } from "../mods/agent-threads/ledger.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, waitFor } from "./endwin-harness.js";
import { el, fakeMachine, keyEv, scripted, settleRows, setup } from "./render-harness.js";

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

// ---- opening a turn while a search is on ----

// The rows as drawn, with their heights. The line that counts hidden turns has its place in its
// key, which a splice leaves as it was: compared by what it says.
const rowsOf = (v) => v.baseRows.map((r, i) => [r.kind, r.kind === "hidden" ? r.n : r.key, r.turnKey ?? null, r.fold ?? null, v.baseSizes[i]]);
const railOf = (v) => v.railTurns.map((x) => [x.key, x.miss, x.live]);
const agree = (v) => v.baseRows.length === v.baseSizes.length && v.baseIndex.size === v.baseRows.length && v.baseRows.every((r, i) => v.baseIndex.get(r.key) === i);
// Every row built again from nothing.
function rebuilt(v, cx) { v.rowsKey = null; v.rowBuild = null; settleRows(v, cx); return rowsOf(v); }
// What f builds: builds of every row, and closed turns' rows made.
function building(v, f) {
  const n = { full: 0, turns: 0 };
  const { buildRows, turnRows } = v;
  v.buildRows = function (...a) { n.full++; return buildRows.apply(this, a); };
  v.turnRows = function (...a) { n.turns++; return turnRows.apply(this, a); };
  try { f(); } finally { delete v.buildRows; delete v.turnRows; }
  return n;
}
const chat = (v) => Object.assign(v, { width: 600, paneW: 628, rootH: 900, listH: 800 });

test("with a search on, opening or closing a turn builds that turn's rows and no other's, and the list is what a build of every row gives", async () => {
  const { v, cx } = await scripted(turnsOf(100));
  chat(v);
  settleRows(v, cx);
  // Ten matches with hidden turns between them, then every turn a match.
  for (const [q, n] of [["walrus", 10], ["prompt", 100]]) {
    v.setQuery(q, cx);
    settleRows(v, cx);
    const closed = rowsOf(v);
    expect(v.matchKeys().length).toBe(n);
    // A turn with matches on both sides of it, then the oldest match and the newest.
    for (const key of ["0:55", "0:5", "0:95"]) {
      const at = v.baseIndex.get(key);
      const open = building(v, () => { v.sel = key; v.toggle(key, cx); settleRows(v, cx); });
      expect([q, key, open]).toEqual([q, key, { full: 0, turns: 1 }]);
      expect(v.baseRows.filter((r) => r.turn?.n === Number(key.slice(2))).length).toBeGreaterThan(1);
      expect(agree(v)).toBe(true);
      const got = [rowsOf(v), railOf(v)];
      expect(got).toEqual([rebuilt(v, cx), railOf(v)]);
      const shut = building(v, () => { v.toggle(key, cx); settleRows(v, cx); });
      expect([q, key, shut]).toEqual([q, key, { full: 0, turns: 1 }]);
      expect([v.baseIndex.get(key), agree(v)]).toEqual([at, true]);
      expect(rowsOf(v)).toEqual(closed);
    }
  }
  // Another text, and none, are still builds of every row that is shown.
  expect(building(v, () => { v.setQuery("walrus", cx); settleRows(v, cx); }).full).toBeGreaterThan(0);
  expect(v.matchKeys().length).toBe(10);
}, 60000);

test("a row made for a search is not kept for the list without it: an agent's message is folded again when the search closes", async () => {
  const { v, cx, s } = await scripted(turnsOf(20));
  s.turns[8].agent = true;
  s.version++;
  chat(v);
  settleRows(v, cx);
  const was = rowsOf(v);
  expect(v.baseRows.find((r) => r.kind === "turn" && r.key === "0:9").fold).toBe("folded");
  v.setQuery("prompt", cx);
  settleRows(v, cx);
  expect(v.baseRows.find((r) => r.kind === "turn" && r.key === "0:9").fold ?? null).toBe(null);
  for (let k = 0; k < 2; k++) { v.toggle("0:9", cx); settleRows(v, cx); }
  v.setQuery("", cx);
  settleRows(v, cx);
  expect(rowsOf(v)).toEqual(was);
}, 60000);

test("a search the session server answers: opening a turn builds that turn alone too", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { reply: (k) => (k % 7 === 0 && k > 640 ? `reply ${k} with a walrus` : `reply ${k}`) }));
  endServer("m1");
  try {
    const { v, cx } = await paneOn("m1/t4");
    chat(v);
    v.setQuery("walrus", cx);
    await waitFor(() => { settleRows(v, cx); return v.searchDone() && !v.searchPending("walrus") && idle(v); });
    settleRows(v, cx);
    expect(Boolean(v.searchView(v.current(), "walrus"))).toBe(true);
    const mk = v.matchKeys();
    expect(mk.length).toBeGreaterThan(4);
    const key = mk[Math.floor(mk.length / 2)];
    for (const turns of ["opened", "closed"]) {
      expect([turns, building(v, () => { v.toggle(key, cx); settleRows(v, cx); })]).toEqual([turns, { full: 0, turns: 1 }]);
      const got = rowsOf(v);
      expect(agree(v)).toBe(true);
      expect(got).toEqual(rebuilt(v, cx));
    }
  } finally { cleanup(); }
}, 60000);
