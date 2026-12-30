// bun test: typing in the search field asks a session's server once the reader pauses (main.js
// setQuery, searchPause and searchNow, SEARCH_PAUSE_MS in search.js). During the pause the pane
// says it is searching: no count, no "No matches" and no search of its own. A short session held
// whole is searched here meanwhile, at every letter. Anything but typing asks at once. The server is test/server-fake.js behind rpcHook, and the pause runs on the
// harness's timers (cx.flush), never on the clock.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { draw, setup, fakeMachine, heldClock, makeCx, settleRows, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { threadMatches } from "../mods/agent-threads/core/turns.js";
import { droppedOf, measure, sessionBytes, trim } from "../mods/agent-threads/budget.js";
import { SEARCH_PAUSE_MS, ServerSearch } from "../mods/agent-threads/search.js";

setup();

const ID = "00000000-0000-4000-8000-000000000561";
const CWD = "/w/shop";
const PID = 99999995;
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString();
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const prompt = (i, text) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "user", message: { role: "user", content: text }, uuid: uuid(i), timestamp: at(i) });
const answer = (i) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `Done, step ${i}.` }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }, uuid: uuid(100000 + i), timestamp: at(i) });
// Turns from to to: every third prompt names a quokka.
const lines = (from, to) => {
  const out = [];
  for (let i = from; i <= to; i++) out.push(prompt(i, i % 3 === 0 ? `Feed the quokka, step ${i}.` : `Tidy the checkout page, step ${i}.`), answer(i));
  return `${out.join("\n")}\n`;
};

// The words of each search a pane starts, as it starts it: the request itself reaches the
// server a few steps of its task later (asked).
let started = [];
const fetch = ServerSearch.prototype.fetch;
beforeEach(() => {
  started = [];
  ServerSearch.prototype.fetch = function (key, q, ...rest) { started.push(q); return fetch.call(this, key, q, ...rest); };
});

let fakes = [];
let views = [];
afterEach(() => {
  ServerSearch.prototype.fetch = fetch;
  H.windowVisible = true;
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
});
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// More turns than the pane searches by itself while the reader types (main.js SEARCH_HERE_MAX).
const LONG = 330;
// A pane on machine m1, on a session of n turns there, read through the fake server. set: the
// fake server's own settings from the start (server-route.js).
async function remotePane(n = LONG, set = {}) {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  writeFileSync(file, lines(1, n));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const fake = Object.assign(fakeServers(), set);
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
  v.width = 900;
  settleRows(v, cx);
  // Herdr's field reports a value the pane sets as a change too, as typing is.
  const own = v.input.set_value;
  v.input.set_value = (x) => { own(x); v.input.handlers.change(null, cx); };
  // The field's text after a key or a paste.
  const put = (text) => { own(text); v.input.handlers.change(null, cx); };
  return { v, cx, fake, file, dir, m, s: v.current(), put };
}
// Types words a letter at a time, with a draw after each, and gives what the field said.
function type({ v, cx, put }, words) {
  const said = [];
  for (let i = 1; i <= words.length; i++) { put(words.slice(0, i)); said.push(v.filterCount()); draw(v, cx); said.push(v.filterCount()); }
  return said;
}
const asked = (fake) => fake.reqs.filter((r) => r.op === "search").map((r) => r.q);
const waits = (cx) => cx.timers.filter((x) => x.ms === SEARCH_PAUSE_MS).length;
const pause = (cx) => cx.flush(SEARCH_PAUSE_MS);
const own = (s, q) => s.turns.filter((t) => threadMatches(s.turns, t, q)).map((t) => t.n);
const listed = (v, s, q) => s.turns.filter((t) => v.turnMatches(s, t, q)).map((t) => t.n);
const whole = (v) => { let c = v.filterCount(); for (let i = 0; i < 500 && c.startsWith("Searching"); i++) c = v.filterCount(); return c; };
const isIn = (v, q) => waitFor(() => { const w = v.searchView(v.current(), q); return Boolean(w) && !w.pending; });
// The 1 s clock's work, now and with the pause over.
const tick = (cx) => { for (const t of cx.everies.filter((x) => x.ms === 1000)) t.fn(cx); };
function tickLater(cx) {
  const real = performance.now;
  performance.now = () => real.call(performance) + SEARCH_PAUSE_MS;
  try { tick(cx); } finally { performance.now = real; }
}
// Holds each search until the call it gives.
function holdSearch() {
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => { if (req?.op === "search") await held; return hook(on, req); };
  return release;
}
// Pages of 3 matches, each after the first held until the call it gives.
function holdPages() {
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => {
    if (req?.op !== "search") return hook(on, req);
    if (req.after) await held;
    return hook(on, { ...req, limit: 3 });
  };
  return release;
}

