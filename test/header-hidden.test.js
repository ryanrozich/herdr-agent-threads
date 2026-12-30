// bun test: the header's turn count and the hidden counts with agent messages hidden, in a
// session of which the pane holds the newest turns only. A page from the end carries the pane's
// sender rules, and the server says how many of the turns the page leaves out are agent messages
// with no reply of their own by them (rest.hidden). The pane keeps that number beside the count
// of turns not held (budget.js hiddenBefore), so its figures are what they are with every turn
// loaded. The server is the real one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { H, setup, fakeMachine, draw, frame as drawFrame } from "./render-harness.js";
import { ID2, claudeOn, cleanup, endServer, ends, idle, older, pageUntil, paneOn, place, promptLine, secondPane, session, sleep, tallies, turnLines, waitFor } from "./endwin-harness.js";
import { cutHead, droppedOf, forgetSize, hiddenBefore, hiddenDue, hiddenMoved, openTail, sessionBytes, setHidden, trim } from "../mods/agent-threads/budget.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { COUNT_GAP, WIN_KEEP, countOlder, winOf } from "../mods/agent-threads/endwin.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { parseSeq, seqOf } from "../mods/agent-threads/server/protocol.js";

setup();
afterEach(cleanup);

// A session of n turns. quiet: the messages another agent sent that got no words back, and
// answered: those that did.
const mail = (quiet, answered = () => false) => ({
  prompt: (k) => (quiet(k) || answered(k) ? `<hc from="qa">step ${k}</hc>` : `step ${k}`),
  reply: (k) => (quiet(k) ? " " : `reply ${k}`),
});
async function opened(src, st = {}) {
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  v.width = 600; v.paneW = 628; v.rootH = 700;
  return { v, cx, s: v.current(), st, file, ...reading(v, cx) };
}
// One frame as Herdr has it, with the timers it set, and the pane's own check after it.
const frame = (v, cx) => { draw(v, cx); cx.flush(0); v.olderCheck(cx); };
// says(text): what the header says once it says that (or in the end). seen: every header since.
function reading(v, cx) {
  const seen = new Set();
  const look = () => { frame(v, cx); seen.add(v.headerText()); return v.headerText(); };
  return { seen, look, says: async (text) => { await waitFor(() => look() === text && idle(v), 5000); return look(); } };
}
const drawnText = (calls) => calls.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
const agentsButton = (v) => v.headerButtons().find((b) => b[0] === "th-agents")?.[2];
const figures = (v) => { const { turns, hidden } = v.statusStats(); return [turns, hidden]; };
const setting = (v, cx, senders, more = {}) => v.applyPrefs(JSON.stringify({ agentTurns: false, senders, ...more }), cx);

test("the header's turn figure leaves out the hidden agent messages that are not loaded", async () => {
  // 400 of the 2,950 turns not loaded are agent messages with no reply, and two of the newest 50.
  // Turns 100 and 2960 are agent messages with a reply, which stay shown.
  const quiet = (k) => (k <= 2800 && k % 7 === 0) || k === 2970 || k === 2990;
  const { v, s, st, says } = await opened(session(3000, mail(quiet, (k) => k === 100 || k === 2960)));
  expect([s.turns.length, droppedOf(s)]).toEqual([50, 2950]);
  expect(await says("2,598 turns · 402 hidden")).toBe("2,598 turns · 402 hidden");
  expect(figures(v)).toEqual([2598, 402]);
  expect(agentsButton(v)).toBe("Show agent messages (1 folded, 402 hidden) (a)");
  // It came with the page: nothing was asked for it.
  expect(ends(st).length).toBe(1);
}, 60000);

test("the Agents button is there when only turns not loaded are agent messages, as it is with them loaded", async () => {
  const { v, says } = await opened(session(130, mail((k) => k === 10)));
  expect(await says("129 turns · 1 hidden")).toBe("129 turns · 1 hidden");
  expect(agentsButton(v)).toBe("Show agent messages (1 hidden) (a)");
}, 60000);

