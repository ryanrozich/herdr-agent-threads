// bun test: the Inspector (the pane named Trajectory before) opened from anywhere. A mod
// command needs a shown copy and mod.open carries no argument, so keys.json's chord and the
// palette's Open Inspector split a pane off the focused one with props { open: "inspector" }
// (pane.split, which Herdr 0.1.20 runs on the focused pane and whose new pane it focuses and
// lists right after the pane it split). That pane is the opener (main.js initOpener): it
// becomes the terminal's Inspector, alone, or hands over to the Inspector or the Chat the
// terminal already has and closes. On the render harness (test/render-harness.js).
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aloneColumn, commandName, commandTaker, keySheet, openerPlan, openerSelf, paneTitle } from "../mods/agent-threads/ui.js";
import { fixture, frame, H, keyEv, log, makeCx, pane, pinPane, root, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const MOD = "agent-threads";
const SPLIT = { command: "pane.split", args: { direction: "right", mod: MOD, props: { open: "inspector" } } };
const manifest = JSON.parse(readFileSync(join(root, "mods/agent-threads/mod.json"), "utf8"));
const keys = JSON.parse(readFileSync(join(root, "keys.json"), "utf8"));
const runs = (name) => log.filter(([k, n]) => k === "run" && n === name).map((x) => x[2]);
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const term = (paneId, terminal, focused = false) => ({ pane: paneId, tab: "A", terminal, focused, program: { key: "claude", name: "Claude Code" } });
const threads = (paneId, focused = false) => ({ pane: paneId, tab: "A", terminal: null, mod: MOD, focused });

// ---- the name ----

test("the pane is named Inspector: its pane name, its key sheet and the Chat's hint for y", () => {
  expect(paneTitle({ view: "trajectory", agent: "Codex" })).toBe("Inspector");
  const sheet = JSON.stringify([keySheet("q", { ledger: true }), keySheet("q")]);
  expect(sheet).toContain("Inspector");
  expect(sheet).not.toContain("Trajectory");
});

test("the Inspector's heading and the Chat's button say Inspector", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  expect(v.floatButtons().find((b) => b[0] === "th-traj")[2]).toBe("Show the Inspector in this pane (y)");
  v.command("inspector", cx);
  expect(v.traj).toBe(true);
  const said = words(frame(v, cx));
  expect(said).toContain("Inspector");
  expect(said).not.toContain("Trajectory");
});

// ---- the command and the keys ----

test("the command is inspector, and trajectory, its name before, is the same command", async () => {
  expect(commandName("inspector")).toBe("trajectory");
  expect(commandName("trajectory")).toBe("trajectory");
  expect(commandName("inspectors")).toBe("inspectors");
  expect(commandName("next")).toBe("next");
  for (const name of ["inspector", "trajectory"]) {
    const { v, cx } = await pinPane("--extra", "3");
    v.debug = true;
    v.command(name, cx);
    expect([name, v.traj, v.lastCommand]).toEqual([name, true, { n: 1, name, acted: true }]);
    v.command(name, cx);
    expect([name, v.traj]).toEqual([name, false]);
  }
});

test("y still opens the Inspector from the Chat, and goes back from it", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(true);
  v.key(keyEv("y"), cx);
  expect(v.traj).toBe(false);
});

test("keys.json: Cmd-Option-I splits the Inspector's opener off the focused pane, window-wide, and in a Threads pane it is the mod's own command", () => {
  expect(keys.global["cmd-shift-t"]).toBe(`mod.open:${MOD}`);
  expect(keys.global["cmd-alt-i"]).toEqual(SPLIT);
  expect(keys[`mod:${MOD}`]).toEqual({ "cmd-alt-i": `${MOD}.inspector` });
});

// Herdr's palette shows a key beside an entry when a global binding runs the same command
// with the same arguments (defaults/frame/palette/main.js keyOf), so the two must match.
test("the palette's Open Inspector runs what the chord runs, so the palette shows the chord", () => {
  const entry = manifest.palette.find((p) => p.title === "Open Inspector");
  expect({ command: entry.command, args: entry.args }).toEqual(keys.global["cmd-alt-i"]);
});

