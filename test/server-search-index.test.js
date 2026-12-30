// bun test: the session server's search index (mods/agent-threads/server/searchindex.js). A
// session past a size gets a trigram index in the server's cache folder, built in the
// background; a search is answered from it once it is ready and by the scan until then, and
// its matches are the scan's own. It follows the session as it grows, is made again when the
// session file is replaced, is left alone where SQLite cannot hold one, and keeps its folder
// within a size. It writes only for a search and stands back for requests, goes when its
// session file does, and leaves another server's open index alone. The last test runs it
// under Node, as the daemon does. Small synthetic sessions, with the size it starts at forced low.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPlace, searchTexts } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { INDEX_V, MIN_BYTES, cacheDir, indexable, listIndexes, probe, tidy } from "../mods/agent-threads/server/searchindex.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = (name) => { const d = mkdtempSync(join(tmpdir(), `threads-srv-index-${name}-`)); dirs.push(d); return d; };

const SID = "00000000-0000-4000-8000-000000000061";
const at = (i) => `2026-11-02T${String(9 + Math.floor(i / 3600)).padStart(2, "0")}:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
const uuid = (i, k = 0) => `00000000-0000-4000-9000-${String(k * 1000000 + i).padStart(12, "0")}`;
const prompt = (i, text, k = 0) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "user", message: { role: "user", content: text }, uuid: uuid(i, k), timestamp: at(i) });
const answer = (i, text, k = 0) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${k}_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: uuid(500000 + i, k), timestamp: at(i) });

// Turn i of a session: cart on every third prompt, Refund on every fifth reply, and a few
// lines with capitals, accents, other scripts, quotes and a backslash.
const ODD = { 7: 'She said "ship it" and left', 11: "ΟΔΟΣ ΑΘΗΝΑΣ and İstanbul", 13: "naïve café, 東京タワー", 17: "a path C:\\shop\\till.js", 19: "port11754x and 9117542" };
function lines(from, to, k = 0) {
  const out = [];
  for (let i = from; i <= to; i++) {
    out.push(prompt(i, i % 3 === 0 ? `Fix the cart total, step ${i}.` : `Tidy the checkout page, step ${i}.`, k));
    out.push(answer(i, ODD[i] ?? (i % 5 === 0 ? `Done. The Refund path is covered, step ${i}.` : `Done, step ${i}.`), k));
  }
  return out;
}
function session(n, k = 0) {
  const file = join(temp("session"), `${SID}.jsonl`);
  writeFileSync(file, `${lines(1, n, k).join("\n")}\n`);
  return file;
}
function server(opts = {}) {
  const s = createServer({ hash: "test", gen: "g-index", ...opts });
  servers.push(s);
  return s;
}
let rid = 0;
const addr = (file) => ({ file, harness: "claude" });
const ask = async (srv, op, fields) => JSON.parse(await srv.handle({ id: ++rid, v: 1, op, ...fields }));
// Every page of a search, as { ns, places, pages }.
async function all(srv, file, q, limit) {
  const seq = ++rid;
  const ns = [];
  const places = [];
  let after;
  let pages = 0;
  for (;;) {
    const r = await ask(srv, "search", { ...addr(file), q, stream: "pane-1", seq, after, limit });
    expect(r.error).toBeUndefined();
    pages++;
    for (const m of r.ok.matches) { ns.push(m.n); places.push(m.in); }
    if (r.ok.next == null) return { ns, places, pages, last: r.ok };
    after = r.ok.next;
  }
}
// Asks once (which starts the index) and waits until the index covers the whole session.
async function ready(srv, file) {
  await ask(srv, "search", { ...addr(file), q: "cart", stream: "warm", seq: ++rid });
  for (let i = 0; i < 2000; i++) {
    const st = srv.searchIndexOf(file);
    if (st?.off) throw new Error(`no index: ${st.off}`);
    if (st?.ready && !st.running) {
      const r = await ask(srv, "open", { ...addr(file) });
      if (srv.searchIndexOf(file).cover === r.ok.count) return srv.searchIndexOf(file);
    }
    await srv.sleep(5);
  }
  throw new Error("the index was not ready in time");
}
const QUERIES = ["cart", "CART", "refund", "step 1", "step 17.", "checkout page", "nothing here", '"ship it"', 'said "ship', "οδος", "ΑΘΗΝΑΣ", "İstanbul", "istanbul", "café", "東京タワー", "C:\\shop", "11754", "ep ", "t.\n", "ca", "x", "a\u0000b"];

test("this runtime can hold a trigram index, and a query of under three characters or with a NUL is left to the scan", async () => {
  expect(await probe()).toBeInstanceOf(Function);
  expect(indexable("car")).toBe(true);
  expect(indexable("東京タ")).toBe(true);
  expect(indexable("ca")).toBe(false);
  expect(indexable("😀😀")).toBe(false);
  expect(indexable("a\u0000bc")).toBe(false);
  expect(MIN_BYTES).toBeGreaterThanOrEqual(50 * 1024 * 1024);
});

test("the texts the index keeps for a row are the ones a search of that row looks at", () => {
  const turn = (n, prompt, reply, more = {}) => ({ n, prompt, after: [reply], finals: [], ...more });
  const turns = [
    turn(1, "Which colour for the Banner?", "Asking.", { answeredIn: 3 }),
    turn(2, "", "A background note about Kiwis", { self: true }),
    turn(3, "Teal", "Painted it Teal, as asked.", { sender: { name: "Reviewer" } }),
    turn(4, "Next: the footer", "Footer done.", { answeredBy: 3 }),
    turn(5, "Lone turn", "Nothing else."),
  ];
  for (const t of turns) {
    const texts = searchTexts(turns, t).map((x) => x.toLowerCase());
    for (const q of ["banner", "kiwis", "teal", "painted", "reviewer", "footer", "lone", "asking", "nothing", "zebra", "as asked", "Which"]) {
      expect([t.n, q, texts.some((x) => x.includes(q.toLowerCase()))]).toEqual([t.n, q, matchPlace(turns, t, q) != null]);
    }
  }
});

test("a session past the size gets an index in the cache folder, and its matches are the scan's", async () => {
  const file = session(120);
  const dir = join(temp("cache"), "search");
  const scan = server();
  const srv = server({ searchIndex: { dir, minBytes: 1 }, searchSlice: 20 });
  // Until the index is ready the scan answers, with the same matches.
  expect((await all(srv, file, "cart")).ns).toEqual((await all(scan, file, "cart")).ns);
  const st = await ready(srv, file);
  expect(st.rows).toBe(120);
  expect(st.wrote).toBe(120);
  expect(readdirSync(dir).filter((n) => n === st.name)).toEqual([st.name]);
  expect(st.name.endsWith(`.v${INDEX_V}.sqlite`)).toBe(true);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, st.name)).mode & 0o777).toBe(0o600);
  for (const q of QUERIES) {
    for (const limit of [undefined, 7]) {
      const want = await all(scan, file, q, limit);
      const got = await all(srv, file, q, limit);
      expect([q, got.ns, got.places, got.pages]).toEqual([q, want.ns, want.places, want.pages]);
      expect(got.last.scanned).toBe(want.last.scanned);
    }
  }
  // The session's own folder holds the transcript and nothing else.
  expect(readdirSync(join(file, ".."))).toEqual([`${SID}.jsonl`]);
});

test("a search the index answers looks at the turns the index names, not at every turn", async () => {
  const file = session(400);
  let breaths = 0;
  const searchBreath = () => { breaths++; return new Promise((r) => setImmediate(r)); };
  const scan = server({ searchSlice: 50, searchBreath });
  await all(scan, file, "step 77.");
  expect(breaths).toBe(8);
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1 }, searchSlice: 50, searchBreath });
  await ready(srv, file);
  breaths = 0;
  expect((await all(srv, file, "step 77.")).ns).toEqual([77]);
  expect(breaths).toBe(1);
  // Two characters are the scan's, with the index there.
  breaths = 0;
  await all(srv, file, "77");
  expect(breaths).toBe(8);
});

test("a session under the size, and a server given no folder, get no index", async () => {
  const file = session(30);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: 50 * 1024 * 1024 } });
  expect((await all(srv, file, "cart")).ns.length).toBe(10);
  await srv.sleep(30);
  expect(srv.searchIndexOf(file)).toMatchObject({ open: false, ready: false, off: null });
  expect(existsSync(dir)).toBe(false);
  const plain = server();
  expect((await all(plain, file, "cart")).ns.length).toBe(10);
  await plain.sleep(30);
  expect(plain.searchIndexOf(file)).toMatchObject({ open: false, off: null });
});

test("the index follows the session as it grows, and a new turn is found before the index has it", async () => {
  const file = session(60);
  const scan = server();
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1 } });
  await ready(srv, file);
  appendFileSync(file, `${lines(61, 75).join("\n")}\n`);
  // Right after the read: the newest turns are the scan's, the older ones the index's.
  const got = await all(srv, file, "cart");
  expect(got.ns).toEqual((await all(scan, file, "cart")).ns);
  expect(got.ns.at(-1)).toBe(75);
  const st = await ready(srv, file);
  expect(st.rows).toBe(75);
  // Only the turns that are new or changed were written: far fewer than all of them again.
  expect(st.wrote).toBeGreaterThanOrEqual(75);
  expect(st.wrote).toBeLessThan(60 + 2 * 16);
  for (const q of ["cart", "step 7", "refund", "step 75."]) expect([q, (await all(srv, file, q)).ns]).toEqual([q, (await all(scan, file, q)).ns]);
});

test("a later server uses the index a first one made, and writes only what changed", async () => {
  const file = session(80);
  const dir = join(temp("cache"), "search");
  const first = server({ searchIndex: { dir, minBytes: 1 } });
  const made = await ready(first, file);
  first.close();
  appendFileSync(file, `${lines(81, 84).join("\n")}\n`);
  const srv = server({ searchIndex: { dir, minBytes: 1 }, gen: "g-index-2" });
  const st = await ready(srv, file);
  expect(st.name).toBe(made.name);
  expect(st.rows).toBe(84);
  expect(st.wrote).toBeLessThanOrEqual(6);
  const scan = server();
  for (const q of ["cart", "refund", "step 8"]) expect([q, (await all(srv, file, q)).ns]).toEqual([q, (await all(scan, file, q)).ns]);
});

test("a session file that is replaced gets a new index, in a running server and in a later one", async () => {
  const file = session(50);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: 1 } });
  await ready(srv, file);
  expect((await all(srv, file, "step 50.")).ns).toEqual([50]);
  // Another session under the same name: other ids, fewer turns, other words.
  writeFileSync(file, `${lines(1, 20, 1).map((l) => l.replaceAll("cart", "basket")).join("\n")}\n`);
  expect((await all(srv, file, "step 50.")).ns).toEqual([]);
  const st = await ready(srv, file);
  expect(st.rows).toBe(20);
  expect((await all(srv, file, "cart")).ns).toEqual([]);
  expect((await all(srv, file, "basket")).ns).toEqual([3, 6, 9, 12, 15, 18]);
  srv.close();
  // Replaced again while no server ran.
  writeFileSync(file, `${lines(1, 30, 2).join("\n")}\n`);
  const later = server({ searchIndex: { dir, minBytes: 1 }, gen: "g-index-3" });
  const st2 = await ready(later, file);
  expect(st2.rows).toBe(30);
  expect(st2.wrote).toBe(30);
  expect((await all(later, file, "basket")).ns).toEqual([]);
  expect((await all(later, file, "cart")).ns).toEqual([3, 6, 9, 12, 15, 18, 21, 24, 27, 30]);
  expect(listIndexes(dir).length).toBe(1);
});

test("where SQLite cannot hold a trigram index the server scans and writes nothing", async () => {
  const file = session(40);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: 1, sqlite: async () => null } });
  const scan = server();
  for (const q of ["cart", "refund"]) expect((await all(srv, file, q)).ns).toEqual((await all(scan, file, q)).ns);
  await srv.sleep(20);
  expect(srv.searchIndexOf(file)).toMatchObject({ off: "sqlite", open: false, cover: 0 });
  expect(existsSync(dir)).toBe(false);
  // A module that throws when asked for is the same.
  const broken = server({ searchIndex: { dir, minBytes: 1, sqlite: () => Promise.reject(new Error("no such module")) }, gen: "g-index-4" });
  expect((await all(broken, file, "cart")).ns).toEqual((await all(scan, file, "cart")).ns);
  await broken.sleep(20);
  expect(broken.searchIndexOf(file).off).toBe("sqlite");
});

test("an index that stops working is dropped, its file removed, and the scan gives the answer", async () => {
  const file = session(90);
  const dir = join(temp("cache"), "search");
  const Db = await probe();
  let broken = false;
  // A database whose search fails once broken is set.
  class Failing extends Db {
    prepare(sql) {
      const st = super.prepare(sql);
      if (!sql.includes("MATCH")) return st;
      return { all: (...args) => { if (broken) throw new Error("disk I/O error"); return st.all(...args); } };
    }
  }
  const srv = server({ searchIndex: { dir, minBytes: 1, sqlite: async () => Failing } });
  const st = await ready(srv, file);
  const scan = server();
  expect((await all(srv, file, "refund")).ns).toEqual((await all(scan, file, "refund")).ns);
  broken = true;
  for (const q of ["cart", "refund", "step 9"]) expect([q, (await all(srv, file, q)).ns]).toEqual([q, (await all(scan, file, q)).ns]);
  expect(srv.searchIndexOf(file)).toMatchObject({ off: "error", open: false, cover: 0 });
  expect(readdirSync(dir).filter((n) => n.startsWith(st.name))).toEqual([]);
});

test("a file in the index's place that is no database is made again, and one another server holds is left alone", async () => {
  const file = session(40);
  const dir = join(temp("cache"), "search");
  const first = server({ searchIndex: { dir, minBytes: 1 } });
  const made = await ready(first, file);
  // A second server while the first holds the index: it scans, and the file stays.
  const second = server({ searchIndex: { dir, minBytes: 1 }, gen: "g-index-5" });
  const scan = server();
  expect((await all(second, file, "cart")).ns).toEqual((await all(scan, file, "cart")).ns);
  await second.sleep(30);
  expect(second.searchIndexOf(file)).toMatchObject({ off: "open", open: false });
  expect((await all(first, file, "cart")).ns).toEqual((await all(scan, file, "cart")).ns);
  expect(first.searchIndexOf(file).cover).toBe(40);
  first.close();
  second.close();
  writeFileSync(join(dir, made.name), "not a database, but in its place");
  const third = server({ searchIndex: { dir, minBytes: 1 }, gen: "g-index-6" });
  const st = await ready(third, file);
  expect(st.wrote).toBe(40);
  expect((await all(third, file, "refund")).ns).toEqual((await all(scan, file, "refund")).ns);
});

test("a turn with more text than a row may hold is looked at directly, so no match is lost", async () => {
  const file = session(60);
  const scan = server();
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1, rowMax: 44 } });
  const st = await ready(srv, file);
  expect(st.big.length).toBeGreaterThan(5);
  expect(st.big.length).toBeLessThan(60);
  for (const q of QUERIES) expect([q, (await all(srv, file, q, 5)).ns]).toEqual([q, (await all(scan, file, q, 5)).ns]);
});

test("a session whose index would not fit the folder gets none", async () => {
  const file = session(40);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: 1, capBytes: 512 } });
  expect((await all(srv, file, "cart")).ns.length).toBe(13);
  await srv.sleep(30);
  expect(srv.searchIndexOf(file)).toMatchObject({ off: "disk", open: false });
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
});

test("the folder lets go of old versions, of indexes unused for two weeks, then of the least recently used past its size", () => {
  const dir = temp("tidy");
  const now = Date.parse("2026-11-20T12:00:00Z");
  const put = (name, bytes, daysAgo) => {
    writeFileSync(join(dir, name), "x".repeat(bytes));
    const t = new Date(now - daysAgo * 86400000);
    utimesSync(join(dir, name), t, t);
  };
  const id = (c) => c.repeat(32);
  put(`${id("a")}.v${INDEX_V}.sqlite`, 400, 1);
  put(`${id("a")}.v${INDEX_V}.sqlite-wal`, 100, 20);
  put(`${id("b")}.v${INDEX_V}.sqlite`, 300, 3);
  put(`${id("c")}.v${INDEX_V}.sqlite`, 300, 2);
  put(`${id("d")}.v${INDEX_V}.sqlite`, 50, 15);
  put(`${id("e")}.v${INDEX_V + 1}.sqlite`, 50, 0);
  put(`${id("0")}.v${INDEX_V - 1}.sqlite`, 50, 0);
  put(`${id("f")}.v${INDEX_V}.sqlite`, 300, 30);
  put("notes.txt", 5000, 40);
  // Unused for two weeks (d), an older version (0); f is old but open in this server, and a
  // newer version's (e) is left to the server of that version.
  const E = `${id("e")}.v${INDEX_V + 1}.sqlite`;
  expect(tidy(dir, { cap: 100000, now, keep: [`${id("f")}.v${INDEX_V}.sqlite`] })).toBe(1450);
  expect(readdirSync(dir).sort()).toEqual([`${id("a")}.v${INDEX_V}.sqlite`, `${id("a")}.v${INDEX_V}.sqlite-wal`, `${id("b")}.v${INDEX_V}.sqlite`, `${id("c")}.v${INDEX_V}.sqlite`, E, `${id("f")}.v${INDEX_V}.sqlite`, "notes.txt"].sort());
  // Over its size: the least recently used go (b, then c), never the open one, never a file that is not an index.
  expect(tidy(dir, { cap: 900, now, keep: [`${id("f")}.v${INDEX_V}.sqlite`, E] })).toBe(850);
  expect(readdirSync(dir).sort()).toEqual([`${id("a")}.v${INDEX_V}.sqlite`, `${id("a")}.v${INDEX_V}.sqlite-wal`, E, `${id("f")}.v${INDEX_V}.sqlite`, "notes.txt"].sort());
  // A folder that is a link is not tidied.
  const link = join(temp("link"), "search");
  symlinkSync(dir, link);
  expect(tidy(link, { cap: 0, now })).toBe(0);
  expect(readdirSync(dir).length).toBe(5);
});

test("the cache folder is the user's own, by XDG_CACHE_HOME or the home", () => {
  expect(cacheDir({ XDG_CACHE_HOME: "/x/cache", HOME: "/h" })).toBe("/x/cache/agent-threads/search");
  expect(cacheDir({ XDG_CACHE_HOME: "relative", HOME: "/h" })).toBe(process.platform === "darwin" ? "/h/Library/Caches/agent-threads/search" : "/h/.cache/agent-threads/search");
});

test("a query on many turns is handed back to the scan after the index's first answer", async () => {
  const file = session(400);
  let breaths = 0;
  const searchBreath = () => { breaths++; return new Promise((r) => setImmediate(r)); };
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1 }, searchSlice: 50, searchBreath });
  await ready(srv, file);
  const scan = server();
  breaths = 0;
  // "step" is on every turn: one answer of 32 turns from the index, then the scan's 7 slices of 50.
  const got = await all(srv, file, "step");
  expect(got.ns).toEqual((await all(scan, file, "step")).ns);
  expect(got.ns.length).toBe(400);
  expect(breaths).toBe(8);
  // In pages, each page starts with the index again and is still the scan's page.
  const paged = await all(srv, file, "step", 30);
  expect([paged.ns, paged.pages]).toEqual([got.ns, (await all(scan, file, "step", 30)).pages]);
});

test("a query on few turns of a long session is answered from the index in several asks, with a pause between that a cancel ends it in", async () => {
  // 1,400 turns with "quokka" on every twentieth: 70 turns, one in 20, so the index goes on answering.
  const file = join(temp("session"), `${SID}.jsonl`);
  const out = [];
  for (let i = 1; i <= 1400; i++) out.push(prompt(i, `Tidy the checkout page, step ${i}.`), answer(i, i % 20 === 0 ? `The quokka path is covered, step ${i}.` : `Done, step ${i}.`));
  writeFileSync(file, `${out.join("\n")}\n`);
  let breaths = 0;
  const at = new Map();
  const searchBreath = async () => { breaths++; await at.get(breaths)?.(); await new Promise((r) => setImmediate(r)); };
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1 }, searchSlice: 10, searchBreath });
  await ready(srv, file);
  breaths = 0;
  // Each ask names 10 turns (200 turns of the session): seven asks, a pause after each, and no
  // scan (every turn is the index's).
  const got = await all(srv, file, "quokka");
  expect(got.ns).toEqual(Array.from({ length: 70 }, (_, i) => (i + 1) * 20));
  expect(got.ns).toEqual((await all(server(), file, "quokka")).ns);
  expect([got.last.scanned, breaths]).toEqual([1400, 7]);
  // In its second pause the connection cancels it: it answers cancelled and asks the index no more.
  const conn = srv.connection();
  const sent = async (req) => JSON.parse(await conn.handle({ v: 1, ...req }));
  breaths = 0;
  let cancelled;
  at.set(2, async () => { cancelled = await sent({ id: "c", op: "cancel", target: "s" }); });
  const r = await sent({ id: "s", op: "search", ...addr(file), q: "quokka", stream: "pane-c", seq: ++rid });
  expect(cancelled.ok).toEqual({ target: "s", found: true });
  expect(r.error?.code).toBe("cancelled");
  await new Promise((r2) => setTimeout(r2, 50));
  expect(breaths).toBe(2);
  at.clear();
  // A pause that outlasts its deadline by a second ends it the same way, as a timeout.
  let release;
  at.set(1, () => new Promise((r2) => { release = r2; }));
  breaths = 0;
  const late = await sent({ id: "d", op: "search", ...addr(file), q: "quokka", stream: "pane-c", seq: ++rid, deadline_ms: 150 });
  expect(late.error?.code).toBe("timeout");
  release?.();
  await new Promise((r2) => setTimeout(r2, 50));
  expect(breaths).toBeLessThanOrEqual(1);
});

test("turns too long for a row are looked at a slice at a time, with a pause between, and a build of rows with little text pauses by its rows", async () => {
  // Every one of 1,400 turns has more text than a row may hold: the index names them all.
  const file = join(temp("session"), `${SID}.jsonl`);
  const out = [];
  for (let i = 1; i <= 1400; i++) out.push(prompt(i, `Tidy the checkout page, step ${i}.`), answer(i, i % 20 === 0 ? `The quokka path is covered, step ${i}.` : `Done, step ${i}.`));
  writeFileSync(file, `${out.join("\n")}\n`);
  let breaths = 0;
  const searchBreath = async () => { breaths++; await new Promise((r) => setImmediate(r)); };
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1, rowMax: 1, sliceChars: 1e9, sliceRows: 100 }, searchSlice: 10, searchBreath });
  const st = await ready(srv, file);
  expect(st.big.length).toBe(1400);
  // The build ended a slice every 100 rows, though no slice had 1e9 characters.
  expect(st.slices).toBeGreaterThanOrEqual(13);
  breaths = 0;
  const got = await all(srv, file, "wombat");
  expect(got.ns).toEqual([]);
  expect(got.last.scanned).toBe(1400);
  // 10 turns, then a pause, to the end: never all 1,400 in one stretch.
  expect(breaths).toBeGreaterThanOrEqual(139);
  expect((await all(srv, file, "quokka")).ns).toEqual((await all(server(), file, "quokka")).ns);
});

test("a build stands back while a request is answered, so a search during one is not slowed", async () => {
  const file = session(400);
  const seen = [];
  let srv = null;
  const searchBreath = () => {
    const st = srv.searchIndexOf(file);
    seen.push([st.running, st.wrote]);
    return new Promise((r) => setImmediate(r));
  };
  srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1, sliceChars: 300 }, searchSlice: 20, searchBreath });
  // The first search starts the build; the second runs while it is under way.
  await all(srv, file, "nothing here");
  seen.length = 0;
  await all(srv, file, "nothing here");
  expect(seen.length).toBeGreaterThan(10);
  expect(seen.every(([running]) => running)).toBe(true);
  // Not one row was written from the search's first slice to its last.
  expect([...new Set(seen.map(([, wrote]) => wrote))].length).toBe(1);
  expect(seen[0][1]).toBeLessThan(400);
  // And it ends once the server is quiet.
  expect((await ready(srv, file)).rows).toBe(400);
});

test("a read of new lines writes nothing to the index, and the next search brings it up to date", async () => {
  const file = session(60);
  const srv = server({ searchIndex: { dir: join(temp("cache"), "search"), minBytes: 1 } });
  const made = await ready(srv, file);
  for (let i = 61; i <= 66; i++) {
    appendFileSync(file, `${lines(i, i).join("\n")}\n`);
    expect((await ask(srv, "open", { ...addr(file) })).ok.count).toBe(i);
    await srv.sleep(10);
    expect(srv.searchIndexOf(file)).toMatchObject({ wrote: made.wrote, running: false, rows: 60 });
  }
  // The new turns are found at once (the scan has them), and the index has them after.
  expect((await all(srv, file, "step 66.")).ns).toEqual([66]);
  const st = await ready(srv, file);
  expect(st.rows).toBe(66);
  expect(st.wrote).toBeLessThanOrEqual(made.wrote + 8);
});

// Text of ids and hashes: an index of it takes several times what the guess before a build allows.
function dense(n) {
  let x = 20261204;
  const word = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x.toString(36).padStart(7, "0"); };
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push(prompt(i, Array.from({ length: 70 }, word).join(" ")));
    out.push(answer(i, `Done, step ${i}.`));
  }
  const file = join(temp("session"), `${SID}.jsonl`);
  writeFileSync(file, `${out.join("\n")}\n`);
  return file;
}

test("an index that turns out larger than the folder's size is dropped, though the guess said it would fit", async () => {
  const file = dense(150);
  const scan = server();
  // How large it is, with room for it.
  const roomy = join(temp("cache"), "search");
  const big = server({ searchIndex: { dir: roomy, minBytes: 1 } });
  await ready(big, file);
  big.close();
  const bytes = listIndexes(roomy)[0].bytes;
  // The guess: 3.5 bytes for each character of text (150 turns of about 550).
  const guess = 150 * 560 * 3.5;
  expect(bytes).toBeGreaterThan(guess * 1.5);
  const dir = join(temp("cache"), "search");
  const srv = server({ searchIndex: { dir, minBytes: 1, capBytes: Math.round(guess * 1.2) }, gen: "g-index-7" });
  expect((await all(srv, file, "step 15")).ns).toEqual((await all(scan, file, "step 15")).ns);
  for (let i = 0; i < 400 && !srv.searchIndexOf(file).off; i++) await srv.sleep(5);
  expect(srv.searchIndexOf(file)).toMatchObject({ off: "disk", open: false, cover: 0 });
  expect(readdirSync(dir)).toEqual([]);
  expect((await all(srv, file, "step 15")).ns).toEqual((await all(scan, file, "step 15")).ns);
});

test("an index another server has open is never removed to make room: the one that does not fit is dropped", async () => {
  const dir = join(temp("cache"), "search");
  const a = session(60);
  const b = session(60, 3);
  const first = server({ searchIndex: { dir, minBytes: 1 } });
  const made = await ready(first, a);
  const held = listIndexes(dir).reduce((sum, g) => sum + g.bytes, 0);
  // A second server (another mod version's daemon) whose folder is full with the first one's index.
  const second = server({ searchIndex: { dir, minBytes: 1, capBytes: held }, gen: "g-index-8" });
  await all(second, b, "cart");
  for (let i = 0; i < 400 && !second.searchIndexOf(b).off; i++) await second.sleep(5);
  expect(second.searchIndexOf(b)).toMatchObject({ off: "disk", open: false });
  expect(listIndexes(dir).map((g) => g.name)).toEqual([made.name]);
  expect(first.searchIndexOf(a).cover).toBe(60);
  expect((await all(first, a, "step 50.")).ns).toEqual([50]);
  // Once the first lets go of it, it is the least recently used and makes room.
  first.close();
  const third = server({ searchIndex: { dir, minBytes: 1, capBytes: held }, gen: "g-index-9" });
  const st = await ready(third, b);
  expect(listIndexes(dir).map((g) => g.name)).toEqual([st.name]);
});

test("an index goes when its session file is gone, in the server that reads it and in a later one", async () => {
  const dir = join(temp("cache"), "search");
  const a = session(40);
  const b = session(40, 4);
  const c = session(10, 5);
  const srv = server({ searchIndex: { dir, minBytes: 1 } });
  await ready(srv, a);
  const kept = await ready(srv, b);
  expect(listIndexes(dir).length).toBe(2);
  rmSync(a);
  expect((await ask(srv, "open", { ...addr(a) })).ok.missing).toBe(true);
  expect(srv.searchIndexOf(a)).toMatchObject({ open: false, cover: 0 });
  expect(readdirSync(dir).filter((n) => !n.startsWith(kept.name))).toEqual([]);
  // b's file goes while no server runs: the next server tidies the folder on its first read.
  srv.close();
  rmSync(b);
  const later = server({ searchIndex: { dir, minBytes: 50 * 1024 * 1024 }, gen: "g-index-10" });
  await ask(later, "open", { ...addr(c) });
  await later.sleep(40);
  expect(readdirSync(dir)).toEqual([]);
});

test("with the index turned off nothing is built, and the files of an earlier one are removed", async () => {
  const dir = join(temp("cache"), "search");
  const file = session(40);
  const first = server({ searchIndex: { dir, minBytes: 1 } });
  await ready(first, file);
  first.close();
  expect(listIndexes(dir).length).toBe(1);
  const srv = server({ searchIndex: { dir, minBytes: 1, capBytes: 0 }, gen: "g-index-11" });
  expect((await all(srv, file, "cart")).ns.length).toBe(13);
  await srv.sleep(40);
  expect(srv.searchIndexOf(file)).toMatchObject({ open: false, cover: 0 });
  expect(readdirSync(dir)).toEqual([]);
});

// The daemon runs under Node, whose node:sqlite is not Bun's. The same server, under the node
// on the PATH: the probe, the matches, the lock between two processes and the handover on close.
test("under Node the index gives the scan's matches, a second process leaves a held index alone, and a later one reuses it", async () => {
  const helper = join(import.meta.dir, "search-index-node.js");
  const run = (...args) => {
    const r = spawnSync("node", [helper, ...args], { encoding: "utf8", timeout: 60000 });
    // The warning Node prints on loading node:sqlite is kept off stderr.
    expect(r.stderr).not.toMatch(/sqlite/i);
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  };
  const which = spawnSync("node", ["--version"], { encoding: "utf8" });
  if (which.status !== 0) return console.warn("no node on the PATH: the index was not run under Node");
  const [major, minor] = which.stdout.trim().slice(1).split(".").map(Number);
  // Node before 22.16, and 23, have no FTS5 with the trigram tokenizer: that daemon only scans.
  const should = (major === 22 && minor >= 16) || major >= 24;
  const can = run("probe").can;
  if (should) expect(can).toBe(true);
  if (!can) return console.warn(`node ${which.stdout.trim()} cannot hold the index: only its probe was run`);
  const dir = join(temp("cache"), "search");
  const a = session(120);
  const b = session(60, 6);
  // A process that builds the index and holds it open.
  const holder = spawn("node", [helper, "hold", dir, a], { stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  holder.stderr.on("data", (d) => { err += d; });
  const ended = new Promise((r) => holder.on("exit", r));
  try {
    const first = JSON.parse(await new Promise((resolve, reject) => {
      let buf = "";
      holder.stdout.on("data", (d) => { buf += d; if (buf.includes("\n")) resolve(buf.slice(0, buf.indexOf("\n"))); });
      holder.on("exit", () => reject(new Error(`the holder ended: ${err}`)));
    }));
    expect(first).toMatchObject({ off: null, ready: true, rows: 120, wrote: 120, cover: 120, turns: 120, differ: [], there: true });
    const held = listIndexes(dir).reduce((sum, g) => sum + g.bytes, 0);
    // A second process: the same session is the holder's (it scans), and another session's
    // index does not fit beside it, so that one is dropped and the holder's file stays.
    expect(run("build", dir, a)).toMatchObject({ off: "open", ready: false, cover: 0, differ: [] });
    expect(run("build", dir, b, String(held))).toMatchObject({ off: "disk", ready: false, differ: [] });
    expect(listIndexes(dir).map((g) => g.name)).toEqual([first.name]);
    holder.stdin.write("\n");
    expect(await ended).toBe(0);
    expect(err).not.toMatch(/sqlite/i);
    // Closed: one file, no write-ahead log beside it, and the next process writes no row.
    expect(readdirSync(dir)).toEqual([first.name]);
    expect(run("build", dir, a)).toMatchObject({ off: null, ready: true, rows: 120, wrote: 0, cover: 120, differ: [], name: first.name });
  } finally {
    holder.kill();
  }
}, 120000);