test("no figure changes at any page as the older turns load, to the first one", async () => {
  const { v, cx, s, st, seen, look } = await opened(session(430, mail((k) => k % 5 === 0, (k) => k % 11 === 0 && k % 5 !== 0)));
  expect(droppedOf(s)).toBe(380);
  const before = [];
  for (let i = 0; i < 400 && droppedOf(s); i++) {
    place(v, "0:1", "0:1");
    look();
    if (before.at(-1)?.[0] !== droppedOf(s)) before.push([droppedOf(s), hiddenBefore(s), ...figures(v)]);
    await sleep(5);
  }
  look();
  expect(droppedOf(s)).toBe(0);
  expect(s.turns.length).toBe(430);
  expect([...seen]).toEqual(["344 turns · 86 hidden"]);
  // Every fifth of the turns not held is hidden, at each step.
  expect(before).toEqual([380, 330, 280, 230, 180, 130, 80, 30].map((k) => [k, k / 5, 344, 86]));
  expect(tallies(st)).toEqual([]);
}, 60000);

test("no figure changes when the pane lets turns go, by itself or for room, and nothing is asked for it", async () => {
  const { v, cx, s, st, seen, look } = await opened(session(700, mail((k) => k % 5 === 0, (k) => k % 7 === 0 && k % 5 !== 0)));
  look();
  expect(await pageUntil(v, cx, () => s.turns.length >= 400, () => place(v, "0:1", "0:1"))).toBe(true);
  look();
  // Back at the newest turn: all but the newest 200 go.
  place(v, "0:390", "0:400", true);
  v.olderCheck(cx);
  expect([s.turns.length, droppedOf(s), hiddenBefore(s)]).toEqual([WIN_KEEP, 500, 100]);
  look();
  // The window's budget has room for fewer.
  const k = trim(s, Math.floor(sessionBytes(s, 4) / 2), 4);
  expect(k).toBeGreaterThan(20);
  v.trimmedAll(s, k);
  expect(hiddenBefore(s)).toBe(Math.floor((500 + k) / 5));
  look();
  await sleep(50);
  look();
  expect([...seen]).toEqual(["560 turns · 140 hidden"]);
  expect(tallies(st)).toEqual([]);
}, 60000);

test("a session held whole that has to let turns go counts the hidden ones among them", async () => {
  const { v, s, look } = await opened(session(40, mail((k) => k % 5 === 0)));
  expect([droppedOf(s), look()]).toEqual([0, "32 turns · 8 hidden"]);
  v.trimmedAll(s, cutHead(s, 20));
  expect([droppedOf(s), look()]).toEqual([20, "32 turns · 8 hidden"]);
}, 60000);

// Turns 20, 40 and 60 are a relay's, with no reply.
const RELAY = [{ prefix: "[{name}]" }];
const OTHER = [{ prefix: "({name})" }];
const relayed = (n = 300) => session(n, {
  prompt: (k) => ([20, 40, 60].includes(k) ? `[bot] step ${k}` : k === 80 ? `(bot) step ${k}` : `step ${k}`),
  reply: (k) => ([20, 40, 60, 80].includes(k) ? " " : `reply ${k}`),
});

test("the pane's sender rules decide the figure, and one changed, switched off or deleted counts anew by the smallest request", async () => {
  const { v, cx, s, st, says } = await opened(relayed());
  expect(await says("300 turns")).toBe("300 turns");
  expect(hiddenBefore(s)).toBe(0);
  const asked = [];
  for (const [senders, text] of [
    [RELAY, "297 turns · 3 hidden"], [OTHER, "299 turns · 1 hidden"], [[...RELAY, ...OTHER], "296 turns · 4 hidden"],
    [[{ ...RELAY[0], on: false }], "300 turns"], [RELAY, "297 turns · 3 hidden"], [[], "300 turns"],
  ]) {
    setting(v, cx, senders);
    // With no number for them yet, the turns not loaded all count as shown.
    expect(v.headerText()).toBe("300 turns");
    expect(await says(text)).toBe(text);
    expect(await waitFor(() => { frame(v, cx); return hiddenBefore(s) != null; })).toBe(true);
    asked.push(tallies(st).length);
  }
  // One request each: one turn, the oldest held, as a summary.
  expect(asked).toEqual([1, 2, 3, 4, 5, 6]);
  expect(tallies(st)[0]).toMatchObject({ before: 252, limit: 1, summary: true, senders: RELAY });
  expect(older(st)).toEqual([]);
  // A new name for a rule changes nothing it hides.
  setting(v, cx, RELAY);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  setting(v, cx, [{ ...RELAY[0], name: "The relay" }]);
  for (let i = 0; i < 5; i++) { frame(v, cx); expect(v.headerText()).toBe("297 turns · 3 hidden"); await sleep(5); }
  expect(tallies(st).length).toBe(7);
}, 60000);

