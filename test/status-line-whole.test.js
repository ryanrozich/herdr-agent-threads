// bun test: the status line of a session the pane holds in part. A figure is there only when it is
// of the whole session: the turns not held are counted as the pane lets go of them, or by the
// session server, which gives their sums with the page the session opens at (rest.sums). While only
// the session's end is read, one placeholder stands for them, and where they can't come there is
// neither. The server is the real one, in this process (test/endwin-harness.js). Made-up sessions
// only.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as budget from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { apply, fmtCount, fmtTokens, newSession, rewindTail, sessionStats, sumsStats, turnSums } from "../mods/agent-threads/core/turns.js";
import { WIN_KEEP, totalsOf } from "../mods/agent-threads/endwin.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { capabilities, fromWire, parseSeq } from "../mods/agent-threads/server/protocol.js";
import { STATUS_LOADING, statusGroups, statusWidth } from "../mods/agent-threads/ui.js";
import { claudeOn, cleanup, endServer, ends, heldRead, ID, idle, older, pageUntil, paneOn, place, promptLine, waitFor } from "./endwin-harness.js";
import { fakeMachine, fixture, frame, H, makeCx, pane, settle, setup, theme, Threads, unsliced } from "./render-harness.js";

setup();
afterEach(cleanup);
const T0 = Date.UTC(2026, 10, 1, 9);

// ---- sessions made in the pane's own form ----
function add(s, from, to) {
  for (let i = from; i < to; i++) {
    const ts = new Date(T0 + i * 60000).toISOString();
    for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "u", id: `call${i}`, n: "Read" }, { k: "m", id: `m${i}`, m: "stub-1", u: { i: 100 + i, o: 50, cr: 1000 * (i % 4), cc: 70 } },
      { k: "t", t: `reply ${i}` }, { k: "d", ms: 1000 }]) apply(s, { ...e, ts });
  }
  budget.measure(s);
  return s;
}
const made = (n) => Object.assign(add(newSession("made-up-status", "/made/up/status.jsonl"), 0, n), { loaded: true });
const cut = (s, keep) => { for (let i = 0; s.turns.length > keep && i < 500; i++) budget.trim(s, budget.sessionBytes(s, 1) - 1, 1); };
// The line's words, by group, as pane v draws them at 900 px.
function lineIn(v, cx = null, w = 900) {
  Object.assign(v, { width: w, paneW: w });
  if (cx) frame(v, cx);
  return v.statusGroupsShown().map((g) => g.text);
}
async function lineOf(s, w) {
  const { v, cx } = await pane(fixture("--only", "1"));
  v.sessions = [s];
  return () => lineIn(v, cx, w);
}
const wholeLine = (turns) => statusGroups({ turns: turns.length, hidden: 0, ...sessionStats(turns) }, 900).map((g) => g.text);

// ---- sessions in a file, read by the server ----
const at = (i) => new Date(T0 + i * 1000).toISOString();
const line = (id, k, part, content, usage) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, timestamp: at(4 * k + part), type: "assistant", message: { id: `msg_${k}_${part}`, model: "stub-1", role: "assistant", type: "message", content: [content], stop_reason: part === 2 ? "tool_use" : "end_turn", usage }, uuid: `00000000-0000-4000-a000-${String(4 * k + part).padStart(12, "0")}` });
// Turns a to b: one or two calls each, with counts that differ from turn to turn. fat: characters
// of the replies.
function lines(a, b, { id = ID, fat = 0 } = {}) {
  const out = [];
  for (let k = a; k <= b; k++) {
    out.push(promptLine(2 * k, `prompt ${k}`, id));
    out.push(line(id, k, 2, { type: "tool_use", id: `toolu_${k}`, name: "Read", input: { file_path: "/w/a" } }, { input_tokens: 3 + k, output_tokens: 7, cache_read_input_tokens: 1000 * (k % 5), cache_creation_input_tokens: 40 }));
    if (k % 3 === 0) out.push(line(id, k, 2.5, { type: "tool_use", id: `toolu_${k}b`, name: "Read", input: { file_path: "/w/b" } }, { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 }));
    out.push(line(id, k, 3, { type: "text", text: `reply ${k} ${"x".repeat(fat)}` }, { input_tokens: 2, output_tokens: 11 + k, cache_read_input_tokens: 500, cache_creation_input_tokens: 5 }));
  }
  return `${out.join("\n")}\n`;
}
function fileOf(n, opts) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-status-")), `${ID}.jsonl`);
  writeFileSync(file, lines(1, n, opts));
  return file;
}
// Every turn of a file, by a server of its own asked from the top: what the line must say.
async function allTurns(file) {
  const srv = createServer({ hash: "truth" });
  const out = [];
  let next = null;
  do {
    const r = JSON.parse(await srv.handle({ id: 1, v: 1, op: "turns", file, harness: "claude", since: null, next }));
    for (const w of r.ok.turns) out.push(fromWire(w));
    next = r.ok.next;
  } while (next);
  srv.close();
  return out;
}
const truth = async (file) => wholeLine(await allTurns(file));
// The pane asks its server for what is new, and the read is over.
async function readOn(v, cx, n) {
  v.read(cx);
  expect(await waitFor(() => idle(v) && budget.droppedOf(v.current()) + v.current().turns.length === n)).toBe(true);
}
const FIGURE = /tool|tokens|cache hit/;

