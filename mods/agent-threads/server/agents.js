// agent-threads session server: the subagents and teammates of a Claude Code session, for the
// op agents. Everything comes from the files Claude Code keeps beside the transcript, in
// <session>/subagents: agent-<id>.jsonl, an agent's own transcript, with agent-<id>.meta.json,
// who it is. The agents of a workflow run are one folder deeper, workflows/<run>, with a
// journal.jsonl of the results; <session>/workflows/<run>.json is written once the run ends.
// Only the end of a transcript is read, and a file that did not change is not read again.
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

// The end of a transcript that is read, first and then, when it lacks what the agent said last or
// its model (a last result can be long), once more. HEAD: its beginning, for when it started.
const TAILS = [64 * 1024, 1024 * 1024];
const HEAD = 64 * 1024;
// The most of a transcript that is read for its first record, which can be a long prompt.
const FIRST_MAX = 256 * 1024;
const META_MAX = 256 * 1024;
const RUN_MAX = 16 * 1024 * 1024;
export const AT_ONCE = 16;
// How many files' parts are kept, the oldest let go of first.
const KEEP = 16384;
const WORDS = 200;
const ID = /^[0-9A-Za-z_-]{1,80}$/;

export const str = (x, max = WORDS) => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);
export const line1 = (x) => { const t = typeof x === "string" ? x.slice(0, 4096).trim() : ""; return t ? t.split("\n")[0].replace(/\s+/g, " ").slice(0, WORDS) : null; };
export const parse = (t) => { try { const j = JSON.parse(t); return j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { return null; } };
export const stat = async (path) => { try { const s = await lstat(path); return s.isFile() ? s : null; } catch { return null; } };
const names = async (dir) => { try { return await readdir(dir); } catch { return []; } };

// A folder that is really there under its parent, and no link: a transcript is read only where
// it is, as extract.sh sidechain has it.
async function real(parent, name) {
  try {
    const dir = join(parent, name);
    return (await realpath(dir)) === join(await realpath(parent), name) ? dir : null;
  } catch { return null; }
}

export async function bytes(path, from, length) {
  let f = null;
  try {
    f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const b = Buffer.alloc(length);
    const { bytesRead } = await f.read(b, 0, length, from);
    return b.subarray(0, bytesRead);
  } catch { return null; } finally { await f?.close().catch(() => {}); }
}
export const part = async (path, from, length) => (await bytes(path, from, length))?.toString("utf8") ?? null;

// What a call was about, in a few words: the first of these its input has.
const ABOUT = ["description", "command", "file_path", "path", "pattern", "query", "url", "prompt"];
const about = (input) => { for (const k of ABOUT) { const t = line1(input?.[k]); if (t) return t; } return null; };

// How each way a message can end leaves its agent. A call that waits for its result is not among
// them, and neither is a message still being written.
const ENDS = { end_turn: "done", stop_sequence: "done", max_tokens: "done", refusal: "failed" };
// What Claude Code writes as the person's message when they stop an agent.
const STOPPED = "[Request interrupted by user";
const stoppedBy = (content) => (Array.isArray(content) ? content : [{ type: "text", text: content }]).some((b) => b?.type === "text" && typeof b.text === "string" && b.text.startsWith(STOPPED));

// How an agent stands, from its transcript's last lines: { at, model, effort, end, last }.
// end: "done" when its last message ended its turn, "failed" when that was an error of the API or
// a refusal, "stopped" when a person stopped it there, else null. last: what it said last, or the call it made after that. null when the lines
// hold no message of a person's or the model's.
export function tailState(lines) {
  let out = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"type"')) continue;
    const l = parse(lines[i]);
    if (l?.type !== "user" && l?.type !== "assistant") continue;
    const at = Date.parse(l.timestamp ?? "");
    if (!out) {
      const end = l.type !== "assistant" ? (stoppedBy(l.message?.content) ? "stopped" : null) : l.isApiErrorMessage === true ? "failed" : ENDS[l.message?.stop_reason] ?? null;
      out = { at: Number.isFinite(at) ? at : null, model: null, effort: null, end, last: null };
    }
    if (l.type !== "assistant") continue;
    if (l.isApiErrorMessage !== true) {
      out.model ??= str(l.message?.model, 80);
      out.effort ??= str(l.effort, 40);
    }
    const blocks = Array.isArray(l.message?.content) ? l.message.content : [];
    for (let k = blocks.length - 1; k >= 0 && !out.last; k--) {
      const b = blocks[k];
      if (b?.type === "text" && line1(b.text)) out.last = { kind: "text", name: null, text: line1(b.text) };
      else if (b?.type === "tool_use" && typeof b.name === "string") out.last = { kind: "call", name: b.name.slice(0, 80), text: about(b.input) };
    }
    if (out.last && out.model) break;
  }
  return out;
}

