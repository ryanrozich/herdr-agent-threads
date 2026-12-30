// bun test: a call the Inspector's detail reads more than once. A new read keeps the mark of a
// Chat row that waits for the call, and a call read by its file's end only (--tail) whose input is
// further up is read once in full. Made-up calls in a real file, read by calls.sh.
import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, pane, setup } from "./render-harness.js";
import { bodyState } from "../mods/agent-threads/detail.js";

setup();
const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
const CMD = "bun test cart";
// Over 4 MB of lines: what is above them is out of a tail read's reach.
const PAD = `${JSON.stringify({ type: "user", timestamp: ts(8), message: { role: "user", content: "x".repeat(1000) } })}\n`.repeat(4400);

// One turn of one call, in the Inspector with the detail open on it. use: its input is in the
// file; pad: the long lines come between its input and its result.
async function readPane({ use = true, pad = false } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-read-again-")), "00000000-0000-4000-8000-00000000000f.jsonl");
  const line = (x) => `${JSON.stringify(x)}\n`;
  writeFileSync(file, [use ? line({ type: "assistant", timestamp: ts(1), message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "toolu_r1", name: "Bash", input: { command: CMD } }] } }) : "",
    pad ? PAD : "", line({ type: "user", timestamp: ts(3), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_r1", content: "12 pass", is_error: false }] } })].join(""));
  return paneOn(file, "00000000-0000-4000-8000-00000000000f");
}
// The same call in a made-up OpenCode database, still running; done() ends it.
async function openCodePane() {
  const db = join(mkdtempSync(join(tmpdir(), "threads-read-again-")), "opencode.db");
  const d = new Database(db);
  d.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  d.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  d.run("create table part (id text primary key, message_id text, session_id text, data text)");
  d.run("insert into session values ('ses_0001demo', null, '/home/dev/shop', 'Cart', 1000, 9000, null)");
  const part = (state) => JSON.stringify({ type: "tool", tool: "bash", callID: "toolu_r1", state: { input: { command: CMD }, ...state } });
  d.run("insert into part values ('p1', 'm1', 'ses_0001demo', ?)", [part({ status: "running", time: { start: 1000 } })]);
  const p = await paneOn(`${db}#ses_0001demo`, "ses_0001demo");
  return { ...p, db, done: () => d.run("update part set data = ?", [part({ status: "completed", output: "12 pass", metadata: { exit: 0 }, time: { start: 1000, end: 4000 } })]) };
}
async function paneOn(file, id) {
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  v.debug = false;
  const s = newSession(id, file);
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) }, { k: "u", n: "Bash", id: "toolu_r1", in: CMD, ts: ts(1) }, { k: "x", id: "toolu_r1", ts: ts(3), f: false },
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  cx.pending = [];
  frame(v, cx);
  const row = v.ledgerRows().find((r) => r.tool);
  v.tsel = row.key;
  frame(v, cx);
  v.dwant.at -= 200;
  const tails = [];
  const real = v.detailRead;
  v.detailRead = function (c, w, ver, tail) { tails.push(tail); return real.call(this, c, w, ver, tail); };
  const timer = cx.everies.find((x) => x.ms === 120).fn;
  const key = v.callKey(s, "toolu_r1");
  // The line under an input of which only the summary is known.
  const summary = () => { v.dtab = "input"; return frame(v, cx).find((e) => e[0] === "child" && typeof e[1] === "string" && e[1].startsWith("The summary only: "))?.[1].slice(18) ?? null; };
  return { v, cx, s, row, tails, summary, tick: () => timer(cx), land: async () => { await Promise.all(cx.pending); cx.pending = []; }, entry: () => v.calls.get(key),
    put: (x) => v.calls.set(key, x), late: () => v.calls.set(key, { ...v.calls.get(key), waitAt: -1e9 }),
    // A read that is out and has not answered for over two minutes.
    lost: () => { for (const o of v.detailOut.values()) o.at = -1e9; } };
}

test("a detail read asked again keeps the mark of the Chat row that waits for it", async () => {
  const p = await readPane();
  p.tick();
  p.v.wantCalls(0, ["toolu_r1"]);
  expect(p.entry()).toMatchObject({ st: "wait", detail: true, chat: true });
  p.late();
  p.lost();
  p.tick();
  expect([p.tails.length, p.entry().chat]).toEqual([2, true]);
  const ver = p.v.callVer ?? 0;
  await p.land();
  expect([p.entry().st, p.entry().chat, p.v.callVer]).toEqual(["ok", undefined, ver + 1]);
});

