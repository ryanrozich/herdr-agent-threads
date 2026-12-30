// bun test: ledgerfeed.js alone, with a made-up server: the pull's pages (newest first, a turn
// cut by a page's end, a reply that is not built yet), what it keeps and asks for again, the
// replies it gives up on, and the keys of the rows of turns a pane does not hold.
import { expect, test } from "bun:test";
import { ROWS_MAX, copyBytes, droppedOf, gut, openTail, rowBytes, rowsOf as keptBytes, sessionBytes } from "../mods/agent-threads/budget.js";
import { ledgerTotals } from "../mods/agent-threads/core/ledger.js";
import { FEED_LAST, FEED_MORE, FEED_PAUSE, feedAgents, feedOf, feedKept, feedLeft, feedList, feedOk, feedProgress, feedPull, feedReady, feedReset, feedStale, feedStamp, feedTidy, feedWants, goneKey, heldKey, isOld, oldKey, oldParts, oldTurn } from "../mods/agent-threads/ledgerfeed.js";

const CAPS = () => ({ ledger: { rev: 1 }, turns: { rev: 3 } });
// A session of n turns of which the pane holds the newest `held`, read through a server.
function sessionOf(n, held) {
  const s = { srv: true, loaded: true, cursor: { seq: "g1.1" }, turns: Array.from({ length: held }, (_, i) => ({ n: i + 1 })), agentVer: 0 };
  openTail(s, n - held);
  return s;
}
// Turn n's rows as the server lists them: its heading and two steps ("p n", "r n"), or what
// steps(n) gives.
function rowsOf(n, steps = null) {
  const list = steps?.(n) ?? [{ lk: "you", text: `p ${n}` }, { lk: "reply", text: `r ${n}` }];
  const rows = list.map((r, i) => ({ kind: "tr", key: `tr:0:${n}:${i}`, n, si: 0, ...r }));
  const fails = rows.filter((r) => r.failed).map((r) => r.key);
  return [{ kind: "trh", key: `0:${n}`, n, si: 0, calls: 0, cnt: { steps: rows.length }, failKeys: fails, userKeys: [rows[0].key] }, ...rows];
}
// A made-up server of n turns that pages its list `page` rows at a time, newest first. reqs:
// every request. o.gen, o.steps, o.partial (that many ledger replies say the rows are not
// built), o.fail (a function of the request that returns an error's code, or null).
function serverOf(n, page, o = {}) {
  const reqs = [];
  const io = {
    caps: o.caps ?? CAPS(), senders: o.senders ?? null, reqs,
    live: () => !o.gone,
    sleep: async () => {},
    tick: () => { io.ticks = (io.ticks ?? 0) + 1; o.onTick?.(); },
    ask: async (op, f) => {
      reqs.push({ op, ...f });
      const code = o.fail?.({ op, ...f });
      if (code) throw Object.assign(new Error(code), { code });
      if (op === "open") return { loaded: true };
      const all = [];
      for (let k = 1; k <= (o.n ?? n); k++) all.push(...rowsOf(k, o.steps));
      const seq = `${o.gen ?? "g1"}.5`;
      if (o.partial > 0) { o.partial--; return { lv: 1, rows: [], partial: true, loaded: true, next: f.next ?? `t@${all.length}`, seq }; }
      const end = f.next ? Number(String(f.next).split("@")[1]) : all.length;
      const from = Math.max(0, end - page);
      return { lv: 1, rows: all.slice(from, end).map((r) => (o.big?.(r) ? { kind: r.kind, key: r.key, n: r.n, big: true } : r)), partial: false, loaded: o.loaded ?? true, next: from > 0 ? `t@${from}` : null, seq };
    },
  };
  return io;
}
// The rows in one go, or null while they are not all here (part: the ones here).
function feedRows(s, si, cut = droppedOf(s), part = false) {
  const l = feedList(s, si, Infinity, cut);
  return l.ready || part ? l.rows : null;
}
const texts = (rows) => rows.filter((r) => r.kind === "tr").map((r) => r.text);

