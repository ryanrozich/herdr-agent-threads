// The agents of a Codex and of an OpenCode session in the pane (agentsview.js): the count, the list
// and one of them as a chat, on the real session server of this checkout. Each one is a session of
// its own there, so what is made up here is two such sessions.
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reply } from "../mods/agent-threads/core/turns.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { click, has, lines, open, session, shows, until, words } from "./agents-harness.js";
import { frame, setup } from "./render-harness.js";
import { cleanup, settled, sleep } from "./local-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const T0 = Date.now() - 60000;
const uuid = (n) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const all = (v) => v.current().turns.map((t) => `${t.prompt}\n${reply(t)}`).join("\n");

function codex() {
  const day = new Date(T0);
  const dir = join(mkdtempSync(join(tmpdir(), "threads-agents-codex-")), ".codex/sessions", String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, "0"), String(day.getUTCDate()).padStart(2, "0"));
  mkdirSync(dir, { recursive: true });
  const line = (s, type, payload) => ({ timestamp: new Date(T0 + s * 1000).toISOString(), ordinal: s, type, payload });
  const put = (n, up, name, l, more = {}) => {
    const file = join(dir, `rollout-2026-12-31T10-00-0${n}-${uuid(n)}.jsonl`);
    writeFileSync(file, lines(line(0, "session_meta", { id: uuid(n), ...(up ? { parent_thread_id: uuid(up) } : {}), timestamp: new Date(T0).toISOString(), cwd: "/w/shop", originator: "codex-tui", ...more,
      source: up ? { subagent: { thread_spawn: { parent_thread_id: uuid(up), depth: 1, agent_path: `/root/${name}` } } } : "cli" }), line(1, "turn_context", { model: "gpt-5.5-codex", effort: "low" }), ...l));
    return file;
  };
  const asked = (s, text) => line(s, "event_msg", { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", content: [{ type: "text", text }] } });
  const told = (s, text) => line(s, "response_item", { type: "agent_message", author: "/root", recipient: "/root/tax_rules", content: [{ type: "input_text", text }] });
  const says = (s, text) => line(s, "response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] });
  const over = (s) => line(s, "event_msg", { type: "task_complete", turn_id: "t1", duration_ms: 1000 });
  const file = put(1, null, null, [asked(2, "Add up the cart"), says(3, "The cart is added up."), over(4)]);
  // The one it opens begins with a copy of the session's own talk, as Codex writes it. The other one
  // was written in last, and is the list's first.
  const agent = put(2, 1, "tax_rules", [asked(2, "Add up the cart"), says(3, "The cart is added up."), over(4), told(5, "Find the tax rules"), says(6, "Two rules were found."), over(7)], { subagent_history_start_ordinal: 5 });
  put(3, 1, "map_it", [told(20, "Map the shop"), says(21, "It is mapped."), over(22)]);
  return { file, agent, id: uuid(2), name: "tax_rules", from: "root", other: uuid(3), more: () => appendFileSync(agent, lines(told(8, "Count them again"), says(9, "Still two of them."), over(10))) };
}

function opencode() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-agents-oc-")), "opencode.db");
  const db = new Database(path);
  // As OpenCode keeps it: a read holds up no write.
  db.run("pragma journal_mode = wal");
  db.run("create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer, idle_outcome text, agent text, model text)");
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  const add = (id, up, title, end = 4000) => db.run("insert into session_v2 values (?, 'prj', ?, '/w/shop', ?, ?, ?, null, ?, ?, 'succeeded', 'explore', null)", [id, up, title, T0, T0 + end, T0, T0 + end]);
  let seq = 0;
  const row = (sid, type, s, data) => { seq++; db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [`msg_${seq}`, sid, type, seq, T0 + s * 1000, T0 + s * 1000, JSON.stringify({ time: { created: T0 + s * 1000 }, ...data })]); };
  const turn = (sid, s, ask, text) => {
    row(sid, "user", s, { text: ask, files: [], agents: [] });
    row(sid, "assistant", s + 1, { time: { created: T0 + s * 1000, completed: T0 + s * 1000 + 1000 }, agent: "explore", model: { id: "glm-5.3", providerID: "opencode", variant: "default" }, content: [{ type: "text", text }], finish: "stop", tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } });
    row(sid, "idle", s + 2, { outcome: "succeeded" });
  };
  add("ses_main0001", null, "Cart");
  add("ses_agent002", "ses_main0001", "Map the shop", 22000);
  add("ses_agent001", "ses_main0001", "Find the tax rules");
  turn("ses_main0001", 0, "Add up the cart", "The cart is added up.");
  turn("ses_agent002", 1, "Map it", "It is mapped.");
  turn("ses_agent001", 1, "Find the rules", "Two rules were found.");
  return { file: `${path}#ses_main0001`, agent: `${path}#ses_agent001`, id: "ses_agent001", name: "Find the tax rules", from: "main", other: "ses_agent002", more: () => turn("ses_agent001", 5, "Count them again", "Still two of them.") };
}

