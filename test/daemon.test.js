// bun test: sessions another process holds. Plain codex runs its session in Codex's app-server
// daemon (codex --no-daemon keeps it in the terminal's process), claude attach opens a claude
// --bg session, and opencode attach uses a server's sessions. Synthetic paths and ids only; the
// stand-in processes are sleep and bun, renamed with exec -a, and the scripts look them up with
// stand-ins for pgrep and lsof (proc-tools.js).
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { procTools } from "./proc-tools.js";
import { pickCodexDaemon, claudeAttach, opencodeAttach } from "../mods/agent-threads/harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const locator = join(root, "mods/agent-threads/locate.sh");
const oc = join(root, "mods/agent-threads/core/opencode.sh");
const ID = "00000000-0000-4000-8000-0000000000d1";
const ID2 = "00000000-0000-4000-8000-0000000000d2";
const SUB = "00000000-0000-4000-8000-0000000000d3";
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (args, env = {}) => {
  try { return execFileSync("sh", args, { encoding: "utf8", env: { ...process.env, ...env } }).trim(); } catch { return null; }
};

// A rollout whose first line is the session_meta Codex writes.
function rollout(dir, id, cwd, ts, extra = {}) {
  const f = join(dir, `rollout-2026-11-12T09-25-46-${id}.jsonl`);
  writeFileSync(f, `${JSON.stringify({ timestamp: ts, type: "session_meta", payload: { id, timestamp: ts, cwd, ...extra } })}\n`);
  return f;
}

// A process that holds the files open on fds 3, 4, ..., named argv0.
function holder(files, argv0, cwd) {
  const opens = files.map((f, i) => `exec ${i + 3}<"${f}"; `).join("");
  return spawn("bash", ["-c", `${opens}exec -a "${argv0}" sleep 30`], { cwd, stdio: "ignore" });
}

// Until each stand-in is what it stands for, read from ps instead of after a fixed pause: a
// holder once bash has opened its files and exec'd sleep under its new name (before the
// exec its command line is bash's, which also holds that name), a named codex once it runs.
// On a busy machine that can take longer than any pause picked for an idle one. The bound
// only ends a run whose processes never start.
async function started(procs) {
  const ok = ([p, name]) => (run(["-c", `ps -o args= -p ${p.pid}`]) ?? "").startsWith(name);
  for (let i = 0; !procs.every(ok); i++) {
    if (i >= 600) throw new Error("the stand-in processes never started");
    await wait(25);
  }
}

// A process whose name is codex (pgrep -x codex): a copy of bash with that name, waiting on
// a sleep in the background (so bash does not exec sleep, which would rename it). A copy of
// sleep will not do: on Linux it can be coreutils' one binary for every tool, which goes by
// its name and fails as "codex". The trap ends the sleep with bash: kill() reaches bash only,
// and a bare "sleep 30; :" left the sleep running for its 30 s after the test.
function namedCodex(cwd) {
  const bin = join(tmp("threads-codex-bin-"), "codex");
  copyFileSync(execFileSync("sh", ["-c", "command -v bash"], { encoding: "utf8" }).trim(), bin);
  chmodSync(bin, 0o755);
  const p = spawn(bin, ["-c", "trap 'kill $! 2>/dev/null; exit 0' TERM INT HUP; sleep 30 & wait"], { cwd, stdio: "ignore" });
  p.bin = bin; // its command line starts with this (started)
  return p;
}

