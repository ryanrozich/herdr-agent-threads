# agent-threads extractor for Pi session files: lines in (one JSON string each, from lines.sh; whole lines only), the same
# compact events as extract.jq out, one JSON object per line, in file order:
#   ctx    the model chosen for the turns after it  {m, e}
#   p      a prompt  {o: "human", ts, t}, with pasted images {img: [media types], ids, src, u: "<entry id>"}
#   w      an extension put a message in (custom_message)  {o: "extension", ts}. The line does not say
#          whether it started Pi: it did where an answer follows with no prompt (turns.js openSelf)
#   t      assistant text  {t}, and a: 1 on a message Pi marks as finished (stopReason stop)
#   u      tool call  {n: tool name, id, ts}
#   x      a call's result  {id, ts, f: failed, or null when the result does not say, o: its first line,
#          ms: how long Pi says the call ran, where it does}.
#          extract.sh makes each toolResult line a short "_x" line before jq, so a result's text
#          is not parsed here; a whole toolResult line reads the same
#   m      token use of one model response  {id, m, e, u: {i,o,cr,cc}, ts}
#   e      error message  {t}
#   d      end of a turn  {ts}, with no ms: the pane counts from the prompt. er: "<entry id>" when its
#          last response failed or was cut off, with len: 1 when it was cut off at the output limit
#   again  Pi leaves such a response out of what the model sees, to ask for it again  {id: "<entry id>"}
#   i      an aborted turn  {ts, own: 1}: written as it stopped
#   c      compaction  {ts}
#   title  the session's name (/name)  {t}
#   h      the model's thinking, only with --arg reasoning 1 (extract.sh's "reasoning" argument, for the
#          Inspector's Thinking tab): {t, ts} its text, or {w: 1, ts} for a block with none
# A Pi file is a tree (/tree branches it in place). Entries are read in file order, so a branch
# left behind stays in the list. Thinking (without that argument), tool input, a result past its first line, system
# prompts and image data stay out of the output. Texts are capped at 200 KB, as in extract.jq.

def cap:
  if length > 200000 then .[0:200000] + "\n\n… (cut at 200 KB)" else . end;

