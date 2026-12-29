// agent-threads: a long text in the Inspector's detail, read and drawn in pages. Pure JavaScript
// with no Herdr imports and no timers, tested under bun (test/pages.test.js); main.js gives it
// the reads and draws what it returns.
//
// A text is drawn as rows: a source line is one row, and a line over FOLD characters goes on in
// the next rows, so no row costs more than FOLD characters to lay out. The detail draws WIN_ROWS
// rows at once, with a space above and below as tall as the rows left out, so the scroll area is
// as tall as every row read. A Pager holds one call's input or output: the pages read so far,
// the rows of the pages near the ones in view (KEEP on each side), and which rows are drawn.
// A text read from its start again (the server let go of it, a page did not fit, Retry) keeps
// its row count and its window: the rows not read again yet are empty until they are.

// The most characters a row holds, the rows drawn at once, and a row's height in px until the
// pane has measured one (Herdr's line height for 12 px text).
export const FOLD = 400;
export const WIN_ROWS = 160;
export const ROW_H = 19;
// One page: at most this many bytes from the session server, or characters from calls.sh.
export const PAGE = 65536;
// How many pages on each side of the ones drawn keep their rows; one further away is read
// again when the reader comes back to it.
export const KEEP = 2;
// The next page is asked for when the view's end is this many rows from the last row read.
export const PRELOAD = 80;
// What the first read brings of an output and of an input, in characters (core/calls.sh).
export const OUT_CAP = 24576;
export const IN_CAP = 16384;
// Whether a call's entry (main.js callEntry) has all of its result: one shorter than the first
// read keeps, or one whose whole length (chars, calls.sh) is no longer than that. By the cap and
// never by the text's own length, which can differ from SQLite's count of the same text (half of
// a surrogate pair). A server or script from before chars gives none: then there may be more.
// Its length in UTF-16 units settles a short one at once: a row asks this as it is made.
export const outWhole = (c) => {
  const out = String(c?.out ?? "");
  return out.length < OUT_CAP || (c.chars != null ? c.chars <= OUT_CAP : chars(out) < OUT_CAP);
};
// Copy reads the whole text first in pages of COPY_PAGE, and stops at COPY_MAX characters.
export const COPY_PAGE = 524288;
export const COPY_MAX = 4194304;
// A message's text is drawn MSG_PAGE characters at a time.
export const MSG_PAGE = 6000;

const high = (c) => c >= 0xd800 && c <= 0xdbff;
const low = (c) => c >= 0xdc00 && c <= 0xdfff;
// A string's length in characters (code points), as jq and the server count them: a pair is one,
// and half a pair with no other half after it is one by itself.
export function chars(s) {
  let n = s.length;
  for (let i = 0; i + 1 < s.length; i++) if (high(s.charCodeAt(i)) && low(s.charCodeAt(i + 1))) { n--; i++; }
  return n;
}
// The first n characters (code points) of s.
function firstChars(s, n) {
  let i = 0;
  for (let k = 0; k < n && i < s.length; k++) i += high(s.charCodeAt(i)) && i + 1 < s.length && low(s.charCodeAt(i + 1)) ? 2 : 1;
  return s.slice(0, i);
}
// A page's text in a number, to tell a page that came back changed with as many rows as before.
function sigOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) + s.length * 4294967296;
}

// The rows of carry + text: { rows, carry, nls, mid }. final: the text ends here, so what is
// left after the last line end is a row too, and line ends that end the text make no rows. Not
// final, what is left (under FOLD characters, or FOLD exactly) is the carry for the text that
// comes next. nls: the line ends passed. mid: the text read so far stops inside a line.
export function foldRows(text, carry = "", final = true) {
  const s = carry + String(text ?? "");
  const rows = [];
  let nls = 0;
  let i = 0;
  for (;;) {
    const j = s.indexOf("\n", i);
    const end = j < 0 ? s.length : j;
    while (end - i > FOLD) {
      // Never between the two halves of one character.
      const k = i + FOLD - (high(s.charCodeAt(i + FOLD - 1)) ? 1 : 0);
      rows.push(s.slice(i, k));
      i = k;
    }
    if (j < 0) break;
    rows.push(s.slice(i, end));
    nls++;
    i = j + 1;
  }
  const rest = s.slice(i);
  const mid = s.length > 0 && !s.endsWith("\n");
  if (!final) return { rows, carry: rest, nls, mid };
  if (rest) rows.push(rest);
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  return { rows, carry: "", nls, mid: false };
}

