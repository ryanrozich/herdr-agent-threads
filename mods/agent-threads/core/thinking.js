// agent-threads: the Inspector detail's Thinking tab, as data. What the model thought before a
// step, read from the session when it is asked for and never before: the pane's reader drops
// thinking, to keep memory down, so this reads the session again with the extractor's
// "reasoning" argument (core/extract.sh), through a read function the caller gives. Plain
// JavaScript with no Herdr imports, no pane and nothing of its own that touches a file, so the
// pane, the session server or another client can run it with its own way of reading
// (test/thinking.test.js).
//
// Which agents: the readers keep thinking for Claude Code, Codex, OpenCode and Pi, as text or as
// a mark that the agent withheld it (an encrypted or empty block). Antigravity records thinking
// that no reader here takes yet, and Cursor joins its thinking onto the reply, so for
// those two the tab reads nothing and says why (UNREAD).

import { newSession, applyAs, parseChunk, nextChunk, reply, rewindTail } from "./turns.js";

const THINKS = new Set(["claude", "codex", "opencode", "pi"]);
// Whether an agent's session is read for thinking (harness: the reader's name for the agent).
export const keepsThinking = (harness) => THINKS.has(harness ?? "claude");
// What the tab says for an agent whose thinking is not read, in emptyThinking's form.
// Cursor: an answer in its forum says the transcript has the messages, the replies and the calls' input, and
// "[REDACTED]" where a provider hid thinking (forum.cursor.com/t/157311); a reply's thinking has
// no mark of its own (docs/agents.md). Antigravity: a step has a "thinking" field, and /thinking
// is in its CLI reference (antigravity.google/docs/cli/reference).
const UNREAD = {
  cursor: {
    title: "Cursor does not keep thinking apart",
    why: "Its session has no thinking blocks to read. Thinking it saves is part of the reply's text, with no mark of its own, and thinking a provider hid is only the word [REDACTED], which is left out here.",
    fix: null,
    foot: "There is nothing to change.",
  },
  antigravity: {
    title: "Antigravity's thinking is not read yet",
    why: "Antigravity can save thinking in its session, but Agent Threads does not read it yet.",
    fix: null,
    foot: "To see it in Antigravity while the model works, turn it on there with /thinking on.",
  },
};
// Whether an agent's rows have the tab: its thinking is read, or the tab says why it is not.
export const showsThinking = (harness) => keepsThinking(harness) || Object.hasOwn(UNREAD, harness);

// The core/ script and arguments that read one part of a session with its thinking kept, and
// the ones that find where a turn starts by its time (ms), for a session of an agent at a place
// (at: { harness, file, db, oid }, db and oid for OpenCode only). limit: the most bytes a read
// prints, for a session on another machine.
const OPENCODE_LIMIT = 6291456;
export const thinkArgs = ({ harness, file, db, oid }, offset, chunk, limit = null) => harness === "opencode"
  ? ["opencode.sh", "read", db, oid, String(offset), String(chunk), String(limit ?? OPENCODE_LIMIT), "reasoning"]
  : ["extract.sh", file, String(offset), String(chunk), harness, "reasoning", ...(limit != null ? [String(limit)] : [])];
export const seekArgs = ({ harness, file, db, oid }, iso) => harness === "opencode"
  ? ["opencode.sh", "seek", db, oid, String(Date.parse(iso))]
  : ["extract.sh", file, "0", "0", harness, "seek", iso];
// readThinking's chunk sizes for an agent: OpenCode is read by turns and not bytes, and from the
// wanted turn on it takes that one and a few after it, which show that it is whole.
export const thinkChunks = (harness) => (harness === "opencode" ? { base: 40, near: 4 } : {});

// The line under a step's thinking for the blocks beside it that the session holds no text of.
export const heldText = (n) => `And ${n} thinking block${n === 1 ? "" : "s"} with no text in the session`;

