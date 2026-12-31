// bun test: the Trajectory pane, on the render harness (test/render-harness.js): its split off
// the Chat, its rows and heading, its width, the place it holds across a column step, and its
// docks. Moved whole from render.test.js, in the order they had there; helpers that more than
// one render file uses are in test/render-shared.js.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { turnId } from "../mods/agent-threads/pins.js";
import { trajInks, TRAJ_INKS, sessionHasEnds, laneOf, rowTimes, detailOf, trajLayout, COMPACT_PAD as COMPACT_PAD_T } from "../mods/agent-threads/ledger.js";

import {
  draw,
  dropTimers,
  fakeH,
  fixture,
  frame,
  H,
  handlerAfterId,
  keyEv,
  lastList,
  log,
  makeCx,
  openAt,
  pane,
  paneWith,
  PINS,
  probeFrame,
  rec,
  recordFiles,
  scripted,
  settle,
  settleList,
  settleRows,
  setup,
  simList,
  state,
  stillAt,
  theme,
  Threads,
  until,
} from "./render-harness.js";
import {
  actionsOf,
  afterId,
  done,
  onOf,
  pairPanes,
  resized,
  rootOf,
  runningFixture,
  saved0,
  weightPane,
} from "./render-shared.js";

setup();

// ---- the Trajectory pane (TRD-22) ----
// The words a frame drew, and whether it drew an element of an id.
const wordsOf = (calls) => calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const hasId = (calls, id) => calls.some((e) => e[0] === "id" && e[1] === id);
// The new Trajectory pane, taking the row's room by weight (settleTraj), reports w px; the
// Chat reads it once it has held still.
function roomIs(v, cx, pane, w) {
  state.shared["threads.width"] = { ...(state.shared["threads.width"] ?? {}), [pane]: w };
  const real = Date.now;
  const t0 = real();
  try {
    Date.now = () => t0;
    v.settleSplit(cx);
    Date.now = () => t0 + 1000;
    v.settleSplit(cx);
  } finally { Date.now = real; }
}
const resizes = () => log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);

test("y from 480 px splits the Trajectory pane off the Chat, kept in its own map; y moves between them, and the pane closes with the Chat", async () => {
  delete recordFiles[PINS]; // pins an earlier test left would open the Pinned column first
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  draw(v, cx);
  expect(v.floatButtons().map((b) => b[0])).toEqual(["th-search", "th-traj", "th-pinned", "th-settings"]);
  expect(v.floatButtons()[1].slice(1, 5)).toEqual(["list", "Open the Inspector beside the Chat (y)", "trajectory", false]);
  H.log = [];
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(false);
  // The Chat at its px first, so the Trajectory's room comes from the terminal (pinPx).
  expect(resizes()).toEqual([{ id: "p2", px: 702 }]);
  H.log = log.filter(([, n]) => n !== "layout.resize");
  const split = log.find(([, n]) => n === "pane.split");
  expect(split[2]).toMatchObject({ pane: "p2", direction: "right", mod: "agent-threads", props: { terminal: "t4", view: "trajectory" } });
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit(cx);
  expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p3" } });
  expect(state.shared["threads.byTerminal"].t4).toEqual({ pane: "p2" });
  expect(state.shared["threads.pinnedByTerminal"]).toBeUndefined();
  // First it takes the row's room, to measure it; the terminal has plenty to give.
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }]);
  roomIs(v, cx, "p3", 900);
  // 560 px, held to what a 700 px Chat can give: it keeps 240 px.
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 700 + 2 - 240 }]);
  expect(v.floatButtons()[1].slice(2, 5)).toEqual(["Go to the Inspector (y)", "trajectory", true]);
  H.log = [];
  v.key(keyEv("y"), cx);
  expect(log).toEqual([["run", "pane.focus", { pane: "p3" }]]);
  // No notice for any of it.
  expect(v.toast).toBeNull();

  // The Trajectory pane: the ledger only, with its heading, and the Chat's selected turn.
  const turnKey = v.turnKeys(v.rows())[1];
  v.sel = turnKey;
  v.poll(cx);
  expect(state.shared["threads.turnSel"].t4).toMatchObject({ key: turnKey });
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  state.props = props;
  expect([w.trajPane, w.traj, w.pinnedPane]).toEqual([true, true, false]);
  expect(w.me().pane).toBe("p3");
  w.width = 560;
  w.paneW = 560;
  const c = frame(w, cx2);
  expect(wordsOf(c)).toContain("Inspector");
  expect(hasId(c, "th-traj-heading")).toBe(true);
  expect(hasId(c, "th-traj-chat")).toBe(false); // its own pane has no Chat button
  expect(hasId(c, "threads-list")).toBe(false); // no Chat rows drawn
  expect(w.tsel).toBe(turnKey);
  // Its debug entry is its own: the Chat's, with whatever it carries, stays as it was.
  v.report();
  state.shared["threads.debug"].t4.command = "next";
  const chatEntry = JSON.stringify(state.shared["threads.debug"].t4);
  w.report();
  expect(JSON.stringify(state.shared["threads.debug"].t4)).toBe(chatEntry);
  expect(state.shared["threads.debug"].t4.command).toBe("next");
  expect(state.shared["threads.debug"].t4.traj.pane).toBe(false);
  // It builds no Chat rows for its report: it draws none.
  expect(state.shared["threads.debug"]["t4:trajectory"].rows).toEqual([]);
  expect(state.shared["threads.debug"].t4.rows.length).toBeGreaterThan(0);
  const rep = state.shared["threads.debug"]["t4:trajectory"].traj;
  expect(rep).toMatchObject({ pane: true, inPane: false, sel: turnKey, cols: { start: true, bar: true, filters: true, detailRight: false } });
  // The keys move through the ledger, and the Chat follows the turn.
  w.key(keyEv("j"), cx2);
  expect(w.tsel.startsWith(`tr:${turnKey}:`)).toBe(true);
  const other = w.ledger().rows.filter((r) => r.kind === "trh").at(-1).key;
  w.key(keyEv("End"), cx2);
  w.key(keyEv("end"), cx2);
  expect(w.turnOfRow(w.tsel)).toBe(other);
  w.poll(cx2);
  v.poll(cx);
  expect(v.sel).toBe(other);
  // y in the Trajectory pane goes to the Chat.
  H.log = [];
  w.key(keyEv("y"), cx2);
  expect(log).toEqual([["run", "pane.focus", { pane: "p2" }]]);
  // The Chat closes, with the keyboard on the terminal: the Trajectory pane closes with it.
  H.log = [];
  H.focusNow = { pane: "p1", terminal: "t4" };
  state.panes = state.panes.filter((p) => p.pane !== "p2");
  w.poll(cx2);
  expect(log.filter(([, n]) => n === "pane.close")).toEqual([["run", "pane.close", { pane: "p3" }]]);
});

test("under 480 px y shows the Trajectory in the Chat's own pane, with no notice; its Chat button, y or Esc goes back on the turn it selected", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 460;
  v.paneW = 460;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  draw(v, cx);
  expect(v.floatButtons()[1][2]).toBe("Show the Inspector in this pane (y)");
  const k = v.turnKeys(v.rows());
  v.sel = k[0];
  H.log = [];
  v.key(keyEv("y"), cx);
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  expect([v.traj, v.trajPane, v.toast]).toEqual([true, false, null]);
  let c = frame(v, cx);
  expect(hasId(c, "th-traj-chat")).toBe(true);
  expect(wordsOf(c)).toContain("Chat");
  // At 460 px: the start column, no bar, no filter bar, and the detail closed.
  expect(hasId(c, "th-traj-filters")).toBe(false);
  expect(hasId(c, "th-traj-detail")).toBe(false);
  // Enter shows the detail under the ledger; Esc closes it, then goes back to the Chat.
  v.key(keyEv("enter"), cx);
  c = frame(v, cx);
  expect(hasId(c, "th-traj-detail")).toBe(true);
  v.key(keyEv("escape"), cx);
  expect([v.traj, v.detailOpen()]).toEqual([true, false]);
  v.key(keyEv("End"), cx);
  v.key(keyEv("end"), cx);
  const last = v.turnOfRow(v.tsel);
  v.key(keyEv("escape"), cx);
  expect(v.traj).toBe(false);
  expect(v.sel).toBe(last);
  // y in and y out.
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(true);
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(false);
  // The Chat button.
  v.key(keyEv("y"), cx);
  c = frame(v, cx);
  onOf(c, "th-traj-chat", "on_click")({}, cx);
  expect(v.traj).toBe(false);
  expect(v.toast).toBeNull();
  draw(v, cx);
});

test("the Trajectory at 960 px: the filter bar with counts, the detail open at the right; f steps through failed calls and the heading counts them", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 960;
  v.paneW = 960;
  v.enterTraj();
  let c = frame(v, cx);
  expect(hasId(c, "th-traj-filters")).toBe(true);
  expect(wordsOf(c)).toContain("Failed only");
  expect(hasId(c, "th-traj-detail")).toBe(true);
  const L = v.ledger();
  expect(L.totals.failed).toBeGreaterThan(0);
  // f: to the first failed call after the selected row; the heading says which of them.
  v.tsel = L.rows.find((r) => r.kind === "trh").key;
  v.key(keyEv("f"), cx);
  const sel = L.rows.find((r) => r.key === v.tsel);
  expect(sel.failed).toBe(true);
  c = frame(v, cx);
  expect(wordsOf(c)).toContain(`1 of ${L.totals.failed}`);
  expect(v.trajReport().detail.fields).toContainEqual(["Result", "failed"]);
  // Failed only lists only failed calls (and their headings).
  onOf(c, "th-filter-failed", "on_click")({}, cx);
  expect(v.ledgerRows().filter((r) => r.kind === "tr").every((r) => r.failed)).toBe(true);
  // The status line: turns and steps, failed, tokens, time worked.
  expect(v.trajReport().status[0]).toMatch(/^\d+ turns · \d+ steps$/);
  // The list's commands (keys.json) move through the ledger here; trajectory goes back.
  onOf(frame(v, cx), "th-filter-failed", "on_click")({}, cx);
  v.command("first", cx);
  const top = v.tsel;
  v.command("next", cx);
  expect(v.tsel).not.toBe(top);
  expect(v.turnOfRow(v.tsel)).toBe(v.turnOfRow(top));
  v.command("trajectory", cx);
  expect(v.traj).toBe(false);
  draw(v, cx);
});

test("the Trajectory below 200 px: one line a row (a step's mark, its turn's number, its duration when it fits), the heading's icon alone, the label and time in the tooltip; below 64 px the mark alone; rows keep their height", async () => {
  const { rowTimes: rowTimesOf } = await import("../mods/agent-threads/ledger.js");
  // The list's row height: one number when every row has it.
  const listSizes = () => { const u = [...new Set(lastList.sizes)]; return u.length === 1 ? u[0] : u; };
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  const L = v.ledger();
  const steps = L.rows.filter((r) => r.kind === "tr");
  const step = steps.find((r) => rowTimesOf(r).dur) ?? steps[0];
  const head = L.rows.find((r) => r.kind === "trh");
  const at = (w) => { v.width = w; v.paneW = w; return frame(v, cx); };
  // A 200 px pane (198 inside its frame): as before.
  let c = at(198);
  expect(wordsOf(c)).toContain("Inspector");
  expect(hasId(c, "th-settings")).toBe(true);
  expect(listSizes()).toBe(24);
  const w200 = wordsOf(c);
  // A 199 px pane: compact.
  c = at(197);
  expect(hasId(c, "th-traj-icon")).toBe(true);
  // 100 px: the heading's icon only, each step its turn's number, no time of day.
  c = at(98);
  expect(wordsOf(c)).not.toContain("Inspector");
  expect(hasId(c, "th-traj-icon")).toBe(true);
  // In the Chat's own pane its way back stays (the next test).
  expect(hasId(c, "th-settings")).toBe(true);
  expect(listSizes()).toBe(24);
  const words = wordsOf(c);
  expect(words).toContain(`#${step.turn.n}`);
  expect(words.some((x) => /\d:\d\d (AM|PM)/.test(x))).toBe(false);
  expect(words).not.toContain(step.text);
  // The tooltip has the label and the time; the duration is drawn where it fits.
  const tips = c.filter((e) => e[0] === "tooltip").map((e) => e[1]);
  const dur = rowTimesOf(step).dur;
  expect(tips.some((x) => x.includes(`#${step.turn.n}`) && (!step.text || x.includes(step.text)))).toBe(true);
  if (dur) expect(words).toContain(dur);
  expect(tips.some((x) => x.startsWith(`#${head.n}`))).toBe(true);
  expect(w200.length).toBeGreaterThan(0);
  // 60 px: the marks alone, no numbers and no durations, the tooltips kept.
  c = at(58);
  const w60 = wordsOf(c);
  expect(w60.some((x) => /^#\d+$/.test(x))).toBe(false);
  if (dur) expect(w60).not.toContain(dur);
  expect(c.filter((e) => e[0] === "tooltip").length).toBeGreaterThanOrEqual(L.rows.length - L.rows.filter((r) => r.kind === "sess").length);
  expect(listSizes()).toBe(24);
  // The selection and the keys work as before at 60 px.
  const from = v.tsel;
  v.key(keyEv("j"), cx);
  expect(v.tsel).not.toBe(from);
});

test("the compact heading with calls failed: a red dot on its icon and the count in its tooltip; f and Shift f still go through the failures", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  v.width = 98;
  v.paneW = 98;
  const s = v.current();
  const groups = s.turns.flatMap((x) => x.steps.filter((st) => st.k === "group"));
  const build = (fail) => {
    for (const g of groups) for (const info of g.info) info.f = false;
    if (fail) groups.at(-1).info[0].f = true;
    v.ledgerMemo = null;
    v.ledgerJob = null;
    v.turnLedger = new WeakMap();
    let c = frame(v, cx);
    for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); c = frame(v, cx); }
    return c;
  };
  let c = build(false);
  expect(v.ledger().totals.failed).toBe(0);
  expect(hasId(c, "th-traj-icon-fails")).toBe(false);
  expect(handlerAfterId(c, "th-traj-icon", "tooltip")).toBe("Inspector");
  c = build(true);
  expect(v.ledger().totals.failed).toBe(1);
  expect(hasId(c, "th-traj-icon-fails")).toBe(true);
  expect(handlerAfterId(c, "th-traj-icon", "tooltip")).toBe("Inspector · 1 failed");
  v.key(keyEv("f"), cx);
  expect(v.tsel).toMatch(/^tr:/);
  c = frame(v, cx);
  expect(handlerAfterId(c, "th-traj-icon", "tooltip")).toBe("Inspector · 1 of 1");
  const at = v.tsel;
  v.key(keyEv("end"), cx);
  expect(v.tsel).not.toBe(at);
  v.key(keyEv("f", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.tsel).toBe(at);
});

test("a running turn's total in the compact band is drawn in the working colour", async () => {
  const { v } = await pane(fixture("--extra", "3"));
  const t = { working: "#00aa00", muted: "#777777", blocked: "#aa0000", dim: "#555555", raised: "#333333", foreground: "#ffffff", hover: "#444444" };
  const ink = (going) => {
    H.rec = [];
    v.ledgerCompact(t, { kind: "trh", key: "h1", n: 1, going, total: 5000, line: null }, false, {}, { mode: "line", num: "#1", dur: "5s", tip: "#1" });
    const c = rec;
    H.rec = null;
    const i = c.findIndex((e) => e[0] === "child" && e[1] === "5s");
    return c.slice(0, i).filter((e) => e[0] === "text_color").at(-1)[1];
  };
  expect([ink(true), ink(false)]).toEqual([t.working, t.muted]);
});

