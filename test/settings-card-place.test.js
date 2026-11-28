// bun test: the settings card is held to the pane by its top and bottom. The card sits in a
// place (th-set-place) set absolute in the pane with a top and a bottom, and the card, its
// body and the body's bar strip shrink (min_h 0) when the place is shorter than the height
// worked out from the pane's measured height (rootH). So a rootH larger than the pane can no
// longer push the card or its foot past the pane's bottom: the rows scroll inside what is left.
// On the render harness (test/render-harness.js): its calls are a flat list, so a test reads
// an element's own calls, from its id to the next id. The harness lays nothing out; the test
// with a too-large rootH works the card's bottom out from those calls, the way flex layout
// would (cardBottom).
import { test, expect } from "bun:test";

import { fixture, frame, H, handlerAfterId, makeCx, pane, rec, settle, setup, theme, Threads, unsliced } from "./render-harness.js";

setup();

const FIXED = 40 + 40 + 2; // the head, the foot and the card's border
const cardOf = (v) => { H.rec = []; v.settingsCard(theme); const c = rec; H.rec = null; return c; };
// An element's own calls: from its id to the next id.
const own = (c, id) => {
  const at = c.findIndex((e) => e[0] === "id" && e[1] === id);
  if (at < 0) return null;
  const end = c.findIndex((e, j) => j > at && e[0] === "id");
  return c.slice(at, end < 0 ? c.length : end);
};
const arg = (calls, name) => calls?.find((e) => e[0] === name)?.[1];
const has = (calls, name) => Boolean(calls?.some((e) => e[0] === name));
const bodyId = (c) => c.find((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-"))?.[1];

async function openCard(h = 800) {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573; v.rootH = h;
  v.action("settings", cx);
  // The rows, measured: taller than any pane here, so the body scrolls.
  handlerAfterId(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 2000, width: 400 }, cx);
  return { v, cx };
}

// Where the card ends in a pane realH tall, from its calls, as flex layout places it: the
// place runs from its top to realH less its bottom; the card is as tall as its head, body and
// foot (body at its h), and no taller than the place (it shrinks, min_h 0, max_h 100%).
function cardBottom(c, realH) {
  const place = own(c, "th-set-place");
  const top = arg(place, "top");
  const placeH = Math.max(0, realH - arg(place, "bottom") - top);
  const card = own(c, "th-set-card");
  const shrinks = arg(card, "flex_shrink") === 1 && arg(card, "min_h") === 0 && arg(card, "max_h") === "100%";
  const want = FIXED + arg(own(c, bodyId(c)), "h");
  return top + (shrinks ? Math.min(want, placeH) : want);
}

test("the card sits in a place held to the pane by its top and bottom, and it, its body and its bar strip shrink", async () => {
  const { v } = await openCard(800);
  const c = cardOf(v);
  const place = own(c, "th-set-place");
  // The place: absolute, under the icons, 12 px from the right edge, the card's width, and a
  // bottom; no listeners of its own, so a press under a short card reaches the clear layer.
  expect(place.map((e) => e[0])).toEqual(["id", "absolute", "top", "right", "w", "bottom"]);
  expect([arg(place, "top"), arg(place, "right"), arg(place, "w"), arg(place, "bottom")]).toEqual([32, 12, 440, 160]);
  const card = own(c, "th-set-card");
  // The card is no longer placed on its own: it fills the place's width and shrinks to it.
  expect(has(card, "absolute") || has(card, "top") || has(card, "w")).toBe(false);
  expect([arg(card, "flex_shrink"), arg(card, "min_h"), arg(card, "max_h")]).toEqual([1, 0, "100%"]);
  // The body: its height as before, but it may shrink (min_h 0), and no flex_none holds it.
  const body = own(c, bodyId(c));
  expect([arg(body, "flex_shrink"), arg(body, "min_h"), arg(body, "h")]).toEqual([1, 0, 800 - 32 - 160 - FIXED]);
  expect(has(body, "flex_none")).toBe(false);
  // The head and foot keep their height.
  expect(has(own(c, "th-set-foot"), "flex_none")).toBe(true);
  // With Herdr's Scrollbar and its mode, the strip around the body shrinks the same way.
  H.stubHas.add("mode");
  const { v: vb } = await openCard(800);
  expect(vb.cardBar).toBe(true);
  const cb = cardOf(vb);
  // The strip is built inside the card's chain, after the head: its calls up to the body's child.
  const calls = own(cb, "th-set-card");
  const r = calls.findIndex((e) => e[0] === "relative");
  const strip = calls.slice(r, calls.findIndex((e, j) => j > r && e[0] === "child"));
  expect(strip.map((e) => e[0])).toEqual(["relative", "flex_shrink", "min_h", "h", "on_size_change"]);
  expect([arg(strip, "flex_shrink"), arg(strip, "min_h"), arg(strip, "h")]).toEqual([1, 0, 800 - 32 - 160 - FIXED]);
});

test("the place's bottom: the strip of list under the card, the room over the status line, or the 12 px gap", async () => {
  const { v } = await openCard(800);
  const bottom = (h) => { v.rootH = h; return arg(own(cardOf(v), "th-set-place"), "bottom"); };
  const top = () => arg(own(cardOf(v), "th-set-place"), "top");
  // From 514 px up the card leaves the 160 px strip; under 390 px it ends 12 px over the
  // status line (24 px); in a very short pane 12 px over the bottom, the card moved up.
  expect([bottom(800), bottom(514)]).toEqual([160, 160]);
  expect(bottom(390)).toBe(24 + 12);
  expect(bottom(224)).toBe(12);
  expect([bottom(110), top()]).toEqual([12, 110 - 12 - FIXED]);
  // In every pane from 94 to 900 px, the place holds the head, the body as drawn and the
  // foot: the card fits it exactly or with room left.
  for (let h = 94; h <= 900; h++) {
    v.rootH = h;
    const c = cardOf(v);
    const p = own(c, "th-set-place");
    const room = h - arg(p, "top") - arg(p, "bottom");
    expect([h, FIXED + arg(own(c, bodyId(c)), "h") <= room]).toEqual([h, true]);
  }
});

test("a measured height larger than the pane: the card still ends at the pane, where it ran past before", async () => {
  // The pane is 400 px, but rootH says 1200 (a size that went stale, or one Herdr gave for a
  // box larger than what shows).
  const realH = 400;
  const { v } = await openCard(1200);
  const c = cardOf(v);
  const body = arg(own(c, bodyId(c)), "h");
  // The height from rootH alone: the head, a body for 1200 px and the foot, far past 400.
  expect(32 + FIXED + body).toBeGreaterThan(realH);
  // In the place, it ends 160 px over the pane's bottom (the strip rootH asks for), inside it.
  expect(cardBottom(c, realH)).toBe(realH - 160);
  expect(cardBottom(c, realH)).toBeLessThanOrEqual(realH);
  // Even with a rootH ten times the pane's height.
  v.rootH = 4000;
  expect(cardBottom(cardOf(v), realH)).toBeLessThanOrEqual(realH);
});

test("the card scrolls by the view's own height once it is measured, not by the one worked out from rootH", async () => {
  const { v, cx } = await openCard(1200);
  const c = cardOf(v);
  const worked = arg(own(c, bodyId(c)), "h");
  expect(v.cardView().view.h).toBe(worked);
  // Herdr reports the view held in by the place: 150 px.
  const view = c.filter((e) => e[0] === "on_size_change").map((e) => e.at(-1)).find((f) => f.name === "view");
  view({ height: 150, width: 400 }, cx);
  cardOf(v);
  expect(v.cardView().view.h).toBe(150);
  // A page down moves the view by about that view, not by the height from rootH.
  v.action("settingsScroll:pagedown", cx);
  expect(v.cardView().view.y).toBeGreaterThan(0);
  expect(v.cardView().view.y).toBeLessThanOrEqual(150);
  // The wheel stops at the rows' end less that view.
  const wheel = handlerAfterId(cardOf(v), bodyId(cardOf(v)), "on_scroll_wheel");
  wheel({ delta: { y: -5000 }, position: { x: 1, y: 1 } }, cx);
  expect(v.cardView().view.y).toBe(2000 - 150);
  // A new opening starts with no measured view.
  v.action("settings", cx);
  v.action("settings", cx);
  expect(v.cardViewH).toEqual({});
});

test("a Trajectory pane draws its card in the same place, and in a pane shorter than rootH says it still ends inside", async () => {
  (await pane(fixture("--extra", "3"))).v.close();
  const state = H.state;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const b = unsliced(new Threads());
  const cb = makeCx();
  b.init(state.props, cb);
  await settle(b);
  state.props = props;
  b.width = 598; b.paneW = 598; b.rootH = 900;
  expect(b.trajPane).toBe(true);
  b.action("settings", cb);
  expect(b.settingsOpen).toBe(true);
  const c = frame(b, cb);
  expect(own(c, "th-set-place")).not.toBeNull();
  handlerAfterId(c, "th-set-rows-main", "on_size_change")({ height: 730, width: 400 }, cb);
  const c2 = frame(b, cb);
  expect(cardBottom(c2, 300)).toBeLessThanOrEqual(300);
  b.close();
});