// What a text's first WIN_ROWS rows show: { text, shown, total, cut, mid }. shown: the whole
// source lines in them. total: the lines the whole text has (lines, when the reader counted more
// than it kept). more: the reader kept only the start of the text. cut: something is left out.
// mid: the text shown stops inside a line, which shown does not count.
export function firstRows(text, lines = 0, more = false) {
  const raw = String(text ?? "");
  const f = foldRows(raw, "", !more);
  const all = f.rows;
  // A text the reader cut ends where the reader stopped: its last part is shown as it is.
  if (more && f.carry) all.push(f.carry);
  const bare = raw.replace(/\n+$/, "");
  const own = bare.split("\n").length;
  if (all.length <= WIN_ROWS) {
    const shown = more ? f.nls : own;
    const mid = more && f.mid;
    // The reader counts a line after each line end, the ones that only end the text too: those
    // are no lines here, so a whole text that ends in one is not short of a line.
    const total = Math.max(shown + (mid ? 1 : 0), (Number(lines) || 0) - (more ? 0 : raw.length - bare.length));
    return { text: all.join("\n"), shown, total, cut: more || total > shown, mid };
  }
  // The source lines that end inside the rows shown, walked on the text itself: a row ends its
  // line where a line end follows it.
  let shown = 0;
  let mid = false;
  let at = 0;
  for (let i = 0; i < WIN_ROWS; i++) {
    at += all[i].length;
    mid = raw.charCodeAt(at) !== 10;
    if (!mid) { shown++; at++; }
  }
  return { text: all.slice(0, WIN_ROWS).join("\n"), shown, total: Math.max(own, Number(lines) || 0), cut: true, mid };
}

const num = (n) => Number(n).toLocaleString("en-US");
// The note under a text that is not all there: how many of its lines are shown. A line that is
// shown in part is said so, never counted as shown.
export function showNote(shown, total, mid) {
  const m = Math.max(Number(total) || 0, shown + (mid ? 1 : 0), 1);
  if (!mid) return `Showing ${num(shown)} of ${num(m)} lines`;
  if (shown === 0) return m === 1 ? "Showing part of one long line" : `Showing part of the first of ${num(m)} lines`;
  return `Showing ${num(shown)} of ${num(m)} lines and part of the next`;
}