test("a save that is refused shows the file's rules in the figure too, and no cx is used after its call", async () => {
  const { v, cx, says } = await opened(relayed());
  setting(v, cx, RELAY);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  v.prefsRaw = JSON.stringify({ agentTurns: false, senders: [] });
  let over = false;
  const click = new Proxy(cx, { get: (o, k) => { if (over) throw new Error("a cx used after its call"); const x = Reflect.get(o, k); return typeof x === "function" ? x.bind(o) : x; } });
  const saved = v.changePrefs({}, click, { senders: RELAY }, () => "The file changed meanwhile");
  over = true;
  await saved;
  expect(await says("300 turns")).toBe("300 turns");
  expect(await waitFor(() => { frame(v, cx); return hiddenBefore(v.current()) === 0; })).toBe(true);
}, 60000);

test("rules that change while a page is out: its number is not taken for the new ones", async () => {
  const { v, cx, s, st, says } = await opened(relayed(400));
  expect(await says("400 turns")).toBe("400 turns");
  let go;
  st.gate = new Promise((r) => { go = r; });
  place(v, "0:1", "0:1");
  v.olderCheck(cx);
  expect(await waitFor(() => older(st).length === 1)).toBe(true);
  setting(v, cx, RELAY);
  st.gate = null;
  go();
  expect(await waitFor(() => droppedOf(s) < 350 && idle(v))).toBe(true);
  expect(older(st)[0].senders).toEqual([]);
  expect(hiddenBefore(s)).toBe(null);
  place(v, "0:80", "0:80");
  expect(await says("397 turns · 3 hidden")).toBe("397 turns · 3 hidden");
}, 60000);

test("with agent messages shown every turn counts and nothing is asked, and hidden again the figure is back", async () => {
  const { v, cx, st, says, look } = await opened(relayed());
  setting(v, cx, RELAY, { agentTurns: true });
  for (let i = 0; i < 5; i++) { expect(look()).toBe("300 turns"); await sleep(5); }
  expect(figures(v)).toEqual([300, 0]);
  expect(tallies(st)).toEqual([]);
  setting(v, cx, RELAY);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  setting(v, cx, RELAY, { agentTurns: true });
  expect(look()).toBe("300 turns");
  setting(v, cx, RELAY);
  expect(look()).toBe("297 turns · 3 hidden");
  expect(tallies(st).length).toBe(1);
}, 60000);

test("two panes on one session with rules of their own do not ask in turn", async () => {
  const { v, cx, s, st, says } = await opened(relayed());
  const two = await secondPane("m1/t4");
  expect(two.v.current()).toBe(s);
  setting(v, cx, RELAY);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  // The turns the two hold are marked by the rules set last, and so is the number.
  setting(two.v, two.cx, OTHER);
  const both = () => { frame(v, cx); frame(two.v, two.cx); return v.headerText() === "299 turns · 1 hidden" && two.v.headerText() === "299 turns · 1 hidden"; };
  expect(await waitFor(both, 5000)).toBe(true);
  const n = tallies(st).length;
  for (let i = 0; i < 30; i++) { expect(both()).toBe(true); await sleep(5); }
  expect(tallies(st).length).toBe(n);
  expect(n).toBe(2);
}, 60000);

