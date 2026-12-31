// agent-threads: what the Trajectory's rows and detail say about a call, as data. Pure
// JavaScript with no Herdr imports, tested under bun (test/detail.test.js); main.js draws what
// this returns.
import { fmtTokens } from "./core/turns.js";
import { FOLD, WIN_ROWS, OUT_CAP, chars, firstRows } from "./pages.js";

// The most characters of a folder's name a row shows, its "…" among them. A list 390 px wide has
// 33 columns for a Bash row's words: 12 for the folder and a gap leave the command 20, and 13
// beside the longest status ("no result"), so the command keeps the larger share.
export const CD_NAME_MAX = 12;

// The narrowest list whose rows name the folder. Under it the command would have fewer columns
// than the name (12 each at about 325 px), so it stands alone.
export const CD_LIST_MIN = 330;
// Whether a list w px wide has the name, its width rounded as the pane's other widths are.
export const cdNamed = (w) => Math.round(w) >= CD_LIST_MIN;

// A leading "cd <folder> &&" or "cd <folder>;". The folder is one plain word, or whole inside
// quotes; what the shell would work out (a variable, a command, a pattern, an escape) is none.
// A word that starts with # is a comment: neither the folder nor the command after it.
const CD = /^cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s"'$`\\&;|<>()*?[\]{}!#][^\s"'$`\\&;|<>()*?[\]{}!]*))\s*(?:&&|;)\s*(?=[^\s&;|#])/;

const parts = (path) => String(path).split("/").filter((x) => x && x !== ".");
const abs = (path) => `/${parts(path).join("/")}`;

// A shell call's words for its row: { dir, text }. A cd to the session's own folder (own) is
// left out. A cd to another folder is that folder's last name (dir), the home folder itself "~",
// and dir is null in a list whose width (listW) is under CD_LIST_MIN.
// A relative folder is never own: where the shell stood is not known. A cd whose folder is not
// plain, that goes up ("..") or back ("-"), or that has no command after it, is left in the
// text as it is. text is one line, as the row holds it (ledger.js), up to the 120 characters
// the reader keeps.
export function cdRow(text, own, home, listW = Infinity) {
  const s = String(text ?? "");
  const m = s.startsWith("cd ") ? CD.exec(s) : null;
  if (!m) return { dir: null, text: s };
  const as = { dir: null, text: s };
  let path = m[1] ?? m[2] ?? m[3];
  const bare = m[3] != null;
  const rest = s.slice(m[0].length);
  const out = (name) => ({ dir: cdNamed(listW) ? name : null, text: rest });
  if (path.startsWith("-")) return as;
  if (bare && path.startsWith("~")) {
    if (path !== "~" && path[1] !== "/") return as;
    if (path === "~" && !home) return out("~");
    if (home) path = `${home}/${path.slice(1)}`;
  }
  const names = parts(path);
  if (names.includes("..") || (!names.length && !path.startsWith("/"))) return as;
  if (path.startsWith("/")) {
    const full = abs(path);
    if (own && full === abs(own)) return { dir: null, text: rest };
    if (home && full === abs(home)) return out("~");
  }
  const name = [...(names.at(-1) ?? "/")];
  return out(name.length > CD_NAME_MAX ? `${name.slice(0, CD_NAME_MAX - 1).join("")}…` : name.join(""));
}

// The tooltip of a row whose cd goes to another folder, at every width: the command as the
// reader keeps it (its first 120 characters, a run of spaces as one), since the row may leave
// the name out, cut it, or show a long path's last name alone. null for any other row: a cd to
// the session's own folder is left out because it is the session's, and one that is not plain
// is in the row as it is.
export function cdTip(text, own, home) {
  return cdRow(text, own, home).dir ? String(text) : null;
}

