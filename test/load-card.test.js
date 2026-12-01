// bun test: the loading card of panes that share one session (budget.js lookOf, main.js
// openPeek): what the reader finds of the file (its last write, its newest prompt) is every
// pane's, and Started and Spans go by the session's first turn also once a trim let it go.
// Made-up sessions only.
import { test, expect } from "bun:test";
import { utimesSync } from "node:fs";
import * as budget from "../mods/agent-threads/budget.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { openLines } from "../mods/agent-threads/ui.js";
import { fixture, H, makeCx, settle, setup, theme, Threads, unsliced, until } from "./render-harness.js";

setup();

const MiB = 1024 * 1024;
const PER = 16000;
const N = 1200;
const T0 = Date.UTC(2026, 10, 1, 9);
const iso = (i) => new Date(T0 + i * 60000).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = (p) => { for (const x of p.cx.everies) if (x.ms === 1000) x.fn(p.cx); };
const turnEvents = (i, said = "prompt") => [
  { k: "p", o: "human", ts: iso(i), t: `${said} ${i + 1}` },
  { k: "t", ts: iso(i), t: `reply ${i + 1}` },
  { k: "d", ts: iso(i), ms: 1000 },
];

// The extractor's answers for a made-up session of N turns (19 MB: several chunks), each call
// held while its kind is. The call for the file's last 2 MiB is the look's, the rest the read's.
// fail: how many looks fail. said: the prompts' word.
function reader(file, { said = "prompt" } = {}) {
  const st = { reads: [], peeks: 0, fail: 0, said, holdRead: true, holdPeek: false, n: N };
  H.extractHook = async (args) => {
    if (args[1] !== file) return null;
    const size = st.n * PER;
    const off = Number(args[2]);
    const peek = off === size - 2 * MiB;
    if (peek) st.peeks++; else st.reads.push(off);
    if (peek) { const nth = st.peeks; while (st.holdPeek) await sleep(5); if (nth <= st.fail) return { code: 3, stdout: "", stderr: "made-up failure" }; }
    else { while (st.holdRead === true || (typeof st.holdRead === "number" && off >= st.holdRead)) await sleep(5); }
    const a = Math.floor(off / PER);
    const b = Math.min(st.n, Math.floor((off + Number(args[3])) / PER));
    const lines = peek ? [] : [{ k: "file", size }, { k: "chunk", used: Math.max(0, b - a) * PER }];
    for (let i = a; i < b; i++) lines.push(...turnEvents(i, st.said));
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  return st;
}
function openPane(file, props = {}) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true, ...props }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx };
}
// The pane on its session with its loading card armed and past its quiet time.
async function carded(p) {
  await until(() => p.v.current(), "the session");
  p.v.render(p.cx);
  await until(() => { p.v.render(p.cx); return p.v.opening; }, "the loading card");
  p.v.opening.at -= 1000;
  return p.v.current();
}
const info = (p) => { p.v.render(p.cx); return p.v.openInfo(p.v.current()); };
// The read goes on until its first chunk is in and held before its second.
async function firstChunk(st, s) {
  st.holdRead = 1;
  await until(() => s.offset > 0, "the first chunk");
}
const NEWEST = `prompt ${N}`;

// ---- A: the look is the session's ----

test("a Pinned pane that follows the reader has the reader's last write and newest prompt on its card, and asks the extractor nothing", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await firstChunk(st, s);
  await until(() => chat.v.opening.mtime && chat.v.opening.newest, "the reader's look");
  const a = info(chat);
  const b = info(pin);
  expect(a.newest.text).toBe(NEWEST);
  expect([b.active, b.newest?.text]).toEqual([a.active, NEWEST]);
  expect(pin.v.reading).toBeFalsy();
  // One look for the session, whichever panes are on it.
  expect(st.peeks).toBe(1);
  st.holdRead = false;
  await settle(chat.v, 800);
  expect(new Set(st.reads).size).toBe(st.reads.length);
}, 30000);

