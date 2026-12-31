// agent-threads: the Inspector detail's tabs past Input and Output, as methods of the pane. The
// loop at the end of main.js copies each method of TabViewMethods onto the pane's class, so
// `this` is the pane, as in a method written there. Nothing here keeps state: the pane's own
// fields are dtab (the tab picked for a call), dtabs (the tab picked for a turn's heading and
// for a text the model wrote) and dsheet (the last sheet made, kept until what it was made
// from changes) and dmore (the row whose menu of tabs is open).
//
// What a tab says is made in core/ as data (core/usage.js: a sheet of blocks and rows) and only
// drawn here, so the session server can answer the same sheet.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { droppedOf } from "./budget.js";
import { ICON } from "./shared.js";
import { rowTabs, tabFit, TAB_MENU_W, TAB_NAMES, tabKind, tabNow, stepTab, callRead, TAB_FIRST, THINK_PAGE } from "./detail.js";
import { harnessOfFile } from "./harness.js";
import { keepsThinking, mayThink, readThinking, showsThinking, thinkingView, thinkChunks, PROMPT_HEAD } from "./core/thinking.js";
import { keepsSteps, subFile, newSteps, readSteps, stepList, stepsView } from "./core/steps.js";
import { LEDGER_KINDS } from "./ledger.js";
import { thinkPage } from "./thinkmd.js";
import { summaryLines } from "./sumtab.js";
import { sessionCounted, turnSheet, stepSheet, num } from "./core/usage.js";
import { turnTiming, callTiming } from "./core/timing.js";

// How long a Thinking tab stays shown before its turn is read, in ms: stepping through rows
// with the tab picked reads nothing for the rows passed.
const THINK_SETTLE_MS = 200;
// A running turn's thinking is read again when the turn has a new step, and no sooner than
// this after the read before, in ms: each read starts from the top of the session.
const THINK_AGAIN_MS = 5000;
// A read that has not answered in this long is lost (a machine that went away): the tab reads
// again, and the lost read stops at its next chunk.
const THINK_WAIT_MS = 60000;
// How often a running subagent's transcript is read on, in ms: a new step shows within two
// seconds of being written.
const STEPS_AGAIN_MS = 1500;
// After a read that failed, a running subagent's transcript is tried again this often.
const STEPS_ERR_MS = 10000;
// What of a turn a new step changes: its steps, the last group's calls, the texts since, its end.
const turnMark = (t) => `${t?.steps?.length ?? 0}.${t?.steps?.at(-1)?.count ?? 0}.${t?.after?.length ?? 0}.${t?.done ? 1 : 0}`;
// A step row's cell in its turn (core/ledger.js: the last part of its key).
const cellOf = (r) => Number(String(r?.key).split(":").pop());

