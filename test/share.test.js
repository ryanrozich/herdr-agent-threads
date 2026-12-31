// bun test: one copy of a session per window (budget.js holdSession). Panes that show one
// transcript share one parsed session: one pane reads it, the others follow its turns and keep
// their own rows, keys and place, and the window's budget counts the copy once.
import { test, expect } from "bun:test";
import {
  BUDGET, BASE_WEIGHT, VIEW_WEIGHT, PANE_WEIGHT, GHOST_MS, sessionBytes, tailOf, windowState, windowBytes, holdersOf,
  joinWindow, holdSession, claimRead, readerOf, heldElsewhere, pruneWindow, releaseOlder,
} from "../mods/agent-threads/budget.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { fixture, H, makeCx, settle, setup, Threads, unsliced, until } from "./render-harness.js";

setup();

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const PAD = " xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const turnEvents = (i) => [{ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}${PAD}` }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 }];
const phantom = (bytes) => { const e = { gen: null, ref: null, kind: "chat", bytes, pane: null, beat: Date.now() }; windowState().panes.add(e); return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = (p) => { for (const x of p.cx.everies) if (x.ms === 1000) x.fn(p.cx); };

// The extractor's answers for made-up sessions of n turns, `per` bytes each, by file; every call
// is kept as [file, offset, chunk].
function fakeReader(sessions, per = 1000, delay = 0) {
  const st = { asked: [] };
  H.extractHook = async (args) => {
    const n = sessions[args[1]];
    if (n == null) return null;
    const off = Number(args[2]);
    const chunk = Number(args[3]);
    st.asked.push([args[1], off, chunk]);
    await sleep(delay);
    const a = Math.floor(off / per);
    const b = Math.min(n, Math.floor((off + chunk) / per));
    const lines = [{ k: "file", size: n * per }, { k: "chunk", used: Math.max(0, b - a) * per }];
    for (let i = a; i < b; i++) lines.push(...turnEvents(i));
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  return st;
}
// A pane on file, with props (view: "pinned" or "trajectory" for a side pane).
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
const callsOf = (st, file) => st.asked.filter((x) => x[0] === file).map((x) => x[1]);
// A pane just opened: whether its settings read and its folder's names lookup are done (the
// lookup adds the folder's transcripts to known, where adopt put this one before this is
// called), and what any of its first tasks threw.
function firstTasks(p) {
  const errors = [];
  for (const t of p.cx.pending) t?.catch?.((e) => errors.push(String(e)));
  const known = p.v.known;
  const add = known.add.bind(known);
  let named = false;
  known.add = (x) => { named = true; return add(x); };
  return { errors, done: () => Boolean(named && p.v.prefsLoaded) };
}
// Closes a pane once its first tasks (the settings read, the folder's names for its watch) are
// done: the harness's tasks outlive a closed pane, which Herdr's never do, and one that wakes
// after the close finds the pane emptied.
async function closeQuiet(p) {
  await until(() => p.v.prefsLoaded && p.v.watched != null, "the pane's first tasks");
  await sleep(30);
  p.v.close();
}

test("a Chat, a Pinned and a Trajectory pane on one transcript share one session, and the window counts it once", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const asked = st.asked.length;
  const pin = openPane(file, { view: "pinned" });
  const traj = openPane(file, { view: "trajectory" });
  await settle(pin.v);
  await settle(traj.v);
  const s = chat.v.current();
  expect(s.turns.length).toBe(60);
  expect(pin.v.current()).toBe(s);
  expect(traj.v.current()).toBe(s);
  expect(holdersOf(s)).toBe(3);
  // The side panes found it read in full: no call of their own.
  expect(st.asked.length).toBe(asked);
  // Once, at the session's weight and each pane's view of it.
  const w = BASE_WEIGHT + VIEW_WEIGHT.chat + VIEW_WEIGHT.pinned + VIEW_WEIGHT.trajectory;
  expect(Math.abs(windowBytes() - sessionBytes(s, w))).toBeLessThan(2);
  const apart = sessionBytes(s, PANE_WEIGHT.chat) + sessionBytes(s, PANE_WEIGHT.pinned) + sessionBytes(s, PANE_WEIGHT.trajectory);
  expect(windowBytes()).toBeLessThan(apart * 0.6);
  // Each pane's own sum is the whole copy: none of it is outside the window's.
  for (const p of [chat, pin, traj]) expect(Math.abs(p.v.heldBytes() - windowBytes())).toBeLessThan(2);
  // One pane alone weighs what it did before the copy was shared.
  expect(BASE_WEIGHT + VIEW_WEIGHT.pinned).toBeCloseTo(PANE_WEIGHT.pinned, 5);
  for (const p of [chat, pin, traj]) expect(() => p.v.render(p.cx)).not.toThrow();
}, 20000);

test("a side pane opened while the Chat reads makes no extractor call: every offset is asked once, and it follows to the end", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 1000 }, 16000, 10);
  const chat = openPane(file);
  await until(() => chat.v.current()?.offset > 0, "the Chat's first chunk");
  const s = chat.v.current();
  expect(s.loaded).toBeFalsy();
  const pin = openPane(file, { view: "pinned" });
  expect(pin.v.current()).toBe(s);
  await until(() => pin.v.readFollowing, "the Pinned pane following");
  await settle(chat.v, 800);
  await settle(pin.v, 800);
  expect(s.turns.length).toBe(1000);
  const offs = callsOf(st, file);
  expect(new Set(offs).size).toBe(offs.length);
  expect(pin.v.reading).toBeFalsy();
  // Its next draw follows the read: the newest turn, as the Chat's own read ends.
  pin.v.render(pin.cx);
  expect(pin.v.shareSeen?.n).toBe(1000);
}, 60000);

test("the reading pane closes mid-read: the session stays whole for the other pane, which goes on from where it was", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 1000 }, 16000, 10);
  const chat = openPane(file);
  await until(() => chat.v.current()?.offset > 0, "the Chat's first chunk");
  const s = chat.v.current();
  const pin = openPane(file, { view: "pinned" });
  await until(() => pin.v.readFollowing, "the Pinned pane following");
  await until(() => chat.v.prefsLoaded && chat.v.watched != null, "the Chat's first tasks");
  chat.v.close();
  expect(chat.v.forgotten).toBe(true);
  expect(s.file).toBe(file);
  expect(holdersOf(s)).toBe(1);
  // Its 1 s timer sees no reader and reads on.
  for (let i = 0; i < 400 && !(s.loaded && !pin.v.reading); i++) { tick(pin); await sleep(25); }
  expect(s.loaded).toBe(true);
  expect(pin.v.reading).toBeFalsy();
  // A chunk the Chat had half applied is read again from the top (read: s.partial).
  expect(pin.v.current()).toBe(s);
  expect(s.turns.length).toBe(1000);
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 1000 }, (_, i) => i + 1));
  expect(callsOf(st, file).length).toBeGreaterThan(1);
}, 60000);

