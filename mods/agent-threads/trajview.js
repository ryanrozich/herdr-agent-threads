// agent-threads: the Inspector's timeline and its list of rows, as methods of the pane. The loop at
// the end of main.js copies each method of TrajViewMethods onto the pane's class, so `this` is the
// pane, as in a method written there. Nothing here keeps state.
import { div, svg } from "gpui-kit";
import * as gpuiKit from "gpui-kit";
import { v_flex, h_flex, v_virtual_list } from "gpui-base";
import { home } from "herdr";
import { fmtTokens, fmtTime } from "./core/turns.js";
import { turnBy } from "./core/held.js";
import { NO_TIMES } from "./core/timing.js";
import { busySaid } from "./busy.js";
import { detailUnder } from "./ledger.js";
import { alpha, toolKind } from "./ui.js";
import { LEDGER_ROW, LEDGER_HEAD, LEDGER_FILTERS, LEDGER_KINDS, barFrac, coarse, rowTimes, trajCompact, compactRow, COMPACT_PAD, HEAD_ICON_MIN, SUB_ALPHA, filterButtons, slantPoints, BAR_W, BAR_H, BAR_SLANT, rowsLeft } from "./ledger.js";
import { cdRow, cdTip, rowWords, rowCols, rowTool } from "./detail.js";
import { feedHas } from "./ledgerfeed.js";
import { timelineHit, tlBox, tornPoints, polyRows, tlStrip, hatchLines, tlNumbers, tlBar, tlOver, tlRow, tlPathOf, tlDraw, TL_MADE, TL_LANES, TL_MIN_W, TL_H, TL_GUT, TL_AX, TL_TK, TL_LT, TL_LANE, TL_PT, TL_ROWS_MIN } from "./timeline.js";
import { paintKit, ICON, PANE_FRAME, now } from "./shared.js";
import { START_W } from "./ledger.js";
import { landSide } from "./placeside.js";
// A stroked path (the timeline's hatched breaks, TRD-23), where Herdr has one.
const strokeKit = () => (gpuiKit.PathBuilder?.stroke ? gpuiKit : null);
// A row's mark by the pane's width (the icon square, or the kind's word from 900 px).
import { RULE_WORDS, rowLook, rowMark, rowWho, TAG_SIZE } from "./ledger.js";
// The timeline's build from nothing, a draw (timeline.js tlBuildGo): at 5,600 turns the whole
// build took 26 ms on the test machine, and it grows with the turns, so it goes on over draws.
const TL_BUILD_MS = 8;
// A timeline layer's filled path from its spans (Threads.rectLayer), in % of a layer cw by h px.
function fillPath(kit, spans, cw, h) {
  const p = (v) => `${((Math.max(0, Math.min(cw, v)) / cw) * 100).toFixed(3)}%`;
  const q = (v) => `${((v / h) * 100).toFixed(3)}%`;
  let b = kit.PathBuilder.fill();
  for (const sp of spans) {
    const [a, z] = sp;
    if (!(z > 0 && a < cw)) continue;
    if (sp[2] && z <= cw) {
      const pts = tornPoints(a, z, h);
      b = b.move_to(p(pts[0][0]), q(pts[0][1]));
      for (let k = 1; k < pts.length; k++) b = b.line_to(p(pts[k][0]), q(pts[k][1]));
      b = b.close();
    } else b = b.move_to(p(a), "0%").line_to(p(z), "0%").line_to(p(z), "100%").line_to(p(a), "100%").close();
  }
  return b.build();
}
// A colour as a key for a kept path: a string as it is, else its JSON.
const colorKey = (c) => (typeof c === "string" ? c : JSON.stringify(c));
// The place of the newest turn's heading in a list's rows, or -1.
const newestHead = (list) => { let k = list.length - 1; while (k >= 0 && list[k]?.kind !== "trh") k--; return k; };

