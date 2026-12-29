// bun test: the session server's ledger op, which answers the Trajectory's rows, totals and
// filters. Its rows and totals must be the ones core/ledger.js builds directly from the same
// session (the staged one, test/make-fixture.js), newest first in pages cut by count and by
// bytes, with the filter applied by the server, and a build too long for one request comes over
// several, so a client that stops asking has cancelled. Made-up sessions only.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { ALL_ROWS, filterRows, ledgerBuild, toggleFilter } from "../mods/agent-threads/core/ledger.js";
import * as P from "../mods/agent-threads/server/protocol.js";
import { REMOTE_FILES } from "../mods/agent-threads/remote.js";
import { modDir, refBuild, root } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const { CAP, MAX_MIN } = P;
// Loaded here, not at the top, so a commit with no ledger op fails at an expect.
const { createServer } = await import("../mods/agent-threads/server/index.js");

// The staged session with some flags (test/make-fixture.js), as a file.
function staged(...flags) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "f.jsonl");
  execFileSync("bun", [join(root, "test/make-fixture.js"), file, "00000000-0000-4000-8000-000000000009", "/tmp/threads-demo", ...flags], { stdio: "ignore" });
  return file;
}
// A row as it must travel: every field but the turn it was made from and a heading's step
// rows, with the turn's number, as JSON gives it back. Written out here, not taken from the
// server's own wire function.
const plain = (r) => {
  const { turn, steps, ...rest } = r;
  return JSON.parse(JSON.stringify({ ...rest, n: turn.n }));
};
const plainTotals = (t) => {
  const { heads, ...rest } = t;
  return JSON.parse(JSON.stringify(rest));
};

const servers = [];
function server(opts = {}) {
  const srv = createServer({ gen: "ledger", ...opts });
  servers.push(srv);
  let seq = 0;
  const lines = [];
  const ask = async (req) => {
    const line = await srv.handle(JSON.stringify({ v: 1, id: `q${++seq}`, ...req }));
    lines.push(line);
    return JSON.parse(line);
  };
  return { srv, ask, lines };
}
afterAll(() => { for (const s of servers) s.close(); });

// Every page of a ledger, the newest first: { rows (oldest first, as the list is), pages }.
async function pullLedger(ask, addr, fields = {}, guard = 500) {
  const pages = [];
  let rows = [];
  let next = null;
  do {
    const r = await ask({ op: "ledger", ...addr, ...fields, next });
    if (!r.ok) return { error: r.error, pages };
    pages.push(r.ok);
    rows = [...r.ok.rows, ...rows];
    next = r.ok.next;
  } while (next != null && pages.length < guard);
  return { rows, pages };
}

const FILE = staged("--extra", "3");
const ADDR = { file: FILE, harness: "claude" };
const REF = ledgerBuild([refBuild(FILE)], { agent: "claude" });

test("hello lists the ledger op, and its version in the method map", async () => {
  const { ask } = server();
  const r = await ask({ op: "hello" });
  expect(r.ok.ops).toContain("ledger");
  expect(r.ok.methods?.ledger).toBe(1);
  expect(P.LEDGER_V).toBe(1);
  expect(P.OPS).toContain("ledger");
});

test("the ledger's rows and totals on the staged session are the ones core/ledger.js builds from it", async () => {
  const { ask } = server();
  const r = await ask({ op: "ledger", ...ADDR });
  expect(r.error).toBe(undefined);
  expect(REF.rows.length).toBe(47);
  expect(r.ok.rows).toEqual(REF.rows.map(plain));
  expect(r.ok.totals).toEqual(plainTotals(REF.totals));
  expect(r.ok.totals.turns).toBe(9);
  expect(r.ok.totals.failed).toBe(1);
  expect([r.ok.lv, r.ok.count, r.ok.of, r.ok.listed, r.ok.next, r.ok.partial]).toEqual([1, 47, 47, 38, null, false]);
  expect(r.ok.filter).toEqual({ ...ALL_ROWS });
  expect([r.ok.loaded, r.ok.missing]).toEqual([true, false]);
  // The session's seq is the one its cursor has.
  const open = await ask({ op: "open", ...ADDR });
  expect(r.ok.seq).toBe(open.ok.cursor.seq);
});

