// bun test: the note on a selected running turn. No working status is not a sign that a turn
// stopped: Codex, OpenCode, Pi, Cursor and Antigravity report no status to Herdr, a terminal's
// status may not have reached the pane, and Herdr's status turns to working a moment after the
// prompt is in the transcript. So while the pane follows the terminal's own session and the
// agent's process is alive there, the note of an open newest turn says where the reply will
// appear. "It may have been stopped" is kept for a turn with a sign that it did: an agent that
// exited, a guessed session, or a status that says the agent is not at work while the transcript
// has been still for a while (main.js turnStopped).
// Everything here is made up; the rows are the pane's own, on the render harness.
import { afterAll, beforeAll, test, expect, setSystemTime } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { itemWords, pane, settleRows, setup, state } from "./render-harness.js";

setup();

const ID = "00000000-0000-4000-8000-0000000000f7";
// A turn that began a few seconds ago: an old one beside an idle status has a sign that it
// stopped from the first draw (test/inspector-running.test.js).
// The clock stands still at NOW while this file runs and moves only where a test moves it: how
// long the tests before took is then no part of how long a transcript has been still.
const NOW = Date.UTC(2026, 10, 1, 9, 0, 30);
beforeAll(() => { setSystemTime(new Date(NOW)); });
afterAll(() => { setSystemTime(); });
const T0 = NOW - 8000;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const PROMPT = { k: "p", o: "human", t: "Why does the cart test fail?", ts: at(0) };
const call = { k: "u", n: "Bash", ts: at(3) };
const answer = { k: "t", a: 1, t: "The tax is rounded twice.", ts: at(4) };
const WAITS = (name) => `No final reply yet. It appears here when ${name} finishes this turn.`;
const STOPPED = "This turn has no final reply yet. It may have been stopped.";

// A pane on a made-up session file of the agent `name` names (the file's name says which agent
// wrote it), holding these events, with Herdr's status for its terminal as given.
async function live(name, events, status) {
  const base = name === "codex" ? `rollout-2026-11-01T09-00-00-${ID}.jsonl` : `${ID}.jsonl`;
  const file = join(mkdtempSync(join(tmpdir(), "threads-note-")), base);
  writeFileSync(file, "");
  const { v, cx } = await pane(file);
  const s = newSession(ID, file);
  for (const e of events) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  state.terminals[0].status = status;
  v.rowsKey = null;
  v.sel = "0:1";
  settleRows(v, cx);
  return { v, cx };
}
const note = (v) => {
  v.sel = "0:1";
  const words = itemWords(v, v.rows().find((r) => r.kind === "working")).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  return words.at(-1);
};

test("a running Codex turn's note says where the reply will appear, not that it may have been stopped", async () => {
  for (const status of [null, "idle"]) {
    const { v } = await live("codex", [PROMPT, call], status);
    expect(v.agent().key).toBe("codex");
    expect(note(v)).toBe(WAITS("Codex"));
  }
});

test("a running Codex turn that has answered is not said to have been stopped", async () => {
  const { v } = await live("codex", [PROMPT, call, answer, call], null);
  expect(note(v)).toBe("Codex has answered. This turn has not ended yet.");
});

test("a Codex turn left open by an agent that exited, or in a guessed session, may have been stopped", async () => {
  const { v } = await live("codex", [PROMPT, call], null);
  v.res = { ...v.res, ended: "exited", endedAt: Date.now() };
  expect(note(v)).toBe(STOPPED);
  v.res = { ...v.res, ended: null, endedAt: null, guess: true };
  expect(note(v)).toBe(STOPPED);
  v.res = { ...v.res, guess: false };
  expect(note(v)).toBe(WAITS("Codex"));
});

test("beside Claude Code a working or blocked status is said as before", async () => {
  const { v } = await live("claude", [PROMPT, call], "working");
  expect(note(v)).toBe(WAITS("Claude"));
  state.terminals[0].status = "blocked";
  expect(note(v)).toBe("Claude is waiting for you in the terminal.");
});

