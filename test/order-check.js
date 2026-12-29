// Whether a test file's result depends on the files that ran before it. bun runs every test file
// in one process, so a clock, a global or a harness setting one file leaves changed reaches the
// next. This runs the files in a shuffled order in one bun test, as the suite runs them, and for
// each file that fails there:
//   runs it alone: a file that fails alone too is a plain failure, not one of order;
//   else looks for the one file before it that it fails after, by halves, and names the pair.
// A failure that comes back neither alone nor after the same files is one of time or chance, and
// is named as that. Prints the seed, which gives the same order again. Exits 1 on any failure.
// A file that never ends would keep the run going until the machine's memory or the job's time is
// gone, with no name said. So a file that runs past --limit seconds (600), or in which the run
// takes over --memory MB (6000), is stopped and counts as failed, and the rest run again without it.
// Usage: bun test/order-check.js [--seed <n>] [--limit <s>] [--memory <MB>] [test files]
//        (every test file without any)
// .github/workflows/test-order.yml runs it once a week. A whole run takes as long as bun test.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const opts = { seed: Math.floor(Math.random() * 1e9), limit: 600, memory: 6000 };
while (args[0]?.startsWith("--")) {
  const [name, value] = args.splice(0, 2);
  if (!(name.slice(2) in opts) || !/^\d+$/.test(value ?? "")) { console.error("usage: bun test/order-check.js [--seed <n>] [--limit <s>] [--memory <MB>] [test files]"); process.exit(2); }
  opts[name.slice(2)] = Number(value);
}
const { seed, limit, memory } = opts;
// A leading ./ makes bun take each name as a path and keep the order given.
const names = args.length ? args : readdirSync("test", { recursive: true }).filter((f) => f.endsWith(".test.js")).sort().map((f) => `test/${f}`);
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
// bun loads a test file just before it runs it: this writes down which one that is.
const nowFile = join(dir, "now");
const notes = join(dir, "notes.js");
writeFileSync(notes, `import { readFileSync, writeFileSync } from "node:fs";
Bun.plugin({ name: "now", setup(b) {
  b.onLoad({ filter: /\\.test\\.js$/ }, ({ path }) => { writeFileSync(${JSON.stringify(nowFile)}, path); return { contents: readFileSync(path, "utf8"), loader: "js" }; });
} });
`);
// The memory a process holds, in MB (0 once it is gone).
const held = (pid) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout) / 1024;
// The bun test that runs now leads a process group of its own, so a signal to the group also ends
// what its tests started, also when a file is stuck in a loop and bun answers no signal.
let group = 0;
const signal = (sig) => { try { if (group) process.kill(-group, sig); } catch {} };
// A signal to this script goes to that group, and what is left of it 10 s later is killed.
let ending = 0;
for (const [sig, n] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]]) process.on(sig, () => { ending = 128 + n; signal(sig); setTimeout(() => signal("SIGKILL"), 10000); });
// Runs the files in this order in one bun test: { failed, stopped, odd }. failed: the names of
// those with a failing test, read from bun's JUnit report. stopped: { file, why } when one was
// stopped, and then there is no report, so failed has that one alone. odd: how the run ended when
// it neither passed nor has a failed test to name, else null. A run with no report did not pass,
// whatever its exit code: a test file that calls process.exit(0) ends it there.
async function run(order, stdio = "ignore") {
  const report = join(dir, "report.xml");
  rmSync(report, { force: true });
  writeFileSync(nowFile, "");
  const child = spawn(process.execPath, ["test", "--preload", notes, "--reporter=junit", `--reporter-outfile=${report}`, ...order], { stdio, detached: true });
  group = child.pid;
  let why = null;
  let at = "";
  let since = Date.now();
  const watch = setInterval(() => {
    const now = readFileSync(nowFile, "utf8");
    if (now !== at) { at = now; since = Date.now(); }
    // Not while bun itself still starts, which no file is to blame for.
    if (at && Date.now() - since > limit * 1000) why = `ran past ${limit} s`;
    else if (held(child.pid) > memory) why = `took the run over ${memory} MB`;
    if (why) { clearInterval(watch); signal("SIGKILL"); }
  }, 500);
  const code = await new Promise((done) => { child.on("close", (c) => done(c ?? 1)); });
  clearInterval(watch);
  group = 0;
  if (ending) { rmSync(dir, { recursive: true, force: true }); process.exit(ending); }
  if (why) {
    const path = readFileSync(nowFile, "utf8");
    const file = order.find((f) => path && realpathSync(f) === realpathSync(path)) ?? null;
    return { failed: file ? [file] : [], stopped: { file, why }, odd: file ? null : why };
  }
  const found = new Set();
  const wrote = existsSync(report);
  for (const m of wrote ? readFileSync(report, "utf8").matchAll(/<testsuite [^>]*\bfile="([^"]+)"[^>]*\bfailures="([1-9]\d*)"/g) : []) found.add(resolve(m[1]));
  const failed = order.filter((f) => found.has(resolve(f)));
  return { failed, stopped: null, odd: failed.length || (wrote && !code) ? null : `exit ${code}, ${wrote ? "no failed test" : "no report"}` };
}
const short = (f) => f.replace(/^\.\//, "");

console.log(`order-check: ${files.length} files, seed ${seed}`);
// Said as soon as it is known, so a job that ends early has what was found.
let said = 0;
const say = (line) => { said++; console.log(`order-check: ${line}`); };
// Each file that failed, with the files that ran before it.
const bad = [];
let order = files;
let whole = await run(order, "inherit");
while (whole.stopped?.file) {
  const { file, why } = whole.stopped;
  say(`${short(file)} ${why} and was stopped`);
  bad.push({ f: file, before: order.slice(0, order.indexOf(file)) });
  order = order.filter((f) => f !== file);
  whole = order.length ? await run(order, "inherit") : { failed: [], stopped: null, odd: null };
}
for (const f of whole.failed) bad.push({ f, before: order.slice(0, order.indexOf(f)) });
if (whole.odd) say(`the run failed outside any test (${whole.odd}): see its output above`);
for (let { f, before } of bad) {
  const alone = await run([f]);
  if (alone.odd) { say(`${short(f)} failed once, and run alone it ended outside any test (${alone.odd})`); continue; }
  if (alone.failed.length) { say(`${short(f)} fails alone too: not its order`); continue; }
  const after = async (some) => (await run([...some, f])).failed.includes(f);
  const again = before.length ? await run([...before, f]) : alone;
  if (again.odd) { say(`${short(f)} failed once, and passes alone; the same order again ended outside any test (${again.odd})`); continue; }
  if (!again.failed.includes(f)) { say(`${short(f)} failed once, and passes alone and in the same order: a matter of time or chance`); continue; }
  while (before.length > 1) {
    const half = Math.ceil(before.length / 2);
    const [a, b] = [before.slice(0, half), before.slice(half)];
    if (await after(b)) before = b;
    else if (await after(a)) before = a;
    else break; // it takes a file of each half
  }
  say(before.length === 1 ? `${short(f)} fails after ${short(before[0])}, and passes alone` : `${short(f)} fails after these together, and passes alone: ${before.map(short).join(" ")}`);
}
rmSync(dir, { recursive: true, force: true });
if (!said) console.log("order-check: every file passes in this order");
process.exit(said ? 1 : 0);
