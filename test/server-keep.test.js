// bun test: a pane on another machine over a link that drops a call now and then. One failed
// hello or request does not take the pane off that machine's session server, a server slow to
// start is waited for, and a machine read by slice 1's reader has its server asked again within
// seconds, the pane keeping its turns while it changes from one to the other. Slice 1's reader
// shows the end of the file first. The server is test/server-fake.js through rpcHook.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, fakeMachine, noNode, fixture, frame, makeCx, unsliced, pane, Threads, H, root, modDir } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { cleanup, endServer } from "./endwin-harness.js";
import { sessionDiff } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { BUDGET, droppedOf, windowState } from "../mods/agent-threads/budget.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const CHUNK = 2 * 1024 * 1024;
const CLIENT_KEYS = ["srv", "cursor", "vbase", "srvV"];
// The first difference between two reads of one transcript, or null. The version counters are
// left out (both sessions' are set to 0): they count what a pane showed, and one that showed the
// end of the file first, or changed reader, counted more. An empty key is as good as none.
function differs(a, b) {
  for (const s of [a, b]) { if (!s) continue; s.version = 0; for (const t of s.turns) t.v = 0; }
  const strip = (s) => (s ? Object.fromEntries(Object.entries(s).filter(([k, x]) => x != null && !CLIENT_KEYS.includes(k))) : s);
  return sessionDiff(strip(a), strip(b));
}