test("a row travels with no turn and no step rows, a heading and a step each with the turn's number", async () => {
  const { ask, lines } = server();
  const r = await ask({ op: "ledger", ...ADDR });
  for (const row of r.ok.rows) {
    expect(["trh", "tr"]).toContain(row.kind);
    expect("turn" in row).toBe(false);
    expect("steps" in row).toBe(false);
    expect(Number.isInteger(row.n)).toBe(true);
    expect(row.key).toBe(row.kind === "trh" ? `0:${row.n}` : `tr:0:${row.n}:${row.key.split(":")[3]}`);
  }
  expect("heads" in r.ok.totals).toBe(false);
  // Plain JSON: none of the mod's wire markers.
  expect(lines.at(-1)).not.toMatch(/"\$(map|set|f32|arr|steps|num|u|turn)"/);
  expect(P.wireRow(REF.rows[0])).toEqual(plain(REF.rows[0]));
  expect(P.wireTotals(REF.totals)).toEqual(plainTotals(REF.totals));
});

test("a limit answers that many of the newest rows, the whole session's totals and a next that brings the older ones", async () => {
  const { ask } = server();
  const first = await ask({ op: "ledger", ...ADDR, limit: 10 });
  const all = REF.rows.map(plain);
  expect(first.ok.rows).toEqual(all.slice(-10));
  expect(first.ok.count).toBe(10);
  expect(first.ok.totals).toEqual(plainTotals(REF.totals));
  expect(typeof first.ok.next).toBe("string");
  const got = await pullLedger(ask, ADDR, { limit: 10 });
  expect(got.pages.map((p) => p.count)).toEqual([10, 10, 10, 10, 7]);
  expect(got.rows).toEqual(all);
  expect(got.pages.at(-1).next).toBe(null);
  // Every page says the same seq and the same totals while the session stays as it is.
  expect(new Set(got.pages.map((p) => p.seq)).size).toBe(1);
  for (const p of got.pages) expect(p.totals).toEqual(first.ok.totals);
});

test("each filter is applied by the server as the core applies it", async () => {
  const { ask } = server();
  for (const key of ["input", "model", "tools", "failed", "user"]) {
    const f = toggleFilter(ALL_ROWS, key);
    const want = filterRows(REF.rows, f);
    // A client names only what it changes: the rest is as with no filter.
    const got = await pullLedger(ask, ADDR, { filter: { [key]: f[key] }, limit: 6 });
    expect([key, got.error]).toEqual([key, undefined]);
    expect([key, got.rows]).toEqual([key, want.rows.map(plain)]);
    expect([key, got.pages[0].filter]).toEqual([key, f]);
    expect([key, got.pages[0].listed, got.pages[0].of]).toEqual([key, want.n, want.rows.length]);
    // The totals are the whole session's whatever is listed.
    expect(got.pages[0].totals).toEqual(plainTotals(REF.totals));
  }
  const failed = await ask({ op: "ledger", ...ADDR, filter: { failed: true } });
  expect(failed.ok.rows.map((r) => r.key)).toEqual(["0:5", "tr:0:5:3"]);
  expect(failed.ok.listed).toBe(1);
});

test("a page is cut by bytes too: no reply is over max, and the pages still join to every row", async () => {
  const file = staged("--extra", "400");
  const addr = { file, harness: "claude" };
  const ref = ledgerBuild([refBuild(file)], { agent: "claude" });
  const { ask, lines } = server();
  const got = await pullLedger(ask, addr, { max: MAX_MIN, limit: P.LEDGER_PAGE_MAX });
  expect(got.error).toBe(undefined);
  expect(got.pages.length).toBeGreaterThan(2);
  for (const line of lines) expect(Buffer.byteLength(line) + 1).toBeLessThanOrEqual(MAX_MIN);
  expect(got.rows.length).toBe(ref.rows.length);
  expect(got.rows).toEqual(ref.rows.map(plain));
  // With no max and no limit a page holds LEDGER_PAGE rows and stays under the reply limit.
  const one = await ask({ op: "ledger", ...addr });
  expect(one.ok.count).toBe(P.LEDGER_PAGE);
  expect(Buffer.byteLength(lines.at(-1)) + 1).toBeLessThanOrEqual(CAP);
  expect(one.ok.rows).toEqual(ref.rows.slice(-P.LEDGER_PAGE).map(plain));
}, 60000);

