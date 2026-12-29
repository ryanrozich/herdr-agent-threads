// bun test: a subscription to a search (subscribe's `search` field, docs/protocol.md): the
// server pushes the turns that newly match, those that no longer do and the count for the whole
// session, at most `credits` not acknowledged, what changes meanwhile as one push, and what an
// earlier connection missed from the cursor of its last push. `apply` below is the client the
// page describes; after each story what it holds is what the `search` op answers.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPlace } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CAP, MAX_Q, SEARCH_PAGE_MAX, SEARCH_V, capabilities, checkWs, cursorOf, parseSeq } from "../mods/agent-threads/server/protocol.js";
import { createSearchPush } from "../mods/agent-threads/server/searchpush.js";
import { listenWs } from "../mods/agent-threads/server/ws.js";

setDefaultTimeout(30000);

const TOKEN = "push-token";
const dirs = [];
const open = [];
afterAll(() => {
  for (const x of open) x.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => { const d = mkdtempSync(join(tmpdir(), "threads-srv-push-")); dirs.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end && !f();) await sleep(10); return Boolean(f()); };
// Longer than the server's gap between two reads: a push that was coming has come.
const QUIET = 700;

const SID = "00000000-0000-4000-8000-000000000442";
let line = 0;
const stamp = () => { line++; return { uuid: `00000000-0000-4000-9000-${String(line).padStart(12, "0")}`, timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, line)).toISOString(), sessionId: SID, cwd: "/w/shop", parentUuid: null }; };
const prompt = (text) => `${JSON.stringify({ ...stamp(), type: "user", message: { role: "user", content: text } })}\n`;
const said = (content, stop) => { const at = stamp(); return `${JSON.stringify({ ...at, type: "assistant", message: { id: `msg_${line}`, model: "stub-1", role: "assistant", type: "message", content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } })}\n`; };
const answer = (text) => said([{ type: "text", text }], "end_turn");
const note = (text) => said([{ type: "text", text }], null);
const callRow = () => said([{ type: "tool_use", id: `toolu_${line}`, name: "Bash", input: { command: "ls" } }], "tool_use");
const turn = (q, a = "Done.") => prompt(q) + answer(a);
function session(...turns) {
  const file = join(temp(), `${SID}.jsonl`);
  writeFileSync(file, turns.join(""));
  return file;
}
const addr = (file) => ({ file, harness: "claude" });
// Four turns, three of them with an error.
const three = () => session(turn("Why the error?"), turn("Tidy the page"), turn("Read the log", "It ends in an error."), turn("The Error again"));

async function server(opts = {}) {
  const srv = createServer({ hash: "test", gen: "g-push", ...opts });
  const ws = await listenWs(srv, { token: TOKEN });
  open.push({ close: () => { ws.close(); srv.close(); } });
  return { srv, port: ws.port };
}
// A client that acknowledges a push only when told to (ack), or each one as it comes (auto).
function client(port, { auto = true } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    const c = { got: [], pushes: [], bytes: [], close: () => { try { ws.close(); } catch { /* closed */ } } };
    let id = 0;
    c.send = (msg) => ws.send(JSON.stringify({ v: 1, ...msg }));
    c.ack = () => c.send({ op: "ack", upto: c.pushes.at(-1)?.push ?? 0 });
    c.ask = async (op, fields) => { const mine = ++id; c.send({ id: mine, op, ...fields }); await until(() => c.got.some((m) => m.id === mine)); return c.got.find((m) => m.id === mine); };
    c.of = (sub) => c.pushes.filter((p) => p.sub === sub);
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.push == null) { c.got.push(m); return; }
      c.pushes.push(m);
      c.bytes.push(Buffer.byteLength(String(ev.data)));
      if (auto) c.ack();
    };
    open.push(c);
    ws.onopen = async () => { await c.ask("hello", { token: TOKEN }); resolve(c); };
  });
}
let seq = 0;
const search = async (c, file, q, more = {}) => (await c.ask("search", { ...addr(file), q, stream: `check-${q}`, seq: ++seq, ...more })).ok;
const subscribe = async (c, file, q, cursor = null, more = {}) => (await c.ask("subscribe", { ...addr(file), cursor, search: { q }, ...more })).ok.sub;

