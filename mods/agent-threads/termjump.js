// Finding a turn in the terminal's own history, so the t key can show it there (Herdr 0.1.19
// and later: terminalRows reads up to 128 rows of a terminal's view a call, panes()[i].scroll
// says where the view is, and terminal.scroll {lines} moves it). Nothing here calls Herdr: the
// pane hands in a reader, so the search runs the same under bun.
//
// A turn is found by its prompt: the terminal shows what was typed on a row that starts with
// the program's prompt mark ("> fix the test"). Claude Code 2.1.336 on the main screen was
// read in a real Herdr 0.1.20: "❯ " before the prompt's first row, two spaces before its other
// rows, the words wrapped by the program itself (so no row says it wraps onto the next), and
// a prompt of several lines drawn line for line. By default that version draws the full screen
// itself (the alternate screen): Herdr then reports no scroll and only the screen's own rows,
// and there is nothing to scroll (jumpTold says so). The search goes from the newest row back, since
// the turns people ask for are mostly recent, and a program that redrew its history leaves the
// newest copy lowest. A prompt typed more than once is told apart by how many later turns say
// the same: that many matches are passed over first.

// Herdr's cap on one terminalRows call.
export const ROWS_PER_READ = 128;
// The search's bounds: rows read in all (160 calls), its whole time from the key, and the time
// one slice may take before it gives the frame back.
export const MAX_READS = 160;
export const JUMP_MS = 1500;
export const JUMP_SLICE_MS = 6;
// A needle shorter than this is too common to trust without a prompt mark before it ("yes",
// "go on").
const SHORT = 8;
// The longest needle, in cells: enough to tell prompts apart, short enough to sit on one row.
const LONG = 48;
// How much of a prompt is looked at for its lines: a pasted log of any size costs no more.
const HEAD = 2000;
const HEAD_LINES = 20;
// How much of the rest of a long prompt is looked through for the needle (hiddenRepeat), and
// how many places it may stand there before the answer is taken as yes.
const TAIL = 64000;
const TAIL_HITS = 50;
// How far into a line of that rest the needle may start and still be the line's start, after a
// mark or an indent.
const NEAR = 200;
// The rows kept from where a slice stopped, to tell on the next slice whether the history moved.
const ANCHOR = 8;
// Rows that all read the same (blank ones) cannot tell whether the history moved, so a slice
// whose time is up reads on, at most this many more calls, for rows that differ.
const SAME_READS = 8;
// Marks a program draws before what was typed, and the edges of a box around it.
const MARK = /^[\s>❯›»▌▏│┃|]+/u;
const EDGE = /[\s│┃|]+$/u;

// The lines a session record puts around pasted text. The terminal draws the pasted lines and
// not these (seen in Claude Code 2.1.336: a prompt recorded as the tag, then "What stands out
// in this log?", shows as the row "❯ What stands out in this log?").
const PASTE_TAG = /^\s*<\/?pasted_content\b[^>]*>\s*$/;

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Whether a character takes two cells (CJK, Hangul, full-width forms, emoji), near enough to
// keep a needle inside one row.
const wide = (cp) => cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff)
  || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd));
