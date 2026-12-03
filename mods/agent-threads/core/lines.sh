# shellcheck shell=sh disable=SC2034,SC2154
# (threads_core comes from the script that sources this, and lines_note goes back to it.)
# agent-threads: sourced by extract.sh, calls.sh and locate.sh, after they set threads_core to
# this folder. lines is a filter that writes each line of its input as one JSON string, for
# jq to read as JSON (never with -R, whose 4 KB pieces split a character that crosses one).
# perl's lines.pl keeps every character whole. Without perl, jq's raw read is the stand-in
# (broken characters are better than no chat; Node's, on a machine without jq, keeps them
# whole), and lines_note marks extract.sh's chunk line so the pane's debug report can say so.
# whole <file> <from> and line_end <file> <from> say where lines end, as ends.pl does. Without
# perl they use tail and head, which are right on macOS and with GNU coreutils.
# jqp <program> <jq arguments>... runs jq, or on a machine with Node and no jq the same program
# in JavaScript (server/nojq.js, which reads only the --arg values of what jq is given).
# THREADS_NOJQ=1 takes the Node path even with jq there, for the tests. threads_pick sets
# threads_jq to which (jq, node for Node 18 or later, or empty with neither), once: a script
# that tests threads_jq itself calls it first. Asking Node its version takes a moment, so it is
# asked only when jq is not there.
threads_node=${THREADS_NODE:-node}
threads_pick() {
  [ -n "${threads_jq+set}" ] && return 0
  if [ "${THREADS_NOJQ:-}" != 1 ] && command -v jq > /dev/null 2>&1; then
    threads_jq=jq
  elif command -v "$threads_node" > /dev/null 2>&1 \
    && "$threads_node" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)' 2> /dev/null; then
    threads_jq=node
  else
    threads_jq=
  fi
}
nojq() { "$threads_node" "$threads_core/../server/nojq.js" "$@"; }
jqp() {
  jqp_name=$1
  shift
  threads_pick
  if [ "$threads_jq" = node ]; then nojq "$jqp_name" "$@"; else jq "$@"; fi
}
# prefilter <name> <arguments>... stands in for one of the perl line filters (the ones in
# extract.sh and calls.sh, each beside its call) on a machine without perl: Node 18 or later
# runs the same filter from server/nojq.js. With neither, the lines go on as they are and jq
# does all the work: slower (about 4 MB a second where results are most of the bytes), and a
# Codex call then has no result time or failed mark. The one thing a filter does that jq
# cannot do after it is the Codex read from an ordinal (THREADS_FROM_ORDINAL, extract.sh): awk
# keeps the same lines there, by the ordinal in each line's first 120 bytes.
prefilter() {
  if [ -z "${threads_pre+set}" ]; then
    if command -v "$threads_node" > /dev/null 2>&1 \
      && "$threads_node" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)' 2> /dev/null; then
      threads_pre=node
    else
      threads_pre=
    fi
  fi
  if [ "$threads_pre" = node ]; then
    nojq "$@"
  elif [ "$1" = pre-codex ] && case ${THREADS_FROM_ORDINAL:-} in "" | *[!0-9]*) false ;; esac; then
    LC_ALL=C awk -v from="$THREADS_FROM_ORDINAL" '{
      h = substr($0, 1, 120)
      if (!match(h, /^[{]"timestamp":"[^"\\]*","ordinal":[0-9]+/)) next
      o = substr(h, 1, RLENGTH)
      sub(/.*:/, "", o)
      if (!(o + 0 < from + 0)) print
    }'
  else
    cat
  fi
}
if command -v perl > /dev/null 2>&1; then
  threads_perl=1
  lines() { perl "$threads_core/lines.pl"; }
  whole() { perl "$threads_core/ends.pl" whole "$1" "$2"; }
  line_end() { perl "$threads_core/ends.pl" next "$1" "$2"; }
  lines_note=
else
  threads_perl=
  lines() { jqp raw -R .; }
  whole() {
    n=$(wc -c < "$1" | tr -d ' ')
    if [ "$n" -gt "$2" ] && [ "$(tail -c 1 "$1" | od -An -c | tr -d ' ')" != '\n' ]; then
      n=$((n - $(tail -n 1 "$1" | wc -c | tr -d ' ')))
    fi
    [ "$n" -ge "$2" ] || n=$2
    echo "$n"
  }
  line_end() {
    n=$(wc -c < "$1" | tr -d ' ')
    e=$(($2 + $(tail -c +$(($2 + 1)) "$1" | head -n 1 | wc -c | tr -d ' ')))
    if [ "$e" -le "$2" ] || { [ "$e" -ge "$n" ] && [ "$(tail -c 1 "$1" | od -An -c | tr -d ' ')" != '\n' ]; }; then e=-1; fi
    echo "$e"
  }
  lines_note=',"noperl":true'
fi
