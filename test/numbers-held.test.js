// bun test: the pane numbers the turns it holds from 1, and a person reads the session's own
// numbers. On a session held by its end (mods/agent-threads/endwin.js) the two differ, and while
// only the file's tail is shown (s.endTail) the session's are not known yet. Here: what the
// toast says after "t" could not scroll the terminal (main.js showTurn, termjump.js jumpTold),
// and the number a pin keeps, shows and saves (main.js pinnedAll, togglePin). The server is the
// real one, in this process (test/endwin-harness.js).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fakeMachine, keyEv, saved, allPins, itemWords, PINS, H } from "./render-harness.js";
import { cutHead, droppedOf } from "../mods/agent-threads/budget.js";
import { newPin, turnId } from "../mods/agent-threads/pins.js";
import { claudeOn, cleanup, endServer, heldRead, idle, numbers, older, pageUntil, paneOn, place, secondPane, session, turnLines, waitFor } from "./endwin-harness.js";

setup();
beforeEach(() => { delete H.recordFiles[PINS]; });
afterEach(cleanup);

const WHERE = "m1/t4";
const numbered = (v) => () => !v.current().endTail && idle(v);
const keyOf = (v, prompt) => `0:${v.current().turns.findIndex((t) => t.prompt === prompt) + 1}`;

// A pane on a session of n turns that the server has not read whole: only its tail shows, until
// held.release().
async function tailPane(n = 400, prompt = undefined) {
  const file = claudeOn(fakeMachine("m1"), session(n, { reply: (k) => `reply ${k} ${"x".repeat(200)}`, ...(prompt ? { prompt } : {}) }));
  const held = heldRead();
  const st = endServer("m1", { opts: held.opts });
  const { v, cx } = await paneOn(WHERE, (x) => x.current()?.loaded && x.current().endTail && x.pinsRead);
  expect(new Set(numbers(v))).toEqual(new Set(["…"]));
  return { v, cx, s: v.current(), held, file, st };
}

// ---- t ----

// The terminal beside the pane keeps these lines of history, on Herdr 0.1.19 (terminalRows).
function history(v, lines) {
  H.termRows = (_t, from, count) => ({ total: lines.length, rows: lines.slice(from, from + Math.min(count, 128)).map((l) => ({ cells: [...l.padEnd(80, " ")].map((ch) => ({ text: ch === " " ? "" : ch, wide: false })), wrapped: false })) });
  H.state.panes[0].scroll = { total: lines.length, offset: lines.length - 40, len: 40, from_bottom: 0 };
  v.jumpSliceMs = 1e9;
  v.jumpMaxMs = 1e9;
}
const filler = (n) => Array.from({ length: n }, (_, i) => `  out line ${i}`);
const told = (v) => v.toast.text.split(" · ").at(-1);

test("the toast of a turn the terminal cannot be scrolled to names it by its number in the session", async () => {
  claudeOn(fakeMachine("m1"), session(130));
  endServer("m1");
  const { v, cx } = await paneOn(WHERE);
  expect(droppedOf(v.current())).toBe(80);
  history(v, filler(200));
  v.sel = "0:3";
  v.key(keyEv("t"), cx);
  expect(told(v)).toBe("#83 is not in the 200 rows of history the terminal keeps");
  // The debug report names every turn by its number among those held (rows, sel), this one too.
  expect(v.lastJump).toMatchObject({ turn: 3, result: "none" });
}, 60000);

test("the toast keeps the number when the turn is let go while the terminal is searched", async () => {
  claudeOn(fakeMachine("m1"), session(130));
  endServer("m1");
  const { v, cx } = await paneOn(WHERE);
  const s = v.current();
  history(v, filler(2000));
  v.jumpSliceMs = -1;
  v.sel = "0:3";
  v.key(keyEv("t"), cx);
  expect(v.termJump).toBeTruthy();
  v.trimmedAll(s, cutHead(s, 10));
  for (let i = 0; i < 80 && v.termJump; i++) cx.flush(0, 1);
  expect(v.lastJump.result).toBe("none");
  expect(told(v)).toBe("#83 is not in the 2,000 rows of history the terminal keeps");
}, 60000);