test("a build too long for one request answers partial with a next, and goes on only when asked again", async () => {
  const file = staged("--extra", "40");
  const addr = { file, harness: "claude" };
  const ref = ledgerBuild([refBuild(file)], { agent: "claude" });
  const turns = ref.totals.turns;
  const { ask } = server({ ledgerTurns: 10, ledgerSlice: 4 });
  const first = await ask({ op: "ledger", ...addr, limit: 5 });
  expect([first.ok.partial, first.ok.rows, first.ok.count, first.ok.totals, first.ok.of, first.ok.listed]).toEqual([true, [], 0, null, null, null]);
  expect([first.ok.built, first.ok.turns]).toEqual([10, turns]);
  expect(typeof first.ok.next).toBe("string");
  // Nothing is built between two requests: the client that stops here has cancelled.
  await new Promise((r) => setTimeout(r, 50));
  const second = await ask({ op: "ledger", ...addr, limit: 5, next: first.ok.next });
  expect([second.ok.partial, second.ok.built]).toEqual([true, 20]);
  const got = await pullLedger(ask, addr, { limit: 5 });
  const partial = got.pages.filter((p) => p.partial);
  expect(partial.length).toBe(Math.ceil(turns / 10) - 1 - 2);
  expect(partial.map((p) => p.built)).toEqual(partial.map((_, i) => 30 + i * 10));
  expect(got.rows).toEqual(ref.rows.map(plain));
  expect(got.pages.at(-1).totals).toEqual(plainTotals(ref.totals));
  // Once built, the session's rows are kept until it changes: the first page is whole at once.
  const again = await ask({ op: "ledger", ...addr, limit: 5 });
  expect([again.ok.partial, again.ok.count]).toEqual([false, 5]);
}, 60000);

// Turns of one prompt and one reply each, numbered from `from`, as a Claude Code transcript's
// lines; tag makes the session's id and the lines' ids.
function plainTurns(from, count, tag) {
  const id = `00000000-0000-4000-8000-0000000000${tag}`;
  const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
  const out = [];
  for (let i = from; i < from + count; i++) {
    const u = `00000000-0000-4000-90${tag}-${String(i * 2).padStart(12, "0")}`;
    const a = `00000000-0000-4000-90${tag}-${String(i * 2 + 1).padStart(12, "0")}`;
    out.push(JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type: "user", message: { role: "user", content: `Step ${i}.` }, uuid: u, timestamp: at(i * 2) }));
    out.push(JSON.stringify({ parentUuid: u, cwd: "/w/shop", sessionId: id, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: a, timestamp: at(i * 2 + 1) }));
  }
  return `${out.join("\n")}\n`;
}

test("two clients that say going differently both get their rows of a long session, each build going on from the other's", async () => {
  const file = staged("--extra", "40", "--open");
  const addr = { file, harness: "claude" };
  const s = refBuild(file);
  const turns = s.turns.length;
  const { ask } = server({ ledgerTurns: 10, ledgerSlice: 4 });
  // One pane follows the running agent (going), another reader does not know: they ask in turn.
  const next = { true: null, false: null };
  const done = {};
  let asked = 0;
  for (let round = 0; round < turns && !(done.true && done.false); round++) {
    for (const going of [true, false]) {
      if (done[going]) continue;
      const r = await ask({ op: "ledger", ...addr, going, limit: 5000, next: next[going] });
      asked++;
      expect(r.error).toBe(undefined);
      if (r.ok.partial) next[going] = r.ok.next;
      else done[going] = r.ok;
    }
  }
  // The turns are built once for both, 10 a request: never one build thrown away for the other.
  expect(Boolean(done.true && done.false)).toBe(true);
  expect(asked).toBeLessThanOrEqual(Math.ceil(turns / 10) + 2);
  for (const going of [true, false]) {
    const ref = ledgerBuild([s], { agent: "claude", going });
    expect([going, done[going].rows]).toEqual([going, ref.rows.map(plain)]);
    expect([going, done[going].totals]).toEqual([going, plainTotals(ref.totals)]);
  }
  expect(done.true.rows.findLast((x) => x.kind === "trh").going).toBe(true);
  expect(done.false.rows.findLast((x) => x.kind === "trh").going).toBe(false);
}, 60000);

