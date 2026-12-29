# A2 work list: the pane's `turn.n`, `answeredIn` and `answeredBy` become the session's own numbers

A reading of the code for a later step: the pane numbers its turns as the session does, not from 1. Nothing of it is built, and no test was run for it. The line numbers are those of commit c0a6ae89 (29 December); #771 changed a few places in `main.js`, `pins.js` and `termjump.js` since.

- **Source root:** `mods/agent-threads/`. Each heading below is a path under it.
- **Tests root:** `test/`.
- **INFERRED** marks anything I did not read in the code.
- **SILENT** marks a mistake that throws nothing and may pass the tests.
- A1 is already in this worktree (`core/held.js` exists), but it missed seven positional uses, listed in Step 0.

## 0. The contract to agree first

| Subject | Proposal |
|---|---|
| First number held | `droppedOf(s) + 1`, not `firstNo(s.turns)`, wherever `s.turns` may be empty. `firstNo` gives 1 for an empty run. |
| Base for the shared reader | `core/turns.js` cannot import `budget.js`, because the server loads core. Add `s.base` (0 in `newSession`), equal to `droppedOf(s)`. Set it in `cutHead`, `growHead` and `openTail`. Reset it with `forgetSize`. Keep it off the wire. |
| `shiftKey(key, si, move, first)` | `move` is 0, except when a tail hands over. A result below `first` is null. |
| `trimmedAll(s, k, move)` | `k` stays the signed count that went (+) or came (−). It still drives `feedKeys`, `feedTidy` and `shareSeen.n`. `move` is new and only for a tail. |
| `trimmedAll` when no key moves | It must still run. `shiftRows` swaps old turn objects for new ones, and `dropBuilt`, `dropTexts` and `win.reset` run there. |
| Tail (`s.endTail`) | Keeps local numbers from 1, and `numOf` shows "…". The hand-over still moves keys. |
| Tail hand-over formula | Number move = `moved(position) + (firstNo(old) − 1) − cut`, with position = `placeOf(old, n) + 1`. The middle term matters only if the guard trimmed the tail. |

## 1. Source tables

### core/held.js

| Line | Today | After | Risk |
|---|---|---|---|
| 3-5 | Comment: numbered from 1 as held | Rewrite | None |
| 8 | `placeOf` = `n - 1` | `n - firstNo(turns)` | High reach. With an empty run it answers `n - 1`, so never use it to write into one. |
| 10, 12, 16, 18 | `turnBy`, `holds`, `firstKey`, `heldBefore` | No edit | Right once line 8 changes |
| 14 | `firstNo` = `turns?.[0]?.n ?? 1` | Keep. Add `nextNo(s)` = `(last?.n ?? s.base ?? 0) + 1` | SILENT: gives 1 for an empty windowed session or a hole at index 0 |

### core/turns.js

| Line | Today | After | Risk |
|---|---|---|---|
| 55-76 | `newSession` | Add `base: 0` | A restart must clear it |
| **279** | `n: s.turns.length + 1` | `nextNo(s)` | **SILENT, high.** The local reader appends after a trim, so numbers would repeat. |
| 86-93 | Cursor's `s.clock` is keyed by `turn.n` | No edit | Wrong today after a trim; A2 fixes it. Check. |
| 568, 572, 586 | `linkAnswer`: loop from `placeOf`, writes `cur.n` | No edit | Check |
| 849, 883 | `settled` is a count held; `rewindTail` cuts to it | Keep as a count | Can empty the run after a trim, so 279 needs the base |
| 1145, 1148, 1160, 1162 | Search through helpers | No edit | Low |
| 1175 | `searchHead`: `n > lo`, number against index | `placeOf(turns, n) >= lo` | Only the server calls it, on whole sessions |
| 256-268, 978 | Positional loops | No edit | None |

### core/usage.js

| Line | Today | After | Risk |
|---|---|---|---|
| 61-63, 70-72, 77 | `sessionUsage` adds `dropped` to `from` and `to` | Remove the addition. `whole` is `from <= 1`. | SILENT double count |
| 130-135 | `turnSheet` takes `dropped` | Remove the parameter | Same |
| 150, 167 | `stepSheet`: `(turn.n ?? 0) + dropped` | `turn.n` | Same. The caller is tabview.js:98. |

### Other core files (check only)

