// bun test: the search index of an OpenCode session (mods/agent-threads/server/searchindex.js).
// OpenCode keeps every session in one database, so what decides whether one gets an index is the
// bytes of its own messages and parts, asked of the database (core/opencode.sh bytes), not its
// prompts and not the database file. Small synthetic databases in the shapes OpenCode 1.x and
// 2.x write, with their indexes, and the size an index starts at forced low.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { listIndexes, probe } from "../mods/agent-threads/server/searchindex.js";

// Every test here starts programs (sh and sqlite3 for each read).
setDefaultTimeout(60000);

const script = join(import.meta.dir, "../mods/agent-threads/core/opencode.sh");
const dirs = [];
const servers = [];
const dbs = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dbs) d.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = (name) => { const d = mkdtempSync(join(tmpdir(), `threads-oc-index-${name}-`)); dirs.push(d); return d; };

const LONG = "ses_0001long";
const SHORT = "ses_0002short";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const KB = 1024;

// An empty database of a layout: "1.x" (session, message, part) or "2.x" (session_v2 and
// session_message).
function database(layout) {
  const path = join(temp("db"), "opencode.db");
  const db = new Database(path);
  dbs.push(db);
  db.run("pragma foreign_keys = on");
  const v2 = layout === "2.x";
  const root = v2 ? "session_v2" : "session";
  db.run(`create table ${root} (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer, time_busy integer)`);
  if (v2) {
    db.run("create table session_message (id text primary key, session_id text not null references session_v2(id) on delete cascade, type text not null, seq integer not null, time_created integer not null, time_updated integer not null, data text not null)");
    db.run("create unique index session_message_session_seq_idx on session_message (session_id, seq)");
    db.run("create index session_message_session_type_seq_idx on session_message (session_id, type, seq)");
  } else {
    db.run("create table message (id text primary key, session_id text not null references session(id) on delete cascade, time_created integer not null, time_updated integer not null, data text not null)");
    db.run("create table part (id text primary key, message_id text not null references message(id) on delete cascade, session_id text not null, time_created integer not null, time_updated integer not null, data text not null)");
    db.run("create index message_session_time_created_id_idx on message (session_id, time_created, id)");
    db.run("create index part_message_id_id_idx on part (message_id, id)");
    db.run("create index part_session_idx on part (session_id)");
  }
  return { path, db, v2, root };
}
const add = (o, sid) => o.db.run(`insert into ${o.root} values (?, null, '/w/shop', 'Checkout', ?, ?, null, null)`, [sid, T0, T0]);
const id = (sid, kind, i, k = 0) => `${kind}_${sid.slice(4)}_${k}_${String(i).padStart(6, "0")}`;
// Turn i of a session: its prompt, and its reply, finished or (done false) still running.
function put(o, sid, i, ask, reply, { done = true, k = 0 } = {}) {
  const t = T0 + i * 1000;
  const u = id(sid, "msg", i * 2, k);
  const a = id(sid, "msg", i * 2 + 1, k);
  if (o.v2) {
    const row = (key, type, seq, data) => o.db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [key, sid, type, seq, t, t, JSON.stringify(data)]);
    row(u, "user", i * 3, { time: { created: t }, text: ask, files: [], agents: [] });
    row(a, "assistant", i * 3 + 1, { time: { created: t, ...(done ? { completed: t + 500 } : {}) }, agent: "build", model: { id: "stub-1" }, content: [{ type: "text", text: reply }], ...(done ? { finish: "stop" } : {}) });
    return;
  }
  const msg = (key, at, data, text) => {
    o.db.run("insert into message values (?, ?, ?, ?, ?)", [key, sid, at, at, JSON.stringify(data)]);
    o.db.run("insert into part values (?, ?, ?, ?, ?, ?)", [`prt_${key}`, key, sid, at, at, JSON.stringify({ type: "text", text })]);
  };
  msg(u, t, { role: "user" }, ask);
  msg(a, t + 1, { role: "assistant", parentID: u, time: { created: t + 1, ...(done ? { completed: t + 500 } : {}) }, ...(done ? { finish: "stop" } : {}) }, reply);
}
// A reply's text written again in place, as OpenCode does while a turn runs.
function rewrite(o, sid, i, reply) {
  const a = id(sid, "msg", i * 2 + 1);
  if (o.v2) o.db.run("update session_message set data = json_set(data, '$.content[0].text', ?) where id = ?", [reply, a]);
  else o.db.run("update part set data = json_set(data, '$.text', ?) where message_id = ?", [reply, a]);
}
const drop = (o, sid) => o.db.run(`delete from ${o.root} where id = ?`, [sid]);
const FILL = "Tidy the checkout page and run its checks again. ".repeat(40);
// n turns, the quokka on every fiftieth, about 2 KB each.
function fill(o, sid, n, text = FILL) {
  add(o, sid);
  o.db.transaction(() => { for (let i = 1; i <= n; i++) put(o, sid, i, `Step ${i}.`, i % 50 === 0 ? `The quokka path is covered, step ${i}. ${text}` : `Done, step ${i}. ${text}`); })();
}
const addr = (o, sid) => ({ file: `${o.path}#${sid}`, harness: "opencode", db: o.path, oid: sid });

