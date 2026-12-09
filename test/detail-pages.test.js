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
import { fixture, frame, frameTree, pane, scripted, setup, fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { chars, PAGE, WIN_ROWS, IN_CAP, MSG_PAGE, KEEP } from "../mods/agent-threads/pages.js";
import { scrollPos } from "../mods/agent-threads/ui.js";

setup();

const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
// 6,000 lines, several pages of characters, some of three and four bytes.
const BIG = Array.from({ length: 6000 }, (_, i) => `row ${i} of the build log ✓ \u{1F9EA} ${"x".repeat(i % 37)}`).join("\n");
// One line of 100,000 characters.
const LINE = "x".repeat(100000);
// A command of 3,000 lines, about 50,000 characters.
const CMD = Array.from({ length: 3000 }, (_, i) => `echo "step ${i}"`).join("\n");
const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const res = (id, content, s) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false }] } });
const CALLS = [["toolu_p1", "Bash", { command: "cat build.log" }, BIG], ["toolu_p2", "Bash", { command: "bun run lint" }, "clean\nno problems"],
  ["toolu_p3", "Bash", { command: "cat one.json" }, LINE], ["toolu_p4", "Bash", { command: CMD }, "done"]];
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

// The four calls in a real transcript, in the Inspector with the detail open under the list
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
  const pager = () => v.dpage?.[v.dtab ?? "result"]?.pager ?? null;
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
    const p = v.dpage[v.dtab ?? "result"];
    Object.assign(p.handle, { offset: () => ({ x: 0, y: y(p.pager) }), viewport_size: () => ({ width: 500, height: 400 }), content_size: () => ({ width: 500, height: p.pager.rows * p.pager.rowH + 80 }) });
  };
  // Ticks, and the frames the pane asks for, until the pager wants nothing where the view is.
  const rest = (n = 1600) => waitFor(() => {
    tick(cx);
    const d = v.dpage?.[v.dtab ?? "result"];
    if (!d || d.pager.busy) return false;
    const pos = scrollPos(d.handle);
    if (d.pager.moved(pos)) frame(v, cx);
    return d.pager.want(pos) < 0;
  }, n);
  return { tick: () => tick(cx), reads, got, pager, firstRead, open, scrolled, rest };
}
const atEnd = (p) => Math.max(0, p.rows * p.rowH - 400);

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
  const { v, cx, firstRead, open, rest } = await pagePane(2);
  // Before any page: the first read's 24 KB of the line.
  await firstRead();
  const first = words(frame(v, cx));
  expect(first).toContain("Showing part of one long line");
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
  const { v, cx, firstRead, open, reads } = await pagePane(3);
  v.dtab = "input";
  await firstRead();
  expect(has(frame(v, cx), "th-traj-in-of")).toBe(true);
  expect(v.calls.get(v.dwant.key).view.inputOf).toBe(CMD.length);
  expect(chars(v.calls.get(v.dwant.key).whole)).toBe(IN_CAP);
  const p = await open();
  expect(reads).toEqual([["in", null, PAGE]]);
  expect(p.done).toBe(true);
  expect(p.rowsOf(0, p.rows).join("\n")).toBe(CMD);
  const c = frame(v, cx);
  expect(has(c, "th-traj-in-win")).toBe(true);
  expect(has(c, "th-traj-in-of")).toBe(false);
  press(c, "th-traj-detail-copy", cx);
  expect(await waitFor(() => !v.dcopy)).toBe(true);
  expect(cx.clip).toBe(CMD);
  expect(v.toast?.text).toBe("Copied the whole input");
}, 60000);

test("a call read again keeps its scroll place and gets new pages", async () => {
  const { v, cx, open, tick, pager } = await pagePane(0);
  const p = await open();
  const handle = v.dpage.result.handle;
  // The entry's texts made anew, as a read of a call still running makes them.
  const c = v.calls.get(v.dwant.key);
  const { callView } = await import("../mods/agent-threads/detail.js");
  v.calls.set(v.dwant.key, { ...c, view: callView(c, true) });
  frame(v, cx);
  tick();
  expect(pager()).not.toBe(p);
  expect(p.held).toBe(0);
  expect(v.dpage.result.handle).toBe(handle);
});

// ---- through the session server ----
const SID = "00000000-0000-4000-8000-000000000058";
const CWD = "/w/shop";
const PID = 99999995;
let fakes = [];
let views = [];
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
  const text = () => frameTree(v, cx)("th-traj-detail-text")?.[0] ?? null;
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
    for (let i = 0; i < 5 && has(c, "th-traj-detail-all"); i++) { press(c, "th-traj-detail-all", cx); c = frame(v, cx); }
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
  expect(frameTree(short.v, short.cx)("th-traj-detail-text")).toEqual(["Looking at the cart."]);
  expect(words(c)).not.toContain("Threads keeps the first 3,400 characters of a note between calls");
});
