// bun test: how the ATIF export (core/atif.js) reads a session's file, through the reader the
// session server uses (core/read.js). A line too long to read is counted in the notes and does
// not make its turn look answered by the next one; a line under the ceiling is never left out;
// a file replaced while it is read gives only the new one's turns; one failed call is tried
// again; and a database that goes away part way is no session, not a shorter one.
import { expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { problems } from "./atif-schema.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
const temp = () => mkdtempSync(join(tmpdir(), "threads-atif-reader-"));
const lines = (list) => `${list.map((l) => JSON.stringify(l)).join("\n")}\n`;
const at = (n) => new Date(Date.UTC(2026, 10, 2, 9, 0, 0) + n * 1000).toISOString();
const user = (n, content, id = "a") => ({ type: "user", uuid: `${id}0000${String(n).padStart(4, "0")}`, timestamp: at(n), sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content } });
const said = (n, content, stop = "end_turn", id = "a") => ({ type: "assistant", uuid: `${id}1111${String(n).padStart(4, "0")}`, timestamp: at(n), sessionId: "s", message: { id: `m${id}${n}`, role: "assistant", stop_reason: stop, content: typeof content === "string" ? [{ type: "text", text: content }] : content } });
const ended = (n) => ({ type: "system", subtype: "turn_duration", durationMs: 1000, uuid: `d0000${n}`, timestamp: at(n), sessionId: "s" });

function save(body) {
  const f = join(temp(), "s.jsonl");
  writeFileSync(f, body);
  return f;
}
function run(file, agent = "claude", env = {}) {
  const r = spawnSync(process.execPath, [join(core, "atif.js"), file, agent], { encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, ...env } });
  return { code: r.status, err: r.stderr, t: r.stdout ? JSON.parse(r.stdout) : null };
}
const prompts = (t) => t.steps.filter((s) => s.source === "user").map((s) => s.message);
// A folder with a stand-in for one tool, first on the PATH. $REAL is the tool itself.
function standIn(tool, body) {
  const bin = join(temp(), "bin");
  mkdirSync(bin);
  const real = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, tool), `#!/bin/sh\nREAL="${real}"\n${body}\n`);
  chmodSync(join(bin, tool), 0o755);
  return { PATH: `${bin}:${process.env.PATH}` };
}

// 1 MiB, a ceiling the size of a read's calls can meet exactly, as the real one (64 MiB) is.
const CEILING = { THREADS_LINE_MAX: String(1 << 20) };
const NOTE = "1 transcript line was skipped for being longer than";

test("a line over the ceiling is counted in the notes", () => {
  const f = save(lines([user(1, "One"), said(2, "x".repeat(3000000)), user(3, "Two"), said(4, "Done."), ended(5)]));
  const { code, t } = run(f, "claude", CEILING);
  expect(code).toBe(0);
  expect(problems(t)).toEqual([]);
  expect(prompts(t)).toEqual(["One", "Two"]);
  expect(t.notes).toContain(`${NOTE} 1048576 bytes`);
});

test("a turn whose reply was too long to read is not said to be answered by the next turn", () => {
  const call = said(2, [{ type: "tool_use", id: "toolu_a", name: "Read", input: { file_path: "cart.txt" } }], "tool_use");
  const result = { ...user(3, [{ type: "tool_result", tool_use_id: "toolu_a", content: "ok" }]), origin: undefined, promptSource: undefined };
  const body = (reply) => lines([user(1, "One"), call, result, ...reply, user(5, "Two"), said(6, "Done."), ended(7)]);
  const by = (t) => t.steps.filter((s) => s.source === "agent" && s.extra.turn === 1).map((s) => s.extra.answered_by);
  expect(by(run(save(body([said(4, "x".repeat(3000000))])), "claude", CEILING).t)).toEqual([undefined]);
  // With no reply at all it is.
  expect(by(run(save(body([])), "claude", CEILING).t)).toEqual([2]);
});

test("a line under the ceiling is read, whatever the ceiling is", () => {
  const f = save(lines([user(1, "One"), said(2, `${"x".repeat(1500000)}`), user(3, "Two"), said(4, "Done."), ended(5)]));
  const { t } = run(f, "claude", { THREADS_LINE_MAX: "2000000" });
  expect(t.notes).not.toContain("skipped for being longer");
  expect(t.steps.map((s) => s.source)).toEqual(["user", "agent", "user", "agent"]);
  expect(t.steps[1].message.length).toBeGreaterThan(100000);
});

test("a file replaced while it is read gives the new file's turns and none of the old one's", () => {
  // 80 turns of 100 KB, so the first call ends before the file does.
  const body = (word, n, id) => lines(Array.from({ length: n }, (_, i) => [user(2 * i, `${word} ${i}`, id), said(2 * i + 1, "kaz vel ".repeat(12500), "end_turn", id)]).flat());
  const f = save(body("Old", 80, "a"));
  const other = save(body("New", 90, "b"));
  const once = join(temp(), "once");
  const env = standIn("jq", `if [ ! -e "${once}" ]; then : > "${once}"; "$REAL" "$@"; r=$?; cp "${other}" "${f}"; exit $r; fi\nexec "$REAL" "$@"`);
  const { code, t } = run(f, "claude", env);
  expect(code).toBe(0);
  expect(prompts(t)).toEqual(Array.from({ length: 90 }, (_, i) => `New ${i}`));
}, 30000);

