// bun test: a detail under the Inspector's list is no taller than the room the two share
// (ledger.js detailUnder, trajview.js underRoom and noteRoom), on the render harness. Made-up
// calls only.
import { test, expect } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";
import { callView, detailButtons } from "../mods/agent-threads/detail.js";
import { detailUnder, LEDGER_ROW, DETAIL_UNDER_FLOOR } from "../mods/agent-threads/ledger.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const out = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const entry = (n) => ({ st: "ok", input: "bun test", whole: "bun test", wholeLen: 8, out: out(n), lines: n, err: false });
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
// The height the frame gave the detail's box, and the list box's size callback.
const boxH = (c) => c.slice(idx(c, "th-traj-detail")).find((e) => e[0] === "h")?.[1] ?? null;
const sized = (c, cx, h) => c.slice(idx(c, "th-traj-listbox")).find((e) => e[0] === "on_size_change").at(-1)({ width: 600, height: h }, cx);

// An Inspector 600 px wide (the detail goes under the list) in a pane rootH px tall, the detail
// closed, on a turn of one reply and three calls.
async function pane(rootH) {
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }];
  for (let i = 0; i < 3; i++) ev.push({ k: "u", n: "Bash", id: `toolu_${i}`, in: "bun test", ts: at(i + 1) }, { k: "x", id: `toolu_${i}`, ts: at(i + 1.5), f: false });
  ev.push({ k: "t", t: "All done." }, { k: "d", ms: 9000, ts: at(9) });
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.rootH = rootH;
  v.tdetail = false;
  // No timeline, but in the test that shows one: it comes and goes by the list's height.
  v.tlHidden = true;
  const call = v.ledgerRows().find((r) => r.tool);
  const reply = v.ledgerRows().find((r) => !r.tool && r.kind !== "trh");
  return { v, cx, call, reply };
}
// The list measured h px tall, then the detail opened on a row.
function open(v, cx, row, listH) {
  v.tsel = row.key;
  sized(frame(v, cx), cx, listH);
  v.tdetail = true;
  let c = frame(v, cx);
  if (row.tool && v.dwant?.key) { v.calls.set(v.dwant.key, { ...entry(40), view: callView(entry(40), true) }); c = frame(v, cx); }
  return c;
}

test("the height of a detail under the list: 42% of the pane from 140 to 300 px, and no more than the room", () => {
  // Room to spare, or not measured yet: as before.
  expect([detailUnder(720), detailUnder(720, 600), detailUnder(500, 400), detailUnder(200, 400), detailUnder(600, null)]).toEqual([300, 300, 210, 140, 252]);
  // The list keeps one row where the detail still has its floor.
  expect(detailUnder(300, 150)).toBe(150 - LEDGER_ROW);
  expect(detailUnder(300, 120)).toBe(120 - LEDGER_ROW);
  expect(detailUnder(300, DETAIL_UNDER_FLOOR + LEDGER_ROW)).toBe(DETAIL_UNDER_FLOOR);
  // Under that the detail takes the room, and never more than it.
  expect([detailUnder(300, 100), detailUnder(300, 90), detailUnder(300, 60), detailUnder(300, 0), detailUnder(300, -5)]).toEqual([90, 90, 60, 0, 0]);
  for (let room = 0; room <= 400; room += 7) expect(detailUnder(300, room)).toBeLessThanOrEqual(room);
});

