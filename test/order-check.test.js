// The order check (test/order-check.js) names the pair when a test file fails only after another
// one, and tells that from a file that fails on its own. The test files here are made up.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const CHECK = join(import.meta.dir, "order-check.js");
const PASS = "";
// Leaves a global changed, and fails where it finds it changed.
const LEAVES = "globalThis.left = true;";
const NEEDS = "expect(globalThis.left).toBe(undefined);";

function check(files, seed, more = [], dir = mkdtempSync(join(tmpdir(), "threads-order-test-"))) {
  const path = (name) => join(dir, "test", `${name}.test.js`);
  for (const name of Object.keys(files)) mkdirSync(dirname(path(name)), { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(path(name), `import { test, expect } from "bun:test";\ntest("${name}", () => { ${body} });\n`);
  const r = spawnSync(process.execPath, [CHECK, "--seed", String(seed), ...more], { cwd: dir, encoding: "utf8" });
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

// A seed that puts one file somewhere before another.
const seedWith = (files, first, second) => Array.from({ length: 20 }, (_, seed) => seed).find((seed) => {
  const all = check(Object.fromEntries(files.map((n) => [n, n === first ? "globalThis.first = true;" : n === second ? "expect(globalThis.first).toBe(undefined);" : PASS])), seed);
  return all.code === 1;
});

// No limit of bun's own ends a loop that never waits.
test("a file that never ends after another is stopped and named with it, and the rest still run", () => {
  const seed = seedWith(["a", "bad", "leaves", "needs"], "leaves", "needs");
  const r = check({ a: PASS, bad: "expect(1).toBe(2);", leaves: LEAVES, needs: "while (globalThis.left);" }, seed, ["--limit", "5"]);
  expect(r).toEqual({ code: 1, said: [
    `4 files, seed ${seed}`,
    "test/needs.test.js ran past 5 s and was stopped",
    "test/needs.test.js fails after test/leaves.test.js, and passes alone",
    "test/bad.test.js fails alone too: not its order",
  ] });
}, 120000);

test("a file that takes memory without end is stopped before the machine's is gone", () => {
  const r = check({ a: PASS, grows: "const kept = []; for (;;) { kept.push(Buffer.alloc(1 << 20, 1)); Bun.sleepSync(2); }" }, 1, ["--memory", "700"]);
  expect(r).toEqual({ code: 1, said: ["2 files, seed 1", "test/grows.test.js took the run over 700 MB and was stopped", "test/grows.test.js fails alone too: not its order"] });
});

test("a test file in a folder under test/ runs too, and one given by its whole path is named the same way", () => {
  expect(check({ a: PASS, "deep/bad": "expect(1).toBe(2);" }, 1)).toEqual({ code: 1, said: ["2 files, seed 1", "test/deep/bad.test.js fails alone too: not its order"] });
  const dir = mkdtempSync(join(tmpdir(), "threads-order-test-"));
  const bad = join(dir, "test/bad.test.js");
  expect(check({ bad: "expect(1).toBe(2);" }, 1, [bad], dir)).toEqual({ code: 1, said: ["1 files, seed 1", `${bad} fails alone too: not its order`] });
});

test("a run that ends with no report has not passed, whole or alone", () => {
  expect(check({ quits: "process.exit(0);" }, 1)).toEqual({ code: 1, said: ["1 files, seed 1", "the run failed outside any test (exit 0, no report): see its output above"] });
  const files = { leaves: LEAVES, needs: "if (!globalThis.left) process.exit(7); expect(1).toBe(2);" };
  const runs = Array.from({ length: 8 }, (_, seed) => check(files, seed).said[1]);
  expect(runs).toContain("test/needs.test.js failed once, and run alone it ended outside any test (exit 7, no report)");
});

test("what a stopped file started ends with it", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-order-test-"));
  const pids = join(dir, "pids");
  const starts = `require("node:fs").appendFileSync(${JSON.stringify(pids)}, require("node:child_process").spawn("sleep", ["300"], { stdio: "ignore" }).pid + "\\n"); for (;;);`;
  expect(check({ starts }, 1, ["--limit", "2"], dir).said[1]).toBe("test/starts.test.js ran past 2 s and was stopped");
  const started = readFileSync(pids, "utf8").trim().split("\n");
  expect(started).toHaveLength(2);
  // No row, or a zombie's.
  const live = () => started.filter((pid) => /^[^Z]/.test(spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).stdout.trim()));
  for (let i = 0; i < 30 && live().length; i++) Bun.sleepSync(100);
  expect(live()).toEqual([]);
});
