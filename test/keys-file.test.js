// bun test: one of the mod's keys set, changed or cleared in the text of a person's keys.json
// (keysfile.js). The file is theirs: every line but the key's own stays as it was, to the byte.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseChord, planKey } from "../mods/agent-threads/keysfile.js";

const repo = JSON.parse(readFileSync(join(import.meta.dir, "..", "keys.json"), "utf8"));
const INSPECTOR = JSON.stringify(repo.global["cmd-alt-i"]);
const lines = (s) => s.split("\n");

const FILE = `{
  "global": {
    "cmd-t": "tab.new",

    "cmd-shift-t": "mod.open:agent-threads",
      "ctrl-shift-r": {"command": "layout.resize", "args": {"id": "sidebar", "px": 240}},
    "cmd-d":    "pane.split:right"
  },
  "terminal": { "ctrl-left": "send:\\u001bb", "ctrl-1": "terminal" },
  "mod:editor": { "ctrl-s": "editor.save" }
}
`;

test("a new key goes in after the last one of its section, and every other line stays as it was", () => {
  const { text } = planKey(FILE, "inspector", "cmd-alt-i");
  const want = lines(FILE);
  want.splice(6, 1, '    "cmd-d":    "pane.split:right",', `    "cmd-alt-i": ${INSPECTOR}`);
  // The Inspector's second entry, for a Threads pane, as the repo's keys.json has it.
  want.splice(want.indexOf('  "mod:editor": { "ctrl-s": "editor.save" }'), 1, '  "mod:editor": { "ctrl-s": "editor.save" },', '  "mod:agent-threads": {', '    "cmd-alt-i": "agent-threads.inspector"', "  }");
  expect(lines(text)).toEqual(want);
  const after = JSON.parse(text);
  expect(after.global["cmd-alt-i"]).toEqual(repo.global["cmd-alt-i"]);
  expect(after["mod:agent-threads"]).toEqual(repo["mod:agent-threads"]);
});

test("a changed key is renamed where it stands, so its old chord is gone and nothing else moved", () => {
  const { text } = planKey(FILE, "chat", "ctrl-shift-y");
  expect(text).toBe(FILE.replace('"cmd-shift-t"', '"ctrl-shift-y"'));
});

test("a changed key keeps the action the person wrote for it, and the Inspector's key in a Threads pane follows", () => {
  const own = `{"global": {"cmd-alt-i": {"command": "pane.split", "args": {"direction": "down", "mod": "agent-threads", "props": {"open": "inspector"}}}}, "mod:agent-threads": {"cmd-alt-i": "agent-threads.inspector", "x": "agent-threads.next"}}\n`;
  expect(planKey(own, "inspector", "cmd-shift-i").text).toBe(own.replaceAll('"cmd-alt-i"', '"cmd-shift-i"'));
});

test("a cleared key takes its own line with it, first, in the middle, last or alone in its section", () => {
  expect(planKey(FILE, "chat", null).text).toBe(FILE.replace('    "cmd-shift-t": "mod.open:agent-threads",\n', ""));
  const at = (body) => `{\n  "global": {\n${body}\n  }\n}\n`;
  const open = '    "cmd-shift-t": "mod.open:agent-threads"';
  const tab = '    "cmd-t": "tab.new"';
  expect(planKey(at(`${open},\n${tab}`), "chat", null).text).toBe(at(tab));
  expect(planKey(at(`${tab},\n${open}`), "chat", null).text).toBe(at(tab));
  expect(planKey(at(open), "chat", null).text).toBe('{\n  "global": {}\n}\n');
  // Blank lines around it stay, and so do keys that share its line.
  const mid = at(`${tab},\n\n${open},\n\n      "cmd-d": "pane.zoom"`);
  expect(planKey(mid, "chat", null).text).toBe(at(`${tab},\n\n\n      "cmd-d": "pane.zoom"`));
  expect(planKey(at(`${tab}, "cmd-shift-t": "mod.open:agent-threads",\n      "cmd-d": "pane.zoom"`), "chat", null).text).toBe(at(`${tab},\n      "cmd-d": "pane.zoom"`));
  expect(planKey(at(`    "cmd-shift-t": "mod.open:agent-threads", "cmd-t": "tab.new"`), "chat", null).text).toBe(at(tab));
  expect(planKey(at(`${tab},\n${open}, "cmd-d": "pane.zoom"`), "chat", null).text).toBe(at(`${tab},\n    "cmd-d": "pane.zoom"`));
  expect(planKey(`{"global": {"cmd-shift-t": "mod.open:agent-threads",\n    "a": "tab.new"}}`, "chat", null).text).toBe(`{"global": {\n    "a": "tab.new"}}`);
  // Set again in the section left empty.
  expect(planKey('{\n  "global": {}\n}\n', "chat", "cmd-shift-t").text).toBe(at(open));
});

