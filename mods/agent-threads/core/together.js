// agent-threads: how long each of several calls of one answer ran (Pi; core/turns.js "x").
//
// Pi runs the calls of one answer at the same time and writes their results together, once the last
// one has ended, so a result line's time is the longest call's. The line also says how long the call
// itself ran (durationMs): one that ran beside the others began with the answer and ended after that
// time. A tool can ask to run alone. Its answer's calls then run one after another, and each result is
// written as its call ends: that call ended at its line's time, and began that long before.
// A call alone in its answer keeps its line's time.

// Results written this close to one another (ms) were written together.
const TOGETHER = 20;
// Pi rounds how long a call ran, and a line's time is cut to whole ms: together up to this much (ms).
const ROUNDED = 2;
// For each session, its newest result: when its answer was, and its line's time.
const LAST = new WeakMap();

// info: the call's record, with its answer's time (at) and its line's (rt). took: Pi's own time for it,
// or nothing (a call that was refused, and every other agent's). waiting: the calls that have no
// result yet, by id.
export function ranFor(s, info, took, waiting) {
  const { at, rt } = info;
  if (at == null || rt == null) return;
  const last = LAST.get(s);
  const before = last?.at === at ? last.rt : null;
  LAST.set(s, { at, rt });
  if (typeof took !== "number" || took < 0) return;
  took = Math.round(took);
  if (before != null && rt - before > TOGETHER && rt - took >= before - ROUNDED) info.at = Math.max(before, rt - took);
  else if (before != null || [...waiting.values()].some((c) => c.info.at === at)) info.rt = Math.min(rt, at + took);
}
