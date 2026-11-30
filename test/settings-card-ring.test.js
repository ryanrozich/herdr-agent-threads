// bun test: a key press that moves the settings card's ring while the rows grow (200 to 760 px).
// herdr() below is a stand-in for Herdr's frames. In each: the card is drawn (the ring's reveal
// runs in it), then laid out, then the sizes that changed are reported as one batch, then the
// timers due run. So a draw never has its own layout's report. The view is as tall as the body
// asks, or s.hold where that is less: the place holds it in, in a pane shorter than rootH says.
// A scroll asked for is done at the next layout, as little as brings its mark into view.
// Heights are made up to the totals; where Herdr really paints, and the order of its own
// events against a draw, aren't shown here.
import { afterEach, test, expect } from "bun:test";

import { cardMarks, cardReveal } from "../mods/agent-threads/ui.js";
import { fixture, H, keyEv, pane, rec, recordFiles, setup, stubHas, theme } from "./render-harness.js";

setup();
afterEach(() => { Date.now = realNow; });

const RULES = [
  { name: "Ticket", type: "ticket", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example/ACME-$1", example: "Fixed in ACME-412." },
  { name: "Hash", pattern: "#(\\d+)", url: "https://h.example/$1", example: "See #58." },
];
const [CLOSED, OPEN] = [200, 760];
const ROOM = 240;
const WAIT = 250; // REVEAL_WAIT in main.js
// The clock the card reads, stopped from the pane's opening to the test's end; a test moves it.
const realNow = Date.now;
let now = 0;
const press = (v, cx, key) => v.key(keyEv(key, key === "tab" ? { keystroke: "tab" } : {}), { ...cx, stop_propagation() {} });
const draw = (v, cx) => { H.rec = []; v.settingsCard(theme, cx); const c = rec; H.rec = null; return c; };
const bodyOf = (c, key) => c.slice(c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${key}`)));

function herdr(v, cx, key) {
  const handle = v.cardScrolls[key];
  // next: run once, between a draw and its reports; after: once, after them.
  const s = { y: 0, view: null, rows: null, done: handle.asked.length, hold: Infinity, next: null, after: null, first: null };
  const leaves = (n) => n.cols.flatMap((c, j) => (c ? leaves(c) : [n.keys[j]]));
  const sum = (n, at) => 2 * n.pad + n.cols.reduce((t, c, j) => t + (c ? sum(c, at) : at[n.keys[j]] ?? 0), 0) + n.gap * Math.max(0, n.keys.length - 1);
  // The parts first drawn come to CLOSED. When others come, these take what makes the rows OPEN.
  const heights = (n) => {
    const keys = leaves(n);
    s.first ??= { keys: new Set(keys), at: share(n, keys, {}, CLOSED) };
    const at = Object.fromEntries(keys.filter((k) => s.first.keys.has(k)).map((k) => [k, s.first.at[k]]));
    const fresh = keys.filter((k) => !s.first.keys.has(k));
    return fresh.length ? share(n, fresh, at, OPEN) : s.first.at;
  };
  const share = (n, keys, at, total) => {
    const left = total - sum(n, at);
    const each = Math.floor(left / keys.length);
    const out = { ...at };
    keys.forEach((k, i) => { out[k] = i ? each : left - each * (keys.length - 1); });
    return out;
  };
  s.frame = () => {
    for (let n = 0; n < 5; n++) {
      const marks = v.cardBody?.key === key ? cardMarks(v.cardBody.h) : [];
      const c = draw(v, cx);
      const at = heights(v.cardRoot);
      const viewH = Math.min(s.hold, bodyOf(c, key).find((e) => e[0] === "h")[1]);
      const rowsH = sum(v.cardRoot, at);
      for (; s.done < handle.asked.length; s.done++) {
        const m = marks[handle.asked[s.done] - 1];
        if (m < s.y) s.y = m;
        else if (m + 1 > s.y + viewH) s.y = m + 1 - viewH;
      }
      s.y = Math.max(0, Math.min(s.y, rowsH - viewH));
      const was = s.view;
      s.rowsNow = rowsH;
      s.viewNow = viewH;
      if (was !== viewH && viewH === s.hold && s.next) { const f = s.next; s.next = null; f(c); }
      // The batch, in the order the parts, the rows and the view were drawn.
      const sized = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1));
      for (const fn of sized) if (fn.cardPath) fn({ width: 400, height: at[fn.cardPath] }, cx);
      if (s.rows !== rowsH) {
        s.rows = rowsH;
        c.slice(c.findIndex((e) => e[0] === "id" && e[1] === `th-set-rows-${key}`)).find((e) => e[0] === "on_size_change").at(-1)({ width: 400, height: rowsH }, cx);
      }
      if (was !== viewH) {
        s.view = viewH;
        sized.find((fn) => fn.name === "view")({ width: 400, height: viewH }, cx);
      }
      s.after?.();
      s.after = null;
      cx.flush(0);
    }
  };
  return s;
}

// The Link rules page, its rows measured, the ring on Add rule by Tab. With rootH null it is
// the one that gives the body ROOM at the most; else it is that, and the place holds it to ROOM.
async function atAddRule(bar, rootH = null) {
  if (bar) stubHas.add("mode");
  const { v, cx } = await pane(fixture("--extra", "2"));
  now = realNow();
  Date.now = () => now;
  H.keepSettings = true;
  v.applyPrefs(JSON.stringify({ textSize: 15, links: RULES }));
  recordFiles[v.prefsPath()] = v.prefsRaw;
  v.width = 545; v.paneW = 573; v.rootH = rootH ?? 300;
  v.action("settings", cx);
  v.setPage = "links";
  cx.pending = [];
  // The rootH whose most is ROOM, by asking the card.
  for (let h = 300; rootH == null && h < 900; h++) {
    v.rootH = h;
    v.cardBody = null;
    if (bodyOf(draw(v, cx), "links").find((e) => e[0] === "h")[1] === ROOM) break;
  }
  const s = herdr(v, cx, "links");
  if (rootH != null) s.hold = ROOM;
  s.frame();
  for (let i = 0; i < 60 && v.cardRing !== "th-rule-add"; i++) { press(v, cx, "tab"); s.frame(); }
  // Before: the rows show in full, with no scroll asked for.
  expect([v.cardRing, s.rows, s.view, v.cardView().view.h, v.cardPlace("links").y, s.y]).toEqual(["th-rule-add", CLOSED, CLOSED, CLOSED, 0, 0]);
  return { v, cx, s, asked: v.cardScrolls.links.asked.length };
}
const over = (v) => { Date.now = realNow; H.keepSettings = false; delete recordFiles[v.prefsPath()]; };
const name = (bar) => (bar ? ", with the bar's strip" : "");
const ruleSpan = (v) => v.ringSpan(v.cardRoot, v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit)), 0, true);

for (const bar of [false, true]) {
  test(`Enter on Add rule in a pane rootH is right about, rows 200 to 760: the mark asked is the one for the new view, the place is where the list is, and the control is in view${name(bar)}`, async () => {
    const { v, cx, s, asked } = await atAddRule(bar);
    try {
      press(v, cx, "enter");
      s.frame();
      expect([Boolean(v.ruleEdit), s.rows, s.view]).toEqual([true, OPEN, ROOM]);
      const [y0, y1] = ruleSpan(v);
      const r = cardReveal(y0, y1, 0, OPEN, ROOM);
      expect(v.cardScrolls.links.asked.slice(asked)).toEqual([1 + r.mark]);
      expect([v.cardPlace("links").y, s.y]).toEqual([r.y, r.y]);
      const [top, end] = v.cardView().ringAt;
      expect([top >= s.y, end <= s.y + s.view]).toEqual([true, true]);
    } finally { over(v); }
  });
}

for (const bar of [false, true]) {
  test(`Enter on Add rule in a pane with room for 240 that rootH gives as 1200, rows 200 to 760: the rule is brought in once the report says 240${name(bar)}`, async () => {
    const { v, cx, s, asked } = await atAddRule(bar, 1200);
    try {
      press(v, cx, "enter");
      s.frame();
      // The view is held in now: 240 of 760, after 200 of 200.
      expect([Boolean(v.ruleEdit), s.rows, s.view, v.cardView().view.h]).toEqual([true, OPEN, ROOM, ROOM]);
      // The open rule from its first line, worked out from the view as it is.
      const [y0, y1] = ruleSpan(v);
      const r = cardReveal(y0, y1, 0, OPEN, ROOM);
      expect(r.y).toBeGreaterThan(0);
      expect(v.cardScrolls.links.asked.slice(asked)).toEqual([1 + r.mark]);
      expect([v.cardPlace("links").y, s.y]).toEqual([r.y, r.y]);
      const [top, end] = v.cardView().ringAt;
      expect([top >= s.y, end <= s.y + s.view]).toEqual([true, true]);
    } finally { over(v); }
  });
}

// In that pane, what the reader does after the draw that opened the rule and before the report
// that the view is held in. Nothing more is asked of the list, and it stays where it was put.
// The press is a pointer press on the card, not on its always-drawn bar: by Herdr's source the
// bar stops a press on it before the card's own handler, so nothing here stands in for that.
const between = {
  "the reader wheels": (v, s) => { s.y = 16; v.cardWheel({ delta: { y: -16 }, position: { x: 1, y: 1 } }, "links", "area"); },
  "the reader scrolls with a key": (v, _s, cx) => v.action("settingsScroll:home", cx),
  "the reader presses on the card": (_v, _s, cx, c) => c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-set-card")).find((e) => e[0] === "on_mouse_down").at(-1)({}, cx),
  "the ring is moved to Close": (v) => v.ringTo("th-set-close"),
  "more than 250 ms go by": () => { now += WAIT + 1; },
};
for (const [what, act] of Object.entries(between)) {
  test(`guard: ${what} between the draw and the report that the view is held in: the late reveal moves nothing`, async () => {
    const { v, cx, s, asked } = await atAddRule(false, 1200);
    try {
      press(v, cx, "enter");
      let y = null;
      s.next = (c) => {
        expect(s.rowsNow).toBe(OPEN);
        act(v, s, cx, c);
        y = s.y;
      };
      s.frame();
      expect(y).not.toBeNull();
      expect([v.ringShow ?? null, s.y, v.cardScrolls.links.asked.slice(asked)]).toEqual([null, y, []]);
    } finally { over(v); }
  });
}

test("a press on the card after the report that the view is held in and before the next draw: the late reveal moves nothing", async () => {
  const { v, cx, s, asked } = await atAddRule(false, 1200);
  try {
    press(v, cx, "enter");
    let pending = null;
    s.next = (c) => {
      s.after = () => {
        pending = v.ringShow != null;
        c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-set-card")).find((e) => e[0] === "on_mouse_down").at(-1)({}, cx);
      };
    };
    s.frame();
    // The report asked for the late reveal, and the press came before the draw that does it.
    expect([s.next, pending]).toEqual([null, true]);
    expect([s.y, v.cardScrolls.links.asked.slice(asked)]).toEqual([0, []]);
  } finally { over(v); }
});

test("at 250 ms the late reveal is still asked", async () => {
  const { v, cx, s, asked } = await atAddRule(false, 1200);
  try {
    press(v, cx, "enter");
    s.next = () => { now += WAIT; };
    s.frame();
    expect(s.next).toBeNull();
    expect(v.cardScrolls.links.asked.length - asked).toBe(1);
  } finally { over(v); }
});

test("guard: a view held in already, held in further just after a reveal: the list stays where it is", async () => {
  const { v, cx, s } = await atAddRule(false, 1200);
  try {
    press(v, cx, "enter");
    s.frame();
    v.ringTo("th-set-copy");
    s.frame();
    const y = s.y;
    const [, end] = v.cardView().ringAt;
    const asked = v.cardScrolls.links.asked.length;
    // The pane gets shorter, so that the control with the ring is partly under the fold.
    s.hold = Math.floor(end - y) - 4;
    s.frame();
    expect([s.view < ROOM, v.cardScrolls.links.asked.length - asked, s.y]).toEqual([true, 0, y]);
  } finally { over(v); }
});

// Copy path is on both rules pages. A reveal of it on Link rules, then Sender rules opened with
// the ring still on it: a report that a view is held in must not scroll Sender rules to it.
for (const late of [false, true]) {
  test(`guard: a reveal on Link rules, Sender rules open by the time ${late ? "Link rules' own view" : "Sender rules' view"} is reported held in: Sender rules isn't scrolled`, async () => {
    const { v, cx } = await atAddRule(false, 1200);
    try {
      v.ringTo("th-set-copy");
      const links = draw(v, cx);
      cx.flush(0);
      const asked = v.cardScrolls.senders.asked.length;
      const view = (c) => c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1)).find((fn) => fn.name === "view");
      v.setPage = "senders";
      if (late) view(links)({ width: 400, height: 100 }, cx);
      const colH = (n) => 2 * n.pad + n.cols.reduce((t, x) => t + (x ? colH(x) : 40), 0) + n.gap * Math.max(0, n.keys.length - 1);
      // Frames of Sender rules, a 30 px view reported after the first.
      for (let n = 0; n < 4; n++) {
        const c = draw(v, cx);
        for (const e of c) if (e[0] === "on_size_change" && e.at(-1).cardPath) e.at(-1)({ width: 400, height: 40 }, cx);
        c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-set-rows-senders")).find((e) => e[0] === "on_size_change").at(-1)({ width: 400, height: colH(v.cardRoot) }, cx);
        if (!n) view(c)({ width: 400, height: 30 }, cx);
        cx.flush(0);
      }
      expect([v.cardRing, v.cardView().view.h]).toEqual(["th-set-copy", 30]);
      expect(v.cardView().ringAt[1]).toBeGreaterThan(30);
      expect(v.cardScrolls.senders.asked.length - asked).toBe(0);
    } finally { over(v); }
  });
}

