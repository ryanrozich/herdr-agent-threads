// bun test: a row of panes on weights, on the render harness (test/render-harness.js): the
// Pinned pair, the row with the Trajectory open, the probe, and what a drag, a close or a
// changed Herdr version does to them. Moved whole from render.test.js, in the order they had
// there; helpers that more than one render file uses are in test/render-shared.js.
import { test, expect, spyOn } from "bun:test";
import { WEIGHT_HERDR_BAD, weightHerdr as weightHerdrOf } from "../mods/agent-threads/ui.js";

import {
  draw,
  H,
  herdrVersion,
  keyEv,
  log,
  makeCx,
  pinPane,
  settle,
  setup,
  state,
  Threads,
} from "./render-harness.js";
import {
  pairPanes,
  pairRow,
} from "./render-shared.js";

setup();

// ---- the Pinned pair on weights (TRD-75) ------------------------------------------------

const pairSum = (f) => f.p2 + f.p3;
// ---- the row on weights with the Trajectory open (TRD-75, part 4) ----
// The Chat (v, p2) beside the terminal (p1), with the Trajectory (p4) and the Pinned column
// (p3) opened as the test says, on a clock the test moves. Each split goes in right after its
// target at weight 0.5, as Herdr's does; step(ms) as pairPanes'. inst: each mod pane's view.
async function threeRow(chat = 722, opts = {}) {
  const { v, cx } = await pinPane("--extra", "6");
  v.debug = false;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  let now = 1_000_000;
  const real = Date.now;
  Date.now = () => now;
  const total = opts.total ?? 1806;
  const row = pairRow(total, { p1: { weight: 0.5 }, p2: { px: chat } });
  // Herdr's divider gap as on the rig (8 px), unless a test says otherwise.
  row.gap = opts.gap ?? 8;
  row.seen = log.length;
  if (opts.weighed) {
    const wc = (0.5 * chat) / (total - chat);
    row.size.p2 = { weight: wc };
    v.weightNow = wc;
    v.weighLine = { a: 1 / total, b: 0.5 / total };
  }
  const inst = { p2: { x: v, c: cx } };
  const frames = [];
  const hear = (x, c, id) => {
    const wd = row.widths()[id] - 2;
    const moved = Math.abs(wd - (x.paneW ?? -9)) > 1;
    if (moved) { x.paneW = wd; x.sizeAt = now; x.fitColumn(); x.shareWidth(); }
    // A quiet Chat (t.quietChat) draws only when asked (t.drawChat) or its own width changes,
    // and runs its timers when they are due; no 1 s poll.
    if (t.quiet && x === v) {
      if (moved || t.drawDue) { t.drawDue = false; draw(x, c); }
      for (;;) {
        const i = t.quiet.findIndex((d) => d.at <= now);
        if (i < 0) break;
        t.quiet.splice(i, 1)[0].fn(c);
      }
      return;
    }
    draw(x, c);
    c.flush(0);
  };
  const t = { v, cx, row, inst, frames, now: () => now, restore: () => { Date.now = real; } };
  t.step = (ms = 100) => {
    now += ms;
    row.apply();
    for (const id of [...row.order]) if (inst[id] && row.size[id]) hear(inst[id].x, inst[id].c, id);
    row.apply();
    frames.push({ at: now, ...row.widths(), sizes: JSON.parse(JSON.stringify(row.size)) });
  };
  t.run = (ms, every = 100) => { for (let s = 0; s < ms; s += every) t.step(every); };
  const addPane = async (id, target, view) => {
    row.order.splice(row.order.indexOf(target) + 1, 0, id);
    row.size[id] = { weight: 0.5 };
    state.panes.push({ pane: id, tab: "A", terminal: null, mod: "agent-threads" });
    v.settleSplit(cx);
    row.apply();
    const props = state.props;
    state.props = { ...props, view };
    const x = new Threads();
    const c = makeCx();
    x.init(state.props, c);
    await settle(x);
    x.debug = false;
    state.props = props;
    inst[id] = { x, c };
    return x;
  };
  // y and v in the Chat; the split goes where the mod asked (pane.split's target).
  const target = () => log.filter(([k, n]) => k === "run" && n === "pane.split").at(-1)?.[2]?.pane;
  t.openTraj = async () => { v.key(keyEv("y"), cx); row.apply(); return addPane("p4", target(), "trajectory"); };
  t.openCol = async () => { v.key(keyEv("v"), cx); row.apply(); return addPane("p3", target(), "pinned"); };
  t.close = (id) => { row.close(id); state.panes = state.panes.filter((p) => p.pane !== id); delete inst[id]; };
  t.ids = () => row.order.join(",");
  t.quietChat = () => { t.quiet = []; cx.timer.after = (ms, fn) => t.quiet.push({ at: now + ms, fn }); };
  t.drawChat = () => { t.drawDue = true; };
  hear(v, cx, "p2");
  return t;
}

