// bun test: pins, on the render harness (test/render-harness.js): p and the keys that return
// to a pin, the pin in the strip under an open turn, the Pinned view with its day headers and
// compact rows, and the Pinned column's width. Moved whole from render.test.js, in the order
// they had there; helpers that more than one render file uses are in test/render-shared.js.
import { test, expect } from "bun:test";
import { segments, reply, fmtTime as fmtTimeForTest } from "../mods/agent-threads/core/turns.js";
import { pinRowHeight, stripLayout } from "../mods/agent-threads/ui.js";
import { turnIds } from "../mods/agent-threads/pins.js";

import {
  afterPress,
  allPins,
  alphaForTest,
  compactPins,
  dayKey,
  draw,
  fixture,
  H,
  itemWords,
  keyEv,
  lastList,
  log,
  makeCx,
  pinsIdle,
  pane,
  pinPane,
  PINS,
  pinsShown,
  pinWrites,
  rec,
  recordFiles,
  saved,
  settle,
  setup,
  state,
  theme,
  Threads,
  toastText,
  until,
} from "./render-harness.js";
import {
  saved0,
} from "./render-shared.js";

setup();

// ---- pins ----


test("p pins the selected turn, teaches the return key, and saves; p again unpins and u undoes", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const [a, b] = keys();
  v.sel = a;
  v.key(keyEv("p"), cx);
  expect(v.isPinned(a)).toBe(true);
  expect(toastText(v)).toMatch(/^Pinned #\d+ · press 1 to come back$/);
  expect(allPins(await saved()).length).toBe(1);
  v.sel = b;
  v.key(keyEv("p"), cx);
  expect(toastText(v)).toMatch(/press 2 to come back$/);
  const order = () => v.pinnedList().map((p) => p.key);
  expect(order()).toEqual([a, b]);
  v.sel = a;
  v.key(keyEv("p"), cx);
  expect(toastText(v)).toMatch(/^Unpinned #\d+ · u to undo$/);
  expect(order()).toEqual([b]);
  v.key(keyEv("u"), cx);
  expect(order()).toEqual([a, b]); // back in the same place
  await saved();
  expect(allPins(JSON.parse(recordFiles[PINS])).length).toBe(2);
  expect(v.key(keyEv("u"), cx)).toBeUndefined(); // nothing left to undo, and no error
  draw(v, cx);
});

test("a digit returns: the turn opens, stays selected, and shows from its head", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = keys()[0];
  v.toggle(a, cx);
  v.topKey = `rhead:${a}`;
  v.action("pin", cx);
  expect(v.pinnedList()[0].pin.anchor).toEqual(["rhead", null]);
  v.toggle(a, cx); // closed
  v.sel = keys().at(-1);
  v.follow = true;
  v.key(keyEv("1"), cx);
  expect(v.sel).toBe(a);
  expect(v.open.has(a)).toBe(true);
  expect(v.follow).toBe(false);
  expect(v.scrollTo).toMatchObject({ key: a, how: "head" });
  expect(v.pinAgain).toBe(null); // a place at the top of the turn: no second press
  v.scrollTo.until = 0; // no wait for measures here
  draw(v, cx);
  expect(v.scrollTo).toBe(null);
  expect(v.key(keyEv("3"), cx)).toBeUndefined(); // no third pin: the key does nothing
});

test("the place follows reading the selected turn, not a landing and not another turn", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const [a, b] = keys();
  v.toggle(a, cx);
  v.topKey = a;
  v.action("pin", cx);
  const pin = () => v.pinnedList()[0].pin;
  expect(pin().anchor).toEqual(["head"]);
  v.topKey = `rhead:${a}`;
  v.trackPlace();
  expect(pin().anchor).toEqual(["rhead", null]);
  // Another turn selected: its parts say nothing about this pin.
  v.sel = b;
  v.topKey = `rhead:${b}`;
  v.trackPlace();
  expect(pin().anchor).toEqual(["rhead", null]);
  // A landing near the end of the list leaves an earlier item at the top: that is no reading.
  v.goPin(0, cx);
  v.placeHold = Date.now() - 1;
  v.topKey = `you:${a}`;
  v.trackPlace();
  expect(pin().anchor).toEqual(["rhead", null]);
  v.trackPlace();
  expect(pin().anchor).toEqual(["rhead", null]);
  // The top moves: reading again.
  v.topKey = a;
  v.trackPlace();
  expect(pin().anchor).toEqual(["head"]);
});

test("a place that no longer exists falls back to the block, then the head", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = keys()[0];
  v.toggle(a, cx);
  v.action("pin", cx);
  v.pinnedList()[0].pin.anchor = ["md", "99.3"];
  v.goPin(0, cx);
  v.goPin(0, cx); // the second press, for the place
  expect(v.scrollTo).toMatchObject({ key: `md:${a}:99.3`, or: [`md:${a}:99`], how: "land" });
  v.scrollTo.until = 0;
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]) };
  cx.timers = [];
  draw(v, cx);
  expect(v.scrollTo).toBe(null);
  cx.flush();
  // The card: its last part, then its head.
  const head = v.rows().findIndex((r) => r.key === a);
  expect(head).toBeGreaterThanOrEqual(0);
  expect(scrolled.at(-1)).toEqual([head, "top"]);
});

// Turn 8 of the --long fixture has a reply in two blocks around a code block: md 0, cc 1, md 2.
const twoBlocks = (keys) => keys().find((k) => k.endsWith(":8"));

test("a second press goes on to a place far down the turn, under a line that says the turn starts above, after the measures", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = twoBlocks(keys);
  v.sel = a;
  v.toggle(a, cx);
  v.topKey = `md:${a}:2`;
  v.action("pin", cx);
  expect(v.pinnedList()[0].pin.anchor).toEqual(["md", "2"]);
  v.listH = 60;
  v.sel = keys()[0];
  v.goPin(0, cx);
  // The first press: the head, and a note that a second press goes on.
  expect(v.scrollTo).toMatchObject({ key: a, how: "head" });
  expect(v.toast?.text).toBe("Press 1 again for where you left off");
  v.goPin(0, cx);
  expect(v.scrollTo).toMatchObject({ key: `md:${a}:2`, how: "land", head: a, resume: true });
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]) };
  v.probeDue = () => [[v.rows().find((r) => r.kind === "md"), "sig"]];
  cx.timers = [];
  v.render(cx);
  expect(v.scrollTo).toMatchObject({ how: "land" }); // still waiting
  v.probeDue = () => [];
  cx.timers = [];
  v.render(cx);
  // The place, under the line, next frame.
  expect(v.scrollTo).toMatchObject({ key: `resume:${a}`, how: "land", or: [`md:${a}:2`] });
  expect(scrolled.length).toBe(0);
  const rows = v.rows();
  const line = rows.findIndex((r) => r.key === `resume:${a}`);
  expect(rows[line + 1].key).toBe(`md:${a}:2`);
  cx.timers = [];
  v.render(cx);
  expect(v.scrollTo).toBe(null);
  cx.flush();
  expect(scrolled.length).toBe(2);
  expect(scrolled[0][0]).toBeGreaterThan(line);
  // The line's top just under the floating top, never under it: an earlier item at the top,
  // lifted by the rest for one frame (landExact).
  const minTop = v.floating() ? 32 : 0;
  expect(v.landed).toMatchObject({ key: `resume:${a}`, y: minTop });
  const sl = v.slotsMemo;
  expect(scrolled[1]).toEqual([v.landed.j, "top"]);
  expect(sl.slice(v.landed.j, line).reduce((x, n) => x + n, 0) - v.landed.lift).toBe(minTop);
  draw(v, cx);
});