test("typing quokka without a pause asks the server for quokka once", async () => {
  const p = await remotePane();
  const { v, cx, fake, s } = p;
  type(p, "quokka");
  // The first letter's own pause runs out while the reader still types: nothing is asked.
  cx.flush(SEARCH_PAUSE_MS - 1);
  cx.timers.splice(cx.timers.findIndex((x) => x.ms === SEARCH_PAUSE_MS), 1)[0].fn(cx);
  expect(started).toEqual([]);
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(asked(fake)).toEqual(["quokka"]);
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  settleRows(v, cx);
  expect(v.sel).toBe("0:330");
  expect(whole(v)).toBe("1 of 110 · newest first");
}, 60000);

test("during the pause the field says Searching at every letter, the list holds no match of the pane's own, and the selection stays", async () => {
  const p = await remotePane(30);
  const { v, cx, s } = p;
  // The oldest turns are not held: a count of the pane's own would say "in the newest 20 turns".
  measure(s);
  expect(trim(s, Math.floor(sessionBytes(s, 1) / 2), 1)).toBeGreaterThan(3);
  expect(droppedOf(s)).toBeGreaterThan(3);
  settleRows(v, cx);
  v.sel = "0:2";
  v.follow = false;
  // Words in many turns, in some and in none.
  for (const words of ["step", "quokka", "zebra"]) {
    expect(new Set(type(p, words))).toEqual(new Set(["Searching…"]));
    settleRows(v, cx);
    expect(v.filterCount()).toBe("Searching…");
    expect(v.searchPart()).toBe("");
    expect(v.matchKeys()).toEqual([]);
    expect(v.turnKeys(v.allRows())).toEqual([]);
    expect(v.sel).toBe("0:2");
    // No turn was searched here: the pane's own search keeps each turn's answer (hitOf).
    expect(s.turns.some((t) => v.hitMemo?.has(t))).toBe(false);
  }
  // The pause is over: the search is out, and the field still says so until its result.
  pause(cx);
  expect(v.filterCount()).toBe("Searching…");
  expect(await isIn(v, "zebra")).toBe(true);
  expect(whole(v)).toBe("No matches");
}, 60000);

test("a paste is asked for once, after the pause, and a letter more starts the pause over", async () => {
  const { v, cx, fake, put } = await remotePane();
  put("quokk");
  expect(v.filterCount()).toBe("Searching…");
  put("quokka");
  // A space at the end changes no words, and is typing all the same.
  put("quokka ");
  expect(started).toEqual([]);
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(asked(fake)).toEqual(["quokka"]);
  // The same words with their result in: nothing to wait for.
  put("quokka  ");
  expect(waits(cx)).toBe(0);
  expect(started).toEqual(["quokka"]);
}, 60000);

test("a search set by a command asks at once, also while typed words wait, which are not asked", async () => {
  const { v, cx, fake, put } = await remotePane();
  put("check");
  expect(v.action("search:quokka", cx)).toBe(true);
  expect(started).toEqual(["quokka"]);
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(started).toEqual(["quokka"]);
  expect(asked(fake)).toEqual(["quokka"]);
  // The very words that wait: asked at once too.
  put("tidy");
  v.action("search:tidy", cx);
  expect(started).toEqual(["quokka", "tidy"]);
}, 60000);

