// agent-threads: turns from extractor events. Plain JavaScript with no Herdr imports, so
// the tests run it under bun or node.
//
// One row per prompt a person (or another session, or a schedule) gave the agent, and one
// per task notification that wakes the agent after a row has ended (its sender is
// "task-notification"). Auto-continuations, and task notifications that land while a row
// is still open, are folded into the row above: their tokens and tool calls count, their
// text does not replace the row's final reply.
//
// Work that starts by itself after a row ended (a "w" event: a Codex goal's task, a Claude Code
// loop tick or scheduled line with no prompt of its own) is a row too (turn.self), with no
// prompt and a sender that says what started it. It is made once the work does something
// (s.pendingSelf until then), so one that does nothing leaves no row. A task notification that
// lands while such a row works keeps its own row, as it has with no row open. What Claude Code does
// after a compaction at the start of a file, before any prompt, is such a row too.
//
// A slash command line (/usage, /clear, a skill) waits as s.pendingCmd. Local commands
// never start a model turn, so they never become rows; a skill or custom command does,
// and becomes a row titled "/name args". Its text is a meta line naming the command line as
// parent, which makes the row at once, even with another row open. Failing that, the row
// comes when the model starts working between turns. A command line logged during a turn
// with no such meta line never becomes a row: the model events after it belong to that turn.
//
// The reply: the text a harness marks as the answer ("t" with a: 1) is the row's reply, and
// nothing after it folds it into the work, cuts it or replaces it. Several in one row are each
// whole, in order (reply). In a row with no mark (Antigravity, Cursor, transcripts written
// without marks) the reply is the text after the row's last call.
//
// A row closes when the model finishes a reply (an "s" event). Claude Code writes the
// turn_duration line ("d") for most turns but not all: it can stop for days in one session,
// so that line alone would leave a row open and pile every later turn onto it. When it does
// come, its time replaces the estimate an "s" made. A tool call never holds a row open.
//
// A prompt that arrives while a row is still open (a peer message, a queued or scheduled
// prompt) takes everything after it. An open row that has its reply ends there. One with no
// reply waits: Claude answers both in one model turn, and the next close marks it answered
// together. Only an interrupt line marks a row interrupted.
//
// A restart or a usage limit can end a turn with no reply: only "No response requested." or
// a limit message. When the next prompt's turn then replies, the first row says "Answered in
// #N" (turn.answeredIn), since that reply follows on from it. Who sent the next prompt does
// not matter: text sent through hc is written just as typed text is.
//
// Every row has a sender: the person ("you"), an hc report or request (a human-origin
// prompt wrapped in <hc from="...">), a peer session (<agent-message from="...">), a
// schedule or the SDK. turn.agent is true for every sender but the person, and the shown
// prompt is the message without its wrapper tags. A typed prompt a sender rule matches is
// an agent message too (ruleSender).

import { ended, runsOn, waits } from "./again.js";
import { burnCopy, sessionPrompt, sessionTokens } from "./burn.js";
import { apartOf, placeOf, turnBy } from "./held.js";
import { hash, PI_FILE } from "./ids.js";
import { failedBy, noteRan, runs } from "./ran.js";
import { ranFor } from "./together.js";

const OWN_ROW = new Set(["human", "peer", "scheduled", "sdk"]);

// on: the machine the file is on, for a session on another machine (absent for this computer's).
export function newSession(id, file, on = null) {
  return {
    ...(on ? { on } : {}),
    id, file, offset: 0, size: null, head: null, title: null, agentName: null, turns: [], seg: null, startedAt: null,
    open: [], pendingCmd: null, pendingSelf: null, clearAt: null, followActive: false, followSince: null, version: 0,
    ctx: null, settled: 0, anchor: null, clock: null, since: null, from: null, back: false, guess: null,
    // How many prompts of each text this read has had, for their keys in clock (clockStart).
    clockSeen: null,
    // Subagents (Claude Code): each one's state by its call's id and by its agent id, from its
    // launch result ("r") and its task notification ("n"): running, completed, failed,
    // stopped or killed, with the notification's time and tokens.
    agents: new Map(), agentIds: new Map(),
    // Lines the reader skipped (noteSkip): before the first turn, and in all for the debug
    // report. Here so that a session read again from the top (main.js restart) starts at none.
    skippedHead: null, skipped: null,
    // Calls waiting for their result ("x"), by call id: the call's record (a group's info) and
    // its turn.
    calls: new Map(),
    // The loading chart's series (core/burn.js), made at the first timed count or prompt, and
    // its copy at the last settle (OpenCode, so about 14 KB there). Kept, and still filled,
    // after the read ends, though only the loading state draws it.
    burn: null, burnSettled: null,
    // The last settled turn as it stood there, while one that goes on has its place (goOn).
    whole: null,
    // Each turn that still ran at the last settle, with what a later prompt's answer or stop changes on it.
    ran: null,
  };
}

// How many task notifications are kept for ids no launch has named yet (background
// commands and watches send them too).
const AGENT_KEEP = 2000;

// Cursor records no turn times. The pane gives a prompt and an end of turn it sees arrive the
// time it saw them ("at", in ms): s.clock (an object, set by the panel) keeps them, so a turn's
// time is only what the pane watched. A turn first read from the file keeps a null start, and a
// file read again from the top keeps the times it had. A time belongs to a prompt, not to a
// place in the file, which can hold another prompt once it is written again: the key is the
// prompt's hash and how many of that text came up to it. A prompt Cursor gave no time shows
// its start as its time, marked as only seen (tsSeen, ids.js).
const CLOCK = new WeakMap(); // each turn's entry in its s.clock
function clockStart(s, turn, e) {
  if (!s.clock) return;
  const h = hash(turn.prompt);
  s.clockSeen ??= new Map();
  const k = (s.clockSeen.get(h) ?? 0) + 1;
  s.clockSeen.set(h, k);
  const c = (s.clock[`${h}|${k}`] ??= { start: typeof e.at === "number" ? e.at : null, end: null });
  CLOCK.set(turn, c);
  if (turn.ts || c.start == null) return;
  turn.ts = c.start;
  turn.tsSeen = true;
}
function clockEnd(turn, e) {
  const c = CLOCK.get(turn);
  if (!c || c.start == null) return;
  if (c.end == null && typeof e.at === "number") c.end = e.at;
  if (c.end != null) { turn.durationMs = Math.max(0, c.end - c.start); turn.endTs = c.end; }
}

