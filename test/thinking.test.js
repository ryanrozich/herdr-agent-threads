// bun test: the Inspector detail's Thinking tab as data (core/thinking.js): one turn's thinking
// read from a session with the real extractor, by the Inspector's cell, with what the agent
// withheld counted and nothing kept of the turns before. Made-up transcript lines only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, nextChunk } from "../mods/agent-threads/core/turns.js";
import { ledgerBuild } from "../mods/agent-threads/core/ledger.js";
import { readThinking, turnThinking, mayThink, thinkingView, heldText, emptyThinking, keepsThinking, showsThinking, shed } from "../mods/agent-threads/core/thinking.js";
import { pageNow } from "../mods/agent-threads/pagepane.js";
import { rowTabs } from "../mods/agent-threads/detail.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const extractor = join(root, "mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-think-"));
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const user = (s, text) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: text } });
const said = (s, id, content, stop = "tool_use") => ({ type: "assistant", timestamp: at(s), sessionId: "s", message: { id, role: "assistant", model: "model-a", content, stop_reason: stop } });
const result = (s, id) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
const think = (text) => ({ type: "thinking", thinking: text });
const withheld = () => ({ type: "redacted_thinking", data: "xxxx" });
const text = (t) => ({ type: "text", text: t });
const use = (id, name) => ({ type: "tool_use", id, name, input: { command: "ls" } });
const write = (name, lines) => { const f = join(dir, name); writeFileSync(f, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`); return f; };
// Forty lines of thinking in two blocks.
const A = Array.from({ length: 25 }, (_, i) => `first block, line ${i + 1}`).join("\n");
const B = Array.from({ length: 15 }, (_, i) => `second block, line ${i + 1}`).join("\n");
// Three turns. The second: two thinking blocks then a text and a call; thinking, no text, a
// call; a call with no thinking; three withheld blocks then a text; then thinking and the reply.
const LINES = [
  user(0, "First"), said(1, "m0", [think("An earlier turn's thought."), text("Done one.")], "end_turn"),
  user(100, "Second"),
  said(101, "m1", [think(A), think(B), text("Looking."), use("t1", "Read")]), result(102, "t1"),
  said(103, "m2", [think("Straight to a command."), use("t2", "Bash")]), result(104, "t2"),
  said(105, "m3", [use("t3", "Edit")]), result(106, "t3"),
  said(107, "m4", [withheld(), withheld(), withheld(), text("A note."), use("t4", "Bash")]), result(108, "t4"),
  said(109, "m5", [think("Before the answer."), text("All done.")], "end_turn"),
  user(200, "Third"), said(201, "m6", [think("A later turn's thought."), text("Done three.")], "end_turn"),
];
const FILE = write("claude.jsonl", LINES);
// The extractor on a file, with or without thinking, counting its runs.
function reader(file, harness = "claude", reasoning = true) {
  const r = { runs: 0, offsets: [], read: async (offset, chunk) => { r.runs++; r.offsets.push(offset); return execFileSync("sh", [extractor, file, String(offset), String(chunk), harness, ...(reasoning ? ["reasoning"] : [])], { encoding: "utf8" }); } };
  return r;
}
// The session as the pane reads it: no thinking kept.
function plain(file, harness = "claude") {
  const s = newSession("s", file);
  const base = 1 << 20;
  let chunk = base;
  for (let g = 0; g < 1000 && chunk; g++) {
    const r = parseChunk(execFileSync("sh", [extractor, file, String(s.offset), String(chunk), harness], { encoding: "utf8" }));
    s.size = r.size;
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    chunk = nextChunk(s, r.used, chunk, base);
  }
  return s;
}
const cellOf = (r) => Number(r.key.split(":").pop());

test("one turn's thinking is read by the Inspector's own rows: a text's two blocks in order, a call's with no text before it, and the reply's", async () => {
  const s = plain(FILE);
  // The pane's reader keeps none of it.
  expect(JSON.stringify(s.turns)).not.toContain("first block");
  const rows = ledgerBuild([s], { agent: "claude" }).rows.filter((r) => r.kind === "tr" && r.turn.n === 2);
  expect(rows.map((r) => [r.lk, r.tool ?? r.text])).toEqual([["you", "Second"], ["text", "Looking."], ["tool", "Read"], ["tool", "Bash"], ["tool", "Edit"], ["text", "A note."], ["tool", "Bash"], ["reply", "All done."]]);
  const got = await readThinking({ read: reader(FILE).read, ts: s.turns[1].ts });
  expect(got.found).toBe(true);
  const of = (i) => thinkingView({ st: "ok", ...got }, cellOf(rows[i]));
  // The 40 lines, in order.
  expect(of(1)).toEqual({ st: "ok", text: `${A}\n\n${B}`, held: 0, note: null, empty: null });
  expect(of(1).text.split("\n").filter(Boolean).length).toBe(40);
  // The Read came after the text, so its step's thinking is the text's; the Bash thought first.
  expect(of(2).empty.title).toBe("No thinking before this step");
  expect(of(3)).toEqual({ st: "ok", text: "Straight to a command.", held: 0, note: null, empty: null });
  expect(of(4)).toEqual({ st: "none", text: "", held: 0, note: null, empty: emptyThinking() });
  expect(of(7)).toEqual({ st: "ok", text: "Before the answer.", held: 0, note: null, empty: null });
  // Nothing of the turns around it.
  expect(JSON.stringify([...got.cells])).not.toMatch(/earlier turn|later turn/);
});

test("thinking with no text says why, and gives the setting only where one can help", async () => {
  const s = plain(FILE);
  const rows = ledgerBuild([s], { agent: "claude" }).rows.filter((r) => r.kind === "tr" && r.turn.n === 2);
  const got = await readThinking({ read: reader(FILE).read, ts: s.turns[1].ts });
  // The turn has thinking with text elsewhere, so summaries are on: no setting is offered.
  const seen = thinkingView({ st: "ok", ...got }, cellOf(rows[5]));
  expect(seen).toMatchObject({ st: "ok", text: "", held: 3, note: null, empty: { title: "No summary for this step", fix: null } });
  expect(seen.empty.why).toContain("3 thinking blocks");
  // None in the turn has text: the setting, in the file of the machine the session runs on.
  const bare = { st: "ok", found: true, cells: new Map([[1, { text: "", held: 1 }]]) };
  const claude = thinkingView(bare, 1).empty;
  expect(claude.fix).toEqual({ lead: "To see thinking in later turns, add this setting, if it is not there, to ~/.claude/settings.json:", code: '"showThinkingSummaries": true' });
  expect(claude.why).toContain("one thinking block");
  expect(JSON.parse(`{${claude.fix.code}}`)).toEqual({ showThinkingSummaries: true });
  expect(thinkingView(bare, 1, "claude", "m1").empty.fix.lead).toContain("~/.claude/settings.json on m1:");
  const codex = thinkingView(bare, 1, "codex", "m1").empty;
  expect([codex.fix.code, codex.fix.lead.includes("~/.codex/config.toml on m1:")]).toEqual(['model_reasoning_summary = "auto"', true]);
  // The setting may be on already and the step from before it: the tab cannot tell, so it says
  // both and never that the setting is off.
  expect(claude.why).toBe("The session has one thinking block here, but only as an encrypted copy that can't be read. Claude sends a readable summary only when Claude Code asks for it, and the setting for that is off by default.");
  expect(claude.foot).toBe("If it is on already, this step may be older than the change, and it stays empty. If new steps are empty too, start a new session. Some can still come without a summary, and the setting has no effect on claude -p runs.");
  expect(codex.fix.lead).toBe("To ask for summaries in new chats, add this line, if it is not there, at the top of ~/.codex/config.toml on m1:");
  expect(codex.foot).toBe("If it is set already, this step may be older than the change, or its chat may be: a chat that is open keeps the setting it started with. Newer Codex versions ask OpenAI models without the setting. This step stays empty, and some new ones can still come without a summary.");
  // No thinking at all: no setting is blamed, for either agent.
  for (const h of ["claude", "codex"]) expect(thinkingView(bare, 2, h).empty).toMatchObject({ title: "No thinking before this step", fix: null });
  // Text and blocks with none in one step: the text, then the count.
  expect(thinkingView({ st: "ok", found: true, cells: new Map([[1, { text: "Some.", held: 2 }]]) }, 1)).toMatchObject({ text: "Some.", note: "And 2 thinking blocks with no text in the session", empty: null });
  expect(heldText(1)).toBe("And 1 thinking block with no text in the session");
});

test("a read stops once the turn is whole, finds a turn by its number where the session has no times, and says when the turn is gone", async () => {
  const s = plain(FILE);
  // Chunks of 600 bytes: the first turn is whole within the first, and the read ends before the file does.
  const small = reader(FILE);
  const first = await readThinking({ read: small.read, ts: s.turns[0].ts, base: 600 });
  expect([...first.cells.values()].map((c) => c.text)).toEqual(["An earlier turn's thought."]);
  const all = reader(FILE);
  await readThinking({ read: all.read, ts: s.turns[2].ts, base: 600 });
  expect(small.runs).toBeLessThan(all.runs);
  const byN = await readThinking({ read: reader(FILE).read, n: 3 });
  expect([...byN.cells.values()].map((c) => c.text)).toEqual(["A later turn's thought."]);
  expect(await readThinking({ read: reader(FILE).read, ts: "2020-01-01T00:00:00.000Z" })).toEqual({ found: false, cells: new Map() });
  expect(thinkingView({ st: "ok", found: false, cells: new Map() }, 1).note).toBe("The session no longer has this turn");
  // A read told to stop answers nothing.
  expect(await readThinking({ read: reader(FILE).read, n: 3, alive: () => false })).toBe(null);
  expect([thinkingView(null, 1).note, thinkingView({ st: "wait" }, 1).note, thinkingView({ st: "err" }, 1).note]).toEqual(["Reading…", "Reading…", "Couldn't read the thinking from the session"]);
});

test("a Codex session's reasoning summary is its step's thinking, and an empty one is withheld", async () => {
  let ord = 0;
  const line = (s, type, payload) => ({ timestamp: at(s), ordinal: ord++, type, payload });
  const f = join(dir, "rollout-2026-11-01T09-00-00-00000000-0000-4000-8000-000000000001.jsonl");
  writeFileSync(f, `${[
    line(0, "session_meta", { id: "00000000-0000-4000-8000-000000000001", cwd: "/work/demo" }),
    line(0, "turn_context", { model: "model-b", effort: "medium" }),
    line(1, "event_msg", { type: "item_completed", turn_id: "turn-0001", item: { type: "UserMessage", content: [{ type: "text", text: "Fix it" }] } }),
    line(2, "response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Check the test first." }] }),
    line(3, "response_item", { type: "function_call", name: "shell", call_id: "c1", arguments: JSON.stringify({ cmd: "ls" }) }),
    line(4, "response_item", { type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: "ok", metadata: { exit_code: 0, duration_seconds: 1 } }) }),
    line(5, "response_item", { type: "reasoning", summary: [], encrypted_content: "xxxx" }),
    line(6, "response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Fixed." }] }),
    line(7, "event_msg", { type: "task_complete", duration_ms: 6000 }),
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  const s = plain(f, "codex");
  const rows = ledgerBuild([s], { agent: "codex" }).rows.filter((r) => r.kind === "tr");
  const got = await readThinking({ read: reader(f, "codex").read, ts: s.turns[0].ts });
  const by = Object.fromEntries(rows.map((r) => [r.tool ?? r.text, thinkingView({ st: "ok", ...got }, cellOf(r), "codex")]));
  expect(by.shell).toMatchObject({ text: "Check the test first.", held: 0 });
  expect(by["Fixed."]).toMatchObject({ text: "", held: 1, note: null, empty: { title: "No summary for this step", fix: null } });
});

