// bun test: amp.sh over a synthetic Amp thread, in the shape `amp threads export` prints in Amp
// 0.0.1794 (made-up text). A stand-in amp program (AMP_BIN) prints the export, so no test needs
// the network or a login.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply, parseChunk, rewindTail, reply, stats, replaced } from "../mods/agent-threads/turns.js";
import { harnessOf, harnessOfFile, idOfFile, ampArgv, ampFile, HARNESS, MARKS } from "../mods/agent-threads/harness.js";

const root = join(import.meta.dir, "..");
const script = join(root, "mods/agent-threads/amp.sh");
const ID = "T-00000000-0000-7000-8000-0000000000a3";
const T0 = Date.parse("2026-01-05T15:07:00Z");
const iso = (ms) => new Date(T0 + ms).toISOString();

const text = (t) => ({ type: "text", text: t });
const call = (name) => ({ type: "tool_use", id: "TU-1", name, input: { command: "SECRET-ARGS" }, complete: true });
const result = () => ({ type: "tool_result", toolUseID: "TU-1", run: { status: "done", result: { output: "SECRET-OUT", exitCode: 0 } } });
let n = 0;
const user = (ms, ...content) => ({ role: "user", messageId: ++n, createdAt: iso(ms), content, meta: { sentAt: T0 + ms } });
const said = (ms, content, { stop = "end_turn", state = "complete", usage = [0, 10, 100, 20] } = {}) => ({
  role: "assistant", messageId: ++n, createdAt: iso(ms), content: [...content, { type: "thinking", thinking: "SECRET-THOUGHT" }],
  state: { type: state, ...(stop ? { stopReason: stop } : {}) },
  usage: { model: "test-model-1", timestamp: iso(ms + 50), inputTokens: usage[0], outputTokens: usage[1], cacheReadInputTokens: usage[2], cacheCreationInputTokens: usage[3], totalInputTokens: 0, maxInputTokens: 1000 },
});

function thread({ running = false } = {}) {
  n = 0;
  const messages = [
    user(0, text("Why does the cart test fail?")),
    said(2000, [text("Looking at it."), call("shell_command")], { stop: "tool_use", usage: [0, 40, 0, 900] }),
    user(2100, result()),
    said(5000, [text("It rounds tax per line.")], { usage: [5, 20, 880, 30] }),
    user(60000, text("Pick a colour.")),
    said(61000, [text("Red.")]),
    user(120000, text("Rewrite everything")),
    said(121000, [text("Starting")], { state: "cancelled", stop: null }),
    user(180000, text("Run the tests")),
    running
      ? said(181000, [call("shell_command")], { stop: "tool_use" })
      : said(185000, [text("They pass.")]),
  ];
  return { id: ID, v: 1, created: T0, updatedAt: iso(190000), title: "Cart rounding", agentMode: "medium", messages };
}

// A stand-in amp: `amp threads export <id>` prints <dir>/<id>.json, anything else fails.
function setup(body = thread()) {
  const dir = mkdtempSync(join(tmpdir(), "threads-amp-"));
  const bin = join(dir, "amp");
  writeFileSync(bin, `#!/bin/sh\n[ "$1 $2" = "threads export" ] && [ -f "${dir}/$3.json" ] && exec cat "${dir}/$3.json"\nexit 1\n`);
  chmodSync(bin, 0o755);
  const cache = join(dir, "cache", "amp");
  const log = ampFile(cache, ID);
  mkdirSync(join(log, ".."), { recursive: true });
  writeFileSync(log, "log line\n");
  const put = (b) => writeFileSync(join(dir, `${ID}.json`), JSON.stringify(b));
  put(body);
  return { dir, bin, cache, log, put, env: { ...process.env, AMP_BIN: bin, XDG_DATA_HOME: join(dir, "data"), XDG_CACHE_HOME: join(dir, "cache") } };
}

// The panel's read loop for a turn-based read (as for OpenCode).
function read(o, s = newSession(ID, o.log)) {
  for (let guard = 0; guard < 20; guard++) {
    const r = parseChunk(execFileSync("sh", [script, "read", o.log, String(s.offset), "40"], { encoding: "utf8", env: o.env }));
    if (replaced(s, r)) {
      Object.assign(s, newSession(ID, o.log), { restarts: (s.restarts ?? 0) + 1 });
      continue;
    }
    if (r.head && !s.head) s.head = r.head;
    s.size = r.size;
    if (r.rewind) rewindTail(s);
    for (const e of r.events) apply(s, e);
    s.offset += r.used;
    if (s.offset >= r.size || r.used === 0) break;
  }
  return s;
}

