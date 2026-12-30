// agent-threads: which transcript a terminal's Claude session writes, as pure functions
// (no Herdr imports), so the tests run them under bun. Where the files are and what names a
// session is in core/locate.js, which the session server runs too, and is given on from here.

import { fmtTime } from "./core/turns.js";
import { argvSession, candidates, claudePaths, recordSession, sessionLines, slug, validId } from "./core/locate.js";
import { V, check, isText } from "./server/protocol.js";
export { argvSession, candidates, claudePaths, recordSession, sessionLines, slug, validId };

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
  // The names of its choices are drawn only for the agents named below.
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

// What to do with a lookup result, given the session the pane shows now.
//   r: { id, file } (file null when the id's transcript is not on disk yet), or null.
//   cur: { id, file, guess } or null.
// "same": keep reading cur. "new": a new session (after /clear, /resume or a restart).
// "pending": the id changed but its file is not written yet; keep cur and look again.
// "keep": a guess never replaces a session we were told about. "none": nothing found.
export function decide(r, cur) {
  if (!r?.id) return "none";
  if (cur && (r.file ? r.file === cur.file : r.id === cur.id)) return "same";
  if (!r.file) return "pending";
  if (cur && r.guess && !cur.guess) return "keep";
  return "new";
}

// The divider above a session that followed another in the same pane.
// reason "back": the terminal went back to a session shown before, whose own start is not now.
export function dividerLabel(s) {
  if (s.reason === "back") return s.startedAt ? `Back to session · started ${fmtTime(s.startedAt)}` : "Back to session";
  if (s.clearAt) return `New session · /clear at ${fmtTime(s.clearAt)}`;
  return s.startedAt ? `New session · ${fmtTime(s.startedAt)}` : "New session";
}
