// bun test: the turns of an OpenCode 2.x session where OpenCode goes on by itself: after it shortened
// the session, and when a background command or a subagent is back. Also what a person starts without
// a prompt: a shell command after "!" and a skill. Rows as 2.7.0 writes them, with made-up text.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { problems } from "./atif-schema.js";
import { fields, read, SID, T0 } from "./opencode-store.js";
import { pane, setup, until } from "./render-harness.js";
import { readSession } from "../mods/agent-threads/core/read.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { matches, newSession, reply, sessionStats } from "../mods/agent-threads/core/turns.js";
import { readThinking, seekArgs, thinkArgs, thinkChunks } from "../mods/agent-threads/core/thinking.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
const run = (name, ...args) => execFileSync("sh", [join(core, name), ...args], { encoding: "utf8" });

function store() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-oc2-turns-")), "opencode.db");
  const db = new Database(path);
  db.run("create table session_v2 (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)");
  db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  db.run("create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text, primary key (message_id, ordinal))");
  db.run("insert into session_v2 values (?, null, '/home/dev/shop', 'Cart rounding', ?, ?, null, null, null)", [SID, T0, T0]);
  let n = 0;
  const row = (type, t, data) => {
    const id = `msg_${String(++n).padStart(4, "0")}`;
    db.run("insert into session_message values (?, ?, ?, ?, ?, ?, ?)", [id, SID, type, n, T0 + t, T0 + t, JSON.stringify({ time: { created: T0 + t }, ...data })]);
    return id;
  };
  const usage = (input, output) => ({ input, output, reasoning: 0, cache: { read: 0, write: 0 } });
  const o = {
    path, db, file: `${path}#${SID}`,
    prompt: (t, text) => row("user", t, { text }),
    files: (t, files) => row("user", t, { text: "", files }),
    idle: (t, outcome = "succeeded") => row("idle", t, { outcome }),
    // What OpenCode writes for the model by itself.
    own: (t, text) => row("synthetic", t, { text }),
    automation: (t, text) => row("synthetic", t, { text, description: "Morning prices", metadata: { source: "automation", automation: { id: "aut_1", name: "Morning prices", run: 1 } } }),
    back: (t) => o.own(t, "<background-result kind=\"shell\" state=\"completed\">\nok\n</background-result>"),
    shell: (t, command) => row("shell", t, { command, status: "running" }),
    skill: (t, name) => row("skill", t, { skill: name, name, text: "What the skill says." }),
    shorten: (t, reason = "auto") => row("compaction", t, { status: "running", reason, summary: "" }),
    // Changes a row's fields, as OpenCode does when a reply, a command or a summary ends.
    set(id, end, data = {}) {
      const was = JSON.parse(db.query("select data from session_message where id = ?").get(id).data);
      db.run("update session_message set data = ? where id = ?", [JSON.stringify({ ...was, ...data, time: { ...was.time, completed: T0 + end } }), id]);
    },
    shortened: (id, end) => o.set(id, end, { status: "completed", summary: "The work so far.", tokens: usage(700, 40) }),
    // A reply from t to end (null while it runs). said: a text, or a call's { id, command }.
    reply(t, end, said, more = {}) {
      const calls = said.some((x) => typeof x !== "string");
      const list = said.map((x) => typeof x === "string" ? { type: "text", text: x } : {
        type: "tool", id: x.id, name: "shell", time: { created: T0 + t, completed: T0 + t + 50 },
        state: { status: "completed", input: { command: x.command }, content: [{ type: "text", text: `out ${x.command}` }], metadata: { exit: x.exit ?? 0 } },
      });
      const id = row("assistant", t, {
        time: { created: T0 + t, ...(end == null ? {} : { completed: T0 + end }) }, agent: "build", model: { id: "small", providerID: "acme", variant: "default" },
        content: [], ...(end == null ? {} : { finish: calls ? "tool-calls" : "stop" }), tokens: usage(1000, 50), ...more,
      });
      list.forEach((p, i) => db.run("insert into session_part values (?, ?, ?, ?, ?, ?, ?, ?)", [id, SID, i, p.type, p.id ?? null, T0 + t, T0 + t, JSON.stringify(p)]));
      return id;
    },
  };
  return o;
}