let fakes = [];
let views = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
  cleanup();
});
// m1's server. fail(req, n), when set, is asked first with each request and how many of its op
// came before it: true throws, as a call Herdr could not run does; a number is an exit code.
function serve(fail = null) {
  const fake = fakeServers();
  fakes.push(fake);
  const hook = fake.hook("m1");
  const seen = {};
  fake.fail = fail;
  H.rpcHook = async (on, req) => {
    const n = (seen[req?.op] = (seen[req?.op] ?? 0) + 1) - 1;
    const f = fake.fail?.(req, n);
    if (f === true) throw new Error("hc exec: m1 did not answer");
    if (typeof f === "number") return { code: f, stdout: "", stderr: "" };
    return hook(on, req);
  };
  return fake;
}
function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}
// A pane on m1/t4. seen: what it held at each draw it asked for, as [turns, whether it is the
// end of the file only, the newest prompt].
async function paneOn(wait = true) {
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 300;
  const cx = makeCx();
  const seen = [];
  cx.notifyHook = () => { const s = v.current(); if (s) seen.push([s.turns.length, Boolean(s.endTail), s.turns.at(-1)?.prompt ?? null, s.loaded]); };
  v.init(H.state.props, cx);
  if (wait) await quiet(v);
  return { v, cx, seen };
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
async function localOf(src) {
  const { v } = await pane(src);
  const s = v.current();
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  return s;
}
const onM1 = (name) => H.log.filter((e) => e[0] === "exec-on" && e[1] === "m1" && String(e[3]).endsWith(name));
const rpcs = (op) => onM1("/core/rpc.sh").map((e) => JSON.parse(e[4])).filter((r) => !op || r.op === op);
// The extractor's calls on m1, as the offset each asked for.
const extracts = () => onM1("/core/extract.sh").map((e) => Number(e[5]));
const tick = (cx) => cx.everies.find((t) => t.ms === 5000).fn(cx);
const offs = () => globalThis.__agentThreadsWindow?.serverOffs?.get("m1") ?? null;
const due = () => { const o = offs(); if (o) o.at = 0; };
const words = (v, cx) => { v.debug = false; return frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
function big(mb, mode = "real") {
  const file = join(mkdtempSync(join(tmpdir(), "threads-keep-")), "big.jsonl");
  execFileSync("bun", [join(root, "test/make-big.js"), file, String(mb), mode], { stdio: "ignore" });
  return file;
}

for (const [what, how] of [["cannot run", true], ["ends with exit 1", 1]]) {
  test(`one hello that ${what} leaves the pane on m1's session server`, async () => {
    const src = fixture("--only", "3");
    const want = await localOf(src);
    claudeOn(fakeMachine("m1"), src);
    serve((r, n) => (r.op === "hello" && n === 0 ? how : null));
    const { v } = await paneOn();
    expect(v.current()?.srv).toBe(true);
    expect(extracts()).toEqual([]);
    expect(differs(v.current(), want)).toBe(null);
  }, 60000);

  test(`one request that ${what} leaves the pane on m1's session server`, async () => {
    const src = fixture("--only", "3");
    const want = await localOf(src);
    claudeOn(fakeMachine("m1"), src);
    serve((r, n) => (r.op === "turns" && n === 0 ? how : null));
    const { v } = await paneOn();
    expect(v.current()?.srv).toBe(true);
    expect(v.current()?.error ?? null).toBe(null);
    expect(extracts()).toEqual([]);
    expect(rpcs("hello").length).toBe(2);
    expect(differs(v.current(), want)).toBe(null);
  }, 60000);
}

test("a link that loses the read twice over, each time with the machine back at once, is read through the server still", async () => {
  claudeOn(fakeMachine("m1"), fixture("--only", "3"));
  serve((r, n) => (r.op === "turns" && n < 4 ? true : null));
  const { v } = await paneOn();
  expect(v.current()?.srv).toBe(true);
  expect(v.current()?.turns.length).toBeGreaterThan(0);
  expect(extracts()).toEqual([]);
}, 60000);

test("a server that says hello and answers no read is given up for slice 1's reader, and the read ends", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  claudeOn(fakeMachine("m1"), src);
  serve((r) => (r.op === "hello" ? null : true));
  const { v } = await paneOn();
  expect(v.reading).toBe(false);
  expect(v.current()?.srv ?? false).toBe(false);
  expect(v.current()?.turns.length).toBe(want.turns.length);
  expect(offs()?.n).toBeGreaterThan(0);
}, 60000);

test("a server on m1 that takes 5 s to start is waited for, and the pane reads through it", async () => {
  claudeOn(fakeMachine("m1"), fixture("--only", "3"));
  let at = 0;
  H.hcRunHook = (on) => { at = Date.now(); return { code: 0, stdout: `${JSON.stringify({ address: `${on}/s1`, state: "live" })}\n`, stderr: "" }; };
  serve(() => (!at || Date.now() - at < 5000 ? 7 : null));
  const { v } = await paneOn();
  expect(at).toBeGreaterThan(0);
  expect(v.current()?.srv).toBe(true);
  expect(extracts()).toEqual([]);
}, 60000);

test("a link that drops while m1's server is starting is not asked hundreds of times, and the pane reads through the server once it is back", async () => {
  claudeOn(fakeMachine("m1"), fixture("--only", "3"));
  let at = 0;
  H.hcRunHook = (on) => { at = Date.now(); return { code: 0, stdout: `${JSON.stringify({ address: `${on}/s1`, state: "live" })}\n`, stderr: "" }; };
  let down = 0;
  serve(() => { if (!at) return 7; if (Date.now() - at < 4000) { down++; return true; } return null; });
  const { v } = await paneOn();
  expect(v.current()?.srv).toBe(true);
  expect(down).toBeGreaterThan(0);
  expect(down).toBeLessThan(40);
}, 60000);

test("a pane on slice 1's reader asks m1's server again after 5 s, later each time, and goes over to it with its turns on screen", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  claudeOn(fakeMachine("m1"), src);
  const fake = serve(() => 1);
  const { v, cx, seen } = await paneOn();
  expect(v.current()?.srv ?? false).toBe(false);
  const n = v.current().turns.length;
  expect(n).toBe(want.turns.length);
  // Not yet: nothing is asked.
  expect(offs()?.n).toBe(1);
  expect(offs().at - Date.now()).toBeLessThanOrEqual(5000);
  const hellos = rpcs("hello").length;
  tick(cx);
  await new Promise((r) => setTimeout(r, 100));
  expect(rpcs("hello").length).toBe(hellos);
  // Due, and it still does not answer: the next ask is later.
  due();
  tick(cx);
  expect(await waitFor(() => offs()?.n === 2)).toBe(true);
  expect(offs().at - Date.now()).toBeGreaterThan(5000);
  expect(v.current()?.srv ?? false).toBe(false);
  // It answers: the pane reads through it, and no draw had fewer turns.
  fake.fail = null;
  seen.length = 0;
  due();
  tick(cx);
  expect(await waitFor(() => v.current()?.srv && v.current()?.cursor && !v.reading)).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
  expect(Math.min(...seen.map((x) => x[0]))).toBe(n);
  expect(seen.every((x) => x[3])).toBe(true);
  expect(differs(v.current(), want)).toBe(null);
  expect(offs()).toBe(null);
}, 60000);

test("a machine with no Node is not asked for its server again", async () => {
  const m = fakeMachine("m1", { path: noNode(), server: true });
  claudeOn(m, fixture("--only", "3"));
  const { v, cx } = await paneOn();
  expect(v.current()?.srv ?? false).toBe(false);
  due();
  const n = rpcs("hello").length;
  tick(cx);
  await new Promise((r) => setTimeout(r, 200));
  expect(rpcs("hello").length).toBe(n);
}, 60000);

