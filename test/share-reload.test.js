// bun test: the shared copy of a session (budget.js holdSession) once a hot reload replaced the
// panes that held it: a copy that left the window's registry holds nothing, and the new panes read
// a copy of their own.
import { expect, test } from "bun:test";
import { holdSession, holdersOf, joinWindow, letSession, releaseOlder, windowState } from "../mods/agent-threads/budget.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { H, fixture, makeCx, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const TURNS = 60;
const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
// The extractor's answers for a made-up session of TURNS turns of 1,000 bytes each; from: the
// offset of every call.
function reader(file) {
  const from = [];
  H.extractHook = async (args) => {
    if (args[1] !== file) return null;
    from.push(Number(args[2]));
    const a = Math.floor(Number(args[2]) / 1000);
    const b = Math.min(TURNS, Math.floor((Number(args[2]) + Number(args[3])) / 1000));
    const lines = [{ k: "file", size: TURNS * 1000 }, { k: "chunk", used: Math.max(0, b - a) * 1000 }];
    for (let i = a; i < b; i++) lines.push({ k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1}` }, { k: "t", ts: ts(i), t: `reply ${i + 1}` }, { k: "d", ts: ts(i), ms: 1000 });
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  return from;
}
async function open(file, props = {}) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: file, ...props }, shared: H.state.shared ?? {},
  };
  const v = unsliced(new Threads());
  v.init(H.state.props, makeCx());
  await settle(v);
  return v;
}

test("the last pane in the registry empties the session as it lets go, whatever copies left the registry without letting go", () => {
  const make = () => newSession("s", "/x/s.jsonl");
  const [gone, last] = [joinWindow({}, "pinned"), joinWindow({}, "chat")];
  const s = holdSession(gone, "s", "/x/s.jsonl", make);
  expect(holdSession(last, "s", "/x/s.jsonl", make)).toBe(s);
  const turns = s.turns;
  turns.push({ n: 1 });
  windowState().panes.delete(gone);
  expect(letSession(last, s)).toBe(true);
  expect(turns.length).toBe(0);
  expect(windowState().shared.size).toBe(0);
});

test("a pane that opens a session held only by copies that left the registry gets a copy of its own", () => {
  const make = () => newSession("s", "/x/s.jsonl");
  const gone = joinWindow({}, "chat");
  const s = holdSession(gone, "s", "/x/s.jsonl", make);
  windowState().panes.delete(gone);
  expect(holdSession(joinWindow({}, "chat"), "s", "/x/s.jsonl", make)).not.toBe(s);
});

test("after a hot reload the new panes read the session from its start into one copy of their own", async () => {
  const file = fixture("--only", "1");
  const from = reader(file);
  const old = [await open(file), await open(file, { view: "pinned" })];
  const was = old[0].current();
  expect(was.turns.length).toBe(TURNS);
  // Both are the older evaluation's copies: the new one lets them go as it starts.
  for (const v of old) v.mem.gen = {};
  releaseOlder();
  expect(windowState().shared.size).toBe(0);
  from.length = 0;
  const now = [await open(file), await open(file, { view: "pinned" })];
  const s = now[0].current();
  expect(s).not.toBe(was);
  expect(now[1].current()).toBe(s);
  expect(holdersOf(s)).toBe(2);
  expect(from[0]).toBe(0);
  expect(s.turns.map((t) => t.prompt)).toEqual(Array.from({ length: TURNS }, (_, i) => `prompt ${i + 1}`));
}, 20000);