test("a detail read that takes over a call the Chat's own queue waits for has its rows built again as it lands", async () => {
  const p = await readPane();
  p.v.wantCalls(0, ["toolu_r1"]);
  // The Chat's read never answers.
  p.v.callDue = [];
  expect(p.entry().detail).toBeUndefined();
  p.late();
  p.tick();
  const ver = p.v.callVer ?? 0;
  await p.land();
  expect([p.entry().out, p.v.callVer]).toEqual(["12 pass", ver + 1]);
  // A read of an entry nobody waits for leaves the Chat's rows alone.
  p.put({ ...p.entry(), out: null });
  p.s.version += 1;
  p.tick();
  await p.land();
  expect([p.tails.length, p.v.callVer]).toEqual([2, ver + 1]);
});

test("whether a call is running is asked at each frame, and its selection goes on", async () => {
  const p = await readPane();
  const { at, key } = p.v.dwant;
  expect(p.v.dwant.tail).toBe(false);
  p.v.dwant = p.v.detailWant({ ...p.row, lk: "running" });
  expect(p.v.dwant).toMatchObject({ tail: true, at, key });
  frame(p.v, p.cx);
  expect(p.v.dwant).toMatchObject({ tail: false, at, key });
});

test("a tail read that misses the input is followed by one read of the whole file", async () => {
  const p = await readPane({ pad: true });
  // Selected while it ran, and ended before the read.
  p.v.dwant.tail = true;
  p.tick();
  await p.land();
  expect(p.entry()).toMatchObject({ st: "ok", out: "12 pass", whole: null, miss: "due" });
  // Nothing says meanwhile that there is no input.
  expect(bodyState(p.entry(), "input")).toBe("Reading…");
  p.tick();
  await p.land();
  expect(p.tails).toEqual([true, false]);
  expect(p.entry()).toMatchObject({ st: "ok", out: "12 pass", whole: CMD });
  p.tick();
  expect(p.tails.length).toBe(2);
}, 30000);

test("a call whose input is nowhere in the file is read in full once, whatever comes after", async () => {
  const p = await readPane({ use: false });
  p.v.dwant.tail = true;
  p.tick();
  await p.land();
  p.tick();
  await p.land();
  expect([p.tails, p.entry().whole, p.entry().miss]).toEqual([[true, false], null, false]);
  p.tick();
  expect(p.tails.length).toBe(2);
  // With no result yet, the session's growth asks the file's end only.
  for (let i = 0; i < 3; i++) {
    p.put({ ...p.entry(), out: null });
    p.s.version += 1;
    p.tick();
    await p.land();
  }
  expect(p.tails).toEqual([true, false, true, true, true]);
  // Nor when a read finds nothing at all, and the entry starts over.
  writeFileSync(p.s.file, "");
  p.put({ st: "ok", whole: null, miss: false, out: null, ver: -1 });
  for (let i = 0; i < 3; i++) {
    p.tick();
    await p.land();
    expect(p.entry()).toMatchObject({ st: "none", miss: false });
    p.s.version += 1;
  }
  expect(p.tails.slice(5)).toEqual([true, true, true]);
}, 30000);

// A read fails while the file is away (calls.sh exits with an error).
test("a read of the whole file that fails is made again only once the session moves, and what was read stays", async () => {
  for (const input of [undefined, CMD]) {
    const p = await readPane({ pad: true });
    // The input's summary, as a Chat row that read the call leaves it.
    if (input) p.put({ st: "ok", input, ver: p.s.version });
    p.v.dwant.tail = true;
    p.tick();
    await p.land();
    expect(p.summary()).toBe(input ? "the whole input is being read" : null);
    const away = `${p.s.file}.away`;
    renameSync(p.s.file, away);
    for (let i = 0; i < 5; i++) { p.tick(); await p.land(); }
    expect(p.tails).toEqual([true, false]);
    expect(p.entry()).toMatchObject({ out: "12 pass", miss: p.s.version });
    expect(bodyState(p.entry(), "input")).toBe(input ? null : "Could not read this call");
    expect(bodyState(p.entry(), "result")).toBe(null);
    expect(p.summary()).toBe(input ? "the whole input could not be read" : null);
    renameSync(away, p.s.file);
    p.tick();
    expect(p.tails.length).toBe(2);
    p.s.version += 1;
    p.tick();
    await p.land();
    expect([p.tails, p.entry().whole, p.entry().miss]).toEqual([[true, false, false], CMD, false]);
  }
}, 60000);