test("two panes' charts at different widths have the same share read and the same first and last label", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await firstChunk(st, s);
  await until(() => chat.v.opening.mtime, "the reader's stat");
  // Tokens through what is read so far, and a last write well past it.
  s.burn = null;
  const { newBurn, burnTokens } = await import("../mods/agent-threads/core/burn.js");
  s.burn = newBurn();
  for (let i = 0; i < 120; i++) burnTokens(s.burn, T0 + i * 60000, "opus 5.5", 100);
  const k = budget.lookOf?.(s);
  if (k) k.mtime = T0 + 400 * 60000;
  else chat.v.opening.mtime = T0 + 400 * 60000;

  const chart = (p, w) => { p.v.openInfo(s); p.v.loadChart(theme, s, w); return p.v.opening.chart.m; };
  const a = chart(chat, 461);
  const b = chart(pin, 900);
  const ends = (m) => [m.labels[0]?.text, m.labels.at(-1)?.text];
  expect(a.readX / 461).toBeGreaterThan(0.1);
  expect(a.readX / 461).toBeLessThan(0.6);
  expect(b.readX).not.toBeNull();
  expect(Math.abs((b.readX ?? 900) / 900 - a.readX / 461)).toBeLessThan(0.01);
  expect(ends(b)).toEqual(ends(a));
  st.holdRead = false;
  await settle(chat.v, 800);
}, 30000);

test("a Trajectory that reads looks for the Chat that follows it: the Chat's card has both lines", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const traj = openPane(file, { view: "trajectory" });
  await until(() => st.reads.length, "the Trajectory's read");
  const chat = openPane(file);
  const s = await carded(chat);
  expect(budget.readerOf(s)).toBe(traj.v);
  await firstChunk(st, s);
  // Waited for at most 200 draws, so without the look the lines are compared, not timed out on.
  for (let k = 0; k < 200 && !(info(chat).active && info(chat).newest); k++) await sleep(5);
  expect([Boolean(info(chat).active), info(chat).newest?.text]).toEqual([true, NEWEST]);
  expect(chat.v.reading).toBeFalsy();
  expect(st.peeks).toBe(1);
  st.holdRead = false;
  await settle(traj.v, 800);
}, 30000);

test("a pane that joins while the session is read has the last write and the newest prompt at its first draw", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  await firstChunk(st, s);
  await until(() => chat.v.opening.mtime && chat.v.opening.newest, "the reader's look");
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  const b = pin.v.openInfo(s);
  expect([b.active, b.newest?.text]).toEqual([chat.v.opening.mtime, NEWEST]);
  expect(st.peeks).toBe(1);
  st.holdRead = false;
  await settle(chat.v, 800);
}, 30000);

// The other way round from the tests above: the narrower Pinned pane reads, the wider Chat follows.
// All of it as the Chat's own draw leaves it: the lines and the chart.
for (const late of [true, false]) {
  test(`a wide Chat that follows a Pinned pane's read, ${late ? "opened mid-read, at its first draw" : "opened before the first chunk"}: both lines, Spans and the chart's axis are the reader's`, async () => {
    const file = fixture("--only", "1");
    const write = T0 + 400 * 60000;
    utimesSync(file, write / 1000, write / 1000);
    const st = reader(file);
    const pin = openPane(file, { view: "pinned" });
    const s = await carded(pin);
    const size = (p, w) => Object.assign(p.v, { width: w, paneW: w });
    await until(() => st.reads.length, "the Pinned pane's read");
    const early = late ? null : openPane(file);
    if (early) await carded(early);
    expect(budget.readerOf(s) === pin.v).toBe(true);
    await firstChunk(st, s);
    await until(() => pin.v.opening.mtime && pin.v.opening.newest, "the reader's look");
    // Tokens through what is read so far; the last write is well past it.
    const { newBurn, burnTokens } = await import("../mods/agent-threads/core/burn.js");
    s.burn = newBurn();
    for (let i = 0; i < 120; i++) burnTokens(s.burn, T0 + i * 60000, "opus 5.5", 100);
    const chat = early ?? openPane(file);
    size(pin, 500);
    size(chat, 900);
    if (late) await carded(chat);
    size(chat, 900);
    pin.v.render(pin.cx);
    chat.v.render(chat.cx);
    expect([chat.v.reading ?? false, budget.readerOf(s) === pin.v]).toEqual([false, true]);
    const now = T0 + 500 * 60000;
    const shown = (p) => {
      const c = p.v.opening.chart;
      const w = Number(c.key.split("|")[1]);
      const { active, newest } = { active: p.v.opening.mtime, newest: p.v.opening.newest };
      const L = openLines({ ...p.v.openInfo(s), now });
      return { w, share: c.m.readX / w, labels: [c.m.labels[0]?.text, c.m.labels.at(-1)?.text], active, newest: newest?.text ?? null, lines: [L[4], L[5], L[7], L[8]] };
    };
    const a = shown(pin);
    const b = shown(chat);
    expect(b.w).toBeGreaterThan(a.w);
    expect([a.active, a.newest, a.share > 0.1 && a.share < 0.6]).toEqual([write, NEWEST, true]);
    expect([b.active, b.newest]).toEqual([write, NEWEST]);
    expect(b.lines).toEqual(a.lines);
    expect(b.labels).toEqual(a.labels);
    expect(Math.abs(b.share - a.share)).toBeLessThan(0.01);
    expect(st.peeks).toBe(1);
    st.holdRead = false;
    await settle(pin.v, 800);
  }, 30000);
}

