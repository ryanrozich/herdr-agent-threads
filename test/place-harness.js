// For the tests of a place kept over an update of the mod (place.js, placeside.js): the mod evaluated again
// beside the old build, as Herdr does it, and panes of each build on made-up sessions read by a session server.
import { expect } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, draw, localMachine, makeCx, modDir, unsliced, H } from "./render-harness.js";
import { session } from "./endwin-harness.js";
import { sleep, stopServers } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";

let shown = [];
export async function cleanup() {
  for (const p of shown) { try { p.v.close(); } catch { /* emptied already */ } }
  shown = [];
  windowState().places?.clear();
  try { windowState().ws?.close(); } catch { /* none */ }
  await stopServers();
}

export let endwin = null;
// The mod evaluated again. The timers of the copies shown until now run no more.
export async function build() {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-build-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  const { default: Build } = await import(join(dir, "main.js"));
  // What a build knows of a session is its own module's.
  endwin = await import(join(dir, "endwin.js"));
  stop();
  return Build;
}
export function stop() {
  for (const p of shown) { p.over = true; p.cx.sleepHook = () => new Promise(() => {}); }
  shown = [];
}
export function chat(Build, terminal = "t4", props = {}) {
  const v = unsliced(new Build());
  const cx = makeCx();
  cx.bind_keys = (list) => list.length;
  cx.timer.after = (ms, fn) => { cx.timers.push({ ms, fn, at: Date.now() + ms }); };
  const p = { v, cx, beatAt: Date.now(), over: false };
  const { every } = cx.timer;
  cx.timer.every = (ms, fn) => { every(ms, fn); return { is_done: () => p.over, cancel() {} }; };
  shown.push(p);
  // serverLocal: known before the first read, which else reads the whole file here.
  Object.assign(v, { width: 700, paneW: 700, serverLocal: true, wsBackoff: [20, 40, 80, 160, 320, 640] });
  const was = H.state.props;
  H.state.props = { ...was, terminal, ...props };
  v.init(H.state.props, cx);
  H.state.props = was;
  return p;
}
export async function until(f, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const at = Date.now();
    for (const p of shown) {
      const due = p.cx.timers.filter((t) => t.ms <= 6000 && t.at <= at);
      p.cx.timers = p.cx.timers.filter((t) => !due.includes(t));
      for (const t of due) t.fn(p.cx);
      if (at - p.beatAt >= 1000) { p.beatAt = at; for (const e of p.cx.everies) if (e.ms === 1000) e.fn(p.cx); }
      draw(p.v, p.cx);
    }
    if (f()) return true;
  }
  return false;
}
export function world(transcript) {
  localMachine();
  // Its session server holds a window of a long session, as another machine's does.
  H.recordFiles[join(app, "data/agent-threads/settings.json")] = '{"serverLocal": true}\n';
  H.state = {
    terminals: ["t4", "t5"].map((address) => ({ address, status: "idle", name: "claude" })),
    panes: [{ pane: "a0", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { transcript, debug: true },
    shared: { "threads.byTerminal": { t4: { pane: "p0" } } },
  };
}
export const loaded = (p) => p.v.current()?.loaded && p.v.current().turns.length > 0 && !p.v.openActive();
// The number the pane shows for a turn. Each build counts the turns it does not hold for itself.
export const shownNo = (p, turn) => (turn ? Number(String(p.v.no(turn)).replace(/,/g, "")) : null);
export const oldest = (p) => shownNo(p, p.v.current().turns[0]);
export const turnAt = (p, key) => shownNo(p, p.v.findTurn(key));
export const place = (p) => ({ turn: turnAt(p, p.v.sel), follow: Boolean(p.v.follow) });
export async function open(Build, terminal) { const p = chat(Build, terminal); expect(await until(() => loaded(p))).toBe(true); return p; }
// Its reader chose the turn so many before the newest, and has its head at the top.
export function choose(p, back) {
  const s = p.v.current();
  const key = `${p.v.sessions.indexOf(s)}:${s.turns.length - back}`;
  p.v.readerMoved();
  Object.assign(p.v, { sel: key, follow: false, toBottom: false, topKey: key });
  p.v.open.add(key);
  return key;
}

// A build whose Chats ask for no page before until go().
let holding = false;
export function held(Build) {
  holding = true;
  const { olderCheck } = Build.prototype;
  Build.prototype.olderCheck = function (cx) { return holding ? undefined : olderCheck.call(this, cx); };
  return Build;
}
export const go = () => { holding = false; };

// A session of 180 turns, 50 held; its reader loaded back to turn 60, chose it and opened it.
export async function farBack() {
  world(session(180));
  const was = await open(await build());
  expect(oldest(was)).toBe(131);
  was.v.reachFor(was.v.current(), 60, was.cx);
  expect(await until(() => oldest(was) <= 60)).toBe(true);
  choose(was, 120);
  expect(place(was)).toEqual({ turn: 60, follow: false });
  return was;
}
