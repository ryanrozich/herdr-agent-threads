// bun test: the Chat and the Trajectory read where Herdr has their lists scrolled (Herdr 0.1.18 and
// later: a scroll handle's offset(), viewport_size() and content_size(), ui.js scrollPos), where
// before they worked it out from their own asks, the wheel and the rows each layout draws. And a
// list at its end keeps its end when the pane gets shorter. Made-up sessions only. The lists are
// the stand-ins in render-harness.js (simList) and traj-follow.test.js (herdrList), each given the
// read: the offset after the layout, the view's height and the content's.
import { test, expect } from "bun:test";
import { apply } from "../mods/agent-threads/core/turns.js";
import * as ledger from "../mods/agent-threads/ledger.js";
import * as ui from "../mods/agent-threads/ui.js";
import { frame, H, openAt, probeFrame, scripted, settleList, setup, simList, stillAt } from "./render-harness.js";

setup();

const { LEDGER_ROW } = ledger;

// ---- the read ----

test("scrollPos reads a handle's offset, view and content, and whether the list is at its end", () => {
  expect(typeof ui.scrollPos).toBe("function");
  const scrollPos = ui.scrollPos;
  const at = (y, h, c) => ({ offset: () => ({ x: 0, y }), viewport_size: () => ({ width: 300, height: h }), content_size: () => ({ width: 300, height: c }) });
  expect(scrollPos(at(120, 600, 2000))).toEqual({ off: 120, view: 600, content: 2000, end: false });
  expect(scrollPos(at(1400, 600, 2000))).toEqual({ off: 1400, view: 600, content: 2000, end: true });
  // Within the 1 px Herdr's own check allows.
  expect(scrollPos(at(1399.2, 600, 2000)).end).toBe(true);
  expect(scrollPos(at(1398.5, 600, 2000)).end).toBe(false);
  // A list that fits its view is at its end.
  expect(scrollPos(at(0, 600, 600)).end).toBe(true);
});

test("scrollPos is null on a Herdr with no read, before the first layout, and on a read that throws or gives no numbers", () => {
  expect(typeof ui.scrollPos).toBe("function");
  const scrollPos = ui.scrollPos;
  expect(scrollPos(null)).toBe(null);
  expect(scrollPos({ scroll_to_bottom() {}, scroll_to_item() {} })).toBe(null);
  expect(scrollPos({ offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 0, height: 0 }), content_size: () => ({ width: 0, height: 0 }) })).toBe(null);
  expect(scrollPos({ offset: () => { throw new Error("released"); }, viewport_size: () => ({ height: 1 }), content_size: () => ({ height: 1 }) })).toBe(null);
  expect(scrollPos({ offset: () => ({}), viewport_size: () => ({ height: 600 }), content_size: () => ({ height: 900 }) })).toBe(null);
});

// ---- the Chat ----

async function wrapSession(n) {
  const words = "the cart total rounds per line so the order is off by a cent when a coupon applies to a split shipment".split(" ");
  const say = (i, k) => Array.from({ length: k }, (_, j) => words[(i * 7 + j * 3) % words.length]).join(" ");
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1, 8, 0) + i * 60000).toISOString();
    ev.push({ k: "p", o: "human", t: `Prompt ${i}: ${say(i, 18 + (i % 5) * 6)}.`, ts }, { k: "t", t: `Reply ${i}: ${say(i + 3, 30 + (i % 7) * 8)}.` }, { k: "d", ts });
  }
  return scripted(ev);
}
// The Chat's list stand-in, with Herdr's read when read is set: the offset after the last layout,
// and the view's and the content's heights as Herdr has them (render-harness.js simList: sim.view
// and sim.snap make them differ from the pane's own listH and sum of row heights).
function chatList(v, read) {
  const sim = simList(v);
  if (read) {
    v.scroll.offset = () => ({ x: 0, y: sim.off });
    v.scroll.viewport_size = () => ({ width: 600, height: sim.height() });
    v.scroll.content_size = () => ({ width: 600, height: Math.max(sim.height(), sim.content()) });
  }
  // A wheel whose move in the list is not its delta: a mouse wheel's notches, which Herdr turns
  // into px its own way. The list moves first, then the pane hears of the delta.
  sim.notch = (dy, px) => {
    const room = Math.max(0, sim.content() - sim.height());
    sim.off = Math.max(0, Math.min(sim.off - px, room));
    v.listWheel({ delta: { y: dy * v.zoom() } });
  };
  // The list gets h px high as Herdr does it: the list is laid out at the new height (and its
  // offset held to it) in the frame before the pane's size callback gives it the height.
  sim.resize = (cx, h) => {
    sim.view = h;
    probeFrame(v, cx);
    chatHeight(v, cx, h);
    sim.view = null;
  };
  return sim;
}
// The Chat list's height as Herdr reports it (its body's on_size_change), in window px.
function chatHeight(v, cx, h) {
  const calls = frame(v, cx);
  const i = calls.findIndex((c) => c[0] === "id" && c[1] === "threads-body");
  calls.slice(i + 1).find((c) => c[0] === "on_size_change").at(-1)({ width: 600, height: h * v.zoom() }, cx);
}

