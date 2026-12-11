// A measure, not a test of the suite (its name keeps it out of `bun test`): what it costs to
// read this computer's sessions through its own session server, against the pane's own reader.
// The server is the real daemon, started as the mod starts it, in a home of the run's own
// (localMachine); the WebSocket is the harness's stand-in for gpui-kit's.
//
//   bun test ./test/bench-local-open.js -t bench-open-100k     also -8mb and -40mb
//   bun test ./test/bench-local-open.js -t bench-rss
//   bun test ./test/bench-local-open.js -t bench-idle-reader   also bench-idle-server
//
// bench-open: the time from a pane's start to its first turns, five times each, as a median
// with its least and most, and the calls the pane made before them (the extractor, locate.sh,
// the server's scripts, hc):
//   reader   the pane's own reader ("serverLocal": false)
//   cold     through the server, none running: its scripts are in place, the server is started
//   warm     through the server, already running, from a window that has no link to it yet
//   up       through the server, from a window whose link is up (a second pane)
// and once, before the five, "first": a computer the scripts were never written to.
// bench-rss: the server's resident memory with one and with three 8 MB sessions held.
// bench-idle: three panes following three sessions with nothing written, for BENCH_IDLE_S
// seconds (300): timer callbacks run, calls made, messages on the link, and the processor time
// of this process and of the server. A pane's 120 ms timer stops once the pane is idle, as in
// Herdr, so "every" counts the 1 s and 5 s timers for most of the run.
// On a checkout from before the default changed (no localsrv.js) the server runs are the beta
// switch turned on, known to the pane before its first read.
import { test, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setup, localMachine, makeCx, unsliced, Threads, H, app, modDir, wsLog } from "./render-harness.js";

setup();

const SETTINGS = join(app, "data/agent-threads/settings.json");
const FLIPPED = existsSync(join(modDir, "localsrv.js"));
const RUNS = 5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (e) => { try { return JSON.parse(e.data); } catch { return {}; } };
const stat = (a) => { const s = [...a].sort((x, y) => x - y); return { median: s[(s.length - 1) >> 1], min: s[0], max: s[s.length - 1] }; };
const load = () => Number(loadavg()[0].toFixed(2));

let n = 0;
// A made-up session of mb megabytes, in a folder and under an id of its own.
function big(mb) {
  n++;
  const file = join(mkdtempSync(join(tmpdir(), "threads-benchlocal-")), `00000000-0000-4000-8000-${String(n).padStart(12, "0")}.jsonl`);
  execFileSync("bun", [join(modDir, "../../test/make-big.js"), file, String(mb), "dense"], { stdio: "ignore" });
  return file;
}

let views = [];
const servers = () => [...(H.local?.terms?.values() ?? [])];
async function stopServer() {
  for (const child of servers()) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 100 && H.local?.terms?.size; i++) await sleep(50);
}
function closeViews() {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
}
// A window of its own: no pane, no link and nothing known of this computer.
function newWindow() {
  closeViews();
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  delete globalThis.__agentThreadsWindow;
  H.state = { terminals: [], panes: [], props: {}, shared: {} };
  H.log = [];
  wsLog.length = 0;
}
afterEach(async () => { newWindow(); await stopServer(); });

