// bun test: the Inspector detail's long texts in pages, on the render harness
// (test/render-harness.js). A result or an input the first read brought only the start of is
// read on in pages from the 120 ms timer (main.js pageTick, pages.js): by calls.sh --page for a
// session read here, and through the session server's detail at revision 2 for one read through
// it. Copy reads the whole text first, the pages are let go with the call, and a message's row
// shows the whole message. Made-up calls only.
import { test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, frameTree, ownOf, overlays, pane, scripted, setup, fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { MSG_MD, tabMd } from "./thinking-words.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { chars, PAGE, WIN_ROWS, IN_CAP, OUT_CAP, COPY_MAX, COPY_PAGE, MSG_PAGE, KEEP } from "../mods/agent-threads/pages.js";
import { pageBusy, pageNow } from "../mods/agent-threads/pagepane.js";
import { callView, bodyState } from "../mods/agent-threads/detail.js";
import { scrollPos } from "../mods/agent-threads/ui.js";

setup();
// The panes a test made by hand, closed after it.
let views = [];

const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
// 6,000 lines, several pages of characters, some of three and four bytes.
const BIG = Array.from({ length: 6000 }, (_, i) => `row ${i} of the build log ✓ \u{1F9EA} ${"x".repeat(i % 37)}`).join("\n");
// One line of 100,000 characters.
const LINE = "x".repeat(100000);
// A command of 3,000 lines, about 50,000 characters.
const CMD = Array.from({ length: 3000 }, (_, i) => `echo "step ${i}"`).join("\n");
// 300 short lines, under the first read's 24 KB: more rows than one window, and all of it read.
const SEQ = Array.from({ length: 300 }, (_, i) => `seq line ${i + 1} of the list`).join("\n");
const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const res = (id, content, s) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false }] } });
const CALLS = [["toolu_p1", "Bash", { command: "cat build.log" }, BIG], ["toolu_p2", "Bash", { command: "bun run lint" }, "clean\nno problems"],
  ["toolu_p3", "Bash", { command: "cat one.json" }, LINE], ["toolu_p4", "Bash", { command: CMD }, "done"], ["toolu_p5", "Bash", { command: "seq 300" }, SEQ]];
const TRANSCRIPT = `${CALLS.flatMap(([id, name, input, out], i) => [use(id, name, input, 2 * i + 1), res(id, out, 2 * i + 2)]).map((l) => JSON.stringify(l)).join("\n")}\n`;
const EVENTS = [{ k: "p", o: "human", t: "Read the build log", ts: ts(0) },
  ...CALLS.flatMap(([id, name, input], i) => [{ k: "u", n: name, id, in: String(input.command).slice(0, 120), ts: ts(2 * i + 1) }, { k: "x", id, ts: ts(2 * i + 2), f: false }]),
  { k: "t", t: "Read." }, { k: "d", ms: 20000, ts: ts(20) }];

const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}

