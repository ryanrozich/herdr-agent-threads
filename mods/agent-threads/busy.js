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

// How long the machine refuses a session's follow before the Chat says so, and how long after the last
// refusal it still counts as refused. One comes at once and the next try about 2 s later, so a follow with
// no refusal for longer runs there.
export const FULL_MS = 10000;
export const FULL_GAP_MS = 5000;

// What ask() gives, a command on another machine, made again while that machine refuses it. of: the session
// the command follows, which keeps since when it is refused (full) and how many run there now (goes).
export function whenFree(ask, of = null) {
  return new Promise((yes, no) => {
    let tries = 0;
    const go = async () => {
      tries++;
      if (of) of.goes = (of.goes ?? 0) + 1;
      try {
        const r = await ask();
        if (of) of.full = null;
        yes(r);
      } catch (e) {
        if (of && isBusy(e)) of.full = { since: refused(of) ? of.full.since : Date.now(), at: Date.now(), why: words(e) };
        if (isBusy(e) && tries < BUSY_TRIES) waits().add({ go, at: Date.now() });
        else no(busyError(e) ?? e);
      } finally { if (of) of.goes--; }
    };
    go();
  });
}
const refused = (s, now = Date.now()) => Boolean(s.full) && now - s.full.at < FULL_GAP_MS;
// Whether that refusal is what ended the last read of s, whose turns are shown. The Chat has no banner for
// it, which would push the turns: it says so in the state's place (busyState), and only where the turns
// shown may be behind, not while a follow brings the new ones.
export const quietBusy = (s) => Boolean(s?.loaded && isBusy(s.error));
// What the Chat says in the place of its agent's state (main.js agentStateNow) while nothing new can come
// from a full machine: its follow is refused, or the read is and no follow runs. The machine's name is
// apart (who): a narrow pane cuts that, and never "is busy". null otherwise.
export function busyState(s, now = Date.now()) {
  const no = refused(s, now);
  const said = busySaid(s.on, no && now - s.full.since >= FULL_MS ? s.full.why : quietBusy(s) && (no || !s.goes) ? s.error : null);
  return said && { word: said[0], who: said[0].slice(0, -" is busy".length), tone: "dim", tip: said.join(". ") };
}
// On pane v's 1 s timer. Its session's read that ended with the refusal is made again too, since nothing
// else would: a session nobody has read yet has no follow.
export function askFree(v, cx, now = Date.now()) {
  for (const w of [...waits()]) if (now - w.at >= BUSY_MS) { waits().delete(w); w.go(); }
  const s = v.current();
  if (!v.reading && !v.resting && isBusy(s?.error)) v.read(cx);
  const word = (s?.loaded && busyState(s, now)?.word) || null;
  if (word !== (v.busyWord ?? null)) { v.busyWord = word; cx?.notify(); }
}
