// bun test: what a pane's own lookup gives for each agent, whole: the pane and the session
// server's op `locate` run one lookup (core/locate.js), so a change made for one shows here
// for the other. The sessions are on a fake machine (test/render-harness.js), with made-up
// homes (test/locate-homes.js) and pids no process has.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeMachine, H, makeCx, setup, Threads, unsliced, until } from "./render-harness.js";
import { dayLabel } from "../mods/agent-threads/ui.js";
import { fmtTime } from "../mods/agent-threads/core/turns.js";
import { antigravity, at, claude, codex, cursor, CWD, ID, openCodeId, opencode, pi, record } from "./locate-homes.js";

setup();

const PID = 99999441;
// A process of this test's own, begun long after the sessions were written.
const late = spawn("sleep", ["120"], { stdio: "ignore" });
// OpenCode's database is looked for under the machine's home, wherever this computer keeps its own.
const data = process.env.XDG_DATA_HOME;
delete process.env.XDG_DATA_HOME;
afterAll(() => { late.kill(); if (data != null) process.env.XDG_DATA_HOME = data; });
const when = (n) => `${dayLabel(at(n))} ${fmtTime(at(n))}`;

// The result of a pane's lookup on m1/t4, whose terminal runs fg.
async function look(fg, extra = {}) {
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "agent" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: null }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { cwd: CWD, ...fg }, cwd: CWD, ...extra }) };
  const v = unsliced(new Threads());
  v.init(H.state.props, makeCx());
  await until(() => !v.resolving && v.res?.kind !== "resolving", "the pane's lookup");
  // unsure: Herdr named no program in the terminal. It names one in all of these.
  // root, attached: what the agents' list asks of the terminal's program (agentsview.js agentsAge).
  const { ended, endedAt, unsure = false, root, attached, ...res } = v.res;
  expect(unsure).toBe(false);
  expect(root).toEndWith("/.claude");
  expect(attached).toBe(fg.argv?.[1] === "attach");
  v.close();
  return res;
}

test("Claude Code: the session its record names", async () => {
  const m = fakeMachine("m1");
  const file = claude(m.root, 1);
  record(m.root, PID, 1);
  expect(await look({ name: "claude", argv: ["claude"], pid: PID })).toEqual({
    kind: "found", id: ID(1), file, via: "record", claude: true, live: true, pid: PID, cwd: CWD, guess: false, on: "m1",
    tried: [
      { what: "Program in pane", detail: `claude · pid ${PID}`, ok: true },
      { what: "Session id in arguments", detail: "no --resume or --session-id", ok: false },
      { what: "Live session record", detail: `~/.claude/sessions/${PID}.json · 00000000`, ok: true },
    ],
  });
});

test("Claude Code: the folder's three sessions, for a claude nothing names a session for and for a shell", async () => {
  const m = fakeMachine("m1");
  const files = [3, 2, 1].map((n) => ({ mtime: at(n), size: expect.any(Number), path: claude(m.root, n) }));
  const newest = { what: "Newest transcript in project folder", detail: `3 candidates in ${CWD}, too close to call`, ok: false };
  expect(await look({ name: "claude", argv: ["claude", "--fork-session"], pid: PID })).toEqual({
    kind: "found", id: ID(3), file: files[0].path, via: "cwd", claude: true, live: true, pid: PID, cwd: CWD, guess: true, choices: files, on: "m1",
    tried: [
      { what: "Program in pane", detail: `claude · pid ${PID}`, ok: true },
      { what: "Session id in arguments", detail: "--fork-session writes a new id", ok: false },
      { what: "Live session record", detail: `~/.claude/sessions/${PID}.json missing`, ok: false },
      newest,
    ],
  });
  expect(await look({ name: "zsh", argv: ["-zsh"], pid: PID })).toEqual({
    kind: "none", claude: false, live: false, pid: PID, cwd: CWD, choices: files, on: "m1",
    tried: [
      { what: "Program in pane", detail: `zsh · pid ${PID}`, ok: false },
      { what: "Session id in arguments", detail: "no --resume or --session-id", ok: false },
      { what: "Live session record", detail: "no claude process to look up", ok: false },
      newest,
    ],
  });
});

