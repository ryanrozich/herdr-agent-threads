// bun test: the session server's op `locate` (issue 441): which session an agent process is in,
// for a client that knows its pid, folder, command line and agent kind and runs no lookup of its
// own. Made-up homes (test/locate-homes.js); the processes are sleep under another name, or pids
// no process has. What a pane's own lookup gives, by the same code, is in locate-pane.test.js.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { antigravity, at, claude, codex, cursor, CWD, homeEnv, ID, openCodeId, opencode, pi, record } from "./locate-homes.js";

setDefaultTimeout(TEST_LIMIT_MS);

const PID = 99999442;
const mod = join(import.meta.dir, "../mods/agent-threads");
const newHome = () => realpathSync(mkdtempSync(join(tmpdir(), "threads-locate-")));

let servers = [];
let procs = [];
afterEach(() => {
  for (const s of servers) s.close();
  for (const p of procs) p.kill("SIGKILL");
  servers = [];
  procs = [];
});
function serve(home, env = {}) {
  const s = createServer({ hash: "test", env: homeEnv(home, env) });
  servers.push(s);
  return s;
}
let n = 0;
const ask = async (s, fields, v = 1) => JSON.parse(await s.handle(JSON.stringify({ id: `l-${++n}`, v, op: "locate", ...fields })));
const find = async (s, fields) => { const r = await ask(s, fields); expect(r.error).toBe(undefined); return r.ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A process that holds the files open, under another name, once it goes by that name.
async function holding(files, name) {
  const p = spawn("bash", ["-c", `${files.map((f, i) => `exec ${i + 3}<"${f}"; `).join("")}exec -a "${name}" sleep 60`], { stdio: "ignore" });
  procs.push(p);
  for (let i = 0; i < 400 && !spawnSync("ps", ["-o", "args=", "-p", String(p.pid)], { encoding: "utf8" }).stdout.startsWith(name); i++) await sleep(25);
  return p;
}

// Every path under a folder with its size and last write.
function listing(dir) {
  return readdirSync(dir, { recursive: true }).sort().map((f) => { const s = lstatSync(join(dir, f)); return `${f} ${s.isDirectory() ? "dir" : s.size} ${s.mtimeMs}`; });
}

test("a claude process with one session, by its pid, folder, command line and agent: that session, found and no guess", async () => {
  const home = newHome();
  const file = claude(home, 1);
  record(home, 4242, 1);
  const r = await find(serve(home), { harness: "claude", pid: 4242, folders: [CWD], argv: ["claude"] });
  expect(r).toEqual({
    kind: "found", id: ID(1), file, via: "record", guess: false, unsure: false, choices: [], watch: null, moved: false, copied: null, left_id: null,
    tried: [
      { what: "Session id in arguments", detail: "no --resume or --session-id", ok: false },
      { what: "Live session record", detail: "~/.claude/sessions/4242.json · 00000000", ok: true },
    ],
  });
});

test("a folder with three sessions and no process that names one: all three, newest first, each with its last write and label", async () => {
  const home = newHome();
  // Written out of order: the last write orders them, not the name.
  const files = Object.fromEntries([2, 3, 1].map((k) => [k, claude(home, k, [`Fix the cart\n  of  shop ${k}`, "And the tests"])]));
  const s = serve(home);
  const r = await find(s, { folders: [CWD] });
  expect(r).toMatchObject({ kind: "none", id: null, file: null, guess: false });
  expect(r.choices).toEqual([3, 2, 1].map((k) => ({ id: ID(k), file: files[k], mtime: at(k), size: lstatSync(files[k]).size, label: `Fix the cart of shop ${k}` })));
  // The same for a claude that runs there and names none: the newest, as a guess.
  const g = await find(s, { harness: "claude", pid: PID, folders: [CWD], argv: ["claude"] });
  expect(g).toMatchObject({ kind: "found", id: ID(3), file: files[3], via: "cwd", guess: true });
  expect(g.choices).toEqual(r.choices);
  // A client that draws no names has none read.
  expect((await find(s, { folders: [CWD], labels: false })).choices).toEqual(r.choices.map((c) => ({ ...c, label: null })));
});

test("a claude that has written nothing yet is waited for, and a folder with no session gives none", async () => {
  const home = newHome();
  const s = serve(home);
  expect(await find(s, { harness: "claude", folders: [CWD], argv: ["claude", "--session-id", ID(7)] })).toMatchObject({ kind: "pending", id: ID(7), file: null, via: "argv", watch: join(home, ".claude/projects") });
  expect(await find(s, { folders: [CWD] })).toMatchObject({ kind: "none", id: null, file: null, choices: [], watch: null });
  expect(await find(s, {})).toMatchObject({ kind: "none", choices: [], tried: [{}, {}, { detail: "the terminal reports no folder" }] });
});

test("the copy Claude Code went on in: moved, for the session the client shows", async () => {
  const home = newHome();
  const turns = ["One", "Two", "Three"];
  const shown = claude(home, 1, turns);
  const file = claude(home, 2, [...turns, "Four"]);
  record(home, PID, 2);
  const s = serve(home);
  const q = { harness: "claude", pid: PID, folders: [CWD], argv: ["claude"] };
  expect(await find(s, { ...q, current: ID(1), shown })).toMatchObject({ kind: "found", id: ID(2), file, moved: true, copied: "named", left_id: null });
  // Back in the one the client left for it.
  record(home, PID, 1);
  expect(await find(s, { ...q, argv: ["claude", "--fork-session"], current: ID(2), shown: file, left: shown })).toMatchObject({ id: ID(2), copied: "left", left_id: ID(1) });
  expect(await find(s, q)).toMatchObject({ id: ID(2), moved: false, copied: "left", left_id: ID(1) });
});

test("Codex: the session a process holds open, and else the one its command line resumes", async () => {
  const home = newHome();
  const file = codex(home, 1);
  const p = await holding([file], "codex");
  const s = serve(home);
  const r = await find(s, { harness: "codex", pid: p.pid, folders: [CWD], argv: ["codex"] });
  expect(r).toMatchObject({ kind: "found", id: ID(1), file, via: "open file", guess: false, choices: [] });
  expect(await find(s, { harness: "codex", folders: [CWD], argv: ["codex", "resume", ID(1)] })).toMatchObject({ kind: "found", id: ID(1), file, via: "argv", guess: false });
  expect(await find(s, { harness: "codex", folders: [CWD], argv: ["codex"] })).toMatchObject({ kind: "pending", id: null, watch: join(home, ".codex/sessions") });
});

test("Codex: two sessions its daemon holds, resumed by the picker: a guess, with both by their first prompts", async () => {
  const home = newHome();
  const files = [2, 1].map((k) => codex(home, k));
  const p = await holding(files, "codex app-server");
  const s = serve(home, { THREADS_CODEX_DAEMONS: String(p.pid) });
  // A codex begun long after both sessions.
  const late = await holding([], "codex");
  const r = await find(s, { harness: "codex", pid: late.pid, folders: [CWD], argv: ["codex", "resume"] });
  expect(r).toMatchObject({ kind: "found", id: ID(2), file: files[0], via: "daemon", guess: true });
  expect(r.choices).toEqual([2, 1].map((k, i) => ({ id: ID(k), file: files[i], mtime: at(k), size: null, label: `Prompt of session ${k}` })));
});

test("Pi, Cursor, OpenCode and Antigravity: the session each one's command line, title or folder names", async () => {
  const home = newHome();
  const [p2, p1] = [2, 1].map((k) => pi(home, k));
  const [c2, c1] = [2, 1].map((k) => cursor(home, k));
  const db = opencode(home, 2);
  const agy = antigravity(home, 1);
  const s = serve(home);
  const folders = [CWD];
  expect(await find(s, { harness: "pi", folders, argv: ["pi"] })).toMatchObject({ kind: "found", id: ID(2), file: p2, via: "cwd", guess: true });
  expect(await find(s, { harness: "pi", folders, argv: ["pi", "--session", ID(1)] })).toMatchObject({ kind: "found", id: ID(1), file: p1, via: "argv" });
  expect(await find(s, { harness: "cursor", folders, argv: ["cursor-agent", "--resume", ID(1)] })).toMatchObject({ kind: "found", id: ID(1), file: c1, via: "argv" });
  expect(await find(s, { harness: "cursor", folders, argv: ["cursor-agent"] })).toMatchObject({ kind: "found", id: ID(2), file: c2, via: "cwd", guess: true });
  expect(await find(s, { harness: "opencode", folders, argv: ["opencode"], title: "OC | Session 1" })).toMatchObject({ kind: "found", id: openCodeId(1), file: `${db}#${openCodeId(1)}`, via: "title", guess: false });
  expect(await find(s, { harness: "antigravity", folders, argv: ["agy", "--conversation", ID(1)] })).toMatchObject({ kind: "found", id: ID(1), file: agy, via: "argv" });
  // One begun after every session: none is its own yet, and the folder's are choices.
  const late = spawn("sleep", ["60"], { stdio: "ignore" });
  procs.push(late);
  const r = await find(s, { harness: "pi", pid: late.pid, folders, argv: ["pi"] });
  expect(r).toMatchObject({ kind: "pending", id: null, file: null });
  expect(r.choices).toEqual([{ id: ID(2), file: p2, mtime: at(2), size: null, label: "Prompt of session 2" }, { id: ID(1), file: p1, mtime: at(1), size: null, label: "Prompt of session 1" }]);
});

test("each field out of its limits is refused, by name, before anything runs", async () => {
  const home = newHome();
  // A sh that says it ran.
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "sh"), `#!/bin/bash\n: > "${home}/ran"\n`);
  chmodSync(join(bin, "sh"), 0o755);
  const s = serve(home, { PATH: `${bin}:${process.env.PATH}` });
  const bad = [
    ["harness", "amp"], ["harness", 7],
    ["pid", 0], ["pid", -1], ["pid", 1.5], ["pid", "4242"], ["pid", 2 ** 31],
    ["folders", CWD], ["folders", ["acme-web"]], ["folders", [""]], ["folders", [7]], ["folders", ["/w/a\nb"]], ["folders", [`/${"w".repeat(4096)}`]], ["folders", Array(9).fill(CWD)],
    ["argv", "claude"], ["argv", [7]], ["argv", ["claude", "a\u0000b"]], ["argv", ["claude", "a\u001bb"]], ["argv", ["claude", "a\u0085b"]], ["argv", ["x".repeat(4097)]], ["argv", Array(257).fill("x")],
    ["title", 7], ["title", "a\tb"], ["title", "x".repeat(4097)],
    ["current", 7], ["current", "a\nb"], ["current", "x".repeat(4097)],
    ["shown", "session.jsonl"], ["shown", "-n"], ["shown", "/w/a\rb"], ["left", 7], ["left", "../x"],
    ["labels", 0], ["labels", "no"],
  ];
  for (const [k, x] of bad) {
    const r = await ask(s, { folders: [CWD], [k]: x });
    expect(r.error?.code, `${k} ${JSON.stringify(x).slice(0, 40)}`).toBe("bad_request");
    expect(r.error.message).toStartWith(k);
    expect(r.error.retry).toBe("no");
  }
  expect((await ask(s, { folders: [CWD], folder: CWD }, 2)).error).toMatchObject({ code: "bad_request", message: 'unknown field "folder"' });
  expect(existsSync(join(home, "ran"))).toBe(false);
  // At the limits, and with every field null, it is a request.
  await find(s, { pid: 2 ** 31 - 1, folders: Array(8).fill(`/${"w".repeat(4095)}`), argv: Array(256).fill("x".repeat(4096)), title: "x".repeat(4096), current: "x", shown: "/x", left: "/y" });
  await find(s, { harness: null, pid: null, folders: null, argv: null, title: null, current: null, shown: null, left: null });
  expect(existsSync(join(home, "ran"))).toBe(true);
});

