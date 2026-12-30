// bun test: the counts on the loading card go on once the window's memory guard has let go of a
// session's oldest turns (budget.js cutHead, countsBefore): the turns, prompts, tool calls, tokens
// and the cache share are of everything read so far. Made-up sessions only.
import { test, expect } from "bun:test";
import * as budget from "../mods/agent-threads/budget.js";
import { addSums, apply, lessSums, newSession, rewindTail, sessionStats, sumsStats, turnSums } from "../mods/agent-threads/core/turns.js";
import { fixture, settle, setup, H, makeCx, theme, Threads, unsliced } from "./render-harness.js";

setup();
const T0 = Date.UTC(2026, 10, 1, 9);

// Turn i of a made-up session: every third one another agent's, every tenth a command line, each with a call and its tokens,
// which differ from turn to turn so that a turn counted twice or never shows.
function add(s, from, to) {
  for (let i = from; i < to; i++) {
    const ts = new Date(T0 + i * 60000).toISOString();
    apply(s, { k: "p", o: i % 3 === 2 ? "peer" : "human", ts, ...(i % 10 === 0 ? { cmd: true } : {}), t: i % 3 === 2 ? `<teammate-message teammate_id="helper-a">\nnote ${i}\n</teammate-message>` : `prompt ${i}` });
    apply(s, { k: "u", id: `call${i}`, n: "Read", ts });
    apply(s, { k: "m", id: `m${i}`, m: "claude-opus-5-5", u: { i: 10 + i, o: 5, cr: 100 * (i % 4), cc: 7 }, ts });
    apply(s, { k: "t", ts, t: `reply ${i}` });
    apply(s, { k: "d", ts, ms: 1000 });
  }
  budget.measure(s);
  return s;
}
const made = (n) => add(newSession("made-up-counts", "/made/up/counts.jsonl"), 0, n);
function cut(s, keep) {
  for (let i = 0; s.turns.length > keep && i < 500; i++) budget.trim(s, budget.sessionBytes(s, 1) - 1, 1);
}
// Runs fn with a clock that stands still, so a count is not cut at its few ms on a busy machine.
function still(fn) {
  const real = performance.now;
  const at = real.call(performance);
  performance.now = () => at;
  try { return fn(); } finally { performance.now = real; }
}
// A pane's loading card on s; read() gives its counts, with no highest value held from before.
async function cardOf(s) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: fixture("--only", "1"), debug: true }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  v.init(H.state.props, makeCx());
  await settle(v);
  v.sessions = [s];
  v.opening = { list: v.sessions, at: Date.now(), painted: true, done: false, pct: null, peek: s, shows: s, v: null, stats: null, newest: null, mtime: T0 };
  s.size = 1000;
  s.offset = 500;
  const pick = ({ turns, prompts, tools, tokens, cachePct }) => ({ turns, prompts, tools, tokens, cachePct });
  return { v, held: () => still(() => pick(v.openInfo(s))), read: () => { v.opening.peakFor = null; return still(() => pick(v.openInfo(s))); } };
}

test("the counts of a session shown in part are of every turn read, and grow by what the next chunk adds", async () => {
  const s = made(60);
  const card = await cardOf(s);
  const before = card.read();
  expect(before).toEqual({ turns: 60, prompts: 36, tools: 60, tokens: 60 * 22 + (59 * 60) / 2, cachePct: expect.any(Number) });
  cut(s, 20);
  expect(budget.droppedOf(s)).toBeGreaterThan(30);
  expect(card.read()).toEqual(before);
  // More is read, a second trim comes, and more is read again: as a session never cut.
  add(s, 60, 75);
  expect(card.held()).toEqual(await cardOf(made(75)).then((c) => c.read()));
  cut(s, 10);
  add(s, 75, 90);
  expect(card.read()).toEqual(await cardOf(made(90)).then((c) => c.read()));
}, 30000);

