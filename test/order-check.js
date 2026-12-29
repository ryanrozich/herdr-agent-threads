// Whether a test file's result depends on the files that ran before it. bun runs every test file
// in one process, so a clock, a global or a harness setting one file leaves changed reaches the
// next. This runs the files in a shuffled order in one bun test, as the suite runs them, and for
// each file that fails there:
//   runs it alone: a file that fails alone too is a plain failure, not one of order;
//   else looks for the one file before it that it fails after, by halves, and names the pair.
// A failure that comes back neither alone nor after the same files is one of time or chance, and
// is named as that. Prints the seed, which gives the same order again. Exits 1 on any failure.
// Usage: bun test/order-check.js [--seed <n>] [test files]     (every test file without any)
// .github/workflows/test-order.yml runs it once a week. A whole run takes as long as bun test.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
let seed = Math.floor(Math.random() * 1e9);
if (args[0] === "--seed") { seed = Number(args[1]); args.splice(0, 2); }
if (!Number.isInteger(seed) || seed < 0) { console.error("usage: bun test/order-check.js [--seed <n>] [test files]"); process.exit(2); }
// A leading ./ makes bun take each name as a path and keep the order given.
const names = args.length ? args : readdirSync("test").filter((f) => f.endsWith(".test.js")).sort().map((f) => `test/${f}`);
const files = names.map((f) => (/^\.?\//.test(f) ? f : `./${f}`));

// The same shuffle for the same seed and files (mulberry32, then Fisher and Yates).
let state = seed;
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
for (let i = files.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [files[i], files[j]] = [files[j], files[i]]; }

const dir = mkdtempSync(join(tmpdir(), "threads-order-"));
// Runs the files in this order in one bun test: { code, failed }, the names of those with a
// failing test, read from bun's JUnit report.
function run(order, stdio = "ignore") {
  const report = join(dir, "report.xml");
  rmSync(report, { force: true });
  const r = spawnSync(process.execPath, ["test", "--reporter=junit", `--reporter-outfile=${report}`, ...order], { stdio });
  const failed = new Set();
  for (const m of existsSync(report) ? readFileSync(report, "utf8").matchAll(/<testsuite [^>]*\bfile="([^"]+)"[^>]*\bfailures="([1-9]\d*)"/g) : []) failed.add(m[1].replace(/^\.\//, ""));
  return { code: r.status ?? 1, failed: order.filter((f) => failed.has(f.replace(/^\.\//, ""))) };
}
const short = (f) => f.replace(/^\.\//, "");

console.log(`order-check: ${files.length} files, seed ${seed}`);
const whole = run(files, "inherit");
const said = [];
for (const f of whole.failed) {
  if (run([f]).failed.length) { said.push(`${short(f)} fails alone too: not its order`); continue; }
  const after = (before) => run([...before, f]).failed.includes(f);
  let before = files.slice(0, files.indexOf(f));
  if (!before.length || !after(before)) { said.push(`${short(f)} failed once, and passes alone and in the same order: a matter of time or chance`); continue; }
  while (before.length > 1) {
    const half = Math.ceil(before.length / 2);
    const [a, b] = [before.slice(0, half), before.slice(half)];
    if (after(b)) before = b;
    else if (after(a)) before = a;
    else break; // it takes a file of each half
  }
  said.push(before.length === 1 ? `${short(f)} fails after ${short(before[0])}, and passes alone` : `${short(f)} fails after these together, and passes alone: ${before.map(short).join(" ")}`);
}
if (whole.code && !whole.failed.length) said.push("the run failed outside any test: see its output above");
rmSync(dir, { recursive: true, force: true });
for (const line of said) console.log(`order-check: ${line}`);
if (!said.length) console.log("order-check: every file passes in this order");
process.exit(said.length ? 1 : 0);
