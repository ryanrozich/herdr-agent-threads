// The pane's part of a session's agents (agentsview.js): the count at the top of the Chat, the list
// in the Inspector's place, and one agent's session read there as a chat. With the real session
// server of this checkout, over made-up files in the shape Claude Code 2.1.358 writes.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { frame, H, handlerAfterId, keyEv, localMachine, setup } from "./render-harness.js";
import { cleanup, localPane, settled, sleep } from "./local-harness.js";
import { agentsDue, AGENTS_AGAIN_MS, AGENTS_IDLE_MS } from "../mods/agent-threads/agentsview.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const at = (s) => new Date(Date.now() - 60000 + s * 1000).toISOString();
const lines = (...l) => l.map((x) => `${JSON.stringify(x)}\n`).join("");
const user = (s, text, more) => ({ type: "user", uuid: `u${s}`, timestamp: at(s), message: { role: "user", content: text }, ...more });
const says = (s, text, more) => ({ type: "assistant", uuid: `a${s}`, timestamp: at(s), message: { id: `m${s}`, role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }], stop_reason: "end_turn" }, ...more });
const side = { isSidechain: true };
// A session with a subagent that ended, one that is at it, and a run of one agent.
function session() {
  const dir = mkdtempSync(join(tmpdir(), "threads-agents-pane-"));
  const base = join(dir, "00000000-0000-4000-8000-0000000000a1");
  const put = (id, meta, l, run = null) => {
    const d = join(base, "subagents", ...(run ? ["workflows", run] : []));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `agent-${id}.meta.json`), JSON.stringify(meta));
    writeFileSync(join(d, `agent-${id}.jsonl`), lines(...l));
    return join(d, `agent-${id}.jsonl`);
  };
  writeFileSync(`${base}.jsonl`, lines(user(0, "Add up the cart"), says(1, "The cart is added up.")));
  put("a1", { agentType: "Explore", description: "Map the checkout", finished: true }, [user(2, "Map it all", side), says(3, "Eleven files were mapped.", side)]);
  const open = put("a2", { agentType: "Explore", description: "Find the tax rules" }, [user(4, "Find the rules", side), says(5, "Looking for them.", { ...side, message: { id: "m5", role: "assistant", model: "claude-haiku-4-5", content: [{ type: "tool_use", id: "toolu_1", name: "Grep", input: { pattern: "taxRate" } }], stop_reason: "tool_use" } })]);
  put("a3", { agentType: "general-purpose", description: "Count one", finished: true }, [user(6, "Count", side), says(7, "It is one.", side)], "wf_1");
  return { file: `${base}.jsonl`, open };
}

// The pane's clock, a second at a time, until f() holds.
async function until(p, f, what, s = 40) {
  for (let i = 0; i < s * 5; i++) {
    if (f()) return;
    if (i % 5 === 4) for (const e of p.cx.everies.filter((x) => x.ms === 1000)) e.fn(p.cx);
    p.cx.flush(200, 2);
    await sleep(200);
  }
  throw new Error(`never: ${what}`);
}
async function open(file, prep = null) {
  localMachine();
  const p = localPane(file, prep);
  p.v.width = p.v.paneW = 400;
  await until(p, () => settled(p.v) && p.v.agv?.all, "the session and its agents");
  return p;
}
const shows = (p, file) => until(p, () => settled(p.v) && p.v.current().file === file, file.split("/").pop());
const has = (c, id) => c.some(([n, x]) => n === "id" && x === id);
const words = (c) => c.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
const click = (p, id) => handlerAfterId(frame(p.v, p.cx), id, "on_click")({}, p.cx);

