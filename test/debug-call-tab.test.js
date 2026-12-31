// bun test: the debug report's traj.call (main.js callReport) with no row to ask for its tabs: the tab
// it names is the one a call opens on, and one the reader picked goes first. Made-up calls only.
import { expect, test } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";

setup();

test("with no row there the debug report names the tab a call opens on, or the one picked", async () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Run the checks", ts: at(0) }, { k: "u", n: "Bash", id: "toolu_0", in: "bun test", ts: at(1) }, { k: "x", id: "toolu_0", ts: at(2), f: false }, { k: "t", t: "All done." }, { k: "d", ms: 3000, ts: at(3) }]);
  Object.assign(v, { width: 960, paneW: 960, rootH: 720, tlistH: 526 });
  v.enterTraj();
  v.tdetail = true;
  const row = v.ledgerRows().find((r) => r.tool);
  v.tsel = row.key;
  frame(v, cx);
  expect(v.dwant?.id).toBe("toolu_0");
  expect([v.callReport().tab, v.callReport(row).tab]).toEqual(["summary", "summary"]);
  v.dtab = "result";
  expect(v.callReport().tab).toBe("result");
});
