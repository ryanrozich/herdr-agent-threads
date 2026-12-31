// agent-threads: shaping a turn whose text Herdr's draw has no time for, as a method of the pane.
// The loop at the end of main.js copies it onto the pane's class.

// How many draws Herdr stops in one turn's shape before that turn is shaped from the start of its
// text, and how long the text must be for that (prompt and reply, in characters): a shorter one is
// not what took the draw's time. HELD_LINES: how much of each such a row shows.
const SHAPE_CUTS = 2;
const LONG_TEXT = 20000;
const HELD_LINES = 40;

export class ShapeCutMethods {
  // A turn's shape (reshape), of the whole text unless Herdr stopped the draw in it before. A
  // prompt of 200,000 characters takes 20 to 40 ms, and a longer one more than a draw has (about 50
  // ms): the same turn was shaped first in every full draw and stopped in each, so no turn after it
  // got its shape, and a session opening stayed under its loading state (openReady). Such a turn
  // shows the start of its text, with the rest under Show more, until its text changes.
  // shaping: the turn being shaped. A stop runs no finally, so it is still set then.
  shapeWhole(turn, live, q, P, why, text) {
    const cuts = (this.shapeCuts ??= new WeakMap());
    const was = this.shaping;
    this.shaping = null;
    if (was) cuts.set(was.turn, { chars: was.chars, n: 1 + (cuts.get(was.turn)?.chars === was.chars ? cuts.get(was.turn).n : 0) });
    const chars = turn.prompt.length + text.length;
    const c = cuts.get(turn);
    if (chars >= LONG_TEXT && c?.chars === chars && c.n >= SHAPE_CUTS) return this.reshape(turn, live, q, { ...P, truncate: true, promptLines: HELD_LINES, replyLines: HELD_LINES }, why, text);
    this.shaping = { turn, chars };
    try { return this.reshape(turn, live, q, P, why, text); } finally { this.shaping = null; }
  }
}
