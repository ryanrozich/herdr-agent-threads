// bun test: the settings card's Keybindings section, on the render harness: the chord each of the mod's
// keys has, and a key set, changed or cleared there, in a keys.json that Herdr reads again.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, fixture, frame, H, pane, recordFiles, root, setup } from "./render-harness.js";

setup();

const PATH = `${app}/keys.json`;
const repo = JSON.parse(readFileSync(join(root, "keys.json"), "utf8"));
// Past any holdRead, which is for the mod's own reads.
let under = null;
const file = () => (under ?? H.recordFiles)[PATH] ?? null;
// keys() as Herdr answers it, from the file as it is then; its own shipped keys, which are not the
// person's, when it cannot read the file.
const SHIPPED = [{ section: "global", keys: "cmd-t", action: "tab.new" }];
const herdr = () => {
  try { return Object.entries(JSON.parse(file())).flatMap(([section, keys]) => Object.entries(keys).map(([k, a]) => ({ section, keys: k, action: typeof a === "string" ? a : JSON.stringify(a) }))); } catch { return SHIPPED; }
};
// While a read is held (holdRead) its work cannot finish, so what is under way is given time instead.
let held = 0;
const settle = async (cx) => { if (held) { await new Promise((r) => setTimeout(r)); return; } for (let i = 0; i < 4; i++) { const p = cx.pending; cx.pending = []; await Promise.all(p); } };
// The card open on a keys.json with this text.
async function card(text, os = "macos") {
  const { v, cx } = await pane(fixture("--only", "2"));
  H.hostPlatform = os;
  recordFiles[PATH] = text;
  H.herdrKeys = herdr;
  cx.pending = [];
  v.action("settings", cx);
  await settle(cx);
  const calls = () => frame(v, cx);
  return {
    v, cx,
    said: () => calls().filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).concat(calls().filter((e) => e[0] === "children" && Array.isArray(e[1])).flatMap((e) => e[1].filter((x) => typeof x === "string"))),
    ids: () => calls().filter((e) => e[0] === "id").map((e) => e[1]),
    press: async (id) => {
      const c = calls();
      const at = c.findIndex((e) => e[0] === "id" && e[1] === id);
      const on = c.slice(at + 1).find((e) => e[0] === "on_click");
      expect([id, at >= 0 && Boolean(on)]).toEqual([id, true]);
      on[1]({}, { ...cx, stop_propagation() {} });
      await settle(cx);
    },
    type: (s) => { v.keyInput.set_value(s); v.keyInput.handlers.change({}, cx); },
    enter: async () => { v.keyInput.handlers.submit({}, cx); await settle(cx); },
  };
}
// The next read of keys.json waits until the function given back is called, and then says `as`, or
// what the file has by then.
function holdRead(as = null) {
  const files = H.recordFiles;
  under = files;
  let go;
  let first = true;
  const wait = new Promise((r) => { go = r; });
  H.recordFiles = new Proxy(files, { get(o, k) { if (k !== PATH || !first) return o[k]; first = false; H.recordFiles = files; under = null; return wait.then(() => as ?? o[k]); } });
  held++;
  return async (cx) => { held--; go(); await settle(cx); };
}
const text = (o) => `${JSON.stringify(o, null, 2)}\n`;
const CHAT = { global: { "cmd-t": "tab.new", "cmd-shift-t": "mod.open:agent-threads" } };

test("the card shows the chord each key has, and says which is not set", async () => {
  const c = await card(text(CHAT));
  const said = c.said();
  expect(said).toContain("Open Chat");
  expect(said).toContain("Cmd Shift T");
  expect(said).toContain("Open Inspector");
  expect(said.filter((w) => w === "not set").length).toBe(1);
  expect(said).toContain('Use "Open Inspector" in the command palette, or set a key.');
});

test("a chord typed for a key with none is saved, and the card shows it at once", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-inspector");
  c.type("cmd-alt-i");
  await c.enter();
  const after = JSON.parse(file());
  expect(after.global).toEqual({ ...CHAT.global, "cmd-alt-i": repo.global["cmd-alt-i"] });
  expect(c.said()).toContain("Cmd Opt I");
  expect(c.said()).not.toContain("not set");
  // The field is gone and the keyboard is the pane's again.
  expect(c.ids()).not.toContain("th-key-field");
  expect(c.v.fieldFocused).toBe(null);
});

