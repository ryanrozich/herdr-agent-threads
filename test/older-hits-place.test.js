// bun test: the place of a reader on a search's older match, which is held apart from the newest turns and
// has 0 or less in its key (core/held.js), over an update of the mod and a dock move (place.js).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, setup, draw, localMachine, makeCx, modDir, unsliced, H } from "./render-harness.js";
import { session } from "./endwin-harness.js";
import { sleep, stopServers } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { windowState } from "../mods/agent-threads/budget.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
let shown = [];
afterEach(async () => {
  for (const p of shown) { try { p.v.close(); } catch { /* emptied already */ } }
  shown = [];
  windowState().places?.clear();
  try { windowState().ws?.close(); } catch { /* none */ }
  await stopServers();
});

// The mod evaluated again, as Herdr does at an update. The copies shown until now run no more.
async function build() {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-build-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  const { default: Build } = await import(join(dir, "main.js"));
  for (const p of shown) { p.over = true; p.cx.sleepHook = () => new Promise(() => {}); }
  shown = [];
  return Build;
}
function chat(Build) {
  const v = unsliced(new Build());
  const cx = makeCx();
  cx.bind_keys = (list) => list.length;
  cx.timer.after = (ms, fn) => { cx.timers.push({ ms, fn, at: Date.now() + ms }); };
  const p = { v, cx, beatAt: Date.now(), over: false };
  const { every } = cx.timer;
  cx.timer.every = (ms, fn) => { every(ms, fn); return { is_done: () => p.over, cancel() {} }; };
  shown.push(p);
  Object.assign(v, { width: 700, paneW: 700, serverLocal: true, wsBackoff: [20, 40, 80, 160, 320, 640] });
  H.state.props = { ...H.state.props, terminal: "t4" };
  v.init(H.state.props, cx);
  return p;
}
async function until(f, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const at = Date.now();
    for (const p of shown) {
      const due = p.cx.timers.filter((t) => t.ms <= 6000 && t.at <= at);
      p.cx.timers = p.cx.timers.filter((t) => !due.includes(t));
      for (const t of due) t.fn(p.cx);
      if (at - p.beatAt >= 1000) { p.beatAt = at; for (const e of p.cx.everies) if (e.ms === 1000) e.fn(p.cx); }
      draw(p.v, p.cx);
      p.v.olderCheck(p.cx);
    }
    if (f()) return true;
  }
  return false;
}
const no = (p) => { const t = p.v.findTurn(p.v.sel); return t ? Number(String(p.v.no(t)).replace(/,/g, "")) : null; };
const loaded = (p) => p.v.current()?.loaded && p.v.current().turns.length > 0 && !p.v.openActive();

// A Chat of 180 turns, its search on the match in turn 60, which is listed alone.
async function onOlder() {
  localMachine();
  H.recordFiles[join(app, "data/agent-threads/settings.json")] = '{"serverLocal": true}\n';
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { transcript: session(180, { reply: (k) => (k === 60 || k === 170 ? `a quokka ${k}` : `reply ${k}`) }), debug: true },
    shared: { "threads.byTerminal": { t4: { pane: "p0" } } },
  };
  const p = chat(await build());
  expect(await until(() => loaded(p))).toBe(true);
  p.v.setQuery("quokka", p.cx);
  expect(await until(() => p.v.filterCount() === "1 of 2 · newest first" && no(p) === 170)).toBe(true);
  p.v.action("olderMatch", p.cx);
  expect(await until(() => no(p) === 60)).toBe(true);
  expect(p.v.sel).toBe("0:-70");
  return p;
}

test("over an update of the mod the reader is on that turn again", async () => {
  await onOlder();
  const now = chat(await build());
  expect(await until(() => loaded(now) && no(now) === 60)).toBe(true);
  expect(now.v.follow).toBe(false);
});

// The search does not come along, so the turn is loaded back to with those after it.
test("over a dock move the reader is on that turn again", async () => {
  const p = await onOlder();
  p.v.putKeep();
  p.over = true;
  p.v.close();
  shown = [];
  const now = chat(p.v.constructor);
  expect(await until(() => loaded(now) && no(now) === 60)).toBe(true);
  expect([now.v.follow, now.v.sel.includes("-")]).toEqual([false, false]);
});

test("the height that is kept can be such a turn's", async () => {
  const { v } = await onOlder();
  const { anchorOf } = await import("../mods/agent-threads/place.js");
  const { TOP_BAND } = await import("../mods/agent-threads/shared.js");
  Object.assign(v, { rowsMemo: [{ key: "0:-70" }], preArr: [0, 50], viewRange: [0, 1], listOff: -TOP_BAND, listH: 600 });
  expect(anchorOf(v)).toEqual({ key: "0:-70", y: TOP_BAND });
});
