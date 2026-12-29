// agent-threads: the Inspector detail's width, set by a drag of its inner edge (issue 398).
// Where the detail is at the list's right (ledger.js trajLayout), a 5 px strip over its border
// takes the press. A drag moves the edge, and the release keeps the width for that dock in
// settings.json (settings.js detailWidthPatch), so every Inspector pane and the next start have
// it. A double press takes the reader's width away, and the dock's own is back.
// Herdr 0.1.18 and later, which tell a pane the pointer's moves and the release past its own
// elements; before that there is no strip, and a width in the file still applies.
// Every function takes the pane (p). Its state here: ddrag, the drag while the edge is held
// ({ x: the pointer's window x at the press, from: the width shown then, w: the width now,
// null until the pointer has gone past EDGE_SLOP }), and dkeep, the kept widths by dock.

import { detailFit } from "./ledger.js";
import { detailWidthPatch } from "./settings.js";

export const EDGE_W = 5;
export const EDGE_TIP = "Drag to resize the detail · double-click to reset";
// Design px a press may travel and still be a click, as the chat's DRAG_SLOP (main.js): a hand
// moves a px or two in a click, and that must not turn the dock's own width into a kept one.
export const EDGE_SLOP = 4;

// The strip, for a detail w px wide: the last child of the row that holds the list and the
// detail (th-traj-body, which is relative). null where Herdr cannot follow a drag. div and
// alpha are main.js's own.
export function edgeStrip(p, t, w, div, alpha) {
  if (!("on_window_mouse_move" in div())) return null;
  // The press right after the id, where test/render-harness.js handlerAfterId finds it.
  return div().id("th-traj-detail-edge").on_mouse_down("left", (e, cx) => edgeDown(p, e, cx, w))
    .absolute().top(0).bottom(0).right(w - EDGE_W).w(EDGE_W).tooltip(EDGE_TIP)
    .when("cursor_col_resize" in div(), (el) => el.cursor_col_resize())
    .when(Boolean(p.ddrag), (el) => el.bg(alpha(t.accent, 0.6)))
    .hover((s) => s.bg(alpha(t.accent, 0.6)));
}

// A press on the strip starts a drag from the width shown (w). A double press ends any drag and
// takes the dock's kept width away; with none kept it writes nothing.
export function edgeDown(p, e, cx, w) {
  if ((e.click_count ?? 1) > 1) {
    p.ddrag = null;
    if (p.dkeep?.[p.dock()] != null) keepDetail(p, null, cx);
  } else p.ddrag = { x: e.position?.x ?? 0, from: w, w: null };
  cx.notify();
}

// The pointer moved with the edge held, anywhere in the window: the detail as wide as that
// leaves it, held to what the pane has room for (detailFit). Positions are window px, so a
// zoomed window's are divided down to the pane's. Travel of EDGE_SLOP or less moves nothing
// until the pointer has once gone past it; from then the edge is under the pointer, near the
// start too. A move with no left button held is a release Herdr never sent (one outside the
// window).
export function edgeMove(p, e, cx) {
  const d = p.ddrag;
  if (!d) return;
  if (e.pressed_button !== "left") { edgeUp(p, cx); return; }
  const dx = ((e.position?.x ?? d.x) - d.x) / p.zoom();
  if (d.w == null && Math.abs(dx) <= EDGE_SLOP) return;
  const w = detailFit(p.pw(), d.from - dx);
  if (w !== d.w) { d.w = w; cx.notify(); }
}

// The release: a drag that left the edge somewhere new keeps that width. A press alone, a click
// with a little travel, and a drag let go at the width it started from keep nothing and write
// nothing, so the dock's own width stays the dock's own and a kept one stays as the file has it.
// The start is compared as detailFit rounds it: the dock's own width can be a fraction of a px,
// and the drag's end never is.
export function edgeUp(p, cx) {
  const d = p.ddrag;
  if (!d) return;
  p.ddrag = null;
  if (d.w != null && d.w !== detailFit(p.pw(), d.from)) keepDetail(p, d.w, cx);
  cx.notify();
}

// The dock's width kept, or taken away (null): in this pane now, and in the settings file on
// top of whatever it holds when the save runs (main.js changePrefs).
function keepDetail(p, px, cx) {
  p.dkeep = { ...p.dkeep, [p.dock()]: px };
  p.changePrefs({}, cx, detailWidthPatch(p.dock(), px));
}

// Tests only (props().debug): "debugDetailDrag:-120" drags the edge 120 px to the left and lets
// go (EDGE_SLOP px or less is a click, as with a pointer), and "debugDetailDrag:reset" is the
// double press, for the rig, which has no pointer. false for any other name, and where no detail
// is beside the list.
export function edgeDebug(p, name, cx) {
  if (!String(name).startsWith("debugDetailDrag:") || !p.detailOpen()) return false;
  const w = p.trajShape().detailW;
  const dx = String(name).slice(16);
  if (w == null || (dx !== "reset" && !Number.isFinite(Number(dx)))) return false;
  edgeDown(p, { click_count: dx === "reset" ? 2 : 1, position: { x: 0 } }, cx, w);
  edgeMove(p, { pressed_button: "left", position: { x: Number(dx) * p.zoom() } }, cx);
  edgeUp(p, cx);
  return true;
}
