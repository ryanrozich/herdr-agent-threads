// agent-threads: a change to the person's own keys.json (Herdr's), as text in and text out, so
// the settings card can set or clear the mod's two keys (ui.js MOD_KEYS). Nothing here reads or
// writes a file: keycard.js reads it, asks planKey for the new text, and saves that text
// (settings.js saveKeysText).
//
// The file is the person's, so its text is edited in place, never written out again from its
// values: a key already there is renamed where it stands and keeps its action as written, a new
// one goes in after its section's last key with that key's indent, and one taken away takes its
// own line with it. What comes out is parsed again and must be the file as it was plus exactly
// this change, or nothing is changed. install-keys.mjs has the same rules for ./install.sh, which
// runs before the mod is there.
import { modKeyOf } from "./ui.js";
import { MOD } from "./name.js";

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

// ---- a chord ----

// Herdr's names for the modifiers, in the order a chord is written here, and other names for them.
const MODS = ["ctrl", "cmd", "alt", "shift", "fn"];
// No prototype, so that a word such as "constructor" finds nothing here.
const SAME = {
  __proto__: null,
  control: "ctrl", command: "cmd", super: "cmd", win: "cmd", windows: "cmd", meta: "cmd", option: "alt", opt: "alt", function: "fn",
  esc: "escape", return: "enter", del: "delete", pgup: "pageup", pgdn: "pagedown", spacebar: "space",
};
const NAMED = new Set(["escape", "enter", "tab", "space", "backspace", "delete", "insert", "home", "end", "pageup", "pagedown", "up", "down", "left", "right"]);
// Many keyboards need Fn held to press these, or any F key.
const BY_FN = new Set(["home", "end", "pageup", "pagedown", "up", "down", "left", "right", "delete", "insert"]);
const isFn = (k) => /^f([1-9]|[12]\d|3[0-5])$/.test(k);

// The characters Shift gives on a US keyboard, and the key each is on.
const SHIFTED = { __proto__: null, "~": "`", "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/" };
// One chord as Herdr matches it, to compare two: its modifiers in one order and by one name (a
// file may say super, win or secondary), a capital letter as Shift with the letter, and shifted
// punctuation by its key ("cmd-}" and "cmd-shift-]" are one press on a Mac's US keyboard).
export function sameKey(chord, mac = true) {
  return String(chord).split(" ").filter(Boolean).map((s) => {
    const dash = s === "-" || s.endsWith("--");
    const parts = dash ? [...s.slice(0, -1).split("-").filter(Boolean), "-"] : s.split("-");
    let key = parts.pop();
    const mods = new Set(parts.map((p) => { const w = p.toLowerCase(); return w === "secondary" ? (mac ? "cmd" : "ctrl") : SAME[w] ?? w; }));
    if (/^\p{Lu}$/u.test(key) || Object.hasOwn(SHIFTED, key)) mods.add("shift");
    key = SHIFTED[key] ?? key.toLowerCase();
    return [...[...mods].sort(), SAME[key] ?? key].join("-");
  }).join(" ");
}
// Herdr keeps this chord for itself, and reads no key at all from a file that sets it.
const RESERVED = sameKey("ctrl-alt-shift-escape");

