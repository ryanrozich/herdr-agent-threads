// agent-threads: the Inspector detail's Steps tab, as data. What a subagent did, step by step:
// its own transcript read when the tab is asked for (the pane never opens it otherwise), from
// the extractor's events, kept to its newest steps with the whole run counted. Plain JavaScript with no Herdr imports, no
// pane and nothing of its own that touches a file: the caller gives the read, so the pane, the
// session server or another client can run it (test/steps.test.js).
//
// Which agents: Claude Code writes each subagent's transcript beside the session, in
// <session>/subagents/agent-<id>.jsonl, and the session names the id on the call's result.
// Codex's child rollouts are found by reading other sessions' first lines, which nothing here
// does yet, and OpenCode's subagents run as sessions of their own: neither has a Steps tab.

import { parseChunk, nextChunk, replaced, fmtTokens } from "./turns.js";
import { tookText } from "./timing.js";

// How many steps the tab lists: the newest ones.
export const STEPS_MAX = 200;
// How much of a step's first words is kept.
const WORDS = 200;
const BASE = 1 << 20;
// A subagent's id is text from the transcript: only letters, digits, "-" and "_" name a file.
const ID = /^[0-9A-Za-z_-]{1,80}$/;

// Whether an agent's sessions name a subagent's own transcript (harness: the reader's name).
export const keepsSteps = (harness) => (harness ?? "claude") === "claude";

// A subagent's transcript, from its session's file and the id the session gives it. null where
// the agent writes none, or the id is not one that can name a file.
export function subFile(file, harness, id) {
  if (!keepsSteps(harness) || typeof id !== "string" || !ID.test(id) || !/\.jsonl$/.test(file ?? "")) return null;
  return `${file.replace(/\.jsonl$/, "")}/subagents/agent-${id}.jsonl`;
}

// A read of one subagent's transcript, kept between reads so that a running subagent's new
// lines are read from where the last read ended. It holds the newest max steps and counts the
// rest, so a run of any length takes the same memory: the pane's own reader is not used, since
// it names a step's first calls and only counts the later ones, and the tab wants the newest.
export function newSteps(file, max = STEPS_MAX) {
  return { file, max, offset: 0, from: null, size: null, head: null, chunk: BASE, missing: false, reads: 0, steps: [], open: new Map(), total: 0, calls: 0, fails: 0, text: null, ended: false };
}
// The offset in a forkstart's answer (extract.sh), or 0.
export function forkOffset(text) {
  for (const line of String(text ?? "").split("\n")) {
    if (!line.includes('"fork"')) continue;
    try { const j = JSON.parse(line); if (j?.k === "fork") return Number.isInteger(j.offset) && j.offset > 0 ? j.offset : 0; } catch { /* not this line */ }
  }
  return 0;
}

const ms = (ts) => { const n = Date.parse(ts ?? ""); return Number.isFinite(n) ? n : null; };
const words = (t) => String(t ?? "").trim().split("\n")[0].replace(/\s+/g, " ").slice(0, WORDS);

function push(st, step) {
  st.steps.push(step);
  st.total++;
  if (st.steps.length > st.max) {
    const gone = st.steps.shift();
    if (gone.id) st.open.delete(gone.id);
  }
}
// One of the extractor's events (core/extract.jq), in the transcript's order: a text is a
// step, texts with no call between are one step, a call is a step, and its result gives its
// time and whether it failed. The subagent's prompt and everything else are no steps.
function take(st, e) {
  if (e.k === "t") {
    if (!/\S/.test(e.t ?? "")) return;
    if (st.text) return;
    st.text = { kind: "text", name: "Text", text: words(e.t), took: null, failed: false, open: false };
    push(st, st.text);
    st.ended = false;
  } else if (e.k === "u") {
    st.text = null;
    st.ended = false;
    st.calls++;
    const step = { kind: "call", name: String(e.n ?? "tool"), text: words(e.in), took: null, failed: false, open: true, at: ms(e.ts), id: typeof e.id === "string" ? e.id : null };
    push(st, step);
    if (step.id) st.open.set(step.id, step);
  } else if (e.k === "x") {
    if (e.f === true) st.fails++;
    const step = typeof e.id === "string" ? st.open.get(e.id) : null;
    if (!step) return;
    st.open.delete(e.id);
    step.open = false;
    step.failed = e.f === true;
    const end = ms(e.ts);
    step.took = step.at != null && end != null && end >= step.at ? end - step.at : null;
  } else if (e.k === "s" || e.k === "d") st.ended = true;
  else if (e.k === "p") st.text = null;
}

