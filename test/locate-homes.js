// Made-up homes for the lookup of a terminal's session (core/locate.js), shared by its tests:
// each function puts one agent's sessions for the folder CWD under a home folder, with the last
// writes given, and returns their files. Made-up ids and text only.
import { execFileSync } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CWD = "/w/acme-web";
export const ID = (n) => `00000000-0000-4000-8000-0000000004${String(n).padStart(2, "0")}`;
// The last write of session n of a list, a minute after the one before it, in ms.
export const at = (n) => Date.parse("2026-11-12T09:00:00Z") + n * 60000;

function put(file, text, n) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  utimesSync(file, new Date(at(n)), new Date(at(n)));
  return file;
}
// A server's environment with that home, no agent's own folder set, and THREADS_CODEX_DAEMONS
// naming a pid no process has, so no process of this computer's is taken for Codex's daemon.
const FOLDERS = /^(PI_CODING_AGENT_|CODEX_HOME$|CLAUDE_CONFIG_DIR$|CURSOR_|OPENCODE_|AGY_|XDG_)/;
export const homeEnv = (home, more = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !FOLDERS.test(k))), HOME: home, THREADS_CODEX_DAEMONS: "99999998", ...more });
const lines = (...rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");

// Claude Code: session n in the folder's project folder, with a turn for each prompt.
const claudeText = (n, prompts) => lines(...prompts.flatMap((prompt, i) => {
  const row = (type, k, message) => ({ type, uuid: `${ID(n)}-${2 * i + k}`, parentUuid: null, sessionId: ID(n), cwd: CWD, timestamp: `2026-11-12T09:00:0${2 * i + k}.000Z`, version: "2.1.316", message });
  return [row("user", 0, { role: "user", content: prompt }),
    row("assistant", 1, { id: `msg_${i}`, type: "message", role: "assistant", model: "claude-test-1", content: [{ type: "text", text: `Done: ${prompt}` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })];
}));
export const claude = (home, n, prompts = [`Prompt of session ${n}`]) => put(join(home, ".claude/projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"), `${ID(n)}.jsonl`), claudeText(n, prompts), n);
// The record a claude process keeps of the session it is in.
export const record = (home, pid, n) => put(join(home, `.claude/sessions/${pid}.json`), JSON.stringify({ pid, sessionId: ID(n), cwd: CWD }), n);

export const pi = (home, n) => put(join(home, ".pi/agent/sessions/--w-acme-web--", `2026-11-12T09-0${n}-00-000Z_${ID(n)}.jsonl`), lines(
  { type: "session", version: 3, id: ID(n), timestamp: `2026-11-12T09:0${n}:00.000Z`, cwd: CWD },
  { type: "message", id: "00000001", parentId: null, timestamp: `2026-11-12T09:0${n}:01.000Z`, message: { role: "user", content: `Prompt of session ${n}` } },
), n);

export const cursor = (home, n) => put(join(home, ".cursor/projects/w-acme-web/agent-transcripts", ID(n), `${ID(n)}.jsonl`), lines(
  { role: "user", message: { content: [{ type: "text", text: `<user_query>\nPrompt of session ${n}\n</user_query>` }] } },
), n);

export const antigravity = (home, n) => put(join(home, ".gemini/antigravity-cli/brain", ID(n), ".system_generated/logs/transcript_full.jsonl"), "{}\n", n);

export const codex = (home, n) => put(join(home, ".codex/sessions/2026/11/12", `rollout-2026-11-12T09-0${n}-00-${ID(n)}.jsonl`), lines(
  { timestamp: `2026-11-12T09:0${n}:00.000Z`, type: "session_meta", payload: { id: ID(n), timestamp: `2026-11-12T09:0${n}:00.000Z`, cwd: CWD, originator: "codex-tui" } },
  { timestamp: `2026-11-12T09:0${n}:01.000Z`, type: "event_msg", payload: { type: "item_completed", turn_id: "turn-0001", item: { type: "UserMessage", content: [{ type: "text", text: `Prompt of session ${n}` }] } } },
), n);

// OpenCode keeps every session in one database: sessions 1 to count, the newest last.
export const openCodeId = (n) => `ses_0000000000${n}`;
export function opencode(home, count) {
  const db = join(home, ".local/share/opencode/opencode.db");
  mkdirSync(dirname(db), { recursive: true });
  const sql = ["create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer);",
    "create table message (id text primary key, session_id text, time_created integer, data text);",
    "create table part (id text primary key, message_id text, session_id text, data text);"];
  for (let n = 1; n <= count; n++) sql.push(`insert into session values ('${openCodeId(n)}', null, '${CWD}', 'Session ${n}', ${at(n)}, ${at(n)}, null);`);
  execFileSync("sqlite3", [db], { input: sql.join("\n") });
  return db;
}
