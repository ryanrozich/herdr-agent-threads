// bun test: how often the session server lists a transcripts folder (server/watch.js). Each
// followed session watches its folder for new transcripts, so a listing for every write costs
// the followers times the writes times the files. Counted here, in Node, with its readdirSync,
// watch and setInterval replaced: a write to a file already known lists nothing, a new file is
// reported once to each follower, by the watcher or by the poll alone, and the folder is listed
// now and then whatever its own time says. Made-up files only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverDir } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

// Runs body in Node with: dir (a folder of 50 transcripts), followers (what each of three
// followed sessions was told), count() (listings since the last count()), write(name),
// poll(n) (n rounds of every timer), seen() (events the watcher gave) and until(test).
// watcher: "real", or "none" where fs.watch cannot start. frozen: the folder's time never moves.
function run({ watcher = "real", frozen = false }, body) {
  const dir = mkdtempSync(join(tmpdir(), "threads-srv-watch-"));
  const script = join(dir, "run.mjs");
  writeFileSync(script, `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
const dir = join(${JSON.stringify(dir)}, "sessions");
fs.mkdirSync(dir);
const name = (i) => \`s\${i}.jsonl\`;
for (let i = 0; i < 50; i++) fs.writeFileSync(join(dir, name(i)), "{}\\n");
let lists = 0;
let events = 0;
const { readdirSync, watch, statSync } = fs;
fs.readdirSync = (...a) => { if (a[0] === dir) lists++; return readdirSync(...a); };
fs.watch = (d, o, f) => {
  if (${JSON.stringify(watcher)} === "none") throw new Error("no watcher");
  return watch(d, o, (...a) => { events++; f(...a); });
};
if (${frozen}) fs.statSync = (p, ...a) => { const st = statSync(p, ...a); if (p === dir) st.mtimeMs = 1; return st; };
syncBuiltinESMExports();
const timers = [];
globalThis.setInterval = (f, ms) => { const t = { f, ms, unref() {} }; timers.push(t); return t; };
globalThis.clearInterval = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
const { watchFolder, POLL_MS } = await import(${JSON.stringify(join(serverDir, "watch.js"))});
const followers = [[], [], []];
const stops = followers.map((got, i) => watchFolder(dir, (paths) => got.push(...paths.map((p) => p.slice(dir.length + 1))), { skip: name(i) }));
const count = () => { const n = lists; lists = 0; return n; };
const seen = () => events;
const write = (n) => fs.appendFileSync(join(dir, n), "{}\\n");
const poll = (n) => { for (let i = 0; i < n; i++) for (const t of [...timers]) t.f(); };
const until = async (ok) => { for (let i = 0; i < 1000 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
const out = {};
count();
${body}
for (const stop of stops) stop();
console.log(JSON.stringify({ ...out, followers, timers: timers.length }));
`);
  return JSON.parse(execFileSync("node", [script], { encoding: "utf8", timeout: 25000 }));
}

test("writes to transcripts already there list the folder for no follower, and a new one is reported once to each", () => {
  const r = run({ watcher: "real" }, `
poll(1);
out.first = count();
for (let i = 0; i < 40; i++) { write(name(i % 5)); poll(i % 8 ? 0 : 1); await new Promise((r) => setTimeout(r, 5)); }
// macOS joins writes that come close together into fewer events, so what is waited for is the
// watcher going quiet, not one event a write. Some folders get no events at all (a home on a
// linked drive): then the poll alone finds the new file.
let had = -1;
for (let i = 0; i < 12 && (!seen() || seen() !== had); i++) { had = seen(); await new Promise((r) => setTimeout(r, 300)); }
out.seen = seen() > 0;
out.writes = count();
write("fresh.jsonl");
if (out.seen) await until(() => followers.every((f) => f.length));
else poll(1);
out.found = followers.map((f) => [...f]);
write("fresh.jsonl");
poll(2);
await new Promise((r) => setTimeout(r, 100));
`);
  // The first poll looks once for each follower, for a file made as the watching began.
  expect(r.first).toBeLessThanOrEqual(3);
  expect(r.writes).toBe(0);
  expect(r.found).toEqual([["fresh.jsonl"], ["fresh.jsonl"], ["fresh.jsonl"]]);
  expect(r.followers).toEqual(r.found);
  expect(r.timers).toBe(0);
}, 30000);

test("with no watcher the poll finds a new transcript at its next round, and lists nothing for writes", () => {
  const r = run({ watcher: "none" }, `
poll(1);
count();
for (let i = 0; i < 8; i++) { write(name(i)); poll(1); }
out.writes = count();
write("fresh.jsonl");
poll(1);
out.found = followers.map((f) => [...f]);
poll(20);
`);
  expect(r.writes).toBe(0);
  expect(r.found).toEqual([["fresh.jsonl"], ["fresh.jsonl"], ["fresh.jsonl"]]);
  expect(r.followers).toEqual(r.found);
}, 30000);

test("a folder whose own time does not move is still listed every ten seconds", () => {
  const r = run({ watcher: "none", frozen: true }, `
poll(1);
count();
write("fresh.jsonl");
let rounds = 0;
while (rounds < 100 && followers.some((f) => !f.length)) { poll(1); rounds++; }
out.after = rounds * POLL_MS;
out.lists = count();
poll(30);
out.idle = count();
`);
  expect(r.after).toBeLessThanOrEqual(10000);
  expect(r.followers).toEqual([["fresh.jsonl"], ["fresh.jsonl"], ["fresh.jsonl"]]);
  // One listing for each follower to find it, and three each in the next thirty seconds.
  expect([r.lists, r.idle]).toEqual([3, 9]);
}, 30000);