const calls = { extract: 0, locate: 0 };
function counted() {
  return {
    extract: calls.extract, locate: calls.locate,
    server: H.log.filter((e) => e[0] === "exec-local").length,
    hc: H.log.filter((e) => e[0] === "hc").length,
  };
}
// The settings file for a way of reading, and what the pane knows before its first read.
function way(server) {
  if (server) {
    if (FLIPPED) delete H.recordFiles[SETTINGS];
    else H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: true })}\n`;
  } else if (FLIPPED) H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: false })}\n`;
  else delete H.recordFiles[SETTINGS];
}
// A pane on file, on a terminal of its own in this window.
function open(file, server) {
  const k = H.state.terminals.length;
  const t = `t${k + 4}`;
  H.state.terminals.push({ address: t, status: "idle", name: "claude" });
  H.state.panes.push({ pane: `a${k}`, tab: "A", terminal: t, program: { key: "claude", name: "Claude Code" } }, { pane: `p${k}`, tab: "A", terminal: null, mod: "agent-threads" });
  const props = { terminal: t, transcript: file, debug: true };
  H.state.props = props;
  const v = unsliced(new Threads());
  if (server && !FLIPPED) v.serverLocal = true;
  const cx = makeCx();
  views.push(v);
  const t0 = performance.now();
  v.init(props, cx);
  return { v, cx, t0 };
}
async function until(f, ms = 600000) {
  for (const end = performance.now() + ms; performance.now() < end;) { if (f()) return true; await sleep(2); }
  throw new Error("timed out");
}
const idle = (v) => Boolean(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving);
const following = (v) => idle(v) && v.current().srv === true && !v.current().endTail && v.wsSubbed === v.current();
// One pane's start to its first turns, and to its read's end.
async function timed(file, server) {
  calls.extract = 0;
  calls.locate = 0;
  H.log = [];
  const { v, t0 } = open(file, server);
  await until(() => v.current()?.loaded && v.current().turns.length > 0);
  const first = performance.now() - t0;
  const made = counted();
  const s = v.current();
  const tail = Boolean(s.endTail);
  const held = s.turns.length;
  await until(() => (server ? following(v) || (idle(v) && s.srv !== true) : idle(v)));
  return { first, whole: performance.now() - t0, made, tail, held, srv: s.srv === true };
}
function line(what, mb, runs, extra = {}) {
  const r = (x) => Math.round(x);
  const f = stat(runs.map((x) => x.first));
  const w = stat(runs.map((x) => x.whole));
  console.log(`BENCH ${JSON.stringify({ what, mb, flipped: FLIPPED, runs: runs.length, first_ms: { median: r(f.median), min: r(f.min), max: r(f.max) }, read_ms: { median: r(w.median), min: r(w.min), max: r(w.max) }, calls: runs[0].made, calls_last: runs[runs.length - 1].made, through_server: runs.filter((x) => x.srv).length, tail: runs.filter((x) => x.tail).length, held: runs[0].held, load: load(), ...extra })}`);
}

for (const [name, mb] of [["100k", 0.1], ["8mb", 8], ["40mb", 40]]) test(`bench-open-${name}: a pane opens a session of this computer with its own reader and through the server`, async () => {
  H.extractHook = async () => { calls.extract++; return null; };
  H.locateHook = async () => { calls.locate++; return null; };
  const file = big(mb);
  const small = big(0.05);
  localMachine();
  // The pane's own reader.
  const reader = [];
  for (let i = 0; i < RUNS; i++) { newWindow(); way(false); reader.push(await timed(file, false)); }
  line("reader", mb, reader);
  // A computer the scripts were never written to: they are written, then the server started.
  newWindow();
  way(true);
  line("first", mb, [await timed(file, true)]);
  // No server running, its scripts in place.
  const cold = [];
  for (let i = 0; i < RUNS; i++) { newWindow(); await stopServer(); way(true); cold.push(await timed(file, true)); }
  line("cold", mb, cold);
  // The server running (another window's pane follows a session through it), and no link yet.
  const warm = [];
  for (let i = 0; i < RUNS; i++) {
    newWindow();
    way(true);
    const other = open(small, true);
    await until(() => following(other.v));
    const was = globalThis.__agentThreadsWindow;
    views = [];
    delete globalThis.__agentThreadsWindow;
    H.state = { terminals: [], panes: [], props: {}, shared: {} };
    warm.push(await timed(file, true));
    // The other window's pane and link go once the measure is taken.
    try { other.v.close(); } catch { /* closed already */ }
    try { was.ws?.close?.(); } catch { /* closed */ }
  }
  line("warm", mb, warm);
  // The window's link up: a second pane.
  const up = [];
  for (let i = 0; i < RUNS; i++) {
    newWindow();
    way(true);
    const other = open(small, true);
    await until(() => following(other.v));
    up.push(await timed(file, true));
  }
  line("up", mb, up);
}, 880000);

const rss = (pid) => { try { return Number((Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) / 1024).toFixed(1)); } catch { return null; } };

