// A measure, not a test of the suite (its name keeps it out of `bun test`): how long a pane
// takes to show a large made-up session read through the real session server (the daemon, on
// a made-up machine), and what the pane holds at four points: when its first turns show, when
// its turns have the session's numbers, after one page before, and after every turn before
// came (the first turn reached for; "part" and why, in place of "whole", when not every turn came). It also prints the turns requests and the bytes of their
// replies' turns as the pane holds them, and the daemon's resident memory at the end.
//
//   BENCH_MB=40 bun test ./test/bench-pane-open.js
//   bun test ./test/bench-pane-open.js -t bench-200mb
//
// BENCH_MB is the file's size (make-big.js dense); without it there is one test for 40 MB and
// one for 200 MB, picked by name. It runs on a checkout without a session held
// by its end too (endwin.js is asked for, not needed), where the pane reads the session whole:
// the two lines side by side are the comparison.
import { test, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, makeCx, unsliced, Threads, H, modDir } from "./render-harness.js";
import { daemonPaths } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";
import { measure, droppedOf } from "../mods/agent-threads/budget.js";
import { REMOTE_FILES, coreHash } from "../mods/agent-threads/remote.js";

setup();

const SIZES = process.env.BENCH_MB ? [Number(process.env.BENCH_MB)] : [40, 200];
const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const HASH = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]));
let home = null;
async function daemonPid() {
  const p = home && (await daemonPaths(home, HASH));
  try { return Number(readFileSync(p?.pid ?? "", "utf8").trim()) || null; } catch { return null; }
}
afterAll(async () => {
  const pid = await daemonPid();
  if (pid) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
});

const mb = (b) => Number((b / 1048576).toFixed(2));
const held = (s) => { const b = measure(s); return { turns: s.turns.length, before: droppedOf(s), estimate_mb: mb(b.text + b.fixed) }; };
const asked = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/rpc.sh")).map((e) => { try { return JSON.parse(e[4]); } catch { return {}; } }).filter((r) => r.op === "turns");

for (const MB of SIZES) test(`bench-${MB}mb: a pane opens a ${MB} MB session through the session server`, async () => {
  const win = await import("../mods/agent-threads/endwin.js").catch(() => null);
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
  const load = loadavg()[0];
  const v = unsliced(new Threads());
  const cx = makeCx();
  const t0 = performance.now();
  v.init(H.state.props, cx);
  const until = async (f, from = t0) => { while (!f()) { if (performance.now() - t0 > 840000) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } return Math.round(performance.now() - from); };
  const out = { mb: MB, window: Boolean(win), load: Number(load.toFixed(2)) };
  out.first_turns_ms = await until(() => v.current()?.loaded && v.current().turns.length > 0);
  const s = v.current();
  out.first = { ...held(s), tail: Boolean(s.endTail) };
  out.numbered_ms = await until(() => v.current()?.loaded && !v.current().endTail && !v.reading);
  out.numbered = held(s);
  out.srv = s.srv === true;
  const quiet = () => s.loaded && !v.reading && !(win?.winOf(s).out);
  if (win && droppedOf(s) > 0) {
    // One page before, as a reader near the oldest turn held asks for it.
    Object.assign(v, { topKey: "0:1", sel: "0:1", follow: false, toBottom: false, scrollTo: null, bottomShown: false });
    const before = s.turns.length;
    let t = performance.now();
    v.olderCheck(cx);
    out.page_before_ms = await until(() => s.turns.length > before && quiet(), t);
    out.one_page = held(s);
    // Every turn before: the first turn reached for, in pages of the server's most.
    t = performance.now();
    win.reach(s, 1, null);
    for (let i = 0; i < 200 && droppedOf(s) > 0; i++) {
      v.olderCheck(cx);
      await until(() => quiet(), t);
      if (win.winOf(s).floor === 0 && droppedOf(s) > 0) break;
    }
    // "whole" only when every turn came. Else what is held and why the reach ended: the pane
    // ended it (no room in the window's budget), or the tries here ran out.
    const ms = Math.round(performance.now() - t);
    if (droppedOf(s) === 0) { out.whole_ms = ms; out.whole = held(s); }
    else { out.part_ms = ms; out.part = held(s); out.not_held = droppedOf(s); out.stopped = win.winOf(s).floor === 0 ? "reach ended" : "tries ran out"; }
  }
  const reqs = asked();
  out.turns_requests = reqs.length;
  out.from_end = reqs.filter((r) => r.from === "end").length;
  out.before = reqs.filter((r) => r.before != null).length;
  const pid = await daemonPid();
  try { out.daemon_rss_mb = pid ? Number((Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) / 1024).toFixed(1)) : null; } catch { out.daemon_rss_mb = null; }
  console.log(`BENCH ${JSON.stringify(out)}`);
  try { v.close(); } catch { /* closed */ }
}, 900000);