// One call's input or output in pages.
// seed: what the first read brought. whole: that is all of it, so nothing more is read.
// fetch(key, max): one page, { text, next, lines? }, key null for the first page and then the
// next of the page before; it throws when the read fails, with restart set when the pages read
// so far are no longer of one read (the server let go of the result). With no fetch and a seed
// that is not whole, the seed is all that can be shown, and the note says it is a part.
export class Pager {
  constructor({ seed = "", whole = true, lines = 0, fetch = null } = {}) {
    this.fetch = whole ? null : fetch;
    this.lines = Number(lines) || 0;
    this.rowH = ROW_H;
    this.wide = 0;
    this.a = 0;
    this.gen = 0;
    this.seed = foldRows(seed, "", whole);
    if (!whole && this.seed.carry) this.seed.rows.push(this.seed.carry);
    this.short = !whole && !fetch;
    this.reset();
    if (whole) {
      this.pages.push({ key: null, carry: "", rows: this.seed.rows, n: this.seed.rows.length, nls: this.seed.nls, last: true });
      this.n = this.seed.rows.length;
      this.done = true;
    }
  }
  reset() {
    this.gen++;
    this.pages = [];
    this.n = 0;
    this.carry = "";
    this.nextKey = null;
    this.done = false;
    this.busy = false;
    this.err = null;
    this.nls = 0;
    this.mid = false;
    this.floor = 0;
  }
  // Reads the text from its start again with the view where it is: the rows there were stay
  // to scroll through (floor), so the window keeps its place, and the pages are read up to it.
  startOver() {
    const n = this.rows;
    this.reset();
    this.floor = n;
  }
  // The place, the row height and the width of the pager this one takes over from: the same
  // call's text, made anew.
  after(was) {
    this.a = was.a;
    this.rowH = was.rowH;
    this.wide = was.wide;
    this.floor = was.rows;
    return this;
  }
  // Lets go of every page: a read still out lands nowhere.
  release() {
    this.reset();
    this.fetch = null;
    this.seed = { rows: [], carry: "", nls: 0, mid: false };
  }
  // The rows there are to scroll through: the pages read, or the seed until the first lands,
  // and no fewer than a text being read again had before, until it is read to its end.
  get rows() { return Math.max(this.pages.length ? this.n : this.seed.rows.length, this.done ? 0 : this.floor); }
  // Whether every row can be drawn in one window, with nothing more to read.
  get plain() { return (this.done || this.short) && this.rows <= WIN_ROWS; }
  // How many characters the pager holds now, for a test of what it keeps.
  get held() {
    let n = 0;
    for (const p of this.pages) for (const r of p.rows ?? []) n += r.length;
    return n;
  }
  rowsOf(a, b) {
    const out = this.pages.length ? [] : this.seed.rows.slice(a, b);
    let at = 0;
    for (const p of this.pages) {
      const from = Math.max(a, at);
      const to = Math.min(b, at + p.n);
      // A page let go keeps its place: empty rows until it is read again.
      for (let i = from; i < to; i++) out.push(p.rows ? p.rows[i - at] : "");
      at += p.n;
      if (at >= b) break;
    }
    // So do the rows of a text being read again that are not read yet.
    while (out.length < b - a) out.push("");
    return out;
  }
  // The pages that hold rows a to b, as [first, last] indexes.
  pagesOf(a, b) {
    let at = 0;
    let first = -1;
    let last = -1;
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i];
      if (at < b && at + p.n > a) { if (first < 0) first = i; last = i; }
      at += p.n;
    }
    return [first, last];
  }
  // Puts the window where the view is: pos is where Herdr has the scroll area (ui.js scrollPos),
  // or null on a Herdr that does not say, where the window moves only by step().
  place(pos) {
    const R = this.rows;
    const span = Math.min(WIN_ROWS, R);
    if (pos) {
      const top = Math.floor(pos.off / this.rowH);
      const vis = Math.ceil(pos.view / this.rowH);
      const spare = Math.max(0, WIN_ROWS - vis);
      const m = Math.min(30, Math.floor(spare / 4));
      if (top < this.a + m || top + vis > this.a + WIN_ROWS - m) this.a = top - Math.floor(spare / 2);
    }
    this.a = Math.max(0, Math.min(this.a, R - span));
    return { a: this.a, b: this.a + span };
  }
  // What to draw: the window's text, and the px of the rows left out above and below it.
  window(pos) {
    const { a, b } = this.place(pos);
    this.drawn = a;
    const R = this.rows;
    return { a, b, text: this.rowsOf(a, b).join("\n"), top: pos ? a * this.rowH : 0, bottom: pos ? (R - b) * this.rowH : 0, note: this.note(pos, a, b) };
  }
  // The size Herdr laid the window's rows out at (w by h px, at zoom 1): the widest window so
  // far is kept as the text's width, and a row's height is taken from it. True when the height
  // changed, so the spaces around the window are to be drawn again.
  measure(win, w, h) {
    if (w > this.wide + 1) this.wide = w;
    const n = win.b - win.a;
    if (n < 2 || Math.abs(h / n - this.rowH) <= 0.02) return false;
    this.rowH = h / n;
    return true;
  }
  // The window moved a screenful by a button, for a Herdr that does not say where the view is.
  step(d) { this.a = Math.max(0, this.a + d * (WIN_ROWS - 8)); }
  // The line under the text, or null when it is all there: { text, earlier, later, retry }.
  note(pos, a, b) {
    const R = this.rows;
    const state = this.err ? " · Could not read more" : this.busy ? " · Reading more…" : "";
    const retry = Boolean(this.err);
    if (!pos && R > WIN_ROWS) return { text: `Rows ${num(a + 1)} to ${num(b)} of ${num(R)}${this.done ? "" : " read so far"}${state}`, earlier: a > 0, later: b < R, retry };
    // All of it is read, but a page let go could not be read again: its rows are empty, and
    // the line says so, with Retry.
    if (this.done) return this.err ? { text: "Could not read some rows again", earlier: false, later: false, retry } : null;
    const s = this.pages.length ? this : this.seed;
    // An input's lines are not counted by what reads it: the note says only that it is a part.
    return { text: `${this.lines ? showNote(s.nls, this.lines, s.mid) : "Showing the first part"}${state}`, earlier: false, later: false, retry };
  }
  // The page to read now, or -1: one in the window that was let go, else the next one when the
  // view is near the end of what is read. Pages far from the window lose their rows here.
  want(pos) {
    if (!this.fetch || this.busy || this.err) return -1;
    if (!this.pages.length) return 0;
    const { a, b } = this.place(pos);
    const [first, last] = this.pagesOf(a, b);
    for (let i = 0; i < this.pages.length; i++) if ((i < first - KEEP || i > last + KEEP) && this.pages.length > 1) this.pages[i].rows = null;
    for (let i = Math.max(0, first); i <= last; i++) if (!this.pages[i].rows) return i;
    if (this.done) return -1;
    const end = pos ? Math.ceil((pos.off + pos.view) / this.rowH) : b;
    return end + PRELOAD >= this.n ? this.pages.length : -1;
  }
  // Whether the pane has something to do for this text at pos: a page to read, one being read,
  // or a window to draw somewhere else.
  wants(pos) { return this.busy || this.want(pos) >= 0 || this.moved(pos); }
  // Whether the window drawn last is not where the view is now.
  moved(pos) { return this.drawn != null && this.place(pos).a !== this.drawn; }
  // Reads page i and puts it in place. True when it changed what is drawn.
  async load(i) {
    const gen = this.gen;
    const fetch = this.fetch;
    if (!fetch || this.busy) return false;
    this.busy = true;
    let r = null;
    let failed = null;
    try { r = await fetch(i === 0 ? null : i < this.pages.length ? this.pages[i].key : this.nextKey, PAGE); } catch (e) { failed = e ?? new Error("no page"); }
    if (gen !== this.gen) return false;
    this.busy = false;
    if (failed) {
      // The pages are of a read the server no longer holds: once, the text is read from its
      // start again. A second time in a row is an error like any other.
      if (failed.restart && !this.again) { this.startOver(); this.again = true; return true; }
      this.err = failed;
      return true;
    }
    this.again = false;
    // A page that does not fit the ones read (the text changed under the read) starts the text
    // over, three times at most.
    if (!this.put(i, r)) {
      this.resets = (this.resets ?? 0) + 1;
      if (this.resets > 3) this.err = new Error("the pages do not fit");
      else this.startOver();
    }
    return true;
  }
  // Retry, after a read that failed: the text is read from its start, by whatever reads it now.
  retry() {
    this.startOver();
    this.again = false;
    this.resets = 0;
  }
  put(i, r) {
    const text = String(r?.text ?? "");
    const next = r?.next ?? null;
    if (Number(r?.lines) > 0) this.lines = Number(r.lines);
    if (i < this.pages.length) {
      // Read again: the same text as before, or it has changed and is read anew (a text of as
      // many rows can still be another: Antigravity writes a step's record again).
      const p = this.pages[i];
      const f = foldRows(text, p.carry, p.last);
      if (f.rows.length !== p.n + p.cut || sigOf(text) !== p.sig) return false;
      p.rows = f.rows.slice(0, p.n);
      return true;
    }
    // A page with no text and more to come would never end.
    if (!text && next != null) return false;
    const f = foldRows(text, this.carry, next == null);
    let blank = 0;
    while (blank < f.rows.length && f.rows[f.rows.length - 1 - blank] === "") blank++;
    this.pages.push({ key: i === 0 ? null : this.nextKey, carry: this.carry, rows: f.rows, n: f.rows.length, blank, cut: 0, nls: f.nls, last: next == null, sig: sigOf(text) });
    this.n += f.rows.length;
    this.nls += f.nls;
    this.mid = f.mid;
    this.carry = f.carry;
    this.nextKey = next;
    this.done = next == null;
    // A last page with no rows: the text's end is on a page before it.
    if (this.done && !f.rows.length) this.dropBlankEnd();
    return true;
  }
  // Takes the empty rows that end the text off the pages before the last, which were stored
  // before the end was known. cut: how many a page lost, for when it is read again.
  dropBlankEnd() {
    for (let i = this.pages.length - 2; i >= 0; i--) {
      const p = this.pages[i];
      p.cut = p.blank;
      p.n -= p.cut;
      this.n -= p.cut;
      if (p.rows) p.rows.length = p.n;
      if (p.n > 0) break;
    }
  }
}