test("Enter before the pause is over asks at once, gives the keys to the list, and the search still goes to its newest match", async () => {
  const { v, cx, fake, put } = await remotePane();
  v.action("filter", cx);
  put("quokka");
  v.sel = "0:329";
  v.findLand.sel = "0:329";
  expect(v.action("open", cx)).toBe(true);
  expect(started).toEqual(["quokka"]);
  expect(v.filtering).toBe(false);
  // The press opens no turn: the one selected is none of the search's.
  expect(v.open.size).toBe(0);
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  settleRows(v, cx);
  expect(v.sel).toBe("0:330");
  expect(asked(fake)).toEqual(["quokka"]);
  // With the result in, a press is what it always was.
  v.action("olderMatch", cx);
  expect(v.sel).toBe("0:327");
}, 60000);

test("a step before the pause is over asks at once, whichever key it is", async () => {
  const { v, cx, fake, put } = await remotePane();
  const words = { prev: "quokka", next: "checkout", olderMatch: "feed", newerMatch: "tidy" };
  for (const [name, q] of Object.entries(words)) {
    put(q);
    expect(started).not.toContain(q);
    expect(v.action(name, cx)).toBe(true);
    expect(started.at(-1)).toBe(q);
    expect(await isIn(v, q)).toBe(true);
    settleRows(v, cx);
    expect(v.matchPlace().at).toBe(1);
  }
  pause(cx);
  expect(asked(fake)).toEqual(Object.values(words));
}, 60000);

test("a cleared field asks nothing, however it is cleared, and a jump to a turn's number asks nothing", async () => {
  const { v, cx, fake, put } = await remotePane();
  put("quokka");
  put("");
  expect(v.filterCount()).toBe(null);
  pause(cx);
  put("quokka");
  expect(v.action("escape", cx)).toBe(true);
  pause(cx);
  put("quokka");
  expect(v.action("jump", cx)).toBe(true);
  pause(cx);
  for (const x of ["#", "#1", "#12"]) { put(x); expect(waits(cx)).toBe(0); }
  expect(v.sel).toBe("0:12");
  pause(cx);
  expect(started).toEqual([]);
  expect(asked(fake)).toEqual([]);
}, 60000);

test("the running search for the words before ends at the next letter, not after the pause", async () => {
  const { v, cx, fake, s, put } = await remotePane();
  const release = holdPages();
  cx.pending = [];
  put("quokka");
  pause(cx);
  expect(await waitFor(() => v.searchView(s, "quokka")?.set.size === 3)).toBe(true);
  const sent = asked(fake).length;
  put("quokkas");
  expect([...v.srvSearch.byKey.values()].map((e) => e.job)).toEqual([null]);
  release();
  await Promise.allSettled(cx.pending);
  // The page that was out at the most.
  expect(asked(fake).filter((q) => q === "quokka").length).toBeLessThanOrEqual(sent + 1);
  // Back to those words inside the gap between two asks: they wait and are asked as new ones,
  // and the pane does not search by itself meanwhile.
  put("quokka");
  expect(v.filterCount()).toBe("Searching…");
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
}, 60000);

test("back to words whose result is kept, the matches show at once and nothing is asked", async () => {
  const { v, cx, fake, s, put } = await remotePane();
  put("quokka");
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  put("quokkas");
  expect(v.filterCount()).toBe("Searching…");
  put("quokka");
  expect(whole(v)).toContain("of 110");
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  pause(cx);
  expect(asked(fake)).toEqual(["quokka"]);
}, 60000);

test("a session read here is searched here at every letter, with no wait", async () => {
  const p = await remotePane(30, { helloV: 2 });
  const { v, cx, fake, s, put } = p;
  expect(s.srv).toBe(false);
  put("quo");
  expect(waits(cx)).toBe(0);
  expect(listed(v, s, "quo")).toEqual(own(s, "quo"));
  expect(whole(v)).toBe("1 of 10 · newest first");
  put("zebra");
  expect(whole(v)).toBe("No matches");
  pause(cx);
  expect(started).toEqual([]);
  expect(asked(fake)).toEqual([]);
}, 60000);