test("every chord a key had goes when it is changed or cleared, in every section that reaches it", () => {
  const two = JSON.stringify({ global: { "cmd-shift-t": "mod.open:agent-threads", f6: "mod.open:agent-threads", "cmd-t": "tab.new" }, terminal: { f7: { command: "mod.open", args: { name: "agent-threads" } } } }, null, 2);
  expect(JSON.parse(planKey(two, "chat", "ctrl-shift-y").text)).toEqual({ global: { "ctrl-shift-y": "mod.open:agent-threads", "cmd-t": "tab.new" }, terminal: {} });
  expect(JSON.parse(planKey(two, "chat", null).text)).toEqual({ global: { "cmd-t": "tab.new" }, terminal: {} });
  // Set to one of its own: that one stays where it is.
  expect(JSON.parse(planKey(two, "chat", "f6").text)).toEqual({ global: { f6: "mod.open:agent-threads", "cmd-t": "tab.new" }, terminal: {} });
});

// The change made after what it asked about was agreed to.
const agree = (text, id, chord, o = {}) => planKey(text, id, chord, { ...o, agreed: planKey(text, id, chord, o).token });

test("the Inspector set and then cleared gives back the file as it was", () => {
  expect(planKey(planKey(FILE, "inspector", "cmd-alt-i").text, "inspector", null).text).toBe(FILE);
});

test("a chord that already does something is asked about, and only an answer to that question takes it", () => {
  const taken = FILE.replace('"cmd-d":    "pane.split:right"', '"cmd-alt-i": "pane.zoom"');
  const q = planKey(taken, "inspector", "cmd-alt-i");
  expect([q.ask, q.why, q.text]).toEqual(["runs pane.zoom", null, undefined]);
  const after = JSON.parse(planKey(taken, "inspector", "cmd-alt-i", { agreed: q.token }).text);
  expect(after.global["cmd-alt-i"]).toEqual(repo.global["cmd-alt-i"]);
  expect(Object.values(after.global)).not.toContain("pane.zoom");
  // The file changed since: the chord does something else now, so the old answer does not cover it.
  const since = planKey(taken.replace("pane.zoom", "tab.close"), "inspector", "cmd-alt-i", { agreed: q.token });
  expect([since.ask, since.text]).toEqual(["runs tab.close", undefined]);
  const ctrl = planKey(FILE, "chat", "ctrl-c");
  expect(planKey(FILE.replace("cmd-d", "ctrl-c"), "chat", "ctrl-c", { agreed: ctrl.token }).ask).toBe("runs pane.split:right");
  // An action with arguments, and the mod's other key.
  expect(planKey(FILE, "inspector", "ctrl-shift-r").ask).toBe("runs layout.resize");
  expect(planKey(FILE.replace("cmd-shift-t", "shift-cmd-t"), "inspector", "cmd-shift-t").ask).toBe("runs Open Chat");
});

