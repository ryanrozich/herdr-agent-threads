// bun test: a subagent that is written to again runs again, and each run ends with a notification
// of its own. The row of the call that started it keeps its own run's time and tokens. Made-up
// session lines, read by extract.sh as the pane reads them, through jq and without it.
import { setup, modDir } from "./render-harness.js";
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setup();
setDefaultTimeout(60000);
const { newSession, apply } = await import(`${modDir}/core/turns.js`);
const { detailOf } = await import(`${modDir}/ledger.js`);
const { dropAgents } = await import(`${modDir}/budget.js`);
const { trajectory } = await import(`${modDir}/core/trajectory.js`);
const { callTiming } = await import(`${modDir}/core/timing.js`);
const { ledgerBuild } = await import(`${modDir}/core/ledger.js`);

const T0 = Date.UTC(2026, 10, 1, 14, 2);
const at = (s) => new Date(T0 + s * 1000).toISOString();
const dir = mkdtempSync(join(tmpdir(), "threads-own-run-"));
const user = (s, content, more = {}) => ({ type: "user", timestamp: at(s), message: { role: "user", content }, ...more });
const use = (s, id, name, input) => ({ type: "assistant", timestamp: at(s), message: { id: `m-${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (s, id, toolUseResult) => user(s, [{ type: "tool_result", tool_use_id: id, content: "ok" }], { toolUseResult });
const started = (s, id = "call-1") => [use(s, id, "Agent", { description: "Check dates", prompt: "Check the dates", run_in_background: true }),
  result(s + 1, id, { isAsync: true, status: "async_launched", agentId: "helper1", resolvedModel: "claude-opus-4-8" })];
const ran = (s, more = {}) => [use(s, "call-1", "Agent", { description: "Check dates", prompt: "Check the dates" }),
  result(s + 50, "call-1", { status: "completed", agentId: "helper1", totalDurationMs: 48000, totalTokens: 21000, ...more })];
const again = (s, id) => [use(s, id, "SendMessage", { to: "helper1", message: "And the leap years" }), result(s + 1, id, { success: true })];
const text = (call, ms, tok, status = "completed") => `<task-notification>\n<task-id>helper1</task-id>\n${call ? `<tool-use-id>${call}</tool-use-id>\n` : ""}<status>${status}</status>\n<summary>Agent "Check dates" ${status}</summary>\n${ms == null ? "" : `<usage><subagent_tokens>${tok}</subagent_tokens><tool_uses>3</tool_uses><duration_ms>${ms}</duration_ms></usage>\n`}</task-notification>`;
const note = (s, ...a) => [user(s, text(...a), { origin: { kind: "task-notification" } })];
const queued = (s, ...a) => [{ type: "attachment", timestamp: at(s), attachment: { type: "queued_command", prompt: text(...a), commandMode: "task-notification", origin: { kind: "task-notification" } } }];
const go = [user(0, "Check the calendar")];

let n = 0;
// The subagent's row of the session these lines make: state, tokens and time.
function row(lines, nojq) { const one = sub(lines, nojq); return [one.sub.state, one.sub.tokens, one.dur ?? null]; }
// going: the newest turn is running.
const sub = (lines, nojq) => subs(lines, nojq)[0];
const subs = (lines, nojq) => heads(lines, nojq, true).flatMap((h) => h.steps).filter((x) => x.sub);
const heads = (lines, nojq, going = false) => ledgerBuild([read(lines, nojq)], { agent: "claude", going }).rows.filter((x) => x.kind === "trh");
function read(lines, nojq) {
  const file = join(dir, `s${n++}.jsonl`);
  writeFileSync(file, `${lines.flat(9).map((l) => JSON.stringify(l)).join("\n")}\n`);
  const r = spawnSync("sh", [join(modDir, "core/extract.sh"), file, "0", "1048576", "claude"], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: nojq ? "1" : "0" } });
  const s = newSession("s", file);
  for (const l of r.stdout.split("\n")) if (l.startsWith("{")) apply(s, JSON.parse(l));
  s.loaded = true;
  return s;
}
const OWN = ["completed", 21000, 48000];

for (const nojq of [false, true]) {
  const by = nojq ? " (without jq)" : "";
  test(`a subagent written to again keeps the time and tokens of the run its call started${by}`, () => {
    const first = [go, started(1), note(60, "call-1", 48000, 21000)];
    expect(row(first, nojq)).toEqual(OWN);
    // The second run ends with the message's call, with no call, or while the agent was at work.
    expect(row([first, again(100, "call-2"), note(130, "call-2", 9000, 30000)], nojq)).toEqual(OWN);
    expect(row([first, again(100, "call-2"), note(130, null, 9000, 30000)], nojq)).toEqual(OWN);
    expect(row([first, again(100, "call-2"), queued(130, "call-2", 9000, 30000)], nojq)).toEqual(OWN);
    // The later run failed: the first did not.
    expect(row([first, again(100, "call-2"), note(130, "call-2", null, null, "failed")], nojq)).toEqual(OWN);
  });

  test(`a subagent that ran in the foreground has its result's time and tokens, also when it is written to again${by}`, () => {
    expect(row([go, ran(1)], nojq)).toEqual(OWN);
    expect(row([go, ran(1), again(100, "call-2"), note(130, "call-2", 9000, 30000)], nojq)).toEqual(OWN);
    expect(row([go, ran(1), again(100, "call-2"), note(130, null, 9000, 30000)], nojq)).toEqual(OWN);
    // Figures that are no numbers are none.
    expect(row([go, ran(1, { totalDurationMs: "48000", totalTokens: "21000" })], nojq)).toEqual(["completed", null, 50000]);
    // A result with no figures: the time from the call to its result, as before.
    expect(row([go, ran(1, { totalDurationMs: undefined, totalTokens: undefined })], nojq)).toEqual(["completed", null, 50000]);
  });

  test(`a subagent started in the background does not take the second its start took for its run${by}`, () => {
    expect(row([go, started(1)], nojq)[2]).toBe(null);
    expect(row([go, started(1), note(60, "call-1", null, null, "killed")], nojq)).toEqual(["killed", null, null]);
    // One that names no call, though the subagent's own words quote such a name.
    const quoted = text(null, 48000, 21000).replace("<usage>", "<result>See <tool-use-id>call-9</tool-use-id></result>\n<usage>");
    expect(row([go, started(1), user(60, quoted, { origin: { kind: "task-notification" } })], nojq)).toEqual(OWN);
    // A notification that names no call is the end of the only run there was.
    expect(row([go, started(1), note(60, null, 48000, 21000)], nojq)).toEqual(OWN);
  });
}

