// A row with a very long text: split in steps, and drawn plainly where the reader is.
//
// Herdr stops a draw that runs past its time (about 50 ms). A reply of 200,000 characters is one
// row, hundreds of screens high, and splitting its text for Markdown took most of that time in one
// go. A stop threw the work away, so the next draw began again and was stopped again: the row
// stood in its plain form for 5, 10, then 20 seconds. That form sat at the row's foot, far under
// the reader, and the list looked empty.
import { div } from "gpui-kit";
import { theme } from "herdr";
import { now } from "./shared.js";
import { endsFence, escapeDollars, FENCE, mdChunks, splitTables } from "./ui.js";

const STEP = 10000; // characters split in one go; up to half as many more stay whole
const DRAW_MS = 12; // of one row's draw, for splitting
const LONG = STEP * 1.5;
const PLAIN_MAX = 12000; // characters of plain text in one draw

// Where the piece that starts at `from` ends: after a blank line outside fenced code.
function cutAt(md, from) {
  if (md.length - from <= LONG) return md.length;
  let fence = null;
  for (let at = from; ;) {
    const nl = md.indexOf("\n", at);
    if (nl < 0) return md.length;
    const line = md.slice(at, nl);
    at = nl + 1;
    if (fence) { if (endsFence(line, fence)) fence = null; }
    else if (line.trim()) fence = FENCE.exec(line);
    else if (at - from >= STEP) return at;
  }
}

// The text's Markdown chunks, or null when a row's draw, or a timed call, has had its time: what is
// split so far stays, and splitDue asks for one more draw. A stop runs no finally, so each step is
// kept by one set.
export function splitOn(p, md, timed = false) {
  const text = String(md ?? "");
  const jobs = (p.mdJobs ??= new Map());
  const end = timed || p.drawingRow ? now() + DRAW_MS : Infinity;
  let { at, parts } = jobs.get(text) ?? { at: 0, parts: [] };
  do {
    if (at && now() > end) { p.splitDue = true; return null; }
    const to = cutAt(text, at);
    parts = parts.concat(mdChunks(escapeDollars(text.slice(at, to))));
    at = to;
    if (at < text.length) jobs.set(text, { at, parts });
    if (jobs.size > 8) jobs.delete(jobs.keys().next().value);
  } while (at < text.length);
  jobs.delete(text);
  return parts;
}

// Whether a closed turn's reply can be measured out of view (the probe) in this draw: its long
// texts are split, by a few steps here if need be. In one go it stopped the whole draw.
export function splitReady(p, r) {
  if (r.kind !== "cmd" || r.md.length <= LONG) return true;
  const texts = p.tableExtra(r) > 0 ? splitTables(r.md).map((x) => x.text) : [r.md];
  return texts.every((x) => x.length <= LONG || p.mdParts(x, true));
}

const textOf = (x) => x?.shape?.md ?? x?.md ?? "";

// Where row i stands in the list, for its plain form: y from the list's top edge, its height h,
// the list's height H. foot: whether the plain form sits at the row's foot, next to the rows under
// it. A long row does only when its end is what the reader sees.
export function plainPlace(p, x, i, slots, h) {
  const H = p.listH || 800;
  const y = p.slotPre(slots)[i] - p.offNow();
  const long = textOf(x).length > LONG;
  p.plainAt = { y, h, H, long, drawn: false, foot: !long || (y < 0 && y + h < 2 * H) };
  return p.plainAt;
}

// A Markdown text as plain text. Of a long row only the part in view, a screen more on each side,
// placed by its share of the row's height.
export function plainMd(p, md) {
  const text = String(md ?? "");
  const el = div().w_full().text_color(theme().foreground);
  const a = p.plainAt;
  if (!a?.long || text.length <= LONG) return el.child(text);
  a.drawn = true;
  const n = Math.min(PLAIN_MAX, Math.ceil((3 * a.H * text.length) / a.h));
  if (a.foot) return el.child(text.slice(-n));
  const share = Math.min(1, Math.max(0, -a.y - a.H) / a.h);
  const from = share ? text.lastIndexOf("\n", share * text.length) + 1 : 0;
  return el.pt(Math.round((from / text.length) * a.h)).child(text.slice(from, from + n));
}

// A row stopped in its plain form too: nothing, but for a long one its text alone, since a blank
// one leaves the reader with an empty list.
export const barest = (p, x) => (p.plainAt.long ? p.readBlock(div()).child(plainMd(p, textOf(x))) : div());
