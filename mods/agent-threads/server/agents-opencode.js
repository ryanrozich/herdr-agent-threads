// agent-threads session server: the subagents of an OpenCode session, for the op agents. Each one is
// a session of its own in the same database, with this one, or one of its agents, as its parent
// (core/opencode.sh agents). So an agent's id is its session's, and a client reads it as any.
import { line1, parse, str } from "./agents.js";

// OpenCode 1.x puts the agent after the title: "Find the tax rules (@explore subagent)".
const OLD = / \(@([\w-]{1,80}) subagent\)$/;
// The title of a session OpenCode has not named.
const UNNAMED = /^(New|Child) session - \d{4}-\d\d-\d\dT/;

// The op's answer from what opencode.sh printed: the counts first, then an agent a line.
export function opencodeAgents(printed) {
  const [n, ...rows] = printed.split("\n").filter(Boolean).map(parse);
  const agents = rows.filter(Boolean).map((r) => {
    const old = OLD.exec(r.title ?? "");
    const title = old ? r.title.slice(0, old.index) : r.title;
    const type = str(r.agent, 80) ?? old?.[1] ?? null;
    return {
      id: r.id, kind: "subagent", name: (UNNAMED.test(title ?? "") ? null : str(title)) ?? type ?? r.id, type, color: null, model: str(r.model, 80), effort: str(r.effort, 40),
      up: r.up ?? null, call: null, state: r.state, started: r.started, at: r.at,
      // Why it failed is what it said last, as for the others.
      last: line1(r.why) ? { kind: "text", name: null, text: line1(r.why) } : r.last ? { kind: r.last.kind, name: str(r.last.name, 80), text: line1(r.last.text) } : null,
    };
  });
  const { count = 0, ...states } = n ?? {};
  return { now: Date.now(), agents, count, states: { open: 0, done: 0, failed: 0, stopped: 0, ...states }, runs: [], run_count: 0 };
}