// An event's time in ms, or null.
const ms = (ts) => {
  const n = typeof ts === "string" ? Date.parse(ts) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

// How many calls wait for a result at most: past it the oldest goes. (Antigravity's stay on the list
// once they have one, so it fills in a long session.)
const CALLS_KEEP = 5000;

// A tag's attribute value, or null: attr('<hc from="t7 review">', "from") is "t7 review".
// One pattern per attribute name, made once.
const ATTR = new Map();
function attr(tag, name) {
  let re = ATTR.get(name);
  if (!re) ATTR.set(name, (re = new RegExp(`\\s${name}="([^"]*)"`)));
  const m = tag.match(re);
  return m ? m[1].trim() || null : null;
}

const SPACE = /\s/;
const WORD = /\w/;
// An hc wrapper at the start of a prompt: { tag, body } with the body up to a closing
// </hc> that ends the text (only whitespace after it), or null. The same split as the
// pattern /^\s*(<hc\b[^>]*>)([\s\S]*?)(?:<\/hc>\s*)?$/, done with indexOf: that lazy
// pattern tried the end anchor at every character of a long prompt, which was most of the
// read's time on a busy transcript (test S1 in test/render.test.js).
function hcSplit(t) {
  let i = 0;
  while (i < t.length && SPACE.test(t[i])) i++;
  if (!t.startsWith("<hc", i) || (i + 3 < t.length && WORD.test(t[i + 3]))) return null;
  const close = t.indexOf(">", i + 3);
  if (close < 0) return null;
  const rest = t.slice(close + 1);
  let e = rest.length;
  while (e > 0 && SPACE.test(rest[e - 1])) e--;
  const body = e >= 5 && rest.startsWith("</hc>", e - 5) ? rest.slice(0, e - 5) : rest;
  return { tag: t.slice(i, close + 1), body };
}

// The messages in a peer prompt, as [name, attributes, text], the way
// /<(agent-message|teammate-message)\b([^>]*)>([\s\S]*?)(?:<\/\1>|$)/g matches them: each
// opening tag, then its text up to the first closing tag of the same name or the end. Another
// session's tag counts only where Claude Code writes it: at the start of a line, the first message
// right under its heading (HEADED). So does its closing tag when there is one there. A message may
// name either in its text, and one with no tags of its own (Codex) may show a whole example.
const SESSION_TAG = "cross-session-message";
const PEER_TAGS = ["agent-message", "teammate-message", SESSION_TAG];
const HEADED = /^(?:(?:Another Claude session|A peer session)[^\n]*\n)?\s*$/;
function tagAt(t, name, pos) {
  if (name !== SESSION_TAG) return t.indexOf(`<${name}`, pos);
  if (pos === 0 && t.startsWith(`<${name}`)) return 0;
  const i = t.indexOf(`\n<${name}`, Math.max(0, pos - 1));
  return i < 0 ? -1 : i + 1;
}
function peerMsgs(t) {
  const out = [];
  let pos = 0;
  // Each name's next place, looked for again only once passed: many short messages stay cheap.
  const next = PEER_TAGS.map((n) => tagAt(t, n, 0));
  let ownLine = true;
  while (pos < t.length) {
    let k = -1;
    for (let i = 0; i < next.length; i++) {
      if (next[i] >= 0 && next[i] < pos) next[i] = tagAt(t, PEER_TAGS[i], pos);
      if (next[i] >= 0 && (k < 0 || next[i] < next[k])) k = i;
    }
    if (k < 0) break;
    const name = PEER_TAGS[k];
    const at = next[k];
    const after = at + 1 + name.length;
    if (after < t.length && WORD.test(t[after])) { pos = at + 1; continue; }
    if (name === SESSION_TAG && !out.length && !HEADED.test(t.slice(0, at))) { next[k] = -1; continue; }
    const gt = t.indexOf(">", after);
    if (gt < 0) break;
    const line = name === SESSION_TAG && ownLine ? t.indexOf(`\n</${name}>`, gt) : -1;
    if (name === SESSION_TAG && line < 0) ownLine = false;
    const end = line < 0 ? t.indexOf(`</${name}>`, gt + 1) : line + 1;
    out.push([name, t.slice(after, gt), t.slice(gt + 1, end < 0 ? t.length : end)]);
    pos = end < 0 ? t.length : end + name.length + 3;
  }
  return out;
}
// Claude Code's notices for the model on a message that may repeat what other people wrote: a tag,
// a line break and one sentence, given here by how it begins. BEFORE stand before an agent's
// reply, with or without an empty line after; AFTER stand after the message another session sent.
// One or both may be there, in any order. unnoticed gives the message without them. The same words
// anywhere else are the agent's own and stay, and so does a notice with nothing beside it.
const RELAY = "<artifact-content-authored-by-others/>\n";
const DEVICE = "<remote-control-device-report/>\n";
const BEFORE = [[RELAY, "This agent read Artifact content written by people other than you"], [DEVICE, "This agent read text marked as coming from a Remote Control session"]];
const AFTER = [[RELAY, "The session that sent this message has handled Artifact content written by people other than you"], [DEVICE, "The session that sent this message has handled text marked as coming from a Remote Control session"]];
function unnoticed(text, session) {
  let t = text;
  const left = [...(session ? AFTER : BEFORE)];
  // Where the notice stands: its start after a message, its end before one; -1 when it is not there.
  const place = ([tag, says]) => {
    if (session) {
      const at = t.lastIndexOf(`\n${tag}${says}`);
      return at < 0 || t.includes("\n", at + 1 + tag.length) ? -1 : at;
    }
    return t.startsWith(tag) && t.slice(tag.length, tag.length + 200).trimStart().startsWith(says) ? t.indexOf("\n", tag.length) : -1;
  };
  for (;;) {
    const k = left.findIndex((n) => place(n) >= 0);
    if (k < 0) return t || text;
    const at = place(left[k]);
    t = (session ? t.slice(0, at) : t.slice(at)).trim();
    left.splice(k, 1);
  }
}
// What a teammate's hand-off carries. When a teammate ends its turn, Claude Code sends the
// session that started it a record, not plain text: {"type":"idle_notification","from":…,
// "timestamp":…,"idleReason":…, …,"result":"<the reply>"}. Gives the reply. The name is
// "result" in real sessions (2.1.333 to 2.1.348). Should another version rename it, the reply is
// the record's last field, when that is text and not one of the notice's own (NOTICE). Any other text, JSON or not, and a
// notice with no reply, is given back as it is.
const NOTICE = new Set(["type", "from", "timestamp", "idleReason", "summary", "completedTaskId", "completedStatus", "failureReason"]);
function handoff(text) {
  if (!text.startsWith("{") || !text.includes("idle_notification")) return text;
  let r;
  try { r = JSON.parse(text); } catch { return text; }
  if (r.type !== "idle_notification") return text;
  const last = Object.keys(r).pop();
  const said = r.result ?? (NOTICE.has(last) ? null : r[last]);
  return (typeof said === "string" && said.trim()) || text;
}
// A prompt body without hc tags; most bodies have none, so the scan is skipped.
const stripHc = (b) => (b.includes("<hc") || b.includes("</hc") ? b.replace(/<\/?hc\b[^>]*>/g, "") : b);

// Who sent a prompt, and the prompt without its wrapper tags: { sender, body }.
// sender.kind: you, hc, peer, scheduled, sdk, or the origin kind of a row that opened a
// session (task-notification, auto-continuation). Names are kept as given.
// A peer message's name is its teammate_id, else the origin's name (originName, e.g.
// "general-purpose" for a subagent's hand-back, whose from= is only an id), else its from-name,
// else its from.
export function senderOf(origin, text, originName = null) {
  const t = text ?? "";
  const o = origin ?? "human";
  if (o === "human") {
    const m = hcSplit(t);
    if (m && attr(m.tag, "from")) {
      const reach = attr(m.tag, "reach");
      return { sender: { kind: "hc", name: attr(m.tag, "from"), ...(reach ? { request: true } : {}) }, body: stripHc(m.body).trim() };
    }
    return { sender: { kind: "you" }, body: t };
  }
  if (o === "peer") {
    // <agent-message from="helper-a">…</agent-message>, or the shape Claude Code writes
    // today, <teammate-message teammate_id="helper-a" color=… summary=…>…</teammate-message>,
    // or <cross-session-message from="…" from-name="stock-check" …>…</cross-session-message> from
    // another session, sometimes several in one prompt. The body is the messages' text, a hand-off's reply in
    // place of its record (handoff).
    const msgs = peerMsgs(t);
    if (!msgs.length) return { sender: { kind: "peer", ...(originName ? { name: originName } : {}) }, body: t };
    const names = [...new Set(msgs.map((m) => attr(` ${m[1]}`, "teammate_id") ?? (originName || (attr(` ${m[1]}`, "from-name") ?? attr(` ${m[1]}`, "from")))).filter(Boolean))];
    const name = names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0];
    const body = msgs.map((m) => unnoticed(handoff(m[2].trim()), m[0] === SESSION_TAG)).filter(Boolean).join("\n\n");
    return { sender: { kind: "peer", ...(name ? { name } : {}) }, body: body || t.replace(/<\/?(agent|teammate|cross-session)-message\b[^>]*>/g, "").trim() };
  }
  return { sender: { kind: o }, body: t };
}

// Sender rules (settings.js parseSenders, kept on the session as s.senders): a prompt typed
// in the terminal (sender "you", not a command) that a rule matches is an agent message,
// { kind: "peer", name, rule: its number, ruleLabel }. A rule sees the prompt's first line
// from its first non-space, up to RULE_TEXT characters: a sender's mark sits at the start
// ("<seat> hourly 2026-11-18T01:47:20Z", "From <seat>:", with a seat name of up to 60
// characters), and a short text keeps the most work a rule can take small (settings.js
// senderCost bounds it from the pattern, at load). Never a reply, and never a turn that
// already carries an agent marker. No clock is read: a rule that loads always runs.
export const RULE_TEXT = 100;
export function ruleSender(rules, prompt) {
  if (!rules?.length || typeof prompt !== "string") return null;
  let a = 0;
  while (a < prompt.length && a < RULE_TEXT && /\s/.test(prompt[a])) a++;
  let head = prompt.slice(a, a + RULE_TEXT);
  const nl = head.indexOf("\n");
  if (nl >= 0) head = head.slice(0, nl);
  for (const r of rules) {
    r.re.lastIndex = 0;
    const m = r.re.exec(head);
    if (!m) continue;
    const name = r.named ? (m.groups?.sender ?? "").trim().slice(0, 60) : "";
    if (r.named && !name) continue;
    return { kind: "peer", ...(name ? { name } : {}), rule: r.n, ruleLabel: r.label };
  }
  return null;
}

// A turn the rules may mark: typed in the terminal, or marked by a rule before.
export const typedTurn = (t) => !t.cmd && (t.sender?.kind === "you" || t.sender?.rule != null);

// Marks one turn by the rules; true when its sender changed.
export function markTurn(turn, rules) {
  if (!typedTurn(turn)) return false;
  const next = ruleSender(rules, turn.prompt) ?? { kind: "you" };
  const was = turn.sender;
  if (was.kind === next.kind && was.name === next.name && was.rule === next.rule && was.ruleLabel === next.ruleLabel) return false;
  turn.sender = next;
  turn.agent = next.kind !== "you";
  return true;
}

// New sender rules for a session already read: its typed turns are marked again from
// turns[from], until the clock (performance.now) passes until, checked after each turn (a
// turn costs at most the rules' step budget, settings.js SENDER_TOTAL).
// Each turn whose sender changed takes the session's next version (turn.v), so a view's
// rows for it are built again. Returns where it stopped (turns.length when done).
export function remarkSenders(s, rules, from = 0, until = Infinity) {
  s.senders = rules;
  const v = s.version + 1;
  let changed = false;
  let i = from;
  // The turns beside the run (held.js), a few pins, with the first of them.
  if (!from) for (const t of apartOf(s.turns)?.values() ?? []) if (markTurn(t, rules)) { t.v = v; changed = true; }
  while (i < s.turns.length) {
    if (markTurn(s.turns[i], rules)) { s.turns[i].v = v; changed = true; }
    i++;
    if (until !== Infinity && (globalThis.performance?.now?.() ?? Date.now()) > until) break;
  }
  if (changed) s.version = v;
  return i;
}