test("a trim of the shared session moves every pane's keys and rows with their turns", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  // A second Threads pane on the same terminal follows it, rows and all; a Trajectory too.
  const other = openPane(file);
  const traj = openPane(file, { view: "trajectory" });
  await settle(other.v);
  await settle(traj.v);
  const s = chat.v.current();
  expect(other.v.current()).toBe(s);
  const t = s.turns[58];
  for (const p of [chat, other, traj]) { p.v.sel = "0:59"; p.v.open.add("0:59"); p.v.follow = false; }
  other.v.rows();
  expect(other.v.baseRows.some((r) => r.turn === t)).toBe(true);
  // The window just full, and the transcript grows: the Chat's read trims the copy.
  phantom(BUDGET - windowBytes() - 1);
  fakeReader({ [file]: 70 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  const tail = tailOf(s);
  expect(tail).not.toBeNull();
  expect(tail.of).toBe(70);
  expect(s.turns).toContain(t);
  expect(t.n).toBeLessThan(59);
  for (const p of [chat, other, traj]) {
    expect(p.v.sel).toBe(`0:${t.n}`);
    expect(p.v.open.has(`0:${t.n}`)).toBe(true);
    expect(p.v.current()).toBe(s);
  }
  // The follower's rows on screen are the tail's, under the new numbers, until its rebuild.
  const kept = new Set(s.turns);
  const rows = other.v.baseRows ?? [];
  for (const r of rows) if (r.turn && r.si === 0) expect(kept.has(r.turn)).toBe(true);
  const row = rows.find((r) => r.turn === t && r.key === `0:${t.n}`);
  expect(row).toBeTruthy();
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  for (const p of [chat, other, traj]) expect(() => p.v.render(p.cx)).not.toThrow();
}, 20000);

test("a /clear in a Chat with a Pinned pane: both move to one copy of the new session and keep one copy of the old one", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const st = fakeReader({ [f1]: 30, [f2]: 400 }, 16000, 5);
  const chat = openPane(f1);
  await settle(chat.v);
  const pin = openPane(f1, { view: "pinned" });
  await settle(pin.v);
  const old = chat.v.current();
  expect(pin.v.current()).toBe(old);
  const r = { kind: "found", id: "made-up-second", file: f2, live: true };
  chat.v.adopt(r, chat.cx);
  await until(() => chat.v.current()?.offset > 0, "the Chat's first chunk of the new session");
  pin.v.adopt(r, pin.cx);
  await settle(chat.v, 800);
  await settle(pin.v, 800);
  const s = chat.v.current();
  expect(s).not.toBe(old);
  expect(pin.v.current()).toBe(s);
  expect(chat.v.sessions).toEqual([old, s]);
  expect(pin.v.sessions).toEqual([old, s]);
  expect(s.turns.length).toBe(400);
  const offs = callsOf(st, f2);
  expect(new Set(offs).size).toBe(offs.length);
  const w = BASE_WEIGHT + VIEW_WEIGHT.chat + VIEW_WEIGHT.pinned;
  expect(Math.abs(windowBytes() - sessionBytes(old, w) - sessionBytes(s, w))).toBeLessThan(2);
  pin.v.render(pin.cx);
  expect(pin.v.shareSeen?.s).toBe(s);
}, 60000);

test("the last pane on a session empties it as it closes; one that closes before it leaves it whole", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = chat.v.current();
  const turns = s.turns;
  await closeQuiet(chat);
  expect(turns.length).toBe(60);
  expect(pin.v.current()).toBe(s);
  expect(Math.abs(windowBytes() - sessionBytes(s, BASE_WEIGHT + VIEW_WEIGHT.pinned))).toBeLessThan(2);
  await closeQuiet(pin);
  expect(turns.length).toBe(0);
  expect(windowState().shared.size).toBe(0);
  expect(windowBytes()).toBe(0);
}, 20000);

// What a pane's view of s adds: its weight times the session's fixed bytes.
const viewOf = (s, kind) => VIEW_WEIGHT[kind] * (sessionBytes(s, 1) - sessionBytes(s, 0));

test("a Chat that joins a Pinned pane's copy, read in full, past the budget trims it with no call of its own", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 60 });
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  phantom(BUDGET - windowBytes() - Math.floor(viewOf(s, "chat") / 2));
  const asked = st.asked.length;
  const chat = openPane(file);
  await settle(chat.v);
  expect(chat.v.current()).toBe(s);
  expect(pin.v.current()).toBe(s);
  expect(st.asked.length).toBe(asked);
  expect(tailOf(s)?.of).toBe(60);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  expect(pin.v.refused).toBeFalsy();
  for (const p of [chat, pin]) expect(() => p.v.render(p.cx)).not.toThrow();
}, 20000);

// A Chat after n - 1 /clears, a session of 60 turns each, in a window with room for `fit` of them.
// others(files[0]) opens other panes on the first session; last: the newest session's turns.
async function afterClears(n, fit, others = () => [], last = 60) {
  const files = Array.from({ length: n }, (_, i) => fixture("--only", String((i % 5) + 1)));
  const sizes = Object.fromEntries(files.map((f, i) => [f, i === n - 1 ? last : 60]));
  fakeReader(sizes, 16000);
  const chat = openPane(files[0]);
  await settle(chat.v);
  const one = windowBytes();
  const more = await others(files[0]);
  phantom(BUDGET - (windowBytes() - one) - Math.floor(one * fit));
  const { id } = chat.v.current(); // the one every pane opened on a file has
  for (let i = 1; i < n; i++) {
    chat.v.adopt({ kind: "found", id, file: files[i], live: true }, chat.cx);
    await settle(chat.v, 800);
  }
  return { chat, more, files, sizes, kept: chat.v.sessions.map((s) => s.turns.length) };
}