export class TrajViewMethods {
  // ---- the timeline (TRD-23 slice 1; round 7 and round 8) ----
  // Across the top of the pane from TL_MIN_W px wide, on the right and along the bottom, above
  // the list and the detail. It starts hidden where it would leave fewer than TL_ROWS_MIN rows
  // (ledger.js rowsLeft, from the list's height with no timeline, tlBase), and is not shown
  // until that height is measured. b or the heading's button shows or hides it from then on
  // (tlHidden). Slice 1 draws the whole session (Fit) on the clock scale.
  tlCan() { return Boolean(this.traj) && this.pw() >= TL_MIN_W; }
  tlShown() {
    if (!this.tlCan()) return false;
    if (this.tlHidden != null) return !this.tlHidden;
    return this.tlFits(this.tlBase);
  }
  // Whether a list base px tall with no timeline keeps TL_ROWS_MIN rows under one.
  tlFits(base) {
    const left = rowsLeft(base, TL_H);
    return left != null && left >= TL_ROWS_MIN;
  }
  // b, or the heading's button. false where the pane has no timeline, so the key passes on.
  toggleTimeline() {
    if (!this.tlCan()) return false;
    this.tlHidden = this.tlShown();
    return true;
  }
  // The debug report's traj.timeline: whether it shows and why, and what the last draw laid
  // out (timeline.js timelineModel): the turns placed and drawn, the spans, the layers (one
  // painted path each, the growing bars' own included), the running turn's growing bars, and
  // the ms of the last draw that placed or laid out the turns again, and how many times every
  // pane has placed (geo) and laid out (layout) turns since the mod loaded (timeline.js TL_MADE).
  tlReport() {
    const M = this.tlModel;
    const T = M?.L;
    const shown = this.tlShown();
    let spans = 0;
    for (const x of T?.spans.values() ?? []) spans += x.length;
    return {
      can: this.tlCan(), shown, hidden: this.tlHidden ?? null, rowsLeft: rowsLeft(this.tlBase, TL_H), waiting: shown && this.tlWait === true,
      cw: M?.cw ?? null, turns: T?.turns.length ?? 0, drawn: T ? T.to - T.from + 1 : 0, spans,
      layers: T ? T.spans.size + new Set(M.grow.map((g) => g.k)).size : 0, live: M?.geo.live ?? -1,
      grow: (M?.grow ?? []).map((g) => ({ k: g.k, x0: Math.round(g.x0), x1: Math.round(g.x1) })), labels: T?.labels.length ?? 0, ms: this.tlMs ?? null,
      made: { geo: TL_MADE.geo, layout: TL_MADE.layout, tail: TL_MADE.tail, tracks: TL_MADE.tracks, paths: TL_MADE.paths },
    };
  }
  // A press on the lanes: the nearest step in that lane within 4 px, else its turn's heading
  // (timeline.js timelineHit), with the running turn's growing bars as the last draw had them.
  // local_position is in Herdr px from the lanes' corner. M and whole: the model and the turns
  // (their array) of the frame pressed. A press that comes after the pane is on other turns (a
  // pick, a clear, a session started over) and before its next frame does nothing: a row's key is
  // its place ("tr:0:3:1"), so one of the strip pressed would name a row that took it (after a
  // clear it would not, and does nothing all the same). In the same array, the row pressed must
  // still be the one at its place (tlSame).
  tlPress(e, cx, M, whole) {
    const p = e?.local_position;
    if (this.tlWait || p?.x == null || whole !== (this.current()?.turns ?? null)) return;
    const z = this.zoom();
    const li = p.y == null ? -1 : Math.floor(p.y / z / TL_LANE);
    const lane = TL_LANES[li] ?? null;
    const hit = timelineHit(M.L, M.heads, p.x / z, lane, M.nowMs, lane ? p.y / z - li * TL_LANE : null);
    if (hit && this.tlSame(M.heads[M.L.index.get(hit.turn)], hit.key !== hit.turn) && this.tlPick(hit, cx)) cx.notify();
  }
  // Whether the turn of heading h, as drawn, is still the session's turn at its place, so that the
  // keys of its rows name the rows drawn. OpenCode's unfinished turn is cut back at each read and
  // read again as another object: its heading's key then names the same turn where its time and
  // words are the same, and a step's is not known to. Past STEP_MAX steps a call can take the place
  // of words (turns.js addStep, stepsDropped): no step of that turn answers until its rows are made
  // again.
  tlSame(h, step) {
    // A turn that is not held: its rows are the session's server's, the same ones still listed.
    if (h.old) return feedHas(this.sessions[h.si], h);
    const t = turnBy(this.sessions[h.si]?.turns, h.n);
    if (step) return t === h.turn && (t.stepsDropped ?? 0) === h.dropped;
    return t === h.turn || (h.ts != null && t?.ts === h.ts && t.prompt === h.turn.prompt);
  }
  // The row a press picked, as a row click does (ledgerClick): selected, or on the selected
  // row the detail shown or hidden; a step the filter hides gives its turn's heading. The list
  // scrolls to it.
  tlPick(hit, cx = null) {
    const shown = this.ledgerRows();
    const listed = (k) => shown.some((r) => r.key === k);
    const key = listed(hit.key) ? hit.key : listed(hit.turn) ? hit.turn : null;
    if (!key) return false;
    if (key === shown[this.ledgerSel(shown)]?.key) this.toggleDetail(key);
    this.tsel = key;
    this.tscrollTo = key;
    this.trajMoved();
    this.reachRow(key, cx);
    return true;
  }
  // The timeline: a gutter of lane names, then the strip: each turn's number (and its length
  // where there is room) and the ticks, then Input, Model and Tools, a bar per step as long as
  // it took, a tools call that ran while another ran half height on the lower half, the
  // breaks between turns hatched, failed calls red (with a mark over the lane) and a
  // subagent's calls at SUB_ALPHA. An unfinished call's end is torn; in the running turn it
  // grows to now (tlGrow), and the rest stays as placed. The selected row's turn has a lighter
  // band behind it and the selected step's bar an outline. Until the session is read and its
  // rows are built (tlWait) the turns are only part of it, or others; then until the strip's own
  // build is done (tlJob): the slot keeps its height, with one dim line for each.
  timelineView(t, L, shown, i, inks) {
    const box = (el) => el.id("th-timeline").flex_none().w_full().h(TL_H).overflow_hidden().border_b(1).border_color(t.border)
      .bg(alpha(t.foreground, 0.025));
    // One dim line in the slot: while the session is read and then while its rows are built, that
    // it waits for the whole session; after that, while its own build runs over draws, that it is
    // being laid out.
    const waiting = (text) => box(h_flex()).items_center().pl(12)
      .child(div().id("th-tl-wait").text_size(12).text_color(t.dim).child(text));
    // Once a session is read, the ledger gives the rows it had (the transcript's before a pick, the
    // session's before a clear, the turns read so far) until the whole one's are built, over draws
    // of their own: the strip waits for those too. A session that grows keeps its turns' array.
    // And for the turns before the ones held of any of them, while they come (ledgerCut); where they
    // do not come it is of the turns listed.
    this.tlWait = this.ledgerHeld(L) || L.whole !== (this.current()?.turns ?? null) || this.ledgerCut(L)?.loading === true;
    if (this.tlWait) {
      // A build left from before is of the turns before the read, and would ask for a draw in
      // every frame of it (trajFrame) while nothing takes its steps. It is begun again after.
      // The model is of those turns too: kept, the draw that ends the wait would place and lay out
      // every turn at once. With none the strip is built from nothing, over draws.
      this.tlJob = null;
      this.tlModel = null;
      return waiting("The timeline shows once the whole session is read");
    }
    const cw = tlStrip(this.pw());
    const prev = this.tlModel;
    const t0 = now();
    // The model, and a build left for later draws (timeline.js tlDraw), TL_BUILD_MS a draw;
    // trajFrame asks for the next draw while one is left. From nothing (opened, after the wait
    // above, or shown again after a hidden strip dropped its model) a waiting line shows
    // meanwhile. Working off (or on, past the slack), the strip keeps its places but for the last
    // turn's, and is placed again by the build from the next draw on, drawn as it was meanwhile.
    // The build is taken off the pane before its step: Herdr's interrupt can stop the draw inside
    // that step and close the build, and a closed build kept here would throw in every draw after.
    const J0 = this.tlJob;
    this.tlJob = null;
    const D = tlDraw(prev, J0, L.totals.heads, cw, Date.now(), t0 + TL_BUILD_MS, now);
    this.tlJob = D.J;
    if (D.wait) {
      this.tlWait = true;
      // A strip of another session is let go of, or the next draw would begin its build again.
      this.tlModel = null;
      return waiting("Laying out the timeline…");
    }
    const M = D.M;
    this.tlModel = M;
    if (M.L !== prev?.L) this.tlMs = Math.round((now() - t0) * 10) / 10;
    const T = M.L;
    const { whole } = L;
    // Under the key sheet or the settings card the lanes take no press: Herdr gives them one made
    // on the card, or beside it. As this frame is drawn and not at the press, as the settings card
    // closes on a press beside it (on_mouse_down_out) before the lanes get that press. Not covered():
    // the opening draws nothing over the Trajectory, and only the Chat's draws end it.
    const under = this.settingsOpen || this.keysOpen;
    const laneH = 3 * TL_LANE;
    const color = (ink) => (ink === "sub" ? alpha(inks.sub, SUB_ALPHA) : inks[ink] ?? t.dim);
    const at = (k) => { const [lane, ink, track] = k.split("|"); return { lane, ink, half: track === "1", li: TL_LANES.indexOf(lane), track }; };
    const kids = [];
    const hatch = this.hatchLayer(T.gaps, t.border, cw, laneH);
    if (hatch) kids.push(hatch);
    // Each lane's layers in the order a press reads them (timeline.js tlOver), then the running
    // turn's unfinished bars, at now, torn, in that order too.
    const inOrder = (layers) => Array.from(layers, ([k, spans]) => ({ spans, s: at(k) })).sort((a, b) => tlOver(a.s.ink, a.s.half) - tlOver(b.s.ink, b.s.half));
    for (const { s, spans } of inOrder(T.spans)) {
      if (s.li < 0) continue;
      kids.push(this.rectLayer(spans, color(s.ink), `th-tl-${s.lane}-${s.ink}-${s.track}`, cw, s.li * TL_LANE + (s.half ? 8 : 2), s.half ? 6 : 12));
    }
    const grow = new Map();
    for (const g of M.grow) { if (!grow.has(g.k)) grow.set(g.k, []); grow.get(g.k).push([g.x0, g.x1, 1]); }
    let gi = 0;
    for (const { s, spans } of inOrder(grow)) {
      kids.push(this.rectLayer(spans, color(s.ink), `th-tl-grow-${gi++}`, cw, s.li * TL_LANE + (s.half ? 8 : 2), s.half ? 6 : 12));
    }
    // The selected row: its turn's band and, for a step, its bar's outline.
    const sel = shown[i]?.key ?? null;
    const ti = sel ? T.index.get(this.turnOfRow(sel)) : undefined;
    const tb = ti != null ? tlBox(T, ti) : null;
    const seen = tb && tb.x + tb.w >= 0 && tb.x <= cw;
    if (seen && sel !== T.turns[ti].key) {
      const h = M.heads[ti];
      // The step's place among the turn's steps (h.steps).
      const si = (h.steps ?? []).findIndex((r) => r?.key === sel);
      const lane = si >= 0 ? LEDGER_KINDS[tlRow(h, si).lk]?.lane : null;
      // The bar as drawn: on a turn under 2 px its lane's span (timeline.js tlBar), so the
      // outline is around what the layers drew, not left of it.
      const b = lane ? tlBar(T, M.heads, ti, si, M.nowMs) : null;
      if (b && b.x1 >= 0 && b.x0 <= cw) {
        kids.push(div().id("th-tl-sel").absolute().left(b.x0 - 2).w(b.x1 - b.x0 + 4).top(TL_LANES.indexOf(lane) * TL_LANE + (b.track ? 8 : 2) - 2)
          .h((b.track ? 6 : 12) + 4).rounded(2).border_1().border_color(t.foreground));
      }
    }
    // No bar at all, though there are calls: they have no times (OpenCode, Cursor and Antigravity).
    // One dim line says so, in the Model lane, over the hatching. Not before the first call: a turn
    // with only its prompt has no bar yet, whatever the agent.
    const bare = !T.spans.size && !M.grow.length && M.heads.some((h) => h.cnt?.tools);
    if (bare) {
      kids.push(h_flex().id("th-tl-none").absolute().top(TL_LANE).left(0).h(TL_LANE).bg(t.background)
        .child(h_flex().h_full().px(5).items_center().bg(alpha(t.foreground, 0.025)).text_size(12).text_color(t.dim).child(NO_TIMES)));
    }
    const band = seen
      ? div().id("th-tl-band").absolute().top(TL_PT).left(Math.max(0, tb.x)).w(Math.max(2, Math.min(cw, tb.x + tb.w) - Math.max(0, tb.x)))
        .h(TL_AX + TL_TK + TL_LT + laneH).rounded(3).bg(alpha(t.foreground, 0.06))
      : null;
    const lanes = div().id("th-tl-lanes").relative().w(cw).h(laneH).cursor_pointer().overflow_hidden()
      .on_mouse_down("left", (e, cx) => { if (!under) this.tlPress(e, cx, M, whole); })
      .children(kids);
    // Every number, tick and fail mark the layout gives: the numbers every k-th turn's, apart by
    // their own width and a gap, the ticks 62 and the fail marks 6 px apart, so there are never
    // more than fit (test/timeline.test.js). The selected turn's number is always there: it
    // takes the place of any it touches. The marks are one layer.
    const labels = div().id("th-tl-labels").relative().w(cw).h(TL_AX).overflow_hidden()
      .children(tlNumbers(T, M.heads, ti).map((l) => h_flex().absolute().top(0).left(l.x).w(Math.min(l.w, 160)).h(TL_AX).pl(5).gap(5).items_center()
        .border_l(1).border_color(t.border).text_size(10.5)
        .child(div().flex_none().text_color(t.foreground).child(l.text))
        .when(Boolean(l.total), (el) => el.child(div().flex_none().text_color(t.dim).child(l.total)))));
    const ticks = div().id("th-tl-ticks").relative().w(cw).h(TL_TK).overflow_hidden()
      .children(T.ticks.map((k) => div().absolute().top(0).left(k.x).h(TL_TK).pl(3).border_l(1).border_color(t.dim)
        .text_size(9.5).font_family(this.mono()).text_color(t.dim).child(k.text)))
      .child(this.rectLayer(this.failSpans(T.fails), inks.failed, "th-tl-fails", cw, TL_TK - 4, 4));
    const name = (word) => div().h(TL_LANE).flex().items_center().text_size(10.5).text_color(t.dim).child(word);
    return box(h_flex()).items_start()
      .child(v_flex().id("th-tl-gutter").flex_none().w(TL_GUT).pl(12).pt(TL_PT + TL_AX + TL_TK + TL_LT)
        .child(name("Input")).child(name("Model")).child(name("Tools")))
      .child(v_flex().id("th-tl-area").relative().flex_none().w(cw).pt(TL_PT)
        .when(Boolean(band), (el) => el.child(band))
        .child(labels).child(ticks).child(div().h(TL_LT)).child(lanes));
  }
  // The fail marks as spans 6 px wide, made again only for a new layout's marks, so the kept
  // path is found by identity.
  failSpans(fails) {
    if (this.tlFails?.src !== fails) this.tlFails = { src: fails, spans: fails.map((x) => [x - 3, x + 3]) };
    return this.tlFails.spans;
  }
  // A layer of filled bars, each span [x0, x1] px of a strip cw px wide (a torn one [x0, x1, 1],
  // timeline.js tornPoints), top px down the lanes and h px tall: one painted path where Herdr
  // has one (its points in % of the layer), else at most 60 divs, and a torn end as its rows
  // of whole px (a 12 px bar is 7 divs) for up to 40 of them, the ones after them plain bars
  // among the 60. A growing layer's bars come in row order, not left to right, so where 40 torn
  // ones and more than 60 plain ones are in view, some it joins are short (ledger.js coarse
  // takes them in order). The path is kept by the layer's
  // id while its spans, width, height and colour stay the same (timeline.js tlPathOf, tlKeep):
  // building it was most of the strip's paint time.
  rectLayer(spans, color, id, cw, top, h) {
    const win = globalThis.window;
    const PAINT = paintKit();
    if (PAINT && typeof win?.paint_path === "function" && spans.length) {
      try {
        this.tlKeep ??= new Map();
        const path = tlPathOf(this.tlKeep, id, spans, `${cw}|${h}|${colorKey(color)}`, (list) => fillPath(PAINT, list, cw, h));
        return win.paint_path(path, color).absolute().left(0).top(top).w(cw).h(h);
      } catch { this.tlKeep?.delete(id); /* the divs below */ }
    }
    const inView = spans.filter(([a, z]) => z > 0 && a < cw);
    const plain = [];
    const tears = [];
    for (const sp of inView) {
      if (sp[2] && sp[1] <= cw && tears.length < 40) tears.push(sp);
      else plain.push([Math.max(0, sp[0]), Math.min(cw, sp[1])]);
    }
    const few = plain.length > 60 ? coarse(plain.map(([a, z]) => [a / cw, z / cw]), 60).map(([a, z]) => [a * cw, z * cw]) : plain;
    const torn = tears.flatMap(([a, z]) => polyRows(tornPoints(a, z, h), h).filter((r) => r.x1 > 0));
    return div().id(id).absolute().left(0).top(top).w(cw).h(h)
      .children(few.map(([a, z]) => div().absolute().top(0).h_full().left(a).w(Math.max(1, z - a)).rounded(1).bg(color)))
      .children(torn.map((r) => div().absolute().top(r.y).h(r.h).left(Math.max(0, r.x0)).w(Math.max(0.5, r.x1 - Math.max(0, r.x0))).bg(color)));
  }
  // The breaks between turns, hatched (timeline.js hatchLines: 45 degree lines 5 px apart in
  // each break 4 px or wider, at most TL_HATCH_MAX), one stroked path; a faint fill where
  // Herdr has no stroked path. The breaks in view 4 px or wider and the built path are kept
  // with the layout's breaks (by identity) and the width, height and colour (tlHatch), so a
  // draw that keeps the layout neither filters the breaks again nor builds the path.
  hatchLayer(gaps, color, cw, h) {
    const key = `${cw}|${h}|${colorKey(color)}`;
    let k = this.tlHatch;
    if (!k || k.gaps !== gaps || k.key !== key) {
      const wide = gaps.filter(([a, z]) => z - a >= 4 && z > 0 && a < cw).map(([a, z]) => [Math.max(0, a), Math.min(cw, z)]);
      k = this.tlHatch = { gaps, key, wide, path: null };
    }
    const wide = k.wide;
    if (!wide.length) return null;
    const win = globalThis.window;
    const STROKE = strokeKit();
    if (STROKE && typeof win?.paint_path === "function") {
      try {
        if (!k.path) {
          TL_MADE.paths++;
          const px = (v) => `${((v / cw) * 100).toFixed(3)}%`;
          const py = (v) => `${((v / h) * 100).toFixed(3)}%`;
          let b = STROKE.PathBuilder.stroke(1);
          for (const [x0, y0, x1, y1] of hatchLines(gaps, cw, h).lines) b = b.move_to(px(x0), py(y0)).line_to(px(x1), py(y1));
          k.path = b.build();
        }
        return win.paint_path(k.path, color).absolute().top(0).left(0).size_full();
      } catch { k.path = null; /* the fills below */ }
    }
    return div().id("th-tl-gaps").absolute().top(0).left(0).size_full()
      .children(coarse(wide.map(([a, z]) => [a / cw, z / cw]), 60).map(([a, z]) => div().absolute().top(0).h_full().left(a * cw).w(Math.max(1, (z - a) * cw)).bg(alpha(color, 0.5))));
  }