test("the palette has Open Chat, Open Inspector and Open Pinned, and none needs a Threads pane open", () => {
  const by = Object.fromEntries(manifest.palette.map((p) => [p.title, p]));
  expect(by["Open Chat"]).toMatchObject({ command: "mod.open", args: { name: MOD } });
  expect(by["Open Inspector"]).toMatchObject(SPLIT);
  expect(by["Open Pinned"]).toMatchObject({ command: "pane.split", args: { direction: "right", mod: MOD, props: { open: "pinned" } } });
  expect(JSON.stringify(manifest)).not.toContain("Trajectory");
});

// ---- which pane the opener is, and what it does (ui.js) ----

test("openerSelf: the focused pane no map names is the new pane; else the only such pane", () => {
  const maps = { byTerminal: { t1: { pane: "p2" } }, trajByTerminal: {}, pinnedByTerminal: {} };
  const panes = [term("p1", "t1"), threads("p9", true), threads("p2")];
  expect(openerSelf({ panes, focused: "p9", ...maps })).toEqual({ pane: "p9", terminal: null });
  expect(openerSelf({ panes, focused: "p1", ...maps })).toEqual({ pane: "p9", terminal: null });
  // Two panes no map names, and neither focused: it cannot tell, and asks again.
  expect(openerSelf({ panes: [...panes, threads("p8")], focused: "p1", ...maps })).toBe(null);
});

test("openerSelf: a pane Herdr restored is the one the Inspector's map names as alone", () => {
  const maps = { byTerminal: {}, trajByTerminal: { t1: { pane: "p9", alone: true } }, pinnedByTerminal: {} };
  const panes = [term("p1", "t1", true), threads("p9")];
  expect(openerSelf({ panes, focused: "p1", ...maps })).toEqual({ pane: "p9", terminal: "t1" });
  // A live copy already holds that pane: this copy is not it.
  expect(openerSelf({ panes, focused: "p1", ...maps, held: new Set(["p9"]) })).toBe(null);
  // Two restored: only the keyboard says which is which.
  const two = { ...maps, trajByTerminal: { t1: { pane: "p9", alone: true }, t3: { pane: "p7", alone: true } } };
  const more = [term("p1", "t1"), threads("p9"), term("p3", "t3"), threads("p7")];
  expect(openerSelf({ panes: more, focused: "p1", ...two })).toBe(null);
  expect(openerSelf({ panes: more, focused: "p7", ...two })).toEqual({ pane: "p7", terminal: "t3" });
  // The focused one is held by a live copy already: this copy is not it, and waits for its own.
  expect(openerSelf({ panes: more, focused: "p7", ...two, held: new Set(["p7"]) })).toBe(null);
  // An Inspector the Chat split off (not alone) is never an opener's.
  expect(openerSelf({ panes, focused: "p9", ...maps, trajByTerminal: { t1: { pane: "p9" } } })).toBe(null);
});

test("openerPlan: beside a terminal with nothing open, the new pane is its Inspector", () => {
  const panes = [term("p1", "t1"), threads("p9", true), term("p3", "t3")];
  expect(openerPlan({ panes, self: "p9", byTerminal: {}, trajByTerminal: {}, pinnedByTerminal: {} })).toEqual({ do: "adopt", terminal: "t1" });
});

test("openerPlan: with the terminal's Inspector open it is focused; with its Chat open the Chat is asked", () => {
  const panes = [term("p1", "t1"), threads("p9", true), threads("p2"), threads("p6")];
  expect(openerPlan({ panes, self: "p9", byTerminal: { t1: { pane: "p2" } }, trajByTerminal: { t1: { pane: "p6" } }, pinnedByTerminal: {} })).toEqual({ do: "focus", terminal: "t1", pane: "p6" });
  expect(openerPlan({ panes, self: "p9", byTerminal: { t1: { pane: "p2" } }, trajByTerminal: {}, pinnedByTerminal: {} })).toEqual({ do: "ask", terminal: "t1", pane: "p2" });
  // A map entry for a pane that is gone counts for nothing.
  expect(openerPlan({ panes, self: "p9", byTerminal: { t1: { pane: "gone" } }, trajByTerminal: {}, pinnedByTerminal: {} })).toEqual({ do: "adopt", terminal: "t1" });
});

