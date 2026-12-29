// bun test: an agent message folded to one line over its reply keeps that line when its turn's
// row was built before there was time to shape it. The row is shaped later, where it is
// (reshapeStale), and was then kept for later builds (closedCached) as the turn's only row: the
// next build that took it lost the line. On the render harness, made-up session.
import { expect, test } from "bun:test";
import { dropTimers, fixture, pane, settleRows, setup } from "./render-harness.js";

setup();

const keys = (v) => v.baseRows.map((r) => r.key);

test("a folded agent message keeps its line over the reply after its row was shaped late and the rows are built again", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.debug = false;
  settleRows(v, cx);
  dropTimers(v, cx);
  const was = keys(v);
  const line = v.baseRows.find((r) => r.kind === "afold");
  const row = () => v.baseRows.find((r) => r.kind === "turn" && r.key === line.turnKey);
  expect(row().fold).toBe("folded");
  // A build with no time left to shape rows: the turn's row is in with a blank shape.
  v.unshape(line.turn);
  const { shapeMax } = v;
  v.shapeMax = () => -1;
  v.rowsKey = null;
  v.rows();
  expect(v.staleRows.map((i) => v.baseRows[i].key)).toContain(line.turnKey);
  // Then the time to shape it, where it is.
  v.shapeMax = shapeMax;
  v.reshapeDue = true;
  settleRows(v, cx);
  expect([v.staleRows.length, row().shape === v.shape(line.turn)]).toEqual([0, true]);
  expect(keys(v)).toEqual(was);
  // Every row again, as a new line in the session or a drag back to this width has them built.
  v.rowsKey = null;
  settleRows(v, cx);
  expect(keys(v)).toEqual(was);
});