// Reads the store after every step, twice (the second read brings what came after the settle
// again), and holds it against a pane that opens it then. Gives the session, and how many turns
// there were and whether the last had ended at each step.
function follow(o, steps) {
  let s;
  const at = [];
  for (const [i, step] of steps.entries()) {
    step();
    s = read(o, s);
    s = read(o, s);
    const now = read(o);
    expect([i, fields(s)]).toEqual([i, fields(now)]);
    expect(sessionStats(s.turns)).toEqual(sessionStats(now.turns));
    at.push([s.turns.length, !!s.turns.at(-1)?.done]);
  }
  return { s, at };
}
const calls = (o, ...ids) => run("calls.sh", o.file, "opencode", ...ids).split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((x) => [x.id, x.k, x.k === "in" ? x.in : x.out, ...(x.k === "out" ? [x.err] : [])]);

test("a pane that follows a turn shortened in the middle, twice, reads it as a pane that opens it does", () => {
  const o = store();
  let id;
  const { s, at } = follow(o, [
    () => o.prompt(0, "Fix the rounding"),
    () => o.reply(100, 3000, ["Filling up.", { id: "call_1", command: "one" }]),
    () => { id = o.shorten(3100); },
    () => o.shortened(id, 4600),
    () => { id = o.reply(4700, null, ["Going on."]); },
    () => o.set(id, 6000, { finish: "tool-calls" }),
    () => { id = o.shorten(6100); },
    () => o.shortened(id, 7600),
    () => o.reply(7700, 9000, ["Nearly there.", { id: "call_2", command: "two" }]),
    () => o.reply(9100, 10000, ["The rounding is fixed."]),
    () => o.idle(10010),
  ]);
  expect(at).toEqual([...Array(9).fill([1, false]), [1, true], [1, true]]);
  const [t] = s.turns;
  expect([reply(t), t.tools, t.compactions, t.durationMs, t.model]).toEqual(["The rounding is fixed.", 2, 2, 10000, "small"]);
  // The summaries' tokens count too, as in OpenCode's own total, also in the loading chart.
  expect(s.burn.tot.slice(0, 6).reduce((a, b) => a + b)).toBe(sessionStats(s.turns).tokens);
  expect(Object.values(t.usage).reduce((n, u) => n + u.i, 0)).toBe(4 * 1000 + 2 * 700);
});

test("the next prompt's answer shows when OpenCode shortens the session before it", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010); },
    () => o.prompt(5000, "Second"),
    () => { id = o.shorten(5010); },
    () => o.shortened(id, 6500),
    () => { o.reply(6600, 7000, ["Two."]); o.idle(7010); },
  ]);
  expect(s.turns.map((t) => [t.prompt, reply(t), t.durationMs, t.compactions])).toEqual([["First", "One.", 1000, 0], ["Second", "Two.", 2000, 1]]);
});

test("/compact between turns takes nothing from the turn above, and one typed while a turn runs lets it go on", () => {
  const o = store();
  let id;
  const { s, at } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010); },
    () => { id = o.shorten(60000, "manual"); },
    () => { o.shortened(id, 61500); o.idle(61510); },
    () => { o.prompt(70000, "Second"); o.reply(70100, 71000, [{ id: "call_1", command: "one" }]); },
    () => { id = o.shorten(71100, "manual"); },
    () => o.shortened(id, 72600),
    () => { o.reply(72700, 73000, ["Two."]); o.idle(73010); },
  ]);
  expect(at).toEqual([[1, true], [1, true], [1, true], [2, false], [2, false], [2, false], [2, true]]);
  expect(s.turns.map((t) => [reply(t), t.durationMs, t.compactions])).toEqual([["One.", 1000, 1], ["Two.", 3000, 1]]);
  expect(s.turns[0].endTs).toBe(T0 + 1000);
  expect(s.burn.tot.slice(0, 6).reduce((a, b) => a + b)).toBe(sessionStats(s.turns).tokens);
});

