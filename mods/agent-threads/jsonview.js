// agent-threads: a call's input or output that is JSON, drawn in the Inspector's detail in colours,
// with objects and lists that fold (jsonrows.js makes the rows). A class that only holds the pane's
// methods (main.js copies them onto its own). What is no JSON, and one longer than JSON_MAX, is drawn
// as any other text (main.js callDetail). Copy copies the text as it was written.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ICON } from "./shared.js";
import { labelColor, scrollPos } from "./ui.js";
import { tabOf } from "./pagepane.js";
import { ownTurn } from "./ownpane.js";
import { readAll } from "./pages.js";
import { jsonPieces, jsonRows, jsonLines, lineAt, linesIn, rowsIn, OPENS } from "./jsonrows.js";

// The longest text drawn so, in characters, and the longest whose rows are made in one step.
export const JSON_MAX = 131072;
const AT_ONCE = 4096;
// The px of a monospace character at 12 px, as sumtab.js has it, and of a line; the column at the
// left with the folding marks.
const CH = 7.2;
const LINE = 19;
const MARK_W = 14;
// How many lines are drawn past the ones in view, on each side, and how many before the pane knows
// how tall its view is.
const SPARE = 20;
const FIRST = 60;
// The most rows drawn on a Herdr that does not say where the view is, where all of them are drawn: a
// text with more has the pages and their buttons (pages.js).
const BLIND = 160;
const says = (handle) => typeof handle?.offset === "function";

// The colour of each kind of piece: the theme's own, and one that reads on its background.
export function jsonInks(t, bg = t.background) {
  const ink = (c) => labelColor(c, t.foreground, bg);
  return { name: ink(t.ansi4), text: ink(t.ansi2), num: ink(t.ansi3), word: ink(t.ansi5), mark: t.dim, note: t.dim };
}
// Whether a text is so short that its lines are laid out in the draw; a longer one's are in steps,
// from a press or the timer (jsonLay), and until they are there the draw has the lines before them.
const atOnce = (e) => e.text.length <= AT_ONCE;
const moved = (x, y) => x.a !== y.a || x.b !== y.b;
const piece = (inks) => ([k, x]) => div().flex_none().whitespace_nowrap().text_color(inks[k] ?? inks.mark).child(x);

// A step maker's value (jsonrows.js), with a pause after each of its steps; null once it is gone.
async function stepped(cx, steps, gone) {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await cx.sleep(0);
    if (gone()) return null;
  }
}

