// agent-threads: what the Trajectory pane draws its rows (the ledger) with: each kind's look,
// the inks, the columns and layout at a width, the words of a time, a heading, the status line
// and the detail. Pure JavaScript with no Herdr imports, tested under bun
// (test/ledger.test.js); main.js draws what this returns.
//
// The rows themselves, their totals and the filters are data, made in core/ledger.js from the
// reader's turns, where the session server can run them too. They are given from here under
// the same names, so what draws them asks one file. Every row is LEDGER_ROW px, the heading
// too, so the list knows every offset without measuring.
//
// A row keeps its kind (lk), and what each kind looks like is in one table (LEDGER_KINDS),
// so a colour per kind is one change there. Each kind has an ink (TRAJ_INKS, trajInks) and a
// lane (Input, Model or Tools: core/ledger.js ROW_LANES), which the filter buttons go by.

import { fmtClock, fmtCount, fmtTokens, fmtDuration, fmtTime } from "./core/turns.js";
import { STATUS_LOADING, callTime } from "./ui.js";
import { kindWords } from "./core/words.js";
import { resultText, readSettles } from "./core/timing.js";
import {
  ROW_LANES, laneOf, turnRunning, sessionHasEnds, ledgerTurn, ledgerTotals, newTotals, addTotals, joinTotals, workedAt,
  ALL_ROWS, filterOn, passes, filterRows, toggleFilter, ledgerItems, ledgerJoin, readingTurn, ledgerBuild, agentWritesEnds, stopSign, lastSeen, STOP_QUIET_MS,
} from "./core/ledger.js";

// The rows, totals and filters (core/ledger.js), under the names they had here.
export {
  laneOf, turnRunning, sessionHasEnds, ledgerTurn, ledgerTotals, newTotals, addTotals, joinTotals, workedAt,
  ALL_ROWS, filterOn, passes, filterRows, toggleFilter, ledgerItems, ledgerJoin, readingTurn, ledgerBuild, agentWritesEnds, stopSign, lastSeen, STOP_QUIET_MS,
};

export const LEDGER_ROW = 24;
// The pane's heading, as tall as the Pinned pane's.
export const LEDGER_HEAD = 40;
// The filter bar under the heading, from FILTER_MIN px wide.
export const LEDGER_FILTERS = 34;

// Each kind of row: its mark (an icon file, or a drawn "dot", "ring", "square"), the theme
// colour of its words (tone, a theme key) and whether the words are in the code face; its ink
// (the bar, the icon square's tint and the detail's tag, trajInks), the word on that tag, and
// its lane (null: none), which is the data's (core/ledger.js ROW_LANES).
const LOOKS = {
  you: { mark: "user", tone: "foreground", ink: "user", tag: "User", label: "User message" },
  agent: { mark: "bot", tone: "muted", ink: "agent", tag: "Agent", label: "Agent message" },
  context: { mark: "reply", tone: "muted", ink: "context", tag: "Context", label: "Background update" },
  text: { mark: "list", tone: "muted", ink: "model", tag: "Model", label: "Text" },
  reply: { mark: "list", tone: "foreground", ink: "model", tag: "Reply", label: "Reply" },
  tool: { mark: "dot", tone: "foreground", code: true, ink: "tools", tag: "Tool", label: "Tool call" },
  failed: { mark: "x", tone: "foreground", code: true, ink: "failed", tag: "Failed", label: "Failed call", accent: "blocked" },
  running: { mark: "ring", tone: "foreground", code: true, ink: "tools", tag: "Tool", label: "Running" },
  noresult: { mark: "ring", tone: "foreground", code: true, ink: "tools", tag: "Tool", label: "No result", faint: true },
  subagent: { mark: "bot", tone: "foreground", ink: "sub", tag: "Subagent", label: "Subagent" },
  more: { mark: null, tone: "dim", ink: "context", tag: "More", label: "More calls" },
  stop: { mark: "square", tone: "muted", ink: "context", tag: "Stop", label: "Interrupted" },
};
export const LEDGER_KINDS = Object.freeze(Object.fromEntries(Object.entries(LOOKS).map(([lk, { label, ...look }]) => [lk, { ...look, lane: ROW_LANES[lk], label }])));