// Holds on main too (a pin), where each pane looked for itself.
test("the reader closes while it looks: the pane that reads on looks again and its card fills", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await until(() => chat.v.prefsLoaded && pin.v.prefsLoaded, "both panes' settings");
  st.holdPeek = true;
  await firstChunk(st, s);
  await until(() => st.peeks === 1, "the reader's look asked for");
  chat.v.close();
  st.holdPeek = false;
  await sleep(50);
  // What a closed pane's call brings back is not used.
  expect(pin.v.openInfo(s).newest ?? null).toBeNull();
  st.holdRead = 5 * MiB;
  for (let i = 0; i < 200 && !pin.v.reading; i++) { tick(pin); await sleep(10); }
  await until(() => pin.v.openInfo(s).newest && pin.v.openInfo(s).active, "the next reader's look");
  expect(st.peeks).toBe(2);
  st.holdRead = false;
  await settle(pin.v, 800);
}, 30000);

// Holds on main too (a pin), for the same reason.
test("a look the extractor fails leaves the lines empty, and the next pane to read looks again", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  st.fail = 1;
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await until(() => chat.v.prefsLoaded && pin.v.prefsLoaded, "both panes' settings");
  await firstChunk(st, s);
  await until(() => st.peeks === 1, "the failed look");
  await sleep(50);
  expect([info(chat).newest ?? null, info(pin).newest ?? null]).toEqual([null, null]);
  // The same read does not ask again with every chunk.
  st.holdRead = 4 * MiB;
  await until(() => st.reads.some((x) => x >= 4 * MiB), "another chunk");
  expect(st.peeks).toBe(1);
  chat.v.close();
  st.holdRead = 10 * MiB;
  for (let i = 0; i < 200 && !pin.v.reading; i++) { tick(pin); await sleep(10); }
  // A bounded wait, so a look that never comes is compared, not timed out on.
  for (let k = 0; k < 200 && !pin.v.openInfo(s).newest; k++) await sleep(5);
  expect(pin.v.openInfo(s).newest?.text).toBe(NEWEST);
  expect(st.peeks).toBe(2);
  st.holdRead = false;
  await settle(pin.v, 800);
}, 30000);

test("a Retry shows nothing of the look before it, in the pane that asked and in the ones that follow, until its own comes in", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await firstChunk(st, s);
  await until(() => chat.v.opening.newest && chat.v.opening.mtime, "the first look");
  info(pin);
  st.holdRead = true;
  st.said = "another prompt";
  chat.v.retryRead(chat.cx);
  for (const p of [chat, pin]) { const x = info(p); expect([x.active, x.newest]).toEqual([null, null]); }
  await firstChunk(st, s);
  await until(() => chat.v.opening.newest && chat.v.opening.mtime, "the second look");
  for (const p of [chat, pin]) expect(info(p).newest?.text).toBe(`another prompt ${N}`);
  expect(st.peeks).toBe(2);
  st.holdRead = false;
  await settle(chat.v, 800);
}, 30000);