// What a person typed as a chord: { chord } in keys.json's form ("Cmd + Opt + I", "⌘⌥I" and
// "alt-cmd-i" are all "cmd-alt-i"), or { fault }, one line that says what is wrong with it.
export function parseChord(typed, mac = true) {
  const raw = String(typed ?? "").toLowerCase();
  let s = raw.trim();
  if (!s) return { fault: "Type a key with its modifiers, such as cmd-alt-i." };
  for (const [sign, word] of [["⌘", "cmd"], ["⌥", "alt"], ["⌃", "ctrl"], ["⇧", "shift"]]) s = s.replaceAll(sign, `${word}-`);
  // The key itself may be - or +: after a separator, or after a space when nothing says that more
  // was to come ("cmd -", and not "cmd + " or "cmd + alt +").
  let last = null;
  if (/^[-+]$/.test(s) || /[-+]\s*[-+]$/.test(s) || (/^[^-+]*\s[-+]$/.test(s) && !/\s$/.test(raw))) { last = s.slice(-1); s = s.slice(0, -1); }
  const words = s.split(/[-+\s]+/).filter(Boolean).map((w) => (w === "secondary" ? (mac ? "cmd" : "ctrl") : SAME[w] ?? w));
  if (last) words.push(last);
  const key = words.pop();
  const other = words.find((w) => !MODS.includes(w));
  if (other) return { fault: `"${other}" is not Cmd, Ctrl, Alt, Shift or Fn. Type one key with its modifiers, such as cmd-alt-i.` };
  if (key == null || MODS.includes(key)) return { fault: "Add the key itself after its modifiers, such as cmd-alt-i." };
  if ([...key].length !== 1 && !NAMED.has(key) && !isFn(key)) return { fault: `There is no key named "${key}".` };
  // The key would be taken from every program and field in Herdr.
  if (!isFn(key) && !words.some((w) => w === "cmd" || w === "ctrl" || w === "alt")) return { fault: "Add Cmd, Ctrl or Alt, or the key stops typing everywhere in Herdr." };
  // Herdr is told the sign that Shift gives and not that Shift is down, so "cmd-shift-?" would never
  // match: the sign alone is the key. A Mac tells it the key under the sign too ("cmd-shift-/").
  // Nor is it told of Fn with a key that needs it, or of Fn at all off a Mac.
  const fn = words.includes("fn");
  const unheard = [Object.hasOwn(SHIFTED, key) && "shift", (isFn(key) || BY_FN.has(key)) && "fn"];
  words.splice(0, words.length, ...words.filter((w) => !unheard.includes(w)));
  if (fn && !mac && words.includes("fn")) return { fault: "Herdr hears Fn on a Mac only. Choose another key." };
  if (!mac && words.includes("shift") && [...key].length === 1 && !/^\p{L}$/u.test(key)) return { fault: `Shift with "${key}" gives another character. Type that character without Shift, such as ctrl-!.` };
  const chord = [...MODS.filter((m) => words.includes(m)), key].join("-");
  return sameKey(chord, mac) === RESERVED ? { fault: "Herdr keeps this key for resetting itself. Choose another." } : { chord };
}

// Whether a chord is one that programs in a terminal read or that types a character (Herdr's own
// guide names both kinds), so setting it is asked about first.
function typing(chord) {
  const has = (m) => chord.split("-").includes(m);
  const char = chord.endsWith("--") || [...chord.split("-").pop()].length === 1;
  if (has("cmd")) return null;
  if (has("alt") && char) return "It types a character on many keyboards";
  // Control characters have these signs of their own: Ctrl _, Ctrl ^ and Ctrl @. Another sign takes Shift.
  if (Object.hasOwn(SHIFTED, chord.slice(-1)) && !/[_^@?]$/.test(chord)) return null;
  return has("alt") !== has("ctrl") && !has("shift") || (!has("alt") && !has("ctrl")) ? "Programs in a terminal use it" : null;
}

// ---- keys.json's text ----

const skipString = (text, from) => { let i = from + 1; for (; text[i] !== '"'; i++) if (text[i] === "\\") i++; return i + 1; };
const skipSpace = (text, from) => { let i = from; while (/\s/.test(text[i] ?? "")) i++; return i; };
function skipValue(text, from) {
  let i = from;
  if (text[i] === '"') return skipString(text, i);
  if (text[i] !== "{" && text[i] !== "[") { while (i < text.length && !/[\s,}\]]/.test(text[i])) i++; return i; }
  for (let depth = 0; ;) {
    const c = text[i];
    if (c === '"') { i = skipString(text, i); continue; }
    if (c === "{" || c === "[") depth++;
    if ((c === "}" || c === "]") && --depth === 0) return i + 1;
    i++;
  }
}
// The object that opens at open, in text that is valid JSON: its keys, each with where it and its
// value stand, and where the object closes.
function members(text, open) {
  const list = [];
  let i = skipSpace(text, open + 1);
  while (text[i] !== "}") {
    const keyEnd = skipString(text, i);
    const valueAt = skipSpace(text, skipSpace(text, keyEnd) + 1);
    const end = skipValue(text, valueAt);
    list.push({ key: JSON.parse(text.slice(i, keyEnd)), keyAt: i, keyEnd, valueAt, end });
    i = skipSpace(text, end);
    if (text[i] === ",") i = skipSpace(text, i + 1);
  }
  return { open, list, close: i };
}
const lineStart = (text, at) => text.lastIndexOf("\n", at - 1) + 1;
const leadOf = (text, at) => /^[ \t]*/.exec(text.slice(lineStart(text, at)))[0];
// The white space before at, when at is the first thing on its line.
const ownLine = (text, at) => { const lead = text.slice(lineStart(text, at), at); return /^[ \t]*$/.test(lead) && lineStart(text, at) > 0 ? lead : null; };
const newline = (text) => (text.includes("\r\n") ? "\r\n" : "\n");
const cut = (text, from, to, put = "") => text.slice(0, from) + put + text.slice(to);