// The inks, each a tint like every other kind's: the user's messages blue, agent messages
// amber, the model violet, tool calls teal (a subagent's call the same teal at SUB_ALPHA), a
// failed call the theme's red, context the theme's dim. One shade per bar, and no gradient.
export const TRAJ_INKS = Object.freeze({
  user: Object.freeze({ light: "#2563EB", dark: "#7BA2FF" }),
  agent: Object.freeze({ light: "#87643A", dark: "#CC9A5E" }),
  model: Object.freeze({ light: "#7A48C0", dark: "#C49BEE" }),
  tools: Object.freeze({ light: "#1C7A6D", dark: "#5DBCAA" }),
  // The ledger row's small bar for an unfinished call, running or with no result.
  open: Object.freeze({ light: "#878C96", dark: "#747882" }),
});
export const SUB_ALPHA = 0.45;
// The user's colour: "blue" (the default) or "plain" (the text colour). The one place a
// setting can feed later.
export const USER_COLOR = "blue";
// Each ink as a colour for a theme t ({ foreground, dim, blocked }); dark: the theme is dark.
// sub is the tools colour, drawn at SUB_ALPHA.
export function trajInks(t, dark, user = USER_COLOR) {
  const pick = (k) => TRAJ_INKS[k][dark ? "dark" : "light"];
  return {
    user: user === "plain" ? t.foreground : pick("user"), plain: user === "plain",
    agent: pick("agent"), model: pick("model"), tools: pick("tools"), sub: pick("tools"),
    context: t.dim, failed: t.blocked, open: pick("open"),
  };
}
// A start, from the turn's start: "0:27", "12:05", "1:02:10".
export function startText(ms) { return fmtClock(Math.max(0, ms)); }
// The start column's width, in px, for a list whose longest turn ran ms: START_W holds a time
// under an hour ("59:59"), and a longer one ("1:06:39", "12:00:00") has the room its characters
// take (11.5 px monospace, START_CH px each, and 4 px to spare), so no start breaks onto a second
// line over the row below. One width for the whole list, so the rows' marks stay in a line.
export const START_W = 40;
const START_CH = 6.9;
export function startWidth(ms) {
  const n = startText(Number.isFinite(ms) ? ms : 0).length;
  return n <= 5 ? START_W : Math.ceil(n * START_CH) + 4;
}
// That width for a session's totals: no step starts later in its turn than the turn ran (a
// heading's span), so the longest turn sets it. Kept with the totals, which are made anew when
// the rows are, so a draw does not walk the headings again.
const START_COLS = new WeakMap();
export function startCol(totals) {
  const heads = totals?.heads;
  if (!Array.isArray(heads)) return START_W;
  let w = START_COLS.get(totals);
  if (w === undefined || w.n !== heads.length) {
    let longest = 0;
    for (const h of heads) if (h.span > longest) longest = h.span;
    w = { n: heads.length, px: startWidth(longest) };
    START_COLS.set(totals, w);
  }
  return w.px;
}
// A duration: "<0.1s", "0.3s", "42s", "6m 12s" (ui.js callTime, as the chat's calls), and
// "1h 04m" from an hour.
export function durText(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms >= 3600000 ? fmtDuration(ms) : callTime(null, null, ms);
}

// The bar's length, 0..1, on one scale for the whole session: each step of ten the same
// length, from a tenth of a second to an hour. A step under a tenth is the shortest bar.
const BAR_LO = Math.log10(100);
const BAR_HI = Math.log10(3600000);
export function barFrac(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  const f = (Math.log10(Math.max(ms, 100)) - BAR_LO) / (BAR_HI - BAR_LO);
  return 0.04 + 0.96 * Math.max(0, Math.min(1, f));
}
// The ledger row's small bar: 64 by 4 px. An unfinished call's bar fills the track and its
// right end is one 5 px slant.
export const BAR_W = 64;
export const BAR_H = 4;
export const BAR_SLANT = 5;
// A slanted right end as a polygon, in px: [x, y] points of a bar from a to z, h tall, whose
// top runs d px past its foot. Under d px wide it is a plain box, never a sliver.
export function slantPoints(a, z, h, d) {
  if (z - a <= d) return [[a, 0], [z, 0], [z, h], [a, h]];
  return [[a, 0], [z, 0], [z - d, h], [a, h]];
}