// The row as both openings leave it: the Trajectory first (traj) or the column first.
async function threeOpen(first = "traj", chat = 722, opts = {}) {
  const t = await threeRow(chat, opts);
  t.run(1000);
  if (first === "traj") { await t.openTraj(); t.run(3000); await t.openCol(); t.run(3000); }
  else { await t.openCol(); t.run(5000); await t.openTraj(); t.run(3000); }
  return t;
}
const rowRec = () => state.shared["threads.row"]?.t4 ?? null;
const termAsked = () => log.some(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p1");

test("the row with the Trajectory open goes on weights for both opening orders, ending the same: terminal, Chat, Trajectory, Pinned, the Chat never moving and the terminal never asked", async () => {
  const ends = {};
  for (const first of ["traj", "col"]) {
    // Room enough that the terminal keeps its 200 px whichever opens first (the keep has its own test).
    const t = await threeOpen(first, 722, { total: 1830 });
    try {
      expect(t.ids()).toBe("p1,p2,p4,p3");
      for (const id of ["p1", "p2", "p3", "p4"]) expect(t.row.size[id].weight).toBeGreaterThan(0);
      const r = rowRec();
      expect(r.k).toBeGreaterThan(0);
      expect(r.ids).toEqual({ chat: "p2", traj: "p4", pin: "p3" });
      ends[first] = t.row.widths();
      expect(r.n).toEqual({ p2: ends[first].p2, p4: ends[first].p4, p3: ends[first].p3 });
      // The Chat at 722 in every frame from the first opening on, within the pair's 2 px landing
      // (the column first lands the pair, at 721 with the divider's 8 px).
      expect(t.frames.every((f) => Math.abs(f.p2 - 722) <= 2)).toBe(true);
      expect(ends[first].p1).toBeGreaterThanOrEqual(200);
      expect(termAsked()).toBe(false);
    } finally { t.restore(); }
  }
  // The same widths within the pair's own 2 px landing.
  for (const id of ["p1", "p2", "p3", "p4"]) expect(Math.abs(ends.traj[id] - ends.col[id])).toBeLessThanOrEqual(2);
});

test("with the row on weights each divider and the outer edge move with the pointer: only the two panes beside it change, their sum holds, the terminal stays unless it is one of them; the window scales all", async () => {
  const t = await threeOpen("traj");
  try {
    for (const [left, right] of [["p1", "p2"], ["p2", "p4"], ["p4", "p3"]]) {
      for (const dx of [-60, 60]) {
        const was = t.row.widths();
        const from = log.length;
        t.row.drag(left, dx);
        t.run(1500);
        const now = t.row.widths();
        expect(now[left] - was[left]).toBe(dx);
        expect(Math.abs(now[right] - (was[right] - dx))).toBeLessThanOrEqual(1);
        for (const id of ["p1", "p2", "p4", "p3"]) if (id !== left && id !== right) expect(Math.abs(now[id] - was[id])).toBeLessThanOrEqual(1);
        // Nothing sent after a drag; the record follows it.
        expect(log.slice(from).some(([k, n]) => k === "run" && n === "layout.resize")).toBe(false);
        expect(rowRec().n).toEqual({ p2: now.p2, p4: now.p4, p3: now.p3 });
        // The terminals hold k S px: the record knows the terminal's width.
        expect(Math.abs(rowRec().k * rowRec().S - now.p1)).toBeLessThanOrEqual(2);
      }
    }
    const was = t.row.widths();
    const k0 = rowRec().k;
    t.row.total = Math.round(1806 * 1.1);
    t.run(1500);
    const now = t.row.widths();
    for (const id of ["p1", "p2", "p4", "p3"]) expect(now[id] / was[id]).toBeCloseTo(1.1, 1);
    expect(rowRec().k / k0).toBeCloseTo(now.p2 / was.p2, 2);
    expect(Math.abs(rowRec().k * rowRec().S - now.p1)).toBeLessThanOrEqual(2);
    // After it all, a drag still moves only its two panes.
    const w2 = t.row.widths();
    t.row.drag("p2", -40);
    t.run(1500);
    const w3 = t.row.widths();
    expect([w3.p1 - w2.p1, w3.p2 - w2.p2, Math.abs(w3.p4 - w2.p4 - 40) <= 1, w3.p3 - w2.p3]).toEqual([0, -40, true, 0]);
  } finally { t.restore(); }
});

test("- and = with the row on weights: in the Chat the Trajectory steps against it, in the Trajectory against the Chat, in the column against the Trajectory; their sum holds and the terminal stays", async () => {
  const t = await threeOpen("traj");
  try {
    const cases = [["p2", "p4", "p2"], ["p4", "p4", "p2"], ["p3", "p3", "p4"]];
    for (const [where, grows, gives] of cases) {
      const was = t.row.widths();
      const { x, c } = t.inst[where];
      x.key(keyEv("="), c);
      t.run(1500);
      const now = t.row.widths();
      expect(now[grows] - was[grows]).toBe(40);
      expect(now[gives] - was[gives]).toBe(-40);
      for (const id of ["p1", "p2", "p4", "p3"]) if (id !== grows && id !== gives) expect(Math.abs(now[id] - was[id])).toBeLessThanOrEqual(1);
      expect(t.row.size[grows].weight).toBeGreaterThan(0);
      expect(t.row.size[gives].weight).toBeGreaterThan(0);
      expect(rowRec().n[grows]).toBe(now[grows]);
      x.key(keyEv("-"), c);
      t.run(1500);
      const back = t.row.widths();
      for (const id of ["p1", "p2", "p4", "p3"]) expect(Math.abs(back[id] - was[id])).toBeLessThanOrEqual(1);
    }
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("with the row on weights, a drag on the Chat's divider with the Trajectory and a window resize take the Chat across 704 px: one re-wrap each after the pause, the top row kept", async () => {
  const t = await threeOpen("traj", 722, { total: 1830 });
  try {
    t.v.rewrapMs = 151;
    expect(t.v.chars()).toBe(90);
    const top = t.v.topKey;
    const widths = [];
    const track = () => { if (widths.at(-1) !== t.v.width) widths.push(t.v.width); };
    track();
    // The Chat|Trajectory divider 48 px left in 8 px moves, a frame apart: 722 to 674.
    for (let i = 0; i < 6; i++) {
      t.row.drag("p2", -8);
      t.step(50);
      track();
      expect(t.v.chars()).toBe(90);
    }
    expect(t.row.widths().p2).toBe(674);
    t.run(1100, 100);
    expect(t.v.chars()).toBe(90);
    t.run(400, 100);
    track();
    expect(t.v.chars()).toBe(70);
    expect(widths.length).toBe(2);
    expect(t.v.topKey).toBe(top);
    // Only the two panes moved; the record follows.
    expect(rowRec().n.p2).toBe(674);
    // The window 8% wider: the Chat back past 704 by the weights alone, then one re-wrap.
    t.v.rewrapMs = 151;
    t.row.total = Math.round(1830 * 1.08);
    t.step(100);
    expect(t.row.widths().p2).toBeGreaterThanOrEqual(704);
    expect(t.v.chars()).toBe(70);
    widths.length = 0;
    track();
    t.run(1500, 100);
    track();
    expect(t.v.chars()).toBe(90);
    expect(widths.length).toBe(2);
    expect(t.v.topKey).toBe(top);
    expect(rowRec().k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("the column opened with the row on weights keeps the terminal 200 px, counting the 8 px its divider takes: the Chat gives the rest, then all four go on weights", async () => {
  const t = await threeRow(722, { total: 1700, gap: 8 });
  try {
    t.run(1000);
    await t.openTraj();
    t.run(3000);
    expect(t.row.widths().p1).toBe(1700 - 722 - 482 - 16);
    await t.openCol();
    t.run(3000);
    const w = t.row.widths();
    expect(Math.abs(w.p1 - 200)).toBeLessThanOrEqual(2);
    expect(w.p4).toBe(482);
    expect(Math.abs(w.p3 - 380)).toBeLessThanOrEqual(2);
    expect(Math.abs(w.p2 - (722 - (380 + 8 + 200 - (1700 - 722 - 482 - 16))))).toBeLessThanOrEqual(2);
    for (const id of ["p1", "p2", "p3", "p4"]) expect(t.row.size[id].weight).toBeGreaterThan(0);
    expect(rowRec().ids).toEqual({ chat: "p2", traj: "p4", pin: "p3" });
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("two dividers moved between still measures leave the row on weights: the record follows, k and the terminals' S hold; with the outer edge as well, which the widths cannot tell from the window, the row goes to px where it is", async () => {
  for (const edge of [0, -50]) {
    const t = await threeOpen("traj");
    try {
      const r0 = rowRec();
      const from = log.length;
      t.row.drag("p2", -30);
      t.row.drag("p4", 40);
      if (edge) t.row.drag("p1", edge);
      const moved = t.row.widths();
      t.step(100);
      t.run(2000);
      const now = t.row.widths();
      // No pane moves after the drags, whichever way the row goes.
      expect(now).toEqual(moved);
      expect(termAsked()).toBe(false);
      if (edge) {
        for (const id of ["p2", "p4", "p3"]) expect(t.row.size[id].px).toBe(now[id]);
        expect(rowRec()?.k).toBeUndefined();
        // Then a key steps the two panes in px, the others still.
        t.inst.p4.x.resizeColumn(40, t.inst.p4.c);
        t.run(1500);
        const after = t.row.widths();
        expect(after.p4 - now.p4).toBe(40);
        expect(after.p2 - now.p2).toBe(-40);
        for (const id of ["p1", "p3"]) expect(after[id]).toBe(now[id]);
        continue;
      }
      for (const id of ["p1", "p2", "p4", "p3"]) expect(t.row.size[id].weight).toBeGreaterThan(0);
      expect(log.slice(from).some(([k, n]) => k === "run" && n === "layout.resize")).toBe(false);
      const r = rowRec();
      expect(r.k).toBe(r0.k);
      expect(r.n).toEqual({ p2: now.p2, p4: now.p4, p3: now.p3 });
      expect(Math.abs(r.k * r.S - now.p1)).toBeLessThanOrEqual(2);
      expect(r.S).toBe(r0.S);
      // Then a drag on its own is followed as before.
      t.row.drag("p4", -20);
      t.run(1500);
      expect(rowRec().n.p4).toBe(t.row.widths().p4);
    } finally { t.restore(); }
  }
});

test("a divider past the Chat moved while the Chat does not draw again: its record follows once the row is still, before the next drag, without the 1 s poll", async () => {
  const t = await threeOpen("traj");
  try {
    t.quietChat();
    t.row.drag("p4", 30);
    t.step(100);
    // The Chat hears the others' widths once, then nothing draws it.
    t.drawChat();
    t.step(100);
    t.run(700);
    expect(rowRec().n.p4).toBe(t.row.widths().p4);
    expect(rowRec().n.p3).toBe(t.row.widths().p3);
    t.row.drag("p1", -15);
    t.run(1500);
    for (const id of ["p1", "p2", "p4", "p3"]) expect(t.row.size[id].weight).toBeGreaterThan(0);
    expect(rowRec().n.p2).toBe(t.row.widths().p2);
  } finally { t.restore(); }
});

test("a column that can only land 2 px off its width still goes on weights with the row", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj();
    t.run(3000);
    t.row.colStep = 6;
    await t.openCol();
    t.run(4000);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(Math.abs(t.row.widths().p3 - 380)).toBe(2);
    expect(rowRec().ids.pin).toBe("p3");
  } finally { t.restore(); }
});

test("- in the Trajectory and = in the column step the Trajectory down to its own floor, 200 px, not the Chat's", async () => {
  const t = await threeOpen("traj");
  try {
    for (let i = 0; i < 3; i++) { t.inst.p4.x.key(keyEv("-"), t.inst.p4.c); t.run(1000); }
    expect(t.row.widths().p4).toBe(482 - 120);
    for (let i = 0; i < 8; i++) { t.inst.p3.x.key(keyEv("="), t.inst.p3.c); t.run(1000); }
    const w = t.row.widths();
    expect(w.p4).toBeGreaterThanOrEqual(200);
    expect(w.p4).toBeLessThan(240);
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("the Chat moved while the Trajectory lands: the landing gives up, the Trajectory back at its px", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj();
    for (let s = 0; s < 4000 && !t.v.rowLand; s += 100) t.step(100);
    expect(Boolean(t.v.rowLand)).toBe(true);
    t.row.size.p2 = { px: 690 };
    t.run(1500);
    expect(t.v.rowLand ?? null).toBe(null);
    expect(t.row.size.p4).toEqual({ px: 482 });
    expect(t.row.size.p2).toEqual({ px: 690 });
    expect(rowRec().k ?? null).toBe(null);
  } finally { t.restore(); }
});

test("the Trajectory's first weight lands it, the room probe's point counting what the Chat gave: one ask", async () => {
  for (const total of [1806, 1300]) {
    const t = await threeRow(722, { total });
    try {
      t.run(1000);
      const from = log.length;
      await t.openTraj();
      t.run(3000);
      expect(rowRec().k).toBeGreaterThan(0);
      const asks = log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p4" && a.weight != null && a.weight !== 1000);
      expect(asks.length).toBe(1);
      // In the narrow row the Chat gave room to the Trajectory's fit.
      if (total === 1300) expect(t.row.widths().p2).toBeLessThan(722);
    } finally { t.restore(); }
  }
});

test("no landing starts while a pane of the row still moves within 2 px; it starts once the row is still", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    const from = log.length;
    await t.openTraj();
    const asked = () => log.slice(from).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p4" && a.weight != null && a.weight !== 1000);
    // The Chat flickers 2 px each frame from before the Trajectory is fitted.
    for (let i = 0; i < 30; i++) { t.row.size.p2 = { px: i % 2 ? 724 : 722 }; t.step(100); }
    expect(asked()).toBe(false);
    t.row.size.p2 = { px: 722 };
    t.run(3000);
    expect(asked()).toBe(true);
    expect(rowRec().k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("a window resized while the Trajectory lands (the mod cannot see it: the panes it measures are at px) ends with every pane at its width, on weights or back at px", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj();
    for (let s = 0; s < 4000 && !t.v.rowLand; s += 100) t.step(100);
    for (let i = 0; i < 12; i++) { t.row.total += 10; t.step(100); }
    t.run(4000);
    const w = t.row.widths();
    expect(Math.abs(w.p2 - 722)).toBeLessThanOrEqual(2);
    expect(Math.abs(w.p4 - 482)).toBeLessThanOrEqual(2);
    expect(t.v.rowLand ?? null).toBe(null);
  } finally { t.restore(); }
});

test("the row's record is written after the drawing pass, never inside it, through both openings, drags and the closes", async () => {
  const t = await threeRow(722);
  const inDraw = [];
  const wrap = (x) => { const r = x.render.bind(x); x.render = (c) => { const b = JSON.stringify(state.shared["threads.row"] ?? null); const out = r(c); if (JSON.stringify(state.shared["threads.row"] ?? null) !== b) inDraw.push(1); return out; }; };
  try {
    wrap(t.v);
    t.run(1000);
    await t.openTraj();
    t.run(3000);
    await t.openCol();
    t.run(3000);
    t.row.drag("p2", -40);
    t.run(1500);
    t.close("p3");
    t.run(2000);
    t.close("p4");
    t.run(2000);
    expect(rowRec()).toEqual({ S: expect.any(Number) });
    expect(inDraw).toEqual([]);
  } finally { t.restore(); }
});

// Frames wider than w for pane id after frame n: how many and the widest.
const wide = (t, n, id, w) => { const f = t.frames.slice(n).filter((x) => x[id] > w + 2); return { frames: f.length, max: f.length ? Math.max(...f.map((x) => x[id])) : null }; };

test("the Trajectory closed with the column open: the Chat takes its weight, then the Chat and the column are a pair on weights at their widths, the terminal taking the room", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    const n = t.frames.length;
    const closedAt = log.length;
    t.close("p4");
    t.run(3000);
    const now = t.row.widths();
    // The Chat back at 722, its width from before the Trajectory: the 3 px it gave to the
    // column's opening, so the terminal kept its 200 px, come back with the room.
    expect(was.p2).toBe(719);
    expect(Math.abs(now.p2 - 722)).toBeLessThanOrEqual(2);
    expect(Math.abs(now.p3 - was.p3)).toBeLessThanOrEqual(2);
    expect(now.p1).toBeGreaterThan(was.p1 + 400);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    const pair = state.shared["threads.pinPair"].t4;
    expect(pair.k).toBeGreaterThan(0);
    expect(rowRec()?.k ?? null).toBe(null);
    // The pair came from the close: two weights for the column (the close's, then the one for
    // the divider's room Herdr gave back), and no probe of its own.
    expect(log.slice(closedAt).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p3" && a.weight != null).length).toBe(2);
    // Wide by the closed pane's room for one step only: the corrective weights go once the Chat
    // measures wider; then a few px wide (the divider's room) for two steps, until the second.
    expect(wide(t, n, "p2", 722 + 8).frames).toBeLessThanOrEqual(1);
    expect(wide(t, n, "p2", 722).frames).toBeLessThanOrEqual(3);
    // The pair's tracking takes it from there: a drag on their divider moves only them.
    t.run(2000);
    const w2 = t.row.widths();
    t.row.drag("p2", -50);
    t.run(1500);
    const w3 = t.row.widths();
    expect([w3.p1 - w2.p1, w3.p2 - w2.p2, Math.abs(w3.p3 - w2.p3 - 50) <= 1]).toEqual([0, -50, true]);
  } finally { t.restore(); }
});

test("the column closed with the Trajectory open: the Trajectory takes its weight, then the row is the Chat and the Trajectory on weights at their widths", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    const n = t.frames.length;
    t.close("p3");
    t.inst.p2.x.autoPinned?.(t.cx);
    t.run(3000);
    const now = t.row.widths();
    // The Chat back at 722, its width from before the column, whose opening took 3 px from it
    // so the terminal kept its 200 px.
    expect(was.p2).toBe(719);
    expect(Math.abs(now.p2 - 722)).toBeLessThanOrEqual(2);
    expect(Math.abs(now.p4 - was.p4)).toBeLessThanOrEqual(2);
    expect(now.p1).toBeGreaterThan(was.p1 + 300);
    expect(rowRec().ids).toEqual({ chat: "p2", traj: "p4" });
    expect(wide(t, n, "p4", was.p4).frames).toBeLessThanOrEqual(1);
    const w2 = t.row.widths();
    t.row.drag("p2", 50);
    t.run(1500);
    const w3 = t.row.widths();
    expect([w3.p1 - w2.p1, w3.p2 - w2.p2, Math.abs(w3.p4 - w2.p4 + 50) <= 1]).toEqual([0, 50, true]);
  } finally { t.restore(); }
});

test("rowEvent: two panes trading width a px apart in rounding are a drag the terminals take nothing from; a small move of the Chat alone is a drag, never the window", async () => {
  const { rowEvent } = await import("../mods/agent-threads/ui.js");
  expect(rowEvent([716, 240, 380], [716, 241, 380])).toEqual({ kind: "same" });
  expect(rowEvent([716, 240, 380], [685, 272, 380])).toEqual({ kind: "drag", d: 0 });
  expect(rowEvent([716, 240, 380], [721, 240, 380])).toEqual({ kind: "drag", d: 5 });
  expect(rowEvent([716, 240, 380], [788, 264, 418])).toMatchObject({ kind: "scale" });
  expect(rowEvent([716, 240, 380], [788, 264, 418]).f).toBeCloseTo(1470 / 1336, 9);
  expect(rowEvent([716, 240], [716, 240, 380])).toEqual({ kind: "stale" });
  // Three drags among the row's panes (sum held): the terminals give nothing.
  expect(rowEvent([716, 240, 380], [700, 290, 346])).toEqual({ kind: "drag", d: 0 });
  // The window 10% wider and the Chat/Trajectory divider 30 px in one gap: the widths add up to
  // more, and not by one factor. The record cannot follow it.
  expect(rowEvent([716, 240, 380], [818, 234, 418])).toEqual({ kind: "mixed" });
  // The edge and a divider in one gap.
  expect(rowEvent([716, 240, 380], [736, 220, 400])).toEqual({ kind: "mixed" });
  // A 3 px window change: the Chat moves 2 px, the others under their rounding. The window.
  expect(rowEvent([716, 240, 380], [718, 240, 381])).toMatchObject({ kind: "scale" });
  // Another pane alone moving, past rounding and not by the window's factor: mixed.
  expect(rowEvent([716, 240, 380], [716, 240, 395])).toEqual({ kind: "mixed" });
});

// Helpers for the row's cases below.
const rowIds = ["p1", "p2", "p4", "p3"];
const near = (a, b, d = 2) => Math.abs(a - b) <= d;
// A key in a pane of the row, and the row left to settle: the widths before and after.
function rowKey(t, where, k) {
  const was = t.row.widths();
  const { x, c } = t.inst[where];
  x.key(keyEv(k), c);
  t.run(3000);
  return { was, now: t.row.widths() };
}
const allWeights = (t, ids) => ids.every((id) => t.row.size[id].weight > 0);
const allPx = (t, ids) => ids.every((id) => t.row.size[id].px > 0);

// The record is never trusted past the measures.
test("the window 10% wider and a divider dragged 30 px in one gap: the row goes to px where it is, then = and - step only their two panes and a close keeps the panes left", async () => {
  const t = await threeOpen("traj");
  try {
    t.row.total = Math.round(1806 * 1.1);
    t.row.drag("p2", 30);
    const moved = t.row.widths();
    t.step(100);
    t.run(2000);
    // Nothing moves, and no record is kept to work weights out from.
    expect(t.row.widths()).toEqual(moved);
    expect(rowRec()?.k).toBeUndefined();
    expect(allPx(t, ["p2", "p4", "p3"])).toBe(true);
    for (const k of ["=", "-"]) {
      const { was, now } = rowKey(t, "p2", k);
      const d = k === "=" ? 40 : -40;
      expect(now.p4 - was.p4).toBe(d);
      expect(now.p2 - was.p2).toBe(-d);
      expect(now.p1).toBe(was.p1);
      expect(now.p3).toBe(was.p3);
    }
    const was = t.row.widths();
    t.close("p3");
    t.inst.p2.x.autoPinned?.(t.cx);
    t.run(4000);
    const now = t.row.widths();
    expect(now.p2).toBe(was.p2);
    expect(now.p4).toBe(was.p4);
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("ten 5 px window resizes, then =: the two panes step 40 px and the other two stay, within 2 px", async () => {
  const t = await threeOpen("traj");
  try {
    for (let i = 1; i <= 10; i++) { t.row.total = 1806 + 5 * i; t.run(1500); }
    const { was, now } = rowKey(t, "p2", "=");
    expect(near(now.p4 - was.p4, 40)).toBe(true);
    expect(near(now.p2 - was.p2, -40)).toBe(true);
    expect(near(now.p1, was.p1)).toBe(true);
    expect(near(now.p3, was.p3)).toBe(true);
    // On weights or at px, never both.
    expect(allWeights(t, rowIds) || allPx(t, ["p2", "p4", "p3"])).toBe(true);
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("three drags in one gap that grow the three panes by one factor read as the window: = then lands where it should or goes to px there, and the Trajectory's close keeps the column and gives the Chat its width back", async () => {
  const t = await threeOpen("traj");
  try {
    const w = t.row.widths();
    const sum = w.p2 + w.p4 + w.p3;
    const f = 1 + 64 / sum;
    const dc = Math.round(w.p2 * (f - 1));
    const dt = Math.round(w.p4 * (f - 1));
    t.row.drag("p1", -64);
    t.row.drag("p2", dc - 64);
    t.row.drag("p4", 64 - dc - dt);
    t.step(100);
    t.run(2000);
    const { was, now } = rowKey(t, "p2", "=");
    expect(near(now.p4 - was.p4, 40)).toBe(true);
    expect(near(now.p2 - was.p2, -40)).toBe(true);
    expect(near(now.p1, was.p1)).toBe(true);
    expect(near(now.p3, was.p3)).toBe(true);
    expect(allWeights(t, rowIds) || allPx(t, ["p2", "p4", "p3"])).toBe(true);
    const back = t.v.trajChatBack;
    const before = t.row.widths();
    t.close("p4");
    t.run(4000);
    const end = t.row.widths();
    expect(near(end.p2, back?.pane === "p4" ? back.px : before.p2)).toBe(true);
    expect(near(end.p3, before.p3)).toBe(true);
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

test("= whose weights land more than 2 px off (the record wrong): the row goes to px where each pane should be, and no weight is worked out from that record again", async () => {
  const t = await threeOpen("traj");
  try {
    // A record off by 5%, as the window's change under the rounding leaves it.
    const r = rowRec();
    state.shared["threads.row"] = { t4: { ...r, k: r.k * 1.05 } };
    t.v.rowPending = undefined;
    const from = log.length;
    const { was, now } = rowKey(t, "p2", "=");
    expect(now.p4 - was.p4).toBe(40);
    expect(now.p2 - was.p2).toBe(-40);
    expect(now.p1).toBe(was.p1);
    expect(now.p3).toBe(was.p3);
    expect(allPx(t, ["p2", "p4", "p3"])).toBe(true);
    expect(rowRec()?.k).toBeUndefined();
    // One pair of weights from the key, then only px.
    const asks = log.slice(from).filter(([k, n]) => k === "run" && n === "layout.resize");
    expect(asks.filter(([, , a]) => a.weight != null).length).toBe(2);
    const more = log.length;
    rowKey(t, "p2", "-");
    expect(log.slice(more).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.weight != null)).toBe(false);
  } finally { t.restore(); }
});

test("two keys 100 ms apart in different panes of the row on weights: each lands where it should, checked together, and the row stays on weights", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    t.inst.p2.x.key(keyEv("="), t.inst.p2.c);
    t.step(100);
    t.inst.p3.x.key(keyEv("="), t.inst.p3.c);
    t.run(3000);
    const now = t.row.widths();
    expect(now.p2 - was.p2).toBe(-40);
    expect(now.p4 - was.p4).toBe(0);
    expect(now.p3 - was.p3).toBe(40);
    expect(now.p1).toBe(was.p1);
    expect(allWeights(t, rowIds)).toBe(true);
    expect(rowRec().n).toEqual({ p2: now.p2, p4: now.p4, p3: now.p3 });
  } finally { t.restore(); }
});

test("a close whose fix finds no room left for the terminals (k at most 0) puts the panes left at px at their targets, not where they measured", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    // A record whose terminals hold almost nothing: the fix's k comes out at most 0.
    const r = rowRec();
    state.shared["threads.row"] = { t4: { ...r, S: 0.02 } };
    t.v.rowPending = undefined;
    t.close("p3");
    t.inst.p2.x.autoPinned?.(t.cx);
    t.run(4000);
    const now = t.row.widths();
    // The Chat's target is its width from before the column (722: it gave 3 px to the opening).
    expect(near(now.p2, 722)).toBe(true);
    expect(near(now.p4, was.p4)).toBe(true);
    expect(termAsked()).toBe(false);
  } finally { t.restore(); }
});

// A close during a landing, and both side panes closed together.
test("the Trajectory closed during the column's landing gives the landing up: the column back at its px, the Chat at its width, in one state", async () => {
  for (const after of [100, 300]) {
    const t = await threeRow(722);
    try {
      t.run(1000);
      await t.openTraj();
      t.run(3000);
      await t.openCol();
      for (let s = 0; s < 4000 && !t.v.rowLand; s += 100) t.step(100);
      expect(t.v.rowLand?.probe).toBe("p3");
      t.run(after);
      t.close("p4");
      t.run(8000);
      const now = t.row.widths();
      expect(near(now.p3, 380)).toBe(true);
      expect(near(now.p2, 722, 3)).toBe(true);
      expect(t.v.rowLand ?? null).toBe(null);
      expect(allWeights(t, ["p2", "p3"]) || allPx(t, ["p2", "p3"])).toBe(true);
    } finally { t.restore(); }
  }
});

test("the Trajectory closed during its own landing after the held panes' weights went (final): both held panes back at px, the column at 380 and the Chat at its width", async () => {
  for (const after of [0, 300]) {
    const t = await threeRow(722);
    try {
      t.run(1000);
      await t.openCol();
      t.run(5000);
      await t.openTraj();
      for (let s = 0; s < 6000 && !t.v.rowLand?.final; s += 50) t.step(50);
      expect(Boolean(t.v.rowLand?.final)).toBe(true);
      const from = log.length;
      t.run(after, 50);
      t.close("p4");
      t.step(50);
      // rowQuit's final branch: each held pane back at the px it was held at, and the Chat's
      // width from before the Trajectory the last px it is sent (the landing ends before the
      // close is handled: rowLandGone).
      const pxs = log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.px != null);
      expect(pxs.map(([, , a]) => a.id)).toContain("p3");
      expect(pxs.filter(([, , a]) => a.id === "p2").at(-1)?.[2].px).toBe(722);
      expect(t.v.rowFalls.at(-1).why).toBe("a pane closed during its landing");
      // Then the pair is made again once its hold from the Trajectory's opening is over.
      t.run(8000);
      const now = t.row.widths();
      expect(near(now.p3, 380)).toBe(true);
      expect(near(now.p2, 722)).toBe(true);
      expect(allWeights(t, ["p2", "p3"]) || allPx(t, ["p2", "p3"])).toBe(true);
    } finally { t.restore(); }
  }
});

test("both side panes closed within 400 ms, in either order (a double press of Herdr's close key): the Chat ends at its width from before the side panes, on a weight, as when they close a second apart", async () => {
  for (const order of [["p3", "p4"], ["p4", "p3"]]) {
    for (const gap of [0, 100, 250, 400, 1000]) {
      const t = await threeOpen("traj");
      try {
        // The Chat as the side panes left it: 722 before them, 719 beside them (the column's
        // opening took 3 px so the terminal keeps its 200 px). Those come back too.
        expect(t.row.widths().p2).toBe(719);
        const closeOne = (id) => { t.close(id); if (id === "p3") t.inst.p2.x.autoPinned?.(t.cx); };
        closeOne(order[0]);
        if (gap) t.run(gap, 50);
        closeOne(order[1]);
        t.run(4000);
        const now = t.row.widths();
        expect([order.join(","), gap, near(now.p2, 722, 1)]).toEqual([order.join(","), gap, true]);
        expect(t.row.size.p2.weight).toBeGreaterThan(0);
        expect(t.v.rowCloseDue ?? t.v.rowCloseFix ?? null).toBe(null);
        expect(rowRec()?.k).toBeUndefined();
      } finally { t.restore(); }
    }
  }
}, 30000);

test("the Trajectory closed and opened again within 350 ms lands on weights again at its width, the column at its width and the terminal at its 200 px", async () => {
  for (const gap of [50, 100, 200, 350]) {
    const t = await threeOpen("traj");
    try {
      const was = t.row.widths();
      t.close("p4");
      t.run(gap, 50);
      await t.openTraj();
      t.run(6000);
      const now = t.row.widths();
      expect([gap, allWeights(t, rowIds), near(now.p4, was.p4), near(now.p3, was.p3), now.p1 >= 199, t.v.rowFallN ?? 0]).toEqual([gap, true, true, true, true, 0]);
    } finally { t.restore(); }
  }
}, 30000);

test("the column closed and opened again within 350 ms with the Trajectory open: the close's weights dropped and every pane at px, the Chat at its width from before the column and the others at theirs, counted as a fall back", async () => {
  for (const gap of [50, 100, 200, 350]) {
    const t = await threeOpen("traj");
    try {
      const was = t.row.widths();
      t.close("p3");
      t.inst.p2.x.autoPinned?.(t.cx);
      t.run(gap, 50);
      await t.openCol();
      t.run(6000);
      const now = t.row.widths();
      // With no record the column opens as asked (no keep for the terminal), as at any row at px.
      expect([gap, allPx(t, ["p2", "p4", "p3"]), near(now.p2, 722), near(now.p4, was.p4), near(now.p3, was.p3), now.p1 >= 190]).toEqual([gap, true, true, true, true, true]);
      expect([gap, t.v.rowFalls?.map((f) => f.why)]).toEqual([gap, ["the column opened during a close"]]);
    } finally { t.restore(); }
  }
}, 30000);

test("the column closed and opened again within 350 ms with the Trajectory open, after a drag of the Chat: the Chat at the width the close was taking it to, its dragged width", async () => {
  for (const gap of [50, 200, 350]) {
    const t = await threeOpen("traj");
    try {
      t.row.drag("p1", 50);
      t.run(1500);
      const was = t.row.widths();
      t.close("p3");
      t.inst.p2.x.autoPinned?.(t.cx);
      t.run(gap, 50);
      await t.openCol();
      t.run(6000);
      const now = t.row.widths();
      expect([gap, Math.abs(now.p2 - was.p2) <= 1, now.p2, was.p2]).toEqual([gap, true, now.p2, was.p2]);
    } finally { t.restore(); }
  }
}, 30000);

test("a row record a closed Chat pane left behind does not stop the next Trajectory opening from landing on weights", async () => {
  const t = await threeRow(722);
  try {
    state.shared["threads.row"] = { t4: { k: 400, S: 0.5, ids: { chat: "p9", traj: "p8" }, n: { p9: 700, p8: 482 } } };
    t.run(1000);
    expect(rowRec()).toEqual({ S: 0.5 });
    await t.openTraj();
    t.run(4000);
    expect(rowRec().ids).toEqual({ chat: "p2", traj: "p4" });
    expect(allWeights(t, ["p1", "p2", "p4"])).toBe(true);
  } finally { t.restore(); }
});

test("with the Trajectory dragged to 60 px: a key that grows it takes it to its 200 px floor in one press, a key that would shrink it does nothing and says nothing", async () => {
  const setup = async () => {
    const t = await threeOpen("traj");
    const w = t.row.widths();
    t.row.drag("p2", w.p4 - 60);
    t.run(2000);
    expect(t.row.widths().p4).toBe(60);
    return t;
  };
  // [pane, key, the pane that gives, or null for nothing]
  for (const [where, k, gives] of [["p3", "-", "p3"], ["p4", "=", "p2"], ["p2", "=", "p2"], ["p3", "=", null], ["p4", "-", null], ["p2", "-", null]]) {
    const t = await setup();
    try {
      const said = [];
      const x = t.inst[where].x;
      const say = x.say.bind(x);
      x.say = (...a) => { said.push(a[0]); return say(...a); };
      const { was, now } = rowKey(t, where, k);
      expect(said).toEqual([]);
      if (!gives) { expect([where, k, now]).toEqual([where, k, was]); continue; }
      expect([where, k, now.p4]).toEqual([where, k, 200]);
      expect(now[gives] - was[gives]).toBe(-140);
      for (const id of rowIds) if (id !== "p4" && id !== gives) expect(now[id]).toBe(was[id]);
    } finally { t.restore(); }
  }
  // At its floor and over, no press moves more than its step.
  const t = await setup();
  try {
    rowKey(t, "p4", "=");
    for (const [where, k] of [["p4", "="], ["p2", "="], ["p3", "-"], ["p3", "="], ["p4", "-"]]) {
      const { was, now } = rowKey(t, where, k);
      for (const id of rowIds) expect([where, k, id, Math.abs(now[id] - was[id]) <= 40]).toEqual([where, k, id, true]);
    }
  } finally { t.restore(); }
}, 30000);

test("columnResize keeps the stepped pane's own 200 px floor when the other pane's floor asks for more than it has", async () => {
  const { columnResize } = await import("../mods/agent-threads/ui.js");
  // The column at 220 against the Trajectory at 60: the column gives what it has over 200.
  expect(columnResize(220, 60, -40, Infinity, 200)).toEqual({ column: 200, main: 80 });
  // At its floor already: nothing.
  expect(columnResize(200, 60, -40, Infinity, 200)).toBe(null);
  // Room: the Trajectory to its floor in one press.
  expect(columnResize(380, 60, -40, Infinity, 200)).toEqual({ column: 240, main: 200 });
});

test("closeWeights counts what each pane left gives up or takes against its target", async () => {
  const { closeWeights } = await import("../mods/agent-threads/ui.js");
  // The Trajectory (482) closed, the Chat going from 702 back to 722 and the column staying:
  // the terminals hold k S + 482 - 20.
  const r = closeWeights({ k: 400, S: 0.5, n: { a: 702, b: 482, c: 380 }, closed: "b", targets: { a: 722, c: 380 } });
  expect(r.k).toBeCloseTo((200 + 482 - 20) / 0.5, 9);
  expect(r.w.a).toBeCloseTo(722 / r.k, 4);
  expect(r.w.c).toBeCloseTo(380 / r.k, 4);
});

test("the Trajectory closed in a row where the Chat gave it room: the Chat goes back to its width from before the Trajectory, not the one it had beside it", async () => {
  const t = await threeRow(900, { total: 1400 });
  try {
    t.run(1000);
    await t.openTraj();
    t.run(4000);
    expect(t.row.widths().p2).toBeLessThan(900 - 200);
    expect(rowRec().k).toBeGreaterThan(0);
    t.close("p4");
    t.run(4000);
    expect(near(t.row.widths().p2, 900)).toBe(true);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("a close whose Herdr update comes after the mod sees the pane gone waits for the pane that takes its weight to measure wider: one weight for each pane left, then the divider's fix", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    const from = log.length;
    // The column gone from the pane list a step before Herdr lays the row out without it.
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    delete t.inst.p3;
    t.inst.p2.x.autoPinned?.(t.cx);
    t.step(100);
    t.step(100);
    t.row.close("p3");
    t.run(4000);
    const now = t.row.widths();
    // The Chat back at its width from before the column (it gave 3 px to the opening).
    expect(near(now.p2, 722)).toBe(true);
    expect(t.v.rowFallN ?? 0).toBe(0);
    expect(near(now.p4, was.p4)).toBe(true);
    const asks = log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p4" && a.weight != null);
    expect(asks.length).toBe(2);
  } finally { t.restore(); }
});

test("the landing's record is kept only once the row has been still after the held panes' weights went", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openCol();
    t.run(5000);
    await t.openTraj();
    for (let s = 0; s < 6000 && !t.v.rowLand?.final; s += 50) t.step(50);
    expect(Boolean(t.v.rowLand?.final)).toBe(true);
    t.run(400, 50);
    expect(rowRec()?.k).toBeUndefined();
    expect(Boolean(t.v.rowLand)).toBe(true);
    t.run(1200, 50);
    expect(rowRec().k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("rowBegin's width hold and a close's pair record are written with no timer too", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    delete state.shared["threads.trajWidth"];
    t.v.rowBegin({ probe: "p4", t: 482, S: 0.5, Rr: 1400, held: {} }, { p2: 722, p4: 700 }, { ids: { chat: "p2", traj: "p4" } }, {});
    expect(state.shared["threads.trajWidth"].hold).toBeGreaterThan(t.now());
    delete state.shared["threads.pinPair"];
    t.v.rowFixSave({ ids: { chat: "p2", pin: "p3" }, S: 0.5 }, 400, { p2: 722, p3: 380 }, {});
    expect(state.shared["threads.pinPair"].t4).toEqual({ k: 400, m: 722, p: 380, S: 0.5 });
  } finally { t.restore(); }
});

test("a close on weights that widens the Trajectory for a moment (the closed pane's weight, then the divider's room) leaves its kept width as it was, so the next opening comes at that width", async () => {
  for (const order of [["p3"], ["p3", "p4"]]) {
    const t = await threeOpen("traj");
    try {
      // The owner's width for the Trajectory, as its pane keeps it once settled.
      const kept = t.row.widths().p4;
      state.shared["threads.trajWidth"] = { px: kept };
      for (const id of order) { t.close(id); if (id === "p3") t.inst.p2.x.autoPinned?.(t.cx); t.step(50); }
      t.run(4000);
      expect([order.join(","), state.shared["threads.trajWidth"].px]).toEqual([order.join(","), kept]);
    } finally { t.restore(); }
  }
});

// Ordinary use never falls back to px (rowFell counts each fall back, with its reason).
test("ordinary use leaves the row on weights with no fall back to px: the window a little wider, maximized and back; one drag of each divider and of the outer edge, each way; a fast drag over several measures; each key in each pane", async () => {
  for (const first of ["traj", "col"]) {
    const t = await threeOpen(first);
    try {
      const on = (what) => {
        const w = t.row.widths();
        const n = rowRec()?.n ?? {};
        expect([first, what, t.v.rowFallN ?? 0, allWeights(t, rowIds), ["p2", "p4", "p3"].every((id) => Math.abs(n[id] - w[id]) <= 1)]).toEqual([first, what, 0, true, true]);
      };
      on("opened");
      for (const total of [1812, 2600, 1806]) { t.row.total = total; t.run(1500); on(`window ${total}`); }
      for (const [id, dx] of [["p1", 100], ["p1", -100], ["p2", -100], ["p2", 100], ["p4", -100], ["p4", 100]]) { t.row.drag(id, dx); t.run(1500); on(`drag ${id} ${dx}`); }
      for (const dx of [-10, 10]) { for (let i = 0; i < 12; i++) { t.row.drag("p2", dx); t.step(50); } t.run(1500); on(`fast drag ${dx * 12}`); }
      for (const [id, k] of [["p2", "="], ["p2", "-"], ["p4", "="], ["p4", "-"], ["p3", "-"], ["p3", "="]]) { rowKey(t, id, k); on(`${k} in ${id}`); }
    } finally { t.restore(); }
  }
});

test("a key, then the window resized before the row is still: the key's widths scaled by the window, on weights with no fall back", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    t.inst.p2.x.key(keyEv("="), t.inst.p2.c);
    t.step(100);
    t.row.total = 2100;
    t.run(3000);
    const now = t.row.widths();
    const f = (now.p2 + now.p4 + now.p3) / (was.p2 + was.p4 + was.p3);
    expect(near(now.p2, (was.p2 - 40) * f)).toBe(true);
    expect(near(now.p4, (was.p4 + 40) * f)).toBe(true);
    expect(near(now.p3, was.p3 * f)).toBe(true);
    expect(t.v.rowFallN ?? 0).toBe(0);
    expect(allWeights(t, rowIds)).toBe(true);
    expect(rowRec().n).toEqual({ p2: now.p2, p4: now.p4, p3: now.p3 });
  } finally { t.restore(); }
});

test("= whose weights land 3 to 5 px off (a record a little wrong) goes to px where each pane should be: the check's 2 px is the measure's rounding, not more", async () => {
  const t = await threeOpen("traj");
  try {
    const r = rowRec();
    state.shared["threads.row"] = { t4: { ...r, k: r.k * 1.012 } };
    t.v.rowPending = undefined;
    const was = t.row.widths();
    t.inst.p2.x.key(keyEv("="), t.inst.p2.c);
    t.step(100);
    const at = t.row.widths();
    const miss = Math.max(Math.abs(at.p2 - (was.p2 - 40)), Math.abs(at.p4 - (was.p4 + 40)), Math.abs(at.p3 - was.p3));
    expect(miss).toBeGreaterThan(2);
    expect(miss).toBeLessThan(6);
    t.run(3000);
    const now = t.row.widths();
    expect([now.p2, now.p4, now.p3]).toEqual([was.p2 - 40, was.p4 + 40, was.p3]);
    expect(allPx(t, ["p2", "p4", "p3"])).toBe(true);
    expect(t.v.rowFalls.at(-1).why).toBe("a key's widths missed by more than 2 px");
  } finally { t.restore(); }
});

test("a close whose fix lands more than 2 px off (the record's terminals wrong) puts the panes left at px at their targets", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    const r = rowRec();
    state.shared["threads.row"] = { t4: { ...r, S: r.S * 1.5 } };
    t.v.rowPending = undefined;
    t.close("p3");
    t.inst.p2.x.autoPinned?.(t.cx);
    t.run(4000);
    const now = t.row.widths();
    expect([now.p2, now.p4]).toEqual([722, was.p4]);
    expect(allPx(t, ["p2", "p4"])).toBe(true);
    expect(t.v.rowFalls.at(-1).why).toBe("a close's fix missed by more than 2 px");
  } finally { t.restore(); }
});

test("a window scale moves the record's px per weight by the whole row's factor, not one pane's", async () => {
  const t = await threeOpen("traj");
  try {
    const rp = t.v.rowPanes();
    const ent = { k: 400, S: 0.5, ids: rp.ids, n: { p2: 700, p4: 200, p3: 400 } };
    // Each pane within 1.5 px of the row's factor (1362 / 1300), the Chat's own a little more.
    t.v.rowTrack(ent, { p2: 734, p4: 209, p3: 419 }, rp, t.cx);
    t.cx.flush?.(0);
    expect(Math.abs(rowRec().k - (400 * 1362) / 1300)).toBeLessThan(1e-9);
    expect(rowRec().S).toBe(0.5);
  } finally { t.restore(); }
});

test("the Trajectory closed where its close's weights cannot be worked out: the Chat still goes back to its width from before the Trajectory", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj();
    t.run(4000);
    expect(rowRec().k).toBeGreaterThan(0);
    const r = rowRec();
    state.shared["threads.row"] = { t4: { ...r, S: 0 } };
    t.v.rowPending = undefined;
    t.row.drag("p2", -30);
    const from = log.length;
    t.close("p4");
    t.step(100);
    expect(log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p2" && a.px != null).map(([, , a]) => a.px)).toEqual([722]);
  } finally { t.restore(); }
});

test("both side panes closed within 400 ms with the column opened first and the Trajectory's room from the Chat: the Chat goes back to its width from before the Trajectory, not where the column's close left it", async () => {
  for (const gap of [0, 100, 250]) {
    const t = await threeOpen("col", 1100);
    try {
      const was = t.row.widths();
      t.close("p3");
      t.inst.p2.x.autoPinned?.(t.cx);
      if (gap) t.run(gap, 50);
      t.close("p4");
      t.run(4000);
      // The Trajectory took its room from the Chat (1100 before it).
      expect([gap, was.p2 < 1000, near(t.row.widths().p2, 1100, 1)]).toEqual([gap, true, true]);
    } finally { t.restore(); }
  }
});

test("the Trajectory closed alone lands the Chat within 1 px of its width from before: the Chat's weight counts the closed divider's room Herdr gives back (its default 8 px)", async () => {
  for (const gap of [8]) {
    const t = await threeRow(722, { gap });
    try {
      t.run(1000);
      await t.openTraj();
      t.run(4000);
      const from = log.length;
      t.close("p4");
      t.run(4000);
      // The close's weight, then the one that counts the divider's room: no correction after.
      const asks = log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p2" && a.weight != null).length;
      expect([gap, Math.abs(t.row.widths().p2 - 722) <= 1, asks]).toEqual([gap, true, 2]);
    } finally { t.restore(); }
  }
});

test("a close's fix asks again unless every pane left is within 1 px of its target", async () => {
  for (const gap of [8, 12, 16, 20, 24]) {
    for (const closed of ["p4", "p3"]) {
      const t = await threeOpen("traj", 722, { gap });
      try {
        const was = t.row.widths();
        t.close(closed);
        if (closed === "p3") t.inst.p2.x.autoPinned?.(t.cx);
        t.run(4000);
        const now = t.row.widths();
        const other = closed === "p4" ? "p3" : "p4";
        expect([gap, closed, Math.abs(now.p2 - 722) <= 1, Math.abs(now[other] - was[other]) <= 1]).toEqual([gap, closed, true, true]);
      } finally { t.restore(); }
    }
  }
}, 30000);

test("a close's fix that lands a pane 2 px off asks once more", async () => {
  // No divider gap, so the close's own weights land each pane at its target but for the bias.
  const t = await threeOpen("traj", 722, { gap: 0 });
  try {
    t.row.bias = { p2: 2 };
    const from = log.length;
    t.close("p3");
    t.inst.p2.x.autoPinned?.(t.cx);
    t.run(4000);
    // The close's weight, then the fix's for the 2 px it left.
    const asks = log.slice(from).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p2" && a.weight != null).length;
    expect([asks, Math.abs(t.row.widths().p2 - 724) <= 1]).toEqual([2, true]);
    expect(t.v.rowFallN ?? 0).toBe(0);
  } finally { t.restore(); }
});

// Ten cycles do not add up: the Chat ends each within 2 px of where the first left it, and the
// first within 2 px of its width before the side panes (722).
test("the column closed with the Trajectory open, after the Trajectory closed and opened again beside it: the Chat keeps its width beside the Trajectory, since what it gave the column's opening came back on the first close", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj(); t.run(4000);
    await t.openCol(); t.run(4000);
    // The column's opening took 3 px from the Chat so the terminal keeps 200 px.
    expect(t.row.widths().p2).toBe(719);
    t.close("p4"); t.run(3000);
    expect(t.row.widths().p2).toBe(722);
    await t.openTraj(); t.run(4000);
    const before = t.row.widths();
    t.close("p3"); t.inst.p2.x.autoPinned?.(t.cx); t.run(4000);
    const w = t.row.widths();
    expect([Math.abs(w.p2 - before.p2) <= 1, w.p4]).toEqual([true, before.p4]);
  } finally { t.restore(); }
}, 30000);
test("the Chat dragged 100 px with the Trajectory open: the Trajectory's close leaves the Chat at its dragged width, not its width from before the Trajectory", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj(); t.run(4000);
    t.row.drag("p2", -100); t.run(1500);
    const dragged = t.row.widths().p2;
    expect(dragged).toBeLessThan(640);
    t.close("p4"); t.run(4000);
    expect(Math.abs(t.row.widths().p2 - dragged) <= 2).toBe(true);
  } finally { t.restore(); }
}, 30000);
test("the Chat dragged 3 px with the Trajectory open drops the width a close last sent it back to: the next opening and close leave the Chat at its dragged width, not that one", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj(); t.run(4000);
    t.close("p4"); t.run(4000);
    const home = t.row.widths().p2;
    await t.openTraj(); t.run(4000);
    t.row.drag("p2", 3); t.run(1500);
    t.close("p4"); t.run(4000);
    const dragged = t.row.widths().p2;
    expect(dragged - home).toBeGreaterThanOrEqual(2);
    await t.openTraj(); t.run(4000);
    t.close("p4"); t.run(4000);
    expect([t.row.widths().p2, home]).toEqual([dragged, home]);
  } finally { t.restore(); }
}, 30000);
test("the window resized with the Trajectory open: the Trajectory's close sends the Chat its width from before the Trajectory, scaled by the window", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    const was = t.row.widths().p2;
    await t.openTraj(); t.run(4000);
    const w0 = t.row.widths();
    t.row.total = Math.round(t.row.total * 1.3); t.run(1500);
    const w1 = t.row.widths();
    const f = w1.p2 / w0.p2;
    expect(f).toBeGreaterThan(1.2);
    t.close("p4"); t.run(4000);
    expect([Math.abs(t.row.widths().p2 - Math.round(was * f)) <= 3, t.row.widths().p2, Math.round(was * f)]).toEqual([true, t.row.widths().p2, Math.round(was * f)]);
  } finally { t.restore(); }
}, 30000);
test("= in the Chat with the Trajectory open: the Trajectory's close leaves the Chat at the width the key gave it, not its width from before the Trajectory", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj(); t.run(4000);
    const w0 = t.row.widths();
    rowKey(t, "p2", "=");
    const keyed = t.row.widths().p2;
    expect(keyed).toBeLessThan(w0.p2 - 20);
    t.close("p4"); t.run(4000);
    expect([Math.abs(t.row.widths().p2 - keyed) <= 2, t.row.widths().p2, keyed]).toEqual([true, t.row.widths().p2, keyed]);
  } finally { t.restore(); }
}, 30000);
test("= in the Chat, then the window resized before the row is still: the Trajectory's close leaves the Chat at the key's width scaled by the window, not its width from before the Trajectory", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj(); t.run(4000);
    const was = t.row.widths();
    t.inst.p2.x.key(keyEv("="), t.inst.p2.c);
    t.step(100);
    t.row.total = Math.round(t.row.total * 1.2);
    t.run(3000);
    const now = t.row.widths();
    expect(t.v.rowFallN ?? 0).toBe(0);
    t.close("p4"); t.run(4000);
    const f = (now.p2 + now.p4) / (was.p2 + was.p4);
    expect([Math.abs(t.row.widths().p2 - now.p2) <= 2, t.row.widths().p2, now.p2, Math.round(722 * f)]).toEqual([true, t.row.widths().p2, now.p2, Math.round(722 * f)]);
  } finally { t.restore(); }
}, 30000);
const BAD_HERDR = "0.1.99";
// The version gate (ui.js weightHerdr) for the row: on a version older than the first checked
// one, on the known-bad list or not readable, the row with the Trajectory open never goes on
// weights. The Trajectory's split still takes its room
// by the fixed ROOM_WEIGHT (1000), as before the row: no record is in it, and it is measured.
const rowWeightAsks = () => log.filter(([k, n, a]) => k === "run" && n === "layout.resize" && (a.id === "p3" || a.id === "p4") && a.weight != null && a.weight !== 1000);
for (const [name, version] of [["a version older than the first checked one", "0.1.15"], ["a version on the known-bad list", BAD_HERDR], ["a version that cannot be read", null], ["a garbled version", "0.1.17.1"]]) {
  test(`on ${name} the row with the Trajectory open stays at px through both openings, a drag, a key and a close, and asks no weight for the Trajectory or the column`, async () => {
    await withHerdr(version, async (said) => {
      H.log = [];
      const t = await threeOpen("traj");
      try {
        const w = t.row.widths();
        expect([t.row.size.p2.px, t.row.size.p4.px, t.row.size.p3.px]).toEqual([w.p2, w.p4, w.p3]);
        t.row.drag("p4", -40); t.run(2000);
        rowKey(t, "p2", "=");
        t.close("p3"); t.inst.p2.x.autoPinned?.(t.cx); t.run(3000);
        expect(rowWeightAsks()).toEqual([]);
        expect(rowRec()?.k ?? null).toBe(null);
        expect(said.mock.calls.some((c) => String(c[0]).includes(`Herdr ${JSON.stringify(version)}`))).toBe(true);
        expect(Object.values(t.row.widths()).every((px) => px >= 150)).toBe(true);
      } finally { t.restore(); }
    });
  }, 30000);
}
test("the Herdr version changing under the row on weights puts every pane back to px where it is, counted as a fall back with the version, and the row stays at px", async () => {
  await withHerdr("0.1.17", async () => {
    const t = await threeOpen("traj");
    try {
      expect(rowRec().k).toBeGreaterThan(0);
      const was = t.row.widths();
      H.herdrVersion = BAD_HERDR;
      t.run(2000);
      const now = t.row.widths();
      expect(allPx(t, ["p2", "p4", "p3"])).toBe(true);
      expect(["p2", "p4", "p3"].every((id) => Math.abs(now[id] - was[id]) <= 1)).toBe(true);
      expect(rowRec()?.k ?? null).toBe(null);
      expect(t.v.rowFalls?.map((f) => f.why)).toEqual([`Herdr "${BAD_HERDR}" is not one whose drag keeps weight units`]);
      const from = log.length;
      rowKey(t, "p2", "=");
      t.run(3000);
      expect(log.slice(from).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.weight != null && a.id !== "p2")).toBe(false);
    } finally { t.restore(); }
  });
}, 30000);
for (const [name, after] of [
  ["a key", (t) => rowKey(t, "p2", "-")],
  ["a close", (t) => { t.close("p4"); t.run(3000); }],
  ["a window resize", (t) => { t.row.total = Math.round(t.row.total * 1.2); t.run(2000); }],
  ["y", (t) => { t.close("p4"); t.run(2000); t.inst.p2.x.key(keyEv("y"), t.cx); t.row.apply(); t.run(2000); }],
]) {
  test(`Herdr pull request 1365's drag, then ${name}, on a known-bad version: the row with the Trajectory open stays at px, no weight for the Trajectory or the column, no pane collapses`, async () => {
    await withHerdr(BAD_HERDR, async () => {
      H.log = [];
      const t = await threeOpen("traj");
      try {
        t.row.drag1365("p1", 80); t.run(1500);
        t.row.drag1365("p2", -40); t.run(1500);
        after(t);
        expect(rowWeightAsks()).toEqual([]);
        expect(rowRec()?.k ?? null).toBe(null);
        expect([Object.values(t.row.widths()).every((px) => px >= 150), t.row.widths()]).toEqual([true, t.row.widths()]);
      } finally { t.restore(); }
    });
  }, 30000);
}
const tenCycles = async (opens, closes, together = false, opts = {}) => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    if (opts.trajFirst) { await t.openTraj(); t.run(4000); }
    t.row.bias = opts.bias ?? null;
    const ends = [];
    for (let i = 0; i < 10; i++) {
      for (const o of opens) { if (o === "traj") await t.openTraj(); else await t.openCol(); t.run(opts.quick ? 300 : o === "col" && opens.length === 1 ? 5000 : 3500); }
      for (const id of closes) { t.close(id); if (id === "p3") t.inst.p2.x.autoPinned?.(t.cx); t.run(together ? 50 : 2500); }
      if (together) t.run(4000);
      ends.push(t.row.widths().p2);
    }
    return ends;
  } finally { t.restore(); }
};
for (const [name, opens, closes, together, unbiased] of [
  ["both panes, the Trajectory first, closed column first", ["traj", "col"], ["p3", "p4"]],
  ["both panes, the Trajectory first, closed Trajectory first", ["traj", "col"], ["p4", "p3"]],
  ["both panes, the column first, closed Trajectory first", ["col", "traj"], ["p4", "p3"], false, true],
  ["both panes, the column first, closed column first", ["col", "traj"], ["p3", "p4"]],
  ["the Trajectory alone", ["traj"], ["p4"]],
  ["the column alone", ["col"], ["p3"]],
  ["both panes, closed together", ["traj", "col"], ["p3", "p4"], true],
]) {
  for (const bias of unbiased ? [0] : [0, 2]) {
    test(`ten cycles of opening and closing leave the Chat where the first cycle left it, within 2 px: ${name}${bias ? ", the Chat landing 2 px wide of its weights" : ""}`, async () => {
      const ends = await tenCycles(opens, closes, together, { bias: bias ? { p2: bias } : null });
      expect([ends.every((w) => Math.abs(w - ends[0]) <= 2), Math.abs(ends[0] - 722) <= 2 + bias, ends]).toEqual([true, true, ends]);
    }, 60000);
  }
}
test("ten cycles of the column opened and closed with the Trajectory open, the Chat landing 2 px wide of its weights: the Chat settles by the third cycle and stays within 2 px", async () => {
  const ends = await tenCycles(["col"], ["p3"], false, { bias: { p2: 2 }, trajFirst: true });
  expect([ends.slice(2).every((w) => Math.abs(w - ends[2]) <= 2), Math.abs(ends[2] - 722) <= 4, ends]).toEqual([true, true, ends]);
}, 60000);
test("ten cycles of the Trajectory closed before it lands, the Chat landing 2 px wide of its weights, leave the Chat where the first left it, within 2 px", async () => {
  const ends = await tenCycles(["traj"], ["p4"], false, { bias: { p2: 2 }, quick: true });
  expect([ends.every((w) => Math.abs(w - ends[0]) <= 2), ends]).toEqual([true, ends]);
}, 60000);

