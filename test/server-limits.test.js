// bun test: the session server's limits. A turn that fits beside a large header but not under
// max less a fixed room comes as big rather than failing the page; a big turn's pieces all come
// from one version of it, even when the turn changes between two pieces; sessions stay
// held up to a memory budget, the one asked for longest ago going first, and a cursor from
// before that is answered with every turn again; and a lock left with a pid now held by another process is taken over.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, restartSession } from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { assemble, daemonEnv, daemonPaths, pullAll, refBuild, root, rpcRun, serve, sessionDiff, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const S = serve();
const homes = [];
const shortRoots = [];
afterAll(async () => {
  await S.close();
  await stopDaemons(homes);
  for (const d of shortRoots) rmSync(d, { recursive: true, force: true });
});

const FIXTURE = join(root, "test/fixtures/session.jsonl");
const claude = (file) => ({ file, harness: "claude" });
const SID = "00000000-0000-4000-8000-000000000041";
const at = (i) => `2026-11-01T09:${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
const prompt = (text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "user", message: { role: "user", content: text }, uuid: "00000000-0000-4000-9000-000000000001", timestamp: at(0) });
const answer = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}`, timestamp: at(i) });

// A session with a title of 6,000 characters (so its header is over 6 KB) and one turn whose
// reply is len characters.
function titled(len) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-titled-")), `${SID}.jsonl`);
  const title = JSON.stringify({ type: "custom-title", customTitle: "Shop checkout ".repeat(430).slice(0, 6000), sessionId: SID });
  writeFileSync(file, `${[title, prompt("Write it out."), answer(1, "lorem ipsum ".repeat(Math.ceil(len / 12)).slice(0, len))].join("\n")}\n`);
  return file;
}
// The bytes of the first turn's JSON in a turns reply with the default max, and of the rest of
// the line (the header, the newline).
async function sizes(file) {
  const r = await S.ask({ op: "turns", ...claude(file), since: null, next: null });
  const turn = Buffer.byteLength(JSON.stringify(r.ok.turns[0]));
  return { turn, rest: r.$bytes - turn };
}

test("a turn just under max less 4 KiB beside a header over 4 KiB comes as big, and the page is under max", async () => {
  const MAX = 65536;
  // The turn's JSON aimed at 300 bytes under MAX - 4096 (sent whole before the fix), by the
  // bytes each reply character adds.
  const want = MAX - 4096 - 300;
  const a = await sizes(titled(20000));
  const b = await sizes(titled(40000));
  const per = (b.turn - a.turn) / 20000;
  let len = Math.round(20000 + (want - a.turn) / per);
  let got = await sizes(titled(len));
  len = Math.round(len + (want - got.turn) / per);
  const file = titled(len);
  got = await sizes(file);
  // The case: the turn fits under MAX - 4096, and not beside the header.
  expect(got.turn + 1).toBeLessThanOrEqual(MAX - 4096);
  expect(got.rest + got.turn).toBeGreaterThan(MAX);
  const r = await S.ask({ op: "turns", ...claude(file), since: null, next: null, max: MAX });
  expect(r?.error ?? null).toBe(null);
  expect(r?.ok?.turns?.[0]).toEqual({ n: 1, big: true });
  expect(r.$bytes).toBeLessThanOrEqual(MAX);
  const all = await pullAll(S.ask, claude(file), { max: MAX });
  expect(all.error ?? null).toBe(null);
  expect(sessionDiff(all.session, refBuild(file))).toBe(null);
}, 60000);

