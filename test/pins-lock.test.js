// bun test: the lock beside pins.json (server/pins.js takeLock, and pinlock.sh for a pane): the
// folder pins.lock with one file in it, named by who holds it. One holder at a time, whichever of
// the two took it; one its holder left is cleared after a while; nobody removes another's.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePins, pinsText } from "../mods/agent-threads/pins.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { LOCK_OLD_MS, clearLock, dropLock, pinsFile, pinsOf, pinsRead, savePins, takeLock, writePins } from "../mods/agent-threads/server/pins.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = mkdtempSync(join(tmpdir(), "threads-pins-lock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let made = 0;
function home(text = null) {
  const app = join(root, `herdr-${++made}`);
  mkdirSync(join(app, "data/agent-threads"), { recursive: true });
  if (text != null) writeFileSync(pinsFile(app), text);
  return app;
}
const folder = (app) => join(app, "data/agent-threads");
const lock = (app) => join(folder(app), "pins.lock");
const SCRIPT = join(import.meta.dir, "../mods/agent-threads/pinlock.sh");
const sh = (mode, app, token, env = process.env) => new Promise((done) => execFile("sh", [SCRIPT, mode, app, token], { env }, (e) => done(e ? e.code : 0)));
const held = (app, token) => { mkdirSync(lock(app)); if (token) writeFileSync(join(lock(app), token), ""); };
const age = (app, ms) => { const at = new Date(Date.now() - ms); utimesSync(lock(app), at, at); };
const pin = (n) => ({ id: `179352435${n}|abc${n}|1`, n, text: `Question ${n}`, at: 1793524500000 + n });
const text = (sessions) => pinsText({ version: 1, sessions: Object.fromEntries(Object.entries(sessions).map(([k, pins]) => [k, { at: Date.now(), pins }])) });

test("one holder at a time, server and pane alike, and each removes only its own", async () => {
  const app = home();
  const mine = await takeLock(app, 100);
  expect(readdirSync(lock(app))).toEqual([mine]);
  expect(await takeLock(app, 50)).toBe(null);
  expect(await sh("take", app, "pane1")).toBe(4);
  expect(await sh("drop", app, "pane1")).toBe(0);
  expect(readdirSync(lock(app))).toEqual([mine]);
  dropLock(app, mine);
  expect(existsSync(lock(app))).toBe(false);
  expect(await sh("take", app, "pane1")).toBe(0);
  expect(readdirSync(lock(app))).toEqual(["pane1"]);
  expect(await takeLock(app, 50)).toBe(null);
  dropLock(app, mine);
  expect(readdirSync(lock(app))).toEqual(["pane1"]);
  expect(await sh("drop", app, "pane1")).toBe(0);
  expect(readdirSync(folder(app))).toEqual([]);
});

test("a lock its holder left is cleared once it is old, with a name in it and without, and not before", async () => {
  // One number for both, as the young lock here is far from it.
  expect(readFileSync(SCRIPT, "utf8")).toContain(`\nold=${LOCK_OLD_MS / 1000}\n`);
  for (const token of ["gone", null]) {
    const app = home();
    held(app, token);
    age(app, 1000);
    expect(await takeLock(app, 50)).toBe(null);
    expect(await sh("take", app, "pane1")).toBe(4);
    age(app, LOCK_OLD_MS + 2000);
    const mine = await takeLock(app, 200);
    expect(readdirSync(lock(app))).toEqual([mine]);
    dropLock(app, mine);
    held(app, token);
    age(app, LOCK_OLD_MS + 2000);
    expect(await sh("take", app, "pane1")).toBe(0);
    expect(readdirSync(folder(app))).toEqual(["pins.lock"]);
    expect(readdirSync(lock(app))).toEqual(["pane1"]);
  }
});

test("a pane's script makes no folder of the mod's: with none there is no lock, at once", async () => {
  const app = join(root, "none");
  expect(await sh("take", app, "pane1")).toBe(3);
  expect(existsSync(app)).toBe(false);
  expect(await sh("take", home(), "../x")).toBe(2);
});

