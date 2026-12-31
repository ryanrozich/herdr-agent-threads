// bun test: a prompt left with no reply is answered by a later turn when that turn ends, after
// turns in between that have their own replies. Its row says so at once, though a long session
// of more than one day keeps the rows above a saved place (keptFrom). Everything here is made up;
// the rows are the pane's own, on the render harness.
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { draw, itemWords, pane, settleRows, setup, state } from "./render-harness.js";

setup();

const ID = "00000000-0000-4000-8000-0000000000f7";
const at = (day, s) => new Date(Date.UTC(2026, 10, day, 9, 0, s)).toISOString();
const prompt = (t, day, s) => ({ k: "p", o: "human", t, ts: at(day, s) });
const reply = (t, day, s) => ({ k: "t", a: 1, t, ts: at(day, s) });
const end = (day, s) => ({ k: "d", ms: 1000, ts: at(day, s) });
// n turns, each with a prompt and a reply, numbered from first.
const answered = (n, day, first = 1) => Array.from({ length: n }, (_, i) => [prompt(`Prompt ${first + i}.`, day, i), reply(`Reply ${first + i}.`, day, i), end(day, i)]).flat();
// Turn A with no reply, turn B with its own, and turn C still running.
const abc = (dayA, dayB) => [
  prompt("Turn A: the alpha question.", dayA, 2000),
  prompt("Turn B: the beta question.", dayB, 2001), reply("Beta answered.", dayB, 2002),
  prompt("Turn C: the gamma question.", dayB, 2003),
];
const ends = (day) => [reply("The widget is fixed.", day, 2004), end(day, 2005)];

// A Chat whose one session holds these events, its rows all built.
async function chat(events) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-late-")), `${ID}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ parentUuid: null, isSidechain: false, type: "user", origin: { kind: "human" }, message: { role: "user", content: "Hello" }, uuid: "00000000-0000-4000-9000-000000000001", timestamp: at(1, 0) })}\n`);
  const { v, cx } = await pane(file);
  const s = newSession(ID, file);
  for (const e of events) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  v.sel = null;
  v.rowsKey = null;
  state.terminals[0].status = "working";
  settleRows(v, cx);
  v.sel = null;
  const add = (...more) => { for (const e of more) apply(s, e); settleRows(v, cx); v.sel = null; };
  return { v, cx, s, add };
}
const words = (v, r) => itemWords(v, r).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" | ");
const row = (v, n) => words(v, v.rows().find((r) => r.kind === "turn" && r.turn.n === n));
const all = (v) => v.rows().map((r) => [r.key, r.kind, words(v, r)]);

test("a prompt left with no reply shows its answer once a later turn on a new day answers it", async () => {
  const before = [...answered(300, 1), ...abc(1, 4)];
  const { v, add } = await chat(before);
  expect(row(v, 301)).toContain("| No reply");
  add(...ends(4));
  expect(row(v, 301)).toContain("Answered together with #303");
  const rows = all(v);
  const fresh = await chat([...before, ...ends(4)]);
  expect(rows).toEqual(all(fresh.v));
});

// Turn B is at a place saved every 100 turns: the second day starts at turn 1001.
test("a prompt left with no reply shows its answer in a long session with no new day", async () => {
  const { v, add } = await chat([...answered(1000, 1), ...answered(999, 2, 1001), ...abc(2, 2)]);
  expect(v.rowBuild.marks.some((m) => m.ti === 2000)).toBe(true);
  expect(row(v, 2000)).toContain("| No reply");
  add(...ends(2));
  expect(row(v, 2000)).toContain("Answered together with #2002");
});

test("a rows build stopped between slices starts over when a turn it built as open is answered", async () => {
  const { v, cx, s } = await chat([...answered(2, 1), ...abc(1, 4)]);
  // One turn a slice.
  v.buildMax = () => -1;
  v.rowsKey = null;
  for (let k = 0; k < 20 && !(v.rowJob?.from?.ti >= 3); k++) { draw(v, cx); cx.flush(0); }
  expect(v.rowJob.from.ti).toBeGreaterThanOrEqual(3);
  for (const e of ends(4)) apply(s, e);
  settleRows(v, cx);
  v.sel = null;
  expect(row(v, 3)).toContain("Answered together with #5");
});

// A Chat stopped between two slices of a build, past turn A (turn 3), which is still open.
async function stopped() {
  const c = await chat([...answered(2, 1), ...abc(1, 4)]);
  // One turn a slice.
  c.v.buildMax = () => -1;
  c.v.rowsKey = null;
  for (let k = 0; k < 20 && !(c.v.rowJob?.from?.ti >= 3); k++) { draw(c.v, c.cx); c.cx.flush(0); }
  expect(c.v.rowJob.from.ti).toBeGreaterThanOrEqual(3);
  return c;
}

test("a sliced build goes on while an old prompt stays open and the newest turn gains calls", async () => {
  const { v, s } = await stopped();
  const job = v.rowJob;
  apply(s, { k: "u", n: "Bash", id: "call-1", ts: at(4, 2004) });
  expect(s.turns[2].done).toBe(false);
  expect(v.jobGoesOn(job)).toBe(true);
});

test("a sliced build does not go on once the old prompt it built as open is answered", async () => {
  const { v, s } = await stopped();
  const job = v.rowJob;
  for (const e of ends(4)) apply(s, e);
  expect(s.turns[2].answeredBy).toBe(5);
  expect(v.jobGoesOn(job)).toBe(false);
});

// The slice that built turn A ends before the last turn, and waits a draw to size its rows: what
// came in that time was in no row, and nothing built turn A again.
test("a prompt left with no reply shows its answer when that comes while the rows of a slice in the middle wait to be sized", async () => {
  const { v, cx, s } = await chat([...answered(40, 1), prompt("Turn A: the alpha question.", 1, 2000), ...answered(110, 1, 42).filter((e) => e.k !== "d"), prompt("Turn C: the gamma question.", 1, 2003)]);
  v.dropKept();
  v.rowsKey = null;
  v.rowBuild = null;
  // One turn a slice, up to before turn A.
  v.buildMax = () => -1;
  for (let k = 0; k < 60 && !(v.rowJob?.from?.own && v.rowJob.from.ti >= 10 && !v.rowJob.sizing); k++) { draw(v, cx); cx.flush(0); }
  expect(v.rowJob.from.ti).toBeLessThan(40);
  // Then one of about 100 turns, the last of which takes the time that is left.
  v.buildMax = () => 200;
  const { turnRows } = v;
  let n = 0;
  v.turnRows = function (...a) {
    if (++n === 100) { const t = performance.now(); while (performance.now() - t < 220); }
    return turnRows.apply(this, a);
  };
  draw(v, cx);
  v.turnRows = turnRows;
  const upTo = v.rowJob.sizing.info.resume.ti;
  expect([upTo > 41, upTo < 151]).toEqual([true, true]);
  for (const e of ends(1)) apply(s, e);
  expect(s.turns[40].answeredBy).toBe(152);
  v.buildMax = () => 1000;
  settleRows(v, cx);
  expect(row(v, 41)).toContain("Answered together with #152");
});