test("with Herdr's read, a wheel that moves the list by other than its delta still leaves the row at the top, at its share, through a column step", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = chatList(v, true);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off / 2);
    // Three notches up: 30 px of delta that moved the list 157 px.
    sim.notch(30, 157);
    probeFrame(v, cx);
    expect(v.follow).toBe(false);
    expect(Math.abs(v.listOff - sim.off)).toBeLessThan(1);
    const before = sim.last();
    stillAt(v, 750);
    settleList(v, cx, sim);
    const after = sim.last();
    expect(after.key).toBe(before.key);
    expect(Math.abs(after.share - before.share)).toBeLessThan(0.15);
  } finally { H.listWindow = null; }
});

test("with Herdr's read, the end is shown only with the offset at the end, not with the last rows drawn below the bottom edge", async () => {
  const { v, cx } = await wrapSession(120);
  v.debug = false;
  v.listH = 600;
  const sim = chatList(v, true);
  try {
    openAt(v, cx, sim, 650);
    expect(v.bottomShown).toBe(true);
    // 20 px up: the list's last rows are still drawn (two past the bottom edge), off screen.
    sim.wheel(20);
    probeFrame(v, cx);
    expect(sim.last().end).toBe(true);
    expect(v.bottomShown).toBe(false);
    expect(v.follow).toBe(false);
    // Back down to the end by the wheel: following again.
    sim.wheel(-40);
    probeFrame(v, cx);
    probeFrame(v, cx);
    expect(v.bottomShown).toBe(true);
    expect(v.follow).toBe(true);
  } finally { H.listWindow = null; }
});

test("on a Herdr with no read, the end is shown with the last row drawn, as before", async () => {
  const { v, cx } = await wrapSession(120);
  v.debug = false;
  v.listH = 600;
  const sim = chatList(v, false);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(20);
    probeFrame(v, cx);
    expect(v.listPos ?? null).toBe(null);
    expect(v.bottomShown).toBe(true);
  } finally { H.listWindow = null; }
});

for (const read of [true, false]) {
  test(`following at the end, a shorter Chat keeps its end${read ? "" : " (no read)"}`, async () => {
    const { v, cx } = await wrapSession(120);
    v.debug = false;
    v.listH = 600;
    const sim = chatList(v, read);
    try {
      openAt(v, cx, sim, 650);
      chatHeight(v, cx, 300);
      expect(v.listH).toBe(300);
      settleList(v, cx, sim);
      expect(sim.last().end).toBe(true);
      expect(sim.off).toBe(Math.max(0, H.lastList.sizes.reduce((x, y) => x + y, 0) - 300));
      expect(v.follow).toBe(true);
    } finally { H.listWindow = null; }
  });
}

test("with Herdr's read, a Chat that is following goes on following when its pane gets taller", async () => {
  const { v, cx } = await wrapSession(120);
  v.debug = false;
  v.listH = 300;
  const sim = chatList(v, true);
  try {
    openAt(v, cx, sim, 650);
    const before = sim.off;
    // Herdr lays the list out 300 px taller, its offset held to the taller view, and only then
    // tells the pane the height.
    sim.resize(cx, 600);
    expect(sim.off).toBe(before - 300);
    expect(v.listH).toBe(600);
    expect(v.bottomShown).toBe(true);
    expect(v.follow).toBe(true);
    settleList(v, cx, sim);
    expect(sim.last().end).toBe(true);
    expect(v.bottomShown).toBe(true);
    expect(v.follow).toBe(true);
  } finally { H.listWindow = null; }
});

