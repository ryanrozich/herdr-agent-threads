// bun test: two ways the status line of a session held in part could be wrong for good. A pane that
// joined while another one was still reading the session said "Loading totals…" with no read left
// that brings them, once that one closed. And in OpenCode a turn before the ones held can still
// change: a running turn takes more calls and tokens with the next prompt queued after it. The
// session server is the real one, in this process. Made-up sessions only.
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countsBefore, cutHead, droppedOf, freshSums, growHead, measure, openTail, staleSums, sumsBefore, takeSums } from "../mods/agent-threads/budget.js";
import { addSums, apply, newSession, sumsStats, turnSums } from "../mods/agent-threads/core/turns.js";
import { loadOlder, openEnd, renewIn } from "../mods/agent-threads/endwin.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { capabilities, fromWire } from "../mods/agent-threads/server/protocol.js";
import { STATUS_LOADING } from "../mods/agent-threads/ui.js";
import { claudeOn, cleanup, endServer, heldRead, ID, idle, paneOn, secondPane, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { fakeMachine, frame, H, setup } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); cleanup(); });
const fileOf = (n) => {
  const f = join(mkdtempSync(join(tmpdir(), "threads-stale-")), `${ID}.jsonl`);
  writeFileSync(f, turnLines(1, n, { reply: (k) => `reply ${k} ${"x".repeat(300)}` }));
  return f;
};
const line = (v) => { Object.assign(v, { width: 900, paneW: 900 }); return v.statusGroupsShown().map((g) => g.text); };
// The pane's 1 s timer, until f says so or the turns run out.
async function ticks({ v, cx }, f, n = 40) {
  for (let i = 0; i < n && !f(); i++) {
    for (const x of cx.everies) if (x.ms === 1000) x.fn(cx);
    cx.flush(10000, 1);
    frame(v, cx);
    await sleep(100);
  }
  return Boolean(f());
}

// ---- a pane left alone with the session's end ----
for (const [name, until] of [["after its end is shown", (x) => x.current()?.loaded], ["before anything of it is shown", (x) => x.current() && x.readFollowing]]) {
  test(`a pane that joins a session ${name} reads it to the end when the one that was reading it closes`, async () => {
    const m = fakeMachine("m1");
    claudeOn(m, fileOf(400));
    const held = heldRead();
    const st = endServer("m1", { opts: held.opts });
    const early = !name.startsWith("after");
    let open;
    if (early) st.gate0 = new Promise((r) => { open = r; });
    const hook = H.rpcHook;
    H.rpcHook = async (on, req) => { if (st.gate0 && req.op === "turns") await st.gate0; return hook(on, req); };
    try {
      const a = await paneOn("m1/t4", early ? (x) => x.reading : (x) => x.current()?.loaded && x.current().endTail);
      const b = await secondPane("m1/t4", null, until);
      const s = b.v.current();
      expect(s).toBe(a.v.current());
      if (early) { expect(Boolean(s.loaded)).toBe(false); open(); st.gate0 = null; }
      expect(await waitFor(() => s.loaded && s.endTail)).toBe(true);
      expect(line(b.v)).toContain(STATUS_LOADING);
      a.v.close();
      held.release();
      expect(await ticks(b, () => !s.endTail)).toBe(true);
      expect(line(b.v)[0]).toStartWith("400 turns");
      expect(line(b.v)).not.toContain(STATUS_LOADING);
    } finally { held.release(); }
  });
}