test("the detail of a background run with no figures says no time, also once it has read the call's result", () => {
  // The call and its result, read for the detail, lie one second apart.
  const read = { failed: false, good: true, ms: 1000 };
  const took = (r) => detailOf(r, read).fields.find((f) => f[0] === "Took")?.[1];
  const killed = sub([go, started(1), note(60, "call-1", null, null, "killed")]);
  expect(took(killed)).toBe("not recorded");
  // With no step times in the turn, the Timing tab asks the same reading.
  const h = { n: 1, steps: [], timed: false };
  expect(callTiming(h, { ...killed, start: null }, read).blocks[0].rows.find((x) => x.label === "Took")).toBe(undefined);
  expect(took(sub([go, started(1), note(60, "call-1", 48000, 21000)]))).toBe("48s");
});

test("a second Agent call that goes on with the subagent leaves the first call's row its own run", () => {
  const more = (s, r) => [use(s, "call-2", "Agent", { description: "Leap years", prompt: "And the leap years" }), result(s + 9, "call-2", { agentId: "helper1", ...r })];
  const both = (lines) => { const all = subs(lines); return all.map((x) => [x.sub.state, x.sub.tokens, x.dur ?? null]); };
  const done = { status: "completed", totalDurationMs: 9000, totalTokens: 30000 };
  const LATER = ["completed", 30000, 9000];
  expect(both([go, ran(1), more(100, done)])).toEqual([OWN, LATER]);
  expect(both([go, started(1), note(60, "call-1", 48000, 21000), more(100, done)])).toEqual([OWN, LATER]);
  // The second run in the background: going, then ended.
  const bg = [go, ran(1), more(100, { isAsync: true, status: "async_launched" })];
  expect(both(bg)).toEqual([OWN, ["running", null, null]]);
  expect(both([bg, note(130, "call-2", 9000, 30000)])).toEqual([OWN, LATER]);
  // The first run's end was never written: it is over, and nothing is known of it.
  expect(both([go, started(1), more(100, done)])).toEqual([[null, null, null], LATER]);
  // Each call still names the subagent, for its Steps tab and the export.
  const s = read([go, ran(1), more(100, done)]);
  const cells = trajectory(s, s.turns[0]).groups.flatMap((g) => g.cells).filter((c) => c.subagent);
  expect(cells.map((c) => c.subagent.agent)).toEqual(["helper1", "helper1"]);
});

