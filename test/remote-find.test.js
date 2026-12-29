// bun test: sessions on another machine, part 1. A pane on a terminal "m1/t4" finds its
// session on m1 (a fake machine: a temp folder standing in for its home, test/render-harness.js),
// the way it finds one here: every lookup runs there, with { on: "m1" }, and what it finds
// carries the machine's name.
import { test, expect } from "bun:test";
import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, until, Threads, H } from "./render-harness.js";
import { procTools } from "./proc-tools.js";
import { slug } from "../mods/agent-threads/session.js";
import { piFolder } from "../mods/agent-threads/harness.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
// A pid no process has, so nothing on this computer is looked at.
const PID = 99999997;

// A Claude Code session on machine m: its record (sessions/<pid>.json) and its transcript.
function claudeOn(m) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(fixture("--only", "1"), file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}

// Panes on the given remote terminals, each bound to one; the harness's hc get answers fg for each.
async function panesOn(addresses, fg) {
  H.state = {
    terminals: addresses.map((a) => ({ address: a, status: "idle", name: "agent" })),
    panes: addresses.flatMap((a, i) => [{ pane: `a${i}`, tab: "A", terminal: a, program: { key: fg.name, name: fg.name } }, { pane: `p${i}`, tab: "A", terminal: null, mod: "agent-threads" }]),
    props: {}, shared: {},
  };
  H.hcBy = Object.fromEntries(addresses.map((a) => [a, JSON.stringify({ foreground: fg, cwd: CWD })]));
  const out = [];
  for (const a of addresses) {
    H.state.props = { terminal: a, debug: true };
    const v = unsliced(new Threads());
    v.init(H.state.props, makeCx());
    out.push(v);
  }
  for (const v of out) await until(() => !v.resolving && v.res?.kind !== "resolving", "the pane's lookup");
  for (const v of out) await readDone(v);
  return out;
}
// Waits, up to 8 s, until the pane has read what it found: a read still going on m1 when a test
// ends would ask m1 in the next one.
async function readDone(v) {
  for (let i = 0; i < 320 && v.current() && (!v.current().loaded || v.reading); i++) await new Promise((r) => setTimeout(r, 25));
}

// Every locate.sh call that ran on this computer.
function localLocates() {
  const seen = [];
  H.locateHook = (args) => { seen.push(args.slice(1)); return null; };
  return seen;
}
// The locate.sh calls that ran on a machine, as their arguments after the verb.
const remoteCalls = (verb) => H.log.filter((e) => e[0] === "exec-on")
  .map((e) => { const i = e.findIndex((x, k) => k >= 3 && String(x).endsWith("locate.sh")); return i < 0 ? null : e.slice(i + 1); })
  .filter((c) => c && c[0] === verb).map((c) => c.slice(1));

test("a Claude Code pane on m1/t4 finds its session through m1's record, read on m1", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  const here = localLocates();
  const [v] = await panesOn(["m1/t4"], { name: "claude", argv: ["claude"], pid: PID, cwd: CWD });
  const r = v.res;
  expect(r?.kind).toBe("found");
  expect(r?.on).toBe("m1");
  expect(r?.file).toBe(file);
  expect(r?.id).toBe(ID);
  // The record names it: read on m1 at m1's home, not this computer's.
  expect(r?.via).toBe("record");
  expect(r?.tried?.find((x) => x.what === "Live session record")?.ok).toBe(true);
  // The record, the transcript and its copy come in one call there (locate.sh session), in place
  // of a read of the record and a find and a copy after it.
  expect(remoteCalls("session")).toEqual([[join(m.root, ".claude"), String(PID)]]);
  expect([...remoteCalls("find"), ...remoteCalls("copy")]).toEqual([]);
  expect(here).toEqual([]);
  // The pane holds the session, on m1.
  expect(v.current()?.on).toBe("m1");
  expect(v.current()?.file).toBe(file);
});

test("a Claude Code pane on m1/t4 with no record there guesses from m1's project folder", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  const here = localLocates();
  const [v] = await panesOn(["m1/t4"], { name: "claude", argv: ["claude"], pid: PID + 1, cwd: CWD });
  expect(v.res.on).toBe("m1");
  expect(v.res.file).toBe(file);
  expect(v.res.via).toBe("cwd");
  expect(remoteCalls("folder").length).toBeGreaterThan(0);
  expect(here).toEqual([]);
});

