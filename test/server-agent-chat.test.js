// bun test: one of a session's agents read as a session of its own (docs/protocol.md "One of a
// session's agents", server/agents.js find): every op that reads a session, with agent, and run
// for one of a workflow run. Everything here is made up, in the shape Claude Code
// 2.1.358 writes.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { reply } from "../mods/agent-threads/core/turns.js";
import { agentEvent } from "../mods/agent-threads/server/agents.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { nameOf } from "../mods/agent-threads/server/searchindex.js";
import { AGENT_READS, capabilities, check, checkWs, fromWire } from "../mods/agent-threads/server/protocol.js";
import { listenWs } from "../mods/agent-threads/server/ws.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-agent-chat-"));
const server = createServer({});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const T0 = Date.UTC(2026, 11, 31, 9, 0, 0);
let made = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
const line = (s, type, content, more = {}) => ({ type, uuid: uuid(), parentUuid: null, isSidechain: true, agentId: "a1", timestamp: new Date(T0 + s * 1000).toISOString(), message: { role: type, content, ...(type === "assistant" ? { id: `m${s}`, model: "claude-haiku-5-5", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } } : {}) }, ...more });
const user = (s, text, more) => line(s, "user", text, more);
const says = (s, text) => line(s, "assistant", [{ type: "text", text }]);
const call = (s, id, name, input) => { const l = line(s, "assistant", [{ type: "tool_use", id, name, input }]); l.message.stop_reason = "tool_use"; return l; };
const result = (s, id, text, more = []) => line(s, "user", [{ type: "tool_result", tool_use_id: id, content: text }, ...more]);
const typed = { origin: { kind: "human" } };
const put = (path, lines) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join("")); };

let n = 0;
// A session of one turn, whose agents agent() writes.
function session(main = [user(0, "Get the checkout ready", { isSidechain: false }), { ...says(1, "I started some agents."), isSidechain: false }]) {
  const base = join(dir, `s${++n}`);
  put(`${base}.jsonl`, main);
  const path = (id, run) => join(base, "subagents", ...(run ? ["workflows", run] : []), `agent-${id}.jsonl`);
  const sent = async (op, more) => JSON.parse(await server.handle(JSON.stringify({ id: "a", v: 2, op, file: `${base}.jsonl`, harness: "claude", ...more })));
  return {
    base, main, path, sent,
    agent(id, meta, lines, run) { put(path(id, run), lines); if (meta) writeFileSync(path(id, run).replace(/jsonl$/, "meta.json"), JSON.stringify(meta)); },
    ask: async (op, more) => { const r = await sent(op, more); expect(r.error).toBeUndefined(); return r.ok; },
  };
}
const sub = (description, more = {}) => ({ agentType: "Explore", description, ...more });
const list = (r) => r.turns.map((x) => fromWire(x)).map((t) => [t.sender.kind, t.sender.name ?? null, t.prompt, reply(t), Boolean(t.done)]);

test("a teammate's session has the lead's message, what a person typed and both replies", async () => {
  const S = session();
  S.agent("areviewer-1", { name: "reviewer", taskKind: "in_process_teammate" }, [
    user(1, '<teammate-message teammate_id="team-lead" summary="Read it">\nRead src/search.js\n</teammate-message>'), says(3, "One test is missing."),
    user(5, "Which one?", typed), says(7, "The one for umlauts."),
  ]);
  const r = await S.ask("turns", { agent: "areviewer-1" });
  expect(list(r)).toEqual([["peer", "team-lead", "Read src/search.js", "One test is missing.", true], ["you", null, "Which one?", "The one for umlauts.", true]]);
  expect([r.turns[1].model, r.turns[1].durationMs]).toEqual(["claude-haiku-5-5", 2000]);
  const o = await S.ask("open", { agent: "areviewer-1" });
  expect([o.count, o.loaded, o.missing]).toEqual([2, true, false]);
  // The session itself is as it was.
  expect(list(await S.ask("turns"))).toEqual([["you", null, "Get the checkout ready", "I started some agents.", true]]);
});

