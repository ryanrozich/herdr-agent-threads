// bun test: the Trajectory's rows, totals and filters as data (core/ledger.js), asked directly:
// turns in, rows out, with no pane. The module and what it loads stay inside core/, so the
// session server can run the same code; ledger.js and ui.js give the same functions under
// their old names; and a Trajectory pane on the staged session holds the rows, totals and
// filter counts this builds from its sessions in one call. Made-up sessions only.
import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import * as core from "../mods/agent-threads/core/ledger.js";
import * as words from "../mods/agent-threads/core/words.js";
import * as ledger from "../mods/agent-threads/ledger.js";
import * as ui from "../mods/agent-threads/ui.js";
import { fixture, H, makeCx, modDir, pane, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const { ROW_LANES, laneOf, agentWritesEnds, ledgerBuild, ledgerItems, ledgerJoin, ledgerTurn, ledgerTotals, readingTurn, filterRows, filterOn, passes, toggleFilter, ALL_ROWS, sessionHasEnds, turnRunning } = core;

const T0 = Date.parse("2026-11-01T09:00:00Z");
// A turn in the reader's shape: a prompt, calls as [name, input, at, rt, failed], then a reply.
function turn(n, calls, o = {}) {
  return {
    n, prompt: o.prompt ?? `Prompt ${n}`, ts: T0 + n * 100000, endTs: o.done === false ? null : T0 + n * 100000 + 60000, done: o.done ?? true,
    after: o.reply === null ? [] : [o.reply ?? "Done."], afterAt: T0 + n * 100000 + 55000,
    steps: calls.length ? [{
      k: "group", calls: calls.map((c) => c[0]), count: calls.length, ids: calls.map((_, i) => `call_${n}_${i}`),
      info: calls.map(([, input, at, rt, f]) => ({ in: input, at: T0 + n * 100000 + at, rt: rt == null ? null : T0 + n * 100000 + rt, f: f ?? null })),
    }] : [],
    usage: { m: { i: 100, o: 50, cr: 0, cc: 0 } },
    ...(o.who ? { agent: true, sender: { kind: "peer", name: o.who } } : {}),
  };
}
const session = (turns, loaded = true) => ({ agents: new Map(), agentIds: new Map(), turns, loaded });

// Every file a module loads, itself included, by the import lines in its source.
function loaded(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm)) loaded(resolve(dirname(file), m[1]), seen);
  // A file loaded for its effect alone: import "./x.js".
  for (const m of src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) loaded(resolve(dirname(file), m[1]), seen);
  for (const m of src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) loaded(resolve(dirname(file), m[1]), seen);
  return seen;
}

test("core/ledger.js loads only files in core/: no drawing code, no Herdr and no pane", () => {
  // Every file it loads, whichever they are: a new file in core/ is fine, one outside is not.
  const files = [...loaded(join(modDir, "core/ledger.js"))].map((f) => relative(modDir, f));
  for (const f of ["core/ledger.js", "core/trajectory.js", "core/turns.js", "core/words.js"]) expect(files).toContain(f);
  expect(files.filter((f) => !/^core\/[^/]+\.js$/.test(f))).toEqual([]);
  // The words of a row need nothing at all.
  expect([...loaded(join(modDir, "core/words.js"))].map((f) => relative(modDir, f))).toEqual(["core/words.js"]);
  // No px, colour or column in the data: none of the pane's names is one of its exports.
  const names = Object.keys(core);
  for (const k of ["LEDGER_KINDS", "LEDGER_ROW", "TRAJ_INKS", "trajInks", "ledgerCols", "trajLayout", "filterButtons", "ledgerStatus", "detailOf", "headParts"]) expect(names).not.toContain(k);
});

test("the walk that finds what a file loads sees each form of import", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-core-"));
  for (const n of ["a", "b", "c", "d"]) writeFileSync(join(dir, `${n}.js`), "");
  writeFileSync(join(dir, "x.js"), 'import "./a.js";\nimport { b } from "./b.js";\nexport { c } from "./c.js";\nconst d = () => import("./d.js");\n');
  expect([...loaded(join(dir, "x.js"))].map((f) => relative(dir, f)).sort()).toEqual(["a.js", "b.js", "c.js", "d.js", "x.js"]);
});