// A turn from events, as the pane reads it (no thinking) and as a read with reasoning does.
const both = (events) => {
  const mk = (keep) => { const s = newSession("s", "/x/s.jsonl"); for (const e of events) if (keep || e.k !== "h") apply(s, { ...e }); return s; };
  return [mk(false), mk(true)];
};
const H = (t) => ({ k: "h", t });
const W = () => ({ k: "h", w: 1 });
const P = (t = "Go", s = 0) => ({ k: "p", o: "human", t, ts: at(s) });
const T = (t, a) => ({ k: "t", t, ...(a ? { a: 1 } : {}) });
const U = (id, n = "Bash") => [{ k: "u", n, id, in: "x" }, { k: "x", id, f: false }];
const D = { k: "d", ms: 1000 };

test("every row that has thinking is a row that has the tab, and each thinking is on the row it came before", () => {
  const cases = {
    "a text, its call, then calls that thought first": [P(), H("h1"), T("Looking."), H("h1b"), ...U("a"), H("h2"), ...U("b"), ...U("c"), W(), ...U("d"), H("h3"), T("Done.", true), D],
    // The answer keeps what came before it; what came after it is the call's.
    "a call after a marked answer": [P(), H("h1"), T("Answer one", true), H("h2"), ...U("a"), H("h3"), T("Answer two", true), D],
    "a subagent's call among others": [P(), H("h1"), ...U("a"), H("h2"), ...U("g", "Task"), H("h3"), ...U("b"), T("Done.", true), D],
    "a note after an answer, then another answer": [P(), H("h1"), T("Answer", true), H("h2"), T("A note."), H("h3"), T("Final", true), D],
    "a turn that ends on thinking": [P(), H("h1"), ...U("a"), H("lost"), D],
    "an interrupted turn": [P(), H("h1"), T("Looking."), ...U("a"), H("h2"), { k: "u", n: "Bash", id: "b", in: "x" }, { k: "i" }],
  };
  for (const [name, ev] of Object.entries(cases)) {
    const [plain, full] = both(ev);
    expect([name, plain.turns.length, full.turns.length]).toEqual([name, 1, 1]);
    const rows = ledgerBuild([plain], { agent: "claude" }).rows.filter((r) => r.kind === "tr");
    const cells = turnThinking(full.turns[0]);
    for (const [cell, c] of cells) {
      const row = rows.find((r) => cellOf(r) === cell);
      // A row of the model's or a call, and one mayThink gives the tab.
      expect([name, cell, c.text, row?.lk === "text" || row?.lk === "reply" || Boolean(row?.tool), mayThink(plain.turns[0], cell)]).toEqual([name, cell, c.text, true, true]);
    }
    if (name.startsWith("a text, its call")) {
      const by = Object.fromEntries(rows.map((r) => [r.call ?? r.text, cells.get(cellOf(r)) ?? null]));
      expect(by).toMatchObject({ "Looking.": { text: "h1\n\nh1b", held: 0 }, a: null, b: { text: "h2", held: 0 }, c: null, d: { text: "", held: 1 }, "Done.": { text: "h3", held: 0 } });
      // The call straight after the text has no tab; the others do.
      expect(rows.filter((r) => r.tool).map((r) => mayThink(plain.turns[0], cellOf(r)))).toEqual([false, true, true, true]);
    }
    if (name.startsWith("a call after a marked")) {
      const call = rows.find((r) => r.tool);
      expect([cells.get(cellOf(call)), mayThink(plain.turns[0], cellOf(call))]).toEqual([{ text: "h2", held: 0 }, true]);
    }
    if (name.startsWith("a turn that ends")) expect(JSON.stringify([...cells])).not.toContain("lost");
  }
});