test("a subagent's prompt is from whoever started it, not from the person", async () => {
  const S = session();
  S.agent("a1", sub("Map the checkout"), [user(1, "Map it"), says(2, "Three files.")]);
  S.agent("a2", sub("Find the rules", { parentAgentId: "a1" }), [user(1, "Find them"), says(2, "Two places."), user(3, "And in tests?"), says(4, "None.")]);
  expect(list(await S.ask("turns", { agent: "a1" }))).toEqual([["peer", "main", "Map it", "Three files.", true]]);
  expect(list(await S.ask("turns", { agent: "a2" })).map((t) => t.slice(0, 3))).toEqual([["peer", "Map the checkout", "Find them"], ["peer", "Map the checkout", "And in tests?"]]);
});

test("a workflow run's agent is read by the run's name and its own", async () => {
  const S = session();
  S.agent("w1", { agentType: "workflow-subagent" }, [user(1, "Look for faults"), says(2, "None found.")], "wf_1");
  expect(list(await S.ask("turns", { agent: "w1", run: "wf_1" }))).toEqual([["peer", "main", "Look for faults", "None found.", true]]);
  expect((await S.sent("turns", { agent: "w1" })).error.code).toBe("read_failed");
});

test("a fork's session starts at its own prompt, with its caller's records copied or only named", async () => {
  const S = session();
  const own = (s) => [call(s, "toolu_f", "Agent", { prompt: "Check the tax" }), result(s + 1, "toolu_f", "Fork started", [{ type: "text", text: "Check the tax" }]), says(s + 3, "It is right.")];
  S.agent("af1", sub("Named", { isFork: true }), [{ type: "fork-context-ref", parentSessionId: "x" }, ...own(5)]);
  S.agent("af2", sub("Copied", { isFork: true }), [...S.main.map((l) => ({ ...l, isSidechain: true })), ...own(5)]);
  for (const agent of ["af1", "af2"]) expect(list(await S.ask("turns", { agent }))).toEqual([["peer", "main", "Check the tax", "It is right.", true]]);
});

test("a fork's thinking is its own, not its caller's", async () => {
  const thinks = (s, t) => line(s, "assistant", [{ type: "thinking", thinking: t, signature: "x" }]);
  const S = session([user(0, "Get the checkout ready"), thinks(1, "The caller weighs it."), says(2, "Ready."), user(3, "And the tax"), thinks(3.5, "The caller counts it."), says(4, "I started one.")].map((l) => ({ ...l, isSidechain: false })));
  S.agent("af1", sub("Copied", { isFork: true }), [...S.main.map((l) => ({ ...l, isSidechain: true })), call(5, "toolu_f", "Agent", { prompt: "Check the tax" }), result(6, "toolu_f", "Fork started", [{ type: "text", text: "Check the tax" }]), thinks(7, "The fork adds it up."), says(8, "It is right.")]);
  const said = JSON.stringify(await S.ask("thinking", { agent: "af1", n: 1 }));
  expect([said.includes("The fork adds it up."), said.includes("The caller weighs it.")]).toEqual([true, false]);
  // The caller's turn, named by its own time and prompt, is not one of the fork's.
  for (const [ts, prompt] of [[T0, "Get the checkout ready"], [T0 + 3000, "And the tax"]]) {
    const of = await S.ask("thinking", { agent: "af1", ts, prompt_head: prompt });
    expect([of.found, /The caller (weighs|counts) it/.test(JSON.stringify(of))]).toEqual([false, false]);
  }
});

test("a subagent a skill started has its first record as its prompt", async () => {
  const S = session();
  S.agent("as1", sub("review"), [user(1, "You review changes.", { isMeta: true }), says(2, "Nothing to say.")]);
  expect(list(await S.ask("turns", { agent: "as1" }))).toEqual([["peer", "main", "You review changes.", "Nothing to say.", true]]);
});