test("a session that let go of its oldest turns counts them, goes on counting, and counts none twice when they come back", async () => {
  const s = made(60);
  const whole = wholeLine(made(60).turns);
  expect(whole[0]).toBe("60 turns · 60 tool calls");
  const says = await lineOf(s);
  expect(says()).toEqual(whole);
  const all = s.turns.slice();
  cut(s, 20);
  const gone = all.slice(0, budget.droppedOf(s));
  expect(gone.length).toBeGreaterThan(20);
  s.version++;
  expect(says()).toEqual(whole);
  add(s, 60, 75);
  const more = wholeLine(made(75).turns);
  expect(says()).toEqual(more);
  // The turns come back a page at a time, as a reader who scrolls up brings them.
  while (gone.length) {
    expect(budget.growHead(s, gone.splice(-7))).toBeGreaterThan(0);
    expect(says()).toEqual(more);
  }
  expect(budget.droppedOf(s)).toBe(0);
  // And go again.
  cut(s, 30);
  expect(says()).toEqual(more);
}, 30000);

test("a session opened at its end says what the whole session adds up to, with the one request that opened it", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect([s.turns.length, budget.droppedOf(s)]).toEqual([50, 80]);
  const want = await truth(file);
  expect(want[0]).toBe("130 turns · 173 tool calls");
  expect(lineIn(v)).toEqual(want);
  expect(ends(st).length).toBe(1);
  // A reader who scrolls up to the first turn: the same figures at every step.
  for (const held of [100, 130]) {
    expect(await pageUntil(v, cx, () => s.turns.length === held, () => place(v, "0:1", "0:1"))).toBe(true);
    expect(lineIn(v)).toEqual(want);
  }
  expect(older(st).length).toBe(2);
}, 60000);

test("the figures go on as the session grows, also past the turns the pane lets go of again", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(130));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  appendFileSync(file, lines(131, 140));
  await readOn(v, cx, 140);
  expect(lineIn(v)).toEqual(await truth(file));
  appendFileSync(file, lines(141, 140 + WIN_KEEP + 60));
  await readOn(v, cx, 200 + WIN_KEEP);
  place(v, `0:${s.turns.length - 1}`, null, true);
  v.olderCheck(cx);
  expect(s.turns.length).toBe(WIN_KEEP);
  expect(lineIn(v)).toEqual(await truth(file));
}, 60000);

test("while only the session's end is read one placeholder stands beside the context, and the figures take its place", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(400, { fat: 200 }));
  const held = heldRead();
  const st = endServer("m1", { opts: held.opts });
  try {
    const { v } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const s = v.current();
    // Not even the turns: the pane has some of the newest, and how many there are is not known.
    const context = sessionStats(await allTurns(file)).context;
    expect(lineIn(v)).toEqual([STATUS_LOADING, `${context} context`]);
    // The session grows meanwhile.
    appendFileSync(file, lines(401, 403, { fat: 200 }));
    expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 403")).toBe(true);
    expect(s.endTail).toBeTruthy();
    expect(lineIn(v)[0]).toBe(STATUS_LOADING);
    held.release();
    expect(await waitFor(() => !s.endTail && idle(v), 30000)).toBe(true);
    expect(budget.droppedOf(s)).toBeGreaterThan(300);
    expect(lineIn(v)).toEqual(await truth(file));
    expect(older(st)).toEqual([]);
  } finally { held.release(); }
}, 90000);

