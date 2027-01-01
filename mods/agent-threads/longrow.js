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
import { endsFence, escapeDollars, FENCE, mdChunks, PIPE_ROW, ROW, splitTables, TABLE_RULE } from "./ui.js";

export const STEP = 10000; // characters split in one go; up to half as many more stay whole
export const LINE = 32; // what a line costs beside its characters, in characters: short code lines cost by the line
const DRAW_MS = 12; // of one row's draw, for splitting
export const LONG = STEP * 1.5;
const PLAIN_MAX = 12000; // characters of plain text in one draw
const LINE_BACK = 1000; // how far back a line's start is looked for: one line can be many screens

// Where the piece that starts at `from` ends: after a blank line, or after any line where there is
// none for long. Inside fenced code or a table the next piece starts with its first lines again
// (head), and a code's piece is closed (foot), as splitBlock does. was: the block the piece
// starts in.
function cutAt(md, from, was) {
  if (md.length <= LONG) return { to: md.length };
  let block = was;
  let cost = 0;
  for (let at = from; ;) {
    const nl = md.indexOf("\n", at);
    if (nl < 0) return { to: md.length };
    const line = md.slice(at, nl);
    at = nl + 1;
    cost += line.length + LINE;
    if (block?.fence) { if (endsFence(line, block.fence)) block = null; }
    else if (!line.trim()) {
      block = null;
      if (cost >= STEP) return { to: at };
    } else if (!(block && PIPE_ROW.test(line))) {
      const fence = FENCE.exec(line);
      const rule = PIPE_ROW.test(line) ? md.slice(at, Math.max(at, md.indexOf("\n", at))) : "";
      block = fence ? { fence, head: `${line}\n`, foot: `${fence[1]}${fence[2]}\n` }
        : rule.includes("|") && TABLE_RULE.test(rule) ? { head: `${line}\n${rule}\n`, foot: "" } : null;
    }
    if (cost < LONG) continue;
    const end = md.indexOf("\n", at);
    const next = md.slice(at, end < 0 ? md.length : end);
    // Not just before a fence's end or a blank line in it, nor between a table's head and its rule.
    // After a table's last row its head is not written again. Each would draw an empty block.
    if (block?.fence ? !next.trim() || endsFence(next, block.fence) : block && md.startsWith(block.head, at - line.length - 1)) continue;
    return { to: at, block: block?.fence || PIPE_ROW.test(next) ? block : null };
  }
}

// The text's Markdown chunks, or null when a row's draw, or the time `until`, is over: what is
// split so far stays, and splitDue asks for one more draw. A stop runs no finally, so each step is
// kept by one set.
export function splitOn(p, md, until = 0) {
  const text = String(md ?? "");
  const jobs = (p.mdJobs ??= new Map());
  const end = until || (p.drawingRow ? now() + DRAW_MS : Infinity);
  let { at, parts, block } = jobs.get(text) ?? { at: 0, parts: [], block: null };
  do {
    if (at && now() > end) { p.splitDue = true; return null; }
    const cut = cutAt(text, at, block);
    parts = parts.concat(mdChunks(escapeDollars(`${block?.head ?? ""}${text.slice(at, cut.to)}${cut.block?.foot ?? ""}`)));
    at = cut.to;
    block = cut.block;
    if (at < text.length) jobs.set(text, { at, parts, block });
    if (jobs.size > 8) jobs.delete(jobs.keys().next().value);
  } while (at < text.length);
  jobs.delete(text);
  return parts;
}

// Whether the long ones of these texts ({ text }) are split, by a few steps here if need be: one
// time for all of them, as a reply can hold a dozen.
export function textsReady(p, texts) {
  const until = now() + DRAW_MS;
  return texts.every((x) => x.text.length <= LONG || p.mdParts(x.text, until));
}
// Whether a closed turn's reply can be measured out of view (the probe) in this draw. Split in one
// go there, it stopped the whole draw.
export const splitReady = (p, r) => r.kind !== "cmd" || r.md.length <= LONG
  || textsReady(p, p.tableExtra(r) > 0 ? splitTables(r.md) : [{ text: r.md }]);

const textOf = (x) => x?.shape?.md ?? x?.md ?? "";

// Where row i stands in the list, for its plain form: y from the list's top edge, its height h,
// the list's height H. foot: whether the plain form sits at the row's foot, next to the rows under
// it. A long row does only when its end is what the reader sees.
export function plainPlace(p, x, i, slots, h) {
  const H = p.listH || 800;
  const y = p.slotPre(slots)[i] - p.offNow();
  const long = textOf(x).length > LONG;
  p.plainAt = { y, h, H, long, over: long ? overReply(p, x) : 0, drawn: false, foot: !long || (y < 0 && y + h < 2 * H) };
  return p.plainAt;
}

// What stands over the reply in its row (rowItem): the message with the strip under it, and the
// work line. The reply's place is told from there, or a long message pushed it out of the view.
function overReply(p, x) {
  if (!x.shape) return 0;
  const strip = p.stripTop(x); // null: no message in this row
  return (strip == null ? ROW.GAP : strip + ROW.META + ROW.GAP) + ROW.LINE + ROW.GAP;
}

// The part of a long text from just over the view on, placed by its share of the text's height h,
// whose top is y under the list's top. As much as one draw takes, not by the share of characters
// that fits: a code block of short lines makes the text high, and the prose beside it then ended
// over the view.
function partInView(el, text, y, h, H) {
  if (text.length <= PLAIN_MAX) return el.child(text);
  const share = Math.min(1, Math.max(0, -y - H / 4) / h);
  const to = Math.floor(share * text.length);
  const nl = text.lastIndexOf("\n", to) + 1;
  const from = to - nl > LINE_BACK ? to : nl;
  return el.pt(Math.round((from / text.length) * h)).child(text.slice(Math.min(from, text.length - PLAIN_MAX), from + PLAIN_MAX));
}
const plain = () => div().w_full().text_color(theme().foreground);

// A Markdown text as plain text, of a long row only the part in view.
export function plainMd(p, md) {
  const text = String(md ?? "");
  const a = p.plainAt;
  if (!a?.long || text.length <= LONG) return plain().child(text);
  a.drawn = true;
  return a.foot ? plain().child(text.slice(-PLAIN_MAX)) : partInView(plain(), text, a.y + a.over, a.h - a.over, a.H);
}

// A row stopped in its plain form too: nothing, but for a long one its text alone, since a blank
// one leaves the reader with an empty list. Its message as well, in the height it has.
export function barest(p, x) {
  const a = p.plainAt;
  if (!a.long) return div();
  const ask = x.fold === "folded" ? "" : String(x.turn?.prompt ?? "");
  return p.readBlock(div()).when(a.over > 0 && !a.foot, (el) => el.child(partInView(plain().h(a.over).overflow_hidden(), ask, a.y, a.over, a.H)))
    .child(plainMd(p, textOf(x)));
}
