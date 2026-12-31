#!/bin/sh
# shellcheck disable=SC2154 # threads_jq is set by threads_pick, in core/lines.sh
# agent-threads: read-only lookups for finding a terminal's Claude Code, Codex, Pi, Cursor or
# Antigravity transcript.
#   locate.sh find <claude-home> <id>                the transcript for a session id (real path)
#   locate.sh folder <projects> <slug> [cwd-json]    the project folder for a working directory
#                                                    (with cwd-json, also scans for a folder
#                                                    whose newest transcript ran there)
#   locate.sh list <folder>                          "<mtime> <bytes> <path>", newest first, 20 at most
#   locate.sh names <folder>                         its real path, then every transcript path in it
#   locate.sh held <claude-home> [own-pid]           session ids other live claude processes record
#   locate.sh copy <claude-home> <file> [own-pid]    the newest transcript in the file's folder that
#                                                    is a copy of it written after it, and since
#                                                    process own-pid started, which no other live
#                                                    claude process records
#   locate.sh session <claude-home> <pid>           what process pid's session record says and the
#                                                    two lookups after it, in one call for a slow
#                                                    link: three lines (the session id it names,
#                                                    find's answer for it, copy's, each blank when
#                                                    there is none), then the record as it is
#   locate.sh same-start <file> <copy>               exits 0 when the second starts as the first
#                                                    does and went on from its end
#   locate.sh codex-dir                              the folder Codex keeps its sessions in
#   locate.sh codex-open <pid>                       the session file a Codex process has open
#   locate.sh codex-find <id>                        the session file for a Codex session id
#   locate.sh codex-daemons                          the pids of Codex's app-server processes
#   locate.sh codex-held                             the session files they hold
#   locate.sh mtimes <file>...                       each file's last write, "<mtime> <path>"
#   locate.sh codex-meta <file>...                   each one's folder, start and origin (JSON lines)
#   locate.sh codex-peers <pid> <folder> [sure]      how many other codex terminals run there; with
#                                                    sure (as for the peers below), "unknown" when
#                                                    it counts none and could not look at them all
#   locate.sh claude-bg <sessions dir> <id|name>     the session id of a claude --bg session
#   locate.sh pi-dir                                 the folder Pi keeps its sessions in
#   locate.sh pi-peers <pid> <folder> [sure]         how many other pi processes run there
#   locate.sh pi-calls <file>                        whether a Pi session waits for a call's result: yes or no
#   locate.sh pi-label <file>                        a Pi session's name, else its first prompt
#   locate.sh cursor-dir                             the folder Cursor keeps its data in
#   locate.sh cursor-open <pid>                      the chat store a Cursor process has open
#   locate.sh cursor-find <data> <id>                the transcript for a Cursor chat id
#   locate.sh cursor-list <folder>                   a project's transcripts, as list prints them
#   locate.sh cursor-peers <pid> <folder> [sure]     how many other Cursor processes run there
#   locate.sh cursor-label <file>                    a Cursor chat's first prompt
#   locate.sh agy-dir                                the folder Antigravity's CLI keeps its data in
#   locate.sh agy-open <pid>                         the conversation folder an agy process has open
#   locate.sh etime <pid>                            how long a process has run (ps -o etime)
#   locate.sh age <harness> <pid> [<where> [id]]    how long the oldest program that works on a session
#                                                    has run, as etime prints it: pid's own, or that of
#                                                    another one on the same session. claude: its home
#                                                    and the session's id. codex: the session's file.
#                                                    opencode: neither, and nothing when another
#                                                    opencode runs, since none says on which session
#                                                    it is
# Exits 1 when nothing is found. Reads only; writes nothing. On a machine without jq the few
# lookups that read JSON run their jq programs under Node (jqp and nojq, core/lines.sh).
set -u
# shellcheck disable=SC2034 # read by lines.sh
threads_core=$(dirname "$0")/core
# shellcheck source=core/lines.sh
. "$threads_core/lines.sh"
cmd=${1:-}
[ $# -gt 0 ] && shift
# What each message line read from stdin says: the start of its "message" value (the role, the
# model's own message id, the first words), cut before any id or time of the line's own. A copy
# of a conversation under a new session id (written after a login to another account, or by a
# fork) says the same in the same order, whatever ids and times its lines were given.
said() {
  LC_ALL=C awk '{ i = index($0, "\"message\":"); if (!i) next; s = substr($0, i, 240)
    n = split("\"uuid\": \"parentUuid\": \"sessionId\": \"timestamp\": \"promptId\": \"requestId\":", k, " ")
    for (j = 1; j <= n; j++) { c = index(s, k[j]); if (c) s = substr(s, 1, c - 1) }
    print s }'
}
# A transcript's first eight message lines, as said prints them.
lead() { head -c 4194304 "$1" 2>/dev/null | said | head -n 8; }
# Whether two leads start alike: line for line as far as the shorter goes, over two lines at
# the least with a reply among them (the lines a /clear starts with are the same everywhere).
alike() {
  na=$(printf '%s\n' "$1" | grep -c '')
  nb=$(printf '%s\n' "$2" | grep -c '')
  [ "$na" -le "$nb" ] || na=$nb
  [ -n "$1" ] && [ -n "$2" ] && [ "$na" -ge 2 ] || return 1
  a=$(printf '%s\n' "$1" | head -n "$na")
  [ "$a" = "$(printf '%s\n' "$2" | head -n "$na")" ] || return 1
  case $a in *'"role":"assistant"'*) return 0 ;; esac
  return 1
}
# Whether file $2 went on from where file $1 ends: it holds what $1's last four message lines
# say, one after the other. So does a copy taken one or two message lines before the end (a
# command's own lines, written after it). A fork taken from an earlier turn holds none of them.
goes_on() {
  ends=$(tail -c 16777216 "$1" 2>/dev/null | said | tail -n 6)
  [ -n "$ends" ] || return 1
  said < "$2" 2>/dev/null | ENDS=$ends LC_ALL=C awk '
    BEGIN { n = split(ENVIRON["ENDS"], e, "\n") }
    { for (o = 0; o < 3 && 0 < n - o - 3; o++) {
        if ($0 == e[n - o - 3 + m[o]]) { if (++m[o] == 4) { ok = 1; exit } }
        else m[o] = ($0 == e[n - o - 3]) ? 1 : 0
      } }
    END { exit !ok }'
}
# Whether process $1 is alive and this user's, so that its folder should have shown.
unseen() {
  kill -0 "$1" 2>/dev/null || return 1
  case $(ps -o stat= -p "$1" 2>/dev/null) in Z*) return 1 ;; esac
}
case "$cmd" in
find)
  for f in "$1"/projects/*/"$2".jsonl; do
    [ -f "$f" ] || continue
    d=$(cd -P "$(dirname "$f")" && pwd -P) && printf '%s/%s.jsonl\n' "$d" "$2" && exit 0
  done
  exit 1 ;;
folder)
  if cd -P "$1/$2" 2>/dev/null; then pwd -P; exit 0; fi
  [ -n "${3:-}" ] || exit 1
  # Another Claude Code version may name the folder differently: use the folder whose newest
  # transcript was written in this working directory.
  want="\"cwd\":\"$3\""
  for d in "$1"/*/; do
    f=$(cd "$d" 2>/dev/null && ls -t -- *.jsonl 2>/dev/null | head -n 1)
    [ -n "$f" ] || continue
    if head -c 65536 "$d$f" | LC_ALL=C grep -m 1 -o '"cwd":"[^"]*"' | head -n 1 | grep -qxF "$want"; then
      cd -P "$d" && pwd -P && exit 0
    fi
  done
  exit 1 ;;