test("a server lost with turns on screen: they stay while slice 1's reader reads the file, what was added shows, and the pane goes back to the server", async () => {
  const src = fixture("--only", "2");
  const more = readFileSync(fixture("--only", "4"), "utf8").slice(readFileSync(src, "utf8").length);
  const file = claudeOn(fakeMachine("m1"), src);
  const fake = serve();
  const { v, cx, seen } = await paneOn();
  expect(v.current()?.srv).toBe(true);
  const n = v.current().turns.length;
  appendFileSync(file, more);
  fake.fail = () => 1;
  seen.length = 0;
  v.read(cx);
  expect(await waitFor(() => !v.reading && v.current()?.srv === false && v.current().turns.length > n)).toBe(true);
  expect(extracts().length).toBeGreaterThan(0);
  expect(Math.min(...seen.map((x) => x[0]))).toBeGreaterThanOrEqual(n);
  expect(seen.every((x) => x[3])).toBe(true);
  fake.fail = null;
  due();
  tick(cx);
  expect(await waitFor(() => v.current()?.srv && v.current()?.cursor && !v.reading)).toBe(true);
  const got = v.current();
  expect(differs(got, await localOf(file))).toBe(null);
}, 60000);

test("with no server, a large session on m1 shows the end of its file first, then every turn", async () => {
  const src = big(9);
  const want = await localOf(src);
  expect(want.turns.length).toBeGreaterThan(10);
  claudeOn(fakeMachine("m1", { path: noNode(), server: true }), src);
  const { v, cx, seen } = await paneOn(false);
  // The first turns it shows are the newest, said to be so.
  expect(await waitFor(() => v.current()?.endTail && v.current().loaded, 1200)).toBe(true);
  const s = v.current();
  expect(extracts()[0]).toBe(-CHUNK);
  const k = s.turns.length;
  expect(k).toBeGreaterThan(0);
  expect(k).toBeLessThan(want.turns.length);
  expect(s.turns.map((t) => t.prompt)).toEqual(want.turns.slice(-k).map((t) => t.prompt));
  expect(s.turns.map((t) => t.n)).toEqual(s.turns.map((_, i) => i + 1));
  expect(words(v, cx).join(" ")).toMatch(/Showing the newest \d+ turns while the rest of this session is read \(\d+%\)/);
  await quiet(v);
  expect(v.current().endTail ?? null).toBe(null);
  expect(differs(v.current(), want)).toBe(null);
  expect(extracts()[1]).toBe(0);
  // Nothing older was ever shown alone, and the newest prompt was there from the first turn on.
  const last = want.turns.at(-1).prompt;
  expect(seen.filter((x) => x[0]).every((x) => x[2] === last)).toBe(true);
  expect(words(v, cx).join(" ")).not.toMatch(/while the rest of this session is read/);
}, 90000);

test("a reader who picked a turn at the end of the file keeps it when the whole session comes", async () => {
  const src = big(9);
  const want = await localOf(src);
  claudeOn(fakeMachine("m1", { path: noNode(), server: true }), src);
  const { v } = await paneOn(false);
  expect(await waitFor(() => v.current()?.endTail && v.current().loaded, 1200)).toBe(true);
  const s = v.current();
  const k = s.turns.length;
  const n = Math.max(1, k - 1);
  v.follow = false;
  v.sel = `0:${n}`;
  await quiet(v);
  expect(v.sel).toBe(`0:${want.turns.length - k + n}`);
}, 90000);