test("a pull brings the rows of every turn before the ones held, over pages that cut a turn in two", async () => {
  const s = sessionOf(40, 10);
  const io = serverOf(40, 7);
  expect(feedWants(s, io.caps)).toBe(true);
  expect(feedReady(s)).toBe(false);
  expect(feedRows(s, 0)).toBe(null);
  expect(feedProgress(s)).toEqual({ have: 0, of: 30 });
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedReady(s)).toBe(true);
  expect(feedWants(s, io.caps)).toBe(false);
  expect(feedProgress(s)).toBe(null);
  const rows = feedRows(s, 0);
  expect(rows.length).toBe(90);
  expect(rows.slice(0, 3).map((r) => r.key)).toEqual(["old:0:1", "old:0:1:0", "old:0:1:1"]);
  expect(rows.at(-1).key).toBe("old:0:30:1");
  expect(texts(rows)).toEqual(Array.from({ length: 30 }, (_, i) => [`p ${i + 1}`, `r ${i + 1}`]).flat());
  // A heading has its steps, and its keys are the pane's.
  expect(rows[0].steps).toEqual([rows[1], rows[2]]);
  expect(rows[0].userKeys).toEqual(["old:0:1:0"]);
  expect(rows.every((r) => r.old && r.turn === undefined && r.si === 0)).toBe(true);
  expect(rows[3].no).toBe(2);
  // The same rows the next time, and in another pane's place the same under its keys.
  expect(feedRows(s, 0)[5]).toBe(rows[5]);
  expect(feedRows(s, 2)[1].key).toBe("old:2:1:0");
  // Every page went back from the one before, all 120 rows: the newest are the held turns'.
  expect(io.reqs.filter((r) => r.op === "ledger").length).toBe(18);
  expect(io.reqs.filter((r) => r.op === "ledger").every((r) => r.going === false)).toBe(true);
  expect(io.reqs.some((r) => r.op === "open")).toBe(false);
});

test("the list is made in slices, goes on where the last one stopped, and is kept with its totals until a row changes", async () => {
  const s = sessionOf(400, 100);
  const io = serverOf(400, 70);
  expect(await feedPull(s, io)).toBe("ok");
  const slices = [];
  let l;
  do { l = feedList(s, 0, -1); slices.push(l.rows.length); } while (!l.done && slices.length < 1000);
  // No time at all is a turn a slice: a heading and its two steps.
  expect(slices).toEqual(Array.from({ length: 300 }, (_, i) => 3 * (i + 1)));
  const want = Array.from({ length: 300 }, (_, i) => rowsOf(i + 1)).flat();
  expect(l.rows.map((r) => r.key)).toEqual(want.map((r) => (r.kind === "trh" ? `old:0:${r.n}` : r.key.replace("tr:", "old:"))));
  expect(l.totals).toEqual(ledgerTotals(l.rows));
  expect(l.totals.turns).toBe(300);
  expect(feedList(s, 0, -1).rows).toBe(l.rows);
  expect(feedRows(s, 0)).toBe(l.rows);
  // Another place among the sessions has its own, and a change lists the turns from there anew.
  expect(feedList(s, 1).rows[0].key).toBe("old:1:1");
  feedStale(s, 299);
  expect(feedList(s, 0, -1).rows).toBe(l.rows);
  expect(await feedPull(s, io)).toBe("ok");
  const again = feedList(s, 0, -1);
  expect([again.done, again.ready, again.rows.length]).toEqual([false, true, 3 * 299]);
  expect(feedRows(s, 0).map((r) => r.key)).toEqual(want.map((r) => (r.kind === "trh" ? `old:0:${r.n}` : r.key.replace("tr:", "old:"))));
});

test("a list keeps the rows of the turns still not held when turns come into the pane or go from it, with its totals", async () => {
  const s = sessionOf(400, 100);
  // Every number a heading has differs from turn to turn, so a wrong one shows in the totals.
  const io = serverOf(400, 70, { steps: (n) => Array.from({ length: 1 + n % 3 }, (_, i) => ({ lk: "you", text: `p ${n}`, failed: (n + i) % 2 === 0 })) });
  const ask = io.ask;
  io.ask = async (op, f) => {
    const r = await ask(op, f);
    for (const w of r.rows ?? []) if (w.kind === "trh") Object.assign(w, { calls: w.n % 5, tokens: w.n * 7, span: w.n * 1000, partial: w.n % 4 === 0, cnt: { steps: 1 + w.n % 3, input: w.n % 2, model: w.n % 6, tools: w.n % 7, user: w.n % 8, agent: w.n % 9, failed: w.failKeys.length } });
    return r;
  };
  expect(await feedPull(s, io)).toBe("ok");
  const first = feedList(s, 0).rows[0];
  const held = (n) => { s.turns = Array.from({ length: n }, (_, i) => ({ n: i + 1 })); openTail(s, 400 - n); };
  // 50 turns came in: their rows leave the list, and no draw is needed for the rest.
  held(150);
  feedTidy(s);
  let l = feedList(s, 0, -1);
  expect([l.done, l.rows[0] === first, l.totals.turns, l.rows.at(-1).no]).toEqual([true, true, 250, 250]);
  expect(l.totals).toEqual(ledgerTotals(l.rows));
  // They go again: only their rows are listed, a turn a slice here.
  held(100);
  expect(await feedPull(s, io)).toBe("ok");
  let slices = 0;
  do { l = feedList(s, 0, -1); slices++; } while (!l.done && slices < 1000);
  expect([slices, l.rows[0] === first, l.totals.turns]).toEqual([50, true, 300]);
  expect(l.totals).toEqual(ledgerTotals(l.rows));
});

