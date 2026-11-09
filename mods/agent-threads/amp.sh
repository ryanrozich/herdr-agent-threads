#!/bin/sh
# agent-threads: read-only lookups for Amp, whose threads live on Amp's server.
#   amp.sh cache                                the folder Amp keeps its thread logs in
#   amp.sh threads <folder>...                  "<mtime> <thread id>" for the threads Amp last
#                                               ran in these folders, newest first
#   amp.sh peers <pid> <folder>                 how many other amp terminals run there
#   amp.sh read <log> <turn> <max>              extractor events, as opencode.sh read prints them
#   amp.sh label <log>                          a thread's title, else its first prompt
# Amp writes a log for each thread it runs (<cache>/logs/threads/<thread id>.log), which grows
# as the thread does, and records the last thread it ran in a folder under its data folder
# (last-threads/<first 16 hex of the folder's sha256>[-<n>]-<mode>-session.json, holding the
# id). It keeps the thread itself on its server: read and label run Amp's own
# `amp threads export <id>`, which needs the network and the login Amp already has, and
# changes nothing. read works in turns, like opencode.sh read: <turn> is how many of the
# thread's prompts are settled; the export is the whole thread, so <max> is not needed.
# AMP_BIN names the amp program (tests use a stand-in).
set -eu
cmd=${1:-}
[ $# -gt 0 ] && shift

data="${XDG_DATA_HOME:-$HOME/.local/share}/amp"
amp_bin() {
  if [ -n "${AMP_BIN:-}" ]; then printf '%s\n' "$AMP_BIN"; return; fi
  command -v amp 2>/dev/null || printf '%s\n' "$HOME/.amp/bin/amp"
}
# A thread id from a log path.
thread_of() {
  t=$(basename "$1" .log)
  case $t in T-*) ;; *) return 1 ;; esac
  case $t in *[!0-9A-Za-z-]*) return 1 ;; esac
  printf '%s\n' "$t"
}

case "$cmd" in
cache)
  printf '%s\n' "${XDG_CACHE_HOME:-$HOME/.cache}/amp" ;;
threads)
  for d in "$@"; do
    h=$(printf '%s' "$d" | shasum -a 256 | cut -c 1-16)
    for f in "$data/last-threads/$h"-*interactive-session.json "$data/last-threads/$h"-*execute-session.json; do
      [ -f "$f" ] || continue
      id=$(jq -r 'if type == "string" then . else (.threadId // .id // empty) end' "$f" 2>/dev/null) || continue
      case $id in T-*) printf '%s %s\n' "$(date -r "$f" +%s)" "$id" ;; esac
    done
  done | sort -rn | awk '!seen[$2]++' ;;
peers)
  # amp is a native program named amp; its plugin runner is "amp run <script>", not a terminal.
  n=0
  for p in $(pgrep -x amp 2>/dev/null || true); do
    [ "$p" = "$1" ] && continue
    case " $(ps -o args= -p "$p" 2>/dev/null) " in *" run "*) continue ;; esac
    [ "$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)" = "$2" ] && n=$((n + 1))
  done
  printf '%s\n' "$n" ;;
read)
  log=$1 off=$2
  case $off in "" | *[!0-9]*) echo "bad offset" >&2; exit 2 ;; esac
  id=$(thread_of "$log") || { echo "bad thread log" >&2; exit 2; }
  [ -f "$log" ] || { echo '{"k":"missing"}'; exit 0; }
  json=$("$(amp_bin)" threads export "$id" 2>/dev/null) || { echo "amp threads export $id failed" >&2; exit 3; }
  printf '%s\n' "$json" | jq -c --argjson off "$off" -f "$(dirname "$0")/extract-amp.jq" ;;
label)
  id=$(thread_of "$1") || exit 1
  "$(amp_bin)" threads export "$id" 2>/dev/null \
    | jq -r 'if (.title // "") != "" then .title
      else ([.messages[]? | select(.role == "user") | .content[]? | select(.type == "text") | .text] | first // "") end
      | gsub("\\s+"; " ") | .[0:100]' 2>/dev/null ;;
*)
  echo "usage: amp.sh cache|threads|peers|read|label ..." >&2
  exit 2 ;;
esac
