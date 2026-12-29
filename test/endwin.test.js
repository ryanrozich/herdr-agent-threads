// bun test: a session held by its end (mods/agent-threads/endwin.js), without a pane: the first
// page and the pages before it against the real session server (server/index.js) in this
// process, the turns' numbers and links through a page, what is asked for and when (olderPlan),
// what is let go (letGo), a page that fails or comes late, a turn too large for one reply, whose
// reach it is, and the lines the pane shows. The pane's side is test/endwin-pane.test.js and
// test/endwin-reach.test.js.
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { cutHead, droppedOf, growHead, measure, openTail, tailOf } from "../mods/agent-threads/budget.js";
import {
  END_AGAIN_MS, OLDER_WAIT, WIN_BULK, WIN_KEEP, WIN_PAGE, canPage, endNote, endOff, endOk, endRetry, endShift, letGo, loadOlder, numOf, olderHit, olderHits,
  stepBack, tailShift, olderPlan, openAtEnd, openEnd, pageOlder, reach, shownNote, sideOn, unreach, winOf, forgetWin,
} from "../mods/agent-threads/endwin.js";
import { capabilities, failure, fromWire } from "../mods/agent-threads/server/protocol.js";
import { ID, heldRead, session } from "./endwin-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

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

test("a server is asked from the end only when its hello gives turns as revision 3, and not after it refused", () => {
  expect(endOk(capabilities())).toBe(true);
  expect(endOk({ turns: { rev: 2 } })).toBe(false);
  expect(endOk({ turns: {} })).toBe(false);
  expect(endOk(null)).toBe(false);
  expect(endOk(undefined)).toBe(false);
  const caps = { turns: { rev: 3 } };
  expect(endOk(caps)).toBe(true);
  endOff(caps);
  expect(endOk(caps)).toBe(false);
  // Another hello is another object, asked again.
  expect(endOk({ turns: { rev: 3 } })).toBe(true);
});

test("a failed request is told apart: no reply, an ended one, one to ask again, one this server does not answer", () => {
  expect(endRetry(new Error("the pipe closed"))).toBe("lost");
  expect(endRetry(err("cancelled"))).toBe("stop");
  for (const code of ["timeout", "read_failed", "internal", "bad_cursor"]) expect(endRetry(err(code))).toBe("later");
  for (const code of ["bad_request", "unknown_op", "bad_version", "bad_token"]) expect(endRetry(err(code))).toBe("off");
  // A reply with no retry word, as an older server's: by its code.
  expect(endRetry({ code: "timeout" })).toBe("later");
  expect(endRetry({ code: "bad_request" })).toBe("off");
});

test("how far the newest turn moved is told by its time and prompt", () => {
  const t = (k) => ({ ts: k, prompt: `p${k}` });
  expect(endShift([], [t(1)])).toBe(0);
  expect(endShift([t(8), t(9)], [t(5), t(6), t(7), t(8), t(9)])).toBe(3);
  expect(endShift([t(8), t(9)], [t(8), t(9), t(10)])).toBe(0);
  // No such turn among the new ones: the newest of each are taken for the same one.
  expect(endShift([t(1), t(2)], [t(7), t(8), t(9)])).toBe(1);
  // The newest one is not there (it grew too large for a reply): told by the newest that is.
  expect(endShift([t(6), t(7), t(8), t(9)], [t(7), t(8), t(10), t(11)])).toBe(-1);
});