// Herdr snaps each row's height to a device px after the zoom (window.pixel_snap: halves toward
// zero), so at a fractional scale its content is not the pane's own sum of the heights it gave.
const snapAt = (scale) => (x) => { const d = x * scale; const r = Math.floor(d); return (d - r > 0.5 ? r + 1 : r) / scale; };
for (const scale of [1.5, 1.25]) {
  test(`with Herdr's read, the end is told by Herdr's content, whose rows are snapped at a scale of ${scale}`, async () => {
    const { v, cx } = await wrapSession(120);
    v.debug = false;
    v.listH = 600;
    const sim = chatList(v, true);
    sim.snap = snapAt(scale);
    try {
      openAt(v, cx, sim, 650);
      // Herdr's content and the pane's sum are well over the 1 px of the end's test apart.
      const own = H.lastList.sizes.reduce((x, y) => x + y, 0);
      expect(Math.abs(sim.content() - own)).toBeGreaterThan(2);
      expect(sim.off).toBeCloseTo(sim.content() - 600, 6);
      expect(v.bottomShown).toBe(true);
      expect(v.follow).toBe(true);
      // 20 px up is off the end, whichever way the two sums differ.
      sim.wheel(20);
      probeFrame(v, cx);
      expect(v.bottomShown).toBe(false);
      expect(v.follow).toBe(false);
      sim.wheel(-40);
      probeFrame(v, cx);
      probeFrame(v, cx);
      expect(v.bottomShown).toBe(true);
      expect(v.follow).toBe(true);
    } finally { H.listWindow = null; }
  });
}

test("scrolled up, a shorter Chat keeps the row at its top", async () => {
  const { v, cx } = await wrapSession(120);
  v.debug = false;
  v.listH = 600;
  const sim = chatList(v, true);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off / 2);
    probeFrame(v, cx);
    const before = sim.last();
    chatHeight(v, cx, 300);
    settleList(v, cx, sim);
    expect(sim.last().key).toBe(before.key);
    expect(sim.off).toBe(before.off);
  } finally { H.listWindow = null; }
});