test("a big turn that changes between two pieces is still joined from one version of it", async () => {
  // 20 replies of 64,000 characters in one turn: over 1 MiB, so turn takes two pieces.
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-moving-")), `${SID}.jsonl`);
  const lines = [prompt("Write it all out.")];
  for (let i = 1; i <= 20; i++) lines.push(answer(i, `part ${i} `.padEnd(64000, "lorem ipsum ")));
  writeFileSync(file, `${lines.join("\n")}\n`);
  const first = await S.ask({ op: "turns", ...claude(file), since: null, next: null });
  expect(first?.ok?.turns?.[0]).toEqual({ n: 1, big: true });
  const p1 = await S.ask({ op: "turn", ...claude(file), n: 1, at: 0 });
  expect(typeof p1?.ok?.tv).toBe("number");
  expect(p1.ok.json.length).toBeLessThan(p1.ok.of);
  // The agent writes one more reply into the same turn, and the server reads it.
  appendFileSync(file, `${answer(21, "and one more line.")}\n`);
  const after = await S.ask({ op: "open", ...claude(file) });
  // The append was read: the cursor is past the first one, at the file's new end.
  expect(after?.ok?.cursor?.offset).toBeGreaterThan(first.ok.cursor.offset);
  expect(after?.ok?.cursor?.seq).not.toBe(first.ok.cursor.seq);
  let json = p1.ok.json;
  let of = p1.ok.of;
  while (json.length < of) {
    const p = await S.ask({ op: "turn", ...claude(file), n: 1, at: json.length, tv: p1.ok.tv });
    expect(p?.ok?.tv).toBe(p1.ok.tv);
    json += p?.ok?.json ?? "";
    of = p?.ok?.of ?? 0;
    if (!p?.ok?.json) break;
  }
  let parsed = null;
  try { parsed = JSON.parse(json); } catch { parsed = null; }
  expect(parsed === null).toBe(false);
  expect(parsed?.v).toBe(p1.ok.tv);
  expect(json.includes("and one more line.")).toBe(false);
}, 60000);

// A copy of the fixture in a folder of its own.
function copy() {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-keep-")), `${SID}.jsonl`);
  copyFileSync(FIXTURE, file);
  return file;
}
const req = (op, file, extra = {}) => ({ v: 1, id: 1, op, ...claude(file), ...extra });

// The file's turns, then n more of one prompt and one answer each.
const grow = (file, n) => appendFileSync(file, Array.from({ length: n }, (_, i) => `${prompt(`more ${i + 1}`)}\n${answer(i + 1, `answer ${i + 1}`)}\n`).join(""));

test("a session read 30 minutes ago is answered from memory, with the turns its file gained since", async () => {
  let clock = Date.parse("2026-11-01T09:00:00Z");
  const srv = createServer({ now: () => clock });
  try {
    const files = Array.from({ length: 7 }, copy);
    const cursors = [];
    for (const f of files) cursors.push(JSON.parse(await srv.handle(req("open", f))).ok.cursor);
    clock += 30 * 60000;
    grow(files[0], 3);
    for (const [i, f] of files.entries()) {
      const r = JSON.parse(await srv.handle(req("turns", f, { since: cursors[i], next: null }))).ok;
      // Not replaced: the server went on from the read it had.
      expect(r.replaced).toBe(false);
      expect(r.turns.filter((t) => String(t.prompt).startsWith("more ")).map((t) => t.prompt)).toEqual(i ? [] : ["more 1", "more 2", "more 3"]);
      if (i) expect(r.turns).toEqual([]);
    }
    expect(srv.count()).toBe(7);
  } finally { srv.close(); }
}, 30000);

test("past the memory budget the session asked for longest ago goes first, and a cursor from before gets every turn again", async () => {
  let clock = Date.parse("2026-11-01T09:00:00Z");
  const one = createServer();
  const files = Array.from({ length: 5 }, copy);
  await one.handle(req("open", files[0]));
  const size = one.held();
  one.close();
  // Room for four sessions of this size and not five.
  const keepBytes = size * 4.5;
  const srv = createServer({ now: () => clock, keepBytes });
  try {
    const first = [];
    for (const f of files.slice(0, 4)) { first.push(JSON.parse(await srv.handle(req("turns", f, { since: null, next: null }))).ok); clock += 1000; }
    // The first is asked for again, so the second is now the oldest.
    await srv.handle(req("open", files[0]));
    clock += 2 * 60000;
    await srv.handle(req("open", files[4]));
    expect(srv.count()).toBe(4);
    expect(srv.held()).toBeLessThanOrEqual(keepBytes);
    const since = async (i) => JSON.parse(await srv.handle(req("turns", files[i], { since: first[i].cursor, next: null }))).ok;
    for (const i of [0, 2, 3]) expect((await since(i)).replaced).toBe(false);
    const again = await since(1);
    expect(again.replaced).toBe(true);
    // Every turn again, read anew: the same turns as the mod builds, at versions above the old.
    const got = assemble(again.session, again.turns, again.count);
    expect(got.turns.map((t) => t.prompt)).toEqual(refBuild(files[1]).turns.map((t) => t.prompt));
    expect(got.version).toBeGreaterThan(Number(first[1].cursor.seq.split(".").pop()));
  } finally { srv.close(); }
}, 30000);

