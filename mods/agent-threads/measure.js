// Text heights from Herdr's own layout, where the running Herdr has measureText (the "herdr"
// module; not in any release yet). It lays text out the way a text child with the same styles
// is drawn, without drawing it, and answers { lines, line_height, height, width } per item, in
// the px a mod writes. It covers plain text and runs that change only weight and slant: a
// Markdown paragraph whose only marks are bold and italic, and nothing else Markdown draws
// (headings, lists, quotes, tables, code, links).
//
// This file has no imports, so it loads in any Herdr and under bun. The pane hands it a
// function that reads measureText at each use; a Herdr without it answers undefined there, and
// every height asked for comes back null, which the pane reads as "use the estimate".

// The call's own limits: more than this in one call throws.
export const MEASURE_ITEMS = 100;
export const MEASURE_BYTES = 32 * 1024;
// Calls in a row that threw or answered nonsense before measuring rests, and for how long. A
// rest costs nothing: it is a time compared at the next ask, not a timer.
export const MEASURE_FAULTS = 3;
export const MEASURE_REST_MS = 30000;
// A height past this is not one a row can have.
const HEIGHT_MAX = 1e6;

// Anything that makes a block more than a paragraph of words, or that Markdown reads as other
// than the characters typed: a line break, code, a link or image, HTML, an escape, a table
// cell, strike-through, maths, an entity, a bare address, two spaces in a row.
const NOT_PLAIN = /[\n\r\t`[\]<>\\|~$]|&[#\w]+;|:\/\/|www\.|\S@\S| {2}/;
// A block that starts as a heading, a quote, a list item, a rule or a setext underline.
const BLOCK_START = /^(?:#{1,6}(?:\s|$)|[-+*](?:\s|$)|\d{1,9}[.)](?:\s|$)|(?:[-*_]\s*){3,}$|=+\s*$)/;
const WORD = /[\p{L}\p{N}]/u;
const SPACE_OR_MARK = /[\s\p{P}\p{S}]/u;

function utf8Len(s) {
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) { n += 1; continue; }
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { n += 2; i++; continue; }
    n += 2;
  }
  return n;
}

// One Markdown block as an item measureText covers, or null when it is anything but a
// paragraph of plain words with **bold** and *italic*: a string, or { runs } with weight 700
// for bold and italic for emphasis, as Herdr's Markdown view draws them. It answers null for
// whatever it is not sure of (a star that opens nothing, an underscore that is not inside a
// word, an emphasis whose edge is a mark against a letter), so a block it passes is drawn as
// the runs say.
export function mdItem(block) {
  const raw = String(block ?? "");
  // Four spaces or a tab in front is code.
  if (/^(?: {4}|\t)/.test(raw)) return null;
  const s = raw.trim();
  if (!s || NOT_PLAIN.test(s) || BLOCK_START.test(s)) return null;
  for (let i = s.indexOf("_"); i >= 0; i = s.indexOf("_", i + 1)) {
    if (!WORD.test(s[i - 1] ?? "") || !WORD.test(s[i + 1] ?? "")) return null;
  }
  if (!s.includes("*")) return s;
  const runs = [];
  let plain = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] !== "*") { plain += s[i++]; continue; }
    let k = 1;
    while (s[i + k] === "*") k++;
    if (k > 3) return null;
    const marks = "*".repeat(k);
    const close = s.indexOf(marks, i + k);
    if (close < 0 || s[close + k] === "*") return null;
    const inner = s.slice(i + k, close);
    if (!inner || inner.includes("*") || /^\s|\s$/.test(inner)) return null;
    const before = s[i - 1];
    const after = s[close + k];
    if (!WORD.test(inner[0]) && before != null && !SPACE_OR_MARK.test(before)) return null;
    if (!WORD.test(inner[inner.length - 1]) && after != null && !SPACE_OR_MARK.test(after)) return null;
    if (plain) { runs.push({ text: plain }); plain = ""; }
    runs.push({ text: inner, ...(k >= 2 ? { weight: 700 } : {}), ...(k !== 2 ? { italic: true } : {}) });
    i = close + k;
  }
  if (plain) runs.push({ text: plain });
  return { runs };
}

const itemBytes = (it) => (typeof it === "string" ? utf8Len(it) : it.runs.reduce((n, r) => n + utf8Len(r.text), 0));

const length = (x) => typeof x === "number" && Number.isFinite(x) && x > 0 && x <= HEIGHT_MAX;
// An answer of measureText's whose height a row can have, or null.
function answerOf(m) {
  if (!m || typeof m !== "object") return null;
  if (!length(m.height) || !Number.isInteger(m.lines) || m.lines < 1) return null;
  return m;
}

// Asks measureText and never throws. read() answers the running Herdr's measureText, or
// anything else where there is none; clock() is the time in ms.
export class TextMeasure {
  constructor(read, clock = Date.now) {
    this.read = read;
    this.clock = clock;
    this.faults = 0;
    this.restUntil = 0;
    // For the debug report: calls made, items measured, calls that failed, rests taken.
    this.calls = 0;
    this.items = 0;
    this.failed = 0;
    this.rests = 0;
    this.last = null;
  }

  fn() {
    if (this.restUntil && this.clock() < this.restUntil) return null;
    let f = null;
    try { f = this.read(); } catch { return null; }
    return typeof f === "function" ? f : null;
  }
  // Whether a height can be asked for now.
  get has() { return this.fn() != null; }

  fault(why) {
    this.failed++;
    this.last = String(why).slice(0, 200);
    if (++this.faults < MEASURE_FAULTS) return;
    this.faults = 0;
    this.rests++;
    this.restUntil = this.clock() + MEASURE_REST_MS;
  }

  // The height of each item laid out with opts ({ size, width, font, line_height }), in the
  // px a mod writes, or null where there is none: a null item, no measureText, an item over
  // the call's limit, a call that threw, an answer that is not a height. Items go in calls of
  // at most MEASURE_ITEMS and MEASURE_BYTES.
  heights(items, opts) { return this.ask(items, opts).map((m) => (m ? m.height : null)); }

  // The line height Herdr draws for opts, snapped to device pixels as it snaps one, or null.
  // A length asked for as a line height ("9.75px") comes back as Herdr would lay it out.
  lineHeight(opts) {
    const m = this.ask([""], opts)[0];
    return m && length(m.line_height) ? m.line_height : null;
  }

  // measureText's answer for each item, or null where there is none.
  ask(items, opts) {
    const out = items.map(() => null);
    const f = this.fn();
    if (!f) return out;
    let batch = [];
    let bytes = 0;
    const send = () => {
      if (!batch.length) return true;
      const b = batch;
      batch = [];
      bytes = 0;
      this.calls++;
      let got;
      try { got = f(b.map((i) => items[i]), opts); } catch (e) {
        // Asked outside a render, an event or a task: no window to lay out in, and nothing
        // wrong with the call. The next ask from a draw has one.
        if (!/live host call/.test(String(e?.message ?? e))) this.fault(e?.message ?? e);
        return false;
      }
      if (!Array.isArray(got) || got.length !== b.length) { this.fault("not one answer an item"); return false; }
      let bad = 0;
      b.forEach((i, k) => { const m = answerOf(got[k]); if (!m) bad++; else { out[i] = m; this.items++; } });
      if (bad) this.fault("an answer that is not a height");
      else this.faults = 0;
      return true;
    };
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it == null) continue;
      const n = itemBytes(it);
      if (n > MEASURE_BYTES) continue;
      if (batch.length >= MEASURE_ITEMS || bytes + n > MEASURE_BYTES) { if (!send()) return out; }
      batch.push(i);
      bytes += n;
    }
    send();
    return out;
  }

  report() {
    return { has: this.has, calls: this.calls, items: this.items, failed: this.failed, rests: this.rests, resting: this.restUntil > this.clock(), last: this.last };
  }
}