test("a session that grows during the pause is asked for once, with its new turns", async () => {
  const { v, cx, fake, file, s, put } = await remotePane();
  put("quokka");
  appendFileSync(file, lines(331, 333));
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 333 && !v.reading)).toBe(true);
  // Another pane's read of the session is one more reason to ask (fastTick).
  v.shareDue = true;
  for (const t of cx.everies.filter((x) => x.ms === 120)) t.fn(cx);
  expect(v.shareDue).toBe(false);
  expect(started).toEqual([]);
  expect(v.filterCount()).toBe("Searching…");
  pause(cx);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(asked(fake)).toEqual(["quokka"]);
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  expect(listed(v, s, "quokka")).toContain(333);
}, 60000);

test("a pane closed during the pause asks nothing and touches nothing", async () => {
  const { v, cx, fake, put } = await remotePane();
  put("quokka");
  v.close();
  pause(cx);
  expect(Object.keys(v)).toEqual(["forgotten"]);
  expect(started).toEqual([]);
  expect(asked(fake)).toEqual([]);
}, 60000);

test("a pane whose window goes off screen during the pause asks nothing until it is back, and then once", async () => {
  const { v, cx, fake, put } = await remotePane();
  const tick = () => { for (const t of cx.everies.filter((x) => x.ms === 1000)) t.fn(cx); };
  put("quokka");
  H.windowVisible = false;
  tick();
  expect(v.resting).toBe(true);
  pause(cx);
  expect(started).toEqual([]);
  expect(v.filterCount()).toBe("Searching…");
  H.windowVisible = true;
  tick();
  expect(started).toEqual(["quokka"]);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(await waitFor(() => !v.reading)).toBe(true);
  expect(asked(fake)).toEqual(["quokka"]);
}, 60000);

test("a session that starts over, or is swapped for another, during the pause is not asked for until it is read, and then once", async () => {
  const { v, cx, fake, file, s, put } = await remotePane();
  put("quokka");
  v.restart(s, true);
  pause(cx);
  // Not read yet: there is nothing to ask about, and no pause left that would hold a read's ask.
  expect(started).toEqual([]);
  v.read(cx);
  expect(await waitFor(() => s.loaded && s.turns.length === 330 && !v.reading)).toBe(true);
  // The read that ends the load asks nothing (askSearch needs a loaded session); the next does.
  appendFileSync(file, lines(331, 333));
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 333 && !v.reading)).toBe(true);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(asked(fake)).toEqual(["quokka"]);
  // The pane picks another transcript while new words wait: its session is not read yet.
  put("checkout");
  v.pick({ path: file }, cx);
  expect(v.current()).not.toBe(s);
  expect(v.current()?.loaded).toBeFalsy();
  draw(v, cx);
  pause(cx);
  expect(started).toEqual(["quokka"]);
  expect(v.query).toBe("checkout");
  expect(v.searchPending("checkout")).toBe(false);
}, 60000);

test("a server lost during the pause leaves the pane on its own search once the pause is over", async () => {
  const { v, cx, fake, s, put } = await remotePane();
  put("quokka");
  fake.down = 7;
  pause(cx);
  expect(await waitFor(() => !v.searchPending("quokka"))).toBe(true);
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  expect(whole(v)).toContain("110");
}, 60000);

test("a server known to be lost before the pause is over is not asked, and the pane is drawn again with its own search", async () => {
  const { v, cx, s, put } = await remotePane();
  put("tidy");
  expect(waits(cx)).toBe(1);
  s.srv = false;
  let draws = 0;
  cx.notifyHook = () => { draws++; };
  // The pause's own timer alone: others ask for draws too.
  cx.timers.splice(cx.timers.findIndex((x) => x.ms === SEARCH_PAUSE_MS), 1)[0].fn(cx);
  cx.notifyHook = null;
  expect(draws).toBe(1);
  expect(started).toEqual([]);
  expect(listed(v, s, "tidy")).toEqual(own(s, "tidy"));
}, 60000);

