// bun test: the settings card's scroll to its keyboard ring, and what the reader does in the
// moment between the draw that works it out and the timer that does it.
// herdr() below stands in for Herdr's frames, in the order its public source (0.1.20) gives:
// the card is drawn, then laid out (a scroll asked for is done here, as little as brings its
// mark into view), then the sizes that changed are reported, all in one go, and only then do
// the timers run. A key, a wheel or a press can come between the reports and the timers
// (s.between). Every part of the rows is 28 px. The view is as tall as the card asks, or
// s.hold where that is less: a pane shorter than its measured height. What Herdr really paints
// isn't shown here. A test named "guard" passes before the change too.
import { test, expect } from "bun:test";

import { cardMarks } from "../mods/agent-threads/ui.js";
import { fixture, frame, H, handlerAfterId, keyEv, makeCx, ownOf, pane, rec, settle, setup, stubHas, theme, Threads, unsliced } from "./render-harness.js";

setup();

const PART = 28;
const key = (v, cx, k) => v.key(keyEv(k, k === "tab" ? { keystroke: "tab" } : {}), { ...cx, stop_propagation() {} });

function herdr(v, cx) {
  const s = { y: 0, rows: null, view: null, hold: Infinity, between: null };
  let shown = null;
  let sizes = {};
  const sum = (n) => 2 * n.pad + n.cols.reduce((t, c) => t + (c ? sum(c) : PART), 0) + n.gap * Math.max(0, n.keys.length - 1);
  const step = () => {
    const page = v.setPage;
    const handle = v.cardScrolls[page];
    // Another page is another element: it reports its sizes anew.
    if (shown?.page !== page) { shown = { page, done: page === "main" && !shown ? handle.asked.length : 0 }; sizes = {}; s.y = 0; }
    const marks = v.cardBody?.key === page ? cardMarks(v.cardBody.h) : [];
    H.rec = [];
    v.settingsCard(theme, cx);
    const c = rec;
    H.rec = null;
    const body = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${page}`));
    s.rows = sum(v.cardRoot);
    s.view = Math.min(s.hold, c.slice(body).find((e) => e[0] === "h")[1]);
    for (; shown.done < handle.asked.length; shown.done++) {
      const m = marks[handle.asked[shown.done] - 1];
      if (m < s.y) s.y = m;
      else if (m + 1 > s.y + s.view) s.y = m + 1 - s.view;
    }
    s.to(s.y);
    const report = (name, fn, height) => { if (sizes[name] !== height) { sizes[name] = height; fn({ width: 400, height }, cx); } };
    const sized = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1));
    for (const fn of sized) if (fn.cardPath) report(fn.cardPath, fn, PART);
    report("rows", handlerAfterId(c, `th-set-rows-${page}`, "on_size_change"), s.rows);
    report("view", sized.find((fn) => fn.name === "view"), s.view);
    const act = s.between;
    s.between = null;
    act?.(c);
    cx.flush(0);
  };
  s.to = (y) => { s.y = Math.max(0, Math.min(y, s.rows - s.view)); };
  // Enough frames for all that was asked to be done.
  s.frames = () => { for (let n = 0; n < 5; n++) step(); };
  // The reader's wheel, dy px down: the list moves and the card hears it.
  s.wheel = (c, dy) => {
    s.to(s.y + dy);
    const e = { delta: { y: -dy }, position: { x: 1, y: 1 } };
    handlerAfterId(c, `th-set-rows-${v.setPage}`, "on_scroll_wheel")(e, cx);
  };
  return s;
}
// A pointer press as Herdr hands it out: first to what asked for the presses outside it (the
// head, for a press below it; not the card, which the press is inside), then from the part
// pressed outwards. The bar keeps its press to itself.
function pressOn(c, cx, part) {
  const card = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-card");
  const own = c.slice(card).find((e) => e[0] === "on_mouse_down_out");
  if (part !== "head") for (const e of c) if (e[0] === "on_mouse_down_out" && e !== own) e.at(-1)({}, cx);
  if (part !== "bar") c.slice(card).find((e) => e[0] === "on_mouse_down").at(-1)({}, cx);
}
async function openCard({ rootH = 600, hold = Infinity, page = "main" } = {}) {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573; v.rootH = rootH;
  v.action("settings", cx);
  if (page !== "main") v.action(`settingsPage:${page}`, cx);
  const s = herdr(v, cx);
  s.hold = hold;
  return { v, cx, s };
}
const tab = ({ v, cx, s }) => { key(v, cx, "tab"); s.frames(); };
// The card with the ring one Tab short of the first control under the fold, then that Tab,
// with act(card, its calls) between the draw and the timer. would: where the list goes when
// the reader does nothing.
async function atReveal(act, how = {}) {
  const a = await openCard(how);
  a.s.frames();
  let tabs = 0;
  while (!a.s.y && tabs < 60) { tab(a); tabs++; }
  expect(a.s.y).toBeGreaterThan(0);
  const b = await openCard(how);
  b.s.frames();
  for (let i = 1; i < tabs; i++) tab(b);
  expect(b.s.y).toBe(0);
  let acted = false;
  b.s.between = (c) => { act(b, c); acted = true; };
  tab(b);
  expect(acted).toBe(true);
  return { ...b, would: a.s.y };
}

test("the reader wheels before the card has scrolled to the ring: the list stays where the wheel left it, and a scroll key goes on from there", async () => {
  const { v, cx, s, would } = await atReveal(({ s }, c) => s.wheel(c, 16));
  expect(would).not.toBe(16);
  expect(s.y).toBe(16);
  key(v, cx, "down");
  s.frames();
  // A line is 40 px, to the nearest of the marks 8 px apart.
  expect(Math.abs(s.y - 56)).toBeLessThanOrEqual(4);
});

test("End before the card has scrolled to the ring: the list goes to its end and stays there", async () => {
  const { s, would } = await atReveal(({ v, cx }) => key(v, cx, "end"));
  expect(would).toBeLessThan(s.rows - s.view);
  expect(s.y).toBe(s.rows - s.view);
});

test("a press on the card's foot before the card has scrolled to the ring: the list stays and the ring goes", async () => {
  const { v, s } = await atReveal(({ cx }, c) => {
    // Nothing in the foot takes the press for itself.
    expect(c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-set-foot")).some((e) => e[0] === "on_mouse_down")).toBe(false);
    pressOn(c, cx, "foot");
  });
  expect([s.y, v.cardRing]).toEqual([0, null]);
});

test("a press on the always-drawn bar before the card has scrolled to the ring: the list stays where the bar put it", async () => {
  stubHas.add("mode");
  const { v, s, would } = await atReveal(({ cx, s }, c) => { pressOn(c, cx, "bar"); s.to(8); });
  expect(v.cardBar).toBe(true);
  expect(would).not.toBe(8);
  expect(s.y).toBe(8);
});

test("the ring moved on to Close before the card has scrolled to it: the list stays", async () => {
  const { v, s } = await atReveal(({ v }) => v.ringTo("th-set-close"));
  expect([s.y, v.cardRing]).toEqual([0, "th-set-close"]);
});

test("the card closed and opened again before it has scrolled to the ring: it opens at the top", async () => {
  const { v, s } = await atReveal(({ v, cx }) => { key(v, cx, "escape"); v.action("settings", cx); });
  expect([v.settingsOpen, s.y]).toEqual([true, 0]);
});

for (const how of ["a press", "Enter"]) {
  test(`guard: Back by ${how} on Link rules: Settings shows ${how === "Enter" ? "the Link rules row, with the ring on it" : "from its top, with no ring"}`, async () => {
    const card = await openCard({ page: "links" });
    const { v, cx, s } = card;
    s.frames();
    v.ringTo(how === "Enter" ? "th-set-back" : "th-set-copy");
    if (how === "Enter") key(v, cx, "enter");
    else s.between = (c) => { pressOn(c, cx, "head"); ownOf(c, "th-set-back").find((e) => e[0] === "on_click").at(-1)({}, cx); };
    s.frames();
    expect(v.setPage).toBe("main");
    if (how === "a press") { expect([v.cardRing, s.y]).toEqual([null, 0]); return; }
    const [top, end] = v.cardView().ringAt;
    expect([v.cardRing, top >= s.y, end <= s.y + s.view, s.y > 0]).toEqual(["th-set-links", true, true, true]);
  });
}

test("a rule opened in a pane shorter than its measured height, where the height the card asked for needs a scroll too: the rule shows from its first line", async () => {
  const { v, cx, s } = await openCard({ rootH: 700, hold: 320, page: "links" });
  s.frames();
  // With the rule closed the rows fit, so nothing says yet that the pane is short.
  expect(s.rows).toBeLessThan(s.hold);
  v.ringTo("th-rule-add");
  s.frames();
  key(v, cx, "enter");
  s.frames();
  const [top, end] = v.ringSpan(v.cardRoot, v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit)), 0, true);
  // The rule fits the height the card asks for, not the one it gets.
  const asks = v.cardViewH.links.of;
  expect([s.view, end - top > s.view, end - top < asks, end > asks]).toEqual([320, true, true, true]);
  // From its first line, up to the 7 px between two marks.
  expect(s.y - top).toBeGreaterThanOrEqual(0);
  expect(s.y - top).toBeLessThanOrEqual(7);
  // And the card knows where the list is: a line down is a line.
  const y = s.y;
  key(v, cx, "down");
  s.frames();
  expect(Math.abs(s.y - y - 40)).toBeLessThanOrEqual(4);
});

test("the reader wheels just after the view is found shorter than the card asked for: a scroll key goes on from where the list is", async () => {
  const { v, cx, s } = await openCard({ rootH: 1200, hold: 150 });
  s.between = (c) => s.wheel(c, 104);
  s.frames();
  expect([s.view, s.y]).toEqual([150, 104]);
  key(v, cx, "down");
  s.frames();
  expect(Math.abs(s.y - 144)).toBeLessThanOrEqual(4);
});

test("guard: a view held in by a short pane, which then grows: End goes to the last row and Page Up back by the taller view", async () => {
  const { v, cx, s } = await openCard({ rootH: 600, hold: 150 });
  s.frames();
  expect(s.view).toBe(150);
  s.hold = Infinity;
  s.frames();
  expect(s.view).toBeGreaterThan(300);
  key(v, cx, "end");
  s.frames();
  const end = s.rows - s.view;
  expect(s.y).toBe(end);
  key(v, cx, "pageup");
  s.frames();
  expect(Math.abs(end - s.y - (s.view - 40))).toBeLessThanOrEqual(4);
});

test("the Trajectory pane: a ring whose control goes away is drawn on the next one without waiting for a key", async () => {
  (await pane(fixture("--extra", "3"))).v.close();
  const state = H.state;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  const v = unsliced(new Threads());
  const cx = makeCx();
  const { props } = state;
  state.props = { ...props, view: "trajectory" };
  v.init(state.props, cx);
  await settle(v);
  state.props = props;
  expect(v.trajPane).toBe(true);
  v.width = 598; v.paneW = 598; v.rootH = 900;
  v.action("settings", cx);
  v.prefs = { ...v.prefs, truncate: true };
  frame(v, cx);
  cx.flush(0);
  const steppers = v.cardStops.map((x) => x.id);
  v.prefs = { ...v.prefs, truncate: false };
  frame(v, cx);
  const gone = steppers.find((id) => !v.cardStops.some((x) => x.id === id));
  expect(gone).toBeTruthy();
  v.prefs = { ...v.prefs, truncate: true };
  v.ringTo(gone);
  frame(v, cx);
  cx.flush(0);
  // Nothing more to draw until the control goes.
  let asked = 0;
  cx.notifyHook = () => asked++;
  frame(v, cx);
  cx.flush(0);
  expect(asked).toBe(0);
  v.prefs = { ...v.prefs, truncate: false };
  frame(v, cx);
  expect(v.cardRing).not.toBe(gone);
  cx.flush(0);
  expect(asked).toBe(1);
  v.close();
});