function newTurn(s, e) {
  // A command line keeps its origin: one a peer, a schedule or the SDK sent is theirs, not
  // the person's, so it hides with the other agent turns.
  const o = e.o ?? "human";
  const said = e.cmd ? { sender: { kind: o === "human" ? "you" : o }, body: e.t ?? "" } : senderOf(e.o, e.t, typeof e.n === "string" ? e.n : null);
  const body = said.body;
  // A typed prompt a sender rule matches is an agent message (ruleSender).
  const sender = (!e.cmd && said.sender.kind === "you" && ruleSender(s.senders, body)) || said.sender;
  return {
    n: s.turns.length + 1,
    // The session's version when the turn last changed (apply).
    v: s.version,
    ts: e.ts ? Date.parse(e.ts) : null,
    origin: e.o,
    prompt: body,
    sender,
    agent: sender.kind !== "you",
    cmd: Boolean(e.cmd),
    // The texts said since the last call. after.marked: how many, when the last is marked as the
    // answer (say). It sits on the list, so it goes with it.
    after: [],
    tools: 0,
    // Tool calls in background wake-ups after the reply (not in tools), and in the latest one.
    followTools: 0,
    wakeTools: 0,
    toolNames: {},
    // The work before the reply, in order (addStep): the agent's interim text, and groups of
    // the tool calls in a row between texts, each call by its tool name and its id (ids). The
    // text after the last group is not a step. A marked answer that a call came after is one of
    // its own kind ("final"): it stays part of the reply (turn.finals, made with the first one,
    // holds the same objects) and is never shown as work.
    steps: [],
    // When the text after the last call began (the reply's or the next text step's start).
    afterAt: null,
    // The response that wrote the newest of those texts (say, byOf).
    afterBy: null,
    usage: {},
    // The id of the newest count in usage: an id of digits alone sorts first among an object's
    // keys, so the newest is not always the last of them (core/usage.js).
    usageLast: null,
    // Codex names the model before the prompt it applies to (a "ctx" event).
    model: s.ctx?.m ?? null,
    effort: s.ctx?.e ?? null,
    durationMs: 0,
    done: false,
    interrupted: false,
    followups: 0,
    errors: [],
    compactions: 0,
    endTs: null,
    answeredBy: null,
    answeredIn: null,
    latest: "", // the final text of the last background update that said something
    latestAt: null, // when that text began: the time of its first part
    latestParts: [],
    // Each background update that said something keeps its final text here, in order
    // (turn.updates, made with the first one), so a later update never drops an earlier one,
    // and when that text began beside it (turn.updatesAt, as latestAt).
    // Pasted images: media type and paste number ([Image #N]) each, and what image.sh finds
    // them by: the prompt line's uuid (Claude Code), turn id and ordinal (Codex), or the
    // message id (OpenCode) or entry id (Pi). src is the temp file a Pi paste names.
    images: Array.isArray(e.img)
      ? e.img.map((mt, i) => ({ mt: String(mt), n: Number.isInteger(e.ids?.[i]) ? e.ids[i] : null,
        src: typeof e.src?.[i] === "string" && e.src[i].length <= 300 ? e.src[i] : null }))
      : [],
    imgLine: typeof e.u === "string" && /^[0-9A-Za-z_-]{8,80}$/.test(e.u) ? e.u : null,
    // Work that started by itself (openSelf).
    ...(e.self ? { self: true } : {}),
  };
}

// Steps (turn.steps): the text said since the last call becomes an interim text step, and the
// call joins the group of calls in a row, or starts one. Herdr draws nothing for Markdown
// over 4,096 characters, so a text step keeps STEP_TEXT; a group keeps its first STEP_CALLS
// names and counts the rest (the ATIF export's reader, keepWakes, names them all). Past
// STEP_MAX steps, later text is dropped (counted) and calls join the last group, so a turn of
// thousands of calls stays small. STEP_TEXT is under ui.js MD_MAX, the size the reply's
// Markdown blocks are cut to. A "final" step (takeFinal) is
// a marked answer in its place: whole, and kept past STEP_MAX.
//
// Times: a text step's at is when its first text was written. A group with a call that has an
// input summary or a time keeps a record per call (info, beside ids): in, the input in up to
// 120 characters; at, when the call was made; rt, when its result was written; f, whether it
// failed (null when the result does not say). A result ("x") fills rt and f by the call's id.
// done: it ended, at no time the session has (OpenCode and Antigravity, whose calls keep a record
// with no time too, since their result can still say they failed).
export const STEP_TEXT = 3400;
export const STEP_CALLS = 200;
export const STEP_MAX = 300;
// A subagent call's name, as ui.js toolKind sees it (kept here: turns.js imports nothing).
const AGENT_CALL = /^(task|agent|subagent|spawn(_\w+)?|delegate(_\w+)?)$/i;

// A text since the last call, marked as the answer (e.a) or not. One that is not, right after
// an answer, is a note (after.note): the answer is set apart first, so the two are never one
// list, and an answer after a note makes the note a step. marked: how many texts, when they are
// an answer; thought and held: how much reasoning came before the last (the export only).
function say(w, e) {
  // A marked text of spaces alone marks nothing.
  if (e.a && !/\S/.test(e.t)) e = { ...e, a: undefined };
  if (!e.a && w.after.marked) {
    takeFinal(w);
    if (w.finals) w.after.note = true;
  } else if (e.a && w.after.note) noteStep(w);
  const after = w.after;
  if (!after.length) w.afterAt = ms(e.ts);
  // The response that wrote it: its id where the text's line names one (Claude Code, Pi), else
  // how many counts the turn has so far, since the next count to come is then its response's
  // (Codex, OpenCode and Antigravity write a response's count after its text).
  if (w.usage) w.afterBy = typeof e.id === "string" && e.id ? e.id : Object.keys(w.usage).length;
  after.push(e.t);
  if (e.a) after.marked = after.length;
  // Once the row has ended, a note after its answer is work at once: no end need follow it.
  else if (w.done) foldNote(w);
  if (!e.a && !after.note) return;
  after.thought = w.reasoning?.length ?? 0;
  after.held = w.held ?? 0;
}

// by, on a text or final step: the response that wrote it. Its id where the text's line names
// one (the key of its count in turn.usage, once that count has come), else its place among the
// turn's counts (the values of turn.usage, in order). The Inspector's Usage tab reads it
// (core/usage.js responseOf). An id is never swapped for a place: a key of digits alone sorts
// before the others, so a place taken now could be another count's later. Where the count is
// in hand, the step holds the key's own string, not a second copy of it.
function byOf(w) {
  const b = w.afterBy;
  if (b == null) return null;
  if (typeof b !== "string") return { by: b };
  const keys = Object.keys(w.usage ?? {});
  const i = keys.indexOf(b);
  return { by: i >= 0 ? keys[i] : b };
}

// Before a call, or a note: the marked texts leave `after` as one final, whole.
function takeFinal(w) {
  const { marked, thought, held } = w.after;
  if (!marked) return;
  const t = w.after.join("\n\n").trim();
  if (t) {
    const reason = w.reasoning?.slice(0, thought).join("\n\n") || "";
    const step = { k: "final", t, ...(reason ? { r: reason } : {}), ...(held ? { h: held } : {}), ...(w.afterAt != null ? { at: w.afterAt } : {}), ...byOf(w) };
    w.steps.push(step);
    (w.finals ??= []).push(step);
    if (w.reasoning) w.reasoning = w.reasoning.slice(thought);
    if (w.held) w.held -= held;
  }
  w.after = [];
  w.afterAt = null;
  if (w.afterBy != null) w.afterBy = null;
}

// A note that another answer follows, with no call between: a step of the work, with the
// reasoning that came before it and not what came since.
function noteStep(w) {
  const { thought, held } = w.after;
  const text = w.after.join("\n\n").trim();
  if (text) {
    const since = w.reasoning?.slice(thought);
    const more = (w.held ?? 0) - held;
    if (w.reasoning) w.reasoning = w.reasoning.slice(0, thought);
    if (w.held) w.held = held;
    const left = textStep(w, text, w.reasoning?.join("\n\n") || "") + more;
    if (since) w.reasoning = since;
    if (left || w.held) w.held = left;
  }
  w.after = [];
  w.afterAt = null;
  if (w.afterBy != null) w.afterBy = null;
}

// The text since the last call as a step of the work. Returns what reasoning the step does not
// carry (the ATIF export only): blocks with no text, and a text step's reasoning dropped with it
// past STEP_MAX. The step that is kept counts it.
function textStep(turn, text, reason) {
  const held = turn.held ?? 0;
  if (!text) return held;
  if (turn.steps.length >= STEP_MAX) {
    turn.stepsDropped = (turn.stepsDropped ?? 0) + 1;
    return held + (reason ? turn.reasoning.length : 0);
  }
  turn.steps.push({ k: "text", t: text.length > STEP_TEXT ? `${text.slice(0, STEP_TEXT - 1)}…` : text, cut: text.length > STEP_TEXT, ...(reason ? { r: reason } : {}), ...(held ? { h: held } : {}), ...(turn.afterAt != null ? { at: turn.afterAt } : {}), ...byOf(turn) });
  return 0;
}

