// A slow link to a fake machine, for the tests of what a pane costs over one: every call the pane
// makes to another machine (an exec, a file read, hc get of a terminal there, hc run) waits half a
// round trip each way and for its bytes on one shared pipe a direction, and Herdr ends it at its
// own limit (30 s unless the call asked for another). Each call is kept with what it asked, its
// bytes each way and its time. The rest is the real thing: the fake machine's own files, the
// scripts, and the session server.
import { mock } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { slug } from "../mods/agent-threads/session.js";

export const ID = "00000000-0000-4000-8000-000000000009";
export const CWD = "/w/shop";
export const PID = 99999997;
const bytes = (s) => Buffer.byteLength(String(s ?? ""));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What a call is, in a word or two.
function nameOf(args) {
  if (args[0] === "-c") return args[2] === "remote.sh" ? "hello" : "scripts";
  const script = String(args[0]).split("/").pop();
  if (script !== "rpc.sh") return `${script} ${args[1]}`;
  const q = JSON.parse(args[1]);
  return `rpc ${q.op}${q.from ? " end" : ""}${q.before ? " before" : ""}${q.since ? " since" : ""}`;
}
// A test runs the link FAST times faster than it says, Herdr's limits with it, so 30 s of a slow
// link take 15 s. SLOW_LINK_REAL=1 runs it at its own speed, to time a pane in earnest.
export const FAST = process.env.SLOW_LINK_REAL ? 1 : 2;
// Puts the link in front of every machine's calls: { calls, set({ rtt, bw }), clear() }. rtt in
// ms, bw in bytes a second each way. here: a test's answer for an exec on this computer (its
// arguments), or null to run it; there: the same for one on the machine;
// get: the same for hc get of a terminal there. Called after the harness's setup().
let base = null;
export async function slowLink({ rtt = 300, bw = 50000 } = {}) {
  H.execLimit = 120;
  // The harness's own stand-in, not the link an earlier test put before it.
  base ??= { ...(await import("herdr")) };
  const real = base;
  const L = { rtt, bw, calls: [], here: null, there: null, get: null, free: { up: 0, down: 0 }, set: (o) => Object.assign(L, o), clear: () => { L.calls = []; } };
  const send = async (dir, n) => {
    const now = performance.now();
    L.free[dir] = Math.max(now, L.free[dir]) + (n / L.bw / FAST) * 1000;
    await sleep(L.free[dir] - now + L.rtt / FAST / 2);
  };
  // Only calls to the newest machine are kept: the last test's pane may still make one to its own,
  // which has gone.
  const carry = async (on, name, up, run, sizeOf, limit) => {
    const c = { name, up, down: 0, ms: null, late: false };
    if (on === `far${count}`) L.calls.push(c);
    const t0 = performance.now();
    let timer = null;
    const work = (async () => { await send("up", up); const r = await run(); c.down = sizeOf(r); await send("down", c.down); return r; })();
    work.catch(() => {});
    const over = new Promise((_, no) => { timer = setTimeout(() => { c.late = true; no(new Error(`hc exec: took longer than ${limit / 1000}s`)); }, limit / FAST); });
    try { return await Promise.race([work, over]); } finally { clearTimeout(timer); c.ms = Math.round((performance.now() - t0) * FAST); }
  };
  const outOf = (r) => bytes(r?.stdout) + bytes(r?.stderr);
  mock.module("herdr", () => ({
    ...real,
    exec: async (cmd, args, opts) => (opts?.on == null ? (L.here?.(args) ?? real.exec(cmd, args, opts))
      : carry(opts.on, nameOf(args), bytes(cmd) + args.reduce((n, a) => n + bytes(a) + 1, 0), async () => L.there?.(args) ?? real.exec(cmd, args, opts), outOf, opts.timeout ?? 30000)),
    readTextFile: (p, opts) => (opts?.on == null ? real.readTextFile(p, opts) : carry(opts.on, "record", bytes(p), () => real.readTextFile(p, opts), bytes, 30000)),
    hc: (args) => (args[0] === "get" && String(args[1]).includes("/") ? carry(String(args[1]).split("/")[0], "hc get", 40, async () => L.get?.(args) ?? real.hc(args), outOf, 30000)
      : args[0] === "run" && args.includes("--on") ? carry(args[args.indexOf("--on") + 1], "hc run", 200, () => real.hc(args), outOf, 30000) : real.hc(args)),
  }));
  return L;
}

