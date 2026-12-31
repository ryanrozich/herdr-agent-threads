// bun test: what a window holds once its memory guard trims (budget.js). The guard lets go of a
// followed session's oldest turns when the mod's own estimate reaches its limit. These tests
// follow sessions through many trims and hold that the estimate, what the panes' fields reach
// and the heap's objects are no larger in the later trims than in the earlier ones: one Chat,
// several panes on two sessions at once, and long turns of many calls and long replies.
//
// The window is filled by a stand-in entry (phantom) that leaves ROOM for the real panes, so a
// trim comes every few hundred turns and not every few thousand. The same runs at the real
// limit, and in a real Herdr, were made by hand: their numbers are in the pull request.
//
// Also here: the settings card's read-only memory line (budget.js memoryLine).
import { afterEach, test, expect } from "bun:test";
import { heapStats } from "bun:jsc";
import { BUDGET, memoryLine, tailOf, trim, measure, windowBytes, windowState } from "../mods/agent-threads/budget.js";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { H, closed, editors, fixture, heldClock, makeCx, mdSources, overlays, pane, rec, scrollHandles, settle, setup, theme, Threads, views } from "./render-harness.js";

setup();
afterEach(() => { H.listWindow = null; });

const MiB = 1024 * 1024;
const ROOM = 6 * MiB;
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const LONG = "The cart page keeps its total when a line is removed, and the test for it reads the same total twice. ".repeat(40);
// One turn's events: a prompt, tool calls with their input and the first line of their result,
// a subagent launched and ended, a token count and a reply. long: 24 calls and replies of 4 KB.
function turnEvents(i, long = false) {
  const ev = [{ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1} about the cart page` }];
  const calls = long ? 24 : 2;
  for (let c = 0; c < calls; c++) {
    const id = `toolu_${i}_${c}`;
    ev.push({ k: "u", n: c % 2 ? "Read" : "Bash", id, ts: ts(i), in: `bun test test/cart-${i}-${c}.test.js --timeout 20000` });
    ev.push({ k: "x", id, ts: ts(i), f: false, o: `ok ${i} ${c} `.padEnd(80, "o") });
    if (long && c % 6 === 5) ev.push({ k: "t", ts: ts(i), t: `step ${c} of ${i}: ${LONG.slice(0, 1500)}` });
  }
  ev.push({ k: "u", n: "Agent", id: `toolu_${i}_agent`, ts: ts(i), in: `look at the cart test ${i}` });
  ev.push({ k: "r", id: `toolu_${i}_agent`, a: `agent-${i}`, st: "async_launched" });
  ev.push({ k: "n", a: `agent-${i}`, st: "completed", ms: 1200, tok: 900 });
  ev.push({ k: "m", id: `msg_${i}`, ts: ts(i), m: "claude-fable-5", u: { input_tokens: 10 + i, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 10 } });
  ev.push({ k: "t", ts: ts(i), t: `reply ${i + 1}\n\n\`\`\`js\nconst a = ${i};\n\`\`\`\n\nSee ACME-${i}.\n\na | b\n---|---\n1 | 2\n${long ? LONG : ""}` });
  ev.push({ k: "d", ts: ts(i), ms: 1000 });
  return ev;
}
// The extractor's answers for made-up sessions: sizes[file] turns of 1,000 bytes each.
const PER = 1000;
function fakeReader(sizes, long) {
  H.extractHook = async (args) => {
    const n = sizes[args[1]];
    if (n == null) return null;
    const off = Number(args[2]);
    const a = Math.floor(off / PER);
    const b = Math.min(n, Math.floor((off + Number(args[3])) / PER));
    const lines = [{ k: "file", size: n * PER }, { k: "chunk", used: Math.max(0, b - a) * PER }];
    for (let i = a; i < b; i++) lines.push(...turnEvents(i, long));
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
}
function openPane(file, term, props = {}) {
  H.state = {
    terminals: [{ address: term, status: "idle", name: "claude" }],
    panes: [{ pane: `p-${term}`, tab: "A", terminal: term, program: { key: "claude", name: "Claude Code" } }, { pane: `q-${term}`, tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: term, transcript: file, ...props }, shared: H.state.shared ?? {},
  };
  const v = new Threads();
  const cx = makeCx();
  v.init(H.state.props, cx);
  v.width = 900;
  v.listH = 600;
  return { v, cx, file };
}
// The weight of everything the pane's fields reach (an object 8, a number 1, a string 8 and 1
// for every 8 characters), as test/memory-steady.test.js counts it. One seen set for a window's
// panes, so a session two panes share is counted once.
function weight(panes) {
  const seen = new Set();
  let n = 0;
  const stack = panes.map((p) => p.v);
  while (stack.length) {
    const o = stack.pop();
    if (o === null) continue;
    const t = typeof o;
    if (t === "string") { n += 8 + (o.length >> 3); continue; }
    if (t === "number" || t === "bigint") { n++; continue; }
    if ((t !== "object" && t !== "function") || seen.has(o)) continue;
    seen.add(o);
    n += 8;
    if (o instanceof Map) for (const [k, val] of o) stack.push(k, val);
    else if (o instanceof Set) for (const k of o) stack.push(k);
    else if (ArrayBuffer.isView(o)) n += o.length;
    else if (Array.isArray(o)) for (let i = 0; i < o.length; i++) stack.push(o[i]);
    else if (t === "object") for (const k of Object.keys(o)) stack.push(o[k]);
  }
  return n;
}
const ENGINE = /CodeBlock|Executable|Structure|Watchpoint|SymbolTable|Scope|Environment/;
function heapObjects() {
  Bun.gc(true);
  Bun.gc(true);
  const t = heapStats().objectTypeCounts;
  return Object.keys(t).filter((k) => !ENGINE.test(k)).reduce((n, k) => n + t[k], 0);
}
const frames = (p) => heldClock(() => { for (let k = 0; k < 60; k++) { p.v.render(p.cx); p.cx.flush(400); if (!p.v.rowJob && !p.v.staleRows?.length && !(p.v.shapeLeft > 0)) break; } });
// A reader's use of a Chat between two chunks: a turn opened and closed, and two steps. No
// search: a search leaves its own row list held until the next one, which
// test/memory-steady.test.js covers, and where that stands says nothing of a trim.
const use = (p, i) => heldClock(() => {
  const { v, cx } = p;
  if (v.view === "pinned" || v.view === "trajectory") return;
  const keys = v.turnKeys(v.rows());
  const k = keys[keys.length - 2 - (i % 20)];
  if (!k) return;
  v.toggle(k, cx); cx.flush(400); v.render(cx);
  v.toggle(k, cx); cx.flush(400); v.render(cx);
  for (const c of ["prev", "latest"]) { v.command(c, cx); v.render(cx); cx.flush(400); }
});
// Two memos fill with use to 4,000 entries and then empty themselves (the probe's tries and the
// Markdown heights; test/memory-steady.test.js holds that). Emptied before each reading, so
// where they stand in their own cycle is not read as a trim's doing.
const emptyMemos = (p) => { p.v.probeTries?.clear?.(); p.v.mdHeights?.map?.clear?.(); };

// Opens the panes made by open(), fills the window to leave ROOM, then feeds each session
// `step` turns at a time and reads, draws and uses every pane, `steps` times. Returns what was
// read after each step: the estimate, the weight, the heap's objects, the turns let go so far
// (all sessions) and the subagent records the sessions keep.
async function follow({ open, files, step, steps, long = false }) {
  const sizes = Object.fromEntries(files.map((f) => [f, 1]));
  fakeReader(sizes, long);
  const panes = open();
  for (const p of panes) await settle(p.v, 4000);
  windowState().panes.add({ gen: null, ref: null, kind: "chat", bytes: BUDGET - windowBytes() - ROOM, pane: null, beat: Date.now() });
  const sessions = () => [...new Set(panes.map((p) => p.v.current()))];
  const out = [];
  for (let i = 1; i <= steps; i++) {
    for (const [j, f] of files.entries()) sizes[f] += Math.round(step * (j ? 0.6 : 1));
    for (const p of panes) p.v.read(p.cx);
    for (const p of panes) await settle(p.v, 4000);
    for (const p of panes) {
      frames(p);
      for (const e of p.cx.everies) e.fn(p.cx);
      p.cx.flush(1e9);
      frames(p);
      use(p, i);
      frames(p);
      p.cx.pending = [];
      emptyMemos(p);
    }
    // What the harness itself keeps of what a pane drew is not the pane's.
    H.log = [];
    for (const l of [mdSources, overlays, closed, views, editors, scrollHandles]) l.length = 0;
    // One turn of the event loop before the reading. Turns a trim let go of can still be named
    // by work the loop has queued and not run (seen: the turns of up to 14 steps in a row, 14,000
    // to 29,000 objects, none of them reachable from a pane, all gone after one setImmediate;
    // a microtask or a 0 ms timer did not free them, nor did collecting twice more). Read then,
    // they made one run in ten fail the objects bound below. The loop runs them here, so the
    // collection in heapObjects() takes what a trim let go of.
    await new Promise((r) => setImmediate(r));
    const objects = heapObjects();
    out.push({
      est: windowBytes(), weight: weight(panes), objects,
      dropped: sessions().reduce((n, s) => { const t = tailOf(s); return n + (t ? t.of - t.shown : 0); }, 0),
      turns: sessions().reduce((n, s) => n + s.turns.length, 0),
      agents: sessions().reduce((n, s) => n + (s.agents?.size ?? 0) + (s.agentIds?.size ?? 0), 0),
    });
  }
  return out;
}
// The samples from the trim numbered `from` up to the one numbered `to` (the first trim is 1).
function trims(samples) {
  const at = [];
  for (let i = 1; i < samples.length; i++) if (samples[i].dropped !== samples[i - 1].dropped) at.push(i);
  return { count: at.length, span: (from, to) => samples.slice(at[from - 1], to <= at.length ? at[to - 1] : samples.length) };
}
const most = (list, k) => list.reduce((n, x) => Math.max(n, x[k]), 0);
// The later half of the trims holds no more than the earlier half: the first trim is left out,
// since the rows after it are the first ones built from a cut session.
function level(samples, least) {
  const t = trims(samples);
  expect(t.count).toBeGreaterThanOrEqual(least);
  for (const x of samples) expect(x.est).toBeLessThanOrEqual(BUDGET);
  const mid = 1 + Math.ceil(t.count / 2);
  const early = t.span(2, mid);
  const late = t.span(mid, t.count + 1);
  expect(early.length).toBeGreaterThan(2);
  expect(late.length).toBeGreaterThan(2);
  // 2% over is the turns' own spread: a sample falls where its trim left the session.
  expect(most(late, "est")).toBeLessThanOrEqual(most(early, "est") * 1.02);
  expect(most(late, "weight")).toBeLessThanOrEqual(most(early, "weight") * 1.02);
  // The heap's count is not the panes' alone: the engine makes some thousand objects of its own
  // at a moment that moves from run to run (seen: 1,300 in one run of five, 4% of the heap here),
  // so it is held to 10%. The two readings above are exact and carry the 2% bound. Each
  // reading is taken after a turn of the event loop (follow), or queued work holds turns in it.
  expect(most(late, "objects")).toBeLessThanOrEqual(most(early, "objects") * 1.1);
  // One record under its call and one under its agent for each turn still held, and no more.
  expect(most(late, "agents")).toBeLessThanOrEqual(most(early, "agents") * 1.02);
  for (const x of samples) expect(x.agents).toBeLessThanOrEqual(2 * x.turns);
  return t;
}

test("a Chat that follows a session through ten trims holds no more in the last five than in the five before", async () => {
  const f = fixture("--only", "1");
  const samples = await follow({ open: () => [openPane(f, "t1")], files: [f], step: 40, steps: 70 });
  level(samples, 10);
}, 240000);

test("three Chats, a Trajectory and a Pinned pane on three sessions that grow at once level off together", async () => {
  const [f1, f2, f3] = [fixture("--only", "1"), fixture("--only", "2"), fixture("--only", "3")];
  const open = () => [openPane(f1, "t1"), openPane(f2, "t2"), openPane(f3, "t3"), openPane(f1, "t1", { view: "trajectory" }), openPane(f2, "t2", { view: "pinned" })];
  const samples = await follow({ open, files: [f1, f2, f3], step: 24, steps: 60 });
  level(samples, 8);
}, 240000);

test("long turns of 24 calls and four long replies level off as short ones do", async () => {
  const f = fixture("--only", "1");
  const samples = await follow({ open: () => [openPane(f, "t1")], files: [f], step: 8, steps: 70, long: true });
  level(samples, 8);
}, 240000);

test("a trim lets go of the subagent records of the turns that went, and keeps the others", () => {
  const s = newSession("00000000-0000-4000-8000-00000000000b", "/tmp/threads-demo/f.jsonl");
  for (let i = 0; i < 40; i++) for (const e of turnEvents(i)) apply(s, e);
  // A notification no launch named (a background command's) is kept apart from any turn.
  apply(s, { k: "n", a: "watch-1", st: "completed" });
  expect(s.agents.size).toBe(40);
  expect(s.agentIds.size).toBe(41);
  const before = s.agentIds;
  const m = measure(s);
  const k = trim(s, Math.floor((m.text + 4 * m.fixed) / 4), 4);
  expect(k).toBeGreaterThan(20);
  expect(s.turns.length).toBe(40 - k);
  expect([...s.agents.keys()]).toEqual(s.turns.map((_, j) => `toolu_${k + j}_agent`));
  expect([...s.agentIds.keys()]).toEqual([...s.turns.map((_, j) => `agent-${k + j}`), "watch-1"]);
  // A new map, so a lookup kept by the map itself (core/trajectory.js) is made again.
  expect(s.agentIds).not.toBe(before);
  // A kept turn's subagent is still found by its call, with its state.
  expect(s.agents.get(`toolu_${k}_agent`)).toMatchObject({ st: "completed", ms: 1200, tok: 900 });
});

// A session of n short turns, each with one settled subagent, cut to about its newest quarter.
function cut(s) { const m = measure(s); return trim(s, Math.floor((m.text + 4 * m.fixed) / 4), 4); }
function launched(n, each = () => {}) {
  const s = newSession("00000000-0000-4000-8000-00000000000b", "/tmp/threads-demo/f.jsonl");
  for (let i = 0; i < n; i++) { for (const e of turnEvents(i)) apply(s, e); each(s, i); }
  return s;
}

test("a subagent sent on from a later turn keeps its record when the turn that launched it goes", () => {
  // The turn numbered 2 launches agent-shared, and the newest turn sends it on with another call.
  const s = launched(40, (s, i) => {
    if (i !== 1 && i !== 39) return;
    apply(s, { k: "u", n: "Agent", id: `toolu_${i}_again`, ts: ts(i), in: "go on with the cart test" });
    apply(s, { k: "r", id: `toolu_${i}_again`, a: "agent-shared", st: "async_launched" });
  });
  expect(s.agents.get("toolu_39_again")).not.toBe(s.agents.get("toolu_1_again"));
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agents.has("toolu_1_again")).toBe(false);
  // Its notification still reaches the record the kept turn's row reads.
  expect(s.agentIds.get("agent-shared")).toBe(s.agents.get("toolu_39_again"));
  apply(s, { k: "n", a: "agent-shared", st: "completed", ms: 900, tok: 70 });
  expect(s.agents.get("toolu_39_again")).toMatchObject({ st: "completed", ms: 900, tok: 70 });
});

test("a subagent still running when its turn goes is known when it ends, and its record goes at the next trim", () => {
  // The turn numbered 3 launches a subagent that does not end for a long while.
  const s = launched(40, (s, i) => {
    if (i !== 2) return;
    apply(s, { k: "u", n: "Agent", id: "toolu_slow", ts: ts(i), in: "watch the cart test" });
    apply(s, { k: "r", id: "toolu_slow", a: "agent-slow", st: "async_launched" });
  });
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agents.has("toolu_slow")).toBe(false);
  expect(s.agentIds.get("agent-slow")).toMatchObject({ st: "running", id: "toolu_slow" });
  // A row is open when the subagent ends: its notification is the subagent's, not one more
  // background update of that row (turns.js noteAt), as it was before the trim.
  apply(s, { k: "p", o: "human", ts: ts(41), t: "and the checkout page" });
  apply(s, { k: "n", a: "agent-slow", st: "completed", ms: 5000, tok: 10 });
  apply(s, { k: "p", o: "task-notification", ts: ts(41), t: "agent-slow is back" });
  expect(s.turns.at(-1).followups).toBe(0);
  // Ended, and no turn held names it: the next trim lets it go.
  for (let i = 41; i < 80; i++) for (const e of turnEvents(i)) apply(s, e);
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agentIds.has("agent-slow")).toBe(false);
});