test("with Herdr's divider gap given back on a close, the two panes left end at their widths: one more weight each once they are still, then the record from those", async () => {
  for (const closed of ["p4", "p3"]) {
    const t = await threeOpen("traj", 722, { gap: 8 });
    try {
      const was = t.row.widths();
      const left = closed === "p4" ? ["p2", "p3"] : ["p2", "p4"];
      const at = log.length;
      t.close(closed);
      if (closed === "p3") t.inst.p2.x.autoPinned?.(t.cx);
      t.run(3000);
      const now = t.row.widths();
      // The Chat back at 722, its width from before the pane closed opened (the column's opening
      // took 3 px from it); the other at its width.
      for (const id of left) {
        expect(Math.abs(now[id] - (id === "p2" ? 722 : was[id]))).toBeLessThanOrEqual(2);
        expect(log.slice(at).filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === id && a.weight != null).length).toBe(2);
      }
      expect(termAsked()).toBe(false);
      if (closed === "p4") {
        const pair = state.shared["threads.pinPair"].t4;
        expect([Math.abs(pair.m - now.p2) <= 2, Math.abs(pair.p - now.p3) <= 2, Math.abs(pair.k * pair.S - now.p1) <= 2]).toEqual([true, true, true]);
      } else {
        const r = rowRec();
        expect(r.ids).toEqual({ chat: "p2", traj: "p4" });
        expect([Math.abs(r.n.p2 - now.p2) <= 2, Math.abs(r.n.p4 - now.p4) <= 2, Math.abs(r.k * r.S - now.p1) <= 2]).toEqual([true, true, true]);
      }
      // A drag after it moves only its two panes.
      const w2 = t.row.widths();
      t.row.drag("p2", -40);
      t.run(1500);
      const w3 = t.row.widths();
      expect([w3.p1 - w2.p1, w3.p2 - w2.p2]).toEqual([0, -40]);
    } finally { t.restore(); }
  }
});

