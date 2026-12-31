// bun test: nothing moves the Chat but its reader. A made-up session on another machine is read
// through the real session server while what a slow, unstable connection does to it comes in a
// random order, drawn from a fixed seed: the file's end first and the whole later, older pages
// late, failed or refused, the server replaced, turns written, a trim, a /clear, a new pane width,
// height or zoom, draws Herdr stops, measures that come late, rows built over many frames. In
// every layout a Chat that follows shows the end, and never an older end or no turn at all; a
// reader elsewhere has the row they look at where it was, to the px.
// SIM=1-200 runs those seeds in place of the few kept here, SIM_LOG=1 prints what a failed one did.
// On Herdr's list as simList stands in for it; what Herdr itself does is not seen here. The last
// tests are of the Inspector's list, while its older rows are on their way.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { sessionBytes, trim } from "../mods/agent-threads/budget.js";
import { LEDGER_ROW } from "../mods/agent-threads/ledger.js";
import { H, fakeMachine, openAt, frame as draw, probeFrame, setup, simList, stillAt } from "./render-harness.js";
import { ID2, claudeOn, cleanup, endServer, heldRead, paneOn, promptLine, replyLine, secondPane, session, sleep, turnLines, waitFor } from "./endwin-harness.js";

setup();
// Not a test of how fast a script reads: a busy machine must not have one killed here.
H.execLimit = 20;
const reset = () => { H.listWindow = null; H.drawBetweenAsks = false; H.herdrSettings = {}; cleanup(); };
afterEach(reset);

const STOP = Symbol("stop");
const rng = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const reply = (k) => {
  const p = Array.from({ length: 1 + ((k * 5) % 9) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(1 + ((k * 7 + i) % 11))}`);
  if (k % 6 === 0) p.splice(1, 0, `\`\`\`js\n${Array.from({ length: 3 + (k % 20) }, (_, i) => `const x${i} = ${i};`).join("\n")}\n\`\`\``);
  if (k % 7 === 0) p.push("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |", "- one\n- two\n- three");
  return p.join("\n\n");
};
const prompt = (k) => `prompt ${k}`;
const total = (f) => f.sizes.reduce((a, b) => a + b, 0);
// The rows of turns on screen in a layout: each one's top and bottom, in px from the top edge.
function onScreen(f) {
  const out = new Map();
  let y = -f.off;
  f.keys.forEach((k, i) => { if (y + f.sizes[i] > 0 && y < f.H && k.includes("<prompt")) out.set(k, [y, y + f.sizes[i]]); y += f.sizes[i]; });
  return out;
}
const newest = (f) => Math.max(0, ...f.keys.map((k) => Number(/<prompt (\d+)/.exec(k)?.[1] ?? 0)));