// The pane's parts at a width: the start column from 420 px, the bar from 500 px,
// the filter bar from 540 px, and from 900 px the filters' long words and counts and the
// detail to the right of the ledger (under it when narrower).
export const FILTER_MIN = 540;
export const WIDE_MIN = 900;
// Below COMPACT_W (the pane's px, its frame in) the Trajectory draws one line a row: a step's kind mark, its turn's number and,
// when it fits, the duration at the right; a heading its number and the turn's total. Below
// ICON_W, the mark alone. The label and the time go into the row's tooltip. Rows keep
// LEDGER_ROW at every width, so the list's heights and scroll do not change across 200 px.
export const COMPACT_W = 200;
export const ICON_W = 64;
export const COMPACT_PAD = 4;
// In the Chat's own pane the compact heading holds the list icon (14 px) and a spacer, then the
// settings and Chat buttons (24 px each), 2 px apart, inside its padding: 76 px inside the frame.
// Narrower, the icon gives way so both buttons stay inside the pane.
export const HEAD_ICON_MIN = 2 * COMPACT_PAD + 14 + 2 + 2 + 24 + 2 + 24;
// A mono character at 11.5 px, for what fits.
const COMPACT_CH = 6.9;
export function trajCompact(width) {
  const w = Number.isFinite(width) ? width : COMPACT_W;
  return w >= COMPACT_W ? null : w >= ICON_W ? "line" : "icon";
}
// What a compact row shows at a pane's px: { mode, num, dur, tip }, num and dur null where they
// are not drawn. null at COMPACT_W and up. inner is the width inside the frame, for what fits.
// The tooltip has all the full row shows: a heading's time, calls, failures, tokens and total
// (headParts at any width); a step's label, subagent state and tokens, time, duration and its
// status as it is now.
export function compactRow(r, width, inner = width) {
  const mode = trajCompact(width);
  if (!mode || !r) return null;
  const head = r.kind === "trh";
  // no: the turn's number in the whole session, on a row of a session held by its end.
  const n = r.no ?? (head ? r.n : r.turn?.n);
  const num = n != null ? `#${n}` : "";
  const t = rowTimes(r);
  const dur = head ? (r.total != null ? durText(r.total) : "") : t.dur;
  let tip;
  if (head) {
    const p = headParts(r, Infinity);
    tip = [num, r.ts ? fmtTime(r.ts) : "", p.calls, p.failed, p.tokens, p.total].filter(Boolean).join(" · ");
  } else {
    const label = r.tool ? `${r.tool} ${r.text ?? ""}`.trim() : rowWho(r);
    const sub = r.sub?.state && !r.failed ? [r.sub.state, r.sub.tokens ? `${fmtTokens(r.sub.tokens)} tok` : null] : [];
    tip = [num, label, ...sub, t.start, dur, r.status].filter(Boolean).join(" · ");
  }
  if (mode === "icon") return { mode, num: null, dur: null, tip };
  const room = inner - 2 * COMPACT_PAD - (head ? 0 : 16 + COMPACT_PAD) - num.length * COMPACT_CH;
  return { mode, num, dur: dur && room >= COMPACT_PAD + dur.length * COMPACT_CH ? dur : null, tip };
}

// ---- a prompt a sender rule marked ----
// It has the Chat's words for it, "matched by rule" (core/words.js kindWords), and the tag in
// place of the bot, so it reads apart from a message an agent sent. r.rule is the row's own
// (core/ledger.js), as a row the session's server made has no turn here.
export const RULE_WORDS = kindWords({ rule: true });
export function rowWho(r) {
  if (!r.sender) return r.text ?? "";
  return [r.sender, ...(r.rule ? [RULE_WORDS] : []), r.text ?? ""].join(" · ");
}
const RULE_LOOK = Object.freeze({ ...LEDGER_KINDS.agent, mark: "tag", label: "Matched by rule" });
export const rowLook = (r) => (r.rule ? RULE_LOOK : LEDGER_KINDS[r.lk] ?? LEDGER_KINDS.text);