test("guard: the card closed and opened again before a report that a view is held in: nothing is asked of the list", async () => {
  const { v, cx, s } = await atAddRule(false, 1200);
  try {
    press(v, cx, "enter");
    // The reveal has run and the report hasn't come: a throw from here ends the frame there.
    s.next = () => { throw new Error("no report"); };
    expect(() => s.frame()).toThrow("no report");
    v.action("settings", cx);
    v.action("settings", cx);
    v.setPage = "links";
    const asked = v.cardScrolls.links.asked.length;
    for (let n = 0; n < 4; n++) {
      const c = draw(v, cx);
      if (!n) c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1)).find((fn) => fn.name === "view")({ width: 400, height: 100 }, cx);
      cx.flush(0);
    }
    expect([v.settingsOpen, v.cardRing, v.ringShow ?? null, v.cardScrolls.links.asked.length - asked]).toEqual([true, null, null, 0]);
  } finally { over(v); }
});

test("guard: a first report of a view held in, with no reveal done before it, asks for none", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.width = 545; v.paneW = 573; v.rootH = 1200;
  v.action("settings", cx);
  expect([v.ringDone ?? null, v.cardViewH]).toEqual([null, {}]);
  const c = draw(v, cx);
  const was = [...v.cardScrolls.main.asked];
  c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1)).find((fn) => fn.name === "view")({ width: 400, height: 100 }, cx);
  expect([v.cardViewH.main?.h ?? v.cardViewH.main, v.ringShow ?? null]).toEqual([100, null]);
  draw(v, cx);
  cx.flush(0);
  expect(v.cardScrolls.main.asked).toEqual(was);
});
