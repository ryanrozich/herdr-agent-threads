// bun test: a pane closed, or replaced by a reload, while one of its tasks or timers waits.
// Herdr stops neither, and the close empties the pane's fields (forget), so whatever resumes
// afterwards must do nothing: a calls read that ended after its pane closed threw from the
// emptied calls map, and the test run reported it as an error between tests. On the render
// harness (test/render-harness.js), with small made-up transcripts.
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fixture, H, pane, settingsWrites, setup } from "./render-harness.js";
import { method, paneFiles } from "./pane-files.js";

setup();

const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
const IDS = ["toolu_c1", "toolu_c2", "toolu_c3"];

// A one-turn session of three tool calls, with their results in a real transcript for calls.sh.
async function callsPane() {
  const dir = mkdtempSync(join(tmpdir(), "threads-closed-pane-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000c.jsonl");
  const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content, s) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false }] } });
  const lines = [use(IDS[0], "Bash", { command: "bun test cart" }, 1), res(IDS[0], "12 pass", 3),
    use(IDS[1], "Bash", { command: "bun run lint" }, 4), res(IDS[1], "lint: clean", 5),
    use(IDS[2], "Read", { file_path: "src/cart.ts" }, 7), res(IDS[2], "export const total = 1;", 7)];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  v.debug = false;
  const s = newSession("00000000-0000-4000-8000-00000000000c", file);
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) },
    { k: "u", n: "Bash", id: IDS[0] }, { k: "u", n: "Bash", id: IDS[1] }, { k: "u", n: "Read", id: IDS[2] },
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  // The watch and command loops never end: only the tasks started from here on are waited for.
  cx.pending = [];
  cx.timers = [];
  return { v, cx, s, file };
}
// Waits for the tasks started since the pane was made, and gives what each one threw.
async function ended(cx) {
  const all = await Promise.allSettled(cx.pending);
  cx.pending = [];
  return all.filter((x) => x.status === "rejected").map((x) => String(x.reason?.message ?? x.reason));
}
// Runs every timer the pane asked for, whatever its delay, and gives what each one threw.
function timersRun(cx) {
  const thrown = [];
  for (let i = 0; i < 10 && cx.timers.length; i++) {
    const due = cx.timers;
    cx.timers = [];
    for (const x of due) { try { x.fn(cx); } catch (e) { thrown.push(String(e?.message ?? e)); } }
  }
  return thrown;
}
// What a closed pane holds: its mark, and nothing a late task or timer put back.
const left = (v) => Object.keys(v);

test("a calls read that ends after its pane closed does nothing", async () => {
  const { v, cx, file } = await callsPane();
  v.wantCalls(0, IDS);
  v.flushCalls(cx);
  cx.flush(0);
  // calls.sh is running: its read is the one task waiting.
  expect([cx.pending.length, v.callBusy, IDS.map((id) => v.calls.get(`${file}#${id}`)?.st)]).toEqual([1, true, ["wait", "wait", "wait"]]);
  v.close();
  expect(v.forgotten).toBe(true);
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
});

test("a calls read that ends in an open pane still lands", async () => {
  const { v, cx, file } = await callsPane();
  v.wantCalls(0, IDS);
  v.flushCalls(cx);
  cx.flush(0);
  expect(await ended(cx)).toEqual([]);
  expect([v.callBusy, IDS.map((id) => v.calls.get(`${file}#${id}`)?.out)]).toEqual([false, ["12 pass", "lint: clean", "export const total = 1;"]]);
});

test("a pane closed before the timer that starts its calls read runs reads nothing", async () => {
  const { v, cx } = await callsPane();
  v.wantCalls(0, IDS);
  v.flushCalls(cx);
  expect(cx.timers.length).toBe(1);
  v.close();
  const execs = H.log.length;
  expect(timersRun(cx)).toEqual([]);
  expect([cx.pending.length, H.log.length - execs, left(v)]).toEqual([0, 0, ["forgotten"]]);
});

