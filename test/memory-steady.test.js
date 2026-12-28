// bun test: a pane that is used and not fed keeps what it holds. A reader who searches, opens
// and closes turns, scrolls, re-wraps, goes to the Trajectory and steps through a session that
// does not change must leave the pane holding what it held before: a map keyed by turn that is
// never pruned, a memo that only grows, a list a number is pushed onto each draw or a text
// that is appended to would show here as a pane that holds more after every round.
//
// What is counted (census): everything the pane's own fields and the window's registry reach,
// by weight (an object 8, a number 1, a string 8 and 1 more for every 8 characters), the timers
// the pane has asked for and the tasks it started that have not ended. The pane's repeating
// timers run once a round.
//
// What is not counted: a module-level map and what a closure holds are not reachable from the
// pane's fields. For those the first test also reads the heap's object count after a full
// collection, with room for the collector's own noise, so of those it sees only a leak of ten
// objects a round or more. Only the Chat and the Trajectory shown in the Chat's pane are used:
// not the Pinned pane, the Trajectory's own pane, the server link, a reload or a session that
// grows until the window's guard trims it.
import { afterEach, test, expect } from "bun:test";
import { heapStats } from "bun:jsc";
import { H, closed, editors, heldClock, mdSources, overlays, scripted, scrollHandles, setup, views } from "./render-harness.js";

setup();
// The 30-row list window a test here sets must not reach a test in another file.
afterEach(() => { H.listWindow = null; });

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1} about the cart page` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}\n\n\`\`\`js\nconst a = ${i};\n\`\`\`\n\nSee ACME-${i}.\n\na | b\n---|---\n1 | 2\n` },
  { k: "d", ts: ts(i), ms: 1000 },
];

// The weight of what each field of the pane reaches, and of what the window's registry reaches
// past it. A value two fields share is counted for the first, the sessions first.
function census(v, cx, tasks) {
  const seen = new Set();
  const walk = (x) => {
    let n = 0;
    const stack = [x];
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
  };
  const out = {};
  for (const k of ["sessions", ...Object.keys(v).filter((k) => k !== "sessions")]) out[k] = walk(v[k]);
  // The registry by its own fields, so a failure names the one that grew.
  const reg = globalThis.__agentThreadsWindow ?? {};
  // A map or a set with nothing in it counts as nothing: the registry makes some of them the
  // first time they are asked for (waits, by a timer), which can fall between two counts.
  const empty = (x) => (x instanceof Map || x instanceof Set) && x.size === 0;
  for (const k of Object.keys(reg)) out[`(the window's registry) ${k}`] = empty(reg[k]) ? 0 : walk(reg[k]);
  out["(timers asked for)"] = cx.timers.length;
  out["(repeating timers)"] = cx.everies.length;
  out["(tasks under way)"] = tasks.n;
  return out;
}
const grown = (a, b) => Object.keys(b).filter((k) => b[k] > (a[k] ?? 0)).map((k) => `${k}: ${a[k] ?? 0} -> ${b[k]}`);
// The heap's objects after a full collection, without the engine's own (compiled code and
// object shapes, which come and go as it compiles).
const ENGINE = /CodeBlock|Executable|Structure|Watchpoint|SymbolTable|Scope|Environment/;
function heapObjects() {
  Bun.gc(true);
  Bun.gc(true);
  const t = heapStats().objectTypeCounts;
  return Object.keys(t).filter((k) => !ENGINE.test(k)).reduce((n, k) => n + t[k], 0);
}
const tick = () => new Promise((done) => setTimeout(done, 0));

async function usedPane({ varied = false } = {}) {
  const ev = [];
  for (let i = 0; i < 120; i++) ev.push(...turnOf(i));
  const { v, cx, s } = await scripted(ev);
  v.debug = false;
  v.width = 900;
  v.listH = 600;
  // The tasks the pane starts from here on that have not ended.
  const tasks = { n: 0 };
  const spawn = cx.spawn;
  cx.spawn = (fn) => { tasks.n++; const p = spawn(fn); Promise.resolve(p).catch(() => {}).finally(() => { tasks.n--; }); return p; };
  // Frames until the rows are built and shaped, with the timers a frame asks for run between.
  const frames = () => { for (let k = 0; k < 40; k++) { v.render(cx); cx.flush(400); if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0)) break; } };
  // Herdr's list draws 30 rows from a: the end of the list by default.
  const win = (a) => { H.listWindow = (n) => ({ start: Math.max(0, Math.min(n - 30, a)), end: Math.max(0, Math.min(n, a + 30)) }); };
  // One round of a reader's use, with the clock held: the search and the row work are cut by
  // the clock, and a stall would leave them at another step from one census to the next.
  // Every round does the same over the same 20 turns, so the second pass over them finds
  // everything a first pass makes. vary: a search text and a pane width no round had before.
  // Says whether the Trajectory showed and whether the Chat was back after it.
  const round = (i, vary = varied) => heldClock(() => {
    const keys = v.turnKeys(v.rows());
    const k = keys[keys.length - 2 - (i % 20)];
    v.setQuery(vary ? `prompt ${1000 + i}` : i % 2 ? "cart" : `prompt ${i % 20}`, cx); frames();
    v.setQuery("", cx); frames();
    v.toggle(k, cx); cx.flush(400); frames();
    v.toggle(k, cx); cx.flush(400); frames();
    win((i % 20) * 11); frames();
    win(1e9); frames();
    if (vary || i % 10 === 0) { v.width = vary ? 500 + ((i * 7) % 400) : 700 + (i % 20) * 10; v.paneW = v.width - 2; frames(); }
    for (const c of ["next", "prev", "latest", "first", "open", "open"]) { v.command(c, cx); frames(); }
    // The Trajectory in the Chat's own pane, as y shows it in a pane too narrow to split (at
    // this width y would ask Herdr for a second pane, which the harness does not make), its
    // timeline and its detail, and y back to the Chat.
    v.enterTraj(); frames();
    const traj = v.traj === true;
    for (const c of ["timeline", "next", "next", "open", "prev", "latest", "first", "open", "timeline", "deeper", "shallower"]) { v.command(c, cx); frames(); }
    v.command("trajectory", cx); frames();
    // Herdr runs the pane's repeating timers, and every timer it asked for comes due.
    for (const e of cx.everies) e.fn(cx);
    cx.flush(1e9);
    frames();
    // What the harness itself keeps of what a pane drew and started is not the pane's.
    cx.pending = [];
    H.log = [];
    // (keyBinds is left alone: it is filled once for the whole run and another file reads it.)
    for (const l of [mdSources, overlays, closed, views, editors, scrollHandles]) l.length = 0;
    return { traj, back: v.traj !== true };
  });
  win(1e9);
  heldClock(frames);
  return { v, cx, s, round, tasks };
}

