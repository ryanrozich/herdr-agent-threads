// bun test: a replaced transcript's rows are all built again. The session stays the same object
// when its file is read again from the top, so rows kept from the last build, or from a build
// stopped between slices, would show the old file's text. On the render harness
// (test/render-harness.js). Made-up sessions only.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { draw, dropTimers, pane, settle, settleRows, setup, sliced } from "./render-harness.js";

setup();

// Turns 1 to n of a Claude Code session, 200 a day, each asking to `verb` the queue helper. tag
// (hex) starts its uuids, so a file with another one is another file.
function transcript(n, verb, tag) {
  const lines = [];
  for (let k = 1; k <= n; k++) {
    const timestamp = new Date(Date.UTC(2026, 10, 2 + Math.floor((k - 1) / 200), 9, 0, 0) + ((k - 1) % 200) * 60000).toISOString();
    lines.push(
      { type: "user", uuid: `${tag}-1-${k}`, timestamp, sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: `Turn ${k}: please ${verb} the queue helper for order ${k}.` } },
      { type: "assistant", uuid: `${tag}-2-${k}`, timestamp, sessionId: "s", message: { id: `${tag}-m${k}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `Done with order ${k}.` }] } },
    );
  }
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}
async function shown() {
  const file = join(mkdtempSync(join(tmpdir(), "threads-replaced-")), "s.jsonl");
  writeFileSync(file, transcript(600, "rename", "aa"));
  const { v, cx } = await pane(file);
  settleRows(v, cx);
  dropTimers(v, cx);
  return { file, v, cx };
}
// The new file, read to its end with no draw in between.
async function replace({ file, v, cx }, n) {
  writeFileSync(file, transcript(n, "review", "bb"));
  v.read(cx);
  for (let i = 0; i < 400 && !(v.current().turns.length === n && !v.reading); i++) await new Promise((r) => setTimeout(r, 25));
  await settle(v);
  settleRows(v, cx);
}
// How many turns the rows show, and those that show another prompt than the new file's.
function prompts(v) {
  const rows = v.baseRows.filter((r) => r.kind === "turn");
  return [rows.length, rows.filter((r) => !r.turn.prompt.includes("review")).map((r) => r.turn.n)];
}

for (const n of [600, 610]) {
  test(`every turn shows the new file's prompt after a transcript of 600 turns over three days is replaced by one of ${n}`, async () => {
    const p = await shown();
    await replace(p, n);
    expect(prompts(p.v)).toEqual([n, []]);
  }, 60000);
}

test("a build stopped between slices when the transcript is replaced does not keep the old file's rows", async () => {
  const p = await shown();
  const { v, cx } = p;
  // One turn a slice, until the build is well into the session.
  sliced(v);
  v.buildMax = () => 0;
  v.rowsKey = null;
  for (let i = 0; i < 2000 && !(v.rowJob?.from?.ti > 100); i++) { draw(v, cx); dropTimers(v, cx); }
  expect(v.rowJob.from.ti).toBeGreaterThan(100);
  v.buildMax = () => 1e9;
  await replace(p, 600);
  expect(prompts(v)).toEqual([600, []]);
}, 60000);
