// bun test: what a render shows until a timer ends it is shown only once that timer is asked
// for: the opening's quiet tick, the flash on a landed turn and the draw-error notice. Herdr
// stops a draw at any call, with no catch and no finally, so the stop here is an error thrown
// from one timer call, before or after its timer is registered. On the render harness
// (test/render-harness.js).
import { test, expect, setSystemTime } from "bun:test";

import { draw, fixture, frame, openingPane, pane, setup } from "./render-harness.js";

setup();

const drawnText = (calls) => calls.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x).join("\n");

const STOP = new Error("stopped by Herdr");

// Runs fn with the nth timer call inside it stopped. registered: the stopped call keeps its
// timer, as Herdr 0.1.18 does; without it the timer is lost.
function stopAtAsk(cx, nth, registered, fn) {
  const after = cx.timer.after;
  let n = 0;
  cx.timer.after = function (...a) {
    if (++n !== nth) return after.apply(this, a);
    if (registered) after.apply(this, a);
    throw STOP;
  };
  try { fn(); return false; } catch (e) {
    if (e !== STOP) throw e;
    return true;
  } finally { cx.timer.after = after; }
}

for (const registered of [false, true]) {
  const how = registered ? "kept" : "lost";

  test(`a draw stopped at the opening's quiet tick, its timer ${how}: the next draw asks again and the loading state paints when the quiet time ends`, async () => {
    // The clock stands still, so the quiet time ends only where the test moves it.
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    try {
      const { v, cx } = await openingPane(fixture("--busy", "130"));
      const o = v.opening;
      o.tick = false;
      cx.timers = [];
      const stopped = stopAtAsk(cx, 1, registered, () => v.openTick(cx));
      if (stopped) v.renderOpen = true;
      expect(stopped).toBe(true);
      expect(Boolean(o.tick)).toBe(false);
      // Herdr's watch draw, still inside the quiet time.
      expect(drawnText(frame(v, cx))).not.toContain("Reading this session");
      expect(o.tick).toBe(true);
      let notified = 0;
      cx.notifyHook = () => { notified++; };
      setSystemTime(new Date(t0 + 310));
      cx.flush(310, 1);
      cx.notifyHook = null;
      expect(notified).toBeGreaterThan(0);
      expect(drawnText(frame(v, cx))).toContain("Reading this session");
    } finally { setSystemTime(); }
  });

  for (const nth of [1, 2, 3]) {
    test(`a flash stopped at its timer call ${nth} of 3, that timer ${how}, leaves no tint`, async () => {
      const { v, cx } = await pane(fixture("--extra", "4"));
      cx.timers = [];
      expect(stopAtAsk(cx, nth, registered, () => v.flashTurn("0:2", cx))).toBe(true);
      // In the order they fall due.
      for (const x of cx.timers.splice(0).sort((a, b) => a.ms - b.ms)) x.fn(cx);
      expect(v.flash ?? null).toBe(null);
    });

    test(`an earlier flash still ends when the next one is stopped at its timer call ${nth} of 3, that timer ${how}`, async () => {
      const { v, cx } = await pane(fixture("--extra", "4"));
      cx.timers = [];
      v.flashTurn("0:1", cx);
      cx.flush(140);
      expect(v.flash).toMatchObject({ key: "0:1", on: true });
      expect(stopAtAsk(cx, nth, registered, () => v.flashTurn("0:2", cx))).toBe(true);
      for (const x of cx.timers.splice(0).sort((a, b) => a.ms - b.ms)) x.fn(cx);
      expect(v.flash ?? null).toBe(null);
    });
  }

  test(`a draw stopped at the draw-error notice's timer, that timer ${how}: the next draw says it again and it is taken down`, async () => {
    const { v, cx } = await pane(fixture("--extra", "4"));
    v.debug = false;
    draw(v, cx);
    cx.timers = [];
    v.drawFailed(new Error("made-up failure"), { kind: "you", key: "you:0:1" });
    const say = v.say;
    let stopped = false;
    v.say = function (...a) {
      if (stopped) return say.apply(this, a);
      stopped = stopAtAsk(cx, 1, registered, () => say.apply(this, a));
      throw STOP;
    };
    expect(() => v.render(cx)).toThrow(STOP);
    v.renderOpen = true;
    expect(stopped).toBe(true);
    expect(v.toast ?? null).toBe(null);
    v.render(cx);
    v.say = say;
    expect(v.toast?.text).toContain("Part of a turn could not be drawn");
    cx.flush(5000);
    expect(v.toast).toBe(null);
  });
}

test("a late frame that runs the flash's timers in the order they were asked for leaves no tint", async () => {
  const { v, cx } = await pane(fixture("--extra", "4"));
  cx.timers = [];
  v.flashTurn("0:2", cx);
  expect(cx.timers.map((x) => x.ms)).toEqual([1440, 180, 140]);
  cx.flush(1440);
  expect(v.flash ?? null).toBe(null);
});
