// agent-threads: a step's thinking as Markdown for the Inspector's Thinking tab, which draws it
// with the Chat's own view (main.js mdView). The text is the model's, so nothing it wrote may go
// missing on the way. What a reply's Markdown leaves out is kept as the tab always showed it: each
// line break, a <tag> as its own characters, and a line like "[TODO]: later", which Markdown takes
// for a link's address and draws nothing of. The text is made in pieces, some at each draw, since
// a long one takes longer than Herdr gives a draw. No Herdr imports: tested under bun.
import { closesFence, dropIndent, indentOf, LIST_ITEM, RULE_LINE } from "./ui.js";

// What the readers put after a text they cut (core/thinking.js CUT_NOTE, the extractors' cap): it
// is not the model's, and a cut inside a code block must not draw it as code.
const NOTE = /^(?:\[The rest of this turn's thinking is not shown: |… \(cut at 200 KB\))/;
// "<" where Markdown reads an HTML tag, with the backslashes before it. A link in angle brackets
// stays one.
const TAG = /(\\*)<(?=[a-z/!?])(?!(?:https?|mailto):[^\s<>]*>)/gi;
const OPEN = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const HEADING = /^#{1,6}([ \t]|$)/;
const ADDRESS = /^\[[^\]]+\]:/; // its label may go over lines
const RULE = /^\|[\s|:-]*-[\s|:-]*$/;

// A piece ends at the first paragraph that starts at the margin past PIECE characters, or in a
// code block or a table, which the next piece opens again; at MOST characters it ends anywhere.
const PIECE = 2500;
const MOST = 8000;
// The time one draw spends on pieces, in ms. At least one is made.
const STEP_MS = 6;

// An index of text that is not in the middle of a character (an emoji is two units).
const whole = (text, at) => (/[\uDC00-\uDFFF]/.test(text[at] ?? "") && /[\uD800-\uDBFF]/.test(text[at - 1] ?? "") ? at - 1 : at);

// The lines of a paragraph, or one row of a table: tags as typed, and a break at each line's end,
// neither inside inline code.
function inline(s) {
  const fix = (x) => x.replace(TAG, (m, b) => (b.length % 2 ? m : `${b}\\<`)).replace(/\\?[ \t]*\n/g, (m) => (m[0] === "\\" ? m : "  \n"));
  const runs = [...s.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  const last = new Map(runs.map((x, k) => [x.n, k]));
  let out = "";
  let done = 0;
  for (let k = 0; k < runs.length; k++) {
    const { at } = runs[k];
    // A backquote after a backslash is a backquote; those after it may still open code.
    const typed = /\\*$/.exec(s.slice(Math.max(done, at - 20), at))[0].length % 2;
    const n = runs[k].n - typed;
    if (!n || (last.get(n) ?? -1) <= k) continue;
    let e = k + 1;
    while (runs[e].n !== n) e++;
    out += fix(s.slice(done, at + typed));
    done = runs[e].at + n;
    out += s.slice(at + typed, done);
    k = e;
  }
  return out + fix(s.slice(done));
}
// A line with the tabs among its marks and indent as spaces, to the next multiple of 4.
function tabs(line) {
  const lead = /^(?:[ \t>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))*/.exec(line)[0];
  if (!lead.includes("\t")) return line;
  let to = "";
  for (const ch of lead) to += ch === "\t" ? " ".repeat(4 - (to.length % 4)) : ch;
  return to + line.slice(lead.length);
}
const cells = (line) => line.trim().replace(/\\\|/g, "").replace(/^\||\|$/g, "").split("|").length;

const QUOTE = /^ {0,3}>[ \t]?/;
// The list item a line opens in what the quotes and items around it leave of it: its marker's
// text, or null. alone: no paragraph is open there, which only some items may end.
function itemOf(rest, alone) {
  const flat = rest.trimStart();
  if (indentOf(rest) > 3 || RULE_LINE.test(flat)) return null;
  const m = LIST_ITEM.exec(flat);
  if (!m || (!alone && (m[0].length === flat.length || !/^(?:[-*+]|1[.)])$/.test(m[1])))) return null;
  const gap = m[2] && m[0].length < flat.length && indentOf(m[2]) <= 4 ? m[2] : m[2].slice(0, 1);
  return rest.slice(0, rest.length - flat.length) + m[1] + gap;
}

// The Markdown of text's first end characters, piece by piece. Every line and tag of it is drawn,
// and no piece leaves a code block open. The quotes and list items around a line are followed as
// Markdown does, since what is code, and where a code block ends, depends on them.
export function* thinkPieces(text, end = text.length) {
  let out = [];
  let chars = 0;
  // The open quotes and list items, outermost first: { q, width, seg, bare, empty }. width: the
  // columns a line of an item is indented by; seg: what the line at hand has for it; bare: the piece
  // started inside this item, so its lines are not indented for it; empty: a bullet with nothing
  // after it, which a blank line ends.
  let nest = [];
  let para = -1; // where in out the open paragraph starts
  let fence = null; // { own, mark, info }: an open code block
  let head = null; // a table's first two lines
  let rows = 0; // the rows under them in this piece
  let blank = true;
  const add = (line) => { out.push(line); chars += line.length + 1; };
  const put = (rest) => add(nest.map((c) => (c.bare ? "" : c.seg)).join("") + rest);
  const flush = () => {
    if (para < 0) return;
    const s = inline(out.slice(para).join("\n"));
    out.length = para;
    out.push(...`${s.trimEnd()}  `.split("\n"));
    para = -1;
  };
  // The piece so far. The next one starts inside the first `kept` of nest.
  const take = (kept) => {
    flush();
    const md = out.join("\n");
    out = [];
    chars = 0;
    nest.slice(0, kept).forEach((c) => { c.bare = !c.q; });
    return md;
  };
  // A line of our own in all that is open: a code block's mark, or one that left the marks out.
  const mark = (line) => add(nest.map((c) => (c.q ? "> " : " ".repeat(c.bare ? 0 : c.width))).join("") + line);
  // How many of the quotes and items a line is still in, and what they leave of it.
  const within = (line) => {
    let rest = line;
    let held = 0;
    for (const c of nest) {
      const m = c.q ? QUOTE.exec(rest) : null;
      if (c.q ? !m : rest.trim() ? indentOf(rest) < c.width : c.empty) break;
      const left = c.q ? rest.slice(m[0].length) : dropIndent(rest, c.width);
      c.seg = rest.slice(0, rest.length - left.length);
      c.empty = false;
      rest = left;
      held++;
    }
    return { rest, held };
  };
  let at = 0;
  let carry = ""; // the marks and indent of a line that goes on
  while (at < end) {
    let to = text.indexOf("\n", at);
    if (to < 0 || to > end) to = end;
    const nl = to;
    let next = to + 1;
    let raw = carry;
    carry = "";
    // One endless line goes in parts, at a space.
    if (to - at > MOST) {
      const sp = text.lastIndexOf(" ", at + MOST);
      const word = sp > at + MOST / 2;
      to = word ? sp : whole(text, at + MOST);
      next = word ? to + 1 : to;
      carry = raw || /^[ \t>]*/.exec(text.slice(at, at + 40))[0];
    }
    raw += text.slice(at, to);
    if (raw.endsWith("\r")) raw = raw.slice(0, -1);
    at = next;
    if (!fence) raw = tabs(raw);
    if (fence && NOTE.test(raw)) { mark(fence.mark); fence = null; nest = []; add(""); }
    let { rest, held } = within(raw);
    // The quote or item that held the code block ended. Its end is written, since a piece that
    // started inside the item shows no end of it.
    if (fence && held < nest.length) { mark(fence.mark); fence = null; ({ rest, held } = within(tabs(raw))); }
    const all = held === nest.length;
    if (fence) {
      const ends = closesFence(rest, fence.mark);
      if (!ends && (chars >= PIECE || chars + raw.length > MOST)) {
        mark(fence.mark);
        yield take(held);
        mark(`${fence.own}${fence.mark}${fence.info}`);
      }
      put(rest);
      if (ends) fence = null;
      continue;
    }
    if (!rest.trim()) {
      if (chars > MOST) yield take(held);
      flush();
      nest.length = held;
      head = null;
      blank = true;
      put("");
      continue;
    }
    let item = itemOf(rest, para < 0 || !all);
    const flat = rest.trimStart();
    // A paragraph goes on over a line that leaves out the marks and indent around it.
    if (!all && para >= 0 && !item && !QUOTE.test(rest) && !(indentOf(rest) < 4 && (OPEN.test(rest) || HEADING.test(flat) || RULE_LINE.test(flat)))) {
      if (chars + raw.length > MOST) yield take(nest.length);
      if (para < 0) { para = out.length; mark(flat); } else mark(`    ${flat}`);
      continue;
    }
    if (!all) { flush(); head = null; nest.length = held; }
    const top = !nest.length && indentOf(rest) === 0;
    // Those it opens, as in "> 1. - text".
    while (item || (indentOf(rest) < 4 && QUOTE.test(rest))) {
      flush();
      head = null;
      const seg = item ?? QUOTE.exec(rest)[0];
      const left = rest.slice(seg.length);
      nest.push({ q: !item, width: item ? Math.max(seg.length, seg.trimEnd().length + 1) : 0, seg, bare: false, empty: !left.trim() });
      rest = left;
      item = rest.trim() ? itemOf(rest, true) : null;
    }
    const code = para < 0 && !head && indentOf(rest) >= 4;
    const inner = rest.trimStart();
    if (head && !inner.startsWith("|")) head = null;
    if (!code && !head && inner.startsWith("|")) {
      const to2 = text.indexOf("\n", nl + 1);
      const under = text.slice(nl + 1, to2 < 0 || to2 > end ? end : to2);
      if (under.length < MOST && RULE.test(under.replace(/^[\s>]*/, "").trimEnd()) && cells(under.replace(/^[\s>]*/, "")) === cells(inner)) { flush(); head = []; rows = -2; }
    }
    const soft = head?.length ? rows > 0 : blank && top;
    if (chars && ((chars + raw.length > MOST && !(head?.length && rows <= 0)) || (chars >= PIECE && soft))) {
      yield take(held);
      if (head?.length) { head.forEach(put); rows = 0; }
    }
    blank = false;
    // A bullet with nothing after it opens no paragraph.
    if (code || !inner) { put(rest); continue; }
    if (head) {
      const line = inline(rest);
      if (head.length < 2) head.push(line);
      rows++;
      put(line);
      continue;
    }
    const f = OPEN.exec(rest);
    if (f) { flush(); fence = { own: f[1], mark: f[2], info: f[3] }; put(rest); continue; }
    const alone = indentOf(rest) < 4 && (HEADING.test(inner) || RULE_LINE.test(inner));
    if (alone) flush();
    const addr = inner[0] === "[" && (ADDRESS.test(inner) || ADDRESS.test(text.slice(nl - inner.length, nl + 1000)));
    // Deep in a paragraph a line may be indented by any number. At a piece's start that is code.
    const lead = para < 0 ? rest.slice(0, rest.length - inner.length).slice(0, 3) : rest.slice(0, rest.length - inner.length);
    if (para < 0) para = out.length;
    put(`${lead}${addr ? "\\" : ""}${inner}`);
    // The line under a heading's text ends its paragraph too.
    if (alone || (indentOf(rest) < 4 && /^=+\s*$/.test(inner))) flush();
  }
  if (fence) mark(fence.mark);
  if (out.length) yield take(0);
}

// Where a text is cut to show its first n characters or so: at a paragraph's end in the last
// third, else at a line's, else at a word's.
export function thinkCut(text, n) {
  if (text.length <= n) return text.length;
  for (const [sep, from] of [["\n\n", n * 0.66], ["\n", n * 0.9], [" ", n * 0.9]]) {
    const at = text.lastIndexOf(sep, n);
    if (at > from) return at;
  }
  return whole(text, n);
}

// The pieces of a page ({ n } characters of text at most), kept on it: { list, shown, job }. Each
// call makes a few more until job is null. Until then the pieces the page had before stand in for
// those not made yet, so Show more, a turn that goes on and new link rules (ver) move nothing on
// screen. shown: how many characters list has. A page with more to show keeps its old figure until
// list has a piece past the old ones: the line with Show more goes as that piece comes, and not a
// draw before it, which would leave the page shorter than it was and the text slip down.
// piece(md): a piece as it is kept, with its links. asked is the timer's (tabview.js thinkTick):
// it asked for the next draw.
export function thinkPage(page, text, ver, piece, now = () => globalThis.performance?.now?.() ?? Date.now()) {
  if (page.text !== text || page.ver !== ver || page.of !== page.n) {
    const end = thinkCut(text, page.n);
    const was = text.startsWith(page.text ?? "") ? page.list ?? [] : [];
    const shown = was.length && page.shown < page.text.length ? page.shown : end;
    Object.assign(page, { text, ver, of: page.n, end, shown, job: thinkPieces(text, end), made: [], was, skip: 0, cut: false });
  }
  page.asked = false;
  // Herdr stopped a draw in the middle of a piece, which ends the job: it goes on after those made.
  if (page.cut) Object.assign(page, { job: thinkPieces(text, page.end), skip: page.made.length, cut: false });
  if (page.job) {
    const t0 = now();
    do {
      page.cut = true;
      const { value, done } = page.job.next();
      if (done) page.job = null;
      else if (page.skip > 0) page.skip--;
      else page.made.push(piece(value));
      page.cut = false;
    } while (page.job && now() - t0 < STEP_MS);
    page.list = page.job ? [...page.made, ...page.was.slice(page.made.length)] : page.made;
    if (!page.job || page.made.length > page.was.length) page.shown = page.end;
    if (!page.job) page.was = null;
  }
  return page;
}
