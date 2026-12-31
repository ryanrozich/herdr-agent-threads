// bun test: turns { from: "end", before: n } (revision 3 of turns): the page of a session that
// ends just before turn n, by the turn's own number, for a client that holds the turns from n on
// and has no token for the page before them. The page is the one a next token gives, clamped to
// the session's turns, refused with next or after or without from, and no turns at all while
// the session is not read to its end (a number means nothing before that).
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { FIELDS, LIMIT_MAX, capabilities, check, fromWire } from "../mods/agent-threads/server/protocol.js";
import { turnSums } from "../mods/agent-threads/core/turns.js";
import { SH } from "./dash.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function server(opts = {}) {
  const srv = createServer({ hash: "before-test", ...opts });
  servers.push(srv);
  let id = 0;
  return async (fields) => JSON.parse(await srv.handle({ id: ++id, v: 1, op: "turns", harness: "claude", ...fields }));
}

const SID = "00000000-0000-4000-8000-000000000061";
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const prompt = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "user", message: { role: "user", content: text }, uuid: uuid(i), timestamp: at(i) });
const answer = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: uuid(i), timestamp: at(i) });
// A session of n turns: prompt "Question k." and reply "Answer k.", two seconds apart.
function session(n, reply = (k) => `Answer ${k}.`) {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-before-"));
  dirs.push(dir);
  const file = join(dir, `${SID}.jsonl`);
  const lines = [];
  for (let k = 1; k <= n; k++) lines.push(prompt(2 * k, `Question ${k}.`), answer(2 * k + 1, reply(k)));
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
const numbers = (r) => r.ok.turns.map((t) => t.n);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test("hello gives turns as revision 6 (3 has before, 4 has fill, 5 has the sums of rest, 6 has senders), and both versions take before as a field of turns", () => {
  expect(capabilities().turns.rev).toBe(6);
  expect(FIELDS.turns).toContain("before");
  const base = { id: 1, op: "turns", file: "/w/s.jsonl", harness: "claude", from: "end" };
  expect(check({ ...base, v: 1, before: 2951, limit: 50 })).toBeNull();
  expect(check({ ...base, v: 2, before: 2951, limit: 50 })).toBeNull();
});

test("before a turn's number answers the page that ends at the turn before it, as the token of the page after it does", async () => {
  const ask = server();
  const file = session(3000);
  const newest = await ask({ file, from: "end", limit: 50 });
  expect(numbers(newest)).toEqual(range(2951, 3000));
  const r = await ask({ file, from: "end", limit: 50, before: 2951 });
  expect(r.error).toBeUndefined();
  expect(r.ok.from).toBe("end");
  expect(r.ok.loaded).toBe(true);
  expect(r.ok.count).toBe(3000);
  expect(numbers(r)).toEqual(range(2901, 2950));
  expect(fromWire(r.ok.turns.at(-1)).prompt).toBe("Question 2950.");
  expect(r.ok.rest.count).toBe(2900);
  expect(r.ok.tail).toBeNull();
  // The same turns the first page's token gives, and a token of its own for the page before.
  const byToken = await ask({ file, from: "end", limit: 50, next: newest.ok.next });
  expect(r.ok.turns).toEqual(byToken.ok.turns);
  expect(r.ok.next).toBe(byToken.ok.next);
  // The cursor is the session's as it is now, which a pull since it goes on from.
  expect(r.ok.cursor).toEqual(newest.ok.cursor);
  const since = await ask({ file, since: r.ok.cursor, next: null, wait_ms: 0 });
  expect(since.ok.replaced).toBe(false);
  expect(since.ok.turns).toEqual([]);
});

test("a number far from the newest turn is paged to without the pages between", async () => {
  const ask = server();
  const file = session(3000);
  const r = await ask({ file, from: "end", limit: LIMIT_MAX, before: 2401 });
  expect(numbers(r)).toEqual(range(1901, 2400));
  const top = await ask({ file, from: "end", limit: 50, before: 21 });
  expect(numbers(top)).toEqual(range(1, 20));
  expect(top.ok.next).toBeNull();
  expect(top.ok.rest).toEqual({ count: 0, size: 0, first: null, last: null, sums: turnSums([]) });
  const one = await ask({ file, from: "end", limit: 50, before: 2 });
  expect(numbers(one)).toEqual([1]);
});

test("a number past the session's last turn answers its newest page", async () => {
  const ask = server();
  const file = session(120);
  const r = await ask({ file, from: "end", limit: 50, before: 5000 });
  expect(r.ok.count).toBe(120);
  expect(numbers(r)).toEqual(range(71, 120));
  const edge = await ask({ file, from: "end", limit: 50, before: 121 });
  expect(numbers(edge)).toEqual(range(71, 120));
});

test("a page before a number stays under the reply limit, and the next one goes on from where it was cut", async () => {
  const ask = server();
  // 40 turns of about 6 KB each: a 64 KiB reply holds about 10 of them.
  const file = session(40, (k) => `Answer ${k}. ${"lorem ipsum ".repeat(500)}`);
  const seen = [];
  let before = 41;
  let pages = 0;
  while (before > 1) {
    const r = await ask({ file, from: "end", limit: 30, max: 65536, before });
    expect(r.ok.turns.length).toBeGreaterThan(0);
    expect(r.ok.turns.length).toBeLessThan(30);
    expect(numbers(r).at(-1)).toBe(before - 1);
    seen.unshift(...numbers(r));
    before = numbers(r)[0];
    pages++;
  }
  expect(pages).toBeGreaterThan(2);
  expect(seen).toEqual(range(1, 40));
});

test("before is refused under 2, without from, and with next or after", () => {
  const base = { id: 1, v: 1, op: "turns", file: "/w/s.jsonl", harness: "claude" };
  expect(check({ ...base, from: "end", before: 2 })).toBeNull();
  expect(check({ ...base, from: "end", before: 1 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", before: 0 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", before: 2.5 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", before: "12" })?.code).toBe("bad_request");
  expect(check({ ...base, before: 12 })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", before: 12, next: "g.0.5" })?.code).toBe("bad_request");
  expect(check({ ...base, from: "end", before: 12, after: 4096 })?.code).toBe("bad_request");
  // null is the same as not sent, as for the other fields.
  expect(check({ ...base, from: "end", before: null })).toBeNull();
});

// A server whose read from the top is held until release(): a stand-in sh on its PATH waits at
// offset 0 while the hold file is there. The tail starts at 64 KiB here, so the server has a
// tail to answer a plain request from the end with meanwhile.
const SPAN = 32 * 1024;
const SHIM = `#!/bin/sh
if [ "$3" = "0" ]; then
  while [ -e "$SPAWN_HOLD" ]; do sleep 0.05; done
fi
exec ${SH} "$@"
`;
function held() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-before-held-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "sh"), SHIM);
  chmodSync(join(dir, "bin", "sh"), 0o755);
  const hold = join(dir, "hold");
  writeFileSync(hold, "");
  const ask = server({ tailMin: 2 * SPAN, tailSpan: SPAN, env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1", SPAWN_HOLD: hold } });
  return { ask, release: () => rmSync(hold, { force: true }) };
}

test("a session not read to its end answers no turns for a number, never its tail, and the page once it is read", async () => {
  const h = held();
  const file = session(400, (k) => `Answer ${k}. ${"lorem ipsum ".repeat(40)}`);
  // The tail is there for a request from the end with no number.
  const tail = await h.ask({ file, from: "end", limit: 5, wait_ms: 5000 });
  expect(tail.ok.loaded).toBe(false);
  expect(numbers(tail)).toEqual([-5, -4, -3, -2, -1]);
  // A number is the whole session's: nothing until it is read, within the wait.
  const t0 = Date.now();
  const early = await h.ask({ file, from: "end", limit: 5, before: 396, wait_ms: 300 });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
  expect(early.error).toBeUndefined();
  expect(early.ok.from).toBe("end");
  expect(early.ok.loaded).toBe(false);
  expect(early.ok.count).toBeNull();
  expect(early.ok.turns).toEqual([]);
  expect(early.ok.tail).toBeNull();
  expect(early.ok.next).toBeNull();
  // A request that waits is answered as soon as the read ends.
  const waiting = h.ask({ file, from: "end", limit: 5, before: 396, wait_ms: 20000 });
  h.release();
  const r = await waiting;
  expect(r.ok.loaded).toBe(true);
  expect(r.ok.count).toBe(400);
  expect(numbers(r)).toEqual(range(391, 395));
}, 60000);

test("a file that is gone answers a number with no turns and missing", async () => {
  const ask = server();
  const r = await ask({ file: join(tmpdir(), "threads-no-such-session-before.jsonl"), from: "end", before: 10, wait_ms: 2000 });
  expect(r.error).toBeUndefined();
  expect(r.ok.missing).toBe(true);
  expect(r.ok.turns).toEqual([]);
});
