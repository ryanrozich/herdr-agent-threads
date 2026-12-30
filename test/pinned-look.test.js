// bun test: a pane pinned to a session (picked from the chooser, or opened on the file) beside a
// terminal of an agent that keeps its transcript open. The folder watch says nothing until the
// file is closed, and the harness's watch says nothing at all, so what shows here is what the
// pane's own 3 s look read (TRD-147).
import { test, expect } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, pane, settle, fixture, H } from "./render-harness.js";

setup();

const ID = "00000000-0000-7000-8000-000000000001";
let second = 0;
const line = (type, payload) => `${JSON.stringify({ timestamp: `2026-01-02T03:00:${String(second++ % 60).padStart(2, "0")}.000Z`, type, payload })}\n`;
const prompt = (turn, text) => line("event_msg", { type: "item_completed", turn_id: turn, item: { type: "UserMessage", content: [{ type: "text", text }] } });
const say = (text) => line("response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] });
const done = () => line("event_msg", { type: "task_complete", duration_ms: 1000 });

function rollout() {
  const file = join(mkdtempSync(join(tmpdir(), "threads-pinned-look-")), `rollout-2026-01-02T03-00-00-${ID}.jsonl`);
  writeFileSync(file, line("session_meta", { id: ID, cwd: "/home/dev/shop" }) + prompt("turn-0001", "Why does the cart test fail?") + say("It rounds tax per line.") + done());
  return file;
}

// The terminal beside the pane runs Codex, with this status (none: it reports no status).
function codexTerminal(status) {
  H.state.terminals[0] = { address: "t4", name: "codex", ...(status ? { status } : {}) };
  H.state.panes[0].program = { key: "codex", name: "Codex" };
}

// One run of the pane's 1 s clock, with the 3 s since its last look gone by.
async function tick(v, cx) {
  v.lastPoll = 0;
  for (const x of cx.everies) if (x.ms === 1000) x.fn(cx);
  await settle(v);
}

const turns = (v) => v.current().turns.map((t) => [t.prompt, t.done]);
const FIRST = ["Why does the cart test fail?", true];

test("a pane opened on a held file, beside a terminal with no status, shows the lines written to it", async () => {
  const file = rollout();
  const { v, cx } = await pane(file);
  codexTerminal(null);
  await tick(v, cx);
  appendFileSync(file, prompt("turn-0002", "Fix it"));
  expect(turns(v)).toEqual([FIRST]);
  await tick(v, cx);
  expect(turns(v)).toEqual([FIRST, ["Fix it", false]]);
  appendFileSync(file, say("Fixed.") + done());
  await tick(v, cx);
  expect(turns(v)).toEqual([FIRST, ["Fix it", true]]);
});

test("a Codex session picked from the chooser shows a turn and its end", async () => {
  const file = rollout();
  const { v, cx } = await pane(fixture("--only", "1"));
  codexTerminal(null);
  v.pick({ path: file }, cx);
  await settle(v);
  await tick(v, cx);
  appendFileSync(file, prompt("turn-0002", "Fix it") + say("Fixed.") + done());
  await tick(v, cx);
  expect(v.pinnedVia).toBe("picked");
  expect(turns(v)).toEqual([FIRST, ["Fix it", true]]);
});

test("a turn's last lines written after the status goes idle still come in", async () => {
  const file = rollout();
  const { v, cx } = await pane(file);
  codexTerminal("working");
  await tick(v, cx);
  appendFileSync(file, prompt("turn-0002", "Fix it") + say("Fixed."));
  H.state.terminals[0].status = "idle";
  await tick(v, cx);
  expect(turns(v)).toEqual([FIRST, ["Fix it", false]]);
  appendFileSync(file, done());
  await tick(v, cx);
  expect(turns(v)).toEqual([FIRST, ["Fix it", true]]);
});

test("a pinned pane looks every 3 s for the five harnesses, on this computer and read by itself only", async () => {
  const { v } = await pane(fixture("--only", "1"));
  const looks = (file) => {
    v.pinned = file;
    v.res = v.pinnedResult();
    v.lastPoll = 0;
    return v.lookPolled();
  };
  const files = {
    codex: rollout(),
    opencode: "/home/dev/.local/share/opencode/opencode.db#ses_1",
    pi: "/home/dev/.pi/agent/sessions/--home-dev-shop--/2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000001.jsonl",
    cursor: `/home/dev/.cursor/projects/home-dev-shop/agent-transcripts/${ID}/${ID}.jsonl`,
    antigravity: `/home/dev/.gemini/antigravity-cli/brain/${ID}/.system_generated/logs/transcript.jsonl`,
  };
  for (const [harness, file] of Object.entries(files)) {
    expect([harness, looks(file), v.res.harness]).toEqual([harness, true, harness]);
    // Not again at once.
    expect(v.lookPolled()).toBe(false);
  }
  expect(looks(fixture("--only", "1"))).toBe(false);
  v.pinnedOn = "box";
  expect(looks(files.codex)).toBe(false);
  v.pinnedOn = null;
  v.current().srv = true;
  expect(looks(files.codex)).toBe(false);
});