test("pickCodexDaemon: the folder's terminal session that began after the process, newest written", () => {
  const start = Date.parse("2026-11-12T15:25:00Z");
  const f = (id, cwd, ts, mtime, extra = {}) => ({ path: `/s/rollout-x-${id}.jsonl`, cwd, ts, mtime, sub: false, origin: "codex-tui", ...extra });
  const shop = ["/home/dev/shop"];
  const mine = f(ID, "/home/dev/shop", "2026-11-12T15:25:46Z", 3000);
  const files = [
    mine,
    f(SUB, "/home/dev/shop", "2026-11-12T15:26:00Z", 9000, { sub: true }), // a subagent's thread
    f(ID2, "/home/dev/other", "2026-11-12T15:27:00Z", 8000), // another folder
    f("old", "/home/dev/shop", "2026-11-10T09:00:00Z", 7000), // began before the process
    f("app", "/home/dev/shop", "2026-11-12T15:28:00Z", 9500, { origin: "Codex Desktop" }), // the ChatGPT app's
  ];
  expect(pickCodexDaemon(files, shop, start)).toEqual({ file: mine.path, guess: false, choices: [] });
  // The 5 s allowance for the clocks.
  expect(pickCodexDaemon([mine], shop, Date.parse("2026-11-12T15:25:50Z")).file).toBe(mine.path);
  // After /new: the newer session, exact while no other Codex runs in the folder.
  const next = f(ID2, "/home/dev/shop", "2026-11-12T15:40:00Z", 5000);
  expect(pickCodexDaemon([...files, next], shop, start)).toEqual({ file: next.path, guess: false, choices: [] });
  // Another Codex terminal in the folder: a guess even with one session (it can be the
  // other terminal's), with the choices newest first.
  expect(pickCodexDaemon(files, shop, start, { peers: 1 })).toEqual({ file: mine.path, guess: true, choices: [mine] });
  const two = pickCodexDaemon([...files, next], shop, start, { peers: 1 });
  expect(two.guess).toBe(true);
  expect(two.file).toBe(next.path);
  expect(two.choices.map((c) => c.path)).toEqual([next.path, mine.path]);
  // ... and it stays on the session the pane shows while that one fits, whichever wrote last.
  expect(pickCodexDaemon([...files, next], shop, start, { peers: 1, current: ID }).file).toBe(mine.path);
  // A fresh Codex with no session yet waits: older sessions are not its own.
  const later = Date.parse("2026-11-12T16:00:00Z");
  expect(pickCodexDaemon(files, shop, later)).toEqual({ file: null, guess: false, choices: [] });
  // codex resume (--last, or the picker): the folder's newest written, a guess.
  const resumed = pickCodexDaemon(files, shop, later, { resumed: true });
  expect(resumed.guess).toBe(true);
  expect(resumed.file).toBe("/s/rollout-x-old.jsonl");
  expect(resumed.choices.map((c) => c.path)).toEqual(["/s/rollout-x-old.jsonl", mine.path]);
  // Nothing in the folder, or nothing held.
  expect(pickCodexDaemon(files, ["/home/dev/none"], start)).toEqual({ file: null, guess: false, choices: [] });
  expect(pickCodexDaemon([], shop, start).file).toBe(null);
  // Either spelling of the folder (/tmp and /private/tmp on macOS), and a file with no origin.
  expect(pickCodexDaemon([f(ID, "/private/tmp/shop", "2026-11-12T15:25:46Z", 1, { origin: null })], ["/tmp/shop", "/private/tmp/shop"], start).file).toBe(`/s/rollout-x-${ID}.jsonl`);
});

test("claudeAttach and opencodeAttach read the command line", () => {
  expect(claudeAttach(["claude", "attach", "ced9fc4f"])).toBe("ced9fc4f");
  expect(claudeAttach(["claude", "attach", "review"])).toBe("review");
  expect(claudeAttach(["claude", "attach"])).toBe(null);
  expect(claudeAttach(["claude", "--resume", ID])).toBe(null);
  expect(claudeAttach(["claude", "-p", "please attach the file", "attach"])).toBe(null);
  expect(opencodeAttach(["opencode", "attach", "http://127.0.0.1:4096"])).toEqual({ url: "http://127.0.0.1:4096", dir: null, port: 4096, local: true });
  expect(opencodeAttach(["opencode", "attach", "http://localhost:4096", "--dir", "/home/dev/shop", "-s", "ses_1"]).dir).toBe("/home/dev/shop");
  expect(opencodeAttach(["opencode", "attach", "--dir=/home/dev/shop", "https://box.example:8443"])).toEqual({ url: "https://box.example:8443", dir: "/home/dev/shop", port: 8443, local: false });
  expect(opencodeAttach(["opencode"])).toBe(null);
  expect(opencodeAttach(["opencode", "attach"])).toBe(null);
});