// An lsof that says its pid and stays: codex-open, a lookup's first script for Codex, waits on it.
function stuck(home) {
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "lsof"), `#!/bin/sh\necho $$ >> "${home}/pids"\nexec sleep 300\n`);
  chmodSync(join(bin, "lsof"), 0o755);
  const pids = () => (existsSync(join(home, "pids")) ? readFileSync(join(home, "pids"), "utf8").trim().split("\n").filter(Boolean).map(Number) : []);
  return { env: { PATH: `${bin}:${process.env.PATH}` }, pids };
}
// Waits until every one of them is gone, then until a next script would have started.
async function gone(pids) {
  for (let i = 0; i < 200 && pids().some(alive); i++) await sleep(25);
  expect(pids().filter(alive)).toEqual([]);
  await sleep(500);
  expect(pids().length).toBe(1);
}

test("deadline_ms ends the lookup and the script it runs, and no next one starts", async () => {
  const home = newHome();
  const { env, pids } = stuck(home);
  const s = serve(home, env);
  const asked = ask(s, { harness: "codex", pid: PID, folders: [CWD], argv: ["codex"], deadline_ms: 4000 });
  expect((await asked).error).toMatchObject({ code: "timeout" });
  expect(pids().length).toBe(1);
  await gone(pids);
});

