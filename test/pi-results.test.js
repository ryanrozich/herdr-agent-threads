// bun test: a Pi tool call's result reaches the Inspector's row: when the call started, how long
// it took, whether it failed and its result's first line. Pi's reader used to drop every
// toolResult line before jq, so the row had a tool name and nothing else. Made-up sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { ledgerTurn } from "../mods/agent-threads/core/ledger.js";

setDefaultTimeout(TEST_LIMIT_MS);

const core = join(import.meta.dir, "../mods/agent-threads/core");
// A PATH with every program this one has but the ones whose names match (as test/noperl.test.js).
function pathWithout(re) {
  const bin = mkdtempSync(join(tmpdir(), "threads-pi-results-"));
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) if (!re.test(n) && !existsSync(join(bin, n))) { try { symlinkSync(join(dir, n), join(bin, n)); } catch { /* a name taken meanwhile */ } }
  }
  return bin;
}
const noPerl = pathWithout(/^perl/);
const noPerlNoNode = pathWithout(/^(perl|node$|nodejs$)/);
const has = (bin, name) => spawnSync("sh", ["-c", `command -v ${name}`], { env: { ...process.env, PATH: bin } }).status === 0;
const events = (file, env = {}) => {
  const r = spawnSync("sh", [join(core, "extract.sh"), file, "0", String(1 << 22), "pi"], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: "0", ...env }, maxBuffer: 1 << 26 });
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.k !== "chunk" && e.k !== "file");
};

const at = (sec) => `2026-01-02T03:00:${String(sec).padStart(2, "0")}.000Z`;
const ms = (sec) => Date.parse(at(sec));
const line = (sec, message) => `${JSON.stringify({ type: "message", id: `e${sec}`, parentId: null, timestamp: at(sec), message: { ...message, timestamp: ms(sec) } })}\n`; // a message's time last, as Pi writes it
const text = (t) => ({ type: "text", text: t });
const call = (id, name, command) => ({ type: "toolCall", id, name, arguments: { command } });
const said = (sec, content, stopReason) => line(sec, { role: "assistant", content, model: "stub-1", stopReason, usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10 } });
const result = (sec, id, content, extra = {}) => line(sec, { role: "toolResult", toolCallId: id, toolName: "bash", content, details: {}, ...extra });
const long = "é😀\\\"x ".repeat(300);
// A result that begins with 90 lines that have no letter or digit, then its first line with one.
const RULES = `${"---\n \t\n".repeat(45)}  cart   total: 3  \nmore`;
// One turn whose results reach each branch: a passing one, a failed one, one with no isError,
// a plain string, a text cut at 600 characters, one with no text, one that begins with many lines with no
// word, and one with no call id.
function session() {
  const f = join(mkdtempSync(join(tmpdir(), "threads-pi-results-file-")), "2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000009.jsonl");
  writeFileSync(f, [
    `${JSON.stringify({ type: "session", version: 3, id: "00000000-0000-7000-8000-000000000009", timestamp: at(0), cwd: "/home/dev/shop" })}\n`,
    line(1, { role: "user", content: [text("Why does the cart test fail?")] }),
    said(2, [text("Running it."), call("c_ok", "bash", "ls"), call("c_fail|fc_1", "bash", "bun test cart"), call("c_unknown", "read", "x"), call("c_plain", "bash", "pwd"), call("c_long", "bash", "cat"), call("c_empty", "bash", "true"), call("c_rule", "bash", "make")], "toolUse"),
    result(5, "c_ok", [text("\n  src   tests\nmore")], { isError: false, durationMs: 40 }),
    result(9, "c_fail|fc_1", [text("1 fail\nexpected 3")], { isError: true, durationMs: 2350 }),
    result(10, "c_unknown", [text("export const total = 1;")]),
    result(11, "c_plain", "/home/dev/shop", { isError: false }),
    result(12, "c_long", [text(long)], { isError: false }),
    result(13, "c_empty", [], { isError: false }),
    result(14, "c_rule", [text(RULES)], { isError: false }),
    line(14, { role: "toolResult", content: [text("no id")], isError: true }),
    said(15, [text("It rounds tax per line.")], "stop"),
  ].join(""));
  return f;
}
const WANT = [
  ["c_ok", at(5), false, "src tests"],
  ["c_fail|fc_1", at(9), true, "1 fail"],
  ["c_unknown", at(10), null, "export const total = 1;"],
  ["c_plain", at(11), false, "/home/dev/shop"],
  ["c_long", at(12), false, `${[...long.replace(/\s+/g, " ")].slice(0, 79).join("")}…`],
  ["c_empty", at(13), false, undefined],
  ["c_rule", at(14), false, "cart total: 3"],
];
const xs = (ev) => ev.filter((e) => e.k === "x").map((e) => [e.id, e.ts, e.f, e.o]);

