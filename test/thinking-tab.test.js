// bun test: the Inspector detail's Thinking tab in the pane, on the render harness
// (test/render-harness.js): where it shows, that it reads the session only when it is picked,
// what it draws, and the four tab names in a narrow detail. Made-up transcript lines only.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { frame, scripted, setup } from "./render-harness.js";
import { words } from "./thinking-words.js";
import { newSession, apply, parseChunk, nextChunk } from "../mods/agent-threads/core/turns.js";
import { callView } from "../mods/agent-threads/detail.js";

setup();

const root = join(import.meta.dir, "..");
const extractor = join(root, "mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-think-tab-"));
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const user = (s, text) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: text } });
const said = (s, id, content, stop = "tool_use") => ({ type: "assistant", timestamp: at(s), sessionId: "s", message: { id, role: "assistant", model: "model-a", content, stop_reason: stop } });
const result = (s, id) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
const think = (text) => ({ type: "thinking", thinking: text });
const withheld = () => ({ type: "redacted_thinking", data: "xxxx" });
const text = (t) => ({ type: "text", text: t });
const use = (id, name) => ({ type: "tool_use", id, name, input: { command: "ls" } });
const A = Array.from({ length: 25 }, (_, i) => `first block, line ${i + 1}`).join("\n");
const B = Array.from({ length: 15 }, (_, i) => `second block, line ${i + 1}`).join("\n");
const LINES = [
  user(0, "First"), said(1, "m0", [think("An earlier turn's thought."), text("Done one.")], "end_turn"),
  user(100, "Second"),
  said(101, "m1", [think(A), think(B), text("Looking."), use("t1", "Read")]), result(102, "t1"),
  said(103, "m2", [think("Straight to a command."), use("t2", "Bash")]), result(104, "t2"),
  said(107, "m4", [withheld(), withheld(), withheld(), text("A note."), use("t4", "Bash")]), result(108, "t4"),
  said(109, "m5", [think("Before the answer."), text("All done.")], "end_turn"),
];
function write(file, lines) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`); return file; }
const FILE = write(join(dir, "claude.jsonl"), LINES);
// The session as the pane reads it (no thinking kept), by the real extractor.
function plain(file, harness = "claude") {
  const s = newSession("00000000-0000-4000-8000-00000000000a", file);
  const base = 1 << 20;
  let chunk = base;
  for (let g = 0; g < 1000 && chunk; g++) {
    const r = parseChunk(execFileSync("sh", [extractor, file, String(s.offset), String(chunk), harness], { encoding: "utf8" }));
    s.size = r.size;
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    chunk = nextChunk(s, r.used, chunk, base);
  }
  s.loaded = true;
  return s;
}
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom", 1213, true, "bottom"]];
async function pane([, w, trajPane, dock] = PLACES[1], s = plain(FILE)) {
  const { v, cx } = await scripted([]);
  v.sessions = [s];
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = trajPane;
  v.trajDock = dock;
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  frame(v, cx);
  const rows = (n = 2) => v.ledgerRows().filter((r) => r.kind === "tr" && r.turn.n === n);
  const sel = (r) => { v.tsel = r.key; return frame(v, cx); };
  // The 120 ms timer, with the tab settled, then the read it started, to its end.
  const read = async () => {
    if (v.twant) v.twant.at -= 1000;
    cx.everies.find((x) => x.ms === 120).fn(cx);
    for (let k = 0; k < 1000 && v.thinkEntry()?.busy; k++) await Bun.sleep(5);
    return frame(v, cx);
  };
  // A call's detail as read, so that its tabs draw.
  const call = (r) => {
    sel(r);
    const e = { st: "ok", input: "ls", whole: "ls", wholeLen: 2, out: "ok", lines: 1, err: false };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    return frame(v, cx);
  };
  return { v, cx, rows, sel, read, call };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));
const tabs = (c) => (has(c, "th-traj-tabs") ? words(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))) : null);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
const scrollId = (c) => c.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll")).map((e) => e[1]);

test("a text's Thinking tab shows the thinking that came before it, in order, in every place, and scrolls apart from Message", async () => {
  for (const p of PLACES) {
    const { v, cx, rows, sel, read } = await pane(p);
    const row = rows().find((r) => r.text === "Looking.");
    let c = sel(row);
    expect([p[0], tabs(c), scrollId(c)]).toEqual([p[0], ["Message", "Thinking"], scrollId(c)]);
    const message = scrollId(c);
    press(c, "th-traj-tab-thinking", cx);
    c = frame(v, cx);
    // Until the read lands the tab says it is reading.
    expect([p[0], body(c)[0]]).toEqual([p[0], "Reading…"]);
    c = await read();
    expect([p[0], body(c)[0]]).toEqual([p[0], `${A}\n\n${B}`]);
    expect([p[0], body(c)[0].split("\n").filter(Boolean).length, has(c, "th-traj-think-note")]).toEqual([p[0], 40, false]);
    expect([p[0], scrollId(c)]).toEqual([p[0], [`th-traj-detail-scroll:${row.key}:thinking`]]);
    expect(scrollId(c)).not.toEqual(message);
    expect(v.trajReport().tabs).toMatchObject({ kind: "model", tab: "thinking", thinking: { st: "ok", busy: false } });
  }
});

test("a call the model made straight after thinking has Summary, Input, Output, Timing and Thinking, and at 300 px Output leaves out its count", async () => {
  // [place, whether the detail is 300 px wide]: so on the right, the pane's width under the list.
  for (const [p, narrow] of [[PLACES[1], true], [PLACES[2], true], [["under", 339, false, "right"], false], [["under", 340, false, "right"], false], [PLACES[3], false]]) {
    const { v, cx, rows, read, call } = await pane(p);
    const bash = rows().find((r) => r.tool === "Bash");
    let c = call(bash);
    expect([p[0], p[1], tabs(c).slice(0, 5)]).toEqual([p[0], p[1], ["Summary", "Input", narrow ? "Output" : "Output 1", "Timing", "Thinking"]]);
    press(c, "th-traj-tab-thinking", cx);
    frame(v, cx);
    c = await read();
    expect([p[0], body(c)[0]]).toEqual([p[0], "Straight to a command."]);
    // Thinking has nothing to open in the viewer, so no buttons.
    expect([p[0], has(c, "th-traj-detail-buttons"), has(c, "th-traj-detail-view")]).toEqual([p[0], false, false]);
  }
});

test("a step with no thinking to show says why, and the setting that helps is copied with one press", async () => {
  for (const p of PLACES) {
    // No thinking in the turn has text: the setting is offered.
    const file = write(join(dir, "held.jsonl"), [user(0, "First"), said(1, "m0", [think(""), text("Looking."), use("t1", "Read")]), result(2, "t1"), said(3, "m1", [text("Done.")], "end_turn")]);
    const { v, cx, rows, sel, read } = await pane(p, plain(file));
    v.dtabs = { model: "thinking" };
    sel(rows(1).find((r) => r.text === "Looking."));
    let c = await read();
    expect([p[0], body(c)[0], has(c, "th-traj-think-empty-fix"), has(c, "th-traj-think-note")]).toEqual([p[0], "Claude Code saved no readable thinking", true, false]);
    let put = null;
    cx.write_to_clipboard = (x) => { put = x; };
    press(c, "th-traj-think-empty-copy", cx);
    expect([put, v.copied?.id]).toEqual(['"showThinkingSummaries": true', "think-setting"]);
    // The reply had no thinking at all: no setting.
    sel(rows(1).find((r) => r.lk === "reply"));
    c = await read();
    expect([p[0], body(c)[0], has(c, "th-traj-think-empty-fix")]).toEqual([p[0], "No thinking before this step", false]);
  }
});

test("a step whose summary is missing in a turn that has others is told apart, and a call after a text has no Thinking tab", async () => {
  const { v, rows, sel, read, call } = await pane();
  v.dtabs = { model: "thinking" };
  sel(rows().find((r) => r.text === "A note."));
  let c = await read();
  expect([body(c)[0], has(c, "th-traj-think-empty-fix"), has(c, "th-traj-think-text")]).toEqual(["No summary for this step", false, false]);
  // The Read came straight after its step's text, so what the model thought there is the
  // text's: the call has no Thinking tab, and a pick of it made on another call shows Summary.
  v.dtab = "thinking";
  c = call(rows().find((x) => x.tool === "Read"));
  expect([tabs(c), v.twant, v.trajReport().tabs.tab]).toEqual([["Summary", "Input", "Output 1", "Timing"], null, "summary"]);
});

test("no thinking is read until the tab is picked, one read serves every row of the turn, and another turn is read on its own", async () => {
  const { v, cx, rows, sel, read } = await pane();
  // Ten selections with Message and Output shown: nothing is read.
  for (let k = 0; k < 10; k++) { sel(rows()[k % rows().length]); await read(); }
  expect([v.thinkReads ?? 0, v.twant, v.dthink ?? null]).toEqual([0, null, null]);
  v.dtabs = { model: "thinking" };
  sel(rows().find((r) => r.text === "Looking."));
  // Not settled yet: the timer reads nothing for a tab shown a moment ago.
  cx.everies.find((x) => x.ms === 120).fn(cx);
  expect(v.thinkReads ?? 0).toBe(0);
  await read();
  const once = v.thinkReads;
  // One look for the turn's own line, then one chunk from there (the turn is the second).
  expect([v.thinkSeeks, once]).toEqual([1, 1]);
  expect(once).toBeGreaterThan(0);
  // The reply of the same turn: the read already has it.
  let c = sel(rows().find((r) => r.lk === "reply"));
  expect(body(c)[0]).toBe("Before the answer.");
  await read();
  expect(v.thinkReads).toBe(once);
  // The first turn's reply: its own read.
  c = sel(rows(1).find((r) => r.lk === "reply"));
  expect(body(c)[0]).toBe("Reading…");
  c = await read();
  expect([body(c)[0], v.thinkReads > once]).toEqual(["An earlier turn's thought.", true]);
});

test("a running turn is read again only when it has a new step and five seconds have gone by, and a read that never answers is given up", async () => {
  // The second turn has not ended: a call with no result yet.
  const file = write(join(dir, "running.jsonl"), [user(0, "First"), said(1, "m0", [think("Early."), text("Done one.")], "end_turn"), user(100, "Second"), said(101, "m1", [think("Now."), text("Looking."), use("t1", "Read")])]);
  const { v, cx, rows, sel, read } = await pane(PLACES[1], plain(file));
  const turn = v.sessions[0].turns[1];
  expect(Boolean(turn.done)).toBe(false);
  v.dtabs = { model: "thinking" };
  sel(rows().find((r) => r.text === "Looking."));
  const c = await read();
  expect(body(c)[0]).toBe("Now.");
  const once = v.thinkReads;
  // The session moves five times with nothing new in the turn: nothing is read.
  for (let k = 0; k < 5; k++) { v.sessions[0].version = (v.sessions[0].version ?? 0) + 1; await read(); }
  expect(v.thinkReads).toBe(once);
  // A new step in the turn, straight away: not yet.
  turn.steps.at(-1).count++;
  await read();
  expect(v.thinkReads).toBe(once);
  // Five seconds on: one more read, and what was shown stayed meanwhile.
  v.dthink.at -= 6000;
  cx.everies.find((x) => x.ms === 120).fn(cx);
  expect([v.dthink.st, Boolean(v.dthink.busy), body(frame(v, cx))[0]]).toEqual(["ok", true, "Now."]);
  await read();
  expect(v.thinkReads).toBeGreaterThan(once);
  const twice = v.thinkReads;
  await read();
  expect(v.thinkReads).toBe(twice);
  // A read marked running for over a minute is lost: the next tick reads again.
  v.dthink = { ...v.dthink, busy: 999, busyAt: Date.now() - 61000 };
  await read();
  expect([v.thinkReads > twice, Boolean(v.dthink.busy)]).toEqual([true, false]);
  // Out of the Inspector, what was read is let go.
  v.leaveTraj?.();
  v.traj = false;
  cx.everies.find((x) => x.ms === 120).fn(cx);
  expect(v.dthink).toBe(null);
});

test("a read that failed says so with Retry, which reads again, and a session that starts over lets go of what was read", async () => {
  const { v, cx, rows, sel, read } = await pane();
  v.dtabs = { model: "thinking" };
  sel(rows().find((r) => r.text === "Looking."));
  const real = v.thinkRun;
  v.thinkRun = async () => { throw new Error("no reader"); };
  let c = await read();
  expect([body(c).slice(0, 2), has(c, "th-traj-think-retry")]).toEqual([["Couldn't read the thinking from the session", "Retry"], true]);
  // The turn has ended, so nothing reads it again on its own.
  const failed = v.thinkReads ?? 0;
  await read();
  expect([v.dthink.st, v.thinkReads ?? 0]).toEqual(["err", failed]);
  v.thinkRun = real;
  press(c, "th-traj-think-retry", cx);
  expect(v.dthink).toBe(null);
  c = await read();
  expect([body(c)[0].startsWith("first block, line 1"), has(c, "th-traj-think-retry")]).toEqual([true, false]);
  // The transcript starts over (replaced, or cut): the thinking read from the old one goes.
  v.restartView(v.sessions[0]);
  expect(v.dthink).toBe(null);
  expect(body(frame(v, cx))[0]).toBe("Reading…");
  // And with another tab shown, so that no turn's thinking is wanted: read, then Message, then the restart.
  c = await read();
  expect(body(c)[0].startsWith("first block, line 1")).toBe(true);
  v.dtabs = { model: "message" };
  frame(v, cx);
  expect([v.twant, v.dthink?.st]).toEqual([null, "ok"]);
  v.restartView(v.sessions[0]);
  expect(v.dthink).toBe(null);
});

test("of two turns with the same time and prompt, each shows its own thinking: neither is read from the first line with that time", async () => {
  const file = write(join(dir, "twins.jsonl"), [user(0, "First"), said(1, "m0", [think("Early."), text("Done one.")], "end_turn"),
    user(100, "Again"), said(101, "m1", [think("The first of two."), text("One.")], "end_turn"),
    user(100, "Again"), said(102, "m2", [think("The second of two."), text("Two.")], "end_turn")]);
  const { v, rows, sel, read } = await pane(PLACES[1], plain(file));
  v.dtabs = { model: "thinking" };
  const before = v.thinkSeeks ?? 0;
  sel(rows(3).find((r) => r.text === "Two."));
  expect(body(await read())[0]).toBe("The second of two.");
  sel(rows(2).find((r) => r.text === "One."));
  expect(body(await read())[0]).toBe("The first of two.");
  expect(v.thinkSeeks ?? 0).toBe(before);
  // A turn with a time of its own is still read from its line.
  sel(rows(1).find((r) => r.text === "Done one."));
  expect(body(await read())[0]).toBe("Early.");
  expect(v.thinkSeeks ?? 0).toBe(before + 1);
  // The first of the two let go by the pane (a trim), so it cannot see that the other has a twin.
  const s = v.sessions[0];
  const gone = s.turns[1];
  const other = { ts: gone.ts, prompt: gone.prompt };
  Object.assign(gone, { ts: gone.ts - 1, prompt: "Not held" });
  v.dthink = null;
  sel(rows(3).find((r) => r.text === "Two."));
  expect(body(await read())[0]).toBe("The second of two.");
  expect(v.thinkSeeks ?? 0).toBe(before + 2);
  Object.assign(gone, other);
});

test("a transcript written again with another prompt at the same time and number shows the new turn's thinking", async () => {
  const lines = (prompt, thought) => [user(0, prompt), said(1, "m0", [think(thought), text("Done.")], "end_turn")];
  const file = write(join(dir, "again.jsonl"), lines("One prompt", "The old thought."));
  const { v, cx, rows, sel, read } = await pane(PLACES[1], plain(file));
  v.dtabs = { model: "thinking" };
  sel(rows(1).find((r) => r.text === "Done."));
  expect(body(await read())[0]).toBe("The old thought.");
  write(file, lines("Another prompt", "The new thought."));
  v.sessions = [plain(file)];
  sel(rows(1).find((r) => r.text === "Done."));
  expect(body(frame(v, cx))[0]).toBe("Reading…");
  expect(body(await read())[0]).toBe("The new thought.");
});

test("a session whose thinking is not read has the tab, which says why at once and reads nothing: Cursor and Antigravity", async () => {
  // Each agent's own place for a chat, with a made-up id.
  const id = "00000000-0000-4000-8000-0000000000c5";
  for (const [file, title] of [
    [join(dir, "agent-transcripts", id, `${id}.jsonl`), "Cursor does not keep thinking apart"],
    [join(dir, "brain", id, ".system_generated/logs/transcript_full.jsonl"), "Antigravity's thinking is not read yet"],
  ]) {
    write(file, [{ role: "user", message: { content: [{ type: "text", text: "Hi" }] } }]);
    const s = newSession(id, file);
    for (const e of [{ k: "p", o: "human", t: "Go" }, { k: "t", t: "Reading." }, { k: "u", n: "Read" }, { k: "t", t: "Done." }, { k: "d", ms: 0 }]) apply(s, e);
    s.loaded = true;
    const { v, rows, sel, read } = await pane(PLACES[1], s);
    v.dtabs = { model: "thinking" };
    const texts = rows(1).filter((x) => x.lk === "text" || x.lk === "reply");
    expect(texts.length).toBe(2);
    for (const r of texts) {
      const c = sel(r);
      expect([r.lk, tabs(c), body(c)[0], has(c, "th-traj-think-empty-fix"), v.twant]).toEqual([r.lk, ["Message", "Thinking"], title, false, null]);
    }
    expect(body(await read())[0]).toBe(title);
    expect([v.thinkReads ?? 0, v.thinkSeeks ?? 0]).toEqual([0, 0]);
  }
});

test("a long thinking shows its first 24,000 characters, says so, and Show more shows four times as many", async () => {
  const long = Array.from({ length: 3000 }, (_, i) => `thought ${String(i).padStart(4, "0")} of the long one`).join("\n");
  const file = write(join(dir, "long.jsonl"), [user(0, "Go"), said(1, "m1", [think(long), text("Done.")], "end_turn")]);
  const { v, cx, rows, sel, read } = await pane(PLACES[1], plain(file));
  v.dtabs = { model: "thinking" };
  sel(rows(1).find((r) => r.lk === "reply"));
  let c = await read();
  expect(long.length).toBeGreaterThan(24000);
  // The cut is at a line (thinkmd.js thinkCut), and every line before it is there, a few more at each draw.
  const lines = (c) => body(c)[0].split("\n").filter(Boolean);
  const [, more] = body(c);
  const shown = Number(/^Showing the first ([\d,]+) of /.exec(more)[1].replace(",", ""));
  expect(24000 - shown).toBeLessThan(40);
  for (let k = 0; k < 100 && v.dthinkN.job; k++) c = frame(v, cx);
  expect(body(c).slice(1, 3)).toEqual([`Showing the first ${shown.toLocaleString("en-US")} of ${long.length.toLocaleString("en-US")} characters`, "Show more"]);
  expect(lines(c).join("\n")).toBe(long.slice(0, shown));
  press(c, "th-traj-think-all", cx);
  do c = frame(v, cx); while (v.dthinkN.job);
  expect([lines(c).join("\n") === long, has(c, "th-traj-think-more")]).toEqual([true, false]);
});