test("a call whose result states no status takes an end that names no call", () => {
  // As an older result reads: the subagent's name alone.
  const s = newSession("s", "/x/s.jsonl");
  for (const e of [{ k: "p", o: "human", t: "Go", ts: at(0) }, { k: "u", n: "Agent", id: "call-1", in: "x", ts: at(1) }, { k: "r", id: "call-1", a: "helper1", m: null, st: null },
    { k: "n", a: "helper1", st: "completed", ms: 48000, tok: 21000, c: null }]) apply(s, e);
  expect(s.agents.get("call-1")).toMatchObject({ st: "completed", ms: 48000, tok: 21000 });
});

test("two background calls for one subagent each take their own end, in either order", () => {
  const two = [go, started(1), use(30, "call-2", "Agent", { description: "Leap years", prompt: "And the leap years", run_in_background: true }),
    result(31, "call-2", { isAsync: true, status: "async_launched", agentId: "helper1" })];
  const both = (...more) => subs([two, ...more]).map((x) => [x.sub.state, x.sub.tokens, x.dur ?? null]);
  const RUNS = ["running", null, null], one = note(60, "call-1", 48000, 21000), next = note(130, "call-2", 9000, 30000);
  const LATER = ["completed", 30000, 9000];
  expect(both()).toEqual([RUNS, RUNS]);
  expect(both(one)).toEqual([OWN, RUNS]);
  expect(both(one, next)).toEqual([OWN, LATER]);
  expect(both(next)).toEqual([[null, null, null], LATER]);
  expect(both(next, one)).toEqual([OWN, LATER]);
  // With no call named, the ends are taken in the order they come.
  expect(both(note(60, null, 48000, 21000))).toEqual([OWN, RUNS]);
  expect(both(note(60, null, 48000, 21000), note(130, null, 9000, 30000))).toEqual([OWN, LATER]);
});

test("an end is still known for a subagent's after a trim let go of its newest call", () => {
  const s = read([go, ran(1)]);
  apply(s, { k: "d", ts: at(60), ms: 60000 });
  // A second call no step lists, as a wake-up's: it ended.
  apply(s, { k: "r", id: "call-2", a: "helper1", st: "completed", ms: 9000 });
  const first = s.agents.get("call-1");
  expect(s.agentIds.get("helper1")).not.toBe(first);
  for (let i = 1; i < 30; i++) { apply(s, { k: "p", o: "human", t: `step ${i}`, ts: at(100 * i) }); apply(s, { k: "t", t: "Done.", ts: at(100 * i + 1) }); apply(s, { k: "d", ms: 1000, ts: at(100 * i + 2) }); }
  s.turns.splice(1, 5);
  dropAgents(s);
  expect([s.agents.has("call-2"), s.agentIds.get("helper1")]).toEqual([false, first]);
});

test("a run whose end was never written is over once a later run has ended", () => {
  const lines = [go, started(1), again(100, "call-2"), note(130, "call-2", 9000, 30000)];
  expect(row(lines)).toEqual([null, null, null]);
  for (const going of [false, true]) {
    const r = heads(lines, false, going)[0].steps.find((x) => x.sub);
    expect([r.status, r.noResult, detailOf(r).fields.find(([k]) => k === "Result")[1]]).toEqual(["no result", true, "No result"]);
  }
});

test("a background run still going says so in its detail and its Timing tab, and its call went well", () => {
  const h = heads([go, started(1), use(5, "call-3", "Bash", { command: "bun test" })], false, true)[0];
  const r = h.steps.find((x) => x.sub);
  const said = [detailOf(r).fields, callTiming(h, r).blocks[0].rows.map((x) => [x.label, x.value])].map((f) => f.filter(([k]) => k === "Took" || k === "Result"));
  const want = [["Took", "still running"], ["Result", "ok"]];
  expect([r.sub.state, ...said]).toEqual(["running", want, want]);
});

for (const nojq of [false, true]) test(`an end read before its call's start still counts, and one of another call's run does not${nojq ? " (without jq)" : ""}`, () => {
  expect(row([go, note(5, "call-1", 48000, 21000), started(6)], nojq)).toEqual(OWN);
  expect(row([go, note(5, "call-2", 9000, 30000), started(6)], nojq)).toEqual(["running", null, null]);
});
