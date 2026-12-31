// bun test: a pane's lookup of a session on machine m1 whose answer never comes. Herdr ends a pane's
// work without a word when the pane closes, or when it ran too long, so what it waited for never
// settles. The window's other panes asked the same question once for all, and stood at "Finding…" for
// good (onceask.js). Their 1 s timer, run here by hand, has them ask again.
import { test, expect, afterEach, setDefaultTimeout } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { slug } from "../mods/agent-threads/session.js";
import { piFolder } from "../mods/agent-threads/harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { ASK_MS, LOOK_STALL_MS, askAnew, askOnce, askStep, asking, sweepAsks } from "../mods/agent-threads/onceask.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
const ID = "00000000-0000-4000-8000-000000000029";
const CWD = "/w/shop";
const PID = 99999995;
const NEVER = new Promise(() => {});
const STARTED = { code: 0, stdout: `${JSON.stringify({ address: "m1/s1", state: "live" })}\n`, stderr: "" };
const realNow = Date.now;
let views = [];
let fake = null;
let box = null;
afterEach(() => {
  Date.now = realNow;
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  fake?.close();
  fake = null;
});
const later = (ms) => { const at = Date.now() + ms - realNow(); Date.now = () => realNow() + at; };
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// Machine m1 with one Claude Code session. hang(args): whether that call to m1 never answers.
function machine(hang) {
  const m = box = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  fake = fakeServers();
  const serve = fake.hook("m1");
  H.rpcHook = (...a) => (hang(a) ? NEVER : serve(...a));
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
}
function open() {
  const v = unsliced(new Threads());
  views.push(v);
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx, tick: (ms = 1000) => { for (const e of cx.everies) if (e.ms === ms) e.fn(cx); } };
}
const there = (p) => p.v.res?.kind === "found" && Boolean(p.v.current()?.loaded);
const settle = () => new Promise((r) => setTimeout(r, 300));

test("the pane that asked m1 closes before the answer: the one opened after it finds the session, and the one that waited too", async () => {
  let dead = true;
  let asked = 0;
  machine(() => { asked++; return dead; });
  const first = open();
  expect(await waitFor(() => asked === 1)).toBe(true);
  const waits = open();
  await settle();
  expect(waits.v.res.kind).toBe("resolving");
  // Herdr ends the first one's work with it: its call never answers.
  dead = false;
  first.v.close();
  const next = open();
  for (const p of [waits, next]) p.tick();
  expect(await waitFor(() => there(waits) && there(next))).toBe(true);
});

test("a question a pane's own work ended with is asked again once it is late, and the panes that wait go on", async () => {
  let dead = true;
  let asked = 0;
  machine(() => { asked++; return dead; });
  const p = open();
  expect(await waitFor(() => asked === 1)).toBe(true);
  const other = open();
  await settle();
  p.tick();
  other.tick();
  await settle();
  expect(asked).toBe(1);
  dead = false;
  later(ASK_MS + 20000);
  p.tick();
  other.tick();
  // The other one says so, and its 5 s timer looks again.
  expect(await waitFor(() => other.v.res.kind !== "resolving")).toBe(true);
  expect([other.v.res.unreachable ?? false, other.v.resolving]).toEqual([true, false]);
  later(10000);
  other.tick(5000);
  expect(await waitFor(() => there(p) && there(other))).toBe(true);
});

test("a lookup with no sign of life is made again by itself", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // The next lookup hangs in a step after the machine's answer.
  const shown = p.v.current();
  p.v.resolving = true;
  p.v.lookAt = Date.now();
  p.tick();
  await settle();
  expect(p.v.resolving).toBe(true);
  later(LOOK_STALL_MS + 1000);
  p.tick();
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect(p.v.res.kind).toBe("found");
  expect(p.v.current()).toBe(shown);
});

