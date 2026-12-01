#!/bin/sh
# agent-threads: what the mod asks a machine whose sessions it reads, run there with exec { on }.
#   remote.sh hello <hash>    the machine's home and system, whether the mod's scripts for <hash>
#                             are in place there, and which tools it has, as one JSON line:
#                             {"home":..,"os":..,"hash_ok":true|false,"missing":[..],"have":[..]}
# hello runs before the scripts are put there, so the mod sends this file's text with the call
# (sh -c). jq is required; perl, lsof, sqlite3, pgrep and ps are used when present. The scripts
# are kept in $HOME/.cache/agent-threads/core-<hash>/ (put there by remote.js BOOT, not here).
# Reads only; writes nothing. Exits 2 on a bad argument, 4 when the home cannot be written as JSON.
set -u
cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
hello)
  hash=${1:-}
  case $hash in "" | *[!0-9a-f]*) echo "bad hash" >&2; exit 2 ;; esac
  home=${HOME:-}
  # A home JSON cannot hold as it is (a quote, a backslash, a control character) is refused
  # rather than escaped: no shell tool is sure to be there to escape it.
  case $home in /*) ;; *) echo "no home" >&2; exit 4 ;; esac
  case $home in *[\"\\]* | *[[:cntrl:]]*) echo "home has a character JSON needs escaped" >&2; exit 4 ;; esac
  ok=false
  [ -f "$home/.cache/agent-threads/core-$hash/.hash" ] && [ "$(cat "$home/.cache/agent-threads/core-$hash/.hash" 2>/dev/null)" = "$hash" ] && ok=true
  os=$(uname -s 2>/dev/null || true)
  case $os in *[!0-9A-Za-z_.-]*) os= ;; esac
  have='' missing=''
  for t in jq perl lsof sqlite3 pgrep ps; do
    if command -v "$t" > /dev/null 2>&1; then have="$have${have:+,}\"$t\""; else missing="$missing${missing:+,}\"$t\""; fi
  done
  printf '{"home":"%s","os":"%s","hash_ok":%s,"missing":[%s],"have":[%s]}\n' "$home" "$os" "$ok" "$missing" "$have" ;;
*)
  echo "usage: remote.sh hello <hash>" >&2
  exit 2 ;;
esac
