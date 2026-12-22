// agent-threads: the Inspector detail's tabs past Input and Output, as methods of the pane. The
// loop at the end of main.js copies each method of TabViewMethods onto the pane's class, so
// `this` is the pane, as in a method written there. Nothing here keeps state: the pane's own
// fields are dtab (the tab picked for a call), dtabs (the tab picked for a turn's heading and
// for a text the model wrote) and dsheet (the last sheet made, kept until what it was made
// from changes).
//
// What a tab says is made in core/ as data (core/usage.js: a sheet of blocks and rows) and only
// drawn here, so the session server can answer the same sheet.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { droppedOf } from "./budget.js";
import { rowTabs, tabKind, tabNow, stepTab, sheetTab, TAB_FIRST } from "./detail.js";
import { sessionCounted, turnSheet, stepSheet } from "./core/usage.js";
import { turnTiming, callTiming } from "./core/timing.js";

export class TabViewMethods {
  // The tabs the detail of row r has, in order, and the one shown: { kind, tabs, tab }. kind is
  // "turn" (a heading), "model" (a text the model wrote) or "call"; null for a row with no tabs
  // (tabs is then empty). read: whether the row's call is one the detail reads (detailWant).
  rowTabs(r, read = Boolean(r?.call && this.dwant?.key)) {
    const kind = tabKind(r, read);
    if (!kind) return { kind: null, tabs: [], tab: null };
    const tabs = rowTabs(kind, { usage: sessionCounted(this.sessions[r.si]) });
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
    if (!sheetTab(tab)) return null;
    const s = this.sessions[r.si];
    const turn = r.turn;
    // A row of a turn the pane does not hold (ledgerfeed.js, r.old) has no turn: its times are
    // on the row, so Timing is made from it, and its counts come with the turn once it is back.
    if (!s || (!turn && !(tab === "timing" && r.old))) return null;
    const dropped = droppedOf(s);
    const k = `${r.key}|${tab}|${s.file ?? ""}|${s.turns.length}.${dropped}.${s.version ?? 0}|${Object.keys(turn?.usage ?? {}).length}|${turn?.model ?? ""}|${turn?.effort ?? ""}|${r.by ?? ""}`;
    if (this.dsheet?.k === k && this.dsheet.r === r) return this.dsheet.sheet;
    let sheet;
    if (tab === "timing") {
      // A held turn is numbered after the turns let go; a row the server sent has the
      // session's own number.
      const h = this.headOf(r);
      const hn = h ? { ...h, n: h.old ? h.n : h.n + dropped } : null;
      sheet = r.kind === "trh" ? turnTiming(hn) : callTiming(hn, r);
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
      this.say("That call is not in the list: a filter leaves it out", "info", cx, 4000);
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
    return { kind, list: tabs, tab, sheet: tab ? this.tabSheet(r, tab) : null };
  }
  // The tab buttons of a detail, in a row's chain: each takes a press, and the one shown is
  // raised. labels: each tab's words (detail.js tabLabels).
  tabButtons(t, kind, tabs, tab, labels) {
    return tabs.map((key) => {
      const on = tab === key;
      return h_flex().id(`th-traj-tab-${key}`).flex_none().h(24).px(8).items_center().rounded(5).cursor_pointer()
        .text_size(12).text_color(on ? t.foreground : t.dim).when(on, (el) => el.bg(t.raised))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.pickTab(kind, key); cx.notify(); })
        .child(labels[key]);
    });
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
  sheetBody(t, r, tab, inner) {
    return v_flex().id("th-traj-detail-body").flex_1().min_h(0)
      .child(v_flex().id(`th-traj-detail-scroll:${r.key}:${tab}`).flex_1().min_h(0).overflow_y_scrollbar().px(12).py(8).gap(6)
        .children(this.sheetLines(t, this.tabSheet(r, tab), inner)));
  }
}