export class JsonViewMethods {
  // The shown tab's JSON of the wanted call, { rows, folds, handle, ... }, or null.
  jsonNow(tab) {
    const j = this.djson;
    const e = j && j.key === this.dwant?.key ? j[tab] : null;
    return e?.rows && (e.lay || atOnce(e)) ? e : null;
  }
  // From the 120 ms timer (main.js detailTick), once the wanted call is read: the rows of its input
  // and its output are made, both at once so that a tab picked later has them. Of the shown tab, a
  // text the first read brought only the start of is read whole, where it begins as JSON and is no
  // longer than JSON_MAX. A call read again keeps the rows, the folds and the place of a text that
  // came back the same. newHandle(): a scroll handle. Returns whether the shown tab's text is JSON,
  // or may be: then its pages need no read.
  jsonTick(cx, w, c, newHandle) {
    if (this.djson && this.djson.key !== w.key) this.jsonDrop();
    const j = (this.djson ??= { key: w.key });
    const tab = tabOf(this);
    for (const of of ["input", "result"]) {
      const v = c.view;
      const e = j[of];
      if (e?.view === v) continue;
      const input = of === "input";
      const src = input && v.summary ? "" : String((input ? c.whole : c.out) ?? "");
      const more = input ? v.inputOf != null : v.outMore;
      const size = Number(input ? c.wholeLen : c.chars) || 0;
      const lines = input ? 0 : c.lines;
      if (e && e.src === src && e.more === more && e.size === size && e.lines === lines) { e.view = v; continue; }
      const may = more ? size <= JSON_MAX && jsonPieces(src.slice(0, 2000), true) !== null : src.length <= JSON_MAX;
      // The rows the text had stay drawn until the whole of it is here again.
      j[of] = { view: v, src, more, size, lines, rows: may ? e?.rows ?? null : null, text: e?.text, folds: e?.folds ?? new Set(), lay: may ? e?.lay ?? null : null, handle: e?.handle ?? null, due: more && may, busy: false };
      if (!more && may) this.jsonMade(cx, j, of, src, newHandle);
      if (j[of].rows || e?.rows) cx.notify();
    }
    const e = j[tab];
    if (!e) return false;
    if (this.jsonStale(e)) this.jsonLay(cx, e, e.cols);
    else if (this.jsonOff(e)) cx.notify();
    if (e.due && !e.busy) {
      e.busy = true;
      cx.spawn(async (cx) => {
        let had = 0;
        const gone = () => this.forgotten || this.djson !== j || j[tab] !== e;
        // Gone on with in this pane's timer: the rows are made in a task that must be its own.
        const page = async (key) => {
          const r = await ownTurn(cx, () => !gone(), () => this.pageRead(w, tab === "input" ? "in" : "out", key, JSON_MAX));
          if (!r) return null;
          had = (key == null ? 0 : had) + r.text.length;
          // An output's size is not known before: no more is read of one that is longer.
          if (had > JSON_MAX || (had === JSON_MAX && r.next != null)) throw new Error("too long");
          return r;
        };
        const r = await readAll(page, () => !this.forgotten).catch(() => null);
        if (gone()) return;
        Object.assign(e, { busy: false, due: false });
        // One that is longer after all is drawn in pages, as any long text.
        if (r?.whole) this.jsonMade(cx, j, tab, r.text, newHandle);
        else Object.assign(e, { rows: null, lay: null, drawn: null });
        cx.notify();
      });
    }
    return Boolean(this.jsonNow(tab) || e.busy);
  }
  // The rows of j's entry for a tab from its whole text. A long text's are made in steps, with a pause
  // after each: one long step would hold up the window, and Herdr ends one that is too long.
  jsonMade(cx, j, tab, text, newHandle) {
    const e = j[tab];
    const done = (rows, lay = null) => {
      if (rows) e.handle ??= newHandle();
      const ok = rows && (says(e.handle) || (rows.length <= BLIND && text.length <= AT_ONCE));
      // Lines still being laid out are of the rows before (jsonLay).
      Object.assign(e, { busy: false, laying: null, drawn: null, text: ok ? text : null, rows: ok ? rows : null, lay, folds: new Set() });
    };
    // The same text again, of which only the counts were new: its folds and its place stay.
    if (e.rows && e.text === text) {
      e.busy = false;
      if (atOnce(e)) e.lay = null;
      else this.jsonLay(cx, e, e.cols ?? this.jsonCols ?? 40);
      return;
    }
    if (text.length <= AT_ONCE || !OPENS.test(text)) return done(jsonRows(text));
    e.busy = true;
    const gone = () => this.forgotten || this.djson !== j || j[tab] !== e;
    cx.spawn(async (cx) => {
      const rows = await stepped(cx, rowsIn(text), gone);
      if (gone()) return;
      const lay = rows ? await stepped(cx, linesIn(rows, new Set(), this.jsonCols ?? 40), gone) : null;
      if (gone()) return;
      done(rows, lay);
      cx.notify();
    });
  }
  // The lines of a long text for its folds and a width, in steps. The newest asked for counts.
  jsonLay(cx, e, cols) {
    const mine = (e.laying = { cols });
    const gone = () => this.forgotten || e.laying !== mine;
    cx.spawn(async (cx) => {
      const lay = await stepped(cx, linesIn(e.rows, e.folds, cols), gone);
      if (gone()) return;
      e.laying = null;
      e.lay = lay;
      cx.notify();
    });
  }
  // Whether the draw wants a long text's lines in a width they are not laid out for, nor being so.
  jsonStale(e) { return Boolean(e.rows && e.lay && e.cols && !atOnce(e) && (e.laying ?? e.lay).cols !== e.cols); }
  // Whether the timer has something to do for it: texts it has not looked at, a whole one to read or
  // being read, or lines to draw where the view went.
  jsonBusy() {
    const v = this.calls.get(this.dwant?.key)?.view;
    const tab = tabOf(this);
    if (!v || !tab) return false;
    const j = this.djson;
    const e = j && j.key === this.dwant.key ? j[tab] : null;
    if (e?.view !== v) return true;
    return e.due || e.busy || this.jsonStale(e) || this.jsonOff(e);
  }
  // Whether the lines drawn last are not those where the view is now.
  jsonOff(e) { return Boolean(e.lay && e.drawn && moved(this.jsonWindow(e), e.drawn)); }
  jsonDrop() {
    const j = this.djson;
    this.djson = null;
    for (const e of [j?.input, j?.result]) e?.handle?.release?.();
  }
  // Which lines to draw: those in view and SPARE around them, moved in steps of half that.
  jsonWindow(e) {
    const n = e.lay.row.length;
    const pos = scrollPos(e.handle);
    // Not said before the first frame is laid out, or on an older Herdr never.
    if (!pos) { const b = says(e.handle) ? Math.min(n, FIRST) : n; return { a: 0, b, top: 0, bottom: (n - b) * LINE }; }
    const step = SPARE / 2;
    const a = Math.max(0, Math.floor(Math.min(pos.off / LINE, n) / step) * step - SPARE);
    const b = Math.min(n, Math.ceil((pos.off + pos.view) / LINE / step) * step + SPARE);
    return { a, b, top: a * LINE, bottom: (n - b) * LINE };
  }
  jsonFold(e, i, cx) {
    if (!e.folds.delete(i)) e.folds.add(i);
    if (atOnce(e)) e.lay = null;
    else this.jsonLay(cx, e, e.cols);
    cx.notify();
  }
  // The text's lines in a detail inner px wide. A press on a line that opens an object or a list
  // folds it, or opens it again.
  jsonBox(t, e, inner, id) {
    const cols = Math.max(16, Math.floor((inner - MARK_W) / CH) - 1);
    this.jsonCols = e.cols = cols;
    if (atOnce(e) && e.lay?.cols !== cols) e.lay = jsonLines(e.rows, e.folds, cols);
    const win = (e.drawn = this.jsonWindow(e));
    const draw = piece(jsonInks(t));
    const line = (n) => {
      const l = lineAt(e.rows, e.lay, n);
      const pad = l.d * CH;
      return h_flex().when(l.fold, (x) => x.id(`${id}-fold-${l.i}`).on_click((_ev, cx) => { cx.stop_propagation(); this.jsonFold(e, l.i, cx); }).cursor_pointer().rounded(3).hover((y) => y.bg(t.hover)))
        .flex_none().h(LINE).min_w(inner).items_center()
        .child(div().flex_none().w(MARK_W + pad).pl(pad).when(l.fold, (x) => x.child(svg(ICON(l.shut ? "chevron-right" : "chevron-down")).size(10).text_color(t.dim))))
        .children(l.s.map(draw));
    };
    const shown = [];
    for (let n = win.a; n < win.b; n++) shown.push(line(n));
    return v_flex().id(`${id}-json`).flex_none().self_start().min_w(inner).text_size(12).font_family(this.mono())
      .child(div().flex_none().h(win.top)).children(shown).child(div().flex_none().h(win.bottom));
  }
  // A start of it on Summary (jsonPeek), its lines set in and coloured, not to be folded.
  jsonShort(t, lines, id, bg) {
    const draw = piece(jsonInks(t, bg));
    return v_flex().id(id).text_size(12).font_family(this.mono()).children(lines.map((l) => h_flex().flex_none().h(LINE - 1).items_center().pl(l.d * CH).children(l.s.map(draw))));
  }
  // The debug report's part.
  jsonReport() {
    const e = this.jsonNow(tabOf(this));
    return e ? { rows: e.rows.length, lines: e.lay?.row.length ?? null, folded: e.folds.size, a: e.drawn?.a ?? null } : null;
  }
}