test("the Trajectory closed alone: the Chat takes its weight, then a weight of its own at its width beside the terminal", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    await t.openTraj();
    t.run(3000);
    expect(rowRec().k).toBeGreaterThan(0);
    const n = t.frames.length;
    t.close("p4");
    t.run(3000);
    const now = t.row.widths();
    expect(Math.abs(now.p2 - 722)).toBeLessThanOrEqual(2);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    // The row's record keeps only the terminals' weights, for the next landing's first guess.
    expect(rowRec()).toEqual({ S: expect.any(Number) });
    expect(wide(t, n, "p2", 722).frames).toBeLessThanOrEqual(1);
    // On a weight it set, with its line: the next column's opening knows the row (pinKeep).
    expect(t.v.weightNow).toBe(t.row.size.p2.weight);
    expect(t.v.weighLine.b / t.v.weighLine.a).toBeCloseTo(0.5, 2);
  } finally { t.restore(); }
});

test("a second Threads pane in the tab puts the row back to px where it is, and it stays at px", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
    t.run(4000);
    for (const id of ["p2", "p4", "p3"]) expect(t.row.size[id]).toEqual({ px: was[id] });
    expect(rowRec().k ?? null).toBe(null);
    state.panes = state.panes.filter((p) => p.pane !== "p9");
    const from = log.length;
    t.run(6000);
    expect(log.slice(from).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.weight != null)).toBe(false);
  } finally { t.restore(); }
});

