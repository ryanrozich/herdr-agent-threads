// dash is what Linux runs as sh. A Mac's own sh is bash, which carries on in places where dash
// stops, so a test run puts an sh that is dash first on its PATH (test/preload.js).
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const DASH = "/bin/dash";
// The shell for what does not look sh up on the run's PATH: a stand-in that hands a script on
// by path, or a test that starts a shell itself.
export const SH = existsSync(DASH) ? DASH : "/bin/sh";

// Makes the folder dir with an sh in it that is dash, and returns true. Without dash it returns
// false and says so in one line, except on Linux, where the run fails.
export function linkDash(dir, { dash = DASH, platform = process.platform, say = console.warn } = {}) {
  if (!existsSync(dash)) {
    if (platform === "linux") throw new Error(`no dash at ${dash}: on Linux the shell scripts are tested under dash`);
    say(`no dash at ${dash}: the shell scripts run without the dash cover`);
    return false;
  }
  mkdirSync(dir);
  symlinkSync(dash, join(dir, "sh"));
  return true;
}