test("a first read of the whole file that fails does not stand for one that was made, nor a tail read that fails", async () => {
  for (const tail of [false, true]) {
    const p = await readPane({ pad: true });
    p.v.dwant.tail = tail;
    renameSync(p.s.file, `${p.s.file}.away`);
    for (let i = 0; i < 3; i++) { p.tick(); await p.land(); }
    expect([p.tails, p.entry().st]).toEqual([[tail], "err"]);
    renameSync(`${p.s.file}.away`, p.s.file);
    p.s.version += 1;
    p.tick();
    await p.land();
    expect([p.tails, p.entry().whole, p.entry().out]).toEqual([[tail, false], CMD, "12 pass"]);
  }
}, 60000);

test("a detail read nobody in the Chat waits for leaves the Chat's rows alone, asked again too", async () => {
  const p = await readPane();
  p.tick();
  p.late();
  p.lost();
  p.tick();
  const ver = p.v.callVer ?? 0;
  await p.land();
  expect([p.tails.length, p.entry().st, p.v.callVer ?? 0]).toEqual([2, "ok", ver]);
});

test("a Chat read that comes before the next try does not stand for it", async () => {
  const p = await readPane({ pad: true });
  renameSync(p.s.file, `${p.s.file}.away`);
  p.tick();
  await p.land();
  renameSync(`${p.s.file}.away`, p.s.file);
  p.s.version += 1;
  // What the Chat's own read leaves of the entry (flushCalls).
  p.put({ ...p.entry(), st: "ok", out: "12 pass", lines: 1, err: false, ver: p.s.version, view: null });
  p.tick();
  await p.land();
  p.tick();
  expect([p.tails, p.entry().whole]).toEqual([[false, false], CMD]);
});

test("a running call with nothing found yet has no input recorded, and one whose input the first read finds owes none", async () => {
  expect(bodyState({ st: "none", ver: 1, whole: null, miss: "due" }, "input", { open: true })).toBe("No input recorded");
  const p = await readPane();
  p.v.dwant.tail = true;
  p.tick();
  await p.land();
  expect([p.tails, p.entry().whole, p.entry().miss]).toEqual([[true], CMD, false]);
});

// calls.sh prints no whole input of an OpenCode call: there is none to wait for, or to miss.
test("an OpenCode call says that its whole input is not read, selected while it runs or after a read that failed", async () => {
  const NONE = "Threads does not read this agent's whole input";
  const p = await openCodePane();
  p.v.dwant.tail = true;
  p.tick();
  await p.land();
  expect(p.summary()).toBe(NONE);
  p.done();
  for (let i = 0; i < 3; i++) { p.s.version += 1; p.tick(); await p.land(); }
  expect([p.tails, p.entry().out, p.summary()]).toEqual([[true, true], "12 pass", NONE]);
  const q = await openCodePane();
  q.done();
  renameSync(q.db, `${q.db}.away`);
  q.tick();
  await q.land();
  renameSync(`${q.db}.away`, q.db);
  for (let i = 0; i < 3; i++) { q.s.version += 1; q.tick(); await q.land(); }
  expect([q.tails, q.entry().out, q.summary()]).toEqual([[false, true], "12 pass", NONE]);
}, 60000);

// The wanted call is now another one, selected long enough: by default a call the file has not.
const want = (p, x = {}) => { p.v.dwant = { ...p.v.dwant, id: "toolu_r2", key: p.v.callKey(p.v.sessions[x.si ?? 0], "toolu_r2"), ...x }; };