test("the Trajectory in the Chat's own pane below 200 px keeps its way back: the settings and Chat buttons as icons, the Chat button going back; in its own pane, the icon alone", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  expect(Boolean(v.traj) && !v.trajPane).toBe(true);
  for (const w of [198, 98, 58]) {
    v.width = w;
    v.paneW = w;
    const c = frame(v, cx);
    expect([w, hasId(c, "th-settings"), hasId(c, "th-traj-chat")]).toEqual([w, true, true]);
    // The list icon where there is room for it beside them.
    expect([w, hasId(c, "th-traj-icon")]).toEqual([w, w === 98]);
  }
  v.width = 98;
  v.paneW = 98;
  let c = frame(v, cx);
  const after = (id, name) => { const i = c.findIndex((e) => e[0] === "id" && e[1] === id); return c.slice(i + 1, i + 20).find((e) => e[0] === name)?.at(-1) ?? null; };
  expect(after("th-traj-chat", "tooltip")).toBe("Back to the Chat (y)");
  after("th-traj-chat", "on_click")({ stop_propagation() {} }, { ...cx, stop_propagation() {} });
  expect(Boolean(v.traj)).toBe(false);
  // In the Trajectory's own pane: no Chat button, the icon alone.
  v.enterTraj();
  v.trajPane = true;
  c = frame(v, cx);
  expect([hasId(c, "th-traj-chat"), hasId(c, "th-settings"), hasId(c, "th-traj-icon")]).toEqual([false, false, true]);
});

test("the compact heading in the Chat's own pane keeps both buttons inside the pane: the list icon gives way whenever it and the buttons do not fit", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  // What the heading's parts take across, inside the frame: its padding each side, the list icon
  // (14 px) when drawn, the settings and Chat buttons (24 px each), and a 2 px gap between parts
  // (the icon is followed by a spacer, so drawn it adds two gaps).
  const need = (c) => 2 * COMPACT_PAD_T + (hasId(c, "th-traj-icon") ? 14 + 2 * 2 : 0) + 24 + 2 + 24;
  // Herdr px 64, 70 and 77 (the width inside the frame 2 px less): the line form, both buttons
  // inside the pane, so no icon.
  for (const px of [64, 70, 77]) {
    v.width = px - 2;
    v.paneW = px - 2;
    const c = frame(v, cx);
    expect([px, v.trajPx(), hasId(c, "th-settings"), hasId(c, "th-traj-chat")]).toEqual([px, px, true, true]);
    expect([px, need(c) <= px - 2]).toEqual([px, true]);
  }
  // From 78 px the icon fits beside them and is drawn.
  for (const px of [78, 100, 198]) {
    v.width = px - 2;
    v.paneW = px - 2;
    const c = frame(v, cx);
    expect([px, hasId(c, "th-traj-icon"), need(c) <= px - 2]).toEqual([px, true, true]);
  }
});

test("what the compact rows draw: every row box 24 px, a turn's band, the selected step raised, and a step's status in its tooltip", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  const s = v.current();
  const groups = s.turns.flatMap((x) => x.steps.filter((st) => st.k === "group"));
  groups.at(-1).info[0].f = true;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  for (const w of [98, 58]) {
    v.width = w;
    v.paneW = w;
    let c = frame(v, cx);
    for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); c = frame(v, cx); }
    const rows = v.ledgerRows().filter((r) => r.kind !== "sess");
    const steps = rows.filter((r) => r.kind === "tr");
    const heads = rows.filter((r) => r.kind === "trh");
    // The box each row draws: 24 px tall, whatever the list is told.
    for (const r of rows) expect([w, r.key, afterId(c, r.key).find((e) => e[0] === "h")?.[1]]).toEqual([w, r.key, 24]);
    // A turn's band: its heading's box is tinted.
    expect(heads.length).toBeGreaterThan(0);
    expect(afterId(c, heads[0].key).some((e) => e[0] === "bg")).toBe(true);
    // The selected step is raised; the others only take the hover's.
    const [a, b] = steps;
    // The box's own calls: up to its first child (the row it holds).
    const box = (key) => { const a = afterId(c, key); return a.slice(0, a.findIndex((e) => e[0] === "child")); };
    const bgs = (key) => box(key).filter((e) => e[0] === "bg").map((e) => e[1]);
    v.tsel = a.key;
    c = frame(v, cx);
    const hover = bgs(b.key);
    expect([w, hover.length]).toEqual([w, 1]);
    const raised = bgs(a.key).filter((x) => !hover.includes(x));
    expect([w, raised.length]).toEqual([w, 1]);
    v.tsel = b.key;
    c = frame(v, cx);
    expect([w, bgs(a.key)]).toEqual([w, hover]);
    expect([w, bgs(b.key).includes(raised[0])]).toEqual([w, true]);
    // The failed step's status ends its tooltip.
    const failed = steps.find((r) => r.failed && r.status);
    expect(afterId(c, failed.key).find((e) => e[0] === "tooltip")[1].endsWith(failed.status)).toBe(true);
  }
});