function server(opts = {}) {
  const s = createServer({ hash: "test", gen: `g-oc-${servers.length}`, ...opts });
  servers.push(s);
  return s;
}
let rid = 0;
const ask = async (srv, op, fields) => {
  const r = JSON.parse(await srv.handle({ id: ++rid, v: 1, op, ...fields }));
  expect(r.error).toBeUndefined();
  return r.ok;
};
const search = async (srv, o, sid, q) => (await ask(srv, "search", { ...addr(o, sid), q, stream: "pane-1", seq: ++rid, limit: 20000 })).matches.map((m) => `${m.n}${m.in}`);
const state = (srv, o, sid) => srv.searchIndexOf(addr(o, sid).file);
async function until(srv, what, ok) {
  for (let i = 0; i < 2000; i++) { if (ok()) return; await srv.sleep(5); }
  throw new Error(`not in time: ${what}`);
}
// Searches once, then waits until the index has a row for every turn. (It answers for the turns
// before the ones that still run: every read takes those again, and the scan has them.)
async function ready(srv, o, sid) {
  await search(srv, o, sid, "checkout");
  await until(srv, "the index", () => { const st = state(srv, o, sid); return st.off || (st.ready && !st.running); });
  const { count } = await ask(srv, "open", addr(o, sid));
  const st = state(srv, o, sid);
  expect([st.off, st.rows]).toEqual([null, count]);
  return st;
}
const oc = (op, path, sid, env = process.env) => spawnSync("sh", [script, op, path, sid], { encoding: "utf8", env });
const bytes = (path, sid, env) => oc("bytes", path, sid, env);
// A folder whose sqlite3 is this shell script, with $real the machine's own, for a PATH.
function sqlite(body) {
  const real = execFileSync("sh", ["-c", "command -v sqlite3"], { encoding: "utf8" }).trim();
  const bin = temp("bin");
  writeFileSync(join(bin, "sqlite3"), `#!/bin/sh\nreal='${real}'\n${body}\nexec "$real" "$@"\n`);
  chmodSync(join(bin, "sqlite3"), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

for (const layout of ["1.x", "2.x"]) {
  test(`${layout}: a very long OpenCode session gets a search index, and the next search is answered from it`, async () => {
    const o = database(layout);
    fill(o, LONG, 400);
    fill(o, SHORT, 12);
    let breaths = 0;
    const searchBreath = () => { breaths++; return new Promise((r) => setImmediate(r)); };
    const dir = join(temp("cache"), "search");
    const srv = server({ searchIndex: { dir, minBytes: 500 * KB }, searchSlice: 50, searchBreath });
    const want = ["50turn", "100turn", "150turn", "200turn", "250turn", "300turn", "350turn", "400turn"];
    // The first search is the scan's: eight slices of 50 turns.
    expect(await search(srv, o, LONG, "quokka")).toEqual(want);
    expect(breaths).toBe(8);
    await until(srv, "the index", () => state(srv, o, LONG).ready);
    expect(listIndexes(dir).map((g) => g.name)).toEqual([state(srv, o, LONG).name]);
    breaths = 0;
    expect(await search(srv, o, LONG, "quokka")).toEqual(want);
    // One ask of the index names the eight turns, and nothing is left to scan.
    expect(breaths).toBe(1);
    expect(state(srv, o, LONG)).toMatchObject({ cover: 400, rows: 400 });
  });

  test(`${layout}: a short OpenCode session in a large database gets no index`, async () => {
    const o = database(layout);
    fill(o, LONG, 400);
    fill(o, SHORT, 12);
    expect(statSync(o.path).size).toBeGreaterThan(500 * KB);
    const dir = join(temp("cache"), "search");
    const srv = server({ searchIndex: { dir, minBytes: 500 * KB } });
    expect(await search(srv, o, SHORT, "quokka")).toEqual([]);
    // Its own bytes are known: it was asked about, and is too small.
    await until(srv, "its bytes", () => state(srv, o, SHORT).bytes > 0);
    expect(state(srv, o, SHORT).bytes).toBeLessThan(40 * KB);
    expect(await search(srv, o, SHORT, "step 12")).toEqual(["12turn"]);
    await srv.sleep(50);
    expect(state(srv, o, SHORT)).toMatchObject({ open: false, ready: false, off: null });
    expect(existsSync(dir)).toBe(false);
  });

  test(`${layout}: opencode.sh bytes adds up the session's own rows, in bytes, by an index and with an sqlite3 that has no octet_length`, () => {
    const o = database(layout);
    fill(o, LONG, 30, "字".repeat(1000));
    fill(o, SHORT, 3);
    const rows = (sid) => (o.v2 ? ["session_message"] : ["message", "part"]).flatMap((t) => o.db.query(`select data from ${t} where session_id = ?`).all(sid)).reduce((n, r) => n + Buffer.byteLength(r.data), 0);
    expect(rows(LONG)).toBeGreaterThan(90000);
    for (const sid of [LONG, SHORT]) expect(bytes(o.path, sid)).toMatchObject({ status: 0, stdout: `${rows(sid)}\n` });
    expect(bytes(o.path, "ses_none")).toMatchObject({ status: 0, stdout: "0\n" });
    // sqlite3 before 3.43 (macOS 13, Ubuntu 22.04, Debian 12).
    const old = sqlite('case "$*" in *octet_length*) echo "Error: no such function: octet_length" >&2; exit 1 ;; esac');
    expect(bytes(o.path, LONG, old)).toMatchObject({ status: 0, stdout: `${rows(LONG)}\n` });
    // The plan never reads a table from its top.
    const log = join(temp("log"), "plan");
    const plan = sqlite(`for a in "$@"; do last=$a; done\ncase "$last" in *"sum("*) "$real" -readonly "${o.path}" "explain query plan $last" >> "${log}" ;; esac`);
    expect(bytes(o.path, LONG, plan).status).toBe(0);
    const text = readFileSync(log, "utf8");
    expect(text.match(/SEARCH \w+ USING INDEX \S+ \(session_id=\?\)/g)?.length).toBe(o.v2 ? 1 : 2);
    expect(text).not.toMatch(/SCAN (message|part|session_message)/);
  });

  test(`${layout}: a turn whose text is replaced after the index was built is found as the scan finds it`, async () => {
    const o = database(layout);
    fill(o, LONG, 60);
    // The last two turns still run, so every read takes them again (rewind).
    put(o, LONG, 61, "Step 61.", "A wombat draft.", { done: false });
    put(o, LONG, 62, "Step 62.", "Another wombat draft.", { done: false });
    const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: KB } });
    const scan = server();
    expect((await ready(srv, o, LONG)).rows).toBe(62);
    expect(state(srv, o, LONG).cover).toBeGreaterThan(50);
    expect(await search(srv, o, LONG, "wombat")).toEqual(["61turn", "62turn"]);
    const same = async (want) => {
      for (const [q, ns] of Object.entries(want)) {
        expect([q, await search(srv, o, LONG, q)]).toEqual([q, ns]);
        expect([q, await search(scan, o, LONG, q)]).toEqual([q, ns]);
      }
    };
    rewrite(o, LONG, 61, "The numbat path is covered.");
    // At once, while the index still has the old text, and again once it is up to date.
    await same({ numbat: ["61turn"], wombat: ["62turn"], quokka: ["50turn"] });
    await ready(srv, o, LONG);
    await same({ numbat: ["61turn"], wombat: ["62turn"], quokka: ["50turn"] });
    // An undo of a settled turn: another prompt in its place, and the count the same.
    for (const t of o.v2 ? ["session_message"] : ["message"]) o.db.run(`delete from ${t} where time_created >= ?`, [T0 + 60 * 1000]);
    put(o, LONG, 60, "Step 60, asked again.", "The bilby path is covered.", { k: 1 });
    await same({ bilby: ["60turn"], numbat: [], wombat: [], quokka: ["50turn"] });
    expect((await ready(srv, o, LONG)).rows).toBe(60);
    await same({ bilby: ["60turn"], numbat: [], wombat: [], quokka: ["50turn"] });
  });

  test(`${layout}: an index goes when its session is deleted and the database stays, in the server that reads it and in a later one`, async () => {
    const o = database(layout);
    fill(o, LONG, 60);
    fill(o, SHORT, 60);
    const dir = join(temp("cache"), "search");
    const srv = server({ searchIndex: { dir, minBytes: KB } });
    const a = await ready(srv, o, LONG);
    const b = await ready(srv, o, SHORT);
    expect(listIndexes(dir).map((g) => g.name).sort()).toEqual([a.name, b.name].sort());
    drop(o, LONG);
    expect((await ask(srv, "open", addr(o, LONG))).count).toBe(0);
    expect(listIndexes(dir).map((g) => g.name)).toEqual([b.name]);
    expect(await search(srv, o, LONG, "quokka")).toEqual([]);
    srv.close();
    // The other one is deleted while no server runs. A server that cannot ask leaves its index;
    // the next one that can removes it on its first read, whatever session that read is of.
    drop(o, SHORT);
    const other = database(layout);
    fill(other, LONG, 2);
    const blind = server({ searchIndex: { dir, minBytes: 1e9 }, env: sqlite(`case "$*" in *"${SHORT}"*) exit 1 ;; esac`) });
    await ask(blind, "open", addr(other, LONG));
    await blind.sleep(300);
    expect(listIndexes(dir).length).toBe(1);
    blind.close();
    const later = server({ searchIndex: { dir, minBytes: 1e9 } });
    await ask(later, "open", addr(other, LONG));
    await until(later, "the index gone", () => listIndexes(dir).length === 0);
  });
}

