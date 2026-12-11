// A measure, not a test of the suite (its name keeps it out of `bun test`): what the pane's own
// thread spends on a long made-up session read through the session server and held by its end.
//
//   BENCH_MB=40 bun test ./test/bench-window-cost.js
//
// back: a reader scrolls back page by page to the first turn. For each page it prints the turns
//   held after it and the milliseconds the draws took until the rows were built again.
// side: an Inspector opens beside the Chat. It prints the turns requests, and the milliseconds
//   both panes' draws took until the Inspector's list was whole.
//   BENCH_NO_LEDGER=1: the server lists no ledger op, as one from before it, so the Inspector
//   brings every turn. The two runs are the comparison.
// The times are this runtime's (a JIT); Herdr's interpreter is many times slower, so read them
// as shares of each other, not as what a person waits.
import { afterEach, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, draw, modDir } from "./render-harness.js";
import { feedOf } from "../mods/agent-threads/ledgerfeed.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { claudeOn, cleanup, endServer, idle, older, paneOn, place, secondPane, waitFor } from "./endwin-harness.js";

setup();
afterEach(cleanup);

const MB = Number(process.env.BENCH_MB) || 40;
function big() {
  const src = join(mkdtempSync(join(tmpdir(), "threads-benchwin-")), "big.jsonl");
  execFileSync("bun", [join(modDir, "../../test/make-big.js"), src, String(MB), "dense"], { stdio: "ignore" });
  return src;
}
const size = (v) => { v.width = 600; v.paneW = 628; v.rootH = 700; };
// Draws until the pane has nothing more to build, and gives the milliseconds the draws took.
function settle(v, cx) {
  let ms = 0;
  for (let i = 0; i < 400; i++) {
    const t = performance.now();
    draw(v, cx);
    ms += performance.now() - t;
    cx.flush();
    if (!v.rowJob && !v.ledgerJob && !v.findJob) break;
  }
  return ms;
}

test(`bench-back: a reader scrolls a ${MB} MB session back to its first turn`, async () => {
  const m = fakeMachine("m1");
  claudeOn(m, big());
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  size(v);
  const out = { mb: MB, load: Number(loadavg()[0].toFixed(2)), turns: s.turns.length + droppedOf(s), first_draw_ms: Math.round(settle(v, cx)), pages: [] };
  let total = 0;
  for (let i = 0; i < 400 && droppedOf(s) > 0; i++) {
    place(v, "0:1", "0:1");
    const t = performance.now();
    v.olderCheck(cx);
    await waitFor(() => idle(v), 20000);
    const land = performance.now() - t;
    const drawn = settle(v, cx);
    total += drawn;
    out.pages.push([s.turns.length, Math.round(land), Math.round(drawn)]);
  }
  out.requests = older(st).length;
  out.draw_ms_total = Math.round(total);
  out.pages = out.pages.filter((_, i, a) => i < 3 || i >= a.length - 3 || i % 8 === 0);
  console.log(`BENCH back ${JSON.stringify(out)}`);
}, 900000);

test(`bench-side: an Inspector opens beside a Chat on a ${MB} MB session`, async () => {
  const m = fakeMachine("m1");
  claudeOn(m, big());
  const st = endServer("m1", { noLedger: Boolean(process.env.BENCH_NO_LEDGER) });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  size(v);
  settle(v, cx);
  const t0 = performance.now();
  const side = await secondPane("m1/t4", "trajectory");
  size(side.v);
  let chat = 0;
  let insp = 0;
  const rows = () => side.v.ledger?.();
  for (let i = 0; i < 2000; i++) {
    v.olderCheck(cx);
    side.v.olderCheck(side.cx);
    await waitFor(() => idle(v) && !feedOf(s).out, 20000);
    chat += settle(v, cx);
    insp += settle(side.v, side.cx);
    const L = rows();
    // Every turn's rows are listed: the turns all held (a server with no ledger op), or the
    // rows of the ones not held come from the server.
    if (L && !L.partial && !L.feeding && (droppedOf(s) === 0 || L.rows.some((r) => r.old))) break;
  }
  const L = rows();
  const out = { mb: MB, load: Number(loadavg()[0].toFixed(2)), turns: s.turns.length, held_before: droppedOf(s), rows: L?.rows?.length ?? null, partial: Boolean(L?.partial), wall_ms: Math.round(performance.now() - t0), chat_draw_ms: Math.round(chat), inspector_draw_ms: Math.round(insp), turns_requests: st.reqs.filter((r) => r.op === "turns").length, ledger_requests: st.reqs.filter((r) => r.op === "ledger").length, older: older(st).map((r) => r.limit) };
  console.log(`BENCH side ${JSON.stringify(out)}`);
}, 900000);
