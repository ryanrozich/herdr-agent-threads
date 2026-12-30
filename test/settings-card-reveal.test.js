// bun test: the settings card's scroll to its keyboard ring, and what the reader does before it
// lands.
// herdr() below stands in for Herdr's frames, as its public source (0.1.20) has them. A frame:
// the scroll the last draw took is handed to the list; the card is drawn, anew only when a
// redraw was asked for (else the last drawing is used again); it is laid out, and the handed
// scroll done, as little as brings its mark, where it is drawn now, into view; the sizes that
// changed are reported; the timers run. A draw takes the last scroll asked for, so a scroll
// lands in the second draw after it was asked. A wheel or a press comes between any two of
// these with no draw before it; a key has the card drawn first when a redraw is due.
// Every part of the rows is 28 px. The view is as tall as the card asks, or s.hold where that
// is less: a pane shorter than its measured height. What Herdr really paints isn't shown here.
// A test named "guard" passes before the change too.
import { afterEach, test, expect } from "bun:test";

import { fixture, frame, H, handlerAfterId, keyEv, makeCx, ownOf, pane, rec, settle, setup, stubHas, theme, Threads, unsliced } from "./render-harness.js";

setup();
// The clock the card reads is stopped once it is open: a slow machine must not run out the
// 250 ms a scroll to the ring may take.
const realNow = Date.now;
afterEach(() => { Date.now = realNow; });

const PART = 28;

