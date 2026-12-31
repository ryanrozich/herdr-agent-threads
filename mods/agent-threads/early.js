// agent-threads: a second ask beside the first, for a command of a pane's lookup on another machine
// whose answer does not come. Herdr lets a command run 30 s, so one lost answer kept a pane at
// "Finding…" that long, and two in a row a minute. On a slow link an answer takes a second or two.
// Only for commands that read: the machine may run both.
//
// Herdr's mods have no setTimeout: the 1 s timer of any pane of the window makes the ask (askAgain).
import { windowState } from "./budget.js";

export const EARLY_MS = 5000;
const waits = () => (windowState().early ??= new Set());

// What ask() gives, from its first call or from one made EARLY_MS later, whichever answers first.
// A first call that fails is the failure, as without a second: a dead link is said no later. The
// second one's failure, an exit code included, says nothing while the first is still out. An exit
// code can be the answer too ("no node there"): it is that where the first one never came.
export function askEarly(ask) {
  return new Promise((yes, no) => {
    const w = { at: Date.now(), again: null };
    let said = null;
    const end = (f) => (x) => { waits().delete(w); f(x); };
    w.again = () => ask().then((r) => { if (r?.code) said = r; else end(yes)(r); }, () => {});
    waits().add(w);
    ask().then(end(yes), (e) => (said ? end(yes)(said) : end(no)(e)));
  });
}
// On each pane's 1 s timer.
export function askAgain(now = Date.now()) {
  for (const w of [...waits()]) if (now - w.at >= EARLY_MS) { waits().delete(w); w.again(); }
}
