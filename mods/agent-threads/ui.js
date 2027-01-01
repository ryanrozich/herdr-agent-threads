// agent-threads: small pure helpers for drawing (no Herdr imports), tested under bun.

import { MOD } from "./name.js";
import { harnessOf, runsScript } from "./harness.js";
import { fmtCount, fmtTokens, fmtPct, fmtDuration, fmtTime, shortModel, fmtBytes, agentReplied } from "./core/turns.js";
export { agentReplied };
import { PASTE_OPEN, PASTE_CLOSE, pasteEnd, pasteSplit, around, matchRanges, outlineText, flattenMd, noticeTurn, kindWords, messageOf } from "./core/words.js";

// The words of a row, kept in core/ for the session server, under the names they had here.
export { around, outlineText, flattenMd, noticeTurn, kindWords, messageOf };

// The panel action for a key press, or null. Chords with cmd, ctrl, alt or fn belong to
// Herdr and the system (cmd-c, cmd-shift-t, ctrl-tab), so they are never taken.
const KEYS = {
  up: "prev", k: "prev", down: "next", j: "next", home: "first", g: "jump",
  end: "latest", enter: "open", space: "open", o: "outline", c: "copy", "/": "filter", escape: "escape",
  "[": "prevDay", "]": "nextDay", a: "agents", t: "focus", ",": "settings", s: "select", i: "legend", v: "pinned",
  "-": "narrower", "=": "wider", w: "fit", "?": "keys", right: "deeper", left: "shallower",
};
// Pin keys give way to the quote key, so a quote key of p or u keeps working. The person who
// chose it pins with the pin on an open turn's top line, and unpins with that pin or the
// Pinned view's header button (the list's header has no pin button).
const PIN_KEYS = { p: "pin", u: "undoUnpin", 1: "go:1", 2: "go:2", 3: "go:3", 4: "go:4", 5: "go:5", 6: "go:6", 7: "go:7" };
// Under a search, n steps to the next match back in time (older) and Shift n to the newer
// one, as n and N do in less and vim. n gives way to a quote key of n, as the pin keys do,
// so a quote key someone chose keeps working.
const SEARCH_KEYS = { n: "olderMatch" };
// y opens the Inspector (the pane named Trajectory before: its action and command keep that
// name, and the command "inspector" is the same one), or goes to it, and gives way to a quote
// key of y as the pin keys do.
const TRAJ_KEYS = { y: "trajectory" };
// quoteKey (settings.json, default q) returns "quote": the panel handles it itself, and no
// mod command fires it.
export function keyAction(e, filtering = false, quoteKey = "q") {
  const m = e?.modifiers ?? {};
  if (m.platform || m.control || m.alt || m.function) return null;
  const k = e?.key ?? "";
  // ? is Shift-/ on most layouts; Herdr may name it either way.
  if (m.shift) return k === "g" || k === "G" ? "latest" : k === "?" || k === "/" ? (filtering ? null : "keys") : k === "n" || k === "N" ? (filtering ? null : "newerMatch") : null;
  if (k === "G") return "latest";
  if (k === "N") return filtering ? null : "newerMatch";
  if (filtering && !["escape", "up", "down", "enter"].includes(k)) return null;
  return KEYS[k] ?? (k === quoteKey && /^[a-z]$/.test(k) ? "quote" : SEARCH_KEYS[k] ?? PIN_KEYS[k] ?? TRAJ_KEYS[k] ?? null);
}
// The Trajectory's own keys (the ledger): moving through its rows, the detail, the next or
// previous failure and user message, the timeline (b, TRD-23). The Chat's other keys do nothing there, but for y (back
// to the Chat), t, the settings and the key sheet. No quote: the Trajectory quotes nothing.
const LEDGER_KEYS = {
  up: "lprev", k: "lprev", down: "lnext", j: "lnext", home: "lfirst", end: "llast", enter: "ldetail", space: "ldetail",
  f: "lfail", m: "luser", y: "trajectory", escape: "escape", t: "focus", ",": "settings", "?": "keys",
  "-": "narrower", "=": "wider", b: "timeline", e: "dock",
  // A call's detail: its tabs, and its output in the viewer.
  "[": "ltabPrev", "]": "ltabNext", o: "lview",
};
export function ledgerKey(e) {
  const m = e?.modifiers ?? {};
  if (m.platform || m.control || m.alt || m.function) return null;
  const k = e?.key ?? "";
  if (m.shift) return k === "f" || k === "F" ? "lfailBack" : k === "m" || k === "M" ? "luserBack" : k === "g" || k === "G" ? "llast" : k === "?" || k === "/" ? "keys" : null;
  if (k === "F") return "lfailBack";
  if (k === "M") return "luserBack";
  if (k === "G") return "llast";
  return LEDGER_KEYS[k] ?? null;
}
// The settings card's ring keys (issue 104): Tab and Shift-Tab move the card's ring ("next",
// "back"), and Enter and Space press the control it is on ("press") while it is on one that is
// not a text field (ringOn). Chords with cmd, ctrl, alt or fn are Herdr's (ctrl-tab). Without
// the ring, Space scrolls the card (cardKey).
export function ringKey(e, ringOn) {
  const m = e?.modifiers ?? {};
  if (!e || m.platform || m.control || m.alt || m.function) return null;
  if (e.key === "tab") return m.shift ? "back" : "next";
  if (m.shift || !ringOn) return null;
  return e.key === "enter" || e.key === "space" ? "press" : null;
}
// The stop after `cur` in `ids` (step 1) or before it (step -1), round the ends; from none (or
// one no longer drawn), the first or the last.
export function nextStop(ids, cur, step) {
  if (!ids.length) return null;
  const i = ids.indexOf(cur);
  if (i < 0) return step > 0 ? ids[0] : ids[ids.length - 1];
  return ids[(i + step + ids.length) % ids.length];
}
// Installs a mod's key bindings once for all its panes (cx.bind_keys works on the app's
// keymap). ask(cx, "init") runs from each pane's init, and only the first one calls: it
// installs, whatever Herdr answers. ask(cx, "open") runs when the settings card opens, and
// only the first opening may call: it tries once more if the init call threw (init may be a
// place Herdr refuses it), or installs if no init has called. Another pane's init never
// spends that try, and after it nothing is asked again. answer is what Herdr said: the
// count, "missing" (no cx.bind_keys), "failed: <message>", or any other answer as text.
export function keyInstaller(bindings) {
  const s = { answer: null, tries: 0, opened: false };
  const call = (cx) => {
    s.tries++;
    if (!cx || !("bind_keys" in cx)) s.answer = "missing";
    else {
      try {
        const n = cx.bind_keys(bindings);
        s.answer = typeof n === "number" ? n : `answered ${String(n)}`;
      } catch (err) { s.answer = `failed: ${err?.message ?? err}`; }
    }
    return s.answer;
  };
  s.ask = (cx, from) => {
    if (from === "open") {
      if (s.opened) return s.answer;
      s.opened = true;
      if (s.tries === 0 || String(s.answer).startsWith("failed: ")) return call(cx);
      return s.answer;
    }
    return s.tries === 0 ? call(cx) : s.answer;
  };
  return s;
}
// Every key, grouped, for the ? sheet: [group, [[keys, what it does]]]. A pin key gives way
// to a quote key of the same letter (PIN_KEYS), so the sheet leaves it out then. The Pinned
// column has no outline (outline false), so its sheet leaves o out.
// bottom: the Trajectory pane along the bottom of the tab, where - and = do nothing.
// timeline: the pane is wide enough for the timeline (TRD-23), which b shows and hides.
// call: the detail shows a call, whose result o opens in the viewer; "tabs" where it has tabs,
// which [ and ] step. tabs: the detail shows another row that has tabs (a turn's heading, a text
// the model wrote).
// herdr: the keys that reach the mod from anywhere (modKeys), as a last group. Left out, the
// sheet has no such group.
export function keySheet(quoteKey = "q", { outline = true, ledger = false, call = false, tabs = false, inPane = false, bottom = false, timeline = false, herdr = null } = {}) {
  const groups = paneKeys(quoteKey, { outline, ledger, call, tabs, inPane, bottom, timeline });
  return herdr?.length ? [...groups, ["From anywhere in Herdr", herdr.map((k) => [k.keys, k.row])]] : groups;
}
function paneKeys(quoteKey, { outline, ledger, call, tabs, inPane, bottom, timeline }) {
  const pin = (k) => quoteKey !== k;
  if (ledger) return [
    ["Inspector", [
      [["↑", "↓", "j", "k"], "Move between steps"], [["Home", "End"], "First or last step"], [["↵", "Space"], "Show or hide the detail"],
      [["f", "Shift f"], "Next or previous failed call"], [["m", "Shift m"], "Next or previous user message"],
      ...(timeline ? [[["b"], "Show or hide the timeline"]] : []),
      ...(call === "tabs" || tabs ? [[["[", "]"], "The detail's previous or next tab"]] : []),
      ...(call ? [[["o"], "Open the call's output in the viewer"]] : []),
      [["y"], inPane ? "Back to the Chat" : "Go to the Chat"], [["Esc"], inPane ? "Close the detail, then back to the Chat" : "Close the detail"],
    ]],
    ["Pane", [
      ...(inPane ? [] : [[["e"], bottom ? "Move the Inspector back to the right of the Chat" : "Move the Inspector to the bottom of the tab"]]),
      ...(inPane || bottom ? [] : [[["-", "="], "Make the Inspector pane narrower or wider"]]),
      [["t"], "Show the turn in the terminal"], [[","], "Settings"], [["?"], "Show or hide this sheet"],
    ]],
  ];
  return [
    ["List", [
      [["↑", "↓", "j", "k"], "Move between the turns on the rail"], [["Home"], "First turn"], [["↵", "Space"], "Open or close a turn"],
      ...(outline ? [[["o"], "Outline: one row per turn"]] : []), [["/"], "Search"], quoteKey !== "n" ? [["n", "Shift n"], "Older or newer search match"] : [["Shift n"], "Newer search match"], [["g"], "Jump to a turn number"], [["End", "G"], "Newest turn"], [["[", "]"], "Previous or next day"],
      [["a"], "Show or hide agent messages"], ...(pin("y") && outline ? [[["y"], "Open or go to the Inspector"]] : []), [["Esc"], `Back out: search, Select view, settings, the open turn${outline ? ", the outline" : ""}`],
    ]],
    ["Open turn", [
      [["c"], "Copy the reply"], [[quoteKey], "Quote the reply into the terminal"], [["s"], "Select view, to highlight and copy"],
      [["→", "←"], "Open or close the turn's work, a level at a time"], [["i"], "Show or hide the turn's numbers"], [["t"], "Show the turn in the terminal"],
    ]],
    ["Pins", [
      ...(pin("p") ? [[["p"], "Pin or unpin the selected turn"]] : []), [["1-7"], "Return to that pin"],
      ...(pin("u") ? [[["u"], "Undo the last unpin"]] : []), [["v"], "Open or go to the Pinned column"],
    ]],
    ["Image viewer", [
      [["←", "→", "h", "l"], "Previous or next image"], [["j", "k", "Space"], "Scroll the reply"], [["i"], "Show or hide the prompt and reply"],
      [["c"], "Copy the reply"], [["1-9"], "Go to that image"], [["Esc", "q"], "Close"],
    ]],
    ["Settings card", [
      [["↑", "↓", "j", "k"], "Scroll the card"], [["PgUp", "PgDn", "Space"], "Scroll it a page"], [["Home", "End"], "Its top or its end"],
      [["Tab", "Shift Tab"], "Next or previous control, then ↵ or Space to press it"], [["Esc", ","], "Close it"],
    ]],
    ["View", [
      [["w"], "Fit the pane to its column"], [["-", "="], "The pane to the right narrower or wider: the Inspector if open, else the Pinned column"], [[","], "Settings"], [["?"], "Show or hide these keys"],
    ]],
  ];
}
// The key sheet's groups in one column, estimated in px: each group's 16 px name, a 6 px gap and
// 25 px a key row, 12 px between groups, and 19 px for each further line a description takes in
// textW px (12 px text, about 6.2 px a character). With no textW no description wraps.
const KEYS_PX = { HEAD: 22, ROW: 25, LINE: 19, GAP: 12, CHAR: 6.2 };
export function keyColumnH(groups, textW = Infinity) {
  const per = Math.floor(textW / KEYS_PX.CHAR);
  const group = ([, items]) => items.reduce((h, [, what]) => h + KEYS_PX.ROW + (wrappedLines(what, per) - 1) * KEYS_PX.LINE, KEYS_PX.HEAD);
  return groups.reduce((h, g) => h + group(g), 0) + Math.max(0, groups.length - 1) * KEYS_PX.GAP;
}
// The groups in two columns, read down the left one and then the right: whole groups in their
// order, cut where the taller column is shortest (the later cut of two equal ones, so the left
// column is the taller). Worked out from the rows, so a new group or row moves the cut by
// itself. Fewer than two groups stay in one column.
export function keyColumns(groups, textW = Infinity) {
  let best = [groups];
  let least = Infinity;
  for (let i = 1; i < groups.length; i++) {
    const cut = [groups.slice(0, i), groups.slice(i)];
    const h = Math.max(...cut.map((c) => keyColumnH(c, textW)));
    if (h <= least) { best = cut; least = h; }
  }
  return best;
}

// The footer's hints on one row: an estimate of each hint's width (the key cap at 10.5 px,
// a 4 px gap, the label at 11.5 px), and the hints that fit in width px. The last hint
// ("? keybindings") always stays; the one before it gives way first.
export function hintWidth([k, label]) {
  return Math.max(18, 12 + Math.ceil(String(k).length * 6.6)) + 4 + Math.ceil(String(label).length * 6.4);
}
export function fitHints(hints, width, gap = 10, pad = 26) {
  const out = [...hints];
  const total = () => out.reduce((sum, h) => sum + hintWidth(h), 0) + gap * Math.max(0, out.length - 1) + pad;
  while (out.length > 1 && total() > width) out.splice(out.length - 2, 1);
  return out;
}

// The status line at the pane's foot: up to three groups, each an icon and its text, that fit
// in width px. Turns, the hidden count and tool calls; tokens and the cache hit; the count in
// the context window, with the percent where the window is stated. A number the session did
// not record (Cursor's tokens) is left out, never shown as 0. In a narrow pane, what gives way
// first: the cache hit, the hidden count, the tokens; then "tool calls" shortens to "tools",
// then the tool count goes, then the ring and percent, then the turns. The context count
// always stays, and without one the turns do.
// Every figure is of the whole session: one that is not known is left out (turns null). loading:
// the ones left out are on their way, and one placeholder stands where they come, the first to give
// way.
export const STATUS_LOADING = "Loading totals…";
const STATUS = { char: 6.3, icon: 17, gap: 18, pad: 24 };
// Herdr's own toLocaleString puts no commas in a number.
const n = fmtCount;
const many = (x, w) => `${n(x)} ${w}${x === 1 ? "" : "s"}`;
export function statusWidth(groups) {
  return groups.reduce((sum, g) => sum + STATUS.icon + Math.ceil(g.text.length * STATUS.char), 0) + STATUS.gap * Math.max(0, groups.length - 1) + STATUS.pad;
}
// The ring's fill in eighths (ring-0.svg to ring-8.svg): empty only at 0% and full only at
// 100% or more, so a little used shows a little and nearly full is not full.
export function ringStep(pct) {
  if (!(pct > 0)) return 0;
  if (pct >= 100) return 8;
  return Math.max(1, Math.min(7, Math.round(pct / 12.5)));
}
export function statusGroups(s, width) {
  const context = s.context != null;
  const on = { loading: s.loading === true, turns: s.turns != null, hidden: s.hidden > 0, tools: s.tools > 0, tokens: s.tokens != null, cache: s.cachePct != null, ring: context && s.contextPct != null };
  let short = false;
  const build = () => [
    { key: "turns", icon: "messages", text: on.turns ? [many(s.turns, "turn"), on.hidden ? `${n(s.hidden)} hidden` : null, on.tools ? many(s.tools, short ? "tool" : "tool call") : null].filter(Boolean).join(" · ") : "" },
    { key: "tokens", icon: "database", text: [on.tokens ? `${fmtTokens(s.tokens)} tokens` : null, on.tokens && on.cache ? `${fmtPct(s.cachePct)} cache hit` : null].filter(Boolean).join(" · ") },
    { key: "loading", icon: "database", text: on.loading ? STATUS_LOADING : "" },
    // The tokens in the context window, for every agent that records them. Where the count
    // states the window (Codex), the percent too, behind a ring filled to that share: shown up
    // to 999%, since only a crafted transcript states a window so small that it goes past.
    { key: "context", icon: on.ring ? `ring-${ringStep(s.contextPct)}` : "cpu", text: context ? [`${fmtTokens(s.context)} context`, on.ring ? `${Math.min(999, s.contextPct)}%` : null].filter(Boolean).join(" · ") : "" },
  ].filter((g) => g.text);
  // The owner (TRD-17): the count in the context window always shows. So the other stats go
  // first, then the ring and percent, then the turns (only when a count is left to show).
  const steps = [() => { on.loading = false; }, () => { on.cache = false; }, () => { on.hidden = false; }, () => { on.tokens = false; }, () => { short = true; }, () => { on.tools = false; }, () => { on.ring = false; }, () => { on.turns = on.turns && !context; }];
  let out = build();
  for (const step of steps) {
    if (statusWidth(out) <= width) break;
    step();
    out = build();
  }
  return out;
}

// The agent's state for the header: { word, tone } or null. Only Claude Code reports a live
// status to Herdr (reports); for the others the transcript says only that the newest turn
// ended, so "Done" is all they get, and a running turn shows no word rather than a guess
// (it may be waiting on an approval). tone names a theme colour.
export function agentState({ ended = null, status = null, reports = false, newest = null } = {}) {
  if (ended) return { word: "Exited", tone: "dim" };
  if (reports && status === "blocked") return { word: "Needs you", tone: "blocked" };
  if (reports && status === "working") return { word: "Working", tone: "working" };
  if (newest?.done) return { word: "Done", tone: "done" };
  return null;
}

// Letters the panel already uses, so the quote key cannot be one of them.
export const TAKEN_LETTERS = Object.freeze(Object.keys(KEYS).filter((k) => /^[a-z]$/.test(k)));

