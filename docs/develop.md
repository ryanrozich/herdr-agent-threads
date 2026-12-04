# Developing Agent Threads

```sh
bun test                                   # extractor, turn assembly, session mapping, drawing helpers, read-only rule
sh test/leftover-check.sh                  # bun test, failing if the run leaves a temp file or a process behind
bun test/make-fixture.js out.jsonl [id] [cwd] [flags]   # synthetic transcript; flags in the file header
bun test/make-big.js out.jsonl 600 [real|noisy|dense]   # very large synthetic transcript, for timing
sh test/scan-private.sh                    # before committing: no home paths, names, emails, real ids or sidebars (PNGs via tesseract)
bun test test/atif-harbor                   # Harbor ATIF cases; expected differences and omissions in test/atif-harbor/differences.js
sh test/harbor/run.sh                       # Harbor's own checker and tools on our exports (Python 3.12 via uv 0.13.5+, network; not part of bun test)
```

**The session server** (`mods/agent-threads/server/`, Node 22.12 or newer, no `package.json`) serves parsed sessions to the mod for a remote pane, and later to other readers. `node mods/agent-threads/server/serve.js` takes one JSON request per stdin line and writes one reply per line, for example `{"id":1,"v":1,"op":"turns","file":"/abs/fixture.jsonl","harness":"claude","since":null,"next":null}`. `sh mods/agent-threads/core/rpc.sh '<request>'` sends one request to the machine's daemon (`server/daemon.js`), and exits 7 when none answers. Herdr's exec ends whatever a call leaves running, so the mod starts the daemon as a background Herdr terminal on the machine (`hc run --on <machine> --bg --no-parent --rm --name agent-threads-server-<hash> sh <core>/core/rpc.sh --daemon`), whose name keeps it to one (a terminal that just ended stays listed a moment, and the mod starts a new one once the list drops it), and reads that machine's sessions over plain exec, as without a server, when the start fails or nothing answers within 3 s. The daemon listens on a Unix socket in `~/.cache/agent-threads/run` (0700; `core/rpc.sh` leaves out `XDG_RUNTIME_DIR`, which Herdr gives its terminals on macOS and the app's own calls do not have, so both sides look in the same folder), one daemon per mod version, and exits after 10 idle minutes (`THREADS_SERVER_IDLE_MS`). The daemon also listens on a WebSocket (`server/ws.js`, written by hand since Node has no server for it), on 127.0.0.1 only and a port the system picks, and writes the host, port and a token to `ws.json` (0600) in its lock folder; `sh core/rpc.sh --ws` prints it. A connection's first message is `hello` with that token (anything else gets `bad_token` and is closed), then any op, plus `subscribe { file, harness, cursor, credits }`, which pushes the session's changes (`{ push, sub, kind, since, ok }`: `appended` and `updated` carry what `turns` since the cursor answers, then `replaced`, `new` and `ended`), at most `credits` (4) not yet acknowledged with `ack { upto }`, what changes meanwhile merged into the next. Only the settings card's beta switch (`serverLocal`, off by default) uses it: the mod starts the server on this computer as a terminal too (`hc run` with no `--on`), and `wslink.js` keeps one connection for the window, with one read always waiting, no write awaited before its reply (gpui-kit's write settles about 60 ms late, its ninth unread message closes the connection, and nothing reconnects by itself), and a reconnect after 250 ms, 1 s, 2 s, 5 s and 10 s that subscribes again from each pane's cursor; after that the panes read with the local reader again. `test/server-ws.test.js` covers the server's side, and `test/ws-local.test.js` the pane's, on the harness's stand-in for gpui-kit's WebSocket. While Herdr's window is not on screen (`window().visible` false, Herdr 0.1.18 and later), the panes rest: no draws, no reads, no follows to another machine, and the link holds the pushes it reads without acknowledging them, so the server stops at its credits; on screen again each pane reads once from where it was and the link gives the held pushes and acks (`test/rest-hidden.test.js`, `test/wslink.test.js`). It lets go of a session no request asked for in 10 minutes, and of the oldest past four unused for a minute; a lock whose socket does not answer is taken for a dead daemon's, whatever its pid. The files the mod's window loads run in Herdr, which has no `setTimeout` or `setInterval` (a view waits with `cx.timer`), and `test/server-terminal.test.js` checks every file `main.js` loads for them. `server/protocol.js` holds the ops, the error codes and the wire form; it has no imports, so the mod loads it too. The protocol is written down in [protocol.md](protocol.md), and `test/fixtures/protocol/v1.golden` holds request lines with the reply each got: `test/server-golden.test.js` replays them, so a change to an op, a reply or an error, or to what `core/turns.js` puts in a session or a turn, must come with `bun test/make-golden.js` (which writes the file again) and the matching change to that page. The server reads transcripts with the same extractors and `core/turns.js` as the pane, so its sessions are the pane's own (`test/server-protocol.test.js` compares them), and it writes only its socket, lock and pid (`test/server-readonly.test.js`).