// The five calls in a real transcript, in the Inspector with the detail open under the list
// and call i selected. tick() is the pane's 120 ms timer; reads holds each page asked for.
async function pagePane(i = 0) {
  const dir = mkdtempSync(join(tmpdir(), "threads-detail-pages-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000f.jsonl");
  writeFileSync(file, TRANSCRIPT);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  v.debug = false;
  const s = newSession("00000000-0000-4000-8000-00000000000f", file);
  for (const e of EVENTS) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  cx.pending = [];
  frame(v, cx);
  const calls = () => v.ledgerRows().filter((r) => r.tool);
  v.tsel = calls()[i].key;
  return { v, cx, s, file, calls, ...drive(v, cx) };
}
// What a test drives a pane's detail with: tick() is the pane's 120 ms timer, reads each page
// asked for as [part, key, max], and got the text of each page that came.
function drive(v, cx) {
  const tick = cx.everies.find((x) => x.ms === 120).fn;
  const reads = [];
  const got = [];
  const real = v.pageRead;
  v.pageRead = async function (w, part, key, max) { reads.push([part, key, max]); const r = await real.call(this, w, part, key, max); got.push(r.text); return r; };
  const pager = () => v.dpage?.[v.dtab]?.pager ?? null;
  // The detail's first read alone: a frame, then ticks until the call's texts are there. No
  // tick comes after that, so no page is asked for yet.
  const firstRead = async () => {
    frame(v, cx);
    v.dwant.at -= 200;
    const ok = await waitFor(() => { if (v.calls.get(v.dwant.key)?.view) return true; tick(cx); return false; });
    if (!ok) throw new Error(`the detail's read never landed: ${JSON.stringify(v.trajReport().call)}`);
  };
  // The detail's first read, then its first page: frames and ticks until both have landed.
  const open = async () => {
    frame(v, cx);
    v.dwant.at -= 200;
    const ok = await waitFor(() => { tick(cx); const p = pager(); return Boolean(p) && p.pages.length > 0 && !p.busy; });
    if (!ok) throw new Error(`the detail's first page never landed: ${JSON.stringify(v.trajReport().call)}`);
    return pager();
  };
  // A Herdr that says where the scroll area is: the view of 400 px at y() of the rows read.
  const scrolled = (y) => {
    const p = v.dpage[v.dtab];
    Object.assign(p.handle, { offset: () => ({ x: 0, y: y(p.pager) }), viewport_size: () => ({ width: 500, height: 400 }), content_size: () => ({ width: 500, height: p.pager.rows * p.pager.rowH + 80 }) });
  };
  // Ticks, and the frames the pane asks for, until the pager wants nothing where the view is.
  const rest = (n = 1600) => waitFor(() => {
    tick(cx);
    const d = v.dpage?.[v.dtab];
    if (!d || d.pager.busy) return false;
    const pos = scrollPos(d.handle);
    if (d.pager.moved(pos)) frame(v, cx);
    return d.pager.want(pos) < 0;
  }, n);
  return { tick: () => tick(cx), reads, got, pager, firstRead, open, scrolled, rest };
}
const atEnd = (p) => Math.max(0, p.rows * p.rowH - 400);
// One Bash call in the Inspector with its detail open, its entry put in hand as a read would
// leave it (put), and its pages read from texts: { in, out }, in characters.
async function handPane(e, texts = {}) {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Run it", ts: ts(0) }, { k: "u", n: "Bash", id: "toolu_h1", in: "bun test", ts: ts(1) }, { k: "x", id: "toolu_h1", ts: ts(2), f: false }, { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: ts(9) }]);
  v.debug = false;
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  frame(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  frame(v, cx);
  const put = (x) => v.calls.set(v.dwant.key, { ...x, view: callView(x, true) });
  put(e);
  v.pageRead = async (_w, part, key, max) => {
    const t = texts[part];
    const from = Number(key) || 0;
    return { text: t.slice(from, from + max), next: from + max < t.length ? from + max : null, lines: t.split("\n").length };
  };
  return { v, cx, put, ...drive(v, cx) };
}
// The pane's notifies from here on, counted.
const frames = (cx) => { const n = { asked: 0 }; cx.notifyHook = () => { n.asked++; }; return n; };

test("a result of 6,000 lines is read to its end in pages as the view follows it, and every row is the result's", async () => {
  const { v, cx, open, reads, got, scrolled, rest } = await pagePane(0);
  const p = await open();
  expect(v.dwant.srv).toBe(false);
  expect(reads).toEqual([["out", null, PAGE]]);
  expect(p.done).toBe(false);
  expect(v.trajReport().call.page).toMatchObject({ a: 0, done: false, pages: 1, rows: p.rows });
  // The first window: the result's first rows, and a line that says how much is read.
  let c = frame(v, cx);
  expect(has(c, "th-traj-out-win")).toBe(true);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(0, WIN_ROWS).join("\n")]);
  expect(words(c.slice(idx(c, "th-traj-out-page")))[0]).toBe(`Rows 1 to ${WIN_ROWS} of ${p.rows.toLocaleString("en-US")} read so far`);
  expect([has(c, "th-traj-out-later"), has(c, "th-traj-out-earlier"), has(c, "th-traj-out-cut")]).toEqual([true, false, false]);
  // The view at the end of what is read, again and again: the next page each time, to the last.
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect(p.done).toBe(true);
  const pages = Math.ceil(chars(BIG) / PAGE);
  expect(pages).toBeGreaterThan(2);
  expect(reads.map((r) => r[1])).toEqual(Array.from({ length: pages }, (_, i) => (i ? i * PAGE : null)));
  expect(p.rows).toBe(6000);
  expect(got.join("")).toBe(BIG);
  // The last rows are drawn under a space as tall as the rows above them, and nothing says cut.
  c = frame(v, cx);
  const a = v.trajReport().call.page.a;
  expect(a).toBe(6000 - WIN_ROWS);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(a).join("\n")]);
  expect(c.filter((e) => e[0] === "h").map((e) => e[1])).toContain(a * p.rowH);
  expect([has(c, "th-traj-out-page"), has(c, "th-traj-out-cut")]).toEqual([false, false]);
}, 60000);

test("on a Herdr that does not say where the view is, Later and Earlier move through the result", async () => {
  const { v, cx, open, rest } = await pagePane(0);
  const p = await open();
  let c = frame(v, cx);
  for (let i = 0; i < 80 && has(c, "th-traj-out-later"); i++) {
    press(c, "th-traj-out-later", cx);
    expect(await rest()).toBe(true);
    c = frame(v, cx);
  }
  expect(p.done).toBe(true);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(6000 - WIN_ROWS).join("\n")]);
  expect(words(c.slice(idx(c, "th-traj-out-page")))[0]).toBe(`Rows ${(6000 - WIN_ROWS + 1).toLocaleString("en-US")} to 6,000 of 6,000`);
  press(c, "th-traj-out-earlier", cx);
  c = frame(v, cx);
  expect(v.trajReport().call.page.a).toBe(6000 - WIN_ROWS - (WIN_ROWS - 8));
  expect(has(c, "th-traj-out-later")).toBe(true);
}, 60000);

test("the pages are let go when the detail moves to another call, and when it closes", async () => {
  const { v, cx, open, calls, tick, scrolled, rest } = await pagePane(0);
  const p = await open();
  scrolled(atEnd);
  await rest();
  expect(p.held).toBeGreaterThan(PAGE);
  const handle = v.dpage.result.handle;
  let released = 0;
  handle.release = () => { released++; return true; };
  // Another call: a short result has no pages, and the first call's are gone.
  v.tsel = calls()[1].key;
  frame(v, cx);
  tick();
  expect([p.held, p.rows, p.fetch, released]).toEqual([0, 0, null, 1]);
  expect(v.dpage?.result ?? null).toBe(null);
  // Back on the long one, then the detail closed.
  v.tsel = calls()[0].key;
  const q = await open();
  expect(q).not.toBe(p);
  expect(q.held).toBeGreaterThan(0);
  v.tdetail = false;
  frame(v, cx);
  tick();
  expect([q.held, v.dpage]).toEqual([0, null]);
}, 60000);

test("no page of a long result is read while the detail shows Timing, and Output reads it when it is picked", async () => {
  const { v, cx, firstRead, open, tick, reads } = await pagePane(0);
  v.dtab = "timing";
  await firstRead();
  for (let k = 0; k < 20; k++) { frame(v, cx); tick(); await Bun.sleep(2); }
  expect([v.dwant.tab, reads.length, pageNow(v)]).toEqual(["timing", 0, null]);
  v.dtab = "result";
  const p = await open();
  expect([v.dwant.tab, p.pages.length > 0, reads.length > 0]).toEqual(["result", true, true]);
}, 60000);