test("cancel ends the lookup and the script it runs, and no next one starts", async () => {
  const home = newHome();
  const { env, pids } = stuck(home);
  const s = serve(home, env);
  const asked = ask(s, { id: "stuck", harness: "codex", pid: PID, folders: [CWD], argv: ["codex"] });
  for (let i = 0; i < 400 && !pids().length; i++) await sleep(25);
  expect(pids().map(alive)).toEqual([true]);
  expect(JSON.parse(await s.handle(JSON.stringify({ id: "c", v: 1, op: "cancel", target: "stuck" }))).ok).toEqual({ target: "stuck", found: true });
  expect((await asked).error).toMatchObject({ code: "cancelled" });
  await gone(pids);
});

test("a lookup writes nothing in the home, and no script it runs reads a process's environment", async () => {
  const home = newHome();
  for (const k of [1, 2]) { claude(home, k); codex(home, k); pi(home, k); cursor(home, k); }
  record(home, PID, 1);
  opencode(home, 2);
  antigravity(home, 1);
  const before = listing(home);
  const s = serve(home);
  for (const harness of [null, "claude", "codex", "opencode", "pi", "cursor", "antigravity"]) await find(s, { harness, pid: PID, folders: [CWD], argv: [] });
  expect(listing(home)).toEqual(before);
  // The word is written with a bracket: herdr-still-proc.test.js lets no file under test/ name it.
  for (const f of ["core/locate.js", "locate.sh", "core/opencode.sh"]) expect(readFileSync(join(mod, f), "utf8"), f).not.toMatch(/\/envir[o]n\b|\bps\s+-?[a-zA-Z]*[eE]\b(?!\s*pid)/);
});