test("a fork whose file is written again, or whose caller cannot be read, never shows its caller's chat", async () => {
  const S = session();
  const copied = S.main.map((l) => ({ ...l, isSidechain: true }));
  const own = (s, text) => [call(s, "toolu_f", "Agent", { prompt: text }), result(s + 1, "toolu_f", "Fork started", [{ type: "text", text }]), says(s + 3, "Yes.")];
  const meta = sub("Copied", { isFork: true });
  S.agent("af1", meta, [...copied, ...own(5, "Check the tax")]);
  const prompts = async (agent) => (await S.ask("turns", { agent })).turns.map((t) => t.prompt);
  expect(await prompts("af1")).toEqual(["Check the tax"]);
  S.agent("af1", meta, [...copied, ...own(50, "Check it again")].slice(0, -1));
  expect(await prompts("af1")).toEqual(["Check it again"]);
  if (process.getuid?.() === 0) return;
  S.agent("af2", meta, [...copied, ...own(5, "Check the tax")]);
  chmodSync(`${S.base}.jsonl`, 0);
  expect((await S.sent("turns", { agent: "af2" })).error?.code).toBe("read_failed");
  chmodSync(`${S.base}.jsonl`, 0o600);
  expect(await prompts("af2")).toEqual(["Check the tax"]);
});

test("a fork's file that is still being written: half a line, and copies that come in two writes", async () => {
  const S = session([user(0, "One"), says(1, "First."), user(2, "Two"), says(3, "Second.")].map((l) => ({ ...l, isSidechain: false })));
  const copied = S.main.map((l) => `${JSON.stringify({ ...l, isSidechain: true })}\n`).join("");
  const own = [call(5, "toolu_f", "Agent", { prompt: "Mine" }), result(6, "toolu_f", "Fork started", [{ type: "text", text: "Mine" }]), says(8, "Yes.")].map((l) => `${JSON.stringify(l)}\n`).join("");
  const half = copied.indexOf("\n") + 1;
  for (const [id, cut] of [["ah1", half - 1], ["ah2", half - 20], ["ah3", half], ["ah4", copied.length - 1]]) {
    S.agent(id, sub("Copied", { isFork: true }), []);
    writeFileSync(S.path(id), copied.slice(0, cut));
    const first = await S.ask("turns", { agent: id, wait_ms: 3000 });
    expect([id, first.turns.length, first.loaded]).toEqual([id, 0, true]);
    appendFileSync(S.path(id), copied.slice(cut) + own);
    expect([id, list(await S.ask("turns", { agent: id, wait_ms: 10000 }))]).toEqual([id, [["peer", "main", "Mine", "Yes.", true]]]);
  }
});

test("an agent whose other file is written by half is not read until it is whole", async () => {
  const S = session();
  const own = [call(5, "toolu_f", "Agent", { prompt: "Mine" }), result(6, "toolu_f", "Fork started", [{ type: "text", text: "Mine" }]), says(8, "Yes.")];
  S.agent("ab1", null, [...S.main.map((l) => ({ ...l, isSidechain: true })), ...own]);
  const meta = S.path("ab1").replace(/jsonl$/, "meta.json");
  writeFileSync(meta, '{"isFork":tr');
  expect((await S.sent("turns", { agent: "ab1" })).error).toMatchObject({ code: "read_failed", message: "The agent's agent-ab1.meta.json is not whole or not readable" });
  writeFileSync(meta, '{"isFork":true}');
  expect(list(await S.ask("turns", { agent: "ab1" })).map((t) => t[2])).toEqual(["Mine"]);
  // One that is broken for the agent that started it: its id is its name.
  S.agent("ab2", sub("Go on", { parentAgentId: "ab3" }), [user(1, "Go on"), says(2, "Done.")]);
  writeFileSync(S.path("ab3").replace(/jsonl$/, "meta.json"), "{");
  expect(list(await S.ask("turns", { agent: "ab2" }))[0].slice(0, 3)).toEqual(["peer", "ab3", "Go on"]);
});