test("openerPlan: split off a Threads pane, it goes by that pane's terminal", () => {
  const maps = { byTerminal: { t1: { pane: "p2" } }, trajByTerminal: {}, pinnedByTerminal: { t1: { pane: "p7" } } };
  // Off the Chat, and off the Pinned column: the Chat is asked.
  expect(openerPlan({ panes: [term("p1", "t1"), threads("p2"), threads("p9", true), threads("p7")], self: "p9", ...maps })).toEqual({ do: "ask", terminal: "t1", pane: "p2" });
  expect(openerPlan({ panes: [term("p1", "t1"), threads("p2"), threads("p7"), threads("p9", true)], self: "p9", ...maps })).toEqual({ do: "ask", terminal: "t1", pane: "p2" });
  // Off the Inspector itself: it is focused again.
  const insp = { byTerminal: {}, trajByTerminal: { t1: { pane: "p6", alone: true } }, pinnedByTerminal: {} };
  expect(openerPlan({ panes: [term("p1", "t1"), threads("p6"), threads("p9", true)], self: "p9", ...insp })).toEqual({ do: "focus", terminal: "t1", pane: "p6" });
});

test("openerPlan: with no pane before it, or one that is no terminal and no Threads pane, there is nothing to open", () => {
  const maps = { byTerminal: {}, trajByTerminal: {}, pinnedByTerminal: {} };
  expect(openerPlan({ panes: [threads("p9", true), term("p1", "t1")], self: "p9", ...maps }).do).toBe("none");
  expect(openerPlan({ panes: [{ pane: "p5", tab: "A", terminal: null, mod: "editor" }, threads("p9", true)], self: "p9", ...maps }).do).toBe("none");
  // The pane before it in another tab is not where the person was.
  expect(openerPlan({ panes: [{ ...term("p1", "t1"), tab: "B" }, threads("p9", true)], self: "p9", ...maps }).do).toBe("none");
});

// ---- the opener, in the pane (main.js) ----

// The window after Herdr ran the split: the new pane (p9) right after the focused one, and
// focused. before: the panes ahead of it; after: those behind.
function opener({ before = [term("p1", "t4")], after = [], shared = {}, focus = "p9", props = {} } = {}) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [...before, threads("p9", focus === "p9"), ...after],
    props: { open: "inspector", transcript: fixture("--extra", "3"), debug: true, ...props }, shared,
  };
  H.focusNow = { pane: focus, terminal: null };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx };
}

test("from a focused agent terminal with no Chat, the new pane is that terminal's Inspector, and nothing else opens or closes", async () => {
  const { v, cx } = opener();
  expect(v.launcher).toBe(true);
  cx.flush(0);
  expect([v.launcher, v.trajPane, v.traj, v.alone, v.terminal, v.myPane]).toEqual([false, true, true, true, "t4", "p9"]);
  expect(H.state.shared["threads.trajByTerminal"]).toEqual({ t4: { pane: "p9", alone: true } });
  expect(H.state.shared["threads.byTerminal"]).toBeUndefined();
  await settle(v);
  v.width = 700;
  v.paneW = 700;
  expect(words(frame(v, cx))).toContain("Inspector");
  for (const name of ["pane.split", "pane.close", "pane.focus"]) expect([name, runs(name)]).toEqual([name, []]);
  // It keeps naming itself alone on its later looks.
  v.poll(cx);
  cx.flush(0);
  expect(H.state.shared["threads.trajByTerminal"].t4).toEqual({ pane: "p9", alone: true });
});

test("aloneColumn: the kept width, as far as the terminal keeps 200 px, and nothing to do when it has it or there is no room", () => {
  expect(aloneColumn(700, 560)).toBe(560);
  expect(aloneColumn(300, 560)).toBe(400);
  expect(aloneColumn(561, 560)).toBe(null);
  expect(aloneColumn(250, 100)).toBe(200);
  expect(aloneColumn(190, 560)).toBe(null);
  expect(aloneColumn(700, null)).toBe(null);
});