test("the compact switch goes through the size handler by the rounded Herdr px: 199 to 200 and back by 1 px, 64 to 63, and a 200 px pane at zoom 1.25 that reads 199.99", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  try {
    for (const z of [1, 1.25]) {
      H.herdrSettings = { font_family: "Mono", zoom: z };
      v.paneW = null;
      v.width = 400;
      let c = frame(v, cx);
      // Herdr hands the handler the inner width in zoomed px (the pane's px less its 2 px frame).
      const size = (inner) => { handlerAfterId(c, "threads-root", "on_size_change")({ width: inner * z, height: 800 * z }, cx); c = frame(v, cx); return c; };
      const compact = () => hasId(c, "th-traj-icon");
      size(198);
      expect([z, 198, compact()]).toEqual([z, 198, false]);
      size(197);
      expect([z, 197, compact()]).toEqual([z, 197, true]);
      size(198);
      expect([z, "198 again", compact()]).toEqual([z, "198 again", false]);
      // A 200 px pane whose width comes back a hair under: 199.99, from 150 px.
      size(148);
      size(197.99);
      expect([z, 197.99, compact()]).toEqual([z, 197.99, false]);
      // 64 to 63: the marks alone.
      size(80);
      const nums = () => wordsOf(c).some((x) => /^#\d+$/.test(x));
      size(62);
      expect([z, 62, nums()]).toEqual([z, 62, true]);
      size(61);
      expect([z, 61, nums()]).toEqual([z, 61, false]);
      size(62);
      expect([z, "62 again", nums()]).toEqual([z, "62 again", true]);
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("the compact heading's icon goes through the size handler: 76 to 75 px inside the frame and back, by 1 px each way", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.enterTraj();
  try {
    for (const z of [1, 1.25]) {
      H.herdrSettings = { font_family: "Mono", zoom: z };
      v.paneW = null;
      v.width = 400;
      let c = frame(v, cx);
      const size = (inner) => { handlerAfterId(c, "threads-root", "on_size_change")({ width: inner * z, height: 800 * z }, cx); c = frame(v, cx); return c; };
      const icon = () => hasId(c, "th-traj-icon");
      size(77);
      size(76);
      expect([z, 76, icon()]).toEqual([z, 76, true]);
      size(75);
      expect([z, 75, icon()]).toEqual([z, 75, false]);
      size(76);
      expect([z, "76 again", icon()]).toEqual([z, "76 again", true]);
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("running rule in the pane: a turn with no end is running only while the agent works; idle, it says no result, never running", async () => {
  const { file } = runningFixture();
  const { v, cx } = await pane(file);
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  state.terminals[0].status = "working";
  v.ledgerMemo = null;
  expect(v.ledger().going).toBe(true);
  expect(v.trajReport().heads.at(-1).total).toBe("running");
  // The same transcript with Herdr's status idle (the agent was killed mid-turn): unknown.
  state.terminals[0].status = "idle";
  expect(v.ledger().going).toBe(false);
  const h = v.trajReport().heads.at(-1);
  expect(h.total).not.toBe("running");
  expect(h.stale).toBe(true);
  expect(Number.isFinite(h.lastAt)).toBe(true);
  // The process gone: never running, whatever the status says.
  state.terminals[0].status = "working";
  const res = v.res;
  v.res = { ...res, ended: "exited" };
  expect(v.ledger().going).toBe(false);
  // Followed means a real match: a session guessed from the folder, or none, is not.
  v.res = { ...res, guess: true };
  expect(v.ledger().going).toBe(false);
  v.res = { kind: "none" };
  expect(v.ledger().going).toBe(false);
  v.res = res;
  expect(v.ledger().going).toBe(true);
  // Open means the newest turn is not done: a done turn with Claude still working is not running.
  const newest = v.current().turns.at(-1);
  newest.done = true;
  expect(v.ledger().going).toBe(false);
  newest.done = false;
  draw(v, cx);
});

test("- and = step the Trajectory pane 40 px and the Chat the other way, keep its width for the next split, and say nothing at the limit", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.key(keyEv("y"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  state.shared["threads.width"] = { p2: 600, p3: 918 };
  // In the Chat, with no Pinned column: the Trajectory pane.
  H.log = [];
  v.key(keyEv("="), cx);
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p3", px: 960 }, { id: "p2", px: 562 }]);
  expect(state.shared["threads.trajWidth"]).toEqual({ px: 960 });
  expect(state.shared["threads.pinWidth"]).toBeUndefined();
  // In the Trajectory pane.
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  state.props = props;
  H.log = [];
  w.key(keyEv("-"), cx2);
  // The Chat takes all 40 px: no cap at its reading width.
  expect(log.filter(([, n]) => n === "layout.resize").map((x) => x[2])).toEqual([{ id: "p3", px: 920 }, { id: "p2", px: 602 }]);
  expect(state.shared["threads.trajWidth"]).toEqual({ px: 920 });
  // The Chat at its 240 px: = does nothing, with no notice.
  state.shared["threads.width"] = { p2: 238, p3: 918 };
  H.log = [];
  w.key(keyEv("="), cx2);
  expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
  expect([w.toast, v.toast]).toEqual([null, null]);
  // The next split, from a Chat with room for it, opens at the kept width.
  state.panes = state.panes.filter((p) => p.pane !== "p3");
  delete state.shared["threads.trajByTerminal"];
  v.splitAsk = null;
  v.width = 1400;
  v.paneW = 1400;
  H.log = [];
  v.key(keyEv("y"), cx);
  expect(v.splitAsk.px).toBe(920);
});

test("a subagent that finishes after its turn ended changes its row: kept rows follow the turn's and the agents' versions", async () => {
  const { v, cx } = await pane(fixture("--subagents"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  const row = () => v.ledger().rows.find((r) => r.sub && r.turn.done);
  const first = row();
  const s = v.sessions[first.si];
  const a = s.agents.get(first.call);
  expect(a).toBeTruthy();
  // The notification has not come yet: the run was last seen launched.
  Object.assign(a, { st: "async_launched", ms: null, tok: null });
  s.agentVer = (s.agentVer ?? 0) + 1;
  expect(row()).toMatchObject({ key: first.key, status: "no result", noResult: true });
  // It comes after the turn ended: the row says how the run went.
  Object.assign(a, { st: "completed", ms: 90000, tok: 21000 });
  s.agentVer += 1;
  const done = row();
  expect(done.key).toBe(first.key);
  expect(done.noResult).toBeUndefined();
  expect(done.sub.state).toBe("completed");
  expect(done.dur).toBe(90000);
  draw(v, cx);
});

test("the ledger is built newest turn first, one slice a draw: the newest turns show first, then every row", async () => {
  const { v } = await pane(fixture("--extra", "6"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  const whole = v.ledger().rows.map((r) => r.key);
  const heads = whole.filter((k) => !k.startsWith("tr:"));
  expect(heads.length).toBeGreaterThan(4);
  // A fresh build with no time to spare: one turn a slice.
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  const first = v.ledger();
  expect(first.partial).toBe(true);
  expect(first.rows[0].key).toBe(heads.at(-1));
  expect(first.rows.filter((r) => r.kind === "trh").length).toBe(1);
  expect(v.ledgerJob).toBeTruthy();
  // Inside a draw, a second ask in the same draw builds nothing more.
  v.renderOpen = true;
  v.renders = 1;
  v.ledger();
  const at = v.ledgerJob.next;
  v.ledger();
  expect(v.ledgerJob.next).toBe(at);
  v.renderOpen = false;
  let n = 0;
  while (v.ledgerJob && n++ < 100) v.ledger();
  const done = v.ledger();
  expect(done.partial).toBe(false);
  expect(done.rows.map((r) => r.key)).toEqual(whole);
});

test("the bars: an unfinished call's row bar is grey with a 5 px slant, running or with no result", async () => {
  const { v } = await pane(fixture("--only", "3"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  const L = v.ledger();
  const inks = trajInks(theme, true);
  const grey = TRAJ_INKS.open.dark;
  const slants = [];
  const bar = v.slantBar.bind(v);
  v.slantBar = (c, w, h, d) => { slants.push(["bar", c, w, h, d]); return bar(c, w, h, d); };
  // A running call and one with no result: the same grey bar.
  const call = L.rows.find((r) => r.lk === "tool");
  for (const lk of ["running", "noresult"]) v.ledgerBar({ ...call, lk, open: true, dur: null }, inks.tools, inks);
  expect(slants).toEqual([["bar", grey, 64, 4, 5], ["bar", grey, 64, 4, 5]]);
});

test("y does nothing in the Chat's Pinned view or in the Pinned column: no Trajectory opens there, and the key passes on", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  let stops = 0;
  cx.stop_propagation = () => { stops++; };
  const tryY = () => {
    H.log = [];
    stops = 0;
    v.key(keyEv("y"), cx);
    expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
    expect([v.traj, Boolean(v.splitAsk), stops]).toEqual([false, false, 0]);
  };
  v.setView("pinned");
  expect(v.view).toBe("pinned");
  tryY();
  v.setView("all");
  v.pinnedPane = true;
  tryY();
  v.width = 420;
  v.paneW = 420;
  tryY();
  // In the Chat's list, y still opens it.
  v.pinnedPane = false;
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(true);
});

test("in the Trajectory, a bound command the ledger does not mean does nothing: a bound pin pins no hidden turn", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 600;
  v.paneW = 600;
  v.sel = v.turnKeys(v.rows()).at(-1);
  v.enterTraj();
  const pins = v.pinnedList().length;
  H.log = [];
  // The ledger means none of these. As commands, the Chat's views (outline, agents, pinned and
  // the search) go back to the Chat first (test/palette.test.js); pin, copy and jump do nothing.
  for (const name of ["pin", "copy", "outline", "agents", "jump", "pinned"]) expect(v.ledgerAction(name, cx)).toBe(false);
  for (const name of ["pin", "copy", "jump"]) v.command(name, cx);
  expect(v.pinnedList().length).toBe(pins);
  expect(cx.clip).toBe(null);
  expect(v.traj).toBe(true);
  expect(log.filter(([, n]) => n === "pane.split")).toEqual([]);
  // The ones it means still work: its moves, the detail, the key sheet.
  expect(v.ledgerAction("keys", cx)).toBe(true);
  expect(v.keysOpen).toBe(true);
  v.command("open", cx);
});

test("entering the Trajectory in the Chat's own pane with the search open closes the search", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 420;
  v.paneW = 420;
  v.filtering = true;
  v.input.set_value("needle");
  v.query = "needle";
  v.action("trajectory", cx);
  expect(v.traj).toBe(true);
  expect([v.filtering, v.query]).toEqual([false, ""]);
  draw(v, cx);
  // Back in the Chat, no search is left open or filtering the list.
  v.key(keyEv("escape"), cx);
  expect(v.traj).toBe(false);
  expect([v.filtering, v.query]).toEqual([false, ""]);
});

test("Trajectory keys: Space shows and hides the detail; Esc with nothing left to close and an unbound key pass to Herdr", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.key(keyEv("y"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  state.props = props;
  w.width = 560;
  w.paneW = 560;
  expect(w.trajPane).toBeTruthy();
  let stops = 0;
  cx2.stop_propagation = () => { stops++; };
  const was = w.detailOpen();
  w.key(keyEv("space"), cx2);
  expect([w.detailOpen(), stops]).toEqual([!was, 1]);
  w.key(keyEv("space"), cx2);
  expect([w.detailOpen(), stops]).toEqual([was, 2]);
  // Keys the Trajectory has no use for pass on.
  stops = 0;
  for (const k of ["x", "q", "1", "backspace"]) w.key(keyEv(k), cx2);
  expect(stops).toBe(0);
  // Esc closes the detail first; with nothing left to close it passes on.
  if (!w.detailOpen()) w.key(keyEv("space"), cx2);
  stops = 0;
  w.key(keyEv("escape"), cx2);
  expect([w.detailOpen(), stops]).toEqual([false, 1]);
  w.key(keyEv("escape"), cx2);
  expect(stops).toBe(1);
  expect(w.trajPane).toBeTruthy();
});

test("the shared selection never selects a turn the Chat hides; a turn it shows is selected", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--agents"));
  v.width = 700;
  v.paneW = 700;
  v.prefs = { ...v.prefs, agentTurns: false };
  // Agent turns with no reply of their own: hidden while agent turns are.
  for (const turn of v.current().turns) if (turn.agent) turn.after = [];
  v.current().version++;
  draw(v, cx);
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.key(keyEv("y"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  const shown = v.turnKeys(v.rows());
  const hidden = v.ledger().rows.filter((r) => r.kind === "trh" && !shown.includes(r.key)).map((r) => r.key);
  expect(hidden.length).toBeGreaterThan(0);
  expect(v.findTurn(hidden[0])).toBeTruthy();
  const before = v.sel;
  state.shared["threads.turnSel"] = { t4: { key: hidden[0], id: turnId(v.current().turns, v.findTurn(hidden[0])), by: "other", at: Date.now() + 1000, pane: "trajectory" } };
  expect(v.syncSel()).toBe(false);
  expect(v.sel).toBe(before);
  const pick = shown.find((k) => k !== before);
  state.shared["threads.turnSel"] = { t4: { key: pick, id: turnId(v.current().turns, v.findTurn(pick)), by: "other", at: Date.now() + 2000, pane: "trajectory" } };
  expect(v.syncSel()).toBe(true);
  expect(v.sel).toBe(pick);
});

// The owner's report: with the Pinned column and the Trajectory open, End in the Chat reached the
// newest turn and, a second later, the Chat was back on a pin, not following. The Pinned pane
// ran the shared selection too and wrote its own selection, a pin, over the Chat's.
test("with the Pinned column and the Trajectory open, End, Home and a rail tick in the Chat stay where they land after the other panes' polls", async () => {
  const { v, cx } = await pane(fixture("--extra", "30"));
  let pin = null;
  let traj = null;
  try {
    v.width = 700;
    v.paneW = 700;
    draw(v, cx);
    const keys = v.turnKeys(v.rows());
    // Two pins, the Chat back at the newest.
    for (const k of [keys[3], keys[8]]) { v.sel = k; v.command("pin", cx); }
    v.jumpLatest(true);
    draw(v, cx);
    state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" }, { pane: "p4", tab: "A", terminal: null, mod: "agent-threads" });
    state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
    state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
    state.shared["threads.trajByTerminal"] = { t4: { pane: "p4" } };
    const props = state.props;
    const side = async (view) => {
      state.props = { ...props, view };
      const w = new Threads();
      const wcx = makeCx();
      w.init(state.props, wcx);
      await settle(w);
      state.props = props;
      w.width = 400;
      w.paneW = 400;
      draw(w, wcx);
      return { w, wcx };
    };
    pin = await side("pinned");
    traj = await side("trajectory");
    expect([pin.w.pinnedPane, traj.w.trajPane]).toEqual([true, true]);
    // The Pinned pane has a pin selected.
    pin.w.sel = keys[3];
    // Every pane's poll, twice, at later times: what the 1 s timer does.
    let t = Date.now();
    const real = Date.now;
    const polls = () => {
      for (let k = 0; k < 2; k++) {
        t += 1000;
        Date.now = () => t;
        try { for (const [x, xcx] of [[v, cx], [pin.w, pin.wcx], [traj.w, traj.wcx], [v, cx]]) x.syncSel(xcx); } finally { Date.now = real; }
      }
    };
    polls();
    const newest = keys.at(-1);
    // End.
    v.sel = keys[5];
    v.follow = false;
    v.key(keyEv("end"), cx);
    expect([v.sel, v.follow, v.toBottom]).toEqual([newest, true, true]);
    polls();
    expect([v.sel, v.follow]).toEqual([newest, true]);
    expect(v.scrollTo).toBe(null);
    // The Trajectory took it; the Pinned pane wrote nothing.
    expect(traj.w.turnOfRow(traj.w.tsel)).toBe(newest);
    expect(state.shared["threads.turnSel"].t4).toMatchObject({ key: newest, pane: "chat" });
    // Home.
    v.key(keyEv("home"), cx);
    const first = v.sel;
    expect(first).toBe(keys[0]);
    polls();
    expect([v.sel, v.follow]).toEqual([first, false]);
    // A click on a rail tick.
    v.railClick(keys[12], cx);
    polls();
    expect([v.sel, v.follow]).toEqual([keys[12], false]);
    expect(traj.w.turnOfRow(traj.w.tsel)).toBe(keys[12]);
    // A move in the Trajectory still reaches the Chat, and the Chat stops following, so the
    // agent's next turn does not pull it back to the newest.
    v.follow = true;
    traj.w.tsel = keys[20];
    polls();
    expect([v.sel, v.follow]).toEqual([keys[20], false]);
    // A turn written by a pane that is neither (an older copy, a Pinned pane): not taken.
    state.shared["threads.turnSel"] = { t4: { key: keys[2], id: turnId(v.current().turns, v.findTurn(keys[2])), by: "elsewhere", at: Date.now() + 10000 } };
    expect(v.syncSel()).toBe(false);
    expect(v.sel).toBe(keys[20]);
    state.shared["threads.turnSel"] = { t4: { key: keys[2], id: turnId(v.current().turns, v.findTurn(keys[2])), by: "elsewhere", at: Date.now() + 20000, pane: "chat" } };
    expect(v.syncSel()).toBe(false);
    expect(v.sel).toBe(keys[20]);
    expect(traj.w.syncSel()).toBe(true);
    expect(traj.w.turnOfRow(traj.w.tsel)).toBe(keys[2]);
    // The Trajectory takes only a Chat's turn: one with no pane (an older copy's) or another
    // Trajectory's is seen and left.
    state.shared["threads.turnSel"] = { t4: { key: keys[6], id: turnId(v.current().turns, v.findTurn(keys[6])), by: "elsewhere", at: Date.now() + 30000 } };
    expect(traj.w.syncSel()).toBe(false);
    expect(traj.w.turnOfRow(traj.w.tsel)).toBe(keys[2]);
    state.shared["threads.turnSel"] = { t4: { key: keys[6], id: turnId(v.current().turns, v.findTurn(keys[6])), by: "elsewhere", at: Date.now() + 40000, pane: "trajectory" } };
    expect(traj.w.syncSel()).toBe(false);
    expect(traj.w.turnOfRow(traj.w.tsel)).toBe(keys[2]);
    // The Pinned pane never writes, whatever it selects.
    const before = state.shared["threads.turnSel"];
    pin.w.sel = keys[8];
    expect(pin.w.syncSel()).toBe(false);
    expect(state.shared["threads.turnSel"]).toBe(before);
  } finally {
    if (pin) done(pin.w);
    if (traj) done(traj.w);
    // The pins file dropped once its write is done, so the next test's pane opens with none,
    // whether this test passed or not.
    await saved0();
    delete recordFiles[PINS];
    done(v);
  }
});

test("the Trajectory pane's root is the card's key context while its settings card is open", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.key(keyEv("y"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const wcx = makeCx();
  w.init(state.props, wcx);
  await settle(w);
  state.props = props;
  w.width = 560;
  w.paneW = 560;
  expect(w.trajPane).toBeTruthy();
  const shut = rootOf(w, wcx);
  expect(shut.filter((e) => e[0] === "key_context")).toEqual([]);
  w.ledgerAction("settings", wcx);
  expect(w.settingsOpen).toBe(true);
  const open = rootOf(w, wcx);
  expect(open.filter((e) => e[0] === "key_context")).toEqual([["key_context", "ThreadsCard"]]);
  expect(Object.keys(actionsOf(open)).sort()).toEqual(["agent-threads.ringBack", "agent-threads.ringNext"]);
  done(w);
});

// test/herdr-still.sh reads the command record of the pane it drives: a Trajectory pane's
// commands go through the ledger and are recorded under its own key.
test("a command sent to a Trajectory pane is recorded under the terminal plus :trajectory, with whether the ledger acted", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.command("latest", cx);
  v.report();
  const chat = JSON.stringify(state.shared["threads.debug"].t4);
  v.key(keyEv("y"), cx);
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit();
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  state.props = props;
  const last = () => { w.report(); return state.shared["threads.debug"]["t4:trajectory"].command; };
  w.command("prev", cx2);
  expect(last()).toEqual({ n: 1, name: "prev", acted: true });
  // A command the ledger does not mean: recorded, not acted on.
  w.command("pin", cx2);
  expect(last()).toEqual({ n: 2, name: "pin", acted: false });
  w.command("open", cx2);
  expect(last()).toEqual({ n: 3, name: "open", acted: true });
  expect(JSON.stringify(state.shared["threads.debug"].t4)).toBe(chat);
});

test("a Trajectory width kept in a wider window is held to what the Chat can give when the next split asks for it", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  v.paneW = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.shared["threads.trajWidth"] = { px: 2400 };
  v.key(keyEv("y"), cx);
  expect(v.splitAsk.px).toBe(700 + 2 - 240);
  v.splitAsk = null;
  state.shared["threads.trajWidth"] = { px: 12 };
  v.key(keyEv("y"), cx);
  expect(v.splitAsk.px).toBe(200);
});

// Claude Code's first turn killed during its first call: nothing in the session has a result
// time yet, and Claude Code always writes them, so the call has no result.
function killedFirstCall() {
  const file = fixture("--only", "3");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const at = lines.findIndex((l) => { const j = JSON.parse(l); return j.type === "assistant" && j.message?.content?.some?.((c) => c.type === "tool_use"); });
  writeFileSync(file, `${lines.slice(0, at + 1).join("\n")}\n`);
  return file;
}

test("Claude Code's first turn killed during its first call: the call says no result in the pane", async () => {
  const { v } = await pane(killedFirstCall());
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  state.terminals[0].status = "idle";
  v.ledgerMemo = null;
  const L = v.ledger();
  expect(L.going).toBe(false);
  expect(v.sessions.some((x) => sessionHasEnds(x))).toBe(false);
  const call = L.rows.find((r) => r.kind === "tr" && laneOf(r.lk) === "tools");
  expect(call).toMatchObject({ lk: "noresult", status: "no result" });
});

test("a done turn whose version moves is built again; one that does not keeps its rows", async () => {
  const { v } = await pane(fixture("--extra", "3"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  const s = v.current();
  const turn = s.turns.find((t) => t.done && !t.interrupted);
  const key = `0:${turn.n}`;
  const head = () => v.ledger().rows.find((r) => r.kind === "trh" && r.key === key);
  const before = head();
  expect(before.interrupted).toBe(false);
  // The reader changes the turn and gives it the session's next version.
  turn.interrupted = true;
  s.version++;
  turn.v = s.version;
  expect(head().interrupted).toBe(true);
  // A session change that leaves this turn's version alone keeps its rows as they were.
  turn.interrupted = false;
  s.version++;
  expect(head().interrupted).toBe(true);
});

test("while the ledger's build is unfinished, each draw asks for the next; once done, none", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  cx.timers = [];
  v.render(cx);
  expect(v.ledgerJob).toBeTruthy();
  // The next draw is asked for (a 0 ms timer that notifies).
  expect(v.buildNext).toBe(true);
  let draws = 1;
  while (cx.timers.length && draws < 100) {
    const due = cx.timers.splice(0);
    for (const x of due) x.fn(cx);
    v.render(cx);
    draws++;
  }
  expect(v.ledgerJob).toBeNull();
  expect(v.ledger().partial).toBe(false);
  expect(draws).toBeGreaterThan(2);
  expect(v.buildNext).toBe(false);
});

test("in the Trajectory shown in the Chat's own pane, - and = do nothing and pass on, even with a Pinned column open", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 440;
  v.paneW = 440;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p5" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.width"] = { p2: 438, p5: 300 };
  expect(Boolean(v.pinnedPaneOpen())).toBe(true);
  v.key(keyEv("y"), cx);
  expect([v.traj, v.trajPane]).toEqual([true, false]);
  let stops = 0;
  cx.stop_propagation = () => { stops++; };
  H.log = [];
  v.key(keyEv("-"), cx);
  v.key(keyEv("="), cx);
  expect(log.filter(([, n]) => n === "layout.resize")).toEqual([]);
  expect(stops).toBe(0);
  expect(v.toast).toBe(null);
});

test("narrow, opening the detail under the list scrolls the selected row into view; wide, the list stays put", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 460;
  v.paneW = 460;
  v.enterTraj();
  v.render(cx);
  const scrolled = [];
  v.tscroll = { scroll_to_item: (i, how) => scrolled.push([i, how]), scroll_to_bottom() {} };
  v.ledgerAction("llast", cx);
  v.render(cx);
  scrolled.length = 0;
  cx.timers = [];
  // Enter opens it: the selected row is centred in the shorter list, now and after layout.
  v.key(keyEv("enter"), cx);
  expect(v.detailOpen()).toBe(true);
  v.render(cx);
  const shown = v.ledgerRows();
  const at = v.ledgerSel(shown);
  expect(scrolled).toEqual([[at, "center"]]);
  cx.flush(16);
  expect(scrolled).toEqual([[at, "center"], [at, "center"]]);
  // A click on the selected row opens it the same way.
  v.ledgerAction("ldetail", cx);
  v.render(cx);
  scrolled.length = 0;
  v.ledgerClick(shown[at].key);
  expect(v.detailOpen()).toBe(true);
  v.render(cx);
  expect(scrolled[0]).toEqual([at, "center"]);
  // From 900 px the detail sits at the right: opening it moves nothing.
  v.ledgerAction("ldetail", cx);
  v.width = 960;
  v.paneW = 960;
  v.render(cx);
  scrolled.length = 0;
  v.tdetail = false;
  v.ledgerAction("ldetail", cx);
  v.render(cx);
  expect(scrolled).toEqual([]);
});

test("until the first build is done: no counts in the heading, the bottom line says they are on their way, and f, Shift f, Home and End do nothing", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  // A failed call in the newest turn, so the first slice has one to count.
  const s = v.current();
  const last = s.turns[s.turns.length - 1];
  last.steps.find((st) => st.k === "group").info[0].f = true;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  const ids = (c) => c.filter((e) => e[0] === "id").map((e) => e[1]);
  const statusTexts = (c) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-status"); return c.slice(at).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  let c = frame(v, cx);
  const L = v.ledger();
  expect(L.partial).toBe(true);
  expect(L.totals.failed).toBe(1);
  expect(ids(c)).toContain("th-traj-heading");
  expect(ids(c)).not.toContain("th-traj-fails");
  expect(ids(c)).toContain("th-status");
  expect(ids(c).filter((x) => String(x).startsWith("th-status-"))).toEqual(["th-status-turns", "th-status-loading"]);
  expect(statusTexts(c)).toEqual([`${s.turns.length} turns`, "Loading totals…"]);
  const sel = v.tsel;
  for (const name of ["lfail", "lfailBack", "lfirst", "llast"]) {
    expect(v.ledgerAction(name, cx)).toBe(false);
    expect(v.tsel).toBe(sel);
  }
  for (const k of ["home", "end", "f"]) v.key(keyEv(k), cx);
  v.key(keyEv("f", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.tsel).toBe(sel);
  expect(v.toast).toBe(null);
  // Once the build is done, all of them are back.
  for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); }
  expect(v.ledger().partial).toBe(false);
  c = frame(v, cx);
  expect(ids(c)).toContain("th-traj-fails");
  expect(ids(c)).toContain("th-status-turns");
  expect(v.ledgerAction("lfirst", cx)).toBe(true);
  expect(v.tsel).not.toBe(sel);
  expect(v.ledgerAction("lfail", cx)).toBe(true);
  expect(v.tsel).toMatch(/^tr:/);
});

// A Codex session killed during its very first call: Codex writes a call's output when it
// comes, so nothing in the session has a result time, and whether the call ever finished is
// not known. Its row is an ordinary call row: no duration, and no "no result" either way.
test("a Codex session killed during its very first call: the call is an ordinary row with a blank duration and no claim", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-fx-"));
  const file = join(dir, "rollout-2026-11-01T09-00-00-00000000-0000-4000-8000-0000000000ca.jsonl");
  let ct = Date.parse("2026-11-01T09:00:00.000Z");
  let ord = 0;
  const line = (type, payload) => `${JSON.stringify({ timestamp: new Date((ct += 1000)).toISOString(), ordinal: ord++, type, payload })}\n`;
  writeFileSync(file, [
    line("session_meta", { id: "00000000-0000-4000-8000-0000000000ca", cwd: "/tmp/threads-demo" }),
    line("turn_context", { model: "gpt-5.5-codex", effort: "medium" }),
    line("event_msg", { type: "item_completed", turn_id: "t0", item: { type: "UserMessage", content: [{ type: "text", text: "Run the e2e suite" }] } }),
    line("response_item", { type: "function_call", name: "exec_command", arguments: "{\"cmd\":\"bun run e2e\"}", call_id: "c0" }),
  ].join(""));
  const { v } = await pane(file);
  state.panes[0].program = { key: "codex", name: "Codex" };
  // Killed: the agent's process is gone.
  v.res = { ...v.res, ended: "exited" };
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.ledgerMemo = null;
  const L = v.ledger();
  expect(v.agent().key).toBe("codex");
  expect(L.going).toBe(false);
  expect(v.sessions.some((x) => sessionHasEnds(x))).toBe(false);
  const call = L.rows.find((r) => r.kind === "tr" && laneOf(r.lk) === "tools");
  expect(call).toMatchObject({ lk: "tool", status: null, failed: false });
  expect(call.open).toBeFalsy();
  expect(call.noResult).toBeFalsy();
  expect(rowTimes(call)).toMatchObject({ dur: "", bar: false });
  const f = detailOf(call).fields;
  expect(f).toContainEqual(["Took", "not recorded"]);
  expect(f).toContainEqual(["Result", "not recorded"]);
  expect(JSON.stringify(f)).not.toMatch(/No result|"ok"|running/);
});

test("until the first build is done, the filter buttons from 900 px show their labels and no counts", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.width = 960;
  v.paneW = 960;
  v.enterTraj();
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  // The strings drawn inside the filter row, up to the list.
  const filterTexts = (c) => {
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-filters");
    const end = c.findIndex((e, j) => j > at && e[0] === "id" && !String(e[1]).startsWith("th-filter"));
    return c.slice(at, end).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  };
  let c = frame(v, cx);
  expect(v.ledger().partial).toBe(true);
  expect(v.ledger().totals.tools).toBeGreaterThan(0);
  const held = filterTexts(c);
  expect(held).toEqual(["Input", "Model", "Tools", "Failed only", "User only"]);
  for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); }
  expect(v.ledger().partial).toBe(false);
  c = frame(v, cx);
  const T = v.ledger().totals;
  expect(filterTexts(c)).toEqual(["Input", String(T.input), "Model", String(T.model), "Tools", String(T.tools), "Failed only", String(T.failed), "User only", String(T.user)]);
});

test("with no width kept, the split's 560 px is held to what a 600 px Chat can give, so the Chat keeps its 240 px", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 600;
  v.paneW = 600;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  delete state.shared["threads.trajWidth"];
  v.key(keyEv("y"), cx);
  expect(v.splitAsk.px).toBe(600 + 2 - 240);
  // Wide enough, the default stands.
  v.splitAsk = null;
  v.width = 1400;
  v.paneW = 1400;
  v.key(keyEv("y"), cx);
  expect(v.splitAsk.px).toBe(560);
});

// The Trajectory split takes its room from the terminal first, then the Chat, then itself
// (settleTraj, ui.js trajFit). A 704 px Chat (90 characters) with 600 px kept asks for 464.
async function trajSplit(chatW = 702, kept = 600) {
  const r = await pane(fixture("--extra", "3"));
  r.v.width = chatW;
  r.v.paneW = chatW;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.shared["threads.trajWidth"] = { px: kept };
  H.log = [];
  r.v.key(keyEv("y"), r.cx);
  // The Chat at its px first, so the split's room comes from the terminal (pinPx).
  expect(resizes()).toEqual([{ id: "p2", px: chatW + 2 }]);
  H.log = [];
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  r.v.settleSplit(r.cx);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }]);
  return r;
}
const closeTraj = (v, cx) => { state.panes = state.panes.filter((p) => p.pane !== "p3"); H.log = []; v.poll(cx); };

