// agent-threads: a JSON text as rows for the Inspector's detail: one value a row, set in under the
// object or list it is in, each piece with its kind (a name, a text, a number, true, false or null,
// a mark), and the objects and lists that can be folded. Pure JavaScript with no Herdr imports
// (test/json-view.test.js); jsonview.js and sumtab.js draw it.
//
// The pieces are cut from the text itself and never made from the parsed value: a long number, a
// name that comes twice and the order of the names stay as they were written.

// The kinds of a piece.
const [NAME, TEXT, NUM, WORD, MARK] = ["name", "text", "num", "word", "mark"];
const TOKEN = /[ \t\n\r]+|"[^"\\\u0000-\u001f]*(?:\\(?:["\\/bfnrt]|u[\da-fA-F]{4})[^"\\\u0000-\u001f]*)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\],:]/y;
// What is left at the end of a text cut off inside a piece: of a text, a word or a number's sign, and
// of a number after its digits (NUM_HALF).
const NUM_HALF = /^(?:\.|[eE][+-]?)$/;
const HALF = /^(?:"[^"\\\u0000-\u001f]*(?:\\(?:["\\/bfnrt]|u[\da-fA-F]{4})[^"\\\u0000-\u001f]*)*(?:\\(?:u[\da-fA-F]{0,3})?)?|-|t(?:ru?)?|f(?:a(?:ls?)?)?|n(?:ul?)?)$/;

// How a JSON object or list begins.
export const OPENS = /^[ \t\n\r]*[{[]/;

// The pieces of a JSON text in order, spaces with kind null: [[kind, text], ...]. null for a text
// that is no JSON object or list. cut: the text is the start of a longer one, so it can end
// anywhere, inside a piece too; else it must be whole.
export const jsonPieces = (text, cut = false) => atOnce(piecesIn(text, cut));
// The same in steps: it stops after each STEP_PIECES, so a long text can be read with pauses. Herdr
// ends the pane's work where one step of it takes too long.
const STEP_PIECES = 1000;
const atOnce = (steps) => { for (;;) { const r = steps.next(); if (r.done) return r.value; } };
function* piecesIn(text, cut = false) {
  const s = String(text ?? "");
  if (!OPENS.test(s)) return null;
  const out = [];
  const stack = [];
  // What may come next: "value", "name", "colon", "comma" or "end". first: right after an opening
  // mark, where the closing one may come too.
  let next = "value";
  let first = false;
  let i = 0;
  const after = () => { next = stack.length ? "comma" : "end"; first = false; };
  let left = STEP_PIECES;
  while (i < s.length) {
    if (left-- === 0) { yield; left = STEP_PIECES; }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(s);
    if (!m) {
      const rest = s.slice(i);
      const was = out[out.length - 1];
      if (cut && was?.[0] === NUM && NUM_HALF.test(rest)) { was[1] += rest; return out; }
      if (!cut || !HALF.test(rest) || next === "end") return null;
      if (next === "name" ? rest[0] !== '"' : next !== "value") return null;
      out.push([next === "name" ? NAME : rest[0] === '"' ? TEXT : /[tfn]/.test(rest[0]) ? WORD : NUM, rest]);
      return out;
    }
    const x = m[0];
    const c = x[0];
    i += x.length;
    if (c <= " ") { out.push([null, x]); continue; }
    if (c === "}" || c === "]") {
      if (stack.pop() !== (c === "}" ? "{" : "[") || !(next === "comma" || first)) return null;
      out.push([MARK, x]);
      after();
    } else if (c === ",") {
      if (next !== "comma") return null;
      out.push([MARK, x]);
      next = stack[stack.length - 1] === "{" ? "name" : "value";
      first = false;
    } else if (c === ":") {
      if (next !== "colon") return null;
      out.push([MARK, x]);
      next = "value";
    } else if (next === "name") {
      if (c !== '"') return null;
      out.push([NAME, x]);
      next = "colon";
      first = false;
    } else if (next !== "value") return null;
    else if (c === "{" || c === "[") {
      stack.push(c);
      out.push([MARK, x]);
      next = c === "{" ? "name" : "value";
      first = true;
    } else {
      out.push([c === '"' ? TEXT : /[tfn]/.test(c) ? WORD : NUM, x]);
      after();
    }
  }
  return cut || next === "end" ? out : null;
}

// The rows of a JSON text, or null for a text that is none: { d, s, end, n, w } each. d: how deep it
// stands. s: its pieces. end: on the row that opens an object or a list, the row that closes it,
// else -1. n: how many entries that one has.
// w: the columns its pieces take, of one longer than LONG only about: it is wider than any detail.
// An empty object or list is one row with its marks.
const LONG = 600;
export const jsonRows = (text) => atOnce(rowsIn(text));
// The same in steps (piecesIn): next() until it is done, whose value are the rows.
export function* rowsIn(text) {
  const pieces = yield* piecesIn(text);
  if (!pieces) return null;
  const rows = [];
  const open = [];
  let s = [];
  const push = () => { if (s.length) rows.push({ d: open.length, s, end: -1, n: 0, w: s.reduce((a, p) => a + (p[1].length > LONG ? p[1].length : widthOf(p[1])), 0) }); s = []; };
  // The piece after i that is no space.
  const after = (i) => { do i++; while (pieces[i]?.[0] === null); return i; };
  for (let i = 0, left = STEP_PIECES; i < pieces.length; i++) {
    const p = pieces[i];
    // By how much there is to measure too: a text of wide characters is measured one by one.
    if (left <= 0) { yield; left = STEP_PIECES; }
    left -= 1 + (p[1].length >> 4);
    if (p[0] === null) continue;
    const c = p[0] === MARK ? p[1] : "";
    if (c === "{" || c === "[") {
      const [kind, to] = pieces[after(i)];
      if (kind === MARK && (to === "}" || to === "]")) { s.push([MARK, c + to]); i = after(i); continue; }
      s.push(p);
      push();
      open.push(rows.length - 1);
    } else if (c === "}" || c === "]") {
      push();
      const at = open.pop();
      rows[at].end = rows.length;
      rows[at].n++;
      s.push(p);
    } else if (c === ",") {
      // The comma stands behind the value, or behind the mark that closes it.
      s.push(p);
      if (open.length) rows[open[open.length - 1]].n++;
      push();
    } else s.push(c === ":" ? [MARK, ": "] : p);
  }
  push();
  return rows;
}

// How many columns of a monospace font a text takes: two for a wide character (Chinese, Japanese,
// Korean, an emoji), one for any other.
const wide = (c) => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
  || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff));
