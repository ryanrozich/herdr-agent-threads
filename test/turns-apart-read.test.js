// bun test: what reads a session's turns also works for one held beside the run (core/held.js),
// from before the turns held: its stable id, a change to it that a read brings, the turn it was
// answered in, and a trim that lets only it go. The real session server answers, on a fake machine.
// No pane puts a turn there yet, so the tests do. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fakeMachine, H, rec, setup, theme } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, session, waitFor } from "./endwin-harness.js";
import { countsBefore, cutHead, dropApart, droppedOf, idsBefore, measure, openTail, putApart, sessionBytes, takeApart } from "../mods/agent-threads/budget.js";
import { apartOf, turnBy } from "../mods/agent-threads/core/held.js";
import { idFits, turnId, turnIds } from "../mods/agent-threads/core/ids.js";
import { matchPlace, searchTexts } from "../mods/agent-threads/core/turns.js";

setup();
afterEach(cleanup);

const PROMPT = Date.UTC(2026, 10, 1, 9, 0, 0);
// A pane on a session of 400 turns that holds the newest 50, and turn 40 beside them, as its server
// has it. Turn 40 ran a command whose output is not there yet; late() writes it, as an error.
async function withTurn40(st = {}, texts = {}) {
  const src = session(400, texts);
  const lines = readFileSync(src, "utf8").trimEnd().split("\n");
  const ask = JSON.parse(lines[78]);
  const say = JSON.parse(lines[79]);
  lines.splice(79, 0, JSON.stringify({ ...say, message: { ...say.message, id: "msg_call", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" } }] } }));
  writeFileSync(src, `${lines.join("\n")}\n`);
  const file = claudeOn(fakeMachine("m1"), src);
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  expect([s.turns.length, droppedOf(s)]).toEqual([50, 350]);
  const t = await v.endIo(s, cx).big(40);
  expect([t.n, t.prompt, t.ts > PROMPT]).toEqual([40, "prompt 40", true]);
  const id = turnId([t], t);
  measure(s);
  expect(putApart(s, t, id)).toBe(true);
  const late = async () => {
    const was = s.cursor.seq;
    appendFileSync(file, `${JSON.stringify({ ...ask, timestamp: new Date(PROMPT + 900000).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "late words", is_error: true }] } })}\n`);
    v.read(cx);
    expect(await waitFor(() => s.cursor.seq !== was && !v.reading)).toBe(true);
  };
  return { v, cx, s, t, id, late, held: () => turnBy(s.turns, 40 - droppedOf(s)) };
}

test("a change to a turn beside the run comes with the pane's read", async () => {
  const { s, t, id, late, held } = await withTurn40();
  const was = JSON.stringify(t.steps);
  await late();
  const now = held();
  expect(now).not.toBe(t);
  expect([now.n, now.prompt, JSON.stringify(now.steps) === was]).toEqual([-310, "prompt 40", false]);
  expect(now.v).toBeGreaterThan(0);
  // It is found under the same id, and weighed as it is now.
  expect(turnIds(s.turns, [id], idsBefore(s)).get(id)).toBe(now);
  expect([s.turns.length, s.turns[0].prompt, apartOf(s.turns).size]).toEqual([50, "prompt 351", 1]);
});

test("a change to a large turn beside the run comes too, in its pieces", async () => {
  const st = { max: 65536 };
  const { t, late, held } = await withTurn40(st, { reply: (k) => (k === 40 ? "words ".repeat(20000) : `reply ${k}`) });
  const asked = st.reqs.filter((r) => r.op === "turn").length;
  await late();
  expect(held()).not.toBe(t);
  expect(held().prompt).toBe("prompt 40");
  expect(st.reqs.filter((r) => r.op === "turn").length).toBeGreaterThan(asked);
});

test("a change to a turn that is not held brings nothing in", async () => {
  const { s, v, cx, late, held } = await withTurn40();
  dropApart(s);
  await late();
  expect([held(), apartOf(s.turns), s.turns.length]).toEqual([undefined, null, 50]);
  expect(v.sessions.includes(s) && Boolean(cx)).toBe(true);
});

const turn = (n, more = {}) => ({ n, v: 1, ts: PROMPT + n * 1000, prompt: `prompt ${n}`, sender: { kind: "you" }, steps: [], after: [], errors: [], tools: 0, ...more });
// Turns from to 150 of a session, numbered from 1.
function open(from, make = turn) {
  const s = { id: "i", file: "/tmp/made-up.jsonl", srv: true, loaded: true, version: 1, calls: new Map(), agents: new Map(), agentIds: new Map(), open: [], settled: 0, turns: [] };
  for (let n = from; n <= 150; n++) s.turns.push({ ...make(n), n: n - from + 1 });
  openTail(s, from - 1);
  measure(s);
  return s;
}

test("a turn with another prompt under the same number is another turn: the one held goes", () => {
  const s = open(101);
  const a = turn(40);
  const id = turnId([a], a);
  putApart(s, a, id);
  expect(takeApart(s, turn(40, { latest: "more" }))).toBe(true);
  expect(turnBy(s.turns, -60).latest).toBe("more");
  expect(takeApart(s, turn(40, { prompt: "other words" }))).toBe(true);
  expect(apartOf(s.turns)).toBe(null);
  expect(takeApart(s, turn(40))).toBe(false);
  // One of the run is not its to take.
  expect(takeApart(s, turn(120))).toBe(false);
  expect([idFits(id, a), idFits(id, turn(41)), idFits(`${id}0`, a)]).toEqual([true, false, true]);
});

test("equal prompts in one second keep their own ids when some of them stay beside the run", () => {
  const twin = (n) => (n >= 20 && n <= 24 ? turn(n, { ts: PROMPT, prompt: "again" }) : turn(n));
  const s = open(1, twin);
  const ids = new Map(s.turns.map((t) => [t, turnId(s.turns, t)]));
  const [b, d] = [s.turns[20], s.turns[22]];
  cutHead(s, 23, new Set([b, d]));
  expect(countsBefore(s)).toBeTruthy();
  for (const t of [b, d, s.turns[0], s.turns[1]]) expect(turnId(s.turns, t, idsBefore(s))).toBe(ids.get(t));
  const all = turnIds(s.turns, [ids.get(b), ids.get(d), ids.get(s.turns[0])], idsBefore(s));
  for (const t of [b, d, s.turns[0]]) expect(all.get(ids.get(t))).toBe(t);
});

test("a turn answered in turn number 0 is answered there", async () => {
  const { v } = await withTurn40();
  const s = open(101);
  v.sessions.push(s);
  const [q, by] = [turn(99, { answeredIn: 100, errors: ["cut off"] }), turn(100, { after: ["needle here"], latest: "needle here", latestParts: ["needle here"], agent: { name: "helper" } })];
  putApart(s, q);
  putApart(s, by);
  expect(q.answeredIn).toBe(0);
  expect(matchPlace(s.turns, q, "needle")).toBe("answer");
  expect(searchTexts(s.turns, q)).toContain("needle here");
  expect(v.failed(q)).toBe(false);
  expect(v.noReplyText(q)).toStartWith("Answered in #100.");
  v.prefs = { ...v.prefs, agentTurns: false };
  expect(v.borrowedFrom(q)).toBe(by);
  v.goToAnswer(q);
  expect(v.sel).toBe("1:0");
  const both = turn(98, { answeredBy: 100 });
  putApart(s, both);
  expect(v.noReplyText(both)).toContain("answered this together with #100");
});

test("a trim that lets only a turn beside the run go drops its keys in the panes", async () => {
  const { v, s } = await withTurn40();
  measure(s);
  v.sel = "0:-310";
  v.open.add("0:-310").add("0:20");
  const all = sessionBytes(s, 4);
  expect(v.trimTo(s, all, 4)).toBe(false);
  expect(v.sel).toBe("0:-310");
  expect(v.trimTo(s, all - 1, 4)).toBe(true);
  expect([apartOf(s.turns), s.turns.length, v.sel, [...v.open]]).toEqual([null, 50, null, ["0:20"]]);
});

test("the terminal stays for a turn beside the run: one between may have the same prompt", async () => {
  const { v, cx } = await withTurn40();
  const lines = Array.from({ length: 200 }, (_, i) => (i === 60 ? "> prompt 40" : i === 100 ? "> prompt 370" : `  out line ${i}`));
  H.termRows = (_t, from, count) => ({ total: lines.length, rows: lines.slice(from, from + Math.min(count, 128)).map((l) => ({ cells: [...l.padEnd(80, " ")].map((ch) => ({ text: ch === " " ? "" : ch, wide: false })), wrapped: false })) });
  H.state.panes[0].scroll = { total: lines.length, offset: lines.length - 40, len: 40, from_bottom: 0 };
  Object.assign(v, { jumpSliceMs: 1e9, jumpMaxMs: 1e9 });
  // One of the run is found in the same terminal.
  v.showTurn("0:20", null, "Focused", cx);
  expect(v.lastJump).toMatchObject({ turn: 20, result: "shown", row: 100 });
  v.showTurn("0:-310", null, "Focused", cx);
  expect(v.lastJump).toMatchObject({ turn: -310, result: "unsure" });
  expect(v.toast.text).toEndWith("#40 cannot be told from a later prompt");
});

test("the pane's own readers of a key and of a link take a number below 1", async () => {
  const { v, cx, s } = await withTurn40();
  expect([v.turnOfRow("0:-310"), v.turnOfRow("tr:0:-310:2"), v.turnOfRow("note")]).toEqual(["0:-310", "0:-310", null]);
  const id = v.turnIdAt("0:-310");
  expect([id, v.keyOfId("0:1", id)]).toEqual([turnId([turnBy(s.turns, -310)], turnBy(s.turns, -310)), "0:-310"]);
  // Two people wrote in the session: a turn of either names its writer.
  s.turns[3].by = "one";
  turnBy(s.turns, -310).by = "two";
  expect(v.mixedAgents(turnBy(s.turns, -310))).toBe(true);
  // The row of a turn answered together with number 0 says so, and a click on that line goes there.
  const q = turn(349, { answeredBy: 350 });
  putApart(s, turn(350, { after: ["Both done."], latest: "Both done.", latestParts: ["Both done."] }));
  putApart(s, q);
  expect(q.answeredBy).toBe(0);
  const shape = v.shape(q);
  expect(JSON.stringify(shape)).toContain("Answered together with #350");
  v.sel = "0:20";
  v.click("nr:0:-1", cx);
  expect(v.sel).toBe("0:0");
});

test("each line that names the turn with the answer names number 0 too", async () => {
  const { v } = await withTurn40();
  v.prefs = { ...v.prefs, agentTurns: true };
  const s = v.current();
  const by = turn(350, { after: ["Done here."], latest: "Done here.", latestParts: ["Done here."] });
  putApart(s, by);
  const cut = turn(348, { answeredIn: 350, errors: ["The connection was lost"] });
  const both = turn(349, { answeredBy: 350 });
  putApart(s, cut);
  putApart(s, both);
  expect([cut.answeredIn, both.answeredBy]).toEqual([0, 0]);
  // Its row, its row in the Pinned view, and that it did not fail: the answer came.
  expect(JSON.stringify(v.shape(cut))).toContain("Answered in #350");
  expect(JSON.stringify(v.pinShape(cut))).toContain("Answered in #350");
  expect(v.failed(cut)).toBe(false);
  expect(v.workText(both)).toBe("Answered with #350");
  // It goes to the row with the answer, which is not opened for it.
  v.goToAnswer(cut);
  expect([v.sel, v.open.has("0:0"), v.scrollTo?.how]).toEqual(["0:0", false, "center"]);
  // The line of an open turn with no reply is a link.
  const line = (t) => {
    H.rec = [];
    v.item(theme, { kind: "noreply", key: "nr:0:-1", turnKey: "0:-1", si: 0, turn: t }, false, 30);
    const calls = rec;
    H.rec = null;
    return calls.some((e) => e[0] === "cursor_pointer");
  };
  expect([line(both), line({ ...both, answeredBy: null })]).toEqual([true, false]);
  // A search that found it in the answer looks again once the answer changed.
  expect(v.hitOf(s, both, "elsewhere")).toBe(false);
  Object.assign(by, { after: ["It is elsewhere."], latest: "It is elsewhere.", latestParts: ["It is elsewhere."], v: by.v + 1 });
  expect(Boolean(v.hitOf(s, both, "elsewhere"))).toBe(true);
});

test("text copied from an open turn beside the run is that turn's", async () => {
  const { v } = await withTurn40();
  v.replySelectable = () => true;
  v.sel = "0:-310";
  let clip = "";
  const cx = { read_from_clipboard: () => clip };
  v.notePress(cx);
  clip = "prompt 40";
  expect(v.copiedPart(cx)).toEqual({ key: "0:-310", text: "prompt 40" });
});

test("every trim of a session goes through trimTo, which also moves the panes when no number moved", () => {
  const code = readFileSync(new URL("../mods/agent-threads/hold.js", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  expect(code.match(/\btrim\(/g)).toHaveLength(1);
});