// ---- an OpenCode turn before the ones held ----
const SID = "ses_000000000000000000000001";
const T0 = Date.UTC(2026, 10, 2);
// Four turns that ended, one still running (5) and a prompt queued after it (6). step(): the running
// turn's step ends, with its tokens and one more call.
function openCode() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-stale-")), "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/w/shop', 'Made up', 1000, 9000, null)", [SID]);
  let n = 0;
  const put = (id, d, t) => db.run("insert or replace into message values (?,?,?,?)", [id, SID, T0 + t, JSON.stringify(d)]);
  const part = (id, d) => db.run("insert into part values (?,?,?,?)", [`p${String(++n).padStart(4, "0")}`, id, SID, JSON.stringify(d)]);
  const user = (k) => { put(`u${k}`, { role: "user" }, k * 10000); part(`u${k}`, { type: "text", text: `prompt ${k}` }); };
  const said = (id, k, t, finish, tok) => put(id, { role: "assistant", parentID: `u${k}`, modelID: "stub", ...(finish ? { finish } : {}), tokens: { input: tok, output: 0, reasoning: 0, total: tok, cache: { read: 0, write: 0 } }, time: { created: T0 + t, ...(finish ? { completed: T0 + t + 500 } : {}) } }, t);
  const call = (id, c) => part(id, { type: "tool", tool: "bash", callID: c });
  for (let k = 1; k <= 4; k++) { user(k); said(`a${k}`, k, k * 10000 + 10, "stop", 100); part(`a${k}`, { type: "text", text: "ok" }); }
  user(5);
  said("a5", 5, 50010, "tool-calls", 100);
  call("a5", "c1");
  said("b5", 5, 50700, null, 0);
  user(6);
  return { path, step: () => { said("b5", 5, 50700, "tool-calls", 5000); call("b5", "c2"); } };
}
// limit: how many turns the pane holds. sums: whether the server gives those of the turns before a page.
async function openHeld({ oc = openCode(), limit = 1, sums = true } = {}) {
  const srv = createServer({ hash: "stale" });
  servers.push(srv);
  const io = {
    caps: capabilities(), pane: null, live: () => true, big: async () => null, mark: () => {}, sleep: async () => {}, tick: () => {}, shifted: () => {}, guard: () => false, done: () => {},
    async ask(f) {
      const r = JSON.parse(await srv.handle({ id: 1, v: 1, op: "turns", harness: "opencode", file: `${oc.path}#${SID}`, db: oc.path, oid: SID, wait_ms: 15000, ...f }));
      if (r.error) throw Object.assign(new Error(r.error.message), r.error);
      if (!sums && r.ok.rest) delete r.ok.rest.sums;
      return r.ok;
    },
  };
  const s = Object.assign(newSession(SID, `${oc.path}#${SID}`, "m1"), { srv: true });
  expect(await openEnd(s, io, limit)).toBe("page");
  expect([droppedOf(s), s.turns.length]).toEqual([6 - limit, limit]);
  const says = () => { const a = sumsBefore(s); const c = a && sumsStats(addSums(a, turnSums(s.turns))); return c && [c.tools, c.tokens]; };
  const truth = async () => { const c = sumsStats(turnSums((await io.ask({ since: null })).turns.map(fromWire))); return [c.tools, c.tokens]; };
  return { oc, io, s, says, truth };
}

test("an OpenCode turn before the ones held that takes another step makes the figures unknown, and the next page brings them right", async () => {
  const { oc, io, s, says, truth } = await openHeld();
  expect(says()).toEqual(await truth());
  oc.step();
  const after = await io.ask({ since: s.cursor });
  expect(after.turns.map((t) => t.n)).toContain(5);
  staleSums(s);
  expect(says()).toBeNull();
  expect(await loadOlder(s, io, 1)).toBe("came");
  expect([droppedOf(s), ...says()]).toEqual([4, ...(await truth())]);
});

test("an older page made after an OpenCode turn in it changed leaves the figures right", async () => {
  const { oc, io, s, says, truth } = await openHeld();
  oc.step();
  expect(await loadOlder(s, io, 1)).toBe("came");
  expect(says()).toEqual(await truth());
  expect(says()[0]).toBe(2);
});

// A server from before turns revision 5: the pane read every turn and let the older ones go.
test("an older page with no sums leaves an OpenCode session's figures out, not wrong", async () => {
  const { oc, io, s, says, truth } = await openHeld({ limit: 6, sums: false });
  measure(s);
  expect(cutHead(s, 5)).toBe(5);
  expect(says()).toEqual(await truth());
  oc.step();
  expect(await loadOlder(s, io, 1)).toBe("came");
  expect([droppedOf(s), says()]).toEqual([4, null]);
});

for (const [name, sums] of [["takes the figures the new server gives", true], ["leaves the figures out when the new server gives none", false]]) {
  test(`a server replaced as an OpenCode turn before the ones held changed: the pane ${name}`, async () => {
    const { oc, s, says, truth } = await openHeld();
    const before = says();
    oc.step();
    const { s: t } = await openHeld({ oc, sums });
    renewIn({ sessions: [s], follow: true, current: () => s, trimmedAll: () => {}, restartView: () => {} }, s, t);
    expect([droppedOf(s), s.turns.length]).toEqual([5, 1]);
    const now = await truth();
    expect(now).not.toEqual(before);
    expect(says()).toEqual(sums ? now : null);
  });
}

