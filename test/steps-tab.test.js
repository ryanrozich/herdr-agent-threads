// bun test: the Inspector detail's Steps tab in the pane, on the render harness
// (test/render-harness.js): where it shows, what it draws, that it reads the subagent's
// transcript only when picked, a running subagent's new step, and a transcript that is gone.
// Made-up transcript lines only (test/steps-lines.js).
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frame, scripted, setup } from "./render-harness.js";
import { newSession, apply, parseChunk, nextChunk } from "../mods/agent-threads/core/turns.js";
import { callView } from "../mods/agent-threads/detail.js";
import { writeSession, subPath, subLines } from "./steps-lines.js";

setup();

const root = join(import.meta.dir, "..");
const extractor = join(root, "mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-steps-tab-"));
// The session as the pane reads it, by the real extractor.
function plain(file) {
  const s = newSession("00000000-0000-4000-8000-00000000000a", file);
  const base = 1 << 20;
  let chunk = base;
  for (let g = 0; g < 1000 && chunk; g++) {
    const r = parseChunk(execFileSync("sh", [extractor, file, String(s.offset), String(chunk), "claude"], { encoding: "utf8" }));
    s.size = r.size;
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    chunk = nextChunk(s, r.used, chunk, base);
  }
  s.loaded = true;
  return s;
}
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom", 1213, true, "bottom"]];
// working: the pane follows a live terminal whose agent is at work, so the newest turn is
// running by the running rule (core/ledger.js turnRunning).
async function pane([, w, trajPane, dock], file, { working = false } = {}) {
  const { v, cx } = await scripted([]);
  v.sessions = [plain(file)];
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  if (working) {
    v.res = { ...v.res, kind: "found", guess: false, ended: null };
    v.status = () => "working";
  }
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = trajPane;
  v.trajDock = dock;
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  frame(v, cx);
  const rows = () => v.ledgerRows().filter((r) => r.kind === "tr");
  // A call's detail as read, so that its tabs draw.
  const call = (r) => {
    v.tsel = r.key;
    frame(v, cx);
    const e = { st: "ok", input: "x", whole: "x", wholeLen: 1, out: "ok", lines: 1, err: false };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    return frame(v, cx);
  };
  // The 120 ms timer, with the tab settled and a running subagent's wait over, then the read
  // it started, to its end.
  const read = async () => {
    if (v.swant) v.swant.at -= 2000;
    if (v.dsteps?.at) v.dsteps.at -= 2000;
    if (v.dsteps?.from) v.dsteps.from -= 2000;
    cx.everies.find((x) => x.ms === 120).fn(cx);
    for (let k = 0; k < 1000 && v.stepsEntry()?.busy; k++) await Bun.sleep(5);
    return frame(v, cx);
  };
  const agent = () => rows().find((r) => r.sub);
  return { v, cx, rows, call, read, agent };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));
const tabs = (c) => (has(c, "th-traj-tabs") ? words(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))) : null);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
// One drawn step: its own words, and the colours set on it.
const step = (c, i) => { const part = c.slice(idx(c, `th-traj-step-${i}`), idx(c, `th-traj-step-${i + 1}`) < 0 ? undefined : idx(c, `th-traj-step-${i + 1}`)); return { words: words(part).slice(0, part.some((e) => e[0] === "child" && e[1] === "Reply") ? 2 : 3), inks: part.filter((e) => e[0] === "text_color" || e[0] === "bg").map((e) => e[1]) }; };

