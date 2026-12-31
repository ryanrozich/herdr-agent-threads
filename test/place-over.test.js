// bun test: the reader's place in the Chat over an update of the mod (place.js). Herdr evaluates the mod
// again beside the old build and puts new copies in the panes' places, often twice within half a second:
// the second copies are of the module it has already, and nothing tells the first ones that they go.
// Each build here is a copy of the mod's folder, so it is evaluated anew as Herdr does it.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, setup, draw, fixture, localMachine, makeCx, modDir, unsliced, H } from "./render-harness.js";
import { session } from "./endwin-harness.js";
import { sleep, stopServers } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { windowState } from "../mods/agent-threads/budget.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
const { anchorOf, keepOver, placeOver } = await import("../mods/agent-threads/place.js");
const { TALL_TOP, TOP_BAND } = await import("../mods/agent-threads/shared.js");
let shown = [];
afterEach(async () => {
  for (const p of shown) { try { p.v.close(); } catch { /* emptied already */ } }
  shown = [];
  windowState().places?.clear();
  try { windowState().ws?.close(); } catch { /* none */ }
  await stopServers();
});

let endwin = null;
// The mod evaluated again. The timers of the copies shown until now run no more.
async function build() {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-build-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  const { default: Build } = await import(join(dir, "main.js"));
  // What a build knows of a session is its own module's.
  endwin = await import(join(dir, "endwin.js"));
  stop();
  return Build;
}
function stop() {
  for (const p of shown) { p.over = true; p.cx.sleepHook = () => new Promise(() => {}); }
  shown = [];
}
function chat(Build, terminal = "t4") {
  const v = unsliced(new Build());
  const cx = makeCx();
  cx.bind_keys = (list) => list.length;
  cx.timer.after = (ms, fn) => { cx.timers.push({ ms, fn, at: Date.now() + ms }); };
  const p = { v, cx, beatAt: Date.now(), over: false };
  const { every } = cx.timer;
  cx.timer.every = (ms, fn) => { every(ms, fn); return { is_done: () => p.over, cancel() {} }; };
  shown.push(p);
  // serverLocal: known before the first read, which else reads the whole file here.
  Object.assign(v, { width: 700, paneW: 700, serverLocal: true, wsBackoff: [20, 40, 80, 160, 320, 640] });
  H.state.props = { ...H.state.props, terminal };
  v.init(H.state.props, cx);
  return p;
}
async function until(f, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const at = Date.now();
    for (const p of shown) {
      const due = p.cx.timers.filter((t) => t.ms <= 6000 && t.at <= at);
      p.cx.timers = p.cx.timers.filter((t) => !due.includes(t));
      for (const t of due) t.fn(p.cx);
      if (at - p.beatAt >= 1000) { p.beatAt = at; for (const e of p.cx.everies) if (e.ms === 1000) e.fn(p.cx); }
      draw(p.v, p.cx);
    }
    if (f()) return true;
  }
  return false;
}
function world(transcript) {
  localMachine();
  // Its session server holds a window of a long session, as another machine's does.
  H.recordFiles[join(app, "data/agent-threads/settings.json")] = '{"serverLocal": true}\n';
  H.state = {
    terminals: ["t4", "t5"].map((address) => ({ address, status: "idle", name: "claude" })),
    panes: [{ pane: "a0", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { transcript, debug: true },
    shared: { "threads.byTerminal": { t4: { pane: "p0" } } },
  };
}
const loaded = (p) => p.v.current()?.loaded && p.v.current().turns.length > 0 && !p.v.openActive();
// The number the pane shows for a turn. Each build counts the turns it does not hold for itself.
const shownNo = (p, turn) => (turn ? Number(String(p.v.no(turn)).replace(/,/g, "")) : null);
const oldest = (p) => shownNo(p, p.v.current().turns[0]);
const turnAt = (p, key) => shownNo(p, p.v.findTurn(key));
const place = (p) => ({ turn: turnAt(p, p.v.sel), follow: Boolean(p.v.follow) });
async function open(Build, terminal) { const p = chat(Build, terminal); expect(await until(() => loaded(p))).toBe(true); return p; }
// Its reader chose the turn so many before the newest, and has its head at the top.
function choose(p, back) {
  const s = p.v.current();
  const key = `${p.v.sessions.indexOf(s)}:${s.turns.length - back}`;
  p.v.readerMoved();
  Object.assign(p.v, { sel: key, follow: false, toBottom: false, topKey: key });
  p.v.open.add(key);
  return key;
}

test("the chosen turn, the one at the top and an opened turn are there again after an update", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  const key = choose(was, 5);
  const before = place(was);
  const now = await open(await build());
  expect(await until(() => !now.v.follow)).toBe(true);
  expect(place(now)).toEqual(before);
  expect(now.v.open.has(key)).toBe(true);
});

test("a reader at the end stays at the end and follows", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  expect(place(was).follow).toBe(true);
  const now = await open(await build());
  await until(() => false, 300);
  expect(place(now)).toEqual({ turn: now.v.current().turns.length, follow: true });
});