test("the first press shows the head even when the place would show under it; a moved view or another turn forgets the second press", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = twoBlocks(keys);
  v.sel = a;
  v.toggle(a, cx);
  v.topKey = `md:${a}:2`;
  v.action("pin", cx);
  v.listH = 5000;
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]) };
  v.goPin(0, cx);
  v.scrollTo.until = 0;
  cx.timers = [];
  draw(v, cx);
  cx.flush();
  // The head lands like a place: an item further down first, then the head near the top but
  // clear of the floating top (an earlier item at the top, the head under it).
  const head = v.rows().findIndex((r) => r.key === a);
  const [j, how] = scrolled.at(-1);
  expect(how).toBe("top");
  expect(j).toBeLessThanOrEqual(head);
  const y = (v.slotsMemo ?? []).slice(j, head).reduce((x, n) => x + n, 0);
  expect(j === head || y >= 32).toBe(true);
  expect(scrolled[0][0]).toBeGreaterThan(head);
  expect(v.rows().some((r) => r.kind === "resume")).toBe(false);
  // The view moves before the second press: the press shows the head again.
  v.placeHold = null;
  v.placeBase = null;
  v.goPin(0, cx);
  expect(v.scrollTo).toMatchObject({ key: a, how: "head" });
  // A second press with the view still: the place, under the line; a click on it goes to the head.
  v.goPin(0, cx);
  v.scrollTo.until = 0;
  draw(v, cx);
  expect(v.rows().some((r) => r.key === `resume:${a}`)).toBe(true);
  v.click(`resume:${a}`, cx);
  expect(v.scrollTo).toMatchObject({ key: a, how: "head" });
  expect(v.rows().some((r) => r.kind === "resume")).toBe(false);
  // Selecting another turn drops the line and the second press.
  v.goPin(0, cx);
  expect(v.pinAgain).toBe(a);
  v.sel = keys()[0];
  v.action("next", cx);
  draw(v, cx);
  expect(v.pinAgain).toBe(null);
  expect(v.rows().some((r) => r.kind === "resume")).toBe(false);
});

test("scrolling down past a pinned turn keeps its place in the reply, not on its stats or action bar", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = twoBlocks(keys);
  v.sel = a;
  v.toggle(a, cx);
  v.topKey = a;
  v.action("pin", cx);
  const pin = () => v.pinnedList()[0].pin;
  v.placeHold = null;
  for (const top of [`you:${a}`, `md:${a}:0`, `md:${a}:2`, `lh:${a}`, `st:${a}`, `cp:${a}`, keys()[8]]) {
    v.topKey = top;
    v.trackPlace();
  }
  expect(pin().anchor).toEqual(["lh", null]);
});

test("a place an earlier build saved on a turn's stats or action bar returns to the head", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = twoBlocks(keys);
  v.sel = a;
  v.toggle(a, cx);
  v.action("pin", cx);
  for (const anchor of [["st", null], ["cp", null], ["lg", null], ["fold", null]]) {
    v.pinnedList()[0].pin.anchor = anchor;
    v.goPin(0, cx);
    expect(v.scrollTo).toMatchObject({ key: a, how: "head" });
    expect(v.pinAgain).toBe(null);
  }
});

test("a pin an older build saved with the reply shown whole returns to the open turn, with the whole reply, after a restart too", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = keys().find((k) => v.findTurn(k) && reply(v.findTurn(k)).length > 3000) ?? keys()[0];
  v.sel = a;
  v.toggle(a, cx);
  v.rows();
  v.topKey = `rhead:${a}`;
  v.action("pin", cx);
  v.pinnedList()[0].pin.whole = true; // what an older build saved beside a place
  await saved();
  // A new pane reads the same file.
  const file = state.props.transcript;
  const v2 = new Threads();
  const cx2 = makeCx();
  v2.init(state.props, cx2);
  await settle(v2);
  await new Promise((r) => setTimeout(r, 30));
  expect(v2.current().file).toBe(file);
  expect(v2.pinnedList().length).toBe(1);
  v2.goPin(0, cx2);
  expect(v2.open.has(a)).toBe(true);
  const prose = (t) => t.replace(/\s+/g, " ").trim();
  const shown = v2.rows().filter((r) => r.kind === "md" && r.key.startsWith(`md:${a}:`)).map((r) => r.src).join(" ");
  const wanted = segments(reply(v2.findTurn(a))).filter((g) => g.kind === "md").map((g) => g.text).join(" ");
  expect(prose(shown)).toBe(prose(wanted));
  expect([...v2.full].some((k) => k.startsWith("r:"))).toBe(false);
});
test("a turn that is gone stays dim with its saved text, clicking says so, and unpinning clears it", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.sel = keys()[0];
  v.action("pin", cx);
  await saved();
  const s = v.current();
  const pin = v.pinnedList()[0].pin;
  pin.id = "1|nothing|1";
  v.pinVer++;
  expect(v.pinnedList()[0].state).toBe("gone");
  draw(v, cx);
  v.goPin(0, cx);
  expect(toastText(v)).toBe(`#${pin.n} is no longer in this session. Unpin to clear it.`);
  expect(v.sel).toBe(keys()[0]); // nothing moved
  v.unpin(v.pinnedList()[0], cx);
  expect(v.pinnedList().length).toBe(0);
  v.undoUnpin(cx);
  expect(v.pinnedList()[0].state).toBe("gone");
  // While the session is still being read, it is not gone yet.
  s.loaded = false;
  v.pinVer++;
  expect(v.pinnedList()[0].state).toBe("loading");
  draw(v, cx);
  s.loaded = true;
});

test("a new reply shows until the turn is read", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const [a, b] = keys();
  v.sel = a;
  v.action("pin", cx);
  v.sel = b;
  v.pinnedList()[0].turn.followups = 3;
  v.pinVer++;
  expect(v.pinnedList()[0].state).toBe("new");
  draw(v, cx);
  v.goPin(0, cx);
  expect(v.pinnedList()[0].state).toBe("quiet");
});

test("search: the pins stay, a visit shows the one turn with a note, and the search is kept", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const a = keys()[0];
  v.sel = a;
  v.action("pin", cx);
  const word = "zzz-no-such-word";
  v.action(`search:${word}`, cx);
  expect(v.rows().some((r) => r.key === a)).toBe(false);
  expect(v.pinnedList().length).toBe(1);
  expect(v.key(keyEv("p"), cx)).toBeUndefined();
  expect(v.pinnedList().length).toBe(1); // p typed into the field
  v.toList();
  expect(v.filtering).toBe(false);
  expect(v.query).toBe(word);
  v.key(keyEv("1"), cx);
  expect(v.query).toBe(word);
  const rows = v.rows();
  const i = rows.findIndex((r) => r.key === a);
  expect(i).toBeGreaterThan(-1);
  expect(rows.some((r) => r.kind === "note" && r.text === "Pinned, not in this search")).toBe(true);
  draw(v, cx);
  expect(v.pinVisit).toBe(a); // drawing, with its timing report, does not end the visit
  expect(toastText(v)).toBe("Pinned, not in this search");
  // Moving away ends the visit.
  v.sel = null;
  draw(v, cx);
  expect(v.rows().some((r) => r.key === a)).toBe(false);
  expect(v.rows().some((r) => r.kind === "note")).toBe(false);
});