test("a session opened at its end counts what it holds, and one that took turns back counts them once", async () => {
  const s = made(30);
  budget.openTail(s, 500);
  const card = await cardOf(s);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 18, tools: 30 });
  // The sums its server gives of the 500 before are for the status line: the card counts what is read.
  budget.openTail(s, 500, null, turnSums(made(500).turns));
  expect(budget.sumsBefore(s).tools).toBe(500);
  expect(await cardOf(s).then((c) => c.read())).toMatchObject({ turns: 30, prompts: 18, tools: 30 });
  budget.openTail(s, 500);
  // A trim of it does not make the 500 turns before known.
  cut(s, 20);
  expect(budget.countsBefore(s)).toBeNull();
  expect(card.read().turns).toBe(s.turns.length);
  // Some of the turns taken back, then all: none of them is counted twice.
  const b = made(30);
  const first = b.turns.slice();
  cut(b, 12);
  const k = budget.droppedOf(b);
  expect(budget.countsBefore(b).turns).toBe(k);
  expect(budget.growHead(b, first.slice(k - 5, k))).toBe(5);
  expect(budget.droppedOf(b)).toBe(k - 5);
  expect(await cardOf(b).then((c) => c.read())).toMatchObject({ turns: 30, prompts: 18, tools: 30 });
  expect(budget.growHead(b, first.slice(0, k - 5))).toBe(k - 5);
  expect(await cardOf(b).then((c) => c.read())).toMatchObject({ turns: 30, prompts: 18, tools: 30 });
  // One that was cut, then opened at its end: what went before belongs to the old list.
  const e = made(30);
  cut(e, 12);
  budget.openTail(e, 200);
  expect(await cardOf(e).then((c) => c.read())).toMatchObject({ turns: e.turns.length });
}, 30000);

// OpenCode's last turns come again with each read until they are settled (rewindTail).
test("OpenCode turns not settled yet stay through a trim, so none is counted twice when they come again", async () => {
  const oc = () => newSession("ses_madeup1", "/made/up/opencode.db#ses_madeup1");
  for (const settled of [4, 0]) {
    const s = oc();
    add(s, 0, settled);
    if (settled) apply(s, { k: "settle", id: "a1" });
    add(s, settled, 8);
    cut(s, 2);
    expect(s.turns.length).toBe(8 - settled);
    rewindTail(s);
    add(s, settled, 8);
    expect(await cardOf(s).then((c) => c.read())).toEqual(await cardOf(add(oc(), 0, 8)).then((c) => c.read()));
  }
  // A session server sends none of the turns that went again (main.js serverPull).
  const far = Object.assign(add(oc(), 0, 8), { srv: true });
  cut(far, 2);
  expect(await cardOf(far).then((c) => c.read())).toEqual(await cardOf(add(oc(), 0, 8)).then((c) => c.read()));
}, 30000);

test("a session read again from its start counts from nothing", () => {
  const s = made(30);
  cut(s, 12);
  expect(budget.countsBefore(s).turns).toBeGreaterThan(0);
  budget.forgetSize(s);
  expect(budget.countsBefore(s)).toBeNull();
});

test("two sums added are the sum of all the turns, with the newer turns' context, also where one side has no count", () => {
  const { turns } = made(12);
  for (const k of [0, 1, 5, 11, 12]) {
    const sums = addSums(turnSums(turns, 0, k), turnSums(turns, k));
    expect(sumsStats(sums)).toEqual(sessionStats(turns));
  }
  // And the newer turns taken off again, also where only the ones before them have a count.
  for (const list of [turns, turns.map((t, i) => (i < 3 ? t : { ...t, usage: {}, usageLast: null }))]) {
    const old = lessSums(turnSums(list, 0, 9), turnSums(list, 5, 9));
    expect(sumsStats(addSums(old, turnSums(list, 5)))).toEqual(sessionStats(list));
  }
  const none = turnSums([]);
  expect(sumsStats(addSums(none, none))).toEqual(sessionStats([]));
});

