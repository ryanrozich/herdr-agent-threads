#!/bin/sh
# The window of test/release-walk.js. test/herdr-still.sh reads this file in place of taking its still, so
# everything here has its functions (h, fail, appenv) and its folders ($R the run, $A the app's home).
# WALK_MOD    the copy of the mod to start with (test/walk/marks.js made it)
# WALK_STEPS  the steps, one a line: a word and what it takes (scene_step below)
# WALK_HALF   set: the session is on a second machine "m1", this many ms away each way
# WALK_PREFS  the mod's settings.json to start with
# WALK_MODS   the folder of the copies a "swap" takes
# What the steps say goes to stdout as lines that begin with WALK, as the marks in the copies do.
now() { date +%s%3N; }
note() { printf 'WALK {"at":%s,"step":"%s"%s}\n' "$(now)" "$1" "${2:+,$2}"; }

scene_home() {
  for c in xdotool xclip rsync; do command -v "$c" > /dev/null || fail "no $c"; done
  rm -rf "$A/mods/agent-threads"
  cp -R "$WALK_MOD" "$A/mods/agent-threads"
  if [ -n "${WALK_PREFS:-}" ]; then mkdir -p "$A/data/agent-threads"; cp "$WALK_PREFS" "$A/data/agent-threads/settings.json"; fi
  mkdir -p "$R/walkbin"
  # What a pressed link would open, written down in place of opened.
  for c in xdg-open gio gvfs-open; do printf '#!/bin/sh\nfor a; do u=$a; done\nprintf "%%s\\n" "$u" >> "%s/opened"\n' "$R" > "$R/walkbin/$c"; chmod +x "$R/walkbin/$c"; done
  : > "$R/opened"
  HERDR_STILL_PATH=$R/walkbin${HERDR_STILL_PATH:+:$HERDR_STILL_PATH}
}

# A second machine: a core of its own in a home of its own, behind a relay that delays every byte.
far_machine() {
  B=$R/b
  mkdir -p "$B/.local/bin" "$B/config" "$B/data" "$B/cache" "$B/state" "$B/run" "$B/tmp" "$B/work" "$B/.claude/sessions"
  chmod 700 "$B/run"
  ln -s "$RIG/bin/herdr-core" "$B/.local/bin/herdr-core"
  ln -s herdr-core "$B/.local/bin/hc"
  NODE=$(PATH="$RIG/bin:$PATH" command -v node) || fail "no node"
  ln -s "$NODE" "$B/.local/bin/node"
  cp "$(command -v sleep)" "$B/.local/bin/claude-real"
  sid=00000000-0000-4000-8000-0000000000f1
  proj=$B/.claude/projects/$(printf %s "$B/work" | sed 's/[^A-Za-z0-9]/-/g')
  mkdir -p "$proj"
  LIVE=$proj/$sid.jsonl
  cp "$TR" "$LIVE"
  cat > "$B/.local/bin/claude" <<E
#!/bin/bash
printf '{"pid":%s,"sessionId":"$sid","cwd":"$B/work"}' \$\$ > "$B/.claude/sessions/\$\$.json"
exec -a claude "$B/.local/bin/claude-real" 900
E
  # shellcheck disable=SC2154 # n: this run's number, from test/herdr-still.sh
  cat > "$R/via.sh" <<E
#!/bin/sh
cd "$B/work" && exec "$NODE" "$WALK_DIR/relay.js" $WALK_HALF env -i PATH="$B/.local/bin:/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 SHELL=/bin/bash HOME="$B" TMPDIR="$B/tmp" XDG_CONFIG_HOME="$B/config" XDG_DATA_HOME="$B/data" XDG_CACHE_HOME="$B/cache" XDG_STATE_HOME="$B/state" XDG_RUNTIME_DIR="$B/run" HC_SESSION=far$n DO_NOT_TRACK=1 HERDR_TELEMETRY=0 sh -c "\$1"
E
  chmod +x "$B/.local/bin/claude" "$R/via.sh"
  appenv timeout 60 "$R/.local/bin/hc" machine add --via "$R/via.sh" --name m1 --session "far$n" --json > "$R/machine.out" 2>&1 || fail "no second machine: $(head -c 400 "$R/machine.out")"
  sleep 3
}

xd() { DISPLAY=":$n" timeout 10 xdotool "$@"; }

