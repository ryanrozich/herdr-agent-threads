// bun test: the session server's own reader (server/extract.js) against core/extract.sh, which it
// stands in for, on made-up transcripts, and what following a session costs: the processes
// started for each line written, and the pushes a burst of lines makes. The counts come from
// stand-ins on the server's PATH that log their name and run the real program.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modDir, refBuild, sessionDiff } from "./server-harness.js";
import * as idx from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const { createServer, readTo, restartSession } = idx;
const READ_GAP_MS = idx.READ_GAP_MS ?? 250;
// Loaded in the tests, so on a commit without the file each fails by itself.
const reader = () => import("../mods/agent-threads/server/extract.js");
const hasJq = spawnSync("sh", ["-c", "command -v jq && command -v perl"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "threads-extract-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ok, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await ok()) return true;
  return false;
}

const J = JSON.stringify;
const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, i)).toISOString();
let k = 0;
const user = (content, more = {}) => J({ type: "user", message: { role: "user", content }, uuid: uuid(++k), timestamp: at(k), ...more });
const said = (content, more = {}) => J({ type: "assistant", message: { id: `msg_${++k}`, model: "stub-1", role: "assistant", content, stop_reason: "tool_use", usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 5 }, ...more }, uuid: uuid(k), timestamp: at(k) });
const text = (t) => ({ type: "text", text: t });
const call = (id, input = { command: "ls -la\n\t/w" }) => ({ type: "tool_use", id, name: "Bash", input });
const result = (id, content, more = {}) => user([{ type: "tool_result", tool_use_id: id, content, ...more }]);
const raw = (id, body) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"${id}","content":"${body}"}]},"timestamp":"${at(++k)}"}`;

// One of each kind of line Claude Code writes, and the awkward ones. Both readers take them all.
const LINES = [
  user("Fix the build"),
  user([text("With an image"), { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }], { imagePasteIds: [1] }),
  user("<command-name>/review</command-name><command-args>42</command-args>"),
  user("<local-command-stdout>x</local-command-stdout>"),
  user("[Request interrupted by user]"),
  user("<task-notification><task-id>a1</task-id><status>completed</status><duration_ms>12</duration_ms></task-notification>", { origin: { kind: "task-notification" } }),
  user("From a teammate", { origin: { kind: "peer", name: "reviewer" } }),
  user("tick", { isMeta: true, parentUuid: uuid(1), turnOrigin: "scheduled" }),
  user("summary", { isCompactSummary: true }),
  user("side", { isSidechain: true }),
  user("Unicode: é ü 漢字 😀 👩‍👩‍👧 \u2028 \u2029 \u0085 \ufeff \u0000 \u007f \\ \" / \t end"),
  user("crlf at the end").replace(/$/, "\r"),
  said([text("On it."), call("t1")]),
  said([{ type: "thinking", thinking: "hmm" }, call("t2", { file_path: "/w/é.js", note: "😀".repeat(200) })]),
  said([text("Done. ✅")], { stop_reason: "end_turn" }),
  said([text("API Error")], { model: "<synthetic>" }),
  said("not a list"),
  result("t1", "  first   line\nsecond", { is_error: true }),
  result("t2", [text(`${"word ".repeat(300)}`)]),
  user([{ type: "tool_result", tool_use_id: "t3", content: "x" }, { type: "tool_result", tool_use_id: "t4", content: "y" }]),
  user([{ type: "tool_result", tool_use_id: "t5", content: "launched" }], { toolUseResult: { agentId: "agent-1", status: "async_launched", resolvedModel: "stub-1" } }),
  // A result's text cut at 600 characters inside an accent, an emoji, an escape and a pair.
  raw("c1", `${"é".repeat(299)}a${"é".repeat(40)}`),
  raw("c2", `a${"😀".repeat(200)}`),
  raw("c3", `${"a".repeat(597)}\\u00e9tail`),
  raw("c4", `${"a".repeat(599)}\\ud83d\\ude00tail`),
  raw("c5", `${"a".repeat(597)}\\\\\\\\u00e9`),
  user("An escaped pair \\ud83d\\ude00").replaceAll("\\\\ud", "\\ud"),
  // Text about an escape, its backslash escaped too, is no half of an emoji.
  user("Talk of \\ud83d and \\ude00, and after a real one: \\\\\ud83d\ude00"),
  user("PAIR then \\ude00").replace("PAIR", "\\\\\\ud83d\\ude00"),
  // Numbers where text goes, as Claude Code writes them.
  said([call("t6", { query: 42 }), call("t7", { pattern: { a: [1, 2.5, -3], b: "1.0 \\" } }), text(7)]),
  J({ type: "system", subtype: "turn_duration", durationMs: 1500, timestamp: at(1) }),
  J({ type: "system", subtype: "stop_hook_summary", timestamp: at(1) }),
  J({ type: "system", subtype: "compact_boundary", timestamp: at(1) }),
  J({ type: "attachment", attachment: { type: "queued_command", prompt: "queued", origin: { kind: "human" } }, uuid: uuid(90), timestamp: at(2) }),
  J({ type: "attachment", attachment: { type: "diagnostics", text: "left out" } }),
  J({ type: "custom-title", customTitle: "A title" }),
  J({ type: "agent-name", agentName: "reviewer" }),
  J({ type: "last-prompt", lastPrompt: "left out" }),
  J({ type: "file-history-snapshot", snapshot: {} }),
  "", "   ", "[1,2]", "null", '"a string"', "17",
];
// Whole lines this reader leaves to the script, as bytes: each reads there as it does today.
const LEFT = {
  "not JSON": Buffer.from("not json"),
  "two lines run together": Buffer.from(`${LINES[0].slice(0, 40)}${LINES[0]}`),
  "a tab as it is in a string": Buffer.from('{"type":"user","message":{"content":"a\tb"}}'),
  "bytes that are no character": Buffer.concat([Buffer.from('{"type":"user","message":{"content":"bad '), Buffer.from([0xff, 0xc3, 0x28, 0xe2, 0x82]), Buffer.from('"}}')]),
  "a NUL": Buffer.from('{"type":"user","message":{"content":"a\0b"}}'),
  "half an emoji": Buffer.from('{"type":"user","message":{"content":"half \\ud83d here"}}'),
  "the other half": Buffer.from('{"type":"user","message":{"content":"half \\ude00 here"}}'),
  "half an emoji after an escaped backslash": Buffer.from('{"type":"user","message":{"content":"half \\\\\\ud83d here"}}'),
  "two halves with a backslash between": Buffer.from('{"type":"user","message":{"content":"\\ud83d\\\\\\ude00"}}'),
  "a number too large for a double": Buffer.from('{"type":"system","subtype":"turn_duration","durationMs":1e309}'),
  "a small number as text": Buffer.from('{"type":"user","message":{"content":[{"type":"text","text":1e-7}]}}'),
  "a number over 1e21 in a call": Buffer.from('{"type":"assistant","message":{"content":[{"type":"tool_use","id":"n1","name":"Q","input":{"query":1e+21}}]}}'),
  "a number with a last zero as text": Buffer.from('{"type":"user","message":{"content":[{"type":"text","text":1.50}]}}'),
  "a long number in a call's object": Buffer.from('{"type":"assistant","message":{"content":[{"type":"tool_use","id":"n2","name":"Q","input":{"query":{"id":123456789012345678}}}]}}'),
  "a message jq stops on": Buffer.from('{"type":"user","message":"text"}'),
};

let files = 0;
function fileOf(...parts) {
  const f = join(dir, `s${++files}.jsonl`);
  writeFileSync(f, Buffer.concat(parts.map((p) => Buffer.from(p))));
  return f;
}
const env = { ...process.env, THREADS_NOJQ: "0" };
const values = (out) => out.split("\n").filter(Boolean).map((l) => J(JSON.parse(l)));
function script(file, offset, max) {
  const r = spawnSync("sh", [join(modDir, "core/extract.sh"), file, String(offset), String(max)], { encoding: "utf8", env, maxBuffer: 1 << 28 });
  return { code: r.status, lines: r.status === 0 ? values(r.stdout) : null };
}
// The two readers' output for one read, which must be the same; gives it back.
async function same(file, offset, max = 2 * 1024 * 1024) {
  const { extractChunk } = await reader();
  const out = await extractChunk({ file, offset, max, harness: "claude", env, ms: 60000 });
  expect(out).not.toBeNull();
  const got = values(out);
  expect(got).toEqual(script(file, offset, max).lines);
  return got.map((l) => JSON.parse(l));
}
// A made-up run of numbers in 0..1, the same each time.
function random(seed) {
  let r = seed;
  return () => { r = (r * 1103515245 + 12345) & 0x7fffffff; return r / 0x7fffffff; };
}

test("both readers give the same output for each kind of line, after a first line and as the first", async () => {
  if (!hasJq) return;
  const first = `${LINES[0]}\n`;
  for (const l of LINES) await same(fileOf(first, `${l}\n`), Buffer.byteLength(first));
  const all = await same(fileOf(`${LINES.join("\n")}\n`), 0);
  expect(all[0].head).toBe(uuid(1));
  // It is not that both read nothing.
  expect(new Set(all.map((e) => e.k)).size).toBeGreaterThan(12);
}, 120000);

test("both readers give the same output for mixed files, from any offset, with a last line still being written", async () => {
  if (!hasJq) return;
  const rnd = random(7);
  const pick = (n) => Math.floor(rnd() * n);
  for (let i = 0; i < 25; i++) {
    const parts = Array.from({ length: 2 + pick(12) }, () => Buffer.from(`${LINES[pick(LINES.length)]}\n`));
    // A last line cut anywhere, also within a character.
    if (i % 2) { const l = Buffer.from(LINES[pick(LINES.length)]); parts.push(l.subarray(0, pick(l.length))); }
    const f = fileOf(...parts);
    const size = statSync(f).size;
    // From a line's start, from the top with a chunk that ends anywhere, and at the end.
    const line = parts.slice(0, 1 + pick(parts.length - 1)).reduce((n, p) => n + p.length, 0);
    await same(f, line);
    await same(f, 0, 1 + pick(size));
    await same(f, size);
  }
}, 120000);

test("both readers give the same output for a missing file, an empty one, one with no whole line, and one that shrank", async () => {
  if (!hasJq) return;
  expect(await same(join(dir, "none.jsonl"), 0)).toEqual([{ k: "missing" }]);
  await same(join(dir, "none.jsonl"), 500);
  await same(fileOf(""), 0);
  expect((await same(fileOf(LINES[0].slice(0, 60)), 0))[1].used).toBe(0);
  await same(fileOf(`${LINES[0]}\n`), 5000);
}, 60000);

test("both readers give the same output for long reads: long lines, a chunk that ends in a line, and one whose events are over the ceiling", async () => {
  if (!hasJq) return;
  const { HERE_MAX } = await reader();
  const long = user(`${"é漢😀 ".repeat(100000)}`);
  expect(Buffer.byteLength(long)).toBeGreaterThan(HERE_MAX);
  const f = fileOf(`${LINES.join("\n")}\n${long}\n${result("t9", "z".repeat(700000))}\n${LINES.join("\n")}\n`);
  expect((await same(f, 0)).at(-1)).toBeTruthy();
  // Cut inside the long line: the whole lines before it, then none until the chunk is longer.
  const before = Buffer.byteLength(`${LINES.join("\n")}\n`);
  expect((await same(f, 0, before + 400000))[1].used).toBe(before);
  expect((await same(f, before, 400000))[1].used).toBe(0);
  const dense = fileOf(`${Array.from({ length: 60 }, () => said([text("x".repeat(150000))])).join("\n")}\n`);
  expect((await same(dense, 0, 16 * 1024 * 1024))[1].cut).toBe(true);
}, 120000);

test("what this reader does not read as the script does is left to the script", async () => {
  const { extractChunk } = await reader();
  const read = (file, more = {}) => extractChunk({ file, offset: 0, max: 1 << 21, harness: "claude", env: {}, ms: 60000, ...more });
  for (const [name, bytes] of Object.entries(LEFT)) expect([name, await read(fileOf(`${LINES[0]}\n`, bytes, "\n"))]).toEqual([name, null]);
  const f = fileOf(`${LINES[0]}\n`);
  expect(await read(f)).toContain('"k":"p"');
  for (const harness of ["codex", "pi", "cursor", "antigravity", "opencode"]) expect(await read(f, { harness })).toBeNull();
  for (const name of ["THREADS_SCRIPT_READ", "THREADS_SIDECHAIN", "THREADS_LINE_MAX"]) expect(await read(f, { env: { [name]: "1" } })).toBeNull();
  expect(await read(dir)).toBeNull();
  // A line jq stops on is an error only as the last one, as with the script.
  expect(await read(fileOf(LEFT["a message jq stops on"], `\n${LINES[0]}\n`))).toContain('"k":"p"');
}, 60000);

test("a session read by the server is the one the scripts build, with lines left to the script among them, whole and then line by line", async () => {
  if (!hasJq) return;
  const f = fileOf(`${LINES.join("\n")}\n`);
  const e = { file: f, harness: "claude", env, runMs: 60000, s: newSession(f, f) };
  e.s.senders = null;
  await readTo(e, { restart: restartSession });
  // Not the NUL (grep takes the whole chunk for binary and the script then reads none of it) or
  // the line jq stops on (an error while it is the last line): what the script does with those
  // depends on where a chunk ends.
  const kinds = Object.entries(LEFT).filter(([name]) => name !== "a NUL" && name !== "a message jq stops on").map(([, b]) => b);
  const more = kinds.flatMap((b, i) => [Buffer.from(`${LINES[i]}\n`), Buffer.concat([b, Buffer.from("\n")])]);
  for (const b of more) { appendFileSync(f, b); await readTo(e, { restart: restartSession }); }
  expect(e.s.offset).toBe(statSync(f).size);
  const ref = refBuild(f, "claude", { env });
  // Read in one go there and in many here: the same turns but for their versions.
  const strip = (s) => J(s.turns, (key, v) => (key === "v" || key === "dv" ? undefined : v));
  expect(strip(e.s)).toBe(strip(ref));
  const g = { ...e, s: Object.assign(newSession(f, f), { senders: null }) };
  await readTo(g, { restart: restartSession });
  expect(sessionDiff(g.s, ref)).toBeNull();
}, 120000);

// A server whose every program is a stand-in that logs its name first.
const PROGRAMS = ["sh", "perl", "jq", "grep", "head", "tail", "wc", "cat", "cut", "dd", "dirname", "mktemp", "rm", "tr", "node"];
function counted(more = {}) {
  const bin = mkdtempSync(join(dir, "bin-"));
  const log = join(bin, "log");
  writeFileSync(log, "");
  mkdirSync(join(bin, "b"));
  for (const p of PROGRAMS) {
    const real = Bun.which(p);
    if (!real) continue;
    writeFileSync(join(bin, "b", p), `#!/bin/sh\necho ${p} >> "${log}"\nexec "${real}" "$@"\n`);
    chmodSync(join(bin, "b", p), 0o755);
  }
  const srv = createServer({ env: { ...env, PATH: `${join(bin, "b")}:${process.env.PATH}`, ...more } });
  servers.push(srv);
  return { srv, started: () => readFileSync(log, "utf8").split("\n").filter(Boolean).length };
}
// A pane's subscription: every event is taken as it comes.
function follow(srv, file) {
  const pushes = [];
  let sub = null;
  const take = () => { for (let ev = sub?.take(); ev; ev = sub.take()) pushes.push({ at: performance.now(), ...ev }); };
  sub = srv.subscribe({ file, harness: "claude", cursor: null }, take);
  take();
  return { pushes, close: () => sub.close(), text: () => pushes.map((p) => p.ok).join("\n") };
}