// What a client holds after a push, as docs/protocol.md says to take it: turn number to place.
function apply(held, p) {
  if (p.kind === "ended") return held;
  const { from, matches, gone } = p.ok;
  if (from != null) for (const n of [...held.keys()]) if (n > from) held.delete(n);
  for (const n of gone) held.delete(n);
  for (const m of matches) held.set(m.n, m.in);
  return held;
}
const list = (held) => [...held].sort((a, b) => a[0] - b[0]).map(([n, place]) => ({ n, in: place }));

test("subscribe's search field is checked, and hello says the server has it over the WebSocket only", () => {
  const base = { id: 1, v: 1, op: "subscribe", file: "/w/a.jsonl", harness: "claude", cursor: null };
  for (const v of [1, 2]) {
    expect(checkWs({ ...base, v })).toBeNull();
    expect(checkWs({ ...base, v, search: null })).toBeNull();
    expect(checkWs({ ...base, v, search: { q: "error" } })).toBeNull();
    expect(checkWs({ ...base, v, search: { q: "error", sv: SEARCH_V } })).toBeNull();
    expect(checkWs({ ...base, v, search: { q: "error", sv: SEARCH_V + 1 } })?.code).toBe("bad_version");
    for (const wrong of ["error", [], {}, { q: "" }, { q: 7 }, { q: "x".repeat(MAX_Q + 1) }, { q: "é".repeat(MAX_Q / 2 + 1) }, { q: "error", limit: 3 }])
      expect([wrong, checkWs({ ...base, v, search: wrong })?.code]).toEqual([wrong, "bad_request"]);
  }
  expect(capabilities(true).subscribe).toMatchObject({ rev: 2, sv: SEARCH_V, max_q: MAX_Q });
  expect(capabilities(false).subscribe).toBeUndefined();
});

test("a new match is pushed: the turn, and the count for the whole session", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  const first = await search(c, file, "error");
  expect(first.count).toBe(3);
  const r = await c.ask("subscribe", { ...addr(file), cursor: first.cursor, search: { q: "error" } });
  // The reply says it is a search's subscription: a server without the field has no sv here.
  expect(r.ok).toEqual({ sub: r.ok.sub, credits: 4, sv: SEARCH_V });
  await sleep(QUIET);
  expect(c.pushes).toEqual([]);
  appendFileSync(file, turn("One more error"));
  expect(await until(() => c.pushes.length)).toBe(true);
  expect(c.pushes[0]).toMatchObject({ v: 1, push: 1, sub: r.ok.sub, kind: "matches", since: first.cursor });
  expect(c.pushes[0].ok).toEqual({ sv: SEARCH_V, from: null, matches: [{ n: 5, in: "turn" }], gone: [], count: 4, turns: 5, next: null, cursor: c.pushes[0].ok.cursor, loaded: true, missing: false });
  // A turn with no match is no push, and the next match names itself alone.
  appendFileSync(file, turn("Tidy up"));
  await sleep(QUIET);
  expect(c.pushes.length).toBe(1);
  appendFileSync(file, turn("The last error"));
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.pushes[1].since).toEqual(c.pushes[0].ok.cursor);
  expect(c.pushes[1].ok).toMatchObject({ from: null, matches: [{ n: 7, in: "turn" }], gone: [], count: 5, turns: 7 });
});

test("a subscription with no cursor starts with every match, also when there is none", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  const sub = await subscribe(c, file, "error");
  const none = await subscribe(c, file, "nowhere");
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.of(sub)[0]).toMatchObject({ kind: "matches", since: null, ok: { from: 0, count: 3, turns: 4, matches: [{ n: 1, in: "turn" }, { n: 3, in: "turn" }, { n: 4, in: "turn" }] } });
  expect(c.of(none)[0]).toMatchObject({ kind: "matches", since: null, ok: { from: 0, count: 0, turns: 4, matches: [] } });
});