const sectionAt = (text, section) => {
  const m = members(text, text.indexOf("{")).list.findLast((x) => x.key === section);
  return m ? members(text, m.valueAt) : null;
};
const keyIn = (sec, key) => sec.list.findIndex((x) => x.key === key);

function renamed(text, section, key, to) {
  const sec = sectionAt(text, section);
  const m = sec.list[keyIn(sec, key)];
  return cut(text, m.keyAt, m.keyEnd, JSON.stringify(to));
}
// One entry of an object taken out. When it has its line to itself that line goes, and the lines
// around it, blank ones too, stay as they are.
function dropFrom(text, obj, i) {
  const { list, open, close } = obj;
  if (list.length === 1) return cut(text, open + 1, close);
  const m = list[i];
  const last = i === list.length - 1;
  const end = last ? m.end : text.indexOf(",", m.end) + 1;
  const eol = /^[ \t]*\r?\n/.exec(text.slice(end));
  if (ownLine(text, m.keyAt) != null && eol) {
    const gone = cut(text, lineStart(text, m.keyAt), end + eol[0].length);
    if (!last) return gone;
    const comma = text.indexOf(",", list[i - 1].end);
    return cut(gone, comma, comma + 1);
  }
  // On a line with others: the ones beside it move together, and no line joins another.
  // The first one, on its section's own line: the lines under it stay where they are.
  if (!i && eol) return cut(text, m.keyAt, end);
  return last || (i && ownLine(text, m.keyAt) == null) ? cut(text, list[i - 1].end, m.end) : cut(text, m.keyAt, list[i + 1].keyAt);
}
const without = (text, section, key) => { const sec = sectionAt(text, section); return dropFrom(text, sec, keyIn(sec, key)); };
function withoutSection(text, section) {
  const all = members(text, text.indexOf("{"));
  return dropFrom(text, all, keyIn(all, section));
}
// value: the action as JSON text.
function added(text, section, key, value) {
  const into = (obj, body) => {
    const last = obj.list.at(-1);
    const nl = newline(text);
    if (!last) { const pad = leadOf(text, obj.open); return cut(text, obj.open + 1, obj.close, `${nl}${pad}  ${body(`${pad}  `)}${nl}${pad}`); }
    const pad = ownLine(text, last.keyAt);
    return cut(text, last.end, last.end, pad == null ? `, ${body(null)}` : `,${nl}${pad}${body(pad)}`);
  };
  const line = `${JSON.stringify(key)}: ${value}`;
  const sec = sectionAt(text, section);
  if (sec) return into(sec, () => line);
  const nl = newline(text);
  return into(members(text, text.indexOf("{")), (pad) => (pad == null ? `${JSON.stringify(section)}: {${line}}` : `${JSON.stringify(section)}: {${nl}${pad}${pad || "  "}${line}${nl}${pad}}`));
}

// The file as sections of keys, or null when its text is not that.
export function readKeys(text) {
  let have = null;
  try { have = JSON.parse(text ?? ""); } catch { return null; }
  return isObj(have) && Object.values(have).every(isObj) ? have : null;
}
export const KEYS_UNREAD = "Herdr's keys.json is not there or cannot be read, so no key can be changed here.";

// ---- one change ----

// The sections Herdr reads away from a mod's own panes.
const READ = /^(global|terminal|layout:.*)$/s;
const ACTIONS = {
  chat: () => `mod.open:${MOD}`,
  inspector: () => ({ command: "pane.split", args: { direction: "right", mod: MOD, props: { open: "inspector" } } }),
};
const asText = (action) => (typeof action === "string" ? action : JSON.stringify(action));
// What a binding does, for a line on the card: "runs pane.zoom", the mod's own by its title.
function doesOf(action) {
  if (action === `${MOD}.inspector`) return "runs Open Inspector";
  const own = { chat: "runs Open Chat", inspector: "runs Open Inspector" }[modKeyOf({ section: "global", action: asText(action) })];
  if (own) return own;
  if (action === "terminal") return "goes to the program";
  const name = isObj(action) ? String(action.command ?? "a command") : String(action);
  if (name.startsWith("send:")) return "types text";
  const line = name.replace(/\p{C}/gu, "");
  return `runs ${line.length > 40 ? `${line.slice(0, 39)}…` : line}`;
}
const placeOf = (section) => (section === "terminal" ? "a terminal" : section.startsWith("layout:") ? `the ${section.slice(7)} layout` : "a Threads pane");
// Equal whatever the order of an object's fields.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon)}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)}}` : JSON.stringify(v));