test("the Inspector opened alone takes the width the Inspector was left at, once, and that width stays the kept one", async () => {
  const { v, cx } = opener({ shared: { "threads.trajWidth": { px: 480 } } });
  cx.flush(0);
  expect(H.state.shared["threads.trajWidth"].hold).toBeGreaterThan(Date.now());
  await settle(v);
  v.width = 700;
  v.paneW = 700;
  v.poll(cx);
  expect(runs("layout.resize")).toEqual([{ id: "p9", px: 480 }]);
  expect(H.state.shared["threads.trajWidth"].px).toBe(480);
  v.poll(cx);
  expect(runs("layout.resize").length).toBe(1);
});

test("with no width kept the Inspector opened alone takes 560 px", async () => {
  const fresh = opener();
  fresh.cx.flush(0);
  await settle(fresh.v);
  fresh.v.paneW = 700;
  fresh.v.poll(fresh.cx);
  expect(runs("layout.resize")).toEqual([{ id: "p9", px: 560 }]);
});

test("an Inspector pane Herdr restored keeps the width it has", async () => {
  const { v, cx } = opener({ focus: "p1", shared: { "threads.trajByTerminal": { t4: { pane: "p9", alone: true } } } });
  cx.flush(0);
  v.opener.at -= 1100;
  cx.flush(300);
  await settle(v);
  v.paneW = 700;
  v.poll(cx);
  expect([v.trajPane, runs("layout.resize")]).toEqual([true, []]);
});

test("with that terminal's Inspector open already, the new pane closes and the open one is focused", () => {
  const { v, cx } = opener({ after: [threads("p6")], shared: { "threads.trajByTerminal": { t4: { pane: "p6", alone: true } } } });
  cx.flush(0);
  expect(v.launcher).toBe(true);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(runs("pane.focus")).toEqual([{ pane: "p6" }]);
  expect(H.state.shared["threads.openAsk"]).toBeUndefined();
});

test("with that terminal's Chat open, the new pane closes, the Chat is focused and asked for the Inspector", () => {
  const { cx } = opener({ after: [threads("p2")], shared: { "threads.byTerminal": { t4: { pane: "p2" } } } });
  cx.flush(0);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(runs("pane.focus")).toEqual([{ pane: "p2" }]);
  expect(Object.keys(H.state.shared["threads.openAsk"])).toEqual(["t4"]);
  // The mod runs no mod command of its own (test/readonly.test.js): the ask is a shared value.
  expect(log.filter(([k, n]) => k === "run" && String(n).startsWith(`${MOD}.`))).toEqual([]);
});

test("split off the Chat (the palette, with the Chat focused), the Chat is asked the same way", () => {
  const { cx } = opener({ before: [term("p1", "t4"), threads("p2")], shared: { "threads.byTerminal": { t4: { pane: "p2" } } } });
  cx.flush(0);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(runs("pane.focus")).toEqual([{ pane: "p2" }]);
  expect(Object.keys(H.state.shared["threads.openAsk"])).toEqual(["t4"]);
});

test("with nothing to go by, the new pane closes and a notice says to focus an agent's terminal", () => {
  const { cx } = opener({ before: [] });
  cx.flush(0);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(log.filter(([k]) => k === "notify").map((x) => x[1].body)).toEqual([expect.stringContaining("then open the Inspector beside it")]);
});

test("a pane Herdr restored takes its terminal from the Inspector's map, once a new pane would have been listed", async () => {
  const { v, cx } = opener({ focus: "p1", shared: { "threads.trajByTerminal": { t4: { pane: "p9", alone: true } } } });
  cx.flush(0);
  expect(v.launcher).toBe(true);
  v.opener.at -= 1100;
  cx.flush(300);
  expect([v.launcher, v.trajPane, v.alone, v.terminal, v.myPane]).toEqual([false, true, true, "t4", "p9"]);
  expect(runs("pane.close")).toEqual([]);
});

test("a second restored opener does not take the focused pane the first one became", () => {
  const two = { t4: { pane: "p9", alone: true }, t5: { pane: "p8", alone: true } };
  const world = { focus: "p9", after: [term("p5", "t5"), threads("p8")], shared: { "threads.trajByTerminal": two } };
  const a = opener(world);
  a.cx.flush(0);
  expect([a.v.launcher, a.v.terminal, a.v.myPane]).toEqual([false, "t4", "p9"]);
  // The second copy starts in the same window, with the first one's pane still focused.
  const b = new Threads();
  const cx = makeCx();
  b.init(H.state.props, cx);
  cx.flush(0);
  b.opener.at -= 2000;
  cx.flush(500);
  expect([b.launcher, b.myPane ?? null]).toEqual([true, null]);
  H.focusNow = { pane: "p8", terminal: null };
  for (const p of H.state.panes) p.focused = p.pane === "p8";
  cx.flush(500);
  expect([b.launcher, b.terminal, b.myPane]).toEqual([false, "t5", "p8"]);
});