test("a caller's message with a long run of spaces is read at once", () => {
  const spaces = " ".repeat(200000);
  const event = agentEvent({ team: false, from: "main" });
  const start = performance.now();
  const sent = (t) => event({ k: "p", o: "peer", t: `The coordinator sent a message while you were working:\n${t}` }).t;
  expect(sent(`Do${spaces}it`)).toBe(`Do${spaces}it`);
  expect(sent(`Do it${spaces}\n\nAddress this before completing your current task.${spaces}`)).toBe("Do it");
  expect(sent("Address this before completing your current task. Then stop.")).toBe("Address this before completing your current task. Then stop.");
  expect(performance.now() - start).toBeLessThan(1000);
});

test("a fork whose caller's transcript is gone is not read, unless it holds no copy of it", async () => {
  const S = session();
  const own = [call(5, "toolu_f", "Agent", { prompt: "Mine" }), result(6, "toolu_f", "Fork started", [{ type: "text", text: "Mine" }]), says(8, "Yes.")];
  const meta = sub("Of another", { isFork: true, parentAgentId: "agone" });
  S.agent("ag1", meta, [...S.main.map((l) => ({ ...l, isSidechain: true })), ...own]);
  S.agent("ag2", meta, [{ type: "fork-context-ref", parentSessionId: "x" }, ...own]);
  expect((await S.sent("turns", { agent: "ag1" })).error).toMatchObject({ code: "read_failed", message: "The transcript this agent was forked from is not there" });
  expect(list(await S.ask("turns", { agent: "ag2" })).map((t) => t[2])).toEqual(["Mine"]);
});

test("an agent whose other file comes after its transcript is read by it from then on", async () => {
  const S = session();
  S.agent("ar-1", null, [user(1, "Which one?", typed), says(2, "The second.")]);
  const at = (await S.ask("turns", { agent: "ar-1" })).cursor;
  expect(list(await S.ask("turns", { agent: "ar-1" }))[0][0]).toBe("peer");
  writeFileSync(S.path("ar-1").replace(/jsonl$/, "meta.json"), JSON.stringify({ name: "reviewer", taskKind: "in_process_teammate" }));
  const r = await S.ask("turns", { agent: "ar-1", since: at });
  expect([r.replaced, list(r).map((t) => t[0])]).toEqual([true, ["you"]]);
});

for (const [how, env] of [["with jq", {}], ["without jq", { THREADS_NOJQ: "1" }]]) {
  test(`what its caller sends a subagent at work is a prompt of its own, read ${how}`, async () => {
    const S = session();
    const other = createServer({ env: { ...process.env, ...env } });
    S.agent("a1", sub("Map"), [user(1, "Map it"), says(2, "Three files."),
      user(3, "The coordinator sent a message while you were working:\nAlso the tests.\n\nAddress this before completing your current task.\n", { isMeta: true, parentUuid: "x", origin: { kind: "coordinator" } }), says(4, "Two more.")]);
    const r = JSON.parse(await other.handle(JSON.stringify({ id: 1, v: 2, op: "turns", file: `${S.base}.jsonl`, harness: "claude", agent: "a1" }))).ok;
    other.close();
    expect(list(r)).toEqual([["peer", "main", "Map it", "Three files.", true], ["peer", "main", "Also the tests.", "Two more.", true]]);
  });
}