test("Enter on a search result hands the keys to the list and keeps the search", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const before = keys().length;
  expect(before).toBeGreaterThan(1);
  const t = v.findTurn(keys()[1]);
  v.action(`search:${t.prompt.slice(0, 12)}`, cx);
  const q = v.query;
  v.key(keyEv("enter"), cx);
  expect(v.filtering).toBe(false);
  expect(v.query).toBe(q);
  v.key(keyEv("p"), cx);
  expect(v.pinnedList().length).toBe(1);
});

test("a search for #12 still jumps with Enter, and digits type into the field", async () => {
  const { v, cx } = await pinPane("--extra", "6");
  v.action("jump", cx);
  expect(v.filtering).toBe(true);
  expect(v.key(keyEv("1"), cx)).toBeUndefined();
  expect(v.pinnedList().length).toBe(0);
  v.action("search:#2", cx);
  v.key(keyEv("enter"), cx);
  expect(v.query).toBe("");
});

test("pins belong to one session, and another pane's save is kept", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.sel = keys()[0];
  v.action("pin", cx);
  await saved();
  // Another pane adds a session and this pane writes after it: both stay.
  const j = JSON.parse(recordFiles[PINS]);
  j.sessions["codex:other"] = { at: Date.now(), pins: [{ id: "elsewhere", n: 1, text: "made up" }] };
  recordFiles[PINS] = JSON.stringify(j);
  v.sel = keys()[1];
  v.action("pin", cx);
  const back = await saved();
  expect(back.sessions["codex:other"].pins[0].id).toBe("elsewhere");
  expect(allPins(back).length).toBe(3);
  expect(v.pinnedList().length).toBe(2); // the other session's pin is not this pane's
});

test("pins.json that does not parse is left alone, and pins still work until it is fixed", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  recordFiles[PINS] = "{ half an edit";
  v.sel = keys()[0];
  const before = pinWrites;
  v.action("pin", cx);
  await saved0();
  expect(recordFiles[PINS]).toBe("{ half an edit");
  expect(pinWrites).toBe(before);
  expect(v.pinsError).toMatch(/not valid JSON/);
  expect(v.pinnedList().length).toBe(1);
  delete recordFiles[PINS];
});

// Where the pin icon is drawn in the strip under an open turn's message, at a 500 px body.
const pinX = (v, key) => { const L = stripLayout(500, v.stripText(v.findTurn(key), true), !v.findTurn(key).agent); return (L.pin[0] + L.pin[1]) / 2; };
const copyX = (v, key) => { const L = stripLayout(500, v.stripText(v.findTurn(key), true), !v.findTurn(key).agent); return (L.copy[0] + L.copy[1]) / 2; };

test("the pin in the strip under an open turn's message pins it; copy there copies the prompt; a press elsewhere on it only selects; its icons act on a turn not selected", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const a = keys()[0];
  v.toggle(a, cx);
  v.sel = a;
  v.bodyW = 500;
  v.pressX = pinX(v, a);
  v.click(`us:${a}`, cx);
  expect(v.isPinned(a)).toBe(true);
  expect(v.open.has(a)).toBe(true);
  expect(v.lastBarHit).toMatchObject({ hit: "pin", strip: "you" });
  v.pressX = copyX(v, a);
  v.click(`us:${a}`, cx);
  expect(cx.clip).toBe(v.findTurn(a).prompt);
  expect(v.copied?.id).toBe(`prompt:${a}`);
  v.pressX = 100;
  v.click(`us:${a}`, cx);
  expect(v.open.has(a)).toBe(true);
  expect(v.isPinned(a)).toBe(true);
  // On a turn that is not selected the strip shows its icons while the pointer is on it, so
  // a press on the pin acts there too (here it unpins) and selects the turn.
  v.sel = null;
  v.pressX = pinX(v, a);
  v.click(`us:${a}`, cx);
  expect(v.sel).toBe(a);
  expect(v.isPinned(a)).toBe(false);
  expect(v.lastBarHit).toMatchObject({ hit: "pin", strip: "you" });
  // The same under the reply: copy copies the reply on a turn not selected.
  v.sel = null;
  const g = v.barGeom(v.findTurn(a));
  v.pressX = (g.copy[0] + g.copy[1]) / 2;
  v.click(`cp:${a}`, cx);
  expect(v.sel).toBe(a);
  expect(v.copied?.id).toBe(`reply:${a}`);
  // A click on the turn's top closes it.
  v.click(a, cx);
  expect(v.open.has(a)).toBe(false);
});

test("with a quote key of p, an open turn's pin pins and the Pinned view's header button unpins (the README's fallback)", async () => {
  const { keyAction } = await import("../mods/agent-threads/ui.js");
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.quoteKey = "p";
  expect(keyAction(keyEv("p"), false, "p")).toBe("quote");
  expect(keyAction(keyEv("u"), false, "u")).toBe("quote");
  const a = keys()[0];
  v.sel = a;
  v.width = 500;
  // The list's header has no pin button to fall back on.
  expect(v.headerButtons().map((b) => b[0])).not.toContain("th-pin");
  // The pin in the strip under an open turn's message pins it.
  v.toggle(a, cx);
  v.sel = a;
  v.bodyW = 500;
  v.pressX = pinX(v, a);
  v.click(`us:${a}`, cx);
  expect(v.isPinned(a)).toBe(true);
  // In the Pinned view the header's pin button unpins the selected pin with the mouse.
  v.setView("pinned");
  v.sel = a;
  H.rec = []; v.header(theme); const h = rec; H.rec = null;
  const at = h.findIndex((e) => e[0] === "id" && e[1] === "th-pin");
  expect(at).toBeGreaterThanOrEqual(0);
  const end = h.findIndex((e, i) => i > at && e[0] === "id");
  const click = h.slice(at, end < 0 ? undefined : end).find((e) => e[0] === "on_click")?.at(-1);
  expect(typeof click).toBe("function");
  click({}, cx);
  expect(v.isPinned(a)).toBe(false);
  v.setView("all");
  v.quoteKey = "q";
});

test("a click in the list gives the search field's keys back to the panel", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.action("search:the", cx);
  expect(v.filtering).toBe(true);
  const k = keys()[0];
  if (k) {
    v.click(k, cx);
    expect(v.filtering).toBe(false);
    expect(v.query).toBe("the");
  }
});

test("pin keys work in a focused read-only editor, and do nothing when held", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.sel = keys()[0];
  v.editorFocused = true;
  v.key(keyEv("p"), cx);
  expect(v.pinnedList().length).toBe(1);
  v.editorFocused = false;
  v.key(keyEv("p", { is_held: true }), cx);
  expect(v.pinnedList().length).toBe(1);
});

