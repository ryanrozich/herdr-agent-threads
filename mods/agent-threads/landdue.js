// A jump's place, kept until the Chat's list has been laid out with it (landDue). A jump asks for
// its row 16 ms on at the earliest, so the layout before that still has the old place at the top
// (topKey). When Herdr stops the drawing of a row then, the list is made again (rowCut): it goes
// to the jump's place, not to the one the reader left.
import { now } from "./shared.js";

const LAND_DUE_MS = 1500;

// The jump st of pane p lands now, at this row. What it waited for (until, opened) is over. Null
// for the list's own ask for the row at its top (rowCut own, keepRow keep): topKey names that one,
// and a page that comes then keeps it at its px (keepRow).
export function landingAt(p, st, row) {
  if (st.own || st.keep) return null;
  const { until, opened, held, person, ...to } = st;
  return { ...to, row, landN: p.landN ?? 0, wheels: p.wheelN ?? 0, landedAt: now() };
}

// Whether a layout over range of rows has the jump's row in it: the jump is over then.
export function landingSeen(due, rows, range) {
  for (let i = range.start; i < range.end; i++) if (rows[i]?.key === due.row) return true;
  return false;
}

// The jump no layout has shown yet, to ask for again, or null: none after the reader's wheel or
// a newer scroll (the end asked for since, too), nor long after it, nor when its row is gone.
// moved: the turns have new numbers (hold.js keepRow) and the rows are still the ones before that,
// so a turn's row is not looked for: a jump whose turn went is let go already (shiftKeys).
export function landingDue(p, moved = false) {
  if (!p.landDue || p.toBottom) return null;
  const { row, landN, wheels, landedAt, ...st } = p.landDue;
  const over = landN !== (p.landN ?? 0) || wheels !== (p.wheelN ?? 0) || now() - landedAt > LAND_DUE_MS;
  if (over) return null;
  return (moved && /\d:-?\d/.test(row)) || p.rowIndex(row) >= 0 ? st : null;
}

// Where the reader is in the list as Herdr last laid it out, for the list made again after a row's
// drawing was stopped (rowCut): the top of the first turn's row, y px from the list's top edge,
// landed in the next draw's own layout (landLate). With only that row's top asked for, a reader
// deep in a tall part of an open reply was taken up to where the part starts. Null where no place is
// noted (the pins, the outline): there it is the row's top. A wheel since that layout moved the
// list, and the place with it. stay: it is the place kept for the reader (main.js stayDue), so older
// turns that come in before that draw is laid out move with it still.
// A landing left to that draw already goes there still, unless the wheel or a newer scroll ended it.
export function cutPlace(p) {
  const late = p.landLate;
  if (late && late.wheels === (p.wheelN ?? 0) && late.landN === p.landN) return late;
  const s = p.stay;
  if (!s || p.rowIndex(s.head) < 0) return null;
  return { key: s.head, y: s.headY - (p.offNow() - s.off), wheels: p.wheelN ?? 0, landN: p.landN, stay: true };
}