test("a pager keeps only the pages near the view, so a long result is never all held", async () => {
  const { open, scrolled, rest } = await pagePane(0);
  const p = await open();
  // The script's pages made small, as a result of many megabytes would have many.
  const fetch = p.fetch;
  p.fetch = (key) => fetch(key, 8192);
  p.retry();
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect(p.done).toBe(true);
  expect(p.pages.length).toBe(Math.ceil(chars(BIG) / 8192));
  expect(p.pages.filter((x) => x.rows).length).toBeLessThanOrEqual(KEEP + 2);
  expect(p.held).toBeLessThan((KEEP + 2) * 8192);
  expect(p.rows).toBe(6000);
}, 60000);

test("Copy as an icon, in a short narrow detail, shows the spinner while it reads the whole result", async () => {
  const { v, cx, open } = await pagePane(0);
  await open();
  // The detail under the list, 140 px tall and 300 wide: its buttons are icons (detailButtons).
  v.trajDock = "bottom";
  v.rootH = 300;
  v.width = 300;
  v.paneW = 300;
  const icons = (c) => c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  const after = (c, id) => c.slice(idx(c, id));
  let c = frame(v, cx);
  expect(words(c)).not.toContain("Copy");
  expect(icons(after(c, "th-traj-detail-copy"))[0]).toBe("copy.svg");
  // The read is held, so the frames while it runs are looked at before it ends.
  let go;
  const real = v.pageRead;
  v.pageRead = async function (...a) { await new Promise((r) => { go = r; }); return real.apply(this, a); };
  press(c, "th-traj-detail-copy", cx);
  c = frame(v, cx);
  expect(Boolean(v.dcopy)).toBe(true);
  expect(icons(after(c, "th-traj-detail-copy"))[0]).toBe("spinner.svg");
  expect(after(c, "th-traj-detail-copy").find((e) => e[0] === "tooltip")[1]).toBe("Copying…");
  v.pageRead = real;
  go();
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(icons(after(frame(v, cx), "th-traj-detail-copy"))[0]).toBe("copy.svg");
  expect(v.toast?.text).toBe("Copied the whole output");
}, 60000);