for (const [name, make] of [["Codex", codex], ["OpenCode", opencode]]) {
  test(`the count, the list and one agent of a ${name} session, and the way back`, async () => {
    const S = make();
    const p = await open(S.file);
    const { v, cx } = p;
    expect(all(v)).toContain("The cart is added up.");
    expect(v.agv.all.agents.map((a) => a.id)).toEqual([S.other, S.id]);
    expect(v.agv.all.agents.filter((a) => a.id === S.id).map((a) => [a.name, a.state])).toEqual([[S.name, "done"]]);
    const session = v.current();
    click(p, "th-agents-count");
    let c = frame(v, cx);
    expect(has(c, `th-agent-a:${S.id}`)).toBe(true);
    expect(words(c)).toContain(S.name);
    click(p, `th-agent-a:${S.id}`);
    await shows(p, S.agent);
    expect([all(v).includes("Two rules were found."), all(v).includes("The cart is added up."), all(v).includes("It is mapped.")]).toEqual([true, false, false]);
    // What it was asked is the agent's that started it, and no person's.
    expect(v.current().turns.map((t) => [t.sender.kind, t.sender.name])).toEqual([["peer", S.from]]);
    c = frame(v, cx);
    expect(has(c, "th-agent-back")).toBe(true);
    expect(words(c)).toContain("Done");
    // It goes on while it is shown.
    S.more();
    await until(p, () => settled(v) && all(v).includes("Still two of them."), "the agent's next turn");
    click(p, "th-agent-back");
    await shows(p, S.file);
    expect(v.current() === session).toBe(true);
    expect(has(frame(v, cx), `th-agent-a:${S.id}`)).toBe(true);
  });
}

for (const [name, make] of [["Codex", codex], ["OpenCode", opencode]]) {
  test(`a server that lists only Claude Code's sessions: no agents over a ${name} session, and none of the session before`, async () => {
    const p = await open(session().file);
    const { v, cx } = p;
    const count = () => has(frame(v, cx), "th-agents-count");
    expect(count()).toBe(true);
    click(p, "th-agents-count");
    const drawn = frame(v, cx);
    // As the server before this one says it.
    const { ws } = globalThis.__agentThreadsWindow;
    const { harnesses, ...old } = ws.caps.agents;
    expect(harnesses).toContain(make === codex ? "codex" : "opencode");
    ws.caps.agents = { ...old, rev: 2 };
    const S = make();
    v.pick({ path: S.file }, cx);
    for (let i = 0; i < 100 && !(settled(v) && v.current()?.file === S.file); i++) { cx.flush(200, 2); await sleep(100); }
    // It is drawn again without the old list, and a row still on the screen does nothing.
    let draws = 0;
    const { notify } = cx;
    cx.notify = (...x) => { draws++; return notify.apply(cx, x); };
    v.agentsTick(cx);
    cx.notify = notify;
    expect([v.agv, draws]).toEqual([null, 1]);
    click(p, "th-agent-r:wf_1", drawn);
    expect(count()).toBe(false);
    // Nothing is asked for it, and none of it opens.
    expect([v.agv, v.agentsAsk(v.current())]).toEqual([null, false]);
    v.agentOpen(S.id, cx);
    expect(v.agentIn ?? null).toBe(null);
  });
}