list)
  cd -P "$1" 2>/dev/null || exit 1
  d=$(pwd -P)
  ls -t -- *.jsonl 2>/dev/null | head -n 20 | while IFS= read -r f; do
    printf '%s %s %s/%s\n' "$(date -r "$f" +%s)" "$(wc -c < "$f" | tr -d ' ')" "$d" "$f"
  done ;;
names)
  cd -P "$1" 2>/dev/null || exit 1
  d=$(pwd -P)
  printf '%s\n' "$d"
  for f in *.jsonl; do [ -f "$f" ] && printf '%s/%s\n' "$d" "$f"; done
  exit 0 ;;
held)
  own=${2:-}
  threads_pick
  for f in "$1"/sessions/*.json; do
    [ -f "$f" ] || continue
    pid=$(basename "$f" .json)
    [ "$pid" = "$own" ] && continue
    ps -p "$pid" >/dev/null 2>&1 || continue
    if [ "$threads_jq" = node ]; then printf '%s\0' "$f"; else jq -r '.sessionId // empty' "$f" 2>/dev/null; fi
  done | if [ "$threads_jq" = node ]; then nojq session-ids 2>/dev/null; else cat; fi
  exit 0 ;;
copy)
  # After a login to another account Claude Code writes the conversation again under a new
  # session id, in the same folder, and goes on there, while its session record can still name
  # the id it left. The files written after <file>, newest first, are few: only they are read.
  cd -P "$(dirname "$2")" 2>/dev/null || exit 1
  d=$(pwd -P)
  base=$(basename "$2")
  [ -f "$base" ] || exit 1
  newer=$(ls -t -- *.jsonl 2>/dev/null | awk -v b="$base" '$0 == b { exit } { print }' | head -n 50)
  [ -n "$newer" ] || exit 1
  want=$(lead "$base")
  [ -n "$want" ] || exit 1
  # When the terminal's claude started, from how long it has run ([[dd-]hh:]mm:ss): a copy last
  # written before then is not one this process went on in (a claude resumed on the older
  # session, with its copy in the folder, is in the older one).
  since=0
  ran=$(ps -o etime= -p "${3:-0}" 2>/dev/null | awk '{ d = 0; t = $1; if (split(t, a, "-") == 2) { d = a[1]; t = a[2] } n = split(t, p, ":"); s = 0; for (i = 1; i <= n; i++) s = s * 60 + p[i]; print d * 86400 + s }')
  [ -n "$ran" ] && since=$(($(date +%s) - ran - 1))
  held=
  asked=
  while IFS= read -r f; do
    at=$(date -r "$f" +%s 2>/dev/null) || continue
    [ "$at" -ge "$since" ] || continue
    alike "$want" "$(lead "$f")" || continue
    goes_on "$base" "$f" || continue
    # Another live claude records it (a fork of the session in another terminal): that one's.
    if [ -z "$asked" ]; then asked=1; held=$(sh "$0" held "$1" "${3:-}"); fi
    printf '%s\n' "$held" | grep -qxF "${f%.jsonl}" && continue
    printf '%s/%s\n' "$d" "$f"
    exit 0
  done <<LIST
$newer
LIST
  exit 1 ;;
session)
  case ${2:-} in "" | *[!0-9]*) echo "bad pid" >&2; exit 2 ;; esac
  rec=$(cat "$1/sessions/$2.json" 2>/dev/null) || exit 1
  id=$(printf '%s\n' "$rec" | sed -n 's/.*"sessionId"[[:space:]]*:[[:space:]]*"\([0-9a-f-]*\)".*/\1/p' | head -n 1)
  file='' copy=''
  [ -n "$id" ] && file=$(sh "$0" find "$1" "$id")
  [ -n "$file" ] && copy=$(sh "$0" copy "$1" "$file" "$2")
  printf '%s\n%s\n%s\n%s\n' "$id" "$file" "$copy" "$rec" ;;