// The two tests below count work by the limit on it: ledgerTurns is how many turns' rows one
// request may make, so a request that is not partial made no more than that.
test("after one new line only the turns it changed get new rows, however long the session is", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "grow.jsonl");
  writeFileSync(file, plainTurns(0, 60, 45));
  const addr = { file, harness: "claude" };
  const { ask } = server({ ledgerTurns: 3 });
  const first = await pullLedger(ask, addr, { limit: 5000 });
  expect(first.pages.length).toBe(20);
  for (let i = 60; i < 64; i++) {
    // A prompt, then its reply: a new turn beside the one that was newest, then that turn alone.
    for (const line of plainTurns(i, 1, 45).trimEnd().split("\n")) {
      appendFileSync(file, `${line}\n`);
      const r = await ask({ op: "ledger", ...addr, limit: 5000 });
      const ref = ledgerBuild([refBuild(file)], { agent: "claude" });
      expect([i, r.ok.partial, r.ok.totals?.turns]).toEqual([i, false, i + 1]);
      expect(r.ok.rows).toEqual(ref.rows.map(plain));
      expect(r.ok.totals).toEqual(plainTotals(ref.totals));
    }
  }
}, 60000);

test("a build that takes many requests ends although the session changes between every two of them", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "busy.jsonl");
  writeFileSync(file, plainTurns(0, 60, 46));
  const addr = { file, harness: "claude" };
  const { ask } = server({ ledgerTurns: 10, ledgerSlice: 4 });
  let next = null;
  let r = null;
  let asked = 0;
  let turns = 60;
  do {
    r = await ask({ op: "ledger", ...addr, limit: 5000, next });
    expect(r.error).toBe(undefined);
    asked++;
    if (r.ok.partial) appendFileSync(file, plainTurns(turns++, 1, 46));
    // A request with a next does not read the file: open does, as the pane's own follow would.
    await ask({ op: "open", ...addr });
    next = r.ok.next;
  } while (r.ok.partial && asked < 40);
  expect(r.ok.partial).toBe(false);
  expect(asked).toBeLessThanOrEqual(9);
  expect(r.ok.rows).toEqual(ledgerBuild([refBuild(file)], { agent: "claude" }).rows.map(plain));
}, 60000);