test("a client that has not acknowledged its last 4 pushes gets the next 10 changes as one push", async () => {
  const { port } = await server();
  const c = await client(port, { auto: false });
  const file = three();
  const { cursor } = await search(c, file, "error");
  const sub = await subscribe(c, file, "error", cursor);
  for (let i = 1; i <= 4; i++) {
    appendFileSync(file, turn(`error ${i}`));
    expect(await until(() => c.pushes.length === i)).toBe(true);
  }
  for (let i = 1; i <= 10; i++) { appendFileSync(file, turn(i % 2 ? `late error ${i}` : `step ${i}`)); await sleep(60); }
  await sleep(QUIET);
  expect(c.pushes.length).toBe(4);
  c.ack();
  expect(await until(() => c.pushes.length === 5)).toBe(true);
  await sleep(QUIET);
  expect(c.pushes.length).toBe(5);
  expect(c.pushes[4]).toMatchObject({ sub, since: c.pushes[3].ok.cursor, ok: { from: null, count: 12, turns: 18, gone: [] } });
  expect(c.pushes[4].ok.matches.map((m) => m.n)).toEqual([9, 11, 13, 15, 17]);
});

test("a client that reconnects naming its last push gets everything since it", async () => {
  const { port } = await server();
  const a = await client(port);
  const file = three();
  const sub = await subscribe(a, file, "error");
  const held = new Map();
  for (let i = 1; i <= 7; i++) {
    expect(await until(() => a.pushes.length === i)).toBe(true);
    apply(held, a.pushes[i - 1]);
    // The seventh change makes a match that the client loses its connection before the end of.
    if (i < 7) appendFileSync(file, i < 6 ? turn(`error ${i}`) : prompt("Look again") + note("An error, it seems."));
  }
  expect(held.get(10)).toBe("turn");
  expect(a.of(sub).length).toBe(7);
  a.close();
  // While it is away turn 10 stops matching (the note is no longer its reply), and more is said.
  appendFileSync(file, callRow() + answer("All good.") + turn("A new error") + turn("Tidy up"));
  const b = await client(port);
  await subscribe(b, file, "error", a.pushes[6].ok.cursor);
  expect(await until(() => b.pushes.length)).toBe(true);
  expect(b.pushes[0]).toMatchObject({ kind: "matches", since: a.pushes[6].ok.cursor });
  // It names what changed, not the whole session again.
  expect(b.pushes[0].ok.from).toBe(9);
  expect(b.pushes[0].ok.matches).toEqual([{ n: 11, in: "turn" }]);
  apply(held, b.pushes[0]);
  const now = await search(b, file, "error");
  expect(list(held)).toEqual(now.matches);
  expect(b.pushes[0].ok.count).toBe(now.count);
  await sleep(QUIET);
  expect(b.pushes.length).toBe(1);
});

test("a cursor of another server run is answered as replaced, with every match", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  const old = { head: null, offset: 0, seq: "other.3" };
  await subscribe(c, file, "error", old);
  expect(await until(() => c.pushes.length)).toBe(true);
  expect(c.pushes[0]).toMatchObject({ kind: "replaced", since: old, ok: { from: 0, count: 3, gone: [], turns: 4 } });
  expect(c.pushes[0].ok.matches.map((m) => m.n)).toEqual([1, 3, 4]);
});

test("a session replaced under a subscription is one replaced push with the new file's matches", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  await subscribe(c, file, "error");
  expect(await until(() => c.pushes.length === 1)).toBe(true);
  writeFileSync(file, turn("Start over") + turn("No error yet"));
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.pushes[1]).toMatchObject({ kind: "replaced", since: c.pushes[0].ok.cursor, ok: { from: 0, count: 1, turns: 2, matches: [{ n: 2, in: "turn" }] } });
  appendFileSync(file, turn("An error now"));
  expect(await until(() => c.pushes.length === 3)).toBe(true);
  expect(c.pushes[2]).toMatchObject({ kind: "matches", since: c.pushes[1].ok.cursor, ok: { from: null, count: 2, matches: [{ n: 3, in: "turn" }] } });
});