test("a list whose slice Herdr stopped in the middle of a turn is made again, with no row twice", async () => {
  const s = sessionOf(60, 10);
  expect(await feedPull(s, serverOf(60, 70))).toBe("ok");
  feedList(s, 0, -1);
  const g = feedOf(s).groups[2];
  const steps = g.steps;
  // The stop: the second turn's rows are read, and the first of them is listed.
  g.made = new Map([[0, { head: g.head, steps: { *[Symbol.iterator]() { yield steps[0]; throw new Error("stopped"); } } }]]);
  expect(() => feedList(s, 0, -1)).toThrow("stopped");
  g.made = null;
  const keys = feedRows(s, 0).map((r) => r.key);
  expect(keys.length).toBe(150);
  expect(new Set(keys).size).toBe(150);
});

// Herdr's script engine finds a number in a Map or a Set the slower the more it holds: with 1,300
// turns looked up in one, a list took 60 ms of the 50 a draw has, at each draw, and never showed.
test("a long session's rows are kept and listed with no turn's number looked up in a Map or a Set", async () => {
  const s = sessionOf(1500, 200);
  const io = serverOf(1500, 900);
  const real = [Map, Set].flatMap((C) => ["get", "has", "set", "add", "delete"].filter((k) => k in C.prototype).map((k) => [C.prototype, k, C.prototype[k]]));
  let most = 0;
  for (const [proto, k, f] of real) proto[k] = function (x, ...a) { if (typeof x === "number" && this.size > most) most = this.size; return f.call(this, x, ...a); };
  let rows;
  try {
    expect(await feedPull(s, io)).toBe("ok");
    rows = feedRows(s, 0);
    expect(feedRows(s, 0)[0]).toBe(rows[0]);
  } finally { for (const [proto, k, f] of real) proto[k] = f; }
  expect(rows.length).toBe(3900);
  // A session's place among a pane's is one of a few.
  expect(most).toBeLessThan(5);
});

test("the rows are listed as they come, from the session's end, while a pull goes on", async () => {
  const s = sessionOf(40, 10);
  const seen = [];
  const io = serverOf(40, 30, { onTick: () => seen.push([feedOf(s).lo, feedOf(s).hi]) });
  expect(await feedPull(s, io)).toBe("ok");
  expect(seen.at(-1)).toEqual([1, 30]);
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every(([lo, hi], i) => hi === 30 && (i === 0 || lo < seen[i - 1][0]))).toBe(true);
});

test("a turn that changed is asked for again with the turns after it, and its rows stay listed meanwhile", async () => {
  const s = sessionOf(40, 10);
  const o = {};
  const io = serverOf(40, 500, o);
  await feedPull(s, io);
  const was = feedRows(s, 0);
  // A turn the pane holds is none of its rows.
  feedStale(s, 35);
  expect(feedWants(s, io.caps)).toBe(false);
  feedStale(s, 12);
  expect(feedWants(s, io.caps)).toBe(true);
  expect(feedRows(s, 0)).toEqual(was);
  o.steps = (n) => [{ lk: "you", text: `p ${n}` }, { lk: "reply", text: n === 12 ? "changed" : `r ${n}` }];
  const stamp = feedStamp(s);
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedStamp(s)).not.toBe(stamp);
  const rows = feedRows(s, 0);
  expect(rows.find((r) => r.key === "old:0:12:1").text).toBe("changed");
  // The turns before it are the rows they were.
  expect(rows[0]).toBe(was[0]);
  expect(feedWants(s, io.caps)).toBe(false);
});

test("a subagent's row with no end is asked for again when the session's subagent records change", async () => {
  const s = sessionOf(20, 5);
  const o = { steps: (n) => [{ lk: "you", text: `p ${n}` }, n === 7 ? { lk: "tool", text: "task", sub: { state: "running" }, open: true } : { lk: "reply", text: `r ${n}` }] };
  const io = serverOf(20, 500, o);
  await feedPull(s, io);
  feedAgents(s);
  expect(feedWants(s, io.caps)).toBe(false);
  s.agentVer = 1;
  feedAgents(s);
  expect(feedWants(s, io.caps)).toBe(true);
  expect(feedOf(s).redo).toBe(7);
  o.steps = null;
  await feedPull(s, io);
  s.agentVer = 2;
  feedAgents(s);
  expect(feedWants(s, io.caps)).toBe(false);
});

