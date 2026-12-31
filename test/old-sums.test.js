// bun test: the status line of an OpenCode session held in part, read through the session server,
// keeps the tool calls and tokens of the whole session while turns before the ones held come again
// (oldsums.js). The server is the real one on a real database, in this process. The pane finds the
// session by the record of a Claude Code one, and its requests are sent for the OpenCode one.
// Made-up sessions only.
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutHead, droppedOf, freshSums, measure, sumsBefore } from "../mods/agent-threads/budget.js";
import { apply, newSession, sumsStats, turnSums } from "../mods/agent-threads/core/turns.js";
import { askSums, checkSums, sumsDue, sumsMoved } from "../mods/agent-threads/oldsums.js";
import { fromWire } from "../mods/agent-threads/server/protocol.js";
import { claudeOn, cleanup, ends, endServer, idle, paneOn, secondPane, session, waitFor } from "./endwin-harness.js";
import { fakeMachine, frame, H, setup } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
afterEach(cleanup);
const SID = "ses_000000000000000000000001";
const T0 = Date.UTC(2026, 10, 2);
// Prompt 5 runs and the ones after it wait. step(k): the running turn's step k ends, with 1,000
// tokens and one more call. end(k): its last step does. ask(k): one more prompt waits.
function openCode(n) {
  const path = join(mkdtempSync(join(tmpdir(), "threads-old-sums-")), "opencode.db");
  const db = new Database(path);
  // The server reads the file at the same time.
  db.run("pragma busy_timeout = 5000");
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/w/shop', 'Made up', 1000, 9000, null)", [SID]);
  let parts = 0;
  const put = (id, d, t) => db.run("insert or replace into message values (?,?,?,?)", [id, SID, T0 + t, JSON.stringify(d)]);
  const part = (id, d) => db.run("insert into part values (?,?,?,?)", [`p${String(++parts).padStart(5, "0")}`, id, SID, JSON.stringify(d)]);
  const said = (id, k, t, finish, tok) => put(id, { role: "assistant", parentID: `u${k}`, modelID: "stub", ...(finish ? { finish } : {}), tokens: { input: tok, output: 0, reasoning: 0, total: tok, cache: { read: 0, write: 0 } }, time: { created: T0 + t, ...(finish ? { completed: T0 + t + 5 } : {}) } }, t);
  const ask = (k) => { put(`u${k}`, { role: "user" }, k * 10000); part(`u${k}`, { type: "text", text: `prompt ${k} ${"x".repeat(3000)}` }); };
  const step = (k) => { said(`a5-${k}`, 5, 50000 + k * 10, "tool-calls", 1000); part(`a5-${k}`, { type: "tool", tool: "bash", callID: `c${k}` }); };
  // A call of step 1, by its state.
  const call = (id, status) => db.run("insert or replace into part values (?,?,?,?)", [`q${id}`, "a5-1", SID, JSON.stringify({ type: "tool", tool: "bash", callID: id, state: { status, input: { command: "ls" } } })]);
  const end = (k) => { said(`a5-${k}`, 5, 50000 + k * 10, "stop", 1000); part(`a5-${k}`, { type: "text", text: "done" }); };
  for (let k = 1; k <= n; k++) {
    ask(k);
    if (k < 5) { said(`a${k}`, k, k * 10000 + 10, "stop", 100); part(`a${k}`, { type: "text", text: "ok" }); }
    if (k === 5) step(1);
  }
  return { path, ask, step, end, call };
}
// A pane on 30 turns, whose long prompts do not all fit the server's page: turn 5 is not held.
// The server reads 40 prompts past the last finished turn at most (opencode.sh).
async function open(st = {}) {
  const n = 30;
  st.max = 65536;
  const oc = openCode(n);
  const m = fakeMachine("m1");
  claudeOn(m, session(1));
  endServer("m1", st);
  const hook = H.rpcHook;
  const real = (req) => (req.file ? { ...req, harness: "opencode", file: `${oc.path}#${SID}`, db: oc.path, oid: SID } : req);
  H.rpcHook = async (on, req) => {
    // The count of hidden turns asks the same page, with the sender rules (endwin.js countOlder).
    if (!req.summary || req.senders) return hook(on, real(req));
    st.open = (st.open ?? 0) + 1;
    try { return (await st.on?.(req)) ?? await hook(on, real(req)); } finally { st.open--; }
  };
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  const cut = droppedOf(s);
  expect(cut).toBeGreaterThan(5);
  expect(cut + s.turns.length).toBe(n);
  // No older page comes by itself: only the question brings sums.
  const opts = v.endOpts.bind(v);
  v.endOpts = (x) => ({ ...opts(x), room: false });
  s.file = `${join(m.root, "opencode.db")}#${SID}`;
  const says = () => { const { turns, tools, tokens } = v.statusStats(); return [turns, tools, tokens]; };
  const truth = async () => {
    const r = JSON.parse(await st.srv.handle({ id: 1, v: 1, op: "turns", ...real({ file: "x" }), since: null, wait_ms: 15000 })).ok;
    const c = sumsStats(turnSums(r.turns.map(fromWire)));
    return [r.count, c.tools, c.tokens];
  };
  let have = n;
  // The pane draws, and what the draw asks is answered.
  const drawn = async () => {
    const asked = () => st.reqs.length + (st.open ?? 0);
    for (let k = 0; k < 3; k++) {
      v.olderCheck(cx);
      let was = -1;
      await waitFor(() => { const now = asked(); const still = now === was && !st.open; was = now; return still; });
    }
  };
  // One more prompt waits, and the pane reads.
  const grow = async () => {
    oc.ask(++have);
    v.read(cx);
    expect(await waitFor(() => idle(v) && droppedOf(s) + s.turns.length === have)).toBe(true);
    await drawn();
  };
  return { oc, st, v, cx, s, cut, says, truth, grow, drawn };
}
const sumsAsked = (st) => ends(st).filter((r) => r.summary && !r.senders);

