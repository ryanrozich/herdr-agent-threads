// bun test: the Chat keeps its turns when its Inspector opens along the bottom of the tab. Under
// the whole tab the key closes the Chat and opens a new one beside the terminal (ledger.js dockStep),
// so for a moment only the panes the move made can hold the session. On a slow link neither had
// found it by then: the turns were let go of, and both panes stood at "Finding…" and read it all
// again. Here the session is on machine m1, whose answers can be held back.
import { test, expect, afterEach, setDefaultTimeout } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, setup, fakeMachine, fixture, keyEv, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { slug } from "../mods/agent-threads/session.js";
import { LOOK_STALL_MS } from "../mods/agent-threads/onceask.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
const { settingsPath } = await import("../mods/agent-threads/settings.js");
const MOD = "agent-threads";
const ID = "00000000-0000-4000-8000-000000000031";
const NEXT = "00000000-0000-4000-8000-000000000032"; // after a /clear
const CWD = "/w/shop";
const PID = 99999993;
const realNow = Date.now;
let views = [];
let fake = null;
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
const beat = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// One tab: the terminal m1/t4 in p1 with a Claude Code session on m1, and its Chat in p2, read. The
// Inspector was last left along the bottom.
async function world() {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--extra", "3"), join(dir, `${ID}.jsonl`));
  copyFileSync(fixture("--only", "3"), join(dir, `${NEXT}.jsonl`));
  const w = { views: new Map(), n: 10, held: null, free: null };
  // What the terminal's Claude Code says it is in.
  w.says = (id) => writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: id, cwd: CWD }));
  w.says(ID);
  // Its record is gone and NEXT was written last: a lookup guesses NEXT.
  w.guesses = () => {
    rmSync(join(m.root, ".claude/sessions", `${PID}.json`));
    const at = Date.now() / 1000;
    utimesSync(join(dir, `${ID}.jsonl`), at - 600, at - 600);
    utimesSync(join(dir, `${NEXT}.jsonl`), at, at);
  };
  fake = fakeServers();
  const serve = fake.hook("m1");
  H.rpcHook = async (...a) => { if (w.held) await w.held; return serve(...a); };
  const program = { key: "claude", name: "Claude Code" };
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }, { address: "m1/t5", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "m1/t4", program }, { pane: "p2", tab: "A", terminal: null, mod: MOD }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  const hc = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD });
  H.hcBy = { "m1/t4": hc, "m1/t5": hc };
  H.recordFiles[settingsPath(app)] = '{"trajectory": {"dock": "bottom", "height": 400}}';
  H.keepSettings = true;
  // m1 answers nothing from here on, until free().
  w.hold = () => { w.held = new Promise((r) => { w.free = () => { w.held = null; r(); }; }); H.hcWait = w.held; };
  w.release = () => { H.hcWait = null; w.free(); };
  w.as = (x) => { H.state.props = x.props; return x; };
  // A pane as Herdr starts it: nothing it looks up is waited for.
  w.start = (id, props) => {
    H.state.props = props;
    const x = { id, props, v: unsliced(new Threads()), cx: makeCx() };
    views.push(x.v);
    x.v.width = 700;
    x.v.paneW = 700;
    x.v.init(props, x.cx);
    w.views.set(id, x);
    return x;
  };
  // What Herdr does with the commands run since the last look; the panes they opened.
  w.herdr = () => {
    const opened = [];
    for (const [kind, name, args] of H.log.slice(w.at)) {
      if (kind !== "run") continue;
      if (name === "pane.split") {
        const id = `n${++w.n}`;
        H.state.panes.push({ pane: id, tab: "A", terminal: null, mod: args.mod });
        opened.push({ id, props: args.props });
      } else if (name === "pane.close") {
        H.state.panes = H.state.panes.filter((p) => p.pane !== args.pane);
        const x = w.views.get(args.pane);
        if (x) { w.as(x); x.v.close(); w.views.delete(args.pane); }
      }
    }
    w.at = H.log.length;
    return opened;
  };
  w.turn = (x) => { w.as(x); x.v.poll(x.cx); x.cx.flush(200); };
  w.chat = w.start("p2", H.state.props);
  expect(await waitFor(() => w.chat.v.current()?.loaded && !w.chat.v.reading && !w.chat.v.resolving && w.chat.v.trajPrefs?.dock === "bottom")).toBe(true);
  w.turn(w.chat);
  w.turns = w.chat.v.current().turns.length;
  expect(w.turns).toBeGreaterThan(3);
  return w;
}
// y in the Chat, up to the new Chat's start: the Inspector's pane and the new Chat's.
async function inspectorBelow(w) {
  w.at = H.log.length;
  w.as(w.chat);
  w.chat.v.key(keyEv("y"), w.chat.cx);
  const [below] = w.herdr();
  expect(below.props).toMatchObject({ view: "trajectory", dock: "bottom" });
  const inspector = w.start(below.id, below.props);
  await beat();
  // The Chat closes, whatever the new pane has found by then: it waits some seconds at most.
  let made = [];
  for (let i = 0; i < 60 && !made.length; i++) { w.turn(inspector); made = w.herdr(); if (i > 5) later(500); await beat(5); }
  expect(w.views.has("p2")).toBe(false);
  expect(made.length).toBe(1);
  const chat = w.start(made[0].id, made[0].props);
  await beat();
  w.turn(chat);
  return { inspector, chat };
}
const shows = (x) => ({ session: x.v.current()?.id ?? null, turns: x.v.current()?.turns.length ?? 0, loaded: Boolean(x.v.current()?.loaded), finding: x.v.headerText() === "Finding…" });

