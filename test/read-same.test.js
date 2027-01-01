// bun test: a read that brings only what the last one did changes nothing (core/read.js). OpenCode's
// turns from the last finished one on come again with each read; applied each time, they would have a
// new version each time. Made-up output of the extractor, no database. Then the same for a pane that
// reads a session itself (sameread.js), on a made-up database.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pane, setup, until } from "./render-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { readSession } from "../mods/agent-threads/core/read.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { KEEP_MAX, keepRead, sameRead } from "../mods/agent-threads/sameread.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();

const lines = (...xs) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const prompt = (t) => ({ k: "p", o: "human", ts: "2026-11-02T09:00:00.000Z", t });
// The two newest of `size` prompts, none of them finished. used: how many the read settles.
const said = (size, last, used = 0) => lines({ k: "file", size, head: "h", anchor: "a" }, { k: "chunk", used, rewind: true }, prompt("runs"), prompt(last));
// One read of s in which each call gives the next of outs: how it ended, and how many chunks it applied.
function read(s, ...outs) {
  const it = readSession(s, { restart: () => { Object.assign(s, newSession(s.id, s.file), { version: s.version + 1 }); } });
  let chunks = 0;
  let r = it.next();
  while (!r.done) {
    if (r.value.k === "chunk") chunks++;
    r = r.value.k === "call" ? it.next(outs.shift()) : it.next();
  }
  return [r.value.end, chunks, s.turns.map((t) => t.prompt)];
}
const session = () => newSession("ses_1", "/made/up/opencode.db#ses_1");

test("the same output again leaves the session and its version as they are", () => {
  const s = session();
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
  const v = s.version;
  const turns = [...s.turns];
  expect(read(s, said(2, "waits"))).toEqual(["read", 0, ["runs", "waits"]]);
  expect([s.version, s.partial, s.offset]).toEqual([v, false, 0]);
  s.turns.forEach((t, i) => { expect(t).toBe(turns[i]); });
});

test("one other letter is read, and then its own output again is not", () => {
  const s = session();
  read(s, said(2, "waits"));
  const v = s.version;
  expect(read(s, said(2, "waitz"))).toEqual(["read", 1, ["runs", "waitz"]]);
  expect(s.version).toBeGreaterThan(v);
  expect(read(s, said(2, "waitz"))[1]).toBe(0);
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
});

test("a session that changed since is read: marked again by sender rules, or started over", () => {
  const s = session();
  read(s, said(2, "waits"));
  s.version++;
  expect(read(s, said(2, "waits"))[1]).toBe(1);
  Object.assign(s, newSession(s.id, s.file), { version: s.version + 1 });
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
});

test("a database that was away and comes back as it was is not missing any more", () => {
  const s = session();
  read(s, said(2, "waits"));
  expect(read(s, lines({ k: "missing" }))[0]).toBe("missing");
  expect(s.missing).toBe(true);
  expect(read(s, said(2, "waits"))[0]).toBe("read");
  expect(s.missing).toBe(false);
});

test("a file that is read by bytes is never taken for the same", () => {
  const s = newSession("made-up", "/made/up/a.jsonl");
  const more = (size) => lines({ k: "file", size, head: "h" }, { k: "chunk", used: 10 }, prompt("again"));
  expect(read(s, more(10))[1]).toBe(1);
  expect(read(s, more(20))).toEqual(["read", 1, ["again", "again"]]);
});

