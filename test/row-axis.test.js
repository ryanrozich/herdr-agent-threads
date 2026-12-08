// bun test: the poll sends no px size to the Chat, the Trajectory or the Pinned column while their
// own sizes show that they are one under the other (the Trajectory dropped under the Chat, say). A
// px size has no axis in Herdr: sent to a pane that sits in a column it is a height, and two of
// them run past the window's bottom edge. What the mod follows is as before; the keys and the
// splits are stack-keys.test.js.
// The figures are from a run of Herdr 0.1.18: Chat 604 and Trajectory 364 (Herdr px), 682 high
// inside their frames; then both 974 wide and 321 high.
import { test, expect } from "bun:test";
import { draw, frame, H, handlerAfterId, keyEv, log, makeCx, pinPane, settle, setup, state, Threads } from "./render-harness.js";

setup();

const FRAME = 2;
const K = 462.5922960590695;

// The Chat (p2), the Trajectory (p4) and the Pinned column (p3), those named in n, with the
// row's (or the pair's) record as it lands. put() gives a pane its size through its own
// on_size_change; run() moves the clock and lets each pane measure. Widths are Herdr px,
// heights are inside the frame. learn: the row stands still first, as it does after it lands.
async function row(n, { high = 682, learn = true } = {}) {
  const { v, cx } = await pinPane("--extra", "6");
  v.debug = false;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  let now = 1_000_000;
  const real = Date.now;
  Date.now = () => now;
  // A setup that throws leaves no faked clock to the tests after it.
  try {
  const inst = { p2: { x: v, c: cx } };
  const add = async (id, view, key) => {
    state.panes.push({ pane: id, tab: "A", terminal: null, mod: "agent-threads" });
    state.shared[key] = { t4: { pane: id } };
    const props = state.props;
    state.props = { ...props, view };
    const x = new Threads();
    const c = makeCx();
    x.init(state.props, c);
    await settle(x);
    x.debug = false;
    state.props = props;
    x.myPane = id;
    x.mem.pane = id;
    inst[id] = { x, c };
  };
  v.myPane = "p2";
  v.mem.pane = "p2";
  if (n.p4) await add("p4", "trajectory", "threads.trajByTerminal");
  if (n.p3) await add("p3", "pinned", "threads.pinnedByTerminal");
  const put = (id, w, h) => {
    const { x, c } = inst[id];
    const f = frame(x, c);
    stands();
    const on = handlerAfterId(f, "threads-root", "on_size_change");
    on({ width: (w - FRAME) * x.zoom(), height: h * x.zoom() }, c);
  };
  // What a test set up must still be there when the act begins: put() draws before it gives the
  // size, and a draw polls (hold() before the act; the first size, or a check of its own, asks,
  // with the writes that draw left for later made first).
  let held = null;
  const hold = (get) => { held = { get, was: JSON.stringify(get()) }; };
  const stands = () => { const h = held; held = null; if (!h) return; for (const { c } of Object.values(inst)) c.flush(0); expect(JSON.stringify(h.get())).toBe(h.was); };
  const all = (sizes) => { for (const [id, [w, h]] of Object.entries(sizes)) put(id, w, h); };
  const poll = (id) => {
    const { x, c } = inst[id];
    if (id === "p3" && !n.p4) x.pairPoll(c);
    else x.rowPoll(c);
    c.flush(0);
    c.timers = [];
  };
  const run = (ms, every = 50) => { for (let s = 0; s < ms; s += every) { now += every; for (const id of Object.keys(inst)) poll(id); } };
  all(Object.fromEntries(Object.entries(n).map(([id, w]) => [id, [w, high]])));
  draw(v, cx);
  v.trajChatBack = null;
  v.splitAsk = v.rowPlan = v.rowLand = null;
  const ids = { chat: "p2", ...(n.p4 ? { traj: "p4" } : {}), ...(n.p3 ? { pin: "p3" } : {}) };
  const rec = { k: K, S: 0.5, ids, n: { ...n } };
  v.rowPending = undefined;
  v.rowSeen = null;
  if (n.p4) state.shared["threads.row"] = { t4: rec };
  else state.shared["threads.pinPair"] = { t4: { k: K, S: 0.5, m: n.p2, p: n.p3 } };
  if (learn) run(700);
  H.log = [];
  const t = { v, cx, inst, put, all, run, ids, n, rec, hold, stands };
  t.now = () => now;
  t.record = () => (v.rowPending !== undefined ? v.rowPending : state.shared["threads.row"]?.t4);
  t.asks = () => log.filter(([k, name]) => k === "run" && name === "layout.resize").map(([, , a]) => [a.id, a.px != null ? `${a.px} px` : "weight"]);
  t.clear = () => { H.log = []; };
  t.restore = () => { Date.now = real; };
  t.tick = (ms) => { now += ms; };
  return t;
  } catch (e) {
    Date.now = real;
    throw e;
  }
}
const on = async (n, opts, fn) => { const t = await row(n, opts); try { await fn(t); } finally { t.restore(); } };
const two = { p2: 604, p4: 364 };
const three = { p2: 604, p4: 364, p3: 380 };
const pair = { p2: 604, p3: 364 };
const px = (o) => Object.entries(o).map(([id, w]) => [id, `${w} px`]);
const halves = { p2: [974, 321], p4: [974, 321] };

// ---- one under the other: nothing is sent, and the record stays as it was

for (const [name, n, sizes] of [
  ["the Trajectory under the Chat, halves (the run's figures)", two, halves],
  ["the Trajectory under the Chat, its divider moved", two, { p2: [974, 400], p4: [974, 242] }],
  ["the Chat under the Trajectory, halves", two, { p2: [367, 321], p4: [367, 321] }],
  ["the Trajectory under the Chat, the column beside them", three, { p2: [974, 321], p4: [974, 321], p3: [382, 682] }],
  ["the three in one column", three, { p2: [1360, 205], p4: [1360, 205], p3: [1360, 205] }],
  ["the Trajectory under the terminal, the Chat beside them", two, { p2: [700, 682], p4: [560, 321] }],
  ["halves in a window whose width changed as well", two, { p2: [1300, 321], p4: [1300, 321] }],
  ["nearly halves, the divider 20 px off", two, { p2: [974, 331], p4: [974, 311] }],
]) {
  test(`${name}: no px is sent, and the row's record stays`, async () => {
    await on(n, {}, (t) => {
      t.all(sizes);
      t.run(3000);
      expect(t.asks()).toEqual([]);
      expect(t.record()).toEqual(t.rec);
    });
  });
}

// Each pane hears of its size in its own callback, in either order and at any time.
for (const first of ["p2", "p4"]) {
  for (const late of [100, 400, 550, 900]) {
    test(`the Trajectory under the Chat, ${first} hearing of it first and the other ${late} ms later: no px is sent`, async () => {
      await on(two, {}, (t) => {
        t.put(first, 974, 321);
        t.run(late);
        t.put(first === "p2" ? "p4" : "p2", 974, 321);
        t.run(3000);
        expect(t.asks()).toEqual([]);
        expect(t.record()).toEqual(t.rec);
      });
    });
  }
}

