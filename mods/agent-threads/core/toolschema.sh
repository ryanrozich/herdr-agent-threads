#!/bin/sh
# agent-threads: the definition of the tool one call used (its name, description and parameters),
# read from the transcript when the Inspector's Schema tab is picked.
# Usage: toolschema.sh has <transcript> <claude|codex>
#        toolschema.sh one <transcript> <claude|codex> <call id>
# "has" prints {"k":"has","has":true} when the agent wrote its tools' definitions into the
# session, and false when it did not (Claude Code before 2.1.268, and every other agent): the
# pane then shows no Schema tab. It stops at the first such line, which stands near the top.
# "one" prints one JSON line: {"k":"schema","name","ns","d","dlen","s","f","after"}, or
# {"k":"none"} where the session has no definition of that tool. d is the description, at most
# 200,000 characters, and dlen its whole length; s the parameters (a JSON Schema), f a Codex
# custom tool's input format, each null when there is none or it is over 1,000,000 characters
# (then "big" is true); ns the Codex namespace the tool is in.
# Tools can change during a session, so the newest definition before the call counts. Where none
# stands before it, the first one after it does, and "after" is true. A Codex call that names no
# namespace takes the newest tool of its name; one that does takes no other namespace's tool.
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
  has:claude | has:codex) ;;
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
if [ "$what" = has ]; then
  yes=false
  for k in $kinds; do
    if LC_ALL=C grep -q -m 1 -F -e "$k" -- "$file"; then yes=true; break; fi
  done
  echo "{\"k\":\"has\",\"has\":$yes}"
  exit 0
fi
# shellcheck disable=SC2034 # read by lines.sh
threads_core=$(dirname "$0")
# shellcheck source=lines.sh
. "$threads_core/lines.sh"
# The programs under Node on a machine without jq: server/nojq.js, toolschema-claude and -codex.
# The lines that hold definitions or name the call, before jq parses anything, as calls.sh does.
pick() {
  if [ -n "$threads_perl" ]; then
    IDS="$kinds $more $id" perl -ne 'BEGIN { $re = join "|", map { quotemeta } split " ", $ENV{IDS}; $re = qr/$re/ } print if /$re/'
  else
    IDS="$kinds $more $id" prefilter pick-ids
  fi
}
# out: the answer from a definition {n, ns, d, s, f}. find: state {c: the call's {n, ns}, d: the
# definitions seen, by key, out}, over each line's parts (parts, one program an agent).
common='def fit: if . != null and (tojson | length) <= 1000000 then . else null end;
def out($after): ((.d // "") | tostring) as $t
  | {k: "schema", name: .n, ns: .ns, d: $t[0:200000], dlen: ($t | length), s: (.s | fit), f: (.f | fit), after: $after}
    + (if (.s != null and (.s | fit) == null) or (.f != null and (.f | fit) == null) then {big: true} else {} end);
def key: "\(.ns // "")\u0000\(.n)";
def find: first(foreach (inputs | (fromjson? // empty) | select(type == "object") | parts) as $p ({c: null, d: {}, out: null};
    if $p.call then .c = $p | (.d[$p | key] // (.d["\u0000" + $p.n] | select(. != null and ($p.ns == null or .ns == null))) // null) as $hit | (if $hit then .out = ($hit | out(false)) else . end)
    elif .c and ($p.n == .c.n) and (.c.ns == null or $p.ns == .c.ns) then .out = ($p | out(true))
    elif .c then .
    else .d[$p | key] = $p | .d["\u0000" + $p.n] = $p end;
    .out | select(. != null)), {k: "none"});'
if [ "$harness" = claude ]; then
  # A record that names an agentId is a subagent's own, with that one's tools. prompt_snapshot
  # wraps the parameters in the tool as the API takes it. A provider's own tool has no schema.
  pick < "$file" | lines | jqp toolschema-claude -nc --arg id "$id" '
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
  pick < "$file" | lines | jqp toolschema-codex -nc --arg id "$id" '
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
