// agent-threads: a pane beside a Claude Code, Codex, OpenCode, Pi, Cursor or Antigravity terminal that lists each prompt
// and the agent's final reply, with tool calls hidden. Read-only toward the agent, with one
// exception (RECIPE.md, How it behaves): quoteToTerminal() pastes a quote of a reply into the
// bound terminal's input as a bracketed paste (Herdr's terminal.paste, the ⌘V command),
// never followed by Enter or any other submit. Nothing else types into a terminal. The t key
// reads the terminal's rows (terminalRows) and moves Herdr's view of its history to the
// selected turn (terminal.scroll {lines}, in showTurn() only), which sends the program nothing. The
// other commands it runs are pane.split (to open itself, and the Pinned column beside it),
// layout.resize (to give that column its width, a pane Cmd-Shift-T opened the reading width, then a weight that keeps that width), pane.focus (the Terminal button, v
// between the two panes, back to Threads after the column opens, and before the quote's paste) and pane.close (its own pane, the Pinned column once its Threads pane is gone, a Trajectory split the row has no room for, and the Inspector's opener when the terminal already has an Inspector or a Chat). The only programs
// it runs besides its scripts are hc get, git remote get-url and open <the README URL> (the
// Amp page's button; the scripts run jq, lsof, ps
// and sqlite3 -readonly). The only file it writes
// is its own settings file (settings.js). The Link rules page hands two kinds of web address
// to Herdr's cx.open_url (http and https only): a rule's address (Open) and MDN's regular
// expression cheat sheet (Reference).
//
// Two roles, one mod:
// - Opened with mod.open (keys.json "mod.open:agent-threads"), it is a launcher: it
//   splits a Threads pane to the right of the focused terminal and closes itself. Opened
//   on a Threads pane, it focuses that pane's terminal instead.
// - Split off the focused pane with props().open "inspector" and no terminal (keys.json's
//   chord and the palette's Open Inspector: pane.split carries props, mod.open none), it is the
//   pane opener (initOpener): it becomes that terminal's Inspector, or hands over to the
//   Inspector or the Chat that terminal already has and closes.
// - As a split pane, props().terminal names the terminal it reads. props().transcript, if
//   set, pins the pane to that transcript file instead of finding the terminal's session
//   (for demos and tests beside a terminal that does not run Claude). props().claudeHome
//   (an absolute path, tests and demos only) reads sessions from another folder than
//   ~/.claude. props().debug shows render timings in the header.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, VirtualListScrollHandle, v_virtual_list, TextView, Editor, EditorState } from "gpui-base";
// ScrollHandle (a plain scroll area's position, which j and k move in the image viewer's
// panel) is new in Herdr 0.1.15. A named import of it stops the mod loading on 0.1.14, so it
// is read from the module's namespace, and the viewer works without it.
import * as gpuiBase from "gpui-base";
// Popup (the rail card) is new in 0.1.15 too: without it the rail keeps its one-line tooltip.
const Popup = gpuiBase.Popup?.new ? gpuiBase.Popup : null;
// How long the pointer rests on a line's info icon before its Turn card shows, and how long the
// card stays after the pointer leaves the icon and the card (time to cross the gap between).
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 200;
// HoverCard opens the Turn card while the pointer rests on a line's info icon. It owns its open
// state, so it needs no handler, which a list item cannot carry.
const HoverCard = Popup && gpuiBase.HoverCard?.new ? gpuiBase.HoverCard : null;
// The settings card's Tab and Shift-Tab (issue 104). Plain Tab is the window's own key: it
// moves the keyboard to the next focusable element before a pane's on_key_down sees it. These
// bindings sit in the card's own key context (CARD_CONTEXT), which the pane's root declares
// while the card is open (cardKeyContext); a binding in a deeper context goes before the
// window's, and its actions reach the root's on_action handlers, which move the ring.
const CARD_CONTEXT = "ThreadsCard";
const CARD_BINDINGS = [
  { keystroke: "tab", action: "agent-threads.ringNext", context: CARD_CONTEXT },
  { keystroke: "shift-tab", action: "agent-threads.ringBack", context: CARD_CONTEXT },
];
// Installed once for all the mod's panes (keyInstaller): by the first pane's init, and, only
// if that call threw, once more when the card first opens, whatever other panes' inits did
// in between; never from render, where Herdr refuses it. cardKeys.answer is what Herdr
// said, for the debug report.
const cardKeys = keyInstaller(CARD_BINDINGS);
// PathBuilder and Background paint the fade under the floating top as a gradient (Herdr
// 0.1.15); read from the namespace for the same reason, with steps of alpha without them.
import * as gpuiKit from "gpui-kit";
// window() (the platform) is read from the namespace, so a Herdr without it still loads the mod.
import * as herdrNs from "herdr";
// Whether Herdr's window is on screen: window().visible (Herdr 0.1.18 and later) is false while
// it is minimized, hidden, fully covered, on another desktop or on a sleeping display. A Herdr
// without the field, or without window(), counts as on screen, so the panes never rest there.
const windowShown = () => { try { return herdrNs.window?.()?.visible !== false; } catch { return true; } };
// The loading chart's paths failed (main.js chartPaints, chartPainted): said once per run, so a
// wrong call there shows in the log instead of only as the plainer chart. The flag is kept on
// the class (Threads.chartPaintSaid), where a test can clear it.
function chartPaintFailed(what, e) {
  if (Threads.chartPaintSaid) return;
  Threads.chartPaintSaid = true;
  console.log(`agent-threads: ${what} failed: ${e?.message ?? e}`);
}
import {
  exec, hc, home, appHome, readTextFile, watchFolder, theme, themes, settings as hostSettings, panes as hostPanes, terminals as hostTerminals, spaces,
  focused, props, run, shared, setShared, closeOverlay, openOverlay, notify, nextCommand, updates,
} from "herdr";
// Herdr's pane list, terminal list and settings, read once per run of the pane's code. Each call of
// Herdr's panes() copies the window's whole list, adds every pane's scroll place and makes
// script objects of it (read from its source at v0.1.20), and a pane asked some 30 times each
// second of its clock and some 40 times a draw. Herdr changes none of them while script code
// runs (a command the script sends is queued), so within one timer callback or one draw
// (hostScope) the first answer stands for the rest. Outside one (a key, a click, an awaited
// step) every call asks Herdr, as before. The first call of a draw still asks Herdr, which is
// how Herdr learns the pane draws from the list. A scope a stop left open (Herdr's stop runs no
// finally) ends HOST_MEMO_MS after it began: sooner than the 50 ms at which Herdr stops a draw,
// its shortest stop, so no code that runs after a stop is answered from the stopped scope.
const HOST_MEMO_MS = 40;
let hostMemo = null;
// By the wall clock: a few ms either way are nothing to it, and a clock that went back ends
// the scope (the next call asks Herdr).
const hostNow = () => Date.now();
const memoOpen = () => { const m = hostMemo; if (!m) return null; const age = hostNow() - m.at; return age >= 0 && age <= HOST_MEMO_MS ? m : null; };
const panes = () => { const m = memoOpen(); return m ? (m.panes ??= hostPanes()) : hostPanes(); };
const terminals = () => { const m = memoOpen(); return m ? (m.terminals ??= hostTerminals()) : hostTerminals(); };
const settings = () => { const m = memoOpen(); if (!m) return hostSettings(); if (m.settings === undefined) m.settings = hostSettings() ?? null; return m.settings; };
function hostScope(fn) {
  const own = (hostMemo = { at: hostNow(), panes: null, terminals: null, settings: undefined });
  try { return fn(); } finally { if (hostMemo === own) hostMemo = null; }
}
import {
  newSession, apply, rewindTail, newChunk, parseLine, nextChunk, readCap, replaced, reply, hasReply, answered, updatesText, stats, segments, threadMatches, remarkSenders, ruleSender, typedTurn, RULE_TEXT,
  fmtTokens, fmtDuration, fmtClock, fmtTime, fmtBytes, shortModel, fmtPct, cacheLine, cachePct, commandParts, fmtCount, turnSums, addSums, sumsStats,
  noteSkip, skipNote, markTurn, STEP_TEXT,
} from "./core/turns.js";
import { claudePaths, slug, argvSession, recordSession, sessionLines, decide, dividerLabel, candidates } from "./session.js";
import { SEARCH_PAUSE_MS, ServerSearch, newSince, turnMatch } from "./search.js";
import { splitAddress, fileKey, sessionKeyOn, hasher, hashOrder, sharedRun, parseHello, serverSaid, packedArgs, PACK_OPS, REMOTE_FILES, coreDir, bootArgs, packArgs, packedBoot, UNBOOT_NO, SERVER_V, rpcReq, parseServerHello, imageFolder, imageLines, fetchImages } from "./remote.js";
// The session server's wire form (server/protocol.js: pure, no imports), for sessions read
// through the server on another machine.
import { fromWire, MOD_KEYS, parseSeq } from "./server/protocol.js";
import { localNo, setLocalNo, clearLocalNo, canServe, noServeWhy, isNodeWhy, localLink, localLinkOf, serverWantedIn, parseWsInfo, WS_FIRST } from "./localsrv.js";
import { HARNESS, harnessOf, harnessOfFile, idOfFile, dbOfFile, fileChanged, underDir, codexArgvSession, pickCodexDaemon, claudeAttach, opencodeAttach, opencodeArgv, etimeMs, pickOpenCode, openCodeLabel, quotePaste, piArgv, piFolder, piStartMs, cursorFolder, cursorStore, cursorArgv, cursorRoots, MARKS, agyBrain, agyArgv, agyFile, UNREAD, unreadOf } from "./harness.js";
import {
  keyAction, ringKey, nextStop, keyInstaller, alpha, spans, around, langFor, clipPrompt, wrappedLines, dayKey, dayLabel, dayParts, jumpTarget, ledgerKey, TRAJ_MAX,
  rowLines, flattenMd, searchPreview, rowShape, rowTextWidth, replyWidth, readWidth, readType, bubbleMax, ROW, senderLabel, senderParts, senderOrigin, senderIcon, kindWords, noticeTurn, isShown, agentReplied, countLabel,
  focusTarget, contrast, labelColor, matchFill, middle, commandColor, clipYou, promptMd, promptLinks, linkLineRows, promptParts, hyphenBreaks, breakSpans, HYPHEN_BREAK, linkify, escapeMd,
  quoteText, inReply, atLeast, quoteForeground, canQuote, QUOTE_WAIT, QUOTE_LONG, parseRemote, repoFits, actsLayout, stripLayout, boxHit, infoBox, ICON_BOX, QUOTE_INSET, cardLabelColor, bandFill, toastStyle, floatStyle, toastTone, TOAST_TONES, over, bubbleStyle, bubbleValue, BUBBLES,
  thumbSize, tileRow, TILE_GAP, mdPreview, mdChunks, escapeDollars, cutMd, rowHeight, pinColumn, PIN_COL, PIN_SPLIT_MIN, galleryBox, headerButtonWidth, fitWidth, columnWidth, columnStep, STEPS, railLook, columnResize, PIN_STEP, PIN_ROW, pinRowShape, pinPromptText, trajColumn, trajFit, TERM_KEEP, TRAJ_MIN,
  REWRAP_PAUSE_MS, resizing, keySheet, modKeys, fitHints, statusGroups, agentState, linkPieces, outlineText, outlineHeight, outlineNumW, VIEWER, viewerLayout, viewerKey, labelPieces, replyBlocks, replyScroll, cardKey, cardMarks, cardScroll, cardReveal, fencedBlock, mix, RAIL, railWindow, railSwell, railDay, toolKind, groupText, KIND_ICON, callTime, outLines, outHeight, outLang, callText, shortPaths, OUT, splitTables, tableNeed, tableCells, htmlChunks, MONO_EM, cutPath, wrapCap, codeRows, railRoom, landPlan, landExact, listOffset, scrollPos, placeAt, anchorPlan, pasteLabel, weightLine, weightFor, weightNear, pairEvent, pairAlone, pinFit, weightHerdr, rowEvent, closeWeights, rowSolve, capList, LIST_MAX, RowWindow, TURN_KINDS, turnsIn,
} from "./ui.js";
import { openLines, openCounts, newestPrompt, figRuns, NAMES_KEY, canRename, paneTitle, nameStep, commandTaker, commandName, openerSelf, openerPlan, aloneColumn, TO_CHAT } from "./ui.js";
import { chartModel, CHART } from "./chart.js";
import { BURN } from "./core/burn.js";
import { maybe, paintKit, ICON, TOP_BAND, CARD_BAR_W, CARD_KEYS, PANE_FRAME, tilde, now } from "./shared.js";
import { CardMethods, CardParts, RULE_FIELDS, SENDER_FIELDS, SENDER_TYPES, fieldTag } from "./card.js";
import { TrajViewMethods } from "./trajview.js";
import { HoldMethods } from "./hold.js";
import { DockMethods } from "./dock.js";
import { TabViewMethods } from "./tabview.js";
import { hash } from "./core/ids.js";
import { PIN_LIMIT, turnIds, turnId, parsePins, pinsText, mergeDirty, seenOf, newPin, pinState, partOf, partKeys, NOT_A_PLACE, placeAtTop, placeItem, byTime, pinName } from "./pins.js";
import { DEFAULTS, RANGES, LOOK, parseSettings, parseExtras, parseQuoteKey, parseLinks, parseSenders, checkSender, ruleFault, templateHost, MAX_RULES, LINK_TEMPLATES, LINK_TYPES, DESCRIPTION_MAX, defaultLinks, settingsText, settingsDir, settingsPath, saveSettings, pinsPath, savePinsText, writable, NOT_SAVED, adoptPrevious, behindLook } from "./settings.js";
import { edgeStrip, edgeMove, edgeUp, edgeDebug } from "./detail-edge.js";
import { MOD } from "./name.js";
import { needleOf, laterRepeats, hiddenRepeat, newSearch, searchSlice, rowCells, typed, rowReader, scrollOf, linesTo, jumpTold, TOLD_MS, JUMP_MS, JUMP_SLICE_MS } from "./termjump.js";
import {
  LEDGER_ROW, LEDGER_HEAD, LEDGER_FILTERS, LEDGER_KINDS, ledgerTurn, headParts, ledgerTotals, barFrac, coarse, rowTimes, trajCompact, compactRow, COMPACT_PAD, HEAD_ICON_MIN,
  WIDE_MIN, trajInks, SUB_ALPHA, ALL_ROWS, filterRows, filterButtons, toggleFilter, ledgerStatus, detailOf, turnRunning, slantPoints, sessionHasEnds,
  BAR_W, BAR_H, BAR_SLANT, trajLayout, rowsLeft, ledgerItems, ledgerJoin, readingTurn, agentWritesEnds, startCol, stopSign, lastSeen, STOP_QUIET_MS, rowNear,
} from "./ledger.js";
import { scriptPage, serverPage, msgRows, outWhole } from "./pages.js";
import { pageTick, pageNow, pageBusy, pageWindow, pageReport, dropPages, copyWhole, copyNow, msgOf } from "./pagepane.js";
import { cdNamed, cdRow, cdTip, rowWords, rowCols, callView, tabLabels, TAB_NAMES, TABS_TIGHT_W, sheetTab, tabsExtra, detailButtons, dollarRows, dollarText, bodyState, callHead, callState, titleCut, DETAIL_FIGS_MIN } from "./detail.js";
import { seekArgs, thinkArgs, thinkingFromWire, PROMPT_HEAD } from "./core/thinking.js";
import { stepsFromWire } from "./core/steps.js";
import {
  timelineHit, tlBox, tornPoints, polyRows, tlStrip, hatchLines, tlNumbers, tlBar, tlOver, tlRow, tlPathOf, tlDraw, TL_MADE,
  TL_LANES, TL_MIN_W, TL_H, TL_GUT, TL_AX, TL_TK, TL_LT, TL_LANE, TL_PT, TL_ROWS_MIN,
} from "./timeline.js";
import { VERSION, versionLine, parseBuild } from "./version.js";
// build.js, what install.sh found (version.js). A dynamic import, so a copy whose build.js
// is missing or does not parse still loads; the version line then says the commit is not
// known. It settles long before anyone opens the settings card.
let built = null;
import("./build.js")
  .then((m) => { built = parseBuild(m?.BUILD) ? m.BUILD : null; })
  .catch(() => { built = null; });
import { isDiagram, drawDiagram } from "./diagram.js";
import { BUDGET, GHOST_MS, TIGHT_CHUNK, TRIM_TO, PANE_WEIGHT, measure, sessionBytes, forgetSize, startOf, lookOf, openLook, dropLook, oldLook, lookRest, lookDue, trim, shiftKey, tailOf, droppedOf, countsBefore, isPrompt, idsBefore, gut, joinWindow, leaveWindow, windowBytes, windowRows, rowsRoom, makeRoom, fits, noteFile, forgetFile, fileBytes, releaseOlder, sweepGhosts, takeRead, holdRead, dropRead, windowState, pruneWindow,
  holdSession, letSession, heldElsewhere, isShared, VIEW_WEIGHT, sharers, chatHolds, shareWeight, sharedBytes, claimRead, releaseRead, readerOf, holdersOf, memoryLine } from "./budget.js";
// A session read through a server opens at its end and the pane holds a window of it (endwin.js).
import { feedOk, feedOff, feedOf, feedReset, feedReady, feedTidy, feedStamp, feedWants, feedStale, feedAgents, feedRows, feedPull, feedLeft, feedKept, feedNote, isOld, oldParts, oldTurn, heldKey, goneKey, FEED_FAILS } from "./ledgerfeed.js";
import { firstKey, holds, placeOf, turnBy } from "./core/held.js";
import { FollowPace, notePull, partial, readDue } from "./farfollow.js";
import { OLDER_ROOM, winOf, forgetWin, endOk, reach, sideOn, canPage, letGo, endNote, numOf, shownNote, olderHits, olderHit, turnAt, catchUp, caughtUp, catching, tailShift, startTail, showTail, tailKept, tailable, renewOpen, renewIn, paneOpen, farAsk, farOk, FAR_MAX, paneCheck, paneDue } from "./endwin.js";
// A hot reload evaluates this module again in the same VM, beside the old one, and then
// replaces every copy: the copies it replaces give back what they hold now (budget.js).
releaseOlder();
// How often a read waiting for the window's turn (budget.js takeRead) asks again.
const READ_TURN_MS = 40;
// Every field of a pane that keeps a turn's key ("si:n", or a row or part key that holds one),
// which a trim moves with its turn (shiftKeys): "key", a key; "set", a Set of keys; "map", a Map
// by key; "editors", the code editors by key (one of a turn that went is let go); "rail", the
// rail's ticks ({ key, turn, ... }), as a new list (the old one may be a build's); a list of
// props, an object whose props hold keys (or lists of keys), gone when its first prop's turn
// went unless keep (the object still says something without its turn); an object of such
// props by name, an object holding objects of props (renderWant.scrollTo). lazy: not made by
// init(). A new field keyed by turn goes here or on TURN_KEYED_RESET: test/budget.test.js
// fails on a field that holds a key and is on neither. A person's text (pins, notes, what was
// copied) is on neither: a trim never drops it.
const TURN_KEYED = Object.freeze([
  ["sel", "key"], ["topKey", "key"], ["stay", ["key", "head"], { lazy: true }], ["winSeen", "key", { lazy: true }], ["placeBase", "key", { lazy: true }],
  ["pinVisit", "key"], ["pinAgain", "key"], ["tsel", "key"], ["tselAuto", "key"], ["selAuto", "key", { lazy: true }], ["tnewest", "key", { lazy: true }], ["tscrollTo", "key", { lazy: true }], ["ttop", "key", { lazy: true }], ["tback", ["key"], { lazy: true, keep: true }],
  ["textSel", "key", { lazy: true }], ["selecting", "key"],
  ["open", "set"], ["full", "set"], ["lineOpen", "set"], ["lineTouched", "set"], ["groupOpen", "set"], ["groupTouched", "set"],
  ["callOpen", "set"], ["callAll", "set"], ["codeDue", "set", { lazy: true }], ["liveCode", "set", { lazy: true }],
  ["mdBroken", "set", { lazy: true }],
  ["code", "editors"], ["cutRows", "map", { lazy: true }], ["railTurns", "rail", { lazy: true }],
  // The probe's measures, by part ("md:0:12:3"): a measure stays its turn's under the turn's new
  // number, so a page before or a trim measures no part again. (Left under its old key it
  // named another turn, whose text is another: every part held was measured again, 16 a frame.)
  ["meas", "map", { lazy: true }],
  ["scrollTo", ["key", "or", "head"], { lazy: true }], ["openWait", ["key"], { lazy: true }], ["pinResume", ["key", "part"]],
  ["outlineBack", ["sel", "top"]], ["flash", ["key"], { lazy: true }], ["railGrow", ["key"], { lazy: true }], ["selEditor", ["key"]],
  ["latestDue", ["sel"], { lazy: true, keep: true }], ["trajFrom", ["turn"], { lazy: true, keep: true }],
  ["findLand", ["sel"], { lazy: true, keep: true }], ["matchTop", ["key"], { lazy: true }],
  ["renderWant", { scrollTo: ["key", "or", "head"] }, { lazy: true }],
]);
// Fields keyed by turn that a trim does not move: it starts them over (guard, dropAnchor,
// dropBuilt), or they are built again from the rows (the trim starts a new build; the rows on
// screen until then are moved by shiftRows) or the pins, or checked against what they were
// made from (a signature, a version), or only read by the debug report, or a hover's.
const TURN_KEYED_RESET = Object.freeze([
  "capKey", "viewEndKey", "anchor", "rowsKey", "rowBuild", "rowJob", "win", "pinKeys", "pinTurns", "pinMemo", "pinMemoKey",
  "baseRows", "baseIndex", "baseSizes", "rowsMemo", "slotsMemo", "indexedRows", "fitKey", "capSpan", "capLaid", "countsKey", "countsMemo",
  "ledgerMemo", "selIdMemo", "selSent", "probeWalk", "probeTries", "measDrops", "dayOf", "keptBases", "cachedH",
  "tlModel", "tlJob", "tlKeep", "tlHatch", "fillMemo", "bubbleMemo", "mdMemo", "tableMemo", "outEds",
  "codeInfo", "landed", "diagramOpened", "outputOpened", "drawingRow", "drawError", "lastRange",
  "stickyShown", "stickyNow", "buildRail", "railMemo", "dayOfRows", "stickRows", "endRows", "endSlots", "endOpen", "staleRows", "buildStale", "hoverPin", "unpinDown", "railHover", "railQuiet", "railHeld",
  "dayAbove", "railSeen", "focusedEd", "ledgerShown", "ledgerJob", "tlFails", "shareSeen",
  "find", "found", "matchMemo", "dmsg",
]);

// The turn a list row belongs to, or null (a day band, the spacer, the tail).
const rowTurnKey = (r) => (r?.turn && r.si != null ? `${r.si}:${r.turn.n}` : null);
// The height of a step group's line and the gap above it, and of a call's row in an open
// group.
const GROUP_H = 22;
const STEP_GAP = 4;
const CALL_H = 20;
// Calls read for level 3 kept in memory at once (pruneCalls).
const CALLS_MAX = 800;
// The agents whose calls calls.sh reads.
const CALLS_READ = new Set(["claude", "codex", "pi", "opencode", "antigravity"]);
// The Trajectory detail's read (detailTick): a selection this long settled starts it, and a read
// marked waiting this long with no answer is asked again.
const DETAIL_SETTLE_MS = 150;
const DETAIL_WAIT_MS = 10000;
// calls.sh --detail prints no whole input for these: their Input tab shows the summary.
const NO_WHOLE = new Set(["opencode"]);
// Whether all is known of a call's whole input (its cache entry c): read, or not there. A tail
// read that found none settles nothing, as the input can be before the file's last part: one read
// of the whole file is due (miss "due"), and once it is made there is no second one (false).
const wholeKnown = (c, file) => NO_WHOLE.has(harnessOfFile(file)) || typeof c?.whole === "string" || (c?.whole === null && (c.miss ?? false) === false);
// Whether the detail has nothing to read for a call at a session version. A read that found
// nothing, or failed, waits for the session to move before another. miss is a number after a read
// of the whole file that failed: the version it failed at, which a later read by the Chat leaves.
const detailSettled = (c, file, version) => Boolean(c) && c.st !== "wait"
  && (c.st !== "ok" ? c.ver === version : typeof c.miss === "number" ? c.miss === version : wholeKnown(c, file) && (c.out != null || c.ver === version));
// A clear colour, for what a hover reveals.
const CLEAR = "#00000000";
// The Jump to latest pill's height and its gap over the footer.
const PILL_H = 28;
const PILL_GAP = 10;
const SCRIPT = (n) => `${appHome()}/mods/${MOD}/${n}`;
// One call's parts from calls.sh's lines (its in, out and, with --detail, whole lines), or null
// when none is that call's.
function callLines(stdout, id) {
  let c = null;
  for (const l of String(stdout ?? "").split("\n")) {
    let x = null;
    try { x = JSON.parse(l); } catch { continue; }
    if (!x || x.id !== id) continue;
    c ??= {};
    if (x.k === "in") Object.assign(c, { input: String(x.in ?? ""), inTs: x.ts ?? null });
    if (x.k === "out") Object.assign(c, { out: String(x.out ?? ""), err: x.err === true, lines: Number(x.lines) || 0, chars: Number.isInteger(x.chars) ? x.chars : null, outTs: x.ts ?? null, ms: Number.isFinite(x.ms) ? x.ms : null });
    if (x.k === "whole") Object.assign(c, { whole: String(x.in ?? ""), wholeLen: Number(x.len) || 0 });
  }
  return c;
}
// An agent's mark on its tile (MARKS in harness.js), size px square, or null for an agent
// with none. A one-colour mark is drawn white; a full-colour one as it is.
function mark(key, size) {
  const m = MARKS[key];
  if (!m) return null;
  const glyph = Math.round(size * (key === "claude" ? 0.7 : 0.75));
  return div().flex_none().size(size).rounded(Math.max(3, Math.round(size / 4))).bg(m.tile).flex().items_center().justify_center()
    .child(m.tint ? svg(ICON(m.icon)).size(glyph).text_color("#ffffff") : image(ICON(m.icon)).size(glyph));
}
// Pasted images, decoded by image.sh into the mod's data folder (kept across installs, never
// in the repo, trimmed to 200 MB). image() takes paths from the app home.
const IMG_DIR = `data/${MOD}/images`;
// A session on another machine: the agents whose images its session server gives
// (server/image.js), and how long a load that failed waits before it is tried again: 30 s, then
// twice as long each time, IMG_TRIES tries in all. After the last the tile keeps its note until
// the pane is opened again.
const IMG_SERVED = ["claude", "codex", "pi"];
const IMG_RETRY_MS = 30000;
const IMG_TRIES = 5;
const imgWait = (tries) => IMG_RETRY_MS * 2 ** Math.max(0, (tries ?? 1) - 1);
// Bytes per extractor call. A 6.7 MB busy transcript reads in 4 calls, so the header's
// percentage moves, and each call's parse and apply run in slices (read()).
// A read's first extractor call takes CHUNK, so the first figures (and the opening's newest
// prompt) come at once; each later call of that read takes twice the last, up to READ_CHUNK
// (2, 4, 8, 16 MiB), so a short session's bar still steps. A call starts about a dozen
// processes whatever its size, two thirds of a 2 MiB call's time, so fewer, larger calls read
// a long transcript several times as fast. A read of new bytes starts at CHUNK again.
const CHUNK = 2 * 1024 * 1024;
const READ_CHUNK = 16 * 1024 * 1024;
const SLICE_MS = 8; // synchronous work before read() yields to the app
// The opening (openGate): a pane whose list is ready within OPEN_QUIET_MS of its first draw
// goes straight to it, and paints nothing before; a longer one shows the loading state
// (openView). OPEN_PEEK: the bytes at the file's end a look reads for the newest prompt.
const OPEN_QUIET_MS = 300;
// The loading state's figures held at their peak (openInfo).
const OPEN_PEAKS = ["offset", "size", "turns", "prompts", "tools", "tokens"];
const OPEN_PEEK = 2 * 1024 * 1024;
// Reshaping collapsed rows (shape) in one draw: a change of Reply lines, Prompt lines, text
// size, the width or the search reshapes every row, and in a long session that ran past
// Herdr's time for a draw ("This view could not be re-rendered", interrupted). Past this
// many ms a row keeps the shape it had, and the next frame goes on (rows, render).
const SHAPE_MS = 12;
// Rows reshaped first, from the one at the top of the pane down, so what is on screen
// changes in the first frame.
const SHAPE_FIRST = 40;
// Turns at least this long (prompt and reply, in characters) teach the shaping rate (shapeLearn).
const SHAPE_LEARN = 4000;
// The hidden probe (probe) draws at most this many parts in one frame, nearest the top of
// the pane first. Opening the work of a turn with hundreds of steps put every interim text
// in one draw, and it ran past Herdr's time ("This view could not be re-rendered",
// interrupted). The rest are measured over the next frames.
const PROBE_MAX = 16;
// Rows probeDue looks at in one frame. With every part near the top measured, its walk went
// on to every row: 45 to 48 ms in one frame at 6,000 turns on the rig, after each rebuild.
// 300 rows took 7 to 8 ms there; the next frame goes on from there (probeWalk).
const PROBE_WALK = 300;
// Herdr stops a draw that runs past its time (about 50 ms) and keeps the last frame that
// worked, so a draw that never fits would leave the pane blank for good. A row whose draw was
// stopped is drawn plainly for CUT_MS (its Markdown as plain text), and
// blank if that is stopped too; the wait doubles each time, up to five minutes. A stopped
// render draws without reshaping or measuring for CUT_MS.
const CUT_MS = 5000;
// How soon a render Herdr stopped is asked for again, and how long a scroll to a place waits
// for the rows to be built and shaped before it goes ahead with the heights it has.
const CUT_WATCH_MS = 250;
// The 120 ms timer (fastTick) runs while the pane has something for it, and FAST_IDLE_MS after:
// a draw, a write to the session, a key, a click, a scroll, a draw another pane or the list
// asked for, a stopped draw to ask again, a Trajectory detail to read. Then it is cancelled, and
// the next of those starts it again (fastWake). The 1 s clock starts it too, for work that came
// with none of those, and starts another when the one it has went FAST_DEAD_MS with no run
// (asked for in a draw Herdr stopped, it may never run). On a Herdr whose timers give no handle
// to cancel, it never stops.
const FAST_MS = 120;
const FAST_IDLE_MS = 3000;
const FAST_DEAD_MS = 3 * FAST_MS;
// What a draw should cost. Reshaping and building rows share what the rest of the last draw
// left of it, each down to its floor, so a machine where the rest of a draw is slow does
// less of both per frame and stays clear of Herdr's 50 ms stop.
const FRAME_AIM_MS = 30;
const SHAPE_MIN_MS = 2;
const BUILD_MIN_MS = 3;
const SCROLL_WAIT_MS = 2000;
// While a place is held, the probe measures this many rows below the top row with the rows
// above it, and the rest of the rows below once it is let go.
const PROBE_NEAR = 24;
// Markdown split for TextView, kept for the texts drawn last (mdParts).
const MD_MEMO = 400;
// Rows can be rebuilt from inside a day band every BAND_MARK shown turns (keptFrom).
const BAND_MARK = 100;
// The first turn still open, or the number of turns when none is.
const firstOpen = (turns) => { const i = turns.findIndex((t) => !t.done); return i < 0 ? turns.length : i; };
// One slice of a rows build: past this, buildRows stops at the next turn and the next frame
// goes on (buildStep).
const BUILD_MS = 10;
// One slice of a search's count (findStep): past this it stops at the next turn and the next
// frame goes on. A draw has the rows' slice too, and Herdr gives a draw 50 ms.
const FIND_MS = 4;
// A session of at most this many turns, all of them held, is searched by the pane itself while
// typed words wait for its server (searchView), so its list filters as the reader types. 300
// turns take about 2 ms to look through with replies of 2 KB and 11 ms with 8 KB, one to three
// slices of FIND_MS for each letter; ten times as many would take a longer walk at each.
const SEARCH_HERE_MAX = 300;
// While the pane's width is changing (a drag), the column keeps the width it has and the
// turns are laid out again once the pane has been still for ui.js REWRAP_PAUSE_MS. A width
// change reshapes every turn and measures every reply again: at 2,000 turns that is 3.5 to
// 13 s of redraws on the rig, at every step of a drag.
// Column widths whose shapes, measures and kept rows stay with each turn and part, the
// last used first: a drag that ends at a width seen before lays out in a few frames.
const WIDTHS_KEPT = 3;
// Rows left unsized at the end of a build slice that are sized in it anyway (buildStep).
const SIZE_REST = 64;
// The hold (REWRAP_PAUSE_MS) is for a conversation whose last full re-wrap, at a column width
// not kept, took more than this much of the pane's own draw time; before one has finished,
// for one of more than HOLD_TURNS turns. A short one re-wraps at every step of a drag.
const HOLD_WORK_MS = 150;
const HOLD_TURNS = 500;
// The list ends in a blank row this tall. On screen, the view counts as at the bottom: new
// content then keeps it pinned there, as a chat does (stickToBottom).
const TAIL = 24;
// The list's window (ui.js RowWindow): Herdr's list takes at most LIST_MAX items (capList), and
// a long session has a row or more for each turn. Following, the window holds the newest
// slide - block to slide rows: past slide its start moves on a block. Up in the session its
// start stays and new rows join at its end until stop, then wait under a Show later item.
// Show earlier and Show later move it a block. max is capList's cap, the last guard.
const ROW_CAP = { slide: 9000, block: 1000, stop: 9900, max: LIST_MAX };
// The list's own items, which stand for no row of the session: the cut's key skips them.
const LIST_ITEMS = new Set(["gap", "spacer", "older", "newer", "tail", "capped", "capped-later"]);
// The keys that act on the selected turn, which bring the list's window back to it.
const SEL_KEYS = new Set(["prev", "next", "open", "pin", "copy", "select", "legend", "deeper", "shallower"]);
// A read with no heartbeat for this long was interrupted (watchRead). Every step between
// heartbeats is a slice of at most a few tens of ms, so 4 s is far past any real step.
const READ_STALL = 4000;
// The same while the read awaits the extractor: a slow call or a busy disk is not an
// interrupt, and the read then resumes at its offset (nothing was applied yet).
const EXEC_STALL = 30000;
// The same for a session on another machine: Herdr ends a call there itself, at 30 s, and one
// step can be several calls (a request made again, a machine asked for its hello). A slow or
// dropped link is that call's to report (unreached), not a read that stopped.
const REMOTE_STALL = 150000;
// The 1 s timer did not run for this long (the computer slept, the app was suspended):
// the read's clock starts again instead of the read being judged stalled.
const TICK_GAP = 3000;
const MAP_KEY = "threads.byTerminal";
// shared("threads.pinnedByTerminal"): terminal -> its Pinned pane (v), kept apart from the
// map above so Cmd-Shift-T still finds the main Threads pane.
const PIN_MAP_KEY = "threads.pinnedByTerminal";
// shared("threads.trajByTerminal"): terminal -> its Trajectory pane (y), kept apart the same way.
const TRAJ_MAP_KEY = "threads.trajByTerminal";
// shared("threads.turnSel"): terminal -> { key, id, by, at, pane }, the selected turn as the pane
// that last moved it wrote it ("chat" or "trajectory"), so the Chat and its Trajectory pane select
// the same turn (syncSel). id: the turn's stable id (core/ids.js), since a number (key) can be
// another turn after an update.
const SEL_KEY = "threads.turnSel";
// The Trajectory pane: split off the Chat from this width (narrower, y shows the Trajectory in
// the Chat's own pane), and given this px width.
const TRAJ_SPLIT_MIN = 480;
const TRAJ_COL = 560;
// The Trajectory split's room probe (settleTraj): the new pane's weight while it takes the
// row's room; the earliest its width is read (the width it was split at may come first, and
// Herdr had applied the weight by 300 ms on the rig); how long that width must hold still;
// and how long to wait before the split goes ahead unmeasured.
const ROOM_WEIGHT = 1000;
const ROOM_FIRST = 400;
const ROOM_STILL = 200;
const ROOM_WAIT = 1500;
// How long the Trajectory pane's width stays held (threads.trajWidth) after the probe ends: the
// fitted width's resize, and the pane measuring it.
const TRAJ_W_HOLD = 1500;
// syncSel: how long a loaded pane waits for a turn the other pane selected and it has not read
// yet, and how old an entry of a terminal may get before a write drops it.
const SEL_WAIT = 5000;
const DAY_MS = 86400000;
// In the Trajectory, the list's commands from keys.json move through the ledger; the others
// it does not mean do nothing there (ledgerAction).
const LEDGER_CMD = { prev: "lprev", next: "lnext", first: "lfirst", latest: "llast", open: "ldetail" };
// shared("threads.openAsk"): terminal -> { at }, the pane opener's ask of that terminal's Chat
// for the Inspector (initOpener, openAsked). A mod runs no mod command (test/readonly.test.js),
// and a shared value redraws every copy, so the Chat sees it at once. OPENER_WAIT_MS: how long
// the Chat then waits, for the opener's pane to close and the Chat to measure its width again
// (the opener may have been split off the Chat itself). An ask older than OPENER_ASK_MS is dropped.
const OPEN_ASK_KEY = "threads.openAsk";
const OPENER_WAIT_MS = 150;
const OPENER_ASK_MS = 5000;
// shared("threads.fit"): panes the launcher just opened, which size themselves to fitWidth once.
const FIT_KEY = "threads.fit";
// Each pane's measured width, so the Pinned column and its Threads pane can resize together.
const WIDTH_KEY = "threads.width";
// The Pinned column's width as the owner last left it, with - and = (a drag on its divider
// resizes Threads, ui.js columnResize) or any other way Herdr resizes it: { px }, Herdr's
// px size (the measured width and the frame). "hold" until a time: the pane's own resize
// (fitToReading) is under way and is not the owner's choice.
const PIN_W_KEY = "threads.pinWidth";
// The Trajectory pane's width as the owner last left it, kept the same way: { px }.
const TRAJ_W_KEY = "threads.trajWidth";
// The Pinned pair on weights (pairBegin), by terminal: { k, m, p, S } once the Chat
// and the column are both on weights (k the px a unit of weight gets in the row, m and p
// their widths as last seen, S the terminals' weights); { S, hold } while they are at px,
// with no new pair before hold. The column's pane makes and keeps it (pairPoll); either pane
// puts the pair back to px (pairPx).
const PAIR_KEY = "threads.pinPair";
// The row on weights while the Trajectory is open (rowPoll), by terminal: { k, S, ids, n }
// once the Chat, the Trajectory and the Pinned column when open are on weights (ids: their
// panes as { chat, traj, pin }, n their widths by pane, k and S as for the pair, so the
// terminals hold k S px); { S } otherwise, the terminals' weights kept for the next opening.
// The Chat makes and keeps it; the Trajectory and the column read it for - and =.
const ROW_KEY = "threads.row";
// By terminal, { ids, n, h, apart }: the Chat and the pane beside it, their widths and height as
// last seen side by side, and whether they were since seen one under the other (rowLearn).
// Under 200 bytes; one with none of its panes open goes at the next write.
const ROW_AT_KEY = "threads.rowAt";
// What two panes of one row may differ by in height: the focused pane's border may be thicker.
const APART_SLOP = 24;
// Panes of one column have one width.
const APART_ALIKE = 8;
// An even column of n: each is h / n high less its share of the frames, headers and gaps.
const APART_BAND = 60;
// What a new divider takes from the weight panes' room when a pane splits (Herdr's frame gap
// and its line, in design px, so the same at any zoom): about 8 px on the rig. The column's
// opening beside the Trajectory counts it before keeping the terminals' 200 px.
const SPLIT_GAP = 8;
// Both widths still this long before the pair is made or its weights brought up to date.
const PAIR_STILL_MS = 500;
// How long a close waits for the pane that takes the closed one's weight to measure wider
// before it asks its weights anyway (rowCloseStep).
const ROW_CLOSE_WAIT_MS = 400;
const DAY_STRIP = 32; // the Pinned view's strip above the list that shows the day while scrolling
// A character of a note row's 12 px text, rounded up (estimate "note"): 12 px text runs about 6 px a character.
const NOTE_CH = 7;
// The keys sheet's key column: wide enough for its widest row's chips (PgUp, PgDn, Space) on
// one line, in a pane at least KEYS_COL_MIN wide. A narrower pane keeps the narrow column,
// where those chips wrap, so the descriptions do not wrap more than they did.
const KEYS_COL = 128;
const KEYS_COL_NARROW = 92;
const KEYS_COL_MIN = 520;
// The card's one page: its sections in order, each with its rows in order (settingsRows draws
// each row from its key). Moving a row or renaming a section is a change to this list alone.
const CARD_SECTIONS = [
  ["Messages", ["textSize", "userColor", "truncate", "time"]],
  ["Agent messages", ["agents", "agentRail", "agentColor", "senderRules"]],
  ["Layout", ["railSide", "keyHints", "statusLine"]],
  ["Links and keys", ["linkRules", "quoteKey"]],
  ["File", ["file"]],
  ["Session server", ["serverLocal"]],
];
// A text button's size: the usual, and the card's, which is the height of its rows' controls.
const BUTTON = { h: 26, px: 9, gap: 5, icon: 13 };
// The settings the card's controls set, which Reset to defaults puts back. viewerReply is the
// image viewer's own switch (i), and quoteKey, links and senders are never reset.
// The status line's height (statusRow).
const STATUS_H = 24;
// The actions by which the reader moves the list or leaves the view (readerMoved): the moving
// keys (j, k, Home, End, the days, n and Shift n, Enter and the arrows into and out of a
// turn), the outline, the Pinned view, the Trajectory, the select mode, the Turn card, the
// search opened or closed, and Escape. Besides these, "go:" (a pin's jump), "pick:" (a session
// switch) and "search:" (a search set by command).
const READER_ACTIONS = new Set(["prev", "next", "first", "latest", "olderMatch", "newerMatch", "open", "jump", "prevDay", "nextDay",
  "outline", "outline:on", "outline:off", "pinned", "trajectory", "select", "legend", "deeper", "shallower", "filter", "escape"]);
// Enter and the steps: pressed while typed words wait to be asked for, they end the wait (searchNow).
const SEARCH_STEPS = new Set(["open", "prev", "next", "olderMatch", "newerMatch"]);
// The edge on the bubble of a message a sender rule matched (the designer's option 2, which
// the owner chose on 18 Nov): "dashed", a 1 px dashed line (bubbleEdge). "none" leaves the
// words "matched by rule" and the tag icon to mark it alone (option 1).
const RULE_EDGE = "dashed";
// The flash on a turn a jump lands on: accent at this strength, shown FLASH.AFTER ms after the
// jump (once its scroll is done) and faded out over FADE ms.
const FLASH = { ALPHA: 0.14, AFTER: 140, FADE: 1200 };
// The day pill over the list shows while you scroll, and goes this long after you stop.
const DAY_PILL_MS = 1500;
const PDAY_H = 30; // a day header in the Pinned view
// The Pinned heading's width: a 14 px pin, 6 px, and "Pinned" at 13.5 px semibold (about 46 px).
const PINNED_HEADING = 66;
// The header's state chip: its padding a side (the hover fill), and what its tooltip adds.
const STATE_PAD = 5;
const STATE_CLICK = "click to go to the terminal (t)";
const SELECT_CHARS = 60000; // of a reply in the Select text view
const SELECT_CHAR = 7.5; // px per character of the terminal font at 12.5 px
// Every agent Threads reads, for the notices that name them (one list, so a new agent is
// named everywhere at once).
const AGENT_NAMES = "Claude Code, Codex, OpenCode, Pi, Cursor or Antigravity";
const PROMPT_LINES = 3; // in the open card's YOU block (collapsed rows use the settings)
const PROMPT_CHARS = 600;
const FULL_PROMPT_CHARS = 200000; // of a prompt with Show all; a note says what is left out
const YOU_MAX = 420; // a whole prompt taller than this scrolls inside the YOU block
// The line of links under a coloured bubble (issue 116): its gap, line height and the width of
// a character of its 12 px text, for the estimate the probe then measures.
const YOU_LINK_GAP = 4;
const YOU_LINK_LINE = 18;
const DRAG_SLOP = 4; // design px a press may move and still be a click, not a text selection
// A press on a closed turn selects it at once and opens it this long after the release,
// unless a second press comes first: the first press of a double press (to select a word in
// the reply) must not open the turn, which would redraw the reply under the pointer as other
// views and send the second press to whatever text took its place (issue 131). A press only
// reports its click count, not where its text lies, so the mod cannot tell a press on the
// reply's words from one beside them.
const OPEN_WAIT_MS = 300;
const FULL_REPLY_CHARS = 200000; // of an open reply; a note under it says what is left out
const VIEWER_PROMPT = 8000; // characters of the prompt in the image viewer's panel
const LONG_REPLY = 1600; // characters past which an open reply ends in a Collapse (Esc) row
// px above a paragraph drawn as its own list item, and above a heading, as inside one block
// (measured against the same text drawn whole: 748 px and 748 px).
const visitNote = (search) => (search ? "Pinned, not in this search" : "Pinned, hidden agent message");
// Nothing inside the list scrolls on its own (the owner's choice A and B, 16 Nov): Herdr
// passes a wheel event on to the list after an inner box uses it, and a mod cannot stop that
// inside a list row. Code and a tool's output wrap; a code block shows CODE_LINES rows and a
// tool's output OUT.SHOW, then Show all, its own list item, opens the rest in place. An
// output longer than the panel holds (OUT.MAX lines) opens in a viewer outside the list.
const CODE_LINES = 12;
const CALL_LINE = 16; // a call's command, 12 px mono, one wrapped line
const CALL_LINES = 6; // a call's command wraps to at most this many lines
const SHOW_ALL_H = 26; // the Show all row under a code block or a tool's output
const LINE = 18; // one line of 13 px text in a box of that height (rows, code)
// gpui's default line height is about 1.618 times the text size: 21 px for 13 px TextView
// and plain text (the owner's screenshot measures 21.1). Estimates of such text use it.
const TV_LINE = 21;
// A code block's line: its 12 px editor at gpui's default of about 1.618 em is 19.4 px, so
// 20 px leaves a code block's last line whole. The block's box sets this line height for
// the editor to inherit; an editor that keeps its own shorter line leaves a few px of the
// box's own background below the code, never a cut line (R3-2).
const CODE_LINE = 20;
// The Updating line under a done turn while a background task has woken the agent.
const WAKE_H = 24;
const NOTE_LINE = 20; // the working card's 12 px note, set explicitly (about 1.618 em)
// Open-card parts whose text gpui wraps: drawn once more in a hidden probe, measured, and
// then given that height (measured()).
const PROBED = new Set(["you", "rhead", "md", "itext", "lhead", "latest", "noreply", "cmd"]);
const MD_CHAR = 6.1; // estimated width of a character of 13 px reply prose (scaled by charW())
// Where hlBlock cuts a line into words: after white space or a HYPHEN_BREAK.
const WORD_END = new RegExp(`(?<=[\\s${HYPHEN_BREAK}])`);
const YOU_CHAR = 6.2; // the same for the prompt, a little wider: the YOU block clips
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "nu", "pwsh", "login", "tcsh", "ksh"]);
// The rows a running turn can have under its own ("wrow" or "working"): its steps, and the answer
// it has given so far.
const LIVE_PARTS = new Set(["itext", "grp", "call", "cout", "oall", "wspin", "md", "codehead", "code", "codeall", "mview", "seltext", "fold"]);
const CARD = new Set(["head", "imgs", "you", "ustrip", "rhead", "itext", "grp", "call", "cout", "wspin", "noreply", "md", "codehead", "code", "fold", "lhead", "latest", "copy", "seltext", "resume"]);
const PREVIEW_CHARS = 1200; // of a prompt or reply, enough for any row's line limit
// The line limit of a collapsed row's prompt and reply when long messages are not shortened
// (truncate off, the default): no message reaches it, so nothing is cut.
const NO_CUT = 100000;
// Round 6: messages and replies in the system face while Herdr's interface font is its own
// Geist, on macOS, where gpui names that face SYSTEM_FACE; reply prose at READ_INK strength
// (opacity on its block, which TextView follows: 238 to 208 on graphite, tested on the rig).
const SYSTEM_FACE = ".SystemUIFont";
const READ_INK = 0.86;
const LATEST_LINES = 6;
// The most of a LATEST UPDATE drawn as Markdown, and the height of the note under it that
// says how much more there is.
const LATEST_MD = 12000;
const LATEST_NOTE = 20;

const base = (p) => (p ?? "").split("/").pop().replace(/^-/, "");
const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
const idOf = (p) => idOfFile(p);
// How long a pane followed by this computer's server waits for the push of a change it heard
// of before it asks for the turns itself (wsAwait).
const WS_OWED_MS = 500;
const POLL_MS = 3000; // how often a pane on Codex, OpenCode, Pi, Cursor or Antigravity looks for a new session
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
// One stderr line for a banner, with folders cut to the file name.
const clean = (s) => (s ?? "").trim().split("\n")[0].replace(/\/[^\s:'"]+/g, (p) => p.split("/").pop()).slice(0, 200);
const when = (ts) => (dayKey(ts) === dayKey(Date.now()) ? fmtTime(ts) : `${dayLabel(ts)} ${fmtTime(ts)}`);
// The terminal the keyboard is on, or null (on a mod's pane, or not known).
const focusedOn = () => { try { return focused()?.terminal ?? null; } catch { return null; } };
const readClip = (cx) => { try { return cx.read_from_clipboard?.() ?? ""; } catch { return ""; } };

// ---- launcher ---------------------------------------------------------------------------

// Returns a function that records the new pane once the split has applied, or null.
function launch() {
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane?.mod === MOD) {
    // Pressed on a Threads pane: go back to the terminal it reads.
    const term = Object.entries(shared(MAP_KEY) ?? {}).find(([, v]) => v.pane === pane.pane)?.[0]
      ?? Object.entries(shared(PIN_MAP_KEY) ?? {}).find(([, v]) => v.pane === pane.pane)?.[0]
      ?? Object.entries(shared(TRAJ_MAP_KEY) ?? {}).find(([, v]) => v.pane === pane.pane)?.[0];
    if (term && terminals().some((t) => t.address === term)) {
      // By pane id: pane.focus {terminal} prefers a layout block showing the terminal, which
      // may be outside this tab.
      const target = focusTarget(panes(), term, pane.tab);
      run("pane.focus", target ? { pane: target.pane } : { terminal: term });
    }
    return null;
  }
  if (!pane?.terminal) {
    notify({ title: "Agent Threads", body: `Focus a ${AGENT_NAMES} terminal first, then open Threads beside it.`, level: "warning", timeout: 4000 });
    return null;
  }
  const known = shared(MAP_KEY)?.[pane.terminal];
  if (known && panes().some((p) => p.pane === known.pane)) {
    run("pane.focus", { pane: known.pane });
    return null;
  }
  const before = new Set(panes().map((p) => p.pane));
  run("pane.split", { pane: pane.pane, direction: "right", mod: MOD, props: { terminal: pane.terminal } });
  return () => {
    const made = panes().find((p) => p.mod === MOD && !before.has(p.pane));
    if (!made) return false;
    remember(pane.terminal, made.pane);
    // The new pane sizes itself to the reading width once it knows its width (fitOnOpen).
    setShared(FIT_KEY, { ...(shared(FIT_KEY) ?? {}), [made.pane]: true });
    return true;
  };
}

// shared("threads.byTerminal"): terminal -> its Threads pane, so the launcher focuses an
// open one instead of splitting again, and a pane knows its own id. The Pinned and the
// Trajectory panes are kept in their own maps (PIN_MAP_KEY, TRAJ_MAP_KEY).
// extra: the rest of the entry, as the pane itself gives it ({ dock: "bottom" } for a bottom
// Trajectory, {} for any other; trajBottomId). With none (the Chat settling its split) an
// entry that already names this pane keeps the rest, so a dock the pane wrote first stands.
function remember(terminal, pane, key = MAP_KEY, extra = null) {
  const map = { ...(shared(key) ?? {}) };
  for (const [k, v] of Object.entries(map)) if (!panes().some((p) => p.pane === v.pane)) delete map[k];
  map[terminal] = extra ? { pane, ...extra } : map[terminal]?.pane === pane ? map[terminal] : { pane };
  setShared(key, map);
}

// ---- finding the session ----------------------------------------------------------------

// at: where the session is, { on, home } for another machine (its name and home there), or
// null for this computer. A test pane's claudeHome is this computer's, so it is not used there.
function paths(claudeHome, at = null) {
  const P = claudePaths(at?.home ?? home(), at ? null : claudeHome);
  P.show = (p) => p.replace(P.root, claudeHome ? "claude-home" : "~/.claude");
  return P;
}

// The mod's scripts' texts, read once from its own folder, and their hash (remote.js coreHash), which
// names the folder they are kept in on another machine. null while one cannot be read.
// Each file is hashed as its own read brings it, one after another: Herdr ends work that runs
// too long without a break, and all of them in one go came to that on a busy computer, where the
// pane then said "Reading" for good. Panes that ask at once share one read.
let coreTexts = null;
const coreRun = sharedRun(10000);
async function readCore() {
  return coreTexts ?? coreRun(async () => {
    const by = new Map();
    const h = hasher();
    for (const n of [...REMOTE_FILES].sort(hashOrder)) {
      const t = await readTextFile(SCRIPT(n)).catch(() => null);
      if (t == null) return null;
      by.set(n, t);
      h.add(n);
      h.add(t);
    }
    coreTexts = { texts: REMOTE_FILES.map((n) => [n, by.get(n)]), hash: h.hex() };
    return coreTexts;
  });
}
// One of the mod's scripts (locate.sh, core/opencode.sh) with its arguments, here or on the
// machine at names (at.dir: where its scripts are kept there, machineOf). A call that finds
// the scripts gone there (exit 127, or the shell naming the folder) has the machine asked
// again next time.
// A call there that cannot run (the machine went away) marks the lookup lost (at.lost, so
// resolve() says the machine can't be reached rather than that nothing was found) and forgets
// the machine. A script missing there (exit 127, or the shell naming the folder) has the next
// look write the scripts again, even with .hash in place.
// ms: how long Herdr lets the call run, for one that waits on purpose (its 30 s otherwise).
// tries: how many times a call that could not run is made before that, within AGAIN_SPAN_MS.
// keep: the machine is not forgotten then (rpcOn): a dropped link says nothing of what is there.
async function shOn(at, name, args, ms = null, tries = 1, keep = false) {
  let r;
  for (const t0 = Date.now(); !r; tries--) {
    try { r = await exec("sh", [`${at.dir}/${name}`, ...args], ms && at.on ? { on: at.on, timeout: ms } : onOpt(at.on)); }
    catch (e) {
      if (tries > 1 && Date.now() - t0 < AGAIN_SPAN_MS) continue;
      at.lost = true; at.why = errLine(e);
      if (keep) lostBecause(at.on, at.why); else forgetMachine(at.on, at.m);
      // A read this ends says the machine can't be reached (s.lost), as one that finds no machine.
      if (at.on && e && typeof e === "object") e.lost = { on: at.on, why: at.why, tries: null };
      throw e;
    }
    if (!r) break;
  }
  if (r && (r.code === 127 || String(r.stderr ?? "").includes(at.dir)) && forgetMachine(at.on, at.m)) rewrite().add(at.on);
  return r;
}
function runSh(at, name, args) {
  return at?.on ? shOn(at, name, args) : exec("sh", [SCRIPT(name), ...args]);
}

async function locate(at, ...args) {
  const r = await runSh(at, "locate.sh", args).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : null;
}

// An exec's options for machine on: none for this computer (null, its own session server).
const onOpt = (on) => (on ? { on } : undefined);
// What the window knows of another machine, by its name: hello's answer (core/remote.sh, sent
// as text since the scripts may not be there yet) with dir, the folder the scripts are kept in
// there, and ready, true once they are in place. A machine whose scripts are not there yet gets
// them in one exec (remote.js BOOT), once. Asked once for the window and again after MACHINE_MS
// or a call that found the scripts gone (forgetMachine); panes that ask meanwhile wait for the
// same answer. null when the machine could not be asked (not connected, or no answer), which is
// not kept, so the next look asks again.
const MACHINE_MS = 10 * 60 * 1000;
const machines = () => (windowState().machines ??= new Map());
// Why the last ask of a machine got no answer, in one line for the card (remoteEmpty): what
// Herdr said of the command (it took longer than its 30 s, the machine is not connected), or
// what the command itself ended with. Kept only to be shown: nothing decides by it, and the
// next ask is made whatever it says.
const lostWhy = () => (windowState().lostWhy ??= new Map());
const errLine = (e) => clean(String(e?.message ?? e ?? "")) || "the command failed with no message";
function lostBecause(on, why) { lostWhy().set(on, why); return null; }
// The card's last line: why, without the name of the command Herdr puts first, and how many times
// it was tried.
const lostFoot = (r) => {
  const name = ["hc exec: ", "hc: "].find((n) => r.why?.toLowerCase().startsWith(n) && r.why.length > n.length) ?? "";
  const why = r.why?.slice(name.length);
  return why ? `${why[0].toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? "" : "."}${r.tries > 1 ? ` Tried ${r.tries} times.` : ""}` : null;
};
// The error of a read whose machine gave no answer: "m1 can't be reached", with lost for the
// banner (on, why when the last ask said, and how many times the read asked).
const unreached = (on, tries = null) => Object.assign(new Error(`${on} can't be reached`), { lost: { on, why: lostWhy().get(on) ?? null, tries } });
// How long Herdr lets a call that waits on purpose run: its wait, and room for the call itself
// (Herdr's own 30 s would leave a 25 s wait 5 s to start, answer and come back).
const waitRoom = (ms) => ms + 30000;
// A lookup on another machine that could not run a command there is made again before the pane
// says so: LOST_TRIES lookups in all, LOST_WAIT_MS and twice that between them, and no new one
// once LOST_SPAN_MS have gone by (a command Herdr stopped at its 30 s is tried once more, not
// twice). A pane that says so looks again by itself, once each time (lostDue): at each turn of its
// 5 s timer for the first LOST_SOON_SPAN_MS, since a link that drops is mostly back in seconds and
// a call to a machine Herdr has no link to fails at once, then every LOST_AGAIN_MS.
const LOST_TRIES = 3;
const LOST_WAIT_MS = 500;
const LOST_SPAN_MS = 40000;
const LOST_AGAIN_MS = 30000;
// The longest wait before a read of a session on another machine that failed is made again. No
// follow is out meanwhile, and the server there forgets which transcripts are new 30 s after the
// last one (server/index.js WATCH_KEEP_MS), so it stays well under that.
const READ_AGAIN_MAX_MS = 10000;
const LOST_SOON_MS = 4000;
const LOST_SOON_SPAN_MS = 120000;
// Whether to ask a silent machine again now: at, the last ask; since, when it went silent.
const lostDue = (at, since) => Date.now() - (at ?? 0) >= (Date.now() - (since ?? 0) < LOST_SOON_SPAN_MS ? LOST_SOON_MS : LOST_AGAIN_MS);
// Forgets what the window knows of a machine, and says whether it did. With m, only when it still
// knows that answer: a call that failed on scripts since put back (by another call's look) does
// not undo that look, nor have the next one write them again.
function forgetMachine(on, m = null) {
  const was = machines().get(on);
  if (m && was && was.m !== m) return false;
  machines().delete(on);
  return true;
}
// The machines whose scripts a call found missing: their next look writes them all again.
const rewrite = () => (windowState().rewrite ??= new Set());
// How long Herdr lets the copy of the scripts to a machine run: half a megabyte where it cannot
// go packed, which a slow link does not carry in Herdr's own 30 s.
const BOOT_MS = 180000;
// hi: hello's answer, when a call already made has it (localWsInfo).
async function askMachine(on, hi = null) {
  const core = await readCore();
  const hello = core && (await readTextFile(SCRIPT("core/remote.sh")).catch(() => null));
  if (!hello) return lostBecause(on, "this computer could not read the mod's own scripts");
  let threw = null;
  // Another machine's session server is asked in the same call: a call is a round trip, a second
  // or more on a slow link.
  const r = hi ?? await exec("sh", ["-c", hello, "remote.sh", "hello", core.hash, ...(on ? [JSON.stringify(rpcReq("hello", { hash: core.hash }))] : [])], onOpt(on)).catch((e) => { threw = e; return null; });
  const m = parseHello(r?.code === 0 ? r.stdout : null);
  if (!m) return lostBecause(on, threw ? errLine(threw) : r?.code !== 0 ? `its first command ended with exit ${r?.code}${clean(r?.stderr) ? `: ${clean(r.stderr)}` : ""}` : "its first answer could not be read");
  lostWhy().delete(on);
  const dir = coreDir(m.home, core.hash);
  if (!m.ok) return { ...m, dir, ready: false };
  // This computer without the server's Node: no script is written here, no server asked.
  if (!on && !canServe(m)) return { ...m, dir, ready: false, server: false, serverWhy: noServeWhy(m) };
  let said = serverSaid(r.stdout);
  if (!m.hashOk || rewrite().has(on)) {
    said = [];
    // To another machine the scripts go packed, and as they are where they cannot be unpacked.
    const put = (args) => exec("sh", args, on ? { on, timeout: BOOT_MS } : undefined).catch((e) => { threw = e; return null; });
    const p = on ? await exec("sh", packArgs(core.texts)).catch(() => null) : null;
    const packed = p?.code === 0 ? packedBoot(dir, core.hash, p.stdout) : null;
    let b = packed ? await put(packed) : null;
    if (!threw && (!packed || b?.code === UNBOOT_NO)) b = await put(bootArgs(dir, core.hash, core.texts));
    // A copy that could not run is a machine that went away since its hello, not one that refuses.
    if (threw) return lostBecause(on, errLine(threw));
    if (b?.code !== 0) return { ...m, dir, ready: false, unwritable: true };
    rewrite().delete(on);
  }
  // This computer's server is asked for its WebSocket instead (localWsInfo).
  if (!on) return { ...m, dir, ready: true };
  return { ...m, dir, ready: true, ...(await helloServer(on, dir, core.hash, said)) };
}
// Whether the machine's session server answers (core/rpc.sh hello), once its scripts are in
// place: server true, or false with why (serverWhy): "no node" (exit 5), "old node" (exit 6),
// "no daemon" (exit 7), "no answer" (another failure), "version" (an answer of another protocol,
// or of another mod version's server). The pane says nothing of it either way: without a server,
// slice 1's reader runs as before. With none running (exit 7), the mod starts one as a terminal
// there (startServer) and asks again. Asked twice: a server that does not outlive a call (a new
// pid each time) holds no cursor from one call to the next, so it is "no daemon" too.
// On another machine one lost call says little of its server: a hello that could not run, or
// ended some other way, is made up to CALL_TRIES times, no new one once AGAIN_SPAN_MS have gone
// by, and Herdr lets each run HELLO_MS.
const CALL_TRIES = 3;
const AGAIN_SPAN_MS = 10000;
const HELLO_MS = 15000;
const SERVER_WHY = { 5: "no node", 6: "old node", 7: "no daemon" };
async function helloOnce(on, dir, hash) {
  let r = null;
  const t0 = Date.now();
  for (let n = 0; n < (on ? CALL_TRIES : 1) && r?.code !== 0 && !SERVER_WHY[r?.code] && Date.now() - t0 < AGAIN_SPAN_MS; n++)
    r = await exec("sh", [`${dir}/core/rpc.sh`, JSON.stringify(rpcReq("hello", { hash }))], on ? { on, timeout: HELLO_MS } : undefined).catch(() => null);
  return helloSaid(r, hash);
}
// What a hello's result says: { h } or { why, code }.
function helloSaid(r, hash) {
  if (r?.code !== 0) return { why: SERVER_WHY[r?.code] ?? "no answer", code: r?.code ?? null };
  const h = parseServerHello(r.stdout, hash);
  return h.ok ? { h } : { why: "version" };
}
async function helloServer(on, dir, hash, said = []) {
  const got = await askServer(on, dir, hash, said);
  if (!got.server) serverOff(on);
  return got;
}
// said: what it answered with the machine's own hello (serverSaid), where both asks were made
// there. An ask that ended some other way than with an answer is made again from here.
async function askServer(on, dir, hash, said = []) {
  const [first, second] = said.map((r) => helloSaid(r, hash)).map((x) => (x.why === "no answer" ? null : x));
  let one = first ?? (await helloOnce(on, dir, hash));
  let started = null;
  if (one.code === 7 && (started = await startServer(on, dir, hash))) one = started;
  if (!one.h) return { server: false, serverWhy: one.why };
  const two = first && !started ? (said.length > 1 ? (second ?? (await helloOnce(on, dir, hash))) : first) : await helloOnce(on, dir, hash);
  if (!two.h) return { server: false, serverWhy: two.why };
  if (two.h.pid !== one.h.pid || two.h.gen !== one.h.gen) return { server: false, serverWhy: "no daemon" };
  const h = two.h;
  // serverCaps: what that server can do, by op name (remote.js parseServerHello).
  return { server: true, serverWhy: null, serverGen: h.gen, serverPid: h.pid, serverNode: h.node, serverCaps: h.caps };
}
// A machine whose server gave no answer is read by slice 1's reader meanwhile, and its server is
// asked again after SERVER_AGAIN_MS, then twice as long each time, up to MACHINE_MS: in seconds
// after one lost call, seldom on a machine that keeps no server. off: how many times in a row,
// and when to ask next, by machine; a request the server answers ends it (rpcOn).
const SERVER_AGAIN_MS = 5000;
const serverOffs = () => (windowState().serverOffs ??= new Map());
function serverOff(on) {
  if (!on) return;
  const n = (serverOffs().get(on)?.n ?? 0) + 1;
  serverOffs().set(on, { n, at: Date.now() + Math.min(MACHINE_MS, SERVER_AGAIN_MS * 2 ** (n - 1)) });
}
// Whether machine on's server is to be asked again now: not one its Node cannot run, nor one of
// another version, which stay as they are until the machine's next look.
const serverDue = (on) => {
  const m = machines().get(on)?.m;
  return Boolean(on && m?.ready && m.server === false && !isNodeWhy(m.serverWhy) && m.serverWhy !== "version" && Date.now() >= (serverOffs().get(on)?.at ?? 0));
};
// Asks it, once for the window, and whether it answers now. The machine's answer takes it up.
async function serverAgain(on) {
  if (!serverDue(on)) return false;
  const m = machines().get(on).m;
  serverOffs().set(on, { n: serverOffs().get(on)?.n ?? 0, at: Date.now() + MACHINE_MS });
  const core = await readCore();
  if (!core) return false;
  const got = await helloServer(on, m.dir, core.hash);
  if (machines().get(on)?.m !== m) return false;
  Object.assign(m, got);
  return got.server;
}
// The session server's terminal on a machine: one name per mod version, which Herdr keeps
// unique among a machine's live terminals, so it is also the one-server lock.
const serverName = (hash) => `agent-threads-server-${String(hash).slice(0, 8)}`;
const SERVER_START_MS = 3000;
const SERVER_START_FAR_MS = 10000;
// Starts machine on's session server as a background Herdr terminal running core/rpc.sh
// --daemon (node on server/daemon.js, in the foreground: the terminal lives as long as the
// server, which ends after its idle time, and --rm then removes the terminal). Herdr's exec ends
// whatever a call leaves running, a terminal it keeps. A terminal listed by that name (another
// window starting it) is waited for, not started again, and so is a start Herdr refuses because
// the name is taken. One that has just ended stays listed a moment longer: once the list drops
// it, the server is started. Gives what the ask gave ({ h }) once one answers, within SERVER_START_MS (on another
// machine SERVER_START_FAR_MS: each hello crosses the network); false when the start fails or
// nothing answers in time. One start per machine at a time in a window. A Herdr
// mod has no setTimeout, so the hellos themselves (each one an exec) pace the wait. A hello that
// could not run at all ends at once, so a short sleep on this computer paces those: without it a
// dropped link gets hundreds of calls in the 10 s. ask: what asks whether it answers (wsOnce on
// this computer).
function startServer(on, dir, hash, ask = helloOnce) {
  const starts = (windowState().serverStarts ??= new Map());
  if (starts.has(on)) return starts.get(on);
  const p = startServerNow(on, dir, hash, ask).catch(() => false).finally(() => starts.delete(on));
  starts.set(on, p);
  return p;
}
async function startServerNow(on, dir, hash, ask) {
  const here = (t) => (on ? String(t.address ?? "").startsWith(`${on}/`) : !String(t.address ?? "").includes("/"));
  const listed = () => terminals().some((t) => t.name === serverName(hash) && here(t));
  let ran = false;
  for (const until = Date.now() + (on ? SERVER_START_FAR_MS : SERVER_START_MS); Date.now() < until;) {
    if (!ran && !listed()) {
      ran = true;
      if (!(await runServer(on, dir, hash))) return false;
    }
    const h = await ask(on, dir, hash);
    if (h.h || (h.why !== "no answer" && h.code !== 7)) return h.h ? h : false;
    if (on && h.code == null) await exec("sh", ["-c", "sleep 0.5"]).catch(() => null);
  }
  return false;
}
// Herdr-core's refusal of a name a live terminal on the machine has: its error kind name_taken,
// or its message "a live terminal is already named <name>".
const NAME_TAKEN = /\bname_taken\b|\balready named\b/i;
async function runServer(on, dir, hash) {
  const r = await hc(["run", ...(on ? ["--on", on] : []), "--bg", "--no-parent", "--rm", "--name", serverName(hash), "--json", "sh", `${dir}/core/rpc.sh`, "--daemon"]).catch(() => null);
  return r?.code === 0 || NAME_TAKEN.test(String(r?.stderr ?? ""));
}
// Whether sessions on machine on are read through its session server: its hello answered, and
// no call since found it gone.
function serverOn(on) {
  return machines().get(on)?.m?.server === true;
}
// One request to machine on's session server (core/rpc.sh): its ok, or a throw. A call that
// does not give a reply line (an exit other than 0, or a line that is not this protocol's) is
// made once more, and has the machine read by slice 1's reader if that one gives none either
// (serverOn false), until its server is asked again (serverAgain); an error reply
// throws with its code and its retry (no, later or restart; null from a server that does not
// say) and leaves the server on. owner: the pane the request is for, on this computer's link,
// which ends the pane's requests when it closes (wslink.js cancel). On another machine each
// request is a process of its own, and the server ends what that one asked when it goes away.
// A follow, or a read of the turns since a cursor, that could not run there goes on from that
// cursor once the machine answers, with no hello first: the cursor tells another server, and a
// server or scripts that are gone answer so (exit 7, 127).
async function rpcOn(on, op, fields, owner = null, ms = null) {
  if (!on) return localLinkOf().request(op, fields, null, owner);
  const at = await atOf(on);
  const follow = op === "follow";
  // A long reply comes packed where that machine can (core/rpc.sh -z). One this computer cannot
  // unpack is asked for again plain, and so is every one after it in this window; the same where
  // the script there takes one argument only (its exit 2), as one from before -z does.
  const send = async () => {
    const ask = (...z) => shOn(at, "core/rpc.sh", [JSON.stringify(rpcReq(op, fields)), ...z], ms, follow ? 1 : 2, follow || Boolean(fields.since));
    if (!PACK_OPS.has(op) || windowState().noPack) return ask();
    const r = await ask("-z");
    const args = r?.code === 0 ? packedArgs(r.stdout) : null;
    if (!args && r?.code !== 2) return r;
    const out = args && (await exec("sh", args).catch(() => null));
    if (out?.code === 0 && String(out.stdout).startsWith("{")) return { ...r, stdout: out.stdout };
    windowState().noPack = true;
    return ask();
  };
  const lineOf = (r) => {
    let j = null;
    if (r?.code === 0) { try { j = JSON.parse(String(r.stdout).trim()); } catch { j = null; } }
    return j && typeof j === "object" && j.v === SERVER_V && (j.ok || j.error) ? j : null;
  };
  let r = await send();
  // No server running there any more (its idle time ran out, or its terminal was ended): one
  // is started again as a terminal and the request sent once more.
  const hash = r?.code === 7 && at.m?.server ? (await readCore())?.hash : null;
  if (hash && (await startServer(on, at.dir, hash))) r = await send();
  let j = lineOf(r);
  if (!j && !SERVER_WHY[r?.code] && r?.code !== 127) j = lineOf((r = await send()));
  if (!j) {
    if (at.m?.server) { Object.assign(at.m, { server: false, serverWhy: SERVER_WHY[r?.code] ?? "no answer" }); serverOff(on); }
    throw new Error(`The session server on ${on} did not answer (exit ${r?.code}): ${clean(r?.stderr) || "no message"}`);
  }
  serverOffs().delete(on);
  if (j.error) throw Object.assign(new Error(`The session server on ${on} said ${j.error.code}: ${j.error.message}`), { code: j.error.code, retry: j.error.retry ?? null });
  return j.ok;
}
// Whether session s is searched by its server: read through one that answers now, to its end
// (not one shown by its tail). This computer's when its link is up and its hello has search.
const searchOn = (s) => Boolean(s.srv && s.loaded && !s.endTail && (s.on ? serverOn(s.on) : windowState().ws?.up && windowState().ws.can("search")));
// What machine on's session server can do, by op name (its hello's capabilities): this
// computer's from the window's link.
const capsOn = (on) => (on ? machines().get(on)?.m?.serverCaps : windowState().ws?.caps) ?? null;
// The state of a session a server's search result is for: the server's own, by the cursor of
// the pane's last read (a page of older turns put before the ones held changes nothing the
// server searched). With no cursor: its turns, the oldest turns let go of, and its version.
const searchStamp = (s) => `${s.turns.length}.${droppedOf(s)}.${s.version ?? 0}`;
// This computer's session server's host, port and token for the window's link (localsrv.js),
// asked afresh (its server started when none answers): null when there is none. A computer
// whose Node cannot run it is not asked again for an hour (setLocalNo).
// One call does it when the server runs (localsrv.js WS_FIRST): the hello the link then says over
// the socket shows the server and its version, and a server that does not outlive the call that
// started it closes the socket. The same call says hello where that is no answer, so scripts not
// in place, or a Node that cannot run the server, cost no call more.
async function localWsInfo() {
  forgetMachine(null);
  const core = await readCore();
  const hello = core && (await readTextFile(SCRIPT("core/remote.sh")).catch(() => null));
  if (!hello) return null;
  const r = await exec("sh", ["-c", rewrite().has(null) ? hello : WS_FIRST + hello, "remote.sh", "hello", core.hash]).catch(() => null);
  if (!r) return null;
  const info = parseWsInfo(r);
  if (info) return info;
  let dir = r.code === 7 ? String(r.stdout).trim() : null;
  if (!dir) {
    const m = await machineOf(null, r).catch(() => null);
    if (isNodeWhy(m?.serverWhy)) setLocalNo(m.serverWhy);
    if (!m?.ready) return null;
    dir = m.dir;
    const one = await wsOnce(null, dir);
    if (one.h || one.code !== 7) return one.h;
  }
  return (await startServer(null, dir, core.hash, wsOnce)).h ?? null;
}
// core/rpc.sh --ws on this computer, once, answered as helloOnce answers.
async function wsOnce(_on, dir) {
  const r = await shOn({ on: null, dir }, "core/rpc.sh", ["--ws"]).catch(() => null);
  return { h: parseWsInfo(r), why: SERVER_WHY[r?.code] ?? "no answer", code: r?.code ?? null };
}
// gpui-kit's WebSocket, loaded only once a link is opened (localsrv.js does without one).
const wsModule = () => import("websocket");
// Whether sessions on machine on (this computer: null) are read through its session server now.
const srvUp = (on) => (on ? serverOn(on) : windowState().ws?.up === true);
// The revision of detail that machine on's session server has, 0 where none is in use.
const detailRev = (on) => (srvUp(on) && Number((on ? machines().get(on)?.m?.serverCaps : windowState().ws?.caps)?.detail?.rev)) || 0;
// The revision of an op that machine on's session server has, 0 where none is in use or the
// server is from before the op.
// How long a request for a tab's read (thinking, steps) to another machine's server may take
// before its process is ended and the script reads instead.
const TAB_ASK_MS = 30000;
const serverRev = (on, op) => (srvUp(on) && Number((on ? machines().get(on)?.m?.serverCaps : windowState().ws?.caps)?.[op]?.rev)) || 0;
// A session's address in a request to the server: its file, harness, and for OpenCode its
// database and id.
function serverAddr(file) {
  const harness = harnessOfFile(file);
  return harness === "opencode" ? { file, harness, db: dbOfFile(file), oid: idOfFile(file) } : { file, harness };
}
async function machineOf(on, said = null) {
  const map = machines();
  const was = map.get(on);
  if (was && Date.now() - was.at < MACHINE_MS) return was.ask;
  const ask = askMachine(on, said);
  map.set(on, { ask, at: Date.now() });
  const m = await ask;
  const rec = map.get(on);
  if (rec?.ask === ask) { if (m) rec.m = m; else map.delete(on); }
  return m;
}

async function listFolder(at, dir) {
  const out = await locate(at, "list", dir);
  return (out ?? "").split("\n").filter(Boolean).map((l) => {
    const [mtime, size, ...rest] = l.split(" ");
    return { mtime: Number(mtime) * 1000, size: Number(size), path: rest.join(" ") };
  });
}

// A Codex session file's first line never changes: its folder, start and origin, by fileKey.
const codexMeta = new Map();

// The last write of each file, in ms, by path (locate.sh mtimes).
async function listMtimes(at, files) {
  const out = await locate(at, "mtimes", ...files);
  const m = new Map();
  for (const l of (out ?? "").split("\n")) {
    const at = l.indexOf(" ");
    if (at > 0) m.set(l.slice(at + 1), Number(l.slice(0, at)) * 1000);
  }
  return m;
}

async function heldIds(at, root, pid) {
  const out = await locate(at, "held", root, String(pid ?? ""));
  return new Set((out ?? "").split("\n").filter(Boolean));
}

// Terminal -> transcript, in this order:
// foreground pid -> <claude home>/sessions/<pid>.json, then --resume/--session-id in argv,
// then the transcripts for the folder (a guess, with up to five to choose from).
// A terminal on another machine ("m1/t4") is looked up the same way on that machine, and what
// is found carries its name (on).
async function resolve(address, claudeHome, current = null, shown = null, left = null) {
  const { on } = splitAddress(address);
  if (!on) return resolveOn(null, address, claudeHome, current, shown, left);
  if (!terminals().some((t) => t.address === address)) return { kind: "gone" };
  // Herdr is asked of the terminal while the machine is: neither needs the other's answer, and
  // each is a round trip.
  const get = hc(["get", address, "--json"]).then((r) => r, (e) => ({ threw: e }));
  const m = await machineOf(on);
  if (!m) return { kind: "remote", on, unreachable: true, why: lostWhy().get(on) ?? null };
  if (!m.ok) return { kind: "remote", on, missing: m.missing };
  if (!m.ready) return { kind: "remote", on, unwritable: true };
  const at = { on, home: m.home, dir: m.dir, m, get };
  // Without its answer the pane does not know what runs there: one that got lost on the way is
  // asked again, as any other lost call.
  const why = getLost(await get);
  if (why != null) return { kind: "remote", on, unreachable: true, why };
  const r = await resolveOn(at, address, claudeHome, current, shown, left);
  return at.lost ? { kind: "remote", on, unreachable: true, why: at.why ?? null } : { ...r, on };
}
// Why hc get gave no answer about a terminal on another machine, or null when it did. That there
// is no such terminal (not_found), or that hc does not take the command (exit 2), is an answer.
function getLost(r) {
  if (r?.threw) return errLine(r.threw);
  if (!r || r.code === 0 || r.code === 2) return null;
  // Read whole: clean cuts a long line, which is then no JSON.
  const said = String(r.stderr ?? "").trim() || String(r.stdout ?? "").trim();
  let error = null;
  try { error = JSON.parse(said).error; } catch { /* not its JSON */ }
  return error?.kind === "not_found" ? null : clean(error?.message) || clean(said) || `hc get ended with exit ${r.code}`;
}
// shown: the file of the session the pane shows now (current: its id). left: the file the pane
// left for it, when it came to it as a copy.
async function resolveOn(at, address, claudeHome, current, shown, left) {
  const term = terminals().find((t) => t.address === address);
  if (!term) return { kind: "gone" };
  const pane = panes().find((p) => p.terminal === address);
  const P = paths(claudeHome, at);
  const tried = {};
  let info = {};
  try { info = JSON.parse((await (at?.get ?? hc(["get", address, "--json"]))).stdout); } catch { /* keep going */ }
  const fg = info.foreground ?? {};
  const argv = fg.argv ?? [];
  const cmd = base(argv[0] ?? fg.name);
  const version = /^\d+\.\d+\.\d+/.test(fg.name ?? "") ? fg.name : null;
  const claude = cmd === "claude" || Boolean(version);
  const shell = SHELLS.has(cmd) || SHELLS.has(base(fg.name));
  const app = pane?.app === "claude-code";
  const program = pane?.program;
  // Amp: the pane knows it and does not read it (UNREAD says why).
  const unread = !claude && !app && !harnessOf(fg, pane) ? unreadOf(fg, pane) : null;
  if (unread) return { kind: "unsupported", name: UNREAD[unread].name, key: unread };
  if (!claude && !app && !harnessOf(fg, pane) && program?.agent && program.key !== "claude" && !shell)
    return { kind: "unsupported", name: program.name ?? cmd };
  const pid = fg.pid ?? null;
  const live = claude || app;
  const cwd = fg.cwd || pane?.cwd || term.cwd || null;
  // The process reports its real path (/private/tmp/x on macOS) while the terminal may
  // report the path it was opened with (/tmp/x); Claude names the folder after one of them.
  const cwds = [...new Set([fg.cwd, pane?.cwd, term.cwd, info.cwd].filter(Boolean)
    .flatMap((c) => [c, c.replace(/^\/private(?=\/(tmp|var|etc)\/)/, "")]))];
  const harness = harnessOf(fg, pane);
  if (harness === "codex") return resolveCodex(at, { argv, pid, cwd, cwds, cmd }, current);
  if (harness === "pi") return resolvePi(at, { argv, pid, cwd, cwds, cmd }, current);
  if (harness === "cursor") return resolveCursor(at, { argv, pid, cwd, cwds, cmd }, current);
  if (harness === "opencode") return resolveOpenCode(at, { argv, pid, cwd, cwds, cmd, title: info.title ?? pane?.title ?? term.title }, current);
  if (harness === "antigravity") return resolveAntigravity(at, { argv, pid, cwd, cmd });
  const who = { claude, live, pid, cwd };
  tried.program = { what: "Program in pane", detail: `${claude ? `claude${version ? ` ${version}` : ""}` : cmd || "?"}${pid ? ` · pid ${pid}` : ""}`, ok: claude };
  const fromArgv = argvSession(argv);
  tried.argv = {
    what: "Session id in arguments", ok: Boolean(fromArgv),
    detail: fromArgv ? fromArgv.slice(0, 8) : argv.includes("--fork-session") ? "--fork-session writes a new id" : "no --resume or --session-id",
  };
  let id = null;
  let via = null;
  let told = null;
  if (live && pid) {
    const path = P.record(pid);
    // A read there that cannot run marks the lookup lost (a missing file is null, not a failure).
    // There, its record, its transcript and that one's copy come in one call.
    if (at) told = sessionLines(await runSh(at, "locate.sh", ["session", P.root, String(pid)]).then((r) => (r.code === 0 ? r.stdout : null), () => null));
    const text = told ? told.text : at?.lost ? null : await (at ? readTextFile(path, { on: at.on }) : readTextFile(path)).catch((e) => { if (at) { at.lost = true; at.why = errLine(e); } return null; });
    id = recordSession(text);
    tried.record = { what: "Live session record", detail: `${P.show(path)}${id ? ` · ${id.slice(0, 8)}` : text == null ? " missing" : " names no session"}`, ok: Boolean(id) };
    if (id) via = "record";
  } else {
    tried.record = { what: "Live session record", detail: "no claude process to look up", ok: false };
  }
  if (!id && fromArgv) { id = fromArgv; via = "argv"; }
  // claude attach <id|name>: a background session (claude --bg), whose own record names it.
  const attach = claudeAttach(argv);
  if (!id && attach && cmd === "claude") {
    const sid = await locate(at, "claude-bg", P.sessions, attach);
    tried.attach = { what: "Background session it attached to", detail: sid ? sid.slice(0, 8) : `no claude --bg session ${attach}`, ok: Boolean(sid) };
    if (sid) { id = sid; via = "attach"; }
  }
  const order = () => ["program", "argv", "record", "attach", "copy", "file", "newest"].map((k) => tried[k]).filter(Boolean);
  if (id) {
    if (told?.id !== id) told = null;
    let file = told ? told.file : await locate(at, "find", P.root, id);
    if (file) {
      // Claude Code went on in a copy of the conversation under a new id (after a login to
      // another account), and its record can still name the id it left: the newest copy
      // written after that file, unless another live claude records it (issue 540).
      const copy = told ? told.copy : await locate(at, "copy", P.root, file, String(pid ?? ""));
      const recorded = id;
      if (copy) {
        tried.copy = { what: "Copy Claude Code went on in", detail: `${idOf(copy).slice(0, 8)} · the session record still names ${id.slice(0, 8)}`, ok: true };
        id = idOf(copy);
        file = copy;
      }
      // Another file than the one shown that went on from its end is its copy (copyOf): it takes
      // that session's place in the pane (adopt), where a /clear's new session follows it.
      const back = Boolean(shown && current && left && left === file && shown !== file);
      const moved = back || (shown && current && shown !== file && (await locate(at, "same-start", shown, file)));
      if (moved && !copy) tried.copy = back ? { what: "Session Claude Code went back to", detail: `${id.slice(0, 8)} · the pane left it for its copy`, ok: true } : { what: "Copy Claude Code went on in", detail: `${id.slice(0, 8)} · the session record names it`, ok: true };
      // copied: which of the two the lookup saw, for the debug report ("left": the record
      // still names the session Claude Code left; "named": it names the copy; "back": it names
      // the session the pane had left for a copy).
      return { kind: "found", id, file, via, ...who, guess: false, ...(moved ? { copyOf: current } : {}), ...(copy ? { copied: "left", leftId: recorded } : back ? { copied: "back" } : moved ? { copied: "named" } : {}), tried: order() };
    }
    tried.file = { what: "Transcript for that id", detail: `${id.slice(0, 8)}….jsonl not written yet`, ok: false };
    // A fresh claude writes its transcript with the first prompt.
    if (live) return { kind: "pending", id, via, ...who, tried: order(), watch: P.projects };
  }
  let choices = [];
  if (cwd) {
    let dir = null;
    for (const c of cwds) if (!dir) dir = await locate(at, "folder", P.projects, slug(c));
    for (const c of cwds) if (!dir) dir = await locate(at, "folder", P.projects, slug(c), JSON.stringify(c).slice(1, -1));
    const files = dir ? await listFolder(at, dir) : [];
    choices = candidates(files, files.length ? await heldIds(at, P.root, pid) : new Set(), 5);
    tried.newest = {
      what: "Newest transcript in project folder", ok: choices.length === 1,
      detail: !choices.length ? `none for ${tilde(cwd)}`
        : choices.length === 1 ? `${idOf(choices[0].path).slice(0, 8)} · modified ${when(choices[0].mtime)}`
          : `${choices.length} candidates in ${tilde(cwd)}, too close to call`,
    };
    if (choices.length && live)
      return { kind: "found", id: idOf(choices[0].path), file: choices[0].path, via: "cwd", ...who, guess: true, choices, tried: order() };
  } else {
    tried.newest = { what: "Newest transcript in project folder", detail: "the terminal reports no folder", ok: false };
  }
  return { kind: "none", ...who, tried: order(), choices };
}

// A Codex process keeps its session file open, which names it exactly (codex --no-daemon).
// Plain codex runs the session in Codex's app-server daemon, which holds the file instead
// (pickCodexDaemon). Codex writes no file until the first prompt, so a process with none is
// waiting for one.
async function resolveCodex(at, { argv, pid, cwd, cwds, cmd }, current) {
  const who = { harness: "codex", claude: false, live: true, pid, cwd };
  const program = { what: "Program in pane", detail: `${cmd}${pid ? ` · pid ${pid}` : ""}`, ok: true };
  const open = pid ? await locate(at, "codex-open", String(pid)) : null;
  const openStep = { what: "Session file the process has open", detail: open ? idOf(open).slice(0, 8) : "none", ok: Boolean(open) };
  if (open) return { kind: "found", id: idOf(open), file: open, via: "open file", ...who, guess: false, tried: [program, openStep] };
  const named = codexArgvSession(argv);
  if (named) {
    const file = await locate(at, "codex-find", named);
    if (file) return { kind: "found", id: named, file, via: "argv", ...who, guess: false, tried: [program, openStep] };
  }
  // The files Codex's app servers hold; each one's first line is read once (codexMeta).
  const paths = ((await locate(at, "codex-held")) ?? "").split("\n").filter(Boolean);
  const metaKey = (p) => fileKey(at?.on, p);
  const fresh = paths.filter((p) => !codexMeta.has(metaKey(p)));
  if (fresh.length) {
    for (const l of ((await locate(at, "codex-meta", ...fresh)) ?? "").split("\n")) {
      try { const m = JSON.parse(l); codexMeta.set(metaKey(m.path), m); } catch { /* not a line */ }
    }
    if (codexMeta.size > 500) for (const k of [...codexMeta.keys()].slice(0, 250)) codexMeta.delete(k);
  }
  const mtimes = paths.length ? await listMtimes(at, paths) : new Map();
  const held = paths.map((p) => codexMeta.get(metaKey(p))).filter(Boolean).map((m) => ({ ...m, mtime: mtimes.get(m.path) ?? m.mtime }));
  const age = pid ? etimeMs(await locate(at, "etime", String(pid))) : null;
  const where = cwds ?? [cwd].filter(Boolean);
  const resumed = (argv ?? []).includes("resume");
  const near = held.some((f) => where.includes(f.cwd));
  const peers = near && pid && cwd ? Number(await locate(at, "codex-peers", String(pid), cwd)) || 0 : 0;
  const pick = pickCodexDaemon(held, where, age == null ? null : Date.now() - age, { peers, current, resumed });
  const daemonStep = {
    what: "Session file the Codex daemon has open",
    detail: !pick.file ? "none yet" : `${idOf(pick.file).slice(0, 8)}${pick.choices.length ? ` · ${pick.choices.length} in this folder` : ""}${peers ? ` · ${plural(peers + 1, "Codex terminal")} here` : ""}`,
    ok: Boolean(pick.file),
  };
  const tried = [program, openStep, daemonStep];
  const choices = pick.choices.map((x) => ({ mtime: x.mtime, size: null, path: x.path }));
  if (pick.file) return { kind: "found", id: idOf(pick.file), file: pick.file, via: "daemon", ...who, guess: pick.guess, choices, tried };
  const watch = await locate(at, "codex-dir");
  return { kind: "pending", id: null, via: null, ...who, tried, watch };
}

// OpenCode records no process for a session, so the terminal title, its folder and its start time
// decide (pickOpenCode).
async function resolveOpenCode(at, { argv, pid, cwd, cwds, cmd, title }, current) {
  const who = { harness: "opencode", claude: false, live: true, pid, cwd };
  const program = { what: "Program in pane", detail: `${cmd}${pid ? ` · pid ${pid}` : ""}`, ok: true };
  const script = async (...args) => {
    const r = await runSh(at, "core/opencode.sh", args).catch(() => null);
    return r && r.code === 0 ? r.stdout.trim() : null;
  };
  const db = await script("db");
  if (!db) return { kind: "none", ...who, tried: [program, { what: "OpenCode's database", detail: "not found", ok: false }], choices: [] };
  // opencode attach <url>: the sessions are the server's, under --dir or the server's folder.
  const attach = opencodeAttach(argv);
  const tried = [program];
  if (attach) {
    const dir = attach.dir ?? (attach.local ? await script("server-dir", String(attach.port)) : null);
    tried.push({ what: "Folder of the OpenCode server", detail: dir ? tilde(dir) : attach.local ? "server not found" : `${attach.url} is on another machine`, ok: Boolean(dir) });
    if (dir) cwds = [dir, dir.replace(/^\/private(?=\/(tmp|var|etc)\/)/, ""), ...cwds];
  }
  const lines = (await script("sessions", db, ...cwds)) ?? "";
  const list = lines.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const age = pid ? etimeMs(await locate(at, "etime", String(pid))) : null;
  const peers = pid && cwd ? Number(await script("peers", String(pid), cwd)) || 0 : 0;
  const file = (id) => `${db}#${id}`;
  const pick = pickOpenCode(list, age == null ? null : Date.now() - age, peers, opencodeArgv(argv), current, title);
  const step = {
    what: "Sessions in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 12)}${peers ? ` · ${plural(peers + 1, "OpenCode terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = pick.choices.map((x) => ({ mtime: x.updated, size: null, path: file(x.id), label: openCodeLabel(x) }));
  tried.push(step);
  if (!pick.id) return { kind: "pending", id: null, via: null, ...who, tried, watch: dirname(db), choices };
  return { kind: "found", id: pick.id, file: file(pick.id), via: pick.via, ...who, guess: pick.guess, choices, tried };
}

// Pi keeps no session file open and records no process, so its sessions folder for the working
// directory, the process's start time and the command line decide, as for OpenCode
// (pickOpenCode). Pi writes only the session it is on, so a file's last write is when its last
// turn ran.
async function resolvePi(at, { argv, pid, cwd, cwds, cmd }, current) {
  const who = { harness: "pi", claude: false, live: true, pid, cwd };
  const program = { what: "Program in pane", detail: `${cmd}${pid ? ` · pid ${pid}` : ""}`, ok: true };
  const root = (await locate(at, "pi-dir")) ?? `${at?.home ?? home()}/.pi/agent/sessions`;
  const named = piArgv(argv);
  // --session <path>: that file. One not written yet reads as missing until it is.
  if (named.path)
    return { kind: "found", id: named.id, file: named.path, via: "argv", ...who, guess: false, tried: [program] };
  let dir = null;
  let files = [];
  for (const c of cwds) {
    if (files.length) break;
    dir = piFolder(root, c);
    files = (await listFolder(at, dir)).filter((f) => harnessOfFile(f.path) === "pi");
  }
  const list = files.map((f) => ({ id: idOfFile(f.path), path: f.path, created: piStartMs(f.path) ?? f.mtime, updated: f.mtime, busy: f.mtime }));
  const byId = named.id ? list.find((x) => x.id === named.id || x.id.startsWith(named.id)) : null;
  const age = pid ? etimeMs(await locate(at, "etime", String(pid))) : null;
  const peers = pid && cwd ? Number(await locate(at, "pi-peers", String(pid), cwd)) || 0 : 0;
  const pick = pickOpenCode(list, age == null ? null : Date.now() - age, peers, { id: byId?.id ?? null, cont: named.cont }, current, null);
  const step = {
    what: "Sessions in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 8)}${peers ? ` · ${plural(peers + 1, "Pi terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = await Promise.all(pick.choices.map(async (x) => ({ mtime: x.updated, size: null, path: x.path, label: (await locate(at, "pi-label", x.path)) || null })));
  const found = pick.id && list.find((x) => x.id === pick.id);
  // A fresh Pi writes its file with the first reply; the folder may not exist before then.
  if (!found) return { kind: "pending", id: null, via: null, ...who, tried: [program, step], watch: files.length ? dir : root, choices };
  return { kind: "found", id: found.id, file: found.path, via: pick.via, ...who, guess: pick.guess, choices, tried: [program, step] };
}

// A Cursor process keeps its chat's store open, and the store's path names the chat id; its
// transcript is written with the first reply, under Cursor's data folder (cursorRoots). Without that, --resume <id>,
// else the folder's newest transcript since the process started, as for Pi.
async function resolveCursor(at, { argv, pid, cwd, cwds, cmd }, current) {
  const who = { harness: "cursor", claude: false, live: true, pid, cwd };
  const program = { what: "Program in pane", detail: `${cmd}${pid ? ` · pid ${pid}` : ""}`, ok: true };
  const store = pid ? cursorStore(await locate(at, "cursor-open", String(pid))) : null;
  const openStep = { what: "Chat the process has open", detail: store ? store.id.slice(0, 8) : "none", ok: Boolean(store) };
  // The transcripts' folder first: a newer Cursor keeps the store elsewhere (cursorRoots).
  const roots = cursorRoots((await locate(at, "cursor-dir")) ?? `${at?.home ?? home()}/.cursor`, store);
  const data = roots[0];
  const named = cursorArgv(argv);
  const id = store?.id ?? named.id;
  if (id) {
    let file = null;
    for (const r of roots) if (!file) file = await locate(at, "cursor-find", r, id);
    const via = store ? "open file" : "argv";
    if (file) return { kind: "found", id, file, via, ...who, guess: false, tried: [program, openStep] };
    if (store) return { kind: "pending", id, via, ...who, tried: [program, openStep], watch: `${data}/projects` };
  }
  let dir = null;
  let files = [];
  for (const c of cwds) {
    if (files.length) break;
    dir = cursorFolder(data, c);
    const out = await locate(at, "cursor-list", dir);
    files = (out ?? "").split("\n").filter(Boolean).map((l) => {
      const [mtime, size, ...rest] = l.split(" ");
      return { mtime: Number(mtime) * 1000, size: Number(size), path: rest.join(" ") };
    });
  }
  const list = files.map((f) => ({ id: idOfFile(f.path), path: f.path, created: f.mtime, updated: f.mtime, busy: f.mtime }));
  const age = pid ? etimeMs(await locate(at, "etime", String(pid))) : null;
  const peers = pid && cwd ? Number(await locate(at, "cursor-peers", String(pid), cwd)) || 0 : 0;
  const pick = pickOpenCode(list, age == null ? null : Date.now() - age, peers, { id: null, cont: named.cont }, current, null);
  const step = {
    what: "Chats in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 8)}${peers ? ` · ${plural(peers + 1, "Cursor terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = await Promise.all(pick.choices.map(async (x) => ({ mtime: x.updated, size: null, path: x.path, label: (await locate(at, "cursor-label", x.path)) || null })));
  const found = pick.id && list.find((x) => x.id === pick.id);
  if (!found) return { kind: "pending", id: null, via: null, ...who, tried: [program, openStep, step], watch: files.length ? dir : `${data}/projects`, choices };
  return { kind: "found", id: found.id, file: found.path, via: pick.via, ...who, guess: pick.guess, choices, tried: [program, openStep, step] };
}

// An agy process keeps its conversation's folder open (<data>/brain/<id>), which names it
// exactly; its transcript is written with the first prompt. Else --conversation <id>.
async function resolveAntigravity(at, { argv, pid, cwd, cmd }) {
  const who = { harness: "antigravity", claude: false, live: true, pid, cwd };
  const program = { what: "Program in pane", detail: `${cmd}${pid ? ` · pid ${pid}` : ""}`, ok: true };
  const brain = pid ? agyBrain(await locate(at, "agy-open", String(pid))) : null;
  const openStep = { what: "Conversation the process has open", detail: brain ? brain.id.slice(0, 8) : "none yet", ok: Boolean(brain) };
  const data = brain?.data ?? (await locate(at, "agy-dir")) ?? `${at?.home ?? home()}/.gemini/antigravity-cli`;
  const id = brain?.id ?? agyArgv(argv).id;
  if (!id) return { kind: "pending", id: null, via: null, ...who, tried: [program, openStep], watch: `${data}/brain` };
  const file = agyFile(data, id);
  const via = brain ? "open file" : "argv";
  const written = (await listFolder(at, dirname(file))).some((f) => f.path.endsWith("/transcript_full.jsonl"));
  if (!written) return { kind: "pending", id, via, ...who, tried: [program, openStep], watch: `${data}/brain` };
  return { kind: "found", id, file, via, ...who, guess: false, tried: [program, openStep] };
}

// What a session's file takes to read one chunk.
function readArgs(file, offset, chunk) {
  const h = harnessOfFile(file);
  if (h === "opencode") return [SCRIPT("core/opencode.sh"), "read", dbOfFile(file), idOfFile(file), String(offset), String(chunk)];
  if (h === "codex" || h === "pi" || h === "cursor" || h === "antigravity") return [SCRIPT("core/extract.sh"), file, String(offset), String(chunk), h];
  return [SCRIPT("core/extract.sh"), file, String(offset), String(chunk)];
}
// The output ceiling of a read on another machine (extract.sh's sixth argument, opencode.sh
// read's fifth): Herdr brings back about 6 MiB from there, and past that the call fails whole.
const REMOTE_OUT = 4194304;
// How long a wait on another machine's session file runs before it is asked again
// (followRemote), in ms. Herdr's exec there allows longer.
const REMOTE_WAIT_MS = 25000;
// How often a remote OpenCode session (a database row, with no file to wait on) is read again.
const REMOTE_DB_MS = 3000;
// How long a turns request to a session server waits for the server's read to end, in ms: a
// large file answers with what it has so far, and the loading percentage moves (serverPull).
const SERVER_PULL_MS = 2000;
// A read whose session server stopped answering (read()).
const LOST = Symbol("lost");
// What wsTake answers for a push that ends where the pane already is: nothing to read.
const SAME = Symbol("same");
// What a pull into a copy answers when its server was replaced too: another copy (renew).
const AGAIN = Symbol("again");
// How long a read of this computer's server is out before a pane with turns says it is updating.
const CATCH_MS = 500;
// How many times a round of turns pages starts again from page 1 when the server refuses its
// next token (serverPull).
const ROUND_RESTARTS = 2;
// How many times a big turn that changed between two of its pieces is fetched again from the
// start before the read gives up (serverTurn).
const TURN_RESTARTS = 4;
// The same on another machine, as [script, ...arguments]: the harness always named, then the
// ceiling.
function remoteReadArgs(file, offset, chunk) {
  const h = harnessOfFile(file);
  if (h === "opencode") return ["core/opencode.sh", "read", dbOfFile(file), idOfFile(file), String(offset), String(chunk), String(REMOTE_OUT)];
  return ["core/extract.sh", file, String(offset), String(chunk), h, "", String(REMOTE_OUT)];
}
// Calls on another machine: at most this many ids a calls.sh job (each result is cut to 24,576
// characters, its input too: 40 x 2 x 24,576 is about 2 MiB before JSON escaping).
const REMOTE_CALLS = 40;
async function callsOn(on, args) {
  if (serverOn(on)) {
    try { return await serverCalls(on, args); } catch (e) { if (serverOn(on)) throw e; }
  }
  return shOn(await atOf(on), "core/calls.sh", args);
}
// The same through the machine's session server, as calls.sh's exec result: calls.sh's
// arguments ([--tail] [--detail] file harness ids...) as calls (20 ids a request) or detail
// (--detail, one id), each id the server could not fit in a reply asked again on its own, and
// the stdouts joined.
const SERVER_IDS = 20;
async function serverCalls(on, args) {
  const tail = args.includes("--tail");
  const detail = args.includes("--detail");
  const [file, harness, ...ids] = args.filter((a) => a !== "--tail" && a !== "--detail");
  // The session's address as every request names it: an OpenCode session by its database and id.
  const addr = { ...serverAddr(file), harness };
  const outs = [];
  let stderr = "";
  if (detail) {
    // The call's id goes as call: id is the request's own (server/protocol.js callOf).
    const r = await rpcOn(on, "detail", { ...addr, call: ids[0], tail });
    return { code: r.code, stdout: r.stdout, stderr: r.stderr ?? "" };
  }
  let todo = ids;
  let per = SERVER_IDS;
  while (todo.length) {
    const ask = todo.slice(0, per);
    const r = await rpcOn(on, "calls", { ...addr, ids: ask, tail });
    if (r.code !== 0) return { code: r.code, stdout: [...outs, r.stdout].join("\n"), stderr: r.stderr ?? "" };
    if (r.stdout) outs.push(r.stdout.replace(/\n$/, ""));
    stderr = r.stderr || stderr;
    // The ids left out are asked again, one a request once a request fitted none of them; an id
    // left out of a request of one fits in no reply, and is not asked again.
    const rest = Array.isArray(r.rest) && ask.length > 1 ? r.rest.filter((id) => ask.includes(id)) : [];
    if (rest.length === ask.length) per = 1;
    todo = [...rest, ...todo.slice(ask.length)];
  }
  return { code: 0, stdout: outs.join("\n"), stderr };
}
// One chunk of session s from offset: here, or on its machine (s.on).
function readChunk(s, offset, chunk) {
  return s.on ? readOn(s, offset, chunk) : exec("sh", readArgs(s.file, offset, chunk));
}
// Where calls on machine on run: its name, home, the scripts' folder there and the answer that
// folder came from; throws when the machine can't be reached or has no scripts in place.
async function atOf(on) {
  const m = await machineOf(on);
  if (!m?.ready) throw unreached(on);
  return { on, home: m.home, dir: m.dir, m };
}
async function readOn(s, offset, chunk) {
  const [script, ...args] = remoteReadArgs(s.file, offset, chunk);
  return shOn(await atOf(s.on), script, args);
}

// ---- the panel --------------------------------------------------------------------------

export default class Threads extends View {
  init(_p, cx) {
    const p = props() ?? _p ?? {};
    // A copy opened as the full-window image gallery (openGallery): it draws only that.
    if (p.gallery) { this.initGallery(p, cx); return; }
    // A copy opened as the output viewer (openOutput): it draws only that.
    if (p.output) { this.initOutput(p, cx); return; }
    if (p.overlay) {
      this.launcher = true;
      this.after(cx, 0, (cx) => {
        const record = launch();
        if (!record) return closeOverlay(p.overlay);
        let tries = 0;
        const again = (cx) => { if (record() || ++tries > 20) closeOverlay(p.overlay); else this.after(cx, 100, again); };
        again(cx);
      });
      return;
    }
    if ((p.open === "inspector" || p.open === "pinned") && !p.terminal) { this.initOpener(p, cx); return; }
    this.start(p, cx);
  }

  // ---- the pane opener (ui.js openerSelf, openerPlan) ----
  // A pane split off the focused pane to open the Inspector from anywhere. Until it knows its
  // own pane it draws nothing (a line after 1.5 s: with two such panes Herdr restored, only
  // the keyboard says which is which). Then: the terminal's Inspector is open, so focus it and
  // close; its Chat is open, so close, focus the Chat and ask it for the Inspector, as y does
  // there; or this pane is the Inspector, alone beside the terminal: it starts as the pane y
  // splits off, on that terminal (start), with alone set so it does not close with a Chat.
  // props().open "pinned" (the palette's Open Pinned): the terminal's Chat is asked for its
  // Pinned column, as v there; with no Chat this pane is the Chat, at the width Cmd-Shift-T
  // gives one, and opens the column once it has that width (openDue).
  initOpener(p, cx) {
    const want = p.open === "pinned" ? "pinned" : "inspector";
    this.launcher = true;
    this.opener = { at: Date.now(), want };
    const step = (cx) => {
      if (this.forgotten || !this.launcher) return;
      const maps = { byTerminal: shared(MAP_KEY), trajByTerminal: shared(TRAJ_MAP_KEY), pinnedByTerminal: shared(PIN_MAP_KEY) };
      // A pane another live copy holds. A copy a reload replaced beats no more (budget.js
      // sweepGhosts), so the entry it left does not keep its own pane from the copy after it.
      const now = Date.now();
      const held = new Set([...windowState().panes].filter((e) => e.pane && now - (e.beat ?? 0) <= GHOST_MS).map((e) => e.pane));
      // A restored pane is taken only once a fresh one would have been listed.
      const self = openerSelf({ panes: panes(), focused: focused()?.pane ?? null, ...maps, held, want });
      if (!self || (self.terminal && panes().find((x) => x.pane === self.pane)?.focused !== true && Date.now() - this.opener.at < 1000)) {
        if (!this.opener.lost && Date.now() - this.opener.at >= 1500) { this.opener.lost = true; cx.notify(); }
        this.after(cx, self ? 250 : 500, step);
        return;
      }
      const plan = self.terminal ? { do: want === "pinned" ? "chat" : "adopt", terminal: self.terminal } : openerPlan({ panes: panes(), self: self.pane, ...maps, want });
      if (plan.do === "chat") {
        this.launcher = false;
        this.opener = null;
        this.myPane = self.pane;
        remember(plan.terminal, self.pane, MAP_KEY, { opened: true });
        // Fresh from the split (not a pane Herdr restored): the reading width, then the column.
        if (!self.terminal) {
          setShared(FIT_KEY, { ...(shared(FIT_KEY) ?? {}), [self.pane]: true });
          this.openPin = Date.now();
        }
        this.start({ ...p, terminal: plan.terminal }, cx);
        if (this.mem) this.mem.pane = self.pane;
        cx.notify();
        return;
      }
      if (plan.do === "adopt") {
        this.launcher = false;
        this.opener = null;
        this.myPane = self.pane;
        remember(plan.terminal, self.pane, TRAJ_MAP_KEY, { alone: true });
        // Fresh from the split (not a pane Herdr restored): the kept width once its own is
        // known (aloneSize). The widths on the way there are not the owner's.
        if (!self.terminal) { this.aloneFit = true; this.dockNew = true; this.holdTrajWidth(5000); }
        this.start({ ...p, terminal: plan.terminal, view: "trajectory", alone: true }, cx);
        // Its pane in the window's registry now (findSelf skips a pane already known), so
        // another opener's copy does not take this pane too (openerSelf, held).
        if (this.mem) this.mem.pane = self.pane;
        cx.notify();
        return;
      }
      run("pane.close", { pane: self.pane });
      if (plan.do === "none") notify({ title: "Agent Threads", body: `Focus a ${AGENT_NAMES} terminal first, then open ${want === "pinned" ? "Pinned" : "the Inspector"} beside it.`, level: "info", timeout: 4000 });
      else run("pane.focus", { pane: plan.pane });
      if (plan.do === "ask") setShared(OPEN_ASK_KEY, { ...(shared(OPEN_ASK_KEY) ?? {}), [plan.terminal]: { at: Date.now(), ...(want === "pinned" ? { what: "pinned" } : {}) } });
    };
    this.after(cx, 0, step);
  }

  start(p, cx) {
    this.terminal = p?.terminal ?? null;
    this.pinned = p?.transcript ?? null;
    // props().transcriptOn: the machine the pinned transcript is on (null: this computer).
    this.pinnedOn = typeof p?.transcriptOn === "string" && p.transcriptOn ? p.transcriptOn : null;
    this.pinnedVia = "props";
    this.claudeHome = typeof p?.claudeHome === "string" && p.claudeHome.startsWith("/") ? p.claudeHome.replace(/\/+$/, "") : null;
    this.debug = Boolean(p?.debug);
    // props().view "pinned": this pane is the Pinned pane that v split off a Threads pane.
    // view is what the list shows: "all" turns, or the "pinned" ones (the Pinned pane, or
    // the switch in a pane too narrow to split).
    this.pinnedPane = p?.view === "pinned";
    this.view = this.pinnedPane ? "pinned" : "all";
    // props().view "trajectory": this pane is the Trajectory pane that y split off the Chat. It
    // shows the ledger (ledger.js) only, with its own list, and selects the turn the Chat
    // selects (syncSel). traj: the Trajectory shown in the Chat's own pane instead (y in a
    // pane too narrow to split), until y, Esc or its Chat button.
    this.trajPane = p?.view === "trajectory";
    this.traj = this.trajPane;
    // alone: the Inspector opened for a terminal with no Chat (initOpener). It stays when a
    // Chat that opened beside it later closes.
    this.alone = this.trajPane && p?.alone === true;
    // Its dock: props().dock "bottom", a pane along the bottom of the tab, under the Chat's
    // row; else "right", beside the Chat in its row. e moves it (dock.js).
    this.trajDock = this.trajPane && p?.dock === "bottom" ? "bottom" : "right";
    // props().move: this pane was opened by a dock move, which it carries out (dockTick).
    this.moveId = this.trajPane && typeof p?.move === "string" ? p.move : null;
    // settings.json "trajectory" (settings.js parseTrajectory): where y opens the Inspector
    // and the bottom dock's height, written by saveTraj.
    this.trajPrefs = { dock: "right", height: null };
    // The detail's width as the reader dragged it, by dock (settings.js parseDetailWidth), and
    // a drag of its edge while it is held (detail-edge.js).
    this.dkeep = null;
    this.ddrag = null;
    // The selected ledger row (a heading's key is its turn's; sel stays the turn that owns the
    // row), the filter buttons, and the detail: null until the person shows or hides it, so it
    // starts by the layout (closed under the ledger, open at its right from 900 px).
    this.tsel = null;
    this.tfilter = { ...ALL_ROWS };
    // The Trajectory follows the newest turn on its own (followTraj): tfollow, false once its reader
    // is away from its newest (they moved, and no layout has shown the list's end since), at the
    // newest otherwise; tnewest, the key of the newest turn heading it has seen. selAuto and
    // tselAuto: the turn the Chat's follow, or the row the Trajectory's own, selected, which the
    // other pane takes only when at its newest (syncSel).
    this.tselAuto = null;
    this.tdetail = null;
    // syncSel: this copy's own id in shared("threads.turnSel"), and whether this Chat's
    // Trajectory pane is open (the 1 s timer and openTraj set it).
    this.selId = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
    this.trajOpen = false;
    // Tests only, with debug: a pane width to lay out for when the window does not draw
    // (a window behind another never reports its size). Never set by the launcher.
    this.forcedWidth = this.debug && Number(p?.width) > 0 ? Number(p.width) : null;
    this.sessions = []; // oldest first; a new one starts after /clear or a restart
    this.res = { kind: "resolving" };
    this.sel = null; // key of the selected turn
    this.open = new Set(); // keys of expanded turns
    this.full = new Set(); // keys showing the whole prompt ("k") or an update ("l:k")
    this.selecting = null; // the open turn whose reply shows as selectable source
    this.selEditor = null; // { key, st, text }
    this.code = new Map(); // `${key}:${i}` -> { st: EditorState, or false when it could not be made, text }
    this.copied = null; // { id, at }
    this.toast = null;
    // Turns whose line is open (level 1): the steps and the numbers under it. A running turn's
    // line is open until the person opens or closes it (lineTouched); then their choice stays,
    // also after the turn ends. Open step groups (level 2), by "<turn>:<step>".
    this.lineOpen = new Set();
    this.lineTouched = new Set();
    this.groupOpen = new Set();
    // A running turn's subagent groups are open until the person opens or closes one
    // (groupTouched); then their choice stays, as with the work line.
    this.groupTouched = new Set();
    // Level 3: each call's input and output, read from the transcript when its group opens
    // (calls.sh) and kept in memory only, at most CALLS_MAX, by "<file>#<call id>". Calls
    // whose output box is open, and boxes showing every line, by "<turn>:<step>:<call>".
    this.calls = new Map();
    this.callOpen = new Set();
    this.callAll = new Set();
    this.query = "";
    this.filtering = false;
    this.choosing = false;
    this.width = this.forcedWidth ?? 380;
    this.listH = 0;
    this.anchorLift = 0;
    this.follow = true;
    this.seen = { turn: null, status: null };
    this.known = new Set();
    this.h = cx.focus_handle();
    cardKeys.ask(cx, "init");
    this.scroll = VirtualListScrollHandle.new();
    this.tscroll = VirtualListScrollHandle.new();
    // The settings card's scroll positions, one per page, which the arrows, j, k, Page Up,
    // Page Down, Space, Home and End move (cardScroll). Herdr 0.1.15 and newer; before that
    // the card scrolls with the wheel or trackpad only, and those keys do nothing on it.
    const scrollHandle = () => gpuiBase.ScrollHandle?.new?.() ?? null;
    this.cardScrolls = { main: scrollHandle(), links: scrollHandle(), senders: scrollHandle() };
    if (!this.cardScrolls.main || !this.cardScrolls.links || !this.cardScrolls.senders) this.cardScrolls = null;
    // The card's scrollbar is drawn all the time, so a card taller than its room shows there is
    // more below before anything scrolls. That needs Herdr's Scrollbar and its mode; without
    // them the scroll area's own bar shows while it scrolls.
    this.cardBar = Boolean(gpuiBase.Scrollbar?.vertical) && "mode" in div();
    this.input = InputState.new({ placeholder: "Filter turns, or #12 to jump" });
    this.input.on("change", (_e, cx) => { if (!this.searchSetting) this.readerMoved(); this.setQuery(this.input.value(), cx, !this.searchSetting); cx.notify(); });
    this.quoteInput = InputState.new({ placeholder: "", value: "q" });
    this.quoteInput.on("change", (_e, cx) => { this.quoteTyped(cx); cx.notify(); });
    this.quoteInput.on("focus", (_e, cx) => { this.fieldFocused = "quote"; cx.notify(); });
    this.quoteInput.on("blur", (_e, cx) => { if (this.fieldFocused === "quote") this.fieldFocused = null; cx.notify(); });
    // The rule editor's fields: the Link rules page's, and the Sender rules page's.
    const ruleInputs = (fields, kind) => {
      const out = {};
      for (const [k, , hint] of fields) {
        const tag = `${fieldTag(kind)}${k}`;
        const inp = InputState.new({ placeholder: hint, value: "" });
        inp.on("change", (_e, cx) => { this.ruleTyped(k, cx, kind); cx.notify(); });
        inp.on("focus", (_e, cx) => { this.fieldFocused = tag; this.ruleFieldTook(tag); cx.notify(); });
        inp.on("blur", (_e, cx) => { if (this.fieldFocused === tag) this.fieldFocused = null; this.ruleShow(k); cx.notify(); });
        inp.on("submit", (_e, cx) => { this.keepRule(cx); cx.notify(); });
        out[k] = inp;
      }
      return out;
    };
    this.ruleInputs = ruleInputs(RULE_FIELDS, "links");
    this.senderInputs = ruleInputs(SENDER_FIELDS, "senders");
    this.prefs = { ...DEFAULTS }; // settings.json, read below and watched
    this.prefsRaw = null; // the file's text as last read or written (null: no file)
    this.prefsError = null;
    this.settingsOpen = false;
    // The settings card's page ("main", "links" or "senders") and its rows' height as last drawn
    // ({ key, h }). Not saved. Each opening counts (cardOpens), so its scroll area is a new
    // one and it opens at the top.
    this.cardOpens = 0;
    this.setPage = "main";
    this.cardBody = null;
    // The card's quote key field: what was typed (null: nothing since it opened), and which
    // field has the keyboard ("quote" or null), so its letters are not the panel's keys.
    this.quoteDraft = null;
    this.fieldFocused = null;
    this.quoteFileNote = null;
    // The card's keys (issue 104): the control with the ring (its id, null: none), the order
    // it was last drawn in, and the order as the card draws it, [{ id, press, field }].
    this.cardRing = null;
    this.ringIds = [];
    this.cardStops = [];
    this.linkList = [];
    this.senderList = [];
    // The Link rules and Sender rules pages: the rule open in the editor (null: none), the
    // rule just deleted (for Undo), each with the kind of rule ("links" or "senders"), and
    // each kind's list just written (until the file shows it).
    this.ruleEdit = null;
    this.ruleUndo = null;
    this.rulesPending = { links: null, senders: null };
    this.lastFocus = null;
    this.quoteKey = "q"; // settings.json quoteKey
    // The window is not on screen (restCheck): no draws, reads or follows until it is.
    this.resting = false;
    this.build = undefined; // a stand-in for build.js in tests; undefined reads build.js (built)
    this.links = []; // compiled link rules (settings.js parseLinks)
    this.linksVer = 0;
    this.senders = []; // compiled sender rules (settings.js parseSenders)
    this.sendersVer = 0;
    // This pane's shapes of turns: shape() (key, memo, fast checks, those kept for other
    // looks), pinShape() and youMd(). Off the turn, per pane: panes in one window share their
    // turns (budget.js holdSession) and shape them at their own width and sender rules, so on
    // the turn two panes reshaped each other's turns on every draw, and a closed pane's shapes
    // stayed with the shared copy. Weak: a turn trimmed or let go takes its shapes with it.
    this.shapes = new WeakMap();
    this.pinShapes = new WeakMap();
    this.yous = new WeakMap();
    this.prefsNotes = []; // notes on quoteKey, link rules and sender rules
    this.quoting = null; // the quote press still being checked, one at a time
    this.lastQuote = null; // the last quote press, for the debug report (never its text)
    this.remote = { key: null, repo: null, owner: null, why: "not looked up" }; // F3.3
    this.pinStore = parsePins(null).store; // pins.json, read below and watched
    this.pinRaw = null; // the file's text as last read or written
    this.pinsError = null;
    this.pinVer = 0;
    this.pinDirty = new Map(); // session key -> edit number, until a save holds that edit
    this.pinEdits = 0;
    this.pinDueAt = null; // when a changed reading place is saved
    // The pins this pane made while their numbers were not known ("<session key> <pin id>"): null,
    // then { k, id, n } once the number is, until a save holds it.
    this.pinNums = new Map();
    this.pinUndo = []; // unpinned this pane's life, newest last
    this.pinVisit = null; // a pinned turn shown although the search or a setting hides it
    this.pinResume = null; // { key, part }: the "starts above" line a return put over a place
    this.pinAgain = null; // the turn a return just showed from its head, for a second press
    this.topKey = null; // the list item at the top of the pane
    this.bottomShown = true; // the list's last item is on screen
    // The list's window (ui.js RowWindow, winPlace), and capList's count of the draws it cut.
    this.win = new RowWindow({ ...ROW_CAP });
    this.capFired = 0;
    // The opening (openGate): its state while the pane's first session is read and its last
    // screenful measured, and the session list a list was last shown for.
    this.opening = null;
    this.shownList = null;
    this.bornAt = Date.now();
    // A turn or reply came in: "pending" until the next draw of the list says whether the end
    // is on screen (then false) or not (then true, the latest button's dot).
    this.unseen = false;
    this.keysOpen = false; // the ? sheet
    // i: the Turn card over the bottom of the pane, with the selected turn's numbers. It
    // follows the selection while open. Not saved.
    this.detailsOpen = false;
    // The closed pin whose row the pointer is on, by its key (pinHover), so the pane, not
    // gpui's hover style, decides which unpin button is drawn (pinButtons, unpinButton).
    this.hoverPin = null;
    // The last press-down on a row's unpin button: its pin's key and whether the button was
    // drawn in the frame the press landed on ({ key, drawn }), which its click goes by.
    this.unpinDown = null;
    // o: the outline, one row per turn ("line" items). outlineBack is where the list was
    // when it opened, for Esc. Not saved across restarts.
    this.outline = false;
    this.outlineBack = null;
    // The pane's height: null until it is measured (drawn as 600 px then), and 0 is a height.
    this.rootH = null;
    if (!this.terminal && !this.pinned) { this.res = { kind: "none", tried: [] }; return; }
    // This pane in the window's registry (budget.js): what it holds, its read's turn.
    this.mem = joinWindow(this, this.pinnedPane ? "pinned" : this.trajPane ? "trajectory" : "chat");
    this.commands(cx);
    this.loadPrefs(cx);
    this.readPins(cx);
    this.resolve(cx);
    // A dock move: the pane it opened runs its steps, and a Chat opened in the stead of the
    // one it closed takes that one's place.
    if (this.moveId) { const tick = (cx) => { this.dockTick(cx); if (!this.moveDone) this.after(cx, 150, tick); }; this.after(cx, 0, tick); }
    this.restoreKeep();
    // While the agent works, re-read every few seconds in case a folder event is missed.
    // While a session id has no transcript yet, look for it. Idle panes do nothing here.
    cx.timer.every(5000, (cx) => hostScope(() => {
      // Resting: what this would read is read once the window is on screen again (wake).
      if (this.forgotten || this.resting) return;
      // Not beside a follow that is out on another machine, but now and then (farfollow.js).
      if (this.status() === "working" && this.farDue()) { this.read(cx); cx.notify(); }
      if (this.res.kind === "pending" || this.res.pendingId) this.resolve(cx);
      // The session's machine could not be reached: asked again now and then, so the pane
      // comes back without a press on Retry.
      // A pane that kept its turns (lostNow) looks again the same way, and reads again when it
      // was the read that got no answer.
      if ((this.res.unreachable || this.lost) && lostDue(this.lostAt, this.lostSince)) this.resolve(cx);
      const lostRead = this.current()?.lost;
      if (lostRead && !this.reading && lostDue(lostRead.at, lostRead.since)) { lostRead.at = Date.now(); this.read(cx); }
      this.serverCheck(cx);
      // No folder watch for the settings (the folder could not be watched): read it here.
      if (this.prefsPoll) { this.readPrefs(cx); this.readPins(cx); }
    }));
    // The sticky day, a stopped draw and the other 120 ms work: fastTick, while there is any.
    this.fastWake(cx);
    // The running turn's clock, once a second while one is shown.
    cx.timer.every(1000, (cx) => hostScope(() => {
      if (this.forgotten) return;
      // This copy is alive; an earlier copy in this pane that a reload replaced lets go
      // (budget.js sweepGhosts), unless this timer itself was held up (a sleep).
      if (this.mem) { const at = Date.now(); if (this.lastTick == null || at - this.lastTick <= TICK_GAP) sweepGhosts(this.mem, at); this.mem.beat = at; pruneWindow(); }
      this.watchRead(cx);
      if (this.readHeld && !this.prefsLoaded) { this.prefsLate = true; this.read(cx); }
      // While the window is not on screen, only the beat above, a read already under way and a
      // pin save that is due go on.
      if (this.restCheck(cx)) {
        if (this.pinDueAt != null && Date.now() >= this.pinDueAt) this.savePins(cx);
        return;
      }
      this.fastWatch(cx);
      // Typed words whose timer Herdr refused, or whose wake was lost with a stopped draw.
      if (this.searchWait && now() - this.searchWait.at >= SEARCH_PAUSE_MS) this.searchNow(cx);
      this.farOut?.pace.tick();
      // This pane left a read to another pane on its session, which has stopped reading it (it
      // closed, or moved to another session) before the end: this one goes on from its offset.
      const fc = this.current();
      if (this.readFollowing && !this.reading && fc && !readerOf(fc)) {
        if (fc.loaded && !(fc.offset < fc.size)) this.readFollowing = false;
        else { this.read(cx); cx.notify(); }
      }
      this.poll(cx);
      // A backstop for the page before a session held by its end, when no draw asked.
      this.olderDue = false;
      try { this.olderCheck(cx); } catch { /* the next tick asks again */ }
      this.syncName(cx);
      this.flushCode(cx);
      if (this.pinDueAt != null && Date.now() >= this.pinDueAt) this.savePins(cx);
      // A running turn's clock, and the draw at which a still transcript becomes a sign that
      // the turn stopped (turnStopped), or stops being one: stopTick is what the last tick saw.
      // The first tick of a running turn counts as after one with no sign: a turn shown just
      // before its transcript has been still for the while has the sign by that tick, and
      // nothing else would ask for the draw.
      const stop = this.liveShown ? this.turnStopped() : null;
      if (this.liveShown && (["working", "blocked"].includes(this.status()) || (this.status() != null && !stop) || stop !== (this.stopTick ?? false))) cx.notify();
      this.stopTick = stop;
      // The other pane selected a turn (syncSel): show it.
      if (this.selMoved) { this.selMoved = false; cx.notify(); }
      // Past midnight, Today becomes Yesterday in the day bands and the Pinned view's headers.
      const today = dayKey(Date.now());
      if (this.today !== today) { const was = this.today; this.today = today; if (was) cx.notify(); }
      if (this.debug) this.report();
    }));
  }

  // The 120 ms timer's work. It answers whether it asked for a draw.
  fastTick(cx) {
    // Resting: nothing here but draws.
    if (this.forgotten || this.resting) return false;
    let asked = false;
    // A render Herdr stopped left renderOpen set (no timer runs during a render), and
    // Herdr asks for no render after it: ask for one. This timer is started outside any render
    // where it can be, since a timer asked for inside a stopped render may never run (fastWatch).
    if (this.cutPoke(cx)) asked = true;
    // The day pill goes DAY_PILL_MS after the last scroll.
    if (this.scrollSeenAt && Date.now() - this.scrollSeenAt >= DAY_PILL_MS) { this.scrollSeenAt = 0; this.stickyDue = true; }
    if (this.stickyDue) { this.stickyDue = false; cx.notify(); asked = true; }
    // Another pane read more of the session this one shows: draw it.
    // An open search is asked of the server again here too: this pane made no read to ask after.
    if (this.shareDue) { this.shareDue = false; if (this.query) this.askSearch(cx); cx.notify(); asked = true; }
    // The Trajectory detail's call, once its selection has settled (detailTick).
    this.detailTick(cx);
    this.thinkTick(cx);
    this.stepsTick(cx);
    return asked;
  }
  // A draw Herdr stopped is asked for again. From the 120 ms timer, and from the 1 s clock too
  // (fastWatch), since the timer in hand may be one the stopped draw asked for.
  cutPoke(cx) {
    if (!this.renderOpen || now() - (this.renderAt ?? 0) < CUT_WATCH_MS || now() - (this.cutPokeAt ?? 0) < CUT_WATCH_MS) return false;
    this.cutPokeAt = now();
    cx.notify();
    return true;
  }
  // Whether the 120 ms timer has work waiting: a draw to ask for, a day pill to take down, a
  // stopped draw, or a Trajectory detail still settling or being read.
  fastBusy() {
    if (this.renderOpen || this.scrollSeenAt || this.stickyDue || this.shareDue) return true;
    if (this.thinkBusy() || this.stepsBusy()) return true;
    const w = this.traj ? this.dwant : null;
    if (!w) return false;
    if (now() - w.at < DETAIL_SETTLE_MS + FAST_MS) return true;
    // Past the settle time, the detail is work until detailTick has read it and made its view
    // (the same test as there), so a timer Herdr refused to make is asked for again for it.
    const s = this.sessions[w.si];
    if (s?.file !== w.file || (s?.on ?? null) !== (w.on ?? null)) return false;
    const c = this.calls.get(w.key);
    if (!c || c.st === "wait") return true;
    // Its pages too (pagepane.js).
    return !detailSettled(c, w.file, s.version) || !c.view || pageBusy(this);
  }
  // Something happened in the pane: the 120 ms timer runs from now, for FAST_IDLE_MS at least.
  fastWake(cx) {
    // A pane that closed, or that a reload replaced, starts none (forget). Nor does a pane with
    // no terminal, which has no clock either (init): `herdr-app check` draws one such pane and
    // lets it go at once, and Herdr warns of each repeating timer that pane leaves behind.
    if (this.forgotten || this.closed || (!this.terminal && !this.pinned)) return;
    this.fastAt = now();
    // One in hand that has missed its runs (asked for in a draw Herdr stopped) is let go of.
    if (this.fast && now() - (this.fastBeat ?? 0) > FAST_DEAD_MS) this.fastStop();
    if (this.fast) return;
    // Kept only once Herdr has made it: a call Herdr refused (too many tasks), or a stop
    // before it answered, leaves none in hand, and the next need asks again.
    const mine = { h: null };
    try {
      mine.h = cx.timer.every(FAST_MS, (cx) => hostScope(() => {
        // One this pane let go of, or never took (a stop just after Herdr made it).
        if (this.fast !== mine) { mine.h?.cancel?.(); return; }
        // Closed meanwhile: its fields are gone, so nothing is read from them.
        if (this.forgotten || this.closed) { this.fastStop(); return; }
        this.fastBeat = now();
        if (this.fastTick(cx) || this.fastBusy()) { this.fastAt = now(); return; }
        if (this.forgotten || this.resting || now() - this.fastAt >= FAST_IDLE_MS) this.fastStop();
      })) ?? null;
    } catch (e) {
      console.log(`agent-threads: the 120 ms timer could not be started: ${e?.message ?? e}`);
      return;
    }
    this.fast = mine;
    this.fastBeat = now();
  }
  // The timer is cancelled where Herdr gave a handle that can; where it gave none, it runs on
  // as it always has.
  fastStop() {
    const f = this.fast;
    if (typeof f?.h?.cancel !== "function") return;
    this.fast = null;
    f.h.cancel();
  }
  // From the 1 s clock: the 120 ms timer is started for work that came with nothing that
  // starts it (another pane's read), and started again when the one in hand has missed its
  // runs. A stopped draw is asked for again from here as well, whatever the timer does.
  fastWatch(cx) {
    if (this.fast && now() - (this.fastBeat ?? 0) > FAST_DEAD_MS) this.fastStop();
    if (!this.fast && this.fastBusy()) this.fastWake(cx);
    this.cutPoke(cx);
  }

  // Whether the window is off screen now, and the change when it moved: resting tells the
  // window's server link to hold its pushes; waking catches up (wake). Run from the clock's
  // timer, which keeps running while the window is hidden, and woken early by a draw (render).
  restCheck(cx) {
    const rest = !windowShown();
    if (rest === this.resting) {
      // A link opened while the window was hidden, by a pane that had not rested yet (localLink),
      // rests with no pane to wake it: the window is on screen, so it is woken here.
      if (!rest && windowState().ws?.resting) this.wsRest(false);
      return rest;
    }
    this.resting = rest;
    if (rest) this.rests = (this.rests ?? 0) + 1;
    this.wsRest(rest);
    if (!rest) this.wake(cx);
    return rest;
  }
  wsRest(on) { windowState().ws?.rest(on); }
  // On screen again: one read from where the pane was (what was written meanwhile, a change a
  // watch or a follow reported while resting), the looks the clock skipped, and a draw.
  wake(cx) {
    if (this.forgotten) return;
    this.wokeAt = Date.now();
    this.fastWake(cx);
    // Typed words whose pause ended off screen (searchPause).
    this.searchNow(cx);
    if (this.current() && !this.reading) this.read(cx);
    if (this.lookDue) { this.lookDue = false; this.lookSoon(cx); }
    this.poll(cx);
    cx.notify();
  }

  // props().debug (tests only): what the pane shows, as data, in shared("threads.debug")
  // under its terminal (the Pinned pane under "<terminal>:pinned", so it never replaces the
  // Chat's entry), so a check can read it with no screenshot.
  report() {
    const s = this.current();
    if (s?.loaded && !this.renders) this.measure(); // render() measures when it draws
    // The Trajectory draws no Chat rows, so its report builds none (they cost a draw's time
    // in a long session); its part is traj.
    const rows = !this.traj && (this.res.kind === "found" || s) ? this.rows() : [];
    const snap = {
      pins: { list: this.pinnedAll().map((p) => ({ n: p.turn?.n ?? null, stored: p.pin.n, state: p.state, anchor: p.pin.anchor ?? null, text: p.pin.text })), top: this.topKey, view: this.view, pinnedPane: this.pinnedPane, rootH: Math.round(this.rootH), listH: Math.round(this.listH), visit: this.pinVisit, error: this.pinsError, undo: this.pinUndo.length },
      renders: this.renders ?? 0, me: this.myPane ?? null, props: Object.keys(props() ?? {}),
      traj: this.trajReport(),
      // Each fall back to px of the row with the Trajectory open (rowFell), and its reason.
      rowFalls: { n: this.rowFallN ?? 0, last: this.rowFalls ?? [] },
      // The list's window (winPlace), with the turns it leaves out on each side, and its last
      // guard (capList): the draws it cut and how many items the last one left out.
      window: this.winReport(), listCap: { max: this.win.cap.max, fired: this.capFired, cut: this.capCut ?? 0 },
      landed: this.landed ? { key: this.landed.key, j: this.landed.j, y: this.landed.y, lift: this.landed.lift ?? 0 } : null,
      outline: this.outlined(), outlineBack: this.outlineBack ? { sel: this.outlineBack.sel ?? null, top: this.outlineBack.top ?? null } : null,
      header: this.headerText(), state: this.agentStateNow()?.word ?? null, unseen: this.unseen, bottomShown: this.bottomShown, pill: this.pillShown(), follow: Boolean(this.follow), range: this.lastRange ?? null, keysOpen: this.keysOpen,
      res: { kind: this.res.kind, guess: Boolean(this.res.guess), ended: this.res.ended ?? null, endedAt: this.res.endedAt ?? null, choices: this.res.choices?.length ?? 0, pendingId: this.res.pendingId ?? null, via: this.res.via ?? null, copied: this.res.copied ?? null },
      // The moves to a copy Claude Code went on in (moveOn): how many, and what the last one's
      // lookup saw in the session record ("left", "named" or "back").
      copies: this.movedOn ?? null,
      banners: this.bannerTitles(),
      // The window's rests (restCheck): how many this pane took, when it last woke, and what the
      // window's server link held (every push held so far, and the last rest's).
      rest: { n: this.rests ?? 0, wokeAt: this.wokeAt ?? null, link: windowState().ws ? { held: windowState().ws.heldAll, last: windowState().ws.lastRest } : null },
      tried: (this.res.tried ?? []).map((x) => `${x.ok ? "ok" : "no"} ${x.what}: ${x.detail}`),
      sessions: this.sessions.map((x) => ({ id: x.id.slice(-4), turns: x.turns.length, loaded: Boolean(x.loaded), clearAt: x.clearAt, error: x.error ?? null, skipped: x.skipped ?? null, tail: tailOf(x) })),
      // The memory guard (budget.js): this pane's estimate and the window's, in MiB.
      guard: { pane: +((this.mem?.bytes ?? 0) / 1048576).toFixed(1), window: +(windowBytes() / 1048576).toFixed(1), budget: BUDGET / 1048576, refused: this.refusedNow(), holders: this.current() ? holdersOf(this.current()) : 0, reader: Boolean(this.current() && readerOf(this.current()) === this), releaseErrors: windowState().releaseErrors ?? 0, releaseError: windowState().releaseError ?? null },
      rows: rows.map((r) => `${r.kind}${r.turn ? `#${r.turn.n}` : ""}${r.kind === "divider" ? `:${dividerLabel(r.s)}` : ""}`),
      live: this.liveShown ? this.liveState(theme()).label : null, status: this.status(),
      sel: this.sel, query: this.query, count: this.filterCount(),
      code: [...(this.codeInfo ?? new Map()).values()], choosing: this.choosing, width: Math.round(this.width),
      widthSource: this.forcedWidth ? "props.width (debug)" : this.measuredWidth ? "measured" : "default (not drawn yet)",
      measuredWidth: this.measuredWidth ?? null, timing: this.timing ?? null, zoom: this.zoom(),
      // Round 3: each open-card part's estimate, measured height and list slot.
      parts: this.partReport(),
      // v1 feedback: what each row and card part shows, as text.
      detail: rows.map((r) => this.rowDetail(r)).filter(Boolean),
      counts: this.sessions.length ? this.counts() : null,
      headerButtons: this.headerButtons().map((b) => `${b[0]}${b[6] ? `[${b[6]}]` : ""}${b[5] != null ? `(${b[5]})` : ""}${b[4] ? ":on" : ""}${b[7] ? ":dot" : ""}${b[8] ? ":off" : ""}|${b[2]}`),
      headerLayout: this.headerLayout(), badgeTip: this.badgeTip(),
      settings: this.prefs, trajPrefs: this.trajPrefs, settingsError: this.prefsError, settingsOpen: this.settingsOpen, settingsCard: this.settingsOpen ? { page: this.setPage, body: this.cardBody, ring: this.cardRing, keys: cardKeys.answer, ...this.cardView() } : null, settingsFile: this.prefsRaw,
      settingsPath: tilde(this.prefsPath()), settingsPoll: Boolean(this.prefsPoll),
      footer: this.footerHints().map(([k, l]) => `${k} ${l}`),
      statusLine: this.statusShown() ? this.statusGroupsShown().map((g) => g.text) : null,
      keyboard: this.keyboardAt(), lastFocus: this.lastFocus, lastJump: this.lastJump ?? null, lastBarHit: this.lastBarHit ?? null, barGeom: this.barGeom(),
      toast: this.toast?.text ?? null,
      railJumpAt: this.railJumpAt ?? null, railShown: this.railShown(), listH: this.listH,
      // Where the pane has the list (listOff) and where Herdr says it is (listPos; null on a Herdr
      // with no read), and the same for the Trajectory's list (tpos).
      scroll: { off: Math.round((this.listOff ?? 0) * 10) / 10, pos: this.listPos ?? null, tpos: this.tpos ?? null, tasks: this.tasks ?? 0, tmoves: this.tmoves ?? 0, tend: this.tend ?? null, tfollow: this.tfollow ?? null },
      railCard: (() => { const k = this.railHover && this.railShown() ? this.railTicks().ticks.find((x) => x.key === this.railHover) : null; return k ? this.railCard(k) : null; })(),
      contrast: this.contrastList(),
      // Each theme's selected-turn fill and text-selection colour, for the highlight check.
      textSel: this.textSel ?? null, press: { moved: Math.round(this.pressMoved ?? 0), count: this.pressCount ?? 1 },
      selColors: themes().map((x) => ({ name: x.name, light: x.light, background: x.colors?.background, selected: x.colors?.selected, selection: x.colors?.selection })),
      // Round 2: the quote key, the last quote press (never its text), the link rules and
      // the repo they use.
      quoteKey: this.quoteKey, settingsNotes: this.prefsNotes, lastQuote: this.lastQuote,
      editorFocused: Boolean(this.editorFocused), panelFocused: this.panelFocused(), focusEvents: this.focusEvents ?? null,
      links: { count: this.linkCount ?? 0, valid: this.links.length, ver: this.linksVer, rules: this.links.map((r) => `${r.n} ${r.name}${r.repo ? " {repo}" : ""}`) },
      senders: { count: this.senderCount ?? 0, valid: this.senders.length, ver: this.sendersVer, rules: this.senders.map((r) => `${r.n} ${r.label}`) },
      repo: { repo: this.remote.repo, why: this.remote.why },
      settingsLine: this.settingsLine(),
      command: this.lastCommand ?? null,
      // perl was not found, so a character across a 4 KB piece of a line can show as U+FFFD.
      noPerl: Boolean(this.noPerl),
    };
    const text = JSON.stringify(snap);
    if (text === this.lastReport) return;
    this.lastReport = text;
    // Side panes read the same terminal as their Chat: each reports under its own key
    // ("<terminal>:pinned", "<terminal>:trajectory"), so the Chat's entry is never overwritten.
    const key = this.pinnedPane ? `${this.terminal}:pinned` : this.trajPane ? `${this.terminal}:trajectory` : this.terminal;
    setShared("threads.debug", { ...(shared("threads.debug") ?? {}), [key]: snap });
  }

  // One row or card part as text for the debug report: "turn#3 p2/r3 h89 cmd:/review-pr",
  // "turn#5 agent:hc:t7 review", "you#3 USER · COMMAND", "stats#3 … | cache read …".
  rowDetail(r) {
    const n = r.turn ? `#${r.turn.n}` : "";
    const who = r.turn?.agent ? ` agent:${r.turn.sender.kind}:${r.turn.sender.name ?? ""} lw${this.labelRoom(r.turn, rowTextWidth(this.width, true, this.prefs.textSize, this.chars()))} from:${senderOrigin(r.turn.sender)}` : "";
    switch (r.kind) {
      case "turn": case "wrow": {
        const sh = r.shape;
        if (r.compact) return `pin${n} ${r.pinNo} p${sh.p} h${sh.height}${r.fresh ? " new" : ""}${r.running ? " live" : ""} | ${sh.prompt.join(" ⏎ ")} | ${sh.reply}`;
        const pl = sh.kinds ? sh.prompt.map((l, i) => (sh.kinds[i] === "q" || sh.kinds[i] === "qonly" ? `▎${l}` : l)) : sh.prompt;
        return `${r.kind}${n} p${sh.p}/r${sh.r}${sh.q ? ` q${sh.q}` : ""}${sh.kinds?.[0] === "qonly" ? " qonly" : ""} h${sh.height}${sh.cmd ? ` cmd:${sh.cmd.name}` : ""}${who} | ${this.metaText(r.turn, r.kind === "wrow")} | ${sh.chip ? `[${sh.chip.label}] ` : ""}${pl.join(" ⏎ ")} | ${sh.reply.join(" ⏎ ")}`;
      }
      case "wtop": return `wtop${n} tiles ${r.turn.images.length} h${this.height(r)}`;
      case "afold": return `afold${n} ${r.fold}${r.open ? " open" : ""} ${senderLabel(r.turn.sender, this.width)}${r.turn.sender.rule != null ? ` rule${r.turn.sender.rule}` : ""} h${this.height(r)}`;
      case "head": return `head${n}${who}`;
      case "ustrip": { const on = this.sel === `${r.si}:${r.turn.n}`; return `ustrip${n} ${on ? this.stripText(r.turn, true) : `${this.stripText(r.turn, false) || "(empty)"} hover:${this.stripText(r.turn, true)}`}`; }
      case "you": {
        const y = this.youMd(r);
        return `you${n} ${this.youLabel(r.turn)} ${y.hl ? "hl" : "md"} q${y.quotes} code${y.code} links${y.links}${y.more ? ` +${y.more}` : ""} h${this.height(r)}${y.hl ? "" : ` | ${y.md.replace(/\n/g, " ⏎ ").slice(0, 300)}`}`;
      }
      case "md": return `md${n} links ${r.links ?? 0}${this.mdBroken?.has(r.key) ? " plain" : ""} h${this.height(r)}${r.links ? ` | ${(r.md.match(/\]\(https?:[^)]+\)/g) ?? []).join(" ")}` : ""}`;
      case "rhead": return `rhead${n} ${this.lineText(r.turn, `${r.si}:${r.turn.n}`)}${this.captionParts(r.turn).map(([i, x]) => ` · ${i} ${x}`).join("")} h${this.height(r)}`;
      case "lhead": return `lhead${n} LATEST UPDATE · after ${plural(r.turn.followups, "background update")}`;
      case "latest": return `latest${n} ${r.md ? "all" : `box ${this.latestBox(r)}${this.latestCut(r) ? " +Show all" : ""}`} h${this.height(r)} | ${(r.md ?? r.text).slice(0, 300)}`;
      case "itext": return `itext${n} h${this.height(r)} | ${r.src.replace(/\n/g, " ⏎ ").slice(0, 120)}`;
      case "grp": {
        const g = this.groupInfo(r);
        const ag = this.agentCounts(r);
        const going = r.now || ag.working > 0;
        const failed = Math.max(g.failed, ag.failed);
        const back = ag.known > 0 && ag.known === r.step.count && !ag.working && !ag.stopped;
        return `grp${n} ${groupText(r.step.calls, r.step.count, going)}${ag.working ? ` · ${ag.working} working` : ""}${g.current ? ` · ${g.current}` : ""}${failed ? ` · ${failed} failed [failed]` : g.known || back ? " [ok]" : ""}${r.open ? " [open]" : ""}`;
      }
      case "call": {
        if (r.more) return `call${n} +${r.more}`;
        const c = this.callEntry(r.si, r.id);
        const a = this.agentOf(r.si, r.id, r.name);
        const time = this.callTook(r.name, c, a);
        const mark = a ? ` [${this.agentWorks(r.si, a) ? "working" : a.st === "running" ? "no result" : a.st}]` : "";
        const pill = a?.m && shortModel(a.m) !== shortModel(r.turn.model) ? ` (${shortModel(a.m)})` : "";
        return `call${n}${r.one ? " one" : ""} ${c?.input != null ? callText(r.name, c.input) : r.name}${pill}${time ? ` · ${time}` : ""}${c?.err ? " [failed]" : ""}${mark}${r.id ? (this.callOpen.has(`${r.si}:${r.turn.n}:${r.gi}:${r.ci}`) ? " [open]" : " [closed]") : ""}`;
      }
      case "cout": return `cout${n} ${r.st}${r.going ? " running" : ""} lines ${r.box.lines.length}/${r.box.total}${r.box.cut ? " +first" : ""} ${this.outEditorFor(r) ? `editor ${this.outLangOf(r)}` : "plain"} h${this.height(r)}${r.box.lines.length ? ` | ${r.box.lines.slice(0, 3).join(" ⏎ ").slice(0, 160)}` : ""}`;
      case "wspin": return `wspin${n} Working…`;
      case "seltext": return `seltext${n} lines ${r.lines} h${this.height(r)} editor:${this.selEditor?.st ? "yes" : "no"} border:${this.selecting ? "accent" : "border"} | ${this.selectHint()}`;
      case "copy": {
        const L = this.acts(r.turn);
        const on = this.sel === `${r.si}:${r.turn.n}`;
        const selOn = this.selecting === `${r.si}:${r.turn.n}`;
        const icons = ["copy", "quote", "select"].filter((k) => L[k]).map((k) => (k === "select" && selOn ? "select(on)" : k)).join(" ");
        return `copy${n} ${on ? icons : `(empty) hover:${icons}`}`;
      }
      case "day": return `day ${r.name}${r.date ? ` ${r.date}` : ""} · ${plural(r.count, "turn")}`;
      case "line": {
        const pin = this.pinNumber(r.turn);
        return `line${n} ${r.running && !this.turnStopped() ? "now" : fmtTime(r.turn.ts)}${this.narrow() ? " (no time)" : ""}${pin != null ? ` pin${pin}` : this.isPinnedTurn(r.turn) ? " pin" : ""}${r.turn.agent ? ` agent:${r.turn.sender.kind}` : ""} h${this.height(r)} | ${r.text}`;
      }
      case "pday": return `pday ${r.name}${r.date ? ` · ${r.date}` : ""}`;
      case "hidden": return `unmatched ${r.n}`;
      case "more": return `more ${r.text} · ${r.act}${this.sel === r.key ? " [selected]" : ""}`;
      default: return null;
    }
  }

  // For every theme: contrast of ansi5 and muted on the background, and which colour the
  // sender label uses there.
  contrastList() {
    if (this.contrastMemo) return this.contrastMemo;
    this.contrastMemo = themes().map((x) => {
      const c = x.colors ?? {};
      const label = labelColor(c.ansi5, c.foreground, c.background);
      const cmd = commandColor(c);
      const cmdSel = commandColor(c, true);
      const caps = cardLabelColor(c, c.raised);
      const band = bandFill(c);
      const bandWord = band === c.raised ? "raised" : band === c.selected ? "selected" : band;
      const toast = toastStyle(c, "notice");
      const float = floatStyle(c);
      return `${x.name ?? x.id ?? "?"}: ansi5 ${contrast(c.ansi5, c.background)} muted ${contrast(c.muted, c.background)} label ${label === c.ansi5 ? "ansi5" : `mix ${contrast(label, c.background)}`} card label ${caps === c.muted ? "muted" : "foreground"} (${contrast(c.muted, c.raised)} on raised) cmd ${cmd === c.muted ? "muted" : "foreground"}/${cmdSel === c.muted ? "muted" : "foreground"} (${contrast(c.muted, c.background)}/${contrast(c.muted, c.selected)} on background/selected) day band ${bandWord} (${contrast(band, c.background)} on background; raised ${contrast(c.raised, c.background)}, selected ${contrast(over(c.selected, c.background), c.background)}) toast ${contrast(toast.fill, c.background)} on background, text ${contrast(toast.ink, toast.fill)}, notice edge ${contrast(toast.edge, c.background)}, pill and rail card edge ${contrast(float.edge, c.background)}, muted ${contrast(float.muted, float.fill)}`;
    });
    return this.contrastMemo;
  }

  // A timer of this pane's. Herdr stops no timer and no task when a pane closes or a reload
  // replaces it, and forget() empties the pane's fields, so one that runs after that does
  // nothing: it would read fields that are gone, or write the window's shared maps under no
  // terminal. Every one-shot timer here is asked for through this (test/closed-pane.test.js).
  // A closed gallery or output viewer keeps its fields and is marked closed instead. The
  // launcher is not: its timers hold no view state, and they finish the launch's record.
  after(cx, ms, fn) { cx.timer.after(ms, (cx) => { if (!this.forgotten && !this.closed) fn(cx); }); }

  close() {
    if (this.forgotten) return;
    // The launcher, the gallery and the output viewer (overlays) return from init() before any
    // of this exists.
    if (this.outv?.st) this.outv.st.release();
    if (this.gal || this.outv) this.closed = true;
    if (this.launcher || this.gal || this.outv) return;
    // Whatever throws here, the pane still leaves the window and empties its sessions.
    try {
      this.watchGen = (this.watchGen ?? 0) + 1;
      this.lookGen = (this.lookGen ?? 0) + 1;
      this.prefsGen = (this.prefsGen ?? 0) + 1;
      this.dropCode();
      this.endSelect();
    } finally {
      this.forget();
    }
  }

  // A pane closed, or replaced by a reload (budget.js releaseOlder, sweepGhosts): it leaves the
  // window's registry and empties its sessions, their turns and its own fields in place, so the
  // memory comes back now even if something still reaches this object. A copy whose reload
  // failed keeps running this code: it draws a note (render) and its timers do nothing.
  forget() {
    if (this.forgotten) return;
    // The sessions first: they are what the memory is, whatever the calls below do. One another
    // pane still holds stays whole for it (leaveWindow lets go of this pane's hold; the last
    // holder empties it).
    const mem = this.mem;
    if (mem) leaveWindow(mem);
    for (const s of this.sessions ?? []) if (!heldElsewhere(s, mem)) gut(s);
    // A search still reading its pages asks the server for no more of them.
    this.srvSearch?.clear();
    try {
      const w = windowState();
      const link = w.ws;
      if (link?.owner === this) {
        w.ws = null;
        const others = [...link.subs.entries()].filter(([k]) => k !== this).map(([, sub]) => sub);
        link.close();
        for (const sub of others) sub.lost();
      } else {
        link?.unsubscribe(this);
        // What this pane still has out is ended, so it holds none of the link's places.
        link?.cancel(this);
        // A tab's read is asked for under its want (thinkAsk, stepsAsk).
        if (this.twant) link?.cancel(this.twant);
        if (this.swant) link?.cancel(this.swant);
      }
    } catch { /* no link */ }
    try { this.dropKept(); this.dropCode(); this.endSelect(); dropPages(this); } catch { /* half-made pane */ }
    for (const k of Object.keys(this)) delete this[k];
    this.forgotten = true;
  }

  // ---- settings (settings.js: $HERDR_APP_HOME/data/agent-threads/settings.json) ----

  prefsPath() { return settingsPath(appHome()); }

  // Reads the file now, then on every change in its folder (an editor's atomic save
  // included). Herdr makes the folder for each mod; if it cannot be watched, the 5 s
  // timer reads the file instead.
  loadPrefs(cx) {
    this.readPrefs(cx);
    const dir = settingsDir(appHome());
    const gen = (this.prefsGen = (this.prefsGen ?? 0) + 1);
    cx.spawn(async (cx) => {
      while (this.prefsGen === gen) {
        try { await watchFolder(dir); } catch { if (!this.forgotten) this.prefsPoll = true; return; }
        if (this.prefsGen !== gen) return;
        this.readPrefs(cx);
        this.readPins(cx);
      }
    });
  }

  readPrefs(cx) {
    cx.spawn(async (cx) => {
      let text = await readTextFile(this.prefsPath()).catch(() => null);
      // Emptied meanwhile by a reload that failed, which stops no task (forget).
      if (this.forgotten) return;
      // No file under this name: adopt one saved under an earlier name, once.
      if (text == null && !this.adoptTried) { this.adoptTried = true; text = await adoptPrevious(appHome(), readTextFile).catch(() => null); }
      if (this.forgotten) return;
      // A save of ours in flight: its own change event would show the older text.
      if (this.prefsSaving) return;
      if (text === this.prefsRaw && this.prefsLoaded) return;
      this.prefsLoaded = true;
      this.applyPrefs(text, cx);
      if (this.readHeld) this.read(cx);
      // A file from an earlier build: written once with the current mark (settings.js LOOK),
      // so what it reads as now (agent messages off the rail) is what it holds. Once per
      // text: a write that does not land is not tried again on the same text.
      if (behindLook(text) && this.lookTried !== text) { this.lookTried = text; this.changePrefs({}, cx); }
      cx.notify();
    });
  }

  applyPrefs(text, cx = null) {
    const { values, error } = parseSettings(text);
    this.prefsRaw = text;
    this.prefsError = error;
    this.setPrefs(values);
    this.applyExtras(text, cx);
  }

  // The Session server switch as the file has it: a local session is read again, through the
  // server or with the local reader (read decides, and starts over when the reader changes).
  serverSet(on, cx) {
    const wasLocal = this.serverLocal === true;
    const was = this.localOn();
    this.serverLocal = on;
    if (wasLocal && !on) this.wsLetGo();
    if (cx && was !== this.localOn() && this.current() && !this.current().on) this.read(cx);
  }

  // quoteKey, the link rules and the sender rules, compiled once here (never while drawing).
  // A file that does not parse keeps the ones last read; the server switch goes by its text.
  applyExtras(text, cx = null) {
    if (text != null && String(text).trim() !== "" && parseSettings(text).error) { this.serverSet(serverWantedIn(text), cx); return; }
    const x = parseExtras(text);
    const quoteWas = this.quoteKey;
    this.quoteKey = x.quoteKey;
    this.quoteFileNote = x.quoteNote;
    // The card's field shows the key the file now holds, unless it is being typed in.
    if (this.quoteKey !== quoteWas && this.fieldFocused !== "quote") { this.quoteDraft = null; this.setQuoteField(this.quoteKey); }
    this.prefsNotes = x.notes;
    this.trajPrefs = x.trajectory;
    this.dkeep = x.detailWidth;
    this.serverSet(x.serverLocal, cx);
    this.trajNotes = x.trajNotes;
    this.linkNotes = x.linkNotes;
    this.senderNotes = x.senderNotes;
    this.setLinks(x.links, x.linkList, x.linkCount);
    this.setSenders(x.senders, x.senderList, x.senderCount, cx);
    const kind = this.ruleEdit?.kind ?? this.ruleUndo?.kind;
    if (kind) this.followRules(this.fileRules(kind));
  }

  // New sender rules: the turns are marked again when the rules that run changed.
  setSenders(rules, list, count, cx = null) {
    this.senderCount = count;
    this.senderList = list;
    this.senderListVer = (this.senderListVer ?? 0) + 1;
    const ssig = JSON.stringify(rules.map((r) => [r.n, r.re.source, r.label]));
    if (ssig !== (this.sendersSig ?? "[]")) {
      this.sendersSig = ssig; this.senders = rules; this.sendersVer++; this.remark(cx);
      // The server's rows of the turns not held are marked by the rules too: asked for again.
      for (const s of this.sessions ?? []) feedStale(s, 1);
    }
  }

  // New sender rules: every session read so far is marked again (turns.js remarkSenders),
  // in slices of SLICE_MS with cx (a settings change), all at once without it (tests). A
  // newer change stops an older pass. Turns read later are marked as they are read.
  remark(cx) {
    const gen = (this.remarkGen = (this.remarkGen ?? 0) + 1);
    const rules = this.senders;
    const pass = async (cx) => {
      for (const s of this.sessions.slice()) {
        let i = 0;
        do {
          i = remarkSenders(s, rules, i, cx ? now() + SLICE_MS : Infinity);
          if (i >= s.turns.length) break;
          await cx.sleep(0);
          if (this.remarkGen !== gen) return;
        } while (i < s.turns.length);
      }
      cx?.notify();
    };
    if (cx) cx.spawn(pass);
    else pass(null);
  }

  setLinks(rules, list, count) {
    this.linkCount = count;
    this.linkList = list;
    this.linkListVer = (this.linkListVer ?? 0) + 1;
    const sig = JSON.stringify(rules.map((r) => [r.re.source, r.url]));
    if (sig !== this.linksSig) { this.linksSig = sig; this.links = rules; this.linksVer++; }
  }

  setPrefs(values) {
    const was = this.prefs;
    this.prefs = values;
    // Hiding agent turns: a hidden selected turn hands the selection to the turn before it.
    if (was.agentTurns && !values.agentTurns) this.reselect = true;
  }

  // Changes settings from the panel, keys or commands: applied now, then written. Each save
  // applies its change to the file's text as it is replaced, not to the pane's values, which
  // may be older; one that finds the file changed meanwhile reads it again first.
  // extra: keys written as they are (the card's quote key, the link rules). fits: given the
  // file's text, why extra may not be written over it, or null; asked before the save and
  // again on the text read after a stale one (writeRules). Returns the save.
  changePrefs(patch, cx, extra = null, fits = null) {
    // The current mark, so a slate chosen here is kept (settings.js LOOK).
    const next = parseSettings(JSON.stringify({ ...this.prefs, ...patch, look: LOOK })).values;
    this.setPrefs(next);
    this.prefsSaving = (this.prefsSaving ?? 0) + 1;
    const home = appHome();
    const path = this.prefsPath();
    // Not written: the pane shows the file as it is, and the card says why.
    const refuse = (text, why) => { this.rulesPending = { links: null, senders: null }; this.prefsMerged = false; this.applyPrefs(text); this.prefsError = why; };
    // The pane closed while this save waited its turn or ran (forget empties its fields, the
    // text it last read with them): the change still reaches the file, on top of what the file
    // holds now, and nothing is kept in the pane.
    const closedSave = async () => {
      for (let tries = 0; tries < 3; tries++) {
        const text = await readTextFile(path).catch(() => null);
        if (!writable(text) || fits?.(text)) return;
        try { await saveSettings(home, { ...parseSettings(text).values, ...patch }, text, extra); return; }
        catch { /* another save got there first: read it again */ }
      }
    };
    const chain = (this.prefsChain ?? Promise.resolve()).then(async () => {
      if (this.forgotten) return closedSave();
      const why = writable(this.prefsRaw) ? fits?.(this.prefsRaw) : null;
      if (why) { refuse(this.prefsRaw, why); return; }
      try {
        const values = { ...parseSettings(this.prefsRaw).values, ...patch };
        await saveSettings(appHome(), values, this.prefsRaw, extra);
        if (this.forgotten) return;
        this.prefsRaw = settingsText(values, this.prefsRaw, extra);
        this.prefsError = null;
        // The file holds other values than the pane: taken when the queue is done.
        if (JSON.stringify(parseSettings(this.prefsRaw).values) !== JSON.stringify(next)) this.prefsMerged = true;
      } catch {
        if (this.forgotten) return closedSave();
        const text = await readTextFile(this.prefsPath()).catch(() => null);
        if (this.forgotten) return closedSave();
        // The file holds a hand edit that does not parse: leave it, keep the change in the
        // pane only, and say so.
        if (!writable(text)) { this.prefsRaw = text; this.prefsError = NOT_SAVED; this.prefsMerged = false; return; }
        const late = fits?.(text);
        if (late) { refuse(text, late); return; }
        const merged = { ...parseSettings(text).values, ...patch };
        try {
          await saveSettings(appHome(), merged, text, extra);
          if (this.forgotten) return;
          this.prefsRaw = settingsText(merged, text, extra);
          this.prefsError = null;
          // Applied when the queue is done (below): a save queued behind this one is live in
          // the pane already, and has yet to write its change on top of this text.
          this.prefsMerged = true;
        } catch (e) {
          if (this.forgotten) return closedSave();
          this.prefsRaw = text;
          this.prefsError = `Could not save settings.json: ${clean(String(e?.message ?? e))}`;
          this.prefsMerged = false;
        }
      }
    });
    this.prefsChain = chain;
    cx.spawn(async (cx) => {
      await chain;
      if (this.forgotten) return;
      this.prefsSaving--;
      if (!this.prefsSaving) {
        // A save that left the file unlike the pane, with none after it failed or refused: the
        // pane takes what the file holds now, extras too.
        if (this.prefsMerged) { this.prefsMerged = false; this.applyPrefs(this.prefsRaw, cx); }
        // An edit made in an editor while the save ran.
        this.readPrefs(cx);
      }
      cx.notify();
    });
    return chain;
  }

  // Shows or hides agent turns, with a toast that says which; quiet from the settings card,
  // which shows the change itself.
  setAgents(on, cx, quiet = false) {
    if (Boolean(this.prefs.agentTurns) === on) return;
    this.changePrefs({ agentTurns: on }, cx);
    if (!quiet) this.say(on ? "Agent messages shown" : "Agent messages hidden", "bot", cx);
  }

  // ---- the settings card's state ----

  // While the settings card or the keys sheet is open, it and its clear layer are all that
  // react: nothing under them takes a hover, a press or the wheel (settings-spacing 7). The
  // kit has no call that keeps a hover from reaching what lies under a layer, so each part
  // under it asks: the rail, its ticks and their cards, the list's presses, pointer and
  // wheel, and the rows' hover fills, reveals and info cards.
  covered() { return Boolean(this.settingsOpen || this.keysOpen || this.openActive()); }
  // The opening is under way: the list is not shown, or is drawn hidden under the loading state.
  openActive() { return Boolean(this.opening && !this.opening.done); }
  // A card or sheet opening drops the rail's hover, so no tick card waits under it to come
  // back when it closes.
  quietRail() {
    this.railHover = null;
    this.railCardOn = false;
    this.railLeave = null;
    this.railQuiet = null;
  }
  // The pane's own value in the search field: its change event is not the reader's typing (the
  // Escape, button or key that set it counted already).
  setSearchField(v) {
    this.searchSetting = true;
    try { this.input.set_value(v); } finally { this.searchSetting = false; }
  }
  setQuoteField(v) {
    this.quoteSetting = true;
    try { this.quoteInput?.set_value(v); } finally { this.quoteSetting = false; }
  }
  // A letter typed in the quote key field: the field holds one letter (the newest typed), and
  // a free letter a to z becomes the quote key at once and is written to the file. Any other
  // leaves the key as it was, and the note under the field says why.
  quoteTyped(cx) {
    if (this.quoteSetting) return;
    let v = String(this.quoteInput.value() ?? "");
    if (v.length > 1) {
      const old = this.quoteDraft ?? this.quoteKey;
      const i = v.indexOf(old);
      v = (i >= 0 ? v.slice(0, i) + v.slice(i + old.length) : v).slice(-1);
      this.setQuoteField(v);
    }
    this.quoteDraft = v;
    if (v && v !== this.quoteKey && parseQuoteKey(v).note == null) {
      this.quoteKey = v;
      this.changePrefs({}, cx, { quoteKey: v });
    }
  }
  // A field in the card that leaves the screen (another page, the card closed)
  // hands the keyboard back to the pane, so the panel's keys work again.
  dropField() {
    if (this.fieldFocused) { this.fieldFocused = null; this.h.focus(); }
  }

  // ---- pins (pins.js has the file's format) ----

  readPins(cx) {
    cx.spawn(async (cx) => {
      const text = await readTextFile(pinsPath(appHome())).catch(() => null);
      // A pane closed meanwhile (forget) has no pins left to merge into.
      if (this.forgotten) return;
      this.pinsRead = true;
      if (this.pinSaving || text === this.pinRaw) return;
      this.pinRaw = text;
      const { store, error } = parsePins(text);
      this.pinsError = error;
      // A file that does not parse (a hand edit in progress): keep the pins already here.
      if (!error) { this.pinStore = mergeDirty(store, this.pinStore, this.pinDirty.keys()); this.pinVer++; }
      cx.notify();
    });
  }

  // Saves the sessions this pane changed over what the file holds now, so two panes keep
  // each other's pins. A rejected write means another pane just wrote: read and try again.
  savePins(cx) {
    this.pinDueAt = null;
    const edits = new Map(this.pinDirty);
    // Numbers that became known (pinnedAll) are no edit of the session's pins: each goes on its
    // pin in what the file holds by then, so a pin another pane made or removed meanwhile stays so.
    const nums = [...this.pinNums].filter(([, x]) => x);
    if (!edits.size && !nums.length) return;
    // The pins as this pane has them, kept for a save that ends after the pane closed (forget
    // empties its fields): the edits made before the close still reach the file.
    let mine = this.pinStore;
    const home = appHome();
    const chain = (this.pinChain ?? Promise.resolve()).then(async () => {
      for (let tries = 0; tries < 3; tries++) {
        const before = await readTextFile(pinsPath(home)).catch(() => null);
        if (!this.forgotten) mine = this.pinStore;
        const { store, error } = parsePins(before);
        if (error) { if (!this.forgotten) { this.pinsError = error; this.pinRaw = before; } return; }
        const merged = mergeDirty(store, mine, edits.keys());
        for (const [, { k, id, n }] of nums) {
          const pin = merged.sessions[k]?.pins.find((x) => x.id === id);
          if (pin) pin.n ??= n;
        }
        const text = pinsText(merged);
        try {
          await savePinsText(home, text, before);
          if (this.forgotten) return;
          this.pinRaw = text;
          this.pinsError = null;
          this.pinStore = mergeDirty(merged, this.pinStore, this.pinDirty.keys());
          for (const [k, n] of edits) if (this.pinDirty.get(k) === n) this.pinDirty.delete(k);
          for (const [key] of nums) this.pinNums.delete(key);
          this.pinVer++;
          return;
        } catch (e) { if (!this.forgotten) this.pinsError = `Could not save pins.json: ${clean(String(e?.message ?? e))}`; }
      }
    });
    this.pinChain = chain;
    this.pinSaving = (this.pinSaving ?? 0) + 1;
    cx.spawn(async (cx) => {
      await chain;
      if (this.forgotten) return;
      this.pinSaving--;
      if (this.pinsError) this.say(`${this.pinsError}, so pins last until this pane closes`, "circle-x", cx, 5000);
      if (!this.pinSaving) this.readPins(cx);
      cx.notify();
    });
  }

  pinChanged(k, cx) {
    this.pinDirty.set(k, ++this.pinEdits);
    this.pinVer++;
    this.savePins(cx);
  }

  // A smaller change, saved on the next tick after a pause.
  pinChangedLater(k) {
    this.pinDirty.set(k, ++this.pinEdits);
    this.pinDueAt ??= Date.now() + 1500;
  }

  // The pins key: "claude:<id>" here, "<machine>|claude:<id>" for a session on another machine.
  sessionKey(s) { return sessionKeyOn(s.on, harnessOfFile(s.file), s.id); }

  // The pins of every session in the pane, oldest turn first: { pin, s, si, turn, key, state }.
  // Their place in this order is their number (1 to 7) and digit key.
  pinnedAll() {
    // No terminal status in the key: whether a pin's turn is live does not depend on it
    // (isLive), and reading it here, once per row drawn, read Herdr's panes thousands of
    // times a draw in a long session.
    const memoKey = `${this.pinVer}|${this.sessions.map((s) => `${s.version}.${s.turns.length}.${s.loaded ? 1 : 0}.${droppedOf(s)}.${s.endTail ? 1 : 0}`).join(",")}|${this.sel}|${this.sel && this.open.has(this.sel) ? 1 : 0}`;
    if (this.pinMemoKey === memoKey) return this.pinMemo;
    const out = [];
    this.sessions.forEach((s, si) => {
      const pins = this.pinStore.sessions[this.sessionKey(s)]?.pins ?? [];
      if (!pins.length) return;
      const ids = turnIds(s.turns, pins.map((p) => p.id), idsBefore(s));
      // A session the memory guard cut (budget.js trim): its turns are numbered from 1 in the
      // tail, a pin keeps its number in the whole session (the store the panes share), and a
      // pin not in the tail is older than it, not gone.
      const dropped = droppedOf(s);
      for (const pin of pins) {
        let turn = ids.get(pin.id) ?? null;
        // A pin brought to a copy (carryPins) whose prompts were given new times: the turn of
        // the pin's number with the same prompt is its turn, and the pin takes its id. Not in a
        // tail (s.endTail), whose turns' numbers are not known.
        if (!turn && s.leftFile && s.loaded && !s.endTail && pin.n > dropped) {
          const t = turnBy(s.turns, pin.n - dropped);
          const id = t ? turnId(s.turns, t, idsBefore(s)) : null;
          if (id && id.split("|")[1] === String(pin.id).split("|")[1]) { turn = t; pin.id = id; this.pinChangedLater(this.sessionKey(s)); }
        }
        const key = turn ? `${si}:${turn.n}` : null;
        // A session shown by its tail does not know its turns' numbers: the pin keeps the one it
        // has. One made then has none (togglePin) until it is known: every pane fills it in for
        // itself, and the pane that made the pin saves it, at its next 1 s tick (savePins).
        if (turn && !s.endTail) {
          const n = turn.n + dropped;
          const k = this.sessionKey(s);
          if (pin.n == null && this.pinNums.has(`${k} ${pin.id}`)) {
            this.pinNums.set(`${k} ${pin.id}`, { k, id: pin.id, n });
            this.pinDueAt ??= Date.now();
          }
          pin.n = n;
        }
        const live = turn ? this.isLive(s, si, placeOf(s.turns, turn.n)) : false;
        // An open, selected turn is being read, so nothing in it is new.
        if (turn && !live && key === this.sel && this.open.has(key)) {
          const seen = seenOf(turn);
          if (seen.len !== pin.seen?.len || seen.fu !== pin.seen?.fu) { pin.seen = seen; this.pinChangedLater(this.sessionKey(s)); }
        }
        // A session shown by its tail (endwin.js) is not read yet: a pin before the tail is not gone.
        out.push({ pin, s, si, turn, key, state: pinState({ turn, loaded: s.loaded && !s.endTail, live, seen: pin.seen, n: pin.n, dropped }) });
      }
    });
    out.sort(byTime);
    this.pinMemoKey = memoKey;
    this.pinMemo = out;
    this.pinKeys = new Set(out.map((p) => p.key).filter(Boolean));
    // The same set while it holds the same turns: the rail makes its ticks again for a new one
    // (railTicks), and this runs each time the selection moves.
    const turns = new Set(out.map((p) => p.turn).filter(Boolean));
    if (this.pinTurns?.size !== turns.size || [...turns].some((x) => !this.pinTurns.has(x))) this.pinTurns = turns;
    return out;
  }
  // What the Pinned view and the digits show: a pane with two sessions can hold more than the limit.
  pinnedList() { return this.pinnedAll().slice(0, PIN_LIMIT); }
  isPinned(key) { this.pinnedAll(); return this.pinKeys.has(key); }
  isPinnedTurn(turn) { this.pinnedAll(); return this.pinTurns.has(turn); }
  // A pinned turn's number (1 to 7, its place in the Pinned view and its digit key), or null.
  pinNumber(turn) { const i = this.pinnedList().findIndex((p) => p.turn === turn); return i < 0 ? null : i + 1; }

  togglePin(key, cx) {
    const turn = key && this.findTurn(key);
    if (!turn) return false;
    const s = this.sessions[Number(key.split(":")[0])];
    const found = this.pinnedAll().find((p) => p.key === key);
    if (found) return this.unpin(found, cx);
    if (this.pinnedAll().length >= PIN_LIMIT) { this.say(`Pins are full (${PIN_LIMIT}). Unpin one first.`, "circle-x", cx, 4000); return true; }
    const k = this.sessionKey(s);
    const rec = (this.pinStore.sessions[k] ??= { at: 0, pins: [] });
    rec.at = Date.now();
    const pin = newPin(s.turns, turn, Date.now(), idsBefore(s));
    // null while only the session's tail is shown: pinnedAll gives the pin its number later.
    pin.n = s.endTail ? null : turn.n + droppedOf(s);
    if (s.endTail) this.pinNums.set(`${k} ${pin.id}`, null);
    this.notePlace(pin, key);
    rec.pins.push(pin);
    this.pinChanged(k, cx);
    const i = this.pinnedList().findIndex((p) => p.pin === pin);
    // A pin opens the Pinned column when there is room and it was not closed this pane's life.
    const col = !this.pinnedPane && !this.pinnedPaneOpen() && !this.pinColClosed && this.view === "all" && this.openPinned(cx, true);
    // The pin's number in the whole session, as the Pinned list shows it.
    this.say(`Pinned ${pinName(pin)} · ${col ? "in the Pinned column · " : ""}press ${i + 1} to come back`, "pin", cx, 3000);
    return true;
  }

  unpin(p, cx) {
    const k = this.sessionKey(p.s);
    const rec = this.pinStore.sessions[k];
    // By id: a save or another pane's change can have replaced the object since the Pinned view drew.
    const at = rec?.pins.findIndex((x) => x.id === p.pin.id) ?? -1;
    if (at < 0) return false;
    const [pin] = rec.pins.splice(at, 1);
    rec.at = Date.now();
    this.pinUndo.push({ k, at, pin });
    this.pinChanged(k, cx);
    this.say(`Unpinned ${pinName(p.pin)} · u to undo`, "pin", cx, 5000);
    return true;
  }

  undoUnpin(cx) {
    const u = this.pinUndo[this.pinUndo.length - 1];
    if (!u) return false;
    if (this.pinnedAll().length >= PIN_LIMIT) { this.say(`Pins are full (${PIN_LIMIT}). Unpin one first.`, "circle-x", cx, 4000); return true; }
    this.pinUndo.pop();
    const rec = (this.pinStore.sessions[u.k] ??= { at: 0, pins: [] });
    rec.pins.splice(Math.min(u.at, rec.pins.length), 0, u.pin);
    rec.at = Date.now();
    this.pinChanged(u.k, cx);
    this.say(`Pinned ${pinName(u.pin)} again`, "pin", cx, 2000);
    return true;
  }

  // Keeps the pin's reading place when the top of the pane is in its turn.
  notePlace(pin, key) {
    const a = this.topKey && partOf(this.topKey, key);
    if (!a || NOT_A_PLACE.has(a[0])) return false;
    if (pin.anchor?.[0] === a[0] && pin.anchor?.[1] === a[1]) return false;
    pin.anchor = a;
    delete pin.whole; // a build before this one remembered whether the reply was cut
    return true;
  }

  // While the selected pinned turn stays open, its place follows the reading. A landing does
  // not count: near the end of the list the list cannot scroll far enough, and the item left
  // at the top would move the place up on every return. So the place holds until the top of
  // the pane moves after the landing.
  trackPlace() {
    if (!this.sel || !this.open.has(this.sel) || this.outlined()) return;
    if (this.placeHold != null) {
      if (Date.now() < this.placeHold) return;
      this.placeHold = null;
      this.placeBase = this.topKey;
    }
    if (this.placeBase != null) {
      if (this.topKey === this.placeBase) return;
      this.placeBase = null;
    }
    const p = this.pinnedAll().find((x) => x.key === this.sel);
    if (p && this.notePlace(p.pin, p.key)) this.pinChangedLater(this.sessionKey(p.s));
  }

  // Returns to pin i: the turn opens at the place the person stopped. The search stays; a
  // turn it hides shows on its own, for as long as it stays selected.
  goPin(i, cx) {
    const p = this.pinnedList()[i];
    if (!p) return false;
    if (!p.turn) {
      // Before the turns held: they load back to it, and the pin is gone to then (endwin.js).
      if (p.state === "beyond" && this.reachFor(p.s, p.pin.n, cx, { pin: p.pin })) return true;
      this.say(p.state === "gone" ? `${pinName(p.pin, "This turn")} is no longer in this session. Unpin to clear it.` : p.state === "beyond" ? `${pinName(p.pin, "This turn")} is older than the turns this session shows` : "Still reading this session", "pin", cx, 4000);
      return true;
    }
    const { key, turn, pin, s } = p;
    const wasSel = this.sel;
    // A jump wins over a press's pending open (OPEN_WAIT_MS), as a key does.
    this.openWait = null;
    if (!this.open.has(key)) { this.open.add(key); this.makeCode(key); }
    this.sel = key;
    this.follow = false;
    this.toBottom = false; // a jump to the newest turn still waiting would take this frame
    const q = this.filterText();
    const miss = Boolean(q && !this.hitOf(s, turn, q));
    const hidden = miss || !isShown(turn, { agentTurns: this.prefs.agentTurns, live: p.state === "live", turns: s.turns });
    this.pinVisit = hidden ? key : null;
    // The note above the turn can be out of view when the place is further down.
    if (hidden) this.say(visitNote(miss), "pin", cx, 3000);
    // A return puts the turn's head at the top of the pane, so the message under it matches
    // the pin's line. A second press of the same number, before the view moves, goes on to
    // the place the person left, under a line that says the turn starts above.
    const [first, ...rest] = placeAtTop(pin.anchor) ? [] : partKeys(placeItem(pin.anchor), key);
    const again = first && this.pinAgain === key && wasSel === key && (this.placeHold != null || this.placeBase != null);
    const until = Date.now() + 400;
    this.pinResume = null;
    this.pinAgain = first && !again ? key : null;
    this.scrollTo = again ? { key: first, how: "land", or: rest, head: key, until, resume: true, flash: true } : { key, how: "head", until, flash: true };
    if (first && !again && !hidden) this.say(`Press ${i + 1} again for where you left off`, "pin", cx, 3000);
    this.placeHold = until + 300;
    this.placeBase = null;
    pin.seen = seenOf(turn);
    this.pinChanged(this.sessionKey(s), cx);
    return true;
  }

  // The keyboard back to the list, with any search kept.
  toList() {
    this.filtering = false;
    this.h.focus();
    this.editorFocused = false;
  }

  // ---- data ----

  current() { return this.sessions[this.sessions.length - 1] ?? null; }
  term() { return terminals().find((t) => t.address === this.terminal); }
  pane() { return panes().find((p) => p.terminal === this.terminal); }
  me() {
    const own = props()?.pane ?? this.myPane;
    if (own) return panes().find((p) => p.pane === own) ?? null;
    // The pane a dock move opened: the map still names the pane it replaces.
    const moved = this.dockSelf();
    if (moved !== undefined) return moved;
    if (this.sideKey()) return this.sideSelf(this.sideKey());
    const known = shared(MAP_KEY)?.[this.terminal];
    const mine = known ? panes().find((p) => p.pane === known.pane) : null;
    if (mine) return mine;
    // Opened some other way (props() carries no pane id): the only Threads pane in the
    // terminal's tab that no other terminal has claimed is this one.
    const tab = this.pane()?.tab;
    const claimed = new Set([...Object.entries(shared(MAP_KEY) ?? {}).filter(([t]) => t !== this.terminal).map(([, v]) => v.pane),
      ...Object.values(shared(PIN_MAP_KEY) ?? {}).map((v) => v.pane), ...Object.values(shared(TRAJ_MAP_KEY) ?? {}).map((v) => v.pane)]);
    const here = panes().filter((p) => p.mod === MOD && p.tab === tab && !claimed.has(p.pane));
    if (here.length === 1) return here[0];
    const anywhere = panes().filter((p) => p.mod === MOD && !claimed.has(p.pane));
    return anywhere.length === 1 ? anywhere[0] : null;
  }
  // The map a pane split off the Chat is kept in: the Pinned pane's or the Trajectory pane's.
  sideKey() { return this.pinnedPane ? PIN_MAP_KEY : this.trajPane ? TRAJ_MAP_KEY : null; }
  // Such a pane's own pane: the one in its map, or else the only Threads pane in the main
  // pane's tab that no map claims (it was split from there, and props carry no id).
  sideSelf(key) {
    const known = shared(key)?.[this.terminal];
    const mine = known ? panes().find((p) => p.pane === known.pane) : null;
    if (mine) return mine;
    const main = shared(MAP_KEY)?.[this.terminal]?.pane;
    const claimed = new Set([MAP_KEY, PIN_MAP_KEY, TRAJ_MAP_KEY].flatMap((k) => Object.values(shared(k) ?? {})).map((v) => v.pane));
    const tab = panes().find((p) => p.pane === main)?.tab;
    const here = panes().filter((p) => p.mod === MOD && !claimed.has(p.pane) && (!tab || p.tab === tab));
    return here.length === 1 ? here[0] : null;
  }
  // The main Threads pane of this terminal, and its Pinned pane, when open.
  mainPane() { const id = shared(MAP_KEY)?.[this.terminal]?.pane; return id ? panes().find((p) => p.pane === id) ?? null : null; }
  pinnedPaneOpen() { const id = shared(PIN_MAP_KEY)?.[this.terminal]?.pane; return id ? panes().find((p) => p.pane === id) ?? null : null; }
  trajPaneOpen() { const id = shared(TRAJ_MAP_KEY)?.[this.terminal]?.pane; return id ? panes().find((p) => p.pane === id) ?? null : null; }
  // The Trajectory's dock (TRD-24). Only a Trajectory on the right is in the Chat's row: the
  // row and the pair on weights, the room probe, v's split, - and =, and the kept right width
  // go by trajRightOpen. A bottom pane sits in a split of its own under the row, so none of
  // them counts it (trajBottomId), while y, the Trajectory button and the selection go by
  // trajPaneOpen, either dock.
  trajBottomId() { const e = shared(TRAJ_MAP_KEY)?.[this.terminal]; return e?.dock === "bottom" ? e.pane : null; }
  trajRightOpen() { return this.trajBottomId() ? null : this.trajPaneOpen(); }
  status() { return this.pane()?.status ?? this.term()?.status ?? null; }

  resolve(cx) {
    // A pane on another machine's terminal that is no longer in the window (it left, or the
    // window was put back to its start) asks that machine nothing more.
    if (splitAddress(this.terminal ?? "").on && this.mem && !windowState().panes.has(this.mem)) return;
    if (this.resolving) { this.resolveAgain = true; return; }
    this.resolving = true;
    cx.spawn(async (cx) => {
      try {
        do {
          this.resolveAgain = false;
          // pick() bumps the generation: a lookup that started before it is dropped and
          // the loop runs again for the picked file.
          const gen = this.resolveGen ?? 0;
          const look = () => resolve(this.terminal, this.claudeHome, this.current()?.id ?? null, this.current()?.file ?? null, this.current()?.leftFile ?? null);
          // The span of the tries is counted from before the first (LOST_SPAN_MS).
          const t0 = Date.now();
          let r = this.pinned ? this.pinnedResult() : await look();
          // One command that could not run on the session's machine is not the machine gone:
          // the lookup is made again, quietly, before the pane says so (LOST_TRIES). A pane
          // that says so already looks once (the 5 s timer's look, lostDue).
          let tries = 1;
          // Retry is a person's ask: the full number of tries.
          const quiet = Boolean(this.res?.unreachable || this.lost) && !this.lostAsked;
          this.lostAsked = false;
          while (r.unreachable && !quiet && tries < LOST_TRIES && Date.now() - t0 < LOST_SPAN_MS && !this.forgotten && gen === (this.resolveGen ?? 0)) {
            await cx.sleep(LOST_WAIT_MS * tries);
            tries++;
            r = await look();
          }
          if (r.unreachable) { r = { ...r, tries: quiet ? ((this.lost ?? this.res).tries ?? 1) + 1 : tries }; this.lostAt = Date.now(); if (!quiet) this.lostSince = this.lostAt; }
          // Closed meanwhile (forget): no session is adopted into a pane that is gone.
          if (this.forgotten) return;
          if (gen !== (this.resolveGen ?? 0)) { this.resolveAgain = true; continue; }
          this.adopt(r, cx);
        } while (this.resolveAgain);
      } catch (e) {
        if (!this.forgotten) this.res = { kind: "error", error: String(e?.message ?? e) };
      } finally {
        if (!this.forgotten) { this.resolving = false; cx.notify(); }
      }
    });
  }

  // The session's machine is read by slice 1's reader since its server gave no answer: the
  // server is asked again once that is due (serverAgain), and one that answers is read from now
  // on. A read under way finds it at its next chunk (read).
  serverCheck(cx) {
    const on = this.current()?.on;
    if (!serverDue(on)) return;
    cx.spawn(async (cx) => {
      if ((await serverAgain(on)) && !this.forgotten && !this.reading && this.current()?.on === on) this.read(cx);
    });
  }
  // What the window knows of machine on, asked again when it gave no answer: LOST_TRIES asks in
  // all, as a lookup's (resolve). null when none answered; reachTries is how many it made.
  async reach(on, cx, live = () => true) {
    const t0 = Date.now();
    // A wait like the extractor's, not a stalled read (watchRead).
    this.readWaiting = true;
    this.readBeat = t0;
    let m = await machineOf(on).catch(() => null);
    this.reachTries = 1;
    for (let n = 1; !m && n < LOST_TRIES && Date.now() - t0 < LOST_SPAN_MS && live() && !this.forgotten; n++) {
      await cx.sleep(LOST_WAIT_MS * n);
      m = await machineOf(on).catch(() => null);
      this.reachTries = n + 1;
    }
    if (live()) { this.readWaiting = false; this.readBeat = Date.now(); }
    return m;
  }
  // The machine this pane's session is on gave no answer, and the pane has turns to keep on
  // screen: { on, why, tries, at } from its last lookup (this.lost) or its session's last read
  // (s.lost), for the one banner that says so. A pane with nothing to show has the card
  // instead (remoteEmpty), and never both.
  lostNow() {
    const s = this.current();
    if (!s || !(s.loaded || s.turns.length)) return null;
    return this.lost ?? s.lost ?? null;
  }

  // That banner (bannerSpecs; the Inspector's, trajview.js readFault): the machine, the reason
  // and the count of asks, and Retry, which asks the machine again now and, when the read was
  // what failed, reads on from the pane's cursor (not retryRead, which starts over). null with
  // nothing lost.
  lostSpec(t) {
    const lost = this.lostNow();
    if (!lost) return null;
    return [t?.blocked, "alert", `${lost.on} can't be reached`, `${lostFoot(lost) ?? "Herdr could not run a command there."} The turns read so far stay here, and Threads keeps looking again by itself.`,
      () => [this.button(t, "th-retry", "Retry", (_e, cx) => { forgetMachine(lost.on); this.lostAsked = true; this.resolve(cx); const read = this.current()?.lost; if (read) read.since = Date.now(); if (read && !this.reading) this.read(cx); cx.notify(); }, "refresh")]];
  }

  pinnedResult() {
    if (this.terminal && !this.term()) return { kind: "gone" };
    const harness = harnessOfFile(this.pinned);
    const r = { kind: "found", id: idOf(this.pinned), file: this.pinned, via: this.pinnedVia, harness, claude: harness === "claude", live: true, pid: null, guess: false, tried: [] };
    return this.pinnedOn ? { ...r, on: this.pinnedOn } : r;
  }

  // Keeps the time a session ended while it stays ended.
  endState(ended) {
    if (!ended) return { ended: null, endedAt: null };
    return { ended, endedAt: this.res.ended === ended && this.res.endedAt ? this.res.endedAt : Date.now() };
  }

  adopt(r, cx) {
    const cur = this.current();
    // Any answer but "can't be reached" means the machine answered: the banner goes (lostNow).
    // A read that got none reads on now, not at the timer's next turn.
    if (!r.unreachable) {
      this.lost = null;
      if (cur?.lost && !this.reading) { cur.lost.at = Date.now(); this.read(cx); }
    }
    if (r.kind === "pending") {
      // The record names a session whose transcript is not written yet: keep what is shown
      // and watch for that file.
      this.watchFor = r.id;
      // A Codex, OpenCode, Pi, Cursor or Antigravity process that has written nothing yet says so only by not having
      // a session: the 1 s timer looks again (poll).
      if (!cur) {
        this.res = r;
        this.watch(r.watch, cx);
      } else {
        this.res = { ...this.res, ...this.endState(null), pendingId: r.id };
      }
      return;
    }
    this.watchFor = null;
    // The session's machine gave no answer and the pane has turns on screen: they stay, under
    // one banner that says so (lostNow). The card is for a pane with nothing to show.
    if (r.unreachable && cur && (cur.loaded || cur.turns.length)) { this.lost = { on: r.on, why: r.why, tries: r.tries, at: Date.now() }; return; }
    if (r.kind !== "found") {
      // Keep what was read when the agent exits or the terminal goes.
      if (cur && (r.kind === "gone" || r.kind === "none")) this.res = { ...this.res, kind: "found", pendingId: null, ...this.endState(r.kind === "gone" ? "closed" : "exited") };
      else this.res = r;
      return;
    }
    const ended = r.live ? null : "exited";
    switch (decide(r, cur && { id: cur.id, file: cur.file, guess: Boolean(this.res.guess) })) {
      case "same":
        this.res = { ...r, ...this.endState(ended) };
        this.watch(dirname(r.file), cx); // re-arms the watch if it stopped
        // Looked up again and still this session: read on, unless the server's pushes bring it.
        if (cur.loaded && !cur.missing) this.changed(cx);
        else this.read(cx);
        return;
      case "keep":
        // A guess never replaces a session we were told about.
        this.res = { ...this.res, pendingId: null, ...this.endState("exited") };
        return;
    }
    // The window's copy of the session when another pane holds it (budget.js holdSession):
    // that pane reads it, and this one follows its turns (followShared).
    const s = holdSession(this.mem, r.id, r.file, () => newSession(r.id, r.file, r.on ?? null), r.on ?? null);
    s.senders = this.senders;
    // Claude Code's copy of the session shown, which it went on in (resolveOn copyOf): the copy
    // takes that session's place, where any other new session follows it under a divider.
    const moved = Boolean(cur && r.copyOf === cur.id && !this.sessions.includes(s));
    // Why the session starts is its first pane's to say: another pane may hold it as its first.
    if (cur && holdersOf(s) <= 1) s.reason = moved ? cur.reason : "new";
    // Cursor records no turn times: the pane keeps the ones it watches (turns.js, clockStart).
    if (harnessOfFile(r.file) === "cursor" && !s.clock) s.clock = {};
    // One the pane showed before is its last again (hold.js lastAgain).
    const back = !moved && this.lastAgain(s);
    if (moved) this.moveOn(cur, s, r, cx);
    else {
      if (!back) this.sessions.push(s);
      // A pane opened after the move never showed the session Claude Code left: its pins come
      // with the copy all the same.
      if (r.leftId) this.carryPins(sessionKeyOn(r.on ?? null, harnessOfFile(r.file), r.leftId), this.sessionKey(s), cx);
    }
    this.res = { ...r, ...this.endState(ended) };
    // A reader who left the newest turn stays where they are through a move to a copy.
    if (!moved) this.follow = true;
    if (back && s.loaded) this.followNewest();
    this.known.add(fileKey(r.on, r.file));
    this.watch(dirname(r.file), cx);
    // Another pane that shows it now read it in full: this one follows its turns, with no call of its own
    // (the next write is read by whichever pane's watch sees it first).
    // Its view is counted now: past the budget, the copy is trimmed (a Chat on it) or this pane
    // stands back (joined).
    // One a pane holds only above its current session is read by no one, and can have grown since.
    if (s.loaded && sharers(s).some((p) => p !== this && p.current() === s)) { this.readFollowing = false; this.shareSeen = null; this.joined(s); cx.notify(); return; }
    this.read(cx);
  }

  // Session s, a copy of session cur that Claude Code went on in, takes cur's place in the list
  // (issue 540). The copy holds cur's turns under their numbers, so every key the pane keeps
  // ("si:n": the selection, the open turns) names the same turn once the copy is read; cur's
  // pins are the copy's too (a pin names its turn by the prompt's time and text, pins.js); and a
  // reader who is not at the newest turn goes back to the row at the top (arrive).
  // Until the copy is read the pane shows it loading, as any session it has not read.
  moveOn(cur, s, r, cx) {
    const i = this.sessions.indexOf(cur);
    // The reader's row, and how many of cur's oldest turns the memory guard had let go: the
    // copy can be cut to another length, and the keys then move (arrive).
    this.backTo = { s, key: !this.follow && !this.toBottom && !this.scrollTo ? (this.topKey ?? this.sel) : null, dropped: droppedOf(cur) };
    // Its rows and held place go, and a read of cur this pane has out stops (restartView).
    this.restartView(cur);
    const from = this.sessionKey(cur);
    if (this.mem) letSession(this.mem, cur, false);
    // Above cur's versions: no row kept for one of cur's turns is taken for the copy's.
    if (!s.loaded && holdersOf(s) <= 1) s.version = Math.max(s.version, cur.version + 1);
    this.sessions[i] = s;
    s.leftFile = cur.file;
    this.movedOn = { n: (this.movedOn?.n ?? 0) + 1, record: r.copied ?? null, from: cur.id.slice(-4), to: s.id.slice(-4) };
    // What is kept by the sessions' versions and counts alone (the rows, the pins, the
    // Inspector's ledger) is made again.
    this.rowsKey = null;
    this.pinMemoKey = null;
    this.ledgerMemo = null;
    this.ledgerShown = null;
    this.ledgerJob = null;
    if (this.mem) this.mem.bytes = this.heldBytes();
    this.carryPins(from, this.sessionKey(s), cx);
    this.arrive();
  }
  // The pins of the session a move leaves are the pins of the one it goes to: taken when that
  // one has none, or was changed before they were (a pane going back to the session it left
  // for a copy brings what was pinned and unpinned there).
  carryPins(from, to, cx) {
    const src = this.pinStore.sessions[from];
    const dst = this.pinStore.sessions[to];
    if (!src || from === to || (dst ? !(src.at > dst.at) : !src.pins.length)) return;
    this.pinStore.sessions[to] = { at: src.at, pins: src.pins.map((p) => ({ ...p })) };
    // A pin whose number is not known yet gets it, and its save, in the copy.
    for (const p of src.pins) if (p.n == null && this.pinNums.has(`${from} ${p.id}`)) this.pinNums.set(`${to} ${p.id}`, null);
    this.pinChanged(to, cx);
  }
  // Once the copy a move went to is read (by this pane or the one it shares it with): the keys
  // the pane kept name the same turns under the copy's numbers, and a reader who was not at the
  // newest turn is back on the row that was at the top.
  arrive() {
    const m = this.backTo;
    if (!m) return;
    if (m.s !== this.current()) { this.backTo = null; return; }
    if (!m.s.loaded) return;
    this.backTo = null;
    const si = this.sessions.indexOf(m.s);
    const k = droppedOf(m.s) - m.dropped;
    if (k) this.shiftKeys(si, k);
    const key = k ? shiftKey(m.key, si, k) : m.key;
    if (key && !this.follow && !this.toBottom && !this.scrollTo) this.scrollTo = { key, how: "top" };
  }

  // Reads the transcript from s.offset in chunks. Herdr's interpreter interrupts a script
  // that runs too long, and an interrupt cannot be caught: it skips catch and finally. So
  // every step is short (a chunk's parse and apply run in slices of SLICE_MS, yielding with
  // cx.sleep(0)), every step leaves a heartbeat (readBeat), and watchRead() restarts a read
  // that stopped. readGen names the read in flight: an older one that wakes up quits.
  read(cx) {
    if (this.reading) { this.readAgain = true; return; }
    const s = this.current();
    // A refusal is for its session: another one (a /clear, a new session) is read.
    if (this.refused && this.refused.file !== s?.file) this.refused = null;
    if (!s || this.refused) return;
    // A session of this computer waits for the settings, which say whether its server reads it:
    // readPrefs starts the read, or the 1 s timer when they have not come (prefsLate).
    if (!s.on && !this.prefsLoaded && !this.prefsLate && !localNo()) { this.readHeld = true; return; }
    this.readHeld = false;
    // A Pinned or Trajectory pane on a session another pane found too large for the window
    // reads none of it (budget.js), counting the other panes and this pane's other sessions,
    // as the guard after each chunk does.
    // A session a Chat holds is trimmed past the budget, never refused.
    if (this.mem && this.mem.kind !== "chat" && !chatHolds(s) && !s.loaded && !s.offset) {
      const at = (w) => windowBytes(this.mem) + this.heldBytes(s) + fileBytes(fileKey(s.on, s.file), w);
      const w = shareWeight(s, this.paneWeight());
      if (at(w) > BUDGET && !fits(at(w) - windowBytes())) {
        // The panes already on it would fit without this one: this one stands back alone.
        if (heldElsewhere(s, this.mem) && at(w - (VIEW_WEIGHT[this.mem.kind] ?? 0)) <= BUDGET) this.standBack(s);
        else this.refuse(s);
        return;
      }
    }
    // Another session while the loading state is up: none of the first one's last write or
    // newest prompt, before its first chunk is read.
    if (this.opening && !this.opening.done && this.opening.list === this.sessions) this.openSwitch(s);
    // Another pane of the window is reading this session (budget.js claimRead): this one makes
    // no extractor call and follows its turns (followShared). Asked before a half-applied
    // chunk is taken for an interrupted read: it is the reader's, in flight.
    if (this.mem && !claimRead(this.mem, s, -1)) { this.readFollowing = true; return; }
    this.readFollowing = false;
    // A chunk applied only in part (an interrupt, a read superseded mid-apply, a throw):
    // its offset was never advanced, so reading on would apply its events twice. Start over.
    if (s.partial) this.restart(s, true, true);
    this.reading = true;
    this.readWaiting = false;
    this.readBeat = Date.now();
    const gen = (this.readGen = (this.readGen ?? 0) + 1);
    // This read, to the session's look (budget.js lookDue): a number is one pane's own.
    const readId = {};
    if (this.mem) claimRead(this.mem, s, gen);
    // The session this read claimed: a /clear can move the pane on before it ends (watchRead).
    this.readClaim = s;
    const live = () => this.readGen === gen && this.current() === s;
    // A read superseded with events of its chunk applied: the session stays in the pane's sum
    // (heldBytes), so its turns are counted all at once and the pane's total published before
    // the window's read turn is let go (finally).
    // Superseded by another session (a /clear adopting one), its excess is let go here
    // (trimOlder): the newer read's guard trims or refuses only its own session.
    const counted = () => {
      if (!this.sessions?.includes(s)) return;
      measure(s);
      this.trimOlder(s);
      if (this.mem) this.mem.bytes = this.heldBytes();
    };
    // The read's heartbeat; while it holds the window's turn, the turn's too (budget.js holdRead).
    const beat = () => { this.readBeat = Date.now(); if (this.mem) holdRead(this.mem, gen, this.readBeat); };
    // Runs fn over items, yielding after each SLICE_MS of work. False when superseded.
    const sliced = async (items, fn, cx) => {
      let t0 = now();
      for (let i = 0; i < items.length; i++) {
        fn(items[i]);
        if ((i & 15) === 15 && now() - t0 > SLICE_MS) {
          beat();
          await cx.sleep(0);
          if (!live()) return false;
          beat();
          t0 = now();
        }
      }
      return true;
    };
    cx.spawn(async (cx) => {
      try {
        do {
          this.readAgain = false;
          let chunk = CHUNK;
          let cap = READ_CHUNK;
          let retried = false;
          // Whether chunk is the size nextChunk grows to after a chunk that was used (not one
          // grown to fit a line longer than the last): that one is held to TIGHT_CHUNK.
          let grown = false;
          // By the whole session's count: turns let go of at the front, as many as came, would
          // leave the number held the same.
          const count = droppedOf(s) + s.turns.length;
          const wasLoaded = s.loaded;
          const before = this.newestSig();
          let grew = false;
          // A session on a machine whose session server answers is read through it (serverPull),
          // in place of the chunks below. A session that changes reader (its server lost, or come
          // back) starts over from the top: neither reader can go on from the other's state.
          // A session read through a server that was lost since (its machine forgotten): the
          // machine is asked first. One that cannot be reached keeps the turns the pane has and
          // says so, where slice 1's reader would start over and fail with nothing to show. The
          // same before slice 1's reader, when the window has no answer of the machine's.
          if (s.on && (s.srv ? !serverOn(s.on) : !machines().get(s.on)?.m?.ready)) {
            const m = await this.reach(s.on, cx, live);
            if (!live()) return;
            if (!m?.ready) throw unreached(s.on, this.reachTries);
          }
          // Waiting on this computer's link (opened, or connected again on its schedule, about
          // 18 s at most) is a wait like the extractor's, not a stalled read (watchRead).
          const linkUp = async () => {
            if (!windowState().ws?.up) this.catchLate(s, cx, gen, readId);
            this.readWaiting = true;
            beat();
            try { return await this.wsUp(cx); } finally { if (live()) { this.readWaiting = false; beat(); } }
          };
          // This computer's sessions: through its own server unless the switch is off or its
          // Node cannot run one (localOn).
          const srv = s.on ? serverOn(s.on) : this.localOn() && (await linkUp());
          if (!live()) return;
          if (!s.on && !srv && this.serverLocal !== true) this.wsLetGo();
          else if (!s.on && !srv && this.wsSubbed) { windowState().ws?.unsubscribe(this); this.wsSubbed = null; }
          const moved = Boolean(s.srv) !== srv && (s.srv || s.offset || s.turns.length);
          // Back from a server to the reader, with turns shown: the reader reads the file again
          // into a copy (shadow), and the pane keeps what it shows until the copy is whole
          // (shadowIn). s.srv stays set until then, so a read cut short does it again, and one
          // whose server answers again meanwhile goes on from the cursor it had. The same while
          // the pane shows the end of a file on another machine (tail, below), which its reader
          // now reads whole.
          let shadow = !srv && s.turns.length && (s.srv || (s.on && s.endTail)) ? this.shadowOf(s) : null;
          // The other way (the link is up again after a fallback), with the session whole: the
          // pane keeps its turns, and the server's take their places as they come, asked for
          // from no cursor with versions above these (serverPull, which leaves the count alone
          // until the server has read the whole file: srvKeep).
          const kept = moved && srv && !s.on && !s.srv && s.loaded && s.turns.length > 0;
          // The other way on another machine: the pane keeps its turns while the server's are read
          // into a copy (renew), and a tail it shows is one the server's own takes the place of
          // (endwin.js openEnd).
          const renewed = moved && srv && s.on && !s.srv && s.loaded && !s.endTail && s.turns.length > 0;
          const tailed = moved && srv && s.on && !s.srv && tailKept(this, s, capsOn(s.on));
          if (!shadow && !renewed) s.srv = srv;
          if (tailed) Object.assign(s, { cursor: null, vbase: s.version, srvV: 0 });
          else if (kept) Object.assign(s, { cursor: null, vbase: s.version, srvV: 0, srvKeep: true });
          else if (moved && !shadow && !renewed) this.restart(s, true);
          if (kept || (shadow && !s.endTail)) catchUp(s, readId);
          if (srv) {
            let got;
            const from = Date.now();
            for (let tries = 1; ; tries++) {
              const io = { gen, live, beat, readId };
              try { got = await (renewed ? this.renew(s, cx, io) : this.serverPull(s, cx, io)); } catch (e) {
                // The machine could not be reached, and its server is as it was (rpcOn): the same
                // read once more, after a wait, before the pane says so.
                const gone = s.on && e?.lost && live() && srvUp(s.on);
                if (gone && (tries >= LOST_TRIES || Date.now() - from >= LOST_SPAN_MS)) throw unreached(s.on, tries);
                if (!gone && (!live() || srvUp(s.on))) throw e;
                if (gone) {
                  if (this.mem) dropRead(this.mem, gen);
                  await cx.sleep(LOST_WAIT_MS * tries);
                  if (!live()) return;
                  beat();
                  continue;
                }
                got = LOST;
              }
              if (got !== LOST) break;
              // This computer's link dropped: once it is back (connected again, its server
              // started again if need be), the same read once more; down, the local reader.
              if (!s.on) {
                const back = tries < 2 && this.serverLocal === true && (await linkUp());
                if (!live()) return;
                if (!back) break;
                continue;
              }
              // Lost while it read (a call that could not run, or no daemon reached): the machine
              // is asked again at once, after the last loss too. Gone, the pane keeps its turns
              // and its cursor, and goes on from them once it answers. A server answers again (a
              // new daemon): the same read through it, LOST_TRIES times in all, which sends every
              // turn again when it is another server.
              forgetMachine(s.on);
              const m = await this.reach(s.on, cx, live);
              if (!live()) return;
              if (!m?.ready) throw unreached(s.on, this.reachTries);
              // A server that says hello and answers nothing else is none.
              if (m.server && tries >= LOST_TRIES) { Object.assign(m, { server: false, serverWhy: "no answer" }); serverOff(s.on); }
              if (!m.server) break;
              await cx.sleep(LOST_WAIT_MS * tries);
              if (!live()) return;
            }
            if (got === null) return;
            if (renewed && got !== LOST) s.srv = true;
            // The machine answers but its server does not, or this computer's link is down: the
            // reader, from the top, into a copy while the turns stay shown. A session that was the
            // reader's until now goes on from where it was.
            if (got === LOST && !renewed && s.turns.length) { shadow = this.shadowOf(s); if (!s.endTail) catchUp(s, readId); }
            else if (got === LOST && renewed) { /* s is as the reader left it. */ }
            else if (got === LOST) { this.restart(s, true); s.srv = false; } else grew = got;
            // The session moved on: an open search is asked of the server again.
            if (s.srv && this.query) this.askSearch(cx);
          }
          // A session on another machine with nothing read yet: the end of its file first (tail, a
          // session of its own), so the pane shows the newest turns, and then the whole file from
          // the top (shadow, the next time round). A file that fits one chunk is read whole by the
          // same call. Not a harness whose file is not read by bytes.
          let tail = s.on && !s.srv && !shadow && !s.offset && !s.turns.length && tailable(harnessOfFile(s.file)) ? this.shadowOf(s) : null;
          // Its server answers again: the next time round reads through it.
          let again = false;
          while ((shadow || !s.srv) && chunk && live()) {
            if (s.on && serverOn(s.on)) { again = true; break; }
            // The session this chunk is read into: the shadow or the tail while there is one.
            let rd = shadow ?? tail ?? s;
            // While the end of the file is shown, one chunk ends where that end did (tailN, below).
            const toTail = shadow && s.endTail && rd.offset < s.endTail.size ? s.endTail.size - rd.offset : Infinity;
            let c;
            let r;
            // One read at a time in the window (budget.js): its chunk's output, lines and events
            // are the read's peak.
            while (this.mem && !takeRead(this.mem, gen)) {
              this.readWaiting = true;
              beat();
              await cx.sleep(READ_TURN_MS);
              if (!live()) return;
            }
            // Over half the budget, smaller chunks: a smaller peak. Asked once the read has the
            // window's turn, since other panes read and grew while it waited.
            if (grown && this.mem && chunk > TIGHT_CHUNK && windowBytes() > BUDGET / 2) chunk = TIGHT_CHUNK;
            try {
              this.readWaiting = true;
              // The window's turn stays this read's while the call is out (budget.js takeRead).
              if (this.mem) holdRead(this.mem, gen, Date.now(), true);
              try { r = await readChunk(rd, tail && !tail.offset ? -chunk : rd.offset, Math.min(chunk, toTail)); } finally { if (this.mem) holdRead(this.mem, gen, Date.now(), false); }
              if (!live()) return;
              this.readWaiting = false;
              beat();
              if (r.code !== 0) throw new Error(`The extractor stopped (exit ${r.code}): ${clean(r.stderr) || "no message"}`);
              c = newChunk();
              if (!(await sliced(r.stdout.split("\n"), (line) => parseLine(c, line), cx))) return;
            } catch (e) {
              // One more try with a quarter of the bytes before the error banner.
              if (retried) throw e;
              retried = true;
              // Its machine went away: asked again first, with waits between (reach), the window's
              // read turn let go meanwhile.
              if (e?.lost?.on) {
                if (this.mem) dropRead(this.mem, gen);
                const m = await this.reach(s.on, cx, live);
                if (!live()) return;
                if (!m?.ready) throw unreached(s.on, this.reachTries);
              }
              chunk = Math.max(1 << 20, Math.floor(chunk / 4));
              continue;
            }
            retried = false;
            if (tail && !tail.offset) {
              // The whole file, or none: the session's own first chunk.
              if (!c.at) { tail = null; rd = s; } else startTail(tail, c.at);
            }
            if (c.missing) { rd.missing = true; break; }
            rd.missing = false;
            if (replaced(rd, c)) {
              // Transcripts only grow. A shorter file, or one that starts differently, was
              // replaced: read it again from the top.
              if (shadow) { forgetSize(shadow); shadow = this.shadowOf(s); } else { if (tail) forgetSize(tail); tail = null; this.restart(s); }
              chunk = CHUNK;
              cap = READ_CHUNK;
              grown = false;
              continue;
            }
            if (c.head && !rd.head) rd.head = c.head;
            rd.size = c.size;
            // From here until the offset moves, rd holds part of this chunk.
            rd.partial = true;
            if (c.rewind) rewindTail(rd);
            // No perl on this machine: the reader fell back to jq's raw read (core/lines.sh).
            if (c.noPerl) this.noPerl = true;
            // A line too long to read (extract.sh's line_max) was skipped: counted for the debug report,
            // and noted in the list after the turn it fell in (noteSkip).
            if (c.skipped) { rd.skipped = { lines: (rd.skipped?.lines ?? 0) + 1, bytes: (rd.skipped?.bytes ?? 0) + c.skipped }; noteSkip(rd, c.skipped); }
            // Once read in full, a prompt or end of turn that turns up was seen as it happened.
            if (rd.clock && rd.loaded) {
              const at = Date.now();
              for (const e of c.events) if (e.k === "p" || e.k === "d" || e.k === "i") e.at = at;
            }
            if (!(await sliced(c.events, (e) => apply(rd, e), cx))) { counted(); return; }
            if (c.events.length && rd !== tail) grew = true;
            rd.offset += c.used;
            // How many turns the whole file has up to there: the newest shown is the last of them.
            if (shadow && s.endTail && rd.offset === s.endTail.size) shadow.tailN = rd.turns.length;
            rd.partial = false;
            // The chunk is applied: its output and events go now, before anything waits.
            const { cut, used } = c;
            c = null;
            r = null;
            // The chunk's turns measured in slices, then the window's guard (budget.js), still
            // in this read's turn: no other read starts until this one's estimate is counted.
            while (this.mem && !measure(rd, now() + SLICE_MS)) {
              beat();
              await cx.sleep(0);
              // Superseded (a /clear, a retry) with the chunk applied: counted, and it applies
              // nothing more.
              if (!live()) { counted(); return; }
              beat();
            }
            // The shadow is counted with the window: past the budget it is let go, and the
            // session is read from the top as it was before (restart), its turns gone meanwhile.
            // The tail too, before it is shown.
            if (rd !== s && this.mem && !fits(sessionBytes(rd, shareWeight(s, this.paneWeight())))) {
              forgetSize(rd);
              shadow = null;
              tail = null;
              this.restart(s, true);
              s.srv = false;
              chunk = CHUNK;
              cap = READ_CHUNK;
              grown = false;
              continue;
            }
            if (rd === s && this.guard(s)) return;
            if (this.mem) dropRead(this.mem, gen);
            if (rd === s) this.tellSharers(s);
            // How much of the whole file is read, for the line over the tail.
            else if (shadow && s.endTail) { Object.assign(s, { offset: rd.offset, size: rd.size }); cx.notify(); }
            if (rd.offset < rd.size) cap = readCap(cap, cut, chunk, CHUNK);
            grown = used > 0;
            chunk = nextChunk(rd, used, chunk, Math.min(cap, chunk * 2));
            // The file's end is read: shown, and the whole file is next (readAgain). With no turn
            // in it, the file is read from the top as it was.
            if (tail && !chunk) {
              forgetSize(tail);
              if (showTail(s, tail)) { s.loaded = true; this.readAgain = true; grew = true; cx.notify(); break; }
              tail = null;
              chunk = CHUNK;
              cap = READ_CHUNK;
              grown = false;
            }
            if (!s.loaded) cx.notify();
            // Once a session for every pane on it, and again every LOOK_EVERY ms (budget.js
            // lookOf): another one on the list is statted and peeked on its own.
            if (!s.loaded && this.lookWanted(s) && lookDue(s, readId)) this.openPeek(s, cx, readId);
            // Let the panel draw the new percentage before the next chunk.
            beat();
            await cx.sleep(0);
            if (!live()) return;
            beat();
          }
          if (!live()) return;
          if (again) {
            for (const x of [shadow, tail]) if (x) forgetSize(x);
            this.readAgain = true;
            continue;
          }
          // The copy is whole: it takes the place of what the pane showed.
          if (tail?.missing) s.missing = true;
          if (shadow?.missing) {
            // The transcript is gone: the pane keeps the turns it shows and says so, as the
            // local reader does without a copy. s.srv stays set, so the next read makes a copy
            // from the top again: the local reader cannot go on from the server's state.
            // wsFollow below does nothing while the link is down.
            forgetSize(shadow);
            shadow = null;
            s.missing = true;
          } else if (shadow) {
            this.shadowIn(s, shadow);
            shadow = null;
            if (this.guard(s)) return;
          }
          s.loaded = true;
          s.error = null;
          s.lost = null;
          this.readStalls = 0;
          if (this.lookWanted(s)) this.openStat(s, cx);
          // Following the newest turn (nothing moved the selection away): keep it on the newest.
          // Following, a read that grew the running reply keeps the view at the bottom too
          // (newestSig does not change while a reply grows; see stickCheck).
          if ((droppedOf(s) + s.turns.length !== count || !this.sel) && this.follow) this.followNewest();
          else if (this.follow && wasLoaded && grew && this.view !== "pinned" && !this.outlined()) this.toBottom = true;
          else if (wasLoaded) this.noteNew(before);
          this.arrive();
          this.keepLand();
          this.shareSeen = this.shareMark(s);
          this.tellSharers(s);
          // Read through this computer's server: its pushes follow the session from here.
          // Not while only its tail is shown (endwin.js): a push holds turns by their numbers.
          if (s.srv && !s.on && !s.endTail) this.wsFollow(s, cx);
        } while (this.readAgain && live());
      } catch (e) {
        if (this.readGen === gen) {
          // A throw mid-apply: drop the half-applied chunk so no later read repeats it.
          if (s.partial) this.restart(s, true, true);
          s.error = e?.lost?.on ? `${e.lost.on} can't be reached` : String(e?.message ?? e);
          // Its machine gave no answer: said once, by the banner (lostNow), and read again
          // by the 5 s timer (lostDue).
          s.lost = e?.lost ? { ...e.lost, at: Date.now(), since: s.lost?.since ?? Date.now() } : null;
        }
      } finally {
        if (this.mem) { dropRead(this.mem, gen); releaseRead(this.mem, s, gen); }
        caughtUp(s, readId);
        // A read that was superseded (watchRead, a retry) leaves the flags to the newer one.
        if (this.readGen === gen) {
          this.reading = false;
          this.readWaiting = false;
          this.readBeat = null;
          this.readClaim = null;
          // What this read did is this pane's own: not followed again (followShared).
          if (this.current() === s) this.shareSeen = this.shareMark(s);
          if (this.sessions.includes(s)) this.tellSharers(s);
          // The pane moved to another session while this one was read (/clear, a pick):
          // the read asked for meanwhile is for that session, so start it now.
          if (this.readAgain && this.current() && this.current() !== s) this.read(cx);
        }
        cx.notify();
      }
    });
  }

  // Reads session s through its machine's session server (protocol v1, turns): every turn
  // changed since the pane's cursor (s.cursor; all of them with none), page by page, a turn too
  // large for one reply fetched in pieces (turn). The session's header and each turn take the
  // place of what the pane held, the sender rules marked here (markTurn), and the cursor taken
  // after the last page. Asked again while the server has not read the whole file (its offset
  // and size show as the loading percentage). io: the read's gen, live, beat and readId
  // (read()). Whether any turn came; null when it stopped (superseded, or the window's guard).
  async serverPull(s, cx, io) {
    const { gen, live, beat, readId } = io;
    const addr = serverAddr(s.file);
    let grew = false;
    let rounds = 0;
    // The newest page first (pullEnd), at the start and after a window's server was replaced.
    let end = true;
    for (;;) {
      if (end) {
        end = false;
        const e = io.of ? await renewOpen(this, io.of, s, capsOn(s.on), this.endIo(s, cx, io)) : await this.pullEnd(s, cx, io);
        if (e === null) return null;
        if (e === "tail") return true;
        if (e) grew = true;
      }
      let next = null;
      let page = 0;
      let last = null;
      let again = false;
      do {
        // One read at a time in the window (budget.js), held while the call is out.
        while (this.mem && !takeRead(this.mem, gen)) {
          this.readWaiting = true;
          beat();
          await cx.sleep(READ_TURN_MS);
          if (!live()) return null;
        }
        this.readWaiting = true;
        if (this.mem) holdRead(this.mem, gen, Date.now(), true);
        let r;
        if (!io.of && !this.wsPush) this.catchLate(s, cx, gen, readId);
        // A push this computer's server sent, or the page a follow brought (wsTake), stands for
        // the first page.
        const first = page === 0 && !next && !io.of;
        try {
          r = first ? this.wsTake(s) : null;
          if (!r) {
            const asked = rpcOn(s.on, "turns", farAsk(s.on, capsOn(s.on), { ...addr, since: s.cursor ?? null, next, wait_ms: SERVER_PULL_MS }), this);
            r = await (first && s.on && s.cursor ? this.orPushed(s, asked) : asked);
          }
        } catch (e) {
          // A next token the server refuses (its daemon was replaced between two pages, or the
          // session read again from the top): the round starts again from page 1, at most
          // ROUND_RESTARTS times. One ended because its pane closed (cancelled) just stops.
          if (e?.code === "cancelled" && !live()) return null;
          if (e?.code !== "bad_cursor" || !next || ++rounds > ROUND_RESTARTS) throw e;
          r = null;
        } finally { if (this.mem) holdRead(this.mem, gen, Date.now(), false); }
        if (!live()) return null;
        // The push held nothing the pane lacks: no page, and nothing asked of the server.
        if (r === SAME) {
          this.readWaiting = false;
          beat();
          if (this.mem) dropRead(this.mem, gen);
          return grew;
        }
        if (!r) { again = true; break; }
        this.readWaiting = false;
        beat();
        page++;
        // The file was replaced, or the server is another one: it sends every turn again.
        if (r.replaced && page === 1 && s.cursor) {
          // One that shows turns, or is known to have none, keeps what it shows meanwhile (renew).
          if (io.of) return AGAIN;
          if (s.loaded) return this.renew(s, cx, io);
          this.restart(s);
          // It held a window: this reply (every turn again) is dropped, and the session opens
          // at its end again (pullEnd), with as many turns as it held.
          if (winOf(s).back != null) { end = true; break; }
        }
        // The pane's versions are the server's plus vbase. One moved on here since the last
        // reply (a trim, new sender rules) moves vbase on, so the server's next ones land above it.
        if (s.version > (s.srvV ?? 0) + (s.vbase ?? 0)) s.vbase = s.version - (s.srvV ?? 0);
        const vbase = s.vbase ?? 0;
        const head = fromWire(r.session ?? {});
        delete head.openN;
        for (const k of MOD_KEYS) delete head[k];
        // The version keys the pane's drawn rows: it moves once this page's turns are in (below),
        // not before a big turn's pieces are fetched, so a draw meanwhile keeps nothing old under
        // the new version.
        const shown = s.version;
        Object.assign(s, head);
        s.srvV = head.version ?? 0;
        s.version = shown;
        // The turns the window's budget let go of (budget.js trim) are not taken back, and
        // the rest keep their numbers less those, as trim gave them. Counted again after a big
        // turn's pieces: another pane joining the session meanwhile can trim it (joined).
        for (const w of r.turns ?? []) {
          // A turn before the ones held changed: its rows from the server are asked for again.
          if (w.n <= droppedOf(s)) { feedStale(s, w.n); continue; }
          const t = w?.big ? await this.serverTurn(s, addr, w.n, live) : fromWire(w);
          if (!live()) return null;
          const cut = droppedOf(s);
          // Let go of while its pieces came (another pane's trim): its rows from the server too.
          if (w.n <= cut) { feedStale(s, w.n); continue; }
          t.v += vbase;
          if (cut) {
            t.n -= cut;
            if (t.answeredIn) t.answeredIn = Math.max(0, t.answeredIn - cut) || null;
            if (t.answeredBy) t.answeredBy = Math.max(0, t.answeredBy - cut) || null;
          }
          markTurn(t, s.senders);
          s.turns[t.n - 1] = t;
          grew = true;
        }
        s.version = Math.max(s.version, s.srvV + vbase);
        next = r.next ?? null;
        last = r;
        // The window's guard after each page, as slice 1's reader runs it after each chunk: a
        // session past the budget keeps its newest turns (or is let go) before the next page
        // comes, not once every page of the round is in.
        if (next) {
          while (this.mem && !measure(s, now() + SLICE_MS)) {
            beat();
            await cx.sleep(0);
            if (!live()) return null;
            beat();
          }
          if (this.pullGuard(s, io)) return null;
          if (this.mem) dropRead(this.mem, gen);
        }
      } while (next && live());
      if (!live()) return null;
      if (again || end) {
        if (this.mem) dropRead(this.mem, gen);
        continue;
      }
      const cut = droppedOf(s);
      // A pane taken back from the local reader with its turns (read: srvKeep) keeps the ones
      // past the server's count until the server has read the whole file.
      if (!s.srvKeep || last.loaded) s.turns.length = Math.max(0, last.count - cut);
      if (last.loaded) delete s.srvKeep;
      this.linkHead(s, last);
      while (this.mem && !measure(s, now() + SLICE_MS)) {
        beat();
        await cx.sleep(0);
        if (!live()) return null;
        beat();
      }
      if (this.pullGuard(s, io)) return null;
      if (this.mem) dropRead(this.mem, gen);
      this.tellSharers(s);
      io.last = last;
      if (last.loaded || last.missing) return grew;
      cx.notify();
      if (!io.of && this.lookWanted(s) && lookDue(s, readId)) this.openPeek(s, cx, readId);
      beat();
      await cx.sleep(0);
      if (!live()) return null;
      beat();
    }
  }
  // The session's header from the last reply of a round, once s holds the round's turns. The
  // header points at its own turns (the running update, a guessed end) by number
  // ({ $turn: n }): decoded again now, so they are the pane's turns of that number, as the
  // reader's are. One the budget let go of leaves its key null.
  linkHead(s, last) {
    const cut = droppedOf(s);
    const byN = [];
    s.turns.forEach((t, i) => { byN[i + cut] = t; });
    const linked = fromWire(last.session ?? {}, byN);
    const openN = Array.isArray(linked.openN) ? linked.openN : [];
    for (const k of [...MOD_KEYS, "openN", "version"]) delete linked[k];
    Object.assign(s, linked);
    s.open = openN.map((n) => byN[n - 1]).filter(Boolean);
    for (const k of ["updateAt", "guess"]) if (s[k] && typeof s[k] === "object" && !s[k].turn) s[k] = null;
    s.calls = new Map();
    s.xTurn = null;
    s.cursor = last.cursor;
    notePull(s);
    s.missing = Boolean(last.missing);
  }
  // Session s read again from another server (a daemon that was replaced, or one that let the
  // session go) while every pane on it keeps the turns it has: into a copy, by the same pull
  // (io.of), which takes their place once it is read (endwin.js renewIn). Until then s keeps its
  // old cursor, so a read cut short does all of this again. A copy the window has no room for
  // beside s: s starts over, with its loading state. As serverPull's own answers.
  async renew(s, cx, io) {
    catchUp(s, io.readId);
    this.tellSharers(s);
    cx.notify();
    for (let tries = 0; ; tries++) {
      const t = Object.assign(this.shadowOf(s), { srv: true, cursor: null, vbase: 0, srvV: 0 });
      const to = { ...io, of: s, over: false, last: null };
      const got = await this.serverPull(t, cx, to);
      if (to.over) {
        if (!io.live()) return null;
        forgetSize(t);
        this.restart(s, true);
        return this.serverPull(s, cx, io);
      }
      if (got === null) return null;
      if (got === AGAIN) {
        if (tries >= ROUND_RESTARTS) throw new Error("The session server was replaced again and again while it was read");
        continue;
      }
      // The file is gone: the turns read so far stay, and the pane says so.
      if (to.last.missing) { s.missing = true; return false; }
      // Sender rules given meanwhile.
      if (t.senders !== s.senders) for (const x of t.turns) markTurn(x, s.senders);
      const grew = renewIn(this, s, t);
      this.linkHead(s, to.last);
      s.srvV = t.srvV;
      s.vbase = s.version - s.srvV;
      if (this.guard(s)) return null;
      this.tellSharers(s);
      return grew;
    }
  }
  // The window's guard for a pull: on a copy (renew), whether it fits beside the session it is of.
  pullGuard(s, io) {
    if (!io?.of) return this.guard(s);
    measure(s);
    if (this.mem && !fits(sessionBytes(s, shareWeight(io.of, this.paneWeight())))) io.over = true;
    return io.over;
  }
  // A read of this computer's server that is not back after CATCH_MS (a server starting, or
  // reading a large file anew after a sleep) says so too, once a read: the turns shown may not be
  // the newest. Not on another machine, where a call can take that long every time.
  catchLate(s, cx, gen, readId) {
    if (s.on || !s.loaded || readId.late) return;
    readId.late = true;
    this.after(cx, CATCH_MS, (cx) => {
      if (!this.reading || this.readGen !== gen || this.current() !== s) return;
      catchUp(s, readId);
      this.tellSharers(s);
      cx.notify();
    });
  }
  // Whether the pane shows turns that are being read again, so the newest may be missing.
  catchingUp() {
    const s = this.current();
    return Boolean(s?.loaded && !s.endTail && !s.error && catching(s));
  }
  // A Chat's session with nothing read opens at its end (endwin.js paneOpen), and serverPull
  // goes on from its cursor. null: the read stopped. "tail": a tail is shown. true: the page is
  // in. false: the whole pull.
  pullEnd(s, cx, io) { return paneOpen(this, s, capsOn(s.on), () => this.endIo(s, cx, io)); }
  // What endwin.js needs of this pane for session s. io: a read's (serverPull), which holds the
  // window's read turn while a request is out; none for a page before, asked outside a read.
  endIo(s, cx, io = null) {
    const addr = serverAddr(s.file);
    const live = io?.live ?? (() => !this.forgotten && this.sessions.includes(s));
    const ask = (f) => rpcOn(s.on, "turns", farAsk(s.on, capsOn(s.on), { ...addr, ...f, wait_ms: SERVER_PULL_MS }), this);
    return {
      pane: this, caps: capsOn(s.on), live,
      ask: io ? (f) => this.heldAsk(io, cx, () => ask(f)) : ask,
      big: (n) => this.serverTurn(s, addr, n, live),
      mark: (t) => markTurn(t, s.senders),
      sleep: (ms) => cx.sleep(ms),
      tick: () => { io?.beat(); if (!this.resting) cx.notify(); },
      shifted: (k) => this.trimmedAll(s, k),
      guard: () => this.pullGuard(s, io),
      done: () => {
        if (io && this.mem) dropRead(this.mem, io.gen);
        for (const p of [this, ...sharers(s)]) if (p.mem) p.mem.bytes = p.heldBytes();
        this.tellSharers(s);
      },
    };
  }
  // One call of a read, which waits for the window's read turn and holds it while the call is
  // out (budget.js takeRead), as serverPull's own pages do. null when the read stopped.
  async heldAsk({ gen, live, beat }, cx, call) {
    while (this.mem && !takeRead(this.mem, gen)) {
      this.readWaiting = true;
      beat();
      await cx.sleep(READ_TURN_MS);
      if (!live()) return null;
    }
    this.readWaiting = true;
    if (this.mem) holdRead(this.mem, gen, Date.now(), true);
    let r;
    try { r = await call(); } finally { if (this.mem) holdRead(this.mem, gen, Date.now(), false); }
    if (!live()) return null;
    this.readWaiting = false;
    beat();
    return r;
  }
  // Whether this pane wants every turn before the ones held of s, wherever its reader is: it
  // shows its Trajectory, with no rows from the session's server (fedBy). Or it searches, and s
  // is a session above the current one (before a /clear) whose result from the server has a
  // match in a turn not held: the count and the step to an older match are the current
  // session's alone (olderMatches), so those turns come and are counted and stepped to as turns
  // held. A search with no result of the server's to draw from does not (the server has no
  // search, refused this one, or failed): the pane searches the turns it holds and says so
  // (searchPart).
  olderAll(s) {
    if (this.traj && !this.fedBy(s)) return true;
    const q = this.filterText();
    const view = q ? this.searchView(s, q) : null;
    return Boolean(view) && s !== this.current() && this.view !== "pinned" && olderHits(view.set, droppedOf(s)) > 0;
  }
  // What a search's count covers when it is not the whole session: the pane's own search of
  // the turns it holds of a session held by its end (" in the newest 50 turns"), or "".
  searchPart() {
    const s = this.current();
    const q = this.filterText();
    if (!s || !q || this.view === "pinned" || !droppedOf(s) || this.searchView(s, q)) return "";
    return ` in the newest ${s.turns.length.toLocaleString("en-US")} turns`;
  }
  // Whether this pane's Trajectory gets the rows of the turns it does not hold of s from the
  // session's server (ledgerfeed.js), so those turns stay out of the pane: the server has the
  // ledger op and gives a session by its end. Else every turn comes, as before (olderAll).
  fedBy(s) {
    if (!this.traj || this.pinnedPane) return false;
    const caps = capsOn(s.on);
    return feedOk(caps) && endOk(caps);
  }
  // Whether the Trajectory holds the first k turns held of s: its selected row is of one.
  fedKeeps(s, k) {
    const si = this.sessions.indexOf(s);
    const m = /^(?:tr:)?(\d+):(\d+)(?=:|$)/.exec(this.tsel ?? "");
    return Boolean(m) && Number(m[1]) === si && Number(m[2]) <= k;
  }
  // Whether the rows of the first k turns held of s are here from its server already, for a
  // Trajectory that would list them once the turns go (endwin.js letGo).
  fedFor(s, k) { return feedReady(s, droppedOf(s) + k); }
  // The highest turn of s whose rows are wanted from its server: the turns not held, and the
  // ones the window lets go of next.
  feedUpto(s) {
    const caps = capsOn(s.on);
    return droppedOf(s) + (this.olderAll(s) || sideOn(s, this) ? 0 : letGo(s, caps, this, false));
  }
  // The sender rules as the settings file has them, for the server to mark the turns by.
  feedSenders() {
    const m = this.feedSendersMemo;
    if (m?.ver === this.senderListVer) return m.list;
    const list = (this.senderList ?? []).map((r) => ({ name: r.name, ...(r.prefix ? { prefix: r.prefix } : {}), ...(r.pattern ? { pattern: r.pattern } : {}), ...(r.on ? {} : { on: false }) }));
    this.feedSendersMemo = { ver: this.senderListVer, list };
    return list;
  }
  // The sessions whose older rows a pull is due for now.
  feedDue() {
    if (!this.traj || this.resting) return [];
    return this.sessions.filter((s) => {
      if (!s?.srv || !s.loaded || !this.fedBy(s)) return false;
      // A subagent's late notice changes a row of a turn that is not held.
      feedAgents(s);
      return feedWants(s, capsOn(s.on), this.feedUpto(s), () => rowsRoom(s));
    });
  }
  // Asks each such session's server for the rows (ledgerfeed.js feedPull). A server that
  // cannot give them is left: the turns come instead (olderAll).
  feedCheck(cx) {
    for (const s of this.feedDue()) {
      const addr = serverAddr(s.file);
      const caps = capsOn(s.on);
      const io = {
        caps, far: Boolean(s.on), senders: this.feedSenders(), room: () => (this.mem ? makeRoom(s) : Infinity),
        ask: (op, f) => rpcOn(s.on, op, { ...addr, ...f }, this),
        live: () => !this.forgotten && this.sessions.includes(s),
        sleep: (ms) => cx.sleep(ms),
        tick: () => { if (!this.resting) cx.notify(); },
      };
      const upto = this.feedUpto(s);
      cx.spawn(async (cx) => {
        const got = await feedPull(s, io, upto);
        if (this.forgotten) return;
        if (got === "failed" && feedOf(s).fails >= FEED_FAILS) feedOff(caps);
        if (!this.resting) cx.notify();
        const wait = feedOf(s).wait - Date.now();
        if (wait <= 0 || got === "ok" || got === "off") return;
        await cx.sleep(wait);
        if (!this.forgotten && !this.resting) cx.notify();
      });
    }
  }
  // After k turns of s went from the front of what is held (k under 0: came). before: ahead of
  // the pane's keys moving, when the Trajectory's keys of the turns that go take the keys the
  // server's rows have (goneKey); after: its keys of rows from the server whose turns are held
  // now take the turns' own (heldKey).
  feedKeys(s, si, k, before) {
    if (before && !(k > 0 && this.fedBy(s))) return;
    if (!before && k < 0) feedTidy(s);
    const cut = droppedOf(s);
    const to = before ? (key) => goneKey(key, si, k, cut - k) : (key) => { const p = oldParts(key); return p && p.si === si ? heldKey(key, cut) : key; };
    for (const f of ["tsel", "tselAuto", "tnewest", "tscrollTo", "ttop"]) if (this[f] != null) this[f] = to(this[f]);
    if (this.tback?.key != null) this.tback = { ...this.tback, key: to(this.tback.key) };
  }
  // The reader picked the row of a turn that is not held: the turns back to it come (reachFor),
  // so the Chat can show it, as it does any turn picked here.
  reachRow(key, cx) {
    const p = oldParts(key);
    const s = p ? this.sessions[p.si] : null;
    if (s && cx) this.reachFor(s, p.n, cx, { row: true });
  }
  // What the line over a session held by its end depends on, and what olderPlan asks by. The
  // Inspector's rows leave room for a page: they go before it would not fit (rowsFirst).
  endOpts(s) {
    return { caps: capsOn(s.on), room: !this.mem || windowBytes() - windowRows() <= BUDGET * OLDER_ROOM, all: this.olderAll(s) || sideOn(s, this) };
  }
  // The line over session s's turns (endwin.js endNote), or null for one held whole.
  endLine(s) { return s.endTail || droppedOf(s) ? endNote(s, this.endOpts(s)) : null; }
  // The page before what the pane holds of its session when one is wanted, or the turns far
  // from the view let go (endwin.js paneCheck), for each session the pane shows. Run after a
  // draw that found it due (olderNow), and from the 1 s timer; never while the window rests.
  olderCheck(cx) { this.feedCheck(cx); paneCheck(this, cx); }
  olderNow() { return paneDue(this) || this.feedDue().length > 0; }
  // Whether this computer's sessions are read through its server: the switch is on (it is
  // unless the settings say false) and nothing says this computer cannot run one (localNo).
  localOn() { return this.serverLocal === true && !localNo(); }
  // Whether this computer's link is up, opened for the window first if need be (localLink).
  // Never when localOn is false: no link is opened, and no server started here.
  wsUp(cx) { return this.localOn() ? localLink(cx, this, { info: localWsInfo, mod: wsModule, shown: windowShown, backoff: this.wsBackoff }).ready() : Promise.resolve(false); }
  // The switch turned off: this pane no longer follows through the link, and once no pane
  // does, the window lets it go. Left open, a link with nothing to follow would see the server
  // end after its idle time, and reconnecting would start the server here again, switch off.
  wsLetGo() {
    this.wsSubbed = null;
    const w = windowState();
    const link = w.ws;
    if (!link) return;
    link.unsubscribe(this);
    if (link.subs.size) return;
    w.ws = null;
    link.close();
  }
  // Follows session s by this computer's server's pushes (one subscription per pane): a change
  // is read with turns since the cursor, or with the push itself when it covers the cursor
  // (wsTake); a new transcript in the folder is looked up (/clear); the link going down has the
  // pane read again, with the local reader.
  wsFollow(s, cx) {
    const link = windowState().ws;
    if (!link?.up || this.wsSubbed === s) return;
    this.wsSubbed = s;
    link.subscribe(this, {
      addr: serverAddr(s.file),
      cursor: () => (this.current() === s ? (s.cursor ?? null) : null),
      push: (p) => this.wsPushed(s, p, cx),
      // Resting: the subscription is let go at once, and the read waits for the window (wake).
      lost: () => { if (this.wsSubbed === s) this.wsSubbed = null; if (!this.forgotten && !this.resting && this.current() === s && s.srv) { this.read(cx); cx.notify(); } },
    });
  }
  wsPushed(s, p, cx) {
    if (this.forgotten || this.current() !== s) return;
    const turns = p.kind === "appended" || p.kind === "updated";
    // A push that ends where the pane already is (a read already out brought the same turns)
    // has nothing for it: no read, and no draw. It answers no wait either (wsAwait): the change
    // the pane waits on is a later one, whose own push may never come.
    const old = turns && this.wsBehind(s, p.ok?.cursor);
    if (!old) this.wsOwed = null;
    if (p.kind === "new") { this.lookSoon(cx); return; }
    if (old && !this.reading) return;
    this.wsPush = turns ? { since: p.since, ok: p.ok, file: s.file } : null;
    // The read draws when it ends (and while a long one runs): no draw of its own here.
    this.read(cx);
  }
  // Whether cursor (a push's last) is of the pane's own file as this server read it, and no
  // newer than the pane's cursor: every turn it could bring is here already.
  wsBehind(s, cursor) {
    const b = parseSeq(s.cursor?.seq);
    const c = parseSeq(cursor?.seq);
    return Boolean(b && c && c.gen === b.gen && c.version <= b.version && (cursor.head ?? null) === (s.cursor.head ?? null) && !s.missing);
  }
  // Whether this computer's server follows the pane's session for it now, so each change comes
  // as a push: the link is up and the server answered this pane's subscribe (a subscribe still
  // out, or one the server refused, is not a follow). Never an OpenCode session: the server
  // watches no file for one, it reads the database again on a timer (server/watch.js DB_MS).
  wsPushing() {
    const s = this.current();
    if (!s || s.on || !s.srv || this.wsSubbed !== s || harnessOfFile(s.file) === "opencode") return false;
    return windowState().ws?.following(this) === true;
  }
  // The pane heard of a change (the folder watcher, or the terminal's turn or status). Not
  // followed by pushes, it reads at once. Followed, it asks nothing, since the same change comes
  // as a push, but it waits for that push no longer than WS_OWED_MS: a server that could not
  // read the session, lost its watcher, or stopped answering sends none, and the read then asks
  // for the turns, which shows the server's error or ends as a stalled read (watchRead). A
  // change heard of just after a push waits too, since nothing says that push was this change's:
  // the next push that brings turns ends the wait, so a run of writes asks once, after its last.
  changed(cx) {
    this.fastWake(cx);
    if (!this.wsPushing()) { this.read(cx); return; }
    this.wsAwait(cx);
  }
  wsAwait(cx) {
    const s = this.current();
    if (this.wsOwed?.s === s) return;
    const owed = (this.wsOwed = { s });
    this.after(cx, WS_OWED_MS, (cx) => {
      if (this.wsOwed !== owed) return;
      this.wsOwed = null;
      if (!this.forgotten && this.current() === s && s.srv) this.read(cx);
    });
  }
  // Herdr's folder watcher saw the session's file change.
  fileWritten(cx) { this.changed(cx); }
  // The last push, as the first page of a read, when it holds every turn changed since the
  // pane's cursor: sent from that cursor or an earlier one, by the same server, on the same file,
  // and made at that cursor or a later one. A push read late (it waited while a read already out
  // brought the pane past it) is older than the pane: its turns and count would take it back.
  wsTake(s) {
    const p = this.wsPush;
    this.wsPush = null;
    if (!p || (p.on ?? null) !== (s.on ?? null) || p.file !== s.file || !p.ok) return null;
    // It ends where the pane is: the read that was out brought its turns already.
    if (s.loaded && this.wsBehind(s, p.ok.cursor)) return SAME;
    const a = parseSeq(p.since?.seq);
    const b = parseSeq(s.cursor?.seq);
    const c = parseSeq(p.ok.cursor?.seq);
    if (!a || !b || !c || a.gen !== b.gen || c.gen !== b.gen || a.version > b.version || c.version < b.version) return null;
    const head = s.cursor.head ?? null;
    if ((p.since.head ?? null) !== head || (p.ok.cursor.head ?? null) !== head) return null;
    return p.ok;
  }
  // The page a follow on another machine brought with a change (p, as wsPush), given to the pane
  // that reads s: a turns request of its own already out takes it in place of its reply.
  farPushed(s, p, cx) {
    const by = readerOf(s) ?? this;
    if (by === this || by.farTake) by.wsPush = p;
    if (by.farTake) by.farTake(); else this.read(cx);
    cx.notify();
  }
  // The reply to a turns request out on another machine (asked), or the page a follow brings
  // meanwhile, whichever comes first. A page with only a part of the turns is let go while the
  // request is young (partial): its reply is on its way with them all.
  async orPushed(s, asked) {
    const from = Date.now();
    try {
      for (;;) {
        const r = await Promise.race([asked, new Promise((take) => { this.farTake = () => take(null); })]);
        if (!r && partial(this.wsPush?.ok, from)) { this.wsPush = null; continue; }
        const got = r ?? this.wsTake(s);
        if (got) return got;
      }
    } finally { this.farTake = null; this.wsPush = null; }
  }
  // The follows of session s get no answer: said by the banner (lostNow), unless a read is out,
  // which says it itself.
  farSilent(s, tries, cx) {
    if (s.lost || this.lost || this.reading) return;
    s.lost = { ...unreached(s.on, tries).lost, at: Date.now(), since: Date.now() };
    s.error = `${s.on} can't be reached`;
    this.tellSharers(s);
    cx.notify();
  }
  // Follow f answered. back: the ones before it did not. The banner goes: with the read of a
  // change, or here when there is none.
  farHeard(s, f, back, cx) {
    if (back && this.lost) this.resolve(cx);
    if (!s.lost || f.replaced || (f.woke !== "timeout" && f.woke !== "new")) return;
    s.lost = null;
    s.error = null;
    this.tellSharers(s);
    cx.notify();
  }
  // Whether the 5 s timer reads the session while its agent works: yes on this computer.
  farDue() {
    const s = this.current();
    return !s?.on || readDue(s, windowState().waits?.get(fileKey(s.on, s.file))?.farOut);
  }
  // One turn sent in pieces (turn), from char 0 until the whole of it is here. Each later piece
  // names the version the first one gave (tv), so the server cuts it from the same text; one
  // that comes back of another version (the server no longer had that text) or from another
  // place starts the turn over from char 0, at most TURN_RESTARTS times. live: whether the read
  // that asked still stands; once it does not (its pane closed, or it was superseded) no further
  // piece is asked for and the answer is null.
  async serverTurn(s, addr, n, live = () => true) {
    let json = "";
    let tv = null;
    let restarts = 0;
    for (;;) {
      const r = await rpcOn(s.on, "turn", { ...addr, n, at: json.length, ...(json && tv != null ? { tv } : {}), ...(s.on && farOk(capsOn(s.on)) ? { max: FAR_MAX } : {}) }, this);
      if (!live()) return null;
      if (json && ((r.tv ?? null) !== tv || r.at !== json.length)) {
        if (++restarts > TURN_RESTARTS) throw new Error(`Turn ${n} kept changing while it was read`);
        json = "";
        tv = null;
        continue;
      }
      if (!json) tv = r.tv ?? null;
      json += r.json ?? "";
      if (json.length >= r.of || !r.json) break;
    }
    return fromWire(JSON.parse(json));
  }

  // Starts a session over from the top (a replaced file, an interrupted read, Retry).
  // fresh (an interrupted read, Retry): also shown as not loaded, with no error, so the
  // progress shows again.
  // The session is the window's (budget.js holdSession): every pane on it starts over with it,
  // and a read of it by another pane (a Retry here while that pane reads) stops, so no chunk of
  // the old read lands in the new session.
  // same: the file is the one read so far (a chunk of it was cut short), so the loading card
  // keeps its last write and newest prompt until the next look (budget.js oldLook).
  restart(s, fresh = false, same = false) {
    const others = sharers(s).filter((p) => p !== this);
    for (const p of others) p.restartView(s);
    this.restartView(s, true);
    // A server-read session that held only its newest turns (endwin.js): its panes' keys name
    // turns by their place among those. They take the whole session's numbers, which a read
    // from the top gives, and a session opened at its end again moves back (pullEnd: back).
    const cut = s.srv || s.cursor ? droppedOf(s) : 0;
    // One held whole too: opened at its end again, its turns take the numbers of a window.
    const held = (s.srv || s.cursor) && endOk(capsOn(s.on)) ? s.turns.length : 0;
    forgetWin(s);
    forgetSize(s);
    if (same) oldLook(s); else dropLook(s);
    feedReset(s);
    Object.assign(s, newSession(s.id, s.file, s.on ?? null), { reason: s.reason, version: s.version + 1, partial: false, clock: s.clock, senders: s.senders });
    if (cut) this.trimmedAll(s, -cut);
    if (held) winOf(s).back = held;
    // Read through a session server: its turns are asked for again from none, with versions
    // above this one (serverPull).
    if (s.srv || s.cursor) Object.assign(s, { cursor: null, vbase: s.version, srvV: 0 });
    if (fresh) { s.loaded = false; s.error = null; s.missing = false; }
    for (const p of [this, ...others]) if (p.mem) p.mem.bytes = p.heldBytes();
  }
  // A copy of session s to read again from the top into, while s keeps its turns (read: back
  // from this computer's server to the local reader). Its versions start above s's.
  shadowOf(s) {
    return Object.assign(newSession(s.id, s.file, s.on ?? null), { reason: s.reason, version: s.version + 1, partial: false, clock: s.clock, senders: s.senders });
  }
  // The shadow read in full takes the place of s, as a restart would leave it once read: every
  // pane on s drops its held place and rows (their keys hold turn numbers), and s is read with
  // the local reader from here.
  shadowIn(s, t) {
    const others = sharers(s).filter((p) => p !== this);
    // A file's end shown while the whole of it was read: its turns are in the whole session, and
    // every pane's keys move to their numbers there, as when a server's page takes a tail's place.
    // Not when the file is another one now: every key of the turns shown goes.
    const other = Boolean(s.endTail && s.head && t.head && s.head !== t.head);
    if (other) this.trimmedAll(s, s.turns.length);
    const moved = s.endTail && !other ? tailShift(s, t.turns, null, t.tailN) : null;
    delete t.tailN;
    if (moved == null) {
      for (const p of others) p.restartView(s);
      this.restartView(s, true);
    }
    // The reader's whole session takes the place of one held by its end (endwin.js): the keys
    // of the turns it held move to their numbers in the whole session.
    const cut = droppedOf(s);
    forgetWin(s);
    forgetSize(s);
    forgetSize(t);
    const version = Math.max(s.version, t.version) + 1;
    Object.assign(s, t, { reason: s.reason, version, partial: false, clock: s.clock, senders: s.senders, srv: false, cursor: null });
    delete s.vbase;
    delete s.srvV;
    const k = moved ?? -cut;
    if (k) this.trimmedAll(s, k);
    for (const p of [this, ...others]) if (p.mem) p.mem.bytes = p.heldBytes();
  }
  // This pane's part of a restart of s: the held place and the row window go (their keys hold
  // turn numbers), and a read of s it has in flight stops (own: the pane that restarts, whose
  // read goes on). The read is matched by the session it claimed: after a /clear it can be of an
  // older one. With no claim (a pick lets it go while the read is out), by the current session.
  restartView(s, own = false) {
    const ours = this.readClaim ? this.readClaim === s : this.current() === s;
    if (!own && this.reading && ours && readerOf(s) === this) {
      // A read of the current session asked for meanwhile (read: readAgain) waited for this one's
      // end, which no longer starts it: the 1 s timer does (readFollowing).
      if (this.readAgain && this.current() && this.current() !== s) this.readFollowing = true;
      this.readGen = (this.readGen ?? 0) + 1;
      this.reading = false;
      this.readAgain = false;
      this.readWaiting = false;
      this.readBeat = null;
      this.readClaim = null;
      if (this.mem) { dropRead(this.mem); releaseRead(this.mem, s); }
    }
    // The thinking read for a turn of the session is of the old transcript (tabview.js): it
    // goes, shown or not (its entry names its session), and a read still out answers no one.
    if (this.dthink?.of === s) this.thinkAgain();
    // A Select view of the session holds its old reply's text: it ends, as on a refusal.
    const si = this.sessions.indexOf(s);
    if (si >= 0 && (this.selEditor?.key?.startsWith(`${si}:`) || this.selecting?.startsWith(`${si}:`))) this.endSelect();
    // A restart drops the look (the file may be another one): its lines are empty until the next.
    // One of the same file keeps the look, and the card takes them from it again (takeLook).
    if (this.opening && this.current() === s) Object.assign(this.opening, { peek: false, mtime: null, newest: null, chart: null });
    // The session stays the same object, so a build would take its turns for the old ones grown
    // and keep their rows (keptFrom, jobGoesOn): the next build is of every row.
    this.rowsKey = null;
    this.rowJob = null;
    this.dropAnchor();
    this.stay = null;
    this.stayPad = 0;
    this.win.reset();
    this.capKey = null;
    this.viewEndKey = null;
    this.dropTop();
    this.matchTop = null;
    this.shareSeen = null;
    // The server's result holds the old transcript's turn numbers: it goes, and a search of it
    // still out is ended.
    this.srvSearch?.drop(s.file);
    this.sweepLedger(s);
  }

  // The Inspector's rows kept with each turn (turnLedger, made in ledger()). They name their turn,
  // so a turn that goes is in a cycle with them, which QuickJS frees only when it collects, and at
  // the memory guard's budget that comes close to the VM's limit (budget.js BUDGET). So the map is
  // made again with the rows of the turns still held. gone: a session whose rows are all out of
  // date (a trim or a page renumbered its turns, or it is read again); its rows go too.
  sweepLedger(gone = null) {
    const old = this.turnLedger;
    if (!old) return;
    this.turnLedger = new WeakMap();
    this.ledgerKept = 0;
    for (const s of this.sessions) {
      if (s === gone) continue;
      for (const t of s.turns ?? []) { const e = old.get(t); if (e) { this.ledgerKept++; this.turnLedger.set(t, e); } }
    }
  }

  // After trim() let go of k turns of session si: every field on TURN_KEYED names the same turn
  // under its new number, and a key of a turn that went is dropped (budget.js shiftKey).
  shiftKeys(si, k) {
    this.sweepLedger(this.sessions[si]);
    this.moveKeys((x) => shiftKey(x, si, k));
  }
  // The same walk for any rewrite of a key, sh: the key's new text, or null for a turn that went.
  moveKeys(sh) {
    // A search's count holds keys by their old numbers: it starts over (findStep).
    this.find = null;
    this.found = null;
    this.matchMemo = null;
    const props = (v, how, opt) => {
      const out = { ...v };
      for (const p of how) out[p] = Array.isArray(v[p]) ? v[p].map(sh).filter((x) => x != null) : sh(v[p]);
      return !opt?.keep && v[how[0]] != null && out[how[0]] == null ? null : out;
    };
    const ed = this.selEditor;
    for (const [f, how, opt] of TURN_KEYED) {
      const v = this[f];
      if (v == null) continue;
      if (how === "key") this[f] = sh(v);
      else if (how === "set") {
        const was = [...v];
        v.clear();
        for (const x of was) { const y = sh(x); if (y != null) v.add(y); }
      } else if (how === "rail") {
        // A new list: the old one can be a build's too (buildRail, a job's railRows).
        this[f] = v.map((x) => ({ ...x, key: sh(x.key) })).filter((x) => x.key != null);
      } else if (how === "map" || how === "editors") {
        const was = [...v];
        v.clear();
        for (const [x, c] of was) {
          const y = sh(x);
          if (y != null) v.set(y, c);
          // A code editor of a turn that went is let go, as dropCode does.
          else if (how === "editors") this.letGoEditor(c);
        }
      } else if (Array.isArray(how)) this[f] = props(v, how, opt);
      else {
        const out = { ...v };
        for (const [p, h] of Object.entries(how)) if (v[p] != null) out[p] = props(v[p], h);
        this[f] = out;
      }
    }
    // The Select view is one turn's editor and that turn's key: both moved, or the view ends
    // as endSelect ends it (its editor let go, and the keyboard back to the pane).
    if (ed && !this.selEditor) this.selEditor = ed;
    if ((this.selEditor || this.selecting) && this.selEditor?.key !== this.selecting) this.endSelect();
  }
  // The Trajectory's place goes: its keys name turns of a list that is gone. A list drawn before
  // writes no more (ledgerList), and a trim has no place to keep until one is laid out again.
  // Nor does the read of where the list was (trajRead), which holds that list's rows.
  dropTop() {
    this.tcut = (this.tcut ?? 0) + 1;
    this.ttop = null;
    this.tend = null;
    this.tatEnd = false;
    this.tback = null;
    this.tposLast = null;
    this.tpos = null;
  }
  // A trim (its keys moved, shiftKeys) builds the Trajectory's rows again from the newest turn on
  // (dropBuilt). What its reader goes back to when that ends (ledgerList): the list's end, or the row
  // at the view's top, or the first turn left of the session trimmed when that row's turn went. A
  // place kept already stays through a second trim. tend is null with no list laid out since the
  // reader's move or the place went: nothing is kept then.
  // tcut: the lists drawn before this trim name turns by their old numbers (ledgerList).
  keepTop(si) {
    this.tcut = (this.tcut ?? 0) + 1;
    if (!this.tback && this.tend != null) this.tback = { end: this.tend, key: this.ttop };
    if (this.tback) this.tback.key ??= firstKey(this.sessions[si], si);
  }
  // The reader moved the Trajectory's list or its selection: nothing takes them back.
  // tmoves: a count of them, for a scroll's repeat (ledgerList).
  trajMoved() {
    this.tmoved = true;
    this.tfollow = false;
    this.tmoves = (this.tmoves ?? 0) + 1;
    this.tback = null;
    this.tend = null;
    this.tatEnd = false;
  }
  // Every scroll the pane asks of the Trajectory's list, counted (tasks), so a move of the list
  // that no ask made is known for the reader's (trajRead). Row j, or the end. An ask for a row
  // may take the list off its end (tatEnd), until a layout shows the end again.
  tAsk(j, how) {
    this.tasks = (this.tasks ?? 0) + 1;
    if (j === "end") this.tscroll.scroll_to_bottom();
    else { this.tatEnd = false; this.tscroll.scroll_to_item(j, how); }
  }
  // Where Herdr has the Trajectory's list (scrollPos, Herdr 0.1.18 and later), read at each
  // layout of its rows. The list moved with the same rows in a list of the same height, and no
  // ask of the pane's in this layout or the one before (the read may come before or after the
  // ask is taken), is the reader's move: a drag of a scrollbar, or any way the pane has no
  // handler for. The wheel counts its own (ledgerList). The height is Herdr's own, from the same
  // read (view): Herdr holds the offset to a taller list before the pane hears of the height
  // (tlistH). tpos: the read, or null. tposLast holds the rows: dropBuilt and dropTop let them go.
  trajRead(shown) {
    const pos = scrollPos(this.tscroll);
    const last = this.tposLast;
    const asks = this.tasks ?? 0;
    this.tposLast = pos && { off: pos.off, shown, view: pos.view, asks, before: last?.asks ?? asks };
    this.tpos = pos;
    if (!pos || !last || last.shown !== shown || Math.abs(last.view - pos.view) >= 1) return;
    if (asks !== last.asks || last.asks !== last.before) return;
    if (Math.abs(pos.off - last.off) >= 1) this.trajMoved();
  }
  // For the tests that every field keyed by turn is on a list.
  turnKeyed() { return { moved: TURN_KEYED, reset: TURN_KEYED_RESET }; }

  // On the 1 s timer: a read with no heartbeat for READ_STALL (EXEC_STALL while it awaits
  // the extractor, REMOTE_STALL while it awaits another machine) was interrupted mid-step
  // (the interpreter's deadline), so its flags never cleared and every later
  // read() would only set readAgain. The read is dropped and started again: from the top when a chunk was half applied (s.partial), else from its offset, so
  // a loaded session keeps its turns. A second stall in a row is shown as an error with
  // Retry, the session left whole (no half-applied chunk stays in it).
  watchRead(cx) {
    const at = Date.now();
    const gap = this.lastTick != null ? at - this.lastTick : 0;
    this.lastTick = at;
    if (!this.reading || this.readBeat == null) return;
    // The timer itself did not run (sleep, a suspended app): nothing was judged meanwhile.
    if (gap > TICK_GAP) { this.readBeat = at; return; }
    const s = this.current();
    if (at - this.readBeat < (!this.readWaiting ? READ_STALL : (this.readClaim ?? s)?.on ? REMOTE_STALL : EXEC_STALL)) return;
    // The stalled read's claim on the session it read goes too (not the pane's current one, if a
    // /clear moved it on), or a pane on it would wait for a read that never ends (followShared,
    // the 1 s timer); by its generation, so a newer one stays.
    const claimed = this.readClaim ?? s;
    this.readClaim = null;
    if (this.mem) { dropRead(this.mem); if (claimed) releaseRead(this.mem, claimed, this.readGen); }
    this.readGen = (this.readGen ?? 0) + 1;
    this.reading = false;
    this.readAgain = false;
    this.readWaiting = false;
    this.readBeat = null;
    if (!s) return;
    // Not a follower's mark any more: alone on s, the pane does not follow what its own stopped
    // read applied (followShared). What it saw stays, so with other panes on s new turns are noted.
    if (this.shareSeen?.s === s) this.shareSeen = { ...this.shareSeen, follower: false };
    if (s.partial) this.restart(s, true, true);
    this.readStalls = (this.readStalls ?? 0) + 1;
    if (this.readStalls > 1) {
      s.error = "The read stopped before it finished.";
      cx.notify();
      return;
    }
    this.read(cx);
    cx.notify();
  }

  // Retry (the failure state and the error banner): read the session again from the top.
  retryRead(cx) {
    let s = this.current();
    if (!s) return;
    this.refused = null;
    // The estimate that refused it may be of another file at that path, since replaced: it is
    // let go, and the read finds out (the guard after each chunk refuses again if it must).
    forgetFile(fileKey(s.on, s.file));
    // A pane that stood back (standBack) takes the window's copy again when another pane holds
    // one: it follows that copy (joined, or the read it is in) rather than start it over.
    if (this.mem && !isShared(s)) {
      const j = holdSession(this.mem, s.id, s.file, () => s, s.on ?? null);
      if (j !== s) {
        this.sessions[this.sessions.length - 1] = s = j;
        this.shareSeen = null;
        this.readStalls = 0;
        if (s.loaded) this.joined(s);
        else this.read(cx);
        cx.notify();
        return;
      }
    }
    this.readGen = (this.readGen ?? 0) + 1;
    this.reading = false;
    this.readAgain = false;
    this.readWaiting = false;
    // The stopped read's claim and turn go now: the read below can be refused before it claims.
    if (this.mem) { dropRead(this.mem); releaseRead(this.mem, this.readClaim ?? s); }
    this.readClaim = null;
    this.readStalls = 0;
    this.restart(s, true);
    // A person's ask starts the looks of a silent machine over (lostDue).
    if (s.lost) s.lost.since = Date.now();
    this.read(cx);
    cx.notify();
  }

  watch(dir, cx) {
    // A folder on another machine cannot be watched from here: the session's file is followed
    // there instead (followRemote), and a new transcript is looked for when the terminal's turn
    // or status changes (poll).
    if (this.res?.on) { this.followRemote(cx); return; }
    if (!dir || this.watched === dir) return;
    this.watched = dir;
    const gen = (this.watchGen = (this.watchGen ?? 0) + 1);
    cx.spawn(async (cx) => {
      // The folder's real path, then the transcripts in it.
      const [real, ...names] = ((await locate(null, "names", dir)) ?? "").split("\n");
      // Emptied meanwhile by a reload that failed, which stops no task (forget).
      if (this.forgotten) return;
      // Transcripts already in the folder are other sessions, not a new one of ours.
      if (!this.watchFor) for (const p of underDir(names, real, dir)) if (p) this.known.add(p);
      while (this.watchGen === gen) {
        let changed;
        try { changed = await watchFolder(dir); } catch { if (this.watched === dir) this.watched = null; return; }
        if (this.watchGen !== gen) return;
        this.watchChanged(underDir(changed, real, dir), dir, cx);
      }
    });
  }
  // What a folder event asks for: a read of the session's file, and a look for a transcript
  // new in the folder. While the window rests both wait for it (wake): the read is wake's own,
  // and the look is kept in lookDue, since the new path is known from now on.
  watchChanged(changed, dir, cx) {
    const file = this.current()?.file;
    if (fileChanged(file, changed) && !this.resting) this.fileWritten(cx);
    // A transcript appearing here may be ours after /clear, or the one a fresh claude
    // just started writing.
    const want = this.watchFor ? `/${this.watchFor}.jsonl` : null;
    const fresh = changed.filter((p) => p.endsWith(".jsonl") && !this.known.has(p) && (want ? p.endsWith(want) : dirname(p) === dir));
    for (const p of fresh) this.known.add(p);
    if (!fresh.length) return;
    if (this.resting) this.lookDue = true;
    else this.lookSoon(cx);
  }

  // Follows a session on another machine: one wait there at a time for the window (remote.sh
  // wait, which returns when the file's size changes, or after REMOTE_WAIT_MS), held by the
  // first pane that asks; a pane on the same session that asks meanwhile leaves it to that one,
  // and takes over at its next poll once that pane has closed or moved on. A grown file is
  // read by this pane, or, on a session another pane reads, by that reader (read()). A wait that
  // fails is tried again after a second.
  followRemote(cx) {
    const s = this.current();
    // Only a pane still in the window's registry follows: a pane that left, or one of a window
    // put back to its start (a reload), starts no wait, and its loop ends.
    const live = () => Boolean(this.mem) && windowState().panes.has(this.mem);
    if (!s?.on || this.forgotten || !live()) return;
    const key = fileKey(s.on, s.file);
    // The window's record, asked each time round.
    const waits = () => (windowState().waits ??= new Map());
    const held = waits().get(key);
    if (held && held !== this && !held.forgotten && held.current() === s) return;
    // This pane's own wait there is still out, also from before it left the session and came back.
    if (held === this) { this.waitKey = key; return; }
    waits().set(key, this);
    this.waitKey = key;
    cx.spawn(async (cx) => {
      // Whether the machine gave no answer the last time round.
      let silent = false;
      // How many reads in a row have failed.
      let failed = 0;
      const pace = new FollowPace();
      try {
        while (!this.forgotten && live() && waits().get(key) === this && this.current() === s && this.waitKey === key) {
          // While the window rests, no follow goes out, so nothing crosses the network; the pane
          // reads once it is on screen again (wake), and follows from there.
          if (this.resting) { await cx.sleep(1000); continue; }
          if (!s.error) failed = 0;
          this.srvSeen(cx, s.on, serverOn(s.on));
          // Read through the machine's session server: its follow, a long poll that returns at a
          // change, with the turns since the cursor (page), a new transcript in the folder (looked
          // up, as /clear), the file gone, or after the wait. One that could not run, or that the
          // link lost, is asked again from the same cursor, and one that is late once more beside
          // it (FollowPace). One that fails otherwise waits a second, and the next round runs
          // slice 1's wait once the server is lost (serverOn false).
          if (serverOn(s.on)) {
            // Not read through it yet (its first read is out, or the server came back since slice
            // 1's reader took over): the read sets the cursor first.
            if (!s.srv && s.loaded && !this.reading) this.read(cx);
            if (!s.srv || !s.cursor) { await cx.sleep(250); continue; }
            if (pace.due) {
              const n = pace.next(this.status() === "working", this.waitMs);
              const { limit, ...ask } = n;
              // A new transcript is named once, so an answer not waited for any more still tells of it.
              pace.add(s.cursor, n, rpcOn(s.on, "follow", { ...serverAddr(s.file), cursor: s.cursor, ...ask }, null, limit), (f) => {
                if (f.woke === "new" && !this.forgotten && this.current() === s) { if (this.resting) this.lookDue = true; else this.lookSoon(cx); }
              });
            }
            this.farOut = { s, cursor: pace.outs.at(-1).cursor, pace };
            const got = await pace.first();
            if (got) this.farOut = null;
            if (this.forgotten || !live() || waits().get(key) !== this || this.current() !== s) break;
            // A change reported once the window rests is read on waking, and a new transcript,
            // which the server names once, is looked up then (lookDue, as watchChanged).
            if (!got) { pace.late(); continue; }
            const { o, f, lost } = got;
            if (lost) {
              if (pace.missed(o) && !this.resting) this.farSilent(s, pace.misses, cx);
              if (pace.refused > 1) await cx.sleep(1000);
              continue;
            }
            const back = pace.heard(Boolean(f?.page));
            if (this.resting) { if (f?.woke === "new") this.lookDue = true; continue; }
            if (f) this.farHeard(s, f, back, cx);
            if (!f) await cx.sleep(1000);
            else if (f.woke === "new") this.lookSoon(cx);
            else if (f.woke !== "timeout" || f.replaced) {
              // The read takes the new cursor before the next follow is sent with it.
              if (f.page) this.farPushed(s, { on: s.on, file: s.file, since: o.cursor, ok: f.page }, cx);
              else { this.read(cx); cx.notify(); }
              await cx.sleep(250);
              // Whichever pane of the window reads it: a follow from the old cursor brings the same turns.
              while ((this.reading || readerOf(s)?.reading) && !this.forgotten && this.current() === s) await cx.sleep(50);
              // A read that failed is made again after 1 s, then twice as long each time: the cursor
              // is still the old one, so the next follow answers at once. Any read that works, or
              // that is asked for meanwhile (Retry), ends the wait.
              if (s.error) for (const until = Date.now() + Math.min(READ_AGAIN_MAX_MS, 1000 * 2 ** failed++); Date.now() < until && s.error && !this.reading && !this.forgotten && this.current() === s;) await cx.sleep(250);
            }
            continue;
          }
          const m = await machineOf(s.on);
          // Gone while nothing is read (an idle session): a read finds that out, asks again and
          // says so. The first answer after that takes the banner away, with no wait for the timer.
          if (!m && !s.lost && !this.lost && !this.reading && !this.resolving && !this.resting) this.read(cx);
          else if (m && silent) { if (this.lost) this.resolve(cx); else if (s.lost) this.read(cx); }
          silent = !m;
          // Its server answers again: the follow, not slice 1's wait.
          if (m && s.srv && s.cursor && serverOn(s.on)) continue;
          // An OpenCode session is a row in a database, not a file to wait on: read again after a while.
          const db = harnessOfFile(s.file) === "opencode";
          if (db) await cx.sleep(REMOTE_DB_MS);
          const r = db ? { code: 0 } : m?.ready
            ? await shOn({ on: s.on, dir: m.dir, m }, "core/remote.sh", ["wait", s.file, String(s.size ?? 0), String(this.waitMs ?? REMOTE_WAIT_MS)], waitRoom(this.waitMs ?? REMOTE_WAIT_MS)).catch(() => null)
            : null;
          if (this.forgotten || !live() || waits().get(key) !== this || this.current() !== s) break;
          if (this.resting) continue;
          // Grown: read, and give the read a moment to take the new size before asking again.
          if (r?.code === 0) { this.read(cx); cx.notify(); await cx.sleep(250); } else if (r?.code !== 1) await cx.sleep(1000);
        }
      } finally {
        if (waits().get(key) === this) waits().delete(key);
        if (this.waitKey === key) this.waitKey = null;
      }
    });
  }

  // A new transcript appeared. The session record may name it a moment later, so look
  // now and again after 1, 3 and 8 s.
  lookSoon(cx) {
    this.resolve(cx);
    const gen = (this.lookGen = (this.lookGen ?? 0) + 1);
    for (const ms of [1000, 3000, 8000]) this.after(cx, ms, (cx) => { if (this.lookGen === gen) this.resolve(cx); });
  }

  // Remembers which pane is this one while the terminal still exists to find it by (see
  // me(): a pane the launcher did not open is found only when no other Threads pane could
  // be it, because a mod pane's props do not carry its own id).
  findSelf(cx) {
    if (this.myPane) return;
    const mine = this.me()?.pane ?? null;
    if (!mine) return;
    this.myPane = mine;
    if (this.mem) this.mem.pane = mine;
    const key = this.sideKey() ?? MAP_KEY;
    // A bottom Trajectory pane says so in its entry, so the Chat leaves it out of its row.
    const dock = this.trajPane && this.trajDock === "bottom" ? "bottom" : null;
    const was = shared(key)?.[this.terminal];
    const alone = this.alone === true;
    if (was?.pane !== mine || (was?.dock ?? null) !== dock || Boolean(was?.alone) !== alone) this.after(cx, 0, () => remember(this.terminal, mine, key, { ...(dock ? { dock } : {}), ...(alone ? { alone } : {}) }));
  }

  // In the Chat: the pane opener asked for this terminal's Inspector (initOpener). The ask is
  // taken once and cleared; the Inspector is then shown, never closed: beside the Chat, in the
  // Chat's own pane when it is narrow, or focused when it is open.
  openAsked(cx) {
    if (this.sideKey()) return;
    const ask = shared(OPEN_ASK_KEY)?.[this.terminal];
    if (!ask || ask.at === this.askSeen) return;
    this.askSeen = ask.at;
    this.after(cx, 0, () => { const { [this.terminal]: _mine, ...rest } = shared(OPEN_ASK_KEY) ?? {}; setShared(OPEN_ASK_KEY, rest); });
    if (Date.now() - ask.at > OPENER_ASK_MS) return;
    // The Inspector asks to be opened on the right again (dock.js dockToRight), once it is gone.
    if (ask.dock === "right") { this.dockBack = { at: Date.now() }; this.after(cx, OPENER_WAIT_MS, (cx) => this.dockWatch(cx)); }
    else if (ask.what === "pinned") this.after(cx, OPENER_WAIT_MS, (cx) => { if (!this.forgotten) this.showPinned(cx); });
    else this.after(cx, OPENER_WAIT_MS, (cx) => { if (!this.forgotten) this.showInspector(cx); });
  }
  // An ask for this terminal's Chat (openAsked), from a key or a timer.
  askChat(extra = {}) { setShared(OPEN_ASK_KEY, { ...(shared(OPEN_ASK_KEY) ?? {}), [this.terminal]: { at: Date.now(), ...extra } }); }
  // The Inspector shown, never closed. From the Pinned view in the Chat's own pane (a pane too
  // narrow for the column), where y does nothing, the pane goes back to the list first.
  showInspector(cx) {
    if (this.traj) return;
    if (this.view === "pinned" && !this.pinnedPane) this.setView("all");
    if (this.action("trajectory", cx)) cx.notify();
  }
  // The Pinned column shown, never closed: opened beside the Chat, focused when it is open,
  // or the Pinned view in a pane too narrow for a column (left alone when it shows already).
  showPinned(cx) {
    if (this.traj && !this.trajPane) this.leaveTraj();
    if (this.view !== "pinned" && this.action("pinned", cx)) cx.notify();
  }
  // In the Inspector the opener became: from the half of the terminal's room the split gave it
  // to the width the Inspector was left at (threads.trajWidth), or TRAJ_COL, once (ui.js
  // aloneColumn). It stays at that px, as the Inspector beside a Chat does.
  aloneSize() {
    if (!this.aloneFit || this.paneW == null) return;
    const me = this.me();
    if (!me) return;
    this.aloneFit = false;
    const px = aloneColumn(this.paneW + PANE_FRAME, this.keptTrajWidth() ?? TRAJ_COL);
    if (px == null) return;
    this.holdTrajWidth(3000);
    run("layout.resize", { id: me.pane, px });
  }
  // In a Chat the opener became for Open Pinned: the column opens once the pane has the width
  // Cmd-Shift-T gives a Chat (fitOnOpen, and its resize done), or after 4 s as it is.
  openDue(cx) {
    if (this.openPin == null) return;
    const me = this.me();
    const ready = me && this.paneW != null && this.prefsLoaded && !shared(FIT_KEY)?.[me.pane] && !this.weighAfter;
    if (!ready && Date.now() - this.openPin < 4000) return;
    this.openPin = null;
    this.showPinned(cx);
  }

  // Live data changed: a new turn or status in the terminal means look again.
  react(cx) {
    // When Herdr focuses this pane (a click, pane.focus, the launcher), take the keyboard.
    const mine = Boolean(this.me()?.focused);
    if (mine && !this.wasMine && !this.filtering) this.after(cx, 0, () => { if (!this.editorFocused) this.h.focus(); });
    this.wasMine = mine;
    this.poll(cx, true);
  }

  // A new turn, status or program in the terminal means look again. Runs on render and on
  // the 1 s timer, so it also notices while the window is not drawing.
  // inDraw: a lookup is started a tick later, since one answered at once ends with a notify, which
  // Herdr refuses inside a draw.
  poll(cx, inDraw = false) {
    if (!this.terminal || this.launcher) return;
    const start = (fn) => { if (inDraw) this.after(cx, 0, fn); else fn(cx); };
    this.findSelf(cx);
    this.openAsked(cx);
    this.dockWatch(cx);
    this.fitOnOpen();
    this.aloneSize();
    this.openDue(cx);
    this.settleSplit(cx);
    this.rowLandGone(cx);
    this.trajGiveBack(cx);
    this.weighSoon();
    this.weighStep();
    this.autoPinned(cx);
    this.pairCloseStep();
    this.weightsGate(cx);
    this.pairPoll(cx);
    this.rowPoll(cx);
    if (this.syncSel()) this.selMoved = true;
    this.lookRepo(cx);
    this.ruleRepoCheck();
    const t = this.term();
    const now = { turn: t?.turn ?? null, status: t?.status ?? null, there: Boolean(t), fg: this.pane()?.program?.key ?? null };
    const was = this.seen;
    this.seen = now;
    // A session on another machine whose follow ended (the pane holding it closed): this one takes it.
    if (this.res?.on && this.current()?.on && !this.waitKey) this.followRemote(cx);
    if (was.turn === null && was.status === null && was.there === undefined) return;
    // A program change (claude exited, or started again: a resume) is looked at again after
    // 1, 3 and 8 s too: a fresh claude writes its session record a moment after it starts,
    // and a decoy or an idle claude reports no turn or status change that would look again.
    if (now.fg !== was.fg || now.there !== was.there) start((cx) => this.lookSoon(cx));
    else if (now.turn !== was.turn || now.status !== was.status) {
      // Read through a session server: the turns since the cursor are asked for at once,
      // beside the follow still out, rather than when it returns.
      // One this computer's server pushes needs no asking: the push brings the turns (changed).
      start((cx) => {
        if (this.current()?.srv) this.changed(cx);
        this.resolve(cx);
      });
    }
    else if (this.lookPolled()) start((cx) => this.resolve(cx));
  }

  // Codex, OpenCode, Pi, Cursor and Antigravity report no status here and name a new session
  // (/new) nowhere the pane is told about, so a pane on one of them looks again every few seconds
  // while it runs.
  lookPolled() {
    if (this.pinned || !this.res?.live || !["codex", "opencode", "pi", "cursor", "antigravity"].includes(this.res.harness)) return false;
    const at = Date.now();
    if (at - (this.lastPoll ?? 0) < POLL_MS) return false;
    this.lastPoll = at;
    return true;
  }

  // The agent this pane is on: its session's, else what the lookup found.
  agent() {
    const s = this.current();
    return HARNESS[s ? harnessOfFile(s.file) : this.res?.harness] ?? HARNESS.claude;
  }

  // ---- what is shown ----

  // List items and their heights, rebuilt only when something they show changed.
  rows() {
    const status = this.openStatus();
    const P = this.prefs;
    const sess = this.sessions.map((s) => `${s.version}.${s.turns.length}.${s.loaded ? 1 : 0}`).join(",");
    // What the rows depend on besides the sessions: the open and shown parts of each turn
    // (turnSets, every key starting with its turn's key, which a splice can follow), then the rest.
    const other = [
      this.filterText(), status,
      Math.round(this.width), Boolean(this.res.ended),
      `${P.textSize}.${this.chars()}.${P.promptLines}.${P.replyLines}.${P.truncate ? 1 : 0}.${P.agentTurns ? 1 : 0}.${P.agentRail === true ? 1 : 0}`, this.selecting ?? "",
      this.linksVer, this.sendersVer, this.repoSig(), this.detailsOpen ? 1 : 0, this.imgVer ?? 0, this.pinVisit ?? "", this.resumeAt() ?? "",
      this.view, this.view === "pinned" ? this.pinVer : "", dayKey(Date.now()), this.outlined() ? "outline" : "",
      // A server's search result as it is now: the rows it filters are built again when it changes.
      this.srvSearch ? this.sessions.map((s) => this.searchMark(s, this.filterText())).join(",") : "",
      // The line over a session held by its end says what it would now.
      this.sessions.map((s) => this.endLine(s) ?? "").join(","),
    ].join("|");
    const rest = `${this.turnSets().map((x) => [...x].join(",")).join("|")}|${this.callVer ?? 0}|${other}`;
    const key = this.openHeld(rest) ?? `${sess}|${rest}`;
    // A splice Herdr stopped halfway (spliceRows) is followed by a build of every row, even when
    // the key is back to the rows' own: a card closed again before the next draw.
    if (this.splicing) this.rowsKey = null;
    // Rows left with an old shape (SHAPE_MS) are reshaped where they are; the rest stay.
    if (this.rowsKey === key && this.baseRows && this.reshapeDue) {
      this.reshapeDue = false;
      if (!this.reshapeStale(status)) this.rowsKey = null;
    }
    if (this.rowsKey !== key || !this.baseRows) this.buildStep(status, key, rest, other);
    // Only the running turn depends on the selection (one-line row, or the card when
    // selected), and it is always the last item, so moving the selection rebuilds nothing.
    // The running turn's own row: last, or followed by its open steps and its answer so far.
    let li = this.baseRows.length - 1;
    while (li > 0 && !this.baseRows[li].live && LIVE_PARTS.has(this.baseRows[li].kind)) li--;
    const lr = this.baseRows[li];
    if (lr?.live && lr.kind !== "line") {
      const kind = this.sel === lr.key ? "working" : "wrow";
      // Its height is worked out on a copy with the new kind, then the kind and the size are
      // stored together: a stop in the height leaves the old kind, to change again next draw.
      // The card's note also says whether there is a sign that the turn stopped (turnStopped),
      // which a still transcript becomes with no row changed: its height is taken again then.
      const stopped = kind === "working" && this.turnStopped();
      if (lr.kind !== kind || Boolean(lr.stopped) !== stopped) { const h = this.height({ ...lr, kind }); lr.kind = kind; lr.stopped = stopped; this.baseSizes[li] = h; this.fitKey = null; }
    }
    const z = this.zoom();
    const gap = this.floating() ? TOP_BAND : 0;
    // The pane's height only moves the spacer under a short list: Herdr's banner changes it, and
    // as part of the rows' key it rebuilt every row after each stopped draw.
    const W = this.winPlace();
    const fit = `${key}|${lr?.kind}|${z}|${this.sizesVer ?? 0}|${gap}|${Math.round(this.listH)}|${this.landLift ?? 0}|${this.stayPad ?? 0}|${this.anchorLift ?? 0}|${this.anchorSlot ? `${this.anchorSlot.i}:${this.anchorSlot.h}` : ""}|${W.a}:${W.z}|${this.win.cap.max}|${W.z - W.a + 4 > this.win.cap.max ? (this.capKey ?? "") : ""}`;
    if (!this.rowsWait(fit) && this.fitKey !== fit) {
      let { rows, sizes } = this.windowed(W);
      // The tail is the session's end: none under a window that stops short of it.
      if (this.view !== "pinned" && !this.outlined() && rows.length && W.z === this.baseRows.length) { rows = [...rows, { kind: "tail", key: "tail", h: TAIL }]; sizes = [...sizes, TAIL]; }
      // A short list sits at the bottom, by the newest turn, like the chat. The Pinned view
      // reads from the top: pin 1 first.
      // The floating top: a list that fills the pane starts TOP_BAND down, so its first row is
      // not under the state; a short one's spacer is at least that tall.
      const total = sizes.reduce((x, y) => x + y, 0);
      if (this.view !== "pinned" && this.listH > 0 && rows.length && total + gap < this.listH - 1) {
        rows = [{ kind: "spacer", key: "spacer", h: this.listH - total }, ...rows];
        sizes = [this.listH - total, ...sizes];
      } else if (gap && rows.length) {
        rows = [{ kind: "gap", key: "gap", h: gap }, ...rows];
        sizes = [gap, ...sizes];
      }
      // A row's place in the list from its place in baseRows (rowIndex): past the spacer or
      // the gap and the Show earlier item, less the rows the window leaves out above.
      this.winOff = (rows[0]?.kind === "spacer" || rows[0]?.kind === "gap" ? 1 : 0) + (W.a > 0 ? 1 : 0) - W.a;
      // Past the cap, the item the reader went to is kept (capKey); the Pinned view reads
      // from its top. capKey is in the fit's key only when the rows (and the list's own items:
      // a gap or spacer, Show earlier and later, the tail) could pass the cap.
      let at = rows.length > this.win.cap.max && this.capKey != null ? rows.findIndex((r) => r.key === this.capKey) : -1;
      if (at < 0 && this.view === "pinned") at = 0;
      const cap = capList(rows, sizes, this.win.cap.max, this.estimate({ kind: "note" }), at);
      this.capCut = cap.cut;
      if (cap.cut) { this.capFired++; rows = cap.rows; sizes = cap.sizes; }
      // The later note is the list's last item, so the Jump to latest pill shows over it (the
      // list's end is not on screen): it takes the pill's room under its text. In the Pinned
      // view and the outline, which draw no pill, that is only room.
      if (rows.at(-1)?.key === "capped-later") sizes[sizes.length - 1] += PILL_H + PILL_GAP;
      // So does Show later at the end of a window, in the Chat only: the outline draws no pill.
      // The item is 36 px tall at the top of its slot, the pill's room under it.
      else if (rows.at(-1)?.key === "newer" && this.view !== "pinned" && !this.pinnedPane && !this.outlined()) sizes[sizes.length - 1] += PILL_H + PILL_GAP;
      // The list's items, by where they start (capSpan). Cut, by the first of the session's
      // rows the cut keeps, past the list's own items (a cut at the window's start keeps the
      // same list items first over any window). Each way of cutting keeps a fixed count from a
      // place of its own, so that row names the items, and the window's ends add nothing. Not
      // cut, by the window's first row: Home from the newest window to the oldest is no cut
      // either way, but other rows. Items that start elsewhere since the list was last laid
      // out are other items under the offset in px it keeps (render, capLaid).
      this.capSpan = cap.cut ? `${rows.find((r) => !LIST_ITEMS.has(r.key))?.key}` : W.a > 0 ? `w:${this.baseRows[W.a]?.key}` : "";
      this.rowsMemo = rows;
      // Cut by capList, the list's rows are found by key (rowIndex).
      this.indexedRows = cap.cut ? null : rows;
      this.sizesMemo = sizes;
      // What the list is given: whole design px. v_virtual_list scales item sizes by zoom
      // itself, as it scales what an item draws, so a slot of h design px holds h design px
      // at any zoom (seen in a drawn window at zoom 0.9: a 73 px row took 73 x 0.9 zoomed px).
      this.slotsMemo = sizes.map((h) => Math.ceil(h));
      if (this.anchor && !this.anchor.end) this.holdPlace(rows, this.slotsMemo);
      else if (this.stayPad > 0 && rows.length && rows[0].kind !== "spacer") this.slotsMemo[0] += this.stayPad;
      // A held place put back (letGo): row 0 lift px taller (or shorter) for the layout that
      // lands it.
      if (this.anchorLift && this.slotsMemo.length) this.slotsMemo[0] = Math.max(1, this.slotsMemo[0] + this.anchorLift);
      // Or the row that crosses the bottom edge at the height that lands it, for that layout.
      const slot = this.anchorSlot;
      if (slot && slot.i < this.slotsMemo.length) this.slotsMemo[slot.i] = Math.max(1, slot.h);
      // A rail click's landing (landExact): the first row is lift px taller for the frame of
      // the scroll, far above the view, then its own height again.
      if (this.landLift > 0 && this.slotsMemo.length) this.slotsMemo[0] += Math.ceil(this.landLift);
      this.fitKey = fit;
      // A closed running pin in the Pinned view is a compact row with live off, but its
      // reply line carries the clock, so it counts as shown too.
      this.liveShown = Boolean(lr?.live) || rows.some((r) => r.kind === "wake" || r.running);
    }
    return this.rowsMemo;
  }

  // Every row, in the list's window or not (winPlace): what the keys and the search step through.
  allRows() { this.rows(); return this.baseRows ?? []; }
  // ver: moved on by each splice of the base rows (spliceRows), which keeps their array.
  // since: what changed in them from an earlier array and ver (rowsSince).
  winList() { return { rows: this.baseRows ?? [], index: this.baseIndex ?? new Map(), ver: this.baseVer ?? 0, since: (r, v) => this.rowsSince(r, v) }; }
  // The base rows' changes that keep their start: a build that keeps the rows before its first
  // new turn (keptFrom), and a splice. Each is { r0, v0, r1, v1, K, end, d, dT }: the rows (array
  // and baseVer) before and after; the rows before K are as they were, places and kinds (a day
  // band among them may be built again in its place, with a new count); the rows from end on
  // are the old ones from end - d on; dT is the turns gained. The window's memos (outside,
  // dayAbove) carry what they knew over them, so a live event reads no row outside the window.
  noteRows(r0, v0, K, end, d, dT) {
    const log = (this.rowsLog ??= []);
    log.push({ r0, v0, r1: this.baseRows, v1: this.baseVer ?? 0, K, end, d, dT });
    if (log.length > 16) log.shift();
  }
  // The changes from rows r at ver to the rows now, as one { K, end, d, dT } (noteRows); null
  // when one between is not known (a full build, a search, a new session).
  rowsSince(r, ver) {
    const rows = this.baseRows ?? [];
    const now = this.baseVer ?? 0;
    if (r === rows && ver === now) return { K: rows.length, end: rows.length, d: 0, dT: 0 };
    const log = this.rowsLog ?? [];
    let next = { r0: rows, v0: now };
    const c = { K: Infinity, end: 0, d: 0, dT: 0 };
    for (let j = log.length - 1; j >= 0; j--) {
      const e = log[j];
      if (e.r1 !== next.r0 || e.v1 !== next.v0) return null;
      // e comes before the changes already taken: its region, moved on by theirs.
      c.K = Math.min(c.K, e.K);
      c.end = Math.max(c.end, e.end + c.d);
      c.d += e.d;
      c.dT += e.dT;
      if (e.r0 === r && e.v0 === ver) return c;
      next = e;
    }
    return null;
  }
  winReport() { return { from: this.win.from, to: this.win.to, ...this.win.outside(this.winList()) }; }

  // The list's window (ui.js RowWindow), [a, z) in baseRows: the scroll the pane is about to
  // make, whether it follows the end, and the last row on screen move it.
  // A scroll of Show earlier or later (st.win) lands in the range it made, which stays.
  // capKey: the row a scroll goes to, which capList keeps when one turn has more items than
  // the list takes, until a scroll to the end, which keeps the newest: none in the Chat, whose
  // list then keeps its newest items, and the last row in the Pinned view, which with none
  // reads from its top.
  winPlace() {
    const list = this.winList();
    const st = this.scrollTo;
    const goes = st ? [st.key, ...(st.or ?? []), st.head].map((k) => (k == null ? null : list.index.get(k))).find((i) => i != null) : null;
    const tail = this.view !== "pinned" && Boolean(this.follow || this.toBottom);
    if (goes != null) this.capKey = list.rows[goes].key;
    else if (this.toBottom) this.capKey = this.view === "pinned" ? (list.rows.at(-1)?.key ?? null) : null;
    if (this.view === "pinned") return this.win.whole(list);
    let want = st?.win ? null : goes;
    // A filter set, changed or cleared, once its rows are built: the window goes around the
    // selected turn, or with none (a filter with no match) around what was on screen before
    // the filter. From the old edges, or the oldest rows when the filtered list had no window,
    // it could leave either out.
    const q = this.filterText();
    if (q !== (this.winQ ?? "") && !this.rowJob) {
      if (!this.winQ) this.winSeen = this.baseIndex?.has(this.topKey) ? this.topKey : this.viewEndKey;
      this.winQ = q;
      if (want == null) want = list.index.get(this.sel ?? (q ? null : this.winSeen)) ?? null;
    }
    // The row after the last on screen, by its key: a card opened above it moves its place.
    const end = this.viewEndKey != null ? list.index.get(this.viewEndKey) : null;
    const seen = end != null ? end + 1 : (this.viewRange?.[1] ?? 0) - (this.winOff ?? 0);
    const at = this.win.place(list, { want, tail, seen });
    // Rows dropped above the end: the list keeps its offset in px, so it is put at the end.
    if (at.slid && this.follow) this.toBottom = true;
    return at;
  }
  // The rows the list is given, from winPlace: rows left out above it under a Show earlier
  // item, and rows left out below it over a Show later item, each with how many turns it holds.
  windowed({ a, z }) {
    const all = this.baseRows;
    const n = all.length;
    if (a === 0 && z === n) return { rows: all, sizes: this.baseSizes };
    const { earlier, later } = this.win.outside(this.winList());
    const rows = all.slice(a, z);
    const sizes = this.baseSizes.slice(a, z);
    if (a > 0) {
      const r = { kind: "more", key: "older", text: plural(earlier, "earlier turn"), act: "Show earlier" };
      rows.unshift(r);
      sizes.unshift(this.height(r));
    }
    if (z < n) {
      const r = { kind: "more", key: "newer", later: true, text: plural(later, "later turn"), act: "Show later" };
      rows.push(r);
      sizes.push(this.height(r));
    }
    return { rows, sizes };
  }
  // Show earlier and Show later (RowWindow earlier, later): the turn at the window's old edge
  // is selected and lands at the top of the pane, so the next up or down goes on from there.
  showMore(later) {
    const list = this.winList();
    const key = later ? this.win.later(list) : this.win.earlier(list);
    if (!key) return;
    this.openWait = null;
    this.follow = false;
    this.toBottom = false;
    this.sel = key;
    this.scrollTo = { key, how: "head", win: true };
    this.fitKey = null;
  }
  // A press on capList's note: the list goes to the item next to it that it left out, which
  // capList then keeps (capKey), so the reader reads on past the cut.
  capMore(key) {
    const go = this.rowsMemo?.find((r) => r.key === key)?.go;
    if (go == null) return;
    this.openWait = null;
    this.follow = false;
    this.toBottom = false;
    this.capKey = go;
    this.scrollTo = { key: go, how: "top" };
    this.fitKey = null;
  }
  // The keys up and down step through, with the window's Show earlier and Show later items.
  stepKeys(keys) { return this.view === "pinned" ? keys : this.win.stepKeys(this.winList(), keys); }

  // One slice of a rows build (buildRows with BUILD_MS). The rows on screen stay until the
  // new ones are all built; a build that only gained turns at the end since its last slice
  // goes on where it stopped. Building every row of a 6,000-turn session in one draw took
  // longer than Herdr's time for a draw, which stopped it every time.
  buildStep(status, key, rest, other = null) {
    let job = this.rowJob;
    if (job && job.key !== key) job = job.rest === rest && this.jobGoesOn(job) ? job : null;
    // A splice of an opened turn's rows that Herdr stopped halfway (spliceRows) left the rows
    // and their index apart: a splice from there found the turn in no row, and the card never drew.
    if (this.splicing) { this.splicing = false; this.rowsKey = null; }
    if (!job && other != null && this.spliceRows(status, key, rest, other)) return;
    if (job) {
      job.key = key;
      // One slice a frame: rows() is asked for more than once in a draw.
      if (job.frame === this.renders) return;
    } else {
      this.shapeStart();
      this.shapeLeft = 0;
      this.otherLeft = 0;
      this.againOpen = false;
      this.reshapeDue = false;
      this.shapeInView(status);
      // Only the newest turns changed (a turn came in, the running one grew, the next piece
      // of a long session was read): the rows before them are kept (keptFrom).
      const from = this.rowsKey != null && this.baseRows?.length ? this.keptFrom(rest) : null;
      const index = from ? new Map(this.baseIndex) : new Map();
      if (from) for (let i = from.row; i < this.baseRows.length; i++) index.delete(this.baseRows[i].key);
      job = this.rowJob = {
        key, rest, other, sessions: this.sessions.slice(), vers: this.sessions.map((x) => x.version),
        // The rows before it, for noteRows when it is done, and how many of them it gives again
        // in their places so far: those it keeps (keptFrom), then each next one that comes out
        // as the same row (a closed turn's rows are kept, closedCached).
        was: this.baseRows?.length ? { rows: this.baseRows, ver: this.baseVer ?? 0 } : null,
        same: from ? from.row : 0,
        from: from ? { ...from, rows: this.baseRows, railRows: this.railTurns } : null,
        stale: from ? (this.staleRows ?? []).filter((i) => i < from.row) : [],
        sizes: from ? this.baseSizes.slice(0, from.row) : [],
        index,
      };
    }
    this.buildStale = job.stale;
    job.frame = this.renders;
    const b0 = now();
    const until = b0 + this.buildMax();
    const s0 = this.shapeSpent ?? 0;
    // Rows the last slice built but had no time to size (below): sized first, then built on.
    const left = job.sizing;
    let out;
    if (left) {
      job.sizing = null;
      out = left.out;
      this.buildInfo = left.info;
      this.buildRail = left.rail;
      this.cachedH = left.cachedH;
      this.cacheNew = left.cacheNew;
    } else {
      // A slice goes on from where the one before ended, adding to the build's own rows. One that
      // Herdr stopped (in a turn's rows or a row's height) left its rows in them, to be added
      // again: they go back to where it began, with their sizes and index entries.
      const f = job.from;
      if (f?.own) {
        for (let i = f.row; i < f.rows.length; i++) job.index.delete(f.rows[i].key);
        f.rows.length = f.row;
        f.railRows.length = f.rail;
        if (job.sizes.length > f.row) job.sizes.length = f.row;
      }
      out = this.buildRows(status, job.from, until);
      if (job.from?.before && job.from.dayRow != null && !this.buildInfo.resume) job.sizes[job.from.dayRow] = this.height(out[job.from.dayRow]);
      // The trim's note, kept with new counts (buildRows): sized again, and no longer the same
      // row as the last build's (noteRows).
      const at = this.buildInfo.noteAt;
      if (at != null && at < job.sizes.length) { job.sizes[at] = this.height(out[at]); job.same = Math.min(job.same, at); }
    }
    // Each new row's height, inside the slice's time too: at a narrow width the heights of
    // the 1,474 rows a 10 ms slice built took 39 ms more on the rig, and Herdr stopped the
    // draw. While the rows on screen stay (a rebuild), the rest are sized in the next frame's
    // slice, unless only a few are left (about 2 ms of heights). A first build sizes them all:
    // with no rows yet, a pause would show the loading lines for a frame.
    const pause = Boolean(this.baseRows?.length);
    const old = job.was?.rows;
    for (let i = job.sizes.length, n = 0; i < out.length; i++, n++) {
      if (pause && (n & 31) === 31 && out.length - i > SIZE_REST && now() > until) {
        job.sizing = { out, info: this.buildInfo, rail: this.buildRail, cachedH: this.cachedH, cacheNew: this.cacheNew };
        this.buildSpent = (this.buildSpent ?? 0) + Math.max(0, now() - b0 - ((this.shapeSpent ?? 0) - s0));
        job.ms = (job.ms ?? 0) + (now() - b0);
        this.buildsLeft = (this.buildsLeft ?? 0) + 1;
        return;
      }
      // Indexed before it is sized: the build goes on from its first row with no size, and a
      // draw Herdr stopped between the two (its stop falls at any call) left this row in no index.
      job.index.set(out[i].key, i);
      job.sizes.push(this.cachedH.get(i) ?? this.height(out[i]));
      if (job.same === i && old && old[i] === out[i]) job.same = i + 1;
    }
    this.buildSpent = (this.buildSpent ?? 0) + Math.max(0, now() - b0 - ((this.shapeSpent ?? 0) - s0));
    job.ms = (job.ms ?? 0) + (now() - b0);
    for (const e of this.cacheNew) e.sizes = e.rows.map((_, j) => job.sizes[e.at + j]);
    const res = this.buildInfo.resume;
    if (res) {
      job.from = { ...res, rows: out, railRows: this.buildRail, own: true };
      job.vers = this.sessions.map((x) => x.version);
      job.lens = this.sessions.map((x) => x.turns.length);
      job.open = firstOpen(this.sessions.at(-1)?.turns ?? []);
      this.buildsLeft = (this.buildsLeft ?? 0) + 1;
      if (!this.baseRows) { this.baseRows = []; this.baseSizes = []; this.baseIndex = new Map(); this.probeList(); this.fitKey = null; }
      return;
    }
    this.rowJob = null;
    this.buildMs = job.ms;
    // A new column width: the place on screen before these rows come in (holdPlace). Asked for
    // until it is taken: a draw Herdr stopped in takeAnchor lost the place.
    if (this.anchorDue) { this.anchor = this.takeAnchor(); this.anchorDue = false; }
    // The rows from the first that changed on are counted for noteRows, while that reads
    // fewer rows than it keeps (a live event, a new turn); a change from near the top is left
    // out, and the memos count afresh.
    const was = job.was;
    const K = job.same;
    const noted = was && was.rows === this.baseRows && was.ver === (this.baseVer ?? 0) && out.length + was.rows.length - 2 * K <= K;
    // Until the record below is made, a draw Herdr stops (its stop falls at any call) would
    // leave these rows under the old record and key: with no key, the next build is of every row.
    this.rowsKey = null;
    // No memo carries over rows with no note (rowsSince), so the notes before them go too: they
    // hold their rows, and so those rows' sessions, one picked away from too.
    if (!noted) this.rowsLog = null;
    this.baseRows = out;
    this.railTurns = this.buildRail;
    this.baseSizes = job.sizes;
    this.baseIndex = job.index;
    this.staleRows = job.stale;
    this.probeList();
    this.rowBuild = { rest, sessions: this.sessions.slice(), lens: this.sessions.map((x) => x.turns.length), vers: this.sessions.map((x) => x.version), open: firstOpen(this.sessions.at(-1)?.turns ?? []), multi: this.buildInfo.multi, marks: this.buildInfo.marks,
      other: job.other ?? null, sets: this.turnSets().map((x) => new Set(x)), callVer: this.callVer ?? 0, loaded: this.sessions.every((x) => x.loaded) };
    this.rowsKey = key;
    this.fitKey = null;
    // The selection is on a turn the list no longer shows: agent turns were hidden, or a
    // hidden agent turn that showed while it was live has finished.
    if (this.reselect || this.selHidden()) this.reselectVisible();
    this.latestAfterBuild();
    // The change is noted last: a draw Herdr stopped in the note leaves the rows recorded and
    // the steps above done, and the window's memos, finding no note, count afresh. Noted before
    // the record, a stop there left the rows under no key, and the next build was of every row.
    if (noted) this.noteRows(was.rows, was.ver, K, out.length, out.length - was.rows.length, turnsIn(out, K, out.length) - turnsIn(was.rows, K, was.rows.length));
  }

  // Whether a build stopped between slices can go on: the same sessions, earlier ones as they
  // were, and in the newest only turns at or after the place it stopped have changed.
  jobGoesOn(job) {
    if (!job.from?.own || !job.lens) return false;
    const S = this.sessions;
    const L = S.length - 1;
    if (S.length !== job.sessions.length) return false;
    for (let i = 0; i <= L; i++) {
      if (S[i] !== job.sessions[i]) return false;
      if (i < L && (S[i].version !== job.vers[i] || S[i].turns.length !== job.lens[i])) return false;
    }
    if (job.from.si !== L) return false;
    const turns = S[L].turns;
    if (turns.length < job.lens[L]) return false;
    return job.from.ti <= this.firstChanged(turns, job.lens[L], job.vers[L], job.open);
  }

  // The first turn that can have changed since a build that had n turns, at session version ver,
  // the first of them then still open at index open: what is above a turn that is done and has
  // its reply stays as it was, but for a turn then open, which a later one can answer. A row
  // that started by itself answers no other (linkAnswer), so it says nothing of the prompt above
  // it: that one stays too unless it was answered since (turn.v). Such rows are stepped over,
  // not built again: a loop's ticks after a prompt a limit cut off can be thousands.
  firstChanged(turns, n, ver, open = n) {
    for (let safe = Math.min(n - 1, open); ; ) {
      while (safe > 0 && !(turns[safe - 1].done && hasReply(turns[safe - 1]))) safe--;
      let i = safe - 1;
      while (i >= 0 && turns[i].self) i--;
      if (i < 0 || i === safe - 1 || !(turns[i].v > ver)) return safe;
      safe = i;
    }
  }

  // Where the kept rows end, or null for a full rebuild: only when nothing but the newest
  // session changed, and in it only turns at or after a turn with its reply. A turn with no
  // reply yet can still change (it is open, a later turn answers it, or it is the newest), so
  // the rebuild starts at the last mark (a day band, or every BAND_MARK turns in one) before
  // the first such turn (firstChanged).
  keptFrom(rest) {
    const b = this.rowBuild;
    if (!b || b.rest !== rest || !b.multi || this.view === "pinned" || this.outlined() || this.filterText()) return null;
    const S = this.sessions;
    const L = S.length - 1;
    if (L < 0 || S.length !== b.sessions.length) return null;
    for (let i = 0; i <= L; i++) {
      if (S[i] !== b.sessions[i]) return null;
      if (i < L && (S[i].version !== b.vers[i] || S[i].turns.length !== b.lens[i])) return null;
    }
    const turns = S[L].turns;
    const was = b.lens[L];
    if (turns.length < was || was < 2) return null;
    const safe = this.firstChanged(turns, was, b.vers[L], b.open);
    for (let k = b.marks.length - 1; k >= 0; k--) {
      const m = b.marks[k];
      if (m.ti <= safe) return { ...m, marks: b.marks.slice(0, k) };
    }
    return null;
  }

  // A closed row's reply block as a probe part (cmdRow), made once per row object.
  cmdFor(r) {
    this.cmdOf ??= new WeakMap();
    let c = this.cmdOf.get(r);
    if (!c) { c = this.cmdRow(r); this.cmdOf.set(r, c); }
    return c;
  }

  // The parts the probe measures changed (probeDue finds them from the rows as it walks).
  probeList() { this.probeVer = (this.probeVer ?? 0) + 1; }
  // Every part the probe measures: the probed rows, then each closed row's reply block. Made
  // when asked; nothing draws from it.
  get probeRows() {
    const probed = [];
    const cmds = [];
    for (const r of this.baseRows ?? []) {
      if (PROBED.has(r.kind)) probed.push(r);
      else if (r.kind === "turn" && r.shape?.md != null) cmds.push(this.cmdFor(r));
      else if (r.live && (r.kind === "working" || r.kind === "wrow")) probed.push(this.workYou(r));
    }
    return probed.concat(cmds);
  }

  // Closed rows built with an old or blank shape (out of SHAPE_MS) get their shape where they
  // are. False when one changes what the row is made of (pasted images), for a full rebuild.
  reshapeStale(status) {
    this.shapeStart();
    this.shapeLeft = 0;
    this.otherLeft = 0;
    // Not turns the opening's rows do not hold yet (openHeld): they are shaped when taken in.
    if (!this.opening?.behind) this.shapeInView(status);
    const left = [];
    // Nearest the newest first when following, where the view is. Once this draw's time is
    // spent the rest wait as they are, without a look at each.
    const stale = this.staleRows ?? [];
    const order = this.follow ? stale.slice().reverse() : stale;
    const cg = order.length ? this.closedLookNow() : null;
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      if ((this.shapeSpent ?? 0) > this.shapeMax()) { this.shapeLeft += order.length - k; for (; k < order.length; k++) left.push(order[k]); break; }
      const r = this.baseRows[i];
      if (r?.kind !== "turn" || !r.turn) continue;
      const sh = this.shape(r.turn);
      // Left for its expected cost (shapeCost) or out of time: the rest wait too, unlooked at.
      // Going on past a turn left for its cost, with the time not yet spent, called shape() for
      // every row still to reshape in that one draw: 5,500 of them, 40 to 50 ms, on the rig.
      if (this.shapeStale) { this.shapeLeft += order.length - k - 1; for (; k < order.length; k++) left.push(order[k]); break; }
      if (sh === r.shape) continue;
      if (Boolean(sh.thumbs) !== Boolean(r.shape?.thumbs)) return false;
      const nr = { ...r, shape: sh };
      // Its height first: a draw Herdr stopped in it left the new shape at the old height, and
      // the next pass, finding the shape new, never sized it again.
      const h = this.height(nr);
      this.baseRows[i] = nr;
      this.baseSizes[i] = h;
      // A closed turn of one row, shaped at last: kept for the next rebuild (closedCached), as
      // if the build had shaped it. Most rows of a long session are shaped this way. Not one with a
      // row of its own over it (split, fold), which would be lost.
      if (cg && !r.live && !r.last && !r.split && !r.fold && this.open.has(r.key) === false) {
        this.keptFor().rows.set(r.key, { turn: r.turn, s: r.s, sig: this.closedSig(r.key, r.turn, r.si, cg), rows: [nr], sizes: [this.baseSizes[i]], at: i, shape: sh });
      }
    }
    this.staleRows = left;
    this.probeList();
    this.fitKey = null;
    return true;
  }

  // The index of a list item in rowsMemo, from baseIndex (the list adds a spacer or a gap
  // first, and its window leaves rows out: winOff): a search over every row for each one drawn took 1 ms a row in a long session.
  rowIndex(key) {
    const rows = this.rowsMemo ?? [];
    const off = this.winOff ?? 0;
    const i = this.baseIndex?.get(key);
    if (i != null && rows[i + off]?.key === key) return i + off;
    // The list's own items (the spacer or gap, Show earlier and later, the tail) are in no
    // index, and are looked for in the rows.
    if (!LIST_ITEMS.has(key) && rows === this.indexedRows) return -1;
    return rows.findIndex((r) => r.key === key);
  }

  // Whether turn ti of session si is the live newest turn (Working or Needs you): only one
  // still owed its reply. A done turn the agent woke up for again (a background task's
  // notification) keeps its reply, with an Updating line under it (waking).
  // The newest turn with no end yet, once its session is read to the end: until then the last
  // turn read may have its end in a later chunk, and it was drawn as running for days.
  isLive(s, si, ti, _status) {
    return Boolean(s.loaded) && si === this.sessions.length - 1 && ti === s.turns.length - 1 && !s.turns[ti].done;
  }
  waking(s, si, ti, status) {
    return si === this.sessions.length - 1 && ti === s.turns.length - 1 && s.turns[ti].done && s.followActive && status === "working";
  }

  // The rows, from the start or from a place (from: a mark from keptFrom, or where an earlier
  // slice stopped), whose rows and rail before it are kept. With until, it stops at a turn
  // once that time has passed and says where (buildInfo.resume), so a long session's rows are
  // built over several frames, each inside Herdr's time for a draw.
  buildRows(status, from = null, until = 0) {
    this.buildInfo = { multi: false, marks: [], resume: null };
    // A deadline a stopped draw left for a turn's steps (stepRows) is not this build's.
    this.stepUntil = 0;
    this.stepCut = false;
    // Closed turns' rows and sizes from earlier builds (closedCached), for this slice.
    this.cachedH = new Map();
    this.cacheNew = [];
    if (this.view === "pinned") { const rows = this.pinnedRows(status); this.buildRail = this.railTurns; return rows; }
    const out = !from ? [] : from.own ? from.rows : from.rows.slice(0, from.row);
    // The rail's turns: every shown turn, with the ones a search leaves out marked.
    const rail = !from ? [] : from.own ? from.railRows : from.railRows.slice(0, from.rail);
    this.buildRail = rail;
    const marks = from ? from.marks.slice() : [];
    const lastSi = this.sessions.length - 1;
    const outline = this.outlined();
    let maxN = 1;
    if (outline) for (const s of this.sessions) maxN = Math.max(maxN, s.turns.length ? s.turns[s.turns.length - 1].n + droppedOf(s) : 1);
    const numW = outlineNumW(maxN);
    const q = this.filterText();
    const agents = Boolean(this.prefs.agentTurns);
    // agentRail off (the default): agent messages get no tick (the running turn keeps its own).
    const agentRail = this.prefs.agentRail === true;
    const fromSi = from ? from.si ?? lastSi : 0;
    // What every closed row depends on besides its own turn; none while a search is on.
    const cg = this.closedLookNow();
    if (!from && cg && this.keptFor().rows.size > 2 * this.sessions.reduce((n, x) => n + x.turns.length, 0) + 100) this.keptFor().rows.clear();
    for (let si = fromSi; si < this.sessions.length; si++) {
      const s = this.sessions[si];
      const first = Boolean(from) && si === fromSi;
      const t0 = first ? from.ti : 0;
      if (!first && si > 0) out.push({ kind: "divider", key: `div:${si}`, s });
      if (!first && si > 0 && s.turns.length === 0 && s.loaded) out.push({ kind: "note", key: `empty:${si}`, text: "No turns in this session yet" });
      // A line skipped before the first turn (noteSkip).
      if (!first && s.skippedHead && !outline && !q) out.push({ kind: "note", key: `skip:${si}:head`, text: skipNote(s.skippedHead) });
      // Too large for the window: only its newest turns are kept (budget.js trim).
      // Or it is held by its end, and the older turns come as they are reached (endLine).
      const tail = this.endLine(s);
      if (tail && !first) out.push({ kind: "note", key: `tail:${si}`, text: tail });
      // Rows kept from the last build (keptFrom) hold the note as it was: it says the counts
      // now, in its place (buildStep sizes it again).
      if (tail && first && !from.own) {
        const at = out.findIndex((r) => r.key === `tail:${si}`);
        if (at >= 0 && out[at].text !== tail) { out[at] = { ...out[at], text: tail }; this.buildInfo.noteAt = at; }
      }
      // The live newest turn (isLive), found once for the session: none while the session is
      // still read, as a later chunk may hold the turn's end (a later session has no opening).
      const liveTi = s.turns.length && this.isLive(s, si, s.turns.length - 1) ? s.turns.length - 1 : -1;
      const shown = (turn, ti) => isShown(turn, { agentTurns: agents, live: ti === liveTi, turns: s.turns });
      // Day dividers when the session spans more than one day; counts are of shown turns.
      const days = new Map();
      for (let ti = t0; ti < s.turns.length; ti++) {
        const t = s.turns[ti];
        const d = t.day === undefined ? (t.day = dayKey(t.ts)) : t.day;
        if (!d || !shown(t, ti)) continue;
        const r = days.get(d) ?? { ts: t.ts, count: 0 };
        r.count++;
        days.set(d, r);
      }
      const multi = first ? from.multi ?? true : days.size > 1;
      if (si === lastSi) this.buildInfo.multi = multi;
      let day = first ? from.day ?? (from.before ? from.d : null) : null;
      // Shown turns so far in the day band, and the band's day item, for the marks.
      let band = first ? from.before ?? 0 : 0;
      let dayRow = first && from.before ? from.dayRow : null;
      let unmatched = first ? from.unmatched ?? 0 : 0;
      const flush = () => { if (unmatched) out.push({ kind: "hidden", key: `hid:${si}:${out.length}`, n: unmatched }); unmatched = 0; };
      // Where a slice stops: before turn ti, with what was built before it.
      const stop = (ti, a) => {
        this.buildInfo.resume = { si, ti, row: a.row, rail: a.rail, before: a.band, d: a.day, day: a.day, dayRow: a.dayRow, multi, unmatched: a.unmatched, marks };
        this.buildInfo.marks = marks;
        return out;
      };
      for (let ti = t0; ti < s.turns.length; ti++) {
        // Checked before every turn: on a slower machine 16 turns between checks took a 10 ms
        // slice to 45 ms, past Herdr's 50 ms for a draw.
        const at = until ? { row: out.length, rail: rail.length, marks: marks.length, band, day, dayRow, unmatched } : null;
        if (at && ti > t0 && now() > until) return stop(ti, at);
        const turn = s.turns[ti];
        const key = `${si}:${turn.n}`;
        const railAt = rail.length;
        // Agent turns while they are hidden: skipped, and counted in the header instead.
        const visit = key === this.pinVisit;
        const off = !shown(turn, ti);
        const miss = q && !this.hitOf(s, turn, q);
        if (!off && (agentRail || !turn.agent || ti === liveTi)) rail.push({ key, turn, day: turn.day ?? dayKey(turn.ts), live: ti === liveTi, miss: Boolean(miss) });
        if (off && !visit) continue;
        if (miss && !visit) { unmatched++; continue; }
        const d = turn.day;
        const newDay = multi && !q && d && d !== day;
        // Where a later rebuild can start (keptFrom): before a day band, and every BAND_MARK
        // shown turns inside one.
        if (si === lastSi && !q && !outline && (newDay || (band && band % BAND_MARK === 0))) {
          marks.push(newDay ? { ti, row: out.length, rail: railAt, before: 0, d, dayRow: null } : { ti, row: out.length, rail: railAt, before: band, d: day, dayRow });
        }
        flush();
        if (visit && (off || miss)) out.push({ kind: "note", key: `visit:${key}`, text: visitNote(miss) });
        if (newDay) {
          day = d;
          band = 0;
          dayRow = out.length;
          const r = days.get(d);
          out.push({ kind: "day", key: `day:${si}:${d}`, ...dayParts(r.ts), count: r.count });
        }
        if (!off) band++;
        const last = si === this.sessions.length - 1 && ti === s.turns.length - 1;
        const live = ti === liveTi;
        // The outline: one row per turn, under the same day bands, the same search and the
        // same agents toggle. It keeps the turn's key, so the selection carries over.
        if (outline) { out.push({ kind: "line", key, turn, s, si, last, running: live, numW, text: outlineText(noticeTurn(turn) ? kindWords(turn.sender) : turn.prompt, q) }); continue; }
        // An open turn's steps check the slice's time too (stepRows): one with 400 steps ran a
        // slice far past its end. A turn they stop is dropped and built again first in the next
        // slice, where it is not stopped (the slice's first turn), so every slice gains a turn.
        this.stepUntil = at && ti > t0 ? until : 0;
        this.turnRows({ kind: "turn", key, turn, s, si, last, live }, ti, out, status, cg);
        this.stepUntil = 0;
        if (this.stepCut) {
          this.stepCut = false;
          out.length = at.row;
          rail.length = at.rail;
          marks.length = at.marks;
          this.cacheNew = this.cacheNew.filter((e) => e.at < at.row);
          return stop(ti, at);
        }
        // A line skipped while this turn was the newest one read (noteSkip): one dim line after it.
        if (turn.skipped && !q) out.push({ kind: "note", key: `skip:${key}`, text: skipNote(turn.skipped) });
      }
      flush();
      // Built from inside a day band: the band's day item, kept, counts its turns again.
      if (first && from.before && from.dayRow != null) {
        const dd = from.day ?? from.d;
        out[from.dayRow] = { ...out[from.dayRow], count: from.before + (days.get(dd)?.count ?? 0) };
      }
    }
    this.buildInfo.marks = marks;
    return out;
  }

  // A closed turn. With pasted images its meta line and tiles are an item of their own
  // ("wtop", keyed imgs:<turn>), as a running turn's are, so a click on a tile opens the review
  // at that image (a list item has one click handler), and the row follows without its meta
  // line ("split").
  // One shown turn's rows: running, open or closed, and the wake line under the newest.
  turnRows(item, ti, out, status, cg) {
    const { key, turn, s, si, last, live } = item;
    if (live) this.liveRows(item, out);
    else if (this.open.has(key)) this.expanded(item, out);
    else if (cg && !last) this.closedCached(item, out, cg);
    else this.closedRows(item, out);
    if (this.waking(s, si, ti, status)) out.push({ kind: "wake", key: `wk:${key}`, turn, s });
  }

  // The sets that say which parts of each turn are open or shown. Every key in them starts
  // with its turn's key ("<session>:<number>", "l:" first for an update shown whole).
  turnSets() { return [this.open, this.full, this.lineOpen, this.lineTouched, this.groupOpen, this.groupTouched, this.callOpen, this.callAll]; }

  // A turn opened or closed, or a part of one (a group, a call, a whole prompt), and nothing
  // else changed: only that turn's rows are built again and put in place of its old ones.
  // Building every row walks every turn, 12 ms at 2,000 turns on the rig even with each
  // closed turn's rows kept (closedCached). Returns false when a full build is needed.
  spliceRows(status, key, rest, other) {
    const b = this.rowBuild;
    // None while a search is on: the turn's rows are made for the search, and not kept
    // (closedCached). Which turns match is in other and the sessions' versions, so the list
    // shows the same turns.
    const cg = this.closedLookNow();
    // A cleared rowsKey asks for every row to be built.
    if (this.rowsKey == null || !b?.sets || b.other !== other || this.view === "pinned" || this.outlined() || !this.baseRows?.length || !this.baseIndex) return false;
    const S = this.sessions;
    if (S.length !== b.sessions.length) return false;
    for (let i = 0; i < S.length; i++) if (S[i] !== b.sessions[i] || S[i].version !== b.vers[i] || S[i].turns.length !== b.lens[i]) return false;
    // The turns whose parts changed. New call details (callVer) change every open turn and
    // the running one.
    const keys = new Set();
    const now = this.turnSets();
    const turnOf = (k) => { const p = String(k).replace(/^l:/, "").split(":"); return `${p[0]}:${p[1]}`; };
    for (let i = 0; i < now.length; i++) {
      for (const k of now[i]) if (!b.sets[i].has(k)) keys.add(turnOf(k));
      for (const k of b.sets[i]) if (!now[i].has(k)) keys.add(turnOf(k));
    }
    // New call details, or interim texts and estimates left out of time in open turns. The
    // mark stays until the record below is made: a splice Herdr stopped before it (its stop
    // falls at any call) left nothing to rebuild the open turns. otherLeft is cleared here, so
    // what this rebuild leaves out of time is counted again.
    const again = this.againOpen;
    if (again) this.otherLeft = 0;
    if ((this.callVer ?? 0) !== b.callVer || again) {
      for (const k of this.open) keys.add(k);
      for (const r of this.baseRows) if (r.live) keys.add(r.turnKey ?? r.key);
    }
    // None: new call details with no turn open or running to show them, or the same keys in
    // another order (a part closed and opened again): nothing to build.
    if (keys.size > 8) return false;
    // Each turn's rows: a run of rows that carry it, found from its row (or its image row).
    const runs = [];
    for (const k of keys) {
      const at = this.baseIndex.get(k) ?? this.baseIndex.get(`imgs:${k}`);
      const r = at != null ? this.baseRows[at] : null;
      // Not shown (an agent turn while they are hidden): its parts draw nothing.
      if (!r) { if (this.findTurn(k)) continue; return false; }
      if (!r.turn || r.si == null || !r.s) return false;
      let a = at;
      let z = at;
      while (a > 0 && this.baseRows[a - 1].turn === r.turn) a--;
      while (z + 1 < this.baseRows.length && this.baseRows[z + 1].turn === r.turn) z++;
      // Its place in its session, found before any row changes: a turn the session no longer
      // holds gives the splice up with every row as it was.
      const ti = holds(r.s, r.turn) ? placeOf(r.s.turns, r.turn.n) : r.s.turns.indexOf(r.turn);
      if (ti < 0) return false;
      runs.push({ k, a, z, r, ti });
    }
    runs.sort((x, y) => y.a - x.a);
    this.shapeStart();
    this.stepUntil = 0;
    this.stepCut = false;
    // From here to its end the rows, their sizes and their index change together: a draw Herdr
    // stops in between leaves them apart, and the next build is of every row (buildStep).
    this.splicing = true;
    const stale = new Set(this.staleRows ?? []);
    let marks = b.marks;
    for (const { k, a, z, r, ti } of runs) {
      const { turn, s, si } = r;
      const out = [];
      this.buildStale = [];
      this.cachedH = new Map();
      this.cacheNew = [];
      this.turnRows({ kind: "turn", key: k, turn, s, si, last: Boolean(r.last), live: Boolean(r.live) }, ti, out, status, cg);
      const sizes = out.map((x, j) => this.cachedH.get(j) ?? this.height(x));
      for (const e of this.cacheNew) e.sizes = e.rows.map((_, j) => sizes[e.at + j]);
      const gone = z - a + 1;
      const d = out.length - gone;
      for (let i = a; i <= z; i++) this.baseIndex.delete(this.baseRows[i].key);
      const v0 = this.baseVer ?? 0;
      const dT = turnsIn(out, 0, out.length) - turnsIn(this.baseRows, a, z + 1);
      // Raised before the rows change: a version with no note is counted afresh, changed rows
      // under the version a memo holds would be taken as unchanged (rowsSince).
      this.baseVer = v0 + 1;
      this.baseRows.splice(a, gone, ...out);
      this.noteRows(this.baseRows, v0, a, a + out.length, d, dT);
      this.baseSizes.splice(a, gone, ...sizes);
      // The new rows, and every row after them when the count changed.
      const to = d === 0 ? a + out.length : this.baseRows.length;
      for (let i = a; i < to; i++) this.baseIndex.set(this.baseRows[i].key, i);
      // Rows that wait to be reshaped, and the places a later build can start, move with it.
      const moved = new Set();
      for (const i of stale) { if (i < a) moved.add(i); else if (i > z) moved.add(i + d); }
      for (const i of this.buildStale) moved.add(a + i);
      stale.clear();
      for (const i of moved) stale.add(i);
      if (d) marks = marks.map((m) => (m.row > a || (m.dayRow != null && m.dayRow > a) ? { ...m, row: m.row > a ? m.row + d : m.row, dayRow: m.dayRow != null && m.dayRow > a ? m.dayRow + d : m.dayRow } : m));
    }
    this.rowJob = null;
    this.staleRows = [...stale].sort((x, y) => x - y);
    this.buildStale = this.staleRows;
    this.rowBuild = { ...b, rest, marks, sets: now.map((x) => new Set(x)), callVer: this.callVer ?? 0 };
    this.againOpen = false;
    this.rowsKey = key;
    this.splicing = false;
    this.fitKey = null;
    this.probeList();
    if (this.reselect || this.selHidden()) this.reselectVisible();
    this.latestAfterBuild();
    return true;
  }

  // A closed turn's rows from the last build that made them, while nothing they depend on
  // has changed: the turn (its version, turn.v, which the reader moves on every event that
  // touches it), what every closed row depends on (closedLook), its session's place, and the
  // probe's measures of its parts (keptFor). A click that opens one turn, or a new line
  // in the newest, then builds only the turns that changed, not every row of the session
  // (step 3 of the session model). Open, running and last turns are always built: they
  // ask for calls and editors as they build.
  closedCached(item, out, cg) {
    const { key, turn, s, si } = item;
    const sig = this.closedSig(key, turn, si, cg);
    const tc = this.keptFor().rows;
    const c = tc.get(key);
    // A turn sent back to be shaped again (unshape) is built again too.
    const sh = this.shapes.get(turn);
    if (c && c.turn === turn && c.s === s && c.sig === sig && c.sizes && sh?.key != null && c.shape === this.keptShape(turn)) {
      for (let j = 0; j < c.rows.length; j++) { this.cachedH.set(out.length, c.sizes[j]); out.push(c.rows[j]); }
      // Kept for another width than the turn's last shape: that shape is the turn's again, and
      // the newest kept, as shape() would make it.
      const look = this.shapeLook();
      if (sh.fast.look !== look) this.recallShape(turn, look);
      return;
    }
    const at = out.length;
    this.closedRows(item, out);
    // A row given an old shape for now is reshaped in place later: not kept.
    if (this.shapeStale) { tc.delete(key); return; }
    const e = { turn, s, sig, rows: out.slice(at), sizes: null, at, shape: this.shapes.get(turn)?.memo };
    tc.set(key, e);
    this.cacheNew.push(e);
  }
  closedSig(key, turn, si, cg) { return `${cg}|${si}|${turn.v}|${this.keptFor().meas.get(key) ?? 0}|${turn.agent ? (this.foldState({ key, turn, si }) ?? "") : ""}`; }
  // Closed turns' kept rows (closedCached) and how often the probe has changed a measure of
  // each turn's parts since (closedSig), per layout of the parts (sigBase: the width, zoom,
  // font and text size), for the last WIDTHS_KEPT of them, the last used last. A drag back to
  // a width seen before builds every closed turn from what was kept for it.
  keptFor(base = this.sigBase()) {
    const all = (this.keptBases ??= new Map());
    let k = all.get(base);
    if (k) {
      if (this.keptLast !== base) { all.delete(base); all.set(base, k); this.keptLast = base; }
      return k;
    }
    k = { rows: new Map(), meas: new Map() };
    all.set(base, k);
    this.keptLast = base;
    if (all.size > WIDTHS_KEPT) all.delete(all.keys().next().value);
    return k;
  }
  // Whether the rows as built can be kept per turn: not while a search, the outline or the
  // Pinned view shapes them.
  closedLookNow() { return this.view === "pinned" || this.outlined() || this.filterText() ? null : this.closedLook(); }
  closedLook() {
    // The pane's width and the rail set how far a wide table may grow (tableExtra).
    return `${this.shapeLook()}|${this.sigBase()}|${this.imgVer ?? 0}|${this.measEpoch ?? 0}|${Math.round(this.pw())}|${this.railShown() ? 1 : 0}|${this.linksVer}|${this.sendersVer}|${this.repoSig()}`;
  }

  closedRows(item, out) {
    const shape = this.shape(item.turn);
    const fold = this.foldState(item);
    if (this.shapeStale) (this.buildStale ??= []).push(out.length + (fold || shape.thumbs ? 1 : 0));
    // An agent turn with a reply while agent messages are hidden: its one line, then the row
    // without the sender and, while folded, without the message.
    if (fold) { out.push({ ...item, kind: "afold", key: `af:${item.key}`, turnKey: item.key, live: false, fold }); out.push({ ...item, shape, fold }); return; }
    if (!shape.thumbs) { out.push({ ...item, shape }); return; }
    out.push({ ...item, kind: "wtop", key: `imgs:${item.key}`, turnKey: item.key, live: false });
    out.push({ ...item, shape, split: true });
  }

  // An agent turn shown, while agent messages are hidden, for its reply (ui.js agentReplied):
  // "folded" (its message is one line over the reply) or "shown" (a press on that line drew
  // the message under it: `full` holds "<turn key>:am"); null for every other turn. While a
  // search is on, the message is drawn whole, so its matches can be seen.
  foldState(item) {
    // A task notification's turn has no message to show: its line always stands in for it.
    if (noticeTurn(item.turn) && !item.live) return "folded";
    if (this.prefs.agentTurns || !item.turn?.agent || item.live || this.filterText()) return null;
    const s = this.sessions[item.si];
    if (!s || !agentReplied(item.turn, s.turns)) return null;
    return this.full.has(`${item.key}:am`) ? "shown" : "folded";
  }
  // What a fold leaves out of the closed row: its sender line and, folded, the message and
  // the strip under it (ui.js rowHeight). The row then starts a gap above the line.
  foldCut(r) {
    if (!r.fold || r.kind !== "turn") return 0;
    if (r.fold === "shown") return ROW.PAD_T + ROW.META;
    const sh = r.shape;
    return ROW.PAD_T + ROW.META + ROW.GAP + (sh.thumbs ? thumbSize(this.width, this.prefs.textSize, this.chars()) + ROW.GAP : 0)
      + 2 * ROW.BUBBLE_PY + this.rt().line * sh.p + (sh.pMore ? ROW.MORE : 0) + ROW.GAP + ROW.META;
  }
  // What a running task notification's turn leaves out of its row (workingRow): the bubble,
  // the strip under it and the gap after them. Its sender line is its quiet line.
  noticeCut(r) {
    if (r.kind !== "wrow" || !noticeTurn(r.turn)) return 0;
    const sh = r.shape;
    return 2 * ROW.BUBBLE_PY + this.rt().line * sh.p + (sh.pMore ? ROW.MORE : 0) + ROW.GAP + ROW.META + ROW.GAP;
  }
  // A task notification's turn's one quiet line, where a bubble would be: the bell and
  // "Background task finished" in the folded line's colours, with no chevron.
  quietLine(t, turn) {
    return h_flex().h(ROW.META).gap(5).items_center().text_size(11.5).min_w(0)
      .child(svg(ICON(senderIcon(turn.sender))).size(12).flex_none().text_color(t.dim))
      .child(this.labelView(senderParts(turn.sender, this.width), t.muted, this.labelRoom(turn, replyWidth(this.width)), false));
  }
  // The folded message's one line: the sender's icon, "helper-a · agent message" and a
  // chevron, quiet; a press shows the message, or folds it again. A task notification's
  // turn has no chevron: it has no message to show.
  foldLine(t, r) {
    const { turn } = r;
    const tip = this.ruleTip(turn);
    const line = h_flex().h(ROW.META).gap(5).items_center().text_size(11.5).min_w(0).cursor_pointer()
      .when(Boolean(tip), (el) => el.id("th-rule").tooltip(tip))
      .child(svg(ICON(senderIcon(turn.sender))).size(12).flex_none().text_color(t.dim))
      .child(this.labelView(senderParts(turn.sender, this.width), t.muted, this.labelRoom(turn, replyWidth(this.width)), false))
      .when(!noticeTurn(turn), (el) => el.child(svg(ICON(r.fold === "shown" ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim)));
    if (r.open) return h_flex().px(ROW.PAD_X).min_w(0).child(line);
    return this.rowFrame(t, false, false, false, [line], ROW.PAD_T, 0);
  }

  // The running turn. With pasted images its meta line and tiles are an item of their own
  // ("wtop", keyed imgs:<turn>), so a click on a tile can open the viewer (a list item has
  // one click handler), and the rest of the row follows without its meta line ("split").
  liveRows(item, out) {
    const split = Boolean(item.turn.images?.length);
    if (split) out.push({ ...item, kind: "wtop", key: `imgs:${item.key}`, turnKey: item.key, live: false });
    out.push({ ...item, kind: "wrow", split, shape: this.shape(item.turn, true) });
    // Open while it runs: the steps as they arrive, newest at the bottom, then "Working…".
    const open = this.lineIsOpen(item.key, true);
    if (open) this.stepRows(item, out, true);
    if (this.stepCut) return;
    // What the agent has said since its last call, with no mark that it is the answer: shown
    // as the newest step, where it will be once a call follows it (the key a text step has
    // there). Not known to be the reply before the turn ends, and never left out.
    const said = open ? this.saidSince(item.turn) : null;
    if (said) out.push({ ...item, live: false, kind: "itext", key: `it:${item.key}:${item.turn.steps?.length ?? 0}`, src: said.t, ...this.stepLinks(said) });
    // An answer the agent has given is shown where it will be when the turn ends, under the
    // steps, with the line open or not.
    if (answered(item.turn)) this.replyRows({ ...item, live: false }, this.replyText(item.turn), out, { running: true });
    if (open && this.status() === "working" && !this.turnStopped()) out.push({ ...item, live: false, kind: "wspin", key: `ws:${item.key}` });
  }

  // A running turn's text since its last call that is not a marked answer, as a text step
  // would hold it (core/turns.js textStep), or null. The same object while the text is the
  // same, since a step's links are kept by its object (stepLinks).
  saidSince(turn) {
    if (!turn.after?.length || turn.after.marked) return null;
    const text = turn.after.join("\n\n").trim();
    if (!text) return null;
    this.saidMemo ??= new WeakMap();
    const was = this.saidMemo.get(turn);
    if (was?.full === text) return was.step;
    const step = { k: "text", t: text.length > STEP_TEXT ? `${text.slice(0, STEP_TEXT - 1)}…` : text };
    this.saidMemo.set(turn, { full: text, step });
    return step;
  }
  // Past the slice's end, for stepRows, whose own `now` is a step's flag.
  stepsLate() { return now() > this.stepUntil; }
  // Level 1's steps, in order: each interim text, and each group's line; an open group
  // (level 2) adds one row per call. A running turn's last group, with nothing said since,
  // is the one still running. A marked answer in its place among them (a "final") is the
  // reply's, not a step.
  stepRows(item, out, live = false) {
    const { key, turn } = item;
    const steps = turn.steps ?? [];
    steps.forEach((st, i) => {
      // Out of the slice's time (buildRows sets stepUntil): the rest is left, and the turn too.
      if (this.stepCut) return;
      if (this.stepUntil && (i & 15) === 15 && this.stepsLate()) { this.stepCut = true; return; }
      if (st.k === "text") {
        out.push({ ...item, live: false, kind: "itext", key: `it:${key}:${i}`, src: st.t, ...this.stepLinks(st) });
        return;
      }
      if (st.k === "final") return;
      const now = live && i === steps.length - 1 && !turn.after?.length;
      const read = this.readsCalls(item.si, st);
      // The running group's newest call is read from the transcript's tail, so its line can
      // name what runs now.
      if (now && read && st.ids?.at(-1)) this.wantCalls(item.si, [st.ids.at(-1)], true);
      const open = this.groupIsOpen(`${key}:${i}`, live && Boolean(st.agent));
      if (open && read) this.wantCalls(item.si, st.ids);
      // A group of one call, once open, is that call's own row.
      const one = open && read && st.count === 1;
      if (!one) out.push({ ...item, live: false, kind: "grp", key: `gp:${key}:${i}`, gi: i, step: st, now, read, open });
      if (!open) return;
      st.calls.forEach((name, j) => {
        const id = read ? st.ids[j] : null;
        out.push({ ...item, live: false, kind: "call", key: `cl:${key}:${i}:${j}`, name, id, gi: i, ci: j, one, now: one && now });
        if (!id || !this.callOpen.has(`${key}:${i}:${j}`)) return;
        const c = this.callEntry(item.si, id);
        const all = this.callAll.has(`${key}:${i}:${j}`);
        // The running group's newest call with no result yet is still running.
        const going = now && j === st.calls.length - 1 && c?.st === "ok" && c.out == null;
        // Its lines wrap; the box shows OUT.SHOW rows, then Show all (oa:) shows the rest in
        // place, or, for an output longer than the panel holds (OUT.MAX lines), opens all of
        // it in the output viewer.
        // Of a result that is all here the lines are counted here, as the viewer does (openOutput).
        const box = outLines(c?.out, true, outWhole(c) ? 0 : c?.lines);
        const rows = box.lines.length ? Math.max(1, codeRows(box.lines.join("\n"), this.outPer())) : 1;
        const more = rows > OUT.SHOW;
        const view = box.cut || box.clipped;
        out.push({ ...item, live: false, kind: "cout", key: `co:${key}:${i}:${j}`, id, gi: i, ci: j, all, going, name,
          st: c?.st ?? "wait", box, rows, shown: all && more && !view ? rows : Math.min(OUT.SHOW, rows) });
        if (view) out.push({ ...item, live: false, kind: "oall", key: `oa:${key}:${i}:${j}`, id, name, view: true, total: box.total });
        else if (more) out.push({ ...item, live: false, kind: "oall", key: `oa:${key}:${i}:${j}`, id, name, all, left: rows - OUT.SHOW });
      });
      if (st.count > st.calls.length) out.push({ ...item, live: false, kind: "call", key: `cl:${key}:${i}:more`, more: st.count - st.calls.length });
    });
  }
  // A call row's parts: its entry, subagent, time, model pill (a subagent on another model
  // than the turn's), and what it ran wrapped at the room the rest leave it (at 12 px mono),
  // at most CALL_LINES lines.
  callShape(r) {
    const c = this.callEntry(r.si, r.id);
    const a = this.agentOf(r.si, r.id, r.name);
    const time = this.callTook(r.name, c, a);
    const pill = a?.m && shortModel(a.m) !== shortModel(r.turn?.model) ? shortModel(a.m) : null;
    const gaps = 6 * (1 + (pill ? 1 : 0) + (time ? 1 : 0) + (r.id ? 1 : 0));
    const room = this.prose() - (r.one ? 0 : 18) - 12 - gaps - (pill ? pill.length * 6 + 10 : 0) - (time ? Math.ceil(time.length * 6.2) : 0) - (r.id ? 12 : 0);
    const cap = wrapCap(this.short(callText(r.name, c?.input)), Math.max(8, Math.floor(room / (12 * MONO_EM))), CALL_LINES);
    return { c, a, time, pill, text: cap.text, rows: cap.rows };
  }
  lineIsOpen(key, live) { return this.lineTouched.has(key) ? this.lineOpen.has(key) : live; }
  // Whether the turn itself still runs, whatever rows are on screen: those of a build not all
  // done yet are not among them (isLiveKey).
  runs(key) {
    const [si, n] = key.split(":").map(Number);
    const s = this.sessions[si];
    // In the middle of a read an OpenCode turn is not there yet (rewindTail): as it was.
    if (this.midRead(key)) return true;
    return Boolean(turnBy(s?.turns, n)) && this.isLive(s, si, placeOf(s.turns, n));
  }
  // Whether the turn of key is in a session read only in part, in the middle of a read of its
  // running turn (OpenCode makes it again at each read, rewindTail): the newest session only, as
  // a read left half way in another one is never finished.
  midRead(key) {
    const si = Number(key.split(":")[0]);
    const s = this.sessions[si];
    return Boolean(s?.loaded && s.partial) && si === this.sessions.length - 1;
  }
  isLiveKey(key) { const i = this.baseIndex?.get(key); return i != null && Boolean(this.baseRows?.[i]?.live); }
  // A step group is open by the person's choice, else when it is a running turn's subagents.
  groupIsOpen(g, auto) { return this.groupTouched.has(g) ? this.groupOpen.has(g) : auto; }
  groupShown(k, i, turn, live) {
    const st = turn?.steps?.[i];
    return st?.k === "group" && this.groupIsOpen(`${k}:${i}`, live && Boolean(st.agent));
  }
  setGroup(g, open) {
    if (open) this.groupOpen.add(g); else this.groupOpen.delete(g);
    this.groupTouched.add(g);
  }

  // Level 3's data. Calls are read for every agent but Cursor, which records no calls' ids or
  // output: the group must carry its calls' ids.
  readsCalls(si, st) {
    const file = this.sessions[si]?.file;
    return Boolean(file && st?.ids?.some(Boolean) && CALLS_READ.has(harnessOfFile(file)));
  }
  // A call's entry, by "<file key>#<call id>" (fileKey: the machine with the path, for a session on another).
  callKey(s, id) { return `${fileKey(s?.on, s?.file)}#${id}`; }
  callEntry(si, id) { return id ? this.calls.get(this.callKey(this.sessions[si], id)) ?? null : null; }
  // What a group's line adds from the calls read so far: whether one failed, and while the
  // group runs, what its newest call runs.
  // What a group's line can say about its calls. Calls are read only when a group opens, so
  // a group not read yet claims nothing: no check and no red mark. Once every call's result is
  // in memory it has the check, or the red mark and how many failed.
  // Paths in a level 3 line (ui.js shortPaths): from the terminal's working folder, or from
  // ~. Only what is drawn: the transcript and anything copied keep the full path. The folder
  // is the one the session was found by, else the terminal's own (a pane pinned to a
  // transcript sits beside a terminal too).
  short(text) { return shortPaths(text, this.workFolder(), home()); }
  workFolder() { return this.res?.cwd || terminals().find((x) => x.address === this.terminal)?.cwd || null; }

  groupInfo(r) {
    if (!r.read) return { known: false, failed: 0, current: null };
    const cs = r.step.ids.map((id) => (id ? this.callEntry(r.si, id) : null));
    const failed = cs.filter((c) => c?.err === true).length;
    const known = cs.length > 0 && cs.every((c) => c?.st === "ok" && c.out != null);
    const last = r.now ? cs.at(-1) : null;
    return { known, failed, current: last?.input ? this.short(callText(r.step.calls.at(-1), last.input)) : null };
  }
  // Queues the calls not read yet. A call read before its output was written is read again
  // once the session has grown, while its group is open; tail reads only the file's end.
  wantCalls(si, ids, tail = false) {
    const s = this.sessions[si];
    if (!s?.file) return;
    const fresh = [];
    const again = [];
    for (const id of ids ?? []) {
      const c = id ? this.calls.get(this.callKey(s, id)) : undefined;
      if (!id) continue;
      if (c?.st === "wait") {
        // Waiting on the Trajectory detail's read, which does not move callVer: marked so its
        // landing does, and the Chat's row drawn as "Reading…" is built again (detailRead).
        if (c.detail && !c.chat) this.calls.set(this.callKey(s, id), { ...c, chat: true });
        continue;
      }
      if (!c) fresh.push(id);
      else if (!tail && c.out == null && c.ver !== s.version) again.push(id);
    }
    if (!fresh.length && !again.length) return;
    // The request's number: a read lands only in the entries still waiting for it, not in one a
    // later request made after the entry was dropped (a refusal, then Retry).
    const tok = (this.callTok = (this.callTok ?? 0) + 1);
    for (const id of [...fresh, ...again]) this.calls.set(this.callKey(s, id), { ...this.calls.get(this.callKey(s, id)), st: "wait", tok, waitAt: now() });
    // A call read again is recent, so only the file's end is read for it. On another machine a
    // job takes at most REMOTE_CALLS ids, so its output stays under the 4 MiB ceiling there.
    const per = s.on ? REMOTE_CALLS : Number.POSITIVE_INFINITY;
    const due = (ids, t) => { for (let i = 0; i < ids.length; i += per) (this.callDue ??= []).push({ file: s.file, on: s.on ?? null, ver: s.version, ids: ids.slice(i, i + per), tail: t, tok }); };
    if (fresh.length) due(fresh, tail);
    if (again.length) due(again, true);
  }
  flushCalls(cx) {
    if (this.callBusy || !this.callDue?.length) return;
    // The timer is asked for before the read is marked as running: a render Herdr stopped
    // between the two (its stop falls at any call) left the mark with no timer to clear it, and
    // no call was read again in the pane. The mark is a plain store, where no stop falls.
    this.after(cx, 0, (cx) => {
      const job = this.callDue.shift();
      if (!job) { this.callBusy = false; return; }
      cx.spawn(async (cx) => {
        const got = new Map();
        let ok = false;
        try {
          const args = [...(job.tail ? ["--tail"] : []), job.file, harnessOfFile(job.file), ...job.ids];
          const r = job.on ? await callsOn(job.on, args) : await exec("sh", [SCRIPT("core/calls.sh"), ...args]);
          ok = r.code === 0;
          for (const l of ok ? r.stdout.split("\n") : []) {
            let x = null;
            try { x = JSON.parse(l); } catch { continue; }
            if (!x || typeof x.id !== "string" || !job.ids.includes(x.id)) continue;
            const c = got.get(x.id) ?? {};
            if (x.k === "in") Object.assign(c, { input: String(x.in ?? ""), inTs: x.ts ?? null });
            if (x.k === "out") Object.assign(c, { out: String(x.out ?? ""), err: x.err === true, lines: Number(x.lines) || 0, chars: Number.isInteger(x.chars) ? x.chars : null, outTs: x.ts ?? null, ms: Number.isFinite(x.ms) ? x.ms : null });
            got.set(x.id, c);
          }
        } catch { ok = false; }
        // The pane closed, or a reload replaced it, while calls.sh ran (forget): its calls are
        // gone, and so is the mark this read would clear.
        if (this.forgotten) return;
        for (const id of job.ids) {
          const k = this.callKey(job, id);
          const was = this.calls.get(k);
          // Gone while it was read (a refused session lets go of its calls), or asked for again
          // since by another request: not kept.
          if (!was || was.tok !== job.tok) continue;
          const c = got.get(id);
          // A tail read that misses a call's input keeps the input read before.
          // The detail's cut texts (view) were of the entry before: made again (detailTick).
          if (c || was?.input != null) this.calls.set(k, { ...was, ...c, st: "ok", ver: job.ver, view: null });
          else this.calls.set(k, { st: ok ? "none" : "err", ver: job.ver });
        }
        this.pruneCalls();
        this.callBusy = false;
        this.callVer = (this.callVer ?? 0) + 1;
        cx.notify();
      });
    });
    this.callBusy = true;
  }
  // Keeps the cache at CALLS_MAX, dropping the oldest reads first but never a call in an open
  // group, so open groups are not read over and over.
  pruneCalls() {
    if (this.calls.size <= CALLS_MAX) return;
    const keep = new Set();
    // The call the Trajectory's detail shows.
    if (this.dwant) keep.add(this.dwant.key);
    const groups = new Set(this.groupOpen);
    for (const r of this.baseRows ?? []) if (r.live && r.turn) (r.turn.steps ?? []).forEach((st, i) => { if (st.agent) groups.add(`${r.key}:${i}`); });
    for (const g of groups) {
      const [si, n, i] = g.split(":");
      const s = this.sessions[Number(si)];
      for (const id of this.findTurn(`${si}:${n}`)?.steps?.[Number(i)]?.ids ?? []) if (id) keep.add(this.callKey(s, id));
    }
    for (const [k, c] of this.calls) {
      if (this.calls.size <= CALLS_MAX) break;
      if (!keep.has(k) && c.st !== "wait") this.calls.delete(k);
    }
  }
  // ---- the Trajectory detail's read of its call ----
  // The call the detail shows, stored by the frame that draws it (trajFrame) as one plain
  // assignment: its key (file and call id) and when that key first came, or null when no call's
  // detail shows. The 120 ms timer set up in init acts on it (detailTick); no timer is asked for
  // at a selection or in a draw, so a stopped draw leaves at most the old want.
  detailWant(r) {
    const s = r?.call ? this.sessions[r.si] : null;
    if (!s?.file || !CALLS_READ.has(harnessOfFile(s.file))) return null;
    // Kept by machine too (callKey), and read on that machine (on).
    const key = this.callKey(s, r.call);
    const w = this.dwant;
    const tail = r.lk === "running";
    // The same call goes on as it was, but a call that ended meanwhile is no running one.
    if (w?.key === key) return w.tail === tail ? w : { ...w, tail };
    return { key, file: s.file, on: s.on ?? null, srv: Boolean(s.srv), id: r.call, si: r.si, at: now(), shell: toolKind(r.tool) === "command", tail };
  }
  // From the 120 ms timer: reads the wanted call once its selection is DETAIL_SETTLE_MS old and
  // its entry has no result, no whole input or no cut texts. An entry with a result is final at
  // any session version; one with none is read again (with --tail) when the version moves, and
  // what it has stays on screen meanwhile. A read marked waiting over DETAIL_WAIT_MS is lost and
  // asked again. Nothing here runs in a draw.
  detailTick(cx) {
    const w = this.dwant;
    // The pages read of another call, or of one whose detail is gone, are let go.
    if (this.dpage && (!this.traj || this.dpage.key !== w?.key)) dropPages(this);
    // Back in the Chat (leaveTraj), the want stays, so pruneCalls keeps its entry for the way
    // back, but nothing is read for a detail no one sees.
    if (!this.traj || !w || now() - w.at < DETAIL_SETTLE_MS) return;
    const s = this.sessions[w.si];
    if (s?.file !== w.file || (s?.on ?? null) !== (w.on ?? null)) return;
    const c = this.calls.get(w.key);
    if (c?.st === "wait" && now() - (c.waitAt ?? 0) < DETAIL_WAIT_MS) return;
    if (detailSettled(c, w.file, s.version)) {
      const seen = c.view ? c : { ...c, view: callView(c, w.shell) };
      if (seen !== c) { this.calls.set(w.key, seen); cx.notify(); }
      pageTick(this, cx, w, seen, () => gpuiBase.ScrollHandle?.new?.() ?? null);
      return;
    }
    // --tail only for an entry whose whole input is known, or for a running call's first read: a
    // call the Chat read before the file's last part has none, and a tail read would never find it.
    this.detailRead(cx, w, s.version, c && wholeKnown(c, w.file) ? true : w.tail && c?.whole === undefined);
  }
  // One run of calls.sh --detail for the wanted call. Its answer is one assignment to the entry,
  // kept only if no later request took the entry since (tok); the frame it asks for draws the
  // entry of the call then selected, so the order reads land in decides nothing. It asks for a
  // frame and, unless the Chat asked for the call while it read (chat, set by wantCalls), nothing
  // else: callVer is the Chat's rows key, and the Chat's turns need not build again for it.
  detailRead(cx, w, ver, tail) {
    const tok = (this.callTok = (this.callTok ?? 0) + 1);
    // The entry this read takes over may be one the Chat waits for: marked by wantCalls, or read
    // by the Chat's own queue, whose answer then has no entry to land in. Its mark goes on.
    const old = this.calls.get(w.key);
    const chat = old?.st === "wait" && (old.chat === true || !old.detail);
    this.calls.set(w.key, { ...old, st: "wait", tok, waitAt: now(), detail: true, chat });
    cx.spawn(async (cx) => {
      let got = null;
      let ok = false;
      try {
        const args = [...(tail ? ["--tail"] : []), "--detail", w.file, harnessOfFile(w.file), w.id];
        const r = w.on ? await callsOn(w.on, args) : await exec("sh", [SCRIPT("core/calls.sh"), ...args]);
        ok = r.code === 0;
        if (ok) got = callLines(r.stdout, w.id);
      } catch { ok = false; }
      // Closed meanwhile (forget), as in flushCalls.
      if (this.forgotten) return;
      const was = this.calls.get(w.key);
      if (!was || was.tok !== tok) return;
      // A read that finds nothing new keeps what the entry had.
      const c = got || was.input != null || was.out != null ? { ...was, ...got, st: "ok", ver } : { st: ok ? "none" : "err", ver };
      // Read with --detail: whole is known now, as null when calls.sh printed none.
      c.whole = got?.whole ?? was.whole ?? null;
      if (c.whole != null || NO_WHOLE.has(harnessOfFile(w.file))) c.miss = false;
      else if (tail) c.miss = was.miss ?? "due";
      else c.miss = ok ? false : ver;
      c.view = callView(c, w.shell);
      delete c.detail;
      delete c.chat;
      this.calls.set(w.key, c);
      this.pruneCalls();
      if (was.chat) this.callVer = (this.callVer ?? 0) + 1;
      cx.notify();
    });
  }

  // Where the first line with a time starts in a session's file (core/thinking.js seekArgs), so a
  // turn's thinking is read from the turn's own line and not from the top of the session.
  async thinkSeek(file, on, iso) {
    this.thinkSeeks = (this.thinkSeeks ?? 0) + 1;
    const [script, ...args] = seekArgs(serverAddr(file), iso);
    const r = on ? await shOn(await atOf(on), `core/${script}`, args) : await exec("sh", [SCRIPT(`core/${script}`), ...args]);
    if (r.code !== 0) throw new Error(clean(r.stderr) || `${script} exit ${r.code}`);
    return r.stdout;
  }
  // One chunk of a session read with its thinking kept (core/thinking.js readThinking): the
  // extractor's output with its "reasoning" argument, run on the session's machine.
  async thinkRun(file, on, offset, chunk) {
    this.thinkReads = (this.thinkReads ?? 0) + 1;
    const [script, ...args] = thinkArgs(serverAddr(file), offset, chunk, on ? REMOTE_OUT : null);
    const r = on ? await shOn(await atOf(on), `core/${script}`, args) : await exec("sh", [SCRIPT(`core/${script}`), ...args]);
    if (r.code !== 0) throw new Error(clean(r.stderr) || `${script} exit ${r.code}`);
    return r.stdout;
  }

  // The wanted turn's thinking from the session's server (its thinking op), for a session read
  // through one that has the op: the answer as readThinking gives it, or null where there is no
  // such server or it did not answer, and the pane reads with the script instead (thinkRun).
  async thinkAsk(w) {
    if (!w.srv || w.noSrv || serverRev(w.on, "thinking") < 1) return null;
    this.thinkAsks = (this.thinkAsks ?? 0) + 1;
    try {
      return thinkingFromWire(await rpcOn(w.on, "thinking", { ...serverAddr(w.file), ts: w.ts, n: w.n, ...(w.prompt != null ? { prompt_head: w.prompt.slice(0, PROMPT_HEAD) } : {}) }, w, TAB_ASK_MS));
    } catch { return null; }
  }
  // The wanted subagent's steps from the session's server (its steps op), the same way: a
  // read's state as readSteps leaves it, or null.
  async stepsAsk(w) {
    if (!w.srv || w.noSrv || !w.agent || serverRev(w.on, "steps") < 1) return null;
    this.stepsAsks = (this.stepsAsks ?? 0) + 1;
    try { return stepsFromWire(await rpcOn(w.on, "steps", { ...serverAddr(w.sfile), agent: w.agent }, w, TAB_ASK_MS)); } catch { return null; }
  }
  // A tab's read (want w) that its tick took as lost: the server may have left its request
  // unanswered, which no script fallback follows. The request is ended on this computer's link,
  // so it holds none of the link's places (the want is its owner; on another machine the
  // request is a process that ends after TAB_ASK_MS), and the want reads with the script from
  // then on.
  askLost(w) {
    if (!w?.srv || w.noSrv) return;
    w.noSrv = true;
    if (!w.on) { try { localLinkOf().cancel(w); } catch { /* no link */ } }
  }

  // One chunk of a subagent's own transcript (core/steps.js readSteps), read as a session's
  // file is, on the session's machine.
  async stepsRun(file, on, offset, chunk) {
    this.stepsReads = (this.stepsReads ?? 0) + 1;
    // "sidechain": a subagent's transcript marks every line as a side chain, which the extractor
    // leaves out unless told the file is one (core/extract.sh).
    const r = on ? await shOn(await atOf(on), "core/extract.sh", [file, String(offset), String(chunk), "claude", "sidechain", String(REMOTE_OUT)])
      : await exec("sh", [SCRIPT("core/extract.sh"), file, String(offset), String(chunk), "claude", "sidechain"]);
    if (r.code !== 0) throw new Error(clean(r.stderr) || `extract.sh exit ${r.code}`);
    return r.stdout;
  }
  // Where a subagent's own records begin in its transcript (core/steps.js readSteps, extract.sh
  // forkstart): after the records a fork copied from its caller, the session's file.
  async stepsStart(file, on, caller) {
    const args = [file, "0", "0", "claude", "forkstart", caller];
    const r = on ? await shOn(await atOf(on), "core/extract.sh", args) : await exec("sh", [SCRIPT("core/extract.sh"), ...args]);
    if (r.code !== 0) throw new Error(clean(r.stderr) || `extract.sh exit ${r.code}`);
    return r.stdout;
  }

  // ---- the detail's long texts, in pages (pages.js, pagepane.js) ----
  // One page of the wanted call's input or output: its output from the session's server where
  // that pages it (detail, revision 2), else by calls.sh --page on the session's machine. A key
  // that is a token is the server's; a number is the script's, a place in characters. A first
  // page the server does not give is read by the script, and so are the ones after it.
  async pageRead(w, part, key, max) {
    if (part === "out" && (typeof key === "string" || (key == null && w.srv && detailRev(w.on) >= 2))) {
      try { return serverPage(await rpcOn(w.on, "detail", { ...serverAddr(w.file), call: w.id, rev: 2, max, ...(key ? { next: key } : {}) }, this)); }
      catch (e) { if (key != null) throw Object.assign(e, { restart: e?.code === "bad_cursor" }); }
    }
    const from = Number(key) || 0;
    const args = ["--detail", "--page", `${part}:${from}:${max}`, w.file, harnessOfFile(w.file), w.id];
    const r = w.on ? await shOn(await atOf(w.on), "core/calls.sh", args) : await exec("sh", [SCRIPT("core/calls.sh"), ...args]);
    if (r.code !== 0) throw new Error(clean(r.stderr) || `calls.sh exit ${r.code}`);
    return scriptPage(r.stdout, w.id, part, from);
  }

  // A call row's click: its output box opens or closes (level 3).
  toggleCall(c) {
    if (this.callOpen.has(c)) { this.callOpen.delete(c); this.callAll.delete(c); } else this.callOpen.add(c);
  }
  // The open groups' calls that can show output, by "<turn>:<step>:<call>".
  openCalls(k, turn) {
    const si = Number(k.split(":")[0]);
    const live = this.isLiveKey(k);
    const out = [];
    (turn.steps ?? []).forEach((st, i) => {
      if (!this.groupShown(k, i, turn, live) || !this.readsCalls(si, st)) return;
      st.ids.forEach((id, j) => { if (id) out.push(`${k}:${i}:${j}`); });
    });
    return out;
  }

  // → opens the selected turn one level deeper: the turn, then its line (level 1), then its
  // step groups (level 2), then their calls' output (level 3). ← backs out one level. A
  // running turn has no closed state: its line opens and closes.
  deeper(cx) {
    const k = this.sel;
    const turn = k ? this.findTurn(k) : null;
    if (!turn) return false;
    const live = this.isLiveKey(k);
    if (!live && !this.open.has(k)) { this.toggle(k, cx); this.lineOpen.add(k); this.lineTouched.add(k); return true; }
    if (!this.lineIsOpen(k, live)) { this.toggleLine(k, live); cx.notify(); return true; }
    const groups = (turn.steps ?? []).map((st, i) => (st.k === "group" ? i : null)).filter((i) => i != null);
    if (groups.some((i) => !this.groupShown(k, i, turn, live))) { for (const i of groups) this.setGroup(`${k}:${i}`, true); cx.notify(); return true; }
    for (const c of this.openCalls(k, turn)) this.callOpen.add(c);
    cx.notify();
    return true;
  }
  shallower(cx) {
    const k = this.sel;
    const turn = k ? this.findTurn(k) : null;
    if (!turn) return false;
    const live = this.isLiveKey(k);
    const calls = [...this.callOpen].filter((c) => c.startsWith(`${k}:`) && this.groupShown(k, Number(c.split(":")[2]), turn, live));
    if (calls.length && this.lineIsOpen(k, live)) { for (const c of calls) { this.callOpen.delete(c); this.callAll.delete(c); } cx.notify(); return true; }
    const groups = (turn.steps ?? []).map((_, i) => i).filter((i) => this.groupShown(k, i, turn, live));
    if (groups.length && this.lineIsOpen(k, live)) { for (const i of groups) this.setGroup(`${k}:${i}`, false); cx.notify(); return true; }
    if (this.lineIsOpen(k, live) && (live || this.open.has(k))) { this.toggleLine(k, live); cx.notify(); return true; }
    if (!live && this.open.has(k)) { this.toggle(k, cx); return true; }
    return false;
  }

  // The Pinned view: the pinned turns oldest first (the order of the keys 1 to 7). A closed
  // pin is a compact row (pinRow: its digit, number, time, two lines of the prompt and one of
  // the reply, and its unpin control), so seven fit in the column; an open one is the card,
  // as in the list. A row
  // shows only its time, so a day header goes above the first pin of each day.
  pinnedRows(status) {
    const L = this.pinnedList();
    if (!L.length) return [{ kind: "note", key: "pins:none", text: "No pins yet. Select a turn in the list and press p to pin it. Pins stay with this session, and 1 to 7 bring you back to each." }];
    const out = [];
    const now = Date.now();
    let day = null;
    L.forEach((p, i) => {
      const d = dayKey(p.turn?.ts);
      if (d && d !== day) {
        day = d;
        out.push({ kind: "pday", key: `pday:${i}`, ...dayParts(p.turn.ts, now) });
      }
      if (!p.turn) {
        out.push({ kind: "note", key: `pins:${i}`, pinNo: i + 1, text: p.state === "gone" ? `${i + 1} · ${pinName(p.pin, "This turn")} is no longer in this session. Click to unpin it.` : p.state === "beyond" ? `${i + 1} · ${pinName(p.pin, "This turn")} is older than the turns this session shows` : `${i + 1} · ${pinName(p.pin, "This turn")} · reading this session…` });
        return;
      }
      const si = this.sessions.indexOf(p.s);
      const live = this.isLive(p.s, si, placeOf(p.s.turns, p.turn.n), status);
      const item = { kind: "turn", key: p.key, turn: p.turn, s: p.s, si, last: false, live, pinNo: i + 1 };
      // Opened, a pin is drawn as in the list: the card, or the running turn's rows.
      if (this.open.has(p.key)) { if (live) this.liveRows(item, out); else this.expanded(item, out); }
      // Closed, a running pin is compact too, with its live state on the reply line. live
      // stays off on that item: rows() turns a live last item into the running turn's card.
      else out.push({ ...item, live: false, running: live, fresh: p.state === "new", compact: true, pinN: p.pin.n, shape: this.pinShape(p.turn, live) });
      if (this.waking(p.s, si, placeOf(p.s.turns, p.turn.n), status)) out.push({ kind: "wake", key: `wk:${p.key}`, turn: p.turn, s: p.s });
    });
    return out;
  }

  // Shows all turns or the pinned ones in this pane, keeping the selection.
  setView(view) {
    if (this.view === view) return;
    this.view = view;
    this.pinVisit = null;
    if (view === "pinned") {
      const L = this.pinnedList();
      if (!L.some((p) => p.key === this.sel)) this.sel = L.find((p) => p.key)?.key ?? null;
    }
    this.follow = false;
    if (this.sel) this.scrollTo = { key: this.sel, how: "center" };
  }

  // v: the Pinned column beside this pane, from PIN_SPLIT_MIN (480 px) wide; narrower, the
  // switch in this pane, with a toast that says why. In the Pinned pane, v goes back to the
  // main pane. auto: opened by a pin or by Threads opening with pins, so no switch when there
  // is no room, and the keyboard stays in this pane.
  openPinned(cx, auto = false) {
    if (this.pinnedPane) {
      const main = this.mainPane();
      if (main) run("pane.focus", { pane: main.pane });
      return true;
    }
    // An ask past its time ends at the press (splitBusy), before anything below reads it.
    this.splitBusy(cx);
    const open = this.pinnedPaneOpen();
    if (open) { if (!auto) run("pane.focus", { pane: open.pane }); return true; }
    if (this.view === "pinned") { if (!auto) this.setView("all"); return true; }
    const me = this.me();
    // With the Trajectory open on the right the column splits off it, so the row is the Chat,
    // the Trajectory, then the column, whichever opened first. A bottom one is not in the row.
    // v does nothing while a dock move is under way.
    if (this.dockMoving()) return true;
    const traj = this.trajRightOpen();
    // A close's weights under way: the panes it left to px at their targets first, before the
    // fit reads the widths the close is passing through. With no record left the column's
    // opening has no room to land with: the row stays at px.
    const back = this.splitAsk ? null : this.rowCancelClose(cx, "the column opened during a close");
    const want = pinColumn(this.pw(), this.keptPinWidth());
    // The Trajectory under the Chat: the column splits off it with no px (stacked).
    const stack = this.stacked();
    const fit = stack ? { chat: null, col: want } : traj ? this.rowPinFit(me, traj, want) : this.pinKeep(me, want);
    const px = fit?.col ?? null;
    if (!me || !px) {
      if (auto) return false;
      this.setView("pinned");
      // Wide enough, but the terminals would go under their keep (pinKeep).
      if (me) this.say(this.pw() >= PIN_SPLIT_MIN ? "Pinned shows here: the row has no room for the Pinned column" : `Pinned shows here: the Pinned column needs Threads ${PIN_SPLIT_MIN} px wide`, "pin", cx, 3500);
      return true;
    }
    if (this.splitAsk) return true;
    // The row on weights goes to px where it is (the split takes its room from the terminals).
    if (fit.T != null) this.rowPx(cx, null);
    // One under the other: the row's record says nothing of the panes the split leaves, and its
    // widths would be heights. Dropped, with no px, so no later poll sends them.
    if (stack) this.rowForget(cx);
    // With the Trajectory open, the px the Chat gives so the terminals keep their 200 px come
    // back to it when the column closes (autoPinned, with the Chat's width from before).
    const was = back ?? this.chatAt(Math.round(this.pw()) + PANE_FRAME);
    this.pinChatBack = traj && fit.chat != null && fit.chat < was ? { px: was } : null;
    // The Chat's px: the fit's, else the close's target (its measure may be the close's), else
    // the width a close last sent it back to when it is within 3 px of that (chatAt).
    this.pinPx(me, fit.chat ?? back ?? (this.chatHome ? this.chatAt(Math.round(this.pw()) + PANE_FRAME) : null), !stack);
    // The row as this pane knew it: the column's first weight lands at its width (pairBegin).
    if (fit.R > 0 && !traj) {
      const put = () => setShared(PAIR_KEY, { ...(shared(PAIR_KEY) ?? {}), [this.terminal]: { S: fit.S, R: fit.R } });
      if (cx?.timer) this.after(cx, 0, put);
      else put();
    }
    // With the row's room known, the column goes on weights with the others once it holds its
    // px (rowPlan, from settleSplit).
    const row = fit.T != null ? { T: fit.T, S: fit.S, m: fit.m, chat: fit.chat ?? fit.m, traj: fit.traj, trajPane: traj.pane } : null;
    this.splitAsk = { before: panes().map((p) => p.pane), px, back: auto ? me.pane : null, until: Date.now() + 4000, row, stack };
    run("pane.split", { pane: traj ? traj.pane : me.pane, direction: "right", mod: MOD, props: { ...this.splitProps(), view: "pinned" } });
    return true;
  }
  // The column's opening with the Trajectory open. With the row on weights the terminals hold
  // k S px, so the column keeps their 200 px each as pinKeep does (ui.js pinFit: the terminals
  // give, then the Chat, then the column; the Trajectory keeps its width). With the row at px
  // its room is not known: the width as asked, as before. { chat, col, T, S, m, traj }, or null
  // with no room.
  rowPinFit(me, traj, px) {
    if (!me || !px) return null;
    const ent = this.rowNow();
    const n = ent?.k > 0 && ent.S > 0 ? this.rowWidths({ chat: me.pane, traj: traj.pane }) : null;
    if (!n) return { chat: null, col: px };
    const T = ent.k * ent.S - SPLIT_GAP;
    const others = panes().filter((p) => p.tab === me.tab && p.pane !== me.pane && p.pane !== traj.pane).length;
    const m = n[me.pane];
    const f = pinFit(m, px, T, TERM_KEEP * others);
    // The Chat's give in whole px, rounded up so the terminals keep theirs.
    return f ? { chat: f.chat === m ? null : Math.floor(f.chat), col: f.col, T, S: ent.S, m, traj: n[traj.pane] } : null;
  }

  // Before a split off this pane (the Pinned column, the Trajectory): this pane at a px width,
  // so the new pane's room comes from the terminal. A split takes half its target's weight,
  // so at a weight this pane would lose half its room. A px of its own still applying
  // (sizeTo), or the width a probe under way keeps, is the width it keeps, not a weight's
  // trial width. Returns that px.
  pinPx(me, at = null, send = true) {
    const px = at ?? this.weighAfter?.px ?? this.weighing?.n0 ?? Math.round(this.pw()) + PANE_FRAME;
    if (send) run("layout.resize", { id: me.pane, px });
    this.weighing = null;
    this.weighAfter = null;
    this.weightNow = null;
    return px;
  }

  // Whether a split asked for (the Pinned column's, the Trajectory's) is still under way, as v
  // and y ask at a press. The poll ends an ask (settleSplit), but a press must not wait on a
  // poll: with none run since the ask's time passed, the press would be dropped, and with none
  // running at all every later press would be. So the ask ends here too: its pane has come
  // (settled as the poll settles it), or its time is up with no pane (the split failed or was
  // dropped) and the press asks again. The ask had put this pane at a px width (pinPx): when
  // the press does not split again (no room now), the next poll sends it back to a weight, as
  // the poll's own ending of the ask does. A press that splits again holds that off (toWeight).
  splitBusy(cx) {
    const a = this.splitAsk;
    if (!a) return false;
    if (a.made || panes().some((p) => p.mod === MOD && !a.before.includes(p.pane))) this.settleSplit(cx);
    else if (Date.now() > a.until) { this.splitAsk = null; this.weighAt = Date.now(); }
    return Boolean(this.splitAsk);
  }

  // Once the split has applied: the new pane goes in the Pinned map and gets the column's
  // width. Opened by a pin or by Threads opening, the keyboard goes back to Threads. The
  // Trajectory's pane first takes the row's room, to see how much there is (settleTraj).
  settleSplit(cx) {
    const a = this.splitAsk;
    if (!a) return;
    if (a.made) { this.settleTraj(a, cx); return; }
    const made = panes().find((p) => p.mod === MOD && !a.before.includes(p.pane));
    if (made && a.map === TRAJ_MAP_KEY && a.stack) {
      // Split off a Chat that is one under the column: the halves the split gave, no probe.
      this.splitAsk = null;
      remember(this.terminal, made.pane, a.map);
    } else if (made && a.map === TRAJ_MAP_KEY) {
      remember(this.terminal, made.pane, a.map);
      this.splitAsk = { ...a, made: made.pane, probeAt: Date.now(), seen: null };
      // The width it takes to measure the room is not the owner's: held from the probe's start
      // to past its longest wait, however late the pane came.
      this.holdTrajWidth(ROOM_WAIT + TRAJ_W_HOLD);
      run("layout.resize", { id: made.pane, weight: ROOM_WEIGHT });
      this.settleTraj(this.splitAsk, cx);
    } else if (made) {
      this.splitAsk = null;
      remember(this.terminal, made.pane, a.map ?? PIN_MAP_KEY);
      if (!a.stack) run("layout.resize", { id: made.pane, px: a.px });
      if (a.back) run("pane.focus", { pane: a.back });
      // Split off the Trajectory with the row's room known: the column onto a weight once it
      // holds its px, the Chat and the Trajectory held where they are. Its weights share the
      // terminals' room and its own: T, and what the Chat gave.
      const me = this.me();
      if (a.row && me) this.rowPlan = { probe: made.pane, t: a.px, S: a.row.S, Rr: a.row.T + (a.row.m - a.row.chat), held: { [me.pane]: a.row.chat, [a.row.trajPane]: a.row.traj }, at: Date.now() };
    } else if (Date.now() > a.until) { this.splitAsk = null; this.toWeight(); }
  }

  // The Trajectory split's width. Herdr gives no window size, and a pane the Chat holds at a
  // px width keeps it when a split beside it asks for more than the terminal has: the row
  // then runs past the window's edge, and each pane still measures its full width. So the
  // new pane first takes the row's room by weight (ROOM_WEIGHT against the terminal's 1 or
  // so), and the width it reports once it holds still is that room: the row less the Chat and
  // any pane of a fixed width. trajFit then says what the Trajectory and the Chat get: the
  // other panes give first, down to TERM_KEEP each (trajKeep), then the Chat, then the
  // Trajectory. With too little room even then, the new pane closes and the Trajectory shows
  // in the Chat's pane, as under TRAJ_SPLIT_MIN, so no pane is squeezed for it. A Chat
  // narrowed for it gets its width back when the Trajectory closes (trajGiveBack), unless w
  // resized the Chat while it was open.
  settleTraj(a, cx) {
    // Closed while it was measured: nothing to fit, and the Chat stays as it is.
    if (!panes().some((p) => p.pane === a.made)) { this.splitAsk = null; return; }
    const at = Date.now();
    const w = shared(WIDTH_KEY)?.[a.made];
    const late = at - a.probeAt > ROOM_WAIT;
    if (Number.isFinite(w) && a.seen?.w !== w) a.seen = { w, at };
    const still = a.seen && at - a.seen.at >= ROOM_STILL && at - a.probeAt >= ROOM_FIRST;
    if (!still && !late) {
      if (cx?.timer && !this.roomTimer) { this.roomTimer = true; this.after(cx, 50, (cx) => { this.roomTimer = false; this.settleSplit(cx); }); }
      return;
    }
    this.splitAsk = null;
    // The probe's width may be measured after this: held until the fitted width is in.
    this.holdTrajWidth(TRAJ_W_HOLD);
    // Put under the Chat while it was measured: no px, which would be heights, and no landing.
    // The fit's px go to the Chat and the Trajectory alone, so the column's place is not asked.
    if (!this.mayPx(true)) return;
    // Not measured in time: the width asked for, as before.
    if (!a.seen) { run("layout.resize", { id: a.made, px: a.px }); return; }
    const me = this.me();
    const fit = trajFit(a.chat, a.px, a.seen.w + PANE_FRAME, this.trajKeep(me, a.made));
    if (!fit) {
      // At a px it gives no weight to its neighbour as it closes (Herdr gives a closed pane's
      // weight to the pane before it, the Chat).
      run("layout.resize", { id: a.made, px: TRAJ_MIN });
      run("pane.close", { pane: a.made });
      this.trajOpen = false;
      // The Chat at the width it had before the split, which may have taken some of it, and
      // then a weight that keeps it (sizeTo), as after any px of its own.
      if (me) { this.sizeTo(a.chat); run("pane.focus", { pane: me.pane }); }
      this.enterTraj();
      return;
    }
    run("layout.resize", { id: a.made, px: fit.traj });
    if (fit.chat < a.chat && me) run("layout.resize", { id: me.pane, px: fit.chat });
    // The Chat's width from before the Trajectory, whether it gave the Trajectory room or only
    // the px its landing may take: the width it goes back to when the Trajectory closes.
    if (me) this.trajChatBack = { px: this.chatAt(a.chat), pane: a.made };
    // The row onto weights once the Trajectory holds its width (rowPoll). The room probe is the
    // first point of the line that lands it: at ROOM_WEIGHT it measured nearly all the room the
    // weights share, and the Chat's narrowing adds to that room what it gave.
    const pin = this.pinnedPaneOpen();
    const pw = pin ? shared(WIDTH_KEY)?.[pin.pane] : null;
    if (me && (!pin || Number.isFinite(pw))) {
      const held = { [me.pane]: fit.chat, ...(pin ? { [pin.pane]: Math.round(pw) + PANE_FRAME } : {}) };
      this.rowPlan = { probe: a.made, t: fit.traj, seed: [ROOM_WEIGHT, a.seen.w + PANE_FRAME + (a.chat - fit.chat)], held, at: Date.now() };
    }
  }
  // What the row's other panes keep beside the Trajectory: TERM_KEEP each. Herdr does not say
  // where a pane sits, so every other pane in the Chat's tab counts (a pane above or below
  // the row too, which only makes the Trajectory narrower), less the Chat, the new pane and
  // the Chat's Pinned column, which is at a px of its own.
  trajKeep(me, made) {
    if (!me) return 0;
    const pin = this.pinnedPaneOpen()?.pane;
    return TERM_KEEP * panes().filter((p) => p.tab === me.tab && p.pane !== me.pane && p.pane !== made && p.pane !== pin).length;
  }
  // The Trajectory pane's widths for the next ms, at least, are the split's own, not the
  // owner's (shareWidth). A hold already longer stands.
  holdTrajWidth(ms) {
    const kept = shared(TRAJ_W_KEY) ?? {};
    const hold = Math.max(kept.hold ?? 0, Date.now() + ms);
    if (hold !== kept.hold) setShared(TRAJ_W_KEY, { ...kept, hold });
  }
  // The Trajectory pane closed: a Chat narrowed to make room for it gets its width back,
  // unless w fitted the Chat since (fitToReading). Either
  // way the Chat goes back to a weight that keeps its width (sizeTo, or toWeight once the row
  // settles): it is at a px only while the Trajectory is open.
  trajGiveBack(cx) {
    // A bottom pane took no width from the Chat: its close gives none back.
    const open = Boolean(this.trajRightOpen());
    const closed = this.trajWasOpen && !open;
    this.trajWasOpen = open;
    const back = this.trajChatBack;
    // Its pane gone, the width back is used once, by whichever way the close goes below (back).
    const gone = back && !panes().some((p) => p.pane === back.pane);
    if (gone) this.trajChatBack = null;
    const side = !this.pinnedPane && !this.trajPane;
    // The column's give was against the row with the Trajectory: gone with it.
    if (closed) this.pinChatBack = null;
    // Closed from where it was not beside the Chat: no width is given back, and no weights.
    if ((closed || gone) && side && this.leftApart(cx)) { this.trajChatBack = null; return; }
    // The column's close still under way: both side panes closed together (rowCloseBoth).
    const closing = closed && side ? this.rowClosing() : null;
    if (closing && this.me()) {
      const px = gone ? back.px : closing.targets[this.me().pane];
      this.rowCloseBoth(px, cx);
      return;
    }
    // The row on weights: the Chat gets the Trajectory's weight (Herdr gives a closed pane's to
    // the pane before it), and rowClose asks the weights that keep each pane left, the Chat at
    // the width it had before the split narrowed it.
    const ent = this.rowNow();
    if (closed && side && ent?.k > 0 && ent.ids?.traj && this.me()) {
      const targets = Object.fromEntries(Object.values(ent.ids).filter((id) => id !== ent.ids.traj).map((id) => [id, ent.n[id]]));
      if (back?.pane === ent.ids.traj) targets[ent.ids.chat] = this.chatHome = back.px;
      if (this.rowClose(ent.ids.traj, targets, cx)) return;
    }
    if (gone) {
      // Within 1 px of it already: only the weight below.
      const at = this.paneW != null ? Math.round(this.paneW) + PANE_FRAME : null;
      if (this.me() && !(at != null && Math.abs(at - back.px) <= 1)) { this.sizeTo(back.px); return; }
    }
    if (closed) this.weighAt = Date.now() + 500;
  }

  // This pane's width, for its partner (resizeColumn). In the Pinned column, a width that
  // changes after the pane has settled (1.5 s from its first measure, past the split's own
  // resize) is the owner's: kept for the next time the column opens (keptPinWidth).
  shareWidth() {
    const me = this.me();
    if (!me || this.paneW == null) return;
    const map = shared(WIDTH_KEY) ?? {};
    if (Math.abs((map[me.pane] ?? -9) - this.paneW) > 1) setShared(WIDTH_KEY, { ...map, [me.pane]: Math.round(this.paneW) });
    // The Pinned column's and the Trajectory pane's width, each kept in its own key.
    // A bottom Trajectory's width is the row's, not one the owner set: it keeps none.
    const wKey = this.pinnedPane ? PIN_W_KEY : this.trajPane && this.trajDock !== "bottom" ? TRAJ_W_KEY : null;
    if (!wKey) return;
    const now = Date.now();
    this.firstSizeAt ??= now;
    // The column closed beside the Trajectory: with the row on weights the Trajectory takes its
    // weight for a moment, then the close's weights and the divider's room move it again. Those
    // widths are the close's, not the owner's. colId: the column last seen beside it (trajFrame).
    if (this.trajPane) {
      const col = this.pinnedPaneOpen();
      if (col) this.colId = col.pane;
      else if (this.colId && !panes().some((p) => p.pane === this.colId)) { this.colId = null; this.holdTrajWidth(3000); }
    }
    const kept = shared(wKey) ?? {};
    if (now - this.firstSizeAt < 1500 || now < (kept.hold ?? 0)) return;
    const px = Math.round(this.paneW) + PANE_FRAME;
    if (kept.px !== px) setShared(wKey, { px });
  }
  keptPinWidth() {
    const px = shared(PIN_W_KEY)?.px;
    return Number.isFinite(px) && px > 0 ? px : null;
  }
  keptTrajWidth() {
    const px = shared(TRAJ_W_KEY)?.px;
    return Number.isFinite(px) && px > 0 ? px : null;
  }

  // - and =: a pane 40 px narrower or wider against the pane on its left, the other way, so
  // the terminal stays put (ui.js columnResize says why a drag on a px divider cannot do
  // this). In the Chat, its right neighbour steps: the Trajectory when it is open, else the
  // Pinned column. In the Trajectory, the Trajectory against the Chat; in the column, the
  // column against the Trajectory when that is open (down to TRAJ_MIN), else the Chat. At the
  // Trajectory's limit it says nothing (no notice on a key in the Trajectory).
  resizeColumn(d, cx) {
    const trajOpen = this.trajPane ? this.me() : this.trajRightOpen();
    let col;
    let main;
    let traj = false;
    let mainMin;
    if (this.trajPane) { col = this.me(); main = this.mainPane(); traj = true; }
    else if (this.pinnedPane) { col = this.me(); main = trajOpen ?? this.mainPane(); if (trajOpen) mainMin = TRAJ_MIN; }
    else if (trajOpen) { col = trajOpen; main = this.me(); traj = true; }
    else { col = this.pinnedPaneOpen(); main = this.me(); }
    if (!col || !main) return false;
    // One under the other: a px or a weight here would be a height. Nothing, and in the Chat or
    // the column a notice.
    if (this.stacked()) { if (!this.trajPane) this.say("- and = set widths of panes side by side: these are one under the other", "info", cx); return true; }
    const w = shared(WIDTH_KEY) ?? {};
    // Herdr's px size for a pane is its measured width plus the pane's 1 px frame each side.
    const next = columnResize(w[col.pane] + PANE_FRAME, w[main.pane] + PANE_FRAME, d, traj ? TRAJ_MAX : 640, mainMin);
    // At the Trajectory's limit, or a key that would take it further under its floor: nothing,
    // and no notice.
    if (!next && (traj || mainMin === TRAJ_MIN)) return true;
    if (!next) { this.say(d > 0 ? "The Pinned column is as wide as it goes" : "The Pinned column is as narrow as it goes", "info", cx); return true; }
    // The pair, or the row with the Trajectory open, on weights: weight moves from one to the
    // other with their sum held, so the terminals keep theirs (k, the px a unit of weight
    // gets, is the same for all). The Chat's pane follows it as a divider (rowTrack).
    const row = trajOpen ? this.rowNow() : null;
    const onRow = row?.k > 0 && Object.values(row.ids ?? {}).includes(col.pane) && Object.values(row.ids ?? {}).includes(main.pane);
    const pair = trajOpen ? null : shared(PAIR_KEY)?.[this.terminal];
    if (onRow) {
      run("layout.resize", { id: col.pane, weight: Number((next.column / row.k).toPrecision(5)) });
      run("layout.resize", { id: main.pane, weight: Number((next.main / row.k).toPrecision(5)) });
      // Where every pane of the row should land, from the last key's still to come if there is
      // one: the Chat checks it (rowCheck).
      const base = row.want?.n ?? row.n;
      this.rowSave({ ...row, want: { n: { ...base, [col.pane]: next.column, [main.pane]: next.main }, at: Date.now() } }, cx);
    } else if (pair?.k > 0) {
      run("layout.resize", { id: col.pane, weight: Number((next.column / pair.k).toPrecision(5)) });
      run("layout.resize", { id: main.pane, weight: Number((next.main / pair.k).toPrecision(5)) });
    } else {
      // Both at px, as before the pair is made (pairPoll makes it once they are still). A
      // probe's kept px no longer holds.
      run("layout.resize", { id: col.pane, px: next.column });
      run("layout.resize", { id: main.pane, px: next.main });
      if (pair?.probe) { const rest = { ...pair }; delete rest.probe; setShared(PAIR_KEY, { ...(shared(PAIR_KEY) ?? {}), [this.terminal]: rest }); }
    }
    setShared(WIDTH_KEY, { ...w, [col.pane]: next.column - PANE_FRAME, [main.pane]: next.main - PANE_FRAME });
    setShared(traj ? TRAJ_W_KEY : PIN_W_KEY, { px: next.column });
    return true;
  }

  // The column's opening width with the terminals' keep (ui.js pinFit), when the row's room
  // can be known: this pane on a weight it set (weightNow) and the terminals' weights S known,
  // from its weight line or from the last pair. Then its width n at weight w says the room R
  // the weights share, n (w + S) / w, and the terminals have that less this pane. Else the
  // width as asked. { chat (this pane's px, or null to keep it), col, R, S }, or null with no
  // column.
  pinKeep(me, px) {
    if (!me || !px) return null;
    const S = this.weighLine ? this.weighLine.b / this.weighLine.a : shared(PAIR_KEY)?.[this.terminal]?.S;
    const w = this.weightNow;
    if (!(S > 0) || !(w > 0) || this.paneW == null) return { chat: null, col: px };
    const m = Math.round(this.paneW) + PANE_FRAME;
    const under = this.trajBottomId();
    const others = panes().filter((p) => p.tab === me.tab && p.pane !== me.pane && p.pane !== under).length;
    const R = Math.round((m * (w + S)) / w);
    const f = pinFit(m, px, R - m, TERM_KEEP * others);
    return f ? { chat: f.chat === m ? null : f.chat, col: f.col, R, S } : null;
  }
  // Whether the pair and the row may go on weights on this Herdr (ui.js weightHerdr), read
  // when the pane starts and again whenever the version read differs from the last. A version
  // older than the first checked one, on the known-bad list or not readable keeps them at px, with one line in the debug log for each version
  // seen; a pair or a row already on weights, or a probe or landing under way, goes back to
  // px where it is.
  weightsGate(cx) {
    let v = null;
    try { v = updates().app.version; } catch { v = null; }
    if (typeof v !== "string") v = null;
    if (this.weightsOk != null && v === this.herdrSeen) return;
    this.herdrSeen = v;
    this.weightsOk = weightHerdr(v);
    if (this.weightsOk) return;
    console.log(`agent-threads: Herdr ${JSON.stringify(v)} is not one whose drag is checked to keep weight units: the Pinned pair and the row stay at px`);
    if (!this.pinnedPane && !this.trajPane) {
      this.rowCloseDue = null;
      this.rowCloseFix = null;
      this.rowPx(cx, `Herdr ${JSON.stringify(v)} is not one whose drag keeps weight units`);
      return;
    }
    if (!this.pinnedPane) return;
    const main = this.mainPane();
    const w = shared(WIDTH_KEY) ?? {};
    const was = shared(PAIR_KEY)?.[this.terminal];
    const g = this.pairing;
    this.pairing = null;
    if (!(was?.k > 0) && !g) return;
    if (g && !(was?.k > 0)) { const me = this.me(); if (me) run("layout.resize", { id: me.pane, px: was?.probe > 0 ? was.probe : g.p }); }
    else this.pairPx(0);
    if (main && Number.isFinite(w[main.pane])) run("layout.resize", { id: main.pane, px: Math.round(w[main.pane]) + PANE_FRAME });
    if (was?.probe) this.pairPatch((r) => { const rest = { ...r }; delete rest.probe; return rest; }, cx);
  }
  // The pair back to px, as the Trajectory's split and the px resizes (w, - and = with no
  // pair) need: the column at its width (when send), and no new pair for hold ms. The Chat's
  // px is the caller's.
  pairPx(hold, send = true) {
    const col = this.pinnedPane ? this.me() : this.pinnedPaneOpen();
    if (!col) return;
    const w = shared(WIDTH_KEY) ?? {};
    const map = shared(PAIR_KEY) ?? {};
    const was = map[this.terminal];
    // On weights, the column at its width; on a probe's trial weight (or left there by a
    // dropped probe), at the px it had before the probe.
    const px = was?.k > 0 && Number.isFinite(w[col.pane]) ? Math.round(w[col.pane]) + PANE_FRAME : was?.probe > 0 ? was.probe : null;
    if (send && px) run("layout.resize", { id: col.pane, px });
    // The row's weight room as the pair last had it (the terminals' kS and the two widths), so
    // the pair made again after the hold starts from the terminals' width (pairBegin).
    const R = was?.k > 0 ? Math.round(was.k * (was.S ?? 0) + was.m + was.p) : was?.R ?? null;
    setShared(PAIR_KEY, { ...map, [this.terminal]: { S: was?.S ?? null, R, hold: Date.now() + hold } });
  }
  // In the column's pane: the pair onto weights once the split has settled and both widths
  // are still, and its weights kept up to date after that. Not while the Trajectory is open
  // (its fit works in px), zoomed, or held (pairPx).
  pairPoll(cx) {
    if (!this.pinnedPane || !this.weightsOk) return;
    const me = this.me();
    const main = this.mainPane();
    const w = shared(WIDTH_KEY) ?? {};
    if (!me || !main || this.paneW == null || !Number.isFinite(w[main.pane])) { this.pairing = null; return; }
    const now = Date.now();
    const m = Math.round(w[main.pane]) + PANE_FRAME;
    const p = Math.round(this.paneW) + PANE_FRAME;
    if (this.pairSeen?.m !== m) this.pairSeen = { m, at: now };
    const ent = shared(PAIR_KEY)?.[this.terminal] ?? null;
    // The Trajectory closing gives the Chat its width back (trajGiveBack): 1.5 s for that.
    if (this.trajRightOpen()) this.pairTrajAt = now;
    // The Trajectory open, or closed less than 1.5 s ago (pairTrajAt is set while it is open).
    const blocked = Boolean(me.zoomed || main.zoomed) || now < (ent?.hold ?? 0) || now - (this.pairTrajAt ?? -1e9) < 1500;
    if (this.pairing) { this.pairProbe(m, p, blocked, cx); return; }
    const still = now - (this.sizeAt ?? 0) >= PAIR_STILL_MS && now - this.pairSeen.at >= PAIR_STILL_MS;
    if (blocked || !still) return;
    if (this.pairGive) {
      // The Chat where it is now: a width given it while the give-up waited is kept.
      if (ent?.probe > 0) { this.pairGiveUp(this.pairGive.g, m, cx); return; }
      this.pairGive = null;
    }
    if (ent?.k > 0) { this.pairTrack(ent, m, p, cx); return; }
    if (now - (this.firstSizeAt ?? now) < 1500 || (this.pairTries ?? 0) >= 3) return;
    if (this.mayPx()) this.pairBegin(me, main, m, p, ent, cx);
  }
  // The Chat at px m (where it is), and the column to a weight that lands it at its width p:
  // then the column and the other weight panes get the same px a unit of weight, p / w, and
  // the Chat's weight is m w / p. A mod cannot read a pane's size, so the other panes are
  // never resized; one at px keeps its px. The first weight comes from the row as the Chat
  // knew it when it opened the column (pinKeep: the weight room R and the others' weights S,
  // so the others have R - m - p), else from the last pair's S with the others about as wide
  // as the Chat; then toward p from the measures (ui.js weightLine). The Chat does not move.
  pairBegin(me, main, m, p, ent, cx) {
    const under = this.trajBottomId();
    const others = panes().filter((x) => x.tab === me.tab && x.pane !== me.pane && x.pane !== main.pane && x.pane !== under);
    this.pairTries = (this.pairTries ?? 0) + 1;
    // The column's px is kept in the record while it is on a trial weight, so the Trajectory
    // opening mid-probe puts it back at px from the Chat's pane (pairPx). After a dropped
    // probe the column's width follows its trial weight, so the px from before the first is
    // the one kept.
    this.pairPatch((rec) => ({ ...rec, probe: rec.probe > 0 ? rec.probe : p }), cx);
    // No terminal beside them: the two share the row in the ratio of their widths, one ask
    // each.
    if (!others.length) {
      this.pairing = { m, p, S: 0, tried: [], final: { wc: m, wp: p }, asked: Date.now() };
      run("layout.resize", { id: main.pane, weight: m });
      run("layout.resize", { id: me.pane, weight: p });
      return;
    }
    run("layout.resize", { id: main.pane, px: m });
    // The probe's widths are not the owner's (shareWidth). After the drawing pass, as the
    // record's writes (poll runs in render).
    const hold = Date.now() + 4000;
    const put = () => setShared(PIN_W_KEY, { ...(shared(PIN_W_KEY) ?? {}), hold });
    if (cx?.timer) this.after(cx, 0, put);
    else put();
    const S = ent?.S > 0 ? ent.S : 0.5;
    const d = ent?.R > 0 ? ent.R - m - p : 0;
    this.pairing = { m, p, S: ent?.S > 0 ? ent.S : null, tried: [], w: Number(((S * p) / (d > 0 ? d : m)).toPrecision(5)), asked: Date.now(), at: this.paneW };
    run("layout.resize", { id: me.pane, weight: this.pairing.w });
  }
  pairProbe(m, p, blocked, cx) {
    const g = this.pairing;
    const me = this.me();
    const main = this.mainPane();
    const now = Date.now();
    // The Chat moved or the Trajectory opened: the probe ends, and the column stays on its
    // trial weight; the next probe, once the row is still, starts from there. (No answer is a
    // measure after 400 ms, below, and the third ends the probe.)
    if (blocked || Math.abs(m - g.m) > 2) {
      this.pairing = null;
      if ((this.pairTries ?? 0) >= 3) this.pairGiveUp(g, m, cx);
      return;
    }
    if (g.final) {
      if (now - (this.sizeAt ?? 0) < PAIR_STILL_MS && now - g.asked < 1500) return;
      this.pairing = null;
      // Both landed: the pair is on weights. Else a fresh try once still (three at most).
      if (Math.abs(p - g.p) <= 2) {
        this.pairTries = 0;
        this.pairSave({ k: g.m / g.final.wc, m, p, S: g.S }, cx);
      } else if ((this.pairTries ?? 0) >= 3) this.pairGiveUp(g, m, cx);
      return;
    }
    if (Math.abs(this.paneW - g.at) <= 1 && now - g.asked < 400) return;
    const n = Math.round(this.paneW) + PANE_FRAME;
    g.tried.push([g.w, n]);
    const [a, b] = g.tried.slice(-2);
    const line = g.tried.length > 1 ? weightLine(a, b) : null;
    if (line) g.S = line.b / line.a;
    // Landed within 2 px of its width: the Chat's weight at the same px a unit. (On the rig a
    // column stayed 2 px short at two weights 0.4% apart, so 1 px never landed.) With no other
    // pane on a weight the column takes the rest of the row at any weight, the width it has,
    // so the first measure lands (and S stays unknown).
    if (Math.abs(n - g.p) <= 2) {
      g.final = { wc: Number(((g.w * g.m) / n).toPrecision(5)), wp: g.w };
      g.asked = now;
      run("layout.resize", { id: main.pane, weight: g.final.wc });
      return;
    }
    const w = g.tried.length > 2 ? null : line ? weightFor(line, g.p) : weightNear(null, g.tried[0], g.p);
    // Three weights unanswered: the column back at its kept px, the kept px cleared (pairGiveUp),
    // so no record is left with a px the column no longer has.
    if (!w) { this.pairing = null; this.pairGiveUp(g, m, cx); return; }
    g.w = w;
    g.at = this.paneW;
    g.asked = now;
    run("layout.resize", { id: me.pane, weight: w });
  }
  // The third probe ended without a pair: the column back at its px, and the Chat at px where
  // it is when it was given a weight, so no half-made pair is left on a trial weight. No more
  // tries until the column opens again (pairTries is this pane's): a row that keeps moving
  // under the probe is not probed every half second.
  pairGiveUp(g, m, cx) {
    // Not side by side: later, with the probe's px still kept (pairPoll).
    if (!this.mayPx()) { this.pairGive = { g, m }; return; }
    const me = this.me();
    const main = this.mainPane();
    const rec = shared(PAIR_KEY)?.[this.terminal];
    if (me) run("layout.resize", { id: me.pane, px: rec?.probe > 0 ? rec.probe : g.p });
    if (g.final && main) run("layout.resize", { id: main.pane, px: m });
    this.pairPatch((r) => { const rest = { ...r }; delete rest.probe; return rest; }, cx);
  }
  // ---- the row on weights while the Trajectory is open (TRD-75, part 4) -------------------
  // In the Chat's pane. The row is the terminals, the Chat, the Trajectory and the Pinned
  // column, in that order, whichever opened first (the column splits off the Trajectory). Each
  // opening fits its pane at px as before; once it holds its width and the row is still, the
  // new pane goes onto a weight found from measures (rowLandStep), the others held at px, and
  // then the held panes onto weights at the same px a unit, k, in one tick (exact: a pane that
  // turns from px to weight px / k leaves every width as it was). From then on each divider
  // and the outer edge are drags between weight panes, which Herdr makes with their sum held.
  // ROW_KEY keeps { k, S, ids, n }: px a unit, the terminals' weights, the panes, and their
  // widths when last still (a pane's weight is its width over k).
  rowPanes() {
    if (this.pinnedPane || this.trajPane) return null;
    const me = this.me();
    const traj = this.trajRightOpen();
    if (!me || !traj) return null;
    const pin = this.pinnedPaneOpen();
    return { me, traj, pin, ids: { chat: me.pane, traj: traj.pane, ...(pin ? { pin: pin.pane } : {}) } };
  }
  // Each pane's Herdr px: the Chat's own width, the others' as they share it. null while one
  // has not measured.
  rowWidths(ids) {
    const w = shared(WIDTH_KEY) ?? {};
    const me = this.me()?.pane;
    const out = {};
    for (const id of Object.values(ids)) {
      const x = id === me ? this.paneW : w[id];
      if (!Number.isFinite(x)) return null;
      out[id] = Math.round(x) + PANE_FRAME;
    }
    return out;
  }
  // The terminals' weights as last known, for a first guess: the row's, the pair's, this
  // pane's own line, else about one terminal at Herdr's 0.5.
  rowGuessS() {
    const S = this.rowNow()?.S ?? shared(PAIR_KEY)?.[this.terminal]?.S ?? (this.weighLine ? this.weighLine.b / this.weighLine.a : null);
    return S > 0 ? S : 0.5;
  }
  // Another Threads pane in the tab: its own px resizes would read as drags here. The row stays
  // at px for as long as it is there.
  rowCrowded(rp) {
    const mine = new Set(Object.values(rp.ids));
    return panes().some((p) => p.tab === rp.me.tab && p.mod === MOD && !mine.has(p.pane));
  }
  // ---- px, and the panes the poll may send it to
  // Herdr takes a px size along the split a pane sits in: in a column it is a height, and two of
  // them run past the window's edge. A mod cannot read the tree, so the poll asks first (mayPx)
  // and sends none while the panes' own sizes show one under the other, or do not show a row
  // (moved, off); what was to be sent is kept as it was, so a later poll asks again. Keys and
  // splits ask too (stacked). A weight has no axis either, and waits on the same answer.
  // The Chat and the Trajectory, or with no Trajectory the Chat and the column, each with its
  // own last size: null when it is not known (not laid out, zoomed, in another tab, or measured
  // at a width the pane no longer has).
  rowLook() {
    const chat = this.pinnedPane || this.trajPane ? this.mainPane() : this.me();
    const other = this.trajRightOpen() ?? this.pinnedPaneOpen();
    if (!chat || !other) return null;
    const me = this.me()?.pane;
    const look = (p) => {
      let e = p.pane === me ? this.mem : null;
      if (!e) for (const x of windowState().panes) if (x.pane === p.pane && (!e || (x.born ?? 0) > (e.born ?? 0))) e = x;
      const at = p.pane === me ? this.paneW : shared(WIDTH_KEY)?.[p.pane];
      const { w, h } = e?.size ?? {};
      if (!Number.isFinite(h) || p.zoomed || p.tab !== chat.tab || !(Math.abs(Math.round(w) - Math.round(at)) <= 1)) return null;
      return { w: Math.round(w) + PANE_FRAME, h: Math.round(h) };
    };
    const z = [chat, other].map(look);
    const ids = [chat.pane, other.pane];
    const v = shared(ROW_AT_KEY)?.[this.terminal];
    const rec = Array.isArray(v?.ids) && v.n && typeof v.n === "object" && Number.isFinite(v.h) && v.h > 0 ? v : null;
    const all = z.every(Boolean);
    const high = all ? Math.max(z[0].h, z[1].h) : null;
    // The column beside the Trajectory, the row's third pane: at another height it has a pane
    // over or under it, and a px would be its height (off). Read from the sizes each time, and
    // not kept: the Chat and the Trajectory are still a row, and their own split still fits.
    const pin = other.pane === this.pinnedPaneOpen()?.pane ? null : this.pinnedPaneOpen();
    const third = pin ? look(pin) : null;
    const apart = all && Math.abs(z[0].h - z[1].h) > APART_SLOP;
    const off = all && !apart && Boolean(third) && Math.abs(third.h - high) > APART_SLOP;
    const alike = all && Math.abs(z[0].w - z[1].w) <= APART_ALIKE;
    const mine = Boolean(rec) && ids.every((id) => rec.ids.includes(id));
    const kept = all && mine && ids.every((id, i) => Math.abs(z[i].w - rec.n[id]) <= 1);
    const even = alike && !kept && Boolean(rec) && [2, 3].some((n) => z.every((x) => x.h <= rec.h / n && x.h >= rec.h / n - APART_BAND));
    // At the height the row was last seen at. A window resized changes a row's height, and
    // then its widths stay (px) or go by one factor (weights). Any other widths at another
    // height are what a pane moved leaves as well (the Chat beside the terminal with the
    // Trajectory under both: one height, and no row): not known, so nothing is sent.
    const level = all && Boolean(rec) && Math.abs(high - rec.h) <= APART_SLOP;
    const was = mine ? ids.map((id) => rec.n[id]) : [];
    const scaled = all && was.every((x) => x > 0) && rowEvent(was, z.map((x) => x.w)).kind === "scale";
    const moved = all && !apart && mine && rec.apart !== true && !level && !kept && !scaled;
    return { ids, z, rec, all, apart, alike, mine, kept, even, level, scaled, moved, off, stacked: apart || even || moved };
  }
  mayPx(pair = false) {
    const l = this.rowLook();
    return !l || !(l.stacked || (l.off && !pair) || (l.mine && l.rec.apart === true));
  }
  // For w, - and =, y and v: the Chat and its neighbour one under the other, as the poll asks
  // (mayPx). Then a key sends nothing and says why, and a split sends no px: the new pane takes
  // half the pane it splits off, Herdr's own, and the row is not landed on weights.
  stacked() {
    return !this.mayPx();
  }
  // A side pane closed from where it was not beside the Chat: kept as apart with its pane now
  // gone (rowLearn), the column last seen off the row, or the panes left not side by side. The widths and weights its close would
  // send are a row's, and this was none: the records go (rowForget), and nothing is sent.
  leftApart(cx) {
    const me = this.me()?.pane;
    const rec = shared(ROW_AT_KEY)?.[this.terminal];
    const gone = (id) => Boolean(id) && !panes().some((p) => p.pane === id);
    const was = Boolean(me) && rec?.apart === true && Array.isArray(rec.ids) && rec.ids[0] === me && gone(rec.ids[1]);
    // The column, the row's third pane, closed from over or under another pane (rowLearn).
    const off = gone(this.pinOff);
    if (off) this.pinOff = null;
    if (!was && !off && this.mayPx()) return false;
    this.rowCloseDue = null;
    this.rowCloseFix = null;
    this.rowForget(cx);
    return true;
  }
  // The row's record and any landing dropped with no px: only the terminals' S is kept, for the
  // next landing's first weight.
  rowForget(cx) {
    const ent = this.rowNow();
    this.rowLand = null;
    this.rowPlan = null;
    if (ent?.k > 0) this.rowSave({ S: ent.S ?? null }, cx);
  }
  // At the Chat's poll, and there only: what rowAt keeps, once the sizes have been the same for
  // a while. Seen one under the other, or moved (rowLook), for two still times: apart, so a
  // window resized after that does not read as a row. Off again, for as long, by widths that
  // differ at heights that agree at the row's own, the height kept from when it was last a row:
  // heights that only agree are also what the Chat beside the terminal and the Trajectory under
  // both have, and a px there is the Trajectory's height. A row put back in a window whose
  // height changed meanwhile stays apart until a side pane is opened again: Herdr tells a mod
  // no pane's place, and sending nothing is the safe side of that.
  rowLearn(cx) {
    const l = this.rowLook();
    // The column seen at another height than the row (off), for its close (leftApart): the
    // row's record was not followed while it was there. Off again once it is seen beside the
    // others: the Trajectory, or with that closed the Chat (the pair, not apart).
    const pin = this.pinnedPaneOpen()?.pane;
    if (pin && l?.all) {
      if (this.trajRightOpen()) this.pinOff = l.off ? pin : null;
      else if (!l.stacked && !(l.mine && l.rec.apart === true)) this.pinOff = null;
    }
    if (!l?.all) { this.apartSeen = null; return; }
    const sig = JSON.stringify(l.z);
    const now = Date.now();
    if (this.apartSeen?.sig !== sig) this.apartSeen = { sig, at: now };
    const still = now - this.apartSeen.at;
    if (still < PAIR_STILL_MS || this.rowCrowded({ me: this.me(), ids: [...l.ids, this.pinnedPaneOpen()?.pane] })) return;
    const { ids, z, rec } = l;
    const held = l.mine && rec.apart === true;
    if ((l.stacked || held) && still < 2 * PAIR_STILL_MS) return;
    let v;
    if (l.stacked) v = rec && !held ? { ids, n: {}, h: rec.h, apart: true } : null;
    else if (held ? !l.alike && l.level : !l.alike || l.kept || l.scaled || !l.mine) v = { ids, n: { [ids[0]]: z[0].w, [ids[1]]: z[1].w }, h: Math.max(z[0].h, z[1].h) };
    if (!v || (rec && JSON.stringify([v.ids, v.n, v.h, v.apart]) === JSON.stringify([rec.ids, rec.n, rec.h, rec.apart]))) return;
    const put = () => {
      const open = new Set(panes().map((p) => p.pane));
      const map = Object.fromEntries(Object.entries(shared(ROW_AT_KEY) ?? {}).filter(([, e]) => Array.isArray(e?.ids) && e.ids.some((id) => open.has(id))));
      setShared(ROW_AT_KEY, { ...map, [this.terminal]: v });
    };
    if (cx?.timer) this.after(cx, 0, put); else put();
  }
  rowNow() {
    return this.rowPending !== undefined ? this.rowPending : shared(ROW_KEY)?.[this.terminal] ?? null;
  }
  // Kept here at once, written after the drawing pass (poll runs in render).
  rowSave(v, cx) {
    this.rowPending = v;
    const put = () => {
      const map = { ...(shared(ROW_KEY) ?? {}) };
      if (v) map[this.terminal] = v;
      else delete map[this.terminal];
      setShared(ROW_KEY, map);
      this.rowPending = undefined;
    };
    if (cx?.timer) this.after(cx, 0, put);
    else put();
  }
  // A pane of a landing closed: the landing given up (rowQuit), the new pane and any held pane
  // back at px. The one place a close ends a landing: it runs before the closes are handled
  // (trajGiveBack, autoPinned), so the widths they send are the last each pane gets.
  rowLandGone(cx) {
    const g = this.rowLand;
    if (g && !this.pinnedPane && !this.trajPane && Object.values(g.ids).some((id) => !panes().some((p) => p.pane === id))) this.rowQuit(cx, "a pane closed during its landing");
  }
  // The Chat's width moved by a drag or a key (ev null): the widths it would go back to when a
  // side pane closes (trajChatBack, pinChatBack) are the owner's choice no more, and dropped.
  // The window (a scale) scales them.
  chatMoved(ev, d) {
    if (ev?.kind === "scale") {
      for (const b of [this.trajChatBack, this.pinChatBack]) if (b) b.px = Math.round(b.px * ev.f);
      if (this.chatHome) this.chatHome = Math.round(this.chatHome * ev.f);
      return;
    }
    if (Math.abs(d) > 2) { this.trajChatBack = null; this.pinChatBack = null; this.chatHome = null; }
  }
  // The Chat's width as a side pane opens, for the width it goes back to: the last width a close
  // sent it back to when it is within 3 px of that (the weigh loop and the fix stop within 2 px,
  // and each cycle would otherwise add its miss to the next), else its width now.
  chatAt(px) {
    return this.chatHome && Math.abs(px - this.chatHome) <= 3 ? this.chatHome : px;
  }
  // Each fall back to px, with its reason, for the debug report (rowFalls). The column's
  // opening, and the Trajectory's opening during a close, go to px on purpose and land on
  // weights again: no reason, not counted.
  rowFell(why) {
    if (!why) return;
    this.rowFallN = (this.rowFallN ?? 0) + 1;
    this.rowFalls = [...(this.rowFalls ?? []).slice(-19), { at: Date.now(), why }];
  }
  rowPoll(cx) {
    if (this.pinnedPane || this.trajPane || !this.terminal || !this.weightsOk) return;
    this.rowLearn(cx);
    this.rowCloseStep(cx);
    // A fix the panes put one under the other is given up once they are side by side again:
    // its widths were for the row it was made in (rowTrack then follows the row as it is).
    if (this.rowCloseFix) { if (this.mayPx()) this.rowFixStep(cx); else this.rowCloseFix.paused = true; }
    // A record its Chat's pane left when it closed: none of it holds (the pane open now has
    // its own row to make).
    const kept = this.rowNow();
    if (kept?.k > 0 && !panes().some((p) => p.pane === kept.ids?.chat)) this.rowSave({ S: kept.S }, cx);
    const rp = this.rowPanes();
    if (!rp) { this.rowPlan = null; return; }
    this.rowTick(cx);
    if (rp.me.zoomed || rp.traj.zoomed || rp.pin?.zoomed || this.splitAsk || this.rowCloseDue || this.rowCloseFix) return;
    const ent = this.rowNow();
    // The other may take this pane for its own (me() by the terminal's map) and measure its own
    // width as the Chat's: the record's widths, not a measure.
    if (this.rowCrowded(rp)) { if ((ent?.k > 0 || this.rowLand) && this.mayPx()) this.rowPx(cx, "a second Threads pane", true); this.rowPlan = null; return; }
    const n = this.rowWidths(rp.ids);
    if (!n) return;
    const now = Date.now();
    const sig = Object.values(rp.ids).map((id) => n[id]).join(",");
    if (this.rowSeen?.sig !== sig) this.rowSeen = { sig, at: now };
    const still = now - this.rowSeen.at >= PAIR_STILL_MS;
    if (this.rowLand) { this.rowLandStep(n, rp, cx); return; }
    if (ent?.k > 0) {
      if (!still) { this.rowWake(PAIR_STILL_MS - (now - this.rowSeen.at), cx); return; }
      const from = ent.want ? this.rowCheck(ent, n, rp, cx) : ent;
      if (from) this.rowTrack(from, n, rp, cx);
      return;
    }
    const plan = this.rowPlan;
    if (!plan) return;
    if (now - plan.at > 10000 || !n[plan.probe]) { this.rowPlan = null; return; }
    const placed = Math.abs(n[plan.probe] - plan.t) <= 2 && Object.entries(plan.held).every(([id, px]) => Math.abs((n[id] ?? -99) - px) <= 2);
    if (placed && still && this.mayPx()) this.rowBegin(plan, n, rp, cx);
  }
  // The Chat may not draw when only the panes past it move: a measure once the row is still,
  // so the record follows before the next drag rather than on the 1 s poll.
  rowWake(ms, cx) {
    if (this.rowWoken || !cx?.timer) return;
    this.rowWoken = true;
    this.after(cx, Math.max(0, ms) + 10, (cx) => { this.rowWoken = false; this.rowPoll(cx); });
  }
  // Measures 50 ms apart while a landing, a plan or a close is under way.
  rowTick(cx) {
    if (this.rowTimer || !cx?.timer || !(this.rowLand || this.rowPlan || this.rowCloseDue || (this.rowCloseFix && this.mayPx()))) return;
    this.rowTimer = true;
    this.after(cx, 50, (cx) => { this.rowTimer = false; this.rowPoll(cx); });
  }
  // The new pane's first weight: the line through the room the weights share (Rr) and the
  // terminals' weights (S) puts it at t with S t / (Rr - t). The Trajectory's room probe
  // measured Rr at ROOM_WEIGHT; the column's opening knew it from the row (rowPinFit).
  rowBegin(plan, n, rp, cx) {
    this.rowPlan = null;
    const S = plan.S > 0 ? plan.S : this.rowGuessS();
    const Rr = plan.Rr ?? (plan.seed ? plan.seed[1] * (1 + S / ROOM_WEIGHT) : null);
    if (!(Rr > plan.t)) return;
    const w = Number(((S * plan.t) / (Rr - plan.t)).toPrecision(5));
    this.rowLand = { probe: plan.probe, t: plan.t, seed: plan.seed ?? null, S, held: plan.held, ids: rp.ids, tried: [], w, asked: Date.now(), at: n[plan.probe] };
    // The probe's widths are not the owner's (shareWidth). After the drawing pass, or at once
    // with no timer (tests), as rowSave.
    const hold = () => {
      if (plan.probe === rp.ids.traj) this.holdTrajWidth(4000);
      else setShared(PIN_W_KEY, { ...(shared(PIN_W_KEY) ?? {}), hold: Date.now() + 4000 });
    };
    if (cx?.timer) this.after(cx, 0, hold);
    else hold();
    run("layout.resize", { id: plan.probe, weight: w });
  }
  // Each new width (or 400 ms with none) is a measure. The second weight comes from the line
  // through the room probe's point and the first (the Trajectory), or from the first with the
  // row's S (the column); the third from the last two. Within 2 px it has landed: the held
  // panes go onto px / k, and once the row is still again it is saved. Three misses, a held
  // pane moving, or the panes changing: back to px.
  rowLandStep(n, rp, cx) {
    const g = this.rowLand;
    const now = Date.now();
    const same = Object.keys(g.ids).length === Object.keys(rp.ids).length && Object.entries(g.ids).every(([r, id]) => rp.ids[r] === id);
    // A weight has no axis either: none to a pane seen over or under another.
    if (same && !this.mayPx()) { this.rowQuit(cx, "the panes are not side by side during a landing"); return; }
    if (!same || Object.entries(g.held).some(([id, px]) => Math.abs((n[id] ?? -99) - px) > 2)) { this.rowQuit(cx, same ? "a held pane moved during a landing" : "the panes changed during a landing"); return; }
    const m = n[g.probe];
    if (g.final) {
      if (now - this.rowSeen.at < PAIR_STILL_MS && now - g.final.at < 1500) return;
      if (Math.abs(m - g.t) > 2) { this.rowQuit(cx, "the landing moved after its last weight"); return; }
      this.rowLand = null;
      const ids = g.ids;
      this.weightNow = null;
      this.rowSave({ k: g.final.k, S: g.S, ids, n: Object.fromEntries(Object.values(ids).map((id) => [id, n[id]])) }, cx);
      return;
    }
    if (Math.abs(m - g.at) <= 1 && now - g.asked < 400) return;
    g.tried.push([g.w, m]);
    if (Math.abs(m - g.t) <= 2) {
      const k = m / g.w;
      for (const [id, px] of Object.entries(g.held)) run("layout.resize", { id, weight: Number((px / k).toPrecision(5)) });
      g.final = { k, at: now };
      return;
    }
    if (g.tried.length >= 3) { this.rowQuit(cx, "three misses landing"); return; }
    const line = g.seed && g.tried.length === 1 ? rowSolve(g.seed, g.tried[0])?.line : g.tried.length > 1 ? weightLine(...g.tried.slice(-2)) : null;
    if (line) g.S = line.b / line.a;
    const next = line ? weightFor(line, g.t) : weightNear({ a: 1, b: g.S }, g.tried[0], g.t);
    if (!next) { this.rowQuit(cx, "no weight lands the pane"); return; }
    g.w = next;
    g.at = m;
    g.asked = now;
    run("layout.resize", { id: g.probe, weight: next });
  }
  // The landing given up: the new pane back at its px, and any held pane given a weight back
  // at its px. The row stays at px for this opening. Not side by side: no px.
  rowQuit(cx, why) {
    const g = this.rowLand;
    this.rowLand = null;
    if (!g) return;
    this.rowFell(why);
    const may = this.mayPx();
    if (may && panes().some((p) => p.pane === g.probe)) run("layout.resize", { id: g.probe, px: g.t });
    if (may && g.final) for (const [id, px] of Object.entries(g.held)) if (panes().some((p) => p.pane === id)) run("layout.resize", { id, px });
    this.rowSave({ S: g.S }, cx);
  }
  // The row on weights and still: what moved since (ui.js rowEvent). Drags keep k, and the
  // terminals' S gives up what the row's panes took; the window scales k. What the measures
  // cannot prove (mixed), the panes changing, or the terminals left with nothing: back to px
  // where the panes are, which is exact, and no weight is worked out from this record again.
  rowTrack(ent, n, rp, cx) {
    const order = ["chat", "traj", "pin"].map((r) => rp.ids[r]).filter(Boolean);
    const same = order.length === Object.keys(ent.ids).length && order.every((id) => Object.values(ent.ids).includes(id));
    if (!same) { if (this.mayPx()) this.rowPx(cx, "the row's panes changed"); return; }
    const { want, ...rec } = ent;
    const was = order.map((id) => rec.n[id]);
    const now = order.map((id) => n[id]);
    const ev = rowEvent(was, now);
    if (ev.kind === "same") { if (want) this.rowSave(rec, cx); return; }
    if (ev.kind === "stale" || ev.kind === "mixed") { if (this.mayPx()) this.rowPx(cx, `a change the record cannot follow (${ev.kind})`); return; }
    let { k, S } = rec;
    if (ev.kind === "drag") S -= ev.d / k;
    else k *= ev.f;
    this.chatMoved(ev, now[0] - was[0]);
    if (!(S > 0)) { if (this.mayPx()) this.rowPx(cx, "the terminals left with no weight"); return; }
    this.rowSave({ ...rec, k, S, n: Object.fromEntries(order.map((id, i) => [id, now[i]])) }, cx);
  }
  // Weights a key worked out from the record (want: where each pane of the row should land),
  // checked once the row is still: every pane within 2 px, or every pane the same factor off
  // (the window resized after the key: tracked from the key's widths). Otherwise the record was
  // wrong (a change under the rounding, ui.js rowEvent) and the row goes to px at those widths,
  // which is exact. The record to track from, or null.
  rowCheck(ent, n, rp, cx) {
    const { want } = ent;
    // A key that moved the Chat: the widths it would go back to are dropped (chatMoved).
    this.chatMoved(null, (want.n[rp.ids.chat] ?? ent.n[rp.ids.chat]) - ent.n[rp.ids.chat]);
    if (Object.entries(want.n).every(([id, px]) => Math.abs((n[id] ?? -99) - px) <= 2)) return ent;
    const order = ["chat", "traj", "pin"].map((r) => rp.ids[r]).filter((id) => id && want.n[id] > 0);
    if (rowEvent(order.map((id) => want.n[id]), order.map((id) => n[id])).kind === "scale") return { ...ent, want: undefined, n: { ...ent.n, ...want.n } };
    if (this.mayPx()) this.rowPxAt(want.n, ent.S, cx, "a key's widths missed by more than 2 px");
    // Not side by side: the key's widths are not asked for later, in another row.
    else { const { want: _, ...rec } = ent; this.rowSave(rec, cx); }
    return null;
  }
  // The row's panes to px at the given widths (those still open), and no record but the
  // terminals' S, which only seeds the next landing's first weight.
  rowPxAt(targets, S, cx, why) {
    this.rowFell(why);
    this.rowLand = null;
    this.rowPlan = null;
    for (const [id, px] of Object.entries(targets)) if (px > 0 && panes().some((p) => p.pane === id)) run("layout.resize", { id, px });
    this.rowSave({ S: S ?? null }, cx);
  }
  // Every pane of the row back to px where it is: for w, a second Threads pane, a change it
  // cannot follow, or the column's opening. The row's S is kept for the next landing.
  rowPx(cx, why, kept = false) {
    const ent = this.rowNow();
    const g = this.rowLand;
    this.rowLand = null;
    this.rowPlan = null;
    if (!(ent?.k > 0) && !g) return;
    this.rowFell(why);
    const ids = Object.values(ent?.ids ?? g.ids);
    const w = shared(WIDTH_KEY) ?? {};
    const me = this.me()?.pane;
    for (const id of ids) {
      if (!panes().some((p) => p.pane === id)) continue;
      const x = id === me ? this.paneW : w[id];
      const px = kept && ent?.n?.[id] > 0 ? ent.n[id] : Number.isFinite(x) ? Math.round(x) + PANE_FRAME : ent?.n?.[id];
      if (px > 0) run("layout.resize", { id, px });
    }
    this.rowSave({ S: ent?.S ?? g?.S ?? null }, cx);
  }
  // A pane of the row closed with the row on weights: Herdr gives its weight to the pane before
  // it. Once that pane measures wider (400 ms at most), the weights that keep each pane left at
  // its target (ui.js closeWeights), and the record that follows: the row's, the pair's (the
  // Chat and the column left), or the Chat's own weight line (the Chat alone).
  rowClose(closed, targets, cx) {
    const ent = this.rowNow();
    const r = ent?.k > 0 ? closeWeights({ k: ent.k, S: ent.S, n: ent.n, closed, targets }) : null;
    if (!r) return false;
    const receiver = closed === ent.ids.pin ? ent.ids.traj : ent.ids.chat;
    this.rowLand = null;
    this.rowPlan = null;
    this.rowCloseDue = { r, ent, closed, targets, receiver, n0: ent.n[receiver], until: Date.now() + ROW_CLOSE_WAIT_MS };
    this.weighAt = null;
    this.rowTick(cx);
    return true;
  }
  // A close's weights still under way. Its targets (the panes it left, the Chat at its width
  // from before the Trajectory when that was the pane closed), or null.
  rowClosing() {
    const c = this.rowCloseDue ?? this.rowCloseFix;
    return c ? { targets: c.targets, S: c.ent?.S ?? c.S ?? null } : null;
  }
  // A second side pane closed before the first close's weights are done (two presses of
  // Herdr's close key do this): those weights are for a pane that is gone. The Chat, alone now,
  // goes to px (px: its width from before the side panes) and onto a weight from there
  // (sizeTo), as before the row was on weights.
  rowCloseBoth(px, cx) {
    const c = this.rowClosing();
    this.rowCloseDue = null;
    this.rowCloseFix = null;
    this.rowLand = null;
    this.rowPlan = null;
    this.trajChatBack = null;
    this.weighAt = null;
    this.rowSave({ S: c?.S ?? null }, cx);
    if (px > 0 && this.me()) this.sizeTo(px);
  }
  // A side pane opening while a close's weights are under way: the panes left go to px at
  // their targets, so the opening starts from px and ends all px or all on weights. The Chat's
  // target, or null. why: the reason when the row stays at px (the column's opening); the
  // Trajectory's lands the row on weights again, so none.
  rowCancelClose(cx, why = null) {
    const c = this.rowClosing();
    if (!c) return null;
    this.rowCloseDue = null;
    this.rowCloseFix = null;
    this.rowPxAt(c.targets, c.S, cx, why);
    return c.targets[this.me()?.pane] ?? null;
  }
  rowCloseStep(cx) {
    const c = this.rowCloseDue;
    if (!c) return;
    const me = this.me();
    const x = c.receiver === me?.pane ? this.paneW : shared(WIDTH_KEY)?.[c.receiver];
    const grew = Number.isFinite(x) && Math.round(x) + PANE_FRAME > c.n0 + 2;
    if (!grew && Date.now() < c.until) { this.rowTick(cx); return; }
    this.rowCloseDue = null;
    const { ent, r, closed, targets } = c;
    if (!grew) { this.rowSave({ S: ent.S }, cx); return; }
    for (const [id, w] of Object.entries(r.w)) if (panes().some((p) => p.pane === id)) run("layout.resize", { id, weight: w });
    const ids = Object.fromEntries(Object.entries(ent.ids).filter(([, id]) => id !== closed));
    this.rowSave({ S: ent.S }, cx);
    if (ids.traj || ids.pin) {
      this.rowCloseFix = { ids, w: r.w, S: ent.S, targets, asked: Date.now(), seen: null };
      this.rowTick(cx);
      return;
    }
    // The Chat alone: on its weight with the terminals, R the room they share (with the closed
    // divider's SPLIT_GAP, which Herdr gives back), and the weigh loop's correction from there.
    // Without the gap every close landed the Chat about 2 px wide, within the loop's 2 px, and
    // the next opening kept that as its width: 2 px more each cycle.
    if (!me) return;
    const t = targets[ids.chat];
    const R = r.k * ent.S + t + SPLIT_GAP;
    this.weighLine = { a: 1 / R, b: ent.S / R };
    this.weighing = { pane: me.pane, n0: t, tried: [], w: Number(((ent.S * t) / (R - t)).toPrecision(5)) };
    this.askWeight();
  }
  // After a close's weights: Herdr gives the room the closed pane's divider took back to the
  // weight panes too, so each pane left lands a few px wide (about 8 on the rig). Once they are
  // still, the room they share measured (each pane is k w px) and the weights that put them at
  // their targets with the terminals taking the rest, in one ask; then the record: the row's
  // (the Chat and the Trajectory left) or the pair's (the Chat and the column), which tracks
  // them from there.
  rowFixStep(cx) {
    const f = this.rowCloseFix;
    if (!f) return;
    if (f.paused) { this.rowCloseFix = null; return; }
    const now = Date.now();
    const ids = Object.values(f.ids);
    const n = ids.every((id) => panes().some((p) => p.pane === id)) ? this.rowWidths(f.ids) : null;
    if (!n) { this.rowCloseFix = null; return; }
    const sig = ids.map((id) => n[id]).join(",");
    if (f.seen?.sig !== sig) f.seen = { sig, at: now };
    if ((now - f.seen.at < 150 || now - f.asked < 150) && now - f.asked < 1500) { this.rowTick(cx); return; }
    this.rowCloseFix = null;
    const off = ids.some((id) => Math.abs(n[id] - f.targets[id]) > 2);
    // The fix asked unless every pane is within 1 px: a 2 px miss kept would be the next close's
    // width, and each cycle would add to it.
    const near = ids.every((id) => Math.abs(n[id] - f.targets[id]) <= 1);
    // The fix's weights asked: where they landed is the check. Off by more than 2 px, the
    // record they came from was wrong: px at the targets, which is exact, and no record.
    if (f.check) {
      if (off) { this.rowPxAt(f.targets, f.S, cx, "a close's fix missed by more than 2 px"); return; }
      this.rowFixSave(f, f.check.k, n, cx);
      return;
    }
    const sw = ids.reduce((s, id) => s + f.w[id], 0);
    const R = (ids.reduce((s, id) => s + n[id], 0) / sw) * (f.S + sw);
    const T = ids.reduce((s, id) => s + f.targets[id], 0);
    const k = (R - T) / f.S;
    // No room left for the terminals: the record cannot be right. px at the targets.
    if (!(k > 0)) { this.rowPxAt(f.targets, f.S, cx, "a close left the terminals no room"); return; }
    if (near) { this.rowFixSave(f, k, n, cx); return; }
    for (const id of ids) run("layout.resize", { id, weight: Number((f.targets[id] / k).toPrecision(5)) });
    this.rowCloseFix = { ...f, check: { k }, asked: now, seen: null };
    this.rowTick(cx);
  }
  // The record a close leaves once its panes hold their widths: the row's (the Chat and the
  // Trajectory) or the pair's (the Chat and the column). After the drawing pass, or at once
  // with no timer (tests).
  rowFixSave(f, k, n, cx) {
    const at = Object.fromEntries(Object.values(f.ids).map((id) => [id, n[id]]));
    if (f.ids.traj) { this.rowSave({ k, S: f.S, ids: f.ids, n: at }, cx); return; }
    const v = { k, m: at[f.ids.chat], p: at[f.ids.pin], S: f.S };
    const put = () => setShared(PAIR_KEY, { ...(shared(PAIR_KEY) ?? {}), [this.terminal]: v });
    if (cx?.timer) this.after(cx, 0, put);
    else put();
  }
  // The pair on weights and both widths still: what moved since, and k to match (ui.js
  // pairEvent). More than one change between measures: the pair is made again from px.
  pairTrack(ent, m, p, cx) {
    const ev = pairEvent(ent, { m, p });
    if (ev === "same") return;
    if (ev === "stale") { this.pairSave({ S: ent.S }, cx); return; }
    const k = ev === "scale" ? (ent.k * (m + p)) / (ent.m + ent.p) : ent.k;
    // The Chat's left edge: the Chat traded width with the panes on its left, the terminal's
    // weight with it (px panes there would take it instead; S is then only a first guess).
    const S = ev === "chat" && ent.S > 0 ? Math.max(1e-4, ent.S - (m - ent.m) / ent.k) : ent.S;
    this.pairSave({ k, m, p, S }, cx);
  }
  // The column closed with the pair on weights: Herdr gave its weight to the Chat, which takes
  // the column's room. The weight that keeps the Chat at its width (ui.js pairAlone) in one
  // ask, then measured as any weight is (weighStep), with the row's line from the pair for a
  // second ask if one is needed. No other weights known: the width at px, then a weight.
  // Herdr can show the column gone a frame before this pane's new width. The ask waits for
  // that width (the column's room given to this pane), so the wide width is not taken for the
  // answer to it (seen on the rig: the Chat measured 1,170 px as the answer to the weight for
  // 656, and went to 367). Not wider in 400 ms: the room went to another pane (the column was
  // not right of this one), this pane is at its width on its weight, and nothing is asked.
  pairClose(pair) {
    this.pairCloseDue = { pair, at: Date.now() };
    this.pairCloseStep();
  }
  pairCloseStep() {
    const c = this.pairCloseDue;
    if (!c) return;
    const grew = this.paneW != null && Math.round(this.paneW) + PANE_FRAME > c.pair.m + 2;
    if (!grew) { if (Date.now() - c.at >= 400) this.pairCloseDue = null; return; }
    this.pairCloseDue = null;
    const pair = c.pair;
    const me = this.me();
    const wc = me ? pairAlone(pair) : null;
    if (!wc) { if (me) this.sizeTo(Math.round(pair.m)); return; }
    const R = pair.k * pair.S + pair.m + pair.p;
    this.weighLine = { a: 1 / R, b: pair.S / R };
    this.weightNow = null;
    this.weighAfter = null;
    this.weighing = { pane: me.pane, n0: Math.round(pair.m), tried: [], w: wc };
    this.askWeight();
  }
  // This terminal's record changed by fn, after the drawing pass (poll runs in render). Not
  // once this column's pane is gone: its close may have deleted the record in the same tick,
  // and a kept px left behind would be the next column's.
  pairPatch(fn, cx) {
    const mine = this.me()?.pane;
    const put = () => {
      if (!mine || !panes().some((p) => p.pane === mine)) return;
      setShared(PAIR_KEY, { ...(shared(PAIR_KEY) ?? {}), [this.terminal]: fn(shared(PAIR_KEY)?.[this.terminal] ?? {}) });
    };
    if (cx?.timer) this.after(cx, 0, put);
    else put();
  }
  pairSave(v, cx) {
    const put = () => setShared(PAIR_KEY, { ...(shared(PAIR_KEY) ?? {}), [this.terminal]: v });
    if (cx?.timer) this.after(cx, 0, put);
    else put();
  }

  // The Pinned column is the way in: Threads opening with pins opens it once, when there is
  // room. Closing the column keeps it closed for this pane's life, until v opens it again.
  // In the column: it closes when its Threads pane closes.
  autoPinned(cx) {
    if (this.pinnedPane || this.trajPane) {
      // The column goes with its Threads pane: once the main pane has been seen, its closing
      // closes the column, so opening Threads again brings both back together. A dock
      // move closes the Chat and opens it again, so no side pane closes itself here while one
      // is under way.
      const main = this.mainPane();
      if (this.dockMoving()) return;
      // The Inspector opened with no Chat is not that Chat's: it stays when the Chat closes.
      if (this.alone) return;
      if (main) this.mainSeen = true;
      else if (this.mainSeen && !this.closing) {
        const me = this.me();
        if (me) { this.closing = true; run("pane.close", { pane: me.pane }); }
      }
      return;
    }
    const open = Boolean(this.pinnedPaneOpen());
    // The column closed: Threads may have been left at a px width (- and =, w), so once
    // the row has settled it goes back to a weight when its width is not held (toWeight).
    if (this.pinColOpen && !open && !this.splitAsk) {
      this.pinColClosed = true;
      this.weighAt = Date.now() + 500;
      // The pair was on weights: Herdr gives the column's weight to the Chat (pairClose). With
      // the Trajectory open, to the Trajectory before it (rowClose).
      const pair = shared(PAIR_KEY)?.[this.terminal];
      const ent = this.rowNow();
      const closing = this.rowClosing();
      const back = this.pinChatBack;
      this.pinChatBack = null;
      if (this.leftApart(cx)) this.weighAt = null;
      else if (closing) this.rowCloseBoth(closing.targets[this.me()?.pane], cx);
      else if (ent?.k > 0 && ent.ids?.pin) {
        const targets = Object.fromEntries(Object.values(ent.ids).filter((id) => id !== ent.ids.pin).map((id) => [id, ent.n[id]]));
        if (back && ent.ids.chat) targets[ent.ids.chat] = this.chatHome = back.px;
        if (this.rowClose(ent.ids.pin, targets, cx)) this.weighAt = null;
      } else if (pair?.k > 0 && pair.m > 0) { this.weighAt = null; this.pairClose(pair); }
      if (pair && cx?.timer) this.after(cx, 0, () => { const map = { ...(shared(PAIR_KEY) ?? {}) }; delete map[this.terminal]; setShared(PAIR_KEY, map); });
    }
    this.pinColOpen = open;
    if (this.pinAutoDone || !this.width || !this.current()?.loaded || !this.pinsRead) return;
    this.pinAutoDone = true;
    if (!open && !this.pinColClosed && this.pinnedList().length) this.openPinned(cx, true);
  }

  // Counts for the header, the Agents button and the empty state, kept until the turns,
  // the status or the setting change. cur: the newest session; all: every session.
  counts() {
    const status = this.status();
    // A session's read ending can make its newest turn live (isLive), so loaded is in the key,
    // as it is in rows() and pinnedAll().
    const key = `${this.sessions.map((s) => `${s.version}.${s.turns.length}.${s.loaded ? 1 : 0}`).join(",")}|${status}|${this.prefs.agentTurns ? 1 : 0}`;
    if (this.countsKey === key) return this.countsMemo;
    const agents = Boolean(this.prefs.agentTurns);
    // folded: agent turns shown for their reply, their message one line (foldState).
    const c = { agentAll: 0, hiddenAll: 0, shownAll: 0, foldedAll: 0, agentCur: 0, hiddenCur: 0, shownCur: 0 };
    const lastSi = this.sessions.length - 1;
    this.sessions.forEach((s, si) => s.turns.forEach((t, ti) => {
      const live = this.isLive(s, si, ti, status);
      const on = isShown(t, { agentTurns: agents, live, turns: s.turns });
      c.agentAll += t.agent ? 1 : 0;
      c.hiddenAll += on ? 0 : 1;
      c.shownAll += on ? 1 : 0;
      c.foldedAll += on && t.agent && !agents && !live ? 1 : 0;
      if (si === lastSi) { c.agentCur += t.agent ? 1 : 0; c.hiddenCur += on ? 0 : 1; c.shownCur += on ? 1 : 0; }
    }));
    this.countsKey = key;
    this.countsMemo = c;
    return c;
  }

  // The agent messages not shown whole while they are hidden: "40 folded, 1 hidden" (folded:
  // shown for their reply, the message one line; hidden: no reply of their own).
  agentCountText(c) {
    return [c.foldedAll ? `${c.foldedAll.toLocaleString()} folded` : null, c.hiddenAll ? `${c.hiddenAll.toLocaleString()} hidden` : null].filter(Boolean).join(", ");
  }

  // Whether the selection is on a hidden agent turn.
  selHidden() {
    if (!this.sel || this.prefs.agentTurns || !this.findTurn(this.sel)?.agent) return false;
    return !this.turnKeys(this.baseRows).includes(this.sel);
  }

  // The selected turn was hidden: select the nearest shown turn before it (or the first);
  // while following the newest turn, the newest shown one.
  reselectVisible() {
    this.reselect = false;
    if (!this.sel) return;
    const keys = this.turnKeys(this.baseRows);
    if (!keys.length || keys.includes(this.sel)) return;
    if (this.follow) {
      // The follow's own move still (selAuto): a followed turn that ended hidden is no pick.
      if (this.selAuto === this.sel) this.selAuto = keys[keys.length - 1];
      this.sel = keys[keys.length - 1];
      this.toBottom = true;
      return;
    }
    const [si, n] = this.sel.split(":").map(Number);
    let pick = null;
    for (const k of keys) { const [ks, kn] = k.split(":").map(Number); if (ks < si || (ks === si && kn < n)) pick = k; }
    this.sel = pick ?? keys[0];
    this.scrollTo = { key: this.sel, how: "center" };
  }

  // What a collapsed row shows: its prompt and reply lines at the pane width, kept for the
  // turn (this.shapes) until any of its inputs change.
  shape(turn, live = false) {
    // The memo is checked field by field: building its key string for every turn on every
    // rebuild cost 3 µs a turn, 18 ms at 6,000 turns.
    const look = this.shapeLook();
    const text = this.replyText(turn);
    const e = this.shapes.get(turn);
    let f = e?.fast;
    // Another width or text size than the shape's: the one kept for it (keepShape), if any.
    // The checks below still see whether the turn changed since.
    if (f && f.look !== look) f = this.recallShape(turn, look) ?? f;
    this.shapeStale = false;
    if (f && e.key === f.key && f.look === look && f.p === turn.prompt.length && f.t === text.length && f.live === live && f.tools === turn.tools
      && f.int === Boolean(turn.interrupted) && f.by === turn.answeredBy && f.inn === turn.answeredIn && f.img === (turn.images?.length ?? 0) && f.ag === Boolean(turn.agent) && f.sv === this.sendersVer) return e.memo;
    // Out of time and never shaped: no key to build (3 µs a turn, 30 ms a draw with 6,000 rows
    // waiting after renders were stopped through a whole load).
    if (e?.key == null && (this.shapeSpent ?? 0) > this.shapeMax()) { this.shapeLeft = (this.shapeLeft ?? 0) + 1; this.shapeStale = true; return this.blankShape(); }
    const q = this.filterText();
    const P = this.prefs;
    const why = turn.interrupted && !answered(turn) ? `No reply · interrupted after ${plural(turn.tools, "tool call")}` : null;
    const key = `${Math.round(this.width)}|${P.textSize}|${this.chars()}|${P.truncate ? `${P.promptLines}|${P.replyLines}` : "all"}|${q}|${turn.prompt.length}|${text.length}|${why ? 1 : 0}|${live ? 1 : 0}|${turn.answeredBy}|${turn.answeredIn}|${turn.answeredBy && this.prefs.agentTurns ? 1 : 0}|${turn.images?.length ?? 0}|${turn.agent ? 1 : 0}|${this.sendersVer}`;
    const fast = { key, look, p: turn.prompt.length, t: text.length, live, tools: turn.tools, int: Boolean(turn.interrupted), by: turn.answeredBy, inn: turn.answeredIn, img: turn.images?.length ?? 0, ag: Boolean(turn.agent), sv: this.sendersVer };
    if (e && e.key === key) { e.fast = fast; this.keepShape(e); return e.memo; }
    // Out of time for this draw: the shape it had (a row never shaped yet, as when agent
    // messages are turned on, a blank one-line row), and the next frame reshapes it. A turn
    // whose shaping would take the draw past its time (shapeCost) waits too, unless it is the
    // draw's first: one turn with a pasted 200 KB prompt took 20 to 40 ms on the rig, and on
    // top of the draw's 12 ms it ran past Herdr's time.
    const spent = this.shapeSpent ?? 0;
    const cost = this.shapeCost(turn, text);
    if (spent > this.shapeMax() || (spent > 0 && spent + cost > this.shapeMax())) { this.shapeLeft = (this.shapeLeft ?? 0) + 1; this.shapeStale = true; return e?.memo ?? this.blankShape(); }
    const t0 = now();
    const sh = this.reshape(turn, live, q, P, why, text);
    this.shapeLearn(turn, text, now() - t0);
    const n = e ?? { key: null, memo: null, fast: null, kept: null };
    n.key = key;
    n.memo = sh;
    n.fast = fast;
    if (!e) this.shapes.set(turn, n);
    this.keepShape(n);
    this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
    return sh;
  }
  // What shaping a turn is expected to cost, in ms: its length at the rate learned from long
  // turns shaped before (shapeLearn); 0 until one has been.
  shapeCost(turn, text) { return (turn.prompt.length + text.length) * (this.shapeRate ?? 0); }
  // The rate from each long turn shaped: it rises at once and falls back by a tenth a turn,
  // so one slow turn is not forgotten by the next fast one.
  shapeLearn(turn, text, ms) {
    const n = turn.prompt.length + text.length;
    if (n >= SHAPE_LEARN) this.shapeRate = Math.max(ms / n, (this.shapeRate ?? 0) * 0.9);
  }
  // A turn's shape kept under its look, for the last WIDTHS_KEPT looks it was shaped at, the
  // last used last: a drag back to a width seen before reshapes nothing. A turn that changed
  // fails shape()'s checks and is shaped again; a new session's turns start with none.
  // The shape a turn has for the current look, without shaping it: the last one, or one kept.
  keptShape(turn) {
    const look = this.shapeLook();
    const e = this.shapes.get(turn);
    return e?.fast?.look === look ? e.memo : e?.kept?.get(look)?.memo;
  }
  recallShape(turn, look) {
    const e = this.shapes.get(turn);
    const k = e?.kept?.get(look);
    if (!k) return null;
    e.key = k.key;
    e.memo = k.memo;
    e.fast = k.fast;
    this.keepShape(e);
    return k.fast;
  }
  // e: a turn's entry in this.shapes.
  keepShape(e) {
    const m = (e.kept ??= new Map());
    const look = e.fast.look;
    m.delete(look);
    m.set(look, { key: e.key, memo: e.memo, fast: e.fast });
    if (m.size > WIDTHS_KEPT) m.delete(m.keys().next().value);
  }
  // A turn shaped again on its next draw, in this pane, as when it changed in a way shape()'s
  // checks do not see.
  unshape(turn) { this.shapes.delete(turn); }
  // Whether this pane holds any shape of the turn (shape, pinShape or youMd).
  heldShape(turn) { return this.shapes.has(turn) || this.pinShapes.has(turn) || this.yous.has(turn); }
  // What every row's shape depends on besides its turn, as one string kept while they stay.
  shapeLook() {
    const P = this.prefs;
    const q = this.filterText();
    const w = Math.round(this.width);
    const m = this.lookMemo;
    if (m && m.w === w && m.q === q && m.a === P.textSize && m.b === this.chars() && m.c === P.truncate && m.d === P.promptLines && m.e === P.replyLines && m.f === P.agentTurns) return m.s;
    const s = `${w}|${P.textSize}|${this.chars()}|${P.truncate ? `${P.promptLines}|${P.replyLines}` : "all"}|${q}|${P.agentTurns ? 1 : 0}`;
    this.lookMemo = { w, q, a: P.textSize, b: this.chars(), c: P.truncate, d: P.promptLines, e: P.replyLines, f: P.agentTurns, s };
    return s;
  }
  // A row's shape for the frame or two before it is shaped: one empty line of prompt and of
  // reply at the pane's width and text size.
  blankShape() {
    const k = `${Math.round(this.width)}|${this.prefs.textSize}|${this.chars()}`;
    if (this.blankMemo?.k !== k) {
      const sh = rowShape({ prompt: " ", reply: " ", width: this.width, promptLines: 1, replyLines: 1, size: this.prefs.textSize, chars: this.chars() });
      this.blankMemo = { k, sh: { ...sh, tone: "reply", cmd: null, blank: true } };
    }
    return { ...this.blankMemo.sh };
  }
  // Reshaped before the rest, so the rows on screen are the first to change: the running
  // turn (its row is on screen while the pane follows), then up to SHAPE_FIRST shown turns
  // from the one at the top of the pane down (the newest when the pane has not drawn yet).
  shapeInView(status) {
    // The Pinned view shows its pins only, shaped as its rows are built (pinRows): a shape of
    // the running turn and the turns at the top was never drawn there.
    if (this.view === "pinned") return;
    this.sessions.forEach((s, si) => {
      const ti = s.turns.length - 1;
      if (ti >= 0 && this.isLive(s, si, ti, status)) this.shape(s.turns[ti], true);
    });
    // The top row's turn, from the rows drawn last (a day band or a hidden-turns note at the
    // top: the first turn under it).
    let si = this.sessions.length - 1;
    let from = -1;
    const at = this.topKey != null ? this.baseIndex?.get(this.topKey) : undefined;
    if (at != null) {
      let r = null;
      for (let i = at; i < this.baseRows.length && !r; i++) if (this.baseRows[i].turn && this.baseRows[i].si != null) r = this.baseRows[i];
      if (r && this.sessions[r.si]) { si = r.si; from = this.sessions[si].turns.indexOf(r.turn); }
    }
    const s = this.sessions[si];
    if (!s?.turns.length) return;
    // Only turns the list shows count (hidden agent messages are skipped).
    const agents = Boolean(this.prefs.agentTurns);
    const shows = (ti) => {
      const live = this.isLive(s, si, ti, status);
      return !live && isShown(s.turns[ti], { agentTurns: agents, live, turns: s.turns }) && !this.open.has(`${si}:${s.turns[ti].n}`);
    };
    if (from < 0) { from = s.turns.length; for (let k = 0; from > 0 && k < SHAPE_FIRST;) if (shows(--from)) k++; }
    for (let ti = from, k = 0; ti < s.turns.length && k < SHAPE_FIRST; ti++) {
      if (!shows(ti)) continue;
      k++;
      this.shape(s.turns[ti]);
    }
  }
  reshape(turn, live, q, P, why, text) {
    const cmd = commandParts(turn);
    // Long messages shortened (truncate) or, by default, shown whole. A search still shows the
    // text around the first match.
    const cut = Boolean(P.truncate);
    const promptLines = cut ? P.promptLines : NO_CUT;
    const replyLines = cut ? P.replyLines : NO_CUT;
    const src = (t) => (q ? around(t.replace(/\s+/g, " "), q).slice(0, PREVIEW_CHARS) : cut ? t.slice(0, PREVIEW_CHARS) : t);
    let preview;
    let md = null;
    let tone = "reply";
    // A search shows a reply with a match as one run around its first match, wherever it is
    // (searchPreview). A reply with none (a row listed for the prompt it answered together
    // with) draws as it does with no search.
    const flat = q && text ? searchPreview(text, q, PREVIEW_CHARS) : null;
    const hit = flat != null;
    // A reply, unless a search marks a match in it, starts as Markdown (mdPreview): whole
    // source lines.
    if (!live && !why && text && !hit) {
      md = cut ? mdPreview(text, replyLines, readWidth(this.width, P.textSize, this.chars()) / readType(P.textSize).reply)
        : mdPreview(text, replyLines, readWidth(this.width, P.textSize, this.chars()) / readType(P.textSize).reply, text.length);
      if (!md.md.trim()) md = null;
    }
    if (live) { preview = ""; tone = "live"; }
    else if (why) { preview = why; tone = "why"; }
    else if (md) preview = " ";
    else if (text) preview = src(q ? flat ?? flattenMd(text.slice(0, PREVIEW_CHARS * 2)) : cut ? flattenMd(text, Math.min(PREVIEW_CHARS, (P.replyLines + 1) * Math.ceil(Math.max(this.width || 0, 120) / 5))) : flattenMd(text));
    else if (turn.answeredIn) { preview = `Answered in #${this.no(turn, turn.answeredIn)}`; tone = "note"; }
    else if (turn.errors.length) { preview = turn.errors[turn.errors.length - 1]; tone = "error"; }
    else if (turn.answeredBy) {
      const by = this.findTurn(`${this.sessions.findIndex((x) => x.turns.includes(turn))}:${turn.answeredBy}`);
      preview = by?.agent && !this.prefs.agentTurns ? `Answered together with agent message #${this.no(turn, turn.answeredBy)}` : `Answered together with #${this.no(turn, turn.answeredBy)}`;
      tone = "note";
    } else { preview = "No reply"; tone = "note"; }
    const sh = rowShape({
      prompt: src(turn.prompt), reply: preview || " ", width: this.width, agent: turn.agent,
      cmd: cmd && { name: cmd.name, args: src(cmd.args) },
      promptLines, replyLines: tone === "reply" ? replyLines : 1,
      // While filtering, the row shows the text around the first match, as one run.
      quotes: !q, size: P.textSize, chars: this.chars(),
    });
    // A running turn draws its live line where a finished one has its line, then a 16 px
    // stats line where the reply and the strip under it go.
    if (live) sh.height += ROW.STATS - sh.r * this.rt().line - ROW.GAP - ROW.ACTS;
    // A reply as Markdown (no search on, or no match in it): its start, as an open turn draws
    // it, cut at a whole source line (mdPreview). Its height is the probe's measure of that
    // block ("cmd"), and until then an estimate; mdBase is the row without it.
    if (md && tone === "reply") {
      const { line } = this.rt();
      // No link rules here: a click on a row opens the turn, so rows never carry links.
      sh.md = md.md;
      // The source lines, for the debug report and the tests; the block is drawn from md.
      sh.reply = md.md.split("\n");
      sh.r = md.lines;
      sh.rMore = md.cut;
      sh.mdBase = rowHeight(sh.p, 0, (sh.pMore ? 1 : 0) + (sh.rMore ? 1 : 0), line, Boolean(turn.agent));
      sh.mdEst = md.lines * line + md.gaps * Math.max(0, this.paraGap() - line / 2);
      sh.height = sh.mdBase + sh.mdEst;
    }
    sh.tone = tone;
    sh.cmd = cmd;
    // Pasted images: a row of tiles over the bubble (a running turn's are in its wtop item).
    if (turn.images?.length && !live) {
      const th = thumbSize(this.width, P.textSize, this.chars()) + ROW.GAP;
      sh.thumbs = true;
      sh.height += th;
      if (sh.mdBase != null) sh.mdBase += th;
    }
    return sh;
  }

  // A compact pin's lines (ui.js pinRowShape) at the pane width, kept for the turn like shape().
  pinShape(turn, live = false) {
    const why = turn.interrupted && !answered(turn) ? `No reply · interrupted after ${plural(turn.tools, "tool call")}` : null;
    const text = live ? "" : this.replyText(turn);
    const key = `${Math.round(this.width)}|${turn.prompt.length}|${text.length}|${why ? 1 : 0}|${live ? 1 : 0}|${turn.answeredIn}|${turn.errors.length}`;
    const kept = this.pinShapes.get(turn);
    if (kept?.key === key) return kept.sh;
    const cmd = commandParts(turn);
    const prompt = cmd ? `${cmd.name} ${cmd.args}`.trim() : pinPromptText(noticeTurn(turn) ? kindWords(turn.sender) : turn.prompt.slice(0, PREVIEW_CHARS));
    let reply = "";
    let tone = "reply";
    if (live) tone = "live";
    else if (why) { reply = why; tone = "why"; }
    else if (text) reply = flattenMd(text.slice(0, PREVIEW_CHARS * 2), PREVIEW_CHARS);
    else if (turn.answeredIn) { reply = `Answered in #${this.no(turn, turn.answeredIn)}`; tone = "note"; }
    else if (turn.errors.length) { reply = turn.errors[turn.errors.length - 1]; tone = "error"; }
    else { reply = "No reply"; tone = "note"; }
    const sh = pinRowShape({ prompt, reply, width: this.width });
    sh.tone = tone;
    sh.p = sh.prompt.length;
    sh.r = 1;
    this.pinShapes.set(turn, { key, sh });
    return sh;
  }

  // One expanded turn becomes several list items, so each clickable part has its own key
  // (a virtual list allows one click handler, on the list, reporting the item key).
  // The item a return put the "starts above" line over, while that turn stays selected.
  resumeAt() { return this.pinResume && this.sel === this.pinResume.key ? this.pinResume.part : null; }

  expanded(item, out) {
    const { key, turn } = item;
    const resume = this.resumeAt();
    const push = (row) => { if (row.key === resume) out.push({ ...item, kind: "resume", key: `resume:${key}` }); out.push(row); };
    out.push({ ...item, kind: "head", part: "top" });
    // An agent turn shown for its reply: its message folded to one line (foldState).
    const fold = this.foldState(item);
    if (fold) out.push({ ...item, kind: "afold", key: `af:${key}`, turnKey: key, fold, open: true });
    if (fold !== "folded") {
      // Pasted images: their tiles over the message. A tile opens the review.
      if (turn.images?.length) out.push({ ...item, kind: "imgs", key: `imgs:${key}` });
      // full: the whole message, by the reader's Show all or because long messages are not
      // shortened; less: Show less, only after a Show all.
      out.push({ ...item, kind: "you", key: `you:${key}`, full: this.full.has(key) || !this.prefs.truncate, less: this.full.has(key) && Boolean(this.prefs.truncate), all: this.full.has(`ya:${key}`) });
      out.push({ ...item, kind: "ustrip", key: `us:${key}` });
    }
    const text = this.replyText(turn);
    out.push({ ...item, kind: "rhead", key: `rhead:${key}` });
    // Level 1, under the line when it is open: the steps, then straight into the reply. The
    // turn's numbers are on the Turn card (i, or the info icon on the line).
    if (this.lineIsOpen(key, false)) this.stepRows(item, out);
    if (this.stepCut) return;
    if (!text) out.push({ ...item, kind: "noreply", key: `nr:${key}` });
    this.replyRows(item, text, out, { push });
    // What the agent said in its background updates, every one in order (updatesText), when
    // that is not the reply.
    const late = updatesText(turn);
    if (late && late !== text) {
      // With Shorten long messages off (the default) the update is Markdown from the start,
      // like the reply above it (the owner, 18 Nov: a flat preview was all there was, since
      // nothing was cut and so no Show all came). On, a clamped one-block preview (C5), the
      // Markdown after Show all. Past LATEST_MD characters the rest is not drawn, and a note
      // under it says how much (left).
      const whole = !this.prefs.truncate;
      const all = this.full.has(`l:${key}`);
      // One block that gpui wraps at the card's width (C5); the estimate counts lines only
      // until the probe has measured it.
      const text = whole ? "" : flattenMd(late.slice(0, 4000));
      const l = rowLines(text, LATEST_LINES + 1, this.prose() / this.charW(MD_CHAR));
      // cutMd ends a cut text in " …", so it cuts 4 short of the cap.
      const cut = (whole || all) && late.length > LATEST_MD;
      const md = whole || all ? (cut ? cutMd(late, LATEST_MD - 4) : late) : null;
      const left = cut ? late.length - md.replace(/\s*…$/, "").length : 0;
      push({ ...item, kind: "lhead", key: `lh:${key}` });
      out.push({ ...item, kind: "latest", key: `lt:${key}`, all, whole, text, estLines: l.lines.length + (l.cut ? 1 : 0), md, left });
    }
    out.push({ ...item, kind: "copy", key: `cp:${key}`, part: "bottom" });
  }

  // The reply's rows: an open turn's, and (running) those of an answer given by a turn that still
  // runs. Both have the same keys, so an open turn's stay in place, and measured, when it ends.
  replyRows(item, text, out, { push = (row) => out.push(row), running = false } = {}) {
    const { key } = item;
    const kept = running ? this.keptCut(key, text) : null;
    const segs = kept ? kept.segs : segments(text);
    // Editors cannot be made while drawing: note the turn, and flushCode() makes them
    // on the next tick.
    const stale = segs.some((seg, i) => seg.kind === "code" && this.code.get(`${key}:${i}`)?.text !== seg.text)
      || [...this.code.keys()].some((k) => k.startsWith(`${key}:`) && segs[Number(k.slice(key.length + 1))]?.kind !== "code");
    if (stale) (this.codeDue ??= new Set()).add(key);
    // A turn that is not open and runs no more lets its editors go (flushCode).
    if (running && segs.some((seg) => seg.kind === "code")) (this.liveCode ??= new Set()).add(key);
    const selecting = this.selecting === key && this.selEditor?.key === key && text;
    if (selecting) {
      const per = Math.max(8, Math.floor((this.inner() - 26) / SELECT_CHAR));
      const lines = wrappedLines(this.selEditor.text.slice(0, SELECT_CHARS), per);
      out.push({ ...item, kind: "seltext", key: `sx:${key}`, lines, boxH: Math.min(lines * 18 + 14, 2400) });
      return;
    }
    // An open turn shows the whole reply, up to FULL_REPLY_CHARS.
    const { cut, left } = kept ?? this.cutReply(key, segs);
    for (const { seg, i, parts } of cut) {
      if (parts) {
        parts.forEach(({ src, table, lk }, j) => {
          const sub = parts.length === 1 ? `${i}` : `${i}.${j}`;
          push({ ...item, kind: "md", key: `md:${key}:${sub}`, md: lk.md, src, links: lk.links, ...(j ? { gap: this.paraGap() } : {}), ...(table ? { table: true } : {}) });
        });
        continue;
      }
      push({ ...item, kind: "codehead", key: `cc:${key}:${i}`, seg, i });
      const cs = this.codeShape(seg.text, this.full.has(`c:${key}:${i}`));
      out.push({ ...item, kind: "code", key: `code:${key}:${i}`, seg, i, ...cs });
      if (cs.more) out.push({ ...item, kind: "codeall", key: `ca:${key}:${i}`, i, all: cs.all, left: cs.rows - CODE_LINES });
      // A Mermaid block: View diagram, which opens it drawn as text in the output viewer.
      if (isDiagram(seg.lang)) out.push({ ...item, kind: "mview", key: `mv:${key}:${i}`, i, seg });
    }
    // A long reply ends in a quiet Collapse (Esc) row, with what the cap left out. A running turn
    // does not collapse, so it has the row only for what is left out.
    if (running ? left : text.length > LONG_REPLY || left) out.push({ ...item, kind: "fold", key: `fold:${key}`, left, ...(running ? { bare: true } : {}) });
  }

  // A reply's segments as the rows take them, up to FULL_REPLY_CHARS, and how much is left out.
  // plain: with no link rules run.
  cutReply(key, segs, plain = false) {
    const linked = plain ? null : this.linkedSegs(key, segs);
    const cut = [];
    let used = 0;
    let left = 0;
    segs.forEach((seg, i) => {
      if (used >= FULL_REPLY_CHARS) { left += seg.text.length; return; }
      if (seg.kind !== "md") {
        used += seg.text.length;
        cut.push({ seg, i });
        return;
      }
      let md = seg.text;
      if (used + md.length > FULL_REPLY_CHARS) {
        md = cutMd(md, FULL_REPLY_CHARS - used);
        left += Math.max(0, seg.text.length - md.length);
      }
      used += md.length;
      // Herdr draws nothing for a Markdown block over 4,096 characters, so a long run of
      // prose (no code fence to split it) becomes several list items of at most MD_MAX,
      // split at paragraphs (mdChunks): "md:<turn>:<segment>.<n>". Each is one Markdown view,
      // so a drag can select across the paragraphs in one item but not across items, and
      // the list draws only the items in view. Link rules run on the text shown; heights use
      // the text as written. A return to a pin lands at the start of its item.
      // A table is an item of its own ("table"), so it can run wider than the reading line.
      const parts = mdChunks(md).flatMap((src) => splitTables(src));
      cut.push({ seg, i, parts: parts.map(({ text: src, table }) => ({ src, table, lk: plain ? { md: src, links: 0 } : parts.length === 1 && linked?.[i] && src === seg.text ? linked[i] : this.linkOne(src) })) });
    });
    return { cut, left };
  }
  // A running turn's answer so far, cut: kept until the answer or the link rules change, since
  // its rows are built again at each event, and by its text, since OpenCode's running turn is
  // another object at each read. One is kept, until its turn runs no more (flushCode). Out of
  // time for this draw (as stepLinks), it is cut with no links, not kept, and cut again later.
  keptCut(key, text) {
    const ver = `${this.linksVer}|${this.links.length}|${this.repoSig()}|${this.remote.owner ?? ""}`;
    const known = this.cutKept;
    if (known?.ver === ver && known.text === text) return known;
    // In the middle of a read the answer can be half there: the cut stays as it was.
    if (known?.ver === ver && known.key === key && this.midRead(key)) return known;
    const segs = segments(text);
    if (this.links.length && (this.shapeSpent ?? 0) > this.shapeMax()) {
      this.shapeLeft = (this.shapeLeft ?? 0) + 1;
      this.otherLeft = (this.otherLeft ?? 0) + 1;
      return { segs, ...this.cutReply(key, segs, true) };
    }
    const t0 = now();
    const made = { key, text, ver, segs, ...this.cutReply(key, segs) };
    this.cutKept = made;
    this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
    return made;
  }

  // A code block's box: its rows, 6 px above and below the editor's text, and its bottom
  // border.
  codeBoxH(r) { return r.shown * CODE_LINE + 16; }

  // The editor wraps (nothing in the list scrolls sideways), so rows are the block's wrapped
  // lines at the box's width. A block of up to CODE_LINES rows shows them all; a taller one
  // shows its first CODE_LINES until Show all (all), its own list item, opens the rest.
  codeShape(text, all = false) {
    const lines = text.split("\n");
    const rows = Math.max(1, codeRows(text, this.codePer()));
    const more = rows > CODE_LINES;
    return { lines: lines.length, rows, shown: more && !all ? CODE_LINES : rows, more, all: more && all };
  }
  // Characters on one row of a code block's editor: the column less the box's border and
  // the editor's own inset, at 12 px mono.
  codePer() { return Math.max(8, Math.floor((this.prose() - 18) / (12 * MONO_EM))); }

  turnKeys(rows) { return rows.filter((r) => TURN_KINDS.has(r.kind)).map((r) => r.key); }

  // The hidden agent turn whose reply this turn shares: Claude answered the person's prompt
  // and an agent message that came while it was open in one reply, or a later one after this
  // turn was cut off, which landed on the agent turn. While agent turns are hidden the
  // person's row borrows that reply, so it still shows one and "c" copies it.
  borrowedFrom(turn) {
    const n = turn?.answeredBy ?? turn?.answeredIn;
    if (!n || hasReply(turn) || this.prefs.agentTurns) return null;
    const s = this.sessions.find((x) => holds(x, turn));
    const by = turnBy(s?.turns, n);
    return by?.agent && reply(by) ? by : null;
  }

  // The reply a row shows, opens and copies.
  replyText(turn) {
    const by = this.borrowedFrom(turn);
    return by ? reply(by) : reply(turn);
  }
  // From a row cut off to the row that has its answer. An open filter stays: threadMatches
  // lists that row whenever it lists this one.
  // A turn answered together with a later one (answeredBy) goes to that turn the same way:
  // opened, with the start of its reply at the top of the pane.
  goToAnswer(turn) {
    const si = this.sessions.findIndex((x) => holds(x, turn));
    const n = turn.answeredIn ?? turn.answeredBy;
    if (si < 0 || !n) return;
    const key = `${si}:${n}`;
    this.toBottom = false;
    if (turn.answeredIn) {
      this.sel = key;
      this.follow = false;
      this.scrollTo = { key, how: "center", flash: true };
      return;
    }
    if (!this.open.has(key)) { this.open.add(key); this.makeCode(key); }
    this.sel = key;
    this.follow = false;
    // "land": scroll_to_item alone brings an item to the nearest edge, which showed the end
    // of a tall reply below the view. It waits up to 400 ms for the opened parts' measures,
    // since a short estimate lets the list clamp at its end.
    this.scrollTo = { key: `md:${key}:0`, how: "land", or: [`md:${key}:0.0`, `cc:${key}:0`, key], until: Date.now() + 400, flash: true };
  }
  findTurn(key) {
    const [si, n] = key.split(":").map(Number);
    return turnBy(this.sessions[si]?.turns, n) ?? null;
  }
  // A turn's number as the pane shows it: the whole session's, whatever part of it is held
  // (endwin.js numOf). n: another turn's number among those held (a link), in place of its own.
  // In an overlay (the image viewer) the turn is a copy that carries its number (viewerTurn).
  no(turn, n = turn.n) { return turn.no ?? numOf(this.sessions?.find((s) => holds(s, turn)), n); }

  // Whether up and down stop at this turn: whether it has a tick on the rail (the rows'
  // rule). An agent message has one only with agentRail on; the running turn always does.
  // In the outline and the Pinned view every row is a stop, as before.
  railStop(key) {
    if (this.prefs.agentRail === true || this.view === "pinned" || this.outlined()) return true;
    const turn = this.findTurn(key);
    if (!turn?.agent) return true;
    const si = Number(key.split(":")[0]);
    const s = this.sessions[si];
    return si === this.sessions.length - 1 && turn === s.turns[s.turns.length - 1] && !turn.done;
  }

  // ---- actions ----

  // Selects the newest turn (when asked, or when nothing is selected) and scrolls to it on
  // the next render, once the list holds the new rows.
  // The newest shown turn and whether it has ended: what the latest button's dot watches.
  newestSig() {
    const si = this.sessions.length - 1;
    const s = this.sessions[si];
    if (!s) return null;
    const agentTurns = Boolean(this.prefs.agentTurns);
    for (let ti = s.turns.length - 1; ti >= 0; ti--) {
      const turn = s.turns[ti];
      if (isShown(turn, { agentTurns, live: this.isLive(s, si, ti), turns: s.turns })) return `${si}:${turn.n}:${turn.done ? 1 : 0}`;
    }
    return null;
  }
  // After a read: a new turn, or the reply to the newest one, came in. The next draw of the
  // list decides: with the list's end off screen the latest button gets a dot until it shows.
  noteNew(before) {
    if (this.view !== "pinned" && this.newestSig() !== before) this.unseen = "pending";
  }

  // The list's scroll offset (listOff, in the list's px): the pane's own scroll since the last
  // layout, then the rows this layout draws (ui.js listOffset). From where Herdr has the list
  // (scrollPos, Herdr 0.1.18 and later), else from the offset worked out at the layout before,
  // which a wheel moves too (listWheel) and which nothing else the reader does reaches. Read in
  // the layout, the offset may already have the ask in it: the ask and the hold to the rows drawn
  // leave an offset that has them as it is, so it comes out the same either way. listPos: the
  // read, or null.
  trackOff(slots, range) {
    const ask = this.scrollAsk;
    this.scrollAsk = null;
    const pos = scrollPos(this.scroll);
    this.listPos = pos;
    // With the read, the height is Herdr's too (view): the list is laid out at a new height, its
    // offset held to it, before the pane's size callback gives listH.
    this.listOff = listOffset(this.slotPre(slots), pos ? pos.off : (this.listOff ?? 0), pos ? pos.view : this.listH, ask, range.start, range.end);
  }
  // Whether the list's end is on screen, by Herdr's read (listPos), within the 1 px Herdr's own
  // check allows: rows drawn past the bottom edge (two past the first that crosses it) are not.
  // All three of Herdr's numbers, from the one layout: not the pane's listH, which is a size
  // callback behind the offset, nor its own sum of the rows' heights, which is not Herdr's
  // content where Herdr snaps each row to a device px (a fractional scale).
  offAtEnd() {
    return Boolean(this.listPos?.end);
  }
  // The rows' tops in a list's heights, and its end: made once for each set of heights.
  slotPre(slots) {
    if (this.preOf === slots) return this.preArr;
    const pre = new Float64Array(slots.length + 1);
    for (let i = 0; i < slots.length; i++) pre[i + 1] = pre[i] + slots[i];
    this.preOf = slots;
    this.preArr = pre;
    return pre;
  }
  // Every scroll the pane asks of the list, so trackOff knows where it lands.
  askScroll(i, how) { this.scrollAsk = { i, how }; this.scroll.scroll_to_item(i, how); }
  // The item a scroll to row i ends with at the top (or the middle, centred): a closed or
  // running turn's tiles (wtop) or agent line (afold) over its row come along, and for a turn's
  // head or card, the note above it when the search hides the turn and a pin's day header.
  landTop(rows, i, how) {
    if ((rows[i - 1]?.kind === "wtop" || rows[i - 1]?.kind === "afold") && rows[i - 1].turnKey === rows[i].key) i -= 1;
    if (how !== "head" && how !== "card") return i;
    const k = rows[i + (rows[i]?.kind === "wtop" || rows[i]?.kind === "afold" ? 1 : 0)]?.key;
    if (rows[i - 1]?.key === `visit:${k}`) i -= 1;
    if (rows[i - 1]?.kind === "pday") i -= 1;
    return i;
  }
  // The row a scroll (scrollTo) goes to in the list's rows (rowsMemo), and how: its own key, else the next best
  // (or, a pin's place that may be gone), else its turn's head, which a card's scroll takes.
  scrollRow(st) {
    for (const k of [st.key, ...(st.or ?? [])]) { const i = this.rowIndex(k); if (i >= 0) return { i, how: st.how }; }
    return st.head ? { i: this.rowIndex(st.head), how: "card" } : { i: -1, how: st.how };
  }
  // A scroll the pane asks for itself, by its own count (askN): the frame that takes it does
  // not count it as the reader's (stickCheck), wherever it lands. A scrollTo's landing and a
  // held place let go (letGo) ask this way; nothing but stickCheck reads the count.
  ownAsk(i, how) { this.askN = (this.askN ?? 0) + 1; this.askScroll(i, how); }
  askEnd() { this.scrollAsk = { end: true }; this.scroll.scroll_to_bottom(); }

  // What a reader who does not follow looks at, from each layout (stay): the first row of a turn
  // on screen, or the one under it, and how far its top is from the top edge, in px (below zero:
  // above it), at the list's offset then (off). Px, not a share of the row: its text is drawn from its top, so a
  // height that was only estimated can change with nothing on screen moving. A lift on row 0
  // (letGo, landExact) is for one layout, so the place is where the rows are without it.
  noteStay(rows, slots, range) {
    if (this.view === "pinned" || this.outlined()) { this.stay = null; return; }
    const off = this.listOff ?? 0;
    let i = range.start;
    while (i < range.end - 1 && !rowTurnKey(rows[i])) i++;
    const pre = this.slotPre(slots);
    const lift = (this.anchorLift ?? 0) + Math.ceil(this.landLift ?? 0);
    const at = (k) => pre[k] - (k > 0 ? lift : 0) - off;
    // The row at the edge itself (head), and what the turns had open: for a change the reader
    // makes to that row (stayRow).
    const head = { head: rows[i].key, headY: at(i), headEnd: at(i + 1), sets: this.rowBuild?.sets };
    // A row that ends in the upper half, its top above the edge: the row under it fills more of
    // the view, and is the one to hold when that row's estimated height was wrong.
    if (pre[i] < off && pre[i + 1] - off < this.listH / 2 && i + 1 < range.end && rowTurnKey(rows[i + 1])) i++;
    this.stay = rowTurnKey(rows[i]) ? { key: rows[i].key, y: at(i), end: at(i + 1), ...head, off, rows, slots, q: this.filterText() } : null;
  }
  // Whether the list this draw gives Herdr is other than the one last laid out, for a reader
  // with a place to keep: not following, no scroll or held place (takeAnchor) of its own on the
  // way. A scroll that only asks for the row that was at the top (trimmedCurrent: keep) is this
  // place in fewer words, so it gives way to it.
  stayDue(rows, slots) {
    const p = this.stay;
    if (!p || this.follow || this.toBottom || !rows.length || this.anchor || this.landLift > 0) return false;
    // A scroll asked for since that layout (a held place let go, a landing) says where to be. Not
    // one asked for here, in a draw Herdr stopped before it was laid out.
    if (this.scrollAsk && !this.scrollAsk.stay) return false;
    if ((this.scrollTo && !this.scrollTo.keep) || this.view === "pinned" || this.outlined() || p.q !== this.filterText()) return false;
    return rows !== p.rows || slots !== p.slots || this.padSeen(slots);
  }
  // Whether the reader has scrolled up to within a page of the px row 0 has over (stayPad), which
  // are blank. Only by a scroll of theirs since the px were set (padOff): taking them away can
  // show another place for a frame (anchorPlan's lift), which a still reader would see.
  padSeen(slots) {
    if (!(this.stayPad > 0)) return false;
    const off = this.offNow();
    return off < slots[0] + this.listH && (off < (this.padOff ?? 0) - 1 || off < this.padEnd(slots[0]));
  }
  // Where the blank px end: before the gap's own, which are blank too, or with row 0.
  padEnd(h) { return this.rowsMemo?.[0]?.kind === "gap" ? (this.stayPad ?? 0) : h; }
  // The list's offset now: Herdr's, or the pane's own count of it.
  offNow() { return scrollPos(this.scroll)?.off ?? this.listOff ?? 0; }
  // The row of that place to hold (its key, top and end). When the reader opened or closed a part
  // of a turn since (Show all, a step group, a folded message), it is the row at the edge: what
  // they opened comes in below it, and what was on screen stays. Held by the row under it, the
  // code before a Show all went up out of view by all the lines it added. Not when that row got
  // shorter (Show less), where the button they pressed stays under the pointer.
  stayRow(p, pre) {
    const now = this.rowBuild?.sets;
    if (p.head === p.key || !p.sets || !now || p.sets === now || !now.some((x, k) => x.size !== p.sets[k].size)) return p;
    const i = this.rowIndex(p.head);
    return i >= 0 && pre[i + 1] - pre[i] >= p.headEnd - p.headY ? { ...p, key: p.head, y: p.headY, end: p.headEnd } : p;
  }
  // Puts that row back at its px, in this draw: older turns come in above, a reply grows, a row
  // gets its measured height. The list keeps its offset in px, so without this the same offset
  // showed another part of the session, and the next frames took that for the reader's place.
  // A wheel since that layout (the offset now) moves the place with it.
  stayPut(rows, slots, cx) {
    const pre = this.slotPre(slots);
    const p = this.stayRow(this.stay, pre);
    const i = this.rowIndex(p.key);
    if (i < 0) return;
    // The scroll this takes the place of (trimmedCurrent) also ends an earlier jump's later asks:
    // the turns have new numbers, so their row's key names another turn now.
    if (this.scrollTo) { this.scrollTo = null; this.landN = (this.landN ?? 0) + 1; }
    const now = this.offNow();
    const room = (all) => Math.max(0, all - this.listH);
    // By its top, or by its end when at its new height none of it would be left on screen (no
    // lower than the view's bottom edge, where a row taller than the view had its end).
    let to = pre[i] - p.y;
    if (pre[i + 1] <= to) to = pre[i + 1] - Math.min(p.end, this.listH);
    // The offset that scroll began at: the last layout's, or the one asked for here since (at), when
    // Herdr laid that out and stopped the draw before noteStay. Taken for a wheel, it moved twice.
    const base = p.at != null && Math.abs(now - p.at) < Math.abs(now - p.off) ? p.at : p.off;
    let want = Math.max(0, Math.min(to + (now - base), room(pre[slots.length])));
    const pad = this.stayPad ?? 0;
    // Blank px go once they would show, or sooner if that takes no lift: a taller pane, or a
    // wheel still short of them, moved the row for a frame.
    const seen = this.padSeen(slots) && (now < this.padEnd(slots[0]) || !anchorPlan(pre.map((y, k) => (k > 0 ? y - pad : y)), Math.max(0, want - pad), now, this.listH)?.lift);
    // No blank px come on screen: the rows above are gone, and the list starts here.
    if (pad > 0 && !seen && rows[0].kind === "gap") want = Math.max(want, pad);
    // The rows above came to less than they were: Herdr cannot scroll up to a px with nothing off
    // for a frame (anchorPlan), so row 0, out of view, makes up for it (stayPad), and the offset
    // stays. It goes as the rows above grow, or as the reader comes near it.
    if (want < now && !seen && i > 0 && this.padEnd(pre[1]) <= want) { this.setPad(pad + now - want); return; }
    const less = seen ? pad : Math.min(pad, Math.max(0, want - now));
    let at = pre;
    if (less > 0) { this.setPad(pad - less); this.rows(); at = this.slotPre(this.slotsMemo); want = Math.max(0, want - less); }
    const plan = anchorPlan(at, want, Math.min(now, room(at[at.length - 1])), this.listH);
    if (!plan) return;
    this.stay.at = plan.end ? room(at[at.length - 1]) : want;
    if (plan.end) { this.askEnd(); this.scrollAsk.stay = true; return; }
    if (plan.lift || plan.slot) { this.anchorLift = plan.lift; this.anchorSlot = plan.slot ?? null; this.fitKey = null; this.after(cx, 0, (cx) => cx.notify()); }
    this.ownAsk(plan.j, plan.how);
    this.scrollAsk.stay = true;
  }
  // A card's place in one layout: its last part (j) at the near edge, then its top.
  landCard(slots, top, j, cx) {
    const pre = this.slotPre(slots);
    const off = this.offNow();
    const plan = anchorPlan(pre, Math.min(pre[top], Math.max(off, pre[j + 1] - this.listH)), off, this.listH);
    if (!plan) return;
    if (plan.end) { this.askEnd(); return; }
    if (plan.lift || plan.slot) { this.anchorLift = plan.lift; this.anchorSlot = plan.slot ?? null; this.fitKey = null; this.after(cx, 0, (cx) => cx.notify()); }
    this.ownAsk(plan.j, plan.how);
  }
  // What row 0 is taller by (stayPut), in whole px as the list's heights are.
  setPad(px) { this.stayPad = Math.max(0, Math.round(px)); this.padOff = this.offNow(); this.fitKey = null; }

  // The place on screen just before a re-wrap's rows come in (buildStep): the row at the top
  // edge, the share of its height above the edge, and the heights the list has for the rows
  // above it. A reader at the end (following, the end on screen) is kept at the end instead.
  // None while a landing's lift is on, or in a list that fits the pane.
  takeAnchor() {
    const rows = this.rowsMemo;
    const slots = this.slotsMemo;
    if (!rows?.length || !slots?.length || !(this.listH > 0) || rows[0].kind === "spacer") return null;
    // The reader's wheel count when the place is taken: a wheel after it lets the place go.
    const wheels = this.wheelN ?? 0;
    if (this.follow && this.bottomShown && this.view !== "pinned" && !this.outlined()) return { end: true, wheels };
    if (this.landLift > 0 || this.anchorLift || this.anchorSlot) return null;
    const off = this.listOff ?? 0;
    const p = placeAt(this.slotPre(slots), off);
    const held = new Map();
    for (let i = 0; i < p.i; i++) held.set(rows[i].key, slots[i]);
    // Row 0's own px over (stayPut) are among the heights held from here.
    this.stayPad = 0;
    return { key: rows[p.i].key, turn: rowTurnKey(rows[p.i]), share: p.share, off, held, wheels };
  }
  // While a place is held: the rows above the anchor keep the heights the list had for them,
  // so the measures the probe brings in over the next frames move nothing on screen. The list
  // keeps its offset in px, and the px those rows lack or have over (taken from or given to
  // the nearest of them, all off screen) put the anchor's top where the same share of its new
  // height is above the edge. That place is set once, from the first rows that have it.
  holdPlace(rows, slots) {
    const A = this.anchor;
    let a = rows[A.a]?.key === A.key ? A.a : rows.findIndex((r) => r.key === A.key);
    // The row is gone (its reply was parted anew): its turn's first row, from its top.
    if (a < 0 && A.turn) {
      a = rows.findIndex((r) => rowTurnKey(r) === A.turn);
      if (a >= 0) { A.key = rows[a].key; A.share = 0; A.pre = null; }
    }
    if (a < 0) { this.anchor = null; return; }
    A.a = a;
    let sum = 0;
    for (let i = 0; i < a; i++) {
      const h = A.held.get(rows[i].key);
      if (h != null) slots[i] = h;
      sum += slots[i];
    }
    A.pre ??= Math.round(A.off - A.share * slots[a]);
    let c = A.pre - sum;
    for (let i = a - 1; i >= 0 && c !== 0; i--) {
      const h = Math.max(1, slots[i] + c);
      c -= h - slots[i];
      slots[i] = h;
    }
  }
  // The sessions start over (a pick, a session read again from the top): row keys are a
  // session's index and a turn's number, so a held place could match a turn in the new rows.
  dropAnchor() {
    if (this.anchor || this.anchorDue) this.fitKey = null;
    this.anchor = null;
    this.anchorDue = false;
  }
  // Why a held place is let go now (letGo), or null:
  // - a jump, which puts the view somewhere new;
  // - the person's scroll (a wheel event since the place was taken);
  // - the rows built and shaped, and the probe with nothing left above the anchor (the whole
  //   list, at the end).
  // Nothing else: no time limit. The probe ends, since each part is drawn in it for three
  // frames at most (probeDue), and while it goes on the place is held and costs a fraction of
  // a ms a frame. Let go any sooner, the measures still to come above the place would move it.
  holdDone() {
    const A = this.anchor;
    if (!A) return null;
    if (this.scrollTo || (this.toBottom && !A.end)) return "jump";
    if (!A.open && (this.wheelN ?? 0) > A.wheels) return "scroll";
    // The probe's word is for this place only from a walk made while it was held.
    if (this.rowJob || this.staleRows?.length || this.shapeLeft > 0 || this.probeFor !== A) return null;
    return this.probeLeft === 0 || (!A.end && this.probeAbove) ? "settled" : null;
  }
  // A held place let go: the rows above the anchor take the heights they have now. In this
  // frame the list goes back to the same place: the row at the top edge, at the same share of
  // its height (ui.js anchorPlan; its lift is taken away in the next frame). A jump puts the
  // view where it goes itself; a reader kept at the end is put at the end once more.
  letGo(why, cx) {
    const A = this.anchor;
    this.anchor = null;
    this.fitKey = null;
    if (A.end) { if (why !== "scroll" && this.follow) this.askEnd(); return; }
    if (why === "jump" || !this.rowsMemo?.length || !this.slotsMemo?.length) return;
    const at = placeAt(this.slotPre(this.slotsMemo), this.listOff ?? 0);
    const key = this.rowsMemo[at.i]?.key;
    const rows = this.rows();
    const slots = this.slotsMemo;
    // In the Chat this draw puts the row the reader looks at back at its px (stayPut), where the
    // lift below would show the place up to half the view off for a frame.
    if (this.stayDue(rows, slots) && this.rowIndex(this.stay.key) >= 0) return;
    const i = rows[at.i]?.key === key ? at.i : rows.findIndex((r) => r.key === key);
    if (i < 0) return;
    const pre = this.slotPre(slots);
    const room = Math.max(0, pre[slots.length] - this.listH);
    const want = Math.max(0, Math.min(pre[i] + at.share * slots[i], room));
    const p = anchorPlan(pre, want, Math.min(this.listOff ?? 0, room), this.listH);
    if (!p) return;
    if (p.end) { this.askEnd(); return; }
    if (p.lift || p.slot) { this.anchorLift = p.lift; this.anchorSlot = p.slot ?? null; this.fitKey = null; this.after(cx, 0, (cx) => cx.notify()); }
    this.ownAsk(p.j, p.how);
  }

  // Stick to the bottom, from what each frame draws (listItems; it may not change the view,
  // so it leaves a step for render and asks the 120 ms timer for a frame). The list's end
  // (the tail row) on screen is the bottom. The person scrolled when the top row moved with
  // the rows unchanged, outside the pane's own scrolls, or when a wheel event came (upAt and
  // downAt, by direction).
  // - Following, the end off screen: after a scroll up of theirs following stops; with new rows
  //   (content grew below, or the list was rebuilt for a new height) the view goes back down.
  //   The same rows with no scroll of theirs change nothing: the list got shorter for a frame,
  //   or the pane's own scroll put the end off screen.
  // - Not following, the end coming on screen just after a scroll down of theirs: following starts
  //   again. A reply growing meanwhile does not matter; the pane's own scrolls and a taller list
  //   never count.
  stickCheck(rows, prevShown, start) {
    const same = rows === this.stickRows;
    const prevStart = this.stickStart;
    // The frame's rows, start and wheel count are kept once the count is done (seen): a draw
    // stopped before it leaves them as they were, so the next frame counts the scroll.
    const seen = () => { this.stickRows = rows; this.stickStart = start; this.stickWheelN = this.wheelN ?? 0; this.stickAskN = this.askN ?? 0; };
    if (!rows.length) { seen(); return; }
    const now = Date.now();
    const busy = Boolean(this.scrollTo) || now < (this.scrollBusyUntil ?? 0);
    const moved = same && prevStart != null && start !== prevStart;
    const wheeled = (this.wheelN ?? 0) !== (this.stickWheelN ?? 0);
    // A scroll the pane asked for itself since the last frame (ownAsk) moved the list.
    const asked = (this.askN ?? 0) !== (this.stickAskN ?? 0);
    const pinning = this.toBottom || now < (this.pinningUntil ?? 0);
    const view = this.view === "pinned" || this.outlined();
    // On the way down to the end or a pin's landing, the top row moving is the pane's own.
    if (pinning) {
      seen();
      if (!view && this.bottomShown && !this.toBottom) this.pinningUntil = 0;
      return;
    }
    // A scroll of theirs with no wheel since the last frame (the list's own bar) moved the list
    // too, in every view, the outline and the Pinned view as well: the wheel counted its own
    // (listWheel). A scroll asked for or settling (busy), or one the pane asked for itself since
    // the last frame (asked), is the pane's own, and does not count.
    if (moved && !busy && !wheeled && !asked) this.readerMoved();
    seen();
    if (view) return;
    if (moved && !busy) this.scrolledBy(start < prevStart ? 1 : -1, now);
    const up = now - (this.upAt ?? 0) < 1000;
    const down = now - (this.downAt ?? 0) < 1000;
    let step = null;
    if (this.follow && !this.bottomShown) step = up ? "unstick" : same ? null : "repin";
    // Back at the end by scrolling down: the frame that brings the end on screen, or a wheel down
    // since the last frame with the end on screen, which a scroll up too small to take the end
    // off screen comes back by. Not a later frame with no wheel: a turn picked there stays picked.
    else if (!this.follow && this.bottomShown && (prevShown === false || wheeled) && !busy && down) step = "restick";
    if (step) { this.stickStep = step; this.stickyDue = true; }
  }
  // A wheel or trackpad scroll up stops following at once, so a reply that comes in during the
  // scroll does not pull the view back down. The frames catch it too (stickCheck), in case the
  // list keeps the event to itself.
  // The reader moved the list or left the view (a wheel, the rail, a pin, the outline, a search
  // step, a session switch): what a kept step or a card's scroll waits on is off.
  readerMoved() { this.readerMoves = (this.readerMoves ?? 0) + 1; }

  listWheel(e, cx) {
    const dy = Number(e?.delta?.y) || 0;
    if (!dy || this.openActive()) return;
    // A wheel asks for no draw: the 120 ms timer draws what the scroll changes (the day pill,
    // the sticky day, the rail), so it runs from here.
    if (cx?.timer) this.fastWake(cx);
    // A list that fits the pane (the spacer above it) does not scroll at all.
    if (this.rowsMemo?.[0]?.kind === "spacer") return;
    this.readerMoved();
    // The list has moved by it (trackOff): delta is in the window's px, the offset in the
    // list's, which Herdr scales by zoom. Where Herdr gives the offset, it has moved already.
    const pos = scrollPos(this.scroll);
    this.listOff = pos ? pos.off : (this.listOff ?? 0) - dy / this.zoom();
    this.wheelN = (this.wheelN ?? 0) + 1;
    // A step's ask that it drops is not owed to the next step (the landing, render).
    this.stepDue = null;
    // The reader's own scroll drops a jump still to come (one waiting for the rows or a card's
    // measures, asked again each frame): it would pull the view back from under the wheel.
    // A landing's own asks after it is taken check the count (wheels, render).
    this.scrollTo = null;
    if (this.view === "pinned") return;
    this.scrolledBy(dy, Date.now());
    this.scrollSeenAt = Date.now();
    if (dy > 0 && this.follow) { this.follow = false; this.toBottom = false; this.pinningUntil = 0; }
    // Just after the opening, parts above the end are still measured: a scroll up takes the
    // place on screen (takeAnchor), so measures above it move nothing, and takes it again at
    // each wheel while parts wait (the rows above the new top keep the heights they had).
    if (this.probeLeft > 0 && (this.openHold || this.anchor?.open) && !this.follow) {
      this.openHold = false;
      this.dropAnchor();
      const a = this.takeAnchor();
      if (a) { a.open = true; this.anchor = a; }
      this.fitKey = null;
    }
  }
  // The person's latest scroll, by direction (dy > 0 is up); the other direction is forgotten.
  scrolledBy(dy, now) {
    this.upAt = dy > 0 ? now : 0;
    this.downAt = dy > 0 ? 0 : now;
  }
  applyStick() {
    const step = this.stickStep;
    this.stickStep = null;
    if (!step || this.view === "pinned" || this.outlined()) return;
    // A read that came in before this frame may have asked for the bottom: dropped too.
    if (step === "unstick") { this.follow = false; this.toBottom = false; this.pinningUntil = 0; }
    else if (step === "repin" && this.follow) this.toBottom = true;
    else if (step === "restick" && !this.follow && !this.scrollTo) {
      // Back at the bottom by scrolling: follow again, with the newest turn selected; the view
      // is already there. Not with a scroll to a place to come: the frame that left the step had
      // none (stickCheck, busy), so a jump made since asked for it, and is the newer word.
      this.follow = true;
      this.unseen = false;
      this.selectNewest();
    }
  }

  jumpLatest(select = true) {
    // A jump wins over a press's pending open (OPEN_WAIT_MS), as a key does.
    this.openWait = null;
    this.follow = true;
    this.stickStep = null;
    this.unseen = false;
    if (select || !this.sel) this.selectNewest();
    // Latest wins over a jump still to come: the end is held from the next frame, also while
    // the rows reshape, where a pending jump would keep it waiting (render, bottomHeld). A
    // render Herdr stopped does not ask for the jump again either (renderWant).
    this.scrollTo = null;
    if (this.renderWant) this.renderWant.scrollTo = null;
    this.toBottom = true;
  }
  // The follow's own move to the newest turn, as a read brings one: no reader picked it, so a
  // Trajectory pane scrolled up away from its newest leaves it (syncSel).
  followNewest() {
    this.jumpLatest(true);
    this.selAuto = this.sel;
  }
  // Selects the newest turn of the rows there are. While rows are still being built over several
  // frames (a long session, a slow machine) those are the rows before them, or none yet, and the
  // build's end selects the newest (latestAfterBuild).
  selectNewest() {
    const keys = this.turnKeys(this.allRows());
    if (keys.length) this.sel = keys[keys.length - 1];
    if (this.rowJob) this.latestDue = { sel: this.sel };
  }
  // Selects the newest turn when the build that selectNewest found going is done, if the pane is
  // still following and nothing moved the selection meanwhile.
  latestAfterBuild() {
    const due = this.latestDue;
    if (!due) return;
    this.latestDue = null;
    if (!this.follow || this.sel !== due.sel) return;
    const keys = this.turnKeys(this.baseRows);
    if (keys.length) { this.sel = keys[keys.length - 1]; this.toBottom = true; }
    if (this.selAuto === due.sel) this.selAuto = this.sel;
  }

  // ---- the outline (o) ----
  // The outline shows in the list's own view; the Pinned view keeps its cards.
  outlined() { return this.outline && this.view !== "pinned"; }

  // o: one row per turn. It opens on the selected turn (the newest when nothing is selected)
  // and remembers where the list was, so Esc goes back there. In the Pinned view of the same
  // pane it shows all turns first; the Pinned column has no outline.
  setOutline(on) {
    if (this.pinnedPane) return false;
    if (on && this.outlined()) return true;
    if (!on) { if (this.outlined()) return this.leaveOutline(null); this.outline = false; return true; }
    if (this.view === "pinned") this.setView("all");
    if (this.selecting) this.endSelect();
    this.keysOpen = false;
    this.settingsOpen = false;
    this.outlineBack = { sel: this.sel, top: this.topKey, follow: Boolean(this.follow) };
    this.outline = true;
    this.pinResume = null;
    const keys = this.turnKeys(this.allRows());
    if (!this.sel || !keys.includes(this.sel)) {
      this.sel = keys[keys.length - 1] ?? null;
      this.toBottom = Boolean(this.sel);
    } else if (this.follow && this.sel === keys[keys.length - 1]) this.toBottom = true;
    else this.scrollTo = { key: this.sel, how: "center" };
    return true;
  }

  // Leaves the outline. With a turn (Enter, Space or a click on its row): the list with that
  // turn selected, open and its head at the top of the pane. Without one (Esc, o): the list
  // as it was when the outline opened.
  leaveOutline(key) {
    const back = this.outlineBack;
    this.outline = false;
    this.outlineBack = null;
    this.toBottom = false;
    if (key && this.findTurn(key)) {
      if (!this.open.has(key)) { this.open.add(key); this.makeCode(key); }
      this.sel = key;
      this.follow = false;
      this.scrollTo = { key, how: "head", until: Date.now() + 400 };
      return true;
    }
    if (back?.sel !== undefined) this.sel = back.sel;
    if (back?.follow) { this.follow = true; this.toBottom = true; return true; }
    this.follow = false;
    const k = back?.top && back.top !== "spacer" && back.top !== "gap" ? back.top : this.sel;
    if (k) this.scrollTo = { key: k, how: back?.top ? "land" : "center", or: this.sel ? [this.sel] : [], until: Date.now() + 400 };
    return true;
  }

  // A press on a closed turn: selected now, opened after OPEN_WAIT_MS unless something else
  // comes first: a second press (on_mouse_down with a click count over 1), a drag
  // (holdForSelect), any key (key), a jump (a rail click, latest, Show earlier or Show later,
  // a press on the cut's note, a pin's return, a turn picked in the Trajectory), or a search
  // starting. A press on another closed turn meanwhile opens the first one straight away, so no
  // open is lost. A turn a search hides by then is not opened.
  openAfterPress(key, cx) {
    const w = this.openWait;
    if (w && w.key !== key) { this.openWait = null; if (this.mayOpen(w)) this.toggle(w.key, cx); }
    this.sel = key;
    this.follow = false;
    const gen = (this.openGen = (this.openGen ?? 0) + 1);
    this.openWait = { key, gen, filtering: Boolean(this.filtering) };
    this.after(cx, OPEN_WAIT_MS, (cx) => {
      const w = this.openWait;
      if (w?.gen !== gen) return;
      this.openWait = null;
      // w.key: the turn's key now (a trim since the press moved it, shiftKeys).
      if (this.mayOpen(w)) this.toggle(w.key, cx);
    });
    cx.notify();
  }
  // Whether a pending open still applies: the turn is closed and on the list, and no search
  // started since the press (a press in the search field or its button takes no key here).
  mayOpen(w) {
    if (this.open.has(w.key) || !this.findTurn(w.key)) return false;
    if (this.filtering && !w.filtering) return false;
    return this.rows().some((r) => r.key === w.key);
  }

  toggle(key, cx) {
    if (this.open.has(key)) {
      this.open.delete(key);
      this.dropCode(`${key}:`);
      if (this.selecting === key) this.endSelect();
    } else {
      this.open.add(key);
      this.makeCode(key);
    }
    this.sel = key;
    this.follow = false;
    // Opening shows the whole card when it fits (seen drawn: its chips and buttons were
    // left under the footer); closing keeps the row in view. Opening waits for the card's
    // parts to be measured (until), as a return to a pin does: worked out from estimates,
    // the view landed and then moved again as the measures came in (issue 131).
    this.scrollTo = this.open.has(key) ? { key, how: "card", opened: true, until: Date.now() + 400 } : { key, how: "top" };
    cx.notify();
  }

  // Whether the formatted reply can be selected: before Herdr 0.1.13 its Markdown view drew
  // a selection over the text, which hid it.
  replySelectable() {
    if (this.selectableMemo == null) {
      try { this.selectableMemo = atLeast(updates().app.version, "0.1.13"); } catch { this.selectableMemo = false; }
    }
    return this.selectableMemo;
  }

  // Select view: the reply as its exact Markdown source in a read-only editor. Opens the turn
  // if needed. It also works before Herdr 0.1.13, where the formatted reply cannot be selected.
  toggleSelect(key, cx) {
    if (this.selecting === key) { this.endSelect(); cx.notify(); return; }
    this.endSelect();
    const turn = this.findTurn(key);
    const text = turn ? this.replyText(turn) : "";
    if (!text) { this.say("No reply to select", "alert", cx); return; }
    let st = false;
    try {
      st = EditorState.new({
        language: "markdown", value: text.slice(0, SELECT_CHARS), readonly: true, line_numbers: false, folding: false,
        soft_wrap: true, font_family: settings().font_family, font_size: 12.5,
      });
    } catch (e) {
      console.log(`agent-threads: no editor for select: ${e?.message ?? e}`);
    }
    if (!st) { this.say("Could not open the reply for selecting", "alert", cx); return; }
    this.watchEditor(st);
    this.selEditor = { key, st, text };
    this.selecting = key;
    if (!this.open.has(key)) this.toggle(key, cx);
    this.sel = key;
    this.follow = false;
    this.scrollTo = { key: `sx:${key}`, how: "top" };
    cx.notify();
  }
  // Whether the panel itself holds the keyboard (not one of its editors), or null.
  panelFocused() { try { return Boolean(this.h.is_focused()); } catch { return null; } }
  endSelect() {
    if (this.selEditor?.st && this.focusedEd === this.selEditor.st) this.focusedEd = null;
    if (this.selEditor?.st) this.selEditor.st.release();
    this.selEditor = null;
    this.selecting = null;
    // The keyboard comes back to the pane unless a code editor has it.
    if (!this.focusedEd) this.editorFocused = false;
  }
  // Notes while one of the pane's editors (Select view, code blocks) has the keyboard, so
  // nothing takes it back mid-selection.
  watchEditor(st) {
    try {
      const n = (this.focusEvents ??= { focus: 0, blur: 0 });
      // focusedEd: which editor has it, so letting go of another one leaves the keyboard be.
      st.on("focus", () => { this.editorFocused = true; this.focusedEd = st; n.focus++; });
      st.on("blur", () => { this.editorFocused = false; if (this.focusedEd === st) this.focusedEd = null; n.blur++; });
    } catch (e) {
      console.log(`agent-threads: editor focus events: ${e?.message ?? e}`);
    }
  }

  // Makes the editors expanded() found missing or stale, outside the draw.
  // ---- pasted images ----
  // A turn's images are decoded when it is first drawn (a row with thumbnails, or an open
  // card), one prompt at a time, so the first read of a big transcript never waits on them.
  wantImages(turn, key) {
    const u = turn.imgLine;
    if (!u || !turn.images?.length) return;
    this.imgs ??= new Map();
    // A prompt on another machine is asked for again once its session server answers, and
    // one with an image that may still load (imgAgain) once its wait is over.
    const was = this.imgs.get(u);
    if (was && !(was.st === "remote" && serverOn(was.on)) && !this.imgAgain(was)) return;
    const s = this.sessions[Number(String(key).split(":")[0])];
    const sid = idOf(s?.file).replace(/[^0-9A-Za-z_-]/g, "");
    if (!s?.file || !sid) { this.imgs.set(u, { st: "err" }); return; }
    if (s.on) {
      // A session on another machine: its images come through that machine's session server
      // into this computer's cache. With no server there (no Node), the tile says where it is.
      if (!serverOn(s.on) || !IMG_SERVED.includes(harnessOfFile(s.file))) { this.imgs.set(u, { st: "remote", on: s.on }); return; }
      // The images a try before this one loaded stay on their tiles meanwhile.
      this.imgs.set(u, { st: "wait", on: s.on, ...(was?.files?.length ? { files: was.files } : {}) });
      (this.imgDueOn ??= []).push({ u, file: s.file, sid, on: s.on, n: turn.images.length, tries: was?.tries ?? 0 });
      return;
    }
    this.imgs.set(u, { st: "wait" });
    (this.imgDue ??= []).push({ u, file: s.file, sid });
  }

  // Whether a remote prompt with an image that did not load (all of them: st "fail"; some:
  // miss) is asked for again now: its machine's server answers, its wait is over, and it has
  // tries left.
  imgAgain(e) {
    return (e.st === "fail" || e.miss?.length > 0) && (e.tries ?? 0) < IMG_TRIES && serverOn(e.on) && Date.now() - e.at >= imgWait(e.tries);
  }

  // The follow loop saw machine on's session server answering (up) or not. The first time it
  // answers after it did not, a pane with a tile that waits on it draws ("not shown yet", or an
  // image to try again whose wait ended while the machine was silent), so the tile's images
  // are asked for again: a finished session draws nothing by itself.
  srvSeen(cx, on, up) {
    const back = up && this.srvLost === on;
    this.srvLost = up ? null : on;
    const waits = (e) => e.on === on && (e.st === "remote" || ((e.st === "fail" || e.miss?.length > 0) && (e.tries ?? 0) < IMG_TRIES));
    if (!back || ![...(this.imgs?.values() ?? [])].some(waits)) return;
    this.imgVer = (this.imgVer ?? 0) + 1;
    cx.notify();
  }

  // A remote prompt's images (job.on): the ones already in the cache, then each other one
  // page by page from the machine's session server (remote.js fetchImages). What the pane
  // keeps of it:
  //   ok      at least one image is here (files); miss names the ones to try again
  //   err     none is here and none will be (the tile is the plain icon, as on this computer)
  //   fail    none is here, and they are tried again (at, tries)
  //   remote  the machine stopped answering: asked again once its server answers
  async remoteImages(job) {
    const root = `${appHome()}/${IMG_DIR}`;
    const dir = imageFolder(job.on, job.sid);
    // One token for the pane, so a load tried again writes over the part its last try left.
    this.imgToken ??= Math.random().toString(36).slice(2, 10) || "0";
    const token = this.imgToken;
    const addr = serverAddr(job.file);
    const r = await fetchImages({
      u: job.u, count: job.n,
      have: () => exec("sh", [SCRIPT("imagecache.sh"), "have", root, dir, job.u, String(job.n)]),
      // A machine a call before this one found gone is not asked: rpcOn would wait out the
      // exec's time once for each prompt in the queue.
      ask: (i, at) => (serverOn(job.on) ? rpcOn(job.on, "image", { ...addr, u: job.u, i, at }) : Promise.reject(new Error(`No session server on ${job.on}`))),
      put: (name, at, of, args) => exec("sh", [SCRIPT("imagecache.sh"), "part", root, dir, name, token, String(at), String(of), ...args]),
    });
    const files = r.files.map((x) => (x.gone ? x : { i: x.i, path: `${IMG_DIR}/${dir}/${x.file}`, w: x.w, h: x.h }));
    if (!r.fail.length) return { st: files.length ? "ok" : "err", files, on: job.on };
    if (r.lost && !files.length) return { st: "remote", on: job.on };
    return { st: files.length ? "ok" : "fail", files, miss: r.fail, on: job.on, at: Date.now(), tries: (job.tries ?? 0) + (r.lost ? 0 : 1) };
  }

  // A local prompt's images, decoded by image.sh into the cache.
  async localImages(job) {
    const r = await exec("sh", [SCRIPT("image.sh"), job.file, job.u, `${appHome()}/${IMG_DIR}`, job.sid, harnessOfFile(job.file)]);
    if (r.code !== 0) return { st: "err" };
    // A Pi paste whose temp file is gone: the card says so instead of showing an image.
    const files = imageLines(r.stdout).filter((x) => x.file || x.gone).map((x) => (x.gone ? x : { i: x.i, path: `${IMG_DIR}/${job.sid}/${x.file}`, w: x.w, h: x.h }));
    return files.length ? { st: "ok", files } : { st: "err" };
  }

  // Two queues, one prompt at a time each: this computer's (image.sh) and the other machines'
  // (the session server), so a slow or silent machine never holds up a local prompt's images.
  flushImages(cx) {
    this.imgLane(cx, "imgDue", "imgBusy");
    this.imgLane(cx, "imgDueOn", "imgBusyOn");
  }

  imgLane(cx, due, busy) {
    if (this[busy] || !this[due]?.length) return;
    // The timer is asked for before the decode is marked as running, as in flushCalls: a render
    // Herdr stopped between the two left the mark with no timer to clear it.
    this.after(cx, 0, (cx) => {
      const job = this[due].shift();
      if (!job) { this[busy] = false; return; }
      cx.spawn(async (cx) => {
        let e;
        try { e = job.on ? await this.remoteImages(job) : await this.localImages(job); }
        catch { e = job.on ? { st: "fail", on: job.on, at: Date.now(), tries: (job.tries ?? 0) + 1 } : { st: "err" }; }
        // Closed while the load ran (forget), as in flushCalls.
        if (this.forgotten) return;
        this.imgs.set(job.u, e);
        this[busy] = false;
        this.imgVer = (this.imgVer ?? 0) + 1;
        // An image to try again: the pane draws when its wait is over, so the try does not
        // depend on something else drawing it (a finished session draws nothing by itself).
        if (e.at && (e.tries ?? 0) < IMG_TRIES) this.after(cx, imgWait(e.tries) + 50, (cx) => { this.imgVer = (this.imgVer ?? 0) + 1; cx.notify(); });
        cx.notify();
      });
    });
    this[busy] = true;
  }

  // The decoded file for a turn's image i ({path, w, h}), or null; whether its file is gone;
  // and the state.
  imgFile(turn, i) { return this.imgs?.get(turn.imgLine)?.files?.find((f) => f.i === i && !f.gone) ?? null; }
  imgGone(turn, i) { return Boolean(this.imgs?.get(turn.imgLine)?.files?.some((f) => f.i === i && f.gone)); }
  imgState(turn) { return this.imgs?.get(turn.imgLine)?.st ?? "wait"; }
  // What the tile of image i says while it has no image, for a prompt on another machine, or
  // null: while it loads, when it could not be loaded (and may be tried again), and when the
  // machine has no session server. An image that will never load has the plain icon.
  imgNote(turn, i) {
    const e = this.imgs?.get(turn.imgLine);
    if (!e?.on || e.files?.some((f) => f.i === i)) return null;
    if (e.st === "wait") return `Loading from ${e.on}`;
    if (e.st === "fail" || e.miss?.includes(i)) return `Image on ${e.on} could not be loaded`;
    return e.st === "remote" ? `Image on ${e.on}, not shown yet` : null;
  }

  // The tiles over a message (ui.js tileRow): the images that fit, then "+N". Each opens the
  // review at its image.
  tileLayout(turn) { return tileRow(turn.images.map((_, i) => this.imgFile(turn, i)), this.width, this.prefs.textSize, this.chars()); }
  thumbStrip(t, turn, key) {
    this.wantImages(turn, key);
    const L = this.tileLayout(turn);
    return h_flex().h(L.size).gap(TILE_GAP).justify_end().items_center().min_w(0)
      .children(L.tiles.map(({ i, w }) => {
        const f = this.imgFile(turn, i);
        const note = f ? null : this.imgNote(turn, i);
        return div().flex_none().w(w).h(L.size).rounded(10).overflow_hidden().border_1().border_color(t.border).bg(t.background)
          .when(Boolean(f), (el) => el.child(image(f.path).size_full()))
          .when(!f && !note, (el) => el.flex().items_center().justify_center().child(svg(ICON("image")).size(16).text_color(t.dim)))
          .when(!f && Boolean(note), (el) => el.flex().flex_col().items_center().justify_center().gap(2).px(4)
            .child(svg(ICON("image")).size(14).text_color(t.dim))
            .child(div().text_size(9).text_color(t.dim).text_center().child(note)));
      }))
      .when(L.more > 0, (el) => el.child(div().flex_none().w(44).h(L.size).rounded(10).border_1().border_color(t.border).flex().items_center().justify_center()
        .text_size(12).text_color(t.muted).child(`+${L.more}`)));
  }

  // The image a press on a row of tiles landed on, or the first one. The tiles sit on the
  // right of the card's text width. With strict, a press that misses the tiles gives null.
  tileAt(turn, strict = false) {
    const L = this.tileLayout(turn);
    const x = this.pressX;
    const w = this.bodyW ?? this.width;
    if (x == null || !(w > 0)) return L.tiles[0]?.i ?? 0;
    const left = w - ROW.PAD_X - L.width;
    const hit = L.tiles.find((c) => x >= left + c.x && x < left + c.x + c.w);
    if (hit) return hit.i;
    if (x >= left + L.width - 44 && (!strict || x < left + L.width) && L.more) return L.tiles.length;
    return strict ? null : L.tiles[0]?.i ?? 0;
  }

  flushCode(cx) {
    // The cut of a running turn's answer goes once it runs no more, and its editors with it,
    // unless the turn is open.
    if (this.cutKept && !this.runs(this.cutKept.key)) this.cutKept = null;
    for (const k of this.liveCode ?? []) if (!this.runs(k)) (this.codeDue ??= new Set()).add(k);
    if (!this.codeDue?.size || this.codeTick) return;
    // The timer is asked for before it is marked as asked for, as in flushCalls: a render Herdr
    // stopped between the two left the mark with no timer to clear it.
    this.after(cx, 0, (cx) => {
      this.codeTick = false;
      const keys = [...this.codeDue];
      this.codeDue.clear();
      for (const k of keys) {
        const live = this.runs(k);
        if (this.open.has(k) || (live && this.liveCode?.has(k))) this.makeCode(k);
        else if (this.liveCode?.has(k)) this.dropCode(`${k}:`);
        if (!live) this.liveCode?.delete(k);
      }
      // Keys that wait for the end of a read (makeCode) ask for no frame: the next draw, or the
      // 1 s timer, asks again.
      if (this.codeDue.size < keys.length) cx.notify();
    });
    this.codeTick = true;
  }

  // Releases the code editors whose key starts with prefix (all of them when no prefix).
  dropCode(prefix = "") {
    for (const [k, c] of this.code ?? []) if (k.startsWith(prefix)) { this.letGoEditor(c); this.code.delete(k); }
  }
  // A code editor released: the keyboard comes back to the pane only if that editor had it.
  letGoEditor(c) {
    if (!c?.st) return;
    if (this.focusedEd === c.st) { this.editorFocused = false; this.focusedEd = null; }
    c.st.release();
  }

  // A code block with no editor (one that failed to start): its lines, wrapped, in the box.
  // In the image viewer, outside the list (scroll), a taller block scrolls down inside.
  plainCode(t, id, text, mono, scroll = false) {
    return v_flex().id(id).size_full().px(8).py(6).text_size(12).font_family(mono).text_color(t.muted)
      .when(scroll, (el) => el.overflow_y_scroll())
      .children(text.split("\n").map((l) => div().w_full().min_h(CODE_LINE).line_height(`${CODE_LINE}px`).child(l || " ")));
  }
  // The quiet line under a code block or a tool's output whose rest is hidden: Show all and
  // its count, or Show less. It is its own list item, so the list's item click takes it.
  showAllRow(t, text, icon) {
    return h_flex().mt(4).h(SHOW_ALL_H - 4).gap(4).items_center().text_size(12).text_color(t.accent)
      .child(text).child(svg(ICON(icon)).size(12));
  }
  // Characters on one row of a tool's output: the column less the box's indent, padding and
  // border, and the editor's own inset, at 11.5 px mono.
  outPer() { return Math.max(8, Math.floor((this.prose() - 18 - 20 - 2 - 10) / (11.5 * MONO_EM))); }

  // Read-only editors that colour an opened call's output (outLang), by session file and call
  // id. render() asks for the missing ones (syncOutEditors) and a timer makes them, since an
  // editor cannot be made while drawing; editors for outputs no longer open are released.
  outLangOf(r) {
    const c = this.callEntry(r.si, r.id);
    return c?.out ? outLang(c.out, c.input, toolKind(r.name)) : null;
  }
  outKey(r) { return this.callKey(this.sessions[r.si], r.id); }
  outEditorFor(r) {
    const e = this.outEds?.get(this.outKey(r));
    const c = this.callEntry(r.si, r.id);
    return e && c && e.text === c.out ? e.st || null : null;
  }
  syncOutEditors(cx) {
    const eds = (this.outEds ??= new Map());
    const want = new Map();
    for (const r of this.rowsMemo ?? []) {
      if (r.kind !== "cout" || !r.box.lines.length) continue;
      const lang = this.outLangOf(r);
      if (lang) want.set(this.outKey(r), { lang, text: this.callEntry(r.si, r.id).out });
    }
    let missing = false;
    for (const [k, e] of eds) {
      const w = want.get(k);
      if (!w || w.text !== e.text) { if (e.st) e.st.release(); eds.delete(k); }
    }
    for (const k of want.keys()) if (!eds.has(k)) missing = true;
    if (!missing || this.outNext) return;
    // The timer is asked for before it is marked as asked for, as in flushCalls: a render Herdr
    // stopped between the two left the mark with no timer to clear it.
    this.after(cx, 0, (cx) => {
      this.outNext = false;
      // A refusal since the timer was asked for let go of the editors: none is made again.
      if (this.outEds !== eds || this.refusedNow()) return;
      const t = theme();
      for (const [k, w] of want) {
        if (eds.has(k)) continue;
        let st = false;
        try {
          st = EditorState.new({
            language: w.lang, value: w.text.split("\n").slice(0, OUT.MAX).map((l) => this.short(l.replace(/\t/g, "    ").slice(0, OUT.CHARS))).join("\n"),
            readonly: true, line_numbers: false, folding: false, soft_wrap: true,
            font_family: settings().font_family, font_size: 11.5, syntax: this.syntaxColors(t),
          });
        } catch (e) {
          console.log(`agent-threads: no editor for ${w.lang} output: ${e?.message ?? e}`);
        }
        if (st) this.watchEditor(st);
        eds.set(k, { st, text: w.text });
      }
      cx.notify();
    });
    this.outNext = true;
  }
  syntaxColors(t) {
    return {
      keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
      constant: t.ansi6, boolean: t.ansi1, operator: t.muted, punctuation: t.dim, variable: t.foreground, "string.escape": t.ansi6,
    };
  }

  // Read-only editors for an open turn's code blocks. An editor is made again when its
  // block's text changed (a running turn's interim reply, a replaced file), and editors
  // for blocks the reply no longer has are released.
  makeCode(key) {
    // In the middle of a read the answer can be half there: its editors wait for the end
    // (flushCode), also when a click opens the turn.
    if (this.midRead(key)) { (this.codeDue ??= new Set()).add(key); return; }
    const turn = this.findTurn(key);
    if (!turn) return;
    const t = theme();
    const segs = segments(this.replyText(turn));
    for (const [k, c] of this.code) {
      if (!k.startsWith(`${key}:`)) continue;
      const seg = segs[Number(k.slice(key.length + 1))];
      if (seg?.kind !== "code" || seg.text !== c.text) { if (c.st) c.st.release(); this.code.delete(k); }
    }
    segs.forEach((seg, i) => {
      if (seg.kind !== "code" || this.code.has(`${key}:${i}`)) return;
      let st = false;
      try {
        st = EditorState.new({
          language: langFor(seg.lang), value: seg.text, readonly: true, line_numbers: false, folding: false, soft_wrap: true,
          font_family: settings().font_family, font_size: 12,
          syntax: {
            keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
            constant: t.ansi6, boolean: t.ansi1, operator: t.muted, punctuation: t.dim, variable: t.foreground, "string.escape": t.ansi6,
          },
        });
      } catch (e) {
        // A highlighter that fails shows the block as plain text.
        console.log(`agent-threads: no editor for ${seg.lang || "plain"}: ${e?.message ?? e}`);
      }
      if (st) this.watchEditor(st);
      this.code.set(`${key}:${i}`, { st, text: seg.text });
      if (this.debug) (this.codeInfo ??= new Map()).set(`${key}:${i}`, `${seg.lang || "-"}>${langFor(seg.lang)}:${st ? "editor" : "plain"}`);
    });
  }

  // Copy reply, a code block's Copy, Copy path. A clipboard write that throws says so and
  // marks nothing copied. quiet: no toast; the button says "Copied" in its own place.
  copy(text, id, label, cx, quiet = false) {
    try {
      cx.write_to_clipboard(text);
    } catch (e) {
      console.log(`agent-threads: clipboard write failed: ${e?.message ?? e}`);
      this.copied = null;
      this.say("Couldn't copy", "circle-x", cx);
      return false;
    }
    this.clipAtPress = null;
    const at = quiet ? Date.now() + Math.random() : this.say(label, "check", cx);
    this.copied = { id, at };
    if (quiet) this.after(cx, 2000, (cx) => { if (this.copied?.at === at) { this.copied = null; cx.notify(); } });
    return true;
  }

  // A toast above the footer for ms (2 s by default). Returns its time, which names it. Its
  // tone (info, done, notice, error: ui.js toastStyle) is the icon's unless one is given:
  // notice for what could not be done.
  say(text, icon, cx, ms = 2000, tone = null) {
    const at = Date.now() + Math.random();
    this.toast = { text, icon, at, tone: tone ?? toastTone(icon) };
    this.after(cx, ms, (cx) => {
      if (this.copied?.at === at) this.copied = null;
      if (this.toast?.at === at) this.toast = null;
      cx.notify();
    });
    cx.notify();
    return at;
  }

  copyReply(key, cx) {
    const turn = this.findTurn(key);
    // Only a turn the list shows: a selection left on a hidden turn copies nothing.
    if (!turn || !this.turnKeys(this.allRows()).includes(key)) return;
    const text = this.replyText(turn);
    if (!text) return;
    this.copy(text, `reply:${key}`, `Reply copied · ${text.length.toLocaleString()} chars, Markdown`, cx);
  }

  // The copy icon under a message: the prompt as the person wrote it.
  copyPrompt(key, cx) {
    const turn = this.findTurn(key);
    if (!turn || !this.turnKeys(this.allRows()).includes(key)) return;
    const text = turn.prompt ?? "";
    if (!text) return;
    this.copy(text, `prompt:${key}`, `Prompt copied · ${text.length.toLocaleString()} chars`, cx);
  }

  // ---- quoting a reply into the terminal (the one write: RECIPE.md, How it behaves) ----

  // What is quoted for the turn: in Select view, or after ⌘C on the formatted reply, what ⌘C
  // copied, only when it is part of this reply, or of a turn on screen (copiedPart), so text
  // from anywhere else is never pasted; otherwise the whole reply as Markdown source.
  // { text, source, from } or { refuse, source, why }: from is the turn the copied text came
  // from, when it is another one. In Select view a press means the highlight, so it never
  // falls back to the whole reply: when the clipboard holds nothing from the pane, the quote
  // says how instead.
  quoteSource(key, cx) {
    const turn = key ? this.findTurn(key) : null;
    const reply = turn && this.turnKeys(this.allRows()).includes(key) ? this.replyText(turn) : "";
    if (!reply) return { refuse: "No reply to quote." };
    if (this.selecting === key) {
      // Herdr 0.1.16 and later: the editor's highlight itself, with no ⌘C first.
      const lit = this.highlight();
      if (lit?.trim()) return { text: lit, source: "selection", how: "editor" };
      const clip = readClip(cx);
      if (clip.trim() && inReply(clip, reply)) return { text: clip, source: "selection", how: "clipboard" };
      // ⌘C on the formatted text of another turn on screen, Select view still open here.
      const part = this.copiedPart(cx);
      if (part) return { text: part.text, source: "selection", how: "clipboard", from: part.key };
      const say = lit != null ? `Nothing highlighted: select text, then ${this.quoteKey}` : `Couldn't read the highlight, press ⌘C then ${this.quoteKey}`;
      return { refuse: say, source: "selection", why: clip.trim() ? "notInReply" : "empty" };
    }
    const part = this.copiedPart(cx);
    if (part?.key === key) return { text: part.text, source: "selection" };
    return { text: reply, source: "reply" };
  }

  // After ⌘C in Select view, once the editor's copy has run: when the clipboard holds text
  // from this reply or another turn on screen, a toast says q quotes it. Never the text itself in the record.
  sawCopy(key, cx) {
    this.after(cx, 60, (cx) => {
      if (this.selecting !== key) return;
      const turn = this.findTurn(key);
      const clip = readClip(cx);
      const ok = Boolean(turn && clip.trim() && (inReply(clip, this.replyText(turn)) || this.copiedPart(cx)));
      this.selectCopy = { at: Date.now(), ok, chars: clip.length };
      if (ok) {
        const words = clip.trim().split(/\s+/).length;
        this.say(`Copied ${plural(words, "word")} · ${this.quoteKey} quotes ${words === 1 ? "it" : "them"}`, "copy", cx, 2500);
      }
      cx.notify();
    });
  }

  // ---- what ⌘C copied from the formatted reply ----
  // A mod cannot read a highlight, and it never sees ⌘C once Herdr's copy action has handled
  // it. So the clipboard is noted at each press in the list: text that arrived after the press
  // and comes from an open reply is what ⌘C copied, and q quotes it.
  // How far the pointer has gone from the press while it is held, in window px. The list's
  // click arrives on the release, so a drag that selected text arrives as a click too; that
  // click ends the press (click), and a move after it changes nothing here.
  notePointer(at, cx) {
    if (!this.pressAt || !at) return;
    this.pressMoved = Math.max(this.pressMoved ?? 0, Math.hypot(at.x - this.pressAt.x, at.y - this.pressAt.y));
    if (cx && this.selectGesture()) { this.holdForSelect(); this.liftFill(this.sel, cx); }
  }
  // Selecting text is reading: following stops, as a click on a turn stops it (toggle). Left on,
  // the newest reply growing during the drag, or a new turn, pulled the view to the bottom and
  // carried the text under the pointer off the top of the pane (issue 131). Scrolling back down
  // to the end follows again (stickCheck).
  // A press that becomes a selection also keeps closed the turn an earlier press was about
  // to open (OPEN_WAIT_MS).
  holdForSelect() {
    this.openWait = null;
    if (!this.follow && !this.toBottom) return;
    // A scroll to the bottom a frame already queued (16 ms, below) checks this and does not run.
    // A count, not a time: a clock that steps back, or a hold in the same millisecond as the
    // request, would drop a later request.
    this.holds = (this.holds ?? 0) + 1;
    this.follow = false;
    this.toBottom = false;
    this.pinningUntil = 0;
    this.stickStep = null;
  }
  // Herdr paints a text selection under the text in the theme's selection colour, which a
  // mod cannot change. On the selected turn's fill it is hard to see (graphite: #394454 on
  // the fill is 1.4:1, on the background 1.8:1, as in a terminal; paper: 1.2:1 and 1.4:1). So
  // while you select text in a turn, its card drops the fill and keeps the bar on the left,
  // until a click that does not move or a key that moves on.
  liftFill(key, cx) {
    if (!key || this.textSel === key || !this.replySelectable()) return;
    this.textSel = key;
    cx?.notify();
  }
  // A press that moved more than DRAG_SLOP design px before its release, or a double or
  // triple press (a word or a paragraph selected), is a selection, not a click.
  selectGesture() {
    return (this.pressMoved ?? 0) > DRAG_SLOP * this.zoom() || (this.pressCount ?? 1) > 1;
  }

  notePress(cx) {
    this.clipBefore = this.clipAtPress;
    this.clipAtPress = readClip(cx);
  }
  // { key, text } when the clipboard holds text copied since the last press from the reply
  // or message of the selected turn, an open turn or a turn on screen, or null. A drag's
  // release often lands on another turn's item, which then is the selected one (click).
  copiedPart(cx) {
    if (this.clipAtPress == null || !this.replySelectable()) return null;
    const clip = readClip(cx);
    if (!clip.trim() || clip === this.clipAtPress) return null;
    const keys = [...new Set([this.sel, ...this.open, ...this.screenTurns()])].filter(Boolean);
    const key = keys.find((k) => {
      const turn = /^\d+:\d+$/.test(k) ? this.findTurn(k) : null;
      return turn && (inReply(clip, this.replyText(turn)) || inReply(clip, updatesText(turn)) || inReply(clip, turn.prompt ?? ""));
    });
    return key ? { key, text: clip } : null;
  }
  // The turns with an item in the range the list drew last, top to bottom.
  screenTurns() {
    const rows = this.rowsMemo ?? [];
    const [a, b] = this.viewRange ?? [0, 0];
    const out = [];
    for (let i = a; i < Math.min(b, rows.length); i++) {
      const k = rowTurnKey(rows[i]);
      if (k && !out.includes(k)) out.push(k);
    }
    return out;
  }
  // ⌘ released: the one moment after ⌘C that reaches the panel. Says once that q quotes it.
  cmdUp(e, cx) {
    if (e?.modifiers?.platform) return;
    if (this.selecting) {
      const clip = readClip(cx);
      if (clip !== this.toldPart) { this.toldPart = clip; this.sawCopy(this.selecting, cx); }
      return;
    }
    this.after(cx, 60, (cx) => {
      const part = this.copiedPart(cx);
      if (!part || part.text === this.toldPart) return;
      this.toldPart = part.text;
      this.sel = part.key;
      const words = part.text.trim().split(/\s+/).length;
      this.say(`Copied ${plural(words, "word")} · ${this.quoteKey} quotes ${words === 1 ? "it" : "them"}`, "copy", cx, 2500);
      cx.notify();
    });
  }

  // A quote press (the quote key, the Quote button, or debugQuote in tests). Returns false
  // when it did nothing, so the key can reach Herdr. Key repeat is ignored by the caller,
  // and a second press within 1 s, or while the last one is still being checked, does nothing.
  quote(cx, via, button = null) {
    if (this.settingsOpen || this.choosing) return false;
    // The turn a press is for (a button's, the one in Select view, the selected one), and the
    // turn quoted from: without a button, the turn ⌘C copied from when it is another one.
    const target = button ?? this.selecting ?? this.sel;
    const key = button ?? this.selecting ?? this.copiedPart(cx)?.key ?? this.sel;
    const at = Date.now();
    // One quote at a time: while a press waits on hc get, the next press does nothing.
    if (this.quoting || (this.quoteAt && at - this.quoteAt < 1000)) return true;
    this.quoteAt = at;
    // Select view: a mod cannot read the editor's selection or make it copy (EditorState has
    // no selection; window.dispatch_action and cx.bind_keys reach only the shell's own named
    // actions, never the editor's input::Copy). So ⌘C copies the highlight and q quotes
    // what it copied.
    const k = this.quoteKey;
    const q = this.quoteSource(key, cx);
    // Text copied from a turn other than the one the press is for: the toast names it ("from #12").
    const fromKey = q.from ?? key;
    const fromT = !q.refuse && fromKey && fromKey !== target ? this.findTurn(fromKey) : null;
    const fromTurn = fromT?.n ?? null;
    const from = fromT ? ` from #${this.no(fromT)}` : "";
    // Kept for the debug report and, with no text in it, in shared("threads.lastQuote") on
    // every build, so a quote that went wrong can be told apart afterwards.
    const record = (x) => {
      this.lastQuote = { at, via, terminal: this.terminal, selectView: this.selecting === key, copiedInSelect: this.selectCopy ?? null, fromTurn, ...x };
      try { setShared("threads.lastQuote", this.lastQuote); } catch { /* the report still has it */ }
    };
    const out = q.refuse ? null : quoteText(q.text);
    if (!out) {
      record({ source: q.source ?? null, gate: q.why ? "nohighlight" : q.refuse ? "nothing" : "empty", why: q.why ?? null, pasted: false, toast: q.refuse ?? null });
      this.say(q.refuse ?? "No reply to quote.", "alert", cx, q.why ? 3500 : undefined);
      cx.notify();
      return true;
    }
    const t4 = this.terminal;
    const remote = t4.includes("/");
    const mine = { at, moves: this.readerMoves ?? 0, focus: focusedOn(), clip: readClip(cx), copied: false, left: false, newer: false };
    this.quoting = mine;
    // Whether the reader has gone on to something else since the press: moved in this pane, put
    // the keyboard in a terminal (also when it has left again by a later look), or copied
    // something (newer). A paste would then land in what they are doing now. Looked at every
    // 250 ms while the answer is out, and once it is in.
    const left = (cx) => {
      const f = focusedOn();
      if (readClip(cx) !== mine.clip) mine.newer = true;
      if (mine.newer || (f && f !== mine.focus) || (this.readerMoves ?? 0) !== mine.moves || this.terminal !== t4) mine.left = true;
      mine.focus = f;
      return mine.left;
    };
    const base = (gate) => ({ source: q.source, how: q.how ?? null, lines: out.lines, capped: out.capped, cut: out.cut, chars: out.text.length, gate });
    // The end of a press that pastes nothing: the quote is copied and the toast says why.
    const copyOnly = (why, cx) => {
      this.quoting = null;
      // Not over something the reader copied since the press, and not twice.
      if (!mine.copied && !mine.newer) cx.write_to_clipboard(out.text);
      this.clipAtPress = null;
      const agent = this.agent();
      const text = {
        blocked: `${agent.short} is waiting on a prompt in ${t4}. Quote copied.`, shell: `${t4} is at a shell. Quote copied.`,
        other: `${t4} is not running ${agent.cmd}. Quote copied.`, closed: `${t4} is closed. Quote copied.`,
        exited: `${agent.cmd} exited in ${t4}. Quote copied.`, moved: `${t4} is in another tab. Quote copied.`,
        nopane: "No terminal for this pane. Quote copied.", noanswer: `${t4} did not answer. Quote copied.`,
        left: mine.newer ? `${t4} was slow to answer. Not quoted: you copied something else.` : `${t4} was slow to answer. Quote copied, not pasted.`,
      }[why] ?? "Quote copied.";
      record({ ...base(why), pasted: false, toast: text });
      this.say(text, "alert", cx, 3000);
      cx.notify();
    };
    // hc get for a terminal on another machine crosses the link to it, and Herdr lets the
    // call run up to 30 s. So the press shows it is checking. At QUOTE_WAIT the quote is
    // copied and the toast says it still waits: a busy machine can hold an answer for seconds.
    // The wait ends at QUOTE_LONG, or as the reader goes on to something else (left): an
    // answer after that pastes nothing and moves no focus.
    if (remote) this.say(`Checking ${t4} …`, "quote", cx, QUOTE_WAIT + 500);
    // Once the checks have passed and the paste is on its way (mine.pasting), the wait is over:
    // ending it then would put the plain quote on the clipboard under the paste.
    const waits = () => this.quoting === mine && !mine.pasting;
    const watch = (cx) => {
      if (!waits()) return;
      if (left(cx)) copyOnly("left", cx);
      else if (Date.now() - at >= QUOTE_LONG) copyOnly("noanswer", cx);
      else this.after(cx, 250, watch);
    };
    this.after(cx, QUOTE_WAIT, (cx) => {
      if (!waits()) return;
      if (!remote) { copyOnly("noanswer", cx); return; }
      if (left(cx)) { copyOnly("left", cx); return; }
      cx.write_to_clipboard(out.text);
      this.clipAtPress = null;
      Object.assign(mine, { copied: true, clip: readClip(cx) });
      this.say(`${t4} is slow to answer. Quote copied, still waiting to paste …`, "quote", cx, QUOTE_LONG - QUOTE_WAIT + 500);
      cx.notify();
    });
    if (remote) this.after(cx, 250, watch);
    cx.spawn(async (cx) => {
      // Checked at the press: the terminal, its pane in this tab, and what runs in it now.
      const term = this.term();
      const pane = focusTarget(panes(), t4, this.me()?.tab ?? null);
      let info = {};
      let answered = false;
      // hc get takes a remote terminal's machine/t address as it takes a local one.
      if (term) {
        try {
          const got = JSON.parse((await hc(["get", t4, "--json"])).stdout);
          const fg = got?.foreground;
          answered = Boolean(fg && typeof fg === "object" && (fg.name || fg.argv?.length));
          info = got ?? {};
        } catch { /* checked below */ }
      }
      // Closed while the terminal was asked (forget): nothing is pasted for a pane that is gone.
      if (this.forgotten) return;
      if (this.quoting !== mine) return;
      const took = Date.now() - at;
      // First, since it also sees a newer copy, which no way of ending may replace.
      if (remote && left(cx)) { copyOnly("left", cx); return; }
      if (took > (remote ? QUOTE_LONG : QUOTE_WAIT)) { copyOnly("noanswer", cx); return; }
      const p = this.pane();
      const me = this.me();
      // A remote terminal with no answer, or one that names no program, is refused, and what
      // runs there is told from the answer alone (quoteForeground): the pane's last agent
      // report can be stale when the machine is slow or out of reach. So is its state, where
      // the answer has one: a paste let in as working is not then judged by an older state.
      const gate = canQuote({
        panelOpen: this.settingsOpen || this.choosing, exists: Boolean(this.term()), ended: this.res.ended,
        pane: Boolean(pane), moved: Boolean(me && p && p.tab !== me.tab), answered: answered || !remote, fg: quoteForeground(info, p, remote), status: (remote ? info.status?.state : null) ?? this.status(),
      });
      if (!gate.ok) {
        if (gate.why === "panel") { this.quoting = null; record({ ...base("panel"), pasted: false }); return; }
        copyOnly(gate.why, cx);
        return;
      }
      mine.pasting = true;
      const pasted = (r) => {
        const folds = out.text.length > 800 || (out.text.match(/\n/g) ?? []).length > 2;
        let text;
        if (!r.pasted) text = r.focusOk ? `Could not paste into ${t4}. Quote copied.` : `Could not focus ${t4}. Quote copied.`;
        else if (gate.busy) text = `Quoted${from} into ${t4} · ${this.agent().short} will queue it`;
        else if (out.cut === "lines") text = `Quoted the first ${out.lines - 1} lines${from} into ${t4}`;
        else if (out.cut === "chars") text = `Quoted the start${from} into ${t4} · cut at 2,000 characters`;
        else if (q.source === "selection") text = `Quoted the selection${from} into ${t4}`;
        else text = `Quoted ${plural(out.lines, "line")} into ${t4}`;
        // Claude Code folds a long paste, and a second paste opens it.
        if (r.pasted && folds && this.agent().key === "claude") text += " · ⌘V again shows it in full";
        if (r.pasted && !this.quotedOnce) { this.quotedOnce = true; text += " · focus is in the terminal"; }
        this.quoting = null;
        record({ ...base(gate.busy ? "busy" : "ok"), focusOk: r.focusOk, tries: r.tries, pasted: r.pasted, folds, key: k, toast: text });
        this.say(text, r.pasted ? "quote" : "alert", cx, gate.busy || !r.pasted ? 3000 : 2500);
        cx.notify();
      };
      // A paste that throws must not leave the quote key dead in this pane.
      try { this.quoteToTerminal(quotePaste(this.agent().key, out.text), pane.pane, cx, pasted); } catch (e) { this.quoting = null; throw e; }
    });
    return true;
  }

  // The one write into a terminal. The quote goes on the clipboard, the bound terminal's
  // pane takes the keyboard, and Herdr's paste command (⌘V) pastes it: a bracketed paste,
  // so its newlines are text, and nothing presses Enter after it. The paste runs only once
  // the keyboard is on the bound terminal (checked on this tick, then up to three times
  // 40 ms apart). The clipboard keeps the quote afterwards: putting the old text back
  // could race the paste and send that instead.
  quoteToTerminal(text, pane, cx, done) {
    cx.write_to_clipboard(text);
    this.clipAtPress = null;
    run("pane.focus", { pane });
    let tries = 0;
    // A look or a paste that throws (also in a retry, from its timer) ends as not pasted, so
    // the press always ends and the quote key works again.
    const step = (cx) => {
      let ok = false;
      let pasted = false;
      try {
        ok = focused()?.terminal === this.terminal;
        if (!ok && ++tries <= 3) { this.after(cx, 40, step); return; }
        if (ok) run("terminal.paste");
        pasted = ok;
      } catch { /* told as not pasted */ }
      done({ focusOk: ok, pasted, tries });
    };
    step(cx);
  }

  // ---- link rules ----

  // The repo link rules may use ({repo}, {owner}): the terminal's git remote origin, looked
  // up once per terminal and folder, outside the draw, and only when a rule (or the one open
  // on the card) uses it.
  lookRepo(cx) {
    if (!this.links.some((r) => r.repo) && !/\{(repo|owner)\}/.test(this.ruleEdit?.draft.url ?? "")) return;
    const cwd = this.res.cwd ?? this.pane()?.cwd ?? this.term()?.cwd ?? null;
    const key = `${this.terminal}|${cwd}`;
    if (this.remote.key === key || this.repoLooking) return;
    if (this.terminal.includes("/")) { this.remote = { key, repo: null, owner: null, why: "remote terminal" }; return; }
    if (!cwd) { this.remote = { key, repo: null, owner: null, why: "the terminal reports no folder" }; return; }
    this.repoLooking = true;
    cx.spawn(async (cx) => {
      const r = await exec("git", ["-C", cwd, "remote", "get-url", "origin"]).catch(() => null);
      if (this.forgotten) return;
      this.repoLooking = false;
      const p = r && r.code === 0 ? parseRemote(r.stdout) : null;
      this.remote = { key, repo: p?.repo ?? null, owner: p?.owner ?? null, host: p?.host ?? null, why: p ? `origin on ${p.host}` : r?.code === 0 ? "origin is not a repo URL" : "no git remote origin" };
      cx.notify();
    });
  }

  // Link rules on a reply's prose segments, kept per turn until the reply, the rules or the
  // repo change. The caps (20,000 characters, 25 links) are for the whole reply.
  linkedSegs(key, segs) {
    if (!this.links.length) return null;
    const sig = `${this.linksVer}|${this.repoSig()}|${segs.map((x) => `${x.kind}${x.text.length}`).join(",")}`;
    const memo = (this.linkMemo ??= new Map());
    const m = memo.get(key);
    // The texts too: a running answer can be another text of the same length.
    if (m?.sig === sig && m.segs.every((x, i) => x.text === segs[i].text)) return m.out;
    const ctx = this.linkCtx();
    let chars = 20000;
    let matches = 25;
    const out = segs.map((seg) => {
      if (seg.kind !== "md" || chars <= 0 || matches <= 0) { chars -= seg.text.length; return seg.kind === "md" ? { md: seg.text, links: 0 } : null; }
      const r = linkify(seg.text, this.links, ctx, { maxChars: chars, maxMatches: matches });
      chars -= seg.text.length;
      matches -= r.links;
      return r;
    });
    if (memo.size > 200) memo.clear();
    memo.set(key, { sig, segs, out });
    return out;
  }
  // An interim text with the link rules applied, kept for the step until the rules or the
  // repo change. Every rebuild of the rows asks for each step of every open turn, and the
  // rules run a set of patterns over the text: for hundreds of steps that ran past Herdr's
  // time for a draw ("This view could not be re-rendered", interrupted). New texts share the
  // reshaping time (SHAPE_MS): past it a text shows as written, and the next frame links it.
  // Link rules lengthen the text; past 4,000 characters it stays as written, since Herdr
  // draws nothing for Markdown over 4,096.
  stepLinks(st) {
    const ver = `${this.linksVer}|${this.links.length}|${this.repoSig()}|${this.remote.owner ?? ""}`;
    this.stepLinked ??= new WeakMap();
    const known = this.stepLinked.get(st);
    if (known?.ver === ver) return known.lk;
    if ((this.shapeSpent ?? 0) > this.shapeMax()) {
      this.shapeLeft = (this.shapeLeft ?? 0) + 1;
      this.otherLeft = (this.otherLeft ?? 0) + 1;
      return { md: st.t, links: 0 };
    }
    const t0 = now();
    const linked = this.linkOne(st.t);
    const lk = linked.md.length <= 4000 ? { md: linked.md, links: linked.links } : { md: st.t, links: 0 };
    this.stepLinked.set(st, { ver, lk });
    this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
    return lk;
  }
  // What link rules fill {repo} and {owner} from: the terminal's origin, with its host.
  linkCtx() { return { repo: this.remote.repo, owner: this.remote.owner, host: this.remote.host ?? null }; }
  repoSig() { return this.remote.repo ? `${this.remote.host ?? ""}/${this.remote.repo}` : ""; }
  linkOne(md) { return this.links.length ? linkify(md, this.links, this.linkCtx()) : { md, links: 0 }; }

  // Focuses the terminal this pane reads, by its pane id: pane.focus {terminal} prefers the
  // first layout block that shows the terminal, which can be another pane than the one
  // beside Threads. Says what it did. With a turn's key (the t key, the palette's entry), the
  // terminal's view then goes to that turn (showTurn).
  focusTerminal(cx, turnKey = null) {
    const at = Date.now();
    const term = this.term();
    if (!term) {
      this.lastFocus = { args: null, terminal: this.terminal, at, result: "closed" };
      if (cx) this.say(`${this.terminal} is closed`, "circle-x", cx);
      return;
    }
    const myTab = this.me()?.tab ?? null;
    const target = focusTarget(panes(), this.terminal, myTab);
    const args = target ? { pane: target.pane } : { terminal: this.terminal };
    run("pane.focus", args);
    const name = this.pane()?.program?.name ?? term.name ?? (this.res.claude || this.res.harness ? this.agent().cmd : "");
    let text = `Focused ${this.terminal}${name ? ` · ${name}` : ""}`;
    if (target && myTab && target.tab !== myTab) {
      const tab = spaces().flatMap((x) => x.tabs).find((x) => x.id === target.tab);
      text = `Focused ${this.terminal} · moved to tab "${tab?.name ?? "?"}"`;
    }
    this.lastFocus = { args, terminal: this.terminal, at, myTab, targetTab: target?.tab ?? null, text };
    if (cx) this.say(text, "square-terminal", cx);
    this.termJump = null;
    if (cx && turnKey) this.showTurn(turnKey, target?.pane ?? null, text, cx);
  }

  // Moves the terminal's view to the row that shows a turn's prompt (termjump.js), on Herdr
  // 0.1.19 and later. It only reads rows and scrolls Herdr's view of the history: nothing is
  // sent to the program. The search is bounded (MAX_READS calls of 128 rows, JUMP_MS in all) and
  // runs in slices of JUMP_SLICE_MS, so a long history never holds a frame. The focus above stays
  // all that happens when the turn is the newest (the terminal is left at its input), the
  // prompt was not typed in the terminal (another agent's message shows inside its wrapper, or
  // not at all), the terminal is on the alternate screen (panes()[i].scroll is null there) or
  // Herdr has no terminalRows. Whenever a turn other than the newest is not scrolled to on a
  // Herdr that could, the toast says why (termjump.js jumpTold): the program draws the full
  // screen itself (Claude Code 2.1.336 does by default), the prompt is no longer in the rows
  // the terminal keeps, the turn was not typed there, the search stopped at its bound, the
  // history moved, or a long later prompt may show the same words (hiddenRepeat). lastJump
  // says which, for the debug report.
  showTurn(key, paneId, said, cx) {
    const turn = this.findTurn(key);
    const [si, n] = String(key).split(":").map(Number);
    // The number the toast gives the turn, in the whole session, taken now: a read can end while
    // the search goes on, and the pane then no longer holds this turn. null while only the
    // session's tail is shown, when the toast says "this turn". lastJump has the number among
    // the turns held, as the debug report's rows and sel do.
    const no = turn && !this.sessions[si].endTail ? this.no(turn) : null;
    const note = (result, more = {}) => { this.lastJump = { turn: turn?.n ?? null, result, ...more }; };
    // Why the terminal stays where it is, after what the focus said (jumpTold; nothing for
    // the newest turn or an older Herdr).
    const stay = (why, more = {}, total = null) => {
      note(why, more);
      const tell = jumpTold(why, no, total);
      // A notice: it says what could not be done (the tone say() takes once toasts have tones).
      if (tell) this.say(`${said} · ${tell}`, "square-terminal", cx, TOLD_MS, "notice");
    };
    if (!turn) return note("turn");
    const later = [...this.sessions[si].turns.slice(n), ...this.sessions.slice(si + 1).flatMap((x) => x.turns)];
    if (!later.length) return note("newest");
    const host = rowReader(herdrNs);
    if (!host) return note("herdr");
    if (!typed(turn)) return stay("sender");
    const terminal = this.terminal;
    const mine = () => { try { return panes().find((p) => (paneId ? p.pane === paneId : p.terminal === terminal)) ?? null; } catch { return null; } };
    const where = () => scrollOf(mine());
    const shown = mine();
    // A null scroll report is the alternate screen. None at all: Herdr has no view of the
    // terminal to read (it shows in a tab not drawn yet).
    const sc = scrollOf(shown);
    if (!sc) return stay(shown && shown.scroll === null ? "screen" : "view");
    const read = (from, count) => host(terminal, from, count);
    let cols = 0;
    try { cols = rowCells(read(Math.max(0, sc.total - 1), 1)?.rows?.[0]); } catch { return note("herdr"); }
    const needle = needleOf(turn.prompt, cols || 80);
    if (!needle) return stay("prompt");
    // A later prompt too long to read whole may show these words again: which row is this
    // turn's cannot be told, so the terminal stays where it is.
    if (hiddenRepeat(later, needle, turn.prompt)) return stay("unsure");
    const s = newSearch(needle, laterRepeats(later, needle, turn.prompt), sc.total);
    const job = { s, at: now(), slices: 0 };
    this.termJump = job;
    const step = (cx) => {
      if (this.termJump !== job) return;
      const max = this.jumpMaxMs ?? JUMP_MS;
      // A timer that fired late does not read on: past its time the search only ends.
      if (job.slices > 0 && now() - job.at >= max) { s.done = true; s.why = "bound"; }
      if (!s.done) {
        const t0 = now();
        const sliceMs = this.jumpSliceMs ?? JUMP_SLICE_MS;
        job.slices++;
        searchSlice(s, read, () => now() - t0 >= sliceMs);
        if (!s.done && now() - job.at < max) { this.after(cx, 0, step); return; }
      }
      this.termJump = null;
      const stats = { reads: s.reads, slices: job.slices, ms: Math.round(now() - job.at), total: sc.total };
      const at = where();
      if (s.row == null || !at || s.row >= at.total) return stay(s.row != null ? (at ? "moved" : "screen") : (s.why ?? "bound"), stats, sc.total);
      const lines = linesTo(s.row, at);
      if (lines !== 0) run("terminal.scroll", { terminal: this.terminal, lines });
      note("shown", { row: s.row, lines, ...stats });
      this.say(`${said} · at ${no == null ? "this turn" : `#${no}`}`, "square-terminal", cx);
    };
    step(cx);
  }

  click(key, cx) {
    // Started here, outside the draw this asks for: a timer asked for in a draw Herdr stops
    // may never run (fastWake).
    if (cx?.timer) this.fastWake(cx);
    // The release that sent this click ends the press: a move after it is no drag (notePointer).
    // Left set, the pointer going on more than DRAG_SLOP within OPEN_WAIT_MS read as a drag and
    // dropped the pending open, so a click on a closed pin or turn showed only its row.
    this.pressAt = null;
    // The list drawn hidden under the loading state takes no press.
    if (this.openActive()) return;
    this.readerMoved();
    const [kind, ...rest] = key.split(":");
    const id = rest.join(":");
    // While the Turn card is open, a press anywhere closes it and does nothing else: the card
    // is drawn inside a list item, which can carry no handlers, so a press on the card lands on
    // whatever item lies under it. A press on another line's info icon moves it there.
    if (this.detailsOpen && Popup) {
      const x = this.pressX ?? this.mouseX;
      const other = kind === "rhead" && id !== this.sel && this.infoHit(x);
      this.pressX = null;
      this.detailsOpen = other;
      if (other) this.sel = id;
      return cx.notify();
    }
    // A press in the Select view's editor or a code block's editor belongs to that editor:
    // taking the keyboard back here would blur it and clear the selection the person just
    // made. The card is still selected (c, q and s act on it), with a redraw only when the
    // selection moved. A code block drawn as plain text (no editor: its highlighter failed)
    // has nothing to keep the keyboard, so the panel takes it as for any other part (F6).
    if (kind === "sx" || kind === "code") {
      const turnKey = rest.slice(0, 2).join(":");
      const hasEditor = kind === "sx" ? Boolean(this.selEditor?.st) : Boolean(this.code.get(id)?.st);
      if (hasEditor) {
        if (this.sel !== turnKey) { this.sel = turnKey; cx.notify(); }
        return;
      }
    }
    // A drag that selected text, or a double or triple press, never opens, closes, expands
    // or collapses anything and never presses a button: the release lands on whatever item
    // is under the pointer, often a card's head, Collapse or an update's own toggle. The
    // turn is still selected, so c, q and s act on it. Only a press that did not move clicks.
    if (this.selectGesture()) {
      this.toList();
      const turnKey = /^\d+$/.test(kind) ? key : rest.slice(0, 2).join(":");
      if (this.findTurn(turnKey)) { this.sel = turnKey; this.liftFill(turnKey); }
      return cx.notify();
    }
    // A plain click clears Herdr's text selection, so the fill comes back.
    this.textSel = null;
    if (key === "capped" || key === "capped-later") { this.capMore(key); return cx.notify(); }
    if (key === "older" || key === "newer") {
      this.toList();
      this.showMore(key === "newer");
      return cx.notify();
    }
    // Quote in the action bar in Select view: quote what ⌘C copied, and leave the keyboard
    // with the editor so its highlight stays.
    // A folded agent message's line: the message, or folded again (foldState).
    if (kind === "af") {
      const k = `${id}:am`;
      if (this.full.has(k)) this.full.delete(k); else if (!noticeTurn(this.findTurn(id))) this.full.add(k);
      this.toList();
      this.sel = id;
      this.follow = false;
      return cx.notify();
    }
    if (kind === "resume") {
      this.toList();
      this.sel = id;
      this.pinResume = null;
      this.scrollTo = { key: id, how: "head" };
      return cx.notify();
    }
    if (kind === "cp") this.clipAtPress = this.clipBefore;
    if (kind === "cp" && this.selecting === id) {
      const hit = this.barHit(this.pressX ?? this.mouseX, this.findTurn(id));
      if (hit === "quote") { this.pressX = null; this.lastBarHit = { hit }; this.quote(cx, "button", id); return cx.notify(); }
    }
    // The panel has the keyboard again, even if an editor's blur event was missed. A search
    // stays, and its field gives up the keys.
    this.toList();
    if (/^\d+$/.test(kind)) {
      if (this.outlined()) { this.leaveOutline(key); return cx.notify(); }
      // An icon under a closed row's message acts on that turn alone: nothing is selected or
      // opened, so nothing in the list moves.
      // By the row on screen: a turn just opened stays drawn closed until its heights are in (rowsWait).
      const hit = this.closedHit(key);
      if (hit === "copy") return this.copyPrompt(key, cx);
      if (hit === "pin") { this.togglePin(key, cx); return cx.notify(); }
      // The selected running card whose message is taller than YOU_MAX: Show all and Show
      // less (ya:, which the open turn shares), as a press on an open turn's bubble does.
      const lr = this.sel === key ? this.baseRows?.find((x) => x.key === key && x.live && x.kind === "working") : null;
      if (lr && this.youMd(this.workYou(lr)).long) {
        const k = `ya:${key}`;
        this.full.has(k) ? this.full.delete(k) : this.full.add(k);
        return cx.notify();
      }
      if (!this.open.has(key)) return this.openAfterPress(key, cx);
      return this.toggle(key, cx);
    }
    // A click on an image in an open card shows it at the card's full width, or back.
    if (kind === "pins" && /^\d+$/.test(id)) {
      const p = this.pinnedList()[Number(id)];
      if (p && !p.turn && p.state === "gone") { this.unpin(p, cx); return cx.notify(); }
      return;
    }
    if (kind === "imgs") {
      // A tile opens the review at its image, on any turn: at rest, open or running. It
      // selects the turn and changes nothing else, so the list is as it was when the review
      // closes. "+N" opens the first image the tiles leave out. A press beside the tiles on a
      // closed turn opens it, as a press on the rest of its row does; on a running or open
      // turn it selects it. A missing image takes no click.
      const turn = this.findTurn(id);
      if (!turn?.images?.length) return;
      const i = this.tileAt(turn, true);
      this.pressX = null;
      this.sel = id;
      if (i != null && this.openGallery(turn, Math.min(i, turn.images.length - 1))) return cx.notify();
      if (i == null && !this.open.has(id) && this.baseRows?.some((r) => r.key === id && r.kind === "turn")) return this.toggle(id, cx);
      return cx.notify();
    }
    if (kind === "you") {
      // A message taller than YOU_MAX: Show all and Show less (ya:). Otherwise Show all and
      // Show less of a shortened message (Shorten long messages on).
      const part = this.baseRows?.find((x) => x.key === key);
      const y = part ? this.youMd(part) : null;
      const k = y?.long && (part.full || !(y.more > 0)) ? `ya:${id}` : id;
      this.full.has(k) ? this.full.delete(k) : this.full.add(k);
      this.sel = id;
      return cx.notify();
    }
    // Show all or Show less under a tool's output, or its viewer.
    if (kind === "oa") {
      const part = this.baseRows?.find((x) => x.key === key) ?? this.rowsMemo?.find((x) => x.key === key);
      this.sel = rest.slice(0, 2).join(":");
      if (part?.view) { this.openOutput(part); return cx.notify(); }
      this.callAll.has(id) ? this.callAll.delete(id) : this.callAll.add(id);
      return cx.notify();
    }
    // View diagram under a Mermaid block.
    if (kind === "mv") {
      const part = this.baseRows?.find((x) => x.key === key) ?? this.rowsMemo?.find((x) => x.key === key);
      this.sel = rest.slice(0, 2).join(":");
      if (part?.seg) this.openDiagram(part);
      return cx.notify();
    }
    // Show all or Show less under a code block.
    if (kind === "ca") {
      const k = `c:${id}`;
      this.full.has(k) ? this.full.delete(k) : this.full.add(k);
      this.sel = rest.slice(0, 2).join(":");
      return cx.notify();
    }
    // Collapse closes the turn and lands on its row, as Esc does.
    if (kind === "nr") {
      const turn = this.findTurn(id);
      if (turn?.answeredIn || turn?.answeredBy) { this.sel = id; this.goToAnswer(turn); return cx.notify(); }
    }
    if (kind === "fold") { if (this.open.has(id)) this.toggle(id, cx); else this.sel = id; return cx.notify(); }
    if (kind === "lt") {
      if (!this.findTurn(id)) return;
      const k = `l:${id}`;
      const part = this.baseRows?.find((r) => r.key === key);
      if (this.full.has(k)) this.full.delete(k);
      else if (part && this.latestCut(part)) this.full.add(k);
      this.sel = id;
      return cx.notify();
    }
    if (kind === "cp") {
      // The strip under the reply is one list item. A list item takes one click handler, so
      // the press position tells its icons apart. A press beside them selects the turn. The
      // icons show while the pointer is on the strip, so a press on one acts on any turn.
      const x = this.pressX ?? this.mouseX;
      const w = this.bodyW ?? this.width;
      this.pressX = null;
      const hit = this.barHit(x, this.findTurn(id));
      this.lastBarHit = { x: x == null ? null : Math.round(x), w: Math.round(w), hit };
      this.sel = id;
      if (hit === "copy") return this.copyReply(id, cx);
      if (hit === "select") return this.toggleSelect(id, cx);
      if (hit === "quote") { this.quote(cx, "button", id); return cx.notify(); }
      return cx.notify();
    }
    if (kind === "us") {
      // The strip under an open turn's message: copy the prompt, or pin, by press position.
      const x = this.pressX ?? this.mouseX;
      const w = this.bodyW ?? this.width;
      this.pressX = null;
      const turn = this.findTurn(id);
      this.sel = id;
      const text = turn ? this.stripText(turn, true) : "";
      const hit = text ? boxHit(stripLayout(w, text, !turn.agent), x, ["copy", "pin"]) : null;
      this.lastBarHit = { x: x == null ? null : Math.round(x), w: Math.round(w), hit, strip: "you" };
      if (hit === "copy") return this.copyPrompt(id, cx);
      if (hit === "pin") { this.togglePin(id, cx); return cx.notify(); }
      return cx.notify();
    }
    // Before Herdr 0.1.13 the formatted reply cannot be selected: say once per pane how to
    // select its text.
    if (kind === "md" && !this.replySelectable() && !this.selectTold) { this.selectTold = true; this.say("Press s to select text in this reply", "text-cursor", cx, 3000); }
    if (kind === "cc") {
      const [si, n, i] = id.split(":");
      const ct = this.findTurn(`${si}:${n}`);
      const seg = ct ? segments(this.replyText(ct))[Number(i)] : null;
      if (seg) this.copy(seg.text, `code:${id}`, `Code copied · ${plural(seg.text.split("\n").length, "line")}`, cx);
      return;
    }
    // A click on the line opens it to level 1, or closes it. The info icon at its right end
    // opens the Turn card, or closes it, and leaves the line as it was.
    if (kind === "rhead") {
      const x = this.pressX ?? this.mouseX;
      this.pressX = null;
      if (this.infoHit(x)) {
        this.detailsOpen = !(this.detailsOpen && this.sel === id);
        if (this.detailsOpen) this.keysOpen = false;
        this.sel = id;
        return cx.notify();
      }
      this.toggleLine(id); this.sel = id; return cx.notify();
    }
    // A click on a step group's line opens it to its calls (level 2), or closes it.
    if (kind === "gp") {
      const k = rest.slice(0, 2).join(":");
      this.setGroup(`${k}:${rest[2]}`, !this.groupShown(k, Number(rest[2]), this.findTurn(k), this.isLiveKey(k)));
      this.sel = k;
      return cx.notify();
    }
    // A click on a call opens its output (level 3), or closes it, where its calls are read.
    if (kind === "cl" && rest[3] !== "more") {
      const tk = rest.slice(0, 2).join(":");
      const st = this.findTurn(tk)?.steps?.[Number(rest[2])];
      if (st?.ids?.[Number(rest[3])] && this.readsCalls(Number(rest[0]), st)) this.toggleCall(rest.slice(0, 4).join(":"));
      this.sel = tk;
      return cx.notify();
    }
    // A click on an output box selects its turn (Show all under it is its own item, "oa").
    if (kind === "co") {
      this.sel = rest.slice(0, 2).join(":");
      return cx.notify();
    }
    if (["md", "nr", "code", "lh", "sx", "it", "cl", "ws"].includes(kind)) { this.sel = rest.slice(0, 2).join(":"); return cx.notify(); }
  }

  // The icons of the strip under a reply, from the left edge of the list (ui.js actsLayout):
  // copy, and quote when a pane shows the terminal (here or on another machine) and the turn
  // has a reply.
  // Select only on a Herdr whose formatted reply cannot be selected. s and t are keys.
  acts(turn) {
    const pane = Boolean(this.pane());
    const quote = pane && Boolean(turn && this.replyText(turn));
    return actsLayout({ quote, select: !this.replySelectable() });
  }
  barGeom(turn = this.sel ? this.findTurn(this.sel) : null) { return this.acts(turn); }
  // Whether a press at x (column px) is on the info icon at the right end of an open line.
  infoHit(x, w = this.bodyW ?? this.width) {
    if (x == null) return false;
    const b = infoBox(Math.min(replyWidth(w), this.prose()));
    return x >= b[0] - 2 && x <= b[1] + 4;
  }
  barHit(x, turn = this.sel ? this.findTurn(this.sel) : null) {
    if (x == null) return "copy"; // a keyboard or synthetic press
    return boxHit(this.acts(turn), x, ["copy", "quote", "select"]);
  }

  // Keys while the panel has the keyboard. The same actions are commands for keys.json
  // ("agent-threads.next" and so on), delivered through nextCommand().
  // While the settings card is open the pane's root is its key context, so the card's bound Tab
  // and Shift-Tab (CARD_BINDINGS) land here and move the ring, as Tab does in key() when it gets there.
  cardKeyContext(el) {
    let out = maybe(el, "key_context", CARD_CONTEXT);
    for (const [{ action }, step] of [[CARD_BINDINGS[0], "next"], [CARD_BINDINGS[1], "back"]]) {
      out = maybe(out, "on_action", action, (_e, cx) => {
        if (!this.action(`ring:${step}`, cx)) return;
        if ("stop_propagation" in cx) cx.stop_propagation();
        cx.notify();
      });
    }
    return out;
  }
  // Where the keyboard is, for the debug report: "pane" (the panel's own handle, so its keys and
  // the card's reach it), "field:<name>" (a settings card field: fieldFocused, which the fields'
  // focus and blur events and the code that moves the keyboard into one keep), or "elsewhere"
  // (the window moved it on, or another pane has it).
  keyboardAt() {
    if (this.h && "is_focused" in this.h && this.h.is_focused()) return "pane";
    if (this.fieldFocused) return `field:${this.fieldFocused}`;
    return "elsewhere";
  }
  key(e, cx) {
    // As at a click: the 120 ms timer is started outside the draw the key asks for.
    if (cx?.timer) this.fastWake(cx);
    // Any key wins over a press's pending open (OPEN_WAIT_MS): j, Enter or Esc pressed just
    // after a click acts on its own, and the turn is not opened behind it.
    this.openWait = null;
    // ⌘C in Select view: the editor copies the highlight with its own binding, and the
    // panel says that q now quotes it.
    if (this.selecting && e.keystroke === "cmd-c") this.sawCopy(this.selecting, cx);
    // The settings card: Tab and Shift-Tab move its ring, also out of a field; Enter and Space
    // press the control with the ring, unless it is a field (they type, and Enter keeps a rule).
    const ck = this.settingsOpen ? ringKey(e, Boolean(this.cardRing) && !this.fieldFocused) : null;
    if (ck) {
      if (!this.action(`ring:${ck}`, cx)) return;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    // A field in the settings card has the keyboard: its letters are its own, and one Esc
    // closes the card.
    if (this.fieldFocused) {
      if (e?.key === "escape") {
        if (this.fieldFocused.startsWith("rule-")) this.closeRule();
        else this.closeSettings();
        cx.stop_propagation(); cx.notify();
      }
      return;
    }
    // The settings card is open: the arrows, j, k, Page Up, Page Down, Space, Home and End
    // scroll it, and the list under it stays where it was.
    const card = this.settingsOpen && !this.keysOpen ? cardKey(e) : null;
    if (card) {
      this.action(`settingsScroll:${card}`, cx);
      cx.stop_propagation();
      cx.notify();
      return;
    }
    // The Trajectory's keys are its own (ui.js ledgerKey).
    if (this.traj) {
      const lk = ledgerKey(e);
      if (!lk || !this.ledgerAction(lk, cx)) return;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    const name = keyAction(e, this.filtering, this.quoteKey);
    // While the opening shows the loading state, the list's keys wait: only the settings card,
    // the keys sheet and Esc act.
    if (this.openActive() && name && !["settings", "keys", "escape", "focus", "terminal"].includes(name)) return;
    // While the Select view's or a code block's editor has the keyboard, its keys are its
    // own (moving the turn selection would leave the text being selected).
    // Esc, s and the quote key still act, and pin keys, which those read-only editors have
    // no use for: the moment to pin can be right after clicking into a code block.
    const pinKey = name === "pin" || name === "undoUnpin" || name?.startsWith("go:");
    if (this.editorFocused && name && !pinKey && !["escape", "select", "quote"].includes(name)) return;
    if (pinKey && e.is_held) { cx.stop_propagation(); return; }
    // The quote key is handled here and never through action(), so no mod command (and so
    // no script with herdr-app do) can fire the one write into a terminal.
    if (name === "quote") {
      if (e.is_held) { cx.stop_propagation(); return; }
      if (this.quote(cx, "key") === false) return;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (!name || !this.action(name, cx)) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Returns false when the action did nothing (so Escape can reach Herdr).
  action(name, cx) {
    this.stickStep = null; // a key decides, not a frame drawn before it
    // The trajectory action while the Trajectory shows leaves it, and leaveTraj counts that.
    if ((READER_ACTIONS.has(name) && !(name === "trajectory" && this.traj)) || /^(go|pick|search):/.test(name)) this.readerMoved();
    if (this.textSel && !["copy", "quote", "keys"].includes(name)) this.textSel = null;
    // Typed words not asked for yet: asked now. Where the list waits for the server's result
    // (searchPending), that is all the press does, and the search still goes to its newest match.
    if (SEARCH_STEPS.has(name) && this.searchNow(cx) && this.searchPending(this.filterText())) {
      if (name === "open") this.toList();
      if (this.findLand) this.findLand.moves = this.readerMoves;
      return true;
    }
    const keys = this.turnKeys(this.allRows());
    // A selection the list's window left out (it moved on while following, or a block came in
    // the other way) stays selected, and the first key that acts on it brings the window back
    // around it (winPlace), so nothing selected is lost from view. The rows are fitted to it at
    // once, so the key acts on rows that hold it: i finds the line its Turn card shows beside.
    if (SEL_KEYS.has(name) && this.sel && this.view !== "pinned" && this.baseIndex?.has(this.sel) && !this.win.has(this.winList(), this.sel)) {
      this.follow = false;
      this.toBottom = false;
      this.scrollTo = { key: this.sel, how: "center" };
      this.rows();
    }
    const steps = name === "prev" || name === "next" ? this.stepKeys(keys) : keys;
    const at = steps.indexOf(this.sel);
    const go = (i) => {
      if (!steps.length) return;
      this.sel = steps[Math.max(0, Math.min(steps.length - 1, i))];
      this.follow = this.sel === keys[keys.length - 1];
      // A scroll to the bottom still to come would take the draw from this one: rows() above can
      // ask for one (a window that slid, winPlace), and so can a read while following.
      if (!this.follow) this.toBottom = false;
      this.scrollTo = { key: this.sel, how: "center" };
    };
    switch (name) {
      // Up and down (k and j) follow the rail, outside a search: they stop only at turns with a tick
      // (railStop), so with Agent messages on the rail off they pass over agent messages.
      // From a turn with no tick (a click selected it) they go to the nearest tick that way;
      // at either end the selection stays. When no turn in the list has a tick (a finished
      // session of agent messages only, with agentRail off), every turn is a stop, as before.
      case "prev": case "next": {
        const d = name === "next" ? 1 : -1;
        // Show earlier and Show later are stops either way (railStop finds no turn for them),
        // but no rail tick: only a turn's tick turns the rail's stops on.
        // With a search on, the list is its matches: each is a stop, an agent message's too,
        // so no match is passed over.
        const stop = !this.filterText() && steps.some((k) => k !== "older" && k !== "newer" && this.railStop(k)) ? (k) => this.railStop(k) : () => true;
        let i = at < 0 ? steps.length : at + d;
        if (at < 0) do i--; while (i > 0 && !stop(steps[i]));
        else while (i >= 0 && i < steps.length && !stop(steps[i])) i += d;
        go(i >= 0 && i < steps.length ? i : at);
        return true;
      }
      // The first turn of the oldest session shown, loaded back to when the pane holds only its newest.
      case "first": if (this.filterText() || this.view === "pinned" || !this.reachFor(this.sessions[0], 1, cx)) go(0); return true;
      case "latest": this.jumpLatest(true); return true;
      // A search: the next match back in time (older) or forward (newer). With no match
      // selected, either goes to the newest. At either end the selection stays: the search
      // field already says it is the first mention or the newest, and nothing wraps.
      case "olderMatch":
      case "newerMatch": {
        // A step is the reader's: a new search's own move to its newest match is called off.
        this.findLand = null;
        const mk = this.matchKeys(keys);
        const d = name === "olderMatch" ? -1 : 1;
        const i = mk.indexOf(this.sel);
        // A search still being counted (newest first) has not reached every match: from a
        // match it has not counted yet, the step is to the next match in the list that way,
        // not to the newest. It looks for FIND_MS, as a slice of the count does; past that the
        // selection stays, and the next press goes on from what is kept by turn (hitOf).
        if (i < 0 && at >= 0 && this.matchesNow(this.sel)) {
          const until = now() + FIND_MS;
          let j = at + d;
          for (let looked = 0; j >= 0 && j < keys.length && !this.matchesNow(keys[j]); j += d) if (looked++ && now() > until) return true;
          if (j >= 0 && j < keys.length) { go(j); this.follow = false; }
          return true;
        }
        // Past the oldest match held: the next one back, in a turn that loads back (reachFor).
        if (d < 0 && (mk.length ? i === 0 : this.olderMatches() > 0)) {
          const s = this.current();
          if (this.reachFor(s, olderHit(this.searchView(s, this.filterText())?.set, droppedOf(s)), cx)) return true;
        }
        if (!mk.length) return false;
        const j = i < 0 ? mk.length - 1 : i + d;
        if (j < 0 || j >= mk.length) return true;
        go(keys.indexOf(mk[j]));
        // A step never follows, even onto the last row: a match streaming in must not move
        // the reader (setQuery does the same).
        this.follow = false;
        return true;
      }
      case "open":
        // Enter in a "#12" jump: keep the turn selected and leave the field.
        // A number before the turns held: they load back to it (reachFor).
        if (jumpTarget(this.query) != null) { const to = this.jumpAt(jumpTarget(this.query)); if (to && typeof to !== "string") this.reachFor(to, jumpTarget(this.query), cx, { jump: true }); this.setSearchField(""); this.query = ""; this.filtering = false; this.h.focus(); return true; }
        // A search: Enter also hands the keys to the list, so p and the digits work on a result.
        if (this.filtering && this.query) this.toList();
        // Show earlier or Show later, selected by up or down at the window's edge.
        if (this.sel === "older" || this.sel === "newer") { this.showMore(this.sel === "newer"); return true; }
        // In the outline: the list, with this turn open at its head.
        if (this.outlined()) return this.leaveOutline(this.sel && keys.includes(this.sel) ? this.sel : null);
        // In the Pinned view a closed pin opens at its place, as its number key does.
        if (this.view === "pinned" && this.sel && !this.open.has(this.sel)) {
          const i = this.pinnedList().findIndex((p) => p.key === this.sel);
          if (i >= 0) return this.goPin(i, cx);
        }
        if (this.sel && keys.includes(this.sel)) this.toggle(this.sel, cx);
        return true;
      case "jump": this.filtering = true; this.setSearchField("#"); this.query = "#"; this.input.focus(); return true;
      case "prevDay": case "nextDay": {
        const k = this.dayStep(name === "nextDay" ? 1 : -1);
        if (!k) return false;
        this.sel = k;
        this.follow = k === keys[keys.length - 1];
        if (!this.follow) this.toBottom = false;
        this.scrollTo = { key: k, how: "top" };
        return true;
      }
      case "outline": return this.setOutline(!this.outlined());
      case "outline:on": return this.setOutline(true);
      case "outline:off": return this.setOutline(false);
      // While a rail card is open, p pins the card's turn, not the selected one.
      case "pin": {
        const card = Popup && this.railHover && this.railShown() ? this.railHover : null;
        if (card || this.sel) this.togglePin(card ?? this.sel, cx);
        return true;
      }
      case "undoUnpin": return this.undoUnpin(cx);
      // The Pinned view header's unpin: the selected pin, directly (not p's rail card first).
      case "unpinSel": if (this.sel) this.unpinButton(this.sel, cx); return true;
      case "pinned": return this.openPinned(cx);
      // Not from the Pinned view or the Pinned column: nothing there offers it.
      case "trajectory": return this.pinnedPane || this.view === "pinned" ? false : this.openTraj(cx);
      case "narrower": return this.resizeColumn(-PIN_STEP, cx);
      case "wider": return this.resizeColumn(PIN_STEP, cx);
      case "fit": return this.fitToReading(cx);
      case "keyHints": this.changePrefs({ keyHints: !this.prefs.keyHints }, cx); return true;
      case "statusLine": this.changePrefs({ statusLine: !this.prefs.statusLine }, cx); return true;
      case "serverLocal": {
        this.serverLocal = this.serverLocal !== true;
        // Turned on by hand: a computer found without the server's Node is asked again.
        if (this.serverLocal) clearLocalNo(); else this.wsLetGo();
        this.changePrefs({}, cx, { serverLocal: this.serverLocal });
        if (this.current() && !this.current().on) this.read(cx);
        return true;
      }
      case "alwaysTime": this.changePrefs({ alwaysShowTime: !this.prefs.alwaysShowTime }, cx); return true;
      case "railSide:left": case "railSide:right": this.railHover = null; this.changePrefs({ railSide: name.slice(9) }, cx); return true;
      case "truncate": this.changePrefs({ truncate: !this.prefs.truncate }, cx); return true;
      case "copy": if (this.sel) this.copyReply(this.sel, cx); return true;
      case "select": {
        // In Select view, s returns to the formatted reply of the turn being selected, even
        // after the selection moved to another turn.
        if (this.selecting) { this.endSelect(); return true; }
        if (this.outlined()) { this.outline = false; this.outlineBack = null; }
        if (this.sel && this.findTurn(this.sel)) this.toggleSelect(this.sel, cx);
        return true;
      }
      // t and the palette's entry: the terminal, at the selected turn where Herdr can show it.
      // "terminal" (the state at the top left) only focuses it, since that click is for the
      // program's input, at the history's end.
      // In the Trajectory the turn is the selected row's.
      case "focus": this.focusTerminal(cx, this.openActive() ? null : this.traj ? this.turnOfRow(this.tsel) : this.sel); return true;
      case "terminal": this.focusTerminal(cx); return true;
      // i: the Turn card with the selected turn's numbers and what they mean, or closed again.
      // It opens nothing in the list.
      case "legend": {
        if (this.detailsOpen) { this.detailsOpen = false; return true; }
        if (!this.sel || !this.findTurn(this.sel)) return false;
        // Beside the selected turn's Worked for line, brought on screen first. A running
        // turn has no settled line, so nothing to show it beside.
        const at = Popup ? this.detailsAnchor(this.sel) : this.sel;
        if (!at) return false;
        this.detailsOpen = true;
        this.keysOpen = false;
        if (Popup && !this.onScreen(at)) this.scrollTo = { key: at, how: "top" };
        return true;
      }
      case "deeper": return this.deeper(cx);
      case "shallower": return this.shallower(cx);
      case "filter": this.filtering = true; this.settingsOpen = false; this.fieldFocused = null; this.input.focus(); return true;
      case "agents": this.setAgents(!this.prefs.agentTurns, cx); return true;
      // The settings card's switch: no toast, the card shows the change.
      case "agentsQuiet": this.setAgents(!this.prefs.agentTurns, cx, true); return true;
      case "agentRail": this.changePrefs({ agentRail: this.prefs.agentRail !== true }, cx); return true;
      case "agents:on": this.setAgents(true, cx); return true;
      case "agents:off": this.setAgents(false, cx); return true;
      case "settings": if (!this.settingsOpen) cardKeys.ask(cx, "open"); return this.setSettings(!this.settingsOpen);
      case "keys": this.keysOpen = !this.keysOpen; if (this.keysOpen) { this.readModKeys(); this.closeSettings(); this.detailsOpen = false; this.quietRail(); } return true;
      // Every control on the settings card back to its default; link rules, sender rules and the quote key stay.
      case "resetSettings": this.changePrefs(Object.fromEntries(CARD_KEYS.map((k) => [k, DEFAULTS[k]])), cx); this.fitColumn(); return true;
      // The card's keys as commands (for key bindings, and for a window no keys reach).
      case "settingsScroll:down": case "settingsScroll:up": case "settingsScroll:pagedown": case "settingsScroll:pageup":
      case "settingsScroll:home": case "settingsScroll:end":
        if (!this.settingsOpen) return false;
        this.cardScrollBy(name.slice(15));
        return true;
      case "settingsPage:links": case "settingsPage:senders": case "settingsPage:main": if (!this.settingsOpen) return false; this.dropField(); this.leaveLinks(); this.stopReveal(); this.setPage = name.slice(13); return true;
      // The settings card's Tab, Shift-Tab and Enter or Space (key, ringKey).
      case "ring:next": case "ring:back": return this.settingsOpen && this.moveRing(name === "ring:next" ? 1 : -1);
      case "ring:press": return this.settingsOpen && this.pressRing(cx);
      case "escape":
        if (this.detailsOpen) { this.detailsOpen = false; return true; }
        if (this.keysOpen) { this.keysOpen = false; return true; }
        if (this.settingsOpen && this.ruleEdit) { this.closeRule(); return true; }
        if (this.settingsOpen) { this.closeSettings(); return true; }
        if (this.choosing) { this.choosing = false; return true; }
        if (this.selecting) { this.endSelect(); return true; }
        if (this.filtering || this.query) { this.setSearchField(""); this.query = ""; this.filtering = false; this.h.focus(); return true; }
        if (this.outlined()) return this.leaveOutline(null);
        if (this.sel && this.open.has(this.sel)) { this.toggle(this.sel, cx); return true; }
        if (this.view === "pinned" && !this.pinnedPane) { this.setView("all"); return true; }
        return false;
    }
    if (name.startsWith("go:")) {
      this.editorFocused = false;
      this.h.focus();
      // A pin opens in the list, at its place, so the outline gives way.
      if (this.outlined() && this.pinnedList()[Number(name.slice(3)) - 1]?.turn) { this.outline = false; this.outlineBack = null; }
      return this.goPin(Number(name.slice(3)) - 1, cx);
    }
    if (name === "choose") {
      const list = this.res.choices ?? [];
      if (list.length < 2) return false;
      this.choices = list;
      this.choosing = true;
      return true;
    }
    if (name.startsWith("pick:")) {
      const c = (this.choosing ? this.choices : null)?.[Number(name.slice(5)) - 1];
      if (!c) return false;
      this.pick(c, cx);
      return true;
    }
    // "bubbleColor:teal", "agentBubbleColor:#715C91": a preset name or #rrggbb.
    const bc = name.match(/^(bubbleColor|agentBubbleColor):(.+)$/);
    if (bc) {
      const v = bubbleValue(bc[2]);
      if (v == null) return false;
      this.changePrefs({ [bc[1]]: v }, cx);
      return true;
    }
    // "promptLines:+", "replyLines:-", "promptLines:4", "textSize:15".
    const m = name.match(/^(textSize|promptLines|replyLines):([+-]|\d+)$/);
    if (m) {
      const [lo, hi] = RANGES[m[1]];
      const cur = this.prefs[m[1]];
      const v = m[2] === "+" ? cur + 1 : m[2] === "-" ? cur - 1 : Number(m[2]);
      if (v < lo || v > hi) return false;
      this.changePrefs({ [m[1]]: v }, cx);
      return true;
    }
    // Tests only: "debugWidth:240" lays the pane out for that width.
    if (this.debug && /^debugWidth:\d+$/.test(name)) { this.forcedWidth = Number(name.slice(11)); this.width = this.forcedWidth; return true; }
    // Tests only: the selected turn as it looks while you select text in it.
    // What a drag does once it passes DRAG_SLOP, for the rig, which has no pointer.
    if (this.debug && name === "debugLift") { this.holdForSelect(); this.liftFill(this.sel); cx?.notify(); return true; }
    // Tests only: "debugRailJump:3" is a click on the turn #3 tick (railJump), and reports
    // the tick's height in px (railJumpAt) for the rig to compare with where the turn lands.
    if (this.debug && name.startsWith("debugRailJump:")) {
      const n = name.slice(14);
      this.railTicks();
      const k = this.railMemo?.all.find((x) => String(x.turns[0].turn.n) === n);
      if (!k) return true;
      this.railJumpAt = this.railTickY(k.key);
      this.railClick(k.key, cx);
      return true;
    }
    // Tests only: "debugRailCard:3" opens the rail card of the turn #3 tick, as a hover
    // would ("debugRailCard:-" closes it), since the test window has no pointer.
    if (this.debug && name.startsWith("debugRailCard:")) {
      const n = name.slice(14);
      if (n === "-") { this.railHover = null; return true; }
      this.railTicks();
      const i = this.railMemo?.all.findIndex((k) => String(k.turns[0].turn.n) === n) ?? -1;
      this.railHover = i >= 0 ? this.railMemo.all[i].key : null;
      if (i >= 0 && !this.railTicks().ticks.some((k) => k.i === i)) { this.railReveal(i, { notify() {} }); }
      return true;
    }
    // Tests only: "debugScroll:md:0:7:4" puts that list item at the top, as a person's scroll would.
    if (this.debug && name.startsWith("debugScroll:")) { this.readerMoved(); this.scrollTo = { key: name.slice(12), how: "land", person: true }; this.scrollSeenAt = Date.now(); return true; }
    // The pointer in the pane or out of it (debugHover:1, debugHover:0): the test window has no pointer.
    if (this.debug && name.startsWith("debugHover:")) { this.paneHover = name.slice(11) === "1"; return true; }
    // The day pill held for 6.5 s, long enough for the test window's screenshot after a step.
    if (this.debug && name === "debugDayPill") { this.scrollSeenAt = Date.now() + 5000; return true; }
    // Tests only: "debugClick:470:imgs:0:5" is a press at x 470 (design px) on that list item.
    if (this.debug && /^debugClick:\d+:/.test(name)) {
      const [, x, ...k] = name.split(":");
      this.pressX = Number(x);
      this.bodyW = this.width;
      this.pressMoved = 0;
      this.pressCount = 1;
      this.click(k.join(":"), cx);
      return true;
    }
    // Tests only (props.debug, which the launcher never sets): a quote press on the selected
    // turn, since keys cannot reach a window that does not draw.
    if (this.debug && name === "debugQuote") return this.quote(cx, "debug") !== false;
    if (name.startsWith("search:")) {
      this.filtering = true;
      this.setQuery(name.slice(7), cx);
      this.setSearchField(this.query);
      return true;
    }
    return false;
  }

  // Commands for this mod (keys.json, Herdr's command palette) reach every shown copy; one
  // takes each (ui.js commandTaker).
  commands(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        // A closed pane takes no command, and waits for none again (forget).
        if (this.forgotten) return;
        const sideIds = new Set([PIN_MAP_KEY, TRAJ_MAP_KEY].flatMap((k) => Object.values(shared(k) ?? {})).map((v) => v.pane));
        if (commandTaker({ panes: panes(), me: this.me(), byTerminal: shared(MAP_KEY), trajByTerminal: shared(TRAJ_MAP_KEY), pinnedByTerminal: shared(PIN_MAP_KEY), sideIds, side: Boolean(this.sideKey()), name: c })) this.command(c, cx);
      }
    });
  }

  // A command bound in keys.json (next, previous and the like) is a key by another road: like
  // key(), it wins over a press's pending open (OPEN_WAIT_MS).
  // In the Trajectory, the list's commands move through the ledger instead (LEDGER_CMD).
  // Shown in the Chat's own pane, the Chat's views (ui.js TO_CHAT) go back to the Chat first,
  // as its Chat button does: beside the Chat, commandTaker sends them to the Chat's pane.
  // "inspector" is the Inspector's command, and "trajectory", its name before, the same one
  // (ui.js commandName), but for one case: on the focused Inspector pane "inspector" closes
  // the pane, as the key that opens DevTools closes them (closeInspector). y, and
  // "trajectory", go to the Chat from there as before.
  command(asked, cx) {
    const name = commandName(asked);
    this.openWait = null;
    if (String(asked) === "inspector" && this.trajPane && this.me()?.focused && this.closeInspector(cx)) {
      if (this.debug) this.lastCommand = { n: (this.lastCommand?.n ?? 0) + 1, name: "inspector", acted: true };
      return;
    }
    if (this.traj && !this.trajPane && TO_CHAT.has(String(name).split(":")[0])) this.leaveTraj();
    // The Inspector's command from the Pinned view in the Chat's own pane: back to the list
    // first, since nothing in that view opens it (action). y there still does nothing.
    if (name === "trajectory" && !this.traj && this.view === "pinned" && !this.pinnedPane) this.setView("all");
    const acted = this.traj ? this.ledgerAction(LEDGER_CMD[name] ?? name, cx) : this.action(name, cx);
    // props().debug: the last command's own name (the part before any colon, so a search's
    // text never reaches the report) and whether it acted, for test/herdr-still.sh: Herdr
    // answers ok for any agent-threads.<name>, one we have or not.
    if (this.debug) this.lastCommand = { n: (this.lastCommand?.n ?? 0) + 1, name: String(asked).split(":")[0], acted: Boolean(acted) };
    if (acted) cx.notify();
  }

  // Pins the pane to a transcript the person picked from the guesses.
  pick(c, cx) {
    this.dropCode();
    this.endSelect();
    this.resolveGen = (this.resolveGen ?? 0) + 1;
    this.pinned = c.path;
    this.pinnedOn = this.res.on ?? this.res.found?.on ?? null;
    this.pinnedVia = "picked";
    this.choosing = false;
    this.dropAnchor();
    this.win.reset();
    this.capKey = null;
    this.viewEndKey = null;
    this.dropTop();
    // Each session is let go of, not emptied: what still reaches it (a count's progress, a
    // read in flight) sees it whole, as before it was shared (budget.js letSession).
    if (this.mem) for (const s of this.sessions) letSession(this.mem, s, false);
    this.sessions = [];
    this.sweepLedger();
    this.matchTop = null;
    this.shareSeen = null;
    this.readClaim = null;
    // What the sessions held leaves the window's estimate now (budget.js).
    if (this.mem) this.mem.bytes = 0;
    this.senderHits = null;
    this.open.clear();
    this.full.clear();
    this.sel = null;
    // The selected turn's id holds its session: let it go with the list.
    this.selIdMemo = null;
    this.res = { kind: "resolving" };
    this.resolve(cx);
    cx.notify();
  }

  // ---- the image viewer ----

  // A message's images, full window: this mod again, as a dialog over the whole window, with
  // the decoded files, the one to start at, and the turn for the reading panel beside the
  // image (viewerTurn). Only images that have a file go in.
  openGallery(turn, i) {
    const list = (turn.images ?? []).map((im, j) => {
      const f = this.imgFile(turn, j);
      return f ? { path: f.path, w: f.w ?? 0, h: f.h ?? 0, n: im?.n ?? j + 1, j } : null;
    }).filter(Boolean);
    if (!list.length) return false;
    const at = Math.max(0, list.findIndex((x) => x.j === i));
    this.galleryOpened = { turn: turn.n, at, count: list.length };
    openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: 1, height: 1,
      props: { gallery: { images: list.map(({ j: _j, ...x }) => x), at, title: `#${this.no(turn)}`, panel: this.prefs.viewerReply !== false, turn: this.viewerTurn(turn) } } });
    return true;
  }
  // The turn as the viewer's panel shows it, a copy taken when the viewer opens (a turn still
  // running keeps the reply it had then, and the panel says so): who sent it and when, the
  // prompt, the caption's parts, the reply as Markdown with the link rules applied (and its
  // source for Copy reply), the stats, and the bubble's colours.
  viewerTurn(turn) {
    const { style, theme: bt } = this.bubbleLook(theme(), turn.agent);
    const text = this.replyText(turn) ?? "";
    const md = text.length > FULL_REPLY_CHARS ? cutMd(text, FULL_REPLY_CHARS) : text;
    const prompt = String(this.youSource(turn) ?? "").replace(/\s+$/, "");
    return {
      // no: its number in a session held in part, where it is not n (no()).
      n: turn.n, ...(this.no(turn) !== String(turn.n) ? { no: this.no(turn) } : {}), agent: Boolean(turn.agent), who: turn.agent ? senderLabel(turn.sender, 400) : "User", origin: senderOrigin(turn.sender),
      when: [turn.ts ? when(turn.ts) : null, fmtDuration(turn.durationMs)].filter(Boolean).join(" · "),
      running: !turn.done, asOf: fmtTime(Date.now()),
      cmd: commandParts(turn)?.name ?? null,
      prompt: prompt.slice(0, VIEWER_PROMPT), promptCut: Math.max(0, prompt.length - VIEWER_PROMPT),
      caption: this.captionParts(turn), md: this.linkOne(md).md, copy: text, left: text.length - md.length,
      stats: this.statsFull(turn), size: this.prefs.textSize,
      fill: style.fill, outline: Boolean(style.outline), ink: bt.foreground, sub: bt.muted,
    };
  }
  initGallery(p, cx) {
    const g = p.gallery ?? {};
    const images = Array.isArray(g.images) ? g.images.filter((x) => x && typeof x.path === "string") : [];
    const turn = g.turn && typeof g.turn === "object" ? g.turn : null;
    this.gal = {
      overlay: p.overlay ?? null, images, i: Math.max(0, Math.min(images.length - 1, Math.round(Number(g.at) || 0))), title: String(g.title ?? ""),
      turn, panel: Boolean(turn) && g.panel !== false, top: 0, y: 0, sizes: [], viewH: 0, paints: 0, copied: 0,
      blocks: turn ? replyBlocks(escapeDollars(String(turn.md ?? ""))) : [],
    };
    this.galSize = null;
    // A reply block that is one fenced code block gets the pane's code box: its language, a
    // Copy button and a read-only editor that highlights it (plain text if that fails).
    const t = theme();
    this.gal.code = this.gal.blocks.map((b) => {
      const c = fencedBlock(b);
      if (!c) return null;
      let st = false;
      try {
        st = EditorState.new({
          language: langFor(c.lang), value: c.text, readonly: true, line_numbers: false, folding: false, soft_wrap: true,
          font_family: settings().font_family, font_size: 12,
          syntax: {
            keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
            constant: t.ansi6, boolean: t.ansi1, operator: t.muted, punctuation: t.dim, variable: t.foreground, "string.escape": t.ansi6,
          },
        });
      } catch (e) {
        console.log(`agent-threads: no editor for ${c.lang || "plain"}: ${e?.message ?? e}`);
      }
      return { ...c, st };
    });
    // Without a ScrollHandle (Herdr before 0.1.15) the reply scrolls with the wheel only, and
    // j, k and Space step the images as before.
    this.galScroll = gpuiBase.ScrollHandle?.new?.() ?? null;
    this.h = cx.focus_handle();
    this.after(cx, 0, () => this.h.focus());
    // "agent-threads.galleryNext", galleryPrev, galleryClose, galleryReply (show or hide the
    // panel), galleryCopy, galleryDown and galleryUp (for key bindings, and for a window no
    // keys reach). Other commands are the panes'.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (this.closed) return;
        const act = { galleryNext: "next", galleryPrev: "prev", galleryClose: "close", galleryReply: "panel", galleryCopy: "copy", galleryDown: "down", galleryUp: "up" }[c];
        if (act) this.galleryAct(act, cx);
      }
    });
  }
  galleryStep(d, cx) {
    const n = this.gal.images.length;
    if (n < 2) return;
    this.gal.i = (this.gal.i + d + n) % n;
    cx.notify();
  }
  galleryGo(i, cx) {
    if (i < 0 || i >= this.gal.images.length) return;
    this.gal.i = i;
    cx.notify();
  }
  galleryClose() { if (this.gal.overlay) closeOverlay(this.gal.overlay); }

  // ---- the output viewer --------------------------------------------------------------
  // A tool's output longer than the panel holds (OUT.MAX lines) opens full window, outside the
  // list, as images do: its call, then all of the output the transcript reader kept, wrapped,
  // in a read-only editor that colours it (outLang) and scrolls on its own. Esc or Close
  // shuts it.
  openOutput(r) {
    const c = this.callEntry(r.si, r.id);
    if (!c?.out) return false;
    const n = String(c.out).replace(/\n+$/, "").split("\n").length;
    // Whether the transcript has more of the result than the text here (pages.js outWhole). All
    // there, its lines are the ones shown: calls.sh counts the empty one after a last line end too.
    const more = !outWhole(c);
    openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: 1, height: 1, props: { output: {
      title: `#${r.turn ? this.no(r.turn) : r.no ?? ""} · ${r.name}`, cmd: this.short(callText(r.name, c.input)).slice(0, 400),
      text: String(c.out), lines: n, total: more ? Math.max(n, Number(c.lines) || 0) : n, more, lang: outLang(c.out, c.input, toolKind(r.name)),
    } } });
    this.outputOpened = { key: r.key, lines: n };
    return true;
  }
  // A Mermaid block drawn as text art (diagram.js) in the same viewer, unwrapped and with no
  // line numbers so the drawing keeps its shape. The editor draws indent guides in leading
  // spaces, which would stripe the space left of a box: those are no-break spaces instead.
  // A kind the renderer cannot draw, or source it cannot read, opens the source with a
  // plain note saying so.
  openDiagram(r) {
    const src = String(r.seg?.text ?? "").replace(/\n+$/, "");
    const d = drawDiagram(src);
    const text = d.art ? d.art.replace(/^ +/gm, (m) => "\u00a0".repeat(m.length)) : src;
    const n = text.split("\n").length;
    openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: 1, height: 1, props: { output: {
      title: `#${r.turn ? this.no(r.turn) : ""} · ${d.art ? "Diagram" : "Mermaid source"}`, cmd: "", note: d.error ?? "", wrap: !d.art, numbers: !d.art,
      text, lines: n, total: n, lang: "text",
    } } });
    this.diagramOpened = { key: r.key, drawn: Boolean(d.art) };
    return true;
  }
  initOutput(p, cx) {
    const o = p.output ?? {};
    // The viewer takes the keyboard, so Esc closes it.
    this.h = cx.focus_handle();
    this.after(cx, 0, () => this.h.focus());
    this.outv = { overlay: p.overlay ?? null, title: String(o.title ?? ""), cmd: String(o.cmd ?? ""), text: String(o.text ?? ""),
      lines: Number(o.lines) || 0, total: Number(o.total) || 0, more: o.more === true, st: null, note: String(o.note ?? ""), wrap: o.wrap !== false, numbers: o.numbers !== false };
    try {
      this.outv.st = EditorState.new({
        language: o.lang || "text", value: this.outv.text, readonly: true, line_numbers: this.outv.numbers, folding: false, soft_wrap: this.outv.wrap,
        font_family: settings().font_family, font_size: 12, syntax: this.syntaxColors(theme()),
      });
    } catch (e) {
      console.log(`agent-threads: no editor for the output viewer: ${e?.message ?? e}`);
    }
  }
  outputClose() { if (this.outv?.overlay) closeOverlay(this.outv.overlay); }
  outputView() {
    const t = theme();
    const o = this.outv;
    const mono = this.mono();
    // more: the transcript has, or may have, more than the 24 KB here (openOutput). With as many
    // lines as the whole result the cut is inside the last one, so no line is called missing.
    const lines = o.total > o.lines ? `the first ${o.lines.toLocaleString()} of ${o.total.toLocaleString()} lines` : o.more ? `${plural(o.lines, "line")} in the first 24 KB` : plural(o.lines, "line");
    // The wheel over the output scrolls it alone: the box stops the event (as the rail does).
    // If that stop does not hold, the output still scrolls; there is no list under it.
    const body = o.st ? Editor.new(o.st).size_full()
      : v_flex().id("th-output-plain").size_full().px(10).py(8).overflow_y_scrollbar().text_size(12).font_family(mono).text_color(t.muted)
        .children(o.text.split("\n").slice(0, 5000).map((l) => div().w_full().min_h(18).line_height("18px").when(!o.wrap, (el) => el.whitespace_nowrap()).child(l || " ")));
    return v_flex().id("th-output").size_full().bg(t.background)
      .track_focus(this.h)
      .on_key_down((e) => { if ((e?.key ?? "") === "escape") this.outputClose(); })
      .child(h_flex().h(VIEWER.TOP).flex_none().px(16).gap(10).items_center().border_b(1).border_color(t.border)
        .child(svg(ICON("square-terminal")).size(15).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(13).text_color(t.foreground).child(o.title))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_family(mono).text_color(t.muted).child(o.cmd))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(lines))
        .child(this.galleryButton(t, "th-output-close", "x", "Close (Esc)", null, false, null, () => this.outputClose())))
      .when(o.total > o.lines || o.more, (el) => el.child(div().flex_none().px(16).py(6).text_size(12).text_color(t.dim)
        .child("Threads reads the first 24 KB of a tool's output from the transcript; anything after that is not shown here.")))
      .when(Boolean(o.note), (el) => el.child(div().flex_none().px(16).py(6).text_size(12).text_color(t.dim).child(o.note)))
      .child(div().id("th-output-body").flex_1().min_h(0).p(12)
        .on_scroll_wheel((_e, cx) => cx.stop_propagation())
        .child(div().size_full().rounded(6).border_1().border_color(t.border).overflow_hidden().child(body)));
  }
  galleryKey(e, cx) {
    const act = viewerKey(e, this.gal.panel && Boolean(this.galScroll));
    if (act) this.galleryAct(act, cx);
  }
  galleryAct(act, cx) {
    const g = this.gal;
    if (act === "prev") this.galleryStep(-1, cx);
    else if (act === "next") this.galleryStep(1, cx);
    else if (act === "first") this.galleryGo(0, cx);
    else if (act === "last") this.galleryGo(g.images.length - 1, cx);
    else if (act.startsWith("go:")) this.galleryGo(Number(act.slice(3)), cx);
    else if (act === "close") this.galleryClose();
    else if (act === "panel") this.galleryPanel(!g.panel, cx);
    else if (act === "copy") this.galleryCopy(cx);
    else if (act === "down" || act === "up") {
      if (!g.panel || !this.galScroll) this.galleryStep(act === "down" ? 1 : -1, cx);
      else this.galleryScroll(act === "down" ? 1 : -1, cx);
    }
  }
  // The panel's children, top to bottom: the message, the caption, the reply's blocks
  // (ui.js replyBlocks) and the stats. j and k put the next or the one before at the top.
  galleryParts() { return 2 + Math.max(1, this.gal.blocks.length) + 1; }
  galleryScroll(d, cx) {
    const g = this.gal;
    const n = this.galleryParts();
    // With every part measured: replyScroll's places, from the panel's own estimate of where
    // the view is (g.y), so a wheel scroll in between is taken into account.
    const sized = g.sizes.length === n && g.sizes.every((h) => h >= 0) && g.viewH > 0;
    let steps;
    if (sized) {
      const r = replyScroll(g.sizes, g.viewH, g.y, d);
      if (!r) return;
      g.y = r.y;
      steps = r.steps;
    } else {
      // Not measured yet (the first frame): part by part, going down by way of the end.
      const top = Math.max(0, Math.min(n - 1, g.top + d));
      if (top === g.top) return;
      g.top = top;
      steps = d > 0 && top > 0 ? [n - 1, top] : [top];
    }
    const ask = (g.asks = (g.asks | 0) + 1);
    this.galScroll.scroll_to_item(steps[0]);
    cx.notify();
    if (steps.length < 2) return;
    // A request is used once, after a layout: the second waits until a frame has been drawn
    // since the first (g.paints), and a newer press replaces it.
    const paints = g.paints;
    const second = (tries) => (cx) => {
      if (this.gal !== g || g.asks !== ask) return;
      if (g.paints === paints && tries < 6) { this.after(cx, 30, second(tries + 1)); return; }
      this.galScroll.scroll_to_item(steps[1]);
      cx.notify();
    };
    this.after(cx, 30, second(0));
  }
  // The wheel or trackpad moved the reply: the panel's estimate of where the view is follows,
  // so j and k go on from there.
  // Each part listens, since the scroll area's own scrolling may stop the event before a
  // listener on the area runs; the area listens too, for its padding. The same event reaching
  // both counts once.
  galleryWheel(e, from) {
    const g = this.gal;
    const dy = Number(e?.delta?.y) || 0;
    if (!g || !dy) return;
    const key = `${e?.position?.x},${e?.position?.y},${dy},${e?.touch_phase}`;
    if (from === "area" && g.wheelKey === key) return;
    g.wheelKey = from === "part" ? key : null;
    const total = 4 + g.sizes.reduce((a, h) => a + h, 0) + 20;
    g.y = Math.max(0, Math.min(Math.max(0, total - g.viewH), g.y - dy));
  }
  // i, the Reply button or galleryReply: the panel shows or hides, and settings.json keeps
  // the choice (viewerReply) for the next viewer. The pane watches the file and takes it.
  galleryPanel(on, cx) {
    if (!this.gal.turn) return;
    this.gal.panel = on;
    cx.notify();
    cx.spawn(async () => {
      for (let tries = 0; tries < 3; tries++) {
        const text = await readTextFile(settingsPath(appHome())).catch(() => null);
        if (!writable(text)) return;
        // The panel's state when this save runs: a later press may have changed it.
        const now = this.gal ? this.gal.panel : on;
        try { await saveSettings(appHome(), { ...parseSettings(text).values, viewerReply: now }, text); return; }
        catch { /* another save got there first: read it again */ }
      }
    });
  }
  galleryCopy(cx) {
    const text = String(this.gal.turn?.copy ?? "");
    if (!text) return;
    try { cx.write_to_clipboard(text); } catch (e) { console.log(`agent-threads: clipboard write failed: ${e?.message ?? e}`); return; }
    const at = (this.gal.copied = (this.gal.copied | 0) + 1);
    cx.notify();
    this.after(cx, 1500, (cx) => { if (this.gal.copied === at) { this.gal.copied = 0; cx.notify(); } });
  }
  // The stage a shade off the pane colour (darker in a dark theme, a little darker in a light
  // one), so a white screenshot keeps its edge; the image gets a thin ring too.
  galleryLook(t) {
    const dark = (contrast(t.background, "#000000") ?? 1) < (contrast(t.foreground, "#000000") ?? 21);
    return { dark, stage: mix(t.background, "#000000", dark ? 0.25 : 0.055), ring: alpha(t.foreground, dark ? 0.08 : 0.14) };
  }
  galleryView() {
    const t = theme();
    const g = this.gal;
    g.paints = (g.paints | 0) + 1;
    const n = g.images.length;
    const f = g.images[g.i];
    const z = this.zoom();
    const W = (this.galSize?.width ?? 1200) / z;
    const H = (this.galSize?.height ?? 800) / z;
    const L = viewerLayout(W, H, g.panel);
    const look = this.galleryLook(t);
    const box = galleryBox(f, L.room.w, L.room.h);
    const btn = (id, icon, tip, on, act) => div().id(id).flex_none().size(40).rounded(20).flex().items_center().justify_center()
      .bg(alpha(t.foreground, 0.08)).text_color(on ? t.foreground : t.dim).when(!on, (el) => el.opacity(0.35))
      .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.foreground, 0.16))))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); if (on) act(cx); })
      .child(svg(ICON(icon)).size(20));
    const label = f ? [`${g.title} · Image ${g.i + 1} of ${n}`, `[Image #${f.n}]`, f.w > 0 ? `${f.w}×${f.h}` : null].filter(Boolean).join(" · ") : "No image";
    // The row and the column centre their children across, so the stage asks for the full
    // height (beside the panel) or width (above it).
    const stage = v_flex().flex_1().min_w(0).min_h(0).bg(look.stage).when(L.wide, (el) => el.h_full()).when(!L.wide, (el) => el.w_full())
      .child(h_flex().flex_1().min_h(0).items_center().justify_between().px(12)
        .child(btn("th-gallery-prev", "chevron-left", "Previous image (Left)", n > 1, (cx) => this.galleryStep(-1, cx)))
        .child(h_flex().flex_1().min_w(0).h_full().items_center().justify_center()
          .child(f ? div().w(box.w).h(box.h).flex_none().rounded(6).overflow_hidden().border_1().border_color(look.ring).child(image(f.path).size_full()) : div()))
        .child(btn("th-gallery-next", "chevron-right", "Next image (Right)", n > 1, (cx) => this.galleryStep(1, cx))))
      .child(this.galleryStrip(t, L, look));
    return v_flex().id("th-gallery").size_full().bg(t.background)
      .track_focus(this.h)
      .on_key_down((e, cx) => this.galleryKey(e, cx))
      .on_size_change((size, cx) => {
        if (Math.abs((this.galSize?.width ?? 0) - size.width) > 1 || Math.abs((this.galSize?.height ?? 0) - size.height) > 1) { this.galSize = size; cx.notify(); }
      })
      .child(h_flex().h(VIEWER.TOP).flex_none().px(16).gap(10).items_center().border_b(1).border_color(t.border)
        .child(svg(ICON("image")).size(15).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(label))
        .when(Boolean(g.turn), (el) => el.child(this.galleryButton(t, "th-gallery-reply", L.wide ? "panel-right" : "panel-bottom", "Reply", "i", g.panel,
          g.panel ? "Hide the prompt and reply (i)" : "Show the prompt and reply (i)", (cx) => this.galleryPanel(!g.panel, cx))))
        .child(this.galleryButton(t, "th-gallery-close", "x", "Close (Esc)", null, false, null, () => this.galleryClose())))
      .child((L.wide ? h_flex() : v_flex()).flex_1().min_h(0).min_w(0)
        .child(stage)
        .when(g.panel, (el) => el.child(this.galleryPanelView(t, L))));
  }
  // A top-line or footer button: an icon, a label and its key.
  galleryButton(t, id, icon, text, key, on, tip, act) {
    return div().id(id).flex_none().h(28).px(10).rounded(6).flex().items_center().gap(6).cursor_pointer()
      .border_1().border_color(t.border).text_size(12.5).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.hover))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_click((_e, cx) => { cx.stop_propagation(); act(cx); })
      .child(svg(ICON(icon)).size(13).flex_none()).child(text)
      .when(Boolean(key), (el) => el.child(div().px(4).rounded(4).border_1().border_color(t.border).text_size(10.5).font_family(this.mono()).text_color(t.dim).child(key)));
  }
  // Under the image, every image of the message as a thumbnail; a click goes to it.
  galleryStrip(t, L, look) {
    const g = this.gal;
    // Centred while it fits; wider than the stage it starts at the left edge and scrolls, so
    // the first thumbnails are never pushed out of reach.
    return h_flex().id("th-gallery-strip").h(L.strip).flex_none().items_center().overflow_x_scroll()
      .child(h_flex().flex_none().mx_auto().h_full().items_center().gap(8).px(16).children(g.images.map((im, j) => {
        const on = j === g.i;
        const k = im.w > 0 && im.h > 0 ? im.w / im.h : 1.4;
        const w = Math.round(L.thumb * Math.max(0.5, Math.min(2.4, k)));
        return div().id(`th-gallery-thumb-${j}`).flex_none().p(2).rounded(7).border_2().border_color(on ? t.accent : alpha(t.accent, 0))
          .cursor_pointer().tooltip(`[Image #${im.n}]${j < 9 ? ` (${j + 1})` : ""}`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.galleryGo(j, cx); })
          .child(div().w(w).h(L.thumb).rounded(5).overflow_hidden().border_1().border_color(look.ring).when(!on, (el) => el.opacity(0.55))
            .hover((s) => s.opacity(on ? 1 : 0.85))
            .child(image(im.path).size_full()));
      })));
  }
  // The reading panel: the turn's number, sender and time, then a scroll area with the prompt
  // in its bubble (the on-screen image's label marked, each label a way to its image), the
  // caption, the reply as Markdown and the stats, then Copy reply.
  galleryPanelView(t, L) {
    const g = this.gal;
    const turn = g.turn;
    const rt = readType(turn.size);
    const head = turn.running ? `Still running · the reply as of ${turn.asOf}` : turn.when;
    const pad = (el) => el.pl(L.padX).pr(L.padX);
    const reply = g.blocks.length
      ? g.blocks.map((b, k) => div().w_full().when(k > 0, (el) => el.pt(Math.round((12 * rt.size) / 13))).text_size(rt.size).line_height(`${rt.line}px`)
        .child(g.code?.[k] ? this.galleryCode(t, g.code[k], k, L) : this.readFont(div().w_full().opacity(READ_INK)).child(TextView.markdown(`th-gallery-md-${k}`, b).selectable(false).w_full())))
      : [div().text_size(rt.size).text_color(t.dim).child(turn.running ? "No reply yet." : "No reply.")];
    return v_flex().id("th-gallery-panel").flex_none().min_h(0).min_w(0).bg(t.background)
      .when(L.wide, (el) => el.w(L.panelW).h_full().border_l(1).border_color(t.border))
      .when(!L.wide, (el) => el.h(L.panelH).w_full().border_t(1).border_color(t.border))
      .child(pad(h_flex().h(VIEWER.HEAD).flex_none().gap(8).items_center().text_size(12.5).text_color(t.dim))
        .child(div().flex_none().font_family(this.mono()).text_color(t.muted).child(`#${this.no(turn)}`))
        .child(div().flex_none().child("·"))
        .child(div().flex_none().font_medium().text_color(t.muted).child(turn.who))
        .child(div().flex_1().min_w(0).truncate().text_right().child(head)))
      .child(pad(v_flex().id("th-gallery-scroll").flex_1().min_h(0).overflow_y_scrollbar().when(Boolean(this.galScroll), (el) => el.track_scroll(this.galScroll)).pt(4).pb(20))
        .on_size_change((size) => { g.viewH = size.height; })
        .on_scroll_wheel((e) => this.galleryWheel(e, "area"))
        // The message, the caption, each reply block and the stats are the scroll area's own
        // children, as galleryParts counts them for j and k; each reports its height.
        .children([
          this.galleryPrompt(t, turn, rt, L),
          h_flex().pb(8).gap_x(6).flex_wrap().items_center().text_size(12.5).text_color(t.dim)
            .children(turn.caption?.length ? turn.caption.map(([icon, text], i) => h_flex().h(18).gap(5).items_center()
              .when(i > 0, (el) => el.child(div().child("·")))
              .when(icon === "name", (el) => el.child(div().font_semibold().text_color(t.muted).child(text)))
              .when(icon !== "name", (el) => el.child(svg(ICON(icon)).size(13).flex_none()).child(text))) : [div().h(4)]),
          ...reply,
          v_flex().pt(6)
            .when(turn.left > 0, (el) => el.child(div().pb(6).text_size(11.5).italic().text_color(t.dim).child(`… ${turn.left.toLocaleString()} more characters not shown`)))
            .child(div().min_w(0).text_size(11.5).font_family(this.mono()).text_color(t.dim).child(turn.stats || " ")),
        ].map((el, k) => el.id(`th-gallery-part-${k}`).on_size_change((size) => { g.sizes[k] = size.height; }).on_scroll_wheel((e) => this.galleryWheel(e, "part")))))
      .child(pad(h_flex().h(VIEWER.FOOT).flex_none().gap(8).items_center().border_t(1).border_color(t.border))
        .child(this.galleryButton(t, "th-gallery-copy", g.copied ? "check" : "copy", g.copied ? "Copied" : "Copy reply", "c", false, "Copy the reply as Markdown (c)", (cx) => this.galleryCopy(cx)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(12).text_color(t.dim).child(this.galScroll ? "j / k scroll the reply · i hides it" : "i hides the reply")));
  }
  // A fenced code block in the panel, as the open turn draws one: the language and Copy on a
  // head, then the highlighted code, up to CODE_LINES wrapped rows (a taller one scrolls
  // inside, and says so). Rows are wrapped at the panel's text width, less the box's border
  // and the editor's inset, at 12 px mono (codePer in the list).
  galleryCode(t, c, k, L) {
    const mono = this.mono();
    const copied = this.gal.codeCopied === k;
    const textW = L.wide ? L.panelW - 2 * L.padX : Math.min(VIEWER.MEASURE, L.stageW - 2 * L.padX);
    const rows = Math.max(1, codeRows(c.text, (textW - 18) / (12 * MONO_EM)));
    const shown = Math.min(CODE_LINES, rows);
    return v_flex().w_full()
      .child(h_flex().h(28).pl(10).pr(4).gap(6).items_center().rounded_t(7).bg(t.chrome).border_1().border_color(t.border)
        .child(div().flex_1().text_size(11.5).font_family(mono).text_color(t.dim).child(c.lang))
        .child(h_flex().id(`th-gallery-code-copy-${k}`).h(22).px(7).gap(5).items_center().rounded(5).cursor_pointer().text_size(11.5)
          .text_color(copied ? t.ansi2 : t.muted).when(copied, (el) => el.bg(alpha(t.ansi2, 0.13)))
          .when(!copied, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .tooltip("Copy this code")
          .on_click((_e, cx) => { cx.stop_propagation(); this.galleryCopyCode(k, cx); })
          .child(svg(ICON(copied ? "check" : "copy")).size(12)).child(copied ? "Copied" : "Copy")))
      .child(div().w_full().h(shown * CODE_LINE + 16).rounded_b(7).overflow_hidden().border_1().border_t(0).border_color(t.border).bg(t.background)
        .text_size(12).line_height(`${CODE_LINE}px`)
        .child(c.st ? Editor.new(c.st).size_full().py(6) : this.plainCode(t, `th-gallery-code-${k}`, c.text, mono, true)))
      .when(rows > CODE_LINES, (el) => el.child(div().pt(6).text_size(11.5).line_height("18px").truncate().text_color(t.dim)
        .child(`${plural(rows, "row")} · scrolls inside`)));
  }
  galleryCopyCode(k, cx) {
    const g = this.gal;
    const text = g.code?.[k]?.text;
    if (text == null) return;
    try { cx.write_to_clipboard(text); } catch (e) { console.log(`agent-threads: clipboard write failed: ${e?.message ?? e}`); return; }
    const at = (g.codeAt = (g.codeAt | 0) + 1);
    g.codeCopied = k;
    cx.notify();
    this.after(cx, 1500, (cx) => { if (this.gal === g && g.codeAt === at) { g.codeCopied = null; cx.notify(); } });
  }
  // The person's message in its bubble on the right (an agent's outlined, on the left), as
  // plain text in the bubble's ink. A line with an [Image #N] label is drawn a word at a
  // time, so the label can be marked (the image on screen) and clicked (goes to its image).
  // A run of quote lines ("> ") is drawn as the bubble draws it: without the marker, muted
  // and smaller, behind one bar (an absolute box as tall as the run, since its lines wrap).
  galleryPrompt(t, turn, rt, L) {
    const g = this.gal;
    const shown = g.images[g.i]?.n;
    // The prompt's lines as promptParts segments them: a pasted block's wrapper tags are
    // gone and its body is verbatim, so a shell transcript's ">" lines keep their marker.
    const entries = promptParts(String(turn.prompt ?? ""), 1000).flatMap((r) => r.lines.map((l) => ({ text: l, quote: r.quote, paste: Boolean(r.paste) })));
    const lines = entries.slice(0, 400);
    const ink = turn.ink ?? t.foreground;
    const tag = (p, li, k) => {
      const j = g.images.findIndex((x) => x.n === p.n);
      const on = p.n === shown;
      return div().id(`th-gallery-tag-${li}-${k}`).flex_none().px(5).rounded(5).text_color(ink)
        .when(on, (el) => el.bg(alpha(ink, 0.2)).border_1().border_color(alpha(ink, 0.35)))
        .when(!on && j >= 0, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(ink, 0.12))))
        .when(j >= 0, (el) => el.on_click((_e, cx) => { cx.stop_propagation(); this.galleryGo(j, cx); }))
        .child(p.t);
    };
    const line = (text, li, color = ink) => {
      const pieces = labelPieces(text);
      if (!pieces.some((p) => p.n != null)) return div().min_h(rt.line).text_color(color).child(text || " ");
      return h_flex().flex_wrap().min_h(rt.line).items_center().children(pieces.flatMap((p, k) => (p.n != null ? [tag(p, li, k)]
        : p.t.split(/(?<=\s)/).filter(Boolean).map((w) => div().text_color(color).child(w.replace(/\s$/, " "))))));
    };
    const sub = turn.sub ?? t.muted;
    const blocks = [];
    for (let li = 0; li < lines.length; li++) {
      if (!lines[li].quote) { blocks.push(line(lines[li].text, li)); continue; }
      const quoted = [];
      for (; li < lines.length && lines[li].quote; li++) quoted.push(line(lines[li].text, li, sub));
      li--;
      blocks.push(div().relative().min_w(0).pl(QUOTE_INSET).text_size(rt.small)
        .child(div().absolute().left(0).top(3).bottom(3).w(2).rounded(1).bg(turn.agent ? sub : alpha(ink, 0.28)))
        .children(quoted));
    }
    const body = this.readFont(v_flex().min_w(0).text_size(rt.size).line_height(`${rt.line}px`))
      .when(Boolean(turn.cmd), (el) => el.child(div().text_color(turn.sub ?? t.muted).font_family(this.mono()).text_size(12.5).child(turn.cmd)))
      .children(blocks)
      .when(entries.length > lines.length, (el) => el.child(div().text_size(11.5).italic().text_color(turn.sub ?? t.dim).child(`… ${plural(entries.length - lines.length, "more line")} not shown`)))
      .when(turn.promptCut > 0, (el) => el.child(div().text_size(11.5).italic().text_color(turn.sub ?? t.dim).child(`… ${turn.promptCut.toLocaleString()} more characters not shown`)));
    const max = Math.round((L.wide ? L.panelW - 2 * L.padX : Math.min(VIEWER.MEASURE, L.stageW - 2 * L.padX)) * 0.92);
    return h_flex().w_full().pb(14).when(!turn.agent, (el) => el.justify_end())
      .child(div().max_w(max).min_w(0).px(14).py(9).bg(turn.fill ?? alpha(t.foreground, 0.08))
        .when(Boolean(turn.outline), (el) => el.border_1().border_color(t.border))
        .when(!turn.agent, (el) => el.rounded_tl(16).rounded_tr(16).rounded_bl(16).rounded_br(4))
        .when(Boolean(turn.agent), (el) => el.rounded_tl(4).rounded_tr(16).rounded_bl(16).rounded_br(16))
        .child(body));
  }

  // ---- drawing ----

  // A render that did not reach its end was stopped by Herdr (an error is caught and clears the
  // mark): the next CUT_MS draw without reshaping or measuring, so the pane gets a frame.
  render(cx) { return hostScope(() => this.renderIn(cx)); }
  renderIn(cx) {
    // A copy a reload replaced, still drawn because the reload failed (forget).
    if (this.forgotten) return div().size_full().p(16).text_size(13).child("Agent Threads was updated. Close this pane and open it again.");
    // A draw while resting means the window may be on screen again: wake at once, not at the
    // next tick. The link's held pushes and its ack, the reads and the draw they ask for all run
    // outside this draw; a tick that found the window hidden again meanwhile leaves them resting.
    if (this.resting && windowShown()) {
      this.resting = false;
      this.after(cx, 0, (cx) => { if (this.resting) return; this.wsRest(false); this.wake(cx); });
    }
    if (this.drawingRow) this.rowCut(this.drawingRow);
    // A draw is something happening: the 120 ms timer runs from here (fastWake).
    this.fastWake(cx);
    // A placement's lift (letGo) is for the one layout that lands it, gone before anything in
    // this frame builds the list's heights.
    if (this.anchorLift || this.anchorSlot) { this.anchorLift = 0; this.anchorSlot = null; this.fitKey = null; }
    if (this.renderOpen) {
      this.renderOpen = false;
      this.cutUntil = now() + CUT_MS;
      this.renderCuts = (this.renderCuts ?? 0) + 1;
      // The marks for the next draw are cleared by the timers they asked for, which a stopped
      // render may have lost: left set, they never asked again, and a rows build never went on.
      this.buildNext = false;
      this.shapeNext = false;
      this.findNext = false;
      this.probeNext = false;
      // So are the sender count's next draw and a held column's draw once the pane is still.
      this.countNext = false;
      this.holdNext = false;
      this.tlNext = false;
      // A scroll the stopped render took on (the jump to the newest turn, a return to a pin)
      // is asked for again: it was taken before the list was drawn. Not after the reader's
      // wheel since that render, which dropped it (listWheel) and is the newer word, as for
      // the landing's timed asks; and not the end under a jump made since (a key, the rail, a
      // pin), which would lose to it.
      const want = this.renderWant;
      if (want && (this.wheelN ?? 0) === (want.wheels ?? 0)) {
        if (want.toBottom && !this.scrollTo) this.toBottom = true;
        if (want.scrollTo && !this.scrollTo) this.scrollTo = want.scrollTo;
      }
      // Counted at once: a render that is stopped too would never reach the end of the frame.
      this.publishCuts();
    }
    // Another pane read more of the session this one shows (followShared): inside the stop
    // watch (renderOpen), and before renderWant, which keeps any jump it asks for.
    this.renderOpen = true;
    this.waitNow = null;
    // A throw (not a stop, which runs no catch) leaves no stop watch set, as one from frame does.
    try { this.followShared(cx); } catch (err) { this.renderOpen = false; throw err; }
    // Herdr asks for no render after one it stopped: the 120 ms timer asks for the next.
    this.renderWant = { toBottom: this.toBottom, scrollTo: this.scrollTo, wheels: this.wheelN ?? 0 };
    const light = this.cutUntil > now();
    this.renderAt = now();
    // One budget a draw; while rows are built over several draws (rowJob), one for them all,
    // as before.
    if (!this.rowJob) this.shapeSpent = 0;
    const spent = this.shapeSpent ?? 0;
    this.buildSpent = 0;
    this.shapeFrame = (this.renders ?? 0) + 1;
    this.renderOpen = true;
    let out;
    try { out = this.frame(cx, light); } catch (e) { this.renderOpen = false; throw e; }
    this.renderOpen = false;
    const rw = this.rewrap;
    if (rw) {
      rw.ms += now() - this.renderAt;
      if (!this.rowJob && !(this.shapeLeft > 0) && !this.staleRows?.length && !(this.probeLeft > 0)) {
        if (rw.full) this.rewrapMs = rw.ms;
        this.rewrap = null;
      }
    }
    // The draw's cost apart from reshaping and building rows sets the next draw's time for them.
    this.frameBase = Math.max(0, now() - this.renderAt - Math.max(0, (this.shapeSpent ?? 0) - spent) - (this.buildSpent ?? 0));
    return out;
  }

  // Reshaping time left for this draw: none while a stopped render is being recovered from.
  shapeMax() {
    if (this.light) return -1;
    if (this.shapeBudget != null) return this.shapeBudget;
    return Math.max(SHAPE_MIN_MS, Math.min(SHAPE_MS, this.frameRoom() / 2));
  }
  // A slice of a rows build.
  buildMax() { return Math.max(BUILD_MIN_MS, Math.min(BUILD_MS, this.frameRoom() / 2)); }
  frameRoom() { return FRAME_AIM_MS - (this.frameBase ?? 0); }
  // One reshaping budget a draw: rows() can be asked for more than once in a draw, and each
  // ask used to start the budget again. Outside a render (tests), each ask starts it.
  shapeStart() {
    if (this.renderOpen && this.shapeFrame === this.renders) return;
    this.shapeSpent = 0;
  }

  frame(cx, light) {
    if (this.gal) return this.galleryView();
    if (this.outv) return this.outputView();
    if (this.launcher) return this.opener?.lost ? div().size_full().p(16).text_size(13).child(`Click this pane to show its ${this.opener.want === "pinned" ? "Chat" : "Inspector"}, or close it.`) : div();
    this.light = light;
    this.renders = (this.renders ?? 0) + 1;
    this.monoFont = null;
    if (this.stickStep) this.applyStick();
    this.fitColumn();
    // A column held through a drag (fitColumn): a draw once the pane has been still.
    if (this.widthHeld && !this.holdNext) {
      this.holdNext = true;
      this.after(cx, Math.max(0, REWRAP_PAUSE_MS - (Date.now() - (this.sizeAt ?? 0))) + 5, (cx) => { this.holdNext = false; cx.notify(); });
    }
    this.react(cx);
    // Here and not in rows(): the timing report changes the selection for a moment.
    if (this.pinVisit && this.sel !== this.pinVisit) this.pinVisit = null;
    if (this.pinResume && this.sel !== this.pinResume.key) this.pinResume = null;
    if (this.pinAgain && this.sel !== this.pinAgain) this.pinAgain = null;
    this.publishDrawError(cx);
    this.publishCuts();
    // The Trajectory, in its own pane or in this one: the ledger only, with its own list.
    if (this.traj) return this.trajFrame(cx);
    this.rows();
    this.syncOutEditors(cx);
    // Rows left with their old shape (SHAPE_MS): the next frame goes on with them.
    // A rows build left for later slices (buildStep): the next frame goes on with it.
    if (this.rowJob && !this.buildNext) {
      this.buildNext = true;
      this.after(cx, 0, (cx) => { this.buildNext = false; cx.notify(); });
    }
    // A search still being counted: this draw's slice of it (findStep, once a draw, whether or
    // not the field is drawn), and the next frame goes on. Its newest match still to be gone
    // to waits on the rows, which ask for their own frames above.
    if (this.filterText()) this.findStep();
    if (this.filterText() && !this.searchDone() && !this.findNext) {
      this.findNext = true;
      this.after(cx, 0, (cx) => { this.findNext = false; cx.notify(); });
    }
    if ((this.shapeLeft > 0 || this.staleRows?.length) && !this.shapeNext) {
      this.shapeNext = true;
      this.after(cx, this.light ? Math.max(0, this.cutUntil - now()) : 0, (cx) => {
        this.shapeNext = false;
        // Closed rows are reshaped where they are; interim texts and estimates left out of
        // time are in open turns, which a rebuild brings back.
        // Only the open and running turns are built again (spliceRows), or every row if not.
        if (this.otherLeft) { this.againOpen = true; this.rowsKey = this.rowsKey == null ? null : "again"; } else this.reshapeDue = true;
        cx.notify();
      });
    }
    const t = theme();
    const focusedPanel = this.h.is_focused() || this.input && this.filtering;
    if (this.debug) this.measure();
    const floating = this.floating();
    const banners = this.banners(t);
    // The day at the top of the list, read before the list draws (body), for the day pill.
    this.stickyNow = null;
    const root = v_flex()
      .id("threads-root")
      .track_focus(this.h)
      // The pointer in the pane: the floating top shows its icons. Leaving it, it is on no
      // pin's row (hoverPin).
      .on_hover((on, cx) => {
        if (!on && this.hoverPin) { this.hoverPin = null; cx.notify(); }
        if (Boolean(on) !== Boolean(this.paneHover)) { this.paneHover = Boolean(on); cx.notify(); }
      })
      .on_key_down((e, cx) => this.key(e, cx))
      .when(this.settingsOpen, (el) => this.cardKeyContext(el))
      .on_modifiers_changed((e, cx) => this.cmdUp(e, cx))
      // Asked of the element, not of a version: an older Herdr has no such method and the
      // pause alone ends the hold.
      .when("on_window_mouse_up" in v_flex(), (el) => el.on_window_mouse_up("left", (_e, cx) => this.released(cx)))
      // Zoomed px from on_size_change, design px everywhere else (zoom()).
      .on_size_change((size, cx) => {
        const h = size.height / this.zoom();
        if (this.rootH == null || Math.abs(h - this.rootH) > 1) { this.rootH = h; cx.notify(); }
        const w = size.width / this.zoom();
        if (this.mem) this.mem.size = { w, h };
        this.measuredWidth = size.width;
        if (!this.forcedWidth && Math.abs(w - (this.paneW ?? -9)) > 1) { this.paneW = w; this.sizeAt = Date.now(); this.fitColumn(); this.shareWidth(); cx.notify(); }
      })
      .size_full().min_h(0).relative()
      .bg(t.background).text_color(t.foreground).text_size(13)
      .when(!floating, (el) => el.child(this.header(t)).children(banners))
      .when(floating && this.topBlock(banners), (el) => el.child(this.topPanels(t, banners)))
      .child(this.body(t, focusedPanel, cx))
      .when(floating, (el) => el.child(this.floatTop(t, focusedPanel)))
      .when(Boolean(this.prefs.keyHints), (el) => el.child(this.footer(t)))
      .when(this.statusShown(), (el) => el.child(this.statusRow(t)))
      .when(this.pillShown(), (el) => el.child(this.pillView(t)))
      .when(!Popup && Boolean(this.detailsTurn()), (el) => el.child(this.detailsView(t)))
      .when(this.keysOpen, (el) => el.child(this.keySheetView(t)))
      .when(this.settingsOpen, (el) => el.child(this.settingsCard(t, cx)))
      .when(Boolean(this.toast), (el) => el.child(this.toastView(t)));
    // A sender rule's count the card above left for the next draw (senderMatches). Taken
    // here each draw, so once the editor is not drawn (closed, its page left, the card
    // closed) or its draft stops compiling, no next draw is asked for.
    // The count's progress holds the sessions and turns it read: a draw that drew no count
    // drops it, so a closed editor, or sessions the pane no longer follows, are not kept.
    if (!this.senderHitsDrawn) this.senderHits = null;
    this.senderHitsDrawn = false;
    if (this.senderHitsLeft) {
      this.senderHitsLeft = false;
      if (!this.countNext) {
        this.countNext = true;
        this.after(cx, 0, (cx) => { this.countNext = false; cx.notify(); });
      }
    }
    return root;
  }

  // props().debug: how long the last full build of the rows took (buildMs, its slices added
  // up; a splice of opened or closed turns is not counted, and it reads 0.0 before the first
  // build), a memoised ask, and whether alpha() reads every colour of every theme. Asked before
  // the first draw (report), the memo figure can include that first build. It builds nothing
  // itself: a build forced on every draw left a long session's rows mid-build at the start of
  // each draw, so the reshaping time never came back (render), and the rows stayed blank while
  // the pane drew about 40 times a second.
  measure() {
    const b = now();
    this.rows();
    const c = now();
    // Moving the selection: what j/k cost.
    const keep = this.sel;
    this.sel = this.rowsMemo[0]?.key ?? null;
    this.rows();
    this.sel = keep;
    this.rows();
    const d = now();
    if (this.alphaOk == null) {
      const all = themes().flatMap((x) => Object.values(x.colors ?? {})).filter((v) => typeof v === "string");
      this.alphaOk = `${all.filter((v) => /^#[0-9a-f]{8}$/.test(alpha(v, 0.5))).length}/${all.length}`;
    }
    this.timing = `rows ${(this.buildMs ?? 0).toFixed(1)} ms · memo ${(c - b).toFixed(2)} ms · move ${((d - c) / 2).toFixed(2)} ms · ${this.rowsMemo.length} items · alpha ${this.alphaOk}`;
  }

  narrow() { return this.width < 300; }
  // The pane's own width, and the column the turns are laid out in (ui.js columnWidth): the
  // text, at most a reading line, with the side gutters left and right of it, centred. Before
  // the pane has measured itself (and in tests that set width) both are this.width.
  pw() { return this.paneW ?? this.width; }
  // The pane's px as Herdr's layout gives it (the frame in), which the compact Trajectory goes
  // by: rounded as everywhere else, so a 200 px pane at zoom 1.25 (199.99) is 200.
  trajPx() { return Math.round(this.pw()) + PANE_FRAME; }
  // The left button released anywhere in the window (Herdr 0.1.18 and later), which ends a
  // drag on a divider: a column held through it takes the pane's width now, not after the
  // pause. Any release counts, since only a held column acts on it.
  released(cx) {
    this.dragUpAt = Date.now();
    if (this.widthHeld) cx.notify();
  }
  fitColumn() {
    if (this.forcedWidth || this.paneW == null) return;
    const step = this.paneStep();
    const w = columnWidth(this.paneW, this.prefs.textSize, step);
    if (Math.abs(w - this.width) <= 0.5 && step === this.colStep) { this.widthHeld = false; return; }
    // The pane resized less than REWRAP_PAUSE_MS ago: the column keeps its width, centred in a
    // wider pane and cut off on the right in a narrower one, until it is still (frame asks
    // for a draw then) or the button is released (released). The first width the pane
    // measures is taken at once.
    if (this.colFit && this.baseRows && resizing(Date.now(), this.sizeAt, this.dragUpAt) && this.rewrapCostly()) { this.widthHeld = true; return; }
    const first = !this.colFit;
    this.width = w;
    this.colStep = step;
    this.colFit = true;
    this.widthHeld = false;
    // The re-wrap's draw time is counted (render) until nothing is left to build, shape or
    // measure. A full one: no layout kept for this width.
    if (!first) this.rewrap = { ms: 0, full: !this.keptBases?.has(this.sigBase()) };
    // The place on screen is kept across the rows built for it (buildStep, takeAnchor).
    if (!first) this.anchorDue = true;
  }
  rewrapCostly() {
    if (this.rewrap && this.rewrap.ms > HOLD_WORK_MS) return true;
    if (this.rewrapMs != null) return this.rewrapMs > HOLD_WORK_MS;
    return this.sessions.reduce((n, x) => n + x.turns.length, 0) > HOLD_TURNS;
  }
  // How far the column sits in from the pane's left edge.
  colLeft() { return Math.max(0, (this.pw() - this.width) / 2); }
  // From the pane's edge to the text: the side gutter.
  side() { return this.colLeft() + ROW.PAD_X; }
  // Opened by Cmd-Shift-T: once the pane and the settings are read, a pane wider than the
  // reading width (its step's, readingPx) shrinks to it. A narrower one keeps what it was given.
  fitOnOpen() {
    if (this.paneW == null || !this.prefsLoaded) return;
    const me = this.me();
    const map = shared(FIT_KEY);
    if (!me || !map?.[me.pane]) return;
    const { [me.pane]: _, ...rest } = map;
    setShared(FIT_KEY, rest);
    // The split halved the terminal's room between it and this pane, at equal weights: the
    // row is twice this pane's first width, while the tab has the two of them alone (openRow).
    const sib = this.rowSibling(me);
    this.openRow = sib ? { sib, room: 2 * (this.paneW + PANE_FRAME) } : null;
    const px = this.readingPx();
    if (this.paneW > px + 2) this.sizeTo(px);
    else this.toWeight();
  }
  // The column's step (ui.js columnStep), from the pane's px size (its measured width and the
  // frame, as Herdr and a person count it): the step the pane wants now (paneStep), and the
  // one the column shows (chars), which follows it in fitColumn, held through a drag as the
  // width is. 70 until the pane has measured itself.
  paneStep() { return columnStep(this.paneW == null ? NaN : this.paneW + PANE_FRAME, this.prefs.textSize, this.colStep ?? null); }
  chars() { return this.colStep ?? STEPS[0]; }
  // The width of the column's step, its line and the widest gutters (ui.js fitWidth): what w
  // and the fit button size the pane to, and what Cmd-Shift-T opens it at.
  readingPx() { return fitWidth(this.prefs.textSize, this.colStep ?? this.paneStep()); }
  // Herdr 0.1.16 drags a divider by setting the px of the pane beside it that has a px size
  // (window.rs drag_to), and the panes sized by weight share what is left, those past the
  // other edge too: a Threads pane at a px width grows or shrinks from both edges, whichever
  // one is dragged. A pane at a weight moves only the divider dragged, and changes with the
  // window. So after each px resize this pane asks for (sizeTo), and when Threads opens, a
  // split fails or the Pinned column closes, the main pane goes to a weight that keeps its
  // width (toWeight), once the pane has been still for 300 ms. Never on a size change alone,
  // which may be a drag still going on: after a drag the pane never resizes itself, and its
  // column steps with it (fitColumn). Not in the Pinned or the Trajectory pane, not with
  // either open beside it (- and = keep both at px; it converts when that pane closes), and
  // not zoomed (it converts once unzoomed).
  sizeTo(px) {
    const me = this.me();
    if (!me) return;
    this.weighing = null;
    // At a weight until now: that weight and the width it gives are a measure of the row as
    // it is (the window may have changed size), for the next weight's first ask.
    if (this.weightNow != null && this.paneW != null) this.lastPoint = [this.weightNow, this.paneW + PANE_FRAME];
    this.weightNow = null;
    run("layout.resize", { id: me.pane, px });
    this.weighAfter = { px, until: Date.now() + 1500 };
  }
  // The px applied (or 1.5 s gone by) and the width still for 300 ms, so a window being
  // resized is not measured: the weight. The column closed: 500 ms for the row to settle.
  weighSoon() {
    const a = this.weighAfter;
    const still = Date.now() - (this.sizeAt ?? 0) >= 300;
    if (a && this.paneW != null && still && (Math.abs(this.paneW + PANE_FRAME - a.px) <= 2 || Date.now() > a.until)) { this.weighAfter = null; this.toWeight(); }
    // Unzoomed: 500 ms for the row to settle, as after the column closes.
    if (this.weighZoomed) {
      const me = this.me();
      if (me && !me.zoomed) { this.weighZoomed = false; this.weighAt = Date.now() + 500; }
    }
    if (this.weighAt != null && Date.now() >= this.weighAt) { this.weighAt = null; this.toWeight(true); }
  }
  // The one other pane in this pane's tab, when there is exactly one: the terminal the split
  // came from, and with it the whole row. Else null.
  rowSibling(me) {
    const under = this.trajBottomId();
    const others = panes().filter((p) => p.tab === me.tab && p.pane !== me.pane && p.pane !== under);
    return others.length === 1 ? others[0].pane : null;
  }
  // The first weight of the probe after Threads opens: the row it measured at the split, and
  // the terminal beside it set to weight 1 so the others' weights are known, give the weight
  // for n0 at once. With no measure or line, weight 1 would lay the pane out at the terminal's
  // weight against an unknown one, up to the whole row's width for a moment (the owner saw it
  // open wide). Only while the tab still holds the two panes alone and the row has room past
  // n0. Used once.
  openWeight(me, n0) {
    const o = this.openRow;
    this.openRow = null;
    if (!o || o.room <= n0 || this.rowSibling(me) !== o.sib) return null;
    run("layout.resize", { id: o.sib, weight: 1 });
    return Number((n0 / (o.room - n0)).toPrecision(5));
  }
  // weightNow: the weight this pane last set and has kept since. A drag changes it but leaves
  // a weight, so there is nothing to do; force: the column was open, and its pane may have
  // set this one's px (- and =, w).
  toWeight(force = false) {
    if ((this.weightNow != null && !force) || this.weighing || this.weighAfter || this.sideKey() || this.paneW == null || this.splitAsk || this.pinnedPaneOpen() || this.trajRightOpen()) return;
    const me = this.me();
    if (!me) return;
    if (me.zoomed) { this.weighZoomed = true; return; }
    // Herdr's px size for a pane is its measured width and its frame.
    const n0 = this.paneW + PANE_FRAME;
    const p = this.lastPoint;
    this.lastPoint = null;
    this.weightNow = null;
    const w = (p ? weightNear(this.weighLine, p, n0) : weightFor(this.weighLine, n0)) ?? this.openWeight(me, n0);
    this.openRow = null;
    this.weighing = { pane: me.pane, n0, tried: [], w: w ?? 1 };
    this.askWeight();
  }
  askWeight() {
    const g = this.weighing;
    g.at = this.paneW;
    g.asked = Date.now();
    run("layout.resize", { id: g.pane, weight: g.w });
  }
  // A mod cannot read the weights beside it, so the weight comes from measures (ui.js
  // weightLine): the first from the row as last measured (or 1), the second from one
  // measure, the third from two. It stops at the first within 2 px. A weight that leaves the
  // width as it was shows no size change, so 400 ms with none counts as a measure.
  weighStep() {
    const g = this.weighing;
    if (!g) return;
    const me = this.me();
    // Gone, zoomed, a column or the Trajectory opening, or no answer from Herdr: stop there.
    if (!me || me.pane !== g.pane || me.zoomed || this.splitAsk || this.pinnedPaneOpen() || this.trajRightOpen() || Date.now() - g.asked > 3000) {
      this.weighing = null;
      if (me?.zoomed) this.weighZoomed = true;
      return;
    }
    if (Math.abs(this.paneW - g.at) <= 1 && Date.now() - g.asked < 400) return;
    const n = this.paneW + PANE_FRAME;
    g.tried.push([g.w, n]);
    // The same width at two weights, not the one asked: no other pane in the row is on a
    // weight (a terminal at px), so this one takes all the room at any weight. Back to the
    // width it had, in px, and no weight.
    const [q1, q2] = g.tried.slice(-2);
    if (g.tried.length > 1 && Math.abs(q1[1] - q2[1]) <= 1 && Math.abs(q1[0] - q2[0]) > 1e-4 && Math.abs(n - g.n0) > 2) {
      this.weighing = null;
      this.weightNow = null;
      run("layout.resize", { id: g.pane, px: g.n0 });
      return;
    }
    if (g.tried.length > 1) this.weighLine = weightLine(...g.tried.slice(-2)) ?? this.weighLine;
    const w = Math.abs(n - g.n0) <= 2 || g.tried.length > 2 ? null
      : g.tried.length === 1 ? weightNear(this.weighLine, g.tried[0], g.n0)
      : weightFor(this.weighLine, g.n0);
    if (!w) { this.weighing = null; this.weightNow = g.w; return; }
    g.w = w;
    this.askWeight();
  }
  // w, or the header's fit button: Threads to its column's step's width (readingPx), and an
  // open Pinned column to its own width for that, wider or narrower than they are now.
  fitToReading(cx) {
    const main = this.pinnedPane ? this.mainPane() : this.me();
    if (!main) return false;
    if (this.stacked()) { this.say("w sets widths of panes side by side: these are one under the other", "fold-horizontal", cx); return true; }
    // w sets the Chat's px: the row on weights goes to px for the Trajectory's life.
    this.rowPx(cx, "w");
    const px = this.readingPx();
    if (this.pinnedPane) run("layout.resize", { id: main.pane, px });
    else { this.trajChatBack = null; this.pinChatBack = null; this.chatHome = null; this.sizeTo(px); }
    const col = this.pinnedPane ? this.me() : this.pinnedPaneOpen();
    if (col) {
      setShared(PIN_W_KEY, { ...(shared(PIN_W_KEY) ?? {}), hold: Date.now() + 1500 });
      run("layout.resize", { id: col.pane, px: pinColumn(px, this.keptPinWidth()) ?? PIN_COL[0] });
      this.pairPx(1500, false);
    }
    this.say(`Threads at the reading width, ${px} px`, "fold-horizontal", cx);
    return true;
  }
  // Wider than the reading width by more than a little: the header offers the fit button.
  tooWide() { return !this.sideKey() && this.paneW != null && this.paneW > this.readingPx() + 8; }

  // Under 440 px the header's badge drops its word and the latest button gives way (End still
  // acts), so the text keeps room beside the labelled Pinned button.
  compact() { return this.width < 440; }
  // Herdr's zoom (settings.json, 0.5 to 3). It scales every length the panel draws, the item
  // sizes given to v_virtual_list included, while on_size_change and mouse positions come in
  // zoomed px. So the panel works in design px (as AGENTS.md says to write sizes), divides
  // what it measures by zoom, and hands the list design px (rows()).
  zoom() {
    const z = Number(settings()?.zoom);
    return Number.isFinite(z) && z > 0 ? Math.min(3, Math.max(0.5, z)) : 1;
  }
  // Read once a draw: every Turn card on screen asks for it.
  mono() { return (this.monoFont ??= settings().font_family ?? "JetBrains Mono"); }

  iconButton(t, id, icon, tip, onClick, on = false, count = null, dot = false) {
    return div().id(id).flex_none().size(24).flex().items_center().justify_center().rounded(5).cursor_pointer().relative()
      .text_color(on ? t.foreground : t.dim).when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(svg(ICON(icon)).size(14))
      // A count at the corner (the Agents button: hidden or shown agent messages).
      .when(count != null, (el) => el.child(div().absolute().top(-3).right(-5).h(13).px(3).rounded(7)
        .flex().items_center().bg(on ? t.ansi5 : t.raised).border_1().border_color(on ? t.ansi5 : t.border)
        .text_size(9).font_semibold().text_color(on ? t.background : t.muted).child(count)))
      // A dot at the corner (the latest button: a turn or reply came in below the screen).
      .when(Boolean(dot), (el) => el.child(div().id(`${id}-dot`).absolute().top(1).right(1).size(8).rounded(4).bg(t.accent).border_1().border_color(t.background)));
  }

  // The header's buttons, left to right after the text, as data: [id, icon, tip, action, on,
  // count, label, dot, off]. A labelled button shows its label instead of an icon; an off one
  // is dimmed and inert. Under 440 px the latest button gives way, and under 300 px the
  // agents button too (End and a still act), so the turn count keeps its room beside
  // "Pinned 2". The list has no pin button: p and the pin on an open turn's top line pin, so
  // the session's title keeps that room. A Pinned view (the Pinned pane, or Pinned in this
  // pane) has an unpin button for the selected pin: it needs no row's place, so it is the
  // one click that unpins while the list scrolls and the rows' own buttons hide.
  headerButtons() {
    const c = this.counts();
    const pins = this.pinnedList().length;
    const sel = this.sel && this.pinnedList().some((p) => p.key === this.sel) ? this.findTurn(this.sel) : null;
    const pk = this.quoteKey === "p" ? "" : " (p)";
    // With no pin selected it stays in its place, dimmed and inert, so the header never shifts.
    const pinBtn = ["th-pin", "pin-off", sel ? `Unpin #${this.no(sel)}${pk}` : `Select a pin to unpin it${pk}`, "unpinSel", false, null, null, false, !sel];
    // The Pinned pane keeps it under 300 px too, where the count reads "1/7" beside it
    // (headerText).
    if (this.pinnedPane) return [pinBtn, ["th-pinned", null, "Back to Threads, all turns (v)", "pinned", false, null, "All turns"]];
    const narrow = this.narrow();
    const showAgents = (c.agentAll > 0 || this.prefs.agentTurns) && !narrow;
    const out = [["th-search", "search", "Filter (/)", "filterToggle", this.filtering || Boolean(this.query), null, null]];
    if (showAgents) {
      const on = Boolean(this.prefs.agentTurns);
      out.push(["th-agents", "bot", on ? "Hide agent messages (a)" : `Show agent messages (${this.agentCountText(c)}) (a)`, "agents", on,
        countLabel(on ? c.agentAll : c.hiddenAll + c.foldedAll), null]);
    }
    // Pinned in this pane: under 300 px the count keeps the room, and p unpins.
    if (!narrow && this.view === "pinned") out.push(pinBtn);
    const label = `Pinned${pins ? ` ${pins}` : ""}`;
    const col = this.pinnedPaneOpen();
    out.push(this.view === "pinned" ? ["th-pinned", null, "Back to all turns (v)", "pinned", true, null, "All turns"]
      : ["th-pinned", null, col ? "Go to the Pinned column (v)" : pinColumn(this.pw()) ? "Open the Pinned column beside Threads (v)"
        : `Show Pinned in this pane: a Pinned column needs Threads ${PIN_SPLIT_MIN} px wide (v)`, "pinned", Boolean(col), null, label]);
    if (this.tooWide()) out.push(["th-fit", "fold-horizontal", `Fit to the reading width, ${this.readingPx()} px (w)`, "fit", false, null, null]);
    out.push(["th-settings", "sliders-horizontal", "Settings (,)", "settings", this.settingsOpen, null, null]);
    return out;
  }

  // A header button with nothing to act on (the unpin with no pin selected): in its place at
  // its size, dimmed, with its tooltip, no hover fill or pointer, and a click that goes no
  // further and does nothing.
  offButton(t, id, icon, tip) {
    return div().id(id).flex_none().size(24).flex().items_center().justify_center().rounded(5)
      .text_color(t.dim).opacity(0.4)
      .tooltip(tip)
      .on_click((_e, cx) => cx.stop_propagation())
      .child(svg(ICON(icon)).size(14));
  }

  // A labelled header button: the Pinned control reads "Pinned 2", not an icon to guess at.
  labelButton(t, id, label, tip, onClick, on = false) {
    return div().id(id).flex_none().h(24).px(7).flex().items_center().rounded(5).cursor_pointer().border_1()
      .border_color(on ? t.accent : t.border).text_size(12).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(label);
  }

  // Estimated header layout at the pane width (no window has to draw to read it): the
  // badge, the room left for the text, and the buttons, inside 10 px padding and 8 px gaps.
  headerLayout() {
    const list = this.headerButtons();
    const st = this.pinnedPane || this.compact() ? null : this.agentStateNow();
    // The state: a 7 px dot, and its word at 12 px (6.6 px a character) after a 5 px gap,
    // inside its padding a side.
    const state = st ? 8 + STATE_PAD * 2 + 7 + 5 + Math.ceil(st.word.length * 6.6) : 0;
    const badge = (this.pinnedPane ? 0 : this.res.kind === "unsupported" || this.res.kind === "remote" ? 90 : this.compact() ? 28 : 28 + 5 + 38) + state;
    const room = list.reduce((sum, b) => sum + headerButtonWidth(b[6]) + 8, 0);
    // The Pinned heading: the pin, a 6 px gap and "Pinned" at 13.5 px semibold.
    const heading = this.view === "pinned" ? PINNED_HEADING + 8 : 0;
    const text = Math.round(this.pw() - 20 - (badge ? badge + 8 : 0) - heading - room);
    return { width: Math.round(this.pw()), badge, heading, text, buttons: list.length, rightGutter: 10 };
  }

  // The agent's state beside the badge, so a reader scrolled up into an older reply still
  // sees it: Working, Needs you, Done or Exited (ui.js agentState), or nothing when the agent
  // reports no status and the transcript cannot tell.
  agentStateNow() {
    const s = this.current();
    // None while the opening covers the list: a Done above "Reading this session" read as over.
    if (!s?.loaded || this.openActive() || this.res.kind === "unsupported" || this.res.kind === "remote") return null;
    return agentState({ ended: this.res.ended, status: this.status(), reports: this.agent().key === "claude", newest: s.turns[s.turns.length - 1] ?? null });
  }
  stateTip(st) {
    const a = this.agent();
    if (st.word === "Exited") return `${a.cmd} ${this.res.ended === "closed" ? "closed with its terminal" : "exited"}`;
    if (st.word === "Needs you") return `${a.short} is waiting for you in the terminal`;
    if (st.word === "Working") return `${a.short} is working`;
    return a.key === "claude" ? `${a.short} finished its newest turn`
      : `${a.short} finished its newest turn. ${a.name} reports no live status, so this is read from the transcript.`;
  }
  // Under 440 px (where the badge drops its word too) the dot sits on the badge's corner
  // instead (stateDot), and the badge's tooltip says the word, so the header text keeps its room.
  // A click on the state goes to the terminal, as t does: "Needs you" points there, so it is
  // the way there. Under 440 px the badge takes that click, since the 8 px dot on its corner
  // is too small to aim at and the badge already stands for the state there.
  stateChip(t) {
    const st = this.agentStateNow();
    const color = t[st.tone] ?? t.dim;
    return h_flex().id("th-state").flex_none().gap(5).h(24).px(STATE_PAD).items_center().rounded(5).cursor_pointer()
      .on_click((_e, cx) => this.stateClick(cx))
      .hover((s) => s.bg(t.hover))
      .tooltip(`${this.stateTip(st)} · ${STATE_CLICK}`)
      .child(div().flex_none().size(7).rounded(4).bg(color))
      .child(div().flex_none().text_size(12).text_color(st.tone === "blocked" ? color : t.muted).child(st.word));
  }
  stateDot(t, el) {
    const st = this.compact() ? this.agentStateNow() : null;
    return el.relative().when(Boolean(st), (b) => b.cursor_pointer().on_click((_e, cx) => this.stateClick(cx)).hover((s) => s.bg(t.hover))
      .child(div().id("th-state-dot").absolute().top(-3).right(-3).size(8).rounded(4)
        .bg(t[st?.tone] ?? t.dim).border_1().border_color(t.background)));
  }
  stateClick(cx) {
    cx.stop_propagation();
    this.action("terminal", cx);
    cx.notify();
  }

  badge(t) {
    // Another agent (frame 03 "Harness not supported"), or a terminal on another machine:
    // a neutral chip with its name instead of the Claude mark.
    const agent = this.agent();
    const other = this.res.kind === "unsupported" ? this.res.name
      : this.res.kind === "remote" ? (this.terminal ?? "").split("/")[0]
        : agent.key !== "claude" ? agent.name : null;
    if (other) return this.stateDot(t, h_flex().id("th-badge").flex_none().gap(5).h(22).px(6).items_center().rounded(5).border_1().border_color(t.border)
      .when(this.res.kind !== "unsupported" && this.res.kind !== "remote", (el) => el.tooltip(this.badgeTip())
        .child(mark(agent.key, 14) ?? svg(ICON("square-terminal")).size(13).text_color(t.muted)))
      .when(this.res.kind === "remote", (el) => el.child(svg(ICON("cpu")).size(12).text_color(t.muted)))
      .child(div().max_w(120).truncate().text_size(12).text_color(t.foreground).child(other)));
    return this.stateDot(t, h_flex().id("th-badge").flex_none().gap(5).h(22).px(6).items_center().rounded(5).border_1().border_color(t.border)
      .tooltip(this.badgeTip())
      .child(mark("claude", 14))
      .when(!this.compact(), (el) => el.child(div().text_size(12).text_color(t.foreground).child("Claude"))));
  }

  // "Reading t4 · session 7f3a1b2c · agent shop-agent · 1.2M tokens · cache 97.1%": which
  // terminal and session the pane is bound to, so a wrong binding shows without a click. The
  // session's agent name (Claude Code's --name, a Codex subagent's nickname) is here since
  // replies carry no name.
  badgeTip() {
    const st = this.compact() ? this.agentStateNow() : null;
    return st ? `${st.word}: ${this.stateTip(st)} · ${STATE_CLICK} · ${this.bindingTip()}` : this.bindingTip();
  }
  bindingTip() {
    const s = this.current();
    if (!s) return `Reading ${this.terminal ?? "no terminal"}`;
    // The session's totals, summed again only when the session changed (every event read
    // bumps its version): summed on every draw, they took a seventh of Herdr's time for a
    // draw in a session of 2,000 turns.
    // Done turns before the newest are summed once (kept while the turn at their end is the
    // same object), and only the turns after them again.
    const v = `${s.id}|${s.version}|${s.turns.length}`;
    if (this.usageMemo?.v !== v) {
      const u = this.usageMemo;
      const keep = u && u.s === s && u.stable <= s.turns.length && (u.stable === 0 || s.turns[u.stable - 1] === u.mark);
      const base = keep ? [...u.base] : [0, 0, 0, 0];
      const add = (acc, t) => { for (const x of Object.values(t.usage)) { acc[0] += x.i ?? 0; acc[1] += x.o ?? 0; acc[2] += x.cr ?? 0; acc[3] += x.cc ?? 0; } };
      let k = keep ? u.stable : 0;
      while (k < s.turns.length - 1 && s.turns[k].done) add(base, s.turns[k++]);
      const sum = [...base];
      for (let j = k; j < s.turns.length; j++) add(sum, s.turns[j]);
      this.usageMemo = { v, s, stable: k, mark: s.turns[k - 1] ?? null, base, input: sum[0], output: sum[1], cr: sum[2], cc: sum[3] };
    }
    const { input, output, cr, cc } = this.usageMemo;
    const pct = cachePct(cr, input + cc + cr);
    // The selected turn's own cache counts too (its chip in the card cannot carry a tooltip).
    const sel = this.sel ? this.findTurn(this.sel) : null;
    const st = sel ? stats(sel) : null;
    return [`Reading ${this.terminal} · session ${s.id.slice(0, 8)}`, s.agentName ? `agent ${s.agentName}` : null, `${fmtTokens(input + cc + output)} tokens${shownNote(s)}`,
      pct != null ? `cache ${fmtPct(pct)} (read ${fmtCount(cr)} · written ${fmtCount(cc)} · new input ${fmtCount(input)})` : null,
      st?.cachePct != null ? `turn #${this.no(sel)}: cache ${fmtPct(st.cachePct)} (${cacheLine(st).replace(/^cache /, "")})` : null]
      .filter(Boolean).join(" · ");
  }

  // How much of the transcript is read, or null before the first chunk is in (the bar is
  // then indeterminate, never a false 0%).
  readPct(s) {
    return s?.size && s.offset > 0 ? Math.min(100, Math.round((s.offset / s.size) * 100)) : null;
  }

  headerText() {
    const s = this.current();
    if (this.res.kind === "unsupported") return "Not readable";
    if (this.res.kind === "remote") return "Not read yet";
    if (!s && (this.res.kind === "none" || this.res.kind === "gone")) return "No session";
    if (!s && this.res.kind === "pending") return "0 turns";
    if (!s) return this.res.kind === "resolving" ? "Finding…" : "";
    // Refused, or stood back beside the other panes (budget.js): its session is left unread on
    // purpose, and the card under the header says why.
    if (this.refusedNow()) return "Too large";
    // Shown by its tail (endwin.js): the rest is still read, and its count is not known.
    if (!s.loaded || s.endTail) return s.error ? "Read failed" : `Reading…${this.readPct(s) != null && !this.openActive() ? ` ${this.readPct(s)}%` : ""}`;
    // Read, and the list still drawn hidden under the opening's loading state (which says how
    // much is read, so neither repeats the percentage).
    if (this.openActive()) return "Reading…";
    // The Pinned view: "3 of 7", after the Pinned heading (pinnedHeading); "3/7" in the
    // Pinned pane under 300 px, beside its unpin button.
    if (this.view === "pinned" && this.noTurns()) return "0 turns";
    if (this.view === "pinned") return `${this.pinnedList().length}${this.pinnedPane && this.narrow() ? "/" : " of "}${PIN_LIMIT}`;
    const c = this.counts();
    // "98 turns · 43 hidden": the newest session's shown turns, then the agent messages
    // hidden in the whole list, the same number as the Agents button's count and tooltip
    // (from 300 px; below that only the button's count says it).
    // The count is the session's, with the turns before the ones held (endwin.js, budget.js).
    return [plural(c.shownCur + droppedOf(s), "turn"), c.hiddenAll && !this.narrow() ? `· ${c.hiddenAll.toLocaleString()} hidden` : "",
      s.title ? `· ${s.title}` : "", this.res.guess ? "· guessed" : ""].filter(Boolean).join(" ");
  }

  // The Pinned view leads its header with a pin and "Pinned", so the column reads as its own
  // view beside the feed: before Herdr 0.1.17 Herdr titles every copy of a mod's pane with the
  // mod's name, and a mod cannot rename its pane. From 0.1.17 the Pinned pane's own header
  // names it (syncName) and the pane has no header row (floating).
  pinnedHeading(t) {
    return h_flex().id("th-pinned-heading").flex_none().gap(6).items_center()
      .child(svg(ICON("pin")).size(14).flex_none().text_color(t.accent))
      .child(div().flex_none().text_size(13.5).font_semibold().text_color(t.foreground).child("Pinned"));
  }

  // The floating top (the list and the outline): no header row and no day strip. The state
  // sits top left and is always there; search, pinned and settings show at the top right while
  // the pointer is in the pane or the panel has the keyboard. The rest is in settings. The
  // Pinned view, and the Pinned pane, keep their header: every row there is a pin, so the view
  // keeps its own tinted line.
  // The Pinned pane floats its top too once Herdr's own pane header carries its name (syncName):
  // the pin and "Pinned" were all its header row added; its count and buttons float.
  floating() { return (this.view !== "pinned" && !this.pinnedPane) || (this.pinnedPane && this.view === "pinned" && Boolean(this.paneNamed)); }

  // ---- the pane's name in Herdr's own header (Herdr 0.1.17 pane.rename; ui.js nameStep) ----
  // Once a second: the name this pane should carry ("Claude Code · <title>", "Pinned",
  // "Inspector"), written only while the pane is unnamed or still carries the name the mod
  // wrote last (shared(NAMES_KEY), per pane). A name a person gave, or a person's clear, stays.
  // On a Herdr without the command nothing is written and paneNamed stays false, so the pane
  // looks as it did. paneNamed: Herdr's header shows a name for this pane (the mod's or a
  // person's), so the rows that only repeated it are left out.
  syncName(cx) {
    if (this.renameOk == null) {
      try { this.renameOk = canRename(herdrNs.commands?.()); } catch { this.renameOk = false; }
    }
    if (!this.renameOk) return;
    const me = this.me();
    if (!me?.pane || !("name" in me)) return;
    const s = this.current();
    const view = this.trajPane ? "trajectory" : this.pinnedPane ? "pinned" : "chat";
    // The Chat waits for its agent: a pane still finding its session has none to name.
    const known = Boolean(s) || (this.res?.harness && HARNESS[this.res.harness]);
    const want = view !== "chat" || known ? paneTitle({ view, agent: this.agent().name, title: s?.title }) : null;
    const marks = shared(NAMES_KEY) ?? {};
    const step = nameStep(me.name ?? null, marks[me.pane], want, Date.now());
    if (step.mark !== undefined) {
      // Kept for the panes that are still there only.
      const live = new Set(panes().filter((p) => p.mod === MOD).map((p) => p.pane));
      const next = Object.fromEntries(Object.entries(marks).filter(([k]) => live.has(k)));
      next[me.pane] = step.mark;
      setShared(NAMES_KEY, next);
    }
    if (step.write) run("pane.rename", { pane: me.pane, name: step.write });
    const named = Boolean(step.write || (typeof me.name === "string" && me.name.trim()));
    if (named !== Boolean(this.paneNamed)) { this.paneNamed = named; cx?.notify?.(); }
  }

  // The search field and the banners sit in the flow under the band, so the state and the
  // icons float over empty room and never over a control. Settings is a card over the list.
  topBlock(banners) { return this.filtering || Boolean(this.query) || banners.length > 0; }
  topPanels(t, banners) {
    return v_flex().id("th-top").flex_none().pt(TOP_BAND)
      .when(this.filtering || Boolean(this.query), (el) => el.child(this.searchField(t)))
      .children(banners);
  }

  floatTop(t, focusedPanel) {
    const show = Boolean(this.paneHover || focusedPanel || this.settingsOpen || this.filtering || this.query);
    const day = this.dayPillShown() ? this.stickyNow : null;
    return div().id("th-float").absolute().top(0).left(0).right(0).h(TOP_BAND)
      .child(this.fadeLayer(t))
      .when(Boolean(day), (el) => el.child(h_flex().absolute().top(4).left(0).right(0).justify_center()
        .child(div().id("th-sticky-day").child(this.dayPill(t, day)))))
      .child(h_flex().absolute().top(0).left(0).right(0).h(TOP_BAND).pl(8).pr(10).gap(6).items_center()
        .child(this.pinnedPane ? this.pinCount(t) : this.floatState(t))
        .when(this.catchingUp(), (el) => el.child(this.catchSign(t).bg(t.background)))
        .child(div().flex_1())
        // The Pinned pane's unpin and All turns stay shown: All turns is its way back.
        .when(this.pinnedPane, (el) => el.children(this.headerButtons().map((b) => this.headButton(t, b).bg(t.background))))
        .when(show && !this.pinnedPane, (el) => el.children(this.floatButtons().map(([id, icon, tip, act, on, count]) => {
          const b = this.iconButton(t, id, icon, tip, this.headerClick(act), on, count);
          // A patch in the list's colour, so a reply under the icon never shows through.
          return on ? b : b.bg(t.background);
        }))));
  }

  // The fade under the floating top: the list's colour at the top, clear at the band's foot, so
  // a reply scrolled under the state fades out. Painted as a gradient on Herdr 0.1.15, in
  // steps of alpha before that.
  fadeLayer(t) {
    const win = globalThis.window;
    const PAINT = paintKit();
    if (PAINT && typeof win?.paint_path === "function") {
      try {
        const rect = PAINT.PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
        const bg = PAINT.Background;
        return win.paint_path(rect, bg.linear_gradient(180, bg.stop(t.background, 55), bg.stop(alpha(t.background, 0), 100)))
          .absolute().top(0).left(0).size_full();
      } catch { /* the steps below */ }
    }
    return v_flex().id("th-fade-steps").absolute().top(0).left(0).size_full()
      .children([1, 1, 0.8, 0.45].map((a) => div().flex_1().w_full().bg(alpha(t.background, a))));
  }

  // The state, top left: its dot and word, or what the pane is doing before it has one
  // ("Reading… 42%", "Finding…", "No session"). The tooltip says which terminal, session and
  // title it reads, as the badge's did. A click goes to the terminal, as t does.
  // What the pane says beside its state or its count while it reads its session again under the
  // turns it shows (catchingUp): a word in the muted colour, with nothing that moves.
  catchSign(t) { return div().id("th-catching").flex_none().text_size(12).text_color(t.muted).child("Updating…"); }
  floatState(t) {
    const st = this.agentStateNow();
    const s = this.current();
    const text = st ? null : s?.loaded && !this.openActive() ? null : this.headerText() || null;
    if (!st && !text) return div();
    const color = st ? t[st.tone] ?? t.dim : null;
    const title = s?.title ? `"${s.title}"` : null;
    const tip = [st ? this.stateTip(st) : null, STATE_CLICK, title, this.bindingTip()].filter(Boolean).join(" · ");
    return h_flex().id("th-state").flex_none().gap(5).h(24).px(STATE_PAD + 1).items_center().rounded(5).cursor_pointer()
      .bg(t.background)
      .on_click((_e, cx) => this.stateClick(cx))
      .hover((x) => x.bg(t.hover))
      .tooltip(tip)
      .when(Boolean(st), (el) => el.child(div().flex_none().size(7).rounded(4).bg(color)))
      .child(div().flex_none().text_size(12).text_color(st?.tone === "blocked" ? color : t.muted).child(st ? st.word : text));
  }

  // The floating top's icons, as data: [id, icon, tip, action, on, count]. Pinned is a pin with
  // the count at its corner.
  floatButtons() {
    const pins = this.noTurns() ? 0 : this.pinnedList().length;
    const col = this.pinnedPaneOpen();
    const pinTip = col ? "Go to the Pinned column (v)" : pinColumn(this.pw()) ? "Open the Pinned column beside Threads (v)"
      : `Show Pinned in this pane: a Pinned column needs Threads ${PIN_SPLIT_MIN} px wide (v)`;
    const traj = this.trajPaneOpen();
    const trajTip = traj ? "Go to the Inspector (y)" : this.pw() >= TRAJ_SPLIT_MIN ? "Open the Inspector beside the Chat (y)" : "Show the Inspector in this pane (y)";
    return [
      ["th-search", "search", "Search (/)", "filterToggle", this.filtering || Boolean(this.query), null],
      // The quote key may be y: then the button still opens it, and its tip names no key.
      ["th-traj", "list", this.quoteKey === "y" ? trajTip.replace(" (y)", "") : trajTip, "trajectory", Boolean(traj), null],
      ["th-pinned", "pin", pins ? `${pinTip} · ${plural(pins, "pin")}` : pinTip, "pinned", Boolean(col), pins ? String(pins) : null],
      ["th-settings", "sliders-horizontal", "Settings (,)", "settings", this.settingsOpen, null],
    ];
  }

  // The day pill over the list: while the person scrolls, and DAY_PILL_MS after.
  dayPillShown() { return Boolean(this.scrollSeenAt) && Date.now() - this.scrollSeenAt < DAY_PILL_MS; }

  header(t) {
    const pinned = this.view === "pinned";
    // The Pinned view's header: an accent bar along its top and a light accent tint.
    return v_flex().flex_none().relative().border_b(1).border_color(t.border)
      .when(pinned, (el) => el.bg(alpha(t.accent, 0.08)).child(div().absolute().top(0).left(0).right(0).h(2).bg(t.accent)))
      .child(h_flex().h(40).px(10).gap(8).items_center()
        .when(pinned, (el) => el.child(this.pinnedHeading(t)))
        .when(!this.pinnedPane, (el) => el.child(this.badge(t)))
        .when(!this.pinnedPane && !this.compact() && Boolean(this.agentStateNow()), (el) => el.child(this.stateChip(t)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(this.headerText()))
        .when(this.catchingUp(), (el) => el.child(this.catchSign(t)))
        .when(this.debug && Boolean(this.timing) && !this.narrow(), (el) => el.child(div().flex_none().max_w(160).truncate().text_size(10.5).font_family(this.mono()).text_color(t.dim).child(this.timing)))
        .children(this.headerButtons().map((b) => this.headButton(t, b))))
      .when(this.filtering || Boolean(this.query), (el) => el.child(this.searchField(t)));
  }

  // One of headerButtons, drawn: dimmed and inert when off, labelled, or an icon.
  headButton(t, [id, icon, tip, act, on, count, label, dot, off]) {
    if (off) return this.offButton(t, id, icon, tip);
    const click = this.headerClick(act);
    return label ? this.labelButton(t, id, label, tip, click, on) : this.iconButton(t, id, icon, tip, click, on, count, dot);
  }

  // The Pinned pane's count at the floating top's left ("3 of 7"), where the Chat has its
  // state, or what the pane is doing before it has pins to count ("Reading… 42%").
  pinCount(t) {
    const text = this.headerText();
    if (!text) return div();
    return h_flex().id("th-pin-count").flex_none().h(24).px(STATE_PAD + 1).items_center().rounded(5).bg(t.background)
      .child(div().flex_none().text_size(12).text_color(t.muted).child(text));
  }

  // A header or floating-top button's click: the search button opens or closes the field
  // (Esc and the field's x close it too), the rest are actions.
  headerClick(act) {
    return (_e, cx) => {
      if (act === "filterToggle") {
        this.readerMoved();
        this.filtering = !this.filtering;
        this.settingsOpen = false;
        if (this.filtering) this.input.focus();
        else { this.setSearchField(""); this.query = ""; this.h.focus(); }
      } else this.action(act, cx);
      cx.notify();
    };
  }

  // The search field, under the header, or under the floating top's band.
  searchField(t) {
    const q = this.query.trim();
    return h_flex().id("th-search-field").mx(10).mb(8).h(30).px(8).gap(6).items_center().rounded(7)
        .border_1().border_color(this.filtering ? t.accent : t.border).bg(t.chrome)
        // A click back into a kept search: the typing is the field's again.
        .on_mouse_down("left", (_e, cx) => { if (!this.filtering) this.readerMoved(); this.filtering = true; cx.notify(); })
        .child(svg(ICON("search")).size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12.5).text_color(t.foreground))
        .when(!q, (el) => el.child(this.kbd(t, "/")))
        .when(Boolean(q), (el) => el.child(div().id("th-search-count").flex_none().text_size(11.5).font_family(this.mono()).text_color(t.dim)
          .child(this.filterCount())))
        .when(Boolean(this.filterText()) && this.matchPlace().n > 0, (el) => el.children(this.stepButtons(t)))
        .child(this.iconButton(t, "th-clear", "x", "Clear (Esc)", (_e, cx) => { this.readerMoved(); this.setSearchField(""); this.query = ""; this.filtering = false; this.h.focus(); cx.notify(); }));
  }

  // The search field's two steps: older (up, the way back through the list) and newer. The
  // one with no match left that way is dimmed, takes no press, and its tooltip says so.
  stepButtons(t) {
    const { at, n, fresh } = this.matchPlace();
    const step = (id, icon, tip, name, off, none) => off
      ? div().id(id).flex_none().size(24).flex().items_center().justify_center().opacity(0.35).text_color(t.dim).tooltip(none).child(svg(ICON(icon)).size(14))
      : this.iconButton(t, id, icon, tip, (_e, cx) => { this.action(name, cx); cx.notify(); });
    return [
      step("th-match-older", "chevron-up", "Older match (n)", "olderMatch", at === n, "No older match"),
      step("th-match-newer", "chevron-down", "Newer match (Shift n)", "newerMatch", at === 1 && !fresh, "No newer match"),
    ];
  }

  // Where the selection is among the search's matches, counted from the newest, and what the
  // older step reaches: "2 of 7 · newest first", "7 of 7 · first mention", "1 of 1 · only
  // mention", or "7 matches" with no match selected; then the matches that came in since
  // ("2 new", matchPlace) and those among hidden agent messages. Under 520 px, what
  // is new takes the end's place. In a pane under 420 px, the
  // place and what is new alone ("first" at the oldest with nothing new). For "#12": where it
  // went.
  filterCount() {
    const n = jumpTarget(this.query);
    // A number before the turns held (endwin.js): Enter loads back to it (reachFor).
    if (n != null) return !n ? "turn #" : this.jumpKey(n) ? `turn ${n}` : this.jumpAt(n) ? `turn ${n} · Enter loads it` : `no turn ${n}`;
    const q = this.filterText();
    if (!q) return null;
    // The matches so far, while the session is still being looked through (findStep): a count
    // that is not the whole one says so, and never that there is no match or which is first.
    const f = this.findNow();
    // The same while a server's first result for it is out (searchPending): the matches its
    // pages have brought so far.
    if (!f.done || this.searchPending(q)) {
      const some = this.view === "pinned" ? this.matchKeys().length : f.hit;
      return some ? `Searching… ${some.toLocaleString()} so far` : "Searching…";
    }
    // The Pinned view shows every pin, agent message or not, and nothing else: the matches
    // are the pins the search matches.
    const hit = this.view === "pinned" ? this.matchKeys().length : f.hit + this.olderMatches();
    const hiddenHit = this.view === "pinned" ? 0 : f.hidden;
    const hidden = hiddenHit ? ` · ${hiddenHit} hidden` : "";
    const part = this.searchPart();
    if (!hit) return `No matches${part}${hidden}`;
    let { at, n: all, fresh } = this.matchPlace();
    // The rows are still being built for this text (a count from a server's result is whole
    // many draws before they are): the place among them is not known yet, and the total is the
    // count's own, not what the rows of the text before happen to hold.
    if (this.view !== "pinned" && this.rowJob && all + fresh !== hit) { at = 0; all = hit; }
    const tight = this.pw() < 420;
    if (!at) return `${all.toLocaleString()} ${all === 1 ? "match" : "matches"}${part}${hidden}`;
    const news = fresh ? ` · ${fresh.toLocaleString()} new` : "";
    // Among the turns held alone, the oldest match there is not known to be the first.
    const end = part ? part.trim() : all === 1 && !fresh ? "only mention" : at === all ? "first mention" : "newest first";
    if (tight) return `${at} of ${all}${news || (at === all && all > 1 && !part ? " · first" : "")}`;
    // What is new takes the end's place where both would leave no room for the words searched for.
    if (fresh && !part && this.pw() < 520) return `${at} of ${all}${news}${hidden}`;
    return `${at} of ${all} · ${end}${news}${hidden}`;
  }

  // The card is one page (settings-structure-review, order B): Messages, Agent messages,
  // Layout, Links and keys and File, in that order (CARD_SECTIONS), then Reset once. No tabs, no preview: a change
  // shows in the list behind the card as it is made.
  settingsRows(t, w) {
    const P = this.prefs;
    const { note, group, sw, stepper, choose, row } = this.cardKit(t);
    const qn = this.quoteNote();
    // Each row by its key in CARD_SECTIONS; a row may be more than one element.
    const rows = {
      textSize: () => [stepper("textSize", "Text size")],
      userColor: () => [this.colorRow(t, "bubbleColor", "User message color", w)],
      agentColor: () => [this.colorRow(t, "agentBubbleColor", "Agent message color", w)],
      agents: () => {
        const hidden = !P.agentTurns && this.sessions.length ? this.agentCountText(this.counts()).replace(", ", " · ") : "";
        return [sw("th-set-agents", "Show agent messages", Boolean(P.agentTurns), "agentsQuiet", hidden || null)];
      },
      agentRail: () => [sw("th-set-agent-rail", "Agent messages on the rail", P.agentRail === true, "agentRail")],
      truncate: () => new CardParts([
        () => sw("th-set-truncate", "Shorten long messages", Boolean(P.truncate), "truncate"),
        () => (P.truncate ? this.cardCol(v_flex().pl(16).gap(4), 4, 0, [() => stepper("promptLines", "Prompt lines"), () => stepper("replyLines", "Reply lines")]) : null),
      ]),
      time: () => [sw("th-set-time", "Always show time", Boolean(P.alwaysShowTime), "alwaysTime")],
      railSide: () => [row("Rail side", choose("th-rail", this.railLeft() ? "left" : "right", [["left", "Left", "panel-left"], ["right", "Right", "panel-right"]], "railSide"))],
      keyHints: () => [sw("th-set-hints", "Key hints at the bottom", Boolean(P.keyHints), "keyHints")],
      statusLine: () => [sw("th-set-status", "Chat stats at the bottom", P.statusLine !== false, "statusLine")],
      linkRules: () => [this.linkRulesEntry(t)],
      senderRules: () => [this.senderRulesEntry(t)],
      quoteKey: () => [v_flex().gap(4)
        .child(row("Quote key", this.cardStop(h_flex().id("th-set-quote").flex_none().w(36).h(24).px(6).items_center().rounded(6)
          .border_1().border_color(this.fieldFocused === "quote" ? t.accent : t.border).bg(t.background)
          .child(maybe(Input.new(this.quoteInput), "tab_stop", false).w_full().h_full().text_size(13).font_family(this.mono()).text_color(t.foreground)),
        t, "th-set-quote", null, { field: { input: this.quoteInput, name: "quote" } })))
        .when(Boolean(qn), (el) => el.child(note(qn, this.quoteDraft != null && this.quoteDraft !== this.quoteKey ? t.muted : t.blocked)))],
      file: () => [this.fileRow(t, w), this.prefsError ? note(this.prefsError, t.blocked) : null],
      serverLocal: () => [sw("th-set-server", "Read this computer's sessions through the server", this.serverLocal === true, "serverLocal")],
    };
    // A key Herdr's keys.json is known not to have (readModKeys): one line each, at the top.
    const unset = (this.modKeys ?? []).filter((k) => k.hint).map((k) => () => note(k.hint));
    return [...unset, ...CARD_SECTIONS.map(([name, keys]) => () => group(name, keys.map((k) => () => rows[k]()))), () => this.resetRow(t), () => this.memoryRow(t)];
  }

  // The card's last row: the mod's name and version (version.js), with the commit install.sh
  // found. A plain line, not a control; a copy without a build says the commit is not known,
  // and its tooltip says why. It takes the room "? keys" leaves and truncates in a narrow card,
  // so otherwise its tooltip is the whole line.
  versionRow(t) {
    const line = versionLine(VERSION, this.build === undefined ? built : this.build);
    return div().id("th-set-version").flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(line.tip ?? line.text).child(line.text);
  }

  // The open sender rule: Type (two rows on a new rule, else one line with Change), Name,
  // Starts with or Pattern, Example, what the rule does to the example, and Keep rule with
  // the rest. A draft that would not run shows no result: its reason is under its field.
  senderEditor(t) {
    const e = this.ruleEdit;
    const d = e.draft;
    const { note } = this.cardKit(t);
    const label = (text) => this.ruleLabel(t, text);
    // A function: an element is used once, and both hints below hold this line.
    const firstLine = () => note(`Read against the first ${RULE_TEXT} characters of a prompt's first line.`);
    // Built as each field draws, so Reference takes its place after Pattern. The pattern
    // hint's text wraps inside the card, as Finds' does on Link rules.
    const hints = {
      name: () => note("It shows in the list, and in the tooltip on a message it matched."),
      prefix: () => v_flex().gap(2).child(note("{name} is the sender's name. It ends at the text you put after it, or at a space.")).child(firstLine()),
      pattern: () => v_flex().gap(2)
        .child(h_flex().flex_wrap().gap(4).text_size(12).text_color(t.muted)
          .child(div().min_w(0).child("A JavaScript regular expression with a group named sender. Capitals count."))
          .child(this.referenceLink(t)))
        .child(firstLine()),
      example: () => note("A prompt this rule should match. Type any prompt here to try the rule."),
    };
    const field = (k) => this.ruleField(t, e, k, SENDER_FIELDS.find((x) => x[0] === k)[1], hints[k]);
    const type = SENDER_TYPES.find(([k]) => k === d.by) ?? SENDER_TYPES[0];
    const typeBlock = () => (e.at == null || e.typeOpen
      ? this.cardCol(v_flex().gap(4), 4, 0, [label("Type"), ...SENDER_TYPES.map(([k, word, icon, line]) => () => {
          const on = d.by === k;
          const choose = (_e, cx) => { cx.stop_propagation(); this.chooseSenderType(k); cx.notify(); };
          return this.cardStop(h_flex().id(`th-sender-type-${k}`).p(6).gap(8).items_center().rounded(5).cursor_pointer().border_1()
            .border_color(on ? t.accent : t.border).bg(on ? t.hover : t.background)
            .hover((s) => s.bg(t.hover))
            .on_click(choose)
            .child(svg(ICON(icon)).size(13).flex_none().text_color(on ? t.foreground : t.dim))
            .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(word))
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(line)), t, `th-sender-type-${k}`, choose, { radius: 5, role: "radio_button", label: word });
        })])
      : h_flex().gap(6).items_center()
        .child(label("Type"))
        .child(svg(ICON(type[2])).size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(type[1]))
        .child(this.miniStop(t, "th-sender-type-change", "Change", (_e, cx) => { e.typeOpen = true; this.ringMove(`th-sender-type-${d.by}`); cx.notify(); }, "Change the type")));
    const fields = ["name", d.by, "example"].map((k) => () => field(k));
    const r = e.stale ? null : e.result;
    const result = () => r
      ? v_flex().id("th-rule-result").gap(4)
        .when(Boolean(r.label), (el) => el.child(this.examplePieces(t, r)).child(this.matchedLine(t, r.label, "Matches. It shows as")))
        .when(!r.label, (el) => el.child(note("No match. This prompt would stay yours.")))
        .when(Boolean(r.beaten), (el) => el.child(note(this.beatenLine(e, r.beaten, "takes this prompt first"))))
        .when(Boolean(r.past), (el) => el.child(note(`Only the first ${RULE_TEXT} characters of the first line are read.`)))
      : null;
    // How many prompts typed here the rule matches (senderMatches), under the result.
    const count = () => {
      const n = this.senderMatches(e.rule);
      return n ? div().id("th-sender-count").child(note(`${this.senderMatchLine(n)}${shownNote(this.current()) && ` Counted${shownNote(this.current())}.`}`)) : null;
    };
    return this.ruleShell(t, e, [typeBlock, ...fields, result, count, () => this.ruleButtons(t, e),
      () => (this.refusedHere(e) ? this.cardKit(t).note(e.refused, t.blocked) : null)]);
  }

  // Whether the search matches a turn. A session read through its machine's session server is
  // searched there (askSearch), and the pane draws from what the server found (search.js
  // view): the whole result, the one for the session's state a moment ago with the newer turns
  // looked at here, or the matches so far while the first result is out. With no server, a
  // session read here, or a search the server did not answer, the pane's own search.
  turnMatches(s, t, q) {
    if (!q) return true;
    const view = this.searchView(s, q);
    // The server's numbers are the whole session's; the pane's start after the turns it let go of.
    return turnMatch(view?.set ?? null, t, q, () => threadMatches(s.turns, t, q), droppedOf(s), view?.upTo ?? null);
  }
  // What the server has for a search of this session, or null (search.js view): the pane then
  // searches by itself. Typed words not asked for yet (searchPause) read as a search that is
  // out and has brought nothing, but for a short session held whole: the pane searches that
  // one until its server's whole result for it as it is now is in, or its list would be empty
  // while one types, and lose a match an older result does not have. It goes on so for these
  // words when the session grows past the limit or is trimmed (searchedHere). Trimmed, an older
  // result is taken: it has the matches in the turns let go of.
  searchView(s, q) {
    if (!this.srvSearch || !searchOn(s)) return null;
    const view = this.srvSearch.view(s.file, q, searchStamp(s));
    if (!droppedOf(s) && s.turns.length <= SEARCH_HERE_MAX) this.searchedHere?.add(s);
    const here = this.searchedHere?.has(s);
    if (view && !view.pending && (!here || view.upTo == null || droppedOf(s))) return view;
    if (here) return null;
    return view ?? (this.searchWait?.q === q ? this.searchWait.view : null);
  }
  // What a count of this session's matches was taken from, beside the session itself: the
  // server's result as it is now (which set, how much of it is in, how many turns it covers),
  // or nothing for a session the pane searches. A count from an older result is taken again.
  searchMark(s, q) {
    const view = q ? this.searchView(s, q) : null;
    if (!view) return "";
    const ids = (this.searchSets ??= new WeakMap());
    if (!ids.has(view.set)) ids.set(view.set, (this.searchSetN = (this.searchSetN ?? 0) + 1));
    return `.s${ids.get(view.set)}.${view.set.size}.${view.upTo ?? ""}${view.pending ? "p" : ""}`;
  }
  // Whether a session's first result for the search is still out: the field then says so.
  searchPending(q) {
    return Boolean(q && this.srvSearch && this.sessions.some((s) => this.searchView(s, q)?.pending));
  }
  // Asks each server-read session's server for the search's matches, and draws again when a
  // result comes in. A server that does not answer, or one without the method, leaves the
  // pane's own search in place.
  askSearch(cx) {
    const q = this.filterText();
    // The field moved on: a search still reading its pages for other words reads no more.
    if (this.srvSearch) for (const s of this.sessions) this.srvSearch.leave(s.file, q);
    if (!q || !cx) return;
    // The reader is still typing these words: a read or another pane's asks no sooner.
    if (this.searchWait?.q === q) return;
    for (const s of this.sessions) {
      if (!searchOn(s)) continue;
      const search = (this.srvSearch ??= new ServerSearch());
      const stamp = searchStamp(s);
      if (!search.wants(s.file, q, stamp)) {
        // Only the gap between asks is in the way, and no search is out to ask after: asked
        // once the gap is over, or a last write inside it would never be searched.
        const due = (this.searchDue ??= new Set());
        if (search.held(s.file, q, stamp) && !due.has(s.file)) {
          due.add(s.file);
          this.after(cx, search.wait(s.file), (cx) => { due.delete(s.file); this.askSearch(cx); });
        }
        continue;
      }
      const addr = serverAddr(s.file);
      const on = s.on;
      // Every turn the pane has seen, the ones it let go of included: a server that has read
      // fewer has not read the whole session yet, and its result is not kept.
      const need = s.turns.length + droppedOf(s);
      // Started here, not in the task: the next draw already has the search as out.
      // A search the server refuses is not a lost server: rpcOn turns it off only when no
      // reply line came.
      const asked = search.fetch(s.file, q, stamp, (fields) => rpcOn(on, "search", { ...addr, ...fields }), need);
      cx.spawn(async (cx) => {
        await asked;
        // The pane closed while the search was out (forget): it has no sessions to look at.
        if (this.forgotten) return;
        // In or not, the list is drawn again: from the result, or by the pane's own search.
        cx.notify();
        // The session moved on while the search was out (a live one does, at each write): it
        // is asked once more for the state it has now, no sooner than the gap between asks.
        if (searchStamp(s) === stamp || !this.sessions.includes(s) || this.filterText() !== q) return;
        await cx.sleep(search.wait(s.file));
        if (this.forgotten) return;
        if (this.sessions.includes(s) && this.filterText() === q) this.askSearch(cx);
      });
    }
  }

  // Typed words wait for a pause (SEARCH_PAUSE_MS) before a server is asked, so a word is one
  // search and not one for each letter; each change starts the pause over. Not when no server
  // would be asked: no session read through one, or a result in hand. Off screen, the words
  // wait until the pane wakes (wake). A wait whose timer never comes ends at the 1 s clock.
  searchPause(cx) {
    this.searchWait = null;
    const q = this.filterText();
    if (!q || !cx?.timer) return;
    const search = (this.srvSearch ??= new ServerSearch());
    if (!this.sessions.some((s) => searchOn(s) && search.wants(s.file, q, searchStamp(s)))) return;
    const wait = (this.searchWait = { q, at: now(), view: { set: new Set(), upTo: null, pending: true } });
    try {
      this.after(cx, SEARCH_PAUSE_MS, (cx) => { if (this.searchWait === wait && !this.resting) this.searchNow(cx); });
    } catch { /* Herdr refused the timer: the 1 s clock asks */ }
  }
  // Ends the pause and asks. False when no words wait.
  searchNow(cx) {
    if (!this.searchWait) return false;
    this.searchWait = null;
    this.askSearch(cx);
    // Drawn again: a server lost meanwhile is not asked, and the pane searches by itself.
    cx?.notify();
    return true;
  }

  // The text the list is filtered by: none while the field holds a "#12" jump.
  filterText() { return jumpTarget(this.query) == null ? this.query.trim() : ""; }
  // The keys of the turns the search matches, oldest first, from the list's turn keys: a
  // pin's visit can show a turn that does not match, which is not a match to step to.
  // No call walks the session: the matches are the search's set (findStep), which is counted in
  // slices across draws, so while it is counted these are the matches found so far.
  matchKeys(keys = null) {
    const q = this.filterText();
    if (!q) return [];
    const f = this.findNow();
    const rows = keys ? null : this.allRows();
    const m = this.matchMemo;
    if (rows && m && m.f === f && m.n === f.set.size && m.rows === rows && m.ver === (this.baseVer ?? 0)) return m.keys;
    const out = (keys ?? this.turnKeys(rows)).filter((k) => f.set.has(k));
    if (rows) this.matchMemo = { f, n: f.set.size, rows, ver: this.baseVer ?? 0, keys: out };
    return out;
  }
  // Whether a turn matches the search, kept by turn: threadMatches reads the turn's prompt and
  // reply and the reply of the row that answers it, and joins and lowers them each time. What it
  // read is named by the versions of the turn, of the row before it and of the one with its
  // answer (turn.v, which the reader moves on with each event that may change a turn).
  hitOf(s, turn, q) {
    // A session searched by its server is read from the server's result, a lookup, and never kept.
    if (this.searchView(s, q)) return this.turnMatches(s, turn, q);
    const memo = (this.hitMemo ??= new WeakMap());
    const n = turn.answeredIn ?? turn.answeredBy ?? 0;
    const st = `${turn.v ?? 0}.${n}.${n ? (turnBy(s.turns, n)?.v ?? 0) : 0}.${turnBy(s.turns, turn.n - 1)?.v ?? 0}.${this.sendersVer ?? 0}`;
    const e = memo.get(turn);
    if (e && e.q === q && e.st === st) return e.m;
    const m = threadMatches(s.turns, turn, q);
    memo.set(turn, { q, st, m });
    return m;
  }
  // Whether the turn of a key matches the search, counted yet or not.
  matchesNow(key) {
    const q = this.filterText();
    const t = q && key ? this.findTurn(key) : null;
    const s = t ? this.sessions[Number(key.split(":")[0])] : null;
    return Boolean(s && this.hitOf(s, t, q));
  }
  // The search's count is whole: every turn has been looked at for the text in the field.
  searchDone() { return !this.filterText() || Boolean(this.find?.done && this.find.key === this.findKey().key); }
  // The count to show and step by: the one under way once it is whole; until then the last whole
  // one for the same text, when there is one (a turn came in: the count is taken again from what
  // is kept by turn, and the field keeps its numbers for those few frames), else what is found so far.
  findNow() {
    const f = this.findStep();
    if (f.done) return f;
    const was = this.found;
    return was && was.q === f.q && was.rest === f.rest ? was : f;
  }
  // What a count is of: the text, what decides which turns are shown and their senders' names
  // (rest), and each session as it is now.
  findKey() {
    const q = this.filterText();
    const rest = `${this.prefs.agentTurns ? 1 : 0}|${this.sendersVer ?? 0}|${this.sessions.map((s) => s.id).join(",")}`;
    return { q, rest, key: `${q}|${rest}|${this.sessions.map((s) => `${s.version}.${s.turns.length}.${s.loaded ? 1 : 0}${this.searchMark(s, q)}`).join(",")}` };
  }
  // One slice of the search's count: which turns match (set, by key), how many of those are
  // shown (hit) and how many are hidden agent messages (hidden), and the newest shown match.
  // From the newest turn back, so the match a new search goes to is found first. A slice ends
  // at a turn once FIND_MS has passed, and the next draw goes on: one walk of a long session
  // took a draw past Herdr's time, and each draw made three or four. A draw runs one slice,
  // however often it asks; a key or a click runs one each time it asks.
  findStep() {
    const { q, rest, key } = this.findKey();
    let f = this.find;
    if (!f || f.key !== key) f = this.find = { key, q, rest, si: this.sessions.length - 1, ti: null, set: new Set(), hit: 0, hidden: 0, newest: null, done: false, frame: null };
    // Its newest match may still wait for the rows to hold it (landFind).
    if (f.done) { if (this.findLand) this.landFind(); return f; }
    if (this.renderOpen && f.frame === this.renders) return f;
    f.frame = this.renderOpen ? this.renders : null;
    const until = now() + FIND_MS;
    const agentTurns = this.prefs.agentTurns;
    let looked = 0;
    for (; f.si >= 0; f.si--, f.ti = null) {
      const s = this.sessions[f.si];
      if (f.ti == null) f.ti = s.turns.length - 1;
      for (; f.ti >= 0; f.ti--) {
        if (looked++ && now() > until) { this.landFind(); return f; }
        const t = s.turns[f.ti];
        if (!this.hitOf(s, t, q)) continue;
        const k = `${f.si}:${t.n}`;
        f.set.add(k);
        if (isShown(t, { agentTurns, live: this.isLive(s, f.si, f.ti), turns: s.turns })) { f.hit++; f.newest ??= k; } else f.hidden++;
      }
    }
    f.done = true;
    // Not while a server's first result is out: that count is of its pages so far, and would
    // stand in for the whole one while the result's own count is under way.
    if (!this.searchPending(q)) this.found = f;
    this.landFind();
    return f;
  }
  // A new search goes to its newest match (setQuery) once that is known, which is in the
  // search's first slice unless the newest turns hold none. Not when the reader has moved the
  // list or the selection since, and not before the rows have the match: a selection the list
  // does not hold would be dropped.
  landFind() {
    const L = this.findLand;
    if (!L) return;
    const q = this.filterText();
    const f = this.find;
    if (!q || L.moves !== (this.readerMoves ?? 0) || L.sel !== this.sel) { this.findLand = null; return; }
    if (!f || f.q !== q) return;
    // A server's first result is still out: its matches so far are the oldest, not the newest.
    if (this.searchPending(q)) return;
    // The selection is on a match: it stays, and a reader who follows still does.
    if (this.sel && f.set.has(this.sel)) { this.findLand = null; return; }
    if (L.at == null) {
      const t = this.sel ? this.findTurn(this.sel) : null;
      const s = this.sel ? this.sessions[Number(this.sel.split(":")[0])] : null;
      L.at = Boolean(s && t && this.hitOf(s, t, q) && this.baseIndex?.has(this.sel));
      if (L.at) { this.findLand = null; return; }
    }
    // The Pinned view lists pins alone: its newest match is the last pin the search matches.
    let key = f.newest;
    if (this.view === "pinned") {
      if (!f.done) return;
      // Not matchKeys: it asks for the count, which asks for this.
      const mk = this.turnKeys(this.allRows()).filter((k) => f.set.has(k));
      key = mk.length ? mk[mk.length - 1] : null;
    }
    if (!key) { if (f.done) this.findLand = null; return; }
    if (!this.baseIndex?.has(key) && (this.rowJob || this.rowsKey == null)) return;
    this.findLand = null;
    this.sel = key;
    this.follow = false;
    this.scrollTo = { key, how: "center" };
  }
  // Where the selection is among the matches, counted from the newest: { at (1 for the
  // newest, 0 when no match is selected), n, fresh }. The newest is the newest one taken in
  // (matchTop), so a match that comes in on a live session moves no place: it is one of the
  // fresh ones, in neither at nor n. They are taken in when the reader goes to one, with no
  // match selected, in a new search (setQuery), and when agent messages are shown or hidden.
  // The Pinned view counts every pin the search matches.
  matchPlace() {
    const mk = this.matchKeys();
    const i = mk.indexOf(this.sel);
    const n = mk.length + this.olderMatches();
    if (this.view === "pinned") return { at: i < 0 ? 0 : mk.length - i, n, fresh: 0 };
    const f = this.findNow();
    const agents = Boolean(this.prefs.agentTurns);
    const top = this.matchTop;
    // Not by a count still under way, whose newest match may not be the newest.
    if (f.done && !this.searchPending(this.filterText())
      && (!top || top.agents !== agents || (i < 0 ? !this.rowJob : newSince([this.sel], top.key)))) this.matchTop = f.newest ? { key: f.newest, agents } : null;
    const fresh = i < 0 || !this.matchTop ? 0 : newSince(mk, this.matchTop.key);
    return { at: i < 0 ? 0 : mk.length - fresh - i, n: n - fresh, fresh };
  }

  // Turn n of the newest session that has one.
  // n is the whole session's number, as the rows show it (no): a turn the pane does not hold
  // has no key, and jumpAt gives its session (reachFor loads back to it; endwin.js turnAt).
  jumpAt(n) { return turnAt(this, n, (s) => capsOn(s.on)); }
  jumpKey(n) {
    const to = this.jumpAt(n);
    return typeof to === "string" ? to : null;
  }
  // Turn n of a session the pane shows is before the turns it holds: the pages before come
  // until it is held (endwin.js reach), and then it is selected, or what land says is done
  // (paneCheck), unless the reader has moved since. False when it is held, or the session's
  // older turns cannot be asked for.
  reachFor(s, n, cx, land = null) {
    if (!cx || !s || !this.sessions.includes(s) || !canPage(s, capsOn(s.on)) || !reach(s, n, land, this)) return false;
    this.olderCheck(cx);
    return true;
  }
  // A search's matches in turns before the ones held of the pane's session, by its server's
  // result (endwin.js olderHits): 0 with none, or with no result.
  olderMatches() {
    const s = this.current();
    const q = this.filterText();
    const cut = s && q && this.view !== "pinned" ? droppedOf(s) : 0;
    return cut ? olderHits(this.searchView(s, q)?.set, cut) : 0;
  }

  // Sets the filter field's text. "#12" selects turn 12 and scrolls to it; a hidden agent
  // turn turns agent messages on first. typed: by the reader, so a server is asked after a
  // pause (searchPause) and a short session is searched here meanwhile (searchView); any other
  // text is asked for at once.
  setQuery(text, cx, typed = false) {
    this.query = text ?? "";
    this.matchTop = null;
    // The sessions searched here for these words (searchView): none for a text not typed.
    this.searchedHere = typed ? new WeakSet() : null;
    if (typed) this.searchPause(cx); else this.searchWait = null;
    this.askSearch(cx);
    const n = jumpTarget(this.query);
    // A search starts at its newest match: the selection moves there unless it is on a match.
    // The newest match is known once the search's count has reached it (findStep, newest
    // first): at once on most sessions, in a later frame when the newest turns hold none.
    if (n == null && this.filterText()) {
      this.findLand = { moves: this.readerMoves ?? 0, sel: this.sel, at: null };
      // The rows for the new text, one slice of them: the match is gone to once they hold it.
      this.allRows();
      this.findStep();
      this.landFind();
      return;
    }
    this.findLand = null;
    const key = n ? this.jumpKey(n) : null;
    if (!key) return;
    this.showJumped(key, cx);
    // The end asked for and not drawn yet (latest) would take the draw from this: dropped.
    this.sel = key; this.follow = false; this.toBottom = false; this.scrollTo = { key, how: "center", flash: true };
  }

  // A jump to a turn's number shows it: a hidden agent message turns agent messages on. Also
  // for a turn that had to load back first (endwin.js paneLand).
  showJumped(key, cx) {
    if (cx && this.findTurn(key)?.agent && !this.prefs.agentTurns && !this.turnKeys(this.allRows()).includes(key)) this.setAgents(true, cx);
  }

  // The first turn of the day before or after the selected turn's day.
  dayStep(dir) {
    const keys = this.turnKeys(this.allRows());
    if (!keys.length) return null;
    const day = (k) => this.findTurn(k)?.day ?? dayKey(this.findTurn(k)?.ts);
    let i = Math.max(0, keys.indexOf(this.sel));
    const here = day(keys[i]);
    if (dir > 0) {
      while (i < keys.length && day(keys[i]) === here) i++;
      return keys[i] ?? null;
    }
    while (i > 0 && day(keys[i]) === here) i--;
    const prev = day(keys[i]);
    if (prev === here) return null;
    while (i > 0 && day(keys[i - 1]) === prev) i--;
    return keys[i];
  }

  kbd(t, k) {
    return div().flex_none().px(5).h(18).flex().items_center().rounded(4).border_1().border_color(t.border).bg(t.raised).text_size(10.5).text_color(t.dim).child(k);
  }

  // A tinted banner (guess, error) or a neutral block (ended, moved).
  banner(t, color, icon, title, body, buttons = []) {
    const neutral = !color;
    return v_flex().flex_none().gap(6)
      .when(neutral, (el) => el.px(12).py(10).bg(t.chrome).border_b(1).border_color(t.border))
      .when(!neutral, (el) => el.mx(10).mt(8).p(10).rounded(8).bg(alpha(color, 0.12)).border_1().border_color(alpha(color, 0.33)))
      .child(h_flex().gap(7).items_center()
        .child(svg(ICON(icon)).size(14).flex_none().text_color(color ?? t.muted))
        .child(div().flex_1().min_w(0).text_size(12.5).font_medium().text_color(t.foreground).child(title)))
      .when(Boolean(body), (el) => el.child(div().text_size(12).text_color(t.muted).child(body)))
      .when(buttons.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(buttons)));
  }

  button(t, id, label, onClick, icon, size = BUTTON) {
    return h_flex().id(id).h(size.h).px(size.px).gap(size.gap).items_center().rounded(6).cursor_pointer().bg(t.raised).border_1().border_color(t.border)
      .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(size.icon).text_color(t.muted)))
      .child(label);
  }

  chooseButton(t, choices) {
    return choices?.length > 1
      ? [this.button(t, "th-choose", `Choose from ${choices.length}…`, (_e, cx) => { this.choices = choices; this.choosing = true; cx.notify(); }, "list")]
      : [];
  }

  // The banners that apply now, as data: [color, icon, title, body, buttons()].
  bannerSpecs(t) {
    const out = [];
    const me = this.me();
    const n = this.current()?.turns.length ?? 0;
    const ended = this.res.ended;
    const at = this.res.endedAt ? ` at ${fmtTime(this.res.endedAt)}` : "";
    if (ended === "closed") {
      out.push([null, "circle-x", `Session ended · ${this.terminal} closed${at}`,
        `The ${plural(n, "turn")} read so far stay here. This pane no longer follows a terminal.`, () => this.closeButtons(t)]);
    } else if (ended === "exited") {
      out.push([null, "circle-x", `Session ended · ${this.agent().cmd} exited${at}`,
        `The ${plural(n, "turn")} read so far stay here. Start ${this.agent().cmd} in ${this.terminal} again and Threads follows the new session.`, () => this.closeButtons(t)]);
    }
    const p = this.pane();
    if (me && p && p.tab !== me.tab) {
      const tab = spaces().flatMap((s) => s.tabs).find((x) => x.id === p.tab);
      out.push([null, "moved", `${this.terminal} moved to tab "${tab?.name ?? "?"}"`,
        "Threads stays where it was opened. Terminal jumps to it; close this pane and open Threads there to follow it.",
        () => [this.button(t, "th-focusb", "Terminal", (_e, cx) => { this.focusTerminal(cx); cx.notify(); }, "square-terminal"), ...this.closeButtons(t, "Close")]]);
    }
    if (this.res.guess && !ended) {
      out.push([t?.working, "alert", "Guessed session",
        "No live record named this terminal's session, so this is the newest transcript for its folder. It may belong to another seat in the same folder.",
        () => this.chooseButton(t, this.res.choices)]);
    }
    const cur = this.current();
    if (cur?.missing)
      out.push([t?.blocked, "alert", "Transcript not found", `${cur.file.split("/").pop()} is no longer on disk. The turns read so far stay here; Threads reads it again if it comes back.`, () => []]);
    // The machine gave no answer: one banner, whether the lookup or the read found out.
    const lost = this.lostSpec(t);
    if (lost) out.push(lost);
    else if (cur?.error && (cur.loaded || cur.turns.length)) out.push([t?.blocked, "alert", "Could not read the transcript", cur.error, () => [this.retryButton(t)]]);
    return out;
  }

  bannerTitles() { return this.bannerSpecs(theme()).map((b) => b[2]); }

  banners(t) {
    return this.bannerSpecs(t).map(([color, icon, title, body, buttons]) => this.banner(t, color, icon, title, body, buttons()));
  }

  // The pane's content. The opening ends with any other state than its own draws (openCover,
  // openOver) once the session is read, failed or gone: "No turns yet", "No user messages
  // yet", a read error, no session found. Left on, it would say Reading and drop every key.
  body(t, focusedPanel, cx) {
    this.openDrew = false;
    const out = this.bodyNow(t, focusedPanel, cx);
    const s = this.current();
    if (this.openActive() && !this.openDrew && (!s || s.loaded || s.error || this.refusedNow())) this.openFinish();
    // The list showed without what came in as it was about to (openHeld), and the agent may
    // write no more: a draw takes it in.
    if (this.opening?.behind && !this.openActive()) { this.opening.behind = false; this.after(cx, 0, (cx) => cx.notify()); }
    // A session held by its end: the page before when the reader is near it, asked for after
    // this draw (a draw starts no task), once.
    if (!this.olderDue && this.olderNow()) {
      this.olderDue = true;
      this.after(cx, 0, (cx) => { this.olderDue = false; this.olderCheck(cx); });
    }
    return out;
  }
  // Whether the pane's one session is read and has no turn.
  noTurns() { const s = this.current(); return Boolean(s?.loaded && this.sessions.length === 1 && s.turns.length === 0); }
  bodyNow(t, focusedPanel, cx) {
    const r = this.res;
    const s = this.current();
    if (this.choosing) return this.chooser(t);
    if (r.kind === "resolving" && !s) return this.loading(t, "Finding the session…", null);
    if (r.kind === "remote") return this.remoteEmpty(t, r);
    // Amp: why it is not read, in one line, and the README section that says more.
    if (r.kind === "unsupported" && UNREAD[r.key]) {
      const u = UNREAD[r.key];
      return this.empty(t, mark(u.key, 36) ?? "messages", `${u.name} isn't supported`, u.why, "Threads reads only the sessions agents keep on this computer.",
        [this.button(t, "th-why-unread", `Why ${u.name} isn't supported`, () => { exec("open", [u.url]).catch(() => null); }, "info")]);
    }
    if (r.kind === "unsupported") return this.empty(t, "messages", `${r.name} isn't supported yet`, `Threads reads ${AGENT_NAMES.replace(/ or ([^ ]+)$/, " and $1")} sessions. Other terminal panes are left alone.`, null,
      [HARNESS.claude, HARNESS.codex, HARNESS.opencode, HARNESS.pi, HARNESS.cursor, HARNESS.antigravity].map((h) => h_flex().h(22).px(7).gap(5).items_center().rounded(5).border_1().border_color(t.border).text_size(11.5).text_color(t.muted)
        .child(mark(h.key, 12))
        .child(h.key === "claude" ? "Claude Code" : h.name)), true);
    if (r.kind === "gone" && !s) return this.empty(t, "circle-x", "Terminal closed", `${this.terminal} is gone, and nothing was read from it.`, null, this.closeButtons(t));
    if (r.kind === "error" && !s) return this.empty(t, "alert", "Something went wrong", r.error);
    if (r.kind === "none" && !s) return this.notFound(t, r);
    const noTurns = () => this.empty(t, mark(this.agent().key, 36) ?? "messages", "No turns yet", `Send a prompt to ${this.agent().cmd} in ${this.terminal ?? "its terminal"}. Each prompt and its final reply will show up here.`, "Threads only reads the session. It never types into the terminal.");
    if (r.kind === "pending" && !s) return noTurns();
    if (this.refusedNow()) return this.refusedView(t);
    if (s && !s.loaded && s.error && s.turns.length === 0)
      return this.empty(t, "alert", "Couldn't read this session", s.error, s.lost ? lostFoot(s.lost) : null, [this.retryButton(t), ...this.closeButtons(t)]);
    const gate = this.openGate(t, s, cx);
    if (gate) return gate;
    if (s && !s.loaded && s.turns.length === 0)
      return this.loading(t, `Reading session${s.size && harnessOfFile(s.file) !== "opencode" ? ` (${fmtBytes(s.size)})` : ""}…`, this.readPct(s));
    if (this.noTurns()) return noTurns();
    const why = this.holdDone();
    if (why) this.letGo(why, cx);
    // At the end there is no place to keep: the end is asked for in the frame the px go. Nor in
    // another list (the pins, the outline, a new search), whose row 0 the px are not for.
    if (this.stayPad > 0 && (this.follow || this.toBottom || this.view === "pinned" || this.outlined() || (this.stay && this.stay.q !== this.filterText()))) this.setPad(0);
    let rows = this.rows();
    // The first rows of a session still being built, in slices over several frames (buildStep):
    // no row yet, and no empty state either, which would say there is nothing while the turns
    // are still on their way.
    if (s && this.rowJob && !this.baseRows?.length && this.openActive()) return this.openCover(t, s, cx);
    if (s && this.rowJob && !this.baseRows?.length) return this.loading(t, `Reading session${s.size && harnessOfFile(s.file) !== "opencode" ? ` (${fmtBytes(s.size)})` : ""}…`, this.readPct(s));
    // Whether any turn shows is the base rows' to say: past the list's cap the rows drawn can
    // be one open turn's last items, with no turn's head among them.
    if (s?.loaded && !this.filterText() && this.counts().hiddenAll > 0 && !this.allRows().some((r) => TURN_KINDS.has(r.kind))) {
      const n = this.counts().hiddenAll;
      return this.empty(t, "bot", "No user messages yet",
        `No user messages in this session yet. ${plural(n, "agent message")} ${n === 1 ? "is" : "are"} hidden.`, null,
        [this.button(t, "th-show-agents", "Show them", (_e, cx) => { this.setAgents(true, cx); cx.notify(); }, "bot")]);
    }
    let slots = this.slotsMemo;
    const due = this.light ? [] : this.probeDue();
    // Rows that wait for heights (rowsWait) with none on the way show now.
    if (this.waitNow && !due.length) { this.waitNow = false; this.endWaitAt = null; rows = this.rows(); slots = this.slotsMemo; }
    // Parts left for later frames (PROBE_MAX): the parts drawn now report their sizes and
    // ask for a frame, but one that never reports would not, so ask here too.
    if (this.probeLeft > 0 && !this.probeNext) {
      this.probeNext = true;
      this.after(cx, 16, (cx) => { this.probeNext = false; cx.notify(); });
    }
    this.flushCode(cx);
    this.flushImages(cx);
    this.flushCalls(cx);
    // Scrolls wait until this frame has laid the list out with its new rows, and until every
    // row has its new shape (SHAPE_MS): the list keeps its offset in px, so a scroll worked out
    // from old heights lands away from its row once the rows above it are reshaped. The next
    // frame is already asked for (render).
    // A reader at the end through a re-wrap stays at the end: in this frame, every frame, until
    // the place is let go (holdDone).
    if (this.anchor?.end && rows.length && !this.scrollTo) { this.pinningUntil = Date.now() + 1000; this.askEnd(); }
    // So does a reader who follows, in the frame the rows or their heights change: older turns come
    // in above, or a reply grows. The list keeps its offset in px, so until a scroll a frame later
    // it showed another part of the session, a whole page of turns away.
    else if (this.follow && rows.length && !this.scrollTo && this.view !== "pinned" && !this.outlined() && (rows !== this.endRows || slots !== this.endSlots)) this.askEnd();
    // And a reader anywhere else: what is on screen stays where it is.
    else if (this.stayDue(rows, slots)) { this.stayPut(rows, slots, cx); rows = this.rows(); slots = this.slotsMemo; }
    this.endRows = rows;
    this.endSlots = slots;
    this.endAt = this.endLayout();
    this.endOpen = this.openParts();
    // A list cut anew, or a window moved, since its last layout holds other items at the offset in px it kept,
    // which can be anywhere in them: the end of the session, for a turn after a long open one.
    // So a scroll to come has its row asked for at once, for this frame's layout, whether it is
    // taken below or waits (for the rows to settle, or for a card's measures), and again in
    // each frame it waits (held), as rows reshaped above it move it: the reader sees its row,
    // never other items, and the scroll then lands it from there.
    const st0 = this.scrollTo;
    if (st0 && (st0.held || (this.capSpan ?? "") !== (this.capLaid ?? ""))) {
      const { i, how } = this.scrollRow(st0);
      if (i >= 0) { this.ownAsk(this.landTop(rows, i, how), how === "center" ? "center" : "top"); st0.held = true; }
    }
    // So is the end, for latest over other items (from the oldest window, say): asked for at
    // once, for this frame's layout, and again 16 ms on as below.
    else if (this.toBottom && rows.length && (this.capSpan ?? "") !== (this.capLaid ?? "")) this.askEnd();
    const unsettled = this.shapeLeft > 0 || this.staleRows?.length || this.rowJob;
    if (!(this.toBottom || this.scrollTo) || !unsettled) this.scrollWait = 0;
    else if (!this.scrollWait) this.scrollWait = Date.now();
    // A scroll to a place waits 2 s at most: while renders keep being stopped the rows never
    // settle. The end is held to in every frame while they do (below).
    const bottomHeld = this.toBottom && !this.scrollTo;
    // A step's ask dropped for the end, which can be held for long before it lands, or never land,
    // is not owed to the next step either.
    if (bottomHeld) this.stepDue = null;
    // The opening's end is held in this frame while parts above it are still measured (each
    // measure moves the end down, and a scroll a frame later showed it slip and Jump to latest
    // flash), and in every frame the list is drawn hidden under the loading state, the one that
    // shows it among them. The frame in which nothing is left to measure still holds it: its
    // slots carry the last measures, which came in after the frame before was laid out (the
    // rig showed a 79 px slip there, and a 15 px one on a short session's first frame shown).
    const partsDue = bottomHeld && (this.openActive() || this.openHold);
    if (this.openHold && !(this.probeLeft > 0)) this.openHold = false;
    if ((this.toBottom || this.scrollTo) && (unsettled || partsDue) && (bottomHeld || Date.now() - this.scrollWait < SCROLL_WAIT_MS)) {
      // A return's wait for the probe (until, below) starts once the rows are reshaped.
      if (this.scrollTo?.until) this.scrollTo.until = Math.max(this.scrollTo.until, Date.now() + 400);
      // To the end in this frame, every frame while they settle: rows reshaped above the view
      // push it up, since the list keeps its offset in px, and a scroll a frame later showed
      // the view jumping up and back. Before, the list stayed at the oldest turn when renders
      // were stopped through a load and the rows never settled.
      if (bottomHeld && rows.length) {
        this.pinningUntil = Date.now() + 1000;
        this.askEnd();
      }
    } else if (this.toBottom && rows.length) {
      this.toBottom = false;
      this.scrollTo = null;
      const landN = (this.landN = (this.landN ?? 0) + 1);
      this.pinningUntil = Date.now() + 1000;
      this.upAt = 0;
      this.downAt = 0;
      const holds = this.holds ?? 0;
      const wheels = this.wheelN ?? 0;
      this.after(cx, 16, (cx) => {
        if ((this.holds ?? 0) !== holds) return; // a highlight started meanwhile (holdForSelect)
        if ((this.wheelN ?? 0) !== wheels) return; // the reader's wheel since (listWheel)
        // A newer scroll since, waiting or landed (a jump, a pin, latest again): it has its own.
        if (this.landN !== landN || this.scrollTo) return;
        this.askEnd();
        cx.notify();
      });
    } else if (this.scrollTo?.until && due.length && (!this.scrollTo.opened || this.waitNow || this.cardWaits(this.scrollTo.key)) && Date.now() < this.scrollTo.until) {
      // A return waits for the card's parts to be measured: estimates can be off by 100 px,
      // and the list keeps its offset in px, so it would land away from the place.
      this.after(cx, 60, (cx) => cx.notify());
    } else if (this.scrollTo) {
      // A pin's place can be gone (the reply changed): the next best item, then the card.
      const st = this.scrollTo;
      // The pane's own scrolls never count as the person's (stickCheck). debugScroll counts at
      // its command, once: its landing asks (ownAsk), like every landing's, do not count again.
      if (st.person) { this.upAt = Date.now() + 600; this.downAt = this.upAt; }
      else { this.scrollBusyUntil = Date.now() + 500; this.upAt = 0; this.downAt = 0; }
      let { i, how } = this.scrollRow(st);
      this.scrollTo = null;
      // The landing's asks 16 and 48 ms on, unless the reader has wheeled since (listWheel), or
      // a newer scroll has come (a jump or latest, waiting or landed: landN): each asks for its
      // row by key, in the rows of its own frame then, which a window moved since re-indexes.
      const wheels = this.wheelN ?? 0;
      const landN = (this.landN = (this.landN ?? 0) + 1);
      const still = () => (this.wheelN ?? 0) === wheels && this.landN === landN && !this.scrollTo && !this.toBottom;
      const ask = (k, h) => {
        if (!still()) return;
        const now = rows[k] ? this.rowIndex(rows[k].key) : -1;
        if (now >= 0) this.ownAsk(now, h);
      };
      // A jump held while it waited (the held ask above) has its turn on screen already, at
      // the top or the centre: the first ask, which only brings an item below the view into
      // it, would show a third place between the held one and the landing, so it is left out.
      const first = (ms, fn) => { if (!st.held) this.after(cx, ms, fn); };
      // A jump the person asked for (a rail tick or card, a pin return, #n in the search, Go to
      // that reply) flashes the turn it lands on, after the scroll (a second press's follow-up
      // scroll flashes instead).
      if (i >= 0 && st.flash && !(how === "land" && st.resume)) this.flashTurn(rowTurnKey(rows[i]) ?? rows[i].key, cx);
      // A closed or running turn with pasted images has its tiles in the item over its row
      // (wtop): a scroll to the turn takes them along (landTop).
      const lead = (k) => this.landTop(rows, k);
      // A second press goes on to the place further down the turn, under a line that says the
      // turn starts above, which the next frame's rows carry.
      if (i >= 0 && how === "land" && st.resume) {
        this.pinResume = { key: st.head, part: rows[i].key };
        this.scrollTo = { key: `resume:${st.head}`, how: "land", or: [rows[i].key], until: Date.now() + 400, flash: st.flash };
        i = -1;
        this.after(cx, 0, (cx) => cx.notify());
      }
      // A turn's head at the top of the pane, with the note above it when the search hides
      // the turn. It lands like a place, so a head already on screen still goes to the top.
      if (i >= 0 && how === "head") {
        i = this.landTop(rows, i, how);
        how = "land";
      }
      if (i >= 0 && how === "card") {
        // The card's last part to the near edge, then its head: a card that fits ends up
        // wholly on screen, and a taller one shows from its head down.
        let j = i;
        while (j + 1 < rows.length && CARD.has(rows[j + 1].kind) && rows[j + 1].kind !== "head") j++;
        // A return to a turn the search hides: its note shows above its head (landTop).
        const top = this.landTop(rows, i, how);
        // A turn just opened comes in with its heights (rowsWait), so it goes to that place in the
        // same frame: asked for in two steps after it, the text moved three times.
        if (st.opened && !st.held && this.listH > 0) { this.landCard(slots, top, j, cx); rows = this.rows(); slots = this.slotsMemo; this.endRows = rows; this.endSlots = slots; }
        else first(16, (cx) => { ask(j, "top"); cx.notify(); });
        this.after(cx, 48, (cx) => { ask(top, "top"); cx.notify(); });
      } else if (i >= 0 && how === "land") {
        // scroll_to_item only brings an item to the nearest edge, so a place below the view
        // would land at the bottom. An item a pane further down first, then the place, which
        // is then above the view and lands at the top.
        i = lead(i);
        let j = i;
        for (let below = 0; j + 1 < rows.length && below < this.listH; j++) below += slots[j];
        // Clear of the floating top, which covers the list's first TOP_BAND px: an earlier item
        // at the top (a short way, a quarter of the pane at most), or level with a rail tick.
        const minTop = this.floating() ? TOP_BAND : 0;
        // A rail click lands the turn's top level with its tick (landExact). Other jumps take an
        // earlier item at the top a short way up (landPlan), and when none fits, the turn's top
        // just under the floating top, never under it.
        let p = st.at == null ? landPlan(slots, i, this.listH, minTop, minTop, this.listH / 4) : null;
        if (!p || p.y < minTop) p = landExact(slots, i, Math.round(Math.max(minTop, st.at ?? minTop)));
        const lift = p.lift ?? 0;
        this.landed = { key: rows[i]?.key ?? null, ...p };
        first(16, (cx) => { ask(j, "top"); cx.notify(); });
        // The lift goes with the ask, and comes off with any lift left by an older landing, whose
        // own end Herdr stopped before it was asked for (liftN): a newer landing keeps its own.
        // Herdr can stop this draw between the two asks, and after a wheel or a newer jump the next
        // draw does not land this one again (renderWant). So the lift's own callback asks for an end
        // too, before it puts the lift on: with no lift left to take off, that end does nothing.
        this.after(cx, 48, (cx) => {
          if (lift > 0 && still()) {
            this.after(cx, 72, (cx) => { if (!(this.landLift > 0) || this.liftN > landN) return; this.landLift = 0; this.fitKey = null; cx.notify(); });
            this.landLift = lift; this.liftN = landN; this.fitKey = null;
          }
          ask(p.j, p.how);
          cx.notify();
        });
        if (lift > 0) this.after(cx, 120, (cx) => { if ((this.liftN ?? 0) > landN) return; this.landLift = 0; this.fitKey = null; cx.notify(); });
      } else if (i >= 0) {
        const top = lead(i);
        // A key held down can repeat before the ask below, which a newer jump drops, every time.
        // So a landing right after one whose ask was never made asks in its own frame too.
        if (!st.held) {
          if (this.stepDue === landN - 1) this.ownAsk(i, how);
          this.stepDue = landN;
        }
        first(16, (cx) => { if (still()) this.stepDue = null; ask(i, how); cx.notify(); });
        if (top !== i) this.after(cx, 48, (cx) => { ask(top, how); cx.notify(); });
      }
    }
    // The cut this frame lays out (capSpan).
    this.capLaid = this.capSpan;
    const dim = Boolean(this.res.ended);
    const sticky = this.stickyDay();
    this.stickyShown = sticky?.key ?? null;
    this.stickyNow = sticky;
    // The Pinned view's day while scrolling has a strip of its own above the list, so it never
    // covers a message or a control. The strip stays while the list has day bands (it shows
    // nothing while a band is at the top), so the list does not move when the day appears.
    // The floating top shows a pill over the list instead, only while scrolling (floatTop).
    const strip = !this.floating() && this.hasDayStrip(rows);
    const body = v_flex().id("threads-body").flex_1().min_h(0).relative()
      .on_mouse_move((e, cx) => {
        if (this.covered()) return;
        const x = e.local_position?.x;
        this.mouseX = x == null ? null : x / this.zoom() - this.colLeft();
        this.notePointer(e.position, cx);
        if (e.pressed_button) return;
        const y = e.local_position?.y;
        this.noteHot(y == null ? null : y / this.zoom() - (strip ? DAY_STRIP : 0), cx);
      })
      .on_hover((on, cx) => { if (!on) this.noteHot(null, cx); })
      // Where the press landed, for the action bar (a list item takes one click handler,
      // so its parts are told apart by position), in design px.
      .on_mouse_down("left", (e, cx) => {
        if (this.covered()) return;
        const x = e.local_position?.x;
        const w = e.bounds?.width;
        // In the column's own px: a centred column starts colLeft() in.
        this.pressX = x == null ? null : x / this.zoom() - this.colLeft();
        this.bodyW = w == null ? null : Math.min(w / this.zoom(), this.width);
        this.pressAt = e.position ? { x: e.position.x, y: e.position.y } : null;
        // And how far down the list's content, by Herdr's scroll offset (closedHit).
        const y = e.local_position?.y;
        const pos = y == null ? null : scrollPos(this.scroll);
        this.pressY = pos ? { at: y / this.zoom() - (strip ? DAY_STRIP : 0) + pos.off, all: pos.content > pos.view ? pos.content : 0 } : null;
        this.pressMoved = 0;
        this.pressCount = e.click_count ?? 1;
        // A double or triple press selects a word or a paragraph straight away, and the turn
        // its first press was about to open stays closed (OPEN_WAIT_MS).
        if (this.pressCount > 1) { this.holdForSelect(); this.liftFill(this.sel, cx); }
        this.notePress(cx);
      })
      .when(strip, (el) => el.child(h_flex().id("th-day-strip").h(DAY_STRIP).flex_none().w_full().justify_center().items_center().bg(t.background)
        .border_b_1().border_color(sticky ? t.border : t.background)
        .when(Boolean(sticky), (el) => el.child(div().id("th-sticky-day").child(this.dayPill(t, sticky))))))
      .child(div().id("threads-listbox").flex_1().min_h(0).w_full().relative()
        .on_size_change((size, cx) => {
          const h = size.height / this.zoom();
          if (Math.abs(h - this.listH) <= 1) return;
          // The draw of a new size is the likeliest to be stopped: the 120 ms timer that asks
          // for it again is started here, outside that draw.
          if (cx?.timer) this.fastWake(cx);
          // Following at the end, a shorter list keeps the end: Herdr keeps the offset from the
          // top, so the rows at the bottom would go out of view. By follow, not by the end on
          // screen: the layout at the new height may come before this, with the end already off.
          if (h < this.listH && this.follow && this.view !== "pinned" && !this.outlined() && !this.scrollTo) this.toBottom = true;
          this.listH = h;
          cx.notify();
        })
        .on_scroll_wheel((e, cx) => { if (!this.covered()) this.listWheel(e, cx); })
        .child(h_flex().size_full().justify_center().child(div().h_full().w_full()
          .child(v_virtual_list(this.listGen ? `threads-list-${this.listGen}` : "threads-list", rows.length, slots, (i) => rows[i]?.key ?? `gone:${i}`,
            (range, cx) => this.listItems(t, rows, slots, range, focusedPanel, dim, cx))
            .track_scroll(this.scroll)
            .on_item_click((key, cx) => this.click(key, cx))
            .size_full())))
        .children(this.pinButtons(t, this.pinButtonRows(rows, slots)))
        .when(this.railShown(), (el) => el.child(this.railView(t))))
      .when(Boolean(s && !s.loaded && !s.error), (el) => el.child(this.progress(t, s)))
      .when(due.length > 0, (el) => el.child(this.probe(t, due)));
    return this.openActive() ? this.openOver(t, s, body, rows, cx) : body;
  }

  // ---- the opening ----
  // A pane's first session opens at its end, still. While it is read there are no rows and no
  // scrolling: the loading state fills the pane (openView). Once read, built and shaped, the
  // list is drawn hidden under it at its end until every part on screen is measured, and then
  // shown. Above it, parts are measured out of view with the end held (render: partsDue); a
  // scroll up meanwhile takes the place on screen (listWheel). A pane whose list is ready
  // within OPEN_QUIET_MS goes straight to it and paints nothing before. Armed only by a draw
  // while the pane's first session is unread: a session that comes after a list was shown
  // (/clear, a new session) opens as it always did.
  openGate(t, s, cx) {
    if (!s) return null;
    let o = this.opening;
    if (!o || o.list !== this.sessions) {
      this.opening = o = null;
      if (s.loaded || this.shownList === this.sessions) { this.shownList = this.sessions; return null; }
      o = this.opening = { list: this.sessions, at: Date.now(), painted: false, done: false, pct: null, peek: false, v: null, stats: null, newest: null, mtime: null };
    }
    if (o.done) return null;
    // A read that failed shows its error, as before.
    if (s.error) { this.openFinish(); return null; }
    if (s.loaded) return null;
    return this.openCover(t, s, cx);
  }
  // The whole pane, before a list can be drawn: its background alone within the quiet time,
  // then the loading state.
  openCover(t, s, cx) {
    const o = this.opening;
    this.openDrew = true;
    if (!o.painted && Date.now() - o.at < OPEN_QUIET_MS) { this.openTick(cx); return v_flex().flex_1().min_h(0).bg(t.background); }
    o.painted = true;
    return this.openView(t, s);
  }
  // A frame when the quiet time ends, so the loading state paints even if nothing else draws.
  openTick(cx) {
    const o = this.opening;
    if (o.tick) return;
    o.tick = true;
    this.after(cx, Math.max(0, OPEN_QUIET_MS - (Date.now() - o.at)) + 10, (cx) => { o.tick = false; cx.notify(); });
  }
  // The list, built and shaped, drawn at its end under the loading state until what it shows is
  // measured (openReady); then shown in the same frame, nothing on screen left to move.
  openOver(t, s, body, rows, cx) {
    const o = this.opening;
    // A place kept from the Chat this one stands in for (dock.js keepLand): once the list is
    // measured at its end it goes there under the loading state, and shows in the next frame.
    if (o.placed) { this.openFinish(false); return body; }
    const ready = this.openReady(rows) && !this.openLate();
    const place = ready ? this.keepPlace : null;
    if (ready && !place) { this.openFinish(); return body; }
    this.openDrew = true;
    if (place) { this.keepPlace = null; o.placed = true; this.keepAt(place); } else {
      this.follow = true;
      if (!this.bottomShown) this.toBottom = true;
    }
    if (!o.next) { o.next = true; this.after(cx, 16, (cx) => { o.next = false; cx.notify(); }); }
    const quiet = !o.painted && Date.now() - o.at < OPEN_QUIET_MS;
    if (!quiet) o.painted = true;
    return v_flex().id("th-open").flex_1().min_h(0).relative()
      .child(body.opacity(0))
      .child(v_flex().absolute().top(0).left(0).right(0).bottom(0).bg(t.background).when(!quiet, (el) => el.child(this.openView(t, s))));
  }
  // The key of the rows the opening goes on with while the agent writes, or null when rows are to
  // be built. A write starts a build over several frames, which share one frame's time for
  // shaping, so on a slow computer writes that kept coming left the rows above no time, and the
  // list never showed. So the rows of a session read stay until they are ready, as when nobody
  // writes. What was written meanwhile is taken in by one build before the list shows (openLate);
  // what comes after that is, once it has.
  openHeld(rest) {
    const o = this.opening;
    const b = this.rowBuild;
    if (o) o.behind = this.openActive() && o.status !== undefined && o.status !== this.status();
    if (!this.openActive() || !b?.loaded || b === o.late || b.rest !== rest || this.rowJob || !this.baseRows?.length || this.rowsKey == null || this.rowsKey === "again") return null;
    if (b.sessions.length !== this.sessions.length || this.sessions.some((s, i) => s !== b.sessions[i] || !s.loaded)) return null;
    if (!this.sessions.some((s, i) => s.version !== b.vers[i])) return null;
    o.behind = true;
    return this.rowsKey;
  }
  // The terminal's status for the rows. While the opening builds a session read it stays as it
  // was: every row is built again when it changes, as slow as the writes were. The build before
  // the list shows (openLate) takes the new one, and so do the draws after.
  openStatus() {
    const o = this.opening;
    if (!this.openActive() || !this.sessions.every((s) => s.loaded)) return this.status();
    if (o.status === undefined) o.status = this.status();
    return o.status;
  }
  // Whether rows ready to show wait for what was written since they were built: once.
  openLate() {
    const o = this.opening;
    if (!o.behind || o.late) return false;
    o.late = this.rowBuild;
    o.status = undefined;
    return true;
  }
  // Ready to show: every row built and shaped, and the list last drawn with them at its end
  // with every part in view measured (or tried three times, as the probe gives up). A short
  // session waits for the same, under the background alone (the rig showed its first rows
  // move twice in 25 ms when they were shown as soon as they were built).
  openReady(rows) {
    if (this.rowJob || this.staleRows?.length || this.shapeLeft > 0 || !rows.length) return false;
    const n = Number(String(this.lastRange ?? "").split("/")[1]);
    if (n !== rows.length || !this.bottomShown || !this.viewRange) return false;
    return !this.partsWaiting(rows, this.viewRange[0], this.viewRange[1]);
  }
  // Whether a part in rows a..b is still to be measured, by the probe's own test (probeDue).
  partsWaiting(rows, a, b) {
    const base = this.sigBase();
    for (let i = Math.max(0, a); i < b && i < rows.length; i++) {
      const r = rows[i];
      const part = PROBED.has(r.kind) ? r : r.kind === "turn" && r.shape?.md != null ? this.cmdFor(r)
        : r.live && (r.kind === "working" || r.kind === "wrow") ? this.workYou(r) : null;
      if (!part) continue;
      const sig = this.partSig(part, base);
      if (this.measOf(part.key, sig) > 0) continue;
      if ((this.probeTries?.get(`${part.key}|${sig}`) ?? 0) >= 3) continue;
      return true;
    }
    return false;
  }
  // atEnd false: the reader's place was taken already (openOver), so the end is not asked for.
  openFinish(atEnd = true) {
    const o = this.opening;
    o.done = true;
    // The chart's memo goes with the loading state (loadChart), and the rows it waited on (openLate).
    o.chart = null;
    o.late = null;
    o.shownAt = Date.now();
    this.shownList = this.sessions;
    // The end is held while parts above it wait, and in the next frame (render: partsDue).
    if (!atEnd) return;
    // A place still waiting (the opening ended with nothing drawn) is taken now.
    const place = this.keepPlace;
    if (place) { this.keepPlace = null; this.keepAt(place); return; }
    this.openHold = true;
    this.follow = true;
    this.toBottom = true;
  }
  // Once the first chunk is in: the file's last write (one stat) and, from a short read of its
  // end, the newest prompt a person typed. A file read in one chunk has its end already;
  // OpenCode's database and Cursor's transcripts are not read by bytes from the end.
  // Asked by the pane that reads s, for every pane on it: the reader may be a Trajectory, which
  // has no loading state. by: that read (budget.js lookDue).
  openPeek(s, cx, by = {}) {
    this.openSwitch(s);
    const o = this.opening;
    if (o && this.current() === s) o.peek = s;
    const look = openLook(s, by);
    const h = harnessOfFile(s.file);
    if (h === "opencode") { look.peeked = true; return; }
    this.openStat(s, cx);
    if (h === "cursor" || !(s.size > CHUNK)) { look.peeked = true; return; }
    // Looked at before, and nothing was written since: its end is the same.
    if (look.peeked && look.mtime != null && look.size === s.size) return;
    const size = s.size;
    const t0 = now();
    look.out = by;
    const from = Math.max(0, s.size - OPEN_PEEK);
    cx.spawn(async (cx) => {
      try {
        const r = await readChunk(s, from, OPEN_PEEK);
        if (o) o.peekMs = now() - t0;
        if (this.forgotten || lookOf(s) !== look || look.by !== by || r.code !== 0) return;
        const c = newChunk();
        for (const l of r.stdout.split("\n")) parseLine(c, l);
        const tail = newSession(s.id, s.file);
        tail.senders = s.senders;
        for (const e of c.events) apply(tail, e);
        look.newest = newestPrompt(tail.turns) ?? look.newest;
        Object.assign(look, { peeked: true, size });
        this.looked(s, cx);
      } catch {
        // No preview: the line stays empty.
      } finally {
        if (look.out === by) { look.out = null; lookRest(look, now() - t0); }
      }
    });
  }
  // The file's last write, for "last active": with each look, and again once it is read.
  // Of two stats out at once (a second read, a follower's), an answer is kept unless a stat asked
  // for after it was kept already; one that came to nothing keeps nothing and holds back none.
  openStat(s, cx) {
    if (harnessOfFile(s.file) === "opencode") return;
    const look = openLook(s);
    const seq = (look.statSeq = (look.statSeq ?? 0) + 1);
    (s.on ? atOf(s.on) : Promise.resolve(null)).then((at) => listMtimes(at, [s.file])).then((m) => {
      if (this.forgotten || lookOf(s) !== look || !m.get(s.file) || seq < (look.statKept ?? 0)) return;
      look.statKept = seq;
      look.mtime = m.get(s.file);
      this.looked(s, cx);
    }).catch(() => {});
  }
  // A loading state that shows s, in this pane or another on it.
  lookWanted(s) { return [this, ...sharers(s)].some((p) => p.opening && !p.opening.done && p.opening.list === p.sessions && p.current() === s); }
  // Something of s's look came in: this pane takes it, and the others on s draw again.
  looked(s, cx) {
    this.takeLook(s);
    this.tellSharers(s);
    cx.notify();
  }
  // What was found of s, for the loading state here.
  takeLook(s) {
    const o = this.opening;
    const look = lookOf(s);
    if (!o || !look || o.done || this.current() !== s || this.refusedNow()) return;
    o.mtime = look.mtime ?? o.mtime;
    o.newest = look.newest ?? o.newest;
  }
  // The last write, the newest prompt and the summed figures are one session's: another one
  // on the list (a /clear, a restart while the first still loads) has none of them until its
  // own stat, peek and sums, which its first chunk asks for (peek holds the session peeked,
  // so it differs). The figures' key has no session in it, so it is cleared here too. Called
  // before that chunk is read (read), and by the loading state while a read of the first
  // holds it.
  openSwitch(s) {
    const o = this.opening;
    if (!o || o.shows === s) return;
    Object.assign(o, { shows: s, mtime: null, newest: null, v: null, stats: null, chart: null });
  }
  // What the loading state shows now (ui.js openLines). The counts are summed again only when
  // the session changed, as the status line's are (statusStats): those, and after a trim the
  // counts of the turns that went with them (budget.js countsBefore).
  openInfo(s) {
    const o = this.opening;
    this.openSwitch(s);
    this.takeLook(s);
    // The bar and the peaks are this session's: another one on the list (a /clear, a restart
    // while the first still loads) starts from its own.
    if (o.peakFor !== s) { o.peakFor = s; o.peak = {}; o.pct = null; }
    const pct = this.readPct(s) ?? (s.loaded ? 100 : null);
    // The bar never goes back (a chunk read again at a smaller size, a rewind).
    if (pct != null) o.pct = Math.max(o.pct ?? 0, pct);
    const v = `${s.version}|${s.turns.length}|${s.loaded ? 1 : 0}|${this.pinVer}`;
    if (o.v !== v || !o.stats) {
      o.v = v;
      // With the turns the memory budget let go of as the session was read (budget.js trim).
      const gone = countsBefore(s);
      const shown = this.statusStats();
      const st = gone ? sumsStats(addSums(gone.sums, this.statusMemo.sums)) : shown;
      const turns = s.turns.length + (gone?.turns ?? 0);
      let prompts = gone?.prompts ?? 0;
      for (const t of s.turns) if (isPrompt(t)) prompts++;
      let model = null;
      for (let i = s.turns.length - 1; i >= 0 && !model; i--) model = s.turns[i].model ?? null;
      o.stats = { tools: st.tools, tokens: st.tokens, cachePct: st.cachePct, turns, prompts, model, pins: this.pinStore.sessions[this.sessionKey(s)]?.pins?.length ?? 0 };
    }
    const h = harnessOfFile(s.file);
    const read = s.offset > 0 || s.loaded;
    const si = this.sessions.indexOf(s);
    const info = {
      offset: s.offset, size: s.size, pct: o.pct, units: h === "opencode" ? "turns" : "bytes", turns: o.stats.turns, loaded: Boolean(s.loaded),
      agent: h === "claude" ? "Claude Code" : this.agent().name, model: o.stats.model, start: startOf(s), active: o.mtime,
      working: Boolean(s.loaded && s.turns.length && this.isLive(s, si, s.turns.length - 1)),
      prompts: read ? o.stats.prompts : null, tools: read ? o.stats.tools : null, tokens: read ? o.stats.tokens : null, cachePct: read ? o.stats.cachePct : null, pins: o.stats.pins,
      newest: (s.loaded ? newestPrompt(s.turns) : null) ?? o.newest, now: Date.now(),
    };
    // Every figure holds its peak, as the bar does: a read started over part way (a stall,
    // a replaced file) counts up from the top again under what was already shown.
    const peak = (o.peak ??= {});
    for (const k of OPEN_PEAKS) if (info[k] != null || peak[k] != null) info[k] = peak[k] = Math.max(peak[k] ?? 0, info[k] ?? 0);
    return info;
  }
  // The loading state, at the list's column: what is read and found so far, then what is known
  // of the session. Every line keeps its row from the first paint (ui.js openLines), and each
  // digit takes a cell of one width, so nothing moves as figures arrive and grow.
  openView(t, s) {
    const info = this.openInfo(s);
    const L = openLines(info);
    const C = openCounts(info);
    const pct = this.opening.pct;
    const figs = (text, size) => {
      const cw = Math.ceil(size * 0.62);
      return figRuns(text).map(([x, f]) => (f
        ? h_flex().flex_none().children([...x].map((ch) => (/\d/.test(ch) ? div().flex_none().w(cw).flex().justify_center().child(ch) : div().flex_none().child(ch))))
        : div().flex_none().whitespace_nowrap().child(x)));
    };
    const line = (text, h, size, color, mt) => h_flex().h(h).mt(mt).flex_none().w_full().min_w(0).overflow_hidden().items_center()
      .text_size(size).text_color(color).children(figs(text, size));
    const w = Math.min(this.width, this.pw());
    // Two lines of the newest prompt at 12.5 px, cut at a word with "…".
    const room = Math.max(20, Math.floor(((w - 2 * ROW.PAD_X) / 6.6) * 2) - 2);
    let said = L[8];
    if (said.length > room) said = `${said.slice(0, room).replace(/\s+\S*$/, "")} …`;
    const mk = mark(this.agent().key, 14);
    return v_flex().id("th-opening").flex_1().min_h(0).w_full().bg(t.background).items_center()
      // Clear of the floating top, as the list's first row is (TOP_BAND).
      .child(v_flex().w(w).px(ROW.PAD_X).pt(18 + (this.floating() ? TOP_BAND : 0)).flex_none()
        .child(h_flex().h(32).flex_none().items_center().text_size(14).font_semibold().text_color(t.foreground).child(L[0]))
        .child(line(L[1], 18, 12.5, t.muted, 2))
        .child(div().h(3).mt(6).flex_none().w_full().rounded(2).bg(t.border).overflow_hidden()
          .child(pct != null ? div().h_full().w(`${pct}%`).bg(t.accent) : div().h_full().w("30%").bg(t.accent).loop("opacity", { from: 0.3, to: 1, period: 1100 })))
        .child(line(L[2], 18, 12.5, t.foreground, 8))
        .child(this.loadChart(t, s, w - 2 * ROW.PAD_X))
        .child(h_flex().h(18).mt(18).flex_none().gap(6).items_center().min_w(0)
          .when(Boolean(mk), (el) => el.child(mk))
          .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(12).text_color(t.muted).children(figs(L[3], 12))))
        .child(line(L[4], 18, 12, t.muted, 4))
        .child(line(L[5], 18, 12, t.muted, 4))
        .child(line(C[0], 18, 12, t.muted, 4))
        .child(line(C[1], 18, 12, t.muted, 2))
        .child(line(L[7], 16, 11.5, t.dim, 18))
        .child(div().h(38).mt(4).flex_none().w_full().overflow_hidden().text_size(12.5).line_height("19px").text_color(t.foreground).child(said || " ")));
  }

  // ---- the loading chart (chart.js) ----
  // Under the bar: tokens over the session's time by model (prompts for Cursor), filled to
  // the point read, with its scale, time axis and legend. Each row has its place from the
  // first paint, empty until the series has a point. The model and its paths are made again
  // only when the series, the width, the file's last write or the theme change, and are
  // dropped with the loading state (openFinish).
  loadChart(t, s, w) {
    const o = this.opening;
    const h = CHART.H;
    const b = s.burn ?? null;
    const end = o.mtime ?? null;
    const key = `${b?.ver ?? -1}|${w}|${s.loaded ? 1 : 0}|${end}|${dayKey(Date.now())}|${t.background}|${t.foreground}|${t.accent}`;
    let c = o.chart;
    if (!c || c.key !== key || c.b !== b) {
      const m = chartModel(b, { w, h, end, loaded: Boolean(s.loaded), prompts: harnessOfFile(s.file) === "cursor", agent: this.agent().name });
      o.chart = c = { key, b, m, inks: this.chartInks(t), paints: null };
      c.paints = this.chartPaints(c, h);
    }
    const { m, inks } = c;
    const label = (text, color = t.dim) => div().flex_none().whitespace_nowrap().text_size(11.5).text_color(color).child(text);
    // Painted first: a paint that fails drops the paths, and the bars draw in this same frame.
    const painted = this.chartPainted(c, w, h);
    const fallback = !c.paints;
    return v_flex().id("th-load-chart").flex_none().w(w)
      .child(h_flex().h(16).mt(16).flex_none().w_full().items_center().justify_between()
        .child(label(m.title)).child(label(m.top || " ")))
      .child(div().id("th-load-plot").relative().h(h + 1).mt(6).flex_none().w(w).overflow_hidden()
        .child(div().absolute().top(0).left(0).w(w).h(1).bg(inks.grid))
        .child(div().absolute().top(h / 2).left(0).w(w).h(1).bg(inks.grid))
        .children(painted)
        .when(fallback, (el) => el.children(this.chartBars(m, inks, h)))
        .child(div().absolute().top(h).left(0).w(Math.max(0, m.base)).h(1).bg(inks.axis))
        .when(m.readX != null, (el) => el.child(div().absolute().top(0).left(m.readX).w(1).h(h).bg(inks.edge))))
      .child(div().relative().h(14).mt(5).flex_none().w(w).overflow_hidden().text_size(10.5).text_color(t.dim)
        .children(m.labels.map((l) => (l.right ? div().absolute().top(0).right(0) : div().absolute().top(0).left(l.x)).whitespace_nowrap().child(l.text))))
      .child(h_flex().h(16).mt(8).flex_none().w_full().gap(14).items_center().overflow_hidden()
        .children(m.legend.map((it) => h_flex().flex_none().gap(5).items_center()
          .child(div().flex_none().w(8).h(8).rounded(2).bg(inks.line[it.slot]))
          .child(label(it.name, t.muted))
          .when(Boolean(it.share), (el) => el.child(label(it.share)))))
        .when(m.more > 0, (el) => el.child(label(`+${m.more}`)))
        .when(Boolean(m.note), (el) => el.child(label(m.note))));
  }
  // The chart's colours from the theme: five for models in order of first use, grey for the
  // rest, and the accent for prompts; each area is its line's colour, see-through.
  chartInks(t) {
    const dark = (contrast(t.background, "#FFFFFF") ?? 0) > (contrast(t.background, "#000000") ?? 0);
    const line = [t.accent, t.ansi2 ?? t.done, t.ansi3 ?? t.working, t.ansi5 ?? t.blocked, t.ansi1 && t.ansi3 ? mix(t.ansi1, t.ansi3, 0.5) : t.muted, t.dim, t.accent];
    return { line, fill: line.map((x) => alpha(x, dark ? 0.5 : 0.32)), grid: alpha(t.foreground, dark ? 0.06 : 0.05), axis: alpha(t.foreground, dark ? 0.14 : 0.12), edge: alpha(t.accent, 0.7), fold: t.dim };
  }
  // The painted parts as [path, colour]: one path per area and per top line, the bars as one
  // path, and the fold marks; null where Herdr has no paths (chartBars draws then). The paths
  // are plain frozen data, kept with the chart; each frame paints them as new elements. kit:
  // gpui-kit's paths (a test gives its own); a failure here or in chartPainted is logged once
  // and the bars draw.
  chartPaints(c, h, kit = paintKit()) {
    const win = globalThis.window;
    if (!kit || typeof win?.paint_path !== "function") return null;
    const { m, inks } = c;
    const at = (pb, color) => [pb.build(), color];
    const poly = (pb, xy, close) => {
      pb.move_to(xy[0], xy[1]);
      for (let i = 2; i < xy.length; i += 2) pb.line_to(xy[i], xy[i + 1]);
      if (close) pb.close();
    };
    try {
      const out = [];
      for (const a of m.areas) {
        const f = kit.PathBuilder.fill();
        poly(f, a.fill, true);
        out.push(at(f, inks.fill[a.slot]));
      }
      // Herdr's stroked paths came with its filled ones; an older one without them keeps the areas.
      const stroke = typeof kit.PathBuilder.stroke === "function";
      for (const a of m.areas) {
        if (!stroke || !a.line.length) continue;
        const l = kit.PathBuilder.stroke(1.25);
        for (const seg of a.line) poly(l, seg, false);
        out.push(at(l, inks.line[a.slot]));
      }
      if (m.bars.length) {
        const f = kit.PathBuilder.fill();
        const top = kit.PathBuilder.fill();
        for (const r of m.bars) {
          poly(f, [r.x, h - r.h, r.x + r.w, h - r.h, r.x + r.w, h, r.x, h], true);
          poly(top, [r.x, h - r.h, r.x + r.w, h - r.h, r.x + r.w, h - r.h + 1.25, r.x, h - r.h + 1.25], true);
        }
        out.push(at(f, inks.fill[BURN.PROMPTS]), at(top, inks.line[BURN.PROMPTS]));
      }
      if (stroke && m.folds.length) {
        const l = kit.PathBuilder.stroke(1);
        for (const x of m.folds) { poly(l, [x - 2.5, h + 0.5, x - 0.5, h - 6], false); poly(l, [x + 0.5, h + 0.5, x + 2.5, h - 6], false); }
        out.push(at(l, inks.fold));
      }
      return out;
    } catch (e) {
      chartPaintFailed("the loading chart's paths", e);
      return null;
    }
  }
  // The chart c's paths as elements. When painting fails, the chart keeps no paths (c.paints
  // null), so this frame and the next draw the bars (chartBars) in their place.
  chartPainted(c, w, h) {
    const win = globalThis.window;
    if (!c.paints) return [];
    try {
      return c.paints.map(([path, color]) => div().absolute().top(0).left(0).w(w).h(h + 1).child(win.paint_path(path, color).w(w).h(h + 1)));
    } catch (e) {
      chartPaintFailed("painting the loading chart", e);
      c.paints = null;
      return [];
    }
  }
  // Without paths: each point's total as a bar of the first model's colour, or the prompts' bars.
  chartBars(m, inks, h) {
    if (m.bars.length) return m.bars.map((r) => div().absolute().left(r.x).top(h - r.h).w(r.w).h(r.h).bg(inks.fill[BURN.PROMPTS]));
    const a = m.areas.at(-1);
    if (!a) return [];
    const top = a.fill;
    const n = a.n;
    const out = [];
    for (let i = 0; i + 1 < n; i++) {
      const x = top[2 * i];
      const y = top[2 * i + 1];
      const wd = top[2 * i + 2] - x;
      if (wd > 0 && y < h) out.push(div().absolute().left(x).top(y).w(Math.max(1, wd)).h(h - y).bg(inks.fill[0]));
    }
    return out;
  }

  progress(t, s) {
    const pct = this.readPct(s);
    return div().absolute().top(0).left(0).right(0).h(3).bg(t.border)
      .child(pct != null ? div().h_full().w(`${pct}%`).bg(t.accent) : div().h_full().w("30%").bg(t.accent).loop("opacity", { from: 0.3, to: 1, period: 1100 }));
  }

  // A Pinned or Trajectory pane that read nothing: the session is too large for the window
  // with the panes already open (budget.js). Retry reads it if room was made.
  // Too large on its own (with no other pane open), closing a pane makes no room: a Chat shows
  // its newest turns.
  refusedView(t) {
    const s = this.current();
    const alone = Boolean(s?.file) && fileBytes(fileKey(s.on, s.file), this.paneWeight()) > BUDGET;
    return this.empty(t, "info", "This session is too large to show in full",
      alone
        ? "It is larger than the memory budget of the Threads panes in this window on its own, so this pane cannot read it. Open it in a Chat, which shows its newest turns."
        : "Read here too, it would take the Threads panes in this window past their memory budget. Close another Threads pane to make room, then Retry. A Chat shows its newest turns.",
      null, [this.retryButton(t), ...this.closeButtons(t)]);
  }

  // A pane on another machine's terminal whose session is not read: the machine needs Node.js
  // or jq, could not be reached, or would not take the mod's scripts (each with Retry, which
  // asks it again), or the session is found and not read yet.
  remoteEmpty(t, r) {
    const on = r.on ?? splitAddress(this.terminal).on ?? "That machine";
    const retry = () => [this.button(t, "th-retry", "Retry", (_e, cx) => { forgetMachine(r.on); this.lostAsked = true; if (r.unreachable && !this.current()) this.res = { kind: "resolving" }; this.resolve(cx); cx.notify(); }, "refresh")];
    if (r.missing?.includes("jq")) return this.empty(t, "cpu", `${on} needs Node.js or jq to read sessions`, "Install either one there, then Retry.", null, retry());
    if (r.unreachable) return this.empty(t, "cpu", `${on} can't be reached`, "Herdr could not run a command there. Check that it is connected, then Retry.", lostFoot(r), retry());
    if (r.unwritable) return this.empty(t, "cpu", `${on} would not take the reader's scripts`, "They go in ~/.cache/agent-threads on that machine. Check that the folder can be written, then Retry.", null, retry());
    return this.empty(t, "messages", "Remote sessions aren't read yet", `${this.terminal} runs on another machine. This version reads sessions on this computer only.`);
  }

  retryButton(t) {
    return this.button(t, "th-retry", "Retry", (_e, cx) => this.retryRead(cx), "refresh");
  }

  // Something else takes the list's place, so what its last layout said of its end is over: the
  // Jump to latest pill has nothing to jump in (pillShown).
  listGone() { this.bottomShown = true; }
  loading(t, label, pct) {
    this.listGone();
    const bar = (w) => div().h(10).w(w).rounded(4).bg(t.raised);
    return v_flex().flex_1().min_h(0).p(14).gap(14)
      .child(v_flex().gap(6)
        .child(div().text_size(12).text_color(t.dim).child(label + (pct != null ? ` ${pct}%` : "")))
        .child(div().h(3).w_full().rounded(2).bg(t.border).overflow_hidden()
          .child(pct != null ? div().h_full().w(`${pct}%`).bg(t.accent)
            : div().h_full().w("30%").bg(t.accent).loop("opacity", { from: 0.3, to: 1, period: 1100 }))))
      .children([0, 1, 2, 3].map((i) => v_flex().gap(7).loop("opacity", { from: 0.45, to: 0.9, period: 1400 })
        .child(bar("40%")).child(bar(i % 2 ? "82%" : "70%")).child(bar(i % 2 ? "55%" : "64%"))));
  }

  closeButtons(t, label = "Close pane") {
    const me = this.me();
    return me ? [this.button(t, "th-close-empty", label, () => run("pane.close", { pane: me.pane }), "x")] : [];
  }

  // icon: a Lucide icon's name, or an element (an agent's mark). wrap: the buttons wrap onto
  // more lines.
  empty(t, icon, title, body, foot, buttons = [], wrap = false) {
    this.listGone();
    return v_flex().flex_1().min_h(0).p(20).gap(10).items_center().justify_center()
      .child(typeof icon === "string"
        ? div().size(36).rounded(9).bg(t.raised).flex().items_center().justify_center().child(svg(ICON(icon)).size(18).text_color(t.muted))
        : icon)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .child(div().max_w(300).text_size(12.5).text_color(t.muted).text_center().child(body))
      .when(Boolean(foot), (el) => el.child(div().max_w(300).text_size(11.5).text_color(t.dim).text_center().child(foot)))
      .when(buttons.length > 0, (el) => el.child(h_flex().mt(4).gap(6).when(wrap, (row) => row.max_w(340).flex_wrap().justify_center()).children(buttons)));
  }

  notFound(t, r) {
    const steps = r.tried ?? [];
    return v_flex().flex_1().min_h(0).p(12).gap(10)
      .child(h_flex().gap(10).items_center()
        .child(div().flex_none().size(32).rounded(8).bg(t.raised).flex().items_center().justify_center()
          .child(svg(ICON("file-search")).size(16).text_color(t.muted)))
        .child(div().flex_1().min_w(0).text_size(14).font_semibold().child(`No session found for ${this.terminal}`)))
      .child(div().text_size(12).text_color(t.muted).child(r.claude
        ? "Claude runs in this pane, but no transcript could be matched."
        : `No ${AGENT_NAMES} process runs in ${this.terminal}, and no transcript was matched for its folder.`))
      .child(v_flex().rounded(8).bg(t.chrome).border_1().border_color(t.border).overflow_hidden()
        .child(div().px(10).pt(9).pb(7).text_size(10.5).font_semibold().text_color(t.dim).child("WHAT WE TRIED"))
        .children(steps.map((x) => h_flex().px(10).py(8).gap(8).items_start().border_t(1).border_color(t.border)
          .child(svg(ICON(x.ok ? "circle-check" : "circle-x")).size(13).mt(2).flex_none().text_color(x.ok ? t.done : t.dim))
          .child(v_flex().min_w(0).gap(1)
            .child(div().text_size(12).text_color(t.foreground).child(x.what))
            .child(div().text_size(11).font_family(this.mono()).text_color(t.dim).child(x.detail))))))
      .child(h_flex().gap(6).flex_wrap()
        .child(this.button(t, "th-retry", "Retry", (_e, cx) => { this.res = { kind: "resolving" }; this.resolve(cx); cx.notify(); }, "refresh"))
        .children(this.chooseButton(t, r.choices))
        .children(this.closeButtons(t)))
      .when(!r.harness, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Starting claude with --resume, or upgrading Claude Code, makes the match exact.")));
  }

  chooser(t) {
    const list = this.choices ?? [];
    return v_flex().flex_1().min_h(0).p(12).gap(8)
      .child(div().text_size(13.5).font_semibold().child(`Choose the session for ${this.terminal}`))
      .child(div().text_size(12).text_color(t.muted).child(["opencode", "pi", "cursor"].includes(this.res?.harness) ? `Newest first. ${this.agent().name} doesn't record which terminal runs a session. Threads stays on the one you pick.` : "Newest first. Transcripts another running claude writes are left out. Threads stays on the one you pick."))
      .children(list.map((c, i) => h_flex().id(`th-choice-${i}`).px(10).py(8).gap(9).items_center().rounded(7).cursor_pointer()
        .bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.readerMoved(); this.pick(c, cx); })
        .child(svg(ICON("messages")).size(14).flex_none().text_color(t.muted))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(c.label ? div().text_size(12.5).text_color(t.foreground).truncate().child(c.label) : div().text_size(12.5).font_family(this.mono()).text_color(t.foreground).child(idOf(c.path).slice(0, 8)))
          .child(div().text_size(11.5).text_color(t.dim).child(`modified ${when(c.mtime)}${c.size == null ? "" : ` · ${fmtBytes(c.size)}`}${i === 0 ? " · newest" : ""}`)))))
      .child(h_flex().gap(6).child(this.button(t, "th-choose-cancel", "Cancel", (_e, cx) => { this.choosing = false; cx.notify(); }, "x")));
  }

  // ---- list items (no handlers in here: clicks arrive through on_item_click) ----

  meta(turn) {
    const st = stats(turn);
    const parts = [];
    if (st.tokens) parts.push(fmtTokens(st.tokens));
    if (turn.durationMs) parts.push(fmtDuration(turn.durationMs));
    return parts.join(" · ");
  }

  // The meta line's parts as text, for the debug report.
  metaText(turn, live = false) {
    const out = [];
    if (turn.agent) out.push(`[${senderLabel(turn.sender, this.width)}]`);
    out.push(`#${this.no(turn)}`, live ? "now" : fmtTime(turn.ts));
    if (turn.followups > 0) out.push(`bell ${countLabel(turn.followups)}`);
    if (turn.tools > 0 && !this.narrow() && !live) out.push(`wrench ${turn.tools}`);
    const m = this.meta(turn);
    if (m) out.push(m);
    return out.join(" ");
  }

  // An error is all this row has: no reply, and none on a later row.
  failed(turn) { return turn.errors.length > 0 && !turn.answeredIn && !this.replyText(turn); }

  statusIcon(t, turn) {
    if (turn.interrupted) return svg(ICON("ban")).size(12).flex_none().text_color(t.blocked);
    if (this.failed(turn)) return svg(ICON("alert")).size(12).flex_none().text_color(t.blocked);
    return svg(ICON("circle-check")).size(12).flex_none().text_color(t.done);
  }

  // One line of text with the filter's matches marked; the start is cut so the first match
  // shows. The last piece truncates. under: the opaque colour the line is drawn on (hlFill).
  hlLine(t, under, text, color) {
    const q = this.filterText();
    if (!q || !text.toLowerCase().includes(q.toLowerCase()))
      return div().flex_1().min_w(0).truncate().text_color(color).child(text);
    const parts = spans(around(text, q), q);
    const nb = (s) => s.replace(/^ | $/g, "\u00a0");
    return h_flex().flex_1().min_w(0).overflow_hidden().children(parts.map((p, i) => p.hit
      ? div().flex_none().rounded(3).bg(this.hlFill(t, under)).text_color(t.foreground).child(p.t)
      : (i === parts.length - 1 ? div().flex_1().min_w(0).truncate() : div().flex_none()).text_color(color).child(nb(p.t))));
  }

  // Lines already clipped to fit (rowLines), each one line high, with filter matches marked.
  // A line that turns out wider than its estimate truncates instead of wrapping, so the
  // row keeps the height the list was given.
  // A closed turn's message or reply start, as one selectable text view, so a drag selects in
  // it as in an open reply; only a click that does not move opens the turn (click). The
  // lines are the shape's, already cut to fit, joined by the spaces their wrap took out
  // (htmlChunks: Herdr draws no break at "<br>" and wraps the text itself), and clipped to
  // their rows. TextView draws in the theme's text colour whatever its parent or the HTML sets
  // (checked on the rig: neither <font color> nor a style attribute reaches it), so lines in
  // any other colour (a quote, an agent's message, a coloured bubble, a stop's reason) stay
  // plain lines, as do lines while a search marks its hits, or where Herdr cannot select.
  // TextView sets its text half a px lower than a centred line (rig, 2x), hence mt(-0.5).
  selLines(t, under, id, lines, color, size, lh, hard = null) {
    const ink = String(theme().foreground ?? "").toLowerCase();
    if (this.liteDraw || !this.replySelectable() || this.filterText() || String(color ?? "").toLowerCase() !== ink) return this.lines(t, under, lines, color, size, lh);
    // Escaped once per line list (the shape's, kept on the turn), and split as a long reply is,
    // since one TextView holds at most MD_MAX bytes. A drag selects within one of them.
    const memo = (this.htmlMemo ??= new WeakMap());
    let chunks = memo.get(lines);
    if (!chunks) { chunks = htmlChunks(lines, undefined, hard); memo.set(lines, chunks); }
    const block = (c, i) => div().w_full().h(c.n * lh).overflow_hidden()
      .child(TextView.html(chunks.length > 1 ? `${id}-${i}` : id, c.html).selectable(true).w_full().mt(-0.5));
    return v_flex().flex_1().min_w(0).text_size(size).line_height(`${lh}px`).text_color(color).children(chunks.map(block));
  }
  lines(t, under, lines, color, size, lh) {
    const q = this.filterText();
    return v_flex().flex_1().min_w(0).text_size(size).children(lines.map((l) => {
      const row = h_flex().h(lh).min_w(0).items_center().overflow_hidden();
      if (!q || !l.toLowerCase().includes(q.toLowerCase())) return row.child(div().flex_1().min_w(0).truncate().text_color(color).child(l));
      const parts = spans(l, q);
      return row.children(parts.map((p, i) => p.hit
        ? div().flex_none().rounded(3).bg(this.hlFill(t, under)).text_color(t.foreground).child(p.t)
        : (i === parts.length - 1 ? div().flex_1().min_w(0).truncate() : div().flex_none()).text_color(color).child(p.t.replace(/^ | $/g, "\u00a0"))));
    }));
  }

  // The sender label colour for this theme: ansi5, or ansi5 mixed toward the foreground
  // where ansi5 is under 4.5:1 on the background.
  agentColor(t) {
    const k = `${t.ansi5}|${t.foreground}|${t.background}`;
    if (this.agentColorKey !== k) { this.agentColorKey = k; this.agentColorMemo = labelColor(t.ansi5, t.foreground, t.background); }
    return this.agentColorMemo;
  }

  // A command's name, quiet: mono 12.5 px regular in muted (foreground where muted reads
  // under 4.5:1 on the row's background, selected or not: ui.js commandColor), no fill and
  // no hue; the leading "/" and the mono face mark it. A bare command (no arguments) draws
  // its name in foreground. Long names are cut in the middle. A filter hit keeps its tint.
  chip(t, under, label, maxW, bare = false, selected = false) {
    const q = this.filterText().toLowerCase();
    const hit = Boolean(q) && label.toLowerCase().includes(q);
    return div().flex_none().h(18).max_w(maxW).flex().items_center().rounded(4)
      .when(hit, (el) => el.px(3).bg(this.hlFill(t, under)))
      .text_size(12.5).font_family(this.mono()).text_color(hit || bare ? t.foreground : this.cmdColor(t, selected))
      .child(div().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_middle().child(label));
  }
  cmdColor(t, selected = false) {
    const k = `${t.muted}|${t.foreground}|${t.background}|${t.selected}`;
    if (this.cmdColorKey !== k) { this.cmdColorKey = k; this.cmdColorMemo = [commandColor(t), commandColor(t, true)]; }
    return this.cmdColorMemo[selected ? 1 : 0];
  }

  // A quote line's bar: 2 px, foreground at 28% (dim on agent rows).
  quoteBar(t, agent, h = this.rt().line - 4) {
    return div().flex_none().w(2).h(h).rounded(1).bg(agent ? t.dim : alpha(t.foreground, 0.28));
  }

  // A search match's fill: the working colour at 32%, and stronger in the selected turn's rows
  // (item sets hlCur), so the match the reader is on stands out among the others: up to 60%,
  // as far as the text on it still reads at 4.5:1 (ui.js matchFill; a bubble's theme has its
  // own text). under is the opaque colour the match is drawn on, which every caller passes:
  // the background, the selected fill over it, or a bubble's fill over it (bubbleLook under).
  // It is a fill only, so no height changes and nothing is reshaped.
  hlFill(t, under) {
    if (under == null) throw new Error("hlFill: no backdrop");
    const k = `${t.working}|${t.foreground}|${under}|${this.hlCur ? 1 : 0}`;
    this.fillMemo ??= new Map();
    let f = this.fillMemo.get(k);
    if (f == null) {
      f = matchFill(t.working, t.foreground, under, Boolean(this.hlCur));
      if (this.fillMemo.size > 16) this.fillMemo.clear();
      this.fillMemo.set(k, f);
    }
    return f;
  }

  // Wrapped text with the filter's matches marked, word by word. rows: each line's spans
  // worked out already (an open message's, ui.js breakSpans), or null to find them here.
  // A word is one element that does not wrap inside, so a long hyphenated token is cut into
  // words after each HYPHEN_BREAK too, where the row can wrap.
  hlBlock(t, under, text, color, rows = null) {
    const q = this.filterText();
    if (!rows && (!q || !text.toLowerCase().includes(q.toLowerCase()))) return div().text_color(color).child(text);
    return v_flex().children((rows ?? text.split("\n").map((line) => spans(line, q))).map((row) => h_flex().flex_wrap().min_h(LINE).children(
      row.flatMap((p) => p.hit
        ? [div().rounded(3).bg(this.hlFill(t, under)).text_color(t.foreground).child(p.t)]
        : p.t.split(WORD_END).filter(Boolean).map((w) => div().text_color(color).child(w.replace(/\s$/, " ")))))));
  }

  // ---- heights ----
  // A virtual list places rows by the heights it is given, so each item states its own.
  // Text height is estimated from the pane width (on_size_change) and average glyph
  // widths; prose that runs past its estimate scrolls inside its box. The figures come
  // from the drawn panels in the earlier screenshots: 13 px text is about 18 px a line and
  // 5.4 to 5.8 px a character; the estimates allow a little more for word wrapping.

  wrapped(text, width, charW) { return wrappedLines(text, Math.floor(width / charW)); }
  // An open turn's text width: 16 px in from each side, where a closed exchange's text is.
  inner() { return Math.max(120, replyWidth(this.width)); }
  // Reading text (ui.js readType): its size and line, an estimated character's width at that
  // size, and the width of a reading line: the card's text width, at most about 70
  // characters.
  rt() { return readType(this.prefs.textSize); }
  charW(at13) { return at13 * (this.rt().size / 13); }
  prose() { return Math.max(120, readWidth(this.width, this.prefs.textSize, this.chars())); }
  // A table may run wider than the reading line, as wide as its columns want (ui.js
  // tableNeed), centred on the line, up to the pane less the column's gutter on each side:
  // the px it takes past the reading line. For a table item (r.table), or a closed turn's
  // reply that holds tables (its widest); 0 otherwise, or when the pane has no room.
  tableExtra(r) {
    const md = r?.table ? (r.src ?? r.md) : r?.kind === "cmd" ? r.md : r?.kind === "turn" ? r.shape?.md : null;
    if (!md?.includes("|")) return 0;
    const memo = (this.tableMemo ??= new Map());
    let need = memo.get(md);
    if (need == null) {
      need = 0;
      for (const p of r.table ? [{ text: md, table: true }] : splitTables(md)) if (p.table) need = Math.max(need, tableNeed(p.text, this.charW(MD_CHAR)));
      memo.set(md, need);
      if (memo.size > 200) memo.delete(memo.keys().next().value);
    }
    // The reply's line starts at the column's left plus its gutter; each side may grow out to
    // the pane's edge less the same gutter, and less the rail's lane on both sides (it is on
    // one, and the table stays centred on the line).
    const lane = this.railShown() ? RAIL.LANE : 0;
    const left = this.colLeft() - lane;
    const right = this.pw() - this.colLeft() - 2 * ROW.PAD_X - this.prose() - lane;
    const half = Math.floor(Math.max(0, Math.min(left, right, (need - this.prose()) / 2)));
    return 2 * half;
  }
  // A table drawn extra px wider than the reading line, half of it on each side.
  tableBlock(el, extra) { return extra > 0 ? div().flex_none().w(this.prose() + extra).ml(-extra / 2).child(el) : el; }
  // A table's height before it is measured: Herdr gives its columns equal widths and wraps
  // each cell, so each row is as tall as its longest cell's lines, plus the cell padding.
  tableHeight(r) {
    const rows = tableCells(r.src ?? r.md);
    const cols = Math.max(1, ...rows.map((x) => x.length));
    const { line } = this.rt();
    const per = Math.max(1, Math.floor(((this.prose() + this.tableExtra(r)) / cols - 16) / this.charW(MD_CHAR)));
    return rows.reduce((h, x) => h + 16 + line * Math.max(1, ...x.map((c) => Math.ceil(c.length / per))), 0);
  }
  perLine() { return Math.max(8, Math.floor(rowTextWidth(this.width, false, this.prefs.textSize, this.chars()) / this.charW(YOU_CHAR))); }
  // A reading block: the reading size and line, at most a reading line wide.
  readBlock(el) { const { size, line } = this.rt(); return this.readFont(el.w_full().max_w(this.prose()).text_size(size).line_height(`${line}px`)).opacity(READ_INK); }
  // The face for messages and replies (SYSTEM_FACE), or null where the text keeps Herdr's
  // interface font: off macOS, and when the person set an interface font of their own, which
  // is followed. Read once per draw.
  readFace() {
    const r = this.renders ?? 0;
    if (this.faceMemo?.r === r) return this.faceMemo.v;
    const s = settings() ?? {};
    const ui = s.ui_font ?? s.ui_font_family;
    const v = this.platform() === "macos" && (!ui || ui === "Geist") ? SYSTEM_FACE : null;
    this.faceMemo = { r, v };
    return v;
  }
  readFont(el) { const f = this.readFace(); return f ? el.font_family(f) : el; }
  platform() { return herdrNs.window?.()?.platform ?? null; }
  // Whether Herdr's keys.json has the keys that reach the mod from anywhere (ui.js modKeys), read
  // when the key sheet or the settings card opens: keys() reads the file each time. On a Herdr
  // with no keys() the mod cannot tell, and says how to do the same from the command palette.
  readModKeys() {
    let list = null;
    try { const all = herdrNs.keys?.(); if (Array.isArray(all)) list = all; } catch { /* cannot tell */ }
    const os = this.platform();
    this.modKeys = modKeys(list, { mac: os !== "linux" && os !== "windows" });
    return this.modKeys;
  }
  // Markdown for TextView: dollar signs escaped (escapeDollars), and split into blocks short
  // enough for Herdr to draw (mdChunks). Kept for the MD_MEMO texts used last, as they are
  // redrawn often: the probe walks every turn, and a memo cleared when full made a long reply
  // on screen split again about once a second.
  mdParts(md) {
    const memo = (this.mdMemo ??= new Map());
    let parts = memo.get(md);
    if (parts) { memo.delete(md); memo.set(md, parts); return parts; }
    parts = mdChunks(escapeDollars(md));
    memo.set(md, parts);
    if (memo.size > MD_MEMO) memo.delete(memo.keys().next().value);
    return parts;
  }
  // One TextView, or several stacked a paragraph apart when the Markdown is too long for one.
  mdView(id, md, selectable) {
    if (this.liteDraw) return div().w_full().text_color(theme().foreground).child(String(md ?? ""));
    const parts = this.mdParts(md);
    if (parts.length === 1) return TextView.markdown(id, parts[0]).selectable(selectable).w_full();
    return v_flex().w_full().gap(this.paraGap()).children(parts.map((p, i) => TextView.markdown(`${id}-${i}`, p).selectable(selectable).w_full()));
  }
  // The space between paragraphs, for estimates: TextView's own, about 12 px at 13 px.
  paraGap() { return Math.round((12 * this.rt().size) / 13); }

  // A collapsed row's reply block, as a probe part of its own: "cmd:<turn key>".
  cmdRow(r) { return { kind: "cmd", key: `cmd:${r.key}`, turn: r.turn, md: r.shape.md, est: r.shape.mdEst }; }
  // The running turn's message, drawn on its card (workingItem) as an open turn's YOU part
  // draws it: whole, as Markdown, every paragraph and quote. It is measured by the probe like
  // that part, under its own key, while the turn runs, selected or not, so selecting the
  // turn (which rebuilds nothing) finds it measured.
  workYou(r) { return { ...r, kind: "you", key: `wyou:${r.key}`, full: true, less: false, all: this.full.has(`ya:${r.key}`) }; }

  // First-frame estimate of Markdown at the reading width: reading lines, a paragraph gap
  // between blocks, and one spare line so it does not run short. The probe's measure
  // replaces it. Kept per text until the width or the type changes: every rebuild of the
  // rows asks again for each text in the list, and a turn's open work can hold hundreds of
  // them. Worked out afresh on each rebuild, they ran past Herdr's time for a draw ("This
  // view could not be re-rendered", interrupted). New texts share the reshaping time
  // (SHAPE_MS): past it a text gets a rough height from its length, and the next frame
  // works it out (render).
  mdHeight(md) {
    const w = this.prose();
    const { line } = this.rt();
    const cw = this.charW(MD_CHAR);
    const gap = this.paraGap();
    const geo = `${w}|${line}|${cw}|${gap}`;
    if (this.mdHeights?.geo !== geo || this.mdHeights.map.size > 4000) this.mdHeights = { geo, map: new Map() };
    const known = this.mdHeights.map.get(md);
    if (known != null) return known;
    if ((this.shapeSpent ?? 0) > this.shapeMax()) {
      this.shapeLeft = (this.shapeLeft ?? 0) + 1;
      this.otherLeft = (this.otherLeft ?? 0) + 1;
      return (Math.ceil((md.length * cw) / Math.max(w, 1)) + 1) * line;
    }
    const t0 = now();
    let h = 0;
    const blocks = md.split(/\n{2,}/);
    for (const b of blocks) h += this.wrapped(b.replace(/[*_`#>]/g, ""), w, cw) * line;
    h += (blocks.length - 1) * gap + line;
    this.mdHeights.map.set(md, h);
    this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
    return h;
  }

  chipRows(texts) {
    const w = this.inner();
    let rows = 1;
    let x = 0;
    for (const s of texts) {
      const cw = s.length * 7 + 14 + 16;
      if (x && x + 5 + cw > w) { rows++; x = cw; } else x += (x ? 5 : 0) + cw;
    }
    return rows;
  }

  // Codex, OpenCode, Pi and Cursor can leave a turn with no usage on record (one stopped early), and "0 tokens"
  // would claim a count nobody made. Claude Code's cards keep the chip they always had.
  showTokens(st) { return st.tokens > 0 || this.agent().key === "claude"; }

  // The Turn card's rows (i): [label, value, what it means, counts under the value or null],
  // "context compacted" first when it happened. Elapsed time stays on "Worked for".
  detailRows(turn) {
    // Kept per turn, since every settled line on screen carries a card; the key notices a turn
    // that changed in place (a reply still arriving).
    const who = this.agent().short;
    const k = `${who}|${turn.tools}|${turn.model}|${turn.effort}|${turn.compactions}|${Object.keys(turn.usage ?? {}).length}`;
    const m = (this.detailMemo ??= new WeakMap());
    const hit = m.get(turn);
    if (hit && hit.k === k) return hit.rows;
    const rows = this.detailRowsOf(turn, who);
    m.set(turn, { k, rows });
    return rows;
  }
  detailRowsOf(turn, who) {
    const st = stats(turn);
    const model = [shortModel(turn.model), turn.effort].filter(Boolean).join(" · ");
    return [
      turn.compactions ? ["Context", "Compacted", `The conversation got long, so ${who} summarised the earlier part to free room. Some earlier detail is condensed.`, null] : null,
      model ? ["Model", model, "The model that answered, and the effort level it was set to.", null] : null,
      this.showTokens(st) ? ["Tokens", fmtTokens(st.tokens), `Text ${who} newly read and wrote this turn. Re-reading its cache is not counted${st.cachePct != null ? ", so it can be far smaller than the cache read count" : ""}.`, null] : null,
      ["Tool calls", fmtCount(turn.tools), `Commands, file reads and edits ${who} ran for this turn.`, null],
      st.cachePct != null ? ["Cache hit", fmtPct(st.cachePct), `Share of the prompt ${who} read back from its cache instead of processing it again. High is normal on a long session, and cheaper. Under it: tokens read from the cache, written to it, and new input.`, cacheLine(st).replace(/^cache /, "")] : null,
    ].filter(Boolean);
  }

  // The prompt text of the YOU block: a command's arguments (its name is on its own line),
  // or the prompt.
  youSource(turn) {
    const c = commandParts(turn);
    return c ? c.args : turn.prompt;
  }

  // The YOU block's text: the whole prompt with Show all, else each quote run cut to 2
  // lines and the comment to PROMPT_LINES wrapped lines (ui.js clipYou).
  youClip(turn, full = false) {
    const src = this.youSource(turn);
    return full ? { text: src.replace(/\s+$/, ""), more: 0 } : clipYou(src, { quoteLines: 2, commentLines: PROMPT_LINES, per: this.perLine(), maxChars: PROMPT_CHARS });
  }
  youText(r) { return this.youClip(r.turn, r.full); }

  // "USER", "USER · COMMAND", "FROM T7 REVIEW", or for a message a sender rule matched
  // "FROM BUILD-BOT · MATCHED BY RULE". youParts gives the name and the words apart.
  youParts(turn) {
    if (!turn.agent) return { name: turn.cmd ? "USER · COMMAND" : "USER", words: null };
    if (!turn.sender?.name) return { name: kindWords(turn.sender).toUpperCase(), words: null };
    return { name: `FROM ${turn.sender.name.toUpperCase()}`, words: senderOrigin(turn.sender) === "rule" ? "MATCHED BY RULE" : null };
  }
  youLabel(turn) {
    const p = this.youParts(turn);
    return p.words ? `${p.name} · ${p.words}` : p.name;
  }

  // The YOU block as TextView Markdown (ui.js promptMd: quotes as blockquotes, code kept,
  // everything else escaped, link rules applied), or, when the filter matches the prompt,
  // its runs for the highlighting path. Kept on the turn until an input changes.
  youMd(r) {
    const src = this.youSource(r.turn);
    const q = this.filterText();
    const hl = Boolean(q) && src.toLowerCase().includes(q.toLowerCase());
    // TextView draws Markdown in the theme's text colour, whatever its parent sets, which
    // does not read on a coloured bubble. There the message is plain text in the bubble's
    // ink, quotes behind their bar, as for a filter match.
    const plain = hl || (r.turn.agent ? this.prefs.agentBubbleColor : this.prefs.bubbleColor) !== "plain";
    // An agent's bubble is at least as wide as the line inside it ("FROM BUILD-BOT ·
    // MATCHED BY RULE", 11.5 px capitals, about 7.5 px each, after an 11 px icon and a 5 px
    // gap), up to the bubble's limit.
    const head = r.turn.agent ? Math.ceil(this.youLabel(r.turn).length * 7.5) + 16 + 2 * ROW.BUBBLE_PX : 0;
    const sig = `${r.full ? 1 : 0}${r.all ? 1 : 0}|${this.perLine()}|${Math.round(this.width)}|${this.prefs.textSize}|${this.chars()}|${this.linksVer}|${this.repoSig()}|${src.length}|${hl ? q : ""}|${plain ? 1 : 0}|${head}`;
    const kept = this.yous.get(r.turn);
    if (kept?.sig === sig) return kept.v;
    const c = this.youText(r);
    // Show all reads up to 200,000 characters of the prompt, and says what it leaves out.
    const max = r.full ? FULL_PROMPT_CHARS / 8 : 4000;
    const bmax = bubbleMax(this.width, this.prefs.textSize, this.chars());
    const yc = this.charW(YOU_CHAR);
    // A hyphenated token longer than about 3/4 of the widest bubble's line gets HYPHEN_BREAK
    // after its "-"s in the drawn text (ui.js hyphenBreaks); the margin is for a line of
    // wider letters than the estimate's average. y.text stays the message itself. Only these
    // plain lines get breaks, never the Markdown below: a plain bubble's Markdown can be
    // selected and Herdr copies it as drawn. A pasted block gets none: it is drawn as code,
    // and code keeps what was typed.
    const brk = Math.max(8, Math.floor(((bmax - 2 * ROW.BUBBLE_PX) / yc) * 0.75));
    const parts = plain ? promptParts(c.text, max).map((p) => {
      const t = p.lines.join("\n");
      if (p.paste) return { ...p, draw: t, rows: null };
      return { ...p, draw: hyphenBreaks(t, brk), rows: hl && t.toLowerCase().includes(q.toLowerCase()) ? p.lines.map((l) => breakSpans(l, q, brk)) : null };
    }) : null;
    const m = plain ? { md: "", quotes: parts.filter((x) => x.quote).length, code: 0, links: 0, cut: Math.max(0, c.text.length - max * 8) }
      : promptMd(c.text, { links: this.links, ...this.linkCtx(), max });
    const extra = 6 * m.quotes + 16 * m.code;
    // The bubble: as wide as the widest line, at most bubbleMax.
    const widest = c.text.split("\n").slice(0, 400).reduce((w, l) => Math.max(w, l.length), 0);
    const bw = Math.min(bmax, Math.max(r.turn.agent ? 160 : 120, head, Math.ceil(widest * yc) + 2 * ROW.BUBBLE_PX + 8, m.quotes || m.code ? bmax : 0));
    const per = Math.max(8, Math.floor((bw - 2 * ROW.BUBBLE_PX) / yc));
    const n = wrappedLines(c.text, per);
    // One spare line, so the first frame's estimate does not run short.
    const raw = c.text ? (n + 1) * this.rt().line + extra : 0;
    // Taller than YOU_MAX (long): its first YOU_MAX px, cut, with Show all under it (capped),
    // until Show all (r.all) draws it whole at its measured height, with Show less.
    const long = raw >= YOU_MAX;
    const capped = long && !r.all;
    // A coloured bubble draws the prompt as plain text, so the links its rules make go on a
    // line of their own under the bubble (youLinks), each once (issue 116).
    const lk = plain && this.links.length ? promptLinks(c.text, this.links, this.linkCtx()) : [];
    const linkMd = lk.length ? lk.map((p) => `[${escapeMd(p.t)}](${p.url})`).join(" \u00b7 ") : null;
    // Its rows at the width inside the bubble's padding (the line has the same padding).
    const linkH = linkMd ? YOU_LINK_GAP + YOU_LINK_LINE * linkLineRows(lk.map((p) => p.t), bw - 2 * ROW.BUBBLE_PX) : 0;
    const v = { ...m, text: c.text, more: c.more, hl, plain, parts, extra, bw, bodyH: capped ? YOU_MAX : raw, capped, long, linkMd, linkH };
    this.yous.set(r.turn, { sig, v });
    return v;
  }

  youHeight(r) {
    const y = this.youMd(r);
    const clipped = !r.full && y.more > 0;
    const canLess = (r.less && this.youClip(r.turn).more > 0) || (y.long && !clipped);
    const chip = r.turn.cmd ? this.rt().line + 4 : 0;
    const label = r.turn.agent ? 16 + 4 : 0;
    // 8 padding, the sender (an agent's), the text, Show all or Show less, 8 padding.
    // Then the line of links under a coloured bubble, if its rules made any.
    return 8 + label + chip + (y.text ? y.bodyH : 0) + (clipped || canLess ? 22 : 0) + 8 + y.linkH;
  }

  // The caption under an open turn's line: what the reply does not show, [icon, text]. The
  // agent's name in a session where more than one agent replied leads the line itself.
  captionParts(turn) {
    const out = [];
    if (turn.followups > 0) out.push(["bell", plural(turn.followups, "background update")]);
    const by = this.borrowedFrom(turn);
    if (by) out.push(["bot", `shared with agent message #${this.no(by)}${by.sender?.name ? ` from ${by.sender.name}` : ""}`]);
    return out;
  }

  // Lines the caption takes when it wraps: the label, then each part (icon + text).
  captionRows(turn) {
    const w = this.inner();
    const parts = this.captionParts(turn);
    if (!parts.length) return 0;
    let rows = 1;
    let x = 0;
    for (const [, text] of parts) {
      const cw = (x ? 10 : 0) + 12 + 4 + [...text].length * 6.3;
      if (x && x + 6 + cw > w) { rows++; x = cw; } else x += (x ? 6 : 0) + cw;
    }
    return rows;
  }

  // What a closed row gives to the wtop item over it when split (closedRows): its top
  // padding, its meta line and its tiles. Their gap stays, as the top of the row.
  splitCut(r) {
    if (!r.split) return 0;
    return ROW.PAD_T + (r.turn.agent ? ROW.META + ROW.GAP : 0) + thumbSize(this.width, this.prefs.textSize, this.chars());
  }

  // A part's list height: what the probe measured for it, else the estimate. A collapsed
  // row with a Markdown reply adds its block's measure to the rest of the row.
  height(r) {
    if (r.kind === "turn" && r.shape?.md != null) {
      const m = this.measured(this.cmdFor(r));
      return (m != null ? r.shape.mdBase + m : r.shape.height) - this.splitCut(r) - this.foldCut(r);
    }
    if (PROBED.has(r.kind)) {
      const m = this.measured(r);
      if (m != null) return r.kind === "latest" && !r.md ? 6 + this.latestBox(r) + (this.latestCut(r) ? 22 : 0) : m;
    }
    return this.estimate(r);
  }

  estimate(r) {
    const w = this.inner();
    switch (r.kind) {
      case "spacer": return r.h;
      case "gap": return r.h;
      case "tail": return r.h;
      case "turn": return r.shape.height - this.splitCut(r) - this.foldCut(r);
      case "afold": return r.open ? ROW.META : ROW.PAD_T + ROW.META;
      case "wrow": return r.shape.height - (r.split ? ROW.PAD_T + (r.turn.agent ? ROW.META + ROW.GAP : 0) - ROW.GAP : 0) - this.noticeCut(r);
      case "wtop": return ROW.PAD_T + (r.turn.agent ? ROW.META + ROW.GAP : 0) + thumbSize(this.width, this.prefs.textSize, this.chars());
      case "wake": return WAKE_H;
      case "line": return outlineHeight(this.prefs.textSize);
      case "cmd": return r.est;
      case "imgs": return 8 + thumbSize(this.width, this.prefs.textSize, this.chars());
      case "divider": return 36;
      case "day": return 46;
      case "pday": return PDAY_H;
      case "hidden": return 28;
      // 16 px of padding and an 18 px line per wrapped line of its 12 px text, the text 32 px
      // narrower than the list (px 16 a side); NOTE_CH a character, wide enough that a line is
      // never counted short (the Pinned pane's empty note wraps to three lines at 300 px).
      case "note": return 16 + 18 * this.wrapped(r.text ?? "", Math.max(40, w - 32), NOTE_CH);
      case "more": return 36;
      case "resume": return 30;
      case "working": {
        // The message is the open turn's YOU part (workYou): its measure, or its estimate.
        const g = this.workingGeom(r.turn, r.shape);
        // A task notification's turn: its quiet line in place of the message and its strip.
        if (noticeTurn(r.turn)) return ROW.PAD_T + ROW.META + ROW.GAP + ROW.LINE + ROW.GAP + g.note * NOTE_LINE + ROW.PAD_B;
        const y = this.workYou(r);
        return (r.split ? ROW.GAP : ROW.PAD_T) + (this.measured(y) ?? this.youHeight(y))
          + ROW.GAP + ROW.META + ROW.GAP + ROW.LINE + ROW.GAP + g.note * NOTE_LINE + ROW.PAD_B;
      }
      case "head": return ROW.PAD_T;
      case "ustrip": return ROW.GAP + ROW.META;
      case "you": return this.youHeight(r);
      case "rhead": return ROW.GAP + ROW.LINE + (this.captionRows(r.turn) ? 6 + this.captionRows(r.turn) * 18 : 0);
      case "lhead": return 14 + TV_LINE;
      case "latest": return 6 + (r.md ? this.mdHeight(r.md) + (r.left > 0 ? LATEST_NOTE : 0) + (r.whole ? 0 : 22) : this.latestBox(r) + (this.latestCut(r) ? 22 : 0));
      case "noreply": return 6 + TV_LINE * (this.wrapped(this.noReplyText(r.turn), w, MD_CHAR) + 1);
      case "md": return (r.gap ?? 6) + (r.table ? this.tableHeight(r) : this.mdHeight(r.src ?? r.md));
      case "seltext": return 6 + 22 + r.boxH;
      case "codehead": return 8 + 28;
      case "code": return this.codeBoxH(r);
      case "codeall": return SHOW_ALL_H;
      case "mview": return SHOW_ALL_H;
      case "fold": return 8 + (r.bare ? 0 : 26) + (r.left ? 18 : 0);
      case "itext": return 6 + this.mdHeight(r.src);
      case "grp": return STEP_GAP + GROUP_H;
      case "call": return (r.one ? STEP_GAP + GROUP_H : CALL_H) + (r.more ? 0 : (this.callShape(r).rows - 1) * CALL_LINE);
      case "cout": return outHeight(r.box, r.shown);
      case "oall": return SHOW_ALL_H;
      case "wspin": return STEP_GAP + GROUP_H;
      case "copy": return ROW.GAP + ROW.ACTS + ROW.PAD_B;
    }
    return 30;
  }

  // ---- measured heights (V3b) ----
  // gpui gives no text measure, but on_size_change reports an element's laid-out height.
  // So each open-card text part is drawn a second time in a hidden probe outside the list
  // (probe()), at the card's text width and with no fixed height; its height, divided by
  // zoom, becomes the part's list size. A measure is kept under the part's key with a
  // signature of everything that changes its layout.

  // What every part's signature starts with, read from Herdr's settings once per draw. Every
  // row's height and every probe part asks for it; read once per part, it took a third of
  // Herdr's time for a draw in a session of 2,000 turns ("This view could not be
  // re-rendered", interrupted).
  sigBase() {
    const r = this.renders ?? 0, w = Math.round(this.width), P = this.prefs;
    const m = this.sigMemo;
    if (m && m.r === r && m.w === w && m.ts === P.textSize && m.pw === this.chars()) return m.v;
    const v = `${w}|${this.zoom()}|${settings()?.ui_font ?? ""}|${P.textSize}|${this.chars()}`;
    this.sigMemo = { r, w, ts: P.textSize, pw: this.chars(), v };
    return v;
  }
  partSig(r, base = this.sigBase()) {
    const head = `${base}|${r.kind}`;
    switch (r.kind) {
      case "you": { const y = this.youMd(r); return `${head}|${y.text.length}|${y.more}|${r.full ? 1 : 0}|${y.hl ? this.filterText() : ""}|${y.plain ? 1 : 0}|${y.capped ? 1 : 0}|${this.linksVer}|${this.repoSig()}|${y.linkMd ?? ""}`; }
      case "rhead": return `${head}|${this.captionParts(r.turn).map((x) => x[1]).join("|")}`;
      case "itext": return `${head}|${r.md.length}|${this.linksVer}`;
      // By its text too, hashed once a row: a running answer can be another text of the same
      // length, laid out another way ("xxxx", "x\n\nx").
      case "md": return `${head}|${r.md.length}|${r.mdHash ??= hash(r.md)}|${r.gap ?? 6}|${this.linksVer}|${this.repoSig()}|${this.mdBroken?.has(r.key) ? "plain" : "md"}${r.table ? `|t${this.tableExtra(r)}` : ""}`;
      case "cmd": return `${head}|${r.md.length}|${r.md.slice(-24)}|t${this.tableExtra(r)}`;
      case "lhead": return `${head}|${r.turn.followups}`;
      // The Markdown form draws a Show less row only after Show all (not when whole) and a note
      // past the cap (left), so both are part of its layout.
      case "latest": return `${head}|${r.md ? `all${r.md.length}|${r.whole ? "w" : "s"}|${r.left ?? 0}` : r.text.length}`;
      case "noreply": return `${head}|${this.noReplyText(r.turn)}`;
      default: return head;
    }
  }

  // The measured height of a part for its current layout, or null.
  measured(r) {
    const h = this.measOf(r.key, this.partSig(r));
    return h > 0 ? h : null;
  }
  // A part's measure for a layout (sig): the last one taken, or one of the WIDTHS_KEPT - 1
  // before it (old), so a width seen before needs no probe. The part's text changing makes
  // a new sig, and its old measures go out as new ones come in.
  measOf(key, sig) {
    const m = this.meas?.get(key);
    if (!m) return null;
    if (m.sig === sig) return m.h;
    const o = m.old?.find((x) => x.sig === sig);
    return o ? o.h : null;
  }
  measPut(key, sig, h) {
    const was = this.meas.get(key);
    const all = was ? [{ sig: was.sig, h: was.h }, ...(was.old ?? [])].filter((x) => x.sig !== sig) : [];
    const old = all.slice(0, WIDTHS_KEPT - 1);
    this.meas.set(key, old.length ? { sig, h, old } : { sig, h });
    // A layout that lost a measure: rows the probe found measured there are looked at again
    // (probeDue's stamp).
    for (const x of all.slice(WIDTHS_KEPT - 1)) {
      const d = (this.measDrops ??= new Map());
      if (d.size >= 64) { d.clear(); this.dropEpoch = (this.dropEpoch ?? 0) + 1; }
      const b = x.sig.split("|", 5).join("|");
      d.set(b, (d.get(b) ?? 0) + 1);
    }
  }

  // A probe entry reported its size: keep it, and update only that part's list size.
  probed(key, sig, size, cx) {
    const h = Math.ceil(size.height / this.zoom() - 1e-6);
    if (!(h > 0)) return;
    this.meas ??= new Map();
    // A reply block with text that measured no taller than its gap: Herdr drew nothing, so it
    // is drawn again as plain text (partContent), and measured again.
    const part = key.startsWith("md:") ? this.baseRows?.[this.baseIndex?.get(key)] : null;
    if (part?.kind === "md" && part.key === key && !this.mdBroken?.has(key) && h <= (part.gap ?? 6) + 2 && (part.src ?? part.md ?? "").trim()) {
      (this.mdBroken ??= new Set()).add(key);
      this.meas.delete(key);
      this.measVer = (this.measVer ?? 0) + 1;
      cx.notify();
      return;
    }
    if (this.measOf(key, sig) === h) return;
    // Every closed row's reply block is measured: a cap under the turns a long session has
    // made the probe measure the same parts again and again.
    // PR 81 (kept rows' sizes) and PR 83 (the probe's walk) each start over when measures go.
    if (this.meas.size > 20000) { this.meas.clear(); this.measEpoch = (this.measEpoch ?? 0) + 1; this.probeEpoch = (this.probeEpoch ?? 0) + 1; }
    this.measPut(key, sig, h);
    this.measVer = (this.measVer ?? 0) + 1;
    const rowKey = key.startsWith("cmd:") ? key.slice(4) : key.startsWith("wyou:") ? key.slice(5) : key;
    const i = this.baseIndex?.get(rowKey);
    const r = i != null ? this.baseRows[i] : null;
    if (r?.key === rowKey) {
      this.baseSizes[i] = this.height(r);
      this.sizesVer = (this.sizesVer ?? 0) + 1;
      // The turn's kept rows (closedCached) have the old size: built again next time.
      // A row kept for this layout gets the new size too, so a drag back to this width builds
      // it from what was kept. Measured at another layout (a width the pane has just left),
      // the turn's rows kept for that one are built again next time (closedSig's count).
      const base = sig.split("|", 5).join("|");
      const kept = r.turn && r.si != null ? this.keptBases?.get(base) : null;
      if (kept) {
        const tk = `${r.si}:${r.turn.n}`;
        const e = kept.rows.get(tk);
        const j = e?.sizes && base === this.sigBase() ? e.rows.indexOf(r) : -1;
        if (j >= 0) e.sizes[j] = this.baseSizes[i];
        else kept.meas.set(tk, (kept.meas.get(tk) ?? 0) + 1);
      }
    }
    cx.notify();
  }

  // The parts still to measure, each drawn in the probe for at most three frames: a part
  // that never reports keeps its estimate (the debug report says "measured: none").
  // The parts to measure this frame: at most PROBE_MAX, nearest the top of the pane first,
  // found by walking out from the top row both ways and stopping once there are enough (a
  // pass over every part each frame cost 5 to 13 ms in a 6,000-turn session while its rows
  // were measured). probeLeft is above 0 while parts may be left.
  probeDue() {
    const want = [];
    this.probeFor = this.anchor ?? null;
    this.probeTries ??= new Map();
    const base = this.sigBase();
    // Nothing was due and nothing it depends on changed: every part was measured, or tried.
    const qm = this.probeQuiet;
    if (qm && qm.ver === (this.probeVer ?? 0) && qm.base === base && qm.mv === (this.measVer ?? 0) && qm.broken === (this.mdBroken?.size ?? 0)) { this.probeLeft = 0; return want; }
    // Rows being built for a new layout: the ones shown now are about to go. The walk waits
    // for the new ones (a draw that builds rows has no time for it as well).
    if (this.rowJob && this.baseRows?.length) { this.probeLeft = 1; return want; }
    const rows = this.baseRows ?? [];
    const n = rows.length;
    // A closed turn's reply block found measured in this layout, pane width and rail, with no
    // measure dropped since, is passed over at once (stamped below): a column width seen
    // before is not walked again, part by part. 2,000 turns took 150 to 190 ms of frames.
    const stamp = `${base}|${Math.round(this.pw())}|${this.railShown() ? 1 : 0}|${this.measEpoch ?? 0}|${this.dropEpoch ?? 0}|${this.measDrops?.get(base) ?? 0}`;
    const top = Math.min(Math.max(0, (this.topKey != null && this.baseIndex?.get(this.topKey)) || 0), Math.max(0, n - 1));
    // Within the clean radius of the top row nothing was due, and while the rows, their
    // layout and the top stay, a new measure only settles parts: the walk starts there.
    // Measures and tries cleared (probeEpoch) start it from the top again.
    // A measure dropped for this layout (stamp) starts it again too.
    // While a place is held (holdPlace), the rows above the top row, and only the few below it:
    // the place is let go once the rows above are measured. The rest below come after.
    const up = this.anchor && !this.anchor.end;
    const wk = `${this.probeVer ?? 0}|${base}|${this.mdBroken?.size ?? 0}|${top}|${this.probeEpoch ?? 0}|${stamp}|${up ? 1 : 0}`;
    const d0 = this.probeWalk?.key === wk ? this.probeWalk.clean : 0;
    const visit = (r) => {
      if (r.probeOk === stamp && r.kind === "turn") return 0;
      const part = PROBED.has(r.kind) ? r : r.kind === "turn" && r.shape?.md != null ? this.cmdFor(r)
        : r.live && (r.kind === "working" || r.kind === "wrow") ? this.workYou(r) : null;
      if (!part) return 1;
      const sig = this.partSig(part, base);
      if (this.measOf(part.key, sig) > 0) { if (r.kind === "turn") r.probeOk = stamp; return 1; }
      const k = `${part.key}|${sig}`;
      if ((this.probeTries.get(k) ?? 0) >= 3) return 1;
      want.push([part, sig, k]);
      return 1;
    };
    let d = d0;
    let clean = d0;
    let seen = 0;
    for (; d < n && seen < PROBE_WALK; d++) {
      if (up && d > PROBE_NEAR && top - d < 0) break;
      if (top + d < n && !(up && d > PROBE_NEAR)) seen += visit(rows[top + d]);
      if (d > 0 && top - d >= 0) seen += visit(rows[top - d]);
      if (!want.length) clean = d + 1;
      if (want.length >= PROBE_MAX) break;
    }
    this.probeWalk = { key: wk, clean };
    const out = want.slice(0, PROBE_MAX);
    for (const [, , k] of out) this.probeTries.set(k, (this.probeTries.get(k) ?? 0) + 1);
    // Nothing due anywhere: quiet. Otherwise parts wait, or rows are not looked at yet.
    // Rows below left out while a place is held are not done.
    const done = !up && top + clean >= n && top - clean < 0;
    this.probeAbove = top - clean < 0;
    this.probeLeft = done ? 0 : 1;
    this.probeQuiet = done ? { ver: this.probeVer ?? 0, base, mv: this.measVer ?? 0, broken: this.mdBroken?.size ?? 0 } : null;
    // Not while a place is held: cleared tries would be tried again, and the hold, which waits
    // for every part above to be measured or tried 3 times, might never end.
    if (this.probeTries.size > 4000 && !this.anchor) { this.probeTries.clear(); this.probeEpoch = (this.probeEpoch ?? 0) + 1; }
    return out.map(([r, sig]) => [r, sig]);
  }

  // Zero height, clipped and fully transparent, outside the list: the parts laid out at the
  // card's text width with their own TextView ids, no scroll and no fixed heights. Not
  // invisible(): gpui may skip painting a hidden element's subtree, and a size report made
  // at paint would then never come. The zero-height clip and opacity 0 hide it (R3-1).
  probe(t, due) {
    this.hlCur = false;
    const hash = (x) => { let h = 5381; for (let i = 0; i < x.length; i++) h = ((h * 33) ^ x.charCodeAt(i)) >>> 0; return h.toString(36); };
    return div().absolute().top(0).left(0).w(this.width).h(0).overflow_hidden().opacity(0)
      .child(v_flex().w(this.width).children(due.map(([r, sig]) => v_flex().id(`th-probe-${r.key}-${hash(sig)}`).flex_none().w(this.inner())
        .on_size_change((size, cx) => this.probed(r.key, sig, size, cx))
        .child(this.partContent(t, r, true)))));
  }

  // LATEST UPDATE, collapsed: its box shows whole 21 px lines up to LATEST_LINES, and Show
  // all appears when the text is taller than that (C5).
  latestBox(r) {
    const m = this.measured(r);
    const { line } = this.rt();
    const full = m ?? Math.max(1, r.estLines ?? 1) * line;
    return this.prefs.truncate ? Math.min(full, LATEST_LINES * line) : full;
  }
  latestCut(r) {
    if (r.md || !this.prefs.truncate) return false;
    const m = this.measured(r);
    return m != null ? m > LATEST_LINES * this.rt().line + 1 : (r.estLines ?? 0) > LATEST_LINES;
  }

  // For the debug report: each open-card part's estimate, measure and list slot.
  partReport() {
    const rows = this.rowsMemo ?? [];
    const out = [];
    rows.forEach((r, i) => {
      if (!CARD.has(r.kind)) return;
      const m = PROBED.has(r.kind) ? this.measured(r) : null;
      out.push(`${r.key} est ${Math.round(this.estimate(r))} · measured: ${m ?? (PROBED.has(r.kind) ? "none" : "fixed")} · slot ${this.slotsMemo?.[i] ?? "?"}`);
    });
    return out.slice(0, 80);
  }

  noReplyText(turn) {
    if (turn.answeredIn) return `Answered in #${this.no(turn, turn.answeredIn)}. This turn itself ended with: ${turn.errors.at(-1)}`;
    return turn.interrupted ? `No reply · interrupted after ${plural(turn.tools, "tool call")}.`
      : turn.errors.at(-1) ?? (turn.answeredBy ? `${this.agent().short} answered this together with #${this.no(turn, turn.answeredBy)}. Go to that reply` : "No final reply.");
  }

  // The list's items for the range on screen. An error thrown here blanks the whole list
  // until it scrolls or resizes, and Herdr reports nothing, so each item is drawn on its own:
  // one that fails shows as a short error row, and the error is kept for the owner.
  listItems(t, rows, slots, range, focusedPanel, dim, cx) {
    if (this.drawingRow) this.rowCut(this.drawingRow);
    // gpui also asks for item 0 alone, to measure the list's width. That is not the top of
    // the pane, and taking it as the top would move a pin's place to the first row.
    if (!(range.start === 0 && range.end === 1 && rows.length > 1)) {
      this.trackOff(slots, range);
      this.noteStay(rows, slots, range);
      this.topKey = rows[range.start]?.key ?? null;
      try { this.trackPlace(); this.noteTopDay(); } catch (e) { this.drawFailed(e, null); }
      // The end of the list on screen clears the latest button's dot; a new turn or reply
      // with the end off screen sets it (the 120 ms timer redraws the header, since the
      // drawing pass may not).
      const prevShown = this.bottomShown;
      // Under a window that stops short of the session's end, its Show later item is no end.
      // Nor is capList's note of the later items it left out.
      // Where Herdr gives the offset (listPos), the end is on screen only with the offset there.
      this.bottomShown = range.end >= rows.length && rows[rows.length - 1]?.key !== "newer" && rows[rows.length - 1]?.key !== "capped-later"
        && (!this.listPos || this.offAtEnd());
      // The Jump to latest pill comes and goes with the end of the list.
      if (prevShown !== this.bottomShown) this.stickyDue = true;
      // The rail brightens the turns on screen: redraw when the first or last one changes.
      this.viewRange = [range.start, range.end];
      // The last of the session's rows on screen, past the list's own items under it (Show
      // later, a cut note, the tail), which winPlace could not find in the base rows: a card
      // opened above then moves that row on, and the window's end follows it.
      let e = range.end - 1;
      while (e > range.start && !this.baseIndex?.has(rows[e]?.key)) e--;
      this.viewEndKey = this.baseIndex?.has(rows[e]?.key) ? rows[e].key : null;
      let f = range.start;
      while (f < range.end - 1 && !rowTurnKey(rows[f])) f++;
      let l = range.end - 1;
      while (l > f && !rowTurnKey(rows[l])) l--;
      const seen = `${rowTurnKey(rows[f])}|${rowTurnKey(rows[l])}`;
      if (seen !== this.railSeen) { this.railSeen = seen; this.stickyDue = true; }
      this.lastRange = `${range.start}-${range.end}/${rows.length}`;
      // The Pinned view's rows on screen, for the unpin buttons over them (pinButtonRows): when
      // they change, the next frame draws the buttons for them.
      if (this.view === "pinned") {
        const drawn = rows.slice(range.start, range.end).map((x) => x?.key).join("\n");
        if (drawn !== this.pinDrawn) { this.pinDrawn = drawn; this.stickyDue = true; }
      }
      try { this.stickCheck(rows, prevShown, range.start); } catch (e) { this.drawFailed(e, null); }
      if (this.unseen && this.bottomShown) { if (this.unseen === true) this.stickyDue = true; this.unseen = false; }
      else if (this.unseen === "pending") { this.unseen = true; this.stickyDue = true; }
      // This pass owes the pane a draw and may have come with none (a scroll by the list's own
      // bar): the 120 ms timer asks for it, so it runs from here. Only then: a pass that
      // changes nothing starts no timer, however often Herdr lays the list out.
      if (this.stickyDue && cx?.timer) this.fastWake(cx);
    }
    // A scroll moves the rows under a pointer that stays still.
    if (this.pointY != null) this.hot = this.hotNow();
    const out = [];
    for (let i = range.start; i < range.end; i++) {
      const x = rows[i];
      const h = slots[i] > 0 ? slots[i] : 1;
      let body;
      const cut = x && this.cutRows?.get(x.key);
      const held = cut && cut.until > now();
      if (held && cut.blank) body = div();
      else {
        this.drawingRow = x ? { key: x.key, lite: Boolean(held) } : null;
        this.liteDraw = Boolean(held);
        try { body = x ? this.item(t, x, focusedPanel, h) : div(); } catch (e) { this.drawFailed(e, x); body = this.drawErrorRow(t, e); }
        this.liteDraw = false;
        this.drawingRow = null;
      }
      // A plain row keeps the slot its Markdown measured, which is taller: it sits at the
      // slot's foot, so its end is next to the rows below it.
      // The list spans the pane and each item sits in the reading column, centred. An item
      // with a wide table (tableExtra) is wider by it, padded by half on each side, so its
      // other parts stay in the column and the table reaches past it (tableBlock). Herdr
      // clips an item on both axes, even with overflow_y_hidden; for a table's part this is
      // the only clip (cardPart). A turn a jump landed on has its flash layer over the
      // column (flashTurn).
      const ex = this.tableExtra(x);
      const fl = this.flash && x && (rowTurnKey(x) ?? x.key) === this.flash.key ? this.flash : null;
      out.push(h_flex().w_full().h(h).justify_center()
        .child(v_flex().w_full().max_w(this.width + ex).when(ex > 0, (el) => el.px(ex / 2)).h_full().overflow_hidden()
          .when(Boolean(held), (el) => el.justify_end())
          .when(Boolean(dim && x && !CARD.has(x.kind)), (el) => el.opacity(0.55))
          .when(Boolean(fl), (el) => el.relative().child(div().id(`th-flash-${fl.n}-${x.key}`).absolute().top(0).left(0).size_full()
            .bg(alpha(t.accent, FLASH.ALPHA)).opacity(fl.on ? 1 : 0).transition("opacity", { duration: FLASH.FADE, easing: "ease-out" })))
          .child(body)));
    }
    return out;
  }

  // A row Herdr stopped while it drew (drawingRow still set when the list draws again): drawn
  // plainly, or blank if it was already plain, for CUT_MS, doubling each time.
  rowCut(d) {
    this.drawingRow = null;
    this.liteDraw = false;
    const c = (this.cutRows ??= new Map());
    const n = (c.get(d.key)?.n ?? 0) + 1;
    c.delete(d.key);
    c.set(d.key, { n, blank: d.lite, until: now() + Math.min(300000, CUT_MS * 2 ** (n - 1)) });
    if (c.size > 200) c.delete(c.keys().next().value);
    this.rowCuts = (this.rowCuts ?? 0) + 1;
    // Once its row callback is stopped, Herdr's list asks only for the first row again (to
    // measure), never for the rows on screen, and stays blank. A new id gives a new list,
    // kept at the place it had: the end when the end was on screen.
    this.listGen = (this.listGen ?? 0) + 1;
    if (this.bottomShown) this.toBottom = true;
    else if (this.topKey != null) this.scrollTo = { key: this.topKey, how: "top" };
  }

  // Kept for render(), which publishes it: the drawing pass may not notify or write state.
  // The kind and the key say which part failed; no text from the session is kept.
  drawFailed(e, r) {
    const msg = String(e?.message ?? e).slice(0, 300);
    this.drawErrors = (this.drawErrors ?? 0) + 1;
    if (this.drawError?.msg === msg && this.drawError?.key === (r?.key ?? null)) return;
    this.drawError = { msg, kind: r?.kind ?? null, key: r?.key ?? null, stack: String(e?.stack ?? "").split("\n").slice(0, 6).join("\n"), at: new Date().toISOString(), sent: false };
  }

  drawErrorRow(t, e) {
    return h_flex().px(12).h_full().gap(6).items_center().text_size(12).text_color(t.blocked)
      .child(svg(ICON("circle-x")).size(12).flex_none())
      .child(div().min_w(0).truncate().child(`Could not draw this part: ${String(e?.message ?? e).slice(0, 120)}`));
  }

  // A row that failed to draw: saved to shared("threads.drawError"), which an agent on the
  // owner's machine can read, and said once in a toast.
  // How many draws Herdr stopped, for an agent on the owner's machine: shared("threads.cuts"),
  // counts and times only, written when they change.
  publishCuts() {
    const k = `${this.renderCuts ?? 0}|${this.rowCuts ?? 0}`;
    if (k === "0|0" || k === this.cutsSent) return;
    this.cutsSent = k;
    try { setShared("threads.cuts", { renders: this.renderCuts ?? 0, rows: this.rowCuts ?? 0, at: new Date().toISOString() }); } catch { /* counts only */ }
  }

  publishDrawError(cx) {
    const d = this.drawError;
    if (!d || d.sent) return;
    d.sent = true;
    try { setShared("threads.drawError", { ...d, count: this.drawErrors, terminal: this.terminal ?? null }); } catch { /* the toast still says it */ }
    this.say("Part of a turn could not be drawn. The details are saved for the owner.", "circle-x", cx, 5000);
  }

  item(t, r, focusedPanel, size) {
    // The selected turn's search matches get the stronger fill (hlFill) while its rows draw.
    this.hlCur = r.turn != null && Boolean(this.sel) && r.turn === this.findTurn(this.sel);
    switch (r.kind) {
      case "spacer": return div();
      case "gap": return div();
      case "tail": return div();
      case "turn": return this.rowItem(t, r, focusedPanel);
      case "line": return this.lineItem(t, r, focusedPanel);
      case "wrow": return this.workingRow(t, r, focusedPanel);
      case "wtop": return this.workingTop(t, r, focusedPanel);
      case "afold": return this.foldLine(t, r);
      case "wake": return this.wakeRow(t, r);
      case "working": return this.workingItem(t, r);
      case "divider": return this.dividerItem(t, r);
      case "day": return this.dayItem(t, r);
      case "pday": return this.pinDayItem(t, r);
      case "hidden": return h_flex().px(16).h(26).gap(6).items_center().text_size(12).text_color(t.dim)
        .child(svg(ICON("unfold")).size(12)).child(`${plural(r.n, "turn")} hidden`);
      case "note": return div().px(16).py(8).text_size(12).text_color(t.dim).child(r.text);
      // Show earlier and Show later (windowed): how many turns the window leaves out that
      // way, and the action, which the list's click handler and Enter take (showMore). Up and
      // down select it at the window's edge (stepKeys).
      case "more": return h_flex().px(16).h(36).gap(6).items_center().cursor_pointer().text_size(12)
        .when(this.sel === r.key, (el) => el.bg(t.selected))
        .child(div().flex_none().text_color(t.dim).child(r.text))
        .child(svg(ICON(r.later ? "chevron-down" : "chevron-up")).size(12).flex_none().text_color(t.accent))
        .child(div().flex_none().text_color(t.accent).child(r.act));
      case "resume": return this.resumeItem(t, r, size);
      default: return this.cardPart(t, r, size);
    }
  }

  // The frame of a collapsed exchange: 16 px in from each side, its parts 6 px apart (ui.js
  // rowHeight). The selected exchange has no mark on the row itself (the owner found the bar
  // on its left too distracting) and no fill, so a text selection in it always shows.
  rowFrame(_t, _sel, _focusedPanel, _live, kids, top = ROW.PAD_T, bottom = ROW.PAD_B) {
    return v_flex().w_full().relative().px(ROW.PAD_X).pt(top).pb(bottom).gap(ROW.GAP).min_w(0)
      .children(kids);
  }

  // The sender over an agent's message: its icon and name in the agent colour, on the left.
  senderLine(t, turn) {
    const ac = this.agentColor(t);
    const tip = this.ruleTip(turn);
    return h_flex().h(ROW.META).gap(5).items_center().text_size(11.5).min_w(0)
      .when(Boolean(tip), (el) => el.id("th-rule").tooltip(tip))
      .child(svg(ICON(senderIcon(turn.sender))).size(12).flex_none().text_color(ac))
      .child(this.labelView(senderParts(turn.sender, this.width), ac, this.labelRoom(turn, replyWidth(this.width))));
  }
  // An agent message's label as drawn: its name, cut in the middle when the room is short,
  // then "·" and its words ("hc report", "matched by rule"), which are never cut (ui.js
  // senderParts). room: the most it may take, or null to shrink with its parent (the line
  // inside an open bubble).
  labelView(parts, color, room, semibold = true) {
    return h_flex().gap(4).items_center().min_w(0).text_color(color).when(semibold, (el) => el.font_semibold())
      .when(room != null, (el) => el.flex_none().max_w(room))
      .child(div().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_middle().child(parts.name))
      .when(Boolean(parts.words), (el) => el.child(div().flex_none().child("·")).child(div().flex_none().whitespace_nowrap().child(parts.words)));
  }

  // The text of the strip under a bubble: "#7 · 9:12 AM" on the selected turn, the time alone
  // under every other bubble with alwaysShowTime, else nothing.
  stripText(turn, sel, time = fmtTime(turn.ts)) {
    if (sel) return [`#${this.no(turn)}`, time].filter(Boolean).join(" · ");
    return this.prefs.alwaysShowTime ? time : "";
  }

  // Hover reveal: an element whose text and icons are clear at rest and dim while the
  // pointer is on it. Children that set no colour of their own take it. gpui restyles only
  // the hovered element itself, so the strip a hover reveals must sit inside that element.
  reveal(t, el) { return el.text_color(CLEAR).when(!this.covered(), (x) => x.hover((s) => s.text_color(t.dim))); }

  // The strip under a bubble (ui.js stripLayout): on the selected turn, copy the prompt, the
  // pin (in the accent colour when the turn is pinned) and "#7 · 9:12 AM", at the bubble's
  // right edge (an agent's: its left). It keeps its height when it shows nothing. On other
  // turns `hover` draws what shows while the pointer is on the message (hot, by hotNow: an icon
  // takes no colour from the element around it, so a hover style alone never drew one): "time" the time alone (a closed row, whose one click opens it), "all" the icons and
  // "#7 · 9:12 AM" (an open turn's strip, an item of its own, whose icons take a click), "row"
  // the same on a closed row (closedText), whose icons a press is told apart for (closedHit).
  youStrip(t, turn, key, sel, hover = null, time = fmtTime(turn.ts)) {
    const always = this.stripText(turn, false, time);
    const icons = sel || hover === "all" || hover === "row";
    const text = hover === "row" && !sel ? this.closedText(turn, time) : icons ? this.stripText(turn, true, time) : always || (hover === "time" ? time : "");
    const hot = sel || this.hot === `strip:${key}`;
    const lit = hot || Boolean(always);
    const agent = turn.agent;
    const el = h_flex().h(ROW.META).w_full().items_center().text_size(11.5).min_w(0).when(!agent, (e) => e.justify_end());
    if (!text) return el;
    const L = stripLayout(this.width, text, !agent);
    const box = (icon, color) => div().flex_none().w(ICON_BOX).h(ROW.META).flex().items_center().justify_center()
      .child(svg(ICON(icon)).size(13).when(Boolean(color), (e) => e.text_color(color)));
    const copied = this.copied?.id === `prompt:${key}`;
    return el.when(Boolean(agent), (e) => e.ml(-4))
      .when(icons, (e) => e.child(box(copied ? "check" : "copy", copied ? t.ansi2 : hot ? t.dim : null)).child(div().w(2).flex_none())
        .child(box("pin", hot && this.isPinnedTurn(turn) ? t.accent : hot ? t.dim : null)).child(div().w(4).flex_none()))
      .child(div().flex_none().w(L.tw).whitespace_nowrap().overflow_hidden().when(lit, (e) => e.text_color(t.dim)).when(!agent, (e) => e.text_right()).child(text));
  }

  // The line between the message and the reply: "Worked for 2m 31s" and a chevron, over a
  // hairline. In a session where more than one agent replied, the agent's name leads it; a
  // stopped or failed turn leads with its icon; a pinned turn ends it with the pin and its
  // number in the accent colour. An open line ends with the info icon for the Turn card
  // (info): "on" while the card shows this turn, "sel" on the selected turn, "hover" with no
  // colour of its own, for the hover around the line to reveal. Every other part sets its own
  // colour, so only the icon takes the hover's.
  workLine(t, turn, pinNo = this.pinNumber(turn), open = false, info = null) {
    const bad = turn.interrupted || this.failed(turn);
    const name = this.mixedAgents(turn) ? this.agentName(turn) : null;
    const pinned = this.isPinnedTurn(turn);
    return v_flex().h(ROW.LINE).w_full().max_w(this.prose()).min_w(0).border_b_1().border_color(t.border)
      .child(h_flex().h(17).gap(5).items_center().text_size(12).min_w(0)
        // On a narrow line the agent's name gives way (it shrinks and truncates); the time after
        // it never does, so "Worked for" is never shown without its time.
        .when(Boolean(name), (el) => el.child(div().min_w(0).max_w(160).truncate().font_semibold().text_color(t.muted).child(name)).child(div().flex_none().text_color(t.dim).child("·")))
        .child(div().flex_none().text_color(bad ? t.blocked : t.dim).child(this.workText(turn)))
        .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
        .child(div().flex_1())
        .when(pinned, (el) => el.child(svg(ICON("pin")).size(12).flex_none().text_color(t.accent)))
        .when(pinNo != null, (el) => el.child(div().flex_none().text_size(11).font_semibold().text_color(t.accent).child(String(pinNo))))
        .when(Boolean(info), (el) => el.child(info.el ?? this.infoIcon(t, info.state))));
  }
  // Always shown, in the line's label colour (dim, about 3:1) on every turn, accent while its
  // card shows. A hover style alone did not show on the owner's machine, and at half strength
  // it fell under 2:1 in every theme.
  infoIcon(t, state) {
    return div().flex_none().w(ICON_BOX).h(17).flex().items_center().justify_end()
      .child(svg(ICON("info")).size(12).text_color(state === "on" ? t.accent : t.dim));
  }
  // The info icon of a turn's line, for item itemKey, and the card's anchor: its top right
  // corner under the icon's right edge, or its bottom right corner over it when the line is
  // low in the pane (detailsDir). Where i or a click opened the card for this turn, a Popup.
  // Otherwise, while no card is open, a HoverCard: resting the pointer on the icon shows the
  // card and moving off hides it, on an open or a closed turn. Never in the hidden probe,
  // which would draw a second card.
  lineIcon(t, itemKey, key, probe) {
    const state = this.infoState(key);
    if (probe || !Popup || (state !== "on" && (this.detailsOpen || !HoverCard || this.covered()))) return { state };
    const turn = this.findTurn(key);
    if (!turn || this.detailsAnchor(key) !== itemKey) return { state };
    const up = this.detailsDir(itemKey, turn) === "up";
    const anchor = up ? "bottom_right" : "top_right";
    if (state === "on") return { state, el: Popup.new(`th-details-${key}`, this.infoIcon(t, state)).anchor(anchor).content(this.detailsCard(t, turn, up)) };
    return { state, el: HoverCard.new(`th-hover-${key}`).anchor(anchor).open_delay(HOVER_OPEN_MS).close_delay(HOVER_CLOSE_MS)
      .trigger(this.infoIcon(t, state)).content(this.detailsCard(t, turn, up, true)) };
  }
  // The info icon's state on a turn's settled Worked for line, open or closed: "on" while the
  // card shows this turn, "sel" on the selected turn, "hover" on the others (drawn at half
  // strength; resting the pointer on it shows the card).
  infoState(key) {
    if (this.sel !== key) return "hover";
    return this.detailsOpen ? "on" : "sel";
  }
  // The list item whose Worked for line the card opens beside: an open turn's line, or a
  // closed turn's row. Null for a running turn, the outline and the Pinned view.
  detailsAnchor(key) {
    const rows = this.rowsMemo ?? this.rows();
    if (this.rowIndex(`rhead:${key}`) >= 0) return `rhead:${key}`;
    const row = rows[this.rowIndex(key)];
    return row && row.kind === "turn" && !row.live && !row.running && !row.compact ? key : null;
  }
  // Whether a list item was in the range the list last drew.
  onScreen(key) {
    const i = this.rowIndex(key);
    const [a, b] = this.viewRange ?? [0, 0];
    return i >= a && i < b;
  }
  // The line's words: "Worked for 2m 31s"; a stopped or failed turn says how long it ran.
  workText(turn) {
    const d = turn.durationMs ? fmtDuration(turn.durationMs) : null;
    if (turn.interrupted) return d ? `Stopped after ${d}` : "Stopped";
    if (this.failed(turn)) return d ? `Failed after ${d}` : "Failed";
    // A turn the agent answered together with a later one has no time of its own: the line
    // says where its answer is, not a bare "Worked".
    if (!d && turn.answeredBy) return `Answered with #${this.no(turn, turn.answeredBy)}`;
    return d ? `Worked for ${d}` : "Worked";
  }
  toggleLine(key, live = false) {
    if (this.lineIsOpen(key, live)) this.lineOpen.delete(key); else this.lineOpen.add(key);
    this.lineTouched.add(key);
  }
  // The line as text, for the debug report and the tests: "plan · ⚠ Worked for 40s 📌 2".
  lineText(turn, key = null) {
    const pinNo = this.pinNumber(turn);
    return [this.mixedAgents(turn) ? `${this.agentName(turn)} ·` : null, this.workText(turn),
      key && this.lineIsOpen(key, false) ? "[open]" : null, this.isPinnedTurn(turn) ? `[pin${pinNo != null ? ` ${pinNo}` : ""}]` : null].filter(Boolean).join(" ");
  }

  // The strip under a reply (ui.js actsLayout): on the selected turn, copy the reply and quote
  // it, as icons (keys c and q; s and t have no icon). It keeps its height
  // when it shows nothing. A collapsed row is one list item and a press on it opens the
  // turn; an open turn's strip is an item of its own, and click() tells its icons apart.
  // With `hover` (an open turn's strip on a turn not selected) it draws the icons in no
  // colour of their own, for the hover around it to reveal.
  actsStrip(t, turn, key, show, hover = false) {
    const el = h_flex().h(ROW.ACTS).items_center().ml(-4).gap(4).when(show, (e) => e.text_color(t.dim));
    if (!show && !hover) return el;
    const L = this.acts(turn);
    const copied = this.copied?.id === `reply:${key}`;
    const has = Boolean(this.replyText(turn));
    const ink = show ? t.dim : null;
    const box = (icon, color = ink, on = true) => div().flex_none().w(ICON_BOX).h(ROW.ACTS).flex().items_center().justify_center()
      .when(!on, (e) => e.opacity(0.4)).child(svg(ICON(icon)).size(13).when(Boolean(color), (e) => e.text_color(color)));
    return el
      .child(box(copied ? "check" : "copy", copied ? t.ansi2 : ink, has))
      .when(Boolean(L.quote), (e) => e.child(box("quote")))
      .when(Boolean(L.select), (e) => e.child(box("text-cursor", this.selecting === key ? t.accent : ink, has)));
  }

  // Width left for an agent's sender label on the meta line: the pane less the icon, #n,
  // time, bell and pin beside it (at most 60%), so a long name shortens in the middle.
  labelRoom(turn, tw) {
    const ch = 6.6;
    const time = Math.max(8, fmtTime(turn.ts).length) * ch;
    const n = (`#${this.no(turn)}`.length) * 7.2;
    const bell = turn.followups > 0 ? 13 + countLabel(turn.followups).length * ch : 0;
    const pin = (this.isPinnedTurn(turn) ? 12 + 5 : 0) + (this.pinNumber(turn) != null ? 12 : 0);
    // Six 5 px gaps: icon, label, "·", #n, "·", time, and the bell or pin between.
    const fixed = 12 + n + 3 * ch + time + bell + pin + 6 * 5 + 8;
    return Math.max(36, Math.floor(Math.min(tw * 0.6, tw - fixed)));
  }

  // The person's message in a bubble on the right (an agent's: an outlined bubble on the
  // left), as wide as its widest line (ui.js rowShape bubbleW).
  bubble(t, turn, kids, w) {
    const agent = turn.agent;
    const { style } = this.bubbleLook(t, agent);
    const inset = this.edgeInset(turn, style);
    const box = this.bubbleEdge(this.readFont(v_flex().flex_none().w(w).max_w_full().px(ROW.BUBBLE_PX - inset).py(ROW.BUBBLE_PY - inset).min_w(0)).bg(style.fill).text_color(this.bubbleLook(t, agent).theme.foreground), t, turn, style)
      .when(!agent, (el) => el.rounded_tl(14).rounded_tr(14).rounded_bl(14).rounded_br(4))
      .when(agent, (el) => el.rounded_tl(4).rounded_tr(14).rounded_bl(14).rounded_br(14))
      .children(kids);
    return h_flex().w_full().min_w(0).when(!agent, (el) => el.justify_end()).child(box);
  }
  // Whether a turn's bubble has the dashed edge: a message a sender rule matched.
  ruleEdge(turn) { return RULE_EDGE === "dashed" && Boolean(turn.agent) && senderOrigin(turn.sender) === "rule"; }
  // The edge of a bubble. A message a sender rule matched: 1 px dashed, in the bubble's ink
  // at 50% on a coloured fill (its quote bar's colour), in muted on Plain in place of the
  // solid outline; the fill is the same. Any other agent's bubble: on Plain the solid
  // outline, else none. A Herdr whose elements have no border_dashed draws the edge solid.
  bubbleEdge(el, t, turn, style) {
    if (!this.ruleEdge(turn)) return style.outline ? el.border_1().border_color(t.border) : el;
    let e = el.border_1();
    if ("border_dashed" in e) e = e.border_dashed();
    return e.border_color(style.outline ? t.muted : style.bar);
  }
  // The padding an edge takes back on a coloured bubble, so its text sits where a bubble
  // with no edge has it.
  edgeInset(turn, style) { return this.ruleEdge(turn) && !style.outline ? 1 : 0; }

  // How a bubble is drawn (settings bubbleColor and agentBubbleColor, ui.js bubbleStyle),
  // and the theme its text is drawn with. On a coloured fill the bubble's ink stands in for
  // the text, muted and accent colours, so a quote, a command's name and Show more read on
  // it. Plain keeps the pane's theme: the person's bubble is the text colour at 8% over
  // whatever is under it. under is that fill drawn over the background, for hlFill.
  bubbleLook(t, agent) {
    const v = agent ? this.prefs.agentBubbleColor : this.prefs.bubbleColor;
    const k = `${agent ? 1 : 0}|${v}|${t.foreground}|${t.background}|${t.muted}|${t.dim}|${t.border}`;
    this.bubbleMemo ??= new Map();
    let look = this.bubbleMemo.get(k);
    if (!look) {
      const style = bubbleStyle(v, t, agent);
      const plain = style.outline || style.ink === t.foreground;
      const theme = plain ? t : { ...t, foreground: style.ink, muted: style.sub, dim: style.sub, accent: style.ink, background: style.fill, selected: style.fill, border: style.bar };
      // What a match in this bubble is drawn on: its fill over the row's (rows have no fill).
      look = { style, theme, under: over(style.fill, t.background) };
      if (this.bubbleMemo.size > 8) this.bubbleMemo.clear();
      this.bubbleMemo.set(k, look);
    }
    return look;
  }

  // "Show more" under a message or reply that was cut: Enter or a click opens the turn.
  moreLine(t) {
    return h_flex().h(ROW.MORE).gap(4).items_center().text_size(12).text_color(t.accent)
      .child("Show more").child(svg(ICON("chevron-down")).size(12));
  }

  // The stats under a reply, one line: "52s · 7.7k tokens · opus 5.5 · 3 tool calls". Under
  // 300 px the words go: "52s · 7.7k · 3 tools".
  statsText(turn) {
    const st = stats(turn);
    const narrow = this.narrow();
    const parts = [];
    if (turn.durationMs) parts.push(fmtDuration(turn.durationMs));
    if (this.showTokens(st) && st.tokens > 0) parts.push(narrow ? fmtTokens(st.tokens) : `${fmtTokens(st.tokens)} tokens`);
    if (!narrow && turn.model) parts.push(shortModel(turn.model));
    if (turn.tools > 0) parts.push(narrow ? plural(turn.tools, "tool") : plural(turn.tools, "tool call"));
    return parts.join(" · ");
  }
  // An open turn's stats: the closed exchange's, then cache hit and a compaction.
  statsFull(turn) {
    const st = stats(turn);
    const parts = [this.statsText(turn)];
    if (st.cachePct != null) parts.push(`cache hit ${fmtPct(st.cachePct)}`);
    if (turn.compactions) parts.push("context compacted");
    return parts.filter(Boolean).join(" · ") || "no stats";
  }
  statsLine(t, text, color = t.dim) {
    return h_flex().h(ROW.STATS).min_w(0).items_center().text_size(11.5).font_family(this.mono()).text_color(color)
      .child(div().flex_1().min_w(0).truncate().child(text || " "));
  }

  // A command's chip, then its arguments wrapping to its right.
  // t is the bubble's theme and under what its text is drawn on (bubbleLook).
  promptBlock(t, under, turn, sh, sel = false, key = null) {
    const sl = (id, ls, c, sz, hard = null) => (key ? this.selLines(t, under, `th-sp-${id}-${key}`, ls, c, sz, lh, hard) : this.lines(t, under, ls, c, sz, lh));
    const agent = turn.agent;
    const color = agent ? t.muted : t.foreground;
    const rt = this.rt();
    const size = agent ? rt.small : rt.size;
    const lh = rt.line;
    if (sh.chip) {
      return h_flex().gap(6).items_start().min_w(0)
        .child(div().flex_none().h(lh).flex().items_center().child(this.chip(t, under, sh.chip.label, sh.chip.chipW, sh.prompt.length === 0, sel)))
        .when(sh.prompt.length > 0, (el) => el.child(sl("p", sh.prompt, color, size, sh.pHard)));
    }
    // A prompt that quotes something: each quote line behind a bar, muted at 12.5 px; a
    // quote that is the whole prompt keeps the prompt's own colour and size. A pasted
    // block: one quiet label row ("Pasted · N lines", muted 12.5 px, no bar), then each
    // body line its own mono row, clipped by the shape, never wrapped.
    if (sh.kinds) {
      return v_flex().min_w(0).children(sh.prompt.map((l, i) => {
        const k = sh.kinds[i];
        if (k === "c") return h_flex().min_w(0).when(!agent, (el) => el.font_medium()).child(sl(i, [l], color, size));
        if (k === "p") return h_flex().h(lh).min_w(0).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_family(this.mono()).text_color(color).child(l || " "));
        if (k === "pl") return h_flex().h(lh).min_w(0).items_center().child(sl(i, [l], t.muted, 12.5));
        return h_flex().h(lh).min_w(0).gap(QUOTE_INSET - 2).items_center()
          .child(this.quoteBar(t, agent))
          .child(k === "qonly"
            ? h_flex().flex_1().min_w(0).when(!agent, (el) => el.font_medium()).child(sl(i, [l], color, size))
            : sl(i, [l], t.muted, rt.small));
      }));
    }
    return h_flex().min_w(0).when(!agent, (el) => el.font_medium()).child(sl("p", sh.prompt, color, size, sh.pHard));
  }

  // A collapsed exchange: the sender (an agent's), the message, the strip under it, the line,
  // the start of the reply and the strip under that (ui.js rowHeight).
  rowItem(t, r, focusedPanel) {
    if (r.compact) return this.pinRow(t, r, focusedPanel);
    const { turn, key } = r;
    const sel = this.sel === key;
    const sh = r.shape;
    const tone = sh.tone;
    const color = tone === "reply" ? t.foreground : tone === "why" || tone === "error" ? t.blocked : t.dim;
    const bt = this.bubbleLook(t, turn.agent).theme;
    // Split: the meta line and tiles are the wtop item over it (closedRows).
    // Folded (foldState): the sender is the line over it, and the message is left out.
    return this.rowFrame(t, sel, focusedPanel, false, [
      ...(turn.agent && !r.split && !r.fold ? [this.senderLine(t, turn)] : []),
      ...(r.fold === "folded" ? [] : [this.youGroup(t, turn, key, sel, [
        ...(sh.thumbs && !r.split ? [this.thumbStrip(t, turn, key)] : []),
        this.bubble(t, turn, [
          this.promptBlock(bt, this.bubbleLook(t, turn.agent).under, turn, sh, sel, key),
          ...(sh.pMore ? [this.moreLine(bt)] : []),
        ], sh.bubbleW),
      ])]),
      r.running || r.live ? this.workLine(t, turn, r.pinNo ?? this.pinNumber(turn))
        : div().w_full().child(this.workLine(t, turn, r.pinNo ?? this.pinNumber(turn), false, this.lineIcon(t, key, key, false))),
      v_flex().min_w(0).max_w(this.prose())
        .child(sh.md != null ? this.cmdBlock(sh.md, `th-cmd-cmd:${key}`, this.tableExtra(r)) : this.selLines(t, t.background, `th-sr-${key}`, sh.reply, color, this.rt().size, this.rt().line, sh.rHard))
        .when(sh.rMore, (el) => el.child(this.moreLine(t))),
      this.actsStrip(t, turn, key, sel),
    ], r.split || r.fold ? ROW.GAP : ROW.PAD_T);
  }

  // A closed row's message and the strip under it, as one element, so a hover anywhere on
  // the message reveals the time under it. The gap is the row's own.
  youGroup(t, turn, key, sel, kids) {
    return this.reveal(t, v_flex().id(`yg:${key}`).w_full().gap(ROW.GAP).min_w(0))
      .children([...kids, this.youStrip(t, turn, key, sel, this.listPos ? "row" : "time")]);
  }
  // The words of an unselected closed row's strip: the time alone where it always shows.
  closedText(turn, time = fmtTime(turn.ts)) { return this.stripText(turn, false, time) || this.stripText(turn, true, time); }
  // Where the strip under a closed row's bubble starts, down from the row's top (rowItem and
  // workingRow's order), or null for a row that draws none.
  stripTop(r) {
    const sh = r.shape;
    if (!sh || r.compact || r.fold === "folded" || (r.kind !== "turn" && r.kind !== "wrow") || noticeTurn(r.turn)) return null;
    // The selected running turn draws its whole message, of no height known here (workingItem).
    if (r.kind === "wrow" && this.sel === r.key) return null;
    const cut = r.split || r.fold;
    return (cut ? ROW.GAP : ROW.PAD_T) + (r.turn.agent && !cut ? ROW.META + ROW.GAP : 0)
      + 2 * ROW.BUBBLE_PY + this.rt().line * sh.p + (sh.pMore ? ROW.MORE : 0) + ROW.GAP;
  }
  // The part of the list the pointer is on whose icons show: "strip:<turn>" on a message (closed,
  // its row down to the strip; open, the bubble or the strip), "acts:<turn>" on the icons under an
  // open reply, else null. Told by the pointer's height in the pane and the list's scroll
  // offset (Herdr 0.1.18 and later; null before).
  hotNow() {
    const y = this.covered() ? null : this.pointY;
    const pos = y == null || !this.slotsMemo ? null : scrollPos(this.scroll);
    if (!pos) return null;
    const pre = this.slotPre(this.slotsMemo);
    const at = this.listAt({ at: y + pos.off, all: pos.content > pos.view ? pos.content : 0 }, pre);
    let lo = 0;
    let hi = this.slotsMemo.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pre[m + 1] <= at) lo = m + 1; else hi = m; }
    const r = at < 0 ? null : this.rowsMemo?.[lo];
    if (!r) return null;
    if (r.kind === "you" || r.kind === "ustrip") return `strip:${rowTurnKey(r)}`;
    if (r.kind === "copy") return `acts:${rowTurnKey(r)}`;
    const top = this.stripTop(r);
    return top != null && at - pre[lo] <= top + ROW.META + 2 ? `strip:${r.key}` : null;
  }
  // The pointer moved in the pane (or left it: y null): a draw only when it is on another part.
  noteHot(y, cx) {
    this.pointY = y;
    const hot = this.hotNow();
    if (hot === (this.hot ?? null)) return;
    this.hot = hot;
    cx.notify();
  }
  // A place down the list in the px of its rows' own sum: Herdr snaps each row to a device px,
  // so its content can be a little off that sum.
  listAt(y, pre) {
    const sum = pre[pre.length - 1];
    return y.at * (y.all > 0 && Math.abs(sum / y.all - 1) < 0.05 ? sum / y.all : 1);
  }
  // The icon of closed row key's strip that the last press fell on ("copy", "pin"), or null: by
  // the press's place in the list (pressY), which needs Herdr's own scroll offset (scrollPos),
  // since the row is one item with one click. Without it the strip shows no icons (youGroup).
  closedHit(key) {
    const y = this.pressY;
    this.pressY = null;
    const i = this.rowIndex(key);
    const r = this.rowsMemo?.[i];
    const top = r ? this.stripTop(r) : null;
    if (y == null || top == null || !this.slotsMemo) return null;
    const pre = this.slotPre(this.slotsMemo);
    const at = this.listAt(y, pre) - pre[i] - top;
    if (at < -2 || at > ROW.META + 2) return null;
    const text = this.sel === key ? this.stripText(r.turn, true) : this.closedText(r.turn);
    return boxHit(stripLayout(this.bodyW ?? this.width, text, !r.turn.agent), this.pressX ?? this.mouseX, ["copy", "pin"]);
  }

  // A closed pin in the Pinned view (ui.js PIN_ROW): its digit in an accent badge, then
  // "#7 · 9:12 AM" with a dot at the right while the turn has a reply not read yet, two lines
  // of the prompt and one of the reply. Selected, it has the list's fill and bar.
  pinRow(t, r, _focusedPanel) {
    const { turn, key } = r;
    const sel = this.sel === key;
    const sh = r.shape;
    const P = PIN_ROW;
    const st = r.running ? this.liveState(t, turn) : null;
    const color = sh.tone === "reply" ? t.muted : sh.tone === "why" || sh.tone === "error" ? t.blocked : t.dim;
    const clock = st ? this.liveClock(st, turn) : "";
    const ac = this.agentColor(t);
    const line = (text, h, size, c) => h_flex().h(h).min_w(0).items_center().overflow_hidden()
      .child(div().flex_1().min_w(0).truncate().text_size(size).text_color(c).child(text));
    // The unpin button is not in here: a list item can carry no handlers, so it is drawn over
    // the list (pinButtons), at the room the lines leave it (UNPIN_ROOM).
    return h_flex().w_full().relative().px(P.PAD_X).pt(P.PAD_T).pb(P.PAD_B).gap(P.GAP_X).items_start().min_w(0)
      .when(sel, (el) => el.bg(t.selected))
      .when(!sel && !this.covered(), (el) => el.hover((s) => s.bg(t.hover)))
      .child(div().flex_none().size(P.BADGE).mt(-2).rounded(6).flex().items_center().justify_center()
        .bg(alpha(t.accent, sel ? 0.28 : 0.16)).text_size(12).font_semibold().text_color(t.accent).child(String(r.pinNo)))
      .child(v_flex().flex_1().min_w(0).gap(P.GAP).pr(P.UNPIN_ROOM)
        .child(h_flex().h(P.META).gap(5).items_center().min_w(0).text_size(11.5).text_color(t.dim)
          .when(Boolean(st), (el) => el.child(this.liveIcon(st, 12)))
          .when(!st && (turn.interrupted || this.failed(turn)), (el) => el.child(this.statusIcon(t, turn)))
          // The pin's number in the whole session, as its toasts and notes give it (turn.n is
          // the tail's, in a trimmed Chat).
          .child(div().flex_none().font_family(this.mono()).text_color(t.muted).child(`#${r.pinN || this.no(turn)}`))
          .child(div().flex_none().child("·"))
          .when(turn.agent, (el) => el
            .child(svg(ICON(senderIcon(turn.sender))).size(12).flex_none().text_color(ac))
            .child(this.labelView(senderParts(turn.sender, this.width), ac, Math.floor(this.width * 0.4)))
            .child(div().flex_none().child("·")))
          .child(div().flex_1().min_w(0).truncate().child(st?.spin ? "now" : fmtTime(turn.ts)))
          .when(turn.followups > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center().child(svg(ICON("bell")).size(10)).child(countLabel(turn.followups))))
          .when(Boolean(r.fresh), (el) => el.child(div().id(`th-pin-new-${r.pinNo}`).flex_none().size(7).rounded(4).bg(t.accent))))
        .child(v_flex().min_w(0).when(!turn.agent, (el) => el.font_medium())
          .children(sh.prompt.map((l) => line(l, P.LINE, P.SIZE, turn.agent ? t.muted : t.foreground))))
        .child(st
          ? line([this.agentName(turn), st.label, clock].filter(Boolean).join(" · "), P.REPLY, P.REPLY_SIZE, st.color)
          : line(sh.reply, P.REPLY, P.REPLY_SIZE, color)));
  }

  // The closed pins whose unpin buttons are drawn, each with its row's top in the list and its
  // height: compact pins (the Pinned view's closed pins), with nothing over the list, and
  // only while each row's place on screen is known for sure. Herdr gives no read of the
  // list's scroll offset, so that is while the list fits its box (measured; 0 before) and
  // cannot scroll (its offset is 0, and a row is where the heights above it put it), and for
  // the rows the list drew last. A list taller than its box has no buttons; the header's
  // unpin and p still unpin the selected pin. None under the Turn card either: a press
  // outside it only closes it (click()).
  pinButtonRows(rows, slots) {
    if (this.view !== "pinned" || this.covered() || (this.detailsOpen && Popup)) return [];
    let total = 0;
    for (const h of slots) total += h;
    if (total > this.listH + 0.5) return [];
    const drawn = new Set((this.pinDrawn ?? "").split("\n"));
    const out = [];
    let top = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r?.compact && drawn.has(r.key)) out.push({ r, top, h: slots[i] });
      top += slots[i];
    }
    return out;
  }
  // The unpin buttons over the Pinned view's closed pins (pinButtonRows): each is the heading's
  // button (iconButton) with its own click, so a press unpins only on it, and the press and the
  // release both on it (gpui's click), and goes no further (stop_propagation): the list under
  // it neither selects nor opens the turn. It sits in a clear box the size of its row, which
  // tells the pane when the pointer comes onto the row and leaves it (pinHover). The pane draws
  // the button, in its box's colour, on the row the pointer is on and on the selected pin, from
  // its own state, not gpui's hover style, which a key hides while the pointer rests. (gpui's
  // hover callback reports false on the paint after a key; Herdr drops a false while the
  // pointer is still inside the element, so the row the pointer rests on keeps its button.)
  // Only a drawn button has the hover fill and the hand. Its press-down only notes whether it
  // was drawn in the frame the press landed on (unpinDown) and stops nothing, so a drag that
  // starts on it is not held and Herdr still focuses the pane. The click goes by that note: the
  // press-down puts gpui back in pointer mode and the window repaints before the release, and
  // after a key moved the rows (p, u) that repaint can bring the row under the pointer an
  // enter of its own. The layer is laid out as the list's items are: the reading column,
  // centred.
  pinButtons(t, btns) {
    // The row the pointer was on is gone from the layer, or the layer is: it is on no button.
    if (this.hoverPin && !btns.some((b) => b.r.key === this.hoverPin)) this.hoverPin = null;
    if (!btns.length) return [];
    const P = PIN_ROW;
    return [h_flex().id("th-unpins").absolute().top(0).left(0).size_full().justify_center()
      .child(div().w_full().max_w(this.width).h_full().relative()
        .children(btns.map(({ r, top, h }) => {
          const sel = this.sel === r.key;
          const drawn = sel || this.hoverPin === r.key;
          const tip = `Unpin #${this.no(r.turn)}${sel && this.quoteKey !== "p" ? " (p)" : ""}`;
          return div().id(`th-unpin-row-${r.pinNo}`).absolute().top(top).left(0).w_full().h(h)
            .text_color(drawn ? t.dim : CLEAR)
            .on_hover((on, cx) => this.pinHover(r.key, on, cx))
            .child(h_flex().absolute().top(0).bottom(0).right(P.UNPIN_R).items_center()
              .child(div().id(`th-unpin-${r.pinNo}`).flex_none().size(P.UNPIN).flex().items_center().justify_center().rounded(5)
                .when(drawn, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
                .tooltip(tip)
                .on_mouse_down("left", () => { this.unpinDown = { key: r.key, drawn }; })
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  const down = this.unpinDown?.key === r.key ? this.unpinDown : null;
                  this.unpinDown = null;
                  this.unpinButton(r.key, cx, Boolean(down?.drawn));
                })
                .child(svg(ICON("pin-off")).size(14))));
        })))];
  }
  // The pointer came onto a closed pin's row (on) or left it. Rows' enter and leave can come in
  // either order, so a leave clears only its own row. A redraw only on a change.
  pinHover(key, on, cx) {
    if (on ? this.hoverPin === key : this.hoverPin !== key) return;
    this.hoverPin = on ? key : null;
    cx.notify();
  }
  // A press on a pin's unpin button, or the header's (for the selected pin): the pin goes,
  // and the turn is neither selected nor opened. The notice offers undo (unpin). Nothing
  // while a card or sheet covers the list. Under the Turn card the press only closes it, as
  // a press anywhere outside it does (click()). A press on a button the pane did not draw
  // when the press went down (drawn, from pinButtons' press-down note: neither the selected
  // pin's nor the one on the row the pointer is on, as when a row moved under a pointer at
  // rest) selects that pin, as a press on its row would; selected, its button is drawn, so a
  // second press on the spot unpins it. The header's unpin is the selected pin's: drawn.
  unpinButton(key, cx, drawn = this.sel === key) {
    if (this.covered() || this.view !== "pinned") return;
    if (this.detailsOpen && Popup) { this.detailsOpen = false; cx.notify(); return; }
    if (!drawn) { this.sel = key; cx.notify(); return; }
    const p = this.pinnedList().find((x) => x.key === key);
    if (p) { this.unpin(p, cx); cx.notify(); }
  }

  // An outline row: "#12  8:43 AM  First line of the prompt  📌 2", one line at the reading
  // size, with the selected turn's fill. An agent's message leads with its sender's
  // icon and is muted; a stopped or failed turn leads with its icon; the running turn says
  // "now". Under 300 px the time gives way to the prompt.
  lineItem(t, r, _focusedPanel) {
    const { turn, key } = r;
    const sel = this.sel === key;
    const rt = this.rt();
    const pinNo = this.pinNumber(turn);
    const pinned = pinNo != null || this.isPinnedTurn(turn);
    const running = r.running && !this.turnStopped();
    const icon = turn.agent ? svg(ICON(senderIcon(turn.sender))).size(12).flex_none().text_color(this.agentColor(t))
      : turn.interrupted || this.failed(turn) ? this.statusIcon(t, turn) : null;
    return h_flex().w_full().h(outlineHeight(this.prefs.textSize)).relative().px(ROW.PAD_X).gap(8).items_center().min_w(0)
      .when(sel, (el) => el.bg(t.selected))
      .when(!sel && !this.covered(), (el) => el.hover((s) => s.bg(t.hover)))
      .child(div().flex_none().w(r.numW).text_size(11.5).font_family(this.mono()).text_color(sel ? t.muted : t.dim).child(`#${this.no(turn)}`))
      .when(!this.narrow(), (el) => el.child(div().flex_none().w(62).text_size(11.5).whitespace_nowrap().text_color(running ? t.working : t.dim).child(running ? "now" : fmtTime(turn.ts))))
      .when(Boolean(icon), (el) => el.child(icon))
      .child(h_flex().flex_1().min_w(0).text_size(turn.agent ? rt.small : rt.size).when(!turn.agent, (el) => el.font_medium())
        .child(this.hlLine(t, sel ? over(t.selected, t.background) : t.background, r.text || " ", turn.agent ? t.muted : t.foreground)))
      .when(pinned, (el) => el.child(h_flex().flex_none().gap(3).items_center().text_size(11.5).text_color(t.accent)
        .child(svg(ICON("pin")).size(11))
        .when(pinNo != null, (x) => x.child(String(pinNo)))));
  }

  // A collapsed row's reply start, drawn as Markdown at the reading size. Selectable like an
  // open reply: a drag selects, and only a click that does not move opens the turn (click).
  // Its tables may run wider than the reading line (tableBlock), each its own Markdown view.
  cmdBlock(md, id, extra = 0) {
    const sel = this.replySelectable();
    if (!(extra > 0)) return this.readBlock(div()).child(this.mdView(id, md, sel));
    const parts = splitTables(md);
    return this.readBlock(v_flex()).gap(this.paraGap()).children(parts.map((p, i) => p.table
      ? this.tableBlock(this.mdView(`${id}-t${i}`, p.text, sel), extra)
      : this.mdView(`${id}-p${i}`, p.text, sel)));
  }

  // Whether the turn's session has replies from more than one named agent (turn.by), counting
  // the person's own turns only: an agent message names its sender over its bubble.
  mixedAgents(turn) {
    if (turn.agent || !turn.by) return false;
    const s = this.sessions.find((x) => x.turns.includes(turn));
    if (!s) return false;
    for (const x of s.turns) if (!x.agent && x.by && x.by !== turn.by) return true;
    return false;
  }

  // How long a call took (callTime). Not for a subagent started in the background: its call
  // ends when it is launched, so the time is the launch, not the work.
  callTook(name, c, a = null) {
    // A subagent settled by its notification: the time it took, from the notification.
    if (a && a.st !== "running" && Number.isFinite(a.ms)) return callTime(null, null, a.ms);
    if (toolKind(name) === "agent" && /^Async agent launched/.test(String(c?.out ?? ""))) return "";
    return callTime(c?.inTs, c?.outTs, c?.ms);
  }
  // A subagent call's state from the session file (its launch result and task notification),
  // or null for another call, or one whose launch result is not read.
  agentOf(si, id, name) { return id && toolKind(name) === "agent" ? this.sessions[si]?.agents?.get(id) ?? null : null; }
  // A subagent with no notification yet is working only in the newest session while its
  // terminal has not ended; otherwise it has no result on record.
  agentWorks(si, a) { return a?.st === "running" && si === this.sessions.length - 1 && !this.res?.ended; }
  // A subagent group's states: working, back, failed, and stopped (or no result on record).
  agentCounts(r) {
    const c = { working: 0, done: 0, failed: 0, stopped: 0, known: 0 };
    if (!r.step.agent) return c;
    (r.step.ids ?? []).forEach((id, i) => {
      const a = this.agentOf(r.si, id, r.step.calls[i]);
      if (!a) return;
      c.known++;
      if (this.agentWorks(r.si, a)) c.working++;
      else if (a.st === "completed") c.done++;
      else if (a.st === "failed") c.failed++;
      else c.stopped++;
    });
    return c;
  }
  // A subagent's mark: the spinner while it works, a check once back, a red cross when it
  // failed, a grey dash when stopped or with no result.
  agentMark(t, si, a) {
    if (this.agentWorks(si, a)) return this.liveIcon(this.liveState(t), 12);
    const failed = a.st === "failed";
    return svg(ICON(a.st === "completed" ? "check" : failed ? "circle-x" : "minus")).size(12).flex_none().when(failed, (e) => e.text_color(t.blocked));
  }

  // Who replied: the name the harness records for the turn (OpenCode's agent) or the session
  // (Claude Code's agent name, a Codex subagent's nickname), else "Agent".
  agentName(turn) {
    if (turn.by) return turn.by;
    for (const s of this.sessions) if (holds(s, turn)) return s.agentName || "Agent";
    return "Agent";
  }

  // turn: a running turn, whose answer so far is not "No reply yet".
  liveState(t, turn = null) {
    if (this.turnStopped()) return { color: t.dim, label: turn && answered(turn) ? "Answered" : "No result", icon: "clock", spin: false, stopped: true };
    const status = this.status();
    if (status === "blocked") return { color: t.blocked, label: "Needs you", icon: "alert", spin: false };
    if (status === "working") return { color: t.working, label: "Working", icon: "spinner", spin: true };
    return { color: t.dim, label: turn && answered(turn) ? "Answered" : "No reply yet", icon: "clock", spin: false };
  }

  // What follows a running turn's state: its elapsed clock, or, for one that stopped, the
  // time of its last recorded activity.
  liveClock(st, turn) {
    if (!st.stopped) return turn.ts ? fmtClock(Date.now() - turn.ts) : "";
    const at = lastSeen(turn);
    return at == null ? "" : fmtTime(at);
  }

  liveIcon(st, size) {
    const icon = svg(ICON(st.icon)).size(size).flex_none().text_color(st.color);
    return st.spin ? icon.spin(900) : icon;
  }

  // Under a done turn while a background task has woken the agent: a quiet line with this
  // wake-up's own clock (from its notification), its tool calls and what it said last. The
  // reply above stays as it was.
  wakeRow(t, r) {
    const { turn, s } = r;
    const clock = s.followSince ? fmtClock(Date.now() - s.followSince) : null;
    const said = (turn.latest ?? "").replace(/\s+/g, " ").trim();
    return h_flex().h(WAKE_H).px(ROW.PAD_X).gap(6).items_center().min_w(0).text_size(12).text_color(t.dim)
      .child(svg(ICON("spinner")).size(12).flex_none().text_color(t.muted).spin(900))
      .child(div().flex_1().min_w(0).truncate()
        .child(["Updating", clock, turn.wakeTools ? plural(turn.wakeTools, "tool call") : null, said || null].filter(Boolean).join(" · ")));
  }

  // The live line of a running turn, where a finished turn has its line: its state, the
  // agent, its clock and tool calls so far, in the live colour, over a hairline.
  liveLine(t, turn, tokens = false) {
    const st = this.liveState(t, turn);
    const clock = this.liveClock(st, turn);
    const s = stats(turn);
    // "Working for 0:48 · 3 tool calls so far"; the other states keep their words.
    const state = st.label === "Working" && clock ? `Working for ${clock}` : [st.label, clock].filter(Boolean).join(" · ");
    const live = [this.mixedAgents(turn) ? this.agentName(turn) : null, state, `${plural(turn.tools, "tool call")}${st.stopped ? "" : " so far"}`, tokens && this.showTokens(s) && s.tokens > 0 ? `${fmtTokens(s.tokens)} tokens` : null].filter(Boolean).join(" · ");
    return v_flex().h(ROW.LINE).w_full().max_w(this.prose()).min_w(0).border_b_1().border_color(t.border)
      .child(h_flex().h(17).gap(6).items_center().min_w(0)
        .child(this.liveIcon(st, 13))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(st.color).child(live)));
  }

  // The running turn when it is not selected: the message, the strip under it, the live
  // line, then where the reply will be.
  workingRow(t, r, focusedPanel) {
    const { turn, key } = r;
    const sel = this.sel === key;
    const sh = r.shape;
    const tokens = this.showTokens(stats(turn)) && stats(turn).tokens > 0 ? `${fmtTokens(stats(turn).tokens)}${this.narrow() ? "" : " tokens"}` : null;
    const none = answered(turn) ? null : "no reply yet";
    const bt = this.bubbleLook(t, turn.agent).theme;
    // A task notification's turn: its quiet line, and no bubble (noticeCut).
    if (noticeTurn(turn)) return this.rowFrame(t, sel, focusedPanel, true, [this.quietLine(t, turn), this.liveLine(t, turn), this.statsLine(t, [tokens, none].filter(Boolean).join(" · "))], ROW.PAD_T);
    return this.rowFrame(t, sel, focusedPanel, true, [
      ...(!r.split && turn.agent ? [this.senderLine(t, turn)] : []),
      this.youGroup(t, turn, key, sel, [this.bubble(t, turn, [this.promptBlock(bt, this.bubbleLook(t, turn.agent).under, turn, sh, false, key), ...(sh.pMore ? [this.moreLine(bt)] : [])], sh.bubbleW)]),
      this.liveLine(t, turn),
      this.statsLine(t, [tokens, none].filter(Boolean).join(" · ")),
    ], r.split ? ROW.GAP : ROW.PAD_T);
  }

  // A running turn's sender (an agent's) and its pasted images' tiles, over the rest of its
  // row. A click on a tile opens the message's images full window.
  workingTop(t, r, focusedPanel) {
    const { turn } = r;
    const sel = this.sel === r.turnKey;
    return this.rowFrame(t, sel, focusedPanel, true, [
      ...(turn.agent ? [this.senderLine(t, turn)] : []),
      this.thumbStrip(t, turn, r.turnKey),
    ], ROW.PAD_T, 0);
  }

  // The running turn when selected: the message in full (up to 6 lines), the strip under
  // it, the live line with its tokens, and a note on where the reply will appear. Every line
  // has a fixed height, so the drawn height is the estimate (F3).
  // The selected running turn. Its message is drawn as an open turn's YOU part (workYou):
  // whole, as Markdown, every paragraph, with each quote in full behind its bar and an
  // agent's name inside its bubble. It used to be the closed row's lines, which ran the
  // paragraphs together and cut a long quote.
  workingItem(t, r) {
    const { turn, key } = r;
    const g = this.workingGeom(turn, r.shape);
    const notice = noticeTurn(turn);
    return this.rowFrame(t, true, this.h.is_focused(), true, [
      ...(notice ? [this.quietLine(t, turn)] : [this.partContent(t, this.workYou(r), false), this.youStrip(t, turn, key, true)]),
      this.liveLine(t, turn, true),
      div().h(g.note * NOTE_LINE).overflow_hidden().text_size(12).line_height(`${NOTE_LINE}px`).text_color(t.dim).child(g.noteText),
    ], r.split ? ROW.GAP : ROW.PAD_T);
  }
  // sh: the row's shape, whose prompt lines the card draws; without one, the prompt's first
  // lines as plain text.
  // Whether there is a sign that the newest turn, open in the transcript, stopped with no end
  // written. No working status is not one: an agent that reports none (every one but Claude
  // Code) never has it, a terminal's status may not have reached the pane, and Herdr's status
  // turns to working a moment after the prompt is in the transcript. The signs: the pane does
  // not follow the terminal's own session, the agent's process has ended, or a status that
  // says the agent is not at work while the transcript has been still for STOP_QUIET_MS (as
  // this pane saw it: since it first showed the session, or the session last changed).
  turnStopped() {
    if (!this.followsTerminal() || this.res.ended != null) return true;
    return this.stopSignNow();
  }
  // Whether the session shown is the terminal's own: found, not guessed from the folder, and
  // not a transcript opened with no terminal.
  followsTerminal() { return this.res.kind === "found" && !this.res.guess && Boolean(this.terminal); }
  // Herdr's status as a sign that the newest turn stopped (core/ledger.js stopSign): a status
  // that says the agent is not at work with the transcript still for STOP_QUIET_MS. Still
  // since its newest line's own time when the pane first shows the session (a session killed
  // mid-turn and opened later is not called running for a while), and since the pane last saw
  // it change after that (the pane's own clock: another machine's can differ).
  stopSignNow() {
    const s = this.current();
    const mark = s ? `${s.id}.${s.version}.${s.loaded ? 1 : 0}` : "";
    const was = this.quiet;
    if (was?.mark !== mark) {
      const now = Date.now();
      // A change the pane watched (the session read to its end before and now): still since now.
      // Otherwise (first shown, or being read) since its newest line's own time.
      const watched = Boolean(was && was.s === s && was.read && s?.loaded);
      const first = watched ? null : lastSeen(s?.turns[s.turns.length - 1] ?? null);
      this.quiet = { s, read: Boolean(s?.loaded), mark, at: first == null ? now : Math.min(now, first) };
    }
    return stopSign({ status: this.status(), quiet: Date.now() - this.quiet.at, after: this.quietMs ?? STOP_QUIET_MS });
  }

  workingGeom(turn, sh = null) {
    const prompt = clipPrompt(turn.prompt, PROMPT_LINES, this.perLine(), PROMPT_CHARS).text;
    const tw = bubbleMax(this.width, this.prefs.textSize, this.chars()) - 2 * ROW.BUBBLE_PX;
    const lines = sh ? Math.max(1, sh.p) : Math.max(1, Math.min(6, this.wrapped(prompt, tw, this.charW(YOU_CHAR))));
    const promptH = lines * this.rt().line + (sh?.pMore ? ROW.MORE : 0);
    const stopped = this.turnStopped();
    const st = stopped ? null : this.status();
    const noteText = answered(turn) ? `${this.agent().short} has answered${st === "blocked" ? " and is waiting for you in the terminal." : st === "working" ? " and is still working." : !stopped ? ". This turn has not ended yet." : ". This turn may have been stopped."}`
      : st === "blocked" ? `${this.agent().short} is waiting for you in the terminal.`
      : !stopped ? `No final reply yet. It appears here when ${this.agent().short} finishes this turn.`
        : "This turn has no final reply yet. It may have been stopped.";
    const note = this.wrapped(noteText, this.inner(), 6.0);
    return { prompt, lines, promptH, note, noteText };
  }

  // A day: its name, date and shown turns centred between two hairlines, 10 px below the
  // exchange above.
  // A day band: lines either side of a filled pill, "Today" in the text colour and the date
  // and count in muted, so a new day shows while scrolling and stays quieter than a message.
  dayItem(t, r) {
    return v_flex().pt(10).pb(6)
      .child(h_flex().h(30).px(16).gap(10).items_center()
        .child(div().flex_1().h(1).bg(t.border))
        .child(this.dayPill(t, r))
        .child(div().flex_1().h(1).bg(t.border)));
  }
  // The Pinned view's day header: the day pill made compact for the narrow column, with no
  // turn count (the pins under it are not all of that day's turns).
  pinDayItem(t, r) {
    return h_flex().h(PDAY_H).px(12).pt(4).gap(8).items_center()
      .child(div().flex_1().h(1).bg(t.border))
      .child(h_flex().flex_none().h(20).px(8).gap(5).items_center().rounded(10).bg(this.band(t)).border_1().border_color(t.border).text_size(11.5)
        .child(div().font_semibold().text_color(t.foreground).child(r.name))
        .when(Boolean(r.date), (el) => el.child(div().text_color(t.muted).child(`· ${r.date}`))))
      .child(div().flex_1().h(1).bg(t.border));
  }
  // bandFill searches a mix, so it is kept per theme.
  band(t) {
    const k = `${t.background}|${t.foreground}|${t.raised}|${t.selected}`;
    if (this.bandKey !== k) { this.bandKey = k; this.bandVal = bandFill(t); }
    return this.bandVal;
  }
  dayPill(t, r) {
    return h_flex().flex_none().h(24).px(10).gap(6).items_center().rounded(12).bg(this.band(t)).border_1().border_color(t.border).text_size(12)
      .child(div().font_semibold().text_color(t.foreground).child(r.name))
      .when(Boolean(r.date), (el) => el.child(div().text_color(t.muted).child(`· ${r.date}`)))
      .child(div().text_color(t.muted).child(`· ${plural(r.count, "turn")}`));
  }

  // The day the top of the pane is in, kept at the top of the list while its band is
  // scrolled away (the list item at the top comes from the list's own drawing, topKey). The
  // drawing pass may not redraw the pane, so stickyDue asks the 120 ms timer to.
  stickyDay() {
    const rows = this.rowsMemo ?? [];
    if (this.dayOfRows !== rows) {
      this.dayOfRows = rows;
      this.dayOf = new Map();
      // A window (or a cut) that starts partway through a day has no band for its first rows:
      // their day is the last band above them in the base rows, looked for once for those rows
      // and that start (a one-day session can have thousands of rows above it).
      let day = null;
      const base = this.baseRows ?? [];
      const head = rows.find((r) => this.baseIndex?.has(r.key));
      if (head && rows !== base) {
        const at = this.baseIndex.get(head.key);
        const idx = this.bandAbove(base, at);
        this.dayAbove = { base, ver: this.baseVer ?? 0, at, idx };
        day = idx >= 0 ? base[idx] : null;
      }
      for (const r of rows) {
        if (r.kind === "day") day = r;
        this.dayOf.set(r.key, day);
      }
    }
    const top = this.topKey;
    const day = top ? this.dayOf.get(top) : null;
    // Not while the band itself is at the top of the list, right under the strip.
    return day && day.key !== top ? day : null;
  }
  // The place of the last day band at or above row at of the base rows, -1 for none. Carried
  // from the last one found (dayAbove) over the rows' changes since (rowsSince) where it can
  // be, by place, as the band's row may be built again: then only the rows between the old
  // and the new place are walked, and none for a change below the window's start.
  bandAbove(base, at) {
    const walk = (hi, lo) => { for (let i = hi; i >= lo; i--) if (base[i].kind === "day") return i; return -1; };
    const m = this.dayAbove;
    const c = m ? this.rowsSince(m.base, m.ver) : null;
    if (!c) return walk(at, 0);
    let from;
    let idx;
    if (at <= c.K && m.at <= c.K) { from = m.at; idx = m.idx; }
    else if (at >= c.end && m.at + c.d >= c.end) {
      from = m.at + c.d;
      // The band before the change, in it, or after it (moved on with the rows there).
      if (m.idx >= c.end - c.d) idx = m.idx + c.d;
      else { idx = walk(c.end - 1, c.K); if (idx < 0) idx = m.idx < c.K ? m.idx : walk(c.K - 1, 0); }
    } else return walk(at, 0);
    if (at >= from) { const k = walk(at, from + 1); return k >= 0 ? k : idx; }
    return idx <= at ? idx : walk(at, 0);
  }
  hasDayStrip(rows) { return rows.some((r) => r.kind === "day"); }
  noteTopDay() {
    const k = this.stickyDay()?.key ?? null;
    if (k !== this.stickyShown) this.stickyDue = true;
  }

  dividerItem(t, r) {
    return h_flex().px(16).py(8).gap(8).items_center()
      .child(svg(ICON(r.s.clearAt && r.s.reason !== "back" ? "eraser" : "messages")).size(13).flex_none().text_color(t.dim))
      .child(div().flex_none().text_size(11.5).text_color(t.muted).child(dividerLabel(r.s)))
      .child(div().flex_1().h(1).bg(t.border));
  }

  // The line a return to a pin puts over a place further down the turn: the prompt and the
  // start of the reply are above it. A click shows the turn from its head. It carries the
  // turn's fill when selected.
  resumeItem(t, r, size) {
    const sel = this.sel === r.key.slice("resume:".length);
    return v_flex().h(size).w_full().relative().justify_center().px(ROW.PAD_X)
      .when(sel, (el) => el.bg(t.selected))
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.accent).min_w(0)
        .child(svg(ICON("chevron-up")).size(12).flex_none())
        .child(div().min_w(0).truncate().child(`#${this.no(r.turn)} starts above · show the prompt`)));
  }

  // One slice of an open turn: exactly its slot's height, 16 px in from each side like a
  // closed exchange. The first part has the 8 px top padding and the last the 10 px bottom
  // padding, with no seam between them. A table's part does not clip: its table may run
  // past the column (tableBlock), into its row's slot, which is wider by as much and clips.
  cardPart(t, r, size) {
    const box = v_flex().h(size).w_full().relative();
    return (r.table ? box : box.overflow_hidden()).px(ROW.PAD_X)
      .when(r.part === "top", (el) => el.pt(ROW.PAD_T))
      .when(r.part === "bottom", (el) => el.pb(ROW.PAD_B))
      .child(this.partContent(t, r, false));
  }

  // What a card part shows. probe: drawn in the hidden probe (own TextView ids, no scroll,
  // no fixed heights, no editors); the collapsed LATEST UPDATE is then its text alone.
  partContent(t, r, probe) {
    const { turn } = r;
    const tkey = r.kind === "head" ? r.key : r.key.split(":").slice(1, 3).join(":");
    const tv = (id) => (probe ? `th-probe-${id}` : id);
    const mono = this.mono();
    switch (r.kind) {
      case "head":
        // The top of an open turn: its padding alone. The number, time and pin are in the
        // strip under the message (ustrip), and Show less, Collapse or Esc close it.
        return div();
      case "you": {
        const y = this.youMd(r);
        const { style, theme: bt, under } = this.bubbleLook(t, turn.agent);
        const c = { text: y.text, more: y.more };
        // A prompt taller than YOU_MAX shows its first YOU_MAX px, cut, and Show all; the
        // bubble is one list item, so a press on it opens the rest (click, "you"). Nothing in
        // it scrolls. Opened, it is drawn at its own height (measured), with Show less.
        const clipped = !r.full && c.more > 0;
        const longLine = y.long && !clipped;
        const canLess = !longLine && r.less && this.youClip(turn).more > 0;
        // Markdown through TextView (quotes, code and link rules drawn the way the reply is),
        // or with a filter that matches the prompt, the matches marked and each quote run
        // behind the same bar. A pasted block: the quiet label, then its body in the mono
        // face, one block, the wrapper gone.
        const text = y.plain
          ? v_flex().gap(6).children(y.parts.map((p) => p.quote
            ? div().relative().pl(QUOTE_INSET).child(div().absolute().left(0).top(2).bottom(2).w(2).rounded(1).bg(turn.agent ? bt.dim : alpha(bt.foreground, 0.28)))
              .child(this.hlBlock(bt, under, p.draw, bt.muted, p.rows))
            : p.paste
              ? v_flex().min_w(0).child(div().text_size(12.5).text_color(bt.muted).child(pasteLabel(p.lines.length)))
                .child(div().min_w(0).font_family(mono).text_size(12.5).text_color(bt.muted).child(this.hlBlock(bt, under, p.draw, bt.muted, p.rows)))
              : this.hlBlock(bt, under, p.draw, bt.foreground, p.rows)).concat(y.cut
            ? [div().text_size(11.5).italic().text_color(bt.dim).child(`… ${y.cut.toLocaleString()} more characters not shown`)] : []))
          : this.mdView(tv(`th-you-${r.key}`), y.md, this.replySelectable());
        const cmd = commandParts(turn);
        const ac = style.outline ? this.agentColor(t) : bt.foreground;
        const box = y.capped ? div().h(YOU_MAX).overflow_hidden() : div();
        // The message in its bubble, on the right (an agent's outlined, on the left, under its
        // sender), as wide as its widest line.
        const agent = turn.agent;
        const inset = this.edgeInset(turn, style);
        const bubbleRow = h_flex().w_full().when(!agent, (el) => el.justify_end())
          .child(this.bubbleEdge(this.readFont(v_flex().flex_none().w(y.bw).px(ROW.BUBBLE_PX - inset).py(8 - inset).gap(4)).bg(style.fill), t, turn, style)
            .when(!agent, (el) => el.rounded_tl(14).rounded_tr(14).rounded_bl(14).rounded_br(4))
            .when(agent, (el) => el.rounded_tl(4).rounded_tr(14).rounded_bl(14).rounded_br(14))
            .when(agent, (el) => el.child(h_flex().gap(5).items_center().min_w(0).text_size(11.5)
              .child(svg(ICON(senderIcon(turn.sender))).size(11).flex_none().text_color(ac))
              .child(this.labelView(this.youParts(turn), ac, null))))
            .when(Boolean(cmd), (el) => el.child(h_flex().h(this.rt().line).child(this.chip(bt, under, middle(cmd.name, Math.floor((y.bw - 32) / ROW.CHIP_CHAR)), y.bw - 20, !cmd.args))))
            .when(Boolean(c.text), (el) => el.child(box.text_size(this.rt().size).line_height(`${this.rt().line}px`).text_color(bt.foreground).child(text)))
            .when(c.more > 0, (el) => el.child(h_flex().h(18).gap(4).items_center().text_size(12).text_color(bt.accent)
              .child(`Show all · ${plural(c.more, "more line")}`).child(svg(ICON("chevron-down")).size(12))))
            .when(longLine, (el) => el.child(h_flex().h(18).gap(4).items_center().text_size(12).text_color(bt.accent)
              .child(y.capped ? "Show all" : "Show less").child(svg(ICON(y.capped ? "chevron-down" : "chevron-up")).size(12))))
            .when(canLess, (el) => el.child(h_flex().h(18).gap(4).items_center().text_size(12).text_color(bt.accent)
              .child("Show less").child(svg(ICON("chevron-up")).size(12)))));
        if (!y.linkMd) return bubbleRow;
        // Under a coloured bubble, the links its rules made, as wide as the bubble and on its
        // side, in the theme's text and link colours (issue 116).
        return v_flex().w_full().child(bubbleRow)
          .child(h_flex().w_full().pt(YOU_LINK_GAP).when(!agent, (el) => el.justify_end())
            .child(div().flex_none().w(y.bw).px(ROW.BUBBLE_PX).text_size(12).line_height(`${YOU_LINK_LINE}px`)
              .child(this.mdView(tv(`th-ylk-${r.key}`), y.linkMd, false))));
      }
      case "ustrip": return this.reveal(t, div().id(`ush:${tkey}`).pt(ROW.GAP)).child(this.youStrip(t, turn, tkey, this.sel === tkey, "all"));
      case "rhead":
        // Under the message, before the reply: the line ("Worked for 2m 31s"), then what the
        // reply does not show, wrapping ("🔔 144 background updates · 🤖 shared with agent
        // message #4").
        return v_flex().pt(ROW.GAP)
          .child(this.workLine(t, turn, this.pinNumber(turn), this.lineIsOpen(tkey, false), this.lineIcon(t, r.key, tkey, probe)))
          .when(this.captionParts(turn).length > 0, (el) => el.child(h_flex().mt(6).gap_x(6).flex_wrap().items_center().text_size(11.5).text_color(t.dim)
            .children(this.captionParts(turn).map(([icon, text], i) => h_flex().h(18).gap(4).items_center()
              .when(i > 0, (el) => el.child(div().child("·")))
              .child(svg(ICON(icon)).size(11).flex_none()).child(text)))));
      case "lhead":
        return h_flex().mt(14).gap(6).items_center().text_size(10.5)
          .child(div().font_semibold().text_color(this.labelInk(t, t.background)).child("LATEST UPDATE"))
          .child(h_flex().gap(4).items_center().text_size(11.5).text_color(t.dim).min_w(0)
            .child(div().child("·")).child(svg(ICON("bell")).size(11).flex_none())
            .child(div().min_w(0).truncate().child(`after ${plural(turn.followups, "background update")}`)));
      case "latest": {
        if (r.md) return v_flex().mt(6)
          .child(this.readBlock(div()).child(this.mdView(tv(`th-lmd-${r.key}`), r.md, this.replySelectable())))
          .when(r.left > 0, (el) => el.child(div().h(LATEST_NOTE).flex().items_center().text_size(11.5).italic().text_color(t.dim).child(`… ${r.left.toLocaleString()} more characters not shown`)))
          .when(!r.whole, (el) => el.child(div().h(22).flex().items_center().text_size(12).text_color(t.accent).child("Show less")));
        // One block that gpui wraps at the card's width, 21 px a line, in a box that shows
        // whole lines up to LATEST_LINES (C5).
        const block = this.readBlock(div()).text_color(t.foreground).child(r.text);
        if (probe) return block;
        return v_flex().mt(6)
          .child(div().h(this.latestBox(r)).overflow_hidden().child(block))
          .when(this.latestCut(r), (el) => el.child(div().h(22).flex().items_center().text_size(12).text_color(t.accent).child("Show all")));
      }
      case "noreply":
        // A link: the list's own item click (click, "nr") goes to the answer, since a list
        // item can register no handler of its own.
        if ((turn.answeredIn || turn.answeredBy) && !probe) {
          return div().mt(6).text_size(12.5).text_color(t.accent).cursor_pointer().child(this.noReplyText(turn));
        }
        return div().mt(6).text_size(12.5).text_color(t.dim).child(this.noReplyText(turn));
      case "cmd":
        return this.cmdBlock(r.md, tv(`th-cmd-${r.key}`), this.tableExtra(r));
      case "md":
        // The reply at its own height: no scroll inside the card, so its start never scrolls
        // out of view and its end is never cut (C3).
        // A block Herdr drew at no height (mdBroken) shows as plain text with a note, so a
        // reply never vanishes.
        if (this.mdBroken?.has(r.key)) return v_flex().mt(r.gap ?? 6).gap(4)
          .child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.warning ?? t.dim)
            .child(svg(ICON("alert")).size(12).flex_none())
            .child(div().min_w(0).child("Herdr could not draw this part as Markdown, so it shows as plain text.")))
          .child(this.readBlock(div()).text_color(t.foreground).child(r.src ?? r.md));
        return this.readBlock(div().mt(r.gap ?? 6))
          .child(this.tableBlock(this.mdView(tv(`th-md-${r.key}`), r.md, this.replySelectable()), this.tableExtra(r)));
      case "seltext": {
        const st = this.selEditor?.st;
        return v_flex().mt(6)
          .child(h_flex().h(22).gap(5).items_center().text_size(11.5).text_color(t.dim).min_w(0)
            .child(svg(ICON("text-cursor")).size(12).flex_none())
            .child(div().min_w(0).truncate().child(this.selectHint())))
          // An accent border says the reply is in Select view.
          .child(div().h(r.boxH).rounded(7).border_1().border_color(t.accent).bg(t.background).overflow_hidden()
            .child(st ? Editor.new(st).size_full().px(6).py(6) : div()));
      }
      case "codehead": {
        const copied = this.copied?.id === `code:${r.key.slice(3)}`;
        return (h_flex().mt(8).h(28).pl(10).pr(4).gap(6).items_center().rounded_t(7).bg(t.chrome).border_1().border_color(t.border)
          // The fence's language when it names one; no label otherwise.
          .child(div().flex_1().text_size(11.5).font_family(mono).text_color(t.dim).child(r.seg.lang || ""))
          .child(h_flex().h(22).px(7).gap(5).items_center().rounded(5).text_size(11.5)
            .text_color(copied ? t.ansi2 : t.muted).when(copied, (el) => el.bg(alpha(t.ansi2, 0.13)))
            .child(svg(ICON(copied ? "check" : "copy")).size(12)).child(copied ? "Copied" : "Copy")));
      }
      case "code": {
        // The editor is as tall as all its rows, inside a box that shows r.shown of them, so it
        // has nothing to scroll and the wheel moves the list. The clip ends at the last shown
        // row (the editor's text starts 6 px down), so no part of the next row shows under it.
        const st = this.code.get(`${tkey}:${r.i}`)?.st;
        return div().h(this.codeBoxH(r)).rounded_b(7).overflow_hidden().border_1().border_t(0).border_color(t.border).bg(t.background)
          .text_size(12).line_height(`${CODE_LINE}px`)
          .child(div().w_full().h(r.shown * CODE_LINE + 6).overflow_hidden()
            .child(div().w_full().flex_none().h(r.rows * CODE_LINE + 16)
              .child(st ? Editor.new(st).size_full().py(6) : this.plainCode(t, `th-code-${r.key}`, r.seg.text, mono))));
      }
      case "codeall": return this.showAllRow(t, r.all ? "Show less" : `Show all · ${plural(r.left, "more row")}`, r.all ? "chevron-up" : "chevron-down");
      case "mview": return this.showAllRow(t, "View diagram", "panel-right");
      case "fold":
        // Quiet: no border or fill, so it reads as the end of the reply, not a button to find.
        return v_flex().mt(8)
          .when(r.left > 0, (el) => el.child(div().h(18).text_size(11.5).line_height("18px").truncate().text_color(t.dim)
            .child(`${r.left.toLocaleString()} more characters are left out here. c copies the whole reply.`)))
          .when(!r.bare, (el) => el.child(h_flex().h(26).gap(5).items_center().text_size(12).text_color(t.dim)
            .child(svg(ICON("chevron-up")).size(12)).child("Collapse").child(div().text_size(11).font_family(mono).child("Esc"))));
      case "imgs": return v_flex().pt(8).child(this.thumbStrip(t, turn, tkey));
      case "itext":
        // The agent's interim text, as Markdown at the reading size, between step groups.
        return this.readBlock(div().mt(6)).child(this.mdView(tv(`th-it-${r.key}`), r.md, this.replySelectable()));
      case "grp": {
        // A step group's line: the tool icon until its calls are read, then a check, or a red
        // mark and how many failed; the spinner while it runs (with what runs now, once read);
        // and a chevron.
        const open = r.open;
        const g = this.groupInfo(r);
        // Subagents: present tense and the spinner while any works, after the reply too, and
        // how many work and how many failed; a check once all are back.
        const ag = this.agentCounts(r);
        const going = r.now || ag.working > 0;
        const failed = Math.max(g.failed, ag.failed);
        const back = ag.known > 0 && ag.known === r.step.count && !ag.working && !ag.stopped;
        return h_flex().mt(STEP_GAP).h(GROUP_H).gap(6).items_center().min_w(0).max_w(this.prose()).text_size(12.5).text_color(going ? t.dim : t.muted)
          .child(going ? this.liveIcon(this.liveState(t), 12)
            : svg(ICON(failed ? "circle-x" : g.known || back ? "check" : r.step.agent ? "bot" : "wrench")).size(12).flex_none().text_color(failed ? t.blocked : t.dim))
          .child(div().flex_none().child(groupText(r.step.calls, r.step.count, going)))
          .when(ag.working > 0, (e) => e.child(div().flex_none().child(`· ${ag.working} working`)))
          .when(failed > 0, (e) => e.child(div().flex_none().text_color(t.blocked).child(`· ${failed} failed`)))
          .when(Boolean(g.current), (e) => e.child(div().min_w(0).truncate().font_family(mono).text_size(11.5).text_color(t.dim).child(g.current)))
          .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim));
      }
      case "call": {
        // One call in an open group: its kind's icon, then what it ran or read once calls.sh
        // has read it (the tool's name until then), how long it took, and a chevron for its
        // output (level 3). A failed call's icon is red. A group of one is this row alone.
        if (r.more) {
          return h_flex().h(CALL_H).pl(18).gap(6).items_center().min_w(0).max_w(this.prose()).text_size(12).text_color(t.dim)
            .child(svg(ICON("plus")).size(12).flex_none()).child(div().min_w(0).truncate().child(`${r.more} more calls`));
        }
        const { c, a, time, pill, text, rows } = this.callShape(r);
        const open = this.callOpen.has(`${tkey}:${r.gi}:${r.ci}`);
        const icon = r.now && !a ? this.liveIcon(this.liveState(t), 12)
          : a ? this.agentMark(t, r.si, a)
            : svg(ICON(c?.err ? "circle-x" : KIND_ICON[toolKind(r.name)])).size(12).flex_none().when(Boolean(c?.err), (e) => e.text_color(t.blocked));
        // What it ran wraps (at most CALL_LINES lines, then an ellipsis); the icon, the model,
        // the time and the chevron stay level with its first line.
        const lead = r.one ? GROUP_H : CALL_H;
        const cell = (el) => div().flex_none().h(lead).flex().items_center().child(el);
        const extra = (rows - 1) * CALL_LINE;
        return h_flex().when(r.one, (e) => e.mt(STEP_GAP).h(GROUP_H + extra)).when(!r.one, (e) => e.h(CALL_H + extra).pl(18))
          .gap(6).items_start().min_w(0).max_w(this.prose()).text_size(12).text_color(t.dim)
          .child(cell(icon))
          .child(div().flex_1().min_w(0).pt((lead - CALL_LINE) / 2).line_height(`${CALL_LINE}px`).font_family(mono).text_color(c?.input != null ? t.muted : t.dim).child(text))
          .when(Boolean(pill), (e) => e.child(cell(div().h(16).px(5).rounded(4).bg(alpha(t.foreground, 0.08)).text_size(10.5).line_height("16px").child(pill))))
          .when(Boolean(time), (e) => e.child(cell(div().text_size(11).child(time))))
          .when(Boolean(r.id), (e) => e.child(cell(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12))));
      }
      case "cout": {
        // A call's output (level 3): mono lines, not wrapped, in a box OUT.SHOW lines tall that
        // scrolls down and sideways inside, holding up to OUT.MAX lines. JSON, a diff or a read
        // file with a known extension is shown in a read-only editor that colours it
        // (outLang); the editor is made between frames, so the first frame shows plain lines.
        const lines = r.box.lines;
        const note = r.going ? "Running…" : r.st === "wait" ? "Reading…" : r.st === "err" ? "Could not read this call" : r.st === "none" ? "Not in the transcript" : "No output";
        // The lines wrap, at their full height inside a box r.shown rows tall, so nothing in it
        // scrolls and the wheel moves the list.
        const ed = probe ? null : this.outEditorFor(r);
        const inner = !lines.length ? div().h(OUT.LINE).line_height(`${OUT.LINE}px`).text_color(t.dim).child(note)
          : ed ? Editor.new(ed).size_full()
            : v_flex().w_full()
              .children(lines.map((l) => div().w_full().min_h(OUT.LINE).line_height(`${OUT.LINE}px`).font_family(mono).text_color(t.muted).child(this.short(l) || " ")));
        return v_flex().pl(18).pt(2).pb(2).min_w(0).max_w(this.prose())
          .child(v_flex().px(10).py(OUT.PAD).rounded(6).border_1().border_color(t.border).bg(t.background).min_w(0).overflow_hidden().text_size(11.5)
            .child(div().w_full().min_w(0).h(Math.max(1, r.shown) * OUT.LINE).overflow_hidden()
              .child(div().w_full().flex_none().h(Math.max(1, r.rows) * OUT.LINE).child(inner))));
      }
      case "oall": return div().pl(18).child(this.showAllRow(t, r.view ? (r.total > 1 ? `Open all ${r.total.toLocaleString()} lines in a viewer` : "Open the line in a viewer") : r.all ? "Show less" : `Show all · ${plural(r.left, "more row")}`,
        r.view ? "panel-right" : r.all ? "chevron-up" : "chevron-down"));
      case "wspin":
        return h_flex().mt(STEP_GAP).h(GROUP_H).gap(6).items_center().text_size(12.5).text_color(t.working)
          .child(this.liveIcon(this.liveState(t), 12)).child("Working…");
      case "copy": return this.reveal(t, div().id(`cph:${tkey}`).pt(ROW.GAP)).child(this.actsStrip(t, turn, tkey, this.sel === tkey || this.hot === `acts:${tkey}`, true));
    }
    return div();
  }

  // The colour of the card's caps labels (FINAL REPLY, LATEST UPDATE, YOU) and counts line
  // on bg (ui.js cardLabelColor): muted, or foreground where muted reads under 4.5:1.
  labelInk(t, bg = t.raised) {
    const k = `${t.muted}|${t.foreground}|${bg}`;
    if (this.inkKey !== k) { this.inkKey = k; this.inkMemo = cardLabelColor(t, bg); }
    return this.inkMemo;
  }

  // Whether the quote key can act on this pane at all: a pane shows its terminal, here or on
  // another machine (the rest is checked at the press).
  quotable() { return Boolean(this.pane()); }

  // The Select view's hint line.
  selectHint() {
    if (this.canReadHighlight()) return this.narrow() ? `${this.quoteKey} quotes the highlight · s returns` : `Select text, then ${this.quoteKey} quotes it · s or Esc returns`;
    return this.narrow() ? `⌘C, then ${this.quoteKey} quotes it · s returns` : `Select text, ⌘C, then ${this.quoteKey} quotes it · s or Esc returns`;
  }
  // Whether Select view's editor tells its highlight (EditorState.selected_range, Herdr 0.1.16):
  // before that a mod could not read it, and ⌘C put it on the clipboard for q.
  canReadHighlight() { return typeof this.selEditor?.st?.selected_range === "function"; }
  // The text highlighted in Select view's editor: "" when nothing is, null when the editor
  // cannot say. Its offsets are UTF-16, as slice() takes them, into the text it was given.
  highlight() {
    if (!this.canReadHighlight()) return null;
    try {
      const r = this.selEditor.st.selected_range();
      const text = this.selEditor.text.slice(0, SELECT_CHARS);
      const a = Math.max(0, Math.min(r?.start ?? 0, r?.end ?? 0));
      const b = Math.min(text.length, Math.max(r?.start ?? 0, r?.end ?? 0));
      return b > a ? text.slice(a, b) : "";
    } catch {
      return null;
    }
  }

  // The settings panel's line on the keys the file sets by hand.
  settingsLine() {
    const bad = (this.linkCount ?? 0) - this.links.length;
    const sn = this.senderCount ?? 0;
    const sbad = (this.senderList ?? []).filter((r) => r.why).length;
    return `Link rules · ${this.linkCount ?? 0}${bad > 0 ? ` (${bad} not working)` : ""}${sn ? ` · Sender rules · ${sn}${sbad > 0 ? ` (${sbad} not working)` : ""}` : ""} · Quote key · ${this.quoteKey}`;
  }

  // Which sender rule made a typed prompt an agent message, for the tooltip on its sender:
  // "Typed into the terminal. Sender rule 2 · Hourly report named its sender.", or null for
  // every other turn. Both the number and the name, since the number changes when rules move.
  ruleTip(turn) {
    const r = turn?.sender?.rule;
    if (r == null) return null;
    const name = turn.sender.ruleLabel ? ` · ${turn.sender.ruleLabel}` : "";
    return `Typed into the terminal. Sender rule ${r}${name} named its sender.`;
  }

  // Key hints that apply now, on one row: [key, label]. The most-used keys (move, open,
  // copy, quote, filter, pin) and "? keys", which opens the sheet with every key; what does
  // not fit the pane's width gives way from the right, "? keys" last (ui.js fitHints). In
  // Select view: how to select, copy, quote and go back.
  footerHints() {
    if (this.traj) {
      const detail = this.trajShape(false).side !== "none" ? [["↵", "detail"]] : [];
      // A call's detail: its tabs and the viewer.
      if (this.detailOpen() && this.dwant) detail.push(...(this.detailTabs() ? [["[ ]", "tab"]] : []), ["o", "viewer"]);
      return fitHints([["↑↓", "move"], ...detail, ["f", "next failure"], ["m", "user message"], ["y", "chat"], ["?", "keys"]], this.pw());
    }
    const narrow = this.narrow();
    if (this.selecting) return narrow ? [["⌘C", "copy"], [this.quoteKey, "quote"], ["Esc", "back"]]
      : [["drag", "select"], ["⌘C", "copy"], ...(this.quotable() ? [[this.quoteKey, "quote"]] : []), ["Esc", "back"]];
    const quote = this.quotable() ? [[this.quoteKey, "quote"]] : [];
    const pin = this.quoteKey !== "p";
    const pinHint = pin ? [["p", this.sel && this.isPinned(this.sel) ? "unpin" : "pin"]] : [];
    // The outline: move, open the turn, back to the list, then search and pin.
    if (this.outlined()) return fitHints([["↑↓", "move"], ["↵", "open"], ["Esc", "list"], ["/", "filter"], ...pinHint, ["?", "keys"]], this.pw());
    // The Pinned column has no outline; in the list the outline's hint gives way first.
    const out = this.view === "pinned"
      ? [["↑↓", "next pin"], ["↵", "open"], ["c", "copy"], ...quote, ...(pin ? [["p", "unpin"]] : [])]
      : [["↑↓", "move"], ["↵", "open"], ["c", "copy"], ...quote, ["/", "filter"], ...pinHint, ["→", "work"], ["o", "outline"]];
    return fitHints([...out, ["?", "keys"]], this.pw());
  }

  // The room the key hints and the status line take at the pane's foot: none for either while
  // it is off (settings keyHints and statusLine).
  footSpace() { return (this.prefs.keyHints ? (this.footerH ?? 38) : 0) + (this.statusShown() ? STATUS_H : 0); }

  // The status line: the chat's stats for the session the pane reads, once it is read (the
  // owner, 2026-11-19: a slim line at the very bottom). Only what the transcript records:
  // turns, hidden turns and tool calls for every agent; tokens, cache hit and context for
  // the agents that record usage (sessionStats). It takes no click and shows no tooltip.
  statusShown() { return this.prefs.statusLine !== false && Boolean(this.current()?.loaded); }
  // Summed again only when the session changes, and then only from the newest done turn on,
  // as bindingTip's totals are: a sum over every turn on every draw is too slow in a long
  // session (Herdr stops a draw past about 50 ms).
  statusStats() {
    const c = this.counts();
    const s = this.current();
    if (!s) return { turns: c.shownCur, hidden: c.hiddenCur, ...sumsStats(turnSums([])) };
    // The session's own objects are part of the key: a session read again from the start gets
    // a new turns list, so the same id and counts can never bring back the old line.
    const v = `${s.id}|${s.version}|${s.turns.length}`;
    const u = this.statusMemo;
    if (u?.v !== v || u.s !== s || u.list !== s.turns) {
      const keep = u && u.s === s && u.list === s.turns && u.stable <= s.turns.length && (u.stable === 0 || s.turns[u.stable - 1] === u.mark);
      let k = keep ? u.stable : 0;
      const from = k;
      while (k < s.turns.length - 1 && s.turns[k].done) k++;
      const base = turnSums(s.turns, from, k, keep ? u.base : null);
      const sums = turnSums(s.turns, k, s.turns.length, base);
      this.statusMemo = { v, s, list: s.turns, stable: k, mark: s.turns[k - 1] ?? null, base, sums, stats: sumsStats(sums) };
    }
    return { turns: c.shownCur + droppedOf(s), hidden: c.hiddenCur, ...this.statusMemo.stats };
  }
  // The totals are of the turns held: a session held in part says so after its tokens.
  statusGroupsShown() {
    const note = shownNote(this.current());
    const groups = statusGroups(this.statusStats(), this.pw());
    return note ? groups.map((g) => (g.key === "tokens" ? { ...g, text: `${g.text}${note}` } : g)) : groups;
  }
  statusRow(t) {
    const groups = this.statusGroupsShown();
    return h_flex().id("th-status").flex_none().h(STATUS_H).px(12).gap(18).items_center().justify_center().overflow_hidden()
      .children(groups.map((g) => h_flex().id(`th-status-${g.key}`).gap(5).items_center().min_w(0).when(groups.length > 1, (el) => el.flex_none())
        // The ring takes the text's colour: in dim its arc barely parts from its faint track on a
        // dark theme (rig stills).
        .child(svg(ICON(g.icon)).flex_none().size(12).text_color(g.icon.startsWith("ring-") ? t.muted : t.dim))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(g.text))));
  }

  // ---- the Trajectory (ledger.js) ----
  // The debug report's part for the Trajectory: where it shows, the rows listed, the selected
  // row and what the heading, the status line and the detail say.
  trajReport() {
    if (!this.traj) return { pane: false, inPane: false, open: Boolean(this.trajOpen) };
    const L = this.ledger();
    const shown = this.ledgerRows();
    const i = this.ledgerSel(shown);
    const w = this.pw();
    const shape = this.trajShape();
    return {
      pane: this.trajPane, inPane: !this.trajPane, dock: this.trajPane ? this.trajDock : null, width: Math.round(w), cols: shape.cols, going: L.going,
      layout: { side: shape.side, detailW: shape.detailW, listW: shape.listW }, detailKept: this.dkeep?.[this.dock()] ?? null,
      listH: this.tlistH != null ? Math.round(this.tlistH) : null, rowsLeft: rowsLeft(this.tlistH),
      rows: shown.length, sel: shown[i]?.key ?? null, fails: this.failCount(L, shown, i), filter: this.tfilter,
      detail: this.detailOpen() && shown[i] ? detailOf(shown[i]) : null,
      call: this.dwant ? this.callReport(shown[i]) : null,
      // The selected row's tabs and the one shown, and what a figures tab says (tabview.js).
      tabs: this.detailOpen() && shown[i] ? this.tabReport(shown[i]) : null,
      heads: L.totals.heads.slice(-5).map((h) => ({ n: h.n, total: headParts(h, w).total, stale: h.stale, lastAt: h.lastAt })),
      status: ledgerStatus(L.totals, w, L.going).map((g) => g.text),
      timeline: this.tlReport(),
    };
  }
  // The debug report's traj.call: the detail's call, its read and what its tabs say.
  callReport(r = null) {
    const w = this.dwant;
    const c = this.calls.get(w.key);
    const v = c?.view;
    // tab: the one shown, which is Output where the pick is a tab this call does not have.
    return { id: w.id, st: c?.st ?? null, tabs: this.detailTabs(), tab: (r ? this.rowTabs(r, true).tab : null) ?? this.dtab ?? "result", labels: tabLabels(v),
      input: v?.input ? { shown: v.input.shown, total: v.input.total, cut: v.input.cut, summary: v.summary, of: v.inputOf } : null,
      result: v?.result ? { shown: v.result.shown, total: v.result.total, cut: v.result.cut } : null, page: pageReport(this) };
  }
  // y or the Trajectory button in the Chat: the Trajectory pane beside it, split off to the
  // right from TRAJ_SPLIT_MIN px wide, or focused when it is open already. Narrower, the
  // Trajectory shows in this pane with no notice, and y, Esc or its Chat
  // button goes back. In the Trajectory pane, y goes to the Chat. The bottom dock is TRD-24.
  openTraj(cx = null) {
    // y does nothing while a dock move for this terminal is under way.
    if (this.dockMoving()) return true;
    if (this.trajPane) {
      const main = this.mainPane();
      // With no Chat (the Inspector opened alone), back to the terminal.
      if (main) run("pane.focus", { pane: main.pane });
      else this.focusTerminal();
      return true;
    }
    if (this.traj) { this.leaveTraj(); return true; }
    // An ask past its time ends at the press (splitBusy): a pane it made is in the map for the
    // line below, and one that never came no longer holds y.
    this.splitBusy(null);
    // The ask's room probe ended at this press with no room: its pane is closing and the
    // Trajectory is in this pane (settleTraj). Nothing more to focus or split.
    if (this.traj) return true;
    const open = this.trajPaneOpen();
    if (open) { run("pane.focus", { pane: open.pane }); return true; }
    // Last left along the bottom: it opens there (dock.js).
    if (cx && !this.splitAsk && this.dockOpen(cx)) return true;
    const me = this.me();
    if (!me || this.pw() < TRAJ_SPLIT_MIN) { this.enterTraj(); return true; }
    if (this.splitAsk) return true;
    // The kept width, or TRAJ_COL, held to what the Chat can give (its 240 px floor). The
    // Chat at that px first, and both stay at px while the Trajectory is open (pinPx). An open
    // Pinned column goes back to px too: the Trajectory's room probe needs both at px.
    // A close's weights under way: the panes it left to px at their targets first, the Chat
    // at its own.
    const back = this.rowCancelClose(null);
    // The Chat and the column one under the other: neither gets a px (stacked).
    const stack = this.stacked();
    this.pairPx(5000, !stack);
    const chat = this.pinPx(me, back, !stack);
    if (stack) this.rowForget(null);
    const px = trajColumn(chat, this.keptTrajWidth() ?? TRAJ_COL);
    this.splitAsk = { before: panes().map((p) => p.pane), px, chat, back: null, map: TRAJ_MAP_KEY, until: Date.now() + 4000, stack };
    // The widths the new pane passes through on its way (settleTraj) are not the owner's.
    this.holdTrajWidth(5000);
    this.trajOpen = true;
    // The selected turn goes with it (syncSel), so the new pane opens on it.
    this.selSent = null;
    run("pane.split", { pane: me.pane, direction: "right", mod: MOD, props: { ...this.splitProps(), view: "trajectory" } });
    return true;
  }
  // The Inspector's pane closes itself (the "inspector" command on it, keys.json's
  // cmd-alt-i): the keyboard goes to its Chat, or to the terminal when it has none, and the
  // Chat takes its width back as after any close of the pane (trajGiveBack).
  closeInspector(cx) {
    const me = this.me();
    if (!me) return false;
    if (this.closing || this.dockMoving()) return true;
    const main = this.mainPane();
    if (main) run("pane.focus", { pane: main.pane });
    else this.focusTerminal(cx);
    this.closing = true;
    run("pane.close", { pane: me.pane });
    return true;
  }
  // The props a pane split off this one starts from: this pane's, without the opener's own.
  splitProps() {
    const { open: _open, alone: _alone, ...rest } = props() ?? {};
    return { ...rest, terminal: this.terminal };
  }
  // The Trajectory in the Chat's own pane, on the Chat's selected turn; and back, on the
  // turn the Trajectory had selected, or at the Chat's end (leaveTraj).
  enterTraj() {
    this.traj = true;
    this.keysOpen = false;
    // The search closes, as Esc closes it: its field is not drawn in the Trajectory, and the
    // keys go to the pane.
    if (this.filtering || this.query) {
      this.input?.set_value("");
      this.query = "";
      this.filtering = false;
      this.h?.focus();
    }
    this.tsel = this.sel && this.findTurn(this.sel) ? this.sel : null;
    this.tscrolled = false;
    this.tbuilt = false;
    this.tread = false;
    this.tmoved = false;
    this.dropTop();
    this.tscrollTo = this.tsel;
    // What the way back goes by (leaveTraj): whether the reader followed on the newest turn now, and the turn it opens
    // on: with nothing selected the Chat's newest, though the Trajectory shows a hidden agent turn after it as selected.
    const newest = this.newestTurn();
    this.trajFrom = { follow: this.follow && (!this.tsel || this.tsel === newest), turn: this.tsel ?? newest };
  }
  // Every way back to the Chat counts here once (y, Esc, its Chat button, a command): the Chat
  // scrolls to the Trajectory's turn. A reader who followed on the newest turn on the way in, follows
  // still and is on the turn it opened on only looked: the Chat is back at its end, following.
  leaveTraj() {
    this.readerMoved();
    this.traj = false;
    this.keysOpen = false;
    const k = this.turnOfRow(this.tsel);
    const from = this.trajFrom;
    if (from?.follow && this.follow && (!this.tsel || k === from.turn)) { this.jumpLatest(true); return; }
    if (k && this.findTurn(k)) { this.openWait = null; this.sel = k; this.follow = false; this.toBottom = false; this.scrollTo = { key: k, how: "center" }; }
  }
  // The newest turn the Chat shows, by the turns: right after a search closes, the rows can still be
  // the search's (buildStep).
  newestTurn() {
    const agentTurns = Boolean(this.prefs.agentTurns);
    for (let si = this.sessions.length - 1; si >= 0; si--) {
      const s = this.sessions[si];
      for (let ti = s.turns.length - 1; ti >= 0; ti--) if (isShown(s.turns[ti], { agentTurns, live: this.isLive(s, si, ti), turns: s.turns })) return `${si}:${s.turns[ti].n}`;
    }
    return null;
  }
  // The turn a ledger row belongs to: a heading's key is its turn's, a step's starts with it.
  turnOfRow(key) {
    if (!key) return null;
    if (key.startsWith("tr:")) { const p = key.split(":"); return `${p[1]}:${p[2]}`; }
    // A row of a turn that is not held (ledgerfeed.js): its heading's key.
    if (isOld(key)) return oldTurn(key);
    return /^\d+:\d+$/.test(key) ? key : null;
  }

  // The Chat and its Trajectory pane select the same turn: each writes the turn it selected
  // to shared("threads.turnSel") under the terminal, and takes the other's. Runs from poll(),
  // so on every draw and once a second. Returns true when this pane took a new turn.
  // Not in the Pinned column: its selection is a pin, and written there it pulled the Chat
  // back to that pin about a second after End, Home or a rail tick moved it (the owner, with
  // the column and the Trajectory open). Each pane takes only the other's turn.
  syncSel() {
    if (!this.terminal || this.launcher || this.pinnedPane) return false;
    if (!this.trajPane) this.trajOpen = Boolean(this.trajPaneOpen());
    if (!this.trajPane && !this.trajOpen) return false;
    const map = shared(SEL_KEY) ?? {};
    const e = map[this.terminal];
    const from = this.trajPane ? "chat" : "trajectory";
    // Another pane's turn (an older copy's, or one no pane should write): seen, and left.
    if (e && e.by !== this.selId && e.at > (this.selSeenAt ?? 0) && e.pane !== from) this.selSeenAt = e.at;
    else if (e && e.by !== this.selId && e.at > (this.selSeenAt ?? 0)) {
      // Only the turn the entry's id names. One kept by number alone (before an update) is seen
      // and left, since its number can be another turn now.
      // The key is the other pane's: this pane finds its own turn with that id (a trim
      // numbers a Chat's tail from 1).
      const key = !e.id ? null : this.turnIdAt(e.key) === e.id ? e.key : this.keyOfId(e.key, e.id);
      const have = key != null;
      // A turn this pane has not read yet: wait for it a little, then let it go.
      if (have || !e.id || Date.now() - e.at > SEL_WAIT) this.selSeenAt = e.at;
      // A follow's own move (auto): the Chat leaves the Trajectory's, which never stops its follow,
      // and the Trajectory takes the Chat's only at its newest. A reader's pick is taken.
      if (have && e.auto && (!this.trajPane || this.tfollow === false)) return false;
      if (have) {
        // As this pane would send it (below), so it does not send it back.
        this.selSent = `${key}|${e.id}|${Boolean(e.auto)}`;
        if (this.trajPane) {
          if (this.turnOfRow(this.tsel) !== key) {
            this.tsel = key;
            this.tselAuto = e.auto ? key : null;
            this.tscrollTo = key;
            // A pick in the Chat moves the list away from its newest, until a layout shows its end.
            if (!e.auto) this.tfollow = false;
            return true;
          }
        } else if (this.sel !== key && this.chatShows(key)) { this.readerMoved(); this.openWait = null; this.sel = key; this.follow = false; this.toBottom = false; this.scrollTo = { key, how: "center" }; return true; }
        return false;
      }
    }
    const mine = this.trajPane ? this.turnOfRow(this.tsel) : this.sel;
    // Sent again when another turn comes in under the same number (its id), and not before the
    // turn is read: an entry with no id is left by the other pane.
    const id = mine ? this.selIdOf(mine) : null;
    if (!id) return false;
    // A turn the follow selected, or one picked since (that one is no longer the follow's): in the
    // Trajectory by its row, so a press on a step of the turn the follow selected is a pick. A pick
    // of the turn the follow selected before is sent again, unmarked.
    const field = this.trajPane ? "tselAuto" : "selAuto";
    const own = this.trajPane ? this.tsel : this.sel;
    if (this[field] !== own) this[field] = null;
    const auto = this[field] === own;
    if (`${mine}|${id}|${auto}` === this.selSent) return false;
    this.selSent = `${mine}|${id}|${auto}`;
    const keep = Object.fromEntries(Object.entries(map).filter(([k, v]) => k !== this.terminal && Date.now() - (v?.at ?? 0) < DAY_MS));
    setShared(SEL_KEY, { ...keep, [this.terminal]: { key: mine, id, by: this.selId, at: Date.now(), pane: this.trajPane ? "trajectory" : "chat", ...(auto ? { auto } : {}) } });
    return false;
  }

  // The id of the selected turn, worked out again only when the key or its session changed:
  // turnIdAt walks the session's turns, and syncSel runs on every draw.
  selIdOf(key) {
    const s = this.sessions[Number(key.split(":")[0])];
    const sig = `${key}|${s?.version}|${s?.turns.length}`;
    const m = this.selIdMemo;
    if (m?.sig === sig && m.s === s) return m.id;
    const id = this.turnIdAt(key);
    this.selIdMemo = { sig, s, id };
    return id;
  }

  // The stable id of the turn a key names, or null.
  turnIdAt(key) {
    const turn = this.findTurn(key);
    const s = this.sessions[Number(key.split(":")[0])];
    return turn ? turnId(s.turns, turn, idsBefore(s)) : null;
  }
  // The key of this pane's turn with that stable id in the session key names, or null: the
  // same turn can have another number in another pane (a Chat a trim cut numbers its tail
  // from 1).
  keyOfId(key, id) {
    const si = Number(String(key).split(":")[0]);
    const s = this.sessions[si];
    if (!s || !id) return null;
    const turn = turnIds(s.turns, [id], idsBefore(s)).get(id);
    return turn ? `${si}:${turn.n}` : null;
  }

  // Whether the Chat's list shows a turn: one it hides (an agent turn while those are hidden,
  // one outside a search) is never selected from the Trajectory, which would leave the Chat
  // a selection it does not draw.
  chatShows(key) {
    return Boolean(this.baseRows) && this.turnKeys(this.baseRows).includes(key);
  }

  // The ledger's rows for every session (ledger.js ledgerTurn), with a divider between
  // sessions, and its totals. Built again only when a session changes or the running rule
  // turns; a done turn's rows are kept with the turn.
  ledger() {
    const s = this.current();
    const newest = s?.turns[s.turns.length - 1] ?? null;
    const going = turnRunning({
      // A session guessed from the folder may be another one there: not followed.
      followed: this.followsTerminal(), alive: this.res.ended == null,
      // Open once the session is read to its end: until then the last turn read may have its end
      // in a later chunk (as the Chat's isLive).
      open: Boolean(s?.loaded && newest && !newest.done),
      stopped: this.stopSignNow(),
    });
    // fed: for each session, how many turns before the ones held have their rows from its server
    // (ledgerfeed.js), and which of those rows are here; "" for a session whose rows are all
    // the pane's own.
    const fed = this.sessions.map((x) => (this.fedNow(x) ? `${droppedOf(x)}.${feedStamp(x)}` : "")).join(",");
    const key = `${this.sessions.map((x) => `${x.version}.${x.turns.length}.${x.agentVer ?? 0}.${x.loaded ? 1 : 0}`).join(",")}|${going ? 1 : 0}|${fed}`;
    const m = this.ledgerMemo;
    if (m?.key === key && m.sessions === this.sessions && !m.partial) return m;
    this.turnLedger ??= new WeakMap();
    // The rows are built newest turn first, one slice a draw (buildMax, as the Chat's rows):
    // every turn of a 2,000-turn session in one draw took longer than Herdr gives a draw. Until
    // the build is done, the rows shown before stay; with none, the newest turns built so far.
    let job = this.ledgerJob;
    if (!job || job.key !== key || job.sessions !== this.sessions) {
      // Whether the agent writes result times (core/ledger.js agentWritesEnds, sessionHasEnds):
      // Claude Code always does; another agent shows it by a result time anywhere in the session.
      const claude = agentWritesEnds(this.agent().key);
      const all = ledgerItems(this.sessions);
      job = this.ledgerJob = {
        key, going, sessions: this.sessions, all, outs: new Array(all.length), next: all.length - 1, frame: null,
        endsOf: this.sessions.map((x) => claude || this.sessionEnds(x)),
        // The turns before the ones held of each session: a row shows its turn's number in the
        // whole session.
        cuts: this.sessions.map((x) => droppedOf(x)),
      };
    }
    // One slice a draw: ledger() is asked for more than once in a draw.
    if (this.renderOpen && job.frame === this.renders) return m ?? this.ledgerPart(job);
    job.frame = this.renders;
    const b0 = now();
    const until = b0 + this.buildMax();
    const last = job.all.length - 1;
    while (job.next >= 0) {
      const { x, si, turn } = job.all[job.next];
      const ends = job.endsOf[si];
      // A done turn's rows are kept until the turn changes (turn.v), or, for a turn with a
      // subagent, until a launch or notice comes (s.agentVer): a background subagent often
      // finishes after its turn did.
      // The last turn read so far of a session still being read, with no end read yet
      // (ledgerTurn's reading): its rows claim nothing. Only done turns are kept.
      const reading = readingTurn(x, turn);
      const kept = turn.done ? this.turnLedger.get(turn) : null;
      const cut = job.cuts[si];
      const fresh = kept?.si === si && kept.v === turn.v && kept.ends === ends && kept.cut === cut && (!kept.sub || kept.agentVer === x.agentVer);
      let out = fresh ? kept.out : null;
      if (!out) {
        out = ledgerTurn(x, turn, si, going && job.next === last, { ends, reading });
        if (cut) { out.head.no = turn.n + cut; for (const r of out.steps) r.no = turn.n + cut; }
        if (turn.done && !kept) this.ledgerKept = (this.ledgerKept ?? 0) + 1;
        if (turn.done) this.turnLedger.set(turn, { si, out, v: turn.v, ends, cut, sub: out.steps.some((r) => r.sub), agentVer: x.agentVer });
      }
      job.outs[job.next--] = out;
      if (job.next >= 0 && now() > until) break;
    }
    this.buildSpent = (this.buildSpent ?? 0) + (now() - b0);
    if (job.next >= 0) return m ?? this.ledgerPart(job);
    // Each finished turn held has its rows now: more than that are of turns replaced since (a server
    // that sent them again, endwin.js renewIn).
    if (this.ledgerKept > job.all.reduce((n, x) => n + (x.turn.done ? 1 : 0), 0)) this.sweepLedger();
    // whole: the turns (their array) of the session the pane is on, when it was read whole; null
    // while it is not. Made here with the rows, by the key they were built for, which says whether
    // each session is read; a session started over (restart) has another array. One whose file was
    // replaced after it was read (read: restart, not fresh; an undo of OpenCode's finished turns too)
    // stays marked read, so its new array counts as whole while it is read again: the turns read so
    // far, at first none (after a clear, the turns before it).
    // The rows of the turns before the ones held, from each session's server: null for a
    // session whose rows have not all come (feeding: the list has the held turns' rows and the
    // newest of the others that are here, and its counts wait, ledgerHeld).
    const olds = this.sessions.map((x, si) => (this.fedNow(x) ? feedRows(x, si) : []));
    const feeding = olds.some((o) => o === null);
    // Rows came in over the ones listed: the reader's place is kept, as after a trim.
    if (m && m.fed !== fed) this.keepTop(this.sessions.indexOf(s));
    this.keepListed();
    // Kept whole or not at all: Herdr can stop the draw anywhere in here. Kept before its totals, a
    // list with none stayed until the session changed, and every draw and report failed on it.
    const L = { key, fed, sessions: this.sessions, rows: this.ledgerJoin(job, 0, feeding ? olds.map((o, si) => o ?? feedRows(this.sessions[si], si, undefined, true)) : olds), going, partial: false, feeding, left: this.sessions.reduce((n, x) => n + (this.fedNow(x) ? feedLeft(x) : 0), 0), whole: s?.loaded && !feeding ? s.turns : null };
    L.totals = ledgerTotals(L.rows);
    this.ledgerShown = null;
    this.ledgerJob = null;
    this.ledgerMemo = L;
    return L;
  }
  // The keys of rows left out of the list since (for lack of room, ledgerfeed.js) move to the first
  // turn listed: the selected row's, and the place kept. Not one whose turn is on its way (reachRow).
  keepListed() {
    this.sessions.forEach((x, si) => {
      if (!this.fedNow(x)) return;
      const to = (key) => (key && winOf(x).floor !== oldParts(key)?.n ? feedKept(x, si, key) : key);
      for (const f of ["tsel", "tselAuto", "tscrollTo"]) this[f] = to(this[f]);
      if (this.tback?.key) this.tback = { ...this.tback, key: feedKept(x, si, this.tback.key) };
    });
  }
  // Whether the rows of the turns before the ones held of x come from its server now: a session
  // read through one to its end, with turns counted before the ones held.
  fedNow(x) { return Boolean(x?.srv && x.loaded && !x.endTail && droppedOf(x) > 0 && this.fedBy(x)); }
  // The rows of a build's turns from the i-th on, with a divider before each session after
  // the first (core/ledger.js ledgerJoin: the heading, then its steps, kept apart, so they make
  // no cycle).
  // olds: for each session, the rows of its turns before the ones held (ledger), listed ahead
  // of the held turns' rows.
  ledgerJoin(job, from, olds = null) {
    if (from > 0 || !olds?.some((o) => o?.length)) return ledgerJoin(job.all, job.outs, from);
    const rows = [];
    let at = -1;
    for (let i = 0; i < job.all.length; i++) {
      const { si, turn } = job.all[i];
      if (si !== at) {
        at = si;
        const old = olds[si] ?? [];
        if (si > 0) rows.push({ kind: "sess", key: `sess:${si}`, si, ts: old[0]?.ts ?? turn.ts ?? null });
        for (const r of old) rows.push(r);
      }
      const o = job.outs[i];
      rows.push(o.head);
      for (const r of o.steps) rows.push(r);
    }
    return rows;
  }
  // Before the first build is done: the newest turns its first slice built, kept until it is.
  ledgerPart(job) {
    if (job.part) return job.part;
    const rows = this.ledgerJoin(job, job.next + 1);
    job.part = { key: null, sessions: job.sessions, rows, totals: ledgerTotals(rows), going: job.going, partial: true };
    this.ledgerShown = null;
    return job.part;
  }
  // A session once seen with a result time keeps it; until then it is looked for again.
  sessionEnds(x) {
    this.endsSeen ??= new WeakSet();
    if (this.endsSeen.has(x)) return true;
    if (!sessionHasEnds(x)) return false;
    this.endsSeen.add(x);
    return true;
  }
  // Whether the counts and the keys that go by them (f, m, Home, End) wait: while the session
  // is still being found or read, or the first build is not done. A split opened while its
  // session is read builds over the turns read so far, and that build is whole, but its
  // counts are of part of the session. Only the current session is read (read()): an earlier
  // one left mid-read by a clear, a restart or a resume is never read further, so it does not
  // hold them (statusShown looks at the current one too).
  ledgerHeld(L) { return L.partial === true || L.feeding === true || this.unread(); }
  unread() {
    const s = this.current();
    return this.res.kind === "resolving" || (s != null && !s.loaded);
  }
  // The rows the filter buttons leave, kept until the rows or the filter change.
  ledgerRows() {
    const L = this.ledger();
    const f = this.tfilter;
    const k = this.ledgerShown;
    if (k?.rows === L.rows && k.f === f) return k.shown;
    const shown = filterRows(L.rows, f).rows;
    this.ledgerShown = { rows: L.rows, f, shown, partial: L.partial || L.feeding === true, sessions: L.sessions };
    return shown;
  }
  // A row's place in the list by its key, looked for from where the last one was found: every
  // draw and key asks, and from the top it read every row of a long session (rowNear).
  ledgerAt(shown, key) {
    const i = rowNear(shown, key, this.tselAt);
    if (i >= 0) this.tselAt = i;
    return i;
  }
  // The selected row, as shown: the one selected, or its turn's heading when the filter hides
  // it, or else the newest heading.
  ledgerSel(shown) {
    const at = (k) => (k ? this.ledgerAt(shown, k) : -1);
    let i = at(this.tsel);
    if (i < 0) i = at(this.turnOfRow(this.tsel));
    if (i < 0) for (let j = shown.length - 1; j >= 0 && i < 0; j--) if (shown[j].kind === "trh") i = j;
    return i;
  }
  // The pane's layout for its dock and width (ledger.js trajLayout), the list as wide as the
  // detail leaves it when open. The Trajectory in the Chat's own pane lays out as on the right.
  trajShape(open = this.detailOpen()) { return this.shapeAt(this.pw(), open); }
  // The dock the layout goes by, and the layout at a width, with the detail as wide as the
  // reader left it in that dock: the width a drag has now, else the one kept (settings.json).
  dock() { return this.trajPane ? this.trajDock : "right"; }
  shapeAt(w, open) { return trajLayout(w, this.dock(), open, this.ddrag?.w ?? this.dkeep?.[this.dock()] ?? null); }
  // The width the list's rows size their figures by (headParts, compactRow): the list's, so a
  // 340 px list beside the detail shows what a 340 px pane shows.
  rowW() { return this.trajShape().listW; }
  // What a width gives the pane's layout (trajLayout: the detail's side, the list's columns;
  // headParts: a heading's figures by the list's width), so the size callback counts a 1 px
  // change across any of them. "" in the Chat's own pane.
  dockForm(x) {
    // The rows' mark is the kind's word from WIDE_MIN (ledger.js rowMark), in every pane.
    if (!this.trajPane) return x >= WIDE_MIN ? "|w" : "";
    const L = this.shapeAt(x, this.tdetail ?? true);
    const h = headParts({ calls: 1, tokens: 1 }, L.listW);
    // The filter bar spans the pane, and from WIDE_MIN its Failed and User buttons say more.
    return `|${L.side}${L.cols.start ? "s" : ""}${L.cols.bar ? "b" : ""}${L.cols.filters ? "f" : ""}${x >= WIDE_MIN ? "w" : ""}${h.calls ? "c" : ""}${h.tokens ? "t" : ""}`;
  }
  // Whether the detail shows: as the person last left it, or by the layout until then (open at
  // its right, closed under the ledger). Along the bottom under 700 px there is none.
  detailOpen() {
    const side = this.trajShape(false).side;
    return side !== "none" && (this.tdetail ?? side === "right");
  }

  // A Trajectory key (ui.js ledgerKey). Returns false when it did nothing, so Esc reaches Herdr.
  ledgerAction(name, cx) {
    const shown = this.ledgerRows();
    const i = this.ledgerSel(shown);
    // Until the session is read and the first build is done (ledgerHeld), the rows are part
    // of it only: the first and last rows, the failed calls and the user's messages are not
    // known yet.
    const held = this.ledgerShown?.partial === true || this.unread();
    const pick = (j) => {
      const r = shown[j];
      if (!r || r.kind === "sess") return;
      this.tsel = r.key;
      this.tscrollTo = r.key;
      this.trajMoved();
      this.reachRow(r.key, cx);
    };
    const step = (from, d) => {
      let j = from + d;
      while (shown[j]?.kind === "sess") j += d;
      return j < 0 || j >= shown.length ? from : j;
    };
    // The next or previous row that matches, from the selected one; at either end nothing moves.
    const seek = (ok, d) => {
      for (let j = i + d; j >= 0 && j < shown.length; j += d) if (ok(shown[j])) { pick(j); return; }
    };
    switch (name) {
      case "lprev": pick(i < 0 ? shown.length - 1 : step(i, -1)); return true;
      case "lnext": pick(i < 0 ? shown.length - 1 : step(i, 1)); return true;
      case "lfirst": if (held) return false; pick(step(-1, 1)); return true;
      case "llast": if (held) return false; pick(step(shown.length, -1)); return true;
      case "lfail": if (held) return false; seek((r) => r.failed === true, 1); return true;
      case "lfailBack": if (held) return false; seek((r) => r.failed === true, -1); return true;
      case "luser": if (held) return false; seek((r) => r.lk === "you", 1); return true;
      case "luserBack": if (held) return false; seek((r) => r.lk === "you", -1); return true;
      case "ldetail": return this.toggleDetail(shown[i]?.key ?? null);
      // The detail's tabs, while it shows a row that has more than one (tabview.js).
      case "ltabNext": case "ltabPrev": {
        if (!this.detailTabs() || !this.detailOpen()) return false;
        return this.stepRowTab(shown[i], name === "ltabNext" ? 1 : -1);
      }
      case "lview": {
        const r = shown[i];
        if (!this.detailOpen() || !this.dwant || !r?.call) return false;
        return this.openOutput({ si: r.si, id: r.call, key: r.key, turn: r.turn, no: r.no, name: r.tool });
      }
      case "timeline": return this.toggleTimeline();
      case "trajectory": return this.openTraj(cx);
      case "dock": return this.dockMove(cx);
      case "escape":
        if (this.keysOpen || this.settingsOpen) return this.action("escape", cx);
        if (this.detailOpen()) { this.tdetail = false; return true; }
        if (this.traj && !this.trajPane) { this.leaveTraj(); return true; }
        return false;
      // The few of the Chat's actions the Trajectory means. Any other (a bound pin, copy, the
      // outline) would act on the Chat's selection, which the Trajectory does not show.
      case "focus": case "settings": case "keys": return this.action(name, cx);
      // - and = step the Trajectory pane on the right; shown in the Chat's own pane there is
      // none to step, and a bottom pane's width is the row's.
      case "narrower": case "wider": return this.trajPane && this.trajDock !== "bottom" ? this.action(name, cx) : false;
      // Tests only: "debugDetailDrag:-120" (detail-edge.js edgeDebug).
      default: return Boolean(this.debug) && edgeDebug(this, name, cx);
    }
  }
  // The detail shown or hidden. Opening it under the list (narrower than 900 px) leaves the
  // list shorter: the selected row (key) is scrolled back into view. Where the layout has no
  // detail (the bottom dock under 700 px) nothing changes: false, so the key passes on.
  toggleDetail(key) {
    const side = this.trajShape(false).side;
    if (side === "none") return false;
    this.tdetail = !this.detailOpen();
    if (this.tdetail && key && side === "under") this.tscrollTo = key;
    return true;
  }
  // A click on a row selects it; on the selected row it shows or hides the detail.
  ledgerClick(key, cx = null) {
    if (key.startsWith("sess:") || key.startsWith("gone:")) return false;
    const shown = this.ledgerRows();
    if (key === shown[this.ledgerSel(shown)]?.key) this.toggleDetail(key);
    this.tsel = key;
    // A press is a pick, also on the row the follow selected (syncSel sends it unmarked).
    this.tselAuto = null;
    this.trajMoved();
    this.reachRow(key, cx);
    return true;
  }
  ledgerFilter(key) {
    this.tfilter = toggleFilter(this.tfilter, key);
    this.trajMoved();
  }
  // The failures counter in the heading: "1 of 2" on a failed call, else "2 failed" ("2+" when
  // some calls' results were not kept).
  failCount(L, shown, i) {
    const n = L.totals.failed;
    // Until the session is read and built, the count would be of part of it.
    if (!n || this.ledgerHeld(L)) return null;
    const fails = L.totals.fails;
    const at = shown[i]?.failed ? fails.indexOf(shown[i].key) : -1;
    const more = L.totals.partial.length ? "+" : "";
    return at >= 0 ? `${at + 1} of ${n}${more}` : `${n}${more} failed`;
  }

  // The Trajectory: its 40 px named heading, the filter buttons from 540 px, the timeline
  // across the pane from 540 px (tlShown), the ledger, the detail (under the ledger, or at its
  // right from 900 px), the key hints and the status line.
  trajFrame(cx) {
    const t = theme();
    if (this.refusedNow()) return v_flex().id("threads-root").track_focus(this.h).on_key_down((e, cx) => this.key(e, cx)).size_full().bg(t.background).text_color(t.foreground).text_size(13).child(this.refusedView(t));
    // The column beside the Trajectory's pane, kept for its close (shareWidth).
    if (this.trajPane) { const col = this.pinnedPaneOpen(); if (col) this.colId = col.pane; }
    const w = this.pw();
    // The detail's side and width, and the list's columns by its width (ledger.js trajLayout).
    const shape = this.trajShape();
    const L = this.ledger();
    // The rows of the turns not held, due from the session's server, are asked for after this
    // draw, as the Chat's body asks for a page before (olderCheck); the 1 s timer is the backstop.
    if (!this.olderDue && this.olderNow()) {
      this.olderDue = true;
      this.after(cx, 0, (cx) => { this.olderDue = false; this.olderCheck(cx); });
    }
    // The list's columns, the start as wide as the longest turn's times need (ledger.js startCol).
    const cols = { ...shape.cols, startW: startCol(L.totals) };
    // A rows build left for later slices (ledger): the next frame goes on with it.
    if (this.ledgerJob && !this.buildNext) {
      this.buildNext = true;
      this.after(cx, 0, (cx) => { this.buildNext = false; cx.notify(); });
    }
    const shown = this.ledgerRows();
    const i = this.ledgerSel(shown);
    const selRow = shown[i] ?? null;
    this.liveShown = L.going;
    const dark = (contrast(t.background, "#000000") ?? 1) < (contrast(t.foreground, "#000000") ?? 21);
    const inks = trajInks(t, dark);
    const detail = this.detailOpen() && selRow ? detailOf(selRow) : null;
    const right = shape.side === "right";
    // The folder a shell row's cd is held against (detail.js cdRow), looked up once a frame.
    const list = this.ledgerList(t, shown, i, cols, inks, cx, right, this.workFolder());
    // The call the detail shows, for its read (detailWant); null with the detail closed.
    this.dwant = detail ? this.detailWant(selRow) : null;
    // The tab its detail shows, for the pager (pagepane.js): a tab of figures or Thinking reads no page.
    if (this.dwant) { this.dwant.tab = this.rowTabs(selRow, true).tab; this.dwant.tabFor = this.dtab; }
    // The turn whose thinking the detail shows, for its read (tabview.js thinkWant).
    this.twant = detail ? this.thinkWant(selRow) : null;
    // The subagent whose steps the detail shows (tabview.js stepsWant).
    this.swant = detail ? this.stepsWant(selRow) : null;
    if (!detail) this.dmsg = null;
    const panel = detail ? this.ledgerDetail(t, detail, inks, right, shape.detailW, selRow) : null;
    // The detail's inner edge, where it is beside the list: a drag moves it (detail-edge.js).
    const edge = panel && right ? edgeStrip(this, t, shape.detailW, div, alpha) : null;
    // The timeline, across the whole pane above the list and the detail. Whether this frame
    // has it, for the list's size callback (tlBase).
    const tlOn = this.tlShown();
    this.tlSlot = tlOn;
    // The heading row, or null where Herdr's pane header names the pane and the filter row
    // takes its controls (trajHeading).
    const heading = this.trajHeading(t, L, shown, i, cols.filters);
    const fault = this.readFault(t);
    // The list leaves out the oldest turns, for lack of room: said over it, since its counts,
    // its filters and its first row are of the turns listed.
    const left = L.left && !this.ledgerHeld(L) ? feedNote(L.totals.turns, L.left) : null;
    // A hidden strip keeps no model (about 452 B a turn at Fit, 2.5 MiB at 5,600 turns), no
    // build in progress and no painted paths: shown again, it places the turns anew.
    if (!tlOn) { this.tlModel = null; this.tlJob = null; this.tlKeep = null; this.tlHatch = null; this.tlFails = null; }
    const root = v_flex()
      .id("threads-root")
      .track_focus(this.h)
      .on_key_down((e, cx) => this.key(e, cx))
      // Its settings card takes Tab and Shift-Tab as the Chat's does (cardKeyContext).
      .when(this.settingsOpen, (el) => this.cardKeyContext(el))
      .on_size_change((size, cx) => {
        const h = size.height / this.zoom();
        // Along the bottom: a height the reader dragged it to is noted, and written later from
        // a timer (dock.js noteDockH).
        this.noteDockH(h);
        if (this.rootH == null || Math.abs(h - this.rootH) > 1) { this.rootH = h; cx.notify(); }
        const pw = size.width / this.zoom();
        if (this.mem) this.mem.size = { w: pw, h };
        this.measuredWidth = size.width;
        // A change of 1 px counts when it takes the pane across 200 or 64 px (ledger.js trajCompact), or
        // across HEAD_ICON_MIN inside the frame, where the compact heading's list icon gives way,
        // or across CD_LIST_MIN (cdNamed), where the list is the pane; in a Trajectory pane, also
        // across any of its layout's thresholds (dockForm).
        const form = (x) => `${trajCompact(Math.round(x) + PANE_FRAME)}${x >= HEAD_ICON_MIN ? "+" : ""}${cdNamed(x) ? "d" : ""}${this.dockForm(x)}`;
        const cross = this.paneW != null && form(pw) !== form(this.paneW);
        if (!this.forcedWidth && (cross || Math.abs(pw - (this.paneW ?? -9)) > 1)) { this.paneW = pw; this.shareWidth(); cx.notify(); }
      })
      .size_full().min_h(0).relative()
      // While the detail's edge is held: the pointer anywhere in the window.
      .when(Boolean(this.ddrag), (el) => el.on_window_mouse_move((e, cx) => edgeMove(this, e, cx)).on_window_mouse_up("left", (_e, cx) => edgeUp(this, cx)))
      .bg(t.background).text_color(t.foreground).text_size(13)
      .when(Boolean(heading), (el) => el.child(heading))
      .when(cols.filters, (el) => el.child(this.filterBar(t, L.totals, w, inks, this.ledgerHeld(L), heading ? null : this.trajTools(t, L, shown, i))))
      .when(tlOn, (el) => el.child(this.timelineView(t, L, shown, i, inks)))
      // A failed read says so here too, with Retry (trajview.js readFault).
      .when(Boolean(fault), (el) => el.child(fault))
      .when(Boolean(left), (el) => el.child(div().id("th-traj-left").flex_none().px(10).py(4).border_b(1).border_color(t.border).tooltip(left)
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(left))))
      .child(right
        ? h_flex().id("th-traj-body").flex_1().min_h(0).w_full().items_start().relative().child(list).when(Boolean(panel), (el) => el.child(panel)).when(Boolean(edge), (el) => el.child(edge))
        : v_flex().id("th-traj-body").flex_1().min_h(0).w_full().child(list).when(Boolean(panel), (el) => el.child(panel)))
      .when(Boolean(this.prefs.keyHints), (el) => el.child(this.footer(t)))
      .when(this.statusShown(), (el) => el.child(this.ledgerFoot(t, L, w)))
      .when(this.keysOpen, (el) => el.child(this.keySheetView(t)))
      .when(this.settingsOpen, (el) => el.child(this.settingsCard(t, cx)))
      .when(Boolean(this.toast), (el) => el.child(this.toastView(t)));
    // A timeline build left for later draws (timelineView): the next draw goes on with it.
    if (this.tlJob && !this.tlNext) {
      this.tlNext = true;
      this.after(cx, 0, (cx) => { this.tlNext = false; cx.notify(); });
    }
    return root;
  }

  // ledgerList: the Trajectory pane follows the newest turn, whether or not a Chat follows: the
  // newest turn heading of its own rows (a filter can leave a new turn none: the list follows once
  // it has one; an agent turn the Chat hides has one). tnewest: that heading's key, moved by a trim
  // with its turn. By key, so an unfinished turn read again as another object (OpenCode), or a
  // restart that reads the same turns in again, is no new turn. The Trajectory in the Chat's own
  // pane stays on the turn it opened on.
  followTraj(shown) {
    let j = shown.length - 1;
    while (j >= 0 && shown[j]?.kind !== "trh") j--;
    const key = j >= 0 ? shown[j].key : null;
    if (!key || key === this.tnewest) return;
    this.tnewest = key;
    if (this.tfollow === false) return;
    this.tsel = key;
    this.tselAuto = key;
    this.tscrollTo = key;
  }

  // A turn's heading: its number and time, and the numbers at the right (headParts). Its calls
  // in time are on the timeline (TRD-23), which took the place of the thin line under it.
  ledgerHead(t, r, on, inks) {
    const mono = this.mono();
    const p = headParts(r, this.rowW());
    const dot = " · ";
    const parts = [p.calls, p.failed ? "failed" : null, p.tokens, p.total].filter(Boolean);
    return div().id(r.key).h(LEDGER_ROW).w_full().relative().cursor_pointer()
      .bg(on ? t.raised : alpha(t.foreground, 0.035)).hover((s) => s.bg(t.hover))
      .child(h_flex().h(LEDGER_ROW).px(10).gap(8).items_center()
        .child(div().flex_none().font_family(mono).text_size(11.5).text_color(t.muted).child(`#${r.turn ? this.no(r.turn) : r.n}`))
        .when(Boolean(r.ts), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(fmtTime(r.ts))))
        .child(div().flex_1())
        .children(parts.map((x, j) => {
          const fail = x === "failed";
          return h_flex().flex_none().gap(4).items_center().text_size(11.5).text_color(r.going && x === p.total ? t.working : t.muted)
            .when(j > 0, (el) => el.child(div().text_color(t.dim).child(dot.trim())))
            .when(fail, (el) => el.child(div().size(6).rounded(3).bg(inks.failed)))
            .child(fail ? p.failed : x);
        })));
  }

  // The detail: the row's tag and title with a close button, its fields, then its whole words.
  // At the right of the ledger, width px wide (from 900 px on the right, from 700 px along the
  // bottom: ledger.js trajLayout), else under it.
  // Whether a call's detail has tabs: wherever there is a detail, by the pane's width and place.
  // The dock prop does not say: a pane moved to the bottom by hand has none.
  detailTabs() { return this.trajShape(false).side !== "none"; }
  // The detail's own height, from rootH: under the list as ledgerDetail sizes it, beside it the
  // list's measured height (tlistH).
  detailH(right) {
    if (right) return this.tlistH ?? Math.max(140, (this.rootH ?? 600) - 120);
    // Under the list, no taller than the room the two share (trajview.js underH).
    return this.underH();
  }
  ledgerDetail(t, d, inks, right, width = 300, r = null) {
    if (r?.call && this.dwant?.key) return this.callDetail(t, d, r, inks, right, width);
    const k = d.kind ? LEDGER_KINDS[d.kind] : null;
    const ink = k ? inks[k.ink] ?? t.dim : t.muted;
    const tagInk = d.kind === "failed" ? t.blocked : ink;
    const field = ([label, value]) => h_flex().gap(12).items_start().min_w(0)
      .child(div().flex_none().w(96).text_size(12).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_size(12).text_color(label === "Result" && value === "failed" ? t.blocked : t.foreground).child(value));
    const box = v_flex().id("th-traj-detail").flex_none().min_h(0).bg(t.background)
      .when(right, (el) => el.w(width ?? 300).h_full().border_l(1).border_color(t.border))
      .when(!right, (el) => el.w_full().h(this.detailH(false)).border_t(1).border_color(t.border));
    const m = r ? msgOf(this, r) : null;
    const text = m ? msgRows(m.text, m.n) : { text: String(d.text ?? "").slice(0, 4000), more: false };
    // A turn's heading and a text the model wrote have tabs where there is more to show than
    // the row's own words (tabview.js): the first tab is the detail as it was, the others figures.
    const { kind, tabs, tab } = r ? this.rowTabs(r, false) : { kind: null, tabs: [], tab: null };
    const headed = box
      .child(h_flex().flex_none().h(34).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).bg(alpha(tagInk, 0.16)).text_size(11).text_color(tagInk).child(d.tag))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().when(d.code, (el) => el.font_family(this.mono())).child(d.title))
        .child(this.iconButton(t, "th-traj-detail-close", "x", "Close the detail (Esc)", (_e, cx) => { this.tdetail = false; cx.notify(); })))
      .when(tabs.length > 1, (el) => el.child(h_flex().id("th-traj-tabs").flex_none().h(32).px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .children(this.tabButtons(t, kind, tabs, tab, TAB_NAMES))));
    if (tabs.length > 1 && tab !== tabs[0]) return headed.child(this.sheetBody(t, r, tab, Math.max(0, (right ? width ?? 300 : this.pw()) - 24), inks));
    return headed
      // A message's row shows the whole message (msgOf), MSG_PAGE characters at first and four
      // times as many at each Show more; any other row its own words. Each row's text scrolls on
      // its own and starts at the top.
      .child(v_flex().id("th-traj-detail-body").flex_1().min_h(0)
        .child(v_flex().id(`th-traj-detail-scroll:${r?.key ?? ""}`).flex_1().min_h(0).overflow_y_scrollbar().px(12).py(10).gap(6)
          .children(d.fields.map(field))
          .when(Boolean(text.text), (el) => el.child(div().id("th-traj-detail-text").pt(8).text_size(12).text_color(t.foreground)
            .when(d.code, (x) => x.font_family(this.mono())).child(text.text)))
          .when(text.more, (el) => el.child(h_flex().id("th-traj-detail-more").flex_none().gap(8).items_center()
            .child(div().text_size(11.5).text_color(t.dim).child(`Showing the first ${text.text.length.toLocaleString("en-US")} of ${m.text.length.toLocaleString("en-US")} characters`))
            .child(h_flex().id("th-traj-detail-all").on_click((_e, cx) => { cx.stop_propagation(); m.n *= 4; cx.notify(); })
              .flex_none().h(24).px(8).items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).child("Show more"))))
          .when(Boolean(m?.cut) && !text.more, (el) => el.child(div().id("th-traj-detail-kept").text_size(11.5).text_color(t.dim).child("Threads keeps the first 3,400 characters of a note between calls")))));
  }

  // A read call's detail: the heading line (its tag, name, time, start and close; a narrow one
  // leaves the time and the start to the Timing tab), then its tabs (tabview.js rowTabs): Input
  // and Output, each a body that scrolls, with the buttons (a line under the body, or in a short
  // pane at the right end of the tabs line: detailButtons), and Timing, a sheet of the call's
  // times and result with no buttons.
  // Each call's tab has a scroll area of its own id, so it starts at the top and a redraw keeps it.
  // Every text was cut when the read landed (detail.js callView); the draw cuts nothing, but
  // the $ line, a slice of at most two lines' characters.
  callDetail(t, d, r, inks, right, width) {
    const mono = this.mono();
    const k = d.kind ? LEDGER_KINDS[d.kind] : null;
    const ink = k ? inks[k.ink] ?? t.dim : t.muted;
    const tagInk = d.kind === "failed" ? t.blocked : ink;
    const c = this.calls.get(this.dwant.key) ?? null;
    const v = c?.view ?? null;
    const open = Boolean(r.open) || r.lk === "running" || r.lk === "noresult";
    const { kind, tabs, tab } = this.rowTabs(r, true);
    const h = this.detailH(right);
    const bodyW = right ? width ?? 300 : this.pw();
    // The body scrolls down and sideways: a text keeps its lines (each source line is one line,
    // as wide as it is), and what is around it (the fields, the states, the $ line, the line that
    // says what is shown) keeps the detail's width less its padding, so it stays in view while
    // the lines run past the edge.
    const inner = Math.max(0, bodyW - 24);
    const dim = (id, text) => div().id(id).w(inner).text_size(11.5).text_color(t.dim).child(text);
    const textBox = (id, text) => div().id(id).flex_none().self_start().whitespace_nowrap().text_size(12).text_color(t.foreground).font_family(mono).child(text);
    const openView = () => this.openOutput({ si: r.si, id: r.call, key: r.key, turn: r.turn, no: r.no, name: r.tool });
    // The tab's text in pages (pagepane.js), once it has them: [the rows drawn, between two
    // spaces as tall as the rows left out; the line that says what is shown, or null]. The rows
    // are measured, so the spaces fit at any zoom and the widest row keeps the sideways scroll.
    const pg = pageNow(this);
    const wake = (_e, cx) => { if (cx?.timer) this.fastWake(cx); };
    const paged = (pre) => {
      const P = pg.pager;
      const win = pageWindow(pg);
      const n = win.note;
      const act = (id, label, tip, fn) => (el) => el.child(button(`${pre}-${id}`, label, tip, fn));
      return [v_flex().id(`${pre}-win`).flex_none().self_start().min_w(P.wide).on_scroll_wheel(wake)
        .child(div().flex_none().h(win.top))
        .child(textBox(`${pre}-text`, win.text).on_size_change((size, cx) => { if (P.measure(win, size.width / this.zoom(), size.height / this.zoom())) cx.notify(); }))
        .child(div().flex_none().h(win.bottom)),
      n && h_flex().id(`${pre}-page`).w(inner).gap(6).items_center().flex_wrap().min_w(0)
        .child(div().text_size(11.5).text_color(t.dim).child(n.text))
        .when(n.retry, act("retry", "Retry", "Read it again", () => P.retry()))
        .when(n.earlier, act("earlier", "Earlier", "The rows before these", () => P.step(-1)))
        .when(n.later, act("later", "Later", "The rows after these", () => P.step(1)))];
    };
    // Until the read lands, the row's own text (the reader's 120 characters) stands for the input.
    const early = c?.whole == null && c?.input == null && r.text ? String(r.text) : null;
    const inputPart = (pre) => {
      const st = bodyState(c, "input", { open });
      if (st && early) return [textBox(`${pre}-text`, early), dim(`${pre}-state`, st)];
      if (st) return [dim(`${pre}-state`, st)];
      if (pg) return paged(pre).filter(Boolean);
      return [textBox(`${pre}-text`, v?.input?.text ?? String(c?.whole ?? c?.input ?? "")),
        v?.summary ? dim(`${pre}-summary`, `The summary only: ${c?.miss === "due" ? "the whole input is being read" : typeof c?.miss === "number" ? "the whole input could not be read" : "Threads does not read this agent's whole input"}`) : null].filter(Boolean);
    };
    const resultPart = (pre) => {
      const st = bodyState(c, "result", { open });
      const out = [];
      const said = callState(r);
      if (said) out.push(div().id(`${pre}-state-line`).w(inner).flex_none().text_size(11.5).text_color(t.dim).truncate().tooltip(said).child(said));
      const cmd = v?.command ?? (this.dwant.shell ? early : null);
      if (cmd) out.push(div().id(`${pre}-dollar`).w(inner).text_size(12).font_family(mono).text_color(t.dim).child(dollarText(cmd, bodyW, dollarRows(h))));
      // An interrupted call with no result: its state line has said so, and no result is to come.
      const over = r.interrupted && st === "No result yet";
      const [rows, note] = !st && pg ? paged(pre) : [];
      if (st && !over) out.push(dim(`${pre}-state`, st));
      else if (!st) out.push(h_flex().id(`${pre}-box`).flex_none().self_start().gap(8).items_start()
        .when(c?.err === true, (el) => el.child(div().flex_none().w(2).h_full().bg(t.blocked)))
        .child(rows ?? textBox(`${pre}-text`, v?.result?.text ?? "")), note);
      return out.filter(Boolean);
    };
    // Copy on Output copies the output alone, never the $ line; on Input, the whole input. A
    // text the read brought only the start of is read to its end first (copyWhole).
    const copyText = (which) => (which === "input" ? c?.whole ?? c?.input : c?.out);
    const part = (which) => (which === "input" ? v?.inputOf != null : Boolean(v?.outMore));
    const copying = this.dcopy?.key === this.dwant.key;
    // The click right after the id, where test/render-harness.js handlerAfterId finds it.
    const button = (id, label, tip, fn) => h_flex().id(id).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .flex_none().h(24).px(8).items_center().rounded(5).cursor_pointer()
      .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(label);
    // A figures tab (Timing) has no text to copy or open, so no buttons.
    const sheet = sheetTab(tab);
    const place = detailButtons(h, bodyW, tabsExtra(tabs));
    const acts = (which) => [
      ["th-traj-detail-copy", "copy", copying ? "Copying…" : "Copy", which === "input" ? "Copy the input" : "Copy the output", copyText(which) != null && copyText(which) !== "",
        (cx) => (part(which) ? copyWhole(this, cx, this.dwant, which) : copyNow(this, cx, copyText(which)))],
      ["th-traj-detail-view", "file-search", place === "words" ? "Viewer" : "Open in viewer", "Open the output in the viewer (o)", which === "result" && c?.out != null && c.out !== "", openView],
    ].filter((a) => a[4]);
    // Added to the row that holds them: the line under the body, or the tabs line.
    const addButtons = (row, which) => acts(which).reduce((el, [id, icon, label, tip, , fn]) => el.child(place === "icons"
      // As icons Copy has no word to change: while it reads, its icon is the spinner, lit.
      ? this.iconButton(t, id, copying && icon === "copy" ? "spinner" : icon, copying && icon === "copy" ? "Copying…" : tip, (_e, cx) => { fn(cx); cx.notify(); }, copying && icon === "copy")
      : button(id, label, tip, fn)), row);
    const figs = bodyW >= DETAIL_FIGS_MIN ? callHead(d.fields) : [];
    // Made inside the box's chain (head()), so its words come after the box's id.
    const head = () => h_flex().flex_none().h(34).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).bg(alpha(tagInk, 0.16)).text_size(11).text_color(tagInk).child(d.tag))
      .child(div().id("th-traj-detail-title").flex_1().min_w(0).truncate().text_size(12.5).font_semibold().when(d.code, (el) => el.font_family(mono))
        .when(titleCut(d.title, d.tag, figs, bodyW), (el) => el.tooltip(d.title)).child(d.title))
      .children(figs.map((x, j) => div().id(`th-traj-detail-fig-${j}`).flex_none().text_size(11.5).text_color(t.dim).child(x)))
      .child(this.iconButton(t, "th-traj-detail-close", "x", "Close the detail (Esc)", (_e, cx) => { this.tdetail = false; cx.notify(); }));
    const box = v_flex().id("th-traj-detail").flex_none().min_h(0).bg(t.background)
      .when(right, (el) => el.w(width ?? 300).h_full().border_l(1).border_color(t.border))
      .when(!right, (el) => el.w_full().h(h).border_t(1).border_color(t.border));
    const L = { ...TAB_NAMES, ...tabLabels(v) };
    // With four tabs, a detail under DETAIL_FIGS_MIN leaves the line count out of Output, so
    // the four names fit.
    if (tabs.length > 3 && bodyW < DETAIL_FIGS_MIN) L.result = TAB_NAMES.result;
    const tight = tabs.length > 4 && bodyW < TABS_TIGHT_W;
    // Input holds the input alone: the call's fields (its turn, start, time and result) are the
    // Timing tab's (core/timing.js callTiming).
    return box.child(head())
      .child(h_flex().id("th-traj-tabs").flex_none().h(32).px(10).gap(tight ? 3 : 6).items_center().border_b(1).border_color(t.border).children(this.tabButtons(t, kind, tabs, tab, L, tight))
        .when(place !== "line" && !sheet, (el) => addButtons(el.child(div().flex_1().min_w(0)), tab)))
      .child(sheet ? this.sheetBody(t, r, tab, inner, inks) : v_flex().id("th-traj-detail-body").flex_1().min_h(0)
        .child(v_flex().id(`th-traj-detail-scroll:${this.dwant.key}:${tab}`).flex_1().min_h(0).overflow_scrollbar().px(12).py(8).gap(6)
          .when(Boolean(pg?.handle), (el) => el.track_scroll(pg.handle).on_scroll_wheel(wake))
          .children(tab === "input" ? inputPart("th-traj-in") : resultPart("th-traj-out"))))
      .when(place === "line" && !sheet, (el) => el.child(addButtons(h_flex().id("th-traj-detail-buttons").flex_none().h(35).px(12).gap(6).items_center().border_t(1).border_color(t.border), tab)));
  }

  // The foot: the Chat's status line, with the Trajectory's numbers (ledger.js ledgerStatus).
  ledgerFoot(t, L, w) {
    // Until the first build is done, the line is left empty: its counts would be of the
    // newest turns only. It keeps its height. Until the session is read, it is not drawn
    // (statusShown).
    // A running turn's time counts to now: the pane draws again each second while it runs (tick).
    const groups = L.partial ? [] : ledgerStatus(L.totals, w, L.going, Date.now());
    return h_flex().id("th-status").flex_none().h(STATUS_H).px(12).gap(18).items_center().justify_center().overflow_hidden()
      .children(groups.map((g) => h_flex().id(`th-status-${g.key}`).gap(5).items_center().min_w(0).when(groups.length > 1, (el) => el.flex_none())
        .child(svg(ICON(g.icon)).flex_none().size(12).text_color(g.key === "failed" ? t.blocked : t.dim))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(g.text))));
  }

  footer(t) {
    const hint = (k, label) => (k === "?"
      ? h_flex().id("th-keys-hint").cursor_pointer().tooltip("Every key (?)")
        .on_click((_e, cx) => { cx.stop_propagation(); this.action("keys", cx); cx.notify(); })
      : h_flex()).flex_none().gap(4).items_center().child(this.kbd(t, k)).child(div().flex_none().whitespace_nowrap().text_size(11.5).text_color(t.dim).child(label));
    // One row: the hints that fit (footerHints), and a toast sits above them.
    return h_flex().id("th-footer").flex_none().pl(10).pr(16).py(7).gap(10).items_center().overflow_hidden().border_t(1).border_color(t.border)
      .on_size_change((size, cx) => {
        const h = size.height / this.zoom();
        if (Math.abs(h - (this.footerH ?? 0)) > 1) { this.footerH = h; cx.notify(); }
      })
      .children(this.footerHints().map(([k, label]) => hint(k, label)));
  }

  // The sheet's card: as tall as its keys (a 36 px title, 10 px padding above and below, each
  // group's 16 px name, 25 px a key row, 6 px gaps inside a group and 12 px between groups),
  // and no taller than the room between the header and the footer, where its list scrolls.
  keySheetWant(groups) {
    const rows = groups.reduce((n, [, items]) => n + items.length, 0);
    return 36 + 20 + groups.length * (16 + 6) + rows * 25 + (groups.length - 1) * 12 + 8;
  }
  keySheetH(groups) {
    const room = (this.rootH ?? 600) - 46 - this.footSpace() - 6;
    return Math.max(120, Math.min(this.keySheetWant(groups), room));
  }

  // ?: every key, grouped (ui.js keySheet), over the list between the header and the footer.
  // Esc, ?, the close button or a click outside the card closes it.
  keySheetView(t) {
    const close = (_e, cx) => { cx.stop_propagation(); this.keysOpen = false; cx.notify(); };
    // A whole panel over a scrim: only its edge is the floating one (ui.js floatStyle). The
    // lighter fill of the pill and the rail's card is too much at this size.
    const edge = this.floatLook(t).edge;
    // The key column fits the widest row's chips on one line where the pane has room (TRD-8).
    const col = this.pw() >= KEYS_COL_MIN ? KEYS_COL : KEYS_COL_NARROW;
    const row = ([keys, what]) => h_flex().gap(8).items_start().min_w(0)
      .child(h_flex().flex_none().w(col).gap(3).flex_wrap().children(keys.map((k) => this.kbd(t, k))))
      .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(what));
    const groups = keySheet(this.quoteKey, { outline: !this.pinnedPane, ledger: this.traj, call: this.traj && this.detailOpen() && this.dwant ? (this.detailTabs() ? "tabs" : true) : false, tabs: this.detailHasTabs(), inPane: this.traj && !this.trajPane, bottom: this.trajPane && this.trajDock === "bottom", timeline: this.tlCan(), herdr: this.modKeys ?? this.readModKeys() });
    const sheetH = this.keySheetH(groups);
    // Taller than its room: the list scrolls, and where Herdr has Scrollbar and its mode the bar
    // is drawn all the time, in a strip at the right edge, so the sheet shows there is more.
    const bar = this.cardBar && this.keySheetWant(groups) > sheetH;
    const list = v_flex().id("th-keys-list").flex_1().min_h(0)
      .when(bar, (el) => el.overflow_y_scroll().pr(12 + CARD_BAR_W)).when(!bar, (el) => el.overflow_y_scrollbar().pr(12)).pl(12).py(10).gap(12)
      .children(groups.map(([group, items]) => v_flex().gap(6)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(group))
        .children(items.map(row))));
    return div().id("th-keys-scrim").absolute().top(0).left(0).right(0).bottom(0).bg(alpha(t.background, 0.6))
      .on_click(close)
      // Nothing under the sheet takes the wheel (covered()).
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(v_flex().id("th-keys").absolute().top(46).left(10).right(10).h(sheetH)
        .rounded(8).border_1().border_color(edge).bg(this.solidFill(t)).shadow_md()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(h_flex().flex_none().h(36).px(12).gap(8).items_center().border_b(1).border_color(t.border)
          .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child("Keys"))
          .child(this.kbd(t, "?"))
          .child(this.iconButton(t, "th-keys-close", "x", "Close (Esc)", close)))
        .child(bar
          ? div().relative().flex_1().min_h(0).flex().flex_col().child(list)
            .child(div().absolute().top(0).bottom(0).right(0).w(CARD_BAR_W).child(gpuiBase.Scrollbar.vertical("th-keys-list").mode("always").absolute().top(0).bottom(0).left(0).right(0)))
          : list));
  }

  // i: the Turn card, with the selected turn's numbers and what each means (detailRows). It
  // opens beside the info icon of the turn's Worked for line (lineIcon), follows the
  // selection, so ↑ ↓ compare turns, and closes with i, Esc or any press. On Herdr before
  // 0.1.15 (no Popup) it sits over the bottom of the pane instead, like the ? sheet.
  cardW() { return Math.min(420, Math.min(replyWidth(this.width), this.prose()) + 8); }
  // hover: the HoverCard's copy, with no close mark, since moving off closes it.
  detailsCard(t, turn, up = false, hover = false) {
    const row = ([label, value, what, under]) => h_flex().gap(14).items_start().min_w(0)
      .child(div().flex_none().w(78).text_size(12.5).line_height("18px").text_color(t.muted).child(label))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(12.5).line_height("18px").text_color(t.foreground).child(value))
        .when(Boolean(under), (el) => el.child(div().text_size(11.5).line_height("16px").font_family(this.mono()).text_color(this.labelInk(t, t.popover)).child(under)))
        .child(div().text_size(11.5).line_height("16px").text_color(t.dim).child(what)));
    return v_flex().id(hover ? "th-details-hover" : "th-details").w(this.cardW()).when(up, (el) => el.mb(4)).when(!up, (el) => el.mt(4))
      .rounded(10).border_1().border_color(t.border).bg(this.solidFill(t)).shadow_md()
      .child(h_flex().flex_none().h(34).px(12).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(`Turn #${this.no(turn)}`))
        .child(this.kbd(t, "i"))
        .when(!hover, (el) => el.child(div().flex_none().size(22).flex().items_center().justify_center().child(svg(ICON("x")).size(13).text_color(t.dim)))))
      .child(v_flex().px(12).pb(12).gap(8).children(this.detailRows(turn).map(row)));
  }
  // The card's height before it is drawn: the head, then each row's value, counts and
  // explanation, wrapped at the card's text width.
  // Kept per turn and card width, since every settled line on screen carries a card.
  cardH(turn) {
    const w = this.cardW();
    const rows = this.detailRows(turn);
    const m = (this.cardHMemo ??= new WeakMap());
    const hit = m.get(turn);
    if (hit && hit.w === w && hit.rows === rows) return hit.h;
    const per = Math.max(10, Math.floor((w - 24 - 78 - 14) / 6.2));
    const h = 34 + 12 + rows.reduce((acc, [, , what, under], i) => acc + (i ? 8 : 0) + 18 + 2 + (under ? 18 : 0) + wrappedLines(what, per) * 16, 0);
    m.set(turn, { w, rows, h });
    return h;
  }
  // Down from the icon, or up when the line sits low in the pane and the card would not fit
  // under it. The list says which items it drew, not where, so the line's height in the pane
  // is worked out from the item sizes: how far the first drawn item is scrolled off is what
  // keeps the last drawn item on screen and the next one off (exact at the end of the list).
  detailsDir(itemKey, turn) {
    const rows = this.rowsMemo ?? [];
    const sizes = this.sizesMemo ?? [];
    const i = this.rowIndex(itemKey);
    const [a, b] = this.viewRange ?? [0, 0];
    if (i < a || i >= b) return "down";
    let all = 0;
    for (let k = a; k < b; k++) all += sizes[k] ?? 0;
    const last = sizes[b - 1] ?? 0;
    const H = this.listH;
    const lo = Math.max(0, all - last - H);
    const hi = b >= rows.length ? Math.max(lo, all - H) : Math.max(lo, Math.min(sizes[a] ?? 0, all - H));
    let y = b >= rows.length ? -Math.max(0, all - H) : -(lo + hi) / 2;
    for (let k = a; k < i; k++) y += sizes[k] ?? 0;
    // An open turn's line item has the line at its top; a closed row has it over the start of
    // the reply and the strip.
    const sh = rows[i].shape;
    const under = (sh?.reply?.length ?? 2) * this.rt().line + (sh?.rMore ? ROW.MORE : 0) + ROW.GAP + ROW.ACTS + ROW.PAD_B;
    y += itemKey.startsWith("rhead:") ? ROW.GAP + ROW.LINE : (sizes[i] ?? 0) - under;
    const h = this.cardH(turn) + 4;
    return y + h > H && y - ROW.LINE > h ? "up" : "down";
  }
  detailsTurn() { return this.detailsOpen && this.sel ? this.findTurn(this.sel) : null; }
  detailsView(t) {
    const turn = this.detailsTurn();
    if (!turn) return div();
    return h_flex().absolute().bottom(this.footSpace() + 8).left(0).right(0).px(8).justify_center()
      .on_click((_e, cx) => { cx.stop_propagation(); this.detailsOpen = false; cx.notify(); })
      .child(this.detailsCard(t, turn).mt(0));
  }

  // True when the shown turns span more than one day (day dividers, and [ ] moves by day).
  manyDays() {
    const days = new Set();
    for (const s of this.sessions) for (const t of s.turns) { days.add(t.day ?? dayKey(t.ts)); if (days.size > 1) return true; }
    return false;
  }

  // ---- the rail ----
  // On the list's right edge (or left, railSide), in place of the scrollbar, in the list's
  // own view: one tick per turn, 9 px apart at every length, in a window of at most 60% of
  // the list's height and 540 px (ui.js railWindow) that follows the turns on screen. Turns
  // on screen are brighter, the selected turn's tick is longer, a pinned turn's takes the
  // accent colour and the running turn's pulses. A search dims the turns it leaves out. A
  // click brings the turn level with its tick (railJump).
  // A pane too narrow for a whole 70 character line hides the rail (ui.js railRoom), as Codex
  // hides its side rail.
  railShown() {
    return this.view !== "pinned" && !this.pinnedPane && !this.outlined() && (this.railTurns?.length ?? 0) > 1 && railRoom(this.pw(), this.prefs.textSize);
  }
  // The ticks are made once per list of turns and set of pins; on each draw only the window,
  // the selection and the turns on screen are worked out, and only the ticks in the window
  // are drawn (60 at most at any length). Making every tick on every draw, with a pin lookup
  // per turn, took about half of Herdr's time for a draw in a session of 2,000 turns.
  railTicks() {
    const list = this.railTurns ?? [];
    this.pinnedAll();
    const pins = this.pinTurns ?? new Set();
    let base = this.railMemo;
    if (!base || base.list !== list || base.pins !== pins) {
      const all = [];
      const at = new Map();
      const pinAt = [];
      let liveAt = -1;
      list.forEach((x, i) => {
        at.set(x.key, i);
        const prev = list[i - 1];
        const pinned = pins.has(x.turn);
        if (pinned) pinAt.push(i);
        if (x.live) liveAt = i;
        all.push({ key: x.key, last: x, turns: [x], dayStart: Boolean(prev && x.day && x.day !== prev.day), pinned, live: Boolean(x.live), miss: Boolean(x.miss) });
      });
      base = this.railMemo = { list, pins, all, at, pinAt, liveAt };
    }
    const { all } = base;
    const n = all.length;
    // Which turns are on screen, from the range the list last drew.
    const rows = this.rowsMemo ?? [];
    const [a, b] = this.viewRange ?? [0, 0];
    const on = new Set();
    let lo = Infinity;
    let hi = -1;
    for (let i = a; i < Math.min(b, rows.length); i++) {
      const k = rowTurnKey(rows[i]);
      const gi = k ? base.at.get(k) : undefined;
      if (gi != null) { on.add(gi); lo = Math.min(lo, gi); hi = Math.max(hi, gi); }
    }
    // The window stays where it is while the pointer is on the rail (railOn) or its card
    // (railCardOn), and after a dot brought a turn into it until the list moves (railHeld);
    // otherwise it follows the list.
    const range = `${a}:${b}`;
    if (this.railHeld && this.railHeld !== range) this.railHeld = null;
    // A card that closed (its tick left the window) without telling the pointer left it.
    if (!this.railHover) this.railCardOn = false;
    const held = Boolean(this.railOn || this.railCardOn || this.railHeld);
    const day = (i) => all[i].dayStart;
    const W = railWindow(n, day, Math.max(0, this.listH), this.railTop ?? 0, held || hi < 0 ? null : [lo, hi], !held && Boolean(this.follow));
    this.railTop = W.top;
    this.railCut = W.cut;
    const end = W.top + W.count;
    const sel = this.sel ? base.at.get(this.sel) : undefined;
    const ticks = [];
    for (let i = W.top; i < end; i++) {
      const j = i - W.top;
      let fade = 1;
      if (W.top > 0 && j < RAIL.FADE.length) fade = RAIL.FADE[j];
      if (end < n && end - 1 - i < RAIL.FADE.length) fade = Math.min(fade, RAIL.FADE[end - 1 - i]);
      ticks.push({ ...all[i], i, sel: i === sel, inView: on.has(i), fade, dayStart: j > 0 && all[i].dayStart });
    }
    // A pin or the running turn past an end: the nearest one, the running turn first.
    const past = (above) => {
      const live = base.liveAt >= 0 && (above ? base.liveAt < W.top : base.liveAt >= end) ? base.liveAt : -1;
      if (live >= 0) return { i: live, live: true };
      let pin = -1;
      for (const p of base.pinAt) if (above ? p < W.top && p > pin : p >= end && (pin < 0 || p < pin)) pin = p;
      return pin >= 0 ? { i: pin, live: false } : null;
    };
    return { L: { pitch: RAIL.MAX, mark: 2 }, ticks, n, cut: W.cut, top: W.top, dotTop: W.cut ? past(true) : null, dotBottom: W.cut ? past(false) : null };
  }
  // The wheel on the rail moves its window a tick at a time (9 px of a touchpad's travel, or a
  // line from a wheel that counts lines) and the list stays: the rail is drawn over the list,
  // so its handler runs first and stops the event there. A window that is not cut has nothing
  // to move, and the wheel goes on to the list.
  railWheel(e, cx) {
    if (!this.railCut) return;
    cx.stop_propagation();
    const lines = Number(e?.delta_lines?.y) || 0;
    let steps;
    if (lines) steps = Math.sign(lines) * Math.max(1, Math.round(Math.abs(lines)));
    else {
      this.railAcc = (this.railAcc ?? 0) + (Number(e?.delta?.y) || 0);
      steps = Math.trunc(this.railAcc / RAIL.MAX);
      this.railAcc -= steps * RAIL.MAX;
    }
    if (e?.touch_phase === "ended" || e?.touch_phase === "cancelled") this.railAcc = 0;
    if (!steps) return;
    this.readerMoved();
    // Up (a positive delta, as for the list) shows earlier turns.
    this.railTop = Math.max(0, (this.railTop ?? 0) - steps);
    this.railOn = true;
    cx.notify();
  }
  // A press on an end's dot: its turn comes into the window, and the list stays where it is.
  railReveal(i, cx) {
    const base = this.railMemo;
    if (!base) return;
    this.readerMoved();
    const W = railWindow(base.all.length, (k) => base.all[k].dayStart, Math.max(0, this.listH), this.railTop ?? 0, [i, i], false);
    this.railTop = W.top;
    const [a, b] = this.viewRange ?? [0, 0];
    this.railHeld = `${a}:${b}`;
    cx.notify();
  }
  railTip(k) {
    const a = k.turns[0].turn;
    const text = String(a.prompt ?? "").replace(/\s+/g, " ").trim();
    const cut = text.length > 60 ? `${text.slice(0, 59)}…` : text;
    return [`#${this.no(a)}`, k.live ? "now" : fmtTime(a.ts), k.pinned ? "pinned" : null, cut || null].filter(Boolean).join(" · ");
  }
  // The rail card (Herdr 0.1.15, Popup): a first line with the day, the time and the number
  // ("Yesterday · 3:48 PM · #7", the running turn "Today · now · #149") and a pin when the turn
  // is pinned; for an agent message (sent, or matched by a sender rule) its icon and label on
  // a 15 px line; the prompt on two lines; the reply on three, flattened (a table's cells joined
  // with a middle dot, code as "[code]"), or "Working · 0:48" for the running turn. A turn with
  // no reply shows its prompt alone.
  // The reply is flattened once per hovered turn (railReplyMemo), from its first 600
  // characters.
  railCard(k) {
    const a = k.turns[0].turn;
    // The person's own words, as the Pinned rows show them: a quoted line is not the prompt.
    const text = pinPromptText(String(a.prompt ?? "")).replace(/\s+/g, " ").trim();
    const body = clipPrompt(text, 2, RAIL.CARD_CHARS, 200).text;
    let reply = null;
    const st = k.live ? this.liveState(theme(), a) : null;
    if (st) reply = [st.stopped ? st.label : "Working", this.liveClock(st, a)].filter(Boolean).join(" · ");
    else {
      const m = this.railReplyMemo;
      if (m?.turn === a) reply = m.text;
      else {
        const flat = flattenMd(String(this.replyText(a) ?? "").slice(0, 600), 200);
        reply = flat ? clipPrompt(flat, 3, RAIL.REPLY_CHARS, 200).text : null;
        this.railReplyMemo = { turn: a, text: reply };
      }
    }
    return { day: railDay(a.ts), rest: [st && !st.stopped ? "now" : fmtTime(a.ts), `#${this.no(a)}`].join(" · "), pinned: k.pinned, body, reply, origin: senderOrigin(a.sender),
      who: a.agent ? senderLabel(a.sender, 400) : null, icon: a.agent ? senderIcon(a.sender) : null };
  }
  // The rail's side: "right" (the default) or "left" (settings railSide). Only the lane, the
  // side the ticks grow toward and the side the card opens on move.
  railLeft() { return this.prefs.railSide === "left"; }
  railView(t) {
    const { L, ticks, cut, dotTop, dotBottom } = this.railTicks();
    const busy = this.liveState(t).color;
    const look = railLook(this.side());
    const left = this.railLeft();
    // The peak: each tick's width from its distance in px to the hovered tick, set in the draw
    // that opens the card. Distances count the day gaps.
    // Under the settings card or the keys sheet the rail takes no hover, press or wheel.
    const quiet = this.covered();
    const hi = quiet || this.railHover == null ? -1 : ticks.findIndex((k) => k.key === this.railHover);
    let ys = null;
    if (hi >= 0) {
      ys = [];
      let y = 0;
      ticks.forEach((k, i) => { if (i && k.dayStart) y += RAIL.DAY; ys.push(y); y += L.pitch; });
    }
    // The pointer on the rail holds its window (railTicks).
    const rail = v_flex().id("th-rail").absolute().top(RAIL.PAD).bottom(RAIL.PAD).w(look.lane).justify_center()
      .when(!quiet, (el) => el
        .on_hover((on, cx) => { if (Boolean(on) !== Boolean(this.railOn)) { this.railOn = Boolean(on); if (!on) cx.notify(); } })
        .on_scroll_wheel((e, cx) => this.railWheel(e, cx)));
    // A cut end has a 9 px row past it, holding a dot for a pin or the running turn that lies
    // that way; a press brings it into the window.
    const endRow = (id, d, above) => {
      const row = div().id(id).flex_none().relative().w(look.lane).h(L.pitch);
      if (!d) return row;
      const turn = this.railMemo.all[d.i].turns[0].turn;
      const dot = div().absolute().top((L.pitch - RAIL.DOT) / 2).size(RAIL.DOT).rounded(RAIL.DOT / 2).bg(d.live ? busy : t.accent)
        .when(d.live, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
      const place = left ? dot.left(look.right + 3) : dot.right(look.right + 3);
      if (quiet) return row.child(place);
      return row.cursor_pointer().tooltip(`${d.live ? "Working" : "Pinned"} #${this.no(turn)} ${above ? "above" : "below"}`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.railReveal(d.i, cx); })
        .child(place);
    };
    return (left ? rail.left(0).items_start() : rail.right(0).items_end())
      .when(cut, (el) => el.child(endRow("th-rail-up", dotTop, true)))
      .children(ticks.map((k, i) => {
        const hot = i === hi;
        const color = k.live ? busy : k.pinned ? t.accent : k.sel || hot ? t.foreground : k.inView ? t.muted : t.dim;
        const op = (k.miss && !hot ? 0.16 : k.live || k.pinned || k.sel || k.inView || hot ? 1 : 0.5) * (hot ? 1 : k.fade);
        const own = k.sel ? look.sel : look.mark;
        const swell = ys ? Math.max(own, railSwell(look.mark, look.peak, Math.abs(ys[i] - ys[hi]))) : own;
        // A clicked tick (railGrow): out to its grow width at the usual slide, then back over
        // the flash's fade, so the two fade together.
        const grow = this.railGrow?.key === k.key ? this.railGrow : null;
        const w = grow?.on ? look.grow : swell;
        // The mark hangs from the pane's edge and grows inward; it is placed by hand so the
        // peak can be wider than the lane leaves beside the inset.
        // Herdr slides a change of width over 90 ms by itself (round 7, the slide): the draw
        // only sets the new width, and no timer runs in the mod.
        const mark = div().id(`th-mark-${k.i}`).absolute().top(Math.floor((L.pitch - L.mark) / 2)).w(w).h(L.mark).rounded(1).bg(color).opacity(op)
          .transition("width", { duration: grow && !grow.on ? FLASH.FADE : RAIL.SLIDE_MS, easing: "ease-out" })
          .when(k.live, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
        const still = div().id(`th-tick-${k.i}`).flex_none().relative().w(look.lane).h(L.pitch)
          .when(k.dayStart, (el) => el.mt(RAIL.DAY))
          .child(left ? mark.left(look.right) : mark.right(look.right));
        if (quiet) return still;
        const tick = still.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.railClick(k.key, cx); });
        // On Herdr 0.1.15 a hovered tick shows the card beside it, on the rail's inner side;
        // before that, the one-line tooltip.
        if (!Popup) return tick.tooltip(this.railTip(k));
        return Popup.new(`th-tick-card-${k.i}`, tick.on_hover((on, cx) => {
          // A click closed this tick's card (railCardClose): it stays closed until the pointer
          // leaves the tick.
          if (on && this.railQuiet === k.key) return;
          if (on) { this.railHover = k.key; this.railLeave = null; this.railQuiet = null; cx.notify(); return; }
          if (this.railQuiet === k.key) this.railQuiet = null;
          if (this.railHover !== k.key || this.railCardOn) return;
          // The card stays 200 ms after the pointer leaves its tick, so it can cross to the
          // card (whose own hover then keeps it); another tick's hover cancels the wait.
          const leave = (this.railLeave = {});
          this.after(cx, RAIL.CARD_KEEP_MS, (cx) => {
            if (this.railLeave !== leave) return;
            this.railLeave = null;
            if (this.railHover === k.key && !this.railCardOn) { this.railHover = null; cx.notify(); }
          });
        })).anchor(left ? "left_center" : "right_center").when(hot, (el) => el.content(this.railCardView(t, k).id("th-rail-card-box")
          .on_hover((on, cx) => {
            // The pointer on the card keeps it open and holds the window.
            this.railCardOn = Boolean(on);
            if (on) { this.railHover = k.key; this.railLeave = null; }
            else if (this.railHover === k.key && !this.railOn) { this.railHover = null; cx.notify(); }
          })));
      }))
      .when(cut, (el) => el.child(endRow("th-rail-down", dotBottom, false)));
  }
  railCardView(t, k) {
    const c = this.railCard(k);
    // Its colours stand off the list, as a toast's do (ui.js floatStyle).
    const f = this.floatLook(t);
    const card = v_flex().id("th-rail-card").w(Math.min(RAIL.CARD_W, Math.max(120, this.width - 44))).px(10).py(7).gap(2)
      .rounded(8).border_1().border_color(f.edge).bg(f.fill).shadow_md();
    // Clear of the peak, which reaches past the lane by what it outgrows the room beside the
    // inset (6 px at the usual 32 px lane and 14 px inset). Padding on a box around the card,
    // since the Popup pins the card's outer corner and a margin on that side is not counted.
    const look = railLook(this.side());
    const gap = RAIL.CARD_GAP + Math.max(0, look.peak + look.right - look.lane);
    const box = div().flex_none();
    return (this.railLeft() ? box.pl(gap) : box.pr(gap)).child(card
      .child(h_flex().h(15).gap(4).items_center().text_size(11).line_height("15px").min_w(0)
        .when(Boolean(c.day), (el) => el.child(div().flex_none().text_color(f.muted).child(c.day)).child(div().flex_none().text_color(f.dim).child("·")))
        .child(div().min_w(0).truncate().text_color(f.dim).child(c.rest))
        .child(div().flex_1())
        // The pin: accent when pinned; a press pins or unpins the card's turn, as p does.
        .child(div().id("th-rail-card-pin").flex_none().size(15).flex().items_center().justify_center().rounded(3).cursor_pointer()
          .text_color(c.pinned ? f.accent : f.dim).hover((s) => s.bg(f.hover).text_color(c.pinned ? f.accent : f.ink))
          .tooltip(`${c.pinned ? "Unpin" : "Pin"} #${this.no(k.turns[0].turn)} (p)`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.readerMoved(); this.togglePin(k.key, cx); cx.notify(); })
          .child(svg(ICON("pin")).size(11))))
      // An agent message, sent or matched by a sender rule: its icon and label, as in the list.
      .when(Boolean(c.who), (el) => el.child(h_flex().h(15).gap(5).items_center().min_w(0).text_size(11).line_height("15px")
        .child(svg(ICON(c.icon)).size(11).flex_none().text_color(f.label))
        .child(this.labelView(senderParts(k.turns[0].turn.sender, 400), f.label, null))))
      .when(Boolean(c.body), (el) => el.child(div().text_size(12.5).line_height("18px").max_h(36).overflow_hidden().font_medium().text_color(f.ink).child(c.body)))
      .when(Boolean(c.reply), (el) => el.child(div().text_size(12).line_height("17px").max_h(51).overflow_hidden().text_color(f.muted).child(c.reply))));
  }
  // A click on a tick (or its card) brings the turn level with the tick, where the eyes are
  // (landPlan): its first line about the tick's height, never under the floating top.
  // The flash on a turn a jump landed on: a tint of accent over its items (FLASH.ALPHA), drawn
  // at full strength once the scroll is done, then faded out by Herdr itself (transition on
  // opacity, FLASH.FADE ms), then dropped. No rows change and no timer redraws the fade.
  flashTurn(key, cx) {
    if (!key) return;
    const n = (this.flashN ?? 0) + 1;
    this.flashN = n;
    this.after(cx, FLASH.AFTER, (cx) => { if (this.flashN === n) { this.flash = { key, on: true, n }; cx.notify(); } });
    this.after(cx, FLASH.AFTER + 40, (cx) => { if (this.flashN === n && this.flash) { this.flash = { ...this.flash, on: false }; this.railGrowEnd(key); cx.notify(); } });
    this.after(cx, FLASH.AFTER + 40 + FLASH.FADE + 60, (cx) => { if (this.flashN === n) { this.flash = null; if (this.railGrow?.key === key && !this.railGrow.on) this.railGrow = null; cx.notify(); } });
  }
  // The owner's experiment, 17 Nov: "If you clicked it, the line would briefly extend, then
  // flash, and they would all fade out together so you see which one you clicked on." A
  // clicked tick grows to look.grow (railGrow on); when the turn's flash starts to fade, the
  // tick shrinks back over the same FLASH.FADE (railGrowEnd), and both are dropped together.
  // If no flash comes (the jump found nothing), RAIL.GROW_KEEP_MS shrinks it anyway.
  railGrowStart(key, cx) {
    const g = (this.railGrow = { key, on: true });
    this.after(cx, RAIL.GROW_KEEP_MS, (cx) => {
      if (this.railGrow !== g) return;
      this.railGrow = { key, on: false };
      cx.notify();
      this.after(cx, FLASH.FADE + 60, (cx) => { if (this.railGrow?.key === key && !this.railGrow.on) { this.railGrow = null; cx.notify(); } });
    });
  }
  // A click on a tick: its card closes, the tick grows, and the turn comes up level with it.
  railClick(key, cx) {
    this.readerMoved();
    this.railCardClose(key);
    this.railGrowStart(key, cx);
    this.railJump(key, cx);
  }
  railGrowEnd(key) {
    if (this.railGrow?.on && this.railGrow.key === key) this.railGrow = { key, on: false };
  }
  // A click on a tick closes its card, so the card does not cover the turn the click brings
  // up, and keeps it closed while the pointer stays on that tick (railQuiet).
  railCardClose(key) {
    this.railHover = null;
    this.railCardOn = false;
    this.railLeave = null;
    this.railQuiet = key;
  }
  railJump(key, cx) {
    const y = this.railTickY(key);
    this.openWait = null;
    this.toList();
    this.sel = key;
    this.follow = false;
    this.toBottom = false;
    this.scrollTo = { key, how: "head", flash: true, ...(y == null ? {} : { at: Math.max(0, y - ROW.PAD_T - 10) }) };
    cx.notify();
  }
  // A drawn tick's middle, in px down the list's box: the rail's ticks are centred in it,
  // RAIL.PAD in from each end, with a 9 px row past each cut end.
  railTickY(key) {
    const { L, ticks, cut } = this.railTicks();
    let y = cut ? L.pitch : 0;
    let at = null;
    for (const k of ticks) {
      if (k.dayStart) y += RAIL.DAY;
      if (k.key === key) at = y + L.pitch / 2;
      y += L.pitch;
    }
    if (at == null) return null;
    const total = y + (cut ? L.pitch : 0);
    return RAIL.PAD + Math.max(0, (this.listH - 2 * RAIL.PAD - total) / 2) + at;
  }

  // The fill of a card drawn over the list (the settings card, the Turn card, the ? sheet):
  // the popover colour over the pane's background, as one opaque colour. Some themes give
  // popover with alpha, which would let the list show through. The pill, the rail's card and
  // a toast take their fill from floatLook and toastLook, opaque too.
  solidFill(t) {
    const k = `${t.background}|${t.popover}|${t.raised}`;
    const m = (this.fillMemo ??= new Map());
    let v = m.get(k);
    if (v == null) {
      v = over(t.popover ?? t.raised, over(t.background, "#000000"));
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }

  // The Jump to latest pill: it floats at the bottom centre of the list while the end of the
  // list is off screen, in the list's own view (not the outline or the Pinned view). A down
  // arrow leads its label, and a dot leads both while something new came in below the screen.
  // Not while the list is on its way to the end (pinningUntil, from the frame that asks for the
  // end until a layout shows it): a following list's frame a write comes in still has the old
  // offset, and the end lands after it.
  pillShown() {
    return this.bottomShown === false && !(Date.now() < (this.pinningUntil ?? 0)) && this.view !== "pinned" && !this.pinnedPane && !this.outlined();
  }
  // The colours of a surface that floats over the list (the pill, the rail's card; the ? sheet's edge),
  // kept per theme: they are searched for (ui.js floatStyle), and the pill is drawn every frame.
  floatLook(t) {
    const k = `${t.background}|${t.foreground}|${t.popover}|${t.raised}|${t.border}|${t.muted}|${t.dim}|${t.accent}|${t.ansi5}|${t.hover}`;
    const m = (this.floatMemo ??= new Map());
    let v = m.get(k);
    if (!v) {
      v = floatStyle(t);
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }
  pillView(t) {
    const dot = this.unseen === true;
    // Its colours stand off the list, as a toast's do.
    const look = this.floatLook(t);
    return h_flex().absolute().bottom(this.footSpace() + PILL_GAP).left(0).right(0).justify_center()
      .child(h_flex().id("th-latest-pill").flex_none().h(PILL_H).px(12).gap(6).items_center().rounded(PILL_H / 2)
        .bg(look.fill).border_1().border_color(look.edge).shadow_md().cursor_pointer()
        .text_size(12).text_color(look.ink).hover((s) => s.bg(look.hover))
        .tooltip(dot ? "New below · jump to latest (End)" : "Jump to latest (End)")
        // The click stops here, so nothing under the pill takes it (a row, a pin's button). The
        // press-down goes on, so Herdr still focuses the pane on it.
        .on_click((_e, cx) => { cx.stop_propagation(); this.action("latest", cx); cx.notify(); })
        .when(dot, (el) => el.child(div().id("th-latest-pill-dot").flex_none().size(6).rounded(3).bg(t.accent)))
        .child(svg(ICON("arrow-down")).size(12).flex_none().text_color(look.muted))
        .child(div().flex_none().child("Jump to latest")));
  }

  // A toast's colours for a tone, kept per theme: they are searched for, and a toast is drawn
  // every frame it shows.
  toastLook(t, tone) {
    const k = `${t.background}|${t.foreground}|${t.popover}|${t.raised}|${t.border}|${t.muted}|${t[TOAST_TONES[tone] ?? TOAST_TONES.info]}|${t.accent}|${tone}`;
    const m = (this.toastMemo ??= new Map());
    let v = m.get(k);
    if (!v) {
      v = toastStyle(t, tone);
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }

  toastView(t) {
    // Just above the footer, whose hints can wrap to two lines, and above the pill.
    const pill = this.pillShown() ? PILL_H + PILL_GAP : 0;
    const look = this.toastLook(t, this.toast.tone ?? toastTone(this.toast.icon));
    return h_flex().absolute().bottom(this.footSpace() + 6 + pill).left(0).right(0).justify_center()
      // It takes the click, so a click on it reaches nothing under it: a row, or a pin's unpin
      // button it covers (pinButtons). The press-down goes on, so Herdr still focuses the pane.
      // Its colours stand off the list (ui.js toastStyle): a fill a clear step from the
      // background and an edge and icon in the tone's colour.
      .child(h_flex().id("th-toast").min_h(32).max_w(Math.max(120, this.width - 24)).px(12).py(6).gap(7).items_center().rounded(8).bg(look.fill).border_1().border_color(look.edge).shadow_md()
        .on_click((_e, cx) => cx.stop_propagation())
        .text_size(12.5).text_color(look.ink)
        .child(svg(ICON(this.toast.icon ?? "check")).size(13).flex_none().text_color(look.mark))
        .child(div().min_w(0).max_h(44).overflow_hidden().child(this.toast.text)));
  }
}
// Some of the pane's methods are written in files of their own (docs/develop.md), each in a class that
// only holds them. Each is copied onto the pane's class here with its own descriptor, as if written
// above. No name may be written twice (test/parts.test.js).
for (const part of [CardMethods, TrajViewMethods, HoldMethods, DockMethods, TabViewMethods]) for (const k of Object.getOwnPropertyNames(part.prototype)) if (k !== "constructor") Object.defineProperty(Threads.prototype, k, Object.getOwnPropertyDescriptor(part.prototype, k));