test("a server from before the sums gives no figure and no placeholder, only the turns and the context", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(400, { fat: 200 }));
  const held = heldRead();
  const st = endServer("m1", { opts: held.opts, rev: 4 });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const s = v.current();
    const [, , context] = await truth(file);
    expect(lineIn(v)).toEqual([context]);
    held.release();
    expect(await waitFor(() => !s.endTail && idle(v), 30000)).toBe(true);
    expect(lineIn(v)).toEqual(["400 turns", context]);
    // More turns, and turns that come back, make no figures of the turns held.
    appendFileSync(file, lines(401, 405));
    await readOn(v, cx, 405);
    expect(lineIn(v)[0]).toBe("405 turns");
    expect(lineIn(v).some((x) => FIGURE.test(x))).toBe(false);
    // One that has the sums takes its place.
    delete st.rev;
    st.replace();
    v.read(cx);
    expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v), 30000)).toBe(true);
    expect(lineIn(v)).toEqual(await truth(file));
  } finally { held.release(); }
}, 90000);

test("sums that are not of just the turns before the page, or lack a number, make no figure", async () => {
  const file = fileOf(130);
  for (const spoil of [(rest) => { rest.count += 1; }, (rest) => { delete rest.sums.cacheRead; }, (rest) => { rest.sums = "made up"; }]) {
    const m = fakeMachine("m1");
    claudeOn(m, file);
    endServer("m1");
    const hook = H.rpcHook;
    H.rpcHook = async (...a) => { const r = await hook(...a); if (r?.ok?.rest) spoil(r.ok.rest); return r; };
    const { v } = await paneOn("m1/t4");
    expect(lineIn(v)).toEqual(["130 turns", (await truth(file)).at(-1)]);
    cleanup();
  }
}, 60000);

test("a server that is replaced: the figures are the new one's, of the same file or of another", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  appendFileSync(file, lines(131, 150));
  st.replace();
  v.read(cx);
  expect(await waitFor(() => parseSeq(s.cursor?.seq)?.gen === "endwin-2" && idle(v))).toBe(true);
  expect(budget.droppedOf(s)).toBeGreaterThan(0);
  expect(lineIn(v)).toEqual(await truth(file));
  // The file is another one: nothing of the old one's sums is in the line.
  writeFileSync(file, lines(1001, 1090));
  st.replace();
  v.read(cx);
  expect(await waitFor(() => s.turns.at(-1)?.prompt === "prompt 1090" && idle(v))).toBe(true);
  expect(budget.droppedOf(s)).toBeGreaterThan(0);
  const want = await truth(file);
  expect(want[0]).toStartWith("90 turns");
  expect(lineIn(v)).toEqual(want);
}, 60000);

test("a read that fails says nothing is on its way, asks again with pauses, and the figures come once it gets there", async () => {
  // The end shown, and the read of the rest failed: no placeholder until a read gets there again.
  const t = Object.assign(made(30), { srv: true });
  budget.openTail(t, 0);
  t.endTail = { size: 1 };
  const caps = capabilities();
  expect([totalsOf(t, caps), totalsOf(t, { turns: { rev: 4 } }), totalsOf(t, null)]).toEqual(["coming", "none", "none"]);
  for (const k of ["error", "missing"]) {
    t[k] = "made up";
    expect(totalsOf(t, caps)).toBe("none");
    t[k] = null;
  }
  // The pane reads the file itself, its end first: the rest is on its way too, till it fails.
  t.srv = false;
  const says = await lineOf(t);
  expect(says()[0]).toBe(STATUS_LOADING);
  // Drawn in the quiet colour, and the figure beside it as any other.
  const p = await pane(fixture("--only", "1"));
  Object.assign(p.v, { sessions: [t], width: 900, paneW: 900 });
  const drawn = frame(p.v, p.cx);
  const colour = (text) => drawn.slice(0, drawn.findIndex((e) => e[0] === "child" && e[1] === text)).findLast((e) => e[0] === "text_color")[1];
  expect([colour(STATUS_LOADING), colour(says()[1])]).toEqual([theme.dim, theme.muted]);
  t.error = "made up";
  expect(says()).toEqual([expect.stringMatching(/ context$/)]);

  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(130));
  const st = endServer("m1", { later: 2 });
  const { v } = await paneOn("m1/t4");
  expect(v.current().loaded).toBe(true);
  expect(ends(st).length).toBe(3);
  expect(lineIn(v)).toEqual(await truth(file));
}, 60000);