// ---- a row's mark: the kind's icon square, or its word from WIDE_MIN ----
// Under WIDE_MIN px a row starts with its kind's icon on a MARK_W px tinted square. From WIDE_MIN
// it starts with the kind's word (LEDGER_KINDS tag: User, Model, Tool, ...) on a tinted pill in
// the kind's ink, as the detail's heading draws it, in a column TAG_W px wide for every row, so
// the rows' words stay in a line: the longest tag's characters (11 px text, 0.62 of the size a
// character by the widest font's estimate) and the pill's 12 px of padding. The pane's width
// decides, as it does for the filter buttons' wide wording ("Failed only"), on the right, along
// the bottom and in the Chat's own pane: the rule is about the room the pane has, and a list
// beside its detail in a 900 px pane still has 600 px.
export const MARK_W = 16;
export const TAG_SIZE = 11;
export const TAG_PAD = 12;
export const tagWidth = (tag) => Math.ceil([...String(tag ?? "")].length * TAG_SIZE * 0.62) + TAG_PAD;
export const TAG_W = Math.max(...Object.values(LOOKS).map((k) => tagWidth(k.tag)));
export function rowMark(width) {
  return Number.isFinite(width) && width >= WIDE_MIN ? { form: "word", w: TAG_W } : { form: "icon", w: MARK_W };
}

export function ledgerCols(width) {
  const w = Number.isFinite(width) ? width : 0;
  return { start: w >= 420, bar: w >= 500, filters: w >= FILTER_MIN, detailRight: w >= WIDE_MIN };
}