// A theme colour at alpha a (0..1), as #rrggbbaa. Takes #rgb, #rgba, #rrggbb, #rrggbbaa,
// rgb() and rgba(); an existing alpha is multiplied. Anything else comes back unchanged.
export function alpha(color, a) {
  const c = String(color ?? "").trim();
  let r, g, b, base = 1;
  let m = c.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join("");
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
    if (h.length === 8) base = parseInt(h.slice(6, 8), 16) / 255;
  } else if ((m = c.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i))) {
    [r, g, b] = [m[1], m[2], m[3]].map((x) => Math.max(0, Math.min(255, Math.round(Number(x)))));
    if (m[4] != null) base = m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  } else return color;
  const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}${hex(Math.max(0, Math.min(1, base * a)) * 255)}`;
}

// Text split around case-insensitive matches of q: [{ t, hit }].
export function spans(text, q) {
  const s = text ?? "";
  const out = [];
  let at = 0;
  for (const [i, end] of matchRanges(s, q)) {
    if (end <= at) continue; // a second match inside a letter already marked
    if (i > at) out.push({ t: s.slice(at, i), hit: false });
    out.push({ t: s.slice(Math.max(i, at), end), hit: true });
    at = end;
  }
  if (at < s.length || !out.length) out.push({ t: s.slice(at), hit: false });
  return out;
}

// ---- the outline (o) ----
// One row per turn: its number, time, the first line of the prompt (core/words.js
// outlineText) and a pin mark.
// An outline row's height: the reading line plus 8 px, at least 30 px.
export function outlineHeight(size = TEXT_SIZE) { return Math.max(30, readType(size).line + 8); }
// The turn number's column, so the times line up: "#" and the widest number at 7.2 px a
// character (11.5 px tabular digits), and 6 px after it.
export function outlineNumW(maxN) { return Math.ceil((String(Math.max(1, maxN | 0)).length + 1) * 7.2) + 6; }

// Code fence names to the read-only editor's highlighters. Herdr's editor highlights the
// names on the right (checked in the app; RECIPE.md has the table); anything else is shown
// as plain text.
const LANG = {
  js: "js", javascript: "js", jsx: "js", mjs: "js", cjs: "js",
  ts: "js", tsx: "js", typescript: "js", mts: "js", cts: "js",
  json: "json", jsonc: "json", json5: "json", jsonl: "json",
  yaml: "yaml", yml: "yaml", toml: "yaml",
  bash: "bash", sh: "bash", shell: "bash", zsh: "bash", console: "bash", shellscript: "bash", dockerfile: "bash", docker: "bash", makefile: "bash", make: "bash",
  python: "python", py: "python",
  rust: "rust", rs: "rust",
  go: "go", golang: "go",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html", svelte: "html",
  css: "css", scss: "css", less: "css",
  sql: "sql",
  markdown: "markdown", md: "markdown",
  diff: "diff", patch: "diff",
};
export function langFor(fence) {
  return LANG[(fence ?? "").trim().toLowerCase()] ?? "txt";
}

// How many lines text takes when wrapped at `per` characters.
export function wrappedLines(text, per) {
  const p = Math.max(8, per);
  return (text ?? "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / p)), 0);
}

// Rows a code block takes when the editor wraps it at `per` characters: each line filled
// word by word (a break after a space), a word longer than a row split across rows.
// Herdr's Markdown view draws nothing for a block over 4,096 characters (on 0.1.14 a block
// of 4,090 draws and one of 4,099 measures 0 px tall). Longer Markdown is drawn as several
// blocks of at most MD_MAX bytes, split at blank lines outside fenced code, else at lines,
// else at words.
export const MD_MAX = 3500;
// UTF-8 bytes in a string, by UTF-16 unit: four for a surrogate pair, three for a lone
// surrogate, as TextEncoder counts. A for...of walk over the string cost 36 ms for a 34 KB
// reply in Herdr's QuickJS.
// A character takes 2 us in Herdr's engine, a pattern a tenth of that: text of plain ASCII, most
// of it, is known by one search.
const WIDE = /[^\x00-\x7f]/;
function utf8Len(s) {
  let n = s.length;
  if (!WIDE.test(s)) return n;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) { n += 1; continue; }
    if (c >= 0xd800 && c < 0xdc00) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) { n += 2; i++; continue; }
    }
    n += 2;
  }
  return n;
}
// A fence line at any indentation, as one in a list item is: its indent and its marks. A
// backtick after backtick marks makes the line inline code, not a fence.
export const FENCE = /^(\s*)(`{3,}(?=[^`]*$)|~{3,})/;
// Whether a line closes the fence `open` (a FENCE match): the same character, at least as many,
// nothing after but space, and at most 3 columns further in than the opening line.
export const endsFence = (line, open) => line.includes(open[2]) && closesFence(dropIndent(line, indentOf(open[1])), open[2]);
// Whether text takes more than max UTF-8 bytes. A character takes one to three (a pair of two
// takes four), so its length alone mostly says it.
const tooLong = (s, max) => s.length > max || (s.length * 3 > max && utf8Len(s) > max);
// Pieces joined by sep (ASCII) into runs of at most max UTF-8 bytes (a longer piece alone). Each
// run's length is kept as it grows: measuring the whole run again for every piece made a reply
// with long tables cost more than Herdr's time for a draw. Bytes are counted only where the
// length in characters does not say whether a piece still fits.
function packed(pieces, sep, max) {
  const out = [];
  let chunk = [];
  let chars = 0;
  let bytes = 0; // of the first `known` pieces of the chunk
  let known = 0;
  for (const p of pieces) {
    if (chunk.length) {
      const n = chars + sep.length + p.length;
      let fits = n <= max;
      if (fits && n * 3 > max) {
        for (; known < chunk.length; known++) bytes += (known ? sep.length : 0) + utf8Len(chunk[known]);
        fits = bytes + sep.length + utf8Len(p) <= max;
      }
      if (fits) { chunk.push(p); chars = n; continue; }
      out.push(chunk.join(sep));
    }
    chunk = [p];
    chars = p.length;
    bytes = 0;
    known = 0;
  }
  if (chunk.length) out.push(chunk.join(sep));
  return out;
}
// A Markdown table: lines that start with "|", the second of them a rule (TABLE_RULE).
const tableLine = (l) => l.trim().startsWith("|");
// A Markdown block split into its tables and the text around them, in order:
// [{ text, table }]. A table is its own part so the list can let it run wider than the
// reading line (tableNeed). Empty parts are dropped; text keeps its own blank lines.
export function splitTables(md) {
  const lines = String(md ?? "").split("\n");
  const out = [];
  let buf = [];
  const flush = (table) => {
    // Blank lines at both ends are left out line by line: a pattern walks the whole text for them,
    // 39 ms of a draw for a reply of 200,000 characters.
    let a = 0;
    let b = buf.length;
    while (a < b && !buf[a]) a++;
    while (b > a && !buf[b - 1]) b--;
    const text = buf.slice(a, b).join("\n");
    if (text.trim()) out.push({ text, table });
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (tableLine(lines[i]) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]) && tableLine(lines[i + 1])) {
      flush(false);
      let j = i;
      while (j < lines.length && tableLine(lines[j])) buf.push(lines[j++]);
      flush(true);
      i = j - 1;
    } else buf.push(lines[i]);
  }
  flush(false);
  return out.length ? out : [{ text: String(md ?? ""), table: false }];
}
// A table's cells, row by row, without the rule line.
export function tableCells(md) {
  return String(md ?? "").split("\n").filter((l) => tableLine(l) && !TABLE_RULE.test(l))
    .map((l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()));
}
// The width a table would like, in px: each column as wide as its longest cell, up to
// TABLE_COL_CHARS characters (a longer cell wraps), plus Herdr's cell padding.
export const TABLE_COL_CHARS = 40;
export const TABLE_CELL_PAD = 26;
export function tableNeed(md, charW) {
  const rows = tableCells(md);
  const cols = Math.max(0, ...rows.map((r) => r.length));
  let w = 0;
  for (let c = 0; c < cols; c++) {
    const most = Math.max(1, ...rows.map((r) => Math.min(TABLE_COL_CHARS, (r[c] ?? "").length)));
    w += most * charW + TABLE_CELL_PAD;
  }
  return Math.ceil(w);
}

export function mdChunks(md, max = MD_MAX) {
  const text = String(md ?? "");
  if (!tooLong(text, max)) return [text];
  const blocks = [];
  let cur = [];
  let fence = null;
  for (const line of text.split("\n")) {
    if (fence) { if (endsFence(line, fence)) fence = null; }
    else if (!line.trim()) { if (cur.length) blocks.push(cur.join("\n")); cur = []; continue; }
    else fence = FENCE.exec(line);
    cur.push(line);
  }
  if (cur.length) blocks.push(cur.join("\n"));
  const pieces = blocks.flatMap((b) => (!tooLong(b, max) ? [b] : splitBlock(b, max) ?? packed(wordsIn(b.split("\n"), max), "\n", max)));
  return packed(pieces, "\n\n", max);
}

export const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
export const PIPE_ROW = /^\s*\|/;
// A block too long for one chunk that holds a table or fenced code, split so that every chunk
// still draws as one: each later piece of a table starts with its header and rule rows again,
// and each piece of a fenced block is closed and opened again with the same fence line. The
// lines before and after it split as other text. Null for a block with neither, or when the
// repeated lines would take half the room.
function splitBlock(b, max) {
  const ls = b.split("\n");
  let at = -1;
  let end = -1;
  let head;
  let foot = "";
  for (let i = 0; i < ls.length && at < 0; i++) {
    if (PIPE_ROW.test(ls[i]) && i + 1 < ls.length && TABLE_RULE.test(ls[i + 1]) && ls[i + 1].includes("|")) {
      at = i;
      end = i + 2;
      while (end < ls.length && PIPE_ROW.test(ls[end])) end++;
      head = `${ls[i]}\n${ls[i + 1]}`;
    }
    const f = ls[i].match(FENCE);
    if (f) {
      let j = i + 1;
      while (j < ls.length && !endsFence(ls[j], f)) j++;
      if (j >= ls.length) return null;
      at = i;
      end = j + 1;
      head = ls[i];
      foot = `\n${ls[j]}`;
    }
  }
  if (at < 0) return null;
  const top = head.split("\n").length;
  const body = ls.slice(at + top, foot ? end - 1 : end);
  const extra = utf8Len(head) + 1 + utf8Len(foot);
  if (extra * 2 > max || !body.length) return null;
  const room = max - extra;
  const pre = ls.slice(0, at);
  const tail = ls.slice(end);
  const rest = (part) => (part.length ? packed(wordsIn(part, max), "\n", max) : []);
  const own = packed(wordsIn(body, room), "\n", room).map((part) => `${head}\n${part}${foot}`);
  return [...rest(pre), ...own, ...(tail.length ? splitBlock(tail.join("\n"), max) ?? rest(tail) : [])];
}
// Lines, with any line longer than the room split at words.
function wordsIn(ls, room) { return ls.flatMap((l) => (tooLong(l, room) ? cutWords(l, room) : [l])); }
// A line in pieces of at most room UTF-8 bytes that start at a word (a longer word alone, with the
// space after it), as many words in each as fit. Found from the place where the room ends, back to
// the word there: taken word by word, the 6,000 characters of one paragraph were 25 ms in Herdr.
const SPACE = /\s/;
const WORD = /\S+\s*/y;
function cutWords(l, room) {
  let at = l.search(/\S/);
  if (at < 0) return [l];
  const out = [];
  while (at < l.length) {
    let end = fitEnd(l, at, room);
    if (end < l.length) {
      while (end > at && !(SPACE.test(l[end - 1]) && !SPACE.test(l[end]))) end--;
      if (end === at) { WORD.lastIndex = at; end += WORD.exec(l)[0].length; }
    }
    out.push(l.slice(at, end));
    at = end;
  }
  return out;
}
// The furthest end of the text from `at` that takes at most room UTF-8 bytes.
function fitEnd(l, at, room) {
  const end = Math.min(l.length, at + room);
  if (!WIDE.test(l.slice(at, end))) return end;
  let n = 0;
  for (let i = at; i < end; i++) {
    const c = l.charCodeAt(i);
    const pair = c >= 0xd800 && c < 0xdc00 && l.charCodeAt(i + 1) >= 0xdc00 && l.charCodeAt(i + 1) < 0xe000;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3;
    if (n > room) return i;
    if (pair) i++;
  }
  return end;
}

// Herdr's Markdown reads $…$ as inline math and shows the text between as written, so a
// **bold** span between two prices keeps its asterisks. Dollar signs outside code are
// escaped; one already escaped stays as it is.
export function escapeDollars(md) {
  let fence = null;
  return String(md ?? "").split("\n").map((line) => {
    if (fence) { if (endsFence(line, fence)) fence = null; return line; }
    fence = FENCE.exec(line);
    if (fence || !line.includes("$")) return line;
    return line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/\\?\$/g, (m) => (m === "$" ? "\\$" : m)))).join("");
  }).join("\n");
}

// The start of a Markdown block, for an open reply past its 200,000-character cap: it ends at
// a paragraph when one ends in the last third, else at a word. It never ends on a bare list
// marker or a table row cut short, closes a bold left open, then adds "…".
export function cutMd(md, n) {
  let s = String(md ?? "").slice(0, n);
  const para = s.lastIndexOf("\n\n");
  s = para > n * 0.66 ? s.slice(0, para) : s.replace(/\s+\S*$/, "");
  const lines = s.trimEnd().split("\n");
  const whole = String(md ?? "").split("\n");
  const bare = /^\s*(?:[-*+]|\d+[.)])?\s*(?:\*\*|__|\*|_)?\s*$/;
  const shortRow = (i) => /^\s*\|/.test(lines[i]) && lines[i].trimEnd() !== (whole[i] ?? "").trimEnd();
  while (lines.length > 1 && (bare.test(lines.at(-1)) || shortRow(lines.length - 1))) lines.pop();
  let last = lines.at(-1) ?? "";
  if ((last.match(/\*\*/g) ?? []).length % 2) last = `${last.trimEnd()}**`;
  lines[lines.length - 1] = last;
  const body = lines.join("\n").trimEnd();
  return /^\s*\|/.test(last) ? `${body}\n\n…` : `${body} …`;
}

// The full-window gallery: an image's box inside the room it has, its shape kept, never
// larger than its own pixels (a small image stays sharp). Unknown dimensions take the room.
export function galleryBox(img, roomW, roomH) {
  const W = Math.max(40, Math.floor(roomW));
  const H = Math.max(40, Math.floor(roomH));
  const w = Number(img?.w);
  const h = Number(img?.h);
  if (!(w > 0 && h > 0)) return { w: W, h: H };
  const k = Math.min(1, W / w, H / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// The viewer's reading panel: the turn that carried the images, beside the image from
// VIEWER.WIDE design px (VIEWER.PANEL_W wide, about 68 characters a line at 14 px), else
// docked under it (VIEWER.PANEL_H tall, at most 45% of the window, its text at most
// VIEWER.MEASURE wide). The thumbnail strip under the image is shorter when narrow.
export const VIEWER = Object.freeze({
  TOP: 52, WIDE: 1100, PANEL_W: 500, PANEL_H: 300, MEASURE: 560, STRIP: 64, STRIP_NARROW: 52,
  THUMB: 40, THUMB_NARROW: 32, SIDE: 64, HEAD: 40, FOOT: 48, PAD: 24,
});
// The viewer's parts for a window W by H (design px), with the panel shown or not: whether
// it is wide, the panel's size, the strip and thumbnail heights, and the room the image has
// (galleryBox), between the round buttons and above the strip.
export function viewerLayout(W, H, panel = true) {
  const w = Math.max(200, Number(W) || 0);
  const h = Math.max(200, Number(H) || 0);
  const wide = w >= VIEWER.WIDE;
  const strip = wide ? VIEWER.STRIP : VIEWER.STRIP_NARROW;
  const thumb = wide ? VIEWER.THUMB : VIEWER.THUMB_NARROW;
  const panelW = panel && wide ? VIEWER.PANEL_W : 0;
  const panelH = panel && !wide ? Math.min(VIEWER.PANEL_H, Math.round(h * 0.45)) : 0;
  const stageW = w - (panelW ? panelW + 1 : 0);
  const stageH = h - VIEWER.TOP - 1 - (panelH ? panelH + 1 : 0);
  return {
    wide, panel: Boolean(panel), panelW, panelH, strip, thumb, stageW, stageH,
    room: { w: Math.max(40, stageW - 2 * VIEWER.SIDE), h: Math.max(40, stageH - strip - 16) },
    // A narrow panel's text column and its side padding, centred under the image.
    padX: panelH ? Math.max(VIEWER.PAD, Math.floor((w - VIEWER.MEASURE) / 2)) : VIEWER.PAD,
  };
}
// A key in the viewer: the action, or null. Arrows and h, l step the images and wrap; with
// the panel shown j, k and Space scroll the reply a block, else they step as before.
export function viewerKey(e, panel = true) {
  const m = e?.modifiers ?? {};
  if (m.platform || m.control || m.alt || m.function) return null;
  const k = e?.key ?? "";
  if (["left", "up", "h", "pageup"].includes(k)) return "prev";
  if (["right", "down", "l", "pagedown"].includes(k)) return "next";
  if (k === "j" || k === "space") return panel ? "down" : "next";
  if (k === "k") return panel ? "up" : "prev";
  if (k === "i") return "panel";
  if (k === "c") return "copy";
  if (k === "home") return "first";
  if (k === "end") return "last";
  if (k === "escape" || k === "q" || k === "enter") return "close";
  if (/^[1-9]$/.test(k)) return `go:${Number(k) - 1}`;
  return null;
}
// Keys while the settings card is open and none of its fields has the keyboard: the card
// scrolls, and the list under it stays where it was. Esc and the comma close it (keyAction).
export function cardKey(e) {
  const m = e?.modifiers ?? {};
  if (m.platform || m.control || m.alt || m.function || m.shift) return null;
  const k = e?.key ?? "";
  if (k === "down" || k === "j") return "down";
  if (k === "up" || k === "k") return "up";
  if (k === "pagedown" || k === "space") return "pagedown";
  if (k === "pageup") return "pageup";
  if (k === "home") return "home";
  if (k === "end") return "end";
  return null;
}
// The settings card's scroll by keys. Herdr can only bring one of a scroll area's direct
// children into view, with the smallest scroll, so the card's scroll area holds a 1 px mark
// every CARD_MARK px down its rows (and one on the last pixel). cardMarks gives their places.
// cardScroll: where a key takes the view from y (rows h tall, a view of viewH), and the mark
// that gets it there: going down, a mark viewH - 1 under the new top, brought up to the
// bottom edge; going up, the mark at the new top, brought down to the top edge. A line is
// CARD_LINE px; a page is the view less a line, so a line of the last page stays in sight.
export const CARD_MARK = 8;
export const CARD_LINE = 40;
export function cardMarks(h) {
  const last = Math.max(0, Math.floor(h) - 1);
  const out = [];
  for (let y = 0; y < last; y += CARD_MARK) out.push(y);
  out.push(last);
  return out;
}
export function cardScroll(kind, y, h, viewH) {
  if (!(h > 0) || !(viewH > 0)) return null;
  const maxY = Math.max(0, h - viewH);
  if (maxY < 1) return null;
  const page = Math.max(CARD_LINE, viewH - CARD_LINE);
  const want = { down: y + CARD_LINE, up: y - CARD_LINE, pagedown: y + page, pageup: y - page, home: 0, end: maxY }[kind];
  if (want == null) return null;
  const to = Math.max(0, Math.min(maxY, want));
  if (Math.abs(to - y) < 1) return null;
  const marks = cardMarks(h);
  const near = (at) => marks.reduce((best, m, i) => (Math.abs(m - at) < Math.abs(marks[best] - at) ? i : best), 0);
  if (to > y) {
    const i = near(to + viewH - 1);
    return { y: Math.max(0, Math.min(maxY, marks[i] + 1 - viewH)), mark: i };
  }
  const i = near(to);
  return { y: marks[i], mark: i };
}
// The settings card's ring (issue 104) on a control the view does not show in full: the
// view's new place, so [y0, y1] of the rows (the control) shows, from y, with h the rows'
// height and viewH the view's. { y, mark } as cardScroll gives, or null when the control shows
// already or the view cannot move. A control above the view comes to its top edge; one below
// comes to its bottom edge, or to the top edge when it is taller than the view. The marks are
// 8 px apart, so the edge lands up to 7 px further on, never short of the control.
export function cardReveal(y0, y1, y, h, viewH) {
  if (!(h > 0) || !(viewH > 0)) return null;
  const maxY = Math.max(0, h - viewH);
  let to = y;
  if (y0 < y) to = y0;
  else if (y1 > y + viewH) to = y1 - y0 > viewH ? y0 : y1 - viewH;
  to = Math.max(0, Math.min(maxY, to));
  if (Math.abs(to - y) < 1) return null;
  const marks = cardMarks(h);
  if (to < y) {
    let i = 0;
    while (i + 1 < marks.length && marks[i + 1] <= to) i++;
    return { y: marks[i], mark: i };
  }
  let i = marks.findIndex((m) => m >= to + viewH - 1);
  if (i < 0) i = marks.length - 1;
  return { y: Math.max(0, Math.min(maxY, marks[i] + 1 - viewH)), mark: i };
}
// One line of a prompt as pieces: plain text, and each pasted-image label ([Image #3]) with
// its number. A label inside an inline code span stays text.
export function labelPieces(line) {
  const out = [];
  for (const tok of inlineTokens(String(line ?? ""), { markdown: false })) {
    const m = tok.kind === "label" ? /^\[Image #(\d+)\]$/.exec(tok.t) : null;
    if (m) out.push({ t: tok.t, n: Number(m[1]) });
    else if (out.length && out.at(-1).n == null) out.at(-1).t += tok.t;
    else out.push({ t: tok.t });
  }
  return out;
}
// j and k in the viewer's reading panel. A scroll handle only reveals a child with the least
// scroll, and cannot say where the view is, so the panel keeps its own estimate (y, from these
// moves and the wheel) and the parts' measured heights (sizes; pt and pb are the scroll area's
// padding). The places a press can go: the top, the start of each part that can reach the
// top of the view, and the end. d 1 goes to the next place below y, -1 to the one above.
// Returns { y, steps } (the parts to reveal in turn), or null when there is nowhere to go.
// Going down, the first step reveals the first part whose bottom then puts the view at or
// past the place (overshooting by less than that part), and the second brings the place's
// part back to the top edge.
export function replyScroll(sizes, viewH, y, d, pt = 4, pb = 20) {
  const n = sizes.length;
  if (!n || !(viewH > 0)) return null;
  const start = [];
  let at = pt;
  for (const h of sizes) { start.push(at); at += Math.max(0, h); }
  const maxY = Math.max(0, at + pb - viewH);
  if (maxY < 1) return null;
  const places = [0];
  for (let k = 1; k < n; k++) if (start[k] < maxY - 1) places.push(start[k]);
  places.push(maxY);
  const to = d > 0 ? places.find((p) => p > y + 1) : places.filter((p) => p < y - 1).pop();
  if (to == null) return null;
  if (to === maxY) return { y: to, steps: [n - 1] };
  const part = to === 0 ? 0 : start.indexOf(to);
  if (to < y) return { y: to, steps: [part] };
  let m = part;
  while (m < n - 1 && start[m] + sizes[m] - viewH < to - 1) m++;
  const lands = start[m] + sizes[m] - viewH;
  return { y: to, steps: Math.abs(lands - to) <= 1 ? [m] : [m, part] };
}

// A reply as blocks for the reading panel, so j and k move a paragraph at a time: split at
// blank lines outside fenced code, a block that starts indented (a list item's next
// paragraph, which alone would read as code) kept with the one before, and each block
// longer than Herdr draws split again (mdChunks).
export function replyBlocks(md) {
  const blocks = [];
  let cur = [];
  let fence = null;
  const flush = () => {
    if (!cur.length) return;
    const b = cur.join("\n");
    if (blocks.length && /^[ \t]/.test(cur[0])) blocks[blocks.length - 1] += `\n\n${b}`;
    else blocks.push(b);
    cur = [];
  };
  for (const line of String(md ?? "").split("\n")) {
    if (fence) { if (endsFence(line, fence)) fence = null; }
    else if (!line.trim()) { flush(); continue; }
    else fence = FENCE.exec(line);
    cur.push(line);
  }
  flush();
  return blocks.flatMap((b) => mdChunks(b));
}

// A reply block (replyBlocks) that is one fenced code block and nothing else: its language
// and its code, for the viewer's code box. Anything else, or a fence left open, is null.
export function fencedBlock(block) {
  const m = String(block ?? "").match(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\n`]*)\n([\s\S]*?)\n {0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m || m[4][0] !== m[1][0] || m[4].length < m[1].length) return null;
  return { lang: m[2].trim().split(/\s+/)[0] || "", text: m[3] };
}

// A mono character's width in ems, for counting wrapped rows of code, a tool's output and
// a call's command. Most terminal fonts are 0.6 em; a little over, so a count runs long
// (a spare blank row) rather than short (a cut last row).
export const MONO_EM = 0.62;

// Text cut to `max` wrapped rows of `per` characters (codeRows' wrapping): the text, its
// rows (at most max), and whether it was cut. A cut text ends in an ellipsis.
export function wrapCap(text, per, max) {
  const src = String(text ?? "");
  const all = codeRows(src, per);
  if (all <= max) return { text: src, rows: Math.max(1, all), cut: false };
  const p = Math.max(8, Math.floor(per));
  const out = [];
  let used = 0;
  for (const line of src.split("\n")) {
    const n = codeRows(line, p);
    if (used + n <= max) { out.push(line); used += n; if (used === max) break; continue; }
    const room = (max - used) * p - 1;
    if (room > 0) out.push(line.slice(0, room));
    used = max;
    break;
  }
  let kept = out.join("\n").replace(/\s+$/, "");
  while (kept && codeRows(`${kept}…`, p) > max) kept = kept.slice(0, -1).replace(/\s+$/, "");
  return { text: `${kept}…`, rows: max, cut: true };
}

export function codeRows(text, per) {
  const p = Math.max(8, Math.floor(per));
  let rows = 0;
  for (const line of (text ?? "").split("\n")) {
    let n = 1, used = 0;
    for (const word of line.match(/\S+\s*/g) ?? []) {
      let w = word.length;
      if (used > 0 && used + word.trimEnd().length > p) { n++; used = 0; }
      while (w > p) { if (used > 0) { n++; used = 0; } w -= p; n++; }
      used += w;
    }
    rows += n;
  }
  return rows;
}

// A prompt clipped to `lines` wrapped lines of `per` characters and at most `maxChars`.
// more: the wrapped lines left out (0 when the whole text fits).
export function clipPrompt(text, lines, per, maxChars = 600) {
  const all = (text ?? "").replace(/\s+$/, "");
  const p = Math.max(8, per);
  const total = wrappedLines(all, p);
  if (total <= lines && all.length <= maxChars) return { text: all, more: 0 };
  const out = [];
  let used = 0;
  for (const l of all.split("\n")) {
    const need = Math.max(1, Math.ceil(l.length / p));
    if (used + need <= lines) { out.push(l); used += need; continue; }
    const room = lines - used;
    if (room > 0) out.push(`${l.slice(0, room * p).replace(/\s+\S*$/, "")} …`);
    used = lines;
    break;
  }
  let shown = out.join("\n");
  if (shown.length > maxChars) shown = `${shown.slice(0, maxChars).replace(/\s+\S*$/, "")} …`;
  return { text: shown, more: Math.max(1, total - Math.min(lines, wrappedLines(shown, p))) };
}

// Local calendar day of a time, for day dividers.
export function dayKey(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function dayLabel(ts, now = Date.now()) {
  const k = dayKey(ts);
  if (k === dayKey(now)) return "Today";
  if (k === dayKey(now - 86400000)) return "Yesterday";
  const d = new Date(ts);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getDate()} ${months[d.getMonth()]}`;
}

// A day divider's words: {name: "Yesterday", date: "Wed 4 Nov"} for today and yesterday,
// {name: "Monday 2 Nov", date: null} further back.
export function dayParts(ts, now = Date.now()) {
  const d = new Date(ts);
  const wd = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = dayLabel(ts, now);
  const date = `${d.getDate()} ${months[d.getMonth()]}`;
  return label === "Today" || label === "Yesterday" ? { name: label, date: `${wd.slice(0, 3)} ${date}` } : { name: `${wd} ${date}`, date: null };
}

// The day on a rail card: the day bands' words, short. "Today", "Yesterday", then the short
// weekday and the date, "Fri 13 Nov", with the year when it is not this year,
// "Mon 28 Dec 2025". One rule at every distance, so the card and the list agree.
export function railDay(ts, now = Date.now()) {
  if (!ts) return null;
  const label = dayLabel(ts, now);
  if (label === "Today" || label === "Yesterday") return label;
  const d = new Date(ts);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
  const year = d.getFullYear() !== new Date(now).getFullYear() ? ` ${d.getFullYear()}` : "";
  return `${wd} ${label}${year}`;
}

// "#12" (or "#" while typing it) in the filter field jumps to a turn instead of filtering.
// Returns the turn number, 0 for a bare "#", or null when the text is a filter.
export function jumpTarget(q) {
  const m = (q ?? "").trim().match(/^#(\d*)$/);
  return m ? Number(m[1] || 0) : null;
}

// ---- collapsed rows -------------------------------------------------------------------

// Width of one character in "average characters": East Asian wide characters and emoji
// take two.
export function charUnits(ch) {
  const c = ch.codePointAt(0);
  if (c < 0x1100) return 1;
  return (c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60)
    || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1;
}
// Text with no wide character (and no surrogate pair) is one unit per UTF-16 code unit, so
// its width is its length. The test runs natively; the per-character loop is only for the
// rest. (Herdr runs mods in an interpreter that interrupts a slow render.)
const NARROW = /^[\u0000-\u10ff]*$/;
export const units = (s) => {
  if (NARROW.test(s)) return s.length;
  let n = 0;
  for (const ch of s) n += charUnits(ch);
  return n;
};
// The longest head of s that fits in `room` units.
export const headFit = (s, room) => {
  if (NARROW.test(s)) return s.slice(0, Math.max(0, room));
  let head = "";
  let hu = 0;
  for (const ch of s) { const u = charUnits(ch); if (hu + u > room) break; head += ch; hu += u; }
  return head;
};

// The part of a too-long token's head that ends a line: up to and including its last "/" or
// "-", so a path breaks between its parts ("median-of-" then "three.js") rather than inside
// a word, or the whole head (a break at any character) when it has neither, or when the
// last one would leave the line less than half full. "." would split off a file's extension
// or a number's decimals, and "_" a snake_case name, so neither is a break.
export function tokenBreak(head) {
  const i = Math.max(head.lastIndexOf("/"), head.lastIndexOf("-"));
  return i + 1 >= Math.ceil(head.length / 2) ? head.slice(0, i + 1) : head;
}

// Text wrapped at word boundaries into lines of at most `perLine` average characters
// (a long unbroken token, such as a path, breaks after a "/" or "-", else hard), clipped
// to `limit` lines. The last line ends in "…" only when text was left out. Newlines
// collapse to spaces. Returns { lines: string[], cut }, and hard: the indexes of lines that
// end inside a token (after its "/" or "-", or broken hard), when there are any (every other
// line ends where a space was). The drawing shows each line as its own one-line element,
// so the row height the list is given is exact.
//
// Only the start of the text is read: `limit` lines of `perLine` units cover at most
// limit * (perLine + 1) characters, so the text is cut a line beyond that before it is
// split. A word the cut splits is dropped, so it cannot fit where the whole word would
// not; a split token longer than a line is kept, since it breaks hard either way.
export function rowLines(text, limit, perLine) {
  const per = Math.max(4, Math.floor(perLine));
  const max = Math.max(1, Math.floor(limit));
  const cap = (max + 1) * (per + 1) + 2;
  const raw = String(text ?? "");
  let src = (raw.length > cap * 8 ? raw.slice(0, cap * 8) : raw).replace(/\s+/g, " ").trim();
  let clipped = raw.length > cap * 8;
  if (src.length > cap) {
    src = src.slice(0, cap);
    clipped = true;
    const sp = src.lastIndexOf(" ");
    if (sp > 0 && cap - sp <= per + 1) src = src.slice(0, sp);
  }
  const words = src ? src.split(" ") : [];
  const lines = [];
  const hard = [];
  let line = "";
  let used = 0;
  let cut = false;
  const push = () => { lines.push(line); line = ""; used = 0; };
  outer: for (let wi = 0; wi < words.length; wi++) {
    let w = words[wi];
    let wu = units(w);
    if (used && used + 1 + wu > per) { push(); if (lines.length >= max) { cut = true; break; } }
    // Hard breaks for a token longer than a line: right after its last "/" or "-" that fits
    // (tokenBreak), else at any character.
    while (wu > per - (used ? used + 1 : 0)) {
      const head = tokenBreak(headFit(w, per - (used ? used + 1 : 0)));
      if (!head) { push(); if (lines.length >= max) { cut = true; break outer; } continue; }
      line += (used ? " " : "") + head;
      used += (used ? 1 : 0) + units(head);
      w = w.slice(head.length);
      wu = units(w);
      push();
      if (w) hard.push(lines.length - 1);
      if (lines.length >= max) { cut = Boolean(w) || wi < words.length - 1 || clipped; break outer; }
    }
    if (!w) continue;
    line += (used ? " " : "") + w;
    used += (used ? 1 : 0) + wu;
  }
  if (line && lines.length < max) lines.push(line);
  else if (line) cut = true;
  if (clipped && lines.length) cut = true;
  if (cut && lines.length) {
    // Room for the ellipsis on the last line.
    let last = lines[lines.length - 1];
    if (units(last) + 1 > per) last = headFit(last, per - 1);
    lines[lines.length - 1] = `${last.replace(/[\s.,;:]+$/, "")}…`;
  }
  return hard.length ? { lines, cut, hard } : { lines, cut };
}

// A reply as one paragraph of plain text for a row preview: no emphasis, code, heading or
// quote marks; list items joined with " · "; fenced code as "[code]"; link text kept.
// With `max`, stops once it has about that many characters (a row shows a few lines), and
// reads at most max * 8 + 512 characters outside fenced code. A fence's body is skipped
// with one search for its closing line, so the prose after a long code block is still
// read and a fence costs no per-line work.
// The start of a reply as Markdown for a collapsed row: whole source lines, as many as fit
// in `lines` reading lines of `per` characters (a blank line, the gap between blocks,
// counts half a line; a code line counts one and never wraps). A code fence cut open is
// closed, so the rest of the row does not turn into code. { md, cut, lines }.
// job: an object kept between calls, to count a long text in steps (longturn.js). Null is returned
// after a step when job.over() says so; the next call goes on there, also after a draw Herdr stopped.
export function mdPreview(md, lines, per, maxChars = Math.min(4000, (lines + 2) * Math.max(8, per) * 3), job = null) {
  const from = String(md ?? "").slice(0, maxChars);
  // The pattern walks the whole text: 15 ms for 200,000 characters, and few have a return in them.
  const src = job?.src ?? (from.includes("\r") ? from.replace(/\r\n?/g, "\n") : from).split("\n");
  const w = Math.max(8, per);
  const out = job?.out ?? [];
  let { at, used, fence } = job?.at ?? { at: 0, used: 0, fence: null };
  out.length = at; // a stop can leave lines past the last step's
  let cut = false;
  let room = job?.step ?? Infinity;
  for (let i = at; i < src.length; i++) {
    if (room <= 0) {
      Object.assign(job, { src, out, at: { at: i, used, fence } });
      if (job.over()) return null;
      room = job.step;
    }
    const line = src[i];
    room -= line.length + (job?.line ?? 0);
    const open = FENCE_OPEN.exec(line);
    let cost;
    if (fence) cost = closesFence(line, fence) ? 0 : 1;
    else if (open) cost = 0;
    else if (!line.trim()) cost = out.length && out[out.length - 1].trim() ? 0.5 : 0;
    else cost = Math.max(1, Math.ceil(units(line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/, "  ").replace(/[*_`]/g, "")) / w));
    if (used + cost > lines + 1e-9) {
      cut = true;
      // A paragraph or list item longer than the lines left: its start, cut at a word.
      const rest = Math.floor(lines - used + 1e-9);
      if (!fence && !open && line.trim() && rest >= 1) {
        const max = rest * w - 2;
        let end = 0;
        let n = 0;
        for (const m of line.matchAll(/\S+\s*/g)) { const u = units(m[0]); if (n + u > max) break; n += u; end = m.index + m[0].length; }
        if (end > 0) { out.push(`${line.slice(0, end).trimEnd()} …`); used += rest; }
      }
      break;
    }
    used += cost;
    out.push(line);
    if (fence) { if (closesFence(line, fence)) fence = null; } else if (open) fence = open[1];
  }
  if (!cut && src.length && String(md ?? "").length > maxChars) cut = true;
  // In a list of its own: a stop from here on goes on from a job's lines as they are.
  const got = job ? out.slice() : out;
  while (got.length && !got[got.length - 1].trim()) got.pop();
  if (fence) got.push(fence);
  return { md: got.join("\n"), cut, lines: Math.max(1, Math.ceil(used)), gaps: got.filter((l, i) => !l.trim() && got[i - 1]?.trim()).length };
}

