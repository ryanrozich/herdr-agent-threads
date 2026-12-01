// bun test: the settings card's view height (cardViewH), what its scroll keys, wheel and ring
// work from. A height Herdr reported is a limit only when it was below the height the card
// asked for then (the place held the card in); a height equal to what was asked says nothing
// about a taller card, so nothing waits for another report, which Herdr may not send when the
// size didn't change. Where a test's name says "guard" it passes before the change too.
// The harness lays nothing out and sends no size reports: each report here is made by the
// test, so what Herdr sends, and when, isn't shown.
import { test, expect } from "bun:test";

import { fixture, H, handlerAfterId, pane, rec, setup, stubHas, theme } from "./render-harness.js";

setup();

const FIXED = 40 + 40 + 2; // the head, the foot and the card's border
const cardOf = (v) => { H.rec = []; v.settingsCard(theme); const c = rec; H.rec = null; return c; };
const idOf = (c, start) => c.find((e) => e[0] === "id" && String(e[1]).startsWith(start))?.[1];
// An element's own calls: from its id to the next id.
const own = (c, id) => {
  const at = c.findIndex((e) => e[0] === "id" && e[1] === id);
  if (at < 0) return [];
  const end = c.findIndex((e, j) => j > at && e[0] === "id");
  return c.slice(at, end < 0 ? c.length : end);
};
async function openCard(rootH, bar = false) {
  if (bar) stubHas.add("mode");
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573; v.rootH = rootH;
  v.action("settings", cx);
  return { v, cx };
}
const rows = (v, cx, h, key = "main") => { handlerAfterId(cardOf(v), `th-set-rows-${key}`, "on_size_change")({ height: h, width: 400 }, cx); cardOf(v); };
// Herdr's report of the view as drawn (the handler is named view), and the next draw.
const report = (v, cx, h) => { cardOf(v).filter((e) => e[0] === "on_size_change").map((e) => e.at(-1)).find((f) => f.name === "view")({ height: h, width: 400 }, cx); cardOf(v); };
const view = (v) => v.cardView().view;

for (const bar of [false, true]) {
  test(`rows that grow (200 to 760 px) in a pane rootH is right about: the view is the card's new height at once, and End goes to the last row${bar ? ", with the bar's strip" : ""}`, async () => {
    const { v, cx } = await openCard(674, bar); // bodyMax 400
    rows(v, cx, 200);
    report(v, cx, 200);
    expect(view(v).h).toBe(200);
    rows(v, cx, 760);
    // No report of the new height has come.
    expect(view(v).h).toBe(400);
    v.action("settingsScroll:end", cx);
    expect(view(v).y).toBe(760 - 400);
  });
}

test("guard: a view the place holds in stays the limit while the rows grow or shrink, with no new report", async () => {
  const { v, cx } = await openCard(1200);
  rows(v, cx, 800);
  report(v, cx, 150); // asked 800, drawn 150
  expect(view(v).h).toBe(150);
  for (const h of [900, 760, 300]) { rows(v, cx, h); expect([h, view(v).h]).toEqual([h, 150]); }
  rows(v, cx, 100);
  expect(view(v).h).toBe(100);
});

test("the bar's strip has an id of its own per page and opening, and its size report is the view's height", async () => {
  const { v, cx } = await openCard(1200, true);
  const ids = [];
  const strip = () => idOf(cardOf(v), "th-set-strip-");
  ids.push(strip());
  v.setPage = "links"; ids.push(strip());
  v.setPage = "senders"; ids.push(strip());
  v.setPage = "main";
  v.action("settings", cx); v.action("settings", cx);
  ids.push(strip());
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(4);
  rows(v, cx, 2000);
  const calls = own(cardOf(v), strip());
  calls.find((e) => e[0] === "on_size_change").at(-1)({ height: 150, width: 400 }, cx);
  cardOf(v);
  expect(view(v).h).toBe(150);
});

test("the card is never shorter than its head, its foot and its border", async () => {
  for (const bar of [false, true]) {
    const { v } = await openCard(482, bar);
    const min = own(cardOf(v), "th-set-card").find((e) => e[0] === "min_h")?.[1];
    expect([bar, min]).toEqual([bar, FIXED]);
  }
});

test("guard: each page has a view of its own, in the Chat and in a Pinned pane", async () => {
  for (const pinned of [false, true]) {
    const { v, cx } = await openCard(1200);
    if (pinned) { v.pinnedPane = true; v.view = "pinned"; }
    rows(v, cx, 2000);
    report(v, cx, 150);
    for (const page of ["links", "senders"]) {
      v.setPage = page;
      rows(v, cx, 2000, page);
      expect([pinned, page, view(v).h > 150]).toEqual([pinned, page, true]);
      report(v, cx, 90);
      expect([pinned, page, view(v).h]).toEqual([pinned, page, 90]);
    }
    v.setPage = "main";
    cardOf(v);
    expect([pinned, view(v).h]).toEqual([pinned, 150]);
  }
});

test("guard: a size report at zoom 2 is read in design px", async () => {
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  const { v, cx } = await openCard(1200);
  rows(v, cx, 4000);
  report(v, cx, 300);
  expect(view(v).h).toBe(150);
});