test("the Trajectory split where the terminal has the room: the Chat keeps its width, the Trajectory gets what it asked for, and closing it gives no width back but puts the Chat on a weight", async () => {
  const { v, cx } = await trajSplit();
  // The row has 902 px past the Chat: 464 for the Trajectory leaves the terminal 438.
  roomIs(v, cx, "p3", 900);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }]);
  expect(v.splitAsk).toBeNull();
  // Open: the Chat stays at its px.
  H.log = [];
  v.poll(cx);
  expect([resizes(), v.weighAt ?? null]).toEqual([[], null]);
  closeTraj(v, cx);
  expect(resizes()).toEqual([]);
  // Once the row settles (500 ms), a weight that keeps the Chat's width; then no more.
  expect(v.weighAt).toBeGreaterThan(Date.now());
  v.weighAt = Date.now() - 1;
  v.poll(cx);
  expect(resizes()).toEqual([{ id: "p2", weight: 1 }]);
  v.poll(cx);
  expect(v.weighAt).toBe(null);
  expect(resizes()).toEqual([{ id: "p2", weight: 1 }]);
});

test("the Trajectory split where the terminal is short: the Chat gives the rest, and gets its width back when the Trajectory closes", async () => {
  const { v, cx } = await trajSplit();
  // 435 px past the Chat (a 1440 px window): 464 for the Trajectory and 200 kept for the
  // terminal is 229 more, from the Chat (704 to 475). Nothing runs past the window's edge.
  roomIs(v, cx, "p3", 433);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }, { id: "p2", px: 475 }]);
  // Open, nothing is given back.
  v.paneW = 473;
  H.log = [];
  v.poll(cx);
  expect(resizes()).toEqual([]);
  closeTraj(v, cx);
  expect(resizes()).toEqual([{ id: "p2", px: 704 }]);
  // Given back through sizeTo: once the width applies, a weight that keeps it.
  expect(v.weighAfter.px).toBe(704);
  v.paneW = 702;
  v.sizeAt = Date.now() - 1000;
  v.poll(cx);
  expect(resizes()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  // Once.
  H.log = [];
  v.poll(cx);
  expect(resizes()).toEqual([]);
});

// The column's steps through a Trajectory split (fitColumn): each one taken, as [the
// characters it steps to, whether it is a full re-wrap or one from the kept layouts]. The
// Chat drawn and settled first, at 704 px (90 characters, 624 px).
function trajSteps(v, cx) {
  const still = (w) => { v.paneW = w - 2; v.sizeAt = Date.now() - 2000; };
  const done = () => { settleRows(v, cx); for (let i = 0; i < 100 && v.rewrap; i++) draw(v, cx); };
  still(704);
  draw(v, cx);
  done();
  expect([v.chars(), v.width, v.rewrap ?? null]).toEqual([90, 624, null]);
  const steps = [];
  const fit = v.fitColumn.bind(v);
  v.fitColumn = () => {
    const was = [v.colStep, v.width];
    fit();
    if (v.colStep !== was[0] || v.width !== was[1]) steps.push([v.chars(), v.rewrap?.full ?? null]);
  };
  return { steps, still, done };
}
// While the Trajectory is open and has not measured at its fitted width, the mod moves the
// Chat's width by nothing of its own: no weight and no probe, however long the width has been
// still and even when asked to (toWeight). (Once it holds that width the row goes on weights
// that keep every width: the three-pane tests.)
function nothingWhileOpen(v, cx, still, w) {
  H.log = [];
  for (let i = 0; i < 3; i++) { still(w); v.toWeight(true); v.poll(cx); draw(v, cx); }
  expect(Boolean(v.trajPaneOpen())).toBe(true);
  expect([resizes(), v.weighing ?? null, v.weighAfter ?? null, v.weighAt ?? null]).toEqual([[], null, null, null]);
}

test("the Trajectory open beside the Chat where the terminal has the room: the column does not step on open or close, and closing it sends only a weight", async () => {
  const { v, cx } = await trajSplit();
  const { steps, still, done } = trajSteps(v, cx);
  roomIs(v, cx, "p3", 900);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }]);
  nothingWhileOpen(v, cx, still, 704);
  expect(steps).toEqual([]);
  // Closed: nothing at once, then a weight once the row settles (500 ms), at the same width.
  closeTraj(v, cx);
  expect(resizes()).toEqual([]);
  expect(v.weighAt - Date.now()).toBeGreaterThan(400);
  v.weighAt = Date.now() - 1;
  v.poll(cx);
  expect(resizes()).toEqual([{ id: "p2", weight: 1 }]);
  draw(v, cx);
  done();
  expect(steps).toEqual([]);
  expect([v.chars(), v.width]).toEqual([90, 624]);
});

test("the Trajectory open beside the Chat where the terminal is short: the split's narrowing steps the column once, and closing it hands the px back, then a weight, with one step back from the kept layouts", async () => {
  const { v, cx } = await trajSplit();
  const { steps, still, done } = trajSteps(v, cx);
  roomIs(v, cx, "p3", 433);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }, { id: "p2", px: 475 }]);
  // The Chat at 475 px: 90 to 70 characters while the Trajectory is open, a full re-wrap
  // (no layout kept for that width yet).
  still(475);
  draw(v, cx);
  expect(steps).toEqual([[70, true]]);
  done();
  expect(v.chars()).toBe(70);
  nothingWhileOpen(v, cx, still, 475);
  expect(steps).toEqual([[70, true]]);
  // Closed: the 704 px back at once, then a weight that keeps it once it applies.
  closeTraj(v, cx);
  expect(resizes()).toEqual([{ id: "p2", px: 704 }]);
  still(704);
  v.poll(cx);
  expect(resizes()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  // One step back to 90, from the layout kept for 704 px.
  draw(v, cx);
  expect(steps).toEqual([[70, true], [90, false]]);
  done();
  // And no more: no second px, weight or step.
  for (let i = 0; i < 3; i++) { v.poll(cx); draw(v, cx); }
  expect(resizes()).toEqual([{ id: "p2", px: 704 }, { id: "p2", weight: 1 }]);
  expect(steps).toEqual([[70, true], [90, false]]);
  expect([v.chars(), v.width]).toEqual([90, 624]);
});

test("w while the Trajectory is open stands: closing it does not give the Chat its earlier width back", async () => {
  const { v, cx } = await trajSplit();
  roomIs(v, cx, "p3", 433);
  v.paneW = 473;
  H.log = [];
  v.fitToReading(cx);
  expect(resizes()).toEqual([{ id: "p2", px: v.readingPx() }]);
  closeTraj(v, cx);
  expect(resizes()).toEqual([]);
});

test("w beside the Trajectory sizes the Chat by its own px (sizeTo), and it stays a px while the Trajectory is open", async () => {
  for (const choose of [(v, cx) => v.fitToReading(cx)]) {
    const { v, cx } = await trajSplit();
    roomIs(v, cx, "p3", 433);
    expect(v.trajChatBack).toEqual({ px: 704, pane: "p3" });
    v.paneW = 473;
    v.sizeAt = Date.now() - 1000;
    H.log = [];
    choose(v, cx);
    const px = v.readingPx();
    expect(v.trajChatBack).toBe(null);
    expect(v.weighAfter.px).toBe(px);
    // Applied and still, with the Trajectory open: no weight.
    v.paneW = px - 2;
    v.sizeAt = Date.now() - 1000;
    v.poll(cx);
    expect(v.weighAfter).toBe(null);
    expect(resizes()).toEqual([{ id: "p2", px }]);
  }
});

test("the Trajectory split with no terminal in the tab keeps nothing for one: the Chat gives only what the Trajectory needs", async () => {
  const { v, cx } = await trajSplit();
  state.panes = state.panes.filter((p) => p.pane !== "p1");
  roomIs(v, cx, "p3", 433);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }, { id: "p2", px: 704 - 29 }]);
});

test("the Trajectory split where the Chat at its 240 px is still short: the Trajectory narrows toward 200 px", async () => {
  // A 500 px Chat asks for 260. With 140 px past it, the Chat gives 260 (to 240) and the
  // Trajectory 60 more (to 200); the terminal keeps its 200.
  const { v, cx } = await trajSplit(498, 600);
  roomIs(v, cx, "p3", 138);
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 200 }, { id: "p2", px: 240 }]);
  v.paneW = 238;
  closeTraj(v, cx);
  expect(resizes()).toEqual([{ id: "p2", px: 500 }]);
});