test("after several /clear past the budget the session in use keeps every turn, and the oldest sessions are cut first", async () => {
  const { chat, kept } = await afterClears(7, 3.5);
  expect(kept.length).toBe(7);
  expect(kept.slice(-2)).toEqual([60, 60]);
  expect(kept.slice(0, 3)).toEqual([1, 1, 1]);
  expect(kept).toEqual([...kept].sort((a, b) => a - b));
  expect(tailOf(chat.v.current())).toBeNull();
  expect(tailOf(chat.v.sessions[0])).toEqual({ shown: 1, of: 60 });
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  expect(() => chat.v.render(chat.cx)).not.toThrow();
}, 60000);

test("a session another pane shows as its current one is not cut for a /clear in this pane", async () => {
  const { chat, more: [other], kept } = await afterClears(6, 3.5, async (file) => {
    const p = openPane(file);
    await settle(p.v);
    return [p];
  });
  expect(other.v.current()).toBe(chat.v.sessions[0]);
  expect(kept[0]).toBe(60);
  expect(tailOf(other.v.current())).toBeNull();
  expect(kept[1]).toBe(1);
  expect(kept.at(-1)).toBe(60);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 60000);

test("a Chat whose /clear joins a copy another pane has read, past the budget, cuts its older session and not that copy", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 60, [f2]: 60 });
  const chat = openPane(f1);
  await settle(chat.v);
  const pin = openPane(f2, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  phantom(BUDGET - windowBytes() - 1);
  chat.v.adopt({ kind: "found", id: s.id, file: f2, live: true }, chat.cx);
  await settle(chat.v);
  expect(chat.v.current()).toBe(s);
  expect(s.turns.length).toBe(60);
  expect(tailOf(chat.v.sessions[0])?.of).toBe(60);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 20000);

// A side pane opened after the /clears holds only the session in use: which pane reads its new
// turns, or joins, does not decide what is cut.
for (const [who, view] of [["the Chat", "pinned"], ["an Inspector", "trajectory"], ["a Pinned pane", "pinned"]]) {
  test(`after several /clear, new turns read by ${who} past the budget cut the older sessions, not the one in use`, async () => {
    const { chat, files, sizes } = await afterClears(4, 3.3, undefined, 2);
    const side = openPane(files[3], { view });
    await settle(side.v);
    expect(side.v.sessions).toEqual([chat.v.current()]);
    const reader = who === "the Chat" ? chat : side;
    for (let n = 12; n <= 62; n += 10) {
      sizes[files[3]] = n;
      reader.v.read(reader.cx);
      await sleep(20);
      await settle(reader.v, 800);
    }
    const kept = chat.v.sessions.map((s) => s.turns.length);
    expect(kept.at(-1)).toBe(62);
    expect(kept[0]).toBe(1);
    expect(kept).toEqual([...kept].sort((a, b) => a - b));
    expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
    for (const p of [chat, side]) expect(() => p.v.render(p.cx)).not.toThrow();
  }, 60000);
}

for (const view of ["pinned", "trajectory"]) {
  test(`a ${view} pane opened after several /clear, past the budget, cuts the Chat's older sessions, not the one in use`, async () => {
    const { chat, files, kept } = await afterClears(4, 6);
    expect(kept).toEqual([60, 60, 60, 60]);
    phantom(BUDGET - windowBytes() - 1);
    const side = openPane(files[3], { view });
    await settle(side.v);
    expect(side.v.current()).toBe(chat.v.current());
    const now = chat.v.sessions.map((s) => s.turns.length);
    expect(now.at(-1)).toBe(60);
    expect(now[0]).toBeLessThan(60);
    expect(now).toEqual([...now].sort((a, b) => a - b));
    expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  }, 60000);
}

test("a reader that holds only the last older session still has the oldest of the other pane's go first", async () => {
  const { chat, files, sizes } = await afterClears(4, 3.8, undefined, 2);
  const two = openPane(files[2]);
  await settle(two.v);
  two.v.adopt({ kind: "found", id: chat.v.current().id, file: files[3], live: true }, two.cx);
  await settle(two.v);
  expect(two.v.sessions).toEqual(chat.v.sessions.slice(2));
  for (let n = 12; n <= 62; n += 10) {
    sizes[files[3]] = n;
    two.v.read(two.cx);
    await sleep(20);
    await settle(two.v, 800);
  }
  const kept = chat.v.sessions.map((s) => s.turns.length);
  expect(kept[0]).toBe(1);
  expect(kept.slice(2)).toEqual([60, 62]);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 60000);

test("a side pane that joins past the budget stands back alone, the pane already on it keeps it, and Retry takes the copy back once there is room", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 60 });
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  const room = phantom(BUDGET - windowBytes() - Math.floor(viewOf(s, "trajectory") / 2));
  const traj = openPane(file, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(traj.v.refusedNow()).toBe(true);
  expect(traj.v.current()).not.toBe(s);
  expect(traj.v.current().turns.length).toBe(0);
  expect(pin.v.refused).toBeFalsy();
  expect(pin.v.current()).toBe(s);
  expect(s.turns.length).toBe(60);
  expect(tailOf(s)).toBeNull();
  expect(holdersOf(s)).toBe(1);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  for (const p of [pin, traj]) expect(() => p.v.render(p.cx)).not.toThrow();
  // Room made: Retry follows the Pinned pane's copy, with no call.
  windowState().panes.delete(room);
  const asked = st.asked.length;
  traj.v.retryRead(traj.cx);
  expect(traj.v.current()).toBe(s);
  expect(traj.v.refused).toBeNull();
  expect(holdersOf(s)).toBe(2);
  expect(st.asked.length).toBe(asked);
  expect(() => traj.v.render(traj.cx)).not.toThrow();
}, 20000);