test("hello lists the op with its bounds", async () => {
  const s = serve(newHome());
  const { ok } = JSON.parse(await s.handle('{"id":"h","v":1,"op":"hello"}'));
  expect(ok.ops).toContain("locate");
  expect(ok.capabilities.locate).toEqual({ rev: 1, folders_max: 8, args_max: 256, text_max: 4096, choices_max: 20 });
});

test("a reply names at most 20 choices, the newest", async () => {
  const { foundWire } = await import("../mods/agent-threads/core/locate.js");
  const choices = Array.from({ length: 30 }, (_, i) => ({ mtime: 1000 - i, size: null, path: `/s/${ID(i)}.jsonl` }));
  const w = foundWire({ kind: "found", id: ID(0), file: choices[0].path, via: "daemon", guess: true, choices, tried: [] });
  expect(w.choices.length).toBe(20);
  expect(w.choices[19]).toEqual({ id: ID(19), file: choices[19].path, mtime: 981, size: null, label: null });
});

test("with no pid, or one that is gone, the folder's newest session is a guess with the choices, for every agent", async () => {
  const home = newHome();
  for (const k of [1, 2, 3]) { pi(home, k); cursor(home, k); }
  opencode(home, 3);
  const held = await holding([1, 2, 3].map((k) => codex(home, k)), "codex app-server");
  const s = serve(home, { THREADS_CODEX_DAEMONS: String(held.pid) });
  for (const harness of ["pi", "cursor", "opencode", "codex"]) {
    const id = harness === "opencode" ? openCodeId : ID;
    for (const pid of [null, PID]) {
      const r = await find(s, { harness, pid, folders: [CWD], argv: [] });
      expect(r, `${harness} ${pid}`).toMatchObject({ kind: "found", id: id(3), guess: true, unsure: true });
      expect(r.choices.map((c) => c.id), harness).toEqual([3, 2, 1].map(id));
      expect(r.via).toBe(harness === "codex" ? "daemon" : "cwd");
      // The session the client shows stays while it is one of them.
      expect(await find(s, { harness, pid, folders: [CWD], argv: [], current: id(1) })).toMatchObject({ id: id(1), guess: true });
    }
  }
});