export class TabViewMethods {
  // The tabs the detail of row r has, in order, and the one shown: { kind, tabs, tab }. kind is
  // "turn" (a heading), "model" (a text the model wrote) or "call"; null for a row with no tabs
  // (tabs is then empty). read: whether the row's call is one the detail reads (detailWant).
  rowTabs(r, read = Boolean(r?.call && this.dwant?.key)) {
    const kind = tabKind(r, read);
    if (!kind) return { kind: null, tabs: [], tab: null };
    const s = this.sessions[r.si];
    // Thinking: for an agent whose thinking a reader keeps or the tab says why not, on a text and on a call that no
    // text comes straight before (core/thinking.js mayThink).
    const thinking = kind !== "turn" && Boolean(s?.file) && showsThinking(harnessOfFile(s.file)) && mayThink(r.turn, cellOf(r));
    // Steps: on a call that started a subagent, for an agent that writes the subagent's own
    // transcript where the session names it (core/steps.js keepsSteps).
    const steps = kind === "call" && Boolean(r.sub) && Boolean(s?.file) && keepsSteps(harnessOfFile(s.file));
    // Schema: on a call, once the session is known to keep its tools' definitions (schemaview.js).
    const tabs = rowTabs(kind, { usage: sessionCounted(s), thinking, steps, schema: kind === "call" && this.schemaKept(s) });
    const picked = kind === "call" ? this.dtab : this.dtabs?.[kind];
    return { kind, tabs, tab: tabNow(tabs, picked, TAB_FIRST[kind]) };
  }
  // Whether the detail shows a row with more than one tab, for the key sheet's [ and ] line.
  detailHasTabs() {
    if (!this.traj || !this.detailOpen()) return false;
    const shown = this.ledgerRows();
    const r = shown[this.ledgerSel(shown)];
    return Boolean(r) && this.rowTabs(r).tabs.length > 1;
  }
  // A press on a tab, or [ and ]: the tab stays for the next row of the same kind.
  pickTab(kind, tab) {
    this.dmore = null;
    if (kind === "call") this.dtab = tab;
    else this.dtabs = { ...(this.dtabs ?? {}), [kind]: tab };
  }
  // [ and ] on the selected row r: false when its detail has one tab or none.
  stepRowTab(r, d) {
    const { kind, tabs, tab } = this.rowTabs(r);
    if (tabs.length < 2) return false;
    this.pickTab(kind, stepTab(tab, d, tabs));
    return true;
  }
  // The sheet a figures tab shows for row r (core/usage.js, core/timing.js), made once and kept
  // until the session, its turns, the turn's counts or the row itself change (a turn's rows are
  // made again when the turn moves on). null for a tab that is no sheet.
  tabSheet(r, tab) {
    if (tab !== "usage" && tab !== "timing") return null;
    const s = this.sessions[r.si];
    const turn = r.turn;
    // A row of a turn the pane does not hold (ledgerfeed.js, r.old) has no turn: its times are
    // on the row, so Timing is made from it, and its counts come with the turn once it is back.
    if (!s || (!turn && !(tab === "timing" && r.old))) return null;
    const dropped = droppedOf(s);
    // The call as the pane read it: its outcome and its time, where the reader knows neither.
    const read = tab === "timing" && r.call && s.file ? callRead(this.calls?.get(this.callKey(s, r.call))) : null;
    const k = `${r.key}|${tab}|${read ? `${read.failed}.${read.good}.${read.ms}.${read.pending ?? ""}` : ""}|${s.file ?? ""}|${s.turns.length}.${dropped}.${s.version ?? 0}|${Object.keys(turn?.usage ?? {}).length}|${turn?.model ?? ""}|${turn?.effort ?? ""}|${r.by ?? ""}`;
    if (this.dsheet?.k === k && this.dsheet.r === r) return this.dsheet.sheet;
    let sheet;
    if (tab === "timing") {
      // A held turn is numbered after the turns let go; a row the server sent has the
      // session's own number.
      const h = this.headOf(r);
      const hn = h ? { ...h, n: h.old ? h.n : h.n + dropped } : null;
      sheet = r.kind === "trh" ? turnTiming(hn) : callTiming(hn, r, read, harnessOfFile(s.file ?? "") === "pi");
    } else sheet = r.kind === "trh" ? turnSheet(s, turn, { dropped }) : stepSheet(s, turn, r.by ?? null, { dropped });
    this.dsheet = { k, r, sheet };
    return sheet;
  }
  // The heading of row r's turn: r itself, or the heading that holds r among its steps.
  headOf(r) {
    if (r.kind === "trh") return r;
    const heads = this.ledger().totals.heads;
    if (r.old) return heads.find((h) => h.old && h.si === r.si && h.no === r.no) ?? null;
    return heads.find((h) => !h.old && h.turn === r.turn && h.si === r.si) ?? null;
  }
  // A press on a sheet's line that names a list row (a turn's longest calls): that row is
  // selected and scrolled into view, as a key's move does. A row the filters leave out is not
  // listed, so the pane says so and nothing moves.
  pickRow(key, cx) {
    if (!this.ledgerRows().some((r) => r.key === key)) {
      this.say("That row is not in the list: a filter leaves it out", "info", cx, 4000);
      return false;
    }
    this.tsel = key;
    this.tscrollTo = key;
    this.trajMoved();
    return true;
  }
  // The debug report's traj.tabs: the selected row's kind, its tabs, the one shown, and the
  // sheet a figures tab shows.
  tabReport(r) {
    const { kind, tabs, tab } = this.rowTabs(r);
    return { kind, list: tabs, tab, sheet: tab ? this.tabSheet(r, tab) : null, thinking: tab === "thinking" ? this.thinkReport() : null, steps: tab === "steps" ? this.stepsReport() : null, schema: tab === "schema" ? this.schemaReport() : null };
  }
  // The tab buttons of a detail, in a row's chain: each takes a press, and the one shown is
  // raised. labels: each tab's words (detail.js tabLabels).
  tabButtons(t, kind, tabs, tab, labels, look = { size: 12, px: 8 }) {
    return tabs.map((key) => {
      const on = tab === key;
      return h_flex().id(`th-traj-tab-${key}`).flex_none().h(24).px(look.px).items_center().rounded(5).cursor_pointer()
        .text_size(look.size).text_color(on ? t.foreground : t.dim).when(on, (el) => el.bg(t.raised))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.pickTab(kind, key); cx.notify(); })
        .child(labels[key]);
    });
  }
  // The tabs line of a call's detail bodyW px wide and h px tall: { row, menu, full }. Names that do not fit are in a
  // menu at its end (detail.js tabFit); the tab shown is always on the line. more: the px the
  // detail's own buttons take there. menu: what the detail draws over its body while the menu is
  // open (this.dmore, the key of the row it was opened on), else null. full: the names take
  // all the room the line has, so the detail's buttons need no space before them.
  tabsLine(t, r, kind, tabs, tab, labels, bodyW, h, more = 0) {
    // The line count goes from Output's name before any name goes from the line.
    const on = tabs.indexOf(tab);
    let names = labels;
    let fit = tabFit(tabs.map((k) => names[k]), bodyW, on, more);
    if (fit.rest.length) { names = { ...labels, result: TAB_NAMES.result }; fit = tabFit(tabs.map((k) => names[k]), bodyW, on, more); }
    const open = fit.rest.length > 0 && this.dmore === r.key;
    const buttons = () => this.tabButtons(t, kind, fit.shown.map((i) => tabs[i]), tab, names, fit);
    // A menu that is not drawn (the names fit now, or another row shows) is closed, so Esc closes
    // what is on screen.
    if (!open) this.dmore = null;
    const row = h_flex().id("th-traj-tabs").flex_none().h(32).px(10).gap(fit.gap).items_center().border_b(1).border_color(t.border)
      // In a font wider than reckoned the last name is cut, not the menu's button.
      .when(!fit.rest.length, (el) => el.children(buttons()))
      .when(fit.rest.length > 0, (el) => el.child(h_flex().flex_1().min_w(0).overflow_hidden().gap(fit.gap).children(buttons())).child(h_flex().id("th-traj-tab-more").flex_none().w(TAB_MENU_W - 3).h(24).justify_center().items_center().rounded(5).cursor_pointer()
        .when(open, (b) => b.bg(t.raised)).hover((s) => s.bg(t.hover)).tooltip(`More tabs: ${fit.rest.map((i) => names[tabs[i]]).join(", ")}`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.dmore = open ? null : r.key; cx.notify(); })
        .child(svg(ICON("chevron-down")).size(12).text_color(open ? t.foreground : t.dim))));
    // Under the line, or as high as it must be to fit in a short detail.
    const top = Math.max(2, Math.min(64, h - 12 - 28 * fit.rest.length));
    const menu = open && div().id("th-traj-tab-catch").absolute().top(0).left(0).right(0).bottom(0)
      .on_click((_e, cx) => { cx.stop_propagation(); this.dmore = null; cx.notify(); })
      .child(v_flex().id("th-traj-tab-menu").absolute().top(top).right(8).p(4).gap(2).rounded(6).bg(t.raised).border_1().border_color(t.border)
        .children(fit.rest.map((i) => h_flex().id(`th-traj-tab-${tabs[i]}`).h(26).px(10).items_center().rounded(4).cursor_pointer()
          .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); this.pickTab(kind, tabs[i]); cx.notify(); })
          .child(names[tabs[i]]))));
    return { row, menu: menu || null, full: fit.rest.length > 0 };
  }
  // A sheet's lines for a body `inner` px wide: each block's title, its rows (the label, then
  // the value; a number is set at the right of its column, in the pane's monospace font, so a
  // column of them lines up) and its note. A sheet with nothing to show is its one dim line.
  // pick(key): a press on a row that names a list row.
  sheetLines(t, sheet, inner, pick = (key, cx) => this.pickRow(key, cx)) {
    const dim = (id, text) => div().id(id).w(inner).text_size(11.5).text_color(t.dim).child(text);
    if (!sheet || sheet.none) return [dim("th-traj-sheet-none", sheet?.none ?? "Nothing recorded")];
    const mono = this.mono();
    const out = [];
    sheet.blocks.forEach((b, bi) => {
      if (b.title) out.push(div().id(`th-traj-sheet-title-${bi}`).w(inner).when(bi > 0, (el) => el.pt(10)).text_size(11.5).font_semibold().text_color(t.muted).child(b.title));
      b.rows.forEach((row, ri) => {
        const id = `th-traj-sheet-row-${bi}-${ri}`;
        const line = (row.key && pick
          ? h_flex().id(id).on_click((_e, cx) => { cx.stop_propagation(); pick(row.key, cx); cx.notify(); }).cursor_pointer().rounded(4).hover((s) => s.bg(t.hover)).tooltip("Go to this call")
          : h_flex().id(id)).w(inner).gap(12).items_start()
          .child(div().flex_none().w(96).truncate().text_size(12).text_color(t.dim).child(row.label));
        out.push(row.num
          ? line.child(h_flex().flex_none().w(Math.max(60, Math.min(96, inner - 108))).justify_end().font_family(mono).text_size(12).text_color(t.foreground).child(row.value))
          : line.child(div().flex_1().min_w(0).text_size(12).text_color(row.bad ? t.blocked : t.foreground).child(row.value)));
      });
      if (b.note) out.push(dim(`th-traj-sheet-note-${bi}`, b.note));
    });
    return out;
  }
  // The body of a detail's figures tab: the sheet's lines in a scroll area of the row's and the
  // tab's own, so each starts at the top and a redraw keeps its place.
  sheetBody(t, r, tab, inner, inks = null) {
    return v_flex().id("th-traj-detail-body").flex_1().min_h(0)
      .child(v_flex().id(`th-traj-detail-scroll:${r.key}:${tab}`).flex_1().min_h(0).overflow_y_scrollbar().px(12).py(8).gap(tab === "steps" ? 2 : 6)
        .children(tab === "summary" ? summaryLines(this, t, r, inner) : tab === "thinking" ? this.thinkLines(t, r, inner) : tab === "steps" ? this.stepLines(t, r, inner, inks) : tab === "schema" ? this.schemaLines(t, r, inner) : this.sheetLines(t, this.tabSheet(r, tab), inner)));
  }

  // ---- Steps: what a subagent did, read from its own transcript when its tab is picked ----
  // The subagent whose steps the detail shows, stored by the frame that draws it (trajFrame) as
  // one plain assignment, or null when no Steps tab shows. The 120 ms timer acts on it
  // (stepsTick), as it does for a call's detail and for Thinking. file is null where the session
  // does not name the subagent (no launch record read for the call).
  stepsWant(r) {
    if (!r || this.rowTabs(r).tab !== "steps") return null;
    const s = this.sessions[r.si];
    if (!s?.file) return null;
    const a = s.agents?.get(r.call) ?? null;
    let id = null;
    // The subagent's record under its id is the call's own record; in a session that came from
    // a session server the two are copies, told by the call's id on the record.
    if (a?.of) id = a.of;
    else if (a) for (const [k, v] of s.agentIds ?? []) if (v === a || (v?.id != null && v.id === r.call)) { id = k; break; }
    const file = subFile(s.file, harnessOfFile(s.file), id);
    const key = `${s.on ?? ""}|${file ?? `${s.file}#${r.call}`}`;
    // Running by the row's own words, which follow the running rule (core/ledger.js): a
    // subagent the session last saw running, in a session nothing is at work in, is not read
    // again and again.
    const live = Boolean(r.open) || r.sub?.state === "running" || r.sub?.state === "async_launched";
    const w = this.swant;
    if (w?.key === key) { w.live = live; w.srv = Boolean(s.srv); return w; }
    return { key, file, sfile: s.file, agent: id, on: s.on ?? null, srv: Boolean(s.srv), si: r.si, live, at: Date.now() };
  }
  stepsEntry() {
    const w = this.swant;
    return w && this.dsteps?.key === w.key ? this.dsteps : null;
  }
  // Whether the wanted subagent's transcript is to be read now: not read yet; not read since
  // its tab was shown again (so coming back reads what was added, or tries a failed read
  // again); running, and STEPS_AGAIN_MS since the last read (STEPS_ERR_MS after one that
  // failed); or ended since the last read, once more. A read that never answered is taken as
  // lost after THINK_WAIT_MS.
  stepsDue() {
    const w = this.traj ? this.swant : null;
    if (!w?.file) return false;
    const e = this.stepsEntry();
    if (!e) return true;
    if (e.busy) return Date.now() - e.busyAt > THINK_WAIT_MS;
    if ((e.from ?? e.at) < w.at) return true;
    if (w.live) return Date.now() - e.at >= (e.st === "err" ? STEPS_ERR_MS : STEPS_AGAIN_MS);
    return Boolean(e.live) && e.st !== "err";
  }
  // For the 120 ms timer's own test (fastBusy).
  stepsBusy() {
    const w = this.traj ? this.swant : null;
    if (!w?.file) return false;
    const e = this.stepsEntry();
    return !e || Boolean(e.busy) || w.live || (e.from ?? e.at) < w.at || (Boolean(e.live) && e.st !== "err");
  }
  // From the 120 ms timer: reads the wanted subagent's transcript on from where the last read
  // ended, and makes its list again. One subagent's read is kept, the last one shown.
  stepsTick(cx) {
    const w = this.swant;
    if (this.dsteps && (!this.traj || (w && w.key !== this.dsteps.key))) { this.dsteps = null; this.stepsTok = (this.stepsTok ?? 0) + 1; }
    if (!this.stepsDue() || Date.now() - w.at < THINK_SETTLE_MS) return;
    const tok = (this.stepsTok = (this.stepsTok ?? 0) + 1);
    const was = this.stepsEntry();
    // A read that never answered: if a server was asked, it is asked no more for this call.
    if (was?.busy) this.askLost(w);
    const live = w.live;
    // When the read starts: one that began before the tab was come back to has not seen what
    // was written since, however late it ends (stepsDue).
    const from = Date.now();
    // A read lost on the way starts the transcript again: what it had applied is not known.
    // A state the server sent is not a read of this pane's: the script starts its own.
    const mine = was?.st === "ok" && !was.busy && was.reader?.offset != null ? was.reader : newSteps(w.file);
    this.dsteps = was?.st === "ok" ? { ...was, busy: tok, busyAt: Date.now() } : { key: w.key, st: "wait", busy: tok, busyAt: Date.now() };
    cx.spawn(async (cx) => {
      let ok = false;
      let failed = false;
      let reader = mine;
      try {
        // Through the session's server where it has the op (it keeps the read between
        // requests); else, or when it does not answer, with the script, from this pane's own read.
        const got = await this.stepsAsk(w);
        if (got) { reader = got; ok = true; }
        else if (!this.forgotten && this.stepsTok === tok) ok = await readSteps(reader, (offset, chunk) => this.stepsRun(w.file, w.on, offset, chunk), () => !this.forgotten && this.stepsTok === tok, () => this.stepsStart(w.file, w.on, w.sfile));
      } catch { failed = true; }
      if (this.forgotten || this.stepsTok !== tok || (!ok && !failed)) return;
      this.dsteps = failed ? { key: w.key, st: "err", live, from, at: Date.now() }
        : { key: w.key, st: "ok", reader, missing: reader.missing, list: reader.missing ? null : stepList(reader, { going: live }), live, from, at: Date.now() };
      cx.notify();
    });
  }
  // The Steps tab's lines for row r: one dim line of what the subagent did in all, then its
  // steps, oldest first, one line each: the kind's mark in its colour, the tool's name (or
  // Text, Reply), the first words and how long it took. A failed call has the failed colour, as
  // in the Inspector's own list. inks: the Inspector's colours (ledger.js trajInks).
  stepLines(t, r, inner, inks) {
    const w = this.swant;
    const v = stepsView(this.stepsEntry(), r, { file: Boolean(w?.file), live: Boolean(w?.live) });
    const mono = this.mono();
    const out = [];
    const dim = (id, text) => div().id(id).w(inner).text_size(11.5).text_color(t.dim).child(text);
    if (v.head) out.push(dim("th-traj-steps-head", v.head).pb(4));
    if (v.note) out.push(dim("th-traj-steps-note", v.note).pb(v.steps.length ? 4 : 0));
    v.steps.forEach((st, i) => {
      const k = LEDGER_KINDS[st.lk];
      const ink = st.failed ? t.blocked : inks?.[k?.ink] ?? t.dim;
      out.push(h_flex().id(`th-traj-step-${i}`).w(inner).h(20).gap(6).items_center()
        .child(div().flex_none().w(6).h(6).rounded(3).bg(ink))
        .child(div().flex_none().max_w(96).truncate().text_size(12).text_color(st.failed ? t.blocked : t.muted).when(st.kind === "call", (el) => el.font_family(mono)).child(st.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(st.failed ? t.blocked : t.foreground).child(st.text))
        .when(Boolean(st.took), (el) => el.child(div().flex_none().font_family(mono).text_size(11.5).text_color(st.failed ? t.blocked : t.dim).child(st.failed ? `failed · ${st.took}` : st.took)))
        .when(st.failed && !st.took, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.blocked).child("failed"))));
    });
    return out;
  }
  stepsReport() {
    const e = this.stepsEntry();
    return this.swant ? { key: this.swant.key, file: this.swant.file, live: this.swant.live, st: e?.st ?? null, busy: Boolean(e?.busy), missing: Boolean(e?.missing), total: e?.list?.total ?? null, shown: e?.list?.steps.length ?? null, reads: this.stepsReads ?? 0 } : null;
  }

  // ---- Thinking: what the model thought before a step, read when its tab is picked ----
  // The turn whose thinking the detail shows, stored by the frame that draws it (trajFrame) as
  // one plain assignment, or null when no Thinking tab shows or its agent's thinking is not read. The 120 ms timer acts on it
  // (thinkTick): nothing is read at a selection or in a draw, and nothing at all for a row whose
  // Thinking tab is not the one shown.
  thinkWant(r) {
    if (!r || this.rowTabs(r).tab !== "thinking") return null;
    const s = this.sessions[r.si];
    const turn = r.turn;
    if (!s?.file || !turn || !keepsThinking(harnessOfFile(s.file))) return null;
    const n = turn.n != null ? turn.n + droppedOf(s) : null;
    const key = `${s.on ?? ""}|${s.file}|${turn.ts ?? ""}|${n ?? ""}`;
    const prompt = typeof turn.prompt === "string" ? turn.prompt : null;
    const w = this.twant;
    // A transcript written again can hold another prompt at the same time and number: that turn
    // is asked for anew (thinkTick lets go of the answer the old one had, by its prompt).
    if (w?.key === key && w.prompt === prompt) { w.turn = turn; w.srv = Boolean(s.srv); return w; }
    return { key, file: s.file, on: s.on ?? null, srv: Boolean(s.srv), si: r.si, turn, ts: turn.ts ?? null, prompt, n, at: Date.now() };
  }
  // The read's answer for the wanted turn, or null: { key, st, found, cells, mark, at, busy }.
  thinkEntry() {
    const w = this.twant;
    return w && this.dthink?.key === w.key && this.dthink.prompt === w.prompt ? this.dthink : null;
  }
  // Whether the wanted turn's thinking is to be read now: none read yet, or the turn has a new
  // step since the read (so a turn that ended is read once more and then no more), and for a
  // read after the first, THINK_AGAIN_MS since the one before. A read that failed waits for the
  // turn to move too. One that never answered is taken as lost after THINK_WAIT_MS.
  thinkDue() {
    const w = this.traj ? this.twant : null;
    if (!w) return false;
    const s = this.sessions[w.si];
    if (s?.file !== w.file || (s?.on ?? null) !== (w.on ?? null)) return false;
    const e = this.thinkEntry();
    if (!e) return true;
    if (e.busy) return Date.now() - e.busyAt > THINK_WAIT_MS;
    return e.mark !== turnMark(w.turn) && Date.now() - e.at >= THINK_AGAIN_MS;
  }
  // For the 120 ms timer's own test (fastBusy): a read still running, or one to start (now, or
  // once THINK_AGAIN_MS has gone by), or a long text not all made into Markdown yet.
  thinkBusy() {
    const w = this.traj ? this.twant : null;
    const e = w ? this.thinkEntry() : null;
    if (this.traj && this.dthinkN?.job && !this.dthinkN.asked && !this.resting) return true;
    return Boolean(w) && (!e || Boolean(e.busy) || e.mark !== turnMark(w.turn));
  }
  // From the 120 ms timer: reads the wanted turn's thinking once its tab has stayed put for
  // THINK_SETTLE_MS. One turn's thinking is kept, the last one read.
  thinkTick(cx) {
    const w = this.twant;
    // Pieces of the shown text not made yet, in this tab or the Message one: another draw makes
    // more. Asked for once, so a hidden window, which draws nothing, keeps no timer going.
    if (this.traj && this.dthinkN?.job && !this.dthinkN.asked) { this.dthinkN.asked = true; cx.notify(); }
    if (!this.traj) this.dthinkN = null;
    // Out of the Inspector, or on to another turn: what was read is let go (a read still
    // running ends at its next chunk, its answer for no one).
    if (this.dthink && (!this.traj || (w && (w.key !== this.dthink.key || w.prompt !== this.dthink.prompt)))) { this.dthink = null; this.thinkTok = (this.thinkTok ?? 0) + 1; }
    if (!this.thinkDue() || Date.now() - w.at < THINK_SETTLE_MS) return;
    const mark = turnMark(w.turn);
    const tok = (this.thinkTok = (this.thinkTok ?? 0) + 1);
    const was = this.thinkEntry();
    // A read that never answered: if a server was asked, it is asked no more for this turn.
    if (was?.busy) this.askLost(w);
    const of = this.sessions[w.si];
    // What a read before this one brought stays on screen while the turn is read again.
    this.dthink = was?.st === "ok" ? { ...was, busy: tok, busyAt: Date.now() } : { key: w.key, prompt: w.prompt, of, st: "wait", busy: tok, busyAt: Date.now() };
    // Another turn the pane holds has this one's time and prompt: a read from the first line
    // with that time would find the first of them, so the turn is read from the top, by its number.
    const twin = w.ts != null && (of?.turns ?? []).some((x) => x !== w.turn && x.ts === w.ts && x.prompt === w.turn?.prompt);
    // The server is told only the start of the prompt (PROMPT_HEAD), so to it a turn that differs
    // from this one further on is a twin too.
    const head = (p) => (p == null ? p : p.slice(0, PROMPT_HEAD));
    const like = twin || (w.ts != null && (of?.turns ?? []).some((x) => x !== w.turn && x.ts === w.ts && head(x.prompt) === head(w.turn?.prompt)));
    cx.spawn(async (cx) => {
      let got = null;
      let failed = false;
      try {
        // Through the session's server where the session is read through one that has the op;
        // else, or when it does not answer, with the script on the session's machine.
        // (Not for a turn with a twin: the server would find the first of the two by its time.)
        got = like ? null : await this.thinkAsk(w);
        if (!got && !this.forgotten && this.thinkTok === tok) got = await readThinking({ ...thinkChunks(harnessOfFile(w.file)), read: (offset, chunk) => this.thinkRun(w.file, w.on, offset, chunk), seek: twin ? null : (iso) => this.thinkSeek(w.file, w.on, iso), ts: w.ts, prompt: w.prompt, n: w.n, alive: () => !this.forgotten && this.thinkTok === tok });
      } catch { failed = true; }
      // Closed meanwhile, or another read took its place.
      if (this.forgotten || this.thinkTok !== tok || (!got && !failed)) return;
      this.dthink = got ? { key: w.key, prompt: w.prompt, of, st: "ok", found: got.found, cells: got.cells, mark, at: Date.now() } : { key: w.key, prompt: w.prompt, of, st: "err", mark, at: Date.now() };
      cx.notify();
    });
  }
  // What was read is let go and a read still out answers no one, so the next tick reads again:
  // Retry's press, and a session that starts over (main.js restartView).
  thinkAgain() {
    this.dthink = null;
    this.thinkTok = (this.thinkTok ?? 0) + 1;
    if (this.twant) this.twant.at = 0;
  }
  // The Markdown page of the detail's text now shown (thinkmd.js thinkPage), one at a time: another
  // row's, or another tab's, starts its own.
  textPage(key) { return this.dthinkN?.key === key ? this.dthinkN : (this.dthinkN = { key }); }
  // text's first page.n characters or so as the Chat's Markdown views (mdView), one for each piece,
  // with the link rules on them, and how many characters that is. What this draw does not get to,
  // the next one does (thinkTick asks for it).
  textViews(t, page, text, id, key) {
    const { list, shown } = thinkPage(page, text, this.linksFor(), (md) => { const m = this.linkOne(md).md; this.mdParts(m); return m; });
    const el = !list.length ? null : this.readFont(v_flex().id(`${id}-text`).gap(this.paraGap()).text_size(12).text_color(t.foreground))
      .children(list.map((md, i) => this.mdView(`${id}-md:${key}:${i}`, md, this.replySelectable())));
    return { el, shown };
  }
  // The Message tab's text for a row of the model's own words (a text between calls, or the
  // reply): m, msgOf's. null for any other row, whose words are drawn as they are.
  modelText(t, r, m) {
    if (!m || (r.lk !== "reply" && r.lk !== "text")) return null;
    const page = this.textPage(`msg:${r.key}`);
    page.n = m.n;
    return this.textViews(t, page, m.text, "th-traj-detail", r.key);
  }
  // The Thinking tab's lines for row r: the step's thinking, drawn as the Chat draws a reply
  // (thinkmd.js; a drag selects and copies it as drawn), the first THINK_PAGE characters or so
  // with Show more under them, then one dim line for blocks beside it with
  // no text, a read still running or one that failed. With nothing to show, the empty state.
  thinkLines(t, r, inner) {
    const v = thinkingView(this.thinkEntry(), cellOf(r), harnessOfFile(this.sessions[r.si]?.file ?? ""), this.sessions[r.si]?.on ?? null);
    // How far Show more has gone is kept while the row's other tabs are looked at.
    const file = this.sessions[r.si]?.file;
    const at = this.dthinkAt?.key === r.key && this.dthinkAt.file === file ? this.dthinkAt : (this.dthinkAt = { key: r.key, file, n: THINK_PAGE });
    const page = this.textPage(r.key);
    page.n = at.n;
    const { el, shown } = this.textViews(t, page, v.text, "th-traj-think", r.key);
    const out = [];
    if (el) out.push(el.w(inner));
    if (shown < v.text.length) out.push(h_flex().id("th-traj-think-more").w(inner).gap(8).items_center()
      .child(div().text_size(11.5).text_color(t.dim).child(`Showing the first ${num(shown)} of ${num(v.text.length)} characters`))
      .child(h_flex().id("th-traj-think-all").on_click((_e, cx) => { cx.stop_propagation(); at.n *= 4; cx.notify(); })
        .flex_none().h(24).px(8).items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).child("Show more")));
    if (v.empty) out.push(this.thinkEmpty(t, v.empty, inner));
    if (v.note) out.push(div().id("th-traj-think-note").w(inner).text_size(11.5).text_color(t.dim).child(v.note));
    // A read that failed is not tried again until the turn moves: Retry reads it now.
    if (v.st === "err") out.push(h_flex().id("th-traj-think-retry").on_click((_e, cx) => { cx.stop_propagation(); this.thinkAgain(); if (cx?.timer) this.fastWake(cx); cx.notify(); })
      .flex_none().self_start().h(24).px(8).items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).child("Retry"));
    return out;
  }
  // The tab with nothing to show (core/thinking.js emptyThinking): what is missing, why, the
  // setting that brings it in later turns with a button that copies it, and what stays empty.
  thinkEmpty(t, e, inner) {
    const words = (id, size, ink, text) => div().id(id).w(inner).text_size(size).text_color(ink).child(text);
    const copied = this.copied?.id === "think-setting";
    return v_flex().id("th-traj-think-empty").w(inner).gap(8).pt(4)
      .child(words("th-traj-think-empty-title", 13, t.foreground, e.title).font_semibold())
      .child(words("th-traj-think-empty-why", 12, t.muted, e.why))
      .when(Boolean(e.fix), (el) => el
        .child(words("th-traj-think-empty-lead", 12, t.muted, e.fix.lead).pt(4))
        .child(h_flex().id("th-traj-think-empty-fix").w(inner).gap(6).pl(10).pr(4).py(4).items_center().rounded(6).border_1().border_color(t.border)
          .child(div().flex_1().min_w(0).font_family(this.mono()).text_size(11.5).text_color(t.foreground).child(e.fix.code))
          .child(h_flex().id("th-traj-think-empty-copy").on_click((_e, cx) => { cx.stop_propagation(); this.copy(e.fix.code, "think-setting", null, cx, true); cx.notify(); })
            .flex_none().size(24).items_center().justify_center().rounded(5).cursor_pointer().hover((x) => x.bg(t.hover)).tooltip(copied ? "Copied" : "Copy the setting")
            .child(svg(ICON(copied ? "check" : "copy")).size(13).text_color(copied ? t.foreground : t.muted)))))
      .child(words("th-traj-think-empty-foot", 11.5, t.muted, e.foot));
  }
  // The debug report's part.
  thinkReport() {
    const e = this.thinkEntry();
    return this.twant ? { key: this.twant.key, st: e?.st ?? null, busy: Boolean(e?.busy), cells: e?.cells ? [...e.cells.keys()] : null, reads: this.thinkReads ?? 0 } : null;
  }
}