test("a short session held whole filters at every letter, and its list never goes empty or says Searching, while its server is asked once", async () => {
  const { v, cx, fake, s, put } = await remotePane(8);
  // The server's reply held, so the pane is also seen with the search out.
  let release;
  const held = new Promise((r) => { release = r; });
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => { if (req?.op === "search") await held; return hook(on, req); };
  // What one draw shows: the field, the list's turns and the selection. The clock is held, so
  // the count takes one slice on a busy machine too.
  const seen = () => heldClock(() => { settleRows(v, cx); return [v.filterCount(), v.turnKeys(v.allRows()), v.sel]; });
  const quokkas = ["1 of 2 · newest first", ["0:3", "0:6"], "0:6"];
  for (const words of ["q", "qu", "quo", "quok", "quokk", "quokka"]) {
    heldClock(() => put(words));
    expect(seen()).toEqual(quokkas);
  }
  expect(started).toEqual([]);
  pause(cx);
  expect(started).toEqual(["quokka"]);
  expect(seen()).toEqual(quokkas);
  release();
  expect(await isIn(v, "quokka")).toBe(true);
  expect(seen()).toEqual(quokkas);
  expect(asked(fake)).toEqual(["quokka"]);
  // From here on the server's result is what the list shows.
  expect(v.searchView(s, "quokka").set).toEqual(new Set([3, 6]));
  // Words in no turn: the pane has looked at every one, so it may say so.
  heldClock(() => put("quokkas"));
  expect(seen().slice(0, 2)).toEqual(["No matches", []]);
}, 60000);

test("a search set by a command in a short session waits for its server's result, as it did", async () => {
  const { v, cx } = await remotePane(8);
  expect(v.action("search:quokka", cx)).toBe(true);
  expect(started).toEqual(["quokka"]);
  expect(v.searchPending("quokka")).toBe(true);
  expect(v.filterCount()).toBe("Searching…");
}, 60000);

test("Enter during the pause opens the match selected in a short session held whole, and asks at once", async () => {
  const { v, cx, put } = await remotePane(8);
  v.action("filter", cx);
  heldClock(() => { put("quokka"); settleRows(v, cx); });
  expect(v.sel).toBe("0:6");
  expect(v.action("open", cx)).toBe(true);
  expect(started).toEqual(["quokka"]);
  expect(v.filtering).toBe(false);
  expect([...v.open]).toEqual(["0:6"]);
}, 60000);

test("300 turns held whole are searched here while the reader types, and 301 are not", async () => {
  const { v, cx, file, s, put } = await remotePane(300);
  const says = (words) => heldClock(() => { put(words); settleRows(v, cx); return v.filterCount(); });
  expect(droppedOf(s)).toBe(0);
  expect(says("quokka")).toBe("1 of 100 · newest first");
  appendFileSync(file, lines(301, 301));
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 301 && !v.reading)).toBe(true);
  expect(says("feed")).toBe("Searching…");
}, 60000);

test("a pane with a session held by its end above a short one shows the short one's matches at every letter, and the other's when they are in", async () => {
  const p = await remotePane(30);
  const { v, cx, fake, dir, m, put } = p;
  const old = v.current();
  // A /clear: another transcript, which the claude's record names.
  const next = ID.replace(/561$/, "562");
  writeFileSync(join(dir, `${next}.jsonl`), lines(1, 8).replaceAll(ID, next));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: next, cwd: CWD }));
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && v.current() !== old && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  expect(v.sessions[0]).toBe(old);
  measure(old);
  expect(trim(old, Math.floor(sessionBytes(old, 1) / 2), 1)).toBeGreaterThan(3);
  settleRows(v, cx);
  for (const words of ["quo", "quokka"]) {
    heldClock(() => { put(words); settleRows(v, cx); });
    expect(heldClock(() => v.filterCount())).toBe("Searching… 2 so far");
    expect(v.turnKeys(v.allRows())).toEqual(["1:3", "1:6"]);
  }
  expect(old.turns.some((t) => v.hitMemo?.has(t))).toBe(false);
  pause(cx);
  // One search of each session.
  expect(started).toEqual(["quokka", "quokka"]);
  expect(await waitFor(() => !v.searchPending("quokka") && v.searchView(v.current(), "quokka"))).toBe(true);
  settleRows(v, cx);
  whole(v);
  const olds = own(old, "quokka").map((n) => `0:${n}`);
  expect(olds.length).toBeGreaterThan(1);
  expect(v.matchKeys()).toEqual([...olds, "1:3", "1:6"]);
  expect(asked(fake)).toEqual(["quokka", "quokka"]);
}, 60000);

