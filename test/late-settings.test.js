// bun test: the settings read later than a pane's 1 s timer (main.js prefsLate, serverSet). The pane reads
// with its own reader then, and in a long session that goes on for long. Once the settings are in, with
// nothing against the server, it goes over as soon as the server answers (localsrv.js goOver), not when its
// own read has ended. The server is the real one, in a home of the test's own; made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fixture, localMachine, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, localPane, onReader, onServer, settingsFile, sleep, turnsOf, waitFor } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { windowState } from "../mods/agent-threads/budget.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const link = () => windowState().ws ?? null;
const localStarts = () => H.terminalStarts.filter((s) => s.on == null && s.pid != null).length;
// Every timer and sleep of a pane by the clock, as in Herdr, until it closes: what it still waits for then
// never goes on, the opening of its link included.
const clocked = (v, cx) => {
  cx.sleepHook = (ms) => new Promise((r) => { setTimeout(() => { if (!v.forgotten) r(); }, ms).unref?.(); });
  cx.timer.after = (ms, fn) => { setTimeout(() => fn(cx), ms).unref?.(); };
  cx.timer.every = (ms, fn) => { const t = setInterval(() => (v.forgotten ? clearInterval(t) : fn(cx)), ms); t.unref?.(); return { is_done: () => false, cancel() { clearInterval(t); } }; };
};
// A PATH whose node waits s seconds before it runs the server, and runs anything else at once.
function lateNode(s) {
  const bin = mkdtempSync(join(tmpdir(), "threads-latenode-"));
  const real = execFileSync("sh", ["-c", "command -v node"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "node"), `#!/bin/sh\ncase "$1" in */daemon.js) sleep ${s} ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  return `${bin}:${process.env.PATH ?? ""}`;
}
// A pane on a session whose settings are held, in the middle of its own first read, which is held too.
// come: lets the settings in. free: lets the read go on. own and restarts: how many reads of either kind.
async function reading(only = "3") {
  const got = { own: 0, restarts: 0 };
  H.settingsWait = new Promise((r) => { got.come = () => { H.settingsWait = null; r(); }; });
  const held = new Promise((r) => { got.free = r; });
  H.extractHook = async () => { got.own++; await held; return null; };
  got.file = fixture("--only", only);
  Object.assign(got, localPane(got.file, (v, cx) => {
    clocked(v, cx);
    const { restart } = v;
    v.restart = (...a) => { got.restarts++; return restart.apply(v, a); };
  }));
  expect(await waitFor(() => got.own > 0)).toBe(true);
  expect([got.v.prefsLate, got.v.prefsLoaded ?? false, got.v.current().loaded ?? false, link()]).toEqual([true, false, false, null]);
  return got;
}

test("settings that come in the middle of the first read: the pane goes over to the server at once, and starts over once", async () => {
  localMachine({ idleMs: 60000 });
  const p = await reading();
  try {
    p.come();
    expect(await waitFor(() => onServer(p.v))).toBe(true);
    expect([p.own, p.restarts, localStarts()]).toEqual([1, 1, 1]);
    expect(turnsOf(p.v.current())).toEqual(expected(p.file));
  } finally { p.free(); }
  // The held chunk comes after all: nothing of it is taken.
  await sleep(300);
  expect([onServer(p.v), p.restarts, p.v.current().error ?? null]).toEqual([true, 1, null]);
  expect(turnsOf(p.v.current())).toEqual(expected(p.file));
});

test("the settings late and the server late: over to it once it answers, and still one start over", async () => {
  localMachine({ idleMs: 60000, path: lateNode(5) });
  const p = await reading();
  try {
    p.come();
    expect(await waitFor(() => windowState().wsLate === "due")).toBe(true);
    expect(p.v.current().srv ?? false).toBe(false);
    expect(await waitFor(() => onServer(p.v))).toBe(true);
    expect([p.own, p.restarts, localStarts(), windowState().wsFails ?? 0]).toEqual([1, 1, 1, 0]);
    expect(turnsOf(p.v.current())).toEqual(expected(p.file));
  } finally { p.free(); }
});

test("the settings late, the server late, and the pane that opened the link closes: the other goes over, and starts over once", async () => {
  localMachine({ idleMs: 60000, path: lateNode(5) });
  const a = await reading();
  const b = localPane(fixture("--only", "6"), clocked);
  try {
    expect(await waitFor(() => b.v.prefsLate && b.v.reading)).toBe(true);
    a.come();
    expect(await waitFor(() => link()?.state === "opening" && link().waiters.length > 1)).toBe(true);
    const [goes, stays] = link().owner === a.v ? [a.v, b.v] : [b.v, a.v];
    let restarts = 0;
    const { restart } = stays;
    stays.restart = (...x) => { restarts++; return restart.apply(stays, x); };
    goes.close();
    expect(await waitFor(() => onServer(stays))).toBe(true);
    expect([restarts, localStarts(), windowState().wsFails ?? 0, stays.current().error ?? null]).toEqual([1, 1, 0, null]);
  } finally { a.free(); }
});

test("settings that say no server: the first read goes on to its end, and no server is asked for", async () => {
  localMachine();
  settingsFile({ serverLocal: false });
  const p = await reading();
  p.come();
  expect(await waitFor(() => p.v.prefsLoaded)).toBe(true);
  await sleep(500);
  expect([p.v.reading, p.restarts]).toEqual([true, 0]);
  p.free();
  expect(await waitFor(() => onReader(p.v))).toBe(true);
  expect([p.restarts, localStarts(), wsSockets.length, link()]).toEqual([0, 0, 0, null]);
  expect(turnsOf(p.v.current())).toEqual(expected(p.file));
});

test("the switch off again before the server answers: the first read goes on to its end", async () => {
  localMachine({ path: lateNode(2) });
  const p = await reading();
  p.come();
  expect(await waitFor(() => link()?.state === "opening")).toBe(true);
  settingsFile({ serverLocal: false });
  p.v.readPrefs(p.cx);
  expect(await waitFor(() => p.v.serverLocal === false)).toBe(true);
  await sleep(500);
  expect([p.v.reading, p.restarts]).toEqual([true, 0]);
  p.free();
  expect(await waitFor(() => onReader(p.v))).toBe(true);
  await sleep(2500);
  expect([p.restarts, link(), onReader(p.v)]).toEqual([0, null, true]);
  expect(turnsOf(p.v.current())).toEqual(expected(p.file));
});

test("a server that never comes up: the first read is not started over", async () => {
  localMachine();
  H.hcRunHook = (on) => (on == null ? { code: 0, stdout: "{}\n", stderr: "" } : null);
  const p = await reading();
  p.come();
  expect(await waitFor(() => windowState().wsFails === 1)).toBe(true);
  expect([p.v.reading, p.restarts, p.own]).toEqual([true, 0, 1]);
  p.free();
  expect(await waitFor(() => onReader(p.v))).toBe(true);
  expect(p.restarts).toBe(0);
  expect(turnsOf(p.v.current())).toEqual(expected(p.file));
});