test("a result and a subagent's end that come after later turns change the older turn's rows", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "late.jsonl");
  const id = "00000000-0000-4000-8000-000000000047";
  let n = 0;
  const line = (type, message, more = {}) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type, message, uuid: `00000000-0000-4000-9047-${String(++n).padStart(12, "0")}`, timestamp: new Date(Date.UTC(2026, 10, 1, 8, 0, n)).toISOString(), ...more });
  const says = (k, content, stop) => line("assistant", { id: `msg_a${k}`, model: "stub-1", role: "assistant", type: "message", content: [content], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } });
  writeFileSync(file, `${[
    line("user", { role: "user", content: "Look into it." }),
    says(1, { type: "tool_use", id: "toolu_000001_Agent", name: "Agent", input: { description: "Look", prompt: "Look" } }, "tool_use"),
    line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_000001_Agent", content: "started" }] }, { toolUseResult: { isAsync: true, status: "async_launched", agentId: "a0000000000000001" } }),
    says(2, { type: "tool_use", id: "toolu_000002_Bash", name: "Bash", input: { command: "bun test" } }, "tool_use"),
    says(3, { type: "text", text: "It is running." }, "end_turn"),
  ].join("\n")}\n${plainTurns(0, 3, 47)}`);
  const addr = { file, harness: "claude" };
  const { ask } = server();
  const sub = (rows) => rows.find((r) => r.sub);
  const before = await ask({ op: "ledger", ...addr });
  expect(sub(before.ok.rows)?.n).toBe(1);
  expect(sub(before.ok.rows).sub.state).toBe(null);
  const bash = (rows) => rows.find((r) => r.tool === "Bash");
  expect([bash(before.ok.rows).n, bash(before.ok.rows).lk]).toEqual([1, "noresult"]);
  // The call's own result, with three turns after it.
  appendFileSync(file, `${line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_000002_Bash", content: "ok" }] })}\n`);
  const result = await ask({ op: "ledger", ...addr });
  expect(bash(result.ok.rows).lk).toBe("tool");
  expect(result.ok.rows).toEqual(ledgerBuild([refBuild(file)], { agent: "claude" }).rows.map(plain));
  const note = "<task-notification>\n<task-id>a0000000000000001</task-id>\n<status>failed</status>\n<summary>Look failed</summary>\n</task-notification>";
  appendFileSync(file, `${line("user", { role: "user", content: note }, { origin: { kind: "task-notification" } })}\n`);
  const after = await ask({ op: "ledger", ...addr });
  const ref = ledgerBuild([refBuild(file)], { agent: "claude" });
  expect([sub(after.ok.rows).n, sub(after.ok.rows).lk]).toEqual([1, "failed"]);
  expect(after.ok.rows).toEqual(ref.rows.map(plain));
  expect(after.ok.totals).toEqual(plainTotals(ref.totals));
}, 60000);

test("a session with more messages than a reply holds keys for still pages: the totals' key lists go as null", async () => {
  // 6,000 turns of one prompt and one reply: the list of the user's row keys alone is over
  // the least max.
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "long.jsonl");
  writeFileSync(file, plainTurns(0, 6000, 42));
  const addr = { file, harness: "claude" };
  const ref = ledgerBuild([refBuild(file)], { agent: "claude" });
  expect(ref.totals.turns).toBe(6000);
  expect(Buffer.byteLength(JSON.stringify(ref.totals.users))).toBeGreaterThan(MAX_MIN);
  const { ask, lines } = server({ ledgerTurns: 100000 });
  const small = await ask({ op: "ledger", ...addr, max: MAX_MIN });
  expect(small.error).toBe(undefined);
  expect(Buffer.byteLength(lines.at(-1)) + 1).toBeLessThanOrEqual(MAX_MIN);
  // The numbers are whole, the lists are left out, and the page holds far more than a row.
  const { fails, users, partial, ...numbers } = plainTotals(ref.totals);
  expect(small.ok.totals).toEqual({ ...numbers, fails: null, users: null, partial: null });
  expect(small.ok.count).toBeGreaterThan(100);
  expect(small.ok.rows).toEqual(ref.rows.slice(-small.ok.count).map(plain));
  // The rows the lists name still come with the filter.
  const mine = await ask({ op: "ledger", ...addr, max: MAX_MIN, filter: { user: true }, limit: 4 });
  expect(mine.ok.rows.filter((r) => r.kind === "tr").map((r) => r.key)).toEqual(ref.totals.users.slice(-2));
  // A reply with room for them has the lists.
  const whole = await ask({ op: "ledger", ...addr, limit: 1 });
  expect(whole.ok.totals).toEqual(plainTotals(ref.totals));
}, 120000);

test("going says the newest turn is running, as the core's going does", async () => {
  const file = staged("--extra", "2", "--open");
  const addr = { file, harness: "claude" };
  const s = refBuild(file);
  const { ask } = server();
  for (const going of [false, true]) {
    const ref = ledgerBuild([s], { agent: "claude", going });
    const r = await ask({ op: "ledger", ...addr, going });
    expect([going, r.ok.rows]).toEqual([going, ref.rows.map(plain)]);
    expect([going, r.ok.totals]).toEqual([going, plainTotals(ref.totals)]);
    expect([going, r.ok.rows.findLast((x) => x.kind === "trh").going]).toEqual([going, going]);
  }
});