test("a turn stopped while OpenCode shortened the session was not shortened", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, [{ id: "call_1", command: "one" }]); id = o.shorten(1100); },
    () => { o.set(id, 1500, { status: "failed", error: { type: "compaction.interrupted", message: "Compaction was interrupted" } }); o.idle(1510, "interrupted"); },
  ]);
  expect([s.turns[0].interrupted, s.turns[0].compactions]).toEqual([true, 0]);
});

test("a summary that failed says why the turn ended", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, [{ id: "call_1", command: "one" }]); id = o.shorten(1100); },
    () => { o.set(id, 1500, { status: "failed", error: { type: "provider.invalid-request", message: "The summary was refused" } }); o.idle(1510, "failed"); },
  ]);
  expect([s.turns[0].done, s.turns[0].errors]).toEqual([true, ["The summary was refused"]]);
});

test("a skill the person calls is a turn of its own, with its name as the prompt", () => {
  const o = store();
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010); },
    () => o.skill(5000, "tidy"),
    () => { o.reply(5100, 6000, ["Tidied."]); o.idle(6010); },
  ]);
  expect(s.turns.map((t) => [t.prompt, reply(t)])).toEqual([["First", "One."], ["/tidy", "Tidied."]]);
});

test("what the agent says when a background command is back is a turn of its own, also in a pane that follows", () => {
  const o = store();
  const { s, at } = follow(o, [
    () => { o.prompt(0, "Run the tests"); o.reply(100, 900, [{ id: "call_1", command: "bun test" }]); o.reply(950, 1000, ["They run."]); },
    // Two come back together, and the agent answers both at once.
    () => { o.back(3000); o.back(3001); },
    () => o.reply(3100, 4000, ["Back.", { id: "call_2", command: "cat out" }]),
    () => { o.reply(4100, 5000, ["All tests pass."]); o.idle(5010); },
    // One that comes while the turn runs is part of it.
    () => { o.prompt(9000, "Again"); o.reply(9100, 9500, [{ id: "call_3", command: "ls" }]); o.back(9600); },
    () => { o.reply(9700, 10000, ["Done."]); o.idle(10010); },
  ]);
  expect(at).toEqual([[1, true], [1, true], [2, false], [2, true], [3, false], [3, true]]);
  expect(s.turns.map((t) => [t.sender.kind, reply(t), t.tools, t.durationMs])).toEqual([
    ["you", "They run.", 1, 1000], ["task-notification", "All tests pass.", 1, 1999], ["you", "Done.", 1, 1000]]);
  expect(s.turns[1].prompt).toBe("");
});

test("a shell command typed after \"!\" is a turn, and one typed while a turn runs is a call in it", () => {
  const o = store();
  let id;
  const { s, at } = follow(o, [
    () => { id = o.shell(0, "git status"); },
    () => o.set(id, 200, { status: "exited", exit: 2, output: { output: "not a repository\n" } }),
    // OpenCode tells the model of it with the next prompt: no turn.
    () => { o.own(5000, "The following shell command was executed by the user: git status"); o.prompt(5001, "Why?"); o.reply(5100, 5500, ["Looking.", { id: "call_1", command: "ls" }]); },
    () => { const x = o.shell(5600, "pwd"); o.set(x, 5610, { status: "exited", exit: 0, output: { output: "/home/dev/shop\n" } }); },
    () => { o.reply(5700, 6000, ["No repository here."]); o.idle(6010); },
  ]);
  expect(at).toEqual([[1, false], [1, true], [2, false], [2, false], [2, true]]);
  expect(s.turns.map((t) => [t.prompt, reply(t), t.tools, t.durationMs])).toEqual([["!git status", "", 1, 200], ["Why?", "No repository here.", 2, 999]]);
  expect(calls(o, id)).toEqual([[id, "in", "git status"], [id, "out", "not a repository\n", true]]);
});

