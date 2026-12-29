// bun test: the ledger op beside hello's capabilities, version 2, cancel and a deadline. hello
// names the ledger's own version in methods and its bounds in capabilities; a version 2 ledger
// request may carry the op's fields and any other is refused by name; and a ledger request
// that waits for a read is ended by cancel and by a deadline.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CAP, LEDGER_PAGE, LEDGER_PAGE_MAX, LEDGER_V, MAX_MIN, OPS, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { root, sleep } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const servers = [];
afterAll(() => { for (const s of servers) s.close(); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const sent = async (c, req) => JSON.parse(await c.handle(JSON.stringify({ v: 1, ...req })));

const FIXTURE = join(root, "test/fixtures/session.jsonl");
const ADDR = { file: FIXTURE, harness: "claude" };
function session() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-lv2-"));
  const file = join(dir, "00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(file, readFileSync(FIXTURE, "utf8"));
  return { file, harness: "claude" };
}
// A server whose read of a session does not end for 5 s: a stand-in sh on the PATH that
// sleeps. runMs ends the stand-in a second in, so the test leaves no process behind.
function slowServer() {
  const bin = mkdtempSync(join(tmpdir(), "threads-slow-lv2-"));
  writeFileSync(join(bin, "sh"), `#!${Bun.which("sh")}\nexec sleep 5\n`, { mode: 0o755 });
  return made({ runMs: 1000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } });
}

test("hello names the ledger's version in methods, and its bounds in capabilities", async () => {
  expect(OPS).toContain("ledger");
  expect(capabilities().ledger).toEqual({ rev: 1, lv: LEDGER_V, limit_default: LEDGER_PAGE, limit_max: LEDGER_PAGE_MAX, max_min: MAX_MIN, max_max: CAP, wait_max: 25000, wait_default: 20000 });
  const hello = await sent(made().connection(), { id: "h", op: "hello", versions: [1, 2] });
  expect(hello.v).toBe(2);
  expect(hello.ok?.methods?.ledger).toBe(LEDGER_V);
  expect(hello.ok?.capabilities?.ledger?.lv).toBe(LEDGER_V);
  expect(hello.ok?.ops).toContain("ledger");
});

test("a version 2 ledger request with the op's fields is served as version 2, and any other field is refused by name", async () => {
  expect(check({ id: 1, v: 2, op: "ledger", ...ADDR, lv: LEDGER_V, filter: { user: true }, next: null, limit: 3, max: MAX_MIN, going: false, wait_ms: 0 })).toBe(null);
  const conn = made().connection();
  const r = await sent(conn, { id: 1, v: 2, op: "ledger", ...ADDR, limit: 3 });
  expect(r.v).toBe(2);
  expect(r.ok?.lv).toBe(LEDGER_V);
  expect(r.ok?.rows?.length).toBe(3);
  const next = await sent(conn, { id: 2, v: 2, op: "ledger", ...ADDR, limit: 3, next: r.ok.next });
  expect(next.v).toBe(2);
  expect(next.ok?.rows?.length).toBeGreaterThan(0);
  const bad = await sent(conn, { id: 3, v: 2, op: "ledger", ...ADDR, limt: 3 });
  expect(bad.v).toBe(2);
  expect(bad.error?.code).toBe("bad_request");
  expect(bad.error?.message).toContain('"limt"');
  // A next token from another server is refused in the request's own version.
  const other = await sent(made().connection(), { id: 4, v: 2, op: "ledger", ...ADDR, limit: 3, next: r.ok.next });
  expect(other.v).toBe(2);
  expect(other.error?.code).toBe("bad_cursor");
  expect(other.error?.retry).toBe("restart");
});

test("a ledger request that waits for a read is ended by cancel, and past its deadline answers timeout", async () => {
  const conn = slowServer().connection();
  const asked = sent(conn, { id: "l", op: "ledger", ...session(), wait_ms: 20000 });
  await sleep(150);
  const at = Date.now();
  expect((await sent(conn, { id: "c", op: "cancel", target: "l" })).ok).toEqual({ target: "l", found: true });
  expect((await asked).error?.code).toBe("cancelled");
  expect(Date.now() - at).toBeLessThan(1000);
  const late = await sent(conn, { id: "d", op: "ledger", ...session(), wait_ms: 20000, deadline_ms: 300 });
  expect(late.error?.code).toBe("timeout");
  expect(late.error?.retry).toBe("later");
}, 30000);