test("a trim lets no turn go that the next read brings again, so the line counts each once", async () => {
  // OpenCode read with no server: the turns past the last settled one come again with each read.
  const s = Object.assign(newSession("ses_madeup1", "/made/up/opencode.db#ses_madeup1"), { loaded: true });
  add(s, 0, 20);
  apply(s, { k: "settle", id: "a" });
  add(s, 20, 23);
  const says = await lineOf(s);
  const whole = wholeLine(s.turns);
  expect(says()).toEqual(whole);
  cut(s, 1);
  expect([budget.droppedOf(s), s.turns.length]).toEqual([20, 3]);
  expect(says()).toEqual(whole);
  // With nothing left that may go, asking again changes nothing, so no row is built again.
  const { version } = s;
  expect([budget.trim(s, 0, 1), budget.trim(s, 0, 1), s.version]).toEqual([0, 0, version]);
  rewindTail(s);
  add(s, 20, 23);
  expect(says()).toEqual(whole);
  expect(s.turns.map((t) => t.n + budget.droppedOf(s))).toEqual([21, 22, 23]);
  // None settled yet: none goes. Read by a server, each turn comes once, and all but the newest may.
  const t = add(newSession("ses_madeup2", "/made/up/opencode.db#ses_madeup2"), 0, 5);
  expect(budget.trim(t, 0, 1)).toBe(0);
  expect(budget.trim(Object.assign(t, { srv: true }), 0, 1)).toBe(4);
}, 30000);

test("the hidden count covers the turns not held once it is known, and the turns are all of them without it", async () => {
  const s = made(30);
  for (const t of s.turns.slice(20, 25)) Object.assign(t, { agent: true, finals: null, after: [] });
  const says = await lineOf(s);
  const [first] = says();
  const m = /^(\d+) turns · (\d+) hidden/.exec(first);
  expect(Number(m[1]) + Number(m[2])).toBe(30);
  cut(s, 20);
  s.version++;
  expect(says()[0]).toBe("25 turns · 5 hidden · 30 tool calls");
  // By other sender rules than the session's it is no number.
  budget.setHidden(s, 5, "other rules", 1);
  s.version++;
  expect(says()[0]).toBe("30 turns · 30 tool calls");
}, 30000);

test("at every width the placeholder gives way before the turns and the context, and no line is wider than its pane", () => {
  const stats = sessionStats(made(50).turns);
  const none = { tools: 0, tokens: null, cachePct: null };
  const known = { turns: 3000, hidden: 0, ...stats };
  const text = (s, w) => statusGroups(s, w).map((g) => g.text);
  const context = text(known, 900).at(-1);
  for (let w = 900; w >= 300; w--) {
    for (const s of [known, { ...known, ...none, loading: true }, { ...known, ...none }, { ...known, ...none, turns: null, loading: true }, { ...known, ...none, turns: null }]) {
      const groups = statusGroups(s, w);
      expect(statusWidth(groups)).toBeLessThanOrEqual(w);
      expect(groups.at(-1).text).toBe(context);
      expect(groups.some((g) => g.text.startsWith("3,000 turns"))).toBe(s.turns != null);
      if (s !== known) expect(groups.some((g) => FIGURE.test(g.text))).toBe(false);
      expect(groups.some((g) => g.text === STATUS_LOADING) && !s.loading).toBe(false);
    }
    // While only the end is read there is room for it at every width a pane has.
    expect(text({ ...known, ...none, turns: null, loading: true }, w)).toEqual([STATUS_LOADING, context]);
  }
  // A very long session at the width a chat opens at and in a narrow pane: a figure goes whole.
  const long = { ...known, turns: 12345, tools: 98760, tokens: 2239.8e6, cachePct: 98.8, context: 987654 };
  expect(text(long, 573)).toEqual(["12,345 turns · 98,760 tool calls", "2.2B tokens · 98.8% cache hit", "988k context"]);
  expect(text(long, 360)).toEqual(["12,345 turns · 98,760 tool calls", "988k context"]);
  for (const w of [573, 360]) expect(text({ ...long, ...none, turns: null, loading: true }, w)).toEqual([STATUS_LOADING, "988k context"]);
  expect(text({ ...known, ...none, loading: true }, 900)).toEqual(["3,000 turns", STATUS_LOADING, context]);
  const all = statusWidth(statusGroups({ ...known, ...none, loading: true }, 900));
  expect(text({ ...known, ...none, loading: true }, all - 1)).toEqual(["3,000 turns", context]);
  // The narrowest: the context alone, and with none recorded the placeholder goes too.
  expect(text({ ...known, ...none, loading: true }, 10)).toEqual([context]);
  expect(text({ ...known, ...none, context: null, turns: null, loading: true }, 10)).toEqual([]);
});

