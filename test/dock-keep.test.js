// bun test: the place a Chat keeps when a dock move closes it, taken by the Chat opened in its
// stead (dock.js keepState, keepLand): the sessions are found by id, an opened turn's code
// editors are made from a timer and never in a draw, and a list still opening does not take the
// place back. Made-up sessions only.
import { test, expect } from "bun:test";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { mapKey } from "../mods/agent-threads/budget.js";
import { el, scripted, setup, theme } from "./render-harness.js";

setup();

const at = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
function session(id, file, n, word) {
  const s = newSession(id, file);
  for (let i = 0; i < n; i++) {
    apply(s, { k: "p", o: "human", ts: at(i), t: `${word} prompt ${i + 1}` });
    apply(s, { k: "t", ts: at(i), t: `${word} reply ${i + 1}\n\n\`\`\`js\nconst n = ${i};\n\`\`\`` });
    apply(s, { k: "d", ts: at(i), ms: 1000 });
  }
  s.loaded = true;
  return s;
}
const OLD = "00000000-0000-4000-8000-0000000000a1";
const NEW = "00000000-0000-4000-8000-0000000000b2";
// A Chat that shows an older session and the newest, and the Chat opened in its stead, which
// shows the newest alone (what a pane resolves after a /clear).
async function two() {
  const a = await scripted([]);
  const file = a.v.current().file;
  a.v.sessions = [session(OLD, file, 4, "old"), session(NEW, file, 3, "new")];
  const b = await scripted([]);
  b.v.sessions = [session(NEW, file, 3, "new")];
  return { a: a.v, b: b.v, bcx: b.cx };
}
const land = (b, keep) => { b.keepBack = { ...keep, at: Date.now() }; b.keepLand(); };

test("mapKey: a key is written for the pane that takes it, and a key of a session not shown is dropped", () => {
  const to = [null, { si: 0, by: 0 }];
  expect(["1:2", "md:1:2:0", "cc:1:3:0:1", "0:2", "md:0:1:0", "tail:1", "plain", null].map((k) => mapKey(k, to)))
    .toEqual(["0:2", "md:0:2:0", "cc:0:3:0:1", null, null, null, "plain", null]);
  // Other turns of the same session held: the number moves, and a turn before the ones held goes.
  expect(["0:5", "0:2", "md:0:3:1"].map((k) => mapKey(k, [{ si: 0, by: -2 }]))).toEqual(["0:3", null, "md:0:1:1"]);
  // Nothing moved: every key as it is, a session's own note too.
  expect(["0:5", "tail:1", "sess:1"].map((k) => mapKey(k, [{ si: 0, by: 0 }, { si: 1, by: 0 }]))).toEqual(["0:5", "tail:1", "sess:1"]);
});

test("a Chat that shows only the newest session takes the place kept on it, and opens none of the older session's keys on its turns", async () => {
  const { a, b } = await two();
  a.sel = "1:2";
  a.follow = false;
  a.topKey = "md:1:2:0";
  a.open.add("1:2");
  a.open.add("0:1");
  a.full.add("0:3");
  a.lineOpen.add("1:3");
  const keep = a.keepState();
  expect(keep.sessions.map((x) => x.id)).toEqual([OLD, NEW]);
  land(b, keep);
  // The newest session's turn 2 is this pane's 0:2.
  expect([b.sel, b.follow, b.toBottom]).toEqual(["0:2", false, false]);
  expect(b.scrollTo).toEqual({ key: "md:0:2:0", how: "land", or: ["0:2"] });
  // Open: the newest session's turn alone. The older session's turn 1 is not this pane's 0:1.
  expect([...b.open]).toEqual(["0:2"]);
  expect([b.full.has("0:3"), b.lineOpen.has("0:3"), b.lineOpen.has("1:3")]).toEqual([false, true, false]);
});

test("a place kept on a session the new Chat does not show is not taken", async () => {
  const { a, b } = await two();
  a.sel = "0:2";
  a.follow = false;
  a.open.add("0:2");
  land(b, a.keepState());
  expect([b.sel === "0:2", b.open.has("0:2"), b.scrollTo ?? null]).toEqual([false, false, null]);
});

test("the same sessions keep every key as it is, and a place kept with no sessions is taken as it is", async () => {
  const { a } = await two();
  const c = await scripted([]);
  c.v.sessions = [session(OLD, "f", 4, "old"), session(NEW, "f", 3, "new")];
  a.sel = "1:2";
  a.follow = false;
  a.open.add("0:1");
  land(c.v, a.keepState());
  expect([c.v.sel, [...c.v.open]]).toEqual(["1:2", ["0:1"]]);
  const d = await scripted([]);
  d.v.sessions = [session(NEW, "f", 3, "new")];
  const { sessions: _none, ...bare } = { ...a.keepState(), sel: "0:3", open: ["0:3"] };
  land(d.v, bare);
  expect([d.v.sel, [...d.v.open]]).toEqual(["0:3", ["0:3"]]);
});

