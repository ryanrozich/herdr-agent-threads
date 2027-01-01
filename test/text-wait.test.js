// bun test: a long session on a slow computer, where a draw has time for the text of a row or two
// (issue #926). The list shows once the rows in view have theirs, and a jump lands on rows that
// have theirs. Every ms is counted, not measured, so a run is the same on any machine. Made-up
// turns only, on Herdr's list as simList stands in for it.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { H, Threads, fakeH, fixture, pane, setup, simList, sliced } from "./render-harness.js";
import { oldLaid } from "../mods/agent-threads/oldlist.js";
import { JUMP_TEXT_MS, LAND_MS, OPEN_ALL_MS, fillWaits, jumpAgain, jumpBlanks, jumpWaits, openEnough } from "../mods/agent-threads/textwait.js";

setup();
const realNow = performance.now;
afterEach(() => { performance.now = realNow; setSystemTime(); H.listWindow = null; });

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const turn = (k, at) => [
  { k: "p", o: "human", t: `Prompt ${k}: check the cart total again`, ts: new Date(at).toISOString() },
  { k: "t", t: `Reply ${k}. ${"The totals agree with the cart. ".repeat(30 + (k % 9))}`, ts: new Date(at + 1).toISOString() },
  { k: "d", ms: 1, ts: new Date(at + 2).toISOString() },
];

// A pane with a session of n turns, drawn by a counted clock. A draw apart from its rows takes
// 28 ms, a turn's rows 0.4 ms to build and its text 12 ms to lay out.
const STOP = new Error("stopped");
async function slow(n, place = null, high = 600) {
  const { v, cx } = await pane(fixture("--only", "1"));
  sliced(v);
  v.debug = false;
  v.listH = high;
  const sim = simList(v);
  // Herdr stops a draw in its list, as it is asked for its rows, when stopIf says so.
  let stopIf = null;
  const rowsOf = H.listWindow;
  H.listWindow = (k) => { if (stopIf?.()) throw STOP; return rowsOf(k); };
  const s = newSession("00000000-0000-4000-8000-00000000000b", v.current().file);
  for (let k = 1; k <= n; k++) for (const e of turn(k, T0 - (n - k + 1) * 60000)) apply(s, e);
  let T = 0;
  const spend = (ms) => { T += ms; setSystemTime(new Date(T0 + T)); };
  performance.now = () => T;
  spend(0);
  for (const [name, ms] of [["reshape", 12], ["turnRows", 0.4]]) {
    v[name] = function (...a) { spend(ms); return Threads.prototype[name].apply(this, a); };
  }
  let q = [];
  let dirty = true;
  cx.timers = [];
  cx.timer.after = (ms, fn) => { q.push({ at: T + ms, fn }); };
  cx.notifyHook = () => { dirty = true; };
  v.shapeNext = v.buildNext = v.probeNext = false;
  let due = [];
  v.probeDue = function () { const d = Threads.prototype.probeDue.call(this); due.push(...d); return d; };
  const draw = () => {
    dirty = false;
    due = [];
    spend(28);
    try { v.render(cx); } catch (e) {
      if (e !== STOP) throw e;
      // Such a stop runs no catch: the watch stays set, and nothing the draw asked of the list is done.
      v.renderOpen = true;
      sim.ask = null;
      dirty = true;
      spend(50);
      return;
    }
    for (const [p, sig] of due) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
  };
  s.loaded = false;
  v.sessions = [s];
  if (place) v.keepPlace = { sel: `0:${place}`, scrollTo: { key: `0:${place}`, how: "center" } };
  draw();
  s.loaded = true;
  s.version++;
  dirty = true;
  // Draws and timers in their order until `done` says so. False when `max` ms went by first.
  const until = (done, max) => {
    const end = T + max;
    while (!done()) {
      if (T >= end) return false;
      if (dirty) { draw(); continue; }
      const now = q.filter((x) => x.at <= T).sort((a, b) => a.at - b.at);
      if (now.length) { q = q.filter((x) => x.at > T); for (const x of now) x.fn(cx); }
      else spend(Math.min(end, ...q.map((x) => x.at)) - T);
    }
    return true;
  };
  const blanks = () => v.baseRows.filter((r) => r.shape?.blank).length;
  const blankShown = () => v.rowsMemo.slice(...v.viewRange).filter((r) => r.shape?.blank).length;
  // Where a turn's top is, in px under the list's top. An open turn's first row is its head.
  const top = (key) => { const f = sim.last(); return Math.round(f.sizes.slice(0, f.keys.findIndex((k) => k === key || k === `rhead:${key}`)).reduce((a, h) => a + h, 0) - f.off); };
  // The agent writes a turn each `every` ms from now on.
  const writes = (every) => { let k = n; const next = () => { for (const e of turn(++k, T0 + T)) apply(s, e); cx.notify(); q.push({ at: T + every, fn: next }); }; q.push({ at: T + every, fn: next }); };
  return { v, cx, sim, stopIf: (f) => { stopIf = f; }, until, writes, blanks, blankShown, top, ms: () => T };
}

test("a long session shows once the rows in view have their text", async () => {
  const p = await slow(900);
  let built = null;
  const shown = p.until(() => { if (built == null && !p.v.rowJob && p.v.baseRows?.length >= 900) built = p.ms(); return !p.v.openActive(); }, 60000);
  expect(shown).toBe(true);
  // The wait starts with the first draw that has every row, and ends in the draws after it.
  expect(p.ms() - built).toBeGreaterThanOrEqual(OPEN_ALL_MS - 100);
  expect(p.ms() - built).toBeLessThan(OPEN_ALL_MS + 500);
  expect(p.blanks()).toBeGreaterThan(100);
  expect(p.blankShown()).toBe(0);
  // The rest comes in while the list shows, and the newest turn stays where it is.
  const at = p.top("0:900");
  const places = new Set();
  expect(p.until(() => { places.add(p.top("0:900")); return !p.blanks(); }, 60000)).toBe(true);
  expect([...places]).toEqual([at]);
}, 60000);