test("a subagent's call has a Steps tab after Output, in every place, that lists what the subagent did under one line of its totals", async () => {
  const file = writeSession(dir, "fifteen");
  for (const p of PLACES) {
    const { v, cx, call, read, agent } = await pane(p, file);
    let c = call(agent());
    // The call follows a text, so it has no Thinking tab.
    expect([p[0], tabs(c).slice(0, 5)]).toEqual([p[0], ["Summary", "Input", tabs(c)[2], "Steps", "Timing"]]);
    press(c, "th-traj-tab-steps", cx);
    c = frame(v, cx);
    expect([p[0], body(c)[0]]).toEqual([p[0], "Reading…"]);
    c = await read();
    const b = body(c);
    expect([p[0], b[0]]).toEqual([p[0], "15 steps, 12 calls · 1 failed · 12.3k tok · 4m 10s"]);
    // Oldest first: the first text, then the first call with its name, its first words and its time.
    expect([p[0], b.slice(1, 6)]).toEqual([p[0], ["Text", "Reading the module.", "Read", "src/calendar/part1.ts", "2.0s"]]);
    expect([p[0], c.filter((e) => e[0] === "id" && /^th-traj-step-\d+$/.test(e[1])).length]).toEqual([p[0], 15]);
    expect([p[0], step(c, 14).words]).toEqual([p[0], ["Reply", "The range math is sound."]]);
    // A sheet of its own: no Copy or viewer buttons, and a scroll area of the row's and the tab's.
    expect([p[0], has(c, "th-traj-detail-buttons"), has(c, "th-traj-detail-view"), has(c, `th-traj-detail-scroll:${agent().key}:steps`)]).toEqual([p[0], false, false, true]);
    expect(v.trajReport().tabs).toMatchObject({ kind: "call", tab: "steps", steps: { st: "ok", total: 15, shown: 15, missing: false, live: false } });
  }
});

test("the failed call's line has the failed colour, as a failed call has in the Inspector's list, and the others do not", async () => {
  const { v, call, read, agent } = await pane(PLACES[1], writeSession(dir, "seventh"));
  v.dtab = "steps";
  call(agent());
  const c = await read();
  // The seventh call is the ninth step (two texts come before it).
  const bad = step(c, 8);
  const ok = step(c, 7);
  const blocked = v.theme?.().blocked ?? null;
  expect(bad.words).toEqual(["Read", "src/calendar/part7.ts", "failed · 2.0s"]);
  expect(new Set(bad.inks).size).toBe(1);
  expect(ok.inks.includes(bad.inks[0])).toBe(false);
  if (blocked) expect(bad.inks[0]).toBe(blocked);
});

test("no subagent transcript is read until Steps is picked, and a call that started no subagent has no Steps tab", async () => {
  const file = writeSession(dir, "lazy");
  const { v, cx, rows, call, read, agent } = await pane(PLACES[1], file);
  for (let k = 0; k < 6; k++) { call(agent()); await read(); }
  expect([v.stepsReads ?? 0, v.swant, v.dsteps ?? null]).toEqual([0, null, null]);
  v.dtab = "steps";
  call(agent());
  await read();
  expect(v.stepsReads).toBeGreaterThan(0);
  // No other row has a Steps tab.
  for (const r of rows().filter((x) => !x.sub)) {
    v.tsel = r.key;
    expect([r.lk, (tabs(frame(v, cx)) ?? []).includes("Steps"), v.swant]).toEqual([r.lk, false, null]);
  }
  // With another row shown nothing more is read; the one list kept (200 short lines at most)
  // is there when the reader comes back.
  const reads = v.stepsReads;
  for (let k = 0; k < 4; k++) cx.everies.find((x) => x.ms === 120).fn(cx);
  expect([v.stepsReads - reads, v.stepsBusy()]).toEqual([0, false]);
});

test("a subagent in the foreground whose call has no result yet is not named by the session: the tab says so, and reads nothing", async () => {
  const { v, call, read, agent } = await pane(PLACES[1], writeSession(dir, "unnamed", { session: { done: false, named: false }, sub: null }));
  v.dtab = "steps";
  call(agent());
  const c = await read();
  expect([body(c)[0], has(c, "th-traj-step-0"), v.stepsReads ?? 0, v.stepsBusy()]).toEqual(["The session names this subagent's transcript once its call has a result", false, 0, false]);
});