// OpenCode and Pi send what a model's provider gives, so no one setting brings it: their name, and
// what to look at where every step has none.
const BY_PROVIDER = {
  opencode: { name: "OpenCode", off: "the variant picked in OpenCode may have thinking off" },
  pi: { name: "Pi", off: "Pi's thinking level may be off (/thinking)" },
};
// What the tab says where a step has no thinking to show: { title, why, fix, foot }, where fix
// is { lead, code } for a setting that brings it in later turns, or null when there is nothing
// to change. Two cases, told apart by what the session holds:
// - held > 0: the model thought, and the session has the block with no text. Current Claude
//   models send none unless a summary is asked for, which Claude Code does only with its
//   showThinkingSummaries setting on; OpenAI never sends the reasoning itself, only a summary,
//   and only when Codex asks. With text elsewhere in the same turn (summaries) the setting is
//   on already, so it is not offered: a model can leave a summary out.
// - held 0: the session has no thinking there. A model can skip it on a step.
// The session does not say which of its reasons a block has no text for, so the words give the
// usual one and what stays empty even then. Nor does it say whether the setting is on by now: a
// step from before it was turned on looks the same, so the words never say that it is off.
// on: the machine the session runs on, whose settings file it is (null: this computer).
export function emptyThinking({ held = 0, summaries = false, harness = "claude", on = null } = {}) {
  const codex = harness === "codex";
  const open = BY_PROVIDER[harness];
  if (!held && open) return {
    title: "No thinking before this step",
    why: "The session has none here. Models can skip thinking on a step, often a simple one.",
    fix: null,
    foot: `If every step says this, the model may not think, or ${open.off}.`,
  };
  if (!held) return {
    title: "No thinking before this step",
    why: `The session has none here. ${codex ? "Models" : "Claude"} can skip thinking on a step, often a simple one.`,
    fix: null,
    foot: codex ? "A higher reasoning effort makes thinking more likely." : "If every step says this, check that thinking is on in Claude Code's /config.",
  };
  const blocks = held === 1 ? "one thinking block" : `${held} thinking blocks`;
  const why = open ? `The session has ${blocks} here, but with no text.` : `The session has ${blocks} here, but only as an encrypted copy that can't be read.`;
  if (open) return {
    title: summaries ? "No readable thinking for this step" : `${open.name} saved no readable thinking`,
    why: `${why} Some providers keep their model's thinking to themselves, or send it encrypted.`,
    fix: null,
    foot: "What a step shows depends on the model and its provider. This step stays empty.",
  };
  if (summaries) return {
    title: "No summary for this step",
    why: `${why} Other thinking in this turn has text, so summaries are on. The model sent none for this step.`,
    fix: null,
    foot: "There is nothing to change.",
  };
  const where = (file) => `${file}${on ? ` on ${on}` : ""}`;
  if (codex) return {
    title: "Codex saved no readable thinking",
    why: `${why} OpenAI shares only a summary of the reasoning, and only when Codex asks for it.`,
    fix: { lead: `To ask for summaries in new chats, add this line, if it is not there, at the top of ${where("~/.codex/config.toml")}:`, code: 'model_reasoning_summary = "auto"' },
    foot: "If it is set already, this step may be older than the change, or its chat may be: a chat that is open keeps the setting it started with. Newer Codex versions ask OpenAI models without the setting. This step stays empty, and some new ones can still come without a summary.",
  };
  return {
    title: "Claude Code saved no readable thinking",
    why: `${why} Claude sends a readable summary only when Claude Code asks for it, and the setting for that is off by default.`,
    fix: { lead: `To see thinking in later turns, add this setting, if it is not there, to ${where("~/.claude/settings.json")}:`, code: '"showThinkingSummaries": true' },
    foot: "If it is on already, this step may be older than the change, and it stays empty. If new steps are empty too, start a new session. Some can still come without a summary, and the setting has no effect on claude -p runs.",
  };
}