test("a server from before it: every turn not loaded counts as shown, as before, and the requests are as before", async () => {
  const { v, cx, s, st, says } = await opened(session(300, mail((k) => k % 10 === 0)), { rev: 4 });
  expect(await says("295 turns · 5 hidden")).toBe("295 turns · 5 hidden");
  expect(await pageUntil(v, cx, () => droppedOf(s) < 250, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(v.headerText()).toBe("290 turns · 10 hidden");
  expect(st.reqs.some((r) => r.op === "turns" && "senders" in r)).toBe(false);
  expect(tallies(st)).toEqual([]);
}, 60000);

test("a server that gives no number is not asked again at every draw", async () => {
  const st = {};
  const file = claudeOn(fakeMachine("m1"), session(300, mail((k) => k % 10 === 0)));
  endServer("m1", st);
  // As one that ran out of time for it, or that does not know the field on version 1.
  const real = H.rpcHook;
  let deaf = true;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (deaf && r?.ok?.rest) delete r.ok.rest.hidden; return r; };
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current().file).toBe(file);
  const { says, look } = reading(v, cx);
  // The pause after one that brought none: longer than the test, and over() ends it.
  v.olderWait = [600000];
  const over = () => { winOf(v.current()).tally.wait = 0; };
  for (let i = 0; i < 30; i++) { expect(look()).toBe("295 turns · 5 hidden"); await sleep(5); }
  expect(tallies(st).length).toBe(1);
  deaf = false;
  over();
  expect(await says("270 turns · 30 hidden")).toBe("270 turns · 30 hidden");
  expect(tallies(st).length).toBe(2);
  // A page with none: the number of more turns than are not loaded now does not stand.
  deaf = true;
  expect(await pageUntil(v, cx, () => droppedOf(v.current()) < 250, () => place(v, "0:1", "0:1"))).toBe(true);
  place(v, "0:80", "0:80");
  expect(look()).toBe("290 turns · 10 hidden");
  deaf = false;
  expect(await says("270 turns · 30 hidden")).toBe("270 turns · 30 hidden");
}, 60000);

test("a live session that grows keeps the number of the turns not loaded, with no request for it", async () => {
  const src = mail((k) => k % 5 === 0);
  const { v, cx, s, st, file, says } = await opened(session(300, src));
  expect(await says("240 turns · 60 hidden")).toBe("240 turns · 60 hidden");
  for (const [a, b, text] of [[301, 304, "244 turns · 60 hidden"], [305, 306, "245 turns · 61 hidden"], [307, 320, "256 turns · 64 hidden"]]) {
    appendFileSync(file, turnLines(a, b, src));
    v.read(cx);
    expect(await says(text)).toBe(text);
  }
  expect([droppedOf(s), hiddenBefore(s)]).toEqual([250, 50]);
  expect(tallies(st)).toEqual([]);
}, 60000);

test("a turn not loaded that changed has the number asked for again, once, and it stands until then", async () => {
  const { v, cx, s, st, file, seen, says, look } = await opened(relayed());
  setting(v, cx, RELAY);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  seen.clear();
  // Another client marks the session by its rules, which changes turn 80 there.
  const other = JSON.parse(await st.srv.handle(JSON.stringify({ id: 1, v: 1, op: "open", file, harness: "claude", senders: OTHER })));
  expect(other.ok.senders.rules).toBe(1);
  v.read(cx);
  expect(await waitFor(() => { look(); return tallies(st).length === 2 && idle(v); }, COUNT_GAP + 4000)).toBe(true);
  await sleep(20);
  for (let i = 0; i < 5; i++) { look(); await sleep(5); }
  expect([...seen]).toEqual(["297 turns · 3 hidden"]);
  expect(hiddenBefore(s)).toBe(3);
  expect(tallies(st).length).toBe(2);
}, 60000);

