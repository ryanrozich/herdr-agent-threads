#!/bin/sh
# agent-threads: what the mod asks a machine whose sessions it reads, run there with exec { on }.
#   remote.sh hello <hash>    the machine's home and system, whether the mod's scripts for <hash>
#                             are in place there, and which tools it has, as one JSON line:
#                             {"home":..,"os":..,"hash_ok":true|false,"missing":[..],"have":[..]}
#   remote.sh hello <hash> <request>
#                             the same, and with the scripts in place, what the session server
#                             there says to <request> (its own hello, one JSON line, sent by
#                             core/rpc.sh) on the lines after: its reply, or {"exit":<code>} when
#                             rpc.sh gave none (124 when it was ended here, after 5 s), and a
#                             second reply when a second ask's differs (a server that does not
#                             outlive a call). A call of its own for each would cross a slow link
#                             one after another.
#   remote.sh wait <file> <size> <ms>
#                             returns once <file>'s size is not <size> (exit 0), or after <ms>
#                             with no change (exit 1): the pane's follow of a session there. With
#                             inotifywait it waits on the file's writes; else, or when that watch
#                             fails, it looks every 250 ms.
# hello runs before the scripts are put there, so the mod sends this file's text with the call
# (sh -c). jq, or Node 18 or later in its place (server/nojq.js runs the jq programs), is
# required; perl, lsof, sqlite3, pgrep and ps are used when present. Node is in "have" only when
# it runs and is 18 or later (THREADS_NODE names another node, as core/rpc.sh takes it), and
# "node22" is there too when it is 22.12 or later, the Node the session server needs. The scripts
# are kept in $HOME/.cache/agent-threads/core-<hash>/ (put there by remote.js BOOT, not here).
# Reads only; writes nothing. Exits 2 on a bad argument, 3 when wait's file is not there, 4 when
# the home cannot be written as JSON.
# One request to the session server here, its reply printed; ends with its exit code, or 124 when
# it had to be ended after 5 s: rpc.sh, ended, exits 7, which says no server is running. The one
# that ends it is past our own kill from then on, so its exit tells. Nothing either starts holds
# this script's output, so a server that hangs costs the 5 s and no more.
ask() {
  sh "$1/core/rpc.sh" "$2" 2> /dev/null &
  a=$!
  (sleep 5; trap '' TERM; kill "$a") > /dev/null 2>&1 < /dev/null &
  k=$!
  wait "$a" 2> /dev/null
  rc=$?
  kill "$k" 2> /dev/null
  wait "$k" 2> /dev/null && [ "$rc" != 0 ] && rc=124
  return "$rc"
}
size_of() { wc -c < "$1" 2> /dev/null | tr -d ' '; }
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
  node=${THREADS_NODE:-node}
  # One run of node answers both: 0 for 22.12 or later, 3 for 18 or later, anything else for
  # a node that is older or does not run.
  nv=1
  if command -v "$node" > /dev/null 2>&1; then
    "$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(Math.min(a * 100 + b, 2212) === 2212 ? 0 : Math.min(a, 18) === 18 ? 3 : 1)' > /dev/null 2>&1
    nv=$?
  fi
  case $nv in
  0) have="$have${have:+,}\"node\",\"node22\"" ;;
  3) have="$have${have:+,}\"node\"" ;;
  *) missing="$missing${missing:+,}\"node\"" ;;
  esac
  printf '{"home":"%s","os":"%s","hash_ok":%s,"missing":[%s],"have":[%s]}\n' "$home" "$os" "$ok" "$missing" "$have"
  if [ "$ok" = true ] && [ -n "${2:-}" ]; then
    core="$home/.cache/agent-threads/core-$hash"
    if one=$(ask "$core" "$2"); then
      printf '%s\n' "$one"
      two=$(ask "$core" "$2") || two="{\"exit\":$?}"
      [ "$two" = "$one" ] || printf '%s\n' "$two"
    else
      printf '{"exit":%s}\n' "$?"
    fi
  fi
  exit 0 ;;
wait)
  f=${1:-} size=${2:-} ms=${3:-}
  case $f in /*) ;; *) echo "bad file" >&2; exit 2 ;; esac
  case $size$ms in "" | *[!0-9]*) echo "bad size or time" >&2; exit 2 ;; esac
  [ -f "$f" ] || { echo "no file" >&2; exit 3; }
  [ "$(size_of "$f")" = "$size" ] || exit 0
  if command -v inotifywait > /dev/null 2>&1 && [ "$ms" -ge 1000 ]; then
    t0=$(date +%s)
    rc=0
    inotifywait -qq -t $((ms / 1000)) -e modify -e close_write -e move_self -e delete_self "$f" 2> /dev/null || rc=$?
    [ "$(size_of "$f")" = "$size" ] || exit 0
    # 0 is an event that left the size as it was and 2 is the time passing: both end the wait.
    # Anything else is a watch that did not hold (a watch or instance limit reached, the file
    # gone before the watch started): the rest of the wait looks every 250 ms, as with no
    # inotifywait, so the caller is not answered at once and does not ask again at once.
    case $rc in 0 | 2) exit 1 ;; esac
    # The clock is in whole seconds, so only the seconds sure to have passed are taken off (one
    # less than it shows): a watch that fails at once, as these do, leaves the whole wait.
    el=$(($(date +%s) - t0 - 1))
    [ "$el" -gt 0 ] && ms=$((ms - el * 1000))
  fi
  n=$((ms / 250))
  while [ "$n" -gt 0 ]; do
    sleep 0.25
    [ "$(size_of "$f")" = "$size" ] || exit 0
    n=$((n - 1))
  done
  exit 1 ;;
*)
  echo "usage: remote.sh hello HASH [REQUEST] | wait FILE SIZE MS" >&2
  exit 2 ;;
esac