// At a row's end: a note it ends on after a marked answer is work, not the reply.
function foldNote(turn) {
  if (!turn.finals || !turn.after.length || turn.after.marked) return;
  const held = textStep(turn, turn.after.join("\n\n").trim(), turn.reasoning?.join("\n\n") || "");
  if (held || turn.held) turn.held = held;
  turn.after = [];
  turn.afterAt = null;
  turn.afterBy = null;
  if (turn.reasoning) turn.reasoning = [];
}

const CALL_ID = /^[0-9A-Za-z_.:|-]{1,200}$/;
const PI_CALL_ID = /^[0-9A-Za-z_.:|+/=-]{1,1000}$/;
// owner: the turn a call's result belongs to, when the steps are a wake-up's (keepWakes).
function addStep(s, turn, name, id = null, e = null, owner = turn) {
  takeFinal(turn);
  const steps = turn.steps;
  const text = turn.after.join("\n\n").trim();
  const reason = turn.reasoning?.join("\n\n") || "";
  // Blocks with no text, before textStep adds to them the reasoning of a text it drops.
  const withheld = turn.held ?? 0;
  const held = textStep(turn, text, reason);
  // A text step ends the group before it; past STEP_MAX no text is added, so calls join it.
  // Subagent calls make a group of their own, apart from the commands and reads around them.
  const agent = AGENT_CALL.test(String(name ?? ""));
  let g = steps[steps.length - 1];
  if (g?.k === "group" && Boolean(g.agent) !== agent && steps.length < STEP_MAX) g = null;
  if (g?.k !== "group") { g = { k: "group", calls: [], count: 0 }; if (agent) g.agent = true; steps.push(g); }
  if (!text && reason) g.r = g.r ? `${g.r}\n\n${reason}` : reason;
  if (held) g.h = (g.h ?? 0) + held;
  // The same by call, for a read that wants one call's reasoning (core/thinking.js): what came
  // before this call with no text between, or with a text that was dropped past STEP_MAX (its
  // reasoning is text the session has, not withheld), under the call's place in the group
  // (g.count, which goes on past the calls the group names).
  if ((!text || held > withheld) && reason) (g.rc ??= {})[g.count] = reason;
  if (Math.min(withheld, held)) (g.hc ??= {})[g.count] = Math.min(withheld, held);
  if (s.keepWakes || g.calls.length < STEP_CALLS) {
    g.calls.push(String(name ?? "tool"));
    // The call's id in the transcript, for calls.sh to find its input and output on demand.
    // A group gets ids only once a call has one, so agents that record none carry no list.
    // Pi's readers take longer ids and more characters than the others', and opencode.sh refuses a
    // whole group's read for one id it does not take.
    const ok = typeof id === "string" && (PI_FILE.test(s.file) ? PI_CALL_ID : CALL_ID).test(id);
    if (ok && !g.ids) g.ids = g.calls.slice(0, -1).map(() => null);
    if (g.ids) g.ids.push(ok ? id : null);
    const input = typeof e?.in === "string" && e.in ? e.in.slice(0, 120) : null;
    const at = ms(e?.ts);
    // With no time either, where its result can still say that it ended and failed: OpenCode's
    // calls carry a status (st), Antigravity's their result's name (r).
    const keep = input || at != null || (ok && (typeof e?.r === "string" || e?.st !== undefined));
    if (keep && !g.info) g.info = g.calls.slice(0, -1).map(() => null);
    if (g.info) {
      const info = keep ? { in: input, at, rt: null, f: null } : null;
      g.info.push(info);
      if (info && ok) {
        s.calls ??= new Map();
        // r: the name the call's result comes under, where that is not the call's id (Antigravity).
        const under = typeof e.r === "string" ? e.r : id;
        s.calls.delete(under); // set again, it is the newest
        if (s.calls.size >= CALLS_KEEP) s.calls.delete(s.calls.keys().next().value);
        s.calls.set(under, { info, turn: owner, runs: runs(name) });
      }
    }
  }
  g.count++;
}

// A model turn starts: an "s" estimates its time from here. s.from: the earliest that the time a
// "d" gives can have begun. That is here, or where the work began that this comes into (going).
// s.back: work goes on though its row has ended (a Stop hook sent Claude back, or a notice ended
// the row of a scheduled tick).
const goingOn = (s) => s.open.length > 0 || s.followActive || s.back;
function startModelTurn(s, e, going) {
  s.back = false;
  s.since = e.ts ? Date.parse(e.ts) : null;
  if (!going || s.from == null) s.from = s.since;
  s.guess = null;
}

// The time a "d" gives. Claude Code's turn_duration (e.c) sometimes counts from many turns before
// (seen in 2.1.333 to 2.1.358: 1 in 100 of them, most by hours): one that is DURATION_OVER past
// the time there was is not believed, and the time there was is taken.
const DURATION_OVER = 180000;
function turnTime(s, e, end) {
  const room = e.c && end && s.from != null ? Math.max(0, end - s.from) : null;
  return room != null && e.ms > room + DURATION_OVER ? room : e.ms;
}

// A row ended by what came after it, at its own last activity.
function endRow(t) {
  t.done = true;
  if (!t.durationMs && t.endTs && t.ts) t.durationMs = Math.max(0, t.endTs - t.ts);
}

function openRow(s, e) {
  // Later events go to the new row, so an open row with its reply has nothing more to come.
  const above = s.turns[s.turns.length - 1];
  const going = goingOn(s);
  if (above) foldNote(above);
  s.open = s.open.filter((t) => {
    if (!hasReply(t)) return true;
    endRow(t);
    return false;
  });
  s.pendingSelf = null;
  startModelTurn(s, e, going);
  const turn = newTurn(s, e);
  s.turns.push(turn);
  s.open.push(turn);
  s.seg = "own";
  s.followActive = false;
  return turn;
}

// Work that starts by itself (s.pendingSelf) becomes a row once it does something.
function openSelf(s, e) {
  const { o, ts = e.ts, kept = [] } = s.pendingSelf;
  if (s.startedAt === null && ts) s.startedAt = Date.parse(ts);
  openRow(s, { o, ts, t: "", self: true });
  for (const k of kept) applyOne(s, k);
}
// Whether no row is open but such rows. A row that opens then ends them first (endSelf): what
// comes next is the new row's.
const onlySelf = (s) => s.open.every((t) => t.self);
function endSelf(s) {
  for (const t of s.open) endRow(t);
  s.open = [];
}

// A pending skill or custom command becomes a row once the model works on it.
function promote(s) {
  if (!s.pendingCmd) return;
  const e = s.pendingCmd;
  s.pendingCmd = null;
  openRow(s, e);
}

// What a turn ends with when it was cut off, not refused or broken.
const CUT_OFF = /^No response requested\b|\bhit your\b.*\blimit\b|\b(usage|rate) limit\b|\blimit reached\b|^API Error: 429\b/i;

// The rows before a turn with a reply that had no reply of their own and were only cut off. Work
// that started by itself answers none, and one that stands between is stepped over.
function linkAnswer(s, cur) {
  if (!hasReply(cur) || cur.self) return;
  for (let i = placeOf(s.turns, cur.n) - 1; i >= 0; i--) {
    const t = s.turns[i];
    if (t.self) continue;
    if (hasReply(t) || t.interrupted || t.answeredBy || !t.errors.length || !t.errors.every((x) => CUT_OFF.test(x))) return;
    t.answeredIn = cur.n;
    t.v = s.version;
  }
}

// Every open row is done: the shared end of "d" and "s".
function closeOpen(s, cur, end, e) {
  s.back = false;
  foldNote(cur);
  for (const t of s.open) {
    t.done = true;
    if (end) t.endTs = end;
    // Answered together with a later prompt: its reply is on that row. Not a turn with a line
    // left out (noteSkip): its reply may be the line itself. Not work that started by itself: it
    // has no prompt to answer.
    if (t !== cur && !t.self && !hasReply(t) && !t.skipped) t.answeredBy = cur.n;
  }
  if (s.clock) for (const t of s.open) clockEnd(t, e);
  s.open = [];
  s.followActive = false;
  linkAnswer(s, cur);
}

// The events that change no turn: a turn's version (v) moves for every other one. Subagent
// launches and notices (r, n) change what an open turn's subagent group shows: s.agentVer.
const NO_TURN = new Set(["title", "an", "ctx", "settle", "b", "r", "n", "w", "y"]);

// The first call of subagent id whose run is still going, or null.
function runOf(s, id) {
  for (const a of s.agents?.values() ?? []) if (a.of === id && a.st === "running") return a;
  return null;
}
// A run of a subagent has ended (r: its record, or one of no call): the runs before it are over
// too, and how one went whose own end was not read is not known.
function runsOver(s, r) {
  for (const a of s.agents?.values() ?? []) {
    if (a === r) return;
    if (a.of === r.of && a.st === "running") a.st = null;
  }
}
// An event as event(e) has it, where a reader gives one: the event, several in a list, or null
// for none.
export function applyAs(s, e, event = null) {
  const x = event ? event(e) : e;
  if (Array.isArray(x)) for (const y of x) apply(s, y);
  else if (x) apply(s, x);
}

