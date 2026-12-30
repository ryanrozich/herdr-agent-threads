// agent-threads: which transcript a terminal's Claude session writes, as pure functions
// (no Herdr imports), so the tests run them under bun. Where the files are and what names a
// session is in core/locate.js, which the session server runs too, and is given on from here.

import { fmtTime } from "./core/turns.js";
import { argvSession, candidates, claudePaths, recordSession, sessionLines, slug, validId } from "./core/locate.js";
export { argvSession, candidates, claudePaths, recordSession, sessionLines, slug, validId };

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