test("a server that was replaced: the number is the new one's", async () => {
  const src = mail((k) => k % 5 === 0);
  const { v, cx, s, st, file, says } = await opened(session(300, src));
  expect(await says("240 turns · 60 hidden")).toBe("240 turns · 60 hidden");
  // More came than the turns held, so most of what the pane had is not held now.
  appendFileSync(file, turnLines(301, 340, src));
  st.replace();
  v.read(cx);
  expect(await says("272 turns · 68 hidden")).toBe("272 turns · 68 hidden");
  expect(hiddenBefore(s)).toBe(droppedOf(s) / 5);
  // More than one reply holds, with no turn in common: its page's number, with no other request.
  appendFileSync(file, turnLines(341, 1000, src));
  st.replace();
  v.read(cx);
  expect(await says("800 turns · 200 hidden")).toBe("800 turns · 200 hidden");
  expect(s.turns.length).toBeLessThan(660);
  expect(hiddenBefore(s)).toBe(droppedOf(s) / 5);
  expect(tallies(st)).toEqual([]);
}, 60000);

test("a session above a /clear: its hidden turns not loaded are in the hidden count, and the turn figure is the newer one's", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(300, mail((k) => k % 5 === 0)));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const was = v.current();
  claudeOn(m, session(200, { id: ID2, ...mail((k) => k % 10 === 0) }), ID2);
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && v.current() !== was && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  const { says } = reading(v, cx);
  // 60 of the first session and 20 of this one, as with every turn of both loaded.
  expect(await says("180 turns · 80 hidden")).toBe("180 turns · 80 hidden");
  expect(figures(v)).toEqual([180, 20]);
  expect(tallies(st)).toEqual([]);
}, 60000);

test("with every turn loaded hidden, the empty list says so of the turns loaded when others are shown", async () => {
  const { v, cx, says } = await opened(session(200, mail((k) => k > 150 || k <= 10)));
  expect(await says("140 turns · 60 hidden")).toBe("140 turns · 60 hidden");
  const said = drawnText(drawFrame(v, cx));
  expect(said).toContain("No user messages here");
  expect(said).toContain("No user messages in the newest 50 turns. 60 agent messages are hidden.");
}, 60000);

test("with every turn hidden, loaded or not, the empty list counts them all", async () => {
  const { v, cx, says } = await opened(session(200, mail(() => true)));
  expect(await says("0 turns · 200 hidden")).toBe("0 turns · 200 hidden");
  const said = drawnText(drawFrame(v, cx));
  expect(said).toContain("No user messages yet");
  expect(said).toContain("No user messages in this session yet. 200 agent messages are hidden.");
}, 60000);

test("a number of an older state than a change among the turns not held is not the last word, and a turn let go of that changes later asks too", () => {
  const s = newSession("s", "/w/s.jsonl");
  for (let k = 1; k <= 6; k++) { apply(s, { k: "p", o: "human", t: `step ${k}`, ts: null }); }
  openTail(s, 10);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([null, true]);
  hiddenMoved(s, 7);
  setHidden(s, 3, "[]", 5);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([3, true]);
  setHidden(s, 4, "[]", 7);
  hiddenMoved(s, 7);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([4, false]);
  // The turn that goes is of the state the pane has read, older than the number's.
  cutHead(s, 1);
  expect([droppedOf(s), hiddenBefore(s), hiddenDue(s)]).toEqual([11, 4, false]);
  hiddenMoved(s, 6);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([4, true]);
  // Opened at its end again, and started over.
  openTail(s, 12);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([null, true]);
  setHidden(s, 4, "[]", 7);
  forgetSize(s);
  openTail(s, 10);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([null, true]);
});

test("a number from another server, or of a state before the one the pane has read to, is not taken", async () => {
  const { v, cx, s, says } = await opened(session(300, mail((k) => k % 5 === 0)));
  expect(await says("240 turns · 60 hidden")).toBe("240 turns · 60 hidden");
  const io = v.endIo(s, cx);
  const answer = (cursor) => ({ ...io, ask: async () => ({ from: "end", turns: [], rest: { count: 250, hidden: 9 }, cursor }) });
  const now = parseSeq(s.cursor.seq);
  const took = async (cursor) => [await countOlder(s, answer(cursor)), hiddenBefore(s)];
  expect(await took({ ...s.cursor, seq: s.cursor.seq.replace(now.gen, `${now.gen}x`) })).toEqual([false, 50]);
  // The pane has read on since the answer was made.
  const made = { ...s.cursor };
  s.cursor = { ...s.cursor, seq: seqOf(now.gen, now.version + 1) };
  expect(await took(made)).toEqual([false, 50]);
  expect(await took({ ...s.cursor })).toEqual([true, 9]);
}, 60000);