test("the figures stay while turns before the ones held come again unchanged", async () => {
  const { st, cut, says, truth, grow } = await open();
  expect(says()).toEqual([30, 1, 1400]);
  await grow();
  expect(says()).toEqual([31, 1, 1400]);
  expect(says()).toEqual(await truth());
  // One small request: a summary of one turn.
  expect(sumsAsked(st).map((q) => [q.before, q.limit])).toEqual([[cut + 2, 1]]);
});

test("a step of the running turn before the ones held is in the figures after the read", async () => {
  const { oc, says, truth, grow } = await open();
  for (let k = 2; k <= 4; k++) {
    oc.step(k);
    await grow();
    expect(says()).toEqual([29 + k, k, 400 + 1000 * k]);
    expect(says()).toEqual(await truth());
  }
});

test("the read ends without waiting for the sums, and the figures stand until they come", async () => {
  let go;
  const gate = new Promise((r) => { go = r; });
  const { oc, st, v, cx, s, cut, says, drawn } = await open({ on: async () => { await gate; return null; } });
  oc.step(2);
  oc.ask(31);
  v.read(cx);
  expect(await waitFor(() => idle(v) && cut + s.turns.length === 31)).toBe(true);
  v.olderCheck(cx);
  expect(await waitFor(() => st.open === 1)).toBe(true);
  for (let i = 0; i < 5; i++) { v.olderCheck(cx); expect(says()).toEqual([31, 1, 1400]); await Bun.sleep(20); }
  expect(st.open).toBe(1);
  go();
  await drawn();
  expect(says()).toEqual([31, 2, 2400]);
});

test("a draw asks for the sums, with no timer", async () => {
  const { oc, v, cx, s, cut, says } = await open();
  oc.step(2);
  oc.ask(31);
  v.read(cx);
  expect(await waitFor(() => idle(v) && cut + s.turns.length === 31 && v.olderNow())).toBe(true);
  frame(v, cx);
  expect(await waitFor(() => { cx.flush(0); return says()[1] === 2; })).toBe(true);
  expect(v.olderNow()).toBe(false);
});

