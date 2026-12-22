// bun test: a session held by its end (mods/agent-threads/endwin.js), the cases a review of it
// found: a page before that is older than the pane, one that comes after the window opened
// again, the budget's guard after a page, what "#N" means while only a tail is read or when the
// session cannot load its turns back, a "#N" jump that loads a hidden agent message, and a
// search's match in a turn not held of a session above a /clear. The server is the real one,
// in this process.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine } from "./render-harness.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { forgetWin, loadOlder, openAtEnd, pageOlder, turnAt, winOf } from "../mods/agent-threads/endwin.js";
import { capabilities, check, fromWire, parseSeq, seqOf } from "../mods/agent-threads/server/protocol.js";
import { ID, ID2, claudeOn, cleanup, endServer, idle, older, paneOn, prompts, range, session, waitFor } from "./endwin-harness.js";

setup();
const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); cleanup(); });

// What a pane gives endwin.js, on the real server (as test/endwin.test.js has it).
function ioOn(file, opts = {}) {
  const srv = createServer({ hash: "endwin-review" });
  servers.push(srv);
  const io = {
    reqs: [], shifts: [], dones: 0, guards: 0, hold: null, bigHold: null, gone: false,
    caps: capabilities(), pane: null, live: () => true,
    async ask(f) {
      io.reqs.push(f);
      const r = JSON.parse(await srv.handle({ id: io.reqs.length, v: 1, op: "turns", harness: "claude", file, wait_ms: 2000, ...(opts.max ? { max: opts.max } : {}), ...f }));
      if (io.hold) await io.hold;
      if (r.error) throw Object.assign(new Error(r.error.message), r.error);
      return r.ok;
    },
    async big(n) {
      let json = "";
      for (;;) {
        const r = JSON.parse(await srv.handle({ id: 0, v: 1, op: "turn", harness: "claude", file, n, at: json.length }));
        json += r.ok.json ?? "";
        if (json.length >= r.ok.of || !r.ok.json) break;
      }
      if (io.bigHold) await io.bigHold;
      return fromWire(JSON.parse(json));
    },
    mark: () => {}, sleep: async () => {}, tick: () => {},
    shifted: (k) => { io.shifts.push(k); },
    guard: () => { io.guards++; return io.gone; },
    done: () => { io.dones++; },
  };
  return io;
}
const fresh = (file) => Object.assign(newSession(ID, file, "m1"), { srv: true });
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
// The pane's cursor moved on by k versions, as a read since the page was asked for moves it.
const ahead = (s, k) => { const c = parseSeq(s.cursor.seq); s.cursor = { ...s.cursor, seq: seqOf(c.gen, c.version + k) }; };

test("a page made before the state the pane has read to is not put in, and is asked for again", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const g = gate();
  io.hold = g.p;
  const p = loadOlder(s, io);
  // The reply waits while a read brings the pane past it.
  await new Promise((r) => setTimeout(r, 20));
  ahead(s, 3);
  g.open();
  expect(await p).toBe("moved");
  expect([s.turns.length, droppedOf(s), io.shifts.length]).toEqual([50, 80, 0]);
  // "moved" is no failure: the window takes no pause, and the next ask is the same page.
  io.hold = null;
  const c = parseSeq(s.cursor.seq);
  s.cursor = { ...s.cursor, seq: seqOf(c.gen, c.version - 3) };
  expect(await pageOlder(s, io)).toMatchObject({ got: "came", pause: 0 });
  expect(prompts(s)).toEqual(range(31, 130));
  // A page as new as the pane, or newer, is put in.
  expect(await loadOlder(s, io)).toBe("came");
  expect(prompts(s)).toEqual(range(1, 130));
});

