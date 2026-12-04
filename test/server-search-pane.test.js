// bun test: a pane through a search done by its machine's session server (main.js turnMatches,
// askSearch and searchStamp, with mods/agent-threads/search.js). The server is
// test/server-fake.js behind rpcHook. A pane that let go of its oldest turns reads the
// server's numbers as the whole session's; a result that does not cover the session, a server
// lost during a search and a session read here all leave the pane on its own search.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { draw, setup, fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { threadMatches } from "../mods/agent-threads/core/turns.js";
import { droppedOf, measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";

setup();

const ID = "00000000-0000-4000-8000-000000000057";
const CWD = "/w/shop";
const PID = 99999996;
const at = (i) => `2026-11-01T09:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const prompt = (i, text) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "user", message: { role: "user", content: text }, uuid: uuid(i), timestamp: at(i) });
const answer = (i, text) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: uuid(100000 + i), timestamp: at(i) });
// Turns from to to: every third prompt names the cart.
const lines = (from, to) => {
  const out = [];
  for (let i = from; i <= to; i++) out.push(prompt(i, i % 3 === 0 ? `Fix the cart total, step ${i}.` : `Tidy the checkout page, step ${i}.`), answer(i, `Done, step ${i}.`));
  return `${out.join("\n")}\n`;
};

let fakes = [];
let views = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
});
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// A pane on machine m1, on a session of n turns there, read through the fake server.
async function remotePane(n = 30, { methods, refuse } = {}) {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  writeFileSync(file, lines(1, n));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const fake = fakeServers();
  if (methods !== undefined) fake.methods = methods;
  if (refuse) fake.refuse = refuse;
  fakes.push(fake);
  H.rpcHook = fake.hook("m1");
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && v.current()?.loaded && !v.reading, 1200);
  return { v, cx, fake, file, s: v.current() };
}
const searches = (fake) => fake.reqs.filter((r) => r.op === "search");
// The stamp main.js keeps a result under (searchStamp).
const stamp = (s) => `${s.turns.length}.${droppedOf(s)}.${s.version ?? 0}`;
const result = (v, s, q) => v.srvSearch?.get(s.file, q, stamp(s)) ?? null;
const settled = (v) => Promise.all(v.srvSearch ? [...v.srvSearch.byKey.values()].map((e) => e.job) : []).then(() => waitFor(() => ![...(v.srvSearch?.byKey.values() ?? [])].some((e) => e.job), 200));
// The prompts of the turns the pane's search shows.
const shown = (v, s, q) => s.turns.filter((t) => v.turnMatches(s, t, q)).map((t) => t.prompt);
// The field's count once it is whole: the count runs a slice (4 ms) a call, and a slow runner
// can need more than one for 30 turns.
const whole = (v) => { let c = v.filterCount(); for (let i = 0; i < 500 && c.startsWith("Searching"); i++) c = v.filterCount(); return c; };
const own = (s, q) => s.turns.filter((t) => threadMatches(s.turns, t, q)).map((t) => t.prompt);

test("a pane on another machine asks its server for a search, and uses the result", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  expect(s.srv).toBe(true);
  v.setQuery("cart", cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(searches(fake).length).toBe(1);
  expect(searches(fake)[0].q).toBe("cart");
  expect([...result(v, s, "cart")]).toEqual([3, 6, 9, 12, 15, 18, 21, 24, 27, 30]);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(shown(v, s, "cart").length).toBe(10);
  // The result in hand is not asked for again.
  v.askSearch(cx);
  expect(searches(fake).length).toBe(1);
}, 60000);

test("a pane that let go of its oldest turns reads the server's numbers as the whole session's", async () => {
  const { v, cx, s } = await remotePane(30);
  measure(s);
  const k = trim(s, Math.floor(sessionBytes(s, 1) / 2), 1);
  expect(k).toBeGreaterThan(3);
  expect(k).toBeLessThan(27);
  expect(droppedOf(s)).toBe(k);
  expect(s.turns[0].n).toBe(1);
  v.setQuery("cart", cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  // The server answers for all 30 turns; the pane shows the ones it still holds, by its own
  // numbers, and they are the ones its own search finds.
  expect(result(v, s, "cart").size).toBe(10);
  const want = own(s, "cart");
  expect(want.length).toBeGreaterThan(0);
  expect(shown(v, s, "cart")).toEqual(want);
  for (const p of shown(v, s, "cart")) expect(p).toContain("cart");
  // One turn alone, the session's last: its number there is 30, and under 30 here.
  v.setQuery("step 30.", cx);
  expect(await waitFor(() => result(v, s, "step 30."))).toBe(true);
  expect([...result(v, s, "step 30.")]).toEqual([30]);
  expect(shown(v, s, "step 30.")).toEqual(["Fix the cart total, step 30."]);
}, 60000);

test("a server that has not read the whole session leaves the pane on its own search", async () => {
  const { v, cx, fake, file, s } = await remotePane(30);
  // The machine's server was replaced and has read 9 of the 30 turns when it answers.
  fake.answer({ id: 0, v: 1, op: "open", file, harness: "claude" });
  fake.fakes.get(file).searchState = { loaded: false, turns: 9 };
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  await settled(v);
  expect(result(v, s, "cart")).toBeNull();
  // Every match is shown, the ones past the server's ninth turn included.
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(shown(v, s, "cart").length).toBe(10);
  // Read fewer turns than the pane holds, though it says it is done: no result either.
  fake.fakes.get(file).searchState = { loaded: true, turns: 9 };
  v.setQuery("checkout", cx);
  expect(await waitFor(() => searches(fake).length === 2)).toBe(true);
  await settled(v);
  expect(result(v, s, "checkout")).toBeNull();
  expect(shown(v, s, "checkout").length).toBe(20);
}, 60000);

test("a server lost during a search leaves the pane on its own search, and it is not asked again", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  fake.down = 7;
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length >= 1)).toBe(true);
  await settled(v);
  expect(result(v, s, "cart")).toBeNull();
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(shown(v, s, "cart").length).toBe(10);
  const sent = searches(fake).length;
  v.setQuery("checkout", cx);
  await settled(v);
  expect(searches(fake).length).toBe(sent);
  expect(shown(v, s, "checkout").length).toBe(20);
}, 60000);

test("a session that grew is searched again for its new state after the next read", async () => {
  const { v, cx, fake, file, s } = await remotePane(30);
  v.setQuery("cart", cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  const before = stamp(s);
  appendFileSync(file, lines(31, 33));
  v.srvSearch.gap = 0;
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 33 && !v.reading)).toBe(true);
  expect(stamp(s)).not.toBe(before);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(searches(fake).length).toBe(2);
  expect(result(v, s, "cart").has(33)).toBe(true);
  expect(shown(v, s, "cart").length).toBe(11);
}, 60000);

test("a session read here is never asked of a server", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  s.srv = false;
  v.setQuery("cart", cx);
  await new Promise((r) => setTimeout(r, 50));
  expect(searches(fake).length).toBe(0);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
}, 60000);

test("while the server's first result is out the field says Searching, with the matches so far, and the pane does not search by itself", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  // Pages of 3 matches, and the second page held until the test lets it go.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => {
    if (req?.op !== "search") return hook(at, req);
    if (req.after) await held;
    return hook(at, { ...req, limit: 3 });
  };
  v.setQuery("cart", cx);
  // Out from the keystroke on: nothing is matched by the pane's own search.
  expect(v.searchPending("cart")).toBe(true);
  expect(v.filterCount()).toBe("Searching…");
  expect(shown(v, s, "cart")).toEqual([]);
  expect(await waitFor(() => v.searchView(s, "cart")?.set.size === 3)).toBe(true);
  expect(searches(fake).length).toBe(1);
  expect(v.filterCount()).toBe("Searching… 3 so far");
  expect(shown(v, s, "cart").length).toBe(3);
  expect(result(v, s, "cart")).toBeNull();
  release();
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(v.searchPending("cart")).toBe(false);
  expect(whole(v).startsWith("Searching")).toBe(false);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(searches(fake).length).toBe(4);
}, 60000);

test("a session that grew keeps its result while the next one is out: the new turns are looked at here, and the server is asked only for what changed", async () => {
  const { v, cx, fake, file, s } = await remotePane(30);
  v.setQuery("cart", cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  const kept = result(v, s, "cart");
  // The next search is held, so the pane is seen between the read and the result.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => { if (req?.op === "search") await held; return hook(at, req); };
  appendFileSync(file, lines(31, 33));
  v.srvSearch.gap = 0;
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 33 && !v.reading)).toBe(true);
  expect(result(v, s, "cart")).toBeNull();
  const view = v.searchView(s, "cart");
  expect(view.set).toBe(kept);
  expect(view.upTo).toBe(30);
  expect(view.pending).toBe(false);
  expect(whole(v).startsWith("Searching")).toBe(false);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(shown(v, s, "cart").length).toBe(11);
  release();
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  const last = searches(fake).at(-1);
  expect(last.since).toBeTruthy();
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
}, 60000);

test("a server lost while a result is out takes the pane from Searching to its own search", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => { if (req?.op === "search") { await held; fake.down = 7; } return hook(at, req); };
  v.setQuery("cart", cx);
  expect(v.filterCount()).toBe("Searching…");
  release();
  await settled(v);
  expect(await waitFor(() => !v.searchPending("cart"))).toBe(true);
  expect(result(v, s, "cart")).toBeNull();
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(whole(v).startsWith("Searching")).toBe(false);
}, 60000);

test("a server whose hello names no search is never asked, and the pane searches by itself", async () => {
  // A server from before the method: no methods map in its hello.
  const { v, cx, fake, s } = await remotePane(30, { methods: null });
  expect(s.srv).toBe(true);
  v.setQuery("cart", cx);
  await new Promise((r) => setTimeout(r, 50));
  expect(searches(fake).length).toBe(0);
  expect(v.srvSearch ?? null).toBeNull();
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  expect(shown(v, s, "cart").length).toBe(10);
}, 60000);

test("a server whose search is another version is never asked", async () => {
  const { v, cx, fake, s } = await remotePane(30, { methods: { search: 2 } });
  v.setQuery("cart", cx);
  await new Promise((r) => setTimeout(r, 50));
  expect(searches(fake).length).toBe(0);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
}, 60000);

test("a server that refuses the search its hello named is asked once, and the session stays read through it", async () => {
  const { v, cx, fake, s } = await remotePane(30, { refuse: { search: "unknown_op" } });
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  await settled(v);
  expect(result(v, s, "cart")).toBeNull();
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
  // Another query, and the gap between asks gone: still not asked, and the server is still on.
  v.srvSearch.gap = 0;
  v.setQuery("checkout", cx);
  v.askSearch(cx);
  await new Promise((r) => setTimeout(r, 50));
  expect(searches(fake).length).toBe(1);
  expect(shown(v, s, "checkout").length).toBe(20);
  expect(s.srv).toBe(true);
}, 60000);

test("a search the server cancels is not a server without search: the next query is asked", async () => {
  const { v, cx, fake, s } = await remotePane(30, { refuse: { search: "cancelled" } });
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  await settled(v);
  expect(result(v, s, "cart")).toBeNull();
  fake.refuse = null;
  v.setQuery("checkout", cx);
  expect(await waitFor(() => result(v, s, "checkout"))).toBe(true);
  expect(shown(v, s, "checkout").length).toBe(20);
}, 60000);

test("clearing the search field ends a search that is between pages", async () => {
  const { v, cx, fake, file, s } = await remotePane(30);
  // Pages of 2 matches, so "cart" (10 matches) takes several requests; the first is held.
  const real = fake.answer;
  let hold;
  const held = new Promise((r) => { hold = r; });
  let first = true;
  fake.answer = async (req) => {
    if (req?.op !== "search") return real(req);
    const r = await real({ ...req, limit: 2 });
    if (first) { first = false; await held; }
    return r;
  };
  H.rpcHook = fake.hook("m1");
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  v.setQuery("", cx);
  hold();
  await new Promise((r) => setTimeout(r, 100));
  // No second page was asked for, and no result was kept.
  expect(searches(fake).length).toBe(1);
  expect(result(v, s, "cart")).toBeNull();
  expect(file).toBeTruthy();
}, 60000);

// A search request held until hold() is called; every other request is answered at once.
function holdSearch(fake) {
  const real = fake.answer;
  let hold;
  const held = new Promise((r) => { hold = r; });
  let first = true;
  fake.answer = async (req) => {
    if (req?.op !== "search") return real(req);
    const r = await real(req);
    if (first) { first = false; await held; }
    return r;
  };
  H.rpcHook = fake.hook("m1");
  return hold;
}

test("closing the pane while a search is out ends it quietly: the search's task does not throw and nothing more is asked", async () => {
  const { v, cx, fake } = await remotePane(30);
  const hold = holdSearch(fake);
  const from = cx.pending.length;
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  const tasks = cx.pending.slice(from);
  expect(tasks.length).toBeGreaterThan(0);
  v.close();
  hold();
  const ends = await Promise.allSettled(tasks);
  expect(ends.filter((e) => e.status === "rejected").map((e) => String(e.reason))).toEqual([]);
  await new Promise((r) => setTimeout(r, 50));
  expect(searches(fake).length).toBe(1);
}, 60000);

test("a query cleared and typed again at once is asked of the server again", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  const hold = holdSearch(fake);
  v.setQuery("cart", cx);
  expect(await waitFor(() => searches(fake).length === 1)).toBe(true);
  v.setQuery("", cx);
  // Inside the gap between asks (1 s): the search that was stopped does not count as asked.
  v.setQuery("cart", cx);
  hold();
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(searches(fake).length).toBe(2);
  expect(shown(v, s, "cart")).toEqual(own(s, "cart"));
}, 60000);

test("a new search goes to its newest match once the server's whole result is in, not to the newest of the pages so far", async () => {
  const { v, cx, s } = await remotePane(30);
  v.width = 900;
  draw(v, cx);
  // Pages of 3 matches, oldest first, and the second page held until the test lets it go.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => {
    if (req?.op !== "search") return hook(at, req);
    if (req.after) await held;
    return hook(at, { ...req, limit: 3 });
  };
  v.sel = "0:1";
  v.setQuery("cart", cx);
  expect(await waitFor(() => v.searchView(s, "cart")?.set.size === 3)).toBe(true);
  draw(v, cx);
  // The matches so far are counted from the server's pages, and the selection has not moved.
  expect(v.filterCount()).toBe("Searching… 3 so far");
  expect(v.matchKeys()).toEqual(["0:3", "0:6", "0:9"]);
  expect(v.sel).toBe("0:1");
  release();
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(await waitFor(() => { draw(v, cx); return v.sel === "0:30"; }, 80)).toBe(true);
  // The count is the whole result's, with the keys the pane's own search gives.
  expect(whole(v)).toBe("1 of 10 · newest first");
  expect(v.matchKeys()).toEqual(s.turns.filter((t) => threadMatches(s.turns, t, "cart")).map((t) => `0:${t.n}`));
}, 60000);

test("an answer the pane kept for a turn does not stand in for the server's result", async () => {
  const { v, cx, s } = await remotePane(30);
  // The pane's own search first, with no server asked: every turn's answer is kept (hitOf).
  v.query = "cart";
  expect(s.turns.filter((t) => v.hitOf(s, t, "cart")).length).toBe(10);
  // A server's result that differs is what the pane then shows.
  H.rpcHook = ((hook) => async (at, req) => {
    const r = await hook(at, req);
    if (req?.op !== "search") return r;
    return { ...r, ok: { ...r.ok, matches: r.ok.matches.filter((m) => m.n > 15) } };
  })(H.rpcHook);
  v.askSearch(cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  expect(s.turns.filter((t) => v.hitOf(s, t, "cart")).map((t) => t.n)).toEqual([18, 21, 24, 27, 30]);
  whole(v);
  expect(v.findStep().hit).toBe(5);
}, 60000);

test("a count taken while the server's first result was out is not shown as the whole count once the result is in", async () => {
  const { v, cx, s } = await remotePane(30);
  // The first page held: the count of the matches so far is whole, and holds none.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => {
    if (req?.op === "search") await held;
    return hook(at, req);
  };
  v.setQuery("cart", cx);
  expect(v.filterCount()).toBe("Searching…");
  expect(v.findStep().done).toBe(true);
  release();
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  // The count of the result, a turn a slice as on a long session: until it is whole the field
  // says it is searching, never that there is no match.
  const real = performance.now;
  let T = real.call(performance);
  performance.now = () => (T += 100);
  const said = [];
  try {
    for (let i = 0; i < 40 && !said.at(-1)?.includes(" of "); i++) said.push(v.filterCount());
  } finally { performance.now = real; }
  expect(said.filter((x) => !x.startsWith("Searching") && !x.includes(" of 10") && x !== "10 matches")).toEqual([]);
  expect(said.length).toBeGreaterThan(5);
  expect(said.at(-1)).toContain("of 10");
}, 60000);

test("a search for other words ends the one still reading its pages, and a cleared field ends it too", async () => {
  const { v, cx, fake, s } = await remotePane(30);
  v.setQuery("checkout", cx);
  expect(await waitFor(() => result(v, s, "checkout"))).toBe(true);
  // Pages of 3 matches for the cart, the second held until the test lets it go.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (at, req) => {
    if (req?.op !== "search") return hook(at, req);
    if (req.q === "cart" && req.after) await held;
    return hook(at, { ...req, limit: 3 });
  };
  v.setQuery("cart", cx);
  expect(await waitFor(() => v.searchView(s, "cart")?.set.size === 3)).toBe(true);
  // Back to the words whose result is in hand: the cart's search reads no further page, and
  // the result in hand stays.
  v.setQuery("checkout", cx);
  release();
  await settled(v);
  await new Promise((r) => setTimeout(r, 100));
  expect(searches(fake).filter((r) => r.q === "cart").length).toBe(2);
  expect(result(v, s, "checkout")).not.toBeNull();
  expect(shown(v, s, "checkout")).toEqual(own(s, "checkout"));
  // A cleared field ends a running search as well.
  let release2;
  const held2 = new Promise((r) => { release2 = r; });
  H.rpcHook = async (at, req) => {
    if (req?.op !== "search") return hook(at, req);
    if (req.q === "step" && req.after) await held2;
    return hook(at, { ...req, limit: 3 });
  };
  v.setQuery("step", cx);
  expect(await waitFor(() => v.searchView(s, "step")?.set.size === 3)).toBe(true);
  v.setQuery("", cx);
  release2();
  await settled(v);
  await new Promise((r) => setTimeout(r, 100));
  expect(searches(fake).filter((r) => r.q === "step").length).toBe(2);
}, 60000);

test("while the rows are still built for a new search, the field's total is the search's own, not the old rows'", async () => {
  const { v, cx, s } = await remotePane(60);
  v.width = 900;
  v.setQuery("cart", cx);
  expect(await waitFor(() => result(v, s, "cart"))).toBe(true);
  for (let k = 0; k < 50; k++) { draw(v, cx); cx.flush(0); if (!v.rowJob) break; }
  expect(whole(v)).toBe("1 of 20 · newest first");
  // The rows a turn or two a draw, as on a long session: the count is whole (a lookup in the
  // server's result) many draws before the rows are.
  v.buildMax = () => 0;
  v.setQuery("checkout", cx);
  expect(await waitFor(() => result(v, s, "checkout"))).toBe(true);
  const said = new Set();
  let building = 0;
  for (let k = 0; k < 400; k++) {
    draw(v, cx);
    cx.flush(0);
    if (v.rowJob) building++;
    said.add(v.filterCount());
    if (!v.rowJob && v.searchDone() && !v.findLand) break;
  }
  expect(building).toBeGreaterThan(3);
  expect([...said].filter((x) => !x.startsWith("Searching") && x !== "40 matches" && !x.includes(" of 40"))).toEqual([]);
  expect(whole(v)).toBe("1 of 40 · newest first");
}, 60000);