// Holds on main too (a pin): the session on the list decides, not the pane.
test("a /clear: the new session's card shows nothing of the first one's look", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  await firstChunk(st, s);
  await until(() => chat.v.opening.newest && chat.v.opening.mtime, "the first look");
  const n = newSession("made-up-second", `${file}.second`);
  n.size = 10 * MiB;
  chat.v.sessions.push(n);
  const x = chat.v.openInfo(n);
  expect([x.active, x.newest]).toEqual([null, null]);
  chat.v.sessions.pop();
  st.holdRead = false;
  await settle(chat.v, 800);
}, 30000);

test("what a look keeps does not keep a closed session alive", async () => {
  expect(typeof budget.openLook).toBe("function");
  const refs = [];
  const make = () => {
    for (let i = 0; i < 30; i++) {
      const s = newSession(`made-up-${i}`, `/made/up/${i}.jsonl`);
      const k = budget.openLook(s, {});
      k.mtime = T0;
      k.newest = { text: "prompt", ts: T0 };
      refs.push(new WeakRef(s));
    }
  };
  make();
  for (let i = 0; i < 10; i++) { await sleep(5); Bun.gc(true); }
  // A stray reference on the stack may hold one or two: not all thirty.
  expect(refs.filter((r) => r.deref()).length).toBeLessThan(5);
});

// A Trajectory that reads a session, a Chat with its card up that follows it, the first chunk's
// look in, and the file written to since. The Chat's rows are built one a draw, so its card stays
// up a while after the read.
const LATER = Date.UTC(2027, 0, 10, 9);
async function nearEnd() {
  const file = fixture("--only", "1");
  const st = reader(file);
  const traj = openPane(file, { view: "trajectory" });
  await until(() => st.reads.length, "the Trajectory's read");
  const chat = openPane(file);
  const s = await carded(chat);
  await firstChunk(st, s);
  await until(() => budget.lookOf(s)?.mtime && budget.lookOf(s).peeked, "the first look");
  info(chat);
  utimesSync(file, LATER / 1000, LATER / 1000);
  chat.v.buildMax = () => -1;
  const end = async () => { st.holdRead = false; await until(() => s.loaded, "the read's end"); };
  return { st, traj, chat, s, end };
}
const stated = async (s) => { for (let k = 0; k < 200 && budget.lookOf(s).mtime !== LATER; k++) await sleep(5); return budget.lookOf(s).mtime; };

test("the reader closes as its read ends, its last stat unanswered: the card of the pane that follows has the file's last write", async () => {
  const { traj, chat, s, end } = await nearEnd();
  traj.v.openStat = () => {};
  await end();
  traj.v.close();
  chat.v.render(chat.cx);
  await stated(s);
  expect(chat.v.opening.done).toBe(false);
  expect(chat.v.openInfo(s).active).toBe(LATER);
}, 30000);

// Holds before the follower's own stat too (a pin): the reader's, though it has no card itself.
test("a Trajectory whose read ends has the file's last write for the Chat that follows it, with no draw of the Chat's", async () => {
  const { chat, s, end } = await nearEnd();
  await end();
  expect(await stated(s)).toBe(LATER);
  expect(chat.v.openInfo(s).active).toBe(LATER);
}, 30000);

// Holds already (a pin).
test("a look that lands between two chunks asks for a draw of the pane that looked and of the pane that follows", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await until(() => chat.v.prefsLoaded && pin.v.prefsLoaded, "both panes' settings");
  st.holdPeek = true;
  await firstChunk(st, s);
  await until(() => st.peeks === 1 && budget.lookOf(s)?.mtime, "the stat, with the look held");
  await sleep(20);
  pin.v.shareDue = false;
  let drawn = 0;
  chat.cx.notifyHook = () => { drawn++; };
  st.holdPeek = false;
  await until(() => budget.lookOf(s).peeked, "the look");
  expect([pin.v.shareDue, drawn > 0]).toEqual([true, true]);
  st.holdRead = false;
  await settle(chat.v, 800);
}, 30000);