test("turns that came into the pane leave the rows here, and turns about to go have theirs asked for first", async () => {
  const s = sessionOf(40, 10);
  const io = serverOf(40, 500);
  await feedPull(s, io);
  // Ten turns before came: the pane makes their rows.
  s.turns = Array.from({ length: 20 }, (_, i) => ({ n: i + 1 }));
  openTail(s, 20);
  expect(feedRows(s, 0).length).toBe(60);
  feedTidy(s);
  expect(feedOf(s).hi).toBe(20);
  expect(feedWants(s, io.caps)).toBe(false);
  // Fifteen of the turns held are about to go: not here yet.
  expect(feedReady(s, 35)).toBe(false);
  expect(feedWants(s, io.caps, 35)).toBe(true);
  expect(await feedPull(s, io, 35)).toBe("ok");
  expect(feedReady(s, 35)).toBe(true);
  expect(feedRows(s, 0).length).toBe(60);
  openTail(s, 35);
  expect(feedRows(s, 0).length).toBe(105);
  expect(feedRows(s, 0).at(-1).key).toBe("old:0:35:1");
});

test("a reply that is not built yet is asked for again, and a session the server has not read is left for later", async () => {
  const s = sessionOf(40, 10);
  const io = serverOf(40, 500, { partial: 2 });
  expect(await feedPull(s, io)).toBe("ok");
  expect(io.reqs.filter((r) => r.op === "ledger").length).toBe(3);
  expect(feedReady(s)).toBe(true);

  const s2 = sessionOf(40, 10);
  const io2 = serverOf(40, 500, { loaded: false });
  expect(await feedPull(s2, io2)).toBe("later");
  expect(feedReady(s2)).toBe(false);
  expect(feedWants(s2, io2.caps)).toBe(false);
  expect(feedOf(s2).wait - Date.now()).toBeLessThanOrEqual(FEED_PAUSE[0]);
});

test("an error leaves the rows as they are for a pause, and a server that cannot give the rows is not asked again", async () => {
  const s = sessionOf(40, 10);
  let code = "internal";
  const io = serverOf(40, 500, { fail: (r) => (r.op === "ledger" ? code : null) });
  expect(await feedPull(s, io)).toBe("failed");
  expect(feedOf(s).fails).toBe(1);
  expect(feedWants(s, io.caps)).toBe(false);
  feedOf(s).wait = 0;
  expect(feedWants(s, io.caps)).toBe(true);
  expect(feedOk(io.caps)).toBe(true);
  code = "unknown_op";
  expect(await feedPull(s, io)).toBe("off");
  expect(feedOk(io.caps)).toBe(false);
  expect(feedWants(s, io.caps)).toBe(false);
  // Another hello's capabilities are asked again.
  expect(feedOk(CAPS())).toBe(true);
  expect(feedOk({ turns: { rev: 3 } })).toBe(false);
  expect(feedOk(null)).toBe(false);

  // A row too large for a reply: the turns come to the pane instead.
  const s2 = sessionOf(40, 10);
  const io2 = serverOf(40, 500, { big: (r) => r.key === "tr:0:9:1" });
  expect(await feedPull(s2, io2)).toBe("off");
  expect(feedReady(s2)).toBe(false);
});

test("rows of another run of the server, or a next token it no longer takes, start the pull over", async () => {
  const s = sessionOf(40, 10);
  const o = {};
  const io = serverOf(40, 500, o);
  await feedPull(s, io);
  o.gen = "g2";
  feedStale(s, 3);
  expect(await feedPull(s, io)).toBe("later");
  expect(feedReady(s)).toBe(false);
  feedOf(s).wait = 0;
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedReady(s)).toBe(true);

  const s2 = sessionOf(40, 10);
  let n = 0;
  const io2 = serverOf(40, 30, { fail: (r) => (r.op === "ledger" && r.next && ++n === 1 ? "bad_cursor" : null) });
  expect(await feedPull(s2, io2)).toBe("later");
  expect(feedOf(s2).hi).toBe(0);
  feedOf(s2).wait = 0;
  expect(await feedPull(s2, io2)).toBe("ok");
  expect(feedRows(s2, 0).length).toBe(90);
});

test("a session that starts over, or a pane that goes, ends a pull with nothing kept", async () => {
  const s = sessionOf(40, 10);
  const o = {};
  const io = serverOf(40, 30, o);
  o.onTick = () => feedReset(s);
  expect(await feedPull(s, io)).toBe("stop");
  expect(feedReady(s)).toBe(false);
  expect(feedOf(s).out).toBe(false);
  o.onTick = () => { o.gone = true; };
  expect(await feedPull(s, io)).toBe("stop");
});

test("the server is given the pane's sender rules once, and again when they change", async () => {
  const s = sessionOf(40, 10);
  const o = { senders: [{ name: "Bot", prefix: "[bot]" }] };
  const io = serverOf(40, 500, o);
  await feedPull(s, io);
  expect(io.reqs[0]).toMatchObject({ op: "open", senders: [{ name: "Bot", prefix: "[bot]" }] });
  feedStale(s, 1);
  await feedPull(s, io);
  expect(io.reqs.filter((r) => r.op === "open").length).toBe(1);
  io.senders = [];
  feedStale(s, 1);
  await feedPull(s, io);
  expect(io.reqs.filter((r) => r.op === "open").map((r) => r.senders)).toEqual([[{ name: "Bot", prefix: "[bot]" }], []]);
});

