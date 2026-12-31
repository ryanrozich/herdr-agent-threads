// agent-threads session server: the subagents of a Codex session, for the op agents. Codex writes
// each one as a session of its own, a rollout file in the same day folders
// (sessions/YYYY/MM/DD/rollout-*.jsonl), whose first line names the thread that started it. So an
// agent here carries its file, and a client reads it as any session.
// A first line is read once, and of an agent's file after that only the end, once it has changed.
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AT_ONCE, line1, parse, part, stat, statesOf, str } from "./agents.js";

// Of a first line, which holds the whole system prompt too, the part with who started it.
const HEAD = 16 * 1024;
const FIRST_MAX = 1024 * 1024;
const TAILS = [64 * 1024, 1024 * 1024];
// How many day folders, and how many agents' ends, are kept, the oldest let go of first.
const DAYS = 1024;
const KEEP = 16384;
const DAY = 864e5;
const ID = /^[0-9A-Za-z_-]{1,80}$/;
const id = (x) => (typeof x === "string" && ID.test(x) ? x : null);
const isObj = (x) => x != null && typeof x === "object" && !Array.isArray(x);

// Who a rollout's first line says it is: { id, up, from, name, type, started }. up: the thread that
// started it, null for one a person did. from: where its own records begin after those a fork
// copied from up, or null. null when the line is no session's.
export function metaOf(l) {
  const p = l?.type === "session_meta" && isObj(l.payload) ? l.payload : null;
  if (!id(p?.id)) return null;
  const s = isObj(p.source?.subagent?.thread_spawn) ? p.source.subagent.thread_spawn : null;
  const path = str(s?.agent_path ?? p.agent_path, 400);
  const at = Date.parse(p.timestamp ?? l.timestamp ?? "");
  return {
    id: p.id, up: s ? id(s.parent_thread_id) : null, from: Number.isInteger(p.subagent_history_start_ordinal) ? p.subagent_history_start_ordinal : null,
    name: str(path?.split("/").at(-1)) ?? str(s?.agent_nickname ?? p.agent_nickname), type: str(s?.agent_role ?? s?.agent_type ?? p.agent_role ?? p.agent_type, 80),
    started: Number.isFinite(at) ? at : null,
  };
}

// What a call was about, in a few words.
function about(p) {
  const a = p.type === "local_shell_call" ? p.action : p.type === "function_call" ? parse(p.arguments ?? "") : null;
  if (p.type === "web_search_call") return line1(p.action?.query);
  const c = a?.cmd ?? a?.command;
  const cmd = Array.isArray(c) ? (/^-l?c$/.test(c[1]) ? c[2] : c.join(" ")) : c;
  for (const t of [cmd, a?.title, a?.path, a?.file_path, a?.query, a?.url, a?.message]) if (line1(t)) return line1(t);
  return p.type === "custom_tool_call" ? line1(/\*\*\* (?:Update|Add|Delete) File: ([^\n]+)/.exec(String(p.input ?? "").slice(0, 4096))?.[1]) : null;
}
const CALLS = new Set(["function_call", "custom_tool_call", "local_shell_call", "web_search_call"]);

// How an agent stands, from its file's last lines, as tailState of agents.js has it: { at, model,
// effort, end, last }. end: how its last turn ended, null while one is under way.
export function codexTail(lines, from = null) {
  let out = null;
  let ended = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].includes('"type"') ? parse(lines[i]) : null;
    if (!l || !isObj(l.payload) || l.type === "session_meta") continue;
    if (from != null && Number.isInteger(l.ordinal) && l.ordinal < from) break;
    const p = l.payload;
    if (!out) { const at = Date.parse(l.timestamp ?? ""); out = { at: Number.isFinite(at) ? at : null, model: null, effort: null, end: null, last: null }; }
    if (l.type === "turn_context") { out.model ??= str(p.model, 80); out.effort ??= str(p.effort, 40); }
    else if (l.type === "event_msg" && !ended && /^(task|turn)_(started|complete|aborted)$/.test(p.type)) {
      ended = true;
      out.end = p.type.endsWith("_started") ? null : p.error ? "failed" : p.type === "turn_aborted" ? "stopped" : "done";
    } else if (l.type === "response_item" && !out.last) {
      if (p.type === "message" && p.role === "assistant") {
        const t = (Array.isArray(p.content) ? p.content : []).findLast((b) => typeof b?.text === "string" && line1(b.text));
        if (t) out.last = { kind: "text", name: null, text: line1(t.text) };
      } else if (CALLS.has(p.type)) out.last = { kind: "call", name: str(p.name, 80) ?? (p.type === "web_search_call" ? "web_search" : p.type === "local_shell_call" ? "shell" : "tool"), text: about(p) };
    }
    if (ended && out.last && out.model) break;
  }
  return out;
}

// f of each, so many at a time, in their order.
const inTurn = async (list, f) => { const out = []; for (let i = 0; i < list.length; i += AT_ONCE) out.push(...await Promise.all(list.slice(i, i + AT_ONCE).map(f))); return out; };