// When a transcript starts, from its first lines, or null. A fork's file can begin with copies of
// its caller's records, whose times are not its own.
export function startOf(text, fork = false) {
  if (fork && parse(text.split("\n", 1)[0])?.type !== "fork-context-ref") return null;
  const at = Date.parse(/"timestamp":"([^"\\]{1,40})"/.exec(text)?.[1] ?? "");
  return Number.isFinite(at) ? at : null;
}

const STATES = ["open", "done", "failed", "stopped"];
export const statesOf = (agents) => Object.fromEntries(STATES.map((s) => [s, agents.filter((a) => a.state === s).length]));

// A program that has run for age ms (null: not known) can only have at work what wrote since it
// began, 5 s allowed for times written late: before cutOf(age) an agent with no end was cut off.
export const cutOf = (age) => (age == null ? 0 : Math.max(0, Date.now() - age - 5000));

// createAgents(): list(file, { run, limit, age }) answers the op, and find(file, { agent, run }) says
// where one agent's transcript is and how it is read. Its reads are kept between calls.
export function createAgents() {
  const kept = new Map();
  // What make gives for a file, again only once the file has changed. A read that failed
  // (undefined) is not kept: the next request tries again.
  async function once(key, sig, make) {
    const was = kept.get(key);
    if (was?.sig === sig) return was.v;
    const v = await make();
    if (v === undefined) return null;
    kept.delete(key);
    kept.set(key, { sig, v });
    if (kept.size > KEEP) kept.delete(kept.keys().next().value);
    return v;
  }
  const sigOf = (st) => `${st.ino}.${st.size}.${st.mtimeMs}`;
  const whole = async (path, max) => {
    const st = await stat(path);
    return !st || st.size > max ? null : once(path, sigOf(st), async () => { const t = await part(path, 0, st.size); return t == null ? undefined : parse(t); });
  };
  const tail = (path, st) => once(path, sigOf(st), async () => {
    let got = null;
    for (const size of TAILS) {
      const from = Math.max(0, st.size - size);
      const text = await part(path, from, st.size - from);
      if (text == null) return undefined;
      const lines = text.split("\n");
      got = tailState(from > 0 ? lines.slice(1) : lines);
      if (from === 0 || (got?.last && got.model)) break;
    }
    return got;
  });
  // A file's beginning stays as it is while the file grows. That it is a fork's can be known later.
  const started = (path, st, fork) => once(`${path}\n`, `${st.ino}.${fork}`, async () => {
    const text = await part(path, 0, Math.min(st.size, HEAD));
    return text == null ? undefined : startOf(text, fork) ?? undefined;
  });
  // A run's journal: each agent's label, and whether its result is in.
  const journal = async (dir) => {
    const path = join(dir, "journal.jsonl");
    const st = await stat(path);
    if (!st || st.size > RUN_MAX) return new Map();
    const got = await once(path, sigOf(st), async () => {
      const text = await part(path, 0, st.size);
      if (text == null) return undefined;
      const out = new Map();
      for (const t of text.split("\n")) {
        const l = t ? parse(t) : null;
        if (typeof l?.agentId !== "string") continue;
        const a = out.get(l.agentId) ?? { label: null, end: null };
        if (l.type === "started") a.label = str(l.label);
        else if (l.type === "result") a.end = "done";
        else if (l.type === "failed") a.end = "failed";
        out.set(l.agentId, a);
      }
      return out;
    });
    return got ?? new Map();
  };
  // The transcripts in a folder, newest first.
  async function found(dir) {
    const ids = (await names(dir)).map((n) => /^agent-(.+)\.jsonl$/.exec(n)?.[1]).filter((id) => id && ID.test(id));
    const out = [];
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const some = ids.slice(i, i + AT_ONCE);
      const sts = await Promise.all(some.map((id) => stat(join(dir, `agent-${id}.jsonl`))));
      some.forEach((id, k) => { if (sts[k]) out.push({ id, st: sts[k] }); });
    }
    return out.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs || (a.id < b.id ? -1 : 1));
  }
  // log: the journal of the run it is in. over: that run has ended. cut: cutOf.
  async function agent(dir, { id, st }, log, over, cut) {
    const path = join(dir, `agent-${id}.jsonl`);
    const m = (await whole(join(dir, `agent-${id}.meta.json`), META_MAX)) ?? {};
    const t = await tail(path, st);
    const j = log?.get(id);
    const team = m.taskKind === "in_process_teammate";
    const at = t?.at ?? Math.round(st.mtimeMs);
    // Claude Code notes the end of a subagent (finished) and of a run's agent (the journal);
    // an error of the API ends one too, and is no answer. A teammate has no such note: it is
    // done with each turn, until it is written to again. One a person stopped has not finished,
    // and neither has one whose run, or whose program, ended before it did.
    const state = j?.end === "failed" || t?.end === "failed" ? "failed" : j?.end === "done" ? "done" : t?.end === "stopped" ? "stopped" : m.finished === true || t?.end === "done" ? "done" : over || Math.max(at, st.mtimeMs) < cut ? "stopped" : "open";
    return {
      id, kind: team ? "teammate" : log ? "workflow" : "subagent",
      name: (team ? str(m.name) : null) ?? j?.label ?? str(m.description) ?? str(m.name) ?? str(m.agentType) ?? id,
      type: str(m.agentType, 80), color: str(m.color, 40), model: t?.model ?? str(m.model, 80), effort: t?.effort ?? null,
      up: typeof m.parentAgentId === "string" && ID.test(m.parentAgentId) ? m.parentAgentId : null, call: str(m.toolUseId),
      state, started: await started(path, st, m.isFork === true), at, last: t?.last ?? null,
    };
  }
  // Every agent in a folder, newest first.
  async function agentsOf(dir, cut, log = null, over = false) {
    const all = await found(dir);
    const out = [];
    for (let i = 0; i < all.length; i += AT_ONCE) out.push(...await Promise.all(all.slice(i, i + AT_ONCE).map((a) => agent(dir, a, log, over, cut))));
    return out;
  }
  // A run and its agents, by one rule: { row, agents }, or null when it has none.
  async function runOf(session, flows, run, cut) {
    const dir = await real(flows, run);
    if (!dir) return null;
    const kin = await real(session, "workflows");
    const end = kin && await whole(join(kin, `${run}.json`), RUN_MAX);
    // A run says how it ended: completed, failed or killed. One with no such file goes on.
    const status = str(end?.status, 40);
    const agents = await agentsOf(dir, cut, await journal(dir), status != null);
    if (!agents.length) return null;
    // Until then its name is in its script's: <name>-<run>.js.
    const scripts = kin && !end && await real(kin, "scripts");
    const script = scripts ? (await names(scripts)).find((n) => n.endsWith(`-${run}.js`)) : null;
    const at = Math.max(...agents.map((a) => a.at));
    // Its journal is written too when it goes on in another program, before any agent of it writes.
    const wrote = Math.max(at, (await stat(join(dir, "journal.jsonl")))?.mtimeMs ?? 0);
    const begun = agents.map((a) => a.started).filter((t) => t != null);
    const row = {
      run, name: str(end?.workflowName) ?? str(script?.slice(0, -`-${run}.js`.length)), state: status == null ? (wrote < cut && !agents.some((a) => a.state === "open") ? "stopped" : "open") : status === "completed" ? "done" : status === "killed" ? "stopped" : "failed",
      count: agents.length, states: statesOf(agents), started: begun.length ? Math.min(...begun) : null, at,
    };
    return { row, agents };
  }

  // One agent's own transcript, for a read of it as a session: { path, team, from, caller, skill },
  // or null when it is not there (a link counts as not there). Throws when what it is cannot be told. team: a person can write to it.
  // from: who started it, by name. caller: for a fork the file of its caller, whose records its
  // own can begin with; a fork's prompt sits beside the result of the call that made it. skill:
  // the uuid of a first record that is the prompt though it is marked as bookkeeping (a subagent
  // a skill started).
  async function find(file, { agent, run = null }) {
    const session = file.replace(/\.jsonl$/, "");
    const top = await real(dirname(session), basename(session)).then((s) => s && real(s, "subagents"));
    const flows = top && run != null ? await real(top, "workflows") : null;
    const dir = run == null ? top : flows && await real(flows, run);
    const path = dir && join(dir, `agent-${agent}.jsonl`);
    const st = path && await stat(path);
    if (!st) return null;
    // One that is there and says nothing is still being written: what it will say is not known
    // (that a fork's file begins with its caller's chat), so there is no answer yet.
    const meta = async (id) => { const at = join(dir, `agent-${id}.meta.json`); return (await stat(at)) ? whole(at, META_MAX) : {}; };
    const m = await meta(agent);
    if (!m) throw new Error(`The agent's agent-${agent}.meta.json is not whole or not readable`);
    const up = typeof m.parentAgentId === "string" && ID.test(m.parentAgentId) ? m.parentAgentId : null;
    // Its first record stays as it is while the file grows; one not whole yet is not kept.
    const first = await once(`${path}\n\n`, `${st.ino}`, async () => {
      const x = parse(((await part(path, 0, Math.min(st.size, FIRST_MAX))) ?? "").split("\n")[0]);
      return x ? { type: x.type, isMeta: x.isMeta, parentUuid: x.parentUuid, uuid: x.uuid } : undefined;
    });
    const skill = first?.type === "user" && first.isMeta === true && typeof first.parentUuid !== "string" && ID.test(first.uuid ?? "") ? first.uuid : null;
    const upMeta = up ? await meta(up) : null;
    return { path, team: m.taskKind === "in_process_teammate", from: up ? str(upMeta?.name) ?? str(upMeta?.description, 80) ?? up : "main", caller: m.isFork === true ? (up ? join(dir, `agent-${up}.jsonl`) : file) : null, skill };
  }

  // The session's own agents and its workflow runs, or with run the agents of that one.
  // limit: how many agents, and how many runs, the newest; count, states and run_count are of all.
  async function list(file, { run = null, limit, age = null }) {
    const cut = cutOf(age);
    const session = file.replace(/\.jsonl$/, "");
    const reply = (agents, runs = []) => ({ now: Date.now(), agents: agents.slice(0, limit), count: agents.length, states: statesOf(agents), runs: runs.slice(0, limit), run_count: runs.length });
    const own = await real(dirname(session), basename(session));
    const top = own && await real(own, "subagents");
    if (!top) return reply([]);
    const flows = await real(top, "workflows");
    if (run != null) return reply((flows && await runOf(own, flows, run, cut))?.agents ?? []);
    const runs = [];
    for (const n of flows ? (await names(flows)).filter((x) => ID.test(x)) : []) { const r = await runOf(own, flows, n, cut); if (r) runs.push(r.row); }
    runs.sort((a, b) => b.at - a.at || (a.run < b.run ? -1 : 1));
    return reply(await agentsOf(top, cut), runs);
  }
  return { list, find };
}