test("widths a key asked for, and the panes put one under the other before they are checked: nothing is sent", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { ...t.rec, want: { n: { p2: 564, p4: 404 }, at: Date.now() } } };
    // The widths have just changed: put() draws, and a draw polls, so not still at the old ones.
    t.v.rowSeen = null;
    t.hold(() => state.shared["threads.row"]);
    t.all(halves);
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
  });
});

test("a second Threads pane in the tab while one is under the other: the row's widths are not sent as px", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
    t.run(2000);
    expect(t.asks()).toEqual([]);
  });
});

// ---- the panes known to be one under the other stay known, whatever their sizes do

for (const [name, sizes] of [
  ["the window higher", { p2: [974, 400], p4: [974, 400] }],
  ["the window lower", { p2: [974, 200], p4: [974, 200] }],
  ["the window wider and higher", { p2: [1400, 400], p4: [1400, 400] }],
  ["the zoom up", { p2: [780, 257], p4: [780, 257] }],
  ["the divider moved 5 px", { p2: [974, 324], p4: [974, 319] }],
  ["the divider moved 20 px, the window higher", { p2: [974, 410], p4: [974, 390] }],
]) {
  test(`one under the other, then ${name}: still no px`, async () => {
    await on(two, {}, (t) => {
      t.all(halves);
      t.run(2000);
      t.hold(() => state.shared["threads.rowAt"]);
      t.all(sizes);
      t.run(3000);
      expect(t.asks()).toEqual([]);
      expect(t.record()).toEqual(t.rec);
    });
  });
}

test("unequal for a while, then the divider near the middle and the window higher: still no px", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [974, 400], p4: [974, 242] });
    t.run(2000);
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [974, 430], p4: [974, 418] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});

test("a restart while one is under the other: no px, with no pane's height known yet and after", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    for (const { x } of Object.values(t.inst)) { x.mem.size = null; x.rowSeen = null; x.rowAtPending = undefined; }
    t.run(2000);
    expect(t.asks()).toEqual([]);
    t.hold(() => [Object.values(t.inst).map(({ x }) => x.mem.size), state.shared["threads.rowAt"]]);
    t.all({ p2: [974, 400], p4: [974, 400] });
    t.run(2000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
  });
});

test("halves at once after a restart, the row's height kept: no px", async () => {
  await on(two, {}, (t) => {
    for (const { x } of Object.values(t.inst)) { x.mem.size = null; x.rowSeen = null; x.rowAtPending = undefined; }
    t.hold(() => [Object.values(t.inst).map(({ x }) => x.mem.size), state.shared["threads.rowAt"]]);
    t.all(halves);
    t.run(2000);
    expect(t.asks()).toEqual([]);
  });
});

test("back beside each other at their own widths: the row is followed on, and a later change it cannot follow sends px", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    t.hold(() => [state.shared["threads.rowAt"], t.record()]);
    t.all({ p2: [604, 682], p4: [364, 682] });
    t.run(2000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
    t.all({ p2: [700, 682], p4: [330, 682] });
    t.run(2000);
    expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
  });
});

test("back beside each other at other widths: the row goes to px where it is", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    expect(t.asks()).toEqual([]);
    t.hold(() => [state.shared["threads.rowAt"], t.record()]);
    t.all({ p2: [700, 682], p4: [330, 682] });
    t.run(2000);
    expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
  });
});

// ---- the Pinned pair with no Trajectory

for (const [name, sizes] of [["halves", { p2: [974, 321], p3: [974, 321] }], ["the divider moved", { p2: [974, 400], p3: [974, 242] }]]) {
  test(`the Pinned column under the Chat, ${name}: nothing is sent`, async () => {
    await on(pair, {}, (t) => {
      t.all(sizes);
      t.run(6000);
      expect(t.asks()).toEqual([]);
    });
  });
  test(`the Pinned column under the Chat, ${name}, then the window higher: nothing is sent`, async () => {
    await on(pair, {}, (t) => {
      t.all(sizes);
      t.run(3000);
      t.hold(() => state.shared["threads.rowAt"]);
      t.all({ p2: [974, 420], p3: [974, 420] });
      t.run(6000);
      expect(t.asks()).toEqual([]);
    });
  });
}

// ---- a real row: px where the panes are, as before

