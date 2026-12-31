// bun test: one lost answer in a pane's lookup of a session on machine m1 (early.js). Each command
// the lookup sends is lost in turn: it gives nothing until Herdr ends it at 30 s. The time is a
// clock of the test's own, moved a second at a time with the pane's timers.
import { test, expect, afterEach, mock, setDefaultTimeout } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { slug } from "../mods/agent-threads/session.js";
import { EARLY_MS, askAgain, askEarly } from "../mods/agent-threads/early.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
const real = { ...(await import("herdr")) };
const ID = "00000000-0000-4000-8000-000000000051";
const CWD = "/w/shop";
const PID = 99999991;
const realNow = Date.now;
let off = 0;
let views = [];
let fake = null;
let hung = [];
afterEach(() => {
  Date.now = realNow;
  off = 0;
  hung = [];
  mock.module("herdr", () => real);
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  fake?.close();
  fake = null;
});
// What a command is: the lookup's steps by name.
const nameOf = (args) => (args[0] === "get" ? "get" : args[2] === "remote.sh" ? "hello" : `${String(args[0]).split("/").pop()} ${String(args[1]).startsWith("{") ? JSON.parse(args[1]).op : args[1]}`);
// lose(name, n): whether the nth command of that name gets no answer (Herdr's own limit ends it), or
// after how many ms it gets one.
function machine(lose) {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  fake = fakeServers();
  H.rpcHook = fake.hook("m1");
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const sent = {};
  const through = (args, ms, go) => {
    const name = nameOf(args);
    sent[name] = (sent[name] ?? 0) + 1;
    const n = sent[name];
    const how = lose(name, n);
    if (typeof how === "number") return new Promise((yes) => hung.push({ at: Date.now() + how, yes: () => yes(go()) }));
    return how ? new Promise((_, no) => hung.push({ at: Date.now() + (ms ?? 30000), no })) : go();
  };
  mock.module("herdr", () => ({
    ...real,
    exec: (cmd, args, opts) => (opts?.on ? through(args, opts.timeout, () => real.exec(cmd, args, opts)) : real.exec(cmd, args, opts)),
    hc: (args) => (args[0] === "get" ? through(args, null, () => real.hc(args)) : real.hc(args)),
  }));
  return sent;
}
function open() {
  const v = unsliced(new Threads());
  views.push(v);
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx };
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
// Runs the pane's clock until f, or for max of its seconds: how long that took, and what was said meanwhile.
async function clock(p, f, max = 200) {
  const words = [];
  const t0 = Date.now();
  for (let s = 0; s < max; s++) {
    for (let i = 0; i < 12 && !f(); i++) await nap(25);
    const w = p.v.res.unreachable ? "can't be reached" : p.v.res.kind;
    if (words.at(-1) !== w) words.push(w);
    if (f()) return { s: (Date.now() - t0) / 1000, words };
    off += 1000;
    Date.now = () => realNow() + off;
    for (const h of hung.splice(0)) { if (Date.now() < h.at) hung.push(h); else if (h.yes) h.yes(); else h.no(new Error("hc: it took longer than 30 s")); }
    for (const e of p.cx.everies) if (e.ms === 1000 || (e.ms === 5000 && s % 5 === 4)) e.fn(p.cx);
  }
  return { s: null, words };
}
const there = (p) => p.v.res?.kind === "found" && Boolean(p.v.current()?.loaded);
const LOOKUP = ["hello", "get", "locate.sh session"];

for (const step of [...LOOKUP, "rpc.sh hello"]) test(`one lost answer (${step}) costs seconds, not Herdr's 30`, async () => {
  const sent = machine((name, n) => name === step && n === 1);
  const p = open();
  const { s, words } = await clock(p, () => there(p));
  expect(s).toBeGreaterThanOrEqual(EARLY_MS / 1000);
  expect(s).toBeLessThan(25);
  expect(words).toEqual(["resolving", "found"]);
  // The server is asked for its hello twice in any case (main.js askServer).
  expect(sent[step]).toBe(step === "rpc.sh hello" ? 3 : 2);
});