// ---- a call's row: its input, an arrow and the start of its result ----
// The row's words are fitted to the columns the row has for them (rowCols), worked out from the
// list's width: the input takes its room first and shows whole when it fits; the result has the
// rest, up to the duration column. A 12 px monospace character is ROW_CH px wide, so a 600 px list
// (the detail under it, or a pane beside a terminal) has 47 columns for a Bash row's words after
// the start, the mark, the duration and the bar, and the list beside the detail in a 1,000 px pane
// (700 px) has 61.
export const ROW_CH = 7.2;
// The fewest columns a cut result is shown in, its "…" among them; a shorter result that fits
// whole shows in fewer ("ok"). With less room the row has no arrow.
export const ROW_RESULT_MIN = 8;
// The row's fixed parts, in px: its padding, the mark and its gap, the duration and its gap, the
// start and its gap, the bar and its gap, and the gap after the tool's name (main.js ledgerRow).
const ROW_FIXED = 20 + 16 + 8 + 52 + 8;
// The start is 40 px wide, or the list's own width for it where a turn ran an hour or more
// (cols.startW, ledger.js startCol).
const ROW_START_W = 40;
const ROW_BAR = 64 + 8;
// The columns a call's row has for its words in a list listW px wide: cols is the list's columns
// (ledgerCols), tool the tool's name, dir a cd's folder before the words, status the state text
// after them (11.5 px, proportional). Infinity for a width not known.
export function rowCols(listW, cols = {}, tool = "", dir = "", status = "") {
  if (!Number.isFinite(listW)) return Infinity;
  let px = listW - ROW_FIXED - (cols.start ? (cols.startW ?? ROW_START_W) + 8 : 0) - (cols.bar ? ROW_BAR : 0);
  px -= [...String(tool ?? "")].length * ROW_CH + 6;
  if (dir) px -= [...dir].length * ROW_CH + 6;
  // A mark wider than the 16 px icon square (the kind's word from 900 px, ledger.js rowMark).
  if (cols.markW > 16) px -= cols.markW - 16;
  if (status) px -= Math.ceil([...status].length * 11.5 * 0.62) + 8;
  return Math.max(0, Math.floor(px / ROW_CH + 1e-6));
}
// The tool's name as its row shows it: whole where the row has the columns for it, else its start
// and a "…" in the columns the row has, so the name never runs past the row's edge and under its
// time. The room is the row's whole room for words (rowCols with no name), one column at least.
// A width not known shows the name whole.
export function rowTool(tool, listW, cols = {}, status = "") {
  const name = String(tool ?? "");
  const n = rowCols(listW, cols, "", "", status);
  const a = [...name];
  return a.length <= n ? name : `${a.slice(0, Math.max(1, n) - 1).join("")}…`;
}
// A path is one word with a "/" in it. Cut, it keeps its end, from a "/" on where that fits
// ("…/src/cart/totals.ts"; never inside a link's "//"), else its last characters; any other text
// keeps its start.
const isPath = (s) => s.includes("/") && !/\s/.test(s);
function cutTo(s, n) {
  const a = [...s];
  if (a.length <= n) return s;
  if (n <= 1) return n === 1 ? "…" : "";
  if (!isPath(s)) return `${a.slice(0, n - 1).join("").trimEnd()}…`;
  for (let k = 1; k < a.length; k++) {
    if (a[k] !== "/" || a[k - 1] === "/" || a[k + 1] === "/") continue;
    if (a.length - k <= n - 1) return `…${a.slice(k).join("")}`;
  }
  return `…${a.slice(a.length - (n - 1)).join("")}`;
}
// The row's words in cols columns: the input (one line, as the row holds it), then " → " and the
// result's first line with words in it (a letter or a digit: a bare "…" is none), in the columns
// the input leaves. The arrow shows only with
// some result text: with no result, an empty one, or less room than ROW_RESULT_MIN for one that
// does not fit whole, the input stands alone, cut to the columns where it has to be.
export function rowWords(input, out, cols = Infinity) {
  const head = String(out ?? "").slice(0, 2000).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find((l) => /[\p{L}\p{N}]/u.test(l));
  const text = String(input ?? "");
  if (head) {
    const rest = cols - [...text].length - (text ? 3 : 2);
    if (rest >= Math.min([...head].length, ROW_RESULT_MIN)) return `${text ? `${text} ` : ""}→ ${cutTo(head, rest)}`;
  }
  return cutTo(text, cols);
}

// ---- a call's Input and Output in the detail (slice 2) ----
// What the detail shows of a text until its pages are in hand (pages.js), made once when the
// read lands and kept with the call's entry, never in a draw: its first DETAIL_LINES rows. A
// row is a source line, and a line over DETAIL_LINE_CHARS characters goes on in the next rows,
// so no measure is needed and no row costs more than that to lay out. A text with more rows, or
// one the reader kept only the start of, is cut here, and the pane then reads and draws it in
// pages (main.js pageTick).
export const DETAIL_LINES = WIN_ROWS;
export const DETAIL_LINE_CHARS = FOLD;
// The detail body's line, in px: Herdr's line height is 1.618 of the text size (12 px), rounded,
// whatever the font.
export const DETAIL_LINE_H = 19;
// The padding over and under the body's text, both together.
export const DETAIL_PAD_H = 16;
// The heading (34), the tab row (32) and the button line (35).
export const DETAIL_CHROME_H = 34 + 32 + 35;