function herdr(v, cx) {
  // on: what the reader does, by when: "timer" before this frame's timers, "asked" after them,
  // "taken" after the next draw, "landed" after the one after that.
  const s = { rows: null, view: null, hold: Infinity, on: {}, c: null, asked: 0 };
  const lists = {};
  const list = () => (lists[v.setPage] ??= { y: 0, taken: null, handed: null, done: 0 });
  Object.defineProperty(s, "y", { get: () => list().y });
  for (const [page, h] of Object.entries(v.cardScrolls)) {
    lists[page] = { y: 0, taken: null, handed: null, done: h.asked.length };
    h.offset = () => ({ x: 0, y: lists[page].y });
    h.viewport_size = () => ({ width: 400, height: s.view ?? 0 });
    h.content_size = () => ({ width: 400, height: s.rows ?? 0 });
  }
  let dirty = true;
  let page = null;
  let sizes = {};
  let marks = [];
  cx.notifyHook = () => { dirty = true; };
  s.redraw = () => { dirty = true; };
  const sum = (n) => 2 * n.pad + n.cols.reduce((t, c) => t + (c ? sum(c) : PART), 0) + n.gap * Math.max(0, n.keys.length - 1);
  // The marks count in the height Herdr scrolls.
  s.to = (y) => { list().y = Math.max(0, Math.min(y, Math.max(s.rows, ...marks.map((m) => m + 1)) - s.view)); };
  const report = (name, fn, height) => { if (sizes[name] !== height) { sizes[name] = height; fn({ width: 400, height }, cx); } };
  s.draw = () => {
    if (dirty) {
      dirty = false;
      H.rec = [];
      v.settingsCard(theme, cx);
      s.c = rec;
      H.rec = null;
      marks = s.c.filter((e, i, c) => e[0] === "top" && c[i + 1]?.[0] === "left" && c[i + 2]?.[0] === "w" && c[i + 2][1] === 1 && c[i + 3]?.[0] === "h" && c[i + 3][1] === 1).map((e) => e[1]);
    }
    const c = s.c;
    // Another page is another element: it reports its sizes anew.
    if (page !== v.setPage) { page = v.setPage; sizes = {}; }
    const l = list();
    const { asked } = v.cardScrolls[page];
    if (asked.length > l.done) { l.taken = asked.at(-1) - 1; l.done = asked.length; }
    const body = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${page}`));
    s.rows = sum(v.cardRoot);
    s.view = Math.min(s.hold, c.slice(body).find((e) => e[0] === "h")[1]);
    const m = l.handed == null ? null : marks[l.handed];
    if (m != null) {
      l.handed = null;
      if (m < l.y) l.y = m;
      else if (m + 1 > l.y + s.view) l.y = m + 1 - s.view;
    }
    s.to(l.y);
    const sized = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1));
    for (const fn of sized) if (fn.cardPath) report(fn.cardPath, fn, PART);
    report("rows", handlerAfterId(c, `th-set-rows-${page}`, "on_size_change"), s.rows);
    report("view", sized.find((fn) => fn.name === "view"), s.view);
  };
  const at = (when) => { const f = s.on[when]; delete s.on[when]; f?.(); };
  s.frame = () => {
    const l = list();
    if (l.taken != null) { l.handed = l.taken; l.taken = null; }
    s.draw();
    at("timer");
    cx.flush(0);
    at("asked");
  };
  // Enough frames for all that was asked to be done.
  s.frames = () => {
    s.frame();
    s.frame();
    at("taken");
    s.frame();
    at("landed");
    for (let n = 0; n < 7; n++) s.frame();
  };
  s.key = (k) => {
    if (dirty) s.draw();
    v.key(keyEv(k, k === "tab" ? { keystroke: "tab" } : {}), { ...cx, stop_propagation() {} });
    dirty = true;
  };
  // The reader's wheel, dy px down: the card hears it, then the list moves.
  s.wheel = (dy) => {
    handlerAfterId(s.c, `th-set-rows-${v.setPage}`, "on_scroll_wheel")({ delta: { y: -dy }, position: { x: 1, y: 1 } }, cx);
    s.to(s.y + dy);
  };
  // A pointer press as Herdr hands it out: first to what asked for the presses outside it (the
  // head, for a press below it; not the card, which the press is inside), then from the part
  // pressed outwards. The bar keeps its press to itself, and moves the list (to). Any of them
  // can stop it. True when the press got to where it was going.
  s.press = (part, { button = "left", to = null } = {}) => {
    let stopped = false;
    const pcx = { ...cx, stop_propagation() { stopped = true; } };
    const card = s.c.slice(s.c.findIndex((e) => e[0] === "id" && e[1] === "th-set-card"));
    const own = card.find((e) => e[0] === "on_mouse_down_out");
    if (part !== "head") for (const e of s.c) if (!stopped && e[0] === "on_mouse_down_out" && e !== own) e.at(-1)({ button }, pcx);
    if (stopped) return false;
    if (part === "bar") { if (to != null) s.to(to); return true; }
    const down = card.find((e) => e[0] === "on_mouse_down" && e[1] === button);
    down?.at(-1)({ button }, pcx);
    return true;
  };
  return s;
}
async function openCard({ rootH = 600, hold = Infinity, page = "main", bar = true } = {}) {
  Date.now = realNow;
  if (bar) stubHas.add("mode");
  const { v, cx } = await pane(fixture("--extra", "3"));
  expect(v.cardBar).toBe(bar);
  const now = realNow();
  Date.now = () => now;
  v.width = 545; v.paneW = 573; v.rootH = rootH;
  v.action("settings", cx);
  if (page !== "main") v.action(`settingsPage:${page}`, cx);
  const s = herdr(v, cx);
  s.hold = hold;
  return { v, cx, s };
}
const tab = ({ s }) => { s.key("tab"); s.frames(); };
// The card with the ring one Tab short of the first control under the fold, then that Tab, with
// act(card) at that moment (when, as herdr's on). would: where the list goes when the reader
// does nothing.
async function atReveal(when, act, how = {}) {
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
  b.s.on[when] = () => { expect(b.s.y).toBe(when === "landed" ? a.s.y : 0); act(b); acted = true; };
  tab(b);
  expect(acted).toBe(true);
  return { ...b, would: a.s.y };
}
// A line is 40 px, to the nearest of the marks 8 px apart.
const lineDown = (s) => { const { y } = s; s.key("down"); s.frames(); expect(Math.abs(s.y - y - 40)).toBeLessThanOrEqual(4); };

const WHEN = { timer: "before the timer asks for the scroll to the ring", asked: "after the scroll to the ring is asked for", taken: "after the draw that takes the scroll to the ring" };
for (const [when, words] of Object.entries(WHEN)) {
  test(`the reader wheels ${words}: the list stays where the wheel left it, and a scroll key goes on from there`, async () => {
    const { s, would } = await atReveal(when, ({ s }) => s.wheel(16));
    expect(would).not.toBe(16);
    expect(s.y).toBe(16);
    lineDown(s);
  });
  test(`End ${words}: the list goes to its end and stays there`, async () => {
    const { s, would } = await atReveal(when, ({ s }) => s.key("end"));
    expect(would).toBeLessThan(s.rows - s.view);
    expect(s.y).toBe(s.rows - s.view);
  });
  for (const part of ["foot", "head"]) test(`a press on the card's ${part} ${words}: the list stays, the ring goes and the card stays open`, async () => {
    const { v, s } = await atReveal(when, ({ s }) => {
      // Nothing in the foot takes the press for itself.
      expect(s.c.slice(s.c.findIndex((e) => e[0] === "id" && e[1] === "th-set-foot")).some((e) => e[0] === "on_mouse_down")).toBe(false);
      expect(s.press(part)).toBe(true);
    });
    expect([s.y, v.cardRing, v.settingsOpen]).toEqual([0, null, true]);
    lineDown(s);
  });
  // The control is not in view at either place, or the scroll to it would have nothing to do.
  for (const to of [8, 480]) test(`a press on the always-drawn bar (to ${to} px) ${words}: the bar gets it, the list stays where the bar put it, and the card stays open with its ring`, async () => {
    let ring = null;
    const { v, s } = await atReveal(when, ({ v, s }) => {
      ring = v.cardRing;
      expect(s.press("bar", { to })).toBe(true);
      expect(s.y).toBe(to);
    });
    expect(ring).toBeTruthy();
    expect([s.y, v.cardRing, v.settingsOpen]).toEqual([to, ring, true]);
    const [top, end] = v.cardView().ringAt;
    expect(top >= s.y && end <= s.y + s.view).toBe(false);
  });
  test(`guard: a right or middle press on the card or its bar ${words}: the card still scrolls to the ring`, async () => {
    for (const button of ["right", "middle"]) for (const part of ["foot", "bar"]) {
      const { v, s, would } = await atReveal(when, ({ s }) => { expect(s.press(part, { button })).toBe(true); });
      expect([button, part, s.y, Boolean(v.cardRing), v.settingsOpen]).toEqual([button, part, would, true, true]);
    }
  });
}