// createCodexAgents(): list(file, { limit }) answers the op. Its reads are kept between calls.
export function createCodexAgents() {
  const folders = new Map();
  const tails = new Map();
  // Who a file is: null for a session a person started, which is read no further than its first
  // few thousand characters, and undefined while its first line is still being written.
  async function who(path, own = false) {
    const st = await stat(path);
    if (!st) return null;
    const head = await part(path, 0, Math.min(st.size, HEAD));
    if (!head) return undefined;
    // In a text of the line the quotes are escaped, so this is a field's name.
    if (!own && !head.includes('"parent_thread_id":"')) return !head.includes("\n") && st.size < HEAD ? undefined : null;
    const whole = head.includes("\n") ? head : await part(path, 0, Math.min(st.size, FIRST_MAX));
    const end = whole?.indexOf("\n") ?? -1;
    if (end < 0) return st.size < FIRST_MAX ? undefined : null;
    const v = metaOf(parse(whole.slice(0, end)));
    return own || v?.up ? v : null;
  }
  // The agents, of any session, whose files are in a day's folder. A first line does not change,
  // so a file is read once, and a folder again only when a file came to it or one is not whole.
  async function kidsOf(dir) {
    const was = folders.get(dir);
    let at = 0;
    let names = [];
    try { at = (await lstat(dir)).mtimeMs; } catch { return []; }
    if (was?.at === at && !was.again) return was.kids;
    // A file that comes in the moment the folder is read may not change its time.
    let again = Date.now() - at < 1000;
    try { names = (await readdir(dir)).filter((n) => /^rollout-.*\.jsonl$/.test(n)); } catch { return []; }
    const known = new Map();
    const fresh = [];
    for (const n of names) if (was?.known.has(n)) known.set(n, was.known.get(n)); else fresh.push(n);
    (await inTurn(fresh, (n) => who(join(dir, n)))).forEach((m, i) => { if (m === undefined) again = true; else known.set(fresh[i], m && { ...m, path: join(dir, fresh[i]) }); });
    const kids = [...known.values()].filter(Boolean);
    folders.delete(dir);
    folders.set(dir, { at, again, known, kids });
    if (folders.size > DAYS) folders.delete(folders.keys().next().value);
    return kids;
  }
  async function tail(path, st, from) {
    const sig = `${st.ino}.${st.size}.${st.mtimeMs}`;
    if (tails.get(path)?.sig === sig) return tails.get(path).v;
    let v = null;
    for (const size of TAILS) {
      const at = Math.max(0, st.size - size);
      const text = await part(path, at, st.size - at);
      if (text == null) return null;
      const lines = text.split("\n");
      v = codexTail(at > 0 ? lines.slice(1) : lines, from);
      if (at === 0 || (v?.last && v.model)) break;
    }
    tails.set(path, { sig, v });
    if (tails.size > KEEP) tails.delete(tails.keys().next().value);
    return v;
  }
  // The day folders an agent of this session can be in: from the session's own to the one it was
  // last written in. A day more at each end, for the folders go by the computer's own time.
  async function days(file, st) {
    const m = /^(.*)\/(\d{4})\/(\d{2})\/(\d{2})$/.exec(dirname(file));
    if (!m) return [dirname(file)];
    const [lo, hi] = [Date.UTC(+m[2], m[3] - 1, +m[4]) - DAY, st.mtimeMs + DAY];
    const names = async (dir, re) => { try { return (await readdir(dir)).filter((n) => re.test(n)); } catch { return []; } };
    const out = [];
    for (const y of await names(m[1], /^\d{4}$/)) {
      if (Date.UTC(+y + 1, 0) <= lo || Date.UTC(+y, 0) > hi) continue;
      for (const mo of await names(join(m[1], y), /^\d{2}$/)) {
        if (Date.UTC(+y, +mo) <= lo || Date.UTC(+y, mo - 1) > hi) continue;
        for (const d of await names(join(m[1], y, mo), /^\d{2}$/)) { const t = Date.UTC(+y, mo - 1, +d); if (t >= lo && t <= hi) out.push(join(m[1], y, mo, d)); }
      }
    }
    return out;
  }

  async function list(file, { limit }) {
    const reply = (agents) => ({ now: Date.now(), agents: agents.slice(0, limit), count: agents.length, states: statesOf(agents), runs: [], run_count: 0 });
    const st = await stat(file);
    const root = st && await who(file, true);
    if (!root) return reply([]);
    // By who started them. A thread that was taken back to an earlier point has two files: the
    // one written last is the thread.
    const by = new Map();
    for (const d of await days(file, st)) for (const m of await kidsOf(d)) { if (!by.has(m.up)) by.set(m.up, []); by.get(m.up).push(m); }
    const found = new Map();
    for (const ups = [root.id]; ups.length;) {
      for (const m of by.get(ups.pop()) ?? []) {
        if (m.id === root.id) continue;
        const s = await stat(m.path);
        if (!s) continue;
        if (!found.has(m.id)) ups.push(m.id);
        else if (found.get(m.id).st.mtimeMs >= s.mtimeMs) continue;
        found.set(m.id, { ...m, st: s });
      }
    }
    const agents = await inTurn([...found.values()], async (m) => {
      const t = await tail(m.path, m.st, m.from);
      return {
        id: m.id, kind: "subagent", name: m.name ?? m.type ?? m.id, type: m.type, color: null, model: t?.model ?? null, effort: t?.effort ?? null,
        up: m.up === root.id ? null : m.up, call: null, state: t?.end ?? "open", started: m.started, at: t?.at ?? Math.round(m.st.mtimeMs), last: t?.last ?? null, file: m.path,
      };
    });
    return reply(agents.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)));
  }
  return { list };
}