// An event of an agent's own transcript, as its session has it (core/read.js event): the event,
// or several, or null for none yet. Claude Code writes the message an agent was started with, and
// each one another agent sends it, as if a person had typed it. Only a teammate can be written to
// by a person, and what an agent sends one is in a tag of its own. What Claude Code puts around a
// message for the model goes: who sent it is its sender.
const SENT = /^The coordinator sent a message while you were working:\n/;
const DUE = "Address this before completing your current task.";
// No pattern for that end: one that also takes the space before it is slow on a long run of spaces.
const said = (t) => { const x = t.replace(SENT, "").trimEnd(); return x.endsWith(DUE) ? x.slice(0, -DUE.length).trimEnd() : t.replace(SENT, ""); };
const FRAME = /^(\[Workflow harness — [a-z ]{1,40}\])[^\n]*\n/;
const ASKED = "[Workflow harness — user request]";
export function agentEvent({ team, from }) {
  // A run's agent gets the person's request to the run first and then its own task: one prompt.
  let asked = null;
  const read = (e) => {
    if (e.k === "p" && !e.cmd && typeof e.t === "string") {
      if (e.o === "peer" && !e.n && SENT.test(e.t)) e = { ...e, n: from, t: said(e.t) };
      else if ((e.o ?? "human") === "human" && !(team && !/^\s*<(teammate|agent)-message\b/.test(e.t))) e = { ...e, o: "peer", n: from, t: e.t.replace(FRAME, "$1\n") };
      if (e.o === "peer" && e.t.startsWith(ASKED)) { asked = e; return null; }
    }
    if (!asked) return e;
    const was = asked;
    asked = null;
    return e.k === "p" && e.o === "peer" ? { ...e, ts: was.ts, t: `${was.t}\n\n${e.t}` } : [was, e];
  };
  // The file is read from its start again (restartSession): what was held is the old file's.
  read.again = () => { asked = null; };
  return read;
}
