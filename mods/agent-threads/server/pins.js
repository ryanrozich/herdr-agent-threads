// agent-threads session server: the pins this machine keeps for a session, from the mod's own
// file, <Herdr's folder>/data/agent-threads/pins.json (pins.js has its format). It is read again
// for each request, so an answer has what a pane saved a moment ago, and a save (writePins) goes
// over what it holds then. This is the only file of a person's that the server writes.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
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
// longer holds before. A link to a file is followed and stays one, and the file keeps its mode.
// Between the last look and the rename another process can still write: its save is then lost.
export function writePins(appHome, text, before) {
  let file = pinsFile(appHome);
  mkdirSync(dirname(file), { recursive: true });
  try { file = realpathSync(file); } catch { /* no file yet */ }
  let mode = 0o600;
  try { mode = statSync(file).mode & 0o777; } catch { /* no file yet */ }
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    // Set after, so the umask takes nothing from it.
    chmodSync(temp, mode);
    if (pinsRead(appHome) !== before) { unlinkSync(temp); return false; }
    renameSync(temp, file);
    return true;
  } catch (err) {
    try { unlinkSync(temp); } catch { /* not made, or gone */ }
    throw err;
  }
}

// Saves a session's pins as the client that read them at `version` has them: { pins, version }
// as they are now, { stale } with the version there is when that is not the client's, or
// { error }. Another writer between the read and the write (a pane) is read again.
const TRIES = 3;
export function savePins(appHome, key, version, pins, now) {
  if (!appHome || !existsSync(appHome)) return { none: true };
  for (let i = 0; i < TRIES; i++) {
    const before = pinsRead(appHome);
    const had = pinsOf(before, key);
    if (had.error) return { error: had.error };
    if (had.version !== version) return { stale: had.version };
    const next = pinsVersion(pins);
    if (next === version) return { pins, version };
    if (pins.length) had.store.sessions[key] = { at: now, pins };
    else delete had.store.sessions[key];
    if (writePins(appHome, pinsText(had.store, now), before)) return { pins, version: next };
  }
  return { error: "pins.json changed each time it was to be written" };
}