test("a result that comes back after a turn was stopped has a turn of its own, and that one stays stopped", () => {
  const o = store();
  const aborted = { finish: "error", error: { type: "aborted", message: "Step interrupted" } };
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, [{ id: "call_1", command: "one" }], aborted); o.idle(1010, "interrupted"); },
    () => { o.back(3000); o.reply(3100, 4000, ["It is back."]); o.idle(4010); },
  ]);
  expect(s.turns.map((t) => [t.interrupted, reply(t), t.durationMs])).toEqual([[true, "", 0], [false, "It is back.", 1000]]);
});

test("a background result has its answer also when OpenCode shortens the session before it", () => {
  const o = store();
  const aborted = { finish: "error", error: { type: "aborted", message: "Step interrupted" } };
  let id;
  // One that is first in its session, then one after a stopped turn, with two results and a command between.
  const round = (t, said) => [
    () => { id = o.shorten(t); },
    () => o.shortened(id, t + 1000),
    () => o.reply(t + 1100, t + 2000, [{ id: `call_${t}`, command: "one" }]),
    () => { o.reply(t + 2100, t + 3000, [said]); o.idle(t + 3010); },
  ];
  const { s, at } = follow(o, [
    () => o.back(0),
    ...round(10, "It is back."),
    () => { o.prompt(10000, "Second"); o.reply(10100, 11000, [{ id: "call_1", command: "two" }], aborted); o.idle(11010, "interrupted"); },
    () => o.back(20000),
    () => o.back(20001),
    () => o.set(o.shell(20002, "ls"), 20005, { status: "exited", exit: 0 }),
    ...round(20010, "Both are back."),
  ]);
  expect(at.map(([n]) => n)).toEqual([0, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3]);
  expect(s.turns.map((t) => [t.sender.kind, t.interrupted, reply(t), t.tools, t.compactions, t.durationMs])).toEqual([
    ["task-notification", false, "It is back.", 1, 1, 3010], ["you", true, "", 1, 0, 0], ["task-notification", false, "Both are back.", 2, 1, 3009]]);
});

test("a background result keeps its answer when the turn above says it is over only after it, or a command comes between", () => {
  const o = store();
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); },
    () => o.back(1005),
    () => o.idle(1010),
    () => o.set(o.shell(1020, "ls"), 1030, { status: "exited", exit: 0 }),
    () => { const id = o.shorten(1040, "manual"); o.shortened(id, 1050); o.idle(1060); },
    () => o.reply(1100, null, ["All"]),
    () => { o.reply(1200, 2000, ["All tests pass."]); o.idle(2010); },
  ]);
  expect(s.turns.map((t) => [t.sender.kind, t.interrupted, reply(t).split("\n\n").at(-1), t.tools, t.durationMs])).toEqual([
    ["you", false, "One.", 0, 1000], ["task-notification", false, "All tests pass.", 1, 995]]);
});

test("a background result keeps its answer with a command, that late row, a second command and a shortening between", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); },
    () => o.back(1005),
    () => o.set(o.shell(1006, "ls"), 1008, { status: "exited", exit: 0 }),
    () => o.idle(1010),
    () => o.set(o.shell(1500, "pwd"), 1508, { status: "exited", exit: 0 }),
    () => { id = o.shorten(1600); },
    () => o.shortened(id, 9000),
    () => { o.reply(9100, 10000, ["It is back."]); o.idle(10010); },
  ]);
  expect(s.turns.map((t) => [t.sender.kind, reply(t), t.tools, t.compactions])).toEqual([["you", "One.", 0, 0], ["task-notification", "It is back.", 2, 1]]);
});