const huge = (k) => `reply ${k} ${"y".repeat(70000)}`;
test("a page whose large turn comes after the pane's cursor moved on, or after the window opened again, is not put in", async () => {
  const file = session(130, { reply: (k) => (k === 60 ? huge(k) : `reply ${k}`) });
  const s = fresh(file);
  const io = ioOn(file, { max: 65536 });
  await openAtEnd(s, io);
  s.loaded = true;
  const cut = droppedOf(s);
  const held = s.turns.length;
  winOf(s);
  // The cursor moves on while the large turn is fetched.
  let g = gate();
  io.bigHold = g.p;
  let p = loadOlder(s, io);
  await new Promise((r) => setTimeout(r, 50));
  const cursor = s.cursor;
  ahead(s, 2);
  g.open();
  expect(await p).toBe("moved");
  expect([s.turns.length, droppedOf(s), io.shifts.length]).toEqual([held, cut, 0]);
  s.cursor = cursor;
  // The window opens again while the large turn is fetched (a restart): as many turns counted
  // before the ones held, the same server and file, and still not this page's window.
  g = gate();
  io.bigHold = g.p;
  p = loadOlder(s, io);
  await new Promise((r) => setTimeout(r, 50));
  forgetWin(s);
  winOf(s);
  g.open();
  expect(await p).toBe("moved");
  expect([s.turns.length, droppedOf(s), io.shifts.length]).toEqual([held, cut, 0]);
  io.bigHold = null;
  expect(await loadOlder(s, io)).toBe("came");
  expect(s.turns.length).toBeGreaterThan(held);
});

test("the budget's guard runs once a page before is in, and a session it let go is not said to have come", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const [guards, dones] = [io.guards, io.dones];
  io.shifts.length = 0;
  // After the turns are in and every pane's keys moved, the guard, then the read is given up.
  const order = [];
  io.shifted = (k) => order.push(`shifted ${k}`);
  io.guard = () => { order.push("guard"); io.guards++; return io.gone; };
  io.done = () => { order.push("done"); io.dones++; };
  expect(await loadOlder(s, io)).toBe("came");
  expect(order).toEqual(["shifted -50", "guard", "done"]);
  expect([io.guards - guards, io.dones - dones]).toEqual([1, 1]);
  io.gone = true;
  expect(await loadOlder(s, io)).toBe("moved");
  expect([io.guards - guards, io.dones - dones]).toEqual([2, 1]);
});

test("\"#N\" is no turn while only a tail is read, and no older session's turn when the session that has it cannot load it", () => {
  const caps = () => capabilities();
  const run = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ n: i + 1, prompt: `prompt ${a + i}` }));
  // A tail: three turns numbered from 1 among themselves, their real numbers not known.
  const tail = Object.assign(newSession(ID, "/w/a.jsonl", "m1"), { srv: true, loaded: true, turns: run(1, 3), endTail: { left: 0 } });
  expect(turnAt({ sessions: [tail] }, 1, caps)).toBe(null);
  expect(turnAt({ sessions: [tail] }, 3, caps)).toBe(null);
  // An older session is not looked at for it either: the number is the newest session's.
  const old = Object.assign(newSession(ID2, "/w/b.jsonl", "m1"), { turns: run(1, 8) });
  expect(turnAt({ sessions: [old, tail] }, 1, caps)).toBe(null);
});

test("a number among the turns the newest session does not hold and cannot load is no turn, in the pane", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(8, { prompt: (k) => `first ${k}` }));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  claudeOn(m, session(130, { id: ID2 }), ID2);
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && Boolean(v.current().loaded) && !v.reading && droppedOf(v.current()) === 80)).toBe(true);
  const s = v.current();
  expect(v.jumpAt(5)).toBe(s);
  // The session can no longer page (its server stopped answering from the end): "#5" is still
  // its turn 5, which cannot be gone to, and not the older session's fifth turn.
  const cursor = s.cursor;
  s.cursor = null;
  expect(v.jumpAt(5)).toBe(null);
  expect(v.jumpKey(5)).toBe(null);
  v.setQuery("#5", cx);
  expect(v.filterCount()).toBe("no turn 5");
  expect(!v.sel || v.findTurn(v.sel).prompt !== "first 5").toBe(true);
  // A turn it holds is still found, and so is a number past every turn it counts.
  expect(v.findTurn(v.jumpKey(100)).prompt).toBe("prompt 100");
  s.cursor = cursor;
  expect(older(st)).toEqual([]);
}, 60000);