test.each([["copies of the same module", false], ["another update", true]])("replaced while it opens by %s, the place is still the reader's", async (_name, anew) => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const before = place(was);
  let Build = await build();
  const first = chat(Build);
  expect(first.v.current()?.loaded ?? false).toBe(false);
  if (anew) Build = await build(); else stop();
  const now = await open(Build);
  expect(await until(() => !now.v.follow)).toBe(true);
  expect(place(now)).toEqual(before);
});

// A build whose Chats ask for no page before until go().
let holding = false;
function held(Build) {
  holding = true;
  const { olderCheck } = Build.prototype;
  Build.prototype.olderCheck = function (cx) { return holding ? undefined : olderCheck.call(this, cx); };
  return Build;
}
const go = () => { holding = false; };

// A session of 180 turns, 50 held; its reader loaded back to turn 60, chose it and opened it.
async function farBack() {
  world(session(180));
  const was = await open(await build());
  expect(oldest(was)).toBe(131);
  was.v.reachFor(was.v.current(), 60, was.cx);
  expect(await until(() => oldest(was) <= 60)).toBe(true);
  choose(was, 120);
  expect(place(was)).toEqual({ turn: 60, follow: false });
  return was;
}

test("a turn the new copy does not hold yet is loaded back to: at the end until then, and open as it was", async () => {
  await farBack();
  const now = await open(held(await build()));
  // No other turn is chosen on the way: the Inspector would go to it.
  expect([oldest(now), place(now), now.v.keepDue()]).toEqual([131, { turn: 180, follow: true }, true]);
  go();
  expect(await until(() => !now.v.follow)).toBe(true);
  expect([...now.v.open].map((k) => turnAt(now, k))).toEqual([60]);
  expect(turnAt(now, (now.v.scrollTo ?? now.v.landed)?.key ?? now.v.sel)).toBe(60);
});

test("such a turn is not asked for while the list opens, where it would be let go again", async () => {
  await farBack();
  const now = chat(await build());
  now.v.openActive = () => true;
  expect(await until(() => now.v.current()?.loaded && now.v.current().turns.length > 0)).toBe(true);
  await until(() => false, 800);
  expect([oldest(now), Boolean(now.v.keepBack), now.v.keepAsked ?? null]).toEqual([131, true, null]);
  delete now.v.openActive;
  expect(await until(() => place(now).turn === 60)).toBe(true);
});

test("a Chat replaced while such a turn loads back hands the turn on", async () => {
  await farBack();
  const first = await open(held(await build()));
  expect([Boolean(first.v.keepBack), place(first)]).toEqual([true, { turn: 180, follow: true }]);
  const now = await open(await build());
  expect(await until(() => !now.v.follow)).toBe(true);
  expect(place(now)).toEqual({ turn: 60, follow: false });
});

test("a reader who moves while such a turn loads back stays where they went", async () => {
  await farBack();
  const now = await open(held(await build()));
  expect(Boolean(now.v.keepBack)).toBe(true);
  choose(now, 3);
  go();
  expect(await until(() => !now.v.keepBack)).toBe(true);
  await until(() => false, 500);
  expect(place(now)).toEqual({ turn: 177, follow: false });
});

test("one replaced while it lands hands on the place, not what it shows until then", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const before = place(was);
  const first = await open(await build());
  expect(await until(() => !first.v.follow)).toBe(true);
  // The list is still laid out at its end: its top row is not the place's.
  first.v.topKey = `0:${first.v.current().turns.length}`;
  keepOver(first.v);
  expect(placeOver("t4").topKey).toBe(placeOver("t4").sel);
  // Later, or after a move of the reader's, what it shows is its place.
  keepOver(first.v, Date.now() + 3000);
  expect(placeOver("t4").topKey).toBe(first.v.topKey);
  first.v.readerMoved();
  keepOver(first.v);
  expect(placeOver("t4").topKey).toBe(first.v.topKey);
  expect(place(first)).toEqual(before);
});

test("another Chat's jump in the same session comes first, and the place after it", async () => {
  await farBack();
  const Build = held(await build());
  const now = await open(Build);
  const other = await open(Build, "t5");
  expect(other.v.current()).toBe(now.v.current());
  expect(await until(() => now.v.keepAsked === 1)).toBe(true);
  other.v.reachFor(other.v.current(), 100, other.cx);
  go();
  expect(await until(() => place(now).turn === 60)).toBe(true);
  expect(place(other)).toEqual({ turn: 100, follow: false });
});

