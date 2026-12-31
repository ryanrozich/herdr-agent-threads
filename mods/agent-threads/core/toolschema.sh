#!/bin/sh
# agent-threads: the definition of the tool one call used (its name, description and parameters),
# read from the transcript when the Inspector's Schema tab is picked.
# Usage: toolschema.sh has <transcript> <claude|codex> [from]
#        toolschema.sh one <transcript> <claude|codex> <call id>
# "has" prints {"k":"has","has":true} when the agent wrote its tools' definitions into the
# session, and false when it did not (Claude Code before 2.1.268, and every other agent): the
# pane then shows no Schema tab. It stops at the first such line, which stands near the top.
# With from, a byte offset, only what comes after it is looked at.
# "one" prints one JSON line: {"k":"schema","name","ns","d","dlen","s","f","after"}, or
# {"k":"none"} where the session has no definition of that tool. d is the description, at most
# 200,000 characters, and dlen its whole length; s the parameters (a JSON Schema), f a Codex
# custom tool's input format, each null when there is none or it is over 1,000,000 characters
# (then "big" is true); ns the Codex namespace the tool is in.
# Tools can change during a session, so the newest definition before the call counts. Where none
# stands before it, the first one after it does, and "after" is true. A Codex call that names no
# namespace takes the tool of its name that has none, else the newest of any namespace; one that
# does takes its own namespace's tool, else the one that has none, and no other namespace's.
# The lines that hold the definitions hold the system prompt too: nothing of a line is printed
# but the one tool's fields above.
# Claude Code: prompt_snapshot, deferred_tools_delta and deferred_tools_record attachments, and
# api-request-shape lines. Codex: additional_tools items, whose tools can be nested by namespace.
set -eu
[ $# -ge 3 ] || { echo "usage: toolschema.sh has|one transcript harness [call-id]" >&2; exit 2; }
what=$1
file=$2
harness=$3
id=${4:-}
case $file in /*) ;; *) file=./$file ;; esac
case $what:$harness in
  has:claude | has:codex) from=${id:-0}; case $from in *[!0-9]* | ????????????????*) echo "bad offset" >&2; exit 2 ;; esac ;;
  has:*) echo '{"k":"has","has":false}'; exit 0 ;;
  one:claude | one:codex) case $id in "" | *[!0-9A-Za-z_.:\|-]*) echo "bad call id" >&2; exit 2 ;; esac ;;
  *) echo "bad arguments" >&2; exit 2 ;;
esac
[ -f "$file" ] || { echo "no transcript" >&2; exit 3; }
# As written, unescaped: text in a message that quotes such a line has backslashes in it.
if [ "$harness" = claude ]; then
  kinds='"type":"prompt_snapshot" "type":"api-request-shape"'
  more='"type":"deferred_tools_delta" "type":"deferred_tools_record"'
else
  kinds='"type":"additional_tools"'
  more=
fi
# shellcheck disable=SC2034 # read by lines.sh
threads_core=$(dirname "$0")
# shellcheck source=lines.sh
. "$threads_core/lines.sh"
if [ "$what" = has ]; then
  # From a byte offset on, with the 64 bytes before it, for a mark cut in two there.
  if [ "$from" -gt 64 ]; then from=$((from - 64)); else from=0; fi
  yes=false
  if [ -n "$threads_perl" ]; then
    got=$(tail -c "+$((from + 1))" "$file" | IDS=$kinds perl -ne 'BEGIN { $re = join "|", map { quotemeta } split " ", $ENV{IDS}; $re = qr/$re/ } if (/$re/) { print 1; exit }')
    [ -z "$got" ] || yes=true
  else
    for k in $kinds; do
      if tail -c "+$((from + 1))" "$file" | LC_ALL=C grep -q -F -e "$k"; then yes=true; break; fi
    done
  fi
  echo "{\"k\":\"has\",\"has\":$yes}"
  exit 0
fi
# The programs under Node on a machine without jq: server/nojq.js, toolschema-claude and -codex.
# The lines that can be the call, and the definitions near it that name its tool, before jq parses
# anything (toolschema.pl). Without perl every line that holds definitions or names the call: the
# same answer, slower, but that jq then leaves out a line with half a surrogate pair. A file that
# could not be read is said with a line "!", which ends the programs with an error.
pick() {
  if [ -n "$threads_perl" ]; then
    IDS="$kinds $more" perl "$threads_core/toolschema.pl" "$file" "$id" || printf '\n!\n'
  else
    IDS="$kinds $more $id" prefilter pick-ids < "$file" || printf '\n!\n'
  fi
}
# out: the answer from a definition {n, ns, d, s, f}. find: state {c: the call's {n, ns}, d: the
# definitions seen, by namespace and name, and by "*" and name the newest of any namespace, out},
# over each line's parts (parts, one program an agent). No first() and no other early end: in jq
# 1.6 the "?" catches it, and a second answer is printed.
common='def fit: if . != null and (tojson | length) <= 1000000 then . else null end;
def out($after): ((.d // "") | tostring) as $t
  | {k: "schema", name: .n, ns: .ns, d: $t[0:200000], dlen: ($t | length), s: (.s | fit), f: (.f | fit), after: $after}
    + (if (.s != null and (.s | fit) == null) or (.f != null and (.f | fit) == null) then {big: true} else {} end);
def key: "\(.ns // "")\u0000\(.n)";
def find: reduce inputs as $line ({c: null, d: {}, out: null};
    if $line == "!" then error("the transcript could not be read") elif .out then . else reduce ($line | (fromjson? // empty) | select(type == "object") | parts) as $p (.;
      if .out then .
      elif $p.call then .c = $p | (.d[$p | key] // .d["\u0000" + $p.n] // (if $p.ns == null then .d["*\u0000" + $p.n] else null end)) as $hit
        | (if $hit then .out = ($hit | out(false)) else . end)
      elif .c == null then .d[$p | key] = $p | .d["*\u0000" + $p.n] = $p
      elif $p.n == .c.n and (.c.ns == null or $p.ns == null or $p.ns == .c.ns) then .out = ($p | out(true))
      else . end) end)
  | .out // {k: "none"};'
if [ "$harness" = claude ]; then
  # A record that names an agentId is a subagent's own, with that one's tools. prompt_snapshot
  # wraps the parameters in the tool as the API takes it. A provider's own tool has no schema.
  pick | lines | jqp toolschema-claude -nc --arg id "$id" '
    def tool: select(type == "object" and (.name | type) == "string") | {n: .name, ns: null, d: .description, s: ((.schema | if type == "object" then (.input_schema // (if (.name | type) == "string" then null else . end)) else null end) // .input_schema), f: null} | select(.d != null or .s != null);
    def parts:
      if .type == "attachment" and .agentId == null then
        (.attachment | select(type == "object"))
        | if .type == "prompt_snapshot" then (.tools | arrays | .[] | tool)
          elif .type == "deferred_tools_delta" then (.surfacedDefinitions | arrays | .[] | select(type == "object") | (.definition | select(type == "object") | tool))
          elif .type == "deferred_tools_record" then (.entries | arrays | .[] | tool)
          else empty end
      elif .type == "api-request-shape" and .agentId == null then (.shape | select(type == "object") | .tools | arrays | .[] | tool)
      elif .type == "assistant" then
        (.message | select(type == "object") | .content | arrays | .[] | select(type == "object" and .type == "tool_use" and .id == $id and (.name | type) == "string") | {call: true, n: .name, ns: null})
      else empty end;
    '"$common"' find'
else
  pick | lines | jqp toolschema-codex -nc --arg id "$id" '
    def tools($ns): .[] | select(type == "object" and (.name | type) == "string")
      | if (.tools | type) == "array" then (.name as $n | .tools | tools($n)) else {n: .name, ns: $ns, d: .description, s: .parameters, f: .format} end;
    def parts:
      if .type == "response_item" then
        (.payload | select(type == "object"))
        | if .type == "additional_tools" then (.tools | arrays | tools(null))
          elif (.type == "function_call" or .type == "custom_tool_call") and .call_id == $id and (.name | type) == "string" then {call: true, n: .name, ns: .namespace}
          else empty end
      else empty end;
    '"$common"' find'
fi