test("a skill keeps its answer when the turn above says it is over only after it", () => {
  const o = store();
  const { s, at } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); },
    () => o.skill(1005, "tidy"),
    () => o.idle(1010),
    () => { o.reply(1100, 2000, ["Tidied."]); o.idle(2010); },
  ]);
  expect(at).toEqual([[1, true], [2, false], [2, false], [2, true]]);
  expect(s.turns.map((t) => [t.prompt, reply(t), t.durationMs])).toEqual([["First", "One.", 1000], ["/tidy", "Tidied.", 995]]);
});

for (const [what, line, said, more] of [
  ["was cut off at the output limit", "Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces.", ["Half of it."], { finish: "length" }],
  ["came back empty", "Your previous response had no visible output. Continue and produce a visible response.", [], {}],
]) test(`a turn goes on when a reply ${what} and OpenCode tells the model to go on`, () => {
  const o = store();
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, said, more); },
    () => o.own(1010, line),
    () => o.set(o.shell(1020, "ls"), 1030, { status: "exited", exit: 0 }),
    () => o.reply(1100, 1900, [{ id: "call_1", command: "one" }]),
    () => { o.reply(2000, 3000, ["The rest."]); o.idle(3010); },
    // One that ends there: the idle row says so, and nothing holds the next turn back.
    () => { o.prompt(5000, "Second"); o.reply(5100, 6000, said, more); o.idle(6010); },
    () => { o.set(o.shell(7000, "pwd"), 7010, { status: "exited", exit: 0 }); },
  ]);
  expect(s.turns.map((t) => [t.sender.kind, t.prompt, reply(t).split("\n\n").at(-1), t.tools, t.done, t.durationMs])).toEqual([
    ["you", "First", "The rest.", 2, true, 3000], ["you", "Second", said[0] ?? "", 0, true, 1000], ["you", "!pwd", "", 1, true, 10]]);
  expect(s.offset).toBe(5);
});

test("an automation's prompt is a turn with its own text, also while a turn runs", () => {
  const o = store();
  const { s, at } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); },
    // It can come before the idle row of the turn above.
    () => o.automation(1005, "Check the prices"),
    () => o.idle(1010),
    () => { o.own(1020, "A plugin's note."); o.reply(1100, 2000, ["Prices are fine."]); o.idle(2010); },
    () => { o.prompt(5000, "Second"); o.reply(5100, 6000, [{ id: "call_1", command: "one" }]); },
    () => o.automation(6100, "Check the prices"),
    () => { o.reply(6200, 7000, ["Both done."]); o.idle(7010); },
  ]);
  expect(at.map(([n, done]) => [n, done])).toEqual([[1, true], [2, false], [2, false], [2, true], [3, false], [4, false], [4, true]]);
  expect(s.turns.map((t) => [t.sender.kind, t.prompt, reply(t), t.answeredBy])).toEqual([
    ["you", "First", "One.", null], ["scheduled", "Check the prices", "Prices are fine.", null], ["you", "Second", "", 4], ["scheduled", "Check the prices", "Both done.", null]]);
});

test("a note for the model is no turn, and no prompt is lost beside one", () => {
  const o = store();
  const { s } = follow(o, [
    // A plugin's note comes before the prompt it belongs to, or behind it.
    () => { o.own(0, "A plugin's note."); },
    () => { o.prompt(10, "First"); o.own(20, "Another note."); o.reply(100, 1000, ["One."]); o.idle(1010); },
    () => { o.own(5000, "A note."); o.prompt(5010, "Second"); o.reply(5100, 6000, [{ id: "call_1", command: "one" }]); o.own(6010, "A note."); },
    () => { o.prompt(6020, "And this"); o.reply(6100, 7000, ["Both."]); o.idle(7010); },
  ]);
  expect(s.turns.map((t) => [t.prompt, t.sender.kind, reply(t), t.answeredBy])).toEqual([["First", "you", "One.", null], ["Second", "you", "", 3], ["And this", "you", "Both.", null]]);
});

