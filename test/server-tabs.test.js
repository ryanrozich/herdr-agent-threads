// bun test: the session server's two reads for the Inspector's detail tabs, over stdio
// (server/serve.js): thinking (one turn's thinking by cell) and steps (a subagent's own
// transcript as its steps). Each must answer what the pane's own read of the same bytes gives
// (core/thinking.js readThinking, core/steps.js readSteps), so a tab says the same whichever way
// its session is read. Made-up transcript lines only.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readThinking, thinkingWire, thinkingFromWire, WIRE_CHARS } from "../mods/agent-threads/core/thinking.js";
import { newSteps, readSteps, stepList, stepsWire, stepsFromWire } from "../mods/agent-threads/core/steps.js";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { serve, modDir } from "./server-harness.js";
import { write, writeSession, subPath, subLines, at, AGENT } from "./steps-lines.js";

setDefaultTimeout(TEST_LIMIT_MS);

const S = serve();
afterAll(() => S.close());
const dir = mkdtempSync(join(tmpdir(), "threads-srv-tabs-"));
const extractor = join(modDir, "core/extract.sh");
const script = (file, mode) => async (offset, chunk) => execFileSync("sh", [extractor, file, String(offset), String(chunk), "claude", mode], { encoding: "utf8" });

const user = (s, text) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: text } });
const said = (s, id, content, stop = "tool_use") => ({ type: "assistant", timestamp: at(s), sessionId: "s", message: { id, role: "assistant", model: "model-a", content, stop_reason: stop } });
const think = (t) => ({ type: "thinking", thinking: t });
const held = () => ({ type: "thinking", thinking: "", signature: "c2ln" });
const text = (t) => ({ type: "text", text: t });
const use = (id) => ({ type: "tool_use", id, name: "Bash", input: { command: "ls" } });
const result = (s, id) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
// Three turns; the second thinks before a text, before a call and before its reply, and
// withholds one block. The first and third share nothing with it but the second's prompt
// is also the third's.
const thinks = () => write(join(dir, "thinks.jsonl"), [
  user(0, "First"), said(1, "m0", [think("Early."), text("Done one.")], "end_turn"),
  user(100, "Do it"), said(101, "m1", [think("Plan it."), text("Looking."), think("Which file?"), use("toolu_a")]), result(103, "toolu_a"),
  said(104, "m2", [held(), use("toolu_b")]), result(106, "toolu_b"),
  said(107, "m3", [think("Sum up."), text("All done.")], "end_turn"),
  user(200, "Do it"), said(201, "m4", [think("Again."), text("Done again.")], "end_turn"),
]);
const asMap = (got) => [...got.cells].sort((a, b) => a[0] - b[0]);

test("hello lists thinking and steps, each at revision 1 with its bound", async () => {
  const r = await S.ask({ op: "hello" });
  expect([r.ok.ops.includes("thinking"), r.ok.ops.includes("steps")]).toEqual([true, true]);
  expect([r.ok.capabilities.thinking, r.ok.capabilities.steps]).toEqual([{ rev: 1, prompt_chars: 2000 }, { rev: 1, steps_max: 200 }]);
  expect(capabilities().thinking.rev).toBe(1);
});

test("thinking answers one turn's thinking by cell, the same as the pane's own read of the file", async () => {
  const file = thinks();
  const ts = Date.parse(at(100));
  const mine = await readThinking({ read: script(file, "reasoning"), ts, prompt: "Do it", n: 2 });
  const r = await S.ask({ op: "thinking", file, harness: "claude", ts, prompt_head: "Do it", n: 2 });
  const got = thinkingFromWire(r.ok);
  expect([r.ok.found, r.ok.missing]).toEqual([true, false]);
  expect(asMap(got)).toEqual(asMap(mine));
  expect(asMap(got).length).toBeGreaterThanOrEqual(3);
  expect(asMap(got).some(([, c]) => c.held === 1)).toBe(true);
  expect(JSON.stringify(r.ok)).not.toContain("Again.");
  // The third turn shares the second's prompt: its number tells them apart.
  const third = thinkingFromWire((await S.ask({ op: "thinking", file, harness: "claude", prompt_head: "Do it", n: 3 })).ok);
  expect(asMap(third).map(([, c]) => c.text)).toEqual(["Again."]);
  // By number alone, and a prompt that is only the start of a longer one is not that turn.
  expect(asMap(thinkingFromWire((await S.ask({ op: "thinking", file, harness: "claude", n: 1 })).ok)).map(([, c]) => c.text)).toEqual(["Early."]);
  expect((await S.ask({ op: "thinking", file, harness: "claude", prompt_head: "Do" })).ok.found).toBe(false);
});