test("a Trajectory opened while the Chat reads follows it: no call of its own, a heading for every turn, and again after a trim", async () => {
  const file = fixture("--only", "1");
  const st = fakeReader({ [file]: 200 }, 16000, 10);
  const chat = openPane(file);
  await until(() => chat.v.current()?.offset > 0, "the Chat's first chunk");
  const s = chat.v.current();
  const traj = openPane(file, { view: "trajectory" });
  expect(traj.v.current()).toBe(s);
  await until(() => traj.v.readFollowing, "the Trajectory following");
  expect(traj.v.unread()).toBe(true);
  await settle(chat.v, 800);
  await settle(traj.v, 800);
  const offs = callsOf(st, file);
  expect(new Set(offs).size).toBe(offs.length);
  expect(traj.v.unread()).toBe(false);
  const heads = () => traj.v.ledger().rows.filter((r) => r.kind === "trh").map((r) => r.key);
  expect(() => traj.v.render(traj.cx)).not.toThrow();
  expect(heads().length).toBe(200);
  expect(heads().at(-1)).toBe("0:200");
  // The window just full, and the transcript grows: the Chat's read trims the copy, and the
  // Trajectory's ledger is the tail's, under the new numbers.
  phantom(BUDGET - windowBytes() - 1);
  fakeReader({ [file]: 220 }, 16000);
  chat.v.read(chat.cx);
  await settle(chat.v, 800);
  expect(tailOf(s)?.of).toBe(220);
  expect(traj.v.current()).toBe(s);
  expect(traj.v.refused).toBeFalsy();
  expect(() => traj.v.render(traj.cx)).not.toThrow();
  expect(heads().length).toBe(s.turns.length);
  expect(heads().at(-1)).toBe(`0:${s.turns.length}`);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 60000);

test("a Pinned pane beside a Chat being trimmed keeps the copy, and each pane's keys move by its own place for the session", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 5, [f2]: 60 });
  const chat = openPane(f1);
  await settle(chat.v);
  const pin = openPane(f2, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  // The agent's /clear: the Chat moves to the session the Pinned pane shows.
  chat.v.adopt({ kind: "found", id: s.id, file: f2, live: true }, chat.cx);
  expect(chat.v.sessions.length).toBe(2);
  expect(chat.v.current()).toBe(s);
  const t = s.turns[58];
  chat.v.sel = "1:59";
  pin.v.sel = "0:59";
  for (const p of [chat, pin]) p.v.follow = false;
  phantom(BUDGET - windowBytes() - 1);
  fakeReader({ [f1]: 5, [f2]: 70 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  expect(tailOf(s)?.of).toBe(70);
  expect(s.turns).toContain(t);
  expect(t.n).toBeLessThan(59);
  expect(pin.v.refused).toBeFalsy();
  expect(pin.v.current()).toBe(s);
  expect(chat.v.sel).toBe(`1:${t.n}`);
  expect(pin.v.sel).toBe(`0:${t.n}`);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
  for (const p of [chat, pin]) expect(() => p.v.render(p.cx)).not.toThrow();
}, 20000);

// A side pane's whole read of file, then closed: the copy's estimate stays for the next read to
// be judged by (budget.js noteFile), with its cost and a Trajectory's view of it.
async function measured(file) {
  const a = openPane(file, { view: "pinned" });
  await settle(a.v, 800);
  const s = a.v.current();
  const out = { cost: windowBytes(), view: viewOf(s, "trajectory"), n: s.turns.length };
  await closeQuiet(a);
  expect(windowBytes()).toBe(0);
  return out;
}

test("a Trajectory that joins a Pinned pane mid-read stands back once the read passes the budget, and the Pinned pane reads on to the end", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 200 }, 16000);
  const m = await measured(file);
  phantom(BUDGET - m.cost - Math.floor(m.view / 2));
  const st = fakeReader({ [file]: 200 }, 16000, 10);
  const pin = openPane(file, { view: "pinned" });
  await until(() => pin.v.current()?.offset > 0, "the Pinned pane's first chunk");
  const s = pin.v.current();
  const traj = openPane(file, { view: "trajectory" });
  expect(traj.v.current()).toBe(s);
  await until(() => traj.v.refused, "the Trajectory standing back");
  await settle(pin.v, 800);
  expect(traj.v.refusedNow()).toBe(true);
  expect(traj.v.current()).not.toBe(s);
  expect(pin.v.refused).toBeFalsy();
  expect(s.turns.length).toBe(200);
  expect(tailOf(s)).toBeNull();
  expect(holdersOf(s)).toBe(1);
  const offs = callsOf(st, file);
  expect(new Set(offs).size).toBe(offs.length);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 60000);

test("a Trajectory that joins before any of the session is read stands back at once when the Pinned pane would fit alone, with no call", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const m = await measured(file);
  phantom(BUDGET - m.cost - Math.floor(m.view / 2));
  // The Pinned pane's first call is held, so the session is still at its top when the
  // Trajectory opens on it.
  let release = null;
  const held = new Promise((r) => { release = r; });
  const st = fakeReader({ [file]: 60 });
  const inner = H.extractHook;
  H.extractHook = async (args) => { await held; return inner(args); };
  const pin = openPane(file, { view: "pinned" });
  await until(() => st.asked.length === 0 && pin.v.readWaiting, "the Pinned pane's call");
  const s = pin.v.current();
  expect(s.offset).toBe(0);
  const traj = openPane(file, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(traj.v.current()).not.toBe(s);
  expect(holdersOf(s)).toBe(1);
  release();
  await settle(pin.v);
  expect(pin.v.refused).toBeFalsy();
  expect(s.turns.length).toBe(60);
  // One pane read it: each offset asked once, from the top.
  const offs = callsOf(st, file);
  expect(offs[0]).toBe(0);
  expect(new Set(offs).size).toBe(offs.length);
}, 20000);

test("a follower that is not following notes a turn that came with the chunk that trimmed the copy", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  const s = chat.v.current();
  other.v.follow = false;
  other.v.sel = "0:30";
  other.v.followShared(other.cx);
  expect(other.v.shareSeen?.n).toBe(60);
  expect(other.v.unseen).toBeFalsy();
  phantom(BUDGET - windowBytes() - 1);
  fakeReader({ [file]: 70 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  expect(tailOf(s)?.of).toBe(70);
  // What it last saw moved with the trim, so the new turn is told from the old ones.
  expect(other.v.shareSeen?.n).toBe(60 - tailOf(s).of + tailOf(s).shown);
  expect(other.v.followShared(other.cx)).toBe(true);
  expect(other.v.unseen).toBe("pending");
}, 20000);

// Both panes are told of a new turn. The one that reads it first asks the other to draw (tellSharers),
// and the other's own read can start before that draw.
for (const view of ["pinned", "trajectory"]) {
  test(`a Chat whose own read starts just after a ${view} pane read the new turn follows to it`, async () => {
    const file = fixture("--only", "1");
    fakeReader({ [file]: 60 });
    const chat = openPane(file);
    await settle(chat.v);
    const side = openPane(file, { view });
    await settle(side.v);
    chat.v.render(chat.cx);
    expect([chat.v.follow, chat.v.sel]).toEqual([true, "0:60"]);
    fakeReader({ [file]: 61 });
    side.v.read(side.cx);
    await settle(side.v);
    expect(chat.v.current().turns.length).toBe(61);
    chat.v.read(chat.cx);
    await settle(chat.v);
    chat.v.render(chat.cx);
    expect([chat.v.follow, chat.v.sel]).toEqual([true, "0:61"]);
  }, 20000);
}

test("a Chat scrolled up whose own read starts just after another pane read the new turn notes it, and stays", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const side = openPane(file, { view: "pinned" });
  await settle(side.v);
  chat.v.render(chat.cx);
  chat.v.follow = false;
  chat.v.sel = "0:30";
  expect(chat.v.unseen).toBeFalsy();
  fakeReader({ [file]: 61 });
  side.v.read(side.cx);
  await settle(side.v);
  chat.v.read(chat.cx);
  await settle(chat.v);
  expect([chat.v.sel, chat.v.unseen]).toEqual(["0:30", "pending"]);
}, 20000);

