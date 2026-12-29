// bun test: turns from the newest turn (from: "end") beside hello's capabilities, version 2,
// cancel and a deadline. hello gives turns as revision 3 with the bounds of limit; a version 2
// request may carry from, limit, summary and after; and a request from the end that waits for
// a read is ended by cancel, and answers at its deadline with what it has.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { LIMIT_DEFAULT, LIMIT_MAX, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { root, sleep } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const servers = [];
afterAll(() => { for (const s of servers) s.close(); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const sent = async (c, req) => JSON.parse(await c.handle(JSON.stringify({ v: 1, ...req })));

const FIXTURE = join(root, "test/fixtures/session.jsonl");
function session() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-endd-"));
  const file = join(dir, "00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(file, readFileSync(FIXTURE, "utf8"));
  return { file, harness: "claude" };
}
// A server whose read of a session does not end for 5 s: a stand-in sh on the PATH that
// sleeps. runMs ends the stand-in a second in, so the test leaves no process behind.
function slowServer() {
  const bin = mkdtempSync(join(tmpdir(), "threads-slow-end-"));
  writeFileSync(join(bin, "sh"), `#!${Bun.which("sh")}\nexec sleep 5\n`, { mode: 0o755 });
  return made({ runMs: 1000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } });
}

test("hello gives turns as revision 3, with the most and the usual number of turns a page from the end holds", () => {
  const turns = capabilities().turns;
  expect(turns.rev).toBe(3);
  expect(turns.limit_max).toBe(LIMIT_MAX);
  expect(turns.limit_default).toBe(LIMIT_DEFAULT);
});

test("a version 2 turns request from the end is served and answered as version 2", async () => {
  const addr = { file: FIXTURE, harness: "claude" };
  for (const more of [{ from: "end" }, { from: "end", limit: 2 }, { from: "end", summary: true }, { from: "end", after: 0 }]) {
    expect(check({ id: 1, v: 2, op: "turns", ...addr, ...more })).toBe(null);
  }
  const conn = made().connection();
  const whole = await sent(conn, { id: 1, op: "turns", ...addr });
  const count = whole.ok.turns.length;
  expect(count).toBeGreaterThan(1);
  const r = await sent(conn, { id: 2, v: 2, op: "turns", ...addr, from: "end", limit: 1, summary: true });
  expect(r.v).toBe(2);
  expect(r.ok?.from).toBe("end");
  expect(r.ok?.count).toBe(count);
  expect(r.ok?.turns?.map((t) => t.n)).toEqual([count]);
  // A field turns does not have is still refused by name in version 2.
  const bad = await sent(conn, { id: 3, v: 2, op: "turns", ...addr, from: "end", limt: 1 });
  expect(bad.error?.code).toBe("bad_request");
  expect(bad.error?.message).toContain('"limt"');
});

test("a turns request from the end with a deadline shorter than its wait answers at the deadline, with no turns", async () => {
  const conn = slowServer().connection();
  const at = Date.now();
  const r = await sent(conn, { id: 1, op: "turns", ...session(), from: "end", wait_ms: 20000, deadline_ms: 300 });
  expect(Date.now() - at).toBeLessThan(3000);
  expect(r.ok?.from).toBe("end");
  expect(r.ok?.loaded).toBe(false);
  expect(r.ok?.turns).toEqual([]);
  expect(r.ok?.count).toBe(null);
}, 30000);

test("a cancelled turns request from the end answers cancelled within 1 second", async () => {
  const conn = slowServer().connection();
  const asked = sent(conn, { id: "t", op: "turns", ...session(), from: "end", wait_ms: 20000 });
  await sleep(150);
  const at = Date.now();
  const c = await sent(conn, { id: "c", op: "cancel", target: "t" });
  expect(c.ok).toEqual({ target: "t", found: true });
  const r = await asked;
  expect(Date.now() - at).toBeLessThan(1000);
  expect(r.error?.code).toBe("cancelled");
}, 30000);