test("a line an agent writes starts no process, and a session opened starts none", async () => {
  const f = fileOf(`${LINES.join("\n")}\n`);
  const c = counted();
  const pane = follow(c.srv, f);
  expect(await until(() => pane.pushes.length > 0)).toBe(true);
  const N = 5;
  for (let i = 0; i < N; i++) {
    appendFileSync(f, `${user(`Line number ${i} here`)}\n`);
    expect(await until(() => pane.text().includes(`Line number ${i} here`))).toBe(true);
  }
  expect(c.started() / N).toBe(0);
  pane.close();
}, 60000);

test("with the switch for the script, the same lines go through it, about a dozen programs each", async () => {
  if (!hasJq) return;
  const f = fileOf(`${LINES[0]}\n`);
  const c = counted({ THREADS_SCRIPT_READ: "1" });
  const pane = follow(c.srv, f);
  expect(await until(() => pane.pushes.length > 0)).toBe(true);
  const before = c.started();
  appendFileSync(f, `${user("Through the script")}\n`);
  expect(await until(() => pane.text().includes("Through the script"))).toBe(true);
  expect(c.started() - before).toBeGreaterThan(8);
  pane.close();
}, 60000);

test("a burst of lines is pushed while it goes on, a few pushes a second and not one a line, and all of it arrives", async () => {
  const f = fileOf(`${LINES[0]}\n`);
  const c = counted();
  const pane = follow(c.srv, f);
  expect(await until(() => pane.pushes.length > 0)).toBe(true);
  await sleep(READ_GAP_MS + 100);
  const from = pane.pushes.length;
  const t0 = performance.now();
  // Over 3 s, so that it holds where the system sends no file events (a home on a linked drive) and
  // the server looks once a second.
  const N = 200;
  for (let i = 0; i < N; i++) { appendFileSync(f, `${user(`Burst line ${i} end`)}\n`); await sleep(15); }
  const took = performance.now() - t0;
  const during = pane.pushes.length - from;
  expect(during).toBeGreaterThanOrEqual(2);
  expect(await until(() => pane.text().includes(`Burst line ${N - 1} end`))).toBe(true);
  expect(pane.pushes.length - from).toBeLessThanOrEqual(Math.ceil(took / READ_GAP_MS) + 2);
  pane.close();
}, 60000);

