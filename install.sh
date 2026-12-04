#!/bin/sh
# Copies the mod into Herdr's mods folder, checks it, and adds its keys to the person's keys.json
# (the keys part is at the end). The mod's name is its one folder under mods/.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
name=$(basename "$(ls -d "$here"/mods/*/ | head -n 1)")
dest="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/$name"
mkdir -p "$dest"
rsync -a --delete --exclude '.DS_Store' --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' "$here/mods/$name/" "$dest/"
chmod +x "$dest/core/extract.sh"
# The settings card shows the version and, from a clone, the commit it was installed from
# (version.js). Only the installed copy's build.js changes; without git or a release tag it
# keeps the repo's null, which reads as "commit not known". Only a clone of this repo counts:
# a folder copied into some other git repo would describe that repo's tags.
build=""
top=$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || true)
if [ -n "$top" ] && [ "$(cd "$top" && pwd -P)" = "$(cd "$here" && pwd -P)" ]; then
  build=$(git -C "$here" describe --tags --match 'v[0-9]*' --long --dirty 2>/dev/null || true)
fi
# Only the exact shape version.js parseBuild reads ("v1.0.0-3-gabc1234", "-dirty" at the
# end) gets in, so no other text from a tag name reaches build.js. Anything else writes the
# "commit not known" file.
if printf '%s\n' "$build" | grep -Eqx 'v[0-9]+\.[0-9]+\.[0-9]+-[0-9]+-g[0-9a-f]{7,40}(-dirty)?'; then
  line="export const BUILD = \"$build\";"
else
  line="export const BUILD = null;"
fi
tmp=$(mktemp "$dest/.build.XXXXXX")
printf '%s\n' "$line" > "$tmp"
mv "$tmp" "$dest/build.js"
herdr-app check "$dest"

# ---- keys ---------------------------------------------------------------------------------
# Herdr reads keys from the person's keys.json only (a mod cannot bring its own), so the keys
# in this repo's keys.json are added there. A key is added only where its section has neither
# that chord nor another chord for the same action; nothing there is changed or taken out.
# The file as it was is saved beside it before the first change. Nothing here fails the
# install. --no-keys, or THREADS_NO_KEYS=1, leaves keys.json alone.
theirs="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/keys.json"
ours="$here/keys.json"
nokeys=${THREADS_NO_KEYS:-}
for arg in "$@"; do [ "$arg" != "--no-keys" ] || nokeys=1; done
by_hand() {
  echo "keys: $1"
  echo "keys: the lines to add to $theirs yourself:"
  cat "$ours"
}
# The jq merge, for a computer without Node.js. $ours, $older: as the Node.js one below.
# shellcheck disable=SC2016 # a jq program, not shell
keys_jq='
def stroke: if . == "-" then . elif endswith("-") then (.[:-2] | split("-") | sort | join("-")) + "--"
  else (split("-") | (.[:-1] | sort) + [.[-1]] | join("-")) end;
def chord: ascii_downcase | split(" ") | map(select(. != "") | stroke) | join(" ");
def plan($ours; $older): . as $t
  | if type != "object" or any(.[]; type != "object") then error("not sections of keys") else . end
  | reduce ($ours | to_entries[]) as $s ({out: $t, lines: [], added: 0};
      reduce ($s.value | to_entries[]) as $k (.;
        ($s.key) as $sec | (.out[$sec] // {}) as $have
        | ([$have | to_entries[] | select((.key | chord) == ($k.key | chord))] | first) as $same
        | ([$have | to_entries[] | select(.value == $k.value)] | first) as $other
        | if $same and $same.value == $k.value then .lines += ["keys: \($k.key) is already in \($sec)"]
          elif $same then .lines += ["keys: left \($k.key) out of \($sec): there it is already \($same.value | tojson)"]
          elif $other then .lines += ["keys: left \($k.key) out of \($sec): \($other.key) already does this there"]
          elif $older and ($k.value | type) == "object" then .lines += ["keys: left \($k.key) out of \($sec): this Herdr is older than 0.1.13, which cannot read a key with arguments"]
          else .out[$sec] = ($have + {($k.key): $k.value}) | .added += 1 | .lines += ["keys: added \($k.key) to \($sec)"] end));
'
if [ ! -f "$ours" ]; then
  :
elif [ -n "$nokeys" ]; then
  echo "keys: left $theirs alone (--no-keys or THREADS_NO_KEYS)"
elif [ ! -e "$theirs" ]; then
  # Herdr writes its own default keys only to a keys.json that is not there, so a file made
  # here would leave Herdr with these keys and none of its own.
  by_hand "$theirs is not there yet. Herdr writes its default keys to it when it first starts, so none is made here. Start Herdr once and run ./install.sh again."
else
  # A key with arguments (an object) is read from Herdr 0.1.13 on; on an older one it makes
  # the whole file unreadable.
  ver=$(herdr-app --version 2>/dev/null | sed -n 's/^herdr-app \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)
  older=false
  if [ -n "$ver" ]; then
    older=$(printf '%s\n' "$ver" | awk -F. '{ print (($1 * 1000000 + $2 * 1000 + $3) < 1013) ? "true" : "false" }')
  else
    echo "keys: this Herdr did not say its version. A key with arguments needs Herdr 0.1.13 or later."
  fi
  backup="$theirs.before-$name"
  if command -v node > /dev/null 2>&1; then
    node - "$theirs" "$ours" "$backup" "$older" <<'JS' || by_hand "nothing was changed: the merge stopped."
const fs = require("node:fs");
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
JS
  elif command -v jq > /dev/null 2>&1; then
    if new=$(jq --argjson older "$older" --slurpfile o "$ours" "$keys_jq"'plan($o[0]; $older) | .out' "$theirs" 2>/dev/null) \
      && lines=$(jq -r --argjson older "$older" --slurpfile o "$ours" "$keys_jq"'plan($o[0]; $older) | .lines[]' "$theirs" 2>/dev/null) \
      && added=$(jq -r --argjson older "$older" --slurpfile o "$ours" "$keys_jq"'plan($o[0]; $older) | .added' "$theirs" 2>/dev/null) && [ -n "$added" ]; then
      printf '%s\n' "$lines"
      if [ "$added" -gt 0 ] && [ -n "$new" ]; then
        # Tried first, so a file that cannot be written is left alone and stops nothing.
        if [ ! -w "$theirs" ]; then
          by_hand "nothing was changed: $theirs cannot be written."
        elif [ ! -e "$backup" ] && ! cp "$theirs" "$backup" 2>/dev/null; then
          by_hand "nothing was changed: the file as it was could not be saved as $backup."
        # Through the file itself, so a keys.json that is a link stays one.
        elif printf '%s\n' "$new" > "$theirs"; then
          echo "keys: the file as it was is saved as $backup"
          echo "keys: written with jq, which lays the file out its own way (Node.js keeps your layout)"
          echo "keys: Herdr brings its own new default keys only to a keys.json nobody has changed, so add those yourself from now on (its release notes name them)"
          echo "keys: to leave keys.json alone another time: ./install.sh --no-keys"
        else
          by_hand "the write to $theirs failed: the file as it was is $backup."
        fi
      fi
    else
      by_hand "nothing was changed: $theirs is not valid JSON, or not sections of keys."
    fi
  else
    by_hand "nothing was changed: merging needs Node.js or jq."
  fi
fi
