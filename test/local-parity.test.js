// bun test: each agent's session reads the same through this computer's session server as with
// the pane's own reader, now that the server is the default. For Claude Code, Codex, OpenCode,
// Pi, Cursor and Antigravity a pane reads a made-up session with its own reader ("serverLocal":
// false), a pane in another window reads the same file through the server (no settings file),
// and the two sessions are held against each other key by key (test/server-harness.js
// sessionDiff), and against the reference read of the file (refBuild). A computer without
// sqlite3 shows the same gap for an OpenCode session either way. The server is the real daemon
// in a home of the test's own (localMachine).
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fixture, localMachine, pathLess, root, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, localPane, newWindow, onReader, onServer, settingsFile, turnsOf, waitFor, written } from "./local-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { sessionDiff } from "./server-harness.js";
import { harnessOfFile, idOfFile, dbOfFile } from "../mods/agent-threads/harness.js";

setup();
afterEach(cleanup);

// The made-up sessions of the five other agents (test/make-agents.js), a few turns each.
const dir = mkdtempSync(join(tmpdir(), "threads-parity-"));
const [codex, oc, pi, cursor, agy] = execFileSync("bun", [join(root, "test/make-agents.js"), dir, "/w/shop", "2026-11-01T09:00:00Z"], { encoding: "utf8" }).trim().split("\n");
// A Codex rollout of n short turns, in the line shapes make-agents.js writes.
function codexSession(n) {
  const id = "00000000-0000-4000-8000-0000000000c2";
  let ord = 0;
  let t = Date.parse("2026-11-02T09:00:00Z");
  const line = (type, payload, gap) => `${JSON.stringify({ timestamp: new Date((t += gap * 1000)).toISOString(), ordinal: ord++, type, payload })}\n`;
  const out = [line("session_meta", { id, cwd: "/w/shop" }, 0), line("turn_context", { model: "gpt-5.5-codex", effort: "medium" }, 0)];
  for (let k = 1; k <= n; k++) {
    out.push(
      line("event_msg", { type: "item_completed", turn_id: `turn-${String(k).padStart(4, "0")}`, item: { type: "UserMessage", content: [{ type: "text", text: `Price the cart line ${k}` }] } }, 30),
      line("response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `Line ${k} costs 4.20.` }] }, 6),
      line("event_msg", { type: "task_complete", duration_ms: 6000 }, 0),
    );
  }
  const file = join(mkdtempSync(join(tmpdir(), "threads-parity-codex-")), `rollout-2026-11-02T09-00-00-${id}.jsonl`);
  writeFileSync(file, out.join(""));
  return file;
}

// What only a pane read through a server holds, and the two counts of changes taken (version,
// and the token tally's burn.ver), which go by how many reads brought the changes (an OpenCode
// session comes in more reads from the pane's own reader), not by what they hold. A key that
// holds nothing is the same absent as null (updateAt, which the own reader sets to null and
// the server leaves out).
const CLIENT_KEYS = ["srv", "cursor", "vbase", "srvV"];
const strip = (s) => ({ ...Object.fromEntries(Object.entries(s).filter(([k, x]) => !CLIENT_KEYS.includes(k) && x != null)), version: 0, ...(s.burn ? { burn: { ...s.burn, ver: 0 } } : {}) });
const refOf = (file) => {
  const harness = harnessOfFile(file);
  return expected(file, harness, harness === "opencode" ? { db: dbOfFile(file), oid: idOfFile(file) } : undefined);
};
// The session of file as a pane's own reader holds it, then as a pane in another window holds
// it through the server.
async function both(file) {
  localMachine();
  settingsFile({ serverLocal: false });
  const own = localPane(file);
  expect(await waitFor(() => onReader(own.v), 30000)).toBe(true);
  expect(H.terminalStarts.filter((s) => s.on == null)).toEqual([]);
  newWindow();
  settingsFile(null);
  const srv = localPane(file);
  expect(await waitFor(() => onServer(srv.v), 40000)).toBe(true);
  return { own: own.v.current(), srv: srv.v.current() };
}

const AGENTS = [
  ["Claude Code", () => fixture("--only", "12"), "claude", 12],
  ["Codex", () => codexSession(12), "codex", 12],
  ["OpenCode", () => oc, "opencode", null],
  ["Pi", () => pi, "pi", null],
  ["Cursor", () => cursor, "cursor", null],
  ["Antigravity", () => agy, "antigravity", null],
];
for (const [name, make, harness, count] of AGENTS) {
  test(`a ${name} session holds the same turns read through the server as with the pane's own reader`, async () => {
    const file = make();
    expect(harnessOfFile(file)).toBe(harness);
    const want = refOf(file);
    expect(want.length).toBeGreaterThan(0);
    if (count != null) expect(want.length).toBe(count);
    const { own, srv } = await both(file);
    expect(own.srv ?? false).toBe(false);
    expect(srv.srv).toBe(true);
    expect(own.error ?? null).toBeNull();
    expect(srv.error ?? null).toBeNull();
    expect(turnsOf(own)).toEqual(want);
    expect(turnsOf(srv)).toEqual(want);
    // Every key of every turn and of the session, but what only a server-read pane holds.
    expect(sessionDiff(strip(own), strip(srv))).toBeNull();
  }, 90000);
}

test("the made-up Codex session is the one of 12 turns the other tests of this file read", () => {
  expect(harnessOfFile(codex)).toBe("codex");
  expect(refOf(codexSession(12)).map((t) => t[1])).toEqual(Array.from({ length: 12 }, (_, i) => `Price the cart line ${i + 1}`));
});

test("without sqlite3 an OpenCode session shows the same gap through the server as with the pane's own reader: no turns, and the same reason", async () => {
  // Neither the server's calls (the made-up computer's PATH) nor the pane's own (this
  // process's) find sqlite3.
  const path = pathLess(["sqlite3"]);
  expect(execFileSync("sh", ["-c", "command -v sqlite3 || echo none"], { encoding: "utf8", env: { ...process.env, PATH: path } }).trim()).toBe("none");
  const was = process.env.PATH;
  process.env.PATH = path;
  try {
    const done = (v) => { const s = v.current(); return Boolean(v.prefsLoaded && s && !v.reading && !v.resolving && (s.error || s.loaded || s.missing)); };
    const localStarts = () => H.terminalStarts.filter((x) => x.on == null);
    // The reason as the extractor gives it: the server's reply has its own words before it, and
    // names the script by the folder it runs it from. The shell's own words for a program it
    // cannot find differ (bash "line 24: sqlite3: command not found", dash "24: sqlite3: not
    // found").
    const REASON = /The extractor stopped \(exit 127\): (?:\S*\/)?opencode\.sh: (?:line )?\d+: sqlite3: (?:command )?not found/;
    const why = (s) => REASON.exec(String(s.error ?? ""))?.[0].replace(/\S*\/opencode\.sh/, "opencode.sh") ?? null;
    localMachine({ path });
    settingsFile({ serverLocal: false });
    const own = localPane(oc);
    expect(await waitFor(() => done(own.v), 40000)).toBe(true);
    const a = own.v.current();
    // The first pane read with its own reader: no server, no link.
    expect(a.srv ?? false).toBe(false);
    expect(localStarts()).toEqual([]);
    expect(wsSockets.length).toBe(0);
    newWindow();
    settingsFile(null);
    const srv = localPane(oc);
    expect(await waitFor(() => done(srv.v), 40000)).toBe(true);
    const b = srv.v.current();
    // The second read through the server: one was started, the link is up, the session's turns
    // were asked of it, and the reason the pane shows is the server's reply.
    expect(b.srv).toBe(true);
    expect(localStarts().length).toBe(1);
    expect(wsSockets.length).toBe(1);
    expect(windowState().ws?.state).toBe("up");
    expect(written("turns").filter((m) => m.harness === "opencode" && m.oid === idOfFile(oc) && m.db === dbOfFile(oc)).length).toBeGreaterThan(0);
    expect(b.error.startsWith("This computer's session server said read_failed: ")).toBe(true);
    expect(a.error.startsWith("The extractor stopped ")).toBe(true);
    // The same gap either way: no turns, nothing loaded, not taken for a missing file, and the
    // one reason, sqlite3 not found.
    for (const s of [a, b]) expect({ turns: s.turns.length, loaded: Boolean(s.loaded), missing: s.missing === true }).toEqual({ turns: 0, loaded: false, missing: false });
    expect(why(a)).toMatch(/^The extractor stopped \(exit 127\): opencode\.sh: (?:line )?\d+: sqlite3: (?:command )?not found$/);
    expect(why(b)).toBe(why(a));
  } finally { process.env.PATH = was; }
}, 120000);