  // The heading, 40 px: the list icon and "Inspector", the failures with the
  // previous and next arrows, then the timeline button from TL_MIN_W px, the settings button,
  // and the Chat button when the Trajectory shows in the Chat's own pane.
  // In a Trajectory pane that Herdr's own header names (syncName), the list icon and the word
  // go: from FILTER_MIN px the whole row goes and its controls end the filter row (trajTools);
  // narrower, the row keeps only its controls; under 200 px it is left out unless calls failed
  // (its red dot).
  trajHeading(t, L, shown, i, filters = false) {
    const fails = this.failCount(L, shown, i);
    const named = this.trajPane && Boolean(this.paneNamed);
    if (named && filters && !trajCompact(this.trajPx())) return null;
    // Below 200 px, the icon alone (ledger.js trajCompact), with a red dot at its corner when
    // calls failed, and the count in its tooltip; f and Shift f still go through them.
    // In the Chat's own pane (y in a Chat under 480 px) its way back stays: the settings and the
    // Chat buttons as icons after it, the list icon given up for them when the three do not fit
    // (HEAD_ICON_MIN inside the frame).
    const form = trajCompact(this.trajPx());
    if (form) {
      const inChat = this.traj && !this.trajPane;
      // Its own named pane with no failed call: no heading, and nothing built for it.
      if (!inChat && named && !fails) return null;
      const icon = () => div().id("th-traj-icon").flex_none().relative().tooltip(fails ? `Inspector · ${fails}` : "Inspector")
        .child(svg(ICON("list")).size(14).text_color(t.muted))
        .when(Boolean(fails), (el) => el.child(div().id("th-traj-icon-fails").absolute().top(-2).right(-3).size(6).rounded(3).bg(t.blocked)));
      const head = h_flex().id("th-traj-heading").flex_none().h(LEDGER_HEAD).px(COMPACT_PAD).gap(2).items_center().border_b(1).border_color(t.border);
      if (!inChat) return head.justify_center().child(icon());
      return head
        .when(form === "line" && this.pw() >= HEAD_ICON_MIN, (el) => el.child(icon()).child(div().flex_1()))
        .when(form !== "line" || this.pw() < HEAD_ICON_MIN, (el) => el.justify_center())
        .child(this.iconButton(t, "th-settings", "sliders-horizontal", "Settings (,)", this.headerClick("settings"), this.settingsOpen))
        .child(this.iconButton(t, "th-traj-chat", "messages", "Back to the Chat (y)", (_e, cx) => { this.leaveTraj(); cx.notify(); }));
    }
    if (named) return h_flex().id("th-traj-heading").flex_none().h(LEDGER_HEAD).px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .children(this.trajTools(t, L, shown, i));
    return h_flex().id("th-traj-heading").flex_none().h(LEDGER_HEAD).px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(svg(ICON("list")).size(14).flex_none().text_color(t.muted))
      .child(div().flex_none().text_size(13.5).font_semibold().text_color(t.foreground).child("Inspector"))
      .children(this.trajTools(t, L, shown, i));
  }

