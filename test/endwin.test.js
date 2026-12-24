// bun test: a session held by its end (mods/agent-threads/endwin.js), without a pane: the first
// page and the pages before it against the real session server (server/index.js) in this
// process, the turns' numbers and links through a page, what is asked for and when (olderPlan),
// what is let go (letGo), a page that fails or comes late, a turn too large for one reply, whose
// reach it is, and the lines the pane shows. The pane's side is test/endwin-pane.test.js and
// test/endwin-reach.test.js.
import { afterEach, expect, test } from "bun:test";
import { createServer } from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { cutHead, droppedOf, growHead, openTail, tailOf } from "../mods/agent-threads/budget.js";
import {
  OLDER_WAIT, WIN_BULK, WIN_KEEP, WIN_PAGE, canPage, endNote, endOk, endRetry, letGo, loadOlder, numOf, olderHit, olderHits,
  olderPlan, openAtEnd, openEnd, pageOlder, reach, shownNote, sideOn, unreach, winOf, forgetWin,
} from "../mods/agent-threads/endwin.js";
import { capabilities, failure, fromWire } from "../mods/agent-threads/server/protocol.js";
import { ID, heldRead, session } from "./endwin-harness.js";

const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

// What a pane gives endwin.js (io), on the real server: every request and every key shift kept.
// opts.max: the bytes one reply holds (65536 at least). A turn too large for one reply is
// fetched whole with turn, as the pane does (io.bigs: their numbers); io.noBig: that fetch
// stopped, and gives null.
function ioOn(file, opts = {}) {
  const srv = createServer({ hash: "endwin-unit", ...(opts.server ?? {}) });
  servers.push(srv);
  const io = {
    reqs: [], shifts: [], bigs: [], ticks: 0, dones: 0, alive: true, fail: null, hold: null, noBig: false,
    caps: opts.caps ?? capabilities(),
    pane: opts.pane ?? null,
    live: () => io.alive,
    async ask(f) {
      io.reqs.push(f);
      if (io.fail) { const e = io.fail; io.fail = null; throw e; }
      if (io.hold) await io.hold;
      const r = JSON.parse(await srv.handle({ id: io.reqs.length, v: 1, op: "turns", harness: "claude", file, wait_ms: 2000, ...(opts.max ? { max: opts.max } : {}), ...f }));
      if (r.error) throw Object.assign(new Error(r.error.message), r.error);
      return r.ok;
    },
    async big(n) {
      io.bigs.push(n);
      if (io.noBig) return null;
      let json = "";
      for (;;) {
        const r = JSON.parse(await srv.handle({ id: 0, v: 1, op: "turn", harness: "claude", file, n, at: json.length }));
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        json += r.ok.json ?? "";
        if (json.length >= r.ok.of || !r.ok.json) break;
      }
      return fromWire(JSON.parse(json));
    },
    mark: () => {},
    sleep: async () => {},
    tick: () => { io.ticks++; },
    shifted: (k) => { io.shifts.push(k); },
    guard: () => false,
    done: () => { io.dones++; },
  };
  return io;
}
const fresh = (file) => Object.assign(newSession(ID, file, "m1"), { srv: true });
const prompts = (s) => s.turns.map((t) => t.prompt);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `prompt ${a + i}`);
const err = (code) => Object.assign(new Error(code), failure(1, code, code).error);
// A stand-in pane for olderPlan and letGo: a Chat on s, following its newest turn.
const chat = (s, more = {}) => ({ sessions: [s], current: () => s, follow: true, bottomShown: true, query: "", view: "list", traj: false, topKey: "0:40", sel: null, mem: { kind: "chat" }, ...more });
// The same pane with its reader scrolled up: not following, the end of its list off screen.
const up = (s, more = {}) => chat(s, { follow: false, bottomShown: false, ...more });

test("a failed request is told apart: no reply, an ended one, one to ask again, one this server does not answer", () => {
  expect(endRetry(new Error("the pipe closed"))).toBe("lost");
  expect(endRetry(err("cancelled"))).toBe("stop");
  for (const code of ["timeout", "read_failed", "internal", "bad_cursor"]) expect(endRetry(err(code))).toBe("later");
  for (const code of ["bad_request", "unknown_op", "bad_version", "bad_token"]) expect(endRetry(err(code))).toBe("off");
  // A reply with no retry word, as an older server's: by its code.
  expect(endRetry({ code: "timeout" })).toBe("later");
  expect(endRetry({ code: "bad_request" })).toBe("off");
});

