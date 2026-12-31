// agent-threads: a turn whose agent tries again by itself after an error (Pi; core/turns.js).
//
// A response that failed ends the turn. One Pi will ask for again gets a second line at once,
// before Pi waits: a context_edit that takes the failed response out of what the model sees (the
// event "again"). So the turn runs on from there. Pi before 0.87 wrote no such line, and there the
// turn runs on from the next work that comes with no prompt before it.
//
// What the failed response had said goes once the next one says something, as Pi leaves it out.
// Until then it stays: when every try fails, it is all the answer there is.

// An error that says the session no longer fits the model: Pi's own list (pi-ai overflow.js) in
// fewer words. Pi writes the context_edit then before it knows whether it can shorten the session,
// so such a turn runs on from the next work only. The shortening is no sign of it: a person's own
// /compact, minutes later, is the same line. Another error taken for one of these shows as failed
// until Pi's next answer, and no longer.
const TOO_LONG = /context|prompt|length|no body|decoded body|exceeds the max|token limit|too[ _](?:long|large|many tokens)|\b413\b/i;

// For each session, the response that ended its last turn so. Not on the session: a server sends that.
const MISS = new WeakMap();

// The end of a turn. er is there only when its last response failed or was cut off: that entry's id.
// len: it was cut off at the output limit, which Pi treats as it does a session that is too long.
export function ended(s, turn, e) {
  if (!("er" in e)) MISS.delete(s);
  else MISS.set(s, { turn, id: e.er, cut: Boolean(e.len), long: Boolean(e.len) || TOO_LONG.test(turn.errors.at(-1) ?? ""), out: false, on: false, fresh: false });
}

// Whether the session was shortened so that its newest turn can be tried again.
export const waits = (s) => { const m = MISS.get(s); return Boolean(m?.short) && m.turn === s.turns[s.turns.length - 1]; };

// Before each event: whether the turn that ended on such a response runs on.
export function runsOn(s, e) {
  const m = MISS.get(s);
  if (!m) return;
  const turn = m.turn;
  if (turn !== s.turns[s.turns.length - 1]) { MISS.delete(s); return; }
  const go = () => {
    if (s.open.length) return;
    m.on = true;
    turn.done = false;
    s.open = [turn];
  };
  // The failed response's words and thinking go, once the next one has some or ends well. Not an
  // answer that was finished before it, nor one cut off that Pi did not leave out.
  const gone = (m.out || !m.cut) && !turn.after.marked;
  const unsay = () => { if (gone) { turn.after = []; turn.afterAt = null; turn.afterBy = null; } };
  // Not the next one's thinking (fresh).
  const unthink = () => {
    if (gone && !m.fresh) { if (turn.reasoning) turn.reasoning = []; if (turn.held) turn.held = 0; }
    m.fresh = true;
  };
  switch (e.k) {
    case "again":
      if (e.id !== m.id) return;
      m.out = true;
      // An extension's message can stand between the failed response and this line.
      s.pendingSelf = null;
      if (!m.long) go();
      return;
    // Pi shortened the session to try again. An extension's message about it starts nothing of its
    // own (waits): the next work is this turn's.
    case "c":
      if (m.long && m.out) { m.short = true; s.pendingSelf = null; }
      return;
    // Stopped while Pi waited, which it writes nowhere: the turn failed when its response did.
    case "p":
      if (m.on) { turn.done = true; s.open = []; }
      break;
    case "e": case "i":
      go();
      break;
    // A count says nothing: one that fails before its first word can have a count too (Anthropic).
    case "m":
      go();
      return;
    // Thinking alone says nothing either, and only some reads have it.
    case "h":
      go();
      unthink();
      return;
    case "t": case "u":
      go();
      unthink();
      unsay();
      break;
    // The next response ended well with no word: the failed one's are not its answer.
    case "d":
      if (m.on && !("er" in e)) { unthink(); unsay(); }
      break;
    default: return;
  }
  MISS.delete(s);
}