// Herdr says of a replaced copy's timer that it is done; where it gives no word, the beat grows old.
test.each([["done", true], ["silent", false]])("a copy that a reload replaced, its timer %s, does not keep its pane from the copy after it", (_name, says) => {
  const world = { focus: "p9", shared: { "threads.trajByTerminal": { t4: { pane: "p9", alone: true } } } };
  const a = opener(world);
  a.cx.flush(0);
  expect([a.v.launcher, a.v.myPane]).toEqual([false, "p9"]);
  // While the first copy's timer beats, the pane is its own: a second copy waits.
  const task = { over: false, is_done: () => task.over };
  if (says) a.v.mem.clock = task;
  const b = new Threads();
  const cx = makeCx();
  b.init(H.state.props, cx);
  cx.flush(0);
  b.opener.at -= 2000;
  cx.flush(500);
  expect([b.launcher, b.myPane ?? null]).toEqual([true, null]);
  // A reload stopped the first copy's timers: its entry stays.
  if (says) task.over = true;
  else a.v.mem.beat = Date.now() - 11000;
  cx.flush(500);
  expect([b.launcher, b.terminal, b.myPane]).toEqual([false, "t4", "p9"]);
});

test("an opener that cannot tell which pane it is waits, says so after a moment, and takes its pane once focused", () => {
  const two = { t4: { pane: "p9", alone: true }, t5: { pane: "p8", alone: true } };
  const { v, cx } = opener({ focus: "p1", after: [term("p5", "t5"), threads("p8")], shared: { "threads.trajByTerminal": two } });
  cx.flush(0);
  expect(v.launcher).toBe(true);
  expect(words(frame(v, cx))).toEqual([]);
  v.opener.at -= 2000;
  cx.flush(500);
  expect(v.launcher).toBe(true);
  expect(words(frame(v, cx))).toEqual(["Click this pane to show its Inspector, or close it."]);
  H.focusNow = { pane: "p8", terminal: null };
  H.state.panes.find((p) => p.pane === "p8").focused = true;
  cx.flush(500);
  expect([v.launcher, v.terminal, v.myPane]).toEqual([false, "t5", "p8"]);
});

// ---- the Chat's side of the ask ----

test("a Chat asked for the Inspector shows it once the opener's pane has gone, clears the ask, and a second ask never closes it", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now() }, t7: { at: 1 } };
  v.poll(cx);
  expect(v.traj).toBe(false);
  cx.flush(200);
  expect(v.traj).toBe(true);
  expect(H.state.shared["threads.openAsk"]).toEqual({ t7: { at: 1 } });
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now() + 1 } };
  v.poll(cx);
  cx.flush(200);
  expect(v.traj).toBe(true);
});

test("a Chat asked for the Inspector while it shows the Pinned view in its own pane leaves that view and shows the Inspector", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.width = 400;
  v.setView("pinned");
  // y there does nothing, as before: nothing in the Pinned view offers the Inspector.
  expect(v.action("trajectory", cx)).toBe(false);
  expect([v.traj, v.view]).toEqual([false, "pinned"]);
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now() } };
  v.poll(cx);
  cx.flush(200);
  expect([v.traj, v.view]).toEqual([true, "all"]);
  expect(H.state.shared["threads.openAsk"]).toEqual({});
});

test("the inspector command on a Chat that shows the Pinned view in its own pane shows the Inspector", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.width = 400;
  v.setView("pinned");
  v.command("inspector", cx);
  expect([v.traj, v.view]).toEqual([true, "all"]);
});

test("an ask for another terminal, or one too old, opens nothing", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  H.state.shared["threads.openAsk"] = { t7: { at: Date.now() } };
  v.poll(cx);
  cx.flush(200);
  expect(v.traj).toBe(false);
  expect(H.state.shared["threads.openAsk"]).toEqual({ t7: expect.anything() });
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now() - 60_000 } };
  v.poll(cx);
  cx.flush(200);
  expect(v.traj).toBe(false);
  expect(H.state.shared["threads.openAsk"]).toEqual({});
});