test("the Chat keeps its turns while the Inspector opens along the bottom, however late the session's machine answers", async () => {
  const w = await world();
  const whole = { session: ID, turns: w.turns, loaded: true, finding: false };
  w.hold();
  const { inspector, chat } = await inspectorBelow(w);
  expect([shows(chat), shows(inspector)]).toEqual([whole, whole]);
  // The answer comes, and names the session they show: nothing changes.
  w.release();
  expect(await waitFor(() => !chat.v.resolving && !inspector.v.resolving && !chat.v.reading && !inspector.v.reading && chat.v.res.kind === "found")).toBe(true);
  expect([shows(chat), shows(inspector)]).toEqual([whole, whole]);
  expect([chat.v.sessions.length, inspector.v.sessions.length]).toEqual([1, 1]);
});

test("an answer that never comes leaves the turns on screen in both panes", async () => {
  const w = await world();
  const whole = { session: ID, turns: w.turns, loaded: true, finding: false };
  w.hold();
  const { inspector, chat } = await inspectorBelow(w);
  for (let i = 0; i < 4; i++) {
    later(LOOK_STALL_MS + 1000);
    for (const x of [chat, inspector]) { w.as(x); for (const e of x.cx.everies) if (e.ms === 1000) e.fn(x.cx); }
    await beat();
    expect([shows(chat), shows(inspector)]).toEqual([whole, whole]);
  }
  w.release();
});

test("a /clear just before the key: the session the terminal is in now wins over the one the Chat had", async () => {
  const w = await world();
  w.hold();
  w.says(NEXT);
  const { inspector, chat } = await inspectorBelow(w);
  w.release();
  for (const x of [chat, inspector]) expect(await waitFor(() => x.v.current()?.id === NEXT && x.v.current().loaded)).toBe(true);
});

test("a lookup that can only guess does not take the session the closed Chat was told of from the panes of the move", async () => {
  const w = await world();
  w.hold();
  w.guesses();
  const { inspector, chat } = await inspectorBelow(w);
  w.release();
  for (const x of [chat, inspector]) {
    expect(await waitFor(() => !x.v.resolving && !x.v.reading)).toBe(true);
    expect([x.v.sessions.map((s) => s.id), x.v.current().loaded, x.v.res.guess]).toEqual([[ID], true, false]);
  }
});

test("a pane on another terminal takes nothing from this one's Chat", async () => {
  const w = await world();
  w.hold();
  H.state.panes.push({ pane: "p9", tab: "B", terminal: null, mod: MOD });
  const other = w.start("p9", { terminal: "m1/t5", debug: true });
  await beat();
  w.turn(other);
  expect(shows(other)).toEqual({ session: null, turns: 0, loaded: false, finding: true });
  w.release();
});