test("subagents that end after their turns went end by the name of their call, and the next trim lets them go", () => {
  const s = launched(40, (s, i) => {
    if (i >= 10) return;
    apply(s, { k: "u", n: "Agent", id: `toolu_slow_${i}`, ts: ts(i), in: "watch the cart test" });
    apply(s, { k: "r", id: `toolu_slow_${i}`, a: `agent-slow-${i}`, st: "async_launched" });
  });
  const slow = () => [...s.agentIds].filter(([k]) => k.startsWith("agent-slow-")).map(([, a]) => a.st);
  expect(cut(s)).toBeGreaterThan(20);
  expect([s.agents.has("toolu_slow_3"), slow()]).toEqual([false, Array(10).fill("running")]);
  for (let i = 0; i < 10; i++) apply(s, { k: "n", a: `agent-slow-${i}`, st: "completed", ms: 5000, tok: 10, c: `toolu_slow_${i}` });
  expect(slow()).toEqual(Array(10).fill("completed"));
  for (let i = 41; i < 80; i++) for (const e of turnEvents(i)) apply(s, e);
  expect(cut(s)).toBeGreaterThan(20);
  expect(slow()).toEqual([]);
});

test("a subagent that ended after its turn went is let go by a trim of turns that launched nothing", () => {
  const plain = (s, i) => { for (const e of turnEvents(i)) if (e.k !== "r" && e.k !== "n" && e.n !== "Agent") apply(s, e); };
  const s = newSession("00000000-0000-4000-8000-00000000000b", "/tmp/threads-demo/f.jsonl");
  apply(s, { k: "p", o: "human", ts: ts(0), t: "watch the cart test" });
  apply(s, { k: "u", n: "Agent", id: "toolu_slow", ts: ts(0), in: "watch the cart test" });
  apply(s, { k: "r", id: "toolu_slow", a: "agent-slow", st: "async_launched" });
  apply(s, { k: "d", ts: ts(0), ms: 1000 });
  for (let i = 1; i < 40; i++) plain(s, i);
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agents.size).toBe(0);
  expect(s.agentIds.get("agent-slow")).toMatchObject({ st: "running" });
  apply(s, { k: "n", a: "agent-slow", st: "completed" });
  for (let i = 40; i < 80; i++) plain(s, i);
  // No call record is left to drop, and the ended subagent's own record still goes.
  const before = s.agentIds;
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agentIds.size).toBe(0);
  expect(s.agentIds).not.toBe(before);
  // A trim that drops no record leaves the map as it is.
  apply(s, { k: "n", a: "watch-1", st: "completed" });
  for (let i = 80; i < 120; i++) plain(s, i);
  const kept = s.agentIds;
  expect(cut(s)).toBeGreaterThan(20);
  expect(s.agentIds).toBe(kept);
  expect([...s.agentIds.keys()]).toEqual(["watch-1"]);
});