test("the Trajectory split keeps 200 px for each other pane in the Chat's tab: one, two and three, with room and short of it", async () => {
  // A 704 px Chat asking for 464. [other panes, room the probe saw, the resizes after it]
  const cases = [
    [1, 900, [{ id: "p3", px: 464 }]],
    [1, 433, [{ id: "p3", px: 464 }, { id: "p2", px: 475 }]],
    [2, 900, [{ id: "p3", px: 464 }]],
    [2, 433, [{ id: "p3", px: 464 }, { id: "p2", px: 275 }]],
    [3, 1100, [{ id: "p3", px: 464 }]],
    [3, 900, [{ id: "p3", px: 464 }, { id: "p2", px: 542 }]],
    // 600 kept: the Chat to its 240, then the Trajectory gives 165.
    [3, 433, [{ id: "p3", px: 299 }, { id: "p2", px: 240 }]],
  ];
  for (const [n, seen, after] of cases) {
    const { v, cx } = await trajSplit();
    for (let i = 2; i <= n; i++) state.panes.push({ pane: `p${i + 7}`, tab: "A", terminal: `t${i + 7}` });
    // A pane in another tab, and the Chat's own Pinned column (at a px of its own), keep nothing.
    state.panes.push({ pane: "p20", tab: "B", terminal: "t20" }, { pane: "p21", tab: "A", terminal: null, mod: "agent-threads" });
    state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p21" } };
    roomIs(v, cx, "p3", seen);
    expect([n, seen, resizes().slice(1)]).toEqual([n, seen, after]);
    expect(v.traj).toBe(false);
  }
});

test("a row with no room for the Trajectory at 200 px beside a 240 px Chat: the new pane closes, the Chat keeps its width, and the Trajectory shows in the Chat's pane", async () => {
  for (const [chatW, n, seen] of [[702, 3, 98], [498, 1, 98]]) {
    const { v, cx } = await trajSplit(chatW, 600);
    for (let i = 2; i <= n; i++) state.panes.push({ pane: `p${i + 7}`, tab: "A", terminal: `t${i + 7}` });
    roomIs(v, cx, "p3", seen);
    // At a px before it closes, so Herdr gives the Chat none of its weight.
    expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 200 }, { id: "p2", px: chatW + 2 }]);
    expect(log.filter(([, k]) => k === "pane.close" || k === "pane.focus").map((x) => [x[1], x[2].pane])).toEqual([["pane.close", "p3"], ["pane.focus", "p2"]]);
    expect([v.traj, v.trajOpen, v.splitAsk, v.trajChatBack ?? null]).toEqual([true, false, null, null]);
    // That px is the Chat's own (sizeTo): once it applies and holds still, a weight that keeps it.
    expect(v.weighAfter?.px).toBe(chatW + 2);
    state.panes = state.panes.filter((p) => p.pane !== "p3");
    v.paneW = chatW;
    v.sizeAt = Date.now() - 1000;
    H.log = [];
    v.poll(cx);
    expect(resizes()).toEqual([{ id: "p2", weight: 1 }]);
  }
});

test("the Trajectory split whose pane never reports its width goes ahead at the width asked for", async () => {
  const { v, cx } = await trajSplit();
  const real = Date.now;
  const t0 = real();
  try {
    Date.now = () => t0 + 1000;
    v.settleSplit(cx);
    expect(resizes()).toEqual([{ id: "p3", weight: 1000 }]);
    Date.now = () => t0 + 2000;
    v.settleSplit(cx);
  } finally { Date.now = real; }
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }]);
  expect(v.splitAsk).toBeNull();
});

test("the Trajectory closed while its room is measured: the Chat is neither narrowed nor given back, and the gone pane is not resized", async () => {
  // Measured: a width seen that would narrow the Chat (as above, 433 px past it).
  let { v, cx } = await trajSplit();
  state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 433 };
  closeTraj(v, cx);
  roomIs(v, cx, "p3", 433);
  expect(resizes()).toEqual([]);
  expect(v.splitAsk).toBeNull();
  expect(v.trajChatBack ?? null).toBeNull();
  // Not measured: the fallback would ask for the width it wanted.
  ({ v, cx } = await trajSplit());
  closeTraj(v, cx);
  const real = Date.now;
  try {
    Date.now = () => real() + 2000;
    v.settleSplit(cx);
    v.poll(cx);
  } finally { Date.now = real; }
  expect(resizes()).toEqual([]);
  expect(v.splitAsk).toBeNull();
});

test("no width the split passes through is kept as the owner's Trajectory width, however slow the split; the owner's own width after it is", async () => {
  const real = Date.now;
  const t0 = real();
  const at = (ms, fn) => { Date.now = () => t0 + ms; try { fn(); } finally { Date.now = real; } };
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 702;
  v.paneW = 702;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.shared["threads.trajWidth"] = { px: 600 };
  H.log = [];
  at(0, () => v.key(keyEv("y"), cx));
  // The new pane, drawing on its own before the Chat sees it.
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const w = new Threads();
  const cx2 = makeCx();
  w.init(state.props, cx2);
  await settle(w);
  state.props = props;
  w.myPane = "p3";
  w.firstSizeAt = undefined;
  const measure = (ms, px) => at(ms, () => { w.paneW = px; w.shareWidth(); });
  const kept = () => state.shared["threads.trajWidth"].px;
  measure(1000, 216);
  // Past its own first 1.5 s, the 5 s from y still holds.
  measure(3000, 230);
  expect(kept()).toBe(600);
  // The Chat sees it late, and the probe starts: its room is measured past the 5 s.
  at(3900, () => v.settleSplit(cx));
  // The Chat's own px before the split (pinPx), then the probe.
  expect(resizes()).toEqual([{ id: "p2", px: 704 }, { id: "p3", weight: 1000 }]);
  measure(5100, 433);
  expect(kept()).toBe(600);
  // The Chat's next look comes late too; the fitted width is measured after it.
  at(6800, () => v.settleSplit(cx));
  expect(resizes()).toEqual([{ id: "p2", px: 704 }, { id: "p3", weight: 1000 }, { id: "p3", px: 464 }, { id: "p2", px: 475 }]);
  measure(7000, 462);
  expect(kept()).toBe(600);
  // The owner's drag, once the split is done, is kept.
  measure(9000, 520);
  expect(state.shared["threads.trajWidth"]).toEqual({ px: 522 });
  // A quick split: its later holds never cut the 5 s from y short.
  state.panes = state.panes.filter((p) => p.pane !== "p3");
  v.poll(cx);
  at(10000, () => v.key(keyEv("y"), cx));
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  w.firstSizeAt = undefined;
  measure(10100, 216);
  at(10100, () => v.settleSplit(cx));
  measure(10700, 433);
  at(10800, () => v.settleSplit(cx));
  at(11000, () => v.settleSplit(cx));
  expect(v.splitAsk).toBeNull();
  measure(13000, 462);
  expect(kept()).toBe(522);
});

test("the Trajectory split reads the room only once the new pane's width holds still", async () => {
  const { v, cx } = await trajSplit();
  const real = Date.now;
  const t0 = real();
  v.splitAsk.probeAt = t0;
  try {
    // The width it was split at comes first and holds still a while: too soon to be the room.
    state.shared["threads.width"] = { ...state.shared["threads.width"], p3: 216 };
    Date.now = () => t0;
    v.settleSplit(cx);
    Date.now = () => t0 + 250;
    v.settleSplit(cx);
    expect(resizes()).toEqual([{ id: "p3", weight: 1000 }]);
    // Then the room, read once it has held still.
    state.shared["threads.width"].p3 = 433;
    Date.now = () => t0 + 450;
    v.settleSplit(cx);
    expect(resizes()).toEqual([{ id: "p3", weight: 1000 }]);
    Date.now = () => t0 + 700;
    v.settleSplit(cx);
  } finally { Date.now = real; }
  expect(resizes()).toEqual([{ id: "p3", weight: 1000 }, { id: "p3", px: 464 }, { id: "p2", px: 475 }]);
  // While it waited, the Chat looked again on a timer.
  expect(cx.timers.some((x) => x.ms === 50)).toBe(true);
});

test("until the first build is done, m and Shift m do nothing, as f does; after it they move", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.ledgerMemo = null;
  v.ledgerJob = null;
  v.turnLedger = new WeakMap();
  v.buildMax = () => -1;
  v.render(cx);
  expect(v.ledger().partial).toBe(true);
  // The newest turn's own message is a row of the first slice, so m could find one.
  expect(v.ledgerRows().some((r) => r.lk === "you")).toBe(true);
  const sel = v.tsel;
  expect(v.ledgerAction("luser", cx)).toBe(false);
  expect(v.ledgerAction("luserBack", cx)).toBe(false);
  v.key(keyEv("m"), cx);
  v.key(keyEv("m", { modifiers: { shift: true, control: false, alt: false, platform: false, function: false } }), cx);
  expect(v.tsel).toBe(sel);
  for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); }
  expect(v.ledger().partial).toBe(false);
  expect(v.ledgerAction("luserBack", cx)).toBe(true);
  expect(v.tsel).not.toBe(sel);
});

// A split opened while its session is still read: the first build runs over the turns read so
// far and is whole, but its counts are of part of the session. They wait for the read too.
test("a Trajectory split on a session that arrives in chunks: no counts and no f, m, Home or End until the read and the build are both done", async () => {
  // After the first chunk is in, the read waits (gate) until the test lets it go on.
  let gate = null;
  let open;
  // 8 MB over 16 turns: the read takes it in several 2 MB chunks.
  const { v, cx } = await paneWith(fixture("--extra", "8", "--pad-mb", "8"), (cx) => {
    state.props = { ...state.props, view: "trajectory" };
    cx.sleepHook = () => {
      const s = v.current();
      if (s && !s.loaded && s.turns.length && !open) gate ??= new Promise((r) => { open = r; });
      return gate ?? new Promise((r) => setTimeout(r, 0));
    };
  }, 0);
  await until(() => gate && v.current()?.turns.length > 0, "the first chunk");
  expect(v.trajPane).toBe(true);
  expect(v.current().loaded).toBeFalsy();
  const part = v.current().turns.length;
  v.width = 960;
  v.paneW = 960;
  const ids = (c) => c.filter((e) => e[0] === "id").map((e) => e[1]);
  const filterTexts = (c) => {
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-filters");
    const end = c.findIndex((e, j) => j > at && e[0] === "id" && !String(e[1]).startsWith("th-filter"));
    return c.slice(at, end).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  };
  const build = () => { for (let n = 0; v.ledgerJob && n < 400; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); } };
  // A failed call among the turns read so far, so the heading has one to count.
  const tr = v.current().turns.find((t) => t.steps.some((st) => st.k === "group"));
  tr.steps.find((st) => st.k === "group").info[0].f = true;
  tr.v = (tr.v ?? 0) + 1;
  v.ledgerMemo = null;
  v.ledgerJob = null;
  build();
  // The build over what is read is done, and it is whole: only the read holds the counts.
  let L = v.ledger();
  expect(L.partial).toBe(false);
  expect(L.totals.failed).toBeGreaterThan(0);
  expect(L.totals.tools).toBeGreaterThan(0);
  let c = frame(v, cx);
  expect(ids(c)).not.toContain("th-traj-fails");
  expect(filterTexts(c)).toEqual(["Input", "Model", "Tools", "Failed only", "User only"]);
  // The bottom line is not drawn until the session is read (statusShown).
  expect(ids(c).filter((x) => String(x).startsWith("th-status"))).toEqual([]);
  const sel = v.tsel;
  for (const name of ["lfail", "lfailBack", "luser", "luserBack", "lfirst", "llast"]) {
    expect(v.ledgerAction(name, cx)).toBe(false);
    expect(v.tsel).toBe(sel);
  }
  // The rest of the session comes; then the build over all of it; then the counts.
  open();
  await until(() => v.current().loaded && !v.reading, "the whole session", 2000);
  const read = v.current().turns.length;
  expect(read).toBeGreaterThan(part);
  build();
  L = v.ledger();
  expect(L.partial).toBe(false);
  expect(L.totals.heads.length).toBe(read);
  c = frame(v, cx);
  expect(ids(c)).toContain("th-traj-fails");
  expect(filterTexts(c)).toEqual(["Input", String(L.totals.input), "Model", String(L.totals.model), "Tools", String(L.totals.tools), "Failed only", String(L.totals.failed), "User only", String(L.totals.user)]);
  expect(ids(c)).toContain("th-status-turns");
  expect(v.ledgerAction("lfirst", cx)).toBe(true);
  expect(v.tsel).not.toBe(sel);
  expect(v.ledgerAction("lfail", cx)).toBe(true);
  // Another session picked: while it is found, the build over no sessions is whole too, and
  // its zeros are not shown either.
  v.sessions = [];
  v.res = { kind: "resolving" };
  build();
  expect(v.ledger().partial).toBe(false);
  expect(filterTexts(frame(v, cx))).toEqual(["Input", "Model", "Tools", "Failed only", "User only"]);
}, 30000);

// A clear, a restart or a resume during the first read of a long session: the new session is
// found and read, and the earlier one is never read to its end.
test("an earlier session left unread holds nothing: once the current one is read and built, f, m, Home and End work, and no figure without the turns it lacks shows", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  v.width = 960;
  v.paneW = 960;
  v.enterTraj();
  const cur = v.current();
  expect(cur.loaded).toBe(true);
  // A failed call, so f has one to go to and the heading one to count.
  const tr = cur.turns.find((t) => t.steps.some((st) => st.k === "group"));
  tr.steps.find((st) => st.k === "group").info[0].f = true;
  tr.v = (tr.v ?? 0) + 1;
  // The earlier session: its first three turns read, the third with no end read yet.
  const turns = cur.turns.slice(0, 3).map((t) => ({ ...t }));
  turns[2].done = false;
  v.sessions = [{ ...cur, turns, loaded: false }, cur];
  v.res = { ...v.res, kind: "found" };
  const build = () => { for (let n = 0; n < 400; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); if (!v.ledgerJob) return; } };
  build();
  const L = v.ledger();
  expect(L.partial).toBe(false);
  const c = frame(v, cx);
  const ids = c.filter((e) => e[0] === "id").map((e) => e[1]);
  expect(ids).toContain("th-traj-fails");
  expect(ids.filter((x) => String(x).startsWith("th-status-"))).toEqual([]);
  expect(v.failCount(L, [], -1)).toBe("failed");
  expect(L.totals.failed).toBeGreaterThan(0);
  for (const name of ["lfirst", "llast", "lfail", "lfailBack", "luser", "luserBack"]) {
    v.tsel = L.rows.find((r) => r.kind === "trh" && r.key.startsWith("1:")).key;
    expect(v.ledgerAction(name, cx)).toBe(true);
  }
  // The earlier session's last turn read stays as it was read: it claims no result.
  expect(L.rows.find((r) => r.key === `0:${turns[2].n}`)).toMatchObject({ kind: "trh", reading: true, stale: false });
  expect(L.rows.some((r) => String(r.key).startsWith(`tr:0:${turns[2].n}:`) && r.lk === "noresult")).toBe(false);
  // No session found at all: nothing is being read, so nothing holds the keys either.
  v.sessions = [];
  v.res = { kind: "none" };
  build();
  expect(v.ledger().partial).toBe(false);
  expect(v.ledgerAction("luserBack", cx)).toBe(true);
});