test("a session whose text is laid out in less time shows with all of it", async () => {
  const p = await slow(20);
  expect(p.until(() => !p.v.openActive(), 60000)).toBe(true);
  expect(p.ms()).toBeLessThan(OPEN_ALL_MS);
  expect(p.blanks()).toBe(0);
}, 60000);

// A computer so slow that the plain draws after a stopped one have no time for a text (wordsInPause).
const noTime = (v) => {
  const { textInView } = v;
  v.textInView = function (...a) { if (!(this.cutUntil > performance.now())) textInView.apply(this, a); };
};

// stopped: Herdr stops the first draw after the jump, and no text is laid out for 5 s after it, as
// after the last of several stops in a row.
for (const [n, stopped] of [[450], [160], [700], [450, true]]) {
  test(`a jump to turn ${n} while older rows wait for their text lands on it, and it stays there${stopped ? ", also when a draw is stopped" : ""}`, async () => {
    const p = await slow(900);
    p.until(() => !p.v.openActive(), 60000);
    const key = `0:${n}`;
    expect(p.v.baseRows[p.v.baseIndex.get(key)].shape.blank).toBe(true);
    const from = p.ms();
    p.v.action("jump", p.cx);
    p.v.setQuery(`#${n}`, p.cx);
    p.v.action("open", p.cx);
    if (stopped) { noTime(p.v); p.v.cutWait = 5000; p.v.renderOpen = true; }
    expect(p.v.sel).toBe(key);
    expect(p.until(() => !p.v.scrollTo, 20000)).toBe(true);
    expect(p.ms() - from).toBeLessThan(JUMP_TEXT_MS);
    if (stopped) expect(p.ms() - from).toBeGreaterThan(5000);
    // After the landing's last ask, up to the last row's text.
    const end = p.ms() + 200;
    p.until(() => p.ms() >= end, 1000);
    const at = p.top(key);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(200);
    const places = new Set();
    expect(p.until(() => { places.add(p.top(key)); return !p.blanks(); }, 60000)).toBe(true);
    // Within the px its place is rounded to.
    expect(Math.max(...[...places].map((y) => Math.abs(y - at)))).toBeLessThanOrEqual(1);
  }, 60000);
}

test("a jump just after a stopped draw lands on its turn with its words long before the pause is over", async () => {
  for (const n of [160, 450, 700]) {
    const p = await slow(900);
    p.until(() => !p.v.openActive(), 60000);
    const key = `0:${n}`;
    p.v.setQuery(`#${n}`, p.cx);
    p.v.cutWait = 5000;
    p.v.renderOpen = true;
    const from = p.ms();
    expect(p.until(() => !p.v.scrollTo, 20000)).toBe(true);
    expect(p.ms() - from).toBeLessThan(1000);
    const end = p.ms() + 200;
    p.until(() => p.ms() >= end, 1000);
    expect([p.v.cutUntil > performance.now(), p.blankShown()]).toEqual([true, 0]);
    expect(p.top(key)).toBeGreaterThanOrEqual(0);
    expect(p.top(key)).toBeLessThan(250);
  }
}, 60000);

// Its own message is too long for a draw in the pause, and the ones over it have room there.
test("a jump just after a stopped draw to a turn with a very long message, or reply, shows that turn, not the ones over it", async () => {
  for (const [how, what] of [["center", "message"], ["head", "message"], ["center", "reply"]]) {
    const p = await slow(900);
    p.until(() => !p.v.openActive(), 60000);
    const long = p.v.baseRows[p.v.baseIndex.get("0:450")].turn;
    const { replyText } = p.v;
    const text = "word ".repeat(60000);
    if (what === "reply") p.v.replyText = function (x) { return x === long ? text : replyText.call(this, x); };
    else long.prompt = text;
    p.v.sel = "0:450";
    p.v.follow = p.v.toBottom = false;
    p.v.scrollTo = { flash: false, key: "0:450", how };
    const from = p.ms();
    p.v.cutWait = 5000;
    p.v.renderOpen = true;
    p.cx.notify();
    p.until(() => p.ms() >= from + 4000, 5000);
    // The pause goes on past the wait for the text, as after one more stop.
    p.v.cutUntil = performance.now() + 5000;
    for (let k = 1; k < 20 && p.v.scrollTo; k++) { p.cx.notify(); p.until(() => !p.v.scrollTo || p.ms() >= from + 4000 + k * 500, 600); }
    expect(p.v.scrollTo).toBe(null);
    // To the end of that pause.
    const tops = new Set();
    for (let k = 0; k < 20 && p.v.cutUntil > performance.now(); k++) { p.cx.notify(); const at = p.ms() + 100; p.until(() => p.ms() >= at, 200); tops.add(p.top("0:450")); }
    expect([how, tops.size > 0, [...tops].filter((y) => y < 0 || y >= 400)]).toEqual([how, true, []]);
    // A reply's lines are counted in steps, in the pause too (longturn.js).
    expect([what, p.v.baseRows[p.v.baseIndex.get("0:450")].shape.blank ?? false]).toEqual([what, what === "message"]);
    // Under it they have their words.
    expect(p.v.baseRows[p.v.baseIndex.get("0:451")].shape.blank ?? false).toBe(false);
  }
}, 60000);