test("a read that stops twice after a part of it came in is an error, also with another pane on the session", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const side = openPane(file, { view: "pinned" });
  await settle(side.v);
  chat.v.render(chat.cx);
  const s = chat.v.current();
  // No call comes back from here, and each read had moved the session before it stopped.
  H.extractHook = () => new Promise(() => {});
  chat.v.read(chat.cx);
  const seen = [];
  for (let i = 0; i < 2; i++) {
    s.version++;
    chat.v.render(chat.cx);
    Object.assign(chat.v, { lastTick: Date.now(), readBeat: Date.now() - 3600000 });
    chat.v.watchRead(chat.cx);
    seen.push(s.error ?? null);
  }
  expect(seen).toEqual([null, "The read stopped before it finished."]);
}, 20000);

test("a refused or stood-back pane's header says the session is too large, not that it is reading", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  expect(pin.v.headerText()).not.toStartWith("Reading");
  // Stood back beside the Pinned pane.
  const room = phantom(BUDGET - windowBytes() - Math.floor(viewOf(s, "trajectory") / 2));
  const traj = openPane(file, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(traj.v.headerText()).toBe("Too large");
  // Retry with room: the header is the session's again.
  windowState().panes.delete(room);
  traj.v.retryRead(traj.cx);
  expect(traj.v.headerText()).not.toBe("Too large");
  // Refused alone: a Pinned pane on another transcript, with the window full, lets it go after
  // its first chunk. (No pane here closes: the harness's tasks outlive a closed pane, which
  // Herdr's never do.)
  await settle(traj.v);
  const other = fixture("--only", "2");
  fakeReader({ [file]: 60, [other]: 60 });
  phantom(BUDGET - windowBytes() - 1);
  const again = openPane(other, { view: "pinned" });
  await until(() => again.v.refused, "the Pinned pane refusing");
  expect(again.v.current().loaded).toBeFalsy();
  expect(again.v.headerText()).toBe("Too large");
  again.v.report();
  expect(H.state.shared["threads.debug"]["t4:pinned"].header).toBe("Too large");
}, 20000);

test("a read stays with a live pane that shares a Herdr pane id with a newer one, and passes to the newer one once the older stops beating", () => {
  const a = {};
  const b = {};
  const ea = joinWindow(a, "chat");
  const eb = joinWindow(b, "chat");
  ea.pane = "p2";
  eb.pane = "p2";
  const make = () => newSession("s", "/x/s.jsonl");
  const s = holdSession(ea, "s", "/x/s.jsonl", make);
  expect(holdSession(eb, "s", "/x/s.jsonl", make)).toBe(s);
  const now = Date.now();
  ea.beat = now;
  eb.beat = now;
  expect(claimRead(ea, s, 1, now)).toBe(true);
  // Two Chats on one terminal: the older one still beats, so it keeps its read.
  expect(claimRead(eb, s, 1, now)).toBe(false);
  expect(readerOf(s)).toBe(a);
  // A reload replaced it: its timer stopped.
  ea.beat = now - 2 * GHOST_MS;
  expect(claimRead(eb, s, 2, now)).toBe(true);
  expect(readerOf(s)).toBe(b);
});

test("a read the watchdog gives up on lets go of its session, and the pane following it reads on", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 200 }, 16000);
  const inner = H.extractHook;
  let first = true;
  // The Chat's first call never returns.
  H.extractHook = async (args) => { if (first) { first = false; return new Promise(() => {}); } return inner(args); };
  const chat = openPane(file);
  await until(() => chat.v.readWaiting, "the Chat's call");
  const s = chat.v.current();
  const pin = openPane(file, { view: "pinned" });
  await until(() => pin.v.readFollowing, "the Pinned pane following");
  expect(readerOf(s)).toBe(chat.v);
  // The second stall in a row: the watchdog shows the error and stops the read.
  chat.v.readStalls = 1;
  chat.v.lastTick = Date.now();
  chat.v.readBeat = Date.now() - 3600000;
  chat.v.watchRead(chat.cx);
  expect(chat.v.reading).toBe(false);
  expect(readerOf(s)).toBeNull();
  for (let i = 0; i < 400 && !(s.loaded && !pin.v.reading); i++) { tick(pin); await sleep(25); }
  expect(s.loaded).toBe(true);
  expect(s.turns.length).toBe(200);
  expect(s.error).toBeNull();
}, 60000);

test("a restart of the shared copy ends another pane's Select view of it", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  chat.v.selEditor = { key: "0:3", st: null, text: "reply 3" };
  chat.v.selecting = "0:3";
  pin.v.retryRead(pin.cx);
  expect(chat.v.selecting).toBeNull();
  expect(chat.v.selEditor).toBeNull();
  await settle(pin.v);
  expect(chat.v.current().turns.length).toBe(60);
}, 20000);

