// bun test: panes that are open while the mod is updated. Herdr then evaluates the mod again beside
// the old build and puts new copies in the panes' places. Seen on Herdr 0.1.21: it often does so
// twice within half a second, and the second time the copies are of the module it has already, not
// evaluated again. The first new copies are replaced while they are still opening, and their work
// ends without a word: no close hook, and no catch or finally of it runs. What they left behind (a
// claim on the session, the link, a start of the server, a read of the scripts) must not be waited
// for by the copies after them.
// Each build here is a copy of the mod's folder, so it is evaluated anew as Herdr does it. No timer
// longer than LONG_MS is run, so a pane that shows its session has waited for none.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, setup, fakeMachine, fixture, localMachine, makeCx, modDir, startOn, unsliced, H } from "./render-harness.js";
import { hellos, sleep, stopServers } from "./local-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { claimRead, holdSession, joinWindow, leaveWindow, sweepGhosts, windowState } from "../mods/agent-threads/budget.js";
import { newSession } from "../mods/agent-threads/core/turns.js";

setup();
const LONG_MS = 6000;
const NEVER = new Promise(() => {});
const VIEWS = [{}, { view: "trajectory" }, { view: "pinned" }];
let shown = [];
let fake = null;
beforeEach(() => { shown = []; fake = null; });
afterEach(async () => {
  const last = shown;
  shown = [];
  for (const p of last) { try { p.v.close(); } catch { /* emptied already */ } }
  try { windowState().ws?.close(); } catch { /* none */ }
  fake?.close();
  await stopServers();
});

// The copies shown until now are replaced: none of their timers runs any more, and Herdr says of each
// timer's task that it is done.
function stop() {
  const old = shown;
  for (const p of old) { p.over = true; p.cx.sleepHook = () => NEVER; }
  shown = [];
  return old;
}
// The mod evaluated again, as Herdr does before it puts the new copies in the panes' places.
async function update() {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-build-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  const { default: Build } = await import(join(dir, "main.js"));
  stop();
  return Build;
}
// The window's three panes, as copies of that build.
const open = (Build) => VIEWS.map((view) => {
  const v = unsliced(new Build());
  const cx = makeCx();
  // Each build here installs its keys once more, which is right. keyBinds counts for the whole run,
  // and render.test.js reads it, so what these builds install is not written there.
  cx.bind_keys = (list) => list.length;
  cx.timer.after = (ms, fn) => { cx.timers.push({ ms, fn, at: Date.now() + ms }); };
  const p = { v, cx, beatAt: Date.now(), over: false };
  const { every } = cx.timer;
  cx.timer.every = (ms, fn) => { every(ms, fn); return { is_done: () => p.over, cancel() {} }; };
  shown.push(p);
  const { props } = H.state;
  H.state.props = { ...props, ...view };
  v.init(H.state.props, cx);
  H.state.props = props;
  return p;
});
// Runs the panes' timers as Herdr does, but for the long ones.
function run() {
  const at = Date.now();
  for (const p of shown) {
    const { cx } = p;
    const due = cx.timers.filter((t) => t.ms <= LONG_MS && t.at <= at);
    cx.timers = cx.timers.filter((t) => !due.includes(t));
    for (const t of due) t.fn(cx);
    if (at - p.beatAt < 1000) continue;
    p.beatAt = at;
    for (const e of cx.everies) if (e.ms === 1000) e.fn(cx);
  }
}
async function until(f, ms = 40000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { run(); if (f()) return true; }
  return false;
}
// A window whose Chat, Inspector and Pinned pane are on one terminal.
function threePanes(terminal, props) {
  const of = (pane) => ({ [terminal]: { pane } });
  H.state = {
    terminals: [{ address: terminal, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal, program: { key: "claude", name: "Claude Code" } }, ...VIEWS.map((_, i) => ({ pane: `p${i}`, tab: "A", terminal: null, mod: "agent-threads" }))],
    props: { terminal, debug: true, ...props },
    shared: { "threads.byTerminal": of("p0"), "threads.trajByTerminal": of("p1"), "threads.pinnedByTerminal": of("p2") },
  };
}
// A session of three turns on this computer, read through its session server.
function here() {
  localMachine();
  threePanes("t4", { transcript: fixture("--only", "3") });
}
// The same on machine m1, whose session server runs while up.now is true.
function there(up) {
  const [id, cwd, pid] = ["00000000-0000-4000-8000-000000000029", "/w/shop", 99999995];
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(cwd));
  for (const d of [dir, join(m.root, ".claude/sessions")]) mkdirSync(d, { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${id}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd }));
  fake = fakeServers();
  const serve = fake.hook("m1");
  H.rpcHook = (...a) => (up.now ? serve(...a) : { code: 7, stdout: "", stderr: "no server\n" });
  threePanes("m1/t4");
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd }, cwd }) };
}
const starts = (on = null) => H.terminalStarts.filter((s) => s.on === on).length;
const showing = (panes) => panes.every(({ v }) => v.current()?.loaded && v.current().turns.length === 3);