test("a pane used for 140 rounds on a session that does not change holds what it held after the first 60", async () => {
  const { v, cx, s, round, tasks } = await usedPane();
  // The rounds in which the Trajectory showed and the Chat was back after it.
  let went = 0;
  const rounds = async (from, to) => { for (let i = from; i < to; i++) { const r = round(i); if (r.traj && r.back) went++; await tick(); } };
  // The round repeats every 20. The pane holds the same from round 40 on, so 60 leaves one
  // repeat to spare.
  await rounds(0, 60);
  const heapBefore = heapObjects();
  const before = census(v, cx, tasks);
  await rounds(60, 140);
  const heapAfter = heapObjects();
  const after = census(v, cx, tasks);
  expect(s.turns.length).toBe(120);
  expect(went).toBe(140);
  expect(grown(before, after)).toEqual([]);
  // Read before each census, whose own walk leaves strings behind for a while. 80 rounds may
  // leave 800 more objects on the heap, 10 a round: one entry a draw adds more, and in the
  // runs made here the count moved by 60 to 150.
  expect(heapAfter - heapBefore).toBeLessThan(800);
}, 120000);

test("the census names a list of numbers, a map of numbers, a text that is appended to, a registry entry, a timer and a task that pile up", async () => {
  const { v, cx, round, tasks } = await usedPane();
  const leak = (i) => {
    (v.leakNums ??= []).push(i, i, i, i, i, i, i, i);
    (v.leakMap ??= new Map()).set(i, i * 2);
    v.leakText = (v.leakText ?? "") + "x".repeat(1000);
    (globalThis.__agentThreadsWindow.madeUp ??= []).push(i);
    (globalThis.__agentThreadsWindow.madeUpMap ??= new Map()).set(i, i);
    cx.timer.after(1e12, () => {});
    cx.spawn(() => new Promise(() => {}));
  };
  for (let i = 0; i < 3; i++) { round(i); leak(i); await tick(); }
  const before = census(v, cx, tasks);
  for (let i = 3; i < 6; i++) { round(i); leak(i); await tick(); }
  const after = census(v, cx, tasks);
  delete globalThis.__agentThreadsWindow.madeUp;
  delete globalThis.__agentThreadsWindow.madeUpMap;
  const names = grown(before, after).map((g) => g.split(":")[0]);
  for (const k of ["leakNums", "leakMap", "leakText", "(the window's registry) madeUp", "(the window's registry) madeUpMap", "(timers asked for)", "(tasks under way)"]) expect(names).toContain(k);
}, 120000);

test("with a search text and a pane width no round had before, only the two memos that empty themselves at 4,000 entries grow", async () => {
  const { v, cx, round, tasks } = await usedPane({ varied: true });
  // Each count after three rounds of the plain kind, so the pane is in one state at both.
  const rest = async () => { for (let k = 0; k < 3; k++) { round(0, false); await tick(); } };
  for (let i = 0; i < 30; i++) { round(i); await tick(); }
  await rest();
  const before = census(v, cx, tasks);
  for (let i = 30; i < 70; i++) { round(i); await tick(); }
  await rest();
  const after = census(v, cx, tasks);
  expect(grown(before, after).filter((g) => !/^(probeTries|mdHeights):/.test(g))).toEqual([]);
  // And they do empty: filled past 4,000, each is under it again a round later.
  for (let j = 0; j < 4100; j++) { v.probeTries.set(`made-up ${j}`, 1); v.mdHeights.map.set(`made-up ${j}`, 1); }
  round(70);
  expect(v.probeTries.size).toBeLessThanOrEqual(4000);
  expect(v.mdHeights.map.size).toBeLessThanOrEqual(4000);
}, 120000);

test("a pane that closes keeps no field, and its session no turn, also once its timers have run again", async () => {
  const { v, cx, s, round } = await usedPane();
  for (let i = 0; i < 5; i++) { round(i); await tick(); }
  v.forget();
  expect(Object.keys(v)).toEqual(["forgotten"]);
  expect(s.turns?.length ?? 0).toBe(0);
  // The timers and tasks the pane started are Herdr's to end. Until it does, they reach the
  // pane, so they must find it closed and put nothing back.
  for (let k = 0; k < 3; k++) { for (const e of cx.everies) e.fn(cx); cx.flush(1e9); await tick(); }
  expect(Object.keys(v)).toEqual(["forgotten"]);
  expect(s.turns?.length ?? 0).toBe(0);
}, 120000);
