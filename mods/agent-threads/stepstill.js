import { filling } from "./textwait.js";

// A scroll to a turn (scrollTo) while rows above the view still get their text (textwait.js). The
// list keeps its offset in px, so a row that got its height since the last layout moves the view.
// For a reader who asked for nothing the pane makes up for that in the same draw (stayPut), but not
// with a scroll on its way: that says where to be. It says so 16 ms later, though, or once its own
// rows have their text, and until then the list showed other turns.

// Whether p's list has other rows or heights than at its last layout while rows get their first text.
// Other changes land as they did. rows, slots: those of the draw before (endRows, endSlots).
export function heightsNew(p, rows, slots) {
  return Boolean(rows && slots) && (p.rowsMemo !== rows || p.slotsMemo !== slots) && filling(p);
}

// What is on screen stays where it is in this draw, whether the scroll waits or was taken by it and
// asks for its row in the next ones. Not when it asked in this one (stayDue: scrollAsk), as for a
// turn just opened.
export function stillHere(p, cx) {
  const st = p.scrollTo;
  p.scrollTo = null;
  try {
    if (p.stayDue(p.rowsMemo, p.slotsMemo)) p.stayPut(p.rowsMemo, p.slotsMemo, cx);
  } finally { p.scrollTo = st; }
}