test("a row's lane is null for a name that is no kind of row", () => {
  for (const lk of ["constructor", "toString", "__proto__", "nothing", undefined]) expect(laneOf(lk)).toBe(null);
  expect([laneOf("you"), laneOf("reply"), laneOf("failed"), laneOf("stop")]).toEqual(["input", "model", "tools", null]);
  expect(ledger.LEDGER_KINDS.stop.lane).toBe(null);
});

test("ledger.js and ui.js give the core's own functions under the names they had", () => {
  const same = [
    [ledger.laneOf, core.laneOf], [ledger.turnRunning, core.turnRunning], [ledger.sessionHasEnds, core.sessionHasEnds], [ledger.ledgerTurn, core.ledgerTurn],
    [ledger.ledgerTotals, core.ledgerTotals], [ledger.newTotals, core.newTotals], [ledger.addTotals, core.addTotals], [ledger.ALL_ROWS, core.ALL_ROWS],
    [ledger.filterOn, core.filterOn], [ledger.passes, core.passes], [ledger.filterRows, core.filterRows], [ledger.toggleFilter, core.toggleFilter],
    [ui.around, words.around], [ui.outlineText, words.outlineText], [ui.flattenMd, words.flattenMd], [ui.noticeTurn, words.noticeTurn], [ui.kindWords, words.kindWords],
  ];
  for (const [old, now] of same) {
    expect(now).toBeDefined();
    expect(old).toBe(now);
  }
});

test("each kind of row has one lane, and the pane's table of looks takes it from the data", () => {
  expect(Object.keys(ledger.LEDGER_KINDS)).toEqual(Object.keys(ROW_LANES));
  for (const [lk, look] of Object.entries(ledger.LEDGER_KINDS)) expect(look.lane).toBe(ROW_LANES[lk]);
  expect([laneOf("you"), laneOf("reply"), laneOf("failed"), laneOf("stop"), laneOf("nothing")]).toEqual(["input", "model", "tools", null, null]);
});

test("the words of a row: a prompt's own first line, Markdown as one line, and what an untyped turn is called", () => {
  expect(words.outlineText("> quoted\n\n```\ncode\n```\nFix the login page\nmore")).toBe("Fix the login page");
  expect(words.outlineText("<pasted_content>\nlog line\n</pasted_content>\nWhy does this fail?")).toBe("Why does this fail?");
  expect(words.outlineText("one two three four five six seven eight nine ten", "nine")).toBe("…six seven eight nine ten");
  expect(words.flattenMd("## Done\n\n- **one**\n- `two`\n\n```sh\nls\n```")).toBe("Done one · two [code]");
  expect(words.kindWords({ kind: "task-notification" })).toBe("Background task finished");
  expect(words.noticeTurn({ sender: { kind: "task-notification" }, prompt: " " })).toBe(true);
  expect(words.noticeTurn({ sender: { kind: "peer" }, prompt: "hello" })).toBe(false);
});

test("turns in, rows out: one session's ledger is a heading and a row per step for each turn, with the session's totals", () => {
  const s = session([
    turn(1, [["Bash", "ls", 1000, 2000], ["Read", "a.js", 3000, 4000, true]]),
    turn(2, [], { who: "reviewer" }),
    turn(3, [["Edit", "b.js", 1000, 9000]]),
  ]);
  const { rows, totals } = ledgerBuild([s]);
  expect(rows.map((r) => `${r.kind}:${r.lk ?? r.n}`)).toEqual([
    "trh:1", "tr:you", "tr:tool", "tr:failed", "tr:reply",
    "trh:2", "tr:agent", "tr:reply",
    "trh:3", "tr:you", "tr:tool", "tr:reply",
  ]);
  expect(rows.map((r) => r.key)).toEqual([
    "0:1", "tr:0:1:0", "tr:0:1:1", "tr:0:1:2", "tr:0:1:3",
    "0:2", "tr:0:2:0", "tr:0:2:1",
    "0:3", "tr:0:3:0", "tr:0:3:1", "tr:0:3:2",
  ]);
  expect(totals).toMatchObject({ turns: 3, steps: 9, calls: 3, failed: 1, input: 3, model: 3, tools: 3, user: 2, agent: 1, tokens: 450, worked: 180000 });
  expect(totals.fails).toEqual(["tr:0:1:2"]);
  expect(totals.users).toEqual(["tr:0:1:0", "tr:0:3:0"]);
  expect(totals.heads).toEqual(rows.filter((r) => r.kind === "trh"));
  // The same numbers from the rows alone, and nothing kept between two calls.
  expect(ledgerTotals(rows)).toEqual(totals);
  // Made apart, in two parts, and joined in their order.
  const heads = rows.filter((r) => r.kind === "trh");
  const k = Math.ceil(heads.length / 2);
  expect(k).toBeLessThan(heads.length);
  expect([heads.slice(0, k), heads.slice(k)].reduce((t, part) => core.joinTotals(t, ledgerTotals(part)), core.newTotals())).toEqual(totals);
  expect(ledgerBuild([s])).toEqual({ rows, totals });
});