// The server alone.
const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
const serve = (file, opts = {}) => {
  const srv = createServer(opts);
  servers.push(srv);
  let id = 0;
  return async (req, op = "turns") => JSON.parse(await srv.handle(JSON.stringify({ id: ++id, v: 1, op, file, harness: "claude", ...(op === "turns" ? { from: "end" } : {}), ...req })));
};

test("a page says how many of the turns it leaves out the request's rules hide, and one with no rules is as it was", async () => {
  const ask = serve(relayed());
  const plain = (await ask({ limit: 50 })).ok;
  expect("hidden" in plain.rest).toBe(false);
  const ruled = (await ask({ limit: 50, senders: RELAY })).ok;
  expect(ruled.rest).toEqual({ ...plain.rest, hidden: 3 });
  expect({ ...ruled, rest: plain.rest }).toEqual(plain);
  // Two clients with rules of their own, in turn: each gets its own number, and the session does
  // not move on, which would have each of them read it again.
  for (let i = 0; i < 3; i++) {
    for (const [senders, hidden] of [[RELAY, 3], [OTHER, 1], [[], 0]]) {
      const r = (await ask({ limit: 50, senders })).ok;
      expect([r.rest.hidden, r.cursor]).toEqual([hidden, plain.cursor]);
    }
  }
  expect((await ask({ limit: 50 })).ok).toEqual(plain);
  // By a turn's number and by a token.
  const at = async (req) => { const r = (await ask({ limit: 10, summary: true, senders: RELAY, ...req })).ok; return [r.turns[0].n, r.rest.count, r.rest.hidden, r.next]; };
  expect((await at({ before: 61 })).slice(0, 3)).toEqual([51, 50, 2]);
  const [, , , next] = await at({ before: 51 });
  expect((await at({ next })).slice(0, 3)).toEqual([31, 30, 1]);
  expect((await at({ before: 11 })).slice(0, 3)).toEqual([1, 0, 0]);
  expect((await ask({ senders: "x" })).error.code).toBe("bad_request");
  expect((await ask({ from: null, senders: RELAY })).error.message).toBe('senders goes with from: "end"');
});

test("a page of a token from before the session moved on gives no number, since its cursor is of the older state", async () => {
  const file = relayed();
  const ask = serve(file);
  const first = (await ask({ limit: 10, senders: RELAY })).ok;
  expect(first.rest.hidden).toBe(3);
  appendFileSync(file, turnLines(301, 301));
  expect((await ask({ limit: 1 })).ok.count).toBe(301);
  const later = (await ask({ limit: 10, next: first.next, senders: RELAY })).ok;
  expect(later.cursor.seq).toBe(first.cursor.seq);
  expect("hidden" in later.rest).toBe(false);
});

test("the count lets other requests in by time, is not taken again for a page, and only the turns that changed are looked at", async () => {
  // markMs -1: every turn is a slice of its own.
  let pauses = 0;
  let during = null;
  const file = relayed();
  const ask = serve(file, { markMs: -1, searchBreath: async () => { pauses++; await during?.(); return new Promise((r) => setImmediate(r)); } });
  let served = 0;
  // Another client's request, answered while the count is on its way.
  during = async () => { during = null; const r = await ask({ limit: 1 }); served = r.ok.count; };
  expect((await ask({ limit: 50, senders: RELAY })).ok.rest).toMatchObject({ count: 250, hidden: 3 });
  expect([served, pauses]).toEqual([300, 299]);
  pauses = 0;
  expect((await ask({ limit: 50, before: 251, senders: RELAY })).ok.rest).toMatchObject({ count: 200, hidden: 3 });
  expect((await ask({ limit: 50, before: 61, senders: RELAY })).ok.rest).toMatchObject({ count: 10, hidden: 0 });
  expect(pauses).toBe(0);
  appendFileSync(file, turnLines(301, 303));
  expect((await ask({ limit: 50, senders: RELAY })).ok.rest).toMatchObject({ count: 253, hidden: 3 });
  expect(pauses).toBeGreaterThan(0);
  expect(pauses).toBeLessThan(6);
});