| Site | Why nothing changes |
|---|---|
| core/ledger.js 119, 266 | Keys and `n` come from `turn.n`, so they become session numbers. 96 and 339 are fine. |
| core/timing.js 128 | Shows `h.n`; right once tabview passes the raw heading |
| core/thinking.js 241-245 | `n - 1` on its own whole read; needs the session number, which tabview.js:298 sends |
| core/atif.js 117, 159, 214-215 | Exports from its own whole read (command line only) |
| core/senders.js 318, core/trajectory.js 118, core/ids.js, core/steps.js, core/burn.js | Whole sessions, or no turn numbers |

### budget.js

| Line | Today | After | Risk |
|---|---|---|---|
| ~196 | `forgetSize` deletes META | Also `s.base = 0` | SILENT: a stale base numbers a re-read from the wrong place |
| **250-290** | `cutHead`: `t.n = i + 1`; links less `k` | Remove both; set the base. Keep `s.version++`, `t.v`, the SIZES sync, `settled - k` and `dropped += k`. | High. Dropping the `t.v` bump later is a gain, but breaks the hit memo (main.js 11505). |
| links in `cutHead` | A link to a turn that went becomes null | It keeps its number | `answeredIn` points later, so it is always held. `answeredBy`: check its readers accept a turn not held. |
| 325-344 | `shiftKey`: `n - k`, null below 1 | The new contract | High. `NOT_A_TURN` stays. |
| **352-363** | `mapKey`: `n + x.by`, null below 1 | Only the session index changes; null below that session's first held number | SILENT: keys of turns not held would survive |
| 365-371 | `tailOf`, `droppedOf` | Keep; fix the comments | None |
| 372-382 | `openTail` sets the count | Also set the base | High |
| **388-421** | `growHead`: `t.n += k`, links `+ k`, older `t.n = i + 1` | Remove all three; older turns keep the wire's numbers. Keep `settled += k` and `dropped -= k`; lower the base. | High |

### endwin.js

| Line | Today | After | Risk |
|---|---|---|---|
| 12-14, 40-42, 99-105 | Comments, and a second `NOT_A_TURN` | Comments | Low |
| 87-98 | `newestBoth`, `endShift`: positional | No edit | None |
| **106-120** | `tailShift` returns moves by position (`moves[k - 1]`) | Keep it positional; convert at the callers | **SILENT, high** |
| 127-137 | `stepBack`: `n > 0`, `n - k(n) < 1` | Compare with the old tail's first number and the new first held number | Reader jumps to the first turn |
| **153-166** | `showTail`: `cutHead(t, 1)` renumbers the tail from 1 | Renumber the tail explicitly, links too, and reset the base | **SILENT:** the tail would start at 2, and `Object.assign(s, t)` copies `t.base` |
| 219-220, 231-232 | `openEnd` numbers fresh turns from 1 and shifts links | Page: keep `w.n` and the wire links. Tail: as today. | High |
| 262 | `openTail(s, cut, …)` | Also sets the base | See budget.js |
| **273** | `k = was != null ? cut - was : moved` | With `was`: no move, forget keys `<= cut`. From a tail: the formula in section 0. | **SILENT:** `if (k)` must not skip the row swap |
| 325, 337 | Wire numbers | No edit | None |
| 338, 346 | `base` and the link shift for a page | Remove | Double shift |
| 344 | `vbase` | Stays | None |
| **356-359** | `p.topKey = firstKey(s, si)`, moved later by `shifted(-k)` | `` `${si}:${cut + 1}` ``, with `cut` read before `growHead` | **SILENT, high:** it would name the page's first turn, so the reader pages up to turn 1 without scrolling |
| 360 | `io.shifted(-k)` | Keep the call; no key moves | Needed for the rebuild and `feedTidy` |
| 422-480 | `reach`, `firstOf`, `landed`, `reachDue`, `olderPlan` | Check only | Already session numbers |
| 483-501 | `turnIn`; `nearOldest` uses `heldBefore` | No edit | Wrong only if written as `n < 8` |
| 506-538 | `letGo`, `olderHits` | No edit | Counts |
| 564-568 | `numOf` adds `droppedOf` | `String(n)`; still "…" for a tail | Double shift on every label |
| **573-586** | `turnAt`: `s.turns[n - cut - 1]`, key `n - cut` | `turnBy(s.turns, n)`, key `` `${si}:${n}` `` | SILENT: wrong turn |
| 602-648 | `placesOf`, `lostOf`, `keepPlaces`, `paneOpen` | `w.back` becomes a flag | Medium |
| 656-673 | `renewOpen` resets the copy | Also reset `t.base` | SILENT |
| **703-711** | `renewIn`: 707 `x[k] += cut`; 708-711 positional | Remove 707; keep the arithmetic in 708-711 | SILENT double shift |
| 720-722 | A `cutHead` pair, then `trimmedAll` | Keep; it only forgets | Low |
| 740, 748 | `trimmedAll(s, -cut)`, then `(s, start)` | One call after the swap: forget keys `<= start`, rebuild rows | High |
| 794-795 | Let go, then `trimmedAll` | No edit | Low |
| 828-851 | `paneLand`: `- cut` at 834, 835, 845 | Remove; keep the `x.sel > cut` tests | SILENT: lands on the wrong turn |