test("a running subagent shows its steps so far, and a new one once it is written, read on from where the last read ended", async () => {
  const file = writeSession(dir, "running", { session: { done: false }, sub: { calls: 5, failed: [], open: true } });
  const { v, call, read, agent } = await pane(PLACES[1], file, { working: true });
  v.dtab = "steps";
  call(agent());
  let c = await read();
  const count = (x) => x.filter((e) => e[0] === "id" && /^th-traj-step-\d+$/.test(e[1])).length;
  // Two texts and five calls, the last still running.
  expect([count(c), body(c)[0], v.trajReport().tabs.steps.live]).toEqual([7, "7 steps, 5 calls · no failures", true]);
  expect(step(c, 6).words).toEqual(["Read", "src/calendar/part5.ts", "running"]);
  const reads = v.stepsReads;
  // The fifth call's result and a sixth call are written.
  appendFileSync(subPath(file), `${subLines({ calls: 6, failed: [], open: true }).slice(-2).map((l) => JSON.stringify(l)).join("\n")}\n`);
  c = await read();
  expect([count(c), body(c)[0], v.stepsReads - reads]).toEqual([8, "8 steps, 6 calls · no failures", 1]);
  expect([step(c, 6).words, step(c, 7).words]).toEqual([["Read", "src/calendar/part5.ts", "2.0s"], ["Bash", "bun test part6", "running"]]);
});

test("in a session nothing is at work in, a subagent last seen running is read once and its open call has no result", async () => {
  const file = writeSession(dir, "dead", { session: { done: false }, sub: { calls: 5, failed: [], open: true } });
  const { v, cx, call, read, agent } = await pane(PLACES[1], file);
  v.dtab = "steps";
  call(agent());
  const c = await read();
  expect([body(c)[0], step(c, 6).words, v.trajReport().tabs.steps.live]).toEqual(["7 steps, 5 calls · no failures", ["Read", "src/calendar/part5.ts", "no result"], false]);
  const reads = v.stepsReads;
  for (let k = 0; k < 4; k++) { v.dsteps.at -= 20000; v.swant.at -= 20000; cx.everies.find((x) => x.ms === 120).fn(cx); }
  expect([v.stepsReads - reads, v.stepsBusy()]).toEqual([0, false]);
});

test("a read that fails says so, is not tried again while the tab stays, and is tried again when the reader comes back to it", async () => {
  const { v, cx, rows, call, read, agent } = await pane(PLACES[1], writeSession(dir, "fails"));
  const run = v.stepsRun.bind(v);
  let tries = 0;
  v.stepsRun = async () => { tries++; throw new Error("no such machine"); };
  v.dtab = "steps";
  call(agent());
  let c = await read();
  expect([body(c)[0], tries]).toEqual(["Couldn't read the subagent's transcript", 1]);
  for (let k = 0; k < 4; k++) { v.dsteps.at -= 20000; v.swant.at -= 20000; cx.everies.find((x) => x.ms === 120).fn(cx); }
  expect([tries, v.stepsBusy()]).toEqual([1, false]);
  // Another row, then back: one more try, which works now.
  v.stepsRun = run;
  v.tsel = rows().find((r) => !r.sub).key;
  frame(v, cx);
  call(agent());
  c = await read();
  expect(body(c)[0]).toBe("15 steps, 12 calls · 1 failed · 12.3k tok · 4m 10s");
});

test("a read that began before the reader came back to the tab is read again, however late it ended", async () => {
  const { v, cx, call, read, agent } = await pane(PLACES[1], writeSession(dir, "late"));
  v.dtab = "steps";
  call(agent());
  await read();
  const once = v.stepsReads;
  // The read ended after the tab was come back to, but began before it: what was written in between is not in it.
  v.swant.at = Date.now() - 1000;
  v.dsteps = { ...v.dsteps, from: v.swant.at - 500, at: v.swant.at + 500 };
  expect([v.stepsDue(), v.stepsBusy()]).toEqual([true, true]);
  cx.everies.find((x) => x.ms === 120).fn(cx);
  for (let k = 0; k < 1000 && v.stepsEntry()?.busy; k++) await Bun.sleep(5);
  expect(v.stepsReads).toBeGreaterThan(once);
  // One that began after it is the tab's own: nothing more is read.
  expect([v.dsteps.from >= v.swant.at, v.stepsDue(), v.stepsBusy()]).toEqual([true, false, false]);
});

