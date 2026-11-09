# agent-threads extractor for an Amp thread, as `amp threads export <id>` prints it (one JSON
# object in, jq -c), run by amp.sh read with --argjson off <settled prompts to skip>. Prints the
# lines opencode.sh read prints, then the events of every turn from prompt <off> on:
#   file   {size: prompts in the thread, head: thread id, anchor: id of prompt off-1}
#   chunk  {used: turns this read settles, rewind: true}
#   title  {t}
#   p      a prompt  {o: "human", ts, t}
#   t      assistant text  {t}
#   u      tool call  {n: tool name}
#   m      one reply's tokens  {id, m: model, u: {i, o, cr, cc}, ts}
#   e      error message  {t}
#   d      end of a turn  {ms, ts}
#   i      a stopped turn  {ts}
#   settle after the last finished turn  {id}
# The export is {id, title, messages: [{role, messageId, createdAt, content: [text | tool_use |
# tool_result | thinking], usage, state: {type, stopReason}}]}. A user message with text is a
# prompt; one with only tool results is the model's own step. usage.inputTokens leaves out the
# cached tokens. A turn is finished once a prompt follows it, or once its last reply stopped
# with end_turn, was cancelled or failed. Tool input and output and thinking stay out. Texts are
# capped at 200 KB, as in extract.jq.

def cap:
  if length > 200000 then .[0:200000] + "\n\n… (cut at 200 KB)" else . end;

# An ISO time ("2026-11-09T04:11:17.228Z") or epoch milliseconds as milliseconds, or null.
def ms:
  if type == "number" then .
  elif type == "string" then
    (capture("^(?<b>[^.Z]+)(?:\\.(?<f>\\d+))?Z$") // null)
    | if . == null then null
      else ((.b + "Z") | fromdateiso8601) * 1000 + (("0." + (.f // "0")) | tonumber * 1000 | floor) end
  else null end;

def texts: [.content[]? | select(type == "object" and .type == "text") | (.text // "")] | join("\n");

def prompt: .role == "user" and ([.content[]? | select(type == "object" and .type == "text")] | length) > 0;

# How a turn's messages (its prompt first) ended: "end", "stop", "error" or null (still running).
def ending:
  ([.[] | select(.role == "assistant")] | last) as $a
  | if $a == null then null
    elif ($a.state.type // "") == "cancelled" or ($a.state.type // "") == "aborted" then "stop"
    elif ($a.state.type // "") == "error" then "error"
    elif ($a.state.type // "") == "complete" and ($a.state.stopReason // "") != "tool_use" then "end"
    else null end;

def reply:
  ( .content[]? | select(type == "object")
    | if .type == "text" then (.text // "") as $t | if ($t | length) > 0 then {k: "t", t: ($t | cap)} else empty end
      elif .type == "tool_use" then {k: "u", n: (.name // "tool")}
      else empty end ),
  ( .usage | select(type == "object")
    | {k: "m", m: .model,
       u: {i: (.inputTokens // 0), o: (.outputTokens // 0), cr: (.cacheReadInputTokens // 0), cc: (.cacheCreationInputTokens // 0)}}
      + (if .timestamp then {ts: .timestamp} else {} end) );

# A run without --argjson off (a syntax check) reads from the first prompt; input other than
# an export prints nothing.
select(type == "object")
| ($ARGS.named.off // 0) as $off
| (.messages // []) as $msgs
| [$msgs | to_entries[] | select(.value | prompt) | .key] as $at
| ($at | length) as $n
| [range(0; $n) as $i | $msgs[$at[$i]:($at[$i + 1] // ($msgs | length))]] as $turns
| (if $n == 0 then 0 elif ($turns[$n - 1] | ending) != null then $n else $n - 1 end) as $settled
| {k: "file", size: $n, head: (.id // "")}
  + (if $off > 0 and $off <= $n then {anchor: ($msgs[$at[$off - 1]].messageId | tostring)} else {} end),
  {k: "chunk", used: ([$settled - $off, 0] | max), rewind: true},
  (if (.title // "") != "" then {k: "title", t: .title} else empty end),
  ( range($off; $n) as $i
    | $turns[$i] as $turn
    | $turn[0] as $p
    | ($p.createdAt | ms) as $start
    | ({k: "p", o: "human", t: ($p | texts | cap)} + (if $p.createdAt then {ts: $p.createdAt} else {} end)),
      ($turn[1:][] | select(.role == "assistant") | . as $msg | reply
        | if .k == "m" then .id = "m-\($msg.messageId)" | (if .ts then . else .ts = $msg.createdAt end) else . end),
      ( ($turn | ending) as $end
        | ([$turn[] | select(.role == "assistant")] | last) as $a
        | (($a.usage.timestamp // $a.createdAt) // null) as $ts
        | if $end == "error" then {k: "e", t: (($a.state.error.message // $a.state.error // "error") | tostring | cap)}, {k: "d", ts: $ts}
          elif $end == "stop" then {k: "i", ts: $ts}
          elif $end == "end" or $i < $n - 1 then
            {k: "d", ts: $ts} + (if $start and ($ts | ms) then {ms: (($ts | ms) - $start)} else {} end)
          else empty end ),
      (if $i == $settled - 1 then {k: "settle", id: ($p.messageId | tostring)} else empty end) )
