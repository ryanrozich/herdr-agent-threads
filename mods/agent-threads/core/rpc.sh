#!/bin/sh
# agent-threads: one request to this machine's session server, as one JSON line.
# With --daemon, the server itself (server/daemon.js) in the foreground: the mod runs that as a
# background terminal on the machine, which Herdr keeps alive, as it does not keep what an exec
# leaves running.
# A request goes through the server's long-lived client (server/follow.js) when it is up, which
# costs no Node start: the line is left in its box as q.<n>, n is written to the box's pipe, and
# the reply, one line, is read from a pipe made here, r.<n>. This script writes nowhere but that box.
# Without the client, or when it cannot send the request, server/rpc.js sends it as before.
# THREADS_FOLLOW=off always sends it that way.
node=${THREADS_NODE:-node}
command -v "$node" > /dev/null 2>&1 || { echo "no node" >&2; exit 5; }
here=$(dirname "$0")
[ "$1" = --daemon ] && exec "$node" "$here/../server/daemon.js"
case $# in 1) one=1 ;; *) one= ;; esac
case $1 in -* | "" | *"
"*) one= ;; esac
if [ -n "$one" ] && [ "${THREADS_FOLLOW:-on}" != off ]; then
  d=$(cd "$here/.." && pwd)
  case $d in */core-*) h=${d##*/core-} ;; *) h=dev ;; esac
  case $h in "" | *[!0-9a-f]*) h=dev ;; esac
  box="${HOME%/}/.cache/agent-threads/run/follow-$h"
  pid=$(cat "$box/pid" 2> /dev/null)
  case $pid in "" | *[!0-9]*) pid= ;; esac
  n=$$
  umask 077
  if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null && [ -p "$box/in" ] && mkfifo "$box/r.$n" 2> /dev/null; then
    # The reply's pipe is held open here, so it is read whatever becomes of its name.
    exec 3<> "$box/r.$n"
    trap 'rm -f "$box/r.$n" "$box/q.$n"; exit 7' HUP INT TERM
    printf '%s\n' "$1" > "$box/q.$n"
    # Ends the wait below if the client goes away before it answers.
    ( while kill -0 "$pid" 2> /dev/null; do sleep 1; done; echo "!" >&3 ) > /dev/null 2>&1 < /dev/null &
    w=$!
    printf '%s\n' "$n" 1<> "$box/in"
    out=$(head -n 1 <&3)
    kill "$w" 2> /dev/null
    exec 3>&-
    rm -f "$box/r.$n" "$box/q.$n"
    trap - HUP INT TERM
    case $out in "{"*) printf '%s\n' "$out"; exit 0 ;; esac
  fi
fi
exec "$node" "$here/../server/rpc.js" "$@"
