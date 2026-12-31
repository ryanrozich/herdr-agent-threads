// agent-threads: which call a finished command belongs to, for the readers' events. A Codex
// rollout says of each command that ended whether it failed ("y", core/codex-lines.pl), and not
// which call ran it: the newest call still open whose tool runs commands. With none open the
// command was left running, and marks no call.
// The tools that run commands, or wait for a script that does (codex-lines.pl has the same list).
const RUNS = new Set(["exec", "wait", "shell", "shell_command", "exec_command", "write_stdin", "local_shell"]);
export const runs = (name) => RUNS.has(name);

// calls: the open calls in the order they were made, each with runs, whether its tool runs commands.
export function noteRan(calls, e) {
  let last = null;
  for (const c of calls) if (c.runs) last = c;
  if (last) last.ran = last.ran === true || e.f === true;
}
// Whether the call with result x failed: by its commands' own exit codes where it ran some, or
// where the tool itself says the script failed (x.s), and else by what its output looks like (x.f).
export const failedBy = (call, x) => (typeof call?.ran === "boolean" ? call.ran || x.s === 1 : x.f);
