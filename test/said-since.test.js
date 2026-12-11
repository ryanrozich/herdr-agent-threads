// bun test: what an agent has said since its last call is on screen while the turn runs. Seen
// beside Codex: a turn printed a message after its last command and went on working, a new
// message was typed meanwhile, and the pane showed the turn with "No final reply." and the
// agent's message nowhere. A text with no mark that it is the answer was drawn only once a call
// followed it or the turn ended, so the newest thing an agent said was missing for as long as
// it was the newest. It is now the running turn's newest step. Made-up sessions only.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, reply } from "../mods/agent-threads/core/turns.js";
import { pane, settleRows, setup, state } from "./render-harness.js";

setup();

const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
const ID = "00000000-0000-4000-8000-0000000000f9";
const FILES = {
  codex: `rollout-2026-11-01T09-00-00-${ID}.jsonl`,
  claude: `${ID}.jsonl`,
  pi: `2026-11-01T09-00-00-000Z_${ID}.jsonl`,
};
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const P1 = { k: "p", o: "human", t: "Set up the live test", ts: at(0) };
const P2 = { k: "p", o: "human", t: "Use the one in the vault", ts: at(30) };
const call = (i) => ({ k: "u", n: "exec_command", id: `c${i}`, in: "ls", ts: at(1 + i) });
const FIRST = "First I look at the test.";
const NEEDS = "The first live test needs a new token.";
const note = (t, s) => ({ k: "t", t, ts: at(s) });

// A pane beside the agent `name`, on a session of these events whose newest turn is selected.
async function shown(name, events) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-said-")), FILES[name]);
  writeFileSync(file, "");
  const { v, cx } = await pane(file);
  expect(v.agent().key).toBe(name);
  const s = newSession(ID, file);
  for (const e of events) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  state.terminals[0].status = "working";
  const draw = () => { v.rowsKey = null; v.sel = `0:${s.turns.length}`; settleRows(v, cx); return v.rows(); };
  return { v, s, draw };
}
// Each row of a turn as "kind: its text" (a text step's, a reply's), in order.
const parts = (rows, n) => rows.filter((r) => r.turn?.n === n && ["itext", "grp", "md", "noreply"].includes(r.kind)).map((r) => (r.kind === "grp" ? "grp" : `${r.kind}: ${r.src ?? ""}`));

test("a running turn shows what the agent said after its last call, beside every agent", async () => {
  for (const name of ["codex", "claude", "pi"]) {
    const { draw } = await shown(name, [P1, call(0), note(FIRST, 2), call(1), call(2), note(NEEDS, 20)]);
    expect(parts(draw(), 1)).toEqual(["grp", `itext: ${FIRST}`, "grp", `itext: ${NEEDS}`]);
  }
});

test("the text keeps its place and its key when a call follows it, and is the reply when the turn ends on it", async () => {
  const { s, draw } = await shown("codex", [P1, call(0), note(NEEDS, 20)]);
  const key = draw().find((r) => r.kind === "itext").key;
  apply(s, call(3));
  s.version++;
  const after = draw();
  expect(parts(after, 1)).toEqual(["grp", `itext: ${NEEDS}`, "grp"]);
  expect(after.filter((r) => r.kind === "itext").map((r) => r.key)).toEqual([key]);
  // The turn ends on a second text: that one is its reply, and is drawn once.
  apply(s, note("All set.", 40));
  apply(s, { k: "d", ms: 40000, ts: at(41) });
  s.version++;
  expect(reply(s.turns[0])).toBe("All set.");
  expect(draw().filter((r) => r.kind === "itext" && r.src === "All set.")).toEqual([]);
});

test("a marked answer is drawn as the reply only, and a note after it as a step", async () => {
  const { s, draw } = await shown("codex", [P1, call(0), { ...note("It rounds tax per line.", 5), a: 1 }]);
  expect(parts(draw(), 1)).toEqual(["grp", "md: It rounds tax per line."]);
  apply(s, note("Now I check the other totals.", 8));
  s.version++;
  const rows = parts(draw(), 1);
  expect(rows).toContain("itext: Now I check the other totals.");
  expect(rows.filter((x) => x.startsWith("md:"))).toEqual(["md: It rounds tax per line."]);
});

// The shape seen, through Codex's reader: a made-up rollout in Codex's line forms.
let ordinal = 0;
const line = (type, payload) => `${JSON.stringify({ timestamp: at(ordinal), ordinal: ordinal++, type, payload })}\n`;
const typed = (turn, text) => line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] })
  + line("event_msg", { type: "item_completed", turn_id: turn, item: { type: "UserMessage", content: [{ type: "text", text }] } });
const says = (text) => line("response_item", { type: "message", role: "assistant", phase: "commentary", content: [{ type: "output_text", text }] });
const runs = (id) => line("response_item", { type: "function_call", name: "exec_command", call_id: id, arguments: "{\"cmd\":\"ls\"}" })
  + line("response_item", { type: "function_call_output", call_id: id, output: "ok" });
function codexEvents(lines) {
  ordinal = 0;
  const file = join(mkdtempSync(join(tmpdir(), "threads-said-codex-")), FILES.codex);
  writeFileSync(file, [line("session_meta", { id: ID, cwd: "/home/dev/shop" }), line("event_msg", { type: "task_started", turn_id: "t1" }), ...lines].join(""));
  return parseChunk(execFileSync("sh", [extractor, file, "0", String(1 << 20), "codex"], { encoding: "utf8" })).events;
}

test("Codex: a message typed while a turn runs, with the agent's message written before it or after it, leaves that message on screen", async () => {
  const work = [typed("t1", P1.t), runs("c0"), says(FIRST), runs("c1"), runs("c2")];
  // Written before the typed message: the first turn's last text, its reply.
  const before = await shown("codex", codexEvents([...work, says(NEEDS), typed("t1", P2.t)]));
  expect(reply(before.s.turns[0])).toBe(NEEDS);
  expect(parts(before.draw(), 2)).toEqual([]);
  // Written after it (a response is written when it is whole): the running turn's newest step.
  const after = await shown("codex", codexEvents([...work, typed("t1", P2.t), says(NEEDS)]));
  expect(after.s.turns.map((t) => t.prompt)).toEqual([P1.t, P2.t]);
  expect(parts(after.draw(), 2)).toEqual([`itext: ${NEEDS}`]);
});
