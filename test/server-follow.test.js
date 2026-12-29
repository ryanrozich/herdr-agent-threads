// bun test: follow, the session server's long poll. A cursor behind the file returns at once, an
// append wakes a waiting follow within a second, no change returns at wait_ms, a new transcript
// in the folder returns new with its path, and a file cut shorter says replaced. Over stdio, and
// once over the daemon.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv, root, rpcRun, serve, sleep, stopDaemons } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const S = serve();
const homes = [];
afterAll(async () => { await S.close(); await stopDaemons(homes); });

const LINES = readFileSync(join(root, "test/fixtures/session.jsonl"), "utf8").trimEnd().split("\n");
const HALF = Math.floor(LINES.length / 2);
// A session file holding the fixture's first half, in a folder of its own.
function growing() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srvf-"));
  const file = join(dir, "00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(file, `${LINES.slice(0, HALF).join("\n")}\n`);
  return { dir, file, addr: { file, harness: "claude" } };
}
const rest = (file) => appendFileSync(file, `${LINES.slice(HALF).join("\n")}\n`);
async function cursorOf(addr) {
  const r = await S.ask({ op: "open", ...addr });
  return r?.ok?.cursor ?? null;
}

test("follow with a cursor behind the file returns change at once", async () => {
  const g = growing();
  const cursor = await cursorOf(g.addr);
  expect(cursor).not.toBe(null);
  rest(g.file);
  const t0 = Date.now();
  const r = await S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 10000 });
  expect(r?.ok?.woke).toBe("change");
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(r?.ok?.count).toBeGreaterThan(0);
  expect(r?.ok?.replaced).toBe(false);
  expect(r?.ok?.cursor?.offset).toBeGreaterThan(cursor.offset);
}, 30000);

test("a change brings the turns when asked for a page of them: what turns since that cursor answers", async () => {
  const g = growing();
  const cursor = await cursorOf(g.addr);
  const pending = S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 15000, page: 262144 });
  await sleep(200);
  rest(g.file);
  const r = await pending;
  const t = await S.ask({ op: "turns", ...g.addr, since: cursor, next: null, max: 262144 });
  expect(r?.ok?.woke).toBe("change");
  expect(t?.ok?.turns.length).toBeGreaterThan(0);
  // The append can be read in two parts: then the page ends where the follow did.
  if (r.ok.cursor.seq === t.ok.cursor.seq) expect(r.ok.page).toEqual(t.ok);
  else expect(r.ok.page.cursor).toEqual(r.ok.cursor);
  // No page with a wait that ran out, nor with a cursor the server has nothing after.
  const none = await S.ask({ op: "follow", ...g.addr, cursor: t.ok.cursor, wait_ms: 100, page: 262144 });
  expect(none?.ok?.woke).toBe("timeout");
  expect(none?.ok?.page).toBe(undefined);
  const old = await S.ask({ op: "follow", ...g.addr, cursor: { ...cursor, seq: "other.0" }, wait_ms: 15000, page: 262144 });
  expect(old?.ok).toMatchObject({ woke: "change", replaced: true });
  expect(old?.ok?.page).toBe(undefined);
}, 30000);

test("an append wakes a waiting follow with change within 1,000 ms", async () => {
  const g = growing();
  const cursor = await cursorOf(g.addr);
  const pending = S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 15000 });
  await sleep(400);
  const at = Date.now();
  rest(g.file);
  const r = await pending;
  expect(r?.ok?.woke).toBe("change");
  expect(Date.now() - at).toBeLessThan(1000);
  // turns since the old cursor gives the turns the append changed.
  const t = await S.ask({ op: "turns", ...g.addr, since: cursor, next: null });
  expect(t?.ok?.turns?.length).toBeGreaterThan(0);
}, 30000);

test("no change gives timeout after wait_ms", async () => {
  const g = growing();
  const cursor = await cursorOf(g.addr);
  const t0 = Date.now();
  const r = await S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 300 });
  const took = Date.now() - t0;
  expect(r?.ok?.woke).toBe("timeout");
  expect(took).toBeGreaterThanOrEqual(280);
  expect(took).toBeLessThan(2000);
  expect(r?.ok?.fresh).toEqual([]);
}, 30000);

test("a new .jsonl in the folder gives new with its path in fresh", async () => {
  const g = growing();
  const cursor = await cursorOf(g.addr);
  const pending = S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 15000 });
  await sleep(400);
  const other = join(g.dir, "00000000-0000-4000-8000-000000000002.jsonl");
  writeFileSync(other, `${LINES[0]}\n`);
  const r = await pending;
  expect(r?.ok?.woke).toBe("new");
  expect(r?.ok?.fresh).toEqual([other]);
  // Reported once: the next follow waits.
  const again = await S.ask({ op: "follow", ...g.addr, cursor: r?.ok?.cursor ?? cursor, wait_ms: 300 });
  expect(again?.ok?.woke).toBe("timeout");
}, 30000);

test("a file cut shorter gives replaced: true, and turns since the old cursor says so too", async () => {
  const g = growing();
  rest(g.file);
  const cursor = await cursorOf(g.addr);
  writeFileSync(g.file, `${LINES.slice(0, 4).join("\n")}\n`);
  const r = await S.ask({ op: "follow", ...g.addr, cursor, wait_ms: 10000 });
  expect(r?.ok?.woke).toBe("change");
  expect(r?.ok?.replaced).toBe(true);
  const t = await S.ask({ op: "turns", ...g.addr, since: cursor, next: null });
  expect(t?.ok?.replaced).toBe(true);
  expect(t?.ok?.turns?.length).toBe(t?.ok?.count);
}, 30000);

test("follow through the daemon wakes on an append", async () => {
  const g = growing();
  const home = mkdtempSync(join(tmpdir(), "threads-srvfd-"));
  homes.push(home);
  const env = daemonEnv(home);
  const o = await rpcRun(env, { op: "open", ...g.addr });
  expect(o.code).toBe(0);
  const pending = rpcRun(env, { op: "follow", ...g.addr, cursor: o.reply?.ok?.cursor, wait_ms: 15000 });
  await sleep(600);
  const at = Date.now();
  rest(g.file);
  const r = await pending;
  expect(r.code).toBe(0);
  expect(r.reply?.ok?.woke).toBe("change");
  expect(Date.now() - at).toBeLessThan(1500);
}, 30000);
