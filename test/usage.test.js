// bun test: the Inspector detail's Usage tab as data (core/usage.js), with nothing else loaded
// but the reader: a turn's counts split by kind beside the session's so far, a text's own
// response, the context window where the agent states one, and what a session with no counts
// says. Made-up events and transcript lines only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, stats, sessionStats } from "../mods/agent-threads/core/turns.js";
import { ledgerBuild } from "../mods/agent-threads/core/ledger.js";
import { turnSheet, stepSheet, turnUsage, sessionUsage, responseOf, sessionCounted, contextText, num } from "../mods/agent-threads/core/usage.js";
import { rowTabs, tabKind, tabNow, stepTab, TAB_FIRST } from "../mods/agent-threads/detail.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const core = join(root, "mods/agent-threads/core");
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const session = (events) => { const s = newSession("s", "/x/s.jsonl"); for (const e of events) apply(s, e); return s; };
const m = (id, i, cc, cr, o, more = {}) => ({ k: "m", id, m: "model-a", e: "high", ts: at(1), u: { i, o, cr, cc }, ...more });
// A block's rows as { label: value }.
const rowsOf = (b) => Object.fromEntries(b.rows.map((r) => [r.label, r.value]));
const block = (sheet, title) => sheet.blocks.find((b) => b.title === title);

// Turn n of a session of `turns` turns: each has two responses, of n hundred new input each.
function eight(turns = 8) {
  const ev = [];
  for (let n = 1; n <= turns; n++) {
    ev.push({ k: "p", o: "human", t: `Prompt ${n}`, ts: at(n * 100) });
    ev.push({ k: "t", t: "Looking.", ts: at(n * 100 + 1), id: `msg_${n}a` }, m(`msg_${n}a`, n * 100, 10, 1000, 5));
    ev.push({ k: "u", n: "Bash", id: `toolu_${n}`, in: "ls", ts: at(n * 100 + 2) }, { k: "x", id: `toolu_${n}`, ts: at(n * 100 + 3), f: false });
    ev.push({ k: "t", t: "Done.", ts: at(n * 100 + 4), a: 1, id: `msg_${n}b` }, m(`msg_${n}b`, n * 100, 20, 2000, 7), { k: "s", ts: at(n * 100 + 5) }, { k: "d", ms: 5000, ts: at(n * 100 + 5) });
  }
  return session(ev);
}

test("a turn's sheet splits its tokens by kind, with the cache share, the model, the effort, the responses and the context at its end", () => {
  const s = session([
    { k: "p", o: "human", t: "Fix it", ts: at(0) },
    m("msg_1", 1200, 300, 40000, 150), m("msg_2", 4, 900, 41500, 2000), m("msg_3", 0, 0, 42400, 800), m("msg_4", 0, 7110, 42400, 1000),
    { k: "t", t: "Fixed.", ts: at(9), a: 1, id: "msg_4" }, { k: "s", ts: at(9) },
  ]);
  const sheet = turnSheet(s, s.turns[0]);
  expect(sheet.none).toBe(null);
  expect(sheet.blocks.map((b) => b.title)).toEqual(["This turn", "Session so far"]);
  const now = block(sheet, "This turn");
  expect(now.rows.map((r) => r.label)).toEqual(["New input", "Cache write", "Cache read", "Output", "Total", "From cache", "Model", "Responses", "Context"]);
  expect(rowsOf(now)).toEqual({
    "New input": "1,204", "Cache write": "8,310", "Cache read": "166,300", Output: "3,950", Total: "13,464",
    "From cache": "94.5% of the prompt", Model: "model-a · high", Responses: "4 model responses", Context: "49,510 tokens at the end of the turn",
  });
  // The numbers are lines of their own, marked as numbers; the words are not.
  expect(now.rows.filter((r) => r.num).map((r) => r.label)).toEqual(["New input", "Cache write", "Cache read", "Output", "Total"]);
  // The total is the one the turn's heading and the Chat's status line show.
  expect(stats(s.turns[0]).tokens).toBe(13464);
  expect(now.note).toContain("Cache reads are not in it");
});

