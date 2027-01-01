// agent-threads session server: the pins this machine keeps for a session, from the mod's own
// file, <Herdr's folder>/data/agent-threads/pins.json (pins.js has its format). It is read again
// for each request, so an answer has what a pane saved a moment ago, and a save (writePins) goes
// over what it holds then. This is the only file of a person's that the server writes.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { idOfFile } from "../core/ids.js";
import { parsePins, pinsText } from "../core/pinfile.js";

// Herdr's folder as the server's environment has it, or null with no home.
export function appHomeOf(env = process.env) {
  if (env.HERDR_APP_HOME?.startsWith("/")) return env.HERDR_APP_HOME;
  return env.HOME?.startsWith("/") ? join(env.HOME, ".config/herdr-app") : null;
}
export const pinsFile = (appHome) => join(appHome, "data/agent-threads/pins.json");

// A session's key in the file, as the pane makes it (remote.js sessionKeyOn): a session on
// another machine has that machine's name before it.
export function pinsKey(req) {
  const key = `${req.harness}:${req.harness === "opencode" ? req.oid : idOfFile(req.file)}`;
  return req.on ? `${req.on}|${key}` : key;
}

// What a list of pins is, in 16 characters: the same for the same pins, whoever saved them.
export const pinsVersion = (pins) => createHash("sha256").update(JSON.stringify(pins)).digest("hex").slice(0, 16);

// The file's text, null when there is none. Any other fault is thrown.
export function pinsRead(appHome) {
  if (!appHome) return null;
  try { return readFileSync(pinsFile(appHome), "utf8"); } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

// The session's pins and their version; error when the file is not a pins file.
export function pinsOf(text, key) {
  const { store, error } = parsePins(text);
  const pins = store.sessions[key]?.pins ?? [];
  return { store, error, pins, version: pinsVersion(pins) };
}

// Puts text in the pins file in place of before (null for no file): written whole beside it and
// then renamed, so no reader sees half of one. false, and nothing changed, when the file no
// longer holds before, or held() says the lock is gone. A link to a file is followed and stays one, and the file keeps its mode.
// Between the last look and the rename another process could still write, and its save would be
// lost: the caller holds the lock (takeLock), as a pane does while it saves.
export function writePins(appHome, text, before, held = () => true) {
  let file = pinsFile(appHome);
  try { file = realpathSync(file); } catch (err) {
    // No file yet. A link to one that is not there stays: its disk may only be away.
    if (lstatSync(file, { throwIfNoEntry: false })) throw err;
  }
  let mode = 0o600;
  try { mode = statSync(file).mode & 0o777; } catch { /* no file yet */ }
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    // Set after, so the umask takes nothing from it.
    chmodSync(temp, mode);
    if (pinsRead(appHome) !== before || !held()) { unlinkSync(temp); return false; }
    renameSync(temp, file);
    return true;
  } catch (err) {
    try { unlinkSync(temp); } catch { /* not made, or gone */ }
    throw err;
  }
}

// The lock on pins.json for the few milliseconds of a save: a folder beside it with one empty
// file in it, named by its holder. Making a folder either works or not, for every process alike.
// A server of another version of the mod and the panes (pinlock.sh) take the same one. It is
// removed only by the name in it, or as an old one. A holder that was held up can have lost it by
// then, so it looks once more before it writes (holds).
const lockDir = (appHome) => join(dirname(pinsFile(appHome)), "pins.lock");
// A lock this old was left by a process that ended. pinlock.sh has the same number.
export const LOCK_OLD_MS = 5000;
// How long a save waits: past an old lock's age, so one left behind does not refuse it.
const LOCK_WAIT_MS = 8000;
const LOCK_STEP_MS = 10;