test("a transcript that goes away is an ended push", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  await subscribe(c, file, "error");
  expect(await until(() => c.pushes.length === 1)).toBe(true);
  rmSync(file);
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.pushes[1]).toMatchObject({ kind: "ended", since: c.pushes[0].ok.cursor, ok: { missing: true } });
});

test("a turn that grows gives no push while it matches, and is named in gone when it stops", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = session(turn("Why the error?"), prompt("Look into it"));
  await subscribe(c, file, "error");
  expect(await until(() => c.pushes.length === 1)).toBe(true);
  expect(c.pushes[0].ok.count).toBe(1);
  // Turn 2's text so far is its reply: it matches.
  appendFileSync(file, note("An error in the log."));
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.pushes[1].ok).toMatchObject({ from: null, matches: [{ n: 2, in: "turn" }], gone: [], count: 2 });
  appendFileSync(file, note("The error comes from the cart."));
  await sleep(QUIET);
  expect(c.pushes.length).toBe(2);
  // A call, then another reply in its place: the words are in the turn's steps now.
  appendFileSync(file, callRow() + answer("All good."));
  expect(await until(() => c.pushes.length === 3)).toBe(true);
  expect(c.pushes[2].ok).toMatchObject({ from: null, matches: [], gone: [2], count: 1, turns: 2 });
  expect((await search(c, file, "error")).matches).toEqual([{ n: 1, in: "turn" }]);
});

test("two searches and the session itself on one connection each get their own pushes", async () => {
  const { port } = await server();
  const c = await client(port);
  const file = three();
  const { cursor } = await search(c, file, "error");
  const errors = await subscribe(c, file, "error", cursor);
  const pages = await subscribe(c, file, "page", cursor);
  const whole = (await c.ask("subscribe", { ...addr(file), cursor })).ok.sub;
  appendFileSync(file, turn("The page again"));
  expect(await until(() => c.of(pages).length === 1 && c.of(whole).length >= 1)).toBe(true);
  expect(c.of(pages)[0].ok).toMatchObject({ matches: [{ n: 5, in: "turn" }], count: 2 });
  expect(c.of(whole)[0]).toMatchObject({ kind: "appended", ok: { count: 5 } });
  expect(c.of(whole)[0].ok.turns).toBeArray();
  await sleep(QUIET);
  expect(c.of(errors)).toEqual([]);
  // One ended leaves the other.
  await c.ask("unsubscribe", { sub: pages });
  appendFileSync(file, turn("An error on the page"));
  expect(await until(() => c.of(errors).length === 1)).toBe(true);
  await sleep(QUIET);
  expect(c.of(errors)[0].ok).toMatchObject({ matches: [{ n: 6, in: "turn" }], count: 4 });
  expect(c.of(pages).length).toBe(1);
});

// A session of n turns, one in ten with an error, and a server that counts the pauses of its
// scans, ten turns apart.
const many = (n) => session(...Array.from({ length: n }, (_, i) => turn(i % 10 ? `step ${i + 1}` : `error ${i + 1}`)));
async function counted() {
  const at = { pauses: 0, hold: null };
  const s = await server({ searchSlice: 10, searchBreath: async () => { at.pauses++; if (at.hold) await at.hold(); else await sleep(0); } });
  return { ...s, at };
}

test("a change of the newest turn does not have the whole session looked at again", async () => {
  const { port, at } = await counted();
  const c = await client(port);
  const file = many(300);
  await subscribe(c, file, "error");
  expect(await until(() => c.pushes.length === 1)).toBe(true);
  expect(c.pushes[0].ok).toMatchObject({ count: 30, turns: 300 });
  // The first look at the session lets other requests in between its slices.
  expect(at.pauses).toBeGreaterThanOrEqual(25);
  const before = at.pauses;
  appendFileSync(file, prompt("Go on"));
  for (let i = 0; i < 5; i++) { appendFileSync(file, note(`Working, ${i}.`)); await sleep(300); }
  appendFileSync(file, answer("An error."));
  expect(await until(() => c.pushes.length === 2)).toBe(true);
  expect(c.pushes[1].ok).toMatchObject({ matches: [{ n: 301, in: "turn" }], count: 31 });
  expect(at.pauses).toBe(before);
});