test("going is taken only for a newest turn that can be running: not one that ended, and not the last turn read of a session still being read", async () => {
  // The staged session's newest turn has its end: going changes nothing.
  const { ask } = server();
  const ended = await ask({ op: "ledger", ...ADDR, going: true });
  expect(ended.ok.rows).toEqual(REF.rows.map(plain));
  expect(ended.ok.rows.findLast((x) => x.kind === "trh").going).toBe(false);
  // A long session asked for with no wait: the reply comes while it is read, and the last turn
  // read so far is not the session's newest, so it is not the one that is running.
  const file = staged("--extra", "3000", "--open");
  const fresh = server({ ledgerTurns: 100000 });
  let part = null;
  for (let i = 0; i < 100000 && !part; i++) {
    const r = await fresh.ask({ op: "ledger", file, harness: "claude", going: true, wait_ms: 0, limit: 50 });
    expect(r.error).toBe(undefined);
    if (r.ok.loaded) break;
    if (r.ok.rows.some((x) => x.kind === "trh")) part = r.ok;
  }
  expect(part?.loaded).toBe(false);
  expect(part.rows.filter((x) => x.kind === "trh").map((x) => x.going)).not.toContain(true);
  expect(part.rows.filter((x) => x.lk === "running")).toEqual([]);
  // Read to its end, its newest turn is open and going is taken.
  // One request waits 20 s for the read at most, which a busy machine can pass, so ask again, as a
  // client does, until it is loaded.
  let whole = null;
  while (!whole?.ok.loaded) {
    whole = await fresh.ask({ op: "ledger", file, harness: "claude", going: true, limit: 50 });
    expect(whole.error).toBe(undefined);
  }
  expect([whole.ok.loaded, whole.ok.rows.findLast((x) => x.kind === "trh").going]).toEqual([true, true]);
}, 120000);

test("the session's agent decides a call with no result time: Claude Code's has no result", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "killed.jsonl");
  const id = "00000000-0000-4000-8000-000000000041";
  const line = (type, message, n) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type, message, uuid: `00000000-0000-4000-9000-00000000000${n}`, timestamp: `2026-11-01T09:10:0${n}.000Z` });
  writeFileSync(file, `${[
    line("user", { role: "user", content: "Run the tests." }, 1),
    line("assistant", { id: "msg_1", model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id: "toolu_000001_Bash", name: "Bash", input: { command: "bun test" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, 2),
  ].join("\n")}\n`);
  const s = refBuild(file);
  const ref = ledgerBuild([s], { agent: "claude" });
  // With no agent given the core reads it as an ordinary call, so the agent is what decides.
  expect(ref.rows.at(-1).lk).toBe("noresult");
  expect(ledgerBuild([s]).rows.at(-1).lk).toBe("tool");
  const { ask } = server();
  const r = await ask({ op: "ledger", file, harness: "claude" });
  expect(r.ok.rows).toEqual(ref.rows.map(plain));
  expect(r.ok.rows.at(-1).lk).toBe("noresult");
});