same-start)
  alike "$(lead "$1")" "$(lead "$2")" || exit 1
  goes_on "$1" "$2" || exit 1
  echo same ;;
codex-dir)
  printf '%s\n' "${CODEX_HOME:-$HOME/.codex}/sessions" ;;
codex-open)
  # A process keeps its session file open, and its subagents' too, so the newest file whose
  # first line does not mark it a subagent is the terminal's. A launcher runs the real program
  # as a child.
  pids="$1 $(pgrep -P "$1" 2>/dev/null | tr '\n' ' ')"
  # shellcheck disable=SC2086 # the pids are meant to split
  files=$(for p in $pids; do lsof -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E '/rollout-[^/]*\.jsonl$' || true; done | sort -u)
  [ -n "$files" ] || exit 1
  printf '%s\n' "$files" | while IFS= read -r f; do
    [ -f "$f" ] && printf '%s %s\n' "$(date -r "$f" +%s)" "$f"
  done | sort -rn | cut -d ' ' -f 2- | while IFS= read -r f; do
    if ! head -c 65536 "$f" | head -n 1 | LC_ALL=C grep -q '"source":{"subagent"'; then printf '%s\n' "$f"; exit 0; fi
  done
  exit 0 ;;
codex-daemons)
  # Plain codex runs its sessions in Codex's app-server daemon (codex app-server --listen
  # unix://); the ChatGPT app runs app servers too. Its pid-update loop holds no session.
  ps -axo pid=,args= 2>/dev/null | awk '/codex/ && / app-server/ && !/pid-update-loop/ { print $1 }' ;;