// ---- a made-up session, with text that repeats about as much as real text does ----
const WORDS = "the list keeps its place while an older page comes in above it and each row is measured once so that a reader who scrolled up sees nothing move under them until they ask for more of the session from the server on the other machine which reads its file once and answers every request from what it holds in memory with a cursor that names the state".split(" ");
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return Math.floor((seed / 0x7fffffff) * n); };
const text = (n) => { let o = ""; while (o.length < n) o += `${WORDS[rnd(WORDS.length)]}${rnd(6) ? "" : rnd(10000).toString(36)} `; return o.slice(0, n); };
let uid = 0;
const line = (x) => { uid++; return `${JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, version: "2.1.0", timestamp: new Date(Date.parse("2026-11-01T09:00:00Z") + uid * 4000).toISOString(), uuid: `00000000-0000-4000-9000-${String(uid).padStart(12, "0")}`, ...x })}\n`; };
const said = (content, stop) => line({ type: "assistant", message: { id: `msg_${uid}`, model: "claude-opus-4", role: "assistant", type: "message", content, stop_reason: stop, usage: { input_tokens: 900, output_tokens: 300, cache_read_input_tokens: 40000 } } });
function call() {
  const id = `toolu_${String(uid).padStart(20, "0")}`;
  return said([{ type: "text", text: text(90) }, { type: "tool_use", id, name: "Bash", input: { command: `cd /w/shop && ${text(60)}`, description: text(40) } }], "tool_use")
    + line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text(1500), is_error: false }] } });
}
// One turn: a prompt, its tool calls, and a reply.
export function turn(k, calls = 25, answer = 1800) {
  let s = line({ type: "user", message: { role: "user", content: `prompt ${k}. ${text(200)}` } });
  for (let i = 0; i < calls; i++) s += call();
  return s + said([{ type: "text", text: text(answer) }], "end_turn");
}
export const session = (turns, calls, answer) => Array.from({ length: turns }, (_, i) => turn(i + 1, calls, answer)).join("");

// A machine with that session (its name its own, so no call a test left behind reaches the next's), and the real session server, which outlives the calls' waits.
let count = 0;
export function machine(body) {
  const m = fakeMachine(`far${++count}`, { server: true });
  m.termEnv = { THREADS_SERVER_IDLE_MS: "600000" };
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  m.file = join(dir, `${ID}.jsonl`);
  writeFileSync(m.file, body);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  m.end = async () => { for (const c of m.terms?.values() ?? []) c.kill("SIGTERM"); await sleep(100); };
  return m;
}
// A pane on that machine that runs in real time: its waits, its timers, and a draw for every notify.
// { v, cx, first (ms until its first turns, in the link's own time), close }. ms: the same time.
export async function open({ ms = 60000 } = {}) {
  const address = `far${count}/t4`;
  H.state = {
    terminals: [{ address, status: "idle", name: "claude", turn: 1 }],
    panes: [{ pane: "a0", tab: "A", terminal: address, status: "idle", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  const stop = [];
  cx.sleep = sleep;
  cx.timer = {
    after(n, f) { const t = setTimeout(() => f(cx), n); stop.push(() => clearTimeout(t)); },
    every(n, f) { const t = setInterval(() => f(cx), n); stop.push(() => clearInterval(t)); },
  };
  let due = false;
  const draw = () => {
    if (due || v.forgotten) return;
    due = true;
    setTimeout(() => { due = false; if (!v.forgotten) v.render(cx); }, 16);
  };
  cx.notifyHook = draw;
  const t0 = performance.now();
  v.init(H.state.props, cx);
  draw();
  const got = await until(() => v.current()?.turns.length > 0, ms / FAST);
  return { v, cx, first: got ? Math.round((performance.now() - t0) * FAST) : null, close() { v.close(); for (const f of stop) f(); } };
}
export async function until(f, ms = 60000) {
  const t = performance.now();
  while (performance.now() - t < ms) { if (f()) return true; await sleep(10); }
  return false;
}
// The next pane is in a window of its own: it knows nothing of the machine.
export const newWindow = () => { delete globalThis.__agentThreadsWindow; H.log = []; };
export const total = (calls, k) => calls.reduce((n, c) => n + c[k], 0);
