// bun test: the header's turn count and the hidden counts with agent messages hidden, in a
// session of which the pane holds the newest turns only. A page from the end carries the pane's
// sender rules, and the server says how many of the turns the page leaves out are agent messages
// with no reply of their own by them (rest.hidden). The pane keeps that number beside the count
// of turns not held (budget.js hiddenBefore), so its figures are what they are with every turn
// loaded. The server is the real one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { H, setup, fakeMachine, draw, frame as drawFrame } from "./render-harness.js";
import { ID2, claudeOn, cleanup, endServer, ends, idle, older, pageUntil, paneOn, place, promptLine, replyLine, secondPane, session, sleep, tallies, turnLines, waitFor } from "./endwin-harness.js";
import { cutHead, dropApart, droppedOf, forgetSize, hiddenBefore, hiddenDue, hiddenMoved, openTail, putApart, sessionBytes, setHidden, trim } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { agentBy, apply, hiddenBy, newSession, remarkSenders } from "../mods/agent-threads/core/turns.js";
import { COUNT_GAP, COUNT_TRIES, OLDER_WAIT, WIN_KEEP, countDue, countOlder, forgetWin, winOf } from "../mods/agent-threads/endwin.js";
import { ASK_LOST_MS, goOut } from "../mods/agent-threads/oneout.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { parseSenders } from "../mods/agent-threads/core/senders.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";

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

test("the header and the status line give the same figures at every draw, also while the totals are on their way", async () => {
  const st = {};
  claudeOn(fakeMachine("m1"), session(300, mail((k) => k % 10 === 0)));
  endServer("m1", st);
  // The first answers with neither the hidden count nor the totals, as a server that is still counting.
  const real = H.rpcHook;
  let slow = true;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (slow && r?.ok?.rest) { delete r.ok.rest.hidden; delete r.ok.rest.sums; } return r; };
  const { v, cx } = await paneOn("m1/t4");
  v.olderWait = [300];
  const { look } = reading(v, cx);
  const pairs = new Set();
  const both = () => { const text = look(); const [turns, hidden] = figures(v); pairs.add(`${text} | ${turns} turns${hidden ? ` · ${hidden} hidden` : ""}`); return text; };
  for (let i = 0; i < 5; i++) both();
  slow = false;
  await waitFor(() => both() === "270 turns · 30 hidden", 5000);
  expect([...pairs]).toEqual(["300 turns | 300 turns", "270 turns · 30 hidden | 270 turns · 30 hidden"]);
}, 60000);

test("the Agents button is there when only turns not loaded are agent messages, as it is with them loaded", async () => {
  const { v, says } = await opened(session(130, mail((k) => k === 10)));
  expect(await says("129 turns · 1 hidden")).toBe("129 turns · 1 hidden");
  expect(agentsButton(v)).toBe("Show agent messages (1 hidden) (a)");
}, 60000);