test("a run's agent has one opening prompt: the person's request and its own task", async () => {
  const S = session();
  const asked = "[Workflow harness — user request] The harness relays it below:\n  Review the change";
  const task = "[Workflow harness — computed task] It was made by a script:\n  Look for races";
  S.agent("w1", {}, [user(1, asked), user(1, task, { brief: true }), line(2, "assistant", [{ type: "thinking", thinking: "Where are locks?", signature: "x" }]), says(4, "None.")], "wf_1");
  const w = { agent: "w1", run: "wf_1" };
  const r = await S.ask("turns", w);
  const prompt = "[Workflow harness — user request]\n  Review the change\n\n[Workflow harness — computed task]\n  Look for races";
  expect(list(r)).toEqual([["peer", "main", prompt, "None.", true]]);
  const [t] = r.turns;
  for (const by of [{ n: 1 }, { ts: t.ts, prompt_head: prompt }]) expect(JSON.stringify(await S.ask("thinking", { ...w, ...by }))).toContain("Where are locks?");
  // With the request alone, and with something in between, nothing is lost.
  const ev = agentEvent({ team: false, from: "main" });
  const p = { k: "p", o: "human", ts: 1, t: asked };
  expect([ev(p), ev({ k: "t", t: "x" })]).toEqual([null, [{ ...p, o: "peer", n: "main", t: "[Workflow harness — user request]\n  Review the change" }, { k: "t", t: "x" }]]);
});

test("a run's agent whose file is written again keeps nothing of the request it had before", async () => {
  const S = session();
  const w = { agent: "w2", run: "wf_2" };
  S.agent("w2", {}, [user(1, `[Workflow harness — user request] The harness relays it below:\n  Review the change ${"with care ".repeat(40)}`)], "wf_2");
  expect(list(await S.ask("turns", w))).toEqual([]);
  S.agent("w2", {}, [user(9, "Look for races"), says(10, "None.")], "wf_2");
  const r = await S.ask("turns", w);
  expect(list(r)).toEqual([["peer", "main", "Look for races", "None.", true]]);
  expect(r.turns[0].ts).toBe(T0 + 9000);
});

test("calls, detail and turn read the agent's transcript", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read"), call(2, "toolu_r", "Read", { file_path: "cart/total.ts" }), result(4, "toolu_r", "line one\nline two"), says(5, "Two lines.")]);
  const c = await S.ask("calls", { agent: "a1", ids: ["toolu_r"] });
  expect(c.stdout).toContain("line one");
  expect((await S.ask("calls", { ids: ["toolu_r"] })).stdout).not.toContain("line one");
  await S.ask("open", { agent: "a1" });
  const d = await S.ask("detail", { agent: "a1", rev: 2, call: "toolu_r" });
  expect([d.name, JSON.stringify(d).includes("line two")]).toEqual(["Read", true]);
  expect((await S.ask("turn", { agent: "a1", n: 1 })).n).toBe(1);
});

test("search, ledger, thinking and image read the agent's transcript", async () => {
  const S = session();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const first = user(1, "");
  first.message.content = [{ type: "text", text: "Look at the umlauts" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }];
  const thinks = line(2, "assistant", [{ type: "thinking", thinking: "Straße has two forms.", signature: "x" }]);
  S.agent("a1", sub("Look"), [first, thinks, call(3, "toolu_r", "Read", { file_path: "a.ts" }), result(4, "toolu_r", "ok"), says(5, "Two forms.")]);
  const hits = async (more) => (await S.ask("search", { q: "umlauts", stream: "s", seq: 1, ...more })).count;
  expect([await hits({ agent: "a1" }), await hits({})]).toEqual([1, 0]);
  const rows = JSON.stringify(await S.ask("ledger", { agent: "a1" }));
  expect([rows.includes("toolu_r"), rows.includes("Look at the umlauts")]).toEqual([true, true]);
  expect(JSON.stringify(await S.ask("thinking", { agent: "a1", n: 1 }))).toContain("Straße has two forms.");
  expect(JSON.stringify(await S.ask("image", { agent: "a1", u: first.uuid, i: 0 }))).toContain(png);
  // Not in the session itself.
  expect((await S.sent("image", { u: first.uuid, i: 0 })).error.code).toBe("read_failed");
});

