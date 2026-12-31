#!/bin/sh
# agent-threads: read-only lookups in OpenCode's SQLite database (sqlite3 -readonly only).
#   opencode.sh db                                  the database's path, if there is one
#   opencode.sh sessions <db> <folder>...           a folder's root sessions, newest update first:
#                                                   {"id","created","updated","title","first"}, 20 at most
#                                                   2.x rows also carry "busy", when its last turn began
#   opencode.sh server-dir <port>                   the folder a local opencode server on that port runs in
#   opencode.sh peers <pid> <folder> [sure]         how many other opencode terminals run there; with
#                                                   sure, "unknown" when it counts none and could
#                                                   not look at them all
#   opencode.sh read <db> <session> <turn> <max> [limit [reasoning]]  extractor events, as extract.sh prints them
#                                                   and "reasoning" after the limit keeps the model's reasoning
#   opencode.sh seek <db> <session> <ms>            {"k":"seek","offset":N}: the turn whose prompt has that time
#   opencode.sh calls <db> <session> <call id>...   those calls' input and output, as calls.sh prints them
#   opencode.sh bytes <db> <session>                how many bytes the session's own messages and parts take
#   opencode.sh has <db> <session>                  1 when the session has a message in either layout, else 0
# OpenCode 2.x keeps sessions in session_v2 and session_message, and 1.x in session, message and
# part. The tables decide which: 2.x copies 1.x sessions into its own tables and stops writing
# the old ones. 1.19 already has an empty session_message, so it takes both.
# read works in turns, not bytes: <turn> is how many of the session's prompts are settled, and
# <max> is how many it may read, cut down when the output would pass 6 MiB (or [limit] bytes, as
# extract.sh's sixth argument: 4194304 for a session on another machine). OpenCode rewrites a
# running turn in place, so a read also returns the turns after the last finished one, each
# time, and "rewind":true tells the pane to drop what it had of them. A {"k":"settle"} event
# follows the finished turns. A read takes 40 prompts, and more only when none of those is
# finished: OpenCode 1.x writes a prompt's row when it is sent, so any number can wait behind a
# running turn, and the next read would start at the same place and never reach the later ones.
set -eu
cmd=${1:-}
[ $# -gt 0 ] && shift

q() { sqlite3 -readonly -batch -noheader -cmd ".timeout 3000" "$@"; }
# A folder or id inside an SQL string.
sql_str() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }
# Whether a database has OpenCode 2.x's tables.
v2() { [ "$(q "$1" "select count(*) from sqlite_master where type='table' and name in ('session_v2','session_message');")" = 2 ]; }
# From 2.4 2.x keeps a reply's parts in rows of their own, session_part. An older database can be
# without the table: this prints the sqlite3 command that has an empty one instead, outside the
# database. A look that fails (a locked database) is no answer: with the empty one the turns would
# be read, and settled, with nothing in them.
parts() {
  case $(q "$1" "select count(*) from sqlite_master where type='table' and name='session_part';") in
  1) ;;
  0) echo "create temp table session_part (message_id text, session_id text, ordinal integer, type text, data text);" ;;
  *) return 1 ;;
  esac
}
# The rows of 2.x that a read counts as prompts (opencode-read-v2.sql, users).
heads="'user','skill','compaction','shell','synthetic'"

# Whether process $1 is alive and this user's, so that its folder should have shown.
unseen() {
  kill -0 "$1" 2>/dev/null || return 1
  case $(ps -o stat= -p "$1" 2>/dev/null) in Z*) return 1 ;; esac
}
case "$cmd" in
db)
  db="${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode.db"
  [ -f "$db" ] || exit 1
  printf '%s\n' "$db" ;;
sessions)
  db=$1
  shift
  dirs=""
  for d in "$@"; do dirs="$dirs${dirs:+,}$(sql_str "$d")"; done
  if v2 "$db"; then
    q "$db" "select json_object('id', id, 'created', time_created, 'updated', time_updated, 'busy', time_busy, 'title', title,
        'first', (select substr(json_extract(m.data,'\$.text'), 1, 100) from session_message m
          where m.session_id = s.id and m.type = 'user' order by m.seq limit 1))
      from session_v2 s where directory in ($dirs) and parent_id is null and time_archived is null
      order by time_updated desc limit 20;"
    exit 0
  fi
  q "$db" "select json_object('id', id, 'created', time_created, 'updated', time_updated, 'title', title,
      'first', (select substr(json_extract(p.data,'\$.text'), 1, 100) from part p join message m on m.id = p.message_id
        where p.session_id = session.id and json_extract(m.data,'\$.role') = 'user' and json_extract(p.data,'\$.type') = 'text'
          and coalesce(json_extract(p.data,'\$.synthetic'), 0) = 0 order by m.time_created, p.id limit 1))
    from session where directory in ($dirs) and parent_id is null and time_archived is null
    order by time_updated desc limit 20;" ;;