// One turn's thinking by the Inspector's cell (core/ledger.js: the prompt is cell 0, then each
// text, each call a group names, the count of the calls it does not, and the reply), from a
// turn read with reasoning: Map of cell index to { text, held }. A text's is what came before
// it and between it and its first call; a call's is what came before it with no text between.
// Left out: thinking with no step after it to carry it (a turn that ends on it), and that of a
// call past the ones a group names, which has no row to show it on.
export function turnThinking(turn) {
  const out = new Map();
  const put = (i, text, held) => {
    if (!text && !held) return;
    const was = out.get(i);
    out.set(i, { text: [was?.text, text].filter(Boolean).join("\n\n"), held: (was?.held ?? 0) + (held ?? 0) });
  };
  let i = 1;
  for (const st of turn?.steps ?? []) {
    if (st.k === "text" || st.k === "final") { put(i, st.r ?? "", st.h ?? 0); i++; continue; }
    if (st.k !== "group") continue;
    const named = st.calls.length;
    for (const [j, text] of Object.entries(st.rc ?? {})) if (Number(j) < named) put(i + Number(j), text, 0);
    for (const [j, held] of Object.entries(st.hc ?? {})) if (Number(j) < named) put(i + Number(j), "", held);
    i += named + (st.count > named ? 1 : 0);
  }
  const last = turn?.finals?.length ? (turn.after ?? []).join("\n\n").trim() : turn ? reply(turn) : "";
  if (last) put(i, (turn.reasoning ?? []).join("\n\n"), turn.held ?? 0);
  return out;
}

// Whether a cell of a turn as the pane holds it (no thinking kept) can have thinking of its own:
// a text, the reply, and a call with no text straight before it. A group's first call that
// follows a text cannot, since what the model thought there is the text's (turns.js addStep).
// One that follows a marked answer can: the answer keeps only what came before it (takeFinal).
// So a call's detail has the tab only where the session can hold something for it; whether it
// does is known once it is read.
export function mayThink(turn, cell) {
  let i = 1;
  let afterText = false;
  for (const st of turn?.steps ?? []) {
    if (st.k === "text" || st.k === "final") { if (i === cell) return true; i++; afterText = st.k === "text"; continue; }
    if (st.k !== "group") continue;
    const named = st.calls.length;
    if (cell >= i && cell < i + named) return !(cell === i && afterText);
    i += named + (st.count > named ? 1 : 0);
    afterText = false;
  }
  // The reply, after the steps.
  return i === cell;
}

// A turn's reasoning let go of, once a later turn is the one wanted.
function strip(turn) {
  if (turn.reasoning?.length) turn.reasoning = [];
  for (const st of turn.steps ?? []) { if (st.r) delete st.r; if (st.rc) delete st.rc; }
}
// A turn the read has passed, let go of: its steps, texts and counts, which a read from the
// top of a long session (no line has the turn's time) would otherwise hold for every turn
// before the one wanted. Its time and prompt stay, since the wanted turn is found by them, and
// so does its place among the turns.
export function shed(turn) {
  strip(turn);
  turn.steps = [];
  turn.after = [];
  turn.errors = [];
  turn.latest = "";
  turn.latestParts = [];
  turn.usage = {};
  turn.toolNames = {};
  if (turn.finals) turn.finals = [];
  if (turn.wakes) turn.wakes = [];
}

