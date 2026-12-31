// agent-threads: when a side pane (the Pinned column, the Inspector) goes after its Chat closed.
// Herdr closes the pane that has the keyboard and gives the keyboard to the pane beside it, which
// is a side pane here. One that closed itself in that moment left the next close key, meant for
// it, to the terminal, and Herdr ends a terminal's program without asking. So the side panes stay
// until the keyboard is somewhere else.
import { focused, panes } from "herdr";

// Whether the keyboard is on a pane that is none of the terminal's side panes. Not while Herdr
// names no pane, or one that is gone: the keyboard is still on its way from the closed Chat, and
// it may come here.
export function keysAway(v) {
  let at = null;
  try { at = focused()?.pane ?? null; } catch { /* as if it named none */ }
  return panes().some((p) => p.pane === at) && ![v.me(), v.pinnedPaneOpen(), v.trajPaneOpen()].some((p) => p?.pane === at);
}