test("the turns of a tail that left some out each move to their own place, whatever takes the tail's", () => {
  const t = (k) => ({ ts: k, prompt: `p${k}` });
  const ts = (...ks) => ks.map(t);
  // Where each of the turns s holds goes, by its number: null for one that is not there.
  const places = (s, fresh, ...more) => {
    const by = tailShift(s, fresh, ...more);
    return s.turns.map((_, i) => { const n = i + 1 - (typeof by === "function" ? by(i + 1) : by); return n < 1 ? null : fresh[n - 1]?.prompt ?? null; });
  };
  const all = ts(1, 2, 3, 4, 5, 6, 7, 8, 9);
  // None left out: every turn by the same number.
  expect(tailShift({ turns: ts(8, 9), endTail: {} }, all)).toBe(-7);
  expect(tailShift({ turns: [], endTail: {} }, all)).toBe(0);
  // Turns 6 and 8 of 9 were left out: then in the whole session, and in a page that starts at 5.
  const s = { turns: ts(4, 5, 7, 9), endTail: { at: [-6, -5, -3, -1] } };
  expect(places(s, all)).toEqual(["p4", "p5", "p7", "p9"]);
  expect(places(s, all.slice(4))).toEqual([null, "p5", "p7", "p9"]);
  // The newest turn itself left out, and another came since.
  expect(places({ turns: ts(6, 7), endTail: { at: [-3, -2] } }, all)).toEqual(["p6", "p7"]);
  // The whole session, known to end its 9th turn where the tail did, whose times say nothing.
  expect(places({ turns: ts(6, 7), endTail: { at: [-4, -3] } }, all.map((x) => ({ ...x, ts: 0 })), null, 9).map(String)).toEqual(["p6", "p7"]);
  // The next tail leaves the same turn out, or one the pane held, which goes.
  expect(places({ turns: ts(5, 7, 8), endTail: { at: [-4, -2, -1] } }, ts(5, 7, 8, 9), [-5, -3, -2, -1])).toEqual(["p5", "p7", "p8"]);
  expect(places({ turns: ts(6, 7, 8), endTail: {} }, ts(6, 8, 9), [-4, -2, -1])).toEqual(["p6", null, "p8"]);
  // The newest grew too large for a reply, and the tail begins later or another turn came.
  expect(places({ turns: ts(5, 7, 8, 9), endTail: { at: [-5, -3, -2, -1] } }, ts(7, 8), [-3, -2])).toEqual([null, "p7", "p8", null]);
  expect(places({ turns: ts(6, 7, 8), endTail: {} }, ts(6, 7, 9), [-4, -3, -1])).toEqual(["p6", "p7", null]);
  // Turns that all move alike move by a number, none at all by 0, so nothing is done for them.
  const left = { turns: ts(5, 7, 8), endTail: { at: [-4, -2, -1] } };
  expect(tailShift(left, ts(5, 7, 8), [-4, -2, -1])).toBe(0);
  expect(tailShift(left, ts(5, 7, 8, 9), [-5, -3, -2, -1])).toBe(0);
  expect(tailShift(left, ts(4, 5, 7, 8), [-5, -4, -2, -1])).toBe(-1);
  // The budget let go of the tail's first turn meanwhile.
  expect(places({ turns: ts(5, 7, 9), endTail: { at: [-6, -5, -3, -1] } }, all)).toEqual(["p5", "p7", "p9"]);
});

test("a place in a turn that is gone goes to the nearest turn before it that stays", () => {
  // Turns 1, 3 and 4 go; turn 2 takes the number 1 and turn 5 the number 2.
  const k = (n) => ({ 2: 1, 5: 3 })[n] ?? n;
  const p = { sel: "0:4", topKey: "tr:0:3:1", tsel: "0:5", ttop: "1:4", tselAuto: "0:1", tnewest: null, scrollTo: { key: "0:3", how: "top", or: ["0:4"] } };
  stepBack(p, 0, k);
  // Still by the old numbers: the keys move after it. None stays before turn 1.
  expect(p).toEqual({ sel: "0:2", topKey: "0:2", tsel: "0:5", ttop: "1:4", tselAuto: "0:1", tnewest: null, scrollTo: { key: "0:2", how: "top", or: ["0:4"] } });
  // Turns that go from the front, as in a trim, leave every place to it.
  const q = { sel: "0:1" };
  stepBack(q, 0, 2);
  expect(q).toEqual({ sel: "0:1" });
});

