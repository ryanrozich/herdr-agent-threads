// bun test: a long chat's column takes the pane's width when the divider is let go, where
// Herdr reports the button's release (on_window_mouse_up, Herdr 0.1.18 and later), and after
// the pause where it does not. Render harness (test/render-harness.js), made-up sessions only.
import { test, expect } from "bun:test";
import { draw, H, handlerAfterId, rec, scripted, settleRows, setup, stubHas } from "./render-harness.js";
import { columnWidth, REWRAP_PAUSE_MS, RELEASE_GRACE_MS, resizing } from "../mods/agent-threads/ui.js";

setup();

// A long session over three days: prompts, replies, each turn done.
async function longSession(n) {
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1 + Math.floor((i * 3) / n), 8, 0) + (i % Math.ceil(n / 3)) * 60000).toISOString();
    ev.push({ k: "p", o: "human", t: `Prompt ${i}: check the cart total for order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the totals round per line, so the cart is off by a cent.` }, { k: "d", ts });
  }
  return scripted(ev);
}

test("a resize is over at the release where Herdr reports one, and after the pause where it does not", () => {
  const t = 1_000_000;
  // No release signal (an older Herdr, or none has come): the pause alone.
  expect(resizing(t, t - 400)).toBe(true);
  expect(resizing(t, t - 400, null)).toBe(true);
  expect(resizing(t, t - REWRAP_PAUSE_MS)).toBe(false);
  expect(resizing(t, undefined)).toBe(false);
  // A release after the last size change, or up to RELEASE_GRACE_MS before it (the frame
  // that lays out the last move comes after the release): over at once.
  expect(resizing(t, t - 400, t - 300)).toBe(false);
  expect(resizing(t, t - 5, t - 5)).toBe(false);
  expect(resizing(t, t - 5, t - 5 - RELEASE_GRACE_MS)).toBe(false);
  // A size change well after the last release is a new resize (the next drag, a key).
  expect(resizing(t, t - 5, t - 6 - RELEASE_GRACE_MS)).toBe(true);
  expect(resizing(t, t - 5, t - 60_000)).toBe(true);
  // Still for the pause: over, whatever the release.
  expect(resizing(t, t - REWRAP_PAUSE_MS - 1, t - 60_000)).toBe(false);
});

test("where Herdr reports the button's release, a held column takes the pane's width at the release, not after the pause", async () => {
  const { v, cx } = await longSession(60);
  v.debug = false;
  stubHas.add("on_window_mouse_up");
  try {
    const frameOf = () => { H.rec = []; v.render(cx); const c = rec; H.rec = null; return c; };
    const size = (w) => handlerAfterId(frameOf(), "threads-root", "on_size_change")({ width: w, height: 800 }, cx);
    const col = (w) => columnWidth(w, v.prefs.textSize, v.chars());
    size(540);
    settleRows(v, cx);
    for (const w of [440, 360]) {
      v.rewrapMs = 400;
      const key = v.rowsKey;
      const was = v.width;
      size(w);
      draw(v, cx);
      expect(v.widthHeld).toBe(true);
      expect(v.width).toBe(was);
      // The release: asked of the left button, and it asks for a draw.
      const c = frameOf();
      const up = c.find((x) => x[0] === "on_window_mouse_up");
      expect(up[1]).toBe("left");
      const asked = [];
      up.at(-1)({}, { ...cx, notify: () => asked.push(1) });
      expect(asked.length).toBe(1);
      draw(v, cx);
      expect(v.widthHeld).toBe(false);
      expect(v.width).toBeCloseTo(col(w), 6);
      settleRows(v, cx);
      expect(v.rowsKey).not.toBe(key);
      // The next drag starts well after this release.
      v.dragUpAt -= 5000;
    }
    // The last move's size change, laid out just after the release, is taken at once too.
    v.rewrapMs = 400;
    size(440);
    draw(v, cx);
    expect(v.widthHeld).toBe(true);
    // The clock is held here, so the time a frame takes to render cannot move a case across
    // the grace.
    const now = Date.now;
    let clock = now();
    Date.now = () => clock;
    try {
      frameOf().find((x) => x[0] === "on_window_mouse_up").at(-1)({}, cx);
      clock += RELEASE_GRACE_MS;
      size(300);
      expect(v.widthHeld).toBe(false);
      expect(v.width).toBeCloseTo(col(300), 6);
      // One past the grace is a new resize: the column is held again.
      settleRows(v, cx);
      v.rewrapMs = 400;
      clock = v.dragUpAt + RELEASE_GRACE_MS + 1;
      size(280);
      draw(v, cx);
      expect(v.widthHeld).toBe(true);
      expect(v.width).toBeCloseTo(col(300), 6);
    } finally { Date.now = now; }
    v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 50;
    draw(v, cx);
    expect(v.widthHeld).toBe(false);
    // A release with nothing held asks for no draw.
    const asked = [];
    frameOf().find((x) => x[0] === "on_window_mouse_up").at(-1)({}, { ...cx, notify: () => asked.push(1) });
    expect(asked).toEqual([]);
  } finally { stubHas.delete("on_window_mouse_up"); }
});

test("on a Herdr with no release signal the mod asks for none and the pause ends the hold", async () => {
  const { v, cx } = await longSession(60);
  v.debug = false;
  const frameOf = () => { H.rec = []; v.render(cx); const c = rec; H.rec = null; return c; };
  const c = frameOf();
  expect(c.some((x) => x[0] === "on_window_mouse_up")).toBe(false);
  handlerAfterId(c, "threads-root", "on_size_change")({ width: 540, height: 800 }, cx);
  settleRows(v, cx);
  v.rewrapMs = 400;
  const was = v.width;
  handlerAfterId(frameOf(), "threads-root", "on_size_change")({ width: 440, height: 800 }, cx);
  draw(v, cx);
  expect(v.widthHeld).toBe(true);
  expect(v.dragUpAt).toBe(undefined);
  v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 50;
  draw(v, cx);
  expect(v.widthHeld).toBe(false);
  expect(v.width).not.toBe(was);
});