// The pane's layout by its dock (TRD-24). On the right (and in the Chat's own pane) the detail
// sits at the ledger's right, DETAIL_W wide, from WIDE_MIN, and under it narrower. Along the
// bottom (TRD-87, picks 3 and 4) the detail sits at
// the list's right from DOCK_SIDE_MIN, DOCK_DETAIL_MIN wide at least, taking what the list leaves
// past DOCK_LIST_MAX up to DOCK_DETAIL_MAX (a block of text about 85 characters wide), past which
// the list takes the rest; under DOCK_SIDE_MIN there is none, since under the list it
// would leave no rows at the dock's least height. In both the list's start and bar columns go by
// the list's own width (the pane's wherever the detail is not beside it), and the filter bar,
// across the whole pane, by the pane's.
// open: whether the detail is shown, so the list has the width the detail leaves it.
// kept: the width the reader dragged the detail to in this dock (detailFit), or null for the
// dock's own.
// { side: "right" | "under" | "none", detailW (at the right; null otherwise), listW, cols }.
export const DETAIL_W = 300;
export const DOCK_SIDE_MIN = 700;
export const DOCK_LIST_MAX = 1100;
export const DOCK_DETAIL_MIN = 360;
export const DOCK_DETAIL_MAX = 640;
// A detail the reader sized is never under DETAIL_MIN px, and never leaves the list beside it
// under LIST_MIN: the narrowest list the bottom dock has beside its detail (DOCK_SIDE_MIN less
// DOCK_DETAIL_MIN), which shows what a pane that wide shows.
export const DETAIL_MIN = 240;
export const LIST_MIN = 340;
// The width a detail asked to be px wide has beside the list, in a pane w px wide: whole px.
// The room is rounded down, so a pane of a part of a px takes none of it from the list.
export function detailFit(w, px) {
  return Math.max(DETAIL_MIN, Math.min(Math.floor(w - LIST_MIN), Math.round(px)));
}
export function trajLayout(width, dock = "right", open = true, kept = null) {
  const w = Number.isFinite(width) ? width : 0;
  const pane = ledgerCols(w);
  const bottom = dock === "bottom";
  const side = bottom ? (w >= DOCK_SIDE_MIN ? "right" : "none") : pane.detailRight ? "right" : "under";
  const own = bottom ? Math.min(DOCK_DETAIL_MAX, Math.max(DOCK_DETAIL_MIN, w - DOCK_LIST_MAX)) : DETAIL_W;
  const detailW = side === "right" ? (Number.isFinite(kept) ? detailFit(w, kept) : own) : null;
  const listW = side === "right" && open ? w - detailW : w;
  const list = ledgerCols(listW);
  return { side, detailW, listW, cols: { start: list.start, bar: list.bar, filters: pane.filters, detailRight: side === "right" } };
}
// ---- the dock move (e, or the dock button) ----
// The Inspector's pane moves between the right of the Chat and the bottom of the tab. Herdr
// splits one pane at a time and moves none, so a move is a new pane split off where the
// Inspector is to sit, which then closes the old one. The steps are worked out here, as data,
// and the pane runs them (dock.js).
// The bottom dock's share of the tab's height until the reader drags it. Herdr sizes it by a
// weight beside the top row's 1: 0.45 of the whole is 0.818 of the rest.
export const DOCK_SHARE = 0.45;
export function dockWeight(share = DOCK_SHARE) { return Math.round((share / (1 - share)) * 1000) / 1000; }
// What the bottom pane asks Herdr for: the height the reader left it at (never under min), or
// the share.
export function dockSize(height, min) {
  return Number.isFinite(height) && height > 0 ? { px: Math.max(min, Math.round(height)) } : { weight: dockWeight() };
}
// What Herdr's px height for a pane adds to the height the mod measures (the pane's header and
// frame), until a pane sized by px has shown the real figure (dock.js dockHeight).
export const DOCK_HEAD = 32;
// A move is dropped when it is this old, and only a younger one holds the keys and keeps a
// side pane open with its Chat gone. The Chat has DOCK_SAVE_MS to keep its place before it is
// closed; a Chat asked for that has not come by DOCK_RETRY_MS is asked for once more.
export const DOCK_HOLD_MS = 15000;
export const DOCK_SAVE_MS = 3000;
export const DOCK_RETRY_MS = 4000;
export const dockFresh = (plan, now) => Boolean(plan) && now - (plan.at ?? 0) < DOCK_HOLD_MS;
// Where a bottom pane goes for a terminal, by the tab's panes: "tab", under the whole tab,
// when the terminal is the tab's only one and it has a Chat (the Chat closes and opens again
// beside the terminal); "chat", under the Chat and its Pinned column, when the tab holds
// another terminal or the Chat's terminal is in another tab (no terminal is ever closed);
// "alone", under the terminal, for an Inspector with no Chat. null with neither.
// panes: Herdr's; chat: the Chat's pane id or null.
export function dockMode(panes, terminal, chat) {
  const c = chat ? panes.find((p) => p.pane === chat) : null;
  const own = panes.find((p) => p.terminal === terminal && !p.mod && (!c || p.tab === c.tab)) ?? null;
  if (!c) return own ? { mode: "alone", term: own.pane } : null;
  const terms = panes.filter((p) => p.tab === c.tab && p.terminal && !p.mod).length;
  return own && terms === 1 ? { mode: "tab", term: own.pane } : { mode: "chat", term: null };
}
// The pane a move's first split is made from, and its direction.
export function dockSplit(plan) {
  if (plan.to === "bottom") return { pane: plan.mode === "chat" ? plan.chat : plan.term, direction: "down" };
  return { pane: plan.term, direction: "right" };
}
// One step of a move, for the pane the move opened. plan: the move ({ id, to, mode, at, phase,
// from, chat, pin, term, chatPx, before }); st: where this pane is in it (null at first);
// alive: the ids of the panes open now; self: this pane's own id once it knows it; chat: the
// pane the terminal's Chat is registered as; made: whether a Threads pane the move did not see
// before, other than this one, is open (a Chat asked for and not registered yet).
// Returns { st, cmds, done }: cmds in order, each ["close", pane], ["chat", pane] (split it
// right for a Chat), ["resize", pane, size], ["pinned"] (ask the Chat for its column, which the
// move closed so the split down ran under both), ["size"]
// (this pane's own height), ["fit"] (its width, alone on the right), ["focus", pane] or
// ["alone"] (no Chat came: this pane stays as the terminal's Inspector with none); done when
// the move is over. Nothing closes before this pane is up, and the Chat closes only in "tab".
export function dockStep(plan, st, { alive, self = null, chat = null, made = false, now }) {
  const has = (id) => id != null && alive.has(id);
  if (!st) {
    if (!self) return { st, cmds: [], done: false };
    st = { stage: "close", at: now };
  }
  const wait = { st, cmds: [], done: false };
  if (!dockFresh(plan, now)) return { st, cmds: st.stage === "chat" ? [["alone"]] : [], done: true };
  if (plan.to === "right") return { st, cmds: [...(has(plan.from) ? [["close", plan.from]] : []), ["fit"]], done: true };
  switch (st.stage) {
    case "close": {
      if (plan.mode === "tab") {
        if (plan.phase !== "saved" && now - plan.at < DOCK_SAVE_MS) return wait;
        return { st: { stage: "gone", at: now }, cmds: [plan.from, plan.pin, plan.chat].filter(has).map((id) => ["close", id]), done: false };
      }
      const next = plan.mode === "chat" && plan.pin ? "pin" : "size";
      return { st: { stage: next, at: now }, cmds: has(plan.from) ? [["close", plan.from]] : [], done: false };
    }
    case "gone":
      if ([plan.from, plan.pin, plan.chat].some(has)) return wait;
      // asked: by this pane, before the mod was loaded again in the middle of the move. Not made: that
      // is any new pane of the window, also one a person opened on another terminal.
      return { st: { stage: "chat", at: now, tries: 1 }, cmds: plan.asked ? [] : [["chat", plan.term]], done: false };
    case "chat":
      if (chat && chat !== plan.chat && chat !== self && has(chat)) return { st: { stage: "size", at: now }, cmds: plan.chatPx ? [["resize", chat, { px: plan.chatPx }]] : [], done: false };
      if (!made && st.tries < 2 && now - st.at >= DOCK_RETRY_MS && has(plan.term)) return { st: { ...st, at: now, tries: st.tries + 1 }, cmds: [["chat", plan.term]], done: false };
      return wait;
    case "pin":
      if (has(plan.from) || has(plan.pin)) return wait;
      return { st: { stage: "size", at: now, pin: true }, cmds: [], done: false };
    default:
      // The column is asked for as the move ends: v, and so the ask, waits while one is under way.
      return { st, cmds: [["size"], ["focus", self], ...(st.pin ? [["pinned"]] : [])], done: true };
  }
}