test("the pane whose question was late looks again on its next tick, also when another pane has asked again before it", async () => {
  let dead = true;
  let asked = 0;
  machine(() => { asked++; return dead; });
  const p = open();
  expect(await waitFor(() => asked === 1)).toBe(true);
  const other = open();
  await settle();
  later(ASK_MS + 20000);
  // Two asks: p's own once more (early.js), and then the other pane's, which stays the last one.
  other.tick();
  expect(await waitFor(() => asked === 3 && !p.v.resolving)).toBe(true);
  // Herdr has ended p's lookup with its question: nothing of it runs to its end.
  p.v.resolving = true;
  p.v.lookAt = Date.now();
  const no = p.v.lookNo;
  p.tick();
  expect([p.v.lookNo > no, p.v.res.unreachable, asked]).toEqual([true, true, 3]);
  dead = false;
});

test("a lookup taken for lost that comes back after all changes nothing", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // It hangs where Herdr is asked of the terminal, and answers that nothing runs there.
  let answer;
  H.hcWait = new Promise((r) => { answer = r; });
  p.v.resolve(p.cx);
  await settle();
  expect(p.v.resolving).toBe(true);
  H.hcWait = null;
  later(LOOK_STALL_MS + 1000);
  p.tick();
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  const res = p.v.res;
  H.hcBy = { "m1/t4": "{}" };
  answer();
  await settle();
  expect([p.v.res === res, p.v.lost ?? null, p.v.resolving]).toEqual([true, null, false]);
});

test("while Herdr does not say what runs in the terminal, a pane that found nothing looks again by itself", async () => {
  machine(() => false);
  const get = H.hcBy["m1/t4"];
  // The answer of a machine that does not get to its terminals: this one lives, and no word of its program.
  H.hcBy = { "m1/t4": JSON.stringify({ address: "m1/t4", state: "live", cwd: "/w/elsewhere" }) };
  const p = open();
  expect(await waitFor(() => p.v.res.kind === "none")).toBe(true);
  H.hcBy = { "m1/t4": get };
  later(10000);
  p.tick(5000);
  expect(await waitFor(() => there(p))).toBe(true);
});

test("with a program named that has no session, it does not look again by the timer", async () => {
  machine(() => false);
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "zsh", argv: ["zsh"], pid: PID, cwd: "/w/elsewhere" }, cwd: "/w/elsewhere" }) };
  const p = open();
  expect(await waitFor(() => p.v.res.kind === "none")).toBe(true);
  const no = p.v.lookNo;
  later(10000);
  p.tick(5000);
  await settle();
  expect(p.v.lookNo).toBe(no);
});

// m1's locate.sh from now on: held until the file go is there. began: there once it was started.
function holdLocate() {
  const { dir } = windowState().machines.get("m1").m;
  const [held, began, go] = ["locate-held.sh", "began", "go"].map((f) => join(dir, f));
  renameSync(join(dir, "locate.sh"), held);
  writeFileSync(join(dir, "locate.sh"), `: > "${began}"; until [ -e "${go}" ]; do sleep 0.02; done; exec sh "${held}" "$@"\n`);
  return { began, go };
}

test("a lookup that goes on slowly, each step within its time, is not taken for lost", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // Herdr answers about the terminal after 25 s, and the command that finds the session takes as long.
  let answer;
  H.hcWait = new Promise((r) => { answer = r; });
  p.v.resolve(p.cx);
  await settle();
  const no = p.v.lookNo;
  const { began, go } = holdLocate();
  later(25000);
  p.tick();
  answer();
  expect(await waitFor(() => existsSync(began))).toBe(true);
  later(25000);
  p.tick();
  await settle();
  expect([p.v.lookNo, p.v.resolving, p.v.lost ?? null]).toEqual([no, true, null]);
  writeFileSync(go, "");
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect([p.v.lookNo, p.v.res.kind]).toEqual([no, "found"]);
});

test("a server's start on a slow link, each step within its time, is not taken for lost", async () => {
  let began = 0;
  let up;
  machine(() => false);
  fake.down = 7;
  // The terminal with the server starts after 25 s, and its hello takes another 25 s.
  H.hcRunHook = () => { began++; return new Promise((r) => { up = () => { fake.down = 0; r(STARTED); }; }); };
  const p = open();
  expect(await waitFor(() => began === 1)).toBe(true);
  later(25000);
  p.tick();
  const serve = H.rpcHook;
  let said;
  let hellos = 0;
  H.rpcHook = (...a) => (hellos++ ? serve(...a) : new Promise((r) => { said = () => r(serve(...a)); }));
  up();
  expect(await waitFor(() => hellos === 1)).toBe(true);
  later(25000);
  p.tick();
  await settle();
  said();
  expect(await waitFor(() => there(p))).toBe(true);
  expect([began, p.v.lookNo, windowState().machines.get("m1").m.server]).toEqual([1, 1, true]);
});

