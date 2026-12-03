// bun test: a remote pane read through the session server, the answers to a second review. A
// next token the server refuses (its daemon was replaced between two pages) starts the round
// again from page 1, in the same read. A machine that answers between two lost calls and is gone
// after the second keeps the pane's turns, as when it is gone after the first. The session's
// version, which keys the pane's drawn rows, moves only once a page's turns are in, so a draw
// while a big turn's pieces are out does not keep the old turn under the new version. The server
// is test/server-fake.js.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, fakeMachine, fixture, makeCx, unsliced, Threads, H, root } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { check, failure } from "../mods/agent-threads/server/protocol.js";
import { droppedOf, measure, trim } from "../mods/agent-threads/budget.js";

setup();

const ID = "00000000-0000-4000-8000-000000000021";
const CWD = "/w/shop";
const PID = 99999994;

let fakes = [];
// Each pane a test made is closed before its fake servers: a live one would send its follow
// again, to the next test's fake.
let views = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
});
function serve(on, opts) {
  const fake = fakeServers(opts);
  fakes.push(fake);
  H.rpcHook = fake.hook(on);
  return fake;
}
function claudeOn(m, src, id = ID) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: id, cwd: CWD }));
  return file;
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
async function paneOn(address) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await quiet(v);
  return { v, cx };
}
const extracts = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/extract.sh"));
const line = (x) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: "2026-11-01T09:10:00.000Z", ...x });
const reply = (i, text) => line({ type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}` });

test("a next token the server refuses starts the round again from page 1, in the same read", async () => {
  const src = join(mkdtempSync(join(tmpdir(), "threads-srvbad-")), "big.jsonl");
  execFileSync("bun", [join(root, "test/make-big.js"), src, "3", "dense"], { stdio: "ignore" });
  const m = fakeMachine("m1");
  claudeOn(m, src);
  const fake = serve("m1", { max: 65536 });
  const inner = H.rpcHook;
  let refused = null;
  // Every turns request, the refused one included (the fake never sees that one).
  const asked = [];
  // The daemon was replaced after page 1: the new one refuses the old one's next token, once.
  H.rpcHook = async (at, req) => {
    if (at === "m1" && req?.op === "turns") asked.push(req);
    if (at === "m1" && req?.op === "turns" && req.next && !refused) { refused = req; return failure(req.id, "bad_cursor", "a next token from another server"); }
    return inner(at, req);
  };
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(refused).not.toBe(null);
  expect(s?.error ?? null).toBe(null);
  expect(s?.srv).toBe(true);
  expect(s?.loaded).toBe(true);
  expect(s?.cursor ?? null).not.toBe(null);
  // The request right after the refused one starts the round again from page 1.
  const at = asked.indexOf(refused);
  expect(at).toBeGreaterThan(0);
  const after = asked[at + 1];
  expect(after).toBeDefined();
  expect(after.next).toBe(null);
  expect(fake.reqs.includes(refused)).toBe(false);
  expect(extracts()).toEqual([]);
}, 90000);

test("a machine that answers between two lost calls and is gone after the second keeps the pane's turns", async () => {
  const src = fixture("--only", "3");
  const m = fakeMachine("m1");
  claudeOn(m, src);
  const fake = serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s?.srv).toBe(true);
  const n = s.turns.length;
  expect(n).toBeGreaterThan(0);
  // Each turns call now exits 7; hello still answers, until the machine is gone with the second.
  let lost = 0;
  H.rpcHook = async (at, req) => {
    if (at !== "m1") return null;
    if (req?.op === "turns") {
      if (++lost === 2) delete H.machines.m1;
      return { code: 7, stdout: "", stderr: "agent-threads: the session server went away\n" };
    }
    return fake.answer(req);
  };
  H.log = [];
  v.read(cx);
  await waitFor(() => lost >= 2 && !v.reading);
  expect(lost).toBe(2);
  expect(v.current()?.turns.length).toBe(n);
  expect(String(v.current()?.error ?? "")).toContain("can't be reached");
  H.machines.m1 = m;
}, 60000);

test("the session's version moves only once a page's turns are in, not while a big turn's pieces are out", async () => {
  // One reply of 120,000 characters: with max 65,536 it comes as big, in pieces of 16,384.
  const src = join(mkdtempSync(join(tmpdir(), "threads-srvver-")), `${ID}.jsonl`);
  writeFileSync(src, `${[line({ type: "user", message: { role: "user", content: "Write it all out." }, uuid: "00000000-0000-4000-9000-000000000001" }), reply(1, "lorem ipsum ".repeat(10000))].join("\n")}\n`);
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  serve("m1", { max: 65536 });
  const inner = H.rpcHook;
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s?.srv).toBe(true);
  expect(s?.turns.length).toBe(1);
  // The agent writes one more reply into the same turn; the pane reads it, and the turn is big.
  appendFileSync(file, `${reply(2, "and one more line.")}\n`);
  const before = s.version;
  const seen = [];
  H.rpcHook = async (at, req) => {
    if (at === "m1" && req?.op === "turn") seen.push(v.current()?.version);
    return inner(at, req);
  };
  v.read(cx);
  await waitFor(() => seen.length > 0 && !v.reading);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((x) => x === before)).toBe(true);
  expect(v.current()?.version).toBeGreaterThan(before);
  expect(JSON.stringify(v.current()?.turns[0] ?? null).includes("and one more line.")).toBe(true);
}, 60000);

test("a call's detail and its step group in an OpenCode session on m1 go to the server with the session's database and id", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "2"));
  const fake = serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  // An OpenCode session is "<database>#<session id>"; the server reads it by db and oid.
  const oc = "/w/oc/opencode.db#ses_000000000000000000000001";
  const asked = [];
  H.rpcHook = async (at, req) => {
    if (at === "m1" && (req?.op === "detail" || req?.op === "calls")) {
      asked.push(req);
      return check(req) ? failure(req.id, check(req).code, check(req).message) : failure(req.id, "read_failed", "no such session here");
    }
    return fake.answer(req);
  };
  let before = cx.pending.length;
  v.detailRead(cx, { key: `m1:${oc}#call_1`, file: oc, on: "m1", id: "call_1" }, 1, false);
  await Promise.all(cx.pending.slice(before));
  v.callDue = [{ file: oc, on: "m1", ver: 1, ids: ["call_2", "call_3"], tail: false, tok: 1 }];
  v.callBusy = false;
  before = cx.pending.length;
  v.flushCalls(cx);
  cx.flush(0);
  await Promise.all(cx.pending.slice(before));
  expect(asked.map((r) => [r.op, r.harness, r.db ?? null, r.oid ?? null])).toEqual([
    ["detail", "opencode", "/w/oc/opencode.db", "ses_000000000000000000000001"],
    ["calls", "opencode", "/w/oc/opencode.db", "ses_000000000000000000000001"],
  ]);
  expect(asked.map((r) => check(r))).toEqual([null, null]);
}, 60000);