test("changing a key takes its old chord away", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  expect(c.v.keyInput.value()).toBe("cmd-shift-t");
  c.type("Ctrl Shift Y");
  await c.press("th-key-save");
  expect(file()).toBe(text(CHAT).replace("cmd-shift-t", "ctrl-shift-y"));
  expect(c.said()).toContain("Ctrl Shift Y");
  expect(c.said()).not.toContain("Cmd Shift T");
});

test("a chord that runs something else is asked about, and keys.json changes only on Replace", async () => {
  const was = text({ global: { ...CHAT.global, "cmd-alt-i": "pane.zoom" } });
  const c = await card(was);
  await c.press("th-key-inspector");
  c.type("cmd-alt-i");
  await c.enter();
  expect(c.said()).toContain("Cmd Opt I already runs pane.zoom. Replace it?");
  expect(file()).toBe(was);
  // Typing another chord takes the question back: Enter asks about that one, on its own.
  c.type("cmd-t");
  expect(c.said()).not.toContain("Cmd Opt I already runs pane.zoom. Replace it?");
  await c.enter();
  expect(c.said()).toContain("Cmd T already runs tab.new. Replace it?");
  expect(file()).toBe(was);
  c.type("cmd-alt-i");
  await c.enter();
  await c.press("th-key-save");
  expect(JSON.parse(file()).global["cmd-alt-i"]).toEqual(repo.global["cmd-alt-i"]);
});

test("clearing a key removes it, and the card names the palette's entry", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat-clear");
  expect(JSON.parse(file())).toEqual({ global: { "cmd-t": "tab.new" } });
  expect(c.said()).toContain('Use "Open Chat" in the command palette, or set a key.');
});

test("a keys.json that cannot be read is left as it is, and no change is offered", async () => {
  const was = '{ "global": { "cmd-t": "tab.new", } }';
  const c = await card(was);
  expect(c.said()).toContain("Herdr's keys.json is not there or cannot be read, so no key can be changed here.");
  for (const id of ["th-key-chat", "th-key-inspector", "th-key-chat-clear"]) expect(c.ids()).not.toContain(id);
  // Herdr answers with keys that are not the person's then, so no chord is shown, nor "not set".
  expect(c.said()).not.toContain("not set");
  expect(file()).toBe(was);
});

test("a file that breaks, or changes, while the field is open is never written over", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  recordFiles[PATH] = "{ half an edit";
  await c.enter();
  expect(file()).toBe("{ half an edit");
  expect(c.said().some((w) => w.includes("cannot be read"))).toBe(true);
  // An edit by hand between the read and the write is kept: the change goes on top of it.
  recordFiles[PATH] = text(CHAT);
  const read = H.recordFiles;
  let first = true;
  H.recordFiles = new Proxy(read, { get(o, k) { const v = o[k]; if (k === PATH && first && typeof v === "string") { first = false; o[k] = text({ global: { ...CHAT.global, f9: "tab.next" } }); } return v; } });
  await c.enter();
  H.recordFiles = read;
  expect(JSON.parse(file())).toEqual({ global: { "cmd-t": "tab.new", "ctrl-shift-y": "mod.open:agent-threads", f9: "tab.next" } });
});

test("Esc in the field closes the field and not the card, with nothing changed", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  c.v.key({ key: "escape", keystroke: "escape", modifiers: {} }, { ...c.cx, stop_propagation() {} });
  expect(c.ids()).not.toContain("th-key-field");
  expect(c.v.settingsOpen).toBe(true);
  expect(c.v.fieldFocused).toBe(null);
  expect(file()).toBe(text(CHAT));
  // A wrong chord is named, and nothing is written.
  await c.press("th-key-chat");
  c.type("t");
  await c.enter();
  expect(c.said()).toContain("Add Cmd, Ctrl or Alt, or the key stops typing everywhere in Herdr.");
  expect(file()).toBe(text(CHAT));
});

test("Tab reaches Change, Clear and the open field's controls, and the ring goes back when the field closes", async () => {
  const c = await card(text(CHAT));
  frame(c.v, c.cx);
  const stops = () => { frame(c.v, c.cx); return c.v.cardStops.map((s) => s.id).filter((id) => id.startsWith("th-key-")); };
  expect(stops()).toEqual(["th-key-chat", "th-key-chat-clear", "th-key-inspector"]);
  c.v.cardRing = "th-key-chat";
  c.v.action("ring:press", c.cx);
  expect(stops()).toEqual(["th-key-chat", "th-key-chat-clear", "th-key-field", "th-key-save", "th-key-cancel", "th-key-inspector"]);
  expect(c.v.cardRing).toBe("th-key-field");
  c.v.closeKeyEdit();
  expect(c.v.cardRing).toBe("th-key-chat");
});