test("a turn held beside the run is counted once, as it leaves the run, as it goes, and as the run takes it back", async () => {
  const s = made(60);
  const whole = wholeLine(made(60).turns);
  const says = await lineOf(s);
  const all = s.turns.slice();
  // Three of the turns that leave the run stay beside it, as a pin's do.
  expect(budget.cutHead(s, 40, new Set([all[4], all[24], all[35]]))).toBe(40);
  expect(apartOf(s.turns).size).toBe(3);
  expect(says()).toEqual(whole);
  // One goes, and another comes from the server.
  expect(budget.dropApart(s, (t) => t === all[24])).toBe(1);
  expect(says()).toEqual(whole);
  expect(budget.putApart(s, { ...made(60).turns[14] })).toBe(true);
  expect(says()).toEqual(whole);
  // The run takes one back with the turns around it, then lets go of them again.
  expect(budget.growHead(s, made(60).turns.slice(30, 40))).toBe(10);
  expect(apartOf(s.turns).size).toBe(2);
  expect(says()).toEqual(whole);
  // Over the budget: those beside the run go first, then the run's oldest.
  expect(budget.trim(s, budget.sessionBytes(s, 1) - 1, 1)).toBe(0);
  expect(says()).toEqual(whole);
  cut(s, 10);
  expect(apartOf(s.turns)).toBeNull();
  expect(says()).toEqual(whole);
});

test("the server's sums are those of the turns before the page, for a page from anywhere in the session", async () => {
  const file = fileOf(40);
  const all = await allTurns(file);
  const srv = createServer({ hash: "sums" });
  const ask = async (f) => JSON.parse(await srv.handle({ id: 1, v: 2, op: "turns", file, harness: "claude", from: "end", ...f })).ok;
  try {
    const first = await ask({ limit: 5 });
    for (const [r, before] of [[first, 35], [await ask({ limit: 5, next: first.next }), 30], [await ask({ limit: 10, before: 21 }), 10], [await ask({ limit: 500 }), 0]]) {
      expect(r.rest.count).toBe(before);
      expect(r.rest.sums).toEqual(turnSums(all, 0, before));
    }
    expect(sumsStats(turnSums(first.turns.map(fromWire), 0, 5, first.rest.sums))).toEqual(sessionStats(all));
  } finally { srv.close(); }
  expect(capabilities().turns.rev).toBe(6);
}, 30000);

// ---- the header's tooltip ----
const tokensOf = (turns) => { const { input, output, cacheRead: r, cacheWrite: w } = turnSums(turns); return [`${fmtTokens(input + w + output)} tokens`, `(read ${fmtCount(r)} · written ${fmtCount(w)} · new input ${fmtCount(input)})`]; };
const inTip = (v, turns) => { const tip = v.bindingTip(); for (const x of tokensOf(turns)) expect(tip).toContain(x); expect(tip).not.toContain("newest"); };

test("the header's tooltip gives the tokens and the cache of the whole session, held in part or not", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(130));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(budget.droppedOf(s)).toBe(80);
  inTip(v, await allTurns(file));
  expect(await pageUntil(v, cx, () => s.turns.length === 130, () => place(v, "0:1", "0:1"))).toBe(true);
  inTip(v, await allTurns(file));
  // The memory budget lets some go of a session the pane read by itself.
  const own = made(60);
  const { v: p } = await pane(fixture("--only", "1"));
  p.sessions = [own];
  cut(own, 20);
  expect(budget.droppedOf(own)).toBeGreaterThan(20);
  inTip(p, made(60).turns);
}, 60000);