// Herdr stops a second draw 4 s after the first, so no row gets text for 9 s: longer than a jump
// waits (JUMP_TEXT_MS). It lands on rows with no text, which then grow.
// then: what the reader does after that landing and before the text comes. read: the turn has its own
// text before the jump, and the rows by it have none.
async function late(st, then = null, read = false, high = 600) {
  const p = await slow(900, null, high);
  p.until(() => !p.v.openActive(), 60000);
  if (read) {
    const i = p.v.baseIndex.get(st.key);
    const r = p.v.baseRows[i];
    p.v.shapeSpent = 0;
    p.v.baseRows[i] = { ...r, shape: p.v.shape(r.turn) };
    p.v.baseSizes[i] = p.v.height(p.v.baseRows[i]);
    p.v.fitKey = null;
  }
  noTime(p.v);
  const from = p.ms();
  const stop = () => { p.v.cutWait = 5000; p.v.renderOpen = true; p.cx.notify(); };
  p.v.sel = st.key;
  p.v.follow = p.v.toBottom = false;
  p.v.scrollTo = { flash: false, ...st };
  stop();
  p.until(() => p.ms() >= from + 4000, 5000);
  stop();
  // Something asks for a draw each half second, as a clock on screen does.
  for (let k = 1; k < 20 && p.v.scrollTo; k++) { p.cx.notify(); p.until(() => !p.v.scrollTo || p.ms() >= from + 4000 + k * 500, 600); }
  expect(p.v.scrollTo).toBe(null);
  // Taken with no text there.
  expect(p.ms() - from).toBeGreaterThanOrEqual(JUMP_TEXT_MS);
  expect(Boolean(p.v.baseRows[p.v.baseIndex.get(st.key)].shape.blank)).toBe(!read);
  expect(p.blanks()).toBeGreaterThan(100);
  p.until(() => p.ms() >= from + JUMP_TEXT_MS + 800, 2000);
  then?.(p);
  p.until(() => !p.blanks(), 60000);
  const end = p.ms() + 500;
  p.until(() => p.ms() >= end, 1000);
  return p;
}

for (const [what, st, y] of [["centred", { how: "center" }, 185], ["to the top", { how: "head" }, 32], ["level with its tick", { how: "head", at: 150 }, 150]]) {
  test(`a jump ${what} that gave up its wait for text is on its turn once the text is there`, async () => {
    const away = [];
    for (const n of [160, 450, 700]) {
      const p = await late({ key: `0:${n}`, ...st });
      if (Math.abs(p.top(`0:${n}`) - y) > 40) away.push(`${n}: ${p.top(`0:${n}`)}`);
      expect(p.v.landText ?? null).toBe(null);
    }
    expect(away).toEqual([]);
  }, 60000);
}

// A low pane, where the rows that grow push the turn jumped to out of view. stopped: Herdr stops the list
// that lands the jump made again, with that turn among its rows still, and it goes back to its place.
for (const stopped of [false, true]) {
  test(`a jump that gave up its wait has its turn in view in a low pane too${stopped ? ", also when the draw that makes it again is stopped" : ""}`, async () => {
    const away = [];
    for (const n of [160, 450, 700]) {
      let lost = 0;
      const p = await late({ key: `0:${n}`, how: "center" }, (p) => {
        expect(p.until(() => p.v.landText?.made, 20000)).toBe(true);
        if (!stopped) return;
        // Past the landing's own ask, 16 ms on.
        expect(p.until(() => !p.v.scrollTo, 2000)).toBe(true);
        const end = p.ms() + 20;
        p.until(() => p.ms() >= end, 60);
        expect(p.v.landText?.made).toBe(1);
        p.v.scrollAsk = null;
        // As main.js rowCut puts it back (cutPlace).
        p.v.landLate = { key: `0:${n - 1}`, y: 150, wheels: p.v.wheelN ?? 0, landN: p.v.landN, stay: true };
        p.cx.notify();
        // Out of view again, up to the look a moment later.
        lost += p.until(() => p.top(`0:${n}`) >= 260, LAND_MS) ? 1 : 0;
      }, false, 300);
      expect(lost).toBe(stopped ? 1 : 0);
      if (!(p.top(`0:${n}`) >= 0 && p.top(`0:${n}`) < 200)) away.push(`${n}: ${p.top(`0:${n}`)}`);
      expect(p.v.landText ?? null).toBe(null);
    }
    expect(away).toEqual([]);
  }, 60000);
}

// A turn that had its text at the landing can be read from then on: it is not taken to the middle when
// the rows by it get theirs, as long as it is in view.
test("a jump that gave up its wait leaves a turn in view that had its own text where it is", async () => {
  const jumps = [];
  for (const n of [160, 450, 700]) {
    const p = await late({ key: `0:${n}`, how: "center" }, (p) => {
      let to = p.v.scrollTo;
      Object.defineProperty(p.v, "scrollTo", { configurable: true, get: () => to, set: (x) => { if (x) jumps.push(x.key); to = x; } });
    }, true);
    const y = p.top(`0:${n}`);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(560);
    expect(p.v.landText ?? null).toBe(null);
  }
  expect(jumps).toEqual([]);
}, 60000);

// The draw that makes the jump again is itself stopped, each time one is made.
test("a jump made again in a draw that Herdr stops is asked for by the next one", async () => {
  const ends = [];
  for (const n of [160, 450, 700]) {
    let made = 0, stops = 0;
    const p = await late({ key: `0:${n}`, how: "center" }, (p) => {
      p.stopIf(() => {
        if ((p.v.landText?.made ?? 0) <= made) return false;
        made = p.v.landText.made;
        stops++;
        return true;
      });
    }, false, 300);
    ends.push([n, stops, p.top(`0:${n}`) >= 0 && p.top(`0:${n}`) < 200]);
  }
  expect(ends).toEqual([[160, 1, true], [450, 1, true], [700, 1, true]]);
}, 60000);

// Where the reader goes meanwhile is where they stay.
for (const [what, then, place] of [
  ["wheel", (p) => { p.sim.wheel(-3000); p.v.listWheel({ delta: { x: 0, y: 3000 } }, p.cx); p.cx.notify(); }, null],
  ["other jump", (p) => { p.v.sel = "0:700"; p.v.scrollTo = { key: "0:700", how: "center", flash: false }; p.cx.notify(); }, "0:700"],
  ["End", (p) => { p.v.action("latest", p.cx); }, "0:900"],
]) {
  test(`a jump that gave up its wait for text is not made again after the reader's ${what}`, async () => {
    let jumps = 0;
    const p = await late({ key: "0:450", how: "center" }, (p) => {
      then(p);
      let to = null;
      to = p.v.scrollTo;
      Object.defineProperty(p.v, "scrollTo", { configurable: true, get: () => to, set: (x) => { if (x?.key === "0:450") jumps++; to = x; } });
    });
    expect(jumps).toBe(0);
    expect(p.v.landText ?? null).toBe(null);
    if (place) expect(p.top(place)).toBeGreaterThanOrEqual(0);
    if (place) expect(p.top(place)).toBeLessThan(600);
    expect(Math.abs(p.top("0:450") - 185)).toBeGreaterThan(600);
  }, 60000);
}

