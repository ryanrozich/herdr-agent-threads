// bun test: the matches of a search in turns the pane does not hold, with agent messages
// hidden. A search carries the pane's sender rules, and the server says which matches are agent
// messages with no reply of their own by them (hidden). The search keeps those (search.js),
// and the count and a step back leave them out as they do for the turns held (main.js
// olderMatches). The server is the real one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, draw } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, older, paneOn, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { parseSenders } from "../mods/agent-threads/core/senders.js";
import { hiddenBy } from "../mods/agent-threads/core/turns.js";
import { olderHit, olderHits } from "../mods/agent-threads/endwin.js";
import { ServerSearch } from "../mods/agent-threads/search.js";
import { createServer } from "../mods/agent-threads/server/index.js";

setup();
afterEach(cleanup);

// A session of n turns, "deploy" in the prompts of these. mail: the ones another agent sent,
// and quiet: those of them the agent gave no words back to.
const mailed = (n, hits, mail, quiet) => session(n, {
  prompt: (k) => { const t = `${hits.includes(k) ? "deploy" : "step"} ${k}.`; return mail.includes(k) ? `<hc from="qa">${t}</hc>` : t; },
  reply: (k) => (quiet.includes(k) ? " " : `reply ${k}`),
});
async function searched(src, st = {}, q = "deploy") {
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  v.width = 600; v.paneW = 628; v.rootH = 700;
  v.setQuery(q, cx);
  const says = async (text) => { await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return v.filterCount() === text && idle(v); }, 5000); return v.filterCount(); };
  return { v, cx, s: v.current(), st, file, says };
}

test("matches in hidden agent messages that are not loaded are counted as hidden, not as matches", async () => {
  // 20, 40 and 60 are agent messages with no reply; 80 is one with a reply, which stays shown.
  const { v, s, st, says } = await searched(mailed(300, [20, 40, 60, 80, 100, 290], [20, 40, 60, 80], [20, 40, 60]));
  expect(s.turns.length).toBe(50);
  expect(await says("1 of 3 · newest first · 3 hidden")).toBe("1 of 3 · newest first · 3 hidden");
  expect(older(st)).toEqual([]);
  // Shown, they count.
  v.prefs = { ...v.prefs, agentTurns: true };
  expect(await says("1 of 6 · newest first")).toBe("1 of 6 · newest first");
  v.prefs = { ...v.prefs, agentTurns: false };
  expect(await says("1 of 3 · newest first · 3 hidden")).toBe("1 of 3 · newest first · 3 hidden");
}, 60000);

test("a step back passes the hidden ones: it brings the next match that is shown, and no other turn", async () => {
  const { v, cx, s, says } = await searched(mailed(400, [20, 200, 210, 330, 390], [200, 210, 330], [200, 210, 330]));
  expect(await says("1 of 2 · newest first · 3 hidden")).toBe("1 of 2 · newest first · 3 hidden");
  v.action("olderMatch", cx);
  expect(await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return v.findTurn(v.sel)?.prompt === "deploy 20."; }, 10000)).toBe(true);
  expect(droppedOf(s)).toBe(350);
  expect([...apartOf(s.turns).values()].map((t) => t.prompt)).toEqual(["deploy 20."]);
  expect(await says("2 of 2 · first mention · 3 hidden")).toBe("2 of 2 · first mention · 3 hidden");
}, 60000);

test("no step back when every match not loaded is hidden", async () => {
  const { v, cx, st, says } = await searched(mailed(300, [20, 40, 290], [20, 40], [20, 40]));
  expect(await says("1 of 1 · only mention · 2 hidden")).toBe("1 of 1 · only mention · 2 hidden");
  v.action("olderMatch", cx);
  for (let i = 0; i < 5; i++) { draw(v, cx); cx.flush(0); v.olderCheck(cx); }
  expect(older(st)).toEqual([]);
}, 60000);

// Matches 20, 40 and 60 are written by a relay and have no reply; 100 and 290 are the person's.
const RELAY = [{ prefix: "[{name}]" }];
const relayed = () => session(300, {
  prompt: (k) => ([20, 40, 60].includes(k) ? "[bot] deploy" : [100, 290].includes(k) ? "deploy" : `step ${k}.`),
  reply: (k) => ([20, 40, 60].includes(k) ? " " : `reply ${k}`),
});
const setting = (v, cx, senders) => v.applyPrefs(JSON.stringify({ agentTurns: false, senders }), cx);