test("no figure changes at any page as the older turns load, to the first one", async () => {
  const { v, s, st, seen, look } = await opened(session(430, mail((k) => k % 5 === 0, (k) => k % 11 === 0 && k % 5 !== 0)));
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
  const { v, cx, s, st, seen, look } = await opened(session(700, mail((k) => k % 5 === 0, (k) => k % 11 === 0 && k % 5 !== 0)));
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

test("turns held apart from the newest ones count once, as the others not held", async () => {
  const { v, cx, s } = await opened(session(40, mail((k) => k % 5 === 0)));
  // Drawn, without the pane's own check after it: that lets go of a turn held apart with no pin on it.
  const now = () => { draw(v, cx); return v.headerText(); };
  // 5, 10 and 12 stay beside the others: two of them hidden, one shown.
  v.trimmedAll(s, cutHead(s, 20, new Set([5, 10, 12].map((n) => s.turns[n - 1]))));
  expect([droppedOf(s), [...apartOf(s.turns).keys()]]).toEqual([20, [-15, -10, -8]]);
  const all = ["32 turns · 8 hidden", false];
  expect([now(), hiddenDue(s)]).toEqual(all);
  v.trimmedAll(s, cutHead(s, 5));
  expect([now(), hiddenDue(s)]).toEqual(all);
  dropApart(s, (t) => t.n === -20);
  putApart(s, { ...s.turns[0], n: 15 });
  expect([now(), hiddenDue(s), apartOf(s.turns).size]).toEqual([...all, 3]);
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

for (const rev of [4, 5]) test(`a server from before it (turns revision ${rev}): every turn counts and no hidden count is given, and the requests are as before`, async () => {
  const { v, cx, s, st, says } = await opened(session(300, mail((k) => k % 10 === 0)), { rev });
  expect(await says("300 turns")).toBe("300 turns");
  expect(await pageUntil(v, cx, () => droppedOf(s) < 250, () => place(v, "0:1", "0:1"))).toBe(true);
  expect(v.headerText()).toBe("300 turns");
  expect(figures(v)).toEqual([300, 0]);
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
  for (let i = 0; i < 30; i++) { expect(look()).toBe("300 turns"); await sleep(5); }
  expect(tallies(st).length).toBe(1);
  deaf = false;
  over();
  expect(await says("270 turns · 30 hidden")).toBe("270 turns · 30 hidden");
  expect(tallies(st).length).toBe(2);
  // A page with none: the number of more turns than are not loaded now does not stand.
  deaf = true;
  expect(await pageUntil(v, cx, () => droppedOf(v.current()) < 250, () => place(v, "0:1", "0:1"))).toBe(true);
  place(v, "0:80", "0:80");
  expect(look()).toBe("300 turns");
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
  // Nor does one more that goes make it sure.
  cutHead(s, 1);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([4, true]);
  // Opened at its end again, and started over.
  openTail(s, 12);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([null, true]);
  setHidden(s, 4, "[]", 7);
  forgetSize(s);
  openTail(s, 10);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([null, true]);
});

test("a number that is another server's, another file's or of other turns is not taken, and one that is there is asked for again a second later at the soonest", async () => {
  const { v, cx, s, says } = await opened(session(300, mail((k) => k % 5 === 0)));
  expect(await says("240 turns · 60 hidden")).toBe("240 turns · 60 hidden");
  const io = v.endIo(s, cx);
  const took = async (cursor, count = 250) => [await countOlder(s, { ...io, ask: async () => ({ from: "end", turns: [], rest: { count, hidden: 9 }, cursor: { ...s.cursor, ...cursor } }) }), hiddenBefore(s)];
  const { gen } = parseSeq(s.cursor.seq);
  expect(await took({ seq: s.cursor.seq.replace(gen, `${gen}x`) })).toEqual(["other", 50]);
  expect(await took({ head: "another" })).toEqual(["other", 50]);
  expect(await took({}, 0)).toEqual([false, 50]);
  expect(await took({})).toEqual([true, 9]);
  hiddenMoved(s, 1e9);
  expect([hiddenDue(s), countDue(s, v.endOpts(s))]).toEqual([true, false]);
  const { tally } = winOf(s);
  expect(tally.wait - Date.now()).toBeGreaterThan(COUNT_GAP - 500);
  expect(v.olderNow()).toBe(false);
  tally.wait = 0;
  expect(countDue(s, v.endOpts(s))).toBe(true);
  // The pane's 1 s timer sees it with no draw.
  expect(v.olderNow()).toBe(true);
  // One at a time, and one of a pane that has closed since is not waited for.
  goOut(tally, { pane: v, live: () => true }, []);
  expect(countDue(s, v.endOpts(s))).toBe(false);
  goOut(tally, { pane: { forgotten: true }, live: () => true }, []);
  expect(countDue(s, v.endOpts(s))).toBe(true);
}, 60000);

test("asks that bring no number have longer pauses and end, but for a machine that is away, until the session moves on or the rules change", async () => {
  const { v, cx, s, says } = await opened(session(300, mail((k) => k % 5 === 0)));
  expect(await says("240 turns · 60 hidden")).toBe("240 turns · 60 hidden");
  hiddenMoved(s, 1e9);
  const due = () => countDue(s, v.endOpts(s));
  const io = v.endIo(s, cx);
  // The pause after one more ask, over at once for the next.
  const after = async (ask) => { await countOlder(s, { ...io, ask }); const { tally } = winOf(s); const ms = tally.wait - Date.now(); tally.wait = 0; return Math.round(ms / 1000) * 1000; };
  const away = async () => { throw new Error("no reply line"); };
  const none = async () => ({ from: "end", turns: [], rest: { count: 0 }, cursor: s.cursor });
  for (let i = 0; i < 6; i++) { expect(await after(away)).toBe(OLDER_WAIT[Math.min(i, 2)]); expect(due()).toBe(true); }
  // Nor do answers that say "later"; COUNT_TRIES others in a row end it.
  const later = async () => { throw Object.assign(new Error("not now"), { code: "timeout", retry: "later" }); };
  for (let i = 0; i < 4; i++) { expect(await after(later)).toBe(OLDER_WAIT[2]); expect(due()).toBe(true); }
  for (let i = 1; i <= COUNT_TRIES; i++) { expect(await after(none)).toBe(OLDER_WAIT[2]); expect(due()).toBe(i < COUNT_TRIES); }
  s.cursor = { ...s.cursor, seq: `${s.cursor.seq}1` };
  expect(due()).toBe(true);
  expect(await after(none)).toBe(OLDER_WAIT[2]);
  expect(due()).toBe(false);
  // A server that got further each time is asked on, a second apart, and one that did not is not.
  s.cursor = { ...s.cursor, seq: `${s.cursor.seq}1` };
  const at = (counted) => async () => ({ from: "end", turns: [], rest: { count: 250, counted }, cursor: s.cursor });
  for (const n of [40, 80, 81, 200]) expect(await after(at(n))).toBe(COUNT_GAP);
  for (const n of [200, 60, 199]) { expect(due()).toBe(true); expect(await after(at(n))).toBeGreaterThan(COUNT_GAP - 1); }
  expect(due()).toBe(false);
  // Nor is another server's word on how far it is.
  await after(async () => ({ from: "end", turns: [], rest: { count: 250, counted: 240 }, cursor: { ...s.cursor, seq: "another.1" } }));
  expect(due()).toBe(false);
  // A turn that changed starts the count over: less than before is further, on the new state.
  s.cursor = { ...s.cursor, seq: `${s.cursor.seq}1` };
  for (const n of [20, 39, 56]) { await after(at(n)); expect(winOf(s).tally.bad).toBe(0); }
}, 60000);

test("a count that takes many requests comes, and the figure with it", async () => {
  const { v, cx, s, st, look, says } = await opened(relayed(), { opts: { markMs: -1, searchBreath: () => sleep(6) } });
  setting(v, cx, RELAY);
  expect(await waitFor(() => {
    look();
    // The second between two asks is over at once.
    const y = winOf(s).tally;
    if (y && !y.out) { expect(y.fails).toBe(0); y.wait = 0; }
    return hiddenBefore(s) === 3;
  })).toBe(true);
  expect(await says("297 turns · 3 hidden")).toBe("297 turns · 3 hidden");
  expect(tallies(st).length).toBeGreaterThan(1);
}, 60000);

// A session of 300 turns above a /clear, held by its newest 50, and one of 200 turns under it.
async function clearedOn(st = {}, panes = 1) {
  const m = fakeMachine("m1");
  claudeOn(m, relayed());
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  v.width = 600; v.paneW = 628; v.rootH = 700;
  const was = v.current();
  const two = panes > 1 ? await secondPane("m1/t4") : null;
  claudeOn(m, session(200, { id: ID2 }), ID2);
  for (const x of two ? [{ v, cx }, two] : [{ v, cx }]) {
    x.v.lookSoon(x.cx);
    expect(await waitFor(() => x.v.sessions.length === 2 && x.v.current() !== was && Boolean(x.v.current().loaded) && !x.v.reading)).toBe(true);
  }
  return { v, cx, two, st, was, asks: () => tallies(st).filter((r) => r.file === was.file).length, ...reading(v, cx) };
}
test("a session above a /clear whose server was replaced: a changed rule has it opened again, and the figure is right", async () => {
  const { v, cx, st, was, asks, says, look } = await clearedOn();
  st.replace();
  v.read(cx);
  expect(await says("200 turns")).toBe("200 turns");
  expect(droppedOf(was)).toBe(250);
  // The page it is opened again with takes a while: nothing is asked meanwhile.
  v.olderWait = [5, 5, 5];
  const real = H.rpcHook;
  let go = null;
  const wait = new Promise((r) => { go = r; });
  H.rpcHook = async (on, req) => { if (req.file === was.file && !req.summary) await wait; return real(on, req); };
  setting(v, cx, RELAY);
  expect(await waitFor(() => { look(); return Boolean(winOf(was).again); })).toBe(true);
  for (let i = 0; i < 20; i++) { look(); await sleep(5); }
  expect([asks(), v.headerText()]).toEqual([1, "200 turns"]);
  go();
  expect(await says("200 turns · 3 hidden")).toBe("200 turns · 3 hidden");
  expect(droppedOf(was)).toBe(250);
  const n = asks();
  expect(n).toBeLessThan(3);
  for (let i = 0; i < 20; i++) { look(); await sleep(5); }
  expect(asks()).toBe(n);
  setting(v, cx, OTHER);
  expect(await says("200 turns · 1 hidden")).toBe("200 turns · 1 hidden");
  expect(asks()).toBe(n + 1);
}, 60000);

test("a session above a /clear whose every count is another server's is not asked about for ever: a few asks for each change of the rules", async () => {
  const { v, cx, was, asks } = await clearedOn();
  const real = H.rpcHook;
  let run = 0;
  let opened = 0;
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    if (req.file !== was.file || !r?.ok?.rest) return r;
    if (!req.summary) opened++;
    // The page it is opened again with comes, with no number.
    delete r.ok.rest.hidden;
    if (req.summary) r.ok.cursor.seq = `run-${++run}.${parseSeq(r.ok.cursor.seq).version}`;
    return r;
  };
  v.olderWait = [5, 5, 5];
  let n = 0;
  for (const senders of [RELAY, OTHER]) {
    setting(v, cx, senders);
    const w = () => winOf(was);
    expect(await waitFor(() => { frame(v, cx); return w().tally?.bad === COUNT_TRIES && !w().tally.out && !w().again; }, 5000)).toBe(true);
    // Each but the last had it opened again.
    expect(opened).toBe(n / COUNT_TRIES * (COUNT_TRIES - 1) + COUNT_TRIES - 1);
    expect([asks(), w().others]).toEqual([n += COUNT_TRIES, 0]);
    for (let i = 0; i < 20; i++) { frame(v, cx); await sleep(5); }
    expect([asks(), v.olderNow()]).toEqual([n, false]);
  }
}, 60000);

test("a session above a /clear whose server is replaced again and again: each changed rule has the right figure, and the pages' own tries are left alone", async () => {
  const { v, cx, st, was, asks, says } = await clearedOn();
  v.olderWait = [5, 5, 5];
  for (let i = 0; i < 5; i++) {
    st.replace();
    v.read(cx);
    expect(await waitFor(() => { frame(v, cx); return idle(v); })).toBe(true);
    setting(v, cx, i % 2 ? OTHER : RELAY);
    const text = `200 turns · ${i % 2 ? 1 : 3} hidden`;
    expect(await says(text)).toBe(text);
    expect([asks(), winOf(was).others]).toEqual([i + 1, 0]);
  }
  // As often for the same rules, when a turn not held may have changed.
  for (let i = 0; i < 5; i++) {
    st.replace();
    v.read(cx);
    expect(await waitFor(() => { frame(v, cx); return idle(v); })).toBe(true);
    hiddenMoved(was, 1e9);
    expect(await waitFor(() => { frame(v, cx); return idle(v) && !hiddenDue(was); }, 5000)).toBe(true);
    expect(asks()).toBe(i + 6);
  }
}, 60000);

test("a pane that closes while its count is out: the other pane on the session asks, whether the answer is another server's or never comes", async () => {
  for (const never of [true, false]) {
    const { v, cx, two, st, was, asks, says } = await clearedOn({}, 2);
    expect(two.v.sessions).toContain(was);
    const failed = [];
    const { spawn } = two.cx;
    two.cx.spawn = (f) => spawn.call(two.cx, async (c) => { try { return await f(c); } catch (e) { failed.push(e); } });
    st.replace();
    for (const x of [two, { v, cx }]) x.v.read(x.cx);
    expect(await waitFor(() => { frame(v, cx); frame(two.v, two.cx); return idle(v) && idle(two.v); })).toBe(true);
    const real = H.rpcHook;
    let go = null;
    const held = new Promise((r) => { go = r; });
    let first = true;
    H.rpcHook = async (on, req) => {
      const mine = first && req.file === was.file && req.summary;
      if (mine) first = false;
      const r = await real(on, req);
      if (mine) await (never ? new Promise(() => {}) : held);
      return r;
    };
    setting(two.v, two.cx, RELAY);
    setting(v, cx, RELAY);
    expect(await waitFor(() => { frame(two.v, two.cx); return asks() === 1; })).toBe(true);
    two.v.forget();
    go();
    expect(await says("200 turns · 3 hidden")).toBe("200 turns · 3 hidden");
    expect(failed).toEqual([]);
    H.rpcHook = real;
    cleanup();
    setup();
  }
}, 60000);

test("a count whose answer never comes is asked for again once it is taken for lost, and the late answer is nobody's", async () => {
  const st = {};
  claudeOn(fakeMachine("m1"), session(300, mail((k) => k % 10 === 0)));
  endServer("m1", st);
  const real = H.rpcHook;
  // The page of the opening brings no count, and the first request for it alone has no answer.
  let go = null;
  let n = 0;
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    if (!req.summary || !req.senders) { if (r?.ok?.rest) delete r.ok.rest.hidden; return r; }
    if (++n === 1) await new Promise((done) => { go = done; });
    return r;
  };
  const { v, cx } = await paneOn("m1/t4");
  const { look, says } = reading(v, cx);
  expect(await waitFor(() => { look(); return go !== null; })).toBe(true);
  for (let i = 0; i < 10; i++) { expect(look()).toBe("300 turns"); await sleep(5); }
  expect(n).toBe(1);
  const clock = Date.now;
  try {
    Date.now = () => clock() + ASK_LOST_MS + 1000;
    expect(await says("270 turns · 30 hidden")).toBe("270 turns · 30 hidden");
    expect(n).toBe(2);
    go();
    await sleep(20);
    expect(look()).toBe("270 turns · 30 hidden");
    expect(n).toBe(2);
    // One asked by rules that were taken back meanwhile: its answer does not take the number away.
    n = 0;
    setting(v, cx, RELAY);
    expect(await waitFor(() => { look(); return n === 1; })).toBe(true);
    setting(v, cx, []);
    expect(look()).toBe("270 turns · 30 hidden");
    go();
    for (let i = 0; i < 10; i++) { await sleep(5); expect(look()).toBe("270 turns · 30 hidden"); }
    expect(n).toBe(1);
  } finally { Date.now = clock; }
}, 60000);

test("a count whose window is gone when the answer comes is nobody's", async () => {
  const { v, cx, s } = await opened(session(300, mail((k) => k % 5 === 0)));
  const io = { ...v.endIo(s, cx), ask: async () => { forgetWin(s); return { from: "end", turns: [], rest: { count: 250, hidden: 9 }, cursor: { ...s.cursor, seq: "another.1" } }; } };
  expect(await countOlder(s, io)).toBe(false);
}, 60000);

test("the pane's own session is not opened again for a count that is another server's: its read finds that out", async () => {
  const { v, cx, s, st, look } = await opened(relayed());
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.summary) r.ok.cursor.seq = "another.1"; return r; };
  v.olderWait = [5, 5, 5];
  setting(v, cx, RELAY);
  expect(await waitFor(() => { look(); return tallies(st).length === COUNT_TRIES && !winOf(s).tally.out; }, 5000)).toBe(true);
  for (let i = 0; i < 20; i++) { look(); await sleep(5); }
  expect([ends(st).length, look()]).toEqual([1 + COUNT_TRIES, "300 turns"]);
}, 60000);

