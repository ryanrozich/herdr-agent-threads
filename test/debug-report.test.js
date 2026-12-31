// bun test: the debug report on a long session (TRD-120), on the render harness
// (test/render-harness.js): detail for a bounded run of rows round the view, and a publish
// that threw tried again.
import { test, expect } from "bun:test";

import { draw, scripted, settleRows, setup, state, theme } from "./render-harness.js";

setup();

// A session of n short done turns, drawn.
async function session(n) {
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
    ev.push({ k: "p", o: "human", t: `Prompt ${i}: check order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the order is fine.` }, { k: "d", ts });
  }
  const { v, cx } = await scripted(ev);
  v.debug = false;
  settleRows(v, cx);
  return { v, cx };
}
const report = (v) => { v.report(); return state.shared["threads.debug"].t4; };
// The list draws the rows from start to end, as Herdr asks it to.
const see = (v, cx, start, end) => v.listItems(theme, v.rows(), v.slotsMemo, { start, end }, true, false, cx);
// detail as it is for the rows detailRows names.
const detailOf = (v, { from, to }) => v.rows().slice(from, to).map((r) => v.rowDetail(r)).filter(Boolean);

test("a long session's report gives detail for 400 rows round the view and says which", { timeout: 60000 }, async () => {
  const { v, cx } = await session(1500);
  const n = v.rows().length;
  expect(n).toBeGreaterThan(1500);
  // No list drawn yet: the newest rows.
  v.viewRange = null;
  let rep = report(v);
  expect(rep.detailRows).toEqual({ from: n - 400, to: n, of: n });
  expect(rep.detail).toEqual(detailOf(v, rep.detailRows));
  expect(rep.rows.length).toBe(n);
  expect(rep.sessions[0].turns).toBe(1500);
  // In the middle, at the top and at the end of the list.
  for (const [start, from] of [[700, 505], [2, 0], [n - 10, n - 400]]) {
    see(v, cx, start, start + 10);
    rep = report(v);
    expect(rep.detailRows).toEqual({ from, to: from + 400, of: n });
    expect(rep.detail).toEqual(detailOf(v, rep.detailRows));
    expect(rep.detail.length).toBeLessThanOrEqual(400);
  }
});

test("a short session's report gives detail for every row", async () => {
  const { v, cx } = await session(20);
  draw(v, cx);
  const n = v.rows().length;
  const rep = report(v);
  expect(rep.detailRows).toEqual({ from: 0, to: n, of: n });
  expect(rep.detail).toEqual(detailOf(v, rep.detailRows));
});

test("a publish that threw is made again by the next report", async () => {
  const { v } = await session(3);
  let held;
  let fail = true;
  Object.defineProperty(state.shared, "threads.debug", {
    configurable: true, enumerable: true,
    get: () => held,
    set: (x) => { if (fail) throw new Error("out of memory"); held = x; },
  });
  try {
    // As if nothing was published yet (the harness's draw reports each time).
    v.lastReport = null;
    expect(() => v.report()).toThrow("out of memory");
    fail = false;
    // Nothing on the pane changed since: the same report is published this time.
    expect(report(v).sessions[0].turns).toBe(3);
  } finally {
    delete state.shared["threads.debug"];
  }
});