test("the answer has the other panes on the session draw too", async () => {
  let answer;
  const gate = new Promise((go) => { answer = go; });
  const { oc, st, v, cx, s, cut, says } = await open({ on: async () => { await gate; return null; } });
  const b = await secondPane("m1/t4");
  expect(b.v.current()).toBe(s);
  oc.step(2);
  oc.ask(31);
  v.read(cx);
  expect(await waitFor(() => idle(v) && cut + s.turns.length === 31)).toBe(true);
  v.olderCheck(cx);
  expect(await waitFor(() => st.open === 1)).toBe(true);
  // The other pane drew after the read, with the figures of before.
  b.v.shareDue = false;
  expect(says()[1]).toBe(1);
  answer();
  expect(await waitFor(() => says()[1] === 2 && !st.open)).toBe(true);
  expect(await waitFor(() => b.v.shareDue)).toBe(true);
});

// Asking makes the server look at the database too. If that alone made the waiting turns new, the
// pane would be sent them, ask again, and so on.
test("with nothing new, no turn comes again and nothing is asked again", async () => {
  const { oc, st, v, cx, says, grow, drawn } = await open();
  oc.step(2);
  await grow();
  await drawn();
  const n = sumsAsked(st).length;
  for (let i = 0; i < 5; i++) { v.read(cx); await waitFor(() => idle(v)); await drawn(); }
  expect(sumsAsked(st).length).toBe(n);
  expect(says()).toEqual([31, 2, 2400]);
});

test("the server sends a running turn and the ones waiting only when one of them changed, and wakes no follow", async () => {
  const { oc, st } = await open();
  const ask = async (f) => JSON.parse(await st.srv.handle({ id: 1, v: 1, harness: "opencode", file: `${oc.path}#${SID}`, db: oc.path, oid: SID, ...f })).ok;
  const pull = (since) => ask({ op: "turns", since, wait_ms: 15000 });
  const a = await pull((await pull(null)).cursor);
  expect(a.turns).toEqual([]);
  expect((await ask({ op: "follow", cursor: a.cursor, wait_ms: 300 })).woke).toBe("timeout");
  oc.step(2);
  const b = await pull(a.cursor);
  const five = (x) => x.turns.find((t) => t.n === 5);
  expect(five(b).tools).toBe(2);
  // A turn that ends and a prompt that comes are read as before.
  oc.end(3);
  oc.ask(31);
  const c = await pull(b.cursor);
  expect([c.count, five(c).tools, Boolean(five(c).done)]).toEqual([31, 2, true]);
  // The waiting ones once more, from the turn that ended.
  expect((await pull((await pull(c.cursor)).cursor)).turns).toEqual([]);
});

test("a call that ends while another one of its message runs is a change, for its result", async () => {
  const { oc, st } = await open();
  const pull = async (since) => JSON.parse(await st.srv.handle({ id: 1, v: 1, op: "turns", harness: "opencode", file: `${oc.path}#${SID}`, db: oc.path, oid: SID, since, wait_ms: 15000 })).ok;
  oc.call("x1", "running");
  oc.call("x2", "running");
  const a = await pull((await pull(null)).cursor);
  expect(a.turns).toEqual([]);
  oc.call("x1", "completed");
  expect((await pull(a.cursor)).turns.some((t) => t.n === 5)).toBe(true);
});

test("without an answer the figures are left out, and the next read brings them back", async () => {
  const { oc, st, says, grow } = await open();
  oc.step(2);
  st.on = () => { throw new Error("a made-up failure"); };
  await grow();
  expect(says()).toEqual([31, 0, null]);
  st.on = null;
  await grow();
  expect(says()).toEqual([32, 2, 2400]);
});