// The whole LEDGER_ROW rows a list of this height keeps, less a timeline's height above it
// (TRD-23 shows the timeline only where enough rows are left). null when not measured yet.
export function rowsLeft(listH, timelineH = 0) {
  if (!Number.isFinite(listH)) return null;
  return Math.max(0, Math.floor((listH - timelineH) / LEDGER_ROW));
}

// The index of the row with this key, searched outward from a place in the list (at): the row
// it was last at, so a step or a redraw finds it in a row or two. A row's key is its own in the
// list, so the way the list is searched cannot change the answer. -1 when no row has it.
export function rowNear(rows, key, at = Infinity) {
  const n = rows.length;
  const from = Math.min(at, n - 1);
  for (let d = 0; d < n; d++) {
    if (from - d >= 0 && rows[from - d].key === key) return from - d;
    if (from + d < n && rows[from + d].key === key) return from + d;
  }
  return -1;
}

// The height of a detail under the list, in a pane rootH px tall whose list and detail share
// room px (null: not measured yet). 42% of the pane, from DETAIL_UNDER_MIN to DETAIL_UNDER_MAX,
// and no more than the room: the list keeps one row where that leaves the detail
// DETAIL_UNDER_FLOOR px (its heading, its tabs and a line of text), and under that the detail
// takes the room it has. So a detail under the list never ends outside the pane.
export const DETAIL_UNDER_MIN = 140;
export const DETAIL_UNDER_MAX = 300;
export const DETAIL_UNDER_FLOOR = 90;
export function detailUnder(rootH, room = null) {
  const want = Math.max(DETAIL_UNDER_MIN, Math.min(DETAIL_UNDER_MAX, Math.round(rootH * 0.42)));
  if (!Number.isFinite(room)) return want;
  const have = Math.max(0, Math.floor(room));
  return Math.min(want, Math.max(have - LEDGER_ROW, Math.min(have, DETAIL_UNDER_FLOOR)));
}

// At most n stretches ([[a, b]] in order): the closest neighbours are joined until n are
// left, for a drawing that makes an element per stretch (the timeline's bars without vector
// paths, main.js rectLayer).
export function coarse(segs, n = 40) {
  const out = segs.map((x) => [x[0], x[1]]);
  while (out.length > n) {
    let best = 1;
    for (let i = 2; i < out.length; i++) if (out[i][0] - out[i - 1][1] < out[best][0] - out[best - 1][1]) best = i;
    out[best - 1][1] = Math.max(out[best - 1][1], out[best][1]);
    out.splice(best, 1);
  }
  return out;
}

