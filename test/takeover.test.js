// bun test: what a new pane takes from a pane that already shows its terminal (takeover.js). The
// dock move it was written for is in dock-chat-keeps.test.js. The session is on machine m1, whose
// answers are held back, so nothing a pane shows here came from a lookup of its own.
import { test, expect, afterEach, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, fakeMachine, fixture, H, makeCx, setup, Threads, unsliced } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { slug } from "../mods/agent-threads/session.js";
import { piFolder } from "../mods/agent-threads/harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
const { settingsPath } = await import("../mods/agent-threads/settings.js");
const ID = "00000000-0000-4000-8000-000000000041";
const OTHER = "00000000-0000-4000-8000-000000000042";
const CWD = "/w/shop";
const PID = 99999992;
const PROPS = { terminal: "m1/t4", debug: true };
let views = [];
let fake = null;
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  fake?.close();
  fake = null;
});
async function waitFor(f, n = 800) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const beat = (ms = 60) => new Promise((r) => setTimeout(r, ms));
function machine() {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--extra", "3"), join(dir, `${ID}.jsonl`));
  copyFileSync(fixture("--only", "3"), join(dir, `${OTHER}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  fake = fakeServers();
  const w = { dir, held: null, serve: fake.hook("m1") };
  // The terminal's record is gone and OTHER was written last: a lookup of its own guesses OTHER.
  w.guesses = () => {
    rmSync(join(m.root, ".claude/sessions", `${PID}.json`));
    const at = Date.now() / 1000;
    utimesSync(join(dir, `${ID}.jsonl`), at - 600, at - 600);
    utimesSync(join(dir, `${OTHER}.jsonl`), at, at);
  };
  H.rpcHook = async (...a) => { if (w.held) await w.held; return w.serve(...a); };
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "m1/t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }, { pane: "p3", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { ...PROPS }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  w.hold = () => { let free; w.held = new Promise((r) => { free = r; }); H.hcWait = w.held; w.release = () => { w.held = null; H.hcWait = null; free(); }; };
  return w;
}
function open(props = {}) {
  const v = unsliced(new Threads());
  views.push(v);
  const cx = makeCx();
  H.state.props = { ...PROPS, ...props };
  v.init(H.state.props, cx);
  return { v, cx };
}
const quiet = (p) => Boolean(p.v.current()?.loaded && !p.v.reading && !p.v.resolving);
const second = (p) => { for (const e of p.cx.everies) if (e.ms === 1000) e.fn(p.cx); };

test("a session still being read is taken too, and the new pane reads on once the other has closed", async () => {
  const w = machine();
  let asked = false;
  // The lookup is answered, the read of the turns is not.
  H.rpcHook = async (on, req) => { if (!["hello", "locate"].includes(req?.op) && w.held) { asked = true; await w.held; } return w.serve(on, req); };
  w.hold();
  H.hcWait = null;
  const a = open();
  expect(await waitFor(() => a.v.current() && asked)).toBe(true);
  H.hcWait = w.held;
  const b = open();
  await beat();
  expect(b.v.current()).toBe(a.v.current());
  expect(Boolean(b.v.current().loaded)).toBe(false);
  a.v.close();
  w.release();
  expect(await waitFor(() => { second(b); return quiet(b); })).toBe(true);
  expect([b.v.current().id, b.v.current().turns.length > 3]).toEqual([ID, true]);
});

test("a pane a person opens shows what its own lookup finds, a guess too, and only that: a new pane is the way out of a wrong session", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.guesses();
  a.v.resolve(a.cx);
  expect(await waitFor(() => quiet(a))).toBe(true);
  // The pane that was told keeps what it was told.
  expect([a.v.current().id, a.v.res.guess]).toEqual([ID, false]);
  w.hold();
  const b = open();
  await beat();
  expect([b.v.current()?.id, Boolean(b.v.current()?.loaded)]).toEqual([ID, true]);
  w.release();
  expect(await waitFor(() => quiet(b) && b.v.current().id === OTHER)).toBe(true);
  expect([b.v.sessions.map((s) => s.id), b.v.res.guess, b.v.res.ended ?? null]).toEqual([[OTHER], true, null]);
  // What was tried is its own lookup's, not the other pane's.
  expect(b.v.res.tried.find((x) => x.what === "Live session record").ok).toBe(false);
  // The other pane and its session are as they were.
  expect([a.v.sessions.map((s) => s.id), a.v.current().loaded, a.v.current().turns.length > 3]).toEqual([[ID], true, true]);
});

test("two terminals of an agent in one folder: the pane a person opens is not kept on the session the other pane shows", async () => {
  // With two Pi terminals in a folder a lookup stays on the session its pane shows. A pane that took
  // its session from another has not found it, so its lookup starts from none.
  const bin = join(mkdtempSync(join(tmpdir(), "threads-two-pi-")), "bin");
  mkdirSync(bin);
  // Another Pi process in the folder, as pgrep and lsof tell it, and this one an hour old.
  const real = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
  for (const [name, does] of [["pgrep", "echo 4000001"], ["lsof", `echo 'n${CWD}'`], ["ps", `case "$*" in *etime*) echo 01:00:00 ;; *) exec ${real} "$@" ;; esac`]]) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${does}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const m = fakeMachine("m1", { path: `${bin}:${process.env.PATH}` });
  const dir = piFolder(join(m.root, ".pi/agent/sessions"), CWD);
  mkdirSync(dir, { recursive: true });
  const session = (id, day) => {
    const ts = `2026-11-${day}T10:00:00.000Z`;
    writeFileSync(join(dir, `${ts.replace(/[:.]/g, "-")}_${id}.jsonl`), [
      { type: "session", version: 3, id, timestamp: ts, cwd: CWD },
      { type: "message", id: "a1", parentId: null, timestamp: ts, message: { role: "user", content: "Sort the shelf" } },
    ].map((x) => `${JSON.stringify(x)}\n`).join(""));
  };
  session(ID, "20");
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "pi" }],
    panes: [{ pane: "p1", tab: "A", terminal: "m1/t4", program: { key: "pi", name: "Pi" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }, { pane: "p3", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { ...PROPS }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "pi", argv: ["pi"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  const at = Date.now() / 1000;
  utimesSync(join(dir, `2026-11-20T10-00-00-000Z_${ID}.jsonl`), at - 600, at - 600);
  session(OTHER, "21");
  a.v.resolve(a.cx);
  expect(await waitFor(() => quiet(a))).toBe(true);
  expect([a.v.current().id, a.v.res.guess]).toEqual([ID, true]);
  const b = open();
  expect(b.v.current()?.id).toBe(ID);
  expect(await waitFor(() => quiet(b) && b.v.res.guess && !b.v.taken)).toBe(true);
  expect(b.v.sessions.map((s) => s.id)).toEqual([OTHER]);
  // From here on the pane has a session of its own and stays on it.
  utimesSync(join(dir, `2026-11-20T10-00-00-000Z_${ID}.jsonl`), at + 5, at + 5);
  b.v.resolve(b.cx);
  expect(await waitFor(() => quiet(b))).toBe(true);
  expect(b.v.current().id).toBe(OTHER);
});

test("a Chat a person opens soon after a move goes by its own lookup; the one the move opens keeps the session of the one that closed", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.guesses();
  a.v.putKeep();
  const chats = [open(), open({ stead: true })];
  for (const x of chats) expect(await waitFor(() => quiet(x))).toBe(true);
  expect(chats.map((x) => [x.v.sessions.map((s) => s.id), x.v.res.guess])).toEqual([[[OTHER], true], [[ID], false]]);
  // Nor does a pane that one opens later pass for one: the mark is not handed on.
  H.state.props = { ...PROPS, stead: true };
  expect(chats[1].v.dockProps().stead).toBe(undefined);
});

test("a pane whose own lookup finds the session it took is told of it as any pane is: a later guess does not replace it", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  const b = open();
  expect(await waitFor(() => quiet(b))).toBe(true);
  const { turns } = b.v.current();
  w.guesses();
  b.v.resolve(b.cx);
  expect(await waitFor(() => quiet(b))).toBe(true);
  expect([b.v.sessions.map((s) => s.id), b.v.res.guess, b.v.current().turns === turns]).toEqual([[ID], false, true]);
});

test("a transcript picked by hand stays picked in the new pane, also after its lookup", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  a.v.pick({ path: join(w.dir, `${OTHER}.jsonl`) }, a.cx);
  expect(await waitFor(() => quiet(a) && a.v.current().id === OTHER)).toBe(true);
  w.hold();
  const b = open();
  await beat();
  expect([b.v.current()?.id, b.v.pinnedVia, b.v.pinnedOn]).toEqual([OTHER, "picked", "m1"]);
  w.release();
  expect(await waitFor(() => quiet(b))).toBe(true);
  b.v.resolve(b.cx);
  expect(await waitFor(() => quiet(b))).toBe(true);
  expect(b.v.sessions.map((s) => s.id)).toEqual([OTHER]);
});

test("a pane given a transcript of its own takes no other", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.hold();
  const b = open({ transcript: join(w.dir, `${OTHER}.jsonl`), transcriptOn: "m1" });
  await beat();
  expect(b.v.sessions.map((x) => x.id)).toEqual([OTHER]);
  w.release();
});

test("an agent that exited stays exited, at the time it did", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  a.v.res = { ...a.v.res, ended: "closed", endedAt: 1234 };
  w.hold();
  const b = open();
  await beat();
  expect([b.v.current()?.id, b.v.res.ended, b.v.res.endedAt]).toEqual([ID, "closed", 1234]);
  w.release();
});

test("of a pane that shows two sessions the newest is taken, and one that waits for the next is not said to", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  writeFileSync(join(w.dir, "..", "..", "sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: OTHER, cwd: CWD }));
  a.v.resolve(a.cx);
  expect(await waitFor(() => quiet(a) && a.v.sessions.length === 2)).toBe(true);
  a.v.res = { ...a.v.res, pendingId: "next" };
  w.hold();
  const b = open();
  await beat();
  expect([b.v.sessions.map((s) => s.id), b.v.res.pendingId ?? null]).toEqual([[OTHER], null]);
  w.release();
});

test("a pane that let its session go for the window's memory, or whose transcript is missing, gives none", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.hold();
  a.v.refused = { file: a.v.current().file };
  const b = open();
  await beat();
  a.v.refused = null;
  a.v.current().missing = true;
  const c = open();
  await beat();
  expect([b.v.current(), c.v.current()]).toEqual([null, null]);
  a.v.current().missing = false;
  w.release();
});

test("a pane a dock move opened has the session before it closes the Chat, also when its lookup has not begun", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.hold();
  H.state.shared["threads.dockMove"] = { "m1/t4": { id: "m", to: "bottom", mode: "tab", term: "p1", at: Date.now(), phase: "saved", from: null, chat: "p2", pin: null, before: ["p1", "p2"], view: null } };
  const v = unsliced(new Threads());
  views.push(v);
  const cx = makeCx();
  // Herdr has not come to the pane's lookup yet.
  cx.spawn = () => {};
  H.state.props = { ...PROPS, view: "trajectory", dock: "bottom", move: "m" };
  v.init(H.state.props, cx);
  expect(v.current()).toBe(null);
  const from = H.log.length;
  cx.flush(0);
  expect(H.log.slice(from).filter(([k, n]) => k === "run" && n === "pane.close").map((e) => e[2])).toEqual([{ pane: "p2" }]);
  expect(v.current()).toBe(a.v.current());
  w.release();
});

test("the sender rules of the session stay while the new pane has not read its settings, and after it closed", async () => {
  H.recordFiles[settingsPath(app)] = JSON.stringify({ senders: [{ prefix: "[{name}]" }] });
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a) && a.v.prefsLoaded)).toBe(true);
  // A message from another agent comes, and a reads it.
  const relayed = async (n) => {
    const turns = a.v.current().turns.length;
    const e = { type: "user", message: { role: "user", content: `[relay] job ${n}` }, uuid: `00000000-0000-4000-9000-0000000009${n}`, parentUuid: null, isSidechain: false, userType: "external", cwd: CWD, sessionId: ID, timestamp: `2026-11-02T10:00:${n}.000Z` };
    appendFileSync(join(w.dir, `${ID}.jsonl`), `${JSON.stringify(e)}\n`);
    a.v.read(a.cx);
    expect(await waitFor(() => a.v.current().turns.length > turns && !a.v.reading)).toBe(true);
    return a.v.current().turns.at(-1).sender;
  };
  expect(await relayed(11)).toMatchObject({ kind: "peer", name: "relay" });
  let go;
  H.settingsWait = new Promise((r) => { go = r; });
  const b = open();
  await beat();
  expect(b.v.current()).toBe(a.v.current());
  expect(await relayed(12)).toMatchObject({ kind: "peer", name: "relay" });
  b.v.close();
  H.settingsWait = null;
  go();
  expect(await relayed(13)).toMatchObject({ kind: "peer", name: "relay" });
});

test("a Chat that takes a session already read stands at its end with no loading state over it, and at a place kept from the Chat before", async () => {
  const w = machine();
  const a = open();
  expect(await waitFor(() => quiet(a))).toBe(true);
  w.hold();
  const b = open();
  await beat();
  expect([b.v.current()?.id, b.v.follow, b.v.toBottom, b.v.openHold, b.v.openActive()]).toEqual([ID, true, true, true, false]);
  const next = async (kept) => {
    Object.assign(a.v, kept);
    a.v.putKeep();
    const c = open();
    await beat();
    c.v.poll(c.cx);
    c.cx.flush(200);
    expect(c.v.current()?.id).toBe(ID);
    const at = [c.v.sel, c.v.follow, c.v.toBottom, c.v.scrollTo?.key ?? null];
    c.v.close();
    return at;
  };
  // It stood on an older turn.
  expect(await next({ sel: "0:2", follow: false, topKey: "0:2" })).toEqual(["0:2", false, false, "0:2"]);
  w.release();
});