test("a read that takes over ten seconds is not asked for again, and its answer counts", async () => {
  const p = await readPane();
  p.tick();
  p.v.wantCalls(0, ["toolu_r1"]);
  for (let i = 0; i < 3; i++) { p.late(); p.tick(); }
  expect([p.tails.length, p.v.fastBusy()]).toEqual([1, true]);
  const ver = p.v.callVer ?? 0;
  await p.land();
  expect([p.entry().st, p.entry().whole, p.entry().out, p.v.callVer]).toEqual(["ok", CMD, "12 pass", ver + 1]);
  p.tick();
  expect(p.tails.length).toBe(1);
});

test("one read of a session's file is out at a time: another call's comes after it, one of another file at once", async () => {
  const p = await readPane();
  p.tick();
  want(p);
  for (let i = 0; i < 3; i++) p.tick();
  expect([p.tails.length, p.v.fastBusy()]).toEqual([1, true]);
  // The first call's answer is kept, though another is selected now.
  await p.land();
  expect(p.entry()).toMatchObject({ st: "ok", out: "12 pass" });
  p.tick();
  expect(p.tails.length).toBe(2);
  const other = `${p.s.file}.other.jsonl`;
  writeFileSync(other, "");
  p.v.sessions = [p.s, { ...p.s, file: other }];
  want(p, { si: 1, file: other });
  p.tick();
  expect(p.tails.length).toBe(3);
  await p.land();
  expect(p.v.detailOut.size).toBe(0);
});

test("a read with no answer for over two minutes is lost, one that never ran is asked again after ten seconds", async () => {
  const p = await readPane();
  p.tick();
  for (const o of p.v.detailOut.values()) o.at -= 110000;
  p.late();
  p.tick();
  expect(p.tails.length).toBe(1);
  for (const o of p.v.detailOut.values()) o.at -= 11000;
  p.tick();
  expect(p.tails.length).toBe(2);
  await p.land();
  expect(p.entry()).toMatchObject({ st: "ok", out: "12 pass" });
  // A lost read that ends after all leaves the mark of the one asked for since.
  const q = await readPane();
  q.tick();
  const [file] = q.v.detailOut.keys();
  const since = { at: performance.now() };
  q.v.detailOut.set(file, since);
  await q.land();
  expect(q.v.detailOut.get(file)).toBe(since);
  const r = await readPane();
  const { spawn } = r.cx;
  r.cx.spawn = () => {};
  r.tick();
  r.tick();
  expect(r.tails.length).toBe(1);
  r.cx.spawn = spawn;
  r.late();
  r.tick();
  await r.land();
  expect([r.tails.length, r.entry().out]).toEqual([2, "12 pass"]);
});

// A read of another call of the same file is out, and does not end.
const held = (p) => {
  p.v.calls.set("other", { st: "wait", tok: -5, waitAt: performance.now(), detail: true });
  p.v.detailOut = new Map([[p.v.dwant.key.split("#")[0], { at: performance.now(), key: "other", tok: -5 }]]);
};

test("a call the Chat read shows what is known of it while its read waits for another call's", async () => {
  const p = await readPane();
  held(p);
  p.put({ st: "ok", input: CMD, out: "12 pass", lines: 1, err: false, ver: p.s.version, view: null });
  p.tick();
  expect([p.tails, p.entry().st]).toEqual([[], "ok"]);
  p.v.dtab = "result";
  expect(frame(p.v, p.cx).some((e) => e[0] === "child" && e[1] === "12 pass")).toBe(true);
  expect(p.summary()).toBe("the whole input is being read");
  // Its texts are made once, not at every tick.
  const { view } = p.entry();
  p.tick();
  expect(p.entry().view).toBe(view);
  // What is not known of it is being read, whatever the read before found.
  const says = (tab) => { p.v.dtab = tab; return frame(p.v, p.cx).filter((e) => e[0] === "child" && typeof e[1] === "string" && /^(Reading…|No input recorded|No result yet|Could not read this call)$/.test(e[1])).map((e) => e[1]); };
  const old = p.s.version - 1;
  for (const [entry, tab] of [[{ st: "ok", out: "12 pass", lines: 1, ver: old, view: null }, "input"], [{ st: "ok", input: CMD, ver: old, view: null }, "result"], [{ st: "err", ver: old }, "input"], [{ st: "err", ver: old }, "result"]]) {
    p.put(entry);
    p.tick();
    expect([entry, says(tab)]).toEqual([entry, ["Reading…"]]);
  }
  // One read whole before has nothing to wait for: its pages are made.
  p.put({ st: "ok", whole: CMD, miss: false, input: CMD, out: "12 pass", lines: 1, err: false, ver: p.s.version, view: null });
  p.tick();
  expect([p.tails, p.v.dpage?.key]).toEqual([[], p.v.dwant.key]);
  // Said no longer once the Chat's read of it failed, or its own did.
  p.put({ st: "err", ver: p.s.version });
  p.tick();
  expect(says("result")).toEqual(["Could not read this call"]);
  p.put({ st: "err", ver: old });
  p.tick();
  p.v.detailOut.clear();
  renameSync(p.s.file, `${p.s.file}.away`);
  p.tick();
  await p.land();
  expect([p.entry().st, says("result")]).toEqual(["err", ["Could not read this call"]]);
});

