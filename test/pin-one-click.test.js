// bun test: the icons under a closed message take their own click. Pointing at the message shows
// them (youGroup), and a press on the pin pins the turn, or unpins it, with the turn left closed
// and unselected; a press anywhere else on the row opens it as before. A list row has one click
// handler in Herdr, so the press is told apart by its place in the list (closedHit), which needs
// the list's scroll offset (Herdr 0.1.18 and later); without it no icon is drawn.
import { test, expect } from "bun:test";
import { afterPress, fixture, frame, handlerAfterId, pane, setup } from "./render-harness.js";
import { ROW, stripLayout } from "../mods/agent-threads/ui.js";

setup();

const VIEW = 700;
// The pane's list as Herdr 0.1.18 has it, scrolled to off().
function scrolled(v, off) {
  const all = () => (v.slotsMemo ?? []).reduce((a, h) => a + h, 0);
  v.scroll.offset = () => ({ x: 0, y: off() });
  v.scroll.viewport_size = () => ({ width: v.width, height: VIEW });
  v.scroll.content_size = () => ({ width: v.width, height: Math.max(VIEW, all()) });
}
function rowAt(v, key) {
  const i = v.rowIndex(key);
  return { r: v.rowsMemo[i], top: v.slotsMemo.slice(0, i).reduce((a, h) => a + h, 0), h: v.slotsMemo[i] };
}
// A click at x in the column and y down from the row's top, as Herdr delivers it: the press to
// the list's body, then the row's click.
function click(v, cx, key, x, y, off, count = 1) {
  const c = frame(v, cx);
  const at = c.findIndex((e) => e[0] === "id" && e[1] === "threads-listbox");
  const item = c.slice(at).find((e) => e[0] === "on_item_click").at(-1);
  const p = { x: (x + v.colLeft()) * v.zoom(), y: (rowAt(v, key).top + y - off) * v.zoom() };
  handlerAfterId(c, "threads-body", "on_mouse_down")({ position: p, local_position: p, bounds: { width: v.width * v.zoom(), height: VIEW }, modifiers: {}, button: "left", click_count: count }, cx);
  item(key, cx);
}
async function closed(off = 0) {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.listH = VIEW;
  scrolled(v, () => off);
  v.pinColClosed = true;
  frame(v, cx);
  frame(v, cx);
  const keys = v.rowsMemo.filter((r) => r.kind === "turn" && !v.open.has(r.key) && r.key !== v.sel && v.stripTop(r) != null).map((r) => r.key);
  expect(keys.length).toBeGreaterThan(2);
  return { v, cx, keys };
}
const pinX = (v, r) => { const b = stripLayout(v.width, v.closedText(r.turn), !r.turn.agent).pin; return (b[0] + b[1]) / 2; };
const copyX = (v, r) => { const b = stripLayout(v.width, v.closedText(r.turn), !r.turn.agent).copy; return (b[0] + b[1]) / 2; };

for (const off of [0, 137]) {
  test(`one click on the pin under a closed message pins it, and one more unpins it, with the list scrolled ${off} px`, async () => {
    const { v, cx, keys } = await closed(off);
    const sel = v.sel;
    for (const key of keys.slice(0, 3)) {
      const { r } = rowAt(v, key);
      const y = v.stripTop(r) + ROW.META / 2;
      const rows = v.rowsMemo.map((x) => x.key);
      click(v, cx, key, pinX(v, r), y, off);
      afterPress(cx);
      expect(v.isPinnedTurn(r.turn)).toBe(true);
      expect([v.open.has(key), v.sel]).toEqual([false, sel]);
      frame(v, cx);
      expect(v.rowsMemo.map((x) => x.key)).toEqual(rows);
      click(v, cx, key, pinX(v, r), y, off);
      afterPress(cx);
      expect(v.isPinnedTurn(r.turn)).toBe(false);
      expect(v.open.has(key)).toBe(false);
    }
  }, 30000);
}

// The colour of the pin drawn in turn key's strip: null when it is drawn with none.
function pinInk(v, cx, key) {
  const c = frame(v, cx);
  const from = c.findIndex((e) => e[0] === "id" && (e[1] === `yg:${key}` || e[1] === `ush:${key}`));
  const at = c.findIndex((e, i) => i > from && e[0] === "svg" && String(e[1]).includes("pin"));
  expect(from >= 0 && at > from).toBe(true);
  const ink = c.slice(at + 1, at + 4).find((e) => e[0] === "text_color");
  return ink ? ink[1] : null;
}
// Draws until turn key is drawn open: a few draws at most.
function shownOpen(v, cx, key) {
  for (let k = 0; k < 5 && v.rowIndex(`us:${key}`) < 0; k++) frame(v, cx);
  expect(v.rowIndex(`us:${key}`)).toBeGreaterThan(-1);
}
function point(v, cx, y, off) {
  const c = frame(v, cx);
  const p = { x: 200 * v.zoom(), y: (y - off) * v.zoom() };
  handlerAfterId(c, "threads-body", "on_mouse_move")({ position: p, local_position: p, bounds: { width: v.width, height: VIEW }, modifiers: {} }, cx);
}

