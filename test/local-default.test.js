// bun test: this computer's sessions are read through its own session server by default. With
// no settings file a pane starts the server here, reads its session through it and follows it
// by the server's pushes, and no read of the file by the pane's own reader comes first: the
// read waits for the settings, which say whether the server is wanted. "serverLocal": false in
// the settings keeps the pane on its own reader, with no server started. The switch on the
// settings card (now under Session server) turns it off and on, and Reset to defaults leaves it
// as it is. A settings file that does not parse reads as on too, unless its text still says
// false. The server is the real daemon in a home of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fixture, localMachine, ownOf, wsSockets, wsLog, settingsWrites, theme, H } from "./render-harness.js";
import { SETTINGS, cleanup, expected, hellos, localPane, onReader, onServer, serverCalls, settingsFile, settled, sleep, turnText, turnsOf, waitFor, written } from "./local-harness.js";
import { serverWanted, serverWantedIn } from "../mods/agent-threads/localsrv.js";

setup();
// After setup: settings.js imports Herdr's own module, which setup stands in for.
const { parseExtras } = await import("../mods/agent-threads/settings.js");
afterEach(cleanup);

const LABEL = "Read this computer's sessions through the server";
const tick = (cx, ms) => { for (const x of cx.everies) if (x.ms === ms) x.fn(cx); };
const localStarts = () => H.terminalStarts.filter((s) => s.on == null);

test("the settings say the server is wanted unless they hold false", () => {
  expect(serverWanted({})).toBe(true);
  expect(serverWanted({ serverLocal: true })).toBe(true);
  expect(serverWanted({ serverLocal: null })).toBe(true);
  expect(serverWanted({ serverLocal: "no" })).toBe(true);
  expect(serverWanted({ serverLocal: false })).toBe(false);
  // No file, an empty one, and one from before the switch: all on.
  for (const text of [null, "", "{}", '{"textSize": 15}']) expect(parseExtras(text).serverLocal).toBe(true);
  expect(parseExtras('{"serverLocal": false}').serverLocal).toBe(false);
  expect(parseExtras('{"serverLocal": true}').serverLocal).toBe(true);
  // A file that does not parse is never given to parseExtras (main.js applyExtras): its text
  // says on, unless it still holds the key as false.
  for (const text of ["{ nope", '{ "textSize": 15, }', '{ "serverLocal": true, }', '{ "serverLocal": "false", }', '{ "serverLocalX": false, "serverLocal": falsey }', null, ""]) expect(serverWantedIn(text)).toBe(true);
  for (const text of ['{ "serverLocal": false, }', '{"textSize": 15,, "serverLocal" :\n false}', '{ "serverLocal":false']) expect(serverWantedIn(text)).toBe(false);
});

// Whether the card draws the Session server switch on (its knob at its end).
function switchOn(v, cx) {
  v.width = 545; v.paneW = 573; v.rootH = 700;
  if (!v.settingsOpen) v.action("settings", cx);
  H.rec = [];
  v.settingsCard(theme);
  const c = H.rec;
  H.rec = null;
  return ownOf(c, "th-set-server").some((e) => e[0] === "justify_end");
}

test("a settings file that does not parse reads as the defaults: a pane opened on it reads its 8 turns through the server, and the card's switch is on", async () => {
  localMachine();
  H.recordFiles[SETTINGS] = '{ "textSize": 15, }\n';
  H.extractCalls = [];
  const file = fixture("--only", "8");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(typeof v.prefsError).toBe("string");
  expect(v.serverLocal).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  // The pane's own reader never read the file, and one server was started.
  expect(H.extractCalls).toEqual([]);
  expect(localStarts().length).toBe(1);
  expect(wsSockets.length).toBe(1);
  expect(switchOn(v, cx)).toBe(true);
  // The file is left as the person has it.
  expect(settingsWrites).toEqual([]);
  expect(H.recordFiles[SETTINGS]).toBe('{ "textSize": 15, }\n');
}, 60000);

