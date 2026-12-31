// bun test: this computer's session server that starts late (localsrv.js lateServer). Herdr started
// it, and no answer came within the start's 3 s: a busy computer right after an update. The pane
// reads with its own reader meanwhile, the window asks once more soon after, and the pane goes over
// to the server: a long session's first read is not waited for, one already read keeps its turns. A
// server that never answers is asked once more and then left for the 10 minutes, as any other
// failed try. The server is the real daemon in a home of the test's own (localMachine), its start
// held for some seconds by a node of the test's own; made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fixture, localMachine, H } from "./render-harness.js";
import { cleanup, expected, localPane, onReader, onServer, servers, sleep, turnsOf, waitFor } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();
afterEach(cleanup);

const link = () => windowState().ws ?? null;
const localStarts = () => H.terminalStarts.filter((s) => s.on == null).length;
// The pane's one-shot timers run by the clock, as in Herdr.
const clocked = (_v, cx) => { cx.timer.after = (ms, fn) => { setTimeout(() => fn(cx), ms).unref?.(); }; };
// Its 1 s timer too, until it closes.
const ticking = (v, cx) => {
  clocked(v, cx);
  cx.timer.every = (ms, fn) => { const t = setInterval(() => (v.forgotten ? clearInterval(t) : fn(cx)), ms); t.unref?.(); return { is_done: () => false, cancel() { clearInterval(t); } }; };
};
// A PATH whose node waits s seconds before it runs the server, and runs anything else at once.
function lateNode(s) {
  const bin = mkdtempSync(join(tmpdir(), "threads-latenode-"));
  const real = execFileSync("sh", ["-c", "command -v node"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "node"), `#!/bin/sh\ncase "$1" in */daemon.js) sleep ${s} ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  return `${bin}:${process.env.PATH ?? ""}`;
}

test("a first read that goes on without a server that starts late goes over to it, before it ends, and the server is started once", async () => {
  localMachine({ idleMs: 60000, path: lateNode(5) });
  // The pane's own reader, held at its first chunk until the test ends.
  let own = 0;
  let free = null;
  const held = new Promise((r) => { free = r; });
  H.extractHook = async () => { own++; await held; return null; };
  const file = fixture("--only", "3");
  const { v } = localPane(file, clocked);
  try {
    expect(await waitFor(() => own > 0)).toBe(true);
    expect([link()?.state, v.current().loaded ?? false]).toEqual(["down", false]);
    expect(await waitFor(() => onServer(v))).toBe(true);
    expect([own, localStarts(), windowState().wsFails ?? 0]).toEqual([1, 1, 0]);
    expect(turnsOf(v.current())).toEqual(expected(file));
  } finally { free(); }
  // The held chunk comes after all: nothing of it is taken.
  await sleep(300);
  expect(onServer(v)).toBe(true);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(v.current().error ?? null).toBeNull();
}, 60000);

test("a session already read by the pane itself goes over with no new turn in it, and keeps its turns on screen", async () => {
  localMachine({ idleMs: 60000, path: lateNode(5) });
  const file = fixture("--only", "3");
  const { v } = localPane(file, clocked);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  const all = expected(file).length;
  let least = all;
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onServer(v); })).toBe(true);
  expect(least).toBe(all);
  expect([localStarts(), windowState().wsFails ?? 0]).toEqual([1, 0]);
  expect(turnsOf(v.current())).toEqual(expected(file));
}, 60000);

test("the pane that asks once more closes meanwhile: another pane, in the middle of its own read, asks and goes over", async () => {
  localMachine({ idleMs: 60000, path: lateNode(7) });
  // Each pane's own reader is held at its first chunk until the test ends.
  let free = null;
  const held = new Promise((r) => { free = r; });
  H.extractHook = async () => { await held; return null; };
  const a = localPane(fixture("--only", "3"), ticking);
  const b = localPane(fixture("--only", "6"), ticking);
  try {
    // Both wait for the link that asks once more, and nothing else makes the one that stays ask again.
    expect(await waitFor(() => windowState().wsLate === "asked" && link()?.state === "opening" && link().waiters.length > 1)).toBe(true);
    const [stays, goes] = link().owner === a.v ? [b.v, a.v] : [a.v, b.v];
    expect([stays.reading, stays.current().loaded ?? false]).toEqual([true, false]);
    goes.close();
    expect(await waitFor(() => onServer(stays))).toBe(true);
    expect([windowState().wsLate, windowState().wsFails ?? 0, servers().length]).toEqual([null, 0, 1]);
  } finally { free(); }
}, 60000);

test("a server that never answers is asked once more, then not for the 10 minutes", async () => {
  localMachine();
  // Herdr says it started the terminal, and nothing runs in it.
  H.hcRunHook = (on) => (on == null ? { code: 0, stdout: "{}\n", stderr: "" } : null);
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file, clocked);
  expect(await waitFor(() => onReader(v) && link()?.state === "down")).toBe(true);
  expect(windowState().wsFails ?? 0).toBe(0);
  expect(await waitFor(() => windowState().wsFails === 1 && link()?.state === "down")).toBe(true);
  expect(localStarts()).toBe(2);
  v.read(cx);
  await sleep(3500);
  expect([localStarts(), windowState().wsFails, onReader(v)]).toEqual([2, 1, true]);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(servers()).toEqual([]);
}, 60000);