test("a read whose call was let go of meanwhile holds up no other", async () => {
  const p = await readPane();
  p.tick();
  // As a refused session does (hold.js dropTexts).
  p.v.calls.clear();
  p.tick();
  expect(p.tails.length).toBe(2);
  await p.land();
  expect([p.entry().st, p.entry().out, p.entry().first]).toEqual(["ok", "12 pass", undefined]);
});

test("a read given up as lost whose answer comes after all is kept, but not that it failed", async () => {
  for (const away of [false, true]) {
    const p = await readPane();
    if (away) renameSync(p.s.file, `${p.s.file}.away`);
    p.tick();
    const { spawn } = p.cx;
    // Two more reads are asked for, and neither answers.
    p.cx.spawn = () => {};
    for (let i = 0; i < 2; i++) { p.late(); p.lost(); p.tick(); }
    p.cx.spawn = spawn;
    expect(p.tails.length).toBe(3);
    await p.land();
    expect([p.entry().st, p.entry().out]).toEqual(away ? ["wait", undefined] : ["ok", "12 pass"]);
  }
});

test("the same path on another machine is another file", async () => {
  const p = await readPane();
  p.v.sessions = [p.s, { ...p.s, on: "mac" }];
  p.tick();
  p.v.dwant = { ...p.v.dwant, si: 1, on: "mac", key: p.v.callKey(p.v.sessions[1], "toolu_r1") };
  p.tick();
  expect([p.tails.length, p.v.detailOut.size]).toEqual([2, 2]);
  p.tick();
  want(p, { si: 1, on: "mac" });
  p.tick();
  expect(p.tails.length).toBe(2);
  await p.land();
  expect(p.v.detailOut.size).toBe(0);
});

test("an answer that comes after a later read failed is kept, one from before the call was let go of is not", async () => {
  const p = await readPane();
  const { spawn } = p.cx;
  let first = null;
  p.cx.spawn = (fn) => { first = fn; };
  p.tick();
  p.cx.spawn = spawn;
  // The read after it finds no file.
  renameSync(p.s.file, `${p.s.file}.away`);
  p.late();
  p.tick();
  await p.land();
  expect([p.tails.length, p.entry().st]).toEqual([2, "err"]);
  renameSync(`${p.s.file}.away`, p.s.file);
  const ver = p.v.callVer ?? 0;
  await first(p.cx);
  expect([p.entry().st, p.entry().out, p.entry().first, p.v.callVer]).toEqual(["ok", "12 pass", undefined, ver + 1]);

  const q = await readPane();
  q.tick();
  q.v.calls.clear();
  const held = q.cx.spawn;
  q.cx.spawn = () => {};
  q.tick();
  q.cx.spawn = held;
  await q.land();
  expect([q.tails.length, q.entry().st, q.entry().out]).toEqual([2, "wait", undefined]);
});

test("the word that a call waits comes and goes by itself, also when its lost read ends after all", async () => {
  const p = await readPane();
  held(p);
  let drawn = 0;
  p.cx.notify = () => { drawn += 1; };
  // How many draws three ticks ask for.
  const ticks = () => { drawn = 0; for (let i = 0; i < 3; i++) p.tick(); return drawn; };
  const { view } = p.put({ st: "err", ver: p.s.version - 1, view: { lines: 0 } }).get(p.v.dwant.key);
  expect([ticks(), p.v.dheld]).toEqual([1, p.v.dwant.key]);
  p.put({ st: "err", ver: p.s.version, view });
  expect([ticks(), p.v.dheld]).toEqual([1, null]);
});