test("on a Herdr whose mods cannot read the keys the Keybindings section has the Quote key alone", async () => {
  const c = await card(text(CHAT));
  // With them, the quote key follows the two keys, in the same section.
  const all = c.said();
  const at = ["Links", "Link rules", "Keybindings", "Open Chat", "Open Inspector", "Quote key", "File"].map((x) => all.indexOf(x));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  c.v.action("settings", c.cx);
  H.herdrKeys = null;
  c.v.action("settings", c.cx);
  const said = c.said();
  expect(said.slice(said.indexOf("Keybindings"), said.indexOf("File"))).toEqual(["Keybindings", "Quote key"]);
  expect(c.said()).not.toContain("Open Chat");
  expect(c.said()).not.toContain("Open Inspector");
  expect(c.ids()).not.toContain("th-key-chat");
});

test("on a Herdr that cannot read a key with arguments Open Inspector is not set, so keys.json stays readable", async () => {
  const c = await card(text(CHAT));
  H.herdrVersion = "0.1.12";
  await c.press("th-key-inspector");
  c.type("cmd-alt-i");
  await c.enter();
  expect(c.said()).toContain("Herdr 0.1.13 or newer is needed to set this key.");
  expect(file()).toBe(text(CHAT));
});

test("Replace answers only what was asked: a file that changed since is asked about again", async () => {
  const with_ = (action) => text({ global: { ...CHAT.global, "cmd-alt-i": action } });
  const c = await card(with_("pane.zoom"));
  await c.press("th-key-inspector");
  c.type("cmd-alt-i");
  await c.enter();
  // Enter again asks again: only Replace answers.
  await c.enter();
  expect(file()).toBe(with_("pane.zoom"));
  recordFiles[PATH] = with_("tab.close");
  await c.press("th-key-save");
  expect(file()).toBe(with_("tab.close"));
  expect(c.said()).toContain("Cmd Opt I already runs tab.close. Replace it?");
  await c.press("th-key-save");
  expect(JSON.parse(file()).global["cmd-alt-i"]).toEqual(repo.global["cmd-alt-i"]);
});

test("Esc on a button beside the open field closes the field and not the card", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.v.fieldFocused = null; // the ring has moved on to Save
  c.v.action("escape", c.cx);
  expect([c.v.keyEdit, c.v.settingsOpen]).toEqual([null, true]);
  c.v.action("escape", c.cx);
  expect(c.v.settingsOpen).toBe(false);
});

test("closing the card drops the open field, and the keyboard goes back to the pane with it", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  let focused = 0;
  const { focus } = c.v.h;
  c.v.h.focus = () => { focused++; };
  c.v.closeKeyEdit();
  c.v.h.focus = focus;
  expect(focused).toBe(1);
  await c.press("th-key-chat");
  c.v.action("settings", c.cx);
  c.v.action("settings", c.cx);
  await settle(c.cx);
  expect(c.ids()).toContain("th-key-chat");
  expect(c.ids()).not.toContain("th-key-field");
});

test("a write that fails is said, in the field for a save and under the row for a clear", async () => {
  const c = await card(text(CHAT));
  // Every read finds the file changed since: Herdr refuses each write.
  const read = H.recordFiles;
  let n = 0;
  H.recordFiles = new Proxy(read, { get(o, k) { const v = o[k]; if (k === PATH && typeof v === "string") o[k] = `${text(CHAT)}${" ".repeat(++n)}`; return v; } });
  try {
    await c.press("th-key-chat-clear");
    expect(c.said().some((w) => w.startsWith("keys.json could not be changed: stale snapshot"))).toBe(true);
    await c.press("th-key-chat");
    c.type("ctrl-shift-y");
    await c.enter();
    expect(c.ids()).toContain("th-key-field");
    expect(c.said().some((w) => w.startsWith("keys.json could not be changed: stale snapshot"))).toBe(true);
  } finally { H.recordFiles = read; }
  expect(JSON.parse(file())).toEqual(CHAT);
});

test("a key with two chords shows both, and the field says that the new one takes their place", async () => {
  const c = await card(text({ global: { ...CHAT.global, f6: "mod.open:agent-threads" } }));
  await c.press("th-key-chat");
  expect(c.said().some((w) => w.endsWith("It takes the place of Cmd Shift T and F6."))).toBe(true);
});