test("thinking before a text the reader dropped is the next call's text, not counted as withheld, and a call past the ones a step names has none shown", () => {
  // 153 rounds of thinking, a text and a call: the reader keeps 300 steps, so the last texts go.
  const ev = [P()];
  for (let i = 0; i < 153; i++) ev.push(H(`thought ${i}`), T(`Text ${i}.`), ...U(`c${i}`));
  ev.push(H("last"), T("Done.", true), D);
  const [plain, full] = both(ev);
  expect(plain.turns[0].stepsDropped).toBeGreaterThan(0);
  const rows = ledgerBuild([plain], { agent: "claude" }).rows.filter((r) => r.kind === "tr");
  const cells = turnThinking(full.turns[0]);
  const held = [...cells.values()].filter((c) => c.held);
  expect(held).toEqual([]);
  // The call after a dropped text carries that text's thinking, and has the tab.
  const late = rows.find((r) => r.call === "c152");
  expect([cells.get(cellOf(late))?.text, mayThink(plain.turns[0], cellOf(late))]).toEqual(["thought 152", true]);
  // 205 calls in one step, thinking before the 202nd: the step names 200, so that one has no row.
  const many = [P()];
  for (let i = 0; i < 205; i++) many.push(...(i === 201 ? [H("for call 202")] : []), ...U(`m${i}`));
  many.push(T("Done.", true), D);
  const [, f2] = both(many);
  expect(JSON.stringify([...turnThinking(f2.turns[0])])).not.toContain("for call 202");
});