// The first row on screen in each layout over ms, one entry a change.
const tops = (p, ms) => {
  const seen = [];
  const end = p.ms() + ms;
  p.until(() => { const k = p.sim.last().key; if (seen.at(-1) !== k) seen.push(k); return p.ms() >= end; }, ms + 1000);
  return seen;
};
// A pane shown while older rows wait, some turns above its end.
async function above(n) {
  const p = await slow(900);
  p.until(() => !p.v.openActive(), 60000);
  p.v.setQuery(`#${n}`, p.cx);
  p.until(() => !p.v.scrollTo, 20000);
  tops(p, 500);
  expect(p.blanks()).toBeGreaterThan(100);
  return p;
}

test("a step to a turn on screen does not take the list through other turns while older rows wait", async () => {
  const p = await above(880);
  p.v.action("prev", p.cx);
  expect(p.v.sel).toBe("0:879");
  // The place before it, and the one it goes to.
  expect(tops(p, 3000).length).toBeLessThanOrEqual(2);
  expect(p.top("0:879")).toBeGreaterThanOrEqual(0);
  expect(p.top("0:879")).toBeLessThan(400);
}, 60000);

// Rows above the view get their text, and with it another height, between any two draws here. n:
// turns with their text above them, and with none.
for (const [act, way] of [["prev", -1], ["next", 1]]) {
  test(`a step to the ${act === "prev" ? "turn before" : "next turn"} never shows turns the other way while older rows wait`, async () => {
    const wrong = [];
    for (const n of [450, 700, 850, 870, 880, 890]) {
      const p = await above(n);
      p.v.action(act, p.cx);
      const seen = tops(p, 3000).map((k) => Number(k.split(":")[1]));
      if (seen.some((k, i) => i > 0 && (k - seen[i - 1]) * way < 0)) wrong.push(`${n}: ${seen.join(" ")}`);
      expect(p.v.sel).toBe(`0:${n + way}`);
      expect(p.top(p.v.sel)).toBeGreaterThanOrEqual(0);
      expect(p.top(p.v.sel)).toBeLessThan(400);
    }
    expect(wrong).toEqual([]);
  }, 60000);
}

// how: a turn at the top (a day, a pin, a turn in the timeline: level with its tick, at), or centred.
for (const [what, how, at, y] of [["to the top", "head", null, 32], ["level with its tick", "head", 150, 150], ["centred", "center", null, 185]]) {
  test(`a jump ${what} lands on its turn while older rows wait, up or down, near or far`, async () => {
    const away = [];
    for (const from of [700, 870]) for (const d of [-60, -5, -1, 1, 5, 20]) {
      const p = await above(from);
      const key = `0:${from + d}`;
      p.v.scrollTo = { key, how, flash: false, ...(at == null ? {} : { at }) };
      p.cx.notify();
      // Past its landing's last ask, and the text of the rows around it.
      expect(p.until(() => !p.v.scrollTo, 9000)).toBe(true);
      tops(p, 1500);
      if (Math.abs(p.top(key) - y) > 40) away.push(`${from} to ${from + d}: ${p.top(key)}`);
    }
    expect(away).toEqual([]);
  }, 60000);
}

test("a step key held down lands on its way while rows get their text", async () => {
  const p = await above(870);
  let landed = 0;
  for (let k = 0; k < 30; k++) {
    p.v.action("prev", p.cx);
    const end = p.ms() + 90;
    p.until(() => p.ms() >= end, 200);
    if (!p.v.scrollTo) landed++;
  }
  expect(landed).toBeGreaterThan(27);
}, 60000);

test("the reader's wheel moves the list by what it turned while rows above get their text", async () => {
  const p = await above(870);
  tops(p, 1000);
  const { v, sim } = p;
  const render = v.render;
  const wrong = [];
  let n = 0;
  // A wheel just before each draw, up and down by turns.
  v.render = function (cx) {
    const y = p.top("0:870");
    const d = n++ % 2 ? 300 : -300;
    sim.wheel(d);
    render.call(this, cx);
    const by = p.top("0:870") - y;
    if (Math.abs(by - d) > 40) wrong.push(`${by} for ${d}`);
  };
  tops(p, 3000);
  expect(n).toBeGreaterThan(20);
  expect(wrong).toEqual([]);
}, 60000);

test("a turn opened while older rows wait goes to its place in one step, and shows more than its first line", async () => {
  for (const [n, most] of [[880, 1], [881, 2], [882, 3]]) {
    const p = await above(880);
    const key = `0:${n}`;
    const ys = [p.top(key)];
    p.v.toggle(key, p.cx);
    const end = p.ms() + 3000;
    p.until(() => { const y = p.top(key); if (ys.at(-1) !== y) ys.push(y); return p.ms() >= end; }, 4000);
    expect(p.v.open.has(key)).toBe(true);
    expect(ys.length).toBeLessThanOrEqual(most);
    // Never over the view's top, and at the end well inside its 600 px.
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(ys.at(-1)).toBeLessThan(500);
  }
}, 60000);

test("what is on screen stays in place while a step waits for its turn's text", async () => {
  const p = await above(700);
  const at = p.top("0:700");
  p.v.action("prev", p.cx);
  p.v.action("prev", p.cx);
  p.v.action("prev", p.cx);
  const ys = [];
  const heights = new Set();
  // Up to the draw that takes the step, which lands it.
  while (p.v.scrollTo) { const n = p.sim.frames.length; p.until(() => p.sim.frames.length > n, 500); if (p.v.scrollTo) { ys.push(p.top("0:700")); heights.add(p.v.slotsMemo); } }
  expect(heights.size).toBeGreaterThan(1);
  expect(Math.max(...ys.map((y) => Math.abs(y - at)))).toBeLessThanOrEqual(1);
}, 60000);

