// agent-threads: the Inspector detail's Schema tab: the tool a call used, with its description
// and its parameters, as the session keeps them. Methods of the pane, copied onto its class at
// the end of main.js, as tabview.js's are.
//
// Two reads, both by core/toolschema.sh on the session's machine and both from the 120 ms timer:
// whether the session keeps definitions at all, once a session, when a call's detail has stayed
// put (without it there is no tab); and one tool's definition, only while the tab is the one
// shown. The lines that hold definitions are large and hold the system prompt too: the script
// prints the one tool's fields and nothing else of them.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { harnessOfFile } from "./harness.js";
import { num } from "./core/usage.js";
import { mayKeepSchema, parseHas, parseSchema, schemaView, headOf, DESC_FIRST, DESC_PAGE } from "./core/toolschema.js";

// How long a call's detail, or its Schema tab, stays shown before anything is read, in ms.
const SETTLE_MS = 200;
// A session that kept no definition is asked again once it has grown, no sooner than this, in ms,
// and only what it grew by: a session just begun writes its first one with its first request.
const HAS_AGAIN_MS = 60000;
// A read that has not answered in this long is lost (a machine that went away).
const WAIT_MS = 60000;
const sessionKey = (s) => `${s.on ?? ""}|${s.file}`;

export class SchemaViewMethods {
  // Whether session s is known to keep its tools' definitions: asked once, by schemaTick.
  schemaKept(s) {
    return Boolean(s?.file) && this.schemaHas?.get(sessionKey(s))?.has === true;
  }
  // The call the detail shows, stored by the frame that draws it (trajFrame) as one plain
  // assignment: { key, shown } and what a read needs; null for a row with no call, or of an
  // agent that keeps no definitions. shown: the Schema tab is the one shown.
  schemaWant(r) {
    const s = r?.call ? this.sessions[r.si] : null;
    const harness = s?.file ? harnessOfFile(s.file) : null;
    if (!harness || !mayKeepSchema(harness)) return null;
    const { kind, tab } = this.rowTabs(r);
    if (kind !== "call") return null;
    const key = `${sessionKey(s)}|${r.call}`;
    const shown = tab === "schema";
    const w = this.cwant;
    const size = s.size ?? 0;
    if (w?.key === key && w.shown === shown) { w.size = size; return w; }
    return { key, shown, skey: sessionKey(s), file: s.file, on: s.on ?? null, harness, call: r.call, size, at: Date.now() };
  }
  schemaEntry() {
    const w = this.cwant;
    return w && this.dschema?.key === w.key ? this.dschema : null;
  }
  // Which read is to be made for the wanted call: "has", "one", or null for none.
  schemaDue() {
    const w = this.traj ? this.cwant : null;
    if (!w) return null;
    const h = this.schemaHas?.get(w.skey);
    if (!h || (h.busy ? Date.now() - h.at > WAIT_MS : !h.has && w.size > h.size && Date.now() - h.at >= HAS_AGAIN_MS)) return "has";
    if (!w.shown) return null;
    const e = this.schemaEntry();
    return !e || (e.busy && Date.now() - e.at > WAIT_MS) ? "one" : null;
  }
  // For the 120 ms timer's own test (fastBusy).
  schemaBusy() {
    const w = this.traj ? this.cwant : null;
    return Boolean(w) && (this.schemaDue() !== null || Boolean(this.schemaHas?.get(w.skey)?.busy) || Boolean(this.schemaEntry()?.busy));
  }
  // From the 120 ms timer. One tool's definition is kept, the last one read.
  schemaTick(cx) {
    const w = this.cwant;
    if (this.dschema && (!this.traj || (w && w.key !== this.dschema.key))) this.dschema = null;
    const due = this.schemaDue();
    if (!due || Date.now() - w.at < SETTLE_MS) return;
    if (due === "has") this.schemaAsk(cx, w);
    else this.schemaRead(cx, w);
  }
  // A failed ask is kept as "no" for HAS_AGAIN_MS, so a machine that went away is not asked at
  // every tick.
  schemaAsk(cx, w) {
    const was = this.schemaHas?.get(w.skey);
    // size: how far the session was looked through. A look that failed or was lost is made again
    // from where it began.
    const from = was ? (was.busy ? was.from : was.size) : 0;
    const e = { has: false, busy: true, at: Date.now(), from, size: w.size };
    (this.schemaHas ??= new Map()).set(w.skey, e);
    cx.spawn(async (cx) => {
      let has = false;
      try { has = parseHas(await this.schemaRun(w.on, ["has", w.file, w.harness, String(from)])); } catch { e.size = from; }
      if (this.forgotten || this.schemaHas?.get(w.skey) !== e) return;
      Object.assign(e, { has, busy: false, at: Date.now() });
      if (has) cx.notify();
    });
  }
  schemaRead(cx, w) {
    const e = this.dschema = { key: w.key, st: "wait", busy: true, at: Date.now() };
    this.schemaReads = (this.schemaReads ?? 0) + 1;
    cx.spawn(async (cx) => {
      let tool = null;
      try { tool = parseSchema(await this.schemaRun(w.on, ["one", w.file, w.harness, w.call])); } catch { /* said in the tab */ }
      if (this.forgotten || this.dschema !== e) return;
      this.dschema = { key: w.key, st: tool ? "ok" : "err", tool, at: Date.now() };
      cx.notify();
    });
  }
  // What was read of session s is let go (main.js restartView): its file may be another one.
  schemaForget(s) {
    if (!s?.file) return;
    this.schemaHas?.delete(sessionKey(s));
    if (this.dschema?.key.startsWith(`${sessionKey(s)}|`)) this.dschema = null;
  }
  // The definition already read for row r's call, in short, for the Summary tab: { name, line,
  // takes }, the description's first line and the parameters' names. Null when none is read. It
  // starts no read.
  schemaBrief(r) {
    const s = r?.call ? this.sessions[r.si] : null;
    const e = s?.file && this.dschema?.key === `${sessionKey(s)}|${r.call}` ? this.dschema : null;
    if (e?.st !== "ok" || e.tool.none) return null;
    return { name: e.tool.name, line: e.tool.text.split("\n")[0], takes: e.tool.params.filter((p) => !p.depth).map((p) => p.name) };
  }
  // The tab's lines: the tool's name, its description (DESC_FIRST characters, then Show more),
  // and its parameters, each with its type, whether it is required, its own description and its
  // limits. The parameters of an object stand under it, set in.
  schemaLines(t, r, inner) {
    const v = schemaView(this.schemaEntry(), this.sessions[r.si]?.on ?? null);
    const dim = (id, text) => div().id(id).w(inner).text_size(11.5).text_color(t.dim).child(text);
    const press = (id, label, fn) => h_flex().id(id).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .flex_none().self_start().h(24).px(8).items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).child(label);
    if (!v.tool) {
      return [dim("th-traj-schema-note", v.note),
        ...(v.retry ? [press("th-traj-schema-retry", "Retry", (cx) => { this.dschema = null; if (cx?.timer) this.fastWake(cx); })] : [])];
    }
    const mono = this.mono();
    const { name, ns, text, params, format } = v.tool;
    const page = this.dschemaN?.key === r.key ? this.dschemaN : (this.dschemaN = { key: r.key, n: DESC_FIRST });
    const head = headOf(text, page.n);
    const out = [h_flex().id("th-traj-schema-name").w(inner).gap(8).items_center().flex_wrap()
      .child(div().max_w(inner).font_family(mono).text_size(13).font_semibold().text_color(t.foreground).child(name))
      .when(Boolean(ns), (el) => el.child(div().max_w(inner).font_family(mono).text_size(11.5).text_color(t.dim).child(ns)))];
    for (const [i, line] of v.lines.entries()) out.push(dim(`th-traj-schema-line-${i}`, line));
    if (head) out.push(div().id("th-traj-schema-text").w(inner).text_size(12).text_color(t.foreground).child(head));
    if (head.length < text.length) out.push(h_flex().id("th-traj-schema-more").w(inner).gap(8).items_center().flex_wrap()
      .child(div().text_size(11.5).text_color(t.dim).child(`First ${num(head.length)} of ${num(text.length)} characters`))
      .child(press("th-traj-schema-all", "Show more", () => { page.n = page.n < DESC_PAGE ? DESC_PAGE : page.n * 4; })));
    out.push(div().id("th-traj-schema-heading").w(inner).pt(8).text_size(11.5).font_semibold().text_color(t.muted).child(v.heading));
    if (v.none) out.push(dim("th-traj-schema-none", v.none));
    if (format) out.push(dim("th-traj-schema-format", format.kind),
      ...(format.text ? [div().id("th-traj-schema-grammar").w(inner).font_family(mono).text_size(11.5).text_color(t.foreground).child(format.text)] : []));
    params.forEach((p, i) => {
      const w = Math.max(80, inner - p.depth * 14);
      out.push(v_flex().id(`th-traj-schema-param-${i}`).w(inner).pl(inner - w).pt(4).gap(1)
        .child(h_flex().w(w).gap(8).items_center().flex_wrap()
          .child(div().max_w(w).font_family(mono).text_size(12).text_color(t.foreground).child(p.name))
          .child(div().max_w(w).text_size(11.5).text_color(t.dim).child(p.need ? `${p.type}, required` : p.type)))
        .when(Boolean(p.text), (el) => el.child(div().w(w).text_size(12).text_color(t.muted).child(p.text)))
        .when(Boolean(p.limits), (el) => el.child(div().w(w).text_size(11.5).text_color(t.dim).child(p.limits))));
    });
    return out;
  }
  // The debug report's part: states and counts, none of the definition's text.
  schemaReport() {
    const e = this.schemaEntry();
    return this.cwant ? { key: this.cwant.key, st: e?.st ?? null, busy: Boolean(e?.busy), none: Boolean(e?.tool?.none), params: e?.tool?.params?.length ?? null, reads: this.schemaReads ?? 0 } : null;
  }
}