// ---- Open Pinned from anywhere (props().open "pinned") ----

test("openerPlan for Pinned: the terminal's Chat is asked, with or without an Inspector; with no Chat the new pane is the Chat", () => {
  const panes = [term("p1", "t1"), threads("p9", true), threads("p2"), threads("p6")];
  const maps = { byTerminal: { t1: { pane: "p2" } }, trajByTerminal: { t1: { pane: "p6" } }, pinnedByTerminal: {} };
  expect(openerPlan({ panes, self: "p9", ...maps, want: "pinned" })).toEqual({ do: "ask", terminal: "t1", pane: "p2" });
  expect(openerPlan({ panes, self: "p9", ...maps, byTerminal: {}, want: "pinned" })).toEqual({ do: "chat", terminal: "t1" });
  // Split off the Inspector that is alone: the terminal is its terminal.
  expect(openerPlan({ panes: [term("p1", "t1"), threads("p6"), threads("p9", true)], self: "p9", byTerminal: {}, trajByTerminal: { t1: { pane: "p6", alone: true } }, pinnedByTerminal: {}, want: "pinned" })).toEqual({ do: "chat", terminal: "t1" });
  expect(openerPlan({ panes: [threads("p9", true)], self: "p9", byTerminal: {}, trajByTerminal: {}, pinnedByTerminal: {}, want: "pinned" })).toEqual({ do: "none" });
});

test("openerSelf for Pinned: a pane Herdr restored is the Chat the map names as opened, not an Inspector that is alone", () => {
  const panes = [term("p1", "t1", true), threads("p9"), threads("p6")];
  const maps = { byTerminal: { t1: { pane: "p9", opened: true } }, trajByTerminal: { t1: { pane: "p6", alone: true } }, pinnedByTerminal: {} };
  expect(openerSelf({ panes, focused: "p1", ...maps, want: "pinned" })).toEqual({ pane: "p9", terminal: "t1" });
  expect(openerSelf({ panes, focused: "p1", ...maps })).toEqual({ pane: "p6", terminal: "t1" });
  // A Chat that Cmd-Shift-T opened is never an opener's.
  expect(openerSelf({ panes, focused: "p1", ...maps, byTerminal: { t1: { pane: "p9" } }, want: "pinned" })).toBe(null);
});

test("Open Pinned with the terminal's Chat open closes the new pane, focuses the Chat and asks it for Pinned", () => {
  const { cx } = opener({ after: [threads("p2")], shared: { "threads.byTerminal": { t4: { pane: "p2" } } }, props: { open: "pinned" } });
  cx.flush(0);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(runs("pane.focus")).toEqual([{ pane: "p2" }]);
  expect(H.state.shared["threads.openAsk"].t4.what).toBe("pinned");
});

test("Open Pinned with no terminal to go by closes the new pane and says to focus an agent's terminal", () => {
  const { cx } = opener({ before: [], props: { open: "pinned" } });
  cx.flush(0);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  expect(log.filter(([k]) => k === "notify").map((x) => x[1].body)).toEqual([expect.stringContaining("then open Pinned beside it")]);
});

test("Open Pinned with no Chat: the new pane is the terminal's Chat, sized as Cmd-Shift-T sizes one, and it opens the column once", async () => {
  const { v, cx } = opener({ props: { open: "pinned" } });
  cx.flush(0);
  expect([v.launcher, v.trajPane, v.pinnedPane, v.terminal, v.myPane]).toEqual([false, false, false, "t4", "p9"]);
  expect(H.state.shared["threads.byTerminal"]).toEqual({ t4: { pane: "p9", opened: true } });
  expect(H.state.shared["threads.fit"]).toEqual({ p9: true });
  expect(runs("pane.close")).toEqual([]);
  await settle(v);
  v.width = 900;
  v.paneW = 900;
  v.prefsLoaded = true;
  // Its resize to the reading width is under way (sizeTo).
  v.weighAfter = { px: 573, until: Date.now() + 1500 };
  v.poll(cx);
  cx.flush(0);
  // Still on its way to the reading width: no column yet.
  expect(runs("pane.split")).toEqual([]);
  v.weighAfter = null;
  v.poll(cx);
  expect(v.openPin).toBe(null);
  expect(runs("pane.split").map((a) => [a.pane, a.props.view, a.props.terminal, a.props.open])).toEqual([["p9", "pinned", "t4", undefined]]);
  v.poll(cx);
  expect(runs("pane.split").length).toBe(1);
});