test("a subscription gets what an agent writes, and none for an agent that is not there", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read")]);
  const address = { op: "subscribe", id: 1, v: 2, file: `${S.base}.jsonl`, harness: "claude" };
  expect([checkWs({ ...address, agent: "a1" }), checkWs({ ...address, agent: "../x" })?.code]).toEqual([null, "bad_request"]);
  expect(await server.sided({ ...address, agent: "gone" })).toBe(null);
  const { cursor } = await S.ask("turns", { agent: "a1" });
  let told = () => {};
  const next = new Promise((r) => { told = r; });
  const own = await server.sided({ ...address, agent: "a1" });
  const one = server.subscribe({ ...own, cursor }, () => { const ev = one.take(); if (ev) told(ev); });
  appendFileSync(S.path("a1"), `${JSON.stringify(says(3, "All read."))}\n`);
  const ev = await next;
  one.close();
  expect(["appended", "updated"]).toContain(ev.kind);
  expect(ev.ok).toContain("All read.");
});

// What a subscription is told, as [kind, the prompts' senders], until done(told) holds.
async function told(S, agent, change, done) {
  const own = await server.sided({ op: "subscribe", id: 1, v: 2, file: `${S.base}.jsonl`, harness: "claude", agent });
  const got = [];
  let wake = () => {};
  const sub1 = server.subscribe(own, () => { for (let ev = sub1.take(); ev; ev = sub1.take()) got.push([ev.kind, (JSON.parse(ev.ok).turns ?? []).map((x) => fromWire(x).sender.kind)]); wake(); });
  await change(got);
  while (!done(got)) await new Promise((r) => { wake = r; });
  sub1.close();
  return got;
}

test("a subscription learns by itself what an agent is, and when its caller can be read again", async () => {
  const S = session();
  S.agent("at-1", null, [user(1, "Which one?", typed), says(2, "The second.")]);
  const first = await told(S, "at-1", async () => {
    await S.ask("turns", { agent: "at-1" });
    writeFileSync(S.path("at-1").replace(/jsonl$/, "meta.json"), JSON.stringify({ name: "reviewer", taskKind: "in_process_teammate" }));
    appendFileSync(S.path("at-1"), [user(5, "And now?", typed), says(6, "The third.")].map((l) => `${JSON.stringify(l)}\n`).join(""));
  }, (got) => got.some(([, by]) => by.length === 2 && by.every((k) => k === "you")) || got.some(([k]) => k === "replaced"));
  expect(first[0]).toEqual(["appended", ["peer"]]);
  expect(list(await S.ask("turns", { agent: "at-1" })).map((t) => t[0])).toEqual(["you", "you"]);
  // Also when nothing more is written to the agent's own file.
  S.agent("at-2", null, [user(1, "Which one?", typed), says(2, "The second.")]);
  const late = await told(S, "at-2", async () => {
    await S.ask("turns", { agent: "at-2" });
    writeFileSync(S.path("at-2").replace(/jsonl$/, "meta.json"), JSON.stringify({ name: "reviewer", taskKind: "in_process_teammate" }));
  }, (g) => g.some(([k, by]) => k === "replaced" || by.includes("you")));
  expect(late[0]).toEqual(["appended", ["peer"]]);
  if (process.getuid?.() === 0) return;
  S.agent("af3", sub("Copied", { isFork: true }), [...S.main.map((l) => ({ ...l, isSidechain: true })), call(5, "toolu_f", "Agent", { prompt: "Mine" }), result(6, "toolu_f", "Fork started", [{ type: "text", text: "Mine" }]), says(8, "Yes.")]);
  chmodSync(`${S.base}.jsonl`, 0);
  const got = await told(S, "af3", async () => {
    const e = (await S.sent("turns", { agent: "af3" })).error;
    expect([e?.code, e?.message]).toEqual(["read_failed", expect.stringContaining("could not be read")]);
    chmodSync(`${S.base}.jsonl`, 0o600);
  }, (g) => g.some(([k]) => k === "appended"));
  expect(got).toEqual([["failed", []], ["appended", ["peer"]]]);
});

