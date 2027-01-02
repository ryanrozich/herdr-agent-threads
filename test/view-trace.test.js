// What moved the Chat's view (viewtrace.js): the last moves are kept in memory, and one line goes to
// the log when the view goes many turns away with no jump the reader asked for and no wheel of theirs.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { draw, H, openAt, scripted, settleList, setup, simList } from "./render-harness.js";

setup();
let viewMoves;
const print = console.log;
let said = [];
beforeEach(() => { said = []; console.log = (x) => { if (String(x).includes("by itself")) said.push(x); else print(x); }; });
afterEach(() => { console.log = print; H.listWindow = null; });

const turn = (i) => {
  const ts = new Date(Date.UTC(2026, 10, 1, 9) + i * 1000).toISOString();
  return [{ k: "p", o: "human", t: `Prompt ${i}: check order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the order is fine.` }, { k: "d", ts }];
};
// A settled chat of 300 turns, its reader gone to turn 41 by its number.
async function chat() {
  const { v, cx } = await scripted(Array.from({ length: 300 }, (_, i) => turn(i)).flat());
  v.debug = false;
  v.probeDue = () => [];
  v.width = 560; v.rootH = 700; v.listH = 600;
  ({ viewMoves } = await import("../mods/agent-threads/viewtrace.js"));
  const sim = simList(v);
  openAt(v, cx, sim, 562);
  for (const n of ["#4", "#41"]) { v.command(`search:${n}`, cx); settleList(v, cx, sim); }
  v.command("escape", cx);
  settleList(v, cx, sim);
  expect(top(v)).toBeGreaterThan(30);
  expect(top(v)).toBeLessThan(42);
  return { v, cx, sim };
}
const top = (v) => Number(v.viewAt.turn);
const whos = (v) => viewMoves(v).map((m) => m.who);
// The landing's time is over, as it is for a reader who has read on.
const later = (v) => { v.viewTrace.jump = null; };
// The rows above get `px` more height and nothing keeps the place: what stayPut is there to prevent.
const push = (v, px) => { v.stayDue = () => false; v.setPad(px); };

test("a jump to turn 4 and on to 41 is kept as two jumps, and the log has no line", async () => {
  const { v } = await chat();
  expect(viewMoves(v).filter((m) => m.who === "jump" && m.to !== "300").map((m) => [m.to, m.own])).toEqual(expect.arrayContaining([["4", false], ["41", false]]));
  expect(viewMoves(v).findLast((m) => m.to === "41").at).toMatch(/^\d+@-?\d+$/);
  expect(said).toEqual([]);
});

test("rows above that push the view far away leave one line, with the cause and the jumps before it", async () => {
  const { v, cx } = await chat();
  later(v);
  push(v, 20000);
  draw(v, cx);
  expect(top(v)).toBe(1);
  expect(said.length).toBe(1);
  expect(said[0]).toMatch(/^agent-threads: the view went from turn \d+ to 1 by itself \(rows, -\d+ px, wheel 0 px\); /);
  expect(said[0]).toMatch(/jump to 4 .*jump to 41 .*rows \d+@-?\d+>1@-?\d+$/);
  // Numbers and the trace's own words only: nothing of the session.
  for (const own of ["Prompt", "Reply", "order", ".jsonl", v.current().id, v.current().file]) expect([own, said[0].includes(own)]).toEqual([own, false]);
});

test("the same under the first turn of the wheel: the wheel's own px do not explain it", async () => {
  const { v, cx, sim } = await chat();
  sim.wheel(-120);
  push(v, 20000);
  draw(v, cx);
  expect(said.length).toBe(1);
  // What moved it beside the wheel is told, not the wheel.
  expect(said[0]).toMatch(/\(rows, -\d+ px, wheel 120 px\)/);
});

test("under the wheel, a scroll the pane asks for and a move of the offset alone are told apart from the rows", async () => {
  for (const [who, move] of [["pane", (v) => v.ownAsk(v.rowIndex("0:4"), "top")], ["bar", (_v, sim) => { sim.off = 700; }]]) {
    said = [];
    const { v, cx, sim } = await chat();
    later(v);
    sim.wheel(-120);
    move(v, sim);
    draw(v, cx);
    expect([who, said.length]).toEqual([who, 1]);
    expect(said[0]).toContain(`by itself (${who}, -`);
    expect(said[0]).toMatch(/wheel 120 px\)/);
  }
});

