// agent-threads: the session a new pane starts with. A pane opened for a terminal that another pane of
// the window already shows takes that pane's session at once, before it asks the terminal's machine
// anything. Its own lookup then only checks it: a /clear or another agent since still wins (adopt).
// Whether a guess wins too depends on who opened the pane. In a pane a person opened it does (taken):
// its own lookup decides, as with nothing taken, so a new pane stays the way out of a wrong session.
// Until that lookup is sure of the program in the terminal, the session taken stays.
// The panes of a dock move (moveId, stead) stand in for the Chat that closes, and like it keep what the terminal named.
// Without it, a dock move under the whole tab (dock.js) closed the only pane that held the turns
// before the new ones had found their session over a slow link, and all of it was read again.
import { windowPanes } from "./budget.js";

// Once in the life of pane v: from its first lookup, or from the dock move it carries out, which
// closes the Chat (dockTick), whichever comes first.
export function takeSession(v, cx) {
  if (v.tookSession) return;
  v.tookSession = true;
  if (v.pinned || !v.mem || !v.terminal || v.current()) return;
  // Not one that shows an agent of the session for now (agentsview.js): its way back is that pane's own.
  const has = (p) => { const s = p.current(); return Boolean(s && !p.agentIn && p.res?.kind === "found" && p.res.file === s.file && !s.missing && !p.refused); };
  const from = windowPanes().find((p) => p !== v && p.terminal === v.terminal && has(p));
  if (!from) return;
  // A transcript its reader picked by hand stays picked.
  if (from.pinnedVia === "picked" && from.pinned) for (const k of ["pinned", "pinnedOn", "pinnedVia"]) v[k] = from[k];
  // Its sender rules too, until this pane has read its settings: adopt gives the shared session this
  // pane's, and with none its new turns were marked without any, in every pane on it.
  if (v.senderListVer == null) { v.senders = from.senders; v.sendersSig = from.sendersSig; }
  const { pendingId: _p, ...res } = from.res;
  // One still being read comes too: that pane reads on, or this one once it has closed.
  v.adopt({ ...res, live: !res.ended }, cx);
  v.taken = !(v.moveId || (v.stead && v.keepBack));
  // A Chat stands at its end, held there while its rows are measured, unless a place kept from the
  // Chat before it is taken over this (dock.js keepLand). Not opened as after a read of its own
  // (main.js openGate): that says "Reading this session" over turns that are all here.
  if (v.mem.kind === "chat" && v.current()?.loaded) { v.follow = true; v.toBottom = true; v.openHold = true; }
  // Ended as that pane knows it: when, and whether its agent exited or its terminal closed.
  v.res = { ...v.res, ended: res.ended ?? null, endedAt: res.endedAt ?? null };
}
