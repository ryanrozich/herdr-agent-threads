// bun test: a session of this computer read through its own session server over the WebSocket
// (the beta switch on) opens at its end and holds a window, as one on another machine does
// (test/endwin-pane.test.js): the newest page first, a turn written meanwhile pushed in under
// the next number, the page before over the same link, and two panes on one session keeping
// their places through it. The server is the real daemon (server/daemon.js), run in a home of
// the test's own (localMachine), and the WebSocket is the harness's stand-in.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { setup, paneWith, localMachine, wsLog, app, unsliced, makeCx, Threads, H } from "./render-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { winOf } from "../mods/agent-threads/endwin.js";
import { session, turnLines, prompts, range, note, numbers } from "./endwin-harness.js";

setup();

const SETTINGS = join(app, "data/agent-threads/settings.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(f, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(25); }
  return Boolean(f());
}

let views = [];
afterEach(async () => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  // The servers this test started here: each is a terminal's program (hcRun), ended by its pid.
  for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 40 && H.local?.terms?.size; i++) await sleep(50);
});

const msg = (e) => { try { return JSON.parse(e.data); } catch { return {}; } };
const written = (op) => wsLog.filter((e) => e.kind === "write" && msg(e).op === op).map(msg);
const switchOn = () => { H.recordFiles[SETTINGS] = `${JSON.stringify({ serverLocal: true })}\n`; };
async function localPane(file) {
  // The switch is known before the first read, as in a pane whose settings were read first: a
  // read that starts with the local reader has the session whole before the link is up.
  const { v, cx } = await paneWith(file, (_cx, v) => { v.wsBackoff = [20, 40, 80, 160, 320, 640]; v.serverLocal = true; }, 0);
  views.push(v);
  return { v, cx };
}
const idle = (v) => { const s = v.current(); return Boolean(v.prefsLoaded && s?.loaded && !v.reading && !v.resolving && !winOf(s).out); };
const onServer = (v) => idle(v) && v.current()?.srv === true && written("subscribe").length >= 1;
function place(v, top, sel = v.sel, follow = false) {
  Object.assign(v, { topKey: top, sel, follow, toBottom: false, scrollTo: null, bottomShown: follow });
}

test("a local session of 130 turns opens with its newest 50, takes a new turn by a push, and loads the page before over the link", async () => {
  localMachine();
  switchOn();
  const file = session(130);
  const { v, cx } = await localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  const s = v.current();
  expect(prompts(s)).toEqual(range(81, 130));
  expect(droppedOf(s)).toBe(80);
  expect(numbers(v).at(0)).toBe("81");
  expect(note(v)).toBe("Showing the newest 50 of 130 turns. Older turns load as you scroll up");
  const turns = () => written("turns");
  expect(turns().filter((r) => r.from === "end").length).toBe(1);
  expect(turns().filter((r) => r.from !== "end").every((r) => r.since != null)).toBe(true);
  // A turn written now comes by the server's push, under the next number.
  appendFileSync(file, turnLines(131, 131));
  expect(await waitFor(() => s.turns.length === 51 && idle(v))).toBe(true);
  expect(droppedOf(s)).toBe(80);
  expect(numbers(v).at(-1)).toBe("131");
  // The reader moves up: the page before, over the same link.
  place(v, "0:2", "0:3");
  v.olderCheck(cx);
  expect(await waitFor(() => s.turns.length === 101 && idle(v))).toBe(true);
  expect(prompts(s)).toEqual(range(31, 131));
  expect(droppedOf(s)).toBe(30);
  expect(v.sel).toBe("0:53");
  expect(turns().filter((r) => r.before != null)).toEqual([expect.objectContaining({ from: "end", before: 81, limit: 50 })]);
  // And the pushes go on: one more turn, one more number.
  appendFileSync(file, turnLines(132, 132));
  expect(await waitFor(() => s.turns.length === 102 && idle(v))).toBe(true);
  expect(numbers(v).at(-1)).toBe("132");
  expect(turns().every((r) => r.from === "end" || r.since != null)).toBe(true);
}, 90000);

test("two panes on one local session keep their own turns in place when one of them loads the page before", async () => {
  localMachine();
  switchOn();
  const file = session(130);
  const a = await localPane(file);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const s = a.v.current();
  // A second Chat on the same terminal, in the same window.
  const v2 = unsliced(new Threads());
  views.push(v2);
  v2.wsBackoff = [20, 40, 80, 160, 320, 640];
  v2.serverLocal = true;
  const cx2 = makeCx();
  v2.init({ ...H.state.props }, cx2);
  expect(await waitFor(() => idle(v2) && v2.current() === s)).toBe(true);
  expect(droppedOf(s)).toBe(80);
  place(a.v, "0:2", "0:3");
  place(v2, "0:40", "0:45");
  a.v.olderCheck(a.cx);
  expect(await waitFor(() => s.turns.length === 100 && idle(a.v))).toBe(true);
  expect(a.v.sel).toBe("0:53");
  expect(v2.sel).toBe("0:95");
  expect(v2.findTurn(v2.sel).prompt).toBe("prompt 125");
  expect(written("turns").filter((r) => r.before != null).length).toBe(1);
  // The second pane asks for nothing: its reader is far from the oldest turn held.
  place(v2, "0:90", "0:95");
  v2.olderCheck(cx2);
  await waitFor(() => idle(v2));
  expect(written("turns").filter((r) => r.before != null).length).toBe(1);
}, 90000);
