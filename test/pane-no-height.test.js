// bun test: a pane Herdr measured as 0 px tall is sized as 0 px tall, and only a pane not
// measured yet as 600 px: the Settings card, the keys sheet and the Inspector's detail, on the
// render harness. Made-up turns only.
import { test, expect } from "bun:test";
import { fixture, frame, pane, scripted, setup } from "./render-harness.js";
import { onOf } from "./render-shared.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// The pane as Herdr measures it, and the height a frame gives the box with this id.
const measure = (v, cx, width, height) => onOf(frame(v, cx), "threads-root", "on_size_change")({ width, height }, cx);
const boxH = (v, cx, id) => {
  const c = frame(v, cx);
  const i = c.findIndex((e) => e[0] === "id" && (e[1] === id || String(e[1]).startsWith(`${id}-main`)));
  return i < 0 ? null : c.slice(i).find((e) => e[0] === "h")?.[1] ?? null;
};
// Before any measure, measured as 0 at once, then 800 px tall and 0 again.
function heights(v, cx, width, read) {
  const out = [read()];
  for (const h of [0, 800, 0]) { measure(v, cx, width, h); out.push(read()); }
  return out;
}

async function chat() {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573;
  return { v, cx };
}
// An Inspector w px wide with a call's detail open, no list measured.
async function inspector(w) {
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }, { k: "u", n: "Bash", id: "toolu_0", in: "bun test", ts: at(1) }, { k: "x", id: "toolu_0", ts: at(2), f: false }, { k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) }];
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.width = w; v.paneW = w;
  v.enterTraj();
  v.trajPane = false;
  v.tlHidden = true;
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  return { v, cx };
}

test("the Settings card's rows get no room in a pane measured as 0 px tall, and a 600 px pane's before any measure", async () => {
  const { v, cx } = await chat();
  v.action("settings", cx);
  const [before, zero, tall, again] = heights(v, cx, 573, () => boxH(v, cx, "th-set-body"));
  // 600 px less the top band, the strip under the card and the head and foot, as in a pane of 600.
  expect([before, zero, tall, again]).toEqual([600 - 32 - 160 - 82, 0, 800 - 32 - 160 - 82, 0]);
});

test("the keys sheet has its least height in a pane measured as 0 px tall", async () => {
  const { v, cx } = await chat();
  v.action("keys", cx);
  const [before, zero, tall, again] = heights(v, cx, 573, () => boxH(v, cx, "th-keys"));
  expect(before).toBeGreaterThan(400);
  expect(tall).toBeGreaterThan(before);
  expect([zero, again]).toEqual([120, 120]);
});

test("the Inspector's detail, under the list or beside it, is laid out for the least height in a pane measured as 0 px tall", async () => {
  const under = await inspector(600);
  expect(heights(under.v, under.cx, 600, () => boxH(under.v, under.cx, "th-traj-detail"))).toEqual([252, 140, 300, 140]);
  // Beside the list the box fills its row: the buttons have a line of their own only where it is tall.
  const beside = await inspector(1000);
  expect(heights(beside.v, beside.cx, 1000, () => frame(beside.v, beside.cx).some((e) => e[0] === "id" && e[1] === "th-traj-detail-buttons"))).toEqual([true, false, true, false]);
});
