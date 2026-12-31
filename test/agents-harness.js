// What the tests of a session's agents in the pane share (agents-pane.test.js, agents-visit.test.js):
// made-up files in the shape Claude Code 2.1.358 writes, a pane on them with the real session
// server of this checkout, and what a test reads from a drawn frame.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frame, localMachine } from "./render-harness.js";
import { localPane, newWindow, settled, sleep } from "./local-harness.js";

const at = (s) => new Date(Date.now() - 60000 + s * 1000).toISOString();
export const lines = (...l) => l.map((x) => `${JSON.stringify(x)}\n`).join("");
export const user = (s, text, more) => ({ type: "user", uuid: `u${s}`, timestamp: at(s), message: { role: "user", content: text }, ...more });
export const says = (s, text, more) => ({ type: "assistant", uuid: `a${s}`, timestamp: at(s), message: { id: `m${s}`, role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }], stop_reason: "end_turn" }, ...more });
export const side = { isSidechain: true };
// A session with a subagent that ended, one that is at it, and a run of one agent.
export function session() {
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
  return { file: `${base}.jsonl`, open, of: (id) => join(base, "subagents", `agent-${id}.jsonl`) };
}

// The pane's clock, a second at a time, until f() holds.
export async function until(p, f, what, s = 40) {
  for (let i = 0; i < s * 5; i++) {
    if (f()) return;
    if (i % 5 === 4) for (const e of p.cx.everies.filter((x) => x.ms === 1000)) e.fn(p.cx);
    p.cx.flush(200, 2);
    await sleep(200);
  }
  throw new Error(`never: ${what}`);
}
export async function open(file, prep = null) {
  localMachine();
  // The one before can still hold the server that its test stopped as lost.
  newWindow();
  const p = localPane(file, prep);
  p.v.width = p.v.paneW = 400;
  await until(p, () => settled(p.v) && p.v.agv?.all, "the session and its agents");
  return p;
}
export const shows = (p, file) => until(p, () => settled(p.v) && p.v.current().file === file, file.split("/").pop());
export const has = (c, id) => c.some(([n, x]) => n === "id" && x === id);
export const words = (c) => c.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
// A click on the element with that id: its own handler, set before the next id. c: what is on the
// screen, when it was drawn before.
export const click = (p, id, c = frame(p.v, p.cx)) => {
  const i = c.findIndex(([n, x]) => n === "id" && x === id);
  const at = c.findIndex(([n], j) => j > i && (n === "id" || n === "on_click"));
  if (i < 0 || c[at]?.[0] !== "on_click") throw new Error(`nothing to click: ${id}`);
  c[at][1]({}, p.cx);
};
