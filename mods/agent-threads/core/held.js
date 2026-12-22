// The turns a session holds, by number. Every place that goes from a turn's number to the turn,
// or to its place in the array, goes through here, so what a number means is in one file.
//
// Today a session's turns are one run numbered from 1 as held: turn n is turns[n - 1]. (A
// session held by its end, or trimmed, numbers the turns it holds again from 1, budget.js.)

// A turn's place in the array, from its number. Not checked against the array's length.
export const placeOf = (_turns, n) => n - 1;
// The turn numbered n, or undefined.
export const turnBy = (turns, n) => turns?.[placeOf(turns, n)];
// Whether session s holds this very turn (not one of the same number).
export const holds = (s, turn) => Boolean(turn) && turnBy(s?.turns, turn.n) === turn;
// The number of the oldest turn held: 1 with none.
export const firstNo = (turns) => turns?.[0]?.n ?? 1;
// The key of the oldest turn held of the pane's session si.
export const firstKey = (s, si) => `${si}:${firstNo(s?.turns)}`;
// How many turns are held before the one numbered n (0 for the oldest).
export const heldBefore = (turns, n) => n - firstNo(turns);