**The jq programs in JavaScript.** `server/nojq.js` is a copy of every jq program the scripts run (the `core/*.jq` files, `calls.sh`'s and `locate.sh`'s), for a machine with Node 18 or newer and no jq (`jqp` in `core/lines.sh` picks it). A change to a jq program needs the same change there; `test/nojq.test.js` runs both on the same lines and fails on any difference, and `THREADS_NOJQ=1 bun test` runs the suite through the copy. It also holds the three perl line filters that run before jq (`pre-claude` and `pre-codex` for `extract.sh`, `pick-ids` for `calls.sh`), for a machine without perl (`prefilter` in `core/lines.sh`); a change to one of those filters needs the same change there, and `test/noperl.test.js` compares the two. With neither perl nor Node the lines go to jq whole, and `prefilter` keeps only the Codex ordinal rule, in awk.

CI (`.github/workflows/ci.yml`) runs on every pull request and push to main: Biome lint (`biome.jsonc`; each rule turned off says why), a check that every file Biome lints is under its 1 MiB size limit (`test/lint-size.sh`: Biome skips a larger file with only a warning), shellcheck at warning level, a jq syntax check of `core/extract.jq`, `bun test` through `test/leftover-check.sh`, and gitleaks over the new commits. The test run also writes a JUnit report (`junit.xml`, ignored by git), which the next step sends to Mergify Test Engine with the job's own ID token; no secret is stored. `herdr-app check` and the private scan stay local: `./install.sh` runs the check, and the scan needs this machine's paths.

A second workflow, `.github/workflows/harbor.yml`, runs Harbor's own code (harbor-framework/harbor 0.26.0, pinned to commit `110c71b`, installed from Harbor's lock file with uv and Python 3.12) on the command line's exports of three made-up sessions: Claude Code with two helpers, Codex with a child and a grandchild, and Codex with none. It runs `sh test/harbor/run.sh` on a push that changes `core/`, the tests it takes its exports from or the job itself, and on demand. The merge queue does not wait for it: it asks only for `check`, and Harbor is a large Python install. The report, in the run's summary and log, says whether Harbor's checker accepts each file, how many steps and tool calls Harbor's model holds in the main list and in all, and which Harbor tools read the helpers. At this pin the checker, the model and the usage summary read the nested helpers, while Harbor's session loader (`atif_to_native_trajectory`) and trace exporter (`extract_conversations_from_trajectory`) read only the main step list, so they leave the helpers' steps out. TRD-59 is the flat export that would put them inline. The job fails when the checker rejects a file or a file's helpers or helper links go missing, not for what those two tools leave out. Run it locally the same way; with a uv older than 0.13.5, `UV='uvx --from uv==0.13.9 uv' sh test/harbor/run.sh`. It writes only to a temp folder, which it removes. `ATIF_KEEP=<folder> bun test test/atif.test.js -t "the command line nests"` writes just the two nested exports.

