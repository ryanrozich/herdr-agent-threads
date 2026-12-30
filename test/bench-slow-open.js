// A measure, not a test of the suite (its name keeps it out of `bun test`): what opening a long
// session on another machine costs over a slow link (test/slow-link.js), at the link's own speed:
// the first time ever (the scripts to put there, the server to start), in a new window, and for a
// second pane of the same window.
//
//   SLOW_LINK_REAL=1 BW=20000 bun test ./test/bench-slow-open.js
//
// BW is bytes a second each way (50000), RTT the round trip in ms (300), SIZE turns x calls (60x25),
// RUNS how many times (1). Each prints a BENCH line of JSON.
import { afterAll, test } from "bun:test";
import { setup } from "./render-harness.js";
import { machine, newWindow, open, session, slowLink, total, until } from "./slow-link.js";

setup();
const ends = [];
afterAll(async () => { for (const f of ends) await f(); });
const [turns, calls] = (process.env.SIZE ?? "60x25").split("x").map(Number);
for (let run = 0; run < Number(process.env.RUNS ?? 1); run++) test(`bench-slow-open ${run}`, async () => {
  const link = { rtt: Number(process.env.RTT ?? 300), bw: Number(process.env.BW ?? 50000) };
  const m = machine(session(turns, calls));
  ends.push(() => m.end());
  const L = await slowLink(link);
  for (const what of ["first ever", "new window", "same window"]) {
    if (what === "new window") newWindow();
    L.clear();
    const p = await open({ ms: 170000 });
    const at = L.calls.filter((c) => c.name !== "rpc follow");
    const row = { what, ...link, first_ms: p.first, held: p.v.current()?.turns.length ?? 0, calls: at.length, up: total(at, "up"), down: total(at, "down"), late: at.filter((c) => c.late).length };
    // What comes after, until the link has been quiet for 2 s.
    let n = -1;
    if (p.first != null) await until(() => { const q = L.calls.filter((c) => c.name !== "rpc follow"); const k = q.some((c) => c.ms == null) ? -1 : q.length; const same = k === n && k > 0; if (!same) { n = k; L.since = performance.now(); } return same && performance.now() - L.since > 2000; }, 60000);
    Object.assign(row, { then_held: p.v.current()?.turns.length ?? 0, all_calls: L.calls.length, all_down: total(L.calls, "down"), names: at.map((c) => c.name).join(", ") });
    console.log(`BENCH ${JSON.stringify(row)}`);
    p.close();
  }
}, 900000);
