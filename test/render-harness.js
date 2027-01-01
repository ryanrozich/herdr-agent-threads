// The render tests' harness: gpui-kit, gpui-base and Herdr replaced by stubs, so the panel's
// drawing code runs in bun. Every element method returns the same chainable stub; .when()
// and .hover() run their callbacks, and the virtual list draws every item unless a test sets
// a window (listWindow). The pane reads synthetic fixtures through the real extractor (exec
// runs it). Used by test/render.test.js; other test files can share it.
//
// bun runs every test file in one process and loads this module once, so each test file calls
// setup() as it starts: it re-installs the module stand-ins and, through reset(), puts every
// setting below back to its default and empties every shared list and count. reset() also runs
// before every test (test/preload.js calls the hook set at the bottom of this file), so a pin,
// a setting or a record one test wrote never reaches the next. What a file sets at its top
// level after setup(), or in its own beforeAll, is put back before each test too, so such
// state belongs in the test or in the file's beforeEach. What reset() leaves alone: keyBinds,
// since the mod binds its keys once per process (ui.js), so a later file's panes bind nothing and the record of that
// one binding has to stay; app and the mod copied into it, made once; and main.js and ui.js
// themselves, loaded once, with their own module state.
import { mock, expect, setDefaultTimeout } from "bun:test";
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";

export const root = join(import.meta.dir, "..");
export const modDir = join(root, "mods/agent-threads");
export const app = mkdtempSync(join(tmpdir(), "threads-render-"));

export let calls = 0;
// With rec set, every element method call is recorded as [name, ...args].
export let rec = null;
// Element methods by what a test says the running Herdr has, for code that asks with
// "name in el". `lacking`: an older Herdr's gap, so `name in el` answers false and a call
// throws, as Herdr's "not a function". `stubHas`: a method only a newer Herdr has (NEWER),
// which answers true only while a test adds it.
export const lacking = new Set();
export const stubHas = new Set();
export const NEWER = new Set(["mode", "on_window_mouse_up"]);
export const el = new Proxy(() => {}, {
  has(_t, name) { const n = String(name); return !lacking.has(n) && (!NEWER.has(n) || stubHas.has(n)); },
  get(_t, name) {
    if (name === "then") return undefined;
    if (lacking.has(String(name))) return undefined;
    if (name === "when") return (cond, fn) => { if (cond) fn(el); return el; };
    if (name === "hover") return (fn) => { fn(el); return el; };
    return (...args) => { calls++; if (rec) rec.push([String(name), ...args]); for (const a of args) if (a === undefined) throw new Error(`undefined passed to .${String(name)}()`); return el; };
  },
  apply() { return el; },
});
// el is one object for every element, so rec has the order things were made in, not the order
// they are drawn in: a list of children put in another order looks the same. While frameTree
// draws, each div, v_flex and h_flex is a node of its own that keeps its id and its children in
// the order it was given them; its calls still go to el.
let nodes = null;
function node() {
  const kids = [];
  const own = { id: null, kids };
  const p = new Proxy(() => {}, {
    has: (_t, name) => name in el,
    get(_t, name) {
      if (name === NODE) return own;
      if (name === "when") return (cond, fn) => { if (cond) fn(p); return p; };
      if (name === "hover") return (fn) => { fn(p); return p; };
      const f = el[name];
      if (f === undefined) return undefined;
      return (...args) => {
        f(...args);
        if (name === "id") own.id = args[0];
        if (name === "child") kids.push(args[0]);
        if (name === "children") kids.push(...args[0]);
        return p;
      };
    },
    apply: () => p,
  });
  nodes.push(p);
  return p;
}
const NODE = Symbol("node");
const made = () => (nodes ? node() : el);
// One frame drawn as nodes; the answer gives the drawn words, top to bottom, of the one node whose
// id starts with the prefix, or null where there is not exactly one.
export function frameTree(v, cx) {
  nodes = [];
  const all = nodes;
  try { v.render(cx); } finally { nodes = null; }
  const text = (x) => (typeof x === "string" ? [x] : Array.isArray(x?.[NODE]?.kids) ? x[NODE].kids.flatMap(text) : []);
  return (prefix) => {
    const hit = all.filter((p) => String(p[NODE].id ?? "").startsWith(prefix));
    return hit.length === 1 ? text(hit[0]) : null;
  };
}
export const theme = {
  background: "#1e1e1e", foreground: "#e6e6e6", muted: "#a0a0a0", dim: "#777777", border: "#333333", raised: "#262626",
  chrome: "#202020", hover: "#2c2c2c", selected: "#2a2d3a", accent: "#4f8cff", popover: "#2a2a2a", working: "#d7a000",
  blocked: "#e05050", done: "#40b060", ansi1: "#e06c75", ansi2: "#98c379", ansi3: "#e5c07b", ansi4: "#61afef",
  ansi5: "#c678dd", ansi6: "#56b6c2",
};
export let state = { panes: [], terminals: [], props: {}, shared: {} };
// What the pane did through Herdr: run() calls, the clipboard, and hc get's answer.
export let log = [];
export let hcOut = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 42 } });
// hc get's answer per terminal, and session records by path, for the binding tests.
export let hcBy = {};
// A promise hc get waits on before it answers (a slow machine), or null.
export let hcWait = null;
// A promise this computer's read of settings.json waits on before it answers (a slow disk), or
// null.
export let settingsWait = null;
export let recordFiles = {};
// Machines other than this one, for sessions read through exec and readTextFile with { on }.
// machines: name -> { name, root, path }, made by fakeMachine(): root is a temp folder standing
// in for the machine's home, and an exec on it runs for real with HOME (and the working
// folder) set to root, and PATH to path when one is given (a machine without jq). An exec or
// a read on a machine not here fails, as Herdr's does for a machine it cannot reach. remoteFiles:
// on -> { path: text }, what readTextFile(path, { on }) answers ahead of the machine's own files.
export let machines = {};
export let remoteFiles = {};
// A fake machine's environment: this one's, with HOME at its root, no agent's own folder set, none
// of this computer's XDG folders (OpenCode's sessions are under XDG_DATA_HOME, the real ones here),
// and THREADS_CODEX_DAEMONS naming a pid no process has, so locate.sh's codex-held looks at no
// process of this computer's.
const AGENT_DIRS = /^(PI_CODING_AGENT_|CODEX_HOME$|CLAUDE_CONFIG_DIR$|CURSOR_|OPENCODE_)/;
// With no XDG_RUNTIME_DIR a session server started there (server/daemon.js) keeps its
// socket under the machine's own home, one server per fake machine, and that server stops after
// 2 s with no request (THREADS_SERVER_IDLE_MS), or after m.idleMs.
export function machineEnv(m) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !AGENT_DIRS.test(k) && !k.startsWith("XDG_")));
  return { ...env, HOME: m.root, THREADS_CODEX_DAEMONS: "99999998", THREADS_SERVER_IDLE_MS: String(m.idleMs ?? 2000), ...(m.path ? { PATH: m.path } : {}) };
}
const readMod = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
// server: whether the machine runs the mod's session server (core/rpc.sh) for real. Off (the
// default), a call of core/rpc.sh there answers as a machine without Node does (exit 5), so a
// test of slice 1's reader starts no server; rpcHook can still answer for it.
export function fakeMachine(name, { path, server } = {}) {
  // The real path (macOS's temp folder is under a link), as the scripts print it (pwd -P).
  const m = { name, root: realpathSync(mkdtempSync(join(tmpdir(), "threads-machine-"))), path: path ?? null, server: Boolean(server) };
  machines[name] = m;
  return m;
}
// Herdr's exec ends every process a call leaves behind (seen with herdr-core 0.1.17 and 0.1.18):
// after a core/rpc.sh exec on a machine with a server, a daemon that call left running (the pid
// in its lock) is killed, unless it is a terminal's program (startOn), which Herdr keeps alive.
async function endLeftovers(m, script) {
  const hash = /\/core-([0-9a-f]+)\/core\/rpc\.sh$/.exec(script)?.[1];
  const d = hash ? await import("../mods/agent-threads/server/daemon.js").catch(() => null) : null;
  const p = d?.paths?.({ env: { HOME: m.root }, hash });
  if (!p) return;
  let pid = null;
  try { pid = Number(readFileSync(p.pid, "utf8").trim()) || null; } catch { pid = null; }
  if (!pid || [...(m.terms?.values() ?? [])].some((c) => c.pid === pid)) return;
  try { process.kill(pid, "SIGKILL"); } catch { /* gone already */ }
}
// A terminal on fake machine m running argv for real, kept by name while it runs (m.terms), as
// Herdr's core keeps a terminal alive across calls; it goes from the list when its program
// ends (hc run --rm). Its address, as hc run --json gives it.
export function startOn(m, name, argv) {
  m.terms ??= new Map();
  m.seq = (m.seq ?? 0) + 1;
  const address = m.name ? `${m.name}/s${m.seq}` : `s${m.seq}`;
  const key = name ?? address;
  // A terminal's environment is the core's, which can differ from the window's own calls (on
  // macOS, Herdr gives its terminals an XDG_RUNTIME_DIR the app itself does not have): termEnv.
  const child = spawn(argv[0], argv.slice(1), { env: { ...machineEnv(m), ...(m.termEnv ?? {}) }, cwd: m.root, stdio: "ignore" });
  child.on("error", () => {});
  m.terms.set(key, child);
  child.on("exit", () => { if (m.terms.get(key) === child) m.terms.delete(key); });
  return { address, child };
}
const RUN_VALUES = new Set(["--on", "--name", "--cwd", "--label", "--parent", "--timeout"]);
// hc run [flags] argv...: on a fake machine with a server, the program starts as a terminal
// there (startOn); a name a live terminal there has is refused, as the core refuses it. A
// machine without a server, or one not here, refuses the start. With no --on, the start is on
// this computer: local (localMachine) when a test made one, else refused.
async function hcRun(args) {
  const flags = {};
  let i = 1;
  for (; i < args.length && String(args[i]).startsWith("--"); i++) flags[args[i].slice(2)] = RUN_VALUES.has(args[i]) ? args[++i] : true;
  const argv = args.slice(i);
  const start = { on: flags.on ?? null, name: flags.name ?? null, flags, argv, pid: null };
  terminalStarts.push(start);
  if (hcRunHook) { const r = await hcRunHook(start.on, args); if (r) return r; }
  const m = start.on == null ? local : machines[start.on];
  if (!m) return { code: 1, stdout: "", stderr: `hc: machine ${start.on} is not connected\n` };
  if (!m.server) return { code: 1, stdout: "", stderr: "hc: this fake machine starts no program\n" };
  if (start.name && m.terms?.has(start.name)) return { code: 1, stdout: "", stderr: nameTaken(start.name) };
  const { address, child } = startOn(m, start.name, argv);
  start.pid = child.pid;
  return { code: 0, stdout: `${JSON.stringify({ address, agent: argv[0], cwd: m.root, name: start.name, state: "live", turn: 0 })}\n`, stderr: "" };
}
// Herdr-core's refusal of a terminal name a live terminal on the machine already has (its error
// kind, message and hint, as herdr-core 0.1.19 has them).
export function nameTaken(name) {
  return `${JSON.stringify({ error: { kind: "name_taken", message: `a live terminal is already named ${name}`, hint: "pick another name, or kill the one holding it" } })}\n`;
}
// This computer, for a test of its own session server (test/ws-local.test.js): a machine as
// fakeMachine makes one, with no name, whose root stands in for this computer's home. Set, the
// mod's calls that put its scripts in place here and talk to the server (sh -c hello or same, sh -c
// BOOT, core/rpc.sh) run with that home (machineEnv), and hc run with no --on starts the
// server there as a terminal (hcRun). Unset (the default), those calls fail at once, so no test
// writes in the home of the person running it. termEnv: what a terminal started here has in its
// environment on top of the window's (startOn). path: its PATH, when not this one's (a computer
// without Node: noNode(); one whose Node is too old for the server: oldNode()).
export let local = null;
// This computer's sessions are read through its own session server unless the settings say no
// or its Node cannot run one (localsrv.js). The files that test the pane's own reader give
// their tests no computer to start a server on, so each test starts with the window's answer
// already "this computer cannot run one" (localPinned, put back by reset()): the pane asks
// nothing of this computer, logs nothing, and reads as it did before the server was the
// default. localMachine() lets the pin go, so its test runs what a person's window runs.
export let localPinned = true;
export function localMachine({ server = true, termEnv = null, path = null, idleMs = null } = {}) {
  local = { name: null, root: realpathSync(mkdtempSync(join(tmpdir(), "threads-local-"))), path, server: Boolean(server), termEnv, idleMs };
  localPinned = false;
  return local;
}
// Whether a call of this computer's is one of the session server's (see local).
function localServerCall(cmd, args) {
  if (cmd !== "sh" || !Array.isArray(args)) return false;
  if (String(args[0] ?? "").endsWith("/core/rpc.sh")) return true;
  return args[0] === "-c" && (["remote.sh", "same"].includes(args[2]) || String(args[1] ?? "").startsWith("d=$1 h=$2;"));
}

