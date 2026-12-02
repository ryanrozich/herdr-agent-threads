// bun test: the keys (w, - and =) and the splits (y, the Trajectory; v, the Pinned column) ask how the
// panes stand, as the poll does (row-axis.test.js), and send no px while the Chat and its neighbour
// are one under the other. A px has no axis in Herdr: in a column it is a height. Each scenario of
// the issue on keys and splits is one block here. The figures are row-axis.test.js's: a run of
// Herdr 0.1.18, the Chat 604 and the Trajectory 364 wide, 682 high; then both 974 wide and 321 high.
import { test, expect } from "bun:test";
import { draw, frame, H, handlerAfterId, keyEv, log, makeCx, pinPane, settle, setup, state, Threads, toastText } from "./render-harness.js";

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
const halves = { p2: [974, 321], p4: [974, 321] };

const runs = () => log.filter(([k]) => k === "run").map(([, name, a]) => [name, a]);
const splits = () => runs().filter(([name]) => name === "pane.split").map(([, a]) => a.pane);
// One under the other, and long enough for the poll to have seen it.
const stack = (t, sizes = halves) => { t.all(sizes); t.run(2000); t.clear(); };
// The pane a split made, as Herdr adds it.
const made = (id) => state.panes.push({ pane: id, tab: "A", terminal: null, mod: "agent-threads" });

// ---- Scenario: w with the Trajectory under the Chat

test("w in the Chat with the Trajectory under it: no pane gets a size, and a notice says why", async () => {
  await on(two, {}, (t) => {
    stack(t);
    t.v.key(keyEv("w"), t.cx);
    expect(t.asks()).toEqual([]);
    expect(toastText(t.v)).toBe("w sets widths of panes side by side: these are one under the other");
  });
});
test("w in the Pinned column, the Trajectory under the Chat: no pane gets a size", async () => {
  await on(three, {}, (t) => {
    stack(t, { p2: [974, 321], p4: [974, 321], p3: [382, 682] });
    const { x, c } = t.inst.p3;
    x.key(keyEv("w"), c);
    expect(t.asks()).toEqual([]);
  });
});
test("w side by side still sets the Chat's reading width", async () => {
  await on(two, {}, (t) => {
    t.run(2000);
    t.clear();
    t.v.key(keyEv("w"), t.cx);
    expect(t.asks().some(([id, x]) => id === "p2" && x.endsWith(" px"))).toBe(true);
  });
});

// ---- Scenario: - or = with no row record

for (const key of ["-", "="]) {
  for (const id of ["p2", "p4"]) {
    test(`${key} in ${id === "p2" ? "the Chat" : "the Trajectory"}, one under the other, the row at px: no pane gets a size`, async () => {
      await on(two, {}, (t) => {
        state.shared["threads.row"] = { t4: { S: 0.5 } };
        t.v.rowPending = undefined;
        stack(t);
        const { x, c } = t.inst[id];
        x.key(keyEv(key), c);
        expect(t.asks()).toEqual([]);
        expect(state.shared["threads.row"]).toEqual({ t4: { S: 0.5 } });
      });
    });
  }
  test(`${key} in the Chat, the Pinned column under it: no pane gets a size, and the pair stays`, async () => {
    await on(pair, {}, (t) => {
      stack(t, { p2: [974, 321], p3: [974, 321] });
      const was = JSON.stringify(state.shared["threads.pinPair"]);
      t.v.key(keyEv(key), t.cx);
      expect(t.asks()).toEqual([]);
      expect(JSON.stringify(state.shared["threads.pinPair"])).toBe(was);
    });
  });
}

// ---- Scenario: - or = with a row record kept from before the move

for (const key of ["-", "="]) {
  for (const id of ["p2", "p4"]) {
    test(`${key} in ${id === "p2" ? "the Chat" : "the Trajectory"}, one under the other, the record still on weights: nothing is sent, and the record stays`, async () => {
      await on(two, {}, (t) => {
        stack(t);
        const { x, c } = t.inst[id];
        x.key(keyEv(key), c);
        expect(t.asks()).toEqual([]);
        expect(t.record()).toEqual(t.rec);
      });
    });
  }
}
test("- in the Chat, the Trajectory under it: a notice says why; in the Trajectory, none", async () => {
  await on(two, {}, (t) => {
    stack(t);
    t.v.key(keyEv("-"), t.cx);
    const { x, c } = t.inst.p4;
    x.key(keyEv("-"), c);
    expect([toastText(t.v), toastText(x)]).toEqual(["- and = set widths of panes side by side: these are one under the other", null]);
  });
});
test("- side by side, the record on weights: the weights move as before", async () => {
  await on(two, {}, (t) => {
    t.run(2000);
    t.clear();
    t.v.key(keyEv("-"), t.cx);
    expect(t.asks()).toEqual([["p4", "weight"], ["p2", "weight"]]);
  });
});