test("an answer from before the read leaves the figures out", async () => {
  let old = null;
  let sent = 0;
  const { oc, st, cut, says, grow, truth } = await open({ on: async (req) => { if (!req.summary || !old) return null; sent++; return old; } });
  // The very answer to come, made now.
  old = JSON.parse(await st.srv.handle({ id: 1, v: 1, op: "turns", file: `${oc.path}#${SID}`, harness: "opencode", db: oc.path, oid: SID, from: "end", before: cut + 2, limit: 1, summary: true, wait_ms: 15000 }));
  expect(old.ok.rest.sums.tools).toBe(1);
  oc.step(2);
  await truth();
  await grow();
  expect(sent).toBeGreaterThan(0);
  expect(says()).toEqual([31, 0, null]);
});

test("a server that gives no sums is not asked for them", async () => {
  const { st, says, grow } = await open({ rev: 4 });
  await grow();
  expect(sumsAsked(st)).toEqual([]);
  expect(says()).toEqual([31, 0, null]);
});

test("a trim while the sums are asked for: they are asked for again, for the turns then gone", async () => {
  let trim = null;
  const { oc, st, v, s, cut, says, grow } = await open({ on: async (req) => { if (req.summary && trim) { const f = trim; trim = null; f(); } return null; } });
  oc.step(2);
  trim = () => { cutHead(s, 5); v.trimmedAll(s, 5); };
  await grow();
  expect(droppedOf(s)).toBe(cut + 5);
  expect(sumsAsked(st).slice(0, 2).map((r) => r.before)).toEqual([cut + 2, cut + 7]);
  expect(sumsBefore(s).tools).toBe(2);
  expect(says()).toEqual([31, 2, 2400]);
});

// ---- the question itself ----
// A session of 6 turns with a call each, the first 3 let go of.
const held = (file = "/made/up/opencode.db#ses_1") => {
  const s = newSession("made-up", file);
  for (let i = 0; i < 6; i++) for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "u", id: `c${i}`, n: "Read" }]) apply(s, { ...e, ts: new Date(T0 + i * 1000).toISOString() });
  measure(s);
  cutHead(s, 3);
  Object.assign(s, { cursor, srv: true });
  return s;
};
const cursor = { head: "h", seq: "g1.7" };
const rest = { count: 3, sums: { tools: 9, input: 1, output: 0, cacheRead: 0, cacheWrite: 0, any: true } };
const io = (reply, over = {}) => { const x = { caps: { turns: { rev: 5 } }, asked: 0, live: () => true, ask: async () => { x.asked++; return reply; }, ...over }; return x; };

for (const [name, seq, head, tools] of [
  ["the session's own state", "g1.7", "h", 9],
  ["a later state", "g1.8", "h", 9],
  ["a state before the session's", "g1.6", "h", null],
  ["another server", "g2.8", "h", null],
  ["another file", "g1.8", "k", null],
]) {
  test(`an answer from ${name} ${tools ? "gives the figures" : "leaves them out"}`, async () => {
    const s = held();
    await askSums(s, io({ cursor: { head, seq }, rest }));
    expect(sumsBefore(s)?.tools ?? null).toBe(tools);
  });
}

test("an answer from before the session's state is asked for again at once", async () => {
  const s = held();
  const x = io(null);
  const seqs = ["g1.6", "g1.7"];
  x.ask = async () => ({ cursor: { head: "h", seq: seqs.shift() }, rest });
  await askSums(s, x);
  expect([seqs.length, sumsBefore(s).tools]).toEqual([0, 9]);
});

test("an answer that ends once the pane reads the session by itself leaves its own sums be", async () => {
  for (const reply of [null, { cursor, rest }]) {
    const s = held();
    await askSums(s, io(null, { ask: async () => { s.srv = false; return reply; } }));
    expect(sumsBefore(s).tools).toBe(3);
  }
});

