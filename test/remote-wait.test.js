// bun test: remote.sh wait when the file watch on that machine fails. inotifywait exits 0 at an
// event, 2 when its time passes and 1 when the watch could not be made (a watch or instance limit
// reached, the file gone first). A failed watch must not end the wait at once, since the pane
// would ask again at once, over and over: the rest of the wait looks at the file's size every
// 250 ms instead. A stand-in inotifywait and a counting wc on the PATH stand for the other
// machine; no second machine and no real inotify is used.
import { afterAll, test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

setDefaultTimeout(TEST_LIMIT_MS);

const script = join(dirname(fileURLToPath(import.meta.url)), "../mods/agent-threads/core/remote.sh");
const realWc = execFileSync("sh", ["-c", "command -v wc"], { encoding: "utf8" }).trim();

// A scratch folder with a session file of 10 bytes and a bin/ whose inotifywait notes each call
// and exits with $WATCH_EXIT (after $WATCH_SLEEP seconds, and after appending to the file when $WATCH_GROWS is set), and whose
// wc notes each call and runs the real one.
const made = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "threads-wait-"));
  made.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const file = join(dir, "s.jsonl");
  writeFileSync(file, "0123456789");
  const put = (name, text) => { writeFileSync(join(bin, name), text); chmodSync(join(bin, name), 0o755); };
  put("inotifywait", `#!/bin/sh\necho w >> "${dir}/watches"\nfor a; do f=$a; done\n[ -n "\${WATCH_SLEEP:-}" ] && sleep "$WATCH_SLEEP"\n[ -n "\${WATCH_GROWS:-}" ] && echo more >> "$f"\nexit "\${WATCH_EXIT:-1}"\n`);
  put("wc", `#!/bin/sh\necho c >> "${dir}/sizes"\nexec "${realWc}" "$@"\n`);
  const count = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean).length : 0);
  const env = (more = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, ...more });
  // One wait, as { code, ms }.
  const wait = (ms, more) => new Promise((done) => {
    const t0 = Date.now();
    spawn("sh", [script, "wait", file, "10", String(ms)], { stdio: "ignore", env: env(more) }).on("close", (code) => done({ code, ms: Date.now() - t0 }));
  });
  return { dir, file, wait, watches: () => count("watches"), sizes: () => count("sizes") };
}

test("a wait whose watch fails looks at the size every 250 ms for the rest of the wait", async () => {
  const s = scratch();
  const r = await s.wait(2000, { WATCH_EXIT: "1" });
  expect(r.code).toBe(1);
  expect(s.watches()).toBe(1);
  // Eight sleeps of 250 ms: not answered at once.
  expect(r.ms).toBeGreaterThanOrEqual(1900);
  // The size before the watch, after it, and once per 250 ms.
  expect(s.sizes()).toBe(10);
}, 30000);

test("a pane that asks again as soon as a wait ends makes one wait call in the wait's time", async () => {
  const s = scratch();
  const until = Date.now() + 2000;
  let calls = 0;
  // As followRemote: exit 1 (no change) is asked again with no pause.
  while (Date.now() < until) { const r = await s.wait(2000, { WATCH_EXIT: "1" }); calls++; expect(r.code).toBe(1); }
  expect(calls).toBe(1);
}, 30000);

test("a wait whose watch fails returns when the file grows", async () => {
  const s = scratch();
  const going = s.wait(20000, { WATCH_EXIT: "1" });
  setTimeout(() => appendFileSync(s.file, "more"), 600);
  const r = await going;
  expect(r.code).toBe(0);
  expect(r.ms).toBeLessThan(15000);
}, 30000);

test("a watch whose time passes ends the wait with no change, and nothing is looked at after", async () => {
  const s = scratch();
  const r = await s.wait(20000, { WATCH_EXIT: "2" });
  expect(r.code).toBe(1);
  expect(s.sizes()).toBe(2);
  expect(r.ms).toBeLessThan(15000);
}, 30000);

test("a watch that reports an event ends the wait: a change when the size moved, none when it did not", async () => {
  const grown = scratch();
  expect((await grown.wait(20000, { WATCH_EXIT: "0", WATCH_GROWS: "1" })).code).toBe(0);
  const same = scratch();
  expect((await same.wait(20000, { WATCH_EXIT: "0" })).code).toBe(1);
  expect(same.sizes()).toBe(2);
}, 30000);

test("a wait shorter than a second does not start a watch", async () => {
  const s = scratch();
  const r = await s.wait(500, { WATCH_EXIT: "1" });
  expect(r.code).toBe(1);
  expect(s.watches()).toBe(0);
  expect(s.sizes()).toBe(3);
}, 30000);

test("a watch that fails late leaves only the rest of the wait to the size checks", async () => {
  const s = scratch();
  const r = await s.wait(5000, { WATCH_EXIT: "1", WATCH_SLEEP: "3" });
  expect(r.code).toBe(1);
  expect(s.watches()).toBe(1);
  // 3 s in the watch, then 2 to 4 s of looks (the clock is in whole seconds), not 5.
  expect(r.ms).toBeGreaterThanOrEqual(4900);
  // The size before the watch, after it, and at most 16 looks: 20 if the whole wait were kept.
  expect(s.sizes()).toBeLessThanOrEqual(18);
}, 30000);