// What layout f did wrong after last, or null. cut: turns were let go since. wide: rows are being
// wrapped to a new width.
function wrong(last, f, { follow, cut, wide }) {
  const b = onScreen(f);
  const a = onScreen(last);
  if (!b.size) return cut || !a.size ? null : "no turn on screen";
  const room = Math.max(0, total(f) - f.H);
  if (follow) {
    if (Math.abs(room - f.off) > 1) return `${Math.round(room - f.off)} px off the end`;
    return newest(f) < newest(last) ? `back to turn ${newest(f)} from ${newest(last)}` : null;
  }
  if (!a.size) return null;
  const on = [...a.keys()];
  const h = (x, k) => x.sizes[x.keys.indexOf(k)];
  if (cut && !f.keys.includes(on[0])) return null; // the row at the top was let go
  if (wide) {
    // The top row stays by its top or by the share of its height above the edge, unless none of
    // it would be left on screen at its new height, or the list ends there.
    const [k, y, z] = [on[0], a.get(on[0])[0], b.get(on[0])?.[0]];
    if (z == null ? h(f, k) <= -y : Math.abs(z - y) <= 1 || Math.abs(Math.min(0, z) / h(f, k) - Math.min(0, y) / h(last, k)) * h(f, k) <= 2) return null;
    if (f.off < 1 || Math.abs(f.off - room) < 1.5) return null;
  }
  // The row the view shows most of, by its top: the first on screen, or the one under it.
  let c = a.get(on[0])[0] < 0 && a.get(on[0])[1] < Math.min(last.H / 2, f.H) && on[1] ? on[1] : on[0];
  if (!b.has(c) && on[1]) c = on[1];
  const [y, z] = a.get(c);
  // By its end (or the view's, if that was past it), where at its new height none of it would be
  // left on screen.
  if (b.has(c) && h(f, c) + y <= 0 && Math.abs(b.get(c)[1] - Math.min(z, f.H)) <= 1) return null;
  // The list ends, or starts, before the place: no scroll could reach it.
  const at = f.keys.indexOf(c);
  const need = f.sizes.slice(0, at).reduce((p, q) => p + q, 0) - y;
  if (at >= 0 && ((need > room && Math.abs(f.off - room) < 1.5) || (need < 0 && f.off < 1))) return null;
  if (!b.has(c)) return `${c} gone, ${[...b.keys()][0]} in its place`;
  const by = Math.round(b.get(c)[0] - y);
  return Math.abs(by) > 1 + (wide ? Math.abs(h(f, c) - h(last, c)) : 0) ? `${c} moved ${by} px` : null;
}

// Each layout with its rows named by their turns' prompts (older turns and a trim give every turn
// a new number), and what the pane had then.
function named(v, sim) {
  const push = sim.frames.push.bind(sim.frames);
  sim.frames.push = (f) => push({ ...f, H: v.listH, follow: v.follow, keys: f.keys.map((k, i) => { const t = v.rowsMemo[i]?.turn; return t ? String(k).replace(/(^|:)\d+:\d+(?=:|$)/, `$1<${t.prompt || "prompt cut"}>`) : String(k); }) });
}
// A measure near what the text needs: the pane's own estimate, up to a third off, the same for
// one turn's part at one width. late(): whether this one does not come.
function nearMeasures(v, late = () => false) {
  const probed = v.probed;
  v.probed = function (key, sig, size, cx) {
    if (late()) return;
    const r = this.baseRows?.[this.baseIndex?.get(key.replace(/^(cmd|wyou):/, ""))];
    const part = r && (key.startsWith("cmd:") ? this.cmdFor(r) : key.startsWith("wyou:") ? this.workYou(r) : r);
    let height = size.height;
    if (part) {
      let x = this.width | 0;
      for (const c of `${r.turn?.prompt}|${key.replace(/\d+:\d+/, "")}`) x = (x * 31 + c.charCodeAt(0)) % 1009;
      height = Math.max(20, this.estimate(part) * (0.75 + (0.6 * x) / 1009)) * this.zoom();
    }
    probed.call(this, key, sig, { width: size.width, height }, cx);
  };
}