test("while a session's numbers are not known the toast names the turn in words", async () => {
  const { v, cx, held } = await tailPane();
  try {
    history(v, filler(200));
    v.sel = "0:3";
    v.key(keyEv("t"), cx);
    expect(told(v)).toBe("this turn is not in the 200 rows of history the terminal keeps");
    const at = v.findTurn("0:3").prompt;
    history(v, [...filler(100), `> ${at}`, ...filler(100)]);
    v.key(keyEv("t"), cx);
    expect(v.lastJump).toMatchObject({ turn: 3, result: "shown", row: 100 });
    expect(told(v)).toBe("at this turn");
  } finally {
    held.release();
  }
}, 60000);

// ---- pins ----

const pinsOf = (v) => v.pinStore.sessions[v.sessionKey(v.current())].pins;
// pins.json as another pane left it, with these pins of the pane's session.
function store(v, pins) {
  v.pinStore.sessions[v.sessionKey(v.current())] = { at: Date.now(), pins };
  v.pinVer++;
}
const pinRow = (v) => { v.setView("pinned"); const r = v.rows().find((x) => x.compact); return r ? itemWords(v, r).filter((e) => e[0] === "child").map((e) => e[1]).filter((x) => typeof x === "string" && x.startsWith("#")) : null; };

test("a stored pin keeps its number while only the tail is shown, on screen and in pins.json", async () => {
  const { v, cx, s, held } = await tailPane();
  try {
    const turn = s.turns.find((t) => t.prompt === "prompt 398");
    store(v, [{ ...newPin(s.turns, turn), n: 398 }]);
    expect(v.pinnedAll().map((p) => [p.turn, p.pin.n])).toEqual([[turn, 398]]);
    expect(pinRow(v)).toEqual(["#398"]);
    // Going to it saves the session's pins.
    v.goPin(0, cx);
    expect(allPins(await saved()).map((p) => p.n)).toEqual([398]);
    held.release();
    expect(await waitFor(numbered(v), 30000)).toBe(true);
    expect(v.pinnedAll().map((p) => [p.turn.prompt, p.pin.n])).toEqual([["prompt 398", 398]]);
  } finally {
    held.release();
  }
}, 90000);

test("a pin made while only the tail is shown gets its number, shown and saved, once the numbers are known", async () => {
  const { v, cx, held } = await tailPane();
  try {
    v.pinColClosed = true;
    expect(v.togglePin(keyOf(v, "prompt 398"), cx)).toBe(true);
    expect(v.toast.text).toBe("Pinned this turn · press 1 to come back");
    expect(pinRow(v)).toEqual(["#…"]);
    expect(allPins(await saved()).map((p) => [p.text, p.n])).toEqual([["prompt 398", null]]);
    // Unpinned and back, it is still named in words.
    v.unpin(v.pinnedAll()[0], cx);
    expect(v.toast.text).toBe("Unpinned this turn · u to undo");
    v.undoUnpin(cx);
    expect(v.toast.text).toBe("Pinned this turn again");
    held.release();
    expect(await waitFor(numbered(v), 30000)).toBe(true);
    expect(v.pinnedAll().map((p) => [p.turn.prompt, p.pin.n])).toEqual([["prompt 398", 398]]);
    expect(pinRow(v)).toEqual(["#398"]);
    // Nothing else is pinned or read: the number is saved for the other panes all the same.
    tick(v, cx);
    expect(allPins(await saved()).map((p) => p.n)).toEqual([398]);
  } finally {
    held.release();
  }
}, 90000);

// What the pane's 1 s timer does with a save that is due (this harness runs no timers).
const tick = (v, cx) => { if (v.pinDueAt != null) v.savePins(cx); };
const inFile = async () => allPins(await saved()).map((p) => [p.text, p.n]).sort();
const shown = (v) => v.pinnedAll().map((p) => [p.pin.text, p.pin.n]);

