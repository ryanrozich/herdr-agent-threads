// agent-threads: the constants and small helpers that main.js shares with the files that hold some
// of the pane's methods (card.js and the others the loop at the end of main.js names). Nothing here
// keeps state.
import * as gpuiKit from "gpui-kit";
import { home } from "herdr";
import { MOD } from "./name.js";
// A method an older Herdr's elements may lack: called when the element has it, or the element
// is kept as it is. Asked with `in`: on Herdr's diagnostic re-run typeof says "function" for
// any name.
export const maybe = (el, name, ...args) => (name in el ? el[name](...args) : el);
// Read at each use, not once at load, so the render tests can stand in a Herdr that paints
// (test/render-harness.js paintKit).
export const paintKit = () => (gpuiKit.PathBuilder?.fill && gpuiKit.Background?.linear_gradient ? gpuiKit : null);
export const ICON = (n) => `mods/${MOD}/${n}.svg`;
// The floating top: the band the state and the icons sit in over the top of the list, and the
// gap the list leaves above its first row so nothing starts under them.
export const TOP_BAND = 32;
// The strip at the card's right edge that holds its always-drawn scrollbar.
export const CARD_BAR_W = 10;
export const CARD_KEYS = ["textSize", "railSide", "keyHints", "statusLine", "bubbleColor", "agentBubbleColor", "agentTurns", "agentRail", "truncate", "promptLines", "replyLines", "alwaysShowTime"];
// What Herdr's layout px size adds to the width a pane measures (its frame).
export const PANE_FRAME = 2;
export const tilde = (p) => (p?.startsWith(home()) ? `~${p.slice(home().length)}` : p ?? "");
export const now = () => globalThis.performance?.now?.() ?? Date.now();