test("a long read leaves the server free to answer meanwhile", async () => {
  const { extractChunk, extractSync } = await reader();
  const line = `${said([text("word ".repeat(300)), call("t1")])}\n${result("t1", "y".repeat(3000))}\n`;
  const f = fileOf(line.repeat(3000));
  const ask = { file: f, offset: 0, max: 16 * 1024 * 1024, harness: "claude" };
  let turns = 0;
  let going = true;
  const spin = () => { turns++; if (going) setImmediate(spin); };
  setImmediate(spin);
  const out = await extractChunk({ ...ask, env: {}, ms: 60000 });
  going = false;
  // The loop went round while the chunk was read: read in one go here it would once or twice.
  expect(turns).toBeGreaterThan(20);
  expect(out).toBe(extractSync(ask));
}, 60000);

test("a long read that takes too long is let go, for the script to do", async () => {
  const { extractChunk } = await reader();
  const f = fileOf(`${said([text("word ".repeat(300))])}\n`.repeat(8000));
  const ask = { file: f, offset: 0, max: 16 * 1024 * 1024, harness: "claude", env: {} };
  expect(await extractChunk({ ...ask, ms: 1 })).toBeNull();
  expect(await extractChunk({ ...ask, ms: 60000 })).toContain('"k":"chunk"');
}, 60000);
