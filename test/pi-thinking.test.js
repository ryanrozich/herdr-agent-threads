// bun test: Pi's saved thinking, read for the Inspector's Thinking tab (core/thinking.js over
// extract.sh), from synthetic session files in the shapes Pi writes, with made-up text. The
// plain read must never carry it.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newSession, apply, parseChunk } from "../mods/agent-threads/core/turns.js";
import { harnessOfFile } from "../mods/agent-threads/harness.js";
import { readThinking, seekArgs, thinkArgs, thinkingView } from "../mods/agent-threads/core/thinking.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const core = join(import.meta.dir, "../mods/agent-threads/core");
const root = mkdtempSync(join(tmpdir(), "threads-pith-"));
const ID = "00000000-0000-7000-8000-000000000003";
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const WITHHELD = "[Reasoning redacted]";
const text = (t) => ({ type: "text", text: t });
const thought = (thinking, extra = {}) => ({ type: "thinking", thinking, thinkingSignature: "c2ln", ...extra });
const call = (id) => ({ type: "toolCall", id, name: "bash", arguments: { command: "ls" } });

let files = 0;
// A session file at Pi's own place: user(text, t), assistant(content, t, stop) and result(id, t).
function session() {
  const file = join(root, String(++files), ".pi/agent/sessions/--home-dev-shop--", `2026-01-02T03-00-00-000Z_${ID}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  const lines = [{ type: "session", version: 3, id: ID, timestamp: new Date(T0 - 1000).toISOString(), cwd: "/home/dev/shop" }];
  const add = (message, t) => {
    lines.push({ type: "message", id: String(lines.length).padStart(8, "0"), parentId: null, timestamp: new Date(T0 + t).toISOString(), message: { ...message, timestamp: T0 + t } });
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  };
  return {
    file,
    user: (words, t) => add({ role: "user", content: [text(words)] }, t),
    assistant: (content, t, stopReason = "stop") => add({ role: "assistant", content, model: "stub-1", stopReason, thinkingLevel: "medium", usage: { input: 5, output: 5, totalTokens: 10 } }, t),
    result: (id, t) => add({ role: "toolResult", toolCallId: id, toolName: "bash", content: [text("ok\nSECRET-OUT")], isError: false }, t),
  };
}
const run = ([name, ...args], env = {}) => execFileSync("sh", [join(core, name), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const addr = (o) => ({ harness: "pi", file: o.file });
// The pane's own read, with no thinking.
function plain(o) {
  const s = newSession(ID, o.file);
  for (const e of parseChunk(run(["extract.sh", o.file, "0", "1048576", "pi"])).events) apply(s, e);
  s.loaded = true;
  return s;
}
// One turn's thinking as the pane asks for it, with the offsets it read from.
async function ask(o, turn, env = {}) {
  const reads = [];
  const got = await readThinking({
    read: async (offset, chunk) => { reads.push(offset); return run(thinkArgs(addr(o), offset, chunk), env); },
    seek: async (iso) => run(seekArgs(addr(o), iso), env), ts: turn.ts, prompt: turn.prompt, n: turn.n,
  });
  return { ...got, reads };
}
const cells = (got) => [...got.cells].map(([i, c]) => [i, c.text, c.held]);

const WAYS = [["jq", {}], ["no jq", { THREADS_NOJQ: "1" }]];
for (const [name, env] of WAYS) {
  test(`${name}: each step has the thinking saved before it, and the plain read carries none of it`, async () => {
    const o = session();
    const lines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} it's "rounded".`).join("\n");
    o.user("Why does the cart test fail?", 0);
    o.assistant([thought("Look at the test first."), text("Looking at it."), call("call_1")], 100, "toolUse");
    o.result("call_1", 200);
    o.assistant([thought("Now the totals."), call("call_2")], 300, "toolUse");
    o.result("call_2", 400);
    o.assistant([thought(`\n${lines}\n`), text("It rounds tax per line.")], 500);
    expect(run(["extract.sh", o.file, "0", "1048576", "pi"], env)).not.toContain("totals");
    const got = await ask(o, plain(o).turns[0], env);
    expect(cells(got)).toEqual([[1, "Look at the test first.", 0], [3, "Now the totals.", 0], [4, lines, 0]]);
    expect(run(thinkArgs(addr(o), 0, 1 << 20), env)).not.toContain("SECRET-OUT");
    expect(thinkingView({ st: "ok", ...got }, 4, "pi")).toMatchObject({ st: "ok", text: lines, empty: null });
  });

  test(`${name}: a block with no text, or only the words Pi writes for what a provider withheld, counts as withheld`, async () => {
    const o = session();
    o.user("Go", 0);
    o.assistant([thought(""), thought(WITHHELD, { redacted: true }), thought(WITHHELD), text("One."), call("call_1")], 100, "toolUse");
    // Beside text of its own the words go, and a thought that only quotes them keeps them.
    o.assistant([thought(`Kept. ${WITHHELD}`, { redacted: true }), text("Two."), call("call_2")], 300, "toolUse");
    o.assistant([thought(`The log says ${WITHHELD}.`), text("Three."), call("call_3")], 500, "toolUse");
    o.assistant([text("Four.")], 700);
    const got = await ask(o, plain(o).turns[0], env);
    expect(cells(got)).toEqual([[1, "", 3], [3, "Kept.", 0], [5, `The log says ${WITHHELD}.`, 0]]);
  });
}