// A made-up database with 3 finished turns, one that runs, and `waiting` prompts after it.
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
function store(waiting) {
  const path = join(mkdtempSync(join(tmpdir(), "threads-same-")), "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  let n = 0;
  const msg = (sid, id, data, t) => db.run("insert into message values (?, ?, ?, ?)", [id, sid, T0 + t, JSON.stringify(data)]);
  const part = (sid, mid, data) => db.run("insert into part values (?, ?, ?, ?)", [`prt_${String(++n).padStart(5, "0")}`, mid, sid, JSON.stringify(data)]);
  const reply = (sid, i, done) => {
    msg(sid, `msg_${i}b`, { role: "assistant", parentID: `msg_${i}a`, agent: "build", modelID: "made-up-1", finish: done ? "stop" : undefined, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: T0 + i * 1000 + 100, completed: done ? T0 + i * 1000 + 500 : undefined } }, i * 1000 + 100);
    part(sid, `msg_${i}b`, { type: "text", text: `Answer ${i}.` });
  };
  const ses = (sid) => db.run("insert into session values (?, null, '/w/shop', 'Cart rounding', 1000, 9000, null)", [sid]);
  ses("ses_1");
  for (let i = 10; i < 14 + waiting; i++) {
    msg("ses_1", `msg_${i}a`, { role: "user" }, i * 1000);
    part("ses_1", `msg_${i}a`, { type: "text", text: `Prompt ${i}` });
    if (i < 14) reply("ses_1", i, i < 13);
  }
  return {
    path,
    says: (text) => part("ses_1", "msg_13b", { type: "text", text }),
    ends: () => db.run("update message set data = json_set(data, '$.finish', 'stop', '$.time.completed', ?) where id = 'msg_13b'", [T0 + 20000]),
    other: () => { ses("ses_2"); msg("ses_2", "msg_90a", { role: "user" }, 9e6); part("ses_2", "msg_90a", { type: "text", text: "Another session" }); },
  };
}
async function onStore(waiting) {
  const o = store(waiting);
  const { v, cx } = await pane(`${o.path}#ses_1`);
  return { o, v, cx, s: v.current(), again: async () => { v.read(cx); await until(() => !v.reading, "the read"); } };
}

for (const waiting of [0, 39]) test(`a pane's own read of a running turn with ${waiting} prompts after it makes no turn new when nothing was written, and reads what was`, async () => {
  const { o, s, again } = await onStore(waiting);
  expect([s.turns.length, s.settled, Boolean(s.srv)]).toEqual([4 + waiting, 3, false]);
  const { version } = s;
  const held = [...s.turns];
  const same = () => s.turns.filter((t, i) => t === held[i]).length;
  await again();
  o.other();
  await again();
  expect([s.version, same(), s.loaded]).toEqual([version, 4 + waiting, true]);
  o.says("One more word.");
  await again();
  expect(s.turns[3].after.at(-1)?.t ?? s.turns[3].after.at(-1)).toContain("One more word.");
  expect(same()).toBe(3);
  o.ends();
  await again();
  expect([s.turns[3].done, s.turns.length]).toEqual([true, 4 + waiting]);
});

test("a read that brought nothing new lets the window's other panes read while it waits for the server", async () => {
  const { v, cx, s, again } = await onStore(1);
  await again();
  const { version } = s;
  // Another read is asked for while this one waits for the window's link: the pane reads once more.
  const held = [];
  v.localOn = () => true;
  v.wsUp = async () => { held.push(windowState().lock?.e === v.mem); if (held.length === 1) v.readAgain = true; return false; };
  v.read(cx);
  await until(() => held.length > 1 && !v.reading, "both reads");
  expect([held, s.version]).toEqual([held.map(() => false), version]);
});

test("a pane whose database was away and comes back as it was says so no more", async () => {
  const { o, s, again } = await onStore(1);
  renameSync(o.path, `${o.path}.away`);
  await again();
  expect(s.missing).toBe(true);
  renameSync(`${o.path}.away`, o.path);
  await again();
  expect([s.missing, s.turns.length]).toEqual([false, 5]);
});

test("an output too long to keep, one that settled turns, and a session changed since are applied", () => {
  const s = session();
  keepRead(s, "x", true);
  expect([sameRead(s, "x"), sameRead(s, "y"), sameRead(session(), "x")]).toEqual([true, false, false]);
  s.version++;
  expect(sameRead(s, "x")).toBe(false);
  keepRead(s, "x", true);
  keepRead(s, "x", false);
  expect(sameRead(s, "x")).toBe(false);
  const long = "x".repeat(KEEP_MAX + 1);
  keepRead(s, "x", true);
  keepRead(s, long, true);
  expect([sameRead(s, long), sameRead(s, "x")]).toEqual([false, false]);
});