test("the pins show in the Pinned view at every width; the header and footer say how to reach it", async () => {
  const { v, cx, keys } = await pinPane("--extra", "8", "--agents");
  const k = keys();
  for (let i = 0; i < 5; i++) { v.sel = k[i]; v.action("pin", cx); }
  for (const width of [240, 380, 500]) {
    v.width = width;
    for (const view of ["all", "pinned"]) { v.setView(view); for (const h of [0, 300, 900]) { v.rootH = h; draw(v, cx); } }
  }
  v.setView("all");
  v.rootH = 900;
  v.width = 500;
  const btn = () => v.headerButtons().find((b) => b[0] === "th-pin");
  // The list's header has no pin button (p and an open turn's pin do it); the Pinned view
  // keeps one, as Unpin for the selected pin: an action, not a toggle, so never drawn on. A
  // turn that is not a pin is no pin selected there: dimmed and inert.
  v.sel = k[0];
  expect(btn()).toBeUndefined();
  v.setView("pinned");
  expect(btn()[2]).toMatch(/^Unpin #\d+ \(p\)$/);
  expect(btn()[4]).toBe(false);
  expect(btn()[8]).toBe(false);
  v.sel = k[6];
  expect(btn()[2]).toBe("Select a pin to unpin it (p)");
  expect(btn()[4]).toBe(false);
  expect(btn()[8]).toBe(true);
  v.setView("all");
  const pinned = () => v.headerButtons().find((b) => b[0] === "th-pinned");
  expect(pinned().slice(1, 7)).toEqual([null, "Open the Pinned column beside Threads (v)", "pinned", false, null, "Pinned 5"]);
  expect(v.footerHints().map((x) => x[1])).toContain("pin");
  expect(v.footerHints().map((x) => x.join(" "))).toContain("? keybindings");
  v.sel = k[0];
  v.width = 520; // "p unpin" is a little wider than "p pin", which fits at 500
  expect(v.footerHints().map((x) => x[1])).toContain("unpin");
  v.quoteKey = "p";
  expect(v.footerHints().filter((x) => x[0] === "p").map((x) => x[1])).toEqual(["quote"]);
  v.quoteKey = "q";
  const r = v.report();
  expect(state.shared["threads.debug"].t4.pins.list.length).toBe(5);
  expect(r).toBeUndefined();
});

test("v in a pane under 480 px shows Pinned in the same pane: pins oldest first, Enter opens one at its place, Esc goes back", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const k = keys();
  for (const i of [3, 0, 5]) { v.sel = k[i]; v.action("pin", cx); }
  v.width = 380;
  H.log = [];
  v.key(keyEv("v"), cx);
  expect(v.view).toBe("pinned");
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  expect(toastText(v)).toBe("Pinned shows here: the Pinned column needs Threads 480 px wide");
  expect(v.headerText()).toBe("3 of 7");
  // The heading leads: the pin and "Pinned", then the agent badge, then the count.
  const head = (x) => { H.rec = []; x.header(theme); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  const hv = head(v);
  expect(hv.indexOf("Pinned")).toBeGreaterThanOrEqual(0);
  expect(hv.indexOf("Pinned")).toBeLessThan(hv.indexOf("3 of 7"));
  H.rec = []; v.header(theme); const ids = rec.filter((e) => e[0] === "id").map((e) => e[1]); H.rec = null;
  expect(ids.indexOf("th-pinned-heading")).toBeGreaterThanOrEqual(0);
  expect(ids.indexOf("th-pinned-heading")).toBeLessThan(ids.indexOf("th-badge"));
  expect(v.headerLayout().heading).toBeGreaterThan(0);
  expect(v.headerButtons().find((b) => b[0] === "th-pinned").slice(2, 7)).toEqual(["Back to all turns (v)", "pinned", true, null, "All turns"]);
  const rows = v.rows();
  // Pinned 3, 0, 5: shown and numbered oldest first.
  expect(rows.filter((r) => r.kind === "turn").map((r) => [r.key, r.pinNo])).toEqual([[k[0], 1], [k[3], 2], [k[5], 3]]);
  expect(v.footerHints().map((x) => x.join(" "))).toEqual(["↑↓ next pin", "↵ open", "c copy", "? keybindings"]);
  // The selection moves from pin to pin, and Enter opens the pin at its place.
  v.sel = k[0];
  v.key(keyEv("down"), cx);
  expect(v.sel).toBe(k[3]);
  v.key(keyEv("enter"), cx);
  expect(v.open.has(k[3])).toBe(true);
  expect(v.scrollTo).toMatchObject({ key: k[3] });
  draw(v, cx);
  // p unpins in the view, and u brings it back.
  v.key(keyEv("p"), cx);
  expect(v.rows().filter((r) => r.kind === "turn" || r.kind === "head").map((r) => r.key)).toEqual([k[0], k[5]]);
  v.key(keyEv("u"), cx);
  expect(v.pinnedList().length).toBe(3);
  // Esc closes the open pin, then returns to all turns.
  v.key(keyEv("escape"), cx);
  v.key(keyEv("escape"), cx);
  expect(v.view).toBe("all");
  expect(v.rows().filter((r) => r.kind === "turn").length).toBe(k.length);
  // With no pins the view says how to make one.
  for (const p of [...v.pinnedList()]) v.unpin(p, cx);
  v.setView("pinned");
  expect(v.rows()).toEqual([expect.objectContaining({ kind: "note", key: "pins:none" })]);
  expect(v.rows()[0].text).toMatch(/and 1 to 7 bring you back to each\.$/);
  draw(v, cx);
});

test("v in a pane from 480 px splits the Pinned column beside it, 380 px at 700, kept apart from the main pane; v moves between them", async () => {
  const { v, cx } = await pinPane("--extra", "6");
  v.width = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } }; // as the launcher records it
  draw(v, cx); // no pins yet, so the column does not open by itself
  expect(v.me().pane).toBe("p2");
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  H.log = [];
  v.key(keyEv("v"), cx);
  expect(v.view).toBe("all");
  const split = log.find(([, n]) => n === "pane.split");
  expect(split[2]).toMatchObject({ pane: "p2", direction: "right", mod: "agent-threads", props: { terminal: "t4", view: "pinned" } });
  // The split applies: the new pane goes in its own map and gets the column's width. v
  // asked for it, so the keyboard stays in the column. It is sized at its first width.
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 300 };
  v.settleSplit();
  expect(state.shared["threads.pinnedByTerminal"]).toEqual({ t4: { pane: "p3" } });
  expect(state.shared["threads.byTerminal"].t4).toEqual({ pane: "p2" });
  // Threads goes to its px width before the split, so the column's room comes from the terminal.
  expect(log.filter(([, n]) => n === "layout.resize" || n === "pane.focus").map((x) => x.slice(1))).toEqual([["layout.resize", { id: "p2", px: 702 }], ["layout.resize", { id: "p3", px: 380 }]]);
  // The header's Pinned button says the column is open, and v or a click focuses it.
  expect(v.headerButtons().find((b) => b[0] === "th-pinned").slice(2, 7)).toEqual(["Go to the Pinned column (v)", "pinned", true, null, "Pinned"]);
  H.log = [];
  v.key(keyEv("v"), cx);
  expect(log).toEqual([["run", "pane.focus", { pane: "p3" }]]);
  // The Pinned pane: a second panel with view "pinned", which finds its own pane and shows the pins.
  v.sel = v.turnKeys(v.rows())[1];
  v.action("pin", cx);
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]); // the column is open already
  await saved(); // the main pane's pins.json, which the Pinned pane reads
  const props = state.props;
  state.props = { ...props, view: "pinned" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  await new Promise((r) => setTimeout(r, 20));
  expect(w.pinnedPane).toBe(true);
  expect(w.view).toBe("pinned");
  expect(w.me().pane).toBe("p3");
  expect(w.rows().filter((r) => r.kind === "turn").length).toBe(1);
  // The pins read from the top, pin 1 first, with no spacer to push them to the bottom.
  w.listH = 900;
  w.rowsKey = null;
  expect(w.rows()[0].kind).not.toBe("spacer");
  // Its header: the Pinned heading, no badge, the unpin button and "All turns", at every
  // width: the unpin is the one click that needs no row's place, so it stays under 300 px
  // too, where a list that scrolls has no row buttons.
  for (const width of [240, 320]) {
    w.width = width;
    expect(w.headerButtons().map((b) => [b[0], b[6]])).toEqual([["th-pin", null], ["th-pinned", "All turns"]]);
    expect(w.headerButtons()[1][2]).toBe("Back to Threads, all turns (v)");
  }
  // At 240 px the text keeps 30 px: the pane less its 20 px padding, the heading's 74, the
  // unpin's 32 and All turns' 84. "1 of 7" (40 px) would not fit there, so under 300 px the
  // count reads "1/7" (20 px); from 300 px it is "1 of 7" again.
  w.width = 240;
  expect(w.headerLayout().badge).toBe(0);
  expect(w.headerLayout().text).toBe(240 - 20 - 74 - 32 - 84);
  expect(w.headerLayout().text).toBeGreaterThanOrEqual(Math.ceil("1/7".length * 6.6));
  expect(w.headerLayout().text).toBeLessThan(Math.ceil("1 of 7".length * 6.6));
  H.rec = []; w.header(theme); const wh = rec; H.rec = null;
  const ws = wh.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(ws.slice(0, 2)).toEqual(["Pinned", "1/7"]);
  w.width = 320;
  expect(w.headerText()).toBe("1 of 7");
  expect(w.headerLayout().text).toBeGreaterThanOrEqual(Math.ceil("1 of 7".length * 6.6));
  w.width = 240;
  expect(ws).not.toContain("Claude");
  // The accent: the header's tint, and its bar along the top.
  expect(wh.some((e) => e[0] === "bg" && e[1] === alphaForTest(theme.accent, 0.08))).toBe(true);
  // Threads itself keeps a plain header.
  H.rec = []; w.view = "all"; w.pinnedPane = false; w.header(theme); const plainHead = rec; H.rec = null; w.view = "pinned"; w.pinnedPane = true;
  expect(plainHead.some((e) => e[0] === "bg" && e[1] === alphaForTest(theme.accent, 0.08))).toBe(false);
  draw(w, cx2);
  expect(state.shared["threads.byTerminal"].t4).toEqual({ pane: "p2" });
  // v in the Pinned pane goes back to the main pane; Esc does not leave the Pinned view there.
  H.log = [];
  w.key(keyEv("v"), cx2);
  expect(log).toEqual([["run", "pane.focus", { pane: "p2" }]]);
  w.key(keyEv("escape"), cx2);
  expect(w.view).toBe("pinned");
  // = and - in the column: the column 40 px wider or narrower and Threads the other way, so
  // the terminal keeps its width (a drag on the divider between them resizes Threads alone).
  state.shared["threads.width"] = { p2: 698, p3: 250 }; // measured: the px sizes less the 2 px frame
  H.log = [];
  // Long after the split: right after it a step waits for the width the column was sent (alone.js).
  const clock = Date.now;
  Date.now = () => clock() + 5000;
  w.key(keyEv("="), cx2);
  Date.now = clock;
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p3", px: 292 }, { id: "p2", px: 660 }]);
  H.log = [];
  v.key(keyEv("-"), cx);
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p3", px: 252 }, { id: "p2", px: 700 }]);
  // No cap at the reading width: Threads takes all 40 px however narrow its column is.
  state.shared["threads.width"] = { p2: 543, p3: 290 };
  H.log = [];
  v.key(keyEv("-"), cx);
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p3", px: 252 }, { id: "p2", px: 585 }]);
  // The column's footer: the same one row, ? keybindings last (- and = are on the sheet).
  expect(w.footerHints().map((x) => x.join(" "))).toEqual(["↑↓ next pin", "? keybindings"]);
  // Threads closes, with the keyboard on the terminal: the column closes too, once.
  H.focusNow = { pane: "p1", terminal: "t4" };
  H.log = [];
  state.panes = state.panes.filter((p) => p.pane !== "p2");
  w.poll(cx2);
  w.poll(cx2);
  expect(log.filter(([, n]) => n === "pane.close")).toEqual([["run", "pane.close", { pane: "p3" }]]);
  state.props = props;
});