test("the wheel goes on turning while the scroll to the ring lands: the list stays with the wheel, however far", async () => {
  const { s } = await atReveal("asked", ({ s }) => {
    s.wheel(60);
    s.on.taken = () => { s.wheel(100); s.wheel(200); };
  });
  expect(s.y).toBe(360);
  lineDown(s);
});

test("guard: a wheel after the scroll to the ring has landed goes on from the ring", async () => {
  const { s, would } = await atReveal("landed", ({ s }) => s.wheel(16));
  expect(s.y).toBe(would + 16);
  lineDown(s);
});

test("a press on the bar while a scroll to the ring still waits for its draw: the list stays", async () => {
  const { v, s } = await openCard();
  s.frames();
  v.ringTo("th-set-reset");
  s.redraw();
  expect(s.press("bar", { to: 8 })).toBe(true);
  s.frames();
  expect([s.y, v.cardRing, v.settingsOpen]).toEqual([8, "th-set-reset", true]);
  // Nothing done: it is scrolled to.
  v.ringTo("th-set-reset");
  s.redraw();
  s.frames();
  expect(s.y).toBeGreaterThan(8);
});

test("the ring moved back to a control in view, and drawn, before the timer of the scroll to the last one: the list stays", async () => {
  const { v, s } = await atReveal("timer", ({ v, s }) => { v.ringTo("th-textSize-minus"); s.redraw(); s.draw(); });
  expect([s.y, v.cardRing]).toEqual([0, "th-textSize-minus"]);
});

test("the ring moved on to Close before the card has scrolled to it: the list stays", async () => {
  const { v, s } = await atReveal("timer", ({ v, s }) => { v.ringTo("th-set-close"); s.redraw(); });
  expect([s.y, v.cardRing]).toEqual([0, "th-set-close"]);
});

for (const [how, close] of Object.entries({ Esc: ["escape"], "the search": ["filter"], "the outline": ["outline", "outline:off"] })) {
  test(`the card closed by ${how} and opened again before it has scrolled to the ring: it opens at the top`, async () => {
    const { v, s } = await atReveal("timer", ({ v, cx, s }) => {
      for (const a of close) v.action(a, cx);
      expect(v.settingsOpen).toBe(false);
      v.action("settings", cx);
      s.redraw();
    });
    expect([v.settingsOpen, s.y]).toEqual([true, 0]);
  });
}

for (const when of ["timer", "asked", "taken"]) {
  test(`another page by command ${WHEN[when]}, and back: Settings shows where it was`, async () => {
    const { v, cx, s } = await atReveal(when, ({ v, cx, s }) => { v.action("settingsPage:links", cx); s.redraw(); });
    expect(v.setPage).toBe("links");
    // The ring is taken away first: on Settings again it would be scrolled to anew.
    s.press("foot");
    v.action("settingsPage:main", cx);
    s.redraw();
    s.frames();
    expect([v.setPage, s.y]).toEqual(["main", 0]);
  });
}

