// bun test: a turn too large for one reply comes in pieces (main.js serverTurn). On a slow link a
// piece can take longer than the 4 s a pane gives its own work: the read waits for a reply then,
// and is not one that stopped (watchRead). Against the server's real code, on a clock that is
// moved on for each piece. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup, fakeMachine, H } from "./render-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { LOCK_STALE, dropRead, droppedOf, takeRead } from "../mods/agent-threads/budget.js";
import { claudeOn, cleanup, endServer, paneOn, secondPane, session, sleep, turnLines } from "./endwin-harness.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);

const real = Date.now;
let ahead = 0;
let clock = null;
afterEach(() => { clock?.mockRestore(); clock = null; ahead = 0; cleanup(); });

// waitFor's own limit is on the clock that moves.
async function waitFor(f) {
  for (const end = performance.now() + 15000; performance.now() < end;) { if (f()) return true; await sleep(20); }
  return Boolean(f());
}
// A Chat on another machine's session, to which two large turns are added.
async function open() {
  clock = spyOn(Date, "now").mockImplementation(() => real() + ahead);
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(3));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  st.max = 65536;
  const more = () => appendFileSync(file, turnLines(4, 5, { reply: () => "z".repeat(600000) }));
  return { st, v, cx, more, s: v.current() };
}
// Each piece takes ms, and the pane's 1 s timer runs meanwhile. at(k) runs while piece k is out.
function slow(v, cx, ms, at = () => {}) {
  const hook = H.rpcHook;
  const n = { pieces: 0 };
  H.rpcHook = async (on, req) => {
    if (req.op !== "turn") return hook(on, req);
    n.pieces++;
    for (let i = 0; i < ms / 1000; i++) { ahead += 1000; v.watchRead(cx); }
    at(n.pieces);
    return hook(on, { ...req, max: 65536 });
  };
  return n;
}

for (const from of ["turns that came since", "the newest page, from a server that was replaced"]) test(`large turns on a slow link are read once, with no stop: ${from}`, async () => {
  const { st, v, cx, more, s } = await open();
  const n = slow(v, cx, 20000);
  if (from !== "turns that came since") st.replace();
  const gen = v.readGen;
  more();
  v.read(cx);
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 5" && !v.reading)).toBe(true);
  expect(n.pieces).toBeGreaterThan(3);
  expect(s.turns.slice(-2).map((t) => t.prompt)).toEqual(["prompt 4", "prompt 5"]);
  expect(s.turns.length + droppedOf(s)).toBe(5);
  // The read asked for here, and at most one more that a push asked for meanwhile.
  expect(v.readGen - gen).toBeLessThanOrEqual(2);
  expect([s.error ?? null, v.readStalls ?? 0, v.readWaiting]).toEqual([null, 0, false]);
});

test("while a piece is out no other pane's read starts, and one starts after the read", async () => {
  const { v, cx, more, s } = await open();
  const b = await secondPane("m1/t4");
  const seen = [];
  // Longer than a turn that is not renewed stands (LOCK_STALE).
  slow(v, cx, LOCK_STALE + 5000, () => { const got = takeRead(b.v.mem, 1); if (got) dropRead(b.v.mem, 1); seen.push(got); });
  more();
  v.read(cx);
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 5" && !v.reading)).toBe(true);
  expect(seen.length).toBeGreaterThan(3);
  expect(seen.some(Boolean)).toBe(false);
  expect(await waitFor(() => { const got = takeRead(b.v.mem, 1); if (got) dropRead(b.v.mem, 1); return got; })).toBe(true);
});

test("a piece that never comes still ends the read, after the time a call to another machine has", async () => {
  const { v, cx, more, s } = await open();
  const hook = H.rpcHook;
  let out = 0;
  H.rpcHook = (on, req) => (req.op === "turn" && !out++ ? new Promise(() => {}) : hook(on, req));
  more();
  v.read(cx);
  expect(await waitFor(() => out === 1)).toBe(true);
  const gen = v.readGen;
  for (let i = 0; i < 120; i++) { ahead += 1000; v.watchRead(cx); }
  expect(v.readGen).toBe(gen);
  for (let i = 0; i < 35; i++) { ahead += 1000; v.watchRead(cx); }
  expect(v.readGen).toBeGreaterThan(gen);
  // Read again from where it was, and whole.
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 5" && !v.reading)).toBe(true);
  expect(s.error ?? null).toBe(null);
});

test("a read cut off once the pieces are here is found after 4 s, as any stop in the pane's own work", async () => {
  const { v, cx, more, s } = await open();
  const turn = v.serverTurn.bind(v);
  let cut = 0;
  // As an interrupt in the middle of the step: the task ends there, with no catch and no finally.
  v.serverTurn = async (...a) => { const t = await turn(...a); return cut++ ? t : new Promise(() => {}); };
  slow(v, cx, 1000);
  more();
  v.read(cx);
  expect(await waitFor(() => cut === 1)).toBe(true);
  const gen = v.readGen;
  expect(v.readWaiting).toBe(false);
  for (let i = 0; i < 6; i++) { ahead += 1000; v.watchRead(cx); }
  expect(v.readGen).toBeGreaterThan(gen);
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 5" && !v.reading)).toBe(true);
});

test("a late piece of a read that was dropped leaves the marks of the read after it alone", async () => {
  const { v, cx, more, s } = await open();
  const hook = H.rpcHook;
  let late = null;
  H.rpcHook = (on, req) => (req.op === "turn" && !late ? new Promise((r) => { late = () => r(hook(on, req)); }) : hook(on, req));
  more();
  v.read(cx);
  expect(await waitFor(() => late != null)).toBe(true);
  for (let i = 0; i < 155; i++) { ahead += 1000; v.watchRead(cx); }
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 5" && !v.reading)).toBe(true);
  // A read that is applying what it got, when the piece comes at last.
  Object.assign(v, { readWaiting: false, readBeat: 1 });
  late();
  await sleep(100);
  expect([v.readWaiting, v.readBeat]).toEqual([false, 1]);
});