// ---- day headers in the Pinned view ----------------------------------------------------

const headsAndPins = (v) => v.rows().filter((r) => r.kind === "pday" || r.kind === "turn")
  .map((r) => (r.kind === "pday" ? `day ${r.name}` : `pin ${r.pinNo}`));

test("Pinned view: pins all from one day get one day header, above the first pin", async () => {
  const { v, cx } = await pinsShown(["--extra", "6"], [4, 1, 3]);
  const rows = v.rows();
  expect(rows[0].kind).toBe("pday");
  expect(rows.filter((r) => r.kind === "pday").length).toBe(1);
  expect(headsAndPins(v).slice(1)).toEqual(["pin 1", "pin 2", "pin 3"]);
  expect(rows[0].name).toMatch(/^(Today|Yesterday|[A-Z][a-z]+day \d{1,2} [A-Z][a-z]{2})$/);
  expect(v.height(rows[0])).toBe(30);
  // It is not a turn: the arrows and the digits still move between pins only.
  expect(v.turnKeys(rows).length).toBe(3);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.rows[0]).toBe("pday");
});

test("Pinned view: pins across days show oldest first, with one day pill per day, whatever order they were pinned in", async () => {
  // Four turns 12 hours apart from 1 Nov 09:12 UTC span two or three local days.
  const { v, k } = await pinsShown(["--only", "4", "--gap", "43200"], [3, 0, 2, 1]);
  const turns = v.rows().filter((r) => r.kind === "turn");
  expect(turns.map((r) => r.key)).toEqual([k[0], k[1], k[2], k[3]]);
  expect(turns.map((r) => r.pinNo)).toEqual([1, 2, 3, 4]);
  // One pill per day, each above that day's first pin.
  const heads = v.rows().filter((r) => r.kind === "pday");
  const days = new Set(turns.map((r) => dayKey(r.turn.ts)));
  expect(heads.length).toBe(days.size);
  expect(new Set(heads.map((r) => r.name)).size).toBe(heads.length);
  for (const r of heads) expect(r.count).toBeUndefined();
});

