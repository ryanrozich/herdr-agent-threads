// agent-threads: a pane's own read of an OpenCode session (main.js read) that gives only what the
// last one did. Its turns from the last finished one on come again with each read (core/turns.js
// rewindTail), and applied again each would be a new turn, its rows built anew, for as long as one
// of them is not finished. The session server has the same for its reads (core/read.js), by a hash
// of the output; a pane keeps the text, which costs no loop in Herdr's interpreter to compare.

// By session: what its last call gave, and the version it left.
const LAST = new WeakMap();
// In characters. A longer output is not kept, since it is no part of the window's budget (budget.js): it is
// applied each time.
export const KEEP_MAX = 1024 * 1024;

// Whether out, a call's output for s, is what the last one gave, with nothing done to s since. A
// session whose database was away is read, which is how it is there again.
export function sameRead(s, out) {
  const last = LAST.get(s);
  return last != null && !s.missing && last.version === s.version && last.out === out;
}
// After a chunk of s is applied. again: it holds only turns that come again (its used is 0).
export function keepRead(s, out, again) {
  if (again && out.length <= KEEP_MAX) LAST.set(s, { out, version: s.version });
  else LAST.delete(s);
}
