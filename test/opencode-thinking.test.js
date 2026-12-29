// bun test: OpenCode's saved thinking, read for the Inspector's Thinking tab (core/thinking.js
// over opencode.sh), from synthetic databases in the shapes OpenCode 1.x and 2.x write, with
// made-up text. The plain read must never carry it.
import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, rewindTail } from "../mods/agent-threads/core/turns.js";
import { readThinking, seekArgs, thinkArgs, thinkChunks, thinkingView } from "../mods/agent-threads/core/thinking.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const core = join(import.meta.dir, "../mods/agent-threads/core");
const SID = "ses_0003demo";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const text = (t) => ({ type: "text", text: t });
const thought = (t, done = true) => ({ type: "reasoning", text: t, done });
const call = (id) => ({ type: "tool", id });

// Each version's writer: user(id, text, t) and assistant(id, parent, t, content, finish).
function v1() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-octh1-")), "opencode.db");
  const db = new Database(path);
  db.run("pragma synchronous = off");
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/shop', 'Cart rounding', 1000, 9000, null)", [SID]);
  let n = 0;
  const msg = (id, t, data) => db.run("insert into message values (?, ?, ?, ?)", [id, SID, T0 + t, JSON.stringify(data)]);
  const part = (mid, data) => db.run("insert into part values (?, ?, ?, ?)", [`prt_${String(++n).padStart(6, "0")}`, mid, SID, JSON.stringify(data)]);
  return {
    path, db,
    user: (id, t, at) => { msg(id, at, { role: "user" }); part(id, text(t)); },
    assistant(id, parent, at, content, finish = "stop") {
      msg(id, at, { role: "assistant", parentID: parent, agent: "build", modelID: "glm-5.3", finish, tokens: { input: 1, output: 1, total: 2 }, time: { created: T0 + at, ...(finish ? { completed: T0 + at + 10 } : {}) } });
      for (const c of content) part(id, c.type === "reasoning" ? { type: c.type, text: c.text, time: { start: 1, ...(c.done ? { end: 2 } : {}) } } : c.type === "tool" ? { type: "tool", tool: "bash", callID: c.id, state: { status: "completed", input: {}, output: "SECRET-OUT" } } : c);
    },
  };
}
function v2() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-octh2-")), "opencode.db");
  const db = new Database(path);
  db.run("pragma synchronous = off");
  db.run(`create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text,
    time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)`);
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  db.run("insert into session_v2 values (?, 'prj', null, '/home/dev/shop', 'Cart rounding', ?, ?, null, ?, null)", [SID, T0, T0, T0]);
  let seq = 0;
  const row = (id, type, t, data) => db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [id, SID, type, (seq += 3), T0 + t, T0 + t, JSON.stringify(data)]);
  return {
    path, db,
    user: (id, t, at) => row(id, "user", at, { text: t, files: [], agents: [] }),
    assistant: (id, _parent, at, content, finish = "stop") => row(id, "assistant", at, {
      time: { created: T0 + at, ...(finish ? { completed: T0 + at + 10 } : {}) }, agent: "build", model: { id: "glm-5.3", providerID: "zai" }, ...(finish ? { finish } : {}), tokens: { input: 1, output: 1 },
      content: content.map((c) => (c.type === "reasoning" ? { type: c.type, text: c.text, time: { created: 1, ...(c.done ? { completed: 2 } : {}) } } : c.type === "tool" ? { type: "tool", id: c.id, name: "shell", state: { status: "completed", input: {}, content: [text("SECRET-OUT")] } } : c)),
    }),
  };
}
const run = ([name, ...args]) => execFileSync("sh", [join(core, name), ...args], { encoding: "utf8" });
const addr = (o) => ({ harness: "opencode", file: `${o.path}#${SID}`, db: o.path, oid: SID });
// The pane's own read, with no thinking.
function plain(o) {
  const s = newSession(SID, addr(o).file);
  for (let i = 0; i < 50; i++) {
    const r = parseChunk(run(["opencode.sh", "read", o.path, SID, String(s.offset), "40"]));
    if (r.rewind) rewindTail(s);
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    if (s.offset >= r.size || !r.used) break;
  }
  return s;
}
// One turn's thinking as the pane asks for it, with the reads it took: [offset, chunk].
async function ask(o, turn, { seek = true } = {}) {
  const reads = [];
  const got = await readThinking({
    ...thinkChunks("opencode"),
    read: async (offset, chunk) => { reads.push([offset, chunk]); return run(thinkArgs(addr(o), offset, chunk)); },
    seek: seek ? async (iso) => run(seekArgs(addr(o), iso)) : null, ts: turn.ts, prompt: turn.prompt, n: turn.n,
  });
  return { ...got, reads };
}
const cells = (got) => [...got.cells].map(([i, c]) => [i, c.text, c.held]);