// Holds already (a pin).
test("a look whose stat came to nothing is looked for again by the next pane to read", async () => {
  const file = fixture("--only", "1");
  const st = reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const pin = openPane(file, { view: "pinned" });
  await carded(pin);
  await until(() => chat.v.prefsLoaded && pin.v.prefsLoaded, "both panes' settings");
  chat.v.openStat = () => {};
  await firstChunk(st, s);
  await until(() => budget.lookOf(s)?.peeked, "the look");
  expect(budget.lookOf(s).mtime).toBeNull();
  chat.v.close();
  st.holdRead = 5 * MiB;
  for (let i = 0; i < 200 && !pin.v.reading; i++) { tick(pin); await sleep(10); }
  for (let k = 0; k < 200 && !pin.v.openInfo(s).active; k++) await sleep(5);
  expect([Boolean(pin.v.openInfo(s).active), st.peeks]).toEqual([true, 2]);
  st.holdRead = false;
  await settle(pin.v, 800);
}, 30000);

// ---- B: when the session started ----

// A session of made-up turns, trimmed to its newest turns as the window's guard does.
function longSession(n, untimed = []) {
  const s = newSession("made-up-long", "/made/up/long.jsonl");
  for (let i = 0; i < n; i++) for (const e of turnEvents(i)) apply(s, untimed.includes(i) ? { ...e, ts: undefined } : e);
  budget.measure(s);
  return s;
}
function cut(s, keep) {
  for (let i = 0; s.turns.length > keep && i < 500; i++) budget.trim(s, budget.sessionBytes(s, 1) - 1, 1);
}
async function cardOf(s) {
  const { v, cx } = openPane(fixture("--only", "1"));
  await settle(v);
  v.sessions = [s];
  v.opening = { list: v.sessions, at: Date.now(), painted: true, done: false, pct: null, peek: s, shows: s, v: null, stats: null, newest: null, mtime: T0 + 500 * 60000 };
  s.size = 1000;
  s.offset = 500;
  return { v, cx, read: () => v.openInfo(s) };
}

test("after a trim, Started and Spans are still the session's first turn's", async () => {
  const s = longSession(60);
  const card = await cardOf(s);
  const before = card.read();
  expect(before.start).toBe(T0);
  const said = openLines(before);
  cut(s, 40);
  expect(budget.droppedOf(s)).toBeGreaterThan(10);
  const after = card.read();
  expect(after.start).toBe(T0);
  // The Started and Spans lines, word for word.
  const lines = (x) => x.filter((l) => /Started|Spans/.test(l));
  expect(lines(said).length).toBeGreaterThan(0);
  expect(lines(openLines(after))).toEqual(lines(said));
}, 20000);

test("after a second trim the start is still the first turn's, not the first turn the second trim let go", async () => {
  const s = longSession(60);
  const card = await cardOf(s);
  cut(s, 45);
  cut(s, 20);
  expect(card.read().start).toBe(T0);
}, 20000);

test("a trim that lets go of every turn before one with no time keeps the first timed turn's", async () => {
  // One trim that leaves ten turns: the weight that does it, found on copies.
  let s = null;
  for (let f = 0.6; f > 0.02 && s?.turns.length !== 10; f -= 0.005) {
    s = longSession(40, [0, 30]);
    budget.trim(s, budget.sessionBytes(s, 1) * f, 1);
  }
  const card = await cardOf(s);
  // Turn 31 of 40 is the first kept one, and has no time of its own.
  expect(s.turns.length).toBe(10);
  expect(s.turns[0].ts).toBeNull();
  expect(card.read().start).toBe(T0 + 60000);
}, 20000);

