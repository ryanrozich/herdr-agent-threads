// bun test: a Codex subagent's session is read from its own first line on (core/extract.sh). Its
// file can start with a copy of its parent's history, and names in its first line where its own
// part starts (subagent_history_start_ordinal). Made-up sessions.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { refBuild } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const script = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
const dir = mkdtempSync(join(tmpdir(), "threads-codex-own-"));
const line = (n, type, payload) => ({ timestamp: `2026-12-31T10:00:${String(n).padStart(2, "0")}.000Z`, ordinal: n, type, payload });
const meta = (more) => line(0, "session_meta", { id: "00000000-0000-7000-8000-000000000002", cwd: "/w/shop", originator: "codex-tui",
  // The words Codex starts every agent with come before the number, and can name it themselves.
  base_instructions: { text: `${"Work with care. ".repeat(2000)}"subagent_history_start_ordinal":1` }, ...more });
const asked = (n, text) => line(n, "event_msg", { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", content: [{ type: "text", text }] } });
const told = (n, text) => line(n, "response_item", { type: "agent_message", author: "/root", recipient: "/root/tax", content: [{ type: "input_text", text }] });
const says = (n, text) => line(n, "response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] });
const over = (n) => line(n, "event_msg", { type: "task_complete", turn_id: "t1", duration_ms: 1000 });
const body = [asked(1, "Add up the cart"), says(2, "The cart is added up."), over(3), told(11, "Find the tax rules"), says(12, "Two rules."), over(13)];
let k = 0;
function put(more, l = body) {
  const file = join(dir, `s${k++}.jsonl`);
  writeFileSync(file, [meta(more), ...l].map((x) => `${JSON.stringify(x)}\n`).join(""));
  return file;
}
// The machines it is read on: with perl, with Node in its place, and with neither.
const tools = (without) => {
  const bin = mkdtempSync(join(dir, "bin-"));
  mkdirSync(join(bin, "x"));
  for (const t of ["sh", "head", "tail", "grep", "sed", "cut", "awk", "cat", "tr", "wc", "dd", "mktemp", "rm", "jq", "node", "perl", "cksum", "od", "dirname", "sleep", "kill", "env"]) {
    if (without.includes(t)) continue;
    const at = execFileSync("sh", ["-c", `command -v ${t} || true`], { encoding: "utf8" }).trim();
    if (at.startsWith("/")) symlinkSync(at, join(bin, t));
  }
  return bin;
};
const MACHINES = [["perl", undefined], ["Node", tools(["perl"])], ["neither", tools(["perl", "node"])]];
const read = (file, { path, offset = 0, env = {} } = {}) => execFileSync("sh", [script, file, String(offset), "8000000", "codex"], { encoding: "utf8", env: { ...process.env, ...(path ? { PATH: path } : {}), ...env } })
  .split("\n").filter(Boolean).map((l) => JSON.parse(l));
const said = (events) => events.filter((e) => e.k === "p" || e.k === "t").map((e) => e.t);
const OWN = ["Find the tax rules", "Two rules."];
const ALL = ["Add up the cart", "The cart is added up.", ...OWN];

for (const [name, path] of MACHINES) {
  test(`a subagent's session has its own part only, and its name (${name})`, () => {
    const file = put({ agent_nickname: "Ada", subagent_history_start_ordinal: 10 });
    const got = read(file, { path });
    expect(said(got)).toEqual(OWN);
    expect(got.filter((e) => e.k === "d").length).toBe(1);
    expect(got.find((e) => e.k === "an").t).toBe("Ada");
    // The whole file is read by then: the next read goes on after it.
    expect(got.find((e) => e.k === "chunk").used).toBe(statSync(file).size);
    // A read that starts further on knows it as well.
    const second = `${JSON.stringify(meta({ agent_nickname: "Ada", subagent_history_start_ordinal: 10 }))}\n${JSON.stringify(body[0])}\n`.length;
    expect(said(read(file, { path, offset: second }))).toEqual(OWN);
  });

  test(`one with no copy is read whole, and so is any other session (${name})`, () => {
    expect(said(read(put({ agent_nickname: "Ada", subagent_history_start_ordinal: null }), { path }))).toEqual(ALL);
    expect(said(read(put({}), { path }))).toEqual(ALL);
  });

  test(`where the caller names the line, that one counts (${name})`, () => {
    const file = put({ subagent_history_start_ordinal: 10 });
    expect(said(read(file, { path, env: { THREADS_FROM_ORDINAL: "0" } }))).toEqual(ALL);
  });
}

test("the first line is read to its end, however long the words Codex starts an agent with", () => {
  const file = put({ base_instructions: { text: "Work with care. ".repeat(80000) }, agent_nickname: "Ada", subagent_history_start_ordinal: 10 });
  const got = read(file);
  expect([said(got), got.find((e) => e.k === "an").t]).toEqual([OWN, "Ada"]);
  // The two in the other order.
  const turned = read(put({ subagent_history_start_ordinal: 10, agent_nickname: "Ada" }));
  expect([said(turned), turned.find((e) => e.k === "an").t]).toEqual([OWN, "Ada"]);
});

test("its turns are its own, counted from its first", () => {
  const s = refBuild(put({ subagent_history_start_ordinal: 10 }), "codex");
  expect(s.turns.map((t) => [t.n, t.prompt, t.sender.kind])).toEqual([[1, "Find the tax rules", "peer"]]);
});
