// bun test: a pane on a transcript whose path goes through a symlinked folder. Herdr's folder
// watch is armed on the path the pane has, and names what changed under the folder's real path;
// the stand-in here does the same, and reports when the test says a writer closed a file.
import { test, expect, afterAll, mock, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { setup, paneWith, fixture, until, H } from "./render-harness.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);

// The watches waiting for a report, by the folder each was armed on.
const armed = new Map();
const herdr = { ...(await import("herdr")) };
mock.module("herdr", () => ({ ...herdr, watchFolder: (dir) => new Promise((report) => { armed.set(dir, report); }) }));
afterAll(() => { mock.module("herdr", () => herdr); });

// Herdr's report that these files of the watched folder changed.
async function written(dir, ...names) {
  await until(() => armed.has(dir), "the folder watch");
  const report = armed.get(dir);
  armed.delete(dir);
  report(names.map((n) => join(realpathSync(dir), n)));
}

// A plain folder, and a symlink to it.
function folders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "threads-link-")));
  const real = join(root, "plain");
  const link = join(root, "link");
  mkdirSync(real);
  symlinkSync(real, link);
  return { real, link };
}

// 30 events of another made-up session, with uuids of their own.
const more = () => readFileSync(fixture(), "utf8").split("\n").filter(Boolean).slice(0, 30)
  .map((l) => l.replaceAll("00000000-0000-4000-9000-0000000000", "00000000-0000-4000-9000-0000000001"));

async function open(path, status = "idle") {
  const { v, cx } = await paneWith(path, () => { H.state.terminals[0].status = status; });
  await until(() => armed.has(path.slice(0, path.lastIndexOf("/"))), "the folder watch");
  return { v, cx };
}
const idle = (v) => until(() => !v.reading && !v.resolving, "the read to end");

for (const [kind, status] of [["real", "idle"], ["link", "idle"], ["link", "working"]]) {
  test(`the folder watch's report starts a read (${kind} path, session ${status})`, async () => {
    const at = folders();
    const file = join(at.real, "s.jsonl");
    copyFileSync(fixture("--only", "2"), file);
    const { v, cx } = await open(join(at[kind], "s.jsonl"), status);
    const before = v.current().offset;
    let reads = 0;
    const read = v.read.bind(v);
    v.read = (...a) => { reads++; return read(...a); };
    appendFileSync(file, `${more().join("\n")}\n`);
    await written(at[kind], "s.jsonl");
    await until(() => reads > 0, "the read");
    await idle(v);
    const size = readFileSync(file).length;
    expect(size).toBeGreaterThan(before);
    expect(v.current().offset).toBe(size);
    // The 5 s re-read stays as a backstop while the session works.
    if (status === "working") {
      const was = reads;
      for (const x of cx.everies) if (x.ms === 5000) x.fn(cx);
      expect(reads).toBe(was + 1);
      await idle(v);
    }
  });
}

test("through a symlinked folder, a transcript new in the folder is looked up, and one already there is not", async () => {
  const at = folders();
  copyFileSync(fixture("--only", "2"), join(at.real, "s.jsonl"));
  copyFileSync(fixture("--only", "2"), join(at.real, "other.jsonl"));
  const { v } = await open(join(at.link, "s.jsonl"));
  let looks = 0;
  v.lookSoon = () => { looks++; };
  await written(at.link, "other.jsonl");
  await until(() => armed.has(at.link), "the next watch");
  expect(looks).toBe(0);
  copyFileSync(fixture("--only", "2"), join(at.real, "new.jsonl"));
  await written(at.link, "new.jsonl");
  await until(() => looks === 1, "the look");
});

test("an OpenCode session through a symlinked folder is read when its database or -wal file changes", async () => {
  const at = folders();
  const path = join(at.real, "opencode.db");
  const sid = "ses_0001demo";
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/shop', 'Cart rounding', 1000, 9000, null)", [sid]);
  let n = 0;
  const ask = (text) => {
    n++;
    db.run("insert into message values (?, ?, ?, ?)", [`msg_${n}`, sid, n * 1000, JSON.stringify({ role: "user" })]);
    db.run("insert into part values (?, ?, ?, ?)", [`prt_${n}`, `msg_${n}`, sid, JSON.stringify({ type: "text", text })]);
  };
  ask("Why does the cart test fail?");
  const { v } = await open(`${join(at.link, basename(path))}#${sid}`);
  for (const name of ["opencode.db", "opencode.db-wal"]) {
    const turns = v.current().turns.length;
    ask("And the tax?");
    await written(at.link, name);
    await until(() => v.current().turns.length === turns + 1, `the read after ${name}`);
    await idle(v);
  }
  db.close();
});