// Applies one extractor event to a session, in file order. Every turn the event may have
// changed (the newest, every open one, any linkAnswer marks) takes the session's version as
// its own (turn.v), so a view can keep what it built for a turn until that turn changes.
export function apply(s, e) {
  const cur = s.turns[s.turns.length - 1];
  const open = s.open.length ? s.open.slice() : null;
  applyOne(s, e);
  const v = s.version;
  if (e.k === "r" || e.k === "n") { s.agentVer = v; return; }
  if (e.k === "x") { if (s.xTurn) s.xTurn.v = v; s.xTurn = null; return; }
  if (NO_TURN.has(e.k)) return;
  if (cur) cur.v = v;
  const last = s.turns[s.turns.length - 1];
  if (last) last.v = v;
  if (open) for (const t of open) t.v = v;
}

function applyOne(s, e) {
  s.version++;
  if (e.k === "b") {
    // A scheduled line follows whatever line came before it: only a command the scheduler ran
    // itself is promoted by one.
    if (s.pendingCmd?.u && s.pendingCmd.u === e.pu && (!e.o || e.o === s.pendingCmd.o)) promote(s);
    return;
  }
  // Work that starts by itself: no row yet (openSelf). A waiting command line gets it only by
  // its own "b", above. While a row is open or a background update runs it is part of that.
  if (e.k === "w") {
    if (!s.open.length && !s.followActive && !waits(s) && typeof e.o === "string") s.pendingSelf = { o: e.o, ts: e.ts ?? null };
    return;
  }
  // Only between turns: a command line logged during a turn (a local /usage), with no text
  // of its own for the model, is not what the model is working on, so it never takes a row.
  if (s.pendingCmd && !s.pendingSelf && !s.open.length && !s.followActive && (e.k === "t" || e.k === "h" || e.k === "u" || e.k === "m" || e.k === "e")) promote(s);
  if (s.pendingCmd && e.k !== "c" && e.k !== "title" && e.k !== "an" && e.k !== "r" && e.k !== "n" && e.k !== "x" && e.k !== "y") s.pendingCmd = null;
  // The work after a compaction (case "c") is a row once it says or calls something. Thinking, a count
  // and an error before that are kept for it, and it starts with the first count of them (only some
  // reads have the thinking). An end with none of them is that of the turn before the compaction, so
  // the work can still come; one after them is their own, and what comes later is other work.
  if (s.pendingSelf?.kept && (e.k === "m" || e.k === "h" || e.k === "e")) {
    if (e.k === "m") s.pendingSelf.ts ??= e.ts;
    s.pendingSelf.kept.push(e);
    return;
  }
  if (s.pendingSelf?.kept && (e.k === "d" || e.k === "s")) {
    if (s.pendingSelf.kept.length) s.pendingSelf = null;
    return;
  }
  if (s.pendingSelf) {
    const above = s.turns[s.turns.length - 1];
    // A count the row above already has is not work: Codex writes its last one again.
    if ((e.k === "t" && e.t) || e.k === "h" || e.k === "u" || e.k === "e" || (e.k === "m" && !(above && e.id in above.usage))) openSelf(s, e);
    // A prompt takes the work (a command line does not yet, but /compact, whose count is its
    // own), and a stop ends it. An end with nothing done leaves no row, and its time is not the
    // row above's. A turn_duration that comes
    // while the row above has only its estimate (case "s") is the row above's real time, and the
    // work still waits.
    else if (e.k === "d" && e.ms != null && above && s.guess?.turn === above) { /* the row above's */ }
    else if ((e.k === "p" && (!e.cmd || /^\/compact(\s|$)/.test(e.t ?? ""))) || e.k === "i" || e.k === "d" || e.k === "s") {
      s.pendingSelf = null;
      if (e.k === "d" || e.k === "s") { s.back = false; return; }
    }
  }
  runsOn(s, e);
  const cur = s.turns[s.turns.length - 1];
  switch (e.k) {
    case "p": {
      if (s.startedAt === null && e.ts) s.startedAt = Date.parse(e.ts);
      if (e.cmd) {
        // "/clear" starts the file of the session it made; it is the divider, not a row.
        if (/^\/clear(\s|$)/.test(e.t ?? "")) {
          if (!s.turns.length && s.clearAt === null) s.clearAt = e.ts ? Date.parse(e.ts) : null;
          return;
        }
        s.pendingCmd = e;
        return;
      }
      // A task notification that wakes the agent once the row above has ended starts a row of
      // its own: what the agent says then is a reply for the person, so it shows in the Chat
      // (the owner, 21 Nov). One that lands while a row is open still counts on that row.
      // One that lands while only work that started by itself is open keeps its own row too.
      const note = e.o === "task-notification" && onlySelf(s);
      if (OWN_ROW.has(e.o) || !cur || note) {
        if (note) { s.back = goingOn(s); endSelf(s); }
        const row = openRow(s, e);
        clockStart(s, row, e);
        // The loading chart counts each prompt a person typed, by the rule "So far" counts
        // them with (core/burn.js): not an agent's message in their turn, not a command.
        if (row.sender.kind === "you" && !row.cmd && e.ts) sessionPrompt(s, ms(e.ts));
      } else if (s.open.length) {
        // A notification while the row is open: Claude still owes this row its reply. One
        // that only says a subagent of this session is back (its "n" came just before) is
        // shown on that subagent's row, not counted as a background update.
        if (!(e.o === "task-notification" && s.noteAt === s.version - 1)) cur.followups++;
      } else {
        cur.followups++;
        cur.latestParts = [];
        s.updateAt = null;
        s.seg = "follow";
        const going = goingOn(s);
        s.followActive = true;
        // This wake-up's own clock and tool count, apart from the prompt's.
        s.followSince = e.ts ? Date.parse(e.ts) : null;
        cur.wakeTools = 0;
        // The ATIF export (s.keepWakes) keeps each wake-up's texts and calls as steps of its
        // own. The panel never sets it: it shows a wake-up as its last text only.
        if (s.keepWakes) (cur.wakes ??= []).push({ steps: [], after: [], afterAt: null });
        startModelTurn(s, e, going);
      }
      return;
    }
    case "h": {
      // The model's reasoning (the ATIF export only): kept for the step it precedes, the
      // prompt's own or a background wake-up's (keepWakes); a block with no text (w) is
      // counted there as withheld.
      const w = s.seg === "own" ? cur : s.keepWakes ? cur?.wakes?.at(-1) : null;
      if (!w) return;
      if (e.t) (w.reasoning ??= []).push(e.t);
      else if (e.w) w.held = (w.held ?? 0) + 1;
      return;
    }
    case "t":
      if (!cur || !e.t) return;
      if (s.seg === "own") {
        say(cur, e);
      } else {
        // A background update's text: kept apart, so the reply to the prompt stays the reply.
        if (!cur.latestParts.length) cur.latestAt = ms(e.ts);
        cur.latestParts.push(e.t);
        if (e.a) cur.latestParts.marked = true;
        cur.latest = cur.latestParts.join("\n\n").trim();
        // This wake-up's place in turn.updates, taken by its first text: its text after its
        // last call replaces what it said before, as latest does.
        if (s.updateAt?.turn !== cur) s.updateAt = { turn: cur, i: (cur.updates ??= []).push("") - 1 };
        cur.updates[s.updateAt.i] = cur.latest;
        (cur.updatesAt ??= [])[s.updateAt.i] = cur.latestAt;
        const w = s.keepWakes ? cur.wakes?.at(-1) : null;
        if (w) say(w, e);
      }
      return;
    case "u":
      if (!cur) return;
      if (!goingOn(s)) s.back = true;
      // A background wake-up's tool calls are counted apart from the prompt's own.
      // toolNames counts the prompt's own calls by name, so its kinds add up to tools.
      if (s.seg === "follow") { cur.followTools++; cur.wakeTools++; } else { cur.tools++; cur.toolNames[e.n] = (cur.toolNames[e.n] ?? 0) + 1; }
      if (s.seg === "own") { addStep(s, cur, e.n, e.id, e); cur.after = []; cur.afterAt = null; cur.afterBy = null; if (cur.reasoning) cur.reasoning = []; if (cur.held) cur.held = 0; }
      else {
        // A marked text of this wake-up keeps its place: what it says next takes one of its own.
        if (cur.latestParts.marked) s.updateAt = null;
        cur.latestParts = [];
        const w = s.keepWakes ? cur.wakes?.at(-1) : null;
        if (w) { addStep(s, w, e.n, e.id, e, cur); w.after = []; w.afterAt = null; if (w.reasoning) w.reasoning = []; if (w.held) w.held = 0; }
      }
      return;
    case "m": {
      if (!cur) return;
      const was = cur.usage[e.id];
      // c: the context's size after a compaction, stated with the last count's id again
      // (Codex). It is no response: the count keeps its tokens, and only the size is new.
      if (e.c > 0) {
        cur.usage[e.id] = { ...(was ?? { i: 0, o: 0, cr: 0, cc: 0 }), c: e.c, ...(e.w > 0 ? { w: e.w } : {}) };
        cur.usageLast = e.id;
        return;
      }
      // w: the context window the agent stated with this count (Codex only), kept beside it.
      cur.usage[e.id] = e.w > 0 ? { ...e.u, w: e.w } : e.u;
      cur.usageLast = e.id;
      if (e.m) cur.model = e.m;
      // The loading chart (core/burn.js): only what this count adds, since an id can come again
      // (Claude Code streams a message; Codex repeats a count). ct: a time for the chart alone, not
      // the turn's (OpenCode's /compact).
      if (e.ts ?? e.ct) sessionTokens(s, ms(e.ts ?? e.ct), shortModel(cur.model), freshTokens(e.u) - (was ? freshTokens(was) : 0));
      if (e.e) cur.effort = e.e;
      if (typeof e.a === "string" && e.a) cur.by = e.a;
      if (e.ts) cur.endTs = Date.parse(e.ts);
      return;
    }
    case "e":
      // d: the error the turn's end states, which can have been told before it. With no row open
      // it is the end of work without a prompt (a compaction typed by hand), not the row above's.
      if (cur && e.t && !(e.d && (!s.open.length || cur.errors.includes(e.t)))) cur.errors.push(e.t);
      return;
    case "r": {
      // A launch result: a subagent started in the background, or one that ran in the
      // foreground with its status. A notification read first keeps its settled state.
      if (typeof e.id !== "string" || typeof e.a !== "string") return;
      s.agents ??= new Map();
      s.agentIds ??= new Map();
      // Each call has a record of its own, also one that goes on with a subagent another call
      // started; agentIds has the newest. An end read before its call's start waits there with no id.
      const was = s.agentIds.get(e.a);
      const a = was && (was.id === e.id || (!was.id && (!was.by || was.by === e.id))) ? was : { st: null, ms: null, tok: null };
      a.id = e.id;
      a.of = e.a;
      a.m = typeof e.m === "string" ? e.m : null;
      if (!a.st && typeof e.st === "string") a.st = e.st === "async_launched" ? "running" : e.st;
      // Started in the background, its call comes back at once (bg). Run in the foreground, the result
      // is the run's end, with its own time and tokens.
      if (e.st === "async_launched") a.bg = true;
      else if (typeof e.st === "string") { a.by ??= e.id; runsOver(s, a); }
      if (Number.isFinite(e.ms)) a.ms ??= e.ms;
      if (Number.isFinite(e.tok)) a.tok ??= e.tok;
      s.agents.set(e.id, a);
      s.agentIds.set(e.a, a);
      return;
    }
    case "n": {
      if (typeof e.a !== "string" || !e.st) return;
      s.agentIds ??= new Map();
      let a = s.agentIds.get(e.a);
      if (!a) {
        if (s.agentIds.size >= AGENT_KEEP) return;
        a = { st: null, ms: null, tok: null, id: null, m: null };
        s.agentIds.set(e.a, a);
      }
      // A subagent written to again runs again, and each run ends with a notification: a call that
      // started one keeps its own run's end. c: the call whose run ended, null where Claude Code names
      // none (then it is the first run still going). An event with no c at all is the newest call's.
      // A trim may have let the call go: agentIds still has a run that was going (budget.js dropAgents).
      const own = e.c ? s.agents?.get(e.c) ?? (a.id === e.c ? a : null) : e.c === null ? runOf(s, e.a) : null;
      const r = own?.of === e.a ? own : e.c === undefined || !a.id || (e.c === null && a.by === undefined) ? a : null;
      if (r) {
        r.st = String(e.st);
        if (Number.isFinite(e.ms)) r.ms = e.ms;
        if (Number.isFinite(e.tok)) r.tok = e.tok;
        if (e.c !== undefined) r.by = e.c ?? r.id;
      }
      if (e.c && a.id) runsOver(s, r ?? { of: e.a });
      // For the prompt line that carries it, next ("p"): a launched subagent's notification.
      s.noteAt = a.id ? s.version : null;
      return;
    }
    case "d": {
      if (!cur) return;
      const end = e.ts ? Date.parse(e.ts) : null;
      // Pi records no turn time: the turn ran from its prompt to its last stop.
      if (e.ms != null) {
        if (s.guess?.turn === cur) cur.durationMs -= s.guess.ms;
        cur.durationMs += turnTime(s, e, end);
        s.since = null;
        // The next one cannot reach back past this one.
        s.from = end;
        s.guess = null;
      } else if (end && cur.ts) cur.durationMs = Math.max(cur.durationMs, end - cur.ts);
      closeOpen(s, cur, end, e);
      ended(s, cur, e);
      return;
    }
    case "s": {
      if (!cur) return;
      const end = e.ts ? Date.parse(e.ts) : null;
      // This model turn's time so far, in place of the estimate before it. A turn_duration
      // right after replaces it with the real figure.
      if (end && s.since != null) {
        const ms = Math.max(0, end - s.since);
        cur.durationMs += ms - (s.guess?.turn === cur ? s.guess.ms : 0);
        s.guess = { turn: cur, ms };
      }
      closeOpen(s, cur, end, e);
      return;
    }
    case "i": {
      s.back = false;
      if (cur) foldNote(cur);
      if (!s.open.length) { s.followActive = false; return; }
      const last = s.open[s.open.length - 1];
      for (const t of s.open) t.done = true;
      if (s.clock) for (const t of s.open) clockEnd(t, e);
      last.interrupted = true;
      // Pi writes its stop as it stops (own), so the turn ran until then. Another agent's line can
      // come minutes later, and gives no time.
      const end = e.own ? ms(e.ts) : null;
      if (end != null) {
        for (const t of s.open) t.endTs = end;
        if (last.ts) last.durationMs = Math.max(last.durationMs, end - last.ts);
      }
      s.open = [];
      s.followActive = false;
      return;
    }
    case "c":
      if (cur) cur.compactions++;
      // The file begins with it: Claude Code goes on in a new file in the middle of a turn, whose
      // prompt is in the file before. What it does until the next prompt is a row of its own.
      else if (!s.pendingCmd) s.pendingSelf ??= { o: "compacted", kept: [] };
      return;
    case "x": {
      // A call's result: when it was written and whether it failed. Only its own turn changes.
      const c = typeof e.id === "string" ? s.calls?.get(e.id) : null;
      if (!c) return;
      // Antigravity can write a step again (ERROR, then DONE), and the last one is the result.
      if (e.at === undefined) s.calls.delete(e.id);
      c.info.rt = ms(e.ts);
      // at: when the call itself began, where its result says (Antigravity): the call's line is
      // from before that. A start past the end is no start.
      if (e.at !== undefined) {
        c.info.at = ms(e.at) ?? c.info.at;
        if (c.info.rt != null && c.info.at > c.info.rt) c.info.at = null;
      }
      if (c.info.rt == null && (e.done || e.at !== undefined)) c.info.done = true;
      else if (c.info.done) delete c.info.done;
      ranFor(s, c.info, e.ms, s.calls); // Pi's own time for the call (ms)
      const f = failedBy(c, e);
      c.info.f = typeof f === "boolean" ? f : null;
      // The first line of its result (Claude Code's and Pi's readers), for the Trajectory's row.
      if (typeof e.o === "string" && e.o) c.info.o = [...e.o].slice(0, 80).join(""); // characters, as extract.jq counts them
      s.xTurn = c.turn;
      return;
    }
    // A command of a Codex call ended: kept for the call's result.
    case "y":
      if (s.calls) noteRan(s.calls.values(), e);
      return;
    case "title":
      if (e.t) s.title = e.t;
      return;
    // The agent's name, where the harness records one: Claude Code's agent-name line, a
    // Codex subagent's nickname. OpenCode names the agent on each reply ("m" a).
    case "an":
      if (e.t) s.agentName = e.t;
      return;
    case "ctx":
      s.ctx = { m: e.m ?? null, e: e.e ?? null };
      return;
    // OpenCode: the prompt that comes here has nothing typed, so it makes no row (a summary of a
    // session grown too long, or OpenCode's own line to go on by). st: whether the turn above goes
    // on by it, also one that had ended ("go"), or runs no more, which nothing else may say ("end").
    // ts: when, where the turn ends with it: its "d" adds the time since then to the time so far.
    case "on": {
      const t = goOn(s);
      if (t && e.st === "go") {
        if (!t.done) t.durationMs = e.ts && t.ts ? Math.max(0, Date.parse(e.ts) - t.ts) : 0;
        t.done = false;
        t.interrupted = false;
        if (!s.open.includes(t)) s.open.push(t);
        s.seg = "own";
      } else if (t && e.st === "end") {
        foldNote(t);
        endSelf(s);
      }
      return;
    }
    case "settle":
      s.settled = s.turns.length;
      s.whole = null;
      s.ran = s.open.map((t) => [t, { done: false, interrupted: t.interrupted, endTs: t.endTs, durationMs: t.durationMs, answeredBy: null }]);
      // The chart as it stood here, for the next read, which takes the tail again (rewindTail).
      if (s.burn) s.burnSettled = burnCopy(s.burn, s.burnSettled);
      if (e.id) s.anchor = e.id;
      return;
  }
}