test("the only turn of a session still running, then deleted, leaves no index", async () => {
  const o = database("2.x");
  add(o, LONG);
  put(o, LONG, 1, "Step 1.", `The quokka path. ${FILL}`, { done: false });
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: KB } });
  await ready(srv, o, LONG);
  drop(o, LONG);
  expect((await ask(srv, "open", addr(o, LONG))).count).toBe(0);
  expect(listIndexes(dir)).toEqual([]);
});

test("the index of a session that is still there stays when a later server tidies the folder", async () => {
  const o = database("1.x");
  fill(o, LONG, 60);
  const dir = join(temp("cache"), "search");
  const first = server({ searchIndex: { dir, minBytes: KB } });
  const made = await ready(first, o, LONG);
  first.close();
  const asked = [];
  const srv = server({ searchIndex: { dir, minBytes: 1e9, rows: async (op, db, sid) => { asked.push([op, db, sid]); return 1; } } });
  fill(o, SHORT, 2);
  await ask(srv, "open", addr(o, SHORT));
  await until(srv, "the ask", () => asked.length > 0);
  await srv.sleep(20);
  expect(asked).toEqual([["has", o.path, LONG]]);
  expect(listIndexes(dir).map((g) => g.name)).toEqual([made.name]);
});

test("a session's bytes are asked for only by a search, never waited for, and at most every ten minutes while it is too small", async () => {
  const o = database("2.x");
  fill(o, LONG, 20);
  let clock = T0;
  const asked = [];
  const answers = [];
  const rows = (op) => { asked.push(op); return new Promise((resolve, reject) => answers.push({ resolve, reject })); };
  const srv = server({ now: () => clock, searchIndex: { dir: join(temp("cache"), "search"), minBytes: 500 * KB, rows } });
  await ask(srv, "open", addr(o, LONG));
  expect(asked).toEqual([]);
  // Searches answer while the ask is out, and none asks again.
  for (let i = 0; i < 3; i++) expect(await search(srv, o, LONG, "step 7.")).toEqual(["7turn"]);
  expect(asked).toEqual(["bytes"]);
  answers[0].resolve(100 * KB);
  await srv.sleep(10);
  clock += 9 * 60000;
  put(o, LONG, 21, "Step 21.", "Done.");
  expect(await search(srv, o, LONG, "step 21.")).toEqual(["21turn"]);
  expect(asked.length).toBe(1);
  // Ten minutes after the answer it is asked again. One that fails is no index, and no error.
  clock += 60000;
  await search(srv, o, LONG, "step 7.");
  expect(asked.length).toBe(2);
  answers[1].reject(new Error("the database is locked"));
  await srv.sleep(10);
  expect(await search(srv, o, LONG, "step 7.")).toEqual(["7turn"]);
  expect(state(srv, o, LONG)).toMatchObject({ open: false, off: null });
  expect(asked.length).toBe(2);
  // Large enough now: the index is built with no further search, and the bytes not asked again.
  clock += 10 * 60000;
  await search(srv, o, LONG, "step 7.");
  answers[2].resolve(600 * KB);
  await until(srv, "the index", () => state(srv, o, LONG).ready);
  clock += 60 * 60000;
  expect(await search(srv, o, LONG, "step 7.")).toEqual(["7turn"]);
  expect(asked.filter((op) => op === "bytes").length).toBe(3);
});

