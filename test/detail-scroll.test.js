// bun test: a call's Output and Input in the Inspector's detail scroll down as well as sideways.
// What Herdr does with an area is not in the harness: in Herdr 0.1.21 on Linux one made with
// overflow_scrollbar() scrolls sideways only, and one with overflow_scroll() both ways.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { callView } from "../mods/agent-threads/detail.js";
import { frame, ownOf, scripted, setup } from "./render-harness.js";

setup();

// Herdr's Scrollbar elements as they are made: [which, the area's id].
const bars = [];
const { Scrollbar } = await import("gpui-base");
const was = { ...Scrollbar };
beforeAll(() => { for (const way of ["vertical", "horizontal"]) Scrollbar[way] = (id) => { bars.push([way, id]); return was.vertical(id); }; });
afterAll(() => { delete Scrollbar.horizontal; Object.assign(Scrollbar, was); });
const barsOf = (v, cx) => { bars.length = 0; frame(v, cx); return [...bars]; };

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const LINES = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n");

for (const [place, width, own, dock] of [["under the list", 600, false, "right"], ["at its right", 960, true, "right"], ["along the bottom", 1213, true, "bottom"]]) {
  for (const tab of ["result", "input"]) {
    test(`the detail ${place} scrolls a long ${tab === "input" ? "input" : "output"} down and sideways`, async () => {
      const { v, cx } = await scripted([{ k: "p", o: "human", t: "Print it", ts: at(0) }, { k: "u", n: "Bash", id: "toolu_1", in: "print", ts: at(1) },
        { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: at(9) }]);
      Object.assign(v, { debug: false, width, paneW: width });
      v.enterTraj();
      Object.assign(v, { trajPane: own, trajDock: dock, rootH: 720, tlistH: 526, tdetail: true, dtab: tab });
      for (let k = 0; k < 2; k++) { v.tsel = v.ledgerRows().find((r) => r.tool).key; frame(v, cx); }
      const e = { st: "ok", input: LINES, whole: LINES, wholeLen: LINES.length, out: LINES, lines: 60, err: false };
      v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
      const c = frame(v, cx);
      const id = c.find((x) => x[0] === "id" && String(x[1]).startsWith("th-traj-detail-scroll"))[1];
      expect(ownOf(c, id).map((x) => x[0]).filter((n) => n.startsWith("overflow"))).toEqual(["overflow_scroll"]);
      // Its two bars are drawn beside it from the first turn of the wheel, which asks for one frame.
      expect(barsOf(v, cx)).toEqual([]);
      let asked = 0;
      const wheel = ownOf(c, id).find((x) => x[0] === "on_scroll_wheel")[1];
      for (let k = 0; k < 2; k++) wheel({}, { ...cx, notify: () => { asked++; } });
      expect(asked).toBe(1);
      expect(barsOf(v, cx)).toEqual([["vertical", id], ["horizontal", id]]);
      // They go with the area: on another tab, and back here, none until the wheel turns again.
      v.dtab = "timing";
      expect(barsOf(v, cx)).toEqual([]);
      v.dtab = tab;
      expect(barsOf(v, cx)).toEqual([]);
      wheel({}, cx);
      expect(barsOf(v, cx).length).toBe(2);
      v.tdetail = false;
      frame(v, cx);
      v.tdetail = true;
      expect(barsOf(v, cx)).toEqual([]);
    });
  }
}
