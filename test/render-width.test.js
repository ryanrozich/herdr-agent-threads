// bun test: the column's width, on the render harness (test/render-harness.js): the steps a
// pane opens and resizes to, the probe for a weight, and the widths kept for a pane that comes
// back to them. Moved whole from render.test.js, in the order they had there; helpers that more
// than one render file uses are in test/render-shared.js.
import { test, expect, spyOn } from "bun:test";
import { keepingWeight, weightLine, weightFor, weightNear, REWRAP_PAUSE_MS } from "../mods/agent-threads/ui.js";

import {
  columnWidth,
  draw,
  fixture,
  frame,
  H,
  handlerAfterId,
  keyEv,
  log,
  pane,
  rec,
  settleRows,
  setup,
  state,
  theme,
} from "./render-harness.js";
import {
  cardOf,
  idsIn,
  longSession,
  resized,
  rowSig,
  strsOf,
  weightPane,
} from "./render-shared.js";

setup();

test("Cmd-Shift-T opens Threads at its step's width: a wider pane shrinks to it once, a narrower one keeps its width and goes to a weight", async () => {
  // The step goes by the pane's px (its measured width and the 2 px frame): 1200 is 120
  // characters (902 px), 800 is 90 (704), 650 is 70 (573); at 18 px 900 is 90 (873).
  for (const [measured, size, want] of [[1200, 14, 902], [800, 14, 704], [650, 14, 573], [900, 18, 873], [480, 14, null]]) {
    const { v, cx } = await pane(fixture("--extra", "2"));
    v.prefs = { ...v.prefs, textSize: size };
    // The fixture has pins: no Pinned column opening by itself here.
    v.pinAutoDone = true;
    state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
    state.shared["threads.fit"] = { p2: true, p9: true };
    v.paneW = measured;
    H.log = [];
    v.poll(cx);
    v.poll(cx);
    const resized = log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);
    // A narrower pane is half the row the split made: with the terminal at weight 1, weight 1.
    expect(resized).toEqual(want ? [{ id: "p2", px: want }] : [{ id: "p1", weight: 1 }, { id: "p2", weight: 1 }]);
    // Once only: the flag is gone, and another pane's flag stays.
    expect(state.shared["threads.fit"]).toEqual({ p9: true });
  }
  // A pane the launcher did not just open (a restart, an existing layout, a drag) is never
  // asked back: no snap-back at any width.
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.pinAutoDone = true;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  for (const w of [900, 960, 1400, 600]) {
    v.paneW = w;
    H.log = [];
    v.poll(cx);
    v.poll(cx);
    expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
  }
  // The header offers the fit button while the pane is wider than its step's width; w fits it.
  v.paneW = 960;
  draw(v, cx);
  expect(v.chars()).toBe(120);
  expect(v.headerButtons().map((b) => b[0])).toContain("th-fit");
  H.log = [];
  v.key(keyEv("w"), cx);
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p2", px: 902 }]);
  v.paneW = 900;
  draw(v, cx);
  expect(v.headerButtons().map((b) => b[0])).not.toContain("th-fit");
  // Between two steps (800 px shows 90 characters): w takes it to 704.
  v.paneW = 798;
  draw(v, cx);
  expect(v.headerButtons().map((b) => b[0])).toContain("th-fit");
  H.log = [];
  v.key(keyEv("w"), cx);
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p2", px: 704 }]);
});

test("a pane wider than its step lays the turns out in a centred column that wide, scaled with Text size", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  // The text is at most its step's line, with gutters that give way to 24 px before it does,
  // and the rows pad 16 px inside the column: at 14 px 461, 592 or 790 + 32; at 18 px a 960
  // px pane is 90 characters, 761 + 32.
  for (const [paneW, size, col] of [[648, 14, 493], [748, 14, 624], [960, 14, 822], [960, 18, 793], [500, 14, 484], [300, 14, 284]]) {
    v.colStep = null;
    v.prefs = { ...v.prefs, textSize: size };
    v.paneW = paneW;
    draw(v, cx);
    expect(v.width).toBe(col);
    expect(v.pw()).toBe(paneW);
    expect(v.colLeft()).toBe((paneW - col) / 2);
  }
  // The header and the Pinned column go by the pane, not the column.
  v.prefs = { ...v.prefs, textSize: 14 };
  v.paneW = 960;
  draw(v, cx);
  expect(v.headerLayout().width).toBe(960);
  expect(v.headerButtons().find((b) => b[0] === "th-pinned")[2]).toBe("Open the Pinned column beside Threads (v)");
});

// The column steps with the pane (the ticket's eight scenarios). A pane's px is its measured
// width (paneW) and Herdr's 2 px frame. Between two steps nothing re-wraps: the column and
// every row's layout stay as they were, and only the margins beside the column move.
async function colPane(px) {
  const { v, cx } = await pane(fixture("--extra", "4"));
  v.pinAutoDone = true;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  const at = (w) => { v.paneW = w - 2; v.sizeAt = Date.now() - 1000; draw(v, cx); };
  at(px);
  H.log = [];
  return { v, cx, at };
}
// The characters a line holds: the text's px over the width readType gives a character.
const lineChars = (v) => Math.round(v.prose() / (0.47 * v.prefs.textSize));

test("scenario: a pane between 573 and 703 px shows the narrowest column, centred", async () => {
  const { v } = await colPane(650);
  expect(lineChars(v)).toBe(70);
  expect([v.prose(), lineChars(v)]).toEqual([461, 70]);
  expect(v.width).toBe(461 + 32);
  expect(v.colLeft()).toBe((648 - v.width) / 2);
  expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
});

