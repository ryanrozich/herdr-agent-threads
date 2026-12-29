// bun test: a draw that finds the terminal's program or status changed looks the session up after
// the draw, not in it. A lookup ends by asking for a draw (notify), which Herdr refuses while one
// is under way, and one answered at once ended inside the draw that started it. Made-up sessions.
import { expect, test } from "bun:test";
import { draw, fixture, pane, setup, state } from "./render-harness.js";

setup();

async function changed(change) {
  const { v, cx } = await pane(fixture("--only", "2"));
  draw(v, cx);
  cx.flush();
  draw(v, cx);
  let drawing = false;
  const inDraw = [];
  const looks = { now: 0, inDraw: 0 };
  const { resolve } = v;
  v.resolve = function (c) { looks.now++; if (drawing) looks.inDraw++; return resolve.call(this, c); };
  cx.notifyHook = () => { if (drawing) inDraw.push("notify"); };
  change();
  drawing = true;
  draw(v, cx);
  drawing = false;
  const before = looks.now;
  cx.flush(0, 1);
  return { inDraw, looks, before, after: looks.now };
}

test("a status change seen by a draw is looked up right after it, with nothing started inside", async () => {
  const r = await changed(() => { state.terminals[0].status = "working"; });
  expect([r.inDraw, r.looks.inDraw, r.before]).toEqual([[], 0, 0]);
  expect(r.after).toBeGreaterThan(0);
});

test("a program change seen by a draw is looked up right after it, with nothing started inside", async () => {
  const r = await changed(() => { state.terminals = []; });
  expect([r.inDraw, r.looks.inDraw, r.before]).toEqual([[], 0, 0]);
  expect(r.after).toBeGreaterThan(0);
});
