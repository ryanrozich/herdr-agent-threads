#!/bin/sh
# agent-threads: a pane's hold on pins.json while it saves (pinlock.js holdPins), against a session
# server that saves it at the same moment. The lock is a folder beside the file, pins.lock, with
# one empty file in it named by its holder (server/pins.js takeLock takes the same one).
# Usage: pinlock.sh take <Herdr's folder> <token>     waits half a second at most
#        pinlock.sh drop <Herdr's folder> <token>     removes the lock when it is this token's
# Exit 0: taken, or dropped. 2: a bad argument. 3: the mod has no folder there yet, so there is
# nothing to lock. 4: another holder kept it.
set -u
umask 077
mode=$1
dir=$2/data/agent-threads
token=$3
# A lock this old was left by a program that ended: it is held for a few milliseconds.
old=5
case $token in "" | *[!0-9a-z]*) echo "bad token" >&2; exit 2 ;; esac
lock=$dir/pins.lock

# Only its holder's name is in it, so another's lock stays.
drop() {
  rm "$lock/$token" 2> /dev/null && rmdir "$lock" 2> /dev/null
}
is_old() {
  at=$(stat -c %Y "$lock" 2> /dev/null || stat -f %m "$lock" 2> /dev/null)
  case $at in "" | *[!0-9]*) return 1 ;; esac
  past=$(($(date +%s) - at))
  [ "${past#-}" -gt "$old" ]
}

case $mode in
  drop)
    drop
    exit 0
    ;;
  take) ;;
  *) echo "bad mode" >&2; exit 2 ;;
esac

[ -d "$dir" ] || exit 3
n=0
while [ "$n" -lt 20 ]; do
  n=$((n + 1))
  if mkdir "$lock" 2> /dev/null; then
    # Another can have taken the empty folder for an old one, and even have a new one there.
    if touch "$lock/$token" 2> /dev/null; then
      [ "$(ls -A "$lock" 2> /dev/null)" = "$token" ] && exit 0
      drop
    fi
  # Moved to a name of its own first, which only one can do. Of a link, only the link goes.
  elif is_old && mv "$lock" "$lock.$token" 2> /dev/null; then
    rm -rf "$lock.$token"
  fi
  sleep 0.025
done
exit 4