test("the Trajectory detail's read that ends after its pane closed does nothing", async () => {
  const { v, cx, s, file } = await callsPane();
  const w = { key: `${file}#${IDS[0]}`, file, on: null, id: IDS[0], si: 0, at: 0, shell: true, tail: false };
  v.detailRead(cx, w, s.version, false);
  expect([cx.pending.length, v.calls.get(w.key)?.st]).toEqual([1, "wait"]);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
});

test("an image decode that ends after its pane closed does nothing", async () => {
  const { v, cx, file } = await callsPane();
  v.imgDue = [{ u: "u1", file, sid: "00000000-0000-4000-8000-00000000000c" }];
  v.flushImages(cx);
  cx.flush(0);
  expect([cx.pending.length, v.imgBusy]).toEqual([1, true]);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
});

test("a repo lookup that ends after its pane closed does nothing", async () => {
  const { v, cx } = await callsPane();
  v.links = [{ re: /#(\d+)/g, url: "https://example.test/{repo}/issues/$1", repo: true }];
  v.res = { ...v.res, cwd: "/w/shop" };
  v.remote = { key: null };
  v.lookRepo(cx);
  expect([cx.pending.length, v.repoLooking]).toEqual([1, true]);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
});

test("the timers a pane asked for do nothing once it closed", async () => {
  const { v, cx } = await callsPane();
  v.say("Copied", "copy", cx);
  v.rowSave({ k: 1, S: 0.5, ids: { chat: "p2" }, n: {} }, cx);
  v.pairSave({ k: 1, m: 400, p: 300, S: 0.5 }, cx);
  v.imgDue = [{ u: "u1", file: "/nowhere.jsonl", sid: "x" }];
  v.flushImages(cx);
  v.react(cx);
  expect(cx.timers.length).toBeGreaterThanOrEqual(4);
  const before = JSON.stringify(H.state.shared);
  v.close();
  expect(timersRun(cx)).toEqual([]);
  // No write to the window's shared maps under no terminal, and nothing started.
  expect([JSON.stringify(H.state.shared), cx.pending.length, left(v)]).toEqual([before, 0, ["forgotten"]]);
});

test("a settings change still waiting to be saved when its pane closes reaches the file", async () => {
  const { v, cx } = await callsPane();
  H.keepSettings = true;
  settingsWrites.length = 0;
  const hints = v.prefs.keyHints;
  const line = v.prefs.statusLine;
  // Two changes: the second waits for the first one's write.
  v.changePrefs({ keyHints: !hints }, cx);
  v.changePrefs({ statusLine: !line }, cx);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
  const last = JSON.parse(settingsWrites.at(-1));
  expect([settingsWrites.length, last.keyHints, last.statusLine]).toEqual([2, !hints, !line]);
});

test("a settings save refused as stale after its pane closed is made again over the file's text", async () => {
  const { v, cx } = await callsPane();
  H.keepSettings = true;
  H.settingsStale = true;
  settingsWrites.length = 0;
  const hints = v.prefs.keyHints;
  // An editor's save the pane has not read yet: the pane's write is refused as stale.
  H.recordFiles[v.prefsPath()] = JSON.stringify({ statusLine: !v.prefs.statusLine, mine: 7 });
  const want = !v.prefs.statusLine;
  v.changePrefs({ keyHints: !hints }, cx);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
  const last = JSON.parse(settingsWrites.at(-1));
  expect([settingsWrites.length, last.keyHints, last.statusLine, last.mine]).toEqual([1, !hints, want, 7]);
});

test("a settings save made after its pane closed is made again when another write gets there first", async () => {
  const { v, cx } = await callsPane();
  H.keepSettings = true;
  H.settingsStale = true;
  settingsWrites.length = 0;
  const hints = v.prefs.keyHints;
  // The file as the save first reads it, then as another pane's write left it before the save's
  // own write: that write is refused as stale, and the save reads the file again.
  let reads = 0;
  let text = JSON.stringify({ mine: 8 });
  Object.defineProperty(H.recordFiles, v.prefsPath(), { configurable: true, enumerable: true, get: () => (reads++ === 0 ? JSON.stringify({ mine: 7 }) : text), set: (x) => { text = x; } });
  v.changePrefs({ keyHints: !hints }, cx);
  v.close();
  expect(await ended(cx)).toEqual([]);
  expect(left(v)).toEqual(["forgotten"]);
  const last = JSON.parse(settingsWrites.at(-1));
  expect([settingsWrites.length, last.keyHints, last.mine]).toEqual([1, !hints, 8]);
});

test("a closed gallery or output viewer runs none of its timers, and a launcher finishes its own", async () => {
  const ran = [];
  for (const mode of ["gal", "outv", "launcher"]) {
    const { v, cx } = await callsPane();
    v[mode] = mode === "launcher" ? true : {};
    v.after(cx, 0, () => ran.push(mode));
    v.close();
    // Each keeps its fields (only a pane is emptied); the gallery and the viewer are marked closed.
    expect([Boolean(v.closed), v.forgotten, timersRun(cx)]).toEqual([mode !== "launcher", undefined, []]);
  }
  // The launcher's timers hold no view state, and they finish the launch's record.
  expect(ran).toEqual(["launcher"]);
});

test("a rule save that ends after its pane closed does nothing", async () => {
  const { v, cx } = await callsPane();
  const errors = [];
  const on = (e) => errors.push(String(e?.message ?? e));
  process.on("unhandledRejection", on);
  try {
    const chain = v.writeRules("senders", [], cx);
    v.close();
    await chain;
    expect(await ended(cx)).toEqual([]);
    // The save's own follow-up (it clears the pending list) runs after the save.
    await new Promise((r) => setTimeout(r, 0));
  } finally { process.off("unhandledRejection", on); }
  expect([errors, left(v)]).toEqual([[], ["forgotten"]]);
});

// Every one-shot timer in main.js goes through the pane's own after(), which is the one place
// that asks Herdr for it, and every task that waits checks for the close before it goes on.
// Some of the pane's methods are written in other files, and main.js hands the pane to
// functions in others still (test/pane-files.js reads every file main.js loads). One of those
// asking Herdr itself would miss after()'s check for the close, so they are read too.
// The call may go on over the next line, with a comment between: it is given as one line, from
// the start of the line it begins on to the end of the one it ends on.
const TIMER = /\.timer(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*\??\.(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*after\s*\(/g;
const timerAsks = (files) => files.flatMap(({ file, text }) => [...text.matchAll(TIMER)].map((m) => {
  const end = text.indexOf("\n", m.index + m[0].length);
  const said = m[0].replace(/\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|\s/g, "");
  return `${file}: ${`${text.slice(text.lastIndexOf("\n", m.index) + 1, m.index)}${said}${text.slice(m.index + m[0].length, end < 0 ? text.length : end)}`.trim()}`;
}));
test("main.js asks Herdr for a one-shot timer in one place only", () => {
  const files = paneFiles();
  const asks = timerAsks(files);
  expect(asks.length).toBe(1);
  // In the pane's own after(), whichever file that method is written in.
  expect(asks[0]).toBe(`${method("after")?.file}: ${method("after")?.text.split("\n")[0].trim()}`);
  expect(asks[0]).toContain("after(cx, ms, fn) {");
  // A second one is found in whichever of the files it is written.
  for (const f of files) {
    const more = files.map((x) => (x === f ? { ...x, text: `${x.text}\n    cx.timer.after(0, () => {});\n` } : x));
    expect(timerAsks(more).filter((a) => a !== asks[0])).toEqual([`${f.file}: cx.timer.after(0, () => {});`]);
  }
  // And one written over two lines, however the line is broken.
  for (const call of ["cx.timer\n      .after(0, () => {});", "cx.timer.\n      after(0, () => {});", "cx.timer // soon\n      .after(0, () => {});", "cx.timer. // soon\n      after(0, () => {});", "cx.timer /* soon */\n      .after(0, () => {});", "cx.timer\n      ?.after(0, () => {});"]) {
    const more = [{ file: "x.js", text: `a();\n    ${call}\nb();\n` }];
    expect(timerAsks(more)).toEqual([`x.js: cx.timer${call.includes("?") ? "?" : ""}.after(0, () => {});`]);
  }
});
