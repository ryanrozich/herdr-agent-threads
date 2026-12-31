// bun test: a pane whose machine has a running session server finds its session with one request,
// the op `locate` (issue 441), and starts no lookup of its own; what it gets is what its own
// lookup gives. With no server there, one from before the op, or one that gives no answer, it
// looks itself. The server is the real one, on a fake machine or in a home of this computer's
// own (test/render-harness.js); the homes are made up (test/locate-homes.js).
import { afterAll, afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeMachine, H, localMachine, makeCx, setup, Threads, unsliced, until, wsLog } from "./render-harness.js";
import { daemonPaths } from "./server-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { REMOTE_FILES, coreHash } from "../mods/agent-threads/remote.js";
import { EARLY_MS, askAgain } from "../mods/agent-threads/early.js";
import { BUSY_MS, askFree } from "../mods/agent-threads/busy.js";
import { askLocate, locateAnswer, locateAsk } from "../mods/agent-threads/locateask.js";
import { antigravity, claude, codex, cursor, CWD, ID, opencode, pi, record } from "./locate-homes.js";

setup();

const PID = 99999443;
const late = spawn("sleep", ["300"], { stdio: "ignore" });
const data = process.env.XDG_DATA_HOME;
delete process.env.XDG_DATA_HOME;
const homes = [];
let views = [];
afterEach(() => { for (const v of views) v.close(); views = []; try { windowState().ws?.close?.(); } catch { /* none */ } for (const c of H.local?.terms?.values() ?? []) c.kill("SIGTERM"); });
afterAll(async () => {
  late.kill();
  if (data != null) process.env.XDG_DATA_HOME = data;
  const hash = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(import.meta.dir, "../mods/agent-threads", n), "utf8")]));
  for (const home of homes) {
    const p = await daemonPaths(home, hash);
    try { process.kill(Number(readFileSync(p.pid, "utf8").trim()), "SIGTERM"); } catch { /* none, or gone */ }
  }
});