test("an answer to a turn that is not loaded too: letting go of it asks for the number", async () => {
  // Turn 250 is the person's with no reply, and the reply of the agent's message 251 answers both.
  const file = session(300);
  writeFileSync(file, `${turnLines(1, 249)}${promptLine(250, "step")}\n${promptLine(251, '<hc from="qa">step</hc>')}\n${replyLine(251, "both")}\n${turnLines(252, 300)}`);
  const { v, s, st, says } = await opened(file);
  expect(droppedOf(s)).toBe(250);
  // While it is the oldest one held it counts as shown.
  expect(await says("300 turns")).toBe("300 turns");
  v.trimmedAll(s, cutHead(s, 10));
  expect(await says("299 turns · 1 hidden")).toBe("299 turns · 1 hidden");
  expect(tallies(st).length).toBe(1);
}, 60000);

test("a count that came for one pane has the other pane on the session drawn again", async () => {
  const { v, cx, s, st } = await opened(relayed());
  const two = await secondPane("m1/t4");
  setting(two.v, two.cx, RELAY);
  setting(v, cx, RELAY);
  two.v.shareDue = false;
  expect(await waitFor(() => { frame(v, cx); return hiddenBefore(s) === 3; })).toBe(true);
  await waitFor(() => two.v.shareDue, 1000);
  expect([two.v.shareDue, tallies(st).length]).toEqual([true, 1]);
}, 60000);