test("the turn's numbers sit beside the session's so far: turns 1 to 5 of 8 summed, and no later turn", () => {
  const s = eight();
  const sheet = turnSheet(s, s.turns[4]);
  const so = block(sheet, "Session so far");
  // Turn n has 2n hundred new input, 30 of cache writes, 3,000 of cache reads and 12 of output.
  expect(rowsOf(so)).toEqual({
    "New input": "3,000", "Cache write": "150", "Cache read": "15,000", Output: "60", Total: "3,210",
    "From cache": "82.6% of the prompt", Responses: "10 model responses",
  });
  expect(so.note).toBe("Summed over turns 1 to 5.");
  expect(rowsOf(block(sheet, "This turn"))["New input"]).toBe("1,000");
  // The last turn's session block is the whole session's, as the status line counts it.
  const all = sessionUsage(s, s.turns[7]);
  expect(all.input + all.cacheWrite + all.output).toBe(sessionStats(s.turns).tokens);
  expect([all.from, all.to, all.whole]).toEqual([1, 8, true]);
});

test("a pane that let go of its oldest turns says which turns its session block covers", () => {
  const s = eight(3);
  const sheet = turnSheet(s, s.turns[1], { dropped: 40 });
  const so = sheet.blocks[1];
  expect(so.title).toBe("Session so far, from turn 41");
  expect(so.note).toBe("Summed over turns 41 to 42, the turns this pane holds. Older turns are not counted.");
  expect(rowsOf(so)["New input"]).toBe("600");
});

test("a text the model wrote shows its own response's tokens, and the turn's under them", () => {
  const s = eight(2);
  const { rows } = ledgerBuild([s], { agent: "claude" });
  const turn2 = rows.filter((r) => r.kind === "tr" && r.turn.n === 2);
  const text = turn2.find((r) => r.lk === "text");
  const reply = turn2.find((r) => r.lk === "reply");
  expect([text.text, reply.text]).toEqual(["Looking.", "Done."]);
  const a = stepSheet(s, text.turn, text.by);
  expect(a.blocks.map((b) => b.title)).toEqual(["This response", "Turn 2"]);
  expect(rowsOf(a.blocks[0])).toEqual({ "New input": "200", "Cache write": "10", "Cache read": "1,000", Output: "5", Total: "215", Context: "1,210 tokens in this response's prompt" });
  expect(rowsOf(a.blocks[1])["New input"]).toBe("400");
  const b = stepSheet(s, reply.turn, reply.by);
  expect(rowsOf(b.blocks[0])).toEqual({ "New input": "200", "Cache write": "20", "Cache read": "2,000", Output: "7", Total: "227", Context: "2,220 tokens in this response's prompt" });
  // A call's row and the prompt's carry no response.
  expect(turn2.filter((r) => r.by != null).map((r) => r.lk)).toEqual(["text", "reply"]);
});

test("a text names its response whichever comes first in the file, its count or the text", () => {
  // Claude Code writes a message's count with its first block: before the text when thinking
  // came first, after it when the text is the first block.
  const s = session([
    { k: "p", o: "human", t: "Go", ts: at(0) },
    m("msg_a", 11, 0, 0, 1), { k: "t", t: "Count first.", ts: at(1), id: "msg_a" }, { k: "u", n: "Bash", id: "toolu_1", in: "ls", ts: at(2) },
    { k: "t", t: "Text first.", ts: at(3), id: "msg_b" }, m("msg_b", 22, 0, 0, 2), { k: "u", n: "Bash", id: "toolu_2", in: "ls", ts: at(4) },
    // A text whose message never has a count: nothing is made up for it.
    { k: "t", t: "No count.", ts: at(5), id: "msg_c" }, { k: "u", n: "Bash", id: "toolu_3", in: "ls", ts: at(6) },
    m("msg_d", 44, 0, 0, 4), { k: "t", t: "The end.", ts: at(7), a: 1, id: "msg_d" }, { k: "s", ts: at(8) },
  ]);
  const t = s.turns[0];
  const texts = t.steps.filter((st) => st.k === "text");
  expect(texts.map((st) => [st.t, st.by])).toEqual([["Count first.", "msg_a"], ["Text first.", "msg_b"], ["No count.", "msg_c"]]);
  expect(texts.map((st) => responseOf(t, st.by)?.i ?? null)).toEqual([11, 22, null]);
  expect(responseOf(t, t.afterBy).i).toBe(44);
  const none = stepSheet(s, t, "msg_c");
  expect(none.blocks[0]).toEqual({ title: "This response", rows: [], note: "The session has no token count for the response that wrote this text" });
  expect(stepSheet(s, t, null).blocks[0].note).toBe("The session does not say which model response wrote this text");
  expect(stepSheet(s, t, "msg_a").blocks[0].note).toBe("The model response that wrote this text. One response can also make calls.");
});