test("a turn opened while older rows wait is shown from its top", async () => {
  const p = await above(880);
  p.v.toggle("0:880", p.cx);
  const seen = tops(p, 3000);
  expect(p.v.open.has("0:880")).toBe(true);
  expect(seen.length).toBeLessThanOrEqual(3);
  expect(p.top("0:880")).toBeGreaterThanOrEqual(0);
  expect(p.top("0:880")).toBeLessThan(200);
}, 60000);

test("a turn opened with the list held at its end while older rows wait is shown from its top", async () => {
  const p = await slow(900);
  p.until(() => !p.v.openActive(), 60000);
  expect(p.v.toBottom).toBe(true);
  // From the press on, which may turn out to be a double click and open nothing.
  p.v.openAfterPress("0:898", p.cx);
  expect(p.v.toBottom).toBe(false);
  p.v.toBottom = true;
  p.v.toggle("0:898", p.cx);
  tops(p, 3000);
  expect(p.top("0:898")).toBeGreaterThanOrEqual(0);
  expect(p.top("0:898")).toBeLessThan(200);
}, 60000);

test("a turn pressed at the list's end while the agent writes and older rows wait is shown from its top", async () => {
  const p = await slow(900);
  p.until(() => !p.v.openActive(), 60000);
  p.writes(150);
  tops(p, 3000);
  expect(p.v.follow).toBe(true);
  p.v.openAfterPress("0:910", p.cx);
  tops(p, 3000);
  expect(p.v.open.has("0:910")).toBe(true);
  expect(p.top("0:910")).toBeGreaterThanOrEqual(0);
  expect(p.top("0:910")).toBeLessThan(500);
}, 60000);

test("a list made anew after a stopped row stays at its place while older rows wait", async () => {
  const p = await above(450);
  const y = p.top("0:450");
  p.v.scrollTo = { key: p.v.topKey, how: "top", own: true };
  p.cx.notify();
  const seen = tops(p, 3000);
  expect(seen.length).toBeLessThanOrEqual(2);
  expect(Math.abs(p.top("0:450") - y)).toBeLessThan(300);
}, 60000);

// A pane whose rows all have their text, shown at turn n of 200, with what its list was last laid out for.
async function settled(n) {
  const p = await slow(200);
  expect(p.until(() => !p.v.openActive() && !p.blanks(), 60000)).toBe(true);
  p.v.setQuery(`#${n}`, p.cx);
  p.until(() => !p.v.scrollTo, 20000);
  tops(p, 1500);
  return p;
}
// Herdr stops a draw that asked for a scroll, and lays out the list of the draw before it again,
// `times` times, which takes that scroll with its own rows' heights. change: what the draw is for,
// a taller row above the view in any case. Gives what it asked for.
function stopped(p, { times = 1, early = false, late = false, change = () => {} } = {}) {
  const { v, cx, sim } = p;
  let laid = null;
  const items = v.listItems;
  v.listItems = function (...a) { laid = a; return items.apply(this, a); };
  cx.notify();
  p.until(() => laid, 500);
  v.listItems = items;
  const [t, rows, slots, , ...rest] = laid;
  v.baseSizes[10] += 900;
  change();
  v.fitKey = null;
  const window = H.listWindow;
  if (late) {
    // Its list is not laid out: the stop came after the draw returned.
    H.listWindow = () => null;
    v.render(cx);
  } else {
    H.listWindow = () => { throw new Error("stopped"); };
    expect(() => v.render(cx)).toThrow("stopped");
    v.renderOpen = true;
  }
  H.listWindow = window;
  const ask = sim.ask;
  sim.ask = null;
  const pre = [0];
  for (const h of slots) pre.push(pre.at(-1) + h);
  // The near edge of the row it asks for, with its height in that list: its own has it cut short.
  const i = ask.end ? rows.length - 1 : ask.i;
  sim.off = Math.max(0, pre[i] < sim.off ? pre[i] : Math.max(sim.off, pre[i + 1] - v.listH));
  const start = pre.findIndex((y) => y > sim.off) - 1;
  const past = pre.findIndex((y) => y > sim.off + v.listH);
  const lay = () => v.listItems(t, rows, slots, { start, end: past < 0 ? rows.length : Math.min(past + 1, rows.length) }, ...rest);
  for (let n = 0; n < times; n++) lay();
  if (early) {
    const build = v.rows;
    v.rows = () => { throw new Error("stopped"); };
    expect(() => v.render(cx)).toThrow("stopped");
    v.rows = build;
    v.renderOpen = true;
    expect(sim.ask).toBe(null);
    lay();
  }
  cx.notify();
  tops(p, 1500);
  return ask;
}
for (const times of [1, 3]) {
  test(`the turn read stays in place when the list before a stopped draw takes its scroll, laid out ${times} times`, async () => {
    const p = await settled(100);
    const y = p.top("0:100");
    for (let k = 0; k < 3; k++) stopped(p, { times });
    expect(Math.abs(p.top("0:100") - y)).toBeLessThanOrEqual(2);
  }, 60000);
}

test("the turn read stays in place when the draw after a stopped one is stopped too, before it asks", async () => {
  const p = await settled(100);
  const y = p.top("0:100");
  for (let k = 0; k < 3; k++) stopped(p, { early: true });
  expect(Math.abs(p.top("0:100") - y)).toBeLessThanOrEqual(2);
}, 60000);

test("the turn read stays in place when a draw is stopped after its end, before its list is laid out", async () => {
  const p = await settled(100);
  const y = p.top("0:100");
  for (let k = 0; k < 3; k++) stopped(p, { late: true });
  expect(Math.abs(p.top("0:100") - y)).toBeLessThanOrEqual(2);
}, 60000);

