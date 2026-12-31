// agent-threads: the session a new pane starts with. A pane opened for a terminal that another pane of
// the window already shows takes that pane's session at once, before it asks the terminal's machine
// anything. Its own lookup then only checks it: a /clear or another agent since still wins (adopt).
// Without it, a dock move under the whole tab (dock.js) closed the only pane that held the turns
// before the new ones had found their session over a slow link, and all of it was read again.
import { windowPanes } from "./budget.js";

// Once in the life of pane v: from its first lookup, or from the dock move it carries out, which
// closes the Chat (dockTick), whichever comes first.
export function takeSession(v, cx) {
  if (v.tookSession) return;
  v.tookSession = true;
  if (v.pinned || !v.mem || !v.terminal || v.current()) return;
  const has = (p) => { const s = p.current(); return Boolean(s && p.res?.kind === "found" && p.res.file === s.file && !s.missing && !p.refused); };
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
  // A Chat opens as after a read of its own (main.js openGate, which arms this only for a session not
  // read yet): laid out unseen at its end until what it shows is measured, then at the place kept
  // from the Chat before it, if there is one. Without it that place was looked for before its rows
  // were there, and the Chat stood at the turn's start.
  if (v.mem.kind === "chat" && v.current()?.loaded) v.opening = { list: v.sessions, at: Date.now(), painted: false, done: false, pct: null, peek: false, v: null, stats: null, newest: null, mtime: null };
  // Ended as that pane knows it: when, and whether its agent exited or its terminal closed.
  v.res = { ...v.res, ended: res.ended ?? null, endedAt: res.endedAt ?? null };
}
