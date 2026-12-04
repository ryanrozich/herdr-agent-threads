// bun test: a pane on a session read through a session server opens at the session's end
// (main.js serverEnd): the newest page first, the turns before it counted and not held, the
// page before loaded when the reader is near it, a tail shown under numbers of its own until
// the real ones come, and the whole pull as before from a server whose hello does not name
// the method or that refuses it.
import { test, expect, afterEach } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { failure, nextToken, parseNext, parseSeq } from "../mods/agent-threads/server/protocol.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const GEN = "fake-0001";

let fakes = [];
let views = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
  delete globalThis.__agentThreadsWindow;
});

// A made-up Claude Code session of n short turns: "prompt 1" answered "reply 1", and so on.
function session(n) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-endpane-")), `${ID}.jsonl`);
  const pad = (i) => String(i).padStart(12, "0");
  const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString();
  const lines = [];
  for (let i = 1; i <= n; i++) {
    lines.push(JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(2 * i), type: "user", message: { role: "user", content: `prompt ${i}` }, uuid: `00000000-0000-4000-9000-${pad(2 * i)}` }));
    lines.push(JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(2 * i + 1), type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `reply ${i}` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${pad(2 * i + 1)}` }));
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(src, join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
}
// A stand-in server on machine `on` that answers turns from the end as server/index.js does,
// made of the fake's whole session. st.methods: what its hello names. st.tail: while above 0,
// the file is "not read whole": the newest st.tail turns go numbered back from -1, with no
// count. st.refuse: every request from the end is an error. st.reqs: every request.
function endServer(on, st = {}) {
  const fake = fakeServers({ gen: GEN });
  fakes.push(fake);
  st.reqs = [];
  st.methods ??= { turns_end: 1 };
  H.rpcHook = async (at, req) => {
    if (at !== on) return null;
    st.reqs.push(req);
    if (req.op === "hello") {
      const h = await fake.answer(req);
      if (h.ok && st.methods) h.ok.methods = st.methods;
      return h;
    }
    if (req.op !== "turns" || req.from !== "end") return fake.answer(req);
    if (st.refuse) return failure(req.id, "bad_request", "from is not a field of turns here");
    const whole = await fake.answer({ id: req.id, op: "turns", v: req.v, file: req.file, harness: req.harness, since: null });
    const all = whole.ok.turns;
    const limit = req.limit ?? 50;
    if (st.tail > 0) {
      const k = Math.min(st.tail, limit, all.length);
      const turns = all.slice(-k).map((w, i) => ({ ...w, n: i - k }));
      return { ...whole, ok: { ...whole.ok, turns, count: null, next: null, loaded: false, from: "end", tail: { at: 1, size: st.size ?? 1000, turns: st.tail, partial: false }, rest: { count: null, size: null, bytes: 1, first: null, last: null } } };
    }
    const last = req.next != null ? parseNext(req.next).n - 1 : all.length;
    const first = Math.max(1, last - limit + 1);
    const version = parseSeq(whole.ok.cursor.seq).version;
    return { ...whole, ok: { ...whole.ok, turns: all.slice(first - 1, last), from: "end", tail: null, next: first > 1 ? nextToken(GEN, version, first) : null, rest: { count: first - 1, size: 0, first: all[0]?.ts ?? null, last: null } } };
  };
  return st;
}
async function waitFor(f, n = 600) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
async function paneOn(address, until = (v) => v.current()?.loaded && !v.reading) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && Boolean(until(v)), 1200);
  return { v, cx };
}
const prompts = (s) => s.turns.map((t) => t.prompt);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `prompt ${a + i}`);
const ends = (st) => st.reqs.filter((r) => r.op === "turns" && r.from === "end");
const pulls = (st) => st.reqs.filter((r) => r.op === "turns" && r.from !== "end");
const note = (v) => v.rows().find((r) => r.key === "tail:0")?.text ?? null;

test("a session of 130 turns opens with its newest 50, the 80 before them counted and not held", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  expect(droppedOf(s)).toBe(80);
  expect(note(v)).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  // One page from the end, then only what changed since its cursor: never the session from its top.
  expect(ends(st).length).toBe(1);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
}, 60000);

test("the page before loads when the reader is near the oldest turn held, and the reader's turn keeps its place", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // Following the newest turn, with the view's top far from the oldest turn held: nothing asked.
  v.topKey = "0:40";
  v.olderCheck(cx);
  expect(ends(st).length).toBe(1);
  // The reader moves up to the third turn held (turn 83 of the session).
  v.follow = false;
  v.sel = "0:3";
  v.topKey = "0:2";
  const turn = s.turns[2];
  v.olderCheck(cx);
  expect(await waitFor(() => s.turns.length === 100 && !v.olderBusy)).toBe(true);
  expect(prompts(s)).toEqual(range(31, 130));
  expect(droppedOf(s)).toBe(30);
  expect(v.sel).toBe("0:53");
  expect(s.turns[52]).toBe(turn);
  expect(turn.n).toBe(53);
  expect(note(v)).toBe("Showing the newest 100 of 130 turns. Older turns load as you scroll up");
  // On to turn 1: the session is whole, with no note and nothing more to ask for.
  for (let i = 0; i < 4 && droppedOf(s) > 0; i++) {
    v.topKey = "0:1";
    v.olderCheck(cx);
    await waitFor(() => !v.olderBusy);
  }
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  expect(s.endWin).toBeUndefined();
  expect(note(v)).toBe(null);
  expect(v.sel).toBe("0:83");
  const asked = ends(st).length;
  v.topKey = "0:1";
  v.olderCheck(cx);
  expect(ends(st).length).toBe(asked);
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
}, 60000);

test("a file the server has not read whole shows its tail under numbers of its own, then the real ones", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { tail: 12 });
  const { v } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(prompts(s)).toEqual(range(119, 130));
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(droppedOf(s)).toBe(0);
  expect(note(v)).toBe("Showing the newest 12 turns while the rest of this session is read");
  // The reader selects the tail's fifth turn (turn 123) before the count is known.
  v.follow = false;
  v.sel = "0:5";
  // It asks again with the tail's size, and takes nothing from its top meanwhile.
  expect(await waitFor(() => ends(st).some((r) => r.after === 1000))).toBe(true);
  expect(pulls(st)).toEqual([]);
  // The server has read the file: the page comes with the session's numbers.
  st.tail = 0;
  expect(await waitFor(() => !s.endTail && s.loaded && !v.reading)).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(droppedOf(s)).toBe(80);
  expect(v.sel).toBe("0:43");
  expect(s.turns[42].prompt).toBe("prompt 123");
  expect(note(v)).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  expect(pulls(st).every((r) => r.since != null)).toBe(true);
}, 60000);

test("a server whose hello does not name the method is asked for the whole session, as before", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { methods: { turns_end: 2 } });
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(ends(st)).toEqual([]);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  expect(note(v)).toBe(null);
}, 60000);

test("a server that refuses the request from the end is asked for the whole session, and not from the end again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  const st = endServer("m1", { refuse: true });
  const { v } = await paneOn("m1/t4");
  const s = v.current();
  expect(ends(st).length).toBe(1);
  expect(s.loaded).toBe(true);
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  expect(note(v)).toBe(null);
}, 60000);
