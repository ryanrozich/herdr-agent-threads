// agent-threads: when a side pane (the Pinned column, the Inspector) goes after its Chat closed.
// Herdr closes the pane that has the keyboard and gives the keyboard to the pane beside it, which
// is a side pane here. One that closed itself in that moment left the next close key, meant for
// it, to the terminal, and Herdr ends a terminal's program without asking. So the side panes stay
// while one of them has the keyboard, and go once it is somewhere else.
import { focused } from "herdr";

// Whether the keyboard is on one of the terminal's side panes, as this pane last saw it: Herdr can
// name no pane (a terminal in a window over the panes), which is no reason to go.
export function keysBeside(v) {
  let at = null;
  try { at = focused()?.pane ?? null; } catch { /* as if it named none */ }
  if (at) v.besideKeys = [v.me(), v.pinnedPaneOpen(), v.trajPaneOpen()].some((p) => p?.pane === at);
  return v.besideKeys === true;
}