const OPS = (process.env.SIM_OPS ?? "write,partial,release,gate,fail,replace,trim,width,height,zoom,stop,refuse,wheel,late,clear,nothing").split(",");
// One run, to its first fault. mode: "follow", "up" (scrolled up, and wheeling now and then) or
// "click" (a message clicked, at the end).
async function run(seed, mode, log) {
  const R = rng(seed);
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const pick = (a) => a[int(0, a.length - 1)];
  const n = int(60, 400);
  const held = R() < 0.6 ? heldRead() : null;
  const st = { opts: held?.opts };
  const m = fakeMachine("m1");
  let file = claudeOn(m, session(n, { reply, prompt }));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4", (v) => v.current()?.turns.length > 0);
  // A machine too busy to open the session in time says nothing of the Chat.
  expect(v.current()?.turns.length, `seed ${seed}: the session opened`).toBeGreaterThan(0);
  Object.assign(v, { olderWait: [5, 5, 5], debug: false, listH: 600 });
  if (R() < 0.5) { const ms = pick([0, 0.5, 2]); v.buildMax = () => ms; v.shapeMax = () => (v.light ? -1 : ms); }
  H.drawBetweenAsks = R() < 0.6;
  const sim = simList(v);
  if (R() < 0.5) Object.assign(v.scroll, { offset: () => ({ y: sim.off }), viewport_size: () => ({ height: v.listH }), content_size: () => ({ height: sim.content() }) });
  named(v, sim);
  let late = 0;
  nearMeasures(v, () => R() < late);
  const frame = () => { const from = sim.frames.length; probeFrame(v, cx); return sim.frames.slice(from); };
  stillAt(v, 650);
  for (let i = 0; i < 400; i++) {
    frame();
    if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0) && v.probeLeft === 0 && (!v.opening || v.opening.done)) break;
    if (i % 20 === 0) await sleep(1);
  }
  if (mode === "click") { v.sel = v.turnKeys(v.allRows()).at(-1); v.follow = false; }
  if (mode === "up") sim.wheel(int(30, 3000));
  for (let i = 0; i < 3; i++) frame();

  let last = sim.last();
  let next = n + 1;
  let [open, shut, input, wide, cut, cleared, over] = [0, null, false, false, false, false, false];
  // A session read again from its start (the server refused its pages, the file is another one)
  // starts its list over: not judged until it is whole again.
  const restart = v.restart;
  v.restart = function (...a) { over = true; return restart.apply(this, a); };
  const line = () => { appendFileSync(file, `${replyLine(open, reply(open))}\n`); open = 0; };
  const act = {
    write() { if (open) line(); const c = int(1, 4); appendFileSync(file, turnLines(next, next + c - 1, { reply, prompt })); next += c; v.read(cx); },
    partial() {
      if (open) line();
      else { open = next++; appendFileSync(file, `${promptLine(open, prompt(open))}\n`); }
      H.state.terminals[0].status = open ? "working" : "idle";
      v.read(cx);
    },
    release() { held?.release(); v.read(cx); },
    gate() { if (shut) { shut(); shut = null; st.gate = null; } else st.gate = new Promise((r) => { shut = r; }); },
    fail() { st[pick(["failOlder", "later"])] = int(1, 4); },
    replace() { if (held && R() < 0.5) held.hold(); st.replace(); v.read(cx); },
    refuse() { if (R() < 0.3) st.refuse = !st.refuse; },
    trim() { const s = v.current(); const k = s.turns.length > 3 ? trim(s, sessionBytes(s, 1) * (0.5 + R() * 0.45), 1) : 0; if (k) { v.trimmedAll(s, k); cut = true; } },
    width() { stillAt(v, pick([420, 520, 650, 800, 1100])); wide = true; },
    // As the list's own size callback does.
    height() { const h = int(300, 900); if (h < v.listH && v.follow && !v.scrollTo) v.toBottom = true; v.listH = h; },
    zoom() { H.herdrSettings = { zoom: pick([0.9, 1, 1.25]) }; },
    stop() {
      const f = pick(["rows", "probeDue", "noteStay", "stayPut", "stickCheck", "item", "header"]);
      const own = Object.hasOwn(v, f);
      const real = v[f];
      let at = int(0, 3);
      v[f] = function (...a) { if (at-- === 0) throw STOP; return real.apply(this, a); };
      try { v.render(cx); } catch (e) { if (e !== STOP) throw e; v.renderOpen = true; }
      if (own) v[f] = real; else delete v[f];
    },
    wheel() { if (mode === "up") { sim.wheel(pick([-1, 1]) * int(20, 500)); input = true; } },
    late() { late = late ? 0 : 0.4; },
    clear() {
      if (cleared || R() > 0.2) return;
      cleared = true;
      held?.release();
      file = claudeOn(m, session(int(1, 80), { reply, prompt: (k) => prompt(1000 + k), id: ID2 }), ID2);
      [next, open] = [1100, 0];
      v.lookSoon(cx);
    },
    nothing() {},
  };
  const frames = (k, op) => {
    for (let i = 0; i < k; i++) {
      for (const f of frame()) {
        const why = input || over || (mode !== "follow" && f.follow) ? null : wrong(last, f, { follow: mode === "follow", cut, wide });
        if (cut && !f.keys.includes([...onScreen(last).keys()][0])) cut = false;
        [last, input] = [f, false];
        if (why) return `${op}: ${why}`;
      }
      const built = !v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0);
      if (wide && built && !v.anchorDue && !v.anchor) wide = false;
      if (over && built && v.current().loaded && newest(last) > 0) over = false;
    }
    return null;
  };
  try {
    for (let k = 0; k < 45; k++) {
      const op = pick(OPS);
      log.push(op);
      act[op]();
      let why = R() < 0.5 ? frames(int(1, 3), op) : null;
      if (why) return why;
      if (R() < 0.7) await sleep(pick([0, 1, 5, 20]));
      why = frames(int(1, 6), op);
      // Back at the end by their own wheel, or on the newer session: a reader who follows.
      if (why || (mode !== "follow" && v.follow)) return why;
    }
    shut?.();
    held?.release();
    st.refuse = false;
    for (let i = 0; i < 60; i++) { const why = frames(1, "after"); if (why) return why; await sleep(1); }
    return null;
  } finally { shut?.(); held?.release(); }
}

