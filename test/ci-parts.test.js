// CI runs the tests in parts, a job each, and the merge queue goes by the job `check` alone
// (.github/workflows/ci.yml, .mergify.yml). These hold what makes that safe: every part runs, and
// `check` waits for every other job and is red unless each of them is green.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const read = (p) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const ci = read(".github/workflows/ci.yml");
const jobs = Object.fromEntries(ci.split("\njobs:\n")[1].split(/^(?= {2}[a-z][a-z-]*:$)/m).map((b) => [b.match(/^ {2}([a-z-]+):$/m)?.[1], b]).filter(([name]) => name));

test("every part of the tests runs, each once", () => {
  const parts = jobs.tests.match(/^ {8}part: \[(.+)\]$/m)[1].split(", ").map(Number);
  const of = Number(jobs.tests.match(/--shard=\$\{\{ matrix\.part \}\}\/(\d+) /)[1]);
  expect(parts).toEqual(Array.from({ length: of }, (_, i) => i + 1));
});

test("each part sends its results under the name its job has on GitHub", () => {
  const step = jobs.tests.split("uses: mergifyio/gha-mergify-ci@")[1];
  expect(step).toMatch(/^ {10}job_name: tests \(\$\{\{ matrix\.part \}\}\)$/m);
});

test("check waits for every other job, also after one of them failed", () => {
  const needs = jobs.check.match(/^ {4}needs: \[(.+)\]$/m)[1].split(", ");
  expect(needs.toSorted()).toEqual(Object.keys(jobs).filter((name) => name !== "check").toSorted());
  expect(jobs.check).toMatch(/^ {4}if: always\(\)$/m);
  for (const name of needs) expect(jobs.check).toContain(`${name.toUpperCase()}: \${{ needs.${name}.result }}`);
});

test("check is green only when all of them are", () => {
  const script = jobs.check.split("run: |\n")[1];
  const ends = (TESTS, LINT) => spawnSync("bash", ["-e", "-c", script], { env: { PATH: process.env.PATH, TESTS, LINT } }).status;
  expect(ends("success", "success")).toBe(0);
  for (const r of ["failure", "cancelled", "skipped", ""]) {
    expect(ends(r, "success")).not.toBe(0);
    expect(ends("success", r)).not.toBe(0);
  }
});
