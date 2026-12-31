// bun test: a call whose read failed is read again once its reader asks for it anew, by selecting
// it in the Inspector or by opening its steps in the Chat, also in a session that has ended and so
// never moves again. Made-up calls in a real file, read by calls.sh.
import { test, expect } from "bun:test";
import { chmodSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, pane, setup } from "./render-harness.js";
import { bodyState } from "../mods/agent-threads/detail.js";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";

setup();
const ID = "00000000-0000-4000-8000-00000000001a";
const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
const CALLS = ["toolu_a", "toolu_b"];
// Longer than the 400 characters of it that the Chat reads.
const cmd = (id) => `bun test ${id}${" --only cart".repeat(60)}`;

// Root reads a file whatever its mode.
const LOCKS = process.getuid?.() !== 0;
// A session of one ended turn with two calls. away and back: its file cannot be read, or can
// again, as it is gone for a time, or there and locked.
async function ended(locked = false, end = "") {
  const file = join(mkdtempSync(join(tmpdir(), "threads-failed-again-")), `${ID}.jsonl`);
  const line = (x) => `${JSON.stringify(x)}\n`;
  writeFileSync(file, CALLS.map((id, i) => line({ type: "assistant", timestamp: ts(1 + i), message: { id: `m${i}`, role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: cmd(id) } }] } })
    + line({ type: "user", timestamp: ts(5 + i), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `${id} passed`, is_error: false }] } })).join("") + end);
  const { v, cx } = await pane(fixture("--only", "1"));
  v.debug = false;
  const s = newSession(ID, file);
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) }, ...CALLS.map((id, i) => ({ k: "u", n: "Bash", id, in: `bun test ${id}`, ts: ts(1 + i) })), ...CALLS.map((id, i) => ({ k: "x", id, ts: ts(5 + i), f: false })),
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  let runs = 0;
  const spawn = cx.spawn;
  cx.spawn = (fn) => { runs += 1; return spawn(fn); };
  const land = async () => { while (cx.pending.length) await Promise.all(cx.pending.splice(0)); };
  return { v, cx, s, land, runs: () => runs, entry: (id) => v.calls.get(v.callKey(s, id)),
    away: () => (locked ? chmodSync(file, 0) : renameSync(file, `${file}.away`)), back: () => (locked ? chmodSync(file, 0o644) : renameSync(`${file}.away`, file)) };
}
// The same in the Inspector. select: a row is selected, and its detail settles.
async function inspector(locked = false, end = "") {
  const p = await ended(locked, end);
  const { v, cx } = p;
  v.width = v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  frame(v, cx);
  const rows = v.ledgerRows().filter((r) => r.tool);
  expect(rows.length).toBe(2);
  const tick = cx.everies.find((x) => x.ms === 120).fn;
  const ticks = async () => { for (let i = 0; i < 4; i++) { tick(cx); await p.land(); } };
  return { ...p, ticks, select: async (i) => {
    await new Promise((r) => setTimeout(r, 5));
    v.tsel = rows[i].key;
    frame(v, cx);
    await new Promise((r) => setTimeout(r, 170));
    await ticks();
  } };
}

for (const locked of LOCKS ? [false, true] : [false]) test(`a call that could not be read is read again when it is selected again, in a session that has ended (the file ${locked ? "locked" : "gone"} for a time)`, async () => {
  const p = await inspector(locked);
  p.away();
  await p.select(0);
  expect(bodyState(p.entry("toolu_a"), "result")).toBe("Could not read this call");
  p.back();
  // Not while it stays selected: a file that cannot be read is not asked for over and over.
  const was = p.runs();
  await p.ticks();
  expect(p.runs()).toBe(was);
  await p.select(1);
  expect(p.entry("toolu_b").out).toBe("toolu_b passed");
  await p.select(0);
  expect([p.entry("toolu_a").out, p.entry("toolu_a").whole, bodyState(p.entry("toolu_a"), "result")]).toEqual(["toolu_a passed", cmd("toolu_a"), null]);
  // Read well, it is not read again by one more selection.
  const read = p.runs();
  await p.select(1);
  await p.select(0);
  expect(p.runs()).toBe(read);
}, 30000);

test("one that fails again at its next selection is read once for each", async () => {
  const p = await inspector();
  p.away();
  await p.select(0);
  const first = p.runs();
  await p.select(1);
  await p.select(0);
  await p.ticks();
  expect([p.runs() - first, bodyState(p.entry("toolu_a"), "result")]).toEqual([2, "Could not read this call"]);
}, 30000);

for (const locked of LOCKS ? [false, true] : [false]) test(`in the Chat, steps whose calls could not be read are read again when they are opened again (the file ${locked ? "locked" : "gone"} for a time)`, async () => {
  const p = await ended(locked);
  const G = "0:1:0";
  const show = async () => { for (let i = 0; i < 3; i++) { frame(p.v, p.cx); p.v.rows(); p.v.flushCalls(p.cx); p.cx.flush(0, 1); await p.land(); } };
  p.v.open = new Set(["0:1"]);
  p.v.lineOpen.add("0:1");
  p.v.lineTouched.add("0:1");
  p.away();
  p.v.setGroup(G, true);
  await show();
  expect(CALLS.map((id) => p.entry(id)?.st)).toEqual(["err", "err"]);
  p.back();
  await show();
  expect(CALLS.map((id) => p.entry(id)?.st)).toEqual(["err", "err"]);
  p.v.setGroup(G, false);
  await show();
  p.v.setGroup(G, true);
  await show();
  expect(CALLS.map((id) => p.entry(id)?.out)).toEqual(["toolu_a passed", "toolu_b passed"]);
  // Read well, they are kept at the next opening.
  const kept = p.entry("toolu_a");
  p.v.setGroup(G, false);
  await show();
  p.v.setGroup(G, true);
  await show();
  expect(p.entry("toolu_a")).toBe(kept);
}, 30000);