test("a pull that failed after its first pages brings the turns before them the next time", async () => {
  const s = sessionOf(40, 10);
  let asked = 0;
  const io = serverOf(40, 30, { fail: (r) => (r.op === "ledger" && ++asked === 3 ? "internal" : null) });
  // The page of the held turns, the page of turns 21 to 30, then an error.
  expect(await feedPull(s, io)).toBe("failed");
  expect([feedOf(s).lo, feedOf(s).hi]).toEqual([21, 30]);
  expect(feedReady(s)).toBe(false);
  feedOf(s).wait = 0;
  expect(feedWants(s, io.caps)).toBe(true);
  expect(await feedPull(s, io)).toBe("ok");
  expect([feedOf(s).lo, feedOf(s).hi]).toEqual([1, 30]);
  expect(feedReady(s)).toBe(true);
  expect(feedWants(s, io.caps)).toBe(false);
  expect(texts(feedRows(s, 0))).toEqual(Array.from({ length: 30 }, (_, i) => [`p ${i + 1}`, `r ${i + 1}`]).flat());
});

test("rows that went while a pull for later turns was out are brought by it, so no turn between is left without rows", async () => {
  const s = sessionOf(40, 20);
  const o = {};
  const io = serverOf(40, 500, o);
  await feedPull(s, io);
  expect([feedOf(s).lo, feedOf(s).hi]).toEqual([1, 20]);
  // The rows of turns 21 to 30 are asked for ahead of letting the turns go. While the request
  // is out, the pane takes turns 19 and 20 back, and their rows here go.
  o.fail = (r) => {
    if (r.op !== "ledger" || o.done) return null;
    o.done = true;
    s.turns.unshift({ n: -1 }, { n: 0 });
    openTail(s, 18);
    feedTidy(s);
    return null;
  };
  expect(await feedPull(s, io, 30)).toBe("ok");
  expect([feedOf(s).lo, feedOf(s).hi]).toEqual([1, 30]);
  // Once turns up to 30 are let go, every one has its rows.
  expect(feedReady(s, 30)).toBe(true);
  expect(texts(feedRows(s, 0, 30))).toEqual(Array.from({ length: 30 }, (_, i) => [`p ${i + 1}`, `r ${i + 1}`]).flat());
});

test("a turn that changed while a pull was out is asked for again after it", async () => {
  const s = sessionOf(40, 10);
  const o = {};
  const io = serverOf(40, 500, o);
  await feedPull(s, io);
  feedStale(s, 12);
  // Turn 20 changes while the pull for turn 12 on is out: the reply may hold it as it was.
  o.fail = (r) => { if (r.op === "ledger" && !o.done) { o.done = true; feedStale(s, 20); } return null; };
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedOf(s).redo).toBe(20);
  expect(feedWants(s, io.caps)).toBe(true);
  o.steps = (n) => [{ lk: "you", text: `p ${n}` }, { lk: "reply", text: n === 20 ? "changed" : `r ${n}` }];
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedRows(s, 0).find((r) => r.key === "old:0:20:1").text).toBe("changed");
  expect(feedWants(s, io.caps)).toBe(false);
});

test("a subagent that ends while the first pull is out has its row asked for again", async () => {
  const s = sessionOf(20, 5);
  const o = { steps: (n) => [{ lk: "you", text: `p ${n}` }, n === 7 ? { lk: "tool", text: "task", sub: { state: "running" }, open: true } : { lk: "reply", text: `r ${n}` }] };
  const io = serverOf(20, 500, o);
  // The records change after the pull started, and a draw looks at them before its rows are in.
  o.fail = (r) => { if (r.op === "ledger" && !o.done) { o.done = true; s.agentVer = 1; feedAgents(s); } return null; };
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedWants(s, io.caps)).toBe(false);
  feedAgents(s);
  expect(feedOf(s).redo).toBe(7);
  expect(feedWants(s, io.caps)).toBe(true);
  o.steps = null;
  expect(await feedPull(s, io)).toBe("ok");
  feedAgents(s);
  expect(feedWants(s, io.caps)).toBe(false);
});

test("sender rules that change while the first pull is out have the rows asked for again under the new rules", async () => {
  const s = sessionOf(40, 10);
  const o = {};
  const io = serverOf(40, 500, o);
  io.senders = [{ name: "a", prefix: "A:" }];
  // main.js setSenders marks turn 1 changed, before any row is here.
  o.fail = (r) => { if (r.op === "ledger" && !o.done) { o.done = true; feedStale(s, 1); } return null; };
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedReady(s)).toBe(true);
  expect(feedWants(s, io.caps)).toBe(true);
  io.senders = [{ name: "b", prefix: "B:" }];
  io.reqs.length = 0;
  expect(await feedPull(s, io)).toBe("ok");
  expect(io.reqs.filter((r) => r.op === "open").map((r) => r.senders)).toEqual([[{ name: "b", prefix: "B:" }]]);
  expect(io.reqs.filter((r) => r.op === "ledger").length).toBe(1);
  expect(feedWants(s, io.caps)).toBe(false);
  // A turn marked with no pull out and no rows here is nothing to ask again.
  const t = sessionOf(40, 10);
  feedOf(t);
  feedStale(t, 1);
  expect(feedOf(t).redo).toBe(0);
});

