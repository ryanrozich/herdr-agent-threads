// bun test: a key press that moves the settings card's ring while the rows grow. With Herdr's
// reports in the order its layout gives them, the place the card keeps for the next keys
// (cardPlace().y) must be where the list really is, and the control must be in the real view.
// herdr() below is a stand-in: every part is 40 px, the view is as tall as the body asks (the
// pane is as tall as rootH says), a size reports when it changes, after the layout it changed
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
  const s = { y: 0, view: null, rows: null, done: handle.asked.length };
  const colH = (n) => 2 * n.pad + n.cols.reduce((t, c) => t + (c ? colH(c) : PART), 0) + n.gap * Math.max(0, n.keys.length - 1);
  s.frame = () => {
    for (let n = 0; n < 5; n++) {
      const marks = v.cardBody?.key === key ? cardMarks(v.cardBody.h) : [];
      H.rec = [];
      v.settingsCard(theme, cx);
      const c = rec;
      H.rec = null;
      // The layout: the view as tall as the body asks, the rows as their parts are now.
      const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith(`th-set-body-${key}`));
      const viewH = c.slice(at).find((e) => e[0] === "h")[1];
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
        sized.find((fn) => fn.name === "view")({ width: 400, height: viewH }, cx);
      }
      cx.flush(0);
    }
  };
  return s;
}

for (const bar of [false, true]) {
  test(`Enter on Add rule, whose rows make the card taller: the card's place is where the list really is, and the rule shows${bar ? ", with the bar's strip" : ""}`, async () => {
    if (bar) stubHas.add("mode");
    const { v, cx } = await pane(fixture("--extra", "2"));
    H.keepSettings = true;
    try {
      v.applyPrefs(JSON.stringify({ textSize: 15, links: RULES }));
      recordFiles[v.prefsPath()] = v.prefsRaw;
      v.width = 545; v.paneW = 573; v.rootH = 2000;
      v.action("settings", cx);
      v.setPage = "links";
      cx.pending = [];
      const s = herdr(v, cx, "links");
      s.frame();
      // A pane with 60 px more room than the rows take: they show in full, and grow past it.
      const room = v.cardBody.h + 60;
      v.rootH = 32 + FIXED + room + 160;
      s.frame();
      expect([s.view, v.cardView().view.h]).toEqual([room - 60, room - 60]);
      // Tab to Add rule, as a person does, and Enter.
      for (let i = 0; i < 60 && v.cardRing !== "th-rule-add"; i++) { press(v, cx, "tab"); s.frame(); }
      expect(v.cardRing).toBe("th-rule-add");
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
    } finally {
      H.keepSettings = false;
      delete recordFiles[v.prefsPath()];
    }
  });
}