test("a second Threads pane for the same terminal takes itself for the Chat: the row goes back to px at the record's widths, never at the second pane's own", async () => {
  const t = await threeOpen("traj");
  try {
    const was = t.row.widths();
    state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
    const x = new Threads();
    const c = makeCx();
    x.init(state.props, c);
    await settle(x);
    x.debug = false;
    // It finds the terminal's Threads pane (p2) as its own, at its own width under the terminal.
    expect(x.me()?.pane).toBe("p2");
    x.paneW = 184;
    x.sizeAt = t.now();
    x.poll(c);
    c.flush(0);
    t.run(2000);
    for (const id of ["p2", "p4", "p3"]) expect(t.row.size[id]).toEqual({ px: was[id] });
  } finally { t.restore(); }
});

test("w with the row on weights puts it back to px for the Trajectory's life", async () => {
  const t = await threeOpen("traj");
  try {
    const from = log.length;
    t.v.key(keyEv("w"), t.cx);
    expect(log.slice(from).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p4" && a.px != null)).toBe(true);
    t.run(4000);
    for (const id of ["p2", "p4", "p3"]) expect(t.row.size[id].px).toBeGreaterThan(0);
    expect(rowRec().k ?? null).toBe(null);
  } finally { t.restore(); }
});

test("the Trajectory's landing under a window being resized goes back to its px after three measures, the Chat held throughout", async () => {
  const t = await threeRow(722);
  try {
    t.run(1000);
    const apply = t.row.apply;
    // The window grows 40 px each time a weight of the Trajectory's lands (past the room probe).
    t.row.apply = () => {
      const from = t.row.seen;
      apply();
      if (log.slice(from, t.row.seen).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p4" && a.weight != null && a.weight !== 1000)) t.row.total += 40;
    };
    await t.openTraj();
    t.run(5000);
    t.row.apply = apply;
    expect(t.v.rowLand ?? null).toBe(null);
    expect(t.row.size.p4).toEqual({ px: 482 });
    expect(t.row.size.p2).toEqual({ px: 722 });
    expect(rowRec().k ?? null).toBe(null);
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
  } finally { t.restore(); }
});


// The Herdr version gate (ui.js weightHerdr): the pair goes on weights on every version from
// the first checked one up, except one the known-bad list names. BAD_HERDR stands for a
// later release found to break the weights: its range (up to 0.1.100, as if fixed there) is
// on the list for the length of a withHerdr.
const pairWeightAsks = () => log.filter(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p3" && a.weight != null);
const withHerdr = async (version, fn) => {
  const was = herdrVersion;
  const said = spyOn(console, "log");
  H.herdrVersion = version;
  WEIGHT_HERDR_BAD.push([BAD_HERDR, "0.1.100"]);
  try { await fn(said); } finally { WEIGHT_HERDR_BAD.pop(); H.herdrVersion = was; said.mockRestore(); }
};
test("the version gate: a Herdr version from the first checked one up takes weights, unless the known-bad list names it", () => {
  expect(["0.1.16", "0.1.17", "0.1.18", "0.1.19", "0.1.20", "0.1.21", "0.1.100", "0.2.0", "1.0.0", "0.1.17-dev", "0.1.16+build.5"].map(weightHerdrOf)).toEqual(Array(11).fill(true));
  expect(["0.1.15", "0.1.9", "0.0.99", "0.1.16-rc.1", "v0.1.17", "0.1.17.1", "0.1", "", " 0.1.17", null, undefined, 17, {}].map(weightHerdrOf)).toEqual(Array(13).fill(false));
  expect(weightHerdrOf(BAD_HERDR)).toBe(true);
  WEIGHT_HERDR_BAD.push(BAD_HERDR);
  try { expect([BAD_HERDR, `${BAD_HERDR}+build.2`, "0.1.98", "0.1.100", `${BAD_HERDR}-rc.1`, "0.2.0"].map(weightHerdrOf)).toEqual([false, false, true, false, false, false]); } finally { WEIGHT_HERDR_BAD.pop(); }
});
// "0.1.21" and "0.2.0" are version strings no checked Herdr has, and the harness drags as
// 0.1.16 to 0.1.20 do whatever the string: those cases show the gate alone.
for (const version of ["0.1.16", "0.1.21", "0.2.0"]) test(`given the Herdr version string ${version} the Pinned pair goes on weights`, async () => {
  await withHerdr(version, async () => {
    const t = await pairPanes();
    try {
      t.run(4000);
      expect([t.row.size.p2.weight > 0, t.row.size.p3.weight > 0, state.shared["threads.pinPair"]?.t4?.k > 0]).toEqual([true, true, true]);
    } finally { t.restore(); }
  });
});
for (const [name, version] of [["a version older than the first checked one", "0.1.15"], ["a version on the known-bad list", BAD_HERDR], ["a version that cannot be read", null], ["a garbled version", "v0.1.17-dev"]]) {
  test(`on ${name} the Pinned pair stays at px through an opening, a drag, a key and a close, says so once in the debug log, and asks no weight for the column`, async () => {
    await withHerdr(version, async (said) => {
      const t = await pairPanes();
      try {
        t.run(4000);
        expect([t.row.size.p2.px, t.row.size.p3.px, t.row.widths().p2]).toEqual([722, 380, 722]);
        t.row.drag("p2", -60);
        t.run(2000);
        t.w.key(keyEv("="), t.cxw);
        t.run(2000);
        expect([t.row.size.p2.px > 0, t.row.size.p3.px > 0]).toEqual([true, true]);
        expect(pairWeightAsks()).toEqual([]);
        expect(state.shared["threads.pinPair"]?.t4?.k ?? null).toBe(null);
        const lines = said.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("stay at px"));
        expect(lines.length).toBeGreaterThan(0);
        expect(new Set(lines).size).toBe(1);
        expect(lines[0]).toContain(JSON.stringify(version === null ? null : version));
        t.row.close("p3");
        state.panes = state.panes.filter((p) => p.pane !== "p3");
        t.w = null;
        t.run(3000);
        expect(pairWeightAsks()).toEqual([]);
        expect(t.row.widths().p2).toBeGreaterThan(600);
      } finally { t.restore(); }
    });
  });
}
test("the Herdr version changing under a pair on weights puts it back to px where it is, and it stays there", async () => {
  await withHerdr("0.1.17", async (said) => {
    const t = await pairPanes();
    try {
      t.run(4000);
      expect(state.shared["threads.pinPair"]?.t4?.k).toBeGreaterThan(0);
      const was = t.row.widths();
      H.herdrVersion = BAD_HERDR;
      t.run(3000);
      const now = t.row.widths();
      expect([t.row.size.p2.px, t.row.size.p3.px]).toEqual([now.p2, now.p3]);
      expect([Math.abs(now.p2 - was.p2) <= 1, Math.abs(now.p3 - was.p3) <= 1]).toEqual([true, true]);
      expect(state.shared["threads.pinPair"]?.t4?.k ?? null).toBe(null);
      const from = log.length;
      t.run(4000);
      expect(log.slice(from).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.weight != null)).toBe(false);
      expect(said.mock.calls.some((c) => String(c[0]).includes(`Herdr "${BAD_HERDR}"`))).toBe(true);
    } finally { t.restore(); }
  });
});
// Herdr pull request 1365's drag (row.drag1365) on a version the known-bad list names: no weight
// is sent for the column, from a record or otherwise, and no pane collapses.
const no1365Collapse = (t) => Object.values(t.row.widths()).every((px) => px >= 150);
for (const [name, after] of [
  ["a key", (t) => { t.w.key(keyEv("-"), t.cxw); t.run(2000); }],
  ["a close", (t) => { t.row.close("p3"); state.panes = state.panes.filter((p) => p.pane !== "p3"); t.w = null; t.run(3000); }],
  ["a window resize", (t) => { t.row.total = Math.round(t.row.total * 1.2); t.run(2000); }],
  ["y", (t) => { t.v.openTraj(); t.row.apply(); t.run(2000); }],
]) {
  test(`Herdr pull request 1365's drag, then ${name}, on a known-bad version: the pair stays at px, no weight for the column, no pane collapses`, async () => {
    await withHerdr(BAD_HERDR, async () => {
      const t = await pairPanes();
      try {
        t.run(4000);
        t.row.drag1365("p1", 80);
        t.run(1500);
        t.row.drag1365("p2", -40);
        t.run(1500);
        after(t);
        expect(pairWeightAsks()).toEqual([]);
        expect(state.shared["threads.pinPair"]?.t4?.k ?? null).toBe(null);
        expect([no1365Collapse(t), t.row.widths()]).toEqual([true, t.row.widths()]);
      } finally { t.restore(); }
    });
  });
}

test("the Pinned column opens at px and the pair then goes on weights that keep both widths: the Chat never moves, the terminal keeps the rest", async () => {
  const t = await pairPanes();
  try {
    const at = t.row.widths();
    expect(at).toEqual({ p1: 1806 - 722 - 380, p2: 722, p3: 380 });
    t.run(4000);
    // Every frame on the way: the Chat at 722, never half of it.
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
    // Both on weights, the terminal's weight as it was (the mod never resizes it), the widths
    // as they were.
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(t.row.size.p1).toEqual({ weight: 0.5 });
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p1")).toBe(false);
    const end = t.row.widths();
    expect(Math.abs(end.p2 - 722)).toBeLessThanOrEqual(1);
    // The probe lands within 2 px.
    expect(Math.abs(end.p3 - 380)).toBeLessThanOrEqual(2);
    expect(Math.abs(end.p1 - at.p1)).toBeLessThanOrEqual(3);
    const pair = state.shared["threads.pinPair"].t4;
    // The probe's S, from two rounded widths: a first guess for later, near the terminal's 0.5.
    expect(Math.abs(pair.S - 0.5)).toBeLessThan(0.06);
    expect(Math.abs(pair.k - 722 / t.row.size.p2.weight)).toBeLessThan(0.01);
    // The probe's widths were not taken as the owner's column width.
    expect(state.shared["threads.pinWidth"]?.px ?? 380).toBe(380);
  } finally { t.restore(); }
});

test("at zoom 1.25, with each pane hearing its width in zoomed px, the pair goes on weights that keep both widths and a divider drag moves only its two panes", async () => {
  const t = await pairPanes(722, { zoom: 1.25 });
  try {
    expect(t.v.zoom()).toBe(1.25);
    t.run(4000);
    // Each width came through the pane's own size handler, divided by the zoom.
    expect(t.heard()).toBeGreaterThan(10);
    expect(t.v.paneW).toBeCloseTo(720, 6);
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p1")).toBe(false);
    const end = t.row.widths();
    expect(Math.abs(end.p2 - 722)).toBeLessThanOrEqual(1);
    expect(Math.abs(end.p3 - 380)).toBeLessThanOrEqual(2);
    const was = t.row.widths();
    t.row.drag("p2", -100);
    t.run(1000);
    const now = t.row.widths();
    expect(now.p2).toBe(was.p2 - 100);
    expect(Math.abs(now.p3 - (was.p3 + 100))).toBeLessThanOrEqual(1);
    expect(Math.abs(now.p1 - was.p1)).toBeLessThanOrEqual(1);
    const pair = state.shared["threads.pinPair"].t4;
    expect(pair.m).toBe(now.p2);
    expect(pair.p).toBe(now.p3);
  } finally { t.restore(); }
});

test("with the pair on weights each divider moves with the pointer: only its two panes change, their sum holds, and the far panes stay", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    const check = (left, dx) => {
      const was = t.row.widths();
      t.row.drag(left, dx);
      t.run(1000);
      const now = t.row.widths();
      const i = t.row.order.indexOf(left);
      const [a, b] = [left, t.row.order[i + 1]];
      expect(now[a]).toBe(was[a] + dx);
      expect(Math.abs(now[b] - (was[b] - dx))).toBeLessThanOrEqual(1);
      for (const id of t.row.order) if (id !== a && id !== b) expect(Math.abs(now[id] - was[id])).toBeLessThanOrEqual(1);
      return now;
    };
    // The column's left edge, 100 px left and back: 722 / 380 to 622 / 480, the terminal as it was.
    let f = check("p2", -100);
    expect(f.p2).toBe(622);
    f = check("p2", 100);
    // The pane's outer left edge (the terminal|Chat divider), both ways.
    check("p1", -100);
    check("p1", 100);
    // The weights stayed current through each: k as it was, the widths as they are now.
    const pair = state.shared["threads.pinPair"].t4;
    expect(pair.m).toBe(t.row.widths().p2);
    expect(pair.p).toBe(t.row.widths().p3);
    expect(Math.abs(pair.k - t.row.widths().p2 / t.row.size.p2.weight)).toBeLessThan(0.5);
  } finally { t.restore(); }
});

