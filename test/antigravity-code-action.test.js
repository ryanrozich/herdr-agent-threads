// bun test: an Antigravity call's result stored as a CODE_ACTION step is read as one stored as a
// GENERIC step is, in the Trajectory, in the ATIF export, and by calls.sh through jq and Node.
// The CODE_ACTION record has the shape of Harbor's fixtures (no time lines in its text); no real
// Antigravity session was tried. Synthetic transcript with made-up words.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draw, fixture, pane, setup } from "./render-harness.js";
import { settleCx } from "./render-shared.js";

setup();

const core = join(import.meta.dir, "../mods/agent-threads/core");
const ID = "00000000-0000-4000-8000-000000000104";
const ts = (s) => `2026-01-05T15:07:${String(s).padStart(2, "0")}Z`;
const RESULT = {
  CODE_ACTION: "Created file file:///home/dev/plinth/widgets.txt",
  GENERIC: "Command output:\n3 widgets.txt",
};

// One turn of two calls: the first's result is a CODE_ACTION step, the second's a GENERIC one.
function session() {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-agycode-")), "brain", ID, ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "transcript_full.jsonl");
  writeFileSync(file, `${[
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: ts(0), content: "<USER_REQUEST>\nCount the widgets\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: ts(1),
      tool_calls: [{ name: "write_to_file", args: { TargetFile: "widgets.txt" } }, { name: "run_command", args: { CommandLine: "wc -l widgets.txt" } }] },
    { step_index: 2, source: "MODEL", type: "CODE_ACTION", status: "DONE", created_at: ts(3), content: RESULT.CODE_ACTION },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: ts(5), content: `Created At: ${ts(3)}\nCompleted At: ${ts(5)}\n${RESULT.GENERIC}` },
    { step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: ts(6), content: "Three." },
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}

test("antigravity: the Trajectory shows the result of a CODE_ACTION step and of a GENERIC step", async () => {
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession(ID, session());
  for (const e of [{ k: "p", o: "human", t: "Count the widgets", ts: ts(0) }, { k: "u", n: "write_to_file", id: "s1.0" },
    { k: "u", n: "run_command", id: "s1.1" }, { k: "t", t: "Three." }, { k: "d", ms: 6000, ts: ts(6) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  const a = "0:1";
  v.sel = a;
  v.action("deeper", cx);
  await settled();
  v.action("deeper", cx);
  await settled();
  v.toggleCall(`${a}:0:0`);
  v.toggleCall(`${a}:0:1`);
  await settled();
  const out = v.rows().filter((r) => r.key?.startsWith("co:")).map((r) => v.rowDetail(r));
  expect(out).toHaveLength(2);
  expect(out[0]).toContain(RESULT.CODE_ACTION);
  expect(out[1]).toContain("3 widgets.txt");
});

test("antigravity: the ATIF export includes the result of a CODE_ACTION step and of a GENERIC step", () => {
  const t = JSON.parse(execFileSync("bun", [join(core, "atif.js"), session(), "antigravity"], { encoding: "utf8" }));
  const results = t.steps.flatMap((st) => st.observation?.results ?? []);
  expect(results.map((r) => [r.source_call_id, r.content, r.extra])).toEqual([
    ["s1.0", RESULT.CODE_ACTION, { result_ts: "2026-01-05T15:07:03.000Z" }],
    ["s1.1", RESULT.GENERIC, { result_ts: "2026-01-05T15:07:05.000Z" }],
  ]);
});

test("antigravity: calls.sh reads a CODE_ACTION result the same through Node as through jq", () => {
  if (!Bun.which("jq")) return;
  const file = session();
  const read = (env) => execFileSync("sh", [join(core, "calls.sh"), file, "antigravity", "s1.0", "s1.1"], { encoding: "utf8", env: { ...process.env, ...env } })
    .split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const jq = read({});
  expect(jq.filter((l) => l.k === "out").map((l) => l.id)).toEqual(["s1.0", "s1.1"]);
  expect(read({ THREADS_NOJQ: "1" })).toEqual(jq);
});