test("pin numbers follow time order: pinning an older turn renumbers the newer pins, unpinning closes the gap", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const k = keys();
  for (const i of [4, 2]) { v.sel = k[i]; v.action("pin", cx); }
  expect(toastText(v)).toMatch(/press 1 to come back$/); // #3 is older than #5, so it is 1
  expect([v.pinNumber(v.findTurn(k[2])), v.pinNumber(v.findTurn(k[4]))]).toEqual([1, 2]);
  v.sel = k[0]; v.action("pin", cx);
  expect([0, 2, 4].map((i) => v.pinNumber(v.findTurn(k[i])))).toEqual([1, 2, 3]);
  expect(v.headerButtons().find((b) => b[0] === "th-pinned")[6]).toBe("Pinned 3");
  // The digit keys follow the numbers: 2 goes to the middle pin.
  v.goPin(1, cx);
  expect(v.sel).toBe(k[2]);
  v.sel = k[0]; v.action("pin", cx); // unpin the oldest
  expect([2, 4].map((i) => v.pinNumber(v.findTurn(k[i])))).toEqual([1, 2]);
  v.goPin(0, cx);
  expect(v.sel).toBe(k[2]);
});

test("pins saved in the order they were pinned load oldest first, all of them, with the file left as it was", async () => {
  const first = await pinPane("--extra", "6");
  const k = first.keys();
  for (const i of [5, 1, 3]) { first.v.sel = k[i]; first.v.action("pin", first.cx); }
  const saved = await pinsIdle().then(() => recordFiles[PINS]);
  const order = (j) => allPins(JSON.parse(j)).map((p) => p.n);
  expect(order(saved)).toEqual([6, 2, 4]); // the file keeps the order they were pinned in
  // A new pane reads that file as an older build wrote it.
  const { v } = await pane(fixture("--extra", "6"));
  await until(() => v.pinsRead, "the first read of pins.json");
  expect(v.pinnedList().map((p) => p.turn?.n)).toEqual([2, 4, 6]);
  expect(v.pinnedList().map((p) => p.state)).not.toContain("gone");
  expect(order(recordFiles[PINS])).toEqual([6, 2, 4]); // loading changed nothing
});

test("Pinned view: Today and Yesterday roll over at midnight, and the 1 s timer redraws when the day changes", async () => {
  const { v, cx } = await pinsShown(["--extra", "3"], [2, 0]);
  const ts = v.rows().find((r) => r.kind === "turn").turn.ts;
  const real = Date.now;
  const d = new Date(ts);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  const tick = cx.everies.find((x) => x.ms === 1000).fn;
  let notes = 0;
  cx.notifyHook = () => { notes++; };
  try {
    Date.now = () => midnight - 60000; // one minute before midnight, the pins' day
    tick(cx);
    expect(v.rows()[0]).toMatchObject({ kind: "pday", name: "Today" });
    expect(v.rows()[0].date).toMatch(/^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}$/);
    notes = 0;
    tick(cx);
    expect(notes).toBe(0); // the same day: no redraw for it
    Date.now = () => midnight + 60000; // one minute after
    tick(cx);
    expect(notes).toBe(1);
    expect(v.rows()[0]).toMatchObject({ kind: "pday", name: "Yesterday" });
    Date.now = () => midnight + 86400000 + 60000; // a day later
    tick(cx);
    expect(v.rows()[0].name).toMatch(/^[A-Z][a-z]+day \d{1,2} [A-Z][a-z]{2}$/);
    expect(v.rows()[0].date).toBe(null);
  } finally { Date.now = real; cx.notifyHook = null; }
});

test("Pinned view: a digit key brings its pin to the top with the day header above it", async () => {
  const { v, cx } = await pinsShown(["--extra", "4"], [3, 1]);
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]) };
  v.goPin(0, cx);
  expect(v.scrollTo).toMatchObject({ how: "head" });
  v.scrollTo.until = 0;
  cx.timers = [];
  draw(v, cx);
  cx.flush();
  const rows = v.rows();
  const pin = rows.findIndex((r) => r.key === v.pinnedList()[0].key); // a row or an open card's head
  expect(rows[pin - 1].kind).toBe("pday");
  expect(scrolled.at(-1)).toEqual([pin - 1, "top"]);
});

test("Pinned column: the same day headers as the narrow view, drawn as a compact pill with no count", async () => {
  const { v, cx } = await pinsShown(["--only", "4", "--gap", "43200"], [3, 0]);
  const narrow = headsAndPins(v);
  // The column draws the same rows (pinnedRows): compare with a Pinned pane at 252 px.
  v.width = 252; v.rowsKey = null;
  expect(headsAndPins(v)).toEqual(narrow);
  const head = v.rows().find((r) => r.kind === "pday");
  H.rec = []; v.item(theme, head, true, 30); const calls = rec; H.rec = null;
  const words = calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(words[0]).toBe(head.name);
  expect(words.join(" ")).not.toMatch(/turn/);
  expect(calls.some((e) => e[0] === "text_size" && e[1] === 11.5)).toBe(true);
  draw(v, cx);
});

// ---- compact rows in the Pinned view ---------------------------------------------------

// The Pinned column's list at a 1150 px window, measured on a test window (debug listH): the
// pane is 1032 px, less the header, the footer and the day strip.
const PIN_LIST_H = 926;

test("Pinned view: each closed pin is a compact row, its digit, number, time, two prompt lines and one reply line", async () => {
  const { v, cx } = await pinsShown(["--extra", "6"], [7, 3, 5]);
  const rows = compactPins(v);
  expect(rows.map((r) => r.pinNo)).toEqual([1, 2, 3]);
  for (const r of rows) {
    expect(r.compact).toBe(true);
    expect(r.shape.prompt.length).toBeGreaterThanOrEqual(1);
    expect(r.shape.prompt.length).toBeLessThanOrEqual(2);
    expect(typeof r.shape.reply).toBe("string");
    // Every line has a fixed height, so the row is what it states: 95 px with two prompt lines.
    expect(v.height(r)).toBe(r.shape.prompt.length === 2 ? 95 : 76);
  }
  const r = rows[1];
  v.sel = rows[0].key;
  const calls = itemWords(v, r);
  const words = calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(words[0]).toBe("2"); // the digit leads
  expect(words).toContain(`#${r.turn.n}`);
  expect(words).toContain(fmtTimeForTest(r.turn.ts));
  for (const l of r.shape.prompt) expect(words).toContain(l);
  expect(words).toContain(r.shape.reply);
  expect(words.join(" ")).not.toMatch(/tokens|tool call/); // no stats line
  // The selected pin has the list's fill and its bar.
  expect(calls.some((e) => e[0] === "bg" && e[1] === theme.selected)).toBe(false);
  v.sel = r.key;
  expect(itemWords(v, r).some((e) => e[0] === "bg" && e[1] === theme.selected)).toBe(true);
  // A reply not read yet puts a dot on the row, and reading it takes the dot away.
  expect(itemWords(v, r).some((e) => e[0] === "id" && e[1] === "th-pin-new-2")).toBe(false);
  v.pinnedList()[1].turn.followups = 2;
  v.pinVer++;
  const fresh = compactPins(v)[1];
  expect(fresh.fresh).toBe(true);
  expect(itemWords(v, fresh).some((e) => e[0] === "id" && e[1] === "th-pin-new-2")).toBe(true);
  v.goPin(1, cx);
  v.action("escape", cx);
  expect(compactPins(v)[1].fresh).toBe(false);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.detail.filter((x) => x.startsWith("pin#")).length).toBe(3);
});