test("a save waits for the lock, reads what its holder wrote, and leaves none", async () => {
  const app = home(text({ mine: [pin(1)], other: [pin(8)] }));
  const { version } = pinsOf(pinsRead(app), "mine");
  expect(await sh("take", app, "pane1")).toBe(0);
  const save = savePins(app, "mine", version, [pin(1), pin(2)], Date.now());
  await new Promise((r) => setTimeout(r, 60));
  writeFileSync(pinsFile(app), text({ mine: [pin(1)], other: [pin(8), pin(9)] }));
  expect(await sh("drop", app, "pane1")).toBe(0);
  expect((await save).pins).toEqual([pin(1), pin(2)]);
  const now = parsePins(readFileSync(pinsFile(app), "utf8")).store.sessions;
  expect(now.mine.pins).toEqual([pin(1), pin(2)]);
  expect(now.other.pins).toEqual([pin(8), pin(9)]);
  expect(readdirSync(folder(app))).toEqual(["pins.json"]);
});

test("a save that gets no lock changes nothing and says so", async () => {
  const before = text({ mine: [pin(1)] });
  const app = home(before);
  held(app, "other");
  const got = await savePins(app, "mine", pinsOf(before, "mine").version, [], Date.now(), { wait: 50 });
  expect(got.error).toContain("another program");
  expect(readFileSync(pinsFile(app), "utf8")).toBe(before);
});

test("of an old lock that is a link only the link goes, and a plain file in its place goes too", async () => {
  const far = join(root, "far");
  mkdirSync(far);
  writeFileSync(join(far, "keep"), "theirs");
  const long = new Date(Date.now() - LOCK_OLD_MS - 2000);
  const put = {
    link: (app) => { symlinkSync(far, lock(app)); lutimesSync(lock(app), long, long); },
    file: (app) => { writeFileSync(lock(app), ""); utimesSync(lock(app), long, long); },
  };
  for (const make of Object.values(put)) {
    const app = home();
    make(app);
    const mine = await takeLock(app, 500);
    expect(readdirSync(lock(app))).toEqual([mine]);
    dropLock(app, mine);
    make(app);
    expect(await sh("take", app, "pane1")).toBe(0);
    expect(readdirSync(folder(app))).toEqual(["pins.lock"]);
    expect(readdirSync(lock(app))).toEqual(["pane1"]);
  }
  expect(readFileSync(join(far, "keep"), "utf8")).toBe("theirs");
  utimesSync(far, long, long);
  expect(readdirSync(far)).toEqual(["keep"]);
});

test("a server goes on with its other work while it waits for an old lock that cannot be moved", async () => {
  const app = home();
  held(app, "other");
  age(app, LOCK_OLD_MS + 2000);
  chmodSync(folder(app), 0o500);
  let ticks = 0;
  const t = setInterval(() => { ticks++; }, 5);
  try { expect(await takeLock(app, 300)).toBe(null); } finally { clearInterval(t); chmodSync(folder(app), 0o700); }
  expect(ticks).toBeGreaterThan(3);
});

