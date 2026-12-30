// bun test: a remote session read through the session server when something goes wrong in the
// middle. A big turn that changes between two of its pieces is fetched again from the start, so
// the pane never joins two versions of it. The window's memory guard runs after each page of
// turns, as it does after each chunk of slice 1's reader. A call that cannot run (the machine
// went away) keeps the turns the pane has, says the machine can't be reached and goes on from the
// pane's cursor once it answers; a server that is back at once (a new daemon) is read again
// through it, with no read by slice 1's reader. The server is test/server-fake.js.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, fakeMachine, fixture, makeCx, unsliced, pane, Threads, H, root } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const ID = "00000000-0000-4000-8000-000000000019";
const CWD = "/w/shop";
const PID = 99999996;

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
async function localOf(src) {
  const { v } = await pane(src);
  const s = v.current();
  delete globalThis.__agentThreadsWindow;
  H.log = [];
  return s;
}
const rpcs = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/rpc.sh")).map((e) => JSON.parse(e[4]));
const extracts = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on && String(e[3]).endsWith("/core/extract.sh"));
const line = (x) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: "2026-11-01T09:10:00.000Z", ...x });
const reply = (i, text) => line({ type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}` });

test("a big turn that changes between two pieces is fetched again from the start, and the pane has the new one", async () => {
  // One reply of 120,000 characters: with max 65,536 it comes as big, in pieces of 16,384.
  const src = join(mkdtempSync(join(tmpdir(), "threads-moving-")), `${ID}.jsonl`);
  writeFileSync(src, `${[line({ type: "user", message: { role: "user", content: "Write it all out." }, uuid: "00000000-0000-4000-9000-000000000001" }), reply(1, "lorem ipsum ".repeat(10000))].join("\n")}\n`);
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  const fake = serve("m1", { max: 65536 });
  const inner = H.rpcHook;
  let pieces = 0;
  // The agent writes 100 more replies into the turn as the pane asks for its second piece: its
  // version (v, at the start of its JSON) goes from one digit to three, so every later char moves.
  const more = Array.from({ length: 100 }, (_, i) => reply(i + 2, `and one more line ${i}.`));
  H.rpcHook = async (at, req) => {
    if (at === "m1" && req?.op === "turn" && ++pieces === 2) appendFileSync(file, `${more.join("\n")}\n`);
    return inner(at, req);
  };
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(s?.error ?? null).toBe(null);
  expect(s?.srv).toBe(true);
  expect(s?.turns.length).toBe(1);
  expect(JSON.stringify(s?.turns[0] ?? null).includes("and one more line 99.")).toBe(true);
  // Fetched again from char 0 right after the piece that showed the turn moved on, in the same
  // read: one turns request from no cursor, not a second read after a failed one.
  const asked = fake.reqs.filter((r) => r.op === "turn" || r.op === "turns");
  const second = asked.filter((r) => r.op === "turn")[1];
  const after = asked[asked.indexOf(second) + 1];
  expect(second?.at).toBeGreaterThan(0);
  expect(after?.op).toBe("turn");
  expect(after?.at).toBe(0);
  expect(asked.filter((r) => r.op === "turns" && !r.since).length).toBe(1);
}, 60000);

test("the window's guard runs after each page of turns, not only after the last", async () => {
  const src = join(mkdtempSync(join(tmpdir(), "threads-srvbig-")), "big.jsonl");
  execFileSync("bun", [join(root, "test/make-big.js"), src, "3", "dense"], { stdio: "ignore" });
  const m = fakeMachine("m1");
  claudeOn(m, src);
  serve("m1", { max: 65536 });
  const inner = H.rpcHook;
  const seq = [];
  H.rpcHook = async (at, req) => {
    if (at === "m1" && req?.op === "turns") seq.push("turns");
    return inner(at, req);
  };
  const real = Threads.prototype.guard;
  Threads.prototype.guard = function (s) { seq.push("guard"); return real.call(this, s); };
  try { await paneOn("m1/t4"); } finally { Threads.prototype.guard = real; }
  const first = seq.indexOf("turns");
  const second = seq.indexOf("turns", first + 1);
  expect(first).toBeGreaterThan(-1);
  expect(second).toBeGreaterThan(first);
  const guard = seq.indexOf("guard", first);
  expect(guard).toBeGreaterThan(first);
  expect(guard).toBeLessThan(second);
}, 90000);

test("a machine that goes away mid-session keeps the pane's turns, and once back the pane goes on from its cursor", async () => {
  const src = fixture("--only", "3");
  const m = fakeMachine("m1");
  claudeOn(m, src);
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(s?.srv).toBe(true);
  const n = s.turns.length;
  expect(n).toBeGreaterThan(0);
  // Every call there now fails to run.
  delete H.machines.m1;
  H.log = [];
  v.read(cx);
  await waitFor(() => !v.reading);
  expect(v.current()?.turns.length).toBe(n);
  expect(String(v.current()?.error ?? "")).toContain("can't be reached");
  // Back: the next read goes through the server from the pane's cursor, with no slice 1 read.
  H.machines.m1 = m;
  H.log = [];
  v.read(cx);
  await waitFor(() => !v.reading && !v.current()?.error);
  expect(v.current()?.error ?? null).toBe(null);
  expect(v.current()?.srv).toBe(true);
  expect(v.current()?.turns.length).toBe(n);
  expect(extracts()).toEqual([]);
  expect(rpcs().filter((r) => r.op === "turns").every((r) => r.since)).toBe(true);
}, 60000);

test("a server that fails one call and is back at once (a new daemon) is read again through it, with no slice 1 read", async () => {
  const src = fixture("--only", "2");
  const more = fixture("--only", "4");
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  appendFileSync(file, readFileSync(more, "utf8").slice(readFileSync(src, "utf8").length));
  // The next turns call exits 7 (the daemon was ended); every call after it meets a new one.
  const fresh = fakeServers({ gen: "fake-0002", pid: 4343 });
  fakes.push(fresh);
  let failed = false;
  H.rpcHook = async (at, req) => {
    if (at !== "m1") return null;
    if (!failed && req?.op === "turns") { failed = true; return { code: 7, stdout: "", stderr: "agent-threads: the session server went away\n" }; }
    return fresh.answer(req);
  };
  H.log = [];
  v.read(cx);
  await waitFor(() => failed && !v.reading && v.current()?.loaded);
  await quiet(v);
  const ran = extracts();
  const want = await localOf(file);
  const s = v.current();
  expect(s.error ?? null).toBe(null);
  expect(s.srv).toBe(true);
  expect(ran).toEqual([]);
  expect(s.turns.length).toBe(want.turns.length);
  expect(s.turns.map((t) => t.prompt)).toEqual(want.turns.map((t) => t.prompt));
}, 60000);

// ---- one message, and more than one ask ----
// Seen in a window: a pane with its turns on screen showed a red "Could not read the transcript"
// banner and, under it, the "can't be reached" card, each with a Retry, while the machine was up.
// The read and the lookup had each asked the machine once and each said so in its own way.
const texts = (v, cx) => { H.rec = []; v.render(cx); const c = H.rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };

test("a machine that gives no answer to a pane with turns on screen: the turns stay under one banner with the reason, and no card", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const n = v.current().turns.length;
  delete H.machines.m1;
  v.read(cx);
  v.resolve(cx);
  await waitFor(() => !v.reading && !v.resolving && v.lost);
  // The lookup did not take the session away, and both said the same thing once.
  expect(v.res?.kind).toBe("found");
  expect(v.current()?.turns.length).toBe(n);
  expect(v.current()?.lost).toMatchObject({ on: "m1", why: "hc exec: machine m1 is not connected", tries: 3 });
  expect(v.lost).toMatchObject({ on: "m1", why: "hc exec: machine m1 is not connected", tries: 3 });
  expect(v.bannerTitles()).toEqual(["m1 can't be reached"]);
  const shown = texts(v, cx);
  expect(shown.filter((x) => x === "m1 can't be reached").length).toBe(1);
  expect(shown).toContain("Machine m1 is not connected. Tried 3 times. The turns read so far stay here, and Threads keeps looking again by itself.");
  expect(shown.filter((x) => x.includes("Could not read the transcript") || x.includes("Check that it is connected"))).toEqual([]);
  // The Inspector says the same, once.
  H.rec = [];
  v.readFault(new Proxy({}, { get: () => "#101010" }));
  const said = H.rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  H.rec = null;
  expect(said.filter((x) => x === "m1 can't be reached").length).toBe(1);
  expect(said.filter((x) => x.includes("Could not read the transcript"))).toEqual([]);
  // Five seconds on, the pane's own timer looks and reads again; the machine answers, and the
  // banner goes with no press.
  H.machines.m1 = m;
  v.lostAt = Date.now() - 5000;
  v.current().lost.at = Date.now() - 5000;
  cx.everies.find((t) => t.ms === 5000).fn(cx);
  await waitFor(() => !v.reading && !v.resolving && !v.lost && !v.current()?.error);
  expect([v.lost ?? null, v.current()?.lost ?? null, v.current()?.error ?? null]).toEqual([null, null, null]);
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current()?.turns.length).toBe(n);
}, 60000);

test("a read that finds the machine silent once asks it again after half a second and goes on, with no banner", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  delete H.machines.m1;
  const waits = [];
  cx.sleepHook = (ms) => { waits.push(ms); H.machines.m1 = m; return new Promise((r) => setTimeout(r, 0)); };
  v.read(cx);
  await waitFor(() => !v.reading);
  expect(waits).toContain(500);
  expect(v.current()?.error ?? null).toBe(null);
  expect(v.current()?.lost ?? null).toBe(null);
  expect(v.bannerTitles()).toEqual([]);
}, 60000);

test("the follow asks Herdr for 30 s more than its wait, not Herdr's own 30, a hello for 15, and the lookup for 8", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v } = await paneOn("m1/t4");
  const timed = () => H.log.filter((e) => e[0] === "exec-time" && e[1] === "m1" && e[3] === "rpc.sh").map((e) => [e[2], e[3], JSON.parse(e[4]).op]);
  const of = (op) => timed().filter((e) => e[2] === op);
  await waitFor(() => of("follow").length > 0);
  expect(of("follow").length).toBeGreaterThan(0);
  expect(of("follow").every((e) => e[0] === (v.waitMs ?? 25000) + 30000 && e[1] === "rpc.sh")).toBe(true);
  expect(of("hello")).toEqual([[15000, "rpc.sh", "hello"], [15000, "rpc.sh", "hello"]]);
  expect(of("locate").length).toBeGreaterThan(0);
  expect(of("locate").every((e) => e[0] === 8000)).toBe(true);
  expect(timed().length).toBe(of("follow").length + of("hello").length + of("locate").length);
}, 60000);

test("Retry on that banner asks the machine again and reads on from the pane's cursor, keeping its turns", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const n = v.current().turns.length;
  delete H.machines.m1;
  v.read(cx);
  v.resolve(cx);
  await waitFor(() => !v.reading && !v.resolving && v.lost);
  H.machines.m1 = m;
  H.rec = [];
  v.render(cx);
  const rec = H.rec;
  H.rec = null;
  const ids = rec.map((c, i) => (c[0] === "id" && c[1] === "th-retry" ? i : -1)).filter((i) => i >= 0);
  expect(ids.length).toBe(1);
  let click = null;
  for (let j = ids[0] + 1; j < rec.length && rec[j][0] !== "id"; j++) if (rec[j][0] === "on_click") { click = rec[j].at(-1); break; }
  expect(typeof click).toBe("function");
  const seen = [];
  const real = Threads.prototype.restart;
  Threads.prototype.restart = function (...a) { seen.push("restart"); return real.apply(this, a); };
  try {
    click({}, cx);
    await waitFor(() => !v.reading && !v.resolving && !v.lost && !v.current()?.error);
  } finally { Threads.prototype.restart = real; }
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current()?.turns.length).toBe(n);
  expect(seen).toEqual([]);
}, 60000);

test("a lookup that finds the machine answering again starts the read that had failed, with no wait for the timer", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  const n = v.current().turns.length;
  delete H.machines.m1;
  v.read(cx);
  await waitFor(() => !v.reading && v.current()?.lost);
  expect(v.bannerTitles()).toEqual(["m1 can't be reached"]);
  H.machines.m1 = m;
  v.resolve(cx);
  await waitFor(() => !v.resolving && !v.reading && !v.current()?.lost);
  expect([v.current()?.lost ?? null, v.current()?.error ?? null]).toEqual([null, null]);
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current()?.turns.length).toBe(n);
}, 60000);

test("a read that gets no answer is made again within seconds for two minutes, then every half minute, and Retry starts that over", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "3"));
  serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  delete H.machines.m1;
  v.read(cx);
  await waitFor(() => !v.reading && v.current()?.lost);
  // Only the read is lost: what the timer does next is the read's own.
  expect(v.lost ?? null).toBe(null);
  const every = cx.everies.find((t) => t.ms === 5000).fn;
  const since = v.current().lost.since;
  const real = v.read;
  let reads = 0;
  v.read = function (...a) { reads++; return real.apply(this, a); };
  every(cx);
  expect(reads).toBe(0);
  v.current().lost.at = Date.now() - 5000;
  every(cx);
  expect(reads).toBe(1);
  await waitFor(() => !v.reading);
  // Still the same loss, counted from its start.
  expect(v.current().lost.since).toBe(since);
  Object.assign(v.current().lost, { since: Date.now() - 121000, at: Date.now() - 5000 });
  every(cx);
  expect(reads).toBe(1);
  // Retry: looked at every few seconds again.
  const spec = v.lostSpec(new Proxy({}, { get: () => "#101010" }));
  H.rec = [];
  spec[4]();
  const click = H.rec.find((c) => c[0] === "on_click").at(-1);
  H.rec = null;
  click({}, cx);
  await waitFor(() => !v.reading && !v.resolving);
  expect(Date.now() - v.current().lost.since).toBeLessThan(60000);
  // So does the Retry of a session with no turns to keep.
  v.current().lost.since = Date.now() - 121000;
  v.retryRead(cx);
  await waitFor(() => !v.reading && v.current()?.lost);
  expect(Date.now() - v.current().lost.since).toBeLessThan(60000);
}, 60000);
