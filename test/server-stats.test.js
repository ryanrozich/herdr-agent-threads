// bun test: the session server's counters (server/index.js, hello with stats): how often a
// session was read from nothing and how long that took, how often a request found it read
// already, and how many were let go of for the memory budget. Counts, sizes and times only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { SH } from "./dash.js";

setDefaultTimeout(TEST_LIMIT_MS);

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures/session.jsonl"), "utf8");
const dir = mkdtempSync(join(tmpdir(), "threads-stats-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });

let made = 0;
function session(text = FIXTURE) {
  const file = join(dir, `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}.jsonl`);
  writeFileSync(file, text);
  return { file, harness: "claude" };
}
// A server on a clock that stands still until the test moves it (pass).
function server(opts = {}) {
  let t = 1_800_000_000_000;
  const s = createServer({ hash: "dev", now: () => t, ...opts });
  servers.push(s);
  const c = s.connect?.() ?? s;
  let id = 0;
  const ask = async (op, more = {}) => JSON.parse(await c.handle(JSON.stringify({ id: `r${++id}`, v: 2, op, ...more })));
  return { ask, stats: async () => (await ask("hello", { stats: true })).ok.stats, pass: (ms) => { t += ms; } };
}

// An open whose read takes ms: the clock moves while it is out.
const opened = async ({ ask, pass }, at, ms = 0) => {
  const r = ask("open", { ...at, wait_ms: 20000 });
  pass(ms);
  return r;
};
const NONE = { n: 0, again: 0, ms: 0, max_ms: 0, bytes: 0, failed: 0 };

test("a session's first read is counted, with its time and the file's size", async () => {
  const s = server();
  s.pass(1000);
  expect(await s.stats()).toEqual({ up_ms: 1000, fresh: NONE, memory: 0, dropped: { n: 0, bytes: 0 }, held: { n: 0, bytes: 0 } });
  const at = session();
  expect((await opened(s, at, 2700)).ok.loaded).toBe(true);
  s.pass(300);
  const x = await s.stats();
  expect([x.up_ms, x.memory, x.held.n]).toEqual([4000, 0, 1]);
  expect(x.fresh).toEqual({ ...NONE, n: 1, ms: 2700, max_ms: 2700, bytes: statSync(at.file).size });
  expect(x.held.bytes).toBeGreaterThan(statSync(at.file).size);
});

test("a file that is not there counts for nothing, and its first read counts once it is", async () => {
  const s = server();
  const at = { file: join(dir, "00000000-0000-4000-8000-00000000dead.jsonl"), harness: "claude" };
  for (let k = 0; k < 2; k++) expect((await opened(s, at, 10)).ok.missing).toBe(true);
  await s.ask("turns", at);
  expect(await s.stats()).toMatchObject({ fresh: NONE, memory: 0 });
  writeFileSync(at.file, FIXTURE);
  await opened(s, at, 40);
  expect(await s.stats()).toMatchObject({ fresh: { ...NONE, n: 1, ms: 40, max_ms: 40, bytes: statSync(at.file).size }, memory: 0 });
});

test("a request that finds the session read is counted apart, and the pages after its first are not", async () => {
  const { ask, stats } = server();
  const at = session();
  await ask("open", { ...at, wait_ms: 20000 });
  const { fresh } = await stats();
  await ask("open", { ...at, wait_ms: 20000 });
  await ask("turns", { ...at, from: "end", limit: 1 });
  const page = await ask("turns", { ...at, max: 65536 });
  expect(page.ok).toBeTruthy();
  await ask("turns", { ...at, from: "end", before: 2 });
  const last = await ask("turns", { ...at, from: "end", limit: 1 });
  expect(last.ok.next).toBeTruthy();
  await ask("turns", { ...at, from: "end", limit: 1, next: last.ok.next });
  await ask("turn", { ...at, n: 1 });
  expect((await ask("turns", { ...at, since: page.ok.cursor })).ok).toBeTruthy();
  const s = await stats();
  expect(s.memory).toBe(4);
  expect(s.fresh).toEqual(fresh);
});

test("the longest first read stays the longest when a shorter one follows", async () => {
  const s = server();
  await opened(s, session(), 500);
  await opened(s, session(), 20);
  expect((await s.stats()).fresh).toMatchObject({ n: 2, ms: 520, max_ms: 500 });
});

test("what is added to a session read already is no read from nothing; a file replaced by another is one", async () => {
  const { ask, stats } = server();
  const at = session();
  await ask("open", { ...at, wait_ms: 20000 });
  writeFileSync(at.file, FIXTURE + FIXTURE.trimEnd().split("\n").at(-1) + "\n");
  await ask("open", { ...at, wait_ms: 20000 });
  expect((await stats()).fresh.n).toBe(1);
  writeFileSync(at.file, FIXTURE.trimEnd().split("\n").slice(2).join("\n") + "\n");
  await ask("open", { ...at, wait_ms: 20000 });
  expect((await stats()).fresh).toMatchObject({ n: 2, again: 0 });
});

test("a session let go of for the memory budget is counted, and so is reading it again, once", async () => {
  const s = server({ keepBytes: 1 });
  const [a, b] = [session(), session()];
  await opened(s, a);
  const { held } = await s.stats();
  s.pass(3600000);
  await opened(s, b);
  const x = await s.stats();
  expect([x.dropped, x.held.n]).toEqual([{ n: 1, bytes: held.bytes }, 1]);
  await opened(s, a);
  expect((await s.stats()).fresh).toMatchObject({ n: 3, again: 1 });
  // Replaced while it is held: read from nothing, but not let go of since.
  writeFileSync(a.file, `${FIXTURE.trimEnd().split("\n").slice(2).join("\n")}\n`);
  await opened(s, a);
  expect((await s.stats()).fresh).toMatchObject({ n: 4, again: 1 });
});

test("a first read that fails is counted, and its time goes to the read that gets to the end", async () => {
  const env = { ...process.env, THREADS_SCRIPT_READ: "1" };
  const path = env.PATH;
  const s = server({ env });
  const at = session();
  env.PATH = "/nonexistent";
  expect((await opened(s, at, 1100)).error).toBeTruthy();
  expect((await s.stats()).fresh).toEqual({ ...NONE, failed: 1 });
  env.PATH = path;
  await opened(s, at, 2300);
  expect((await s.stats()).fresh).toMatchObject({ n: 1, failed: 1, ms: 3400, max_ms: 3400 });
  // Counted once: the next one from nothing has its own time only.
  writeFileSync(at.file, `${FIXTURE.trimEnd().split("\n").slice(2).join("\n")}\n`);
  await opened(s, at, 70);
  expect((await s.stats()).fresh).toMatchObject({ n: 2, failed: 1, ms: 3470, max_ms: 3400 });
});

test("a session read already whose file is gone for a moment is not read from nothing when it is back", async () => {
  const s = server();
  const at = session();
  await opened(s, at, 30);
  const { fresh } = await s.stats();
  renameSync(at.file, `${at.file}.away`);
  expect((await opened(s, at, 10)).ok.missing).toBe(true);
  renameSync(`${at.file}.away`, at.file);
  expect((await opened(s, at, 10)).ok.missing).toBe(false);
  expect((await s.stats()).fresh).toEqual(fresh);
});

test("a read of the file that replaced a session's, failed half way, is counted, and its time with the next", async () => {
  // A stand-in sh that runs the real one, but fails from the second read after it is told to.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const left = join(bin, "left");
  writeFileSync(join(bin, "sh"), `#!${Bun.which("sh")}\nif [ -f ${left} ]; then [ -s ${left} ] || exit 5; : > ${left}; fi\nexec ${SH} "$@"\n`, { mode: 0o755 });
  const s = server({ env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } });
  const at = session();
  await opened(s, at, 30);
  writeFileSync(at.file, `${FIXTURE.trimEnd().split("\n").slice(2).join("\n")}\n`);
  writeFileSync(left, "1");
  expect((await opened(s, at, 1400)).error).toBeTruthy();
  expect((await s.stats()).fresh).toMatchObject({ n: 1, failed: 1, ms: 30 });
  rmSync(left);
  await opened(s, at, 900);
  expect((await s.stats()).fresh).toMatchObject({ n: 2, failed: 1, ms: 2330, max_ms: 2300 });
});

test("an OpenCode session, rows of a database, counts and adds no bytes", async () => {
  const path = join(dir, "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values ('ses_1', null, '/w', 'Widgets', 1, 1, null)");
  for (const [k, role, text] of [[1, "user", "Fix the cart total"], [2, "assistant", "Fixed."]]) {
    db.run("insert into message values (?, 'ses_1', ?, ?)", [`msg_${k}`, k, JSON.stringify({ role, ...(k > 1 ? { parentID: "msg_1", finish: "stop" } : {}) })]);
    db.run("insert into part values (?, ?, 'ses_1', ?)", [`prt_${k}`, `msg_${k}`, JSON.stringify({ type: "text", text })]);
  }
  db.close();
  const s = server();
  const r = await opened(s, { file: `${path}#ses_1`, harness: "opencode", db: path, oid: "ses_1" }, 90);
  expect([r.ok.loaded, r.ok.count]).toEqual([true, 1]);
  expect((await s.stats()).fresh).toEqual({ ...NONE, n: 1, ms: 90, max_ms: 90 });
});

test("a read of what was added to a session read already is no failed first read", async () => {
  const env = { ...process.env, THREADS_SCRIPT_READ: "1" };
  const { ask, stats } = server({ env });
  const at = session();
  expect((await ask("open", { ...at, wait_ms: 20000 })).ok.loaded).toBe(true);
  env.PATH = "/nonexistent";
  writeFileSync(at.file, `${FIXTURE}${FIXTURE.trimEnd().split("\n").at(-1)}\n`);
  expect((await ask("open", { ...at, wait_ms: 20000 })).error).toBeTruthy();
  expect((await stats()).fresh).toMatchObject({ n: 1, failed: 0 });
});

test("the counters are given only when asked for, and name no session", async () => {
  const { ask, stats } = server();
  const at = session();
  await ask("open", { ...at, wait_ms: 20000 });
  expect("stats" in (await ask("hello")).ok).toBe(false);
  expect("stats" in (await ask("hello", { stats: false })).ok).toBe(false);
  expect((await ask("hello", { stats: "yes" })).error.code).toBe("bad_request");
  const s = await stats();
  const leaves = (x) => (x && typeof x === "object" ? Object.values(x).flatMap(leaves) : [x]);
  expect(leaves(s).every((x) => typeof x === "number")).toBe(true);
  expect(Object.keys(s).sort()).toEqual(["dropped", "fresh", "held", "memory", "up_ms"]);
});
