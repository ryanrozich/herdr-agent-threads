// bun test: a key press that moves the settings card's ring while the rows grow. With Herdr's
// reports in the order its layout gives them, the place the card keeps for the next keys
// (cardPlace().y) must be where the list really is, and the control must be in the real view.
// herdr() below is a stand-in: every part is 40 px, the view is as tall as the body asks (or
// hold, where the place holds it in: a pane shorter than rootH says), a size reports when it changes, after the layout it changed
// in, and a scroll asked for is done at the next layout, as little as brings its mark into view.
// It is not Herdr: when Herdr sends a size report, and whether it sends one for a strip whose
// id changed, isn't shown here.
import { test, expect } from "bun:test";

import { cardMarks } from "../mods/agent-threads/ui.js";
import { fixture, H, keyEv, pane, rec, recordFiles, setup, stubHas, theme } from "./render-harness.js";

setup();

const RULES = [
  { name: "Ticket", type: "ticket", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example/ACME-$1", example: "Fixed in ACME-412." },
  { name: "Hash", pattern: "#(\\d+)", url: "https://h.example/$1", example: "See #58." },
];
const FIXED = 40 + 40 + 2; // the head, the foot and the card's border
const PART = 40;
const press = (v, cx, key) => v.key(keyEv(key, key === "tab" ? { keystroke: "tab" } : {}), { ...cx, stop_propagation() {} });

function herdr(v, cx, key) {
  const handle = v.cardScrolls[key];
  const s = { y: 0, view: null, rows: null, done: handle.asked.length, hold: Infinity, before: null, over: false };
  const colH = (n) => 2 * n.pad + n.cols.reduce((t, c) => t + (c ? colH(c) : PART), 0) + n.gap * Math.max(0, n.keys.length - 1);
  s.frame = () => {
    for (let n = 0; n < 5 && !s.over; n++) {
      const marks = v.cardBody?.key === key ? cardMarks(v.cardBody.h) : [];
      H.rec = [];
      v.settingsCard(theme, cx);
      const c = rec;
      H.rec = null;
      // The layout: the view as tall as the body asks, the rows as their parts are now.
      const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${key}`));
      const viewH = Math.min(s.hold, c.slice(at).find((e) => e[0] === "h")[1]);
      const rowsH = colH(v.cardRoot);
      // The scrolls asked for since the last layout.
      for (; s.done < handle.asked.length; s.done++) {
        const m = marks[handle.asked[s.done] - 1];
        if (m < s.y) s.y = m;
        else if (m + 1 > s.y + viewH) s.y = m + 1 - viewH;
      }
      s.y = Math.max(0, Math.min(s.y, rowsH - viewH));
      // The reports: the parts, the rows, then the view, each only when its size changed.
      const sized = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1));
      for (const fn of sized) if (fn.cardPath) fn({ width: 400, height: PART }, cx);
      if (s.rows !== rowsH) {
        s.rows = rowsH;
        const r = c.findIndex((e) => e[0] === "id" && e[1] === `th-set-rows-${key}`);
        c.slice(r).find((e) => e[0] === "on_size_change").at(-1)({ width: 400, height: rowsH }, cx);
      }
      if (s.view !== viewH) {
        s.view = viewH;
        s.before?.(c);
        sized.find((fn) => fn.name === "view")({ width: 400, height: viewH }, cx);
      }
      cx.flush(0);
    }
  };
  return s;
}

// The Link rules page open, its rows measured, the ring on Add rule by Tab.
async function atAddRule(bar, size) {
  if (bar) stubHas.add("mode");
  const { v, cx } = await pane(fixture("--extra", "2"));
  H.keepSettings = true;
  v.applyPrefs(JSON.stringify({ textSize: 15, links: RULES }));
  recordFiles[v.prefsPath()] = v.prefsRaw;
  v.width = 545; v.paneW = 573; v.rootH = 2000;
  v.action("settings", cx);
  v.setPage = "links";
  cx.pending = [];
  const s = herdr(v, cx, "links");
  s.frame();
  size(v, s, v.cardBody.h);
  s.frame();
  for (let i = 0; i < 60 && v.cardRing !== "th-rule-add"; i++) { press(v, cx, "tab"); s.frame(); }
  expect(v.cardRing).toBe("th-rule-add");
  return { v, cx, s };
}
const over = (v) => { H.keepSettings = false; delete recordFiles[v.prefsPath()]; };
// How much of the open rule shows: all of it, or from its first line (to a mark) as far as fits.
function ruleShows(v, s) {
  const i = v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit));
  const [top, end] = v.ringSpan(v.cardRoot, i, 0, true);
  return (top >= s.y && end <= s.y + s.view) || (end > s.y + s.view && top >= s.y && top - s.y <= 8);
}

for (const bar of [false, true]) {
  test(`Enter on Add rule, whose rows make the card taller: the card's place is where the list really is, and the rule shows${bar ? ", with the bar's strip" : ""}`, async () => {
    // A pane with 60 px more room than the rows take: they show in full, and grow past it.
    let room = 0;
    const { v, cx, s } = await atAddRule(bar, (v, _s, h) => { room = h + 60; v.rootH = 32 + FIXED + room + 160; });
    try {
      expect([s.view, v.cardView().view.h]).toEqual([room - 60, room - 60]);
      const asked = v.cardScrolls.links.asked.length;
      press(v, cx, "enter");
      s.frame();
      // The rule opened, the rows outgrew the card, the ring moved and the card scrolled once.
      expect([Boolean(v.ruleEdit), v.cardRing !== "th-rule-add", s.rows > room, s.view]).toEqual([true, true, true, room]);
      expect(v.cardScrolls.links.asked.length - asked).toBe(1);
      // Where the card thinks the list is, and where it is.
      expect(v.cardPlace("links").y).toBe(s.y);
      const [top, end] = v.cardView().ringAt;
      expect([top >= s.y, end <= s.y + s.view]).toEqual([true, true]);
      // The next key goes on from there: the last row, as End says, is the list's real end.
      v.action("settingsScroll:end", cx);
      s.frame();
      expect([v.cardPlace("links").y, s.y]).toEqual([s.rows - s.view, s.rows - s.view]);
    } finally { over(v); }
  });
}

// A pane shorter than rootH says, 40 px more than the rows take: the view isn't held while they
// show in full, and is once they grow. The report of that comes after the reveal has run.
const held = (_v, s, h) => { s.hold = h + 40; };
for (const bar of [false, true]) {
  test(`Enter on Add rule, whose rows make the place hold the view in: the rule shows all the same${bar ? ", with the bar's strip" : ""}`, async () => {
    const { v, cx, s } = await atAddRule(bar, held);
    try {
      expect([s.view, v.cardView().view.h]).toEqual([s.hold - 40, s.hold - 40]);
      press(v, cx, "enter");
      s.frame();
      expect([Boolean(v.ruleEdit), s.rows > s.hold, s.view, v.cardView().view.h]).toEqual([true, true, s.hold, s.hold]);
      expect(ruleShows(v, s)).toBe(true);
      expect(v.cardPlace("links").y).toBe(s.y);
    } finally { over(v); }
  });
}

// What comes between the reveal and the report: after it, nothing more is asked of the list.
const between = {
  "the wheel moved the card": (v) => v.cardWheel({ delta: { y: -16 }, position: { x: 1, y: 1 } }, "links", "area"),
  "a key scrolled the card": (v, cx) => v.action("settingsScroll:home", cx),
  "another page was opened": (v) => { v.setPage = "main"; },
  "a press on the card, as one on its bar is": (_v, cx, c) => {
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-card");
    c.slice(at).find((e) => e[0] === "on_mouse_down").at(-1)({}, cx);
  },
};
for (const [name, act] of Object.entries(between)) {
  test(`guard: ${name} before the report that the view is held: no reveal is asked again`, async () => {
    const { v, cx, s } = await atAddRule(false, held);
    try {
      const { hold } = s;
      let asked = null;
      press(v, cx, "enter");
      s.before = (c) => {
        if (s.view !== hold) return;
        act(v, cx, c);
        asked = v.cardScrolls.links.asked.length;
        s.over = true;
      };
      s.frame();
      expect(asked).not.toBeNull();
      expect(v.ringShow).toBeNull();
      expect(v.cardScrolls.links.asked.length).toBe(asked);
    } finally { over(v); }
  });
}

test("guard: a first report, of a view held in, with no key pressed, asks for no reveal", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.width = 545; v.paneW = 573; v.rootH = 2000;
  v.action("settings", cx);
  const s = herdr(v, cx, "main");
  s.hold = 100;
  s.frame();
  expect([s.view, v.cardView().view.h, v.ringShow ?? null, v.cardScrolls.main.asked.length]).toEqual([100, 100, null, s.done]);
  expect(v.cardPlace("main").y).toBe(0);
});