test("a session that opens with an agent's message starts there, before its first token, also after a trim", async () => {
  const s = newSession("made-up-agent", "/made/up/agent.jsonl");
  apply(s, { k: "p", o: "peer", ts: iso(-30), t: "[message from a made-up agent] go" });
  apply(s, { k: "d", ts: iso(-30), ms: 1000 });
  for (let i = 0; i < 30; i++) for (const e of turnEvents(i)) apply(s, e);
  budget.measure(s);
  s.burn ??= {};
  s.burn.t0 = T0;
  const first = s.turns[0].ts;
  expect(first).toBeLessThan(T0);
  const card = await cardOf(s);
  expect(card.read().start).toBe(first);
  cut(s, 10);
  expect(card.read().start).toBe(first);
}, 20000);

for (const [name, ts] of [["no time", undefined], ["a time that cannot be read", "not a time"]]) {
  test(`a session whose first turn has ${name} starts at its first timed turn, before a trim and after it`, async () => {
    const s = newSession("made-up-untimed", "/made/up/untimed.jsonl");
    for (let i = 0; i < 30; i++) for (const e of turnEvents(i)) apply(s, i ? e : { ...e, ts });
    budget.measure(s);
    const card = await cardOf(s);
    expect(Number.isFinite(s.turns[0].ts)).toBe(false);
    const before = card.read().start;
    cut(s, 29);
    const one = card.read().start;
    cut(s, 10);
    expect([before, one, card.read().start]).toEqual([T0 + 60000, T0 + 60000, T0 + 60000]);
  }, 20000);
}

test("a session whose turns that went and first kept turn have no time starts at its first timed turn", async () => {
  const s = longSession(30, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const card = await cardOf(s);
  cut(s, 25);
  expect(s.turns[0].ts).toBeNull();
  expect(card.read().start).toBe(T0 + 10 * 60000);
}, 20000);

// Holds on main too (a pin): the old file's start does not outlive it.
test("a replaced file starts at its own first turn, whatever a trim of the old one kept", async () => {
  const s = longSession(40);
  const card = await cardOf(s);
  cut(s, 20);
  card.v.restart(s, true);
  for (let i = 100; i < 110; i++) for (const e of turnEvents(i)) apply(s, e);
  expect(card.read().start).toBe(T0 + 100 * 60000);
}, 20000);

// Two stats of one session out at once (a second read, a follower's): the one asked for last is
// what the look keeps, whichever answers last.
test("two stats of a session out at once: the later one's last write stays, though the earlier one answers after it", async () => {
  const file = fixture("--only", "1");
  reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const answers = [];
  H.locateHook = (args) => args[1] !== "mtimes" ? null : new Promise((r) => answers.push((at) => r({ code: 0, stdout: `${at / 1000} ${args[2]}\n`, stderr: "" })));
  chat.v.openStat(s, chat.cx);
  chat.v.openStat(s, chat.cx);
  await until(() => answers.length === 2, "both stats out");
  answers[1](LATER);
  await until(() => budget.lookOf(s).mtime === LATER, "the later stat");
  answers[0](T0);
  await sleep(30);
  expect(budget.lookOf(s).mtime).toBe(LATER);
}, 30000);

test("two stats of a session out at once, the later one failing first: the earlier one's last write is kept", async () => {
  const file = fixture("--only", "1");
  reader(file);
  const chat = openPane(file);
  const s = await carded(chat);
  const answers = [];
  H.locateHook = (args) => args[1] !== "mtimes" ? null : new Promise((r) => answers.push(r));
  const was = budget.lookOf(s)?.mtime ?? null;
  chat.v.openStat(s, chat.cx);
  chat.v.openStat(s, chat.cx);
  await until(() => answers.length === 2, "both stats out");
  answers[1]({ code: 1, stdout: "", stderr: "made-up failure" });
  await sleep(30);
  expect(budget.lookOf(s).mtime ?? null).toBe(was);
  answers[0]({ code: 0, stdout: `${LATER / 1000} ${file}\n`, stderr: "" });
  await until(() => budget.lookOf(s).mtime === LATER, "the earlier stat");
}, 30000);
