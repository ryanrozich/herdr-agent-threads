// agent-threads: the Summary tab of a call in the Inspector's detail, drawn: one page with a line to
// the message the call belongs to, what came of it, and the start of its other tabs (summary.js),
// each under a heading that opens its own tab. It reads nothing: it shows what the pane has of the
// call, and says so where that is still being read. tabview.js sheetBody puts it in its scroll area.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { harnessOfFile, NO_WHOLE } from "./harness.js";
import { ICON } from "./shared.js";
import { TAB_NAMES } from "./detail.js";
import { summaryOf } from "./summary.js";
import { num } from "./core/usage.js";

// The px of a monospace character at 12 px, and of the padding in a text's box.
const CH = 7.2;
const PAD = 16;

// The tab's elements for call r in a body inner px wide. pane: main.js Threads.
export function summaryLines(pane, t, r, inner) {
  const c = pane.calls.get(pane.dwant?.key) ?? null;
  const { tabs } = pane.rowTabs(r, true);
  const { rows, parts } = summaryOf({
    r, c, tabs, steps: pane.headOf(r)?.steps, timing: pane.tabSheet(r, "timing"), schema: pane.schemaBrief?.(r) ?? null,
    cols: Math.max(12, Math.floor((inner - PAD) / CH)),
    wholeDue: c?.miss === "due" || (c?.whole === undefined && !NO_WHOLE.has(harnessOfFile(pane.dwant?.file))),
    open: Boolean(r.open) || r.lk === "running" || r.lk === "noresult", held: pane.dheld === pane.dwant?.key,
  });
  const mono = pane.mono();
  const press = (id, tip, fn) => h_flex().id(id).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); }).cursor_pointer().rounded(4).hover((s) => s.bg(t.hover)).tooltip(tip);
  const line = ({ label, value, key, bad }, id) => (key ? press(id, `Go to this ${label.toLowerCase()}`, (cx) => pane.pickRow(key, cx)) : h_flex().id(id)).w(inner).gap(12).items_center()
    .child(div().flex_none().w(72).truncate().text_size(12).text_color(t.dim).child(label))
    .child(div().flex_1().min_w(0).text_size(12).text_color(bad ? t.blocked : t.foreground).when(Boolean(key), (el) => el.truncate()).child(value))
    .when(Boolean(key), (el) => el.child(svg(ICON("chevron-right")).size(12).flex_none().text_color(t.dim)));
  const goTo = (tab) => (_cx) => pane.pickTab("call", tab);
  const out = rows.map((x, i) => line(x, `th-traj-sum-row-${i}`));
  for (const p of parts) {
    const name = TAB_NAMES[p.tab];
    out.push(press(`th-traj-sum-${p.tab}`, `Open ${name}`, goTo(p.tab)).w(inner).h(22).mt(8).gap(4).items_center()
      .child(div().text_size(12).font_semibold().text_color(p.bad ? t.blocked : t.foreground).child(name))
      .child(svg(ICON("chevron-right")).size(12).flex_none().text_color(t.dim))
      .child(div().flex_1())
      .when(p.count > 1, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${num(p.count)} lines`))));
    if (p.text) out.push(h_flex().w(inner).items_start().rounded(5).overflow_hidden().bg(t.raised)
      .when(Boolean(p.bad), (el) => el.child(div().flex_none().w(2).h_full().bg(t.blocked)))
      .child(v_flex().flex_1().min_w(0).px(8).py(5)
        .child(p.json ? pane.jsonShort(t, p.json, `th-traj-sum-${p.tab}-text`, t.raised) : div().id(`th-traj-sum-${p.tab}-text`).text_size(12).font_family(mono).text_color(t.foreground).child(p.text))));
    if (p.cut) out.push(press(`th-traj-sum-${p.tab}-more`, `Open ${name}`, goTo(p.tab)).self_start().px(4)
      .child(div().text_size(11.5).text_color(t.muted).child(p.left ? `${num(p.left)} more line${p.left === 1 ? "" : "s"}` : p.left == null ? "Show more" : "Show the rest")));
    if (p.say) out.push(div().id(`th-traj-sum-${p.tab}-say`).w(inner).text_size(11.5).text_color(t.dim).child(p.say));
    for (const [i, x] of (p.rows ?? []).entries()) out.push(line(x, `th-traj-sum-${p.tab}-${i}`));
  }
  return out;
}
