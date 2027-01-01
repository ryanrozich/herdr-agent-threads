// agent-threads session server: the subagents of a Codex session, for the op agents. Codex writes
// each one as a session of its own, a rollout file in the same day folders
// (sessions/YYYY/MM/DD/rollout-*.jsonl), whose first line names the thread that started it. So an
// agent here carries its file, and a client reads it as any session.
// A first line is read once, and of an agent's file after that only the end, once it has changed.
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { AT_ONCE, bytes, cutOf, line1, parse, part, stat, statesOf, str } from "./agents.js";
import nojq from "./nojq.js";

// Of a first line, which holds the whole system prompt too, the part with who started it; the
// whole line is read in larger and larger parts, and one longer than FIRST_MAX is no agent's.
const HEAD = 16 * 1024;
const FIRST_MAX = 16 * 1024 * 1024;
const TAILS = [64 * 1024, 1024 * 1024];
// The model is written once a turn, which can be much further from the end. It is looked for from
// the end on back, in parts that grow to CHUNK, and this far at most.
const CHUNK = 1024 * 1024;
const MODEL_MAX = 64 * 1024 * 1024;
const CONTEXT = '"turn_context"';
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

// What a call was about, in the few words the Chat has for it.
function about(p) {
  try { return line1(p.type === "web_search_call" ? p.action?.query : nojq.codexBrief(p)); } catch { return null; }
}
const CALLS = new Set(["function_call", "custom_tool_call", "local_shell_call", "web_search_call"]);

// How an agent stands, from its file's last lines, as tailState of agents.js has it: { at, end,
// last }. end: how its last turn ended, null while one is under way. last: why, where it failed.
export function codexTail(lines, from = null) {
  let out = null;
  let ended = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].includes('"type"') ? parse(lines[i]) : null;
    if (!l || !isObj(l.payload) || l.type === "session_meta" || typeof l.payload.type !== "string") continue;
    if (from != null && Number.isInteger(l.ordinal) && l.ordinal < from) break;
    const p = l.payload;
    if (!out) { const at = Date.parse(l.timestamp ?? ""); out = { at: Number.isFinite(at) ? at : null, end: null, last: null }; }
    if (l.type === "event_msg" && !ended && /^(task|turn)_(started|complete|aborted)$/.test(p.type)) {
      ended = true;
      out.end = p.type.endsWith("_started") ? null : p.error ? "failed" : p.type === "turn_aborted" ? "stopped" : "done";
      if (out.end === "failed" && line1(p.error.message)) out.last = { kind: "text", name: null, text: line1(p.error.message) };
    } else if (l.type === "response_item" && !out.last) {
      if (p.type === "message" && p.role === "assistant") {
        const t = (Array.isArray(p.content) ? p.content : []).findLast((b) => typeof b?.text === "string" && line1(b.text));
        if (t) out.last = { kind: "text", name: null, text: line1(t.text) };
      } else if (CALLS.has(p.type)) out.last = { kind: "call", name: str(p.name, 80) ?? (p.type === "web_search_call" ? "web_search" : p.type === "local_shell_call" ? "shell" : "tool"), text: about(p) };
    }
    if (ended && out.last) break;
  }
  return out;
}

// The model and effort of the last turn that whole lines, as bytes, name: { model, effort }, or null
// when they name none of the agent's own. Those before its place from are its parent's.
function lastContext(b, from) {
  // Each line once, however often it has the word.
  for (let at = b.lastIndexOf(CONTEXT), start; at >= 0; at = start > 0 ? b.lastIndexOf(CONTEXT, start - 1) : -1) {
    start = b.lastIndexOf(10, at) + 1;
    const end = b.indexOf(10, at);
    if (end < 0) continue;
    const l = parse(b.toString("utf8", start, end));
    if (l?.type !== "turn_context" || !str(l.payload?.model)) continue;
    if (from != null && Number.isInteger(l.ordinal) && l.ordinal < from) return { model: null, effort: null };
    return { model: str(l.payload.model, 80), effort: str(l.payload.effort, 40) };
  }
  return null;
}

// f of each, so many at a time, in their order.
const inTurn = async (list, f) => { const out = []; for (let i = 0; i < list.length; i += AT_ONCE) out.push(...await Promise.all(list.slice(i, i + AT_ONCE).map(f))); return out; };