server-dir)
  # The folder an OpenCode server on this machine runs in, from the port it listens on:
  # opencode attach <url> keeps its sessions there unless --dir names another.
  case ${1:-} in "" | *[!0-9]*) exit 1 ;; esac
  for p in $(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null); do
    case " $(ps -o args= -p "$p" 2>/dev/null) " in *opencode*) ;; *) continue ;; esac
    d=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    [ -n "$d" ] && { printf '%s\n' "$d"; exit 0; }
  done
  exit 1 ;;
peers)
  n=0
  blind=
  others=$(pgrep -x opencode 2>/dev/null) || [ $? -eq 1 ] || blind=1
  for p in $others; do
    [ "$p" = "$1" ] && continue
    # OpenCode 2.x terminals share one background "opencode serve", which is not a terminal.
    case " $(ps -o args= -p "$p" 2>/dev/null) " in *" serve "*) continue ;; esac
    at=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    [ "$at" = "$2" ] && n=$((n + 1))
    [ -n "${3:-}" ] && [ -z "$at" ] && unseen "$p" && blind=1
  done
  [ -n "${3:-}" ] && [ "$n" = 0 ] && [ -n "$blind" ] && n=unknown
  printf '%s\n' "$n" ;;
read)
  db=$1 sid=$2 off=$3 max=$4 limit=${5:-6291456}
  case $sid in "" | *[!0-9A-Za-z_-]*) echo "bad session id" >&2; exit 2 ;; esac
  case $off$max in "" | *[!0-9]*) echo "bad offset" >&2; exit 2 ;; esac
  case $limit in "" | *[!0-9]*) echo "bad limit" >&2; exit 2 ;; esac
  [ -f "$db" ] || { echo '{"k":"missing"}'; exit 0; }
  think=0
  [ "${6:-}" = reasoning ] && think=1
  prev=0
  [ "$off" -eq 0 ] || prev=$((off - 1))
  # anchor: the last settled prompt. An undone turn can be replaced without changing the count.
  sql=opencode-read.sql none=
  if v2 "$db"; then
    sql=opencode-read-v2.sql
    none=$(parts "$db") || exit 3
    file=$(q "$db" "select json_object('k', 'file', 'size', count(*), 'head', coalesce(min(id), ''),
        'anchor', (select id from session_message where session_id='$sid' and type in ($heads)
          order by seq limit 1 offset $prev))
      from session_message where session_id='$sid' and type in ($heads);")
  else
    file=$(q "$db" "select json_object('k', 'file', 'size', count(*), 'head', coalesce(min(id), ''),
        'anchor', (select id from message where session_id='$sid' and json_extract(data,'\$.role')='user'
          order by time_created, id limit 1 offset $prev))
      from message where session_id='$sid' and json_extract(data,'\$.role')='user';")
  fi
  printf '%s\n' "$file"
  here=$(dirname "$0")
  # The events of $1 prompts, and whether some come to more than the limit.
  events() {
    sqlite3 -readonly -batch -noheader -cmd ".timeout 3000" -cmd ".parameter set :sid '$sid'" \
      -cmd ".parameter set :off $off" -cmd ".parameter set :win $1" -cmd ".parameter set :think $think" -cmd "$none" "$db" < "$here/$sql"
  }
  over() { [ "$(printf '%s\n' "$1" | wc -c | tr -d ' ')" -gt "$limit" ]; }
  win=$max
  [ "$win" -gt 40 ] && win=40
  while :; do
    ev=$(events "$win")
    over "$ev" && [ "$win" -gt 1 ] || break
    win=$((win / 2))
  done
  # None of the 40 is finished: all that are left, or half of them and so on while that is over
  # the limit. The halving stops at 40, whose read above then stands, also where a few more fit.
  left=${file#*'"size":'}
  left=$((${left%%,*} - off))
  [ "$left" -gt "$max" ] && left=$max
  if [ "$win" -eq 40 ] && [ "$left" -gt 40 ]; then
    case $ev in *'"k":"chunk","used":0,'*)
      while [ "$left" -gt 40 ]; do
        more=$(events "$left")
        over "$more" || { ev=$more; break; }
        left=$((left / 2))
      done ;;
    esac
  fi
  printf '%s\n' "$ev" ;;
seek)
  # How many of the session's prompts come before the first one with this time (in ms), which is
  # the <turn> a read of that one starts at, or null when none has it.
  db=$1 sid=$2 ms=${3:-}
  case $sid in "" | *[!0-9A-Za-z_-]*) echo "bad session id" >&2; exit 2 ;; esac
  case $ms in "" | *[!0-9]*) echo "bad time" >&2; exit 2 ;; esac
  [ -f "$db" ] || { echo '{"k":"missing"}'; exit 0; }
  if v2 "$db"; then
    from="session_message where session_id='$sid' and type in ($heads)" by=seq
  else
    from="message where session_id='$sid' and json_extract(data,'\$.role')='user'" by="time_created, id"
  fi
  q "$db" "select json_object('k', 'seek', 'offset', (select n from
    (select time_created t, row_number() over (order by $by) - 1 n from $from) where t = $ms order by n limit 1));" ;;