// A reply under a search, as one run that holds its first match, or null when it has none.
// The match is the filter's (core/turns.js matches): the reply as written, all of it, case
// ignored, so the flattening's own words ("[code]", " · ") never count. The run is the reply
// flattened from the start of the match's line (from the top when the match is near it); a
// match the flattening drops (in a code fence's opening line, a link's address, emphasis marks
// inside the query) shows in the source around it instead.
export function searchPreview(md, q, chars = 1200) {
  const s = String(md ?? "");
  const needle = String(q ?? "").toLowerCase();
  const at = matchRanges(s, needle).next().value?.[0] ?? -1;
  if (at < 0) return null;
  const from = at < chars ? 0 : s.lastIndexOf("\n", at) + 1;
  const lead = from > 0 ? "… " : "";
  const flat = flattenMd(s.slice(from, Math.max(from + chars * 2, at + needle.length + chars)));
  if (flat.toLowerCase().includes(needle)) return lead + flat;
  const a = Math.max(0, at - chars);
  return (a > 0 ? "… " : "") + s.slice(a, at + needle.length + chars).replace(/\s+/g, " ").trim();
}

// Text cut in the middle to at most `max` characters: "plugin:rev…ew-pr".
export function middle(text, max) {
  const s = [...String(text ?? "")];
  if (s.length <= max) return s.join("");
  const keep = Math.max(2, max - 1);
  const head = Math.ceil(keep / 2);
  return `${s.slice(0, head).join("")}…${s.slice(s.length - (keep - head)).join("")}`;
}

// Row geometry, shared by the drawing and the stated heights. A collapsed turn is drawn as
// a chat exchange, 16 px in from each side (where an open turn's text starts): the person's
// message in a bubble on the right (an agent's on the left, under its sender's name), the
// strip under it (META: copy, pin, "#7 · 9:12 AM", shown on the selected turn), the line
// ("Worked for 2m 31s" over a hairline, LINE), the reply as plain text, then the strip under
// the reply (ACTS: copy, quote, select, terminal, shown on the selected turn). Both strips
// keep their height when they show nothing, so nothing moves when a turn is selected. The
// bubble is at most 82% of the text width (90% under 320 px) and has 10 px of padding each
// side and 6 px above and below. The *_CHAR widths are measured at 13 px; readType scales
// them to the reading size.
export const ROW = Object.freeze({
  META: 16, STATS: 16, LINE: 24, ACTS: 16, MORE: 18, PAD_T: 8, PAD_B: 10, GAP: 6, PAD_X: 16,
  BUBBLE_PX: 10, BUBBLE_PY: 6, PROMPT_CHAR: 6.7, AGENT_CHAR: 6.5, REPLY_CHAR: 6.7, CHIP_CHAR: 7.3,
});

// ---- reading type ----
// Message and reply text is set for reading, a step above the pane's 11.5 to 12.5 px labels
// (names, dates, the stats line and Show more keep those): settings textSize, 14 px by
// default, 12 to 18. Its lines are LINE_RATIO times the size apart, 22 px at 14 (WCAG 2.2 SC 1.4.8
// asks for at least 1.5; Orca's chat uses 1.54), and a line holds about MEASURE characters however wide the pane (SC 1.4.8: no
// more than 80; Bringhurst: 45 to 75, 66 the ideal). PROSE_EM is an average character of
// English prose in the system sans, in em, so MEASURE * PROSE_EM em is the line's width.
export const TEXT_SIZE = 14;
export const LINE_RATIO = 1.57;
export const TEXT_RANGE = Object.freeze([12, 18]);
export const MEASURE = 70;
export const PROSE_EM = 0.47;
// The text column steps with the pane (the owner's breakpoints): a line of 70 characters
// (MEASURE, the line the owner found right, 461 px at 14 px), then 90 (the top of
// Butterick's 45 to 90) and 120 as the pane grows. A bubble stops at the 90 line.
export const STEPS = Object.freeze([MEASURE, 90, 120]);
export const BUBBLE_CHARS = 90;
export function readType(size = TEXT_SIZE, chars = MEASURE) {
  const px = Number.isFinite(size) ? Math.max(TEXT_RANGE[0], Math.min(TEXT_RANGE[1], size)) : TEXT_SIZE;
  const k = px / 13;
  const n = chars > 0 ? chars : MEASURE;
  const line = (c) => (Number.isFinite(c) ? Math.round(c * PROSE_EM * px) : Infinity);
  return Object.freeze({
    size: px, small: px - 0.5, line: Math.round(px * LINE_RATIO),
    prompt: ROW.PROMPT_CHAR * k, agent: ROW.AGENT_CHAR * k, reply: ROW.REPLY_CHAR * k,
    measure: line(n), bubble: line(Math.min(n, BUBBLE_CHARS)),
  });
}

// The widest a bubble can be (its text no wider than a reading line), and the width of the
// text inside it.
export function bubbleMax(width, size = TEXT_SIZE, chars = MEASURE) {
  const fit = Math.floor((width - 2 * ROW.PAD_X) * (width < 320 ? 0.9 : 0.82));
  return Math.max(80, Math.min(fit, readType(size, chars).bubble + 2 * ROW.BUBBLE_PX));
}
export function rowTextWidth(width, _agent = false, size = TEXT_SIZE, chars = MEASURE) { return Math.max(60, bubbleMax(width, size, chars) - 2 * ROW.BUBBLE_PX); }
// The pane's text width, less the exchange's padding (labels, code), and the reply's: that,
// at most one reading line.
export function replyWidth(width) { return Math.max(60, width - 2 * ROW.PAD_X); }
export function readWidth(width, size = TEXT_SIZE, chars = MEASURE) { return Math.min(replyWidth(width), readType(size, chars).measure); }
// Side gutters: from the pane's edge to the text, at most MAX px. The column holds the text,
// one reading line of its step, and the turns' rows pad ROW.PAD_X inside it, so columnWidth
// is the text plus 2 * ROW.PAD_X; a pane wider than that centres it, which splits the spare
// room evenly, and a resize inside a step moves only those margins. A pane too narrow for a
// whole line and MAX each side takes the room from the gutters first, down to MIN, and only
// then from the text, which follows the pane from there (no snap-back to a wider pane).
// Bubbles and replies end at the same edge. gutter() is the rail's own measure (railRoom).
export const GUTTER = Object.freeze({ PCT: 0.08, MIN: 24, MAX: 56 });
export function gutter(paneW) { return Math.max(GUTTER.MIN, Math.min(GUTTER.MAX, Math.round(paneW * GUTTER.PCT))); }
export function columnWidth(paneW, size = TEXT_SIZE, chars = MEASURE) {
  const line = readType(size, chars).measure;
  const side = Math.max(GUTTER.MIN, Math.min(GUTTER.MAX, Math.floor((paneW - line) / 2)));
  const text = Math.max(60, Math.min(line, paneW - 2 * side));
  return Math.min(paneW, text + 2 * ROW.PAD_X);
}
// The width that fits a reading line: the line and GUTTER.MAX each side. 573 px at 14 px
// for 70 characters, 704 for 90 and 902 for 120; it scales with Text size. Cmd-Shift-T opens
// Threads at its step's width, and w fits the pane to it.
export function fitWidth(size = TEXT_SIZE, chars = MEASURE) { return readType(size, chars).measure + 2 * GUTTER.MAX; }
// The column's step for a pane (STEPS, in characters): a step's line once the pane fits it
// (fitWidth: 704 and 902 px at 14 px), and back down only STEP_BACK px under that (688 and
// 886), so a pane a few px either side of a switch point does not flip the column (and
// re-wrap every turn) on each move. cur: the step the pane shows now, or null for none yet.
// The switch points and the 16 px scale with the text size.
export const STEP_BACK = 16;
// After a resize that changes the column (another step, or a pane narrower than the narrowest
// step), the turns are laid out again once the pane has been still this long. A person who
// stops moving with the button still down usually moves on within it (the owner's report on
// 300 ms, 21 Nov 2026). A resize inside a step lays nothing out again, so nothing waits.
export const REWRAP_PAUSE_MS = 1200;
// A size change this long after a release is still that drag's: the release reaches the mod
// before the frame that lays out the pointer's last move.
export const RELEASE_GRACE_MS = 100;
// Whether a resize is still going on, so a costly re-wrap waits. sizeAt: the pane's last size
// change; upAt: the last release of the left button anywhere in the window (Herdr 0.1.18 and
// later: on_window_mouse_up), null where Herdr has no such signal or none has come. A release
// with no size change more than RELEASE_GRACE_MS after it ends the drag at once. Without one
// (an older Herdr, a resize by key or by the window's own edge, a pause with the button
// down), the pane has to be still for REWRAP_PAUSE_MS.
export function resizing(now, sizeAt, upAt = null) {
  const at = sizeAt ?? 0;
  if (now - at >= REWRAP_PAUSE_MS) return false;
  return !(Number.isFinite(upAt) && at - upAt <= RELEASE_GRACE_MS);
}
export function columnStep(paneW, size = TEXT_SIZE, cur = null) {
  if (!Number.isFinite(paneW)) return cur ?? STEPS[0];
  const back = Math.round((STEP_BACK * readType(size).size) / TEXT_SIZE);
  let i = STEPS.indexOf(cur);
  if (i < 0) i = 0;
  while (i + 1 < STEPS.length && paneW >= fitWidth(size, STEPS[i + 1])) i++;
  while (i > 0 && paneW < fitWidth(size, STEPS[i]) - back) i--;
  return STEPS[i];
}

// ---- pasted images over a message ----
// Tiles over the message, on the right: each THUMB high, about a third of the widest bubble
// (56 to 120 px), and as wide as its image's shape allows between 0.75 and 1.5 times that.
export const TILE_GAP = 6;
export function thumbSize(width, size = TEXT_SIZE, chars = MEASURE) { return Math.max(56, Math.min(120, Math.floor(bubbleMax(width, size, chars) / 3) - 4)); }
// dims: per image { w, h } once decoded, else null. The tiles that fit in the widest bubble,
// in order, with "+N" for the rest: { size, tiles: [{ i, w, x }], more, width }, x from the
// strip's left edge. The "+N" chip takes a tile's place when some do not fit.
export function tileRow(dims, width, text = TEXT_SIZE, chars = MEASURE) {
  const size = thumbSize(width, text, chars);
  const room = bubbleMax(width, text, chars);
  const ws = dims.map((d) => (d && d.w > 0 && d.h > 0 ? Math.round(Math.max(size * 0.75, Math.min(size * 1.5, (size * d.w) / d.h))) : size));
  const chip = 44;
  const tiles = [];
  let x = 0;
  for (let i = 0; i < ws.length; i++) {
    const last = i === ws.length - 1;
    const need = x + ws[i] + (last ? 0 : TILE_GAP + chip);
    if (tiles.length && need > room) break;
    tiles.push({ i, w: ws[i], x });
    x += ws[i] + TILE_GAP;
  }
  const more = ws.length - tiles.length;
  return { size, tiles, more, width: x - TILE_GAP + (more ? TILE_GAP + chip : 0) };
}

// Height of a collapsed exchange with p prompt lines and r reply lines of `line` px, and
// `more` Show more lines (one under a cut message, one under a cut reply). The reply starts
// straight under the message, with no name over it.
// An agent's message has its sender's name over the bubble (META and a gap more).
export function rowHeight(p, r, more = 0, line = readType().line, agent = false) {
  return ROW.PAD_T + (agent ? ROW.META + ROW.GAP : 0) + 2 * ROW.BUBBLE_PY + line * p + ROW.GAP + ROW.META
    + ROW.GAP + ROW.LINE + ROW.GAP + line * r + ROW.GAP + ROW.ACTS + ROW.PAD_B + ROW.MORE * more;
}

// A command row's chip and its argument lines: the chip takes at most 45% of the line
// and the arguments wrap in the space to its right.
// hard: rowLines' hard breaks in the arguments, for the selectable HTML.
export function commandLayout(name, args, width, limit, agent = false, size = TEXT_SIZE, chars = MEASURE) {
  const rt = readType(size);
  const tw = rowTextWidth(width, agent, size, chars);
  const maxChip = Math.floor(tw * 0.45);
  const chipChars = Math.max(3, Math.floor((maxChip - 12) / ROW.CHIP_CHAR));
  const label = middle(name, chipChars);
  const chipW = Math.min(maxChip, Math.ceil([...label].length * ROW.CHIP_CHAR + 12));
  const per = Math.floor((tw - chipW - 6) / rt.prompt);
  const a = args ? rowLines(args, limit, per) : { lines: [], cut: false };
  return { label, chipW, lines: a.lines, cut: a.cut, rows: Math.max(1, a.lines.length), hard: a.hard };
}

// The lines a collapsed row shows: { p, r, prompt, reply, chip?, kinds?, q }. kinds, when
// the prompt quotes something, says how each prompt line is drawn: "q" a muted quote line
// with a bar, "qonly" a quote that is the whole prompt (foreground, with the bar), "c" the
// person's own words. q: the quote lines shown.
// wide: how much wider than the reading face the prompt's letters may be (BOLD_WIDE).
export function rowShape({ prompt, reply, cmd, width, promptLines, replyLines, agent = false, replyLimit = null, quotes = true, wide = 1, size = TEXT_SIZE, chars = MEASURE }) {
  const rt = readType(size);
  const tw = rowTextWidth(width, agent, size, chars) / wide;
  let pr;
  let chip = null;
  if (cmd) {
    chip = commandLayout(cmd.name, cmd.args, width, promptLines, agent, size, chars);
    pr = { lines: chip.lines, rows: chip.rows, cut: chip.cut, hard: chip.hard };
  } else {
    pr = quotes ? promptRows(prompt, promptLines, tw, agent, size) : null;
    if (!pr) {
      // A task notification that opens a session carries no text: the sender label names it.
      const l = rowLines(prompt || (agent ? "(no message text)" : "(empty prompt)"), promptLines, tw / (agent ? rt.agent : rt.prompt));
      pr = { lines: l.lines, rows: Math.max(1, l.lines.length), cut: l.cut, hard: l.hard };
    }
  }
  const rl = rowLines(reply, replyLimit ?? replyLines, readWidth(width, size, chars) / rt.reply);
  const r = Math.max(1, rl.lines.length);
  const pMore = Boolean(pr.cut);
  const rMore = Boolean(rl.cut) && (replyLimit ?? replyLines) > 1;
  // The bubble is as wide as its widest line (a command's chip and arguments side by side),
  // and wide enough for "Show more". A pasted row counts at the mono width (PASTE_MONO).
  const ch = (agent ? rt.agent : rt.prompt) * wide;
  const widest = chip ? chip.chipW + 6 + Math.max(0, ...pr.lines.map((l) => units(l))) * ch
    : Math.max(0, ...pr.lines.map((l, i) => {
      if (pr.kinds?.[i] === "p") return units(l) * MONO_EM * PASTE_MONO;
      return units(l) * ch + (pr.kinds && (pr.kinds[i] === "q" || pr.kinds[i] === "qonly") ? QUOTE_INSET : 0);
    }));
  const bubbleW = Math.min(bubbleMax(width, size, chars), Math.ceil(Math.max(pMore ? 96 : 40, widest + 4) + 2 * ROW.BUBBLE_PX));
  return {
    p: pr.rows, r, prompt: pr.lines, reply: rl.lines, chip, kinds: pr.kinds ?? null, q: pr.q ?? 0, pMore, rMore, bubbleW,
    // The lines that end inside a token broken hard (rowLines), for the selectable HTML.
    pHard: pr.hard ?? null, rHard: rl.hard ?? null,
    height: rowHeight(pr.rows, r, (pMore ? 1 : 0) + (rMore ? 1 : 0), rt.line, agent),
  };
}

// ---- prompt quotes ----------------------------------------------------------------------

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE_LINE = /^ {0,3}>/;
// A pasted block's wrapper (PASTE_OPEN, PASTE_CLOSE, pasteEnd, pasteSplit): core/words.js.
export function closesFence(line, fence) {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return Boolean(m) && m[1][0] === fence[0] && m[1].length >= fence.length;
}

// A prompt as runs in source order: [{ quote: true, lines }, { quote: false, lines },
// { paste: true, lines }, …]. A quote line is up to 3 spaces then ">" (the space after it
// is optional); nested "> >" is one level, and a bare ">" is a blank quote line. Lines
// inside a fenced code block are never quote lines, and a paste wrapper inside one stays
// text. A pasted block's body is verbatim: while inside one no quote, fence or second
// opener applies, so a shell transcript's ">" lines stay body lines; the wrapper lines
// themselves are dropped (a stray closing line too), and one left unclosed runs to the
// end of the text. There is no lazy continuation: a line without ">" ends the quote, so
// a comment written straight under a quote stays a comment. Blank lines at either end of
// a run are dropped (a paste's body keeps them), then runs left empty. Reads at most
// max * 8 characters.
export function promptParts(text, max = 1200) {
  const raw = String(text ?? "");
  const src = raw.length > max * 8 ? raw.slice(0, max * 8) : raw;
  const runs = [];
  let fence = null;
  let paste = false;
  let end = null; // the open paste's closing tag (pasteEnd)
  let carry = null; // the text after a closing tag, read next as a line of its own
  let fresh = false; // a paste just opened: its first line begins a new paste in runs
  const lines = src.split("\n");
  for (let li = 0; li < lines.length || carry != null;) {
    let quote = false;
    const at = carry != null ? -1 : li;
    let body = carry ?? lines[li++].replace(/\r$/, "");
    carry = null;
    if (paste) {
      if (end && at === end.j) {
        const { head, tail } = pasteSplit(body, end.at);
        paste = false;
        end = null;
        carry = tail;
        if (!head) continue;
        const last = runs[runs.length - 1];
        if (last?.paste && !fresh) last.lines.push(head);
        else runs.push({ quote: false, paste: true, lines: [head] });
        fresh = false;
        continue;
      }
    } else if (fence) {
      if (closesFence(body, fence)) fence = null;
    } else {
      const f = FENCE_OPEN.exec(body);
      if (f) fence = f[1];
      else if (PASTE_OPEN.test(body)) { paste = true; fresh = true; end = pasteEnd(lines, li); continue; }
      else if (PASTE_CLOSE.test(body)) continue;
      else if (QUOTE_LINE.test(body)) { quote = true; body = body.replace(/^(?: {0,3}> ?)+/, ""); }
    }
    const last = runs[runs.length - 1];
    if (last && last.quote === quote && Boolean(last.paste) === paste && !(paste && fresh)) last.lines.push(body);
    else runs.push(paste ? { quote, paste: true, lines: [body] } : { quote, lines: [body] });
    fresh = false;
  }
  const blank = (l) => l.trim() === "";
  for (const r of runs) {
    if (r.paste) continue;
    while (r.lines.length && blank(r.lines[0])) r.lines.shift();
    while (r.lines.length && blank(r.lines[r.lines.length - 1])) r.lines.pop();
  }
  return runs.filter((r) => r.lines.length);
}

// A line with "…" at its end, within `per` units.
function withEllipsis(line, per) {
  if (line.endsWith("…")) return line;
  const room = Math.max(1, Math.floor(per) - 1);
  return `${(units(line) > room ? headFit(line, room) : line).replace(/[\s.,;:]+$/, "")}…`;
}

// The bar and gap in front of a quote line.
export const QUOTE_INSET = 10;

// A collapsed row's prompt lines when it quotes something, or null when it does not. Each
// quote run takes one truncated line within the Prompt lines budget; the comment wraps as
// usual; when the budget would hide every comment line, the comment takes the last line,
// so with one line the row shows the comment only. A prompt that is only a quote is the
// whole message: it wraps within the budget.
export function quoteRows(prompt, budget, tw, agent = false, size = TEXT_SIZE) {
  if (!prompt || !/(^|\n) {0,3}>/.test(prompt)) return null;
  const parts = promptParts(prompt);
  if (!parts.some((r) => r.quote)) return null;
  const rt = readType(size);
  const max = Math.max(1, Math.floor(budget));
  const qper = (tw - QUOTE_INSET) / rt.agent;
  const per = tw / (agent ? rt.agent : rt.prompt);
  if (!parts.some((r) => !r.quote)) {
    const l = rowLines(parts.map((r) => r.lines.join("\n")).join("\n"), max, (tw - QUOTE_INSET) / (agent ? rt.agent : rt.prompt));
    return { lines: l.lines, rows: Math.max(1, l.lines.length), kinds: l.lines.map(() => "qonly"), q: l.lines.length, cut: l.cut };
  }
  const lines = [];
  const kinds = [];
  let left = max;
  let comment = false;
  let cut = false;
  let lastPer = per;
  for (const r of parts) {
    if (left <= 0) { cut = true; break; }
    if (r.quote) {
      // Keep the last line for the first comment while none has shown.
      if (!comment && left <= 1) continue;
      const l = rowLines(r.lines.join(" "), 1, qper);
      if (!l.lines.length) continue;
      lines.push(l.lines[0]);
      kinds.push("q");
      left--;
      lastPer = qper;
    } else {
      const l = rowLines(r.lines.join("\n"), left, per);
      lines.push(...l.lines);
      kinds.push(...l.lines.map(() => "c"));
      left -= l.lines.length;
      comment = true;
      lastPer = per;
      if (l.cut) { cut = true; break; }
    }
  }
  if (cut && lines.length) lines[lines.length - 1] = withEllipsis(lines[lines.length - 1], lastPer);
  return { lines, rows: Math.max(1, lines.length), kinds, q: kinds.filter((k) => k === "q").length, cut };
}