test("the Chat has the count of its agents, a click lists them in a narrow pane, an agent opens as a chat, and the arrows go back", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  expect(words(frame(v, cx))).toContain("3 agents");
  click(p, "th-agents-count");
  let c = frame(v, cx);
  expect([has(c, "th-agents-list"), has(c, "threads-list"), has(c, "th-traj-heading")]).toEqual([true, false, false]);
  for (const w of ["Working · 1", "Find the tax rules", "Map the checkout", "Workflow"]) expect(words(c)).toContain(w);
  // The one at work.
  click(p, "th-agent-a:a2");
  await shows(p, S.open);
  c = frame(v, cx);
  expect(v.current().turns.map((t) => t.prompt)).toEqual(["Find the rules"]);
  expect([has(c, "th-agents-list"), has(c, "th-agent-back"), has(c, "th-state")]).toEqual([false, true, false]);
  for (const w of ["Find the tax rules", "Working"]) expect(words(c)).toContain(w);
  // Not the session's own state: that one waits for its person, and this agent goes on.
  const its = H.state.terminals[0];
  its.status = "blocked";
  expect([v.status(), v.termStatus(), v.agentStateNow()?.word]).toEqual(["working", "blocked", "Working"]);
  // What it writes next comes in by itself.
  appendFileSync(S.open, lines(says(20, "Two rules were found.", side)));
  await until(p, () => v.current().turns[0]?.done, "the agent's end");
  expect(JSON.stringify(v.current().turns[0])).toContain("Two rules were found.");
  // Esc goes to the list, and Esc there to the Chat.
  v.key(keyEv("escape"), cx);
  await shows(p, S.file);
  c = frame(v, cx);
  expect(has(c, "th-agents-list")).toBe(true);
  handlerAfterId(c, "threads-root", "on_key_down")(keyEv("escape"), cx);
  c = frame(v, cx);
  expect([has(c, "th-agents-list"), has(c, "threads-list"), v.agentsWant()]).toEqual([false, true, null]);
  expect(v.current().turns.map((t) => t.prompt)).toEqual(["Add up the cart"]);
});

test("a run's agents have a list of their own, and one of them opens as a chat", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  click(p, "th-agents-count");
  click(p, "th-agent-r:wf_1");
  await until(p, () => has(frame(v, cx), "th-agent-a:a3"), "the run's agents");
  expect(words(frame(v, cx))).not.toContain("Find the tax rules");
  click(p, "th-agent-a:a3");
  await until(p, () => v.current()?.loaded && v.current().file.endsWith("/workflows/wf_1/agent-a3.jsonl"), "the run's agent");
  expect(v.current().turns.map((t) => t.prompt)).toEqual(["Count"]);
  expect(words(frame(v, cx))).toContain("Done");
  click(p, "th-agent-back");
  await until(p, () => v.current()?.loaded && has(frame(v, cx), "th-agent-a:a3"), "the run's list again");
});

test("in the Inspector's pane the list has the Inspector's place while it is asked for, and gives it back", async () => {
  const S = session();
  const p = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now(), own: false } };
  });
  const { v, cx } = p;
  let c = frame(v, cx);
  expect([has(c, "th-agents-list"), has(c, "th-agents-close"), has(c, "th-traj-heading")]).toEqual([true, true, false]);
  click(p, "th-agent-a:a2");
  await shows(p, S.open);
  expect(has(frame(v, cx), "threads-list")).toBe(true);
  // Put away from the Chat while the agent is open: the Inspector is back, on the session.
  H.state.shared["threads.agentsByTerminal"] = {};
  await shows(p, S.file);
  c = frame(v, cx);
  expect([has(c, "th-agents-list"), has(c, "th-traj-heading"), v.traj]).toEqual([false, true, true]);
});

test("a session's agents are asked for soon while the list is open, one writes or the session changed, and seldom else", () => {
  const all = { now: 1e6, agents: [{ state: "open", at: 1e6 - 200000 }], runs: [] };
  const a = { at: 1000, took: 10, version: 3, all, busy: 0 };
  const due = (more, ask) => [AGENTS_AGAIN_MS, AGENTS_IDLE_MS].map((ms) => agentsDue({ ...a, ...more }, { now: 1000 + ms, shown: false, version: 3, ...ask }));
  expect(due({}, {})).toEqual([false, true]);
  expect(due({}, { shown: true })).toEqual([true, true]);
  expect(due({}, { version: 4 })).toEqual([true, true]);
  expect(due({ all: { ...all, agents: [{ state: "open", at: 1e6 - 5000 }] } }, {})).toEqual([true, true]);
  expect(due({ all: { ...all, agents: [{ state: "done", at: 1e6 - 5000 }] } }, {})).toEqual([false, true]);
  // A slow answer is asked for less often, and none is asked for while one is out.
  expect(due({ took: 200 }, { shown: true })).toEqual([false, true]);
  expect(due({ busy: 1000 }, { shown: true })).toEqual([false, false]);
  expect(agentsDue({ ...a, busy: 1000 }, { now: 40000, shown: true, version: 3 })).toBe(true);
});