// The file's text with one of the mod's keys (id, ui.js MOD_KEYS) set to chord, or cleared (chord
// null). One of:
//   { text }            the new text (the same text when the key is already so)
//   { ask, why, token } chord does something else: nothing is changed until the call is made again
//                       with agreed as this token. ask is everything it does now, or null for a
//                       chord that programs or typing use (why). When the file has changed since, so
//                       that the question is another one, the token no longer fits and it is asked.
//   { fault }           it cannot be done, in one line
// The key is set in "global". Every other key that did the same goes, in every section Herdr reads
// away from a Threads pane. The Inspector's key has a second entry, in the mod's own section, that
// closes the Inspector while a Threads pane has the keyboard: it follows the first.
export function planKey(text, id, chord, { agreed = null, mac = true } = {}) {
  const have = readKeys(text);
  if (!have) return { fault: KEYS_UNREAD };
  const own = `mod:${MOD}`;
  const closes = `${MOD}.inspector`;
  const mate = id === "inspector" ? closes : null;
  const entries = Object.entries(have).flatMap(([section, keys]) => Object.entries(keys).map(([key, action]) => ({ section, key, action })));
  const mine = entries.filter((e) => modKeyOf({ section: e.section, action: asText(e.action) }) === id);
  const mates = mate ? entries.filter((e) => e.section === own && e.action === mate) : [];
  const same = (a, b) => sameKey(a, mac) === sameKey(b, mac);
  let gone = [];
  if (chord) {
    const others = entries.filter((e) => same(e.key, chord) && !mine.includes(e) && !mates.includes(e) && (e.section === own || READ.test(e.section)));
    // Such a section goes before "global", so the key would not work there. The Inspector's second
    // entry is no bar: it goes with its key.
    const before = others.find((e) => e.section !== "global" && !(e.section === own && e.action === closes));
    if (before) return { fault: `In ${placeOf(before.section)} it already ${doesOf(before.action)}. Choose another, or change it in keys.json.` };
    const why = !others.length && !mine.some((e) => same(e.key, chord)) ? typing(chord) : null;
    if (others.length || why) {
      const token = canon([sameKey(chord, mac), why, others]);
      if (agreed !== token) return { ask: others.length ? [...new Set(others.map((e) => doesOf(e.action)))].join(" and ") : null, why, token };
    }
    gone = others;
  }
  // The steps, on the text and on its values, so the one can be checked against the other.
  let out = text;
  // Not structuredClone: Herdr's engine has none (test/engine-names.test.js).
  const want = JSON.parse(JSON.stringify(have));
  const drop = (e) => { out = without(out, e.section, e.key); delete want[e.section][e.key]; };
  const move = (e, to) => { if (e.key !== to) { out = renamed(out, e.section, e.key, to); delete want[e.section][e.key]; want[e.section][to] = e.action; } };
  const add = (section, key, action) => { out = added(out, section, key, JSON.stringify(action)); (want[section] ??= {})[key] = action; };
  for (const e of gone) drop(e);
  // The entry that stays: the one with this chord, else the first. It gets the chord as given,
  // since another spelling of it may be one Herdr never matches ("cmd-shift-?", "cmd-return").
  const at = (list) => list.find((e) => e.key === chord) ?? list.find((e) => same(e.key, chord));
  const inGlobal = mine.filter((e) => e.section === "global");
  const keep = chord ? at(inGlobal) ?? inGlobal[0] : null;
  for (const e of mine) if (e !== keep) drop(e);
  if (keep) move(keep, chord);
  else if (chord) add("global", chord, mine[0]?.action ?? ACTIONS[id]());
  if (mate) {
    const paired = mates.filter((m) => mine.some((e) => same(e.key, m.key)));
    const stay = chord ? at(mates) ?? paired[0] : null;
    for (const m of paired) if (m !== stay) drop(m);
    if (stay) move(stay, chord);
    else if (chord) add(own, chord, mate);
  }
  // The mod's own section, when this change took its last key.
  if (want[own] && !Object.keys(want[own]).length && Object.keys(have[own] ?? {}).length) { out = withoutSection(out, own); delete want[own]; }
  const back = readKeys(out);
  return back && canon(back) === canon(want) ? { text: out } : { fault: "The key could not be placed in keys.json safely, so nothing was changed." };
}