test("a trim keeps no record that no held turn names, and only the newest of those still running", () => {
  // Launches no step lists (a wake-up's calls are counted, not kept): 300 ended and 300 running.
  const s = launched(40, (s, i) => {
    if (i !== 0) return;
    for (let j = 0; j < 300; j++) {
      apply(s, { k: "r", id: `toolu_done_${j}`, a: `agent-done-${j}`, st: "completed" });
      apply(s, { k: "r", id: `toolu_run_${j}`, a: `agent-run-${j}`, st: "async_launched" });
    }
  });
  expect(s.agents.size).toBe(640);
  const k = cut(s);
  expect(s.agents.size).toBe(40 - k);
  const kept = [...s.agentIds.keys()];
  expect(kept.some((a) => a.startsWith("agent-done-"))).toBe(false);
  const running = kept.filter((a) => a.startsWith("agent-run-"));
  expect(running.length).toBe(200);
  expect(running.at(-1)).toBe("agent-run-299");
  expect(kept.length).toBe(40 - k + 200);
});

// ---- the settings card's memory line ------------------------------------------------------------

const cardOf = (v) => { H.rec = []; v.settingsCard(theme); const c = rec; H.rec = null; return c; };
const own = (c, id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); if (at < 0) return null; let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
const strs = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("the memory line says the estimate beside the limit in MiB, and nothing for an estimate that is not known", () => {
  expect(memoryLine(19.34 * MiB).text).toBe("Memory: about 19 of 144 MiB");
  expect(memoryLine(3.26 * MiB).text).toBe("Memory: about 3.3 of 144 MiB");
  expect(memoryLine(2000).text).toBe("Memory: about 0.1 of 144 MiB");
  expect(memoryLine(BUDGET).text).toBe("Memory: about 144 of 144 MiB");
  expect(memoryLine(19 * MiB).tip).toContain("Past 144 MiB a session keeps only its newest turns.");
  for (const x of [0, -1, Number.NaN, Infinity, null, undefined, "12"]) expect(memoryLine(x)).toBeNull();
});