// Sessions of every kind of turn, by chance: a reply that answers the message before it too, a
// stopped turn, one cut off by a limit, and work that started by itself.
function mixed(seed) {
  let x = seed;
  const rnd = (n) => { x = (x * 48271) % 2147483647; return x % n; };
  const lines = [];
  let i = 0;
  const from = () => ["step", '<hc from="qa">step</hc>', "[bot] step", "(bot) step"][rnd(4)];
  const say = (text) => lines.push(promptLine(++i, text));
  const reply = (more = {}) => lines.push(JSON.stringify({ ...JSON.parse(replyLine(i, "done")), ...more }));
  while (i < 160) {
    const kind = rnd(8);
    if (kind === 0) { say("[Request interrupted by user]"); }
    else if (kind === 1) { i++; lines.push(JSON.stringify({ ...JSON.parse(promptLine(i, [{ type: "text", text: "tick" }])), isMeta: true, promptSource: "system", turnOrigin: "scheduled" })); reply(); }
    else if (kind === 2) { say(from()); const e = JSON.parse(replyLine(i, "You've hit your limit")); lines.push(JSON.stringify({ ...e, isApiErrorMessage: true, message: { ...e.message, model: "<synthetic>", stop_reason: "stop_sequence" } })); }
    else { say(from()); if (kind > 4) reply(); }
  }
  // The newest is none that is hidden: one still running would be shown all the same.
  say("step");
  reply();
  const file = session(1);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return { file, rnd };
}
for (const seed of [138, 915, 1285, 1692]) {
  test(`by chance, from ${seed}: at every page, trim and change of the rules the number is what the whole session has`, async () => {
    const kinds = new Set();
    const { file, rnd } = mixed(seed);
    const { v, cx, s, look } = await opened(file);
    const sets = [[], RELAY, OTHER, [...RELAY, ...OTHER]];
    let senders = sets[0];
    const saw = [];
    const settle = async () => {
      const { rules } = parseSenders(senders);
      expect(await waitFor(() => { const y = winOf(s).tally; if (y) y.wait = 0; look(); return idle(v) && !hiddenDue(s) && s.turns.every((t) => Boolean(t.agent) === agentBy(rules, t)); }, 5000)).toBe(true);
      saw.push([senders, droppedOf(s), hiddenBefore(s), v.statusStats()]);
    };
    await settle();
    for (let step = 0; step < 14; step++) {
      const what = rnd(3);
      if (what === 0) { senders = sets[rnd(4)]; setting(v, cx, senders); }
      else if (what === 1 && s.turns.length > 30) v.trimmedAll(s, cutHead(s, 1 + rnd(20)));
      else { const was = droppedOf(s); if (was) await pageUntil(v, cx, () => droppedOf(s) < was, () => place(v, "0:1", "0:1")); }
      place(v, `0:${s.turns.length}`, `0:${s.turns.length}`);
      await settle();
    }
    expect(await pageUntil(v, cx, () => droppedOf(s) === 0, () => place(v, "0:1", "0:1"))).toBe(true);
    for (const t of s.turns) kinds.add(t.self ? "self" : t.answeredBy ? "by" : t.answeredIn ? "in" : t.interrupted ? "stopped" : "plain");
    for (const [list, cut, n, { turns, hidden }] of saw) {
      const { rules } = parseSenders(list);
      const all = s.turns.map((t) => hiddenBy(rules, t, s.turns));
      const sum = (a) => a.filter(Boolean).length;
      expect([cut, n]).toEqual([cut, sum(all.slice(0, cut))]);
      // The oldest turn held may answer one that is not held, and then counts as shown.
      expect([sum(all), sum(all) - 1]).toContain(hidden);
      expect(turns + hidden).toBe(s.turns.length);
    }
    expect([...kinds].sort()).toEqual(["by", "in", "plain", "self", "stopped"]);
  }, 60000);
}

