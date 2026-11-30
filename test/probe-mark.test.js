// bun test: the probe's mark on a row (probeOk, main.js probeList's walk) says its part was
// found measured under the layout's stamp, so the walk passes it over. A row given a new shape
// in place (reshapeStale) is a new row: it does not carry the mark of the shape it replaced,
// or its new part would never be measured and the opening would wait on it.
import { test, expect } from "bun:test";
import { fixture, pane, settleRows, setup } from "./render-harness.js";

setup();

test("a row reshaped in place does not keep its old shape's probe mark", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  settleRows(v, cx);
  const i = v.baseRows.findIndex((r) => r.kind === "turn" && !r.live && r.shape?.md != null);
  expect(i).toBeGreaterThanOrEqual(0);
  const r = v.baseRows[i];
  const stamp = "a stamp of the layout";
  v.baseRows[i] = { ...r, probeOk: stamp };
  // New sender rules: every row's shape is made again, in place.
  v.sendersVer++;
  v.staleRows = [i];
  v.shapeInView = () => {};
  v.shapeBudget = 1e6;
  v.shapeSpent = 0;
  expect(v.reshapeStale("idle")).toBe(true);
  const nr = v.baseRows[i];
  expect(nr.turn).toBe(r.turn);
  expect(nr.shape).not.toBe(r.shape);
  expect(nr.probeOk).not.toBe(stamp);
});