test("an answer set apart before a call, and a note after an answer, each keep their own response", () => {
  const s = session([
    { k: "p", o: "human", t: "Go", ts: at(0) },
    // A marked answer, then a call: the answer is a step of its own kind (a final).
    { k: "t", t: "Here is the answer.", ts: at(1), a: 1, id: "msg_a" }, m("msg_a", 11, 0, 0, 1), { k: "u", n: "Bash", id: "toolu_1", in: "ls", ts: at(2) },
    // Another answer, then a note with no call between, then the last answer.
    { k: "t", t: "Second answer.", ts: at(3), a: 1, id: "msg_b" }, m("msg_b", 22, 0, 0, 2),
    { k: "t", t: "A note.", ts: at(4), id: "msg_c" }, m("msg_c", 33, 0, 0, 3),
    { k: "t", t: "Last answer.", ts: at(5), a: 1, id: "msg_d" }, m("msg_d", 44, 0, 0, 4), { k: "s", ts: at(6) },
  ]);
  const t = s.turns[0];
  expect(t.steps.filter((st) => st.k !== "group").map((st) => [st.k, st.t, responseOf(t, st.by)?.i ?? null])).toEqual([["final", "Here is the answer.", 11], ["final", "Second answer.", 22], ["text", "A note.", 33]]);
  expect(responseOf(t, t.afterBy).i).toBe(44);
  const rows = ledgerBuild([s], { agent: "claude" }).rows.filter((r) => r.by != null);
  expect(rows.map((r) => [r.lk, r.text, responseOf(t, r.by).i])).toEqual([["reply", "Here is the answer.", 11], ["reply", "Second answer.", 22], ["text", "A note.", 33], ["reply", "Last answer.", 44]]);
});

test("a text whose line names no response is the next count's: Codex writes a response's count after its text", () => {
  const s = session([
    { k: "ctx", m: "gpt-x", e: "medium" },
    { k: "p", o: "human", t: "Go", ts: at(0) },
    { k: "t", t: "Reading the file.", ts: at(1) }, { k: "u", n: "shell", id: "call_1", in: "cat a", ts: at(2) }, { k: "m", id: "t1000", ts: at(3), u: { i: 900, o: 100, cr: 0, cc: 0 }, w: 272000 },
    // A rate-limit update repeats the count before the next response's.
    { k: "m", id: "t1000", ts: at(4), u: { i: 900, o: 100, cr: 0, cc: 0 }, w: 272000 },
    { k: "t", t: "All done.", ts: at(5), a: 1 }, { k: "m", id: "t137100", ts: at(6), u: { i: 6000, o: 100, cr: 130000, cc: 0 }, w: 272000 }, { k: "d", ms: 6000, ts: at(6) },
  ]);
  const t = s.turns[0];
  const { rows } = ledgerBuild([s], { agent: "codex" });
  const text = rows.find((r) => r.lk === "text");
  const reply = rows.find((r) => r.lk === "reply");
  expect([text.by, reply.by]).toEqual([0, 1]);
  expect(rowsOf(stepSheet(s, t, text.by).blocks[0])["New input"]).toBe("900");
  // The tab says how the count was found, since the session does not name the response.
  expect(stepSheet(s, t, text.by).blocks[0].note).toBe("The next token count the session wrote after this text: this agent's session does not name the response a text is of.");
  expect(rowsOf(stepSheet(s, t, reply.by).blocks[0])).toMatchObject({ "New input": "6,000", "Cache read": "130,000", Context: "136k of 272k, 50% in this response's prompt" });
  // The turn's heading: how full the window was at the end of the turn.
  const now = turnSheet(s, t).blocks[0];
  expect(rowsOf(now).Context).toBe("136k of 272k, 50% at the end of the turn");
  expect(rowsOf(now).Model).toBe("gpt-x · medium");
  expect(contextText(136000, 272000)).toBe("136k of 272k, 50%");
  expect(contextText(0, 272000)).toBe(null);
});