test("the number is asked for again after a cut only when an answer that went can be to a turn not held before it", () => {
  // Each turn: a, an agent's, or p, a person's; r, with a reply; s, work that started by itself; >, answered by the next.
  const cut = (turns, k, before = 10) => {
    const s = newSession("s", "/w/s.jsonl");
    for (const _ of turns) apply(s, { k: "p", o: "human", t: "step", ts: null });
    turns.forEach((x, i) => Object.assign(s.turns[i], {
      ...(x.includes("a") ? { agent: true, sender: { kind: "peer" } } : {}), ...(x.includes("r") ? { after: ["done"] } : {}),
      ...(x.includes("s") ? { self: true, agent: true, sender: { kind: "scheduled" } } : {}), ...(x.includes(">") ? { answeredBy: i + 2 } : {}),
    }));
    if (before) { openTail(s, before); setHidden(s, 3, "[]", 1); }
    cutHead(s, k);
    return [hiddenBefore(s), hiddenDue(s)];
  };
  expect(cut(["ar", "p"], 1)).toEqual([3, true]);
  expect(cut(["sr", "ar", "p"], 2)).toEqual([3, true]);
  expect(cut(["a>", "ar", "p"], 2)).toEqual([4, true]);
  // The answer is to a person's turn held before it, or it stays, or is none, or is the person's
  // own turn's, or no turn comes before it at all.
  expect(cut(["p>", "ar", "p"], 2)).toEqual([4, false]);
  expect(cut(["sr", "ar", "p"], 1)).toEqual([3, false]);
  expect(cut(["a", "ar", "p"], 2)).toEqual([4, false]);
  expect(cut(["pr", "ar", "p"], 2)).toEqual([3, false]);
  expect(cut(["ar", "p"], 1, 0)).toEqual([0, false]);
});