test("a lookup that is answered in time asks nothing twice", async () => {
  const sent = machine(() => false);
  const p = open();
  // With its clock standing still: how fast this computer is does not matter.
  for (let i = 0; i < 1600 && !there(p); i++) await nap(25);
  expect(there(p)).toBe(true);
  // Some time later, too.
  let more = 0;
  await clock(p, () => ++more > 400, 20);
  expect(LOOKUP.map((n) => sent[n])).toEqual([1, 1, 1]);
});

test("on a slow link the first answer counts, and the lookup comes to its end", async () => {
  const sent = machine((name) => (LOOKUP.includes(name) ? 8000 : false));
  const p = open();
  const { s, words } = await clock(p, () => there(p));
  expect(s).toBeLessThan(60);
  expect(words).toEqual(["resolving", "found"]);
  expect(LOOKUP.map((n) => sent[n])).toEqual([2, 2, 2]);
});

test("the read of the turns is not asked twice at once: two of them share a slow link", async () => {
  const sent = machine((name) => name === "rpc.sh turns");
  const p = open();
  expect((await clock(p, () => sent["rpc.sh turns"] === 1)).s).not.toBe(null);
  const t0 = Date.now();
  await clock(p, () => Date.now() - t0 >= 4 * EARLY_MS);
  expect(sent["rpc.sh turns"]).toBe(1);
});

test("a machine that answers nothing is said to be out of reach no later than with one ask each", async () => {
  const sent = machine(() => true);
  const p = open();
  const { s } = await clock(p, () => p.v.res.unreachable);
  // Two rounds of Herdr's 30 s.
  expect(s).toBeLessThan(90);
  expect(sent.hello).toBe(4);
});

test("askEarly: the second ask's failure says nothing, the first one's is the failure, and one that ended is not asked again", async () => {
  const seen = [];
  const make = () => { const ends = []; const p = askEarly(() => new Promise((yes, no) => ends.push({ yes, no }))); p.then((x) => seen.push(x), (e) => seen.push(e.message)); return ends; };
  const a = make();
  const b = make();
  const c = make();
  askAgain(Date.now() + EARLY_MS - 1000);
  expect([a.length, b.length, c.length]).toEqual([1, 1, 1]);
  c[0].yes("c first");
  await nap(5);
  askAgain(Date.now() + EARLY_MS);
  askAgain(Date.now() + 2 * EARLY_MS);
  expect([a.length, b.length, c.length]).toEqual([2, 2, 1]);
  a[1].no(new Error("a second"));
  await nap(5);
  expect(seen).toEqual(["c first"]);
  a[0].yes("a first");
  b[0].no(new Error("b first"));
  await nap(5);
  b[1].yes("b second");
  await nap(5);
  expect(seen).toEqual(["c first", "a first", "b first"]);
});

test("askEarly: a second ask that ends with an exit code waits for the first one's answer, and is the answer when that never comes", async () => {
  const seen = [];
  const make = () => { const ends = []; askEarly(() => new Promise((yes, no) => ends.push({ yes, no }))).then((x) => seen.push(x), (e) => seen.push(e.message)); return ends; };
  const [slow, lost, dead] = [make(), make(), make()];
  askAgain(Date.now() + EARLY_MS);
  slow[1].yes({ code: 1, stderr: "m1 is not connected" });
  lost[1].yes({ code: 5 });
  dead[1].no(new Error("the second"));
  await nap(5);
  expect(seen).toEqual([]);
  slow[0].yes({ code: 0, stdout: "here" });
  lost[0].no(new Error("it took longer than 30 s"));
  dead[0].no(new Error("the first"));
  await nap(5);
  expect(seen).toEqual([{ code: 0, stdout: "here" }, { code: 5 }, "the first"]);
});
