// bun test: a turn a trim lets go of is held by nothing of the pane that the turn itself keeps
// alive. A WeakMap keyed by the turn whose value names the turn is such a cycle: the engine Herdr
// runs mods in (QuickJS-NG) counts references, so the turn and its rows stay until its cycle
// collector runs, and that waits for the heap to pass 1.5 times what was live after the last
// collection. At the memory guard's budget that line is close to the VM's own limit.
import { expect, test } from "bun:test";
import { BUDGET, windowBytes, windowState } from "../mods/agent-threads/budget.js";
import { H, fixture, heldClock, makeCx, settle, setup, Threads } from "./render-harness.js";

setup();

const MiB = 1024 * 1024;
const PER = 1000;
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turn = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1} about the cart page` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i), in: `bun test test/cart-${i}.test.js` },
  { k: "x", id: `toolu_${i}`, ts: ts(i), f: false, o: `ok ${i}` },
  { k: "t", ts: ts(i), t: `reply ${i + 1}\n\n\`\`\`js\nconst a = ${i};\n\`\`\`\n\nSee ACME-${i}.` },
  { k: "d", ts: ts(i), ms: 1000 },
];
function open(file, props = {}) {
  H.state = {
    terminals: [{ address: "t1", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t1", program: { key: "claude", name: "Claude Code" } }, { pane: "q1", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t1", transcript: file, ...props }, shared: H.state.shared ?? {},
  };
  const v = new Threads();
  const cx = makeCx();
  v.init(H.state.props, cx);
  v.width = 900;
  v.listH = 600;
  return { v, cx };
}
const frames = ({ v, cx }) => heldClock(() => { for (let k = 0; k < 60; k++) { v.render(cx); cx.flush(400); if (!v.rowJob && !v.ledgerJob && !v.staleRows?.length && !(v.shapeLeft > 0)) break; } });
// The extractor's answers for a made-up session of size.n turns of 1,000 bytes each.
function reader(file, n) {
  const size = { n };
  H.extractHook = async (args) => {
    if (args[1] !== file) return null;
    const a = Math.floor(Number(args[2]) / PER);
    const b = Math.min(size.n, Math.floor((Number(args[2]) + Number(args[3])) / PER));
    const lines = [{ k: "file", size: size.n * PER }, { k: "chunk", used: Math.max(0, b - a) * PER }];
    for (let i = a; i < b; i++) lines.push(...turn(i));
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  return size;
}
// Whether a value reaches the turn through what it holds: fields, lists, maps and sets.
function reaches(from, turn) {
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const o = stack.pop();
    if (o === turn) return true;
    if (o === null || typeof o !== "object" || seen.has(o)) continue;
    seen.add(o);
    if (o instanceof Map) stack.push(...o.keys(), ...o.values());
    else if (o instanceof Set) stack.push(...o);
    else stack.push(...Object.values(o));
  }
  return false;
}
// The pane's WeakMaps that keep one of the turns alive for as long as they have it.
const cycles = (v, turns) => Object.keys(v).filter((f) => v[f] instanceof WeakMap && turns.some((t) => v[f].has(t) && reaches(v[f].get(t), t)));

for (const [what, views] of [["a Chat", [{}]], ["a Chat and an Inspector on one session", [{}, { view: "trajectory" }]], ["a Chat and a Pinned pane on one session", [{}, { view: "pinned" }]]]) {
  test(`${what}: a turn a trim let go of is in no cycle the pane keeps`, async () => {
    const file = fixture("--only", "1");
    const size = reader(file, 60);
    const panes = views.map((p) => open(file, p));
    for (const p of panes) await settle(p.v, 4000);
    for (const p of panes) frames(p);
    const s = panes[0].v.current();
    const held = [...s.turns];
    // Another pane of the window leaves no room, so the next chunk trims.
    windowState().panes.add({ gen: null, ref: null, kind: "chat", bytes: BUDGET - windowBytes() - 0.02 * MiB, pane: null, beat: Date.now() });
    size.n += 20;
    for (const p of panes) p.v.read(p.cx);
    for (const p of panes) await settle(p.v, 4000);
    const kept = new Set(s.turns);
    const gone = held.filter((t) => !kept.has(t));
    expect(gone.length).toBeGreaterThan(10);
    for (const p of panes) expect(cycles(p.v, gone)).toEqual([]);
  });
}

for (const [what, leave] of [
  ["read again from the top", (v) => v.restart(v.current(), true)],
  ["left for another transcript", (v, cx) => v.pick({ path: "/tmp/threads-demo/other.jsonl" }, cx)],
]) {
  test(`an Inspector whose session is ${what} keeps none of its turns in a cycle`, async () => {
    const file = fixture("--only", "1");
    reader(file, 30);
    const p = open(file, { view: "trajectory" });
    await settle(p.v, 4000);
    frames(p);
    const held = [...p.v.current().turns];
    // The control: the rows it keeps with each turn do name the turn.
    expect(cycles(p.v, held)).toEqual(["turnLedger"]);
    leave(p.v, p.cx);
    expect(cycles(p.v, held)).toEqual([]);
  });
}

test("an Inspector whose turns were replaced in place keeps none of the old ones in a cycle once its rows are built again", async () => {
  const file = fixture("--only", "1");
  reader(file, 30);
  const p = open(file, { view: "trajectory" });
  await settle(p.v, 4000);
  frames(p);
  const s = p.v.current();
  const held = [...s.turns];
  // As a new session server's copy does (endwin.js renewIn): the same numbers, other objects.
  s.turns.splice(0, held.length, ...held.map((t) => ({ ...t })));
  s.version++;
  frames(p);
  expect(p.v.ledgerJob).toBeNull();
  expect(cycles(p.v, s.turns)).toEqual(["turnLedger"]);
  expect(cycles(p.v, held)).toEqual([]);
});

test("a trim of one session keeps the rows an Inspector has for its other session", async () => {
  const file = fixture("--only", "1");
  reader(file, 30);
  const p = open(file, { view: "trajectory" });
  await settle(p.v, 4000);
  const s = p.v.current();
  const older = { ...s, id: "older", file: "/tmp/threads-demo/older.jsonl", turns: s.turns.map((t) => ({ ...t })) };
  p.v.sessions.unshift(older);
  frames(p);
  const rows = older.turns.map((t) => p.v.turnLedger.get(t));
  expect(rows.every(Boolean)).toBe(true);
  p.v.shiftKeys(1, 5);
  expect(older.turns.every((t, i) => p.v.turnLedger.get(t) === rows[i])).toBe(true);
  expect(s.turns.some((t) => p.v.turnLedger.has(t))).toBe(false);
});
