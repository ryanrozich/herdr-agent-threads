#!/bin/sh
# agent-threads: read one chunk of a Claude Code, Codex, Pi, Cursor or Antigravity transcript from a
# byte offset.
# Usage: extract.sh <file> <offset> <max-bytes> [claude|codex|pi|cursor|antigravity] [reasoning|sidechain|agent] [limit]
#        extract.sh <file> 0 0 <agent> seek <time>   (see "seek" below)
#        extract.sh <file> 0 0 claude forkstart <caller's file>   (see "forkstart" below)
# A fifth argument "sidechain" says the file is a Claude Code subagent's own transcript, whose
# lines are all marked as a side chain and would be left out otherwise (THREADS_SIDECHAIN=1, as
# the ATIF export sets it): the Inspector's Steps tab reads one so (core/steps.js). Such a file
# is read only where it is: a link, or a file whose folder is not really its session's
# subagents folder, is answered as missing. Every line of one names an agentId, which keeps a
# result line whole in a session's read, so here every result line is made short
# (THREADS_SHORT_ALL): the tab wants a result's time and whether it failed, not its text.
# A fifth argument "agent" reads one as a chat, with the texts whole, also an agent of a workflow
# run, a folder deeper. One forked from its caller begins with a copy of the caller's chat, which
# only the session server leaves out: its start is refused here, by the "isFork" beside it.
# A fifth argument "reasoning" keeps the model's reasoning for Claude Code, Codex and Pi: its text,
# or a mark that it was withheld. The ATIF export reads the first two with it, and so does the Inspector's
# Thinking tab, for one turn when the tab is picked (core/thinking.js). The pane's own read of
# a session never does.
# A sixth sets the output ceiling in bytes (6291456 when absent or empty): a session on another
# machine is read with 4194304, so its output stays well inside what Herdr brings back from there.
# The jq programs run under Node on a machine without jq (jqp, lines.sh).
# Prints {"k":"file","size":N,"head":"<first uuid>"}, {"k":"chunk","used":N} (bytes of
# whole lines read), then extract.jq's events. Reads only the bytes between offset and
# offset+max-bytes, so a 700 MB transcript is never loaded at once. An offset of -N starts N
# bytes before the file's end (at its start, when it is shorter), and the chunk line then says
# where that was: "at". The line cut there is no whole one, and gives no event. A cut-off last line is
# left for the next call. Output stays under 6 MiB (exec allows 8): a chunk whose events
# come to more is read again at half the size, and its chunk line says "cut":true.
# Cursor sometimes writes its whole transcript again rather than adding to it. For a Cursor
# file the same read also takes up to 4 KB before the offset: the file line carries their
# cksum as "anchor", and a closing {"k":"settle","id"} names the 4 KB the next read starts
# after. When they differ the earlier bytes changed, and the pane reads the file again.
set -eu
file=$1
case $file in /*) ;; *) file=./$file ;; esac # a relative name may start with "-"
offset=$2
max=$3
harness=${4:-claude}
reasoning=0
[ "${5:-}" = reasoning ] && reasoning=1
side=0
if [ "${5:-}" = sidechain ]; then side=1; THREADS_SIDECHAIN=1; THREADS_SHORT_ALL=1; export THREADS_SIDECHAIN THREADS_SHORT_ALL; fi
# "forkstart" asks about a subagent's transcript too, which is found the same way.
[ "${5:-}" = forkstart ] && side=1
if [ "${5:-}" = agent ]; then side=1; THREADS_SIDECHAIN=1; export THREADS_SIDECHAIN; fi
here=$(dirname "$0")
# shellcheck disable=SC2034 # read by lines.sh, which also sets lines_note
threads_core=$here
# shellcheck source=lines.sh
. "$here/lines.sh"
limit=${6:-6291456}
[ "${5:-}" = seek ] && limit=6291456
[ "${5:-}" = forkstart ] && limit=6291456
case $limit in "" | *[!0-9]*) echo "bad limit" >&2; exit 2 ;; esac
# A line longer than this (64 MB, as the ATIF export) is skipped, not read: reading a 300 MB
# line whole took chunks of 128 and 512 MB and jq held it (about 1.3 GB at its peak). A line
# just under it costs one read of about 2 s. The chunk line counts the bytes skipped, for the
# pane's debug report. THREADS_LINE_MAX sets it for tests; the pane never does.
# Cursor has neither the ceiling nor the skip, as before it: its settle mark reads the chunk's
# own bytes, so a skipped line would leave nothing to read, and a ceiling with no skip would
# stop the session at a line longer than it for good.
line_max=${THREADS_LINE_MAX:-67108864}
if [ "$harness" != cursor ] && [ "$max" -gt "$line_max" ]; then max=$line_max; fi
[ -f "$file" ] || { echo '{"k":"missing"}'; exit 0; }
if [ "$side" = 1 ]; then
  side_dir=$(dirname "$file")
  side_up=$(dirname "$side_dir")
  side_in=subagents
  case ${5:-}:$side_dir in agent:*/subagents/workflows/*) side_in=subagents/workflows/$(basename "$side_dir"); side_up=$(dirname "$(dirname "$side_up")") ;; esac
  if [ -L "$file" ] || [ "$(cd -P "$side_dir" 2>/dev/null && pwd -P)" != "$(cd -P "$side_up" 2>/dev/null && pwd -P)/$side_in" ]; then
    echo '{"k":"missing"}'; exit 0
  fi
  side_meta=${file%.jsonl}.meta.json
  if [ "${5:-}" = agent ] && [ "$offset" -le 0 ] && [ -e "$side_meta" ]; then
    # One that is not whole yet does not say whether it is a fork.
    case $(tr -d ' \t\r\n' < "$side_meta" 2>/dev/null) in
    *'"isFork":true'*) echo "only the session server can read a forked agent" >&2; exit 1 ;;
    '{'*'}') ;;
    *) echo "the agent's meta.json is not whole or not readable" >&2; exit 1 ;;
    esac
  fi
fi
# A fifth argument "seek" with a time as the sixth (a line's own "timestamp", as written) reads
# no events: it answers {"k":"seek","offset":N}, the byte where the first line with that time
# starts, or null with none. The Thinking tab starts its read of one turn there, not at the top
# of the session (core/thinking.js). Two passes of the file with grep and head, with no jq:
# about a second for 300 MB.
if [ "${5:-}" = seek ]; then
  case ${6:-} in "" | *[!0-9TZ:.+-]*) echo "bad time" >&2; exit 2 ;; esac
  ln=$(LC_ALL=C grep -n -m 1 -o -F "\"timestamp\":\"$6\"" "$file" | head -n 1 | cut -d: -f1) || ln=""
  case $ln in "" | *[!0-9]*) echo '{"k":"seek","offset":null}'; exit 0 ;; esac
  if [ "$ln" -le 1 ]; then at=0; else at=$(head -n "$((ln - 1))" "$file" | wc -c | tr -d ' '); fi
  echo "{\"k\":\"seek\",\"offset\":$at}"
  exit 0
fi
# A fifth argument "forkstart" with the caller's transcript as the sixth reads no events: it
# answers {"k":"fork","offset":N}, the byte where a subagent's own records start. A forked
# subagent's file begins with copies of its caller's records, under the same uuids (the ATIF
# export skips them the same way, core/atif.js copiedPrefix): N is the end of the last line,
# from the top, whose uuid the caller has too, and 0 for a subagent that copied none. A last line
# still being written is not counted. With no caller to compare N is 0 too, with "caller":false
# unless the file only names its caller's records and holds no copy.
# The Steps tab starts its read there (core/steps.js). One pass of each
# file with grep and awk, with no jq: about half a second for a caller of 300 MB.
if [ "${5:-}" = forkstart ]; then
  caller=${6:-}
  case $caller in /*) ;; *) caller=./$caller ;; esac
  if [ ! -f "$caller" ] || [ -L "$caller" ]; then
    case $(head -n 1 "$file" | head -c 4096) in *'"type":"fork-context-ref"'*) echo '{"k":"fork","offset":0}' ;; *) echo '{"k":"fork","offset":0,"caller":false}' ;; esac
    exit 0
  fi
  [ -r "$caller" ] || { echo "the caller's transcript could not be read" >&2; exit 1; }
  # One stream: the caller's uuids, an empty line, the file and a byte 1. A line that ends in that
  # byte has no line break yet.
  at=$({ LC_ALL=C grep -o '"uuid":"[^"]*"' "$caller"; echo; cat "$file"; printf '\001'; } 2>/dev/null | LC_ALL=C awk '
    !own { if ($0 == "") own = 1; else has[$0] = 1; next }
    { if (substr($0, length($0)) == "\001" || !match($0, /"uuid":"[^"]*"/) || !(substr($0, RSTART, RLENGTH) in has)) exit; n += length($0) + 1 }
    END { print n + 0 }') || exit 1
  case $at in "" | *[!0-9]*) exit 1 ;; esac
  echo "{\"k\":\"fork\",\"offset\":$at}"
  exit 0
fi
size=$(wc -c < "$file" | tr -d ' ')
at=""
case $offset in -*) offset=$((size + offset)); [ "$offset" -ge 0 ] || offset=0; at=",\"at\":$offset" ;; esac
# The first line uuid (a Codex file: its first timestamp, a Pi file: its header's id, an
# Antigravity file: its first step's time) names the file's contents: a replaced file has
# another one.
if [ "$harness" = cursor ]; then
  head=""
elif [ "$harness" = pi ]; then
  head=$(head -c 400 "$file" | LC_ALL=C grep -m 1 -o '"id":"[^"]*"' | head -n 1 | cut -d '"' -f 4) || head=""
elif [ "$harness" = antigravity ]; then
  head=$(head -c 65536 "$file" | LC_ALL=C grep -m 1 -o '"created_at":"[^"]*"' | head -n 1 | cut -d '"' -f 4) || head=""
elif [ "$harness" = codex ]; then
  head=$(head -c 200 "$file" | LC_ALL=C grep -m 1 -o '"timestamp":"[^"]*"' | head -n 1 | cut -d '"' -f 4) || head=""
else
  head=$(head -c 65536 "$file" | LC_ALL=C grep -m 1 -o '"uuid":"[0-9a-f-]*"' | head -n 1 | cut -d '"' -f 4) || head=""
fi
pre=0
if [ "$harness" = cursor ] && [ "$offset" -gt 0 ]; then pre=$((offset < 4096 ? offset : 4096)); fi
# The cksum of the bytes from <from>, <count> long, read from stdin.
sum() { { dd bs=1 skip="$1" count=0 2>/dev/null; head -c "$2"; } | cksum | cut -d ' ' -f 1; }
if [ "$offset" -ge "$size" ]; then
  if [ "$pre" -gt 0 ]; then
    printf '{"k":"file","size":%s,"head":"%s","anchor":"%s"}\n' "$size" "$head" "$(sum $((offset - pre)) "$pre" < "$file")"
  else
    printf '{"k":"file","size":%s,"head":"%s"}\n' "$size" "$head"
  fi
  printf '{"k":"chunk","used":0%s}\n' "$at"
  exit 0
fi

tmp=""
out=""
# Ended by a signal it stops there: going on would write the files again.
trap 'rm -f "$tmp" "$out"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# The shell says on stderr which of its commands were ended, and its reader may be gone.
trap 'exit 141' PIPE
tmp=$(mktemp "${TMPDIR:-/tmp}/agent-threads.XXXXXX")
out=$(mktemp "${TMPDIR:-/tmp}/agent-threads.XXXXXX")
cut=0
while :; do
  # dd seeks the open file to the offset without reading; head reads on from there. $tmp
  # starts with the <pre> bytes before the offset (Cursor only).
  { dd bs=1 skip=$((offset - pre)) count=0 2>/dev/null; head -c $((pre + max)); } < "$file" > "$tmp"
  got=$(($(wc -c < "$tmp" | tr -d ' ') - pre))
  # The chunk's whole lines (whole, in lines.sh): bytes after its last newline belong to a line
  # that is still being written, or one longer than the chunk.
  used=$(($(whole "$tmp" "$pre") - pre))
  [ "$used" -ge 0 ] || used=0
  # A line with no end within line_max bytes: skipped to its end, when it has one.
  skipped=0
  if [ "$used" -eq 0 ] && [ "$got" -ge "$line_max" ] && [ "$harness" != cursor ]; then
    e=$(line_end "$file" "$offset")
    [ "$e" -gt "$offset" ] && skipped=$((e - offset))
  fi
  if [ "$used" -gt 0 ]; then
    if [ "$harness" = cursor ]; then
      tail -c +$((pre + 1)) "$tmp" | head -c "$used" | lines | jqp extract-cursor -c -f "$here/extract-cursor.jq" > "$out"
    elif [ "$harness" = pi ]; then
      # Tool results and system prompts (with every tool's schema) are most of a Pi file. A call's
      # arguments, a result's details and a compaction can hold a "role" or an "isError" of their
      # own, so a line goes by its message's role, read from the line's start in the order Pi
      # writes it. A line in another order goes to jq whole, which reads it the same.
      # A toolResult line becomes a short "_x" line, as Claude Code's does below: its time, its
      # call's id, isError, how long the call ran, and the first 600 characters of its text as
      # written, so jq does not parse a result's text. isError and durationMs are the message's own
      # where they stand as Pi ends a message: the line's last, before its time and the line's end.
      # With nestedCalls after its time, whose arguments can hold the same words, or with another
      # result in its details, only the line's one isError is sure: else the line goes whole.
      head -c "$used" "$tmp" \
        | LC_ALL=C grep -E -v '^\{"type":"message",("(id|parentId|timestamp)":(null|"[^"]*"),)*"message":\{"role":"(system|bashExecution)"' \
        | if [ -z "$threads_perl" ]; then prefilter pre-pi; else LC_ALL=C perl -ne 'if (!/^\{"type":"message",(?:"(?:id|parentId|timestamp)":(?:null|"[^"]*"),)*"message":\{"role":"toolResult"/) { print; next }
            my $i = rindex($_, q("isError":));
            my ($err, $ms, $nest) = substr($_, $i, 200) =~ /^"isError":(true|false)(?:,"durationMs":(\d{1,15}(?:\.\d{1,20})?))?,"timestamp":\d{1,20}(?:(,"nestedCalls":\{"calls":)|\}\}[\r\n]*\z)/;
            if (!defined $err || (defined $nest && index($_, q("isError":)) != $i)) { print; next }
            my ($id) = /"toolCallId":"([0-9A-Za-z_.:|-]{1,200})"/; next unless defined $id;
            my ($ts) = /"timestamp":"(\d{4}-\d\d-\d\dT[0-9:.]{1,20}Z?)"/;
            my $o = "";
            if (/"content":(?:"|\[\{"type":"text","text":")((?:[^"\\]|\\.){0,600})/) {
              my $t = $1;
              if (substr($_, $+[1], 1) ne q(")) { $t =~ s/[\xC0-\xFF][\x80-\xBF]*\z//; 1 while $t =~ s/(?<!\\)((?:\\\\)*)\\u(?:[dD][89abAB][0-9A-Fa-f]{2}|[0-9A-Fa-f]{0,3})\z/$1/ }
              $o = qq(,"o":"$t") }
            printf qq({"type":"_x","ts":%s,"ids":["%s"],"err":%s%s%s}\n), defined $ts ? qq("$ts") : "null", $id, $err, defined $ms ? qq(,"ms":$ms) : "", $o'; fi \
        | lines | jqp extract-pi -c --arg reasoning "$reasoning" -f "$here/extract-pi.jq" > "$out"
    elif [ "$harness" = antigravity ]; then
      # Tool output (GENERIC steps) is most of an Antigravity file. A quote inside a string is
      # escaped, so this pattern only matches a step's own type.
      head -c "$used" "$tmp" \
        | LC_ALL=C grep -v -F '"type":"GENERIC"' \
        | lines | jqp extract-agy -c -f "$here/extract-agy.jq" > "$out"
    elif [ "$harness" = codex ]; then
      # Tool output, reasoning and finished commands are most of a Codex file. A quote inside
      # a string is escaped, so these patterns only match a line's own type. extract-codex.jq
      # ignores the same lines if one gets through. A call's output line becomes a short "_x"
      # line: its time, its call id, and whether the start or end of the output says it failed
      # (an exit code other than 0, success false, the failure lines calls.sh reads).
      # A subagent's rollout can start with a copy of its parent's history. It is read from its
      # own first line on, which session_meta, the file's first line, names
      # (subagent_history_start_ordinal), unless the caller names one (THREADS_FROM_ORDINAL, the
      # ATIF export). The agent's name is on that line too.
      # A quote inside a string is escaped, so the patterns only match a key.
      own=$(head -c 16777216 "$file" | head -n 1 | LC_ALL=C grep -o -E '"agent_nickname":"[^"\\]*"|"subagent_history_start_ordinal":[0-9]+') || own=""
      nick=""
      case $own in *'"agent_nickname":"'*) nick=${own#*'"agent_nickname":"'}; nick=${nick%%'"'*} ;; esac
      if [ -z "${THREADS_FROM_ORDINAL+set}" ]; then
        case $own in *'"subagent_history_start_ordinal":'*)
          THREADS_FROM_ORDINAL=${own#*'"subagent_history_start_ordinal":'}
          THREADS_FROM_ORDINAL=${THREADS_FROM_ORDINAL%%[!0-9]*}
          export THREADS_FROM_ORDINAL ;;
        esac
      fi
      { [ -z "$nick" ] || jqp an -cn --arg t "$nick" '{k: "an", t: $t[0:80]}'
      head -c "$used" "$tmp" \
        | if [ -z "$threads_perl" ]; then prefilter pre-codex "$reasoning"; else LC_ALL=C perl -ne 'BEGIN { $keep = shift @ARGV; $from = $ENV{THREADS_FROM_ORDINAL}; $from = undef unless defined $from && $from =~ /^\d+$/ }
            next if defined $from && (!/^\{"timestamp":"[^"\\]{0,40}","ordinal":(\d+)/ || $1 < $from);
            if (/"type":"(?:function_call_output|custom_tool_call_output)"/) {
              my ($id) = /"call_id":"([0-9A-Za-z_.:|-]{1,200})"/; next unless defined $id;
              my ($ts) = /^\{"timestamp":"([^"\\]{1,40})"/;
              my $w = substr($_, 0, 4096) . substr($_, -1024);
              my $f = $w =~ /\\"exit_code\\":-?[1-9]|"exit_code":-?[1-9]|\\"success\\":false|(?:^|\\n|")(?:Script failed|aborted|Process exited with code [1-9]|Exit code: [1-9])|tool failed/ ? "true" : "false";
              printf qq({"type":"_x","timestamp":%s,"payload":{"call_id":"%s","f":%s}}\n), defined $ts ? qq("$ts") : "null", $id, $f; next }
            print unless /"type":"(?:session_meta|world_state|token_usage_record|Reasoning|CommandExecution|FileChange|McpToolCall|DynamicToolCall|Extension|SubAgentActivity|CollabAgentToolCall|ImageView|WebSearch|FunctionCallOutput|ContextCompaction)"/ || (!$keep && /"type":"reasoning"/)' "$reasoning"; fi \
        | lines | jqp extract-codex -c --arg reasoning "$reasoning" -f "$here/extract-codex.jq"; } > "$out"
    else
      # Bookkeeping lines start with {"type":"<name>" and are most of the bytes; drop every
      # type except user, assistant, attachment, system, custom-title and agent-name, every attachment but
      # a queued prompt, and every tool result but a subagent's launch result (it names an
      # agentId), before jq parses anything. A quote inside a string is escaped, so these
      # patterns only match a line's own keys. extract.jq drops the same lines again if one
      # gets through. perl is as fast as grep here; awk took 60 times as long.
      # Every other result line becomes a short "_x" line: its time, its calls' ids and whether
      # it says is_error, so a call's result time is known without jq parsing its text. A line
      # with one call keeps the first 600 characters of its result's text as it is written ("o",
      # still JSON-escaped: an escape counts as its characters), for the row's first line
      # (extract.jq), the same line jq gets from a whole result line.
      head -c "$used" "$tmp" \
        | LC_ALL=C grep -E -v '^\{"type":"([^uasc]|u[^s]|a[^gst]|ag[^e]|s[^y]|c[^u])|"attachment":\{"type":"([^q]|q[^u])' \
        | if [ -z "$threads_perl" ]; then prefilter pre-claude; else LC_ALL=C perl -ne 'if (index($_, q("type":"tool_result")) < 0 || (index($_, q("agentId":")) != -1 && !$ENV{THREADS_SHORT_ALL})) { print; next }
            my @ids = /"tool_use_id":"([0-9A-Za-z_.:|-]{1,200})"/g; next unless @ids;
            my ($ts) = /"timestamp":"(\d{4}-\d\d-\d\dT[0-9:.]{1,20}Z?)"/;
            my $o = "";
            if (@ids == 1 && /"content":(?:"|\[\{"type":"text","text":")((?:[^"\\]|\\.){0,600})/) {
              my $t = $1;
              # Cut before its end: a character, an escape or half a surrogate pair cut there is dropped
              # (the first half too, once an escape cut in the second half is gone).
              if (substr($_, $+[1], 1) ne q(")) { $t =~ s/[\xC0-\xFF][\x80-\xBF]*\z//; 1 while $t =~ s/(?<!\\)((?:\\\\)*)\\u(?:[dD][89abAB][0-9A-Fa-f]{2}|[0-9A-Fa-f]{0,3})\z/$1/ }
              $o = qq(,"o":"$t") }
            printf qq({"type":"_x","ts":%s,"ids":[%s],"err":%s%s}\n), defined $ts ? qq("$ts") : "null", join(",", map { qq("$_") } @ids), /"is_error":true/ ? "true" : "false", $o'; fi \
        | lines | jqp extract -c --arg reasoning "$reasoning" -f "$here/extract.jq" > "$out"
    fi
  else
    : > "$out"
  fi
  [ "$(wc -c < "$out" | tr -d ' ')" -gt "$limit" ] && [ "$max" -gt 65536 ] || break
  max=$((max / 2))
  cut=1
done
skip_note=
if [ "$skipped" -gt 0 ]; then used=$skipped; skip_note=",\"skipped\":$skipped"; fi
if [ "$cut" = 1 ]; then skip_note="$skip_note,\"cut\":true"; fi
if [ "$harness" = cursor ]; then
  end=$((pre + used))
  n=$((end < 4096 ? end : 4096))
  if [ "$pre" -gt 0 ]; then
    printf '{"k":"file","size":%s,"head":"","anchor":"%s"}\n' "$size" "$(sum 0 "$pre" < "$tmp")"
  else
    printf '{"k":"file","size":%s,"head":""}\n' "$size"
  fi
  # shellcheck disable=SC2154 # lines_note is set by lines.sh
  printf '{"k":"chunk","used":%s%s%s%s}\n' "$used" "$at" "$lines_note" "$skip_note"
  cat "$out"
  printf '{"k":"settle","id":"%s"}\n' "$(sum $((end - n)) "$n" < "$tmp")"
  exit 0
fi
printf '{"k":"file","size":%s,"head":"%s"}\n' "$size" "$head"
# shellcheck disable=SC2154 # lines_note is set by lines.sh
printf '{"k":"chunk","used":%s%s%s%s}\n' "$used" "$at" "$lines_note" "$skip_note"
cat "$out"
