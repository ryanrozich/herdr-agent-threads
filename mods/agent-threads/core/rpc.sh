#!/bin/sh
# agent-threads: one request to this machine's session server, as one JSON line.
# With --daemon, the server itself (server/daemon.js) in the foreground: the mod runs that as a
# background terminal on the machine, which Herdr keeps alive, as it does not keep what an exec
# leaves running. With --ws, the server's WebSocket port and token, for the mod on this computer.
# A request goes through the server's long-lived client (server/follow.js) when it is up, which
# costs no Node start: the line is left in its box as q.<n>, n is written to the box's pipe, and
# the reply, one line, is read from a pipe made here, r.<n>. This script writes nowhere but that box.
# Without the client (its pid must be a follow.js on that box), when it cannot send the request,
# or when its reply is cut short, server/rpc.js sends it as before.
# THREADS_FOLLOW=off always sends it that way.
# With -z after the request, for a slow link, a reply over 2 KB may come packed: "gz:" and the line
# through gzip and base64. It is plain where that is no shorter, where this machine lacks either
# tool, and on the old way, so the caller tells by the first characters (a reply starts with "{").
# XDG_RUNTIME_DIR is left out on both sides, so the run folder is the one under the home (or
# its /tmp form): on this computer the server runs in a Herdr terminal, which on macOS has an
# XDG_RUNTIME_DIR the app's own calls do not, and each side would look in another folder.
# This holds on another machine too, where it moves the socket and lock. No running daemon is
# left unreachable by that: this file is part of the hash that names the socket and the
# server's terminal, so a daemon started by an older copy is another version's, which is never
# asked again and ends after its idle time, as after any update.
unset XDG_RUNTIME_DIR
node=${THREADS_NODE:-node}
command -v "$node" > /dev/null 2>&1 || { echo "no node" >&2; exit 5; }
here=$(dirname "$0")
[ "$1" = --daemon ] && exec "$node" "$here/../server/daemon.js"
z=
[ $# = 2 ] && [ "$2" = -z ] && { z=1; set -- "$1"; }
say() {
  p=
  if [ -n "$z" ] && [ "${#1}" -gt 2048 ] && command -v gzip > /dev/null 2>&1 && command -v base64 > /dev/null 2>&1; then
    p=$(printf '%s\n' "$1" | gzip -c 2> /dev/null | base64 2> /dev/null | tr -d '\n')
  fi
  if [ -n "$p" ] && [ "${#p}" -lt "${#1}" ]; then printf 'gz:%s\n' "$p"; else printf '%s\n' "$1"; fi
}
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
  # A pid alone is not enough: a client ended with no time to clean up leaves its box, and after
  # a reboot its pid can be any other process's. So the pid must be a follow.js on this box.
  # Its words come from /proc where there is one (Linux): ps there reads every process of the
  # machine to answer for one.
  if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null && [ -p "$box/in" ]; then
    words=$({ if [ -r "/proc/$pid/cmdline" ]; then tr '\0' ' ' < "/proc/$pid/cmdline"; else ps -ww -o args= -p "$pid"; fi; } 2> /dev/null)
    case $words in *"follow.js $box "*) ;; *) pid= ;; esac
  else
    pid=
  fi
  # A signal from here on ends this shell with 7 and nothing of its own left in the box. The trap
  # is set before the first file is made, so no moment has a file and no trap: it ends the two
  # jobs below if they have started, ends the reader's wait with a "!" if the pipe is open, and
  # removes this request's two files whether or not they are there yet.
  w='' j=''
  [ -n "$pid" ] && trap 'kill ${w:+"$w"} ${j:+"$j"} 2> /dev/null; { echo "!" >&3; } 2> /dev/null; rm -f "$box/r.$n" "$box/q.$n"; exit 7' HUP INT TERM
  if [ -n "$pid" ] && mkfifo "$box/r.$n" 2> /dev/null; then
    # The reply's pipe is held open here, so it is read whatever becomes of its name.
    exec 3<> "$box/r.$n"
    printf '%s\n' "$1" > "$box/q.$n"
    # Ends the wait below if the client goes away before it answers, and clears up after this
    # shell if it was ended with no time to (its reader then ends on the "!").
    (
      while kill -0 "$pid" 2> /dev/null && kill -0 "$n" 2> /dev/null; do sleep 1; done
      echo "!" >&3
      kill -0 "$n" 2> /dev/null && exit 0
      rm -f "$box/r.$n" "$box/q.$n"
    ) > /dev/null 2>&1 < /dev/null &
    w=$!
    # The reply is read by a job, so a signal ends the wait at once. Only a whole reply is
    # printed: one cut short ends with the "!" above, and the request then goes the old way.
    (
      out=$(head -n 1 <&3)
      case $out in "{"*"}") say "$out" ;; *) exit 9 ;; esac
    ) &
    j=$!
    printf '%s\n' "$n" 1<> "$box/in"
    wait "$j"
    rc=$?
    kill "$w" 2> /dev/null
    exec 3>&-
    rm -f "$box/r.$n" "$box/q.$n"
    [ "$rc" = 0 ] && exit 0
  fi
  trap - HUP INT TERM
fi
exec "$node" "$here/../server/rpc.js" "$@"