test("a turn is found among turns that share its time, by its prompt and its number, and thinking with no prompt does not move the count", async () => {
  const out = (r) => [...(r?.cells ?? [])].map(([, c]) => c.text);
  // Two prompts in the same second.
  const f = write("same.jsonl", [user(0, "one"), said(0, "a1", [think("h-one"), text("A.")], "end_turn"), user(0, "two"), said(0, "a2", [think("h-two"), text("B.")], "end_turn")]);
  const s = plain(f);
  expect(s.turns.map((t) => t.ts)).toEqual([s.turns[0].ts, s.turns[0].ts]);
  expect(out(await readThinking({ read: reader(f).read, ts: s.turns[1].ts, prompt: s.turns[1].prompt, n: 2 }))).toEqual(["h-two"]);
  expect(out(await readThinking({ read: reader(f).read, ts: s.turns[0].ts, prompt: s.turns[0].prompt, n: 1 }))).toEqual(["h-one"]);
  // The same prompt twice in one second: the number tells them apart.
  const g = write("twice.jsonl", [user(0, "again"), said(0, "a1", [think("first"), text("A.")], "end_turn"), user(0, "again"), said(0, "a2", [think("second"), text("B.")], "end_turn")]);
  const sg = plain(g);
  expect(out(await readThinking({ read: reader(g).read, ts: sg.turns[1].ts, prompt: "again", n: 2 }))).toEqual(["second"]);
  expect(out(await readThinking({ read: reader(g).read, ts: sg.turns[0].ts, prompt: "again", n: 1 }))).toEqual(["first"]);
});