### hold.js

| Line | Today | After | Risk |
|---|---|---|---|
| 39, 69, 102, 213 | `if (k) trimmedAll(s, k)` | No edit | Low |
| 81-87, 150-164 | `trimmedAll`, `trimmed` | New `move` argument | High |
| **157** | `shareSeen`: `n` less `movedBy`, `sig` shifted | `n` is a count, so it still loses `k`; `sig` moves only for a tail | SILENT: a false "new" dot or a needless jump to the newest |
| 160, 163 | `feedKeys` before and after | Keep both, in this order | See ledgerfeed.js |
| 165-196 | `trimmedCurrent`, `keepRow` | Logic stays; comments change | `firstKey` is right after a cut |
| 215-242 | `trimmedOlder`: `capKey`, `viewEndKey`, `win.from`, `win.to` | New `shiftKey` arguments | Medium |
| 254-287 | `shiftRows` | Must run with no move; also drops rows of turns that went | SILENT: rows hold dead turn objects |
| 358, 375, 384 | `shareMark` counts | No edit | Check |

### dock.js (hand-over to another Chat)

| Line | Today | After | Risk |
|---|---|---|---|
| 259-268 | `keepState` stores `dropped` | Add a marker that keys are session numbers | See next row |
| **292-302** | `by = was.dropped - droppedOf(now)` | `by` 0 plus the first held number | **SILENT:** the kept state lives 30 s and can come from an older build with local keys. Keep the old sum when the marker is absent. |
| 312-319 | `keepLand` uses `findTurn` | No edit | None |

### ledgerfeed.js

| Line | Today | After | Risk |
|---|---|---|---|
| 112-116 | Comments | Rewrite | None |
| 141-145 | `heldKey`: `p.n - cut` | `p.n` when `p.n > cut` | High |
| 148-157 | `goneKey(key, si, k, before)`: `n > k` stays, else `n + before` | `goneKey(key, si, cut)`: `n > cut` stays, else `n` | High; the caller changes too |
| 163-189, 215-243 | `tidy`, `feedReady`, `feedLeft`, `feedWants`, `feedStale` | Check only | Session numbers |
| **194-199** | `feedKept` returns the literal `` `${si}:1` `` | `` `${si}:${droppedOf(s) + 1}` `` | **SILENT:** selection goes to a key nobody has |
| 252-292 | Rows carry `n` and `no` | Keep; `feedHas` uses `no` | None |

### search.js, pins.js, termjump.js

| Site | Today | After | Risk |
|---|---|---|---|
| search.js 167-176 | `turnMatch(set, turn, q, local, off, upTo)` | Drop `off`; `upTo` becomes the fifth argument | **SILENT:** an old caller passes `off` as `upTo` |
| search.js 96-153, 180-188 | Server numbers; compares only | No edit | None |
| pins.js 74, 80, 86-87 | Compares; `newPin` takes `turn.n`; `n <= dropped` | No edit | `newPin` becomes right by itself |
| termjump.js 257-266 | `jumpTold(why, n)` prints the caller's number | No edit | See main.js 9082 |

### tabview.js, trajview.js, timeline.js, ledger.js, detail and the rest