// Herdr lays a list out once its draw has returned.
test("the list of a draw that ended is noted as it is laid out", async () => {
  const p = await settled(100);
  const { v, cx } = p;
  const was = v.stay.slots;
  v.baseSizes[10] += 900;
  v.fitKey = null;
  const window = H.listWindow;
  H.listWindow = () => null;
  v.render(cx);
  H.listWindow = window;
  expect(v.scrollAsk.stay).toBe(true);
  expect(v.stay.slots).toBe(was);
  const i = v.rowIndex("0:100");
  H.lastList.draw({ start: i, end: i + 2 }, cx);
  expect(v.stay.slots).toBe(v.slotsMemo);
  expect(v.stay.slots).not.toBe(was);
}, 60000);

test("a wheel before a stopped draw is not undone", async () => {
  const p = await settled(100);
  const y = p.top("0:100");
  stopped(p, { change: () => p.sim.wheel(150) });
  expect(Math.abs(p.top("0:100") - y - 150)).toBeLessThanOrEqual(2);
}, 60000);

test("following stays off when a stopped draw's scroll was for the end", async () => {
  const p = await settled(197);
  expect([p.v.follow, p.v.sel]).toEqual([false, "0:197"]);
  // The rows under it come to less than they were, so its place is at the end now.
  const ask = stopped(p, { change: () => { for (let i = p.v.baseRows.length - 3; i < p.v.baseRows.length; i++) p.v.baseSizes[i] = 30; } });
  expect(ask.end).toBe(true);
  expect([p.v.follow, p.v.sel]).toEqual([false, "0:197"]);
}, 60000);

test("the loading state stays until a place kept from another Chat has its text", async () => {
  const p = await slow(900, 450);
  p.until(() => !p.v.openActive(), 60000);
  expect(p.v.sel).toBe("0:450");
  expect(p.v.scrollTo).toBe(null);
  expect(p.blanks()).toBeGreaterThan(100);
  for (const n of [449, 450, 451]) expect(p.v.baseRows[p.v.baseIndex.get(`0:${n}`)].shape.blank).toBeFalsy();
  // Its landing asks for it in the frames after, as in a short session.
  expect(tops(p, 300).at(-1)).toBe("0:449");
  expect(p.top("0:450")).toBeGreaterThanOrEqual(0);
  expect(p.top("0:450")).toBeLessThan(400);
}, 60000);

// The rules by themselves, on a pane with only what they read. h: each row's height, blank: the
// rows with no text yet.
const list = (blank, extra = {}) => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ key: `0:${i}`, turn: { n: i }, shape: { blank: blank.includes(i) } }));
  return { rowsMemo: rows, slotsMemo: rows.map(() => 100), baseRows: rows, staleRows: blank, listH: 250, viewRange: [3, 6], opening: {}, scrollTo: { key: "0:4" }, after: () => {}, rowIndex: (key) => rows.findIndex((r) => r.key === key), keptShape: () => null, ...extra };
};
const keys = (p) => jumpBlanks(p).map((r) => r.key);

test("a row in view with no text holds the opening for as long as it has none", () => {
  let t = 0;
  const clock = (ms) => { t = ms; setSystemTime(new Date(T0 + t)); };
  for (const [stale, want] of [[[4], false], [[2, 6], true], [[], true]]) {
    const p = list([], { staleRows: stale });
    clock(1000);
    expect(openEnough(p, p.rowsMemo)).toBe(false);
    clock(t + OPEN_ALL_MS - 1);
    expect(openEnough(p, p.rowsMemo)).toBe(false);
    clock(t + 1);
    expect(openEnough(p, p.rowsMemo)).toBe(want);
  }
  const p = list([], { staleRows: [], viewRange: null });
  openEnough(p, p.rowsMemo);
  clock(t + OPEN_ALL_MS);
  expect(openEnough(p, p.rowsMemo)).toBe(false);
});

test("a jump waits for its own row, then for those a pane's height around it", () => {
  expect(keys(list([3, 4, 5]))).toEqual(["0:4"]);
  expect(keys(list([2, 3, 5, 6]))).toEqual(["0:3", "0:5"]);
  // 250 px are the three rows next to it.
  expect(keys(list([1, 7]))).toEqual(["0:1", "0:7"]);
  expect(keys(list([0, 8]))).toEqual([]);
});

test("no row is waited for by a scroll to the end, one that keeps the place, or when only a build can fill it", () => {
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  expect(keys(list(all, { toBottom: true }))).toEqual([]);
  expect(keys(list(all, { view: "pinned" }))).toEqual([]);
  expect(keys(list(all, { scrollTo: null }))).toEqual([]);
  expect(keys(list(all, { scrollTo: { key: "0:4", keep: true } }))).toEqual([]);
  expect(keys(list(all, { scrollTo: { key: "0:4", own: true } }))).toEqual([]);
  expect(keys(list(all, { scrollTo: { key: "0:99" } }))).toEqual([]);
  expect(keys(list(all, { keptShape: () => ({ thumbs: 1 }) }))).toEqual([]);
  // Its text is made, and a draw stopped before the row took it.
  expect(keys(list(all, { keptShape: () => ({}) }))).toEqual(["0:4"]);
  // A place that is gone: the next best, else the turn's head.
  expect(keys(list(all, { scrollTo: { key: "gone", or: ["gone too", "0:3"], head: "0:5" } }))).toEqual(["0:3"]);
  expect(keys(list(all, { scrollTo: { key: "gone", head: "0:5" } }))).toEqual(["0:5"]);
});