test("the filters are applied to rows with no pane: a lane off, failed only and user only, each with its heading", () => {
  const s = session([turn(1, [["Bash", "ls", 1000, 2000], ["Read", "a.js", 3000, 4000, true]]), turn(2, [["Edit", "b.js", 1000, 9000]])]);
  const { rows, totals } = ledgerBuild([s]);
  expect(filterOn(ALL_ROWS)).toBe(false);
  expect(filterRows(rows, ALL_ROWS)).toEqual({ rows, n: totals.steps });
  const failed = filterRows(rows, toggleFilter(ALL_ROWS, "failed"));
  expect(failed.n).toBe(totals.failed);
  expect(failed.rows.map((r) => r.key)).toEqual(["0:1", "tr:0:1:2"]);
  const user = filterRows(rows, toggleFilter(toggleFilter(ALL_ROWS, "failed"), "user"));
  expect(user.n).toBe(totals.user);
  expect(user.rows.map((r) => r.key)).toEqual(["0:1", "tr:0:1:0", "0:2", "tr:0:2:0"]);
  const noTools = toggleFilter(ALL_ROWS, "tools");
  expect(filterRows(rows, noTools).n).toBe(totals.steps - totals.tools);
  expect(rows.filter((r) => !passes(r, noTools)).map((r) => r.lk)).toEqual(["tool", "failed", "tool"]);
});

test("two sessions: a divider before the second, keys by each session's place, and a join from any turn on", () => {
  const a = session([turn(1, [["Bash", "ls", 1000, 2000]])]);
  const b = session([turn(1, []), turn(2, [["Bash", "ls", 1000, 2000]])]);
  const all = ledgerItems([a, b]);
  expect(all.map(({ x, si, turn: t }) => [x === a ? "a" : "b", si, t.n])).toEqual([["a", 0, 1], ["b", 1, 1], ["b", 1, 2]]);
  const { rows, totals } = ledgerBuild([a, b]);
  expect(rows.map((r) => r.key)).toEqual(["0:1", "tr:0:1:0", "tr:0:1:1", "tr:0:1:2", "sess:1", "1:1", "tr:1:1:0", "tr:1:1:1", "1:2", "tr:1:2:0", "tr:1:2:1", "tr:1:2:2"]);
  expect(rows[4]).toEqual({ kind: "sess", key: "sess:1", si: 1, ts: b.turns[0].ts });
  expect(totals.turns).toBe(3);
  // The divider is no step: the filters keep it and do not count it.
  expect(filterRows(rows, ALL_ROWS).n).toBe(8);
  const outs = all.map(({ x, si, turn: t }) => ledgerTurn(x, t, si));
  expect(ledgerJoin(all, outs)).toEqual(rows);
  expect(ledgerJoin(all, outs, 2).map((r) => r.key)).toEqual(["1:2", "tr:1:2:0", "tr:1:2:1", "tr:1:2:2"]);
});

test("the running rule and a session still being read reach the rows through the build's own arguments", () => {
  const open = () => turn(2, [["Bash", "sleep 60", 1000, null]], { done: false, reply: null });
  const done = turn(1, [["Bash", "ls", 1000, 2000]]);
  const call = (b) => b.rows.at(-1);
  // Not running: the call has no result, and the heading says so.
  const still = ledgerBuild([session([done, open()])]);
  expect([call(still).lk, call(still).status, still.totals.heads[1].stale, still.totals.heads[1].going]).toEqual(["noresult", "no result", true, false]);
  // Running, by turnRunning: only the newest turn.
  const going = turnRunning({ followed: true, alive: true, open: true });
  expect(going).toBe(true);
  const live = ledgerBuild([session([done, open()])], { going });
  expect([call(live).lk, call(live).status, live.totals.heads[1].going, live.totals.heads[0].going]).toEqual(["running", "running", true, false]);
  // Still being read: the last turn read claims nothing.
  const s = session([done, open()], false);
  expect([readingTurn(s, s.turns[0]), readingTurn(s, s.turns[1])]).toEqual([false, true]);
  const reading = ledgerBuild([s]);
  expect([call(reading).lk, call(reading).status, call(reading).reading, reading.totals.heads[1].reading]).toEqual(["tool", null, true, true]);
});