test("scenario: a drag that crosses 704 px keeps the 70 character column until the pane is still", async () => {
  const { v, cx } = await colPane(650);
  // A re-wrap that took long last time: the column holds through a drag.
  v.rewrapMs = 151;
  const before = [v.width, v.prose()];
  for (const w of [690, 720, 760]) {
    v.paneW = w - 2;
    v.sizeAt = Date.now();
    draw(v, cx);
    // Past 704 the pane wants 90 characters; the column waits.
    expect(v.widthHeld).toBe(w >= 704);
    expect(v.paneStep()).toBe(w >= 704 ? 90 : 70);
    expect(v.chars()).toBe(70);
    expect(lineChars(v)).toBe(70);
    expect([v.width, v.prose()]).toEqual(before);
  }
  // Still for 400 ms, past the old 300 ms: still held.
  v.sizeAt = Date.now() - 400;
  draw(v, cx);
  expect(v.widthHeld).toBe(true);
  expect(v.chars()).toBe(70);
  // Still for REWRAP_PAUSE_MS (1.2 s): the step the pane wants.
  expect(REWRAP_PAUSE_MS).toBe(1200);
  v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 50;
  draw(v, cx);
  expect(v.widthHeld).toBe(false);
  expect(v.chars()).toBe(90);
  expect(lineChars(v)).toBe(90);
});

test("scenario: a resize inside a step waits for nothing: no hold, no timer, no rows built again", async () => {
  const { v, cx } = await colPane(750);
  v.rewrapMs = 151;
  settleRows(v, cx);
  const [key, width] = [v.rowsKey, v.width];
  for (const w of [780, 860, 720, 900]) {
    cx.timers = [];
    v.paneW = w - 2;
    v.sizeAt = Date.now();
    draw(v, cx);
    expect(v.chars()).toBe(90);
    expect(v.widthHeld).toBe(false);
    expect(cx.timers.filter((x) => x.ms >= 100)).toEqual([]);
    expect(v.width).toBe(width);
    expect(v.rowsKey).toBe(key);
  }
});

test("scenario: a pane widened from 650 to 750 px shows the 90 character column", async () => {
  const { v, at } = await colPane(650);
  at(750);
  expect(lineChars(v)).toBe(90);
  expect([v.prose(), lineChars(v)]).toEqual([592, 90]);
  expect(v.colLeft()).toBe((748 - v.width) / 2);
});

test("scenario: a pane widened from 750 to 950 px shows the 120 character column", async () => {
  const { v, at } = await colPane(750);
  at(950);
  expect(lineChars(v)).toBe(120);
  expect([v.prose(), lineChars(v)]).toEqual([790, 120]);
});

test("scenario: resizing from 750 to 850 px re-wraps nothing; only the margins beside the column grow", async () => {
  const { v, cx, at } = await colPane(750);
  // Every turn open, so each reply's wrapped lines are in the heights.
  for (const k of v.turnKeys(v.rows())) v.open.add(k);
  v.rowsKey = null;
  draw(v, cx);
  const heights = () => v.rows().map((r) => v.height(r));
  const before = { width: v.width, prose: v.prose(), sig: v.sigBase(), h: heights(), left: v.colLeft() };
  expect(before.h.length).toBeGreaterThan(8);
  for (const w of [770, 800, 850]) {
    at(w);
    expect([lineChars(v), v.width, v.prose(), v.sigBase()]).toEqual([90, before.width, before.prose, before.sig]);
    expect(heights()).toEqual(before.h);
    expect(v.colLeft()).toBe((w - 2 - before.width) / 2);
  }
  expect(v.colLeft() - before.left).toBe(50);
});

test("scenario: a few px back across a switch point keep the column: 704 to 700 px stays at 90 characters", async () => {
  const { v, at } = await colPane(704);
  expect(lineChars(v)).toBe(90);
  for (const w of [703, 700, 690, 688]) { at(w); expect([w, lineChars(v), v.prose()]).toEqual([w, 90, 592]); }
});

test("scenario: the column steps down 16 px below where it stepped up: 704 to 680 px is 70 characters", async () => {
  const { v, at } = await colPane(704);
  at(680);
  expect([lineChars(v), v.prose(), lineChars(v)]).toEqual([70, 461, 70]);
  // The same from 120: down at 886, not at 901.
  const w = await colPane(902);
  expect(lineChars(w.v)).toBe(120);
  w.at(887);
  expect(lineChars(w.v)).toBe(120);
  w.at(885);
  expect(lineChars(w.v)).toBe(90);
});

test("scenario: a 500 px pane wraps the text to its own width with 24 px each side, and nothing runs past its right edge", async () => {
  const { v, cx } = await colPane(500);
  // The narrowest step, its line cut to the pane: 450 px, about 68 characters.
  expect([v.prose(), lineChars(v)]).toEqual([498 - 48, 68]);
  expect(v.side()).toBe(24);
  expect(v.colLeft() + v.width).toBeLessThanOrEqual(v.pw());
  // Every list item fits the column: none is wider than the pane.
  H.rec = [];
  const rows = v.rows();
  v.listItems(theme, rows, rows.map(() => 400), { start: 0, end: rows.length }, true, false);
  const ws = rec.filter((e) => e[0] === "w" || e[0] === "max_w").map((e) => e[1]).filter((x) => typeof x === "number");
  H.rec = null;
  expect(Math.max(...ws)).toBeLessThanOrEqual(v.pw());
  // No pane resize asked: no snap-back at any width.
  for (const w of [480, 520, 560]) { v.paneW = w; v.poll(cx); }
  expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
});

test("scenario: a settings file with the old width and keep-width switch opens with no error; the card has neither; Shift w does nothing", async () => {
  const { v, cx } = await colPane(900);
  const text = JSON.stringify({ width: "full", readingWidth: true, textSize: 14 });
  v.applyPrefs(text, cx);
  expect([v.prefsError, v.prefsNotes ?? []]).toEqual([null, []]);
  expect("width" in v.prefs || "readingWidth" in v.prefs).toBe(false);
  v.action("settings", cx);
  const g = cardOf(v);
  const gs = strsOf(g);
  for (const gone of ["Width", "Comfortable", "Wide", "Full", "Keep the pane at this width"]) expect(gs).not.toContain(gone);
  expect(idsIn(g).filter((id) => /^th-width-|^th-set-ruler|keep/i.test(id))).toEqual([]);
  v.closeSettings();
  // Shift w: no action, no notice, no resize, and the column as it was.
  const shiftW = keyEv("w", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } });
  const before = [lineChars(v), v.width, JSON.stringify(v.prefs)];
  v.toast = null;
  H.log = [];
  v.key(shiftW, cx);
  v.key(keyEv("W"), cx);
  draw(v, cx);
  expect([lineChars(v), v.width, JSON.stringify(v.prefs)]).toEqual(before);
  expect(v.toast).toBe(null);
  expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
  // The old actions are gone.
  for (const a of ["widthStep", "keepWidth", "width:wide"]) expect(v.action(a, cx)).toBeFalsy();
});