// { text, shown, total, cut, mid }: the text to draw, how many whole source lines it holds, how
// many the whole text has (lines, when the reader counted more than it kept), whether any is
// left out, and whether it stops inside a line. more: the reader kept only the text's start.
export function cutText(text, lines = 0, more = false) {
  return firstRows(text, lines, more);
}

// A read call's texts for the detail, made once from its cache entry (main.js callEntry) when
// the read lands: the input (the whole one from calls.sh --detail, else the 400-character
// summary, which summary says), the result, and for a shell call the command for the "$" line.
export function callView(c, shell = false) {
  if (!c) return null;
  const whole = typeof c.whole === "string" ? c.whole : null;
  const input = whole ?? (c.input != null ? String(c.input) : null);
  // The whole input's length past what calls.sh printed (16,384 characters), else null.
  const inputOf = whole != null && Number(c.wholeLen) > chars(whole) ? Number(c.wholeLen) : null;
  // calls.sh keeps a result's first OUT_CAP characters. A result that long may have more, which
  // its pages settle (the output viewer, which has no pages, goes by outWhole).
  const outMore = c.out != null && outLong(c.out);
  return {
    input: input != null ? cutText(input, 0, inputOf != null) : null,
    summary: whole == null && input != null,
    inputOf,
    outMore,
    result: c.out != null ? cutText(c.out, c.lines, outMore) : null,
    command: shell && input != null ? input.replace(/\s+/g, " ").trim() : null,
  };
}

// The tab buttons' words: Input, and Output with the result's whole line count once known. The
// second tab's key stays "result" (dtab, the ids, the debug report): only its name changed.
export function tabLabels(view) {
  const n = view?.result?.total;
  return { input: "Input", result: n ? `Output ${n}` : "Output" };
}
// The tab after or before tab among tabs, round the ends.
export const DETAIL_TABS = ["input", "result"];
export function stepTab(tab, d, tabs = DETAIL_TABS) {
  const i = Math.max(0, tabs.indexOf(tab));
  return tabs[(i + d + tabs.length) % tabs.length];
}

