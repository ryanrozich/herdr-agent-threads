// agent-threads: one of a session's subagents or teammates shown as a session of its own. The pane
// holds a session by its transcript's path, and an agent has one too, beside its session's
// (<session>/subagents/agent-<id>.jsonl, and one folder deeper for an agent of a workflow run). The
// session server reads it only by the session's path with the agent's id beside it (docs/protocol.md
// "One of a session's agents"), so the path is taken apart here, where every request is made.
// An agent of a Codex or an OpenCode session is a session of its own, and is read as any.
// No Herdr imports. Tested under bun (test/agentaddr.test.js).
const AGENT_FILE = /^(.+)\/subagents\/(?:workflows\/([0-9A-Za-z_-]{1,80})\/)?agent-([0-9A-Za-z_-]{1,80})\.jsonl$/;

// The fields that name a transcript to the server: { file }, or for an agent's { file, agent } with
// its session's file, and run for one of a workflow run.
export function addrOf(file) {
  const m = AGENT_FILE.exec(file ?? "");
  if (!m) return { file };
  return { file: `${m[1]}.jsonl`, agent: m[3], ...(m[2] ? { run: m[2] } : {}) };
}

// The path of the agent's transcript, for one the op agents lists; null when the names are none.
export function agentFile(file, agent, flow = null) {
  if (!/\.jsonl$/.test(file ?? "")) return null;
  const path = `${file.slice(0, -6)}/subagents/${flow ? `workflows/${flow}/` : ""}agent-${agent}.jsonl`;
  const back = addrOf(path);
  return back.file === file && back.agent === agent && (back.run ?? null) === (flow ?? null) ? path : null;
}

// The path the pane holds an agent of any of them by: x is its entry in the reply of agents, file its
// session's. null when the entry names none.
export function agentPath(file, harness, x, flow = null) {
  if (harness === "opencode") return /^[0-9A-Za-z_-]{1,80}$/.test(x?.id ?? "") && file.includes("#") ? `${file.slice(0, file.lastIndexOf("#"))}#${x.id}` : null;
  if (harness === "codex") return /^\/.+\.jsonl$/.test(x?.file ?? "") && x.file !== file ? x.file : null;
  return agentFile(file, x?.id, flow);
}

// What core/extract.sh is asked besides, where the pane reads the file itself: an agent's lines are
// all marked as a side chain, and left out without it.
export const sideArgs = (file) => (addrOf(file).agent ? ["claude", "agent"] : []);

// The revision of agents a server needs to list a session's agents, and to read one of them. An
// older server would answer for the session itself, so nothing about an agent is asked of it.
export const LIST_REV = 1;
export const READ_REV = 2;
// Whose sessions have agents to list. A server says for whom it can (harnesses, revision 3): one
// that says nothing of it can for Claude Code alone.
export const LISTED = new Set(["claude", "codex", "opencode"]);
const revFor = (caps, harness) => (harness === "claude" || caps?.agents?.harnesses?.includes?.(harness) ? caps?.agents?.rev ?? 0 : 0);
export const listOk = (caps, harness = "claude") => revFor(caps, harness) >= LIST_REV;
export const readOk = (caps, harness = "claude") => revFor(caps, harness) >= READ_REV;