for (const [mode, seeds] of [["follow", [2, 4]], ["up", [5, 6, 9, 10]], ["click", [5, 10, 17]]]) test(`whatever comes in, in whatever order, moves nothing: ${mode}`, async () => {
  const [a, z] = process.env.SIM?.split("-").map(Number) ?? [];
  const bad = [];
  for (const seed of a ? Array.from({ length: z - a + 1 }, (_, i) => a + i) : seeds) {
    const log = [];
    const why = await run(seed, mode, log);
    if (why) { bad.push(`seed ${seed}: ${why}`); if (process.env.SIM_LOG) console.log(`${mode} ${seed}: ${log.join(" ")}\n  ${why}`); }
    reset();
  }
  expect(bad).toEqual([]);
}, 600000);

// A pane on a long session with only its file's tail read, at its end, rows built bit by bit.
async function tailPane() {
  const held = heldRead();
  claudeOn(fakeMachine("m1"), session(400, { reply, prompt }));
  endServer("m1", { opts: held.opts });
  const { v, cx } = await paneOn("m1/t4", (v) => v.current()?.turns.length > 0);
  Object.assign(v, { debug: false, listH: 600 });
  const sim = simList(v);
  named(v, sim);
  nearMeasures(v);
  openAt(v, cx, sim, 650);
  v.buildMax = () => 0;
  expect(Boolean(v.current().endTail)).toBe(true);
  return { v, cx, sim, held };
}
const settled = ({ v, cx }, done = () => true) => waitFor(() => { probeFrame(v, cx); return done() && !v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0) && v.probeLeft === 0 && !v.anchor && !v.anchorDue; }, 30000);

test("the Chat keeps its turns on screen while the whole session takes the place of its end", async () => {
  const c = await tailPane();
  const from = c.sim.frames.length;
  c.held.release();
  expect(await settled(c, () => !c.v.current().endTail)).toBe(true);
  expect(c.sim.frames.slice(from).filter((f) => !onScreen(f).size).length).toBe(0);
}, 60000);

test("a new width moves the row a reader looks at once, not again when the rows above it are measured", async () => {
  const c = await tailPane();
  c.sim.wheel(1500);
  for (let i = 0; i < 4; i++) probeFrame(c.v, c.cx);
  stillAt(c.v, 1000);
  await waitFor(() => { probeFrame(c.v, c.cx); return Boolean(c.v.anchor); });
  const from = c.sim.frames.length;
  expect(await settled(c)).toBe(true);
  for (let i = 0; i < 3; i++) probeFrame(c.v, c.cx);
  const all = c.sim.frames.slice(from - 1);
  expect(all.slice(1).map((f, i) => wrong(all[i], f, { wide: true })).filter(Boolean)).toEqual([]);
}, 60000);