test("the pager reads the text the detail shows, Input or Output, and nothing under Summary, Timing or Thinking", () => {
  const pages = { key: "k", input: { id: "in" }, result: { id: "out" } };
  // tab: the tab the frame found the detail shows (main.js trajFrame); dtab: the one picked.
  const of = (dtab, tab) => pageNow({ dtab, dpage: pages, dwant: { key: "k", ...(tab ? { tab, tabFor: dtab } : {}) } })?.id ?? null;
  expect([of("result", "result"), of("input", "input")]).toEqual(["out", "in"]);
  // No pick, before a frame and after it, and Thinking picked on a call that has none: the detail shows Summary.
  expect([of(undefined), of(undefined, "summary"), of("thinking", "summary")]).toEqual([null, null, null]);
  // A tab of figures, or Thinking, is shown: no text of the call is, so none is paged.
  expect([of("timing", "timing"), of("thinking", "thinking")]).toEqual([null, null]);
  // A pick made since the frame: the tab noted was for the pick before, so the new pick is read by.
  expect(pageNow({ dtab: "input", dpage: pages, dwant: { key: "k", tab: "timing", tabFor: "timing" } })?.id).toBe("in");
});

test("a turn the read has passed keeps its time, prompt and place, and lets go of its steps, texts and counts", () => {
  const s = newSession("s", "");
  for (const e of [{ k: "p", o: "human", t: "Go", ts: at(0) }, { k: "h", t: "A thought." }, { k: "t", t: "Looking.", ts: at(1), id: "m1" }, { k: "u", n: "Bash", id: "c1", in: "ls", ts: at(2) }, { k: "x", id: "c1", ts: at(3), f: false },
    { k: "m", id: "m1", u: { i: 5, o: 6, cr: 0, cc: 0 } }, { k: "t", t: "Done.", ts: at(4), a: 1, id: "m2" }, { k: "d", ms: 5000, ts: at(5) }]) apply(s, e);
  const turn = s.turns[0];
  expect([turn.steps.length > 0, Object.keys(turn.usage).length, turn.after.length > 0]).toEqual([true, 1, true]);
  shed(turn);
  expect([turn.n, turn.ts, turn.prompt]).toEqual([1, Date.parse(at(0)), "Go"]);
  expect([turn.steps, [...turn.after], turn.usage, turn.toolNames, turn.reasoning ?? [], turn.latest]).toEqual([[], [], {}, {}, [], ""]);
});