test("a chord written another way is the same key: order, super, win, secondary, capitals and shifted signs", () => {
  const has = (key) => JSON.stringify({ global: { [key]: "pane.zoom" } });
  for (const key of ["alt-cmd-i", "super-alt-i", "win-alt-i", "secondary-alt-i", "CMD-alt-i"]) expect([key, planKey(has(key), "inspector", "cmd-alt-i").ask]).toEqual([key, "runs pane.zoom"]);
  expect(planKey(has("cmd-T"), "chat", "cmd-shift-t").ask).toBe("runs pane.zoom");
  expect(planKey(has("cmd-shift-]"), "chat", "cmd-}").ask).toBe("runs pane.zoom");
  // Cmd Opt Shift I is another key than Cmd Opt I, and off a Mac secondary is Ctrl.
  expect(JSON.parse(planKey(has("cmd-alt-I"), "inspector", "cmd-alt-i").text).global["cmd-alt-I"]).toBe("pane.zoom");
  expect(planKey(has("secondary-shift-t"), "chat", "ctrl-shift-t", { mac: false }).ask).toBe("runs pane.zoom");
  expect(planKey(has("secondary-shift-t"), "chat", "cmd-shift-t", { mac: false }).ask).toBe(undefined);
  expect(planKey(has("cmd-shift-ö"), "chat", "cmd-shift-ö").ask).toBe("runs pane.zoom");
  expect(planKey(has("cmd-Ö"), "chat", "cmd-shift-ö").ask).toBe("runs pane.zoom");
  expect(planKey(has("cmd-Ö"), "chat", "cmd-ö").ask).toBe(undefined);
  // Two spellings of one chord are both named, and both go.
  const two = '{"global": {"cmd-alt-i": "pane.zoom", "alt-cmd-i": "tab.close"}}';
  expect(planKey(two, "inspector", "cmd-alt-i").ask).toBe("runs pane.zoom and runs tab.close");
  expect(Object.keys(JSON.parse(agree(two, "inspector", "cmd-alt-i").text).global)).toEqual(["cmd-alt-i"]);
});

test("a chord that a terminal or a layout uses first cannot be taken, and the line says where it is and what it does", () => {
  const at = (section, action) => agree(JSON.stringify({ global: {}, [section]: { "cmd-alt-i": action } }), "inspector", "cmd-alt-i").fault;
  expect(at("terminal", "terminal.copy")).toStartWith("In a terminal it already runs terminal.copy.");
  expect(at("layout:wide", "space.next")).toStartWith("In the wide layout it already runs space.next.");
  expect(at("terminal", "terminal")).toStartWith("In a terminal it already goes to the program.");
  expect(at("terminal", "send:\u001bb")).toStartWith("In a terminal it already types text.");
  expect(at("mod:agent-threads", "agent-threads.next")).toStartWith("In a Threads pane it already runs agent-threads.next.");
  // Another mod's own section works only inside that mod: no clash.
  expect(JSON.parse(agree(FILE, "chat", "ctrl-s").text).global["ctrl-s"]).toBe("mod.open:agent-threads");
});

test("Open Chat can take the Inspector's chord: it is asked about, and both of the Inspector's entries go", () => {
  const text = JSON.stringify(repo);
  expect(planKey(text, "chat", "cmd-alt-i").ask).toBe("runs Open Inspector");
  expect(JSON.parse(agree(text, "chat", "cmd-alt-i").text)).toEqual({ global: { "cmd-alt-i": "mod.open:agent-threads" } });
});

