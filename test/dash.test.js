// The dash cover (test/dash.js, put on the PATH by test/preload.js). A Mac is stood in for by a
// bun test of its own whose PATH has an sh that is bash first, so what these find does not
// depend on what this machine's sh is.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { linkDash } from "./dash.js";

setDefaultTimeout(TEST_LIMIT_MS);

const hasDash = existsSync("/bin/dash");
// dash stops at this; bash carries on, run as sh too.
const FAULT = 'echo ran\nx=a\n: "${x//a/b}"\necho carried-on\n';

// Runs `body` as a test file, under this repository's preload, on a PATH whose sh is bash.
function onAMac(body) {
  const d = mkdtempSync(join(tmpdir(), "threads-dash-"));
  mkdirSync(join(d, "bin"));
  symlinkSync("/bin/bash", join(d, "bin/sh"));
  writeFileSync(join(d, "bunfig.toml"), `[test]\npreload = [${JSON.stringify(join(import.meta.dir, "preload.js"))}]\n`);
  writeFileSync(join(d, "probe.test.js"), `import { test, expect } from "bun:test";\nimport { execFileSync, spawnSync } from "node:child_process";\n${body}\n`);
  const env = { ...process.env, PATH: `${join(d, "bin")}${delimiter}${process.env.PATH}` };
  return { d, env, run: () => spawnSync(process.execPath, ["test"], { cwd: d, env, encoding: "utf8" }) };
}

test.skipIf(!hasDash)("a script with a fault only dash stops on fails its test on a Mac", () => {
  const mac = onAMac('test("the script", () => { execFileSync("sh", [`${import.meta.dir}/fault.sh`], { stdio: "pipe" }); });');
  writeFileSync(join(mac.d, "fault.sh"), FAULT);
  // The stand-in Mac's own sh runs the script to its end.
  const plain = spawnSync("sh", [join(mac.d, "fault.sh")], { env: mac.env, encoding: "utf8" });
  expect([plain.status, plain.stdout]).toEqual([0, "ran\ncarried-on\n"]);
  const r = mac.run();
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain("(fail) the script");
});

test.skipIf(!hasDash)("the shell inside the setup step is dash", () => {
  const settings = Bun.TOML.parse(readFileSync(join(import.meta.dir, "../.catalyst/catalyst.toml"), "utf8"));
  const step = settings.environment.setup.find((s) => s.name === "install-herdr");
  // The step's own command, with the install script it starts with "sh" swapped for the fault,
  // and a stand-in timeout (macOS has none).
  const mac = onAMac(`test("the step", () => {
  const r = spawnSync("sh", ["-c", ${JSON.stringify(step.run[2])}], { cwd: import.meta.dir, encoding: "utf8" });
  expect(r.stdout).toBe("ran\\n");
  expect(r.stderr).toContain("Bad substitution");
});`);
  mkdirSync(join(mac.d, "test"));
  writeFileSync(join(mac.d, "test/herdr-install.sh"), FAULT);
  writeFileSync(join(mac.d, "bin/timeout"), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 });
  const r = mac.run();
  expect([r.status, r.stderr]).toEqual([0, expect.stringContaining("1 pass")]);
});

test("a machine with no dash says in one line that its cover is missing, and on Linux the run fails", () => {
  const d = mkdtempSync(join(tmpdir(), "threads-nodash-"));
  const none = join(d, "dash");
  const said = [];
  const say = (line) => said.push(line);
  expect(linkDash(join(d, "bin"), { dash: none, platform: "darwin", say })).toBe(false);
  expect(said).toEqual([`no dash at ${none}: the shell scripts run without the dash cover`]);
  expect(() => linkDash(join(d, "bin"), { dash: none, platform: "linux", say })).toThrow(`no dash at ${none}`);
  expect(said.length).toBe(1);
  expect(existsSync(join(d, "bin"))).toBe(false);
  // With one, the folder's sh is it.
  writeFileSync(none, "");
  expect(linkDash(join(d, "bin"), { dash: none, say })).toBe(true);
  expect(readlinkSync(join(d, "bin/sh"))).toBe(none);
});