test('a settings file that does not parse and still says "serverLocal": false starts no server, for a pane opened on it and for one that had read it whole', async () => {
  localMachine();
  settingsFile({ serverLocal: false, textSize: 15 });
  const f1 = fixture("--only", "3");
  const a = localPane(f1);
  expect(await waitFor(() => onReader(a.v))).toBe(true);
  expect(a.v.prefsError ?? null).toBeNull();
  // A hand edit leaves a comma too many: the file no longer parses.
  H.recordFiles[SETTINGS] = '{ "serverLocal": false, "textSize": 15, }\n';
  a.v.readPrefs(a.cx);
  expect(await waitFor(() => typeof a.v.prefsError === "string")).toBe(true);
  const b = localPane(fixture("--only", "6"));
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect(typeof b.v.prefsError).toBe("string");
  await sleep(300);
  expect([a.v.serverLocal, b.v.serverLocal]).toEqual([false, false]);
  expect(onReader(a.v) && onReader(b.v)).toBe(true);
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
  expect(wsSockets.length).toBe(0);
  expect(switchOn(b.v, b.cx)).toBe(false);
}, 60000);

test("a pane on its own reader moves to the server, its 3 turns shown throughout, when the file that said false no longer parses and no longer says so", async () => {
  localMachine();
  settingsFile({ serverLocal: false });
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v))).toBe(true);
  expect(localStarts()).toEqual([]);
  let least = 3;
  H.recordFiles[SETTINGS] = '{ "textSize": 15, }\n';
  v.readPrefs(cx);
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onServer(v); }, 30000)).toBe(true);
  expect(typeof v.prefsError).toBe("string");
  expect(v.serverLocal).toBe(true);
  expect(least).toBe(3);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(localStarts().length).toBe(1);
}, 60000);

test("with no settings file, a local session of 8 turns comes through the session server, and no local read of the file is started first", async () => {
  localMachine();
  H.extractCalls = [];
  const file = fixture("--only", "8");
  const { v } = localPane(file);
  // The first turns the pane holds are the server's: seen at every look until it has settled.
  let ownFirst = false;
  expect(await waitFor(() => { const s = v.current(); if (s?.turns.length && s.srv !== true) ownFirst = true; return onServer(v); })).toBe(true);
  expect(H.recordFiles[SETTINGS]).toBeUndefined();
  expect(v.serverLocal).toBe(true);
  expect(v.current().turns.length).toBe(8);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
  expect(ownFirst).toBe(false);
  // The pane's own reader made no call for the file, before or after.
  expect(H.extractCalls).toEqual([]);
  expect(written("turns").length).toBeGreaterThan(0);
  expect(localStarts().map((s) => s.argv.slice(-1))).toEqual([["--daemon"]]);
  expect(wsSockets.length).toBe(1);
  // Reading by default writes nothing to the settings.
  expect(settingsWrites).toEqual([]);
  // And it follows: a turn written now comes through the same link.
  appendFileSync(file, turnText(300));
  expect(await waitFor(() => settled(v) && v.current().turns.length === 9)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(H.extractCalls).toEqual([]);
  expect(wsSockets.length).toBe(1);
}, 60000);

test('with "serverLocal": false no server is started and the pane reads with its own reader', async () => {
  localMachine();
  settingsFile({ serverLocal: false });
  H.extractCalls = [];
  const file = fixture("--only", "8");
  const { v } = localPane(file);
  expect(await waitFor(() => onReader(v))).toBe(true);
  expect(v.serverLocal).toBe(false);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().turns.length).toBe(8);
  expect(v.current().error ?? null).toBeNull();
  expect(H.extractCalls.length).toBeGreaterThan(0);
  // Nothing was asked of this computer about a server, nothing started, no link opened.
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
  expect(wsSockets.length).toBe(0);
  expect(wsLog).toEqual([]);
  expect(globalThis.__agentThreadsWindow?.ws ?? null).toBeNull();
}, 60000);

test("a read waits for the settings: nothing is read, and nothing asked of a server, until they are in", async () => {
  localMachine();
  settingsFile({ serverLocal: false });
  let release;
  H.settingsWait = new Promise((r) => { release = r; });
  H.extractCalls = [];
  const file = fixture("--only", "3");
  const { v } = localPane(file);
  expect(await waitFor(() => v.readHeld === true && !v.resolving)).toBe(true);
  await sleep(200);
  expect(v.prefsLoaded ?? false).toBe(false);
  expect(v.reading ?? false).toBe(false);
  expect(v.current().turns.length).toBe(0);
  expect(H.extractCalls).toEqual([]);
  expect(serverCalls()).toEqual([]);
  // The settings come (they say no): the held read starts, with the pane's own reader.
  release();
  expect(await waitFor(() => onReader(v))).toBe(true);
  expect(v.readHeld).toBe(false);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
}, 60000);