codex-held)
  # The session files Codex's app servers hold open, one path a line. THREADS_CODEX_DAEMONS
  # (pids) replaces the search, for the tests.
  pids=${THREADS_CODEX_DAEMONS:-$(sh "$0" codex-daemons)}
  [ -n "$pids" ] || exit 1
  # shellcheck disable=SC2086 # the pids are meant to split
  files=$(for p in $pids; do lsof -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E '/rollout-[^/]*\.jsonl$' || true; done | sort -u)
  [ -n "$files" ] || exit 1
  printf '%s\n' "$files" ;;
mtimes)
  # "<mtime> <path>" for each file that exists.
  for f in "$@"; do [ -f "$f" ] && printf '%s %s\n' "$(date -r "$f" +%s)" "$f"; done
  exit 0 ;;
codex-meta)
  # For each session file, its first line's folder, start, originator and subagent mark, and
  # its last write: {"path","mtime","cwd","ts","origin","sub"}.
  threads_pick
  if [ "$threads_jq" = node ]; then nojq codex-meta "$@" 2>/dev/null; exit 0; fi
  for f in "$@"; do
    [ -f "$f" ] || continue
    head -n 1 "$f" | jq -c --arg p "$f" --argjson m "$(date -r "$f" +%s)" '{path: $p, mtime: ($m * 1000), cwd: (.payload.cwd // null),
      ts: (.payload.timestamp // .timestamp // null), origin: (.payload.originator // null),
      sub: ((((.payload.source | type) == "object") and (.payload.source | has("subagent"))) or (.payload.thread_source == "subagent"))}' 2>/dev/null || true
  done ;;
codex-peers)
  # Codex terminals in the folder, not counting this one, its own children (a launcher runs
  # the real program as a child) or the app servers.
  n=0
  blind=
  others=$(pgrep -x codex 2>/dev/null) || [ $? -eq 1 ] || blind=1
  for p in $others; do
    [ "$p" = "$1" ] && continue
    [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$1" ] && continue
    case " $(ps -o args= -p "$p" 2>/dev/null) " in *" app-server"*) continue ;; esac
    at=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    [ "$at" = "$2" ] && n=$((n + 1))
    [ -n "${3:-}" ] && [ -z "$at" ] && unseen "$p" && blind=1
  done
  [ -n "${3:-}" ] && [ "$n" = 0 ] && [ -n "$blind" ] && n=unknown
  printf '%s\n' "$n" ;;
