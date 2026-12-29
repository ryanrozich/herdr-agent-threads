// The order check (test/order-check.js) names the pair when a test file fails only after another
// one, and tells that from a file that fails on its own. The test files here are made up.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const CHECK = join(import.meta.dir, "order-check.js");
const PASS = "";
// Leaves a global changed, and fails where it finds it changed.
const LEAVES = "globalThis.left = true;";
const NEEDS = "expect(globalThis.left).toBe(undefined);";

function check(files, seed) {
  const dir = mkdtempSync(join(tmpdir(), "threads-order-test-"));
  mkdirSync(join(dir, "test"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "test", `${name}.test.js`), `import { test, expect } from "bun:test";\ntest("${name}", () => { ${body} });\n`);
  const r = spawnSync(process.execPath, [CHECK, "--seed", String(seed)], { cwd: dir, encoding: "utf8" });
  return { code: r.status, said: r.stdout.split("\n").filter((l) => l.startsWith("order-check: ")).map((l) => l.slice(13)) };
}

test("a file that fails only after another is named with it, whichever others ran between", () => {
  const files = { a: PASS, b: PASS, c: PASS, d: PASS, e: PASS, leaves: LEAVES, needs: NEEDS };
  // Of eight orders at least one has the pair the wrong way round and one the right way.
  const runs = Array.from({ length: 8 }, (_, seed) => check(files, seed));
  const found = runs.filter((r) => r.code === 1);
  expect(found.length).toBeGreaterThan(0);
  expect(found.length).toBeLessThan(8);
  for (const r of found) expect(r.said.slice(1)).toEqual(["test/needs.test.js fails after test/leaves.test.js, and passes alone"]);
  for (const r of runs.filter((x) => x.code !== 1)) expect([r.code, r.said.slice(1)]).toEqual([0, ["every file passes in this order"]]);
  // The seed gives the same order again.
  expect(check(files, 3)).toEqual(runs[3]);
}, 60000);

test("a file that fails alone is not put down to its order", () => {
  const r = check({ a: PASS, bad: "expect(1).toBe(2);", c: PASS }, 1);
  expect(r).toEqual({ code: 1, said: ["3 files, seed 1", "test/bad.test.js fails alone too: not its order"] });
}, 60000);

test("a file that fails after two files together is named with both", () => {
  const r = Array.from({ length: 12 }, (_, seed) => check({ a: PASS, one: "globalThis.one = 1;", two: "globalThis.two = 1;", needs: "expect(globalThis.one && globalThis.two).toBeFalsy();" }, seed)).find((x) => x.code === 1);
  expect(r?.said[1]).toMatch(/^test\/needs\.test\.js fails after these together, and passes alone: /);
  expect(r?.said[1]).toContain("test/one.test.js");
  expect(r?.said[1]).toContain("test/two.test.js");
}, 60000);
