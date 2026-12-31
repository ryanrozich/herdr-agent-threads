// bun test: the Inspector's rows used on when older turns come into the pane (ledgerkeep.js). A page
// of turns gives every turn held a new number. The rows were made again for that, all of them with
// each page, and a session of 3,000 turns showed its newest five for over a minute after Home. The
// session server is the real one, in this process. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentOf, cutHead, droppedOf } from "../mods/agent-threads/budget.js";
import { feedGroup, feedOf, feedReady, isOld } from "../mods/agent-threads/ledgerfeed.js";
import { pageOlder } from "../mods/agent-threads/endwin.js";
import { claudeOn, cleanup, CWD, endServer, ID, idle, paneOn, promptLine, replyLine, waitFor } from "./endwin-harness.js";
import { draw, fakeMachine, H, setup } from "./render-harness.js";

setup();
setDefaultTimeout(60000);
afterEach(cleanup);

// Turn k: a prompt, a shell call (every third one fails), every fifth a subagent, a reply; every
// seventh gets a second message while it runs.
const HOUR = Date.UTC(2026, 10, 1, 9);
const line = (k, ms, uuid, type, message, more = {}) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: new Date(HOUR + 2000 * k + ms).toISOString(), type, message, uuid: `00000000-0000-4000-${uuid}-${String(k).padStart(12, "0")}`, ...more });
const call = (k, ms, uuid, id, name, input) => line(k, ms, uuid, "assistant", { id: `msg_${uuid}_${k}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 7 } });
const answer = (k, ms, uuid, id, text, bad) => line(k, ms, uuid, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, ...(bad ? { is_error: true } : {}) }] });
function sessionOf(n) {
  const lines = [];
  for (let k = 1; k <= n; k++) {
    lines.push(promptLine(k, `prompt ${k}`), call(k, 100, "a001", `toolu_b${k}`, "Bash", { command: `make part${k}` }), answer(k, 200, "a002", `toolu_b${k}`, `out ${k}`, k % 3 === 0));
    if (k % 5 === 0) lines.push(call(k, 300, "a003", `toolu_t${k}`, "Task", { description: `look ${k}`, prompt: "look", subagent_type: "general-purpose" }), answer(k, 400, "a004", `toolu_t${k}`, `seen ${k}`));
    if (k % 7 === 0) lines.push(line(k, 500, "a005", "user", { role: "user", content: `and ${k}` }));
    lines.push(replyLine(k, `reply ${k}`));
  }
  const file = join(mkdtempSync(join(tmpdir(), "threads-keep-")), `${ID}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
// An Inspector on a session of n turns, every turn listed and the newest 50 held.
async function inspector(n) {
  const m = fakeMachine("m1");
  claudeOn(m, sessionOf(n));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  for (let i = 0; i < 40 && !feedReady(s); i++) {
    v.olderCheck(cx);
    await waitFor(() => !feedOf(s).out && idle(v), 5000);
  }
  expect([feedReady(s), droppedOf(s) > 0]).toEqual([true, true]);
  whole(v, cx);
  return { v, cx, s };
}
function whole(v, cx) { for (let i = 0; i < 2000; i++) { draw(v, cx); if (!v.ledgerJob && v.ledgerMemo) break; } return v.ledger(); }
const page = async (v, cx, s, n) => expect((await pageOlder(s, v.endIo(s, cx), n)).got).toBe("came");
// Rows as a reader sees them: with no turn objects, no fields that hold nothing and no marks.
const plain = (rows) => JSON.parse(JSON.stringify(rows, (k, x) => (k === "turn" || k === "steps" || k === "mark" ? undefined : x)));
const mark = (v, s) => { for (const t of s.turns) { const e = v.turnLedger.get(t); if (e) for (const r of [e.out.head, ...e.out.steps]) r.mark = true; } };
const marked = (L) => L.rows.filter((r) => r.mark).length;
const sub = (t) => t.steps.some((x) => x.agent);
const madeAnew = (L) => L.rows.filter((r) => r.kind === "trh" && r.turn && !r.mark).map((r) => r.turn);
function anew(v, cx) {
  Object.assign(v, { ledgerMemo: null, ledgerJob: null, turnLedger: new WeakMap() });
  feedOf(v.current())?.lists.clear();
  return whole(v, cx);
}

test("the rows used on are the rows that would be made anew: after a page, after the next, and with every turn held", async () => {
  const { v, cx, s } = await inspector(330);
  for (const most of [100, 100, 500]) {
    const before = droppedOf(s);
    await page(v, cx, s, most);
    const n = before - droppedOf(s);
    expect(n).toBeGreaterThan(50);
    mark(v, s);
    const L = whole(v, cx);
    expect(L.partial).toBe(false);
    const [rows, totals] = [plain(L.rows), plain(L.totals)];
    // Of the turns held, only those with a subagent that came with this page are made anew.
    expect(madeAnew(L).map((t) => t.n)).toEqual(s.turns.slice(0, n).filter(sub).map((t) => t.n));
    // Each row has the turn it is of.
    for (const r of L.rows) if (!isOld(r.key)) expect([r.turn, r.key.split(":")[r.kind === "trh" ? 1 : 2]]).toEqual([v.findTurn(`0:${r.turn.n}`), String(r.turn.n)]);
    const fresh = anew(v, cx);
    expect(marked(fresh)).toBe(0);
    expect(rows).toEqual(plain(fresh.rows));
    expect(totals).toEqual(plain(fresh.totals));
  }
  expect(droppedOf(s)).toBe(0);
});

test("a turn written since is made anew, and the others beside it are used on", async () => {
  const { v, cx, s } = await inspector(120);
  const t = s.turns.at(-4);
  await page(v, cx, s, 30);
  expect(contentOf(t)).not.toBe(t.v);
  t.v = ++s.version;
  expect(contentOf(t)).toBe(t.v);
  mark(v, s);
  const L = whole(v, cx);
  expect(madeAnew(L).filter((x) => !sub(x) || x === t).map((x) => x.n)).toEqual([t.n]);
  // Another page: it is used on again, under what was made for it.
  await page(v, cx, s, 40);
  mark(v, s);
  expect(whole(v, cx).rows.find((r) => r.kind === "trh" && r.turn === t).mark).toBe(true);
});

test("turns let go take their rows along, and the ones that stay get rows of their own number", async () => {
  const { v, cx, s } = await inspector(120);
  await page(v, cx, s, 70);
  whole(v, cx);
  const want = plain(whole(v, cx).rows);
  const [gone, stays] = [s.turns[0], s.turns.at(-1)];
  const n = stays.n;
  expect(v.turnLedger.has(gone)).toBe(true);
  const k = cutHead(s, 5);
  v.trimmedAll(s, k);
  expect([k > 0, stays.n]).toEqual([true, n - k]);
  expect(v.turnLedger.has(gone)).toBe(false);
  // The turns let go are listed from the server again, the others under their numbers now.
  const rows = plain(whole(v, cx).rows.filter((r) => r.turn));
  expect(rows).toEqual(plain(anew(v, cx).rows.filter((r) => r.turn)));
  expect(rows.map((r) => r.text)).toEqual(want.slice(-rows.length).map((r) => r.text));
});

test("the server's rows are not used on for a turn that may have changed, has a subagent, or is not here", async () => {
  const { s } = await inspector(120);
  const f = feedOf(s);
  const has = (n) => Boolean(feedGroup(s, n));
  // Turns 1 to 6: the fifth has a subagent.
  expect([1, 2, 3, 4, 5, 6].map(has)).toEqual([true, true, true, true, false, true]);
  expect([droppedOf(s) + 1, 0].map(has)).toEqual([false, false]);
  f.redo = 3;
  expect([1, 2, 3, 4].map(has)).toEqual([true, true, false, false]);
  f.redo = 0;
  f.subs.add(2);
  expect([1, 2, 3].map(has)).toEqual([true, false, true]);
});

for (const when of ["before the list is drawn", "before the list is laid out", "once the list is laid out"]) test(`Home goes to the first row when a page of turns comes ${when}, and its heading is not cut`, async () => {
  const { v, cx, s } = await inspector(900);
  const asks = [];
  v.tscroll = { scroll_to_bottom() { asks.push("end"); }, scroll_to_item(j, how) { asks.push([v.ledgerShown.shown[j]?.key, how]); } };
  v.ledgerClick(`tr:0:${s.turns.at(-3).n}:0`, cx);
  draw(v, cx);
  expect(v.ledgerAction("lfirst", cx)).toBe(true);
  // This draw asks for the row, and a layout of the first rows follows it, or none (a draw Herdr stopped).
  if (!when.endsWith("drawn")) {
    H.listWindow = () => (when.startsWith("once") ? { start: 0, end: 20 } : null);
    draw(v, cx);
    H.listWindow = null;
    expect(asks.at(-1)).toEqual(["old:0:1", "center"]);
  }
  // The pages Home asks for come before the first draw, and each draw builds one turn's rows.
  const max = v.buildMax;
  v.buildMax = () => -1;
  let pages = 0;
  while (droppedOf(s)) {
    const before = droppedOf(s);
    v.olderCheck(cx);
    expect(await waitFor(() => droppedOf(s) < before && idle(v))).toBe(true);
    pages++;
    draw(v, cx);
    expect(v.ledgerShown.partial).toBe(true);
    expect(v.tback).toMatchObject({ end: false, key: droppedOf(s) ? "old:0:1" : "0:1" });
  }
  expect(pages).toBeGreaterThan(1);
  v.buildMax = max;
  asks.length = 0;
  v.tlistH = 480;
  whole(v, cx);
  draw(v, cx);
  expect(asks[0]).toEqual(["0:1", "center"]);
  expect(asks.every((a) => a[0] === "0:1")).toBe(true);
  expect(v.tsel).toBe("0:1");
});

test("a row asked for in a draw with no layout is asked for again at the view's middle, and a place that waits for a read stays", async () => {
  const { v, cx, s } = await inspector(120);
  const asks = [];
  v.tscroll = { scroll_to_bottom() { asks.push("end"); }, scroll_to_item(j, how) { asks.push([v.ledgerShown.shown[j]?.key, how]); } };
  v.tlistH = 480;
  v.tsel = v.tscrollTo = "old:0:40";
  H.listWindow = () => null;
  draw(v, cx);
  draw(v, cx);
  expect(asks).toEqual([["old:0:40", "center"], ["old:0:40", "center"]]);
  H.listWindow = null;
  draw(v, cx);
  expect(v.tback).toBe(null);
  // The list built again a turn a draw, with a place kept for a session read again (trajPlace).
  Object.assign(v, { ledgerMemo: null, ledgerJob: null, buildMax: () => -1, tscrollTo: "old:0:2", tback: { end: false, key: "old:0:30", again: s } });
  draw(v, cx);
  expect(v.ledgerShown.partial).toBe(true);
  expect(v.tback).toMatchObject({ key: "old:0:30", again: s });
});
