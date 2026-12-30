// The turns a session holds, by number. Every place that goes from a turn's number to the turn,
// or to its place in the array, goes through here, so what a number means is in one file.
//
// Today a session's turns are one run numbered from 1 as held: turn n is turns[n - 1]. (A
// session held by its end, or trimmed, numbers the turns it holds again from 1, budget.js.)
//
// Beside the run it can hold single turns from before it (a pin far back), with none of the turns
// between. Their numbers go on below 1 as if those were held: in a run that starts at turn 101
// of the session, turn 100 is number 0 and turn 40 is -60. So every number moves by the same count
// when turns come or go, and one of them has its place in the run once the run reaches it. 0 is a
// turn's number like any other there: test for null, not for truth.

// A turn's place in the array, from its number. Not checked against the array's length.
export const placeOf = (_turns, n) => n - 1;
// The turn numbered n, or undefined. One beside the run has no place in the array (placeOf).
export const turnBy = (turns, n) => turns?.[placeOf(turns, n)] ?? (n < 1 ? apartOf(turns)?.get(n) : undefined);
// The turns held beside a run, by number, oldest first; null with none. On the run's array itself,
// under a name that a newer copy of the mod has too, which empties what an older one held
// (budget.js gut). Only budget.js, which counts their memory, changes them.
const APART = Symbol.for("agent-threads turns beside the run");
export const apartOf = (turns) => turns?.[APART] ?? null;
export function setApart(turns, list) {
  if (list?.length) turns[APART] = new Map([...list].sort((a, b) => a.n - b.n).map((t) => [t.n, t]));
  else if (turns) delete turns[APART];
}
// Every turn held: those beside the run, then the run. The run's own array when it is all.
export const allHeld = (turns) => { const apart = apartOf(turns); return apart ? [...apart.values(), ...turns] : turns; };
// Whether session s holds this very turn (not one of the same number).
export const holds = (s, turn) => Boolean(turn) && turnBy(s?.turns, turn.n) === turn;
// The number of the oldest turn held: 1 with none.
export const firstNo = (turns) => turns?.[0]?.n ?? 1;
// The key of the oldest turn held of the pane's session si.
export const firstKey = (s, si) => `${si}:${firstNo(s?.turns)}`;
// How many turns are held before the one numbered n (0 for the oldest).
export const heldBefore = (turns, n) => n - firstNo(turns);
