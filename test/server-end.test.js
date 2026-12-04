// bun test: the session server pages a session from its newest turn (turns { from: "end" }),
// answers summaries with no reply text or steps (summary: true), and for a large file it has
// not read yet answers the newest turns from the file's last bytes while the read from the
// top goes on.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, TAIL_MIN } from "../mods/agent-threads/server/index.js";
import { LIMIT_MAX, PROMPT_START, check, fromWire } from "../mods/agent-threads/server/protocol.js";
import { bigFixture, sleep } from "./server-harness.js";

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function server() {
  const srv = createServer({ hash: "end-test" });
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
  expect(page.ok.rest).toEqual({ count: 0, size: 0, first: null, last: null });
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
});

test("a large file not yet read answers its newest turns from its last bytes, and the same turns by number once it is read", async () => {
  const ask = server();
  const file = bigFixture(24, "dense");
  expect(24 * 1024 * 1024).toBeGreaterThan(TAIL_MIN);
  const first = await ask({ file, from: "end", limit: 5 });
  expect(first.error).toBeUndefined();
  expect(first.ok.loaded).toBe(false);
  expect(first.ok.count).toBeNull();
  expect(first.ok.next).toBeNull();
  expect(first.ok.tail.size).toBeGreaterThan(TAIL_MIN);
  expect(first.ok.tail.at).toBeGreaterThan(first.ok.tail.size / 2);
  expect(first.ok.tail.turns).toBeGreaterThanOrEqual(first.ok.turns.length);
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