// OpenCode rewrites its last turn in place while it streams, so a read gets that turn again
// each time: rows after the last settled one are dropped before the new events apply. The
// turn numbers come out the same.
// A line the reader skipped (extract.sh's line_max): counted on the newest turn read so far,
// or on the session's head before the first turn, so the pane can say where in byte order a
// line was left out. Only by turn: the line's own type and time are not read.
export function noteSkip(s, bytes) {
  if (!(bytes > 0)) return;
  const t = s.turns[s.turns.length - 1];
  const at = t ?? s;
  const key = t ? "skipped" : "skippedHead";
  at[key] = { lines: (at[key]?.lines ?? 0) + 1, bytes: (at[key]?.bytes ?? 0) + bytes };
  s.version++;
  // The turn changed: it takes the version, as apply stamps one, so a view or a server that
  // keeps a turn until its version moves sees the note.
  if (t) t.v = s.version;
}

// The note for skipped lines: "A line of 300 MB was left out here, too long to read". In
// decimal MB, as every size in the pane (fmtBytes); from 1 GB up in GB with one decimal.
export function skipNote(k) {
  const size = k.bytes >= 999.5e6 ? `${(k.bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(k.bytes / 1e6))} MB`;
  return k.lines === 1 ? `A line of ${size} was left out here, too long to read` : `${k.lines} lines, ${size} in all, were left out here, too long to read`;
}

