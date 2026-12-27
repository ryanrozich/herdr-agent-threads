// bun test: sessions on another machine, part 3. A session found on machine m1 is read there,
// in the same chunks as here, with an output ceiling of 4 MiB (extract.sh's sixth argument),
// and followed there: one remote.sh wait at a time, which returns when the file grows. No
// folder on this computer is watched for it.
import { test, expect } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, fakeMachine, fixture, makeCx, unsliced, pane, Threads, H, root, app, modDir } from "./render-harness.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const LIMIT = "4194304";

// A Claude Code session on m whose transcript is a copy of src.
function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}
async function paneOn(address, prep) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  prep?.(v);
  v.init(H.state.props, cx);
  await quiet(v);
  return { v, cx };
}
// Waits for f, up to n tries 25 ms apart; whether it came, so a check that fails fails at its expect.
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
// Waits until the pane has looked its session up and read it, or has none to read.
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
// The turns as data, for comparing two reads of one transcript.
// Without each turn's version: it counts what the pane showed, and a pane on another machine
// showed the end of the file first.
const plain = (turns) => JSON.parse(JSON.stringify(turns, (k, x) => (k === "v" ? undefined : x instanceof Map ? [...x] : x)));
// The extractor calls that ran on m1, and here.
const remoteExtracts = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/extract.sh"));
function localExtracts() {
  const seen = [];
  H.extractHook = (args) => { if (String(args[0]).startsWith(`${app}/`)) seen.push(args.slice(1)); return null; };
  return seen;
}
// m1's wait calls.
const waits = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/remote.sh") && e[4] === "wait");

// One user prompt, then n replies of 64,000 characters each: their events are about as large as
// their bytes, so a chunk of 5 MiB of them comes to more than 4 MiB of output and less than 6.
function longReplies(n) {
  const dir = mkdtempSync(join(tmpdir(), "threads-long-"));
  const file = join(dir, `${ID}.jsonl`);
  const at = (i) => `2026-11-01T09:${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
  const lines = [JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "user", message: { role: "user", content: "Write it all out." }, uuid: "00000000-0000-4000-9000-000000000001", timestamp: at(0) })];
  for (let i = 1; i <= n; i++) {
    lines.push(JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `part ${i} `.padEnd(64000, "lorem ipsum ") }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}`, timestamp: at(i) }));
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
const chunkLine = (out) => out.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.k === "chunk");

test("a 9 MiB session on m1 reads to the same turns as the same transcript here, each call on m1 with the 4 MiB ceiling", async () => {
  const big = join(mkdtempSync(join(tmpdir(), "threads-big9-")), "big.jsonl");
  execFileSync("bun", [join(root, "test/make-big.js"), big, "9"], { stdio: "ignore" });
  const here = await pane(big);
  const want = plain(here.v.current().turns);
  expect(want.length).toBeGreaterThan(10);
  // A new window, so the first pane's session counts nothing toward the second's budget.
  delete globalThis.__agentThreadsWindow;
  const m = fakeMachine("m1");
  const file = claudeOn(m, big);
  H.log = [];
  const local = localExtracts();
  const { v } = await paneOn("m1/t4");
  expect(v.current()?.on).toBe("m1");
  expect(v.current()?.loaded).toBe(true);
  expect(plain(v.current()?.turns ?? [])).toEqual(want);
  const calls = remoteExtracts();
  expect(calls.length).toBeGreaterThanOrEqual(3);
  for (const e of calls) {
    expect(e[1]).toBe("m1");
    expect(e[4]).toBe(file);
    expect(e.slice(7)).toEqual(["claude", "", LIMIT]);
  }
  expect(local).toEqual([]);
}, 60000);

test("extract.sh's sixth argument is the output ceiling: a chunk past 4 MiB of events is cut, and read whole without it", () => {
  const file = longReplies(84);
  const size = readFileSync(file).length;
  const run = (...extra) => chunkLine(execFileSync("sh", [join(modDir, "core/extract.sh"), file, "0", String(16 << 20), "claude", ...extra], { encoding: "utf8", maxBuffer: 1 << 26 }));
  const whole = run();
  expect(whole?.used).toBe(size);
  expect(whole?.cut).toBe(undefined);
  const cut = run("", LIMIT);
  expect(cut?.cut).toBe(true);
  expect(cut?.used).toBeGreaterThan(0);
  expect(cut?.used).toBeLessThan(size);
  // A ceiling that is not a number is refused.
  let code = 0;
  try { execFileSync("sh", [join(modDir, "core/extract.sh"), file, "0", "1024", "claude", "", "4M"], { stdio: "ignore" }); } catch (e) { code = e.status; }
  expect(code).toBe(2);
}, 30000);

test("a session on m1 whose chunk passes the ceiling is read in smaller chunks, with no error", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, longReplies(84));
  const { v } = await paneOn("m1/t4");
  expect(v.current()?.loaded).toBe(true);
  expect(v.current()?.error ?? null).toBe(null);
  expect(v.current()?.turns?.length).toBeGreaterThan(0);
  expect(remoteExtracts().length).toBeGreaterThan(1);
}, 30000);

test("a turn written on m1 while a wait is out shows after that wait returns, with no folder watched here", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture("--only", "1"));
  const { v, cx } = await paneOn("m1/t4", (v) => { v.waitMs = 1500; });
  const before = v.current()?.turns?.length ?? 0;
  expect(await waitFor(() => waits().some((e) => e[6] === String(v.current()?.size)), 300)).toBe(true);
  const more = readFileSync(fixture("--only", "1"), "utf8").split("\n").filter(Boolean).map((l) => l.replaceAll("00000000-0000-4000-9000-0000000000", "00000000-0000-4000-9000-0000000001"));
  appendFileSync(file, `${more.join("\n")}\n`);
  await waitFor(() => (v.current()?.turns?.length ?? 0) > before && !v.reading);
  expect(v.current()?.turns?.length ?? 0).toBeGreaterThan(before);
  expect(v.watched ?? null).toBe(null);
  for (const e of waits()) expect(e.slice(4, 6)).toEqual(["wait", file]);
  cx.notify();
}, 30000);