// A chunk cut short half way: the same file is read from its top again, so the card keeps what
// was found at the file's end (budget.js oldLook), and what was let go is read, and counted, again.
test("a read of the same file that starts over keeps the newest prompt and counts the turns let go before only once", async () => {
  const s = made(30);
  const card = await cardOf(s);
  const look = Object.assign(budget.openLook(s, "read-1"), { peeked: true, mtime: T0, newest: { text: "prompt 29", ts: null } });
  cut(s, 12);
  expect(budget.countsBefore(s).turns).toBeGreaterThan(0);
  s.partial = true;
  card.v.restart(s, true, true);
  expect([s.turns.length, s.partial, budget.countsBefore(s), budget.lookOf(s) === look, look.newest.text]).toEqual([0, false, null, true, "prompt 29"]);
  Object.assign(s, { size: 1000, offset: 500 });
  add(s, 0, 20);
  cut(s, 5);
  add(s, 20, 30);
  expect(card.read()).toEqual(await cardOf(made(30)).then((c) => c.read()));
}, 30000);

// Counts the reads of one field of each turn: "sender" as the card's prompts read it, "tools" as
// every sum does. stop: the turn at which the draw is stopped, once, as Herdr stops one that takes
// too long.
function watched(s, key, { stop = -1 } = {}) {
  const seen = { n: 0 };
  for (const [i, t] of s.turns.entries()) {
    const x = t[key];
    let due = i === stop;
    Object.defineProperty(t, key, { configurable: true, enumerable: true, get() { seen.n++; if (due) { due = false; throw new Error("stopped"); } return x; } });
  }
  return seen;
}

test("a draw Herdr stops while it counts loses nothing: the next one goes on from there, with no walk over every turn of the list", async () => {
  const s = made(900);
  const card = await cardOf(s);
  card.v.counts = () => { throw new Error("every turn was looked at"); };
  const seen = watched(s, "sender", { stop: 700 });
  expect(() => card.read()).toThrow("stopped");
  expect(seen.n).toBeGreaterThan(600);
  seen.n = 0;
  expect(card.read()).toEqual(await cardOf(made(900)).then((c) => c.read()));
  expect(seen.n).toBeLessThan(350);
  // One more chunk: only what is new is counted.
  seen.n = 0;
  add(s, 900, 910);
  expect(card.read().turns).toBe(910);
  expect(seen.n).toBeLessThan(5);
}, 30000);

test("a trim does not start the counts over", async () => {
  const s = made(900);
  const card = await cardOf(s);
  card.read();
  cut(s, 500);
  const seen = watched(s, "sender");
  add(s, 900, 910);
  expect(card.read()).toEqual(await cardOf(made(910)).then((c) => c.read()));
  expect(seen.n).toBeLessThan(5);
}, 30000);

test("OpenCode's turns that come again with a read are all that is counted again", async () => {
  const oc = () => newSession("ses_madeup1", "/made/up/opencode.db#ses_madeup1");
  const s = add(oc(), 0, 900);
  apply(s, { k: "settle", id: "a1" });
  add(s, 900, 908);
  const card = await cardOf(s);
  card.read();
  const seen = watched(s, "sender");
  rewindTail(s);
  add(s, 900, 910);
  expect(card.read()).toEqual(await cardOf(add(oc(), 0, 910)).then((c) => c.read()));
  expect(seen.n).toBeLessThan(20);
}, 30000);