test("a session of 30 turns opens whole, with nothing counted before it and no line", async () => {
  const file = session(30);
  const s = fresh(file);
  const io = ioOn(file);
  expect(await openAtEnd(s, io)).toBe("page");
  expect(prompts(s)).toEqual(range(1, 30));
  expect(droppedOf(s)).toBe(0);
  s.loaded = true;
  expect(canPage(s, io.caps)).toBe(false);
  expect(endNote(s, { caps: io.caps })).toBe(null);
  expect(shownNote(s)).toBe("");
  expect(numOf(s, 7)).toBe("7");
});

test("a page that comes after the session changed changes nothing", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  let open;
  io.hold = new Promise((r) => { open = r; });
  const p = loadOlder(s, io);
  // The budget lets go of ten of the oldest turns while the page is out.
  expect(cutHead(s, 10)).toBe(10);
  open();
  expect(await p).toBe("moved");
  expect(droppedOf(s)).toBe(90);
  expect(s.turns.length).toBe(40);
  // And a pane that closed: nothing either.
  io.hold = null;
  io.alive = false;
  expect(await loadOlder(s, io)).toBe("moved");
  expect(s.turns.length).toBe(40);
});

test("a page that fails leaves the turns held, and is asked for again after a pause that grows", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const p = up(s, { topKey: "0:2" });
  expect(olderPlan(p, s, { caps: io.caps })).toEqual({ limit: WIN_PAGE });
  io.fail = err("internal");
  const a = await pageOlder(s, io, WIN_PAGE, [40, 80, 120]);
  expect(a).toEqual({ got: "failed", pause: 40, land: null });
  expect(s.turns.length).toBe(50);
  expect(droppedOf(s)).toBe(80);
  // Not again before the pause is over.
  expect(olderPlan(p, s, { caps: io.caps })).toBe(null);
  io.fail = err("timeout");
  winOf(s).wait = 0;
  expect((await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).pause).toBe(80);
  io.fail = new Error("no reply");
  winOf(s).wait = 0;
  expect((await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).pause).toBe(120);
  io.fail = err("internal");
  winOf(s).wait = 0;
  expect((await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).pause).toBe(120);
  winOf(s).wait = 0;
  // The next one comes, and the count of failures starts over.
  expect(await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).toEqual({ got: "came", pause: 0, land: null });
  expect(prompts(s)).toEqual(range(31, 130));
  expect(winOf(s).fails).toBe(0);
  expect(OLDER_WAIT).toEqual([1000, 5000, 30000]);
});

test("a server that refuses a page before a number is not asked from the end again", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file, { caps: { turns: { rev: 3 } } });
  await openAtEnd(s, io);
  s.loaded = true;
  io.fail = err("bad_request");
  expect((await pageOlder(s, io, WIN_PAGE)).got).toBe("off");
  expect(endOk(io.caps)).toBe(false);
  expect(canPage(s, io.caps)).toBe(false);
  expect(olderPlan(up(s, { topKey: "0:1" }), s, { caps: io.caps })).toBe(null);
});

