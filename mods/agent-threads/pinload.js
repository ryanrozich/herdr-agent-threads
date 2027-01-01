// agent-threads: a Pinned pane on a session held by its end (endwin.js) asks for a pin from before
// the turns held by its stable id (turn { turn_id }, revision 3 of turn), and holds that turn
// beside the run (core/held.js), with none of the turns between. One request at a time for a
// session. No Herdr imports and no timers. Tested under bun (test/pins-alone.test.js).
//
// w is the session's window (endwin.js winOf), and has here: pinOut, who asks now ({ pane, at, passed }:
// the time of its last sign of life, and the turns that changed since, passed),
// and pins, by pin id: { had, at, fails }, at the time from which it may be asked for again. had is
// true (asked for and held), false (the session has no such turn), "big" (it did not fit the
// window's budget) or "page" (its id does not find it: the pages before are asked for). It goes
// with the window, so a server that is another one is asked once more for each pin: versions of
// two servers cannot be compared.
import { deadRead, dropApart, droppedOf, idsBefore, putApart } from "./budget.js";
import { apartOf, turnBy } from "./core/held.js";
import { givenId, turnIds } from "./core/ids.js";
import { parseSeq } from "./server/protocol.js";

export const PIN_REV = 3;
const OFF = new WeakSet();
export const pinsById = (caps) => (caps?.turn?.rev ?? 0) >= PIN_REV && !OFF.has(caps);
// Whether pin's turn has no time (core/ids.js turnId). Such an id counts the same prompts before it,
// so it is known for sure only with every turn held.
export const timeless = (pin) => String(pin.id).startsWith("-|");
// The turn that has the answer of turn t, by its number, or null.
export const answerOf = (t) => t.answeredIn ?? t.answeredBy ?? null;

// The pin to ask for now, or null. pins: a Pinned pane's, { pin, turn }. One not held, and one held
// beside the run since before this window.
export function wantPin(w, pins) {
  if (w?.pinOut && !w.pinOut.pane.forgotten && !deadRead(w.pinOut)) return null;
  return pins.find(({ pin, turn }) => {
    const { had, at = 0 } = w?.pins?.get(pin.id) ?? {};
    return !timeless(pin) && at <= Date.now() && (turn ? turn.n < 1 && had == null : (had ?? true) === true);
  })?.pin ?? null;
}
// A read of s brought turn n, which changed: a text of it on its way may be older. Also one the run
// holds now, which can be let go of before that text is here.
export const passed = (w, n) => { w?.pinOut?.passed.add(n); };
// Asks for pin and holds it, with the turn that has its answer when that one is not held either.
// io: endwin.js's, with turn(fields, first) (one whole turn, or null; first is given the reply it
// starts with), win() (the session's window now) and waits (the pauses after a failure). How long
// to wait before the next one, in ms, or "read": the pane is to read the session first.
export async function loadPin(s, w, pin, io) {
  const by = { pane: io.pane, at: Date.now(), passed: new Set() };
  w.pinOut = by;
  w.pins ??= new Map();
  const is = w.pins.get(pin.id) ?? { fails: 0 };
  w.pins.set(pin.id, is);
  const live = () => io.live() && io.win() === w && w.pinOut === by && droppedOf(s) > 0 && Boolean(s.cursor);
  const wait = (ms = io.waits[Math.min(++is.fails, io.waits.length) - 1]) => { is.at = Date.now() + ms; return ms; };
  const other = () => { const ms = wait(); return io.reads ? "read" : ms; };
  // What is known of it now. A copy held from before that is another turn's by now goes: any but turn n.
  const known = (had, n = 0) => {
    is.had = had;
    if (dropApart(s, (x) => givenId(x) === pin.id && x.n + droppedOf(s) !== n)) io.shifted(0);
    return 0;
  };
  try {
    let r = null;
    const beat = (x) => { by.at = Date.now(); if (x) r = x; };
    const t = await io.turn({ turn_id: pin.id }, beat);
    if (!live()) return 0;
    if (!t) {
      // No such turn, once the server has read the whole file. In a copy of the session its prompt can
      // have a new time (main.js pinnedAll, leftFile): it is looked for by its number then.
      if (r?.n !== null || r.loaded === false || r.missing) return wait();
      return known(s.leftFile ? "page" : false);
    }
    const n = answerOf(t);
    const more = n != null && n <= droppedOf(s) && !turnBy(s.turns, n - droppedOf(s)) ? await io.turn({ n }, () => beat()) : null;
    if (!live()) return 0;
    // What the text is as of. The pane may have read further meanwhile, or be taking in a reply (srvV):
    // when that brought a change to this turn, or to its answer's, older text is asked for again.
    // Every later change comes with the pane's reads (main.js serverPull).
    const a = parseSeq(s.cursor.seq);
    const b = parseSeq(r.cursor?.seq);
    if (!a || !b || (r.cursor.head ?? null) !== (s.cursor.head ?? null)) return other();
    // Another server: the pane's read finds it out, and asks again. Nothing reads a session above the
    // one the pane reads, so there the turn is as new as any.
    if (a.gen !== b.gen) { if (io.reads) return other(); } else if (b.version < Math.max(a.version, s.srvV ?? 0) && [t, more].some((x) => x && by.passed.has(x.n))) return wait(0);
    const cut = droppedOf(s);
    if (t.n > cut) {
      // It came with a page meanwhile.
      if (turnIds(s.turns, [pin.id], idsBefore(s)).get(pin.id)?.n >= 1) return 0;
      // Newer than the pane has read to. Nobody reads on in a session above the one it reads.
      if (!turnBy(s.turns, t.n - cut)) return io.reads ? wait() : known(false);
      // Held under another id: one of the same prompt and second comes before the ones held.
      return known("page");
    }
    known(true, t.n);
    for (const x of [more, t]) {
      if (!x || x.n > cut) continue;
      io.mark(x);
      putApart(s, x, x === t ? pin.id : null);
    }
    if (io.guard()) return 0;
    if (!apartOf(s.turns)?.has(t.n)) is.had = "big";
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
// ones with their answers, and more, the ones a search lists (olderhits.js). null when all of them do.
export function pinnedApart(s, pins, more = []) {
  const apart = apartOf(s.turns);
  if (!apart) return null;
  const keep = new Set(more);
  for (const { turn } of pins) if (turn && turn.n < 1) keep.add(turn).add(apart.get(answerOf(turn)));
  return [...apart.values()].every((t) => keep.has(t)) ? null : keep;
}