def text_of:
  if type == "string" then .
  else [ .[]? | select(type == "object" and .type == "text") | (.text // "") ] | join("\n") end;

# The first line of a result that has a letter or a digit, its runs of white space one space,
# in up to 80 characters, the last a "…" where the line is longer (the same form as in
# extract.jq). One search finds that line, so the lines before it and after it cost nothing,
# and a line with single spaces only is taken as it is: gsub costs at every run of space it
# finds, and a regex over each line of every result would be most of a read.
# The search starts only at the start of a line, as in extract.jq: a long line with no word
# is then gone over once, not once from each of its characters.
# A long line is cut before its runs of space are made one: to its first 82 characters, a run
# of space counted as one, which is all that the 80 need, and shows whether more follows. Done
# on the whole line, 40,000 characters of words with runs of space between took seconds.
def first_line:
  if type == "string" then
    (match("(?:\\A|(?<=\n))[^\n]*[\\p{L}\\p{N}][^\n]*") | .string
     | if length > 200 then match("^\\s*(?:\\S|\\s+(?=\\S)){0,82}").string else . end
     | if test("^\\S+( \\S+)*$") then . else gsub("\\s+"; " ") | ltrimstr(" ") | rtrimstr(" ") end) // null
    | if . == null then null elif length > 80 then .[0:79] + "…" else . end
  else null end;

def result($id; $ts; $err; $o; $ms):
  if ($id | type) != "string" then empty
  else {k: "x", id: $id, ts: $ts, f: (if ($err | type) == "boolean" then $err else null end)}
    + (($o | first_line) as $f | if $f != null then {o: $f} else {} end)
    + (if ($ms | type) == "number" then {ms: $ms} else {} end)
  end;

def images:
  [ (if type == "array" then .[] else empty end) | select(type == "object" and .type == "image") | (.mimeType // "") ];

# Pi's Ctrl-V saves a pasted image as <temp folder>/pi-clipboard-<uuid>.<ext> and types that
# path into the prompt, with no space after it. Only that name, starting a word, with an image
# extension, in the macOS or Linux temp folder counts. image.sh matches the same (PI_CLIP).
def clip_re:
  "(?<!\\S)(/private)?(/var/folders/[0-9A-Za-z_+-]+/[0-9A-Za-z_+-]+/T|/tmp)/pi-clipboard-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpeg|jpg|png|gif|webp)";

def mime_of:
  ascii_downcase | if endswith(".png") then "image/png" elif endswith(".gif") then "image/gif"
    elif endswith(".webp") then "image/webp" else "image/jpeg" end;

# The prompt with each pasted path made "[Image #N]", and the paths in order.
def clips:
  . as $t
  | [ match(clip_re; "g") | .string ] as $paths
  | if ($paths | length) == 0 then {t: $t, paths: []}
    else [ splits(clip_re) ] as $rest
      | {t: (reduce range(0; $paths | length) as $i ($rest[0];
              . + "[Image #\($i + 1)]" + (($rest[$i + 1] // "") | if test("^\\S") then " " + . else . end))),
         paths: $paths}
    end;

# The skill command as it was typed. Pi puts the skill's whole text in its place (agent-session.js
# _expandSkillCommand), and the arguments after it. Only that form as a whole counts, by Pi's own
# rule for it (parseSkillBlock): a prompt that holds such a block among other words stays as it is.
# locate.sh pi-label does the same for a session's name.
def as_typed:
  . as $t
  | (if startswith("<skill name=\"") then (capture("\\A<skill name=\"(?<n>[^\"\\n]+)\" location=\"[^\"\\n]+\">\\nReferences are relative to ") // null) else null end) as $head
  | if $head == null then $t
    else ($t | split("\n</skill>")) as $p
      | (($p | length) - 1) as $last
      | (first(range(1; $last + 1) as $i
          | if $i == $last and $p[$i] == "" then ""
            elif ($p[$i] | startswith("\n\n")) and ($i < $last or ($p[$i] | length) > 2) then " " + ($p[$i:] | join("\n</skill>") | .[2:])
            else empty end) // null) as $args
      | if $args == null then $t else "/skill:" + $head.n + $args end
    end;

def prompt($l; $m):
  ($m.content | text_of | as_typed | clips) as $c
  | $c.t as $t
  | ($m.content | images) as $blocks
  | (($c.paths | map(mime_of)) + $blocks) as $img
  | if ($t | length) == 0 and ($img | length) == 0 then empty
    else {k: "p", o: "human", ts: $l.timestamp, t: ($t | cap)}
      + (if ($img | length) > 0 and ($l.id | type) == "string"
         then {img: $img, u: $l.id, ids: ([range(1; ($c.paths | length) + 1)] + [$blocks[] | null]),
               src: ($c.paths + [$blocks[] | null])}
         else {} end)
    end;

# A thinking block's text. Where a provider withheld it Pi writes "[Reasoning redacted]" in its
# place and marks the block redacted: those words are not a thought. A thought that quotes them
# in a block with no such mark keeps them.
def thought:
  "[Reasoning redacted]" as $gone
  | (.redacted == true) as $marked
  | (.thinking // "") | tostring
  | if $marked or . == $gone then split($gone) | join("") else . end
  | gsub("^\\s+|\\s+$"; "");

# A response that failed has run none of its calls (Pi's agent loop ends there), and one it was
# still writing is cut off: they are left out.
def reply($l; $m):
  ( $m.content[]? | select(type == "object")
    | if .type == "text" and ((.text // "") | length) > 0 then {k: "t", t: (.text | cap)} + (if $m.stopReason == "stop" then {a: 1} else {} end) + (if ($l.id | type) == "string" then {id: $l.id} else {} end)
      elif .type == "thinking" and ($ARGS.named.reasoning // "") == "1" then
        thought as $r | if ($r | length) > 0 then {k: "h", t: ($r | cap), ts: $l.timestamp} else {k: "h", w: 1, ts: $l.timestamp} end
      elif .type == "toolCall" and $m.stopReason != "error" then {k: "u", n: (.name // "tool"), id: .id, ts: $l.timestamp}
      else empty end ),
  # input leaves out the cached tokens already, and output counts reasoning.
  ( $m.usage // null
    | select(type == "object" and ((.totalTokens // 0) > 0))
    | {k: "m", id: $l.id, m: ($m.model // null),
       e: (($m.thinkingLevel // "off") | if . == "off" then null else . end), ts: $l.timestamp,
       u: {i: (.input // 0), o: (.output // 0), cr: (.cacheRead // 0), cc: (.cacheWrite // 0)}} ),
  ( if $m.stopReason == "error" then {k: "e", t: (($m.errorMessage // "error") | tostring | cap)} else empty end ),
  ( if $m.stopReason == "aborted" then {k: "i", ts: $l.timestamp, own: 1}
    elif $m.stopReason == "stop" then {k: "d", ts: $l.timestamp}
    elif $m.stopReason == "error" then {k: "d", ts: $l.timestamp, er: $l.id}
    elif $m.stopReason == "length" then {k: "d", ts: $l.timestamp, er: $l.id, len: 1}
    else empty end );

(fromjson? // empty) | select(type == "object")
| . as $l
| if $l.type == "message" then
    ($l.message // {}) as $m
    | if $m.role == "user" then prompt($l; $m)
      elif $m.role == "assistant" then reply($l; $m)
      elif $m.role == "toolResult" then
        result($m.toolCallId; $l.timestamp; $m.isError;
          ($m.content | if type == "string" then . elif type == "array" and (.[0] | type) == "object" and .[0].type == "text" then .[0].text else null end); $m.durationMs)
      else empty end
  elif $l.type == "_x" then result($l.ids[0]?; $l.ts; $l.err; $l.o; $l.ms)
  elif $l.type == "context_edit" and ($l.targetId | type) == "string" and ($l | has("replacement")) and $l.replacement == null then {k: "again", id: $l.targetId}
  elif $l.type == "custom_message" then {k: "w", o: "extension", ts: $l.timestamp}
  elif $l.type == "compaction" then {k: "c", ts: $l.timestamp}
  elif $l.type == "session_info" and ($l.name | type) == "string" and ($l.name | length) > 0 then {k: "title", t: $l.name}
  elif $l.type == "model_change" then {k: "ctx", m: ($l.modelId // null), e: null}
  else empty end
