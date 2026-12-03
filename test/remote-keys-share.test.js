// bun test: sessions on another machine, part 4. Every key a session is kept by carries its
// machine: the window's shared record (budget.js holdSession), its byte estimate, its pins
// ("m1|claude:<id>"), and its calls. So the same path and session id on two machines are two
// sessions, while two panes on one machine's session share one. An image in a session on
// another machine is not decoded there yet; its tile says so, and image.sh is not run.
import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, frame, makeCx, unsliced, pane, Threads, H } from "./render-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;

function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}
async function waitFor(f, n = 600) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 320);
// Panes on the given terminals (a pane each, all in one window), each read to its end.
async function panesOn(addresses) {
  H.state = {
    terminals: [...new Set(addresses)].map((a) => ({ address: a, status: "idle", name: "claude" })),
    panes: addresses.flatMap((a, i) => [{ pane: `a${i}`, tab: "A", terminal: a, program: { key: "claude", name: "Claude Code" } }, { pane: `p${i}`, tab: "A", terminal: null, mod: "agent-threads" }]),
    props: {}, shared: {},
  };
  H.hcBy = Object.fromEntries(addresses.map((a) => [a, JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD })]));
  const out = [];
  for (const a of addresses) {
    H.state.props = { terminal: a, debug: true };
    const v = unsliced(new Threads());
    v.waitMs = 1000;
    const cx = makeCx();
    v.init(H.state.props, cx);
    out.push({ v, cx });
  }
  for (const { v } of out) await quiet(v);
  return out;
}
// m1, and m2 with the same home: one transcript path, one session id, on two machines.
function twins(src) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  H.machines.m2 = { ...m, name: "m2" };
  return file;
}

test("the same path and session id on m1 and m2 are two sessions in the window, each read for its own pane", async () => {
  const file = twins(fixture());
  const [a, b] = await panesOn(["m1/t4", "m2/t4"]);
  expect([a.v.current()?.file, b.v.current()?.file]).toEqual([file, file]);
  expect([a.v.current()?.on, b.v.current()?.on]).toEqual(["m1", "m2"]);
  expect(a.v.current() === b.v.current()).toBe(false);
  expect(windowState().shared?.size).toBe(2);
  // Each one's byte estimate is its own.
  expect([...windowState().files.keys()].sort()).toEqual([`m1:${file}`, `m2:${file}`]);
}, 40000);

test("a pin made in the pane on m1 is m1's: the pane on m2, on the same path and id, has none", async () => {
  twins(fixture());
  const [a, b] = await panesOn(["m1/t4", "m2/t4"]);
  expect(a.v.sessionKey(a.v.current() ?? {})).toBe(`m1|claude:${ID}`);
  expect(b.v.sessionKey(b.v.current() ?? {})).toBe(`m2|claude:${ID}`);
  expect(a.v.togglePin("0:1", a.cx)).toBe(true);
  expect(Object.keys(a.v.pinStore.sessions)).toEqual([`m1|claude:${ID}`]);
  expect(b.v.pinnedAll()).toEqual([]);
}, 40000);

test("two panes on one session on m1 share one record and one wait", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture());
  const [a, b] = await panesOn(["m1/t4", "m1/t4"]);
  expect(a.v.current() === b.v.current()).toBe(true);
  expect(windowState().shared?.size).toBe(1);
  await waitFor(() => a.v.waitKey || b.v.waitKey);
  expect([a.v.waitKey, b.v.waitKey].filter(Boolean)).toEqual([`m1:${a.v.current()?.file}`]);
}, 40000);

test("a local session's pins key is unchanged", async () => {
  const { v } = await pane(fixture());
  expect(v.current().on).toBe(undefined);
  expect(v.sessionKey(v.current())).toBe(`claude:${v.current().id}`);
}, 40000);

test("an image in a session on m1 shows a tile that says so, and image.sh is not run", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const [{ v, cx }] = await panesOn(["m1/t4"]);
  v.debug = false;
  v.width = 380;
  const turns = (v.current()?.turns ?? []).filter((t) => t.images.length);
  expect(turns.length).toBeGreaterThan(0);
  const words = frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(turns.map((t) => v.imgState(t))).toEqual(turns.map(() => "remote"));
  expect(words).toContain("Image on m1, not shown yet");
  expect(v.imgDue ?? []).toEqual([]);
  // A run of image.sh there (its path first; the scripts' first look names it among the files it writes).
  expect(H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/image.sh"))).toEqual([]);
}, 40000);

test("calls on m1 are read there, at most 40 ids a call, and kept under m1's key", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture());
  const [{ v, cx }] = await panesOn(["m1/t4"]);
  const ids = Array.from({ length: 90 }, (_, i) => `toolu_${String(i).padStart(3, "0")}`);
  v.callDue = [];
  v.wantCalls(0, ids);
  expect((v.callDue ?? []).map((j) => [j.on, j.ids.length])).toEqual([["m1", 40], ["m1", 40], ["m1", 10]]);
  expect(v.calls.has(`m1:${file}#toolu_000`)).toBe(true);
  expect(v.calls.has(`${file}#toolu_000`)).toBe(false);
  // Only the calls' read is waited for: the follow's loop (in cx.pending too) never ends.
  const before = cx.pending.length;
  v.flushCalls(cx);
  cx.flush(0);
  await Promise.all(cx.pending.slice(before));
  const ran = H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/calls.sh"));
  expect(ran.length).toBe(1);
  expect(ran[0]?.slice(4)).toEqual([file, "claude", ...ids.slice(0, 40)]);
}, 40000);

test("calls on this computer are read in one call, as before", async () => {
  const { v } = await pane(fixture());
  const ids = Array.from({ length: 90 }, (_, i) => `toolu_${i}`);
  v.callDue = [];
  v.wantCalls(0, ids);
  expect((v.callDue ?? []).map((j) => j.ids.length)).toEqual([90]);
}, 40000);

test("the Trajectory detail of a call on m1 is kept under m1's key and read there", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture());
  const [{ v, cx }] = await panesOn(["m1/t4"]);
  const s = v.current();
  const si = v.sessions.indexOf(s);
  const w = v.detailWant({ call: "toolu_x", si, tool: "Bash", lk: "done" });
  expect([w?.key, w?.on]).toEqual([`m1:${file}#toolu_x`, "m1"]);
  const before = cx.pending.length;
  v.detailRead(cx, w, s.version, false);
  await Promise.all(cx.pending.slice(before));
  const ran = H.log.filter((e) => e[0] === "exec-on" && e[1] === "m1" && String(e[3]).endsWith("/core/calls.sh"));
  expect(ran.map((e) => e.slice(4))).toEqual([["--detail", file, "claude", "toolu_x"]]);
  expect(v.calls.get(`m1:${file}#toolu_x`)?.st).toBe("none");
}, 40000);

test("a call's Trajectory row on m1 shows the result read for its detail, kept under m1's key", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture());
  const [{ v }] = await panesOn(["m1/t4"]);
  const si = v.sessions.indexOf(v.current());
  v.calls.set(`m1:${file}#toolu_x`, { st: "done", out: "3 files" });
  expect(v.rowOut({ call: "toolu_x", si })).toBe("3 files");
}, 40000);