// The mono face a pasted block draws in, and its quiet label row (PASTE_LABEL): the label
// marks where the paste starts once the wrapper tag is gone.
export const PASTE_MONO = 12.5;
export function pasteLabel(n) { return `Pasted · ${n} ${n === 1 ? "line" : "lines"}`; }

// A collapsed row's prompt rows, walking the prompt's runs (promptParts) in source order
// under the Prompt lines budget: each text source line word-wraps on its own (rowLines,
// so the spaces inside one line still collapse) and a run of blank lines is one blank row;
// a quote run keeps quoteRows' rules (one truncated line, the last line held for the first
// comment, a quote-only prompt filled as "qonly"); a pasted block is one label row "pl"
// then one mono row "p" per body source line, each clipped, never wrapped, so a wide table
// keeps its first columns instead of losing its alignment to a wrap. kinds is null for a
// prompt with neither a quote nor a paste. Returns null for an empty prompt, so rowShape
// can say "(empty prompt)". Every row is one reading line high, so `rows` is what rowHeight
// counts. Subsumes quoteRows' budget walk (which stays exported for it).
export function promptRows(prompt, budget, tw, agent = false, size = TEXT_SIZE) {
  const parts = promptParts(prompt, Math.max(1200, budget));
  if (!parts.length) return null;
  const quotes = parts.some((r) => r.quote);
  const pastes = parts.some((r) => r.paste);
  const rt = readType(size);
  const max = Math.max(1, Math.floor(budget));
  const per = tw / (agent ? rt.agent : rt.prompt);
  const qper = (tw - QUOTE_INSET) / rt.agent;
  const pastePer = Math.max(8, Math.floor(tw / (MONO_EM * PASTE_MONO)));
  const kinds = quotes || pastes ? [] : null;
  const lines = [];
  const hard = [];
  let left = max;
  let comment = false;
  let cut = false;
  let lastPer = per;
  // A prompt that is only a quote fills the budget with it, as quoteRows does (its own walk).
  if (quotes && !parts.some((r) => !r.quote)) return quoteRows(prompt, budget, tw, agent, size);
  for (const r of parts) {
    if (left <= 0) { cut = true; break; }
    if (r.paste) {
      lines.push(pasteLabel(r.lines.length));
      kinds.push("pl");
      left--;
      lastPer = per;
      for (const b of r.lines) {
        if (left <= 0) { cut = true; break; }
        lines.push(units(b) > pastePer ? withEllipsis(b, pastePer) : b.replace(/\s+$/, ""));
        kinds.push("p");
        left--;
        lastPer = pastePer;
      }
      if (cut) break;
    } else if (r.quote) {
      // Keep the last line for the first comment while none has shown.
      if (!comment && left <= 1) continue;
      const l = rowLines(r.lines.join(" "), 1, qper);
      if (!l.lines.length) continue;
      lines.push(l.lines[0]);
      kinds.push("q");
      left--;
      lastPer = qper;
    } else {
      let blankRun = false;
      for (const src of r.lines) {
        if (!src.trim()) {
          if (blankRun) continue;
          blankRun = true;
          if (left <= 0) { cut = true; break; }
          lines.push("");
          if (kinds) kinds.push("c");
          left--;
          lastPer = per;
          continue;
        }
        blankRun = false;
        if (left <= 0) { cut = true; break; }
        const at = lines.length;
        const l = rowLines(src, left, per);
        lines.push(...l.lines);
        if (kinds) kinds.push(...l.lines.map(() => "c"));
        else for (const h of l.hard ?? []) hard.push(at + h);
        left -= l.lines.length;
        comment = true;
        lastPer = per;
        if (l.cut) { cut = true; break; }
      }
      if (cut) break;
    }
  }
  if (cut && lines.length) lines[lines.length - 1] = withEllipsis(lines[lines.length - 1], lastPer);
  const base = { lines, rows: Math.max(1, lines.length), kinds, q: kinds ? kinds.filter((k) => k === "q").length : 0, cut };
  return hard.length ? { ...base, hard } : base;
}

// The open card's YOU block text, clipped: each quote run at most `quoteLines` lines and
// the comment at most `commentLines` wrapped lines in all, at most maxChars characters,
// written back as source (quote runs as "> " lines). more: the wrapped lines left out.
export function clipYou(text, { quoteLines = 2, commentLines = 3, per = 40, maxChars = 600 } = {}) {
  const parts = promptParts(text, 4000);
  const p = Math.max(8, per);
  let total = 0;
  let shown = 0;
  let commentLeft = commentLines;
  let chars = maxChars;
  const out = [];
  for (const r of parts) {
    const need = r.lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / p)), 0);
    total += need;
    if (chars <= 0) continue;
    if (r.quote) {
      const c = clipPrompt(r.lines.join("\n"), quoteLines, p, chars);
      const kept = c.text.split("\n");
      if (c.more && !kept[kept.length - 1].endsWith("…")) kept[kept.length - 1] += " …";
      const s = kept.map((l) => (l ? `> ${l}` : ">")).join("\n");
      out.push(s);
      chars -= s.length;
      shown += Math.min(wrappedLines(c.text, p), need);
    } else {
      if (commentLeft <= 0) continue;
      const c = clipPrompt(r.lines.join("\n"), commentLeft, p, chars);
      out.push(c.text);
      chars -= c.text.length;
      const used = wrappedLines(c.text, p);
      shown += Math.min(used, need);
      commentLeft -= used;
    }
  }
  let src = out.join("\n\n");
  // A fence the clip left open is closed, so the text after it is not code.
  let fence = null;
  for (const l of src.split("\n")) {
    if (fence) { if (closesFence(l, fence)) fence = null; } else { const f = FENCE_OPEN.exec(l); if (f) fence = f[1]; }
  }
  if (fence) src += `\n${fence}`;
  return { text: src, more: Math.max(0, total - shown) };
}