test("a lookup that comes back after Retry does not take the tries Retry asked for", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  let answer;
  let refuse;
  H.hcWait = new Promise((r) => { answer = r; });
  p.v.resolve(p.cx);
  await settle();
  // The link is gone for Retry's own lookup, and the one before it answers first.
  H.hcWait = new Promise((_, no) => { refuse = no; });
  H.hcWait.catch(() => {});
  p.v.lost = { on: "m1", why: "gone", tries: 5 };
  p.v.lostAsked = true;
  p.v.lookAnew(p.cx);
  await settle();
  const calls = H.log.length;
  answer();
  expect(await waitFor(() => H.log.length > calls)).toBe(true);
  await settle();
  await settle();
  refuse(new Error("m1 is not connected"));
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect(p.v.lost.tries).toBe(3);
});

test("the steps of an older lookup are no sign of the one that took its place", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  let answer;
  H.hcWait = new Promise((r) => { answer = r; });
  p.v.resolve(p.cx);
  await settle();
  H.hcWait = NEVER;
  p.v.lookAnew(p.cx);
  await settle();
  const no = p.v.lookNo;
  later(LOOK_STALL_MS + 1000);
  const { log } = H;
  const calls = log.length;
  answer();
  expect(await waitFor(() => log.length > calls)).toBe(true);
  await settle();
  p.tick();
  expect(p.v.lookNo).toBeGreaterThan(no);
});

test("the read of a session's record is a step of a slow lookup too", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // The command finds no record, after 25 s, and the read of the record itself takes as long.
  const record = join(box.root, ".claude/sessions", `${PID}.json`);
  rmSync(record);
  let reads = 0;
  const slow = () => { reads++; later(25000); p.tick(); return JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }); };
  H.remoteFiles = { m1: Object.defineProperty({}, record, { get: slow, enumerable: true }) };
  const { began, go } = holdLocate();
  p.v.resolve(p.cx);
  const no = p.v.lookNo;
  expect(await waitFor(() => existsSync(began))).toBe(true);
  later(25000);
  p.tick();
  writeFileSync(go, "");
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect([reads, p.v.lookNo, p.v.res.kind]).toEqual([1, no, "found"]);
});

test("the one request of a lookup to the machine's session server is a step of a slow lookup too", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // Herdr's answer about the terminal takes 25 s, and then the server's takes as long.
  // The first lookup may have had no use of it, and it is then left alone for a minute.
  windowState().locateOff?.clear();
  let give;
  H.hcWait = new Promise((r) => { give = r; });
  const serve = H.rpcHook;
  let asked = 0;
  H.rpcHook = (on, req) => {
    // The tick has it asked a second time beside this one (early.js).
    if (req?.op === "locate" && ++asked === 1) { later(25000); p.tick(); }
    return serve(on, req);
  };
  p.v.resolve(p.cx);
  const no = p.v.lookNo;
  later(25000);
  p.tick();
  H.hcWait = null;
  give();
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect([asked, p.v.lookNo, p.v.res.kind]).toEqual([2, no, "found"]);
});

test("a lookup whose commands all run out of time says so after 45 s, not after the last of them", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  // From now on each command on m1 fails after Herdr's 30 s. A new pane has nothing to show meanwhile:
  // none is open that could give it its session (takeover.js).
  p.v.close();
  let q = null;
  const said = [];
  const { root } = box;
  let inside = false;
  Object.defineProperty(box, "root", { get() {
    if (!q || said.length >= 2) return root;
    // The second ask beside this one (early.js), made by the tick below.
    if (inside) throw new Error("it took longer than 30 s");
    later(31000);
    inside = true;
    q.tick();
    inside = false;
    said.push(q.v.res.unreachable ?? false);
    throw new Error("it took longer than 30 s");
  } });
  q = open();
  expect(await waitFor(() => said.length === 2)).toBe(true);
  expect(said).toEqual([false, true]);
});