// The whole text for Copy, read in pages of COPY_PAGE: { text, whole, chars }. whole is false
// when it stopped at COPY_MAX characters: the text is then its first COPY_MAX, never more, however
// the pages fell. Characters are code points, as the readers count them (chars). alive(): asked
// after each page; false ends the read with null.
// The server's pages (their next is a token) are all of the one text it keeps. Each of the
// script's (their next is a place in characters) is a new read of the file, which may hold
// another text by then, so the parts before the last are read again once the last is in: one
// that came back other than it was starts the read over, as pages that are gone do.
export async function readAll(fetch, alive = () => true) {
  for (let tries = 0; ; tries++) {
    const parts = [];
    const again = [];
    let size = 0;
    let key = null;
    try {
      for (;;) {
        const r = await fetch(key, COPY_PAGE);
        if (!alive()) return null;
        const text = String(r?.text ?? "");
        const n = chars(text);
        const over = size + n > COPY_MAX;
        parts.push(over ? firstChars(text, COPY_MAX - size) : text);
        size = over ? COPY_MAX : size + n;
        if (!over && r?.next != null && size < COPY_MAX && text) {
          if (typeof r.next === "number") again.push(key ?? 0);
          key = r.next;
          continue;
        }
        for (let i = 0; i < again.length; i++) {
          const same = String((await fetch(again[i], COPY_PAGE))?.text ?? "") === parts[i];
          if (!alive()) return null;
          if (!same) throw Object.assign(new Error("the text changed while it was read"), { restart: true });
        }
        return { text: parts.join(""), whole: !over && r?.next == null, chars: size };
      }
    } catch (e) {
      if (!e?.restart || tries > 0) throw e;
    }
  }
}