test("a jump that lands after the reader's wheel, with none asked for since, is told as one", async () => {
  const { v, cx, sim } = await chat();
  sim.wheel(-120);
  draw(v, cx);
  v.scrollTo = { key: "0:4", how: "center" };
  settleList(v, cx, sim);
  expect(top(v)).toBeLessThan(6);
  expect(said.length).toBe(1);
  expect(said[0]).toMatch(/by itself \(jump, .*jump not asked for to 4 /);
});

test("so is the pane's own scroll to the row at its top, when that names a turn far away", async () => {
  const { v, cx, sim } = await chat();
  later(v);
  v.scrollTo = { key: "0:4", how: "top", own: true };
  settleList(v, cx, sim);
  expect(said.length).toBe(1);
  expect(said[0]).toContain("jump not asked for to 4 ");
});

test("the reader's own moves leave no line: a long wheel, one that ends at the top, the list's bar, a jump after the wheel, the end", async () => {
  const { v, cx, sim } = await chat();
  later(v);
  for (const dy of [-6000, 3000, 90000]) { sim.wheel(dy); draw(v, cx); }
  expect(top(v)).toBe(1);
  sim.off = 9000;
  draw(v, cx);
  expect(whos(v).at(-1)).toBe("bar");
  sim.wheel(-120);
  draw(v, cx);
  v.command("search:#200", cx);
  settleList(v, cx, sim);
  v.command("escape", cx);
  v.action("latest", cx);
  settleList(v, cx, sim);
  expect(top(v)).toBeGreaterThan(280);
  expect(said).toEqual([]);
});

test("one line a minute at most, and 50 moves kept", async () => {
  const { v, cx, sim } = await chat();
  for (let k = 0; k < 60; k++) {
    later(v);
    v.scrollTo = { key: k % 2 ? "0:4" : "0:200", how: "top", own: true };
    settleList(v, cx, sim);
  }
  expect(said.length).toBe(1);
  expect(viewMoves(v).length).toBe(50);
  expect(viewMoves(v).findLast((m) => m.who === "jump").to).toBe("4");
  v.viewTrace.saidAt -= 60000;
  later(v);
  v.scrollTo = { key: "0:200", how: "top", own: true };
  settleList(v, cx, sim);
  expect(said.length).toBe(2);
});

test("a list that stays where it is adds nothing, and two wheels far apart are two moves", async () => {
  const { v, cx, sim } = await chat();
  later(v);
  const n = v.viewTrace.n;
  for (let k = 0; k < 5; k++) draw(v, cx);
  expect(v.viewTrace.n).toBe(n);
  for (let k = 0; k < 3; k++) { sim.wheel(-120); draw(v, cx); }
  expect(v.viewTrace.n).toBe(n + 1);
  v.viewTrace.ring[(n % 50) * 8] -= 1000;
  sim.wheel(-120);
  draw(v, cx);
  expect(v.viewTrace.n).toBe(n + 2);
});

test("a turn of the second session is told with its session, and one whose number is not known yet as ?", async () => {
  for (const [tail, from] of [[false, /from turn 1\/\d\d to 1\/4 by itself/], [true, /from turn \? to \? by itself/]]) {
    said = [];
    const { v, cx, s } = await scripted(Array.from({ length: 100 }, (_, i) => turn(i)).flat());
    const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
    const two = newSession("00000000-0000-4000-8000-00000000000b", `${s.file}b`);
    for (const e of Array.from({ length: 100 }, (_, i) => turn(200 + i)).flat()) apply(two, e);
    two.loaded = true;
    two.endTail = tail;
    v.sessions = [s, two];
    Object.assign(v, { debug: false, width: 560, rootH: 700, listH: 600, probeDue: () => [] });
    const sim = simList(v);
    openAt(v, cx, sim, 562);
    later(v);
    sim.wheel(200);
    draw(v, cx);
    v.pinningUntil = 0;
    v.ownAsk(v.rowIndex("1:4"), "top");
    draw(v, cx);
    expect(said.length).toBe(1);
    expect(said[0]).toMatch(from);
    expect(said[0]).not.toContain("NaN");
  }
});

test("the place held against the next layout goes by the turn's new number when turns come in or go above", async () => {
  const { v } = await chat();
  const [, n] = v.viewAt.key.split(":").map(Number);
  v.shiftKeys(0, 5);
  expect(v.viewAt.key).toBe(`0:${n - 5}`);
});

test("a session read again from its start is a new list: the place before is let go", async () => {
  const { v } = await chat();
  expect(v.viewAt).not.toBe(null);
  v.restart(v.current());
  expect([v.stay, v.viewAt]).toEqual([null, null]);
});

// The sums alone, on a pane of two sessions of 50 turns, each row 100 px, its list 600 px high.
async function bare() {
  const { viewJump, viewMoves: moves, viewNoted, viewWheel } = await import("../mods/agent-threads/viewtrace.js");
  viewMoves = moves;
  const row = (si, n) => ({ key: `${si}:${n}`, si, turn: { n } });
  const all = [0, 1].flatMap((si) => Array.from({ length: 50 }, (_, k) => row(si, k + 1)));
  const p = {
    listH: 600, rows: all, sessions: [{ file: "a" }, { file: "b" }], no: (x) => String(x.n), askN: 0, outlined: () => false,
    rowIndex: (k) => p.rows.findIndex((r) => r.key === k),
    findTurn: (k) => all.find((r) => r.key === k)?.turn,
    slotPre: (slots) => { const pre = [0]; for (const h of slots) pre.push(pre.at(-1) + h); return pre; },
  };
  // A layout at off px, whose row 0 is taller by lift for this one layout.
  const at = (off, { lift = 0, grow = 0, q = "" } = {}) => {
    const slots = p.rows.map((_, k) => 100 + (k ? 0 : lift + grow));
    const pre = p.slotPre(slots);
    const k = pre.findLastIndex((y) => y <= off);
    p.stay = { head: p.rows[k].key, headY: pre[k] - (k ? lift : 0) - off, off, q };
    p.viewAt = viewNoted(p, p.rows, slots);
  };
  // One with no turn in it.
  const none = () => { p.stay = null; p.viewAt = viewNoted(p, p.rows, p.rows.map(() => 100)); };
  return { p, at, all, none, viewJump, viewWheel };
}

test("how far is far: more than the view's height and ten turns or more", async () => {
  for (const [to, lines] of [[3100, 0], [3000, 1]]) {
    said = [];
    const { p, at } = await bare();
    at(4000); p.askN++; at(to);
    expect([to, said.length]).toEqual([to, lines]);
  }
  // Ten turns away, but all of them on screen.
  said = [];
  const { p, at } = await bare();
  p.listH = 1200;
  at(4000); p.askN++; at(3000);
  expect(said).toEqual([]);
  // And a list that has no height yet, as a pane just opened: nothing is on screen to move.
  p.listH = 0;
  p.askN++; at(1000);
  expect(said).toEqual([]);
});

test("over the edge of two sessions, the numbers may be near: the px count", async () => {
  const { p, at } = await bare();
  at(5800); p.askN++; at(700);
  expect(said[0]).toContain("from turn 1/9 to 8 by itself (pane, -5100 px");
});

test("a row that is gone is told as gone; another search or another session is a new list", async () => {
  const gone = await bare();
  gone.at(4000); gone.p.rows = gone.all.slice(0, 20); gone.at(0);
  expect(said[0]).toContain("(rows, its row is gone, wheel 0 px)");
  said = [];
  const other = await bare();
  other.at(4000); other.p.askN++; other.at(0, { q: "x" });
  other.p.sessions[0] = { file: "c" }; other.at(4000, { q: "x" });
  expect(said).toEqual([]);
});

test("the px row 0 has for one layout are no move, and neither is the end followed", async () => {
  const { p, at } = await bare();
  at(4000);
  const n = p.viewTrace.n;
  at(4000, { lift: 2000 });
  expect([p.viewTrace.n, said]).toEqual([n, []]);
  p.follow = true; p.askN++; at(9400);
  expect([viewMoves(p).at(-1).who, said]).toEqual(["end", []]);
});

test("a landing explains the draws to the one that shows its turn, however late, and then those that keep it in view", async () => {
  // A slow draw: two seconds on, its row not shown yet (main.js landDue).
  const slow = await bare();
  slow.at(4000); slow.viewJump(slow.p, { key: "0:4" });
  slow.p.landDue = {}; slow.p.viewTrace.jump.t -= 2000; slow.p.askN++;
  slow.at(300);
  expect([viewMoves(slow.p).at(-1).who, viewMoves(slow.p).at(-1).at, said]).toEqual(["jump", "4@0", []]);
  // Shown: rows above that grow at once after it are no part of it, and the jump keeps its place.
  const done = await bare();
  done.at(4000); done.viewJump(done.p, { key: "0:31" }); done.p.askN++; done.at(3000);
  expect(said).toEqual([]);
  done.at(3000, { grow: 2000 });
  expect(said.length).toBe(1);
  expect(said[0]).toMatch(/from turn 31 to 11 by itself \(rows, -2000 px, wheel 0 px\).*jump to 31 41@0>31@0; 0\.0s rows 31@0>11@0$/);
  // Its last ask puts the turn lower in the view: still the jump, for as long as such asks come.
  for (const [ms, who] of [[0, "jump"], [700, "pane"]]) {
    said = [];
    const c = await bare();
    c.at(4000); c.viewJump(c.p, { key: "0:31" }); c.p.askN++; c.at(3000);
    c.p.viewTrace.jump.t -= ms; c.p.askN++; c.at(2500);
    expect([ms, viewMoves(c.p).at(-1).who, said]).toEqual([ms, who, []]);
  }
});

test("a jump under way when the wheel turns explains a layout right after it, and none long after it", async () => {
  for (const [landDue, ms, lines] of [[{}, 0, 0], [{}, 700, 1], [null, 0, 1]]) {
    said = [];
    const c = await bare();
    c.at(4000); c.viewJump(c.p, { key: "0:4" });
    Object.assign(c.p, { landDue, wheelN: 1, readerMoves: 1, askN: 1 });
    c.p.viewTrace.jump.t -= ms;
    c.at(300);
    expect([landDue, ms, said.length]).toEqual([landDue, ms, lines]);
  }
});

test("a landing whose turn was never shown explains nothing once a newer scroll ended it, or long after it", async () => {
  for (const [landN, ms, who] of [[7, 2000, "jump"], [8, 2000, "pane"], [7, 10000, "pane"]]) {
    said = [];
    const c = await bare();
    c.at(4000); c.viewJump(c.p, { key: "0:4" });
    Object.assign(c.p, { landDue: { landN: 7 }, landN, askN: 1 });
    c.p.viewTrace.jump.t -= ms;
    c.at(1500);
    expect([landN, ms, viewMoves(c.p).at(-1).who, said.length]).toEqual([landN, ms, who, who === "jump" ? 0 : 1]);
  }
});

test("the row kept at the top is no jump of the reader's, and a jump to a turn with no number yet says nothing wrong", async () => {
  const kept = await bare();
  kept.at(4000); kept.viewJump(kept.p, { key: "0:4", keep: true }); kept.p.askN++; kept.at(300);
  expect(said.length).toBe(1);
  expect(said[0]).toContain("jump not asked for to 4 ");
  said = [];
  const tail = await bare();
  tail.p.no = () => "…";
  tail.at(4000); tail.viewJump(tail.p, { key: "0:4" }); tail.p.askN++; tail.at(300);
  expect(said).toEqual([]);
});

test("a layout with no turn in it, between two places, hides no move, and the wheel's px count over it", async () => {
  const thrown = await bare();
  thrown.at(4000); thrown.p.askN++; thrown.none(); thrown.at(300);
  expect(said.length).toBe(1);
  expect(said[0]).toContain("from turn 41 to 4 by itself (pane, -3700 px");
  said = [];
  const wheeled = await bare();
  const { viewWheel } = wheeled;
  wheeled.at(4000); viewWheel(wheeled.p, -3700); wheeled.none(); wheeled.at(300);
  expect([viewMoves(wheeled.p).at(-1).who, said]).toEqual(["wheel", []]);
  // The pins are another list: coming back from them is no move.
  const pins = await bare();
  pins.at(4000); pins.p.askN++; pins.p.view = "pinned"; pins.none(); pins.p.view = null; pins.at(300);
  expect(said).toEqual([]);
});