test("a session of 130 turns opens with its newest 50 numbered 81 to 130, and the read goes on from its cursor", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  expect(await openAtEnd(s, io)).toBe("page");
  expect(prompts(s)).toEqual(range(81, 130));
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  expect(droppedOf(s)).toBe(80);
  expect(tailOf(s)).toEqual({ shown: 50, of: 130 });
  expect(s.cursor?.seq).toBeDefined();
  expect(s.endTail).toBeUndefined();
  expect(io.reqs).toEqual([{ from: "end", limit: WIN_PAGE }]);
  expect(io.shifts).toEqual([]);
  expect(numOf(s, 1)).toBe("81");
  expect(numOf(s, 50)).toBe("130");
  expect(shownNote(s)).toBe(" in the newest 50 turns");
  s.loaded = true;
  expect(canPage(s, io.caps)).toBe(true);
  expect(endNote(s, { caps: io.caps })).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  expect(endNote(s, { caps: io.caps, room: false })).toBe("Showing the newest 50 of 130 turns. This window has no room for older ones");
  expect(endNote(s, { caps: io.caps, all: true })).toBe("Loading older turns, 50 of 130");
  // A server that cannot page: the line a budget trim has.
  expect(endNote(s, { caps: { turns: { rev: 2 } } })).not.toContain("scroll up");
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

test("the pages before come in order until the session is whole, each turn held keeping its object under a new number", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const held = s.turns[2];
  expect(await loadOlder(s, io, WIN_PAGE)).toBe("came");
  expect(io.reqs.at(-1)).toEqual({ from: "end", before: 81, limit: 50 });
  expect(prompts(s)).toEqual(range(31, 130));
  expect(droppedOf(s)).toBe(30);
  expect(s.turns[52]).toBe(held);
  expect(held.n).toBe(53);
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  expect(io.shifts).toEqual([-50]);
  // The last page is the 30 turns left, never more than are before.
  expect(await loadOlder(s, io, WIN_BULK)).toBe("came");
  expect(io.reqs.at(-1)).toEqual({ from: "end", before: 31, limit: 30 });
  expect(prompts(s)).toEqual(range(1, 130));
  expect(droppedOf(s)).toBe(0);
  expect(tailOf(s)).toBe(null);
  expect(io.shifts).toEqual([-50, -30]);
  expect(await loadOlder(s, io)).toBe("moved");
  expect(io.reqs.length).toBe(3);
  // The estimate covers every turn held.
  const m = measure(s);
  expect(m.text + m.fixed).toBeGreaterThan(0);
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

test("one page before is out at a time for a session, whichever pane asks", async () => {
  const file = session(130);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  let open;
  io.hold = new Promise((r) => { open = r; });
  const first = pageOlder(s, io, WIN_PAGE);
  expect(winOf(s).out).toBe(true);
  expect(olderPlan(up(s, { topKey: "0:1" }), s, { caps: io.caps })).toBe(null);
  expect(await pageOlder(s, io, WIN_PAGE)).toEqual({ got: "moved", pause: 0, land: null });
  open();
  expect((await first).got).toBe("came");
  expect(io.reqs.filter((r) => r.before != null).length).toBe(1);
  expect(prompts(s)).toEqual(range(31, 130));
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

test("a turn reached for brings the pages before until it is held, and then says so once", async () => {
  const file = session(700);
  const s = fresh(file);
  const io = ioOn(file);
  await openAtEnd(s, io);
  s.loaded = true;
  const o = { caps: io.caps };
  const p = chat(s);
  expect(droppedOf(s)).toBe(650);
  // A turn held already, a turn past the end, and no number: no reach.
  expect(reach(s, 651)).toBe(false);
  expect(reach(s, 0)).toBe(false);
  expect(reach(s, 1.5)).toBe(false);
  expect(reach(s, 120, { why: "jump" })).toBe(true);
  // The page is as large as the way to the turn, up to the server's most.
  expect(olderPlan(p, s, o)).toEqual({ limit: WIN_BULK });
  let r = await pageOlder(s, io, olderPlan(p, s, o).limit);
  expect(r).toEqual({ got: "came", pause: 0, land: null });
  expect(droppedOf(s)).toBe(150);
  expect(olderPlan(p, s, o)).toEqual({ limit: 31 });
  r = await pageOlder(s, io, 31);
  expect(r).toEqual({ got: "came", pause: 0, land: { why: "jump", n: 120 } });
  expect(droppedOf(s)).toBe(119);
  expect(s.turns[0].prompt).toBe("prompt 120");
  // The reach is over: a reader at the newest asks for nothing more.
  expect(olderPlan(p, s, o)).toBe(null);
  // With no room the caller is told which turn, and ends the reach.
  expect(reach(s, 1)).toBe(true);
  expect(olderPlan(p, s, { ...o, room: false })).toEqual({ stop: 1 });
  expect(olderPlan(p, s, { ...o, room: false })).toEqual({ stop: 1 });
  unreach(s);
  expect(olderPlan(p, s, { ...o, room: false })).toBe(null);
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

test("a file the server has not read whole shows its tail with no numbers, then the page with the real ones", async () => {
  // About 300 KiB of turns: the server reads the last 32 KiB first, and its read from the top is held.
  const file = session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` });
  const s = fresh(file);
  const held = heldRead();
  const io = ioOn(file, { server: held.opts });
  try {
    expect(await openAtEnd(s, io)).toBe("tail");
    const shown = s.turns.length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(400);
    expect(s.turns.at(-1).prompt).toBe("prompt 400");
    expect(s.endTail.size).toBeGreaterThan(0);
    expect(s.cursor).toBe(null);
    expect(droppedOf(s)).toBe(0);
    expect(numOf(s, 1)).toBe("…");
    expect(shownNote(s)).toBe(" so far");
    expect(endNote(s, { caps: io.caps })).toMatch(/^Showing the newest \d+ turns while the rest of this session is read/);
    expect(canPage(s, io.caps)).toBe(false);
    expect(letGo(s, io.caps, chat(s))).toBe(0);
    // The server reads on, and the page with the session's own numbers takes the tail's place,
    // asked for after the size of the tail shown.
    held.release();
    let got = "tail";
    for (let i = 0; i < 200 && got !== "page"; i++) {
      got = await openEnd(s, io, WIN_PAGE);
      if (got !== "page") await new Promise((r) => setTimeout(r, 25));
    }
    expect(got).toBe("page");
    expect(io.reqs.at(-1).after).toBeGreaterThan(0);
    expect(s.endTail).toBeUndefined();
    expect(prompts(s)).toEqual(range(351, 400));
    expect(droppedOf(s)).toBe(350);
    expect(numOf(s, 50)).toBe("400");
    // The keys of the panes moved with the turn that was newest: by how many are now before it.
    expect(io.shifts).toEqual(shown === 50 ? [] : [shown - 50]);
    expect(END_AGAIN_MS).toBe(250);
  } finally {
    held.release();
  }
}, 60000);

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

test("a page another pane asked for leaves a reach to the pane that made it", async () => {
  const file = session(700);
  const s = fresh(file);
  const a = chat(s);
  const b = up(s, { topKey: "0:2" });
  const io = ioOn(file, { pane: b });
  await openAtEnd(s, io);
  s.loaded = true;
  expect(reach(s, 640, { why: "jump" }, a)).toBe(true);
  // Pane b's own page holds turn 640: it lands nothing in b, and the reach stays for pane a.
  expect(await pageOlder(s, io, WIN_PAGE)).toEqual({ got: "came", pause: 0, land: null });
  expect(droppedOf(s)).toBe(600);
  expect(winOf(s).floor).toBe(640);
  expect(winOf(s).by).toBe(a);
  // Pane a's own page then lands it, once.
  io.pane = a;
  expect(await pageOlder(s, io, WIN_PAGE)).toEqual({ got: "came", pause: 0, land: { why: "jump", n: 640 } });
  expect(winOf(s).floor).toBe(0);
});

const huge = (k) => `reply ${k} ${"y".repeat(70000)}`;
const textOf = (t) => JSON.stringify(t);

test("a turn too large for one reply is fetched whole, in the newest page and in a page before", async () => {
  // Turns 5 and 55 are over the 64 KiB a reply holds here.
  const file = session(60, { reply: (k) => (k === 5 || k === 55 ? huge(k) : `reply ${k}`) });
  const s = fresh(file);
  const io = ioOn(file, { max: 65536 });
  expect(await openAtEnd(s, io)).toBe("page");
  s.loaded = true;
  expect(prompts(s)).toEqual(range(11, 60));
  expect(io.bigs).toEqual([55]);
  expect(s.turns[44].prompt).toBe("prompt 55");
  expect(s.turns[44].n).toBe(45);
  expect(textOf(s.turns[44])).toContain("y".repeat(70000));
  expect(await loadOlder(s, io, WIN_PAGE)).toBe("came");
  expect(io.bigs).toEqual([55, 5]);
  expect(prompts(s)).toEqual(range(1, 60));
  expect(s.turns[4].n).toBe(5);
  expect(textOf(s.turns[4])).toContain("y".repeat(70000));
  expect(s.turns.map((t) => t.n)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
});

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
