// bun test: a session file that begins with a compaction in the middle of a turn. Claude Code writes
// such a file when it goes on in a new one: the summary first, then work with no prompt before it.
// That work is a row of its own, as other work that starts by itself. Made-up lines, read through
// the real extractors.
import { test, expect, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, nextChunk, reply } from "../mods/agent-threads/core/turns.js";
import { ledgerTurn } from "../mods/agent-threads/ledger.js";
import { kindWords, noticeTurn } from "../mods/agent-threads/core/words.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const extractor = join(import.meta.dir, "..", "mods/agent-threads/core/extract.sh");
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const base = (s) => ({ timestamp: at(s), sessionId: "00000000-0000-4000-8000-000000000001", version: "2.1.333" });
const compacted = (s) => [
  { ...base(s), type: "system", subtype: "compact_boundary", uuid: "00000000-0000-4000-9000-000000000001" },
  { ...base(s), type: "user", isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: "user", content: "Summary of the shelf so far." } },
];
const said = (s, id, block, stop = "tool_use") => ({ ...base(s), type: "assistant", message: { id, role: "assistant", model: "claude-opus-4-1", stop_reason: stop, content: [block], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
const think = (s, id) => said(s, id, { type: "thinking", thinking: "" });
const tool = (s, id, call) => said(s, id, { type: "tool_use", id: call, name: "Bash", input: { command: "ls shelf" } });
const text = (s, id, t) => said(s, id, { type: "text", text: t }, "end_turn");
const result = (s, call) => ({ ...base(s), type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "31 cups" }] }, toolUseResult: { stdout: "31 cups" } });
const took = (s, ms) => ({ ...base(s), type: "system", subtype: "turn_duration", durationMs: ms });
const prompt = (s, t) => ({ ...base(s), type: "user", promptId: "p", message: { role: "user", content: t } });

function read(lines) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-compacted-")), "s.jsonl");
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const s = newSession("s", file);
  for (let chunk = 1 << 20; chunk;) {
    const r = parseChunk(execFileSync("sh", [extractor, file, String(s.offset), String(chunk), "claude"], { encoding: "utf8" }));
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    chunk = nextChunk(s, r.used, chunk, 1 << 20);
  }
  return s;
}
// The same from events, as an extractor gives them.
const from = (...events) => { const s = newSession("s", "f"); for (const e of events) apply(s, e); return s; };
const C = { k: "c", ts: at(60) };
const count = (id, sec) => ({ k: "m", id, m: "claude-opus-4-1", ts: at(sec), u: { i: 10, o: 5, cr: 0, cc: 0 } });
const call = (id, sec) => ({ k: "u", n: "Bash", id, ts: at(sec), in: "ls shelf" });
const ask = (t, sec) => ({ k: "p", o: "human", t, ts: at(sec) });
const seen = (s) => s.turns.map((t) => [t.self ? t.sender.kind : t.prompt, t.ts, Object.keys(t.usage), t.tools]);
const rows = (s, i = 0) => ledgerTurn(s, s.turns[i], 0).steps.map((r) => [r.lk, r.lk === "tool" ? r.call : r.text, r.start]);

test("work that goes on after a compaction at the start of the file is a turn of its own", () => {
  // The lines kept from before the compaction stand after it with their own, earlier times.
  const s = read([...compacted(60), think(10, "m1"), tool(12, "m2", "toolu_1"), result(14, "toolu_1"), text(70, "m3", "The shelf has 31 cups."), took(71, 9000), prompt(90, "And the plates?"), text(95, "m4", "Seven.")]);
  expect(s.turns.map((t) => [t.n, t.prompt, reply(t), t.done])).toEqual([[1, "", "The shelf has 31 cups.", true], [2, "And the plates?", "Seven.", true]]);
  const [turn] = s.turns;
  expect([turn.self, noticeTurn(turn), kindWords(turn.sender)]).toEqual([true, true, "Conversation compacted"]);
  // It began with the first line of its work, not with the later line of the compaction.
  expect([turn.ts, s.startedAt]).toEqual([Date.parse(at(10)), Date.parse(at(10))]);
  expect(rows(s)).toEqual([["agent", "Conversation compacted", 0], ["tool", "toolu_1", 2000], ["reply", "The shelf has 31 cups.", 60000]]);
  // Each response's count is in it, that of the thinking before the first call too.
  expect(Object.keys(turn.usage)).toEqual(["m1", "m2", "m3"]);
  expect(turn.durationMs).toBe(9000);
});

test("while that work is under way its turn is open", () => {
  const s = read([...compacted(60), tool(61, "m1", "toolu_1")]);
  expect(s.turns.map((t) => [t.tools, t.done, s.open.length])).toEqual([[1, false, 1]]);
});