test("a turn too large for the end of the file keeps its place when another turn comes while the rest is read", async () => {
  const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString();
  let k = 0;
  const line = (x) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(k), uuid: `00000000-0000-4000-9000-${String(++k).padStart(12, "0")}`, ...x });
  const ask = (text) => line({ type: "user", message: { role: "user", content: text } });
  const say = (text) => line({ type: "assistant", message: { id: `msg_${k}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } });
  const src = join(mkdtempSync(join(tmpdir(), "threads-keep-")), "one.jsonl");
  writeFileSync(src, `${[ask("first"), say("one"), ask("the long one"), ...Array.from({ length: 45 }, (_, i) => say(`part ${i} `.padEnd(64000, "lorem ipsum ")))].join("\n")}\n`);
  const file = claudeOn(fakeMachine("m1", { path: noNode(), server: true }), src);
  const { v, cx } = await paneOn(false);
  // Once the end of the file is shown: its one turn is chosen, and a new one is written.
  let partial = null;
  const seen = cx.notifyHook;
  cx.notifyHook = () => {
    seen();
    if (partial != null || !v.current()?.endTail) return;
    partial = v.current().endTail.partial;
    v.follow = false;
    v.sel = "0:1";
    appendFileSync(file, `${ask("a new one")}\n${say("two")}\n`);
  };
  expect(await waitFor(() => partial != null && v.current()?.turns.length === 3 && !v.reading, 1200)).toBe(true);
  expect(partial).toBe(true);
  expect(v.current().turns.map((t) => t.prompt)).toEqual(["first", "the long one", "a new one"]);
  expect(v.sel).toBe("0:2");
}, 60000);

test("a file replaced by another while the end of the old one is shown leaves no turn of the new one chosen", async () => {
  const file = claudeOn(fakeMachine("m1", { path: noNode(), server: true }), big(9));
  // The other file has more turns than the end of the old one, none of them the same.
  const line = (k, x) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: new Date(Date.UTC(2026, 10, 9, 9, 0, k)).toISOString(), uuid: `00000000-0000-4000-9001-${String(k).padStart(12, "0")}`, ...x });
  const other = `${Array.from({ length: 2000 }, (_, k) => line(k, { type: "user", message: { role: "user", content: `other ${k}` } })).join("\n")}\n`;
  const { v, cx } = await paneOn(false);
  let done = false;
  let k = 0;
  cx.notifyHook = () => {
    if (done || !v.current()?.endTail) return;
    done = true;
    k = v.current().turns.length;
    v.follow = false;
    v.sel = "0:2";
    writeFileSync(file, other);
  };
  expect(await waitFor(() => done && !v.current()?.endTail && v.current()?.loaded && !v.reading, 1200)).toBe(true);
  expect(v.current().head).toContain("4000-9001-");
  expect(v.current().turns.length).toBeGreaterThan(k);
  expect(v.sel ?? null).toBe(null);
}, 60000);

test("with no room in the window for it the end of the file is not shown first, and the session is read within the budget", async () => {
  const src = big(9);
  const want = await localOf(src);
  claudeOn(fakeMachine("m1", { path: noNode(), server: true }), src);
  // Another pane holds all but a little of what the window may.
  windowState().panes.add({ gen: null, ref: null, kind: "chat", bytes: BUDGET - 50 * 1024, pane: null, beat: Date.now() });
  const { v, seen } = await paneOn();
  expect(extracts()[0]).toBe(-CHUNK);
  expect(extracts()).toContain(0);
  expect(seen.some((x) => x[1])).toBe(false);
  expect(v.reading).toBe(false);
  expect(v.current()?.turns.length ?? 0).toBeLessThan(want.turns.length);
}, 60000);

test("a session that fits one chunk is read by one call, whole", async () => {
  const src = fixture("--only", "3");
  const want = await localOf(src);
  claudeOn(fakeMachine("m1", { path: noNode(), server: true }), src);
  const { v, seen } = await paneOn();
  // Any call after it only looks for more at the file's end.
  expect(extracts()[0]).toBe(-CHUNK);
  expect(extracts().slice(1).every((x) => x === readFileSync(src).length)).toBe(true);
  expect(seen.some((x) => x[1])).toBe(false);
  expect(differs(v.current(), want)).toBe(null);
}, 60000);

test("a server that answers while slice 1's reader reads a large file takes over there, the newest turns staying on screen", async () => {
  const src = big(9);
  const want = await localOf(src);
  claudeOn(fakeMachine("m1"), src);
  // The server's own code (test/endwin-harness.js), which says it gives a session by its end.
  endServer("m1", {});
  const hook = H.rpcHook;
  let down = true;
  H.rpcHook = (on, req) => (down ? { code: 1, stdout: "", stderr: "" } : hook(on, req));
  const { v, cx, seen } = await paneOn(false);
  expect(await waitFor(() => v.current()?.endTail && v.current().loaded, 1200)).toBe(true);
  down = false;
  due();
  tick(cx);
  expect(await waitFor(() => v.current()?.srv && v.current()?.cursor && !v.reading, 1200)).toBe(true);
  const s = v.current();
  expect(s.endTail ?? null).toBe(null);
  expect(droppedOf(s) + s.turns.length).toBe(want.turns.length);
  expect(s.turns.map((t) => t.prompt)).toEqual(want.turns.slice(-s.turns.length).map((t) => t.prompt));
  const from = seen.findIndex((x) => x[1]);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(seen.slice(from).filter((x) => !x[0] || !x[3])).toEqual([]);
}, 90000);

test("extract.sh from an offset before the end starts there, says where, and gives the lines whole from there", () => {
  const src = fixture("--only", "3");
  const size = readFileSync(src).length;
  const run = (off) => execFileSync("sh", [join(modDir, "core/extract.sh"), src, String(off), "1000000", "claude"], { encoding: "utf8" }).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const top = run(0);
  const part = run(-Math.floor(size / 2));
  expect(top[1].at).toBe(undefined);
  expect(part[1]).toEqual({ ...part[1], used: Math.floor(size / 2), at: size - Math.floor(size / 2) });
  expect(part.length).toBeGreaterThan(3);
  expect(top.slice(-(part.length - 2))).toEqual(part.slice(2));
  const whole = run(-size * 3);
  expect(whole[1].at).toBe(0);
  expect(whole.slice(2)).toEqual(top.slice(2));
}, 30000);