// The Chat with the turn's line open and its steps group with it. show: draws, and reads what they ask for.
async function chat() {
  const p = await ended();
  const G = "0:1:0";
  const show = async () => { for (let i = 0; i < 3; i++) { frame(p.v, p.cx); p.v.rows(); p.v.flushCalls(p.cx); p.cx.flush(0, 1); await p.land(); } };
  p.v.open = new Set(["0:1"]);
  p.v.lineOpen.add("0:1");
  p.v.lineTouched.add("0:1");
  p.away();
  p.v.setGroup(G, true);
  await show();
  expect(CALLS.map((id) => p.entry(id)?.st)).toEqual(["err", "err"]);
  return { ...p, G, show };
}
test("in the Chat, one call that could not be read is read again when its own row is opened, by a click or by the keyboard", async () => {
  const p = await chat();
  p.v.toggleCall(`${p.G}:0`);
  await p.show();
  expect(p.entry("toolu_a").st).toBe("err");
  p.back();
  const was = p.runs();
  p.v.toggleCall(`${p.G}:0`);
  await p.show();
  // Closing it reads nothing, and the next opening reads that call alone.
  expect(p.runs()).toBe(was);
  p.v.toggleCall(`${p.G}:0`);
  await p.show();
  expect([p.runs() - was, p.entry("toolu_a").out, p.entry("toolu_b").st]).toEqual([1, "toolu_a passed", "err"]);
  p.v.sel = "0:1";
  p.v.deeper(p.cx);
  await p.show();
  expect(p.entry("toolu_b").out).toBe("toolu_b passed");
}, 30000);

test("a command that is known stays while its call is read again, also when that fails, and is read in full", async () => {
  const p = await chat();
  const k = p.v.callKey(p.s, "toolu_a");
  p.v.calls.set(k, { ...p.entry("toolu_a"), st: "ok", input: "bun test toolu_a" });
  const jobs = [];
  const flush = p.v.flushCalls;
  p.v.flushCalls = function (cx) { for (const j of this.callDue ?? []) jobs.push(j.tail); return flush.call(this, cx); };
  p.v.setGroup(p.G, false);
  await p.show();
  p.v.setGroup(p.G, true);
  // Opened already: not asked for once more.
  p.v.setGroup(p.G, true);
  await p.show();
  expect([p.entry("toolu_a").st, p.entry("toolu_a").input, p.entry("toolu_a").out]).toEqual(["ok", "bun test toolu_a", undefined]);
  expect(jobs.length > 0 && jobs.every((tail) => !tail)).toBe(true);
}, 30000);

test("a call opened while its read is out, or that has its output, is not asked for again", async () => {
  const p = await chat();
  const k = p.v.callKey(p.s, "toolu_a");
  for (const x of [{ st: "wait", tok: 99, failAt: 1, ver: p.s.version }, { st: "ok", out: "12 pass", failAt: 1, ver: p.s.version }]) {
    p.v.calls.set(k, x);
    p.v.toggleCall(`${p.G}:0`);
    expect(p.v.calls.get(k)).toBe(x);
    p.v.toggleCall(`${p.G}:0`);
  }
}, 30000);

test("a call the Inspector could not read and the Chat then did has its whole input at its next selection", async () => {
  const p = await inspector();
  p.away();
  await p.select(0);
  expect(p.entry("toolu_a").st).toBe("err");
  p.back();
  p.v.setGroup("0:1:0", true);
  p.v.wantCalls(0, CALLS);
  p.v.flushCalls(p.cx);
  p.cx.flush(0, 1);
  await p.land();
  expect([p.entry("toolu_a").out, p.entry("toolu_a").input.length]).toEqual(["toolu_a passed", 400]);
  await p.select(1);
  await p.select(0);
  expect(p.entry("toolu_a").whole).toBe(cmd("toolu_a"));
}, 30000);

test("a call whose input is known and whose result is far up in the file is found after a failed read", async () => {
  // Over 4 MB of lines after it: out of a read's reach that takes only the file's end.
  const p = await inspector(false, `${JSON.stringify({ type: "user", timestamp: ts(8), message: { role: "user", content: "x".repeat(1000) } })}\n`.repeat(4400));
  p.v.calls.set(p.v.callKey(p.s, "toolu_a"), { st: "ok", input: "bun test", whole: cmd("toolu_a"), miss: false, ver: p.s.version, failAt: 1 });
  await p.select(0);
  expect(p.entry("toolu_a").out).toBe("toolu_a passed");
}, 30000);

test("steps closed and opened again before the next draw are read again too", async () => {
  const p = await chat();
  p.back();
  p.v.setGroup(p.G, false);
  p.v.setGroup(p.G, true);
  await p.show();
  expect(CALLS.map((id) => p.entry(id)?.out)).toEqual(["toolu_a passed", "toolu_b passed"]);
}, 30000);