test("while the session is read the tooltip says so in place of a figure, and where the sums can't come it has neither", async () => {
  const { v } = await pane(fixture("--only", "1"));
  const s = made(30);
  v.sessions = [s];
  v.sel = null;
  const none = () => { const tip = v.bindingTip(); expect(tip).not.toMatch(/tokens|cache/); return tip; };
  // Not read to its end yet, by the pane itself.
  s.loaded = false;
  expect(none()).toContain(STATUS_LOADING);
  for (const k of ["error", "missing"]) {
    s[k] = "made up";
    expect(none()).not.toContain(STATUS_LOADING);
    s[k] = null;
  }
  // The selected turn's own cache is of that turn, and stays.
  v.sel = "0:3";
  expect(v.bindingTip()).toMatch(/Loading totals… · turn #3: cache /);
  v.sel = null;
  s.loaded = true;
  inTip(v, made(30).turns);
  // Its end alone.
  s.endTail = { size: 1 };
  expect(none()).toContain(STATUS_LOADING);
  delete s.endTail;
  // Turns before it that nobody summed.
  budget.openTail(s, 100);
  expect(none()).not.toContain(STATUS_LOADING);
  expect(none()).toMatch(/^Reading \S+ · session /);
  // An agent that records no tokens, as Cursor.
  const bare = Object.assign(newSession("made-up-bare", "/made/up/bare.jsonl"), { loaded: true });
  for (const e of [{ k: "p", o: "human", t: "prompt" }, { k: "u", id: "c1", n: "Read" }, { k: "t", t: "reply" }]) apply(bare, { ...e, ts: new Date(T0).toISOString() });
  v.sessions = [bare];
  expect(none()).not.toContain(STATUS_LOADING);
});

test("a session read again is summed on the way, a little in each draw, so the first draw after it has little left", async () => {
  const { v } = await pane(fixture("--only", "1"));
  const s = made(900);
  s.loaded = false;
  v.sessions = [s];
  v.sel = null;
  let read = 0;
  for (const t of s.turns) { const x = t.tools; Object.defineProperty(t, "tools", { configurable: true, get() { read++; return x; } }); }
  // A clock that goes on 2 ms each time it is asked: no draw may sum it all.
  const real = performance.now;
  let clock = real.call(performance);
  performance.now = () => (clock += 2);
  try {
    v.bindingTip();
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(900);
    for (let i = 0; i < 20; i++) v.bindingTip();
  } finally { performance.now = real; }
  s.loaded = true;
  s.version += 1;
  read = 0;
  inTip(v, made(900).turns);
  expect(read).toBeLessThan(5);
});

// ---- a file the pane reads by itself, read again (no session server) ----
// About 10 MB for 100 turns, so a read takes a call of 2 MiB and more after it.
const FAT = { fat: 100000 };
// What the line and the tooltip say at each call to the reader and at each pause of the read, and
// once more at its end.
async function said(v, cx, change) {
  const out = [];
  const say = () => out.push({ from: v.current().offset, turns: v.current().turns.length, line: lineIn(v, cx), tip: v.bindingTip() });
  H.extractHook = async () => { say(); return null; };
  cx.sleepHook = async () => { say(); await new Promise((r) => setTimeout(r, 0)); };
  try { change(); v.read(cx); await waitFor(() => !v.reading, 30000); } finally { H.extractHook = null; cx.sleepHook = null; }
  say();
  return out;
}
const inFull = async (v, file, x) => { expect(x.line).toEqual(wholeLine(await allTurns(file))); inTip(v, await allTurns(file)); };

for (const [what, change] of [
  ["replaced by another one", (file) => writeFileSync(file, lines(1, 100, { ...FAT, id: "00000000-0000-4000-8000-0000000000bb" }).replaceAll('"uuid":"', '"uuid":"b'))],
  ["much longer at once", (file) => appendFileSync(file, lines(61, 160, FAT))],
]) test(`a file the pane reads by itself, ${what}: no figure of the part read so far, and the whole ones at its end`, async () => {
  const file = fileOf(60, FAT);
  const { v, cx } = await pane(file);
  await settle(v);
  await inFull(v, file, { line: lineIn(v, cx) });
  const before = { line: lineIn(v, cx), tip: v.bindingTip() };
  const seen = await said(v, cx, () => change(file));
  // The first call finds the change: until then the old file's figures stand.
  const from = seen.findIndex((x) => x.line[0] !== before.line[0]);
  expect(from).toBeGreaterThan(0);
  for (const x of seen.slice(0, from)) expect(x).toMatchObject(before);
  const part = seen.slice(from, -1);
  expect(part.filter((x) => x.turns > 0).length).toBeGreaterThan(1);
  for (const x of part) {
    expect(x.line).toEqual([STATUS_LOADING]);
    expect(x.tip).toContain(STATUS_LOADING);
    expect(x.tip).not.toContain(" tokens");
  }
  expect(v.current().turns.length).toBeGreaterThanOrEqual(100);
  await inFull(v, file, seen.at(-1));
}, 60000);

test("with the status line off, the tooltip sums a session on the way while it is read again", async () => {
  const { v } = await pane(fixture("--only", "1"));
  const s = made(900);
  s.behind = true;
  v.sessions = [s];
  v.sel = null;
  v.prefs = { ...v.prefs, statusLine: false };
  let read = 0;
  for (const t of s.turns) { const x = t.tools; Object.defineProperty(t, "tools", { configurable: true, get() { read++; return x; } }); }
  expect(v.bindingTip()).toContain(STATUS_LOADING);
  for (let i = 0; i < 20; i++) v.bindingTip();
  expect(read).toBeGreaterThan(0);
  s.behind = false;
  s.version += 1;
  read = 0;
  inTip(v, made(900).turns);
  expect(read).toBeLessThan(5);
});

test("a read of the rest that fails leaves no figure and no placeholder, and the figures are back once it is read", async () => {
  const file = fileOf(60, FAT);
  const { v, cx } = await pane(file);
  await settle(v);
  const size = v.current().offset;
  appendFileSync(file, lines(61, 160, FAT));
  H.extractHook = async (args) => (Number(args[2]) > size ? { code: 1, stdout: "", stderr: "made up" } : null);
  v.read(cx);
  await waitFor(() => !v.reading, 30000);
  H.extractHook = null;
  expect(v.current().error).toContain("made up");
  expect(v.current().turns.length).toBeGreaterThan(60);
  expect(lineIn(v, cx)).toEqual([]);
  expect(v.bindingTip()).not.toMatch(/Loading totals| tokens/);
  v.read(cx);
  await waitFor(() => !v.reading, 30000);
  await inFull(v, file, { line: lineIn(v, cx) });
}, 60000);

test("a few new turns, and a last line still being written, never put the placeholder there", async () => {
  const file = fileOf(60, FAT);
  const { v, cx } = await pane(file);
  await settle(v);
  const more = lines(61, 62);
  const seen = await said(v, cx, () => appendFileSync(file, `${more}${more.slice(0, 40)}`));
  for (const x of seen) expect(x.line).not.toContain(STATUS_LOADING);
  expect(seen.at(-1)).toMatchObject({ turns: 62, line: wholeLine(v.current().turns) });
}, 60000);

test("a file that goes missing in the middle of the read has no figure and no placeholder until it is back", async () => {
  const file = fileOf(60, FAT);
  const { v, cx } = await pane(file);
  await settle(v);
  const size = v.current().offset;
  appendFileSync(file, lines(61, 160, FAT));
  H.extractHook = async (args) => { if (Number(args[2]) > size) { H.extractHook = null; renameSync(file, `${file}.gone`); } return null; };
  v.read(cx);
  await waitFor(() => !v.reading, 30000);
  expect(v.current().missing).toBe(true);
  expect(lineIn(v, cx)).toEqual([]);
  expect(v.bindingTip()).not.toMatch(/Loading totals| tokens/);
  renameSync(`${file}.gone`, file);
  v.read(cx);
  await waitFor(() => !v.reading, 30000);
  await inFull(v, file, { line: lineIn(v, cx) });
}, 60000);

test("a last line of over 2 MiB still being written puts the placeholder there in no read of it", async () => {
  const file = fileOf(5);
  const { v, cx } = await pane(file);
  await settle(v);
  appendFileSync(file, lines(6, 6, { fat: 3e6 }).slice(0, 2.6e6));
  await said(v, cx, () => {});
  v.current().behind = false;
  // Nothing new came since: every read from here on finds no whole line.
  const marks = [];
  let behind = false;
  Object.defineProperty(v.current(), "behind", { configurable: true, enumerable: true, get: () => behind, set: (x) => { marks.push(x); behind = x; } });
  await said(v, cx, () => {});
  expect(marks).not.toContain(true);
}, 60000);

// Two panes on one session: one reads it, and closes at a given moment of the read.
function second(file) {
  H.state = { terminals: [{ address: "t4", status: "idle", name: "claude" }], panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }], props: { terminal: "t4", transcript: file }, shared: H.state?.shared ?? {} };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx };
}
for (const [what, late] of [["after the last call", false], ["in the middle, the other one opened during the read", true]]) {
  test(`the pane that reads a much longer file closes ${what}: the other one reads on, and its figures come`, async () => {
    const file = fileOf(60, FAT);
    const a = second(file);
    await settle(a.v);
    let b = late ? null : second(file);
    if (b) await settle(b.v);
    const s = a.v.current();
    let open;
    const gate = new Promise((r) => { open = r; });
    let held = false;
    let calls = 0;
    if (late) H.extractHook = async () => { if (++calls === 3) { held = true; await gate; } return null; };
    else a.cx.sleepHook = async () => { if (s.behind && s.offset >= s.size && !s.partial) { held = true; await gate; } else await new Promise((r) => setTimeout(r, 0)); };
    appendFileSync(file, lines(61, 160, FAT));
    a.v.read(a.cx);
    b?.v.read(b.cx);
    await waitFor(() => held, 20000);
    if (late) { b = second(file); await waitFor(() => b.v.current() === s, 5000); }
    expect(b.v.current()).toBe(s);
    expect(lineIn(b.v)).toEqual([STATUS_LOADING]);
    a.v.close();
    H.extractHook = null;
    for (let i = 0; i < 200 && (s.behind || b.v.reading); i++) {
      for (const x of b.cx.everies) if (x.ms === 1000) x.fn(b.cx);
      await new Promise((r) => setTimeout(r, 50));
    }
    open();
    await inFull(b.v, file, { line: lineIn(b.v) });
    b.v.close();
  }, 60000);
}