test("the pane's sender rules decide which matches not loaded are hidden, and one switched off or deleted during the search shows them again", async () => {
  const { v, cx, st, says } = await searched(relayed());
  expect(await says("1 of 5 · newest first")).toBe("1 of 5 · newest first");
  setting(v, cx, RELAY);
  expect(await says("1 of 2 · newest first · 3 hidden")).toBe("1 of 2 · newest first · 3 hidden");
  setting(v, cx, [{ ...RELAY[0], on: false }]);
  expect(await says("1 of 5 · newest first")).toBe("1 of 5 · newest first");
  setting(v, cx, RELAY);
  expect(await says("1 of 2 · newest first · 3 hidden")).toBe("1 of 2 · newest first · 3 hidden");
  setting(v, cx, []);
  expect(await says("1 of 5 · newest first")).toBe("1 of 5 · newest first");
  // Asked for by the change of the rules alone: nothing was loaded for it.
  expect(older(st)).toEqual([]);
}, 60000);

test("a save that is refused shows the file's rules in the count too", async () => {
  const { v, cx, says } = await searched(relayed());
  setting(v, cx, RELAY);
  expect(await says("1 of 2 · newest first · 3 hidden")).toBe("1 of 2 · newest first · 3 hidden");
  // Another window took the rule out of the file, and this pane's edit of it no longer fits.
  v.prefsRaw = JSON.stringify({ agentTurns: false, senders: [] });
  // The click's cx is good for its own call only.
  let over = false;
  const click = new Proxy(cx, { get: (o, k) => { if (over) throw new Error("a cx used after its call"); const x = Reflect.get(o, k); return typeof x === "function" ? x.bind(o) : x; } });
  const saved = v.changePrefs({}, click, { senders: RELAY }, () => "The file changed meanwhile");
  over = true;
  await saved;
  expect(v.prefsError).toBe("The file changed meanwhile");
  expect(await says("1 of 5 · newest first")).toBe("1 of 5 · newest first");
}, 60000);

test("rules another client set on the session do not hide this pane's own matches", async () => {
  const { v, cx, s, st, file } = await searched(relayed(), {}, "");
  // As an Inspector in another window does, whose settings have a rule this pane's do not.
  const other = JSON.parse(await st.srv.handle(JSON.stringify({ id: 1, v: 1, op: "open", file, harness: "claude", senders: RELAY })));
  expect(other.ok.senders.rules).toBe(1);
  v.setQuery("deploy", cx);
  const five = () => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return v.filterCount() === "1 of 5 · newest first" && idle(v); };
  expect(await waitFor(five, 5000)).toBe(true);
  for (let i = 0; i < 8 && v.findTurn(v.sel)?.n + droppedOf(s) !== 20; i++) {
    const was = v.sel;
    v.action("olderMatch", cx);
    await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return idle(v) && v.sel !== was; }, 5000);
  }
  expect(v.findTurn(v.sel).n + droppedOf(s)).toBe(20);
}, 60000);

test("with agent messages shown a step back stops at each match, hidden or not", async () => {
  const { v, cx, s, says } = await searched(mailed(300, [100, 200, 290], [200], [200]));
  v.prefs = { ...v.prefs, agentTurns: true };
  expect(await says("1 of 3 · newest first")).toBe("1 of 3 · newest first");
  v.action("olderMatch", cx);
  expect(await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return v.findTurn(v.sel)?.n + droppedOf(s) === 200; }, 10000)).toBe(true);
}, 60000);

// The server alone, and the search's client over it, as the pane asks.
const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
const open = (file, opts = {}) => {
  const srv = createServer(opts);
  servers.push(srv);
  let id = 0;
  return async (op, req) => JSON.parse(await srv.handle(JSON.stringify({ id: ++id, v: 1, op, file, harness: "claude", ...req })));
};
const client = (rules = []) => { const c = new ServerSearch({ gap: 0 }); c.setRules(rules); return c; };