test("over the WebSocket a subscription to an agent gets its turns, and one that is not there an error", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read"), says(2, "All read.")]);
  const listen = await listenWs(server);
  const ws = new WebSocket(`ws://127.0.0.1:${listen.port}/`);
  const got = [];
  let wake = () => {};
  ws.onmessage = (ev) => { got.push(JSON.parse(String(ev.data))); wake(); };
  await new Promise((r) => { ws.onopen = r; });
  const until = async (f) => { while (!got.some(f)) await new Promise((r) => { wake = r; }); return got.find(f); };
  const say = (m) => ws.send(JSON.stringify({ v: 2, ...m }));
  say({ id: 1, op: "hello", token: listen.token });
  await until((m) => m.id === 1);
  const address = { op: "subscribe", file: `${S.base}.jsonl`, harness: "claude" };
  say({ id: 2, ...address, agent: "gone" });
  expect((await until((m) => m.id === 2)).error?.code).toBe("read_failed");
  say({ id: 3, ...address, agent: "a1" });
  const own = (await until((m) => m.id === 3)).ok.sub;
  const push = await until((m) => m.sub === own || m.push?.sub === own);
  expect(JSON.stringify(push)).toContain("All read.");
  ws.close();
  listen.close();
});

test("a subscription whose agent is not found by its deadline is refused, and begins nothing later", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read"), says(2, "All read.")]);
  let go;
  const held = new Promise((r) => { go = r; });
  const listen = await listenWs({ ...server, sided: async (req) => { await held; return server.sided(req); } });
  const ws = new WebSocket(`ws://127.0.0.1:${listen.port}/`);
  const got = [];
  let wake = () => {};
  ws.onmessage = (ev) => { got.push(JSON.parse(String(ev.data))); wake(); };
  await new Promise((r) => { ws.onopen = r; });
  const reply = async (id) => { while (!got.some((m) => m.id === id)) await new Promise((r) => { wake = r; }); return got.find((m) => m.id === id); };
  const say = (m) => ws.send(JSON.stringify({ v: 2, ...m }));
  say({ id: 1, op: "hello", token: listen.token });
  await reply(1);
  const address = { op: "subscribe", file: `${S.base}.jsonl`, harness: "claude", agent: "a1" };
  say({ id: 2, ...address, deadline_ms: 5 });
  expect((await reply(2)).error?.code).toBe("timeout");
  go();
  say({ id: 3, ...address, deadline_ms: 20000 });
  expect((await reply(3)).ok.sub).toBeDefined();
  expect(got.filter((m) => m.id === 2).length).toBe(1);
  ws.close();
  listen.close();
});

test("follow answers as soon as a running agent writes, and turns since its cursor has the rest", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read"), call(2, "toolu_r", "Read", { file_path: "a.ts" })]);
  const at = (await S.ask("turns", { agent: "a1" })).cursor;
  const told = S.ask("follow", { agent: "a1", cursor: at, wait_ms: 20000 });
  await new Promise((r) => setTimeout(r, 300));
  // The session's own lines, and another agent's, are none of this one's.
  S.agent("a2", sub("Other"), [user(1, "Other")]);
  appendFileSync(S.path("a1"), `${JSON.stringify(result(4, "toolu_r", "ok"))}\n${JSON.stringify(says(5, "Read."))}\n`);
  const f = await told;
  expect([f.woke, f.fresh, f.replaced]).toEqual(["change", [], false]);
  const r = await S.ask("turns", { agent: "a1", since: at });
  expect([r.replaced, list(r)[0].slice(3)]).toEqual([false, ["Read.", true]]);
});