  // A read that failed, said in the Inspector too (the Chat's banner and its empty state say it
  // there): what failed, the reader's own words for it, and Retry, which reads the session again
  // from the top (retryRead). With turns read before it failed, they stay listed under it. null
  // with no failure, and while the pane's own refusal is shown.
  readFault(t) {
    const s = this.current();
    // Its machine gave no answer (the lookup found out, or the read): the one banner for that.
    const lost = this.lostSpec(t);
    if (lost) return this.banner(t, lost[0], lost[1], lost[2], lost[3], lost[4]());
    if (!s?.error) return null;
    const some = s.loaded || s.turns.length > 0;
    return this.banner(t, t?.blocked, "alert", ...(busySaid(s.on, s.error) ?? [some ? "Could not read the transcript" : "Couldn't read this session", s.error]), [this.retryButton(t)]);
  }

  // The heading's controls after its name: the failures with the previous and next arrows,
  // a spacer, the timeline button from TL_MIN_W px, the dock button in its own pane, settings, and the Chat button in the
  // Chat's own pane.
  trajTools(t, L, shown, i) {
    const fails = this.failCount(L, shown, i);
    const arrow = (id, icon, tip, name) => this.iconButton(t, id, icon, tip, (_e, cx) => { this.ledgerAction(name, cx); cx.notify(); });
    return [
      ...(fails ? [h_flex().id("th-traj-fails").flex_none().gap(4).items_center().ml(4)
        .child(div().flex_none().size(6).rounded(3).bg(t.blocked))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(fails))
        .child(arrow("th-traj-fail-prev", "chevron-up", "Previous failed call (Shift f)", "lfailBack"))
        .child(arrow("th-traj-fail-next", "chevron-down", "Next failed call (f)", "lfail"))] : []),
      div().flex_1(),
      ...(this.tlCan() ? [this.iconButton(t, "th-traj-timeline", "chart-gantt", this.tlShown() ? "Hide the timeline (b)" : "Show the timeline (b)",
        (_e, cx) => { this.toggleTimeline(); cx.notify(); }, this.tlShown())] : []),
      // In its own pane: to the bottom of the tab, or back to the right of the Chat.
      ...(this.trajPane ? [this.iconButton(t, "th-traj-dock", this.trajDock === "bottom" ? "panel-right" : "panel-bottom",
        this.trajDock === "bottom" ? "Move to the right of the Chat (e)" : "Move to the bottom of the tab (e)", (_e, cx) => { this.ledgerAction("dock", cx); cx.notify(); })] : []),
      this.iconButton(t, "th-settings", "sliders-horizontal", "Settings (,)", this.headerClick("settings"), this.settingsOpen),
      ...(this.traj && !this.trajPane ? [this.labelButton(t, "th-traj-chat", "Chat", "Back to the Chat (y)",
        (_e, cx) => { this.leaveTraj(); cx.notify(); })] : []),
    ];
  }

  // The filter buttons: Input, Model and Tools each with their swatch, Failed with a red dot,
  // User with the user mark. From 900 px they say "Failed only" and "User only", with counts.
  // tail: the heading's controls (trajTools), at the row's end, where the heading row is left out.
  filterBar(t, totals, w, inks, held = false, tail = null) {
    const sq = (c) => div().flex_none().size(8).rounded(2).bg(c);
    const swatch = {
      input: h_flex().flex_none().gap(1).child(sq(inks.user)).child(sq(inks.agent)).child(sq(inks.context)),
      model: sq(inks.model), tools: sq(inks.tools),
      failed: div().flex_none().size(6).rounded(3).bg(inks.failed),
      user: svg(ICON("user")).flex_none().size(12).text_color(inks.user),
    };
    const f = this.tfilter;
    return h_flex().id("th-traj-filters").flex_none().h(LEDGER_FILTERS).px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .children(filterButtons(totals, w, held).map((b) => {
        const on = Boolean(f[b.key]);
        return h_flex().id(`th-filter-${b.key}`).flex_none().h(24).px(8).gap(6).items_center().rounded(5).cursor_pointer()
          .text_size(12).text_color(on ? t.foreground : t.dim).when(on, (el) => el.bg(t.raised))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.ledgerFilter(b.key); cx.notify(); })
          .child(swatch[b.key])
          .child(div().flex_none().child(b.label))
          .when(b.count != null, (el) => el.child(div().flex_none().text_color(t.dim).child(String(b.count))));
      }))
      .when(Boolean(tail), (el) => el.children(tail));
  }

  // The room the list and a detail under it share, for the detail's height (ledger.js
  // detailUnder): the pane's height less what is above and below them (troomOff), less a
  // timeline's height while one is shown. null until a list has been measured.
  // The list's size callback gives the parts (noteRoom): the list's height with no timeline
  // above it, and the height of the detail under it, which together are the room with no
  // timeline. The pane's own height may be read before or after the list's in one layout, so the
  // sum is kept and taken off the pane's height at the next draw, when both are that layout's.
  // A list with no height says only that the room is no more than the detail's height: that is
  // taken for the room where nothing better was measured, and else what was measured is kept,
  // moved with the pane's height.
  underRoom() {
    const rootH = this.rootH ?? 600;
    if (this.troomSum != null) { this.troomOff = rootH - this.troomSum; this.troomSum = null; }
    if (this.troomOff == null) return null;
    return rootH - this.troomOff - (this.tlSlot ? TL_H : 0);
  }
  // The height of a detail under the list (tdUnder: as drawn, for noteRoom).
  underH() {
    this.tdUnder = detailUnder(this.rootH ?? 600, this.underRoom());
    return this.tdUnder;
  }
  noteRoom(h, base, under) {
    const d = under ? this.tdUnder ?? 0 : 0;
    if (h >= 1 || !under || this.troomOff == null) this.troomSum = base + d;
  }

  // The ledger: a uniform LEDGER_ROW px list, so Herdr places every row with no measuring.
  // right: the detail sits at its right, in a row, where the list takes the row's height
  // (h_flex centres its children, so it would have none).
  ledgerList(t, shown, i, cols, inks, cx, right = false, folder = null) {
    const sel = shown[i]?.key ?? null;
    // The rows' columns: with the kind's word for a mark, the words give up its room (detail.js rowCols).
    const mark = rowMark(this.pw());
    const rcols = mark.form === "word" ? { ...cols, markW: mark.w } : cols;
    const at = home();
    // The first draw shows the selected row (the newest heading when none is selected).
    landSide(this, shown);
    if (!this.tscrolled && shown.length) { this.tscrollTo ??= sel; this.tscrolled = true; }
    // The list grew since: the newest turns alone until the first build ends, the turns read so
    // far until the read does. At the end of each, once, the selected row is shown again, unless
    // the reader moved the list or the selection meanwhile.
    const built = shown.length > 0 && !this.ledgerShown?.partial;
    // Whether the first build was still going on at the last draw (tanchor, below).
    const first = !this.tbuilt;
    const readDone = built && !this.unread() && !this.ledgerJob;
    if (built && (!this.tbuilt || (readDone && !this.tread))) {
      if (!this.tmoved) this.tscrollTo ??= sel;
      this.tbuilt = true;
      if (readDone) this.tread = true;
    }
    // A new turn came in after the newest one this list had (that one is still in the session, so
    // not a pick or a restart), with the reader at the list's newest: the list shows it, selected.
    if (this.trajPane && readDone) this.followTraj(shown);
    // The row itself, or its turn's heading when the filter hides it.
    const place = (key, list) => {
      const at = this.ledgerAt(list, key);
      return at >= 0 ? at : this.ledgerAt(list, this.turnOfRow(key));
    };
    // The newest turn's heading in the middle of a short list left the turn's last rows under the
    // edge: where the pane itself goes to that heading (the opening, a follow) and the turn fits
    // whole, it is shown to its last row. Not where the reader moved to it (trajMoved), nor in the
    // draw that shows or hides the detail: the list's height is the last layout's.
    const own = (!this.tmoved || this.tfollow !== false) && (this.tdetailSized === undefined || this.tdetailSized === this.detailOpen());
    const fits = (at, list) => own && at >= 0 && list[at]?.kind === "trh" && at === newestHead(list) && (list.length - at) * LEDGER_ROW <= (this.tlistH ?? 0);
    const askRow = (at, list) => {
      this.tfit = fits(at, list) ? { moves: this.tmoves, n: list.length, h: this.tlistH, turn: list[at].turn, key: list[at].key } : null;
      this.tAsk(this.tfit ? list.length - 1 : at, "center");
    };
    // Shown so (tfit), and since then that turn got a row, or the list another height, with no move of the
    // reader's: again, or its heading alone once the list is too short for it.
    const fit = this.tfit;
    if (fit && built && (this.tend || fit.cut) && !this.tback && this.tscrollTo == null && fit.moves === this.tmoves && (fit.n !== shown.length || fit.h !== this.tlistH)) {
      const k = newestHead(shown);
      const same = k >= 0 && (shown[k].turn === fit.turn || shown[k].key === fit.key);
      if (same && (fits(k, shown) || fit.h > this.tlistH)) this.tscrollTo = shown[k].key;
      Object.assign(fit, { n: shown.length, h: this.tlistH, cut: false });
    }
    const cut = this.tcut;
    const moves = this.tmoves;
    // The transcript these rows are of: after a pick, the one before's stay drawn while the new
    // one's are built. Its keys name the new one's turns, so its list writes and selects nothing.
    const src = this.ledgerShown?.sessions;
    const ours = () => cut === this.tcut && src === this.sessions;
    const goTo = this.tscrollTo;
    const j = goTo ? place(goTo, shown) : -1;
    // After a trim (keepTop): the reader's place, asked for when the rebuild has ended, if nothing
    // else is. Kept until that list is laid out, so a draw Herdr stops asks again. A row asked for
    // and shown before then is where the reader is. "center" is the one ask that lands a row at the
    // same place from above it and from below: the row half a view under the reader's brings theirs
    // to the top (less than a row past it); the first row is asked for itself, so its top is not cut.
    // After a restart (trajPlace) not before its session is read and the rows of all it brought are
    // built; a row that did not come back leaves the reader at the end.
    const toTop = (at) => (at ? Math.min(shown.length - 1, at + Math.ceil((this.tlistH ?? 0) / LEDGER_ROW / 2 - 0.5)) : 0);
    // A row asked for is the reader's place too, until a layout has shown it: a page of older turns
    // can come before that (a draw Herdr stopped), or before the row is built. Dropped, it left the
    // list where the next page found it. mid: at the view's middle, as it was asked for.
    if (goTo && (j >= 0 || (this.ledgerShown?.partial && !this.tback?.again))) this.tback = { end: false, key: goTo, mid: true };
    const spot = (at) => (this.tback.mid ? at : toTop(at));
    const again = this.tback?.again != null;
    const back = j >= 0 || (!this.ledgerShown?.partial && !(again && (!shown.length || this.ledgerJob || this.againOn()))) ? this.tback : null;
    if (back && j < 0) {
      let at = back.end ? shown.length - 1 : place(back.key, shown);
      if (at < 0 && again) at = shown.length - 1;
      if (at >= 0) this.tAsk(spot(at), "center");
    }
    // Until then it is asked for too, each time rows come in over the ones built, once its row is
    // among them: the rows of the older turns can be long on their way from another machine.
    const wait = back ? null : this.tback;
    if (wait && !goTo && this.tbackN !== shown.length) {
      const at = wait.end ? shown.length - 1 : place(wait.key, shown);
      if (at >= 0) this.tAsk(spot(at), "center");
    }
    this.tbackN = wait ? shown.length : null;
    // The first build puts older turns in over the rows built so far, and Herdr keeps the list's
    // place in px from its top, so a reader who moved in those rows would be on other rows at
    // each draw and near the session's first turns at its end. The row a layout of that list
    // had at its top (tanchor, with the list's length and the reader's moves then) is asked for
    // again once rows have come in over it, in each such draw and in the one that ends the
    // build, as after a trim ("center", above). Not over a move of the reader's since that
    // layout (its top is not known until the next one), nor over another ask. The first build
    // only: a list built again after a trim keeps its rows on screen and has its own ask (tback).
    const anchor = this.tanchor;
    // A reader who moved nothing keeps the selected row, the newest turn as the list opens: without
    // it the list showed the oldest rows built while the ones before them were on their way.
    if (anchor && first && !goTo && !back && !again && anchor.cut === cut && anchor.src === src && anchor.moves === this.tmoves && anchor.n !== shown.length) {
      const at = place(this.tmoved ? anchor.key : sel, shown);
      if (at >= 0) this.tAsk(this.tmoved ? Math.min(shown.length - 1, at + Math.ceil((this.tlistH ?? 0) / LEDGER_ROW / 2 - 0.5)) : at, "center");
    }
    if (!this.ledgerShown?.partial) this.tanchor = null;
    if (goTo) {
      // Now, and again once the list has its size (a timer asked for in a draw may not run
      // before the list is laid out at a new width).
      if (j >= 0) {
        this.tasking = true;
        askRow(j, shown);
        this.tgone = goTo;
        this.after(cx, 16, (cx) => {
          // By key: rows can have come in over it since. Not after a trim: the key then names
          // another turn. Nor over the reader's move since, nor another row gone to since: the place taken
          // over from the pane before (landSide) can come while the newest row's repeat waits.
          if (cut !== this.tcut || moves !== this.tmoves || goTo !== this.tgone) return;
          const now = this.ledgerShown?.shown ?? [];
          const at = place(goTo, now);
          if (at >= 0) askRow(at, now);
          cx.notify();
        });
      }
      // Let go of last: a draw Herdr stops before this asks again.
      this.tscrollTo = null;
      this.tasking = false;
    }
    // Whether this frame draws a detail under the list (trajFrame), for the room they share (noteRoom).
    const under = !right && this.detailOpen() && Boolean(shown[i]);
    return div().id("th-traj-listbox").flex_1().min_h(0).min_w(0).w_full().relative().when(right, (el) => el.h_full())
      // Its height, in design px, for the rows it keeps (ledger.js rowsLeft), and what it would
      // be with no timeline above it (tlBase: TL_H px more when the frame drew one, tlSlot).
      .on_size_change((size, cx) => {
        const h = size.height / this.zoom();
        const slot = Boolean(this.tlSlot);
        const base = h + (slot ? TL_H : 0);
        this.noteRoom(h, base, under);
        // A change in base under 1 px is taken only where it takes or gives the timeline its
        // fourth row, and not at the first size measured after the timeline came or went: base is
        // worked out in two ways there, and a part of a px between them would show and hide it by
        // turns.
        const last = this.tlSeen;
        this.tlSeen = { slot, base };
        const flips = last?.slot === slot && last.base !== base && this.tlFits(base) !== this.tlFits(this.tlBase);
        const takes = flips || Math.abs(base - (this.tlBase ?? -9)) >= 1;
        // Whether the detail came or went since the last size: its opening under the list makes
        // the list shorter, and asks for the selected row itself.
        const detail = this.detailOpen();
        const opened = this.tdetailSized !== undefined && detail !== this.tdetailSized;
        this.tdetailSized = detail;
        if (!takes && Math.abs(h - (this.tlistH ?? -9)) < 1) return;
        // At the list's end, a shorter list keeps the end (Herdr keeps the offset from the top,
        // so the newest rows would go out of view). At the end by tatEnd (its end in view at a
        // layout, and since then no move of the reader's and no ask of the pane's for a row),
        // not by tend: the layout at the new height may come before this, with the end already
        // off. Nor by tfollow, which stays on while the pane shows an older row (the detail
        // opened under the list on the selected one). Not when the detail opens under it: that
        // asks for the selected row, which wins.
        // Nor where the newest turn is shown whole (tfit): the next draw asks for what now fits.
        if (h < (this.tlistH ?? 0) - 1 && this.tatEnd === true && !opened && !this.tscrollTo) {
          if (this.tfit && this.tfit.moves === this.tmoves) this.tfit.cut = true;
          else this.tAsk("end");
        }
        this.tlistH = h;
        if (takes) this.tlBase = base;
        cx.notify();
      })
      .on_scroll_wheel((e) => {
        // Not covered(): the opening draws nothing over the Trajectory (timelineView).
        if (this.settingsOpen || this.keysOpen) return;
        // Down from the list's end, which a kept place goes back to (keepTop, trajPlace), is no move: a wheel
        // runs on for a while after the reader let go of it.
        if (this.tback?.end && Number(e?.delta?.y) < 0) return;
        // A row asked for in a draw Herdr stopped: the reader moved since, so it is not asked again.
        if (this.tasking) { this.tasking = false; this.tscrollTo = null; }
        this.trajMoved();
      })
      .child(v_virtual_list("th-traj-list", shown.length, LEDGER_ROW, (j) => shown[j]?.key ?? `gone:${j}`,
        (range) => {
          // gpui also asks for row 0 alone, to measure the list's width. A list from before a trim is
          // laid out again when Herdr stops the next draw, or repaints with no draw between: its rows
          // name turns by their old numbers, so it writes nothing.
          if (ours() && !(range.start === 0 && range.end === 1 && shown.length > 1)) {
            this.trajRead(shown);
            this.ttop = shown[range.start]?.key ?? null;
            // The row at the top of a list still being built, for the draw that puts rows in over it.
            if (!this.tbuilt && this.ledgerShown?.partial && this.ledgerShown.shown === shown && this.ttop) this.tanchor = { key: this.ttop, n: shown.length, moves: this.tmoves, cut, src };
            // Where Herdr gives the offset (tpos), the end is in view only with the offset there:
            // the rows drawn go on two past the bottom edge.
            this.tend = range.end >= shown.length && (!this.tpos || this.tpos.end);
            // Kept through a layout with the end off (tatEnd), for a list made shorter.
            if (this.tend) this.tatEnd = true;
            // The end of a whole list in view: the reader is at the newest (followTraj), until they
            // move. Not of a list still built from the newest turn on: its end is always near. Nor of
            // a session read again (trajPlace), whose first rows are few.
            if (this.tend && built && this.tback?.again == null) this.tfollow = true;
            if (back === this.tback) this.tback = null;
          }
          const out = [];
          for (let j = range.start; j < range.end; j++) out.push(this.ledgerRow(t, shown[j], shown[j]?.key === sel, rcols, inks, folder, at));
          return out;
        })
        .track_scroll(this.tscroll)
        .on_item_click((key, cx) => {
          // A key from before a trim of its session, or of the transcript before a pick, names another
          // turn now: such a press is let go.
          const turn = ours() ? null : shown.find((r) => r.key === key)?.turn;
          if (!ours() && (!turn || this.findTurn(this.turnOfRow(key)) !== turn)) return;
          if (this.ledgerClick(key, cx)) cx.notify();
        })
        .size_full());
  }

  // The result a call's row shows the first line of (detail.js rowWords, fitted to the list's
  // width by rowCols): the one the reader kept
  // (Claude Code's), else the result read for the detail, for a call that has ended, under the
  // key of the session's machine (callKey). A subagent's row has its state there instead.
  rowOut(r) {
    if (!r.call || r.sub || r.open || r.reading) return null;
    if (r.out) return r.out;
    const s = this.sessions?.[r.si];
    return s?.file ? this.calls?.get(this.callKey(s, r.call))?.out ?? null : null;
  }
  // folder and at: the session's folder and the home folder, for a shell call's cd (cdRow).
  ledgerRow(t, r, on, cols, inks, folder = null, at = null) {
    if (!r) return div().h(LEDGER_ROW);
    const mono = this.mono();
    if (r.kind === "sess") {
      return h_flex().id(r.key).h(LEDGER_ROW).px(10).items_center().text_size(11.5).text_color(t.dim)
        .child(div().truncate().child(this.sessions?.[r.si]?.reason === "back" ? `Back to session${r.ts ? ` · started ${fmtTime(r.ts)}` : ""}` : `New session${r.ts ? ` · ${fmtTime(r.ts)}` : ""}`));
    }
    const rw = this.rowW();
    const c = compactRow(r, Math.round(rw) + PANE_FRAME, rw);
    if (c && r.kind !== "sess") return this.ledgerCompact(t, r, on, inks, c);
    if (r.kind === "trh") return this.ledgerHead(t, r, on, inks);
    const k = rowLook(r);
    const ink = inks[k.ink] ?? t.dim;
    const { start, dur } = rowTimes(r);
    // rw (rowW): the list's width along the bottom, elsewhere the pane's (the list's under 900 px), never the window's.
    const cd = r.tool && !r.sub && toolKind(r.tool) === "command" ? cdRow(r.text, folder, at, rw) : null;
    const cdSays = cd ? cdTip(r.text, folder, at) : null;
    const subText = r.sub?.state && !r.failed ? [r.sub.state, r.sub.tokens ? `${fmtTokens(r.sub.tokens)} tok` : null].filter(Boolean).join(" · ") : "";
    // The columns the words have: the list's width less the row's other parts (detail.js rowCols).
    // The name is cut to the row first (rowTool), and its words have what it leaves.
    const after = [subText, r.status].filter(Boolean).join("   ");
    const listW = this.trajShape().listW;
    const name = r.tool ? rowTool(r.tool, listW, cols, after) : null;
    const room = r.tool ? rowCols(listW, cols, name, cd?.dir, after) : Infinity;
    // A cut name is whole in the row's tooltip, before a cd's command.
    // Under 300 px, as in the Chat, a row a sender rule marked has the name alone and its tooltip the words.
    const ruled = Boolean(r.rule && r.sender);
    const tip = ruled && rw < 300 ? rowWho(r) : name && name !== r.tool ? [r.tool, cdSays].filter(Boolean).join("\n") : cdSays;
    const words = r.tool
      ? h_flex().flex_1().min_w(0).gap(6).items_center().overflow_hidden()
        .child(div().flex_none().font_family(mono).text_size(12).text_color(t.foreground).child(name))
        .when(Boolean(cd?.dir), (el) => el.child(div().flex_none().font_family(mono).text_size(12).text_color(t.dim).child(cd.dir)))
        .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12).text_color(k.faint ? t.dim : t.muted).child(rowWords(cd ? cd.text : r.text, this.rowOut(r), room) || " "))
      : ruled && rw >= 300
        // The name gives way before the words, as in the Chat (main.js labelView): from 900 px
        // they alone tell this row from a message an agent sent.
        ? h_flex().flex_1().min_w(0).overflow_hidden().text_size(12.5).text_color(t[k.tone] ?? t.foreground)
          .child(div().min_w(0).truncate().child(r.sender)).child(div().flex_none().whitespace_nowrap().child(` · ${RULE_WORDS} · `))
          .child(div().flex_1().min_w(0).truncate().child(r.text || " "))
        : div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t[k.tone] ?? t.foreground).child(ruled ? `${r.sender} · ${r.text ?? ""}` : rowWho(r));
    return h_flex().id(r.key).h(LEDGER_ROW).px(10).gap(8).items_center().cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(on, (el) => el.bg(t.raised)).hover((s) => s.bg(t.hover))
      .when(cols.start, (el) => el.child(div().flex_none().w(cols.startW ?? START_W).whitespace_nowrap().font_family(mono).text_size(11.5).text_color(t.dim).child(start)))
      .child(this.ledgerMark(t, k, ink))
      .child(words)
      .when(Boolean(subText), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(subText)))
      .when(Boolean(r.status), (el) => el.child(div().flex_none().text_size(11.5)
        .text_color(r.failed ? t.foreground : r.lk === "running" ? t.working : t.dim).child(r.status)))
      .child(div().flex_none().w(52).font_family(mono).text_size(11.5).text_color(t.muted).text_right().child(dur))
      .when(cols.bar, (el) => el.child(this.ledgerBar(r, ink, inks)));
  }

  // Below 200 px (ledger.js compactRow), a row on one LEDGER_ROW line: a step's mark, its turn's
  // number and its duration; a heading's number and total on its band; below 64 px, the mark
  // alone. The label and the time are in the tooltip.
  ledgerCompact(t, r, on, inks, c) {
    const mono = this.mono();
    const head = r.kind === "trh";
    const k = head ? null : rowLook(r);
    const row = h_flex().h(LEDGER_ROW).px(COMPACT_PAD).gap(COMPACT_PAD).items_center()
      .when(c.mode === "icon", (el) => el.justify_center())
      .when(Boolean(k), (el) => el.child(this.ledgerMark(t, k, inks[k.ink] ?? t.dim)))
      .when(c.num != null, (el) => el.child(div().flex_none().font_family(mono).text_size(11.5).text_color(head ? t.muted : t.dim).child(c.num)))
      .when(c.mode === "line", (el) => el.child(div().flex_1()))
      .when(c.dur != null, (el) => el.child(div().flex_none().font_family(mono).text_size(11.5)
        .text_color(r.failed ? t.blocked : head && r.going ? t.working : t.muted).text_right().child(c.dur)));
    return div().id(r.key).h(LEDGER_ROW).w_full().relative().cursor_pointer().tooltip(c.tip || " ")
      .when(on || head, (el) => el.bg(on ? t.raised : alpha(t.foreground, 0.035))).hover((s) => s.bg(t.hover))
      .child(row);
  }

  // The kind's mark: an icon on a square tinted with its ink, or a drawn dot, ring or square.
  // From 900 px (ledger.js rowMark, by the pane's width) the kind's word instead, on a pill
  // tinted with its ink as the detail's heading has it, at the left of a column one width for
  // every row. A failed call's ink is the blocked colour; a faint kind's word is dim.
  ledgerMark(t, k, ink) {
    const m = rowMark(this.pw());
    if (m.form === "word") {
      const c = k.faint ? t.dim : ink;
      return h_flex().flex_none().w(m.w).items_center()
        .child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).bg(alpha(c, 0.16)).whitespace_nowrap().text_size(TAG_SIZE).text_color(c).child(k.tag));
    }
    const box = div().flex_none().size(16).rounded(4).flex().items_center().justify_center().bg(alpha(ink, 0.16));
    if (!k.mark) return div().flex_none().size(16);
    if (k.mark === "dot") return box.child(div().size(6).rounded(3).bg(ink));
    if (k.mark === "ring") return box.child(div().size(7).rounded(4).border_1().border_color(k.faint ? t.dim : ink));
    if (k.mark === "square") return box.child(div().size(6).rounded(1).bg(t.dim));
    if (k.mark === "x") return box.bg(alpha(t.blocked, 0.16)).child(svg(ICON("x")).size(11).text_color(t.blocked));
    return box.child(svg(ICON(k.mark)).size(11).text_color(ink));
  }

  // The row's small bar: BAR_W by BAR_H px, as long as the step took on the session's scale
  // (ledger.js barFrac). An unfinished call, running or with no result, fills the track in the
  // grey open ink, its right end one BAR_SLANT px slant; a failed call is red; a subagent's at
  // SUB_ALPHA.
  ledgerBar(r, ink, inks) {
    const slot = div().flex_none().w(BAR_W).h(BAR_H);
    if (r.open) return slot.child(this.slantBar(inks.open, BAR_W, BAR_H, BAR_SLANT));
    if (!rowTimes(r).bar) return slot;
    const c = r.failed ? inks.failed : r.lk === "subagent" ? alpha(inks.sub, SUB_ALPHA) : ink;
    return slot.child(div().h(BAR_H).w(Math.max(2, Math.round(BAR_W * barFrac(r.dur)))).rounded(1).bg(c));
  }
  // A bar w by h px whose right end is one d px slant: a painted path where Herdr has one,
  // else a plain bar.
  slantBar(color, w, h, d) {
    const win = globalThis.window;
    const PAINT = paintKit();
    if (PAINT && typeof win?.paint_path === "function") {
      try {
        const pts = slantPoints(0, w, h, d);
        let b = PAINT.PathBuilder.fill().move_to(pts[0][0], pts[0][1]);
        for (const [x, y] of pts.slice(1)) b = b.line_to(x, y);
        return win.paint_path(b.close().build(), color).w(w).h(h);
      } catch { /* the plain bar below */ }
    }
    return div().w(w).h(h).rounded(1).bg(color);
  }
}