// The WebSocket a Herdr mod gets (import { WebSocket } from "websocket"), as measured on Herdr
// 0.1.18 with a probe mod: connect(url) gives { read, write, close }. A read waits for the next
// message; up to WS_UNREAD messages that come with no read waiting are kept, and one more closes
// the connection. A message over WS_MAX closes it too. A write sends at once, but its promise
// settles only WS_WRITE_MS later. Once closed (the server went away, or either side closed it),
// every waiting read rejects with "WebSocket connection is closed", a write throws, and nothing
// connects again by itself. This stand-in carries each message over a real WebSocket (Bun's)
// to the real server. hold(true) on a socket stands for a pane too busy to take its messages:
// they wait unread, as if no read were waiting, until hold(false).
// wsSockets: every socket connect gave, in order. wsLog: { t, kind, data, sock } for each
// connect, write, settled (a write's promise settling), read (a message handed to a read) and
// closed, with t from performance.now(). What a connection of an earlier test still does after
// reset() (a write settles WS_WRITE_MS late) is not written down for the test that runs then.
export const WS_UNREAD = 8;
export const WS_WRITE_MS = 60;
export const WS_MAX = 8 * 1024 * 1024;
export const wsSockets = [];
export const wsLog = [];
let wsRun = 0;
// afterReply: a request's write (a message with an id) settles only once its reply has been
// handed to a read, however long the server takes, so a caller that waited for the write before
// reading would never get its reply. Off (each write settles WS_WRITE_MS later) after setup().
export const wsOpts = { afterReply: false };
const wsId = (data) => { try { return JSON.parse(data).id ?? null; } catch { return null; } };
function wsConnect(url) {
  const n = wsSockets.length;
  const run = wsRun;
  const note = (kind, data) => { if (run === wsRun) wsLog.push({ t: performance.now(), kind, data, sock: n }); };
  note("connect", url);
  return new Promise((resolve, reject) => {
    let real;
    try { real = new WebSocket(url); } catch (e) { reject(e); return; }
    const queue = [];
    const waiters = [];
    const sock = { closed: false, why: null, peak: 0, held: false };
    // The writes waiting for their reply (wsOpts.afterReply), by request id.
    const unsettled = new Map();
    const took = (data) => {
      note("read", data);
      const id = wsId(data);
      const settle = id == null ? null : unsettled.get(id);
      if (settle) { unsettled.delete(id); setTimeout(settle, 0); }
    };
    const kill = (why) => {
      if (sock.closed) return;
      sock.closed = true;
      sock.why = why;
      note("closed", why);
      for (const w of waiters.splice(0)) w.reject(new Error("WebSocket connection is closed"));
      try { real.close(); } catch { /* closed already */ }
    };
    const hand = () => {
      while (!sock.held && queue.length && waiters.length) {
        const data = queue.shift();
        took(data);
        waiters.shift().resolve(data);
      }
    };
    sock.read = () => {
      if (!sock.held && queue.length) { const data = queue.shift(); took(data); return Promise.resolve(data); }
      if (sock.closed) return Promise.reject(new Error("WebSocket connection is closed"));
      return new Promise((res, rej) => waiters.push({ resolve: res, reject: rej }));
    };
    sock.write = (data) => {
      if (sock.closed) throw new Error("WebSocket connection is closed");
      note("write", data);
      real.send(data);
      return new Promise((res) => {
        const settle = () => { note("settled", data); res(); };
        const id = wsOpts.afterReply ? wsId(data) : null;
        if (id == null) setTimeout(settle, WS_WRITE_MS);
        else unsettled.set(id, settle);
      });
    };
    sock.close = () => { kill("closed by the mod"); return Promise.resolve(); };
    sock.hold = (on) => { sock.held = Boolean(on); hand(); };
    real.onmessage = (ev) => {
      if (sock.closed) return;
      const data = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
      if (Buffer.byteLength(data) > WS_MAX) { kill("a message over 8 MiB"); return; }
      if (!sock.held && waiters.length) { queue.push(data); hand(); return; }
      if (queue.length >= WS_UNREAD) { kill("a ninth unread message"); return; }
      queue.push(data);
      sock.peak = Math.max(sock.peak, queue.length);
    };
    // One that opens only after reset() is closed, and its connect rejects (onclose below).
    real.onopen = () => { if (run !== wsRun) { real.close(); return; } wsSockets.push(sock); resolve(sock); };
    real.onerror = () => { if (!wsSockets.includes(sock)) reject(new Error("WebSocket connect failed")); };
    real.onclose = () => { if (wsSockets.includes(sock)) kill("the server closed it"); else reject(new Error("WebSocket connect failed")); };
  });
}
function wsCloseAll() { for (const s of wsSockets) { try { s.close(); } catch { /* closed */ } } }
// The "websocket" module a mod imports: the stand-in above, or (off) one whose WebSocket is
// null, for a Herdr that has no such module (there the import itself fails, and the mod takes
// both the same way: localsrv.js; a module already imported keeps an export a later stand-in
// leaves out, so it is named). "refuse": the module is there and every connect fails. setup()
// puts the stand-in back.
export function wsModule(on = true) {
  mock.module("websocket", () => ({ WebSocket: on ? { connect: (url) => (on === "refuse" ? Promise.reject(new Error("WebSocket connect failed")) : wsConnect(url)) } : null }));
}
// A PATH for fakeMachine with every program of this one's PATH but node: each linked into one
// temp folder, so jq, perl and sh stay and core/rpc.sh finds no node (exit 5).
export function noNode() { return pathLess(["node", "nodejs"]); }
// The same for any programs: a PATH with every program of this one's but those named.
export function pathLess(without) {
  const bin = join(mkdtempSync(join(tmpdir(), "threads-nonode-")), "bin");
  mkdirSync(bin);
  for (const dir of String(process.env.PATH ?? "").split(":")) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (without.includes(n) || existsSync(join(bin, n))) continue;
      try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ }
    }
  }
  return bin;
}
// A PATH for localMachine whose node answers as Node 20.11 does: this one's node, run with a
// file loaded first that gives process.versions.node that number, so the mod's own checks
// (core/remote.sh hello, server/rpc.js) read it as they would on such a computer.
export function oldNode(version = "20.11.0") {
  const dir = mkdtempSync(join(tmpdir(), "threads-oldnode-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const real = execFileSync("sh", ["-c", "command -v node"], { encoding: "utf8" }).trim();
  writeFileSync(join(dir, "version.cjs"), `Object.defineProperty(process.versions, "node", { value: ${JSON.stringify(version)}, enumerable: true });\n`);
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec "${real}" --require "${join(dir, "version.cjs")}" "$@"\n`, { mode: 0o755 });
  return `${bin}:${process.env.PATH ?? ""}`;
}
export let focusNow = null;
// After pane.focus: the focused pane's terminal, from the panes the test set.
function focusPane(args) { focusNow = { terminal: state.panes.find((p) => p.pane === args?.pane)?.terminal ?? null }; }
export let afterFocus = focusPane;
export const mdSources = [];
// Overlays the mod opened (the image gallery).
export const overlays = [];
export const closed = [];
// Every TextView made, with the calls on it (scrollable, size_full, …).
export const views = [];
export function viewEl(calls) {
  const p = new Proxy(() => {}, {
    get(_t, name) {
      if (name === "then") return undefined;
      if (name === "when") return (cond, fn) => { if (cond) fn(p); return p; };
      return (...args) => { calls.push([String(name), ...args]); return p; };
    },
  });
  return p;
}
export const editors = [];
// Plain scroll handles made (the image viewer's panel), with the children each was asked to reveal.
export const scrollHandles = [];
export let focusCalls = 0;
// Every list given to cx.bind_keys, for the whole run: the mod installs its keys once per
// process, so reset() keeps this.
export const keyBinds = [];
export const never = () => new Promise(() => {});
// The items the virtual list draws, as Herdr does for what is on screen: all of them unless a
// test sets this (n) => { start, end }.
export let listWindow = null;
// What the last v_virtual_list was given: its sizes and item keys.
export let lastList = null;
// settings(): the person's Herdr settings (zoom, fonts).
export let herdrSettings = { font_family: "Mono" };
// What Herdr's window() reports as the platform (round 6 face).
export let hostPlatform = "linux";
// What Herdr's window() reports as visible (Herdr 0.1.18 and later): undefined (the default)
// leaves the field out, as an older Herdr does; true or false stands in a newer one.
export let windowVisible = undefined;
// updates().app.version: Herdr's version.
export let herdrVersion = "0.1.17";
// Herdr's commands() list: null (the default) stands for a Herdr without pane.rename, as the
// panes look today; a list with { name: "pane.rename" } for Herdr 0.1.17 and later, whose
// run("pane.rename") names the pane in state.panes as Herdr does (trimmed; "" unnamed).
export let herdrCommands = null;
// Herdr's terminalRows (0.1.19 and later), as a test gives it: (terminal, from, count) ->
// { total, rows } or null. With none set the call throws. withoutRows() is a Herdr before
// 0.1.19, whose module has no terminalRows at all, until the next setup().
export let termRows = null;
let herdrStandIn = null;
export function withoutRows() { mock.module("herdr", () => ({ ...herdrStandIn(), terminalRows: undefined })); }
// keys(): Herdr's key bindings as { section, keys, action }, or null for a Herdr with no keys().
export let herdrKeys = null;
// Reads of Herdr's settings, panes and terminals, for the draw-time guard.
export const hostReads = { settings: 0, panes: 0, terminals: 0 };
// With marks set, exec records when the script hands off ("out") and gets its answer back
// ("in"), with the time and the work counted so far, so a test can measure the synchronous
// stretches between awaits.
export let marks = null;
export const stamp = (what) => { if (marks) marks.push([what, performance.now(), { ...work }]); };
export let pinWrites = 0;
// The extractor's calls, as [offset, bytes], while a test collects them (an array; null: not collected).
export let extractCalls = null;
// A test's stand-in for the extractor: its answer, or null to run it.
export let extractHook = null;
// The same for locate.sh (its first argument names the lookup: mtimes, list, ...).
export let locateHook = null;
// The same for pinlock.sh: its answer for these arguments, or null to run it.
export let pinLockHook = null;
// A test's stand-in for the session server on a fake machine: (on, request) for each run of
// core/rpc.sh there, answering a reply object (sent as its one line), an exec result
// ({ code, stdout, stderr }), or null to run it as the machine would (test/server-fake.js).
export let rpcHook = null;
// hc run as Herdr's core answers it for a fake machine (hcRun): every call is kept in
// terminalStarts as { on, name, flags, argv, pid }, and hcRunHook (on, args), when set, answers
// first with an exec result, or null to go on.
export let hcRunHook = null;
export const terminalStarts = [];
// What the pane wrote to settings.json (the viewer keeps its panel choice there). With
// keepSettings set, a write is also what the next read finds, as on disk.
export const settingsWrites = [];
export let keepSettings = false;
// With settingsStale set, a settings write whose expected text is not what the file holds is
// rejected, as Herdr rejects a stale snapshot.
export let settingsStale = false;
// With drawBetweenAsks set, probeFrame draws again after each group of timers due before the
// next frame, in the order of their delays (a scroll asked 16 ms on, then one 48 ms on), as
// Herdr draws about every 16 ms between them. Off, they all run before the next frame's draw.
// A timer due after the frame is kept for the next with it set, and dropped with it off.
export let drawBetweenAsks = false;
// A script that has not ended in 15 s is killed with everything it started, and the call fails
// with a line naming it: a hung child ends before the test's own limit kills it as a dangling
// process, which says nothing of which call it was (once in CI). The script runs in a process
// group of its own under this perl, which kills the group: a timeout on the call alone stops
// only sh, and the extractor's sh waits for its pipeline before it heeds a TERM.
// The limit is of the wall clock, and only there for a script that hangs: a pane whose call was
// ended asks again, so a test on a busy machine saw another pane than on a quiet one. At 4 s it
// ended an 8 MiB read that was still going (issue 448). It stays under the 20 s the shorter tests
// give themselves. A test that reads megabytes on purpose asks for more (H.execLimit, in seconds; the S1 child takes
// THREADS_EXEC_LIMIT_S): a 16 MiB extractor call takes 3 s on a fast machine and went past 4 s
// on a CI runner, where the pane then asked again for a quarter and the test counted a call
// too many. Such a test has a limit of its own of a minute or more, so a hung call is still
// named before bun ends the test.
export const EXEC_LIMIT_S = 15;
const FIRST_LIMIT_S = Number(process.env.THREADS_EXEC_LIMIT_S) > 0 ? Number(process.env.THREADS_EXEC_LIMIT_S) : EXEC_LIMIT_S;
let execLimit = FIRST_LIMIT_S;
export const EXEC_GUARD = `my $s = shift; my $late = 0;
my $pid = fork() // die "fork: $!";
if (!$pid) { setpgrp(0, 0); exec { $ARGV[0] } @ARGV; exit 127 }
$SIG{ALRM} = sub { $late = 1; kill "KILL", -$pid; kill "KILL", $pid };
alarm $s; waitpid($pid, 0); my $st = $?; alarm 0;
exit 124 if $late;
exit($st & 127 ? 128 + ($st & 127) : $st >> 8);`;
// perl by its full path, for an exec whose PATH is a fake machine's own (which need not hold it).
const PERL = execFileSync("sh", ["-c", "command -v perl"], { encoding: "utf8" }).trim() || "perl";
export function execReal(cmd, args, { env, cwd } = {}) {
    const opts = { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"], timeout: (execLimit + 2) * 1000, ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) };
    try { return { code: 0, stdout: execFileSync(env ? PERL : "perl", ["-e", EXEC_GUARD, String(execLimit), cmd, ...args], opts), stderr: "" }; }
    catch (e) {
      if (e.status === 124 || e.code === "ETIMEDOUT") console.error(`exec: ${cmd} ${args.join(" ")} ran past ${execLimit} s and was killed`);
      return { code: e.status ?? 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
    }
}
// The same, without blocking: a call on a fake machine, as Herdr's exec { on } does not block
// the pane (the follow's wait there runs for seconds while the pane goes on).
export function execRealAsync(cmd, args, { env, cwd } = {}) {
  const opts = { encoding: "utf8", maxBuffer: 1 << 28, timeout: (execLimit + 2) * 1000, ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) };
  return new Promise((done) => {
    const child = execFile(env ? PERL : "perl", ["-e", EXEC_GUARD, String(execLimit), cmd, ...args], opts, (e, stdout, stderr) => {
      if (!e) { done({ code: 0, stdout, stderr: "" }); return; }
      if (e.killed || e.code === 124) console.error(`exec: ${cmd} ${args.join(" ")} ran past ${execLimit} s and was killed`);
      done({ code: typeof e.code === "number" ? e.code : 1, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
    child.stdin?.end();
  });
}
export function herdrRest() { return {
  home: () => "/home/test", appHome: () => app,
  window: () => ({ platform: hostPlatform, titlebar: "system", buttons: false, maximized: false, fullscreen: false, active: true, ...(windowVisible === undefined ? {} : { visible: windowVisible }) }),
  updates: () => ({ app: { version: herdrVersion } }),
  readTextFile: async (p, opts) => {
    const on = opts?.on ?? null;
    if (settingsWait && on == null && String(p).endsWith("/settings.json")) await settingsWait;
    // The mod's own scripts, which it reads to send to another machine, are read from the copy
    // in app (as Herdr reads them from the mod's folder).
    if (on == null) return recordFiles[p] ?? (String(p).startsWith(`${app}/mods/`) ? readMod(p) : null);
    // A machine that is not there refuses every read, as an exec there does; a file given for a
    // machine that is there comes before its disk.
    const m = machines[on];
    if (!m) throw new Error(`readTextFile: machine ${on} is not connected`);
    if (m.full) m.refused = (m.refused ?? 0) + 1;
    if (m.full) throw new Error("`herdr.readTextFile`: 16 execs are running already");
    if (remoteFiles[on] && Object.hasOwn(remoteFiles[on], p)) return remoteFiles[on][p];
    if (!String(p).startsWith(`${m.root}/`)) return null;
    try { return readFileSync(p, "utf8"); } catch { return null; }
  },
  writeTextFile: async (p, text, expected) => {
    if (p.endsWith("settings.json")) {
      if (settingsStale && (recordFiles[p] ?? null) !== (expected ?? null)) throw new Error("stale snapshot");
      settingsWrites.push(text);
      if (keepSettings) recordFiles[p] = text;
    }
    if (!p.endsWith("pins.json")) return null;
    if ((recordFiles[p] ?? null) !== (expected ?? null)) throw new Error("stale snapshot");
    recordFiles[p] = text;
    pinWrites++;
    return null;
  },
  watchFolder: never,
  theme: () => theme, themes: () => [{ name: "test", colors: theme }], settings: () => { hostReads.settings++; return herdrSettings; },
  panes: () => { hostReads.panes++; return state.panes; }, terminals: () => { hostReads.terminals++; return state.terminals; }, spaces: () => [{ tabs: [{ id: "A", name: "work" }] }],
  focused: () => focusNow, props: () => state.props,
  run: (name, args) => {
    log.push(["run", name, args ?? null]);
    if (name === "pane.focus") afterFocus(args);
    if (name === "pane.rename" && herdrCommands?.some((c) => c.name === "pane.rename")) {
      const p = state.panes.find((x) => x.pane === args?.pane);
      if (p && typeof args?.name === "string") p.name = args.name.trim() || null;
    }
    return null;
  },
  commands: () => herdrCommands,
  terminalRows: (terminal, from, count) => {
    if (!termRows) throw new TypeError("terminalRows is not a function");
    log.push(["rows", terminal, from, count]);
    return termRows(terminal, from, count);
  },
  keys: () => herdrKeys,
  shared: (k) => state.shared[k], setShared: (k, v) => { state.shared[k] = v; },
  closeOverlay: (id) => { closed.push(id); return null; }, openOverlay: (spec) => { overlays.push(spec); return `ov${overlays.length}`; }, notify: (n) => { log.push(["notify", n]); return null; }, nextCommand: never,
}; }

// main.js finds its scripts under appHome()/mods/agent-threads.
execFileSync("mkdir", ["-p", join(app, "mods")]);
execFileSync("cp", ["-R", modDir, join(app, "mods/agent-threads")]);
// The read's work, counted for the S1 child: lines parsed and events applied (through a
// counting stand-in for core/turns.js, in the child only), turns reshaped, and turns whose
// rows were built.
export const work = { lines: 0, events: 0, reshapes: 0, built: 0 };
// What each costs in ms in bun with the JIT off, the interpreter's speed, on a developer
// machine: 0.7 to 1.4 µs a line, 1.25 to 1.4 µs an event, 0.21 to 0.27 ms a reshape, and
// 4.7 to 4.8 µs a turn's rows without its reshape.
export const PRICE = { lines: 0.001, events: 0.0013, reshapes: 0.22, built: 0.005 };
// The S1 child's clock: the work done so far, at those prices.
export const worked = () => work.lines * PRICE.lines + work.events * PRICE.events + work.reshapes * PRICE.reshapes + work.built * PRICE.built;
if (process.env.THREADS_CHILD === "read-timing") {
  const turnsPath = join(modDir, "core/turns.js");
  const real = await import(turnsPath);
  const { parseLine, apply } = real;
  mock.module(turnsPath, () => ({ ...real, parseLine: (c, line) => { work.lines++; return parseLine(c, line); }, apply: (s, e) => { work.events++; return apply(s, e); } }));
}
// Every setting back to its default, and every shared list and count emptied (keyBinds
// stays; see the top of this file).
export function reset() {
  calls = 0;
  rec = null;
  state = { panes: [], terminals: [], props: {}, shared: {} };
  log = [];
  hcOut = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 42 } });
  hcBy = {};
  hcWait = null;
  settingsWait = null;
  recordFiles = {};
  machines = {};
  remoteFiles = {};
  local = null;
  localPinned = true;
  wsCloseAll();
  wsRun++;
  wsSockets.length = 0;
  wsLog.length = 0;
  wsOpts.afterReply = false;
  focusNow = null;
  afterFocus = focusPane;
  focusCalls = 0;
  listWindow = null;
  lastList = null;
  herdrSettings = { font_family: "Mono" };
  hostPlatform = "linux";
  windowVisible = undefined;
  herdrVersion = "0.1.17";
  herdrCommands = null;
  termRows = null;
  herdrKeys = null;
  marks = null;
  pinWrites = 0;
  extractCalls = null;
  extractHook = null;
  locateHook = null;
  pinLockHook = null;
  rpcHook = null;
  hcRunHook = null;
  terminalStarts.length = 0;
  keepSettings = false;
  settingsStale = false;
  drawBetweenAsks = false;
  lacking.clear();
  stubHas.clear();
  for (const list of [mdSources, overlays, closed, views, editors, scrollHandles, settingsWrites]) list.length = 0;
  for (const k of Object.keys(hostReads)) hostReads[k] = 0;
  for (const k of Object.keys(work)) work[k] = 0;
  // The window's registry (budget.js): no pane of an earlier test counts toward this one's budget.
  delete globalThis.__agentThreadsWindow;
}
// gpui-kit's stand-in. With paint (paintKit(true)), a Herdr that paints paths: PathBuilder's
// fill and stroke keep each call as [name, ...args] in the built path's cmds, and
// window.paint_path keeps [path, color] in painted. Without (setup leaves it so), no
// PathBuilder or Background, so the code takes its divs. The two names are always there, so
// a later stand-in reaches code that imported the module as a namespace.
export const painted = [];
let windowWas;
export function paintKit(on) {
  const builder = (kind, ...args) => {
    const cmds = [[kind, ...args]];
    const b = { move_to: (...a) => { cmds.push(["move_to", ...a]); return b; }, line_to: (...a) => { cmds.push(["line_to", ...a]); return b; }, close: () => { cmds.push(["close"]); return b; }, build: () => ({ cmds }) };
    return b;
  };
  mock.module("gpui-kit", () => ({
    View: class {}, div: made, svg: (p) => { if (rec) rec.push(["svg", p]); return el; }, image: () => el,
    PathBuilder: on ? { fill: () => builder("fill"), stroke: (w) => builder("stroke", w) } : undefined,
    Background: on ? { linear_gradient: (...a) => ({ gradient: a }), stop: (...a) => ({ stop: a }) } : undefined,
  }));
  painted.length = 0;
  if (on) {
    windowWas = globalThis.window;
    globalThis.window = { paintKit: true, paint_path: (path, color) => { painted.push([path, color]); return el; } };
  } else if (globalThis.window?.paintKit) globalThis.window = windowWas;
}
// The module stand-ins for gpui-kit, gpui-base and Herdr, and the settings reset. Installed
// here before main.js is imported, and again by each test file as it starts: another file may
// have put its own stand-ins in, or left settings behind.
export function setup() {
  setDefaultTimeout(TEST_LIMIT_MS); // for the test file that calls it
  // Here and not in reset(): a file asks for more once, at its top, for all its tests.
  execLimit = FIRST_LIMIT_S;
  reset();
  paintKit(false);
  mock.module("gpui-base", () => ({
    v_flex: made, h_flex: made,
    InputState: { new: () => { const st = { handlers: {}, text: "", on(ev, f) { st.handlers[ev] = f; return true; }, value: () => st.text, set_value(x) { st.text = x; }, focus() {} }; return st; } },
    Input: { new: () => el }, Scrollbar: { vertical: () => el },
    Popup: { new: (id) => { if (rec) rec.push(["Popup", id]); return el; } },
    HoverCard: { new: (id) => { if (rec) rec.push(["HoverCard", id]); return el; } },
    VirtualListScrollHandle: { new: () => ({ scroll_to_bottom() {}, scroll_to_item() {} }) },
    ScrollHandle: { new: () => { const h = { asked: [], scroll_to_item(i) { h.asked.push(i); }, release() { return true; } }; scrollHandles.push(h); return h; } },
    v_virtual_list: (_id, n, sizes, keyOf, draw) => {
      // One number is one height for every item (the Trajectory's list); an array is one each.
      const size = (i) => (typeof sizes === "number" ? sizes : sizes[i]);
      // Herdr refuses more than 10,000 item sizes, and throws on every draw (seen on Herdr
      // 0.1.17); one number has no such limit (seen on the rig, not measured on a known version).
      if (Array.isArray(sizes) && sizes.length > 10000) throw new RangeError("item_sizes may contain at most 10000 entries");
      lastList = { sizes: typeof sizes === "number" ? Array.from({ length: n }, () => sizes) : [...sizes], keys: [], draw };
      for (let i = 0; i < n; i++) { if (!(size(i) > 0)) throw new Error(`item ${keyOf(i)} has height ${size(i)}`); lastList.keys.push(keyOf(i)); }
      // A window that gives no range (null) draws the list itself, after the render.
      const range = listWindow ? listWindow(n) : { start: 0, end: n };
      if (range) draw(range);
      return el;
    },
    TextView: { html: (id, html) => { const calls = []; views.push({ id, html, calls }); if (rec) rec.push(["TextView", id]); return viewEl(calls); }, markdown: (id, md) => { mdSources.push([id, md]); const calls = []; views.push({ id, md, calls }); if (rec) rec.push(["TextView", id]); return viewEl(calls); } }, Editor: { new: () => el }, EditorState: { new: (opts) => { const st = { opts, handlers: {}, release() {}, on(ev, f) { st.handlers[ev] = f; return true; } }; editors.push(st); return st; } },
  }));
  wsModule(true);
  herdrStandIn = () => ({
    exec: async (cmd, args, opts) => {
      // An exec on another machine is logged as ["exec-on", machine, cmd, ...args], and runs on
      // its fake machine (see machines), or fails when there is none.
      const on = opts?.on ?? null;
      const m = on == null ? null : machines[on];
      if (on != null) {
        log.push(["exec-on", on, cmd, ...(args ?? [])]);
        // The time a call asked Herdr for, when it asked for one, with the script it ran.
        if (opts?.timeout != null) log.push(["exec-time", on, opts.timeout, String(args?.[0] ?? "").split("/").pop(), args?.[1] ?? null]);
        if (!m) throw new Error(`hc exec: machine ${on} is not connected`);
        // A machine whose core runs all the programs it lets run at once (Herdr 0.1.23's words).
        // full "files": only a read of its files is refused (readTextFile).
        if (m.full && m.full !== "files") throw new Error("`herdr.exec`: 16 execs are running already");
      }
      // A link the pane opens is logged, never opened.
      if (cmd === "open") { log.push(["open", ...args]); return { code: 0, stdout: "", stderr: "" }; }
      // The extractor's calls, as [offset, bytes], while a test collects them. These three stand in
      // for this computer's scripts only: a call on a fake machine runs there, and is in the log.
      if (extractCalls && !m && String(args?.[0] ?? "").endsWith("core/extract.sh")) extractCalls.push([Number(args[2]), Number(args[3])]);
      // A test's stand-in for the extractor: its answer, or null to run it.
      if (extractHook && !m && String(args?.[0] ?? "").endsWith("core/extract.sh")) { const r = await extractHook(args); if (r) return r; }
      if (locateHook && !m && String(args?.[0] ?? "").endsWith("locate.sh")) { const r = await locateHook(args); if (r) return r; }
      if (pinLockHook && String(args?.[0] ?? "").endsWith("/pinlock.sh")) { const r = await pinLockHook(args); if (r) return r; }
      // The session server's calls on this computer (see local): logged as ["exec-local",
      // cmd, first arg, the request or the -c script's name], run with local's home.
      if (!m && localServerCall(cmd, args)) {
        const rpc = String(args[0]).endsWith("/core/rpc.sh");
        log.push(["exec-local", cmd, rpc ? args[0] : "-c", rpc ? (args[1] ?? null) : args[2]]);
        if (!local) return { code: 127, stdout: "", stderr: "this test runs no session server on this computer\n" };
        if (rpc && !local.server) return { code: 5, stdout: "", stderr: "no node\n" };
        try { return await execRealAsync(cmd, args, { env: machineEnv(local), cwd: local.root }); } finally {
          if (rpc && local.server) await endLeftovers(local, args[0]);
        }
      }
      if (m && String(args?.[0] ?? "").endsWith("/core/rpc.sh")) {
        let req = null;
        try { req = JSON.parse(args[1]); } catch { /* sent as it is */ }
        const r = rpcHook ? await rpcHook(on, req) : null;
        if (r) return "code" in r && !("v" in r) ? r : { code: 0, stdout: `${JSON.stringify(r)}\n`, stderr: "" };
        // m.patient: a request's deadline does not pass while the computer is busy.
        if (m.patient && req?.deadline_ms) args = [args[0], JSON.stringify({ ...req, deadline_ms: 60000 }), ...args.slice(2)];
        if (!m.server) return { code: 5, stdout: "", stderr: "no node\n" };
      }
      // The session server asked along with the machine's hello (core/remote.sh hello <hash>
      // <request>): rpcHook answers for it, twice as the script asks, once the scripts are there.
      if (m && rpcHook && args?.[2] === "remote.sh" && args[3] === "hello" && args[5]) {
        const r = await execRealAsync(cmd, args.slice(0, 5), { env: machineEnv(m), cwd: m.root });
        if (r.code !== 0 || !r.stdout.includes('"hash_ok":true')) return r;
        const ask = async () => { const a = await rpcHook(on, JSON.parse(args[5])); return !a ? '{"exit":5}' : "code" in a && !("v" in a) ? (a.code === 0 ? String(a.stdout).trim() : `{"exit":${a.code}}`) : JSON.stringify(a); };
        const one = await ask();
        const two = one.startsWith('{"exit"') ? one : await ask();
        return { ...r, stdout: `${r.stdout}${one}\n${two === one ? "" : `${two}\n`}` };
      }
      stamp("out");
      const where = m ? { env: machineEnv(m), cwd: opts?.cwd ?? m.root } : undefined;
      try { return m ? await execRealAsync(cmd, args, where) : execReal(cmd, args, where); } finally {
        stamp("in");
        if (m?.server && String(args?.[0] ?? "").endsWith("/core/rpc.sh")) await endLeftovers(m, args[0]);
      }
    },
    hc: async (args) => {
      log.push(["hc", ...args]);
      if (args[0] === "run") return hcRun(args);
      if (hcWait) await hcWait;
      return { code: 0, stdout: hcBy[args[1]] ?? hcOut, stderr: "" };
    },
    ...herdrRest(),
  });
  mock.module("herdr", herdrStandIn);
}
setup();
// localsrv.js as the mod has it, but for localNo, which answers for the pin while it is set
// (localPinned). The module's own functions are taken before the stand-in goes in, so the
// stand-in's localNo calls the mod's, not itself.
const localsrvPath = join(modDir, "localsrv.js");
const localsrv = { ...(await import(localsrvPath)) };
mock.module(localsrvPath, () => ({ ...localsrv, localNo: (...a) => (localPinned ? "pinned" : localsrv.localNo(...a)) }));
// Before every test, in every file: test/preload.js runs this hook (a hook registered here
// would bind only to the file that loaded this module first).
export const { default: Threads } = await import("../mods/agent-threads/main.js");
// A pane asks Herdr for a one-shot timer through its own after(), which wraps the callback so
// that it does nothing once the pane is closed. Tests find a timer by its callback's source (in
// cx.timers, or in a cx.timer.after of their own), so here the wrapper answers with the
// callback's source. Nothing else about the timer changes.
const paneAfter = Threads.prototype.after;
Threads.prototype.after = function (cx, ms, fn) {
  const timer = cx.timer;
  const ask = timer.after;
  timer.after = function (at, run) { run.toString = () => String(fn); return ask.call(this, at, run); };
  try { return paneAfter.call(this, cx, ms, fn); } finally { timer.after = ask; }
};
// The panes that saved or queued a pin save, so a save still in flight when its test ends can
// be let finish, and a queued one dropped, before the next test (a late write would land in
// that test's pins record).
const pinPanes = new Set();
for (const name of ["savePins", "pinChangedLater"]) {
  const real = Threads.prototype[name];
  Threads.prototype[name] = function (...args) { pinPanes.add(this); return real.apply(this, args); };
}
// Waits for every pin save in flight (the chain each pane keeps), not for the clock. A save
// that has not ended in capMs fails the call; the cap's timer is cleared when the saves end,
// and the loop stops when the cap wins, so nothing keeps running behind a failed call.
export async function pinsIdle(capMs = 2000) {
  let timer;
  let over = false;
  const give = new Promise((_, no) => { timer = setTimeout(() => { over = true; no(new Error("a pin save never ended")); }, capMs); });
  const idle = (async () => {
    for (let again = true; again && !over;) {
      again = false;
      for (const v of pinPanes) {
        const chain = v.pinChain;
        await chain?.catch(() => {});
        if (over) return;
        await new Promise((r) => setTimeout(r, 0)); // the pane's follow-up (pinSaving, readPins) runs
        if (v.pinChain !== chain || v.pinSaving) again = true;
      }
    }
  })();
  try { await Promise.race([idle, give]); } finally { over = true; clearTimeout(timer); }
}
// Before every test: the last test's panes finish their saves and drop their queued ones,
// then everything goes back to its start. A save that never ends fails this call once (after
// capMs); the panes are forgotten and the state reset either way, so the tests after it start
// clean and are not made to wait on the same stuck pane.
globalThis.__threadsHarnessEachTest = async (capMs) => {
  for (const v of pinPanes) v.pinDueAt = null;
  try { await pinsIdle(capMs); } finally { pinPanes.clear(); closeLastPanes(); reset(); }
};
// The last test's panes are closed: one still reading or following would otherwise go on into
// this test, against its machines, its hooks and its window (a machine's server state, a file's
// estimate), as the same machine names and session ids come back.
function closeLastPanes() {
  for (const e of [...(globalThis.__agentThreadsWindow?.panes ?? [])]) {
    const p = typeof e.ref?.deref === "function" ? e.ref.deref() : e.ref;
    try { if (typeof p?.close === "function") p.close(); } catch { /* a stand-in that throws */ }
  }
}
export const { thumbSize, tileRow, bubbleMax, ROW, columnWidth, railLook, rowHeight, MD_MAX, alpha: alphaForTest, dayKey } = await import("../mods/agent-threads/ui.js");

export function fixture(...flags) {
  const dir = mkdtempSync(join(tmpdir(), "threads-fx-"));
  const file = join(dir, "f.jsonl");
  execFileSync("bun", [join(root, "test/make-fixture.js"), file, "00000000-0000-4000-8000-000000000009", "/tmp/threads-demo", ...flags], { stdio: "ignore" });
  return file;
}

// A press on a closed turn opens it OPEN_WAIT_MS (300) after the release, unless a second
// press comes first (issue 131). This runs that wait and nothing else.
export function afterPress(cx) {
  const due = cx.timers.filter((x) => x.ms === 300);
  cx.timers = cx.timers.filter((x) => x.ms !== 300);
  for (const x of due) x.fn(cx);
}

export function makeCx() {
  const cx = {
    focus_handle: () => ({ focus() { focusCalls++; }, is_focused: () => true }),
    // Timers are kept; flush() runs the ones due within ms (the quote's focus retries), in the
    // order they were asked for. By a reading of its scheduler at v0.1.17, Herdr runs them by due
    // time, but a late frame finds several due at once, so code must not depend on the order of
    // timers that come due together. A stop is an error thrown from one call inside a render,
    // caught out of the draw with renderOpen set again: Herdr's stop runs no catch and no finally
    // (stopped() in test/stop-calls.test.js).
    timer: { after(ms, fn) { cx.timers.push({ ms, fn }); }, every(ms, fn) { cx.everies.push({ ms, fn }); } },
    timers: [], everies: [],
    // cx.sleep: a macrotask by default; a test can swap in its own (a dead task, timing marks).
    sleep: (ms) => (cx.sleepHook ? cx.sleepHook(ms) : new Promise((r) => setTimeout(r, 0))),
    sleepHook: null, notifyHook: null,
    flush(ms = 200, rounds = 10) { for (let i = 0; i < rounds; i++) { const due = cx.timers.filter((x) => x.ms <= ms); cx.timers = cx.timers.filter((x) => x.ms > ms); if (!due.length) return; for (const x of due) x.fn(cx); } },
    spawn: (fn) => { const p = fn(cx); cx.pending.push(p); return p; },
    pending: [], notify() { cx.notifyHook?.(); }, stop_propagation() {},
    bind_keys(list) {
      // A test of an update loads copies of the mod from other folders, and each installs its keys once more,
      // which is right. Only the mod's own folder counts here.
      if (new Error().stack.includes(`${modDir}/`)) keyBinds.push(list);
      return list.length;
    },
    clip: null,
    write_to_clipboard(t) { cx.clip = t; log.push(["clipboard", t]); },
    read_from_clipboard() { return cx.clip ?? undefined; },
    open_url(u) { log.push(["open_url", u]); },
  };
  return cx;
}
// The watch and command loops never end, so wait for the read itself. The tries, here and in
// until(), only end a wait for what never comes: 20 s, inside a test's own limit.
export async function settle(v, tries = 800) {
  for (let i = 0; i < tries; i++) {
    if (v.current()?.loaded && !v.reading && !v.resolving && v.prefsLoaded) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the pane never finished reading");
}

// The pane cuts its row build and its shaping into slices by the clock (buildMax and
// shapeMax, in ms of performance.now). A test pane takes each to its end in one slice, so
// rows() or a frame right after any change sees every row and every shape on any machine:
// on the real clock a busy machine cut the slices short, and a test read part of the rows.
// What is built, and in what order, is the same. Only the clock's part is replaced: a light
// frame still shapes nothing, and a budget a test sets (shapeBudget, or its own buildMax)
// still holds. pane() and paneWith() give such a pane. The opt-out, for a test about the
// slices themselves or one that times the pane's work: pane(file, { sliced: true }), or
// sliced(v) before the pane's first rows are built.
const WHOLE_SLICE_MS = 1e9;
export function unsliced(v) {
  const shapeMax = Object.getPrototypeOf(v).shapeMax;
  v.buildMax = () => WHOLE_SLICE_MS;
  v.shapeMax = function () { return this.light || this.shapeBudget != null ? shapeMax.call(this) : WHOLE_SLICE_MS; };
  v.probeRoom = () => true;
  return v;
}
export function sliced(v) { delete v.buildMax; delete v.shapeMax; delete v.probeRoom; return v; }

export async function pane(file, { sliced: keep = false } = {}) {
  state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true }, shared: {},
  };
  const v = keep ? new Threads() : unsliced(new Threads());
  const cx = makeCx();
  v.init(state.props, cx);
  await settle(v);
  return { v, cx };
}
// A pane on file whose cx is set up by prep before init (hooks must be in place for the read).
export async function paneWith(file, prep, tries = 800) {
  state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true }, shared: {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  prep?.(cx, v);
  v.init(state.props, cx);
  if (tries) await settle(v, tries);
  return { v, cx };
}

export function draw(v, cx) { v.render(cx); v.report(); return v; }

export async function scripted(events) {
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000a", v.current().file);
  for (const e of events) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  return { v, cx, s };
}

// Drops the queued timers and the marks that say a frame is queued: a timer dropped with its
// mark still set would never be asked for again, and the rows would stop where they are.
export function dropTimers(v, cx) { cx.timers = []; v.shapeNext = false; v.buildNext = false; v.probeNext = false; }
// Draws until the rows are built and shaped. Rows left waiting are reshaped in the frame the
// 0 ms timer asks for (reshapeDue), as Herdr runs it: a draw alone never takes them up.
export function settleRows(v, cx) { draw(v, cx); for (let k = 0; k < 400 && (v.rowJob || v.staleRows?.length || v.shapeLeft > 0); k++) { cx.flush(0); draw(v, cx); } }
// Runs fn, which must not await, with performance.now held where it was, then puts the real
// clock back. The slices a draw cuts by now() (BUILD_MS, SHAPE_MS) then never run out, so each
// frame fn draws does all the work it has, and fn draws the same frames on any machine,
// however busy. A held clock never runs ahead of the real one, so no time the pane keeps from
// inside fn is in its future afterwards.
export function heldClock(fn) {
  const real = performance.now;
  const t = real.call(performance);
  performance.now = () => t;
  try { return fn(); } finally { performance.now = real; }
}

// Herdr's v_virtual_list as the pane meets it: an offset in px that new heights do not move,
// held to the list at each layout; scroll_to_item to the near edge or the middle, and
// scroll_to_bottom, each taken at the next layout; the rows on screen drawn. A wheel moves the
// list first, then the pane hears of it. Each layout is kept in frames.
export function simList(v) {
  const sim = { off: 0, ask: null, frames: [], asks: 0 };
  v.scroll = { scroll_to_item(i, how) { sim.ask = { i, how }; sim.asks++; }, scroll_to_bottom() { sim.ask = { end: true }; sim.asks++; } };
  // What Herdr has, where a test makes it differ from what the pane believes: the height the
  // list is laid out at (sim.view; the pane's listH is a size callback behind it), and each row's
  // height as Herdr snaps it to a device px (sim.snap). By default both are the pane's own.
  sim.height = () => sim.view ?? v.listH;
  sim.sizes = () => (sim.snap ? lastList.sizes.map(sim.snap) : lastList.sizes);
  sim.content = () => sim.sizes().reduce((x, y) => x + y, 0);
  const room = () => Math.max(0, sim.content() - sim.height());
  listWindow = (n) => {
    const s = sim.sizes();
    const H = sim.height();
    const pre = [0];
    for (const x of s) pre.push(pre[pre.length - 1] + x);
    let off = sim.off;
    const a = sim.ask;
    sim.ask = null;
    // As gpui-component's virtual_list.rs: scroll_to_bottom is the near edge for the last row.
    const ai = a?.end ? n - 1 : a?.i;
    if (a && ai >= 0 && ai < n) {
      const top = pre[ai];
      const bot = pre[ai + 1];
      if (a.how === "center") off = (top + bot - H) / 2;
      else if (top < off) off = top;
      else if (bot > off + H) off = bot - H;
    }
    off = Math.max(0, Math.min(off, room()));
    sim.off = off;
    // The rows drawn: from the first whose bottom is past the top edge, to two past the first
    // whose bottom is past the bottom edge, or to the end.
    const past = (edge) => { let k = 0; while (k < n && pre[k + 1] <= edge) k++; return k; };
    const start = Math.min(past(off), n - 1);
    const pe = past(off + H);
    const end = Math.max(start + 1, pe === n ? n : Math.min(pe + 2, n));
    sim.frames.push({ key: lastList.keys[start], into: off - pre[start], share: (off - pre[start]) / s[start], end: end >= n, off, sizes: s, keys: lastList.keys, lift: v.anchorLift ?? 0, held: Boolean(v.anchor && !v.anchor.end) });
    return { start, end };
  };
  // phase: the event's touch_phase, as gpui gives it ("started", "moved", "ended"); none by
  // default.
  sim.wheel = (dy, phase) => {
    sim.off = Math.max(0, Math.min(sim.off - dy, room()));
    v.listWheel({ delta: { y: dy * v.zoom() }, ...(phase ? { touch_phase: phase } : {}) });
  };
  sim.last = () => sim.frames[sim.frames.length - 1];
  return sim;
}
// A frame, then the probe's parts drawn in it answered with made-up heights, as the real probe
// trickles measures in over the frames after a re-wrap.
export const fakeH = (p) => 30 + ((p.key.length * 37 + p.key.charCodeAt(p.key.length - 1) * 13) % 70);
export function probeFrame(v, cx) {
  // Every draw of the frame asks the probe for parts (each ask spends one of a part's tries):
  // all are answered, a part's last ask winning.
  const due = new Map();
  let later = null;
  v.probeDue = function () { const d = Threads.prototype.probeDue.call(this); for (const [p, sig] of d) due.set(p.key, [p, sig]); return d; };
  try {
    draw(v, cx);
    // The timers due before the next frame (120 ms) run, as Herdr runs them between frames (a
    // scroll asked 16 or 48 ms on), by a clock moved on to each due time: a timer a callback or
    // a draw sets joins at its own due time, and a draw follows each group due at once.
    if (drawBetweenAsks) {
      let t = 0;
      let q = cx.timers.map((x) => ({ ...x, at: x.ms }));
      cx.timers = [];
      for (let k = 0; k < 50; k++) {
        q.push(...cx.timers.map((x) => ({ ...x, at: t + x.ms })));
        cx.timers = [];
        const next = Math.min(...q.map((x) => x.at));
        if (!(next <= 120)) break;
        t = next;
        const now = q.filter((x) => x.at === t);
        q = q.filter((x) => x.at !== t);
        for (const x of now) x.fn(cx);
        draw(v, cx);
      }
      // Due after the frame: kept for the next, with what is left of their delay. So is what the
      // 50th draw asked for; what was due in the frame and not reached runs in the flush below.
      later = [...cx.timers.map((x) => ({ ...x, ms: Math.max(1, t + x.ms - 120) })), ...q.filter((x) => x.at > 120).map(({ at, ...x }) => ({ ...x, ms: at - 120 }))];
      cx.timers = q.filter((x) => x.at <= 120).map(({ at, ...x }) => ({ ...x, ms: at }));
    }
  } finally { delete v.probeDue; }
  // The frame marks the timers would clear are cleared. With drawBetweenAsks off, a timer due
  // after the frame is dropped.
  cx.flush(120, 3);
  dropTimers(v, cx);
  if (later) cx.timers = later;
  for (const [p, sig] of due.values()) v.probed(p.key, sig, { width: 300, height: fakeH(p) * v.zoom() }, cx);
  return due.size;
}
// Frames until the rows are built and shaped, the probe has measured everything, and no
// place is held; the frames each drew.
export function settleList(v, cx, sim, max = 900) {
  const from = sim.frames.length;
  for (let k = 0; k < max; k++) {
    probeFrame(v, cx);
    if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0) && v.probeLeft === 0 && !v.anchor && !v.anchorLift) break;
  }
  probeFrame(v, cx);
  return sim.frames.slice(from);
}
// A pane width through the column's steps, still for long enough that it re-wraps at once.
export const stillAt = (v, w) => { v.paneW = w - 2; v.sizeAt = Date.now() - 2000; };
// The pane at w px with the rows built, measured and at the end, as a session opens.
export function openAt(v, cx, sim, w) {
  stillAt(v, w);
  settleList(v, cx, sim);
  v.jumpLatest();
  settleList(v, cx, sim);
  expect([v.follow, sim.last().end]).toEqual([true, true]);
}

// The harness's settings a test changes (an importer cannot assign an imported binding).
export const H = {
  get calls() { return calls; },
  set calls(x) { calls = x; },
  get rec() { return rec; },
  set rec(x) { rec = x; },
  get state() { return state; },
  set state(x) { state = x; },
  get log() { return log; },
  set log(x) { log = x; },
  get hcOut() { return hcOut; },
  set hcOut(x) { hcOut = x; },
  get hcBy() { return hcBy; },
  set hcBy(x) { hcBy = x; },
  get hcWait() { return hcWait; },
  set hcWait(x) { hcWait = x; },
  get settingsWait() { return settingsWait; },
  set settingsWait(x) { settingsWait = x; },
  get recordFiles() { return recordFiles; },
  set recordFiles(x) { recordFiles = x; },
  get machines() { return machines; },
  set machines(x) { machines = x; },
  get local() { return local; },
  set local(x) { local = x; },
  get localPinned() { return localPinned; },
  set localPinned(x) { localPinned = x; },
  get remoteFiles() { return remoteFiles; },
  set remoteFiles(x) { remoteFiles = x; },
  get focusNow() { return focusNow; },
  set focusNow(x) { focusNow = x; },
  get afterFocus() { return afterFocus; },
  set afterFocus(x) { afterFocus = x; },
  get focusCalls() { return focusCalls; },
  set focusCalls(x) { focusCalls = x; },
  get listWindow() { return listWindow; },
  set listWindow(x) { listWindow = x; },
  get lastList() { return lastList; },
  set lastList(x) { lastList = x; },
  get herdrSettings() { return herdrSettings; },
  set herdrSettings(x) { herdrSettings = x; },
  get hostPlatform() { return hostPlatform; },
  set hostPlatform(x) { hostPlatform = x; },
  get windowVisible() { return windowVisible; },
  set windowVisible(x) { windowVisible = x; },
  get herdrVersion() { return herdrVersion; },
  set herdrVersion(x) { herdrVersion = x; },
  get termRows() { return termRows; },
  set termRows(x) { termRows = x; },
  get herdrCommands() { return herdrCommands; },
  set herdrCommands(x) { herdrCommands = x; },
  get herdrKeys() { return herdrKeys; },
  set herdrKeys(x) { herdrKeys = x; },
  get marks() { return marks; },
  set marks(x) { marks = x; },
  get pinWrites() { return pinWrites; },
  set pinWrites(x) { pinWrites = x; },
  get extractCalls() { return extractCalls; },
  set extractCalls(x) { extractCalls = x; },
  get execLimit() { return execLimit; },
  set execLimit(x) { execLimit = x; },
  get extractHook() { return extractHook; },
  set extractHook(x) { extractHook = x; },
  get locateHook() { return locateHook; },
  set locateHook(x) { locateHook = x; },
  get pinLockHook() { return pinLockHook; },
  set pinLockHook(x) { pinLockHook = x; },
  get rpcHook() { return rpcHook; },
  set rpcHook(x) { rpcHook = x; },
  get hcRunHook() { return hcRunHook; },
  set hcRunHook(x) { hcRunHook = x; },
  get terminalStarts() { return terminalStarts; },
  get keepSettings() { return keepSettings; },
  set keepSettings(x) { keepSettings = x; },
  get settingsStale() { return settingsStale; },
  set settingsStale(x) { settingsStale = x; },
  get drawBetweenAsks() { return drawBetweenAsks; },
  set drawBetweenAsks(x) { drawBetweenAsks = x; },
};

// Helpers the render tests share: render.test.js and the topic files on this harness.
export const tooltips = (v, cx) => { H.rec = []; v.render(cx); const out = rec.filter(([n]) => n === "tooltip").map(([, x]) => x); H.rec = null; return out; };
export const svgs = (c) => c.filter((e) => e[0] === "svg").map((e) => e[1].split("/").pop());
export const keyEv = (key, extra = {}) => ({ key, modifiers: { shift: false, control: false, alt: false, platform: false, function: false }, ...extra });
export async function until(f, what, n = 2000) {
  for (let i = 0; i < n; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
}
// The handler a recorded element chain set right after .id(id), or null.
export function handlerAfterId(calls, id, name) {
  for (let i = 0; i < calls.length; i++) {
    if (calls[i][0] !== "id" || calls[i][1] !== id) continue;
    for (let j = i + 1; j < calls.length && j < i + 8; j++) if (calls[j][0] === name) return calls[j].at(-1);
  }
  return null;
}
export function frame(v, cx) { H.rec = []; v.render(cx); const c = rec; H.rec = null; return c; }
export const PINS = join(app, "data/agent-threads/pins.json");
export async function pinPane(...flags) {
  delete recordFiles[PINS];
  const { v, cx } = await pane(fixture(...flags));
  await until(() => v.pinsRead, "the first read of pins.json");
  return { v, cx, keys: () => v.turnKeys(v.rows()) };
}
export const saved = async () => { await pinsIdle(); return JSON.parse(recordFiles[PINS] ?? "{}"); };
export const allPins = (j) => Object.values(j.sessions ?? {}).flatMap((x) => x.pins);
export const toastText = (v) => v.toast?.text ?? null;
// Pins the turns at these indexes, in this order, then shows the Pinned view in this pane.
export async function pinsShown(fixtureFlags, order, width = 400) {
  const { v, cx, keys } = await pinPane(...fixtureFlags);
  const k = keys();
  for (const i of order) { v.sel = k[i]; v.action("pin", cx); }
  v.width = width;
  v.key(keyEv("v"), cx); // under 480 px, v shows Pinned in this pane
  expect(v.view).toBe("pinned");
  return { v, cx, k };
}
export const compactPins = (v) => v.rows().filter((r) => r.kind === "turn");
export const itemWords = (v, r) => { H.rec = []; v.item(theme, r, true, v.height(r)); const c = rec; H.rec = null; return c; };
// The list as gpui draws it with only the rows from start to end on screen.
export function drawRange(v, start, end) {
  const rows = v.rows();
  v.listItems(theme, rows, v.slotsMemo ?? rows.map(() => 40), { start, end: end ?? rows.length }, true, false);
}
// A frame with the person's scroll before it: the same rows, the top row moved.
export function scrolled(v, start, end) { drawRange(v, start, end); }
export const ownOf = (c, id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
// The opening's pane and transcript, and the S1 timing child: render.test.js and
// read-chunk.test.js use them.
// The first chunk of the session shown is in, and its stat and peek are asked for: where a test
// that waits for either holds the read. The offset alone moves before the chunk is measured, in
// slices of the clock, so on a slow machine a hold on it stopped the read before it asked.
export const chunkIn = (v) => v.current()?.offset > 0 && v.opening?.peek === v.current();
// A pane armed by a draw before its session is read, whose read stops (each step waits) while
// hold() says so. step(f) lets it go on until f() holds, then stops it again.
export async function openingPane(file, holdAt = () => true) {
  let hold = holdAt;
  const waiting = [];
  const { v, cx } = await paneWith(file, (cx) => {
    cx.sleepHook = () => (hold(v) ? new Promise((r) => waiting.push(r)) : new Promise((r) => setTimeout(r, 0)));
  }, 0);
  await until(() => v.current() && v.reading, "the read");
  draw(v, cx);
  const go = (f) => { hold = f; for (const r of waiting.splice(0)) r(); };
  return { v, cx, go, waiting };
}
// A transcript whose first turn has its end in the second chunk: tool results of 100 KB each
// fill the first 2 MiB, then the reply and the turn's end. Made-up words only.
export function endInChunk2() {
  const at = (s) => new Date(Date.UTC(2026, 10, 2, 9, 0, s)).toISOString();
  const lines = [{ type: "user", uuid: "u1", timestamp: at(0), sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: "Read every cart module and sum the totals" } }];
  for (let i = 0; i < 30; i++) {
    lines.push({ type: "assistant", uuid: `a${i}`, timestamp: at(1 + i), sessionId: "s", message: { id: `m${i}`, role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `cart/part${i}.ts` } }] } });
    lines.push({ type: "user", uuid: `r${i}`, timestamp: at(1 + i), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: `const kaz${i} = "${"zo".repeat(50000)}";` }] } });
  }
  lines.push({ type: "assistant", uuid: "z", timestamp: at(40), sessionId: "s", message: { id: "mz", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "The totals agree." }], usage: { input_tokens: 5, output_tokens: 40, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300 } } });
  lines.push({ type: "system", subtype: "turn_duration", durationMs: 40000, uuid: "d", timestamp: at(40), sessionId: "s" });
  const dir = mkdtempSync(join(tmpdir(), "threads-open-"));
  const file = join(dir, "o.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}
// Runs the S1 child (with env added) and gives what it wrote.
// The harness's limit for a script in a test that reads megabytes on purpose (EXEC_LIMIT_S).
export const BIG_READ_LIMIT_S = 40;
export async function s1Child(env = {}) {
  const out = join(mkdtempSync(join(tmpdir(), "threads-timing-")), "out.json");
  // Not execFileSync: while the child runs, this process stays free to take a signal, so a
  // stopped run ends the child too (test/preload.js) instead of leaving it reading.
  await new Promise((resolve, reject) => {
    const child = spawn("bun", ["test", join(root, "test/render.test.js"), "-t", "S1 child"], {
      env: { ...process.env, THREADS_CHILD: "read-timing", THREADS_OUT: out, THREADS_EXEC_LIMIT_S: String(BIG_READ_LIMIT_S), ...env }, stdio: "ignore",
    });
    const timer = setTimeout(() => child.kill(), 120000);
    child.on("error", reject);
    child.on("exit", (code, sig) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`the timing child ended with ${code ?? sig}`)); });
  });
  return JSON.parse(readFileSync(out, "utf8"));
}
