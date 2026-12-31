// bun test: the Inspector detail's Steps tab as data (core/steps.js): a subagent's own
// transcript read with the real extractor and made into a short list, its first line, a long
// run cut to its newest steps, a running one read on, and a transcript that is not there.
// Made-up transcript lines only (test/steps-lines.js).
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subFile, keepsSteps, newSteps, readSteps, stepList, stepsView, forkOffset, STEPS_MAX } from "../mods/agent-threads/core/steps.js";
import { rowTabs } from "../mods/agent-threads/detail.js";
import { writeSession, subPath, subLines, AGENT } from "./steps-lines.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const extractor = join(root, "mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-steps-"));
// The extractor on a subagent's transcript, as the pane runs it.
const reader = (file) => async (offset, chunk) => execFileSync("sh", [extractor, file, String(offset), String(chunk), "claude", "sidechain"], { encoding: "utf8" });
async function listOf(file, opts) {
  const st = newSteps(file);
  expect(await readSteps(st, reader(file))).toBe(true);
  return { st, list: st.missing ? null : stepList(st, opts) };
}
const ROW = { sub: { state: "completed", tokens: 12300 }, dur: 250000 };

test("a subagent's transcript is beside its session, named by the id the session gives, and only for an id that can name a file", () => {
  expect(subFile("/work/p/abc.jsonl", "claude", AGENT)).toBe(`/work/p/abc/subagents/agent-${AGENT}.jsonl`);
  expect([subFile("/work/p/abc.jsonl", "claude", "../../etc/passwd"), subFile("/work/p/abc.jsonl", "claude", ""), subFile("/work/p/abc.jsonl", "claude", null), subFile("/work/p/abc", "claude", AGENT)]).toEqual([null, null, null, null]);
  expect(["claude", "codex", "opencode", "pi", "cursor", "antigravity"].map(keepsSteps)).toEqual([true, false, false, false, false, false]);
  expect(subFile("/work/p/rollout-1.jsonl", "codex", AGENT)).toBe(null);
  // Steps comes after Output, before Timing.
  expect(rowTabs("call", { steps: true })).toEqual(["summary", "input", "result", "steps", "timing"]);
  expect(rowTabs("call", { steps: true, thinking: true })).toEqual(["summary", "input", "result", "steps", "timing", "thinking"]);
  expect(rowTabs("call", {})).toEqual(["summary", "input", "result", "timing"]);
});

test("a subagent of 12 calls and 3 texts lists 15 steps, oldest first, with a first line of its steps, calls, failures, tokens and time", async () => {
  const file = writeSession(dir, "fifteen");
  const { list } = await listOf(subPath(file));
  expect([list.total, list.calls, list.fails, list.steps.length]).toEqual([15, 12, 1, 15]);
  expect(list.steps.slice(0, 3)).toEqual([
    { kind: "text", lk: "text", name: "Text", text: "Reading the module.", took: "", failed: false, open: false },
    { kind: "call", lk: "tool", name: "Read", text: "src/calendar/part1.ts", took: "2.0s", failed: false, open: false },
    { kind: "call", lk: "tool", name: "Read", text: "src/calendar/part2.ts", took: "2.0s", failed: false, open: false },
  ]);
  expect(list.steps.at(-1)).toMatchObject({ kind: "text", name: "Reply", text: "The range math is sound." });
  const v = stepsView({ st: "ok", list }, ROW);
  expect([v.st, v.head, v.note, v.steps.length]).toEqual(["ok", "15 steps, 12 calls · 1 failed · 12.3k tok · 4m 10s", null, 15]);
  // With no failure, and with no tokens or time on the row.
  const clean = await listOf(subPath(writeSession(dir, "clean", { sub: { failed: [] } })));
  expect(stepsView({ st: "ok", list: clean.list }, { sub: { state: "completed", tokens: null }, dur: null }).head).toBe("15 steps, 12 calls · no failures");
});

test("the seventh call, which failed, is marked failed and no other is", async () => {
  const { list } = await listOf(subPath(writeSession(dir, "seventh")));
  const calls = list.steps.filter((s) => s.kind === "call");
  expect(calls.map((s) => s.failed)).toEqual([false, false, false, false, false, false, true, false, false, false, false, false]);
  expect(calls[6]).toMatchObject({ lk: "failed", name: "Read", text: "src/calendar/part7.ts", failed: true });
});

