// bun test: search in the session server (op "search", sv 1) and the pane's side of it
// (mods/agent-threads/search.js). The server's matches are the pane's own (core/turns.js
// threadMatches over the same session); they come in pages; a newer seq on a stream ends an
// older scan; a scan lets other requests run between its slices; and the pane falls back to
// its own search whenever the server has no result for it.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadMatches } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CODES, OPS, SEARCH_V, MAX_Q, SEARCH_PAGE_MAX, check } from "../mods/agent-threads/server/protocol.js";
import { ServerSearch, turnMatch } from "../mods/agent-threads/search.js";
import { refBuild } from "./server-harness.js";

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
  expect(hello.ok.methods).toEqual({ search: SEARCH_V });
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
    for (const m of r.ok.matches) expect(["turn", "answer", "question"]).toContain(m.in);
  }
  const none = await ask(srv, "search", { ...addr(file), q: "nothing here", stream: "pane-1", seq: ++rid });
  expect(none.ok.count).toBe(0);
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

test("a scan lets other requests run between its slices", async () => {
  const file = session(60);
  const srv = server({ searchSlice: 1 });
  await ask(srv, "open", addr(file));
  const order = [];
  const scan = ask(srv, "search", { ...addr(file), q: "cart", stream: "pane-5", seq: 1 }).then((r) => { order.push("search"); return r; });
  const hello = ask(srv, "hello", {}).then((r) => { order.push("hello"); return r; });
  const [r] = await Promise.all([scan, hello]);
  expect(order).toEqual(["hello", "search"]);
  expect(r.ok.count).toBe(20);
});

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

test("a newer query takes an older one's place in the pane, and on the server", async () => {
  const file = session(60);
  const srv = server({ searchSlice: 1 });
  await ask(srv, "open", addr(file));
  const search = new ServerSearch({ stream: "pane-8" });
  const older = search.fetch(file, "cart", "60.1", sender(srv, file));
  const newer = search.fetch(file, "refund", "60.1", sender(srv, file));
  expect(await older).toBe(false);
  expect(await newer).toBe(true);
  expect(search.get(file, "cart", "60.1")).toBeNull();
  expect(search.get(file, "refund", "60.1").size).toBe(12);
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
  expect(await search.fetch("f", "cart", "3.1", async () => ({ sv: 2, matches: [{ n: 1 }], next: null }))).toBe(false);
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
});
