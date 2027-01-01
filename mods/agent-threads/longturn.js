// The words of a closed turn with a very long reply, counted over several draws.
//
// A turn's row is a blank of one line until its text is laid out (main.js shape). For a reply of
// 200,000 characters that takes longer than a draw has for texts, so such a turn was left to the
// end of a long session's build (textInView): a reader who jumped to it waited, and the wheel went
// past it. Its lines are counted in steps now, and what is counted outlasts a draw and a stop.
import { now } from "./shared.js";
import { LINE, LONG, STEP } from "./longrow.js";
import { mdPreview, readType, readWidth } from "./ui.js";

// Whether a turn's reply is counted in steps: one drawn whole as Markdown (main.js reshape).
export const inSteps = (p, turn, text, live = false) => text.length > LONG && !live && !turn.interrupted && !p.prefs.truncate && !p.filterText();

// Characters in a line of a reply.
export const replyPer = (p) => readWidth(p.width, p.prefs.textSize, p.chars()) / readType(p.prefs.textSize).reply;

// The whole reply as its row draws it (ui.js mdPreview). Given `until`, as far as it comes by
// then, a step at least, and null while there is more.
export function wholePreview(p, turn, text, lines, until = Infinity) {
  const per = replyPer(p);
  if (!inSteps(p, turn, text)) return mdPreview(text, lines, per, text.length);
  const jobs = (p.longTurns ??= new WeakMap());
  let job = jobs.get(turn);
  if (job?.text !== text || job.per !== per) jobs.set(turn, job = { text, per, step: STEP, line: LINE, over: null, done: null });
  job.over = () => now() > until;
  return (job.done ??= mdPreview(text, lines, per, text.length, job));
}

// Whether the turn can be laid out in this draw: its reply's lines are counted, by a few steps
// here in the time the draw has left for texts. longTurnDue: it came on, and the next draw goes on.
export function wordsReady(p, turn, text, lines, live) {
  if (!inSteps(p, turn, text, live)) return true;
  // Counted before: that costs this draw nothing. With a time of its own, however small, a turn
  // whose message is very long too would never be the draw's first, and stay blank (main.js shape).
  const job = p.longTurns?.get(turn);
  if (job?.done && job.text === text && job.per === replyPer(p)) return true;
  const left = p.shapeMax() - (p.shapeSpent ?? 0);
  if (left <= 0) return false;
  const from = now();
  const got = wholePreview(p, turn, text, lines, from + left);
  p.shapeSpent = (p.shapeSpent ?? 0) + (now() - from);
  p.longTurnDue = true; // at its end too: the draw may have no time left to lay it out
  return Boolean(got);
}