test("a session with no result time anywhere: the build goes by the agent, as the pane does, and a caller's own word for a session comes first", () => {
  const call = (b) => b.rows.at(-1);
  const none = () => session([turn(1, [["Bash", "sleep 60", 1000, null]], { done: false, reply: null })]);
  expect(sessionHasEnds(none())).toBe(false);
  // Claude Code always writes result times, so its call with no end has no result.
  expect([agentWritesEnds("claude"), agentWritesEnds("codex"), agentWritesEnds(undefined)]).toEqual([true, false, false]);
  const claude = ledgerBuild([none()], { agent: "claude" });
  expect([call(claude).lk, call(claude).status]).toEqual(["noresult", "no result"]);
  // Another agent shows it writes them by a result time anywhere in the session: with none,
  // the call is an ordinary one (the known limit). With no agent named, the same.
  expect(call(ledgerBuild([none()], { agent: "codex" })).lk).toBe("tool");
  expect(call(ledgerBuild([none()])).lk).toBe("tool");
  const seen = session([turn(1, [["Bash", "ls", 1000, 2000]]), none().turns[0]]);
  expect(call(ledgerBuild([seen], { agent: "codex" })).lk).toBe("noresult");
  // ends, by each session's place, comes before the agent; a place left out goes by the agent.
  expect(call(ledgerBuild([none()], { agent: "codex", ends: [true] })).lk).toBe("noresult");
  expect(call(ledgerBuild([none()], { agent: "claude", ends: [false] })).lk).toBe("tool");
  const two = ledgerBuild([none(), none()], { agent: "claude", ends: [false] });
  expect(two.rows.filter((r) => r.kind === "tr" && laneOf(r.lk) === "tools").map((r) => r.lk)).toEqual(["tool", "noresult"]);
});

test("a session with no turns yet, or none listed, gives no rows and does not stop the build", () => {
  const s = session([turn(1, [["Bash", "ls", 1000, 2000]])]);
  expect(ledgerItems([{ loaded: true }, { loaded: false, turns: null }])).toEqual([]);
  expect(ledgerBuild([{ loaded: true }])).toEqual({ rows: [], totals: ledgerTotals([]) });
  const built = ledgerBuild([{ loaded: true }, s]);
  expect(built.rows.map((r) => r.key)).toEqual(["sess:1", "1:1", "tr:1:1:0", "tr:1:1:1", "tr:1:1:2"]);
  expect(readingTurn({ loaded: false }, s.turns[0])).toBe(false);
});

// A Trajectory pane, read and settled on the staged session.
async function trajPane() {
  await pane(fixture("--extra", "3"));
  const state = H.state;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
  const props = state.props;
  state.props = { ...props, view: "trajectory", dock: "right" };
  const b = unsliced(new Threads());
  b.init(state.props, makeCx());
  await settle(b);
  state.props = props;
  return b;
}

