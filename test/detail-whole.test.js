// bun test: what a reader gets from the Inspector's detail, on the render harness
// (test/render-harness.js): a cut one-line result is never counted as a whole line, Copy on a
// result longer than the first read gives the whole result, and a message's row shows the
// message past its first line. How the pages behind them work is in test/detail-pages.test.js
// and test/pages.test.js. Made-up calls only.
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, pane, scripted, setup } from "./render-harness.js";
import { MSG_MD, tabMd } from "./thinking-words.js";
import { callView } from "../mods/agent-threads/detail.js";

setup();

const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({}, cx);
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// The Inspector under the list, its detail open.
function inspect(v, cx) {
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = 600;
  v.paneW = 600;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  frame(v, cx);
}

test("a result that is one long line, cut by the read, is not said to show 1 of 1 lines", async () => {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Print the bundle", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_w1", in: "cat bundle.min.js", ts: ts(1) }, { k: "x", id: "toolu_w1", ts: ts(2), f: false },
    { k: "t", t: "Printed." }, { k: "d", ms: 9000, ts: ts(9) }]);
  inspect(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  frame(v, cx);
  // What the first read brings of a line of 100,000 characters: its first 24,576.
  const entry = { st: "ok", input: "cat bundle.min.js", whole: "cat bundle.min.js", wholeLen: 17, out: "x".repeat(24576), lines: 1, err: false };
  v.calls.set(v.dwant.key, { ...entry, view: callView(entry, true) });
  // The pane's 120 ms timer, once the selection has settled, with the read of the rest still out.
  v.pageRead = () => new Promise(() => {});
  v.dwant.at -= 200;
  cx.everies.find((x) => x.ms === 120).fn(cx);
  const said = words(frame(v, cx));
  expect(said).not.toContain("Showing 1 of 1 lines");
  expect(said).toContain("Showing part of one long line · Reading more…");
});

test("Copy on a result longer than the first read puts the whole result on the clipboard", async () => {
  // 6,000 lines in a real transcript: the first read brings its first 24,576 characters.
  const big = Array.from({ length: 6000 }, (_, i) => `row ${i} of the build log ${"x".repeat(i % 37)}`).join("\n");
  const dir = mkdtempSync(join(tmpdir(), "threads-detail-whole-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000001a.jsonl");
  writeFileSync(file, `${[
    { type: "assistant", timestamp: ts(1), message: { id: "msg_w2", role: "assistant", content: [{ type: "tool_use", id: "toolu_w2", name: "Bash", input: { command: "cat build.log" } }] } },
    { type: "user", timestamp: ts(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_w2", content: big, is_error: false }] } },
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000001a", file);
  for (const e of [{ k: "p", o: "human", t: "Read the build log", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_w2", in: "cat build.log", ts: ts(1) }, { k: "x", id: "toolu_w2", ts: ts(2), f: false },
    { k: "t", t: "Read." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  inspect(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.tool).key;
  frame(v, cx);
  v.dwant.at -= 200;
  const tick = cx.everies.find((x) => x.ms === 120).fn;
  expect(await waitFor(() => { if (v.calls.get(v.dwant.key)?.view) return true; tick(cx); return false; })).toBe(true);
  expect(v.calls.get(v.dwant.key).out.length).toBe(24576);
  press(frame(v, cx), "th-traj-detail-copy", cx);
  // The whole of it, once the read behind the press is done.
  await waitFor(() => !v.dcopy && cx.clip != null);
  expect(cx.clip.length).toBe(big.length);
  expect(cx.clip).toBe(big);
}, 60000);

test("a reply's row shows the reply past its first line in the detail", async () => {
  const reply = Array.from({ length: 40 }, (_, i) => `Reply line ${i + 1}: the cart total now rounds each line before it adds them up.`).join("\n");
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_w3", in: "bun test", ts: ts(1) }, { k: "x", id: "toolu_w3", ts: ts(2), f: false },
    { k: "t", t: reply }, { k: "d", ms: 9000, ts: ts(9) }]);
  inspect(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.lk === "reply").key;
  const c = frame(v, cx);
  const said = tabMd(c, MSG_MD).join("\n");
  expect(said).toContain("Reply line 2:");
  expect(said).toContain("Reply line 40: the cart total now rounds each line before it adds them up.");
});