test("a pane left alone on a session it was following notes what the reader read just before it closed", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  const s = chat.v.current();
  other.v.follow = false;
  other.v.sel = "0:30";
  other.v.followShared(other.cx);
  expect(other.v.shareSeen?.n).toBe(60);
  fakeReader({ [file]: 65 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  expect(s.turns.length).toBe(65);
  chat.v.close();
  expect(holdersOf(s)).toBe(1);
  expect(other.v.followShared(other.cx)).toBe(true);
  expect(other.v.unseen).toBe("pending");
  // Once noted, nothing more to follow.
  expect(other.v.followShared(other.cx)).toBe(false);
}, 20000);

test("a follower's first jump that a draw stops is made again on the next draw, which runs inside the stop watch", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  other.v.shareSeen = null;
  other.v.follow = true;
  const jump = other.v.jumpLatest;
  let n = 0;
  other.v.jumpLatest = function (...a) { n++; if (n === 1) throw new Error("stopped"); return jump.apply(this, a); };
  expect(() => other.v.followShared(other.cx)).toThrow("stopped");
  expect(other.v.shareSeen).toBeNull();
  expect(other.v.followShared(other.cx)).toBe(true);
  expect(n).toBe(2);
  expect(other.v.shareSeen?.follower).toBe(true);
  // The draw calls it with the stop watch set.
  other.v.shareSeen = null;
  let open = null;
  const follow = other.v.followShared;
  other.v.followShared = function (cx) { open = this.renderOpen; return follow.call(this, cx); };
  other.v.render(other.cx);
  expect(open).toBe(true);
}, 20000);

// ---- the leftovers of #336's reviews ---------------------------------------------------------

test("side panes stand back in the order they joined the session, not the order they were made", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 60, [f2]: 3 });
  // Made first, on another session.
  const early = openPane(f2, { view: "trajectory" });
  await settle(early.v);
  const pin = openPane(f1, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  // Made later, but on the session before the first one comes to it.
  const late = openPane(f1, { view: "trajectory" });
  await settle(late.v);
  expect(late.v.current()).toBe(s);
  phantom(BUDGET - windowBytes() - Math.floor(viewOf(s, "trajectory") / 2));
  early.v.adopt({ kind: "found", id: s.id, file: f1, live: true }, early.cx);
  expect(early.v.refusedNow()).toBe(true);
  expect(late.v.refused).toBeFalsy();
  expect(late.v.current()).toBe(s);
  expect(pin.v.current()).toBe(s);
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 20000);

test("a side pane that holds the session as an older one keeps its newest turns when the window is still over after the others stand back", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 60, [f2]: 3 });
  const pin = openPane(f1, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  // The agent's /clear: the Pinned pane moves on, and holds s as its older session.
  pin.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, pin.cx);
  await settle(pin.v);
  expect(pin.v.sessions[0]).toBe(s);
  expect(pin.v.current()).not.toBe(s);
  // Over even without the Trajectory's view: past what the Pinned pane alone holds.
  phantom(BUDGET - windowBytes() + Math.floor(sessionBytes(s, BASE_WEIGHT) / 3));
  const traj = openPane(f1, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(pin.v.sessions[0]).toBe(s);
  expect(s.turns.length).toBeGreaterThan(0);
  expect(tailOf(s)?.of).toBe(60);
  expect(pin.v.refused).toBeFalsy();
  expect(windowBytes()).toBeLessThanOrEqual(BUDGET);
}, 20000);

test("a holder no longer in the registry holds nothing, and a session whose holders all went is let go of on the next prune", () => {
  const a = {};
  const b = {};
  const ea = joinWindow(a, "pinned");
  const eb = joinWindow(b, "trajectory");
  const make = () => newSession("s", "/x/s.jsonl");
  const s = holdSession(ea, "s", "/x/s.jsonl", make);
  holdSession(eb, "s", "/x/s.jsonl", make);
  s.turns.push({ n: 1 });
  // Both copies released by a reload before a prune, with no letSession.
  windowState().panes.delete(ea);
  expect(heldElsewhere(s, eb)).toBe(false);
  windowState().panes.delete(eb);
  expect(heldElsewhere(s, null)).toBe(false);
  pruneWindow();
  expect(windowState().shared.size).toBe(0);
  expect(s.turns).toBeUndefined();
});

test("a reader whose pane was collected before a prune: claimRead lets the next pane read, and readerOf agrees", () => {
  const ea = joinWindow({}, "chat");
  const b = {};
  const eb = joinWindow(b, "pinned");
  const make = () => newSession("s", "/x/s.jsonl");
  const s = holdSession(ea, "s", "/x/s.jsonl", make);
  holdSession(eb, "s", "/x/s.jsonl", make);
  expect(claimRead(ea, s, 1)).toBe(true);
  ea.ref = { deref: () => undefined };
  expect(readerOf(s)).toBeNull();
  expect(claimRead(eb, s, 1)).toBe(true);
  expect(readerOf(s)).toBe(b);
});

test("a reload's copy in the same Herdr pane takes over the read its replaced copy had in flight: its 1 s timer sweeps the old copy once that stops beating", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 200 }, 16000);
  const inner = H.extractHook;
  let first = true;
  // The replaced copy's call: Herdr stopped its task, so it never returns.
  H.extractHook = async (args) => { if (first) { first = false; return new Promise(() => {}); } return inner(args); };
  expect.assertions(7);
  const old = openPane(file);
  const oldTasks = firstTasks(old);
  await until(() => old.v.readWaiting, "the old copy's call");
  const s = old.v.current();
  const now = openPane(file);
  const nowTasks = firstTasks(now);
  expect(now.v.current()).toBe(s);
  await until(() => now.v.readFollowing, "the new copy following");
  // Herdr stops a replaced copy's tasks; here they end first, so none wakes on an emptied pane.
  await until(() => oldTasks.done() && nowTasks.done(), "both copies' first tasks");
  expect([oldTasks.done(), nowTasks.done()]).toEqual([true, true]);
  expect(readerOf(s)).toBe(old.v);
  old.v.mem.pane = "p2";
  now.v.mem.pane = "p2";
  old.v.mem.beat = Date.now() - 2 * GHOST_MS;
  for (let i = 0; i < 400 && !(s.loaded && !now.v.reading); i++) { tick(now); await sleep(25); }
  expect(old.v.forgotten).toBe(true);
  expect(s.loaded).toBe(true);
  expect([...oldTasks.errors, ...nowTasks.errors]).toEqual([]);
  expect(s.turns.length).toBe(200);
}, 60000);

test("a hot reload with shared copies: the older module's copies let go, a copy the new panes hold stays whole, and one only old copies held is emptied", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 60, [f2]: 5 });
  const a = openPane(f1);
  await settle(a.v);
  const b = openPane(f1, { view: "pinned" });
  await settle(b.v);
  const c = openPane(f2, { view: "trajectory" });
  await settle(c.v);
  const s = a.v.current();
  const other = c.v.current().turns;
  // The Chat and the Trajectory are the older evaluation's copies.
  a.v.mem.gen = {};
  c.v.mem.gen = {};
  releaseOlder();
  expect(a.v.forgotten).toBe(true);
  expect(c.v.forgotten).toBe(true);
  expect(b.v.current()).toBe(s);
  expect(s.turns.length).toBe(60);
  expect(holdersOf(s)).toBe(1);
  expect(other.length).toBe(0);
  expect(windowState().shared.size).toBe(1);
}, 20000);