test("Copy on a result the first read cut reads the whole result first, and says so", async () => {
  const { v, cx, open, reads } = await pagePane(0);
  await open();
  reads.length = 0;
  let c = frame(v, cx);
  press(c, "th-traj-detail-copy", cx);
  // While it reads: the button says so, and a second press starts no second read.
  c = frame(v, cx);
  expect(words(c)).toContain("Copying…");
  press(c, "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(reads.filter((r) => r[1] == null).length).toBe(1);
  expect(reads.every((r) => r[0] === "out" && r[2] > PAGE)).toBe(true);
  expect(cx.clip).toBe(BIG);
  expect(v.toast?.text).toBe("Copied the whole output");
  expect(words(frame(v, cx))).not.toContain("Copying…");
}, 60000);

test("Copy on a short result copies it at once, with no page read", async () => {
  const { v, cx, reads, tick, firstRead } = await pagePane(1);
  await firstRead();
  tick();
  const c = frame(v, cx);
  expect(has(c, "th-traj-out-win")).toBe(false);
  press(c, "th-traj-detail-copy", cx);
  expect(cx.clip).toBe("clean\nno problems");
  expect(reads).toEqual([]);
  expect(v.dcopy ?? null).toBe(null);
});

test("Copy copies nothing, and says so, when the whole result cannot be read", async () => {
  const { v, cx, open } = await pagePane(0);
  await open();
  v.pageRead = async () => { throw new Error("no answer"); };
  cx.clip = "what was there";
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(cx.clip).toBe("what was there");
  expect(v.toast?.text).toBe("Couldn't read the whole output: nothing copied");
}, 60000);

test("one long line that was cut never says it shows 1 of 1 lines, and is read to its end", async () => {
  const { v, cx, firstRead, open, rest, tick } = await pagePane(2);
  // Before any page: the first read's 24 KB of the line, which the pager says is a part.
  await firstRead();
  tick();
  const first = words(frame(v, cx));
  expect(first).toContain("Showing part of one long line · Reading more…");
  expect(first).not.toContain("Showing 1 of 1 lines");
  expect(v.trajReport().call.result).toMatchObject({ shown: 0, total: 1, cut: true });
  const p = await open();
  expect(await rest()).toBe(true);
  let c = frame(v, cx);
  for (let i = 0; i < 20 && has(c, "th-traj-out-later"); i++) { press(c, "th-traj-out-later", cx); expect(await rest()).toBe(true); c = frame(v, cx); }
  expect(p.done).toBe(true);
  expect(p.rowsOf(0, p.rows).join("")).toBe(LINE);
  expect(words(c).some((w) => /^Showing \d+ of \d+ lines$/.test(w))).toBe(false);
}, 60000);

test("an input over 16,384 characters is read to its end in pages, and Copy gives the whole input", async () => {
  const { v, cx, firstRead, open, reads, tick } = await pagePane(3);
  v.dtab = "input";
  await firstRead();
  // Before its pages are made, the first read's text alone; then, before any page, it is said
  // to be a part.
  let c = frame(v, cx);
  expect([has(c, "th-traj-in-text"), has(c, "th-traj-in-cut"), has(c, "th-traj-in-of"), has(c, "th-traj-in-win")]).toEqual([true, false, false, false]);
  tick();
  expect(words(frame(v, cx)).filter((x) => /^Rows 1 to 160 of [\d,]+ read so far · Reading more…$/.test(x)).length).toBe(1);
  expect(v.calls.get(v.dwant.key).view.inputOf).toBe(CMD.length);
  expect(chars(v.calls.get(v.dwant.key).whole)).toBe(IN_CAP);
  const p = await open();
  expect(reads).toEqual([["in", null, PAGE]]);
  expect(p.done).toBe(true);
  expect(p.rowsOf(0, p.rows).join("\n")).toBe(CMD);
  c = frame(v, cx);
  expect(has(c, "th-traj-in-win")).toBe(true);
  expect(words(c.slice(idx(c, "th-traj-in-page")))[0]).toBe(`Rows 1 to ${WIN_ROWS} of 3,000`);
  press(c, "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(cx.clip).toBe(CMD);
  expect(v.toast?.text).toBe("Copied the whole input");
}, 60000);

test("a long result that needs no more reading is drawn in pages on a frame the timer asks for", async () => {
  const { v, cx, firstRead, tick, reads } = await pagePane(4);
  await firstRead();
  // The frame the read asked for has no pages yet: the timer still has them to make. It has
  // the first window alone, with no line that says cut and no second viewer button under it.
  let c = frame(v, cx);
  expect([has(c, "th-traj-out-win"), v.dpage?.result ?? null, pageBusy(v)]).toEqual([false, null, true]);
  expect([has(c, "th-traj-out-cut"), has(c, "th-traj-out-more"), words(c).filter((x) => x.startsWith("Showing "))]).toEqual([false, false, []]);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([SEQ.split("\n").slice(0, WIN_ROWS).join("\n")]);
  const n = frames(cx);
  tick();
  expect(n.asked).toBeGreaterThan(0);
  c = frame(v, cx);
  expect(has(c, "th-traj-out-win")).toBe(true);
  expect(words(c.slice(idx(c, "th-traj-out-page")))[0]).toBe(`Rows 1 to ${WIN_ROWS} of 300`);
  press(c, "th-traj-out-later", cx);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([SEQ.split("\n").slice(300 - WIN_ROWS).join("\n")]);
  // All of it is in hand: no page is read, and the timer has no more to do or to ask for.
  n.asked = 0;
  tick();
  expect([n.asked, reads, pageBusy(v)]).toEqual([0, [], false]);
}, 60000);

// The result read to its end, then the view at row 3,000 of it, at a row height of 23.75 px
// and a width of 700 px as Herdr laid them out: what is drawn there, and the pager.
async function midway() {
  const t = await pagePane(0);
  const p = await t.open();
  p.measure(p.window(null), 700, WIN_ROWS * 23.75);
  t.scrolled(atEnd);
  expect(await t.rest()).toBe(true);
  t.scrolled(() => 3000 * 23.75);
  expect(await t.rest()).toBe(true);
  frame(t.v, t.cx);
  const a = t.v.trajReport().call.page.a;
  expect(a).toBe(3000 - Math.floor((WIN_ROWS - Math.ceil(400 / 23.75)) / 2));
  const text = [BIG.split("\n").slice(a, a + WIN_ROWS).join("\n")];
  expect(frameTree(t.v, t.cx)("th-traj-out-text")).toEqual(text);
  return { ...t, p, a, text, handle: t.v.dpage.result.handle, entry: t.v.calls.get(t.v.dwant.key) };
}

test("a call read again with the same texts keeps its pages and its place, and no frame goes back to the first window", async () => {
  const { v, cx, tick, pager, reads, p, a, text, handle, entry } = await midway();
  const before = reads.length;
  // The entry's texts made anew, as a read of a call still running makes them; then the entry
  // with no texts made, as the Chat's read of the call leaves it (flushCalls).
  for (const view of [callView(entry, true), null]) {
    v.calls.set(v.dwant.key, { ...entry, view });
    // The frame before the timer has seen it draws the pages it had, where they were.
    expect(frameTree(v, cx)("th-traj-out-text")).toEqual(text);
    expect(pageBusy(v)).toBe(view !== null);
    tick();
    expect([pager() === p, v.dpage.result.handle === handle, v.dpage.view === v.calls.get(v.dwant.key).view]).toEqual([true, true, true]);
    expect(frameTree(v, cx)("th-traj-out-text")).toEqual(text);
    expect([v.trajReport().call.page.a, reads.length, pageBusy(v)]).toEqual([a, before, false]);
  }
}, 60000);

test("a call whose result came back changed gets a new pager at the old one's place", async () => {
  // Another count of lines, then another text: either is another result.
  for (const change of [(c) => ({ ...c, lines: c.lines + 1 }), (c) => ({ ...c, out: `${c.out.slice(0, -1)}#` })]) {
    const { v, cx, tick, rest, pager, p, a, text, handle, entry } = await midway();
    const e = change(entry);
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    const n = frames(cx);
    tick();
    const q = pager();
    expect([q === p, p.held, p.fetch, n.asked > 0, v.dpage.result.handle === handle]).toEqual([false, 0, null, true, true]);
    // The window, the row height, the width and the rows to scroll through are the old one's.
    expect([q.a, q.rowH, q.wide, q.rows]).toEqual([a, 23.75, 700, 6000]);
    expect(await rest()).toBe(true);
    expect(frameTree(v, cx)("th-traj-out-text")).toEqual(text);
    expect(v.trajReport().call.page.a).toBe(a);
  }
}, 60000);

test("an input that came back with more to read than it had gets a pager that reads it", async () => {
  // The first 16,384 characters of the command, first as all there is, then as a part.
  const e = { st: "ok", input: CMD.slice(0, 120), whole: CMD.slice(0, IN_CAP), wholeLen: IN_CAP, out: "done", lines: 1, err: false };
  const { v, cx, put, tick, rest, pager, reads } = await handPane(e, { in: CMD });
  v.dtab = "input";
  v.dwant.at -= 200;
  tick();
  const p = pager();
  expect([p.done, p.fetch, reads]).toEqual([true, null, []]);
  put({ ...e, wholeLen: CMD.length });
  tick();
  const q = pager();
  expect([q === p, q.done, typeof q.fetch]).toEqual([false, false, "function"]);
  expect(await rest()).toBe(true);
  expect(q.done).toBe(true);
  expect(q.rowsOf(0, q.rows).join("\n")).toBe(CMD);
  // And one that came back short has no pager: it goes, with its scroll handle, and the frame
  // the timer asks for draws the input as it is.
  let released = 0;
  v.dpage.input.handle.release = () => { released++; return true; };
  const n = frames(cx);
  put({ ...e, input: "bun test", whole: "bun test", wholeLen: 8 });
  tick();
  expect([pager(), q.fetch, q.rows, released, n.asked > 0]).toEqual([null, null, 0, 1, true]);
  expect(frameTree(v, cx)("th-traj-in-text")).toEqual(["bun test"]);
});

test("Retry after a read that failed reads on from where the reader is", async () => {
  const { v, cx, open, scrolled, rest, tick } = await pagePane(0);
  const p = await open();
  const y = atEnd(p);
  scrolled(() => y);
  const real = v.pageRead;
  v.pageRead = async () => { throw new Error("no answer"); };
  expect(await waitFor(() => { tick(); return Boolean(p.err); })).toBe(true);
  let c = frame(v, cx);
  const a = v.trajReport().call.page.a;
  expect(a).toBe(p.rows - WIN_ROWS);
  expect(a).toBeGreaterThan(1000);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(a, a + WIN_ROWS).join("\n")]);
  expect(words(c.slice(idx(c, "th-traj-out-page")))[0]).toEndWith(" · Could not read more");
  expect(has(c, "th-traj-out-retry")).toBe(true);
  // Nothing more is asked for until Retry.
  expect(pageBusy(v)).toBe(false);
  v.pageRead = real;
  const n = frames(cx);
  press(c, "th-traj-out-retry", cx);
  expect([p.err, n.asked > 0, pageBusy(v)]).toEqual([null, true, true]);
  // The window stays where it was, its rows empty, while the result is read again up to it.
  c = frame(v, cx);
  expect([v.trajReport().call.page.a, has(c, "th-traj-out-retry")]).toEqual([a, false]);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([Array.from({ length: WIN_ROWS }, () => "").join("\n")]);
  expect(await rest()).toBe(true);
  expect(p.err).toBe(null);
  // Read past where it failed, the rows in view are the result's: the window has them in its
  // middle now that there are rows after them.
  c = frame(v, cx);
  const top = Math.floor(y / p.rowH);
  const b = v.trajReport().call.page.a;
  expect(b).toBe(top - Math.floor((WIN_ROWS - Math.ceil(400 / p.rowH)) / 2));
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(b, b + WIN_ROWS).join("\n")]);
  expect(p.pages.length).toBe(2);
}, 60000);