const ODD = /[\u1100-\u115f\u2e80-\uffff]/;
// Where the part of x from i that takes at most room columns ends (at least one character), and how
// many columns that part takes, and whether they were measured one by one.
function fits(x, i, room) {
  const to = Math.min(x.length, i + room);
  if (!ODD.test(x.slice(i, to))) return [to, to - i, false];
  let at = i;
  let w = 0;
  while (at < x.length) {
    const c = x.codePointAt(at);
    const n = wide(c) ? 2 : 1;
    if (w + n > room && at > i) break;
    w += n;
    at += c > 0xffff ? 2 : 1;
  }
  return [at, w, true];
}
export const widthOf = (text) => fits(text, 0, Number.MAX_SAFE_INTEGER)[1];
// Pieces in lines of cols columns, the ones after the first in cols - hang, broken after a space where
// one stands in the line's second half. A line end in a piece of spaces starts a line too.
export const wrapPieces = (pieces, cols, hang = 0) => atOnce(wrapIn(pieces, cols, hang));
// How much work a step of laying out does, in units of about a microsecond or two: a row, a line, and
// each column of a line whose characters are measured one by one. work: what is left of this step's.
const STEP_WORK = 12000;
const [ROW_WORK, LINE_WORK, WIDE_WORK] = [8, 40, 2];
function* wrapIn(pieces, cols, hang, work = { left: STEP_WORK }) {
  const lines = [[]];
  let room = cols;
  const put = (k, x, w) => { if (x) lines[lines.length - 1].push([k, x]); room -= w; };
  const fresh = (n) => { lines.push([]); room = Math.max(2, n); };
  for (const [k, x] of pieces) {
    if (k === null && x.includes("\n")) {
      const parts = x.split("\n");
      for (let i = 1; i < parts.length; i++) fresh(cols);
      const tail = parts[parts.length - 1].slice(0, cols - 1);
      put(k, tail, tail.length);
      continue;
    }
    // A name or a value that does not fit in what is left of the line, but does in a line, starts one.
    if (k !== null && k !== MARK && x.length > room / 2 && x.length <= cols && lines[lines.length - 1].length) {
      const w = widthOf(x);
      if (w > room && w <= cols - hang) fresh(cols - hang);
    }
    for (let i = 0; i < x.length;) {
      if (work.left <= 0) { yield; work.left = STEP_WORK; }
      if (room <= 0) fresh(cols - hang);
      let [to, w, slow] = fits(x, i, room);
      work.left -= LINE_WORK + (slow ? w * WIDE_WORK : 0);
      // One wide character does not fit in a line's last column.
      if (w > room && lines[lines.length - 1].length) { fresh(cols - hang); continue; }
      if (to < x.length) {
        const at = x.slice(i, to).lastIndexOf(" ") + 1;
        if (at > (to - i) / 2) to = i + at;
      }
      put(k, x.slice(i, to), w);
      i = to;
      if (i < x.length) fresh(cols - hang);
    }
  }
  return lines;
}