test("a session that came from a session server, whose subagent records are copies, or one with a newer call for it, still names its subagent's transcript", async () => {
  const file = writeSession(dir, "copied");
  const { v, call, read, agent } = await pane(PLACES[1], file);
  // As the wire form leaves them: the record under the subagent's id is no longer the same
  // object as the one under the call's id.
  const s = v.sessions[0];
  s.agentIds = new Map([...s.agentIds].map(([k, a]) => [k, { ...a }]));
  expect([...s.agentIds.values()].some((a) => [...s.agents.values()].includes(a))).toBe(false);
  v.dtab = "steps";
  call(agent());
  const c = await read();
  expect([body(c)[0], v.trajReport().tabs.steps.file]).toEqual(["15 steps, 12 calls · 1 failed · 12.3k tok · 4m 10s", subPath(file)]);
  // The subagent's id has its newest call's record: this row's call was an earlier one.
  s.agentIds = new Map([...s.agentIds].map(([k, a]) => [k, { ...a, id: "toolu_newer" }]));
  expect(v.stepsWant(agent()).file).toBe(subPath(file));
});

test("a long run says how many of its steps are shown, and a transcript that is not on disk says so", async () => {
  const long = await pane(PLACES[1], writeSession(dir, "long", { sub: { calls: 897, failed: [] } }));
  long.v.dtab = "steps";
  long.call(long.agent());
  let c = await long.read();
  expect(body(c).slice(0, 2)).toEqual(["900 steps, 897 calls · no failures · 12.3k tok · 4m 10s", "Showing 200 of 900 steps"]);
  expect(c.filter((e) => e[0] === "id" && /^th-traj-step-\d+$/.test(e[1])).length).toBe(200);
  const gone = await pane(PLACES[1], writeSession(dir, "gone", { sub: null }));
  gone.v.dtab = "steps";
  gone.call(gone.agent());
  c = await gone.read();
  expect([body(c)[0], has(c, "th-traj-step-0"), gone.v.trajReport().tabs.steps.missing]).toEqual(["This subagent's transcript is not on disk", false, true]);
});

test("with six tabs in a 300 px detail Thinking is in the menu; wider all are drawn, closer and smaller until they fit as the others are", async () => {
  // A subagent's call with no text before it has Thinking too: six tabs.
  const { write, at } = await import("./steps-lines.js");
  const file = write(join(dir, "five.jsonl"), [
    { type: "user", timestamp: at(0), sessionId: "s", message: { role: "user", content: "Review it" } },
    { type: "assistant", timestamp: at(1), sessionId: "s", message: { id: "m1", role: "assistant", model: "model-a", content: [{ type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Review", prompt: "Review it.", subagent_type: "general-purpose" } }], stop_reason: "tool_use" } },
    { type: "user", timestamp: at(50), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Fine.\nagentId: a0000000000000042" }] }, toolUseResult: { status: "completed", agentId: "a0000000000000042", totalDurationMs: 40000, totalTokens: 900 } },
    { type: "assistant", timestamp: at(51), sessionId: "s", message: { id: "m2", role: "assistant", model: "model-a", content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" } },
  ]);
  // [place, drawn closer, Output without its count, Thinking in the menu]: 300 px on the right first.
  for (const [p, tight, bare, menu] of [[PLACES[1], true, true, true], [["under", 360, false, "right"], true, false, false], [["under", 460, false, "right"], false, false, false]]) {
    const { call, agent } = await pane(p, file);
    const c = call(agent());
    expect([p[1], tabs(c).slice(0, menu ? 5 : 6), has(c, "th-traj-tab-more")]).toEqual([p[1], ["Summary", "Input", bare ? "Output" : "Output 1", "Steps", "Timing", ...(menu ? [] : ["Thinking"])], menu]);
    const line = c.slice(idx(c, "th-traj-tab-input"), idx(c, "th-traj-tab-result"));
    expect([p[1], line.find((e) => e[0] === "px")[1], line.find((e) => e[0] === "text_size")[1]]).toEqual([p[1], tight ? 5 : 8, tight ? 11.5 : 12]);
  }
});
