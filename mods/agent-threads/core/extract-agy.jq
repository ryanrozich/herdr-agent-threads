# agent-threads extractor for Antigravity CLI conversations (<data>/brain/<id>/
# .system_generated/logs/transcript_full.jsonl, data being ~/.gemini/antigravity-cli): lines in
# (one JSON string each, from lines.sh; whole lines only), the same compact events as extract.jq out, one JSON object per
# line, in file order:
#   p      a prompt  {o: "human", ts, t}
#   ctx    the model chosen for the turns that follow  {m, e}
#   t      assistant text  {t}
#   u      tool call  {n: tool name, id, ts, r: the name its result comes under}
#   x      a call's result  {id: that name, at: when the call began, ts: when it ended, f: true
#          when it failed, else null (a DONE step does not say whether its command exited 0)}
#   m      one model step's tokens  {id, u: {i, o, cr, cc}, ts}
#   e      error message  {t}
#   d      end of a turn  {ts}
# A line is one step: {step_index, source, type, status, created_at, content, input_tokens,
# cache_read_tokens, output_tokens, tool_calls: [{name, args}], error, thinking}. The owner's
# prompt is a USER_INPUT step: its words sit in a <USER_REQUEST> tag, beside metadata, and a
# model change rides along as "The user changed setting `Model Selection` from A to B".
# A PLANNER_RESPONSE step is the model's: text, tool calls and its tokens (input_tokens
# leaves out the cached ones). A step with text and no tool call is the turn's answer. A PENDING
# step's text is a draft that a DONE step under the same step_index may replace, so it is left
# out and ends no turn; its tool calls and tokens stay. A draft never finished is never shown. GENERIC
# and CODE_ACTION steps are tool output: extract.sh makes each a short "_x" line with its status,
# its times and no output. Thinking stays out. Times are UTC to the second. Texts are
# capped at 200 KB, as in extract.jq.
# A prompt first ends the turn before it (a "d" with nothing open does nothing), so a turn
# stopped before its answer still ends.

def cap:
  if length > 200000 then .[0:200000] + "\n\n… (cut at 200 KB)" else . end;

def prompt:
  (.content // "") as $all
  | ($all | capture("<USER_REQUEST>\\n?(?<q>[\\s\\S]*?)\\n?</USER_REQUEST>") // null | if . then .q else null end) as $q
  | ($all | capture("changed setting `Model Selection` from .*? to (?<to>[^\\n]*?)(?:\\. [A-Z]|\\.?\\n|\\.?$)") // null
     | if . then (.to | capture("^(?<m>.+?)(?: \\((?<e>[^)]+)\\))?$")) else null end) as $model
  | (if $model then {k: "ctx", m: $model.m, e: $model.e} else empty end),
    (($q // $all) as $t
     | if ($t | length) == 0 then empty
       else {k: "p", o: "human", t: ($t | cap)} + (if .created_at then {ts: .created_at} else {} end) end);

def tokens:
  if (.input_tokens // .output_tokens // .cache_read_tokens) == null then empty
  else {k: "m", id: "step-\(.step_index)",
        u: {i: (.input_tokens // 0), o: (.output_tokens // 0), cr: (.cache_read_tokens // 0), cc: 0}}
       + (if .created_at then {ts: .created_at} else {} end) end;

def reply:
  (if .status == "PENDING" then "" else .content // "" end) as $text
  | ($text as $t | if ($t | length) > 0 then {k: "t", t: ($t | cap)} else empty end),
  # A call has no id: "s<step>.<i>" names it, the planner step's i-th call, whose result is the
  # step at <step> + 1 + i (calls.sh).
  (.step_index as $s | .created_at as $at | (.tool_calls // []) | to_entries[] | select(.value | type == "object")
   | {k: "u", n: (.value.name // "tool")} + (if ($s | type) == "number" then {id: "s\($s).\(.key)", r: "r\($s + 1 + .key)"} else {} end)
     + (if $at then {ts: $at} else {} end)),
  tokens,
  (if .status == "ERROR" then {k: "e", t: ((.error // "error") | tostring | cap)} else empty end),
  (if ($text | length) > 0 and ((.tool_calls // []) | length) == 0
   then {k: "d"} + (if .created_at then {ts: .created_at} else {} end) else empty end);

# A tool's step. Its text may start with "Created At:" and "Completed At:" lines, the call's own
# start and end; without an end its step's time stands in. One still RUNNING or PENDING is no
# result yet.
# A line with more after the time is output.
def time_line: test("^(Created|Completed) At: [0-9T:.Z+-]{1,40}$");
def iso: test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T");
def result:
  (.status // "" | tostring | ascii_upcase) as $st
  | if (.step_index | type) != "number" or $st == "RUNNING" or $st == "PENDING" then empty
    else
      ((.content // "") | tostring | .[0:400] | split("\n")) as $lines
      | ([$lines | to_entries[] | select(.value | time_line | not) | .key] | first // ($lines | length)) as $body
      | $lines[:$body] as $head
      | {k: "x", id: "r\(.step_index)",
         at: ([$head[] | select(startswith("Created At: ")) | .[12:] | select(iso)] | first),
         ts: (([$head[] | select(startswith("Completed At: ")) | .[14:] | select(iso)] | last) // .created_at),
         f: (if $st == "ERROR" or $st == "FAILED" then true else null end)}
    end;

(fromjson? // empty) | select(type == "object")
| if .type == "USER_INPUT" and (.source // "USER_EXPLICIT") == "USER_EXPLICIT" then {k: "d"}, prompt
  elif .type == "PLANNER_RESPONSE" then reply
  elif .type == "_x" or .type == "GENERIC" or .type == "CODE_ACTION" then result
  else empty end