const goes = (name, n, sizes, want, opts = {}) => test(`${name}: the row goes to px where it is`, async () => {
  await on(n, opts, (t) => {
    t.all(sizes);
    t.run(3000);
    expect(t.asks()).toEqual(want);
    expect(t.record()).toEqual({ S: 0.5 });
  });
});
const stays = (name, n, sizes) => test(`${name}: no px`, async () => {
  await on(n, {}, (t) => {
    t.all(sizes);
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
goes("two panes side by side, a window wider and a drag in one gap", two, { p2: [700, 682], p4: [330, 682] }, px({ p2: 700, p4: 330 }));
goes("three panes side by side, a window wider and a drag in one gap", three, { p2: [700, 682], p4: [330, 682], p3: [430, 682] }, px({ p2: 700, p4: 330, p3: 430 }));
// Another height and widths the record cannot follow: a window resized and a drag between two
// polls, or a pane moved (the Chat beside the terminal, the Trajectory under both). Not known.
stays("a window lower and a drag in one gap", two, { p2: [700, 500], p4: [330, 500] });
stays("a window half as high and a drag in one gap", two, { p2: [700, 321], p4: [330, 321] });
goes("two panes brought to one width, the window's height as it was", two, { p2: [540, 682], p4: [540, 682] }, px({ p2: 540, p4: 540 }));
stays("two panes brought to one width, the window lower", two, { p2: [540, 500], p4: [540, 500] });
goes("one width and half the height, no height kept for the row (as before)", two, halves, px({ p2: 974, p4: 974 }), { learn: false });
// A focused pane's border may be thicker than another's (the layout's frame.focus.border): it
// is then lower and narrower by twice the difference.
goes("heights 24 px apart", two, { p2: [700, 658], p4: [330, 682] }, px({ p2: 700, p4: 330 }));
stays("heights 25 px apart", two, { p2: [700, 657], p4: [330, 682] });
// An even column of two is (h + F - g) / 2 - F high, F the frame and header and g the gap:
// from half of 682 down to 60 px less.
stays("one width, heights 1 px over half", two, { p2: [540, 342], p4: [540, 342] });
stays("one width, heights half", two, { p2: [540, 341], p4: [540, 341] });
stays("one width, heights 60 px under half", two, { p2: [540, 281], p4: [540, 281] });
stays("one width, heights 61 px under half", two, { p2: [540, 280], p4: [540, 280] });
stays("widths 8 px apart, heights half", two, { p2: [540, 321], p4: [548, 321] });
stays("widths 9 px apart, heights half", two, { p2: [540, 321], p4: [549, 321] });
// A terminal split under the column: the column sits in a split of its own, where a px would be
// its height, so the row's px are not sent (they go to all three or to none).
stays("a terminal under the column, a window wider and a drag in one gap", three, { p2: [700, 682], p4: [330, 682], p3: [430, 321] });
goes("the column 24 px lower than the others (a focused pane's border)", three, { p2: [700, 682], p4: [330, 682], p3: [430, 658] }, px({ p2: 700, p4: 330, p3: 430 }));
stays("the three in one column, 1 px from a third", three, { p2: [1360, 226], p4: [1360, 226], p3: [1360, 226] });
stays("one width, heights 1 px over a third", two, { p2: [540, 228], p4: [540, 228] });
stays("known gap: one width, heights half, in a window that was made so", three, { p2: [500, 321], p4: [500, 321], p3: [500, 321] });

for (const late of [100, 400, 550, 900]) {
  test(`a window lower with a drag, one pane hearing of its height ${late} ms after the other: no px`, async () => {
    await on(two, {}, (t) => {
      t.put("p2", 700, 500);
      t.put("p4", 330, 682);
      t.run(late);
      t.put("p4", 330, 500);
      t.run(3000);
      expect(t.asks()).toEqual([]);
    });
  });
  test(`two panes brought to one width in a window lower, one hearing of its height ${late} ms after the other: no px`, async () => {
    await on(two, {}, (t) => {
      t.put("p2", 540, 500);
      t.put("p4", 540, 682);
      t.run(late);
      t.put("p4", 540, 500);
      t.run(3000);
      expect(t.asks()).toEqual([]);
    });
  });
}

// A row whose panes have one width, its window made wider and lower: followed on weights.
for (const [name, h] of [["lower", 500], ["half as high", 321], ["higher", 900]]) {
  test(`two panes of one width, the window wider and ${name}: followed on weights, nothing sent`, async () => {
    await on({ p2: 484, p4: 484 }, {}, (t) => {
      t.all({ p2: [560, h], p4: [560, h] });
      t.run(3000);
      expect(t.asks()).toEqual([]);
      expect(t.record()).toMatchObject({ S: 0.5, n: { p2: 560, p4: 560 } });
      expect(t.record().k).toBeCloseTo((K * 560) / 484, 6);
    });
  });
}
for (const id of ["p2", "p4"]) {
  test(`a terminal split under ${id} and closed again: the record is kept, and the row followed on`, async () => {
    await on(two, {}, (t) => {
      t.put(id, t.n[id], 321);
      t.run(3000);
      t.put(id, t.n[id], 682);
      t.run(3000);
      expect(t.asks()).toEqual([]);
      expect(t.record()).toEqual(t.rec);
      t.all({ p2: [644, 682], p4: [364, 682] });
      t.run(2000);
      expect(t.record()).toMatchObject({ k: K, n: { p2: 644, p4: 364 } });
    });
  });
}
test("a window lower for some time is the row's height from then on", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [604, 400], p4: [364, 400] });
    t.run(1000);
    expect(state.shared["threads.rowAt"].t4).toMatchObject({ n: two, h: 400 });
    t.all({ p2: [644, 400], p4: [330, 400] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 644, p4: 330 }));
  });
});
test("a window lower for some time, then one under the other at its half: no px", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [604, 400], p4: [364, 400] });
    t.run(1000);
    t.all({ p2: [974, 180], p4: [974, 180] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
test("a drag in the row, then one under the other: no px, and the record is the drag's", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [644, 682], p4: [364, 682] });
    t.run(2000);
    t.all(halves);
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toMatchObject({ k: K, n: { p2: 644, p4: 364 } });
  });
});

// A size that cannot be trusted counts as not known.
for (const [name, spoil] of [
  ["of a pane in another tab", () => { state.panes = state.panes.map((p) => (p.pane === "p4" ? { ...p, tab: "B" } : p)); }],
  ["from a width that is not the pane's now", (t) => { t.inst.p4.x.mem.size = { h: 242, w: 200 }; }],
  ["of a pane that has not been laid out", (t) => { t.inst.p4.x.mem.size = null; }],
  ["that is no number", (t) => { t.inst.p4.x.mem.size = { w: 328, h: NaN }; }],
]) {
  test(`a height ${name} is not used: a row with other widths goes to px`, async () => {
    await on(two, {}, (t) => {
      t.put("p2", 700, 682);
      t.put("p4", 330, 242);
      spoil(t);
      t.hold(() => [state.panes, t.inst.p4.x.mem.size]);
      t.run(3000);
      t.stands();
      expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
    });
  });
}
test("three panes, one's height not known and the other two one under the other: no px", async () => {
  await on(three, {}, (t) => {
    t.all({ p2: [974, 400], p4: [974, 242], p3: [382, 682] });
    t.inst.p3.x.mem.size = null;
    t.run(3000);
    expect(t.inst.p3.x.mem.size).toBe(null);
    expect(t.asks()).toEqual([]);
  });
});
test("a copy of a pane that a reload replaced is not asked for its size", async () => {
  await on(two, {}, async (t) => {
    const { windowState } = await import("../mods/agent-threads/budget.js");
    const old = { gen: {}, ref: t.inst.p4.x, kind: "trajectory", bytes: 0, pane: "p4", beat: Date.now(), born: -1, size: { w: 328, h: 242 } };
    const all = [...windowState().panes];
    windowState().panes.clear();
    windowState().panes.add(old);
    for (const e of all) windowState().panes.add(e);
    try {
      t.all({ p2: [700, 682], p4: [330, 682] });
      t.run(3000);
      expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
    } finally { windowState().panes.delete(old); }
  });
});

// ---- the row's height and the refusal, as they are kept (threads.rowAt)