test("the icons take a colour while the pointer is on their message, closed or open, and lose it when it leaves", async () => {
  const { v, cx, keys } = await closed(137);
  const key = keys[1];
  expect(pinInk(v, cx, key)).toBe(null);
  const { r, top } = rowAt(v, key);
  point(v, cx, top + 12, 137);
  expect(v.hot).toBe(`strip:${key}`);
  const dim = pinInk(v, cx, key);
  expect(dim).not.toBe(null);
  point(v, cx, top + v.stripTop(r) + ROW.META + 20, 137);
  expect(pinInk(v, cx, key)).toBe(null);
  point(v, cx, top + 12, 137);
  handlerAfterId(frame(v, cx), "threads-body", "on_hover")(false, cx);
  expect(pinInk(v, cx, key)).toBe(null);
  v.togglePin(key, cx);
  point(v, cx, rowAt(v, key).top + 12, 137);
  expect(pinInk(v, cx, key)).not.toBe(dim);
  v.toggle(key, cx);
  v.sel = keys[0];
  frame(v, cx);
  handlerAfterId(frame(v, cx), "threads-body", "on_hover")(false, cx);
  expect(pinInk(v, cx, key)).toBe(null);
  // The turn stays drawn closed for a few draws, until its heights are in (rowsWait): pointed at
  // there, its icons take the colour, and they keep it as the open turn comes in.
  point(v, cx, rowAt(v, key).top + 12, 137);
  expect(pinInk(v, cx, key)).not.toBe(null);
  shownOpen(v, cx, key);
  expect(pinInk(v, cx, key)).not.toBe(null);
  handlerAfterId(frame(v, cx), "threads-body", "on_hover")(false, cx);
  expect(pinInk(v, cx, key)).toBe(null);
  point(v, cx, rowAt(v, `us:${key}`).top + 8, 137);
  expect(pinInk(v, cx, key)).not.toBe(null);
}, 30000);

test("a press on the pin of a turn just opened and still drawn closed pins it, and the turn opens", async () => {
  const { v, cx, keys } = await closed();
  const key = keys[1];
  const { r } = rowAt(v, key);
  const [x, y] = [pinX(v, r), v.stripTop(r) + ROW.META / 2];
  v.toggle(key, cx);
  frame(v, cx);
  expect(rowAt(v, key).r.kind).toBe("turn");
  click(v, cx, key, x, y, 0);
  expect([v.isPinnedTurn(r.turn), v.open.has(key)]).toEqual([true, true]);
  shownOpen(v, cx, key);
}, 30000);

test("a click on the message, or on the reply below the pin, opens the turn and pins nothing", async () => {
  const { v, cx, keys } = await closed();
  for (const [k, dy] of [[0, -ROW.GAP - 8], [1, ROW.META + ROW.GAP + ROW.LINE + ROW.GAP + 8]]) {
    const key = keys[k];
    const { r } = rowAt(v, key);
    click(v, cx, key, pinX(v, r), v.stripTop(r) + dy, 0);
    afterPress(cx);
    expect([v.open.has(key), v.isPinnedTurn(r.turn)]).toEqual([true, false]);
    v.toggle(key, cx);
    frame(v, cx);
  }
}, 30000);

test("the copy icon beside it copies the prompt, and the turn stays closed", async () => {
  const { v, cx, keys } = await closed();
  const { r } = rowAt(v, keys[0]);
  click(v, cx, keys[0], copyX(v, r), v.stripTop(r) + ROW.META / 2, 0);
  afterPress(cx);
  expect(v.copied?.id).toBe(`prompt:${keys[0]}`);
  expect(v.open.has(keys[0])).toBe(false);
}, 30000);

test("the strip's place is the row's own: what is over it and under it add up to the row's height", async () => {
  const { v, keys } = await closed();
  let n = 0;
  for (const key of keys) {
    const { r } = rowAt(v, key);
    const sh = r.shape;
    if (sh.md != null || r.fold) continue;
    const under = ROW.GAP + ROW.LINE + ROW.GAP + v.rt().line * sh.r + (sh.rMore ? ROW.MORE : 0) + ROW.GAP + ROW.ACTS + ROW.PAD_B;
    const cut = r.split ? ROW.PAD_T + (r.turn.agent ? ROW.META + ROW.GAP : 0) - ROW.GAP : 0;
    expect([key, v.stripTop(r) + ROW.META + under]).toEqual([key, sh.height - cut]);
    n++;
  }
  expect(n).toBeGreaterThan(0);
}, 30000);

test("without the list's scroll offset a closed message shows the time alone, and a click where the pin would be opens the turn", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.listH = VIEW;
  frame(v, cx);
  const r = v.rowsMemo.find((x) => x.kind === "turn" && !v.open.has(x.key) && x.key !== v.sel && v.stripTop(x) != null);
  expect(v.listPos ?? null).toBe(null);
  const at = frame(v, cx);
  const from = at.findIndex((e) => e[0] === "id" && e[1] === `yg:${r.key}`);
  const next = at.findIndex((e, i) => i > from && e[0] === "id" && String(e[1]).startsWith("yg:"));
  const said = at.slice(from, next < 0 ? undefined : next).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(said.some((x) => x.startsWith("#"))).toBe(false);
  click(v, cx, r.key, pinX(v, r), v.stripTop(r) + ROW.META / 2, 0);
  afterPress(cx);
  expect([v.open.has(r.key), v.isPinnedTurn(r.turn)]).toEqual([true, false]);
}, 30000);
