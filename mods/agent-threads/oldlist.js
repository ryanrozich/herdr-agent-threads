// The list drawn before a draw that Herdr stopped. Herdr lays it out once more, maybe more than
// once, and it takes the scroll the stopped draw asked for to keep the reader's place (stayPut).
// That scroll was worked out for the new rows' heights, one of them cut short for it, so on the old
// ones it shows another part of the session, which was then taken for the reader's place.
// And when the turns got new numbers in between (a page of older turns, a trim), its rows have keys by
// the old ones: a place noted from them names another turn, a whole page away.

// How often the pane's keys had moved when a draw made a list of these heights.
const MOVES = new WeakMap();
export function listMade(p, slots) {
  p.listNew = slots;
  MOVES.set(slots, p.keyMoves ?? 0);
}
// Whether the list laid out now, with these heights, is such a one. Nothing on screen is noted from
// it then, until the next draw puts the place back: only where the list is.
export function oldLaid(p, slots, range) {
  const st = p.stay;
  const took = p.scrollAsk?.stay;
  // The newest draw's own heights: the last made while it is open, else those of its list. A stop
  // can come after the draw's end too, before Herdr has laid that list out.
  const own = slots === (p.renderOpen ? p.slotsMemo : p.listNew);
  // A landing asked for by the heights of the stopped draw (landLate) is not over with this one.
  if (!own && p.landLate) p.landLate.done = false;
  // Also when it is still the newest list: the draw that makes the next one was stopped before that.
  const renamed = MOVES.has(slots) && MOVES.get(slots) !== (p.keyMoves ?? 0);
  if (renamed && !(st && took)) { p.trackOff(slots, range); return true; }
  if (!renamed && (own || !st || !(took || p.oldTook === slots))) return false;
  // What the reader wheeled since the place was noted. The scroll had it in it.
  const wheel = took ? (p.listOff ?? 0) - st.off : 0;
  p.trackOff(slots, range);
  if (!took) return true;
  p.oldTook = slots;
  p.stay = { ...st, y: st.y - wheel, end: st.end - wheel, headY: st.headY - wheel, headEnd: st.headEnd - wheel, off: p.listOff ?? 0, at: null };
  return true;
}
