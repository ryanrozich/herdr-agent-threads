// bun test: how an agent's transcript is named to the session server (agentaddr.js).
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addrOf, agentFile, agentPath, listOk, readOk, sideArgs } from "../mods/agent-threads/agentaddr.js";
import { capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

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

test("with no server the pane's own reader reads an agent, also a run's, but no link and no fork", () => {
  const session = join(mkdtempSync(join(tmpdir(), "threads-aa-")), "s.jsonl");
  const read = (file, offset = 0) => spawnSync("sh", [join(import.meta.dir, "../mods/agent-threads/core/extract.sh"), file, String(offset), "1048576", ...sideArgs(file)], { encoding: "utf8" });
  const line = (k, role) => JSON.stringify({ type: role, uuid: `u${k}`, isSidechain: true, agentId: "a1", timestamp: "2026-12-31T09:00:00.000Z", message: { id: `m${k}`, role, content: [{ type: "text", text: `Text ${k}` }] } });
  const text = `${line(1, "user")}\n${line(2, "assistant")}\n`;
  const put = (agent, run, meta) => {
    const file = agentFile(session, agent, run);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    writeFileSync(file.replace(/jsonl$/, "meta.json"), JSON.stringify(meta));
    return file;
  };
  for (const file of [put("a1", null, {}), put("a2", "wf_1", { isFork: false })]) expect([file, read(file).stdout.includes("Text 1"), read(file).stdout.includes("Text 2")]).toEqual([file, true, true]);
  const fork = put("a3", null, { isFork: true });
  for (const offset of [0, -200]) expect([read(fork, offset).status, read(fork, offset).stdout]).toEqual([1, ""]);
  expect(read(fork, line(1, "user").length + 1).stdout).toContain("Text 2");
  // However it is written, and while it is not written whole.
  for (const [i, meta] of ['{"isFork" : true}', '{\n  "isFork":\n  true\n}\n', "", '{"agentType":"fork","isFo', "[]"].entries()) {
    const file = put(`b${i}`, null, {});
    writeFileSync(file.replace(/jsonl$/, "meta.json"), meta);
    expect([meta, read(file).status, read(file).stdout]).toEqual([meta, 1, ""]);
  }
  const bare = put("b9", null, {});
  rmSync(bare.replace(/jsonl$/, "meta.json"));
  expect(read(bare).stdout).toContain("Text 1");
  // A run's folder that is a link is not followed.
  symlinkSync(dirname(agentFile(session, "a2", "wf_1")), dirname(agentFile(session, "a2", "wf_2")));
  expect(read(agentFile(session, "a2", "wf_2")).stdout.trim()).toBe('{"k":"missing"}');
  const link = agentFile(session, "a4", null);
  symlinkSync(fork, link);
  expect(read(link).stdout.trim()).toBe('{"k":"missing"}');
  rmSync(dirname(session), { recursive: true });
});

test("an agent of a Codex or an OpenCode session is held by a path of its own, and one of Claude Code as before", () => {
  const roll = "/w/.codex/sessions/2026/12/31/rollout-1.jsonl";
  expect(agentPath(roll, "codex", { id: "t2", file: "/w/.codex/sessions/2027/01/01/rollout-2.jsonl" })).toBe("/w/.codex/sessions/2027/01/01/rollout-2.jsonl");
  for (const file of [undefined, "", "rollout-2.jsonl", "/w/x.txt", 7, roll]) expect(agentPath(roll, "codex", { id: "t2", file })).toBe(null);
  expect(agentPath("/w/a#b/opencode.db#ses_1", "opencode", { id: "ses_2" })).toBe("/w/a#b/opencode.db#ses_2");
  for (const id of [undefined, "", "a b", "x'y", "a#b"]) expect(agentPath("/w/opencode.db#ses_1", "opencode", { id })).toBe(null);
  expect(agentPath("/w/opencode.db", "opencode", { id: "ses_2" })).toBe(null);
  expect(agentPath(S, "claude", { id: "a2" }, "wf_1")).toBe(agentFile(S, "a2", "wf_1"));
});

test("nothing is asked for a Codex or an OpenCode session of a server that does not say it can", () => {
  for (const h of ["codex", "opencode"]) {
    expect([listOk(capabilities(), h), readOk(capabilities(), h)]).toEqual([true, true]);
    for (const agents of [{ rev: 2 }, { rev: 3, harnesses: ["claude"] }, { rev: 3, harnesses: 5 }]) expect([listOk({ agents }, h), readOk({ agents }, h)]).toEqual([false, false]);
  }
  expect([listOk(capabilities(), "pi"), listOk({ agents: { rev: 2 } }, "claude")]).toEqual([false, true]);
});