test("a Trajectory split while the session is still read: the last turn read so far claims no 'no result' and no last activity", async () => {
  let gate = null;
  let open;
  // About 2.4 MB of bookkeeping lines right after the first call of the second turn, before
  // its result: the first 2 MB chunk ends inside that turn.
  const file = fixture("--extra", "8");
  const lines = readFileSync(file, "utf8").split("\n");
  const second = lines.findIndex((l, i) => l.includes('"promptSource":"typed"') && lines.slice(0, i).some((x) => x.includes('"promptSource":"typed"')));
  const at = lines.findIndex((l, i) => i > second && l.includes('"tool_use"'));
  const blob = (i) => JSON.stringify({ type: "api-request-blob", sessionId: "00000000-0000-4000-8000-000000000009", blob: { messages: [{ role: "assistant", content: [{ type: "text", text: `${i}`.padEnd(400000, "x") }] }] } });
  lines.splice(at + 1, 0, ...Array.from({ length: 6 }, (_, i) => blob(i)));
  writeFileSync(file, lines.join("\n"));
  const { v, cx } = await paneWith(file, (cx) => {
    state.props = { ...state.props, view: "trajectory" };
    cx.sleepHook = () => {
      const s = v.current();
      if (s && !s.loaded && s.turns.length && !open) gate ??= new Promise((r) => { open = r; });
      return gate ?? new Promise((r) => setTimeout(r, 0));
    };
  }, 0);
  await until(() => gate && v.current()?.turns.length > 0, "the first chunk");
  expect(v.trajPane).toBe(true);
  expect(v.current().loaded).toBeFalsy();
  v.width = 960;
  v.paneW = 960;
  const build = () => { for (let n = 0; v.ledgerJob && n < 400; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); v.render(cx); } };
  build();
  const s = v.current();
  const last = s.turns[s.turns.length - 1];
  // The turn the read stopped in: its end is in the part not read yet.
  expect(last.done).toBeFalsy();
  const key = `0:${last.n}`;
  const rowsOf = () => v.ledger().rows.filter((r) => r.key === key || String(r.key).startsWith(`tr:${key}:`));
  let rows = rowsOf();
  const head = rows[0];
  expect(head.kind).toBe("trh");
  expect(head.stale).toBe(false);
  expect(head.lastAt).toBe(null);
  expect(rows.some((r) => r.lk === "noresult" || r.noResult || r.lastAt != null)).toBe(false);
  // The heading: no time it took, and no result claimed.
  expect(head.reading).toBe(true);
  const hf = Object.fromEntries(detailOf(head).fields);
  expect(hf.Took).toBe("");
  expect(hf.Result).toBeUndefined();
  // Its calls with no result yet: blank fields, not "not recorded".
  // Selected, with its detail open: the drawn pane says none of it.
  v.tsel = key;
  v.tdetail = true;
  const texts = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  let words = texts(frame(v, cx));
  expect(words).toContain(`Turn ${last.n}`);
  expect(words.some((x) => /no result/i.test(x))).toBe(false);
  expect(words).not.toContain("Last activity");
  expect(words).not.toContain("not recorded");
  // Only the last turn read so far is held: an earlier one with no end still says so.
  const first = s.turns[0];
  first.done = false;
  first.v = (first.v ?? 0) + 1;
  s.version++;
  const full = () => { for (let n = 0; n < 400; n++) { const L = v.ledger(); if (!v.ledgerJob) return L; } return null; };
  expect(full().rows.find((r) => r.key === `0:${first.n}`)).toMatchObject({ stale: true, reading: false });
  first.done = true;
  first.v++;
  s.version++;
  // Once the session is read, the same turn has its outcome.
  open();
  await until(() => v.current().loaded && !v.reading, "the whole session", 2000);
  build();
  rows = rowsOf();
  expect(rows[0].reading).toBe(false);
  words = texts(frame(v, cx));
  expect(words).toContain("Took");
  // A read whose last turn has no end when the read finishes: once the session is read (with
  // nothing else changed), that turn is no longer held blank, and says it has no result.
  const tail = s.turns[s.turns.length - 1];
  const tailHead = () => full().rows.find((r) => r.key === `0:${tail.n}`);
  s.loaded = false;
  tail.done = false;
  tail.v = (tail.v ?? 0) + 1;
  s.version++;
  expect(tailHead()).toMatchObject({ reading: true, stale: false });
  s.loaded = true;
  expect(tailHead()).toMatchObject({ reading: false, stale: true });
}, 30000);

// A long made-up session whose prompts and replies wrap to more lines at 70 characters than
// at 90, so a column step changes every row's height.
async function wrapSession(n) {
  const words = "the cart total rounds per line so the order is off by a cent when a coupon applies to a split shipment".split(" ");
  const say = (i, k) => Array.from({ length: k }, (_, j) => words[(i * 7 + j * 3) % words.length]).join(" ");
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1, 8, 0) + i * 60000).toISOString();
    ev.push({ k: "p", o: "human", t: `Prompt ${i}: ${say(i, 18 + (i % 5) * 6)}.`, ts }, { k: "t", t: `Reply ${i}: ${say(i + 3, 30 + (i % 7) * 8)}.` }, { k: "d", ts });
  }
  return scripted(ev);
}
// Each row on screen in a frame of simList, with its top in px from the view's (its end, for a
// row cut by the top edge: it can grow up out of view).
function onScreen(f, height = 600) {
  const out = [];
  let y = -f.off;
  f.keys.forEach((k, i) => {
    const end = y + f.sizes[i];
    if (end > 0 && y < height) out.push([k, Math.round(y < 0 ? end : y)]);
    y = end;
  });
  return out;
}
// The frames after a held place was let go, each as what is on screen, with the last held one first.
const afterHeld = (frames) => frames.slice(frames.findLastIndex((f) => f.held)).map((f) => onScreen(f));

// Crosses a column step mid-chat and back, and checks the place held through each:
// - the row at the top edge is the same in every frame, but for the one frame that lands
//   the place again (its lift), which shows it at most lift px off;
// - while held, nothing above the anchor moves: the px into the row stay as they were;
// - once let go, the rows above have their measured heights, and the anchor sits at the
//   share it had.
function crossStep(v, cx, sim, from, to) {
  const whys = [];
  const go = v.letGo;
  v.letGo = function (why, c) { whys.push(why); return go.call(this, why, c); };
  try {
    for (const w of [to, from]) {
      const before = sim.last();
      const was = new Map(before.keys.map((k, i) => [k, before.sizes[i]]));
      const chars = v.chars();
      stillAt(v, w);
      const frames = settleList(v, cx, sim);
      expect(v.chars()).not.toBe(chars);
      const odd = frames.filter((f) => f.key !== before.key);
      expect(odd.length).toBeLessThanOrEqual(1);
      for (const f of odd) expect(f.lift).not.toBe(0);
      // Held: the same px into the row in every frame, the first taking the share of its new height.
      const held = frames.filter((f) => f.held);
      expect(held.length).toBeGreaterThan(0);
      expect(new Set(held.map((f) => Math.round(f.into))).size).toBe(1);
      expect(Math.abs(held[0].share - before.share)).toBeLessThan(0.02);
      // The rows above keep the heights the list had for them, but for the few nearest the
      // place that take the px it lacks or has over.
      for (const f of held) {
        const a = f.keys.indexOf(before.key);
        const moved = f.keys.slice(0, a).filter((k, i) => was.has(k) && f.sizes[i] !== was.get(k));
        expect(moved.length).toBeLessThan(Math.max(3, a / 10));
      }
      const after = sim.last();
      expect(after.key).toBe(before.key);
      expect(Math.abs(after.share - before.share)).toBeLessThan(0.15);
      // Row 0, far above, can hold blank px for what the rows above came to less (main.js stayPad).
      expect(after.sizes).toEqual(v.sizesMemo.map((h, i) => Math.ceil(h) + (i === 0 ? v.stayPad ?? 0 : 0)));
      // The place let go moves nothing on screen.
      const [kept, ...then] = afterHeld(frames);
      for (const f of then) expect(f).toEqual(kept);
      // The pane's offset is the list's.
      expect(Math.abs(v.listOff - sim.off)).toBeLessThan(1);
    }
  } finally { v.letGo = go; }
  return whys;
}

test("a column step crossed mid-chat keeps the row at the top edge at the same share of its height, both ways: still while the probe measures, put back in one frame once it is done", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    expect(v.chars()).toBe(70);
    // Up to the middle by the wheel, to part way into a row.
    sim.wheel(sim.off / 2);
    sim.wheel(37);
    probeFrame(v, cx);
    expect(v.follow).toBe(false);
    expect(sim.last().into).toBeGreaterThan(0);
    // Each probe measure that comes in while the place is held moves nothing above it.
    const hold = v.holdPlace;
    const seen = [];
    v.holdPlace = function (rows, slots) { hold.call(this, rows, slots); seen.push(slots.slice(0, this.anchor?.a ?? 0).reduce((x, y) => x + y, 0)); };
    const whys = crossStep(v, cx, sim, 650, 750);
    v.holdPlace = hold;
    expect(new Set(seen).size).toBeLessThanOrEqual(2);
    expect(seen.length).toBeGreaterThan(4);
    // Let go once the probe had measured the rows above, before the 2 s.
    expect(whys).toEqual(["settled", "settled"]);
  } finally { H.listWindow = null; }
});

test("the release frame: narrowing, every frame from the swap on shows the top row at the same px; widening, one frame at most off, by its lift", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 750);
    sim.wheel(sim.off / 2);
    sim.wheel(37);
    probeFrame(v, cx);
    for (const w of [650, 750]) {
      const before = sim.last();
      stillAt(v, w);
      const frames = settleList(v, cx, sim);
      const from = frames.findIndex((f) => f.held);
      expect(from).toBeGreaterThanOrEqual(0);
      const after = frames.slice(from);
      const into = after[0].into;
      const off = after.filter((f) => f.key !== before.key || Math.abs(f.into - into) > 1);
      if (w === 650) expect(off).toEqual([]);
      else {
        expect(off.length).toBeLessThanOrEqual(1);
        for (const f of off) expect(f.lift).not.toBe(0);
      }
    }
  } finally { H.listWindow = null; }
});

test("while a place is held the probe measures the rows above it and only a few below, so it is let go sooner; the rest below come after", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off * 0.4);
    probeFrame(v, cx);
    stillAt(v, 750);
    settleRows(v, cx);
    const A = v.anchor;
    expect(Boolean(A) && !A.end).toBe(true);
    const rows = v.rows();
    const a = rows.findIndex((r) => r.key === A.key);
    expect(rows.length - a).toBeGreaterThan(100);
    // Each part the probe asks for, by its row's index, until the place is let go.
    const at = new Map(rows.map((r, i) => [r.key, i]));
    let below = 0;
    while (v.anchor) {
      const wanted = [];
      v.probeDue = function () { const due = Threads.prototype.probeDue.call(this); wanted.push(...due); return due; };
      try { draw(v, cx); } finally { delete v.probeDue; }
      cx.flush(120, 3);
      dropTimers(v, cx);
      for (const [p2, sig] of wanted) {
        const tk = p2.key.match(/\d+:\d+/)?.[0];
        const i = tk ? at.get(tk) : null;
        if (i != null && i > a + 60) below++;
        v.probed(p2.key, sig, { width: 300, height: fakeH(p2) * v.zoom() }, cx);
      }
    }
    expect(below).toBe(0);
    // Once let go the probe goes on below.
    expect(v.probeLeft).toBe(1);
  } finally { H.listWindow = null; }
});

test("a held place ends with parts that never report and over 4,000 tries kept: the tries are not cleared while it is held, and are after", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off * 0.5);
    probeFrame(v, cx);
    // Tries from other layouts, past the 4,000 at which they are cleared.
    for (let i = 0; i < 4001; i++) v.probeTries.set(`old${i}|x`, 3);
    stillAt(v, 750);
    settleRows(v, cx);
    expect(Boolean(v.anchor) && !v.anchor.end).toBe(true);
    // Frames in which no part reports its size: each is tried 3 times, then passed.
    let frames = 0;
    let least = Infinity;
    for (; frames < 300 && v.anchor; frames++) {
      draw(v, cx);
      cx.flush(120, 3);
      dropTimers(v, cx);
      if (v.anchor) least = Math.min(least, v.probeTries.size);
    }
    expect(v.anchor).toBe(null);
    expect(frames).toBeLessThan(300);
    expect(least).toBeGreaterThan(4000);
    // Let go, the next walk clears them.
    for (let k = 0; k < 5; k++) { draw(v, cx); cx.flush(120, 3); dropTimers(v, cx); }
    expect(v.probeTries.size).toBeLessThan(4000);
  } finally { H.listWindow = null; }
});

test("a column step crossed at the top of the chat keeps the start at the top, both ways", async () => {
  const { v, cx } = await wrapSession(300);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(1e9);
    probeFrame(v, cx);
    expect(sim.off).toBe(0);
    const top = sim.last().key;
    for (const w of [750, 650]) {
      stillAt(v, w);
      for (const f of settleList(v, cx, sim)) expect([f.key, f.off]).toEqual([top, 0]);
    }
  } finally { H.listWindow = null; }
});

test("an end held through a re-wrap asks for the end once more as it is let go, when following and the reader did not scroll it away", async () => {
  const { v, cx } = await wrapSession(40);
  let toEnd = 0;
  v.scroll = { scroll_to_bottom() { toEnd++; }, scroll_to_item() {} };
  for (const [why, follow, asks] of [["settled", true, 1], ["jump", true, 1], ["scroll", true, 0], ["settled", false, 0]]) {
    toEnd = 0;
    v.follow = follow;
    v.anchor = { end: true, wheels: v.wheelN ?? 0 };
    v.letGo(why, cx);
    expect([why, follow, toEnd, v.anchor]).toEqual([why, follow, asks, null]);
  }
});

test("a reader at the end stays at the end through a column step, both ways: the end on screen in every frame while the rows come in and the probe measures them", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    for (const w of [750, 650]) {
      stillAt(v, w);
      const frames = settleList(v, cx, sim);
      expect(frames.length).toBeGreaterThan(1);
      expect(frames.filter((f) => !f.end)).toEqual([]);
      expect(v.follow).toBe(true);
      // The pane knows where the list is: at its end.
      expect(Math.abs(v.listOff - sim.off)).toBeLessThan(1);
    }
  } finally { H.listWindow = null; }
});

test("the place is kept across a column step with the Trajectory open beside the Chat, and with the Pinned column open", async () => {
  for (const open of ["trajectory", "pinned"]) {
    const { v, cx } = await wrapSession(300);
    v.debug = false;
    v.listH = 600;
    const sim = simList(v);
    try {
      state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
      if (open === "trajectory") {
        state.shared["threads.trajWidth"] = { px: 600 };
        v.width = 702;
        v.paneW = 702;
        v.key(keyEv("y"), cx);
        state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
        v.settleSplit(cx);
        expect(Boolean(v.trajPaneOpen())).toBe(true);
      } else {
        v.openPinned(cx);
        state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
        state.shared["threads.pinnedByTerminal"] = { t4: { pane: "p3" } };
        expect(Boolean(v.pinnedPaneOpen())).toBe(true);
      }
      openAt(v, cx, sim, 650);
      sim.wheel(sim.off / 2);
      sim.wheel(23);
      probeFrame(v, cx);
      crossStep(v, cx, sim, 650, 750);
    } finally { H.listWindow = null; }
  }
});