test("only a list that is not the newest draw's takes the scroll of a stopped draw", () => {
  const [old, now] = [[1], [2]];
  const pane = (x = {}) => ({
    renderOpen: true, slotsMemo: now, listNew: old, scrollAsk: { stay: true }, listOff: 130,
    stay: { key: "0:4", y: 50, end: 250, headY: 40, headEnd: 50, off: 100, at: 90 },
    trackOff() { this.scrollAsk = null; this.listOff = 700; }, ...x,
  });
  const p = pane();
  expect(oldLaid(p, old, {})).toBe(true);
  // 30 px wheeled since, and the list is at 700 now.
  const place = { key: "0:4", y: 20, end: 220, headY: 10, headEnd: 20, off: 700, at: null };
  expect(p.stay).toEqual(place);
  // Laid out again: a wheel from here on counts.
  p.trackOff = () => { p.listOff = 650; };
  expect(oldLaid(p, old, {})).toBe(true);
  expect([p.stay, p.listOff]).toEqual([place, 650]);
  // The draw after it, stopped before it asks for a scroll, and one that ended.
  expect(oldLaid(p, old, {})).toBe(true);
  expect(oldLaid({ ...p, renderOpen: false }, old, {})).toBe(false);
  // Stopped after its end, and one whose heights were made anew since, before its list was laid out.
  expect(oldLaid(pane({ renderOpen: false, listNew: now }), old, {})).toBe(true);
  expect(oldLaid(pane({ renderOpen: false, listNew: now, slotsMemo: [3] }), now, {})).toBe(false);
  expect(oldLaid(pane({ scrollAsk: null, oldTook: [1] }), old, {})).toBe(false);
  expect(oldLaid(pane(), now, {})).toBe(false);
  for (const x of [{ renderOpen: false }, { scrollAsk: {} }, { scrollAsk: null }, { stay: null }]) expect(oldLaid(pane(x), old, {})).toBe(false);
});

const at = (ms) => setSystemTime(new Date(T0 + ms));

test("a scroll gives up its wait for text in the end, and the next one has its own", () => {
  at(0);
  const p = list([4]);
  expect(jumpWaits(p)).toBe(true);
  // The next digit typed: another scroll, the same wait.
  p.scrollTo = { key: "0:4" };
  at(JUMP_TEXT_MS - 1);
  expect(jumpWaits(p)).toBe(true);
  at(JUMP_TEXT_MS);
  expect(jumpWaits(p)).toBe(false);
  // Taken, or dropped by the reader's wheel: the next draw finds none.
  p.scrollTo = null;
  fillWaits(p);
  at(3 * JUMP_TEXT_MS);
  p.scrollTo = { key: "0:4" };
  expect(jumpWaits(p)).toBe(true);
});

test("a scroll whose rows have their text is taken at once, and one while rows are built or change width waits as before", () => {
  expect(jumpWaits(list([0]))).toBe(false);
  expect(jumpWaits(list([]))).toBe(null);
  expect(jumpWaits(list([4], { rowJob: {} }))).toBe(null);
  for (const staleRows of [[4, 5], [5, 4]]) expect(jumpWaits(list([4], { staleRows }))).toBe(null);
  // Asked again with another list of them, after a change of width.
  const wide = list([4]);
  expect(jumpWaits(wide)).toBe(true);
  wide.staleRows = [4, 5];
  expect(jumpWaits(wide)).toBe(null);
  // #5 has just got its text.
  const got = list([4], { staleRows: [4, 5] });
  got.keptShape = (turn) => (turn.n === 5 ? got.baseRows[5].shape : null);
  expect(jumpWaits(got)).toBe(true);
  for (const st of [null, { key: "0:4", keep: true }]) expect(jumpWaits(list([4], { scrollTo: st }))).toBe(null);
  // The pane's own is taken at once, and a jump that waits keeps its clock.
  const own = list([4], { scrollTo: { key: "0:4", own: true }, textSince: 5 });
  expect([jumpWaits(own), own.textSince]).toEqual([false, 5]);
  // The rows around the last one had theirs: the next scroll has a wait of its own.
  at(0);
  const p = list([4]);
  jumpWaits(p);
  at(JUMP_TEXT_MS);
  p.scrollTo = { key: "0:8" };
  expect(jumpWaits(p)).toBe(false);
  p.scrollTo = { key: "0:4" };
  expect(jumpWaits(p)).toBe(true);
  expect(jumpWaits(list([4], { view: "pinned" }))).toBe(null);
  expect(jumpWaits(list([4], { toBottom: true }))).toBe(null);
});

// A list whose jump to #4 gave up its wait and landed, with no text there; then what has come since.
const landed = (more = {}, text = true) => {
  at(0);
  const p = list([4], { landN: 2, sel: "0:4", scrollTo: { key: "0:4", how: "center", flash: true, until: 9, held: true, person: true } });
  jumpWaits(p);
  at(JUMP_TEXT_MS);
  expect(jumpWaits(p)).toBe(false);
  Object.assign(p, { scrollTo: null, landN: 3 });
  if (text) p.baseRows[4].shape = { height: 200 };
  Object.assign(p, more);
  jumpAgain(p, {});
  return p;
};

// The jump made again is taken by a draw, and its turn is y px under the list's top from then on.
const taken = (p, y) => { p.landN++; p.scrollTo = null; p.stay = { key: "0:4", y }; };

test("a jump that gave up its wait is made again when its rows have their text", () => {
  const p = landed({}, false);
  expect([p.scrollTo, p.landText.key]).toEqual([null, "0:4"]);
  p.baseRows[4].shape = { height: 200 };
  // Not while the list holds a place over a change of width.
  p.anchor = {};
  jumpAgain(p, {});
  expect(p.scrollTo).toBe(null);
  p.anchor = null;
  jumpAgain(p, {});
  // With no flash of its turn a second time, and not as the reader's own scroll. To the top it waits
  // one more draw, for the measures of the text just in (waited).
  const st = { key: "0:4", how: "center", flash: false, waited: true, again: true };
  expect(p.scrollTo).toEqual(st);
  // On its way, whatever the number of draws that land it: Herdr stopped the first.
  jumpAgain(p, {});
  p.landN++;
  jumpAgain(p, {});
  expect(p.scrollTo).toEqual(st);
  // Its turn is in view: over, and only seen once the landing's own asks are.
  taken(p, 20);
  // A draw is asked for to look: nothing else may ask for one.
  const asked = [];
  p.after = (_cx, ms) => { asked.push(ms); };
  jumpAgain(p, {});
  expect(asked).toEqual([LAND_MS]);
  at(JUMP_TEXT_MS + LAND_MS - 1);
  jumpAgain(p, {});
  expect([p.scrollTo, p.landText.key]).toEqual([null, "0:4"]);
  at(JUMP_TEXT_MS + LAND_MS);
  jumpAgain(p, {});
  expect([p.scrollTo, p.landText]).toEqual([null, null]);
  // One that had its text in time is over with its landing.
  const q = list([0], { landN: 2 });
  expect(jumpWaits(q)).toBe(false);
  expect(q.landText).toBe(undefined);
});