test("the rows are measured in design px at any zoom, and the widest window keeps the sideways scroll", async () => {
  H.herdrSettings = { font_family: "Mono", zoom: 2 };
  const { v, cx, open, scrolled } = await pagePane(0);
  const p = await open();
  let c = frame(v, cx);
  const sized = c.slice(idx(c, "th-traj-out-text")).find((e) => e[0] === "on_size_change")[1];
  // Herdr laid the 160 rows out 1,400 px wide and 47.5 px a row, at zoom 2.
  const n = frames(cx);
  sized({ width: 1400, height: WIN_ROWS * 47.5 }, cx);
  expect([p.rowH, p.wide, n.asked]).toEqual([23.75, 700, 1]);
  // The same size again changes nothing and asks for no frame.
  sized({ width: 1400, height: WIN_ROWS * 47.5 }, cx);
  expect(n.asked).toBe(1);
  // The space above the rows is of rows that tall, and the window is no narrower than that.
  scrolled(() => 600 * 23.75);
  c = frame(v, cx);
  const a = v.trajReport().call.page.a;
  expect(a).toBeGreaterThan(400);
  const win = ownOf(c, "th-traj-out-win");
  expect(win.find((e) => e[0] === "min_w")?.[1]).toBe(700);
  expect(c.slice(idx(c, "th-traj-out-win"), idx(c, "th-traj-out-text")).filter((e) => e[0] === "h").map((e) => e[1])).toEqual([a * 23.75]);
}, 60000);

// A result of n characters, every line of it naming its version, put in the transcript as call 1's.
const version = (name, n) => `${name} version of this line\n`.repeat(Math.ceil(n / 20)).slice(0, n);
const rewrite = (file, text) => writeFileSync(file, TRANSCRIPT.replace(JSON.stringify(BIG), () => JSON.stringify(text)));

test("Copy of a long result written again between its two parts gives one version whole, whatever the new one's length", async () => {
  for (const n of [600000, 640000, 530000, 90000]) {
    const { v, cx, file, open } = await pagePane(0);
    rewrite(file, version("old", 600000));
    await open();
    const next = version("new", n);
    const real = v.pageRead;
    let parts = 0;
    v.pageRead = async function (w, part, key, max) {
      const r = await real.call(this, w, part, key, max);
      if (max === COPY_PAGE && ++parts === 1) rewrite(file, next);
      return r;
    };
    press(frame(v, cx), "th-traj-detail-copy", cx);
    expect(await waitFor(() => !v.dcopy)).toBe(true);
    expect([n, cx.clip === next, v.toast?.text]).toEqual([n, true, "Copied the whole output"]);
  }
}, 60000);