test("settings that have not come after the 1 s timer do not hold the read: the pane reads with its own reader, and moves to the server once they say so, its turns shown throughout", async () => {
  localMachine();
  let release;
  H.settingsWait = new Promise((r) => { release = r; });
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => v.readHeld === true && !v.resolving)).toBe(true);
  expect(v.current().turns.length).toBe(0);
  // The 1 s timer: the read no longer waits.
  tick(cx, 1000);
  expect(v.prefsLate).toBe(true);
  expect(await waitFor(() => { const s = v.current(); return Boolean(s?.loaded && !v.reading); })).toBe(true);
  expect(v.current().srv ?? false).toBe(false);
  const shown = turnsOf(v.current());
  expect(shown).toEqual(expected(file));
  expect(serverCalls()).toEqual([]);
  // The settings come, with nothing against the server: the pane moves to it, and never shows
  // fewer turns on the way.
  let least = shown.length;
  release();
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onServer(v); }, 30000)).toBe(true);
  expect(least).toBe(shown.length);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
}, 60000);

test("the card has the switch under Session server, on by default, and it turns the server off and on again", async () => {
  localMachine();
  H.keepSettings = true;
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const card = () => {
    v.width = 545; v.paneW = 573; v.rootH = 700;
    if (!v.settingsOpen) v.action("settings", cx);
    H.rec = [];
    v.settingsCard(theme);
    const c = H.rec;
    H.rec = null;
    return c;
  };
  const strs = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  const on = card();
  expect(strs(on)).toContain("Session server");
  expect(strs(on)).not.toContain("Beta");
  expect(strs(on).indexOf(LABEL)).toBeGreaterThan(strs(on).indexOf("Session server"));
  // The switch's knob sits at its end when it is on.
  expect(ownOf(on, "th-set-server").some((e) => e[0] === "justify_end")).toBe(true);
  expect(localStarts().length).toBe(1);
  // Off: written as false, the link let go, and the pane on its own reader with its turns.
  const shown = turnsOf(v.current());
  let least = shown.length;
  v.action("serverLocal", cx);
  expect(v.serverLocal).toBe(false);
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onReader(v) && settingsWrites.length > 0; })).toBe(true);
  expect(JSON.parse(settingsWrites.at(-1)).serverLocal).toBe(false);
  expect(least).toBe(shown.length);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(globalThis.__agentThreadsWindow?.ws ?? null).toBeNull();
  expect(ownOf(card(), "th-set-server").some((e) => e[0] === "justify_end")).toBe(false);
  // On again: written as true, and the pane is taken back by the server, its turns shown.
  const writes = settingsWrites.length;
  v.action("serverLocal", cx);
  expect(v.serverLocal).toBe(true);
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onServer(v) && settingsWrites.length > writes; }, 30000)).toBe(true);
  expect(JSON.parse(settingsWrites.at(-1)).serverLocal).toBe(true);
  expect(least).toBe(shown.length);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
}, 90000);

test("Reset to defaults leaves the switch as it is, off or on", async () => {
  localMachine();
  H.keepSettings = true;
  settingsFile({ serverLocal: false, textSize: 15 });
  const file = fixture("--only", "3");
  const off = localPane(file);
  expect(await waitFor(() => onReader(off.v))).toBe(true);
  expect(off.v.prefs.textSize).toBe(15);
  off.v.action("resetSettings", off.cx);
  expect(await waitFor(() => settingsWrites.length > 0 && !off.v.prefsSaving)).toBe(true);
  const after = JSON.parse(settingsWrites.at(-1));
  expect(after.serverLocal).toBe(false);
  expect(after.textSize).not.toBe(15);
  expect(off.v.serverLocal).toBe(false);
  await sleep(300);
  expect(onReader(off.v)).toBe(true);
  expect(serverCalls()).toEqual([]);
  expect(localStarts()).toEqual([]);
}, 60000);

test("Reset to defaults with the switch never touched writes no serverLocal, and the pane stays on the server", async () => {
  localMachine();
  H.keepSettings = true;
  settingsFile({ textSize: 15 });
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const asked = hellos();
  v.action("resetSettings", cx);
  expect(await waitFor(() => settingsWrites.length > 0 && !v.prefsSaving)).toBe(true);
  expect(Object.hasOwn(JSON.parse(settingsWrites.at(-1)), "serverLocal")).toBe(false);
  await sleep(300);
  expect(onServer(v)).toBe(true);
  expect(v.serverLocal).toBe(true);
  expect(hellos()).toBe(asked);
  expect(localStarts().length).toBe(1);
}, 60000);