for (const how of ["a press", "Enter"]) {
  test(`guard: Back by ${how} on Link rules: Settings shows ${how === "Enter" ? "the Link rules row, with the ring on it" : "from its top, with no ring"}`, async () => {
    const card = await openCard({ page: "links" });
    const { v, cx, s } = card;
    s.frames();
    v.ringTo(how === "Enter" ? "th-set-back" : "th-set-copy");
    s.redraw();
    if (how === "Enter") s.key("enter");
    else s.on.timer = () => { s.press("head"); ownOf(s.c, "th-set-back").find((e) => e[0] === "on_click").at(-1)({}, cx); };
    s.frames();
    expect(v.setPage).toBe("main");
    if (how === "a press") { expect([v.cardRing, s.y]).toEqual([null, 0]); return; }
    const [top, end] = v.cardView().ringAt;
    expect([v.cardRing, top >= s.y, end <= s.y + s.view, s.y > 0]).toEqual(["th-set-links", true, true, true]);
  });
}

test("a rule opened in a pane shorter than its measured height, where the height the card asked for needs a scroll too: the rule shows from its first line", async () => {
  const { v, s } = await openCard({ rootH: 700, hold: 320, page: "links" });
  s.frames();
  // With the rule closed the rows fit, so nothing says yet that the pane is short.
  expect(s.rows).toBeLessThan(s.hold);
  v.ringTo("th-rule-add");
  s.redraw();
  s.frames();
  s.key("enter");
  s.frames();
  const [top, end] = v.ringSpan(v.cardRoot, v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit)), 0, true);
  // The rule fits the height the card asks for, not the one it gets.
  const asks = v.cardViewH.links.of;
  expect([s.view, end - top > s.view, end - top < asks, end > asks]).toEqual([320, true, true, true]);
  // From its first line, up to the 7 px between two marks.
  expect(s.y - top).toBeGreaterThanOrEqual(0);
  expect(s.y - top).toBeLessThanOrEqual(7);
  // And the card knows where the list is: a line down is a line.
  lineDown(s);
});

test("the reader wheels just after the view is found shorter than the card asked for: a scroll key goes on from where the list is", async () => {
  const { s } = await openCard({ rootH: 1200, hold: 150 });
  s.on.timer = () => s.wheel(104);
  s.frames();
  expect([s.view, s.y]).toEqual([150, 104]);
  lineDown(s);
});

test("guard: a view held in by a short pane, which then grows: End goes to the last row and Page Up back by the taller view", async () => {
  const { s } = await openCard({ rootH: 600, hold: 150 });
  s.frames();
  expect(s.view).toBe(150);
  s.hold = Infinity;
  s.redraw();
  s.frames();
  expect(s.view).toBeGreaterThan(300);
  s.key("end");
  s.frames();
  const end = s.rows - s.view;
  expect(s.y).toBe(end);
  s.key("pageup");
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

const click = (s, cx, id) => { ownOf(s.c, id).find((e) => e[0] === "on_click").at(-1)({}, { ...cx, stop_propagation() {} }); s.redraw(); };

test("a rule opened with the mouse, wheeled down to its buttons and closed: the shorter rows show with nothing blank under them", async () => {
  const { v, cx, s } = await openCard({ hold: 240, page: "links" });
  s.frames();
  click(s, cx, "th-rule-add");
  s.frames();
  expect(s.rows).toBeGreaterThan(500);
  s.wheel(1000);
  s.frame();
  expect(s.y).toBe(s.rows - s.view);
  v.closeRule();
  s.redraw();
  s.frames();
  expect(v.ruleEdit).toBe(null);
  expect(s.y).toBeLessThanOrEqual(Math.max(0, s.rows - s.view));
  expect(v.cardPlace("links").y).toBe(s.y);
});

test("a wheel while the scroll to the ring lands, and then the ring moved on: the card scrolls to where the ring is now", async () => {
  const { v, s } = await atReveal("asked", ({ s }) => s.wheel(5));
  expect(s.y).toBe(5);
  v.ringTo("th-set-copy");
  s.redraw();
  s.frames();
  const [top, end] = v.cardView().ringAt;
  expect([top >= s.y, end <= s.y + s.view, s.y > 5]).toEqual([true, true, true]);
});

for (const when of ["asked", "taken"]) {
  test(`a page's row pressed ${WHEN[when]}, and Back by the mouse: Settings shows where it was`, async () => {
    const { v, cx, s } = await atReveal(when, ({ cx, s }) => { click(s, cx, "th-set-links"); });
    expect(v.setPage).toBe("links");
    s.press("foot");
    click(s, cx, "th-set-back");
    s.press("foot");
    s.frames();
    expect([v.setPage, s.y]).toEqual(["main", 0]);
  });
}
