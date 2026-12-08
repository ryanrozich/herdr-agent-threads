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
# The jq merge, for a computer without Node.js (install-keys.mjs is that one). $ours: this
# repo's keys. $older: a Herdr before 0.1.13.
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
  if command -v node > /dev/null 2>&1 && [ -f "$here/install-keys.mjs" ]; then
    node "$here/install-keys.mjs" "$theirs" "$ours" "$backup" "$older" || by_hand "nothing was changed: the merge stopped."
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