test("a compaction with no work after it makes no turn, and one inside a turn stays in it", () => {
  expect(read(compacted(60)).turns).toEqual([]);
  // Only a count, as after thinking that was cut off.
  expect(read([...compacted(60), think(61, "m1")]).turns).toEqual([]);
  const s = read([...compacted(60), think(61, "m1"), prompt(62, "Count the cups"), text(63, "m2", "31.")]);
  expect(s.turns.map((t) => [t.prompt, Boolean(t.self), reply(t), Object.keys(t.usage)])).toEqual([["Count the cups", false, "31.", ["m2"]]]);
  const inside = read([prompt(1, "Count the cups"), tool(2, "m1", "toolu_1"), ...compacted(60), text(63, "m2", "31.")]);
  expect(inside.turns.map((t) => [t.prompt, t.compactions, reply(t)])).toEqual([["Count the cups", 1, "31."]]);
  const between = read([prompt(1, "Count the cups"), text(2, "m1", "31."), took(3, 2000), ...compacted(60), prompt(62, "And the plates?"), text(63, "m2", "Seven.")]);
  expect(between.turns.map((t) => [t.prompt, reply(t)])).toEqual([["Count the cups", "31."], ["And the plates?", "Seven."]]);
});

test("a skill's own turn stays the skill's when a compaction comes before its first step", () => {
  const s = read([prompt(1, "<command-message>tidy</command-message>\n<command-name>/tidy</command-name>"), ...compacted(60), tool(61, "m1", "toolu_1"), text(63, "m2", "Tidy.")]);
  expect(s.turns.map((t) => [Boolean(t.self), t.prompt.startsWith("/tidy"), reply(t)])).toEqual([[false, true, "Tidy."]]);
});

test("the turn starts with the first line of its work, and keeps every count before it", () => {
  expect(seen(from(C, call("toolu_1", 61)))).toEqual([["compacted", Date.parse(at(61)), [], 1]]);
  expect(seen(from(C, count("m1", 61), count("m2", 63), call("toolu_1", 65)))).toEqual([["compacted", Date.parse(at(61)), ["m1", "m2"], 1]]);
  // Compacted twice before the first work.
  expect(seen(from(C, count("m1", 61), { ...C, ts: at(62) }, call("toolu_1", 65)))).toEqual([["compacted", Date.parse(at(61)), ["m1"], 1]]);
});

test("an error or thinking alone makes no turn, and an error before the work is the turn's", () => {
  const none = { k: "e", t: "No response requested." };
  expect(seen(from(C, none, { k: "s", ts: at(61) }, ask("Count the cups", 62)))).toEqual([["Count the cups", Date.parse(at(62)), [], 0]]);
  // Only the export and the Thinking tab read thinking; they number the turns as the pane does.
  expect(seen(from(C, { k: "h", t: "Hm.", ts: at(61) }, count("m1", 61), ask("Count the cups", 62)))).toEqual([["Count the cups", Date.parse(at(62)), [], 0]]);
  expect(from(C, none, call("toolu_1", 65)).turns.map((t) => t.errors)).toEqual([["No response requested."]]);
});

test("an end right after the compaction leaves the work its turn, and a stop does not", () => {
  for (const end of [{ k: "s", ts: at(61) }, { k: "d", ms: 9000, ts: at(61) }]) {
    const s = from(C, end, call("toolu_1", 65));
    expect([seen(s), s.turns[0]?.durationMs]).toEqual([[["compacted", Date.parse(at(65)), [], 1]], 0]);
  }
  expect(from(C, { k: "i", ts: at(61) }, call("toolu_1", 65)).turns).toEqual([]);
});

test("what ended before any work is not part of later work", () => {
  // A local command five hours on, whose work is its own.
  const later = [{ k: "p", o: "human", cmd: 1, t: "/tidy", ts: at(18000) }, call("toolu_1", 18001)];
  for (const end of [{ k: "s", ts: at(62) }, { k: "d", ms: 9000, ts: at(62) }]) {
    expect(seen(from(C, count("m1", 61), { k: "e", t: "Overloaded." }, end, ...later))).toEqual([["/tidy", Date.parse(at(18000)), [], 1]]);
  }
});

test("a read with thinking gives the turn the time the pane has", () => {
  const work = [{ k: "t", t: "31.", ts: at(65) }, count("m1", 66)];
  const [plain, full] = [from(C, ...work), from(C, { k: "h", t: "Hm.", ts: at(61) }, ...work)];
  expect([seen(plain), seen(full)]).toEqual([[["compacted", Date.parse(at(65)), ["m1"], 0]], [["compacted", Date.parse(at(65)), ["m1"], 0]]]);
});

test("a compaction leaves work that already waits its own name, and between turns it starts none", () => {
  expect(seen(from({ k: "w", o: "goal", ts: at(1) }, C, call("toolu_1", 65)))).toEqual([["goal", Date.parse(at(1)), [], 1]]);
  const s = from(ask("Count the cups", 1), { k: "t", t: "31.", ts: at(2) }, { k: "d", ms: 1000, ts: at(3) }, C, count("m2", 61));
  expect([s.turns.length, s.pendingSelf]).toEqual([1, null]);
});