test("an OpenCode session of many new turns at once: its sizes count turns, and no figure of a part shows", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "threads-status-oc-")), "opencode.db");
  const sid = "ses_000000000000000000000001";
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/w/shop', 'Made up', 1000, 9000, null)", [sid]);
  const put = (id, ms, text, data) => {
    db.run("insert into message values (?, ?, ?, ?)", [id, sid, ms, JSON.stringify({ time: { created: ms, completed: ms + 1000 }, ...data })]);
    db.run("insert into part values (?, ?, ?, ?)", [`p${id}`, id, sid, JSON.stringify({ type: "text", text })]);
  };
  const turns = (from, to) => {
    for (let k = from; k <= to; k++) {
      const n = String(k).padStart(5, "0");
      put(`a${n}`, T0 + k * 10000, `prompt ${k}`, { role: "user" });
      put(`b${n}`, T0 + k * 10000 + 2000, `reply ${k}`, { role: "assistant", parentID: `a${n}`, modelID: "stub", finish: "stop", tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 900, write: 0 } } });
    }
  };
  turns(1, 5);
  const { v, cx } = second(`${path}#${sid}`);
  await settle(v);
  expect(lineIn(v)[0]).toBe("5 turns");
  const seen = await said(v, cx, () => turns(6, 105));
  expect(new Set(seen.map((x) => x.line[0]))).toEqual(new Set([STATUS_LOADING, "105 turns"]));
  // A few more, and then none, never put it there.
  for (const to of [108, 108]) {
    const few = await said(v, cx, () => turns(v.current().turns.length + 1, to));
    expect(few.map((x) => x.line[0])).not.toContain(STATUS_LOADING);
  }
  db.close();
  v.close();
}, 60000);
