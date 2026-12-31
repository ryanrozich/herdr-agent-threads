// agent-threads: the session a new pane starts with, as a method of the pane (copied onto its class
// at the end of main.js, as dock.js is). A pane opened for a terminal that another pane of the
// window already shows takes that pane's session at once, before it asks the terminal's machine
// anything. Its own lookup then only checks it: a /clear or another agent since still wins (adopt).
// Without it, a dock move under the whole tab (dock.js) closed the only pane that held the turns
// before the new ones had found their session over a slow link, and all of it was read again.
import { windowPanes } from "./budget.js";

export class TakeoverMethods {
  // Once in a pane's life: from its first lookup, or from the dock move it carries out, which
  // closes the Chat (dockTick), whichever comes first.
  takeSession(cx) {
    if (this.tookSession) return;
    this.tookSession = true;
    if (this.pinned || !this.mem || !this.terminal || this.current()) return;
    const has = (p) => { const s = p.current(); return Boolean(s && p.res?.kind === "found" && p.res.file === s.file && !s.missing && !p.refused); };
    const from = windowPanes().find((p) => p !== this && p.terminal === this.terminal && has(p));
    if (!from) return;
    // A transcript its reader picked by hand stays picked.
    if (from.pinnedVia === "picked" && from.pinned) for (const k of ["pinned", "pinnedOn", "pinnedVia"]) this[k] = from[k];
    const { pendingId: _p, ...res } = from.res;
    // One still being read comes too: that pane reads on, or this one once it has closed.
    this.adopt({ ...res, live: !res.ended }, cx);
    // Ended as that pane knows it: when, and whether its agent exited or its terminal closed.
    this.res = { ...this.res, ended: res.ended ?? null, endedAt: res.endedAt ?? null };
  }
}