test("what the tab says with no thinking to show names Pi, and gives no setting", () => {
  const view = (cell, more = []) => thinkingView({ st: "ok", found: true, cells: new Map([[1, { text: "", held: 2 }], ...more]) }, cell, "pi").empty;
  expect(view(1)).toEqual({
    title: "Pi saved no readable thinking",
    why: "The session has 2 thinking blocks here, but with no text. Some providers keep their model's thinking to themselves, or send it encrypted.",
    fix: null,
    foot: "What a step shows depends on the model and its provider. This step stays empty.",
  });
  expect(view(1, [[3, { text: "Some.", held: 0 }]])).toMatchObject({ title: "No readable thinking for this step", fix: null });
  expect(view(2)).toMatchObject({ title: "No thinking before this step", fix: null, foot: "If every step says this, the model may not think, or Pi's thinking level may be off (/thinking)." });
});

test("a late turn is read from its own line, and the session server answers the same", async () => {
  const o = session();
  for (let i = 0; i < 30; i++) {
    o.user(`Prompt ${i + 1}`, i * 1000);
    o.assistant([thought(`Thought ${i + 1}.`), text(`Done ${i + 1}.`)], i * 1000 + 100);
  }
  const turn = plain(o).turns[24];
  const got = await ask(o, turn);
  expect([cells(got), got.reads.length, got.reads[0] > 0]).toEqual([[[1, "Thought 25.", 0]], 1, true]);
  const srv = createServer({ watch: false });
  try {
    const r = JSON.parse(await srv.handle(JSON.stringify({ v: 1, id: "t1", op: "thinking", ...addr(o), ts: turn.ts, n: 25, prompt_head: "Prompt 25" })));
    expect(r.ok).toEqual({ found: true, missing: false, cells: [{ cell: 1, text: "Thought 25.", held: 0 }] });
  } finally { await srv.close?.(); }
});

test("a reply in the Inspector has a Thinking tab, which reads its thinking and draws it", async () => {
  const o = session();
  o.user("Go", 0);
  o.assistant([thought("Weigh both ways first."), text("Done.")], 100);
  expect(harnessOfFile(o.file)).toBe("pi");
  const { v, cx } = await scripted([]);
  v.sessions = [plain(o)];
  v.res = { ...v.res, harness: "pi", cwd: "/home/dev/shop" };
  v.width = v.paneW = 1094;
  v.enterTraj();
  v.trajPane = true;
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  v.dtabs = { model: "thinking" };
  frame(v, cx);
  v.tsel = v.ledgerRows().find((r) => r.lk === "reply").key;
  frame(v, cx);
  expect(v.trajReport().tabs.list).toContain("thinking");
  v.twant.at -= 1000;
  cx.everies.find((x) => x.ms === 120).fn(cx);
  for (let k = 0; k < 1000 && v.thinkEntry()?.busy; k++) await Bun.sleep(5);
  const words = frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(words).toContain("Thinking");
  expect(words).toContain("Weigh both ways first.");
});