test("turns let go of while new rules are still on their way over the marks are counted by the new ones", () => {
  const s = newSession("s", "/w/s.jsonl");
  for (let k = 1; k <= 6; k++) apply(s, { k: "p", o: "human", t: `[bot] step ${k}`, ts: null });
  const { rules } = parseSenders(RELAY);
  expect(remarkSenders(s, rules, 0, 0)).toBe(1);
  cutHead(s, 4);
  expect([hiddenBefore(s), hiddenDue(s)]).toEqual([4, false]);
});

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
  // markMs -1: every turn is a slice of its own. countMs: a busy machine may take its time.
  let pauses = 0;
  let during = null;
  const file = relayed();
  const ask = serve(file, { markMs: -1, countMs: 1e9, searchBreath: async () => { pauses++; await during?.(); return new Promise((r) => setImmediate(r)); } });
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
  const ask = serve(file, { markMs: -1, countMs: 1e9, searchBreath: async () => { await during?.(); return new Promise((r) => setImmediate(r)); } });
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
  const ask = serve(file, { markMs: -1, countMs: 1e9, searchBreath: async () => { await during?.(); return new Promise((r) => setImmediate(r)); } });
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
  r = (await ask({ limit: 50, senders: RELAY })).ok;
  expect(performance.now() - t0).toBeLessThan(5000);
  expect(r.turns.length).toBe(50);
  expect(r.rest.count).toBe(250);
  expect("hidden" in r.rest).toBe(false);
  let tries = 1;
  // Each says how many turns it has seen, more every time.
  for (let was = 0; tries < 60 && r.rest.hidden == null; tries++) {
    expect(r.rest.counted).toBeGreaterThan(was);
    was = r.rest.counted;
    r = (await ask({ limit: 50, senders: RELAY })).ok;
  }
  expect(r.rest).toMatchObject({ count: 250, hidden: 3 });
  expect("counted" in r.rest).toBe(false);
  expect(tries).toBeGreaterThan(2);
});

test("a session keeps the counts of the four lists of rules asked with last", async () => {
  let pauses = 0;
  const ask = serve(relayed(100), { markMs: -1, countMs: 1e9, searchBreath: async () => { pauses++; } });
  const cost = async (k) => { pauses = 0; await ask({ limit: 50, senders: [{ prefix: `${k}: {name}` }] }); return pauses > 0; };
  for (const k of ["a", "b", "c", "d"]) expect(await cost(k)).toBe(true);
  expect(await cost("a")).toBe(false);
  expect(await cost("e")).toBe(true);
  expect(await cost("a")).toBe(false);
  expect(await cost("b")).toBe(true);
});