// Every ASCII punctuation character Markdown could read as syntax, backslash-escaped, so
// the text shows as typed.
export function escapeMd(s) { return String(s ?? "").replace(/[!-/:-@[-`{-~]/g, "\\$&"); }

const URL_TOKEN = /^https?:\/\/[^\s<>"'`]+/;
const SAFE_URL = /^https?:\/\/[^\s/?#@<>"'`\\]+(\/[^\s<>"'`\\]*)?$/;
// A bare URL's end: trailing punctuation that closes the sentence is not part of it.
function urlEnd(s) {
  let u = s;
  for (;;) {
    const before = u;
    u = u.replace(/[.,;:!?]+$/, "");
    if (u.endsWith(")") && (u.match(/\(/g) ?? []).length < (u.match(/\)/g) ?? []).length) u = u.slice(0, -1);
    if (u === before) return u;
  }
}

// One line of text as tokens: inline code spans, Markdown links and images, angle
// autolinks and other angle tags, bare URLs, Claude Code's pasted-image labels
// ([Image #3]), and the plain text between them. Only plain text is matched against link
// rules, so a rule for #N never turns an image label into a link.
export function inlineTokens(line, { markdown = true } = {}) {
  const out = [];
  let plain = "";
  const flush = () => { if (plain) out.push({ kind: "text", t: plain }); plain = ""; };
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "`") {
      let n = 0;
      while (line[i + n] === "`") n++;
      const fence = "`".repeat(n);
      let j = line.indexOf(fence, i + n);
      while (j >= 0 && line[j + n] === "`") { let k = j; while (line[k] === "`") k++; j = line.indexOf(fence, k); }
      if (j >= 0) { flush(); out.push({ kind: "code", t: line.slice(i, j + n) }); i = j + n; continue; }
      plain += fence; i += n; continue;
    }
    if (ch === "[") {
      const m = /^\[Image #\d{1,6}\]/.exec(line.slice(i));
      if (m) { flush(); out.push({ kind: "label", t: m[0] }); i += m[0].length; continue; }
    }
    if (markdown && (ch === "[" || (ch === "!" && line[i + 1] === "["))) {
      const m = /^!?\[[^\]\n]*\](\([^)\n]*\)|\[[^\]\n]*\])/.exec(line.slice(i));
      if (m) { flush(); out.push({ kind: "link", t: m[0] }); i += m[0].length; continue; }
    }
    if (ch === "<") {
      const m = /^<[^<>\n]*>/.exec(line.slice(i));
      if (m) { flush(); out.push({ kind: "angle", t: m[0] }); i += m[0].length; continue; }
    }
    if ((ch === "h" || ch === "H") && (i === 0 || !/[\w/]/.test(line[i - 1]))) {
      const m = URL_TOKEN.exec(line.slice(i));
      if (m) { const u = urlEnd(m[0]); flush(); out.push({ kind: "url", t: u }); i += u.length; continue; }
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

// The URL a rule makes for one match, or null when it does not pass the checks: captures
// are URL-encoded, {repo} and {owner} come from the terminal's git remote, and the result
// must be an http(s) URL on the template's own host, under 2,000 characters.
// A rule that uses {repo} or {owner} needs the session's repository; one whose address is
// on github.com needs that repository on GitHub too, so a GitLab or Bitbucket origin never
// gets a github.com link. ctx.host: the origin's host (null when not known).
export const GITHUB_HOSTS = ["github.com", "www.github.com", "ssh.github.com"];
export function repoFits(rule, ctx = {}) {
  if (!rule.repo) return true;
  if (!ctx.repo) return false;
  return !(GITHUB_HOSTS.includes(rule.host) && ctx.host && !GITHUB_HOSTS.includes(String(ctx.host).toLowerCase()));
}

export function fillUrl(rule, m, ctx = {}) {
  if (!repoFits(rule, ctx)) return null;
  let bad = false;
  const url = rule.url.replace(/\$(\d)|\{(repo|owner)\}/g, (_all, d, k) => {
    if (d != null) return encodeURIComponent(m[Number(d)] ?? "");
    const v = k === "repo" ? ctx.repo : ctx.owner;
    if (typeof v !== "string" || !/^[A-Za-z0-9._/-]+$/.test(v) || v.split("/").some((x) => x === "" || x === "." || x === "..")) { bad = true; return ""; }
    return v;
  }).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"));
  if (bad || url.length >= 2000 || /[\u0000-\u001f\u007f]/.test(url) || !SAFE_URL.test(url)) return null;
  const host = /^https?:\/\/([^/?#]+)/.exec(url)?.[1];
  return host && host.toLowerCase() === rule.host ? url : null;
}

// Plain text cut into pieces at link-rule matches: [{ t }, { t, url }, …]. The first rule
// that matches at the earliest position wins; a match over 80 characters, or one whose URL
// fails the checks, stays plain. budget (shared across calls for one text): characters
// scanned and matches left. Rules that use {repo} or {owner} are skipped without a repo.
// A rule that still runs slow on a reply's text (the checks in settings.js are a guard, not
// a proof) is marked slow after one search over SLOW_SEARCH ms, or SLOW_TEXT ms in one text,
// and skipped from then on, until the file changes the rule (it is compiled again). The page
// shows the reason. One search already running cannot be stopped.
export const SLOW_SEARCH = 8;
const SLOW_TEXT = 20;
export const SLOW_REPLY = "too slow on a reply; skipped until the rule changes";
const clock = () => globalThis.performance?.now?.() ?? Date.now();
export function linkPieces(text, rules, ctx = {}, budget = { chars: 20000, matches: 25 }) {
  const s = String(text ?? "");
  const usable = (rules ?? []).filter((r) => r.re && !r.slow && repoFits(r, ctx));
  const scan = Math.max(0, Math.min(s.length, budget.chars));
  budget.chars -= s.length;
  if (!usable.length || !scan || budget.matches <= 0) return [{ t: s }];
  const out = [];
  let at = 0;
  let pos = 0;
  const next = usable.map(() => undefined);
  const spent = usable.map(() => 0);
  const find = (i) => {
    const r = usable[i];
    if (r.slow) return null;
    let p = pos;
    for (;;) {
      r.re.lastIndex = p;
      const t0 = clock();
      const m = r.re.exec(s);
      const dt = clock() - t0;
      spent[i] += dt;
      if (dt > SLOW_SEARCH || spent[i] > SLOW_TEXT) { r.slow = SLOW_REPLY; return null; }
      if (!m || m.index >= scan) return null;
      if (m[0].length) return m;
      p = m.index + 1; // a zero-width match moves on by one
      if (p >= scan) return null;
    }
  };
  while (pos < scan && budget.matches > 0) {
    let best = -1;
    for (let i = 0; i < usable.length; i++) {
      if (next[i] === undefined || (next[i] && next[i].index < pos)) next[i] = find(i);
      if (next[i] && (best < 0 || next[i].index < next[best].index)) best = i;
    }
    if (best < 0) break;
    const m = next[best];
    const end = m.index + m[0].length;
    const url = m[0].length <= 80 ? fillUrl(usable[best], m, ctx) : null;
    if (url) {
      if (m.index > at) out.push({ t: s.slice(at, m.index) });
      out.push({ t: m[0], url });
      at = end;
      budget.matches--;
    }
    pos = end;
  }
  if (at < s.length) out.push({ t: s.slice(at) });
  return out;
}

// Columns of leading whitespace (a tab to the next multiple of 4), and a line with up to
// n columns of it removed.
export function indentOf(s) {
  let n = 0;
  for (const ch of s) { if (ch === " ") n++; else if (ch === "\t") n += 4 - (n % 4); else break; }
  return n;
}
export function dropIndent(s, n) {
  let col = 0;
  let i = 0;
  while (i < s.length && col < n && (s[i] === " " || s[i] === "\t")) { col += s[i] === "\t" ? 4 - (col % 4) : 1; i++; }
  return s.slice(i);
}
const QUOTE_MARKS = /^(?: {0,3}>[ \t]?)*/;
export const LIST_ITEM = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/;
export const RULE_LINE = /^([-*_])([ \t]*\1){2,}[ \t]*$/;

// Link-rule matches in a reply's Markdown made into [text](url), only in plain text: never
// inside fenced code (also in a blockquote or a list item), indented code, inline code
// (also a span that runs over a line break), an existing link or image, an angle tag or
// autolink, or a bare URL. Blocks are found the CommonMark way, in short: blockquote
// markers are stripped first; a list item's content column sets where its own fences and
// indented code start, so a nested item four spaces in is text, not code; indented code
// cannot interrupt a paragraph. Inline tokens are read per paragraph, so a code span keeps
// across lines. Reads at most maxChars characters for matches and makes at most maxMatches
// links. Returns { md, links }.
export function linkify(md, rules, ctx = {}, { maxChars = 20000, maxMatches = 25 } = {}) {
  const src = String(md ?? "");
  if (!rules?.length || !src) return { md: src, links: 0 };
  const budget = { chars: maxChars, matches: maxMatches };
  let links = 0;
  const lines = src.split("\n");
  let changedAny = false;
  let fence = null; // { mark, depth, indent }
  let list = 0; // the innermost list item's content column, 0 outside a list
  let depthPrev = 0;
  let prevBlank = true;
  let prevCode = false;
  let para = [];
  let paraChars = 0;
  const flush = () => {
    if (!para.length) return;
    const joined = para.map((i) => lines[i]).join("\n");
    let made = 0;
    const parts = inlineTokens(joined).map((tok) => {
      if (tok.kind !== "text") { budget.chars -= tok.t.replace(/\n/g, "").length; return tok.t; }
      return tok.t.split("\n").map((seg) => linkPieces(seg, rules, ctx, budget).map((p) => {
        if (!p.url) return p.t;
        made++;
        return `[${escapeMd(p.t)}](${p.url})`;
      }).join("")).join("\n");
    });
    budget.chars -= para.length;
    const back = made ? parts.join("").split("\n") : null;
    if (back && back.length === para.length) { para.forEach((i, k) => { lines[i] = back[k]; }); changedAny = true; links += made; }
    para = [];
    paraChars = 0;
  };
  for (let li = 0; li < lines.length; li++) {
    if (budget.chars - paraChars <= 0 || budget.matches <= 0) break;
    const line = lines[li];
    const marks = QUOTE_MARKS.exec(line)[0];
    const depth = (marks.match(/>/g) ?? []).length;
    const rest = line.slice(marks.length);
    const skip = () => { budget.chars -= line.length + 1; };
    if (fence) {
      if (depth >= fence.depth) {
        if (closesFence(dropIndent(rest, fence.indent), fence.mark)) fence = null;
        skip();
        continue;
      }
      fence = null; // the blockquote that held it ended
    }
    if (depth !== depthPrev) { flush(); list = 0; prevBlank = true; prevCode = false; depthPrev = depth; }
    if (rest.trim() === "") { flush(); prevBlank = true; skip(); continue; }
    const ind = indentOf(rest);
    const flat = rest.trimStart();
    if (list && ind < list && prevBlank && !LIST_ITEM.test(flat)) list = 0; // the list ended
    const base = list && ind >= list ? list : 0;
    const rel = ind - base;
    if (rel >= 4 && (prevBlank || prevCode)) { flush(); prevCode = true; prevBlank = false; skip(); continue; }
    const item = rel <= 3 && !RULE_LINE.test(flat) ? LIST_ITEM.exec(flat) : null;
    let inner = dropIndent(rest, base);
    let fenceAt = base;
    if (item) {
      flush();
      const gap = item[2].length === 0 || indentOf(item[2]) > 4 ? 1 : indentOf(item[2]);
      list = ind + item[1].length + gap;
      inner = flat.slice(item[0].length);
      fenceAt = list;
    }
    prevBlank = false;
    prevCode = false;
    const f = FENCE_OPEN.exec(inner);
    if (f) { flush(); fence = { mark: f[1], depth, indent: fenceAt }; skip(); continue; }
    const heading = /^ {0,3}#{1,6}([ \t]|$)/.test(inner);
    if (heading) flush();
    para.push(li);
    paraChars += line.length + 1;
    if (heading) flush();
  }
  flush();
  return { md: changedAny ? lines.join("\n") : src, links };
}

// ---- breaks in a long hyphenated token (issue 112) ----
// Herdr wraps an open message's bubble itself, at a space and before a "/" (so a long path
// breaks between its parts), but never after a "-", so a hyphenated name longer than the
// line broke inside a word ("…rounding-a" then "nd-receipt…"). In the drawn text only,
// HYPHEN_BREAK goes after each "-" of such a token: Herdr (0.1.15 and 0.1.16) may end a line
// before it, and it draws nothing. It is the zero-width non-joiner (U+200C): Herdr breaks at
// none of U+200B (zero-width space), U+2060, U+FEFF, U+2063 or a soft hyphen, and U+2010
// breaks before the hyphen, so it starts the next line. It goes only into text drawn as plain
// lines (a coloured bubble, or any bubble a search marks), which cannot be selected, so it
// never reaches the clipboard; a plain bubble's Markdown keeps Herdr's mid-word break. Copy,
// quote, Select view, search and the size estimates read the message itself, which never
// holds it; quoteText drops it.
export const HYPHEN_BREAK = "\u200c";

// Where HYPHEN_BREAK goes in one line: the index after each "-" of a token (a run without
// white space) longer than `per` characters, except a "-" that ends the token or comes
// before another "-". A Set, or null when there is none.
export function hyphenSpots(line, per) {
  const s = String(line ?? "");
  if (!(per > 0) || s.length <= per || !s.includes("-")) return null;
  let out = null;
  const re = /\S+/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const w = m[0];
    if (w.length <= per) continue;
    for (let i = w.indexOf("-"); i >= 0 && i < w.length - 1; i = w.indexOf("-", i + 1)) {
      if (w[i + 1] !== "-") (out ??= new Set()).add(m.index + i + 1);
    }
  }
  return out;
}

// A piece of a line that starts at index `from`, with HYPHEN_BREAK at each spot after one of
// its characters (a spot at its very start belongs to the piece before, which ends in "-").
export function putBreaks(s, from, spots) {
  if (!spots || !s) return s;
  let out = "";
  let at = 0;
  for (let i = 1; i <= s.length; i++) {
    if (spots.has(from + i)) { out += s.slice(at, i) + HYPHEN_BREAK; at = i; }
  }
  return out ? out + s.slice(at) : s;
}

// Text as drawn in a bubble `per` characters wide: HYPHEN_BREAK in its long hyphenated tokens.
export function hyphenBreaks(text, per) {
  const s = String(text ?? "");
  if (!(per > 0) || !s.includes("-")) return s;
  return s.split("\n").map((l) => putBreaks(l, 0, hyphenSpots(l, per))).join("\n");
}

// A line split around the search's matches, as spans() does on the message itself (so a
// match across a "-" is still found and marks the same characters), each piece then as
// drawn, with HYPHEN_BREAK in long hyphenated tokens.
export function breakSpans(line, q, per) {
  const spots = hyphenSpots(line, per);
  let at = 0;
  return spans(line, q).map((p) => {
    const t = putBreaks(p.t, at, spots);
    at += p.t.length;
    return { t, hit: p.hit };
  });
}

// A prompt as Markdown for TextView that changes nothing the person typed except: quote
// runs become blockquotes, followed by a blank line so the comment is never pulled into
// the quote; fenced code stays fenced code and inline code stays inline code; every other
// ASCII punctuation character (and so "<") is escaped, so "#", "*", "-" and "1." show as
// typed and no HTML is read; leading spaces become no-break spaces, so indentation is not
// a code block; each line break is a hard break; bare http(s) URLs become autolinks; link
// rule matches become [text](url). It never gets HYPHEN_BREAK: a plain bubble's Markdown can
// be selected, and Herdr copies it as drawn. Reads at most max * 8 characters (32,000 by
// default); when the prompt is longer, a last line says how many characters are not shown.
// The links the rules make in a prompt, each once, for a coloured bubble, where the prompt is
// plain text in the bubble's ink (TextView draws only in the theme's text colour) and the links
// go on a line of their own under it (issue 116). Code spans and fenced code get none, as in
// promptMd. At most `max`, within promptMd's budgets.
// Rows of the link line under a coloured bubble (issue 116), at `inner` px: whole links at 8 px
// a character (capitals and digits run 7.3 to 8 at 12 px), " \u00b7 " (12 px) before each after the
// first, a link that starts a row carrying the dot that may wrap with it (7 px), and a link
// wider than the line on rows of its own. Errs tall: a short estimate draws the line over the
// time strip until the probe measures; a tall one leaves a gap for those frames.
export function linkLineRows(texts, inner) {
  const w = Math.max(1, inner);
  let rows = 1;
  let x = 0;
  texts.forEach((t, i) => {
    const lw = t.length * 8;
    if (i && x + 12 + lw <= w) { x += 12 + lw; return; }
    if (!i && lw <= w) { x = lw; return; }
    if (i) rows++;
    const start = (i ? 7 : 0) + lw;
    rows += Math.ceil(start / w) - 1;
    x = start % w || w;
  });
  return rows;
}

export function promptLinks(text, rules, ctx = {}, max = 8) {
  const out = [];
  if (!rules?.length || !text) return out;
  const budget = { chars: 20000, matches: 25 };
  const seen = new Set();
  let fence = false;
  for (const line of String(text).split("\n")) {
    if (out.length >= max || budget.chars <= 0) break;
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    for (const tok of inlineTokens(line, { markdown: false })) {
      if (tok.kind !== "text") { budget.chars -= tok.t.length; continue; }
      for (const p of linkPieces(tok.t, rules, ctx, budget)) {
        if (!p.url || seen.has(p.url)) continue;
        seen.add(p.url);
        out.push({ t: p.t, url: p.url });
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}

// Returns { md, quotes, code, links, cut }: cut is the characters left out.
export function promptMd(text, { links: rules = [], repo = null, owner = null, host = null, max = 4000 } = {}) {
  const ctx = { repo, owner, host };
  const budget = { chars: 20000, matches: 25 };
  let nLinks = 0;
  const lineMd = (line) => {
    const lead = /^[ \t]*/.exec(line)[0];
    const head = lead.replace(/\t/g, "    ").replace(/ /g, "\u00a0");
    return head + inlineTokens(line.slice(lead.length).replace(/\t/g, "    "), { markdown: false }).map((tok) => {
      if (tok.kind === "code") return tok.t;
      if (tok.kind === "url") return SAFE_URL.test(tok.t) && tok.t.length < 2000 ? `<${tok.t}>` : escapeMd(tok.t);
      if (tok.kind !== "text") return escapeMd(tok.t);
      return linkPieces(tok.t, rules, ctx, budget).map((p) => {
        if (!p.url) return escapeMd(p.t);
        nLinks++;
        return `[${escapeMd(p.t)}](${p.url})`;
      }).join("");
    }).join("");
  };
  // Lines of one paragraph joined by hard breaks.
  const para = (lines, prefix = "") => lines.map((l, i) => prefix + lineMd(l) + (i < lines.length - 1 ? "\\" : "")).join("\n");
  const blocks = [];
  let quotes = 0;
  let code = 0;
  const all = String(text ?? "");
  const cut = Math.max(0, all.length - max * 8);
  for (const r of promptParts(all, max)) {
    if (r.quote) {
      quotes++;
      const groups = [[]];
      for (const l of r.lines) { if (l.trim() === "") groups.push([]); else groups[groups.length - 1].push(l); }
      blocks.push(groups.filter((g) => g.length).map((g) => para(g, "> ")).join("\n>\n"));
      continue;
    }
    if (r.paste) {
      // The wrapper is gone; the body is one fenced block (no language), so it draws in the
      // mono face and counts in `code`, the card's per-code-block estimate applying to it.
      // The fence is longer than any backtick run in the body, so a paste that itself holds
      // a fence never opens one inside the block.
      code++;
      let fence = "```";
      for (const l of r.lines) {
        const m = /^ {0,3}(`{3,})/.exec(l);
        if (m && m[1].length >= fence.length) fence = "`".repeat(m[1].length + 1);
      }
      blocks.push(`${fence}\n${r.lines.join("\n")}\n${fence}`);
      continue;
    }
    let buf = [];
    const flushPara = () => { if (buf.length) blocks.push(para(buf)); buf = []; };
    let fence = null;
    let fenceLines = [];
    for (const l of r.lines) {
      if (fence) {
        fenceLines.push(l);
        if (closesFence(l, fence)) { blocks.push(fenceLines.join("\n")); fence = null; fenceLines = []; }
        continue;
      }
      const f = FENCE_OPEN.exec(l);
      if (f) { flushPara(); fence = f[1]; fenceLines = [l]; code++; continue; }
      if (l.trim() === "") { flushPara(); continue; }
      buf.push(l);
    }
    flushPara();
    if (fence) blocks.push(`${fenceLines.join("\n")}\n${fence}`);
  }
  if (cut) blocks.push(`*… ${cut.toLocaleString()} more characters not shown*`);
  return { md: blocks.join("\n\n"), quotes, code, links: nLinks, cut };
}

// ---- quoting a reply into the terminal ------------------------------------------------------

// The text pasted into the terminal for a quote, or null when nothing is left: control
// characters, CR, DEL, the C1 controls and the bidi and zero-width overrides removed (a
// tab becomes four spaces; CRLF becomes LF), then any "[200~" or "[201~" left over; blank
// lines trimmed at both ends; "> " before every line ("> " alone for a blank one); capped
// at maxLines lines with a "> …" line, or at maxChars characters, where the line that
// does not fit is cut at a word and ends in "…" (so a long first line is quoted in part,
// never dropped); and one blank line at the end, so the person types below the quote and
// not into it. Returns { text, lines, capped, cut }: cut is "lines", "chars" or null.
export function quoteText(source, { maxLines = 40, maxChars = 2000 } = {}) {
  let s = String(source ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/\[20[01]~/g, ""); }
  const lines = s.split("\n").map((l) => l.replace(/\s+$/, ""));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return null;
  const out = [];
  let chars = 0;
  let cut = null;
  for (const l of lines) {
    const q = l.trim() ? `> ${l}` : ">";
    if (out.length >= maxLines) { cut = "lines"; break; }
    if (chars + q.length + 1 > maxChars) {
      cut = "chars";
      // The part of this line that fits, with "…": cut at a space when one is near the end.
      const room = maxChars - chars - 2;
      if (l.trim() && room >= 12) {
        let head = q.slice(0, room);
        if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1);
        const sp = head.lastIndexOf(" ");
        if (sp > Math.max(2, room - 40)) head = head.slice(0, sp);
        out.push(`${head.replace(/[\s.,;:]+$/, "")}…`);
      }
      break;
    }
    out.push(q);
    chars += q.length + 1;
  }
  if (cut && !(cut === "chars" && out.length && out[out.length - 1].endsWith("…"))) {
    while (out.length && (out.length >= maxLines || chars + 4 > maxChars)) chars -= out.pop().length + 1;
    out.push("> …");
  }
  return { text: `${out.join("\n")}\n\n`, lines: out.length, capped: Boolean(cut), cut };
}

// Whether clipboard text came from this reply. It may be Markdown source (Select view) or
// what Herdr copies from the formatted reply: plain text, without markers, fences or link
// targets, with one line per block, and with a code block between two blocks left out. So
// each copied line is compared by its letters and digits alone, and must be found in the
// reply after the line before it.
const LIST_MARK = /^\s*(?:\d+[.)]|[-*+\u2022\u25e6\u25aa])\s+/gm;
const lettersOf = (x) => (x.match(/[\p{L}\p{N}]+/gu) ?? []).join("").toLowerCase();
function visibleMd(md) {
  return md
    .replace(/^\s*(?:```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/^\s*\[[^\]]+\]:\s+\S+.*$/gm, "")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, " ")
    .replace(LIST_MARK, "");
}
// One line of plain text as HTML for a TextView: escaped, with tabs as spaces and every space
// after the first in a run, or at the start, kept as a no-break space, since HTML collapses
// them.
export function htmlLine(line) {
  return String(line ?? "").replace(/\t/g, "    ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/^ | (?= )/g, "&nbsp;");
}

// Lines of plain text as HTML for stacked TextViews, each at most max UTF-8 bytes (MD_MAX, as
// mdChunks), whole lines only: [{ html, n }] with n lines in each. The lines are one text's
// wrap (rowLines), so they are joined by the space the wrap took out, or by nothing after a
// line in `hard` (a token broken across lines), never by "<br>": Herdr 0.1.15 draws no break
// there and wraps the text itself, which ran "for" and "an" together as "foran".
export function htmlChunks(lines, max = MD_MAX, hard = null) {
  const out = [];
  let cur = "";
  let n = 0;
  let bytes = 0;
  let i = 0;
  for (const l of lines ?? []) {
    const h = htmlLine(l);
    const b = utf8Len(h) + 1;
    if (n && bytes + b > max) { out.push({ html: cur, n }); cur = ""; n = 0; bytes = 0; }
    cur += (n && !hard?.includes(i - 1) ? " " : "") + h;
    n++;
    bytes += b;
    i++;
  }
  if (n) out.push({ html: cur, n });
  return out;
}

export function inReply(clip, reply) {
  const norm = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
  const c = norm(clip);
  if (!c) return false;
  if (norm(reply).includes(c)) return true;
  const hay = lettersOf(visibleMd(String(reply ?? "")));
  let from = 0;
  let any = false;
  for (const line of String(clip).replace(LIST_MARK, "").split("\n")) {
    const want = lettersOf(line);
    if (!want) continue;
    const at = hay.indexOf(want, from);
    if (at < 0) return false;
    from = at + want.length;
    any = true;
  }
  return any;
}

// Whether a version like "0.1.13" is at least min.
export function atLeast(version, min) {
  const parts = (x) => String(x ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const a = parts(version);
  const b = parts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

// The terminal's foreground program, from `hc get --json` and its pane: which agent it is
// (harnessOf) or a shell by name. The same test resolve() uses.
const SHELL_NAMES = new Set(["zsh", "bash", "fish", "sh", "dash", "nu", "pwsh", "login", "tcsh", "ksh"]);
export function foreground(info, pane) {
  const fg = info?.foreground ?? {};
  const base = (p) => (p ?? "").split("/").pop().replace(/^-/, "");
  const cmd = base((fg.argv ?? [])[0] ?? fg.name);
  const version = /^\d+\.\d+\.\d+/.test(fg.name ?? "") ? fg.name : null;
  const harness = harnessOf(fg, pane);
  const claude = harness === "claude";
  return { claude, harness, version, shell: !harness && (SHELL_NAMES.has(cmd) || SHELL_NAMES.has(base(fg.name))), name: cmd || fg.name || null, pid: fg.pid ?? null };
}

// What runs in a terminal at a quote press. On this computer the pane's report of the agent
// counts as well (pane.app). For a terminal on another machine only hc get's answer counts,
// because the pane's report can be stale when that machine is slow: its foreground, or, when
// a command the agent runs holds the terminal (hc get then names that command), the
// answer's own status. That machine clears the status once the shell the agent ran from is
// back in front, so an agent that exited does not count. Only a working agent counts this
// way: an idle or blocked one may have opened an editor that would take the text, and a
// shell in front is a shell whatever the status says. The exception is a script under node,
// bun or deno: a launcher that stays in front of the agent it started is named for as long as
// the agent runs, so there the agent counts in every state (canQuote still refuses a blocked one).
export function quoteForeground(info, pane, remote) {
  if (!remote) return foreground(info, pane);
  const own = foreground(info, null);
  const st = info?.status;
  if (own.harness || own.shell || !st?.app || !st.state) return own;
  if (st.state !== "working" && !runsScript(info.foreground)) return own;
  const lent = foreground(info, { app: st.app });
  return lent.harness ? { ...lent, viaStatus: true } : own;
}

// How long a quote press waits for hc get, ms: past QUOTE_WAIT the quote is copied, and for a
// terminal on another machine it is still pasted by QUOTE_LONG, if the reader has not moved on.
export const QUOTE_WAIT = 2500;
export const QUOTE_LONG = 10000;

// Whether a quote may be pasted now, from what was true at the press: { ok: true, busy }
// or { ok: false, why }. The terminal must exist (on this computer or another machine: the
// pane, the focus check and Herdr's paste are the same for both), a pane must show it in
// this tab, an agent must be in the foreground (for a terminal on another machine hc get
// must have said so, answered: the pane's last report alone is not enough), the session
// must not have ended, and the agent must not be waiting on a prompt of its own (blocked).
// Working is allowed: the agent queues what is sent while it works.
export function canQuote(s) {
  if (s.panelOpen) return { ok: false, why: "panel" };
  if (!s.exists || s.ended === "closed") return { ok: false, why: "closed" };
  if (s.ended === "exited") return { ok: false, why: "exited" };
  if (!s.pane) return { ok: false, why: "nopane" };
  if (s.moved) return { ok: false, why: "moved" };
  if (s.answered === false) return { ok: false, why: "noanswer" };
  if (!s.fg?.claude && !s.fg?.harness) return { ok: false, why: s.fg?.shell ? "shell" : "other" };
  if (s.status === "blocked") return { ok: false, why: "blocked" };
  return { ok: true, busy: s.status === "working" };
}

// ---- the git remote ----------------------------------------------------------------------

// owner/name from a git remote URL (https, scp-style git@host:owner/name, or ssh://), with
// or without .git, or null.
export function parseRemote(url) {
  const u = String(url ?? "").trim();
  const m = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(u)
    ?? /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u);
  if (!m) return null;
  const path = m[2];
  const segs = path.split("/");
  if (segs.length < 2 || segs.some((x) => !/^[A-Za-z0-9._-]+$/.test(x) || x === "." || x === "..")) return null;
  return { host: m[1].toLowerCase(), owner: segs[0], repo: segs.join("/") };
}

// ---- agent turns ------------------------------------------------------------------------

// What a turn nobody typed is called (noticeTurn, kindWords): core/words.js.
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Where a turn's message came from: "you" (the person's own prompt), "rule" (typed in the
// terminal and marked as an agent message by a sender rule, core/turns.js ruleSender) or
// "sent" (another agent really sent it: hc, a peer session, a schedule, the SDK). Both
// agent kinds draw alike for now; every place that draws a sender reads this to tell them
// apart.
export function senderOrigin(sender) {
  if (!sender || sender.kind === "you") return "you";
  return sender.rule != null ? "rule" : "sent";
}

// The sender label on an agent row: "t7 review" below 300 px, "t7 review · hc report" from
// 300 px, "Agent message" with no name; a message a sender rule matched, "build-bot ·
// matched by rule". senderParts gives the name and the words apart, so a label too long for
// its room cuts the name in the middle and never the words.
export function senderParts(sender, width) {
  if (!sender || sender.kind === "you") return { name: "User", words: null };
  const words = kindWords(sender);
  if (!sender.name) return { name: cap1(words), words: null };
  return { name: sender.name, words: width < 300 ? null : words };
}
export function senderLabel(sender, width) {
  const p = senderParts(sender, width);
  return p.words ? `${p.name} · ${p.words}` : p.name;
}

// Icon per sender kind; the tag for a message a sender rule matched (its label in words:
// "Matched by a sender rule").
export function senderIcon(sender) {
  if (sender?.rule != null && sender.kind !== "you") return "tag";
  return { scheduled: "clock", sdk: "square-terminal", "task-notification": "bell" }[sender?.kind] ?? "bot";
}

// Whether a turn is shown: the person's own turns always; another sender's when the
// setting is on, or while it is the live newest turn (Working or Needs you), or, given its
// session's turns, when it has a reply of its own (agentReplied): then its message is folded
// to one line over the reply.
export function isShown(turn, { agentTurns = false, live = false, turns = null } = {}) {
  return !turn.agent || agentTurns || live || (turns != null && agentReplied(turn, turns));
}

// The turns shown and how many are hidden, for a list of turns (live: the live turn).
// With a filter: matched counts the shown matches and hiddenMatches the hidden ones.
export function visible(turns, { agentTurns = false, live = null, match = null } = {}) {
  const shown = [];
  let hidden = 0;
  let hiddenMatches = 0;
  let matched = 0;
  for (const t of turns) {
    const on = isShown(t, { agentTurns, live: t === live, turns });
    const hit = match ? match(t) : true;
    if (!on) { hidden++; if (match && hit) hiddenMatches++; continue; }
    shown.push(t);
    if (hit) matched++;
  }
  return { shown, hidden, matched, hiddenMatches };
}

// "99+" above 99.
export function countLabel(n) { return n > 99 ? "99+" : String(n); }

// ---- the terminal -----------------------------------------------------------------------

// The model pane to focus for a terminal: the one in this Threads pane's tab, else any
// pane showing it, else null (then pane.focus {terminal} is the fallback).
export function focusTarget(panes, terminal, myTab) {
  const all = (panes ?? []).filter((p) => p.terminal === terminal && !p.mod);
  return all.find((p) => p.tab === myTab) ?? all[0] ?? null;
}

// The two strips of the selected turn draw their icons 13 px in 22 px boxes, so a press
// anywhere in a box counts (a list item takes one click handler, so click() tells the
// icons apart by the press position). STRIP_CHAR is an 11.5 px label's character.
export const ICON_BOX = 22;
export const STRIP_CHAR = 6.6;

// The strip under an open turn's reply: copy and quote from the left, the first glyph on the
// reply's left edge (16 px). Quote shows when a pane shows the terminal (here or on another
// machine) and the turn has a reply. Select shows after them only where the formatted reply cannot be
// selected (Herdr before 0.1.13), as the one way there by mouse; s works everywhere. Returns
// each icon's [start, end], or null when it is not shown.
export function actsLayout({ quote = true, select = false } = {}) {
  const out = { copy: null, quote: null, select: null };
  let x = ROW.PAD_X - 4;
  for (const [name, on] of [["copy", true], ["quote", quote], ["select", select]]) {
    if (!on) continue;
    out[name] = [x, x + ICON_BOX];
    x += ICON_BOX + 4;
  }
  return out;
}

// The strip under a bubble in a body w wide: copy the prompt, pin, then "#7 · 9:12 AM" in a
// box as wide as its text. The person's strip ends at the bubble's right edge (w - 16); an
// agent's starts at its left. Returns { copy, pin, text } as [start, end] and the text width.
// A tool call's kind, from its name as each agent records it (Claude Code's Bash and Read,
// Codex's shell and apply_patch, OpenCode's bash and grep, Cursor's Shell, Antigravity's
// run_command and view_file). MCP tools, plans and to-do lists are other.
export const AGENT_CALL = /^(task|agent|subagent|spawn(_\w+)?|delegate(_\w+)?)$/i;
const TOOL_KINDS = [
  ["other", /^mcp__|todo|plan|skill/i],
  ["web", /web|fetch|brows|url/i],
  // A subagent: Claude Code's Task or Agent, OpenCode's task, Codex's spawn calls. Exact names,
  // since Claude Code's task list tools (TaskCreate, TaskUpdate, TaskOutput) start with Task.
  ["agent", AGENT_CALL],
  // "exe" for exec_command: the read-only test flags the bare program word in the mod's code.
  ["command", /^(bash|shell|exe|local_shell|run_command|run_terminal|terminal|command)/i],
  ["edit", /edit|write|patch|replace|create_file|notebook/i],
  ["read", /^(read|view|cat|open_file)/i],
  ["search", /grep|glob|search|find|^list|^ls$|codebase/i],
];
export function toolKind(name) { return TOOL_KINDS.find(([, re]) => re.test(String(name ?? "")))?.[0] ?? "other"; }

// A step group's line: its calls by kind, in the order the kinds first appear, joined as a
// sentence. Done: "Searched the web 2 times and ran 5 commands". Still running (live):
// "Running 4 commands". count past the names a group keeps is "and N more".
const PAST = {
  command: (n) => `ran ${n} command${n === 1 ? "" : "s"}`, read: (n) => `read ${n} file${n === 1 ? "" : "s"}`,
  edit: (n) => `edited ${n} file${n === 1 ? "" : "s"}`, search: (n) => `searched ${n} time${n === 1 ? "" : "s"}`,
  web: (n) => `searched the web ${n} time${n === 1 ? "" : "s"}`, agent: (n) => `ran ${n} subagent${n === 1 ? "" : "s"}`,
  other: (n) => `used ${n} other tool${n === 1 ? "" : "s"}`,
};
const NOW = {
  command: (n) => `running ${n} command${n === 1 ? "" : "s"}`, read: (n) => `reading ${n} file${n === 1 ? "" : "s"}`,
  edit: (n) => `editing ${n} file${n === 1 ? "" : "s"}`, search: (n) => `searching ${n} time${n === 1 ? "" : "s"}`,
  web: (n) => `searching the web ${n} time${n === 1 ? "" : "s"}`, agent: (n) => `running ${n} subagent${n === 1 ? "" : "s"}`,
  other: (n) => `using ${n} other tool${n === 1 ? "" : "s"}`,
};
export function groupKinds(calls) {
  const counts = new Map();
  for (const name of calls ?? []) { const k = toolKind(name); counts.set(k, (counts.get(k) ?? 0) + 1); }
  return [...counts];
}
export function groupText(calls, count = calls?.length ?? 0, live = false) {
  const words = live ? NOW : PAST;
  const parts = groupKinds(calls).map(([k, n]) => words[k](n));
  const more = count - (calls?.length ?? 0);
  if (more > 0) parts.push(`${more} more`);
  if (!parts.length) return live ? "Working" : "Used no tools";
  const text = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
// The icon for a call of this kind in an open group.
export const KIND_ICON = { command: "square-terminal", read: "file-search", edit: "text-cursor", search: "search", web: "search", agent: "bot", other: "wrench" };

// Level 3: how long a call took ("<0.1s", "0.4s", "12s", "2m 05s"): the agent's own count when it
// records one (Pi's durationMs), else from its input's time to its output's; "" when unknown.
export function callTime(inTs, outTs, took = null) {
  const ms = Number.isFinite(took) ? took : Date.parse(outTs ?? "") - Date.parse(inTs ?? "");
  if (!(ms >= 0)) return "";
  if (ms < 100) return "<0.1s";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// The lines of a call's output box: OUT.SHOW at first, or up to OUT.MAX once shown in full.
// Lines are not wrapped: each is cut at OUT.CHARS and tabs become spaces, so every line is one
// OUT.LINE tall. total is the whole output's line count (lines, when calls.sh clipped it).
// SHOW lines of an output box are in view; the rest, up to MAX, scroll inside it. A line keeps
// up to CHARS characters and scrolls sideways.
export const OUT = { SHOW: 12, MAX: 400, CHARS: 2000, LINE: 16, PAD: 8, MORE: 22 };
export function outLines(out, all = true, lines = 0) {
  const list = String(out ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  if (list.length === 1 && list[0] === "") return { lines: [], total: 0, cut: false };
  const total = Math.max(list.length, Number(lines) || 0);
  const long = list.slice(0, all ? OUT.MAX : OUT.SHOW).map((l) => l.replace(/\t/g, "    "));
  const shown = long.map((l) => l.slice(0, OUT.CHARS));
  // clipped: a line is longer than the box keeps, so the rest of it is in the viewer only.
  return { lines: shown, total, cut: total > shown.length, clipped: long.some((l) => l.length > OUT.CHARS) };
}
// The output box's height: its lines, or one line saying there are none, inside its padding
// and 1 px border, 2 px above and below, and the Show all row when lines are left out or all
// of them show.
// Lines wrap, and nothing scrolls inside: the box shows `shown` wrapped rows (OUT.SHOW
// until Show all, which is its own list item).
export function outHeight(box, shown = Math.min(OUT.SHOW, box.lines.length)) {
  const n = Math.max(1, Math.min(shown, box.lines.length ? shown : 1));
  return OUT.PAD * 2 + 2 + n * OUT.LINE + 4;
}
// The language a call's output is coloured as, for Herdr's editor, or null for plain text:
// JSON that parses, a unified diff, or a file read whose path has a known extension (not when
// the agent numbered its lines, as Claude Code does, which would colour the numbers).
export function outLang(out, input = "", kind = "") {
  const s = String(out ?? "").trim();
  if (!s) return null;
  if (/^[[{]/.test(s) && s.length <= 200000) {
    try { JSON.parse(s); return "json"; } catch { /* not JSON */ }
  }
  if (/^@@ [^\n]* @@/m.test(s) && /^(diff --git|--- |\+\+\+ |@@ )/m.test(s)) return "diff";
  if (kind === "read") {
    const m = /\.([A-Za-z0-9]+)\s*$/.exec(String(input ?? ""));
    const lang = m ? LANG[m[1].toLowerCase()] : null;
    if (lang && !/^\s*\d+[→\t|:]/.test(s)) return lang;
  }
  return null;
}
// A path cut from its start to at most `max` characters at a slash, so what shows begins with
// a whole folder: "…/agent-threads/settings.json". The file's own name stays whole even when
// it alone is longer (the element cuts its end then).
export function cutPath(path, max) {
  const p = String(path ?? "");
  if (p.length <= max) return p;
  const parts = p.split("/");
  let tail = parts.pop();
  while (parts.length > 1 && `…/${parts.at(-1)}/${tail}`.length <= max) tail = `${parts.pop()}/${tail}`;
  return `…/${tail}`;
}
// A call's text on its row: what it ran or read (calls.sh picks the command, path, pattern,
// query or URL), on one line; the tool's name until that is read.
// Paths in a level 3 line, shorter to read and with no home folder in a screenshot: a path in
// the session's working folder relative to it ("." for the folder itself), and any other path
// in the home folder from "~". A path starts the text or follows a space, a quote, =, (, [ or
// a comma, and the folder ends at a slash, a space, a quote or the end.
const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function shortPaths(text, cwd, home) {
  let s = String(text ?? "");
  const at = (dir, to) => {
    const d = String(dir ?? "").replace(/\/+$/, "");
    if (d.length < 2 || !s.includes(d)) return;
    const head = "(^|[\\s\"'=(\\[,])";
    s = s.replace(new RegExp(`${head}${reEsc(d)}/`, "g"), (_m, b) => `${b}${to ? `${to}/` : ""}`)
      .replace(new RegExp(`${head}${reEsc(d)}(?=$|[\\s"'),\\]:;])`, "g"), (_m, b) => `${b}${to || "."}`);
  };
  at(cwd, "");
  at(home, "~");
  return s;
}

export function callText(name, input) {
  const s = String(input ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 300) : String(name ?? "tool");
}

// The rail on the list's right edge (or left), in place of the scrollbar: one tick per turn,
// 9 px apart, a new day 7 px further (railWindow).
// The card beside a hovered tick: at most CARD_W wide, CARD_GAP px from the tick on the
// rail's inner side; a first line with the day, the time and the number, the prompt on two
// lines of about CARD_CHARS characters and the reply on three of about REPLY_CHARS.
// The peak: the hovered tick grows to PEAK px (PEAK_SMALL in a gutter under 40 px), and the
// ticks within SWELL px of it grow less, by the square of how near they are (railSwell).
// The window (round 7): 9 px a tick (MAX) at every length, one tick a turn, in a window at
// most WIN_PCT of the list's height and WIN_MAX px (60 ticks); it keeps the turns on screen
// SPARE ticks from its ends, and the FADE ticks before a cut end fade. A pin or the running
// turn past an end shows as a DOT px dot in a 9 px row there.
// A clicked tick grows to GROW px (GROW_SMALL in a gutter under 40 px) until the turn's flash
// starts to fade, then shrinks back over the same FLASH.FADE (main.js railGrow); GROW_KEEP_MS
// ends it if no flash comes.
export const RAIL = { PAD: 6, MAX: 9, MIN: 3, DAY: 7, LANE: 32, CARD_W: 300, CARD_GAP: 4, CARD_CHARS: 40, REPLY_CHARS: 46, PEAK: 24, PEAK_SMALL: 16, SWELL: 36, WIN_PCT: 0.6, WIN_MAX: 540, SPARE: 3, FADE: [0.25, 0.5, 0.75], DOT: 4, SLIDE_MS: 90, CARD_KEEP_MS: 200, GROW: 36, GROW_SMALL: 24, GROW_KEEP_MS: 2000 };
// The ticks' look from the pane's side gutter (side px from the pane's edge to the text): a
// tick MARK wide, SEL when selected, RIGHT px in from the pane's edge, in a lane as wide as
// the gutter up to RAIL.LANE that takes the press. A gutter under 40 px has smaller ticks.
// Where to put item i when the list can only bring an item to its top or its centre: i
// itself at the top (y 0), an earlier item k at the top (i then sits lower by the slots from
// k to i), or i centred. The option nearest want, with i at least minTop down (clear of the
// floating top) and no more than maxY, and room for some of i under it. i at the top when
// none fits.
export function landPlan(slots, i, listH, want, minTop = 0, maxY = listH) {
  const h = slots[i] ?? 0;
  const ok = (y) => y >= minTop && y <= maxY && y + Math.min(h, 48) <= listH;
  const opts = [{ j: i, how: "top", y: 0 }];
  let y = 0;
  for (let k = i - 1; k >= 0 && y <= listH; k--) {
    y += slots[k] ?? 0;
    opts.push({ j: k, how: "top", y });
  }
  if (h < listH) opts.push({ j: i, how: "center", y: (listH - h) / 2 });
  let best = null;
  for (const o of opts) if (ok(o.y) && (!best || Math.abs(o.y - want) < Math.abs(best.y - want))) best = o;
  return best ?? opts[0];
}
// Where to scroll so item i's top is want px down a list that can only put an item's top at
// its top edge: the nearest earlier item k whose top is at least want above item i's, at the
// top, then lift px more. The list keeps its offset in px, so the view asks for the scroll
// with lift px added to its first row for one frame and then takes them away: everything
// moves up by lift and item i lands at want, with the end of the item above it showing over
// it, as a scroll by hand would show it. When everything above item i is shorter than want,
// the list's start is at the top and item i is as low as it can be. { j, how, y, lift }: y
// is where item i's top lands.
export function landExact(slots, i, want) {
  let y = 0;
  for (let k = i; k >= 0; k--) {
    if (k < i) y += slots[k] ?? 0;
    if (y >= want) return { j: k, how: "top", y: want, lift: y - want };
  }
  return { j: 0, how: "top", y, lift: 0 };
}
// Herdr's v_virtual_list takes at most LIST_MAX item sizes: one more throws ("item_sizes may
// contain at most 10000 entries") on every draw, and the pane shows that it could not be
// drawn. The Chat gives the list a window of its rows (main.js windowed), well under it.
// capList is the last guard on what the list is given, for what the window cannot cut: one
// turn's rows past the window on their own (an open card with thousands of parts). Past max
// it keeps the newest max - 1 items, where the running turn and the end are, under a note of
// noteH px that says how many earlier items it left out (cut). at: the item a reader went
// to (a jump, a pin), or -1. When the newest items would leave it out, the items from the
// list's start are kept over a note of the later ones left out, or, with it further down,
// the items around it between two notes. A note's go is the key of the item next to it that
// it left out, where a press on it goes (main.js capMore).
export const LIST_MAX = 10000;
export function capList(rows, sizes, max, noteH, at = -1) {
  if (rows.length <= max) return { rows, sizes, cut: 0 };
  const note = (key, n, which, go) => ({ kind: "note", key, go, text: `${n.toLocaleString()} ${which} list items are not shown. Click to show them.` });
  let keep = max - 1;
  if (at < 0 || at >= rows.length - keep) {
    const cut = rows.length - keep;
    return { rows: [note("capped", cut, "earlier", rows[cut - 1].key), ...rows.slice(-keep)], sizes: [noteH, ...sizes.slice(-keep)], cut };
  }
  if (at < keep) {
    const cut = rows.length - keep;
    return { rows: [...rows.slice(0, keep), note("capped-later", cut, "later", rows[keep].key)], sizes: [...sizes.slice(0, keep), noteH], cut };
  }
  keep = max - 2;
  const a = at - Math.floor(keep / 2);
  const z = a + keep;
  return {
    rows: [note("capped", a, "earlier", rows[a - 1].key), ...rows.slice(a, z), note("capped-later", rows.length - z, "later", rows[z].key)],
    sizes: [noteH, ...sizes.slice(a, z), noteH],
    cut: rows.length - keep,
  };
}
// The kinds of row that stand for a turn: a closed row, an open card's head, the running row,
// an outline line.
export const TURN_KINDS = new Set(["turn", "head", "working", "wrow", "line"]);
// The turns among rows [a, z): every turn has one row of these kinds.
export function turnsIn(rows, a, z) {
  let n = 0;
  for (let i = a; i < z; i++) if (TURN_KINDS.has(rows[i].kind)) n++;
  return n;
}
const turnKeyOf = (r) => (r?.turn && r.si != null ? `${r.si}:${r.turn.n}` : null);
// A day's band (its "day" row) goes with the turn after it: a range starts at the band, and
// ends before it.
const LEADS = new Set(["day"]);

// The Chat list's window over its rows (main.js winPlace): which of them Herdr's list is
// given, so it stays well under LIST_MAX. Every row is still built; only the list is given
// fewer. Its range is kept as the first and the last turn it holds, by key (null for the
// rows' start or end), since a splice or a rebuild moves the rows' places, and every call
// resolves it against the rows as they are: list is { rows, index }, the rows in order (each
// with its turn and si) and a Map from a row's key to its place. at is the range last
// resolved, [a, z) in the rows, starting and ending at a turn's first row. cap: slide, block,
// stop (main.js ROW_CAP).
export class RowWindow {
  constructor(cap) { this.cap = cap; this.from = null; this.to = null; this.at = null; }
  // The sessions start over: row keys are a session's index and a turn's number, so the old
  // range could match turns in the new rows.
  reset() { this.from = null; this.to = null; this.at = null; this.outMemo = null; }
  // Every row, keeping the range for later (the Pinned view, which shows five pins at most).
  whole(list) { this.at = { a: 0, z: list.rows.length }; return this.at; }
  // Resolves the range, and moves it as these say:
  // - want, the place of a row a scroll goes to: outside the range (#n, a search step, the
  //   outline, the rail, a pin, up and down, Home), or with the range grown past stop (a card
  //   opened in it), the range goes around it. The scroll moves the view anyway.
  // - tail (following, or on the way to the end): it ends at the rows' end, and past slide
  //   rows its start moves on to hold slide - block. So a running session drops its oldest
  //   rows from the window a block at a time, never from the session, and only while the view
  //   is at the end: the list keeps its offset in px, so rows dropped above a reader would
  //   move what they read. slid says it moved, so the caller puts the view at the end again.
  // - Otherwise (a reader up in the session) its start stays, so nothing above the view
  //   moves: new rows join at its end until stop, after which they wait below it. seen, the
  //   place of the row after the last on screen: the end is never cut above it.
  // While all the rows fit under stop there is no window.
  place(list, { want = null, tail = false, seen = 0 } = {}) {
    const n = list.rows.length;
    const C = this.cap;
    if (n <= C.stop) { this.from = null; this.to = null; return this.whole(list); }
    const was = this.at;
    let a = this.from ? this.turnRow(list, this.from) : 0;
    let z = this.to ? this.turnEnd(list, this.to) : n;
    let slid = false;
    if (want != null && (want < a || want >= z || z - a > C.stop)) [a, z] = this.around(list, want);
    else if (tail) {
      z = n;
      // Never past the newest turn's first row: a turn with more rows than that (an open card
      // of thousands of parts) would leave the range empty.
      if (!this.from || n - a > C.slide) a = Math.min(this.start(list, n - (C.slide - C.block), 1), this.start(list, n - 1, -1));
      slid = Boolean(was) && a !== was.a;
    } else if (z - a > C.stop) {
      // At a turn's start before stop, so an open card there goes below with the rest; never
      // above the last row on screen (a card opened there keeps its rows in the window).
      z = Math.max(this.start(list, a + C.stop, -1), this.start(list, Math.min(n, seen), 1), this.start(list, a + 1, 1));
    }
    return this.keep(list, a, z, slid);
  }
  // Whether a row, by key, is inside the range last resolved.
  has(list, key) {
    const i = list.index.get(key);
    const at = this.at ?? { a: 0, z: list.rows.length };
    return i != null && i >= at.a && i < at.z;
  }
  // Show earlier and Show later: the range moves a block that way, its other end following to
  // keep slide rows at most, but never past the turn at its old edge, whole. Returns that
  // turn's key, for the pane to land at its top: the first turn it held, or the first one
  // after it (or, from a range at the very end, the last turn); null when there is none.
  earlier(list) { return this.more(list, false); }
  later(list) { return this.more(list, true); }
  more(list, later) {
    const n = list.rows.length;
    const C = this.cap;
    const { a, z } = this.at ?? { a: 0, z: n };
    if (later ? z >= n : a <= 0) return null;
    let na = a;
    let nz = z;
    if (later) {
      nz = this.start(list, Math.min(n, z + C.block), 1);
      if (nz - na > C.slide) na = Math.min(this.start(list, nz - C.slide, 1), z);
    } else {
      na = this.start(list, Math.max(0, a - C.block), -1);
      if (nz - na > C.slide) nz = Math.max(this.start(list, na + C.slide, -1), this.start(list, a + 1, 1));
    }
    this.keep(list, na, nz, false);
    const edge = later ? z : a;
    return this.turnFrom(list, edge) ?? this.lastTurnBefore(list, edge);
  }
  // The turns the range leaves out above and below it. Every probe batch refits the list, a
  // live event builds the newest rows again, and the rows outside a window can be tens of
  // thousands, so the counts are kept (outMemo) and carried over what changed since: the same
  // rows (by their array and ver, which a splice moves on), or list.since, the rows' changes
  // since then (main.js rowsSince). Only the rows between the old and the new edge are read,
  // and none when a change lies inside the range or past its end.
  outside(list) {
    const { rows } = list;
    const n = rows.length;
    const { a, z } = this.at ?? { a: 0, z: n };
    const m = this.outMemo;
    const c = !m ? null : m.rows === rows && m.ver === list.ver ? { K: n, end: n, d: 0, dT: 0 } : list.since?.(m.rows, m.ver) ?? null;
    const earlier = c ? this.carry(rows, c, m.a, a, m.out.earlier, 1) : null;
    const later = c ? this.carry(rows, c, m.z, z, m.out.later, -1) : null;
    const out = { earlier: earlier ?? turnsIn(rows, 0, a), later: later ?? turnsIn(rows, z, n) };
    this.outMemo = { rows, ver: list.ver, a, z, out };
    return out;
  }
  // A count kept for an edge, carried to the edge now: the turns before it (dir 1) or from it
  // on (dir -1). c says what changed: the rows before K are as they were, the rows from end on
  // are the old ones from end - d on, and dT turns were gained between. An edge on either side
  // of the change keeps its count (with dT for the side holding it), plus or minus the turns
  // between where the old edge is now and the new one. null when reading afresh costs less.
  carry(rows, c, was, at, count, dir) {
    let from;
    if (at <= c.K && was <= c.K) { from = was; if (dir < 0) count += c.dT; }
    else if (at >= c.end && was + c.d >= c.end) { from = was + c.d; if (dir > 0) count += c.dT; }
    else return null;
    const lo = Math.min(from, at);
    const hi = Math.max(from, at);
    if (hi - lo > (dir > 0 ? at : rows.length - at)) return null;
    const between = turnsIn(rows, lo, hi);
    return count + (at > from ? dir : -dir) * between;
  }
  // The keys up and down step through (keys: every turn's, in order), with "older" (the Show
  // earlier item) before the range's first turn and "newer" (Show later) after its last.
  stepKeys(list, keys) {
    const n = list.rows.length;
    const { a, z } = this.at ?? { a: 0, z: n };
    if (a === 0 && z === n) return keys;
    const out = keys.slice();
    if (z < n) { const i = out.indexOf(this.lastTurnBefore(list, z)); if (i >= 0) out.splice(i + 1, 0, "newer"); }
    if (a > 0) { const i = out.indexOf(this.turnFrom(list, a)); if (i >= 0) out.splice(i, 0, "older"); }
    return out;
  }
  keep(list, a, z, slid) {
    const n = list.rows.length;
    this.from = a > 0 ? this.turnFrom(list, a) : null;
    this.to = z < n ? this.lastTurnBefore(list, z) : null;
    this.at = { a, z, slid };
    return this.at;
  }
  // slide rows around row i, its turn whole, or the newest slide rows when that reaches within
  // a block of the end.
  around(list, i) {
    const n = list.rows.length;
    const C = this.cap;
    const t0 = this.start(list, i, -1);
    const t1 = this.start(list, i + 1, 1);
    const a = Math.min(t0, this.start(list, Math.max(0, i - Math.floor(C.slide / 2)), 1));
    const z = Math.max(t1, this.start(list, Math.min(n, a + C.slide), -1));
    if (z >= n - C.block) return [Math.min(t0, this.start(list, Math.max(0, n - C.slide), 1)), n];
    return [a, z];
  }
  // The nearest place at or after i (dir 1) or at or before it (dir -1) where a turn's rows
  // start (at its day band, if one is before it), or the start or the end of the rows.
  start(list, i, dir) {
    const { rows } = list;
    const n = rows.length;
    // A day band leads the turn after it, and so does the note over a turn a search hides,
    // which a pin's return shows (visit:, buildRows), under the band if there is one.
    const lead = (r) => LEADS.has(r.kind) || r.key.startsWith("visit:");
    const starts = (j) => j <= 0 || j >= n || LEADS.has(rows[j].kind) || (lead(rows[j]) && !lead(rows[j - 1])) || (rows[j].turn != null && rows[j].turn !== rows[j - 1].turn && !lead(rows[j - 1]));
    let j = Math.max(0, Math.min(n, i));
    while (!starts(j)) j += dir;
    return j;
  }
  // The first row of a turn, by key; for a turn with no rows now (hidden, or gone), the first
  // row of the next turn that has some.
  turnRow(list, key) {
    const i = list.index.get(key);
    if (i != null) return this.start(list, i, -1);
    const [si, n] = key.split(":").map(Number);
    const { rows } = list;
    for (let j = 0; j < rows.length; j++) {
      const r = rows[j];
      if (r.turn && r.si != null && (r.si > si || (r.si === si && r.turn.n >= n))) return this.start(list, j, -1);
    }
    return rows.length;
  }
  // Where a turn's rows end, by key: the place after its last row.
  turnEnd(list, key) {
    const i = list.index.get(key);
    return i != null ? this.start(list, i + 1, 1) : this.turnRow(list, key);
  }
  // The key of the first turn at or after row i (a range's start can be a day band).
  turnFrom(list, i) {
    for (let j = i; j < list.rows.length; j++) { const k = turnKeyOf(list.rows[j]); if (k) return k; }
    return null;
  }
  lastTurnBefore(list, z) {
    for (let j = z - 1; j >= 0; j--) { const k = turnKeyOf(list.rows[j]); if (k) return k; }
    return null;
  }
}
// The line on screen is kept across a re-wrap (main.js takeAnchor and holdPlace) from the
// list's scroll offset, which Herdr's v_virtual_list keeps in px. Herdr 0.1.16 and 0.1.17 give
// no read of it; from 0.1.18 the pane reads it (scrollPos) and works it out from there. pre
// is the rows' tops (pre[i]) and the list's end (pre[n]), in the layout's heights.
// listOffset: the offset after a layout, from the one before (off), as Herdr works it out
// (gpui-component's virtual_list.rs). ask is the pane's scroll since the last layout, which
// Herdr applies at that layout, before it picks the rows to draw: { i, how: "center" } puts
// row i's middle at the list's middle, any other how brings row i to the near edge (its top
// to the top edge when it is above, its bottom to the bottom edge when it is below), and
// { end } is scroll_to_bottom, which is the near edge for the last row. Then the offset is
// held to the list, and to the rows drawn, [start, end): Herdr draws from the first row whose
// bottom is past the top edge to two rows past the first whose bottom is past the bottom
// edge, or to the list's end. So start's top is at or above the top edge and its bottom below
// it, and when end is short of the list's end, row end-2 is the first whose bottom is past
// the bottom edge. That puts right a scroll the pane did not see.
export function listOffset(pre, off, H, ask, start, end) {
  const n = pre.length - 1;
  let o = off;
  const i = ask?.end ? n - 1 : ask?.i;
  if (ask && i >= 0 && i < n) {
    const top = pre[i];
    const bot = pre[i + 1];
    if (ask.how === "center") o = (top + bot - H) / 2;
    else if (top < o) o = top;
    else if (bot > o + H) o = bot - H;
  }
  o = Math.max(0, Math.min(o, pre[n] - H));
  // A bound that is strict (a bottom past an edge) keeps half a px inside it.
  if (start >= 0 && start < n) {
    let lo = pre[start];
    let hi = Math.max(lo, pre[start + 1] - 0.5);
    if (end > start + 1 && end < n) {
      lo = Math.max(lo, pre[end - 2] - H);
      hi = Math.min(hi, pre[end - 1] - H - 0.5);
    }
    if (lo > hi) { lo = pre[start]; hi = Math.max(lo, pre[start + 1] - 0.5); }
    o = Math.max(lo, Math.min(o, hi));
  }
  return o;
}
// Where Herdr has a list scrolled, from its handle (Herdr 0.1.18 and later: offset(),
// viewport_size() and content_size(), in the px a script writes, so at any zoom in the same
// units as the item sizes the pane gives the list). off is how far down it is, view the height
// on screen, content the list's whole height, and end whether the list is at its end, as
// Herdr's own guide gives it (within 1 px). null on a Herdr with no read (0.1.16, 0.1.17), on a
// read that throws or gives no numbers, and before the list's first layout, when all three are
// 0. That is when the pane goes on working out the offset itself (listOffset).
export function scrollPos(h) {
  if (typeof h?.offset !== "function" || typeof h.viewport_size !== "function" || typeof h.content_size !== "function") return null;
  try {
    const off = Number(h.offset()?.y);
    const view = Number(h.viewport_size()?.height);
    const content = Number(h.content_size()?.height);
    if (!Number.isFinite(off) || !Number.isFinite(view) || !Number.isFinite(content)) return null;
    if (view <= 0 && content <= 0) return null;
    return { off: Math.max(0, off), view, content, end: off + view >= content - 1 };
  } catch {
    return null;
  }
}
// The row at the top edge for offset off, the last whose top is at or above it, and the share
// of its height above the edge.
export function placeAt(pre, off) {
  let lo = 0;
  let hi = pre.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (pre[m] <= off) lo = m;
    else hi = m - 1;
  }
  const h = pre[lo + 1] - pre[lo];
  return { i: lo, share: h > 0 ? Math.max(0, Math.min(1, (off - pre[lo]) / h)) : 0 };
}
// How to bring the offset from off to want in one layout, when Herdr can only bring a row to
// the near edge or put its middle at the middle.
// - Down (want below off) there is a landing with nothing off: the row k that will cross the
//   bottom edge, given for that layout a height (slot) that puts its bottom at the bottom
//   edge, below the view. What it shows is its top part, which does not move. With its top at
//   or below off, the near edge brings that bottom to the bottom edge; with its top above off
//   (so above want too: a row taller than the view), its middle at the middle does, its
//   bottom still below the edge. Only the rows below it move when its height comes back.
// - Up, the pane changes row 0's height by lift px for that layout and puts it back at the
//   next. The offset stays in px, so everything below row 0 then moves by lift. Row 0 can be
//   made taller, or shorter while it keeps 1 px and is above the view. The options, each with
//   the rows on both sides of the edge: a row's top at the top edge, or a row's middle at the
//   middle. The one with the smallest lift wins: the frame with it shows the place that many
//   px off.
// Returns { j, how, lift, slot? }, { end } for the end of the list, or null when the offset is
// at want already.
export function anchorPlan(pre, want, off, H) {
  const n = pre.length - 1;
  if (Math.abs(want - off) < 0.5) return null;
  if (want >= pre[n] - H - 0.5) return { end: true, lift: 0 };
  if (want > off) {
    const k = placeAt(pre, want + H - 0.5).i;
    if (pre[k] >= off) return { j: k, how: "top", lift: 0, slot: { i: k, h: Math.round(want + H - pre[k]) } };
    return { j: k, how: "center", lift: 0, slot: { i: k, h: Math.round(2 * (want - pre[k]) + H) } };
  }
  // The start of the list: row 0's top at the top edge is that place, with nothing off.
  if (want < 0.5) return { j: 0, how: "top", lift: 0 };
  const short = 1 - pre[1];
  let best = null;
  const take = (j, how, lift) => {
    // Row 0 kept at 1 px and above the view, and the lifted list still long enough for want.
    if (j < 1 || j >= n || lift < short || (lift < 0 && want < pre[1] + lift) || want > pre[n] + lift - H) return;
    if (!best || Math.abs(lift) < Math.abs(best.lift)) best = { j, how, lift: Math.round(lift) };
  };
  // Up. Lifted, row j >= 1 has its top at pre[j] + lift. Row 0's top stays at 0.
  const t = placeAt(pre, want).i;
  for (const j of [t, t + 1]) take(j, "top", want - pre[j]);
  const c = placeAt(pre, want + H / 2).i;
  for (const j of [c - 1, c, c + 1]) if (j >= 0 && j < n) take(j, "center", want + H / 2 - (pre[j] + pre[j + 1]) / 2);
  // Near the start with no option: the start at the top.
  return best ?? { j: 0, how: "top", lift: 0 };
}
// The rail shows only in a pane that holds a whole 70 character reading line (MEASURE
// characters at the text size) inside its gutters: a narrower pane is already squeezing the
// line, and the rail gives it the room, as Codex hides its side rail. 549 px at 14 px.
export function railRoom(paneW, size = TEXT_SIZE) {
  return paneW - 2 * gutter(paneW) >= readType(size, MEASURE).measure;
}
// The narrowest pane that shows the rail at a text size.
export function railMinPane(size = TEXT_SIZE) {
  let w = 200;
  while (!railRoom(w, size) && w < 4000) w++;
  return w;
}
export function railLook(side) {
  const small = side < 40;
  return { lane: Math.max(16, Math.min(RAIL.LANE, side)), mark: small ? 8 : 10, sel: small ? 12 : 16, right: small ? 6 : 14, peak: small ? RAIL.PEAK_SMALL : RAIL.PEAK, grow: small ? RAIL.GROW_SMALL : RAIL.GROW };
}
// A tick's width at d px from the hovered tick: the peak at 0, then less by the square of
// how near it is, back to its own width w at SWELL px. At 9 px apart: 24, 18, 13.5 and 11.
export function railSwell(w, peak, d) {
  if (!(d >= 0) || d >= RAIL.SWELL) return w;
  const k = 1 - d / RAIL.SWELL;
  return Math.max(w, Math.round((w + (peak - w) * k * k) * 2) / 2);
}

// The rail's window over n ticks: { top, count, cut } where the ticks top to top + count - 1
// are drawn. day(i) is true when tick i starts a new day (a 7 px gap above it, except at the
// window's top). room is the window's px: min(WIN_PCT of h, WIN_MAX), less a 9 px row at each
// end for its dot when the ticks do not all fit. The window keeps on (the first and last tick
// on screen, or null) SPARE ticks from its ends, moving only as far as that needs; at the end
// (end true, while the list follows the newest turn) it rests at the last tick. It is not
// kept centred, so it stays still while the list moves a little.
export function railFit(day, from, room, last = Infinity) {
  let y = 0;
  let i = from;
  for (; i <= last; i++) {
    const add = (i > from && day(i) ? RAIL.DAY : 0) + RAIL.MAX;
    if (y + add > room) break;
    y += add;
  }
  return i - from;
}
export function railWindow(n, day, h, top = 0, on = null, end = false) {
  const room0 = Math.max(RAIL.MAX, Math.min(RAIL.WIN_PCT * Math.max(0, h), RAIL.WIN_MAX));
  if (n <= 0) return { top: 0, count: 0, cut: false };
  if (railFit(day, 0, room0, n - 1) >= n) return { top: 0, count: n, cut: false };
  const room = Math.max(RAIL.MAX, room0 - 2 * RAIL.MAX);
  // The window's top for a window that ends at tick e.
  const endingAt = (e) => {
    let y = 0;
    let i = e;
    for (; i >= 0; i--) {
      const add = RAIL.MAX + (i < e && day(i + 1) ? RAIL.DAY : 0);
      if (y + add > room) break;
      y += add;
    }
    return i + 1;
  };
  let t = Math.max(0, Math.min(top, n - 1));
  if (end) t = endingAt(n - 1);
  else if (on) {
    const [a, b] = on;
    if (a < t + RAIL.SPARE) t = Math.max(0, a - RAIL.SPARE);
    const need = Math.min(n - 1, b + RAIL.SPARE);
    if (t + railFit(day, t, room, n - 1) - 1 < need) t = Math.max(t, endingAt(need));
    // A window taller than the turns on screen keeps their first one in view.
    if (t > a) t = Math.max(0, a - RAIL.SPARE);
  }
  t = Math.min(t, endingAt(n - 1));
  return { top: t, count: railFit(day, t, room, n - 1), cut: true };
}

export function stripLayout(w, text, right = true) {
  const tw = Math.ceil([...text].length * STRIP_CHAR) + 2;
  if (right) {
    const t = [w - ROW.PAD_X - tw, w - ROW.PAD_X];
    const pin = [t[0] - 4 - ICON_BOX, t[0] - 4];
    const copy = [pin[0] - 2 - ICON_BOX, pin[0] - 2];
    return { copy, pin, text: t, tw };
  }
  const copy = [ROW.PAD_X - 4, ROW.PAD_X - 4 + ICON_BOX];
  const pin = [copy[1] + 2, copy[1] + 2 + ICON_BOX];
  return { copy, pin, text: [pin[1] + 4, pin[1] + 4 + tw], tw };
}

// The info icon at the right end of an open "Worked for" line, in a line lineW wide that
// starts ROW.PAD_X in: [start, end] from the column's left edge.
export function infoBox(lineW) {
  const end = ROW.PAD_X + lineW;
  return [end - ICON_BOX, end];
}

// Which box of a layout a press at x falls in (2 px of slack each side), or null.
export function boxHit(layout, x, names) {
  if (x == null) return null;
  for (const n of names) {
    const b = layout[n];
    if (b && x >= b[0] - 2 && x <= b[1] + 2) return n;
  }
  return null;
}

// A pin in the Pinned column and the narrow Pinned view is a compact row, so seven fit in a
// 240 to 400 px column at a 1150 px window: its digit in an accent badge on the left, then
// the turn's number and time, two lines of the prompt and one of the reply. Every line has
// a fixed height and is cut with an ellipsis where it runs long, so the drawn row is the
// stated height. The prompt is 13 px (PROMPT_CHAR wide), the reply 12.5 px. At its right
// edge, centred, the unpin control: a 24 px button UNPIN_R in from the edge, over room the
// text always leaves it (UNPIN_ROOM past PAD_X, 4 px short of the button), so the text never
// moves when it shows.
export const PIN_ROW = Object.freeze({
  PAD_X: 12, PAD_T: 8, PAD_B: 9, BADGE: 20, GAP_X: 10, META: 16, GAP: 3, LINE: 19, REPLY: 18,
  SIZE: 13, REPLY_SIZE: 12.5, PROMPT_LINES: 2, UNPIN: 24, UNPIN_R: 6, UNPIN_ROOM: 22,
});
export function pinRowHeight(p) {
  return PIN_ROW.PAD_T + PIN_ROW.META + PIN_ROW.GAP + Math.max(1, Math.min(PIN_ROW.PROMPT_LINES, p)) * PIN_ROW.LINE
    + PIN_ROW.GAP + PIN_ROW.REPLY + PIN_ROW.PAD_B;
}
// The prompt as a compact row shows it: the person's own words without the lines they
// quoted (the quote's text when it is the whole prompt), on one run of text. A paste
// wrapper's tag lines are not words: they are dropped before the quote filter (the body
// stays flat text; a pin is one run by design).
export function pinPromptText(prompt) {
  // The wrapper read as the bubble reads it (pasteEnd), the text after a closing tag on its
  // line read as a line of its own, so an opener there opens a paste too.
  const lines = [];
  const src = String(prompt ?? "").split("\n");
  let paste = false;
  let end = null;
  let carry = null;
  for (let li = 0; li < src.length || carry != null;) {
    const at = carry != null ? -1 : li;
    const l = carry ?? src[li++].replace(/\r$/, "");
    carry = null;
    if (paste) {
      if (!end || at !== end.j) { lines.push(l); continue; }
      const { head, tail } = pasteSplit(l, end.at);
      paste = false;
      end = null;
      if (head) lines.push(head);
      carry = tail;
    } else if (PASTE_OPEN.test(l)) { paste = true; end = pasteEnd(src, li); }
    else if (!PASTE_CLOSE.test(l)) lines.push(l);
  }
  const quote = (l) => /^ {0,3}>/.test(l);
  const own = lines.filter((l) => !quote(l) && l.trim());
  const keep = own.length ? own : lines.map((l) => l.replace(/^ {0,3}>\s?/, ""));
  return keep.join(" ").replace(/\s+/g, " ").trim();
}
// { prompt: 1 or 2 lines, reply: one line, height } for a compact row width px wide.
export function pinRowShape({ prompt, reply, width }) {
  const tw = Math.max(60, width - 2 * PIN_ROW.PAD_X - PIN_ROW.BADGE - PIN_ROW.GAP_X - PIN_ROW.UNPIN_ROOM);
  const k = PIN_ROW.SIZE / 13;
  const p = rowLines(prompt || "(empty prompt)", PIN_ROW.PROMPT_LINES, tw / (ROW.PROMPT_CHAR * k));
  const r = rowLines(reply || " ", 1, tw / (ROW.REPLY_CHAR * (PIN_ROW.REPLY_SIZE / 13)));
  const lines = p.lines.length ? p.lines : [" "];
  return { prompt: lines, reply: r.lines[0] ?? " ", height: pinRowHeight(lines.length) };
}

// - and = make the Pinned column 40 px narrower or wider. Herdr puts the terminal, Threads
// and the column in one row, Threads and the column at fixed widths, and a drag on the
// divider between those two resizes Threads alone (the terminal takes up the rest). So the
// keys resize both, the column by d and Threads by -d, and the terminal keeps its width.
// From the column's width c and Threads' m: the two new widths, or null when there is no
// room (the column 200 to max px, 640 for the Pinned column, Threads at least PIN_MAIN_MIN).
// The Trajectory pane steps the same way with no upper limit of its own (TRAJ_MAX): it has a
// layout from 900 px, past the Pinned column's 640. mainMin: the other pane's floor, Threads'
// PIN_MAIN_MIN, or TRAJ_MIN when the column steps against the Trajectory beside it.
export const PIN_STEP = 40;
export const TRAJ_MAX = Infinity;
export function columnResize(c, m, d, max = 640, mainMin = PIN_MAIN_MIN) {
  if (!(c > 0) || !(m > 0)) return null;
  let dd = Math.max(200, Math.min(max, Math.round(c + d))) - Math.round(c);
  if (Math.round(m) - dd < mainMin) dd = Math.round(m) - mainMin;
  // The other's floor never takes this one under its own.
  if (Math.round(c) + dd < 200) dd = 200 - Math.round(c);
  if (d > 0 ? dd <= 0 : dd >= 0) return null;
  return { column: Math.round(c) + dd, main: Math.round(m) - dd };
}

// A pane's weight from its widths. In a row, Herdr lays a pane of weight w out w R / (w + S)
// px wide (R the room the panes sized by weight share, S the others' weights), so 1/px is a
// straight line in 1/w: 1/px = a + b/w, a = 1/R and b = S/R. A mod can read neither R nor S,
// so the line comes from two weights tried ([weight, px] each), or null when they do not
// make one (the same weight or the same width twice).
export function weightLine([w1, n1], [w2, n2]) {
  const [x1, x2, y1, y2] = [1 / w1, 1 / w2, 1 / n1, 1 / n2];
  if (!(Math.abs(x1 - x2) > 1e-9)) return null;
  const b = (y1 - y2) / (x1 - x2);
  const a = y1 - b * x1;
  return b > 0 && a > 0 ? { a, b } : null;
}
const w5 = (w) => Number(w.toPrecision(5));
// The weight that lays the pane out n0 px wide on that line; null past the room.
export function weightFor(line, n0) {
  if (!line) return null;
  const x0 = (1 / n0 - line.a) / line.b;
  return x0 > 0 ? w5(1 / x0) : null;
}
// From one measure: the weight for n0 with the others' weights as on line and the room as
// the measure says (the window may have changed size since). With no line, as if the
// pane's own share were all that changed.
export function weightNear(line, [w1, n1], n0) {
  if (!line) return w5((w1 * n0) / n1);
  const S = line.b / line.a;
  const k = (n1 * (1 + S / w1)) / n0 - 1;
  return k > 0 ? w5(S / k) : null;
}
export const keepingWeight = (p1, p2, n0) => weightFor(weightLine(p1, p2), n0);

// ---- the Pinned pair on weights (TRD-75) ----
// Herdr drags a divider beside a px pane by setting that pane's px alone, so with the Chat
// and the Pinned column both at px a drag on the divider between them moves the Chat's far
// edge instead (Herdr issue 1332). Two panes on weights trade width with each other alone.
// So once the column's split has applied at px, the pair goes to weights that keep both
// widths. All widths here are Herdr px (the measured width and the frame).
// What moved between two measures of the pair, the Chat at m and the column at p. Every pane
// on a weight gets the same px for each unit of weight (k), so the weights follow from the
// widths as long as k is known: "chat" (the Chat's left edge dragged, the column as it was)
// and "divider" (the divider between them dragged: their sum held) keep k; "scale" (both
// grew or shrank by one factor: the window, or a pane opened or closed in the row) changes k
// by that factor; "stale" is anything else, more than one change between measures.
// Which Herdr versions take weights. A Herdr whose divider drag keeps the units of every
// weight in the row lets a record of px per weight (k) and the terminals' weights (S) hold
// after a drag, so the pair (and the row) go on weights there. A drag on px panes moves the
// wrong edge, so px is the worse default: every version from WEIGHT_HERDR_FROM up is trusted,
// one not yet released too, unless a range in WEIGHT_HERDR_BAD holds it. A version below
// WEIGHT_HERDR_FROM, or one that cannot be read as a version, stays at px as before.
// Checked in Herdr's source: 0.1.16 to 0.1.20 (tags v0.1.16 to v0.1.20). In each, drag_to
// (src/window.rs; resizable_divider from 0.1.19) changes only the two panes beside the
// divider and leaves every other weight in the row as it was, and there is no move_divider.
// What would make a version bad: Herdr pull request 1365 sets each other visible weight
// pane's weight to its width in px on a drag, which puts a stored k out by hundreds. When a
// release has that (or any drag that rewrites weights outside the two panes beside the
// divider), add an entry to WEIGHT_HERDR_BAD. An entry is a range, since drag code stays in
// every release after the one that first ships it: [from] is that version and every later
// one, with no end, and [from, fixed] ends just before the first version checked to drag
// correctly again. A bare "from" string is the same as [from]. The range starts at the
// pre-releases of from (a release candidate may already carry the drag) and ends before the
// pre-releases of fixed are trusted (only fixed itself and later are). An entry whose from
// cannot be read is skipped, and a fixed that cannot be read is no end.
export const WEIGHT_HERDR_FROM = "0.1.16";
export const WEIGHT_HERDR_BAD = [];
// A version as [major, minor, patch, pre-release ids or null], or null when it is not three
// numbers with an optional -pre-release and +build (the build is dropped). A leading "v", a
// fourth number, a number with a leading zero ("0.01.16", or "01" as a pre-release id), an
// empty build id ("+", "+build." or "+build..7") and anything else is not a version.
const VERSION_NUM = "(0|[1-9]\\d*)";
const VERSION_ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const VERSION_BUILD = "[0-9A-Za-z-]+";
const VERSION_RE = new RegExp(`^${VERSION_NUM}\\.${VERSION_NUM}\\.${VERSION_NUM}(?:-(${VERSION_ID}(?:\\.${VERSION_ID})*))?(?:\\+${VERSION_BUILD}(?:\\.${VERSION_BUILD})*)?$`);
export function herdrVersion(version) {
  const m = typeof version === "string" ? VERSION_RE.exec(version) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? m[4].split(".") : null] : null;
}
// Two parsed versions in order, below zero when a is the older: by the three numbers (as
// numbers, so 0.1.9 is before 0.1.10), then a pre-release before its release (0.1.16-rc.1 is
// before 0.1.16), then the pre-release ids left to right, a number before a word, numbers by
// value, words by text, and the shorter list first. An empty list of ids is before every
// pre-release of its version.
export function herdrVersionOrder(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  const [p, q] = [a[3], b[3]];
  if (!p || !q) return p ? -1 : q ? 1 : 0;
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const [x, y] = [p[i], q[i]];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return p.length - q.length;
}
// Whether this Herdr's version (updates().app.version) takes weights: at or after
// WEIGHT_HERDR_FROM and in no range WEIGHT_HERDR_BAD names.
export function weightHerdr(version) {
  const v = herdrVersion(version);
  if (!v || herdrVersionOrder(v, herdrVersion(WEIGHT_HERDR_FROM)) < 0) return false;
  return !WEIGHT_HERDR_BAD.some((bad) => {
    const [from, fixed] = Array.isArray(bad) ? bad : [bad];
    const [lo, hi] = [herdrVersion(from), herdrVersion(fixed)];
    if (!lo || herdrVersionOrder(v, [lo[0], lo[1], lo[2], lo[3] ?? []]) < 0) return false;
    return !hi || herdrVersionOrder(v, hi) < 0;
  });
}

export function pairEvent(was, now) {
  const dm = now.m - was.m;
  const dp = now.p - was.p;
  if (Math.abs(dm) <= 1 && Math.abs(dp) <= 1) return "same";
  if (Math.abs(dp) <= 1) return "chat";
  if (Math.abs(dm + dp) <= 2) return "divider";
  if (Math.abs(now.m / was.m - now.p / was.p) <= 0.01) return "scale";
  return "stale";
}
// ---- the row on weights with the Trajectory open (TRD-75, part 4) ----
// With the Trajectory open, the row is the terminals, the Chat, the Trajectory and the Pinned
// column, in that order (the column splits off the Trajectory when it is open). The Chat
// drives it. All widths are Herdr px.
// What moved between two measures of the row's panes, left to right (the Chat first), and
// only what the measures prove (the mod cannot read a weight):
// - "same": nothing past a px of rounding;
// - "drag", d 0: the panes' widths add up as before, within 2 px: any mix of drags between the
//   row's own panes, which Herdr makes with each pair's weights summed as before, so k and
//   the terminals' weights hold;
// - "scale", f: every pane by one factor, each within 1.5 px: the window (k by f);
// - "drag", d: the Chat alone moved: the outer edge, the terminals taking what it gave;
// - "mixed": anything else (the window and a drag together, the edge and a divider), which
//   the record cannot follow: the row goes back to px where it is (main.js rowTrack);
// - "stale" when the lists differ.
// A change under the rounding can read as the wrong one of these (a 2 px window change as the
// edge, three drags as the window); a key or close's weights are checked against where they
// should land, and a miss puts the row at px there (main.js rowCheck).
export function rowEvent(was, now) {
  if (was.length !== now.length) return { kind: "stale" };
  const d = now.map((x, i) => x - was[i]);
  const moved = d.map((x) => Math.abs(x) > 1);
  const count = moved.filter(Boolean).length;
  if (!count) return { kind: "same" };
  const sum = d.reduce((x, y) => x + y, 0);
  if (Math.abs(sum) <= 2) return { kind: "drag", d: 0 };
  const f = now.reduce((x, y) => x + y, 0) / was.reduce((x, y) => x + y, 0);
  if (now.every((x, i) => Math.abs(x - was[i] * f) <= 1.5)) return { kind: "scale", f };
  if (count === 1 && moved[0]) return { kind: "drag", d: sum };
  return { kind: "mixed" };
}
// A pane of the row closed, with the row on weights: Herdr gives its weight to the pane before
// it, which grows by the closed pane's width while the rest stay. The weights that put each
// pane left at its target width (targets: id to px) with the terminals taking the closed
// pane's room and whatever the others give up: the terminals then hold k S + n_closed +
// the sum of (n - target), so a unit of weight is that over S. n: id to px before the close
// (the closed pane's among them). null without the terminals' weights.
export function closeWeights({ k, S, n, closed, targets }) {
  if (!(k > 0) || !(S > 0) || !(n[closed] > 0)) return null;
  let room = k * S + n[closed];
  for (const [id, t] of Object.entries(targets)) room += (n[id] ?? t) - t;
  if (!(room > 0)) return null;
  const k2 = room / S;
  return { k: k2, w: Object.fromEntries(Object.entries(targets).map(([id, t]) => [id, w5(t / k2)])) };
}
// The room the weight panes share (Rr) and the terminals' weights (S) from two measures of one
// pane at two weights, with the panes at px the same at both: the line 1/px = a + b/w (weightLine).
// The room probe gives the first, at ROOM_WEIGHT, so it is nearly Rr; a weight near the pane's
// width gives the second, so S comes out to about 0.3% from whole px. null when they make no line.
export function rowSolve(p1, p2) {
  const line = weightLine(p1, p2);
  return line ? { Rr: 1 / line.a, S: line.b / line.a, line } : null;
}

// The column closed with the pair on weights: Herdr gives a closed pane's weight to the pane
// before it, so the Chat takes the column's room. The weight that keeps it at m beside the
// other weight panes (weights S): the row was k px a unit over S + wc + wp, so those panes and
// the column's old room are k S + p. null with no other weights known (S 0: the Chat is the
// one pane on a weight, and any weight fills the room).
export function pairAlone({ k, m, p, S }) {
  return k > 0 && m > 0 && S > 0 ? w5((m * S) / (k * S + p)) : null;
}
// The Pinned column's opening with the terminals' keep, as the Trajectory's fit takes it
// (trajFit): want is the column's width, room what the terminals have now, keep what they
// keep (TERM_KEEP each). The room comes from the terminals down to keep, then from the Chat
// down to PIN_MAIN_MIN, then from the column down to PIN_COL[0]. { chat, col }, or null when
// even that does not fit.
export function pinFit(chat, want, room, keep) {
  const f = trajFit(chat, want, room, keep);
  return f && f.traj >= Math.min(want, PIN_COL[0]) ? { chat: f.chat, col: f.traj } : null;
}

// The Pinned column that v (or the first pin) splits off a Threads pane: 40% of the pane
// and a step (PIN_STEP) more, 380 to 440 px (PIN_COL_WANT), so a compact row shows about 48
// characters of its prompt a line (the row's text is the column less PIN_ROW's 54 px of
// padding and badge); the owner found one step narrower too tight. A pane under 620 px gives
// the column less, down to 240 px (PIN_COL[0]), so that Threads keeps at least
// PIN_MAIN_MIN less a step if Herdr takes all the room from it: 373 px beside a 573 px pane. A pane from
// PIN_SPLIT_MIN (480 px, so a pane set to 500 that measures a pixel or two less still
// counts) gets the column; narrower, Pinned shows in the same pane. Herdr takes the column's
// room from the pane's neighbours as well as from Threads. A width the owner set with - and =
// (kept), up to 640 px with Threads at least PIN_MAIN_MIN, wins. Returns the column's
// width, or null.
export const PIN_COL = Object.freeze([240, 440]);
export const PIN_COL_WANT = 380;
export const PIN_MAIN_MIN = 240;
export const PIN_SPLIT_MIN = PIN_COL[0] + PIN_MAIN_MIN;
// The Trajectory pane's kept width (threads.trajWidth), as the next split asks for it from a
// Chat width wide: at least 200 px (columnResize's floor) and at most what leaves the Chat its
// PIN_MAIN_MIN. A width kept in a wide window is more than a narrow one has. Null when none
// is kept.
export function trajColumn(width, kept) {
  if (!(Number.isFinite(kept) && kept > 0)) return null;
  return Math.max(200, Math.min(Math.round(kept), Math.round(width) - PIN_MAIN_MIN));
}
// The Trajectory split's widths once the row's room is known, in Herdr px (frames included).
// chat: the Chat's px; want: what the split asks for (trajColumn); room: what the row has for
// the Trajectory and the panes that flex beside it (the terminals), measured with the new
// pane taking nearly all of it; keep: what those panes keep, TERM_KEEP each (settleTraj
// counts them). The room comes first from the other panes, down to keep; then from the Chat,
// down to PIN_MAIN_MIN; then from the Trajectory, down to TRAJ_MIN. Past that nothing more is
// taken: null, and the Trajectory shows in the Chat's pane instead. chat is the Chat's new
// px, the same when it gives nothing.
export const TERM_KEEP = 200;
export const TRAJ_MIN = 200;
// The Inspector opened with no Chat: the px it takes once its first width is known. Herdr's
// split gave it half the terminal's room (first, with its frame), so the two have twice that.
// It takes the kept width (want), as far as the terminal keeps TERM_KEEP. Null: it stays as
// it is, within 2 px of that already or with no room for both.
export function aloneColumn(first, want, keep = TERM_KEEP) {
  const room = 2 * Math.round(first) - keep;
  if (!(Number.isFinite(want) && want > 0) || room < TRAJ_MIN) return null;
  const px = Math.max(TRAJ_MIN, Math.min(Math.round(want), room));
  return Math.abs(px - first) <= 2 ? null : px;
}
export function trajFit(chat, want, room, keep = TERM_KEEP) {
  let need = want + keep - room;
  if (need <= 0) return { chat, traj: want };
  const give = Math.max(0, Math.min(need, chat - PIN_MAIN_MIN));
  need -= give;
  const traj = want - need;
  return traj >= Math.min(want, TRAJ_MIN) ? { chat: chat - give, traj } : null;
}
export function pinColumn(width, kept = null) {
  if (!(width >= PIN_SPLIT_MIN)) return null;
  const want = kept > 0 ? Math.round(kept) : Math.max(PIN_COL_WANT, Math.min(PIN_COL[1], Math.round(width * 0.4) + PIN_STEP));
  const room = Math.round(width) - PIN_MAIN_MIN + (kept > 0 ? 0 : PIN_STEP);
  return Math.max(PIN_COL[0], Math.min(want, room, kept > 0 ? 640 : PIN_COL[1]));
}

// A header button's width: a 24 px icon, or a labelled one (7 px padding a side, 12 px text).
export function headerButtonWidth(label) {
  return label ? 14 + Math.ceil(String(label).length * 6.6) + 2 : 24;
}

// ---- colour -----------------------------------------------------------------------------

function rgb(color) {
  const a = alpha(color, 1);
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(a ?? "");
  return m ? [1, 2, 3].map((i) => parseInt(m[i], 16)) : null;
}
// WCAG contrast ratio of two colours (alpha ignored), rounded to two decimals, or null when
// one does not parse.
export function contrast(a, b) {
  const r = ratio(a, b);
  return r == null ? null : Math.round(r * 100) / 100;
}
// The same ratio unrounded, for a threshold check: 4.495 is under 4.5.
export function ratio(a, b) {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return null;
  const lum = (c) => {
    const [r, g, bl] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}
// A search match's fill: the working colour at 32%, and for the selected turn's matches
// (strong) the strongest fill up to 60%, in 2% steps, that keeps the text on it (fg) at 4.5:1
// unrounded. bg is the opaque colour the match is drawn over: the selected row's fill where
// the row has one. Where even 32% does not reach 4.5:1, the selected match keeps 32%: never
// less contrast than the others.
export function matchFill(working, fg, bg, strong) {
  if (!strong) return alpha(working, 0.32);
  for (let a = 0.6; a > 0.32; a -= 0.02) {
    const c = ratio(fg, mix(bg, working, a));
    if (c == null) break;
    if (c >= 4.5) return alpha(working, Math.round(a * 100) / 100);
  }
  return alpha(working, 0.32);
}
// a mixed toward b by t (0..1), as #rrggbb.
export function mix(a, b, t) {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}
// The sender label colour: ansi5 where it reads at 4.5:1 on the background, else ansi5
// mixed toward the foreground until it does. A theme where nothing reaches 4.5:1 gets the
// candidate that reads best (never one worse than ansi5 itself).
export function labelColor(ansi5, fg, bg) {
  const c = contrast(ansi5, bg);
  if (c == null || c >= 4.5) return ansi5;
  let best = ansi5;
  let bestC = c;
  for (let t = 0.1; t <= 1.001; t += 0.1) {
    const m = t > 1 - 1e-9 ? fg : mix(ansi5, fg, t);
    const mc = contrast(m, bg) ?? 0;
    if (mc >= 4.5) return m;
    if (mc > bestC) { best = m; bestC = mc; }
  }
  return best;
}

// A colour with alpha drawn over an opaque background, as #rrggbb (themes give selected
// and hover as #rrggbbaa). An opaque colour comes back as #rrggbb.
export function over(color, bg) {
  const c = alpha(color, 1);
  const m = /^#[0-9a-f]{6}([0-9a-f]{2})$/i.exec(c ?? "");
  return m ? mix(bg, c.slice(0, 7), parseInt(m[1], 16) / 255) : color;
}

// The day band's fill. A dark theme uses its card fill (raised). A light theme's card fill
// sits too close to its background to catch the eye, so there the band is the background
// mixed toward the foreground until it stands BAND_LIGHT off the background, but no darker
// than the selected row's fill, so a turn still outweighs it. raised when it already stands
// that far off, or when a colour does not parse.
export const BAND_LIGHT = 1.15;
export function bandFill(t) {
  const lum = (c) => contrast(c, "#000000");
  const bg = lum(t?.background);
  const fg = lum(t?.foreground);
  if (bg == null || fg == null || bg <= fg) return t?.raised;
  const raised = contrast(t.raised, t.background) ?? 1;
  if (raised >= BAND_LIGHT) return t.raised;
  const sel = contrast(over(t.selected, t.background), t.background);
  const goal = sel != null && sel > raised ? Math.min(BAND_LIGHT, sel) : BAND_LIGHT;
  for (let k = 0.005; k <= 0.5; k += 0.005) {
    const m = mix(t.background, t.foreground, k);
    if ((contrast(m, t.background) ?? 1) >= goal) return m;
  }
  return t.raised;
}

// A toast's colours, from the theme's own. Themes give popover a step from the background
// too small to see (Herdr derives a dark one 6% toward white, about 1.2:1, and a light one as
// the background itself), so a toast in popover with the theme's border is lost on the list.
// fill: popover where it already stands TOAST.FILL off the background, else the background
// mixed toward the foreground until it does, never so far that the text on it (foreground)
// reads under TOAST.TEXT. edge and mark: the tone's colour (info accent, done ansi2, notice
// working, error blocked), mixed toward the foreground until the edge reads at TOAST.EDGE on
// the background and the mark (the icon) on the fill. A colour that does not parse: the old
// look (popover, the theme's border, a muted icon).
export const TOAST = Object.freeze({ FILL: 1.6, EDGE: 3, TEXT: 4.5 });
// plain is a surface with no level of its own (floatStyle): its edge is the theme's border.
export const TOAST_TONES = Object.freeze({ info: "accent", done: "ansi2", notice: "working", error: "blocked", plain: "border" });
// A toast's tone by the icon it shows, for the callers that give no tone.
export function toastTone(icon) {
  return icon === "circle-x" ? "error" : icon === "alert" ? "notice" : icon === "check" ? "done" : "info";
}
export function toastStyle(t, tone = "info") {
  const bg = over(t?.background, "#000000");
  const fg = t?.foreground;
  if (ratio(bg, fg) == null) return { fill: t?.popover ?? t?.raised, edge: t?.border, mark: t?.muted, ink: fg };
  const pop = over(t.popover ?? t.raised, bg);
  // The furthest fill the text still reads on: the background itself when no step does.
  let best = bg;
  let fill = (ratio(pop, bg) ?? 1) >= TOAST.FILL && (ratio(fg, pop) ?? 0) >= TOAST.TEXT ? pop : null;
  for (let k = 0.01; fill == null && k <= 0.6; k += 0.01) {
    const m = mix(bg, fg, k);
    if (ratio(fg, m) < TOAST.TEXT) break;
    best = m;
    if (ratio(m, bg) >= TOAST.FILL) fill = m;
  }
  fill ??= best;
  const hue = t?.[TOAST_TONES[tone] ?? TOAST_TONES.info] ?? t?.accent ?? fg;
  // The tone's colour as it reads on `on` at TOAST.EDGE, else stepped toward the foreground.
  const reads = (on) => {
    if (ratio(hue, on) == null) return fg;
    for (let k = 0; k < 1; k += 0.1) {
      const m = k ? mix(over(hue, on), fg, k) : over(hue, on);
      if (ratio(m, on) >= TOAST.EDGE) return m;
    }
    return fg;
  };
  return { fill, edge: reads(bg), mark: reads(fill), ink: fg };
}

// The other surfaces that float over the list with no level of their own (the Jump to latest
// pill, the rail's card, the ? sheet): a toast's colours in its plain tone, so the fill
// stands TOAST.FILL off the background and the edge is the theme's border, mixed toward the
// foreground until it reads at TOAST.EDGE. A lighter fill would cost the quiet text on it
// (muted, dim, the agent label, the accent of a pin) the contrast it had on the popover, so
// each is mixed toward the foreground until it reads on the fill as well as it did there.
// hover, the fill under the pointer, is never nearer the background than the fill at rest:
// the theme's hover over the fill where that stands further off the background, else the
// fill a step further toward the foreground (FLOAT_HOVER), each only while the text still
// reads at TOAST.TEXT on it, else the fill itself. A theme's own hover is set against its
// popover, and an opaque one would put the surface back near the background. A theme whose
// popover and border already stand out keeps them, and its other colours as they are.
export const FLOAT_HOVER = 0.08;
export function floatStyle(t) {
  const s = toastStyle(t, "plain");
  const bg = over(t?.background, "#000000");
  const was = over(t?.popover ?? t?.raised, bg);
  const keep = (c) => {
    const need = ratio(c, was);
    if (need == null || ratio(c, s.fill) == null || ratio(s.ink, s.fill) == null) return c;
    for (let k = 0; k < 1; k += 0.05) {
      const m = k ? mix(c, s.ink, k) : c;
      if (ratio(m, s.fill) >= need) return m;
    }
    return s.ink;
  };
  const off = ratio(s.fill, bg);
  const hover = [t?.hover ? over(t.hover, s.fill) : null, mix(s.fill, s.ink, FLOAT_HOVER)]
    .find((c) => off != null && ratio(c, bg) > off && ratio(s.ink, c) >= TOAST.TEXT) ?? s.fill;
  return {
    fill: s.fill, edge: s.edge, ink: s.ink, hover,
    muted: keep(t?.muted), dim: keep(t?.dim), accent: keep(t?.accent), label: keep(labelColor(t?.ansi5, t?.foreground, t?.background)),
  };
}

// The command name's colour in a row or card: muted, unless muted reads under 4.5:1 on
// the row's background or on the selected row's, then foreground.
// A command name's colour on the background its row shows (selected or not): muted where
// muted reads at 4.5:1 there, else foreground. Every installed theme's muted reads under
// 4.5:1 on its selected colour, so a selected row draws the name in foreground.
export function commandColor(t, selected = false) {
  const bg = selected && t?.selected ? t.selected : t?.background;
  const c = contrast(t?.muted, bg);
  return c == null || c < 4.5 ? t?.foreground : t.muted;
}

// The open card's caps labels (FINAL REPLY, LATEST UPDATE, YOU) and counts line: muted
// where it reads at 4.5:1 on the surface under it (the raised card, or the YOU block's
// background), else foreground. dim stays for dividers, separators and icons (D1).
export function cardLabelColor(t, bg = t?.raised) {
  const c = contrast(t?.muted, bg);
  return c == null || c < 4.5 ? t?.foreground : t.muted;
}

// ---- the open card ----------------------------------------------------------------------

// Height of the YOU block for a prompt (text already clipped as shown), at an inner card
// width: margin 8, padding 10 above and 10 below, the label, a gap, the text with one
// line of slack once it wraps, the Show all / Show less line, and 10 px below the block.
export function youHeight(text, innerW, { link = false, max = 420, line = 18, charW = 6.2 } = {}) {
  const per = Math.max(8, Math.floor((innerW - 20) / charW));
  const n = wrappedLines(text, per);
  const body = Math.min(max, (n + (n > 1 || (text ?? "").length > per * 0.8 ? 1 : 0)) * line);
  return 8 + 10 + 16 + 4 + body + 10 + (link ? 22 : 0) + 10;
}

// ---- bubble colours (settings.json bubbleColor and agentBubbleColor) ----
// A preset name or "#rrggbb". Every preset reads at 5:1 or more with white text. The
// defaults, slate and plum, are muted; blue and purple are the bright pair. "plain" is the
// theme's own look: the person's bubble is the text colour at 8% over the pane, an agent's
// bubble is outlined on the pane.
export const BUBBLES = Object.freeze({
  slate: "#47648F", plum: "#715C91", blue: "#2563EB", purple: "#7C3AED", teal: "#36706D",
  green: "#4A6E4F", amber: "#87643A", rose: "#8A5068", gray: "#5B6170", plain: null,
});

const BUBBLE_NAMES = new Set(Object.keys(BUBBLES));

// A setting's value as stored: a preset's name or "#RRGGBB", or null when it is neither.
export function bubbleValue(v) {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (BUBBLE_NAMES.has(s)) return s;
  if (/^#[0-9a-f]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((x) => x + x).join("")}`.toUpperCase();
  return null;
}

// The text colour on a fill: white or near-black, whichever reads better.
export function bubbleInk(fill) {
  return (contrast("#FFFFFF", fill) ?? 0) >= (contrast("#111111", fill) ?? 0) ? "#FFFFFF" : "#111111";
}

// How a bubble is drawn for a setting's value: { fill, ink, sub, bar, outline }. ink is the
// message's text colour, sub a quote's, bar a quote's bar. Plain (or a value that does not
// parse) takes the theme's colours: the person's bubble the text colour at 8%, an agent's
// bubble outlined, with the agent's prompt muted.
export function bubbleStyle(value, t, agent) {
  const v = bubbleValue(value);
  const hex = v == null ? null : v.startsWith("#") ? v : BUBBLES[v];
  if (!hex) {
    return agent
      ? { fill: t.background, ink: t.muted, sub: t.muted, bar: t.dim, outline: true }
      : { fill: alpha(t.foreground, 0.08), ink: t.foreground, sub: t.muted, bar: alpha(t.foreground, 0.28), outline: false };
  }
  const ink = bubbleInk(hex);
  return { fill: hex, ink, sub: alpha(ink, 0.78), bar: alpha(ink, 0.5), outline: false };
}

// ---- the opening (main.js openView) ----
// While a session is first read, and until its last screenful is measured, the pane shows what
// it knows of the session in place of rows. The lines, each on a row of its own from the first
// paint, so a figure arriving never moves another: the title; what is read of the total; the
// turns found; the agent and model; when it started and was last active (or "Working now",
// once the read is complete and its last turn is running); the time those span, idle gaps
// included; the counts so far; the newest typed prompt's head and its text. A line whose
// figure is not known yet is empty. Every figure is what the pane knows at that moment.
export const OPEN_ROWS = 9;
// Decimal megabytes, as a file listing shows them (fmtBytes too).
const OPEN_MB = 1e6;
const openN = (x) => x.toLocaleString();
const openMany = (x, w) => `${openN(x)} ${w}${x === 1 ? "" : "s"}`;
// The pane's own form for a time: the clock today, else the day and the clock.
export function openWhen(ts, now = Date.now()) {
  return dayKey(ts) === dayKey(now) ? fmtTime(ts) : `${dayLabel(ts, now)} ${fmtTime(ts)}`;
}
// "42s", "3h 05m" (as a turn's time is written), and "6d 6h" past a day.
export function fmtSpan(ms) {
  if (!(ms > 0)) return "";
  if (ms < 86400000) return fmtDuration(ms);
  const h = Math.floor(ms / 3600000);
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
// o: { offset, size, pct, units ("bytes", or "turns" for OpenCode's prompts), turns, loaded,
// agent, model, start, active, working, prompts, tools, tokens, pins, newest, now }.
export function openLines(o) {
  const prompts = o.units === "turns";
  // Under a MB, the sizes are fmtBytes' own ("5 KB", never "0.0 MB"), each with its unit.
  const kb = !prompts && fmtBytes(o.size).endsWith(" KB");
  const amount = (x) => (prompts ? openN(x) : kb ? fmtBytes(x) : (x / OPEN_MB).toFixed(1));
  const unit = prompts ? " prompts" : kb ? "" : " MB";
  const read = !(o.size > 0) ? "" : o.offset > 0 && o.pct != null ? `${amount(Math.min(o.offset, o.size))} of ${amount(o.size)}${unit} · ${o.pct}%` : `${amount(o.size)}${unit}`;
  // A turn is every row (agents' messages, task notifications, commands too); the prompts
  // below are only those a person typed, so the row says how many of its turns they are.
  const mine = o.prompts != null && o.prompts < (o.turns ?? 0) ? `, ${openN(o.prompts)} of them your prompts` : "";
  const turns = o.offset > 0 || o.loaded ? `${openMany(o.turns ?? 0, "turn")}${o.loaded ? "" : " so far"}${mine}` : "";
  const agent = [o.agent, o.model ? shortModel(o.model) : null].filter(Boolean).join(" · ");
  const active = o.loaded && o.working ? "Working now" : o.active ? `last active ${openWhen(o.active, o.now)}` : null;
  const when = [o.start ? `Started ${openWhen(o.start, o.now)}` : null, active].filter(Boolean).join(" · ");
  const spans = o.start && o.active && o.active > o.start ? `Spans ${fmtSpan(o.active - o.start)}` : "";
  const counts = [o.prompts != null ? openMany(o.prompts, "prompt") : null, o.tools != null ? openMany(o.tools, "tool call") : null,
    o.tokens != null ? `${fmtTokens(o.tokens)} tokens` : null, o.pins > 0 ? openMany(o.pins, "pin") : null].filter(Boolean);
  const head = o.newest ? `Newest prompt${o.newest.ts ? ` · ${openWhen(o.newest.ts, o.now)}` : ""}` : "";
  return ["Reading this session", read, turns, agent, when, spans, counts.length ? `So far: ${counts.join(" · ")}` : "", head, o.newest?.text ?? ""];
}
// The counts so far as the loading state shows them, in two rows: what happened (prompts,
// tool calls, pins), then the tokens and the share of the prompt read from cache, in the
// status line's forms. A count the session does not record is left out, never 0.
export function openCounts(o) {
  const done = [o.prompts != null ? openMany(o.prompts, "prompt") : null, o.tools != null ? openMany(o.tools, "tool call") : null, o.pins > 0 ? openMany(o.pins, "pin") : null].filter(Boolean);
  const tokens = o.tokens != null ? [`${fmtTokens(o.tokens)} tokens`, o.cachePct != null ? `cache ${fmtPct(o.cachePct)}` : null].filter(Boolean).join(" · ") : "";
  return [done.length ? `So far: ${done.join(" · ")}` : "", tokens];
}
// The newest prompt a person typed, by the rule that gives a turn the prompt bubble: their own
// sender, not a command line, with text. Plain text, its whitespace collapsed, and no more of it
// than NEWEST_MAX characters: the card shows two lines, and what a look found is kept as long as
// its session (budget.js lookOf). Null when none.
export const NEWEST_MAX = 2000;
export function newestPrompt(turns) {
  for (let i = (turns?.length ?? 0) - 1; i >= 0; i--) {
    const t = turns[i];
    if (t?.sender?.kind !== "you" || t.cmd) continue;
    const text = String(t.prompt ?? "").trimStart().slice(0, 4 * NEWEST_MAX).replace(/\s+/g, " ").slice(0, NEWEST_MAX)
      // Never half a character at the cut.
      .replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    if (text) return { text, ts: t.ts ?? null };
  }
  return null;
}
// A line split into its figures (true: a digit run, with its commas and point) and the rest,
// so each digit can take a cell of one width and a count does not wobble as it grows.
export function figRuns(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/(\d[\d,.]*\d|\d)|([^\d]+)/g)) out.push(m[1] ? [m[1], true] : [m[2], false]);
  return out;
}

// ---- pane names (Herdr 0.1.17 pane.rename) ----
// The name each Threads pane carries in Herdr's own pane header (Herdr 0.1.17 and later:
// the pane.rename command; panes()[i].name reads it back). Herdr keeps one name per pane
// with no record of who set it, so the mod remembers, per pane, the name it last wrote
// (shared("threads.paneNames")), and writes only while the pane is unnamed or still carries
// that name. A name a person gave (the pane menu's Rename), or a person's clear back to no
// name, is left alone from then on.

export const NAMES_KEY = "threads.paneNames";
// A session title longer than this is cut, with an ellipsis, in the Chat's name. Herdr's
// header also truncates the name at 260 px.
export const TITLE_MAX = 40;
// After a write, a read that still shows the name before it is taken for Herdr not having
// drawn the write yet, for this long; after it, for a person's change.
export const SETTLE_MS = 10000;

// Whether this Herdr has pane.rename: its own list of commands (Herdr 0.1.16 has the list,
// without the command). run() returns null to a mod, so a missing command cannot be seen from
// the call itself.
export function canRename(list) {
  return Array.isArray(list) && list.some((c) => c?.name === "pane.rename");
}

function cut(text, max) {
  const chars = Array.from(String(text).replace(/\s+/g, " ").trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

// The Pinned pane's name, with a pin: the one mark (the Trajectory and the Chat have none).
// Herdr's header draws the emoji in colour at its 12 px.
export const PINNED_NAME = "📌 Pinned";

// The name for a pane: PINNED_NAME, "Inspector", or the Chat's agent ("Claude Code"), with the
// session's title after it when there is one ("Claude Code · Fix the login form").
export function paneTitle({ view, agent, title } = {}) {
  if (view === "pinned") return PINNED_NAME;
  if (view === "trajectory") return "Inspector";
  if (view === "agents") return "Agents";
  const who = String(agent ?? "").trim() || "Threads";
  const what = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  return what ? `${who} · ${cut(what, TITLE_MAX)}` : who;
}

// One step: given the pane's name now (null when unnamed), what this mod remembers of it
// (undefined: nothing; { wrote, was, at }: it wrote `wrote` at `at` over `was`; { left: true }:
// a person's), the name wanted and the time, says what to write (null: nothing) and what to
// remember (undefined: no change).
export function nameStep(current, mark, want, at = Date.now()) {
  const cur = typeof current === "string" && current.trim() ? current.trim() : null;
  if (mark?.left) return { write: null, mark: undefined };
  if (!want) return { write: null, mark: undefined };
  if (!mark?.wrote) {
    if (cur == null) return { write: want, mark: { wrote: want, was: null, at } };
    // Named before the mod wrote anything: the person's, even when it matches the name wanted
    // (a Chat a person named "Claude Code" must not be retitled when the session's title comes).
    return { write: null, mark: { left: true } };
  }
  if (cur === mark.wrote) {
    if (want === mark.wrote) return { write: null, mark: undefined };
    return { write: want, mark: { wrote: want, was: cur, at } };
  }
  // Not drawn yet: the name from before the write, read back soon after it.
  if (cur === (mark.was ?? null) && at - (mark.at ?? 0) < SETTLE_MS) return { write: null, mark: undefined };
  return { write: null, mark: { left: true } };
}

// ---- mod commands (keys.json, Herdr's command palette) ----
// Herdr delivers "agent-threads.<name>" to every shown copy of the mod, so each copy asks
// whether it is the one to act: the focused Threads pane; with no Threads pane focused, the
// Chat that follows the focused terminal (the palette gives the keyboard back to the pane it
// was opened from, often the agent's own terminal); otherwise the only Threads pane, or the
// only Chat when the others are side panes. A focused Trajectory pane has no use for the
// Chat's views (TO_CHAT: Pinned, the search, the outline, agent messages), so those go to the
// Chat of its terminal. Pin and copy stay with the Trajectory, which leaves them alone: its
// selection is not the Chat's. The Trajectory shown in the Chat's own pane is not in
// trajByTerminal: there the Chat is the focused pane, and its command() sends the same views
// back to the Chat. A focused Pinned pane has no Trajectory of its own, so "trajectory" goes
// to the Chat of its terminal. panes is panes(), me this copy's pane, byTerminal
// shared("threads.byTerminal"), trajByTerminal shared("threads.trajByTerminal"),
// pinnedByTerminal shared("threads.pinnedByTerminal"), sideIds the Pinned and Trajectory
// panes, side whether this copy is one of them, name the command, agents shared(AGENTS_KEY).
export const TO_CHAT = new Set(["pinned", "filter", "outline", "agents"]);
// The mod's own commands that the command palette lists (mod.json).
export const IN_PALETTE = new Set(["filter", "latest", "outline", "agents", "focus", "copy", "pin", "keys", "settings"]);
// The Inspector's command is "inspector"; "trajectory", its name before, is the same command,
// so a keys.json entry written for it still works. commandName gives the name the mod acts on.
export function commandName(name) {
  const s = String(name ?? "");
  return s === "inspector" || s.startsWith("inspector:") ? `trajectory${s.slice("inspector".length)}` : s;
}
export function commandTaker({ panes, me, byTerminal, trajByTerminal, pinnedByTerminal, sideIds, side, name, agents = null }) {
  const threads = panes.filter((p) => p.mod === MOD);
  const focusedOne = threads.find((p) => p.focused);
  const base = commandName(name).split(":")[0];
  const sideOf = (map) => (focusedOne ? Object.entries(map ?? {}).find(([, v]) => v?.pane === focusedOne.pane)?.[0] : null);
  // One of the session's agents open in the Inspector's place is a chat: its own search and outline.
  const visit = base !== "pinned" && agents?.[sideOf(trajByTerminal)]?.agent;
  const chatOf = TO_CHAT.has(base) ? (visit ? null : sideOf(trajByTerminal)) : base === "trajectory" ? sideOf(pinnedByTerminal) : null;
  if (chatOf) {
    const owner = byTerminal?.[chatOf]?.pane;
    if (owner && owner !== focusedOne.pane && threads.some((p) => p.pane === owner)) return me?.pane === owner;
  }
  if (focusedOne) return me?.pane === focusedOne.pane;
  const term = panes.find((p) => p.focused && p.terminal);
  const named = term ? byTerminal?.[term.terminal]?.pane : null;
  // An entry whose pane has closed (the map keeps it until another Chat takes the terminal) is no Chat.
  const follows = named && threads.some((p) => p.pane === named && !sideIds.has(p.pane)) ? named : null;
  if (follows) return me?.pane === follows;
  // The Inspector alone beside the focused terminal, with no Chat: it takes the command.
  const alone = term ? trajByTerminal?.[term.terminal]?.pane : null;
  if (alone && threads.some((p) => p.pane === alone)) return me?.pane === alone;
  if (threads.length === 1 || !me) return true;
  const mains = threads.filter((p) => !sideIds.has(p.pane));
  return !side && mains.length === 1 && mains[0].pane === me.pane;
}

// ---- the keys that reach the mod from anywhere (Herdr's keys.json) ----
// Herdr reads keys from the person's own keys.json only: a mod cannot bring any, so the two
// below work once that file has them (./install.sh adds them; a copy from the herdr.dev
// listing has none until they are added). keys() (Herdr's every binding, as { section, keys,
// action }, an action with arguments as JSON text) says whether each is there.
// title: the command palette's entry for the same thing (mod.json), which needs no key.
// chord: the key this repo's keys.json gives it.
export const MOD_KEYS = [
  { id: "chat", title: "Open Chat", does: "Open the Chat", chord: "cmd-shift-t" },
  { id: "inspector", title: "Open Inspector", does: "Open or close the Inspector", chord: "cmd-alt-i" },
];
// Which of MOD_KEYS a binding's action is, or null. A key of the mod's own section
// ("mod:<name>") works only while the mod has the keyboard, so it is none of them.
export function modKeyOf({ section, action } = {}, name = MOD) {
  if (typeof action !== "string" || String(section ?? "").startsWith("mod:")) return null;
  let command = action;
  let args = {};
  if (action.startsWith("{")) {
    try { const o = JSON.parse(action); command = String(o?.command ?? ""); args = o?.args ?? {}; } catch { return null; }
  } else if (action.includes(":")) {
    const at = action.indexOf(":");
    command = action.slice(0, at);
    args = { name: action.slice(at + 1) };
  }
  if (command === "mod.open" && args?.name === name) return "chat";
  if (command === "pane.split" && args?.mod === name && args?.props?.open === "inspector") return "inspector";
  return null;
}
// A chord as the key sheet shows it: "cmd-alt-i" is "Cmd Opt I" on a Mac and "Super Alt I"
// elsewhere, where Herdr's cmd is the Super key.
export function chordLabel(chord, mac = true) {
  const words = { cmd: mac ? "Cmd" : "Super", alt: mac ? "Opt" : "Alt", ctrl: "Ctrl", shift: "Shift", fn: "Fn", escape: "Esc" };
  const one = (s) => {
    const parts = s === "-" ? ["-"] : s.endsWith("-") ? [...s.slice(0, -2).split("-"), "-"] : s.split("-");
    return parts.map((w) => words[w] ?? (w.length === 1 ? w.toUpperCase() : `${w[0].toUpperCase()}${w.slice(1)}`)).join(" ");
  };
  return String(chord ?? "").toLowerCase().split(" ").filter(Boolean).map(one).join(", ");
}
// Each of MOD_KEYS as it stands. list: keys(), or null on a Herdr with no keys(), where the
// mod cannot tell.
// keys: the chords bound to it, as the sheet's chips (none when it has none, or cannot tell).
// row: the sheet's row. hint: one line for the settings card when it is known to have no key.
export function modKeys(list, { name = MOD, mac = true } = {}) {
  const known = Array.isArray(list);
  return MOD_KEYS.map((k) => {
    const keys = known ? [...new Set(list.filter((b) => modKeyOf(b, name) === k.id).map((b) => chordLabel(b.keys, mac)))] : [];
    const palette = `"${k.title}" in the command palette`;
    if (keys.length) return { ...k, known, keys, row: k.does, hint: null };
    if (!known) return { ...k, known, keys: [chordLabel(k.chord, mac)], row: `${k.does}, or ${palette}`, hint: null };
    return { ...k, known, keys: [], row: `${k.does}: no key is set. Use ${palette}`, hint: `No key is set to ${k.does[0].toLowerCase()}${k.does.slice(1)}. Use ${palette}, or add the key to Herdr's keys.json.` };
  });
}

// ---- the pane opener (keys.json and the palette's "Open Inspector") ----
// A mod command needs a shown copy, and mod.open carries no argument, so the Inspector opens
// from anywhere as a pane: pane.split {direction: "right", mod, props: {open: "inspector"}},
// which Herdr runs on the focused pane and whose new pane it focuses. That pane's props name no
// terminal, so the copy works out which pane it is and what it was split from.
//
// openerSelf: this copy's pane. A pane no map names is fresh from the split: the focused one,
// or the only one. A pane threads.trajByTerminal names with alone is one this opener became
// before (Herdr restored it, or reloaded the mod): the focused one, or the only one when no
// fresh pane is listed, and in both cases only when no live copy holds it (held: the panes of
// the window's copies). With
// two or more and none focused it cannot tell them apart: null, and it asks again.
// want "pinned" (the palette's Open Pinned): the pane it became before is a Chat, the one
// threads.byTerminal names with opened.
export function openerSelf({ panes, focused, byTerminal, trajByTerminal, pinnedByTerminal, held = new Set(), want = "inspector" }) {
  const threads = panes.filter((p) => p.mod === MOD);
  const claimed = new Set([byTerminal, trajByTerminal, pinnedByTerminal].flatMap((m) => Object.values(m ?? {})).map((v) => v?.pane));
  const fresh = threads.filter((p) => !claimed.has(p.pane));
  const was = want === "pinned" ? Object.entries(byTerminal ?? {}).filter(([, v]) => v?.opened) : Object.entries(trajByTerminal ?? {}).filter(([, v]) => v?.alone);
  const kept = was.filter(([, v]) => threads.some((p) => p.pane === v.pane)).map(([terminal, v]) => ({ pane: v.pane, terminal }));
  if (fresh.some((p) => p.pane === focused)) return { pane: focused, terminal: null };
  const mine = kept.find((k) => k.pane === focused && !held.has(k.pane));
  if (mine) return mine;
  if (fresh.length === 1) return { pane: fresh[0].pane, terminal: null };
  const free = kept.filter((k) => !held.has(k.pane));
  return !fresh.length && kept.length === 1 && free.length === 1 ? free[0] : null;
}
// openerPlan: what the new pane (self) does. Herdr puts a split pane right after the pane it
// split, so the pane before it in its tab is where the person was: a terminal, or a Threads
// pane, whose terminal the maps give. With the terminal's Inspector open already: focus it
// ("focus", and the new pane closes). With its Chat open: the Chat opens the Inspector beside
// itself, as y does ("ask", through shared("threads.openAsk"), and the new pane closes). Otherwise the new pane is the Inspector,
// alone beside the terminal ("adopt"). With no terminal to go by: "none", and it closes.
// want "pinned": with the terminal's Chat open, the Chat is asked for its Pinned column, as v
// there ("ask"); otherwise the new pane is the terminal's Chat, which then opens the column
// ("chat").
export function openerPlan({ panes, self, byTerminal, trajByTerminal, pinnedByTerminal, want = "inspector" }) {
  const me = panes.find((p) => p.pane === self);
  const tab = panes.filter((p) => p.tab === me?.tab);
  const from = me ? tab[tab.indexOf(me) - 1] : null;
  if (!from) return { do: "none" };
  const named = (map) => Object.entries(map ?? {}).find(([, v]) => v?.pane === from.pane)?.[0] ?? null;
  const terminal = from.terminal ?? (from.mod === MOD ? named(byTerminal) ?? named(trajByTerminal) ?? named(pinnedByTerminal) : null);
  if (!terminal) return { do: "none" };
  const open = (map) => { const id = map?.[terminal]?.pane; return id && id !== self && panes.some((p) => p.pane === id && p.mod === MOD) ? id : null; };
  const chat = open(byTerminal);
  if (want === "pinned") return chat ? { do: "ask", terminal, pane: chat } : { do: "chat", terminal };
  const inspector = open(trajByTerminal);
  if (inspector) return { do: "focus", terminal, pane: inspector };
  if (chat) return { do: "ask", terminal, pane: chat };
  return { do: "adopt", terminal };
}