test("bench-rss: the server's resident memory with one and with three sessions held", async () => {
  localMachine();
  const out = [];
  for (const mb of [0.1, 8]) {
    newWindow();
    await stopServer();
    way(true);
    const files = [big(mb), big(mb), big(mb)];
    const a = open(files[0], true);
    await until(() => following(a.v));
    await sleep(1000);
    const pid = servers()[0]?.pid ?? null;
    const one = rss(pid);
    for (const f of files.slice(1)) { const p = open(f, true); await until(() => following(p.v)); }
    await sleep(1000);
    out.push({ mb, one_session_mb: one, three_sessions_mb: rss(pid) });
  }
  console.log(`BENCH ${JSON.stringify({ what: "rss", flipped: FLIPPED, sizes: out, load: load() })}`);
}, 880000);

// Three panes with nothing written to their sessions, their timers run on the real clock.
for (const server of [false, true]) test(`bench-idle-${server ? "server" : "reader"}: three following panes for five minutes`, async () => {
  const seconds = Number(process.env.BENCH_IDLE_S) > 0 ? Number(process.env.BENCH_IDLE_S) : 300;
  H.extractHook = async () => { calls.extract++; return null; };
  H.locateHook = async () => { calls.locate++; return null; };
  localMachine();
  newWindow();
  way(server);
  const fired = { after: 0, every: 0 };
  const panes = [];
  for (let i = 0; i < 3; i++) {
    const p = open(big(0.1), server);
    await until(() => (server ? following(p.v) : idle(p.v)));
    panes.push(p);
  }
  // From here the timers each pane asked for run when they are due.
  const queue = [];
  for (const { cx } of panes) {
    for (const t of cx.timers.splice(0)) queue.push({ at: performance.now() + t.ms, fn: t.fn, cx });
    cx.timer.after = (ms, fn) => { queue.push({ at: performance.now() + ms, fn, cx }); };
    for (const e of cx.everies) e.next = performance.now() + e.ms;
  }
  // Herdr's every() gives a handle whose cancel stops the timer, and a pane stops its 120 ms
  // timer by it once it has been idle a while (fastStop). The harness's gives none, so here
  // each pane gets one that does, and the 120 ms timer it already has is started again with it.
  for (const { v, cx } of panes) {
    cx.timer.every = (ms, fn) => {
      const e = { ms, fn, next: performance.now() + ms };
      cx.everies.push(e);
      return { cancel() { const i = cx.everies.indexOf(e); if (i >= 0) cx.everies.splice(i, 1); }, is_done: () => !cx.everies.includes(e) };
    };
    cx.everies = cx.everies.filter((e) => e.ms !== 120);
    v.fast = null;
    v.fastWake(cx);
  }
  calls.extract = 0;
  calls.locate = 0;
  H.log = [];
  wsLog.length = 0;
  const pid = servers()[0]?.pid ?? null;
  const cpuOf = (p) => { try { return execFileSync("ps", ["-o", "time=", "-p", String(p)], { encoding: "utf8" }).trim(); } catch { return null; } };
  const serverCpu = pid ? cpuOf(pid) : null;
  const cpu0 = process.cpuUsage();
  const start = performance.now();
  while (performance.now() - start < seconds * 1000) {
    const at = performance.now();
    for (const { cx } of panes) for (const e of [...cx.everies]) if (e.next <= at) { e.next += e.ms; fired.every++; try { e.fn(cx); } catch { /* the pane's */ } }
    for (let i = 0; i < queue.length;) {
      if (queue[i].at > at) { i++; continue; }
      const [t] = queue.splice(i, 1);
      fired.after++;
      try { t.fn(t.cx); } catch { /* the pane's */ }
    }
    await sleep(20);
  }
  const cpu = process.cpuUsage(cpu0);
  console.log(`BENCH ${JSON.stringify({ what: server ? "idle-server" : "idle-reader", flipped: FLIPPED, seconds, panes: 3, timers: fired, calls: counted(), link: { written: wsLog.filter((e) => e.kind === "write").length, read: wsLog.filter((e) => e.kind === "read").length, pushes: wsLog.filter((e) => e.kind === "read" && msg(e).push != null).length }, pane_cpu_ms: Math.round((cpu.user + cpu.system) / 1000), server_cpu: pid ? { before: serverCpu, after: cpuOf(pid) } : null, server_rss_mb: pid ? rss(pid) : null, through_server: panes.filter((p) => p.v.current()?.srv === true).length, load: load() })}`);
}, 880000);
