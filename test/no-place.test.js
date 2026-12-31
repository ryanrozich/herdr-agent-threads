// bun test: a layout of the Chat's list that names no row of it leaves the reader's place alone, and
// one of a copy of the pane that an update of the mod replaced draws nothing. Each was an error in
// Herdr's log, and the list was not drawn that time. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { fakeMachine, H, openAt, probeFrame, setup, simList, theme } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, session } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

// A Chat of 40 turns whose reader scrolled up from the end.
async function chat() {
  const m = fakeMachine("m1");
  claudeOn(m, session(40));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  v.listH = 300;
  const sim = simList(v);
  openAt(v, cx, sim, 650);
  sim.wheel(400);
  for (let i = 0; i < 3; i++) probeFrame(v, cx);
  expect([v.follow, v.stay?.key, v.topKey]).toEqual([false, expect.any(String), expect.any(String)]);
  return { v, cx };
}
const place = (v) => [v.stay, v.topKey, v.listOff, v.follow, v.bottomShown, v.viewRange];

test("a layout past the end of the list keeps the reader's place, and asks for another draw", async () => {
  const { v, cx } = await chat();
  const rows = v.rows();
  const at = place(v);
  v.stickyDue = false;
  const out = v.listItems(theme, rows, v.slotsMemo, { start: rows.length + 2, end: rows.length + 5 }, true, false, cx);
  expect(out.length).toBe(3);
  expect(place(v)).toEqual(at);
  expect(v.stickyDue).toBe(true);
});

test("a layout of an empty list keeps the reader's place, and asks for no draw, so none follows another", async () => {
  const { v, cx } = await chat();
  const at = place(v);
  v.stickyDue = false;
  expect(v.listItems(theme, [], [], { start: 0, end: 0 }, true, false, cx)).toEqual([]);
  expect(place(v)).toEqual(at);
  expect(v.stickyDue).toBe(false);
});

test("a copy of the pane that an update replaced draws its list once more with nothing in it", async () => {
  const { v, cx } = await chat();
  const [rows, slots] = [v.rows(), v.slotsMemo];
  v.forget();
  expect(v.listItems(theme, rows, slots, { start: 1, end: 4 }, true, false, cx).length).toBe(3);
  // It stays empty: nothing of the session is kept by it.
  expect(Object.keys(v)).toEqual(["forgotten"]);
});
