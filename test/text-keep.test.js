// bun test: the turns at a session's end, shown before the server has read the whole file, come
// again with the session's own numbers. The ones that are the same keep their laid out text
// (mods/agent-threads/textkeep.js), so none on screen goes blank. The server is the real one, in
// this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { setup, fakeMachine, settleRows } from "./render-harness.js";
import { keepText } from "../mods/agent-threads/textkeep.js";
import { claudeOn, cleanup, endServer, heldRead, paneOn, session, waitFor } from "./endwin-harness.js";

setup();
afterEach(cleanup);

const memos = (v) => new Map(v.current().turns.map((t) => [t.prompt, v.shapes.get(t)?.memo]));

test("the turns shown before the whole session is read keep their laid out text when they come again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` }));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const s = v.current();
    settleRows(v, cx);
    const before = memos(v);
    const first = s.turns.at(-1);
    expect(before.get("prompt 400")).toBeTruthy();
    held.release();
    // No draw in between: what is there now came along.
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading, 30000)).toBe(true);
    expect(s.turns.at(-1)).not.toBe(first);
    const same = s.turns.filter((t) => before.get(t.prompt));
    expect(same.length).toBeGreaterThan(5);
    expect(same.filter((t) => v.shapes.get(t)?.memo !== before.get(t.prompt)).map((t) => t.prompt)).toEqual([]);
    // And it is taken: the next draw has none of them blank.
    v.render(cx);
    expect(same.filter((t) => v.shapes.get(t)?.memo !== before.get(t.prompt)).map((t) => t.prompt)).toEqual([]);
    expect(v.baseRows.filter((r) => r.shape?.blank && before.get(r.turn?.prompt)).length).toBe(0);
  } finally {
    held.release();
  }
}, 90000);

test("a turn answered together with a later one says that one's number once it is known", async () => {
  const m = fakeMachine("m1");
  // Turn 397 has no reply of its own.
  const file = session(400, { reply: (k) => `reply ${k} ${"x".repeat(100)}` });
  writeFileSync(file, readFileSync(file, "utf8").split("\n").filter((l) => !l.includes("reply 397 ")).join("\n"));
  claudeOn(m, file);
  const held = heldRead(65536);
  endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
    const s = v.current();
    const says = () => { settleRows(v, cx); return JSON.stringify(v.shapes.get(s.turns.find((t) => t.prompt === "prompt 397")).memo).match(/Answered together with [^"]*/)?.[0]; };
    expect(says()).toBe("Answered together with #…");
    held.release();
    expect(await waitFor(() => !s.endTail && s.loaded && !v.reading, 30000)).toBe(true);
    expect(says()).toBe("Answered together with #398");
  } finally {
    held.release();
  }
}, 90000);

test("a turn with another prompt or reply, or with images, keeps nothing", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(12));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  settleRows(v, cx);
  const old = s.turns.at(-1);
  const kept = (change, was = old) => { const t = { ...structuredClone(was), ...change }; keepText(s, [was], [t]); return v.shapes.has(t); };
  expect(kept({})).toBe(true);
  // As long as it was: shape() goes by the lengths alone.
  expect(kept({ prompt: old.prompt.replace(/.$/, "#") })).toBe(false);
  expect(kept({ ts: old.ts + 1000 })).toBe(false);
  expect(kept({ images: [{ id: 1 }] })).toBe(false);
  expect(kept({ answeredBy: 3 })).toBe(false);
  expect(kept({ after: [old.after[0].replace(/.$/, "#")] })).toBe(false);
}, 60000);
