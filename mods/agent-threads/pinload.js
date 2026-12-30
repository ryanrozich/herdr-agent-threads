// agent-threads: a Pinned pane on a session held by its end (endwin.js) asks for a pin from before
// the turns held by its stable id (turn { turn_id }, revision 3 of turn), and holds that turn
// beside the run (core/held.js), with none of the turns between. One request at a time for a
// session. No Herdr imports and no timers. Tested under bun (test/pins-alone.test.js).
//
// w is the session's window (endwin.js winOf), and has here: pinOut (who asks now, { pane, at },
// at the time of its last sign of life), pinWait (when the next may be asked for), pinFails, and
// pinHad, by pin id: true (asked for and held), false (the session has no such turn) or "big" (it
// did not fit the window's budget). It goes with the window, so a server that is another one is
// asked once more for each pin: versions of two servers cannot be compared.
import { deadRead, droppedOf, putApart } from "./budget.js";
import { apartOf, turnBy } from "./core/held.js";
import { parseSeq } from "./server/protocol.js";

export const PIN_REV = 3;
const OFF = new WeakSet();
export const pinsById = (caps) => (caps?.turn?.rev ?? 0) >= PIN_REV && !OFF.has(caps);
// Whether pin's turn has no time (core/ids.js turnId). Such an id counts the same prompts before it,
// so it is known for sure only with every turn held.
export const timeless = (pin) => String(pin.id).startsWith("-|");
// The turn that has the answer of turn t, by its number, or null.
const answerOf = (t) => t.answeredIn ?? t.answeredBy ?? null;

// The pin to ask for now, or null. pins: a Pinned pane's, { pin, turn }. One not held, and one held
// beside the run since before this window.
export function wantPin(w, pins) {
  if ((w?.pinOut && !w.pinOut.pane.forgotten && !deadRead(w.pinOut)) || (w?.pinWait ?? 0) > Date.now()) return null;
  const had = (pin) => w?.pinHad?.get(pin.id);
  return pins.find(({ pin, turn }) => !timeless(pin) && (turn ? turn.n < 1 && had(pin) == null : (had(pin) ?? true) === true))?.pin ?? null;
}
// Asks for pin and holds it, with the turn that has its answer when that one is not held either.
// io: endwin.js's, with turn(fields, first) (one whole turn, or null; first is given the reply it
// starts with), win() (the session's window now) and waits (the pauses after a failure). How long
// to wait before the next one, in ms, or "read": the pane is to read the session first.
export async function loadPin(s, w, pin, io) {
  const by = { pane: io.pane, at: Date.now() };
  w.pinOut = by;
  w.pinHad ??= new Map();
  const live = () => io.live() && io.win() === w && w.pinOut === by && droppedOf(s) > 0 && Boolean(s.cursor);
  const wait = (ms = io.waits[Math.min(w.pinFails = (w.pinFails ?? 0) + 1, io.waits.length) - 1]) => { w.pinWait = Date.now() + ms; return ms; };
  const other = () => { const ms = wait(); return io.reads ? "read" : ms; };
  try {
    let r = null;
    const beat = (x) => { by.at = Date.now(); if (x) r = x; };
    const t = await io.turn({ turn_id: pin.id }, beat);
    if (!live()) return 0;
    if (!t) {
      // No such turn, once the server has read the whole file.
      if (r?.n !== null || r.loaded === false || r.missing) return wait();
      w.pinHad.set(pin.id, false);
      return 0;
    }
    const n = answerOf(t);
    const more = n != null && n <= droppedOf(s) && !turnBy(s.turns, n - droppedOf(s)) ? await io.turn({ n }, () => beat()) : null;
    if (!live()) return 0;
    // What the text is as of. The state the pane has read to, and the one of a reply it is taking in
    // now (srvV), may have skipped a change to this turn, which was not held: older text than
    // that is asked for again. Every later change comes with the pane's reads (main.js serverPull).
    const a = parseSeq(s.cursor.seq);
    const b = parseSeq(r.cursor?.seq);
    if (!a || !b || (r.cursor.head ?? null) !== (s.cursor.head ?? null)) return other();
    // Another server: the pane's read finds it out, and asks again. Nothing reads a session above the
    // one the pane reads, so there the turn is as new as any.
    if (a.gen !== b.gen) { if (io.reads) return other(); } else if (b.version < Math.max(a.version, s.srvV ?? 0)) return wait(0);
    const cut = droppedOf(s);
    // In the run by now, or newer than the pane has read to.
    if (t.n > cut) return wait();
    for (const x of [more, t]) {
      if (!x || x.n > cut) continue;
      io.mark(x);
      putApart(s, x, x === t ? pin.id : null);
    }
    w.pinHad.set(pin.id, true);
    w.pinFails = 0;
    if (io.guard()) return 0;
    if (!apartOf(s.turns)?.has(t.n)) w.pinHad.set(pin.id, "big");
    io.done();
    return 0;
  } catch (e) {
    // A server that does not answer a turn by its id after all: the pages before are asked for.
    if (e?.code === "bad_request" || e?.code === "unknown_op") { if (io.caps) OFF.add(io.caps); return 0; }
    return live() ? wait() : 0;
  } finally {
    if (w.pinOut === by) w.pinOut = null;
    w.pinSeen = (w.pinSeen ?? 0) + 1;
  }
}
// The turns beside the run that stay: the ones of pins (every Pinned pane's of the session) and the
// ones with their answers. null when all of them do.
export function pinnedApart(s, pins) {
  const apart = apartOf(s.turns);
  if (!apart) return null;
  const keep = new Set();
  for (const { turn } of pins) if (turn && turn.n < 1) keep.add(turn).add(apart.get(answerOf(turn)));
  return [...apart.values()].every((t) => keep.has(t)) ? null : keep;
}