test("A call's detail opened where the list and the detail share 120 px is whole inside the pane", async () => {
  const { v, cx, call } = await pane(250);
  const c = open(v, cx, call, 120);
  const h = boxH(c);
  expect(h).toBe(120 - LEDGER_ROW);
  expect(h).toBeLessThanOrEqual(120);
  // Its buttons go by the height it has, so the text under the tabs keeps its lines and scrolls.
  expect(detailButtons(h, 600)).not.toBe("line");
  expect(idx(c, "th-traj-detail-copy")).toBeLessThan(c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll")));
  // The list's next size (the room less the detail) changes nothing.
  sized(c, cx, 120 - h);
  expect(boxH(frame(v, cx))).toBe(h);
});

test("A row with no call has the same height for its detail", async () => {
  const { v, cx, reply } = await pane(250);
  expect(boxH(open(v, cx, reply, 120))).toBe(120 - LEDGER_ROW);
});

test("A detail with room to spare is as tall as before", async () => {
  for (const [rootH, listH, want] of [[720, 600, 300], [500, 380, 210], [300, 200, 140]]) {
    const { v, cx, call } = await pane(rootH);
    expect([rootH, boxH(open(v, cx, call, listH))]).toEqual([rootH, want]);
  }
});

test("A detail drawn before any list was measured is as tall as before", async () => {
  const { v, cx, call } = await pane(250);
  v.tsel = call.key;
  v.tdetail = true;
  expect(boxH(frame(v, cx))).toBe(140);
});

test("A pane made shorter with the detail open keeps the detail inside it, and taller gives it back", async () => {
  const { v, cx, call } = await pane(500);
  let c = open(v, cx, call, 380);
  expect(boxH(c)).toBe(210);
  sized(c, cx, 170);
  c = frame(v, cx);
  // 250 px less of pane is 250 px less of room, 130 px for the two: in that layout the list,
  // under a detail of 210 px, has no height left.
  v.rootH = 250;
  sized(c, cx, 0);
  c = frame(v, cx);
  expect(boxH(c)).toBe(130 - LEDGER_ROW);
  sized(c, cx, LEDGER_ROW);
  c = frame(v, cx);
  expect(boxH(c)).toBe(130 - LEDGER_ROW);
  // Shorter again: the room is 80 px, the detail's alone, and the list has none.
  v.rootH = 200;
  sized(c, cx, 0);
  c = frame(v, cx);
  expect(boxH(c)).toBe(80);
  // And back: the list's height comes after the pane's here, as Herdr may give them.
  v.rootH = 500;
  c = frame(v, cx);
  sized(c, cx, 380 - boxH(c));
  c = frame(v, cx);
  expect(boxH(c)).toBe(210);
});

test("A pane that loses all its height and gets it back has its detail as it was, inside the pane", async () => {
  const { v, cx, call } = await pane(250);
  let c = open(v, cx, call, 120);
  expect(boxH(c)).toBe(120 - LEDGER_ROW);
  v.rootH = 0;
  sized(c, cx, 0);
  c = frame(v, cx);
  expect(boxH(c)).toBe(0);
  sized(c, cx, 0);
  c = frame(v, cx);
  // Back: a detail as tall as before leaves the list its row.
  v.rootH = 250;
  expect(boxH(frame(v, cx))).toBe(120 - LEDGER_ROW);
});

test("A detail first drawn over a list with no height gives the list a row", async () => {
  const { v, cx, call } = await pane(250);
  v.tsel = call.key;
  v.tdetail = true;
  const c = frame(v, cx);
  expect(boxH(c)).toBe(140);
  sized(c, cx, 0);
  expect(boxH(frame(v, cx))).toBe(140 - LEDGER_ROW);
});

test("With the timeline shown, the room is what is left under it", async () => {
  const { v, cx, call } = await pane(700);
  v.tlHidden = false;
  v.tsel = call.key;
  // The list with no timeline above it, then with one: 98 px less.
  sized(frame(v, cx), cx, 600);
  let c = frame(v, cx);
  expect(idx(c, "th-timeline")).toBeGreaterThan(-1);
  sized(c, cx, 502);
  v.tdetail = true;
  c = frame(v, cx);
  expect(boxH(c)).toBe(294);
  sized(c, cx, 502 - 294);
  c = frame(v, cx);
  // A pane 400 px shorter leaves 102 px under the timeline for the two: the detail has its 90 px floor.
  v.rootH = 300;
  sized(c, cx, 0);
  expect(boxH(frame(v, cx))).toBe(90);
});