test("locate.sh finds a Codex session in either mode: held by the terminal's process or by the daemon", async () => {
  const sessions = tmp("threads-codex-held-");
  const cwd = "/home/dev/shop";
  const mine = rollout(sessions, ID, cwd, "2026-11-12T15:25:46Z", { originator: "codex-tui" });
  const sub = rollout(sessions, SUB, cwd, "2026-11-12T15:26:00Z", { source: { subagent: { thread_spawn: {} } } });
  // codex --no-daemon: the terminal's own process holds the file (codex-open, as before).
  const own = holder([mine, sub], "codex --no-daemon", sessions);
  // Plain codex: the daemon holds it, and the terminal's process holds none.
  const daemon = holder([mine, sub], "codex app-server --listen unix:// --managed-daemon", sessions);
  const loop = holder([], "codex app-server daemon pid-update-loop", sessions);
  // The plain codex client, in another folder: on macOS exec -a renames the process too,
  // so here it would count as a peer.
  const client = holder([], "codex", tmp("threads-codex-client-"));
  // Two processes named codex in the folder, for codex-peers.
  const peerA = namedCodex(sessions);
  const peerB = namedCodex(sessions);
  const tools = procTools();
  const PATH = tools.path;
  for (const p of [own, daemon]) tools.add(p, { cwd: sessions, files: [mine, sub] });
  tools.add(loop, { cwd: sessions });
  tools.add(client);
  for (const p of [peerA, peerB]) tools.add(p, { name: "codex", cwd: sessions });
  try {
    await started([[own, "codex --no-daemon"], [daemon, "codex app-server"], [loop, "codex app-server daemon"], [client, "codex"], [peerA, peerA.bin], [peerB, peerB.bin]]);
    for (const p of [own, daemon, loop, client, peerA, peerB]) expect(p.exitCode).toBe(null);
    expect(run([locator, "codex-open", String(own.pid)], { PATH })).toBe(mine);
    expect(run([locator, "codex-open", String(client.pid)], { PATH })).toBeFalsy();
    // The daemons, found by their command line; the pid-update loop is not one.
    const pids = (run([locator, "codex-daemons"]) ?? "").split("\n");
    expect(pids).toContain(String(daemon.pid));
    expect(pids).not.toContain(String(loop.pid));
    expect(pids).not.toContain(String(client.pid));
    // The files the daemon holds (only this daemon here), then each one's first line.
    const env = { PATH, THREADS_CODEX_DAEMONS: String(daemon.pid) };
    const paths = (run([locator, "codex-held"], env) ?? "").split("\n").filter(Boolean);
    expect(paths.sort()).toEqual([mine, sub].sort());
    const lines = (run([locator, "codex-meta", ...paths]) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.path, l.cwd, l.ts, l.sub, l.origin]).sort()).toEqual([[mine, cwd, "2026-11-12T15:25:46Z", false, "codex-tui"], [sub, cwd, "2026-11-12T15:26:00Z", true, null]].sort());
    expect(lines.every((l) => l.mtime > 0)).toBe(true);
    expect(pickCodexDaemon(lines, [cwd], Date.parse("2026-11-12T15:25:00Z")).file).toBe(mine);
    const mt = (run([locator, "mtimes", mine, join(sessions, "gone.jsonl")]) ?? "").split("\n");
    expect(mt.length).toBe(1);
    expect(mt[0].endsWith(` ${mine}`)).toBe(true);
    // A daemon that holds nothing.
    expect(run([locator, "codex-held"], { PATH, THREADS_CODEX_DAEMONS: String(loop.pid) })).toBe(null);
    // Peers: the other codex in the folder counts, not the asking one; elsewhere none.
    expect(run([locator, "codex-peers", String(peerA.pid), sessions], { PATH })).toBe("1");
    expect(run([locator, "codex-peers", String(peerA.pid), "/home/dev/none"], { PATH })).toBe("0");
  } finally {
    for (const p of [own, daemon, loop, client, peerA, peerB]) p.kill();
  }
  // Each locate.sh call above runs ps and lsof, which take a while on a busy or slow machine,
  // more than bun's 5 s default for the whole test. The limit only ends a hung run.
}, 60000);