test("a big turn whose pieces are out while the window trims the session lands under its number less the turns trimmed", async () => {
  // Turn 1 small, turn 2 one reply of 120,000 characters: with max 65,536 it comes as big.
  const src = join(mkdtempSync(join(tmpdir(), "threads-srvcut-")), `${ID}.jsonl`);
  const user = (i, text) => line({ type: "user", message: { role: "user", content: text }, uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` });
  writeFileSync(src, `${[user(1, "First, a short one."), reply(1, "Short."), user(2, "Write it all out."), reply(2, "lorem ipsum ".repeat(10000))].join("\n")}\n`);
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  serve("m1", { max: 65536 });
  const inner = H.rpcHook;
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s?.srv).toBe(true);
  expect(s?.turns.length).toBe(2);
  // The agent writes one more reply into turn 2; while its pieces are out, the window's budget
  // lets turn 1 go (another pane joined the session past the budget: budget.js trim).
  appendFileSync(file, `${reply(3, "and one more line.")}\n`);
  let trimmed = 0;
  H.rpcHook = async (at, req) => {
    if (at === "m1" && req?.op === "turn" && !trimmed) { measure(v.current()); trimmed = trim(v.current(), 0, 1); }
    return inner(at, req);
  };
  v.read(cx);
  await waitFor(() => trimmed > 0 && !v.reading);
  expect(trimmed).toBe(1);
  expect(droppedOf(v.current())).toBe(1);
  expect(v.current()?.turns.length).toBe(1);
  expect(v.current()?.turns[0]?.n).toBe(1);
  expect(JSON.stringify(v.current()?.turns[0] ?? null).includes("and one more line.")).toBe(true);
}, 60000);