test("a server that let go of the session, or closed, while its bytes were asked for builds nothing", async () => {
  const o = database("2.x");
  fill(o, LONG, 20);
  fill(o, SHORT, 20);
  const answers = [];
  const rows = () => new Promise((resolve) => answers.push(resolve));
  let clock = T0;
  const dir = join(temp("cache"), "search");
  const srv = server({ now: () => clock, keepBytes: 1, searchIndex: { dir, minBytes: KB, rows } });
  await search(srv, o, LONG, "step 7.");
  // A search of another session past the memory budget lets the first one go.
  clock += 120000;
  await search(srv, o, SHORT, "step 7.");
  expect(state(srv, o, LONG)).toBe(null);
  answers[0](1e9);
  await srv.sleep(50);
  expect(existsSync(dir)).toBe(false);
  // Nor is it asked about again, with no search of it.
  expect(answers.length).toBe(2);
  srv.close();
  answers[1](1e9);
  await srv.sleep(50);
  expect(existsSync(dir)).toBe(false);
});

test("where the bytes cannot be asked for, the scan answers and nothing is written", async () => {
  const o = database("1.x");
  fill(o, LONG, 60);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: KB }, env: sqlite('case "$*" in *"sum("*) echo "Error: database is locked" >&2; exit 5 ;; esac') });
  for (let i = 0; i < 2; i++) expect(await search(srv, o, LONG, "quokka")).toEqual(["50turn"]);
  await srv.sleep(300);
  expect(state(srv, o, LONG)).toMatchObject({ open: false, off: null, bytes: 0 });
  expect(existsSync(dir)).toBe(false);
  // The script says so by its exit, for a file that is no database, one that is not there, and a bad id.
  const none = join(temp("none"), "opencode.db");
  expect(bytes(none, LONG)).toMatchObject({ status: 3, stdout: "" });
  writeFileSync(none, "not a database, but in its place");
  expect(bytes(none, LONG).status).not.toBe(0);
  expect(bytes(none, LONG).stdout).toBe("");
  expect(bytes(o.path, "x'; drop table part").status).toBe(2);
});