test("a place taken in a draw makes no editor there: the opened turn's code blocks are made from the timer", async () => {
  const { a, b, bcx } = await two();
  a.sel = "1:2";
  a.follow = false;
  a.open.add("1:2");
  const made = [];
  const real = b.makeCode.bind(b);
  let drawing = true;
  b.makeCode = (key) => { made.push([key, drawing]); return real(key); };
  b.codeDue?.clear();
  bcx.timers = [];
  land(b, a.keepState());
  expect(made).toEqual([]);
  expect([...b.codeDue]).toContain("0:2");
  // The next draw asks for the timer, and the timer makes the editors.
  b.flushCode(bcx);
  drawing = false;
  bcx.flush(0);
  expect(made).toEqual([["0:2", false]]);
});

test("a list still opening when the place is taken ends on that place, not at its end", async () => {
  const { a, b, bcx } = await two();
  a.sel = "1:1";
  a.follow = false;
  a.topKey = "1:1";
  const keep = a.keepState();
  // The new Chat reads the session itself: its list is under the loading state.
  b.opening = { list: b.sessions, at: Date.now(), painted: false, done: false, pct: null, peek: false, v: null, stats: null, newest: null, mtime: null };
  b.follow = true;
  expect(b.openActive()).toBe(true);
  land(b, keep);
  // Not yet measured: the opening goes on drawing at the end.
  let ready = false;
  b.openReady = () => ready;
  const rows = b.rows();
  const body = el;
  b.openOver(theme, b.sessions[0], body, rows, bcx);
  expect([b.opening.done, b.follow]).toEqual([false, true]);
  // Measured: the place is taken under the loading state, and the list shows a frame later.
  ready = true;
  b.openOver(theme, b.sessions[0], body, rows, bcx);
  expect([b.opening.done, b.sel, b.follow, b.toBottom]).toEqual([false, "0:1", false, false]);
  expect(b.scrollTo).toEqual({ key: "0:1", how: "land", or: ["0:1"] });
  ready = false;
  expect(b.openOver(theme, b.sessions[0], body, rows, bcx)).toBe(body);
  expect([b.opening.done, b.sel, b.follow, b.toBottom, Boolean(b.openHold)]).toEqual([true, "0:1", false, false, false]);
});

test("an opening that ends with nothing drawn takes the place too", async () => {
  const { a, b } = await two();
  a.sel = "1:1";
  a.follow = false;
  const keep = a.keepState();
  b.opening = { list: b.sessions, at: Date.now(), painted: false, done: false };
  land(b, keep);
  b.openFinish();
  expect([b.opening.done, b.sel, b.follow, b.toBottom]).toEqual([true, "0:1", false, false]);
});

// The newest turns of a long session, shown before their numbers are known (endwin.js endTail).
async function tail() {
  const { a, b } = await two();
  Object.assign(a, { sel: "1:2", follow: false, topKey: "1:2" });
  const keep = a.keepState();
  // What the whole session numbers 3 is this tail's first turn.
  const [s] = b.sessions;
  const whole = [...s.turns];
  s.turns = whole.slice(2).map((x) => ({ ...x, n: 1 }));
  s.endTail = { size: 1 };
  b.sel = null;
  land(b, keep);
  const count = () => { s.turns = whole; s.endTail = null; };
  return { b, count };
}

test("a place waits until the turns shown have their numbers, and is taken then", async () => {
  const { b, count } = await tail();
  expect([b.sel, b.scrollTo ?? null, Boolean(b.keepBack)]).toEqual([null, null, true]);
  count();
  b.keepLand();
  expect([b.sel, b.follow, b.scrollTo?.key, b.keepBack]).toEqual(["0:2", false, "0:2", null]);
});

test("a reader who moved while the place waited stays where they went", async () => {
  for (const early of [true, false]) {
    const { b, count } = await tail();
    b.readerMoved();
    if (early) b.keepLand();
    count();
    b.keepLand();
    expect([b.sel, b.scrollTo ?? null, b.keepBack]).toEqual([null, null, null]);
  }
});

test("a place kept while a tail was shown is taken in that tail, and not by its numbers in the whole session", async () => {
  for (const [size, sel] of [[1, "0:1"], [2, null], [null, null]]) {
    const { a, b } = await two();
    Object.assign(a, { sel: "1:1", follow: false, topKey: "1:1" });
    a.sessions[1].endTail = { size: 1 };
    const keep = a.keepState();
    b.sel = null;
    b.sessions[0].endTail = size && { size };
    land(b, keep);
    expect([b.sel, b.keepBack]).toEqual([sel, null]);
  }
});

test("the height is an update's: a move under the whole tab makes the Chat lower", async () => {
  for (const over of [true, false]) {
    const { a, b } = await two();
    Object.assign(a, { sel: "1:2", follow: false, topKey: "1:2" });
    land(b, { ...a.keepState(), anchor: { key: "1:3", y: 400 }, over });
    expect(b.scrollTo).toEqual(over ? { key: "0:3", how: "land", at: 400, or: ["0:2", "0:2"] } : { key: "0:2", how: "land", or: ["0:2"] });
  }
});
