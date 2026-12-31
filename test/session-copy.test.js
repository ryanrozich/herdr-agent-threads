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
  // A made-up session of that many turns under id n, as text: a session of more turns starts
  // with one of fewer (the closing last-prompt line is left out), whatever its id.
  const scratch = mkdtempSync(join(tmpdir(), "threads-copy-text-"));
  const text = (n, turns, ...flags) => {
    const out = join(scratch, "t.jsonl");
    execFileSync("bun", [join(root, "test/make-fixture.js"), out, ID(n), CWD, ...(turns ? ["--only", String(turns)] : []), ...flags], { stdio: "ignore" });
    return readFileSync(out, "utf8").split("\n").filter((l) => !l.startsWith('{"type":"last-prompt"')).join("\n");
  };
  const make = (n, turns, ...flags) => { writeFileSync(fileOf(n), text(n, turns, ...flags)); stamp(fileOf(n)); return fileOf(n); };
  // The lines that take a session of id n holding `was` to that many turns.
  const more2 = (was, n, turns) => {
    const longer = text(n, turns);
    expect(longer.startsWith(was)).toBe(true);
    return longer.slice(was.length);
  };
  // The same for session n as it is on disk.
  const more = (n, turns) => more2(readFileSync(fileOf(n), "utf8"), n, turns);
  // What Claude Code writes when it moves the conversation: every line of session `from` again
  // under the new id. rest: the lines that take the copy to `turns` turns, for grow().
  // renew: the copy's lines also get ids and times of their own, as a copy that writes each
  // line again might give them; what the lines say stays.
  const copy = (from, to, turns, at, renew = false) => {
    const same = readFileSync(fileOf(from), "utf8").replaceAll(ID(from), ID(to));
    expect(same.split("\n").length).toBeGreaterThan(40);
    const rest = more2(same, to, turns);
    const text = !renew ? same : same.replace(/"(uuid|parentUuid|promptId)":"00000000-0000-4000-9000-/g, '"$1":"11111111-0000-4000-9000-').replace(/"timestamp":"2026-11-01T/g, '"timestamp":"2026-12-09T');
    if (renew) expect(text).not.toBe(same);
    writeFileSync(fileOf(to), text);
    stamp(fileOf(to), at);
    return { file: fileOf(to), rest };
  };
  // A fork of session 1 (or any here: they start alike) taken after its first `at` turns, which
  // then went its own way: it starts as the session does and holds none of its later lines.
  const fork = (to, at) => {
    // The fixture's turns say the same in every file, so the fork's own lines are marked.
    writeFileSync(fileOf(to), text(to, at) + text(to, 2, "--start", "2026-11-05T10:00:00Z").replaceAll('"message":{', '"message":{"fork":true,'));
    stamp(fileOf(to));
    return fileOf(to);
  };
  const grow = (n, text, at) => { writeFileSync(fileOf(n), readFileSync(fileOf(n), "utf8") + text); stamp(fileOf(n), at); };
  const record = (pid, n) => {
    const path = join(dir, "sessions", `${pid}.json`);
    const text = JSON.stringify({ pid, sessionId: ID(n), cwd: CWD });
    writeFileSync(path, text);
    recordFiles[path] = text;
  };
  make(1, 3);
  return { dir, folder, fileOf, make, more, copy, fork, grow, record };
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
  // The debug report says what the lookup saw in the record, and the badge's steps name the copy.
  v.report();
  const dbg = state.shared["threads.debug"].t5;
  expect(dbg.copies).toEqual({ n: 1, record: "left", from: "0501", to: "0502" });
  expect(dbg.res.copied).toBe("left");
  expect(v.res.tried.find((x) => x.what === "Copy Claude Code went on in")?.detail).toBe("00000000 · the session record still names 00000000");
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
  v.report();
  expect(state.shared["threads.debug"].t5.copies).toEqual({ n: 1, record: "named", from: "0501", to: "0502" });
});