test("the file read as an agent's and the same file named as a session are two sessions", async () => {
  const S = session();
  S.agent("a1", sub("Read"), [user(1, "Read"), says(2, "Done.")]);
  const own = async () => JSON.parse(await server.handle(JSON.stringify({ id: 1, v: 1, op: "turns", file: S.path("a1"), harness: "claude" }))).ok.count;
  expect([await own(), (await S.ask("turns", { agent: "a1" })).count, await own()]).toEqual([0, 1, 0]);
  // Each has a search index of its own, and the reply says whose session it is.
  expect(nameOf({ harness: "claude", file: S.path("a1"), side: {} })).not.toBe(nameOf({ harness: "claude", file: S.path("a1") }));
  expect([(await S.ask("open", { agent: "a1" })).session.agentRead, (await S.ask("open")).session.agentRead]).toEqual(["a1", undefined]);
});

test("an agent that is not there, or is a link, is not read", async () => {
  const S = session();
  const other = session();
  other.agent("b1", sub("Elsewhere"), [user(1, "Not this one's"), says(2, "No.")]);
  S.agent("a1", sub("Here"), [user(1, "Here")]);
  symlinkSync(other.path("b1"), S.path("b1"));
  for (const more of [{ agent: "gone" }, { agent: "b1" }, { agent: "a1", run: "wf_none" }]) {
    const { error } = await S.sent("turns", more);
    expect([error.code, error.retry, error.message]).toEqual(["read_failed", "later", "the agent's transcript is not there"]);
  }
});

test("a teammate's typed prompt stays the person's, and nothing else does", () => {
  const p = (t, more = {}) => ({ k: "p", o: "human", t, ...more });
  const team = agentEvent({ team: true, from: "main" });
  const subs = agentEvent({ team: false, from: "main" });
  expect(team(p("Hi"))).toEqual(p("Hi"));
  expect(team(p('<teammate-message teammate_id="x">Hi</teammate-message>')).o).toBe("peer");
  expect(subs(p("Hi"))).toEqual(p("Hi", { o: "peer", n: "main" }));
  for (const e of [p("/compact", { cmd: true }), { k: "p", o: "task-notification", t: null }, { k: "t", t: "x" }]) expect(subs(e)).toBe(e);
});

test("agent and run are checked, and hello names the ops that take them", () => {
  const fields = { turn: { n: 1 }, calls: { ids: ["x"] }, search: { q: "x", stream: "s", seq: 1 }, thinking: { n: 1 }, image: { u: "x", i: 0 }, detail: { call: "x" }, follow: { cursor: { head: null, offset: 0, seq: "g.0" }, wait_ms: 0 } };
  const why = (op, x) => check({ id: 1, v: 2, op, file: "/w/s.jsonl", harness: "claude", ...fields[op], ...x })?.message ?? null;
  for (const op of AGENT_READS) {
    expect([op, why(op, { agent: "a1" }), why(op, { agent: "a1", run: "wf_1" }), why(op, { agent: null, run: null })]).toEqual([op, null, null, null]);
    for (const agent of ["", "../x", "a/b", 7]) expect(why(op, { agent })).toContain("agent");
    expect(why(op, { agent: "a1", run: "../x" })).toContain("run");
    expect(why(op, { run: "wf_1" })).toContain("run needs agent");
    expect(why(op, { agent: "a1", harness: "codex" })).toContain("no transcript");
    expect(why(op, { agent: "a1", file: "/w/s" })).toContain(".jsonl");
  }
  expect(why("export", { agent: "a1" })).toContain("unknown field");
  const reads = ["open", "turns", "turn", "calls", "detail", "follow", "search", "ledger", "image", "thinking"];
  expect([capabilities().agents.reads, capabilities(true).agents.reads]).toEqual([reads, [...reads, "subscribe"]]);
});