test("thinking for a late turn of a long session named by its time is answered from the turn's own line", async () => {
  // 40 turns of about 100 KB each; the 38th's thinking has no text before its text.
  const big = write(join(dir, "long.jsonl"), Array.from({ length: 40 }, (_, i) => [
    user(i * 100, `Prompt ${i + 1}`),
    said(i * 100 + 1, `l${i}a`, [i === 37 ? held() : think(`Thought ${i + 1}.`), text(`Looking ${i + 1}.`), use(`toolu_l${i}`)]),
    { type: "user", timestamp: at(i * 100 + 2), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_l${i}`, content: "x".repeat(100000) }] } },
    said(i * 100 + 3, `l${i}b`, [think(`Sum ${i + 1}.`), text(`Done ${i + 1}.`)], "end_turn"),
  ]).flat());
  const byTime = await S.ask({ op: "thinking", file: big, harness: "claude", ts: Date.parse(at(3700)), prompt_head: "Prompt 38", n: 38 });
  const byPlace = await S.ask({ op: "thinking", file: big, harness: "claude", n: 38 });
  expect(byTime.ok).toEqual(byPlace.ok);
  expect(byTime.ok.cells).toEqual([{ cell: 1, text: "", held: 1 }, { cell: 3, text: "Sum 38.", held: 0 }]);
  // A time no line has: the read from the top finds it by its prompt.
  expect((await S.ask({ op: "thinking", file: big, harness: "claude", ts: Date.parse(at(3700)) + 1, n: 38 })).ok.found).toBe(false);
  expect((await S.ask({ op: "thinking", file: big, harness: "claude", prompt_head: "Prompt 38" })).ok.cells.length).toBe(2);
});

test("thinking says a turn or a transcript that is not there, and refuses what cannot name one", async () => {
  const file = thinks();
  expect((await S.ask({ op: "thinking", file, harness: "claude", n: 9 })).ok).toEqual({ found: false, missing: false, cells: [] });
  expect((await S.ask({ op: "thinking", file: join(dir, "none.jsonl"), harness: "claude", n: 1 })).ok).toEqual({ found: false, missing: true, cells: [] });
  const bad = async (fields) => (await S.ask({ op: "thinking", file, harness: "claude", ...fields })).error?.code;
  expect([await bad({}), await bad({ n: 0 }), await bad({ ts: "now" }), await bad({ prompt_head: "x".repeat(2001) }), await bad({ harness: "opencode", n: 1 }), await bad({ harness: "cursor", n: 1 })])
    .toEqual(["bad_request", "bad_request", "bad_request", "bad_request", "bad_request", "bad_request"]);
  // Version 2 refuses a field the op does not have.
  expect((await S.ask({ v: 2, op: "thinking", file, harness: "claude", n: 1, turn: 1 })).error?.code).toBe("bad_request");
});

test("an answer's thinking is cut at its limit, with the cut said, and a withheld block after it is still counted", () => {
  const long = "é".repeat(WIRE_CHARS);
  const w = thinkingWire({ found: true, cells: new Map([[3, { text: "after", held: 0 }], [1, { text: long, held: 0 }], [4, { text: "", held: 2 }]]) });
  expect(w.cells.map((c) => [c.cell, c.text.length, c.held, c.cut === true])).toEqual([[1, WIRE_CHARS - 2, 0, true], [3, 0, 0, true], [4, 0, 2, false]]);
  // Three bytes a character at most: under the server's 1 MiB reply limit.
  expect(Buffer.byteLength(JSON.stringify(w))).toBeLessThan(1048576 - 4096);
  const back = thinkingFromWire(w);
  expect([back.cells.get(1).text.endsWith("carries]"), back.cells.get(4)]).toEqual([true, { text: "", held: 2 }]);
  // Nothing cut: the same cells back.
  const small = { found: true, cells: new Map([[1, { text: "a", held: 0 }], [2, { text: "", held: 1 }]]) };
  expect(asMap(thinkingFromWire(thinkingWire(small)))).toEqual(asMap(small));
});

test("a cut is measured as JSON text is written: controls, quotes and pairs, never half a pair", () => {
  for (const [unit, size] of [["\u0000", 6], ["\n", 2], ['"', 2], ["\ud83d\ude00", 2], ["\ud83d", 6], ["\u4e2d", 1]]) {
    const w = thinkingWire({ found: true, cells: new Map([[1, { text: unit.repeat(WIRE_CHARS), held: 0 }]]) });
    const text = w.cells[0].text;
    const json = JSON.stringify(text).length;
    expect([unit, json <= WIRE_CHARS, json > WIRE_CHARS - size - 1, text.length % unit.length]).toEqual([unit, true, true, 0]);
    expect(Buffer.byteLength(JSON.stringify(w))).toBeLessThan(1048576 - 4096);
  }
  // What fits to the character is whole.
  expect(thinkingWire({ found: true, cells: new Map([[1, { text: "a".repeat(WIRE_CHARS - 2), held: 0 }]]) }).cells[0].cut).toBe(undefined);
});

test("many steps with thinking stay under the reply limit with their own fields counted, and more than it can name are refused", async () => {
  const cells = (n, text) => ({ found: true, cells: new Map(Array.from({ length: n }, (_, i) => [i + 1, { text, held: 0 }])) });
  const w = thinkingWire(cells(6000, "\u4e2d".repeat(80)));
  expect([w.cells.length, w.cells[0].cut, w.cells.at(-1).cut]).toEqual([6000, undefined, true]);
  expect(Buffer.byteLength(JSON.stringify(w))).toBeLessThan(1048576 - 4096);
  expect(thinkingWire(cells(30000, "x"))).toBe(null);
});

test("steps answers a subagent's steps, the same as the pane's own read, and reads a running one on", async () => {
  const file = writeSession(dir, "running", { session: { done: false }, sub: { calls: 5, failed: [2], open: true } });
  const sub = subPath(file);
  const mine = newSteps(sub);
  await readSteps(mine, script(sub, "sidechain"));
  let r = await S.ask({ op: "steps", file, harness: "claude", agent: AGENT });
  expect(r.ok).toEqual(stepsWire(mine));
  expect([r.ok.total, r.ok.calls, r.ok.fails, r.ok.ended, r.ok.steps.at(-1).open]).toEqual([7, 5, 1, false, true]);
  expect(stepList(stepsFromWire(r.ok), { going: true })).toEqual(stepList(mine, { going: true }));
  // The fifth call's result and a sixth call are written: the next answer has them.
  appendFileSync(sub, `${subLines({ calls: 6, failed: [2], open: true }).slice(-2).map((l) => JSON.stringify(l)).join("\n")}\n`);
  r = await S.ask({ op: "steps", file, harness: "claude", agent: AGENT });
  expect([r.ok.total, r.ok.calls, r.ok.steps.at(-2).took, r.ok.steps.at(-1).open]).toEqual([8, 6, 2000, true]);
});

test("steps cuts a long run to its newest 200, says a transcript that is not there, and refuses an id that cannot name a file", async () => {
  const long = writeSession(dir, "long", { sub: { calls: 897, failed: [3] } });
  const r = await S.ask({ op: "steps", file: long, harness: "claude", agent: AGENT });
  expect([r.ok.total, r.ok.calls, r.ok.fails, r.ok.steps.length, r.ok.ended, r.ok.steps[0].text]).toEqual([900, 897, 1, 200, true, "bun test part699"]);
  const gone = writeSession(dir, "gone", { sub: null });
  expect((await S.ask({ op: "steps", file: gone, harness: "claude", agent: AGENT })).ok).toEqual({ missing: true, total: 0, calls: 0, fails: 0, ended: false, steps: [] });
  const bad = async (fields) => (await S.ask({ op: "steps", file: long, harness: "claude", agent: AGENT, ...fields })).error?.code;
  expect([await bad({ agent: "../../x" }), await bad({ agent: "" }), await bad({ agent: 7 }), await bad({ harness: "codex" }), await bad({ harness: "opencode" }), await bad({ file: join(dir, "long") })])
    .toEqual(["bad_request", "bad_request", "bad_request", "bad_request", "bad_request", "bad_request"]);
});

test("steps for a forked subagent begin after the records it copied from its session, as the pane's own read does", async () => {
  const file = join(dir, "forked.jsonl");
  const rec = (uuid, k, type, message, more = {}) => JSON.stringify({ type, uuid, timestamp: at(k), sessionId: "s", message, ...more });
  const reply = (id, content, stop = "tool_use") => ({ id, role: "assistant", model: "model-a", content, stop_reason: stop });
  const caller = [
    rec("u-1", 0, "user", { role: "user", content: "Review the range math" }),
    rec("u-2", 1, "assistant", reply("m1", [{ type: "tool_use", id: "toolu_grep", name: "Grep", input: { pattern: "endOfRange" } }])),
    rec("u-3", 2, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_grep", content: "src/calendar/range.ts:12" }] }),
    rec("u-4", 3, "assistant", reply("m2", [{ type: "tool_use", id: "toolu_fork", name: "Agent", input: { description: "Fork", prompt: "Check the DST edges.", subagent_type: "fork" } }])),
  ];
  writeFileSync(file, `${caller.join("\n")}\n`);
  const side = { isSidechain: true, agentId: AGENT };
  const own = [
    rec("f-1", 4, "assistant", reply("f1", [{ type: "text", text: "Looking at DST." }, { type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "src/calendar/dst.ts" } }]), side),
    rec("f-2", 6, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: "export const DST = true;" }] }, side),
    rec("f-3", 7, "assistant", reply("f2", [{ type: "text", text: "DST is fine." }], "end_turn"), side),
  ];
  const sub = subPath(file);
  mkdirSync(join(sub, ".."), { recursive: true });
  writeFileSync(sub, `${caller.join("\n")}\n${own.join("\n")}\n`);
  const mine = newSteps(sub);
  await readSteps(mine, script(sub, "sidechain"), null, async () => execFileSync("sh", [extractor, sub, "0", "0", "claude", "forkstart", file], { encoding: "utf8" }));
  const r = await S.ask({ op: "steps", file, harness: "claude", agent: AGENT });
  expect(r.ok).toEqual(stepsWire(mine));
  expect([r.ok.calls, r.ok.steps.map((x) => x.name ?? x.kind)]).toEqual([1, ["Text", "Read", "Text"]]);
});