test("in the other agents a changed turn before the ones held leaves the figures, and a page keeps the count of prompts", () => {
  const made = (file) => {
    const s = newSession("made-up", file);
    for (let i = 0; i < 6; i++) for (const e of [{ k: "p", o: "human", t: `prompt ${i}` }, { k: "u", id: `c${i}`, n: "Read" }]) apply(s, { ...e, ts: new Date(T0 + i * 1000).toISOString() });
    measure(s);
    cutHead(s, 3);
    return s;
  };
  const s = made("/made/up/a.jsonl");
  staleSums(s);
  expect(sumsBefore(s).tools).toBe(3);
  freshSums(s, { ...sumsBefore(s), tools: 9 });
  expect([sumsBefore(s).tools, countsBefore(s).prompts, countsBefore(s).turns]).toEqual([9, 3, 3]);
  freshSums(s, null);
  expect(sumsBefore(s).tools).toBe(9);
  // A server that is replaced: known figures stay, and unknown ones come with the copy's.
  const copy = made("/made/up/a.jsonl");
  takeSums(s, copy);
  expect(sumsBefore(s).tools).toBe(9);
  // In OpenCode the copy's come, and the count of prompts stays the pane's own.
  const o = made("/made/up/opencode.db#ses_1");
  const p = made("/made/up/opencode.db#ses_1");
  openTail(p, 3, null, { ...sumsBefore(p), tools: 7 });
  expect([sumsBefore(o).tools, countsBefore(p)]).toEqual([3, null]);
  takeSums(o, p);
  expect([sumsBefore(o).tools, countsBefore(o).prompts, countsBefore(o).turns]).toEqual([7, 3, 3]);
  // And a page after either of the two still takes off the prompts that were counted.
  for (const [x, sums] of [[o, 7], [s, 9]]) {
    freshSums(x, { ...sumsBefore(x), tools: sums });
    expect(growHead(x, [{ ...x.turns[0], sender: { kind: "peer" } }])).toBe(1);
    expect([countsBefore(x).prompts, countsBefore(x).turns]).toEqual([2, 2]);
  }
});

// The pane's own read. Its file is given an OpenCode name once it is open, and its requests are sent
// for the real one, so that a turn it does not hold can come changed.
test("a pane told of a changed OpenCode turn it does not hold, and given no new sums, leaves the figures out, and keeps the turns and the context", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fileOf(60));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect(droppedOf(s)).toBe(10);
  const full = line(v);
  expect(full.join(" ")).toMatch(/tokens/);
  const hook = H.rpcHook;
  let sent = 0;
  H.rpcHook = async (on, req) => {
    const real = { ...req, ...(req.file ? { file, harness: "claude" } : {}) };
    delete real.db;
    delete real.oid;
    const r = await hook(on, real);
    // The older turns' sums, asked for again as such a turn came (oldsums.js): none.
    if (req.summary && r?.ok?.rest) delete r.ok.rest.sums;
    // A read's own reply, or the page a follow brings, whichever the pane takes.
    const page = r?.ok?.turns ?? r?.ok?.page?.turns;
    if (req.from == null && page?.length) { sent++; page.unshift({ n: 5, v: page.at(-1).v, prompt: "prompt 5", blocks: [] }); }
    return r;
  };
  const grow = async (n) => { appendFileSync(file, turnLines(n, n)); v.read(cx); expect(await waitFor(() => idle(v) && droppedOf(s) + s.turns.length === n)).toBe(true); };
  await grow(61);
  expect(sent).toBeGreaterThan(0);
  expect(line(v).join(" ")).toMatch(/tokens/);
  s.file = `${join(m.root, "opencode.db")}#${SID}`;
  await grow(62);
  v.olderCheck(cx);
  expect(await waitFor(() => !/tokens/.test(line(v).join(" ")))).toBe(true);
  expect(line(v)[0]).toBe("62 turns");
  expect(line(v).join(" ")).toMatch(/context/);
  expect(line(v).join(" ")).not.toMatch(/tokens|cache/);
  expect(line(v)).not.toContain(STATUS_LOADING);
});