// A pane's part: its draws ask, and run what they start.
const pane = (x) => { const p = { asks: [], drawn: 0, endIo: () => x, forgotten: false, resting: false, told: 0, tellSharers() { p.told++; } }; const cx = { spawn: (f) => { p.asks.push(f(cx)); }, notify() { p.drawn++; } }; return { p, cx }; };

test("only a turn that came asks, once at a time, and only in OpenCode", async () => {
  const s = held();
  const x = io({ cursor, rest });
  const { p, cx } = pane(x);
  checkSums(s, p, cx);
  expect([p.asks.length, sumsBefore(s).tools]).toEqual([0, 3]);
  sumsMoved(s);
  checkSums(s, p, cx);
  // Another such turn while the question is out: asked again once the answer is in.
  sumsMoved(s);
  checkSums(s, p, cx);
  expect(p.asks.length).toBe(1);
  await p.asks[0];
  checkSums(s, p, cx);
  await p.asks[1];
  checkSums(s, p, cx);
  expect([p.asks.length, x.asked, p.drawn, sumsBefore(s).tools]).toEqual([2, 2, 2, 9]);
  const c = held("/made/up/a.jsonl");
  sumsMoved(c);
  checkSums(c, p, cx);
  expect(p.asks.length).toBe(2);
});

test("a pane that closed while it asked leaves the question to another one", async () => {
  const s = held();
  sumsMoved(s);
  const a = pane(io({ cursor, rest }, { live: () => false }));
  checkSums(s, a.p, a.cx);
  await a.p.asks[0];
  expect(sumsBefore(s).tools).toBe(3);
  const b = pane(io({ cursor, rest }));
  checkSums(s, b.p, b.cx);
  await b.p.asks[0];
  expect(sumsBefore(s).tools).toBe(9);
});

const never = () => pane(io(null, { ask: () => new Promise(() => {}) }));
const later = (ms, f) => { const was = Date.now; Date.now = () => was() + ms; try { f(); } finally { Date.now = was; } };

test("a slow question leaves the figures out, once and with a draw, until something brings them", () => {
  const s = held();
  const a = never();
  sumsMoved(s);
  checkSums(s, a.p, a.cx);
  checkSums(s, a.p, a.cx);
  expect([a.p.drawn, sumsBefore(s).tools]).toEqual([0, 3]);
  later(6000, () => checkSums(s, a.p, a.cx));
  expect([a.p.drawn, a.p.told, sumsBefore(s)]).toEqual([1, 1, null]);
  // A page of older turns brought them.
  freshSums(s, rest.sums);
  later(7000, () => checkSums(s, a.p, a.cx));
  expect([a.p.asks.length, a.p.drawn, sumsBefore(s).tools]).toEqual([1, 1, 9]);
});

test("a question whose pane closed without an end is asked by another pane, though no turn came since", async () => {
  const s = held();
  const a = never();
  sumsMoved(s);
  checkSums(s, a.p, a.cx);
  const b = pane(io({ cursor, rest }));
  checkSums(s, b.p, b.cx);
  expect([sumsDue(s), b.p.asks.length]).toEqual([false, 0]);
  a.p.forgotten = true;
  expect(sumsDue(s)).toBe(true);
  checkSums(s, b.p, b.cx);
  await b.p.asks[0];
  expect([sumsDue(s), b.p.asks.length, sumsBefore(s).tools]).toEqual([false, 1, 9]);
});

test("a question lost on the way is asked again after its time, and its late end leaves the newer one be", async () => {
  const s = held();
  let end;
  const lost = pane(io(null, { ask: () => new Promise((r) => { end = r; }) }));
  sumsMoved(s);
  checkSums(s, lost.p, lost.cx);
  const b = never();
  later(151000, () => { checkSums(s, b.p, b.cx); });
  expect(b.p.asks.length).toBe(1);
  end(null);
  await lost.p.asks[0];
  sumsMoved(s);
  checkSums(s, b.p, b.cx);
  expect(b.p.asks.length).toBe(1);
});