test("a Codex pane on m1/t4 asks m1 which file its process has open", async () => {
  fakeMachine("m1", { path: procTools().path });
  const here = localLocates();
  const [v] = await panesOn(["m1/t4"], { name: "codex", argv: ["codex"], pid: PID, cwd: CWD });
  expect(remoteCalls("codex-open")).toEqual([[String(PID)]]);
  expect(remoteCalls("codex-dir").length).toBe(1);
  expect(v.res.on).toBe("m1");
  expect(v.res.kind).toBe("pending");
  expect(here).toEqual([]);
});

test("a Pi pane on m1/t4 looks in m1's Pi folder, not this computer's", async () => {
  const m = fakeMachine("m1");
  const dir = piFolder(join(m.root, ".pi/agent/sessions"), CWD);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `2026-11-30T10-00-00-000Z_${ID}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: ID, timestamp: "2026-11-30T10:00:00.000Z", cwd: CWD })}\n`);
  const here = localLocates();
  const [v] = await panesOn(["m1/t4"], { name: "pi", argv: ["pi"], cwd: CWD });
  expect(remoteCalls("pi-dir").length).toBe(1);
  expect(remoteCalls("list").map((c) => c[0])).toEqual([dir]);
  expect(v.res.on).toBe("m1");
  expect(v.res.file).toBe(file);
  expect(here).toEqual([]);
});

test("the same transcript path on two machines gives two results, one for each machine", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  // m2 has the same home, so the same path: a clone of m1.
  H.machines.m2 = { ...m, name: "m2" };
  const [a, b] = await panesOn(["m1/t4", "m2/t4"], { name: "claude", argv: ["claude"], pid: PID, cwd: CWD });
  expect([a.res.file, b.res.file]).toEqual([file, file]);
  expect([a.res.on, b.res.on]).toEqual(["m1", "m2"]);
});

test("a machine that cannot be reached leaves the pane saying the session is not read", async () => {
  const here = localLocates();
  const [v] = await panesOn(["m9/t4"], { name: "claude", argv: ["claude"], pid: PID, cwd: CWD });
  // Asked three times before the pane says so (test/remote-hello.test.js), with why.
  expect(v.res).toEqual({ kind: "remote", on: "m9", unreachable: true, why: "hc exec: machine m9 is not connected", tries: 3 });
  expect(H.log.filter((e) => e[0] === "exec-on").map((e) => e[1])).toEqual(["m9", "m9", "m9"]);
  expect(here).toEqual([]);
});

test("m1 is asked once for the window, by every pane on m1", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  await panesOn(["m1/t4", "m1/t5"], { name: "claude", argv: ["claude"], pid: PID, cwd: CWD });
  expect(H.log.filter((e) => e[0] === "exec-on" && e[5] === "remote.sh" && e[6] === "hello").length).toBe(1);
});

test("a pane pinned to a transcript on m1 (props transcriptOn) carries the machine", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: { key: "claude", name: "Claude Code" } }],
    props: { terminal: "m1/t4", transcript: file, transcriptOn: "m1", debug: true }, shared: {},
  };
  const v = unsliced(new Threads());
  v.init(H.state.props, makeCx());
  await until(() => !v.resolving && v.res?.kind !== "resolving", "the pane's lookup");
  await readDone(v);
  expect(v.res.on).toBe("m1");
  expect(v.res.file).toBe(file);
  expect(v.res.via).toBe("props");
});

test("a local pane's lookups still run here, with no machine", async () => {
  const here = localLocates();
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }],
    props: { terminal: "t4", debug: true }, shared: {},
  };
  H.hcBy = { t4: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD } }) };
  const v = unsliced(new Threads());
  v.init(H.state.props, makeCx());
  await until(() => !v.resolving && v.res?.kind !== "resolving", "the pane's lookup");
  expect(H.log.filter((e) => e[0] === "exec-on")).toEqual([]);
  expect(here.length).toBeGreaterThan(0);
  expect(v.res.on).toBe(undefined);
});