test("while the probe still measures, the place holds as long as that takes, past 2 s and 10 s: a scroll lets it go at once, in the same millisecond too", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  const real = Date.now;
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off / 2);
    probeFrame(v, cx);
    const whys = [];
    const go = v.letGo;
    v.letGo = function (why, c) { whys.push(why); return go.call(this, why, c); };
    // The probe still has rows above the place to measure in every frame.
    v.probeDue = function () { this.probeFor = this.anchor ?? null; this.probeLeft = 1; this.probeAbove = false; return []; };
    // The clock stopped: the place is taken, held and the wheel comes in the same millisecond.
    const t0 = real();
    Date.now = () => t0;
    stillAt(v, 750);
    settleRows(v, cx);
    expect(v.anchor?.key).toBe(sim.last().key);
    const key0 = sim.last().key;
    for (const s of [1.9, 2.1, 10.5, 60]) {
      Date.now = () => t0 + s * 1000;
      draw(v, cx);
      expect(Boolean(v.anchor)).toBe(true);
      expect(sim.last().key).toBe(key0);
    }
    expect(whys).toEqual([]);
    // A wheel while held lets it go in the next frame, at the place the wheel took it to.
    Date.now = () => t0 + 60000;
    sim.wheel(40);
    const key = sim.last().key;
    draw(v, cx);
    expect(whys).toEqual(["scroll"]);
    expect(v.anchor).toBe(null);
    draw(v, cx);
    expect(sim.last().key).toBe(key);
    // A reader at the end is kept at the end past 10 s, the end asked in every frame.
    Date.now = real;
    delete v.probeDue;
    v.letGo = go;
    v.jumpLatest();
    settleList(v, cx, sim);
    expect(sim.last().end).toBe(true);
    v.probeDue = function () { this.probeFor = this.anchor ?? null; this.probeLeft = 1; this.probeAbove = false; return []; };
    const t1 = real();
    Date.now = () => t1;
    stillAt(v, 650);
    settleRows(v, cx);
    expect(v.anchor?.end).toBe(true);
    for (const s of [2.1, 10.5, 30]) {
      Date.now = () => t1 + s * 1000;
      const asks = sim.asks;
      draw(v, cx);
      expect(sim.asks).toBeGreaterThan(asks);
      expect(v.anchor?.end).toBe(true);
      expect(sim.last().end).toBe(true);
    }
  } finally { Date.now = real; delete v.probeDue; H.listWindow = null; }
});

test("a jump while a place is held lets it go and goes where it goes: End, a jump key, a rail click", async () => {
  for (const jump of ["end", "home", "rail"]) {
    const { v, cx } = await wrapSession(400);
    v.debug = false;
    v.listH = 600;
    const sim = simList(v);
    try {
      openAt(v, cx, sim, 650);
      sim.wheel(sim.off / 2);
      probeFrame(v, cx);
      const whys = [];
      const go = v.letGo;
      v.letGo = function (why, c) { whys.push(why); return go.call(this, why, c); };
      v.probeDue = function () { this.probeFor = this.anchor ?? null; this.probeLeft = 1; this.probeAbove = false; return []; };
      stillAt(v, 750);
      settleRows(v, cx);
      expect(Boolean(v.anchor)).toBe(true);
      const keys = v.turnKeys(v.rows());
      if (jump === "end") v.jumpLatest();
      else if (jump === "home") v.key(keyEv("home"), cx);
      else v.railJump(keys[3], cx);
      draw(v, cx);
      expect(whys).toEqual(["jump"]);
      expect(v.anchor).toBe(null);
      delete v.probeDue;
      v.letGo = go;
      settleList(v, cx, sim);
      if (jump === "end") expect(sim.last().end).toBe(true);
      else if (jump === "home") expect(sim.off).toBe(0);
      else {
        const f = sim.last();
        const pre = [0];
        for (const x of f.sizes) pre.push(pre[pre.length - 1] + x);
        const i = f.keys.indexOf(keys[3]);
        expect(i).toBeGreaterThanOrEqual(0);
        // The turn on screen, not the place held before.
        expect(pre[i] >= f.off - 1 && pre[i] < f.off + v.listH).toBe(true);
      }
    } finally { H.listWindow = null; }
  }
});

test("a held place whose row is gone (its reply parted anew) falls back to its turn's first row, at the top edge from its top", async () => {
  const { v, cx } = await wrapSession(400);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    sim.wheel(sim.off / 2);
    sim.wheel(37);
    probeFrame(v, cx);
    stillAt(v, 750);
    settleRows(v, cx);
    const A = v.anchor;
    expect(A?.turn).toBeTruthy();
    // The row's key is not among the new rows any more.
    A.key = `${A.key}:gone`;
    A.pre = null;
    v.fitKey = null;
    probeFrame(v, cx);
    // The hold goes on, on a row of the new rows, from its top.
    expect(v.anchor).toBe(A);
    expect(A.key.endsWith(":gone")).toBe(false);
    expect(v.rows().some((r) => r.key === A.key)).toBe(true);
    expect(A.share).toBe(0);
    const frames = settleList(v, cx, sim);
    expect(v.anchor).toBe(null);
    // Let go: the turn's first row at the top edge.
    expect(sim.last().key).toBe(A.key);
    expect(Math.abs(sim.last().into)).toBeLessThan(1);
    expect(frames.length).toBeGreaterThan(0);
  } finally { H.listWindow = null; }
});