test("a Pi result gives its call's id, its time, whether it failed and its first line", () => {
  const ev = events(session());
  expect(xs(ev)).toEqual(WANT);
  // Each call has the time of the message that made it.
  expect(ev.filter((e) => e.k === "u").map((e) => e.ts)).toEqual(Array(7).fill(at(2)));
  // Nothing of a result past its first line leaves the file.
  expect(JSON.stringify(ev)).not.toContain("expected 3");
  expect(JSON.stringify(ev)).not.toContain("no id");
});

test("a result that begins with many lines with no word gives the same first line through jq and through Node", () => {
  const f = session();
  const rule = (ev) => ev.filter((e) => e.k === "x" && e.id === "c_rule").map((e) => e.o);
  expect(rule(events(f, { THREADS_NOJQ: "0" }))).toEqual(["cart total: 3"]);
  expect(rule(events(f, { THREADS_NOJQ: "1" }))).toEqual(["cart total: 3"]);
  // And with the whole result line read by jq, where no filter made it short.
  expect(rule(events(f, { PATH: noPerlNoNode }))).toEqual(["cart total: 3"]);
});

test("without perl, and with neither perl nor Node, the same events are read", () => {
  const f = session();
  const whole = events(f);
  expect(has(noPerl, "perl")).toBe(false);
  expect(events(f, { PATH: noPerl })).toEqual(whole);
  expect(events(f, { PATH: noPerl, THREADS_NOJQ: "1" })).toEqual(whole);
  expect([has(noPerlNoNode, "perl"), has(noPerlNoNode, "node")]).toEqual([false, false]);
  // jq then reads each whole result line: the same events, but a first line past the first
  // 600 characters of a result would be found there and not by the short line.
  expect(events(f, { PATH: noPerlNoNode })).toEqual(whole);
});

test("the Inspector's row for a Pi call has its start, how long it took, its failed mark and its result's first line", () => {
  const s = newSession("s", "pi.jsonl");
  for (const e of events(session())) apply(s, e);
  const rows = ledgerTurn(s, s.turns[0], 0).steps.filter((r) => r.tool);
  const by = Object.fromEntries(s.turns[0].steps.find((x) => x.k === "group").ids.map((id, i) => [id, s.turns[0].steps.find((x) => x.k === "group").info[i]]));
  // Of several calls of one answer, one whose result says how long it ran (durationMs) has that
  // time: c_ok ran beside the others, and c_fail's result was written as it ended, 4 s after c_ok's.
  expect([by.c_ok.at, by.c_ok.rt, by.c_ok.f, by.c_ok.o]).toEqual([ms(2), ms(2) + 40, false, "src tests"]);
  expect([by["c_fail|fc_1"].at, by["c_fail|fc_1"].rt, by["c_fail|fc_1"].f]).toEqual([ms(9) - 2350, ms(9), true]);
  expect(by.c_unknown.f).toBeNull();
  expect(rows.length).toBe(7);
  expect(rows.map((r) => [r.start, r.dur, r.failed])).toEqual([
    [1000, 40, false], [5650, 2350, true], [1000, 8000, false], [1000, 9000, false], [1000, 10000, false], [1000, 11000, false], [1000, 12000, false],
  ]);
  expect(rows.map((r) => r.out)).toEqual(WANT.map((w) => w[3]));
});
