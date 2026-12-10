// bun test: a pane goes on with its terminal's agent when Claude Code copies the conversation to
// a new transcript (issue 540). After a login to another account Claude Code writes the whole
// conversation again under a new session id, in the same folder, and every later turn goes
// there. The copy takes the session's place in the pane: its turns show once, with no "New
// session" divider, and the selected turn, the open turns and the pins stay. The pane finds the
// copy whether the process's session record names it or still names the session it left.
// Made-up sessions only: the copy here is the first file's text with the session id replaced,
// then one more turn (test/make-fixture.js).
import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, fakeMachine, H, localMachine, makeCx, recordFiles, root, setup, state, Threads, unsliced, until, wsLog } from "./render-harness.js";

setup();

const ID = (n) => `00000000-0000-4000-8000-0000000005${String(n).padStart(2, "0")}`;
const CWD = "/tmp/threads-copy";
// A pid no process has: nothing on this computer is taken for the terminal's claude.
const PID = 99999551;

let views = [];
let children = [];
afterEach(async () => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const c of children) { try { c.kill("SIGKILL"); } catch { /* gone */ } }
  children = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  // A session server a test started here is a terminal's program (hcRun), ended by its pid.
  for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 40 && H.local?.terms?.size; i++) await new Promise((r) => setTimeout(r, 50));
});

// A claude home (dir, made here unless given) with one project folder, and session 1 of three
// turns in it.
function home(dir = mkdtempSync(join(tmpdir(), "threads-copy-"))) {
  const folder = join(dir, "projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"));
  execFileSync("mkdir", ["-p", folder, join(dir, "sessions")]);
  const fileOf = (n) => join(folder, `${ID(n)}.jsonl`);
  // Each file's last write, a second after the one before it, whatever the clock's grain.
  let wrote = 0;
  const stamp = (file, at = new Date(Date.now() - 60000 + ++wrote * 1000)) => utimesSync(file, at, at);
  const make = (n, turns, ...flags) => {
    execFileSync("bun", [join(root, "test/make-fixture.js"), fileOf(n), ID(n), CWD, "--only", String(turns), ...flags], { stdio: "ignore" });
    // Without the closing last-prompt line, so a file of more turns starts with one of fewer.
    writeFileSync(fileOf(n), readFileSync(fileOf(n), "utf8").split("\n").filter((l) => !l.startsWith('{"type":"last-prompt"')).join("\n"));
    stamp(fileOf(n));
    return fileOf(n);
  };
  // What Claude Code writes when it moves the conversation: every line of session `from` again
  // under the new id, then the turns that follow (here one more, cut from a longer made-up file).
  const copy = (from, to, turns) => {
    const was = readFileSync(fileOf(from), "utf8");
    const longer = readFileSync(make(to, turns), "utf8");
    const same = was.replaceAll(ID(from), ID(to));
    // The fixture's claim: the longer file starts with the old one's lines, only the id changed.
    expect(same.split("\n").length).toBeGreaterThan(40);
    expect(longer.startsWith(same)).toBe(true);
    writeFileSync(fileOf(to), same);
    stamp(fileOf(to));
    return { file: fileOf(to), rest: longer.slice(same.length) };
  };
  const grow = (n, text, at) => { writeFileSync(fileOf(n), readFileSync(fileOf(n), "utf8") + text); stamp(fileOf(n), at); };
  const record = (pid, n) => {
    const path = join(dir, "sessions", `${pid}.json`);
    const text = JSON.stringify({ pid, sessionId: ID(n), cwd: CWD });
    writeFileSync(path, text);
    recordFiles[path] = text;
  };
  make(1, 3);
  return { dir, folder, fileOf, make, copy, grow, record };
}
const fg = (pid) => JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd: CWD }, cwd: CWD });
// A Chat pane on terminal t5 (or `terminal`, on another machine), whose program is claude `pid`.
// claudeHome names the made-up home here; a terminal on another machine uses that machine's own.
function open(h, { pid = PID, terminal = "t5", prep = null } = {}) {
  H.hcBy = { [terminal]: fg(pid) };
  H.state = {
    terminals: [{ address: terminal, status: "idle", cwd: CWD }],
    panes: [{ pane: "pt5", tab: "A", terminal, app: "claude-code", cwd: CWD, program: { key: "claude", name: "Claude Code" } }, { pane: "pm", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal, debug: true, ...(terminal.includes("/") ? {} : { claudeHome: h.dir }) }, shared: {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  prep?.(v);
  v.init(state.props, cx);
  views.push(v);
  return { v, cx };
}
async function looked(v) {
  await new Promise((r) => setTimeout(r, 30));
  await until(() => !v.resolving && !v.reading && v.current()?.loaded, "the lookup and the read");
  await new Promise((r) => setTimeout(r, 30));
  await until(() => !v.resolving && !v.reading && v.current()?.loaded, "the read");
}
const again = async (v, cx) => { v.resolve(cx); await looked(v); };
const prompts = (v) => v.sessions.flatMap((s) => s.turns.map((t) => t.n));
const dividers = (v) => v.rows().filter((r) => r.kind === "divider" || r.kind === "session").length;

test("the pane goes on in the copy when the session record still names the session it left", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(prompts(v)).toEqual([1, 2, 3]);
  const before = dividers(v);
  const c = h.copy(1, 2, 4);
  await again(v, cx);
  // The copy alone, not yet grown: its three turns, once.
  expect(v.current().file).toBe(c.file);
  expect(prompts(v)).toEqual([1, 2, 3]);
  h.grow(2, c.rest);
  await again(v, cx);
  expect(v.sessions.length).toBe(1);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
  expect(dividers(v)).toBe(before);
  expect(v.res.guess).toBe(false);
  expect(v.res.ended ?? null).toBe(null);
});

test("the pane goes on in the copy when the session record names it", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  h.record(PID, 2);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  expect(v.sessions.length).toBe(1);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
});

test("a second and a third copy are followed, each from the one before", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const b = h.copy(1, 2, 4);
  h.grow(2, b.rest);
  await again(v, cx);
  const c = h.copy(2, 3, 5);
  h.grow(3, c.rest);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  expect(v.sessions.length).toBe(1);
  expect(prompts(v)).toEqual([1, 2, 3, 4, 5]);
});

