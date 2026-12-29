// bun test: a read that fails while the session server adds what it read to a session leaves no
// half of it there. The next read starts the session over, so no turn shows twice.
import { expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";

setDefaultTimeout(TEST_LIMIT_MS);

const at = (n) => new Date(Date.UTC(2026, 10, 2, 9, 0, n)).toISOString();
const user = (n, content) => ({ type: "user", uuid: `aaaa000${n}`, timestamp: at(n), sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content } });
const said = (n, text) => ({ type: "assistant", uuid: `bbbb000${n}`, timestamp: at(n), sessionId: "s", message: { id: `m${n}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } });

// A jq whose output has a prompt that is not a text where the second one should be, on
// its first run only: adding that turn throws, with the first turn in already.
function failing() {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-guard-"));
  const jq = execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim();
  const once = join(dir, "once");
  writeFileSync(once, "");
  writeFileSync(join(dir, "jq"), `#!/bin/sh\nif [ -e "${once}" ]; then rm "${once}"; "${jq}" "$@" | sed 's/"t":"Second"/"t":5/'; else exec "${jq}" "$@"; fi\n`);
  chmodSync(join(dir, "jq"), 0o755);
  const file = join(dir, "s.jsonl");
  writeFileSync(file, `${[user(1, "First"), said(2, "One."), user(3, "Second"), said(4, "Two.")].map((l) => JSON.stringify(l)).join("\n")}\n`);
  return { file, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, THREADS_SCRIPT_READ: "1" } };
}

test("a read that failed part way through adding turns is not added twice by the next read", async () => {
  const { file, env } = failing();
  const srv = createServer({ env });
  const ask = async (more) => JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, file, harness: "claude", wait_ms: 20000, ...more })));
  try {
    const first = await ask({ op: "turns", since: null, next: null });
    // The failure is the request's answer, as any failed read's is.
    expect(first.ok ?? null).toBe(null);
    expect(first.error?.code).toBeTruthy();
    const again = await ask({ op: "turns", since: null, next: null });
    expect(again.ok?.turns.map((t) => t.prompt)).toEqual(["First", "Second"]);
    expect(again.ok.count).toBe(2);
    expect(again.ok.loaded).toBe(true);
  } finally { srv.close(); }
}, 30000);

test("a client that follows the session is sent no half of a read that failed", async () => {
  const { file, env } = failing();
  const srv = createServer({ env });
  try {
    let sub = null;
    await new Promise((resolve) => { sub = srv.subscribe({ op: "subscribe", file, harness: "claude", cursor: null }, resolve); });
    const ev = sub.take();
    sub.close();
    expect(ev === null ? [] : JSON.parse(ev.ok).turns).toEqual([]);
  } finally { srv.close(); }
}, 30000);

// The server runs from a folder under the person's home, and the shell puts the script's whole
// path before its words. The message has room for 200 characters, so a long path left no room for
// the reason. The session's own read, a turn's thinking and a subagent's steps each run a script.
test("a read that fails says why, however long the path of the folder the server runs from", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-long-"));
  const mod = join(dir, "a folder with a long name ".repeat(9).trim(), "agent-threads");
  mkdirSync(mod, { recursive: true });
  cpSync(join(import.meta.dir, "../mods/agent-threads"), mod, { recursive: true });
  // The words a shell has for a program it cannot find, after the script's name as it was called.
  for (const [name, tool] of [["opencode.sh", "sqlite3"], ["extract.sh", "jq"]]) writeFileSync(join(mod, "core", name), `echo "$0: 26: ${tool}: not found" >&2\nexit 127\n`);
  const { createServer: serverThere } = await import(join(mod, "server/index.js"));
  const srv = serverThere({ env: process.env });
  const why = async (more) => JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, ...more }))).error;
  try {
    const db = join(dir, "opencode.db");
    writeFileSync(db, "");
    expect(await why({ op: "turns", harness: "opencode", file: `${db}#ses_1`, db, oid: "ses_1", since: null, next: null, wait_ms: 20000 })).toMatchObject({ code: "read_failed", message: "The extractor stopped (exit 127): opencode.sh: 26: sqlite3: not found" });
    const file = join(dir, "s.jsonl");
    writeFileSync(file, `${JSON.stringify(user(1, "First"))}\n`);
    mkdirSync(join(dir, "s/subagents"), { recursive: true });
    writeFileSync(join(dir, "s/subagents/agent-a1.jsonl"), `${JSON.stringify(said(2, "One."))}\n`);
    for (const more of [{ op: "thinking", n: 1 }, { op: "steps", agent: "a1" }]) {
      expect(await why({ harness: "claude", file, ...more })).toMatchObject({ code: "read_failed", message: "The extractor stopped (exit 127): extract.sh: 26: jq: not found" });
    }
  } finally { srv.close(); }
}, 30000);