for (const [name, stop] of [["unsubscribe", (c, sub) => c.ask("unsubscribe", { sub })], ["a closed connection", (c) => c.close()]]) {
  test(`${name} ends the work of a search under way`, async () => {
    const { srv, port, at } = await counted();
    const c = await client(port);
    const file = many(300);
    let go = null;
    at.hold = () => (at.pauses === 3 ? new Promise((r) => { go = r; }) : null);
    const sub = await subscribe(c, file, "error");
    expect(await until(() => go)).toBe(true);
    expect(srv.waiting()).toBe(true);
    await stop(c, sub);
    expect(await until(() => !srv.waiting())).toBe(true);
    go();
    await sleep(QUIET);
    expect(at.pauses).toBe(3);
    expect(c.pushes).toEqual([]);
  });
}

test("more matches than a push holds: it stays under the limit, and next brings the rest", async () => {
  const { port } = await server();
  const c = await client(port);
  const n = SEARCH_PAGE_MAX + 50;
  const file = session(...Array.from({ length: n }, (_, i) => turn(`error ${i + 1}`)));
  await subscribe(c, file, "error");
  expect(await until(() => c.pushes.length === 1, 25000)).toBe(true);
  const p = c.pushes[0].ok;
  expect(c.bytes[0]).toBeLessThan(CAP);
  expect(p).toMatchObject({ from: 0, count: n, next: SEARCH_PAGE_MAX });
  expect(p.matches.length).toBe(SEARCH_PAGE_MAX);
  const rest = await search(c, file, "error", { after: p.next });
  expect(rest.matches.map((m) => m.n)).toEqual(Array.from({ length: 50 }, (_, i) => SEARCH_PAGE_MAX + 1 + i));
  expect(rest.next).toBeNull();
}, 60000);

test("with a search index the first push is the scan's", async () => {
  const { srv, port } = await server({ searchIndex: { dir: join(temp(), "search"), minBytes: 1 }, searchSlice: 20 });
  const c = await client(port);
  const file = many(300);
  await search(c, file, "error");
  expect(await until(() => srv.searchIndexOf(file)?.cover === 300)).toBe(true);
  // "error 1" is in few turns, so the index names them all; "step" is in most, so the scan goes on.
  for (const q of ["error 1", "error", "step", "er"]) {
    const sub = await subscribe(c, file, q);
    expect(await until(() => c.of(sub).length === 1)).toBe(true);
    const want = await search(c, file, q);
    expect(c.of(sub)[0].ok.matches).toEqual(want.matches);
    expect(c.of(sub)[0].ok.count).toBe(want.count);
  }
});