test("builds turns from an Amp thread", () => {
  const s = read(setup());
  expect(s.title).toBe("Cart rounding");
  expect(s.turns.map((t) => t.prompt)).toEqual(["Why does the cart test fail?", "Pick a colour.", "Rewrite everything", "Run the tests"]);
  const [plain, short, stopped, last] = s.turns;
  expect(plain.ts).toBe(T0);
  // A user message holding only a tool result is the model's own step, not a prompt.
  expect(reply(plain)).toBe("It rounds tax per line.");
  expect(plain.toolNames).toEqual({ shell_command: 1 });
  expect(plain.done).toBe(true);
  expect(plain.durationMs).toBe(5050);
  expect(plain.model).toBe("test-model-1");
  const st = stats(plain);
  expect([st.input, st.output, st.cacheRead, st.cacheWrite]).toEqual([5, 60, 880, 930]);
  expect(reply(short)).toBe("Red.");
  expect(stopped.interrupted).toBe(true);
  expect(reply(last)).toBe("They pass.");
  expect(s.offset).toBe(4);
});

test("a running turn is read again until it ends", () => {
  const o = setup(thread({ running: true }));
  const s = read(o);
  expect(s.turns.length).toBe(4);
  expect(s.offset).toBe(3);
  expect(s.turns[3].done).toBe(false);
  o.put(thread());
  read(o, s);
  expect(s.turns.length).toBe(4);
  expect(s.turns[3].done).toBe(true);
  expect(reply(s.turns[3])).toBe("They pass.");
  expect(s.restarts ?? 0).toBe(0);
});

test("tool input and output and thinking stay out; a failed export is an error", () => {
  const o = setup();
  const out = execFileSync("sh", [script, "read", o.log, "0", "40"], { encoding: "utf8", env: o.env });
  expect(out).not.toContain("SECRET");
  let code = 0;
  try {
    execFileSync("sh", [script, "read", ampFile(o.cache, "T-00000000-0000-7000-8000-0000000000ff"), "0", "40"], { encoding: "utf8", env: o.env, stdio: "pipe" });
  } catch (e) { code = e.status; }
  // A thread whose log is gone reads as missing; one Amp cannot export fails.
  expect(code).toBe(0);
  writeFileSync(ampFile(o.cache, "T-00000000-0000-7000-8000-0000000000ff"), "");
  try {
    execFileSync("sh", [script, "read", ampFile(o.cache, "T-00000000-0000-7000-8000-0000000000ff"), "0", "40"], { encoding: "utf8", env: o.env, stdio: "pipe" });
  } catch (e) { code = e.status; }
  expect(code).toBe(3);
  expect(() => execFileSync("sh", [script, "read", "/tmp/x/not-a-thread.log", "0", "40"], { stdio: "pipe" })).toThrow();
});

test("amp.sh threads lists the threads Amp last ran in a folder, newest first", () => {
  const o = setup();
  const folder = "/home/dev/shop";
  const h = createHash("sha256").update(folder).digest("hex").slice(0, 16);
  const dir = join(o.dir, "data", "amp", "last-threads");
  mkdirSync(dir, { recursive: true });
  const put = (name, id, sec) => {
    writeFileSync(join(dir, name), JSON.stringify(id));
    utimesSync(join(dir, name), sec, sec);
  };
  put(`${h}-interactive-session.json`, ID, 2000000000);
  put(`${h}-0123456789abcdef-interactive-session.json`, ID, 2000000000);
  put(`${h}-fedcba9876543210-interactive-session.json`, "T-00000000-0000-7000-8000-0000000000b1", 1900000000);
  put("0000000000000000-interactive-session.json", "T-00000000-0000-7000-8000-0000000000c1", 2100000000);
  const out = execFileSync("sh", [script, "threads", folder], { encoding: "utf8", env: o.env }).trim().split("\n");
  expect(out).toEqual([`2000000000 ${ID}`, "1900000000 T-00000000-0000-7000-8000-0000000000b1"]);
  expect(execFileSync("sh", [script, "label", o.log], { encoding: "utf8", env: o.env }).trim()).toBe("Cart rounding");
  expect(execFileSync("sh", [script, "cache"], { encoding: "utf8", env: o.env }).trim()).toBe(o.cache);
});

test("the harness knows amp, its thread logs and its command line", () => {
  expect(harnessOf({ argv: ["amp"], name: "amp" })).toBe("amp");
  expect(harnessOf({ argv: ["/home/dev/.amp/bin/amp", "--visibility", "private"] })).toBe("amp");
  expect(HARNESS.amp.name).toBe("Amp");
  expect(MARKS.amp.icon).toBe("logo-amp");
  const f = ampFile("/home/dev/.cache/amp", ID);
  expect(f).toBe(`/home/dev/.cache/amp/logs/threads/${ID}.log`);
  expect(harnessOfFile(f)).toBe("amp");
  expect(idOfFile(f)).toBe(ID);
  expect(ampArgv(["amp", "threads", "continue", ID])).toBe(ID);
  expect(ampArgv(["amp", "t", "c", ID])).toBe(ID);
  expect(ampArgv(["amp", "threads", "list"])).toBe(null);
  expect(ampArgv(["amp", "-x", "hello"])).toBe(null);
});
