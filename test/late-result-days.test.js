// bun test: in a session over several days, a tool result that comes late for a turn far back
// reaches that turn's row (mods/agent-threads/latechange.js). The read through the session
// server puts a new copy of the turn in the old one's place, and the row kept the old one: turn 360
// showed as "#10", its place among the turns held. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { draw, fakeMachine, frame, H, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, place, promptLine, replyLine, session, sleep, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { holds } from "../mods/agent-threads/core/held.js";

setup();
afterEach(cleanup);

const DAY = 864e5;
// 400 turns over three days (to 370, to 385, to 400). Turn 360 ran a command with no result yet.
function threeDays() {
  const src = session(400);
  const lines = readFileSync(src, "utf8").trimEnd().split("\n").map((l, i) => {
    const o = JSON.parse(l);
    const n = Math.floor(i / 2) + 1;
    if (o.timestamp) o.timestamp = new Date(Date.parse(o.timestamp) - (n <= 370 ? 2 : n <= 385 ? 1 : 0) * DAY).toISOString();
    return JSON.stringify(o);
  });
  const ask = JSON.parse(lines[718]);
  const say = JSON.parse(lines[719]);
  lines.splice(719, 0, JSON.stringify({ ...say, message: { ...say.message, id: "msg_call", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" } }] } }));
  writeFileSync(src, `${lines.join("\n")}\n`);
  const late = JSON.stringify({ ...ask, timestamp: new Date(Date.UTC(2026, 10, 1, 12)).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "late words", is_error: true }] } });
  return { src, late };
}
// Its reader looks at turn 360, the tenth of the 50 held.
function paint(v, cx) {
  for (let i = 0; i < 12; i++) {
    Object.assign(v, { follow: false, sel: "0:10", topKey: "0:9", toBottom: false, scrollTo: null, bottomShown: false });
    draw(v, cx);
    v.rows();
  }
}
const words = (v, cx) => frame(v, cx).filter((c) => c[0] === "child" || c[0] === "children").flatMap((c) => c.slice(1).flat()).filter((x) => typeof x === "string");

for (const open of [false, true]) {
  test(`a late result far back in a session over several days leaves the turn its number, ${open ? "open" : "closed"}`, async () => {
    const { src, late } = threeDays();
    const file = claudeOn(fakeMachine("m1"), src);
    endServer("m1");
    const { v, cx } = await paneOn("m1/t4");
    const s = v.current();
    expect(droppedOf(s)).toBe(350);
    if (open) v.open.add("0:10");
    paint(v, cx);
    const numbers = () => words(v, cx).filter((x) => /^#(10|360)\b/.test(x)).map((x) => x.split(" ")[0]);
    const was = numbers();
    expect([v.rowBuild.multi, was.length > 0, new Set(was)]).toEqual([true, true, new Set(["#360"])]);
    const { seq } = s.cursor;
    const old = s.turns[9];
    appendFileSync(file, `${late}\n`);
    v.read(cx);
    expect(await waitFor(() => s.cursor.seq !== seq && !v.reading)).toBe(true);
    paint(v, cx);
    expect(s.turns[9] === old).toBe(false);
    expect(numbers()).toEqual(was);
    expect(v.rows().filter((r) => r.turn && !holds(s, r.turn)).map((r) => r.key)).toEqual([]);
  });
}

// A session of n turns, each line as many days back as back(k) says. extra(k): lines between the
// prompt and the reply. reply(line, k): the reply's line, changed, or null for none.
const edit = (line, f) => { const o = JSON.parse(line); f(o); return JSON.stringify(o); };
function made(n, back, { extra = () => [], reply = (l) => l, text = (k) => `reply ${k}` } = {}) {
  const src = session(1);
  const lines = [];
  for (let k = 1; k <= n; k++) {
    for (const l of [promptLine(k, `prompt ${k}`), ...extra(k), reply(replyLine(k, text(k)), k)].filter(Boolean)) lines.push(edit(l, (o) => { o.timestamp = new Date(Date.parse(o.timestamp) - back(k) * DAY).toISOString(); }));
  }
  writeFileSync(src, `${lines.join("\n")}\n`);
  return src;
}
const callOf = (k) => edit(replyLine(k, "x"), (o) => { o.message.id = `call_${k}`; o.message.stop_reason = "tool_use"; o.message.content = [{ type: "tool_use", id: `toolu_${k}`, name: "Bash", input: { command: "ls" } }]; });
const lateFor = (k, n) => edit(promptLine(n, "x"), (o) => { delete o.origin; o.message.content = [{ type: "tool_result", tool_use_id: `toolu_${k}`, content: "late words", is_error: true }]; });
const stale = (v, s) => v.rows().filter((r) => r.turn && !holds(s, r.turn)).map((r) => r.key);
async function whole({ v, cx }) {
  const s = v.current();
  while (droppedOf(s)) { place(v, "0:1", "0:1"); v.olderCheck(cx); await sleep(5); await waitFor(() => idle(v, s)); }
  paint(v, cx);
  return s;
}

test("an old prompt that no reply ever ended does not have the rows after it built again while the newest turn grows", async () => {
  const src = made(160, (k) => (k <= 100 ? 1 : 0), { reply: (l, k) => (k === 30 ? null : k > 30 ? edit(l, (o) => { o.message.stop_reason = null; }) : l) });
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = await whole({ v, cx });
  const old = s.turns[29];
  expect([old.done, v.rowBuild.multi]).toEqual([false, true]);
  let built = 0;
  const { turnRows } = v;
  v.turnRows = function (...a) { built++; return turnRows.apply(this, a); };
  const { seq } = s.cursor;
  appendFileSync(file, `${edit(replyLine(160, "more"), (o) => { o.message.id = "msg_more"; o.message.stop_reason = null; })}\n`);
  v.read(cx);
  expect(await waitFor(() => s.cursor.seq !== seq && !v.reading)).toBe(true);
  draw(v, cx);
  v.rows();
  expect(s.turns[29] === old).toBe(false);
  // The rows from the second day on, turn 101 to 160, as without any old prompt.
  expect(built).toBeLessThanOrEqual(61);
  expect(stale(v, s)).toEqual([]);
});

test("late results that come in several pages, with a draw between them, leave every turn its number", async () => {
  const big = "y".repeat(30000);
  const inIt = (k) => k >= 355 && k <= 366;
  const src = made(400, (k) => (k <= 370 ? 2 : k <= 385 ? 1 : 0), { extra: (k) => (inIt(k) ? [callOf(k)] : []), text: (k) => (inIt(k) ? `reply ${k} ${big}` : `reply ${k}`) });
  const st = {};
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  paint(v, cx);
  st.max = 65536;
  let pages = 0;
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => {
    if (req.op === "turns" && req.next) { pages++; paint(v, cx); }
    return hook(on, req);
  };
  const { seq } = s.cursor;
  appendFileSync(file, `${Array.from({ length: 12 }, (_, i) => lateFor(355 + i, 400)).join("\n")}\n`);
  v.read(cx);
  expect(await waitFor(() => s.cursor.seq !== seq && !v.reading, 8000)).toBe(true);
  paint(v, cx);
  expect(pages).toBeGreaterThan(1);
  expect(stale(v, s)).toEqual([]);
  expect(v.rows().filter((r) => r.kind === "turn").map((r) => Number(v.no(r.turn)))).toEqual(s.turns.map((_, i) => droppedOf(s) + 1 + i));
  expect(droppedOf(s)).toBeLessThan(365);
});

const more = (k) => edit(replyLine(k, "words that came late"), (o) => { o.message.id = "msg_more"; });
// A pane whose build waits with rows made and not sized yet, from about turn ti on: to the newest turn, or
// with cost (ms for each turn made) to where its time ran out. calls: turns that ran a command with no
// result yet. cut: from this turn on, all but the newest were stopped with no reply. known: the build begins
// because the newest turn grew, and the turns before this one still have their rows and sizes.
async function waits({ n = 260, ti = 100, cost = 0, calls = [], cut = n, known = 0 } = {}) {
  const src = made(n, (k) => (k <= 60 ? 1 : 0), { extra: (k) => (calls.includes(k) ? [callOf(k)] : []), reply: (l, k) => (k >= cut && k < n ? edit(promptLine(k, "[Request interrupted by user]"), (o) => { o.timestamp = JSON.parse(l).timestamp; }) : l) });
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = await whole({ v, cx });
  const before = { rows: v.baseRows, ver: v.baseVer ?? 0 };
  // Sizing a row takes 1 ms on this clock, and nothing else takes any but what cost says.
  const real = performance.now;
  let fake = 0;
  const { height, turnRows } = v;
  v.height = function (...x) { fake++; return height.apply(this, x); };
  v.turnRows = function (...x) { fake += cost; return turnRows.apply(this, x); };
  v.buildMax = () => (v.rowJob?.from?.own && v.rowJob.from.ti >= ti ? 10 : -1);
  const step = () => { performance.now = () => fake; try { v.renders++; v.rows(); } finally { performance.now = real; } };
  const kept = v.keptFor().rows;
  for (const [k, e] of kept) if (e.turn.n >= known) kept.delete(k);
  // Read with no build in between.
  const read = async (line) => {
    const { seq } = s.cursor;
    appendFileSync(file, `${line}\n`);
    v.rows = () => v.baseRows;
    v.read(cx);
    expect(await waitFor(() => s.cursor.seq !== seq && !v.reading)).toBe(true);
    delete v.rows;
  };
  if (known) await read(more(n));
  else { v.rowsKey = null; v.rowBuild = null; }
  const wait = () => { for (let i = 0; i < 400 && !v.rowJob?.sizing; i++) step(); };
  wait();
  const job = v.rowJob;
  const upTo = job?.sizing?.out.findLast((r) => r.turn)?.turn.n;
  // Lines that come to the session's file while the build waits. Then: whether it goes on, and with those rows.
  const goesOn = () => [v.jobGoesOn(job), Boolean(job.sizing)];
  const comes = async (line) => { await read(line); return goesOn(); };
  // The build's end, and the draws it asks for after it: its rows are the turns as they are now, each once.
  const end = () => {
    for (let i = 0, done = 0; i < 400 && done < 2; i++) { step(); done = v.rowJob ? 0 : done + 1; }
    expect([v.rowJob, stale(v, s), v.rows().filter((r) => r.kind === "turn").map((r) => r.turn.n)]).toEqual([null, [], s.turns.map((t) => t.n)]);
  };
  return { v, upTo, comes, goesOn, wait, end, before };
}
test("a build that waits to size its rows builds them again after a late result among them, once", async () => {
  const { upTo, comes, goesOn, wait, end } = await waits({ ti: 70, cost: 0.1, calls: [90] });
  expect(upTo).toBeGreaterThan(150);
  expect(upTo).toBeLessThan(259);
  // The newest turn grows: that is no reason to build them again.
  expect(await comes(more(260))).toEqual([true, true]);
  expect(await comes(lateFor(90, 260))).toEqual([true, false]);
  wait();
  expect(goesOn()).toEqual([true, true]);
  end();
});

test("rows built again after a late result are not said to be the ones of the build before", async () => {
  const { v, upTo, comes, end, before } = await waits({ n: 460, cut: 290, known: 345, calls: [285] });
  // The build took that turn's row for unchanged before it waited.
  expect([upTo, v.rowJob.same > before.rows.findIndex((r) => r.turn?.n === 285)]).toEqual([460, true]);
  expect(await comes(lateFor(285, 460))).toEqual([true, false]);
  end();
  const same = v.rowsSince(before.rows, before.ver)?.K ?? 0;
  expect(before.rows.slice(0, same).findIndex((r, i) => r.turn && r !== v.baseRows[i])).toBe(-1);
});