test("on Linux a chord is read as Linux has it: no Shift with a sign, and secondary is Ctrl", async () => {
  const c = await card(text({ global: { ...CHAT.global, "secondary-shift-y": "pane.zoom" } }), "linux");
  await c.press("th-key-chat");
  c.type("ctrl-shift-1");
  await c.enter();
  expect(c.said().some((w) => w.startsWith('Shift with "1" gives another character.'))).toBe(true);
  c.type("ctrl-shift-y");
  await c.enter();
  expect(c.said()).toContain("Ctrl Shift Y already runs pane.zoom. Replace it?");
});

test("a key written with a capital is shown and opened with its Shift, so Enter alone does not change it", async () => {
  const was = text({ global: { "cmd-T": "mod.open:agent-threads" } });
  const c = await card(was);
  expect(c.said()).toContain("Cmd Shift T");
  await c.press("th-key-chat");
  expect(c.v.keyInput.value()).toBe("cmd-shift-t");
  await c.enter();
  expect(JSON.parse(file())).toEqual({ global: { "cmd-shift-t": "mod.open:agent-threads" } });
});

test("a pane closed while the file is read does nothing with the answer", async () => {
  const c = await card(text(CHAT));
  let told = 0;
  const cx = { ...c.cx, pending: [], notify: () => { told++; } };
  cx.spawn = (f) => { const p = f(cx); cx.pending.push(p); return p; };
  recordFiles[PATH] = "{ half an edit";
  c.v.readKeysFile(cx);
  c.v.forgotten = true;
  await settle(cx);
  expect([told, c.v.keysUnread]).toEqual([0, false]);
});

test("an error while the change is worked out is said under the field, which goes on working", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-inspector");
  // Where the change is worked out, not where the file is read: that has its own words.
  const stringify = JSON.stringify;
  JSON.stringify = () => { throw new Error("made up"); };
  try {
    c.type("cmd-alt-i");
    await c.enter();
  } finally { JSON.stringify = stringify; }
  expect(c.said().some((w) => w.startsWith("keys.json could not be changed: made up"))).toBe(true);
  expect(file()).toBe(text(CHAT));
  expect(c.v.keyEdit.busy).toBe(false);
  await c.enter();
  expect(JSON.parse(file()).global["cmd-alt-i"]).toBeTruthy();
});

test("a slow read from an earlier opening of the card does not count over a newer one", async () => {
  const c = await card(text(CHAT));
  c.v.action("settings", c.cx);
  const release = holdRead("{ half an edit");
  c.v.action("settings", c.cx);
  c.v.action("settings", c.cx);
  c.v.action("settings", c.cx);
  await settle(c.cx);
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  await release(c.cx);
  expect(c.v.keysUnread).toBe(false);
  expect(c.ids()).toContain("th-key-field");
  expect(c.v.keyInput.value()).toBe("ctrl-shift-y");
});

test("Clear pressed while a save is under way is done after it", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  const release = holdRead();
  await c.press("th-key-save");
  await c.press("th-key-chat-clear");
  expect(file()).toBe(text(CHAT));
  await release(c.cx);
  expect(JSON.parse(file())).toEqual({ global: { "cmd-t": "tab.new" } });
  expect(c.said().filter((w) => w === "not set").length).toBe(2);
});

test("the other key saved while a save is under way is saved after it, and both are set", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  const release = holdRead();
  await c.press("th-key-save");
  await c.press("th-key-inspector");
  c.type("cmd-alt-i");
  await c.press("th-key-save");
  await release(c.cx);
  expect(JSON.parse(file()).global).toEqual({ "cmd-t": "tab.new", "ctrl-shift-y": "mod.open:agent-threads", "cmd-alt-i": repo.global["cmd-alt-i"] });
  expect(c.ids()).not.toContain("th-key-field");
});

test("a save that ends does not close a field opened again on the same key, and what is typed there stays", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-shift-y");
  const release = holdRead();
  await c.press("th-key-save");
  await c.press("th-key-cancel");
  await c.press("th-key-chat");
  c.type("ctrl-shift-z");
  await release(c.cx);
  expect(JSON.parse(file()).global["ctrl-shift-y"]).toBe("mod.open:agent-threads");
  expect(c.ids()).toContain("th-key-field");
  expect(c.v.keyInput.value()).toBe("ctrl-shift-z");
  await c.enter();
  expect(JSON.parse(file()).global).toEqual({ "cmd-t": "tab.new", "ctrl-shift-z": "mod.open:agent-threads" });
});

test("a word every object has, typed as a key, is named as no key", async () => {
  const c = await card(text(CHAT));
  await c.press("th-key-chat");
  c.type("ctrl-constructor");
  await c.enter();
  expect(c.said()).toContain('There is no key named "constructor".');
  expect(file()).toBe(text(CHAT));
});
