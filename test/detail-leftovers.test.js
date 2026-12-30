// bun test: what the Inspector's detail says and takes at its edges. The width of a detail beside
// the list in a pane of a part of a px, and what the output viewer says of a result that is all
// there: one exactly as long as the first read keeps, and one that ends with a line end. The
// length that settles it comes from calls.sh, through jq, Node and SQLite. Made-up calls only.
import { test, expect, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, makeCx, overlays, pane, rec, setup, theme, Threads, H } from "./render-harness.js";
import { detailFit, trajLayout, LIST_MIN } from "../mods/agent-threads/ledger.js";
import { chars, OUT_CAP } from "../mods/agent-threads/pages.js";

setup();
let views = [];
afterEach(() => { for (const v of views) { try { v.close(); } catch { /* closed already */ } } views = []; });

test("a detail beside the list never leaves it under 340 px, in a pane of a part of a px too", () => {
  const at = (w, px) => { const L = trajLayout(w, "right", true, px); return [L.detailW, L.listW]; };
  expect(at(900.5, 700)).toEqual([560, 340.5]);
  for (let w = 900; w < 903; w += 0.125) {
    const [detail, list] = at(w, 5000);
    expect([w, Number.isInteger(detail), list >= LIST_MIN, list < LIST_MIN + 1]).toEqual([w, true, true, true]);
  }
  // A width with room for it is the one asked for, to the nearest px.
  expect(at(1200, 400)).toEqual([400, 800]);
  expect([detailFit(1200.5, 419.5), detailFit(1200.5, 420.4)]).toEqual([420, 420]);
});