// What a shell says when it can't start a program, after its script's own path.
const NO_START = ["12: Cannot fork", "fork: Resource temporarily unavailable", "3: Pipe call failed", "line 7: fork: Cannot allocate memory"];
test("a script that never started, was killed or failed answers read_failed, never none; its own exit 1 is nothing there", async () => {
  const home = newHome();
  claude(home, 1);
  const bin = join(home, "bin");
  mkdirSync(bin);
  const sh = (body) => { writeFileSync(join(bin, "sh"), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, "sh"), 0o755); };
  const s = serve(home, { PATH: `${bin}:${process.env.PATH}` });
  const q = { folders: [CWD] };
  for (const body of ["kill -9 $$", "exit 2", "exit 127", ...NO_START.map((m, i) => `echo "$1: ${m}" >&2; exit ${i % 2}`)]) {
    sh(body);
    const r = await ask(s, q);
    expect(r.error?.code, body).toBe("read_failed");
  }
  // Its own "nothing there", also beside a message that only holds such words, and bash's word on
  // a start it then made.
  for (const m of ["", "head: cannot open '/w/a: Cannot fork' for reading", "head: cannot open '/w/a: fork: b'", "$1: 5: cannot open /w/a: Cannot fork: No such file", "$1: fork: retry: Resource temporarily unavailable"]) {
    sh(`echo "${m}" >&2; exit 1`);
    expect(await find(s, q), m).toMatchObject({ kind: "none", choices: [] });
  }
  // No sh at all.
  expect((await ask(serve(home, { PATH: join(home, "none") }), q)).error).toMatchObject({ code: "read_failed" });
  // A record that is there and can't be read, and a database that is none.
  mkdirSync(join(home, `.claude/sessions/${PID}.json`), { recursive: true });
  expect((await ask(serve(home), { ...q, harness: "claude", pid: PID })).error).toMatchObject({ code: "read_failed" });
  mkdirSync(join(home, ".local/share/opencode"), { recursive: true });
  writeFileSync(join(home, ".local/share/opencode/opencode.db"), "not a database, only text".repeat(100));
  expect((await ask(serve(home), { ...q, harness: "opencode" })).error).toMatchObject({ code: "read_failed" });
});

test("a session's name is cut to 100 characters, never through a surrogate pair, however long the file has it", async () => {
  const home = newHome();
  const long = "N".repeat(1200000);
  appendFileSync(pi(home, 1), `${JSON.stringify({ type: "session_info", name: long })}\n`);
  pi(home, 2);
  execFileSync("sqlite3", [opencode(home, 2)], { input: "update session set title = printf('%.*c', 1200000, 'x');" });
  claude(home, 1, [`${"a".repeat(99)}\u{1F600} tail`]);
  const s = serve(home);
  const line = async (fields) => { const l = await s.handle(JSON.stringify({ id: `l-${++n}`, v: 1, op: "locate", folders: [CWD], ...fields })); expect(Buffer.byteLength(l)).toBeLessThan(100000); return JSON.parse(l).ok.choices.map((c) => c.label); };
  expect((await line({ harness: "pi" })).sort()).toEqual(["N".repeat(100), "Prompt of session 2"]);
  expect(await line({ harness: "opencode" })).toEqual(["x".repeat(100), "x".repeat(100)]);
  expect(await line({})).toEqual(["a".repeat(99)]);
});

test("the session the client shows, its file spelled through a link, is no copy of itself", async () => {
  const home = newHome();
  const file = claude(home, 1, ["One", "Two", "Three"]);
  record(home, PID, 1);
  symlinkSync(home, `${home}-link`);
  const r = await find(serve(home), { harness: "claude", pid: PID, folders: [CWD], argv: ["claude"], current: ID(1), shown: file.replace(home, `${home}-link`), left: file });
  expect(r).toMatchObject({ kind: "found", id: ID(1), file, moved: false, copied: null, left_id: null });
  expect(r.tried.map((t) => t.what)).toEqual(["Session id in arguments", "Live session record"]);
});