claude-bg)
  # claude attach <id|name> writes no session record; the background session's own record
  # (kind "bg", its process alive) names it: by the start of its id, else its name, else the
  # one name that holds the words.
  [ -n "${2:-}" ] || exit 1
  threads_pick
  recs=$(if [ "$threads_jq" = node ]; then nojq claude-bg "$1"/*.json 2>/dev/null; else for f in "$1"/*.json; do
    [ -f "$f" ] || continue
    jq -r 'select(.kind == "bg" and (.sessionId // "") != "") | [(.pid // 0 | tostring), .sessionId, (.name // "")] | @tsv' "$f" 2>/dev/null
  done; fi | while IFS="$(printf '\t')" read -r pid sid name; do
    kill -0 "$pid" 2>/dev/null && printf '%s\t%s\n' "$sid" "$name"
  done)
  [ -n "$recs" ] || exit 1
  q=$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')
  hit=$(printf '%s\n' "$recs" | awk -F '\t' -v q="$q" 'index($1, q) == 1 { print $1; exit }')
  [ -n "$hit" ] || hit=$(printf '%s\n' "$recs" | awk -F '\t' -v q="$q" 'tolower($2) == q { print $1; exit }')
  [ -n "$hit" ] || hit=$(printf '%s\n' "$recs" | awk -F '\t' -v q="$q" 'index(tolower($2), q) { n++; id = $1 } END { if (n == 1) print id }')
  [ -n "$hit" ] || exit 1
  printf '%s\n' "$hit" ;;
codex-find)
  f=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -type f -name "rollout-*-$1.jsonl" 2>/dev/null | head -n 1)
  [ -n "$f" ] || exit 1
  printf '%s\n' "$f" ;;
pi-dir)
  printf '%s\n' "${PI_CODING_AGENT_SESSION_DIR:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions}" ;;
pi-peers)
  # Pi runs under node and names its process "pi".
  n=0
  blind=
  others=$(pgrep -x pi 2>/dev/null) || [ $? -eq 1 ] || blind=1
  for p in $others; do
    [ "$p" = "$1" ] && continue
    at=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    [ "$at" = "$2" ] && n=$((n + 1))
    [ -n "${3:-}" ] && [ -z "$at" ] && unseen "$p" && blind=1
  done
  [ -n "${3:-}" ] && [ "$n" = 0 ] && [ -n "$blind" ] && n=unknown
  printf '%s\n' "$n" ;;
pi-calls)
  # Its last line is an answer that ended with a call. Pi writes the results once all are there, a
  # /new writes them as aborted first, and the answer says why it ended. A call's result can
  # quote another session's answer, so the line has to be an answer itself.
  [ -r "$1" ] || exit 1
  if tail -n 1 "$1" | LC_ALL=C grep -Eq '^\{"type":"message",[^{]*"message":\{"role":"assistant",.*"stopReason":"toolUse"'; then echo yes; else echo no; fi ;;
pi-label)
  # /name writes a session_info line; the last one wins. Else the first prompt, 100 characters, a
  # skill command as it was typed (core/extract-pi.jq as_typed, which says why; \u003e is
  # ">", which test/readonly.test.js would take for a write).
  name=$(LC_ALL=C grep -F '"type":"session_info"' "$1" 2>/dev/null | tail -n 1 | jqp pi-name -r '.name // empty' 2>/dev/null)
  if [ -n "$name" ]; then printf '%s\n' "$name"; exit 0; fi
  LC_ALL=C grep -m 1 -F '"role":"user"' "$1" 2>/dev/null \
    | jqp pi-first -r '.message.content | if type == "string" then . else ([.[]? | select(.type == "text") | .text] | join(" ")) end
      | . as $t
      | (if startswith("<skill name=\"") then (capture("\\A<skill name=\"(?<n\u003e[^\"\\n]+)\" location=\"[^\"\\n]+\"\u003e\\nReferences are relative to ") // null) else null end) as $head
      | if $head == null then $t
        else ($t | split("\n</skill\u003e")) as $p
          | (($p | length) - 1) as $last
          | (first(range(1; $last + 1) as $i
              | if $i == $last and $p[$i] == "" then ""
                elif ($p[$i] | startswith("\n\n")) and ($i < $last or 2 < ($p[$i] | length)) then " " + ($p[$i:] | join("\n</skill\u003e") | .[2:])
                else empty end) // null) as $args
          | if $args == null then $t else "/skill:" + $head.n + $args end
        end
      | .[0:100]' 2>/dev/null ;;
cursor-dir)
  printf '%s\n' "${CURSOR_DATA_DIR:-$HOME/.cursor}" ;;
cursor-open)
  # A Cursor process keeps its chat's store.db open (<data>/chats/<folder hash>/<chat id>/), so
  # the path names the chat. Only the path is read, never the database. After a new chat the
  # newest store wins. A launcher runs the real program as a child.
  pids="$1 $(pgrep -P "$1" 2>/dev/null | tr '\n' ' ')"
  # shellcheck disable=SC2086 # the pids are meant to split
  files=$(for p in $pids; do lsof -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E '/chats/[^/]+/[^/]+/store\.db$' || true; done | sort -u)
  [ -n "$files" ] || exit 1
  printf '%s\n' "$files" | while IFS= read -r f; do
    [ -f "$f" ] || continue
    t=$(date -r "$f" +%s)
    [ -f "$f-wal" ] && w=$(date -r "$f-wal" +%s) && [ "$w" -gt "$t" ] && t=$w
    printf '%s %s\n' "$t" "$f"
  done | sort -rn | head -n 1 | cut -d ' ' -f 2- ;;
cursor-find)
  for f in "$1"/projects/*/agent-transcripts/"$2"/"$2".jsonl; do
    [ -f "$f" ] && printf '%s\n' "$f" && exit 0
  done
  exit 1 ;;
cursor-list)
  # Each chat is <folder>/<id>/<id>.jsonl.
  cd -P "$1" 2>/dev/null || exit 1
  d=$(pwd -P)
  for c in */; do
    f="${c%/}/${c%/}.jsonl"
    [ -f "$f" ] && printf '%s %s %s/%s\n' "$(date -r "$f" +%s)" "$(wc -c < "$f" | tr -d ' ')" "$d" "$f"
  done | sort -rn | head -n 20 ;;