test("bytes asked for before the session was read again from its top do not count for what it is now", async () => {
  const o = database("2.x");
  fill(o, LONG, 20);
  const answers = [];
  const rows = () => new Promise((resolve) => answers.push(resolve));
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: KB, rows } });
  await search(srv, o, LONG, "step 7.");
  // An undo puts another prompt in the last one's place.
  o.db.run("delete from session_message where time_created >= ?", [T0 + 20 * 1000]);
  put(o, LONG, 20, "Step 20, asked again.", "Done.", { k: 1 });
  expect((await ask(srv, "open", addr(o, LONG))).count).toBe(20);
  answers[0](1e9);
  await srv.sleep(50);
  expect([answers.length, existsSync(dir)]).toEqual([1, false]);
  // The next search asks for them anew.
  await search(srv, o, LONG, "step 7.");
  expect(answers.length).toBe(2);
});

// 1.x's tables put beside a 2.x database's, as one that 2.x migrated keeps them.
function migrated() {
  const o = database("2.x");
  const old = database("1.x");
  for (const { sql } of old.db.query("select sql from sqlite_master where sql is not null order by type desc").all()) o.db.run(sql);
  return { o, old: { ...o, v2: false, root: "session" } };
}

test("opencode.sh bytes and has give no answer when the look at the tables fails", () => {
  const { o } = migrated();
  fill(o, LONG, 3);
  for (const op of ["bytes", "has"]) {
    expect(Number(oc(op, o.path, LONG).stdout)).toBeGreaterThan(0);
    // A database locked for the first look and free again for the next.
    const r = oc(op, o.path, LONG, sqlite('case "$*" in *sqlite_master*) echo "Error: database is locked" >&2; exit 5 ;; esac'));
    expect([op, r.stdout, r.status === 0]).toEqual([op, "", false]);
    // A database with no table of OpenCode's says nothing of a session.
    const empty = join(temp("empty"), "opencode.db");
    const db = new Database(empty);
    db.run("create table other (x)");
    db.close();
    const none = oc(op, empty, LONG);
    expect([op, none.stdout, none.status === 0]).toEqual([op, "", false]);
  }
});