// The newest turn, to put more on. The last settled one gives its place to a copy and is kept as it
// is, for the next read, which brings what came after the settle again (rewindTail). Only a prompt
// that makes no row puts more on a settled turn, so a read with none copies nothing.
function goOn(s) {
  const i = s.turns.length - 1;
  const was = s.turns[i];
  if (!was || s.whole || i + 1 !== s.settled) return was;
  // Its lists are its own; of its steps only the last one can still change (addStep).
  const flat = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Array.isArray(v) ? Object.assign([], v) : v && typeof v === "object" ? { ...v } : v]));
  const t = flat(was);
  if (t.steps.at(-1)?.k === "group") t.steps.push(flat(t.steps.pop()));
  s.whole = was;
  s.turns[i] = t;
  s.open = s.open.map((x) => (x === was ? t : x));
  return t;
}

export function rewindTail(s) {
  s.turns.length = Math.min(s.turns.length, s.settled ?? 0);
  const i = s.turns.length - 1;
  // What went on since the settle comes off the turn again. Its number and its sender are not from
  // a read (budget.js cutHead, remarkSenders), so they stay.
  if (s.whole && i >= 0) {
    const { n, sender, agent } = s.turns[i];
    s.turns[i] = Object.assign(s.whole, { n, sender, agent, v: s.version + 1 });
  }
  s.whole = null;
  // A later prompt's end closes them too, and that prompt can go on after all (a refused call).
  for (const [t, was] of s.ran ?? []) if (t.done) Object.assign(t, was, { v: s.version + 1 });
  // Written over the series in use, so a read with many tails makes no new array each time.
  s.burn = s.burnSettled ? burnCopy(s.burnSettled, s.burn) : null;
  // OpenCode can shorten a session in the middle of a turn, and settle it there: that turn runs on.
  s.open = [];
  for (let k = i; k >= 0 && !s.turns[k].done; k--) s.open.unshift(s.turns[k]);
  s.seg = s.open.length ? "own" : null;
  s.pendingCmd = null;
  s.pendingSelf = null;
  s.followActive = false;
  s.updateAt = null;
  s.version++;
}

// Parses extractor stdout. Returns { size, used, events, missing }.
export function parseChunk(stdout) {
  const out = newChunk();
  for (const line of stdout.split("\n")) parseLine(out, line);
  return out;
}
export function newChunk() { return { size: null, head: null, used: 0, events: [], missing: false, rewind: false }; }
// One line of extractor stdout into a chunk (the panel parses a chunk in slices).
export function parseLine(out, line) {
  if (!line) return;
  const e = JSON.parse(line);
  if (e.k === "file") { out.size = e.size; out.head = e.head ?? null; if ("anchor" in e) out.anchor = e.anchor; }
  else if (e.k === "chunk") { out.used = e.used; out.rewind = Boolean(e.rewind); if (e.noperl) out.noPerl = true; if (e.skipped > 0) out.skipped = e.skipped; if (e.cut) out.cut = true; if (e.at != null) out.at = e.at; }
  else if (e.k === "missing") out.missing = true;
  else out.events.push(e);
}

// True when a chunk shows the file was replaced since the last read: transcripts only
// grow, so a shorter file, or one whose first line has another uuid, starts over.
// OpenCode's undo can also swap a settled prompt for a new one, which the anchor catches.
export function replaced(s, c) {
  return (c.size != null && c.size < s.offset) || Boolean(c.head && s.head && c.head !== s.head)
    || Boolean(s.anchor && "anchor" in c && c.anchor !== s.anchor);
}

// A row's reply: its marked answers, each whole and in order. With none of them before a call,
// the text after the last call, whether marked or not. A note after the last answer is not part
// of it: the work that is still running.
export function reply(turn) {
  if (!turn.finals?.length) return turn.after.join("\n\n").trim();
  return [...turn.finals.map((x) => x.t), ...(turn.after.marked ? turn.after : [])].join("\n\n").trim();
}
// Whether a row has an answer its harness marked. Before the row ends, only such a text is known
// to be the reply: one with no mark can be a note before the next call.
export function answered(turn) {
  return Boolean(turn.finals?.length || (turn.after?.marked && turn.after.some((x) => /\S/.test(x))));
}
// Whether a row has a reply, without joining it.
export function hasReply(turn) {
  return Boolean(turn.finals?.length || turn.after?.length);
}

// An agent turn that keeps its reply on screen while agent messages are hidden, its message
// folded to one line (the owner, 17 Nov: a reply written for the person was hidden because
// an agent's message had started the turn). Not one with no reply text, and not one whose
// reply an earlier turn of the person's already shows (main.js borrowedFrom: Claude answered
// both in one reply). Reads the reply's pieces without joining them, since the counts call
// this for every turn.
export const agentReplied = (turn, turns) => Boolean(turn.agent) && saidOwn(turn, turns, (t) => t.agent);
// agentReplied without the look at the turn's own sender. agent: whether a turn is one.
function saidOwn(turn, turns, agent) {
  if (!(turn.finals?.length || turn.after?.some((x) => /\S/.test(x)))) return false;
  // Work that started by itself answers no other turn, and can stand between (linkAnswer).
  if (turn.self) return true;
  for (let i = placeOf(turns, turn.n) - 1; i >= 0 && turns[i] && (turns[i].self || turns[i].answeredIn === turn.n || turns[i].answeredBy === turn.n); i--) {
    if (!hasReply(turns[i]) && !agent(turns[i])) return false;
  }
  return true;
}
// Whether a turn is an agent message with no reply of its own under these sender rules
// (core/senders.js parseSenders), whatever rules the session is marked by: what a pane with
// them does not show while agent messages are hidden (ui.js isShown). The rules are run only
// on a turn whose reply does not already settle it.
export const hiddenBy = (rules, turn, turns) => !saidOwn(turn, turns, (t) => agentBy(rules, t)) && agentBy(rules, turn);
// Whether a turn is an agent message under these rules.
export const agentBy = (rules, t) => (typedTurn(t) ? ruleSender(rules, t.prompt) != null : Boolean(t.agent));

// What every background update after the reply said, in order, one paragraph each: the
// text under LATEST UPDATE. The last of turn.updates is always latest, so it is the earlier
// ones, then latest.
export function updatesText(turn) {
  return [...(turn.updates?.slice(0, -1) ?? []), turn.latest ?? ""].filter(Boolean).join("\n\n").trim();
}

export function running(turn, isLast) {
  return isLast && !turn.done;
}

export function stats(turn) {
  let input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
  for (const u of Object.values(turn.usage)) {
    input += u.i ?? 0;
    output += u.o ?? 0;
    cacheRead += u.cr ?? 0;
    cacheWrite += u.cc ?? 0;
  }
  const fresh = input + cacheWrite + output;
  const prompt = input + cacheWrite + cacheRead;
  return {
    input, output, cacheRead, cacheWrite,
    tokens: fresh,
    cachePct: cachePct(cacheRead, prompt),
  };
}

// The status line's sums over one session's turns: tool calls; tokens, counted as the reply
// stats count them (new input, cache writes and output); the share of the prompt read from
// cache; and context, the prompt of the newest model response (its input, cache reads and
// cache writes). With no usage in any turn (Cursor records none) the three are null, never 0.
export function sessionStats(turns) {
  return sumsStats(turnSums(turns));
}

// A count's tokens as the stats count them: new input, cache writes and output.
const freshTokens = (u) => (u?.i ?? 0) + (u?.cc ?? 0) + (u?.o ?? 0);

// The context's size at a count: its whole prompt, or the size stated after a compaction (c).
export const contextOf = (u) => u.c ?? (u.i ?? 0) + (u.cr ?? 0) + (u.cc ?? 0);
// A compaction before a turn's first response leaves a count that is only that size (sizeOnly).
export const sizeOnly = (u) => u.c > 0 && !u.i && !u.o && !u.cr && !u.cc;