test("Claude Code: the folder's one session says when it was written, and a session not written yet is waited for", async () => {
  const m = fakeMachine("m1");
  const file = claude(m.root, 1);
  const r = await look({ name: "2.1.316", pid: PID });
  expect(r).toMatchObject({ kind: "found", file, guess: true, choices: [{ path: file }] });
  expect(r.tried[0].detail).toBe(`claude 2.1.316 · pid ${PID}`);
  expect(r.tried.at(-1)).toEqual({ what: "Newest transcript in project folder", detail: `00000000 · modified ${when(1)}`, ok: true });
  expect(await look({ name: "claude", argv: ["claude", "--session-id", ID(9)], pid: PID })).toEqual({
    kind: "pending", id: ID(9), via: "argv", claude: true, live: true, pid: PID, cwd: CWD, watch: join(m.root, ".claude/projects"), on: "m1",
    tried: [
      { what: "Program in pane", detail: `claude · pid ${PID}`, ok: true },
      { what: "Session id in arguments", detail: "00000000", ok: true },
      { what: "Live session record", detail: `~/.claude/sessions/${PID}.json missing`, ok: false },
      { what: "Transcript for that id", detail: "00000000….jsonl not written yet", ok: false },
    ],
  });
});

test("Codex: the session its command line resumes, else none yet", async () => {
  const m = fakeMachine("m1");
  const file = codex(m.root, 1);
  const who = { harness: "codex", claude: false, live: true, pid: PID, cwd: CWD, on: "m1" };
  const program = { what: "Program in pane", detail: `codex · pid ${PID}`, ok: true };
  const open = { what: "Session file the process has open", detail: "none", ok: false };
  expect(await look({ name: "codex", argv: ["codex", "resume", ID(1)], pid: PID })).toEqual({ kind: "found", id: ID(1), file, via: "argv", guess: false, ...who, tried: [program, open] });
  expect(await look({ name: "codex", argv: ["codex"], pid: PID })).toEqual({
    kind: "pending", id: null, via: null, watch: join(m.root, ".codex/sessions"), ...who,
    tried: [program, open, { what: "Session file the Codex daemon has open", detail: "none yet", ok: false }],
  });
});

test("Pi: the folder's newest session, and the choices when it was started before any", async () => {
  const m = fakeMachine("m1");
  const files = [2, 1].map((n) => pi(m.root, n));
  expect(await look({ name: "pi", argv: ["pi"] })).toEqual({
    kind: "found", id: ID(2), file: files[0], via: "folder", guess: false, choices: [], harness: "pi", claude: false, live: true, pid: null, cwd: CWD, on: "m1",
    tried: [{ what: "Program in pane", detail: "pi", ok: true }, { what: "Sessions in this folder since the process started", detail: "00000000", ok: true }],
  });
  // A path on the command line is one from the folder it runs in.
  expect(await look({ name: "pi", argv: ["pi", "--session", "old/a.jsonl"] })).toMatchObject({ kind: "found", file: join(CWD, "old/a.jsonl"), via: "argv" });
  const r = await look({ name: "pi", argv: ["pi"], pid: late.pid });
  expect(r).toMatchObject({ kind: "pending", id: null, via: null, watch: join(m.root, ".pi/agent/sessions/--w-acme-web--") });
  expect(r.choices).toEqual([2, 1].map((n, i) => ({ mtime: at(n), size: null, path: files[i], label: `Prompt of session ${n}` })));
});