// How far a row at depth d is set in, in columns of a detail cols wide: two a step, and no more than
// a third of the width, so a deep row keeps room for its words.
export const STEP = 2;
export const insetOf = (d, cols) => Math.min(d * STEP, Math.floor(cols / 3));
export const HANG = 2;
const roomOf = (d, cols) => Math.max(8, cols - insetOf(d, cols));
// The pieces of a folded row: what opens, how many entries it has, and what closes it.
function shutPieces(rows, i) {
  const r = rows[i];
  const what = r.s[r.s.length - 1][1] === "{" ? "name" : "item";
  return [...r.s, ["note", ` ${r.n.toLocaleString("en-US")} ${what}${r.n === 1 ? "" : "s"} `], ...rows[r.end].s];
}
// The lines of the rows in a detail of cols columns, the rows inside a folded one left out: { cols,
// row, part, wraps, folds }. row, part: of each line, its row and which of the row's lines it is.
// wraps: the lines of each row that takes more than one. folds: the rows folded.
export const jsonLines = (rows, folds, cols) => atOnce(linesIn(rows, folds, cols));
// The same in steps (piecesIn).
export function* linesIn(rows, folds, cols) {
  const out = { cols, folds: new Set(folds), row: [], part: [], wraps: new Map() };
  const rooms = [];
  const work = { left: STEP_WORK };
  for (let i = 0; i < rows.length; i++) {
    if (work.left <= 0) { yield; work.left = STEP_WORK; }
    work.left -= ROW_WORK;
    const r = rows[i];
    const room = (rooms[r.d] ??= roomOf(r.d, cols));
    const shut = r.end >= 0 && out.folds.has(i);
    let n = 1;
    if (shut || r.w > room) {
      const lines = yield* wrapIn(shut ? shutPieces(rows, i) : r.s, room, HANG, work);
      n = lines.length;
      if (n > 1) out.wraps.set(i, lines);
    }
    for (let k = 0; k < n; k++) { out.row.push(i); out.part.push(k); }
    if (shut) i = r.end;
  }
  return out;
}
// Line n of them, to draw: { i, k, d, s, fold, shut }. d: the columns it is set in. fold: whether a
// press on it folds or opens its row.
export function lineAt(rows, lay, n) {
  const i = lay.row[n];
  const k = lay.part[n];
  const r = rows[i];
  const shut = r.end >= 0 && lay.folds.has(i);
  return { i, k, d: insetOf(r.d, lay.cols) + (k ? HANG : 0), s: lay.wraps.get(i)?.[k] ?? (shut ? shutPieces(rows, i) : r.s), fold: r.end >= 0 && !k, shut };
}

// The start of a JSON text for Summary, in at most max lines of cols characters, or null for one that
// is no JSON: { lines, all }, a line { d, s } its columns set in and its pieces. more: the text is
// itself only a start. One that fits so has one value a line; any other is drawn as it is written.
// all: whether that is all of it.
export function jsonPeek(text, cols, max, more = false) {
  if (!OPENS.test(text ?? "")) return null;
  const src = String(text).trim();
  const rows = !more && src.length <= cols * max ? jsonRows(src) : null;
  if (rows && rows.length <= max) {
    const lay = jsonLines(rows, new Set(), cols);
    if (lay.row.length <= max) return { lines: lay.row.map((_, n) => lineAt(rows, lay, n)), all: true };
  }
  // No more than this can show, so a long text costs a draw no more than a short one.
  const head = src.slice(0, (cols + 1) * max + 1);
  const pieces = jsonPieces(head, more || head.length < src.length);
  if (!pieces) return null;
  // Spaces go with the piece before them: each piece drawn takes a part of a px more than its words.
  const joined = [];
  for (const [k, x] of pieces) { const was = joined[joined.length - 1]; if (k === null && was && !x.includes("\n")) was[1] += x; else joined.push([k, x]); }
  const lines = wrapPieces(joined, cols);
  const all = !more && lines.length <= max && head.length === src.length;
  const shown = lines.slice(0, max).map((s) => ({ d: 0, s }));
  if (!all) shown[shown.length - 1].s = [...wrapPieces(shown[shown.length - 1].s, cols - 1)[0], ["note", "…"]];
  return { lines: shown, all };
}
