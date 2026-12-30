// bun test: the session server pages a session from its newest turn (turns { from: "end" }),
// answers summaries with no reply text or steps (summary: true), and for a large file it has
// not read yet answers the newest turns from the file's last bytes while the read from the
// top goes on.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { turnSums } from "../mods/agent-threads/core/turns.js";
import { createServer, TAIL_MIN } from "../mods/agent-threads/server/index.js";
import { LIMIT_MAX, PROMPT_START, check, fromWire } from "../mods/agent-threads/server/protocol.js";
import { bigFixture, sleep } from "./server-harness.js";
import { SH } from "./dash.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function server(env = process.env) {
  const srv = createServer({ hash: "end-test", env });
  servers.push(srv);
  let id = 0;
  return async (fields) => {
    const line = await srv.handle({ id: ++id, v: 1, op: "turns", harness: "claude", ...fields });
    return { ...JSON.parse(line), $bytes: Buffer.byteLength(line) + 1 };
  };
}

const SID = "00000000-0000-4000-8000-000000000051";
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const prompt = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "user", message: { role: "user", content: text }, uuid: uuid(i), timestamp: at(i) });
const answer = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: uuid(i), timestamp: at(i) });
// A session of n turns: prompt "Question k." and reply "Answer k.", two seconds apart.
function session(n, reply = (k) => `Answer ${k}.`) {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-end-"));
  dirs.push(dir);
  const file = join(dir, `${SID}.jsonl`);
  const lines = [];
  for (let k = 1; k <= n; k++) lines.push(prompt(2 * k, `Question ${k}.`), answer(2 * k + 1, reply(k)));
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
const numbers = (r) => r.ok.turns.map((t) => t.n);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test("turns from the end with a limit of 50 answers the newest 50 of 3,000 turns and a token for the older ones", async () => {
  const ask = server();
  const file = session(3000);
  const r = await ask({ file, from: "end", limit: 50 });
  expect(r.error).toBeUndefined();
  expect(r.ok.from).toBe("end");
  expect(r.ok.loaded).toBe(true);
  expect(r.ok.count).toBe(3000);
  expect(numbers(r)).toEqual(range(2951, 3000));
  expect(fromWire(r.ok.turns.at(-1)).prompt).toBe("Question 3000.");
  expect(typeof r.ok.next).toBe("string");
  expect(r.ok.tail).toBeNull();
  // What the page leaves out: how many turns, about their size, and their first and last time.
  expect(r.ok.rest.count).toBe(2950);
  expect(r.ok.rest.size).toBeGreaterThan(2950 * 100);
  expect(r.ok.rest.first).toBe(Date.parse(at(2)));
  expect(r.ok.rest.last).toBeGreaterThanOrEqual(Date.parse(at(2 * 2950)));
  expect(r.ok.rest.last).toBeLessThan(Date.parse(at(2 * 2951)));
  // The token gives the page before it, and so on down to turn 1, where next is null.
  const older = await ask({ file, from: "end", limit: 50, next: r.ok.next });
  expect(numbers(older)).toEqual(range(2901, 2950));
  expect(older.ok.rest.count).toBe(2900);
  let page = older;
  const seen = [...numbers(older), ...numbers(r)];
  while (page.ok.next) {
    page = await ask({ file, from: "end", limit: LIMIT_MAX, next: page.ok.next });
    seen.unshift(...numbers(page));
  }
  expect(seen).toEqual(range(1, 3000));
  expect(page.ok.rest).toEqual({ count: 0, size: 0, first: null, last: null, sums: turnSums([]) });
});

test("a page from the end stays under the reply limit and its token goes on from where it was cut", async () => {
  const ask = server();
  // 40 turns of about 6 KB each: a 64 KiB reply holds about 10 of them.
  const file = session(40, (k) => `Answer ${k}. ${"lorem ipsum ".repeat(500)}`);
  const seen = [];
  let next = null;
  let pages = 0;
  do {
    const r = await ask({ file, from: "end", limit: 30, max: 65536, next });
    expect(r.$bytes).toBeLessThanOrEqual(65536);
    expect(r.ok.turns.length).toBeLessThan(30);
    seen.unshift(...numbers(r));
    next = r.ok.next;
    pages++;
  } while (next);
  expect(pages).toBeGreaterThan(2);
  expect(seen).toEqual(range(1, 40));
});

test("a summary page holds each turn's number, time, prompt start, size and flags, and no reply text or steps", async () => {
  const ask = server();
  const long = "A long question. ".repeat(40);
  const file = session(3000, (k) => `Reply text ${k} that a summary leaves out.`);
  const all = [];
  let next = null;
  do {
    const r = await ask({ file, since: null, next, summary: true });
    expect(r.error).toBeUndefined();
    all.push(...r.ok.turns);
    next = r.ok.next;
  } while (next);
  expect(all.map((t) => t.n)).toEqual(range(1, 3000));
  for (const t of [all[0], all[1499], all[2999]]) {
    expect(Object.keys(t).sort()).toEqual(["end", "flags", "n", "prompt", "size", "tools", "ts", "v"]);
    expect(t.prompt).toBe(`Question ${t.n}.`);
    expect(t.ts).toBe(Date.parse(at(2 * t.n)));
    expect(t.size).toBeGreaterThan(100);
    expect(Array.isArray(t.flags)).toBe(true);
  }
  expect(JSON.stringify(all)).not.toContain("Reply text");
  // From the end too, and a long prompt is cut to its start.
  const file2 = session(3, () => "ok");
  writeFileSync(file2, `${[prompt(2, long), answer(3, "ok")].join("\n")}\n`);
  const r = await ask({ file: file2, from: "end", summary: true });
  expect(r.ok.turns.length).toBe(1);
  expect(r.ok.turns[0].prompt).toBe(long.slice(0, PROMPT_START));
});

test("a turns request with a bad from, limit or summary is refused", () => {
  const base = { id: 1, v: 1, op: "turns", file: "/w/s.jsonl", harness: "claude" };
  expect(check({ ...base, from: "end", limit: 50, summary: true })).toBeNull();
  expect(check({ ...base, from: "start" })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", limit: 0 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", limit: LIMIT_MAX + 1 })?.code).toBe("bad_request");
  expect(check({ ...base, limit: 5 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", since: { head: null, offset: 0, seq: "g.0" } })?.code).toBe("bad_request");
  expect(check({ ...base, summary: 1 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", after: 4096 })).toBeNull();
  expect(check({ ...base, after: 4096 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", after: -1 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", after: 4096, next: "g.0.5" })?.code).toBe("bad_request");
});

test("a large file not yet read answers its newest turns from its last bytes, and the same turns by number once it is read", async () => {
  // Read by the script: the server's own reader is through a file of this size before the answer
  // on a fast machine.
  const ask = server({ ...process.env, THREADS_SCRIPT_READ: "1" });
  const file = bigFixture(24, "dense");
  expect(24 * 1024 * 1024).toBeGreaterThan(TAIL_MIN);
  const first = await ask({ file, from: "end", limit: 5 });
  expect(first.error).toBeUndefined();
  expect(first.ok.loaded).toBe(false);
  expect(first.ok.count).toBeNull();
  expect(first.ok.next).toBeNull();
  expect(first.ok.tail.size).toBeGreaterThan(TAIL_MIN);
  expect(first.ok.tail.at).toBeGreaterThan(first.ok.tail.size / 2);
  expect(first.ok.tail.partial).toBe(false);
  expect(first.ok.tail.turns).toBeGreaterThanOrEqual(first.ok.turns.length);
  expect(numbers(first)).toEqual(range(-first.ok.turns.length, -1));
  expect(first.ok.rest).toMatchObject({ count: null, size: null, bytes: first.ok.tail.at });
  expect(first.ok.turns.length).toBeGreaterThan(0);
  // The read from the top went on meanwhile: once it ends the page has the real numbers.
  let whole;
  for (const until = Date.now() + 110000; Date.now() < until; await sleep(200)) {
    whole = await ask({ file, from: "end", limit: 5 });
    if (whole.ok.loaded) break;
  }
  expect(whole.ok.loaded).toBe(true);
  expect(whole.ok.tail).toBeNull();
  expect(whole.ok.count).toBeGreaterThan(first.ok.tail.turns);
  expect(numbers(whole).at(-1)).toBe(whole.ok.count);
  // The tail's newest turns are the session's newest turns, but for their numbers, versions and
  // what points at other turns by number.
  const strip = (w) => { const { n: _n, v: _v, answeredBy: _b, answeredIn: _i, ...t } = fromWire(w); return t; };
  const k = Math.min(first.ok.turns.length, whole.ok.turns.length) - 1;
  expect(k).toBeGreaterThan(0);
  expect(first.ok.turns.slice(-k).map(strip)).toEqual(whole.ok.turns.slice(-k).map(strip));
}, 120000);

// A server whose read from the top is held until release(), so a test sees the time before the
// session is loaded however fast the machine is. Its `sh` writes each extractor run's offset
// and bytes to a log (runs()), waits at offset 0 while the hold file is there, and fails at
// offset 0 once fail() was called. The tail starts at 64 KiB here and is 32 KiB long.
const SPAN = 32 * 1024;
const SHIM = `#!/bin/sh
echo "$3 $4" >> "$SPAWN_LOG"
if [ "$3" = "0" ]; then
  while [ -e "$SPAWN_HOLD" ]; do sleep 0.05; done
  if [ -e "$SPAWN_FAIL" ]; then echo "held read failed" >&2; exit 3; fi
fi
exec ${SH} "$@"
`;
function held() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-held-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "sh"), SHIM);
  chmodSync(join(dir, "bin", "sh"), 0o755);
  const log = join(dir, "runs.log");
  const hold = join(dir, "hold");
  const fail = join(dir, "fail");
  writeFileSync(log, "");
  writeFileSync(hold, "");
  const srv = createServer({ hash: "end-test", tailMin: 2 * SPAN, tailSpan: SPAN, env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1", SPAWN_LOG: log, SPAWN_HOLD: hold, SPAWN_FAIL: fail } });
  servers.push(srv);
  let id = 0;
  const ask = async (fields) => JSON.parse(await srv.handle({ id: ++id, v: 1, op: "turns", harness: "claude", wait_ms: 5000, ...fields }));
  const runs = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => Number(l.split(" ")[0]));
  return { srv, ask, runs, release: () => rmSync(hold, { force: true }), fail: () => writeFileSync(fail, ""), holding: () => existsSync(hold) };
}
// A step that leaves its turn open: it calls a tool.
const working = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }, { type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: "ls" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: uuid(i), timestamp: at(i) });
const filler = (k) => `Answer ${k}. ${"lorem ipsum ".repeat(40)}`;
const prompts = (r) => r.ok.turns.map((t) => fromWire(t).prompt);

test("a file that grows while it is read has only its new bytes read for the tail, and tail turns count back from the newest", async () => {
  const h = held();
  const file = session(400, filler);
  const size0 = statSync(file).size;
  expect(size0).toBeGreaterThan(4 * SPAN);
  const first = await h.ask({ file, from: "end", limit: 5 });
  expect(first.error).toBeUndefined();
  expect(first.ok.loaded).toBe(false);
  expect(first.ok.tail).toMatchObject({ at: size0 - SPAN, size: size0, partial: false });
  // No number of a tail turn is one a turn request takes: -1 is the newest.
  expect(numbers(first)).toEqual([-5, -4, -3, -2, -1]);
  expect(prompts(first).at(-1)).toBe("Question 400.");
  const byNumber = await h.ask({ op: "turn", file, n: -1 });
  expect(byNumber.error?.code).toBe("bad_request");
  // One turn more in the file: the tail goes on from where it ended.
  appendFileSync(file, `${prompt(9000, "Live 1.")}\n${answer(9001, "ok")}\n`);
  const size1 = statSync(file).size;
  const second = await h.ask({ file, from: "end", limit: 5 });
  expect(second.ok.loaded).toBe(false);
  expect(second.ok.tail).toMatchObject({ at: size0 - SPAN, size: size1, turns: first.ok.tail.turns + 1 });
  expect(prompts(second).slice(-2)).toEqual(["Question 400.", "Live 1."]);
  expect(numbers(second)).toEqual([-5, -4, -3, -2, -1]);
  const before = h.runs().length;
  const third = await h.ask({ file, from: "end", limit: 5 });
  expect(third.ok.tail.size).toBe(size1);
  // The file's end was read once from the tail's start, then only from the old end on, and an
  // ask at the same size ran no extractor. The read from the top ran once, and is still held.
  expect(h.runs().length).toBe(before);
  expect(h.runs().filter((o) => o > 0 && o < size0)).toEqual([size0 - SPAN]);
  expect(h.runs().filter((o) => o === 0).length).toBe(1);
}, 60000);

test("a file that ends in one turn longer than the tail answers that turn's newest part, marked as partial", async () => {
  const h = held();
  const file = session(300, filler);
  const steps = [prompt(9000, "Run the whole night.")];
  for (let i = 1; i <= 200; i++) steps.push(answer(9000 + i, `Step ${i}. ${"work ".repeat(80)}`));
  appendFileSync(file, `${steps.join("\n")}\n`);
  const size = statSync(file).size;
  const r = await h.ask({ file, from: "end", limit: 5 });
  expect(r.error).toBeUndefined();
  expect(r.ok.loaded).toBe(false);
  expect(r.ok.tail).toEqual({ at: size - SPAN, size, turns: 1, partial: true });
  expect(numbers(r)).toEqual([-1]);
  // Its prompt is before the tail, so it has none; what it said last is there.
  expect(prompts(r)).toEqual([""]);
  expect(JSON.stringify(r.ok.turns)).toContain("Step 200.");
  expect(JSON.stringify(r.ok.turns)).not.toContain("Run the whole night.");
  // One read of the tail's bytes: no wider read, and none from the top beside the held one.
  expect(h.runs().filter((o) => o > 0 && o < size)).toEqual([size - SPAN]);
  expect(h.runs().filter((o) => o === 0).length).toBe(1);
}, 60000);

test("a notification for the turn before the tail is not a turn of the tail", async () => {
  const h = held();
  const file = session(300, filler);
  const lines = [prompt(9000, "Start the long work.")];
  for (let i = 1; i <= 120; i++) lines.push(working(9000 + i, `Step ${i}. ${"work ".repeat(80)}`));
  lines.push(prompt(9500, "<task-notification>\n<task-id>task-1</task-id>\n<status>completed</status>\n<summary>The build ended.</summary>\n</task-notification>"), answer(9501, "The build is done."));
  lines.push(prompt(9600, "Typed last."), answer(9601, "Final."));
  appendFileSync(file, `${lines.join("\n")}\n`);
  const r = await h.ask({ file, from: "end", limit: 5 });
  expect(r.ok.loaded).toBe(false);
  expect(r.ok.tail).toMatchObject({ turns: 1, partial: false });
  expect(prompts(r)).toEqual(["Typed last."]);
  // As in the whole session, where it counts on the turn it is for.
  h.release();
  const whole = await h.ask({ file, from: "end", limit: 2, after: r.ok.tail.size, wait_ms: 20000 });
  expect(whole.ok.loaded).toBe(true);
  expect(prompts(whole)).toEqual(["Start the long work.", "Typed last."]);
  expect(fromWire(whole.ok.turns[0]).followups).toBe(1);
}, 60000);

test("wait_ms bounds a request from the end, and after waits for more than the tail it names", async () => {
  const h = held();
  const file = session(400, filler);
  // No wait: the answer comes before the tail is read, and holds no turns from the middle.
  const none = await h.ask({ file, from: "end", limit: 5, wait_ms: 0 });
  expect(none.error).toBeUndefined();
  expect(none.ok).toMatchObject({ from: "end", loaded: false, count: null, next: null, tail: null, rest: null, turns: [] });
  const first = await h.ask({ file, from: "end", limit: 5 });
  expect(first.ok.tail.size).toBe(statSync(file).size);
  // With the tail it has named, the same request waits: nothing new, so the whole wait.
  let t0 = performance.now();
  const same = await h.ask({ file, from: "end", limit: 5, after: first.ok.tail.size, wait_ms: 400 });
  expect(performance.now() - t0).toBeGreaterThanOrEqual(350);
  expect(same.ok.tail.size).toBe(first.ok.tail.size);
  // It answers as soon as the file has more.
  t0 = performance.now();
  const more = h.ask({ file, from: "end", limit: 5, after: first.ok.tail.size, wait_ms: 20000 });
  await sleep(100);
  appendFileSync(file, `${prompt(9000, "Live 1.")}\n${answer(9001, "ok")}\n`);
  const grown = await more;
  expect(performance.now() - t0).toBeLessThan(15000);
  expect(grown.ok.tail.size).toBeGreaterThan(first.ok.tail.size);
  expect(prompts(grown).at(-1)).toBe("Live 1.");
  // And once the session is loaded, with real numbers.
  const done = h.ask({ file, from: "end", limit: 5, after: grown.ok.tail.size, wait_ms: 20000 });
  await sleep(100);
  h.release();
  const whole = await done;
  expect(whole.ok.loaded).toBe(true);
  expect(whole.ok.tail).toBeNull();
  expect(numbers(whole)).toEqual(range(397, 401));
}, 60000);

test("a read from the top that fails is an error for a request from the end too, not a tail page for ever", async () => {
  const h = held();
  const file = session(400, filler);
  const first = await h.ask({ file, from: "end", limit: 5 });
  expect(first.ok.tail).not.toBeNull();
  h.fail();
  h.release();
  for (let i = 0; i < 2; i++) {
    const top = await h.ask({ file });
    expect(top.error?.code).toBe("read_failed");
    const end = await h.ask({ file, from: "end", limit: 5 });
    expect(end.error?.code).toBe("read_failed");
  }
}, 60000);

test("the tail is let go once the session is read, whatever request comes next", async () => {
  const h = held();
  const file = session(400, filler);
  const first = await h.ask({ file, from: "end", limit: 5 });
  expect(first.ok.tail).not.toBeNull();
  expect(h.srv.tails()).toBe(1);
  h.release();
  const top = await h.ask({ file, wait_ms: 20000 });
  expect(top.ok.loaded).toBe(true);
  expect(h.srv.tails()).toBe(0);
}, 60000);

test("a small file not read yet answers no turns from the end, then its newest once read", async () => {
  const h = held();
  const file = session(20);
  expect(statSync(file).size).toBeLessThan(2 * SPAN);
  const early = await h.ask({ file, from: "end", limit: 5, wait_ms: 50 });
  expect(early.ok).toMatchObject({ from: "end", loaded: false, count: null, next: null, tail: null, rest: null, turns: [] });
  h.release();
  const whole = await h.ask({ file, from: "end", limit: 5, wait_ms: 20000 });
  expect(whole.ok.loaded).toBe(true);
  expect(numbers(whole)).toEqual(range(16, 20));
}, 60000);

test("a session read to its end answers a turn the file gained since, from the end", async () => {
  const ask = server();
  const file = session(20);
  const whole = await ask({ file, from: "end", limit: 5 });
  expect(whole.ok.loaded).toBe(true);
  expect(numbers(whole)).toEqual(range(16, 20));
  appendFileSync(file, `${prompt(9000, "Live 1.")}\n${answer(9001, "ok")}\n`);
  const more = await ask({ file, from: "end", limit: 5 });
  expect(more.ok.count).toBe(21);
  expect(numbers(more)).toEqual(range(17, 21));
  expect(prompts(more).at(-1)).toBe("Live 1.");
}, 60000);

test("a file that was missing answers its turns from the end once it is there", async () => {
  const ask = server();
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-end-"));
  dirs.push(dir);
  const file = join(dir, `${SID}.jsonl`);
  const none = await ask({ file, from: "end", limit: 5 });
  expect(none.ok).toMatchObject({ missing: true, turns: [] });
  writeFileSync(file, `${prompt(2, "Question 1.")}\n${answer(3, "Answer 1.")}\n`);
  const there = await ask({ file, from: "end", limit: 5 });
  expect(there.ok.missing).toBe(false);
  expect(prompts(there)).toEqual(["Question 1."]);
}, 60000);

test("a file that got shorter than its tail was read to has its tail read anew", async () => {
  const h = held();
  const file = session(400, filler);
  const first = await h.ask({ file, from: "end", limit: 5 });
  expect(prompts(first).at(-1)).toBe("Question 400.");
  const lines = [];
  for (let k = 1; k <= 300; k++) lines.push(prompt(2 * k, `Question ${k}.`), answer(2 * k + 1, filler(k)));
  writeFileSync(file, `${lines.join("\n")}\n`);
  const size = statSync(file).size;
  expect(size).toBeGreaterThan(2 * SPAN);
  const second = await h.ask({ file, from: "end", limit: 5 });
  expect(second.ok.loaded).toBe(false);
  expect(second.ok.tail).toMatchObject({ at: size - SPAN, size });
  expect(prompts(second).at(-1)).toBe("Question 300.");
}, 60000);