test("Pi: a pane beside pi --session goes to the session /new makes, and stays on the named one until then", async () => {
  const m = fakeMachine("m1");
  const first = pi(m.root, 1);
  pi(m.root, 2);
  const fg = { name: "pi", argv: ["pi", "--session", ID(1)], pid: late.pid };
  expect(await look(fg)).toMatchObject({ kind: "found", id: ID(1), file: first, via: "argv", guess: false });
  const next = join(first, "..", `${new Date().toISOString().replace(/[:.]/g, "-")}_${ID(3)}.jsonl`);
  writeFileSync(next, readFileSync(first));
  expect(await look(fg)).toMatchObject({ kind: "found", id: ID(3), file: next, via: "folder", guess: false, choices: [] });
});

test("Cursor: the chat its command line resumes, and the choices when it was started before any", async () => {
  const m = fakeMachine("m1");
  const files = [2, 1].map((n) => cursor(m.root, n));
  const open = { what: "Chat the process has open", detail: "none", ok: false };
  expect(await look({ name: "cursor-agent", argv: ["cursor-agent", "--resume", ID(1)] })).toEqual({
    kind: "found", id: ID(1), file: files[1], via: "argv", guess: false, harness: "cursor", claude: false, live: true, pid: null, cwd: CWD, on: "m1",
    tried: [{ what: "Program in pane", detail: "cursor-agent", ok: true }, open],
  });
  const r = await look({ name: "cursor-agent", argv: ["cursor-agent"], pid: late.pid });
  expect(r).toMatchObject({ kind: "pending", id: null, watch: join(m.root, ".cursor/projects/w-acme-web/agent-transcripts") });
  expect(r.choices).toEqual([2, 1].map((n, i) => ({ mtime: at(n), size: null, path: files[i], label: `Prompt of session ${n}` })));
});

test("OpenCode: the session the terminal's title names, and the choices when it was started before any", async () => {
  const m = fakeMachine("m1");
  const db = opencode(m.root, 2);
  const who = { harness: "opencode", claude: false, live: true, cwd: CWD, on: "m1" };
  expect(await look({ name: "opencode", argv: ["opencode"] }, { title: "OC | Session 1" })).toEqual({
    kind: "found", id: openCodeId(1), file: `${db}#${openCodeId(1)}`, via: "title", guess: false, choices: [], pid: null, ...who,
    tried: [{ what: "Program in pane", detail: "opencode", ok: true }, { what: "Sessions in this folder since the process started", detail: openCodeId(1).slice(0, 12), ok: true }],
  });
  const r = await look({ name: "opencode", argv: ["opencode"], pid: late.pid });
  expect(r).toMatchObject({ kind: "pending", id: null, watch: join(m.root, ".local/share/opencode") });
  expect(r.choices).toEqual([2, 1].map((n) => ({ mtime: at(n), size: null, path: `${db}#${openCodeId(n)}`, label: `Session ${n}` })));
  const far = await look({ name: "opencode", argv: ["opencode", "attach", "https://box.example:8443"] });
  expect(far.tried[1]).toEqual({ what: "Folder of the OpenCode server", detail: "https://box.example:8443 is on another machine", ok: false });
});

test("Antigravity: the conversation its command line names, written or not", async () => {
  const m = fakeMachine("m1");
  const file = antigravity(m.root, 1);
  const who = { harness: "antigravity", claude: false, live: true, pid: null, cwd: CWD, on: "m1", tried: [{ what: "Program in pane", detail: "agy", ok: true }, { what: "Conversation the process has open", detail: "none yet", ok: false }] };
  expect(await look({ name: "agy", argv: ["agy", "--conversation", ID(1)] })).toEqual({ kind: "found", id: ID(1), file, via: "argv", guess: false, ...who });
  expect(await look({ name: "agy", argv: ["agy", "--conversation", ID(2)] })).toEqual({ kind: "pending", id: ID(2), via: "argv", watch: join(m.root, ".gemini/antigravity-cli/brain"), ...who });
  expect(await look({ name: "agy", argv: ["agy"] })).toEqual({ kind: "pending", id: null, via: null, watch: join(m.root, ".gemini/antigravity-cli/brain"), ...who });
});