test("a pane opened beside one with the session, on a machine that no longer answers, keeps the turns and says that it can't be reached", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  const { root } = box;
  Object.defineProperty(box, "root", { get() { throw new Error("it took longer than 30 s"); } });
  const q = open();
  expect(await waitFor(() => q.v.lostNow())).toBe(true);
  expect([there(q), q.v.current() === p.v.current(), q.v.lostNow().on, q.v.res.unreachable ?? false]).toEqual([true, true, "m1", false]);
  expect(q.v.lostSpec({})[2]).toBe("m1 can't be reached");
  Object.defineProperty(box, "root", { value: root });
});

// What Herdr answers of m1/t4 while m1 does not get to answer for its terminals, with a shell at its
// prompt, and once the terminal has finished.
const DOWN = JSON.stringify({ address: "m1/t4", state: "live", cwd: "/w/elsewhere" });
const SHELL = JSON.stringify({ foreground: { name: "zsh", argv: ["zsh"], pid: PID, cwd: "/w/elsewhere" }, cwd: "/w/elsewhere" });
const FINISHED = JSON.stringify({ address: "m1/t4", state: "finished", exit_code: 0, cwd: "/w/elsewhere" });
async function lookNow(p, answer) {
  H.hcBy = { "m1/t4": answer };
  p.v.resolve(p.cx);
  await settle();
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
}
async function shown() {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  return { p, get: H.hcBy["m1/t4"], s: p.v.current() };
}

test("a pane with turns that looks again while m1 names no program does not say that its agent exited", async () => {
  const { p, get, s } = await shown();
  await lookNow(p, DOWN);
  expect([p.v.res.kind, p.v.res.ended ?? null, p.v.current() === s]).toEqual(["found", null, true]);
  // m1 answers again: the 5 s timer finds out, and then looks no more.
  H.hcBy = { "m1/t4": get };
  let no = p.v.lookNo;
  later(40000);
  p.tick(5000);
  expect(p.v.lookNo).toBeGreaterThan(no);
  await settle();
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect([p.v.res.ended ?? null, p.v.current() === s]).toEqual([null, true]);
  no = p.v.lookNo;
  later(40000);
  p.tick(5000);
  expect(p.v.lookNo).toBe(no);
});

test("a pane whose agent exited while m1 named no program says so once it does, and looks no more", async () => {
  const { p } = await shown();
  await lookNow(p, DOWN);
  await lookNow(p, SHELL);
  expect(p.v.res.ended).toBe("exited");
  const no = p.v.lookNo;
  later(40000);
  p.tick(5000);
  expect(p.v.lookNo).toBe(no);
  // It names none again: the agent has still exited.
  const at = p.v.res.endedAt;
  await lookNow(p, DOWN);
  expect([p.v.res.ended, p.v.res.endedAt]).toEqual(["exited", at]);
});

test("a terminal on m1 that has finished has no program to name: its agent has exited", async () => {
  const { p } = await shown();
  await lookNow(p, FINISHED);
  expect([p.v.res.ended, p.v.res.unsure]).toEqual(["exited", false]);
});

test("a pane opened beside one with the session, while m1 names no program, keeps it over a guess until m1 answers", async () => {
  const { p, get, s } = await shown();
  // Another transcript of the folder was written last: it is what a lookup with no program guesses.
  const dir = join(box.root, ".claude/projects", slug("/w/elsewhere"));
  mkdirSync(dir, { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, "00000000-0000-4000-8000-000000000033.jsonl"));
  H.hcBy = { "m1/t4": DOWN };
  // Herdr knows the program from the terminal's own pane.
  Object.assign(H.state.panes[0], { app: "claude-code", cwd: "/w/elsewhere" });
  const q = open();
  await settle();
  expect(await waitFor(() => !q.v.resolving && q.v.res.unsure)).toBe(true);
  expect([q.v.sessions.map((x) => x.id), q.v.current() === s, q.v.res.guess]).toEqual([[ID], true, false]);
  await lookNow(q, get);
  expect([q.v.sessions.map((x) => x.id), q.v.res.unsure, q.v.res.guess]).toEqual([[ID], false, false]);
  expect(p.v.current()).toBe(s);
});