test("- and = with the pair on weights move weight inside the pair with the sum held: the terminal never moves, from either pane", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    const was = t.row.widths();
    H.log = [];
    t.row.seen = 0;
    t.v.key(keyEv("="), t.cx);
    expect(log.filter(([, n]) => n === "layout.resize").map((x) => Object.keys(x[2]).sort().join())).toEqual(["id,weight", "id,weight"]);
    t.run(1000);
    let now = t.row.widths();
    expect(Math.abs(now.p3 - (was.p3 + 40))).toBeLessThanOrEqual(1);
    expect(Math.abs(now.p2 - (was.p2 - 40))).toBeLessThanOrEqual(1);
    expect(Math.abs(now.p1 - was.p1)).toBeLessThanOrEqual(1);
    // - in the column's own pane takes it back.
    H.log = [];
    t.row.seen = 0;
    t.w.key(keyEv("-"), t.cxw);
    t.run(1000);
    now = t.row.widths();
    expect(Math.abs(now.p3 - was.p3)).toBeLessThanOrEqual(1);
    expect(Math.abs(now.p2 - was.p2)).toBeLessThanOrEqual(1);
    expect(Math.abs(now.p1 - was.p1)).toBeLessThanOrEqual(1);
    expect(t.frames.slice(-10).every((f) => Math.abs(f.p1 - was.p1) <= 1)).toBe(true);
  } finally { t.restore(); }
});

test("the pair's weights follow a window resize (both scale), and two changes between measures make the pair again from px with the Chat still", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    const k0 = state.shared["threads.pinPair"].t4.k;
    // The window 10% wider: every weight pane grows by that, k with them.
    t.row.total = Math.round(1806 * 1.1);
    t.run(1000);
    const k1 = state.shared["threads.pinPair"].t4.k;
    expect(k1 / k0).toBeCloseTo(t.row.widths().p2 / 722, 2);
    // = still holds the terminal.
    const was = t.row.widths();
    t.v.key(keyEv("="), t.cx);
    t.run(1000);
    expect(Math.abs(t.row.widths().p1 - was.p1)).toBeLessThanOrEqual(1);
    // A drag of the outer edge and the window back, with no still frame between: the weights
    // cannot be told, so the pair is made again. The Chat stays where it is through it.
    t.row.drag("p1", -60);
    t.row.total = 1806;
    t.step(100);
    const m = t.row.widths().p2;
    t.run(5000);
    const after = t.frames.slice(-45);
    expect(after.every((f) => Math.abs(f.p2 - m) <= 1)).toBe(true);
    const pair = state.shared["threads.pinPair"].t4;
    expect(pair.k).toBeGreaterThan(0);
    expect(Math.abs(pair.k - t.row.widths().p2 / t.row.size.p2.weight)).toBeLessThan(0.5);
  } finally { t.restore(); }
});

// Steps until the column's pane starts the probe (its pairing set); the frames before it.
function untilProbe(t, max = 4000) {
  for (let s = 0; s < max && !t.w.pairing; s += 100) t.step(100);
  expect(Boolean(t.w.pairing)).toBe(true);
}