cursor-peers)
  # Cursor runs under node; its script path names it.
  n=0
  blind=
  others=$(pgrep -f '/cursor-agent/versions/' 2>/dev/null) || [ $? -eq 1 ] || blind=1
  for p in $others; do
    [ "$p" = "$1" ] && continue
    [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$1" ] && continue
    at=$(lsof -a -d cwd -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    [ "$at" = "$2" ] && n=$((n + 1))
    [ -n "${3:-}" ] && [ -z "$at" ] && unseen "$p" && blind=1
  done
  [ -n "${3:-}" ] && [ "$n" = 0 ] && [ -n "$blind" ] && n=unknown
  printf '%s\n' "$n" ;;
cursor-label)
  # The first prompt as typed, 100 characters, read as the pane reads it.
  LC_ALL=C grep -m 1 -F '"role":"user"' "$1" 2>/dev/null \
    | lines | jqp extract-cursor -c -f "$(dirname "$0")/core/extract-cursor.jq" 2>/dev/null \
    | jqp cursor-title -r 'select(.k == "p") | .t | gsub("\\s+"; " ") | .[0:100]' 2>/dev/null ;;
agy-dir)
  printf '%s\n' "${AGY_DATA_DIR:-$HOME/.gemini/antigravity-cli}" ;;
agy-open)
  # agy holds its conversation's lock file open (<data>/presence/<id>.lock), so the path
  # names the conversation. After a new conversation the folder with the newest transcript
  # wins. MCP servers it starts run as children.
  pids="$1 $(pgrep -P "$1" 2>/dev/null | tr '\n' ' ')"
  # shellcheck disable=SC2086 # the pids are meant to split
  dirs=$(for p in $pids; do
    if [ -d "/proc/$p/fd" ]; then
      readlink /proc/"$p"/fd/* 2>/dev/null
    else
      lsof -n -P -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p'
    fi
  done | sed -n -E 's#^(.+)/presence/([0-9A-Za-z_-]{8,})\.lock$#\1/brain/\2#p' | sort -u)
  [ -n "$dirs" ] || exit 1
  printf '%s\n' "$dirs" | while IFS= read -r d; do
    [ -d "$d" ] || continue
    f="$d/.system_generated/logs/transcript_full.jsonl"
    if [ -f "$f" ]; then t=$(date -r "$f" +%s); else t=$(date -r "$d" +%s); fi
    printf '%s %s\n' "$t" "$d"
  done | sort -rn | head -n 1 | cut -d ' ' -f 2- ;;
age)
  case $2 in "" | *[!0-9]*) exit 1 ;; esac
  pids=$2
  case $1 in
  claude)
    case ${4:-} in "" | *[!0-9A-Za-z_-]*) exit 1 ;; esac
    own=$2
    pids=$(LC_ALL=C grep -l "\"sessionId\" *: *\"$4\"" "$3"/sessions/*.json 2>/dev/null | sed -n 's/.*\/\([0-9]\{1,\}\)\.json$/\1/p' | tr '\n' ',')$own ;;
  codex)
    # Its own children too: a launcher runs the real program as a child.
    # shellcheck disable=SC2046 # the pids are meant to split
    all=$(printf '%s\n' "$2" $(pgrep -P "$2" 2>/dev/null) $(pgrep -x codex 2>/dev/null) | sort -u | tr '\n' ',')
    pids=$(lsof -p "${all%,}" -Fn 2>/dev/null | FILE=$3 awk '/^p/ { p = substr($0, 2) } $0 == "n" ENVIRON["FILE"] { printf "%s%s", c, p; c = "," }') ;;
  opencode)
    # 1 says that none runs. Anything else, that it could not be told.
    others=$(pgrep -x opencode 2>/dev/null) || [ $? -eq 1 ] || exit 1
    for p in $others; do
      [ "$p" = "$2" ] || [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$2" ] || exit 1
    done ;;
  *) exit 1 ;;
  esac
  [ -n "$pids" ] || exit 1
  # A record can name a program that ended and that nobody has taken note of yet (stat Z).
  ps -o etime= -o stat= -p "$pids" 2>/dev/null | awk '
    # A day as 60 hours: only which is longest is asked.
    $2 !~ /^Z/ { n = split($1, a, /[-:]/); s = 0
      for (i = 1; i <= n; i++) s = s * 60 + a[i]
      if (best <= s) { best = s; t = $1 } }
    END { if (t == "") exit 1; print t }' ;;
etime)
  ps -o etime= -p "$1" 2>/dev/null ;;
*)
  echo "usage: locate.sh find|folder|list|names|held|codex-dir|codex-open|codex-find|codex-daemons|codex-held|codex-meta|mtimes|codex-peers|claude-bg|pi-dir|pi-peers|pi-calls|pi-label|cursor-dir|cursor-open|cursor-find|cursor-list|cursor-peers|cursor-label|agy-dir|agy-open|age|etime ..." >&2
  exit 2 ;;
esac