test("a session that changes while the count pauses: the number is of the state the cursor names", async () => {
  // Turn 300 is an agent message whose reply comes while the count is under way, and so do more.
  const src = mail((k) => k === 100 || k > 300, (k) => k === 300);
  const file = session(300, src);
  const whole = readFileSync(file, "utf8").trimEnd().split("\n");
  writeFileSync(file, `${whole.slice(0, -1).join("\n")}\n`);
  let during = null;
  const ask = serve(file, { markMs: -1, searchBreath: async () => { await during?.(); return new Promise((r) => setImmediate(r)); } });
  const before = (await ask({ limit: 1, before: 301, senders: [] })).ok;
  expect([before.rest.count, before.rest.hidden]).toEqual([299, 1]);
  let n = 0;
  during = async () => {
    if (++n !== 250) return;
    appendFileSync(file, `${whole.at(-1)}\n${turnLines(301, 310, src)}`);
    await ask({ limit: 1 });
  };
  // Rules of its own, so the count starts from turn 1 again.
  const r = (await ask({ limit: 5, senders: RELAY })).ok;
  expect(n).toBeGreaterThan(250);
  expect(r.turns.map((t) => t.n)).toEqual([306, 307, 308, 309, 310]);
  // 100 and 301 to 305. Turn 300 has its reply.
  expect([r.count, r.rest.count, r.rest.hidden]).toEqual([310, 305, 6]);
  during = null;
  expect((await ask({ limit: 1 })).ok.cursor).toEqual(r.cursor);
  // The rules it was counted for before: turn 300 is counted again, now that it has its reply.
  expect((await ask({ limit: 5, senders: [] })).ok.rest).toMatchObject({ count: 305, hidden: 6 });
});

test("a file replaced while the count pauses: the page and its number are of the new one, and its token is refused", async () => {
  const file = relayed();
  let during = null;
  const ask = serve(file, { markMs: -1, searchBreath: async () => { await during?.(); return new Promise((r) => setImmediate(r)); } });
  const first = (await ask({ limit: 10 })).ok;
  const swap = (n) => {
    let k = 0;
    during = async () => { if (++k !== 20) return; writeFileSync(file, `${promptLine(9000 + n, "another").replaceAll("-9000-", "-9001-")}\n${turnLines(1, n)}`); await ask({ limit: 1 }); };
  };
  swap(70);
  expect((await ask({ limit: 10, next: first.next, senders: RELAY })).error?.code).toBe("bad_cursor");
  swap(50);
  const r = (await ask({ limit: 10, senders: OTHER })).ok;
  expect([r.count, r.rest.count, r.rest.hidden]).toEqual([51, 41, 0]);
});

test("a count that takes too long is left out and gone on with by the next request, and the page does not wait for it", async () => {
  const ask = serve(relayed(), { markMs: -1, searchBreath: () => sleep(20) });
  await ask({ limit: 1 }, "open");
  let r = null;
  const t0 = performance.now();
  r = (await ask({ limit: 50, senders: RELAY, wait_ms: 60 })).ok;
  expect(performance.now() - t0).toBeLessThan(5000);
  expect(r.turns.length).toBe(50);
  expect(r.rest.count).toBe(250);
  expect("hidden" in r.rest).toBe(false);
  let tries = 1;
  for (; tries < 60 && r.rest.hidden == null; tries++) r = (await ask({ limit: 50, senders: RELAY })).ok;
  expect(r.rest.hidden).toBe(3);
  expect(tries).toBeGreaterThan(2);
});