// A launcher runs the real program as a child (npm's codex is node running the binary): the
// launcher holds no session file, its child does, and codex-open is given the launcher's pid,
// the one in the terminal. Without the child lookup (pgrep -P) it finds nothing.
test("locate.sh codex-open finds the session file a launcher's child holds", async () => {
  const sessions = tmp("threads-codex-launch-");
  const mine = rollout(sessions, ID2, "/home/dev/shop", "2026-11-12T15:25:46Z", { originator: "codex-tui" });
  const pidFile = join(sessions, "child.pid");
  const tools = procTools();
  const launcher = spawn("bash", ["-c", `trap 'kill $! 2>/dev/null; exit 0' TERM INT HUP; bash -c 'exec 3<"${mine}"; exec -a codex-real sleep 30' & echo $! > "${pidFile}"; wait`], { cwd: sessions, stdio: "ignore" });
  try {
    // Until the child runs under its new name (it has then opened the file), read from ps.
    // The bound only ends a run whose child never starts.
    let child = null;
    for (let i = 0; !child; i++) {
      if (i >= 600) throw new Error("the launcher's child never started");
      const kid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
      if (kid && (run(["-c", `ps -o args= -p ${kid}`]) ?? "").startsWith("codex-real")) child = kid;
      else await wait(25);
    }
    tools.add(launcher, { cwd: sessions });
    tools.add(child, { parent: launcher.pid, cwd: sessions, files: [mine] });
    expect(run([locator, "codex-open", String(launcher.pid)], { PATH: tools.path })).toBe(mine);
  } finally {
    launcher.kill();
  }
  // ps, pgrep and lsof take a while on a busy or slow machine. The limit only ends a hung run.
}, 60000);

test("locate.sh claude-bg names a live claude --bg session by id start, then name, then one name holding the words", () => {
  const dir = tmp("threads-claude-sessions-");
  const live = process.pid;
  const OTHER = "00000000-0000-4000-8000-0000000000d4";
  const A = "00000000-0000-4000-8000-0000000000a1";
  const B = "00000000-0000-4000-8000-0000000000b2";
  const rec = (file, o) => writeFileSync(join(dir, file), JSON.stringify(o));
  rec("1.json", { pid: live, kind: "bg", sessionId: ID, name: "Review the cart" });
  rec("2.json", { pid: live, kind: "interactive", sessionId: OTHER, name: "review" });
  rec("3.json", { pid: live, kind: "bg", sessionId: A, name: "Code review" });
  // A stopped session's record left behind: its process is gone.
  rec("4.json", { pid: 999999, kind: "bg", sessionId: B, name: "Deploy" });
  mkdirSync(join(dir, "sub"));
  expect(run([locator, "claude-bg", dir, ID.slice(0, 36)])).toBe(ID);
  expect(run([locator, "claude-bg", dir, A.slice(0, 36)])).toBe(A);
  // A whole name, case aside, before a part of one.
  expect(run([locator, "claude-bg", dir, "code REVIEW"])).toBe(A);
  expect(run([locator, "claude-bg", dir, "cart"])).toBe(ID);
  // Part of two names: nothing, rather than a pick.
  expect(run([locator, "claude-bg", dir, "review"])).toBe(null);
  // Only background sessions, and only live ones.
  expect(run([locator, "claude-bg", dir, OTHER])).toBe(null);
  expect(run([locator, "claude-bg", dir, "deploy"])).toBe(null);
  expect(run([locator, "claude-bg", dir, B])).toBe(null);
  expect(run([locator, "claude-bg", dir, ""])).toBe(null);
});

test("opencode.sh server-dir names the folder of the local OpenCode server on a port", async () => {
  const dir = tmp("threads-oc-server-");
  // The system picks a free port and the stand-in says which: a port this test picked could be one
  // another program held, a connection out included, and the stand-in then ended at its start.
  const server = spawn("bash", ["-c", `exec -a "opencode serve" "${process.execPath}" -e 'console.log(Bun.serve({ port: 0, fetch: () => new Response("") }).port); setTimeout(() => {}, 60000)'`], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
  const port = Number(await new Promise((resolve) => { server.stdout.once("data", resolve); server.once("exit", () => resolve(0)); }));
  expect(port).toBeGreaterThan(0);
  const tools = procTools();
  tools.add(server, { cwd: dir, port });
  const PATH = tools.path;
  try {
    let out = null;
    for (let k = 0; k < 30 && !out; k++) { await wait(200); out = run([oc, "server-dir", String(port)], { PATH }); }
    expect(out).toBe(dir);
    expect(run([oc, "server-dir", String(port + 1)], { PATH })).toBe(null);
    expect(run([oc, "server-dir", "x"], { PATH })).toBe(null);
  } finally {
    server.kill();
  }
});