test("a pane opened after the copy shows the copy, with the record still on the old session", async () => {
  const h = home();
  h.record(PID, 1);
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  const { v } = open(h);
  await looked(v);
  expect(v.current().file).toBe(c.file);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
});

test("the selected turn, the open turns and the reader's choice not to follow stay through the move", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  v.sel = "0:2";
  v.open.add("0:2");
  v.follow = false;
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  await again(v, cx);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
  expect(v.sel).toBe("0:2");
  expect(v.open.has("0:2")).toBe(true);
  expect(v.follow).toBe(false);
});

test("a pin on the session shows on its copy", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(v.togglePin("0:2", cx)).toBe(true);
  expect(v.pinnedAll().map((p) => p.key)).toEqual(["0:2"]);
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  expect(v.pinnedAll().map((p) => p.key)).toEqual(["0:2"]);
});

test("a copy another live Claude Code holds is that one's, and the pane stays", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  // This test's own process stands for the other terminal's claude (a fork of the session).
  h.record(process.pid, 2);
  await again(v, cx);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(prompts(v)).toEqual([1, 2, 3]);
});

test("a copy written before the session's last write is not followed", async () => {
  const h = home();
  h.record(PID, 1);
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  // The terminal's own session was written after the copy: its agent is still in it.
  h.grow(1, "");
  const { v } = open(h);
  await looked(v);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(prompts(v)).toEqual([1, 2, 3]);
});

test("a new session that is no copy still follows the old one under a divider", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  h.make(2, 2, "--clear", "--start", "2026-11-02T10:00:00Z");
  h.record(PID, 2);
  await again(v, cx);
  expect(v.sessions.length).toBe(2);
  expect(v.sessions.map((s) => s.turns.length)).toEqual([3, 2]);
});

