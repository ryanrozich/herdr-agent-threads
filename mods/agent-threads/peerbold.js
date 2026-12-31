// agent-threads: **bold** in a message another agent sent (sender kind "peer"). An agent writes
// Markdown, and a bubble draws plain lines (main.js youMd says why), so the marks are taken out
// here and the bubble draws the words between them in bold. Only what is drawn changes: the
// message itself (turn.prompt, for copy, search and pins) keeps its marks. No Herdr imports here.
import { PASTE_OPEN } from "./core/words.js";
import { headFit, tokenBreak, units } from "./ui.js";

// Bold letters are up to about this much wider, so a message with some wraps a little sooner and
// its lines are not cut at the bubble's edge (ui.js rowShape).
export const BOLD_WIDE = 1.06;

// A longer message shows as it was written: its bold words would be looked for in the one draw that
// lays the row out (Herdr stops a draw at about 50 ms). A hand-off seen in use had 4,064 at most.
export const BOLD_MAX = 8000;

const SPACE = /\s/;
// The marks count round words alone, narrower than Markdown, so a path (**/x.js, src/**), a sum
// (2**3) and a link stay as they are. A letter with two cases or a digit is part of a word.
const inWord = (c) => /[\w/\\*]/.test(c) || c.toLowerCase() !== c.toUpperCase();
const opens = (l, i) => (i === 0 || !(inWord(l[i - 1]) || /[)\]}]/.test(l[i - 1]))) && i + 2 < l.length && !/[\s/\\*]/.test(l[i + 2]);
const closes = (l, i) => !/[\s/\\*]/.test(l[i - 1]) && (i + 2 >= l.length || !(inWord(l[i + 2]) || /^(?:[([{]|\.\w)/.test(l.slice(i + 2, i + 4))));

// Where a line has "**" and no more stars beside it, inline code left out: a run of backticks up to
// the next run as long.
function starsIn(l) {
  const runs = [...l.matchAll(/`+|\*+/g)];
  const out = [];
  const alone = new Set();
  for (let k = 0; k < runs.length; k++) {
    const tok = runs[k][0];
    if (tok[0] === "*") { if (tok.length === 2) out.push(runs[k].index); continue; }
    if (alone.has(tok)) continue;
    let e = k + 1;
    while (e < runs.length && runs[e][0] !== tok) e++;
    if (e < runs.length) k = e;
    else alone.add(tok);
  }
  return out;
}
// A line's bold words, as [start, end] of the text between two marks. A mark goes with the next
// one or with none.
function marks(l) {
  const at = starsIn(l);
  const out = [];
  for (let k = 0; k + 1 < at.length;) {
    const [i, j] = [at[k], at[k + 1]];
    const both = opens(l, i) && closes(l, j) && !l.slice(i, j).includes("://");
    if (both) out.push([i + 2, j]);
    k += both || (opens(l, i) && !opens(l, j)) ? 2 : 1;
  }
  return out;
}

// Stand for the marks while the text is made into Markdown that escapes the rest (boldMd).
const ON = "\ue000";
const OFF = "\ue001";
const TAKEN = /[\ue000\ue001]/;
// A fence at any depth, in a quote or a list too: its marks are code.
const FENCE = /^(?:[\s>]|[-*+]\s|\d+[.)]\s)*(`{3,}(?!`)(?!.*`)|~{3,})([\s\S]*)$/;

// The message without its marks, for each of its characters whether it is bold, and the text with
// ON and OFF where the marks were: { text, on, md }, or null when nothing in it is bold. Fenced
// code stays as it is, and so does a whole message that holds a pasted block.
export function boldOf(raw) {
  const s = String(raw ?? "");
  if (s.length > BOLD_MAX || !s.includes("**") || TAKEN.test(s)) return null;
  const src = s.split("\n");
  if (src.some((l) => PASTE_OPEN.test(l.replace(/\r$/, "")))) return null;
  const on = [];
  const lines = [];
  const md = [];
  let fence = null;
  let any = false;
  const put = (t, b) => { for (let i = 0; i < t.length; i++) on.push(b); return t; };
  for (const l of src) {
    if (lines.length) on.push(false);
    const f = FENCE.exec(l);
    const found = fence || f ? [] : marks(l);
    if (!fence) fence = f?.[1] ?? null;
    else if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    let at = 0;
    let out = "";
    let m = "";
    for (const [a, b] of found) {
      out += put(l.slice(at, a - 2), false) + put(l.slice(a, b), true);
      m += `${l.slice(at, a - 2)}${ON}${l.slice(a, b)}${OFF}`;
      at = b + 2;
      any = true;
    }
    lines.push(out + put(l.slice(at), false));
    md.push(m + l.slice(at));
  }
  return any ? { text: lines.join("\n"), on, md: md.join("\n") } : null;
}

// boldOf a turn's message when another agent sent it, else null: not for a prompt typed here that a
// sender rule marked, nor for a command. Kept until the message changes.
const kept = new WeakMap();
export function bubbleBold(turn) {
  if (turn.sender?.kind !== "peer" || turn.sender.rule != null || turn.cmd) return null;
  let k = kept.get(turn);
  if (k?.raw !== turn.prompt) kept.set(turn, k = { raw: turn.prompt, b: boldOf(turn.prompt) });
  return k.b;
}

// Lines as drawn, cut from b.text (wrapped, spaces joined, a quote's ">" gone, "…" at a cut): each
// as its pieces [{ t, b }], or null for one with nothing bold. A line is found again by its first
// word, then letter by letter. from: where in b.text the last lines ended, for a list in parts.
export function boldLines(lines, b, from = { pos: 0 }) {
  return lines.map((l) => {
    const first = /\S+/.exec(l)?.[0].replace(/\u2026$/, "");
    if (first) { const i = b.text.indexOf(first, from.pos); if (i >= 0) from.pos = i; }
    const out = [];
    for (const c of l) {
      let is = false;
      if (SPACE.test(c)) is = b.on[from.pos] === true && SPACE.test(b.text[from.pos]);
      else {
        while (from.pos < b.text.length && SPACE.test(b.text[from.pos])) from.pos++;
        if (b.text.startsWith(c, from.pos)) { is = b.on[from.pos]; from.pos += c.length; }
      }
      const last = out[out.length - 1];
      if (last && last.b === is) last.t += c;
      else out.push({ t: c, b: is });
    }
    return out.some((p) => p.b) ? out : null;
  });
}

// A text cut inside each word wider than `per`, where a closed row cuts one too (ui.js rowLines).
function fitWords(text, per) {
  const out = [""];
  for (const w of text.split(/(\s+)/)) {
    let rest = w;
    while (units(rest) > per) {
      const head = tokenBreak(headFit(rest, per));
      if (!head || head === rest) break;
      out[out.length - 1] += head;
      out.push("");
      rest = rest.slice(head.length);
    }
    out[out.length - 1] += rest;
  }
  return out;
}

// An open message's parts (ui.js promptParts): each with a bold word gets `rows`: a line with one as
// its pieces, no word in them wider than `per` (ui.js units; a row wraps between words only), and
// the lines between those as one text, which wraps by itself. breaks: that text as drawn.
export function boldRows(parts, b, per, breaks) {
  const from = { pos: 0 };
  for (const p of parts) {
    const lines = boldLines(p.lines, b, from);
    if (!lines.some(Boolean)) continue;
    p.rows = [];
    let plain = [];
    const flush = () => { if (plain.length) p.rows.push(breaks(plain.join("\n")) || " "); plain = []; };
    lines.forEach((l, i) => {
      if (!l) { plain.push(p.lines[i]); return; }
      flush();
      p.rows.push(l.flatMap((x) => fitWords(x.t, per).map((t) => ({ t, b: x.b }))));
    });
    flush();
  }
}

// ui.js promptMd's Markdown of boldOf's md, with the marks back in. One whose partner was cut off
// is left out.
export const boldMd = (md) => md.replace(/\ue000([^\ue000\ue001\n]*)\ue001/g, "**$1**").replace(/[\ue000\ue001]/g, "");
