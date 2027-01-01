// Which rows need their text first in a long session, and how long the rest is waited for. A closed
// turn's row is a blank of one line until its text is laid out (main.js blankShape), a few rows a
// draw. On a slow computer a draw has time for one, and Herdr stops many draws.

// A session read shows its list once every row has its text, so that nothing moves above the view.
// That can take minutes in a long one. Past this time from the first draw with every row built, the
// rows in view are enough: the others get their text while the list shows, as older turns that come
// in do. Short, as the loading state says 100% by then: 10 s more got 70 of 2,500 rows their text.
export const OPEN_ALL_MS = 1000;
// A scroll to a turn waits for the text of the rows it lands on for so long: longer than the pause
// after a stopped draw (CUT_MS), in which no row gets any.
export const JUMP_TEXT_MS = 6000;
// The rows out of view get no text while a scroll waits, nor for so long after it is taken: its
// asks for the row come 16 and 48 ms on, and rows growing above it in between moved it.
export const LAND_MS = 250;

// Whether p's list may show though some rows still wait. rows: the list's items.
export function openEnough(p, rows) {
  const o = p.opening;
  o.builtAt ??= Date.now();
  if (Date.now() - o.builtAt < OPEN_ALL_MS || !p.viewRange) return false;
  const waits = new Set((p.staleRows ?? []).map((i) => p.baseRows[i]?.key));
  return !rows.slice(...p.viewRange).some((r) => waits.has(r.key));
}

// Whether the rows wait for their first text alone, or have just got it (textInView). While rows are
// built, or change to another width, scrolls wait as before. Worked out once for each list of them.
export function filling(p) {
  const list = p.staleRows;
  if (p.rowJob || !list?.length) return false;
  if (p.fillList !== list) {
    p.fillList = list;
    p.fillOk = true;
    for (let k = 0; k < list.length && p.fillOk; k++) {
      const r = p.baseRows[list[k]];
      p.fillOk = Boolean(r?.shape && (r.shape.blank || r.shape === p.keptShape(r.turn)));
    }
  }
  return p.fillOk;
}

