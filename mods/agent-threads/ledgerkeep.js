// agent-threads: the Inspector's rows used on when turns come into the pane. A page of older turns
// gives every turn held a new number, and rows name their turn by it, so they used to be made
// again for every turn with each page: 2 ms a turn in Herdr's engine, over 3,000 turns and 22 pages.
// Here a turn's rows get their new keys and numbers, and the rows its server sent for a turn
// (ledgerfeed.js) are used on when that turn comes. No Herdr imports, no timers.
import { feedGroup } from "./ledgerfeed.js";
import { contentOf, droppedOf } from "./budget.js";

// The step's own part of a key, "tr:<si>:<n>:<i>" or "old:<si>:<n>:<i>".
const stepOf = (key) => key.split(":").slice(3).join(":");
// The rows out (core/ledger.js ledgerTurn's, or a server's for the same turn) as those of the turn
// under its number now: turn.n of session si, with cut turns before the ones held. New objects: a
// list still shown has the old ones.
export function renumbered(out, turn, si, cut) {
  const key = `${si}:${turn.n}`;
  const no = cut ? turn.n + cut : undefined;
  const at = (k) => `tr:${key}:${stepOf(k)}`;
  const steps = out.steps.map((r) => ({ ...r, key: at(r.key), turn, si, no, n: undefined, old: undefined }));
  const h = out.head;
  const head = { ...h, key, turn, si, n: turn.n, no, old: undefined, steps, failKeys: h.failKeys.map(at), userKeys: h.userKeys.map(at) };
  return { head, steps, fails: h.fails, calls: h.calls };
}

// Whether rows kept (an entry of a pane's turnLedger) are still those of the turn, but for its number.
export const keptAs = (kept, turn, si, ends, agentVer) => Boolean(kept) && kept.si === si && kept.v === contentOf(turn) && kept.ends === ends && (!kept.sub || kept.agentVer === agentVer);

// Whether a server's rows g mark turn t as this window does: another client of that server can
// have given it other sender rules (core/ledger.js: the heading's agent, its message's sender and rule).
export function marksAs(g, t) {
  const r = g.steps[0];
  if (g.head.agent !== Boolean(t.agent)) return false;
  return r?.notice === true || ((r?.sender ?? null) === ((t.agent && t.sender?.name) || null) && (r?.rule === true) === Boolean(t.agent && t.sender?.rule != null));
}

// k turns came before the ones held of s, which is session si of a pane: the rows its server gave
// for them are kept with the turns in ledger (turnLedger), to be numbered when the list is made.
// Only a finished turn's with no subagent, whose rows can change no more. Returns how many.
export function keepFed(ledger, s, si, k) {
  let n = 0;
  const cut = droppedOf(s);
  for (let i = 0; i < k; i++) {
    const turn = s.turns[i];
    const g = turn?.done && !ledger.has(turn) ? feedGroup(s, cut + turn.n) : null;
    if (!g || !marksAs(g, turn)) continue;
    ledger.set(turn, { si, out: { head: g.head, steps: g.steps }, v: contentOf(turn), ends: true, cut: null, sub: false, agentVer: s.agentVer });
    n++;
  }
  return n;
}
