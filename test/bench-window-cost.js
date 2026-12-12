// A measure, not a test of the suite (its name keeps it out of `bun test`): what the pane's own
// thread spends on a long made-up session read through the session server and held by its end.
//
//   BENCH_MB=40 bun test ./test/bench-window-cost.js
//
// back: a reader scrolls back page by page to the first turn. For each page it prints the turns
//   held after it, the frames until the rows were built and the probe had nothing left, the
//   parts the probe measured in them, and the milliseconds those frames took.
// side: an Inspector opens beside the Chat. It prints the turns and ledger requests, and the
//   milliseconds both panes' draws took until the Inspector's list was whole. BENCH_NO_LEDGER=1
//   gives the server no ledger op, so every turn comes to the pane (as before ledgerfeed.js).
// A list draws the 40 rows a pane shows, as Herdr's does, and the debug report is off: drawn
// whole, with the report, a frame's time is mostly rows and report lines no person's pane has.
// The times are this runtime's (a JIT); Herdr's interpreter is many times slower, so read them
// as shares of each other, not as what a person waits.
import { afterEach, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, probeFrame, modDir, H } from "./render-harness.js";
import { feedOf } from "../mods/agent-threads/ledgerfeed.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { claudeOn, cleanup, endServer, idle, older, paneOn, place, secondPane, waitFor } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

const MB = Number(process.env.BENCH_MB) || 40;
function big() {
  const src = join(mkdtempSync(join(tmpdir(), "threads-benchwin-")), "big.jsonl");
  execFileSync("bun", [join(modDir, "../../test/make-big.js"), src, String(MB), "dense"], { stdio: "ignore" });
  return src;
}
// The 40 rows a pane shows: a list's first rows (a reader going back), or with end its last (a
// Chat and an Inspector at the newest turn). One window for every list drawn, so a test sets one.
const size = (v, end = false) => { v.width = 600; v.paneW = 628; v.rootH = 700; v.report = () => {}; H.listWindow = (n) => (end ? { start: Math.max(0, n - 40), end: n } : { start: 0, end: Math.min(n, 40) }); };
// Frames until the pane has nothing more to build or measure: { ms, frames, parts }.
function settle(v, cx) {
  const t = performance.now();
  let frames = 0;
  let parts = 0;
  for (let i = 0; i < 3000; i++) {
    parts += probeFrame(v, cx);
    frames++;
    // An Inspector has no Chat list to build or measure: its rows, and its timeline.
    if (v.traj ? !v.ledgerJob && !v.tlJob : !v.rowJob && !v.findJob && !v.staleRows?.length && !(v.shapeLeft > 0) && v.probeLeft === 0) break;
  }
  return { ms: performance.now() - t, frames, parts };
}

test(`bench-back: a reader scrolls a ${MB} MB session back to its first turn`, async () => {
  const m = fakeMachine("m1");
  claudeOn(m, big());
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  size(v);
  const out = { mb: MB, load: Number(loadavg()[0].toFixed(2)), turns: s.turns.length + droppedOf(s), first_draw_ms: Math.round(settle(v, cx).ms), "pages [turns held, frames, parts measured, ms]": [] };
  const pages = [];
  for (let i = 0; i < 400 && droppedOf(s) > 0; i++) {
    place(v, "0:1", "0:1");
    v.anchor = null;
    v.olderCheck(cx);
    await waitFor(() => idle(v), 20000);
    const d = settle(v, cx);
    pages.push([s.turns.length, d.frames, d.parts, Math.round(d.ms)]);
  }
  out.requests = older(st).length;
  out.frames_total = pages.reduce((a, p) => a + p[1], 0);
  out.parts_total = pages.reduce((a, p) => a + p[2], 0);
  out.ms_total = pages.reduce((a, p) => a + p[3], 0);
  out["pages [turns held, frames, parts measured, ms]"] = pages.filter((_, i, a) => i < 3 || i >= a.length - 3 || i % 8 === 0);
  console.log(`BENCH back ${JSON.stringify(out)}`);
}, 900000);

test(`bench-side: an Inspector opens beside a Chat on a ${MB} MB session`, async () => {
  const m = fakeMachine("m1");
  claudeOn(m, big());
  const st = endServer("m1", { noLedger: Boolean(process.env.BENCH_NO_LEDGER) });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  size(v, true);
  settle(v, cx);
  const t0 = performance.now();
  const side = await secondPane("m1/t4", "trajectory");
  size(side.v, true);
  let chat = 0;
  let insp = 0;
  const rows = () => side.v.ledger?.();
  for (let i = 0; i < 2000; i++) {
    v.olderCheck(cx);
    side.v.olderCheck(side.cx);
    await waitFor(() => idle(v) && !feedOf(s).out, 20000);
    chat += settle(v, cx).ms;
    insp += settle(side.v, side.cx).ms;
    const L = rows();
    // Every turn's rows are listed: the turns all held (a server with no ledger op), or the
    // rows of the ones not held come from the server.
    if (L && !L.partial && !L.feeding && (droppedOf(s) === 0 || L.rows.some((r) => r.old))) break;
  }
  const L = rows();
  const out = { mb: MB, load: Number(loadavg()[0].toFixed(2)), turns_held: s.turns.length, not_held: droppedOf(s), rows: L?.rows?.length ?? null, wall_ms: Math.round(performance.now() - t0), chat_ms: Math.round(chat), inspector_ms: Math.round(insp), turns_requests: st.reqs.filter((r) => r.op === "turns").length, ledger_requests: st.reqs.filter((r) => r.op === "ledger").length, older: older(st).map((r) => r.limit) };
  console.log(`BENCH side ${JSON.stringify(out)}`);
}, 900000);