test("a session that is only in the 1.x tables of a 2.x database is still there, and has the bytes a read of it finds", () => {
  const { o, old } = migrated();
  fill(old, LONG, 3);
  fill(o, SHORT, 3);
  const said = (op, sid) => oc(op, o.path, sid).stdout.trim();
  expect([said("has", LONG), said("has", SHORT), said("has", "ses_none")]).toEqual(["1", "1", "0"]);
  // A read goes by 2.x's tables once they are there, and finds no prompt of it.
  const read = spawnSync("sh", [script, "read", o.path, LONG, "0", "40"], { encoding: "utf8" }).stdout;
  expect(JSON.parse(read.split("\n")[0]).size).toBe(0);
  expect(said("bytes", LONG)).toBe("0");
  expect(Number(said("bytes", SHORT))).toBeGreaterThan(3 * KB);
  // 1.19 has an empty session_message and no session_v2: a read goes by the 1.x tables.
  o.db.run("drop table session_message");
  o.db.run("drop table session_v2");
  o.db.run("create table session_message (id text primary key, session_id text, data text)");
  expect(said("has", LONG)).toBe("1");
  expect(Number(said("bytes", LONG))).toBeGreaterThan(3 * KB);
});

// A folder with the indexes of LONG and SHORT that an earlier server made, and a server on it
// that has read another session, so it asks about them: asked has { sid, resolve, reject }.
async function asking(opts = {}) {
  const o = database("1.x");
  fill(o, LONG, 10);
  fill(o, SHORT, 10);
  const dir = join(temp("cache"), "search");
  const first = server({ searchIndex: { dir, minBytes: KB } });
  const names = { [LONG]: (await ready(first, o, LONG)).name, [SHORT]: (await ready(first, o, SHORT)).name };
  first.close();
  await opts.before?.(dir, names);
  const asked = [];
  const rows = (_op, _db, sid) => new Promise((resolve, reject) => asked.push({ sid, resolve, reject }));
  const srv = server({ searchIndex: { dir, minBytes: 1e9, rows } });
  const other = database("1.x");
  fill(other, "ses_0003other", 2);
  await ask(srv, "open", addr(other, "ses_0003other"));
  await until(srv, "the first ask", () => asked.length === 1);
  const rest = asked[0].sid === LONG ? SHORT : LONG;
  const left = () => readdirSync(dir).sort();
  return { o, dir, names, asked, srv, rest, left };
}