// A Chat that pinned prompt 398 in the tail and the Pinned pane beside it, both on the session
// since the numbers came, before either has saved anything more.
async function twoPanes() {
  const { v, cx, held } = await tailPane();
  held.release();
  v.pinColClosed = true;
  expect(v.togglePin(keyOf(v, "prompt 398"), cx)).toBe(true);
  expect(await inFile()).toEqual([["prompt 398", null]]);
  const { v: w, cx: cx2 } = await secondPane(WHERE, "pinned", (x) => x.current()?.loaded && x.pinsRead);
  expect(await waitFor(() => numbered(v)() && numbered(w)(), 30000)).toBe(true);
  expect(shown(v)).toEqual([["prompt 398", 398]]);
  expect(shown(w)).toEqual([["prompt 398", 398]]);
  return { a: { v, cx }, b: { v: w, cx: cx2 } };
}
// The one pane pins prompt 397, or unpins prompt 398, and its save is done.
async function pin397({ v, cx }) { v.togglePin(keyOf(v, "prompt 397"), cx); await saved(); }
async function unpin398({ v, cx }) { v.unpin(v.pinnedAll().find((p) => p.pin.text === "prompt 398"), cx); await saved(); }

const BOTH = [["prompt 397", 397], ["prompt 398", 398]];
for (const [who, first] of [["the pane that made it", "a"], ["the other pane", "b"]]) {
  test(`a pin's number that becomes known drops no pin that ${who} adds just before it is saved`, async () => {
    const p = await twoPanes();
    await pin397(p[first]);
    for (const { v, cx } of [p.a, p.b]) { tick(v, cx); await saved(); v.pinnedAll(); tick(v, cx); await saved(); }
    expect(await inFile()).toEqual(BOTH);
    for (const { v, cx } of [p.a, p.b]) { v.readPins(cx); expect(await waitFor(() => shown(v).length === 2)).toBe(true); expect(shown(v)).toEqual(BOTH); }
  }, 90000);

  test(`a pin's number that becomes known brings back no pin that ${who} removes just before it is saved`, async () => {
    const p = await twoPanes();
    // Another pin, so the session keeps a record in the file.
    await pin397(p[first]);
    await unpin398(p[first]);
    for (const { v, cx } of [p.a, p.b]) { tick(v, cx); await saved(); v.pinnedAll(); tick(v, cx); await saved(); }
    expect(await inFile()).toEqual([["prompt 397", 397]]);
    for (const { v, cx } of [p.a, p.b]) { v.readPins(cx); expect(await waitFor(() => shown(v)[0]?.[0] === "prompt 397")).toBe(true); expect(shown(v)).toEqual([["prompt 397", 397]]); }
  }, 90000);
}

test("only the pane that made a pin saves the number that became known, and it does so once", async () => {
  const { a, b } = await twoPanes();
  // What the draws do: they read the pins again and again.
  for (const { v } of [a, b]) for (let i = 0; i < 3; i++) { v.pinVer++; v.pinnedAll(); }
  expect(b.v.pinDueAt).toBe(null);
  expect(a.v.pinDueAt).toBeGreaterThan(0);
  tick(a.v, a.cx);
  expect(await inFile()).toEqual([["prompt 398", 398]]);
  for (const { v } of [a, b]) { v.pinVer++; v.pinnedAll(); expect(v.pinDueAt).toBe(null); }
}, 90000);

test("a pin with no number that is carried to a copy of its session gets its number there, shown and saved", async () => {
  const { v, cx, s, held } = await tailPane();
  try {
    v.pinColClosed = true;
    expect(v.togglePin(keyOf(v, "prompt 398"), cx)).toBe(true);
    await saved();
    // The terminal moved on to a copy of the session: the same turns under another id.
    const from = v.sessionKey(s);
    s.id = "copy";
    const to = v.sessionKey(s);
    expect(to).not.toBe(from);
    v.carryPins(from, to, cx);
    await saved();
    held.release();
    expect(await waitFor(numbered(v), 30000)).toBe(true);
    expect(v.sessionKey(s)).toBe(to);
    expect(shown(v)).toEqual([["prompt 398", 398]]);
    tick(v, cx);
    await saved();
    expect(JSON.parse(H.recordFiles[PINS]).sessions[to].pins.map((p) => p.n)).toEqual([398]);
  } finally {
    held.release();
  }
}, 90000);