const at = () => state.shared["threads.rowAt"];
test("panes of one kept width, one under the other, then the window narrower to that width: still known", async () => {
  await on({ p2: 540, p4: 540 }, {}, (t) => {
    t.all({ p2: [1088, 321], p4: [1088, 321] });
    t.run(2000);
    t.all({ p2: [540, 321], p4: [540, 321] });
    t.run(2000);
    expect(at()?.t4?.apart).toBe(true);
  });
});
test("panes near one width, known to be apart, then side by side at other widths near one: px again", async () => {
  await on({ p2: 600, p4: 604 }, {}, (t) => {
    t.put("p4", 604, 321);
    t.run(2000);
    t.all({ p2: [640, 682], p4: [644, 682] });
    t.run(2000);
    expect(t.asks()).toEqual([]);
    t.all({ p2: [700, 682], p4: [330, 682] });
    t.run(2000);
    expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
  });
});
for (const [name, h, want] of [["0.75 of the row's height", 511, []], ["a px more", 512, []], ["the row's height", 682, []], ["twice the row's height", 1364, []]]) {
  test(`known to be apart, then one width at ${name}`, async () => {
    await on(two, {}, (t) => {
      t.put("p4", 364, 321);
      t.run(2000);
      t.hold(() => state.shared["threads.rowAt"]);
      t.all({ p2: [540, h], p4: [540, h] });
      t.run(3000);
      expect(t.asks()).toEqual(want);
    });
  });
}
test("with a second Threads pane in the tab the row's height is not kept", async () => {
  await on(two, {}, (t) => {
    const was = at();
    state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [604, 400], p4: [364, 400] });
    t.run(3000);
    expect(at()).toEqual(was);
  });
});
test("a restart that changes the panes' ids, halves at once: the kept height still refuses them", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.rowAt"] = { t4: { ids: ["p71", "p72"], n: { p71: 604, p72: 364 }, h: 682 } };
    t.v.apartSeen = null; // put() draws first: the row, still at its old sizes, would be kept again over it
    for (const { x } of Object.values(t.inst)) { x.rowSeen = null; x.rowAtPending = undefined; }
    t.hold(() => state.shared["threads.rowAt"]);
    t.all(halves);
    expect(at().t4.ids).toEqual(["p71", "p72"]);
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
test("a terminal's entry goes once its panes are gone, at the next write, and an entry is small", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.rowAt"] = { ...at(), t9: { ids: ["p91", "p92"], n: { p91: 604, p92: 364 }, h: 682, apart: true } };
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [604, 400], p4: [364, 400] });
    t.run(1000);
    expect(Object.keys(at())).toEqual(["t4"]);
    expect(at().t4).toEqual({ ids: ["p2", "p4"], n: { p2: 604, p4: 364 }, h: 400 });
    expect(JSON.stringify(at().t4).length).toBeLessThan(200);
  });
});
for (const bad of [7, "x", { t4: 7 }, { t4: { ids: 3, n: null, h: "682", apart: 1 } }, { t4: { apart: true } }]) {
  test(`an entry of another shape (${JSON.stringify(bad)}) is not read, and a real row goes to px`, async () => {
    await on(two, {}, (t) => {
      state.shared["threads.rowAt"] = bad;
      t.v.apartSeen = null; // as above: else put()'s draw writes a good entry over it
      t.v.rowAtPending = undefined;
      t.hold(() => state.shared["threads.rowAt"]);
      t.all({ p2: [700, 682], p4: [330, 682] });
      t.run(3000);
      expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
    });
  });
}
// A build from before this key: it reads none of it, so with the key set it does what it did.
test("the weights records hold nothing of it: no field but the ones an older build reads", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [644, 682], p4: [364, 682] });
    t.run(2000);
    t.all(halves);
    t.run(2000);
    expect(Object.keys(state.shared["threads.row"].t4).sort()).toEqual(["S", "ids", "k", "n"]);
  });
});

// ---- known gap: the frame between the tree's change and the panes' new sizes
// Herdr draws a moved pane before it tells it its new size, and the 1 s poll does not wait for
// a draw, so a poll there has the old, still widths and no sign of the move. What was due at
// that moment (a key's miss, say) is sent as before. These two state it.
test("known gap: a key's miss polled before the panes' new sizes are in sends its px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { ...t.rec, want: { n: { p2: 564, p4: 404 }, at: Date.now() } } };
    t.all(halves);
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 564, p4: 404 }));
  });
});
test("known gap: a landing that ends before the panes' new sizes are in is kept, and no px follows it", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    t.v.rowLand = { probe: "p4", t: 364, seed: null, S: 0.5, held: { p2: 604 }, ids: t.ids, tried: [[0.8, 364]], w: 0.8, asked: Date.now(), at: 364, final: { k: K, at: Date.now() } };
    t.all(halves);
    t.run(2000);
    expect([t.asks(), t.record()]).toEqual([[], t.rec]);
  });
});
test("a landing under way as the panes are put one under the other: no px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    t.v.rowLand = { probe: "p4", t: 364, seed: null, S: 0.5, held: { p2: 604 }, ids: t.ids, tried: [[0.8, 364]], w: 0.8, asked: Date.now(), at: 364, final: { k: K, at: Date.now() } };
    t.v.rowSeen = null;
    t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
    t.all(halves);
    t.run(2000);
    expect(t.asks()).toEqual([]);
  });
});

// ---- the owner's order, by the poll alone

test("the Trajectory put under the Chat, 10 s of polls, the window resized, 10 s more: no px, and the record stays", async () => {
  await on(two, {}, (t) => {
    // The clock moves 1 s with no measure between, and poll() runs as the 1 s timer runs it.
    const polls = (n) => { for (let i = 0; i < n; i++) { t.tick(1000); for (const { x, c } of Object.values(t.inst)) { x.poll(c); c.flush(0); c.timers = []; } } };
    t.all(halves);
    polls(10);
    t.all({ p2: [1174, 400], p4: [1174, 400] });
    polls(10);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
  });
});

test("the run's halves, then the window at its largest (941 high each, the row was 682): no px, and the record stays", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(10000);
    t.all({ p2: [1774, 941], p4: [1774, 941] });
    t.run(10000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
  });
});
for (const id of ["p2", "p4"]) {
  test(`- in ${id === "p2" ? "the Chat" : "the Trajectory"} while one is under the other, then dragged back beside: the polls send no px`, async () => {
    await on(two, {}, (t) => {
      t.all(halves);
      t.run(2000);
      const { x, c } = t.inst[id];
      x.key(keyEv("-"), c);
      t.run(2000);
      t.clear();
      t.hold(() => state.shared["threads.rowAt"]);
      t.all({ p2: [604, 682], p4: [364, 682] });
      t.run(5000);
      expect(t.asks()).toEqual([]);
    });
  });
}

// ---- what the poll does not send by rowTrack, rowCheck or pairBegin