// Reads one turn's thinking. read(offset, chunk): the extractor's output for that part of the
// session, with reasoning, as a promise of its text. The turn is found by ts (its start as the
// reader has it, turn.ts) and prompt (turn.prompt), whichever are given, and among several
// such turns by n, its number from the session's first turn: the one at that place, else the
// first after it, since a read with reasoning can hold a turn the pane's does not (thinking
// that came with no prompt opens one) and so never fewer before it. alive: asked between
// chunks, and a false answer ends the read (null).
// The session is read from its start, since a turn does not know where in the file it begins,
// and the read stops at the first chunk that ends past the turn. Only the wanted turn's
// thinking is held at the end: an earlier turn is let go of as the read passes it (shed).
// seek(iso): optional; the extractor's answer to "where does the first line with this time
// start" (extract.sh seek), as a promise of its text. With it and a ts the read starts at the
// turn's own first line, so a late turn of a long session costs one chunk and not the whole
// file. The top-of-file read is the fallback: for a turn whose time is not a line's (no such
// line found), when the read from there does not find the turn, and when another turn with the
// same time and prompt follows it there: which of them is wanted is told by n alone.
// head: prompt is only the turn's first that many characters (a request to the session server
// carries no more: PROMPT_HEAD), so a turn matches when its prompt starts with it.
// base, near: how much one read takes, from the top and from the wanted turn (thinkChunks).
// top: where the session starts in its file (a fork's does not start at its first line); a line
// found before it is not the session's. events:
// gives, for each read, what turns.js applyAs takes, for a session whose events are read as others.
// Returns { found, cells }: found false when the session no longer has that turn, with
// missing true when the session's file is not there.
export async function readThinking({ read, seek = null, ts = null, prompt = null, head = null, n = null, alive = null, base = 1 << 20, near = base, top = 0, events = null }) {
  if (seek && ts != null) {
    let from = null;
    try { from = seekOffset(await seek(new Date(ts).toISOString())); } catch { from = null; }
    if (alive && !alive()) return null;
    if (from != null && from > 0 && from >= top) {
      // From its own line the turn is the first with its time and prompt: its number from the
      // session's first turn means nothing here.
      const got = await readFrom({ read, ts, prompt, head, n: null, alive, base: near, from, events });
      if (!got || (got.found && !(got.twin && n != null))) return got;
    }
  }
  return readFrom({ read, ts, prompt, head, n, alive, base, from: top, events });
}
// The offset in a seek's answer, or null.
export function seekOffset(text) {
  for (const line of String(text ?? "").split("\n")) {
    if (!line.includes('"seek"')) continue;
    try { const j = JSON.parse(line); if (j?.k === "seek") return Number.isInteger(j.offset) && j.offset >= 0 ? j.offset : null; } catch { /* not this line */ }
  }
  return null;
}
async function readFrom({ read, ts, prompt, head, n, alive, base, from, events }) {
  const event = events?.() ?? null;
  const s = newSession("thinking", "");
  s.offset = from;
  const named = ts != null || prompt != null;
  const isIt = (t) => (ts == null || t.ts === ts) && (prompt == null || (head != null ? String(t.prompt ?? "").slice(0, head) : t.prompt) === prompt);
  const at = () => {
    if (!named) return n != null && n <= s.turns.length ? n - 1 : -1;
    let first = -1;
    for (let i = 0; i < s.turns.length; i++) {
      if (!isIt(s.turns[i])) continue;
      if (n == null || i >= n - 1) return i;
      if (first < 0) first = i;
    }
    // Only ones before its place: the one wanted is not read yet, unless the file has ended.
    return s.size != null && s.offset >= s.size ? first : -1;
  };
  let chunk = base;
  let passed = 0;
  for (let guard = 0; guard < 1e6 && chunk; guard++) {
    if (alive && !alive()) return null;
    const r = parseChunk(await read(s.offset, chunk));
    if (r.missing) return { found: false, cells: new Map(), missing: true };
    s.size = r.size;
    // OpenCode's reader gives the turns after the last finished one again on each read.
    if (r.rewind) { rewindTail(s); passed = Math.min(passed, s.turns.length); }
    for (const e of r.events) applyAs(s, e, event);
    s.offset += r.used;
    const i = at();
    // The turn after it has begun: the wanted one is whole.
    if (i >= 0 && i < s.turns.length - 1) break;
    for (const end = i >= 0 ? i : s.turns.length - 1; passed < end; passed++) shed(s.turns[passed]);
    chunk = nextChunk(s, r.used, chunk, base);
  }
  const i = at();
  const turn = s.turns[i] ?? null;
  const twin = Boolean(turn) && named && s.turns.slice(i + 1).some(isIt);
  return { found: Boolean(turn), cells: turn ? turnThinking(turn) : new Map(), ...(twin ? { twin } : null) };
}

