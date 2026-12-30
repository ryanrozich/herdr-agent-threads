// agent-threads: the keyboard after a full-window viewer (a tool's output, a diagram's text, the
// images). The viewer is a copy of the mod of its own in a Herdr overlay, and takes the keyboard.
// As it closes, Herdr 0.1.21 leaves the keyboard on nothing: the pane under it shows as focused,
// and no key reached it until a click. So the viewer leaves word of the pane it was opened from,
// and that pane takes the keyboard again. The word is left as the copy closes (main.js close):
// Herdr closes the overlay on Esc by itself, and the viewer gets no key then.
import { setShared, shared } from "herdr";

// shared("threads.viewerBack"): { pane, at }, the pane the last viewer closed was opened from.
const BACK_KEY = "threads.viewerBack";
const BACK_MS = 3000;
// The overlay can still be there when the word comes, and take the keyboard along as it goes:
// the pane looks again after these.
const AGAIN = [100, 200];

export function leaveBack(pane) {
  if (pane) setShared(BACK_KEY, { pane, at: Date.now() });
}

// A viewer takes the keyboard: the word of one closed just before it is void.
export function viewerTakes(p) {
  if (shared(BACK_KEY)) setShared(BACK_KEY, null);
  p.h.focus();
}

// From the pane's poll, often in a draw. The word counts as taken in the timer, not here: a draw
// that Herdr stops can lose its timers, and the next one asks again.
export function takeBack(p, cx) {
  const k = shared(BACK_KEY);
  if (!k || k.at === p.viewerBackAt || k.pane !== p.me()?.pane || Date.now() - k.at > BACK_MS) return;
  p.after(cx, 0, (cx) => {
    if (p.viewerBackAt === k.at) return;
    p.viewerBackAt = k.at;
    backStep(p, cx, k.at, 0);
  });
}
// A field the reader is in by then keeps the keyboard, and so does another pane they went to.
function backStep(p, cx, at, i) {
  if (shared(BACK_KEY)?.at !== at) return;
  if (!p.fieldFocused && !p.editorFocused && p.me()?.focused && p.panelFocused() === false) (p.filtering ? p.input : p.h).focus();
  if (i < AGAIN.length) p.after(cx, AGAIN[i], (cx) => backStep(p, cx, at, i + 1));
}