test("a pause whose timer Herdr refuses ends at the 1 s clock, and not before it is over", async () => {
  const { v, cx, fake, put } = await remotePane();
  const after = cx.timer.after;
  cx.timer.after = (ms, fn) => { if (ms === SEARCH_PAUSE_MS) throw new Error("too many tasks"); after(ms, fn); };
  heldClock(() => { put("quokka"); tick(cx); });
  cx.timer.after = after;
  expect(waits(cx)).toBe(0);
  expect(started).toEqual([]);
  tickLater(cx);
  expect(started).toEqual(["quokka"]);
  expect(await isIn(v, "quokka")).toBe(true);
  expect(whole(v)).toBe("1 of 110 · newest first");
  tickLater(cx);
  expect(asked(fake)).toEqual(["quokka"]);
}, 60000);

test("words that wait while the window is off screen are asked for at the 1 s clock when the wake is lost with a stopped draw", async () => {
  const { v, cx, put } = await remotePane();
  put("quokka");
  H.windowVisible = false;
  tick(cx);
  pause(cx);
  expect(v.resting).toBe(true);
  H.windowVisible = true;
  // The first draw back wakes the pane by a timer, which never runs when Herdr stops the draw.
  const after = cx.timer.after;
  cx.timer.after = () => {};
  draw(v, cx);
  cx.timer.after = after;
  expect(v.resting).toBe(false);
  expect(started).toEqual([]);
  tickLater(cx);
  expect(started).toEqual(["quokka"]);
  expect(await isIn(v, "quokka")).toBe(true);
}, 60000);

test("a match that comes into a short session while its search is out stays when the older result lands", async () => {
  const { v, cx, file, s, put } = await remotePane(8);
  // The server answers for the session as it is, and the reply is held on its way.
  let release;
  const held = new Promise((r) => { release = r; });
  let answered = false;
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await hook(on, req); if (req?.op === "search") { answered = true; await held; } return r; };
  put("zebra");
  expect(whole(v)).toBe("No matches");
  pause(cx);
  expect(await waitFor(() => answered)).toBe(true);
  appendFileSync(file, `${answer(8).replace("msg_8", "msg_8b").replace(uuid(100008), uuid(200008)).replace("Done, step 8.", "A zebra came.")}\n`);
  v.read(cx);
  expect(await waitFor(() => own(s, "zebra").length === 1 && !v.reading)).toBe(true);
  const seen = () => heldClock(() => { settleRows(v, cx); return [v.filterCount().slice(0, 6), v.turnKeys(v.allRows())]; });
  expect(seen()).toEqual(["1 of 1", ["0:8"]]);
  release();
  const kept = () => v.srvSearch.view(s.file, "zebra", "now");
  expect(await waitFor(() => kept()?.pending === false)).toBe(true);
  expect(kept().set.size).toBe(0);
  expect(seen()).toEqual(["1 of 1", ["0:8"]]);
}, 60000);

test("a short session that grows past the limit, or is trimmed, while its search is out keeps its matches in the list", async () => {
  const { v, cx, file, s, put } = await remotePane(300);
  const release = holdSearch();
  const seen = () => heldClock(() => { settleRows(v, cx); return v.filterCount(); });
  put("quokka");
  pause(cx);
  expect(seen()).toBe("1 of 100 · newest first");
  appendFileSync(file, lines(301, 303));
  v.read(cx);
  expect(await waitFor(() => s.turns.length === 303 && !v.reading)).toBe(true);
  expect(seen()).toContain("of 10");
  expect(seen()).not.toContain("Searching");
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  measure(s);
  expect(trim(s, Math.floor(sessionBytes(s, 1) / 2), 1)).toBeGreaterThan(3);
  expect(v.searchPending("quokka")).toBe(false);
  expect(listed(v, s, "quokka")).toEqual(own(s, "quokka"));
  release();
  // In, for the session before the trim: it has the matches in the turns let go of.
  expect(await isIn(v, "quokka")).toBe(true);
  expect(v.searchView(s, "quokka").set.size).toBeGreaterThanOrEqual(100);
  // New words are judged by the session as it is now.
  put("feed");
  expect(v.filterCount()).toBe("Searching…");
}, 60000);
