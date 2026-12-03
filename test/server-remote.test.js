// bun test: sessions on another machine through the mod's session server (slice 2, phase 1).
// When m1 answers hello through core/rpc.sh, a pane reads a session there with turns (and turn
// for a turn too large for one reply) instead of extract.sh, opens a step group with calls, and
// shows the same turns as a pane reading the same transcript here. A machine whose server does
// not answer (no Node, another protocol version, a server lost mid-session) is read by slice 1's
// reader, with nothing new said. The server is test/server-fake.js (test/server-route.js) through rpcHook; the real one is in
// test/server-remote-real.test.js.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, fakeMachine, noNode, fixture, frame, makeCx, unsliced, pane, Threads, H, root } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { sessionDiff } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;

// The first difference between a pane's session read through the server and one read here,
// or null: the keys the client keeps for the server (whether it reads through it, its cursor
// and version base) are left out.
const CLIENT_KEYS = ["srv", "cursor", "vbase", "srvV"];
function differs(a, b) {
  const strip = (s) => (s ? Object.fromEntries(Object.entries(s).filter(([k]) => !CLIENT_KEYS.includes(k))) : s);
  return sessionDiff(strip(a), strip(b));
}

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
async function paneOn(address, prep) {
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
  prep?.(v);
  v.init(H.state.props, cx);
  await quiet(v);
  return { v, cx };
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
// The same session read here: a local pane on src, in a window of its own.
async function localOf(src) {
  const { v } = await pane(src);
  const s = v.current();
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  return s;
}
// The calls that ran on machine on: core/rpc.sh (with its request), and extract.sh.
const rpcs = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/rpc.sh")).map((e) => JSON.parse(e[4]));
const extracts = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/extract.sh"));
const rowKeys = (v) => v.rows().map((r) => r.key);
const words = (v, cx) => { v.debug = false; return frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
function big(mb, mode = "real") {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srvbig-")), "big.jsonl");
  execFileSync("bun", [join(root, "test/make-big.js"), file, String(mb), mode], { stdio: "ignore" });
  return file;
}

test("a 9 MiB session on m1 comes in more than one page of turns and gives the same session and rows as a pane here", async () => {
  const src = big(9, "dense");
  const here = await pane(src);
  const want = here.v.current();
  const rows = rowKeys(here.v);
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  const m = fakeMachine("m1");
  claudeOn(m, src);
  serve("m1", { max: 65536 });
  const { v } = await paneOn("m1/t4");
  const pages = rpcs().filter((r) => r.op === "turns");
  expect(pages.filter((r) => r.next).length).toBeGreaterThan(0);
  expect(differs(v.current(), want)).toBe(null);
  expect(rowKeys(v)).toEqual(rows);
  expect(extracts()).toEqual([]);
}, 90000);

// One prompt and one reply of 120,000 characters: a turn too large for a reply of 64 KiB.
function hugeReply() {
  const file = join(mkdtempSync(join(tmpdir(), "threads-huge-")), `${ID}.jsonl`);
  const line = (x) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: "2026-11-01T09:10:00.000Z", ...x });
  writeFileSync(file, `${[
    line({ type: "user", message: { role: "user", content: "Write it all out." }, uuid: "00000000-0000-4000-9000-000000000001" }),
    line({ type: "assistant", message: { id: "msg_1", model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: "lorem ipsum ".repeat(10000) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: "00000000-0000-4000-9000-000000000002" }),
  ].join("\n")}\n`);
  return file;
}

test("a turn too large for one reply comes as big and is fetched with turn, in pieces", async () => {
  const src = hugeReply();
  const want = await localOf(src);
  const m = fakeMachine("m1");
  claudeOn(m, src);
  serve("m1", { max: 65536 });
  const { v } = await paneOn("m1/t4");
  const pieces = rpcs().filter((r) => r.op === "turn");
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.some((r) => r.at > 0)).toBe(true);
  expect(differs(v.current(), want)).toBe(null);
}, 60000);

test("a machine without Node is read by slice 1's reader, with the same rows and nothing new said", async () => {
  const src = fixture("--agents");
  const plain = fakeMachine("m2");
  claudeOn(plain, src);
  const one = await paneOn("m2/t4");
  const rows = rowKeys(one.v);
  const said = words(one.v, one.cx);
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  const m = fakeMachine("m1", { path: noNode(), server: true });
  claudeOn(m, src);
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.loaded).toBe(true);
  expect(v.current()?.srv ?? false).toBe(false);
  expect(rpcs().map((r) => r.op)).toEqual(["hello"]);
  expect(extracts().length).toBeGreaterThan(0);
  expect(rowKeys(v)).toEqual(rows);
  expect(words(v, cx)).toEqual(said);
}, 60000);

