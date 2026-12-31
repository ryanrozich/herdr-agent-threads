// The question about a session's agents (agentsview.js) on another machine. A pane asks it by itself
// for every session, so a machine that gives it no reply keeps its session server for all else: the
// reads of the session find out whether it is gone (rpcOn). The server is test/server-route.js's.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { slug } from "../mods/agent-threads/session.js";
import { newWindow } from "./local-harness.js";
import { fakeMachine, fixture, frame, H, makeCx, setup, Threads, unsliced } from "./render-harness.js";
import { fakeServers } from "./server-route.js";

setup();

const ID = "00000000-0000-4000-8000-000000000624";
const CWD = "/w/shop";
const PID = 99999993;
const list = { count: 1, now: 1000, more: 0, runs: [], agents: [{ id: "a1", name: "Map the checkout", kind: "subagent", state: "done", at: 900, last: "Mapped." }] };

let made = [];
afterEach(() => { for (const x of made) x.close(); made = []; });
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// A pane on a session of machine m1. answer: what m1's server says to a question about agents.
async function pane(answer) {
  // Not the machine as the test before left it.
  newWindow();
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const fake = fakeServers();
  const hook = fake.hook("m1");
  const asked = [];
  const on = { answer };
  H.rpcHook = async (at, req) => {
    // What the server can do, as the real one says it.
    if (req?.op === "hello") { const r = await hook(at, req); if (r?.ok) r.ok.capabilities = capabilities(); return r; }
    if (req?.op !== "agents") return hook(at, req);
    asked.push(req);
    return on.answer(req);
  };
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  made.push(v, fake);
  v.waitMs = 300;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.prefsLoaded && v.current()?.loaded && !v.reading);
  expect([v.current()?.srv, v.agentsIo(v.current()).caps?.agents?.rev > 0]).toEqual([true, true]);
  return { v, cx, on, asked, server: () => v.agentsIo(v.current()).caps != null };
}

test("a question about agents without a reply leaves the machine's server on, and is asked again after the longest wait", async () => {
  const p = await pane(() => ({ code: 1, stdout: "", stderr: "no reply\n" }));
  const { v, cx, on, asked } = p;
  v.agentsTick(cx);
  expect(await waitFor(() => v.agv && !v.agv.busy)).toBe(true);
  expect([asked.length > 0, v.agv.err, p.server()]).toEqual([true, "The agents could not be read", true]);
  const n = asked.length;
  const real = Date.now;
  const later = (ms) => { const t = v.agv.at + ms; Date.now = () => t; try { v.agentsTick(cx); } finally { Date.now = real; } };
  on.answer = (req) => ({ id: req.id, v: req.v, ok: list });
  later(29000);
  await new Promise((r) => setTimeout(r, 100));
  expect(asked.length).toBe(n);
  later(30000);
  expect(await waitFor(() => v.agv.all)).toBe(true);
  expect([v.agv.err, p.server()]).toEqual([null, true]);
  expect(frame(v, cx).filter(([k, x]) => k === "child" && typeof x === "string").map(([, x]) => x)).toContain("1 agent");
});

test("one that cannot run at all does not have the machine looked at anew", async () => {
  const p = await pane(() => { throw new Error("hc exec: timed out after 30 s"); });
  const { v, cx, asked } = p;
  const machines = () => [...globalThis.__agentThreadsWindow.machines.values()].filter((m) => m.m).map((m) => m.m);
  const was = machines();
  v.agentsTick(cx);
  expect(await waitFor(() => v.agv && !v.agv.busy)).toBe(true);
  expect([asked.length > 0, v.agv.err, p.server(), was.length]).toEqual([true, "The agents could not be read", true, 1]);
  expect(machines()[0]).toBe(was[0]);
});

test("while the machine's server is off, nothing about agents is asked of it, and what is known stays", async () => {
  const p = await pane((req) => ({ id: req.id, v: req.v, ok: list }));
  const { v, cx, asked } = p;
  v.agentsTick(cx);
  expect(await waitFor(() => v.agv?.all)).toBe(true);
  const { all } = v.agv;
  const n = asked.length;
  // As the reads of the session leave it (rpcOn).
  for (const m of globalThis.__agentThreadsWindow.machines.values()) if (m.m) m.m.server = false;
  expect(p.server()).toBe(false);
  v.agv.at = 0;
  v.agentsTick(cx);
  await new Promise((r) => setTimeout(r, 100));
  expect([asked.length, v.agv.all === all]).toEqual([n, true]);
});

test("a visit in a pane whose session is found by its terminal: the lookup begun before the session was back is not taken", async () => {
  const p = await pane((req) => ({ id: req.id, v: req.v, ok: list }));
  const { v, cx } = p;
  v.agentsTick(cx);
  expect(await waitFor(() => v.agv?.all)).toBe(true);
  const was = v.current();
  const { prompt } = was.turns.at(-1);
  expect([v.pinned ?? null, v.res.via === "picked"]).toEqual([null, false]);
  v.agentsToggle(cx);
  v.agentOpen("a1", cx);
  expect(await waitFor(() => !v.resolving && !v.reading && v.current()?.loaded && v.current().file.endsWith("/agent-a1.jsonl"))).toBe(true);
  const { adopt } = v;
  let taken = 0;
  v.adopt = function (...x) { taken++; return adopt.apply(this, x); };
  v.agentBack(cx);
  expect([v.current() === was, v.pinned ?? null]).toEqual([true, null]);
  expect(await waitFor(() => !v.resolving)).toBe(true);
  expect([taken, v.current() === was, v.current().turns.at(-1).prompt, v.res.kind]).toEqual([1, true, prompt, "found"]);
});

// Each question is a process on the other machine, so what a minute costs there is kept here.
test("a minute on another machine: four questions, also while the session and an agent write, and no more than one in 2 s with the list open", async () => {
  // An agent at work, which wrote just now.
  const busy = () => ({ ...list, now: Date.now(), agents: [{ ...list.agents[0], state: "open", at: Date.now() }] });
  const p = await pane((req) => ({ id: req.id, v: req.v, ok: busy() }));
  const { v, cx, asked } = p;
  const real = Date.now;
  let t = real();
  // The pane's clock for a minute, each question answered before the next second.
  const minute = async (each = () => {}) => {
    const n = asked.length;
    for (let i = 0; i < 60; i++) {
      t += 1000;
      Date.now = () => t;
      each();
      v.agentsTick(cx);
      for (let k = 0; k < 200 && v.agv.busy; k++) await new Promise((r) => setTimeout(r, 2));
    }
    return asked.length - n;
  };
  try {
    await minute();
    expect(await minute()).toBe(4);
    expect(await minute(() => { v.current().version = (v.current().version ?? 0) + 1; })).toBe(4);
    v.agentsToggle(cx);
    H.state.shared["threads.agentsByTerminal"][v.terminal].at = t + 1e9;
    v.agv.at = 0;
    const open = await minute();
    expect(open).toBeGreaterThan(20);
    expect(open).toBeLessThanOrEqual(30);
  } finally { Date.now = real; }
});