test("a file that replaces another while it is read keeps each step of a background wake-up", () => {
  const f = save(lines(Array.from({ length: 80 }, (_, i) => [user(2 * i, `Old ${i}`), said(2 * i + 1, "kaz vel ".repeat(12500))]).flat()));
  const wake = { ...user(4, "Go on", "b"), origin: { kind: "auto-continuation" }, promptSource: undefined };
  const call = said(6, [{ type: "tool_use", id: "toolu_b", name: "Read", input: { file_path: "cart.txt" } }], "tool_use", "b");
  const other = save(lines([user(1, "New", "b"), said(2, "Reply.", "end_turn", "b"), ended(3), wake, said(5, "First words.", "tool_use", "b"), call, said(7, "Last words.", "end_turn", "b"), ended(8)]));
  const once = join(temp(), "once");
  const { t } = run(f, "claude", standIn("jq", `if [ ! -e "${once}" ]; then : > "${once}"; "$REAL" "$@"; r=$?; cp "${other}" "${f}"; exit $r; fi\nexec "$REAL" "$@"`));
  expect(prompts(t)).toEqual(["New"]);
  // The panel's reader, with no keepWakes, has only the last of them.
  expect(t.steps.filter((s) => s.extra.kind === "background_update").map((s) => s.message)).toEqual(["First words.", "Last words."]);
}, 30000);

test("an extractor call that fails once is tried again", () => {
  const f = save(lines([user(1, "One"), said(2, "Done."), ended(3)]));
  const once = join(temp(), "once");
  const { code, t } = run(f, "claude", standIn("jq", `if [ ! -e "${once}" ]; then : > "${once}"; echo "made up" >&2; exit 5; fi\nexec "$REAL" "$@"`));
  expect(code).toBe(0);
  expect(prompts(t)).toEqual(["One"]);
  // Failing every time, it still ends with an error and no trajectory.
  const always = run(f, "claude", standIn("jq", 'echo "made up" >&2; exit 5'));
  expect(always.code).not.toBe(0);
  expect(always.t).toBe(null);
});

// An OpenCode 1.x database of n finished turns, more than one read takes (40).
function database(n) {
  const path = join(temp(), "opencode.db");
  const db = new Database(path);
  const t0 = Date.UTC(2026, 10, 2, 9, 0, 0);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values ('ses_1', null, '/w', 'Widgets', ?, ?, null)", [t0, t0]);
  const id = (k, i) => `${k}_${String(i).padStart(6, "0")}`;
  const msg = (i, t, data) => db.run("insert into message values (?, 'ses_1', ?, ?)", [id("msg", i), t, JSON.stringify(data)]);
  const part = (i, text) => db.run("insert into part values (?, ?, 'ses_1', ?)", [id("prt", i), id("msg", i), JSON.stringify({ type: "text", text })]);
  for (let i = 0; i < n; i++) {
    const t = t0 + i * 10000;
    msg(2 * i, t, { role: "user" });
    part(2 * i, `Turn ${i + 1}`);
    msg(2 * i + 1, t + 100, { role: "assistant", parentID: id("msg", 2 * i), agent: "build", modelID: "m", finish: "stop", tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: t + 100, completed: t + 2000 } });
    part(2 * i + 1, "Done.");
  }
  db.close();
  return path;
}

test("an OpenCode session longer than one read is exported whole, and not at all when its database goes away part way", () => {
  const path = database(50);
  const whole = run(`${path}#ses_1`, "opencode");
  expect(whole.code).toBe(0);
  expect(prompts(whole.t).length).toBe(50);
  // The database is moved away once the first turns are read (the call that names :win).
  const env = standIn("sqlite3", `"$REAL" "$@"; r=$?\ncase "$*" in *":win"*) mv "${path}" "${path}.gone" ;; esac\nexit $r`);
  const gone = run(`${path}#ses_1`, "opencode", env);
  expect(gone.t).toBe(null);
  expect(gone.code).toBe(3);
  expect(gone.err).toContain("no transcript");
}, 30000);

// extract.sh reads a Cursor line of any length (the pane shows it whole). The export has a
// ceiling for it all the same, as for every other agent.
test("a Cursor line over the ceiling is stepped past and counted, and the lines after it are read", () => {
  const typed = (q) => ({ role: "user", message: { content: [{ type: "text", text: `<user_query>\n${q}\n</user_query>` }] } });
  const wrote = (text) => ({ role: "assistant", message: { content: [{ type: "text", text }] } });
  const after = Array.from({ length: 30 }, (_, i) => [typed(`Later ${i}`), wrote("kaz vel ".repeat(12500))]).flat();
  const f = save(lines([typed("One"), wrote("y".repeat(3000000)), typed("Two"), wrote("Done."), ...after]));
  const { code, t } = run(f, "cursor", { THREADS_LINE_MAX: "2000000" });
  expect(code).toBe(0);
  expect(prompts(t).slice(0, 2)).toEqual(["One", "Two"]);
  expect(prompts(t).length).toBe(32);
  expect(t.steps[1].source).toBe("user");
  expect(t.notes).toContain(`${NOTE} 2000000 bytes`);
}, 30000);