test("a jump made again that did not bring its turn into view is made three times at most", () => {
  const p = landed();
  let made = 0;
  for (let k = 1; k < 8 && p.scrollTo; k++) {
    made++;
    taken(p, 400);
    jumpAgain(p, {});
    at(JUMP_TEXT_MS + k * 2 * LAND_MS);
    jumpAgain(p, {});
  }
  expect([made, p.scrollTo, p.landText]).toEqual([3, null, null]);
});

test("a jump made again waits for no text of the rows under its turn", () => {
  for (const [row, waits] of [[3, true], [4, true], [5, false]]) {
    const p = landed({}, false);
    p.baseRows[4].shape = { height: 200 };
    p.baseRows[row].shape = { blank: true };
    jumpAgain(p, {});
    expect([row, p.scrollTo === null]).toEqual([row, waits]);
    // Nor does the draw that takes it. A first jump shows its turn with the rows round it.
    p.textSince = null;
    if (!waits) expect([jumpWaits(p), jumpWaits({ ...p, scrollTo: { key: "0:4", how: "center" }, textSince: null })]).toEqual([false, true]);
  }
});

// One held as the jump landed is no new one, and nor is its release outside the list.
test("a jump that gave up its wait is made again under a press that was there before it", () => {
  const held = {};
  for (const [press, again] of [[held, true], [null, true], [{}, false]]) {
    at(0);
    const p = list([4], { landN: 2, sel: "0:4", pressAt: held, scrollTo: { key: "0:4", how: "center" } });
    jumpWaits(p);
    at(JUMP_TEXT_MS);
    jumpWaits(p);
    Object.assign(p, { scrollTo: null, landN: 3 });
    p.baseRows[4].shape = { height: 200 };
    p.pressAt = press;
    jumpAgain(p, {});
    expect([press, Boolean(p.scrollTo)]).toEqual([press, again]);
  }
});

// The turn had its own text at the landing, and the one over it none. y: where the row held, #3, is.
test("a jump that gave up its wait to a turn with its own text is made again only when that is out of view", () => {
  for (const [y, again] of [[20, false], [-100, false], [-101, true], [109, false], [110, true]]) {
    at(0);
    const p = list([3], { landN: 2, stay: { key: "0:3", y } });
    jumpWaits(p);
    at(JUMP_TEXT_MS);
    expect(jumpWaits(p)).toBe(false);
    Object.assign(p, { scrollTo: null, landN: 3 });
    p.baseRows[3].shape = { height: 100 };
    // A draw later, with the measures.
    jumpAgain(p, {});
    expect([p.scrollTo, p.landText.key]).toEqual([null, "0:4"]);
    jumpAgain(p, {});
    expect([y, Boolean(p.scrollTo), Boolean(p.landText)]).toEqual([y, again, again]);
  }
  // Held from a row under it: #6 at 150 puts #4 at -50, at 200 on the edge.
  for (const [y, again] of [[150, true], [200, false]]) {
    at(0);
    const p = list([3], { landN: 2, stay: { key: "0:6", y } });
    jumpWaits(p);
    at(JUMP_TEXT_MS);
    jumpWaits(p);
    Object.assign(p, { scrollTo: null, landN: 3 });
    p.baseRows[3].shape = { height: 100 };
    jumpAgain(p, {});
    jumpAgain(p, {});
    expect([y, Boolean(p.scrollTo)]).toEqual([y, again]);
  }
});

test("a jump that gave up its wait is let go when the reader has gone elsewhere", () => {
  const other = { key: "0:8" };
  for (const more of [{ toBottom: true }, { follow: true }, { view: "pinned" }, { landN: 4 }, { wheelN: 1 }, { readerMoves: 1 }, { holds: 1 }, { sel: "0:5" }, { pressAt: {} }]) {
    const p = landed(more);
    expect([more, p.scrollTo, p.landText]).toEqual([more, null, null]);
  }
  // Nor is it taken when it is on its way by then, as after a stopped draw.
  for (const more of [{}, { wheelN: 1 }, { readerMoves: 1 }, { holds: 1 }, { sel: "0:5" }, { pressAt: {} }]) {
    const p = landed({ renderWant: {} });
    expect(p.scrollTo.again).toBe(true);
    Object.assign(p, more);
    jumpAgain(p, {});
    const stays = !Object.keys(more).length;
    // renderWant: what the draw after a stopped one asks for.
    expect([more, Boolean(p.scrollTo), Boolean(p.landText), Boolean(p.renderWant.scrollTo)]).toEqual([more, stays, stays, stays]);
  }
  const p = landed({ scrollTo: other });
  expect([p.scrollTo, p.landText]).toEqual([other, null]);
});

test("rows out of view get no text while a scroll waits and lands", () => {
  at(0);
  const p = list([0], { scrollTo: null, landN: 3 });
  // Its first look at the count of landings.
  fillWaits(p);
  at(LAND_MS);
  expect(fillWaits(p)).toBe(false);
  p.scrollTo = { key: "0:4" };
  expect(fillWaits(p)).toBe(true);
  expect(fillWaits({ ...p, follow: true })).toBe(false);
  expect(fillWaits({ ...p, toBottom: true })).toBe(false);
  expect(fillWaits({ ...p, view: "pinned" })).toBe(false);
  expect(fillWaits({ ...p, rowJob: {} })).toBe(false);
  p.scrollTo = null;
  p.landN = 4;
  expect(fillWaits(p)).toBe(true);
  at(2 * LAND_MS - 1);
  expect(fillWaits(p)).toBe(true);
  at(2 * LAND_MS);
  expect(fillWaits(p)).toBe(false);
});