test("a table in a reply takes the pane's room past its step's line, as Full gave it: up to the pane less the gutters and the rail", async () => {
  const { v, at } = await colPane(1400);
  const key = v.turnKeys(v.rows()).at(-2);
  const turn = v.findTurn(key);
  const cells = Array.from({ length: 9 }, (_x, i) => `Column ${i} heading words`);
  turn.after = [`Plan:\n\n| ${cells.join(" | ")} |\n|${"---|".repeat(9)}\n| ${cells.map((c) => `${c} and a long value`).join(" | ")} |\n`];
  v.unshape(turn);
  v.rowsKey = null;
  for (const [px, chars] of [[650, 70], [750, 90], [950, 120], [1400, 120]]) {
    at(px);
    const row = v.rows().find((r) => r.kind === "turn" && r.key === key);
    const extra = v.tableExtra(row);
    const lane = v.railShown() ? 32 : 0;
    expect([px, v.chars()]).toEqual([px, chars]);
    // The table reaches the pane's room on the side it has least, less the gutter and the lane.
    const room = Math.min(v.colLeft() - lane, v.pw() - v.colLeft() - 32 - v.prose() - lane);
    expect(extra / 2).toBe(Math.floor(Math.max(0, room)));
  }
});

// Herdr's row for the weight tests: R px shared by the panes at a weight, the others'
// weights S. The last resize asked for applies: px as it is, a weight w as w R / (w + S) px,
// the pane's 2 px frame included. Applied a while ago, so the width has been still.
function herdr(v, R, S) {
  const a = resized().at(-1);
  if (a) v.paneW = (a.px ?? Math.round((a.weight * R) / (a.weight + S))) - 2;
  v.sizeAt = Date.now() - 1000;
}

test("weightLine: 1/px is a line in 1/weight, so two weights tried give the weight for any width; one measure and the line give it when only the room changed", () => {
  // R 1400 px, S 1.5: weight 1 lays the pane 560 wide, 2 lays it 800; 700 wide is 1.5.
  expect(keepingWeight([1, 560], [2, 800], 700)).toBe(1.5);
  const at = (w, R = 1400, S = 1.5) => (w * R) / (w + S);
  expect(keepingWeight([0.5, at(0.5)], [3, at(3)], 700)).toBe(1.5);
  expect(keepingWeight([1, at(1)], [1.2, at(1.2)], 300)).toBe(0.40909);
  const line = weightLine([1, at(1)], [2, at(2)]);
  expect(line.a).toBeCloseTo(1 / 1400, 9);
  expect(line.b / line.a).toBeCloseTo(1.5, 6);
  // The window 300 px wider (R 1700), the others' weights the same: one measure is enough.
  expect(weightNear(line, [1.5, at(1.5, 1700)], 700)).toBe(1.05);
  expect(at(1.05, 1700)).toBeCloseTo(700, 6);
  // With no line: as if the pane's own share were all that changed.
  expect(weightNear(null, [1, 560], 700)).toBe(1.25);
  // The same weight or width twice, or a width past the room: none.
  expect(weightLine([1, 560], [1, 560])).toBe(null);
  expect(weightLine([1, 560], [2, 560])).toBe(null);
  expect(weightFor(line, 1400)).toBe(null);
  expect(weightFor(null, 700)).toBe(null);
});

test("toWeight puts the main Threads pane on a weight that keeps its width: weight 1, a guess, then the measured one; the next one in the same row asks once", async () => {
  const { v, cx } = await weightPane({}, 560);
  v.toWeight();
  // Herdr's row: 1500 px, the others' weights 1.2. The pane is 560 wide (562 with its frame).
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  // Asked again while it measures: nothing new.
  v.toWeight();
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  for (let i = 0; i < 4; i++) { herdr(v, 1500, 1.2); v.poll(cx); }
  const asks = resized();
  expect(asks.every((a) => a.id === "p2" && a.px === undefined)).toBe(true);
  expect(asks.length).toBe(3);
  expect(asks[2].weight).toBeCloseTo((1.2 * 562) / (1500 - 562), 2);
  expect(Math.abs(v.paneW - 560)).toBeLessThanOrEqual(1);
  expect(v.weighing).toBe(null);
  // At its weight now: asked again, nothing.
  H.log = [];
  v.toWeight();
  expect(resized()).toEqual([]);
  // The window 450 px wider: the pane at its weight grows with it, and nothing asks it back.
  v.paneW = Math.round((v.weightNow * 1950) / (v.weightNow + 1.2)) - 2;
  v.sizeAt = Date.now() - 1000;
  expect(v.paneW).toBeGreaterThan(700);
  v.poll(cx);
  expect(resized()).toEqual([]);
  // w sizes it to its step's width, and one weight keeps that, from the width the old weight
  // gave in the new row and the line the last probe measured.
  draw(v, cx);
  const px = v.readingPx();
  v.key(keyEv("w"), cx);
  expect(resized()).toEqual([{ id: "p2", px }]);
  herdr(v, 1950, 1.2);
  v.poll(cx);
  herdr(v, 1950, 1.2);
  // It lands on its width again: no size change, so it counts after 400 ms.
  v.weighing.asked -= 500;
  v.poll(cx);
  expect(resized().length).toBe(2);
  expect(Math.abs(v.paneW - (px - 2))).toBeLessThanOrEqual(2);
  expect(v.weighing).toBe(null);
  expect(v.weightNow).toBe(resized()[1].weight);
});

test("opening the Pinned column keeps Threads at its px width, sent after the split in the same turn, so the column's room comes from the terminal", async () => {
  const { v, cx } = await weightPane({}, 700);
  v.weightNow = 0.9;
  v.openPinned(cx);
  expect(log.filter(([, n]) => n === "layout.resize" || n === "pane.split").map((x) => [x[1], x[2].px ?? null])).toEqual([["pane.split", null], ["layout.resize", 702]]);
  expect(v.weightNow).toBe(null);
});