test("a page before is asked for when the reader is near the oldest turn held, and not by a reader at the newest", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const o = { caps: io.caps };
  expect(olderPlan(chat(s), s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "0:9" }), s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "0:8" }), s, o)).toEqual({ limit: WIN_PAGE });
  expect(olderPlan(up(s, { topKey: "tail:0" }), s, o)).toEqual({ limit: WIN_PAGE });
  // A list still on its way (to the newest turn as it opens, to a turn) is not at its top row yet.
  expect(olderPlan(up(s, { topKey: "0:1", toBottom: true }), s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "0:1", scrollTo: { key: "0:9", how: "top" } }), s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "tr:0:3:2" }), s, o)).toEqual({ limit: WIN_PAGE });
  // Other rows are no turn: a day's line, the hidden turns' line.
  expect(olderPlan(up(s, { topKey: "day:0:3" }), s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "hid:0:3" }), s, o)).toBe(null);
  // A list that fits on screen has its top and its end on screen at once, following or not: the
  // top row asks for nothing, or page after page would come with no scroll.
  expect(olderPlan(chat(s, { topKey: "tail:0" }), s, o)).toBe(null);
  expect(olderPlan(chat(s, { topKey: "0:1", follow: false }), s, o)).toBe(null);
  expect(olderPlan(chat(s, { topKey: "0:1", bottomShown: undefined }), s, o)).toBe(null);
  // The selected turn counts for a reader who is not following.
  expect(olderPlan(chat(s, { sel: "0:2" }), s, o)).toBe(null);
  expect(olderPlan(chat(s, { sel: "0:2", follow: false }), s, o)).toEqual({ limit: WIN_PAGE });
  // Every turn is wanted (a Trajectory with no rows from the server): the server's most, wherever the reader is.
  expect(olderPlan(chat(s), s, { ...o, all: true })).toEqual({ limit: WIN_BULK });
  expect(olderPlan(chat(s, { traj: true }), s, o)).toEqual({ limit: WIN_BULK });
  expect(sideOn(s, chat(s, { mem: { kind: "trajectory" } }))).toBe(true);
  // No room in the window's budget: nothing is asked.
  expect(olderPlan(up(s, { topKey: "0:1" }), s, { ...o, room: false })).toBe(null);
  expect(olderPlan(chat(s), s, { ...o, all: true, room: false })).toBe(null);
  // Not before the session is read, and not through a server of revision 2.
  expect(olderPlan(up(s, { topKey: "0:1" }), s, { caps: { turns: { rev: 2 } } })).toBe(null);
  s.loaded = false;
  expect(olderPlan(up(s, { topKey: "0:1" }), s, o)).toBe(null);
});

test("the turns far from the view are let go once every reader is back at the newest, and never under a Trajectory", async () => {
  const file = session(700);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  await loadOlder(s, io, 200);
  expect(s.turns.length).toBe(250);
  // 250 held is not more than the 200 kept and a page.
  expect(letGo(s, io.caps, chat(s))).toBe(0);
  await loadOlder(s, io, 100);
  expect(s.turns.length).toBe(350);
  const p = chat(s);
  expect(letGo(s, io.caps, p)).toBe(350 - WIN_KEEP);
  expect(letGo(s, io.caps, chat(s, { follow: false }))).toBe(0);
  expect(letGo(s, io.caps, chat(s, { bottomShown: false }))).toBe(0);
  expect(letGo(s, io.caps, chat(s, { query: "cart" }))).toBe(0);
  expect(letGo(s, io.caps, chat(s, { view: "pinned" }))).toBe(0);
  expect(letGo(s, io.caps, chat(s, { traj: true }))).toBe(0);
  expect(letGo(s, io.caps, chat(s, { mem: { kind: "trajectory" } }))).toBe(0);
  expect(letGo(s, { turns: { rev: 2 } }, p)).toBe(0);
  // A list that fits on screen has the line over the turns at its top and its end on screen:
  // its turns far from the view go too, and its top row asks for none of them back.
  const fits = chat(s, { topKey: "tail:0" });
  expect(letGo(s, io.caps, fits)).toBe(350 - WIN_KEEP);
  expect(olderPlan(fits, s, { caps: io.caps })).toBe(null);
  reach(s, 5);
  expect(letGo(s, io.caps, p)).toBe(0);
  unreach(s);
  winOf(s).out = true;
  expect(letGo(s, io.caps, p)).toBe(0);
  winOf(s).out = false;
  const newest = s.turns.at(-1);
  expect(cutHead(s, letGo(s, io.caps, p))).toBe(150);
  expect(s.turns.length).toBe(WIN_KEEP);
  expect(droppedOf(s)).toBe(500);
  expect(s.turns.at(-1)).toBe(newest);
  expect(prompts(s)).toEqual(range(501, 700));
  // And they come back as the reader reaches them.
  expect(await loadOlder(s, io, WIN_PAGE)).toBe("came");
  expect(prompts(s)).toEqual(range(451, 700));
});

