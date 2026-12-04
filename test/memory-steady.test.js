// bun test: a pane that is used and not fed keeps what it holds. A reader who searches, opens
// and closes turns, scrolls, re-wraps and steps through a session that does not change must
// leave the pane holding exactly what it held before: a map keyed by turn that is never
// pruned, a memo that only grows or a list of old row arrays would show here as a pane that
// holds more after every round, and over a day of use that is the window's memory. Counted as
// every string, object, array, map and set the pane's own fields reach (census), on the render
// harness with a made-up session. A pane that closes keeps nothing at all.
import { test, expect } from "bun:test";
import { H, scripted, setup } from "./render-harness.js";

setup();

const ts = (i) => new Date(Date.UTC(2026, 10, 1, 9) + i * 60000).toISOString();
const turnOf = (i) => [
  { k: "p", o: "human", ts: ts(i), t: `prompt ${i + 1} about the cart page` },
  { k: "u", n: "Bash", id: `toolu_${i}`, ts: ts(i) },
  { k: "u", n: "Read", id: `toolu_r${i}`, ts: ts(i) },
  { k: "t", ts: ts(i), t: `reply ${i + 1}\n\n\`\`\`js\nconst a = ${i};\n\`\`\`\n\nSee ACME-${i}.\n\na | b\n---|---\n1 | 2\n` },
  { k: "d", ts: ts(i), ms: 1000 },
];

// What each field of the pane reaches, in values: a string, an object, an array, a map, a set
// or a function is one, and a typed array one for every eight of its numbers. A value two
// fields share is counted for the first, the sessions first.
function census(v) {
  const seen = new Set();
  const walk = (x) => {
    let n = 0;
    const stack = [x];
    while (stack.length) {
      const o = stack.pop();
      if (o === null) continue;
      const t = typeof o;
      if (t === "string") { n++; continue; }
      if ((t !== "object" && t !== "function") || seen.has(o)) continue;
      seen.add(o);
      n++;
      if (o instanceof Map) for (const [k, val] of o) stack.push(k, val);
      else if (o instanceof Set) for (const k of o) stack.push(k);
      else if (ArrayBuffer.isView(o)) n += o.length / 8;
      else if (t === "object") for (const k of Object.keys(o)) stack.push(o[k]);
    }
    return n;
  };
  const out = {};
  for (const k of ["sessions", ...Object.keys(v).filter((k) => k !== "sessions")]) out[k] = walk(v[k]);
  return out;
}
const grown = (a, b) => Object.keys(b).filter((k) => b[k] > (a[k] ?? 0)).map((k) => `${k}: ${a[k] ?? 0} -> ${b[k]}`);

async function usedPane() {
  const ev = [];
  for (let i = 0; i < 120; i++) ev.push(...turnOf(i));
  const { v, cx, s } = await scripted(ev);
  v.debug = false;
  v.width = 900;
  v.listH = 600;
  // Frames until the rows are built and shaped, with the timers a frame asks for run between.
  const frames = () => { for (let k = 0; k < 40; k++) { v.render(cx); cx.flush(400); if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0)) break; } };
  // Herdr's list draws 30 rows from a: the end of the list by default.
  const win = (a) => { H.listWindow = (n) => ({ start: Math.max(0, Math.min(n - 30, a)), end: Math.max(0, Math.min(n, a + 30)) }); };
  // One round of a reader's use. Every round does the same over the same 20 turns, so the
  // second pass over them finds everything a first pass makes.
  const round = (i) => {
    const keys = v.turnKeys(v.rows());
    const k = keys[keys.length - 2 - (i % 20)];
    v.setQuery(i % 2 ? "cart" : `prompt ${i % 20}`, cx); frames();
    v.setQuery("", cx); frames();
    v.toggle(k, cx); cx.flush(400); frames();
    v.toggle(k, cx); cx.flush(400); frames();
    win((i % 20) * 11); frames();
    win(1e9); frames();
    if (i % 10 === 0) { v.width = 700 + (i % 20) * 10; v.paneW = v.width - 2; frames(); }
    for (const c of ["timeline", "next", "prev", "latest", "first", "open", "open"]) { v.command(c, cx); frames(); }
    // What the harness itself keeps of a pane's timers and tasks is not the pane's.
    cx.pending = [];
    H.log = [];
  };
  win(1e9);
  frames();
  return { v, cx, s, round };
}

test("a pane used for 120 rounds on a session that does not change holds what it held after the first 40", async () => {
  const { v, s, round } = await usedPane();
  for (let i = 0; i < 40; i++) round(i);
  const before = census(v);
  for (let i = 40; i < 120; i++) round(i);
  const after = census(v);
  expect(s.turns.length).toBe(120);
  expect(grown(before, after)).toEqual([]);
}, 120000);

test("a pane that closes keeps no field, and its session no turn", async () => {
  const { v, s, round } = await usedPane();
  for (let i = 0; i < 5; i++) round(i);
  v.forget();
  expect(Object.keys(v)).toEqual(["forgotten"]);
  expect(s.turns?.length ?? 0).toBe(0);
});