test("a place whose turns do not come is given up after half a minute, and later turns do not move the Chat", async () => {
  await farBack();
  const now = await open(held(await build()));
  expect(await until(() => Boolean(now.v.keepFrom))).toBe(true);
  now.v.keepFrom.at -= 30000;
  expect(await until(() => !now.v.keepBack)).toBe(true);
  go();
  await until(() => false, 800);
  expect([place(now), oldest(now)]).toEqual([{ turn: 180, follow: true }, 131]);
});

test("the half minute does not run while the window is hidden", async () => {
  await farBack();
  const now = await open(held(await build()));
  expect(await until(() => now.v.keepAsked === 1)).toBe(true);
  now.v.resting = true;
  now.v.keepFrom.at -= 60000;
  now.v.keepLand();
  now.v.resting = false;
  go();
  expect(await until(() => place(now).turn === 60)).toBe(true);
});

test("of two Chats that wait for their places, one that leaves takes its older turns out of what is loaded", async () => {
  await farBack();
  const Build = held(await build());
  const now = await open(Build);
  const other = await open(Build, "t5");
  const s = now.v.current();
  expect(await until(() => now.v.keepAsked === 1)).toBe(true);
  expect(endwin.reachPlace(other.v, s, 100)).toBe(true);
  expect(endwin.winOf(s).floor).toBe(60);
  now.v.readerMoved();
  now.v.keepLand();
  expect([endwin.winOf(s).floor, endwin.winOf(s).land.places.map((x) => x.p === other.v)]).toEqual([100, [true]]);
});

test("a dock move's place handed on by an update goes without its height, which was another pane's", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const k = was.v.keepState();
  expect(k.anchor).toBeTruthy();
  was.v.keepBack = k;
  keepOver(was.v);
  expect([placeOver("t4").sel, placeOver("t4").anchor]).toEqual([k.sel, null]);
  was.v.keepBack = { ...k, over: true };
  keepOver(was.v);
  expect(placeOver("t4").anchor).toEqual(k.anchor);
});

test("a copy from before the height was kept (1.5.0) hands on the height of its reader's turn too", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const { anchor, ...old } = was.v.keepState();
  expect(anchor).toBeTruthy();
  was.v.keepState = () => old;
  keepOver(was.v);
  expect(placeOver("t4").anchor).toEqual(anchor);
});

test("a turn that can no longer be asked for is given up, and the Chat stays at its end", async () => {
  await farBack();
  const Build = await build();
  Build.prototype.endOpts = ((f) => function (s) { return { ...f.call(this, s), caps: [] }; })(Build.prototype.endOpts);
  const now = await open(Build);
  expect(await until(() => !now.v.keepBack)).toBe(true);
  expect(place(now)).toEqual({ turn: 180, follow: true });
});

test("one replaced before its turns have numbers gives none of its own", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  was.v.current().endTail = { size: 1 };
  keepOver(was.v);
  expect(placeOver("t4")).toBe(null);
  was.v.current().endTail = null;
  keepOver(was.v);
  expect(placeOver("t4")?.sel).toBe(was.v.sel);
});

test("with two Chats on the terminal no place is taken, and none after ten seconds", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  was.v.mem.pane = "p0";
  keepOver(was.v);
  const at = placeOver("t4").at;
  expect([placeOver("t4", at + 9000)?.pane, placeOver("t4", at + 10000)]).toEqual(["p0", null]);
  // The same pane's again, as after a second reload: still one.
  keepOver(was.v);
  expect(placeOver("t4")?.pane).toBe("p0");
  was.v.mem.pane = "p1";
  keepOver(was.v);
  expect(placeOver("t4")).toBe(null);
});

test("another terminal's Chat does not take it", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const now = await open(await build(), "t5");
  await until(() => false, 300);
  expect(place(now).follow).toBe(true);
});

test("what is kept of the height: the first item clear of the header, and where it is", () => {
  const rows = [{ key: "spacer" }, { key: "0:1" }, { key: "md:0:1:0" }, { key: "day:0", kind: "day" }, { key: "tiles", kind: "wtop", turnKey: "0:2" }, { key: "0:2" }, { key: "0:3" }];
  const pre = [0, 10, 110, 410, 430, 450, 550, 650];
  const at = (listOff, more = {}) => anchorOf({ rowsMemo: rows, preArr: pre, viewRange: [1, 7], listOff, listH: 500, ...more });
  expect(at(110 - TOP_BAND)).toEqual({ key: "md:0:1:0", y: TOP_BAND });
  // A turn taller than the list, where a jump put its top; not one a pixel further up.
  expect([at(110 - TALL_TOP), at(111 - TALL_TOP)]).toEqual([{ key: "md:0:1:0", y: TALL_TOP }, { key: "0:3", y: 470 }]);
  // Neither a line that names no turn nor an item that lands with the one before it.
  expect(at(120)).toEqual({ key: "0:3", y: 430 });
  // In the middle of a long item, whose next one is below the pane, and before the list was laid out.
  expect(at(120, { viewRange: [2, 7], listH: 200 })).toBe(null);
  expect([at(0, { preArr: null }), at(0, { preArr: [0, 10] })]).toEqual([null, null]);
});

