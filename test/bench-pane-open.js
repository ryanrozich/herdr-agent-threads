// A measure, not a test of the suite (its name keeps it out of `bun test`): how long a pane
// takes to show a large made-up session read through the real session server on a fake
// machine, and what the pane then holds.
//
//   BENCH_MB=40 bun test ./test/bench-pane-open.js
//
// It prints the time from the pane's start to its first turns (the session shown, not the
// loading card), the time until the read ends, the turns held and the mod's own estimate of
// their bytes (budget.js measure). BENCH_MB is the file's size (make-big.js dense).
import { test, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, makeCx, unsliced, Threads, H, modDir } from "./render-harness.js";
import { daemonPaths } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { measure, droppedOf } from "../mods/agent-threads/budget.js";
import { REMOTE_FILES, coreHash } from "../mods/agent-threads/remote.js";

setup();

const MB = Number(process.env.BENCH_MB ?? 40);
const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const HASH = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]));
let home = null;
afterAll(async () => {
  const p = home && (await daemonPaths(home, HASH));
  let pid = null;
  try { pid = Number(readFileSync(p?.pid ?? "", "utf8").trim()) || null; } catch { pid = null; }
  if (pid) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
});

test(`a pane opens a ${MB} MB session through the session server`, async () => {
  const src = join(mkdtempSync(join(tmpdir(), "threads-benchpane-")), "big.jsonl");
  execFileSync("bun", [join(modDir, "../../test/make-big.js"), src, String(MB), "dense"], { stdio: "ignore" });
  const m = fakeMachine("m1", { server: true });
  home = m.root;
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(src, join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  const t0 = performance.now();
  v.init(H.state.props, cx);
  const until = async (f) => { while (!f()) { if (performance.now() - t0 > 540000) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } return performance.now() - t0; };
  const shown = await until(() => v.current()?.loaded && v.current().turns.length > 0);
  const at = v.current();
  const first = { turns: at.turns.length, tail: Boolean(at.endTail) };
  const done = await until(() => v.current()?.loaded && !v.current().endTail && !v.reading);
  const s = v.current();
  const b = measure(s);
  const rpcs = H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/rpc.sh")).map((e) => JSON.parse(e[4])).filter((r) => r.op === "turns");
  console.log(JSON.stringify({ mb: MB, srv: s.srv === true, first_turns_ms: Math.round(shown), first, read_ended_ms: Math.round(done), turns_held: s.turns.length, turns_before: droppedOf(s), estimate_mb: Number(((b.text + b.fixed) / 1048576).toFixed(2)), turns_requests: rpcs.length, from_end: rpcs.filter((r) => r.from === "end").length }));
  try { v.close(); } catch { /* closed */ }
}, 600000);
