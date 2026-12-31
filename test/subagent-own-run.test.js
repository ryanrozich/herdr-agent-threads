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
function sub(lines, nojq) {
  const file = join(dir, `s${n++}.jsonl`);
  writeFileSync(file, `${lines.flat(9).map((l) => JSON.stringify(l)).join("\n")}\n`);
  const r = spawnSync("sh", [join(modDir, "core/extract.sh"), file, "0", "1048576", "claude"], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: nojq ? "1" : "0" } });
  const s = newSession("s", file);
  for (const l of r.stdout.split("\n")) if (l.startsWith("{")) apply(s, JSON.parse(l));
  return ledgerBuild([s], { agent: "claude" }).rows.filter((x) => x.kind === "trh").flatMap((h) => h.steps).find((x) => x.sub);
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
    // A result with no figures: the time from the call to its result, as before.
    expect(row([go, ran(1, { totalDurationMs: undefined, totalTokens: undefined })], nojq)).toEqual(["completed", null, 50000]);
  });

  test(`a subagent started in the background does not take the second its start took for its run${by}`, () => {
    expect(row([go, started(1)], nojq)[2]).toBe(null);
    expect(row([go, started(1), note(60, "call-1", null, null, "killed")], nojq)).toEqual(["killed", null, null]);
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

test("an end read before its call's start still counts, and one of another call's run does not", () => {
  expect(row([go, note(5, "call-1", 48000, 21000), started(6)])).toEqual(OWN);
  expect(row([go, note(5, "call-2", 9000, 30000), started(6)])).toEqual(["running", null, null]);
});