// The first copies of a build hold the claim on the session and the link, and begin to start the
// server. again: what is put right before the copies after them open.
async function replacedBySame(ready, again = () => {}) {
  const build = await update();
  open(build);
  expect(await until(ready)).toBe(true);
  const old = stop();
  again();
  return { old, now: open(build) };
}
const gone = (old) => until(() => old.every((p) => p.v.forgotten));

// known: the panes know their ids, as they do in Herdr once findSelf ran.
test.each([["not known yet", false], ["known", true]])("copies replaced by copies of the same module while they open let go of the session at their timers' word, their panes' ids %s", async (_name, known) => {
  here();
  const find = () => { if (known) for (const p of shown) p.v.findSelf(p.cx); };
  H.hcRunHook = async () => (starts() === 1 ? NEVER : null);
  const { old, now } = await replacedBySame(() => { find(); return starts() === 1 && shown.filter((p) => p.v.readFollowing).length === 2; });
  find();
  // No beat of theirs grows old here.
  for (const p of old) p.v.mem.beat = Date.now() + 3600000;
  expect(await gone(old)).toBe(true);
  expect(await until(() => showing(now))).toBe(true);
  // Through a link one of them opened, not each by itself.
  expect(now.some((p) => p.v === windowState().ws?.owner)).toBe(true);
  expect(windowState().panes.size).toBe(3);
  expect(starts()).toBe(2);
});

test("a read of the mod's scripts begun by such a copy is not waited for either", async () => {
  here();
  const script = join(app, "mods/agent-threads/core/remote.sh");
  H.recordFiles[script] = NEVER;
  const { old, now } = await replacedBySame(() => windowState().ws?.state === "opening", () => { delete H.recordFiles[script]; });
  expect(await gone(old)).toBe(true);
  expect(await until(() => hellos() > 0)).toBe(true);
  expect(await until(() => showing(now))).toBe(true);
});

// Opening the Inspector along the bottom puts a new Chat in the place of the one that is there.
test("a pane closed while it reads the mod's scripts does not hold up the one opened at that moment, which reads through the server", async () => {
  here();
  const script = join(app, "mods/agent-threads/core/remote.sh");
  H.recordFiles[script] = NEVER;
  const [first] = open(await update());
  expect(await until(() => windowState().ws?.state === "opening")).toBe(true);
  // What the next one asks for while this one closes ends with it, so it waits for the same read.
  first.v.close();
  first.over = true;
  const next = open(first.v.constructor);
  for (let k = 0; k < 20; k++) await sleep(5);
  delete H.recordFiles[script];
  expect(await until(() => showing(next))).toBe(true);
  // Over a link one of them opened, and not each with its own reader once that link gave up.
  expect(next.map((p) => p.v.current().srv)).toEqual([true, true, true]);
  expect(windowState().ws?.up).toBe(true);
});