| Site | Today | After | Risk |
|---|---|---|---|
| tabview.js 88-89 | Memo key holds `dropped` | Harmless | None |
| tabview.js 95-98 | `n: h.old ? h.n : h.n + dropped`, passes `{ dropped }` | Pass `h`; drop the option | Double shift |
| **tabview.js 298** | `turn.n + droppedOf(s)` for thinking | `turn.n` | **SILENT:** another turn's thinking when prompts repeat |
| trajview.js 113 | `turnBy(turns, h.n)` | No edit | None |
| trajview.js 487-538 | `tcut` refuses clicks and repeats from a list drawn before a trim | Keep in A2 | Needed for tails. Later it could ignore plain trims. |
| timeline.js 688 | `top = heads[last].n`, a local number | No edit | Label spacing can change in a window, for the better |
| timeline.js 698, 714, 725, 764; ledger.js 167, 477, 484 | `no ?? n` | No edit | `no` is redundant for held rows |
| detail.js, detail-edge.js | No `.n` in either (grep) | None | None |
| pagepane.js 116-124, card.js 540-560 | Position counts | No edit | None |
| session.js, wslink.js, localsrv.js | No turn arithmetic found | None | INFERRED from grep |

### ui.js

| Line | Today | After | Risk |
|---|---|---|---|
| 2164, 2457, 2621-2645 | `placeOf`, and compares within one session | No edit | None |

### main.js: numbers and keys

| Line | Today | After | Risk |
|---|---|---|---|
| 176-217 | `TURN_KEYED` lists | Stay for the tail; comments | None |
| 1985, 2008, 2060-2105 | Debug report prints `#n` | No edit | Prints session numbers |
| **2571, 2576** | `pin.n - dropped`; `turn.n + dropped` | `pin.n`; `turn.n`. Keep `pin.n > dropped`. | **SILENT, written to disk.** Add `!s.endTail`: a tail's local number can be saved today too. |
| **2615** | `pin.n = turn.n + droppedOf(s)` | `turn.n` | Same |
| 2975, 3009-3020 | `arrive`: keys move by the difference in dropped | No move; forget keys below the first held | Medium |
| 3112, 3295, 3382 | Counts | No edit | None |
| 3661-3680 | `endIo.shifted` calls `trimmedAll` | Pass `move` through | Medium |
| **3730-3734** | `fedKeeps`: `Number(m[2]) <= k` | `heldBefore(s.turns, n) < k` | **SILENT:** turns under the selected row are let go |
| 3792-3799 | `feedKeys`: `goneKey(key, si, k, cut - k)` | `goneKey(key, si, cut)`. The sign of `k` still matters. | High |
| 4058-4101 | `shiftKeys(si, k)` | Take `move` and `first`; still reset find, found, matchMemo | High |
| 4106, 4120-4124 | `tcut`, `keepTop` | No edit | None |
| 5071 | `maxN` adds `droppedOf` | Remove | Column too wide |
| 5133, 5261, 5326-5349, 5540-5554, 5925, 5932 | Keys, `holds`, caches | No edit | Check |
| 7212-7220, 7331, 7367-7371, 7425, 7610-7683, 13395-13397, 13717 | Labels through `numOf`, owner lookups | No edit | Right with `numOf` |
| 9082, 9087 | Toasts print `turn?.n` | `this.no(turn)` | Local number today, wrong |
| **9092** | `turns.slice(n)`, a number as a position | `slice(placeOf(turns, n) + 1)` | **SILENT, high:** later turns come out empty, so the terminal jump goes wrong |
| 9753, 9765, 9886, 9902 | Debug rail, `viewerTurn` | No edit | Check |
| 11031, 14807 | `shownCur + droppedOf`: counts | Stay | Do not "fix" these |
| **11417** | `turnMatch(…, droppedOf(s), upTo)` | Drop the argument | SILENT, with search.js |
| **11505-11516** | `hitOf` memo relies on the `t.v` bump | Add `firstNo(s.turns)` to the key | SILENT if the bump is ever dropped |
| 14008, 14202, 14970-14980, 15001-15072 | Labels, keys, checks by id | No edit | Comments |
| **15098-15142** | `ledger()`: `cuts`, `kept.cut`, `no = turn.n + cut` | `no = turn.n`; drop the rest | **SILENT** double shift in the Inspector |
| 15171-15178 | `keepListed` uses `feedKept` | No edit | None |

### main.js: the server's merge, restart and shadow