// A step's flags on the timeline (timeline.js itemBox), worked out from its row there.
export const TL_TRACK = 1;
export const TL_OPEN = 2;
export const TL_FAILED = 4;
// A step's span keys on the timeline, track 0 and track 1: "tools|failed|0" and
// "tools|failed|1". Made once per lane and ink, so a long session's steps share them.
const SPAN_KEYS = new Map();
export function spanKeys(lane, ink) {
  const k = `${lane}|${ink}`;
  let v = SPAN_KEYS.get(k);
  if (!v) { v = Object.freeze([`${k}|0`, `${k}|1`]); SPAN_KEYS.set(k, v); }
  return v;
}

// The heading's numbers at the right: "10 calls · 1 failed · 48.2k tok · 9m 44s". When
// narrow, tokens go first, then the call count; failures and the total stay. The failed
// count is its own part so the drawing can put the red dot before it. A turn that is neither
// running nor ended says "no result", never "running"; the last turn read so far of a session
// still being read (reading) says nothing.
export function headParts(h, width = 600) {
  const calls = h.calls ? `${h.calls} call${h.calls === 1 ? "" : "s"}` : null;
  const failed = h.fails ? `${h.fails}${h.partial ? "+" : ""} failed` : null;
  const tok = h.tokens ? `${fmtTokens(h.tokens)} tok` : null;
  const total = h.going ? "running" : h.interrupted ? "interrupted" : h.stale ? "no result" : h.reading ? null : !h.timed && !(h.total > 0) ? "no times" : durText(h.total) || null;
  return {
    calls: width >= 340 ? calls : null,
    failed,
    tokens: width >= 420 ? tok : null,
    total,
  };
}

// ---- the filter buttons ----
// What each button lists is core/ledger.js filterRows. Its counts are whole-session
// (ledgerTotals).
// The filter buttons, as data: [key, label, count]. From WIDE_MIN px Failed and User say
// "Failed only" and "User only", and each button carries its count.
// held: the first build of the rows is not done, so the counts would be of the newest turns
// only; the buttons show their labels alone.
export function filterButtons(totals, width, held = false) {
  const wide = width >= WIDE_MIN;
  return [
    ["input", "Input", totals.input], ["model", "Model", totals.model], ["tools", "Tools", totals.tools],
    ["failed", wide ? "Failed only" : "Failed", totals.failed], ["user", wide ? "User only" : "User", totals.user],
  ].map(([key, label, n]) => ({ key, label, count: wide && !held ? n : null }));
}

// ---- the status line at the pane's foot ----
// Turns and steps, failed, tokens, time worked: the groups that fit, as the Chat's status line
// draws them ({ key, icon, text }). Time worked gives way under FILTER_MIN px, tokens under
// 420 px. A turn still running makes the time "so far", and with now (ms) given the time counts
// to it (core/ledger.js workedAt), so it moves with the clock while no event arrives.
// part: the list has a part of the session, so t is of that part and no figure of it is shown:
// { turns: how many the session has, or null, loading: whether the rest is on its way }. The
// words that stand for the figures give way under 260 px.
export function ledgerStatus(t, width, going = false, now = null, part = null) {
  const many = (x, w) => `${fmtCount(x)} ${w}${x === 1 ? "" : "s"}`;
  if (part) {
    return [part.turns != null ? { key: "turns", icon: "list", text: many(part.turns, "turn") } : null,
      part.loading && (width >= 260 || part.turns == null) ? { key: "loading", icon: "database", text: STATUS_LOADING } : null].filter(Boolean);
  }
  const out = [{ key: "turns", icon: "list", text: `${many(t.turns, "turn")} · ${many(t.steps, "step")}` }];
  if (t.failed) out.push({ key: "failed", icon: "circle-x", text: `${t.failed}${t.partial.length ? "+" : ""} failed` });
  if (t.tokens && width >= 420) out.push({ key: "tokens", icon: "database", text: `${fmtTokens(t.tokens)} tokens` });
  const worked = workedAt(t, going, now);
  if (worked > 0 && width >= FILTER_MIN) out.push({ key: "worked", icon: "clock", text: `${durText(worked)} worked${going ? " so far" : ""}` });
  return out;
}

// A row's start and duration columns as text, and whether it draws a bar of its duration. A
// row with no time recorded leaves the column blank (the detail says "not recorded"). A row
// that says "no result" leaves its duration blank and draws no duration bar. A direct call with
// no result is open, and main.js ledgerBar draws the grey unfinished bar for it before it asks
// this; a subagent whose launch returned but whose run was never seen to finish is not open, so
// it shows no bar, and the detail says no time either: how long the start took is not the run's.
export function rowTimes(r) {
  const none = r.status === "no result";
  return {
    start: r.start != null ? startText(r.start) : "",
    dur: none || r.dur == null ? "" : durText(r.dur),
    bar: !none && r.dur != null && r.lk !== "more",
  };
}