test("a hidden message that gets its reply later is no longer hidden, by what changed alone", async () => {
  const file = mailed(30, [4, 12, 30], [4, 12, 30], [4, 12]);
  const whole = readFileSync(file, "utf8").trimEnd().split("\n");
  // The last turn's reply is not written yet.
  writeFileSync(file, `${whole.slice(0, -1).join("\n")}\n`);
  const ask = open(file);
  const search = client();
  const sent = [];
  const send = async (r) => { sent.push(r); return (await ask("search", r)).ok; };
  expect(await search.fetch(file, "deploy", "a", send)).toBe(true);
  expect([...search.view(file, "deploy", "a").hidden]).toEqual([4, 12, 30]);
  appendFileSync(file, `${whole.at(-1)}\n`);
  expect(await search.fetch(file, "deploy", "b", send)).toBe(true);
  expect(sent.at(-1).since).toBeTruthy();
  expect([...search.view(file, "deploy", "b").set]).toEqual([4, 12, 30]);
  expect([...search.view(file, "deploy", "b").hidden]).toEqual([4, 12]);
});

test("a session that moves on under the scan keeps the hidden ones found before it did", async () => {
  const search = client();
  const at = (k) => ({ head: "h", offset: k, seq: `g.${k}` });
  const replies = [
    { matches: [{ n: 2, hidden: true }, { n: 5 }], from: 0, turns: 9, changed: true, cursor: at(1) },
    { matches: [{ n: 9, hidden: true }], from: 8, turns: 9, changed: false, cursor: at(2) },
  ];
  let mid = null;
  expect(await search.fetch("f", "deploy", "a", async () => {
    // Between the two the first page's matches are in: hidden ones as such.
    if (replies.length === 1) { const v = search.view("f", "deploy", "a"); mid = [v.pending, [...v.set], [...v.hidden]]; }
    return { sv: 1, next: null, loaded: true, ...replies.shift() };
  })).toBe(true);
  expect(mid).toEqual([true, [2, 5], [2]]);
  expect([...search.view("f", "deploy", "a").hidden]).toEqual([2, 9]);
});

test("rules of a search leave the session as it is, and a search without any gets the reply it always got", async () => {
  const file = relayed();
  const ask = open(file);
  const req = { q: "deploy", stream: "a", seq: 1 };
  const plain = (await ask("search", req)).ok;
  expect(plain.matches).toEqual([20, 40, 60, 100, 290].map((n) => ({ n, in: "turn" })));
  const ruled = (await ask("search", { ...req, senders: RELAY })).ok;
  expect(ruled.matches.filter((m) => m.hidden).map((m) => m.n)).toEqual([20, 40, 60]);
  expect(ruled.cursor).toEqual(plain.cursor);
  expect((await ask("search", req)).ok).toEqual(plain);
  expect((await ask("search", { ...req, senders: "x" })).error.code).toBe("bad_request");
});