scene_step() {
  verb=$1
  rest=$2
  case $verb in
    wait) sleep "$rest" ;;
    # do: a command of Herdr or the mod. key: the same as a person's keys.
    do) note "do" "\"what\":\"$rest\""; h "do" "$rest" > "$R/do.out" 2>&1 || fail "$rest failed: $(tail -c 300 "$R/do.out")"; sleep 1.2 ;;
    key) note key "\"what\":\"$rest\""; xd key --clearmodifiers "$rest" || fail "key $rest" ;;
    focus) h "do" pane.focus --pane "$TP" > /dev/null || fail "focus" ;;
    # add: lines that the agent writes to the session's file.
    add) note add "\"what\":\"${rest##*/}\""; cat "$rest" >> "$LIVE" ;;
    swap)
      note swap "\"what\":\"$rest\""
      # As install.sh: all files in one go, build.js last. One at a time they took 2 s, and Herdr reloaded in the
      # middle, with a file still missing. --checksum: the copies are made in the same second, and a file that
      # differs in one letter has the same size, so rsync would leave it out.
      rsync -a --checksum --delete --exclude build.js "$WALK_MODS/$rest/" "$A/mods/agent-threads/" || fail "swap $rest"
      { cp "$WALK_MODS/$rest/build.js" "$R/tmp/swap" && mv "$R/tmp/swap" "$A/mods/agent-threads/build.js"; } || fail "swap $rest: build.js"
      diff -r "$WALK_MODS/$rest" "$A/mods/agent-threads" > "$R/swap.diff" 2>&1 || fail "swap $rest: not the same after it: $(head -c 300 "$R/swap.diff")"
      ;;
    # arm: the next lookup on m1 gives no answer (the line marks.js put into locate.sh).
    arm) : > "$B/lose"; note arm ;;
    lost) if [ -s "$B/lostat" ]; then note lost "\"when\":$(cat "$B/lostat")"; else note lost "\"when\":null"; fi ;;
    # look: how long Herdr takes to answer with a picture.
    look) a=$(now); h shot "$OUT/$rest.png" > /dev/null || fail "look $rest"; note look "\"what\":\"$rest\",\"ms\":$(($(now) - a))" ;;
    # press x y1 y2 name: presses up a column, from y1 to y2, until a link opens. The place is kept for "mark".
    press)
      set -- $rest
      y=$2
      : > "$R/opened"
      while [ "$y" -ge "$3" ]; do
        xd mousemove "$1" "$y" click 1 || fail "press"
        # A slow computer opens it late: the next press would open it twice.
        for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ -s "$R/opened" ] && break 2; sleep 0.1; done
        y=$((y - 7))
      done
      # A second one that comes late counts too.
      sleep 1
      LINKY=$y
      note press "\"what\":\"$4\",\"y\":$y,\"opened\":$(jq -cRs 'split("\n") | map(select(. != ""))' "$R/opened")"
      ;;
    # mark x1 x2 below name: marks the line so far below the pressed link with the pointer, and copies it with
    # Ctrl+C. The clipboard holds something else before.
    mark)
      set -- $rest
      y=$((LINKY + $3))
      printf 'nothing copied' | DISPLAY=":$n" timeout 5 xclip -selection clipboard -i
      xd mousemove "$1" "$y" mousedown 1
      sleep 0.3
      xd mousemove $((($1 + $2) / 2)) "$y"
      sleep 0.2
      xd mousemove "$2" "$y"
      sleep 0.3
      xd mouseup 1
      sleep 0.7
      h shot "$OUT/marked-$4.png" > /dev/null
      xd key --clearmodifiers ctrl+c
      sleep 1
      note mark "\"what\":\"$4\",\"text\":$(DISPLAY=":$n" timeout 5 xclip -o -selection clipboard 2> /dev/null | jq -cRs .)"
      ;;
    click) xd mousemove ${rest% *} ${rest#* } click 1 || fail "click $rest"; sleep 0.9 ;;
    *) fail "unknown step $verb" ;;
  esac
}

scene_run() {
  mkdir -p "$OUT"
  LIVE=$TR
  if [ -n "${WALK_HALF:-}" ]; then
    far_machine
    h "do" space.new --name still --machine m1 --folder "$B/work" --tab still --argv "[\"$B/.local/bin/claude\"]" > "$R/space.out" 2>&1 || fail "space.new failed: $(head -c 400 "$R/space.out")"
    sleep 3
  else
    h "do" space.new --name still --folder "$R/code" --tab still --argv '["/bin/sh"]' > /dev/null || fail "space.new failed"
  fi
  h ls > "$R/ls.json" || fail "ls failed"
  P=$(jq -r '.spaces[] | select(.name == "still") | .tabs[0].terminals[0].pane' "$R/ls.json")
  T=$(jq -r '.spaces[] | select(.name == "still") | .tabs[0].terminals[0].terminal' "$R/ls.json")
  [ -n "$P" ] && [ "$P" != null ] || fail "no terminal in the new space"
  if [ -n "${WALK_HALF:-}" ]; then props=$(jq -cn --arg t "$T" '{terminal: $t}'); else props=$(jq -cn --arg t "$T" --arg f "$TR" '{terminal: $t, transcript: $f}'); fi
  note open
  TP=$(h "do" pane.split --pane "$P" --direction right --mod agent-threads --props "$props" | jq -r '.pane // empty')
  [ -n "$TP" ] || fail "the Threads pane did not open"
  h "do" layout.resize --id "$TP" --px "$PX" > /dev/null || fail "layout.resize failed"
  h "do" pane.focus --pane "$TP" > /dev/null || fail "pane.focus failed"
  while read -r verb rest; do
    case $verb in "" | "#"*) continue ;; esac
    scene_step "$verb" "$rest"
  done < "$WALK_STEPS"
  h status > "$R/status.json" 2> /dev/null || fail "Herdr did not answer at the end"
  note end "\"overlays\":$(jq -c '.overlays // []' "$R/status.json"),\"errors\":$(jq -c '.errors // []' "$R/status.json")"
  # Without its colours, which stand between the words.
  sed 's/\x1b\[[0-9;]*m//g' "$R/app.log" > "$OUT/app.log"
  # The marks of the copies, and what went wrong in their code: work that Herdr stopped for taking too long, and
  # errors that its status does not name (one in a list's row). A draw it stops is in no log: marks.js says that.
  grep -o 'WALK {.*' "$OUT/app.log"
  jq -cnR 'foreach inputs as $l ({};
      if ($l | contains("WALK {")) then { after: (($l | sub("^.*?WALK "; "") | fromjson?) // .after) }
      elif ($l | test("interrupted|could not be re-rendered|ERROR herdr_shell::engine"; "i")) then { after, out: { stopped: $l[0:400], after } }
      else { after } end;
      .out // empty)' "$OUT/app.log" | sed 's/^/WALK /'
}