test("a prompt with a file that is no picture and no text makes no row, and its answer is on the turn above once", () => {
  const o = store();
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010); },
    () => { o.files(5000, [{ mime: "application/pdf", name: "prices.pdf" }]); },
    () => { o.reply(5100, 5500, [{ id: "call_1", command: "one" }]); },
    () => { o.reply(5600, 6000, ["Read it."]); o.idle(6010); },
  ]);
  expect(s.turns.map((t) => [t.prompt, t.tools, reply(t)])).toEqual([["First", 1, "One.\n\nRead it."]]);
});

test("a shell command typed in a turn and still running at its end is over with the turn, in a later read too", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 500, [{ id: "call_1", command: "ls" }]); id = o.shell(600, "sleep 60"); },
    () => { o.reply(700, 1000, ["Done."]); o.idle(1010); },
    () => o.set(id, 60000, { status: "exited", exit: 2 }),
    () => { o.prompt(70000, "Second"); o.reply(70100, 71000, ["Yes."]); o.idle(71010); },
  ]);
  expect(s.turns.map((t) => t.tools)).toEqual([2, 0]);
});

test("a shell command that still runs when the next prompt comes is over for the reader, and one typed beside an answer is not stopped with it", () => {
  const o = store();
  let id;
  let a;
  const { s, at } = follow(o, [
    () => { id = o.shell(0, "bun run dev"); },
    () => { o.prompt(5000, "Look at it"); },
    () => { a = o.reply(5100, null, ["Looking"]); o.set(o.shell(5200, "ls"), 5210, { status: "exited", exit: 0, output: { output: "cart.js\n" } }); },
    () => { o.set(a, 6000, { finish: "error", error: { type: "aborted", message: "Step interrupted" } }); o.idle(6010, "interrupted"); },
    () => o.set(id, 60000, { status: "killed" }),
  ]);
  expect(at).toEqual([[1, false], [2, false], [2, false], [3, true], [3, true]]);
  expect(s.turns.map((t) => [t.prompt, t.done, t.interrupted, t.answeredBy, t.durationMs])).toEqual([
    ["!bun run dev", true, false, null, 0], ["Look at it", true, true, null, 0], ["!ls", true, false, null, 10]]);
});

test("a shell command typed while /compact runs between turns is a turn", () => {
  const o = store();
  let id;
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010); id = o.shorten(5000, "manual"); },
    () => o.set(o.shell(5500, "ls"), 5510, { status: "exited", exit: 0 }),
    () => { o.shortened(id, 6000); o.idle(6010); },
  ]);
  expect(s.turns.map((t) => [t.prompt, t.tools, t.durationMs])).toEqual([["First", 0, 1000], ["!ls", 1, 10]]);
});

test("2.0 writes no idle row: a turn it shortened goes on, and /compact ends nothing and opens nothing", () => {
  const o = store();
  let id;
  const { s, at } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, [{ id: "call_1", command: "one" }]); id = o.shorten(1100); },
    () => o.shortened(id, 2000),
    () => o.reply(2100, 3000, ["One."]),
    () => { id = o.shorten(60000, "manual"); o.shortened(id, 61000); },
    () => { o.prompt(70000, "Second"); o.reply(70100, 71000, ["Two."]); },
  ]);
  expect(at).toEqual([[1, false], [1, false], [1, true], [1, true], [2, true]]);
  expect(s.turns.map((t) => [reply(t), t.durationMs, t.compactions])).toEqual([["One.", 3000, 2], ["Two.", 1000, 0]]);
});