test("the settings card shows the window's estimate under Reset, as a plain line that is no control", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.action("settings", cx);
  const c = cardOf(v);
  const line = own(c, "th-set-memory");
  expect(line).not.toBeNull();
  expect(strs(line)).toEqual([memoryLine(windowBytes()).text]);
  expect(strs(line)[0]).toMatch(/^Memory: about [\d.]+ of 144 MiB$/);
  expect(line.some((e) => e[0] === "tooltip" && String(e[1]).includes("the mod's own estimate"))).toBe(true);
  expect(line.some((e) => e[0] === "on_click" || e[0] === "cursor_pointer")).toBe(false);
  const ids = c.filter((e) => e[0] === "id").map((e) => e[1]);
  expect(ids.indexOf("th-set-memory")).toBeGreaterThan(ids.indexOf("th-set-reset"));
  expect(v.cardStops.some((s) => s.id === "th-set-memory")).toBe(false);
  // The whole window's: another pane's share shows in this pane's card.
  const other = { gen: null, ref: null, kind: "chat", bytes: 50 * MiB, pane: null, beat: Date.now() };
  windowState().panes.add(other);
  expect(strs(own(cardOf(v), "th-set-memory"))[0]).toBe(memoryLine(windowBytes()).text);
  expect(windowBytes()).toBeGreaterThan(50 * MiB);
  windowState().panes.delete(other);
});