test("an index another server removes while a session is asked about does not come back as an empty file", async () => {
  const { dir, names, asked, srv, rest, left } = await asking();
  rmSync(join(dir, names[rest]));
  asked[0].resolve(1);
  await srv.sleep(50);
  expect(left()).toEqual([names[asked[0].sid]]);
  expect(asked.length).toBe(1);
});

test("an ask that fails leaves its index, and the next index is asked about all the same", async () => {
  const { names, asked, srv, rest, left } = await asking();
  asked[0].reject(new Error("the database is locked"));
  await until(srv, "the second ask", () => asked.length === 2);
  asked[1].resolve(0);
  await until(srv, "the second gone", () => left().length === 1);
  expect([asked[1].sid, left()]).toEqual([rest, [names[asked[0].sid]]]);
});

test("a deleted session's index stays while another server has it open, and when this one closed before the answer", async () => {
  const Db = await probe();
  const a = await asking();
  const db = new Db(join(a.dir, a.names[a.asked[0].sid]));
  db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; UPDATE meta SET v = v");
  a.asked[0].resolve(0);
  await until(a.srv, "the second ask", () => a.asked.length === 2);
  expect(existsSync(join(a.dir, a.names[a.asked[0].sid]))).toBe(true);
  db.close();
  const b = await asking();
  b.srv.close();
  b.asked[0].resolve(0);
  await new Promise((r) => setTimeout(r, 50));
  expect(b.left()).toEqual(Object.values(b.names).sort());
});

test("an index with no session id in it, from before the id was kept, is given it when it is opened", async () => {
  const o = database("2.x");
  fill(o, LONG, 10);
  const dir = join(temp("cache"), "search");
  const run = async () => { const srv = server({ searchIndex: { dir, minBytes: KB } }); const st = await ready(srv, o, LONG); srv.close(); return st; };
  const { name } = await run();
  const meta = (sql) => { const db = new Database(join(dir, name)); try { return db.query(sql).all(); } finally { db.close(); } };
  meta("delete from meta where k = 'oid'");
  expect(meta("select v from meta where k = 'oid'")).toEqual([]);
  expect((await run()).wrote).toBe(0);
  expect(meta("select v from meta where k = 'oid'")).toEqual([{ v: LONG }]);
});

test("opening one index also asks about the others, so a deleted session's does not wait for the hourly look", async () => {
  const o = database("1.x");
  fill(o, LONG, 10);
  fill(o, SHORT, 10);
  const dir = join(temp("cache"), "search");
  const first = server({ searchIndex: { dir, minBytes: KB } });
  const { name } = await ready(first, o, LONG);
  first.close();
  let there = 1;
  let looks = 0;
  const rows = async (op) => { if (op === "bytes") return 1e9; looks++; return there; };
  const srv = server({ now: () => T0, searchIndex: { dir, minBytes: KB, rows, maxAgeMs: 1e15 } });
  await ask(srv, "open", addr(o, SHORT));
  await until(srv, "the first look", () => looks === 1);
  there = 0;
  const made = await ready(srv, o, SHORT);
  await until(srv, "the index gone", () => !existsSync(join(dir, name)));
  expect(listIndexes(dir).map((g) => g.name)).toEqual([made.name]);
});
