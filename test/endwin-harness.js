// Shared by the tests of a session held by its end (test/endwin-*.test.js): a made-up Claude
// Code session of short turns, a fake machine that holds it, and the real session server
// (server/index.js createServer) in this process behind the harness's rpcHook, so a pane on
// that machine talks to the server's own code with no daemon and no exec. A test can make the
// stand-in refuse or fail a request, answer as an older revision, hold a page back, hold the
// server's read from the top (so only the file's tail is read), or replace the server with a
// new one (a new run id, nothing read), as after its idle exit.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCx, unsliced, Threads, H } from "./render-harness.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { failure } from "../mods/agent-threads/server/protocol.js";
import { slug } from "../mods/agent-threads/session.js";

export const ID = "00000000-0000-4000-8000-000000000009";
export const CWD = "/w/shop";
export const PID = 99999997;

const pad = (i) => String(i).padStart(12, "0");
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
export const promptLine = (i, text) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(2 * i), type: "user", message: { role: "user", content: text }, uuid: `00000000-0000-4000-9000-${pad(2 * i)}` });
export const replyLine = (i, text) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(2 * i + 1), type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${pad(2 * i + 1)}` });
// The lines of turns a to b: "prompt k" answered "reply k", or what prompt(k) and reply(k) give.
export function turnLines(a, b, { prompt = (k) => `prompt ${k}`, reply = (k) => `reply ${k}` } = {}) {
  const lines = [];
  for (let k = a; k <= b; k++) lines.push(promptLine(k, prompt(k)), replyLine(k, reply(k)));
  return `${lines.join("\n")}\n`;
}
// A made-up Claude Code session of n short turns, as a file of its own.
export function session(n, texts = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-endwin-")), `${ID}.jsonl`);
  writeFileSync(file, turnLines(1, n, texts));
  return file;
}
// The session on fake machine m, with the record of the claude that runs it: the path the pane
// and the server read it by.
export function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}

// A stand-in sh for the server's PATH that holds the read from the top (offset 0) while the hold
// file is there, with the tail at 64 KiB: the server then has only the file's last 32 KiB.
const SPAN = 32 * 1024;
const SHIM = `#!/bin/sh
if [ "$3" = "0" ]; then
  while [ -e "$SPAWN_HOLD" ]; do sleep 0.05; done
fi
exec /bin/sh "$@"
`;
export function heldRead() {
  const dir = mkdtempSync(join(tmpdir(), "threads-endwin-held-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "sh"), SHIM);
  chmodSync(join(dir, "bin", "sh"), 0o755);
  const hold = join(dir, "hold");
  writeFileSync(hold, "");
  return { opts: { tailMin: 2 * SPAN, tailSpan: SPAN, env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, SPAWN_HOLD: hold } }, release: () => rmSync(hold, { force: true }) };
}

const made = [];
let views = [];
// The real server for machine `on`. st: rev (hello gives turns as this revision), refuse (every
// request from the end is refused), later (that many first pages answer timeout), failOlder
// (that many pages before a number answer an error), gate (a promise a page before a number
// waits on), opts (createServer's own). st.reqs is every request, st.replace() ends the server
// and starts another.
export function endServer(on, st = {}) {
  st.reqs = [];
  st.runs = 0;
  const make = () => createServer({ hash: "endwin-test", gen: `endwin-${++st.runs}`, ...(st.opts ?? {}) });
  st.srv = make();
  st.replace = () => { st.srv.close(); st.srv = make(); };
  made.push(st);
  H.rpcHook = async (where, req) => {
    if (where !== on) return null;
    st.reqs.push(req);
    const end = req.op === "turns" && req.from === "end";
    if (end && st.refuse) return failure(req.id, "bad_request", "from is not a field of turns here");
    if (end && req.before == null && st.later > 0) { st.later--; return failure(req.id, "timeout", "a made-up timeout"); }
    if (end && req.before != null && st.failOlder > 0) { st.failOlder--; return failure(req.id, "internal", "a made-up failure"); }
    if (end && req.before != null && st.gate) await st.gate;
    const line = await st.srv.handle(req);
    const r = line ? JSON.parse(line) : failure(req.id, "cancelled", "the request was ended");
    if (req.op === "hello" && r.ok) {
      r.ok.hash = req.hash;
      if (st.rev != null && r.ok.capabilities?.turns) r.ok.capabilities.turns.rev = st.rev;
    }
    return r;
  };
  return st;
}
// After each test: the panes first (a live one would ask the next test's server), then the servers.
export function cleanup() {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const st of made.splice(0)) { try { st.srv.close(); } catch { /* closed already */ } }
  delete globalThis.__agentThreadsWindow;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(20); }
  return Boolean(f());
}
// A pane on the terminal at address (a claude on a fake machine), read until `until` holds.
export async function paneOn(address, until = (v) => v.current()?.loaded && !v.reading, view = null) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true, ...(view ? { view } : {}) }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && Boolean(until(v)), 30000);
  return { v, cx };
}
// A second pane on the same terminal, in the same window (the first pane's registry).
export async function secondPane(address, view = null, until = (v) => v.current()?.loaded && !v.reading) {
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  // A pane reads its props from Herdr as it starts (props()): the first pane's are put back after.
  const was = H.state.props;
  H.state.props = { terminal: address, debug: true, ...(view ? { view } : {}) };
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && Boolean(until(v)), 30000);
  H.state.props = was;
  return { v, cx };
}

export const prompts = (s) => s.turns.map((t) => t.prompt);
export const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `prompt ${a + i}`);
// The requests from the end, the ones for a page before a number, and the pulls from a cursor
// or from the top.
export const ends = (st) => st.reqs.filter((r) => r.op === "turns" && r.from === "end");
export const older = (st) => ends(st).filter((r) => r.before != null);
export const pulls = (st) => st.reqs.filter((r) => r.op === "turns" && r.from !== "end");
// The line over the list's turns, and each held turn's number as its row shows it.
export const note = (v) => v.rows().find((r) => r.key === "tail:0")?.text ?? null;
export const numbers = (v) => v.current().turns.map((t) => v.no(t));