test("a Chat asked for Pinned shows the column and never closes the Pinned view it already shows", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.width = 400;
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now(), what: "pinned" } };
  v.poll(cx);
  cx.flush(200);
  expect(v.view).toBe("pinned");
  expect(H.state.shared["threads.openAsk"]).toEqual({});
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now() + 1, what: "pinned" } };
  v.poll(cx);
  cx.flush(200);
  expect(v.view).toBe("pinned");
});

test("a Chat asked for Pinned while the Inspector shows in its own pane goes back to the Chat first", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.width = 400;
  v.command("inspector", cx);
  expect(v.traj).toBe(true);
  H.state.shared["threads.openAsk"] = { t4: { at: Date.now(), what: "pinned" } };
  v.poll(cx);
  cx.flush(200);
  expect([v.traj, v.view]).toEqual([false, "pinned"]);
});

test("a Chat that Open Pinned made and Herdr restored is the Chat again and opens no column of its own", async () => {
  const { v, cx } = opener({ focus: "p1", shared: { "threads.byTerminal": { t4: { pane: "p9", opened: true } } }, props: { open: "pinned" } });
  cx.flush(0);
  expect(v.launcher).toBe(true);
  v.opener.at -= 1100;
  cx.flush(300);
  expect([v.launcher, v.trajPane, v.terminal, v.myPane, v.openPin ?? null]).toEqual([false, false, "t4", "p9", null]);
  expect(H.state.shared["threads.fit"]).toBeUndefined();
  expect(runs("pane.close")).toEqual([]);
});

// ---- alone, and with a Chat opened later ----

// An Inspector pane (p9) on t4: alone as the opener made it, or split off the Chat (y).
async function inspector(alone) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [term("p1", "t4"), threads("p9", true)],
    props: { terminal: "t4", transcript: fixture("--extra", "3"), view: "trajectory", pane: "p9", debug: true, ...(alone ? { alone: true } : {}) },
    shared: { "threads.trajByTerminal": { t4: { pane: "p9", ...(alone ? { alone: true } : {}) } } },
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  await settle(v);
  return { v, cx };
}
const chatOpens = () => { H.state.panes.splice(1, 0, threads("p2")); H.state.shared["threads.byTerminal"] = { t4: { pane: "p2" } }; };
// With the keyboard on the terminal: its side panes may go.
const chatCloses = () => { H.state.panes = H.state.panes.filter((p) => p.pane !== "p2"); delete H.state.shared["threads.byTerminal"]; H.focusNow = { pane: "p1", terminal: "t4" }; };

test("the Inspector opened alone stays when a Chat opened beside it later closes", async () => {
  const { v, cx } = await inspector(true);
  v.poll(cx);
  chatOpens();
  v.poll(cx);
  chatCloses();
  v.poll(cx);
  cx.flush(0);
  expect(runs("pane.close")).toEqual([]);
});

test("the Inspector the Chat split off still closes with its Chat", async () => {
  const { v, cx } = await inspector(false);
  chatOpens();
  v.poll(cx);
  chatCloses();
  v.poll(cx);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
});

test("in the Inspector alone, y goes to the terminal; once a Chat is open beside it, to the Chat", async () => {
  const { v, cx } = await inspector(true);
  v.key(keyEv("y"), cx);
  expect(runs("pane.focus")).toEqual([{ pane: "p1" }]);
  chatOpens();
  v.command("trajectory", cx);
  expect(runs("pane.focus")).toEqual([{ pane: "p1" }, { pane: "p2" }]);
  expect(runs("pane.close")).toEqual([]);
});

// ---- the key on the focused Inspector closes it ----