test("a request the op cannot take is refused by name", async () => {
  const { ask } = server();
  const code = async (fields) => { const r = await ask({ op: "ledger", ...ADDR, ...fields }); return r.error ? `${r.error.code}: ${r.error.message}` : "ok"; };
  expect(await code({ limit: 0 })).toBe(`bad_request: limit must be an integer 1..${P.LEDGER_PAGE_MAX}`);
  expect(await code({ limit: P.LEDGER_PAGE_MAX + 1 })).toStartWith("bad_request: limit");
  expect(await code({ max: 100 })).toStartWith("bad_request: max");
  expect(await code({ filter: "failed" })).toStartWith("bad_request: filter");
  expect(await code({ filter: { failed: 1 } })).toStartWith("bad_request: filter");
  expect(await code({ filter: { fail: true } })).toStartWith("bad_request: filter");
  expect(await code({ filter: { failed: true, user: true } })).toStartWith("bad_request: filter");
  expect(await code({ going: "yes" })).toStartWith("bad_request: going");
  expect(await code({ next: 3 })).toStartWith("bad_request: next");
  expect(await code({ lv: 2 })).toStartWith("bad_version");
  expect(await code({ next: "other.0.5" })).toStartWith("bad_cursor");
  expect(await code({ next: "ledger.0.x" })).toStartWith("bad_cursor");
  expect(await code({ lv: 1, filter: null, next: null, going: false })).toBe("ok");
  const none = await ask({ op: "ledger", file: join(dirname(FILE), "none.jsonl"), harness: "claude" });
  expect([none.ok.missing, none.ok.rows, none.ok.totals.turns, none.ok.next]).toEqual([true, [], 0, null]);
});

test("a next from before the session was read again from the top is refused", async () => {
  const { ask, srv } = server({ keepMs: 0, keepBytes: 0 });
  const first = await ask({ op: "ledger", ...ADDR, limit: 5 });
  expect(typeof first.ok.next).toBe("string");
  // Another session asked for lets go of this one (keepBytes 0); asked for again, it starts over.
  await ask({ op: "open", file: staged("--only", "1"), harness: "claude" });
  expect(srv.count()).toBe(1);
  const r = await ask({ op: "ledger", ...ADDR, limit: 5, next: first.ok.next });
  expect(r.error?.code).toBe("bad_cursor");
});

test("a next is refused when the session is read again from the top while that page's rows are made", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-ledger-")), "swap.jsonl");
  writeFileSync(file, plainTurns(0, 12000, 43));
  const addr = { file, harness: "claude" };
  // One turn a slice: the build lets the server's other work run after every turn.
  const { ask } = server({ ledgerTurns: 100000, ledgerSlice: 1 });
  const first = await ask({ op: "ledger", ...addr, limit: 5 });
  expect([first.ok.partial, first.ok.count, typeof first.ok.next]).toEqual([false, 5, "string"]);
  // The session grows, so its rows are to be made again, and the next still stands.
  appendFileSync(file, plainTurns(12000, 1, 43));
  const grown = await ask({ op: "open", ...addr });
  expect(grown.ok.count).toBe(12001);
  // Then another session takes the file's place. The page is asked for first, and the read
  // that finds the new file ends while the old one's 12,001 turns are being made into rows.
  writeFileSync(file, plainTurns(0, 3, 44));
  const [page, open] = await Promise.all([ask({ op: "ledger", ...addr, limit: 5, next: first.ok.next }), ask({ op: "open", ...addr })]);
  expect(open.ok.count).toBe(3);
  // Never the new session's rows cut at the old one's place. (Should the read end only after
  // the page, on a machine under load, the page is the old session's, whole.)
  expect(["bad_cursor", "rows of 12001 turns"]).toContain(page.error?.code ?? `rows of ${page.ok.totals.turns} turns`);
  // Started over, the new session's rows come.
  const over = await ask({ op: "ledger", ...addr });
  expect([over.ok.totals.turns, over.ok.next]).toEqual([3, null]);
}, 120000);

// Every file a module loads, itself included, by the import lines in its source.
function loaded(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm)) if (m[1].startsWith(".")) loaded(resolve(dirname(file), m[1]), seen);
  return seen;
}

test("every file the server loads is one the mod puts on another machine", () => {
  const server = readdirSync(join(modDir, "server")).filter((n) => n.endsWith(".js"));
  const files = new Set();
  for (const n of server) for (const f of loaded(join(modDir, "server", n))) files.add(relative(modDir, f));
  for (const f of ["core/ledger.js", "core/trajectory.js", "core/words.js", "core/ids.js", "core/turns.js"]) expect([...files]).toContain(f);
  expect([...files].filter((f) => !REMOTE_FILES.includes(f))).toEqual([]);
});