test("a save that was cancelled, or ran past its deadline, while it waited is not written", async () => {
  const before = text({ "claude:s": [pin(1)] });
  const app = home(before);
  const server = createServer({ appHome: app });
  try {
    const session = { v: 2, file: "/w/s.jsonl", harness: "claude" };
    const ask = async (req) => JSON.parse(await server.handle(JSON.stringify({ ...session, ...req })));
    const { version } = (await ask({ id: "r", op: "pins" })).ok;
    const save = { op: "pins.save", version, pins: [{ ...pin(2), seen: { len: 1, fu: 0 } }] };
    held(app, "other");
    const gone = ask({ id: "a", ...save });
    const late = ask({ id: "b", ...save, deadline_ms: 100 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.parse(await server.handle(JSON.stringify({ id: "c", v: 2, op: "cancel", target: "a" }))).ok.found).toBe(true);
    expect((await gone).error.code).toBe("cancelled");
    expect((await late).error.code).toBe("timeout");
    rmSync(lock(app), { recursive: true });
    await new Promise((r) => setTimeout(r, 60));
    expect(readFileSync(pinsFile(app), "utf8")).toBe(before);
    expect((await ask({ id: "d", ...save })).ok.pins.length).toBe(1);
    expect(readdirSync(folder(app))).toEqual(["pins.json"]);
  } finally { server.close(); }
});

test("a save whose lock is another's by the time it writes changes nothing", () => {
  const before = text({ mine: [pin(1)] });
  const app = home(before);
  expect(writePins(app, "lost", before, () => false)).toBe(false);
  expect(readFileSync(pinsFile(app), "utf8")).toBe(before);
  expect(readdirSync(folder(app))).toEqual(["pins.json"]);
});

test("a save held up until its lock is another's writes only once it has the lock again", async () => {
  const before = text({ mine: [pin(1)] });
  const app = home(before);
  let there = null;
  // The save makes the file's text with the lock held: that is when it loses it here.
  const slow = { ...pin(2), toJSON: () => {
    if (existsSync(lock(app)) && there == null) {
      there = "";
      rmSync(lock(app), { recursive: true });
      held(app, "other");
      setTimeout(() => { there = readFileSync(pinsFile(app), "utf8"); rmSync(lock(app), { recursive: true }); }, 60);
    }
    return pin(2);
  } };
  const got = await savePins(app, "mine", pinsOf(before, "mine").version, [slow], Date.now());
  expect(there).toBe(before);
  expect(got.version).toBe(pinsOf(text({ mine: [pin(2)] }), "mine").version);
  expect(parsePins(readFileSync(pinsFile(app), "utf8")).store.sessions.mine.pins).toEqual([pin(2)]);
  expect(readdirSync(folder(app))).toEqual(["pins.json"]);
});

test("a save that loses the lock each time waits no longer than its time for all its tries", async () => {
  const before = text({ mine: [pin(1)] });
  const app = home(before);
  let free = null;
  const robbed = { ...pin(2), toJSON: () => {
    if (existsSync(lock(app))) {
      rmSync(lock(app), { recursive: true });
      held(app, "other");
      // One at a time: the pins are written out more than once a try, and a timer left from the
      // first try freed the lock of the second too early.
      clearTimeout(free);
      free = setTimeout(() => rmSync(lock(app), { recursive: true, force: true }), 120);
    }
    return pin(2);
  } };
  const t = Date.now();
  const got = await savePins(app, "mine", pinsOf(before, "mine").version, [robbed], t, { wait: 200 });
  // The lock was free again within the second try's time, not within what was left for a third.
  expect(got.error).toBe("another program is saving pins.json");
  expect(readFileSync(pinsFile(app), "utf8")).toBe(before);
});

test("a pane's script held up before it put its name in does not take a lock another has by then", async () => {
  const app = home();
  // Its touch comes late: another cleared the empty folder and has a lock of its own there.
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "touch"), '#!/bin/sh\n: > "$(dirname "$1")/other"\n: > "$1"\n', { mode: 0o755 });
  expect(await sh("take", app, "pane1", { ...process.env, PATH: `${bin}:${process.env.PATH}` })).toBe(4);
  expect(readdirSync(lock(app))).toEqual(["other"]);
});

// The moment between the look at the lock's age and its removal: by then another that waited has
// cleared the old one and holds a lock of its own.
test("a lock another took just as an old one was to be cleared stays, for a server and for a pane's script", async () => {
  for (const left of ["gone", null]) {
    const app = home();
    held(app, left);
    clearLock(app, () => { rmSync(lock(app), { recursive: true }); held(app, "other"); return true; });
    expect([left, readdirSync(lock(app))]).toEqual([left, ["other"]]);
  }
  const app = home();
  held(app, "gone");
  age(app, LOCK_OLD_MS + 2000);
  const bin = join(root, "bin-stat");
  mkdirSync(bin);
  // The first look finds the old lock's time, and then the other has it.
  writeFileSync(join(bin, "stat"), `#!/bin/sh\nif [ -e "$0.done" ]; then PATH=$REAL; exec stat "$@"; fi\n: > "$0.done"\nrm -r "${lock(app)}"\nmkdir "${lock(app)}"\n: > "${lock(app)}/other"\necho 1000\n`, { mode: 0o755 });
  expect(await sh("take", app, "pane1", { ...process.env, REAL: process.env.PATH, PATH: `${bin}:${process.env.PATH}` })).toBe(4);
  expect(existsSync(join(bin, "stat.done"))).toBe(true);
  expect(readdirSync(lock(app))).toEqual(["other"]);
});