test("with the row known when the column opens (the Chat on its own weight), the probe's first weight lands the column at its width: no jump, and the owner's column width untouched", async () => {
  // A terminal much wider than the Chat, so a guess from the Chat's width alone is far off.
  const t = await pairPanes(722, { total: 2200, weighed: true });
  try {
    const pins = [];
    for (let s = 0; s < 4000; s += 100) { t.step(100); pins.push(state.shared["threads.pinWidth"]?.px ?? null); }
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
    // The column within 2 px of 380 in every frame, the first weight's included.
    expect(Math.max(...t.frames.map((f) => Math.abs(f.p3 - 380)))).toBeLessThanOrEqual(2);
    expect(pins.every((x) => x == null || x === 380)).toBe(true);
  } finally { t.restore(); }
  // With the Chat at px (the row not known) the first guess takes the terminal as wide as the
  // Chat: the column jumps on the first weight, and back on the next. The owner's column
  // width is not taken from the probe's widths.
  const u = await pairPanes(722, { total: 2200 });
  try {
    const pins = [];
    for (let s = 0; s < 4000; s += 100) { u.step(100); pins.push(state.shared["threads.pinWidth"]?.px ?? null); }
    const jump = Math.max(...u.frames.map((f) => Math.abs(f.p3 - 380)));
    expect(jump).toBeGreaterThan(50);
    expect(Math.abs(u.row.widths().p3 - 380)).toBeLessThanOrEqual(2);
    expect(pins.every((x) => x == null || x === 380)).toBe(true);
  } finally { u.restore(); }
});

test("a column that cannot land exactly at its width on a weight (2 px off at best) is paired within 2 px, on the first probe", async () => {
  const t = await pairPanes(722, { total: 2200, weighed: true });
  try {
    // Opened at 380; at a weight it lands on a multiple of 6: 378 or 384.
    t.row.colStep = 6;
    t.run(4000);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(Math.abs(t.row.widths().p3 - 380)).toBeLessThanOrEqual(2);
    expect(t.w.pairTries ?? 0).toBe(0);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("the probe stops when the Chat moves under it (the column left on its trial weight for the next probe), or after three weights Herdr does not answer (the column back at its px)", async () => {
  const t = await pairPanes();
  try {
    untilProbe(t);
    // The owner drags the Chat's left edge while the probe waits.
    H.log = [];
    t.row.seen = 0;
    t.row.size.p2 = { px: 680 };
    t.step(100);
    expect(t.w.pairing).toBe(null);
    expect(log.filter(([, n, a]) => n === "layout.resize" && a.id === "p3").map((x) => x[2])).toEqual([]);
  } finally { t.restore(); }
  const u = await pairPanes();
  try {
    untilProbe(u);
    // Herdr drops the column's weights from here on (the first one landed).
    const apply = u.row.apply;
    u.row.apply = () => { for (; u.row.seen < log.length; u.row.seen++) { const [k, n, a] = log[u.row.seen]; if (k === "run" && n === "layout.resize" && a.id === "p3" && a.weight != null) continue; if (k === "run" && n === "layout.resize" && u.row.size[a.id]) u.row.size[a.id] = a.px != null ? { px: a.px } : { weight: a.weight }; } };
    let s = 0;
    for (; s < 4000 && u.w.pairing; s += 100) u.step(100);
    // Each weight with no change is a measure after 400 ms; the third ends it.
    expect(u.w.pairing).toBe(null);
    expect(s).toBeGreaterThanOrEqual(800);
    expect(log.filter(([, n, a]) => n === "layout.resize" && a.id === "p3").at(-1)[2]).toEqual({ id: "p3", px: 380 });
    expect(u.row.widths().p3).toBe(380);
    u.row.apply = apply;
  } finally { u.restore(); }
});

test("three probes the Chat moves under end with the column back at its px and no fourth probe while the column stays open", async () => {
  const t = await pairPanes();
  try {
    for (const px of [700, 680, 660]) {
      untilProbe(t);
      t.row.size.p2 = { px };
      t.step(100);
      expect(t.w.pairing).toBe(null);
    }
    t.row.apply();
    // The cap: the column at the px it had, no record of a probe, and no trial weight left.
    expect(t.w.pairTries).toBe(3);
    expect(t.row.size.p3).toEqual({ px: 380 });
    expect(state.shared["threads.pinPair"].t4.probe ?? null).toBe(null);
    // Still for a long while: no fourth probe, nothing asked of either pane.
    H.log = [];
    t.row.seen = 0;
    t.run(6000);
    expect(t.w.pairing).toBe(null);
    expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
    expect(t.row.size.p3).toEqual({ px: 380 });
    expect(t.row.size.p2).toEqual({ px: 660 });
  } finally { t.restore(); }
});

test("three probes whose final check finds the column moved end with both back at px and no fourth probe", async () => {
  const t = await pairPanes();
  try {
    // Each time the Chat's weight lands, something other than the mod moves 10 px of weight
    // from the column to the terminal, the Chat's width held: the column misses its width.
    const apply = t.row.apply;
    t.row.apply = () => {
      const from = t.row.seen;
      apply();
      const chatWeight = log.slice(from, t.row.seen).some(([k, n, a]) => k === "run" && n === "layout.resize" && a.id === "p2" && a.weight != null);
      if (!chatWeight || t.row.size.p3.weight == null) return;
      const k = t.row.widths().p2 / t.row.size.p2.weight;
      t.row.size.p3 = { weight: t.row.size.p3.weight - 10 / k };
      t.row.size.p1 = { weight: t.row.size.p1.weight + 10 / k };
    };
    for (let s = 0; s < 20000 && (t.w.pairTries ?? 0) < 3; s += 100) t.step(100);
    expect(t.w.pairTries).toBe(3);
    t.run(3000);
    t.row.apply = apply;
    t.row.apply();
    // The cap: the column at the px it had before the first probe, the Chat at px where it is.
    expect(t.w.pairing).toBe(null);
    expect(state.shared["threads.pinPair"].t4.k ?? null).toBe(null);
    expect(state.shared["threads.pinPair"].t4.probe ?? null).toBe(null);
    expect(t.row.size.p3).toEqual({ px: 380 });
    expect(t.row.size.p2.px).toBeGreaterThan(0);
    H.log = [];
    t.row.seen = 0;
    t.run(6000);
    expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
  } finally { t.restore(); }
});

test("the column's probe writes the owner's width hold and the pair's record after the drawing pass, never inside it", async () => {
  const t = await pairPanes();
  try {
    const keys = ["threads.pinWidth", "threads.pinPair"];
    const inDraw = [];
    const render = t.w.render.bind(t.w);
    t.w.render = (cx) => {
      const before = keys.map((k) => JSON.stringify(state.shared[k] ?? null));
      const out = render(cx);
      keys.forEach((k, i) => { if (JSON.stringify(state.shared[k] ?? null) !== before[i]) inDraw.push(k); });
      return out;
    };
    // The probe from start to the pair, then three probes the Chat moves under (the cap).
    t.run(4000);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
    expect(state.shared["threads.pinWidth"].hold).toBeGreaterThan(0);
    const u = await pairPanes();
    try {
      const r2 = u.w.render.bind(u.w);
      u.w.render = (cx) => {
        const before = keys.map((k) => JSON.stringify(state.shared[k] ?? null));
        const out = r2(cx);
        keys.forEach((k, i) => { if (JSON.stringify(state.shared[k] ?? null) !== before[i]) inDraw.push(k); });
        return out;
      };
      for (const px of [700, 680, 660]) {
        untilProbe(u);
        u.row.size.p2 = { px };
        u.step(100);
      }
      u.run(1000);
      expect(u.w.pairTries).toBe(3);
    } finally { u.restore(); }
    expect(inDraw).toEqual([]);
  } finally { t.restore(); }
});

test("three weights Herdr does not answer after a dropped probe put the column back at the px it had before the first and clear the kept px, so y moves it nowhere", async () => {
  const t = await pairPanes();
  try {
    // A probe dropped by the Chat moving: the column left on its trial weight, its width
    // following it.
    untilProbe(t);
    t.row.size.p2 = { px: 680 };
    t.step(100);
    expect(t.w.pairing).toBe(null);
    t.run(200);
    const drifted = t.row.widths().p3;
    expect(drifted).not.toBe(380);
    // The next probe: Herdr drops the column's weights from here on.
    untilProbe(t);
    const apply = t.row.apply;
    t.row.apply = () => { for (; t.row.seen < log.length; t.row.seen++) { const [k, n, a] = log[t.row.seen]; if (k === "run" && n === "layout.resize" && a.id === "p3" && a.weight != null) continue; if (k === "run" && n === "layout.resize" && t.row.size[a.id]) t.row.size[a.id] = a.px != null ? { px: a.px } : { weight: a.weight }; } };
    for (let s = 0; s < 4000 && t.w.pairing; s += 100) t.step(100);
    t.row.apply = apply;
    t.row.apply();
    expect(t.w.pairing).toBe(null);
    expect(t.row.size.p3).toEqual({ px: 380 });
    expect(state.shared["threads.pinPair"].t4.probe ?? null).toBe(null);
    H.log = [];
    t.row.seen = 0;
    t.v.openTraj();
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p3")).toBe(false);
  } finally { t.restore(); }
});

test("a probe's record write from a column pane that closes in the same tick is dropped, so no kept px is left for the next column", async () => {
  const t = await pairPanes();
  try {
    untilProbe(t);
    // The column's write pending after the drawing pass; in the same tick the column closes
    // and the Chat's close deletes the record.
    const due = [];
    t.w.pairPatch((r) => ({ ...r, probe: 999 }), { timer: { after: (_ms, fn) => due.push(fn) } });
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    delete state.shared["threads.pinPair"].t4;
    for (const fn of due) fn(t.cxw);
    expect(state.shared["threads.pinPair"].t4 ?? null).toBe(null);
    // With the pane there, the same write lands.
    state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
    t.w.pairPatch((r) => ({ ...r, probe: 999 }), { timer: { after: (_ms, fn) => fn() } });
    expect(state.shared["threads.pinPair"].t4.probe).toBe(999);
  } finally { t.restore(); }
});

test("the probe waits for the row to be still: while the Chat's edge is being dragged no weight is asked, then one probe", async () => {
  const t = await pairPanes();
  try {
    H.log = [];
    t.row.seen = 0;
    // A drag of the terminal|Chat edge, 10 px every 200 ms for 4 s.
    for (let s = 0; s < 4000; s += 200) { t.row.drag("p1", -10); t.step(100); t.step(100); }
    expect(log.some(([, n, a]) => n === "layout.resize" && a.weight != null)).toBe(false);
    t.run(4000);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("w with the pair on weights puts both back to px and drops the pair at once; the pair is made again once still", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
    t.v.fitToReading(t.cx);
    expect(state.shared["threads.pinPair"].t4.k).toBeUndefined();
    t.run(6000);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("a drag of the pane's outer edge keeps the terminals' weight up to date with the pair", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    for (const dx of [-100, 60]) {
      t.row.drag("p1", dx);
      t.run(1000);
      expect(Math.abs(state.shared["threads.pinPair"].t4.S - t.row.size.p1.weight)).toBeLessThan(0.04);
    }
  } finally { t.restore(); }
});

test("the column closing with the pair on weights: the Chat goes back to its width in one weight when the terminals' weights are known, within the probe's error and then exact when they were measured", async () => {
  for (const [exact, early] of [[true, false], [false, false], [true, true]]) {
    const t = await pairPanes();
    try {
      t.run(4000);
      const m = t.row.widths().p2;
      const pair = state.shared["threads.pinPair"].t4;
      // The probe measured the terminal's weight from two widths in whole px: near 0.5, not
      // on it. Exact, as from a known row, the one weight lands the Chat.
      expect(Math.abs(pair.S - 0.5)).toBeLessThan(0.05);
      if (exact) state.shared["threads.pinPair"] = { t4: { ...pair, S: t.row.size.p1.weight } };
      // Herdr closes the column: its room goes to the weights left, the Chat's among them.
      // early: the pane list shows it gone a frame before the Chat hears its new width (as on
      // the rig), so the Chat's first frame after it is at its old width.
      state.panes = state.panes.filter((p) => p.pane !== "p3");
      H.log = [];
      t.row.seen = 0;
      if (early) {
        t.w = null;
        t.step(16);
        expect(log.filter(([, n2]) => n2 === "layout.resize")).toEqual([]);
      }
      t.row.close("p3");
      t.w = null;
      const n = t.frames.length;
      t.run(1500);
      const asks = log.filter(([, n2, a]) => n2 === "layout.resize" && a.id === "p2").map((x) => Object.keys(x[2]).sort().join());
      // Herdr draws the Chat wide until the ask lands, between these frames; each frame here
      // is after it.
      const off = t.frames.slice(n).filter((f) => Math.abs(f.p2 - m) > 1);
      if (exact) {
        expect(asks).toEqual(["id,weight"]);
        expect(off.length).toBe(0);
      } else {
        // Within 2% in the first frame, then one more weight from that measure, and exact.
        expect(asks).toEqual(["id,weight", "id,weight"]);
        expect(off.length).toBeLessThanOrEqual(1);
        for (const f of off) expect(Math.abs(f.p2 - m)).toBeLessThanOrEqual(0.02 * m);
      }
      expect(t.row.size.p2.weight).toBeGreaterThan(0);
      expect(Math.abs(t.row.widths().p2 - m)).toBeLessThanOrEqual(1);
      expect(t.frames.slice(-5).every((f) => Math.abs(f.p2 - m) <= 1)).toBe(true);
      expect(state.shared["threads.pinPair"]?.t4).toBeUndefined();
    } finally { t.restore(); }
  }
  // The column's room to the terminal (a column moved left of the Chat): the Chat keeps its
  // width on its weight, and nothing is asked.
  const t = await pairPanes();
  try {
    t.run(4000);
    const m = t.row.widths().p2;
    const wp = t.row.size.p3.weight;
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    t.row.order = t.row.order.filter((id) => id !== "p3");
    delete t.row.size.p3;
    t.row.size.p1 = { weight: t.row.size.p1.weight + wp };
    t.w = null;
    H.log = [];
    t.row.seen = 0;
    t.run(1500);
    expect(log.filter(([, n2]) => n2 === "layout.resize")).toEqual([]);
    expect(t.frames.slice(-15).every((f) => Math.abs(f.p2 - m) <= 1)).toBe(true);
    expect(t.v.pairCloseDue ?? null).toBe(null);
  } finally { t.restore(); }
});

test("the Trajectory opened with the column open puts the pair back to px, where it stays while the Trajectory's pane never measures at its fitted width; closed, the pair goes back on weights", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    const was = t.row.widths();
    H.log = [];
    t.row.seen = 0;
    t.v.openTraj();
    const resized = log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);
    expect(resized).toEqual(expect.arrayContaining([{ id: "p3", px: was.p3 }, { id: "p2", px: was.p2 }]));
    expect(log.some(([, n]) => n === "pane.split")).toBe(true);
    t.row.apply();
    expect(t.row.size.p2).toEqual({ px: was.p2 });
    expect(t.row.size.p3).toEqual({ px: was.p3 });
    // The Trajectory's pane is there but its fit is not run and it never measures, so the row
    // has nothing to land (the three-pane tests run the fit): no pair while it is open.
    t.v.splitAsk = null;
    state.panes.push({ pane: "p4", tab: "A", terminal: null, mod: "agent-threads" });
    state.shared["threads.trajByTerminal"] = { t4: { pane: "p4" } };
    t.run(8000);
    expect(t.row.size.p2.px).toBe(was.p2);
    expect(t.row.size.p3.px).toBe(was.p3);
    // It closes: once both are still, the pair is made again, the Chat not moving.
    state.panes = state.panes.filter((p) => p.pane !== "p4");
    delete state.shared["threads.trajByTerminal"].t4;
    const n = t.frames.length;
    // Not for 1.5 s: the Trajectory's close gives the Chat its width back first.
    H.log = [];
    t.row.seen = 0;
    t.run(1400);
    expect(log.some(([, n2, a]) => n2 === "layout.resize" && a.weight != null)).toBe(false);
    t.run(3600);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    // The Chat within 1 px (the Chat's weight comes from the column's width in whole px).
    expect(t.frames.slice(n).every((f) => Math.abs(f.p2 - was.p2) <= 1)).toBe(true);
    // The pair made again from the row as the last pair had it: the column's first weight
    // lands it within 2 px, no jump.
    expect(Math.max(...t.frames.slice(n).map((f) => Math.abs(f.p3 - was.p3)))).toBeLessThanOrEqual(2);
  } finally { t.restore(); }
});

test("y pressed while the column is on a probe's trial weight, or left on one by a dropped probe, puts the column back at its px for the Trajectory", async () => {
  // Mid-probe: the column on its first trial weight, no pair yet.
  const t = await pairPanes();
  try {
    untilProbe(t);
    t.row.apply();
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(state.shared["threads.pinPair"].t4.k ?? null).toBe(null);
    H.log = [];
    t.row.seen = 0;
    t.v.openTraj();
    t.row.apply();
    expect(t.row.size.p3).toEqual({ px: 380 });
    expect(t.row.size.p2.px).toBeGreaterThan(0);
    // The record no longer keeps the probe's px: the pair is held, made again after.
    expect(state.shared["threads.pinPair"].t4.probe ?? null).toBe(null);
  } finally { t.restore(); }
  // A probe dropped because the Chat moved leaves the column on its trial weight: y still
  // puts it back at the px it had.
  const u = await pairPanes();
  try {
    untilProbe(u);
    u.row.size.p2 = { px: 680 };
    u.step(100);
    expect(u.w.pairing).toBe(null);
    u.row.apply();
    expect(u.row.size.p3.weight).toBeGreaterThan(0);
    H.log = [];
    u.row.seen = 0;
    u.v.openTraj();
    u.row.apply();
    expect(u.row.size.p3).toEqual({ px: 380 });
  } finally { u.restore(); }
  // - and = at px after a dropped probe: the kept px no longer holds, so y sends the column
  // nothing of the probe's.
  const x = await pairPanes();
  try {
    untilProbe(x);
    x.row.size.p2 = { px: 680 };
    x.step(100);
    x.v.key(keyEv("="), x.cx);
    x.row.apply();
    expect(state.shared["threads.pinPair"].t4.probe ?? null).toBe(null);
    H.log = [];
    x.row.seen = 0;
    x.v.openTraj();
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p3")).toBe(false);
  } finally { x.restore(); }
});

test("the pair's arithmetic: what moved, the Chat alone, and the column's keep", async () => {
  const { pairEvent, pairAlone, pinFit } = await import("../mods/agent-threads/ui.js");
  // What moved.
  const was = { m: 722, p: 380 };
  expect(pairEvent(was, { m: 723, p: 379 })).toBe("same");
  expect(pairEvent(was, { m: 822, p: 380 })).toBe("chat");
  expect(pairEvent(was, { m: 622, p: 480 })).toBe("divider");
  expect(pairEvent(was, { m: 794, p: 418 })).toBe("scale");
  expect(pairEvent(was, { m: 800, p: 330 })).toBe("stale");
  // The column closed: the Chat's weight keeps 722 beside the terminal (S 1, k 704): the
  // terminal and the column's old room are 704 + 380.
  expect(pairAlone({ k: 704, m: 722, p: 380, S: 1 })).toBeCloseTo(722 / 1084, 4);
  expect(pairAlone({ k: 704, m: 722, p: 380, S: 0 })).toBe(null);
  expect(pairAlone({ k: 0, m: 722, p: 380, S: 1 })).toBe(null);
  // The column's keep, as the Trajectory's fit: the terminals give down to keep, then the
  // Chat down to 240, then the column down to 240; past that, none.
  expect(pinFit(722, 380, 800, 200)).toEqual({ chat: 722, col: 380 });
  expect(pinFit(722, 380, 500, 200)).toEqual({ chat: 642, col: 380 });
  expect(pinFit(300, 380, 400, 200)).toEqual({ chat: 240, col: 260 });
  expect(pinFit(250, 380, 300, 200)).toBe(null);
  // The Trajectory would take 210 here; the column's floor is 240.
  expect(pinFit(250, 380, 400, 200)).toBe(null);
});

test("the column's opening keeps the terminal's 200 px when the row's room is known: narrower, the Chat giving, or Pinned in the pane", async () => {
  const { v, cx } = await pinPane("--extra", "6");
  v.debug = false;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.paneW = 720;
  v.width = 720;
  // On a weight of 1 beside a terminal at 1 (the weight line), so the weights share twice
  // the pane: the terminal has 722.
  v.weightNow = 1;
  v.weighLine = { a: 1 / 1444, b: 1 / 1444 };
  // With the room the weights share (R) and the terminals' weights (S) for the pair.
  expect(v.pinKeep(v.me(), 380)).toEqual({ chat: null, col: 380, R: 1444, S: 1 });
  // The terminal at 522: 380 of it would leave 142, so the Chat gives 58.
  v.weighLine = { a: 1 / 1244, b: 0.7230 / 1244 };
  const fit = v.pinKeep(v.me(), 380);
  expect(fit.col).toBe(380);
  expect(fit.chat).toBeLessThan(722);
  H.log = [];
  v.key(keyEv("v"), cx);
  // Its whole width through the split; it gives the 58 once the column's first width says that
  // the terminal is still beside it.
  const sizes = () => log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);
  expect(sizes()).toEqual([{ id: "p2", px: 722 }]);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 170 };
  v.settleSplit(cx);
  expect(sizes().slice(1)).toEqual([{ id: "p2", px: fit.chat }, { id: "p3", px: 380 }]);
  state.panes = state.panes.filter((x) => x.pane !== "p3");
  // A Chat as wide as the Chat gives always fits (down to 240 and the column to 240 beside
  // it). At 480 with the terminal at 48 px it does not: Pinned shows in the pane, and says
  // why.
  v.splitAsk = null;
  v.paneW = 480;
  v.width = 480;
  v.weightNow = 1;
  v.weighLine = { a: 1 / 530, b: 0.1 / 530 };
  H.log = [];
  v.key(keyEv("v"), cx);
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  expect(v.view).toBe("pinned");
  expect(v.toast?.text).toBe("Pinned shows here: the row has no room for the Pinned column");
  // No line, but the last pair's S: the room from it.
  v.splitAsk = null;
  v.paneW = 720;
  v.width = 720;
  v.weightNow = 1;
  v.weighLine = null;
  state.shared["threads.pinPair"] = { t4: { S: 1 } };
  expect(v.pinKeep(v.me(), 380)).toEqual({ chat: null, col: 380, R: 1444, S: 1 });
  // Nothing known about the row: the column as asked, as before.
  delete state.shared["threads.pinPair"];
  expect(v.pinKeep(v.me(), 380)).toEqual({ chat: null, col: 380 });
});