test("a long count takes several draws, each a few ms, and the card asks for the next one itself", async () => {
  const s = made(1500);
  const card = await cardOf(s);
  const { v } = card;
  const real = performance.now;
  // Each look at the clock is 2 ms later.
  let at = real.call(performance);
  performance.now = () => (at += 2);
  const drawn = [];
  try {
    for (let i = 0; i < 20 && v.opening.v == null; i++) drawn.push(v.openInfo(s).tools);
  } finally { performance.now = real; }
  expect(drawn.length).toBeGreaterThan(2);
  expect(drawn).toEqual([...drawn].sort((a, b) => a - b));
  expect(drawn[1]).toBeLessThan(1500);
  expect(drawn.at(-1)).toBe(1500);
  expect(card.held()).toEqual(await cardOf(made(1500)).then((c) => c.read()));
  // As a pane draws it: a count that is not at its end asks for a frame, one that is does not.
  for (const more of [true, false]) {
    const cx = makeCx();
    let asked = 0;
    v.after = (_cx, _ms, fn) => { asked += 1; fn({ notify() {} }); };
    if (more) v.countRead = () => ({ turns: 1, prompts: 1, sums: turnSums([]), model: null, more: true });
    else delete v.countRead;
    v.opening.v = null;
    v.openCover(theme, s, cx);
    expect([more, asked]).toEqual([more, more ? 1 : 0]);
  }
}, 30000);

test("an old turn whose end the file never gave does not have every draw walk the turns after it", async () => {
  const open = () => { const x = made(900); x.turns[100].done = false; return x; };
  const s = open();
  const card = await cardOf(s);
  const all = card.read();
  expect(all).toEqual(await cardOf(made(900)).then((c) => c.read()));
  const seen = watched(s, "sender");
  const summed = watched(s, "tools");
  add(s, 900, 910);
  expect(card.read().turns).toBe(910);
  expect(seen.n).toBeLessThan(300);
  // By the card's count and by the sum for the status line.
  expect(summed.n).toBeLessThan(500);
}, 30000);

test("the model is known from any turn counted, and is no other file's", async () => {
  const s = made(300);
  for (const t of s.turns.slice(10)) t.model = null;
  const card = await cardOf(s);
  card.read();
  expect(card.v.openInfo(s).model).toBe(s.turns[9].model);
  for (const t of s.turns) t.model = null;
  const other = await cardOf(Object.assign(made(3), { turns: s.turns.slice(0, 3) }));
  other.v.opening.stats = { model: "of-the-file-before" };
  other.read();
  expect(other.v.opening.stats.model).toBe(null);
}, 30000);

test("new sender rules while the session is read count its prompts again", async () => {
  const s = made(300);
  const card = await cardOf(s);
  const { v } = card;
  const before = card.read().prompts;
  v.senders = [{ re: /^prompt 1/, name: "helper" }];
  for (const t of s.turns) if (t.sender.kind === "you" && t.n % 2) t.sender = { kind: "peer" };
  s.version += 1;
  const { senders } = v;
  v.senders = s.senders;
  v.remark(null);
  v.senders = senders;
  // Also where a draw came between two slices of it, and the version is the same after.
  expect(v.opening.v).toBe(null);
  const now = card.read().prompts;
  expect(now).toBeLessThan(before);
  expect(now).toBe(s.turns.filter(budget.isPrompt).length);
}, 30000);

test("turns let go of as a peer's messages count as prompts when they come back after the rule is gone", async () => {
  const s = newSession("made-up-rule", "/made/up/rule.jsonl");
  for (let i = 0; i < 30; i++) {
    const ts = new Date(T0 + i * 60000).toISOString();
    for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "t", t: `reply ${i}` }, { k: "d", ms: 1000 }]) apply(s, { ...e, ts });
  }
  budget.measure(s);
  const first = s.turns.slice(0, 10);
  const you = first.map((t) => t.sender);
  for (const t of first) t.sender = { kind: "peer" };
  const card = await cardOf(s);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 20 });
  expect(budget.cutHead(s, 10)).toBe(10);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 20 });
  // The rule is taken away, and they come back in two pages, each turn marked anew. The ones still
  // gone count as they were let go.
  first.forEach((t, i) => { t.sender = you[i]; });
  expect(budget.growHead(s, first.slice(4))).toBe(6);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 26 });
  expect(budget.growHead(s, first.slice(0, 4))).toBe(4);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 30 });
}, 30000);