test("a \"#N\" jump that loads a hidden agent message shows agent messages and selects it", async () => {
  const m = fakeMachine("m1");
  // An agent's message with no reply text: hidden while agent messages are (one with a reply
  // of its own is shown folded, ui.js agentReplied).
  claudeOn(m, session(700, { prompt: (k) => (k === 640 ? "[bot] nightly report" : `prompt ${k}`), reply: (k) => (k === 640 ? " " : `reply ${k}`) }));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  // A sender rule and agent messages hidden, as the settings file would have them.
  const hidden = JSON.stringify({ agentTurns: false, senders: [{ prefix: "[{name}]" }] });
  v.applyPrefs(hidden);
  expect(await waitFor(() => v.senders.length === 1 && s.senders === v.senders)).toBe(true);
  expect(droppedOf(s)).toBe(650);
  v.setQuery("#640", cx);
  expect(v.filterCount()).toBe("turn 640 · Enter loads it");
  // What the jump asks of the setting (the settings file is not this test's to write).
  const asked = [];
  v.setAgents = (on) => { asked.push(on); };
  v.action("open", cx);
  expect(await waitFor(() => droppedOf(s) === 639 && idle(v))).toBe(true);
  expect(s.turns[0]).toMatchObject({ prompt: "[bot] nightly report", agent: true });
  expect(asked).toEqual([true]);
  expect(v.sel).toBe("0:1");
  expect(v.scrollTo).toMatchObject({ key: "0:1", how: "center" });
  // A turn reached another way (the first turn) leaves the setting alone.
  v.sel = `0:${s.turns.length}`;
  v.action("first", cx);
  expect(await waitFor(() => droppedOf(s) < 639 && idle(v))).toBe(true);
  expect(asked).toEqual([true]);
}, 60000);

test("a search's match in a turn not held of a session above a /clear loads that session's turns, and is counted and stepped to", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130, { reply: (k) => (k === 5 ? "reply 5 with a walrus" : `reply ${k}`) }));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const old = v.current();
  expect(droppedOf(old)).toBe(80);
  claudeOn(m, session(3, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
  v.lookSoon(cx);
  expect(await waitFor(() => v.sessions.length === 2 && v.current() !== old && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  v.width = 600; v.paneW = 628; v.rootH = 700;
  // A search with no match in the turns not held loads nothing.
  v.setQuery("later 2", cx);
  expect(await waitFor(() => { const view = v.searchView(old, "later 2"); return Boolean(view?.set) && !view.pending; })).toBe(true);
  v.olderCheck(cx);
  expect(v.olderAll(old)).toBe(false);
  expect(older(st)).toEqual([]);
  // One with a match in turn 5 of the older session brings its turns.
  v.setQuery("walrus", cx);
  expect(await waitFor(() => { v.olderCheck(cx); return droppedOf(old) === 0 && idle(v, old); })).toBe(true);
  expect(prompts(old)).toEqual(range(1, 130));
  expect(await waitFor(() => { v.render(cx); cx.flush(0); return v.filterCount() === "1 of 1 · only mention" || v.filterCount() === "1 match"; }, 5000)).toBe(true);
  expect(v.matchKeys().map((k) => v.findTurn(k).prompt)).toEqual(["prompt 5"]);
  // Held whole, it asks for no more.
  expect(v.olderAll(old)).toBe(false);
}, 60000);

test("a field an op does not have is ignored on version 1 and refused on version 2, which the protocol says of `before` on an older server", () => {
  const req = { id: 1, op: "turns", file: "/w/a.jsonl", harness: "claude", from: "end", befor: 5 };
  expect(check({ ...req, v: 1 })).toBe(null);
  expect(check({ ...req, v: 2 })).toMatchObject({ code: "bad_request" });
  const doc = readFileSync(join(import.meta.dir, "../docs/protocol.md"), "utf8");
  const para = doc.split("\n").find((l) => l.includes("asks with `before: n`"));
  expect(para).toMatch(/under revision 3 does not have `before`: on version 1 it ignores the field[^.]*, and on version 2 it refuses the request with `bad_request`/);
});