// ---- Scenario: y or a split from a Chat in a column

test("v with the Trajectory under the Chat (the owner's run): the column splits off the Trajectory, and no pane gets a px", async () => {
  await on(two, {}, (t) => {
    stack(t);
    t.v.key(keyEv("v"), t.cx);
    expect(t.asks()).toEqual([]);
    expect(splits()).toEqual(["p4"]);
    made("p3");
    t.v.settleSplit(t.cx);
    expect(t.asks()).toEqual([]);
    expect([state.shared["threads.pinnedByTerminal"]?.t4?.pane, t.v.splitAsk, t.v.pinChatBack, t.v.rowPlan]).toEqual(["p3", null, null, null]);
  });
});
// The column beside the Trajectory makes it narrower than the Chat at the same height: that no
// longer reads as one under the other, so the row's old record must not be there to send.
test("v with the Trajectory under the Chat, the Trajectory then half as wide and the window higher: no px, and the row's record is dropped", async () => {
  await on(two, {}, (t) => {
    stack(t);
    t.v.key(keyEv("v"), t.cx);
    made("p3");
    t.v.settleSplit(t.cx);
    t.run(100);
    expect(t.record()).toEqual({ S: 0.5 });
    t.all({ p2: [974, 470], p4: [487, 470] });
    t.run(5000);
    expect(t.asks()).toEqual([]);
  });
});
test("y with the Pinned column under the Chat: the pair's record is dropped with no px", async () => {
  await on(pair, {}, (t) => {
    stack(t, { p2: [974, 321], p3: [974, 321] });
    t.v.key(keyEv("y"), t.cx);
    expect(state.shared["threads.pinPair"]?.t4?.k).toBeUndefined();
    expect(t.asks()).toEqual([]);
  });
});
test("y with the Pinned column under the Chat: the Trajectory splits off the Chat at Herdr's halves, no px and no room probe", async () => {
  await on(pair, {}, (t) => {
    stack(t, { p2: [974, 321], p3: [974, 321] });
    t.v.key(keyEv("y"), t.cx);
    expect(t.asks()).toEqual([]);
    expect(splits()).toEqual(["p2"]);
    made("p4");
    t.v.settleSplit(t.cx);
    t.run(3000);
    expect(t.asks()).toEqual([]);
    expect([state.shared["threads.trajByTerminal"]?.t4?.pane, t.v.splitAsk, t.v.trajChatBack, t.v.rowPlan]).toEqual(["p4", null, null, null]);
  });
});
test("v side by side, the Trajectory open: the Chat still holds its px before the split", async () => {
  await on(two, {}, (t) => {
    t.run(2000);
    t.clear();
    t.v.key(keyEv("v"), t.cx);
    expect(t.asks().some(([id, x]) => id === "p2" && x.endsWith(" px"))).toBe(true);
    expect(splits()).toEqual(["p4"]);
  });
});
// A terminal is not a Threads pane: a mod cannot read its size, so a Chat in a column with one is
// not known to be in a column.
test("known gap: y from a Chat in a column with a terminal gives the Chat its width as px", async () => {
  await on(pair, {}, (t) => {
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    state.shared["threads.pinnedByTerminal"] = {};
    stack(t, { p2: [974, 321] });
    t.v.key(keyEv("y"), t.cx);
    expect(t.asks()).toContainEqual(["p2", "974 px"]);
  });
});

// ---- Scenario: the Trajectory moved while its room is measured

for (const [name, seen] of [["measured", { w: 972, at: 0 }], ["not measured in time", null], ["with no room for it", { w: 40, at: 0 }]]) {
  test(`put under the Chat while its room is measured, ${name}: no pane gets a size, and no landing`, async () => {
    await on(two, {}, (t) => {
      state.shared["threads.row"] = { t4: { S: 0.5 } };
      t.v.rowPending = undefined;
      stack(t);
      t.v.settleTraj({ made: "p4", px: 364, chat: 604, seen, probeAt: t.now() - 9000, until: t.now() + 4000 }, t.cx);
      expect(t.asks()).toEqual([]);
      expect(runs().map(([n]) => n)).toEqual([]);
      expect([t.v.splitAsk, t.v.rowPlan, t.v.trajChatBack]).toEqual([null, null, null]);
    });
  });
}