test("prompts among the turns still let go of stay counted when a peer's messages come back as prompts", async () => {
  const s = newSession("made-up-rule", "/made/up/rule.jsonl");
  for (let i = 0; i < 30; i++) {
    const ts = new Date(T0 + i * 60000).toISOString();
    for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "t", t: `reply ${i}` }, { k: "d", ms: 1000 }]) apply(s, { ...e, ts });
  }
  budget.measure(s);
  const first = s.turns.slice(0, 10);
  const you = first.map((t) => t.sender);
  // Five of the first ten are a peer's. They go in two steps.
  for (const i of [1, 3, 5, 6, 9]) first[i].sender = { kind: "peer" };
  const card = await cardOf(s);
  expect(budget.cutHead(s, 3)).toBe(3);
  expect(budget.cutHead(s, 7)).toBe(7);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 25 });
  // The rule is taken away, and the turns from 5 on come back: two of the four still gone were counted.
  first.forEach((t, i) => { t.sender = you[i]; });
  expect(budget.growHead(s, first.slice(4))).toBe(6);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 28 });
  expect(budget.growHead(s, first.slice(1, 4))).toBe(3);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 30 });
  // Let go of and brought back between two draws, more of them gone than at the last one.
  const s2 = newSession("made-up-rule", "/made/up/rule.jsonl");
  for (let i = 0; i < 30; i++) for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "t", t: "reply" }, { k: "d", ms: 1000 }]) apply(s2, { ...e, ts: new Date(T0 + i * 60000).toISOString() });
  budget.measure(s2);
  const card2 = await cardOf(s2);
  const four = s2.turns.slice(0, 4);
  expect(budget.cutHead(s2, 4)).toBe(4);
  expect(card2.read()).toMatchObject({ turns: 30, prompts: 30 });
  for (const t of four.slice(1)) t.sender = { kind: "peer" };
  expect(budget.growHead(s2, four.slice(1))).toBe(3);
  expect(budget.cutHead(s2, 6)).toBe(6);
  expect(card2.read()).toMatchObject({ turns: 30, prompts: 27 });
  // Let go of again, under today's rules.
  expect(budget.cutHead(s, 5)).toBe(5);
  expect(budget.growHead(s, first.slice(0, 6))).toBe(6);
  expect(card.read()).toMatchObject({ turns: 30, prompts: 30 });
}, 30000);

// The status line and the header's tooltip sum the turns held for the first draw of the list.
test("the sums the list's first draw needs are made while the card shows, and a stopped sum goes on", async () => {
  const s = made(900);
  const card = await cardOf(s);
  card.read();
  const seen = watched(s, "tools");
  s.loaded = true;
  s.version += 1;
  const want = sessionStats(made(900).turns);
  expect(card.v.statusStats()).toMatchObject(want);
  expect(card.v.bindingTip()).toContain("tokens");
  expect(seen.n).toBeLessThan(5);
  // After a trim and as many new turns, the sum is of the turns held now.
  const c = made(300);
  const other = await cardOf(c);
  other.read();
  cut(c, 200);
  add(c, 300, 500);
  expect(c.turns.length).toBeGreaterThan(300);
  expect(other.v.heldSums(c).stats).toEqual(sessionStats(c.turns));
  expect(other.v.statusStats()).toMatchObject(sessionStats(made(500).turns));
  // With nothing summed before: a stop at turn 700 costs one step.
  card.v.statusMemo = null;
  const again = watched(s, "tools", { stop: 700 });
  expect(() => card.v.statusStats()).toThrow("stopped");
  again.n = 0;
  expect(card.v.statusStats()).toMatchObject(want);
  expect(again.n).toBeLessThan(300);
  // The card is not at its end while they are not: the next draw goes on.
  card.v.statusMemo = null;
  s.version += 1;
  const real = performance.now;
  let at = real.call(performance);
  performance.now = () => (at += 2);
  let draws = 0;
  try { do { card.v.openInfo(s); draws += 1; } while (card.v.opening.v == null && draws < 50); } finally { performance.now = real; }
  expect(draws).toBeGreaterThan(2);
  expect(card.v.statusMemo.stable).toBe(899);
}, 30000);