test("the inspector command on the focused Inspector pane closes it and goes to the terminal, or to its Chat", async () => {
  const alone = await inspector(true);
  alone.v.command("inspector", alone.cx);
  expect([runs("pane.focus"), runs("pane.close")]).toEqual([[{ pane: "p1" }], [{ pane: "p9" }]]);
  expect(alone.v.lastCommand).toEqual({ n: 1, name: "inspector", acted: true });
  // A second press before the pane is gone closes nothing twice.
  alone.v.command("inspector", alone.cx);
  expect(runs("pane.close")).toEqual([{ pane: "p9" }]);
  const beside = await inspector(false);
  log.length = 0;
  chatOpens();
  beside.v.command("inspector", beside.cx);
  expect([runs("pane.focus"), runs("pane.close")]).toEqual([[{ pane: "p2" }], [{ pane: "p9" }]]);
});

test("the inspector command on an Inspector pane that is not focused closes nothing, and with an argument it is no close", async () => {
  const { v, cx } = await inspector(true);
  H.state.panes.find((p) => p.pane === "p9").focused = false;
  v.command("inspector", cx);
  H.state.panes.find((p) => p.pane === "p9").focused = true;
  v.command("inspector:x", cx);
  expect(runs("pane.close")).toEqual([]);
});

test("in the Chat the inspector command still opens the Inspector, and in the Chat's own pane it goes back", async () => {
  const { v, cx } = await pinPane("--extra", "3");
  v.command("inspector", cx);
  expect(v.traj).toBe(true);
  v.command("inspector", cx);
  expect([v.traj, runs("pane.close")]).toEqual([false, []]);
});

test("a Chat opened later beside an Inspector that was alone goes to it with y, and neither splits a second one", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  H.state.panes.push(threads("p9"));
  H.state.shared["threads.trajByTerminal"] = { t4: { pane: "p9", alone: true } };
  v.poll(cx);
  expect(v.trajOpen).toBe(true);
  v.key(keyEv("y"), cx);
  expect(runs("pane.focus")).toEqual([{ pane: "p9" }]);
  expect(runs("pane.split")).toEqual([]);
  expect(v.traj).toBe(false);
});

// ---- who takes a command with the Inspector alone ----

test("with an agent's terminal focused and only its Inspector open, the Inspector takes the command", () => {
  const panes = [term("p1", "t1", true), threads("p9"), term("p3", "t3"), threads("p4"), threads("p6")];
  const maps = { byTerminal: { t3: { pane: "p4" } }, trajByTerminal: { t1: { pane: "p9", alone: true }, t3: { pane: "p6" } }, pinnedByTerminal: {} };
  const sideIds = new Set(["p9", "p6"]);
  const takers = (name) => panes.filter((p) => p.mod === MOD).filter((me) => commandTaker({ panes, me, ...maps, sideIds, side: sideIds.has(me.pane), name })).map((p) => p.pane);
  for (const name of ["inspector", "trajectory", "next", "settings"]) expect([name, takers(name)]).toEqual([name, ["p9"]]);
});

test("an entry left by a Chat that has closed does not keep the command from the Inspector alone beside the focused terminal", () => {
  // t1's Chat (p2) closed and its entry stayed; t3 has a Chat and an Inspector of its own.
  const panes = [term("p1", "t1", true), threads("p9"), term("p3", "t3"), threads("p4"), threads("p6")];
  const maps = { byTerminal: { t1: { pane: "p2" }, t3: { pane: "p4" } }, trajByTerminal: { t1: { pane: "p9", alone: true }, t3: { pane: "p6" } }, pinnedByTerminal: {} };
  const sideIds = new Set(["p9", "p6"]);
  const takers = (name) => panes.filter((p) => p.mod === MOD).filter((me) => commandTaker({ panes, me, ...maps, sideIds, side: sideIds.has(me.pane), name })).map((p) => p.pane);
  for (const name of ["inspector", "trajectory", "next", "settings"]) expect([name, takers(name)]).toEqual([name, ["p9"]]);
  // A live Chat for the focused terminal still takes it, with the Inspector beside it.
  const live = { ...maps, byTerminal: { t1: { pane: "p4" } } };
  expect(panes.filter((p) => p.mod === MOD).filter((me) => commandTaker({ panes, me, ...live, sideIds, side: sideIds.has(me.pane), name: "next" })).map((p) => p.pane)).toEqual(["p4"]);
});