test("a column step crossed mid-chat at zoom 0.9 keeps the row at the top edge at the same share, both ways: the wheel is taken in the list's px", async () => {
  H.herdrSettings = { font_family: "Mono", zoom: 0.9 };
  try {
    const { v, cx } = await wrapSession(400);
    v.debug = false;
    v.listH = 600;
    const sim = simList(v);
    try {
      openAt(v, cx, sim, 650);
      sim.wheel(sim.off / 2);
      sim.wheel(37);
      probeFrame(v, cx);
      expect(Math.abs(v.listOff - sim.off)).toBeLessThan(1);
      crossStep(v, cx, sim, 650, 750);
    } finally { H.listWindow = null; }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("the sessions starting over drop a held place: a pick, and a session read again from the top", async () => {
  for (const how of ["pick", "restart"]) {
    const { v, cx } = await wrapSession(400);
    v.debug = false;
    v.listH = 600;
    const sim = simList(v);
    try {
      openAt(v, cx, sim, 650);
      sim.wheel(sim.off / 2);
      probeFrame(v, cx);
      v.probeDue = function () { this.probeFor = this.anchor ?? null; this.probeLeft = 1; this.probeAbove = false; return []; };
      stillAt(v, 750);
      settleRows(v, cx);
      expect(Boolean(v.anchor)).toBe(true);
      v.anchorDue = true;
      if (how === "pick") v.pick({ path: v.current().file }, cx);
      else v.restart(v.current(), true);
      expect(v.anchor).toBe(null);
      expect(v.anchorDue).toBe(false);
      delete v.probeDue;
    } finally { H.listWindow = null; }
  }
});

test("a scroll the pane did not see: the rows drawn bound the offset it works out, and the row at the top edge is kept across a step", async () => {
  const { v, cx } = await wrapSession(300);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 650);
    // As a scrollbar drag: the list moves with no wheel event.
    sim.off = Math.round(sim.off / 3) + 11;
    probeFrame(v, cx);
    const f = sim.last();
    const i = f.keys.indexOf(f.key);
    const top = f.sizes.slice(0, i).reduce((x, y) => x + y, 0);
    expect(v.listOff).toBeGreaterThanOrEqual(top);
    expect(v.listOff).toBeLessThan(top + f.sizes[i]);
    stillAt(v, 750);
    const [held, ...then] = afterHeld(settleList(v, cx, sim));
    // The row is on screen still, near the top, and nothing moves as the place is let go.
    const y = sim.last().keys.slice(0, sim.last().keys.indexOf(f.key)).reduce((x, _, k) => x + sim.last().sizes[k], 0) - sim.last().off;
    expect(Math.abs(y)).toBeLessThan(30);
    for (const g of then) expect(g).toEqual(held);
  } finally { H.listWindow = null; }
});

test("inside a step nothing is held or moved: 720 to 800 px and back takes no place and asks no scroll", async () => {
  const { v, cx } = await wrapSession(300);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  try {
    openAt(v, cx, sim, 720);
    sim.wheel(sim.off / 2);
    probeFrame(v, cx);
    const before = sim.last();
    const asks = sim.asks;
    for (const w of [800, 720]) {
      stillAt(v, w);
      for (const f of settleList(v, cx, sim)) expect([f.key, f.off]).toEqual([before.key, before.off]);
      expect([v.anchor ?? null, v.anchorDue ?? false, sim.asks]).toEqual([null, false, asks]);
    }
  } finally { H.listWindow = null; }
});

// ---- the Trajectory's docks (TRD-24, part 1: a pane knows its dock) ----
// A Trajectory pane along the bottom of the tab (props().dock "bottom") sits in a split of its
// own under the Chat's row. Nothing opens one yet; these check that the row's code leaves it out.
const bottomMapped = () => {
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p5", dock: "bottom" } };
};
// The layout asks in order, a split's props less its transcript (each run has its own file).
const runAsks = () => log.filter(([k, n]) => k === "run" && (n === "layout.resize" || n === "pane.split"))
  .map(([, n, a]) => [n, a.props ? { ...a, props: { ...a.props, transcript: "f.jsonl" } } : a]);

test("TRD-24: with a Trajectory along the bottom, the Pinned column opens off the Chat, its pair lands on weights and steps with - and = exactly as with none, and the bottom pane is never asked", async () => {
  const runs = {};
  for (const bottom of [false, true]) {
    // A weighed Chat in a row where the terminal has 200 px to spare for its keep, not 400: the
    // column's opening (pinKeep) counts the terminal and nothing below the row.
    const t = await pairPanes(722, { bottom, weighed: true, total: 1462 });
    try {
      t.run(4000);
      t.v.key(keyEv("="), t.cx);
      t.run(2000);
      t.w.key(keyEv("-"), t.cxw);
      t.run(2000);
      const asks = runAsks();
      expect(asks.find(([n]) => n === "pane.split")[1]).toMatchObject({ pane: "p2", direction: "right", props: { view: "pinned" } });
      expect(asks.some(([, a]) => a.id === "p5" || a.pane === "p5")).toBe(false);
      runs[bottom] = { asks, widths: t.row.widths(), pair: state.shared["threads.pinPair"]?.t4 ?? null, row: state.shared["threads.row"]?.t4 ?? null };
    } finally { t.restore(); }
  }
  expect(runs[true].pair.k).toBeGreaterThan(0);
  expect(runs[true].asks.filter(([, a]) => a.weight != null).length).toBeGreaterThan(0);
  expect(runs[true]).toEqual(runs[false]);
});

test("TRD-24: the Pinned pair with no terminal beside it and a Trajectory along the bottom shares the row by its widths, one weight each", async () => {
  const t = await pairPanes();
  try {
    state.panes = state.panes.filter((p) => p.pane !== "p1");
    bottomMapped();
    H.log = [];
    t.w.pairBegin(t.w.me(), t.w.mainPane(), 722, 380, null, t.cxw);
    expect(resizes()).toEqual([{ id: "p2", weight: 722 }, { id: "p3", weight: 380 }]);
  } finally { t.restore(); }
});

test("TRD-24: with a Trajectory along the bottom the Chat makes no row of it, weighs itself as with none, takes the terminal as its one sibling, and its close sends the Chat nothing", async () => {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try {
    const { v, cx } = await weightPane({}, 700);
    bottomMapped();
    v.poll(cx);
    expect(v.trajRightOpen()).toBe(null);
    expect(v.trajPaneOpen().pane).toBe("p5");
    expect(v.rowPanes()).toBe(null);
    expect(v.rowSibling(v.me())).toBe("p1");
    // y goes to it, as to one on the right, and the Trajectory button says so.
    H.log = [];
    v.key(keyEv("y"), cx);
    expect(log).toEqual([["run", "pane.focus", { pane: "p5" }]]);
    expect(v.floatButtons()[1].slice(2, 5)).toEqual(["Go to the Inspector (y)", "trajectory", true]);
    // The Chat's own weight, as with nothing beside it.
    H.log = [];
    v.toWeight();
    expect(resized()).toEqual([{ id: "p2", weight: 1 }]);
    // Its probe goes on past the next poll: a bottom pane does not stop it.
    v.poll(cx);
    expect(v.weighing).not.toBe(null);
    v.weighing = null;
    v.weightNow = 1;
    // The bottom pane closes: it took no width, so none comes back, and no weight follows.
    H.log = [];
    state.panes = state.panes.filter((p) => p.pane !== "p5");
    v.poll(cx);
    now += 1000;
    v.poll(cx);
    expect(resized()).toEqual([]);
    expect(state.shared["threads.row"]?.t4?.ids ?? null).toBe(null);
    // settings.json's trajectory object is read and shown in the report; nothing acts on it yet.
    v.applyExtras(JSON.stringify({ trajectory: { dock: "bottom", height: 412 } }));
    v.report();
    expect(state.shared["threads.debug"].t4.trajPrefs).toEqual({ dock: "bottom", height: 412 });
    expect(v.prefsNotes).toEqual([]);
  } finally { Date.now = real; }
});

test("TRD-24: a Trajectory pane opened along the bottom says so in its map entry and its report; - and = pass on there, its key sheet leaves them out, and its width is kept as no owner's", async () => {
  const { v } = await pane(fixture("--extra", "3"));
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  const props = state.props;
  state.props = { ...props, view: "trajectory", dock: "bottom" };
  const b = new Threads();
  const cb = makeCx();
  b.init(state.props, cb);
  await settle(b);
  state.props = props;
  expect([b.trajPane, b.traj, b.trajDock]).toEqual([true, true, "bottom"]);
  b.poll(cb);
  cb.flush(0);
  expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p5", dock: "bottom" } });
  expect(v.trajBottomId()).toBe("p5");
  b.width = 1400;
  b.paneW = 1400;
  b.report();
  expect(state.shared["threads.debug"]["t4:trajectory"].traj).toMatchObject({ pane: true, dock: "bottom" });
  // - and = do nothing here and pass on to Herdr.
  H.log = [];
  let stopped = 0;
  cb.stop_propagation = () => { stopped++; };
  b.key(keyEv("="), cb);
  b.key(keyEv("-"), cb);
  b.command("wider", cb);
  expect([resizes(), stopped]).toEqual([[], 0]);
  // The key sheet has no - and = line; a right pane's has.
  b.keysOpen = true;
  expect(wordsOf(frame(b, cb))).not.toContain("Make the Inspector pane narrower or wider");
  b.trajDock = "right";
  expect(wordsOf(frame(b, cb))).toContain("Make the Inspector pane narrower or wider");
  b.trajDock = "bottom";
  b.keysOpen = false;
  // Its width, long settled, is shared for its neighbours but never kept as the right dock's.
  b.firstSizeAt = Date.now() - 5000;
  b.shareWidth();
  expect(state.shared["threads.width"].p5).toBe(1400);
  expect(state.shared["threads.trajWidth"]?.px ?? null).toBe(null);
  b.trajDock = "right";
  b.shareWidth();
  expect(state.shared["threads.trajWidth"]).toEqual({ px: 1402 });
});

test("TRD-24: a Trajectory settings note stays when a link or sender rule changes, and the report keeps it", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  const note = 'trajectory.dock "top" is not "right" or "bottom"; using "right"';
  v.applyExtras(JSON.stringify({ trajectory: { dock: "top", height: 120 } }));
  const both = [note, "trajectory.height 120 is under 270 px; using 270"];
  expect(v.prefsNotes).toEqual(both);
  // A link rule list and a sender rule list applied from the card rebuild the notes.
  v.useRules("links", [{ name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://example.com/$1" }], cx);
  expect(v.prefsNotes).toEqual(both);
  v.useRules("senders", [], cx);
  expect(v.prefsNotes).toEqual(both);
  v.report();
  expect(state.shared["threads.debug"].t4.settingsNotes).toEqual(both);
  // Fixed in the file: gone.
  v.applyExtras(JSON.stringify({ trajectory: { dock: "bottom" } }));
  v.useRules("links", [], cx);
  expect(v.prefsNotes).toEqual([]);
});

test("TRD-24: a bottom Trajectory pane's dock holds in its map entry whichever writes first, the pane finding itself or the Chat settling its split", async () => {
  delete recordFiles[PINS];
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 700;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  const props = state.props;
  // The Chat splits; the new pane comes up with a bottom dock in its props (part 3's split).
  const open = () => {
    delete state.shared["threads.trajByTerminal"];
    state.panes = state.panes.filter((p) => p.pane !== "p5");
    v.splitAsk = null;
    v.key(keyEv("y"), cx);
    expect(v.splitAsk?.map).toBe("threads.trajByTerminal");
    state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
    state.props = { ...props, view: "trajectory", dock: "bottom" };
    const b = new Threads();
    const cb = makeCx();
    b.init(state.props, cb);
    state.props = props;
    return { b, cb };
  };
  const bottom = { t4: { pane: "p5", dock: "bottom" } };
  // The Chat first: its entry names the pane with no dock, and the pane's first look adds it.
  {
    const { b, cb } = open();
    await settle(b);
    v.settleSplit(cx);
    expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p5" } });
    b.poll(cb);
    cb.flush(0);
    expect(state.shared["threads.trajByTerminal"]).toEqual(bottom);
    expect(v.trajBottomId()).toBe("p5");
  }
  // The pane first: the Chat's write after its split keeps the dock the pane gave.
  {
    const { b, cb } = open();
    await settle(b);
    b.poll(cb);
    cb.flush(0);
    expect(state.shared["threads.trajByTerminal"]).toEqual(bottom);
    v.settleSplit(cx);
    expect(state.shared["threads.trajByTerminal"]).toEqual(bottom);
    b.poll(cb);
    cb.flush(0);
    expect(state.shared["threads.trajByTerminal"]).toEqual(bottom);
    expect(v.trajBottomId()).toBe("p5");
  }
  // An entry for another pane, still open, is not this pane's: the Chat's write replaces it whole.
  open();
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p1", dock: "bottom" } };
  v.settleSplit(cx);
  expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p5" } });
});

test("TRD-24: a right Trajectory pane finding itself under a stale bottom entry for its own id writes its entry whole, with no dock", async () => {
  const { v } = await pane(fixture("--extra", "3"));
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  state.shared["threads.trajByTerminal"] = { t4: { pane: "p5", dock: "bottom" } };
  const props = state.props;
  state.props = { ...props, view: "trajectory" };
  const b = new Threads();
  const cb = makeCx();
  b.init(state.props, cb);
  await settle(b);
  state.props = props;
  expect([b.trajPane, b.trajDock]).toEqual([true, "right"]);
  b.poll(cb);
  cb.flush(0);
  expect(state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p5" } });
  expect(v.trajBottomId()).toBe(null);
  expect(v.trajRightOpen()?.pane).toBe("p5");
});

// ---- the Trajectory's docks (TRD-24, part 2: the bottom dock's layout) ----
// A Trajectory pane along the bottom (props().dock "bottom"), w px wide and h tall.
async function bottomPane(w, h = 400, dock = "bottom") {
  await pane(fixture("--extra", "3"));
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  const props = state.props;
  state.props = { ...props, view: "trajectory", ...(dock === "bottom" ? { dock } : {}) };
  const b = new Threads();
  const cb = makeCx();
  b.init(state.props, cb);
  await settle(b);
  state.props = props;
  b.width = w;
  b.paneW = w;
  b.rootH = h;
  return { b, cb };
}
const detailCalls = (c) => afterId(c, "th-traj-detail") ?? [];

test("TRD-24: the bottom dock from 700 px: the detail open at the list's right, at least 360 px, taking what the list leaves past 1,100 px; the list's columns go by the list's width", async () => {
  for (const [w, detailW, listW, start, bar] of [[1700, 600, 1100, true, true], [1460, 360, 1100, true, true], [1100, 360, 740, true, true], [800, 360, 440, true, false], [700, 360, 340, false, false]]) {
    const { b, cb } = await bottomPane(w);
    const c = frame(b, cb);
    expect(hasId(c, "th-traj-detail")).toBe(true);
    const d = detailCalls(c);
    expect(d).toContainEqual(["w", detailW]);
    expect(d.some(([n]) => n === "border_l")).toBe(true);
    expect(d.some(([n]) => n === "border_t")).toBe(false);
    const rep = b.trajReport();
    expect(rep.layout).toEqual({ side: "right", detailW, listW });
    expect(rep.cols).toEqual({ start, bar, filters: true, detailRight: true });
    expect(rep.detail).not.toBe(null);
    // The rows draw the start column (40 px) and the bar (BAR_W, 64 px) as the list's width says.
    const steps = b.ledgerRows().filter((r) => r.kind === "tr").length;
    const cells = (px) => c.filter(([n, x]) => n === "w" && x === px).length;
    expect(steps).toBeGreaterThan(0);
    expect([cells(40) >= steps, cells(64) >= steps]).toEqual([start, bar]);
    expect([cells(40) === 0, cells(64) === 0]).toEqual([!start, !bar]);
    // Enter closes it, and the list takes the whole width; Enter again brings it back.
    b.key(keyEv("enter"), cb);
    expect(b.detailOpen()).toBe(false);
    expect(hasId(frame(b, cb), "th-traj-detail")).toBe(false);
    expect(b.trajReport().layout).toEqual({ side: "right", detailW, listW: w });
    b.key(keyEv("enter"), cb);
    expect(b.detailOpen()).toBe(true);
  }
});

test("TRD-24: the bottom dock past 1,740 px: the detail is drawn 640 px wide and the list takes the rest, open or closed", async () => {
  for (const [w, listW] of [[1741, 1101], [2000, 1360], [2650, 2010], [3000, 2360]]) {
    const { b, cb } = await bottomPane(w);
    const c = frame(b, cb);
    expect([w, detailCalls(c).some(([n, x]) => n === "w" && x === 640)]).toEqual([w, true]);
    expect(b.trajReport().layout).toEqual({ side: "right", detailW: 640, listW });
    b.key(keyEv("enter"), cb);
    expect(hasId(frame(b, cb), "th-traj-detail")).toBe(false);
    expect(b.trajReport().layout).toEqual({ side: "right", detailW: 640, listW: w });
  }
});

test("TRD-24: the bottom dock under 700 px: no detail, and Enter, Space, a click on the selected row and Esc do nothing there; the hints leave the detail out", async () => {
  const { b, cb } = await bottomPane(650);
  const c = frame(b, cb);
  expect(hasId(c, "th-traj-detail")).toBe(false);
  expect(b.trajReport().layout).toEqual({ side: "none", detailW: null, listW: 650 });
  expect(b.trajReport().cols).toEqual({ start: true, bar: true, filters: true, detailRight: false });
  expect(b.trajReport().detail).toBe(null);
  // Even after the person had opened it at a wider width.
  b.tdetail = true;
  expect(b.detailOpen()).toBe(false);
  expect(hasId(frame(b, cb), "th-traj-detail")).toBe(false);
  let stopped = 0;
  cb.stop_propagation = () => { stopped++; };
  for (const k of ["enter", "space", "escape"]) b.key(keyEv(k), cb);
  expect(stopped).toBe(0);
  expect(b.ledgerAction("ldetail", cb)).toBe(false);
  const shown = b.ledgerRows();
  const sel = shown[b.ledgerSel(shown)].key;
  b.ledgerClick(sel);
  expect([b.detailOpen(), b.tsel]).toEqual([false, sel]);
  expect(b.footerHints().map(([k]) => k)).not.toContain("↵");
  // Back at 700 px it is open again, as the person left it.
  b.width = 700;
  b.paneW = 700;
  expect(b.detailOpen()).toBe(true);
  expect(b.footerHints().map(([k]) => k)).toContain("↵");
});

test("TRD-24: the right dock keeps its own layout at every width: the detail 300 px at the right from 900 px, under the list and closed below, the columns by the pane's width", async () => {
  for (const [w, side] of [[1700, "right"], [960, "right"], [800, "under"], [650, "under"]]) {
    const { b, cb } = await bottomPane(w, 400, "right");
    expect(b.trajDock).toBe("right");
    if (side === "right") {
      const d = detailCalls(frame(b, cb));
      expect(d).toContainEqual(["w", 300]);
      expect(d.some(([n]) => n === "border_l")).toBe(true);
    } else {
      expect(b.detailOpen()).toBe(false);
      b.key(keyEv("enter"), cb);
      const d = detailCalls(frame(b, cb));
      expect(d.some(([n]) => n === "border_t")).toBe(true);
    }
    expect(b.trajReport().layout.side).toBe(side);
    expect(b.trajReport().cols).toEqual({ start: true, bar: true, filters: true, detailRight: side === "right" });
    // The report's list width follows the detail: the pane's less 300 px open at the right, the
    // pane's when closed or under the list.
    expect(b.trajReport().layout.listW).toBe(side === "right" && b.detailOpen() ? w - 300 : w);
    b.tdetail = !b.detailOpen();
    expect(b.trajReport().layout).toEqual({ side, detailW: side === "right" ? 300 : null, listW: side === "right" && b.detailOpen() ? w - 300 : w });
  }
});

test("TRD-24: the list box measures its height, and the report says how many rows it keeps, with room left for a timeline above it", async () => {
  const { b, cb } = await bottomPane(1100, 270);
  const c = frame(b, cb);
  expect(b.trajReport().rowsLeft).toBe(null);
  handlerAfterId(c, "th-traj-listbox", "on_size_change")({ width: 740, height: 130 }, cb);
  expect(b.trajReport().listH).toBe(130);
  expect(b.trajReport().rowsLeft).toBe(5);
  // A change under a px is not a new height.
  handlerAfterId(c, "th-traj-listbox", "on_size_change")({ width: 740, height: 130.6 }, cb);
  expect(b.trajReport().listH).toBe(130);
  handlerAfterId(c, "th-traj-listbox", "on_size_change")({ width: 740, height: 260 }, cb);
  expect(b.trajReport().rowsLeft).toBe(10);
  // Herdr's zoom: the handler hears zoomed px, the rows are design px.
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  try {
    handlerAfterId(c, "th-traj-listbox", "on_size_change")({ width: 1480, height: 200 }, cb);
    expect([b.trajReport().listH, b.trajReport().rowsLeft]).toEqual([100, 4]);
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("TRD-24: along the bottom a turn's heading drops its figures by the list's width, as a right pane of that width does; on the right they go by the pane's width, as before", async () => {
  // The list's words: the detail, built after it, shows a turn's figures at any width.
  const listWords = (c) => { const i = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-detail"); return wordsOf(i < 0 ? c : c.slice(0, i)); };
  const headTok = (c) => listWords(c).filter((s) => /^[\d.]+[km]? tok$/.test(s)).length;
  const headCalls = (c) => listWords(c).filter((s) => /^\d+ calls?$/.test(s)).length;
  const heads = (b) => b.ledgerRows().filter((r) => r.kind === "trh" && r.tokens && r.calls).length;
  // [dock, pane px, detail open, tokens shown, calls shown]
  for (const [dock, w, open, tok, calls] of [
    ["bottom", 700, true, false, true], ["bottom", 760, true, false, true], ["bottom", 780, true, true, true],
    ["bottom", 700, false, true, true], ["bottom", 650, true, true, true],
    ["right", 340, false, false, true], ["right", 400, false, false, true], ["right", 1000, true, true, true],
  ]) {
    const { b, cb } = await bottomPane(w, 400, dock);
    b.tdetail = open;
    expect(heads(b)).toBeGreaterThan(0);
    const c = frame(b, cb);
    expect([dock, w, open, headTok(c) > 0, headCalls(c) > 0]).toEqual([dock, w, open, tok, calls]);
  }
  // A right pane as wide as the bottom list draws the same heading figures.
  const { b: r, cb: rc } = await bottomPane(340, 400, "right");
  const { b: d, cb: dc } = await bottomPane(700, 400);
  d.tdetail = true;
  expect([headTok(frame(d, dc)), headCalls(frame(d, dc)) > 0]).toEqual([headTok(frame(r, rc)), headCalls(frame(r, rc)) > 0]);
});

const trajLayoutOf = (w, open) => { const L = trajLayout(w, "bottom", open); return { side: L.side, detailW: L.detailW, listW: L.listW }; };
// A pane at from px told it is to px: whether paneW takes it, and the layout after.
async function onePx(dock, from, to, open, counts) {
  const { b, cb } = await bottomPane(from, 400, dock);
  b.tdetail = open;
  const before = b.trajReport().layout;
  const c = frame(b, cb);
  handlerAfterId(c, "threads-root", "on_size_change")({ width: to, height: 400 }, cb);
  expect([dock, from, to, open, b.paneW]).toEqual([dock, from, to, open, counts ? to : from]);
  if (counts && dock === "bottom") expect(b.trajReport().layout).toEqual(trajLayoutOf(to, b.detailOpen()));
  else if (dock === "bottom") expect(b.trajReport().layout).toEqual(before);
  if (dock === "right") expect(b.trajReport().cols).toEqual(trajLayout(counts ? to : from, "right", b.detailOpen()).cols);
  if (dock === "bottom") expect(b.footerHints().some(([k]) => k === "↵")).toBe(b.paneW >= 700);
}
test("TRD-24: along the bottom a 1 px size change across any layout threshold counts: the side detail, the start and bar columns, and a heading's figures; one across none waits", async () => {
  // [dock, from px, to px, detail as the person left it, counts]
  for (const [dock, from, to, open, counts] of [
    ["bottom", 699, 700, undefined, true], ["bottom", 700, 699, undefined, true],
    ["bottom", 779, 780, undefined, true], ["bottom", 780, 779, undefined, true],
    ["bottom", 859, 860, undefined, true], ["bottom", 860, 859, undefined, true],
    ["bottom", 339, 340, undefined, true], ["bottom", 419, 420, undefined, true], ["bottom", 499, 500, undefined, true],
    // The filter bar goes by the pane's width.
    ["bottom", 539, 540, undefined, true], ["bottom", 540, 539, undefined, true],
    // The detail closed: the list is the pane, and 780 crosses nothing more than 779; at 700 only
    // the side changes, which brings the detail's hint (and Enter) or takes it away.
    ["bottom", 779, 780, false, false], ["bottom", 419, 420, false, true],
    ["bottom", 699, 700, false, true], ["bottom", 700, 699, false, true],
    ["bottom", 800, 801, undefined, false], ["bottom", 1459, 1460, undefined, false],
  ]) await onePx(dock, from, to, open, counts);
});
// On the right each of its layout's thresholds counts too, both ways, each in a test of its own:
// the detail's side (900 px), the start and bar columns (420, 500) and the filter bar (540).
for (const [px, what] of [[900, "the detail's side"], [420, "the start column"], [500, "the bar column"], [540, "the filter bar"]]) {
  test(`TRD-24: on the right a 1 px size change across ${px} px (${what}) counts, both ways`, async () => {
    await onePx("right", px - 1, px, undefined, true);
    await onePx("right", px, px - 1, undefined, true);
  });
}
test("TRD-24: on the right a 1 px size change across none of its thresholds waits, and one across the compact width counts", async () => {
  for (const [from, to, counts] of [[699, 700, false], [800, 801, false], [197, 198, true]]) await onePx("right", from, to, undefined, counts);
});