| Line | Today | After | Risk |
|---|---|---|---|
| 3511, 3516 | Skip `w.n <= cut` | Stay | None |
| 3518-3522 | `t.n -= cut`, and the links | Remove | Double shift |
| **3524** | `s.turns[t.n - 1] = t` | `s.turns[t.n - droppedOf(s) - 1] = t` | **SILENT, high.** Not `placeOf`: with an empty run it writes far out and leaves holes. |
| 3552 | `length = last.count - cut` | Stays | None |
| 3578-3592 | `linkHead`: `byN[i + cut]`, `byN[n - 1]` | Stay | Wire positions |
| 3912-3944 | `wsTake`, `serverTurn` | No edit | Wire numbers |
| 3965-3973 | `restart`: `trimmedAll(s, -cut)` | No move; keep the row pass | Today `cut` is 0 for a locally trimmed file, so its keys go wrong; A2 fixes that |
| **3995** | `trimmedAll(s, s.turns.length)` means "every key goes" | An explicit forget-all | **SILENT:** a first-held threshold would forget nothing |
| 3996, 4012-4013 | `k = moved ?? -cut` | From a tail: the formula with cut 0. Otherwise no move, but still call it. | SILENT: rows keep old turn objects |

### server/index.js, server/protocol.js, server/searchindex.js

| Site | Relies on | After |
|---|---|---|
| index.js 215-230, 277-312, 546-578, 719-750, 1142-1187, 1314 | Whole sessions from 1 (`list[n - 1]`) | No edit while the server never trims |
| searchindex.js 329-379; protocol.js 543, 568-574 | Same | No edit |
| **protocol.js 98-100** | `DROP`, `MOD_KEYS` | Add `base`, or it reaches the wire and changes the golden |

### docs/develop.md

Rewrite lines 13, 17, 19, 23 and 25. `docs/protocol.md` stays as it is.

## 2. Tests

Counts are estimates from grep and partial reading. An arrow shows the new value where the line itself settles it.

| File | Lines to change | Three examples |
|---|---|---|
| budget.test.js | ~25 | 101 `t.n` `[1..6]` → 15..20; 658 `` at: (n) => `0:${n - k}` `` → `` `0:${n}` `` (one helper fixes many); 560 `shiftKey("0:50", 0, 40)` → "0:50" |
| endwin.test.js | ~25-40 | 160 `t.n` 1..50 → 81..130; 315 `topKey: "0:9"`; 581 `turns[44].n` 45 → 55 |
| endwin-pane.test.js | ~40-45 | 35 `jumpKey(100)` "0:20" → "0:100"; 62 `v.sel` "0:53"; 65 `scrollTo.key` "0:52" |
| endwin-keep.test.js | ~15 | 33 `place(v, "tail:0", "0:30")`; 78 `topKey` "0:9"; 127 "0:30", "0:28" |
| endwin-reach.test.js | ~10 | 37 `place(v, "0:40", "0:50", true)`; 187 `v.sel` "0:1" (check: may be whole by then); 206 `jumpKey(100)` "1:20" → "1:100" |
| endwin-inspector.test.js | ~12-25 | 64 "tr:0:50:1"; 140 "tr:0:1:1"; 147 `findTurn("0:1")` → "0:600" |
| endwin-review.test.js | ~5 | 135 "shifted -50" (only if the argument changes); 201 `v.sel` "0:1"; 204 `` v.sel = `0:${s.turns.length}` `` |
| endwin-local.test.js | ~6 | 70 `place(v, "0:2", "0:3")`; 75 `v.sel` "0:53"; 105 `v2.sel` "0:95" |
| endwin-measures.test.js | ~4 | 25 `+ droppedOf(s)` → remove; 43 and 71 `place(v, "0:1", "0:1")` |
| keep-turns.test.js | ~8 | 85 `["0:50"]`; 109 `place(v, "0:8", "0:10")`; 359 `scrollTo.key` "0:1" |
| ledgerfeed.test.js | ~6 | 352 `heldKey("old:0:37", 30)` "0:7" → "0:37"; 357 `goneKey("0:3", 0, 5, 30)`; 492 `feedKept` "0:1" |
| ledger-place.test.js | ~5 | 488 "0:39" → "0:59"; 519 both "0:20" → "0:30"; 790 "0:30" (after A2 it is the same turn, so the test loses its subject) |
| server-search.test.js | ~6 | 403 `turnMatch(…, own4, 500)`; 404 the same; 539 `own4, 0, 30` (argument order) |
| share.test.js | ~3-7 | 173 and 466 `t.n` below 59 → 59; 560 `shareSeen.n` stays if it remains a count |
| server-search-pane.test.js | ~2 | 101 `turns[0].n` 1 → `k + 1`; the comments near 105 and 110. I found only one expectation. |
| dock-keep.test.js | ~2-3 | 42 `by: -2` gives "0:3" → "0:5"; 39 and 44 only if the argument shape changes |
| server-keep.test.js | ~0-2 | 294 and 321 are tail hand-overs and stay; 270 check |
| usage.test.js | ~2 | 77 `{ dropped: 40 }`; 79 "from turn 41" needs turns numbered 41 on; 80 the same |
| hold-place.test.js | 1 | 179 `t.n -= k` → remove (the only site) |
| server-remote-review.test.js | 1 | 222 `turns[0].n` 1 → 2 (the only site) |
| traj-follow.test.js | 1 | 129 `` newestKey = `0:${s.turns.length}` `` → the last turn's `n` (the only site; used after trims) |
| held.test.js | 0 | Add cases: a run from above 1, and an empty run with a base |

