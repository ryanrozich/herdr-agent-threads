// agent-threads: the pane's side of the detail's long texts (pages.js): which pagers the wanted
// call has, what the 120 ms timer does for them, Copy's read of a whole text, and a message
// row's whole text. Plain JavaScript with no Herdr imports: each function is given the pane
// (main.js Threads) and uses its fields (dpage, dtab, dwant, dcopy, dmsg, calls, sessions, forgotten)
// and its pageRead, say and copy. Tested through a pane (test/detail-pages.test.js).
import { Pager, readAll, MSG_PAGE } from "./pages.js";
import { scrollPos } from "./ui.js";
import { rowWhole } from "./core/ledger.js";

// The pages belong to Input and Output. Any other pick (Timing, Thinking, or one a call does
// not have, where the detail shows Output) goes with Output's.
// The text the detail shows: "input" or "result", or null on a tab that shows neither (a tab
// of figures, Thinking), where no page is read. The frame notes the tab shown on the want
// (main.js trajFrame, with the pick it was found for); with none noted for the pick as it is
// now, it is the tab picked.
export const tabOf = (pane) => {
  const w = pane.dwant;
  const t = (w?.tab && w.tabFor === pane.dtab ? w.tab : pane.dtab) ?? "result";
  return t === "input" || t === "result" ? t : null;
};

// A text of the wanted call that one window does not hold (its cut texts say so, detail.js
// callView) gets a Pager and a scroll place of its own for its tab, made here from the entry
// and let go with the call (dropPages). A call read again (one still running) keeps the pages
// of a text that came back the same; one that came back changed gets a new pager at the old
// one's place, with the same scroll handle. A frame is asked for when the pagers change: the
// draw before them had none. From the 120 ms timer: the shown tab's next page is read when
// the view nears the end of what is read, a page let go is read again when the view comes back
// to it, and a window that should move is drawn again. Nothing here runs in a draw.
// w: the detail's want; c: the call's entry, with its view; newHandle(): a scroll handle.
export function pageTick(pane, cx, w, c, newHandle) {
  const v = c.view;
  if (!v) return;
  // A text that is JSON has rows of its own (jsonview.js) and needs no pages.
  if (pane.jsonTick(cx, w, c, newHandle)) return;
  if (pane.dpage?.view !== v) {
    if (pane.dpage?.key !== w.key) letGo(pane);
    const old = pane.dpage;
    let changed = false;
    const mk = (name, part, cut, seed, whole, lines) => {
      const was = old?.[name];
      if (was && cut?.cut && was.seed === seed && was.whole === whole && was.lines === lines) return was;
      changed = changed || Boolean(was || cut?.cut);
      const made = cut?.cut ? new Pager({ seed, whole, lines, fetch: (key, max) => pane.pageRead(w, part, key, max) }) : null;
      if (was && made) made.after(was.pager);
      was?.pager.release();
      if (!made) { was?.handle?.release?.(); return null; }
      return { pager: made, handle: was?.handle ?? newHandle(), seed, whole, lines };
    };
    pane.dpage = { key: w.key, view: v, input: mk("input", "in", v.summary ? null : v.input, c.whole ?? "", v.inputOf == null, 0), result: mk("result", "out", v.result, c.out ?? "", !v.outMore, c.lines) };
    if (changed) cx.notify();
  }
  const p = pane.dpage[tabOf(pane)];
  if (!p) return;
  const pos = scrollPos(p.handle);
  const i = p.pager.want(pos);
  if (i >= 0) cx.spawn(async (cx) => { if ((await p.pager.load(i)) && !pane.forgotten) cx.notify(); });
  else if (p.pager.moved(pos)) cx.notify();
}
// The shown tab's pages, or null: the wanted call's. A call read again draws the pages it had
// until the timer has looked at its new texts (pageTick), so its text never falls back to the
// first window between the two.
export function pageNow(pane) {
  const d = pane.dpage;
  return d && d.key === pane.dwant?.key ? d[tabOf(pane)] ?? null : null;
}
// Whether the wanted call's pages have work for the timer: texts it has not looked at yet, a
// page of the shown tab to read or being read, or a window to draw where the view went.
export function pageBusy(pane) {
  if (pane.jsonBusy()) return true;
  if (pane.jsonNow(tabOf(pane))) return false;
  const v = pane.calls.get(pane.dwant?.key)?.view;
  if (v && pane.dpage?.view !== v) return true;
  const p = pageNow(pane);
  return Boolean(p?.pager.wants(scrollPos(p.handle)));
}
// What to draw of the shown tab's pages now (pages.js Pager window).
export const pageWindow = (p) => p.pager.window(scrollPos(p.handle));
export function dropPages(pane) {
  pane.jsonDrop();
  letGo(pane);
}
function letGo(pane) {
  const d = pane.dpage;
  pane.dpage = null;
  for (const p of [d?.input, d?.result]) { p?.pager.release(); p?.handle?.release?.(); }
}
// The debug report's part: the rows read, the first one drawn and whether all are read, or the
// same of a JSON text (jsonview.js).
export function pageReport(pane) {
  const json = pane.jsonReport();
  if (json) return { json };
  const p = pageNow(pane)?.pager;
  return p ? { rows: p.rows, a: p.a, done: p.done, busy: p.busy, pages: p.pages.length } : null;
}

// Copy on a text the first read brought only the start of: the whole of it is read first, in
// pages (pages.js readAll), while the button says "Copying…". The toast then says what was
// copied: all of it, or how much when it is over what one copy takes, or nothing.
// The newest Copy wins: a second press on the same text while it reads starts no second read,
// and a Copy asked for since (another text's, or a short one's, copyNow) leaves this one's
// text and toast unwritten when its read ends.
export function copyWhole(pane, cx, w, which) {
  if (pane.dcopy?.key === w.key && pane.dcopy.which === which) return;
  const mine = (pane.dcopy = { key: w.key, which });
  const what = which === "input" ? "input" : "output";
  cx.spawn(async (cx) => {
    const r = await readAll((key, max) => pane.pageRead(w, which === "input" ? "in" : "out", key, max), () => !pane.forgotten).catch(() => null);
    if (pane.forgotten || pane.dcopy !== mine) return;
    pane.dcopy = null;
    if (!r) pane.say(`Couldn't read the whole ${what}: nothing copied`, "circle-x", cx, 5000);
    else pane.copy(r.text, "th-traj-detail-copy", r.whole ? `Copied the whole ${what}` : `Copied the first ${r.chars.toLocaleString("en-US")} characters of the ${what}, not all of it`, cx);
    cx.notify();
  });
}

// Copy on a text that is all there: written at once, and a whole-text Copy still reading is
// let go, so its older text does not land on the clipboard after this one.
export function copyNow(pane, cx, text) {
  pane.dcopy = null;
  cx.write_to_clipboard(String(text));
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