test("a new session the pane waits for is still waited for after m1 named no program", async () => {
  const { p, get, s } = await shown();
  const next = "00000000-0000-4000-8000-000000000031";
  const record = join(box.root, ".claude/sessions", `${PID}.json`);
  writeFileSync(record, JSON.stringify({ pid: PID, sessionId: next, cwd: CWD }));
  await lookNow(p, get);
  expect([p.v.res.pendingId, p.v.watchFor]).toEqual([next, next]);
  // The banner that m1 can't be reached goes: it did answer.
  p.v.lost = { on: "m1", why: "gone", tries: 3 };
  await lookNow(p, DOWN);
  expect([p.v.res.pendingId, p.v.watchFor, p.v.lost ?? null, p.v.current() === s]).toEqual([next, next, null, true]);
});

test("one tick of the timer looks once for a session that is waited for, also when m1 named no program", async () => {
  const { p } = await shown();
  p.v.res = { ...p.v.res, pendingId: "x", unsure: true };
  let looks = 0;
  p.v.resolve = () => { looks++; };
  later(40000);
  p.tick(5000);
  expect(looks).toBe(1);
});

test("turns that came in after m1 could not be reached are shown while m1 names no program", async () => {
  machine(() => false);
  const serve = H.rpcHook;
  let asked = false;
  let give;
  const gate = new Promise((r) => { give = r; });
  H.rpcHook = async (on, req) => {
    if (req?.op === "hello" || req?.op === "locate") return serve(on, req);
    asked = true;
    await gate;
    return serve(on, req);
  };
  const p = open();
  expect(await waitFor(() => p.v.current() && asked && !p.v.resolving)).toBe(true);
  // The link drops before the first turn is in, and a lookup finds it so.
  H.hcWait = Promise.reject(new Error("m1 is not connected"));
  H.hcWait.catch(() => {});
  p.v.resolve(p.cx);
  expect(await waitFor(() => !p.v.resolving)).toBe(true);
  expect([p.v.res.kind, p.v.res.unreachable]).toEqual(["remote", true]);
  H.hcWait = null;
  await lookNow(p, DOWN);
  give();
  expect(await waitFor(() => there(p))).toBe(true);
  expect([p.v.res.unreachable, p.v.res.unsure, p.v.res.ended ?? null]).toEqual([false, true, null]);
});

test("while m1 names no program a newer session in the same folder does not make the pane's own a guess or an exited one", async () => {
  const { p, s } = await shown();
  // The window still knows that Claude Code is in the terminal, so the folder's newest is a guess.
  Object.assign(H.state.panes[0], { app: "claude-code", cwd: CWD });
  const dir = join(box.root, ".claude/projects", slug(CWD));
  await lookNow(p, JSON.stringify({ address: "m1/t4", state: "live", cwd: CWD }));
  expect([p.v.res.guess, p.v.res.ended ?? null, p.v.current() === s]).toEqual([false, null, true]);
  copyFileSync(fixture("--only", "3"), join(dir, "00000000-0000-4000-8000-000000000030.jsonl"));
  await lookNow(p, JSON.stringify({ address: "m1/t4", state: "live", cwd: CWD }));
  expect([p.v.res.guess, p.v.res.ended ?? null, p.v.current() === s]).toEqual([false, null, true]);
});

test("while m1 names no program a Pi pane does not go to a newer session of its folder", async () => {
  machine(() => false);
  const dir = piFolder(join(box.root, ".pi/agent/sessions"), CWD);
  mkdirSync(dir, { recursive: true });
  const [mine, newer] = [["10", "31"], ["11", "32"]].map(([h, n]) => {
    const [id, at] = [`00000000-0000-7000-8000-0000000000${n}`, `2026-11-30T${h}:00:00.000Z`];
    const file = join(dir, `${at.replace(/[:.]/g, "-")}_${id}.jsonl`);
    const user = { type: "message", id: "00000001", parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text: "Add the filter" }], timestamp: Date.parse(at) } };
    return { file, text: `${[{ type: "session", version: 3, id, timestamp: at, cwd: CWD }, user].map((l) => JSON.stringify(l)).join("\n")}\n` };
  });
  writeFileSync(mine.file, mine.text);
  Object.assign(H.state.panes[0], { app: "pi", program: { key: "pi", name: "Pi" } });
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "pi", argv: ["pi"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  const s = p.v.current();
  expect(s.file).toBe(mine.file);
  writeFileSync(newer.file, newer.text);
  await lookNow(p, JSON.stringify({ address: "m1/t4", state: "live", cwd: CWD }));
  expect([p.v.sessions.length, p.v.current() === s]).toEqual([1, true]);
});