// The terminal's claude as a real process, so its start is known: a copy last written before it
// started is not one it went on in (a claude resumed on the older session is in the older one),
// and one written since is.
test("only a copy written since the terminal's claude started is followed", async () => {
  const h = home();
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  const claude = spawn("sleep", ["30"], { stdio: "ignore" });
  children.push(claude);
  h.record(claude.pid, 1);
  const { v, cx } = open(h, { pid: claude.pid });
  await looked(v);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(prompts(v)).toEqual([1, 2, 3]);
  h.grow(2, "", new Date(Date.now() + 2000));
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(25); }
  return Boolean(f());
}
const settled = (v) => Boolean(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving);

// This computer's sessions read through its own session server (the beta switch): the server's
// push names the new transcript, the pane looks again and goes on in the copy, read and followed
// through the server. Nothing here asks the pane to look: the push does.
test("read through this computer's server, the pane goes on in the copy at the server's push", async () => {
  localMachine();
  H.recordFiles[join(app, "data/agent-threads/settings.json")] = `${JSON.stringify({ serverLocal: true })}\n`;
  const h = home();
  h.record(PID, 1);
  const { v } = open(h, { prep: (v) => { v.wsBackoff = [20, 40, 80, 160, 320, 640]; } });
  const subscribes = () => wsLog.filter((e) => e.kind === "write" && e.data.includes('"subscribe"')).length;
  expect(await waitFor(() => settled(v) && v.current().srv === true && subscribes() >= 1)).toBe(true);
  expect(prompts(v)).toEqual([1, 2, 3]);
  const c = h.copy(1, 2, 4);
  expect(await waitFor(() => settled(v) && v.current().file === c.file && v.current().srv === true && v.current().turns.length === 3)).toBe(true);
  expect(v.sessions.length).toBe(1);
  // The turn written to the copy next comes as a push on the copy's own subscription.
  expect(await waitFor(() => v.wsPushing())).toBe(true);
  h.grow(2, c.rest, new Date());
  expect(await waitFor(() => settled(v) && v.current().turns.length === 4)).toBe(true);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
  expect(v.current().error ?? null).toBeNull();
}, 60000);

// A terminal on another machine: the copy is looked for there, and read there, through the
// machine's session server or, without one, with the reader over exec.
for (const server of [true, false]) {
  test(`on another machine ${server ? "with" : "without"} a session server, the pane goes on in the copy`, async () => {
    const m = fakeMachine("m1", { server });
    const h = home(join(m.root, ".claude"));
    h.record(PID, 1);
    const { v, cx } = open(h, { terminal: "m1/t5" });
    expect(await waitFor(() => settled(v))).toBe(true);
    expect(v.current().on).toBe("m1");
    expect(Boolean(v.current().srv)).toBe(server);
    expect(prompts(v)).toEqual([1, 2, 3]);
    const c = h.copy(1, 2, 4);
    h.grow(2, c.rest);
    v.resolve(cx);
    expect(await waitFor(() => settled(v) && v.current().file === c.file && v.current().turns.length === 4)).toBe(true);
    expect(v.sessions.length).toBe(1);
    expect(v.current().on).toBe("m1");
    expect(Boolean(v.current().srv)).toBe(server);
    expect(prompts(v)).toEqual([1, 2, 3, 4]);
  }, 60000);
}

// The Chat and the Inspector of one terminal hold one copy of the session in the window: each
// goes on in Claude Code's copy at its own look, and they share that one too.
test("a Chat and its Inspector both go on in the copy, and share it", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const side = unsliced(new Threads());
  const sideCx = makeCx();
  side.init({ ...state.props, view: "trajectory" }, sideCx);
  views.push(side);
  await looked(side);
  expect(side.current()).toBe(v.current());
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  await again(v, cx);
  await again(side, sideCx);
  expect(v.current().file).toBe(c.file);
  expect(side.current()).toBe(v.current());
  expect(side.sessions.length).toBe(1);
  expect(prompts(side)).toEqual([1, 2, 3, 4]);
  // A turn written to the copy next reaches both.
  const d = h.copy(2, 3, 5);
  h.grow(2, d.rest);
  await again(v, cx);
  await again(side, sideCx);
  expect(v.current().file).toBe(c.file);
  expect(prompts(v)).toEqual([1, 2, 3, 4, 5]);
  expect(prompts(side)).toEqual([1, 2, 3, 4, 5]);
});