test("many that wait for one old lock, servers and panes, each get it, and no save is lost", async () => {
  for (let round = 0; round < 5; round++) {
    const app = home();
    held(app, "gone");
    age(app, LOCK_OLD_MS + 2000);
    const none = pinsOf(null, "x").version;
    const pane = async (i) => { const took = await sh("take", app, `pane${i}`); await sh("drop", app, `pane${i}`); return took; };
    const got = await Promise.all([0, 1, 2, 3, 4, 5].flatMap((i) => [savePins(app, `s${i}`, none, [pin(i)], Date.now()), ...(i < 2 ? [pane(i)] : [])]));
    expect(got.filter((g) => typeof g === "object").map((g) => g.error ?? "saved")).toEqual(Array(6).fill("saved"));
    expect(Object.keys(parsePins(readFileSync(pinsFile(app), "utf8")).store.sessions).sort()).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
    // What is left of a lock, if anything: its names and its age.
    expect(existsSync(lock(app)) ? { names: readdirSync(lock(app)), ms: Date.now() - statSync(lock(app)).mtimeMs } : null).toBe(null);
    expect(readdirSync(folder(app))).toEqual(["pins.json"]);
    // A script gives up after half a second (4), as when a save stands still on a busy machine.
    // The lock is free once the servers are done, so then it gets it at once.
    for (const [i, took] of got.filter((g) => typeof g === "number").entries()) expect([i, took === 4 ? await pane(i) : took]).toEqual([i, 0]);
  }
});

test("a pane's script gives up while a save stands still with the lock, and gets it once that is done", async () => {
  const app = home();
  const still = { ...pin(1), toJSON: () => { for (const end = Date.now() + 4500; Date.now() < end && !over(); ) Bun.sleepSync(20); return pin(1); } };
  // The script runs beside this process, which stands still in the save: a file says it ended.
  const end = join(app, "ended");
  const over = () => existsSync(end);
  const first = new Promise((done) => execFile("sh", ["-c", `sh "$1" take "$2" pane1; c=$?; echo $c > "$2/ended"; exit $c`, "sh", SCRIPT, app], (e) => done(e ? e.code : 0)));
  const got = await savePins(app, "s", pinsOf(null, "s").version, [still], Date.now());
  expect([got.error ?? "saved", await first]).toEqual(["saved", 4]);
  expect(readdirSync(folder(app))).toEqual(["pins.json"]);
  expect(await sh("take", app, "pane1")).toBe(0);
  expect(await sh("drop", app, "pane1")).toBe(0);
});

test("two servers that save different sessions without a pause lose no save", async () => {
  const app = home();
  const code = `import { pinsOf, pinsRead, savePins } from ${JSON.stringify(join(import.meta.dir, "../mods/agent-threads/server/pins.js"))};
    const [app, who] = process.argv.slice(-2);
    for (let i = 0; i < 60; i++) { const key = who + i; const got = await savePins(app, key, pinsOf(pinsRead(app), key).version, [{ id: key }], Date.now()); if (!got.pins) throw new Error(JSON.stringify(got)); }`;
  const js = join(root, "saver.mjs");
  writeFileSync(js, code);
  const run = (who) => new Promise((done) => execFile("node", [js, app, who], (e, _out, err) => done(e ? String(err) : "")));
  expect(await Promise.all([run("a"), run("b")])).toEqual(["", ""]);
  const now = parsePins(readFileSync(pinsFile(app), "utf8")).store.sessions;
  expect(Object.keys(now).length).toBe(120);
  expect(readdirSync(folder(app))).toEqual(["pins.json"]);
});