// createCodexAgents(): list(file, { limit }) answers the op. Its reads are kept between calls.
export function createCodexAgents({ keep = KEEP } = {}) {
  const folders = new Map();
  const models = new Map();
  const begun = new Map();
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
    let whole = head;
    for (let n = HEAD; !whole.includes("\n") && n < Math.min(st.size, FIRST_MAX);) {
      n *= 8;
      whole = await part(path, 0, Math.min(st.size, n, FIRST_MAX));
      if (!whole) return undefined;
    }
    const end = whole.indexOf("\n");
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
    try { const st = await lstat(dir); if (!st.isDirectory()) return []; at = st.mtimeMs; } catch { return []; }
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
      if (at === 0 || v?.last) break;
    }
    // An end that is all one long result says nothing else.
    v = { at: null, end: null, last: null, ...v, ...await modelOf(path, st, from) };
    put(tails, path, { sig, v });
    return v;
  }
  function put(map, key, v) { map.delete(key); map.set(key, v); if (map.size > keep) map.delete(map.keys().next().value); }
  // The model an agent works with: the one its file names last. to: up to where the file was looked
  // through, at a line's beginning, so that the next time only what came since is.
  async function modelOf(path, st, from) {
    const was = models.get(path);
    const floor = was && was.to <= st.size ? was.to : 0;
    let got = null;
    let to = null;
    let hi = st.size;
    // The parts of a line whose beginning is not read yet, the last first.
    let rest = [];
    for (let size = CHUNK / 16; hi > floor && !got && st.size - hi < MODEL_MAX; size = Math.min(size * 4, CHUNK)) {
      const lo = Math.max(floor, hi - size);
      const b = await bytes(path, lo, hi - lo);
      if (!b || b.length < hi - lo) return { model: was?.model ?? null, effort: was?.effort ?? null };
      hi = lo;
      if (to == null && b.includes(10)) to = lo + b.lastIndexOf(10) + 1;
      const cut = lo > floor ? b.indexOf(10) + 1 : 0;
      if (lo > floor && !cut) { rest.push(b); continue; }
      const text = Buffer.concat([b.subarray(cut), ...rest.reverse()]);
      rest = [b.subarray(0, cut)];
      got = lastContext(text, from);
    }
    // Not all of what came since was looked through: which model it is now is not known.
    const { model, effort } = got ?? (hi > floor ? { model: null, effort: null } : { model: was?.model ?? null, effort: was?.effort ?? null });
    put(models, path, { model, effort, to: to ?? floor });
    return { model, effort };
  }
  // The day folders from lo to hi, times, under the folder of all sessions, oldest first:
  // [{ dir, t }]. A link is none.
  async function days(top, lo, hi) {
    const inside = async (dir, re) => { try { return (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && re.test(d.name)).map((d) => d.name).sort(); } catch { return []; } };
    const out = [];
    for (const y of await inside(top, /^\d{4}$/)) {
      if (Date.UTC(+y + 1, 0) <= lo || Date.UTC(+y, 0) > hi) continue;
      for (const mo of await inside(join(top, y), /^\d{2}$/)) {
        if (Date.UTC(+y, +mo) <= lo || Date.UTC(+y, mo - 1) > hi) continue;
        for (const d of await inside(join(top, y, mo), /^\d{2}$/)) { const t = Date.UTC(+y, mo - 1, +d); if (t >= lo && t <= hi) out.push({ dir: join(top, y, mo, d), t }); }
      }
    }
    return out;
  }
  const dayOf = (dir) => { const m = /^(.*)\/(\d{4})\/(\d{2})\/(\d{2})$/.exec(dir); return m && { top: m[1], t: Date.UTC(+m[2], m[3] - 1, +m[4]) }; };
  // The day a session began. One taken back to an earlier point goes on in a new file,
  // rollout-<time>-<thread>_<id>.jsonl, in that day's folder: then the day of its first file.
  async function firstDay(file, thread, own) {
    if (!basename(file).includes(`${thread}_`)) return own.t;
    if (begun.has(file)) return begun.get(file);
    let t = own.t;
    for (const d of await days(own.top, 0, own.t)) { try { if ((await readdir(d.dir)).some((n) => n.includes(thread))) { t = d.t; break; } } catch { /* gone since */ } }
    put(begun, file, t);
    return t;
  }

  // The agents a thread started, and those they started: { ...metaOf, path, st } by id. dirs: the day
  // folders from the session's first on, each looked in once, up to the day the session (hi), or an
  // agent of it, was last written in, and one more, for they go by the computer's own time.
  async function under(root, dirs, hi) {
    const by = new Map();
    const found = new Map();
    for (const d of dirs) {
      if (d.t > hi + DAY) break;
      const look = [];
      for (const m of await kidsOf(d.dir)) {
        if (!by.has(m.up)) by.set(m.up, []);
        by.get(m.up).push(m);
        if (m.up === root || found.has(m.up)) look.push(m);
      }
      while (look.length) {
        const m = look.pop();
        const st = m.id === root ? null : await stat(m.path);
        if (!st) continue;
        const was = found.get(m.id);
        // Of a thread's two files the one written last is the thread.
        if (was && was.st.mtimeMs >= st.mtimeMs) continue;
        found.set(m.id, { ...m, st });
        hi = Math.max(hi, st.mtimeMs);
        if (!was) look.push(...by.get(m.id) ?? []);
      }
    }
    return found;
  }

  async function list(file, { limit, age = null }) {
    const cut = cutOf(age);
    const reply = (agents) => ({ now: Date.now(), agents: agents.slice(0, limit), count: agents.length, states: statesOf(agents), runs: [], run_count: 0 });
    const st = await stat(file);
    const root = st && await who(file, true);
    if (!root) return reply([]);
    const own = dayOf(dirname(file));
    const dirs = own ? await days(own.top, await firstDay(file, root.id, own) - DAY, Number.POSITIVE_INFINITY) : [{ dir: dirname(file), t: 0 }];
    const found = await under(root.id, dirs, st.mtimeMs);
    const agents = await inTurn([...found.values()], async (m) => {
      const t = await tail(m.path, m.st, m.from);
      const at = t?.at ?? Math.round(m.st.mtimeMs);
      return {
        id: m.id, kind: "subagent", name: m.name ?? m.type ?? m.id, type: m.type, color: null, model: t?.model ?? null, effort: t?.effort ?? null,
        up: m.up === root.id ? null : m.up, call: null, state: t?.end ?? (at < cut ? "stopped" : "open"), started: m.started, at, last: t?.last ?? null, file: m.path,
      };
    });
    return reply(agents.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)));
  }
  return { list };
}