test("a chord that programs or typing use is asked about first, unless the key has it already", () => {
  for (const key of ["ctrl-c", "ctrl-space", "ctrl-\\", "ctrl-enter", "ctrl-_", "ctrl-^", "alt-enter", "f6"]) expect([key, planKey(FILE, "chat", key).why]).toEqual([key, "Programs in a terminal use it"]);
  // With Ctrl and Alt together, AltGr on Windows, many keyboards type.
  for (const key of ["alt-q", "alt-shift-q", "ctrl-alt-q"]) expect([key, planKey(FILE, "chat", key).why]).toEqual([key, "It types a character on many keyboards"]);
  for (const key of ["cmd-shift-t", "cmd-alt-j", "ctrl-shift-y", "ctrl-!"]) expect([key, typeof planKey(FILE, "chat", key).text]).toEqual([key, "string"]);
  expect(JSON.parse(agree(FILE, "chat", "ctrl-c").text).global["ctrl-c"]).toBe("mod.open:agent-threads");
  const has = '{"global": {"ctrl-y": "mod.open:agent-threads"}}';
  expect(planKey(has, "chat", "ctrl-y").text).toBe(has);
});

test("a file that is missing, not JSON or not sections of keys is never given a new text", () => {
  for (const bad of [null, "", "{", '{"global": {"cmd-t": "tab.new",}}', "[]", '{"global": []}', '// mine\n{"global": {}}']) {
    const r = planKey(bad, "chat", "cmd-shift-t");
    expect([bad, r.text, typeof r.fault]).toEqual([bad, undefined, "string"]);
  }
  // A section written twice reads as its last one; a change that would not read back is refused.
  const twice = '{"global": {"cmd-shift-t": "mod.open:agent-threads", "cmd-shift-t": "mod.open:agent-threads"}}';
  expect(planKey(twice, "chat", null).text).toBe(undefined);
});

test("Windows line ends and a file on one line keep their form", () => {
  const crlf = '{\r\n\t"global": {\r\n\t\t"cmd-t": "tab.new"\r\n\t}\r\n}\r\n';
  expect(planKey(crlf, "chat", "cmd-shift-t").text).toBe('{\r\n\t"global": {\r\n\t\t"cmd-t": "tab.new",\r\n\t\t"cmd-shift-t": "mod.open:agent-threads"\r\n\t}\r\n}\r\n');
  expect(planKey('{"global": {"cmd-t": "tab.new"}}', "chat", "cmd-shift-t").text).toBe('{"global": {"cmd-t": "tab.new", "cmd-shift-t": "mod.open:agent-threads"}}');
  // No "global" at all, and braces and quotes inside an action's text.
  expect(JSON.parse(planKey('{"terminal": {"ctrl-1": "send:}\\"{"}}', "chat", "cmd-shift-t").text)).toEqual({ terminal: { "ctrl-1": 'send:}"{' }, global: { "cmd-shift-t": "mod.open:agent-threads" } });
  expect(JSON.parse(planKey("{}", "chat", "cmd-shift-t").text)).toEqual({ global: { "cmd-shift-t": "mod.open:agent-threads" } });
});