test("a pin whose pane closed before its number was known says so in words, and has it once its turn is held", async () => {
  const { v, cx, held, file, st } = await tailPane();
  expect(v.togglePin(keyOf(v, "prompt 398"), cx)).toBe(true);
  await saved();
  const [pin] = pinsOf(v).map((p) => ({ ...p }));
  expect(pin.n).toBe(null);
  v.close();
  // A server that starts after the file grew, so the next pane is shown the newest 50 of 480 turns:
  // one that has read the 400 already adds the 80 to the 50 it showed of those.
  appendFileSync(file, turnLines(401, 480));
  held.release();
  st.replace();
  const { v: w, cx: cx2 } = await paneOn(WHERE, (x) => x.current()?.loaded && !x.reading && !x.current().endTail && x.pinsRead);
  const s = w.current();
  expect(droppedOf(s)).toBe(430);
  // pins.json as the closed pane left it.
  store(w, [pin]);
  expect(w.pinnedAll().map((p) => p.state)).toEqual(["beyond"]);
  w.setView("pinned");
  expect(w.rows().find((r) => r.pinNo === 1)?.text).toBe("1 · This turn is older than the turns this session shows");
  w.setView("all");
  // Where it is cannot be told, so its key loads nothing.
  w.goPin(0, cx2);
  expect(w.toast.text).toBe("This turn is older than the turns this session shows");
  expect(older(st)).toEqual([]);
  place(w, "0:1");
  expect(await pageUntil(w, cx2, () => droppedOf(s) <= 397)).toBe(true);
  expect(shown(w)).toEqual([["prompt 398", 398]]);
}, 90000);

const none = () => ({ id: "1|none|1", n: null, text: "prompt none", at: 1, seen: { len: 0, fu: 0 } });
test("a pin with no number is named in words while its session is read", async () => {
  const { v, held } = await tailPane();
  try {
    store(v, [none()]);
    v.setView("pinned");
    expect(v.rows().find((r) => r.pinNo === 1)?.text).toBe("1 · This turn · reading this session…");
  } finally {
    held.release();
  }
}, 90000);

test("a pin with no number whose turn is gone is named in words", async () => {
  claudeOn(fakeMachine("m1"), session(5));
  endServer("m1");
  const { v: w, cx } = await paneOn(WHERE, (x) => x.current()?.loaded && !x.reading && x.pinsRead);
  expect(droppedOf(w.current())).toBe(0);
  store(w, [none()]);
  w.setView("pinned");
  expect(w.rows().find((r) => r.pinNo === 1)?.text).toBe("1 · This turn is no longer in this session. Click to unpin it.");
  w.goPin(0, cx);
  expect(w.toast.text).toBe("This turn is no longer in this session. Unpin to clear it.");
}, 90000);

test("a pin carried to a copy with new times is not given to a turn of its tail by a number that is not known", async () => {
  // Every prompt says the same, so only the number tells which turn the pin is of.
  const { v, s, held } = await tailPane(400, () => "go on");
  try {
    s.leftFile = "/w/left.jsonl";
    const pin = { ...newPin(s.turns, s.turns[2]), n: 3 };
    const id = `1|${pin.id.split("|")[1]}|1`;
    store(v, [{ ...pin, id }]);
    const [p] = v.pinnedAll();
    expect([p.turn, p.state, p.pin.id]).toEqual([null, "loading", id]);
    expect(turnId(s.turns, s.turns[2])).not.toBe(id);
  } finally {
    held.release();
  }
}, 90000);