// ---- a read's answer as the session server sends it (server/index.js thinking) ----
// How much of a turn's prompt a request carries to name the turn.
export const PROMPT_HEAD = 2000;
// The most characters of thinking one answer carries, as JSON text.
export const WIRE_CHARS = 300000;
// The most UTF-8 bytes of an answer's cells, their own fields included, so that the reply stays
// under the server's 1 MiB limit however many cells it has and whatever is around them.
export const WIRE_BYTES = 1000000;
// How much of text fits in chars characters and bytes UTF-8 bytes as JSON text, its two quotes
// included: { keep, chars, bytes }, keep in the text's own characters, never half of a pair.
function fits(text, chars, bytes) {
  let c = 2;
  let b = 2;
  let i = 0;
  while (i < text.length) {
    const u = text.charCodeAt(i);
    const low = u >= 0xd800 && u <= 0xdbff ? text.charCodeAt(i + 1) : 0;
    const pair = low >= 0xdc00 && low <= 0xdfff;
    let dc = 1;
    let db = 1;
    if (pair) { dc = 2; db = 4; }
    else if (u === 34 || u === 92 || u === 8 || u === 9 || u === 10 || u === 12 || u === 13) dc = db = 2;
    // Another control character, or half a pair on its own, is written as \uXXXX.
    else if (u < 32 || (u >= 0xd800 && u <= 0xdfff)) dc = db = 6;
    else if (u > 0x7ff) db = 3;
    else if (u > 0x7f) db = 2;
    if (c + dc > chars || b + db > bytes) break;
    c += dc;
    b += db;
    i += pair ? 2 : 1;
  }
  return { keep: i, chars: c, bytes: b };
}
const CUT_NOTE = "[The rest of this turn's thinking is not shown: it is over what one answer of the session server carries]";
// { found, missing, cells: [{ cell, text, held, cut }] }, cells in the turn's order. Past max
// characters, or room bytes with the cells' own fields, a cell's text is cut (cut true) and the
// cells after it carry no text. Null when the cells do not fit even with no text.
export function thinkingWire(got, max = WIRE_CHARS, room = WIRE_BYTES) {
  let left = max;
  const all = [...(got?.cells ?? [])].sort((a, b) => a[0] - b[0]);
  let bytes = room;
  for (const [cell, c] of all) bytes -= JSON.stringify({ cell, text: "", held: c.held ?? 0, cut: true }).length + 1;
  if (bytes < 0) return null;
  const cells = all.map(([cell, c]) => {
    const text = c.text ?? "";
    if (!text) return { cell, text, held: c.held ?? 0 };
    const f = fits(text, left, bytes);
    if (f.keep === text.length) { left -= f.chars; bytes -= f.bytes; return { cell, text, held: c.held ?? 0 }; }
    left = 0;
    return { cell, text: text.slice(0, f.keep), held: c.held ?? 0, cut: true };
  });
  return { found: Boolean(got?.found), missing: Boolean(got?.missing), cells };
}
// The same answer as readThinking gives it, from the server's: a cut cell says so in its text.
export function thinkingFromWire(ok) {
  const cells = new Map();
  for (const c of Array.isArray(ok?.cells) ? ok.cells : []) {
    if (!Number.isInteger(c?.cell)) continue;
    const text = typeof c.text === "string" ? c.text : "";
    cells.set(c.cell, { text: c.cut ? [text, CUT_NOTE].filter(Boolean).join("\n\n") : text, held: Number.isInteger(c.held) ? c.held : 0 });
  }
  return { found: ok?.found === true, missing: ok?.missing === true, cells };
}

// What the tab says for one row, from a read's answer (entry: { st: "wait" | "ok" | "err",
// found, cells }) and the row's cell: { st, text, held, note, empty }. note is one dim line;
// empty is what a tab with nothing to show says instead (emptyThinking), or null.
export function thinkingView(entry, cell, harness = "claude", on = null) {
  const line = (st, note) => ({ st, text: "", held: 0, note, empty: null });
  if (!keepsThinking(harness) && UNREAD[harness]) return { ...line("none", null), empty: UNREAD[harness] };
  if (!entry || entry.st === "wait") return line("wait", "Reading…");
  if (entry.st === "err") return line("err", "Couldn't read the thinking from the session");
  if (!entry.found) return line("none", "The session no longer has this turn");
  const c = entry.cells.get(cell);
  if (c?.text) return { st: "ok", text: c.text, held: c.held, note: c.held ? heldText(c.held) : null, empty: null };
  const held = c?.held ?? 0;
  const summaries = held > 0 && [...entry.cells.values()].some((x) => x.text);
  return { st: held ? "ok" : "none", text: "", held, note: null, empty: emptyThinking({ held, summaries, harness, on }) };
}