test("Pinned column: five pins, one day apart, fit a 240 to 400 px column at a 1150 px window without scrolling", async () => {
  const { v, cx } = await pinsShown(["--only", "5", "--gap", "86400"], [4, 2, 0, 3, 1]);
  for (const width of [240, 280, 320, 400]) {
    v.width = width;
    v.rowsKey = null;
    const rows = v.rows();
    expect(rows.filter((r) => r.kind === "pday").length).toBe(5);
    expect(compactPins(v).length).toBe(5);
    expect(compactPins(v).every((r) => r.compact)).toBe(true);
    const total = rows.reduce((sum, r) => sum + v.height(r), 0);
    expect(total).toBeLessThanOrEqual(PIN_LIST_H);
    draw(v, cx);
    expect(lastList.sizes.reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(PIN_LIST_H);
  }
  // The longest rows (two prompt lines each) with a pill over each still fit, from the
  // heights the code states, not from numbers copied into the test.
  const pday = v.rows().find((r) => r.kind === "pday");
  expect(5 * pinRowHeight(2) + 5 * v.height(pday)).toBeLessThanOrEqual(PIN_LIST_H);
  // And so do five pins whose prompts are long enough to wrap: every row is two lines.
  const pinned = v.pinnedList();
  for (const p of pinned) p.turn.prompt = `${p.turn.n} Make the checkout page remember the last shipping address and fill it in again next time. `.repeat(4);
  // A pin is found by its prompt, so give each pin its turn's new id.
  for (const p of pinned) p.pin.id = [...turnIds(p.s.turns)].find(([, t]) => t === p.turn)[0];
  for (const s of v.sessions) s.version++;
  v.pinVer++;
  v.width = 240;
  v.rowsKey = null;
  const long = v.rows();
  expect(compactPins(v).map((r) => r.shape.prompt.length)).toEqual([2, 2, 2, 2, 2]);
  expect(compactPins(v).every((r) => v.height(r) === pinRowHeight(2))).toBe(true);
  expect(long.reduce((sum, r) => sum + v.height(r), 0)).toBeLessThanOrEqual(PIN_LIST_H);
  draw(v, cx);
});

test("Pinned column: seven pins, one day apart, fit a 240 to 400 px column at a 1150 px window without scrolling", async () => {
  const { v, cx } = await pinsShown(["--only", "7", "--gap", "86400"], [6, 4, 2, 0, 3, 1, 5]);
  for (const width of [240, 280, 320, 400]) {
    v.width = width;
    v.rowsKey = null;
    const rows = v.rows();
    expect(rows.filter((r) => r.kind === "pday").length).toBe(7);
    expect(compactPins(v).map((r) => r.pinNo)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    draw(v, cx);
    expect(lastList.sizes.reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(PIN_LIST_H);
  }
  // The longest rows (two prompt lines each) with a pill over each still fit.
  const pday = v.rows().find((r) => r.kind === "pday");
  expect(7 * pinRowHeight(2) + 7 * v.height(pday)).toBeLessThanOrEqual(PIN_LIST_H);
});

test("a closed running pin keeps its clock ticking: the 1 s timer still sees a live turn shown", async () => {
  const { v, cx } = await pinPane("--only", "0", "--agents", "--open");
  state.terminals[0].status = "working";
  const k = v.turnKeys(v.rows());
  v.sel = k.at(-1);
  v.action("pin", cx);
  v.width = 400;
  v.key(keyEv("v"), cx);
  expect(v.view).toBe("pinned");
  v.sel = null;
  v.rowsKey = null;
  const pin = compactPins(v).find((r) => r.running);
  expect(pin?.compact).toBe(true);
  expect(pin.live).toBe(false);
  expect(v.liveShown).toBe(true);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.live).toMatch(/Working/);
  // Needs you: the 5 s read stops, so only the 1 s timer moves the clock.
  state.terminals[0].status = "blocked";
  v.rowsKey = null;
  v.rows();
  expect(v.liveShown).toBe(true);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.live).toMatch(/Needs you/);
});

test("a compact pin opens as a card with Enter, a click or its digit, and closes back to its row", async () => {
  const { v, cx, k } = await pinsShown(["--extra", "6"], [2, 4]);
  const kinds = (key) => v.rows().filter((r) => r.key === key || r.key?.endsWith?.(`:${key}`)).map((r) => (r.compact ? "pin" : r.kind));
  v.sel = k[2];
  v.key(keyEv("enter"), cx);
  expect(v.open.has(k[2])).toBe(true);
  expect(kinds(k[2])).toContain("head");
  expect(kinds(k[2])).not.toContain("pin");
  v.key(keyEv("escape"), cx);
  expect(kinds(k[2])).toEqual(["pin"]);
  v.click(k[4], cx);
  afterPress(cx);
  expect(v.open.has(k[4])).toBe(true);
  expect(kinds(k[4])).toContain("head");
  v.click(k[4], cx);
  expect(kinds(k[4])).toEqual(["pin"]);
  v.goPin(0, cx);
  expect(v.sel).toBe(k[2]);
  expect(kinds(k[2])).toContain("head");
  // A pin whose turn is gone keeps its line of text (its saved time puts it first).
  v.pinnedList()[1].pin.id = "1|nothing|1";
  v.pinVer++;
  expect(v.rows().find((r) => r.kind === "note")?.text).toMatch(/^1 · #\d+ is no longer in this session\. Click to unpin it\.$/);
  draw(v, cx);
});

test("the first pin opens the Pinned column when there is room and keeps the keyboard in Threads; a closed column stays closed", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const k = keys();
  v.width = 960;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  draw(v, cx);
  H.log = [];
  v.sel = k[2];
  v.key(keyEv("p"), cx);
  expect(toastText(v)).toMatch(/^Pinned #\d+ · in the Pinned column · press 1 to come back$/);
  expect(log.filter(([, n]) => n === "pane.split").length).toBe(1);
  // A second pin while the split is on its way asks for no second column.
  v.sel = k[3];
  v.key(keyEv("p"), cx);
  expect(log.filter(([, n]) => n === "pane.split").length).toBe(1);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  H.log = [];
  state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 300 };
  v.settleSplit();
  expect(log.map((x) => x.slice(1))).toEqual([["pane.focus", { pane: "p2" }], ["layout.resize", { id: "p3", px: 424 }]]);
  draw(v, cx);
  // The owner closes the column: the next pin does not open it again, and v still does.
  state.panes = state.panes.filter((p) => p.pane !== "p3");
  draw(v, cx);
  H.log = [];
  v.sel = k[4];
  v.key(keyEv("p"), cx);
  expect(toastText(v)).toMatch(/^Pinned #\d+ · press 3 to come back$/);
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  v.key(keyEv("v"), cx);
  expect(log.filter(([, n]) => n === "pane.split").length).toBe(1);
});

test("the Pinned column keeps the width the owner leaves it at, not the split's own resize", async () => {
  const { v, cx } = await pinPane("--extra", "6");
  v.width = 960;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  draw(v, cx);
  // In the column: its first sizes (Herdr's default, then the split's resize) are not kept.
  const col = new Threads();
  col.pinnedPane = true;
  col.me = () => ({ pane: "p3" });
  col.paneW = 250;
  col.shareWidth();
  col.paneW = 382;
  col.shareWidth();
  expect(state.shared["threads.pinWidth"]).toBeUndefined();
  // Once settled, a drag to 298 px is kept as Herdr's size, the frame included.
  col.firstSizeAt = Date.now() - 2000;
  col.paneW = 298;
  col.shareWidth();
  expect(state.shared["threads.pinWidth"]).toEqual({ px: 300 });
  // The next column opens at that width.
  H.log = [];
  v.key(keyEv("v"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p2", px: 962 }, { id: "p3", px: 300 }]);
  // The fit button's own resize of the column is not taken as the owner's choice.
  state.shared["threads.pinWidth"] = { px: 300, hold: Date.now() + 1500 };
  col.paneW = 340;
  col.shareWidth();
  expect(state.shared["threads.pinWidth"].px).toBe(300);
  state.panes = state.panes.filter((p) => p.pane !== "p3");
});

test("Threads opening with pins opens the Pinned column once, from 480 px, and not under it", async () => {
  const first = await pinPane("--extra", "6");
  H.log = [];
  first.v.sel = first.keys()[1];
  first.v.action("pin", first.cx); // at 380 px: no column
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  const file = await saved();
  for (const [width, px] of [[479, null], [498, 298]]) {
    H.log = [];
    recordFiles[PINS] = JSON.stringify(file);
    const w = new Threads();
    const cx2 = makeCx();
    state.shared = { "threads.byTerminal": { t4: { pane: "p2" } } };
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    w.init(state.props, cx2);
    w.width = width;
    await settle(w);
    await new Promise((r) => setTimeout(r, 20));
    draw(w, cx2);
    draw(w, cx2);
    expect(w.pinnedList().length).toBe(1);
    expect(log.filter(([, n]) => n === "pane.split").length).toBe(px ? 1 : 0);
    if (!px) { expect(w.view).toBe("all"); continue; }
    state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
    state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 300 };
    w.settleSplit();
    expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p2", px: width + 2 }, { id: "p3", px }]);
    expect(log.filter(([, n]) => n === "pane.focus")).toEqual([["run", "pane.focus", { pane: "p2" }]]);
  }
});

test("the header fits at the widths Threads has beside the column: the Pinned button is labelled, Jump to latest is a pill below, and under 300 px agents give way", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--agents");
  v.sel = keys()[0];
  v.action("pin", cx);
  // From 440 px the agent's state ("Done", about 47 px) sits beside the badge.
  for (const [width, text] of [[260, 60], [380, 110], [500, 110], [640, 250]]) {
    v.width = width;
    const ids = v.headerButtons().map((b) => b[0]);
    expect(ids.includes("th-agents")).toBe(width >= 300);
    expect(ids.includes("th-pin")).toBe(false);
    expect(ids.includes("th-latest")).toBe(false);
    expect(v.headerButtons().find((b) => b[0] === "th-pinned")[6]).toBe("Pinned 1");
    expect(v.headerLayout().text).toBeGreaterThanOrEqual(text);
    draw(v, cx);
  }
});

test("a reply block is one list item however tall, so a drag can cross its paragraphs", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  v.width = 500;
  v.rootH = 300; // a short pane, so the long reply's prose is taller than it
  v.listH = 200;
  for (const k of keys()) v.toggle(k, cx);
  const md = v.rows().filter((r) => r.kind === "md");
  const tall = md.find((r) => r.src.includes("Paragraph 1:"));
  expect(v.mdHeight(tall.src)).toBeGreaterThan(v.rootH);
  for (const i of [1, 2, 3, 4, 5, 6]) expect(tall.src).toContain(`Paragraph ${i}:`);
  expect(md.filter((r) => r.src.includes("Paragraph")).length).toBe(1);
  expect(md.every((r) => !/^md:.*\.\d+$/.test(r.key))).toBe(true);
  draw(v, cx);
});

test("a pin left on a paragraph by the earlier build: a second press returns to the start of its block", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  const a = twoBlocks(keys);
  v.toggle(a, cx);
  v.action("pin", cx);
  const pin = v.pinnedList()[0].pin;
  pin.anchor = ["md", "2.1"]; // a paragraph item, which no longer exists
  pin.whole = true;
  v.toggle(a, cx);
  v.sel = keys().at(-1);
  v.listH = 60;
  v.key(keyEv("1"), cx);
  v.key(keyEv("1"), cx);
  v.scrollTo.until = 0;
  const rows = v.rows();
  expect(rows.some((r) => r.key === `md:${a}:2.1`)).toBe(false);
  expect(v.scrollTo).toMatchObject({ key: `md:${a}:2.1`, or: [`md:${a}:2`] });
  expect(rows.some((r) => r.key === `md:${a}:2`)).toBe(true);
  draw(v, cx);
  expect(v.scrollTo).toMatchObject({ key: `resume:${a}`, or: [`md:${a}:2`] });
  v.scrollTo.until = 0;
  draw(v, cx);
  expect(v.scrollTo).toBe(null);
});