test("a session asked for within the last minute stays past the memory budget, and goes once it is older", async () => {
  let clock = Date.parse("2026-11-01T09:00:00Z");
  const srv = createServer({ now: () => clock, keepBytes: 1 });
  try {
    const [a, b] = [copy(), copy()];
    await srv.handle(req("open", a));
    clock += 30000;
    await srv.handle(req("open", b));
    expect(srv.count()).toBe(2);
    clock += 31000;
    await srv.handle(req("open", b));
    expect(srv.count()).toBe(1);
  } finally { srv.close(); }
}, 30000);

test("a session a client followed for minutes stays past the memory budget until a minute after the follow ends", async () => {
  let clock = Date.parse("2026-11-01T09:00:00Z");
  const srv = createServer({ now: () => clock, keepBytes: 1 });
  try {
    const [a, b] = [copy(), copy()];
    const { cursor } = JSON.parse(await srv.handle(req("open", a))).ok;
    const follow = srv.handle(req("follow", a, { cursor, wait_ms: 1500 }));
    // The follow's own look at the file is over before the clock moves, so only its end counts.
    await new Promise((r) => setTimeout(r, 700));
    clock += 5 * 60000;
    await follow;
    await srv.handle(req("open", b));
    expect(srv.count()).toBe(2);
    clock += 61000;
    await srv.handle(req("open", b));
    expect(srv.count()).toBe(1);
  } finally { srv.close(); }
}, 30000);

test("a session past the memory budget goes with no further request once it is unused long enough, and the one used last stays", async () => {
  // keepMs is under a minute here, so it is also how long an unused session is safe.
  const srv = createServer({ keepMs: 200, keepBytes: 1 });
  try {
    for (const f of [copy(), copy(), copy()]) await srv.handle(req("open", f));
    for (let i = 0; i < 100 && srv.count() > 1; i++) await new Promise((r) => setTimeout(r, 50));
    expect(srv.count()).toBe(1);
  } finally { srv.close(); }
}, 30000);

for (const [op, extra] of [["ledger", { limit: 5 }], ["turn", { n: 1 }]]) test(`what a ${op} request adds to a session counts at once: the older one goes with that request`, async () => {
  let clock = Date.parse("2026-11-01T09:00:00Z");
  const [a, b] = [copy(), copy()];
  const one = createServer();
  await one.handle(req("open", a));
  const keepBytes = one.held() * 2 + 1;
  one.close();
  const srv = createServer({ now: () => clock, keepBytes });
  try {
    await srv.handle(req("open", a));
    await srv.handle(req("open", b));
    clock += 2 * 60000;
    expect(srv.count()).toBe(2);
    expect(JSON.parse(await srv.handle(req(op, b, extra))).error).toBe(undefined);
    expect(srv.count()).toBe(1);
  } finally { srv.close(); }
}, 30000);

test("a session read again from the top lets go of the rows made from the old file's turns", () => {
  const e = { s: newSession("a", "a"), base: 0, tail: null, ledger: { all: [] } };
  restartSession(e);
  expect(e.ledger).toBe(null);
});

test("a lock whose pid is now another live process, with no socket answering, is taken over", async () => {
  const h = mkdtempSync("/tmp/atd-");
  shortRoots.push(h);
  homes.push(h);
  const p = await daemonPaths(h);
  expect(p).not.toBe(null);
  // A process of this test's own, standing in for whatever took the dead daemon's pid.
  const other = spawn("sleep", ["60"], { stdio: "ignore" });
  try {
    mkdirSync(p.lock, { recursive: true, mode: 0o700 });
    writeFileSync(p.pid, String(other.pid));
    const old = new Date(Date.now() - 60000);
    utimesSync(p.lock, old, old);
    const r = await rpcRun(daemonEnv(h), { op: "hello" });
    expect(r.code).toBe(0);
    expect(typeof r.reply?.ok?.pid).toBe("number");
    expect(r.reply?.ok?.pid).not.toBe(other.pid);
  } finally {
    await stopDaemons([h]);
    other.kill();
  }
}, 30000);
