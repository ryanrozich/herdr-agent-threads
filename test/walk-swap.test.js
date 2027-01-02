// The "swap" step of the release command's window (test/walk/scene.sh): after it the mod's folder is the copy
// that was asked for, file by file. No Herdr and no window here, only the step and two folders.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const SCENE = join(import.meta.dir, "walk/scene.sh");
const dir = mkdtempSync(join(tmpdir(), "walk-swap-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The release command runs on Linux only.
const can = process.platform === "linux" && spawnSync("rsync", ["--version"]).status === 0;
const live = join(dir, "app/mods/agent-threads");

// Every file with the same second, as in copies that are made one right after the other.
function folder(at, files) {
  for (const [name, text] of Object.entries(files)) {
    const f = join(at, name);
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, text);
    utimesSync(f, 1_700_000_000, 1_700_000_000);
  }
}
const swap = (name, before = "") => spawnSync("sh", ["-c", `fail() { echo "FAIL $*"; exit 1; }; . "${SCENE}"; ${before} scene_step swap ${name}`],
  { encoding: "utf8", env: { ...process.env, A: join(dir, "app"), R: dir, WALK_MODS: dir } });

test.skipIf(!can)("a swap takes a file of the same size and second too, and what is gone goes", () => {
  mkdirSync(join(dir, "tmp"), { recursive: true });
  folder(live, { "build.js": "1", "core/remote.sh": "run\n# new1\n", "core/gone.js": "x" });
  folder(join(dir, "new2"), { "build.js": "2", "core/remote.sh": "run\n# new2\n", "core/more.js": "y" });
  const r = swap("new2");
  expect(r.stdout).not.toContain("FAIL");
  expect(r.status).toBe(0);
  expect(readFileSync(join(live, "core/remote.sh"), "utf8")).toBe("run\n# new2\n");
  expect(readFileSync(join(live, "build.js"), "utf8")).toBe("2");
  expect(existsSync(join(live, "core/more.js"))).toBe(true);
  expect(existsSync(join(live, "core/gone.js"))).toBe(false);
});

test.skipIf(!can)("a swap that leaves a file out ends the run and names the file", () => {
  folder(join(dir, "new3"), { "build.js": "3", "core/remote.sh": "run\n# new3\n" });
  // An rsync that does nothing.
  const r = swap("new3", "rsync() { :; };");
  expect(r.status).toBe(1);
  expect(r.stdout).toContain("FAIL swap new3: not the same after it");
  expect(r.stdout).toContain("remote.sh");
});