// ---- the detail ----
// What the detail says about a row: its tag and title, its fields as [label, value] and its
// whole words (null for none). A heading's detail is its turn's numbers. A call with no result
// in a turn that is not running says so, with the last activity the transcript recorded.
// read: a call as the pane read it for its detail (detail.js callRead), or null.
export function detailOf(r, read = null) {
  if (!r) return null;
  if (r.kind === "trh") {
    const p = headParts(r, 10000);
    const F = [["Started", r.ts ? fmtTime(r.ts) : "not recorded"]];
    // The last turn read so far of a session still being read: its calls may be in the part not
    // read yet, so with none read the line is blank, not "none".
    F.push(["Calls", r.calls ? `${r.calls}${r.partial ? " (some results not kept)" : ""}` : r.reading ? "" : "none"]);
    if (r.fails) F.push(["Failed", `${r.fails}${r.partial ? "+" : ""}`]);
    if (p.tokens) F.push(["Tokens", p.tokens]);
    // A turn cut off mid-call has no time it took: it says so once, as its calls' detail does.
    if (r.stale) F.push(["Result", "No result"]);
    else F.push(["Took", p.total ?? (r.reading ? "" : "not recorded")]);
    if (r.lastAt != null) F.push(["Last activity", fmtTime(r.lastAt)]);
    return { kind: null, tag: "Turn", title: `Turn ${r.no ?? r.n}`, fields: F, text: null, code: false };
  }
  // A call only its own read says failed: the detail is a failed call's, as the Chat's row is.
  // One a running turn still lists as running, whose result the read has, is a call that ended.
  const settled = readSettles(r, read);
  const lk = read?.failed && resultText(r, read) === "failed" ? "failed" : settled && (r.lk === "running" || r.lk === "noresult") ? "tool" : r.lk;
  const k = rowLook(lk === r.lk ? r : { ...r, lk });
  const F = [];
  if (r.lk === "you") F.push(["From", "the user"]);
  else if (r.lk === "agent") F.push(["From", r.notice ? `the harness · ${r.turn?.self ? "work that started by itself" : "a background task finished"}, nobody typed this` : `${r.sender ?? "an agent"} · ${r.rule ? "matched by rule: typed in the terminal, and a sender rule reads it as an agent's" : "another agent, not the user"}`]);
  else if (r.lk === "context") F.push(["From", "the harness · nobody typed this"]);
  const tn = r.no ?? r.turn?.n;
  if (tn != null) F.push(["Turn", `${tn}`]);
  F.push(["Started", r.start != null ? `${startText(r.start)} into the turn` : r.startQ ? "not recorded" : "no times in this turn"]);
  const call = laneOf(r.lk) === "tools" && r.lk !== "more";
  // A call with no result took no time the transcript knows: Took is left out, and Result says
  // "No result" once.
  const cut = !settled && (r.lk === "noresult" || r.noResult || (r.open && r.lastAt != null) || r.interrupted);
  if ((call || r.lk === "reply") && !(cut && r.dur == null)) {
    const took = r.dur != null ? durText(r.dur) : read?.ms != null && !r.sub?.bg && (settled || !r.open) ? durText(read.ms) : r.reading || read?.pending ? "" : !settled && (r.lk === "running" || r.open || r.sub?.state === "running") ? "still running" : "not recorded";
    F.push(["Took", took]);
  }
  if (call) {
    F.push(["Result", resultText(r, read)]);
    if (r.lastAt != null) F.push(["Last activity", fmtTime(r.lastAt)]);
    if (r.sub) F.push(["Subagent", [r.sub.state, r.sub.tokens ? `${fmtTokens(r.sub.tokens)} tok` : null].filter(Boolean).join(" · ") || "no state recorded"]);
  }
  if (r.lk === "more") F.push(["Result", "results not kept"]);
  const title = r.tool ? r.tool : k.label;
  return { kind: lk, tag: k.tag, title, fields: F, text: String(r.text ?? "").trim() || null, code: Boolean(k.code && r.tool) };
}
