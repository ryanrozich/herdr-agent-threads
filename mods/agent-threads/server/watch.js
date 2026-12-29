// agent-threads session server: what wakes a follow. watchSession(s, onChange) calls onChange
// when the session's file may have changed, and watchFolder(dir, onNew) calls onNew(paths) with
// the transcripts that appear in its folder. Both use the system's watcher (fs.watch: inotify,
// FSEvents) on the folder, so a file written again under its name is still seen, with a stat
// every POLL_MS as well, which is all there is when fs.watch throws (inotify limits) or fails
// later. A folder is listed only when a name may be new in it: every followed session watches
// its own, so a listing for each write would cost the followers times the files. An OpenCode
// session is a database row: it is read again every DB_MS (main.js REMOTE_DB_MS), and its
// folder is not watched. Each returns stop(). Nothing here writes.
import { readdirSync, statSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";

export const POLL_MS = 1000;
export const DB_MS = 3000;
// A folder is listed at least every LIST_POLLS polls, whatever its time says: on some network
// file systems it does not move when a file is made.
const LIST_POLLS = 10;

const sig = (file) => {
  try { const st = statSync(file); return `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return "none"; }
};
const listJsonl = (dir) => {
  try { return readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch { return []; }
};

// fs.watch on dir, each event's file name to onEvent (null when the system gives none); a
// watcher that cannot start, or fails later, is closed and the poll alone stays.
function watchDir(dir, onEvent) {
  let w = null;
  try {
    w = watch(dir, { persistent: false }, (_type, name) => onEvent(name == null ? null : String(name)));
    w.on("error", () => { try { w?.close(); } catch {} w = null; });
  } catch { w = null; }
  return () => { try { w?.close(); } catch {} w = null; };
}

export function watchSession(s, onChange) {
  if (s.harness === "opencode") {
    const t = setInterval(onChange, DB_MS);
    t.unref?.();
    return () => clearInterval(t);
  }
  const file = s.file;
  const name = basename(file);
  let last = sig(file);
  const look = () => {
    const now = sig(file);
    if (now === last) return;
    last = now;
    onChange();
  };
  const stop = watchDir(dirname(file), (n) => { if (n == null || n === name) look(); });
  const t = setInterval(look, POLL_MS);
  t.unref?.();
  return () => { clearInterval(t); stop(); };
}

// skip: a name never reported (the session's own file).
export function watchFolder(dir, onNew, { skip = null } = {}) {
  const known = new Set(listJsonl(dir));
  const look = () => {
    const fresh = [];
    for (const n of listJsonl(dir)) {
      if (known.has(n)) continue;
      known.add(n);
      if (n !== skip) fresh.push(join(dir, n));
    }
    if (fresh.length) onNew(fresh);
  };
  const stop = watchDir(dir, (n) => { if (n == null || (n.endsWith(".jsonl") && !known.has(n))) look(); });
  // The folder's own time moves when a name comes or goes, not when a file in it is written. The
  // first poll always lists, for a file made after the listing above and before the watcher.
  const time = () => { try { return statSync(dir).mtimeMs; } catch { return -1; } };
  let was = null;
  let polls = 0;
  const poll = () => {
    const now = time();
    if (now === was && ++polls < LIST_POLLS) return;
    was = now;
    polls = 0;
    look();
  };
  const t = setInterval(poll, POLL_MS);
  t.unref?.();
  return () => { clearInterval(t); stop(); };
}