**Stay as they are**
- `endwin.test.js` 116-136 if `tailShift` stays positional, and 641, which is a tail.
- `load-card`, `memory-guard` and `still-chat`: I found no local numbers in the trim parts I read.
- INFERRED: `row-cap`, `render*`, `session-copy`, `local-fallback`, `follow-end`, `timeline*`, `server-golden`.

## 3. Order of work

**Step 0. One small PR, one person, same behaviour.** The positional uses A1 missed:
- main.js 9092, 3733 and 3524
- ledgerfeed.js 198
- endwin.js 580 and 358
- core/turns.js 279 and 1175

The same PR adds `nextNo`, `s.base` (with the protocol `DROP` entry) and `firstNo` in the `hitOf` memo key. Until A2 lands, `nextNo` must still give the local number, so leave `s.base` at 0 there.

**Step 1. Agree section 0.** Lanes b, c and d all depend on the signatures of `shiftKey`, `trimmedAll`, `goneKey` and `turnMatch`.

**Step 2. Parallel lanes on one branch.** They cannot merge separately, because the suite is red until all are in.

| Lane | Files |
|---|---|
| a | core/held.js, core/turns.js, core/usage.js, server/protocol.js |
| b | budget.js, endwin.js, hold.js, dock.js |
| c | main.js |
| d | ledgerfeed.js, tabview.js, search.js, a check of timeline.js |
| e | Tests: a shared key helper by session number first, then file by file |
| f | docs/develop.md |

**Step 3. The full suite, plus new tests for:**
1. An append after a trim, and after `rewindTail` empties a trimmed session.
2. A tail trimmed by the guard, then handed over.
3. A page that comes while the top row is the note line.
4. Restart and shadow: same keys, new turn objects in the rows.
5. A pin saved from a windowed session, and from a tail.
6. A dock hand-over from an older build.
7. A terminal jump in a windowed session.
8. A file replaced while its tail is shown (3995).

## 4. Where a mistake is silent, worst first

1. **Written to disk:** main.js 2571, 2576, 2615 (pins).
2. **Repeated numbers or holes:** core/turns.js 279; main.js 3524; a stale `s.base` after `forgetSize`, `showTail` or `renewOpen`.
3. **Reader moved to another turn:** endwin.js 106-120, 273, 356-359, 573-586, 828-851; ledgerfeed.js 198; dock.js 292-302.
4. **Rows holding dead turn objects:** any path that skips `trimmedAll` because nothing moved (main.js 4013, endwin.js 273 and 740).
5. **Keys that should go but stay:** main.js 3995; budget.js `mapKey`.
6. **Leftover `+ droppedOf`:** tabview.js 95-98 and 298; main.js 15098-15142; core/usage.js; endwin.js 564 and 707.
7. **Search:** `turnMatch` argument order; the `hitOf` memo.
8. **Wrong turns let go, or a wrong jump:** main.js 3733 and 9092.
9. **A false "new" mark:** hold.js 157.

After the change, grep `droppedOf(` again. Every use left should be a count or a threshold, never an addition to a turn's number.

## 5. Estimated changed lines

| Part | Lines |
|---|---|
| Source, about 13-15 files | 180-240, net fewer |
| Existing tests, about 20 files | 180-250 |
| New tests | 80-120 |
| Docs | 10-15 |

The design says 250-350 in 15-20 files. My count of existing test lines is lower because one-line helpers (budget.test.js 592 and 658, traj-follow.test.js 129) fix many expectations at once.