// The subscription alone, on a made-up session that changes at random (numbers from a seed, so
// each run is the same): turns grow, change, answer a later one, are read again shorter, or the
// whole session starts over. The client takes a push now and then, and now and then comes back
// on a new connection with its last cursor. What it holds is always every match there is.
test("whatever changes and however late the client is, it ends up with every match", async () => {
  let x = 442;
  const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
  const words = ["error", "page", "", "an error on the page", "tidy"];
  const text = () => words[rnd(words.length)];
  const gen = "g-fuzz";
  const s = { head: "h", offset: 0, version: 0, turns: [], loaded: true, missing: false };
  const e = { s, base: 0 };
  const stale = (c) => parseSeq(c.seq).version < e.base;
  const index = { poke() {}, cover: () => 0, candidates: () => null };
  const add = () => s.turns.push({ n: s.turns.length + 1, v: s.version, prompt: text(), after: [text()], self: rnd(8) === 0 });
  const change = () => {
    s.version++;
    const what = rnd(20);
    const t = s.turns[rnd(s.turns.length)];
    if (what === 0) { s.turns = []; e.base = s.version; }
    else if (what === 1) s.turns.length = Math.max(0, s.turns.length - 1 - rnd(4));
    else if (what < 5 && t) Object.assign(t, { v: s.version, after: [text()] });
    else if (what < 8 && s.turns.length > 1) Object.assign(s.turns.at(-2), { v: s.version, after: [], self: false, answeredIn: s.turns.length });
    else if (what < 12 && s.turns.length) Object.assign(s.turns.at(-1), { v: s.version, after: [text()] });
    if (what >= 12 || !s.turns.length) add();
  };
  const kinds = { matches: 0, replaced: 0, all: 0, some: 0, paged: 0, gone: 0 };
  let over = () => {};
  const connect = (since) => {
    let on = true;
    over();
    over = () => { on = false; };
    return createSearchPush({ e, q: "error", since, gen, stale, index, slice: 7, dense: 16, pause: () => new Promise((r) => setImmediate(r)), live: () => on, notify() {}, page: 6 });
  };
  let since = null;
  let held = new Map();
  let take = connect(null);
  for (let i = 0; i < 6000; i++) {
    for (let k = rnd(i % 50 ? 4 : 40); k >= 0; k--) change();
    if (rnd(25) === 0) take = connect(since);
    if (rnd(60) === 0) { since = null; held = new Map(); take = connect(null); }
    let p = take();
    // Its look may go on over some pauses, and the session with it.
    for (let k = 0; !p && k < 20; k++) { if (rnd(4) === 0) change(); await new Promise((r) => setImmediate(r)); p = take(); }
    const want = s.turns.map((t) => ({ n: t.n, in: matchPlace(s.turns, t, "error") })).filter((m) => m.in);
    if (p) {
      expect(p.since).toEqual(since);
      const ok = JSON.parse(p.ok);
      p.ok = ok;
      expect(ok.cursor).toEqual(cursorOf(s, gen));
      expect(ok.count).toBe(want.length);
      expect(ok.matches.length + ok.gone.length).toBeLessThanOrEqual(6);
      // A push of changes names only what the client does not hold as it is.
      if (ok.from == null) {
        expect(ok.matches.length + ok.gone.length).toBeGreaterThan(0);
        expect(ok.matches.filter((m) => held.get(m.n) === m.in)).toEqual([]);
        expect(ok.gone.filter((n) => !held.has(n))).toEqual([]);
      }
      since = ok.cursor;
      apply(held, p);
      // The rest of the matches, as the search op pages them from next.
      if (ok.next != null) for (const m of want) if (m.n > ok.next) held.set(m.n, m.in);
      kinds[p.kind]++;
      kinds[ok.from == null ? "some" : "all"]++;
      if (ok.next != null) kinds.paged++;
      if (ok.gone.length) kinds.gone++;
    }
    expect(list(held)).toEqual(want);
  }
  // Every way a push can go came up many times.
  for (const [k, n] of Object.entries(kinds)) expect([k, n > 50]).toEqual([k, true]);
});

test("a turn that stops matching and matches again before a push goes out is no push", async () => {
  const s = { head: "h", offset: 0, version: 0, loaded: true, missing: false, turns: Array.from({ length: 30 }, (_, i) => ({ n: i + 1, v: 0, prompt: i === 1 ? "error" : "tidy", after: [], self: false })) };
  const index = { poke() {}, cover: () => 0, candidates: () => null };
  let told = 0;
  const pause = () => new Promise((r) => setImmediate(r));
  const take = createSearchPush({ e: { s, base: 0 }, q: "error", since: null, gen: "g-again", stale: () => false, index, slice: 7, dense: 16, pause, live: () => true, notify: () => { told++; } });
  const say = (prompt) => Object.assign(s.turns[1], { prompt, v: ++s.version });
  // Each look is over 30 turns, 7 at a time: the server says when it is done.
  const looked = async () => { const before = told; expect(take()).toBeNull(); expect(await until(() => told > before)).toBe(true); };
  await looked();
  expect(JSON.parse(take().ok)).toMatchObject({ from: 0, count: 1 });
  say("tidy");
  expect(take()).toBeNull();
  say("error");
  expect(await until(() => told === 2)).toBe(true);
  // The look that saw it change back may have gone on by itself, or goes on now.
  for (let i = 0; i < 20; i++) { expect(take()).toBeNull(); await pause(); }
  say("tidy");
  await looked();
  expect(JSON.parse(take().ok)).toMatchObject({ from: null, matches: [], gone: [2], count: 0 });
});