test("adding a pin does not change the list items of a reply", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6", "--long");
  v.rootH = 500;
  v.listH = 400;
  const a = keys()[0];
  v.toggle(a, cx);
  const items = () => v.rows().filter((r) => r.kind === "md").map((r) => r.key).join(",");
  const before = items();
  v.action("pin", cx);
  expect(items()).toBe(before);
});

test("a part that fails to draw shows as an error row, not a blank list", async () => {
  const { v, cx } = await pinPane();
  const key = v.turnKeys(v.rows())[1];
  v.toggle(key, cx);
  const item = v.item.bind(v);
  // Before the guard, one throw here blanked every row on screen until a scroll or resize.
  v.item = (t, r, ...rest) => { if (r.kind === "you") throw new Error("test failure in you"); return item(t, r, ...rest); };
  expect(() => draw(v, cx)).not.toThrow();
  const drawn = lastList.draw({ start: 0, end: lastList.keys.length });
  expect(drawn.length).toBe(lastList.keys.length);
  expect(v.drawError).toMatchObject({ msg: "test failure in you", kind: "you", key: `you:${key}` });
  draw(v, cx);
  expect(state.shared["threads.drawError"]).toMatchObject({ msg: "test failure in you", kind: "you" });
  expect(toastText(v)).toBe("Part of a turn could not be drawn. The details are saved for the owner.");
  v.item = item;
});

test("the list measuring its first item does not move a pin's place", async () => {
  const { v, cx } = await pinPane();
  // The third of the person's own turns (the task notification's row before it is folded).
  const key = v.turnKeys(v.rows()).filter((k) => !v.findTurn(k).agent)[2];
  v.toggle(key, cx);
  v.togglePin(key, cx);
  v.placeHold = null; v.placeBase = null;
  draw(v, cx);
  const rows = v.rows();
  const at = rows.findIndex((r) => r.key === `you:${key}`);
  expect(at).toBeGreaterThan(0);
  lastList.draw({ start: at, end: Math.min(rows.length, at + 3) });
  // gpui asks for item 0 alone to measure the list's width; the top is still the YOU part.
  lastList.draw({ start: 0, end: 1 });
  expect(v.topKey).toBe(`you:${key}`);
  expect(v.pinnedAll().find((p) => p.key === key).pin.anchor).toEqual(["you", null]);
});