// ---- the tabs of each kind of row ----
// A row's detail has tabs by its kind: "turn", a turn's heading; "model", a text the model
// wrote (a text between calls, or the reply); "call", a call the detail reads (read: the pane
// has a read for it, main.js detailWant). Any other row (a prompt, a notice, an interrupted
// mark, a count of calls not kept, a call of an agent whose calls are not read) has none.
export function tabKind(r, read = false) {
  if (r?.kind === "trh") return "turn";
  if (r?.kind !== "tr") return null;
  if (r.lk === "text" || r.lk === "reply") return "model";
  return r.call && read ? "call" : null;
}
// Each kind's first tab, the one that shows what the detail showed before it had tabs, and the
// one a kind opens on (a call opens on its output).
export const TAB_FIRST = Object.freeze({ turn: "turn", model: "message", call: "summary" });
// The tabs' words, but for Output's, which counts its lines (tabLabels).
export const TAB_NAMES = Object.freeze({ turn: "Turn", message: "Message", input: "Input", result: "Output", usage: "Usage", timing: "Timing", thinking: "Thinking", steps: "Steps", summary: "Summary", schema: "Schema" });
// A kind's tabs in order. has.usage: the row's session has token counts; without them (Cursor
// records none) there is no Usage tab. A call has no tokens of its own in any session file,
// so a call has none either. Timing is on a heading and on a call: a text the model wrote keeps
// its start on its row and has no Timing tab.
// Summary, first on a call, is the start of its other tabs on one page (summary.js).
// has.steps: the call started a subagent whose own transcript the session names (core/steps.js
// keepsSteps); then it has Steps, after Output.
// has.schema: the session keeps its tools' definitions (core/toolschema.sh); then a call has
// Schema, before Timing.
// has.thinking: the row's session is one whose agent has the tab (core/thinking.js
// showsThinking); then a text the model wrote and a call have Thinking, read when it is picked.
export function rowTabs(kind, has = {}) {
  if (kind === "turn") return ["turn", ...(has.usage ? ["usage"] : []), "timing"];
  if (kind === "model") return ["message", ...(has.usage ? ["usage"] : []), ...(has.thinking ? ["thinking"] : [])];
  if (kind === "call") return ["summary", ...DETAIL_TABS, ...(has.steps ? ["steps"] : []), ...(has.schema ? ["schema"] : []), "timing", ...(has.thinking ? ["thinking"] : [])];
  return [];
}
// How a tabs line of a detail w px wide draws the names in labels, one row always: { size, px, gap,
// shown, rest }. shown and rest are places in labels: those with a button on the line, and those in
// the menu at its end. The usual look where all fit, by their characters at 0.56 of the size; then
// closer and a little smaller; then the first that fit, the tab at place on always one of them.
// more: the px the detail's own buttons take at the line's end.
const TAB_LOOKS = [{ size: 12, px: 8, gap: 6 }, { size: 11.5, px: 5, gap: 3 }];
export const TAB_MENU_W = 24;
export function tabFit(labels, w, on = 0, more = 0) {
  const all = labels.map((_, i) => i);
  const need = (at, k) => at.reduce((n, i) => n + String(labels[i]).length * k.size * 0.56 + 2 * k.px + k.gap, 0);
  const room = w - 20 - more;
  const look = TAB_LOOKS.find((k) => need(all, k) <= room);
  if (look) return { ...look, shown: all, rest: [] };
  const k = TAB_LOOKS[1];
  const take = (n) => (on < n ? all.slice(0, n) : [...all.slice(0, n - 1), on]);
  let n = labels.length - 1;
  while (n > 1 && need(take(n), k) > room - TAB_MENU_W) n--;
  const shown = take(n);
  return { ...k, shown, rest: all.filter((i) => !shown.includes(i)) };
}
// Whether a tab is one tabview.js draws whole (a sheet of figures from core/usage.js or
// core/timing.js, the step's thinking, or the tool's definition), not a text of the row's own.
export const sheetTab = (tab) => tab === "usage" || tab === "timing" || tab === "thinking" || tab === "steps" || tab === "summary" || tab === "schema";
// How many characters of a step's thinking the tab draws at first; Show more takes four times
// as many.
export const THINK_PAGE = 24000;
// The px a call's tabs past Input and Output take on the tabs line, each 16 px, its characters
// at 0.62 of 12 px and a gap of 6: what detailButtons needs to know the buttons' words still fit.
export function tabsExtra(tabs) {
  return tabs.filter((k) => !DETAIL_TABS.includes(k)).reduce((n, k) => n + 16 + Math.ceil(String(TAB_NAMES[k] ?? k).length * 12 * 0.62) + 6, 0);
}
// The tab shown: the one picked for this kind of row where this row has it, else the kind's
// opening tab. A pick this row lacks is kept for the next row that has it.
export function tabNow(tabs, picked, first) {
  return tabs.includes(picked) ? picked : tabs.includes(first) ? first : tabs[0] ?? null;
}

// The fewest lines of text the body may have under the tabs with a button line below it, and the
// narrowest detail whose tabs line has room for the buttons' words after the two tabs: 20 px of
// padding, four gaps of 6, and Input, "Output 123456", Copy and Viewer, each 16 px and its
// characters at 0.62 of 12 px.
export const DETAIL_BODY_MIN = 8;
export const DETAIL_WORDS_MIN = 317;
// The narrowest detail whose heading has the call's time and start beside its title.
export const DETAIL_FIGS_MIN = 340;
// Where a detail h px tall and w px wide has its buttons: "line", their own line under the body;
// where that would leave the body under DETAIL_BODY_MIN lines, "words" or (too narrow for them)
// "icons" at the right end of the tabs line. h is the pane's doing alone (main.js detailH), so
// where the buttons are never changes what decides it.
// extra: the px the tabs past Input and Output take there (tabsExtra).
export function detailButtons(h, w, extra = 0) {
  if (h - DETAIL_CHROME_H - DETAIL_PAD_H >= DETAIL_BODY_MIN * DETAIL_LINE_H) return "line";
  return w >= DETAIL_WORDS_MIN + extra ? "words" : "icons";
}

// The px Copy and Viewer take on the tabs line, by where the detail has them: their words
// ("Copying…" the wider), or two icons.
export const BUTTONS_W = Object.freeze({ line: 0, words: 148, icons: 60 });