test("a number has a comma between each three digits, whatever the engine's locale data", () => {
  expect([0, 7, 999, 1000, 12345, 123456, 1234567, 1234567890].map(num)).toEqual(["0", "7", "999", "1,000", "12,345", "123,456", "1,234,567", "1,234,567,890"]);
  expect(num(1999.6)).toBe("2,000");
});

test("a session with no token counts has no Usage tab, and one with counts has it on a heading and on the model's texts only", () => {
  // Cursor records no tokens.
  const cursor = session([{ k: "p", o: "human", t: "Go" }, { k: "t", t: "Reading." }, { k: "u", n: "Read" }, { k: "t", t: "Done." }, { k: "d", ms: 0 }]);
  expect(sessionCounted(cursor)).toBe(false);
  expect(turnSheet(cursor, cursor.turns[0])).toEqual({ blocks: [], none: "This agent's session records no token counts" });
  const tabsOf = (s, agent) => ledgerBuild([s], { agent }).rows.map((r) => [r.kind === "trh" ? "head" : r.lk, rowTabs(tabKind(r, Boolean(r.call)), { usage: sessionCounted(s) })]);
  expect(tabsOf(cursor, "cursor")).toEqual([["head", ["turn", "timing"]], ["you", []], ["text", ["message"]], ["tool", []], ["reply", ["message"]]]);
  expect(tabsOf(eight(1), "claude")).toEqual([["head", ["turn", "usage", "timing"]], ["you", []], ["text", ["message", "usage"]], ["tool", ["summary", "input", "result", "timing"]], ["reply", ["message", "usage"]]]);
});

test("a turn with no count in a session that has some says so, and the session block still shows", () => {
  const s = session([
    { k: "p", o: "human", t: "One", ts: at(0) }, m("msg_1", 5, 0, 0, 1), { k: "t", t: "Yes.", ts: at(1), a: 1, id: "msg_1" }, { k: "s", ts: at(1) },
    { k: "p", o: "human", t: "Two", ts: at(10) }, { k: "i", ts: at(11) },
  ]);
  const sheet = turnSheet(s, s.turns[1]);
  expect(sheet.blocks[0]).toEqual({ title: "This turn", rows: [], note: "The session has no token count for this turn" });
  expect(rowsOf(sheet.blocks[1])["New input"]).toBe("5");
  expect(turnUsage(s.turns[1]).responses).toBe(0);
});

test("the tab shown is the one picked for that kind of row where the row has it, and [ and ] go round its tabs", () => {
  expect(TAB_FIRST).toEqual({ turn: "turn", model: "message", call: "summary" });
  expect(tabNow(["turn", "usage"], "usage", "turn")).toBe("usage");
  // A pick this row does not have: the kind's opening tab.
  expect(tabNow(["turn"], "usage", "turn")).toBe("turn");
  expect(tabNow(["input", "result"], undefined, "result")).toBe("result");
  expect(stepTab("turn", 1, ["turn", "usage"])).toBe("usage");
  expect(stepTab("usage", 1, ["turn", "usage"])).toBe("turn");
  expect(stepTab("turn", -1, ["turn", "usage"])).toBe("usage");
  expect(stepTab("input", 1)).toBe("result");
});