test("the probe stops at the first weight within 2 px, and a weight that leaves the width as it was counts as a measure after 400 ms", async () => {
  // Threads not in a row with the others (or alone): no weight changes its width.
  const { v, cx } = await weightPane({});
  v.toWeight();
  v.poll(cx);
  expect(v.weighing).not.toBe(null);
  v.weighing.asked -= 500;
  v.poll(cx);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  expect(v.weighing).toBe(null);
});

test("Threads opened at its step's width goes to a weight once it has measured itself; opened wider it is sized to its step first, then weighed at that width", async () => {
  const { v, cx } = await weightPane({}, 900);
  state.shared["threads.fit"] = { p2: true };
  v.poll(cx);
  expect(resized()).toEqual([{ id: "p1", weight: 1 }, { id: "p2", weight: 1 }]);
  expect(state.shared["threads.fit"]).toEqual({});
  const { v: c, cx: cc } = await weightPane({}, 1000);
  state.shared["threads.fit"] = { p2: true };
  c.poll(cc);
  expect(resized()).toEqual([{ id: "p2", px: 902 }]);
  herdr(c, 2000, 1.2);
  c.poll(cc);
  // The split made a 2004 px row (twice 1002): 902 of it is weight 902 / (2004 - 902).
  expect(resized()).toEqual([{ id: "p2", px: 902 }, { id: "p1", weight: 1 }, { id: "p2", weight: 0.81851 }]);
  expect(c.weighing.n0).toBe(902);
});

// The owner's report: Threads opened wide for a moment, then came back. The probe's first try
// was weight 1 against a terminal whose weight it could not know (0.25 on the rig after an
// earlier pane closed): 1204 px, then 1054, then 702.
test("Threads opened by Cmd-Shift-T is weighed from the row its split made: no width past the one it keeps, whatever the terminal's weight was", async () => {
  // Herdr's row: Threads at px, or at weight w beside the terminal's weight (p1), sharing R.
  const row = (v, R, S0) => {
    let S = S0;
    const seen = [];
    const apply = () => {
      for (const a of resized().slice(apply.n)) {
        if (a.id === "p1") S = a.weight;
        else v.paneW = (a.px ?? Math.round((a.weight * R) / (a.weight + S))) - 2;
        if (a.id === "p2") seen.push(v.paneW);
      }
      apply.n = resized().length;
      v.sizeAt = Date.now() - 1000;
    };
    apply.n = 0;
    return { apply, seen };
  };
  const open = async (R, S0, paneW = 752) => {
    const r = await weightPane({}, paneW);
    state.shared["threads.fit"] = { p2: true };
    const m = row(r.v, R, S0);
    for (let k = 0; k < 6; k++) {
      r.v.poll(r.cx);
      m.apply();
      if (r.v.weighing) r.v.weighing.asked -= 500;
    }
    return { ...r, ...m };
  };
  for (const S0 of [0.25, 1, 3]) {
    // The split's 754 px is half a 1508 px row: 704 of it is weight 704 / 804.
    const { v, seen } = await open(1508, S0);
    expect(resized()[0]).toEqual({ id: "p2", px: 704 });
    expect(resized().slice(1, 3)).toEqual([{ id: "p1", weight: 1 }, { id: "p2", weight: 0.87562 }]);
    expect(seen).toEqual([702, 702]);
    expect([v.weighing, v.weightNow]).toEqual([null, 0.87562]);
  }
  // The window a little wider since the split: still never past the split's width, and kept
  // within 2 px of 704 in at most three weights.
  {
    const { v, seen } = await open(1540, 0.25, 752);
    expect(Math.max(...seen)).toBeLessThanOrEqual(752);
    expect(resized().filter((a) => a.id === "p2" && a.weight === 1)).toEqual([]);
    expect(Math.abs(v.paneW - 702)).toBeLessThanOrEqual(2);
  }
  // Another pane in the tab (the row is not the split's two): as before, weight 1 first, and
  // the terminal's weight is left alone.
  {
    const { v, cx } = await weightPane({}, 752);
    state.panes.push({ pane: "p5", tab: "A", terminal: "t5" });
    state.shared["threads.fit"] = { p2: true };
    v.poll(cx);
    v.paneW = 702;
    v.sizeAt = Date.now() - 1000;
    v.poll(cx);
    expect(resized()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  }
  // A pane opened by the launcher that gets a neighbour before it is weighed: as before too.
  {
    const { v, cx } = await weightPane({}, 752);
    state.shared["threads.fit"] = { p2: true };
    v.poll(cx);
    state.panes.push({ pane: "p5", tab: "A", terminal: "t5" });
    v.paneW = 702;
    v.sizeAt = Date.now() - 1000;
    v.poll(cx);
    expect(resized()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  }
});

test("every px resize the pane asks for is followed by a weight that keeps the width it gave, once the width has applied and been still 300 ms", async () => {
  // w at 760 px (90 characters): 704 px, then the weight for 704.
  const { v, cx } = await weightPane({}, 758);
  v.key(keyEv("w"), cx);
  expect(resized()).toEqual([{ id: "p2", px: 704 }]);
  // Not applied yet, or applied but still moving (a window being resized): no weight yet.
  v.poll(cx);
  v.paneW = 702;
  v.sizeAt = Date.now();
  v.poll(cx);
  expect(resized().length).toBe(1);
  v.sizeAt = Date.now() - 400;
  v.poll(cx);
  expect(resized()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  expect(v.weighing.n0).toBe(704);
  // w at 1000 px (120 characters): 902, then its weight.
  const { v: f, cx: fx } = await weightPane({}, 1000);
  f.key(keyEv("w"), fx);
  expect(resized()).toEqual([{ id: "p2", px: 902 }]);
  herdr(f, 1500, 1.2);
  f.poll(fx);
  expect(resized().at(-1)).toEqual({ id: "p2", weight: 1 });
  // A Pinned split that never came: the pane is still alone, so it is weighed.
  const { v: s, cx: sx } = await weightPane({}, 900);
  s.splitAsk = { before: state.panes.map((p) => p.pane), px: 380, until: Date.now() - 1 };
  s.poll(sx);
  expect(s.splitAsk).toBe(null);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
});

test("no weight with the Pinned column open, a split pending, zoomed or in the Pinned pane; the column closing converts", async () => {
  const { v, cx } = await weightPane({}, 560);
  // The column open: - and = keep both panes at px, so toWeight sends nothing.
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
  v.poll(cx);
  v.toWeight();
  v.poll(cx);
  expect(resized()).toEqual([]);
  // The column closes: once the row settles (500 ms), Threads goes to a weight.
  state.panes = state.panes.filter((p) => p.pane !== "p3");
  v.poll(cx);
  expect(resized()).toEqual([]);
  expect(v.weighAt).toBeGreaterThan(Date.now());
  v.weighAt = Date.now() - 1;
  v.poll(cx);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  // A split pending, zoomed, or this pane the Pinned one: nothing.
  const blocks = [
    (x) => { x.splitAsk = { before: [], until: Date.now() + 4000 }; },
    () => { state.panes.find((p) => p.pane === "p2").zoomed = true; },
    (x) => { x.myPane = "p2"; x.pinnedPane = true; },
  ];
  for (const block of blocks) {
    const { v: x } = await weightPane({}, 560);
    block(x);
    x.toWeight();
    expect(resized()).toEqual([]);
  }
});

// The Trajectory beside the Chat: both at px while it is open, as with the Pinned column.
const trajBeside = () => {
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p3" } };
};

test("y puts the Chat at its px after the Trajectory's split, in the same turn: a px of its own still applying is the one kept, and a probe under way stops", async () => {
  const { v, cx } = await weightPane({}, 700);
  v.width = 700;
  v.weighing = { pane: "p2", n0: 702, tried: [], w: 1, at: 700, asked: Date.now() };
  v.key(keyEv("y"), cx);
  const i = log.findIndex(([, n]) => n === "layout.resize");
  const j = log.findIndex(([, n]) => n === "pane.split");
  expect(log[i][2]).toEqual({ id: "p2", px: 702 });
  expect(i).toBeGreaterThan(j);
  expect(v.weighing).toBe(null);
  expect(v.splitAsk.chat).toBe(702);
  // A px of its own on its way (sizeTo): that width, not the one it is leaving.
  const { v: w, cx: wx } = await weightPane({}, 700);
  w.width = 700;
  w.weighAfter = { px: 573, until: Date.now() + 1500 };
  w.weightNow = 1.2;
  w.key(keyEv("y"), wx);
  expect(resized()).toEqual([{ id: "p2", px: 573 }]);
  expect([w.weighAfter, w.weightNow, w.splitAsk.chat]).toEqual([null, null, 573]);
  // Too narrow to split: the Trajectory shows in the Chat's pane, and nothing is resized.
  const { v: n, cx: nx } = await weightPane({}, 400);
  n.width = 400;
  n.key(keyEv("y"), nx);
  expect(n.traj).toBe(true);
  expect(resized()).toEqual([]);
});

test("no weight with the Trajectory open beside the Chat or in the Trajectory pane, and a probe under way stops when it opens", async () => {
  const { v, cx } = await weightPane({}, 560);
  trajBeside();
  v.poll(cx);
  v.toWeight();
  v.poll(cx);
  v.toWeight(true);
  expect(resized()).toEqual([]);
  // The Trajectory pane itself, with nothing else open.
  const { v: t } = await weightPane({}, 560);
  t.myPane = "p2";
  t.trajPane = true;
  t.toWeight(true);
  expect(resized()).toEqual([]);
  // A probe asked its first weight, then the Trajectory opened: no second ask.
  const { v: g, cx: gx } = await weightPane({}, 700);
  g.toWeight();
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  trajBeside();
  g.paneW = 650;
  g.weighing.asked -= 500;
  g.poll(gx);
  expect(g.weighing).toBe(null);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
});

test("a size change alone (a drag) never converts, and the pane's own px mid-probe ends the probe", async () => {
  {
    const { v, cx } = await weightPane({});
    for (const w of [800, 650, 1100, 700]) { v.paneW = w; v.sizeAt = Date.now() - 1000; v.poll(cx); }
    expect(resized()).toEqual([]);
  }
  const { v, cx } = await weightPane({}, 560);
  v.toWeight();
  v.key(keyEv("w"), cx);
  expect(v.weighing).toBe(null);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }, { id: "p2", px: 573 }]);
});

