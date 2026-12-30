// bun test: a press in the list never leaves the pane without the keyboard. The text under the
// pointer takes the keys on the press, and the click gives them back. While the session opens, or
// when the row is drawn anew between press and release, no click gives them back: in a real window
// the pane showed as focused, and no key did anything until another click.
import { afterEach, test, expect } from "bun:test";
import { frame, handlerAfterId, pinPane, setup, stubHas } from "./render-harness.js";

setup();
afterEach(() => { stubHas.delete("on_window_mouse_up"); });

// The Chat. hand: who has the keyboard. took: what the pane gave it to, in order.
async function chat({ focused = true } = {}) {
  stubHas.add("on_window_mouse_up");
  const { v, cx } = await pinPane("--extra", "6");
  const s = { v, cx, took: [], hand: "list", focused };
  const me = v.me.bind(v);
  v.me = () => ({ ...(me() ?? {}), focused: s.focused });
  v.h = { focus() { s.took.push("list"); s.hand = "list"; }, is_focused: () => s.hand === "list" };
  v.input.focus = () => { s.took.push("search"); s.hand = "search"; };
  // Herdr's text view takes the keyboard on a press.
  s.press = () => { handlerAfterId(frame(v, cx), "threads-body", "on_mouse_down")({ click_count: 1, position: { x: 90, y: 90 }, local_position: { x: 90, y: 90 }, bounds: { width: 400 } }, cx); s.hand = "text"; };
  s.release = () => frame(v, cx).find((e) => e[0] === "on_window_mouse_up").at(-1)({ button: "left" }, cx);
  s.later = () => cx.flush(60, 1);
  s.row = () => v.rows().find((r) => r.turn).key;
  // Its first look at the focus takes the keyboard (react): done before the test starts.
  v.wasMine = focused;
  cx.flush(200);
  s.took.length = 0;
  return s;
}

test("a press while the session opens: the click is answered with nothing, and the keyboard comes back", async () => {
  const s = await chat();
  s.v.opening = { list: s.v.sessions, at: Date.now(), painted: true, done: false, pct: null, peek: false, v: null, stats: null, mtime: null };
  s.press();
  s.release();
  s.v.click("0:1", s.cx);
  expect(s.v.openActive()).toBe(true);
  expect([s.took, s.hand]).toEqual([[], "text"]);
  s.later();
  expect([s.took, s.hand]).toEqual([["list"], "list"]);
});

test("a press whose click never comes gives the keyboard back, to the search field when it is open", async () => {
  const s = await chat();
  s.press();
  s.release();
  s.later();
  expect(s.took).toEqual(["list"]);
  // Once for each press.
  s.hand = "text";
  s.release();
  s.later();
  expect(s.took).toEqual(["list"]);
  s.v.filtering = true;
  s.press();
  s.release();
  s.later();
  expect(s.took).toEqual(["list", "search"]);
});

test("a press whose click comes is answered by the click alone", async () => {
  const s = await chat();
  s.press();
  s.release();
  s.v.click(s.row(), s.cx);
  expect(s.took).toEqual(["list"]);
  s.later();
  expect(s.took).toEqual(["list"]);
});

test("a field or an editor that has the keyboard keeps it, and so does another pane or a press outside the list", async () => {
  const has = {
    "a field of the settings": (v) => { v.fieldFocused = "quote"; },
    "an editor": (v) => { v.editorFocused = true; },
    "the search field": (v) => { v.searchFocused = true; },
  };
  for (const [name, on] of Object.entries(has)) {
    const s = await chat();
    s.press();
    s.release();
    // Its focus event comes after the release.
    on(s.v);
    s.later();
    expect([name, s.took]).toEqual([name, []]);
  }
  const s = await chat();
  s.press();
  s.release();
  s.focused = false;
  s.later();
  expect(s.took).toEqual([]);
  s.focused = true;
  s.release();
  s.later();
  expect(s.took).toEqual([]);
});
