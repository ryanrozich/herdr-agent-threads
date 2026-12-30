// bun test: a search with a deadline (issue 435). The session server's scan looks at the clock
// after each slice of turns and answers at the deadline with the matches it has, marked partial,
// and the next to go on from, on a session with an index and on one without. Following next gives
// what one search with no deadline gives. The clock is the test's own, moved in the scan's pauses.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => { const d = mkdtempSync(join(tmpdir(), "threads-srv-deadline-")); dirs.push(d); return d; };

const SID = "00000000-0000-4000-8000-000000000435";
const ts = (i) => new Date(Date.UTC(2026, 10, 2, 9) + i * 1000).toISOString();
// Turn i: "quokka" in every seventh reply, "wombat" in every fortieth.
function session(turns) {
  const out = [];
  for (let i = 1; i <= turns; i++) {
    const line = { parentUuid: null, cwd: "/w/shop", sessionId: SID, timestamp: ts(i) };
    out.push(JSON.stringify({ ...line, type: "user", message: { role: "user", content: `Tidy the checkout page, step ${i}.` }, uuid: `u-${i}` }));
    out.push(JSON.stringify({ ...line, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: i % 7 === 0 ? `The quokka path is covered, step ${i}.` : i % 40 === 0 ? `The wombat path is covered, step ${i}.` : `Done, step ${i}.` }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: `a-${i}` }));
  }
  const file = join(temp(), `${SID}.jsonl`);
  writeFileSync(file, `${out.join("\n")}\n`);
  return file;
}
const every = (k, turns) => Array.from({ length: Math.floor(turns / k) }, (_, i) => (i + 1) * k);
const EVERY_SEVENTH = (turns) => every(7, turns);

// A server whose clock moves stepMs in each pause of a scan, and by nothing else than time.
function server(stepMs, opts = {}) {
  const clock = { ahead: 0, pauses: 0, step: stepMs };
  const s = createServer({
    hash: "test", gen: "g-deadline", searchSlice: 10, now: () => Date.now() + clock.ahead,
    searchBreath: async () => { clock.pauses++; clock.ahead += clock.step; await new Promise((r) => setImmediate(r)); }, ...opts,
  });
  servers.push(s);
  return Object.assign(s, { clock });
}
let id = 0;
const search = async (s, file, fields) => JSON.parse(await s.handle({ id: ++id, v: 1, op: "search", file, harness: "claude", q: "quokka", stream: "pane-1", ...fields }));
// Every page of one search.
async function pages(s, file, fields) {
  const seq = ++id;
  const got = [];
  for (let after; got.length < 5000;) {
    const r = await search(s, file, { ...fields, seq, after });
    expect(r.error).toBe(undefined);
    got.push(r.ok);
    if (r.ok.next == null) return got;
    expect(r.ok.next).toBeGreaterThan(after ?? 0);
    after = r.ok.next;
  }
  throw new Error("the search does not end");
}
const found = (list) => list.flatMap((p) => p.matches);

test("a search of 3,000 turns that its deadline does not reach the end of answers with the matches so far, partial, and next goes on to all of them", async () => {
  const file = session(3000);
  const s = server(20);
  const whole = await pages(s, file, {});
  expect(whole.length).toBe(1);
  expect("partial" in whole[0]).toBe(false);
  expect(found(whole).map((m) => m.n)).toEqual(EVERY_SEVENTH(3000));
  s.clock.pauses = 0;
  const cut = await pages(s, file, { deadline_ms: 50 });
  // Three pauses of 20 ms pass 50 ms, so no page looks at more than four slices of ten.
  expect(cut.length).toBeGreaterThanOrEqual(75);
  for (const p of cut.slice(0, -1)) expect(p).toMatchObject({ partial: true, loaded: true, next: p.scanned, count: p.matches.length });
  expect(cut[0].scanned).toBeLessThanOrEqual(40);
  expect(cut[0].matches.length).toBeGreaterThan(0);
  expect("partial" in cut.at(-1)).toBe(false);
  // None missing, and none twice.
  expect(found(cut)).toEqual(found(whole));
});

test("the same on a session its index answers for", async () => {
  const file = session(1400);
  const s = server(0, { searchIndex: { dir: join(temp(), "search"), minBytes: 1 } });
  await search(s, file, { seq: ++id });
  const covered = () => { const st = s.searchIndexOf(file); return Boolean(st?.ready && !st.running); };
  for (const end = Date.now() + 30000; Date.now() < end && !covered();) await new Promise((r) => setTimeout(r, 20));
  expect(covered()).toBe(true);
  // A word in few turns, which the index names to the end, and one in many, which the scan goes on with.
  const rare = every(40, 1400).filter((n) => n % 7 !== 0);
  for (const [q, want, min] of [["wombat", rare, 3], ["quokka", EVERY_SEVENTH(1400), 5]]) {
    s.clock.step = 0;
    expect((await pages(s, file, { q })).length).toBe(1);
    s.clock.step = 60;
    const cut = await pages(s, file, { q, deadline_ms: 50 });
    expect(cut.length).toBeGreaterThanOrEqual(min);
    for (const p of cut.slice(0, -1)) expect(p.partial).toBe(true);
    expect("partial" in cut.at(-1)).toBe(false);
    expect(found(cut).map((m) => m.n)).toEqual(want);
  }
});
  expect(cut.length).toBeGreaterThan(5);
  for (const p of cut.slice(0, -1)) expect(p.partial).toBe(true);
  expect(found(cut).map((m) => m.n)).toEqual(EVERY_SEVENTH(1400));
});
  await pages(s, file, {});
  // Each look at the clock finds it 5 ms later.
  let looks = 0;
  const hurried = createServer({ hash: "test", gen: "g-deadline", searchSlice: 10, now: () => Date.now() + 5 * ++looks });
  servers.push(hurried);
  await pages(hurried, file, {});
  const cut = await pages(hurried, file, { deadline_ms: 1 });
  expect(cut.length).toBe(30);
  expect(cut.map((p) => p.scanned)).toEqual(Array.from({ length: 30 }, (_, i) => (i + 1) * 10));
  expect(found(cut).map((m) => m.n)).toEqual(EVERY_SEVENTH(300));
});

test("a deadline the search meets changes nothing, and a page full of matches is no partial one", async () => {
  const file = session(300);
  const s = server(0);
  const plain = await pages(s, file, { limit: 5 });
  const timed = await pages(s, file, { limit: 5, deadline_ms: 60000 });
  const own = ({ matches, count, scanned, next, turns, from }) => ({ matches, count, scanned, next, turns, from });
  expect(timed.map(own)).toEqual(plain.map(own));
  expect(timed.some((p) => "partial" in p)).toBe(false);
});

test("a deadline that passes while the session is still being read answers what was read, partial and not loaded, and no error", async () => {
  // A stand-in sh on the PATH that sleeps, so the read is never done in time.
  const bin = temp();
  writeFileSync(join(bin, "sh"), `#!${Bun.which("sh")}\nexec sleep 5\n`, { mode: 0o755 });
  const s = server(0, { runMs: 1500, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } });
  const r = await search(s, session(20), { seq: ++id, deadline_ms: 200 });
  expect(r.error).toBe(undefined);
  expect(r.ok).toMatchObject({ partial: true, loaded: false, matches: [], next: null });
});

test("hello says the search answers at a deadline: revision 2", async () => {
  const s = server(0);
  const r = JSON.parse(await s.handle({ id: 1, v: 1, op: "hello" }));
  expect(r.ok.capabilities.search.rev).toBe(2);
});