for (const [name, make] of [["1.x", v1], ["2.x", v2]]) {
  test(`${name}: each step has the thinking saved before it, and the plain read carries none of it`, async () => {
    const o = make();
    o.user("msg_u1", "Why does the cart test fail?", 0);
    o.assistant("msg_a1", "msg_u1", 100, [thought("Look at the test first."), text("Looking at it."), call("call_1")], "tool-calls");
    o.assistant("msg_a2", "msg_u1", 300, [thought("Now the totals."), call("call_2")], "tool-calls");
    const lines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} it's "rounded".`).join("\n");
    o.assistant("msg_a3", "msg_u1", 500, [thought(`\n${lines}\n`), text("It rounds tax per line.")]);
    const s = plain(o);
    expect(run(["opencode.sh", "read", o.path, SID, "0", "40"])).not.toContain("totals");
    const got = await ask(o, s.turns[0]);
    expect(cells(got)).toEqual([[1, "Look at the test first.", 0], [3, "Now the totals.", 0], [4, lines, 0]]);
    expect(run(thinkArgs(addr(o), 0, 40))).not.toContain("SECRET-OUT");
    expect(thinkingView({ st: "ok", ...got }, 4, "opencode")).toMatchObject({ st: "ok", text: lines, empty: null });
  });

  test(`${name}: a finished block with no text, or only the word a provider leaves for what it hid, counts as withheld; one still being written does not`, async () => {
    const o = make();
    o.user("msg_u1", "Go", 0);
    o.assistant("msg_a1", "msg_u1", 100, [thought(""), thought("[REDACTED]"), text("One."), call("call_1")], "tool-calls");
    o.assistant("msg_a2", "msg_u1", 300, [thought("Kept. [REDACTED]"), text("Two."), call("call_2")], "tool-calls");
    o.assistant("msg_a3", "msg_u1", 500, [thought("", false), text("Three.")], null);
    const got = await ask(o, plain(o).turns[0]);
    expect(cells(got)).toEqual([[1, "", 2], [3, "Kept.", 0]]);
    const v = thinkingView({ st: "ok", found: true, cells: new Map([[1, { text: "", held: 2 }]]) }, 1, "opencode");
    expect([v.empty.title, v.empty.why, v.empty.fix]).toEqual(["OpenCode saved no readable thinking", "The session has 2 thinking blocks here, but with no text. Some providers keep their model's thinking to themselves, or send it encrypted.", null]);
    // Beside a step that has text: the same reason, and nothing about a summary setting.
    const mixed = thinkingView({ st: "ok", ...got }, 1, "opencode").empty;
    expect([mixed.title, mixed.why, mixed.fix]).toEqual(["No readable thinking for this step", v.empty.why, null]);
    expect(thinkingView({ st: "ok", ...got }, 5, "opencode").empty.title).toBe("No thinking before this step");
  });

  test(`${name}: a late turn is read from its own place in one read, to the same answer as from the top`, async () => {
    const o = make();
    for (let i = 0; i < 100; i++) {
      o.user(`msg_u${String(i).padStart(3, "0")}`, `Prompt ${i + 1}`, i * 1000);
      o.assistant(`msg_v${String(i).padStart(3, "0")}`, `msg_u${String(i).padStart(3, "0")}`, i * 1000 + 100, [thought(`Thought ${i + 1}.`), text(`Done ${i + 1}.`)]);
    }
    const s = plain(o);
    const near = await ask(o, s.turns[89]);
    const top = await ask(o, s.turns[89], { seek: false });
    expect([cells(near), near.reads]).toEqual([[[1, "Thought 90.", 0]], [[89, 4]]]);
    expect([cells(top), top.reads.length]).toEqual([cells(near), 3]);
    expect(cells(await ask(o, s.turns[99]))).toEqual([[1, "Thought 100.", 0]]);
    expect(run(seekArgs(addr(o), "2031-01-01T00:00:00.000Z")).trim()).toBe('{"k":"seek","offset":null}');
  });

  test(`${name}: a turn that is still running shows what it has so far, each block once`, async () => {
    const o = make();
    o.user("msg_u1", "First", 0);
    o.assistant("msg_a1", "msg_u1", 100, [thought("Old."), text("Done.")]);
    o.user("msg_u2", "Second", 1000);
    o.assistant("msg_a2", "msg_u2", 1100, [thought("New."), text("Working."), call("call_1")], "tool-calls");
    const s = plain(o);
    for (const seek of [true, false]) expect(cells(await ask(o, s.turns[1], { seek }))).toEqual([[1, "New.", 0]]);
  });

  test(`${name}: the session server answers the same`, async () => {
    const o = make();
    o.user("msg_u1", "Go", 0);
    o.assistant("msg_a1", "msg_u1", 100, [thought("First this."), text("Done.")]);
    const srv = createServer({ watch: false });
    try {
      const r = JSON.parse(await srv.handle(JSON.stringify({ v: 1, id: "t1", op: "thinking", ...addr(o), ts: T0, n: 1, prompt_head: "Go" })));
      expect(r.ok).toEqual({ found: true, missing: false, cells: [{ cell: 1, text: "First this.", held: 0 }] });
    } finally { await srv.close?.(); }
  });
}

for (const [name, make] of [["1.x", v1], ["2.x", v2]]) {
  test(`${name}: a reply in the Inspector has a Thinking tab, which reads its thinking and draws it`, async () => {
    const o = make();
    o.user("msg_u1", "Go", 0);
    o.assistant("msg_a1", "msg_u1", 100, [thought("Weigh both ways first."), text("Done.")]);
    const s = plain(o);
    s.loaded = true;
    const { v, cx } = await scripted([]);
    v.sessions = [s];
    v.res = { ...v.res, harness: "opencode", cwd: "/home/dev/shop" };
    v.width = v.paneW = 1094;
    v.enterTraj();
    v.trajPane = true;
    v.rootH = 720;
    v.tlistH = 526;
    v.tdetail = true;
    v.dtabs = { model: "thinking" };
    frame(v, cx);
    v.tsel = v.ledgerRows().find((r) => r.lk === "reply").key;
    frame(v, cx);
    v.twant.at -= 1000;
    cx.everies.find((x) => x.ms === 120).fn(cx);
    for (let k = 0; k < 1000 && v.thinkEntry()?.busy; k++) await Bun.sleep(5);
    const words = frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
    expect(words).toContain("Thinking");
    expect(words).toContain("Weigh both ways first.");
    expect(v.trajReport().tabs).toMatchObject({ tab: "thinking", thinking: { st: "ok", busy: false, reads: 1 } });
  });
}