// The copy is known by what its lines say, not by their ids or times.
test("a copy whose lines were given new ids and times is followed all the same", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const c = h.copy(1, 2, 4, undefined, true);
  h.grow(2, c.rest);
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

test("a reader who had scrolled up is taken back to the row that was at the top, once the copy is read", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  v.follow = false;
  v.toBottom = false;
  v.scrollTo = null;
  v.topKey = "0:2";
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  expect(v.scrollTo).toEqual({ key: "0:2", how: "top" });
  expect(v.backTo).toBe(null);
  // A reader at the newest turn is asked nothing: the pane follows as it did.
  const f = open(h);
  await looked(f.v);
  h.grow(2, h.more(2, 5));
  const d = h.copy(2, 3, 6);
  f.v.scrollTo = null;
  await again(f.v, f.cx);
  expect(f.v.current().file).toBe(d.file);
  expect(f.v.follow).toBe(true);
  expect(f.v.scrollTo?.how ?? null).not.toBe("top");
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

// The pane was closed while the account changed: the new pane never showed the session the
// pins were made in, and has them all the same.
test("a pane opened after the move has the pins made before it", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(v.togglePin("0:2", cx)).toBe(true);
  await until(() => Object.keys(recordFiles).some((f) => f.endsWith("pins.json") && recordFiles[f].includes(ID(1))), "the pin's save");
  v.close();
  const c = h.copy(1, 2, 4);
  h.grow(2, c.rest);
  const f = open(h);
  await looked(f.v);
  expect(f.v.current().file).toBe(c.file);
  await until(() => f.v.pinnedAll().length === 1, "the pins");
  expect(f.v.pinnedAll().map((x) => [x.key, Boolean(x.turn)])).toEqual([["0:2", true]]);
});

// A copy whose prompts have new times: a pin names its turn by the prompt's time and text, so
// it is found again by its number and text, and takes the copy's id for it.
test("a pin shows on a copy whose lines were given new times", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(v.togglePin("0:2", cx)).toBe(true);
  const was = v.pinnedAll()[0].pin.id;
  const c = h.copy(1, 2, 4, undefined, true);
  h.grow(2, c.rest);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  const now = v.pinnedAll();
  expect(now.map((x) => [x.key, Boolean(x.turn)])).toEqual([["0:2", true]]);
  expect(now[0].pin.id).not.toBe(was);
  expect(now[0].pin.id.split("|")[1]).toBe(was.split("|")[1]);
});