test("a copy that still runs keeps its session and its pane, however late its timer is, and one that stopped goes wherever it is", () => {
  const task = { over: false, is_done: () => task.over };
  const join = (pane, over = false) => Object.assign(joinWindow({}, "chat"), { pane, clock: { is_done: () => over } });
  // Two Chats on one terminal can share a pane id.
  const [old, now] = [Object.assign(join("p1"), { clock: task }), join("p1")];
  const s = holdSession(old, "s", "/x/s.jsonl", () => newSession("s", "/x/s.jsonl"));
  expect(holdSession(now, "s", "/x/s.jsonl", () => null)).toBe(s);
  expect(claimRead(old, s, 1)).toBe(true);
  old.beat = Date.now() - 60000;
  expect([sweepGhosts(now), claimRead(now, s, 1), windowState().panes.size]).toEqual([0, false, 2]);
  // One that does not know its pane, as a Chat with no terminal never does, goes too.
  const lost = join(null, true);
  expect([sweepGhosts(now), windowState().panes.has(lost)]).toEqual([1, false]);
  task.over = true;
  // Its read goes with the sweep that closes its link, not before.
  expect([claimRead(now, s, 1), sweepGhosts(now), claimRead(now, s, 1)]).toEqual([false, 1, true]);
  expect([...windowState().panes]).toEqual([now]);
  // Where Herdr gives no word or an error, only a newer copy in its pane lets an old one go.
  for (const is_done of [() => undefined, () => { throw new Error("no such task"); }]) {
    const [first, other, next] = [join("p2"), join("p3"), join("p2")];
    Object.assign(first, { clock: { is_done }, beat: Date.now() - 60000 });
    const r = holdSession(first, "r", "/x/r.jsonl", () => newSession("r", "/x/r.jsonl"));
    for (const e of [other, next]) holdSession(e, "r", "/x/r.jsonl", () => null);
    // Nor does any other take its read.
    expect([claimRead(first, r, 1), claimRead(other, r, 1), claimRead(next, r, 1)]).toEqual([true, false, true]);
    expect([sweepGhosts(other), sweepGhosts(next), windowState().panes.has(first)]).toEqual([0, 1, false]);
    leaveWindow(other);
    leaveWindow(next);
  }
});

test("copies replaced while they start this computer's session server hold up neither the next ones nor the ones after those", async () => {
  here();
  // Herdr's answer to the first two starts never comes: the work of each ended with its build.
  H.hcRunHook = async () => (starts() <= 2 ? NEVER : null);
  for (const n of [1, 2]) {
    open(await update());
    expect(await until(() => starts() === n)).toBe(true);
  }
  const now = open(await update());
  expect(await until(() => showing(now))).toBe(true);
  expect(starts()).toBe(3);
});

test("a server whose start was cut off, but whose terminal is there, is waited for and is the only one", async () => {
  here();
  const slow = (args) => {
    const at = args.indexOf("--json") + 1;
    startOn(H.local, args[args.indexOf("--name") + 1], ["sh", "-c", 'sleep 0.5; exec "$@"', "sh", ...args.slice(at)]);
    return NEVER;
  };
  H.hcRunHook = async (_on, args) => (starts() === 1 ? slow(args) : null);
  open(await update());
  expect(await until(() => starts() === 1)).toBe(true);
  const now = open(await update());
  expect(await until(() => showing(now))).toBe(true);
  expect(H.local.terms.size).toBe(1);
});

test("copies replaced while a request starts the ended server of another machine do not hold up the next ones", async () => {
  const up = { now: true };
  there(up);
  const old = open(await update());
  expect(await until(() => showing(old))).toBe(true);
  up.now = false;
  H.hcRunHook = async () => {
    if (starts("m1") === 1) return NEVER;
    up.now = true;
    return { code: 0, stdout: "{}\n", stderr: "" };
  };
  old[0].v.read(old[0].cx);
  expect(await until(() => starts("m1") === 1)).toBe(true);
  const now = open(await update());
  expect(await until(() => showing(now))).toBe(true);
  expect(starts("m1")).toBe(2);
});

test("the claim on a session of a copy replaced while it read is gone with the update", async () => {
  here();
  windowState().localNo = { why: "no node", at: Date.now() };
  let calls = 0;
  H.extractHook = async () => (calls++ === 0 ? NEVER : null);
  const old = open(await update());
  expect(await until(() => calls === 1 && old.filter((p) => p.v.readFollowing).length === 2)).toBe(true);
  const next = await update();
  expect([windowState().panes.size, windowState().shared.size, windowState().lock]).toEqual([0, 0, null]);
  const now = open(next);
  expect(await until(() => showing(now))).toBe(true);
});
