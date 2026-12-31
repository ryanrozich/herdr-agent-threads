// agent-threads: a machine that runs as many commands as its Herdr lets it. Herdr's core runs 16 programs
// at once on a machine, for everybody who asks, and each session followed there is one of them all the
// time. It refuses the next with "16 execs are running already", at once. That is the answer of a
// machine that is well: the command is made again until one has ended, and the machine is never taken
// for lost over it.
//
// Herdr's mods have no setTimeout: the 1 s timer of any pane of the window asks again (askFree).
import { windowState } from "./budget.js";

const BUSY = /\d+ execs are running already/i;
// Those words without the name of the call that Herdr puts first ("`herdr.exec`: 16 execs ..."), or null.
const words = (why) => BUSY.exec(String(why?.message ?? why ?? ""))?.[0] ?? null;
// Whether why, an error or the words of one, is that refusal.
export const isBusy = (why) => words(why) != null;
// What a card or a banner says of it, its title and its text, where why is that refusal. null otherwise.
// on: the machine's name, null for this computer. How many run at once is the refusal's own number.
export function busySaid(on, why) {
  const n = words(why)?.match(/\d+/)[0];
  return n ? [`${on ?? "This computer"} is busy`, `Herdr runs at most ${n} commands ${on ? "there" : "here"} at once, and all ${n} are taken. Threads keeps trying.`] : null;
}
// A read's error where the machine had no room for it: the machine's own words. null otherwise.
export const busyError = (why) => (isBusy(why) ? new Error(words(why)) : null);
// A call of at (main.js shOn) failed with e: whether it was refused. Then the machine is not lost, and
// what is known of it stays.
export function noteBusy(at, e) {
  if (!isBusy(e)) return false;
  at.busy = words(e);
  return true;
}
// What a lookup says of a machine that had no room for it all that time: its own words, and it is looked
// at again (unsure). A pane that shows a session stays as it was (main.js adopt).
export const noRoom = (on, why) => (isBusy(why) ? { kind: "error", error: words(why), on, unsure: true } : null);
// How often a refused command is made in all, and how long after the last refusal: well within what a
// lookup may take between two signs of life (onceask.js LOOK_STALL_MS). After that the refusal is the
// caller's.
export const BUSY_TRIES = 10;
export const BUSY_MS = 900;
const waits = () => (windowState().busy ??= new Set());

// What ask() gives, a command on another machine, made again while that machine refuses it.
export function whenFree(ask) {
  return new Promise((yes, no) => {
    let tries = 0;
    const go = async () => {
      tries++;
      try { yes(await ask()); } catch (e) {
        if (isBusy(e) && tries < BUSY_TRIES) waits().add({ go, at: Date.now() });
        else no(busyError(e) ?? e);
      }
    };
    go();
  });
}
// On pane v's 1 s timer. Its session's read that ended with the refusal is made again too, since nothing
// else would: a session nobody has read yet has no follow.
export function askFree(v, cx, now = Date.now()) {
  for (const w of [...waits()]) if (now - w.at >= BUSY_MS) { waits().delete(w); w.go(); }
  if (!v.reading && !v.resting && isBusy(v.current()?.error)) v.read(cx);
}