test("a close's fix that missed, the column under the Chat: no px, and the fix waits", async () => {
  await on(pair, {}, (t) => {
    t.v.rowCloseFix = { ids: { chat: "p2", pin: "p3" }, targets: { p2: 604, p3: 364 }, S: 0.5, w: { p2: 1, p3: 1 }, asked: t.now(), seen: { sig: "604,364", at: t.now() }, check: { k: K } }; // seen: its first look, as any draw makes it
    t.v.rowSeen = null;
    t.hold(() => t.v.rowCloseFix);
    t.all({ p2: [974, 321], p3: [974, 321] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(t.v.rowCloseFix).toBeTruthy();
  });
});
test("the pair's probe given up with the column under the Chat: no px, until they are side by side again", async () => {
  await on(pair, {}, (t) => {
    const { x, c } = t.inst.p3;
    state.shared["threads.pinPair"] = { t4: { S: 0.5, probe: 364 } };
    x.pairTries = 3;
    t.hold(() => [state.shared["threads.pinPair"], x.pairTries]);
    t.all({ p2: [974, 321], p3: [974, 321] });
    t.run(2000);
    x.pairGiveUp({ p: 364 }, 604, c);
    t.run(2000);
    expect(t.asks()).toEqual([]);
    t.hold(() => [state.shared["threads.pinPair"], x.pairGive]);
    t.all({ p2: [604, 682], p3: [364, 682] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p3: 364 }));
  });
});

test("the row's panes changed, the two left one under the other: no px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { ...t.rec, ids: { chat: "p2", traj: "p4", pin: "p8" }, n: { ...t.rec.n, p8: 300 } } };
    t.v.rowSeen = null;
    t.hold(() => state.shared["threads.row"]);
    t.all(halves);
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
test("a drag that leaves the terminals no weight, a terminal under the Chat: no px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { ...t.rec, S: 0.01 } };
    t.v.rowSeen = null;
    t.hold(() => state.shared["threads.row"]);
    t.all({ p2: [644, 321], p4: [364, 682] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
test("a second Threads pane as the Trajectory lands, with no record yet and one under the other: no px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    t.v.rowSeen = null;
    t.all(halves);
    t.v.rowLand = { probe: "p4", t: 364, seed: null, S: 0.5, held: { p2: 604 }, ids: t.ids, tried: [], w: 0.8, asked: t.now(), at: 364, final: null };
    state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
    t.run(2000);
    expect(t.asks()).toEqual([]);
  });
});
test("a close's fix that waits asks for no 50 ms measures", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    t.v.rowLand = t.v.rowPlan = t.v.rowCloseDue = null;
    t.v.rowCloseFix = { ids: t.ids, targets: t.n, S: 0.5, w: { p2: 1, p4: 1 }, asked: 0, seen: null };
    t.v.rowTimer = false;
    const asked = [];
    t.v.rowTick({ timer: { after: (ms) => asked.push(ms) } });
    expect(asked).toEqual([]);
  });
});

// ---- what is not asked about, so as before

test("with a terminal under the column, the Trajectory's split ends on its px", async () => {
  await on(three, {}, (t) => {
    t.all({ p2: [604, 682], p4: [364, 682], p3: [380, 321] });
    t.run(2000);
    t.clear();
    t.v.settleTraj({ made: "p4", px: 360, chat: 900, seen: { w: 362, at: 0 }, probeAt: t.now() - 9000, until: t.now() + 4000 }, t.cx);
    expect(t.asks()[0]).toEqual(["p4", "360 px"]);
  });
});
test("w with the Trajectory under the Chat sends nothing (stack-keys.test.js)", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(300);
    t.clear();
    t.v.key(keyEv("w"), t.cx);
    expect(t.asks()).toEqual([]);
  });
});

// ---- a drag within seconds of the Trajectory's opening, in a row of four (a terminal, the Chat, the
// Trajectory, a column of two terminals): the landing or the room's measure is still under way

const pxs = (t) => t.asks().filter(([, x]) => x !== "weight");
const four = () => { for (const [pane, terminal] of [["p5", "t5"], ["p6", "t6"]]) state.panes.push({ pane, tab: "A", terminal, mod: null }); };
const landing = (t) => {
  four();
  state.shared["threads.row"] = { t4: { S: 0.5 } };
  t.v.rowPlan = { probe: "p4", t: 364, seed: [1000, 900], held: { p2: 604 }, at: t.now() };
  t.run(100);
};
// The first weight lands it 16 px off, the second at its width: the last weights are then asked,
// and the landing waits until the row has been still for 500 ms.
const lastWeights = (t) => {
  t.put("p4", 380, 682);
  t.run(50);
  t.put("p4", 364, 682);
  t.run(50);
};
test("one under the other after the landing's last weights: no px", async () => {
  await on(two, {}, (t) => {
    landing(t);
    lastWeights(t);
    expect(t.v.rowLand?.final?.k > 0).toBe(true);
    t.clear();
    t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
    t.all(halves);
    t.run(5000);
    expect(pxs(t)).toEqual([]);
  });
});
test("one under the other after the landing's first weight, the Chat still at its px: no px", async () => {
  await on(two, {}, (t) => {
    landing(t);
    expect([Boolean(t.v.rowLand), t.v.rowLand?.final ?? null]).toEqual([true, null]);
    t.clear();
    t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
    t.all({ p2: [604, 321], p4: [604, 321] });
    t.run(5000);
    expect(pxs(t)).toEqual([]);
  });
});
// A drop within about 0.4 to 1.5 s of the opening: the fit sends nothing (stack-keys.test.js).
test("one under the other while the Trajectory's room is measured: the fit sends no px", async () => {
  await on(two, {}, (t) => {
    four();
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    t.hold(() => state.shared["threads.row"]);
    t.all(halves);
    t.clear();
    t.v.settleTraj({ made: "p4", px: 364, chat: 604, seen: { w: 972, at: 0 }, probeAt: t.now() - 9000, until: t.now() + 4000 }, t.cx);
    expect(pxs(t)).toEqual([]);
  });
});
test("landed in a row of four, then one under the other: no px, and the record stays", async () => {
  await on(two, {}, (t) => {
    four();
    t.all({ p2: [705, 321], p4: [705, 321] });
    t.run(10000);
    expect([t.asks(), t.record()]).toEqual([[], t.rec]);
  });
});

// ---- a zoomed pane's size

const zoom = (id, on) => { state.panes = state.panes.map((p) => (p.pane === id ? { ...p, zoomed: on } : p)); };
test("a zoomed pane's size says nothing of the row", async () => {
  await on({ p2: 540, p4: 540 }, {}, (t) => {
    const was = at();
    zoom("p2", true);
    t.hold(() => [state.shared["threads.rowAt"], t.record()]);
    t.put("p2", 1400, 900);
    t.run(3000);
    expect(at()).toEqual(was);
  });
});
// The cost: a real row with widths within 8 px is refused until they differ by more, so a change the
// record cannot follow leaves it stale, and the next - or = or the close works from it. Nothing a mod
// can read tells a late size from a real one.
test("known gap: unzoomed with no draw for some time (a hidden window), a real row of one width is taken for a column", async () => {
  await on({ p2: 540, p4: 540 }, {}, (t) => {
    zoom("p2", true);
    t.hold(() => [state.shared["threads.rowAt"], t.record()]);
    t.put("p2", 1400, 900);
    t.run(500);
    zoom("p2", false);
    t.run(3000);
    t.hold(() => state.panes);
    t.put("p2", 540, 682);
    t.run(3000);
    expect(at().t4.apart).toBe(true);
  });
});

// ---- whose the refusal is, when it ends, and what a write keeps
// A second Threads pane in the tab has the row sent to px at once, with nothing learned first: what
// the sizes and the kept entry say at that moment.

