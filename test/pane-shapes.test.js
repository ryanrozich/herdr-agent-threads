// bun test: each pane keeps its own shapes of a shared session's turns (main.js this.shapes,
// this.pinShapes, this.yous). Panes in one window share one parsed copy (test/share.test.js),
// and each shapes it at its own width and sender rules: kept on the turn, two panes reshaped
// each other's turns on every build, and a closed pane's shapes stayed with the copy. The
// Pinned pane shapes only its pins.
import { test, expect } from "bun:test";
import { fixture, H, makeCx, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const PAD = " xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const turnEvents = (i) => [{ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}${PAD}` }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 }];

// The extractor's answers for a made-up session of n turns, 1,000 bytes each (as in
// test/share.test.js).
function fakeReader(sessions, per = 1000) {
  H.extractHook = async (args) => {
    const n = sessions[args[1]];
    if (n == null) return null;
    const off = Number(args[2]);
    const a = Math.floor(off / per);
    const b = Math.min(n, Math.floor((off + Number(args[3])) / per));
    const lines = [{ k: "file", size: n * per }, { k: "chunk", used: Math.max(0, b - a) * per }];
    for (let i = a; i < b; i++) lines.push(...turnEvents(i));
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
}
// A pane on file, with props (view: "pinned" for the Pinned pane).
function openPane(file, props = {}) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, debug: true, ...props }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  return { v, cx };
}
// Counts v.reshape calls (a shape built, not taken from a memo).
function countReshapes(v) {
  const real = v.reshape;
  const n = { calls: 0 };
  v.reshape = function (...a) { n.calls++; return real.apply(this, a); };
  return n;
}
// A whole build of the pane's rows, as after a change that touches every row.
const rebuild = (p) => { p.v.rowsKey = null; p.v.rows(); };
// What the turn objects carried when shapes were kept on them.
const ON_TURN = ["shapeKey", "shapeMemo", "shapeFast", "shapesKept", "pinShapeKey", "pinShapeMemo", "youMemo"];

test("two panes on one session with other sender rules, at one width and then at two, keep their own shapes: building them in turn reshapes nothing after each one's first build", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 40 });
  const a = openPane(file);
  await settle(a.v);
  const b = openPane(file);
  await settle(b.v);
  const s = a.v.current();
  expect(b.v.current()).toBe(s);
  // Sender rules read once more in one pane than in the other (settings.js parseSenders), at
  // one width: on the turn, each pane's build found the other's shape and made its own again.
  a.v.width = 380;
  b.v.width = 380;
  b.v.sendersVer = a.v.sendersVer + 1;
  rebuild(a);
  rebuild(b);
  const na = countReshapes(a.v);
  const nb = countReshapes(b.v);
  for (let k = 0; k < 3; k++) { rebuild(a); rebuild(b); }
  expect(na.calls).toBe(0);
  expect(nb.calls).toBe(0);
  // And at two widths.
  b.v.width = 560;
  rebuild(b);
  rebuild(a);
  na.calls = 0;
  nb.calls = 0;
  for (let k = 0; k < 3; k++) { rebuild(a); rebuild(b); }
  expect(na.calls).toBe(0);
  expect(nb.calls).toBe(0);
  // Each pane's rows carry its own shape of the turn, at its own width.
  const t = s.turns[10];
  const ra = a.v.baseRows.find((r) => r.kind === "turn" && r.turn === t);
  const rb = b.v.baseRows.find((r) => r.kind === "turn" && r.turn === t);
  expect(ra.shape).toBe(a.v.shapes.get(t).memo);
  expect(rb.shape).toBe(b.v.shapes.get(t).memo);
  expect(ra.shape).not.toBe(rb.shape);
  for (const p of [a, b]) expect(() => p.v.render(p.cx)).not.toThrow();
}, 20000);

test("a pane's shapes go with it: the shared turns carry none, and the pane left on the copy draws on", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 40 });
  const a = openPane(file);
  await settle(a.v);
  const b = openPane(file);
  await settle(b.v);
  const s = a.v.current();
  for (const p of [a, b]) { rebuild(p); p.v.render(p.cx); }
  // Shaped in both panes, and on none of the shared turns.
  for (const t of s.turns) for (const f of ON_TURN) expect(Object.hasOwn(t, f)).toBe(false);
  expect(s.turns.some((t) => a.v.heldShape(t))).toBe(true);
  a.v.close();
  expect(s.turns.length).toBe(40);
  for (const t of s.turns) for (const f of ON_TURN) expect(Object.hasOwn(t, f)).toBe(false);
  rebuild(b);
  expect(() => b.v.render(b.cx)).not.toThrow();
}, 20000);

test("the Pinned pane shapes only its pins: none of the session's other turns, and no full shape for a closed pin", async () => {
  const file = fixture("--only", "1");
  fakeReader({ [file]: 40 });
  const chat = openPane(file);
  await settle(chat.v);
  const pin = openPane(file, { view: "pinned" });
  await settle(pin.v);
  const s = chat.v.current();
  expect(pin.v.current()).toBe(s);
  // No pins yet: nothing shaped, at a width of its own (the Chat's shapes are no use to it).
  pin.v.width = 280;
  const np = countReshapes(pin.v);
  rebuild(pin);
  pin.v.render(pin.cx);
  expect(np.calls).toBe(0);
  expect(s.turns.filter((t) => pin.v.heldShape(t)).length).toBe(0);
  // Two pins: each has its compact shape, and nothing else does.
  expect(pin.v.togglePin("0:5", pin.cx)).toBe(true);
  expect(pin.v.togglePin("0:39", pin.cx)).toBe(true);
  rebuild(pin);
  pin.v.render(pin.cx);
  const pinned = new Set([s.turns[4], s.turns[38]]);
  const held = s.turns.filter((t) => pin.v.heldShape(t));
  expect(held.length).toBeGreaterThan(0);
  for (const t of held) expect(pinned.has(t)).toBe(true);
  for (const t of pinned) {
    expect(pin.v.pinShapes.has(t)).toBe(true);
    expect(pin.v.shapes.has(t)).toBe(false);
  }
  // The Chat's shapes are its own: the Pinned pane's build took none of them.
  rebuild(chat);
  const chatShaped = s.turns.filter((t) => chat.v.shapes.has(t));
  expect(chatShaped.length).toBeGreaterThan(2);
  for (const t of chatShaped) if (!pinned.has(t)) expect(pin.v.heldShape(t)).toBe(false);
}, 20000);
