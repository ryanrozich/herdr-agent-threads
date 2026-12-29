// bun test: what the loading card keeps of a look at a session's file (its last write, its
// newest prompt) while a long read goes on, and when the read of the same file starts over
// (budget.js lookDue and oldLook, main.js openPeek and restart). Made-up sessions only.
import { test, expect } from "bun:test";
import * as budget from "../mods/agent-threads/budget.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { newestPrompt } from "../mods/agent-threads/ui.js";
import { fixture, H, makeCx, settle, setup, Threads, unsliced, until } from "./render-harness.js";

setup();

const MiB = 1024 * 1024;
const PER = 16000;
const N = 1200;
const T0 = Date.UTC(2026, 10, 1, 9);
const iso = (i) => new Date(T0 + i * 60000).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = (p) => { for (const x of p.cx.everies) if (x.ms === 1000) x.fn(p.cx); };
const LONG = 60000;

// The extractor's answers for a made-up session of st.n turns, 16,000 bytes each. A call for
// 2 MiB that does not start where a turn does is a look at the file's end; the read's own calls
// from st.hold bytes on wait, and see the file as it is once they go on. st.mtime is the file's
// last write, st.stats how often it was asked for. Turns from st.typed on are no person's.
function reader(file) {
  const st = { reads: [], peeks: 0, stats: 0, hold: 0, holdPeek: 0, n: N, typed: Infinity, fail: false, mtime: T0 };
  H.extractHook = async (args) => {
    if (args[1] !== file) return null;
    const off = Number(args[2]);
    const peek = Number(args[3]) === 2 * MiB && off % PER !== 0;
    if (peek) { const nth = ++st.peeks; while (st.holdPeek === nth) await sleep(5); }
    else { st.reads.push(off); while (off >= st.hold) await sleep(5); if (st.fail) throw new Error("made-up failure"); }
    const size = st.n * PER;
    const a = Math.floor(off / PER);
    const b = Math.min(st.n, Math.floor((off + Number(args[3])) / PER));
    const lines = peek ? [] : [{ k: "file", size }, { k: "chunk", used: Math.max(0, b - a) * PER }];
    for (let i = a; i < b; i++) lines.push(i < st.typed ? { k: "p", o: "human", ts: iso(i), t: `prompt ${i + 1}` } : { k: "p", o: "peer", ts: iso(i), t: `<teammate-message teammate_id="reviewer">note ${i + 1}</teammate-message>` }, { k: "t", ts: iso(i), t: `reply ${i + 1}` }, { k: "d", ts: iso(i), ms: 1000 });
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  H.locateHook = (args) => {
    if (args[1] !== "mtimes") return null;
    st.stats++;
    return { code: 0, stdout: `${st.mtime / 1000} ${args[2]}\n`, stderr: "" };
  };
  return st;
}
async function open(file, props = {}) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true, ...props }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  await until(() => v.current(), "the session");
  await until(() => { v.render(cx); return v.opening; }, "the loading card");
  v.opening.at -= 1000;
  return { v, cx };
}
const said = (p) => { p.v.render(p.cx); const i = p.v.openInfo(p.v.current()); return [i.active, i.newest?.text ?? null]; };
// A Chat and a Pinned pane on one session, its first chunk read and looked at, the second held.
async function twoPanes() {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = await open(file);
  const s = chat.v.current();
  const pin = await open(file, { view: "pinned" });
  st.hold = 1;
  await until(() => s.offset > 0 && budget.lookOf(s)?.newest && budget.lookOf(s).mtime, "the first look");
  return { file, st, chat, pin, s };
}
// Lets the read take one more chunk.
async function oneChunk(st, s) {
  const was = s.offset;
  st.hold = was + 1;
  await until(() => s.offset > was, "one more chunk");
}
// As if the last look were long ago.
const older = (s) => { budget.lookOf(s).next = 0; };