test("a turn taller than the pane whose top is at the header's edge or under it is the place, not the turn before", () => {
  const rows = [{ key: "0:1" }, { key: "0:2" }, { key: "0:3" }];
  const at = (y) => anchorOf({ rowsMemo: rows, preArr: [0, 1000, 3000, 5000], viewRange: [0, 2], listOff: 1000 - y, listH: 500 });
  // As a jump leaves it (main.js landTall).
  expect(at(TALL_TOP)).toEqual({ key: "0:2", y: TALL_TOP });
  expect([at(TALL_TOP - 1), at(1)]).toEqual([{ key: "0:2", y: TOP_BAND }, { key: "0:2", y: TOP_BAND }]);
  // From its top on it is the first item of the list, which is the place then.
  expect([at(0), at(-300)]).toEqual([null, null]);
  // With a later item in view, that one: its height is exact.
  expect(anchorOf({ rowsMemo: rows, preArr: [0, 1000, 1200, 5000], viewRange: [0, 3], listOff: 990, listH: 500 })).toEqual({ key: "0:3", y: 210 });
});

test("the Chat goes to that item at that height, by its turn's number in the new copy", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  const key = choose(was, 5);
  was.v.keepState = ((f) => function () { return { ...f.call(this), anchor: { key, y: 210 } }; })(was.v.keepState);
  const Build = await build();
  const asked = [];
  const { keepAt } = Build.prototype;
  Build.prototype.keepAt = function (p) { asked.push(p.scrollTo); return keepAt.call(this, p); };
  await open(Build);
  expect(await until(() => asked.length > 0)).toBe(true);
  expect(asked).toEqual([{ key, how: "land", at: 210, or: [key, key] }]);
});

test.each([["the newest turn", 0], ["a turn in the middle", 5]])("%s, taller than the pane and where a jump put it, is there again at the same height", async (_name, back) => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  const key = choose(was, back + 1);
  // Its list as Herdr laid it out: the turn before covers the first pixels, and no other turn is on the screen.
  const rows = was.v.rowsMemo, i = rows.findIndex((r) => r.key === key), before = rows[i - 1].key;
  Object.assign(was.v, { topKey: before, preArr: Float64Array.from({ length: rows.length + 1 }, (_, j) => j * 2000), viewRange: [i - 1, i + 1], listOff: i * 2000 - TALL_TOP, listH: 700 });
  const Build = await build();
  const asked = [];
  const { keepAt } = Build.prototype;
  Build.prototype.keepAt = function (p) { asked.push(p.scrollTo); return keepAt.call(this, p); };
  const now = await open(Build);
  expect(await until(() => asked.length > 0)).toBe(true);
  expect(asked[0]).toMatchObject({ key, how: "land", at: TALL_TOP });
  expect(place(now)).toEqual({ turn: turnAt(now, key), follow: false });
});

const seen = (p) => ({ sessions: p.v.sessions.length, si: p.v.sel ? Number(p.v.sel.split(":")[0]) : null, turn: turnAt(p, p.v.sel), follow: Boolean(p.v.follow) });
// The terminal goes on in another session, as after a /clear.
async function cleared(p) {
  p.v.pinned = session(7, { id: "00000000-0000-4000-8000-0000000000b7" });
  p.v.resolve(p.cx);
  expect(await until(() => p.v.sessions.length === 2 && p.v.sessions.every((s) => s.loaded) && !p.v.openActive())).toBe(true);
}

test("a /clear while such a turn loads back: the Chat stays at the new session's end, as with no update", async () => {
  const was = await farBack();
  await cleared(was);
  expect(seen(was)).toEqual({ sessions: 2, si: 1, turn: 7, follow: true });
  await farBack();
  const now = await open(held(await build()));
  expect(Boolean(now.v.keepBack)).toBe(true);
  await cleared(now);
  go();
  await until(() => false, 1500);
  expect([seen(now), now.v.keepBack]).toEqual([{ sessions: 2, si: 1, turn: 7, follow: true }, null]);
});

test("a /clear while the list opens: the Chat is at the new session's end", async () => {
  world(fixture("--extra", "12"));
  const was = await open(await build());
  choose(was, 5);
  const now = chat(await build());
  expect(await until(() => now.v.keepPlace)).toBe(true);
  await cleared(now);
  await until(() => false, 500);
  expect(seen(now)).toEqual({ sessions: 2, si: 1, turn: 7, follow: true });
});