test("a search's matches in turns before the ones held are counted, and the newest of them is the next one back", () => {
  const set = new Set([3, 40, 41, 90, 120]);
  expect(olderHits(set, 80)).toBe(3);
  expect(olderHit(set, 80)).toBe(41);
  expect(olderHits(set, 2)).toBe(0);
  expect(olderHit(set, 2)).toBe(0);
  expect(olderHits(set, 0)).toBe(0);
  expect(olderHits(null, 80)).toBe(0);
  expect(olderHit(undefined, 80)).toBe(0);
});

test("the budget's own helpers: a window opened at its end, grown at its head and cut there again", () => {
  const s = newSession(ID, "/w/x.jsonl");
  const turn = (n, more = {}) => ({ n, v: 1, prompt: `p${n}`, parts: [], after: [], usage: {}, errors: [], tools: 0, done: true, ...more });
  for (let i = 1; i <= 4; i++) s.turns.push(turn(i));
  s.turns[1].answeredBy = 3;
  s.turns[2].answeredIn = 2;
  openTail(s, 10, 123);
  expect(droppedOf(s)).toBe(10);
  expect(tailOf(s)).toEqual({ shown: 4, of: 14 });
  // More turns than are counted before: refused, and nothing moves.
  expect(growHead(s, Array.from({ length: 11 }, (_, i) => turn(i + 1)))).toBe(0);
  expect(growHead(s, [turn(1), turn(2), turn(3)])).toBe(3);
  expect(s.turns.map((t) => t.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(droppedOf(s)).toBe(7);
  expect(s.turns[4].answeredBy).toBe(6);
  expect(s.turns[5].answeredIn).toBe(5);
  expect(cutHead(s, 2)).toBe(2);
  expect(s.turns.map((t) => t.n)).toEqual([1, 2, 3, 4, 5]);
  expect(droppedOf(s)).toBe(9);
  expect(s.turns[2].answeredBy).toBe(4);
  // The newest turn is never let go.
  expect(cutHead(s, 99)).toBe(4);
  expect(s.turns.length).toBe(1);
  forgetWin(s);
  expect(s.endTail).toBeUndefined();
});

test("a reach is its pane's: another pane asks by its own reader, and a reader who moved since ends it", async () => {
  const file = session(700);
  const s = fresh(file);
  const a = chat(s, { readerMoves: 4 });
  const b = chat(s);
  const io = ioOn(file, { pane: a });
  await openAtEnd(s, io);
  s.loaded = true;
  const o = { caps: io.caps };
  expect(reach(s, 640, { why: "jump" }, a)).toBe(true);
  expect(winOf(s).floor).toBe(640);
  expect(winOf(s).by).toBe(a);
  expect(winOf(s).at).toBe(4);
  // The pane that reached asks for the way to the turn. The other pane's reader is at the
  // newest turn and asks for nothing, or near the oldest held and asks for a page of its own.
  expect(olderPlan(a, s, o)).toEqual({ limit: 11 });
  expect(olderPlan(b, s, o)).toBe(null);
  expect(olderPlan(up(s, { topKey: "0:2" }), s, o)).toEqual({ limit: WIN_PAGE });
  // With no room, only the pane that reached is told which turn.
  expect(olderPlan(a, s, { ...o, room: false })).toEqual({ stop: 640 });
  expect(olderPlan(b, s, { ...o, room: false })).toBe(null);
  // While it stands nothing is let go, whichever pane asks.
  await loadOlder(s, io, 20);
  await loadOlder(s, io, 400);
  expect(s.turns.length).toBe(470);
  expect(winOf(s).floor).toBe(640);
  expect(letGo(s, io.caps, b)).toBe(0);
  // Its reader pressed a key, clicked or scrolled since (main.js readerMoved): no page is asked
  // for it, and the page that was on its way lands nothing and ends it.
  expect(reach(s, 100, { why: "jump" }, a)).toBe(true);
  expect(olderPlan(a, s, o)).toEqual({ limit: 131 });
  a.readerMoves++;
  expect(olderPlan(a, s, o)).toBe(null);
  expect(await pageOlder(s, io, 131)).toEqual({ got: "came", pause: 0, land: null });
  expect(droppedOf(s)).toBe(99);
  expect(winOf(s).floor).toBe(0);
  expect(winOf(s).by).toBe(null);
  // A pane that closed ends its reach the same way.
  expect(reach(s, 50, null, a)).toBe(true);
  a.forgotten = true;
  expect(olderPlan(a, s, o)).toBe(null);
  expect((await pageOlder(s, io, 10)).land).toBe(null);
  expect(winOf(s).floor).toBe(0);
});

const huge = (k) => `reply ${k} ${"y".repeat(70000)}`;
const textOf = (t) => JSON.stringify(t);

test("a large turn whose fetch stops or fails leaves the session as it was", async () => {
  const file = session(60, { reply: (k) => (k === 5 || k === 55 ? huge(k) : `reply ${k}`) });
  // The read stopped while the newest page's large turn was fetched: nothing is put in the session.
  const none = fresh(file);
  const stopped = ioOn(file, { max: 65536 });
  stopped.noBig = true;
  expect(await openEnd(none, stopped)).toBe(null);
  expect(stopped.bigs).toEqual([55]);
  expect(none.turns.length).toBe(0);
  expect(droppedOf(none)).toBe(0);
  expect(none.cursor ?? null).toBe(null);
  expect(stopped.shifts).toEqual([]);
  // The same in a page before: the turns held stay, under their numbers.
  const s = fresh(file);
  const io = ioOn(file, { max: 65536 });
  await openAtEnd(s, io);
  s.loaded = true;
  io.noBig = true;
  expect(await loadOlder(s, io, WIN_PAGE)).toBe("moved");
  expect(prompts(s)).toEqual(range(11, 60));
  expect(droppedOf(s)).toBe(10);
  expect(io.shifts).toEqual([]);
  // A fetch that fails is a page that failed: asked for again after its pause, and then it comes.
  const fetch = io.big;
  io.big = async () => { throw new Error("no reply"); };
  expect(await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).toEqual({ got: "failed", pause: 40, land: null });
  expect(prompts(s)).toEqual(range(11, 60));
  winOf(s).wait = 0;
  Object.assign(io, { big: fetch, noBig: false });
  expect((await pageOlder(s, io, WIN_PAGE, [40, 80, 120])).got).toBe("came");
  expect(prompts(s)).toEqual(range(1, 60));
});

test("a tail's turn too large for one reply is left out, the line says so, and the page with the real numbers has it", async () => {
  // About 900 KiB of turns, the server holding only the last 256 KiB while its read from the
  // top is held: turn 390 is in that tail, and over the 64 KiB a reply holds here.
  const span = 256 * 1024;
  const file = session(400, { reply: (k) => (k === 390 ? huge(k) : `reply ${k} ${"x".repeat(2000)}`) });
  const s = fresh(file);
  const held = heldRead(span);
  const io = ioOn(file, { server: held.opts, max: 65536 });
  try {
    expect(await openAtEnd(s, io)).toBe("tail");
    expect(s.turns.at(-1).prompt).toBe("prompt 400");
    expect(prompts(s)).toContain("prompt 391");
    expect(prompts(s)).toContain("prompt 389");
    expect(prompts(s)).not.toContain("prompt 390");
    // It has no number yet for turn to fetch it by: nothing was asked.
    expect(io.bigs).toEqual([]);
    expect(s.endTail.left).toBe(1);
    expect(s.turns.map((t) => t.n)).toEqual(s.turns.map((_, i) => i + 1));
    expect(endNote(s, { caps: io.caps })).toMatch(/^Showing the newest \d+ turns while the rest of this session is read( \(\d+%\))?\. One very large turn is left out until then$/);
    held.release();
    let got = "tail";
    for (let i = 0; i < 200 && got !== "page"; i++) {
      got = await openEnd(s, io, WIN_PAGE);
      if (got !== "page") await new Promise((r) => setTimeout(r, 25));
    }
    expect(got).toBe("page");
    expect(s.endTail).toBeUndefined();
    expect(io.bigs).toEqual([390]);
    expect(prompts(s)).toEqual(range(401 - s.turns.length, 400));
    expect(prompts(s)).toContain("prompt 390");
    expect(textOf(s.turns.find((t) => t.prompt === "prompt 390"))).toContain("y".repeat(70000));
    expect(endNote(s, { caps: io.caps }) ?? "").not.toContain("left out");
  } finally {
    held.release();
  }
}, 60000);