// Where the steps meet the weights. keepWidth's cap is gone: no px resize after a drag, past
// the step's width or not, on a weight or on a px; a weight probe's answers past it are
// measures, not a cap's cue; and the column follows the pane's step instead.
test("a drag past the step's width on a weight: no snap-back, no new weight, the weight kept, and the column steps with it", async () => {
  const { v, cx } = await weightPane({}, 700);
  v.toWeight();
  for (let i = 0; i < 4; i++) { herdr(v, 1500, 1.2); v.poll(cx); }
  expect(v.weighing).toBe(null);
  const w = v.weightNow;
  expect(w).toBeGreaterThan(0);
  H.log = [];
  // 1100 is past 902, the widest step's width; 650 is under 704; then 980. Each still past
  // the 1.2 s pause, polled and drawn.
  for (const [px, step] of [[1100, 120], [650, 70], [980, 120]]) {
    v.paneW = px - 2;
    v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 100;
    v.poll(cx);
    draw(v, cx);
    v.poll(cx);
    expect(resized()).toEqual([]);
    expect([v.weightNow, v.weighing, v.weighAfter ?? null]).toEqual([w, null, null]);
    expect(v.chars()).toBe(step);
    expect(lineChars(v)).toBe(step);
  }
  // The same drags on a px pane (an older layout): it stays on its px.
  const { v: p, cx: px } = await weightPane({}, 700);
  for (const w2 of [1100, 650, 980]) { p.paneW = w2 - 2; p.sizeAt = Date.now() - 2000; p.poll(px); draw(p, px); p.poll(px); }
  expect(resized()).toEqual([]);
  expect([p.weightNow ?? null, p.weighing ?? null]).toEqual([null, null]);
});

