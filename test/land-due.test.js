// bun test: a jump in the Chat (Home, a rail tick, a turn picked in the Inspector) whose list
// Herdr stops before it was laid out at the new place goes there still (landdue.js), and not back
// to the rows the reader left.
import { afterEach, expect, test } from "bun:test";
import { fixture, H, pane, setup, theme } from "./render-harness.js";

setup();
const real = performance.now;
afterEach(() => { performance.now = real; H.listWindow = null; });

// A Chat at its newest turn that has just landed a jump to a turn far above (its first one, as Home asks for it).
async function jumped(how = "center", key = "0:1", more = {}) {
  const { v, cx } = await pane(fixture("--extra", "12"));
  for (let k = 0; k < 50; k++) { v.render(cx); cx.flush(0); }
  const rows = v.rows();
  const first = rows.findIndex((r) => r.key === key);
  const old = { start: rows.length - 4, end: rows.length };
  // Herdr lays the draw that lands the jump out where the list was.
  H.listWindow = (n) => ({ start: Math.max(0, n - 4), end: n });
  const laid = (range) => v.listItems(theme, v.rows(), v.slotsMemo, range, false, false, cx);
  laid(old);
  v.follow = false;
  v.scrollTo = { key, how, flash: true, ...more, until: Date.now() - 1, opened: true, held: true, person: true };
  v.render(cx);
  expect([v.scrollTo, first >= 0, first < old.start]).toEqual([null, true, true]);
  const stop = () => { v.bottomShown = false; v.rowCut({ key: rows[first].key, lite: false }); return v.scrollTo; };
  // The place on screen kept for the list made again: this row where it was, and no jump asked for.
  const stays = (i) => expect([stop(), v.landLate]).toEqual([null, expect.objectContaining({ key: rows[i].key, y: v.stay.headY })]);
  return { v, cx, rows, first, old, laid, stop, stays };
}

for (const how of ["center", "top", "head"]) test(`a list stopped before it was laid out at a jump's place goes there (${how})`, async () => {
  const { v, rows, old, laid, stop } = await jumped(how);
  // The layout before the jump's own ask, 16 ms on, still has the place the reader left.
  laid(old);
  expect(v.topKey).toBe(rows[old.start].key);
  expect(stop()).toEqual({ key: "0:1", how, flash: true });
}, 60000);

test("stopped while Herdr measured the first row, before any layout: the jump's place too", async () => {
  const { laid, stop } = await jumped();
  laid({ start: 0, end: 1 });
  expect(stop()?.key).toBe("0:1");
}, 60000);

test("stopped again and again, the jump is asked for each time", async () => {
  const { v, cx, old, laid, stop } = await jumped();
  for (let k = 0; k < 3; k++) {
    laid(old);
    expect(stop()?.key).toBe("0:1");
    v.render(cx);
  }
}, 60000);

test("once the jump's row was laid out, a stop keeps the place on screen", async () => {
  const { v, first, laid, stays } = await jumped();
  laid({ start: first, end: first + 3 });
  laid({ start: first + 1, end: first + 4 });
  stays(first + 1);
  expect(v.landDue).toBe(null);
}, 60000);

test("a layout that ends just above the jump's row has not shown it", async () => {
  const { first, laid, stop } = await jumped("center", "0:3");
  laid({ start: first - 2, end: first });
  expect(stop()?.key).toBe("0:3");
}, 60000);

test("the list's own asks for the row at its top are no jump", async () => {
  for (const own of [{ own: true }, { keep: true }]) {
    const { v, cx } = await jumped();
    v.scrollTo = { key: "0:3", how: "top", ...own };
    v.render(cx);
    expect([v.scrollTo, v.landDue]).toEqual([null, null]);
  }
}, 60000);

test("the jump's row gone meanwhile: the place on screen stays", async () => {
  const { v, old, laid, stays } = await jumped();
  laid(old);
  v.landDue.row = "0:999";
  stays(old.start);
}, 60000);

test("a rail click stopped before its layout still lands level with its tick", async () => {
  const { old, laid, stop } = await jumped("land", "0:3", { at: 200 });
  laid(old);
  expect(stop()).toEqual({ key: "0:3", how: "land", flash: true, at: 200 });
}, 60000);

test("the end asked for after the stop, before the next draw, is not given up for the jump", async () => {
  const { v, cx, old, laid, stop } = await jumped();
  laid(old);
  v.action("latest", cx);
  expect(v.toBottom).toBe(true);
  expect(stop()?.key).not.toBe("0:1");
}, 60000);

test("turns that come in or go between the jump and its layout: the jump's place, not the one it left", async () => {
  const { v, old, laid } = await jumped("center", "0:3");
  laid(old);
  v.keepRow(v.sessions[0], 0, 0);
  expect(v.scrollTo).toEqual({ key: "0:3", how: "center", flash: true });
}, 60000);

test("the reader's wheel, a newer scroll or a second and a half end the jump", async () => {
  for (const end of [
    (v) => { v.wheelN = (v.wheelN ?? 0) + 1; },
    (v) => { v.landN += 1; },
    () => { performance.now = () => real.call(performance) + 1600; },
  ]) {
    const { v, old, laid, stays } = await jumped();
    laid(old);
    end(v);
    stays(old.start);
    performance.now = real;
  }
}, 60000);

test("older turns that come in meanwhile: the jump goes with its turn's new number", async () => {
  const { v, old, laid } = await jumped();
  laid(old);
  v.shiftKeys(0, -5);
  expect([v.landDue.key, v.landDue.row]).toEqual(["0:6", expect.stringContaining("0:6")]);
}, 60000);

test("a landing left to the next draw is not taken over by the place on screen when a row is stopped before it", async () => {
  const { v, first, laid, stop } = await jumped();
  laid({ start: first, end: first + 3 });
  const late = { key: "0:3", y: 40, wheels: v.wheelN ?? 0, landN: v.landN };
  v.landLate = late;
  expect([stop(), v.landLate]).toEqual([null, late]);
  // The reader's wheel ended it: the place on screen stays.
  v.landLate = { ...late, wheels: late.wheels - 1 };
  expect([stop(), v.landLate.stay]).toEqual([null, true]);
}, 60000);

test("a landing left to the next draw is over with the first layout after that draw, and not before", async () => {
  const { v, first, laid } = await jumped();
  const late = { key: "0:3", y: 40, wheels: v.wheelN ?? 0, landN: v.landN };
  const range = { start: first, end: first + 3 };
  v.landLate = late;
  laid(range);
  expect(v.landLate).toBe(late);
  late.done = true;
  laid(range);
  expect(v.landLate).toBe(null);
}, 60000);