test("a shell command from OpenCode 1, in a session 2.x took over, is still a turn with its line", () => {
  const o = store();
  const { s } = follow(o, [
    () => { o.prompt(0, "First"); o.reply(100, 1000, ["One."]); },
    () => { o.own(5000, "The following tool was executed by the user"); o.reply(5010, 6000, [{ id: "call_1", command: "git status" }], { finish: undefined }); },
    () => { o.prompt(9000, "Second"); o.reply(9100, 10000, ["Two."]); },
  ]);
  expect(s.turns.map((t) => [t.prompt, t.sender.kind, t.done, t.tools, t.durationMs, t.answeredBy])).toEqual([
    ["First", "you", true, 0, 1000, null], ["!git status", "you", true, 1, 1000, null], ["Second", "you", true, 0, 1000, null]]);
});

test("a turn with a note at each of 60 steps is read to its end, and what comes after it", () => {
  const o = store();
  o.prompt(0, "A long one");
  for (let i = 0; i < 60; i++) { o.own(1000 * i + 10, "A note."); o.reply(1000 * i + 20, 1000 * i + 900, [{ id: `call_${i}`, command: "one" }]); }
  const run1 = (max) => run("opencode.sh", "read", o.path, SID, "0", String(max)).split("\n").filter((l) => l.includes('"k":"u"')).length;
  expect([run1(4), run1(2 * 1024 * 1024)]).toEqual([3, 60]);
  o.reply(60100, 61000, ["The end."]);
  o.prompt(70000, "Next");
  o.reply(70100, 71000, ["Two."]);
  let s = newSession(SID, o.file);
  const steps = readSession(s, { restart: () => newSession(SID, o.file) });
  let r = steps.next();
  while (!r.done) r = r.value.k === "call" ? steps.next(run("opencode.sh", "read", o.path, SID, String(r.value.s.offset), String(r.value.chunk))) : steps.next();
  s = r.value.s;
  expect(s.turns.map((t) => [t.prompt, t.tools, reply(t)])).toEqual([["A long one", 60, "The end."], ["Next", 0, "Two."]]);
});

test("the search, the export and the Thinking tab find the new turns", async () => {
  const o = store();
  o.set(o.shell(0, "git status"), 200, { status: "exited", exit: 0, output: { output: "clean\n" } });
  o.skill(5000, "tidy");
  o.reply(5100, 6000, ["Tidied."]);
  o.idle(6010);
  o.back(9000);
  const id = o.reply(9100, 10000, ["All tests pass."]);
  o.db.run("insert into session_part values (?, ?, -1, 'reasoning', null, 0, 0, ?)", [id, SID, JSON.stringify({ type: "reasoning", text: "They passed.", time: { created: T0 + 9100, completed: T0 + 9200 } })]);
  o.idle(10010);
  const s = read(o);
  expect([matches(s.turns[0], "git status"), matches(s.turns[1], "/tidy")]).toEqual([true, true]);
  const at = { harness: "opencode", file: o.file, db: o.path, oid: SID };
  const go = async ([name, ...args]) => run(name, ...args);
  const got = await readThinking({ read: (off, chunk) => go(thinkArgs(at, off, chunk)), seek: (iso) => go(seekArgs(at, iso)), ts: s.turns[2].ts, prompt: "", ...thinkChunks("opencode") });
  expect([got.found, [...got.cells.values()].map((c) => c.text)]).toEqual([true, ["They passed."]]);
  // The export: the command's line is the person's, and its output the result of its call.
  const t = JSON.parse(execFileSync("bun", [join(core, "atif.js"), o.file, "opencode"], { encoding: "utf8" }));
  expect(problems(t)).toEqual([]);
  expect(t.steps.filter((x) => x.source === "user").map((x) => x.message)).toEqual(expect.arrayContaining(["!git status", "/tidy"]));
  expect(t.steps.flatMap((x) => x.observation?.results ?? []).map((x) => [x.content, x.extra.tool_result_is_error])).toEqual([["clean\n", false]]);
  const srv = createServer({ hash: "oc2-turns" });
  const ask = async (q) => JSON.parse(await srv.handle({ id: 1, v: 1, op: "search", ...at, q, stream: "a", seq: 1, wait_ms: 15000 })).ok?.count;
  expect(await ask("All tests")).toBe(1);
  await srv.close?.();
});

