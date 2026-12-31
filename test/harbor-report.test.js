// What test/harbor/report.py concludes, with stand-ins for Harbor (test/harbor-stub.py): no
// Harbor and no network, only python3. Skipped where there is none.
import { test, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const python = Bun.which("python3");
const pythonTest = test.skipIf(!python);

const step = (step_id, message, more) => ({ step_id, source: "agent", message, ...more });
const trajectory = (steps, more) => ({ agent: { model_name: "model" }, steps, final_metrics: { total_steps: steps.length, total_completion_tokens: 10 }, ...more });
const nested = () => {
  const ids = ["helper-a", "helper-b"];
  const results = ids.map((trajectory_id) => ({ subagent_trajectory_ref: [{ trajectory_id }] }));
  return trajectory([step(1, "main reply", { observation: { results } })], {
    subagent_trajectories: ids.map((trajectory_id) => trajectory([step(1, `${trajectory_id} starts`), step(2, `${trajectory_id} done`)], { trajectory_id })),
  });
};

const inline = () => trajectory([step(1, "main reply"), ...["helper-a", "helper-b"].map((agent_id, i) => step(i + 2, `${agent_id} done`, { extra: { is_sidechain: true, agent_id } }))]);

const script = join(import.meta.dir, "harbor", "report.py");

// Runs report.py, or the text given in its place, on four made-up exports.
function report(modes = [], text) {
  const dir = mkdtempSync(join(tmpdir(), "threads-harbor-report-"));
  try {
    for (const [name, t] of [["nest-claude.json", nested()], ["nest-claude-inline.json", inline()], ["nest-codex.json", nested()], ["codex.json", trajectory([step(1, "main reply")])]]) {
      writeFileSync(join(dir, name), JSON.stringify(t));
    }
    const file = text ? join(dir, "report.py") : script;
    if (text) writeFileSync(file, text);
    const r = Bun.spawnSync([python, "-I", join(import.meta.dir, "harbor-stub.py"), file, dir, ...modes]);
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

pythonTest("harbor report: it passes when the deleted helpers are gone, and says which tools miss the helpers", () => {
  const r = report();
  expect(r.err).toBe("");
  expect(r.out).toContain("this report's helper check finds 0 helpers");
  expect(r.out).toContain("and not in its session loader and its trace exporter.");
  expect(r.out).toEndWith("Result: pass\n");
  expect(r.code).toBe(0);
});

pythonTest('harbor report: the "helpers deleted" control fails when two helpers are still reported', () => {
  const r = report(["sticky"]);
  expect(r.err).toBe("");
  expect(r.out).toContain("this report's helper check finds 2 helpers");
  expect(r.out).toMatch(/Result: FAIL, .*control: the helper check did not notice deleted helpers/);
  expect(r.code).toBe(1);
});

pythonTest('harbor report: the "helpers deleted" control fails when the report\'s helper check stops noticing', () => {
  const real = readFileSync(script, "utf8");
  const blind = real.replace("    problems = []\n", () => "    return []\n");
  expect(blind).not.toBe(real);
  const r = report([], blind);
  expect(r.err).toBe("");
  expect(r.out).toContain("Result: FAIL, control: the helper check did not notice deleted helpers\n");
  expect(r.code).toBe(1);
});

pythonTest("harbor report: a Harbor whose every tool reads the helpers gets a sentence saying so", () => {
  const r = report(["follows"]);
  expect(r.err).toBe("");
  expect(r.out).toContain("its session loader and its trace exporter, and none of these tools miss them.");
  expect(r.out).not.toContain("--inline-helpers");
  expect(r.out).toEndWith("Result: pass\n");
  expect(r.code).toBe(0);
});