test("the same path written on this computer is not read for the pane on m1", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture("--only", "1"));
  const local = localExtracts();
  const { v } = await paneOn("m1/t4", (v) => { v.waitMs = 1000; });
  // The fake machine's home is a folder here: a write there is a write at the same path on this
  // computer. No watch here sees it, and no read runs here.
  appendFileSync(file, "\n");
  await new Promise((r) => setTimeout(r, 300));
  expect(local).toEqual([]);
  expect(v.watched ?? null).toBe(null);
}, 30000);

test("one wait at a time per session for the window: a second pane on it leaves the wait to the first", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "1"));
  const a = await paneOn("m1/t4", (v) => { v.waitMs = 1000; });
  H.state.panes.push({ pane: "p1", tab: "A", terminal: null, mod: "agent-threads" });
  H.state.props = { terminal: "m1/t4", debug: true };
  const b = unsliced(new Threads());
  b.waitMs = 1000;
  b.init(H.state.props, makeCx());
  expect(await waitFor(() => b.current()?.loaded)).toBe(true);
  await new Promise((r) => setTimeout(r, 1300));
  expect(a.v.waitKey).toBeTruthy();
  expect(b.waitKey ?? null).toBe(null);
  const out = waits().length;
  await new Promise((r) => setTimeout(r, 1100));
  // About one wait a second, from one pane.
  expect(waits().length - out).toBeLessThanOrEqual(2);
}, 30000);

test("the loading card's last write of a session on m1 is asked of m1, with the scripts' folder there", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "1"));
  const { v, cx } = await paneOn("m1/t4", (v) => { v.waitMs = 1000; });
  const s = v.current();
  expect(s?.loaded).toBe(true);
  // What the loading card does as a chunk comes in: ask for the file's last write.
  const before = H.log.length;
  v.openStat(s, cx);
  await new Promise((r) => setTimeout(r, 300));
  const ran = H.log.slice(before).filter((e) => e[0] === "exec-on" && e[1] === "m1" && e[2] === "sh");
  expect(ran.filter((e) => String(e[3]).startsWith("undefined/"))).toEqual([]);
  expect(ran.some((e) => /\/\.cache\/agent-threads\/core-[0-9a-f]{16}\/locate\.sh$/.test(String(e[3])) && e[4] === "mtimes")).toBe(true);
}, 30000);

test("remote.sh wait on a file that is not there is a failure (exit 3), not a change", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-wait-"));
  let code = 0;
  try { execFileSync("sh", [join(modDir, "core/remote.sh"), "wait", join(dir, "none.jsonl"), "10", "300"], { stdio: "ignore" }); } catch (e) { code = e.status; }
  expect(code).toBe(3);
});

test("a local session's reads pass no ceiling, as before", async () => {
  const local = localExtracts();
  const { v } = await pane(fixture("--only", "1"));
  expect(v.current()?.loaded).toBe(true);
  expect(local.length).toBeGreaterThan(0);
  for (const args of local) expect(args.length).toBeLessThanOrEqual(4);
  expect(H.log.filter((e) => e[0] === "exec-on")).toEqual([]);
});

// A folder of links to every program on this PATH but the ones named, for a machine without them.
function pathWithout(names) {
  const bin = mkdtempSync(join(tmpdir(), "threads-path-"));
  const seen = new Set(names);
  for (const dir of String(process.env.PATH ?? "").split(":")) {
    let entries = [];
    try { entries = readdirSync(dir); } catch { continue; }
    for (const n of entries) {
      if (seen.has(n)) continue;
      try { if (!statSync(join(dir, n)).isFile()) continue; } catch { continue; }
      seen.add(n);
      symlinkSync(join(dir, n), join(bin, n));
    }
  }
  return bin;
}

test("a machine with Node and no jq: the session there is found and reads to the same turns as here, through Node", async () => {
  const src = fixture("--only", "1");
  const here = await pane(src);
  const want = plain(here.v.current().turns);
  expect(want.length).toBeGreaterThan(0);
  delete globalThis.__agentThreadsWindow;
  const path = pathWithout(["jq"]);
  expect(execFileSync("sh", ["-c", "command -v jq || echo none"], { encoding: "utf8", env: { ...process.env, PATH: path } }).trim()).toBe("none");
  const m = fakeMachine("m1", { path });
  claudeOn(m, src);
  H.log = [];
  const { v } = await paneOn("m1/t4");
  expect(v.res?.missing).toBe(undefined);
  expect(v.current()?.on).toBe("m1");
  expect(v.current()?.loaded).toBe(true);
  expect(plain(v.current()?.turns ?? [])).toEqual(want);
  expect(remoteExtracts().length).toBeGreaterThan(0);
}, 60000);

test("a machine with jq and no Node reads as before", async () => {
  const src = fixture("--only", "1");
  const here = await pane(src);
  const want = plain(here.v.current().turns);
  delete globalThis.__agentThreadsWindow;
  const m = fakeMachine("m1", { path: pathWithout(["node", "nodejs"]) });
  claudeOn(m, src);
  const { v } = await paneOn("m1/t4");
  expect(v.current()?.loaded).toBe(true);
  expect(plain(v.current()?.turns ?? [])).toEqual(want);
}, 60000);