// sessionStats in two steps, so the pane sums the done turns once and only the newest again:
// turnSums adds turns from..to onto a copy of base, and sumsStats turns the sums into stats.
export function turnSums(turns, from = 0, to = turns.length, base = null) {
  const a = base ? { ...base } : { tools: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, any: false, context: null, window: null };
  for (let k = from; k < to; k++) {
    const t = turns[k];
    a.tools += t.tools ?? 0;
    for (const u of Object.values(t.usage ?? {})) {
      a.any = true;
      a.input += u.i ?? 0;
      a.output += u.o ?? 0;
      a.cacheRead += u.cr ?? 0;
      a.cacheWrite += u.cc ?? 0;
      a.context = contextOf(u);
      // The window stated with the same count, or none: never one from an earlier count.
      a.window = u.w > 0 ? u.w : null;
    }
    // The newest count is the one the turn names: an id of digits alone sorts first among
    // the keys, so the last value is not always the newest.
    const last = t.usage?.[t.usageLast];
    if (last) {
      a.context = contextOf(last);
      a.window = last.w > 0 ? last.w : null;
    }
  }
  return a;
}
const ADDED = ["tools", "input", "output", "cacheRead", "cacheWrite"];
// The sums of older turns and of the turns after them, as one: the context and its window are the
// newer turns' where they have a count.
export function addSums(old, a) {
  const out = { ...(a.any ? a : { ...a, context: old.context, window: old.window }), any: old.any || a.any };
  for (const k of ADDED) out[k] = old[k] + a[k];
  return out;
}
// The other way: old without the turns a is of, which were its newest. The context stays old's: it
// shows only while no newer turn has a count, and the turns taken off are newer.
export function lessSums(old, a) {
  const out = { ...old };
  for (const k of ADDED) out[k] = old[k] - a[k];
  return out;
}
export function sumsStats(a) {
  if (!a.any) return { tools: a.tools, tokens: null, cachePct: null, context: null, contextPct: null };
  const context = a.context > 0 ? a.context : null;
  // The context as a whole percent of the window, only where the transcript states the window.
  const contextPct = context != null && a.window > 0 ? Math.round((context * 100) / a.window) : null;
  return { tools: a.tools, tokens: a.input + a.cacheWrite + a.output, cachePct: cachePct(a.cacheRead, a.input + a.cacheWrite + a.cacheRead), context, contextPct };
}

// Share of the prompt read from cache, floored to one decimal: 100 only when every prompt
// token was a cache read, so 99.96% shows as 99.9, never as 100.
export function cachePct(cacheRead, prompt) {
  if (!(prompt > 0)) return null;
  const tenths = Math.min(Math.floor((cacheRead * 1000) / prompt), cacheRead < prompt ? 999 : 1000);
  return tenths / 10;
}

// "99.6%", "82%", "0%".
export function fmtPct(p) {
  return p == null ? "" : `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

// "1,204,331" in every locale the tests run in.
export function fmtCount(n) {
  return String(Math.round(n ?? 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// The open card's raw cache counts line.
export function cacheLine(st) {
  return `cache read ${fmtCount(st.cacheRead)} · written ${fmtCount(st.cacheWrite)} · new input ${fmtCount(st.input)}`;
}

// A command row's name and arguments: "/review-pr 12" -> { name: "/review-pr", args: "12" }.
export function commandParts(turn) {
  if (!turn?.cmd) return null;
  const t = (turn.prompt ?? "").trim();
  const i = t.search(/\s/);
  return i < 0 ? { name: t, args: "" } : { name: t.slice(0, i), args: t.slice(i).trim() };
}

export function fmtTokens(n) {
  if (n < 1000) return String(n);
  if (n < 100000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1000000) return `${Math.round(n / 1000)}k`;
  if (n < 999950000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
  return `${(n / 1000000000).toFixed(1).replace(/\.0$/, "")}B`;
}

export function fmtDuration(ms) {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

// "9:05\u00a0AM", "12:00\u00a0PM", "12:05\u00a0AM": 12-hour, uppercase like the terminal's
// clock, with a no-break space so the period never wraps away from the time.
export function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}\u00a0${h < 12 ? "AM" : "PM"}`;
}

// Decimal units, as a file listing shows them: 499,185,946 bytes is "499 MB".
export function fmtBytes(n) {
  if (n == null) return "";
  if (n < 999500) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  return `${Math.round(n / 1e6)} MB`;
}

// "claude-opus-5-5" -> "opus 5.5"; "claude-haiku-4-5-20251001" -> "haiku 4.5".
export function shortModel(m) {
  if (!m) return "";
  // Other makers' names read as they are written ("gpt-6.1-sol", "glm-5.3").
  if (!/^(claude-|opus|sonnet|haiku|fable)/.test(m)) return m;
  const x = m.replace(/^claude-/, "").replace(/\[.*\]$/, "").replace(/-\d{8}$/, "");
  const parts = x.split("-");
  const name = parts.shift();
  return parts.length ? `${name} ${parts.join(".")}` : name;
}

// Markdown split into prose and fenced code blocks, in order.
export function segments(md) {
  const out = [];
  const lines = md.split("\n");
  let prose = [];
  let code = null;
  for (const line of lines) {
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (code) {
      if (fence && line.trim().startsWith(code.fence) && line.trim().replace(/[`~]/g, "") === "") {
        out.push({ kind: "code", lang: code.lang, text: code.lines.join("\n") });
        code = null;
      } else code.lines.push(line);
    } else if (fence) {
      if (prose.join("\n").trim()) out.push({ kind: "md", text: prose.join("\n").trim() });
      prose = [];
      code = { fence: fence[1], lang: fence[2] || "", lines: [] };
    } else prose.push(line);
  }
  if (code) out.push({ kind: "code", lang: code.lang, text: code.lines.join("\n") });
  if (prose.join("\n").trim()) out.push({ kind: "md", text: prose.join("\n").trim() });
  return out;
}

// First non-empty line, without markdown decoration.
export function firstLine(text) {
  for (const raw of (text ?? "").split("\n")) {
    const l = raw.replace(/^[#>*\-\s`]+/, "").replace(/\*\*|__|`/g, "").replace(/(?<=^|\s)[*_]+|[*_]+(?=\s|$)/g, "").trim();
    if (l) return l;
  }
  return "";
}

export function matches(turn, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return turn.prompt.toLowerCase().includes(needle) || reply(turn).toLowerCase().includes(needle)
    || Boolean(turn.sender?.name?.toLowerCase().includes(needle));
}

// A row whose answer is on another row, and that row, find each other: the first by the
// answer's words, the second by the question's.
export function threadMatches(turns, turn, q) {
  if (!q) return true;
  return matchPlace(turns, turn, q) != null;
}
// Where q matches a row, or null: "turn" (its own prompt, reply or sender), "answer" (its
// answer, on another row) or "question" (the question it answers, on another row).
export function matchPlace(turns, turn, q) {
  if (!q) return null;
  if (matches(turn, q)) return "turn";
  const needle = q.toLowerCase();
  const n = turn.answeredIn ?? turn.answeredBy;
  if (n != null && reply(turnBy(turns, n) ?? { after: [] }).toLowerCase().includes(needle)) return "answer";
  // Work that started by itself answers no other row, and can stand between (linkAnswer).
  if (turn.self) return null;
  for (let i = placeOf(turns, turn.n) - 1; i >= 0 && (turns[i].self || turns[i].answeredIn === turn.n || turns[i].answeredBy === turn.n); i--)
    if (turns[i].prompt.toLowerCase().includes(needle)) return "question";
  return null;
}

// Every text matchPlace looks at for a row, so q matches the row exactly when one of these
// holds it, case aside: its prompt, reply and sender, its answer on another row, and the
// questions it answers. The session server's search index keeps these (server/searchindex.js).
export function searchTexts(turns, turn) {
  const out = [turn.prompt, reply(turn)];
  if (turn.sender?.name) out.push(turn.sender.name);
  const n = turn.answeredIn ?? turn.answeredBy;
  if (n != null) out.push(reply(turnBy(turns, n) ?? { after: [] }));
  if (turn.self) return out;
  for (let i = placeOf(turns, turn.n) - 1; i >= 0 && (turns[i].self || turns[i].answeredIn === turn.n || turns[i].answeredBy === turn.n); i--) out.push(turns[i].prompt);
  return out;
}

// How many of a session's oldest turns a search need not look at again: none of them changed
// after version v (a turn's v is the version it last changed at), and none has its answer on
// a later turn, where it could have changed. Every turn after them is searched again, since a
// row's match can come from the rows before it (matchPlace's question).
export function searchHead(turns, v) {
  let lo = turns.length;
  for (let i = 0; i < turns.length; i++) if (!turns[i] || !(turns[i].v <= v)) { lo = i; break; }
  for (let i = 0; i < lo; i++) {
    const n = turns[i].answeredIn ?? turns[i].answeredBy;
    if (n && n > lo) return i;
  }
  return lo;
}

// The largest call left for this read, after a call that asked for chunk. A call the
// extractor cut (its output came to more than 6 MiB, so it read the call again at half size,
// and its chunk line says so) means text dense enough to be cut again: the rest of the read
// asks for half, down to floor, the read's first call's size, rather than pay that every
// call. A call that read little for another reason (the next line is longer than the rest of
// the call) was not cut, and the cap stays.
export function readCap(cap, cut, chunk, floor) {
  return cut ? Math.max(floor, Math.min(cap, chunk / 2)) : cap;
}

// After one extractor call: the chunk size for the next call, or 0 when caught up.
// A line longer than the chunk reads nothing; grow the chunk to get past it. A cut-off
// line at the end of the file is still being written; wait for the next change.
export function nextChunk(session, used, chunk, base) {
  if (session.size == null || session.offset >= session.size) return 0;
  if (used > 0) return base;
  if (session.offset + chunk >= session.size) return 0;
  return chunk * 4;
}