// ---- through the extractors: a Claude Code and a Pi text carry their response's id ----
const lines = (list) => `${list.map((l) => JSON.stringify(l)).join("\n")}\n`;
function read(file, harness, env = {}) {
  const s = newSession("s", file);
  const r = parseChunk(execFileSync("sh", [join(core, "extract.sh"), file, "0", String(1 << 20), harness], { encoding: "utf8", env: { ...process.env, ...env } }));
  for (const e of r.events) apply(s, e);
  return { s, events: r.events };
}
const claudeLines = () => {
  const usage = (i, o) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  const a = (id, block, i, content, u, stop = null) => ({ type: "assistant", timestamp: at(i), apiBlockIndex: block, message: { id, model: "model-a", role: "assistant", stop_reason: stop, usage: u, content: [content] } });
  return [
    { type: "user", timestamp: at(0), uuid: "u-0001", message: { role: "user", content: "Run it" } },
    a("msg_one", 0, 1, { type: "thinking", thinking: "Let me see." }, usage(100, 9)),
    a("msg_one", 1, 2, { type: "text", text: "Running the tests." }, usage(100, 9)),
    a("msg_one", 2, 3, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "bun test" } }, usage(100, 9)),
    { type: "user", timestamp: at(4), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] } },
    a("msg_two", 0, 5, { type: "text", text: "All green." }, usage(250, 4), "end_turn"),
  ];
};
for (const [name, env] of [["jq", {}], ["Node, with no jq", { THREADS_NOJQ: "1" }]]) {
  test(`a Claude Code text carries its message's id through ${name}, so its row finds its response's count`, () => {
    const dir = mkdtempSync(join(tmpdir(), "threads-usage-"));
    const file = join(dir, "s.jsonl");
    writeFileSync(file, lines(claudeLines()));
    const { s, events } = read(file, "claude", env);
    expect(events.filter((e) => e.k === "t").map((e) => [e.t, e.id])).toEqual([["Running the tests.", "msg_one"], ["All green.", "msg_two"]]);
    const { rows } = ledgerBuild([s], { agent: "claude" });
    const by = Object.fromEntries(rows.filter((r) => r.by != null).map((r) => [r.text, responseOf(r.turn, r.by)?.i]));
    expect(by).toEqual({ "Running the tests.": 100, "All green.": 250 });
    // The context is the newest response's prompt, not the last key's: 250, written second.
    expect([turnUsage(s.turns[0]).context, sessionUsage(s, s.turns[0]).context, sessionStats(s.turns).context]).toEqual([250, 250, 250]);
  });
}
// Pi writes a message's text, calls and usage on one line, named by the line's id. An id of
// digits alone sorts first among an object's keys, so the mark is the id's own place there.
const piLines = () => {
  const usage = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { total: 0 } });
  const line = (id, parentId, i, message) => ({ type: "message", id, parentId, timestamp: at(i), message: { timestamp: Date.parse(at(i)), ...message } });
  const said = (content, stopReason, u) => ({ role: "assistant", content, api: "openai-completions", provider: "stub", model: "stub-1", usage: u, stopReason, thinkingLevel: "medium" });
  return [
    { type: "session", version: 3, id: "00000000-0000-4000-8000-000000000001", timestamp: at(0), cwd: "/work/demo" },
    line("a1b2c3d4", null, 0, { role: "user", content: "Run it" }),
    line("e5f60718", "a1b2c3d4", 1, said([{ type: "text", text: "Running the tests." }, { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "bun test" } }], "toolUse", usage(100, 9))),
    line("0a0b0c0d", "e5f60718", 2, { role: "toolResult", toolCallId: "call_1", toolName: "bash", content: [{ type: "text", text: "ok" }], isError: false }),
    line("12345678", "0a0b0c0d", 3, said([{ type: "text", text: "All green." }], "stop", usage(250, 4))),
  ];
};
for (const [name, env] of [["jq", {}], ["Node, with no jq", { THREADS_NOJQ: "1" }]]) {
  test(`a Pi text carries its line's id through ${name}, so its row finds its response's count`, () => {
    const dir = mkdtempSync(join(tmpdir(), "threads-usage-"));
    const file = join(dir, "s.jsonl");
    writeFileSync(file, lines(piLines()));
    const { s, events } = read(file, "pi", env);
    expect(events.filter((e) => e.k === "t").map((e) => [e.t, e.id])).toEqual([["Running the tests.", "e5f60718"], ["All green.", "12345678"]]);
    const { rows } = ledgerBuild([s], { agent: "pi" });
    // The second count's key is digits alone, so it is the first of the turn's counts in an
    // object's own order: a mark kept as a place would then read the other response's count.
    expect(Object.keys(s.turns[0].usage)).toEqual(["12345678", "e5f60718"]);
    expect(rows.filter((r) => r.by != null).map((r) => r.by)).toEqual(["e5f60718", "12345678"]);
    const by = Object.fromEntries(rows.filter((r) => r.by != null).map((r) => [r.text, responseOf(r.turn, r.by)?.i]));
    expect(by).toEqual({ "Running the tests.": 100, "All green.": 250 });
    // The context is the newest response's prompt, not the last key's: 250, written second.
    expect([turnUsage(s.turns[0]).context, sessionUsage(s, s.turns[0]).context, sessionStats(s.turns).context]).toEqual([250, 250, 250]);
  });
}