// In a process of its own, whose home folder is a made-up one: this process's homedir() is the
// home of whoever runs the tests, and no test may look there.
test("a server with no HOME runs its scripts in the home it reads", async () => {
  const home = newHome();
  const file = pi(home, 1);
  const body = `import { homedir } from "node:os";
    if (homedir() !== ${JSON.stringify(home)}) { console.log("another home"); process.exit(1); }
    const { createServer } = await import(${JSON.stringify(join(mod, "server/index.js"))});
    const env = { ...process.env };
    delete env.HOME;
    const s = createServer({ hash: "test", env });
    console.log(await s.handle(JSON.stringify({ id: "h", v: 1, op: "locate", harness: "pi", folders: [${JSON.stringify(CWD)}], argv: ["pi", "--session", ${JSON.stringify(ID(1))}] })));
    s.close();`;
  const r = spawnSync(process.execPath, ["-e", body], { env: homeEnv(home), cwd: home, encoding: "utf8" });
  expect(JSON.parse(r.stdout).ok).toMatchObject({ kind: "found", id: ID(1), file, via: "argv" });
});

test("a Pi session file the command line names is found once it is there, and waited for until then", async () => {
  const home = newHome();
  const s = serve(home);
  const file = join(realpathSync(home), `2026-11-12T09-01-00-000Z_${ID(1)}.jsonl`);
  const q = (name) => ({ harness: "pi", folders: [home], argv: ["pi", "--session", name] });
  for (const name of [file, file.slice(home.length + 1)]) expect(await find(s, q(name)), name).toMatchObject({ kind: "pending", id: ID(1), file: null, via: "argv", watch: home });
  writeFileSync(file, "{}\n");
  for (const name of [file, file.slice(home.length + 1)]) expect(await find(s, q(name)), name).toMatchObject({ kind: "found", id: ID(1), file, via: "argv", guess: false });
});

// A PATH with the programs the lookup's scripts run, but for those named, and with stand-ins
// ({ name: its script }) in their place.
const TOOLS = ["sh", "bash", "env", "cat", "head", "tail", "grep", "awk", "sed", "sort", "tr", "cut", "wc", "date", "ls", "ps", "pgrep", "lsof", "jq", "perl", "sqlite3", "readlink", "dirname", "basename", "find", "od", "sleep"];
function pathWith(home, without, standIns = {}) {
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const name of TOOLS) {
    const at = Bun.which(name);
    if (at && !without.includes(name) && !(name in standIns)) symlinkSync(at, join(bin, name));
  }
  for (const [name, body] of Object.entries(standIns)) { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); }
  return { PATH: bin };
}
// Sessions 1 to 3 of each agent, and a process begun before them all, of which each was written since.
const three = (home) => { for (const k of [1, 2, 3]) { pi(home, k); cursor(home, k); } opencode(home, 3); return [1, 2, 3].map((k) => codex(home, k)); };
const OLD = 'case "$*" in *etime=*) echo 900-00:00:00 ;; *) exec /bin/ps "$@" ;; esac';

test("on a machine without ps the age of a process is unknown: its session is a guess with the choices", async () => {
  const home = newHome();
  const held = await holding(three(home), "codex app-server");
  const s = serve(home, { ...pathWith(home, ["ps"]), THREADS_CODEX_DAEMONS: String(held.pid) });
  const p = await holding([], "agent");
  for (const harness of ["pi", "cursor", "opencode", "codex"]) {
    const id = harness === "opencode" ? openCodeId : ID;
    const r = await find(s, { harness, pid: p.pid, folders: [CWD], argv: [] });
    expect(r, harness).toMatchObject({ kind: "found", id: id(3), guess: true, unsure: true });
    expect(r.choices.map((c) => c.id), harness).toEqual([3, 2, 1].map(id));
  }
});

test("a ps that hangs answers read_failed, as any script that ran too long", async () => {
  const home = newHome();
  three(home);
  const s = createServer({ hash: "test", runMs: 1500, env: homeEnv(home, pathWith(home, [], { ps: "sleep 30" })) });
  servers.push(s);
  const p = await holding([], "agent");
  expect((await ask(s, { harness: "pi", pid: p.pid, folders: [CWD], argv: [] })).error?.code).toBe("read_failed");
});

