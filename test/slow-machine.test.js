// bun test: a machine that is slow to answer holds up its own panes and no other. A window puts one
// reply at a time into its sessions, but asks several machines at once, FAR_READS calls on each: the
// Herdr core there refuses the 17th program, and each session followed is one of the 16 all the
// time. Against the server's real code, with made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAR_READS, QUEUE_STALE, REOPEN_STALL, dropCall, dropRead, joinWindow, leaveWindow, takeCall, takeRead } from "../mods/agent-threads/budget.js";
import { slug } from "../mods/agent-threads/session.js";
import { setup, fakeMachine, localMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { CWD, cleanup as endCleanup, endServer, session, turnLines } from "./endwin-harness.js";
import { cleanup, localPane, onServer, settingsFile, sleep, turnText, waitFor } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);
const panes = [];
afterEach(async () => { for (const v of panes.splice(0)) v.close(); await cleanup(); endCleanup(); });

// n panes, each on a session of its own on machine on, whose core runs 16 programs at once. The
// turns requests take what gate gives.
async function machine(on, n, before = null) {
  const m = fakeMachine(on);
  endServer(on);
  const own = H.rpcHook;
  const at = { now: 0, refused: 0, turns: 0, most: 0, gate: null, panes: [], files: [] };
  H.rpcHook = async (o, req) => {
    if (o !== on) return before ? before(o, req) : null;
    if (at.now >= 16) { at.refused++; throw new Error("16 execs are running already"); }
    const asks = req.op === "turns";
    at.now++;
    if (asks) at.most = Math.max(at.most, ++at.turns);
    try { if (asks) await at.gate; return await own(o, req); } finally { at.now--; if (asks) at.turns--; }
  };
  mkdirSync(join(m.root, ".claude/projects", slug(CWD)), { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  for (let i = 0; i < n; i++) {
    const pid = 99999900 + i;
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`;
    const file = join(m.root, ".claude/projects", slug(CWD), `${id}.jsonl`);
    copyFileSync(session(3, { id }), file);
    writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: CWD }));
    const address = `${on}/t${i}`;
    H.state.terminals.push({ address, status: "idle", name: "claude" });
    H.state.panes.push({ pane: `a-${on}-${i}`, tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: `p-${on}-${i}`, tab: "A", terminal: null, mod: "agent-threads" });
    H.hcBy = { ...H.hcBy, [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd: CWD }, cwd: CWD }) };
    const v = unsliced(new Threads());
    panes.push(v);
    const cx = makeCx();
    cx.sleepHook = (ms) => new Promise((r) => setTimeout(r, ms));
    H.state.props = { terminal: address, debug: true };
    v.init(H.state.props, cx);
    expect(await waitFor(() => v.current()?.loaded && !v.reading && !v.resolving, 30000)).toBe(true);
    at.panes.push({ v, cx });
    at.files.push(file);
  }
  return at;
}
// Holds a machine's turns requests until the function it gives is called.
const hold = (at) => { let go; at.gate = new Promise((r) => { go = () => { at.gate = null; r(); }; }); return go; };

test("a pane on this computer shows a new turn while a read of another machine is out", async () => {
  localMachine();
  settingsFile({ serverLocal: true });
  const file = fixture("--only", "3");
  const { v } = localPane(file, (_v, cx) => { cx.sleepHook = (ms) => new Promise((r) => setTimeout(r, ms)); });
  expect(await waitFor(() => onServer(v), 30000)).toBe(true);
  const far = await machine("m1", 1, H.rpcHook);
  const go = hold(far);
  const [{ v: slow, cx }] = far.panes;
  slow.read(cx);
  expect(await waitFor(() => far.turns === 1, 5000)).toBe(true);
  const n = v.current().turns.length;
  appendFileSync(file, turnText(1));
  expect(await waitFor(() => v.current().turns.length === n + 1, 10000)).toBe(true);
  expect([far.turns, slow.reading]).toEqual([1, true]);
  go();
  expect(await waitFor(() => !slow.reading, 10000)).toBe(true);
});

test("ten panes on one machine that read at once ask four at a time, none is refused, and each gets its turns", async () => {
  const at = await machine("m1", 10);
  at.most = 0;
  const go = hold(at);
  for (const f of at.files) appendFileSync(f, turnLines(4, 4));
  for (const { v, cx } of at.panes) v.read(cx);
  expect(await waitFor(() => at.turns === FAR_READS, 5000)).toBe(true);
  await sleep(200);
  expect(at.turns).toBe(FAR_READS);
  go();
  expect(await waitFor(() => at.panes.every(({ v }) => !v.reading && v.current().turns.at(-1).prompt === "prompt 4"), 20000)).toBe(true);
  expect([at.most, at.refused, at.panes.filter(({ v }) => v.current().error).length]).toEqual([FAR_READS, 0, 0]);
});

test("a reply that is here waits until another pane's turn is over", async () => {
  const at = await machine("m1", 2);
  const [a, b] = at.panes;
  expect(takeRead(b.v.mem, "other")).toBe(true);
  appendFileSync(at.files[0], turnLines(4, 4));
  a.v.read(a.cx);
  await sleep(300);
  expect([at.turns, a.v.reading, a.v.current().turns.length]).toEqual([0, true, 3]);
  dropRead(b.v.mem, "other");
  expect(await waitFor(() => !a.v.reading, 5000)).toBe(true);
  expect(a.v.current().turns.length).toBe(4);
});

test("a machine's calls: four at once, on this computer too, until each has ended", () => {
  const views = Array.from({ length: 6 }, () => ({}));
  const es = views.map((v) => joinWindow(v, "chat"));
  try {
    let out1 = null;
    for (const on of ["m1", null]) {
      // Two of one pane, whose first read was replaced, are two.
      const out = [es[0], es[0], es[1], es[2]].map((e) => takeCall(on, e, 0));
      out1 ??= out;
      expect(out.map(Boolean)).toEqual([true, true, true, true]);
      expect(takeCall(on, es[3], 10)).toBe(null);
      dropCall(out[0]);
      dropCall(out[0]);
      expect([takeCall(on, es[3], 20), takeCall(on, es[4], 20)].map(Boolean)).toEqual([true, false]);
    }
    // Another machine has its own.
    expect(Boolean(takeCall("m2", es[5], 30))).toBe(true);
    // A pane that left. The one that waits longest is next, and one that asks no more is not waited for.
    leaveWindow(es[1]);
    expect([takeCall("m1", es[5], 40), takeCall("m1", es[4], 40), takeCall("m1", es[5], 50)].map(Boolean)).toEqual([false, true, false]);
    dropCall(out1[1]);
    expect([takeCall("m1", es[3], 60), takeCall("m1", es[3], 51 + QUEUE_STALE)].map(Boolean)).toEqual([false, true]);
    // A call older than any can be.
    expect(Boolean(takeCall("m1", es[5], REOPEN_STALL + 51 + QUEUE_STALE))).toBe(true);
    // One outside the window's panes is not held up.
    expect(Boolean(takeCall(null, {}, 50))).toBe(true);
  } finally { for (const e of es) leaveWindow(e); }
});