// The database's own count of its steps, as in opencode2.test.js.
test("a read at the end of a long session with all of these takes no more steps than one at its start", () => {
  const o = store();
  o.db.run("create unique index session_message_session_seq_idx on session_message (session_id, seq)");
  o.db.run("create index session_message_session_type_seq_idx on session_message (session_id, type, seq)");
  o.db.transaction(() => {
    for (let i = 0; i < 400; i++) {
      const t = i * 10000;
      o.prompt(t, `prompt ${i}`); o.own(t + 10, "A note."); o.reply(t + 100, t + 1000, [{ id: `call_${i}`, command: "one" }]);
      o.shortened(o.shorten(t + 1100), t + 1200); o.reply(t + 1300, t + 2000, [`reply ${i}`]); o.idle(t + 2010);
      o.set(o.shell(t + 3000, "ls"), t + 3010, { status: "exited" }); o.back(t + 4000); o.reply(t + 4100, t + 5000, ["Back."]); o.idle(t + 5010);
    }
  })();
  const sql = readFileSync(join(core, "opencode-read-v2.sql"), "utf8");
  const steps = (off) => {
    const bind = Object.entries({ sid: `'${SID}'`, off, win: 40, think: 0 }).flatMap(([k, v]) => ["-cmd", `.parameter set :${k} ${v}`]);
    const out = execFileSync("sqlite3", ["-readonly", "-batch", "-noheader", "-cmd", ".stats vmstep", ...bind, o.path], { encoding: "utf8", input: sql });
    expect(out.match(/"t":"reply \d+"/g)).toHaveLength(8);
    return Number(/VM-steps: (\d+)/.exec(out)?.[1] ?? 0);
  };
  // A sqlite3 before 3.37 prints no count.
  expect(steps(1955)).toBeLessThanOrEqual(steps(0) * 1.2);
});
// Needs, beside the file's own imports:

// A "!" command that a later prompt has settled, still running then: no read comes back to its turn, so
// its end has to show in the read (live), or its result is never asked for again.
const behind = () => {
  const o = store();
  o.prompt(0, "First"); o.reply(100, 1000, ["One."]); o.idle(1010);
  const id = o.shell(2000, "sleep 60");
  o.prompt(3000, "Second"); o.reply(3100, 3900, ["Two."]); o.idle(3910);
  return { o, id, ends: () => o.set(id, 9000, { status: "exited", exit: 0, output: { output: "awake" } }) };
};

test("a shell command that ends behind a later prompt makes the server's read a new one, once", () => {
  const { o, ends } = behind();
  // The first read settles all three, and the second says what comes again: nothing.
  const s = read(o, read(o));
  const was = s.version;
  expect([read(o, s).version, s.offset]).toEqual([was, 3]);
  ends();
  const now = read(o, s).version;
  expect(now).toBeGreaterThan(was);
  expect(read(o, s).version).toBe(now);
});

test("a shell command opened while it ran shows its output once it ends behind a later prompt", async () => {
  const { o, id, ends } = behind();
  const { v, cx } = await pane(o.file);
  const s = v.current();
  const entry = () => v.calls.get(v.callKey(s, id));
  const out = async () => {
    v.read(cx);
    await until(() => !v.reading, "the read");
    v.wantCalls(0, [id]);
    v.flushCalls(cx);
    await until(() => { cx.flush(0); return entry().st !== "wait"; }, "the call");
    return entry().out ?? null;
  };
  expect([await out(), await out()]).toEqual([null, null]);
  ends();
  expect(await out()).toBe("awake");
});