test("the key of a row of a turn that is not held names the turn by the session's number, and moves to and from the turn's own", () => {
  expect(oldKey(0, 37)).toBe("old:0:37");
  expect(oldKey(1, 37, "stop")).toBe("old:1:37:stop");
  expect(oldParts("old:1:37:stop")).toEqual({ si: 1, n: 37, i: "stop" });
  expect(oldParts("old:0:37")).toEqual({ si: 0, n: 37, i: undefined });
  expect(oldParts("0:37")).toBe(null);
  expect(isOld("old:0:1")).toBe(true);
  expect(isOld("tr:0:1:0")).toBe(false);
  expect(oldTurn("old:0:37:2")).toBe("old:0:37");
  // 30 turns are not held: turn 37 is the pane's seventh.
  expect(heldKey("old:0:37", 30)).toBe("0:7");
  expect(heldKey("old:0:37:2", 30)).toBe("tr:0:7:2");
  expect(heldKey("old:0:30:2", 30)).toBe("old:0:30:2");
  expect(heldKey("tr:0:7:2", 30)).toBe("tr:0:7:2");
  // The first 5 held go, with 30 not held before: the pane's turn 3 is the session's 33.
  expect(goneKey("0:3", 0, 5, 30)).toBe("old:0:33");
  expect(goneKey("tr:0:3:stop", 0, 5, 30)).toBe("old:0:33:stop");
  expect(goneKey("tr:0:6:1", 0, 5, 30)).toBe("tr:0:6:1");
  expect(goneKey("0:3", 1, 5, 30)).toBe("0:3");
  expect(goneKey("sess:0", 0, 5, 30)).toBe("sess:0");
  expect(goneKey("old:0:3", 0, 5, 30)).toBe("old:0:3");
  expect(goneKey(null, 0, 5, 30)).toBe(null);
});

test("from another machine a pull's first two pages are small and the rest full, and from this computer every page is full", async () => {
  const run = async (far) => {
    const s = sessionOf(40, 10);
    const io = { ...serverOf(40, 20), far };
    expect(await feedPull(s, io)).toBe("ok");
    expect(feedReady(s)).toBe(true);
    return io.reqs.filter((r) => r.op === "ledger").map((r) => r.max ?? null);
  };
  expect((await run(true)).slice(0, 4)).toEqual([262144, 524288, null, null]);
  expect((await run(false)).every((x) => x == null)).toBe(true);
});

test("a row too large for a small page is asked for again at full size, and the server is kept", async () => {
  const s = sessionOf(40, 10);
  const io = { ...serverOf(40, 20), far: true };
  const ask = io.ask;
  io.ask = async (op, f) => {
    const r = await ask(op, f);
    if (op === "ledger" && f.max) r.rows = r.rows.map((x) => (x.n === 36 && x.kind === "tr" ? { kind: x.kind, key: x.key, n: x.n, big: true } : x));
    return r;
  };
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedReady(s)).toBe(true);
  expect(feedRows(s, 0).length).toBe(90);
  const asked = io.reqs.filter((r) => r.op === "ledger");
  expect(asked[0].max).toBe(262144);
  expect(asked.slice(1).every((r) => r.max == null)).toBe(true);
  expect(asked[1].next ?? null).toBe(asked[0].next ?? null);
});

test("the rows here so far are given on request, down from the newest, and none before any came", async () => {
  const s = sessionOf(40, 10);
  expect(feedRows(s, 0, undefined, true)).toEqual([]);
  const io = serverOf(40, 21);
  const seen = [];
  io.tick = () => seen.push([feedRows(s, 0), feedRows(s, 0, undefined, true).filter((r) => r.kind === "trh").map((r) => r.no)]);
  await feedPull(s, io);
  expect(seen.length).toBeGreaterThan(1);
  for (const [all, part] of seen.slice(0, -1)) {
    expect(all).toBe(null);
    expect(part.at(-1)).toBe(30);
    expect(part).toEqual(part.map((_, i) => 30 - part.length + 1 + i));
  }
  expect(seen.at(-1)[1].length).toBe(30);
});

// How many turns' rows are listed, by their headings' numbers.
const listed = (s) => feedRows(s, 0).filter((r) => r.kind === "trh").map((r) => r.no);
const sum = (rows) => rows.reduce((n, r) => n + rowBytes(r), 0);