Each `bun test` run keeps its temp files in one folder, `threads-run-<pid>-*` under `$TMPDIR`, and removes it, along with any process it started that is still alive, when it ends or is stopped (`test/preload.js`, loaded through `bunfig.toml`). It knows a process by its parent or by the folder in its command line, and `test/leftover-check.sh` also by the run's process group or a working folder in its own temp folder; neither reads any process's environment. Tests make temp folders with `mkdtempSync(join(tmpdir(), ...))` as before; they land in the run's folder.

```sh
bunx @biomejs/biome@2.6.4 lint
sh test/lint-size.sh
shellcheck -S warning $(git ls-files '*.sh')
```

`test/fixtures/session.jsonl` is synthetic: the line shapes of a Claude Code 2.1.316 transcript with made-up content. Never commit real transcript text. `test/codex.test.js` and `test/opencode.test.js` build a rollout and a database at run time, the same way, in the shapes Codex and OpenCode write. The OpenCode tests need the `sqlite3` command.

Try the panel in a separate Herdr window, never the one you work in: start one with its own `HERDR_APP_HOME` in a scratch folder, install the mod there (`HERDR_APP_HOME=… ./install.sh`), and run every `herdr-app do` and `hc` with that `HERDR_APP_HOME` (and `HC_SOCKET` unset). Then pin a pane to a fixture beside any throwaway terminal:

```sh
herdr-app do pane.split --pane <pane> --direction right --mod agent-threads \
  --props '{"terminal":"<t>","transcript":"/abs/path/to/fixture.jsonl","debug":true}'
```

With `debug`, the pane writes what it shows to `shared("threads.debug")` in the instance's `shared.json` (rows with line counts and heights, senders, card parts, header, footer, settings, the last focus call). A window behind another window never draws, so it never reports its size: add `"width": 240` to the props, or run `herdr-app do agent-threads.debugWidth:240`, to lay the pane out for a width (debug only).

With `"debug": true` the pane publishes what it shows (header, banners, rows, timings) to `shared("threads.debug")[<terminal>]`, the Pinned pane to `[<terminal>:pinned]` and a Trajectory pane to `[<terminal>:trajectory]`, so neither overwrites its Chat's entry, which lands in `$HERDR_APP_HOME/shared.json`, so a check works even when the window is not drawing. In the timings, "rows" is the last full build of the rows, its slices added up: a splice of opened or closed turns is not counted, and it reads 0.0 ms until the first build is done. "memo" is one memoised ask; in a report made before the first draw it can include that first build. The report holds the search text (`query`), so a search typed in a debug pane, or sent as `search:<text>`, is written to that file; the last command's record (`command`) holds only the command's name. Drive it with mod commands, for example `herdr-app do "agent-threads.search:#3"`, `agent-threads.nextDay` or `agent-threads.choose` then `"agent-threads.pick:2"`, and read the report again.

**What an idle pane costs.** `THREADS_IDLE_BENCH=1 bun test test/idle-cost.test.js` prints, for one pane over a minute with no Herdr window, how many timer callbacks ran, how many draws were asked for and done, how many scripts ran and how many times the pane read Herdr's pane list, terminal list and settings: once with nothing happening, and once with a turn written to the session each second (`test/idle-bench.js`, the render harness on a clock and timers of its own). The same file's tests hold the counts. Two things keep them low. The 120 ms timer (`fastTick`: a stopped draw asked for again, the day pill taken down, a draw the list or another pane asked for, the Trajectory detail's read) runs only while there is such work and 3 s after, started again by a draw, a write to the session, a key, a click, a wheel over the list, a pass of the list that owes the pane a draw, a new size, or the 1 s clock; on a Herdr whose timers give no handle to cancel it never stops. The 1 s clock also asks again for a stopped draw itself, and lets go of a timer that missed its runs (one asked for in a draw Herdr stopped may never run), so a stopped draw is asked for again within 1.25 s whatever the timer does. A draw another pane's read asks of a pane whose timer has stopped waits for the 1 s clock (up to 1.12 s), since Herdr lets no pane start a timer or ask a draw for another. And within one timer callback or one draw, Herdr's `panes()`, `terminals()` and `settings()` are each read once (`hostScope` in `main.js`): each call copies and converts the whole list, and nothing changes them while script code runs. The first answer stands for 40 ms at most by `Date.now()` (not `performance.now()`, which the draw's budgets go by and some tests move at each reading), less than the 50 ms at which Herdr stops a draw, so a scope a stop left open answers nothing afterwards. The "before" counts of a change are the same command with the base commit's `main.js` in place (`git show <base>:mods/agent-threads/main.js`), since the harness counts the reads, not the mod.