// The start of `line` that fits `cap` cells, in characters.
function fits(line, cap) {
  let cells = 0;
  let i = 0;
  while (i < line.length) {
    const cp = line.codePointAt(i);
    cells += wide(cp) ? 2 : 1;
    if (cells > cap) break;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

// A row's text as it shows: each cell's text, an empty cell as a space.
export function rowText(row) {
  let out = "";
  for (const c of row?.cells ?? []) out += c?.text ? c.text : " ";
  return out;
}
// A row's width in cells: Herdr leaves out the second cell of a wide character.
export function rowCells(row) {
  let n = 0;
  for (const c of row?.cells ?? []) n += c?.wide ? 2 : 1;
  return n;
}

// A turn whose prompt was typed in the terminal, so the terminal shows it as written: a
// person's own, and one a sender rule names (core/turns.js ruleSender). A message another
// agent sent (hc, a peer, a schedule, the SDK) shows inside its wrapper, or not at all.
export const typed = (turn) => turn?.sender?.kind === "you" || turn?.sender?.rule != null;

// A prompt's lines as rows would show them: the first line with text, without any mark of its
// own (a quote starts "> "), and the lines after it. Only the prompt's first HEAD characters
// and HEAD_LINES lines are looked at.
function promptLines(prompt) {
  const p = String(prompt ?? "");
  let a = 0;
  while (a < p.length && p.charCodeAt(a) <= 32) a++;
  const lines = p.slice(a, a + HEAD).split("\n", HEAD_LINES);
  const read = a + lines.join("\n").length;
  let first = "";
  let i = 0;
  while (i < lines.length && !first) { const l = lines[i++]; if (!PASTE_TAG.test(l)) first = flat(l).replace(MARK, ""); }
  const rest = [];
  for (; i < lines.length; i++) { const l = flat(lines[i]); if (l && !PASTE_TAG.test(l)) rest.push(l); }
  return { first, rest, tail: read < p.length ? p.slice(read, read + TAIL) : "" };
}

// What to look for: the start of the prompt's first line with text, cut to what one row of
// `cols` cells holds beside the program's mark. A cut inside a word goes back to the word's
// start, since a program that wraps a long prompt breaks it between words. whole: the needle
// is that entire line, so the row has nothing after it.
export function needleOf(prompt, cols = 80) {
  const line = promptLines(prompt).first;
  if (!line) return null;
  const cap = Math.max(SHORT, Math.min(LONG, (Number(cols) || 80) - 8));
  const end = fits(line, cap);
  if (end >= line.length) return { text: line, whole: true };
  let text = line.slice(0, end);
  const sp = text.lastIndexOf(" ");
  if (line[end] !== " " && sp >= SHORT) text = text.slice(0, sp);
  return { text: text.trimEnd(), whole: false };
}

// Whether a row shows the prompt: the needle starts the row, after any prompt mark. A needle
// that is its whole line has to be the whole row, so a reply's "run the tests again once it
// is green" or a code line "continue;" is not taken for the prompt "run the tests" or
// "continue". A short one must also stand after a mark, so a reply's "yes" is not the prompt
// "yes". A longer one may stand after spaces alone, for a program that draws no mark.
export function rowShows(text, needle) {
  if (!needle?.text) return false;
  const row = flat(text);
  const body = row.replace(MARK, "");
  if (needle.text.length < SHORT && body.length === row.length) return false;
  return needle.whole ? body.replace(EDGE, "") === needle.text : body.startsWith(needle.text);
}

// How many rows newer than this turn's prompt row would match too: the matches to pass over,
// coming from the newest row. Those are the lines of the later typed prompts (the first after
// the program's mark, the others indented), and the lines of this turn's own prompt (`own`)
// under its first.
export function laterRepeats(later, needle, own = null) {
  let n = 0;
  const under = (rest) => { for (const l of rest) if (rowShows(`  ${l}`, needle)) n++; };
  if (own != null) under(promptLines(own).rest);
  for (const t of later ?? []) {
    if (!typed(t)) continue;
    const { first, rest } = promptLines(t.prompt);
    if (first && rowShows(`> ${first}`, needle)) n++;
    under(rest);
  }
  return n;
}

// Whether a later typed prompt (or this turn's own, `own`) may show the needle on a row that
// laterRepeats did not count, because the line is past the part of the prompt it reads. The
// count of matches to pass over is then not known, so the pane leaves the terminal where it is
// rather than land on that line. Only the TAIL characters after the part read are looked
// through, and a needle that stands there more than TAIL_HITS times is taken as showing.
export function hiddenRepeat(later, needle, own = null) {
  if (!needle?.text) return false;
  const inTail = (tail) => {
    let hits = 0;
    for (let i = tail.indexOf(needle.text); i >= 0;) {
      if (++hits > TAIL_HITS) return true;
      // Each line is looked at once, and only its start: the needle starts a row or is not one.
      const a = tail.lastIndexOf("\n", i) + 1;
      const b = tail.indexOf("\n", i);
      const end = b < 0 ? tail.length : b;
      if (i - a <= NEAR && rowShows(`  ${tail.slice(a, Math.min(end, i + 400))}`, needle)) return true;
      i = tail.indexOf(needle.text, end);
    }
    return false;
  };
  if (own != null && inTail(promptLines(own).tail)) return true;
  for (const t of later ?? []) if (typed(t) && inTail(promptLines(t.prompt).tail)) return true;
  return false;
}

// A search from row `total` (one past the newest) back to the oldest kept row.
export function newSearch(needle, skip, total) {
  return { needle, skip: Math.max(0, skip | 0), hi: Math.max(0, Math.floor(Number(total) || 0)), reads: 0, row: null, done: false, why: null, anchor: null };
}

// One slice: reads back from where the last one stopped until the row is found, the history
// is used up, the reads run out, or `spent()` says the slice has had its time. read(from,
// count) answers Herdr's terminalRows shape, or null when the terminal has no view.
// Afterwards s.done says the search is over, with s.row the row found (or null and s.why:
// "none", "bound", "view" or "moved").
// Row numbers hold only while the history does: once it is full, new output drops the oldest
// rows and every number moves down. So a slice that stops keeps the rows it stopped at, and
// the next one reads them again first. When they differ the search ends as "moved", since the
// rows already passed can no longer be counted. Rows that all read the same would look
// unmoved after any move, so a slice does not stop on them: it reads on (SAME_READS calls at
// most) until the rows it stops at differ.
export function searchSlice(s, read, spent = () => false) {
  if (!s.done && s.anchor) {
    let got = null;
    try { got = read(s.hi, s.anchor.length); } catch { got = null; }
    s.reads++;
    if (!got || !Array.isArray(got.rows)) { s.done = true; s.why = "view"; }
    else if (got.rows.length < s.anchor.length || s.anchor.some((t, i) => rowText(got.rows[i]) !== t)) { s.done = true; s.why = "moved"; }
    s.anchor = null;
  }
  let over = 0;
  while (!s.done) {
    if (s.hi <= 0) { s.done = true; s.why = "none"; break; }
    if (s.reads >= MAX_READS) { s.done = true; s.why = "bound"; break; }
    const from = Math.max(0, s.hi - ROWS_PER_READ);
    let got = null;
    try { got = read(from, s.hi - from); } catch { got = null; }
    s.reads++;
    if (!got || !Array.isArray(got.rows)) { s.done = true; s.why = "view"; break; }
    for (let i = got.rows.length - 1; i >= 0; i--) {
      if (!rowShows(rowText(got.rows[i]), s.needle)) continue;
      if (s.skip > 0) { s.skip--; continue; }
      s.row = from + i;
      s.done = true;
      return s;
    }
    s.hi = from;
    if (from > 0 && (over > 0 || spent())) {
      const anchor = got.rows.slice(0, ANCHOR).map(rowText);
      if (new Set(anchor).size > 1 || over >= SAME_READS) { s.anchor = anchor; break; }
      over++;
    }
  }
  return s;
}

// Herdr's reader, or null on a Herdr without one (before 0.1.19).
export function rowReader(ns) {
  let f = null;
  try { f = ns?.terminalRows; } catch { f = null; }
  return typeof f === "function" ? f : null;
}

// Whether a pane's scroll report can be used: Herdr 0.1.19 and later give it for a terminal's
// main screen. It is null on the alternate screen, and absent on an older Herdr.
export function scrollOf(pane) {
  const s = pane?.scroll;
  if (!s || typeof s !== "object") return null;
  const ok = [s.total, s.offset, s.len].every((x) => Number.isFinite(x) && x >= 0);
  return ok ? s : null;
}

// The lines to move the view by (negative goes up) so that `row` shows one row under the
// view's top, or as near as the history's end allows. 0: it is there already.
export function linesTo(row, scroll) {
  const last = Math.max(0, scroll.total - scroll.len);
  const want = Math.max(0, Math.min(last, row - 1));
  return want - scroll.offset;
}

// What the toast says after "Focused t4 · Claude Code · " when the terminal was not scrolled to
// turn `n` (its number in the whole session, or null while that is not known), by the reason
// showTurn() notes; null where the focus alone is all there is to say (the newest turn, a Herdr
// before 0.1.19). `total` is the rows the terminal's history held, grouped by hand: Herdr's
// JavaScript has no locale formatting (seen in 0.1.20).
export function jumpTold(why, n, total = null) {
  const rows = Number.isFinite(total) ? `the ${String(Math.max(0, Math.floor(total))).replace(/\B(?=(\d{3})+$)/g, ",")} rows of history the terminal keeps` : "its history";
  const it = n == null ? "this turn" : `#${n}`;
  return {
    screen: `the program draws the full screen itself, so there is no history to scroll to ${it}`,
    none: `${it} is not in ${rows}`,
    bound: `${it} is further back than Threads looks`,
    moved: "its history moved, press t again",
    unsure: `${it} cannot be told from a later prompt`,
    sender: `${it} was not typed in the terminal, so it has no row there`,
    prompt: `${it} has no text to look for`,
    view: "its rows could not be read",
  }[why] ?? null;
}
// How long such a toast stays: longer than a plain one, since it is a sentence.
export const TOLD_MS = 3500;
