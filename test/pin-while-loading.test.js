// bun test: a pin is kept by its turn's time and message (core/ids.js). While only the end of a
// very large session is read, the newest turn can have neither (it began before that part), and a
// pin made on it then was "gone" as soon as the session was read. Now the pane says that it can be
// pinned once its message is there, and makes no pin. The server is the real one, in this process.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, allPins, fakeMachine, keyEv, saved, PINS, H } from "./render-harness.js";
import { ID, CWD, claudeOn, cleanup, endServer, heldRead, idle, paneOn, promptLine, session, turnLines, waitFor } from "./endwin-harness.js";

setup();
beforeEach(() => { delete H.recordFiles[PINS]; });
afterEach(cleanup);

const NOT_YET = "This turn can be pinned once its message is loaded";
const ASKED = "Please count the shelves";
const line = (i, k, type, message) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString(), uuid: `10000000-0000-4000-8000-${String(i * 10 + k).padStart(12, "0")}`, type, message });
// 5 short turns, then one whose message is far before the end of the file: 120 calls follow it.
function longTurn() {
  const lines = [turnLines(1, 5).trimEnd(), promptLine(6, ASKED)];
  for (let i = 20; i < 140; i++) {
    lines.push(line(i, 0, "assistant", { id: `call_${i}`, model: "stub-1", role: "assistant", content: [{ type: "tool_use", id: `tu_${i}`, name: "Bash", input: { command: `count shelf ${i}` } }], usage: { input_tokens: 1, output_tokens: 1 } }));
    lines.push(line(i, 1, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: `tu_${i}`, content: `shelf ${i} ${"x".repeat(900)}` }] }));
  }
  const file = join(mkdtempSync(join(tmpdir(), "threads-pin-")), `${ID}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
// A pane that has only the end of the file, until held.release().
async function tailPane(file) {
  claudeOn(fakeMachine("m1"), file);
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail && x.pinsRead);
  v.pinColClosed = true;
  return { v, cx, held };
}
const whole = (v) => waitFor(() => !v.current().endTail && idle(v), 30000);

test("a turn whose message is not read yet takes no pin that would be lost, and says when it can be pinned", async () => {
  const { v, cx, held } = await tailPane(longTurn());
  try {
    expect([v.current().endTail.partial, v.current().turns.map((t) => t.prompt)]).toEqual([true, [""]]);
    v.sel = "0:1";
    v.key(keyEv("p"), cx);
    expect(v.toast.text).toBe(NOT_YET);
    expect(v.pinnedAll()).toEqual([]);
    held.release();
    expect(await whole(v)).toBe(true);
    // Nothing is left of it, and the same key pins the turn for good.
    expect(v.pinnedAll()).toEqual([]);
    expect(v.sel).toBe("0:6");
    v.key(keyEv("p"), cx);
    expect(v.pinnedAll().map((p) => [p.turn?.prompt, p.pin.n, p.state === "gone"])).toEqual([[ASKED, 6, false]]);
    expect(allPins(await saved()).map((p) => [p.text, p.n])).toEqual([[ASKED, 6]]);
  } finally {
    held.release();
  }
}, 60000);

test("a turn that is whole in the end of the file is pinned at once, and keeps its pin", async () => {
  const { v, cx, held } = await tailPane(session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` }));
  try {
    expect(v.current().endTail.partial).toBe(false);
    v.sel = `0:${v.current().turns.length}`;
    v.key(keyEv("p"), cx);
    expect(v.pinnedAll().map((p) => p.turn.prompt)).toEqual(["prompt 400"]);
    held.release();
    expect(await whole(v)).toBe(true);
    expect(v.pinnedAll().map((p) => [p.turn?.prompt, p.pin.n])).toEqual([["prompt 400", 400]]);
  } finally {
    held.release();
  }
}, 60000);