// How many lines the Output tab's "$" line may take: two, or one where the body under the tabs
// (the detail's height less its heading, tabs and padding, and its button line where it has one)
// holds fewer than six lines.
export function dollarRows(detailH) {
  const chrome = detailButtons(detailH, 0) === "line" ? DETAIL_CHROME_H : DETAIL_CHROME_H - 35;
  return detailH - chrome - DETAIL_PAD_H < 6 * DETAIL_LINE_H ? 1 : 2;
}
// The "$" line: "$ " and the command, held to rows lines of a body w px wide (about 7.2 px a
// mono character at 12 px), with a "…" where it is cut. The whole command is on the Input tab.
export function dollarText(cmd, w, rows) {
  const per = Math.max(8, Math.floor((w - 24) / 7.2));
  const room = per * rows - 2;
  const c = String(cmd ?? "");
  return `$ ${c.length > room ? `${c.slice(0, Math.max(0, room - 1))}…` : c}`;
}

// Whether a result is as long as the first read keeps, so it may go on past it.
const outLong = (out) => String(out).length >= OUT_CAP && chars(String(out)) >= OUT_CAP;
// What a tab's body says while it has no text to show, from the entry's state and the row's:
// "Reading…" (no entry yet, or a read under way), "Could not read this call" (the read failed,
// or found nothing for a call that ended), "No result yet" (a call with no result in the
// transcript yet), "No output" (an empty result). null when there is text to show. held: the
// call's own read waits for another call's (detailTick), which is a read under way too.
export function bodyState(c, tab, { open = false, held = false } = {}) {
  const wait = held || c?.st === "wait";
  if (!c || (wait && c.out == null && c.input == null)) return "Reading…";
  if (c.st === "err") return "Could not read this call";
  if (tab === "input") return c.whole != null || c.input != null ? null : wait || (c.st === "ok" && c.miss === "due") ? "Reading…" : typeof c.miss === "number" ? "Could not read this call" : "No input recorded";
  if (c.out == null) return wait ? "Reading…" : open || c.st === "ok" ? "No result yet" : "Could not read this call";
  // A result as long as the first read keeps (OUT_CAP) may have more than its white space:
  // its pages show what it has (callView outMore).
  return String(c.out).trim() || outLong(c.out) ? null : "No output";
}

// The heading line's figures from the detail's fields (ledger.js detailOf): how long the call
// took, and when it started in the turn. A figure the transcript does not have is left out.
export function callHead(fields) {
  const f = new Map(fields ?? []);
  const took = f.get("Took");
  const started = String(f.get("Started") ?? "").replace(/ into the turn$/, "");
  const t = !took || took === "not recorded" ? null : took === "still running" ? took : `took ${took}`;
  return [t, /^\d/.test(started) ? `at ${started}` : null].filter(Boolean);
}

// What the pane's own read of a call says of it (main.js calls, from calls.sh), for the detail of
// a row whose reader knows no more than the call's name (OpenCode, Antigravity): whether it failed
// or ran well (neither where the session does not say), and how long it took in ms, or null.
// null for a call that is not read, or has no result yet; pending while it is being read.
export function callRead(c) {
  if (c?.out == null) return c?.st === "wait" ? { failed: false, good: false, ms: null, pending: true } : null;
  const ms = Number.isFinite(c.ms) ? c.ms : Date.parse(c.outTs ?? "") - Date.parse(c.inTs ?? "");
  return { failed: c.err === true, good: c.good === true, ms: ms >= 0 ? ms : null };
}

// The call's state that Output says first, as one line: that its turn was interrupted, and its
// subagent's recorded state. null where there is neither. r is the row (ledger.js).
export function callState(r) {
  const sub = r?.sub?.state ? [`Subagent ${r.sub.state}`, r.sub.tokens ? `${fmtTokens(r.sub.tokens)} tok` : null] : [];
  return [r?.interrupted ? "The turn was interrupted" : null, ...sub].filter(Boolean).join(" · ") || null;
}

// Whether the heading of a detail w px wide cuts the title, by the widest font's estimate (0.62 of
// the size a character): the padding (24), the tag (12 and its characters), the figures, the close
// button (24) and a gap of 8 before all but the first take the rest.
export function titleCut(title, tag, figs, w) {
  const text = (s, px) => String(s ?? "").length * px * 0.62;
  const rest = figs.reduce((n, x) => n + 8 + text(x, 11.5), 24 + 12 + text(tag, 11) + 8 + 8 + 24);
  return text(title, 12.5) > w - rest;
}