// One page from calls.sh --page's lines (its out line for "out", its whole line for "in"):
// { text, next, lines }, next the place of the page after it, in characters. Throws when the
// lines hold no such part, or it does not say how long the whole text is.
export function scriptPage(stdout, id, part, from = 0) {
  let x = null;
  for (const l of String(stdout ?? "").split("\n")) {
    if (!l) continue;
    let j = null;
    try { j = JSON.parse(l); } catch { continue; }
    if (j && j.id === id && j.k === (part === "in" ? "whole" : "out")) x = j;
  }
  const total = x ? Number(part === "in" ? x.len : x.chars) : Number.NaN;
  if (!x || !Number.isFinite(total)) throw new Error("no page");
  const text = String((part === "in" ? x.in : x.out) ?? "");
  const end = from + chars(text);
  return { text, next: text && end < total ? end : null, lines: Number(x.lines) || 0 };
}
// One page from the session server's detail, revision 2: its output and the token of the next.
// A reply that says the session file is gone has no page: it is a failed read, not an empty
// result, so Copy copies nothing and the pager says it could not read. So is a reply for a
// call that has no result.
export function serverPage(r) {
  if (r?.missing === true) throw new Error("the session file is gone");
  // A call with no result yet ("pending"), or one the transcript does not have ("none"), has
  // an empty output that is no result: not a whole, empty page.
  if (r?.state === "pending" || r?.state === "none") throw new Error("the call has no result");
  if (!r || typeof r.output !== "string") throw new Error("no page");
  return { text: r.output, next: typeof r.next === "string" ? r.next : null, lines: Number(r.lines) || 0 };
}

// What a message's detail draws of its text: the first n characters, to a line's end where one
// is in the last third of them, and whether more is left.
export function msgRows(text, n) {
  const s = String(text ?? "");
  if (s.length <= n) return { text: s, more: false };
  let k = s.lastIndexOf("\n", n);
  if (k < n * (2 / 3)) k = n - (high(s.charCodeAt(n - 1)) ? 1 : 0);
  return { text: s.slice(0, k), more: true };
}