test("a pane left alone that noted the closed reader's last read follows nothing after: its own settings re-mark moves nothing", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  const s = chat.v.current();
  other.v.follow = false;
  other.v.sel = "0:30";
  other.v.followShared(other.cx);
  fakeReader({ [file]: 62 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  await closeQuiet(chat);
  expect(other.v.followShared(other.cx)).toBe(true);
  other.v.unseen = false;
  // A change of its own (the sender rules marked again): not another pane's read.
  s.version++;
  expect(other.v.followShared(other.cx)).toBe(false);
  expect(other.v.unseen).toBe(false);
}, 20000);

test("a throw from followShared in a draw leaves no stop watch set, as a throw from the frame does", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  chat.v.followShared = () => { throw new Error("broken"); };
  expect(() => chat.v.render(chat.cx)).toThrow("broken");
  expect(chat.v.renderOpen).toBe(false);
}, 20000);

test("a read the watchdog stops leaves the pane's mark its own, not a follower's", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  const s = other.v.current();
  other.v.shareSeen = other.v.shareMark(s, true);
  Object.assign(other.v, { reading: true, readWaiting: true, readStalls: 1, lastTick: Date.now(), readBeat: Date.now() - 3600000 });
  other.v.watchRead(other.cx);
  expect(other.v.reading).toBe(false);
  expect(other.v.shareSeen?.follower).toBe(false);
}, 20000);

test("a read the watchdog stops does not hide new turns from a pane that shares the session", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const chat = openPane(file);
  await settle(chat.v);
  const other = openPane(file);
  await settle(other.v);
  other.v.follow = false;
  other.v.sel = "0:30";
  other.v.followShared(other.cx);
  fakeReader({ [file]: 62 });
  chat.v.read(chat.cx);
  await settle(chat.v);
  other.v.unseen = false;
  Object.assign(other.v, { reading: true, readWaiting: true, readStalls: 1, lastTick: Date.now(), readBeat: Date.now() - 3600000 });
  other.v.watchRead(other.cx);
  expect(other.v.reading).toBe(false);
  expect([other.v.followShared(other.cx), Boolean(other.v.unseen)]).toEqual([true, true]);
}, 20000);

test("a read the watchdog stops after the pane moved to a new session lets go of the old session's claim, and the pane following it reads on", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 200, [f2]: 3 }, 16000);
  const inner = H.extractHook;
  let first = true;
  H.extractHook = async (args) => { if (first) { first = false; return new Promise(() => {}); } return inner(args); };
  const chat = openPane(f1);
  await until(() => chat.v.readWaiting, "the Chat's call");
  const s1 = chat.v.current();
  const pin = openPane(f1, { view: "pinned" });
  await until(() => pin.v.readFollowing, "the Pinned pane following");
  // The agent's /clear while the read of s1 hangs.
  chat.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, chat.cx);
  expect(chat.v.current()).not.toBe(s1);
  expect(readerOf(s1)).toBe(chat.v);
  Object.assign(chat.v, { readStalls: 1, lastTick: Date.now(), readBeat: Date.now() - 3600000 });
  chat.v.watchRead(chat.cx);
  expect(readerOf(s1)).toBeNull();
  for (let i = 0; i < 400 && !(s1.loaded && !pin.v.reading); i++) { tick(pin); await sleep(25); }
  expect(s1.loaded).toBe(true);
  expect(s1.turns.length).toBe(200);
}, 60000);

for (const turns of [1, 60]) {
  test(`an older session of ${turns} turn${turns > 1 ? "s" : ""} still over the budget at one turn is refused, so the window is not left over it`, async () => {
    const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
    fakeReader({ [f1]: turns, [f2]: 3 });
    const pin = openPane(f1, { view: "pinned" });
    await settle(pin.v);
    const s = pin.v.current();
    pin.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, pin.cx);
    await settle(pin.v);
    expect(pin.v.sessions[0]).toBe(s);
    expect(s.turns.length).toBe(turns);
    // No room for even one turn.
    phantom(BUDGET);
    const traj = openPane(f1, { view: "trajectory" });
    await until(() => traj.v.refused, "the Trajectory standing back");
    expect(s.turns.length).toBe(0);
    // The pane's own refusal is for its current session only.
    expect(pin.v.refused ?? null).toBeNull();
  }, 20000);
}

test("refusing a session a pane holds as an older one leaves that pane's refusal of its current session", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 1, [f2]: 3 });
  const pin = openPane(f1, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  pin.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, pin.cx);
  await settle(pin.v);
  pin.v.refuse(pin.v.current());
  expect(pin.v.refusedNow()).toBe(true);
  phantom(BUDGET);
  const traj = openPane(f1, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(s.turns.length).toBe(0);
  expect(pin.v.refused).toEqual({ file: f2 });
  expect(pin.v.refusedNow()).toBe(true);
}, 20000);

test("a pane that joins a session too large for the window stops the read another pane has out: its answer is not applied to the emptied session", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 60 });
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = pin.v.current();
  // More was written, and the call that reads it is out.
  fakeReader({ [file]: 70 });
  const inner = H.extractHook;
  let release;
  const gate = new Promise((r) => { release = r; });
  H.extractHook = async (args) => { await gate; return inner(args); };
  pin.v.read(pin.cx);
  await until(() => pin.v.readWaiting, "the call for more");
  const other = phantom(BUDGET);
  const traj = openPane(file, { view: "trajectory" });
  await until(() => traj.v.refused, "the Trajectory standing back");
  expect(s.turns.length).toBe(0);
  const stopped = !pin.v.reading;
  // The window has room again before the answer: the guard would not refuse what it brought.
  windowState().panes.delete(other);
  release();
  await sleep(300);
  expect([stopped, s.turns.length, s.offset]).toEqual([true, 0, 0]);
}, 20000);

// A pane on file whose first extractor call never returns.
async function hungPane(file, props = {}) {
  const inner = H.extractHook;
  let first = true;
  H.extractHook = async (args) => { if (first) { first = false; return new Promise(() => {}); } return inner(args); };
  const p = openPane(file, props);
  await until(() => p.v.readWaiting && p.v.readClaim, "the hung call");
  expect(p.v.readClaim).toBe(p.v.current());
  return p;
}