test("the pane's own build and the core's one call give the same rows for two sessions, a running turn, a session still being read and each agent", async () => {
  const b = await trajPane();
  const open = (n) => turn(n, [["Bash", "sleep 60", 1000, null]], { done: false, reply: null });
  const done = (n) => turn(n, [["Bash", "ls", 1000, 2000], ["Read", "a.js", 3000, 4000, true]]);
  let version = 0;
  // The pane's sessions carry a version, which its build is kept by.
  const made = (turns, loaded = true) => ({ ...session(turns, loaded), version: ++version, agentVer: 0 });
  const cases = [
    // [what, the sessions, the agent, Herdr's status, followed, running, the last row's kind]
    // An agent other than Claude Code has no status (null). These turns are old, so an idle
    // status beside them is a sign that the turn stopped (core/ledger.js stopSign).
    ["two sessions, nothing running", () => [made([done(1), done(2)]), made([done(1), open(2)])], "claude", "idle", true, false, "noresult"],
    ["two sessions, the newest turn running", () => [made([done(1)]), made([done(1), open(2)])], "claude", "working", true, true, "running"],
    ["Claude Code killed in its first call", () => [made([open(1)])], "claude", "idle", true, false, "noresult"],
    ["another agent in its first call", () => [made([open(1)])], "codex", null, true, true, "running"],
    ["another agent killed in its first call, not followed", () => [made([open(1)])], "codex", null, false, false, "tool"],
    ["another agent, a result time seen, not followed", () => [made([done(1), open(2)])], "codex", null, false, false, "noresult"],
    ["a session still being read", () => [made([done(1)]), made([done(1), open(2)], false)], "claude", "idle", true, false, "tool"],
    ["an earlier session left part read", () => [made([done(1), open(2)], false), made([done(1)])], "codex", null, true, false, "reply"],
  ];
  for (const [what, sessions, agent, status, followed, going, lk] of cases) {
    const list = sessions();
    // The pane on these sessions, of this agent, with Herdr's status for its terminal; a
    // session guessed from the folder is not followed.
    b.sessions = list;
    b.agent = () => ({ key: agent });
    b.status = () => status;
    b.res = { kind: "found", ended: null, guess: !followed };
    const L = b.ledger();
    expect([what, L.partial, L.going]).toEqual([what, false, going]);
    const built = ledgerBuild(list, { going, agent });
    const said = (rows) => rows.map((r) => `${r.key} ${r.lk ?? r.kind} ${r.status ?? ""}`);
    expect([what, built.rows.at(-1).lk]).toEqual([what, lk]);
    expect([what, said(built.rows)]).toEqual([what, said(L.rows)]);
    expect(built.rows).toEqual(L.rows);
    expect(built.totals).toEqual(L.totals);
    if (list.length > 1) expect(built.rows.filter((r) => r.kind === "sess").map((r) => r.key)).toEqual(["sess:1"]);
  }
}, 60000);

test("a Trajectory pane on the staged session holds the rows, totals and filter counts the core builds from its sessions in one call", async () => {
  const b = await trajPane();
  const L = b.ledger();
  expect(L.partial).toBe(false);
  expect(L.rows.length).toBeGreaterThan(20);
  // The staged session is Claude Code's, and nothing in it is running.
  expect([b.agent().key, L.going]).toEqual(["claude", false]);
  // What the pane held for this session before the split (taken from the code as it was): the
  // number of rows, each row's key, kind, tool, words, status and times, and the counts.
  const said = L.rows.map((r) => [r.key, r.lk ?? r.kind, r.tool ?? "", r.text ?? "", r.status ?? "", r.start ?? "", r.dur ?? ""].join("|"));
  expect(said.slice(0, 3)).toEqual(["0:1|trh|||||", "tr:0:1:0|you||Add alt text to the product images||0|", "tr:0:1:1|tool|Read|||4000|2000"]);
  expect([said.length, createHash("sha256").update(said.join("\n")).digest("hex").slice(0, 16)]).toEqual([47, "6d283c83b1bc1084"]);
  const { turns, steps, calls, failed, input, model, tools, user, agent, tokens, worked } = L.totals;
  expect({ turns, steps, calls, failed, input, model, tools, user, agent, tokens, worked }).toEqual({ turns: 9, steps: 38, calls: 19, failed: 1, input: 9, model: 9, tools: 19, user: 8, agent: 1, tokens: 62418, worked: 158000 });
  expect(L.totals.fails).toEqual(["tr:0:5:3"]);
  expect(ledger.filterButtons(L.totals, 960).map((x) => x.count)).toEqual([9, 9, 19, 1, 8]);
  const built = ledgerBuild(b.sessions, { agent: b.agent().key });
  expect(built.rows.map((r) => r.key)).toEqual(L.rows.map((r) => r.key));
  expect(built.rows).toEqual(L.rows);
  expect(built.totals).toEqual(L.totals);
  for (const key of ["input", "model", "tools", "failed", "user"]) {
    const f = toggleFilter(ALL_ROWS, key);
    b.tfilter = f;
    expect(b.ledgerRows()).toEqual(filterRows(built.rows, f).rows);
  }
  expect(filterRows(built.rows, toggleFilter(ALL_ROWS, "failed")).n).toBe(L.totals.failed);
  expect(filterRows(built.rows, toggleFilter(ALL_ROWS, "user")).n).toBe(L.totals.user);
  expect(ledger.filterButtons(built.totals, 960).map((x) => x.count)).toEqual([L.totals.input, L.totals.model, L.totals.tools, L.totals.failed, L.totals.user]);
}, 60000);