test("with no estimate the card has no memory line and is otherwise what it was", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.action("settings", cx);
  const drawn = (c) => JSON.stringify(c, (_k, x) => (typeof x === "function" ? "fn" : x));
  const withLine = cardOf(v);
  // A pane outside the window's registry has no estimate.
  const mem = v.mem;
  v.mem = null;
  const without = cardOf(v);
  v.mem = mem;
  expect(own(without, "th-set-memory")).toBeNull();
  expect(strs(without).some((x) => x.startsWith("Memory"))).toBe(false);
  // Everything else on the card is the same: the line's own calls are all that differ.
  const at = withLine.findIndex((e) => e[0] === "id" && e[1] === "th-set-memory");
  expect(at).toBeGreaterThan(0);
  const ids = (c) => c.filter((e) => e[0] === "id" && e[1] !== "th-set-memory").map((e) => e[1]);
  expect(ids(without)).toEqual(ids(withLine));
  expect(strs(without)).toEqual(strs(withLine).filter((x) => !x.startsWith("Memory: about")));
  expect(drawn(without).length).toBeLessThan(drawn(withLine).length);
  // An estimate of nothing (no session measured yet) shows no line either.
  const all = [...windowState().panes];
  windowState().panes.clear();
  windowState().shared?.clear();
  expect(windowBytes()).toBe(0);
  expect(own(cardOf(v), "th-set-memory")).toBeNull();
  for (const e of all) windowState().panes.add(e);
});