// The rows with no text yet that the scroll p.scrollTo would show, its own first: up and down from
// it as far as the pane is high, to the first such row each way. Landed on them, its turn went out
// of view as the ones over it grew to their height. Not a row that only a new build can show (pasted
// images), nor for a scroll that keeps the place at the top (trimmedCurrent, rowCut).
// st: another scroll than that one, the one to make again (jumpAgain).
export function jumpBlanks(p, st = p.scrollTo) {
  if (!st || st.keep || st.own || p.toBottom || p.view === "pinned") return [];
  const rows = p.rowsMemo ?? [];
  const i = rowOf(p, st);
  if (i < 0) return [];
  const blank = (r) => Boolean(r.shape?.blank && r.turn && !p.keptShape(r.turn)?.thumbs);
  if (blank(rows[i])) return [rows[i]];
  const out = [];
  for (const d of [-1, 1]) {
    for (let k = i + d, h = 0; k >= 0 && k < rows.length && h < p.listH; k += d) {
      if (blank(rows[k])) { out.push(rows[k]); break; }
      h += p.slotsMemo?.[k] ?? 0;
    }
  }
  return out;
}
// Those of them that move its row: its own and the ones over it. The ones under it do not.
const blanksOver = (p, st) => jumpBlanks(p, st).filter((r) => p.rowIndex(r.key) <= rowOf(p, st));
// The row that the scroll st goes to, or -1.
function rowOf(p, st) {
  let i = -1;
  for (const k of [st.key, ...(st.or ?? []), st.head]) if (k != null && i < 0) i = p.rowIndex(k);
  return i;
}
// Whether p's scroll waits for them (true) or is taken now (false). Null when that is not for this
// to say: no scroll, or rows that wait for more than their first text. By a clock of its own
// (textSince), from the first scroll that waits until none does: the digits of a number typed are
// a scroll each, and so is each press of a key held.
export function jumpWaits(p) {
  const st = p.scrollTo;
  if (!st || st.keep || p.view === "pinned" || !filling(p)) return null;
  // A list made anew where it was (rowCut): nothing else holds the place until it is taken.
  if (st.own) return false;
  if (p.toBottom) return null;
  if (!(st.again ? blanksOver(p, st) : jumpBlanks(p)).length) {
    // Their heights are only estimated in the draw that gives them their text, and a landing at the
    // top worked out from those missed its row by a screen: so it waits for the next draw, which has
    // their measures. Not a step's, which is centred by the list itself: with a key held they come fast.
    const next = Boolean(st.waited) && st.how !== "center";
    st.waited = false;
    p.textSince = null;
    return next;
  }
  st.waited = true;
  const waits = Date.now() - (p.textSince ??= Date.now()) < JUMP_TEXT_MS;
  if (!waits) p.landText = owed(p, st);
  return waits;
}
// A jump taken with no text on its rows yet (landText), to be made again once they have theirs: Herdr
// can stop draws for longer than it waits. Until then the row at the top edge keeps its place, and the
// rows growing under it pushed the turn jumped to out of view. landN is the landing it gets in this draw.
// read: the turn has its own text, and only rows by it have none, so the reader can be reading it.
function owed(p, { until, opened, held, person, resume, ...st }) {
  return { ...st, flash: false, landN: (p.landN ?? 0) + 1, read: jumpBlanks(p, st)[0] !== p.rowsMemo[rowOf(p, st)], ...placeOf(p) };
}
// Whether the top of the row that st goes to is in the pane, an edge of it aside: counted from the
// row that keeps its place (stay), as the list's offset is from before the text that came.
const EDGE = 40;
function inView(p, st) {
  const i = rowOf(p, st);
  const j = p.stay ? p.rowIndex(p.stay.key) : -1;
  if (i < 0 || j < 0) return false;
  let y = p.stay.y;
  for (let k = j; k < i; k++) y += p.slotsMemo[k];
  for (let k = i; k < j; k++) y -= p.slotsMemo[k];
  return y >= 0 && y < p.listH - EDGE;
}
// What changes when the reader goes elsewhere, and whether it has since. A press counts from its start:
// a drag that selects text is a move (readerMoves) only on its release.
const placeOf = (p) => ({ wheels: p.wheelN ?? 0, moves: p.readerMoves ?? 0, holds: p.holds ?? 0, sel: p.sel, press: p.pressAt });
const wentOn = (p, was) => {
  const here = placeOf(p);
  return was.wheels !== here.wheels || was.moves !== here.moves || was.holds !== here.holds || was.sel !== here.sel
    || Boolean(here.press && here.press !== was.press);
};
// That jump again, as a scroll of this draw, with the text there of the rows that move it. Let go when
// the reader has gone elsewhere since, or another scroll has come, and when the turn they may be
// reading is in view: it stays where it is.
// Herdr can stop the draw that makes the jump again, and the list then goes back to where it was. So
// whether the turn came into view is looked at once more after its landing, and the jump made up to
// JUMPS times in all.
const JUMPS = 3;
export function jumpAgain(p, cx) {
  const was = p.landText;
  if (!was) return;
  const went = wentOn(p, was);
  // On its way: a stopped draw can land it twice. Not once the reader has gone on.
  if (p.scrollTo?.again) {
    if (!went) { was.landN = (p.landN ?? 0) + 1; return; }
    p.scrollTo = p.landText = null;
    if (p.renderWant) p.renderWant.scrollTo = null;
    return;
  }
  const { landN, wheels, moves, holds, sel, press, read, seen, made = 0, ...st } = was;
  const gone = went || p.scrollTo || p.toBottom || p.follow || p.view === "pinned" || landN !== p.landN;
  if (!gone) {
    if (p.anchor || blanksOver(p, st).length) return;
    // The next draw has the measures of the text just in, and one after the landing's asks the place.
    const wait = made ? LAND_MS : 0;
    if (read && seen == null) { was.seen = Date.now(); p.after(cx, wait, (cx) => cx.notify()); return; }
    if (read && Date.now() - seen < wait) return;
  }
  p.landText = null;
  if (gone || (read && inView(p, st)) || made === JUMPS) return;
  p.scrollTo = { ...st, again: true };
  // A render Herdr stops asks for it again, as for one that was there as the render began (main.js).
  if (p.renderWant) p.renderWant.scrollTo = p.scrollTo;
  p.landText = { ...was, read: true, seen: null, made: made + 1, landN: (p.landN ?? 0) + 1 };
}
// Whether the rows out of view wait with their text for a scroll: until it is taken and has landed.
export function fillWaits(p) {
  if (!p.scrollTo) p.textSince = null;
  if ((p.landN ?? 0) !== p.fillN) { p.fillN = p.landN ?? 0; p.fillAt = Date.now(); }
  const on = p.scrollTo ? !p.toBottom : Date.now() - p.fillAt < LAND_MS;
  return on && !p.follow && p.view !== "pinned" && filling(p);
}
// After a draw Herdr stopped the next ones are plain for up to 5 s, and lay no text out (main.js
// shapeMax): the turns in view stood there without words for as long. They get theirs in the plain
// draws too, the turn jumped to first, as far as such a draw has time. Not once one that did so was
// stopped as well: then they wait for the end of that pause, as a text too long for a draw would stop
// each of them (a long message: a long reply is counted in steps, longturn.js). Nor a long one before the pane knows from another how long such a text takes: by
// FIRST_RATE, in ms a character, as the first was seen to take, it has no room in a plain draw.
// While the turn jumped to has no text yet (landText), the ones over it get none either: they would
// push it out of view.
const FIRST_RATE = 3e-4;
export function wordsInPause(p, cx) {
  const was = p.wordsAt;
  if (was && p.renders === was.draw + 1 && (p.renderCuts ?? 0) > was.cuts) p.wordsOff = p.cutUntil;
  if (p.wordsOff === p.cutUntil || p.follow || !filling(p)) return;
  const to = p.landText ? rowOf(p, p.landText) : -1;
  const over = p.rowsMemo?.[to]?.shape?.blank ? to : 0;
  const [a, z] = p.viewRange ?? [0, 0];
  const rows = jumpBlanks(p, p.scrollTo ?? p.landText).concat((p.rowsMemo ?? []).slice(Math.max(a, over), z));
  const left = () => rows.filter((r) => p.baseRows[p.baseIndex.get(r.key)]?.shape?.blank).length;
  const had = left();
  if (!had) return;
  p.wordsAt = { draw: p.renders, cuts: p.renderCuts ?? 0 };
  p.light = false;
  p.longTurnDue = false;
  // A stop runs no finally: each render sets light anew, and nothing else is kept on the pane.
  try { p.textInView(true, FIRST_RATE, rows); } finally { p.light = true; }
  // No draw is asked for to try again the ones it had to leave, but for a long reply that came on.
  if (left() < had || p.longTurnDue) p.after(cx, 16, (cx) => cx.notify());
}
