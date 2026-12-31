// bun test: the session server as the one bounded owner of its sessions (issue 411). One path
// asked for as two agents' is two sessions, at most EXTRACTORS scripts read at once and the rest
// wait their turn, and a server that closes ends the scripts it runs before its process goes.
// A stand-in sh on the PATH takes the place of the reader's scripts where a test needs a slow one.
import { Database } from "bun:sqlite";
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { daemonEnv, daemonPaths, rpcRun, serverDir, sleep, startDaemon, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const SH = Bun.which("sh");
const dirs = [];
const homes = [];
const servers = [];
const pids = [];
afterAll(async () => {
  for (const s of servers) await s.close();
  await stopDaemons(homes);
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = (name) => { const d = mkdtempSync(join(tmpdir(), `threads-own-${name}-`)); dirs.push(d); return d; };
const server = (opts) => { const s = createServer({ hash: "test", gen: "g-own", ...opts }); servers.push(s); return s; };
let id = 0;
const ask = async (s, op, fields) => JSON.parse(await s.handle({ id: ++id, v: 1, op, ...fields }));
async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (fn()) return true;
  return false;
}

const SID = "00000000-0000-4000-8000-000000000411";
const ts = (i) => new Date(Date.UTC(2026, 10, 2, 9) + i * 1000).toISOString();
function claudeFile(turns, { text = "Done", dir = temp("session"), name = SID } = {}) {
  const out = [];
  for (let i = 1; i <= turns; i++) {
    const line = { parentUuid: null, cwd: "/w/shop", sessionId: SID, timestamp: ts(i) };
    out.push(JSON.stringify({ ...line, type: "user", message: { role: "user", content: `Tidy the checkout page, step ${i}.` }, uuid: `u-${i}` }));
    out.push(JSON.stringify({ ...line, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `${text}, step ${i}.` }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: `a-${i}` }));
  }
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${out.join("\n")}\n`);
  return file;
}
// An OpenCode 1.x database with one session of one turn for each prompt.
function openCode(sessions) {
  const path = join(temp("db"), "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer, time_busy integer)");
  db.run("create table message (id text primary key, session_id text not null, time_created integer not null, time_updated integer not null, data text not null)");
  db.run("create table part (id text primary key, message_id text not null, session_id text not null, time_created integer not null, time_updated integer not null, data text not null)");
  let t = Date.UTC(2026, 10, 2, 9);
  for (const [sid, prompt] of Object.entries(sessions)) {
    db.run("insert into session values (?, null, '/w/shop', 'Checkout', ?, ?, null, null)", [sid, t, t]);
    const msg = (key, data, text) => {
      t += 1000;
      db.run("insert into message values (?, ?, ?, ?, ?)", [key, sid, t, t, JSON.stringify(data)]);
      db.run("insert into part values (?, ?, ?, ?, ?, ?)", [`prt_${key}`, key, sid, t, t, JSON.stringify({ type: "text", text })]);
    };
    msg(`msg_${sid}_1`, { role: "user" }, prompt);
    msg(`msg_${sid}_2`, { role: "assistant", parentID: `msg_${sid}_1`, time: { created: t, completed: t + 500 }, finish: "stop" }, "Done.");
  }
  db.close();
  return path;
}
// A folder with a stand-in sh first on the PATH. body runs when the reader's script is asked for
// ("$@" is its command line, $REAL the real sh, $LOG a file); any other script runs as it is.
function standIn(body) {
  const bin = temp("bin");
  const log = join(bin, "log");
  writeFileSync(join(bin, "sh"), `#!${SH}\nREAL=${SH}\nLOG=${log}\ncase "$1" in */extract.sh) ;; *) exec "$REAL" "$@" ;; esac\n${body}\n`, { mode: 0o755 });
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  return { env: { PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" }, lines };
}
// A process that ended but was not collected yet counts as gone.
const gone = (pid) => /^Z|^$/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());

test("one path asked for as Claude Code's and as OpenCode's is two sessions, each with its own turns, rules and searches", async () => {
  const s = server();
  const file = claudeFile(3);
  const db = openCode({ ses_1: "Count the stock.", ses_2: "Paint the shelf.", ses_3: "Count the nails." });
  const claude = { file, harness: "claude" };
  const oc = (oid) => ({ file, harness: "opencode", db, oid });
  const prompts = async (addr) => (await ask(s, "turns", addr)).ok.turns.map((t) => t.prompt);
  const mine = ["Tidy the checkout page, step 1.", "Tidy the checkout page, step 2.", "Tidy the checkout page, step 3."];
  expect(await prompts(claude)).toEqual(mine);
  expect(await prompts(oc("ses_1"))).toEqual(["Count the stock."]);
  expect(await prompts(oc("ses_2"))).toEqual(["Paint the shelf."]);
  expect(await prompts(claude)).toEqual(mine);
  expect(s.count()).toBe(3);
  // A search of one on the same stream is not taken for an older one of the other's.
  const find = (addr, seq, q) => ask(s, "search", { ...addr, q, stream: "pane-1", seq });
  expect((await find(claude, 9, "checkout")).ok.count).toBe(3);
  expect((await find(oc("ses_1"), 1, "stock")).ok?.count).toBe(1);
  // The sender rules of one mark nothing in the other.
  const rules = [{ prefix: "Tidy the {name} page" }, { prefix: "Count the {name}." }];
  await ask(s, "open", { ...claude, senders: rules });
  const agents = async (addr) => (await ask(s, "turns", addr)).ok.turns.map((t) => Boolean(t.agent));
  // A session first named after the rules came is the one that would take them up.
  expect([await agents(claude), await agents(oc("ses_1")), await agents(oc("ses_3"))]).toEqual([[true, true, true], [false], [false]]);
  // A client that names a database for an agent that has none still means the one session.
  await ask(s, "open", { ...claude, db: null, oid: "x" });
  expect(s.count()).toBe(4);
});

test("a call's name comes from the session it is in, also when another agent's session at the same path is held", async () => {
  const s = server();
  const file = claudeFile(1);
  const line = { parentUuid: null, cwd: "/w/shop", sessionId: SID };
  appendFileSync(file, `${[
    { ...line, timestamp: ts(9), type: "assistant", uuid: "a-9", message: { id: "msg_9", model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] } },
    { ...line, timestamp: ts(10), type: "user", uuid: "u-10", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "shop.js" }] } },
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  await ask(s, "open", { file, harness: "opencode", db: openCode({ ses_1: "Count the stock." }), oid: "ses_1" });
  await ask(s, "open", { file, harness: "claude" });
  expect((await ask(s, "detail", { file, harness: "claude", rev: 2, call: "toolu_1" })).ok?.name).toBe("Bash");
});

test("16 sessions asked for at once: four scripts read at a time, all 16 are read, and a script's time limit does not count its wait", async () => {
  // Each script takes over 2.2 s, so the last four start after the limit of 6 s has passed.
  const st = standIn('echo + >> "$LOG"\nsleep 2.2\n"$REAL" "$@"; rc=$?\necho - >> "$LOG"\nexit $rc');
  const s = server({ env: { ...process.env, ...st.env }, runMs: 6000, placeMs: 60000 });
  const dir = temp("many");
  const files = Array.from({ length: 16 }, (_, i) => claudeFile(1, { dir, name: `s-${i}` }));
  const got = await Promise.all(files.map((file) => ask(s, "open", { file, harness: "claude", wait_ms: 25000 })));
  expect(got.map((r) => r.error ?? null)).toEqual(files.map(() => null));
  expect(got.every((r) => r.ok.loaded && r.ok.count === 1)).toBe(true);
  let now = 0;
  let most = 0;
  for (const l of st.lines()) { now += l === "+" ? 1 : -1; most = Math.max(most, now); }
  expect(st.lines().length).toBeGreaterThanOrEqual(32);
  expect(most).toBe(4);
});

test("four scripts that hang keep the next session waiting for a short time only, and one read before not at all", async () => {
  const st = standIn('case "$2" in */hang-*) sleep 60 & echo $! >> "$LOG"; wait ;; esac\nexec "$REAL" "$@"');
  const dir = temp("stall");
  const env = { ...process.env, ...st.env };
  const hang = async (s, n) => {
    const before = st.lines().length;
    const got = Array.from({ length: 4 }, (_, i) => ask(s, "open", { file: claudeFile(1, { dir, name: `hang-${n}-${i}` }), harness: "claude", wait_ms: 25000 }));
    expect(await until(() => st.lines().length === before + 4)).toBe(true);
    pids.push(...st.lines().map(Number));
    return got;
  };
  // The places stay taken here, so only a read that needs none goes on.
  const long = server({ env, placeMs: 600000 });
  const known = claudeFile(2, { dir, name: "known" });
  expect((await ask(long, "open", { file: known, harness: "claude", wait_ms: 25000 })).ok.count).toBe(2);
  const first = await hang(long, 1);
  writeFileSync(known, readFileSync(claudeFile(3)));
  expect((await ask(long, "turns", { file: known, harness: "claude", wait_ms: 25000 })).ok.count).toBe(3);
  await long.close();
  await Promise.all(first);
  const s = server({ env, placeMs: 500 });
  const second = await hang(s, 2);
  const r = await ask(s, "open", { file: claudeFile(2, { dir, name: "fresh" }), harness: "claude", wait_ms: 25000 });
  expect(r.ok).toMatchObject({ loaded: true, count: 2 });
  await s.close();
  await Promise.all(second);
});

test("the end of a long session does not wait for a place: it is read while four other scripts hang", async () => {
  const st = standIn('case "$2" in */hang-*) sleep 30 & echo $! >> "$LOG"; wait ;; esac\nexec "$REAL" "$@"');
  const s = server({ env: { ...process.env, ...st.env }, tailMin: 1000, tailSpan: 1000 });
  const dir = temp("hang");
  const hang = Array.from({ length: 5 }, (_, i) => ask(s, "open", { file: claudeFile(1, { dir, name: `hang-${i}` }), harness: "claude", wait_ms: 25000 }));
  expect(await until(() => st.lines().length >= 4)).toBe(true);
  const r = await ask(s, "turns", { file: claudeFile(40), harness: "claude", from: "end", wait_ms: 10000 });
  expect(r.ok?.loaded).toBe(false);
  expect(r.ok?.tail?.turns).toBeGreaterThan(0);
  expect(st.lines().length).toBe(4);
  pids.push(...st.lines().map(Number));
  // Closing ends the four, and the fifth, which waits, never starts.
  await s.close();
  expect(await until(() => st.lines().every((pid) => gone(Number(pid))), 5000)).toBe(true);
  for (const x of await Promise.all(hang)) expect(x.error?.code).toBe("read_failed");
  expect(st.lines().length).toBe(4);
});

for (const [what, first] of [["that ends when asked", ""], ["that does not end when asked", "trap '' TERM; "]]) {
  test(`a daemon told to stop ends a script it runs, with what that started, before it exits: one ${what}`, async () => {
    const st = standIn(`${first}sleep 60 & echo "$$ $!" >> "$LOG"\nwait; wait`);
    const home = temp("home");
    homes.push(home);
    const env = { ...daemonEnv(home, 60000), ...st.env };
    const d = startDaemon(env);
    let exited = null;
    d.on("exit", () => { exited = Date.now(); });
    const at = await rpcRun(env, { op: "hello" });
    expect(at.reply?.ok?.pid).toBe(d.pid);
    const waiting = rpcRun(env, { op: "open", file: claudeFile(1), harness: "claude", wait_ms: 25000 }, { start: false });
    expect(await until(() => st.lines().length === 1)).toBe(true);
    const kids = st.lines()[0].split(" ").map(Number);
    pids.push(...kids);
    expect(kids.some(gone)).toBe(false);
    const asked = Date.now();
    process.kill(d.pid, "SIGTERM");
    expect(await until(() => exited != null, 10000)).toBe(true);
    expect(kids.map(gone)).toEqual([true, true]);
    expect(exited - asked).toBeLessThan(5000);
    // The client hears nothing of the ended script: its daemon is gone, and it can ask another.
    expect((await waiting).reply).toBe(null);
  });
}

test("a client on the WebSocket is let go at once when the daemon is told to stop, and hears no more from it", async () => {
  const st = standIn("trap '' TERM; sleep 60 & echo \"$$ $!\" >> \"$LOG\"\nwait; wait");
  const home = temp("home");
  homes.push(home);
  const env = { ...daemonEnv(home, 60000), ...st.env };
  const d = startDaemon(env);
  let exited = false;
  d.on("exit", () => { exited = true; });
  await rpcRun(env, { op: "hello" });
  const p = await daemonPaths(home);
  expect(await until(() => existsSync(p.ws))).toBe(true);
  const link = JSON.parse(readFileSync(p.ws, "utf8"));
  const ws = new WebSocket(`ws://127.0.0.1:${link.port}/`);
  const got = [];
  // Whether the script still ran when the connection closed: the daemon itself ends after it.
  let shut = null;
  ws.onmessage = (m) => got.push(JSON.parse(m.data).id);
  ws.onclose = () => { shut = gone(pids.at(-2)) ? "with the daemon" : "at once"; };
  await new Promise((r) => { ws.onopen = r; });
  ws.send(JSON.stringify({ id: "h", v: 1, op: "hello", token: link.token }));
  ws.send(JSON.stringify({ id: "o", v: 1, op: "open", file: claudeFile(1), harness: "claude", wait_ms: 25000 }));
  expect(await until(() => st.lines().length === 1 && got.length === 1)).toBe(true);
  pids.push(...st.lines()[0].split(" ").map(Number));
  process.kill(d.pid, "SIGTERM");
  expect(await until(() => shut != null)).toBe(true);
  expect(shut).toBe("at once");
  expect(await until(() => exited)).toBe(true);
  expect(got).toEqual(["h"]);
});

test("the search for a prompt's image ends with the server too", async () => {
  const bin = temp("grep");
  const log = join(bin, "log");
  writeFileSync(join(bin, "grep"), `#!${SH}\necho $$ >> ${log}\nexec sleep 60\n`, { mode: 0o755 });
  const s = server({ env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const asked = ask(s, "image", { file: claudeFile(1), harness: "claude", u: "00000000-0000-4000-9000-000000000007", i: 0 });
  expect(await until(() => existsSync(log) && readFileSync(log, "utf8").endsWith("\n"))).toBe(true);
  const pid = Number(readFileSync(log, "utf8"));
  pids.push(pid);
  await s.close();
  expect(gone(pid)).toBe(true);
  expect((await asked).error?.code).toBe("internal");
});

for (const [what, stop] of [["gets a signal", (p) => p.kill("SIGTERM")], ["has nobody left to read its replies", (p) => { p.stdout.destroy(); p.stdin.end(`${JSON.stringify({ id: "h", v: 1, op: "hello" })}\n`); }]]) {
  test(`the stdio server ends its scripts when it ${what}`, async () => {
    const st = standIn('echo $$ >> "$LOG"\nexec sleep 60');
    const p = spawn("node", [join(serverDir, "serve.js")], { env: { ...process.env, ...st.env }, stdio: ["pipe", "pipe", "ignore"] });
    let code;
    p.on("exit", (c) => { code = c; });
    p.stdin.on("error", () => {});
    p.stdin.write(`${JSON.stringify({ id: "o", v: 1, op: "open", file: claudeFile(1), harness: "claude", wait_ms: 25000 })}\n`);
    expect(await until(() => st.lines().length === 1)).toBe(true);
    const pid = Number(st.lines()[0]);
    pids.push(pid);
    stop(p);
    expect(await until(() => code !== undefined)).toBe(true);
    expect([code, gone(pid)]).toEqual([1, true]);
  });
}

test("a server with no script running closes at once", async () => {
  const s = server();
  await ask(s, "open", { file: claudeFile(2), harness: "claude" });
  expect(s.close()).toBe(null);
});