const crowd = (t) => { state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" }); t.run(300); };
const alike = { p2: 540, p4: 540 };
for (const [name, entry] of [
  ["of other panes, known to be apart", { ids: ["p71", "p72"], n: { p71: 604, p72: 364 }, h: 682, apart: true }],
  ["whose apart is not true", { ids: ["p2", "p4"], n: { p2: 604, p4: 364 }, h: 682, apart: 1 }],
  ["with no height", { ids: ["p2", "p4"], n: {}, h: null, apart: true }],
]) {
  test(`an entry ${name} refuses nothing`, async () => {
    await on(two, {}, (t) => {
      state.shared["threads.rowAt"] = { t4: entry };
      crowd(t);
      expect(t.asks()).toEqual(px(two));
    });
  });
}
for (const [w, want] of [[540, px(alike)], [541, px(alike)], [542, []]]) {
  test(`a row of one width (540), its window made half as high, the panes ${w}`, async () => {
    await on(alike, {}, (t) => {
      t.hold(() => state.shared["threads.rowAt"]);
      t.all({ p2: [w, 321], p4: [w, 321] });
      crowd(t);
      expect(t.asks()).toEqual(want);
    });
  });
}
stays("one width, one height at half and the other 1 px over", two, { p2: [540, 341], p4: [540, 342] });
test("known to be apart: widths that differ for 700 ms, as one pane hears later than the other, do not end it", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    t.hold(() => state.shared["threads.rowAt"]);
    t.put("p2", 1174, 321);
    t.run(700);
    t.put("p4", 1174, 321);
    t.run(3000);
    expect([t.asks(), at().t4.apart]).toEqual([[], true]);
  });
});
test("known to be apart: a height that is no number does not end it", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [604, 682], p4: [364, 682] });
    t.inst.p4.x.mem.size = { w: 362, h: NaN };
    t.run(3000);
    expect(at().t4.apart).toBe(true);
  });
});
test("a restart that changes the panes' ids, halves, then the window higher: still no px", async () => {
  await on(two, {}, (t) => {
    state.shared["threads.rowAt"] = { t4: { ids: ["p71", "p72"], n: { p71: 604, p72: 364 }, h: 682 } };
    t.v.apartSeen = null; // put() draws first: the row, still at its old sizes, would be kept again over it
    t.hold(() => state.shared["threads.rowAt"]);
    t.all(halves);
    expect(at().t4.ids).toEqual(["p71", "p72"]);
    t.run(2000);
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [974, 400], p4: [974, 400] });
    t.run(3000);
    expect([t.asks(), at().t4.ids]).toEqual([[], ["p2", "p4"]]);
  });
});
for (const [name, n, sizes, ms, want] of [
  ["one width it already had, a lower window: the new height", alike, { p2: [540, 321], p4: [540, 321] }, 1000, { n: alike, h: 321 }],
  ["one width it did not have, a lower window: not known, so apart", two, { p2: [540, 500], p4: [540, 500] }, 3000, { n: {}, h: 682, apart: true }],
  ["other widths and a lower window: not known, so apart", two, { p2: [700, 400], p4: [330, 400] }, 3000, { n: {}, h: 682, apart: true }],
  ["the same widths and a lower window: the new height", two, { p2: [604, 400], p4: [364, 400] }, 1000, { n: two, h: 400 }],
  ["other widths for 200 ms: nothing new", two, { p2: [700, 400], p4: [330, 400] }, 200, { n: two, h: 682 }],
  ["two heights: the higher", two, { p2: [604, 650], p4: [364, 660] }, 1000, { n: two, h: 660 }],
]) {
  test(`what is kept of a row: ${name}`, async () => {
    await on(n, {}, (t) => {
      t.all(sizes);
      t.run(ms);
      expect(at().t4).toEqual({ ids: ["p2", "p4"], ...want });
    });
  });
}
test("a write keeps the other terminals' entries while one of their panes is open", async () => {
  await on(two, {}, (t) => {
    four();
    const both = { ids: ["p5", "p6"], n: { p5: 604, p6: 364 }, h: 682, apart: true };
    const one = { ids: ["p5", "p91"], n: { p5: 604, p91: 364 }, h: 682 };
    state.shared["threads.rowAt"] = { ...at(), t8: both, t9: one };
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [604, 400], p4: [364, 400] });
    t.run(1000);
    expect([at().t4.h, at().t8, at().t9]).toEqual([400, both, one]);
  });
});
test("the pair's give-up that waited, its probe settled meanwhile: no px", async () => {
  await on(pair, {}, (t) => {
    const { x, c } = t.inst.p3;
    state.shared["threads.pinPair"] = { t4: { S: 0.5, probe: 364 } };
    x.pairTries = 3;
    t.hold(() => [state.shared["threads.pinPair"], x.pairTries]);
    t.all({ p2: [974, 321], p3: [974, 321] });
    t.run(2000);
    x.pairGiveUp({ p: 364 }, 604, c);
    state.shared["threads.pinPair"] = { t4: { S: 0.5 } };
    t.hold(() => [state.shared["threads.pinPair"], x.pairTries]);
    t.all({ p2: [604, 682], p3: [364, 682] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});

test("the pair's give-up that waited, the Chat made wider meanwhile: the Chat keeps its new width", async () => {
  await on(pair, {}, (t) => {
    const { x, c } = t.inst.p3;
    state.shared["threads.pinPair"] = { t4: { S: 0.5, probe: 364 } };
    x.pairTries = 3;
    t.hold(() => [state.shared["threads.pinPair"], x.pairTries]);
    t.all({ p2: [974, 321], p3: [974, 321] });
    t.run(2000);
    x.pairGiveUp({ p: 364, final: { k: K } }, 604, c);
    t.run(2000);
    expect(t.asks()).toEqual([]);
    t.hold(() => [state.shared["threads.pinPair"], x.pairGive]);
    t.all({ p2: [700, 682], p3: [364, 682] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p3: 364, p2: 700 }));
  });
});
test("a close's fix that waited out a stack, then a row at other widths: the fix's old widths are not sent", async () => {
  await on(two, {}, (t) => {
    t.v.rowCloseFix = { ids: t.ids, targets: { p2: 604, p4: 364 }, S: 0.5, w: { p2: 1, p4: 1 }, asked: t.now(), seen: { sig: "604,364", at: t.now() }, check: { k: K } };
    t.v.rowSeen = null;
    t.hold(() => t.v.rowCloseFix);
    t.all(halves);
    t.run(3000);
    expect(t.asks()).toEqual([]);
    t.all({ p2: [500, 682], p4: [300, 682] });
    t.run(3000);
    expect(t.asks().filter(([, a]) => a === "604 px" || a === "364 px")).toEqual([]);
  });
});

// ---- already past the window's edge, and the ways back

// The cost: a real row with widths within 8 px, not its kept ones, is refused at heights of 427 to 487
// or 265 to 324, until its widths differ. The state itself is not repaired: a close and an opening do.
test("known gap: both already 974 wide and 974 high, that height is kept as a row's", async () => {
  await on(two, { learn: false }, (t) => {
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    delete state.shared["threads.rowAt"];
    t.hold(() => [state.shared["threads.row"], state.shared["threads.rowAt"] ?? null]);
    t.all({ p2: [974, 974], p4: [974, 974] });
    t.run(3000);
    expect(at().t4.h).toBe(974);
  });
});
for (const [when, last, sizes] of [["before", false, { p2: [604, 321], p4: [604, 321] }], ["after", true, halves]]) {
  const refused = (t) => {
    landing(t);
    if (last) lastWeights(t);
    expect([Boolean(t.v.rowLand), Boolean(t.v.rowLand?.final)]).toEqual([true, last]);
    t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
    t.all(sizes);
    t.run(5000);
    t.clear();
    t.all({ p2: [604, 682], p4: [364, 682] });
    t.run(3000);
  };
  test(`under the Chat ${when} the landing's last weight, then back beside: the polls send no size, and the landing is over`, async () => {
    await on(two, {}, (t) => {
      refused(t);
      expect([t.asks(), t.v.rowLand, Object.keys(t.record())]).toEqual([[], null, ["S"]]);
    });
  });
  test(`under the Chat ${when} the landing's last weight, back beside, then -: px to both, their sum kept`, async () => {
    await on(two, {}, (t) => {
      refused(t);
      t.v.key(keyEv("-"), t.cx);
      const sent = t.asks();
      expect(sent.map(([id, x]) => [id, x.endsWith(" px")])).toEqual([["p4", true], ["p2", true]]);
      expect(sent.reduce((s, [, x]) => s + Number.parseInt(x, 10), 0)).toBe(968);
    });
  });
  test(`under the Chat ${when} the landing's last weight, back beside, then the Trajectory closed: the Chat's width back, as px`, async () => {
    await on(two, {}, (t) => {
      t.v.trajWasOpen = true;
      t.v.trajChatBack = { px: 700, pane: "p4" };
      refused(t);
      expect(t.v.trajChatBack).toEqual({ px: 700, pane: "p4" });
      state.panes = state.panes.filter((p) => p.pane !== "p4");
      t.put("p2", 974, 682);
      t.v.poll(t.cx);
      expect(t.asks()).toEqual(px({ p2: 700 }));
    });
  });
}

// ---- a landing given up

test("a landing given up while one is under the other: only the terminals' weights are kept, as the landing measured them", async () => {
  await on(two, {}, (t) => {
    landing(t);
    lastWeights(t);
    const { S } = t.v.rowLand;
    expect(Math.abs(S - 0.5) > 0.01).toBe(true);
    t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
    t.all(halves);
    t.run(5000);
    expect([t.v.rowLand, t.record()]).toEqual([null, { S }]);
  });
});
for (const [when, last, sizes, want] of [
  ["before", false, { p2: [640, 682], p4: [364, 682] }, { p4: 364 }],
  ["after", true, { p2: [640, 682], p4: [364, 682] }, { p4: 364, p2: 604 }],
]) {
  test(`a landing given up side by side, ${when} its last weights: px as before`, async () => {
    await on(two, {}, (t) => {
      landing(t);
      if (last) lastWeights(t);
      expect([Boolean(t.v.rowLand), Boolean(t.v.rowLand?.final)]).toEqual([true, last]);
      t.clear();
      t.hold(() => [state.shared["threads.row"], t.v.rowLand]);
      t.all(sizes);
      t.run(3000);
      expect(pxs(t)).toEqual(px(want));
    });
  });
}
// A refusal is kept with no widths; one that has them (from a build before that) holds as well.
test("known to be apart, with widths kept: one width, as kept, in a lower window does not end it", async () => {
  await on(alike, {}, (t) => {
    const entry = { ids: ["p2", "p4"], n: { ...alike }, h: 682, apart: true };
    state.shared["threads.rowAt"] = { t4: entry };
    t.v.apartSeen = null;
    t.hold(() => state.shared["threads.rowAt"]);
    t.all({ p2: [540, 500], p4: [540, 500] });
    t.run(3000);
    expect(at().t4).toEqual(entry);
  });
});

// ---- a pane moved so that the heights agree again, with no row
// The owner's order on Herdr 0.1.20: the terminal, the Chat and the Trajectory in a row; the
// Trajectory dragged under the terminal; then the Chat dragged to the terminal's right. The Chat
// and the terminal are then a row over the Trajectory, which is as wide as the window: the Chat
// and the Trajectory have one height again, half the row's, and are in no row. A px sent to the
// Trajectory there is its height: its width as a height is past the window's bottom edge, and it
// covers the terminal and the Chat.
const under = { p2: [1000, 682], p4: [364, 321] };
const over = { p2: [680, 321], p4: [1366, 321] };
for (const wait of [3000, 300]) {
  test(`the Trajectory under the terminal, then ${wait} ms later the Chat beside the terminal over it: no size is sent`, async () => {
    await on(two, {}, (t) => {
      t.all(under);
      t.run(wait);
      t.all(over);
      t.run(10000);
      expect(t.asks()).toEqual([]);
      expect(t.v.stacked()).toBe(true);
      expect(at().t4).toEqual({ ids: ["p2", "p4"], n: {}, h: 682, apart: true });
    });
  });
}
test("the Chat beside the terminal over the Trajectory: -, = and w send nothing, in either pane", async () => {
  await on(two, {}, (t) => {
    t.all(under);
    t.run(3000);
    t.all(over);
    t.run(3000);
    for (const id of ["p2", "p4"]) for (const k of ["-", "=", "w"]) t.inst[id].x.key(keyEv(k), t.inst[id].c);
    t.run(3000);
    expect(t.asks()).toEqual([]);
  });
});
test("the Chat beside the terminal over the Trajectory, the window resized: still no size", async () => {
  await on(two, {}, (t) => {
    t.all(under);
    t.run(3000);
    t.all(over);
    t.run(3000);
    t.all({ p2: [900, 450], p4: [1800, 450] });
    t.run(5000);
    expect(t.asks()).toEqual([]);
  });
});
test("the Pinned column under the terminal, then the Chat beside the terminal over it: no size is sent", async () => {
  await on(pair, {}, (t) => {
    t.all({ p2: [1000, 682], p3: [364, 321] });
    t.run(3000);
    t.all({ p2: [680, 321], p3: [1366, 321] });
    t.run(10000);
    expect(t.asks()).toEqual([]);
  });
});
// Back in a row: heights that agree at the row's own height, the one kept from before the move.
test("moved apart, then back beside each other at the row's height and other widths: the row goes to px where it is", async () => {
  await on(two, {}, (t) => {
    t.all(under);
    t.run(3000);
    t.all(over);
    t.run(3000);
    t.all({ p2: [700, 682], p4: [330, 682] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 700, p4: 330 }));
    expect(at().t4).toEqual({ ids: ["p2", "p4"], n: { p2: 700, p4: 330 }, h: 682 });
  });
});
test("known to be apart, then unlike widths at one height that is not the row's: still apart", async () => {
  await on(two, {}, (t) => {
    t.all(halves);
    t.run(2000);
    t.all({ p2: [700, 500], p4: [330, 500] });
    t.run(5000);
    expect(t.asks()).toEqual([]);
    expect(at().t4.apart).toBe(true);
  });
});
// A window resized changes a row's height too. Its widths then stay (px) or go by one factor
// (weights), and that is followed as before.
test("a row on weights, its window made larger both ways: followed, and a later change it cannot follow sends px", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [755, 900], p4: [455, 900] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toMatchObject({ n: { p2: 755, p4: 455 } });
    expect(at().t4).toEqual({ ids: ["p2", "p4"], n: { p2: 755, p4: 455 }, h: 900 });
    t.all({ p2: [800, 900], p4: [430, 900] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 800, p4: 430 }));
  });
});
// The column is the row's third pane. Moved under a terminal it is in a column, and the row's
// px go to all three panes or to none.
test("the column moved under a terminal, the Chat and the Trajectory still a row: no size is sent, and the record stays", async () => {
  await on(three, {}, (t) => {
    t.all({ p2: [760, 682], p4: [588, 682], p3: [700, 321] });
    t.run(10000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual(t.rec);
    expect(at().t4.apart).toBeUndefined();
  });
});
test("the column moved under a terminal, then back beside the Trajectory: the row goes to px where it is", async () => {
  await on(three, {}, (t) => {
    t.all({ p2: [760, 682], p4: [588, 682], p3: [700, 321] });
    t.run(3000);
    t.all({ p2: [700, 682], p4: [330, 682], p3: [430, 682] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 700, p4: 330, p3: 430 }));
  });
});
test("the column under a terminal as the Trajectory lands: no weight goes to the column", async () => {
  await on(three, {}, (t) => {
    t.v.rowPending = undefined;
    state.shared["threads.row"] = { t4: { S: 0.5 } };
    t.all({ p2: [604, 682], p4: [364, 682], p3: [380, 321] });
    t.v.rowPlan = { probe: "p4", t: 364, seed: [20, 1200], held: { p2: 604, p3: 380 }, at: t.now() };
    t.run(3000);
    expect(t.asks().filter(([id]) => id === "p3")).toEqual([]);
  });
});
// What the sizes cannot say: a pane moved so that both heights and the row's kept height all
// agree. Herdr gives a mod no pane's place (herdr-app issue 315), so this reads as a row.
test("known gap: the Trajectory moved to a third of a column whose row was a third: read as a row, and px is sent", async () => {
  await on(two, {}, (t) => {
    t.all({ p2: [968, 682], p4: [1366, 682] });
    t.run(3000);
    expect(t.asks()).toEqual(px({ p2: 968, p4: 1366 }));
  });
});
// ---- a side pane closed from where it was not beside the Chat
// The record is of the row the panes left: no width goes back to the Chat, and no weight.
for (const [name, last] of [["the Chat's width from before the Trajectory", { px: 700, pane: "p4" }], ["the row's record alone", null]]) {
  test(`the Trajectory closed from under the terminal and the Chat, with ${name}: nothing is sent, and only the terminals' weights are kept`, async () => {
    await on(two, {}, (t) => {
      t.v.trajWasOpen = true;
      t.v.trajChatBack = last;
      t.all(under);
      t.run(3000);
      t.all(over);
      t.run(3000);
      expect(at().t4.apart).toBe(true);
      state.panes = state.panes.filter((p) => p.pane !== "p4");
      t.put("p2", 680, 682);
      t.v.poll(t.cx);
      t.run(3000);
      expect(t.asks()).toEqual([]);
      expect(t.v.trajChatBack).toBe(null);
      expect(t.record()).toEqual({ S: 0.5 });
    });
  });
}
test("the Trajectory closed from beside the Chat: the close's weights, as before", async () => {
  await on(two, {}, (t) => {
    t.v.trajWasOpen = true;
    state.panes = state.panes.filter((p) => p.pane !== "p4");
    t.put("p2", 974, 682);
    t.v.poll(t.cx);
    t.run(1000);
    expect(t.asks().length).toBeGreaterThan(0);
  });
});
// A row of one width in a window resized both ways is learned at its new height (its widths went
// by one factor), so a drag after that is a drag in a row, not a move.
test("two panes of one width, the window larger both ways, then a drag in their gap: followed, and never apart", async () => {
  await on(alike, {}, (t) => {
    t.all({ p2: [600, 900], p4: [600, 900] });
    t.run(3000);
    expect(at().t4).toEqual({ ids: ["p2", "p4"], n: { p2: 600, p4: 600 }, h: 900 });
    t.all({ p2: [650, 900], p4: [550, 900] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(at().t4).toEqual({ ids: ["p2", "p4"], n: { p2: 650, p4: 550 }, h: 900 });
    expect(t.v.stacked()).toBe(false);
  });
});
// The column closed from under a terminal: the row's record was not followed while it was there
// (the Trajectory took the column's room), so the close's weights would be worked out from widths
// the panes no longer have.
test("the column closed from under a terminal: no weight and no px, and only the terminals' weights are kept", async () => {
  await on(three, {}, (t) => {
    t.v.pinColOpen = true;
    t.all({ p2: [604, 682], p4: [752, 682], p3: [700, 321] });
    t.run(3000);
    expect(t.asks()).toEqual([]);
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    t.v.poll(t.cx);
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect(t.record()).toEqual({ S: 0.5 });
  });
});
test("the column closed from beside the Trajectory: the close's weights, as before", async () => {
  await on(three, {}, (t) => {
    t.v.pinColOpen = true;
    t.run(1000);
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    t.put("p4", 752, 682);
    t.v.poll(t.cx);
    t.run(1000);
    expect(t.asks().length).toBeGreaterThan(0);
  });
});
// The Trajectory closed while the column was off the row leaves the Chat and the column, a pair:
// seen side by side, the column is off the row no more, and its close is a pair's close again.
for (const [name, sizes, want] of [
  ["beside the Chat", { p2: [604, 682], p3: [364, 682] }, null],
  ["under the Chat", { p2: [974, 321], p3: [974, 321] }, "p3"],
  ["under a terminal, the Chat beside them", { p2: [700, 682], p3: [560, 321] }, "p3"],
]) {
  test(`a column last seen off the row, then with no Trajectory ${name}: ${want ? "still off" : "off no more"}`, async () => {
    await on(pair, {}, (t) => {
      t.all(sizes);
      t.v.pinOff = "p3";
      t.run(2000);
      expect(t.v.pinOff).toBe(want);
    });
  });
}
