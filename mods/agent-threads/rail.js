// agent-threads: the rail (a tick for each turn beside the list, and its card), and what floats over
// the list: the Jump to latest pill and the toast. Methods of the pane: the loop at the end of
// main.js copies each method of RailMethods onto the pane's class, so `this` is the pane, as in a
// method written there. Nothing here keeps state.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme } from "herdr";
import { fmtTime } from "./core/turns.js";
import { clipPrompt, flattenMd, ROW, senderLabel, senderParts, senderOrigin, senderIcon, toastStyle, floatStyle, toastTone, TOAST_TONES, over, railLook, pinPromptText, RAIL, railWindow, railSwell, railDay, railRoom } from "./ui.js";
import { ICON, Popup, rowTurnKey, PILL_H, PILL_GAP, FLASH } from "./shared.js";

export class RailMethods {
  // ---- the rail ----
  // On the list's right edge (or left, railSide), in place of the scrollbar, in the list's
  // own view: one tick per turn, 9 px apart at every length, in a window of at most 60% of
  // the list's height and 540 px (ui.js railWindow) that follows the turns on screen. Turns
  // on screen are brighter, the selected turn's tick is longer, a pinned turn's takes the
  // accent colour and the running turn's pulses. A search dims the turns it leaves out. A
  // click brings the turn level with its tick (railJump).
  // A pane too narrow for a whole 70 character line hides the rail (ui.js railRoom), as Codex
  // hides its side rail.
  railShown() {
    return this.view !== "pinned" && !this.pinnedPane && !this.outlined() && (this.railTurns?.length ?? 0) > 1 && railRoom(this.pw(), this.prefs.textSize);
  }
  // The ticks are made once per list of turns and set of pins; on each draw only the window,
  // the selection and the turns on screen are worked out, and only the ticks in the window
  // are drawn (60 at most at any length). Making every tick on every draw, with a pin lookup
  // per turn, took about half of Herdr's time for a draw in a session of 2,000 turns.
  railTicks() {
    const list = this.railTurns ?? [];
    this.pinnedAll();
    const pins = this.pinTurns ?? new Set();
    let base = this.railMemo;
    if (!base || base.list !== list || base.pins !== pins) {
      const all = [];
      const at = new Map();
      const pinAt = [];
      let liveAt = -1;
      list.forEach((x, i) => {
        at.set(x.key, i);
        const prev = list[i - 1];
        const pinned = pins.has(x.turn);
        if (pinned) pinAt.push(i);
        if (x.live) liveAt = i;
        all.push({ key: x.key, last: x, turns: [x], dayStart: Boolean(prev && x.day && x.day !== prev.day), pinned, live: Boolean(x.live), miss: Boolean(x.miss) });
      });
      base = this.railMemo = { list, pins, all, at, pinAt, liveAt };
    }
    const { all } = base;
    const n = all.length;
    // Which turns are on screen, from the range the list last drew.
    const rows = this.rowsMemo ?? [];
    const [a, b] = this.viewRange ?? [0, 0];
    const on = new Set();
    let lo = Infinity;
    let hi = -1;
    for (let i = a; i < Math.min(b, rows.length); i++) {
      const k = rowTurnKey(rows[i]);
      const gi = k ? base.at.get(k) : undefined;
      if (gi != null) { on.add(gi); lo = Math.min(lo, gi); hi = Math.max(hi, gi); }
    }
    // The window stays where it is while the pointer is on the rail (railOn) or its card
    // (railCardOn), and after a dot brought a turn into it until the list moves (railHeld);
    // otherwise it follows the list.
    const range = `${a}:${b}`;
    if (this.railHeld && this.railHeld !== range) this.railHeld = null;
    // A card that closed (its tick left the window) without telling the pointer left it.
    if (!this.railHover) this.railCardOn = false;
    const held = Boolean(this.railOn || this.railCardOn || this.railHeld);
    const day = (i) => all[i].dayStart;
    const W = railWindow(n, day, Math.max(0, this.listH), this.railTop ?? 0, held || hi < 0 ? null : [lo, hi], !held && Boolean(this.follow));
    this.railTop = W.top;
    this.railCut = W.cut;
    const end = W.top + W.count;
    const sel = this.sel ? base.at.get(this.sel) : undefined;
    const ticks = [];
    for (let i = W.top; i < end; i++) {
      const j = i - W.top;
      let fade = 1;
      if (W.top > 0 && j < RAIL.FADE.length) fade = RAIL.FADE[j];
      if (end < n && end - 1 - i < RAIL.FADE.length) fade = Math.min(fade, RAIL.FADE[end - 1 - i]);
      ticks.push({ ...all[i], i, sel: i === sel, inView: on.has(i), fade, dayStart: j > 0 && all[i].dayStart });
    }
    // A pin or the running turn past an end: the nearest one, the running turn first.
    const past = (above) => {
      const live = base.liveAt >= 0 && (above ? base.liveAt < W.top : base.liveAt >= end) ? base.liveAt : -1;
      if (live >= 0) return { i: live, live: true };
      let pin = -1;
      for (const p of base.pinAt) if (above ? p < W.top && p > pin : p >= end && (pin < 0 || p < pin)) pin = p;
      return pin >= 0 ? { i: pin, live: false } : null;
    };
    return { L: { pitch: RAIL.MAX, mark: 2 }, ticks, n, cut: W.cut, top: W.top, dotTop: W.cut ? past(true) : null, dotBottom: W.cut ? past(false) : null };
  }
  // The wheel on the rail moves its window a tick at a time (9 px of a touchpad's travel, or a
  // line from a wheel that counts lines) and the list stays: the rail is drawn over the list,
  // so its handler runs first and stops the event there. A window that is not cut has nothing
  // to move, and the wheel goes on to the list.
  railWheel(e, cx) {
    if (!this.railCut) return;
    cx.stop_propagation();
    const lines = Number(e?.delta_lines?.y) || 0;
    let steps;
    if (lines) steps = Math.sign(lines) * Math.max(1, Math.round(Math.abs(lines)));
    else {
      this.railAcc = (this.railAcc ?? 0) + (Number(e?.delta?.y) || 0);
      steps = Math.trunc(this.railAcc / RAIL.MAX);
      this.railAcc -= steps * RAIL.MAX;
    }
    if (e?.touch_phase === "ended" || e?.touch_phase === "cancelled") this.railAcc = 0;
    if (!steps) return;
    this.readerMoved();
    // Up (a positive delta, as for the list) shows earlier turns.
    this.railTop = Math.max(0, (this.railTop ?? 0) - steps);
    this.railOn = true;
    cx.notify();
  }
  // A press on an end's dot: its turn comes into the window, and the list stays where it is.
  railReveal(i, cx) {
    const base = this.railMemo;
    if (!base) return;
    this.readerMoved();
    const W = railWindow(base.all.length, (k) => base.all[k].dayStart, Math.max(0, this.listH), this.railTop ?? 0, [i, i], false);
    this.railTop = W.top;
    const [a, b] = this.viewRange ?? [0, 0];
    this.railHeld = `${a}:${b}`;
    cx.notify();
  }
  railTip(k) {
    const a = k.turns[0].turn;
    const text = String(a.prompt ?? "").replace(/\s+/g, " ").trim();
    const cut = text.length > 60 ? `${text.slice(0, 59)}…` : text;
    return [`#${this.no(a)}`, k.live ? "now" : fmtTime(a.ts), k.pinned ? "pinned" : null, cut || null].filter(Boolean).join(" · ");
  }
  // The rail card (Herdr 0.1.15, Popup): a first line with the day, the time and the number
  // ("Yesterday · 3:48 PM · #7", the running turn "Today · now · #149") and a pin when the turn
  // is pinned; for an agent message (sent, or matched by a sender rule) its icon and label on
  // a 15 px line; the prompt on two lines; the reply on three, flattened (a table's cells joined
  // with a middle dot, code as "[code]"), or "Working · 0:48" for the running turn. A turn with
  // no reply shows its prompt alone.
  // The reply is flattened once per hovered turn (railReplyMemo), from its first 600
  // characters.
  railCard(k) {
    const a = k.turns[0].turn;
    // The person's own words, as the Pinned rows show them: a quoted line is not the prompt.
    const text = pinPromptText(String(a.prompt ?? "")).replace(/\s+/g, " ").trim();
    const body = clipPrompt(text, 2, RAIL.CARD_CHARS, 200).text;
    let reply = null;
    const st = k.live ? this.liveState(theme(), a) : null;
    if (st) reply = [st.stopped ? st.label : "Working", this.liveClock(st, a)].filter(Boolean).join(" · ");
    else {
      const m = this.railReplyMemo;
      if (m?.turn === a) reply = m.text;
      else {
        const flat = flattenMd(String(this.replyText(a) ?? "").slice(0, 600), 200);
        reply = flat ? clipPrompt(flat, 3, RAIL.REPLY_CHARS, 200).text : null;
        this.railReplyMemo = { turn: a, text: reply };
      }
    }
    return { day: railDay(a.ts), rest: [st && !st.stopped ? "now" : fmtTime(a.ts), `#${this.no(a)}`].join(" · "), pinned: k.pinned, body, reply, origin: senderOrigin(a.sender),
      who: a.agent ? senderLabel(a.sender, 400) : null, icon: a.agent ? senderIcon(a.sender) : null };
  }
  // The rail's side: "right" (the default) or "left" (settings railSide). Only the lane, the
  // side the ticks grow toward and the side the card opens on move.
  railLeft() { return this.prefs.railSide === "left"; }
  railView(t) {
    const { L, ticks, cut, dotTop, dotBottom } = this.railTicks();
    const busy = this.liveState(t).color;
    const look = railLook(this.side());
    const left = this.railLeft();
    // The peak: each tick's width from its distance in px to the hovered tick, set in the draw
    // that opens the card. Distances count the day gaps.
    // Under the settings card or the keys sheet the rail takes no hover, press or wheel.
    const quiet = this.covered();
    const hi = quiet || this.railHover == null ? -1 : ticks.findIndex((k) => k.key === this.railHover);
    let ys = null;
    if (hi >= 0) {
      ys = [];
      let y = 0;
      ticks.forEach((k, i) => { if (i && k.dayStart) y += RAIL.DAY; ys.push(y); y += L.pitch; });
    }
    // The pointer on the rail holds its window (railTicks).
    const rail = v_flex().id("th-rail").absolute().top(RAIL.PAD).bottom(RAIL.PAD).w(look.lane).justify_center()
      .when(!quiet, (el) => el
        .on_hover((on, cx) => { if (Boolean(on) !== Boolean(this.railOn)) { this.railOn = Boolean(on); if (!on) cx.notify(); } })
        .on_scroll_wheel((e, cx) => this.railWheel(e, cx)));
    // A cut end has a 9 px row past it, holding a dot for a pin or the running turn that lies
    // that way; a press brings it into the window.
    const endRow = (id, d, above) => {
      const row = div().id(id).flex_none().relative().w(look.lane).h(L.pitch);
      if (!d) return row;
      const turn = this.railMemo.all[d.i].turns[0].turn;
      const dot = div().absolute().top((L.pitch - RAIL.DOT) / 2).size(RAIL.DOT).rounded(RAIL.DOT / 2).bg(d.live ? busy : t.accent)
        .when(d.live, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
      const place = left ? dot.left(look.right + 3) : dot.right(look.right + 3);
      if (quiet) return row.child(place);
      return row.cursor_pointer().tooltip(`${d.live ? "Working" : "Pinned"} #${this.no(turn)} ${above ? "above" : "below"}`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.railReveal(d.i, cx); })
        .child(place);
    };
    return (left ? rail.left(0).items_start() : rail.right(0).items_end())
      .when(cut, (el) => el.child(endRow("th-rail-up", dotTop, true)))
      .children(ticks.map((k, i) => {
        const hot = i === hi;
        const color = k.live ? busy : k.pinned ? t.accent : k.sel || hot ? t.foreground : k.inView ? t.muted : t.dim;
        const op = (k.miss && !hot ? 0.16 : k.live || k.pinned || k.sel || k.inView || hot ? 1 : 0.5) * (hot ? 1 : k.fade);
        const own = k.sel ? look.sel : look.mark;
        const swell = ys ? Math.max(own, railSwell(look.mark, look.peak, Math.abs(ys[i] - ys[hi]))) : own;
        // A clicked tick (railGrow): out to its grow width at the usual slide, then back over
        // the flash's fade, so the two fade together.
        const grow = this.railGrow?.key === k.key ? this.railGrow : null;
        const w = grow?.on ? look.grow : swell;
        // The mark hangs from the pane's edge and grows inward; it is placed by hand so the
        // peak can be wider than the lane leaves beside the inset.
        // Herdr slides a change of width over 90 ms by itself (round 7, the slide): the draw
        // only sets the new width, and no timer runs in the mod.
        const mark = div().id(`th-mark-${k.i}`).absolute().top(Math.floor((L.pitch - L.mark) / 2)).w(w).h(L.mark).rounded(1).bg(color).opacity(op)
          .transition("width", { duration: grow && !grow.on ? FLASH.FADE : RAIL.SLIDE_MS, easing: "ease-out" })
          .when(k.live, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
        const still = div().id(`th-tick-${k.i}`).flex_none().relative().w(look.lane).h(L.pitch)
          .when(k.dayStart, (el) => el.mt(RAIL.DAY))
          .child(left ? mark.left(look.right) : mark.right(look.right));
        if (quiet) return still;
        const tick = still.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.railClick(k.key, cx); });
        // On Herdr 0.1.15 a hovered tick shows the card beside it, on the rail's inner side;
        // before that, the one-line tooltip.
        if (!Popup) return tick.tooltip(this.railTip(k));
        return Popup.new(`th-tick-card-${k.i}`, tick.on_hover((on, cx) => {
          // A click closed this tick's card (railCardClose): it stays closed until the pointer
          // leaves the tick.
          if (on && this.railQuiet === k.key) return;
          if (on) { this.railHover = k.key; this.railLeave = null; this.railQuiet = null; cx.notify(); return; }
          if (this.railQuiet === k.key) this.railQuiet = null;
          if (this.railHover !== k.key || this.railCardOn) return;
          // The card stays 200 ms after the pointer leaves its tick, so it can cross to the
          // card (whose own hover then keeps it); another tick's hover cancels the wait.
          const leave = (this.railLeave = {});
          this.after(cx, RAIL.CARD_KEEP_MS, (cx) => {
            if (this.railLeave !== leave) return;
            this.railLeave = null;
            if (this.railHover === k.key && !this.railCardOn) { this.railHover = null; cx.notify(); }
          });
        })).anchor(left ? "left_center" : "right_center").when(hot, (el) => el.content(this.railCardView(t, k).id("th-rail-card-box")
          .on_hover((on, cx) => {
            // The pointer on the card keeps it open and holds the window.
            this.railCardOn = Boolean(on);
            if (on) { this.railHover = k.key; this.railLeave = null; }
            else if (this.railHover === k.key && !this.railOn) { this.railHover = null; cx.notify(); }
          })));
      }))
      .when(cut, (el) => el.child(endRow("th-rail-down", dotBottom, false)));
  }
  railCardView(t, k) {
    const c = this.railCard(k);
    // Its colours stand off the list, as a toast's do (ui.js floatStyle).
    const f = this.floatLook(t);
    const card = v_flex().id("th-rail-card").w(Math.min(RAIL.CARD_W, Math.max(120, this.width - 44))).px(10).py(7).gap(2)
      .rounded(8).border_1().border_color(f.edge).bg(f.fill).shadow_md();
    // Clear of the peak, which reaches past the lane by what it outgrows the room beside the
    // inset (6 px at the usual 32 px lane and 14 px inset). Padding on a box around the card,
    // since the Popup pins the card's outer corner and a margin on that side is not counted.
    const look = railLook(this.side());
    const gap = RAIL.CARD_GAP + Math.max(0, look.peak + look.right - look.lane);
    const box = div().flex_none();
    return (this.railLeft() ? box.pl(gap) : box.pr(gap)).child(card
      .child(h_flex().h(15).gap(4).items_center().text_size(11).line_height("15px").min_w(0)
        .when(Boolean(c.day), (el) => el.child(div().flex_none().text_color(f.muted).child(c.day)).child(div().flex_none().text_color(f.dim).child("·")))
        .child(div().min_w(0).truncate().text_color(f.dim).child(c.rest))
        .child(div().flex_1())
        // The pin: accent when pinned; a press pins or unpins the card's turn, as p does.
        // Not in one of the session's agents (agentsview.js).
        .when(!this.agentIn, (el) => el.child(div().id("th-rail-card-pin").flex_none().size(15).flex().items_center().justify_center().rounded(3).cursor_pointer()
          .text_color(c.pinned ? f.accent : f.dim).hover((s) => s.bg(f.hover).text_color(c.pinned ? f.accent : f.ink))
          .tooltip(`${c.pinned ? "Unpin" : "Pin"} #${this.no(k.turns[0].turn)} (p)`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.readerMoved(); this.togglePin(k.key, cx); cx.notify(); })
          .child(svg(ICON("pin")).size(11)))))
      // An agent message, sent or matched by a sender rule: its icon and label, as in the list.
      .when(Boolean(c.who), (el) => el.child(h_flex().h(15).gap(5).items_center().min_w(0).text_size(11).line_height("15px")
        .child(svg(ICON(c.icon)).size(11).flex_none().text_color(f.label))
        .child(this.labelView(senderParts(k.turns[0].turn.sender, 400), f.label, null))))
      .when(Boolean(c.body), (el) => el.child(div().text_size(12.5).line_height("18px").max_h(36).overflow_hidden().font_medium().text_color(f.ink).child(c.body)))
      .when(Boolean(c.reply), (el) => el.child(div().text_size(12).line_height("17px").max_h(51).overflow_hidden().text_color(f.muted).child(c.reply))));
  }
  // A click on a tick (or its card) brings the turn level with the tick, where the eyes are
  // (landPlan): its first line about the tick's height, never under the floating top.
  // The flash on a turn a jump landed on: a tint of accent over its items (FLASH.ALPHA), drawn
  // at full strength once the scroll is done, then faded out by Herdr itself (transition on
  // opacity, FLASH.FADE ms), then dropped. No rows change and no timer redraws the fade.
  // Herdr can stop the draw at any of the three asks, so the last step is asked first: a tint
  // that is on always has its timers. In a late frame a later step may run first, and then the
  // tint is not turned on.
  flashTurn(key, cx) {
    if (!key) return;
    const n = (this.flashN ?? 0) + 1;
    let later = false;
    this.after(cx, FLASH.AFTER + 40 + FLASH.FADE + 60, (cx) => { later = true; if (this.flashN === n) { this.flash = null; if (this.railGrow?.key === key && !this.railGrow.on) this.railGrow = null; cx.notify(); } });
    // Not before the first ask: stopped there, an earlier flash's timers still end it.
    this.flashN = n;
    this.after(cx, FLASH.AFTER + 40, (cx) => { later = true; if (this.flashN === n && this.flash) { this.flash = { ...this.flash, on: false }; this.railGrowEnd(key); cx.notify(); } });
    this.after(cx, FLASH.AFTER, (cx) => { if (this.flashN === n && !later) { this.flash = { key, on: true, n }; cx.notify(); } });
  }
  // The owner's experiment, 17 Nov: "If you clicked it, the line would briefly extend, then
  // flash, and they would all fade out together so you see which one you clicked on." A
  // clicked tick grows to look.grow (railGrow on); when the turn's flash starts to fade, the
  // tick shrinks back over the same FLASH.FADE (railGrowEnd), and both are dropped together.
  // If no flash comes (the jump found nothing), RAIL.GROW_KEEP_MS shrinks it anyway.
  railGrowStart(key, cx) {
    const g = (this.railGrow = { key, on: true });
    this.after(cx, RAIL.GROW_KEEP_MS, (cx) => {
      if (this.railGrow !== g) return;
      this.railGrow = { key, on: false };
      cx.notify();
      this.after(cx, FLASH.FADE + 60, (cx) => { if (this.railGrow?.key === key && !this.railGrow.on) { this.railGrow = null; cx.notify(); } });
    });
  }
  // A click on a tick: its card closes, the tick grows, and the turn comes up level with it.
  railClick(key, cx) {
    this.readerMoved();
    this.railCardClose(key);
    this.railGrowStart(key, cx);
    this.railJump(key, cx);
  }
  railGrowEnd(key) {
    if (this.railGrow?.on && this.railGrow.key === key) this.railGrow = { key, on: false };
  }
  // A click on a tick closes its card, so the card does not cover the turn the click brings
  // up, and keeps it closed while the pointer stays on that tick (railQuiet).
  railCardClose(key) {
    this.railHover = null;
    this.railCardOn = false;
    this.railLeave = null;
    this.railQuiet = key;
  }
  railJump(key, cx) {
    const y = this.railTickY(key);
    this.openWait = null;
    this.toList();
    this.sel = key;
    this.follow = false;
    this.toBottom = false;
    this.scrollTo = { key, how: "head", flash: true, ...(y == null ? {} : { at: Math.max(0, y - ROW.PAD_T - 10) }) };
    cx.notify();
  }
  // A drawn tick's middle, in px down the list's box: the rail's ticks are centred in it,
  // RAIL.PAD in from each end, with a 9 px row past each cut end.
  railTickY(key) {
    const { L, ticks, cut } = this.railTicks();
    let y = cut ? L.pitch : 0;
    let at = null;
    for (const k of ticks) {
      if (k.dayStart) y += RAIL.DAY;
      if (k.key === key) at = y + L.pitch / 2;
      y += L.pitch;
    }
    if (at == null) return null;
    const total = y + (cut ? L.pitch : 0);
    return RAIL.PAD + Math.max(0, (this.listH - 2 * RAIL.PAD - total) / 2) + at;
  }

  // The fill of a card drawn over the list (the settings card, the Turn card, the ? sheet):
  // the popover colour over the pane's background, as one opaque colour. Some themes give
  // popover with alpha, which would let the list show through. The pill, the rail's card and
  // a toast take their fill from floatLook and toastLook, opaque too.
  solidFill(t) {
    const k = `${t.background}|${t.popover}|${t.raised}`;
    const m = (this.fillMemo ??= new Map());
    let v = m.get(k);
    if (v == null) {
      v = over(t.popover ?? t.raised, over(t.background, "#000000"));
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }

  // The Jump to latest pill: it floats at the bottom centre of the list while the end of the
  // list is off screen, in the list's own view (not the outline or the Pinned view). A down
  // arrow leads its label, and a dot leads both while something new came in below the screen.
  // Not while the list is on its way to the end (pinningUntil, from the frame that asks for the
  // end until a layout shows it): a following list's frame a write comes in still has the old
  // offset, and the end lands after it.
  pillShown() {
    return this.bottomShown === false && !(Date.now() < (this.pinningUntil ?? 0)) && this.view !== "pinned" && !this.pinnedPane && !this.outlined();
  }
  // The colours of a surface that floats over the list (the pill, the rail's card; the ? sheet's edge),
  // kept per theme: they are searched for (ui.js floatStyle), and the pill is drawn every frame.
  floatLook(t) {
    const k = `${t.background}|${t.foreground}|${t.popover}|${t.raised}|${t.border}|${t.muted}|${t.dim}|${t.accent}|${t.ansi5}|${t.hover}`;
    const m = (this.floatMemo ??= new Map());
    let v = m.get(k);
    if (!v) {
      v = floatStyle(t);
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }
  pillView(t) {
    const dot = this.unseen === true;
    // Its colours stand off the list, as a toast's do.
    const look = this.floatLook(t);
    return h_flex().absolute().bottom(this.footSpace() + PILL_GAP).left(0).right(0).justify_center()
      .child(h_flex().id("th-latest-pill").flex_none().h(PILL_H).px(12).gap(6).items_center().rounded(PILL_H / 2)
        .bg(look.fill).border_1().border_color(look.edge).shadow_md().cursor_pointer()
        .text_size(12).text_color(look.ink).hover((s) => s.bg(look.hover))
        .tooltip(dot ? "New below · jump to latest (End)" : "Jump to latest (End)")
        // The click stops here, so nothing under the pill takes it (a row, a pin's button). The
        // press-down goes on, so Herdr still focuses the pane on it.
        .on_click((_e, cx) => { cx.stop_propagation(); this.action("latest", cx); cx.notify(); })
        .when(dot, (el) => el.child(div().id("th-latest-pill-dot").flex_none().size(6).rounded(3).bg(t.accent)))
        .child(svg(ICON("arrow-down")).size(12).flex_none().text_color(look.muted))
        .child(div().flex_none().child("Jump to latest")));
  }

  // A toast's colours for a tone, kept per theme: they are searched for, and a toast is drawn
  // every frame it shows.
  toastLook(t, tone) {
    const k = `${t.background}|${t.foreground}|${t.popover}|${t.raised}|${t.border}|${t.muted}|${t[TOAST_TONES[tone] ?? TOAST_TONES.info]}|${t.accent}|${tone}`;
    const m = (this.toastMemo ??= new Map());
    let v = m.get(k);
    if (!v) {
      v = toastStyle(t, tone);
      if (m.size > 16) m.clear();
      m.set(k, v);
    }
    return v;
  }

  toastView(t) {
    // Just above the footer, whose hints can wrap to two lines, and above the pill.
    const pill = this.pillShown() ? PILL_H + PILL_GAP : 0;
    const look = this.toastLook(t, this.toast.tone ?? toastTone(this.toast.icon));
    return h_flex().absolute().bottom(this.footSpace() + 6 + pill).left(0).right(0).justify_center()
      // It takes the click, so a click on it reaches nothing under it: a row, or a pin's unpin
      // button it covers (pinButtons). The press-down goes on, so Herdr still focuses the pane.
      // Its colours stand off the list (ui.js toastStyle): a fill a clear step from the
      // background and an edge and icon in the tone's colour.
      .child(h_flex().id("th-toast").min_h(32).max_w(Math.max(120, this.width - 24)).px(12).py(6).gap(7).items_center().rounded(8).bg(look.fill).border_1().border_color(look.edge).shadow_md()
        .on_click((_e, cx) => cx.stop_propagation())
        .text_size(12.5).text_color(look.ink)
        .child(svg(ICON(this.toast.icon ?? "check")).size(13).flex_none().text_color(look.mark))
        .child(div().min_w(0).max_h(44).overflow_hidden().child(this.toast.text)));
  }
}