// ---- the Trajectory ----

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}` },
  { k: "d", ts: ts(i), ms: 1000 },
];
const add = (s, from, to) => { for (let i = from; i < to; i++) for (const e of turnOf(i)) apply(s, e); };

// traj-follow.test.js's stand-in for Herdr's list (virtual_list.rs at v0.1.16 to v0.1.18), with
// scroll_to_bottom (the last row to the near edge), a view whose height can change, a drag that
// moves the list with no wheel, and, when read is set, Herdr's read of where it is.
function herdrList(v, cx, read) {
  const list = { off: 0, ask: null, rows: [], view: 20 * LEDGER_ROW, n: 0 };
  v.tscroll = { scroll_to_bottom() { list.ask = { end: true }; }, scroll_to_item(j, how) { list.ask = { j, how }; } };
  if (read) {
    v.tscroll.offset = () => ({ x: 0, y: list.off });
    v.tscroll.viewport_size = () => ({ width: 600, height: list.view });
    v.tscroll.content_size = () => ({ width: 600, height: Math.max(list.view, list.n * LEDGER_ROW) });
  }
  let calls = [];
  let kept = null;
  let made = null;
  H.listWindow = (n) => { made = { n, draw: H.lastList.draw, rows: v.ledgerShown.shown }; return null; };
  list.paint = () => {
    const { n, draw, rows } = kept;
    list.rows = rows;
    list.n = n;
    if (!n) { list.ask = null; list.off = 0; return; }
    draw({ start: 0, end: 1 });
    const at = list.ask;
    list.ask = null;
    const j = at?.end ? n - 1 : at?.j;
    if (at && j < n) {
      const top = j * LEDGER_ROW;
      if (at.how === "center") list.off = top + LEDGER_ROW / 2 - list.view / 2;
      else if (top < list.off) list.off = top;
      else if (top + LEDGER_ROW > list.off + list.view) list.off = top + LEDGER_ROW - list.view;
    }
    list.off = Math.max(0, Math.min(list.off, n * LEDGER_ROW - list.view));
    const before = (edge) => Math.min(n, Math.floor(edge / LEDGER_ROW));
    const past = before(list.off + list.view);
    draw({ start: before(list.off), end: past === n ? n : Math.min(n, past + 2) });
  };
  list.layout = () => {
    made = null;
    calls = frame(v, cx);
    if (made) { kept = made; list.paint(); }
  };
  const box = (name) => {
    const i = calls.findIndex((c) => c[0] === "id" && c[1] === "th-traj-listbox");
    return calls.slice(i + 1, i + 16).find((c) => c[0] === name)?.at(-1);
  };
  list.wheel = (px) => {
    list.off = Math.max(0, list.off + px);
    box("on_scroll_wheel")?.({ delta: { x: 0, y: -px } }, cx);
  };
  // A move of the list no handler of the pane hears of (a scrollbar's drag).
  list.drag = (px) => { list.off = Math.max(0, Math.min(list.off + px, list.n * LEDGER_ROW - list.view)); };
  // The pane's list gets h px high: Herdr lays it out at that height and reports it.
  list.resize = (h) => {
    list.view = h;
    if (kept) list.paint();
    box("on_size_change")?.({ width: 600, height: h * v.zoom() }, cx);
  };
  list.settle = () => {
    for (let k = 0; k < 600; k++) {
      list.layout();
      cx.flush(20, 1);
      if (!v.ledgerJob && !list.ask && v.ledgerMemo) { list.layout(); return; }
    }
    throw new Error("the list never settled");
  };
  list.top0 = () => list.rows[Math.floor(list.off / LEDGER_ROW)];
  list.shows = (f) => list.rows.some((r, j) => r && f(r) && j * LEDGER_ROW >= list.off && (j + 1) * LEDGER_ROW <= list.off + list.view);
  return list;
}
async function trajPane(turns, read) {
  const { v, cx, s } = await scripted([]);
  add(s, 0, turns);
  s.loaded = true;
  cx.timers = [];
  v.width = 700;
  v.paneW = 700;
  v.sel = null;
  v.enterTraj();
  v.trajPane = true;
  v.terminal = "t-traj";
  v.tsel = null;
  v.tscrollTo = null;
  v.tlistH = 20 * LEDGER_ROW;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  const list = herdrList(v, cx, read);
  list.settle();
  return { v, cx, s, list };
}
const newest = (s) => (r) => r.kind === "trh" && r.turn === s.turns[s.turns.length - 1];
const comeIn = (s) => { add(s, s.turns.length, s.turns.length + 1); s.version++; };

test("with Herdr's read, a Trajectory reader who drags the list up stays where they dragged to when a new turn comes in", async () => {
  const { v, s, list } = await trajPane(40, true);
  try {
    expect(list.shows(newest(s))).toBe(true);
    list.drag(-list.off + 12 * 4 * LEDGER_ROW);
    list.settle();
    const top = list.top0();
    const off = list.off;
    expect(v.tfollow).toBe(false);
    comeIn(s);
    list.settle();
    expect(list.shows(newest(s))).toBe(false);
    expect(list.top0()).toBe(top);
    expect(list.off).toBe(off);
  } finally { H.listWindow = null; }
}, 20000);

test("with Herdr's read, the Trajectory's own scrolls are not taken for the reader's", async () => {
  const { v, s, list } = await trajPane(40, true);
  try {
    // New turns, each followed to by the pane's own ask: the reader stays at the newest.
    for (let k = 0; k < 3; k++) {
      comeIn(s);
      list.settle();
      expect(list.shows(newest(s))).toBe(true);
      expect(v.tfollow).toBe(true);
    }
  } finally { H.listWindow = null; }
}, 20000);

for (const read of [true, false]) {
  test(`at its end, a shorter Trajectory keeps its end${read ? "" : " (no read)"}`, async () => {
    const { v, s, list } = await trajPane(40, read);
    try {
      expect(list.shows(newest(s))).toBe(true);
      const last = list.rows.length - 1;
      list.resize(9 * LEDGER_ROW);
      list.settle();
      expect(list.off).toBe(list.rows.length * LEDGER_ROW - list.view);
      expect(list.shows((r) => r === list.rows[last])).toBe(true);
      expect(v.tfollow).toBe(true);
    } finally { H.listWindow = null; }
  }, 20000);
}

test("scrolled up, a shorter Trajectory keeps the row at its top", async () => {
  const { s, list } = await trajPane(40, true);
  try {
    list.wheel(-list.off + 60 * LEDGER_ROW);
    list.settle();
    const top = list.top0();
    list.resize(9 * LEDGER_ROW);
    list.settle();
    expect(list.top0()).toBe(top);
    expect(list.off).toBe(60 * LEDGER_ROW);
    expect(list.shows(newest(s))).toBe(false);
  } finally { H.listWindow = null; }
}, 20000);

test("at its end, the detail opened under the Trajectory shows the selected row, where the end then is not", async () => {
  const { v, list } = await trajPane(40, true);
  try {
    // A row near the view's top, selected (as a key does: no move of the list).
    const at = Math.floor(list.off / LEDGER_ROW) + 1;
    const row = list.rows[at];
    v.tsel = row.key;
    list.settle();
    expect(v.tend).toBe(true);
    expect(v.tsel).toBe(row.key);
    expect(v.detailOpen()).toBe(false);
    expect(v.toggleDetail(row.key)).toBe(true);
    list.layout();
    list.resize(9 * LEDGER_ROW);
    list.settle();
    expect(list.shows((r) => r.key === row.key)).toBe(true);
    expect(list.shows((r) => r === list.rows[list.rows.length - 1])).toBe(false);
  } finally { H.listWindow = null; }
}, 20000);

test("after the detail opened under the Trajectory on an older row, a list made shorter again stays on that row", async () => {
  const { v, list } = await trajPane(40, true);
  try {
    const at = Math.floor(list.off / LEDGER_ROW) + 1;
    const row = list.rows[at];
    v.tsel = row.key;
    list.settle();
    expect(v.toggleDetail(row.key)).toBe(true);
    list.layout();
    list.resize(9 * LEDGER_ROW);
    list.settle();
    // The selected row is in view and the end is not, with no move of the reader's: the list
    // still follows the newest turn, and is not at its end.
    expect(list.shows((r) => r.key === row.key)).toBe(true);
    expect(v.tend).toBe(false);
    expect(v.tfollow).toBe(true);
    const off = list.off;
    list.resize(7 * LEDGER_ROW);
    list.settle();
    expect(list.off).toBe(off);
    expect(list.shows((r) => r.key === row.key)).toBe(true);
    expect(list.shows((r) => r === list.rows[list.rows.length - 1])).toBe(false);
  } finally { H.listWindow = null; }
}, 20000);

test("with Herdr's read, a taller Trajectory at its end is not taken for the reader's move", async () => {
  const { v, s, list } = await trajPane(40, true);
  try {
    expect(list.shows(newest(s))).toBe(true);
    const moves = v.tmoves ?? 0;
    const off = list.off;
    // Herdr holds the offset to the taller view before the pane hears of the height.
    list.resize(30 * LEDGER_ROW);
    expect(list.off).toBe(off - 10 * LEDGER_ROW);
    list.settle();
    expect(v.tmoves ?? 0).toBe(moves);
    expect(v.tfollow).toBe(true);
    expect(v.tend).toBe(true);
    comeIn(s);
    list.settle();
    expect(list.shows(newest(s))).toBe(true);
  } finally { H.listWindow = null; }
}, 20000);

test("a session the memory guard refuses leaves the Trajectory's read holding none of its rows", async () => {
  const { v, s, list } = await trajPane(40, true);
  try {
    expect(v.tposLast?.shown === list.rows).toBe(true);
    expect(v.tpos).not.toBe(null);
    v.refuseView(s);
    expect(v.tposLast ?? null).toBe(null);
    expect(v.tpos ?? null).toBe(null);
  } finally { H.listWindow = null; }
}, 20000);