test("a read cut short half way through a chunk starts over with the last write and the newest prompt still on every card, and looks again", async () => {
  const { st, chat, pin, s } = await twoPanes();
  for (const p of [chat, pin]) expect(said(p)).toEqual([T0, `prompt ${N}`]);
  // The watchdog finds the read stopped with part of a chunk applied.
  s.partial = true;
  st.hold = 0;
  chat.v.readBeat = Date.now() - 3600000;
  tick(chat);
  expect(s.turns.length).toBe(0);
  for (const p of [chat, pin]) expect(said(p)).toEqual([T0, `prompt ${N}`]);
  // The file grew meanwhile: the read from the top looks at once.
  Object.assign(st, { n: N + 5, mtime: T0 + 60000 });
  st.hold = 1;
  for (let i = 0; i < 300 && !(s.offset > 0); i++) { tick(chat); tick(pin); await sleep(10); }
  await until(() => budget.lookOf(s)?.newest?.text === `prompt ${N + 5}`, "the look after the restart");
  await until(() => budget.lookOf(s).mtime === T0 + 60000, "the stat after the restart");
  for (const p of [chat, pin]) expect(said(p)).toEqual([T0 + 60000, `prompt ${N + 5}`]);
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("a long read looks again, so a pane opened late has the last write and the newest prompt of about now", async () => {
  const { file, st, chat, s } = await twoPanes();
  Object.assign(st, { n: N + 40, mtime: T0 + 120000 });
  older(s);
  await oneChunk(st, s);
  await until(() => budget.lookOf(s).newest?.text === `prompt ${N + 40}` && budget.lookOf(s).mtime === T0 + 120000, "the second look");
  expect(s.loaded).toBeFalsy();
  const late = await open(file, { view: "pinned" });
  for (const p of [chat, late]) expect(said(p)).toEqual([T0 + 120000, `prompt ${N + 40}`]);
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("a look is not made again before its time, and an old one of a file nothing was written to asks for the last write alone", async () => {
  const { st, chat, s } = await twoPanes();
  // The clock of this look stands still, however slow the machine is.
  budget.lookOf(s).next = Infinity;
  const { peeks, stats } = st;
  await oneChunk(st, s);
  expect([st.peeks, st.stats]).toEqual([peeks, stats]);
  older(s);
  await oneChunk(st, s);
  await until(() => st.stats > stats, "the second stat");
  expect(st.peeks).toBe(peeks);
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("one look at a time: none is asked for while one is out, and after a slow one the next waits ten times as long as it took", async () => {
  const { st, chat, s } = await twoPanes();
  st.n = N + 10;
  st.holdPeek = st.peeks + 1;
  older(s);
  await oneChunk(st, s);
  await until(() => st.peeks === st.holdPeek, "the slow look");
  st.n = N + 20;
  older(s);
  await oneChunk(st, s);
  expect(st.peeks).toBe(st.holdPeek);
  st.holdPeek = 0;
  await until(() => budget.lookOf(s).newest?.text === `prompt ${N + 10}`, "the slow look's answer");
  st.hold = Infinity;
  await settle(chat.v, 1200);
  const look = budget.openLook(newSession("f1", "/tmp/made-up/f1.jsonl"), {});
  const from = look.next - budget.LOOK_EVERY;
  budget.lookRest(look, 40000);
  expect(look.next - from).toBeGreaterThanOrEqual(400000);
}, LONG);

test("a look that never answers does not hold up the next read's", async () => {
  const { st, chat, pin, s } = await twoPanes();
  st.n = N + 10;
  st.holdPeek = st.peeks + 1;
  older(s);
  await oneChunk(st, s);
  await until(() => st.peeks === st.holdPeek, "the look that hangs");
  // The read stops between two chunks, and another one goes on from there.
  chat.v.readBeat = Date.now() - 3600000;
  tick(chat);
  older(s);
  st.hold = s.offset + 1;
  const was = s.offset;
  for (let i = 0; i < 300 && s.offset === was; i++) { tick(chat); tick(pin); await sleep(10); }
  await until(() => budget.lookOf(s).newest?.text === `prompt ${N + 10}`, "the next read's look");
  expect(st.peeks).toBe(st.holdPeek + 1);
  st.holdPeek = 0;
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("a look that finds no prompt a person typed at the file's end keeps the one found before", async () => {
  const { file, st, chat, s } = await twoPanes();
  Object.assign(st, { n: N + 300, typed: N, mtime: T0 + 60000 });
  older(s);
  await oneChunk(st, s);
  await until(() => budget.lookOf(s).size === (N + 300) * PER, "the second look");
  const late = await open(file, { view: "pinned" });
  for (const p of [chat, late]) expect(said(p)).toEqual([T0 + 60000, `prompt ${N}`]);
  st.hold = Infinity;
  await settle(chat.v, 1500);
}, LONG);

test("what was written while a look was out is looked at by the next one", async () => {
  const { st, chat, s } = await twoPanes();
  st.n = N + 10;
  st.holdPeek = st.peeks + 1;
  older(s);
  await oneChunk(st, s);
  await until(() => st.peeks === st.holdPeek, "the look");
  st.n = N + 20;
  await oneChunk(st, s);
  st.holdPeek = 0;
  await until(() => budget.lookOf(s).newest.text === `prompt ${N + 10}`, "its answer");
  older(s);
  await oneChunk(st, s);
  await until(() => budget.lookOf(s).newest.text === `prompt ${N + 20}`, "the next look");
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("a read that failed, and one another read took over, half way through a chunk keep what was found of the file", async () => {
  const { st, chat, s } = await twoPanes();
  // The call throws with part of a chunk applied.
  s.partial = true;
  st.fail = true;
  st.hold = Infinity;
  await until(() => s.error, "the failed read");
  expect([s.turns.length, budget.lookOf(s)?.newest?.text]).toEqual([0, `prompt ${N}`]);
  st.fail = false;
  // The next read finds part of a chunk applied before it starts.
  s.partial = true;
  st.hold = 0;
  chat.v.read(chat.cx);
  expect([s.partial, budget.lookOf(s)?.newest?.text]).toEqual([false, `prompt ${N}`]);
  st.hold = Infinity;
  await settle(chat.v, 1200);
}, LONG);

test("the newest prompt is kept as at most 2,000 characters, never with half a character at its end", () => {
  const of = (prompt) => newestPrompt([{ sender: { kind: "you" }, cmd: false, prompt, ts: 1 }])?.text;
  expect(of("a b\n".repeat(500000)).length).toBeLessThanOrEqual(2000);
  expect(of(`${"x".repeat(1999)}😀 and more`)).toBe("x".repeat(1999));
  expect(of(`${"x".repeat(1998)}😀 and more`)).toBe(`${"x".repeat(1998)}😀`);
  // Blank lines before the words do not use the room up.
  expect(of(`${"\n".repeat(50000)}the words`)).toBe("the words");
});
