// The guard of test/harbor-job.test.js (test/harbor-guard.js), on the repository's own workflow
// and queue settings with one change made to them at a time.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gating } from "./harbor-guard.js";

const root = join(import.meta.dir, "..");
const job = readFileSync(join(root, ".github/workflows/harbor.yml"), "utf8");
const queue = readFileSync(join(root, ".mergify.yml"), "utf8");

// The text with `from` changed to `to`; a `from` the file no longer holds fails the test.
const changed = (text, from, to) => {
  expect(text).toContain(from);
  return text.replace(from, () => to);
};
const asking = (condition) => changed(queue, "    merge_conditions:\n", `    merge_conditions:\n      ${condition}\n`);

test("harbor guard: the files as they are gate nothing", () => {
  expect(gating(job, queue)).toEqual([]);
});

test('harbor guard: a job named "check", by its name or its id', () => {
  for (const [from, to] of [["  harbor:\n", "  harbor:\n    name: check\n"], ["  harbor:\n", '  harbor:\n    name: "check" # as ci.yml\'s\n'], ["  harbor:\n", "  check:\n"]]) {
    expect(gating(changed(job, from, to), queue)).toContain('a job is named "check"');
  }
});

test("harbor guard: the queue names the job, plainly, by a pattern or as a status", () => {
  const forms = [
    ["- check-success=harbor", "check-success=harbor"],
    ["- check-success~=^harb", "check-success~=^harb"],
    ['- "check-success~=^(check|harbor)$"', "check-success~=^(check|harbor)$"],
    ["- 'check-success~=bor$' # the other job", "check-success~=bor$"],
    ["- status-success=harbor", "status-success=harbor"],
    ["- status-success~=harbor", "status-success~=harbor"],
    ["- -check-success=harbor", "check-success=harbor"],
  ];
  for (const [line, said] of forms) expect(gating(job, asking(line))).toEqual([`the queue names the job "harbor" through ${said}`]);
});

test("harbor guard: the queue names the job by the name it was given", () => {
  const renamed = changed(job, "  harbor:\n", "  harbor:\n    name: Harbor exports\n");
  expect(gating(renamed, asking("- check-success=Harbor exports"))).toEqual(['the queue names the job "Harbor exports" through check-success=Harbor exports']);
});

test("harbor guard: a condition that does not name the job, and a comment, are not found", () => {
  for (const line of ["- check-success~=^che", "- status-success=title", "# - check-success=harbor"]) expect(gating(job, asking(line))).toEqual([]);
});

test("harbor guard: a condition it cannot read is found, not passed over", () => {
  for (const line of ['- "check-success~=(?i)HARBOR"', "- check-success~=\\Aharbor", "conditions: [check-success=harbor]"]) {
    expect(gating(job, asking(line))).toEqual([`the queue has a condition the guard cannot read: ${line}`]);
  }
});

test("harbor guard: a pull_request_target trigger", () => {
  const triggered = changed(job, "  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request_target:\n");
  expect(gating(triggered, queue)).toEqual(["the workflow has a pull_request_target trigger"]);
});