// The Inspector's list, its place in px from the top as Herdr's is: the row at the top of each
// layout, by its turn's prompt, and the rows drawn.
async function inspector() {
  const VIEW = 20 * LEDGER_ROW;
  const held = heldRead();
  let open;
  const st = { opts: held.opts, ledgerGate: new Promise((r) => { open = r; }) };
  // Long replies: the whole file is more than its end, so its end comes first.
  claudeOn(fakeMachine("m1"), session(700, { prompt, reply: (k) => `reply ${k} ${"word ".repeat(200)}` }));
  endServer("m1", st);
  const loaded = (v) => v.current()?.turns.length > 0;
  await paneOn("m1/t4", loaded);
  const { v, cx } = await secondPane("m1/t4", "trajectory", loaded);
  Object.assign(v, { debug: false, tlistH: VIEW, width: 700, paneW: 700, buildMax: () => 0 });
  const L = { v, held, open: () => open(), off: 0, tops: [] };
  let ask = null;
  let calls = [];
  v.tscroll = { scroll_to_bottom() { ask = { j: Infinity, how: "near" }; }, scroll_to_item(j, how) { ask = { j, how }; } };
  H.listWindow = (n) => {
    const at = ask;
    ask = null;
    if (!n || !H.lastList.keys.length) { L.off = 0; return null; }
    if (at) {
      const y = Math.min(at.j, n - 1) * LEDGER_ROW;
      if (at.how === "center") L.off = y + LEDGER_ROW / 2 - VIEW / 2;
      else L.off = Math.min(y, Math.max(L.off, y + LEDGER_ROW - VIEW));
    }
    L.off = Math.max(0, Math.min(L.off, n * LEDGER_ROW - VIEW));
    const start = Math.floor(L.off / LEDGER_ROW);
    const rows = v.ledgerShown.shown;
    const end = Math.min(n, start + 22);
    L.tops.push({ n, waits: v.ledgerShown.partial, top: rows[start].turn?.prompt, newest: rows.slice(start, end).some((r) => r.turn?.prompt === "prompt 700") });
    return { start, end };
  };
  L.wheel = (px) => {
    L.off = Math.max(0, L.off + px);
    const i = calls.findIndex((c) => c[0] === "id" && c[1] === "th-traj-listbox");
    calls.slice(i + 1, i + 16).find((c) => c[0] === "on_scroll_wheel").at(-1)({ delta: { x: 0, y: -px } }, cx);
  };
  // One older turn's rows a draw (buildMax): the whole list takes about 700 draws, 16 s at best.
  L.until = (done) => waitFor(() => { v.olderCheck(cx); calls = draw(v, cx); cx.flush(120, 2); return done(); }, 60000);
  expect(await L.until(() => !v.ledgerJob && v.ledgerMemo && L.tops.at(-1)?.n === 60)).toBe(true);
  return L;
}
const whole = (L) => () => L.tops.at(-1).n >= 2100 && !L.tops.at(-1).waits;
// The rows of the held turns are built, and the older ones' are on their way.
const waiting = (L) => L.tops.filter((x) => x.waits && x.n > 60);

for (const moved of [false, true]) test(`the Inspector's list keeps ${moved ? "the row its reader scrolled to" : "the newest turn in view"} while the rows of older turns are on their way`, async () => {
  const L = await inspector();
  if (moved) { L.wheel(-L.off / 2); await L.until(() => true); }
  const { top } = L.tops.at(-1);
  L.tops.length = 0;
  L.held.release();
  expect(await L.until(() => L.v.current().turns.length === 50 && L.v.ledgerMemo && !L.v.ledgerJob)).toBe(true);
  L.open();
  expect(await L.until(whole(L))).toBe(true);
  expect(waiting(L).length).toBeGreaterThan(0);
  const good = (x) => (moved ? x.top === top : x.newest);
  expect([...waiting(L), L.tops.at(-1)].filter((x) => !good(x)).slice(0, 3)).toEqual([]);
}, 120000);
