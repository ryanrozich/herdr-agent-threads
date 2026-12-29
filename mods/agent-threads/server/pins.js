// agent-threads session server: the pins this machine keeps for a session, from the mod's own
// file, <Herdr's folder>/data/agent-threads/pins.json (pins.js has its format). It is read again
// for each request, so an answer has what a pane saved a moment ago.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { idOfFile } from "../core/ids.js";
import { parsePins } from "../core/pinfile.js";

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
  const pins = (Object.hasOwn(store.sessions, key) ? store.sessions[key].pins : null) ?? [];
  return { store, error, pins, version: pinsVersion(pins) };
}
