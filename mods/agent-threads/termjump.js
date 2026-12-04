// Finding a turn in the terminal's own history, so the t key can show it there (Herdr 0.1.19
// and later: terminalRows reads up to 128 rows of a terminal's view a call, panes()[i].scroll
// says where the view is, and terminal.scroll {lines} moves it). Nothing here calls Herdr: the
// pane hands in a reader, so the search runs the same under bun.
//
// A turn is found by its prompt: the terminal shows what was typed on a row that starts with
// the program's prompt mark ("> fix the test"). The search goes from the newest row back, since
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
// A needle shorter than this is too common to trust at the start of any row ("yes", "go on"):
// it must be the row's whole text, after a prompt mark.
const SHORT = 8;
// The longest needle: enough to tell prompts apart, short enough to sit on one row.
const LONG = 48;
// Marks a program draws before what was typed, and the edges of a box around it.
const MARK = /^[\s>❯›»▌▏│┃|]+/u;
const EDGE = /[\s│┃|]+$/u;

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// A row's text as it shows: each cell's text, an empty cell as a space.
export function rowText(row) {
  let out = "";
  for (const c of row?.cells ?? []) out += c?.text ? c.text : " ";
  return out;
}

// What to look for: the start of the prompt's first line with text, without any mark of its
// own (a quote starts "> "), cut to what one row of `cols` cells holds beside the program's
// mark. A cut inside a word goes back to the word's start, since a program that wraps a long
// prompt breaks it between words. whole: the needle is that entire line.
export function needleOf(prompt, cols = 80) {
  const line = String(prompt ?? "").split("\n").map((l) => flat(l).replace(MARK, "")).find(Boolean) ?? "";
  if (!line) return null;
  const cap = Math.max(SHORT, Math.min(LONG, (Number(cols) || 80) - 8));
  if (line.length <= cap) return { text: line, whole: true };
  let text = line.slice(0, cap);
  const sp = text.lastIndexOf(" ");
  if (line[cap] !== " " && sp >= SHORT) text = text.slice(0, sp);
  return { text: text.trimEnd(), whole: false };
}

// Whether a row shows the prompt. A long needle only has to start the row, after any mark. A
// short one has to be the whole row and stand after a mark, so a reply's "yes" is not taken
// for the prompt "yes".
export function rowShows(text, needle) {
  if (!needle?.text) return false;
  const row = flat(text);
  const body = row.replace(MARK, "");
  if (needle.text.length >= SHORT) return body.startsWith(needle.text);
  return body.length < row.length && body.replace(EDGE, "") === needle.text;
}

// How many of the turns after this one would show on a matching row too: the matches to pass
// over, coming from the newest row. Only prompts a person typed count, as only those are sure
// to be on the screen as typed.
export function laterRepeats(later, needle) {
  let n = 0;
  for (const t of later ?? []) {
    if (t?.sender?.kind !== "you") continue;
    const first = String(t.prompt ?? "").split("\n").map((l) => flat(l).replace(MARK, "")).find(Boolean) ?? "";
    if (first && rowShows(`> ${first}`, needle)) n++;
  }
  return n;
}

// A search from row `total` (one past the newest) back to the oldest kept row.
export function newSearch(needle, skip, total) {
  return { needle, skip: Math.max(0, skip | 0), hi: Math.max(0, Math.floor(Number(total) || 0)), reads: 0, row: null, done: false, why: null };
}

// One slice: reads back from where the last one stopped until the row is found, the history
// is used up, the reads run out, or `spent()` says the slice has had its time. read(from,
// count) answers Herdr's terminalRows shape, or null when the terminal has no view.
// Afterwards s.done says the search is over, with s.row the row found (or null and s.why:
// "none", "bound" or "view").
export function searchSlice(s, read, spent = () => false) {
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
    if (spent()) break;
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