test("Copy of a long result that changes at every read copies nothing, and says so", async () => {
  const { v, cx, file, open } = await pagePane(0);
  rewrite(file, version("old", 600000));
  await open();
  const real = v.pageRead;
  let parts = 0;
  v.pageRead = async function (w, part, key, max) {
    const r = await real.call(this, w, part, key, max);
    if (max === COPY_PAGE) rewrite(file, version(`v${++parts}`, 600000));
    return r;
  };
  cx.clip = "what was there";
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect([cx.clip.length, cx.clip === "what was there"]).toEqual([14, true]);
  expect(v.toast?.text).toBe("Couldn't read the whole output: nothing copied");
}, 60000);

test("Copy on a result over what one copy takes copies its start, and says it is not all of it", async () => {
  const HUGE = "h".repeat(COPY_MAX + 5000);
  const e = { st: "ok", input: "cat huge.txt", whole: "cat huge.txt", wholeLen: 12, out: HUGE.slice(0, OUT_CAP), lines: 1, err: false };
  const { v, cx, tick } = await handPane(e, { out: HUGE });
  v.dwant.at -= 200;
  tick();
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(cx.clip).toBe(HUGE.slice(0, COPY_MAX));
  expect(v.toast?.text).toBe("Copied the first 4,194,304 characters of the output, not all of it");
});

test("a pane that closes lets go of its pages", async () => {
  const { v, open, scrolled, rest } = await pagePane(0);
  const p = await open();
  scrolled(atEnd);
  await rest();
  expect(p.held).toBeGreaterThan(PAGE);
  let released = 0;
  v.dpage.result.handle.release = () => { released++; return true; };
  v.forget();
  expect([p.held, p.rows, p.fetch, released]).toEqual([0, 0, null, 1]);
}, 60000);

test("a short Copy made while a whole-text Copy still reads is the one on the clipboard, and the older read writes nothing", async () => {
  const { v, cx, open, calls } = await pagePane(0);
  await open();
  let go;
  const real = v.pageRead;
  v.pageRead = async function (...a) { await new Promise((r) => { go = r; }); return real.apply(this, a); };
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect(Boolean(v.dcopy)).toBe(true);
  // The reader moves to the short result and copies it, while the long one still reads.
  v.pageRead = real;
  v.tsel = calls()[1].key;
  const ok = await waitFor(() => { frame(v, cx); v.dwant.at -= 200; cx.everies.find((x) => x.ms === 120).fn(cx); return v.calls.get(v.dwant.key)?.view != null; });
  expect(ok).toBe(true);
  v.toast = null;
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect([cx.clip, v.dcopy ?? null]).toEqual(["clean\nno problems", null]);
  // The long read ends: its text and its toast do not land.
  go();
  await new Promise((r) => setTimeout(r, 600));
  expect(cx.clip).toBe("clean\nno problems");
  expect(v.toast?.text ?? null).not.toBe("Copied the whole output");
  expect(words(frame(v, cx))).not.toContain("Copying…");
}, 60000);

test("a whole-text Copy of another call takes over from one still reading", async () => {
  const { v, cx, open, calls, tick } = await pagePane(0);
  await open();
  const gates = [];
  const real = v.pageRead;
  v.pageRead = async function (w, ...a) { if (w.id === "toolu_p1") await new Promise((r) => gates.push(r)); return real.call(this, w, ...a); };
  press(frame(v, cx), "th-traj-detail-copy", cx);
  const first = v.dcopy;
  v.tsel = calls()[2].key;
  expect(await waitFor(() => { frame(v, cx); v.dwant.at -= 200; tick(cx); return v.calls.get(v.dwant.key)?.view != null; })).toBe(true);
  press(frame(v, cx), "th-traj-detail-copy", cx);
  expect(v.dcopy !== first && v.dcopy?.key === v.dwant.key).toBe(true);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(cx.clip).toBe(LINE);
  for (const g of gates) g();
  await new Promise((r) => setTimeout(r, 600));
  expect(cx.clip).toBe(LINE);
}, 60000);

test("a result whose first 24 KB is white space is paged, not said to be no output", async () => {
  const blank = `${" \n".repeat(OUT_CAP / 2)}`;
  expect(blank.length).toBe(OUT_CAP);
  expect(bodyState({ st: "ok", out: blank }, "result")).toBe(null);
  expect(callView({ st: "ok", out: blank }).outMore).toBe(true);
  // One character short of what the read keeps is all there is: no output.
  expect(bodyState({ st: "ok", out: blank.slice(1) }, "result")).toBe("No output");
  expect(bodyState({ st: "ok", out: "" }, "result")).toBe("No output");
});

test("the viewer says of a result as long as the first read keeps how many lines are in its first 24 KB, never that it was cut", async () => {
  // One line of 100,000 characters: the first read has 24 KB of it, and every line there is.
  const draw = async (i) => {
    const { v, cx, firstRead } = await pagePane(i);
    await firstRead();
    const n = overlays.length;
    press(frame(v, cx), "th-traj-detail-view", cx);
    expect(overlays.length).toBe(n + 1);
    const output = overlays.at(-1).props.output;
    H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov9", output } };
    const g = new Threads();
    views.push(g);
    const gcx = makeCx();
    g.init(H.state.props, gcx);
    return { output, said: words(frame(g, gcx)) };
  };
  const NOTE = "Threads reads the first 24 KB of a tool's output from the transcript; anything after that is not shown here.";
  const cut = await draw(2);
  expect(cut.output).toMatchObject({ lines: 1, total: 1, more: true });
  expect(cut.output.text).toBe(LINE.slice(0, OUT_CAP));
  expect(cut.said).toContain("1 line in the first 24 KB");
  expect(cut.said.some((x) => /the rest is not shown|^the first 24 KB of/.test(x))).toBe(false);
  expect(cut.said).toContain(NOTE);
  // A short result is all there, and nothing says otherwise.
  const whole = await draw(1);
  expect(whole.output).toMatchObject({ lines: 2, total: 2, more: false });
  expect(whole.said).toContain("2 lines");
  expect(whole.said).not.toContain(NOTE);
}, 60000);