test("agents there that could not be counted are not none: a guess with the choices", async () => {
  const [agent, other] = [await holding([], "agent"), await holding([], "agent")];
  const held = [];
  // Whether another agent runs there, and what the lookup can see of it.
  const found = `[ "$1" = -P ] && exit 1; echo ${other.pid}`;
  const cases = [
    ["no lsof", ["lsof"], { ps: OLD, pgrep: found }, true],
    ["an lsof that shows nothing", [], { ps: OLD, pgrep: found, lsof: "exit 1" }, true],
    ["no pgrep", ["pgrep"], { ps: OLD }, true],
    ["a pgrep that fails", [], { ps: OLD, pgrep: "exit 3" }, true],
    ["one in another folder", [], { ps: OLD, pgrep: found, lsof: "printf 'n/w/other\\n'" }, false],
    ["one in this folder", [], { ps: OLD, pgrep: found, lsof: `printf 'n${CWD}\\n'` }, true, false],
    ["no other, and no lsof", ["lsof"], { ps: OLD, pgrep: "exit 1" }, false],
  ];
  for (const [what, without, standIns, guess, unsure = guess] of cases) {
    const home = newHome();
    const files = three(home);
    // Codex's daemon holds its files: an lsof that names them for its pid alone.
    held[0] ??= await holding([], "codex app-server");
    const daemon = `case " $* " in *" ${held[0].pid} "*) printf 'n%s\\n' ${files.map((f) => `"${f}"`).join(" ")}; exit 0 ;; esac`;
    const codexToo = !without.includes("lsof");
    const env = pathWith(home, without, codexToo ? { ...standIns, lsof: `${daemon}\n${standIns.lsof ?? "exit 1"}` } : standIns);
    const s = serve(home, { ...env, THREADS_CODEX_DAEMONS: String(held[0].pid) });
    for (const harness of ["pi", "cursor", "opencode", ...(codexToo ? ["codex"] : [])]) {
      const id = harness === "opencode" ? openCodeId : ID;
      const r = await find(s, { harness, pid: agent.pid, folders: [CWD], argv: [] });
      expect(r, `${what}: ${harness}`).toMatchObject({ kind: "found", id: id(3), guess, unsure });
      expect(r.choices.map((c) => c.id), `${what}: ${harness}`).toEqual(guess ? [3, 2, 1].map(id) : []);
    }
  }
});

test("a name that takes too long to read is left out, and the lookup still answers", async () => {
  const home = newHome();
  pi(home, 1);
  const env = pathWith(home, [], { sh: 'case "$2" in *-label) exec sleep 60 ;; esac; exec /bin/sh "$@"' });
  const s = createServer({ hash: "test", env: homeEnv(home, env), runMs: 4000 });
  servers.push(s);
  const r = await find(s, { harness: "pi", folders: [CWD], argv: ["pi"] });
  expect(r).toMatchObject({ kind: "found", id: ID(1), guess: true });
  expect(r.choices.map((c) => c.id)).toEqual([ID(1)]);
});

test("an OpenCode that has made its database and no table yet has written no session: pending", async () => {
  const home = newHome();
  const db = join(home, ".local/share/opencode/opencode.db");
  mkdirSync(join(home, ".local/share/opencode"), { recursive: true });
  const s = serve(home);
  for (const sql of [null, "create table migration (id text);"]) {
    if (sql) execFileSync("sqlite3", [db], { input: sql }); else writeFileSync(db, "");
    expect(await find(s, { harness: "opencode", folders: [CWD], argv: ["opencode"] })).toMatchObject({ kind: "pending", id: null, choices: [], watch: join(home, ".local/share/opencode") });
  }
});

test("an OpenCode database that lacks another table is one the lookup cannot read, not one with no session", async () => {
  const home = newHome();
  opencode(home, 1);
  execFileSync("sqlite3", [join(home, ".local/share/opencode/opencode.db")], { input: "drop table part;" });
  expect((await ask(serve(home), { harness: "opencode", folders: [CWD], argv: ["opencode"] })).error?.code).toBe("read_failed");
});
