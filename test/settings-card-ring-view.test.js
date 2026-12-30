// bun test: the control with the ring is in view on the settings card, when Herdr leaves a
// row's height out and when the rows grow under a scroll to the ring.
// herdr() below is a stand-in for Herdr. A frame: the card is drawn, laid out (a scroll asked
// for is done, as little as brings its mark into view), the sizes are reported and the timers
// run. A size is reported only when it differs from the last one at that place, so a new row
// as tall as the row that was there is never reported. Whether a real Herdr does that isn't
// shown here. Where a control is comes from the heights the stand-in gives the parts, not
// from what the card measured.
//
// Each test fails when its line in card.js is taken out (run with bun 1.4.2 on 2026-12-30):
// 1. In cardPartH, without the cardSlots fallback, the first test fails:
//    expect(s.scrolled()).toBeGreaterThan(from), Expected: > 11, Received: 11.
// 2. In revealRing, with the span worked out whether or not `fresh` holds, the second test
//    fails: expect(s.inView()).toBe(true), Received: false.
// In each run the other test passes.
import { afterEach, test, expect } from "bun:test";

import { fixture, H, handlerAfterId, keyEv, pane, rec, recordFiles, setup, theme } from "./render-harness.js";

setup();
// The clock the card reads is stopped once the pane is open, so a slow machine can't run out
// the time a scroll to the ring may take.
const realNow = Date.now;
let prefsFile = null;
afterEach(() => {
  Date.now = realNow;
  H.keepSettings = false;
  if (prefsFile) delete recordFiles[prefsFile];
  prefsFile = null;
});

const PART = 28;
// size(key): the height of the part with that key, where it is not a column of parts.
const partH = (n, j, size) => (n.cols[j] ? height(n.cols[j], size) : size(n.keys[j]));
const height = (n, size) => 2 * n.pad + n.keys.reduce((t, _k, j) => t + partH(n, j, size), 0) + n.gap * Math.max(0, n.keys.length - 1);
// [top, bottom] of the control at stop i, from the rows' top.
function place(n, i, size, at = 0) {
  const it = n.items.find((x) => i >= x.from && i < x.to);
  let top = at + n.pad;
  for (let j = 0; j < it.first; j++) top += partH(n, j, size) + n.gap;
  if (it.child) return place(it.child, i, size, top);
  let end = top;
  for (let j = it.first; j <= it.last; j++) end += partH(n, j, size) + (j < it.last ? n.gap : 0);
  return [top, end];
}

function herdr(v, cx, page) {
  const card = { size: () => PART };
  let y = 0;
  let view = 0;
  let done = v.cardScrolls[page].asked.length;
  let seen = new Map();
  const frame = () => {
    H.rec = [];
    v.settingsCard(theme, cx);
    const c = rec;
    H.rec = null;
    const marks = c.filter((e, i) => e[0] === "top" && c[i + 1]?.[0] === "left" && c[i + 2]?.[0] === "w" && c[i + 2][1] === 1 && c[i + 3]?.[0] === "h" && c[i + 3][1] === 1).map((e) => e[1]);
    const rows = height(v.cardRoot, card.size);
    view = c.slice(c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${page}`))).find((e) => e[0] === "h")[1];
    for (const { asked } = v.cardScrolls[page]; done < asked.length; done++) {
      const m = marks[asked[done] - 1];
      y = Math.min(m, Math.max(y, m + 1 - view));
    }
    y = Math.max(0, Math.min(y, rows - view));
    // A place that was not drawn this time is forgotten: what comes there later is new.
    const next = new Map();
    const report = (at, fn, h) => {
      next.set(at, h);
      if (seen.get(at) !== h) fn({ width: 400, height: h }, cx);
    };
    const sized = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1));
    for (const fn of sized) if (fn.cardSlot) report(fn.cardSlot, fn, card.size(fn.cardPath));
    report("rows", handlerAfterId(c, `th-set-rows-${page}`, "on_size_change"), rows);
    report("view", sized.find((fn) => fn.name === "view"), view);
    seen = next;
    cx.flush(0);
  };
  const frames = () => { for (let n = 0; n < 6; n++) frame(); };
  const key = (k, shift = false) => {
    v.key(keyEv(k, { keystroke: k, modifiers: { ...keyEv(k).modifiers, shift } }), { ...cx, stop_propagation() {} });
    frames();
  };
  const tabTo = (id) => {
    for (let n = 0; n < 60 && v.cardRing !== id; n++) key("tab");
    expect(v.cardRing).toBe(id);
  };
  const inView = () => {
    const [top, end] = place(v.cardRoot, v.cardStops.findIndex((s) => s.id === v.cardRing), card.size);
    return top >= y && end <= y + view;
  };
  frames();
  return Object.assign(card, { frames, key, tabTo, inView, scrolled: () => y });
}

async function openCard({ page = "main", rootH = 500, prefs = {} } = {}) {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const now = realNow();
  Date.now = () => now;
  H.keepSettings = true;
  v.applyPrefs(JSON.stringify(prefs));
  prefsFile = v.prefsPath();
  recordFiles[prefsFile] = v.prefsRaw;
  v.width = 545; v.paneW = 573; v.rootH = rootH;
  v.action("settings", cx);
  if (page !== "main") v.action(`settingsPage:${page}`, cx);
  return { v, cx, s: herdr(v, cx, page) };
}

const RULES = [
  { name: "Ticket", type: "ticket", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example/ACME-$1", example: "Fixed in ACME-412." },
  { name: "Hash", pattern: "#(\\d+)", url: "https://h.example/$1", example: "See #58." },
];

// The line that offers to undo a delete takes the place of the row under the list, which
// moves down one. Both are 28 px here, so the new line's height is never reported.
test("a row whose height Herdr never reports, the line that offers to undo a delete: Tab below the view still scrolls to the control", async () => {
  const { v, s } = await openCard({ page: "links", rootH: 300, prefs: { links: RULES } });
  s.tabTo("th-rule-delete-btn-2");
  s.key("enter");
  expect(v.ruleUndo?.name).toBe("Hash");
  const from = s.scrolled();
  s.tabTo("th-set-copy");
  expect(s.scrolled()).toBeGreaterThan(from);
  expect(s.inView()).toBe(true);
});

// The second time the editor opens, the card has its parts' heights from the first, while the
// rows' measured height is still the closed list's. The editor's parts are tall (wrapped text
// makes them so), so its first control ends below where the closed list ended.
test("Enter on Add rule a second time: a scroll worked out before the taller rows are measured doesn't leave the new rule's first control out of view", async () => {
  const { v, s } = await openCard({ page: "links", rootH: 700, prefs: { links: RULES } });
  const closed = new Set();
  const keys = (n) => n.keys.forEach((k, j) => (n.cols[j] ? keys(n.cols[j]) : closed.add(k)));
  keys(v.cardRoot);
  s.size = (k) => (closed.has(k) ? PART : 120);
  s.tabTo("th-rule-add");
  s.key("enter");
  s.key("escape");
  expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-add"]);
  s.key("enter");
  expect(v.cardRing).toBe("th-rule-type-custom");
  expect(s.inView()).toBe(true);
});