test("the rows are part of the session's estimate, and go from it with the rows", async () => {
  const s = sessionOf(40, 10);
  await feedPull(s, serverOf(40, 7));
  let want = 0;
  for (let n = 1; n <= 30; n++) want += sum(rowsOf(n));
  expect(keptBytes(s)).toBe(want);
  expect(sessionBytes(s, 4)).toBe(want);
  // The turns from 21 on came into the pane: their rows are not kept twice.
  s.turns = Array.from({ length: 20 }, (_, i) => ({ n: i + 1 }));
  openTail(s, 20);
  feedTidy(s);
  for (let n = 21; n <= 30; n++) want -= sum(rowsOf(n));
  expect(keptBytes(s)).toBe(want);
  feedStale(s, 5);
  await feedPull(s, serverOf(40, 7));
  expect(keptBytes(s)).toBe(want);
  gut(s);
  expect(keptBytes(s)).toBe(0);
  expect(Object.keys(feedOf(s).groups)).toEqual([]);
});

test("rows past the room are not kept or asked for: the list has the newest turns that fit, and later turns push out the oldest", async () => {
  const s = sessionOf(400, 10);
  const one = sum(rowsOf(300));
  let room = 100 * one;
  const io = serverOf(400, 60);
  io.room = () => room;
  expect(await feedPull(s, io)).toBe("ok");
  expect(keptBytes(s)).toBeLessThanOrEqual(room);
  const first = listed(s)[0];
  expect(listed(s)).toEqual(Array.from({ length: 391 - first }, (_, i) => first + i));
  expect(390 - first).toBeGreaterThan(90);
  expect(feedLeft(s)).toBe(first - 1);
  expect(feedReady(s)).toBe(true);
  // It stopped there: 1,200 rows are 20 pages.
  expect(io.reqs.length).toBeLessThan(8);
  expect(feedWants(s, io.caps, 390, io.room)).toBe(false);
  // A key of a turn left out is the first turn's listed.
  expect(feedKept(s, 0, "old:0:3:1")).toBe(`old:0:${first}`);
  expect(feedKept(s, 0, "old:0:380:1")).toBe("old:0:380:1");
  expect(feedKept(s, 1, "old:0:3:1")).toBe("old:0:3:1");
  // A change to a turn listed is asked for, back to that turn and no further.
  feedStale(s, 380);
  io.reqs.length = 0;
  expect(await feedPull(s, io)).toBe("ok");
  expect(io.reqs.length).toBe(2);
  expect(listed(s)[0]).toBe(first);
  // Twenty more turns are let go: their rows come, and the oldest listed go.
  const io2 = serverOf(420, 60);
  io2.room = () => room;
  openTail(s, 410);
  expect(feedReady(s)).toBe(false);
  expect(await feedPull(s, io2)).toBe("ok");
  expect(listed(s).at(-1)).toBe(410);
  expect(Math.abs(listed(s)[0] - first - 20)).toBeLessThan(3);
  expect(keptBytes(s)).toBeLessThanOrEqual(room);
  // A little more room changes nothing; much more brings every turn.
  room += FEED_MORE - 1;
  expect(feedWants(s, io2.caps, 410, io2.room)).toBe(false);
  room += 1;
  expect(feedWants(s, io2.caps, 410, io2.room)).toBe(true);
  expect(await feedPull(s, io2)).toBe("ok");
  expect(listed(s)).toEqual(Array.from({ length: 410 }, (_, i) => i + 1));
  expect(feedLeft(s)).toBe(0);
});

test("with no room for any row the pull ends, and nothing waits for the rows", async () => {
  const s = sessionOf(400, 10);
  const io = serverOf(400, 60);
  io.room = () => 0;
  expect(await feedPull(s, io)).toBe("ok");
  expect(feedRows(s, 0)).toEqual([]);
  expect(feedReady(s)).toBe(true);
  expect(feedLeft(s)).toBe(390);
  expect(keptBytes(s)).toBe(0);
  expect(feedWants(s, io.caps, 390, io.room)).toBe(false);
  expect(feedKept(s, 0, "old:0:3")).toBe("0:1");
  // The reader scrolled back: the turns held are listed, and only the ones before are left out.
  openTail(s, 100);
  feedTidy(s);
  expect(feedLeft(s)).toBe(100);
  // A session that starts over has nothing left out.
  feedReset(s);
  expect(feedLeft(s)).toBe(0);
});

test("many more turns let go than there is room for replace the rows here, with no more kept at a time than the room and a page", async () => {
  const s = sessionOf(100, 10);
  const one = sum(rowsOf(300));
  const io = serverOf(100, 60);
  io.room = () => 60 * one;
  await feedPull(s, io);
  openTail(s, 990);
  const io2 = serverOf(1000, 60);
  io2.room = io.room;
  expect(await feedPull(s, io2)).toBe("ok");
  expect(listed(s).at(-1)).toBe(990);
  expect(listed(s).length).toBeGreaterThan(50);
  expect(keptBytes(s)).toBeLessThanOrEqual(60 * one);
  expect(io2.reqs.length).toBeLessThan(8);
});

