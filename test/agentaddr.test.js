// bun test: how an agent's transcript is named to the session server (agentaddr.js).
import { expect, test } from "bun:test";
import { addrOf, agentFile, listOk, readOk } from "../mods/agent-threads/agentaddr.js";
import { capabilities, check } from "../mods/agent-threads/server/protocol.js";

const S = "/w/projects/shop/0001.jsonl";

test("an agent's transcript is named by its session's file and its id, and back", () => {
  expect(addrOf("/w/projects/shop/0001/subagents/agent-a1.jsonl")).toEqual({ file: S, agent: "a1" });
  expect(addrOf("/w/projects/shop/0001/subagents/workflows/wf_1-a/agent-a2.jsonl")).toEqual({ file: S, agent: "a2", run: "wf_1-a" });
  for (const [agent, run] of [["areviewer-01", null], ["a2", "wf_1-a"]]) expect(addrOf(agentFile(S, agent, run))).toEqual({ file: S, agent, ...(run ? { run } : {}) });
});

test("any other path stays a session's own", () => {
  for (const file of [S, "/w/subagents/x.jsonl", "/w/s/subagents/agent-.jsonl", "/w/s/subagents/other/agent-a1.jsonl", "/w/s/subagents/agent-a b.jsonl", "/w/a.db#ses_1", "", null]) expect(addrOf(file)).toEqual({ file });
  for (const [file, agent, run] of [[S, "../x", null], [S, "", null], [S, "a1", "../r"], ["/w/x.txt", "a1", null], [null, "a1", null]]) expect(agentFile(file, agent, run)).toBe(null);
});

test("the server takes the address, and an older one is asked nothing about agents", () => {
  const req = { id: 1, v: 2, op: "turns", harness: "claude", since: null, next: null };
  expect(check({ ...req, ...addrOf(agentFile(S, "a1", "wf_1")) })).toBe(null);
  expect([listOk(capabilities()), readOk(capabilities())]).toEqual([true, true]);
  expect([listOk({ agents: { rev: 1 } }), readOk({ agents: { rev: 1 } }), listOk({ turns: { rev: 5 } }), readOk(null)]).toEqual([true, false, false, false]);
});