// ---- through the session server ----
const SID = "00000000-0000-4000-8000-000000000058";
const CWD = "/w/shop";
const PID = 99999995;
let fakes = [];
let servers = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
  for (const s of servers) s.close();
  servers = [];
});
// A pane on machine m1, on a session there with one call whose result is BIG, read through
// the machine's session server: test/server-fake.js for the session, and the real server
// (server/index.js) for detail at revision 2, which hello lists when rev2 is set.
async function serverPane({ rev2 = true } = {}) {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${SID}.jsonl`);
  const base = (n) => ({ parentUuid: null, cwd: CWD, sessionId: SID, uuid: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}` });
  const lines = [
    { ...base(1), type: "user", message: { role: "user", content: "Read the build log." }, timestamp: ts(0) },
    { ...base(2), type: "assistant", message: { id: "msg_2", model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id: "toolu_s1", name: "Bash", input: { command: "cat build.log" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: ts(1) },
    { ...base(3), type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_s1", content: BIG }] }, timestamp: ts(2) },
    { ...base(4), type: "assistant", message: { id: "msg_4", model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: "Read." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: ts(9) },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: SID, cwd: CWD }));
  const fake = fakeServers();
  fakes.push(fake);
  const real = createServer({ hash: "dev" });
  servers.push(real);
  const inner = fake.hook("m1");
  const asked = [];
  const srv = { fail: null };
  H.rpcHook = async (at, req) => {
    if (at !== "m1") return null;
    if (req?.op === "hello") { const r = await inner(at, req); if (rev2 && r?.ok) r.ok.capabilities = capabilities(); return r; }
    if (req?.op === "detail" && req.rev === 2) {
      asked.push(req);
      if (srv.fail) { const code = srv.fail; srv.fail = null; return { id: req.id, v: 1, error: { code, message: "made up", retry: "restart" } }; }
      return JSON.parse(await real.handle(JSON.stringify(req)));
    }
    return inner(at, req);
  };
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && v.current()?.loaded && !v.reading, 1200);
  v.debug = false;
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  frame(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  return { v, cx, file, asked, srv, ...drive(v, cx) };
}

test("a session read through its server pages a long result with detail at revision 2", async () => {
  const { v, open, asked, reads, got, scrolled, rest, file } = await serverPane();
  expect(v.current().srv).toBe(true);
  const p = await open();
  expect(v.dwant.srv).toBe(true);
  // The first page names the call and asks for revision 2, with no token.
  expect(asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ op: "detail", file, harness: "claude", call: "toolu_s1", rev: 2, max: PAGE });
  expect("next" in asked[0]).toBe(false);
  expect(reads).toEqual([["out", null, PAGE]]);
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect(p.done).toBe(true);
  // Each later page is asked for by the token of the one before, and no script read a page.
  expect(asked.length).toBeGreaterThan(3);
  expect(asked.slice(1).every((r) => typeof r.next === "string" && r.rev === 2)).toBe(true);
  expect(reads.slice(1).every((r) => typeof r[1] === "string")).toBe(true);
  expect(H.log.filter((e) => e[0] === "exec-on" && e.includes("--page"))).toEqual([]);
  expect(p.rows).toBe(6000);
  expect(got.join("")).toBe(BIG);
}, 60000);

test("a page the server no longer holds starts the result over, once", async () => {
  const { open, asked, got, srv, scrolled, rest } = await serverPane();
  const p = await open();
  srv.fail = "bad_cursor";
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect(p.done).toBe(true);
  expect(p.err).toBe(null);
  // The first page was asked for twice: at the start, and after the refusal.
  expect(asked.filter((r) => r.next == null).length).toBe(2);
  expect(p.rows).toBe(6000);
  // The page read before the refusal is read again: the pages after it are the whole result.
  expect(got.slice(1).join("")).toBe(BIG);
}, 60000);

test("a result the server let go of is read again up to where the reader is, and the view stays there", async () => {
  const { v, cx, open, asked, srv, scrolled, rest, tick } = await serverPane();
  const p = await open();
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect([p.done, p.rows]).toEqual([true, 6000]);
  const pages = p.pages.length;
  // Back at row 2,000, on a page that was let go: the server no longer has the result.
  const [at] = p.pagesOf(2000, 2000 + WIN_ROWS);
  expect([at > 0, p.pages[at].rows]).toEqual([true, null]);
  srv.fail = "bad_cursor";
  scrolled(() => 2000 * p.rowH);
  tick();
  expect(await waitFor(() => srv.fail === null && !p.busy)).toBe(true);
  // The read starts over. The window is where the reader is, in a scroll area as tall as
  // before, and its rows are empty until they are read again.
  const a = 2000 - Math.floor((WIN_ROWS - Math.ceil(400 / p.rowH)) / 2);
  let c = frame(v, cx);
  expect([p.err, p.pages.length, p.rows, v.trajReport().call.page.a]).toEqual([null, 0, 6000, a]);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([Array.from({ length: WIN_ROWS }, () => "").join("\n")]);
  const spaces = () => c.slice(idx(c, "th-traj-out-win"), idx(c, "th-traj-out-box")).filter((e) => e[0] === "h").map((e) => e[1]);
  expect(spaces()).toEqual([a * p.rowH, (6000 - a - WIN_ROWS) * p.rowH]);
  // It is read from its first page up to the view, and no further.
  expect(await rest()).toBe(true);
  c = frame(v, cx);
  expect(asked.filter((r) => r.next == null).length).toBe(2);
  expect([p.err, p.done, p.rows, v.trajReport().call.page.a]).toEqual([null, false, 6000, a]);
  expect(p.pages.length).toBeLessThan(pages);
  expect(frameTree(v, cx)("th-traj-out-text")).toEqual([BIG.split("\n").slice(a, a + WIN_ROWS).join("\n")]);
  expect(spaces()).toEqual([a * p.rowH, (6000 - a - WIN_ROWS) * p.rowH]);
}, 60000);

