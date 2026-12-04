// bun test: the mod's entries in Herdr's command palette (mod.json "palette", read by Herdr
// 0.1.18 and later each time the palette opens), and which Threads pane takes a mod command.
// Herdr delivers "agent-threads.<name>" to every shown copy of the mod, so one copy must act:
// the focused Threads pane; with a terminal focused (the palette gives the keyboard back to
// the pane it came from), the Chat of that terminal; otherwise the only Chat.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commandTaker, TO_CHAT } from "../mods/agent-threads/ui.js";
import { pinPane, setup } from "./render-harness.js";

setup();

const MOD = "agent-threads";
const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../mods/agent-threads/mod.json"), "utf8"));
const palette = manifest.palette ?? [];
const modCommands = palette.filter((p) => p.command.startsWith(`${MOD}.`)).map((p) => p.command.slice(MOD.length + 1));

// Herdr 0.1.19's check of a mod's entry (defaults/frame/palette/main.js, modEntry): a title, a
// command, and for the mod's own "<mod>.<command>" no arguments; an app command only with
// arguments it takes. The palette skips an entry that fails, silently.
test("every palette entry passes Herdr's check, in one Agent Threads group, with no two alike", () => {
  expect(palette.length).toBeGreaterThanOrEqual(8);
  const seen = new Set();
  for (const p of palette) {
    expect(typeof p.title).toBe("string");
    expect(p.title.trim().length).toBeGreaterThan(0);
    expect(p.group).toBe("Agent Threads");
    if (p.words != null) expect(typeof p.words).toBe("string");
    if (p.command === "mod.open") expect(p.args).toEqual({ name: MOD });
    // An app command with arguments it takes (pane.split: direction, pane, argv, mod, props),
    // its required one given, and no target argument that is not a string.
    else if (p.command === "pane.split") expect(p.args).toEqual({ direction: "right", mod: MOD, props: { open: p.title === "Open Pinned" ? "pinned" : "inspector" } });
    else {
      expect(p.command.startsWith(`${MOD}.`)).toBe(true);
      expect(p.command.slice(MOD.length + 1).trim().length).toBeGreaterThan(0);
      expect(p.args ?? {}).toEqual({});
    }
    const id = `${p.command}:${JSON.stringify(p.args ?? {})}`;
    expect(seen.has(id)).toBe(false);
    seen.add(id);
  }
});

test("the palette opens the Chat for the focused agent with mod.open, which needs no pane open", () => {
  expect(palette.find((p) => p.command === "mod.open")?.title).toBe("Open Chat");
});

test("the palette names the Chat, the Inspector and Pinned first, then search, jump to latest, the outline and settings", () => {
  expect(palette.slice(0, 3).map((p) => p.title)).toEqual(["Open Chat", "Open Inspector", "Open Pinned"]);
  // The first three open from anywhere: mod.open, and pane.split with the mod's props.
  expect(palette.slice(0, 3).map((p) => p.command)).toEqual(["mod.open", "pane.split", "pane.split"]);
  for (const c of ["filter", "latest", "outline", "settings"]) expect(modCommands).toContain(c);
});

test("every mod command in the palette acts on a Chat with a session", async () => {
  for (const c of modCommands) {
    const { v, cx } = await pinPane("--extra", "6");
    v.debug = true;
    v.command(c, cx);
    expect([c, v.lastCommand?.acted]).toEqual([c, true]);
  }
});

const chat = (pane, terminal, focused = false) => ({ pane, mod: MOD, tab: "A", terminal: null, focused, follows: terminal });
const term = (pane, terminal, focused = false) => ({ pane, tab: "A", terminal, focused });
// The copies' view of the window: the panes, which Chat follows which terminal (threads.byTerminal),
// and the side panes (Pinned and Trajectory, threads.pinnedByTerminal and threads.trajByTerminal).
function takers(panes, { side = [], traj = {}, pinned = {}, name } = {}) {
  const byTerminal = Object.fromEntries(panes.filter((p) => p.follows).map((p) => [p.follows, { pane: p.pane }]));
  const sideIds = new Set(side);
  return panes.filter((p) => p.mod === MOD).filter((me) => commandTaker({ panes, me, byTerminal, trajByTerminal: traj, pinnedByTerminal: pinned, sideIds, side: sideIds.has(me.pane), name })).map((p) => p.pane);
}

test("a focused Threads pane takes the command, and no other copy does", () => {
  expect(takers([term("p1", "t1"), chat("p2", "t1"), term("p3", "t3"), chat("p4", "t3", true)])).toEqual(["p4"]);
});

test("with an agent's terminal focused, the Chat that follows that terminal takes it", () => {
  expect(takers([term("p1", "t1"), chat("p2", "t1"), term("p3", "t3", true), chat("p4", "t3")])).toEqual(["p4"]);
  expect(takers([term("p1", "t1", true), chat("p2", "t1"), term("p3", "t3"), chat("p4", "t3")])).toEqual(["p2"]);
});