// Seen about 6 s into a running Claude Code turn: the prompt was in the transcript and the
// status the pane had for the terminal was not working yet.
test("a Claude Code turn whose status is not working yet is not said to have been stopped", async () => {
  for (const status of [null, "idle", "done"]) {
    const { v } = await live("claude", [PROMPT, call], status);
    expect(note(v)).toBe(WAITS("Claude"));
  }
  const { v } = await live("claude", [PROMPT, call, answer, call], "idle");
  expect(note(v)).toBe("Claude has answered. This turn has not ended yet.");
});

test("a status that says the agent is not at work, with the transcript still for a while, may mean the turn stopped", async () => {
  const { v } = await live("claude", [PROMPT, call], "idle");
  expect(note(v)).toBe(WAITS("Claude"));
  // The while has passed with no new line.
  v.quiet.at -= 15000;
  expect(note(v)).toBe(STOPPED);
  // A new line in the transcript: the turn goes on.
  apply(v.sessions[0], { k: "u", n: "Read", ts: at(20) });
  v.sessions[0].version++;
  expect(note(v)).toBe(WAITS("Claude"));
  // No status at all is never that sign, however long the transcript is still.
  state.terminals[0].status = null;
  v.quiet.at -= 600000;
  expect(note(v)).toBe(WAITS("Claude"));
});

// The sign comes with no row changed: only the card's own size is taken again, and no row is
// built again for it.
test("the card says so once the transcript has been still for the while, and no row is built again", async () => {
  const { v, cx } = await live("claude", [PROMPT, call], "idle");
  v.quietMs = 1200;
  // The transcript's newest line is written now.
  v.turnStopped();
  v.quiet.at = Date.now();
  expect(note(v)).toBe(WAITS("Claude"));
  const key = v.rowsKey;
  const card = () => v.rows().find((r) => r.kind === "working");
  expect(Boolean(card().stopped)).toBe(false);
  setSystemTime(new Date(NOW + 1300));
  cx.flush?.(0);
  expect(card().stopped).toBe(true);
  expect(v.rowsKey).toBe(key);
  expect(note(v)).toBe(STOPPED);
  setSystemTime(new Date(NOW));
});

// The pane's own 1 s timer asks for the draw at which the note changes: the tick that first finds
// the transcript still for the while, and the tick that finds it moving again. Between them a
// stopped turn asks for nothing.
test("the 1 s timer asks for a draw when the still transcript becomes a sign, and once more when it is none", async () => {
  const { v, cx } = await live("claude", [PROMPT, call], "idle");
  expect(note(v)).toBe(WAITS("Claude"));
  expect(v.liveShown).toBe(true);
  let asked = 0;
  cx.notifyHook = () => { asked++; };
  const tick = () => { asked = 0; for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); return asked; };
  // Not yet a sign: the tick draws, as it did.
  expect(tick()).toBeGreaterThan(0);
  // The while has passed with no new line: this tick asks for the draw that changes the note.
  v.quiet.at -= 15000;
  expect(tick()).toBeGreaterThan(0);
  expect(note(v)).toBe(STOPPED);
  // Still stopped: nothing to draw.
  expect(tick()).toBe(0);
  expect(tick()).toBe(0);
  // A new line in the transcript: the note changes back, and the tick asks for that draw.
  apply(v.sessions[0], { k: "u", n: "Read", ts: at(20) });
  v.sessions[0].version++;
  expect(tick()).toBeGreaterThan(0);
  expect(note(v)).toBe(WAITS("Claude"));
});

// A turn first shown just before its transcript has been still for the while: the first tick
// finds the sign with no tick before it to compare with, and still asks for the draw.
test("the first tick of a turn that is shown asks for a draw when it already finds the sign", async () => {
  const { v, cx } = await live("claude", [PROMPT, call], "idle");
  expect(note(v)).toBe(WAITS("Claude"));
  expect(v.liveShown).toBe(true);
  expect(v.stopTick ?? null).toBe(null);
  v.quiet.at -= 15000;
  let asked = 0;
  cx.notifyHook = () => { asked++; };
  for (const x of cx.everies) if (x.ms === 1000) x.fn(cx);
  cx.notifyHook = null;
  expect(asked).toBeGreaterThan(0);
  expect(note(v)).toBe(STOPPED);
});