test("a hello that answers another protocol version leaves the pane on slice 1's reader", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  const m = fakeMachine("m1");
  claudeOn(m, src);
  const fake = serve("m1");
  fake.helloV = 2;
  const { v } = await paneOn("m1/t4");
  expect(v.current()?.srv ?? false).toBe(false);
  expect(fake.reqs.map((r) => r.op)).toEqual(["hello"]);
  expect(extracts().length).toBeGreaterThan(0);
  expect(v.current()?.turns.length).toBe(want.turns.length);
}, 60000);

// A server that meets each call as a new one (another pid) holds no cursor from one call to the
// next. The probe asks twice and takes that server for none.
test("a server whose daemon does not outlive a call (a new pid at each hello) leaves the pane on slice 1's reader", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  const m = fakeMachine("m1");
  claudeOn(m, src);
  const fake = serve("m1");
  const inner = H.rpcHook;
  let n = 0;
  H.rpcHook = async (at, req) => {
    const r = await inner(at, req);
    if (at === "m1" && req?.op === "hello" && r?.ok) r.ok = { ...r.ok, pid: 5000 + ++n, gen: `fresh-${n}` };
    return r;
  };
  const { v } = await paneOn("m1/t4");
  expect(fake.reqs.filter((r) => r.op === "hello").length).toBe(2);
  expect(v.current()?.srv ?? false).toBe(false);
  expect(fake.reqs.filter((r) => r.op !== "hello")).toEqual([]);
  expect(extracts().length).toBeGreaterThan(0);
  expect(v.current()?.turns.length).toBe(want.turns.length);
}, 60000);

test("a step group on m1 opens through calls and fills the same input and output as slice 1's calls.sh there", async () => {
  const src = fixture();
  const run = async (name, server) => {
    delete globalThis.__agentThreadsWindow;
    H.log = [];
    const m = fakeMachine(name);
    const file = claudeOn(m, src);
    if (server) serve(name);
    else H.rpcHook = null;
    const { v, cx } = await paneOn(`${name}/t4`);
    const s = v.current();
    // The session's call ids (each step group's ids), then ids no call has, up to 25 in all.
    const real = s.turns.flatMap((t) => (t.steps ?? []).flatMap((x) => x.ids ?? []).filter(Boolean)).slice(0, 20);
    const ids = [...real, ...Array.from({ length: 25 - real.length }, (_, i) => `toolu_none_${i}`)];
    v.callDue = [];
    v.wantCalls(0, ids);
    while (v.callDue?.length) {
      const before = cx.pending.length;
      v.callBusy = false;
      v.flushCalls(cx);
      cx.flush(0);
      await Promise.all(cx.pending.slice(before));
    }
    const got = ids.map((id) => { const c = v.calls.get(`${name}:${file}#${id}`) ?? {}; return [id, c.st, c.input ?? null, c.out ?? null, c.err ?? null]; });
    return { got, ids, s };
  };
  const old = await run("m2", false);
  const now = await run("m1", true);
  expect(old.ids.filter((id) => !id.startsWith("toolu_none_")).length).toBeGreaterThan(0);
  expect(now.s.srv).toBe(true);
  expect(now.got).toEqual(old.got);
  expect(now.got.filter((c) => c[1] === "ok").length).toBeGreaterThan(0);
  const asked = rpcs("m1").filter((r) => r.op === "calls");
  expect(asked.length).toBeGreaterThan(1);
  for (const r of asked) expect(r.ids.length).toBeLessThanOrEqual(20);
  expect(H.log.filter((e) => e[0] === "exec-on" && e[1] === "m1" && String(e[3]).endsWith("/core/calls.sh"))).toEqual([]);
}, 60000);

test("the Trajectory detail of a call on m1 is read through detail", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture());
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  const w = v.detailWant({ call: "toolu_x", si: v.sessions.indexOf(s), tool: "Bash", lk: "done" });
  const before = cx.pending.length;
  v.detailRead(cx, w, s.version, false);
  await Promise.all(cx.pending.slice(before));
  expect(rpcs().filter((r) => r.op === "detail").map((r) => [r.file, r.harness, r.call, r.tail ?? false])).toEqual([[file, "claude", "toolu_x", false]]);
  expect(v.calls.get(`m1:${file}#toolu_x`)?.st).toBe("none");
}, 60000);

test("a server lost mid-session (exit 7) leaves the pane restarted on slice 1's reader, with the same turns", async () => {
  const src = fixture("--only", "2");
  const more = fixture("--only", "4");
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  const fake = serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  // The transcript grows to the longer one, and the server stops answering.
  appendFileSync(file, readFileSync(more, "utf8").slice(readFileSync(src, "utf8").length));
  fake.down = 7;
  H.log = [];
  v.read(cx);
  await waitFor(() => !v.reading && v.current()?.loaded && extracts().length > 0);
  const want = await (async () => { const w = await localOf(file); return w; })();
  const s = v.current();
  expect(s.srv ?? false).toBe(false);
  expect(s.error ?? null).toBe(null);
  expect(s.turns.length).toBe(want.turns.length);
  expect(s.turns.map((t) => t.prompt)).toEqual(want.turns.map((t) => t.prompt));
}, 60000);
