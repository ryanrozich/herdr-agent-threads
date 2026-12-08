// bun test: the keys that reach the mod from anywhere in Herdr (Open Chat, Open Inspector).
// Herdr keeps keys in the person's keys.json only, so a copy made without ./install.sh has
// none until they are added: the key sheet and the settings card say so, and name the command
// palette's entry that does the same.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD_KEYS, chordLabel, keySheet, modKeyOf, modKeys } from "../mods/agent-threads/ui.js";
import { fixture, frame, H, pane, root, setup } from "./render-harness.js";

setup();

const MOD = "agent-threads";
const repoKeys = JSON.parse(readFileSync(join(root, "keys.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(root, "mods/agent-threads/mod.json"), "utf8"));
// keys() as Herdr answers it: a key with arguments is JSON text.
const listing = (file) => Object.entries(file).flatMap(([section, keys]) => Object.entries(keys).map(([k, a]) => ({ section, keys: k, action: typeof a === "string" ? a : JSON.stringify(a) })));
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("each key the mod expects from anywhere is in the repo's keys.json and has its palette entry", () => {
  const all = listing(repoKeys);
  for (const k of MOD_KEYS) {
    const b = all.find((x) => modKeyOf(x, MOD) === k.id);
    expect([k.id, b?.keys]).toEqual([k.id, k.chord]);
    expect(b.section).toBe("global");
    expect(manifest.palette.some((p) => p.title === k.title)).toBe(true);
  }
  // The mod's own section works only while the mod has the keyboard: not a key from anywhere.
  expect(modKeyOf({ section: `mod:${MOD}`, keys: "cmd-alt-i", action: `${MOD}.inspector` }, MOD)).toBe(null);
  expect(modKeyOf({ section: "global", keys: "cmd-t", action: "tab.new" }, MOD)).toBe(null);
  expect(modKeyOf({ section: "global", keys: "cmd-t", action: "{not json" }, MOD)).toBe(null);
  // Another mod's opener is not this one's, and the object form of mod.open is.
  expect(modKeyOf({ section: "global", keys: "cmd-e", action: "mod.open:editor" }, MOD)).toBe(null);
  expect(modKeyOf({ section: "terminal", keys: "f5", action: JSON.stringify({ command: "mod.open", args: { name: MOD } }) }, MOD)).toBe("chat");
});

test("a chord reads as words, with the Mac's names on a Mac", () => {
  expect(chordLabel("cmd-alt-i", true)).toBe("Cmd Opt I");
  expect(chordLabel("cmd-alt-i", false)).toBe("Super Alt I");
  expect(chordLabel("ctrl-shift-pagedown", false)).toBe("Ctrl Shift Pagedown");
  expect(chordLabel("ctrl--", false)).toBe("Ctrl -");
  expect(chordLabel("ctrl-k ctrl-s", false)).toBe("Ctrl K, Ctrl S");
});

test("with the keys in keys.json the sheet shows the person's own chords, and nothing is hinted", () => {
  const mine = { global: { "ctrl-shift-y": "mod.open:agent-threads", "cmd-alt-i": repoKeys.global["cmd-alt-i"], f6: repoKeys.global["cmd-alt-i"] } };
  const state = modKeys(listing(mine), { name: MOD, mac: true });
  expect(state.map((k) => [k.id, k.keys, k.hint])).toEqual([["chat", ["Ctrl Shift Y"], null], ["inspector", ["Cmd Opt I", "F6"], null]]);
  const group = keySheet("q", { herdr: state }).at(-1);
  expect(group).toEqual(["From anywhere in Herdr", [[["Ctrl Shift Y"], "Open the Chat"], [["Cmd Opt I", "F6"], "Open or close the Inspector"]]]);
});

test("a key that keys.json lacks is said to be unset, with the palette entry that does the same", () => {
  const state = modKeys(listing({ global: { "cmd-shift-t": "mod.open:agent-threads" } }), { name: MOD, mac: true });
  const ins = state.find((k) => k.id === "inspector");
  expect(ins.keys).toEqual([]);
  expect(ins.row).toBe('Open or close the Inspector: no key is set. Use "Open Inspector" in the command palette');
  expect(ins.hint).toBe('No key is set to open or close the Inspector. Use "Open Inspector" in the command palette, or add the key to Herdr\'s keys.json.');
  expect(state.find((k) => k.id === "chat").hint).toBe(null);
});

test("on a Herdr with no keys() the sheet shows the repo's chord and names the palette entry", () => {
  const state = modKeys(null, { name: MOD, mac: false });
  expect(state.map((k) => [k.keys, k.row, k.hint])).toEqual([
    [["Super Shift T"], 'Open the Chat, or "Open Chat" in the command palette', null],
    [["Super Alt I"], 'Open or close the Inspector, or "Open Inspector" in the command palette', null],
  ]);
  // No group when the sheet is asked for without them, as before.
  expect(keySheet("q").some(([g]) => g === "From anywhere in Herdr")).toBe(false);
});

test("the pane's key sheet and settings card say which keys are unset, read when each opens", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  // Herdr answers its own keys and none of the mod's.
  H.herdrKeys = [{ section: "global", keys: "cmd-t", action: "tab.new" }];
  v.action("settings", cx);
  let said = words(frame(v, cx));
  expect(said).toContain('No key is set to open the Chat. Use "Open Chat" in the command palette, or add the key to Herdr\'s keys.json.');
  expect(said).toContain('No key is set to open or close the Inspector. Use "Open Inspector" in the command palette, or add the key to Herdr\'s keys.json.');
  v.action("settings", cx);
  // The keys were added meanwhile: the sheet reads them again when it opens.
  H.herdrKeys = listing(repoKeys);
  v.action("keys", cx);
  said = words(frame(v, cx));
  expect(said).toContain("From anywhere in Herdr");
  expect(said).toContain("Open the Chat");
  expect(said).toContain("Super Shift T");
  expect(said.some((w) => w.includes("no key is set"))).toBe(false);
  v.action("keys", cx);
  v.action("settings", cx);
  expect(words(frame(v, cx)).some((w) => w.startsWith("No key is set"))).toBe(false);
  v.action("settings", cx);
  // A Herdr with no keys(): no hint on the card, and the palette entry on the sheet's row.
  H.herdrKeys = null;
  v.action("settings", cx);
  expect(words(frame(v, cx)).some((w) => w.startsWith("No key is set"))).toBe(false);
  v.action("settings", cx);
  v.action("keys", cx);
  expect(words(frame(v, cx))).toContain('Open the Chat, or "Open Chat" in the command palette');
});
