// Made-up Pi session files for the tests, in the shape Pi 1.12.0 writes: each line's own keys, then a
// message's, in Pi's order. A test names its lines by the second they are written at.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nojq from "../mods/agent-threads/server/nojq.js";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { ledgerTurn, sessionHasEnds, turnRunning } from "../mods/agent-threads/core/ledger.js";

const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
export const at = (sec) => new Date(Date.parse("2026-01-02T03:00:00.000Z") + Math.round(sec * 1000)).toISOString();
export const ms = (sec) => Date.parse(at(sec));
export const text = (t) => ({ type: "text", text: t });
export const call = (id, command, name = "bash") => ({ type: "toolCall", id, name, arguments: typeof command === "string" ? { command } : command });

export const entry = (sec, type, fields, id = `e${sec}`) => ({ type, id, parentId: null, timestamp: at(sec), ...fields });
export const message = (sec, m, id) => entry(sec, "message", { message: { ...m, timestamp: ms(sec) } }, id);
export const user = (sec, t) => message(sec, { role: "user", content: [text(t)] });
const used = (tokens) => ({ input: tokens, output: tokens, cacheRead: 0, cacheWrite: 0, totalTokens: 2 * tokens });
export const said = (sec, content, stopReason = "stop", extra = {}) => message(sec, {
  role: "assistant", content: content.map((c) => (typeof c === "string" ? text(c) : c)), api: "openai-completions", provider: "stub", model: "stub-1",
  usage: used(stopReason === "error" || stopReason === "aborted" ? 0 : 10), stopReason, ...extra,
});
export const failed = (sec, content = [], errorMessage = "503: overloaded") => said(sec, content, "error", { errorMessage });
export const result = (sec, id, t = "ok", extra = {}) => message(sec, { role: "toolResult", toolCallId: id, toolName: "bash", content: [text(t)], isError: false, ...extra }, `r-${id}`);
// Pi leaves the response of second `of` out of what the model sees.
export const omit = (sec, of) => entry(sec, "context_edit", { targetId: `e${of}`, replacement: null }, `o${sec}`);
export const shortened = (sec) => entry(sec, "compaction", { summary: "Shelves were listed.", firstKeptEntryId: "e1", tokensBefore: 2826, details: { readFiles: [], modifiedFiles: [] }, fromHook: false });

export function file(lines) {
  const f = join(mkdtempSync(join(tmpdir(), "threads-pi-session-")), "2026-01-02T03-00-00-000Z_00000000-0000-7000-8000-000000000012.jsonl");
  const head = { type: "session", version: 3, id: "00000000-0000-7000-8000-000000000012", timestamp: at(0), cwd: "/home/dev/shop" };
  writeFileSync(f, [head, ...lines].map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join(""));
  return f;
}
// The extractor's output for a part of a file, as events. jq: false for the reader with no jq.
export function events(f, { jq = true, reasoning = false, env = {}, all = false } = {}) {
  const r = spawnSync("sh", [extractor, f, "0", String(1 << 24), "pi", ...(reasoning ? ["reasoning"] : [])], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: jq ? "0" : "1", ...env }, maxBuffer: 1 << 26 });
  const out = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return all ? out : out.filter((e) => e.k !== "chunk" && e.k !== "file");
}
export function applied(evs, s = newSession("s", "pi.jsonl")) {
  for (const e of evs) apply(s, e);
  s.loaded = true;
  return s;
}
// A session read by both readers, which must say the same.
export function both(lines, opts = {}) {
  const f = file(lines);
  const a = events(f, opts);
  const b = events(f, { ...opts, jq: false });
  return { a, b, s: applied(a) };
}
// One line's events, by the same reader with no jq, in this process: a file read line by line.
export function lineEvents(l) {
  const short = nojq.BYTES["pre-pi"]([], {})(`${JSON.stringify(l)}\n`);
  return nojq.runLines("extract-pi", `${JSON.stringify(short.trimEnd())}\n`, {}).out.map((x) => JSON.parse(x));
}
// The newest turn's rows as the Inspector has them while the agent is there.
export function rowsOf(s, turn = s.turns.at(-1)) {
  const going = turnRunning({ followed: true, alive: true, open: turn === s.turns.at(-1) && !turn.done });
  const { head, steps } = ledgerTurn(s, turn, 0, going, { ends: sessionHasEnds(s) });
  return { going, head, steps };
}