test("a list cut near the most a session's rows may take is whole again once there is room for that most, and one cut at it does not ask again", async () => {
  const s = sessionOf(400, 10);
  const io = serverOf(400, 60);
  await feedPull(s, io);
  const f = feedOf(s);
  let room = ROWS_MAX;
  io.room = () => room;
  const wants = () => feedWants(s, io.caps, 390, io.room);
  // Cut with FEED_MORE less than the most, and with ever less than that.
  for (const less of [FEED_MORE, FEED_MORE - 1, 2 * FEED_LAST, FEED_LAST]) {
    Object.assign(f, { lo: 5, cap: 5, capRoom: ROWS_MAX - less });
    room = ROWS_MAX;
    expect(wants()).toBe(true);
    room = ROWS_MAX - 1;
    expect(wants()).toBe(false);
  }
  room = ROWS_MAX;
  for (const less of [FEED_LAST - 1, 0]) {
    f.capRoom = ROWS_MAX - less;
    expect(wants()).toBe(false);
  }
  f.capRoom = ROWS_MAX - FEED_LAST;
  expect(await feedPull(s, io)).toBe("ok");
  expect(listed(s).length).toBe(390);
  expect(feedLeft(s)).toBe(0);
});

test("a row listed is the one the server sent, held once, and a second place among the sessions lists the same under its own keys", async () => {
  const steps = (n) => (n % 2 ? [{ lk: "you", text: `p ${n}` }, { lk: "failed", text: `f ${n}`, failed: true, sub: { state: "completed" } }] : null);
  // What a pane that has the session at place si lists, by the server's rows alone.
  const want = (si) => {
    const key = (k) => { const q = k.split(":"); return q[0] === "tr" ? `old:${si}:${q[2]}:${q[3]}` : `old:${si}:${q[1]}`; };
    return Array.from({ length: 30 }, (_, i) => i + 1).flatMap((n) => {
      const [head, ...rest] = rowsOf(n, steps).map((r) => ({ ...r, key: key(r.key), si, no: n, old: true }));
      return [{ ...head, steps: rest, failKeys: head.failKeys.map(key), userKeys: head.userKeys.map(key) }, ...rest];
    });
  };
  for (const places of [[0], [0, 1], [1, 0], [2, 0, 1]]) {
    const s = sessionOf(40, 10);
    await feedPull(s, serverOf(40, 7, { steps }));
    const f = feedOf(s);
    const sent = f.bytes;
    const lists = places.map((si) => feedRows(s, si));
    const held = Array.from({ length: 30 }, (_, i) => f.groups[i + 1]).flatMap((g) => [g.head, ...g.steps]);
    expect(lists[0].length).toBe(held.length);
    expect(lists[0].every((r, i) => r === held[i])).toBe(true);
    places.forEach((si, i) => {
      expect(lists[i]).toEqual(want(si));
      // A heading's steps are the rows listed after it, not others.
      expect(lists[i][0].steps[0]).toBe(lists[i][1]);
      expect(feedRows(s, si).every((r, j) => r === lists[i][j])).toBe(true);
    });
    // The first place's rows are in the estimate as they came; each further place's add their copies.
    const copies = lists.slice(1).flat().reduce((n, r) => n + copyBytes(r), 0);
    expect(f.bytes).toBe(sent + copies);
    expect(copies > 0).toBe(places.length > 1);
    // They go from it with the rows.
    feedStale(s, 1);
    await feedPull(s, serverOf(40, 7, { steps }));
    expect(f.bytes).toBe(sent);
  }
});

test("a row's estimate is within a tenth of what QuickJS-NG 0.19 allocates for it, and a second place's copy within a fifth", () => {
  // Measured with 60,000 rows (one heading to seven steps) of these shapes in qjs: 937 bytes a row
  // as the pane lists it, and 529 for a copy at a second place.
  const n = 700;
  const head = { kind: "trh", key: `0:${n}`, n, si: 0, calls: 5, ts: 1, dur: 1, failKeys: [], userKeys: [] };
  const step = { kind: "tr", key: `tr:0:${n}:1`, n, si: 0, lk: "tool", name: "Bash", text: `made up text of a row ${"x".repeat(60)}`, ts: 1700000000, end: 1700000001, ms: 1000, bytes: 300, tokens: 40 };
  const mean = (of, more = {}) => (of({ ...head, ...more }) + 7 * of({ ...step, ...more })) / 8;
  expect(Math.abs(mean(rowBytes) - 937)).toBeLessThan(94);
  expect(Math.abs(mean(copyBytes, { no: n, old: true }) - 529)).toBeLessThan(106);
});