test("a read that ends, and one the watchdog stops, keep no session as the read's claim", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 5 });
  const done = openPane(file);
  await settle(done.v);
  expect(done.v.readClaim).toBeFalsy();
  const f2 = fixture("--only", "2");
  fakeReader({ [f2]: 5 });
  const p = await hungPane(f2);
  Object.assign(p.v, { readStalls: 1, lastTick: Date.now(), readBeat: Date.now() - 3600000 });
  p.v.watchRead(p.cx);
  expect(p.v.readClaim).toBeFalsy();
}, 20000);

test("a read another pane's restart stops keeps no session as the read's claim", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 5 });
  const p = await hungPane(file);
  const other = openPane(file);
  await until(() => other.v.readFollowing, "the other pane following");
  other.v.restart(other.v.current(), true);
  expect(p.v.reading).toBe(false);
  expect(p.v.readClaim).toBeFalsy();
}, 20000);

test("a Retry refused before it reads keeps no session as the stopped read's claim", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 5 });
  const p = await hungPane(file, { view: "pinned" });
  phantom(BUDGET + 1);
  p.v.retryRead(p.cx);
  expect(p.v.refused).toEqual({ file });
  expect(p.v.reading).toBe(false);
  expect(p.v.readClaim).toBeFalsy();
}, 20000);

test("a Retry refused before it reads lets go of the stopped read's claim and of the window's read turn", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 5 });
  const p = await hungPane(file, { view: "pinned" });
  const s = p.v.current();
  expect([readerOf(s) === p.v, windowState().lock?.e === p.v.mem]).toEqual([true, true]);
  phantom(BUDGET + 1);
  p.v.retryRead(p.cx);
  expect(p.v.refused).toEqual({ file });
  expect([readerOf(s) === p.v, windowState().lock?.e === p.v.mem]).toEqual([false, false]);
}, 20000);

test("a Retry after a /clear lets go of the older session's claim, which the stopped read had", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 5, [f2]: 3 });
  const p = await hungPane(f1, { view: "pinned" });
  const s1 = p.v.current();
  p.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, p.cx);
  expect(p.v.current()).not.toBe(s1);
  expect(readerOf(s1) === p.v).toBe(true);
  phantom(BUDGET + 1);
  p.v.retryRead(p.cx);
  expect([p.v.reading, readerOf(s1) === p.v, windowState().lock?.e === p.v.mem]).toEqual([false, false, false]);
}, 20000);

test("a restart of the older session a /clear left stops the read of it still out: its claim and the window's read turn go", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 5, [f2]: 3 });
  const p = await hungPane(f1, { view: "pinned" });
  const s1 = p.v.current();
  p.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, p.cx);
  expect([p.v.current() !== s1, p.v.readClaim === s1, readerOf(s1) === p.v]).toEqual([true, true, true]);
  p.v.restartView(s1);
  expect([p.v.reading, p.v.readClaim ?? null, readerOf(s1) === p.v, windowState().lock?.e === p.v.mem]).toEqual([false, null, false, false]);
}, 20000);

test("a restart of the older session a /clear left, while the new one's read waits for it: the new session is read", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 5, [f2]: 3 });
  const p = await hungPane(f1, { view: "pinned" });
  const s1 = p.v.current();
  p.v.adopt({ kind: "found", id: "made-up-second", file: f2, live: true }, p.cx);
  const s2 = p.v.current();
  expect([s2 !== s1, p.v.readAgain]).toEqual([true, true]);
  p.v.restartView(s1);
  // The 1 s timer's tick, as Herdr runs it.
  for (const x of p.cx.everies.filter((e) => e.ms === 1000)) x.fn(p.cx);
  await until(() => s2.loaded, "the new session read");
  expect(s2.turns.length).toBe(3);
}, 20000);

test("picking another transcript keeps no session as the read's claim", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  fakeReader({ [f1]: 5, [f2]: 3 });
  const p = await hungPane(f1);
  p.v.pick({ path: f2 }, p.cx);
  expect(p.v.readClaim).toBeFalsy();
}, 20000);

for (const [what, start] of [
  ["settings read", (p) => p.v.readPrefs(p.cx)],
  ["folder names lookup", (p, dir) => { p.v.watched = null; p.v.watch(dir, p.cx); }],
]) {
  test(`a ${what} still out when a reload that failed emptied its copy stops there: no throw, no field set`, async () => {
    const file = fixture("--only", "1");
    fakeReader({ [file]: 5 });
    const p = openPane(file);
    const tasks = firstTasks(p);
    await settle(p.v);
    await until(tasks.done, "the first tasks");
    const n = p.cx.pending.length;
    start(p, p.v.watched);
    expect(p.cx.pending.length).toBe(n + 1);
    // The newer evaluation empties this copy; its reload failed, so Herdr stopped no task.
    p.v.mem.gen = {};
    releaseOlder();
    expect(p.v.forgotten).toBe(true);
    const [r] = await Promise.allSettled([p.cx.pending[n]]);
    expect(r.status).toBe("fulfilled");
    expect(Object.keys(p.v)).toEqual(expect.arrayContaining(["forgotten"]));
    expect("known" in p.v || Boolean(p.v.prefsLoaded) || Boolean(p.v.adoptTried)).toBe(false);
  }, 20000);
}

test("a settings read looking for an earlier name's file when a reload that failed empties its copy stops there: no throw, no field set", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 5 });
  const p = openPane(file);
  const tasks = firstTasks(p);
  await settle(p.v);
  await until(tasks.done, "the first tasks");
  const path = p.v.prefsPath();
  p.v.adoptTried = false;
  // The copy is emptied between the two reads: as the first earlier name is asked for.
  let at = null;
  H.recordFiles = new Proxy(H.recordFiles, {
    get(t, k) {
      if (at == null && k !== path && String(k).endsWith("/settings.json")) { at = k; p.v.mem.gen = {}; releaseOlder(); }
      return t[k];
    },
  });
  const n = p.cx.pending.length;
  p.v.readPrefs(p.cx);
  const [r] = await Promise.allSettled([p.cx.pending[n]]);
  expect(at).toBeTruthy();
  expect(p.v.forgotten).toBe(true);
  expect(r.status).toBe("fulfilled");
  expect(Boolean(p.v.prefsLoaded)).toBe(false);
}, 20000);