bytes | has)
  # For the session server's search index: the database holds every session, so its file says
  # neither how long one is nor whether it is still there. Both go by an index on session_id.
  db=$1 sid=$2
  case $sid in "" | *[!0-9A-Za-z_-]*) echo "bad session id" >&2; exit 2 ;; esac
  [ -f "$db" ] || { echo "no database" >&2; exit 3; }
  # A look that fails (a locked database) is no answer, where v2 above takes it for 1.x: a 0 here
  # lets go of a session's index.
  have=$(q "$db" "select name from sqlite_master where type='table' and name in ('session_v2','session_message','session_part','message');") || exit 3
  have=" $(printf '%s' "$have" | tr '\n' ' ') "
  if [ "$cmd" = has ]; then
    # In either layout: a session 2.x has not copied yet is only in 1.x's tables.
    any=
    for t in session_message message; do
      case $have in *" $t "*) any="$any${any:+ or }exists (select 1 from $t where session_id='$sid')" ;; esac
    done
    [ -n "$any" ] || { echo "no messages table" >&2; exit 3; }
    q "$db" "select $any;"
    exit 0
  fi
  # In the layout read goes by, so a session 2.x has not copied yet has 0 bytes, as it has no turns.
  tables="message part"
  case $have in *" session_v2 "*) case $have in *" session_message "*) tables=session_message ;; esac ;; esac
  case $tables$have in "session_message "*" session_part "*) tables="session_message session_part" ;; esac
  # $1: the length of a row's data.
  total() {
    sum=0
    for t in $tables; do sum="$sum + (select coalesce(sum($1), 0) from $t where session_id='$sid')"; done
    q "$db" "select $sum;"
  }
  # octet_length takes a text's length without reading the text. sqlite3 has it from 3.43; an
  # older one reads each of the session's rows for it.
  total "octet_length(data)" 2>/dev/null || total "length(cast(data as blob))" ;;
calls)
  # Level 3: the tool calls with these ids, from 2.x's session_message table when it has the
  # session, else from 1.x's part table (2.x copies 1.x sessions, and 1.19 has both tables).
  db=$1 sid=$2
  shift 2
  case $sid in "" | *[!0-9A-Za-z_-]*) echo "bad session id" >&2; exit 2 ;; esac
  [ -f "$db" ] || { echo "no database" >&2; exit 3; }
  ids=
  for id in "$@"; do
    case $id in "" | *[!0-9A-Za-z_.:\|-]*) echo "bad call id" >&2; exit 2 ;; esac
    ids="$ids${ids:+,}\"$id\""
  done
  [ -n "$ids" ] || exit 0
  here=$(dirname "$0")
  # A result's first 24 KB for the panel. For the ATIF export (THREADS_WHOLE=1) the whole of
  # it up to 4,194,304 characters, and past that a marker with its whole length.
  cap=24576 mark=0
  [ "${THREADS_WHOLE:-}" = 1 ] && cap=4194304 mark=1
  # The session server's paged detail (THREADS_WHOLE=2): the whole of it, cut there in pages.
  [ "${THREADS_WHOLE:-}" = 2 ] && cap=2147483647 mark=0
  # calls.sh --page out:<from>:<max> (the detail's pages): that page of the result, with its
  # whole length in characters on the same line ("chars"). calls.sh has checked the numbers.
  off=0 page=0
  [ "${THREADS_PART:-}" = out ] && off=${THREADS_FROM:-0} cap=${THREADS_MAX:-24576} mark=0 page=1
  # THREADS_ARGS=1 (the ATIF export): each call's whole input as well.
  args=0
  [ "${THREADS_ARGS:-}" = 1 ] && args=1
  sql=opencode-calls.sql none=
  if v2 "$db" && [ "$(q "$db" "select count(*) from (select 1 from session_message where session_id='$sid' limit 1);")" = 1 ]; then
    sql=opencode-calls-v2.sql
    none=$(parts "$db") || exit 3
  fi
  sqlite3 -readonly -batch -noheader -cmd ".timeout 3000" -cmd ".parameter set :sid '$sid'" \
    -cmd ".parameter set :ids '[$ids]'" -cmd ".parameter set :cap $cap" -cmd ".parameter set :mark $mark" \
    -cmd ".parameter set :off $off" -cmd ".parameter set :page $page" -cmd ".parameter set :args $args" -cmd "$none" "$db" < "$here/$sql" ;;
*)
  echo "usage: opencode.sh db|sessions|peers|read|seek|calls|bytes|has ..." >&2
  exit 2 ;;
esac