test("a search answered from the index says the same matches are hidden", async () => {
  const file = relayed();
  const dir = mkdtempSync(join(tmpdir(), "threads-hidden-index-"));
  try {
    const srv = createServer({ searchIndex: { dir, minBytes: 1 } });
    servers.push(srv);
    const ask = async (seq) => JSON.parse(await srv.handle(JSON.stringify({ id: seq, v: 1, op: "search", file, harness: "claude", q: "deploy", stream: "a", seq, senders: RELAY }))).ok.matches;
    const scanned = await ask(1);
    expect(await waitFor(() => { const st = srv.searchIndexOf(file); return st?.ready && !st.running && st.cover >= 100; }, 10000)).toBe(true);
    expect(await ask(2)).toEqual(scanned);
    expect(scanned.filter((m) => m.hidden).map((m) => m.n)).toEqual([20, 40, 60]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("rules changed while a search is out: its reply is not taken, and the next search is a whole one by the new rules", async () => {
  const search = client(RELAY);
  const reply = (hidden) => ({ sv: 1, matches: [{ n: 2, ...(hidden ? { hidden } : {}) }], next: null, turns: 9, loaded: true, changed: false, from: 0, cursor: { head: "h", offset: 1, seq: "g.1" } });
  let answer;
  const first = search.fetch("f", "deploy", "a", () => new Promise((r) => { answer = r; }));
  search.setRules([]);
  expect(search.wants("f", "deploy", "a")).toBe(true);
  answer(reply(true));
  expect(await first).toBe(false);
  expect(search.view("f", "deploy", "a")).toBe(null);
  let sent = null;
  expect(await search.fetch("f", "deploy", "a", async (r) => { sent = r; return reply(false); })).toBe(true);
  expect([sent.senders, sent.since]).toEqual([[], undefined]);
  expect([...search.view("f", "deploy", "a").hidden]).toEqual([]);
});

test("a reply that also answers a relay's message before it is the agent's own under the pane's rules", () => {
  const turn = (n, prompt, more) => ({ n, prompt, sender: { kind: "you" }, agent: false, after: [], finals: [], ...more });
  const turns = [turn(1, "[bot] deploy", { answeredBy: 2 }), turn(2, "[bot] deploy now", { after: ["Done."] })];
  const { rules } = parseSenders(RELAY);
  // The first has no reply of its own. The second's reply answers it too, and no prompt of the
  // person's, so it stays shown; it would not with the first one theirs.
  expect(turns.map((t) => hiddenBy(rules, t, turns))).toEqual([true, false]);
  expect(turns.map((t) => hiddenBy(rules, t, [turn(1, "deploy", { answeredBy: 2 }), turns[1]]))).toEqual([true, true]);
  expect(turns.map((t) => hiddenBy([], t, turns))).toEqual([false, false]);
});

test("a search with rules lets other requests in by time, and finds the same", async () => {
  const file = relayed();
  const dir = mkdtempSync(join(tmpdir(), "threads-hidden-slice-"));
  try {
    const found = [];
    // markMs -1: every turn is a slice of its own. With no rules the slices are by turns alone.
    for (const [markMs, senders] of [[25, RELAY], [-1, RELAY], [-1, []]]) for (const minBytes of [Infinity, 1]) {
      let pauses = 0;
      const srv = createServer({ markMs, searchIndex: { dir: join(dir, `${markMs}-${senders.length}-${minBytes}`), minBytes }, searchBreath: () => { pauses++; return new Promise((r) => setImmediate(r)); } });
      servers.push(srv);
      let id = 0;
      const ask = async () => JSON.parse(await srv.handle(JSON.stringify({ id: ++id, v: 1, op: "search", file, harness: "claude", q: "deploy", stream: "a", seq: id, senders }))).ok.matches;
      await ask();
      if (minBytes === 1) expect(await waitFor(() => { const st = srv.searchIndexOf(file); return st?.ready && !st.running && st.cover >= 100; }, 10000)).toBe(true);
      pauses = 0;
      found.push({ markMs, rules: senders.length, indexed: minBytes === 1, ns: (await ask()).map((m) => (m.hidden ? -m.n : m.n)), pauses });
    }
    const by = (markMs, rules, indexed) => found.find((f) => f.markMs === markMs && f.rules === rules && f.indexed === indexed);
    for (const f of found) expect(f.ns).toEqual(f.rules ? [-20, -40, -60, 100, 290] : [20, 40, 60, 100, 290]);
    expect(by(-1, 1, false).pauses).toBe(300);
    expect(by(-1, 0, false).pauses).toBe(1);
    // A pause for each of the matches the index names, and one for each turn after its cover.
    expect(by(-1, 1, true).pauses).toBeGreaterThan(by(-1, 0, true).pauses + 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a server that does not say which are hidden: every match not loaded counts, as before", async () => {
  const search = client();
  await search.fetch("f", "deploy", "a", async () => ({ sv: 1, matches: [{ n: 2, in: "turn" }, { n: 5, in: "turn" }], next: null, turns: 9, loaded: true, changed: false, from: 0, cursor: { head: "h", offset: 1, seq: "g.1" } }));
  const view = search.view("f", "deploy", "a");
  expect([olderHits(view.set, 4, view.hidden), olderHit(view.set, 9, view.hidden), olderHits(view.hidden, 9)]).toEqual([1, 5, 0]);
});