test("a weight probe whose answer lands past the step's width asks only weights: the width it keeps is the one it started from", async () => {
  const { v, cx } = await weightPane({}, 700);
  v.toWeight();
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  // Herdr lays weight 1 out at 1100 px (a row of 2200 at weight 1 beside it): past 902.
  v.paneW = 1098;
  v.sizeAt = Date.now() - 1000;
  v.weighing.asked -= 500;
  v.poll(cx);
  draw(v, cx);
  const asks = resized();
  expect(asks.every((a) => a.px === undefined)).toBe(true);
  expect(asks.length).toBe(2);
  expect(v.weighing.n0).toBe(702);
});

test("the Width setting's old actions resize nothing: no width choice, Shift w or keep-width switch sizes the pane", async () => {
  const { v, cx } = await weightPane({}, 1100);
  for (const a of ["widthStep", "keepWidth", "width:wide", "width:comfortable", "width:full"]) {
    H.log = [];
    v.action(a, cx);
    v.poll(cx);
    expect(resized()).toEqual([]);
  }
});

test("the 300 ms stillness is timed from the pane's own size changes: a width still moving is not weighed", async () => {
  const { v, cx } = await weightPane({}, 758);
  v.forcedWidth = null;
  v.key(keyEv("w"), cx);
  expect(resized()).toEqual([{ id: "p2", px: 704 }]);
  const real = Date.now;
  const t0 = real();
  const at = (ms, fn) => { Date.now = () => t0 + ms; try { fn(); } finally { Date.now = real; } };
  const size = (w) => handlerAfterId(frame(v, cx), "threads-root", "on_size_change")({ width: w * v.zoom(), height: 800 }, cx);
  // The px applying over two frames, the last 250 ms before the look: not still yet.
  at(100, () => size(690));
  at(250, () => size(702));
  at(500, () => v.poll(cx));
  expect(resized()).toEqual([{ id: "p2", px: 704 }]);
  at(560, () => v.poll(cx));
  expect(resized()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
});

test("a probe stops when the pane goes, changes or zooms, a split or the Pinned column opens, or Herdr has not answered in 3 s; else it asks again", async () => {
  const start = async () => {
    const r = await weightPane({}, 700);
    r.v.toWeight();
    expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
    r.v.paneW = 650;
    r.v.weighing.asked -= 500;
    return r;
  };
  // Nothing in the way: the second ask.
  const { v: go } = await start();
  go.weighStep();
  expect(resized().length).toBe(2);
  const stops = [
    () => { state.panes = state.panes.filter((p) => p.pane !== "p2"); },
    (v) => { v.weighing.pane = "p9"; },
    () => { state.panes.find((p) => p.pane === "p2").zoomed = true; },
    (v) => { v.splitAsk = { before: [], until: Date.now() + 4000 }; },
    () => {
      state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
      state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
    },
    (v) => { v.weighing.asked -= 3000; },
  ];
  for (const [i, stop] of stops.entries()) {
    const { v } = await start();
    stop(v);
    v.weighStep();
    expect(v.weighing).toBe(null);
    expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
    // Stopped by a zoom: it converts once unzoomed.
    expect(Boolean(v.weighZoomed)).toBe(i === 2);
  }
});

test("a probe asks at most three weights, and keeps the third", async () => {
  // The row moving under it (a window being resized): no width within 2 px of 702.
  const { v } = await weightPane({}, 700);
  v.toWeight();
  for (const w of [650, 680, 690]) {
    v.paneW = w;
    v.weighing.asked -= 500;
    v.weighStep();
  }
  expect(resized().length).toBe(3);
  expect(v.weighing).toBe(null);
  expect(v.weightNow).toBe(resized()[2].weight);
});

test("w in the Pinned column sizes the main pane by px, not the column, and starts no weight there", async () => {
  const { v, cx } = await weightPane({}, 400);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
  v.myPane = "p3";
  v.pinnedPane = true;
  v.fitToReading(cx);
  // The main pane at the reading width, then the column at its own width beside it.
  expect(resized().map((r) => r.id)).toEqual(["p2", "p3"]);
  expect(resized()[0]).toEqual({ id: "p2", px: v.readingPx() });
  expect(resized()[1].px).not.toBe(v.readingPx());
  expect([v.weighAfter ?? null, v.weighing ?? null]).toEqual([null, null]);
});

test("the Pinned column opened mid-probe keeps the width the probe keeps; a pane zoomed when it would convert converts once unzoomed", async () => {
  const { v, cx } = await weightPane({}, 700);
  v.toWeight();
  // The trial weight laid it out 650 wide; 702 is the width being kept.
  v.paneW = 650;
  H.log = [];
  v.openPinned(cx);
  expect(resized()).toEqual([{ id: "p2", px: 702 }]);
  expect(v.weighing).toBe(null);
  const { v: z, cx: zx } = await weightPane({}, 560);
  const p2 = state.panes.find((p) => p.pane === "p2");
  p2.zoomed = true;
  z.toWeight();
  z.poll(zx);
  expect(resized()).toEqual([]);
  // Unzoomed: 500 ms for the row to settle, then the weight.
  p2.zoomed = false;
  z.poll(zx);
  expect(resized()).toEqual([]);
  expect(z.weighAt).toBeGreaterThan(Date.now());
  z.weighAt = Date.now() - 1;
  z.poll(zx);
  expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
  expect(z.weighZoomed).toBe(false);
});

test("a width that changes while the pane is resized keeps the column until the pane has been still for 1.2 s, then the turns re-wrap", async () => {
  const { v, cx } = await longSession(60);
  v.debug = false;
  // Its last full re-wrap was slow (HOLD_WORK_MS): the column is held.
  v.rewrapMs = 400;
  const size = (w) => {
    H.rec = [];
    v.render(cx);
    const calls = rec;
    H.rec = null;
    handlerAfterId(calls, "threads-root", "on_size_change")({ width: w, height: 800 }, cx);
  };
  const col = (w) => columnWidth(w, v.prefs.textSize, v.chars());
  // The first width the pane measures is taken at once.
  size(540);
  expect(v.width).toBeCloseTo(col(540), 6);
  settleRows(v, cx);
  const key = v.rowsKey;
  // A step of a drag: the column stays, nothing is built again, and a draw is asked for once
  // the pane has been still.
  cx.timers = [];
  size(440);
  draw(v, cx);
  draw(v, cx);
  expect(v.paneW).toBe(440);
  expect(v.width).toBeCloseTo(col(540), 6);
  expect(v.rowsKey).toBe(key);
  // One draw asked for, 1.2 s after the last size change (REWRAP_PAUSE_MS), not 300 ms.
  expect(cx.timers.filter((x) => x.ms > 200 && x.ms <= 310)).toEqual([]);
  const wait = cx.timers.filter((x) => x.ms > REWRAP_PAUSE_MS - 100 && x.ms <= REWRAP_PAUSE_MS + 10);
  expect(wait.length).toBe(1);
  // Still for 400 ms: held yet.
  v.sizeAt = Date.now() - 400;
  draw(v, cx);
  expect(v.widthHeld).toBe(true);
  expect(v.width).toBeCloseTo(col(540), 6);
  // Still for 1.2 s: the column takes the pane's width and the turns are built for it.
  v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 50;
  wait[0].fn(cx);
  draw(v, cx);
  expect(v.width).toBeCloseTo(col(440), 6);
  expect(v.widthHeld).toBe(false);
  settleRows(v, cx);
  expect(v.rowsKey).not.toBe(key);
});

test("a second drag holds the column too: the draw asked for once the pane is still is asked for again after it comes", async () => {
  const { v, cx } = await longSession(60);
  v.debug = false;
  v.rewrapMs = 400;
  const size = (w) => {
    H.rec = [];
    v.render(cx);
    const calls = rec;
    H.rec = null;
    handlerAfterId(calls, "threads-root", "on_size_change")({ width: w, height: 800 }, cx);
  };
  const col = (w) => columnWidth(w, v.prefs.textSize, v.chars());
  const waits = () => cx.timers.filter((x) => x.ms > REWRAP_PAUSE_MS - 100 && x.ms <= REWRAP_PAUSE_MS + 10);
  size(540);
  settleRows(v, cx);
  // Two drags, each held until the pane is still, then built for its width.
  for (const w of [440, 360]) {
    // Each one after a slow re-wrap, so the hold applies (HOLD_WORK_MS).
    v.rewrapMs = 400;
    const key = v.rowsKey;
    const was = v.width;
    cx.timers = [];
    size(w);
    draw(v, cx);
    expect(v.widthHeld).toBe(true);
    expect(v.width).toBe(was);
    const wait = waits();
    expect(wait.length).toBe(1);
    cx.timers = [];
    v.sizeAt = Date.now() - REWRAP_PAUSE_MS - 50;
    wait[0].fn(cx);
    draw(v, cx);
    expect(v.widthHeld).toBe(false);
    expect(v.width).toBeCloseTo(col(w), 6);
    settleRows(v, cx);
    expect(v.rowsKey).not.toBe(key);
  }
  // A draw that comes while the pane still moves asks for another.
  v.rewrapMs = 400;
  cx.timers = [];
  size(300);
  draw(v, cx);
  const first = waits();
  expect(first.length).toBe(1);
  cx.timers = [];
  v.sizeAt = Date.now();
  first[0].fn(cx);
  draw(v, cx);
  expect(v.widthHeld).toBe(true);
  expect(waits().length).toBe(1);
});

test("the hold is for a conversation whose last full re-wrap took over 150 ms, or, before one has finished, one of over 500 turns", async () => {
  const { v, cx } = await longSession(60);
  // By a clock a hundred times slower: on a busy machine these 60 turns took over 150 ms too.
  const real = performance.now.bind(performance);
  const t0 = real();
  const slow = spyOn(performance, "now").mockImplementation(() => t0 + (real() - t0) / 100);
  try {
    slowHold(v, cx);
  } finally { slow.mockRestore(); }
});
function slowHold(v, cx) {
  v.debug = false;
  const size = (w) => {
    H.rec = [];
    v.render(cx);
    const calls = rec;
    H.rec = null;
    handlerAfterId(calls, "threads-root", "on_size_change")({ width: w, height: 800 }, cx);
    draw(v, cx);
  };
  const col = (w) => columnWidth(w, v.prefs.textSize, v.chars());
  size(540);
  settleRows(v, cx);
  // 60 turns and no re-wrap timed yet: the width is taken at once.
  expect(v.rewrapMs ?? null).toBe(null);
  size(500);
  expect(v.width).toBeCloseTo(col(500), 6);
  expect(v.widthHeld).toBe(false);
  // The re-wrap at 500, a width not kept, is timed until nothing is left to do.
  expect(v.rewrap?.full).toBe(true);
  // Until the probe has nothing left (it tries each part three times here, with no sizes).
  const done = () => { settleRows(v, cx); for (let i = 0; i < 100 && v.rewrap; i++) draw(v, cx); };
  done();
  expect(v.rewrap).toBe(null);
  expect(v.rewrapMs).toBeGreaterThan(0);
  expect(v.rewrapMs).toBeLessThan(150);
  // A width kept (540) is not a full re-wrap: the last full one's time stays.
  v.rewrapMs = 12;
  size(540);
  expect(v.rewrap?.full).toBe(false);
  done();
  expect(v.rewrap).toBe(null);
  expect(v.rewrapMs).toBe(12);
  // Slow last time: held.
  v.rewrapMs = 151;
  size(460);
  expect(v.widthHeld).toBe(true);
  expect(v.width).toBeCloseTo(col(540), 6);
  v.rewrapMs = 150;
  size(450);
  expect(v.widthHeld).toBe(false);
  expect(v.width).toBeCloseTo(col(450), 6);
  // A re-wrap still going that has taken over 150 ms already: held.
  v.rewrap = { ms: 151, full: true };
  size(430);
  expect(v.widthHeld).toBe(true);
  // None timed yet: by the turns, over 500.
  v.rewrap = null;
  v.rewrapMs = null;
  const saved = v.sessions;
  try {
    v.sessions = [{ turns: { length: 300 } }, { turns: { length: 201 } }];
    expect(v.rewrapCostly()).toBe(true);
    v.sessions = [{ turns: { length: 300 } }, { turns: { length: 200 } }];
    expect(v.rewrapCostly()).toBe(false);
  } finally { v.sessions = saved; }
}

test("a column width seen before is not walked again by the probe, and the walk waits while rows are built", async () => {
  const { v, cx } = await longSession(300);
  v.debug = false;
  const at = (w) => { v.width = w; settleRows(v, cx); };
  const measureAll = () => {
    for (const r of v.probeRows) v.probed(r.key, v.partSig(r), { width: 300, height: 40 * v.zoom() }, cx);
    settleRows(v, cx);
  };
  at(545);
  measureAll();
  for (let i = 0; i < 20 && v.probeLeft !== 0; i++) v.probeDue();
  at(480);
  measureAll();
  let sigs = 0;
  const partSig = v.partSig.bind(v);
  v.partSig = (...a) => { sigs++; return partSig(...a); };
  v.width = 545;
  // While the rows for 545 are built over several frames, the walk waits for them.
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  performance.now = () => (fake += 2);
  try {
    draw(v, cx);
    if (v.rowJob) {
      sigs = 0;
      expect(v.probeDue()).toEqual([]);
      expect(v.probeLeft).toBe(1);
      expect(sigs).toBe(0);
    }
  } finally { performance.now = realPerf; }
  settleRows(v, cx);
  expect(v.rowJob).toBe(null);
  expect(v.baseRows.length).toBeGreaterThan(300);
  sigs = 0;
  v.probeQuiet = null;
  v.probeWalk = null;
  // One call passes over every closed turn, measured here before (more rows than one
  // frame's walk, PROBE_WALK, looks at).
  expect(v.probeDue()).toEqual([]);
  expect(v.probeLeft).toBe(0);
  expect(sigs).toBeLessThan(10);
  // A measure dropped for this layout (a fourth width measured): looked at again.
  const turnRow = v.baseRows.find((r) => r.kind === "turn" && r.shape?.md != null);
  const part = v.cmdFor(turnRow);
  const sig545 = v.partSig(part);
  for (const w of [400, 380, 360]) { const s = sig545.replace(/^545\|/, `${w}|`); v.probed(part.key, s, { width: 300, height: 40 * v.zoom() }, cx); }
  expect(v.measOf(part.key, sig545)).toBe(null);
  sigs = 0;
  // The walk found every row clean before; the drop starts it again (its key holds the stamp).
  expect(v.probeWalk.clean).toBeGreaterThanOrEqual(v.baseRows.length);
  const due = v.probeDue();
  expect(due.map(([r]) => r.key)).toContain(part.key);
  expect(sigs).toBeGreaterThan(0);
});

test("a column width among the last three is laid out from what was kept: no reshape, no probe, no row heights", async () => {
  const { v, cx } = await longSession(300);
  v.debug = false;
  const at = (w) => { v.width = w; settleRows(v, cx); };
  const measureAll = () => {
    for (const r of v.probeRows) v.probed(r.key, v.partSig(r), { width: 300, height: 40 * v.zoom() }, cx);
    settleRows(v, cx);
  };
  at(545);
  measureAll();
  const kept = rowSig(v);
  at(480);
  measureAll();
  let shaped = 0;
  let sized = 0;
  const reshape = v.reshape.bind(v);
  const height = v.height.bind(v);
  v.reshape = (...a) => { shaped++; return reshape(...a); };
  v.height = (...a) => { sized++; return height(...a); };
  at(545);
  expect(shaped).toBe(0);
  expect(sized).toBeLessThan(20);
  expect(v.probeRows.every((r) => v.measured(r) != null)).toBe(true);
  expect(rowSig(v)).toEqual(kept);
  // A turn that changed since is shaped again.
  const turn = v.sessions[0].turns[100];
  turn.prompt += " And the tax line too.";
  turn.v = (turn.v ?? 0) + 1;
  v.sessions[0].version++;
  at(480);
  expect(shaped).toBe(1);
  // Three widths are kept: a fourth pushes out the one used longest ago (545 here).
  at(420);
  at(400);
  shaped = 0;
  at(545);
  expect(shaped).toBeGreaterThan(250);
});

test("the kept widths are the three used last: one used again is kept over one used before it", async () => {
  const { v, cx } = await longSession(200);
  v.debug = false;
  const at = (w) => { v.width = w; settleRows(v, cx); };
  for (const w of [545, 480, 420, 545, 400]) at(w);
  let shaped = 0;
  let sized = 0;
  const reshape = v.reshape.bind(v);
  const height = v.height.bind(v);
  v.reshape = (...a) => { shaped++; return reshape(...a); };
  v.height = (...a) => { sized++; return height(...a); };
  // 545 was used again after 480 and 420, so 480 went when 400 came, and 545 stayed.
  at(545);
  expect(shaped).toBe(0);
  expect(sized).toBeLessThan(20);
  shaped = 0;
  at(480);
  expect(shaped).toBeGreaterThan(150);
});

test("a measure taken for a width the pane has left is used when the pane comes back to it", async () => {
  const { v, cx } = await longSession(120);
  v.debug = false;
  const at = (w) => { v.width = w; settleRows(v, cx); };
  at(545);
  for (const r of v.probeRows) v.probed(r.key, v.partSig(r), { width: 300, height: 40 * v.zoom() }, cx);
  settleRows(v, cx);
  const part = v.probeRows[60];
  const sig = v.partSig(part);
  // The pane is narrower now; the probe's answer for the 545 px layout comes in late.
  at(480);
  v.probed(part.key, sig, { width: 300, height: 140 * v.zoom() }, cx);
  at(545);
  expect(v.measured(part)).toBe(140);
  const kept = rowSig(v);
  // The same rows as a build with nothing kept.
  v.keptBases = null;
  for (const t of v.sessions[0].turns) if (v.shapes.has(t)) v.shapes.get(t).kept = null;
  v.rowsKey = null;
  v.rowJob = null;
  settleRows(v, cx);
  expect(kept).toEqual(rowSig(v));
});
