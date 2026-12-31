// agent-threads: a pane's lookup of its session (core/locate.js findSession) in one request to the
// session server where the terminal is, its op locate.
import { askEarly } from "./early.js";
import { windowState } from "./budget.js";
import { noteBusy } from "./busy.js";
import { V, check, isText } from "./server/protocol.js";

// Whether the pane's own lookup names an agent's choices.
const drawsNames = (harness) => harness != null && harness !== "claude" && harness !== "codex";

// The request that has a machine's session server run the lookup q (core/locate.js findSession):
// the op locate's fields, or null for one the op does not take, which the pane then runs itself.
// An argument the server would refuse, such as a long prompt, goes as an empty one: only options
// and what they name are read, by their places. One that is or follows an option may be what it names,
// and OpenCode's title names its session, so those are not left out. Of an agent other than Claude Code with no process
// to go by the op calls what it finds a guess, which the pane, with its terminal, does not.
export function locateAsk({ harness, pid, cwd, cwds, argv, title, current, shown, left }) {
  if (harness && harness !== "claude" && !pid) return null;
  // The op takes the first folder for the process's own.
  if (cwds.length && cwds[0] !== cwd) return null;
  if (argv.some((a, i) => !isText(a) && [a, argv[i - 1]].some((x) => String(x ?? "").startsWith("-")))) return null;
  if (harness === "opencode" && title && !isText(title)) return null;
  // The names of its choices are drawn only where the pane's own lookup draws them.
  const ask = { harness, pid, folders: cwds, labels: drawsNames(harness), argv: argv.map((a) => (isText(a) ? a : "")), title: isText(title) ? title : null, current, shown, left };
  return check({ id: 0, v: V, op: "locate", ...ask }) ? null : ask;
}
// That server's answer as findSession gives it, or null when it is none of its answers, or one
// where the op, which knows less than the pane, is more careful than the pane's own lookup: a
// guess for want of seeing enough of the machine, a file the Pi command line names that is not there yet, and
// the id the pane shows in another file. The choices of an agent whose own lookup names none are
// left without their names.
export function locateAnswer(ok, { harness, current, shown }) {
  if (!["found", "pending", "none"].includes(ok?.kind) || !Array.isArray(ok.choices) || !Array.isArray(ok.tried)) return null;
  if (ok.kind === "found" && !(ok.id && ok.file)) return null;
  if (ok.unsure) return null;
  if (harness === "pi" && ok.kind === "pending" && ok.via === "argv") return null;
  if (ok.kind === "found" && current && ok.id === current && shown && ok.file !== shown) return null;
  const choices = ok.choices.map((c) => ({ mtime: c.mtime, size: c.size, path: c.file, ...(drawsNames(harness) ? { label: c.label } : {}) }));
  if (ok.kind === "none") return { kind: "none", choices, tried: ok.tried };
  const { kind, id, via, tried } = ok;
  if (kind === "pending") return { kind, id, via, watch: ok.watch, choices, tried };
  return { kind, id, file: ok.file, via, guess: ok.guess === true, choices, ...(ok.moved ? { copyOf: current } : {}), ...(ok.copied ? { copied: ok.copied } : {}), ...(ok.left_id ? { leftId: ok.left_id } : {}), tried };
}

// What that server (its op's revision: rev) says to the lookup q, or null: no server is in use
// there, it is from before the op, it gave no answer the pane can use, or the lookup is one it does
// not take. The pane then runs the lookup itself, and for LOCATE_AGAIN_MS asks that server for none
// when it did not answer, or for none of that process when the answer was no use: the next ones
// would most often end the same, and cost a call more each. On the window's link it waits for no
// other request: with those before it still out the pane looks itself.
// send(fields, timeout) is not main.js's usual request to a server: it starts no server and forgets
// no machine, since the lookup goes on without it. On another machine (at) it gives the command's
// result, is asked a second time beside the first (early.js), and one that hangs ends after
// LOCATE_CALL_MS. The window's link gives the answer, and has a limit of its own, by the deadline.
// Under early.js EARLY_MS: a server too busy to answer in time says so before it is asked twice.
const LOCATE_MS = 4000;
const LOCATE_CALL_MS = 8000;
const LOCATE_AGAIN_MS = 60000;
export async function askLocate(at, rev, q, send) {
  const on = at?.on ?? null;
  const off = (windowState().locateOff ??= new Map());
  const its = `${on ?? ""}|${q.pid ?? ""}`;
  if (rev < 1 || [on, its].some((k) => Date.now() < (off.get(k) ?? 0))) return null;
  if (!on && windowState().ws?.busy) return null;
  const ask = locateAsk(q);
  if (!ask) return null;
  const go = () => send({ ...ask, deadline_ms: LOCATE_MS }, LOCATE_CALL_MS);
  let ok = null;
  if (at && !at.lost) at.sign?.();
  try { ok = on ? JSON.parse((await askEarly(go)).stdout).ok : await go(); } catch (e) {
    // No room there for one more command (busy.js) says nothing of the server: it is asked next time,
    // and the lookup ends here (at.busy).
    if (at && noteBusy(at, e)) return null;
  }
  const r = locateAnswer(ok, q);
  if (!r) off.set(ok ? its : on, Date.now() + LOCATE_AGAIN_MS);
  return r;
}