// lstat: of a link, the link's own age.
function lockOld(dir) {
  try { return Math.abs(Date.now() - lstatSync(dir).mtimeMs) > LOCK_OLD_MS; } catch { return false; }
}
// Whether token has the lock, and nobody else.
function holds(appHome, token) {
  try { return readdirSync(lockDir(appHome)).join() === token; } catch { return false; }
}
// true when the lock is token's now, false when another has it. Any other fault is thrown.
function makeLock(appHome, token) {
  const dir = lockDir(appHome);
  mkdirSync(dirname(dir), { recursive: true });
  try { mkdirSync(dir, { mode: 0o700 }); } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
  // Another can have taken the empty folder for an old one, and even have a new one there.
  try { writeFileSync(join(dir, token), "", { mode: 0o600 }); } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
  if (holds(appHome, token)) return true;
  dropLock(appHome, token);
  return false;
}
// Removes the lock when it is token's.
export function dropLock(appHome, token) {
  const dir = lockDir(appHome);
  try { unlinkSync(join(dir, token)); rmdirSync(dir); } catch { /* another's now, or gone */ }
}
// Takes an old lock away: only the names that were in it before its age was looked at, and then
// the folder when nothing is left in it. So a lock another has made meanwhile stays: its name is
// a new one. Of a link, only the link goes, and unlink leaves a folder alone. One that cannot be
// taken away stays, and the save is refused in the end.
export function clearLock(appHome, old = lockOld) {
  const dir = lockDir(appHome);
  try {
    if (!lstatSync(dir).isDirectory()) { if (old(dir)) unlinkSync(dir); return; }
    const names = readdirSync(dir);
    if (!old(dir)) return;
    for (const name of names) try { unlinkSync(join(dir, name)); } catch { /* another was first */ }
    rmdirSync(dir);
  } catch { /* another was first, or it stays */ }
}
// The token of the lock once it is this call's, or null when others kept it for wait ms or
// signal ended the request.
export async function takeLock(appHome, wait = LOCK_WAIT_MS, signal = null) {
  const token = randomBytes(8).toString("hex");
  for (const until = Date.now() + wait; !signal?.aborted;) {
    if (makeLock(appHome, token)) return token;
    if (Date.now() >= until) return null;
    clearLock(appHome);
    await new Promise((r) => setTimeout(r, LOCK_STEP_MS));
  }
  return null;
}

// Saves a session's pins as the client that read them at `version` has them: { pins, version }
// as they are now, { stale } with the version there is when that is not the client's, or
// { error }, also when signal ended the request while it waited. A pane that could not wait for
// the lock writes without it: a write of its own between the read and the write here, and a lock
// that is not this save's any more, are both seen, and the save begins again.
const TRIES = 3;
export async function savePins(appHome, key, version, pins, now, { wait = LOCK_WAIT_MS, signal } = {}) {
  if (!appHome || !existsSync(appHome)) return { none: true };
  const until = Date.now() + wait; // for all its tries together
  for (let i = 0; i < TRIES; i++) {
    const token = await takeLock(appHome, until - Date.now(), signal);
    if (token == null) return { error: "another program is saving pins.json" };
    try {
      const got = saveHeld(appHome, key, version, pins, now, token);
      if (got) return got;
    } finally { dropLock(appHome, token); }
  }
  return { error: "pins.json changed each time it was to be written" };
}
// The same with the lock held, and with no wait in it; null when it is to begin again.
function saveHeld(appHome, key, version, pins, now, token) {
  const before = pinsRead(appHome);
  const had = pinsOf(before, key);
  if (had.error) return { error: had.error };
  if (had.version !== version) return { stale: had.version };
  const next = pinsVersion(pins);
  if (next === version) return { pins, version };
  if (pins.length) had.store.sessions[key] = { at: now, pins };
  else delete had.store.sessions[key];
  let text = pinsText(had.store, now);
  // A full file keeps the sessions changed last. With the clock set back, this one can look older
  // than all of them, and it is not the one to go.
  if (pins.length && !pinsOf(text, key).pins.length) {
    had.store.sessions[key].at = 1 + Math.max(...Object.values(had.store.sessions).map((s) => s.at));
    text = pinsText(had.store, now);
  }
  return writePins(appHome, text, before, () => holds(appHome, token)) ? { pins, version: next } : null;
}
