// What an open pane costs while nothing is drawn by hand, counted with no Herdr window: the
// render harness, with a clock and timers of its own. idleRun() opens one pane on a synthetic
// session, moves the clock on by `seconds`, runs every timer the pane asked for at its due time
// (cx.timer.every and cx.timer.after, each with a handle that cancels, as Herdr gives), draws a
// frame 16 ms after a draw is asked for, and answers the counts. With `append`, one turn is
// written to the session each second while its terminal says "working", and the pane is told
// as Herdr's folder watch tells it. Used by test/idle-cost.test.js; THREADS_IDLE_BENCH=1 prints
// the table.
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { paneWith, fixture, H, app, hostReads } from "./render-harness.js";

const FRAME_MS = 16;
const tick = () => new Promise((r) => setImmediate(r));
let n = 0;
function copyOf(src) {
  const dir = join(app, `idle-${++n}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "s.jsonl");
  copyFileSync(src, file);
  return file;
}
// One more turn's lines for the transcript, with ids no earlier turn has.
function turnLines(k) {
  const tag = String(100000 + k).slice(-6);
  return readFileSync(fixture("--only", "1"), "utf8").split("\n").filter(Boolean).map((l) => l.replaceAll("00000000-0000-4000-9000-000000", `00000000-0000-4000-9000-${tag}`));
}

// The harness's cx with timers that run by clock.t. every() and after() answer a handle
// (cancel, is_done). fires counts each callback run, by its period.
function timed(cx, clock, fires) {
  const q = [];
  const add = (ms, fn, rep) => {
    const t = { at: clock.t + ms, ms, fn, rep, done: false };
    q.push(t);
    return { cancel() { t.done = true; }, is_done: () => t.done };
  };
  cx.timer = { after: (ms, fn) => add(ms, fn, false), every: (ms, fn) => add(ms, fn, true) };
  cx.runDue = () => {
    for (;;) {
      const due = q.filter((t) => !t.done && t.at <= clock.t).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      if (due.rep) due.at = Math.max(due.at + due.ms, clock.t + 1); else due.done = true;
      const k = due.rep ? `every ${due.ms} ms` : "one-shot";
      fires[k] = (fires[k] ?? 0) + 1;
      due.fn(cx);
    }
    for (let i = q.length - 1; i >= 0; i--) if (q[i].done) q.splice(i, 1);
  };
  cx.nextDue = () => q.reduce((m, t) => (t.done ? m : Math.min(m, t.at)), Infinity);
  cx.live = () => q.filter((t) => !t.done && t.rep).map((t) => t.ms).sort((a, b) => a - b);
}

// at: [[ms, fn]], each fn(v, cx) run once the counted time is ms old. askedAt: when each draw
// was asked for, in ms of the counted time.
export async function idleRun({ seconds = 60, append = false, turns = 8, handles = true, at = [] } = {}) {
  const realDate = Date.now;
  const realPerf = performance.now;
  const clock = { t: realDate.call(Date) };
  const fires = {};
  const out = { fires, askedAt: [], asked: 0, drawn: 0, execs: 0, calls: 0, elements: 0, host: 0, turns: 0, live: [] };
  const file = copyOf(fixture("--only", String(turns)));
  const { v, cx } = await paneWith(file, (cx) => {
    timed(cx, clock, fires);
    // A Herdr whose timers give no handle: every() answers nothing, as the older harness does.
    if (!handles) { const { every } = cx.timer; cx.timer.every = (ms, fn) => { every(ms, fn); }; }
  });
  let want = false;
  let frameAt = Infinity;
  let t0 = 0;
  const todo = at.map(([ms, fn]) => ({ ms, fn })).sort((a, b) => a.ms - b.ms);
  cx.notifyHook = () => { out.asked++; if (t0) out.askedAt.push(clock.t - t0); if (!want) { want = true; frameAt = clock.t + FRAME_MS; } };
  const quiet = async () => { for (let i = 0; i < 2000 && (v.reading || v.resolving); i++) await tick(); await tick(); };
  Date.now = () => clock.t;
  performance.now = () => clock.t;
  try {
    // The opening's own draws and timers end before the count starts.
    const step = async (until, counting) => {
      let nextTurn = append && counting ? clock.t + 1000 : Infinity;
      while (clock.t < until) {
        const ev = counting && todo.length ? t0 + todo[0].ms : Infinity;
        clock.t = Math.min(until, cx.nextDue(), frameAt, nextTurn, ev);
        if (clock.t >= ev) todo.shift().fn(v, cx);
        if (clock.t >= nextTurn) {
          nextTurn += 1000;
          out.turns++;
          appendFileSync(file, `${turnLines(out.turns).join("\n")}\n`);
          v.fileWritten(cx);
        }
        cx.runDue();
        if (want && clock.t >= frameAt) { want = false; frameAt = Infinity; v.render(cx); if (counting) out.drawn++; }
        await quiet();
      }
    };
    cx.notify();
    await step(clock.t + 15000, false);
    for (const k of Object.keys(fires)) delete fires[k];
    out.asked = 0;
    t0 = clock.t;
    if (append) H.state.terminals[0].status = "working";
    H.marks = [];
    H.calls = 0;
    const log0 = H.log.length;
    const host0 = hostReads.panes + hostReads.terminals + hostReads.settings;
    await step(clock.t + seconds * 1000, true);
    out.execs = H.marks.filter((m) => m[0] === "out").length;
    out.calls = H.log.length - log0;
    out.elements = H.calls;
    out.host = hostReads.panes + hostReads.terminals + hostReads.settings - host0;
    out.live = cx.live();
    out.v = v;
    out.shown = v.current().turns.length;
    H.marks = null;
  } finally {
    Date.now = realDate;
    performance.now = realPerf;
  }
  out.timerFires = Object.values(fires).reduce((a, b) => a + b, 0);
  return out;
}

export function table(rows) {
  const cols = ["timer fires", "draws asked", "draws done", "script runs", "host calls", "host reads", "element calls"];
  const line = (name, r) => `| ${name} | ${[r.timerFires, r.asked, r.drawn, r.execs, r.calls, r.host, r.elements].join(" | ")} |`;
  return [`| one pane, 60 s | ${cols.join(" | ")} |`, `|---|${cols.map(() => "---:").join("|")}|`, ...rows.map(([name, r]) => line(name, r))].join("\n");
}