// Reads on to the transcript's end. read(offset, chunk): the extractor's output for that part
// of the file, as a promise of its text. alive: asked between chunks, and a false answer ends
// the read (false). A transcript that is not there sets missing; one written again from its
// top (smaller than what was read) is read again from the start.
// start(): optional; the extractor's answer to where the subagent's own records begin
// (extract.sh forkstart), as a promise of its text. A forked subagent's file begins with
// copies of its caller's records, which are the caller's steps and not its own, so a read from
// the top begins after them (st.from, asked once for each read from the top; 0 when the
// answer fails, which reads the whole file as before).
export async function readSteps(st, read, alive = null, start = null) {
  for (let guard = 0; guard < 1e6; guard++) {
    if (alive && !alive()) return false;
    if (start && st.from == null && st.offset === 0) {
      let at = 0;
      try { at = forkOffset(await start()); } catch { at = 0; }
      if (alive && !alive()) return false;
      st.from = at;
      st.offset = at;
    }
    const r = parseChunk(await read(st.offset, st.chunk));
    st.reads++;
    if (r.missing) { st.missing = true; return true; }
    st.missing = false;
    if (replaced(st, r)) { Object.assign(st, newSteps(st.file, st.max), { reads: st.reads }); continue; }
    if (r.head && !st.head) st.head = r.head;
    st.size = r.size;
    for (const e of r.events) take(st, e);
    st.offset += r.used;
    const next = nextChunk(st, r.used, st.chunk, BASE);
    if (!next) break;
    st.chunk = next;
  }
  return true;
}

// The subagent's steps as the tab lists them, oldest first, from a read's state: { steps:
// [{ kind: "text" | "call", lk, name, text, took, failed, open }], total, calls, fails }.
// steps are the newest ones kept; total, calls and fails count the whole run. going: the
// subagent is still running, so a call with no result yet is running and not without one.
// A run that has ended calls its last text the reply.
export function stepList(st, { going = false } = {}) {
  const last = st.steps.at(-1);
  const steps = st.steps.map((x) => {
    if (x.kind === "text") return { kind: "text", lk: x === last && st.ended ? "reply" : "text", name: x === last && st.ended ? "Reply" : "Text", text: x.text, took: "", failed: false, open: false };
    const lk = x.failed ? "failed" : x.open ? (going ? "running" : "noresult") : "tool";
    return { kind: "call", lk, name: x.name, text: x.text, took: x.took != null ? tookText(x.took) : x.open ? (going ? "running" : "no result") : "", failed: x.failed, open: x.open };
  });
  return { steps, total: st.total, calls: st.calls, fails: st.fails };
}

// ---- a read's state as the session server sends it (server/index.js steps) ----
// { missing, total, calls, fails, ended, steps: [{ kind, name, text, took, failed, open }] }:
// took is the call's time in ms, or null. stepList takes it as it takes a read's state.
export function stepsWire(st) {
  return {
    missing: Boolean(st.missing), total: st.total, calls: st.calls, fails: st.fails, ended: Boolean(st.ended),
    steps: st.missing ? [] : st.steps.map((x) => ({ kind: x.kind, name: x.name, text: x.text, took: x.took ?? null, failed: Boolean(x.failed), open: Boolean(x.open) })),
  };
}
export function stepsFromWire(ok) {
  const steps = (Array.isArray(ok?.steps) ? ok.steps : []).filter((x) => x && (x.kind === "text" || x.kind === "call")).map((x) => ({
    kind: x.kind, name: typeof x.name === "string" ? x.name : x.kind === "text" ? "Text" : "tool", text: typeof x.text === "string" ? x.text : "",
    took: Number.isFinite(x.took) ? x.took : null, failed: x.failed === true, open: x.open === true,
  }));
  const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return { missing: ok?.missing === true, total: Math.max(int(ok?.total), steps.length), calls: int(ok?.calls), fails: int(ok?.fails), ended: ok?.ended === true, steps };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What the tab says, from a read's state (entry: { st: "wait" | "ok" | "err", list, missing })
// and the call's row (its subagent's tokens and time): { st, head, note, steps }. head is the
// first line ("15 steps, 12 calls · no failures · 12.3k tok · 4m 10s"); note is one more line
// where the list is cut, or the one line of a tab with no list, said plainly.
export function stepsView(entry, row = null, { file = true, live = false } = {}) {
  const none = (st, note) => ({ st, head: null, note, steps: [] });
  // A subagent in the foreground is named by its call's result, so a running one has no name yet.
  if (!file) return none("none", live ? "The session names this subagent's transcript once its call has a result" : "The session does not name this subagent's transcript");
  if (!entry || entry.st === "wait") return none("wait", "Reading…");
  if (entry.st === "err") return none("err", "Couldn't read the subagent's transcript");
  if (entry.missing) return none("none", "This subagent's transcript is not on disk");
  const l = entry.list;
  if (!l?.total) return none("none", "The subagent's transcript has no steps yet");
  const head = [
    `${plural(l.total, "step")}, ${plural(l.calls, "call")}`,
    l.fails ? `${l.fails} failed` : "no failures",
    row?.sub?.tokens ? `${fmtTokens(row.sub.tokens)} tok` : null,
    // A running subagent's call has no time of its own yet (one started in the background has
    // only how long its start took).
    row?.dur != null && !live ? tookText(row.dur) : null,
  ].filter(Boolean).join(" · ");
  // A long run: the list is its newest steps.
  const note = l.steps.length < l.total ? `Showing ${l.steps.length} of ${l.total} steps` : null;
  return { st: "ok", head, note, steps: l.steps };
}