test("thinking is read for Claude Code, Codex, OpenCode and Pi, and every agent has the tab, on the model's texts and on calls", () => {
  expect(["claude", "codex", "pi", "opencode", "antigravity", "cursor"].map(keepsThinking)).toEqual([true, true, true, true, false, false]);
  expect(["claude", "codex", "pi", "opencode", "antigravity", "cursor"].every(showsThinking)).toBe(true);
  expect(rowTabs("model", { usage: true, thinking: true })).toEqual(["message", "usage", "thinking"]);
  expect(rowTabs("call", { thinking: true })).toEqual(["summary", "input", "result", "timing", "thinking"]);
  expect(rowTabs("turn", { usage: true, thinking: true })).toEqual(["turn", "usage", "timing"]);
  expect([rowTabs("model", {}), rowTabs("call", {})]).toEqual([["message"], ["summary", "input", "result", "timing"]]);
  expect(turnThinking(null)).toEqual(new Map());
});

// ---- the read starts at the turn's own line (extract.sh seek) ----
const extractSh = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
const seeker = (file) => { const x = { asked: [] }; x.seek = async (iso) => { x.asked.push(iso); return execFileSync("sh", [extractSh, file, "0", "0", "claude", "seek", iso], { encoding: "utf8" }); }; return x; };
// A thinking block as a current Claude model writes it with no summary asked for: an empty
// text and a signature.
const empty = () => ({ type: "thinking", thinking: "", signature: "c2lnbmVk" });
// 40 turns, each with a result of 100,000 characters, so the file is about 4 MB: turn 38 has
// two blocks with no text before its text and a thought with text before its reply.
const LONG = write("long.jsonl", Array.from({ length: 40 }, (_, i) => [
  user(i * 100, `Prompt ${i + 1}`),
  said(i * 100 + 1, `l${i}a`, [...(i === 37 ? [empty(), empty()] : [think(`Thought ${i + 1}.`)]), text(`Looking ${i + 1}.`), use(`toolu_l${i}`, "Bash")]),
  { type: "user", timestamp: at(i * 100 + 2), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_l${i}`, content: "x".repeat(100000) }] } },
  said(i * 100 + 3, `l${i}b`, [think(`Sum ${i + 1}.`), text(`Done ${i + 1}.`)], "end_turn"),
]).flat());

test("the extractor's seek answers the byte where the first line with a time starts, null with none, and refuses what is not a time", () => {
  const ask = (iso) => JSON.parse(execFileSync("sh", [extractSh, LONG, "0", "0", "claude", "seek", iso], { encoding: "utf8" }).trim());
  expect(ask(at(0))).toEqual({ k: "seek", offset: 0 });
  const got = ask(at(3700));
  const bytes = readFileSync(LONG);
  expect(got.offset).toBeGreaterThan(3_000_000);
  expect([bytes[got.offset - 1], JSON.parse(bytes.subarray(got.offset, bytes.indexOf(10, got.offset)).toString()).message.content]).toEqual([10, "Prompt 38"]);
  expect(ask("2031-01-01T00:00:00.000Z")).toEqual({ k: "seek", offset: null });
  expect(JSON.parse(execFileSync("sh", [extractSh, join(dir, "none.jsonl"), "0", "0", "claude", "seek", at(0)], { encoding: "utf8" }).trim())).toEqual({ k: "missing" });
  let code = 0;
  try { execFileSync("sh", [extractSh, LONG, "0", "0", "claude", "seek", 'x" /etc'], { stdio: "pipe" }); } catch (e) { code = e.status; }
  expect(code).toBe(2);
});

test("with a seek, a late turn of a long session is read from its own line in one chunk, to the same answer as the read from the top", async () => {
  const s = plain(LONG);
  const turn = s.turns[37];
  const top = reader(LONG);
  const whole = await readThinking({ read: top.read, ts: turn.ts, prompt: turn.prompt, n: 38 });
  const near = reader(LONG);
  const sk = seeker(LONG);
  const got = await readThinking({ read: near.read, seek: sk.seek, ts: turn.ts, prompt: turn.prompt, n: 38 });
  expect([...got.cells]).toEqual([...whole.cells]);
  expect([...got.cells]).toEqual([[1, { text: "", held: 2 }], [3, { text: "Sum 38.", held: 0 }]]);
  expect([sk.asked, near.offsets.length, near.offsets[0] > 3_000_000, top.offsets.length > near.offsets.length]).toEqual([[at(3700)], 1, true, true]);
  // Blocks with no text beside one that has some, and the thought with text is shown.
  expect(thinkingView({ st: "ok", ...got }, 1).empty.title).toBe("No summary for this step");
  expect(thinkingView({ st: "ok", ...got }, 3)).toMatchObject({ text: "Sum 38.", note: null });
});

test("a seek that finds no line, fails, or lands where the turn is not, leaves the read to the top of the file", async () => {
  const s = plain(LONG);
  const turn = s.turns[37];
  const want = [[1, { text: "", held: 2 }], [3, { text: "Sum 38.", held: 0 }]];
  const none = reader(LONG);
  expect([...(await readThinking({ read: none.read, seek: async () => '{"k":"seek","offset":null}\n', ts: turn.ts, prompt: turn.prompt, n: 38 })).cells]).toEqual(want);
  expect(none.offsets[0]).toBe(0);
  const thrown = reader(LONG);
  expect([...(await readThinking({ read: thrown.read, seek: async () => { throw new Error("no"); }, ts: turn.ts, prompt: turn.prompt, n: 38 })).cells]).toEqual(want);
  // A line past the turn: not found from there, so the whole file is read.
  const past = reader(LONG);
  const later = JSON.parse(execFileSync("sh", [extractSh, LONG, "0", "0", "claude", "seek", at(3900)], { encoding: "utf8" }).trim()).offset;
  expect([...(await readThinking({ read: past.read, seek: async () => JSON.stringify({ k: "seek", offset: later }), ts: turn.ts, prompt: turn.prompt, n: 38 })).cells]).toEqual(want);
  expect([past.offsets[0], past.offsets.includes(0)]).toEqual([later, true]);
  // A turn with no time asks for no seek.
  const sk = seeker(LONG);
  await readThinking({ read: reader(LONG).read, seek: sk.seek, prompt: turn.prompt, n: 38 });
  expect(sk.asked).toEqual([]);
});