// Back in the session it left, the pane has the pins as they were changed in the copy.
test("pins changed in the copy are the session's when the pane goes back to it", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(v.togglePin("0:2", cx)).toBe(true);
  const c = h.copy(1, 2, 4);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  await new Promise((r) => setTimeout(r, 5));
  expect(v.togglePin("0:2", cx)).toBe(true);
  expect(v.togglePin("0:3", cx)).toBe(true);
  expect(v.pinnedAll().map((x) => x.key)).toEqual(["0:3"]);
  h.grow(1, h.more(1, 4));
  await again(v, cx);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(v.pinnedAll().map((x) => x.key)).toEqual(["0:3"]);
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
  const { v, cx } = open(h, { prep: (v) => { v.wsBackoff = [20, 40, 80, 160, 320, 640]; } });
  const subscribes = () => wsLog.filter((e) => e.kind === "write" && e.data.includes('"subscribe"')).length;
  expect(await waitFor(() => settled(v) && v.current().srv === true && subscribes() >= 1)).toBe(true);
  expect(prompts(v)).toEqual([1, 2, 3]);
  // Once the server follows the session for the pane (it has answered the subscribe), it
  // watches the folder: a transcript there before then is not new to it.
  expect(await waitFor(() => v.wsPushing())).toBe(true);
  // Written now, as a real copy is: the server names a transcript new in the folder.
  const c = h.copy(1, 2, 4, new Date());
  // The push only sets a mark (lookDue): the pane's own clock looks, within a second.
  expect(await waitFor(() => v.lookDue || v.current().file === c.file)).toBe(true);
  const tick = () => { for (const e of cx.everies) if (e.ms === 1000) e.fn(cx); };
  expect(await waitFor(() => { if (v.lookDue) tick(); return settled(v) && v.current().file === c.file && v.current().srv === true && v.current().turns.length === 3; })).toBe(true);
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
// named: Claude Code's session record names the copy by the time the pane looks.
for (const [server, named] of [[true, false], [true, true], [false, false]]) {
  test(`on another machine ${server ? "with" : "without"} a session server, the pane goes on in the copy${named ? " its record names" : ""}`, async () => {
    const m = fakeMachine("m1", { server });
    const h = home(join(m.root, ".claude"));
    h.record(PID, 1);
    // A short wait there, so no follow is still out when the test ends.
    const { v, cx } = open(h, { terminal: "m1/t5", prep: (v) => { v.waitMs = 1000; } });
    expect(await waitFor(() => settled(v))).toBe(true);
    expect(v.current().on).toBe("m1");
    expect(Boolean(v.current().srv)).toBe(server);
    expect(prompts(v)).toEqual([1, 2, 3]);
    // The server's watch of the folder starts with the pane's first follow: a copy written
    // before it would be one of the files the folder already had.
    const follows = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/rpc.sh") && JSON.parse(e[4]).op === "follow").length;
    if (server) expect(await waitFor(() => follows() >= 2, 20000)).toBe(true);
    if (named) h.record(PID, 2);
    const c = h.copy(1, 2, 4, new Date());
    h.grow(2, c.rest, new Date());
    // With a server the pane is asked nothing: the server's follow names the new transcript,
    // and the pane looks. Without one, a look comes with the terminal's next turn or status.
    if (!server) v.resolve(cx);
    expect(await waitFor(() => settled(v) && v.current().file === c.file && v.current().turns.length === 4, 30000)).toBe(true);
    expect(v.sessions.length).toBe(1);
    expect(v.current().on).toBe("m1");
    expect(Boolean(v.current().srv)).toBe(server);
    expect(prompts(v)).toEqual([1, 2, 3, 4]);
    expect(v.movedOn).toEqual({ n: 1, record: named ? "named" : "left", from: "0501", to: "0502" });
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
  h.grow(2, h.more(2, 5));
  await again(v, cx);
  await again(side, sideCx);
  expect(v.current().file).toBe(c.file);
  expect(prompts(v)).toEqual([1, 2, 3, 4, 5]);
  expect(prompts(side)).toEqual([1, 2, 3, 4, 5]);
});

// A fork taken from an earlier turn, which no live process records (a headless fork that ended,
// say): it starts as the session does, but did not go on from the session's end, so it is not the
// copy the terminal's Claude Code went on in.
test("a fork from an earlier turn is not followed, whichever file is newer", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  h.fork(2, 2);
  await again(v, cx);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(v.sessions.length).toBe(1);
  expect(prompts(v)).toEqual([1, 2, 3]);
});

// The same fork resumed in the terminal is another conversation from its third turn on: a new
// session under its divider, as before, with the first session's keys and pins left to it.
test("a fork from an earlier turn resumed in the terminal is a new session under a divider", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  expect(v.togglePin("0:3", cx)).toBe(true);
  const f = h.fork(2, 2);
  h.record(PID, 2);
  await again(v, cx);
  expect(v.current().file).toBe(f);
  expect(v.sessions.length).toBe(2);
  expect(v.sessions.map((s) => s.turns.length)).toEqual([3, 4]);
  expect(v.pinnedAll().map((p) => p.key)).toEqual(["0:3"]);
});

// A whole copy nobody records, with the terminal's own session written again after it: the
// terminal's agent is in its own session, and a pane that had moved goes back, in place.
test("when the session the record names is written again after the copy, the pane goes back to it in place", async () => {
  const h = home();
  h.record(PID, 1);
  const { v, cx } = open(h);
  await looked(v);
  const c = h.copy(1, 2, 4);
  await again(v, cx);
  expect(v.current().file).toBe(c.file);
  h.grow(1, h.more(1, 4));
  await again(v, cx);
  expect(v.current().file).toBe(h.fileOf(1));
  expect(v.sessions.length).toBe(1);
  expect(prompts(v)).toEqual([1, 2, 3, 4]);
});