test("a chord is read however it is typed, and a wrong one is named", () => {
  for (const s of ["cmd-alt-i", "Cmd Opt I", "⌘⌥I", "alt + command + i", " CMD-OPTION-I "]) expect([s, parseChord(s)]).toEqual([s, { chord: "cmd-alt-i" }]);
  expect(parseChord("ctrl--")).toEqual({ chord: "ctrl--" });
  expect(parseChord("cmd -")).toEqual({ chord: "cmd--" });
  expect(parseChord("cmd + +")).toEqual({ chord: "cmd-+" });
  expect(parseChord("secondary-i", false)).toEqual({ chord: "ctrl-i" });
  // Off a Mac Herdr hears the character and no Shift, so such a key would never work.
  expect(parseChord("ctrl-shift-1", false).fault).toContain('Shift with "1" gives another character');
  expect([parseChord("ctrl-shift-1"), parseChord("ctrl-!", false), parseChord("ctrl-shift-a", false)]).toEqual([{ chord: "ctrl-shift-1" }, { chord: "ctrl-!" }, { chord: "ctrl-shift-a" }]);
  // Herdr hears the sign without Shift, on a Mac too, where the key under it works with Shift.
  for (const mac of [true, false]) for (const [typed, chord] of [["Cmd Shift ?", "cmd-?"], ["ctrl-shift-+", "ctrl-+"], ["ctrl-shift-!", "ctrl-!"]]) expect([typed, parseChord(typed, mac)]).toEqual([typed, { chord }]);
  expect(parseChord("⌘⇧{")).toEqual({ chord: "cmd-{" });
  expect(parseChord("cmd-shift-/")).toEqual({ chord: "cmd-shift-/" });
  // Fn is not heard with the keys a small keyboard needs it for, and off a Mac with none.
  for (const mac of [true, false]) for (const [typed, chord] of [["Fn F6", "f6"], ["cmd-fn-left", "cmd-left"], ["fn-ctrl-pgup", "ctrl-pageup"]]) expect([typed, parseChord(typed, mac)]).toEqual([typed, { chord }]);
  expect(parseChord("cmd-fn-i")).toEqual({ chord: "cmd-fn-i" });
  expect(parseChord("cmd-fn-i", false).fault).toContain("Fn on a Mac only");
  // Words every object has are no key's name either.
  for (const w of ["constructor", "__proto__", "valueof"]) expect(parseChord(`ctrl-${w}`)).toEqual({ fault: `There is no key named "${w}".` });
  expect(parseChord("constructor-i").fault).toContain('"constructor" is not Cmd');
  expect(parseChord("shift-f6")).toEqual({ chord: "shift-f6" });
  expect(parseChord("ctrl-shift-pgup")).toEqual({ chord: "ctrl-shift-pageup" });
  for (const [s, word] of [["", "Type a key"], ["cmd-", "Add the key itself"], ["cmd + ", "Add the key itself"], ["cmd + alt +", "Add the key itself"], ["cmd-alt", "Add the key itself"], ["i", "Add Cmd, Ctrl or Alt"], ["shift-i", "Add Cmd, Ctrl or Alt"], ["cmd-banana", 'no key named "banana"'], ["ctrl-k ctrl-s", '"k" is not'], ["hyper-i", '"hyper" is not'], ["f99", 'no key named "f99"']]) {
    const r = parseChord(s);
    expect([s, r.chord, r.fault?.includes(word)]).toEqual([s, undefined, true]);
  }
});

test("the chord Herdr keeps for its reset is refused, since one such line makes it read no key at all", () => {
  for (const s of ["ctrl-alt-shift-escape", "Ctrl Alt Shift Esc", "shift-alt-ctrl-esc"]) expect([s, parseChord(s)]).toEqual([s, { fault: "Herdr keeps this key for resetting itself. Choose another." }]);
});

test("a key spelled in a way Herdr never matches is written again as it was typed, and so is the Inspector's second entry", () => {
  const chat = (key) => `{"global": {"${key}": "mod.open:agent-threads"}}`;
  for (const [was, now, mac] of [["ctrl-shift-1", "ctrl-!", false], ["cmd-shift-?", "cmd-?", true], ["cmd-return", "cmd-enter", true]]) expect(planKey(chat(was), "chat", now, { mac }).text).toBe(chat(now));
  const dead = JSON.stringify(repo).replaceAll("cmd-alt-i", "cmd-shift-?");
  expect(planKey(dead, "inspector", "cmd-?").text).toBe(dead.replaceAll("cmd-shift-?", "cmd-?").replace(/"cmd-\?":"mod.open/, '"cmd-shift-t":"mod.open'));
});

test("a key in a layout's section goes with the others, when it is changed and when it is cleared", () => {
  const text = JSON.stringify({ global: { f6: "mod.open:agent-threads" }, "layout:wide": { f7: "mod.open:agent-threads", f8: "tab.new" } });
  expect(JSON.parse(planKey(text, "chat", "cmd-shift-t").text)).toEqual({ global: { "cmd-shift-t": "mod.open:agent-threads" }, "layout:wide": { f8: "tab.new" } });
  expect(JSON.parse(planKey(text, "chat", null).text)).toEqual({ global: {}, "layout:wide": { f8: "tab.new" } });
});
