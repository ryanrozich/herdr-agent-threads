// agent-threads: the pane's side of the detail's long texts (pages.js): which pagers the wanted
// call has, what the 120 ms timer does for them, Copy's read of a whole text, and a message
// row's whole text. Plain JavaScript with no Herdr imports: each function is given the pane
// (main.js Threads) and uses its fields (dpage, dtab, dwant, dcopy, dmsg, sessions, forgotten)
// and its pageRead, say and copy. Tested through a pane (test/detail-pages.test.js).
import { Pager, readAll, MSG_PAGE } from "./pages.js";
import { scrollPos } from "./ui.js";
import { rowWhole } from "./core/ledger.js";

const tabOf = (pane) => pane.dtab ?? "result";

// A text of the wanted call that one window does not hold (its cut texts say so, detail.js
// callView) gets a Pager and a scroll place of its own for its tab, made here from the entry
// and let go with the call (dropPages). A call read again (one still running) gets new pagers
// and keeps its scroll places. From the 120 ms timer: the shown tab's next page is read when
// the view nears the end of what is read, a page let go is read again when the view comes back
// to it, and a window that should move is drawn again. Nothing here runs in a draw.
// w: the detail's want; c: the call's entry, with its view; newHandle(): a scroll handle.
export function pageTick(pane, cx, w, c, newHandle) {
  const v = c.view;
  if (!v) return;
  if (pane.dpage?.view !== v) {
    if (pane.dpage?.key !== w.key) dropPages(pane);
    const old = pane.dpage;
    const mk = (name, part, cut, seed, whole, lines) => {
      const was = old?.[name];
      was?.pager.release();
      if (!cut?.cut) { was?.handle?.release?.(); return null; }
      return { pager: new Pager({ seed, whole, lines, fetch: (key, max) => pane.pageRead(w, part, key, max) }), handle: was?.handle ?? newHandle() };
    };
    pane.dpage = { key: w.key, view: v, input: mk("input", "in", v.summary ? null : v.input, c.whole ?? "", v.inputOf == null, 0), result: mk("result", "out", v.result, c.out ?? "", !v.outMore, c.lines) };
  }
  const p = pane.dpage[tabOf(pane)];
  if (!p) return;
  const pos = scrollPos(p.handle);
  const i = p.pager.want(pos);
  if (i >= 0) cx.spawn(async (cx) => { if ((await p.pager.load(i)) && !pane.forgotten) cx.notify(); });
  else if (p.pager.moved(pos)) cx.notify();
}
// The shown tab's pages, or null: the wanted call's, of the texts it has now (v, when given).
export function pageNow(pane, v) {
  const d = pane.dpage;
  return d && d.key === pane.dwant?.key && (v === undefined || d.view === v) ? d[tabOf(pane)] : null;
}
// Whether the shown tab's pages have work for the timer: a page to read or being read, or a
// window to draw where the view went.
export function pageBusy(pane) {
  const p = pageNow(pane);
  return Boolean(p?.pager.wants(scrollPos(p.handle)));
}
// What to draw of the shown tab's pages now (pages.js Pager window).
export const pageWindow = (p) => p.pager.window(scrollPos(p.handle));
export function dropPages(pane) {
  const d = pane.dpage;
  pane.dpage = null;
  for (const p of [d?.input, d?.result]) { p?.pager.release(); p?.handle?.release?.(); }
}
// The debug report's part: the rows read, the first one drawn and whether all are read.
export function pageReport(pane, v) {
  const p = pageNow(pane, v)?.pager;
  return p ? { rows: p.rows, a: p.a, done: p.done, busy: p.busy, pages: p.pages.length } : null;
}

// Copy on a text the first read brought only the start of: the whole of it is read first, in
// pages (pages.js readAll), while the button says "Copying…". The toast then says what was
// copied: all of it, or how much when it is over what one copy takes, or nothing.
export function copyWhole(pane, cx, w, which) {
  if (pane.dcopy) return;
  const mine = (pane.dcopy = { key: w.key });
  const what = which === "input" ? "input" : "output";
  cx.spawn(async (cx) => {
    const r = await readAll((key, max) => pane.pageRead(w, which === "input" ? "in" : "out", key, max), () => !pane.forgotten).catch(() => null);
    if (pane.forgotten) return;
    if (pane.dcopy === mine) pane.dcopy = null;
    if (!r) pane.say(`Couldn't read the whole ${what}: nothing copied`, "circle-x", cx, 5000);
    else pane.copy(r.text, "th-traj-detail-copy", r.whole ? `Copied the whole ${what}` : `Copied the first ${r.text.length.toLocaleString("en-US")} characters of the ${what}, not all of it`, cx);
    cx.notify();
  });
}

// A message row's whole text (core/ledger.js rowWhole) for its detail, looked up once for a
// row and a state of its session: { text, cut, n }, n how many of its characters are drawn.
// null for a row with no message of its own (a heading, a call, a notice), which draws its words.
export function msgOf(pane, r) {
  const s = pane.sessions[r.si];
  let m = pane.dmsg;
  if (m?.key !== r.key || m.turn !== r.turn || m.ver !== s?.version) {
    const w = s ? rowWhole(s, r) : null;
    m = pane.dmsg = { key: r.key, turn: r.turn, ver: s?.version, text: w?.text ?? "", cut: w?.cut === true, n: m?.key === r.key ? m.n : MSG_PAGE };
  }
  return m.text ? m : null;
}