**A still in a ticket's run.** On Linux, `sh test/herdr-still.sh <transcript.jsonl> <out.png>` takes one picture of the pane in a real Herdr, with this checkout's mod: it starts a virtual display, an isolated Herdr and a pane reading the transcript, takes the shot, and stops and removes all of it. `--px`, `--theme dark|light`, `--size 1460x1150` and `--do <mod command>` (repeatable, for example `--do agent-threads.pin`) set the scene. Pick commands that change the picture plainly: on the hero fixture the newest turn's reply already shows closed, so `open` changes little, while `pin`, `outline` or `"agent-threads.search:checkout"` do. It exits 2 for bad arguments or a machine that is not Linux, 3 when no Herdr is installed, 4 when the whole run passes its deadline (`HERDR_STILL_DEADLINE`, 240 s), and 1, with no still, when an overlay covers the window, Herdr reports an error or a `--do` command fails. Herdr answers ok for any `agent-threads.<name>`, one the mod has or not, so for those the script reads the pane's debug report (`command`: the last command's own name, the part before any colon, and whether it acted) and stops at exit 1 when the mod did not act on it, reported another name or never reported it; a command the mod has but that has nothing to act on (such as `olderMatch` with no search) stops it too. A command with spaces around it is trimmed and takes the same check. On Linux, Herdr's command names are case-sensitive, so a mod name in capitals is refused by Herdr itself; that also ends at exit 1 with no still. Some commands report that they acted even when nothing changed, because the panel answers true for them so that their key is not passed on to Herdr. Examples: `pin` with no selected turn and no rail card; `prev`, `next` and `first` with no turns or already at the end they move toward; `latest` when already there; `open`, `copy` and `select` with no selected turn; `outline:on` when the outline is already on; a search for the text already searched; the card's scroll commands at its end; `debugHover`, `debugScroll` and `debugRailJump` when nothing is left to do. For those, a still proves only that the command ran, so check the picture shows the change. The app gets a clean environment: its own home, XDG folders, temp folder and display, and nothing from your session. In a ticket's run, `.catalyst/catalyst.toml` installs what it needs: the display packages under `system_packages`, and the `install-herdr` setup step, which runs `test/herdr-install.sh`. That script downloads one pinned Herdr release (the app and the core archives), checks each against the sha256 written in it before anything is unpacked, and puts it in `.herdr-rig` in the checkout, which git ignores (`HERDR_RIG` names another folder inside the checkout). It downloads over https only and follows no redirect. The step never fails a phase; when Herdr did not install, its line in the setup log says why. To move the pin, change the two versions and four checksums in `test/herdr-install.sh` in one pull request, from the release server's manifest for that version. Like the commands above, a still shows what the pane draws, not how a key or a click feels.

Pins can be driven the same way: `pin`, `go:1` and `undoUnpin` are the keys `p`, `1` and `u`. With `debug`, `debugScroll:<list item key>` puts a list item at the top as a person's scroll would. `shared("threads.debug")[<terminal>].pins` reports the pins, the list item at the top, the fold and the last save error. These go through the same code as a key press, but they are not one: check real keys, clicks and hovers by hand.

Session mapping, `/clear`, "claude exited" and the guess banner need a claude process and a Claude home, but never a real one. For tests and demos only, a pane takes `"claudeHome": "/abs/fake-claude"` in place of `~/.claude` (the launcher never sets it):

```sh
WF=/path/to/scratch
mkdir -p $WF/bin $WF/claude/projects/-private-tmp-threads-demo $WF/claude/sessions /tmp/threads-demo
printf '#include <unistd.h>\n#include <stdlib.h>\nint main(int c,char**v){sleep(c>1?atoi(v[1]):3000);return 0;}\n' > $WF/decoy.c
cc -o $WF/bin/claude $WF/decoy.c           # a decoy named claude (a copied /bin/sleep is killed by code signing)
# a throwaway terminal running it in its own process group, so hc reports it as the foreground program:
#   sh -c 'cd /tmp/threads-demo; set -m; "$WF/bin/claude" 86400; exec sh -i'
hc get <t> --json | jq .foreground.name    # "claude"
bun test/make-fixture.js $WF/claude/projects/-private-tmp-threads-demo/<idA>.jsonl <idA> /private/tmp/threads-demo
printf '{"pid":%s,"sessionId":"<idA>","cwd":"/private/tmp/threads-demo"}\n' <decoy pid> > $WF/claude/sessions/<decoy pid>.json
```

To act out `/clear`, write a second fixture made with `--clear` into the same project folder and point the record at its id. Kill the decoy to see "claude exited". With no record and two transcripts in the folder, the pane guesses and offers "Choose from 2…".

## Merging

Pull requests merge to main through Mergify's merge queue (`.mergify.yml`), and main is what people get: the herdr.dev/mods listing installs main's head (as of 2026-11-18, each index entry names the default branch and its head commit, and no tag or release). A pull request enters the queue when it gets the `queue` label or a `@mergifyio queue` comment, and only once it is out of draft, has no conflict, has a passing `check`, has no unresolved review thread, has no `hold` or `hold:preview` label (an acceptance hold, which also takes a queued pull request back out) and has a title in the form below. Mergify waits up to 1 minute to fill a batch of up to 10 queued pull requests, builds one draft pull request with them on top of main, runs `check` on that, and squashes each one into a single commit on main. Pull requests whose checks are still pending after 15 minutes leave the queue, and a failed check gets one fresh run on a new draft pull request before its pull requests leave the queue.

**Titles.** The squash commit takes the pull request's title and number, `feat: the settings card shows the version (#154)`, with its description as the body. A release tool reads those titles (release-please is the one planned, in #156), so a title is a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/): a type, an optional scope in parentheses, an optional `!` for a breaking change, a colon and a space, then what changes for the person using the mod.

| Type | For |
|---|---|
| `feat` | something new a user can see or do (a minor release) |
| `fix`, `perf`, `revert` | a bug fixed, something faster, a change taken back (a patch release) |
| `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style` | everything else (no release of its own) |

`feat!:` or `fix(settings)!:` marks a breaking change (a major release). The title check (`.github/workflows/pr-title.yml`) says at once whether a title fits, and the queue will not take one that does not. The commits on a branch can say anything, since only the title reaches main. Commits from before the switch to squash keep their merge commits.

A pull request opened before the switch with a plain-sentence title, such as "Link rules: one slow run no longer turns a plain rule off", cannot be queued until it is retitled in this form: `fix(links): one slow run no longer turns a plain rule off`. Retitle it when it is next worked on. GitHub's Revert button titles its pull request `Revert "feat: ..."`, which the queue refuses. Retitle it `revert: feat: ...`, the original title after `revert: `.

**Releases.** Merging to main does not release. The Release workflow (`.github/workflows/release.yml`) keeps one release pull request open with the next version and its changelog, and updates it after each merge. It stays open between releases; that is normal. It opens as a draft (`"draft-pull-request": true` in `release-please-config.json`), and the queue refuses a draft, so a `queue` label added by mistake does nothing. It is marked ready and merged only when the repo's owner asks for a release: an agent never marks it ready, labels it `queue` or merges it on its own judgement, and a green `check` is not a reason to. Nothing queues it on its own: the `queue` label (or `@mergifyio queue`) is the only way into the queue.

When one pull request has to land after another, put a `Depends-On:` line in the later one's description, with the reference alone on the line:

```text
Depends-On: #136
```

Mergify's docs say it holds that pull request until #136 has merged, with its Merge Protections check pending meanwhile, so a whole set can be labeled at once and still land in order. They also say a line that holds anything besides the reference is ignored, and that a dependency closed without merging, or a loop, never clears. See Mergify's [built-in merge protections](https://docs.mergify.com/merge-protections/builtin/).

**Stacks.** A squash commit holds none of the branch's commits, so a branch built on another still carries the lower one's commits after it lands. Base each pull request on main, give the upper one `Depends-On:` for the lower one, and once the lower one has merged, move the upper branch onto main before it is queued:

```sh
git fetch origin
git rebase --onto origin/main <the lower branch's last commit> <upper branch>
git push --force-with-lease
```

The upper pull request then shows only its own change, and its checks run again on the new head.

## Regenerating the screenshots

`preview.png` and `docs/screenshots/` show a staged session on a made-up project, with no retouching. `test/make-hero.js` writes the transcript, `test/hero/screen.c` is a stand-in for Claude Code in the left terminal (it builds on macOS), and `test/hero/render.py` draws what that terminal shows. A quote really pastes: the stand-in turns on bracketed paste and logs what it receives, and the renderer redraws the prompt from that log.

In a separate Herdr window on a Retina display, at zoom 1, with the default row lines and the two link rules from [Link rules in detail](usage.md#link-rules-in-detail):

```sh
mkdir -p ~/code/acme-web && git -C ~/code/acme-web init -q
git -C ~/code/acme-web remote add origin https://github.com/acme/acme-web.git
bun test/make-hero.js hero.jsonl ~/code/acme-web 2026-11-09T15:05:00Z        # one day, so no day band or day pill
bun test/make-hero.js days.jsonl ~/code/acme-web 2026-11-07T15:05:00Z days   # three days: shoot two days after the start, for Today and Yesterday
bun test/make-hero.js pair.jsonl ~/code/acme-web 2026-11-09T15:05:00Z pair   # two images and a longer reply on turn 5, for the viewer
bun test/make-hero.js outline.jsonl ~/code/acme-web 2026-11-06T15:05:00Z days many   # 14 short turns first: 21 over four days, for the outline
bun test/make-agents.js agents ~/code/acme-web 2026-11-09T15:10:00Z          # Codex, OpenCode, Pi, Cursor and Antigravity sessions
cc -o stage-claude test/hero/screen.c
herdr-app do space.new --name acme-web --folder ~/code/acme-web --tab acme-web \
  --argv '["/abs/stage-claude","/abs/screen.txt","/abs/input.txt"]'
herdr-app do pane.split --pane <pane> --direction right --mod agent-threads \
  --props '{"terminal":"<t>","transcript":"/abs/hero.jsonl","debug":false}'
herdr-app do layout.resize --id <new pane> --px 545
python3 test/hero/render.py <cols> <rows> /abs/screen.txt /abs/input.txt &    # size from: hc get <t> --json
```

Start each shot from a fresh launch with the window size set in `window.json`, with only the `acme-web` space open (the privacy scan fails a shot that shows the sidebar's labels). Put the project under the app's own HOME, so the terminal header shows `~/code/acme-web`, and keep the app off the network (an unreachable `HTTPS_PROXY`) so no update toast covers the pane. Then run its `agent-threads.<command>` commands with `herdr-app do`, and take `herdr-app shot`. A `search:#N` needs two `open`s: the first leaves the field, the second opens the turn. Crops are in shot px (`x0 y0 x1 y1`); Threads at 545 px spans x 1814 to 2904 in a 1460 px window.

| File | Window | Commands | Crop |
|---|---|---|---|
| `preview.png` | 1460x1150, `render.py` running | `open` | `552 96 2912 2232` |
| `panel.png` | the same shot | | `1808 96 2912 2232` |
| `open-turn.png` | the same shot | | `1808 1178 2912 2102`, which ends under the code block so no line is cut |
| `light.png` | 1460x1150, `"appearance": "light"` in `settings.json` and `--light` on `render.py` | `open` | `552 96 2912 2232` |
| `days.png` | 1460x1150, `"debug": true`, `days.jsonl` | `search:#3`, `open`, `open`, `debugDayPill`, so the list is in the first day and its pill shows at the top for the shot (it goes 1.5 s after a scroll otherwise) | `1808 96 2912 2232` |
| `search.png` | 1460x700 | `search:tests` | `1808 96 2912 1332` |
| `images.png` | 1460x1150, `"debug": true` | `search:#5`, `open`, `open`, `debugClick:500:imgs:0:5` | `1808 242 2912 2232`, below the header, which shows timings in debug |
| `viewer.png` | 1460x1150, `"debug": true`, a `pair` transcript (`make-hero.js pair.jsonl … pair`, two images on turn 5 and a reply with a list, code and a table for the reading panel) | `search:#5`, `open`, `open`, `debugClick:300:imgs:0:5` (a press on the first tile opens the viewer; there is no `img:` press any more) | none, the whole window |
| `agent-messages.png` | 1460x1150 | `agents:on`, `search:#4`, `open`, `open`, then `agents:off` after the shot | `1808 96 2912 2232` |
| `quote.png` | 1460x1150, `"debug": true`, `render.py` running | `search:#6`, `open`, `open`, `debugQuote` | `552 1418 2912 2232` |
| `pinned.png` | 1760x1150, a `days` transcript started two days before the shot (`make-hero.js pdays.jsonl … <two days ago>T15:05:00Z days`), so the pins span Yesterday and Today and show oldest first (#3, #5, #7) | `search:#3`, `open`, `pin`, `search:#7`, `open`, `pin`, `search:#5`, `open`, `pin` | `1704 96 3512 2232` |
| `updating.png` | 1460x1150, a `wake` transcript written just before (`make-hero.js wake.jsonl … wake`) and `printf '\033]7501;state=working:app=claude-code\007'` in the stand-in's screen | `latest` | `1808 96 2912 2232` |
| `keys.png` | full screen (`"state": "fullscreen"` in `window.json`) on a 2560x1440 display, so the whole sheet fits, View group included; Threads resized to 600 px | `keys` | `3898 96 5110 2812` |
| `work.png` | 1460x1150, `"debug": true`, a transcript made with the cwd `/home/dev/acme-web` (`make-hero.js herodev.jsonl /home/dev/acme-web …`), because level 3 shows each call's whole file path | `search:#7`, `escape`, `deeper`, `deeper`, `debugClick:100:cl:0:7:0:4`, so turn 7's line and its run open and the test command's output shows | `1808 242 2912 2232`, below the header, which shows timings in debug |
| `outline.png` | 1460x1150, a `many` transcript started three days before the shot (`make-hero.js outline.jsonl … <three days ago>T15:05:00Z days many`), 21 turns over four days | `outline`, `search:#12`, `open` (in a `#N` search `open` leaves the field and keeps the turn selected) | `1808 96 2912 2232` |
| `width.png` | 1760x1150, Threads resized to 960 px | `open` | `1578 96 3512 2232` |
| `agents.png` | 1460x720, the pane's `transcript` set to each file `make-agents.js` printed; for Amp, a terminal running a program named `amp` (a copy of `sleep` will do) and a Threads pane with no `transcript` | `first`, `open` | `1808 96 2912 1372` each, in a 3 by 2 grid (Codex, OpenCode, Pi, then Cursor, Antigravity, Amp) 20 px apart on `#0f1012` |

The stand-in has to run as a program named `claude` (copy the build to `bin/claude`), or Threads does not treat the terminal as Claude Code and a quote does not paste. Use the 1.0 defaults for every shot (the settings file holds only the two link rules): blue user bubbles, amber agent bubbles, and no key-hints row, so `keys.png` is reached with the `keys` command (the `?` key).

`quote.png`, `images.png`, `days.png` and `work.png` need `"debug": true` in the props, because `debugQuote` and `debugClick` run only with it, and debug adds a timing text to the pane header, which those crops leave out. `agents:on` saves to settings, so turn it off before the next shot.

After changing an image, run `sh test/scan-private.sh` with its line removed from `test/scan-approved.txt`, so OCR reads it, and pin the new hash only once the owner has approved it.
