// The Node.js part of install.sh's keys step: adds this repo's keys.json to the person's own,
// keeping that file's layout. install.sh says when it runs and what the rules are; it gives
// the person's file, this repo's, where to save the file as it was, and "true" for a Herdr
// older than 0.1.13. It prints one "keys: " line for each key and never fails the install: when
// it cannot merge safely it changes nothing and prints the lines to add.
import fs from "node:fs";
const [theirs, ours, backup, older] = process.argv.slice(2);
const say = (line) => console.log(`keys: ${line}`);
const byHand = (why) => { say(why); say(`the lines to add to ${theirs} yourself:`); process.stdout.write(fs.readFileSync(ours, "utf8")); process.exit(0); };
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
// One chord as Herdr would match it: lower case, its modifiers in one order.
const stroke = (s) => { if (s === "-") return s; if (s.endsWith("-")) return `${s.slice(0, -2).split("-").sort().join("-")}--`; const p = s.split("-"); return [...p.slice(0, -1).sort(), p[p.length - 1]].join("-"); };
const chord = (s) => s.toLowerCase().split(" ").filter(Boolean).map(stroke).join(" ");
// The same action whatever the order of an object's fields.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
const text = fs.readFileSync(theirs, "utf8");
const want = JSON.parse(fs.readFileSync(ours, "utf8"));
let have;
try { have = JSON.parse(text); } catch (e) { byHand(`nothing was changed: ${theirs} is not valid JSON (${e.message}).`); }
if (!isObj(have) || Object.values(have).some((s) => !isObj(s))) byHand(`nothing was changed: ${theirs} is not sections of keys.`);
// What to add, by section, in this repo's order.
const adds = new Map();
for (const [sec, keys] of Object.entries(want)) {
  for (const [key, action] of Object.entries(keys)) {
    const there = Object.entries(have[sec] ?? {});
    const same = there.find(([k]) => chord(k) === chord(key));
    const other = there.find(([, a]) => canon(a) === canon(action));
    if (same && canon(same[1]) === canon(action)) say(`${key} is already in ${sec}`);
    else if (same) say(`left ${key} out of ${sec}: there it is already ${JSON.stringify(same[1])}`);
    else if (other) say(`left ${key} out of ${sec}: ${other[0]} already does this there`);
    else if (older === "true" && isObj(action)) say(`left ${key} out of ${sec}: this Herdr is older than 0.1.13, which cannot read a key with arguments`);
    else { if (!adds.has(sec)) adds.set(sec, []); adds.get(sec).push([key, action]); say(`added ${key} to ${sec}`); }
  }
}
if (!adds.size) process.exit(0);
// The file keeps its own layout: each new line goes in after its section's last key, with
// that key's indent, and a new section after the last section. members() reads one object's
// keys and where their values end (the text is valid JSON, so strings and brackets are all
// there is to step over).
const skipString = (i) => { for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++; return i + 1; };
const skipValue = (i) => {
  if (text[i] === '"') return skipString(i);
  if (text[i] !== "{" && text[i] !== "[") { while (i < text.length && !/[\s,}\]]/.test(text[i])) i++; return i; }
  let depth = 0;
  for (;;) {
    const c = text[i];
    if (c === '"') { i = skipString(i); continue; }
    if (c === "{" || c === "[") depth++;
    if (c === "}" || c === "]") { depth--; if (!depth) return i + 1; }
    i++;
  }
};
const space = (i) => { while (/\s/.test(text[i] ?? "")) i++; return i; };
const members = (open) => {
  const list = [];
  let i = space(open + 1);
  while (text[i] !== "}") {
    const keyAt = i;
    const keyEnd = skipString(i);
    const valueAt = space(space(keyEnd) + 1);
    const end = skipValue(valueAt);
    list.push({ key: JSON.parse(text.slice(keyAt, keyEnd)), keyAt, valueAt, end });
    i = space(end);
    if (text[i] === ",") i = space(i + 1);
  }
  return { list, close: i };
};
// The white space a line starts with, when at is the first thing on its line.
const indentAt = (at) => { const from = text.lastIndexOf("\n", at - 1) + 1; const lead = text.slice(from, at); return /^[ \t]*$/.test(lead) ? lead : null; };
const lineIndent = (at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))[0];
const entry = ([k, a]) => `${JSON.stringify(k)}: ${JSON.stringify(a)}`;
const nl = text.includes("\r\n") ? "\r\n" : "\n";
// Into the object opened at open: the edit that adds lines (each one "key": value text).
const into = (open, lines, body) => {
  const { list, close } = members(open);
  const last = list[list.length - 1];
  if (!last) { const pad = lineIndent(open); return { at: open + 1, cut: close - open - 1, put: `${nl}${lines.map((l) => `${pad}  ${body(l, `${pad}  `)}`).join(`,${nl}`)}${nl}${pad}` }; }
  const pad = indentAt(last.keyAt);
  if (pad == null) return { at: last.end, cut: 0, put: lines.map((l) => `, ${body(l, null)}`).join("") };
  return { at: last.end, cut: 0, put: lines.map((l) => `,${nl}${pad}${body(l, pad)}`).join("") };
};
const top = members(text.indexOf("{"));
const edits = [];
const fresh = [];
for (const [sec, list] of adds) {
  const m = [...top.list].reverse().find((x) => x.key === sec);
  if (m) edits.push(into(m.valueAt, list, (l) => entry(l)));
  else fresh.push([sec, list]);
}
if (fresh.length) edits.push(into(text.indexOf("{"), fresh, ([sec, list], pad) => (pad == null
  ? `${JSON.stringify(sec)}: {${list.map(entry).join(", ")}}`
  : `${JSON.stringify(sec)}: {${nl}${list.map((l) => `${pad}${pad || "  "}${entry(l)}`).join(`,${nl}`)}${nl}${pad}}`)));
let out = text;
for (const e of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.put + out.slice(e.at + e.cut);
// Written only if it reads back as the file it was plus exactly the new keys.
const merged = structuredClone(have);
for (const [sec, list] of adds) { if (!Object.hasOwn(merged, sec)) merged[sec] = {}; for (const [k, a] of list) merged[sec][k] = a; }
let back = null;
try { back = JSON.parse(out); } catch { /* checked below */ }
if (back === null || canon(back) !== canon(merged)) byHand("nothing was changed: the new keys could not be placed in the file safely.");
// Written whole beside the file and moved over it, so a write that fails leaves the file as
// it was. A keys.json that is a link stays one: the file it names is the one replaced.
let part = null;
try {
  // A file its owner made read-only is not replaced.
  fs.accessSync(theirs, fs.constants.W_OK);
  if (!fs.existsSync(backup)) { fs.copyFileSync(theirs, backup); say(`the file as it was is saved as ${backup}`); }
  const real = fs.realpathSync(theirs);
  part = `${real}.part-${process.pid}`;
  fs.writeFileSync(part, out, { mode: fs.statSync(real).mode & 0o777 });
  fs.renameSync(part, real);
} catch (e) {
  try { if (part) fs.rmSync(part, { force: true }); } catch { /* nothing to take away */ }
  byHand(`nothing was changed: ${theirs} could not be written (${e.message}).`);
}
say("Herdr brings its own new default keys only to a keys.json nobody has changed, so add those yourself from now on (its release notes name them)");
say("to leave keys.json alone another time: ./install.sh --no-keys");