test("with a terminal focused that no Chat follows, and two Chats, no copy takes it", () => {
  expect(takers([term("p1", "t1"), chat("p2", "t1"), term("p3", "t3"), chat("p4", "t3"), term("p5", "t5", true)])).toEqual([]);
});

test("with one Threads pane, it takes the command whatever has focus", () => {
  expect(takers([term("p1", "t1"), chat("p2", "t1"), term("p5", "t5", true)])).toEqual(["p2"]);
  expect(takers([term("p1", "t1"), chat("p2", "t1")])).toEqual(["p2"]);
});

test("with the focused terminal's Chat and its Trajectory open, the Chat takes it, not the Trajectory", () => {
  const panes = [term("p1", "t1", true), chat("p2", "t1"), { pane: "p6", mod: MOD, tab: "A", terminal: null }];
  expect(takers(panes, { side: ["p6"] })).toEqual(["p2"]);
});

// The Trajectory pane acts on its own moves and views only (ledgerAction), so with it focused
// the Chat's views go to the Chat of its terminal. Pin and copy stay, and do nothing there:
// the Trajectory's selection is not the Chat's (docs/usage.md).
test("with the Trajectory focused, the Chat's views go to its Chat and every other command stays", () => {
  const panes = [term("p1", "t1"), chat("p2", "t1"), { pane: "p6", mod: MOD, tab: "A", terminal: null, focused: true }, term("p3", "t3"), chat("p4", "t3")];
  const o = { side: ["p6"], traj: { t1: { pane: "p6" } } };
  for (const name of ["next", "latest", "trajectory", "settings", "keys", "copy", "pin"]) expect([name, takers(panes, { ...o, name })]).toEqual([name, ["p6"]]);
  for (const name of ["pinned", "filter", "outline", "outline:on", "agents"]) expect([name, takers(panes, { ...o, name })]).toEqual([name, ["p2"]]);
});

// Narrower than the split's least width, the Trajectory shows in the Chat's own pane, so the
// Chat is the focused pane and takes every command itself. Its views leave the Trajectory
// first, as its Chat button does: the search field and the outline are not drawn there.
test("with the Trajectory shown in the Chat's own pane, each of the Chat's views goes back to the Chat and acts", async () => {
  for (const c of TO_CHAT) {
    const { v, cx } = await pinPane("--extra", "6");
    v.debug = true;
    v.command("trajectory", cx);
    expect([c, v.traj, Boolean(v.trajPane)]).toEqual([c, true, false]);
    const before = { outline: v.outlined(), agents: Boolean(v.prefs.agentTurns) };
    v.command(c, cx);
    expect([c, v.lastCommand?.acted, v.traj]).toEqual([c, true, false]);
    if (c === "filter") expect(v.filtering).toBe(true);
    if (c === "outline") expect(v.outlined()).toBe(!before.outline);
    if (c === "agents") expect(Boolean(v.prefs.agentTurns)).toBe(!before.agents);
  }
});

test("with the Trajectory shown in the Chat's own pane, its own moves and views stay in it", async () => {
  for (const c of ["next", "latest", "settings", "keys"]) {
    const { v, cx } = await pinPane("--extra", "6");
    v.debug = true;
    v.command("trajectory", cx);
    v.command(c, cx);
    expect([c, v.traj]).toEqual([c, true]);
  }
});

// The Pinned column has no Trajectory of its own (action "trajectory" is false there), so
// with it focused the command goes to the Chat of its terminal, which opens it.
test("with the Pinned pane focused, Open Trajectory goes to its Chat and every other command stays", () => {
  const panes = [term("p1", "t1"), chat("p2", "t1"), { pane: "p7", mod: MOD, tab: "A", terminal: null, focused: true }, term("p3", "t3"), chat("p4", "t3")];
  const o = { side: ["p7"], pinned: { t1: { pane: "p7" } } };
  expect(takers(panes, { ...o, name: "trajectory" })).toEqual(["p2"]);
  for (const name of ["next", "latest", "pinned", "filter", "outline", "agents", "settings", "keys", "copy", "pin"]) expect([name, takers(panes, { ...o, name })]).toEqual([name, ["p7"]]);
});

test("with the Pinned pane focused and its Chat closed, the Pinned pane keeps Open Trajectory", () => {
  const panes = [term("p1", "t1"), { pane: "p7", mod: MOD, tab: "A", terminal: null, focused: true }, term("p3", "t3"), chat("p4", "t3")];
  expect(takers(panes, { side: ["p7"], pinned: { t1: { pane: "p7" } }, name: "trajectory" })).toEqual(["p7"]);
});