function machine() {
  const m = fakeMachine("m1", { server: true });
  // Not the harness's 2 s: on a busy machine the server ended between two lookups.
  m.termEnv = { THREADS_SERVER_IDLE_MS: "600000" };
  m.patient = true;
  homes.push(m.root);
  return m;
}
// A pane on a terminal that runs fg, once its first lookup is over.
async function open(terminal, fg, extra = {}) {
  H.state = {
    terminals: [{ address: terminal, status: "idle", name: "agent" }],
    panes: [{ pane: "a0", tab: "A", terminal, program: null }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal, debug: true }, shared: {},
  };
  H.hcBy = { [terminal]: JSON.stringify({ foreground: { cwd: CWD, ...fg }, cwd: CWD, ...extra }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  views.push(v);
  v.init(H.state.props, cx);
  await until(() => !v.resolving && v.res?.kind !== "resolving", "the pane's lookup", 2000);
  return { v, cx };
}
const plain = ({ ended, endedAt, ...res }) => ({ choices: [], ...res });
// The calls of the lookup's scripts on m1, and the requests sent to its server for op.
const lookups = () => H.log.filter((e) => e[0] === "exec-on" && /\/(locate|opencode)\.sh$/.test(String(e[3])) && e[4] !== "read").map((e) => e.slice(4));
const requests = (op) => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/rpc.sh")).map((e) => { try { return JSON.parse(e[4]); } catch { return {}; } }).filter((r) => r.op === op);

test("a pane on a machine with a session server sends one locate request, starts no lookup there, and finds what its own lookup finds", async () => {
  const m = machine();
  const root = m.root;
  const files = [1, 2, 3].map((n) => claude(root, n));
  for (const n of [1, 2]) { codex(root, n); pi(root, n); cursor(root, n); }
  opencode(root, 2);
  antigravity(root, 1);
  record(root, PID, 1);
  const cases = [
    [{ name: "claude", argv: ["claude"], pid: PID }],
    [{ name: "claude", argv: ["claude", "Fix the cart\nand its tests"], pid: PID + 1 }],
    [{ name: "zsh", argv: ["-zsh"], pid: PID + 1 }],
    [{ name: "claude", argv: ["claude", "--session-id", ID(9)], pid: PID + 1 }],
    [{ name: "codex", argv: ["codex", "resume", ID(1)], pid: PID + 1 }],
    [{ name: "codex", argv: ["codex"], pid: PID + 1 }],
    [{ name: "pi", argv: ["pi"] }],
    [{ name: "codex", argv: ["codex", "resume", ID(2)], pid: late.pid }],
    [{ name: "pi", argv: ["pi"], pid: late.pid }],
    [{ name: "cursor-agent", argv: ["cursor-agent"], pid: late.pid }],
    [{ name: "opencode", argv: ["opencode"] }, { title: "OC | Session 1" }],
    [{ name: "opencode", argv: ["opencode"], pid: late.pid }],
    [{ name: "agy", argv: ["agy", "--conversation", ID(1)] }],
  ];
  const kinds = [];
  for (const [fg, extra] of cases) {
    H.log = [];
    const asked = plain((await open("m1/t4", fg, extra)).v.res);
    // An agent other than Claude Code with no process to go by is the pane's own to look for.
    const its = fg.pid != null || fg.name === "claude";
    expect([requests("locate").length, lookups().length === 0], fg.argv.join(" ")).toEqual([its ? 1 : 0, its]);
    views.pop().close();
    // The same machine to a window that finds no server there.
    H.rpcHook = () => ({ code: 5, stdout: "", stderr: "no node\n" });
    delete globalThis.__agentThreadsWindow;
    H.log = [];
    const own = plain((await open("m1/t4", fg, extra)).v.res);
    expect(requests("locate")).toEqual([]);
    expect(lookups().length).toBeGreaterThan(0);
    expect(asked, fg.argv.join(" ")).toEqual(own);
    kinds.push(asked.kind);
    views.pop().close();
    H.rpcHook = null;
    delete globalThis.__agentThreadsWindow;
  }
  expect(files.length).toBe(3);
  expect(kinds).toEqual(["found", "found", "none", "pending", "found", "pending", "found", "found", "pending", "pending", "found", "pending", "found"]);
}, 300000);

test("on this computer, once the window's link is up, each lookup is one message on it and no process", async () => {
  const m = localMachine();
  const file = claude(m.root, 1);
  record(m.root, PID, 1);
  // The pane's own lookup, in the harness's home, finds the same file while no link is up yet.
  H.recordFiles[`/home/test/.claude/sessions/${PID}.json`] = JSON.stringify({ sessionId: ID(1) });
  const calls = [];
  H.locateHook = (args) => { calls.push(args[1]); return args[1] === "find" ? { code: 0, stdout: `${file}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" }; };
  const { v, cx } = await open("t4", { name: "claude", argv: ["claude"], pid: PID });
  expect(calls).toContain("find");
  await until(() => windowState().ws?.up && v.current()?.loaded && !v.resolving, "the link", 3000);
  calls.length = 0;
  const n = wsLog.length;
  v.resolve(cx);
  await until(() => !v.resolving, "the lookup", 2000);
  expect(v.res).toMatchObject({ kind: "found", file, id: ID(1), via: "record", guess: false, pid: PID });
  const sent = wsLog.slice(n).filter((e) => e.kind === "write").map((e) => JSON.parse(e.data)).filter((r) => r.op === "locate");
  expect(sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ harness: "claude", pid: PID, folders: [CWD], argv: ["claude"], labels: false });
  expect(calls).toEqual([]);
  // With the link's places taken the pane waits for none of them: it looks itself, this once.
  const link = windowState().ws;
  const out = link.out;
  link.out = 3;
  const n2 = wsLog.length;
  v.resolve(cx);
  await until(() => !v.resolving, "the lookup", 2000);
  link.out = out;
  expect(wsLog.slice(n2).filter((e) => e.kind === "write" && JSON.parse(e.data).op === "locate")).toEqual([]);
  expect(calls).toContain("find");
  expect(v.res).toMatchObject({ kind: "found", file, via: "record" });
  expect([...windowState().locateOff]).toEqual([]);
}, 120000);

test("a server from before the op, or one that answers with an error, leaves the lookup to the pane", async () => {
  const m = machine();
  const file = claude(m.root, 1);
  record(m.root, PID, 1);
  const fg = { name: "claude", argv: ["claude"], pid: PID };
  const { v, cx } = await open("m1/t4", fg);
  expect(requests("locate").length).toBe(1);
  const again = async () => { H.log = []; v.resolve(cx); await until(() => !v.resolving, "the lookup", 2000); return v.res; };
  H.rpcHook = (_on, req) => (req?.op === "locate" ? { id: req.id, v: 1, error: { code: "timeout", message: "the deadline passed", retry: "later" } } : null);
  expect(await again()).toMatchObject({ kind: "found", file, via: "record" });
  expect([requests("locate").length, lookups().length > 0]).toEqual([1, true]);
  // It is not asked again for a minute, nor is the machine taken for one with no server.
  H.rpcHook = null;
  expect(await again()).toMatchObject({ kind: "found", file, via: "record" });
  expect(requests("locate").length).toBe(0);
  const minute = () => { const off = windowState().locateOff; expect(off.get("m1") - Date.now()).toBeGreaterThan(50000); off.set("m1", 0); };
  minute();
  await again();
  expect([requests("locate").length, lookups().length]).toEqual([1, 0]);
  // One that Herdr ends at the limit of its own: it is not sent again after that.
  H.rpcHook = (_on, req) => { if (req?.op === "locate") throw new Error("hc exec: timed out"); return null; };
  expect(await again()).toMatchObject({ kind: "found", file, via: "record" });
  expect(requests("locate").length).toBe(1);
  expect(H.log.filter((e) => e[0] === "exec-time" && e[3] === "rpc.sh").map((e) => [e[2], JSON.parse(e[4]).deadline_ms])).toEqual([[8000, 4000]]);
  expect(windowState().machines.get("m1")?.m?.server).toBe(true);
  minute();
  // An answer that is no use holds for that process only.
  H.rpcHook = (_on, req) => (req?.op === "locate" ? { id: req.id, v: 1, ok: { kind: "found", id: ID(1), file, via: "cwd", guess: true, unsure: true, choices: [], watch: null, moved: false, copied: null, left_id: null, tried: [] } } : null);
  expect(await again()).toMatchObject({ kind: "found", file, via: "record", guess: false });
  expect([...windowState().locateOff].filter(([, till]) => till > Date.now()).map(([k]) => k)).toEqual([`m1|${PID}`]);
  windowState().locateOff.clear();
  H.rpcHook = null;
  delete windowState().machines.get("m1").m.serverCaps.locate;
  expect(await again()).toMatchObject({ kind: "found", file, via: "record" });
  expect([requests("locate").length, lookups().length > 0]).toEqual([0, true]);
}, 120000);

const Q = { harness: "claude", pid: 1, cwd: CWD, cwds: [CWD], argv: [], title: null, current: null, shown: null, left: null };
test("a lookup the op does not take is the pane's own, and an argument it would refuse goes as an empty one", () => {
  expect(locateAsk(Q)).toEqual({ harness: "claude", pid: 1, folders: [CWD], argv: [], title: null, current: null, shown: null, left: null, labels: false });
  expect(locateAsk({ ...Q, harness: "pi" }).labels).toBe(true);
  expect(locateAsk({ ...Q, argv: ["claude", "a\nb", "--resume", ID(1), "x".repeat(5000)], title: "a\u001bb" })).toMatchObject({ argv: ["claude", "", "--resume", ID(1), ""], title: null });
  // What an option names is not left out, nor the title that names OpenCode's session.
  for (const x of [{ harness: "pi", argv: ["pi", "--session", "/s/a\tb.jsonl"] }, { harness: "pi", argv: ["pi", "--session=/s/a\tb.jsonl"] }, { harness: "opencode", title: "OC | a\u001bb" }]) expect(locateAsk({ ...Q, ...x })).toBe(null);
  for (const x of [{ cwd: null }, { cwds: [CWD, "a\nb"] }, { cwds: Array(9).fill(CWD) }, { argv: Array(257).fill("x") }, { pid: 0 }, { harness: "amp" }, { shown: "a" }]) expect(locateAsk({ ...Q, ...x }), JSON.stringify(x).slice(0, 60)).toBe(null);
});

test("an answer that is not the op's is none, and a copy is told as the pane's own lookup tells it", () => {
  for (const x of [null, {}, { kind: "found" }, { kind: "found", choices: [], tried: [] }, { kind: "other", choices: [], tried: [] }]) expect(locateAnswer(x, Q)).toBe(null);
  const ok = { kind: "found", id: ID(2), file: "/s/2.jsonl", via: "record", guess: false, unsure: false, choices: [], watch: null, moved: true, copied: "named", left_id: null, tried: [] };
  expect(locateAnswer(ok, { ...Q, current: ID(1) })).toEqual({ kind: "found", id: ID(2), file: "/s/2.jsonl", via: "record", guess: false, choices: [], copyOf: ID(1), copied: "named", tried: [] });
  expect(locateAnswer({ ...ok, moved: false, copied: "left", left_id: ID(1) }, Q)).toMatchObject({ copied: "left", leftId: ID(1) });
});

test("where the op is more careful than the pane's own lookup, the pane looks itself", () => {
  const ok = { kind: "found", id: ID(2), file: "/s/2.jsonl", via: "daemon", guess: false, unsure: false, choices: [], watch: null, moved: false, copied: null, left_id: null, tried: [] };
  // No process to go by, for an agent whose session is known by its process.
  for (const harness of ["codex", "pi", "cursor", "opencode", "antigravity"]) expect(locateAsk({ ...Q, harness, pid: null })).toBe(null);
  expect(locateAsk({ ...Q, pid: null })).not.toBe(null);
  // A guess for want of seeing enough of the machine; any other is the pane's own guess too.
  for (const harness of ["claude", "codex", "pi", "cursor", "opencode"]) {
    expect(locateAnswer({ ...ok, guess: true, unsure: true }, { ...Q, harness })).toBe(null);
    expect(locateAnswer({ ...ok, guess: true, unsure: false }, { ...Q, harness })?.guess).toBe(true);
  }
  // The file a Pi command line names, not there yet: the pane shows it and waits.
  const pending = { ...ok, kind: "pending", file: null, via: "argv", watch: "/s" };
  expect(locateAnswer(pending, { ...Q, harness: "pi" })).toBe(null);
  expect(locateAnswer({ ...pending, via: null, id: null }, { ...Q, harness: "pi" })?.kind).toBe("pending");
  expect(locateAnswer(pending, Q)?.kind).toBe("pending");
  // The shown session's id in another file.
  const shown = { ...Q, current: ID(2), shown: "/t/2.jsonl" };
  expect(locateAnswer(ok, shown)).toBe(null);
  expect(locateAnswer(ok, { ...shown, shown: "/s/2.jsonl" })?.file).toBe("/s/2.jsonl");
});

test("one lost answer of another machine's server is asked for again after 5 s, and that server is asked next time too", async () => {
  const ok = { kind: "found", id: ID(2), file: "/s/2.jsonl", via: "record", guess: false, unsure: false, choices: [], watch: null, moved: false, copied: null, left_id: null, tried: [] };
  const real = Date.now;
  const sent = [];
  const at = { on: "m7", dir: "/x" };
  const send = (fields, ms) => { sent.push([fields.deadline_ms, ms]); return sent.length === 1 ? new Promise(() => {}) : Promise.resolve({ code: 0, stdout: JSON.stringify({ id: 0, v: 1, ok }) }); };
  try {
    const r = askLocate(at, 1, Q, send);
    askAgain();
    expect(sent.length).toBe(1);
    Date.now = () => real() + EARLY_MS;
    askAgain();
    expect((await r)?.id).toBe(ID(2));
    expect((await askLocate(at, 1, Q, send))?.id).toBe(ID(2));
    // Each with an end of its own, well before Herdr's 30 s.
    expect(sent).toEqual([[4000, 8000], [4000, 8000], [4000, 8000]]);
  } finally { Date.now = real; windowState().locateOff?.clear(); }
});

test("on a machine with no room for one more command the request waits, and the pane starts no lookup of its own", async () => {
  const m = machine();
  claude(m.root, 1);
  record(m.root, PID, 1);
  const { v, cx } = await open("m1/t1", { name: "claude", argv: ["claude"], pid: PID });
  expect([v.res.kind, v.res.id]).toEqual(["found", ID(1)]);
  const none = { current: () => null };
  const look = async (room) => {
    m.full = true;
    const n = requests("locate").length;
    v.resolve(cx);
    const quick = setInterval(() => askFree(none, null, Date.now() + BUSY_MS), 20);
    try {
      await until(() => requests("locate").length > n + 2, "the request made again", 2000);
      if (room) m.full = false;
      await until(() => !v.resolving, "the pane's lookup", 2000);
    } finally { clearInterval(quick); m.full = false; }
  };
  // Room after a moment; none in all that time; and the next lookup, which asks the server again.
  await look(true);
  expect([v.res.kind, v.res.unsure, lookups()]).toEqual(["found", false, []]);
  await look(false);
  expect([v.res.kind, v.res.unsure, lookups()]).toEqual(["found", true, []]);
  const n = requests("locate").length;
  v.resolve(cx);
  await until(() => !v.resolving, "the pane's lookup", 2000);
  expect([v.res.kind, v.res.unsure, requests("locate").length - n, lookups()]).toEqual(["found", false, 1, []]);
});

test("a refusal of the early second request, after the first one failed, does not undo what the pane's own lookup finds", async () => {
  const m = machine();
  claude(m.root, 1);
  record(m.root, PID, 1);
  const { v, cx } = await open("m1/t1", { name: "zsh", argv: ["-zsh"], pid: PID + 5 });
  H.hcBy = { "m1/t1": JSON.stringify({ foreground: { cwd: CWD, name: "claude", argv: ["claude"], pid: PID }, cwd: CWD }) };
  const none = { current: () => null };
  const again = () => askFree(none, null, Date.now() + BUSY_MS);
  let n = 0;
  let fail;
  H.rpcHook = (_on, req) => {
    if (req?.op !== "locate") return null;
    if (++n === 1) return new Promise((_, no) => { fail = no; });
    throw new Error("`herdr.exec`: 16 execs are running already");
  };
  try {
    H.log = [];
    v.resolve(cx);
    await until(() => n === 1, "the first request", 2000);
    askAgain(Date.now() + EARLY_MS);
    await until(() => n === 2, "the second request", 2000);
    // Refused each time but the last, which comes while the pane's own lookup runs.
    while (n < 10) { const k = n; again(); await until(() => n > k, "the second request made again", 2000); }
    fail(new Error("timed out after 8 s"));
    await until(() => lookups().length > 0, "the pane's own lookup", 2000);
    again();
    await until(() => !v.resolving, "the end of the lookup", 3000);
    expect([v.res.kind, v.res.id, v.res.unsure]).toEqual(["found", ID(1), false]);
  } finally { H.rpcHook = null; windowState().locateOff?.clear(); }
});