const CALLS = join(import.meta.dir, "../mods/agent-threads/core/calls.sh");
const has = (cmd) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
const WAYS = [...(has("jq") ? [{ THREADS_NOJQ: "0" }] : []), { THREADS_NOJQ: "1" }];
const TS = "2026-11-01T09:00:00.000Z";
// Results round the first read's end, each with a character of four bytes, so the length is
// counted in characters: one under, exactly as long, and one over.
const text = (n) => `\u{1F9EA}${"x".repeat(n - 1)}`;
const SIZES = [OUT_CAP - 1, OUT_CAP, OUT_CAP + 1];
function outOf(args, env) {
  const r = spawnSync("sh", [CALLS, ...args], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env }, maxBuffer: 64 * 1024 * 1024 });
  expect([r.status, r.stderr]).toEqual([0, ""]);
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.k === "out");
}
const LINES = {
  claude: (out) => [{ type: "user", timestamp: TS, message: { content: [{ type: "tool_result", tool_use_id: "s3.0", content: out }] } }],
  codex: (out) => [{ type: "response_item", timestamp: TS, payload: { type: "function_call_output", call_id: "s3.0", output: JSON.stringify({ output: out, metadata: { exit_code: 0 } }) } }],
  pi: (out) => [{ type: "message", timestamp: TS, message: { role: "toolResult", toolCallId: "s3.0", isError: false, content: [{ type: "text", text: out }] } }],
  antigravity: (out) => [{ type: "GENERIC", step_index: 4, status: "DONE", created_at: TS, content: out }],
};
function file(lines) {
  const f = join(mkdtempSync(join(tmpdir(), "threads-detail-leftovers-")), "00000000-0000-4000-8000-0000000000aa.jsonl");
  writeFileSync(f, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return f;
}

test("a result that fills the first read says how long the whole of it is, and a shorter one says nothing", () => {
  for (const [harness, make] of Object.entries(LINES)) {
    for (const n of SIZES) {
      const f = file(make(text(n)));
      for (const env of WAYS) {
        const out = outOf([f, harness, "s3.0"], env);
        expect([harness, n, chars(out.out), out.chars]).toEqual([harness, n, Math.min(n, OUT_CAP), n >= OUT_CAP ? n : undefined]);
        // The export and the session server's paged detail read the whole result: they are as before.
        for (const w of ["1", "2"]) expect([harness, n, w, "chars" in outOf([f, harness, "s3.0"], { ...env, THREADS_WHOLE: w })]).toEqual([harness, n, w, false]);
      }
    }
  }
}, 120000);

// One OpenCode call whose result is out, in a database of its first form or its second.
function opencode(form, out) {
  const sid = "ses_leftovers1";
  const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
  const path = join(mkdtempSync(join(tmpdir(), "threads-detail-leftovers-oc-")), "opencode.db");
  const db = new Database(path);
  const time = { start: T0, end: T0 + 100, created: T0, completed: T0 + 100 };
  if (form === 2) {
    db.run("create table session_v2 (id text primary key, directory text, title text)");
    db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
    db.run("insert into session_message values ('msg_a1', ?, 'assistant', 3, ?, ?, ?)", [sid, T0, T0, JSON.stringify({ content: [{ type: "tool", id: "call_1", name: "bash", time, state: { status: "completed", input: { command: "cat log" }, content: [{ type: "text", text: out }] } }] })]);
  } else {
    db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
    db.run("create table part (id text primary key, message_id text, session_id text, data text)");
    db.run("insert into message values ('msg_a1', ?, ?, ?)", [sid, T0, JSON.stringify({ role: "assistant" })]);
    db.run("insert into part values ('prt_1', 'msg_a1', ?, ?)", [sid, JSON.stringify({ type: "tool", tool: "bash", callID: "call_1", state: { status: "completed", input: { command: "cat log" }, output: out, time } })]);
  }
  db.close();
  return `${path}#${sid}`;
}

test("an OpenCode result does the same, in both forms of its database", () => {
  for (const form of [1, 2]) {
    for (const n of SIZES) {
      const f = opencode(form, text(n));
      const out = outOf([f, "opencode", "call_1"], {});
      expect([form, n, chars(out.out), out.chars, out.lines, out.ms]).toEqual([form, n, Math.min(n, OUT_CAP), n >= OUT_CAP ? n : undefined, 1, 100]);
      // Each field the line had is there still, an unknown one as null.
      expect(Object.keys(out).slice(0, 7)).toEqual(["id", "k", "ts", "err", "out", "lines", "ms"]);
      expect(out.err).toBe(null);
      for (const w of ["1", "2"]) expect([form, n, w, "chars" in outOf([f, "opencode", "call_1"], { THREADS_WHOLE: w })]).toEqual([form, n, w, false]);
    }
  }
}, 60000);

// The output viewer on a call whose result is out: what it was opened with, and its words.
// The call is read as the Chat reads it, or with detail as the Inspector's detail does.
async function viewer(out, { detail = false } = {}) {
  const { v, cx } = await pane(fixture("--only", "1"));
  views.push(v);
  v.debug = false;
  const f = file([{ type: "assistant", timestamp: TS, message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "toolu_v1", name: "Bash", input: { command: "cat log" } }] } },
    { type: "user", timestamp: TS, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_v1", content: out, is_error: false }] } }]);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const s = newSession("00000000-0000-4000-8000-0000000000aa", f);
  for (const e of [{ k: "p", o: "human", t: "Read the log", ts: TS }, { k: "u", n: "Bash", id: "toolu_v1" }, { k: "t", t: "Read." }, { k: "d", ms: 1000, ts: TS }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  cx.timers = [];
  if (detail) v.detailRead(cx, { key: v.callKey(s, "toolu_v1"), file: f, id: "toolu_v1", on: null, shell: true }, s.version, false);
  else {
    v.wantCalls(0, ["toolu_v1"]);
    v.flushCalls(cx);
  }
  cx.flush(0);
  await Promise.all(cx.pending);
  const open = () => {
    const n = overlays.length;
    expect(v.openOutput({ si: 0, id: "toolu_v1", key: "0:1", no: 1, name: "Bash" })).toBe(true);
    expect(overlays.length).toBe(n + 1);
    const output = overlays.at(-1).props.output;
    H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov9", output } };
    const g = new Threads();
    views.push(g);
    const gcx = makeCx();
    g.init(H.state.props, gcx);
    const said = frame(g, gcx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
    return { output, said, note: said.some((x) => /not shown here/.test(x)) };
  };
  return { v, open, entry: () => v.callEntry(0, "toolu_v1"), set: (c) => v.calls.set(v.callKey(s, "toolu_v1"), { ...v.callEntry(0, "toolu_v1"), ...c }) };
}

test("the output viewer says more is not shown only of a result that has more", async () => {
  // Exactly as long as the first read keeps: all of it is there.
  const exact = (await viewer(text(OUT_CAP))).open();
  expect([exact.output.more, exact.note, exact.said.includes("1 line")]).toEqual([false, false, true]);
  // One character less is whole with no length given, though JavaScript counts its emoji as two.
  const under = await viewer(text(OUT_CAP - 1));
  expect([under.entry().chars, under.open().output.more]).toEqual([null, false]);
  // One character more is cut.
  const cut = (await viewer(text(OUT_CAP + 1))).open();
  expect([cut.output.more, cut.note, cut.said.includes("1 line in the first 24 KB")]).toEqual([true, true, true]);
  // A short one that ends with a line end is all there too: the line count of the whole result
  // has the empty line after it, which is no line left out.
  const ends = (await viewer("one\ntwo\n")).open();
  expect([ends.output.lines, ends.output.total, ends.note, ends.said.includes("2 lines")]).toEqual([2, 2, false, true]);
  // One with whole lines left out says how many it has.
  const long = Array.from({ length: 5000 }, (_, i) => `row ${i} of the log`).join("\n");
  const lines = (await viewer(long)).open();
  expect([lines.output.total, lines.output.more, lines.note]).toEqual([5000, true, true]);
}, 60000);

test("the viewer opened from the Inspector knows the whole length too", async () => {
  const p = await viewer(text(OUT_CAP), { detail: true });
  expect([p.entry().whole != null, p.entry().chars]).toEqual([true, OUT_CAP]);
  expect(p.open().note).toBe(false);
  const cut = await viewer(text(OUT_CAP + 1), { detail: true });
  expect(cut.open().note).toBe(true);
}, 60000);

// SQLite counts half of a surrogate pair as one character and gives it back as three, and it
// stops counting at a NUL: neither makes a cut result look whole.
test("a cut OpenCode result with an odd character is never called all there", async () => {
  const { v, open, set } = await viewer("made up");
  expect(open().note).toBe(false);
  const odd = { half: `\ud83d${"x".repeat(OUT_CAP - 1)}yy`, nul: `${"x".repeat(OUT_CAP)}\u0000${"y".repeat(5000)}` };
  for (const form of [1, 2]) {
    for (const [name, out] of Object.entries(odd)) {
      const got = outOf([opencode(form, out), "opencode", "call_1"], {});
      set({ out: got.out, lines: got.lines, chars: got.chars ?? null });
      expect([form, name, open().output.more]).toEqual([form, name, true]);
    }
    // One with such a half that is all there is not called cut.
    const all = outOf([opencode(form, `\ud83d${"x".repeat(OUT_CAP - 1)}`), "opencode", "call_1"], {});
    set({ out: all.out, lines: all.lines, chars: all.chars ?? null });
    expect([form, open().output.more]).toEqual([form, false]);
    // Nor is one that has the letters of a NUL's escape and no NUL.
    const letters = `\\u0000${"x".repeat(OUT_CAP - 6)}`;
    expect(outOf([opencode(form, letters), "opencode", "call_1"], {})).toMatchObject({ out: letters, chars: OUT_CAP });
  }
  expect(v.outputOpened).toBeTruthy();
}, 60000);

// The Chat's box of the same result counts its lines as the viewer does. saysOf: a row's words.
const saysOf = (v, r) => {
  H.rec = [];
  try { v.partContent(theme, r, false); return rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); } finally { H.rec = null; }
};
test("the row that opens the viewer counts the lines as the viewer does, and a short result has no such row for its last line end", async () => {
  const rows = async (out) => {
    const p = await viewer(out);
    p.v.open = new Set(["0:1"]);
    p.v.lineOpen.add("0:1");
    p.v.lineTouched.add("0:1");
    p.v.setGroup("0:1:0", true);
    p.v.callOpen.add("0:1:0:0");
    frame(p.v, makeCx());
    const list = p.v.rows();
    expect(list.filter((r) => r.kind === "cout").length).toBe(1);
    return { ...p, link: list.find((r) => r.kind === "oall") ?? null };
  };
  expect((await rows("one\ntwo\nthree\n")).link).toBeNull();
  const long = await rows(`${Array.from({ length: 450 }, (_, i) => `row ${i}`).join("\n")}\n`);
  expect([long.link.view, long.link.total, long.open().output.total]).toEqual([true, 450, 450]);
  expect(saysOf(long.v, long.link)).toContain("Open all 450 lines in a viewer");
  // A line longer than the box keeps is whole in the viewer only, with a last line end or not.
  for (const end of ["", "\n"]) {
    const wide = await rows(`${"y".repeat(10000)}${end}`);
    expect([wide.link?.view, wide.link?.total, wide.open().output.text.length]).toEqual([true, 1, 10000 + end.length]);
    expect(saysOf(wide.v, wide.link)).toContain("Open the line in a viewer");
    expect((await rows(`${"y".repeat(2000)}${end}`)).link?.view).toBeFalsy();
  }
  // One that is cut goes by the whole result's count, as the viewer does.
  const cut = await rows(Array.from({ length: 5000 }, (_, i) => `row ${i} of the log`).join("\n"));
  expect([cut.link.view, cut.link.total, cut.open().output.total]).toEqual([true, 5000, 5000]);
}, 60000);

test("a result with no length, from a script of before, is not said to be all there", async () => {
  const p = await viewer(text(OUT_CAP));
  expect(p.entry().chars).toBe(OUT_CAP);
  p.set({ chars: null });
  const old = p.open();
  expect([old.output.more, old.note]).toEqual([true, true]);
}, 60000);
