// bun test: the panes rest while Herdr's window is not on screen (window().visible false, Herdr
// 0.1.18 and later: minimized, hidden, covered, on another desktop or a sleeping display). A
// resting pane draws nothing, reads nothing and sends no follow to another machine; once the
// window is on screen again it reads once and draws, so nothing written meanwhile is missed.
// The WebSocket link's part (held pushes, no acks) is in test/wslink.test.js.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, pane, fakeMachine, fixture, makeCx, unsliced, Threads, H, app } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();

const tickAll = (cx, ms) => { for (const x of cx.everies) if (x.ms === ms) x.fn(cx); };
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.reading && !v.resolving, 400);
// The turns of another fixture, with uuids of their own, to append to a transcript.
function moreLines(n) {
  return readFileSync(fixture("--only", String(n)), "utf8").split("\n").filter(Boolean).map((l) => l.replaceAll("00000000-0000-4000-9000-0000000000", "00000000-0000-4000-9000-0000000001"));
}
let n = 0;
function copyOf(src) {
  const dir = join(app, `rest-${++n}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "s.jsonl");
  copyFileSync(src, file);
  return file;
}

test("a pane in a hidden window reads nothing on its working timer, and reads what was written once the window is on screen again", async () => {
  const file = copyOf(fixture("--only", "2"));
  const { v, cx } = await pane(file);
  H.state.terminals[0].status = "working";
  const before = v.current().turns.length;
  H.windowVisible = false;
  tickAll(cx, 1000);
  expect(v.resting).toBe(true);
  appendFileSync(file, `${moreLines(1).join("\n")}\n`);
  let reads = 0;
  const read = v.read.bind(v);
  v.read = (...a) => { reads++; return read(...a); };
  tickAll(cx, 5000);
  tickAll(cx, 1000);
  await quiet(v);
  expect(reads).toBe(0);
  expect(v.current().turns.length).toBe(before);
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(v.resting).toBe(false);
  expect(reads).toBe(1);
  await quiet(v);
  expect(v.current().turns.length).toBeGreaterThan(before);
});

test("on a Herdr whose window() says nothing of being on screen, a pane never rests", async () => {
  const { v, cx } = await pane(copyOf(fixture("--only", "2")));
  H.state.terminals[0].status = "working";
  H.windowVisible = undefined;
  let reads = 0;
  const read = v.read.bind(v);
  v.read = (...a) => { reads++; return read(...a); };
  tickAll(cx, 1000);
  tickAll(cx, 5000);
  expect(v.resting).toBe(false);
  expect(reads).toBe(1);
  await quiet(v);
});

test("while the window is hidden, the draw timers ask for no draw and the pane looks for no new session, but it keeps its beat", async () => {
  const { v, cx } = await pane(copyOf(fixture("--only", "2")));
  H.state.terminals[0].status = "working";
  v.liveShown = true;
  v.stickyDue = true;
  v.shareDue = true;
  let notes = 0;
  cx.notifyHook = () => { notes++; };
  let polls = 0;
  v.poll = () => { polls++; };
  H.windowVisible = false;
  tickAll(cx, 1000);
  const beat = v.mem.beat;
  await new Promise((r) => setTimeout(r, 5));
  tickAll(cx, 120);
  tickAll(cx, 1000);
  expect(notes).toBe(0);
  expect(polls).toBe(0);
  expect(v.mem.beat).toBeGreaterThan(beat);
  // On screen again: one draw, and the looks it skipped.
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(notes).toBeGreaterThan(0);
  expect(polls).toBeGreaterThan(0);
  await quiet(v);
});

test("a render while the window is hidden tells the window's server link to rest, and one on screen wakes it", async () => {
  const { v, cx } = await pane(copyOf(fixture("--only", "2")));
  const calls = [];
  v.wsRest = (on) => calls.push(on);
  H.windowVisible = false;
  tickAll(cx, 1000);
  H.windowVisible = true;
  v.render(cx);
  // Not inside the draw: the link's held pushes and its ack go out from the timer the draw set.
  expect(calls).toEqual([true]);
  expect(v.resting).toBe(false);
  for (const t of cx.timers.splice(0)) t.fn(cx);
  expect(calls).toEqual([true, false]);
  await quiet(v);
});

test("a link opened resting, by a pane that never rested itself, is woken at the next tick with the window on screen", async () => {
  const { v, cx } = await pane(copyOf(fixture("--only", "2")));
  const w = windowState();
  const was = w.ws;
  const calls = [];
  // As localLink leaves it when it is opened in a hidden window before any pane's tick.
  w.ws = { up: true, resting: true, subs: new Map(), rest(on) { this.resting = on; calls.push(on); }, subscribe() {}, unsubscribe() {}, close() {} };
  try {
    expect(v.resting).toBe(false);
    H.windowVisible = true;
    tickAll(cx, 1000);
    expect(calls).toEqual([false]);
    expect(w.ws.resting).toBe(false);
    // Once: a link that is awake is not told again.
    tickAll(cx, 1000);
    expect(calls).toEqual([false]);
  } finally { w.ws = was; }
  await quiet(v);
});

// A session on another machine, followed through its server (server/index.js follow).
const ID = "00000000-0000-4000-8000-00000000000c";
const CWD = "/w/rest";
const PID = 99999991;
let fakes = [];
let views = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
});
async function remotePane() {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(fixture("--only", "1"), file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const fake = fakeServers();
  fakes.push(fake);
  H.rpcHook = fake.hook("m1");
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 20000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  expect(await waitFor(() => fake.held === 1)).toBe(true);
  return { v, cx, fake, file, dir };
}
test("a pane on another machine sends no follow while the window is hidden, and reads and follows again once it is on screen", async () => {
  const { v, cx, fake, file } = await remotePane();
  const before = v.current().turns.length;
  const follows = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/rpc.sh") && JSON.parse(e[4]).op === "follow").length;
  H.windowVisible = false;
  tickAll(cx, 1000);
  appendFileSync(file, `${moreLines(1).join("\n")}\n`);
  const sent = follows();
  expect(fake.wake("change")).toBe(1);
  await new Promise((r) => setTimeout(r, 300));
  // The change it reported is not read, and no follow goes out while the window rests.
  expect(fake.held).toBe(0);
  expect(follows()).toBe(sent);
  expect(v.current().turns.length).toBe(before);
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(await waitFor(() => v.current().turns.length > before)).toBe(true);
  expect(await waitFor(() => fake.held === 1)).toBe(true);
});

test("a new transcript a follow reports once the window is hidden is looked up when it is on screen again", async () => {
  const { v, cx, fake, dir } = await remotePane();
  let looks = 0;
  v.lookSoon = () => { looks++; };
  H.windowVisible = false;
  tickAll(cx, 1000);
  // The server names a new transcript once (its follow empties the list it answers with).
  expect(fake.wake("new", [join(dir, "00000000-0000-4000-8000-0000000000ad.jsonl")])).toBe(1);
  await new Promise((r) => setTimeout(r, 300));
  expect(looks).toBe(0);
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(looks).toBe(1);
});

// Review of the first version: two paths that still worked while the window rested.
test("the server link going down while the window is hidden clears the pane's subscription at once, and the pane reads only once it is on screen", async () => {
  const { v, cx } = await pane(copyOf(fixture("--only", "2")));
  const s = v.current();
  s.srv = true;
  let sub = null;
  const w = windowState();
  const was = w.ws;
  w.ws = { up: true, subs: new Map(), subscribe: (_key, x) => { sub = x; }, unsubscribe() {}, rest() {}, close() {} };
  try {
    v.wsFollow(s, cx);
    expect(v.wsSubbed).toBe(s);
    H.windowVisible = false;
    tickAll(cx, 1000);
    let reads = 0;
    v.read = () => { reads++; };
    sub.lost();
    expect(v.wsSubbed).toBe(null);
    expect(reads).toBe(0);
    H.windowVisible = true;
    tickAll(cx, 1000);
    expect(reads).toBe(1);
    // On screen, a lost link is read at once, as before.
    v.wsSubbed = s;
    sub.lost();
    expect(reads).toBe(2);
  } finally { w.ws = was; }
});

test("a new transcript in the folder while the window is hidden is looked up only once it is on screen, and is not forgotten", async () => {
  const file = copyOf(fixture("--only", "2"));
  const { v, cx } = await pane(file);
  const dir = file.slice(0, file.lastIndexOf("/"));
  let looks = 0;
  v.lookSoon = () => { looks++; };
  H.windowVisible = false;
  tickAll(cx, 1000);
  const fresh = join(dir, "00000000-0000-4000-8000-0000000000aa.jsonl");
  v.watchChanged([fresh], dir, cx);
  expect(looks).toBe(0);
  expect(v.known.has(fresh)).toBe(true);
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(looks).toBe(1);
  // Once, not at every waking.
  H.windowVisible = false;
  tickAll(cx, 1000);
  H.windowVisible = true;
  tickAll(cx, 1000);
  expect(looks).toBe(1);
  // On screen, at once, as before.
  v.watchChanged([join(dir, "00000000-0000-4000-8000-0000000000ab.jsonl")], dir, cx);
  expect(looks).toBe(2);
  await quiet(v);
});
