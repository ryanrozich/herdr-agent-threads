// bun test: search in the session server (op "search", sv 1) and the pane's side of it
// (mods/agent-threads/search.js). The server's matches are the pane's own (core/turns.js
// threadMatches over the same session); they come in pages; a newer seq on a stream ends an
// older scan; a scan lets other requests run between its slices; and the pane falls back to
// its own search whenever the server has no result for it.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPlace, searchHead, threadMatches } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CODES, OPS, SEARCH_V, MAX_Q, SEARCH_PAGE_MAX, check } from "../mods/agent-threads/server/protocol.js";
import { ServerSearch, turnMatch } from "../mods/agent-threads/search.js";
import { refBuild } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const SID = "00000000-0000-4000-8000-000000000057";
const at = (i) => `2026-11-01T${String(9 + Math.floor(i / 3600)).padStart(2, "0")}:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const prompt = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "user", message: { role: "user", content: text }, uuid: uuid(i), timestamp: at(i) });
const answer = (i, text) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: uuid(100000 + i), timestamp: at(i) });

// A session of n turns: every third prompt names the cart, every fifth reply names a Refund.
function session(n) {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-search-"));
  dirs.push(dir);
  const file = join(dir, `${SID}.jsonl`);
  const lines = [];
  for (let i = 1; i <= n; i++) {
    lines.push(prompt(i, i % 3 === 0 ? `Fix the cart total, step ${i}.` : `Tidy the checkout page, step ${i}.`));
    lines.push(answer(i, i % 5 === 0 ? `Done. The Refund path is covered, step ${i}.` : `Done, step ${i}.`));
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
function server(opts = {}) {
  const s = createServer({ hash: "test", gen: "g-search", ...opts });
  servers.push(s);
  return s;
}
let rid = 0;
const ask = async (srv, op, fields) => JSON.parse(await srv.handle({ id: ++rid, v: 1, op, ...fields }));
const addr = (file) => ({ file, harness: "claude" });
const own = (s, q) => s.turns.filter((t) => threadMatches(s.turns, t, q)).map((t) => t.n);

test("search is one of the ops, has its own version in hello, and a request is checked", async () => {
  expect(OPS).toContain("search");
  expect(CODES).toContain("cancelled");
  const srv = server();
  const hello = await ask(srv, "hello", {});
  expect(hello.ok.methods.search).toBe(SEARCH_V);
  expect(hello.ok.ops).toContain("search");
  const base = { id: 1, v: 1, op: "search", file: "/w/a.jsonl", harness: "claude", q: "cart", stream: "pane-1", seq: 1 };
  expect(check(base)).toBeNull();
  expect(check({ ...base, sv: SEARCH_V, after: 0, limit: 10 })).toBeNull();
  expect(check({ ...base, sv: SEARCH_V + 1 })?.code).toBe("bad_version");
  for (const wrong of [{ q: "" }, { q: 7 }, { q: "x".repeat(MAX_Q + 1) }, { stream: "" }, { stream: null }, { seq: -1 }, { seq: 1.5 }, { after: -1 }, { limit: 0 }, { limit: SEARCH_PAGE_MAX + 1 }])
    expect(check({ ...base, ...wrong })?.code).toBe("bad_request");
});

test("the server's matches for a query are the pane's own, each with where the text is", async () => {
  const file = session(30);
  const ref = refBuild(file);
  expect(ref.turns.length).toBe(30);
  const srv = server();
  for (const q of ["cart", "CART", "refund", "step 1", "checkout", "nothing here"]) {
    const r = await ask(srv, "search", { ...addr(file), q, stream: "pane-1", seq: ++rid });
    expect(r.error).toBeUndefined();
    expect(r.ok.sv).toBe(SEARCH_V);
    expect(r.ok.q).toBe(q);
    expect(r.ok.matches.map((m) => m.n)).toEqual(own(ref, q));
    expect(r.ok.count).toBe(r.ok.matches.length);
    expect(r.ok.next).toBeNull();
    expect(r.ok.scanned).toBe(30);
    expect(r.ok.turns).toBe(30);
    expect(r.ok.loaded).toBe(true);
    // Each match says where the text is, as the pane's own code places it.
    expect(r.ok.matches).toEqual(ref.turns.map((t) => ({ n: t.n, in: matchPlace(ref.turns, t, q) })).filter((m) => m.in));
    if (q === "cart") expect(r.ok.matches.every((m) => m.in === "turn")).toBe(true);
  }
  const none = await ask(srv, "search", { ...addr(file), q: "nothing here", stream: "pane-1", seq: ++rid });
  expect(none.ok.count).toBe(0);
});

test("a match says turn, answer or question: the row's own text, its answer on a later row, or the question it answers", async () => {
  // Two prompts answered by one reply (test/make-fixture.js --peer): the reply is on the second's row.
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-search-"));
  dirs.push(dir);
  const file = join(dir, "f.jsonl");
  execFileSync("bun", [join(import.meta.dir, "make-fixture.js"), file, "00000000-0000-4000-8000-000000000002", "/tmp/threads-demo", "--peer"], { stdio: "ignore" });
  const ref = refBuild(file);
  const [a, b] = ref.turns.slice(-2);
  expect(a.answeredBy).toBe(b.n);
  const srv = server();
  const places = async (q) => new Map((await ask(srv, "search", { ...addr(file), q, stream: "pane-places", seq: ++rid })).ok.matches.map((m) => [m.n, m.in]));
  // The reply's words: the row that holds the reply, and the row it answers.
  const reply = await places("slow query was a missing index");
  expect(reply.get(b.n)).toBe("turn");
  expect(reply.get(a.n)).toBe("answer");
  // The first prompt's words: its own row, and the row that holds its answer.
  const asked = await places("Profile the search endpoint");
  expect(asked.get(a.n)).toBe("turn");
  expect(asked.get(b.n)).toBe("question");
});

test("matches come in pages of limit, and after goes on from the last page", async () => {
  const file = session(30);
  const ref = refBuild(file);
  const srv = server();
  const all = [];
  let after = 0;
  let pages = 0;
  for (;;) {
    const r = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-2", seq: 4, after, limit: 3 });
    expect(r.ok.count).toBeLessThanOrEqual(3);
    all.push(...r.ok.matches.map((m) => m.n));
    pages++;
    if (r.ok.next == null) break;
    expect(r.ok.next).toBeGreaterThan(after);
    after = r.ok.next;
  }
  expect(all).toEqual(own(ref, "cart"));
  expect(all.length).toBe(10);
  expect(pages).toBeGreaterThanOrEqual(4);
});

// A server whose scans pause after every turn, with the test's own pause between two slices:
// at(k) runs in the k-th pause of the scans, so a test acts while a scan is among its slices.
// Read by the script, so a search that comes meanwhile first waits for a process, and the pauses
// counted until the older one ends are that one's alone.
function sliced() {
  const st = { pauses: 0, at: new Map() };
  st.srv = server({ env: { ...process.env, THREADS_SCRIPT_READ: "1" }, searchSlice: 1, searchBreath: async () => { const k = ++st.pauses; await st.at.get(k)?.(); await new Promise((r) => setImmediate(r)); } });
  return st;
}

test("a newer search on a stream ends the older one, and an older one that comes late is refused", async () => {
  const file = session(60);
  const srv = server({ searchSlice: 1 });
  await ask(srv, "open", addr(file));
  const first = ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-3", seq: 1 });
  const second = ask(srv, "search", { ...addr(file), q: "refund", stream: "pane-3", seq: 2 });
  const other = ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-4", seq: 1 });
  const [a, b, c] = await Promise.all([first, second, other]);
  expect(a.error?.code).toBe("cancelled");
  expect(b.ok.q).toBe("refund");
  expect(b.ok.count).toBe(12);
  // Another stream's search is its own.
  expect(c.ok.count).toBe(20);
  const late = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-3", seq: 1 });
  expect(late.error?.code).toBe("cancelled");
  // The same seq again is that search's next page.
  const again = await ask(srv, "search", { ...addr(file), q: "refund", stream: "pane-3", seq: 2, after: 30 });
  expect(again.ok.matches.map((m) => m.n)).toEqual([35, 40, 45, 50, 55, 60]);
});

test("a scan already among its slices ends when a newer search comes on its stream", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  let second;
  // In the scan's tenth pause, with 50 turns still to look at, the stream's next search comes.
  st.at.set(10, () => { second = ask(st.srv, "search", { ...addr(file), q: "nothing here", stream: "pane-3b", seq: 2, limit: 1 }); });
  const first = await ask(st.srv, "search", { ...addr(file), q: "cart", stream: "pane-3b", seq: 1 });
  expect(first.error?.code).toBe("cancelled");
  // It ended at that pause, not at the session's end.
  expect(st.pauses).toBe(10);
  expect((await second).ok.count).toBe(0);
});

test("a scan ended by a newer search stays ended when its stream is no longer remembered", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  const rest = [];
  // In the scan's tenth pause the stream's next search comes, and then 256 other streams
  // search, so the server lets go of what it remembered of this one.
  st.at.set(10, async () => {
    rest.push(ask(st.srv, "search", { ...addr(file), q: "nothing here", stream: "pane-3c", seq: 2, limit: 1 }));
    for (let i = 0; i < 256; i++) rest.push(ask(st.srv, "search", { ...addr(file), q: "cart", stream: `other-${i}`, seq: 1, limit: 1 }));
    await new Promise((r) => setImmediate(r));
  });
  const first = await ask(st.srv, "search", { ...addr(file), q: "cart", stream: "pane-3c", seq: 1 });
  expect(first.error?.code).toBe("cancelled");
  const [second, ...others] = await Promise.all(rest);
  expect(second.ok.count).toBe(0);
  expect(others.every((r) => r.ok?.count === 1)).toBe(true);
});

test("an older search that comes late does not end the scan under way when its stream is no longer remembered", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  const rest = [];
  let late;
  // In the scan's tenth pause 256 other streams search, so the server lets go of what it
  // remembered of this one, and then the stream's older search comes.
  st.at.set(10, async () => {
    for (let i = 0; i < 256; i++) rest.push(ask(st.srv, "search", { ...addr(file), q: "cart", stream: `late-${i}`, seq: 1, limit: 1 }));
    await new Promise((r) => setImmediate(r));
    late = ask(st.srv, "search", { ...addr(file), q: "refund", stream: "pane-3d", seq: 1 });
    await new Promise((r) => setImmediate(r));
  });
  const newer = await ask(st.srv, "search", { ...addr(file), q: "cart", stream: "pane-3d", seq: 2 });
  expect(newer.error).toBeUndefined();
  expect(newer.ok.count).toBe(20);
  expect((await late).error?.code).toBe("cancelled");
  expect((await Promise.all(rest)).every((r) => r.ok?.count === 1)).toBe(true);
  // The same seq again is still that search's next page.
  const again = await ask(st.srv, "search", { ...addr(file), q: "cart", stream: "pane-3d", seq: 2, after: 30 });
  expect(again.ok.matches.map((m) => m.n)).toEqual([33, 36, 39, 42, 45, 48, 51, 54, 57, 60]);
});

test("a scan lets other requests run between its slices", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  let done = false;
  let helloAt = null;
  // A request sent in the scan's tenth pause is answered there, with the scan still out.
  st.at.set(10, async () => { const h = await ask(st.srv, "hello", {}); helloAt = h.ok && !done ? st.pauses : null; });
  const r = await ask(st.srv, "search", { ...addr(file), q: "cart", stream: "pane-5", seq: 1 }).then((x) => { done = true; return x; });
  expect(helloAt).toBe(10);
  // One pause after each slice of one turn: no slice is the whole session.
  expect(st.pauses).toBe(60);
  expect(r.ok.count).toBe(20);
});

test("a scan pauses once for each slice of its turns", async () => {
  const file = session(60);
  let pauses = 0;
  const srv = server({ searchSlice: 25, searchBreath: async () => { pauses++; } });
  const r = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-5b", seq: 1 });
  expect(pauses).toBe(2);
  expect(r.ok.count).toBe(20);
});

test("a search of a session the server has not read to its end says so: loaded is false and turns is what it has", async () => {
  const file = session(3000);
  const srv = server();
  // No wait for the read: the reply covers what is read so far, and says it is not all.
  const r = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-5c", seq: 1, wait_ms: 0 });
  expect(r.ok.loaded).toBe(false);
  expect(r.ok.turns).toBeLessThan(3000);
  const whole = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-5c", seq: 2 });
  expect(whole.ok.loaded).toBe(true);
  expect(whole.ok.turns).toBe(3000);
  expect(whole.ok.count).toBe(1000);
}, 30000);

// The pane's side.
const sender = (srv, file) => async (fields) => {
  const r = await ask(srv, "search", { ...addr(file), ...fields });
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.ok;
};

test("the pane keeps the server's result for a query and a state of the session, and has none for another", async () => {
  const file = session(30);
  const ref = refBuild(file);
  const srv = server();
  const search = new ServerSearch({ stream: "pane-6" });
  expect(search.get(file, "cart", "30.1")).toBeNull();
  expect(await search.fetch(file, "cart", "30.1", sender(srv, file))).toBe(true);
  const set = search.get(file, "cart", "30.1");
  expect([...set]).toEqual(own(ref, "cart"));
  // Another query, or the session moved on: no result, so the pane searches by itself.
  expect(search.get(file, "refund", "30.1")).toBeNull();
  expect(search.get(file, "cart", "31.2")).toBeNull();
  // The result in hand is not asked for again.
  expect(search.wants(file, "cart", "30.1")).toBe(false);
  expect(search.wants(file, "refund", "30.1")).toBe(true);
});

test("the pane reads every page of a search", async () => {
  const file = session(30);
  const ref = refBuild(file);
  const srv = server();
  const search = new ServerSearch({ stream: "pane-7" });
  let pages = 0;
  const send = sender(srv, file);
  expect(await search.fetch(file, "step", "30.1", (fields) => { pages++; return send({ ...fields, limit: 7 }); })).toBe(true);
  expect(pages).toBe(5);
  expect([...search.get(file, "step", "30.1")]).toEqual(own(ref, "step"));
});

test("a search whose session the pane let go of reads no further page and keeps no result", async () => {
  const file = session(30);
  const srv = server();
  const send = sender(srv, file);
  for (const how of ["drop", "clear"]) {
    const search = new ServerSearch({ stream: `pane-7-${how}` });
    let pages = 0;
    const paged = async (fields) => {
      pages++;
      const ok = await send({ ...fields, limit: 7 });
      // The session starts over (drop) or the pane closes (clear) while the first page is out.
      if (pages === 1) { if (how === "drop") search.drop(file); else search.clear(); }
      return ok;
    };
    expect(await search.fetch(file, "step", "30.1", paged)).toBe(false);
    expect(pages).toBe(1);
    expect(search.view(file, "step", "30.1")).toBeNull();
    expect(search.view(file, "step", "31.1")).toBeNull();
  }
});

test("a newer query takes an older one's place in the pane, and on the server, while the older scan is among its slices", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  const search = new ServerSearch({ stream: "pane-8" });
  const codes = [];
  const send = sender(st.srv, file);
  const noting = async (fields) => { try { return await send(fields); } catch (e) { codes.push(e.code); throw e; } };
  let newer;
  st.at.set(10, () => { newer = search.fetch(file, "nothing here", "60.0.1", send, 60); });
  expect(await search.fetch(file, "cart", "60.0.1", noting, 60)).toBe(false);
  // The server ended the older scan itself, in the pause the newer one came in.
  expect(codes).toEqual(["cancelled"]);
  expect(await newer).toBe(true);
  expect(search.get(file, "cart", "60.0.1")).toBeNull();
  expect(search.get(file, "nothing here", "60.0.1").size).toBe(0);
});

test("a reply that does not cover the whole session is no result for the pane", async () => {
  const page = (over) => async () => ({ sv: 1, matches: [{ n: 2, in: "turn" }], next: null, turns: 9, loaded: true, changed: false, ...over });
  let t = 0;
  const search = new ServerSearch({ stream: "pane-8b", now: () => (t += 5000) });
  // The server has not read the session to its end.
  expect(await search.fetch("f", "cart", "9.0.1", page({ loaded: false }), 9)).toBe(false);
  // It has read fewer turns than the pane holds.
  expect(await search.fetch("f", "cart", "9.0.1", page({ turns: 3 }), 9)).toBe(false);
  // The session was read again, or moved on, under the scan.
  expect(await search.fetch("f", "cart", "9.0.1", page({ changed: true }), 9)).toBe(false);
  expect(search.get("f", "cart", "9.0.1")).toBeNull();
  // The whole of it, or more than the pane has yet, is a result.
  expect(await search.fetch("f", "cart", "9.0.1", page({ turns: 11 }), 9)).toBe(true);
  expect([...search.get("f", "cart", "9.0.1")]).toEqual([2]);
});

test("a search of the same query for a newer state waits for the one running, then may be asked", async () => {
  let t = 1000;
  const search = new ServerSearch({ stream: "pane-8c", now: () => t });
  let release;
  const held = new Promise((r) => { release = r; });
  let sent = 0;
  const send = async () => { sent++; await held; return { sv: 1, matches: [], next: null, turns: 4, loaded: true }; };
  const first = search.fetch("f", "cart", "4.0.1", send, 4);
  // The session moved on: the running search is not thrown away for it.
  expect(search.wants("f", "cart", "5.0.2")).toBe(false);
  expect(await search.fetch("f", "cart", "5.0.2", send, 5)).toBe(false);
  expect(sent).toBe(1);
  release();
  expect(await first).toBe(true);
  expect(search.get("f", "cart", "4.0.1")).not.toBeNull();
  // Then the newer state is asked for, once the gap between asks has passed.
  expect(search.wait("f")).toBe(1000);
  expect(search.wants("f", "cart", "5.0.2")).toBe(false);
  t += search.wait("f");
  expect(search.wait("f")).toBe(0);
  expect(search.wants("f", "cart", "5.0.2")).toBe(true);
});

test("with no answer from the server the pane has no result, and does not ask again at once", async () => {
  let t = 1000;
  const search = new ServerSearch({ stream: "pane-9", now: () => t });
  let sent = 0;
  const down = async () => { sent++; throw new Error("no server"); };
  expect(await search.fetch("f", "cart", "3.1", down)).toBe(false);
  expect(search.get("f", "cart", "3.1")).toBeNull();
  expect(await search.fetch("f", "cart", "3.1", down)).toBe(false);
  expect(sent).toBe(1);
  t += 1000;
  expect(await search.fetch("f", "cart", "3.1", down)).toBe(false);
  expect(sent).toBe(2);
  // A reply of another version of the method is no result either.
  t += 1000;
  expect(await search.fetch("f", "cart", "3.1", async () => ({ sv: 2, matches: [{ n: 1 }], next: null, turns: 3, loaded: true }))).toBe(false);
  expect(search.get("f", "cart", "3.1")).toBeNull();
});

test("a turn is matched by the server's result when there is one, and by the pane's own search when there is none", () => {
  const turn = { n: 4, prompt: "Fix the cart", sender: { name: "Reviewer" } };
  let local = 0;
  const own4 = () => { local++; return true; };
  expect(turnMatch(null, turn, "cart", own4)).toBe(true);
  expect(local).toBe(1);
  expect(turnMatch(new Set([4]), turn, "cart", own4)).toBe(true);
  expect(turnMatch(new Set([5]), turn, "cart", own4)).toBe(false);
  expect(local).toBe(1);
  // A sender's name is the pane's own, so it matches beside the server's result.
  expect(turnMatch(new Set(), turn, "review", own4)).toBe(true);
  expect(turnMatch(new Set(), turn, "", own4)).toBe(true);
  // A pane that let go of its oldest 500 turns holds the session's turn 504 as its turn 4.
  expect(turnMatch(new Set([504]), turn, "cart", own4, 500)).toBe(true);
  expect(turnMatch(new Set([4]), turn, "cart", own4, 500)).toBe(false);
  expect(local).toBe(1);
});

// Turns from to to, as session() writes them, to add to a session's file.
const more = (from, to) => {
  const out = [];
  for (let i = from; i <= to; i++) out.push(prompt(i, i % 3 === 0 ? `Fix the cart total, step ${i}.` : `Tidy the checkout page, step ${i}.`), answer(i, i % 5 === 0 ? `Done. The Refund path is covered, step ${i}.` : `Done, step ${i}.`));
  return `${out.join("\n")}\n`;
};

test("a search with since looks only at what changed after that cursor, and says how many turns it left out", async () => {
  const file = session(30);
  const srv = server();
  const first = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-10", seq: 1 });
  expect(first.ok.from).toBe(0);
  expect(first.ok.changed).toBe(false);
  expect(first.ok.matches.length).toBe(10);
  appendFileSync(file, more(31, 36));
  const next = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-10", seq: 2, since: first.ok.cursor });
  expect(next.ok.turns).toBe(36);
  // The 30 turns of the first search did not change, save the last, which was still the newest.
  expect(next.ok.from).toBeGreaterThanOrEqual(29);
  expect(next.ok.from).toBeLessThanOrEqual(30);
  expect(next.ok.scanned).toBe(36);
  expect(next.ok.matches.every((m) => m.n > next.ok.from)).toBe(true);
  // The kept matches up to from, with the reply's, are the whole session's.
  const whole = [...first.ok.matches.map((m) => m.n).filter((n) => n <= next.ok.from), ...next.ok.matches.map((m) => m.n)];
  expect(whole).toEqual(own(refBuild(file), "cart"));
  expect(whole.length).toBe(12);
  // Nothing changed since: nothing is looked at.
  const same = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-10", seq: 3, since: next.ok.cursor });
  expect(same.ok.from).toBe(36);
  expect(same.ok.matches).toEqual([]);
  expect(same.ok.next).toBeNull();
  // A cursor from another server, or one that is no cursor, is not gone on from.
  const other = await ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-10", seq: 4, since: { ...next.ok.cursor, seq: "g-other.3" } });
  expect(other.ok.from).toBe(0);
  expect(other.ok.matches.length).toBe(12);
  expect(check({ id: 1, v: 1, op: "search", file, harness: "claude", q: "cart", stream: "p", seq: 1, since: "x" })?.code).toBe("bad_request");
});

test("the turns a search leaves out end before the first that changed, and before one answered on a turn after it", () => {
  const turns = [{ n: 1, v: 1 }, { n: 2, v: 2 }, { n: 3, v: 2 }, { n: 4, v: 5 }, { n: 5, v: 2 }];
  expect(searchHead(turns, 5)).toBe(5);
  expect(searchHead(turns, 2)).toBe(3);
  expect(searchHead(turns, 0)).toBe(0);
  // Turn 2's answer is on turn 4, which changed: turn 2 is looked at again.
  turns[1].answeredIn = 4;
  expect(searchHead(turns, 2)).toBe(1);
  // An answer on a turn that did not change keeps its row out.
  turns[1].answeredIn = 3;
  expect(searchHead(turns, 2)).toBe(3);
  // A turn with no version counts as changed.
  expect(searchHead([{ n: 1, v: 1 }, { n: 2 }], 9)).toBe(1);
});

test("the pane keeps a result up with what changed, without a search of the whole session", async () => {
  const file = session(30);
  const srv = server();
  const search = new ServerSearch({ stream: "pane-11", gap: 0 });
  const sent = [];
  const replies = [];
  const send = async (fields) => { sent.push(fields); const ok = await sender(srv, file)(fields); replies.push(ok); return ok; };
  expect(await search.fetch(file, "cart", "30.0.1", send, 30)).toBe(true);
  expect(sent[0].since).toBeUndefined();
  appendFileSync(file, more(31, 36));
  // The session's state a moment ago: its matches are drawn from, and it covers 30 turns.
  const stale = search.view(file, "cart", "36.0.2");
  expect(stale.pending).toBe(false);
  expect(stale.upTo).toBe(30);
  expect(stale.set.size).toBe(10);
  expect(search.get(file, "cart", "36.0.2")).toBeNull();
  expect(await search.fetch(file, "cart", "36.0.2", send, 36)).toBe(true);
  expect(sent[1].since).toEqual(replies[0].cursor);
  expect(replies[1].from).toBeGreaterThanOrEqual(29);
  expect(replies[1].scanned - replies[1].from).toBeLessThanOrEqual(7);
  expect([...search.get(file, "cart", "36.0.2")].sort((a, b) => a - b)).toEqual(own(refBuild(file), "cart"));
  expect(search.view(file, "cart", "36.0.2")).toEqual({ set: search.get(file, "cart", "36.0.2"), hidden: new Set(), upTo: null, pending: false });
});

test("a session written while it is scanned still gets a whole result: what changed under the scan is asked next", async () => {
  const file = session(30);
  const st = sliced();
  // In the scan's fifth pause the session grows by three turns, and the server reads them.
  st.at.set(5, async () => {
    appendFileSync(file, more(31, 33));
    await ask(st.srv, "turns", { ...addr(file), since: null, next: null });
  });
  const search = new ServerSearch({ stream: "pane-12" });
  const replies = [];
  const base = sender(st.srv, file);
  const send = async (fields) => { const ok = await base(fields); replies.push({ since: fields.since ?? null, ...ok }); return ok; };
  expect(await search.fetch(file, "cart", "30.0.1", send, 30)).toBe(true);
  expect(replies.length).toBe(2);
  expect(replies[0].changed).toBe(true);
  expect(replies[1].since).toEqual(replies[0].cursor);
  expect(replies[1].changed).toBe(false);
  expect(replies[1].from).toBeGreaterThan(0);
  expect([...search.get(file, "cart", "30.0.1")].sort((a, b) => a - b)).toEqual(own(refBuild(file), "cart"));
  expect(search.get(file, "cart", "30.0.1").has(33)).toBe(true);
});

test("while the first result is out the pane has the matches so far, and after a failure none", async () => {
  const search = new ServerSearch({ stream: "pane-13", gap: 0 });
  expect(search.view("f", "cart", "9.0.1")).toBeNull();
  let release;
  const held = new Promise((r) => { release = r; });
  const cursor = { head: "h", offset: 10, seq: "g.1" };
  const send = async ({ after }) => {
    if (!after) return { sv: 1, matches: [{ n: 2 }, { n: 3 }], next: 4, turns: 9, loaded: true, changed: false, from: 0, cursor };
    await held;
    return { sv: 1, matches: [{ n: 8 }], next: null, turns: 9, loaded: true, changed: false, from: 4, cursor };
  };
  const job = search.fetch("f", "cart", "9.0.1", send, 9);
  // Started with the call, before any reply: the search is out, with nothing yet.
  expect(search.view("f", "cart", "9.0.1")).toEqual({ set: new Set(), hidden: new Set(), upTo: null, pending: true });
  await new Promise((r) => setTimeout(r, 5));
  expect([...search.view("f", "cart", "9.0.1").set]).toEqual([2, 3]);
  expect(search.view("f", "cart", "9.0.1").pending).toBe(true);
  expect(search.view("f", "other", "9.0.1")).toBeNull();
  release();
  expect(await job).toBe(true);
  expect(search.view("f", "cart", "9.0.1")).toEqual({ set: new Set([2, 3, 8]), hidden: new Set(), upTo: null, pending: false });
  // The next state's search fails: the older result goes too, and the pane searches by itself.
  expect(await search.fetch("f", "cart", "10.0.2", async () => { throw new Error("no server"); }, 10)).toBe(false);
  expect(search.view("f", "cart", "10.0.2")).toBeNull();
  // A reply that leaves turns out for a search that kept none is no result.
  expect(await search.fetch("f", "cart", "10.0.2", async () => ({ sv: 1, matches: [], next: null, turns: 10, loaded: true, from: 6, cursor }), 10)).toBe(false);
});

test("a turn after the ones a result covers is looked at by the pane itself", () => {
  let local = 0;
  const own4 = () => { local++; return true; };
  const set = new Set([3]);
  expect(turnMatch(set, { n: 3, prompt: "" }, "cart", own4, 0, 30)).toBe(true);
  expect(turnMatch(set, { n: 30, prompt: "" }, "cart", own4, 0, 30)).toBe(false);
  expect(local).toBe(0);
  expect(turnMatch(set, { n: 31, prompt: "" }, "cart", own4, 0, 30)).toBe(true);
  expect(local).toBe(1);
  // With 20 turns let go of, the pane's turn 11 is the session's turn 31.
  expect(turnMatch(set, { n: 11, prompt: "" }, "cart", own4, 20, 30)).toBe(true);
  expect(local).toBe(2);
});

test("a search under way ends with cancel: it answers cancelled, looks at no more turns, and hello's capabilities name the op and its limits", async () => {
  const file = session(60);
  const st = sliced();
  await ask(st.srv, "open", addr(file));
  const conn = st.srv.connection();
  const sent = async (req) => JSON.parse(await conn.handle({ v: 1, ...req }));
  const caps = (await sent({ id: "h", op: "hello" })).ok.capabilities;
  expect(caps.search).toEqual({ rev: 2, sv: SEARCH_V, max_q: 1024, limit_default: 2000, limit_max: 20000, senders_max: 64, rule_chars: 1024, wait_max: 25000, wait_default: 20000 });
  // In the scan's tenth pause the same connection cancels it.
  let cancelled;
  st.at.set(10, async () => { cancelled = await sent({ id: "c", op: "cancel", target: "s" }); });
  const r = await sent({ id: "s", op: "search", ...addr(file), q: "cart", stream: "pane-c", seq: 1 });
  expect(cancelled.ok).toEqual({ target: "s", found: true });
  expect(r.error?.code).toBe("cancelled");
  // The scan stopped where it was: no pause after the one it was ended in.
  const pauses = st.pauses;
  await new Promise((r) => setTimeout(r, 50));
  expect(st.pauses).toBe(pauses);
  expect(pauses).toBeLessThan(15);
  // The stream is as it was: its next search answers.
  expect((await sent({ id: "s2", op: "search", ...addr(file), q: "cart", stream: "pane-c", seq: 2 })).ok.count).toBe(20);
  // Version 2 knows search's fields, and refuses one it does not have.
  expect((await sent({ id: "s3", v: 2, op: "search", ...addr(file), q: "cart", stream: "pane-c", seq: 3, limit: 1 })).ok.count).toBe(1);
  expect((await sent({ id: "s4", v: 2, op: "search", ...addr(file), q: "cart", stream: "pane-c", seq: 4, page: 1 })).error?.code).toBe("bad_request");
});