test("while m1 names no program an agent the window knows by name does not take the pane's turns for one it cannot read", async () => {
  const { p, s } = await shown();
  H.state.panes[0].program = { key: "codex", name: "Codex", agent: true };
  await lookNow(p, DOWN);
  expect([p.v.res.kind, p.v.current() === s]).toEqual(["found", true]);
});

test("Retry looks again at once while the last lookup hangs", async () => {
  machine(() => false);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  p.v.resolving = true;
  p.v.lookAt = Date.now();
  p.v.lost = { on: "m1", why: "gone", tries: 3 };
  p.v.lookAnew(p.cx);
  expect(await waitFor(() => !p.v.resolving && !p.v.lost)).toBe(true);
});

test("what an older copy of the mod left under way in the window is not waited for", async () => {
  machine(() => false);
  windowState().machines = new Map([["m1", { ask: NEVER, at: Date.now() }]]);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
});

test("the pane that has m1's session server started closes meanwhile: the panes after it start it anew", async () => {
  let begun = 0;
  let dead = true;
  machine(() => false);
  fake.down = 7;
  H.hcRunHook = () => { begun++; if (dead) return NEVER; fake.down = 0; return STARTED; };
  const first = open();
  expect(await waitFor(() => begun === 1)).toBe(true);
  const waits = open();
  await settle();
  expect([waits.v.res.kind, begun]).toEqual(["resolving", 1]);
  dead = false;
  first.v.close();
  const next = open();
  for (const p of [waits, next]) p.tick();
  expect(await waitFor(() => there(waits) && there(next))).toBe(true);
  expect(windowState().machines.get("m1").m.server).toBe(true);
});

test("a server's start that an older copy of the mod left in the window is not waited for", async () => {
  machine(() => false);
  fake.down = 7;
  H.hcRunHook = () => { fake.down = 0; return STARTED; };
  windowState().serverStarts = new Map([["m1", NEVER]]);
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
});

test("a hello to m1's session server that gets lost is asked again before the pane does without that server", async () => {
  let hellos = 0;
  machine(() => false);
  const serve = H.rpcHook;
  H.rpcHook = (on, req) => (req?.op === "hello" && ++hellos <= 2 ? { code: 255, stdout: "", stderr: "lost" } : serve(on, req));
  const p = open();
  expect(await waitFor(() => there(p))).toBe(true);
  expect(windowState().machines.get("m1").m.server).toBe(true);
});

test("askOnce: one run for all while it is under way, a slow step gives it more time, and a late answer is nobody's", async () => {
  const w = windowState();
  const owner = {};
  w.panes.add(owner);
  const ends = [];
  let runs = 0;
  const start = () => { runs++; return new Promise((r) => ends.push(r)); };
  const a = askOnce("k", start, { owner, lost: "lost" });
  expect(askOnce("k", start)).toBe(a);
  expect(asking(a)).toBe(true);
  askStep("k", 180000);
  later(ASK_MS + 1000);
  sweepAsks();
  expect(asking(a)).toBe(true);
  later(180000);
  expect(asking(a)).toBe(false);
  const b = askOnce("k", start, { owner });
  expect([b === a, runs]).toEqual([false, 2]);
  sweepAsks();
  expect(await a).toBe("lost");
  // The first run's answer comes after all: the second is still the one under way.
  ends[0]("old");
  await settle();
  expect(askOnce("k", start)).toBe(b);
  // Set aside (Retry), it still answers those who wait, or is taken for lost.
  askAnew("k");
  const c = askOnce("k", start, { owner });
  expect(c === b).toBe(false);
  w.panes.delete(owner);
  sweepAsks();
  expect([await b, await c, runs]).toEqual([null, null, 3]);
});