test("with no terminal in the row the pair goes on weights in the ratio of their widths: one ask to each pane, the Chat at its width", async () => {
  const t = await pairPanes();
  try {
    // The terminal gone from the tab and the row: the Chat and the column share it all.
    state.panes = state.panes.filter((p) => p.pane !== "p1");
    t.row.order = t.row.order.filter((id) => id !== "p1");
    delete t.row.size.p1;
    t.row.total = 722 + 380;
    H.log = [];
    t.row.seen = 0;
    untilProbe(t);
    const asks = log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);
    expect(asks).toEqual([{ id: "p2", weight: 722 }, { id: "p3", weight: 380 }]);
    t.run(3000);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
    expect(t.row.widths()).toEqual({ p2: 722, p3: 380 });
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
  } finally { t.restore(); }
});

test("with a second terminal in the tab the pair is made from two measures of the column, the Chat still at its width", async () => {
  const t = await pairPanes();
  try {
    // Before the pair: another terminal in the row, so the terminals' weights are not known.
    state.panes.push({ pane: "p0", tab: "A", terminal: null });
    t.row.order.unshift("p0");
    t.row.size.p0 = { weight: 0.3 };
    t.row.total += 400;
    t.run(5000);
    expect(t.frames.every((f) => f.p2 === 722)).toBe(true);
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    expect(t.row.size.p0).toEqual({ weight: 0.3 });
    const end = t.row.widths();
    expect(Math.abs(end.p2 - 722)).toBeLessThanOrEqual(2);
    expect(Math.abs(end.p3 - 380)).toBeLessThanOrEqual(2);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("with the pair on weights, a drag that takes the Chat across 704 px and a window resize that scales it across re-wrap once each, after the 1.2 s pause", async () => {
  const t = await pairPanes();
  try {
    t.run(4000);
    t.v.rewrapMs = 151;
    expect(t.v.chars()).toBe(90);
    // The divider dragged 48 px left in 8 px moves, a frame apart: 722 to 674.
    const widths = [];
    const track = () => { if (widths.at(-1) !== t.v.width) widths.push(t.v.width); };
    track();
    for (let i = 0; i < 6; i++) {
      t.row.drag("p2", -8);
      t.step(50);
      track();
      expect(t.v.chars()).toBe(90);
    }
    expect(t.row.widths().p2).toBe(674);
    t.run(1100, 100);
    track();
    expect(t.v.chars()).toBe(90);
    t.run(400, 100);
    track();
    expect(t.v.chars()).toBe(70);
    expect(widths.length).toBe(2);
    // The column's sum held and the terminal still.
    const f = t.row.widths();
    expect(Math.abs(pairSum(f) - (722 + 380))).toBeLessThanOrEqual(2);
    // The window 8% wider: the Chat back past 704 by the weights alone, then one re-wrap
    // (the re-wrap just done was quick here; one that took long holds again).
    t.v.rewrapMs = 151;
    t.row.total = Math.round(1806 * 1.08);
    t.step(100);
    expect(t.row.widths().p2).toBeGreaterThanOrEqual(704);
    expect(t.v.chars()).toBe(70);
    widths.length = 0;
    track();
    t.run(1500, 100);
    track();
    expect(t.v.chars()).toBe(90);
    expect(widths.length).toBe(2);
    expect(state.shared["threads.pinPair"].t4.k).toBeGreaterThan(0);
  } finally { t.restore(); }
});

test("a terminal at px beside the pair is never resized: its width holds through the opening, both drags of the column's edge, and - and =", async () => {
  const t = await pairPanes();
  try {
    // The terminal at px before the pair is made: the column is then the one pane on a weight.
    t.row.size.p1 = { px: 704 };
    t.run(5000);
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p1")).toBe(false);
    expect(t.frames.every((f) => f.p1 === 704 && f.p2 === 722)).toBe(true);
    expect(t.row.size.p1).toEqual({ px: 704 });
    expect(t.row.size.p2.weight).toBeGreaterThan(0);
    expect(t.row.size.p3.weight).toBeGreaterThan(0);
    // The column landed at its width on the first weight: one measure does not tell the
    // terminals' weights, so none is kept (a close then sizes the Chat in px).
    expect(state.shared["threads.pinPair"].t4.S).toBe(null);
    for (const dx of [-100, 100]) {
      const was = t.row.widths();
      t.row.drag("p2", dx);
      t.run(1000);
      const now = t.row.widths();
      expect(now.p2).toBe(was.p2 + dx);
      expect(Math.abs(now.p3 - (was.p3 - dx))).toBeLessThanOrEqual(1);
      expect(now.p1).toBe(704);
    }
    const was = t.row.widths();
    t.v.key(keyEv("="), t.cx);
    t.run(1000);
    expect(Math.abs(t.row.widths().p3 - (was.p3 + 40))).toBeLessThanOrEqual(1);
    expect(t.row.widths().p1).toBe(704);
    // The column closed: the Chat back to its width in px, the terminal untouched. The
    // weight after it finds the Chat alone on a weight (the same width at two weights), so
    // the Chat stays at px.
    const m = t.row.widths().p2;
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    t.row.close("p3");
    t.w = null;
    t.run(3000);
    expect(Math.abs(t.row.widths().p2 - m)).toBeLessThanOrEqual(1);
    expect(t.row.size.p2).toEqual({ px: m });
    expect(t.frames.slice(-5).every((f) => Math.abs(f.p2 - m) <= 1)).toBe(true);
    expect(t.row.widths().p1).toBe(704);
    expect(log.some(([, n, a]) => n === "layout.resize" && a.id === "p1")).toBe(false);
  } finally { t.restore(); }
});