test("a run of 900 steps lists its newest 200 and says so", async () => {
  // 897 calls and 3 texts. The pane's own reader would name the first 200 calls of such a step
  // and count the rest; this list is the newest 200.
  const file = writeSession(dir, "long", { sub: { calls: 897, failed: [3, 880] } });
  const { list } = await listOf(subPath(file));
  expect([list.total, list.steps.length, STEPS_MAX]).toEqual([900, 200, 200]);
  expect(list.steps.at(-1).text).toBe("The range math is sound.");
  // 199 calls and the reply: the calls numbered 699 to 897.
  expect([list.steps[0].text, list.steps.at(-2).text]).toEqual(["bun test part699", "bun test part897"]);
  // A failure that is no longer in the list is still counted.
  expect([list.fails, list.steps.filter((s) => s.failed).map((s) => s.text)]).toEqual([2, ["src/calendar/part880.ts"]]);
  const v = stepsView({ st: "ok", list }, ROW);
  expect([v.note, v.head.startsWith("900 steps, 897 calls")]).toEqual(["Showing 200 of 900 steps", true]);
});

test("a running subagent's steps so far are listed, and a new one is read on from where the last read ended", async () => {
  const file = writeSession(dir, "running", { session: { done: false }, sub: { calls: 5, failed: [], open: true } });
  const sub = subPath(file);
  const { st, list } = await listOf(sub, { going: true });
  expect(list.steps.filter((s) => s.kind === "call").length).toBe(5);
  expect(list.steps.at(-1)).toMatchObject({ kind: "call", lk: "running", took: "running", open: true });
  // The fifth call's result and a sixth call are written.
  const more = subLines({ calls: 6, failed: [], open: true }).slice(-2);
  appendFileSync(sub, `${more.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const before = st.reads;
  const was = st.offset;
  expect(await readSteps(st, reader(sub))).toBe(true);
  const next = stepList(st, { going: true });
  expect([next.steps.filter((s) => s.kind === "call").length, was > 0, st.reads - before]).toEqual([6, true, 1]);
  expect(next.steps.at(-2)).toMatchObject({ kind: "call", took: "2.0s", open: false });
});

test("a transcript that is not on disk says so, and so do a read still running, one that failed and a call the session does not name", async () => {
  const file = writeSession(dir, "gone", { sub: null });
  const { st, list } = await listOf(subPath(file));
  expect([st.missing, list]).toEqual([true, null]);
  const note = (entry, opts) => stepsView(entry, ROW, opts).note;
  expect(note({ st: "ok", missing: true })).toBe("This subagent's transcript is not on disk");
  expect([note(null), note({ st: "wait" }), note({ st: "err" })]).toEqual(["Reading…", "Reading…", "Couldn't read the subagent's transcript"]);
  expect([note(null, { file: false }), note(null, { file: false, live: true })]).toEqual(["The session does not name this subagent's transcript", "The session names this subagent's transcript once its call has a result"]);
  expect(note({ st: "ok", list: { steps: [], total: 0, calls: 0, fails: 0 } })).toBe("The subagent's transcript has no steps yet");
  // A read told to stop answers false and claims nothing.
  expect(await readSteps(newSteps(subPath(file)), reader(subPath(file)), () => false)).toBe(false);
});

test("a subagent's transcript is read only where it is: a link, or a subagents folder that is a link, is answered as missing", async () => {
  const real = subPath(writeSession(dir, "real"));
  // The file is a link to another subagent's transcript.
  const a = writeSession(dir, "linked", { sub: null });
  mkdirSync(join(a.replace(/\.jsonl$/, ""), "subagents"), { recursive: true });
  symlinkSync(real, subPath(a));
  // The subagents folder is a link to another session's.
  const b = writeSession(dir, "folder", { sub: null });
  mkdirSync(b.replace(/\.jsonl$/, ""), { recursive: true });
  symlinkSync(join(real, ".."), join(b.replace(/\.jsonl$/, ""), "subagents"));
  const got = [];
  for (const f of [real, subPath(a), subPath(b)]) got.push((await listOf(f)).st.missing);
  expect(got).toEqual([false, true, true]);
});

// A fork: its file begins with copies of its caller's records, under the same uuids, then its
// own. The copies are the caller's steps, so the list has only what the fork did.
test("a forked subagent's steps begin after the records it copied from its caller, and a subagent that copied none is read from its top", async () => {
  const start = (file, caller) => async () => execFileSync("sh", [extractor, file, "0", "0", "claude", "forkstart", caller], { encoding: "utf8" });
  const file = writeSession(dir, "fork", { sub: null });
  const at = (k) => new Date(Date.UTC(2026, 10, 1, 9, 0) + k * 1000).toISOString();
  const rec = (uuid, k, type, message, more = {}) => JSON.stringify({ type, uuid, parentUuid: `p-${uuid}`, timestamp: at(k), sessionId: "s", message, ...more });
  const said = (id, content, stop = "tool_use") => ({ id, role: "assistant", model: "model-a", content, stop_reason: stop });
  // The caller: a prompt, a Grep call and its result, then the call that forks. Each has a uuid.
  const caller = [
    rec("u-1", 0, "user", { role: "user", content: "Review the range math" }),
    rec("u-2", 1, "assistant", said("m1", [{ type: "tool_use", id: "toolu_grep", name: "Grep", input: { pattern: "endOfRange" } }])),
    rec("u-3", 2, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_grep", content: "src/calendar/range.ts:12" }] }),
    rec("u-4", 3, "assistant", said("m2", [{ type: "tool_use", id: "toolu_fork", name: "Agent", input: { description: "Fork", prompt: "Check the DST edges.", subagent_type: "fork" } }])),
  ];
  writeFileSync(file, `${caller.join("\n")}\n`);
  const own = [
    rec("f-1", 4, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fork", content: "forked" }, { type: "text", text: "You are a fork.\n\nCheck the DST edges." }] }, { isSidechain: true, agentId: AGENT }),
    rec("f-2", 5, "assistant", said("f1", [{ type: "text", text: "Looking at DST." }, { type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "src/calendar/dst.ts" } }]), { isSidechain: true, agentId: AGENT }),
    rec("f-3", 7, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: "export const DST = true;" }] }, { isSidechain: true, agentId: AGENT }),
    rec("f-4", 8, "assistant", said("f2", [{ type: "text", text: "DST is fine." }], "end_turn"), { isSidechain: true, agentId: AGENT }),
  ];
  const sub = subPath(file);
  mkdirSync(join(sub, ".."), { recursive: true });
  const copied = `${caller.join("\n")}\n`;
  writeFileSync(sub, `${copied}${own.join("\n")}\n`);
  // The answer is the byte after the last copied line (the lines have text of more than one byte each way).
  expect(forkOffset(await start(sub, file)())).toBe(Buffer.byteLength(copied));
  const st = newSteps(sub);
  expect(await readSteps(st, reader(sub), null, start(sub, file))).toBe(true);
  const list = stepList(st);
  expect([st.from, list.calls, list.steps.map((x) => x.name)]).toEqual([Buffer.byteLength(copied), 1, ["Text", "Read", "Reply"]]);
  // Read from the top, as before the start was asked, the caller's Grep and its fork call are listed too.
  const whole = await listOf(sub);
  expect(whole.list.calls).toBe(3);
  // A subagent that copied nothing, a caller that is not there, and a caller that is a link: 0, the whole file.
  const plain = subPath(writeSession(dir, "plain-sub"));
  expect(forkOffset(await start(plain, join(dir, "plain-sub.jsonl"))())).toBe(0);
  expect(forkOffset(await start(sub, join(dir, "no-such.jsonl"))())).toBe(0);
  symlinkSync(file, join(dir, "fork-link.jsonl"));
  expect(forkOffset(await start(sub, join(dir, "fork-link.jsonl"))())).toBe(0);
  // An answer that fails leaves the read at the top.
  const failed = newSteps(sub);
  expect(await readSteps(failed, reader(sub), null, async () => { throw new Error("no"); })).toBe(true);
  expect([failed.from, stepList(failed).calls]).toEqual([0, 3]);
  void readFileSync;
});
