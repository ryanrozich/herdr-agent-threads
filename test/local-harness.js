// Shared by the tests of this computer's sessions read through its own session server by
// default (test/local-*.test.js): panes on made-up sessions in one window, the real server (the
// daemon, started as the mod starts it, in a home of the test's own: localMachine), and the
// harness's stand-in for gpui-kit's WebSocket.
import { join } from "node:path";
import { makeCx, unsliced, Threads, wsLog, app, H } from "./render-harness.js";
import { refBuild } from "./server-harness.js";
import { winOf } from "../mods/agent-threads/endwin.js";

export const SETTINGS = join(app, "data/agent-threads/settings.json");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(25); }
  return Boolean(f());
}
export const msg = (e) => { try { return JSON.parse(e.data); } catch { return {}; } };
export const written = (op) => wsLog.filter((e) => e.kind === "write" && msg(e).op === op).map(msg);
export const turnsOf = (s) => (s?.turns ?? []).map((t) => [t.n, t.prompt, t.tools, t.after?.length ?? 0]);
// What the reader makes of the file now (test/server-harness.js refBuild), to hold a pane's
// turns against.
export const expected = (file, harness = "claude", opts = undefined) => turnsOf(refBuild(file, harness, opts));
// One whole Claude Code turn (a prompt, its reply, its end) with ids of its own, made up.
export function turnText(k) {
  const at = new Date(Date.UTC(2026, 10, 6, 11, k % 60, 0)).toISOString();
  const lines = [
    { type: "user", uuid: `ld-u-${k}`, timestamp: at, sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: `Price the cart line ${k}` } },
    { type: "assistant", uuid: `ld-a-${k}`, timestamp: at, sessionId: "s", message: { id: `ld-m-${k}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `Line ${k} costs 4.20.` }], usage: { input_tokens: 3, output_tokens: 9 } } },
    { type: "system", subtype: "turn_duration", durationMs: 900, uuid: `ld-d-${k}`, timestamp: at, sessionId: "s" },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}
// The settings file as it is on disk: an object, or null for no file.
export function settingsFile(obj) {
  if (obj == null) delete H.recordFiles[SETTINGS];
  else H.recordFiles[SETTINGS] = `${JSON.stringify(obj)}\n`;
}

let views = [];
// A pane on file, on a terminal of its own: the first one starts a window, each later one
// joins it. Its link reconnects on a short schedule. prep(v, cx) runs before the pane starts.
// Build: the pane's class, when the mod is evaluated anew.
export function localPane(file, prep = null, Build = Threads) {
  if (views.length === 0) H.state = { terminals: [], panes: [], props: {}, shared: {} };
  const k = H.state.terminals.length;
  const terminal = `t${k + 4}`;
  H.state.terminals.push({ address: terminal, status: "idle", name: "claude" });
  H.state.panes.push({ pane: `a${k}`, tab: "A", terminal, program: { key: "claude", name: "Claude Code" } }, { pane: `p${k}`, tab: "A", terminal: null, mod: "agent-threads" });
  const props = { terminal, transcript: file, debug: true };
  H.state.props = props;
  const v = unsliced(new Build());
  v.wsBackoff = [20, 40, 80, 160, 320, 640];
  const cx = makeCx();
  prep?.(v, cx);
  views.push(v);
  v.init(props, cx);
  return { v, cx };
}
// A window of its own for the panes that come next: the panes of the one before stay as they
// are (their sessions can still be held against the next ones), and are closed by cleanup.
export function newWindow() {
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  delete globalThis.__agentThreadsWindow;
  H.state = { terminals: [], panes: [], props: {}, shared: {} };
}
// The servers this test started here: each is a terminal's program (the harness's hc run).
export const servers = () => [...(H.local?.terms?.values() ?? [])];
export async function stopServers() {
  for (const child of servers()) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 60 && H.local?.terms?.size; i++) await sleep(50);
}
// After each test: the panes first (a live one would ask the next test's server), the window's
// link, then the servers.
export async function cleanup() {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  await stopServers();
}
// Herdr refuses to start the server's terminal on this computer from here on.
export function refuseStart() { H.hcRunHook = (on) => (on == null ? { code: 1, stdout: "", stderr: "hc: refused\n" } : null); }

// The pane's read is over: its settings are in, its session read, nothing in flight.
export const settled = (v) => { const s = v.current(); return Boolean(v.prefsLoaded && s?.loaded && !v.reading && !v.resolving && !winOf(s).out); };
// Read through the server and following it: read to the newest turn's number, and subscribed.
export const onServer = (v) => { const s = v.current(); return settled(v) && s.srv === true && !s.endTail && v.wsSubbed === s; };
// Read with the pane's own reader.
export const onReader = (v) => settled(v) && !v.current().srv;
// The calls this computer's session server took (hello, the scripts' write, core/rpc.sh), as the
// harness logs them: each one's last field ("same" for the look at the scripts in place,
// once for each evaluation of the mod, "remote.sh" for hello, "sh" for the write, else the
// request's line).
export const serverCalls = () => H.log.filter((e) => e[0] === "exec-local").map((e) => e[3]);
export const hellos = () => serverCalls().filter((x) => x === "remote.sh").length;
