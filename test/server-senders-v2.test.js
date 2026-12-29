// bun test: the sender ops beside hello's capabilities, version 2, cancel and a deadline. hello
// lists senders.check and gives open as revision 2 with the bounds of a senders list; a version
// 2 open may carry senders and a version 2 senders.check its own fields, and any other field is
// refused by name; a senders.check that waits for a read is ended by cancel and by a deadline.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CHECK_MAX, OPS, RULE_CHARS, SENDERS_MAX, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { root, sleep } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const servers = [];
afterAll(() => { for (const s of servers) s.close(); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const sent = async (c, req) => JSON.parse(await c.handle(JSON.stringify({ v: 1, ...req })));

const FIXTURE = join(root, "test/fixtures/session.jsonl");
const ADDR = { file: FIXTURE, harness: "claude" };
const RULE = { name: "Relay", prefix: "[{name}] " };
function session() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-sv2-"));
  const file = join(dir, "00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(file, readFileSync(FIXTURE, "utf8"));
  return { file, harness: "claude" };
}
// A server whose read of a session does not end for 5 s: a stand-in sh on the PATH that
// sleeps. runMs ends the stand-in a second in, so the test leaves no process behind.
function slowServer() {
  const bin = mkdtempSync(join(tmpdir(), "threads-slow-sv2-"));
  writeFileSync(join(bin, "sh"), `#!${Bun.which("sh")}\nexec sleep 5\n`, { mode: 0o755 });
  return made({ runMs: 1000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } });
}

test("hello lists senders.check, and gives open as revision 2 with the bounds of a senders list", async () => {
  expect(OPS).toContain("senders.check");
  const caps = capabilities();
  expect(caps.open.rev).toBe(2);
  expect(caps.open.senders_max).toBe(SENDERS_MAX);
  expect(caps.open.rule_chars).toBe(RULE_CHARS);
  expect(caps["senders.check"]).toMatchObject({ rev: 1, max_max: CHECK_MAX, rule_chars: RULE_CHARS });
  const hello = await sent(made().connection(), { id: "h", op: "hello", versions: [1, 2] });
  expect(hello.ok?.capabilities?.["senders.check"]?.rev).toBe(1);
  expect(hello.ok?.ops).toContain("senders.check");
});

test("version 2 takes senders on open and senders.check's own fields, and refuses any other by name", async () => {
  expect(check({ id: 1, v: 2, op: "open", ...ADDR, senders: [RULE] })).toBe(null);
  expect(check({ id: 1, v: 2, op: "senders.check", ...ADDR, rule: RULE, from: 1, max: 10, wait_ms: 0 })).toBe(null);
  expect(check({ id: 1, v: 2, op: "senders.check", ...ADDR, rule: RULE, form: 1 })?.message).toContain('"form"');
  const conn = made().connection();
  const open = await sent(conn, { id: 1, v: 2, op: "open", ...ADDR, senders: [RULE] });
  expect(open.v).toBe(2);
  expect(open.ok?.senders?.rules).toBe(1);
  const r = await sent(conn, { id: 2, v: 2, op: "senders.check", ...ADDR, rule: RULE });
  expect(r.v).toBe(2);
  expect(Number.isInteger(r.ok?.hits)).toBe(true);
  expect(r.ok?.of).toBeGreaterThan(0);
  // A rule that would not run is refused in the request's own version.
  const bad = await sent(conn, { id: 3, v: 2, op: "senders.check", ...ADDR, rule: { name: "None" } });
  expect(bad.v).toBe(2);
  expect(bad.error?.code).toBe("bad_request");
});

test("a senders.check that waits for a read is ended by cancel, and past its deadline answers timeout", async () => {
  const conn = slowServer().connection();
  const addr = session();
  const asked = sent(conn, { id: "s", op: "senders.check", ...addr, rule: RULE, wait_ms: 20000 });
  await sleep(150);
  const at = Date.now();
  expect((await sent(conn, { id: "c", op: "cancel", target: "s" })).ok).toEqual({ target: "s", found: true });
  expect((await asked).error?.code).toBe("cancelled");
  expect(Date.now() - at).toBeLessThan(1000);
  const late = await sent(conn, { id: "d", op: "senders.check", ...session(), rule: RULE, wait_ms: 20000, deadline_ms: 300 });
  expect(late.error?.code).toBe("timeout");
  expect(late.error?.retry).toBe("later");
}, 30000);

test("an open with senders and a deadline shorter than its wait answers at the deadline, marked partial", async () => {
  const conn = slowServer().connection();
  const at = Date.now();
  const r = await sent(conn, { id: 1, op: "open", ...session(), senders: [RULE], wait_ms: 20000, deadline_ms: 300 });
  expect(Date.now() - at).toBeLessThan(3000);
  expect(r.ok?.loaded).toBe(false);
  expect(r.ok?.partial).toBe(true);
  expect(r.ok?.senders?.rules).toBe(1);
}, 30000);