test("a server with no revision 2 of detail leaves the pages to calls.sh on its machine", async () => {
  const { v, open, asked, reads, got, scrolled, rest } = await serverPane({ rev2: false });
  expect(v.current().srv).toBe(true);
  const p = await open();
  scrolled(atEnd);
  expect(await rest()).toBe(true);
  expect(asked).toEqual([]);
  expect(reads.map((r) => r[1])).toEqual(Array.from({ length: Math.ceil(chars(BIG) / PAGE) }, (_, i) => (i ? i * PAGE : null)));
  expect(H.log.filter((e) => e[0] === "exec-on" && e[1] === "m1" && e.includes("--page")).length).toBe(reads.length);
  expect(p.rows).toBe(6000);
  expect(got.join("")).toBe(BIG);
}, 60000);

// ---- a message's row ----
const NOTE = Array.from({ length: 80 }, (_, i) => `Note line ${i + 1}: the build still fails on the cart total.`).join("\n");
const REPLY = Array.from({ length: 400 }, (_, i) => `Reply line ${i + 1}: the cart total now rounds each line before it adds them up.`).join("\n");
const PROMPT = Array.from({ length: 200 }, (_, i) => `Prompt line ${i + 1}: please look at the rounding in the cart total.`).join("\n");
async function messagePane() {
  const { v, cx, s } = await scripted([{ k: "p", o: "human", t: PROMPT, ts: ts(0) },
    { k: "t", t: NOTE }, { k: "u", n: "Bash", id: "toolu_m1", in: "bun test", ts: ts(1) }, { k: "x", id: "toolu_m1", ts: ts(2), f: false },
    { k: "t", t: REPLY }, { k: "d", ms: 9000, ts: ts(9) }]);
  v.debug = false;
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  frame(v, cx);
  const row = (lk) => v.ledgerRows().find((r) => r.lk === lk);
  // The model's words are Markdown views (tabview.js modelText), its lines ended by two spaces.
  const text = () => {
    const md = tabMd(frame(v, cx), MSG_MD);
    return md.length ? md.join("\n").replace(/ {2}$/gm, "") : frameTree(v, cx)("th-traj-detail-text")?.[0] ?? null;
  };
  return { v, cx, s, row, text };
}

test("a message row's detail shows the whole message: its first part, then all of it at Show more", async () => {
  const { v, cx, row, text } = await messagePane();
  for (const [lk, whole] of [["reply", REPLY], ["you", PROMPT]]) {
    v.tsel = row(lk).key;
    let c = frame(v, cx);
    const first = text();
    expect(whole.length).toBeGreaterThan(MSG_PAGE);
    expect([lk, whole.startsWith(first), first.length > MSG_PAGE * (2 / 3), first.length <= MSG_PAGE]).toEqual([lk, true, true, true]);
    expect(words(c.slice(idx(c, "th-traj-detail-more")))[0]).toBe(`Showing the first ${first.length.toLocaleString("en-US")} of ${whole.length.toLocaleString("en-US")} characters`);
    for (let i = 0; i < 5 && has(c, "th-traj-detail-all"); i++) { press(c, "th-traj-detail-all", cx); do c = frame(v, cx); while (v.dthinkN?.job); }
    expect([lk, text() === whole, has(c, "th-traj-detail-more")]).toEqual([lk, true, false]);
  }
  // Another row starts at its own first part, in a scroll area of its own.
  v.tsel = row("reply").key;
  const c = frame(v, cx);
  expect(text().length).toBeLessThanOrEqual(MSG_PAGE);
  expect(c.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll")).map((e) => e[1])).toEqual([`th-traj-detail-scroll:${row("reply").key}`]);
});

test("a note between calls shows what the reader kept of it, and says so when that is not all", async () => {
  const { v, cx, row, text } = await messagePane();
  v.tsel = row("text").key;
  let c = frame(v, cx);
  for (let i = 0; i < 5 && has(c, "th-traj-detail-all"); i++) { press(c, "th-traj-detail-all", cx); c = frame(v, cx); }
  const kept = text();
  expect(NOTE.startsWith(kept.replace(/…$/, ""))).toBe(true);
  expect(kept.length).toBeGreaterThan(3000);
  expect(kept.length).toBeLessThan(NOTE.length);
  expect(words(c)).toContain("Threads keeps the first 3,400 characters of a note between calls");
  // A short note is whole, and nothing says it was cut.
  const short = await scripted([{ k: "p", o: "human", t: "Fix it", ts: ts(0) }, { k: "t", t: "Looking at the cart." },
    { k: "u", n: "Bash", id: "toolu_m2", in: "bun test", ts: ts(1) }, { k: "x", id: "toolu_m2", ts: ts(2), f: false }, { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]);
  short.v.debug = false;
  short.v.enterTraj();
  short.v.tdetail = true;
  frame(short.v, short.cx);
  short.v.tsel = short.v.ledgerRows().find((r) => r.lk === "text").key;
  c = frame(short.v, short.cx);
  expect(tabMd(frame(short.v, short.cx), MSG_MD)).toEqual(["Looking at the cart.  "]);
  expect(words(c)).not.toContain("Threads keeps the first 3,400 characters of a note between calls");
});
