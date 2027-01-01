// agent-threads: the Trajectory's rows, totals and filters, as data. One turn is a heading
// row, then one row per cell of its trajectory (trajectory.js): the prompt, each text the
// agent wrote, each call, the reply, a background update. Plain JavaScript that takes the
// reader's sessions and turns (turns.js) and returns rows: no Herdr imports, no pane, no
// colours, columns or px, and nothing read from a file, so the session server can run it as the
// pane does. ../ledger.js holds what the pane draws these with and gives each of these under
// its old name; test/ledger-core.test.js runs them with nothing else loaded.

import { trajectory } from "./trajectory.js";
import { reply, stats, fmtTokens } from "./turns.js";
import { outlineText, flattenMd, noticeTurn, kindWords, messageOf } from "./words.js";

// Each kind of row (a row's lk) and its lane, which the filters and the counts go by: "input",
// "model", "tools", or null for none. What each kind looks like is ../ledger.js LEDGER_KINDS.
export const ROW_LANES = Object.freeze({
  you: "input", agent: "input", context: "input",
  text: "model", reply: "model",
  tool: "tools", failed: "tools", running: "tools", noresult: "tools", subagent: "tools", more: "tools",
  stop: null,
});
// A row's lane: "input", "model", "tools", or null.
export const laneOf = (lk) => (Object.hasOwn(ROW_LANES, lk) ? ROW_LANES[lk] : null);

// The status word after a row's words, for the kinds that have one.
const STATUS = { failed: "failed", running: "running", noresult: "no result" };

// ---- whether a turn is running (the running rule) ----
// A missing result does not prove the agent is still at work: a session killed with no turn
// end written would read as running for ever. So a turn is running only with evidence beyond
// that: the pane follows a terminal, the agent's process is alive there, the newest turn has
// no end record, and there is no sign that it stopped (stopSign). Anything else is unknown,
// and never shown as running: a call with no result then stops at the last thing the
// transcript recorded.
export function turnRunning({ followed = false, alive = false, open = false, stopped = false } = {}) {
  return Boolean(followed && alive && open && !stopped);
}
// How long a transcript is still, beside a status that says the agent is not at work, before
// that counts as a sign that its open turn stopped.
export const STOP_QUIET_MS = 15000;
// Whether Herdr's status for the terminal is a sign that an open turn stopped with no end
// written. No working status alone is not one: most agents report none, a terminal's status
// may not have reached the pane (status null), and it turns to working a moment after the
// prompt is in the transcript. A status that says the agent is not at work (idle, done) counts
// once the transcript has been still for `after` ms (quiet: how long it has been). A call
// waiting for its result does not undo the sign: a session killed in a call and resumed has
// one for ever, beside an agent that is alive and idle.
export function stopSign({ status = null, quiet = 0, after = STOP_QUIET_MS } = {}) {
  if (status == null || status === "working" || status === "blocked") return false;
  return quiet >= after;
}
// The newest time a turn's lines carry, in ms, or null: its prompt, its calls and their
// results, the text between and after them (a step's at, afterAt), its newest model message
// (endTs) and its end, and the same of the work a task notification started in it (wakes).
export function lastSeen(turn) {
  let at = Number.isFinite(turn?.ts) ? turn.ts : null;
  const take = (x) => { if (Number.isFinite(x) && (at == null || x > at)) at = x; };
  const part = (w) => {
    take(w?.afterAt);
    for (const st of w?.steps ?? []) { take(st?.at); for (const x of st.info ?? []) { take(x?.at); take(x?.rt); } }
  };
  take(turn?.end);
  take(turn?.endTs);
  part(turn);
  for (const w of turn?.wakes ?? []) part(w);
  return at;
}

// The first line of a text, flattened from Markdown, at most 200 characters.
function firstLine(text) {
  const line = String(text ?? "").slice(0, 4000).split("\n").find((l) => l.trim()) ?? "";
  return flattenMd(line.slice(0, 800), 200).trim().slice(0, 200);
}

// Whether a session's calls carry result times: any call in it with one, or with a result that
// says the call ended (info.done). An agent that always
// writes them counts too (agentWritesEnds), so its first turn killed mid-call is not misread.
export function sessionHasEnds(s) {
  for (const t of s?.turns ?? []) for (const st of t.steps ?? []) for (const x of st.info ?? []) if (x?.rt != null || x?.done) return true;
  return false;
}
// Whether an agent, by its key, writes a result time for every call that ended: Claude Code
// does. Any other shows it by a result time somewhere in the session (sessionHasEnds).
export const agentWritesEnds = (agent) => agent === "claude";

// A trajectory's cells in order, one for each step row. A message cell with no words (one that
// holds only the model's reasoning, which the pane's reader never keeps) is no step of its own.
function cellsOf(tr) {
  const cells = [];
  for (const g of tr.groups) for (const c of g.cells) if (!(c.kind === "message" && !String(c.text ?? "").trim())) cells.push(c);
  return cells;
}
// The whole text of a message's row (a prompt, a note between calls, a reply, a background
// update), as the session holds it: { text, cut }, cut when the reader kept only its start (a
// note between calls keeps 3,400 characters, turns.js STEP_TEXT). null for any other row, and
// for a notice, whose row says what kind of turn it is and has no message.
export function rowWhole(s, r) {
  const m = /^tr:\d+:\d+:(\d+)$/.exec(String(r?.key ?? ""));
  if (!m || !r.turn || r.tool || r.notice || r.lk === "more") return null;
  const c = cellsOf(trajectory(s, r.turn))[Number(m[1])];
  if (!c || c.kind === "tool" || c.kind === "more") return null;
  return { text: String(c.text ?? "").trimEnd(), cut: c.cut === true };
}

// One turn's rows, as { head, steps, fails, calls }: the heading, and a row per cell (steps,
// which the heading holds too; listed after it in the ledger). si and the turn make the keys: the
// heading's key is the turn's own ("<session>:<number>", as in the chat), so the selected
// turn is the same key in the Chat and the Trajectory; a cell row is "tr:<session>:<number>:<i>".
// live: the turn is running by the running rule (turnRunning), so a call with no result yet is
// "running". Otherwise such a call is "no result", and its row and the heading carry the
// turn's last recorded activity (lastAt, ms). Either way its row bar fills the track, and its
// stretch of the heading's line ends at the turn's last recorded event, not at now.
// opts.ends: whether the agent writes result times (see sessionHasEnds); left out, this turn
// or its session decides.
// opts.reading: the last turn read so far of a session still being read. With no end read yet,
// its end may be in the part not read, so it claims nothing: no "no result" and no last
// activity, and a call with no end yet has blank fields (r.reading).
export function ledgerTurn(s, turn, si, live = false, opts = {}) {
  const tr = trajectory(s, turn);
  const reading = !live && opts.reading === true && !turn.done && !turn.interrupted;
  const key = `${si}:${turn.n}`;
  const t0 = tr.start;
  const hasReply = Boolean(reply(turn));
  const cells = cellsOf(tr);
  // The reply is the last message cell when the turn has one (trajectory puts it last but
  // for a background update). With marked answers in their places (final), each is a reply, and
  // the last message is one only when it holds an answer too, not a note after them.
  const last = !turn.finals?.length || Boolean(turn.after.marked);
  let replyAt = -1;
  if (hasReply) for (let i = cells.length - 1; i >= 0; i--) if (cells[i].final || (last && cells[i].kind === "message")) { replyAt = i; break; }
  // A turn with no time on any step (the turn's own start and end are not a step's): its
  // cells are left empty and its heading says so.
  const timed = t0 != null && cells.some((c, i) => i > 0 && c.start != null);
  // Whether the agent writes result times. Without them a call with no end is a call whose
  // outcome is not recorded (an ordinary row), not one with no result. That is the agent's
  // way, not the turn's: a turn killed during its only call has no end anywhere in it.
  const ends = opts.ends ?? (cells.some((c) => c.kind === "tool" && c.end != null) || sessionHasEnds(s));
  let lastTool = -1;
  for (let i = cells.length - 1; i >= 0 && lastTool < 0; i--) if (cells[i].kind === "tool") lastTool = i;
  const rows = [];
  let calls = 0;
  let fails = 0;
  let lastEnd = t0;
  cells.forEach((c, i) => {
    const r = { kind: "tr", key: `tr:${key}:${i}`, turn, si, lk: "text", text: "", tool: null, status: null, start: null, dur: null, startQ: false, durQ: false, failed: false };
    if (c.start != null) lastEnd = Math.max(lastEnd ?? c.start, c.start);
    if (c.end != null) lastEnd = Math.max(lastEnd ?? c.end, c.end);
    if (c.kind === "user") {
      // A task notification's turn, or one that started by itself, has no message: its row says
      // what the Chat's quiet line says ("Background task finished", "Goal"), never the text.
      const notice = noticeTurn(turn);
      r.lk = turn.agent ? "agent" : "you";
      r.text = notice ? kindWords(turn.sender) : outlineText(turn.headless ? messageOf(turn) : c.text) || " ";
      r.sender = turn.agent && !notice ? turn.sender?.name ?? null : null;
      if (notice) r.notice = true;
      // A prompt typed in the terminal that a sender rule marked (core/turns.js ruleSender): no
      // agent sent it, and the row says so (ledger.js rowWho, detailOf).
      else if (turn.agent && turn.sender?.rule != null) r.rule = true;
      r.start = t0 != null ? 0 : null;
    } else if (c.kind === "message") {
      const isReply = i === replyAt;
      r.lk = isReply || c.final ? "reply" : "text";
      r.text = firstLine(c.text) || " ";
      // The response that wrote it, for the detail's Usage tab (usage.js responseOf).
      if (c.by != null) r.by = c.by;
      if (c.start != null && t0 != null) r.start = c.start - t0;
      else r.startQ = true;
      if (isReply) {
        if (c.start != null && c.end != null) r.dur = c.end - c.start;
        else r.durQ = true;
      }
    } else if (c.kind === "tool") {
      calls++;
      r.tool = String(c.tool ?? "tool");
      r.call = c.call ?? null;
      r.text = String(c.input ?? "").replace(/\s+/g, " ").trim();
      // The first line of its result, where the reader kept one (detail.js rowWords).
      if (c.result?.out) r.out = c.result.out;
      // A failed call: its result says so, or, for a subagent, its run ended failed (the
      // launch itself succeeds). A run stopped or killed is not a failure.
      const failed = c.result?.failed === true || c.subagent?.state === "failed";
      const ended = c.end != null || c.result?.done === true;
      // It ended, and the session does not say how (core/timing.js resultText).
      if (ended && !c.subagent && c.result?.failed == null) r.unsaid = true;
      const open = Boolean(c.result) && !ended && !reading && (ends || (live && i === lastTool));
      r.lk = failed ? "failed" : c.subagent ? "subagent" : open ? (live ? "running" : "noresult") : "tool";
      // A subagent whose run has no end and no final state yet: unfinished too, drawn at the
      // subagent's SUB_ALPHA. Its row keeps the run's state as its words.
      const subOpen = Boolean(c.subagent) && !failed && !ended && !Number.isFinite(c.subagent.ms) && c.start != null
        && (c.subagent.state == null || c.subagent.state === "async_launched" || c.subagent.state === "running") && (ends || live) && !reading;
      if ((open && !c.subagent && !failed) || subOpen) r.open = true;
      if (c.subagent) {
        r.tool = "Agent";
        // span: from the call's line to its result's, where both have a time. A subagent's
        // dur is its own figure for its run when it gave one, which is not that stretch: one
        // launched in the background comes back at once and runs on (core/timing.js).
        r.sub = { state: c.subagent.state ?? null, tokens: c.subagent.tokens ?? null, span: c.start != null && c.end != null ? c.end - c.start : null, ...(c.subagent.bg ? { bg: true } : {}) };
      }
      r.status = STATUS[r.lk] ?? null;
      if (failed && r.sub?.tokens) r.status = `failed · ${fmtTokens(r.sub.tokens)} tok`;
      // A subagent the transcript last saw launched or running: only a running turn may say so
      // (the running rule). Otherwise its outcome is unknown, so it has no result. So has one
      // in the foreground that got no result and no state at all (its agent was killed while it
      // ran): its row is unfinished (subOpen) and says so, as a direct call's does.
      const subNone = subOpen && c.subagent.state == null;
      // One in the background with no state is over (core/turns.js runsOver), in a running turn too.
      const lost = Boolean(c.subagent?.bg) && c.subagent.state == null;
      if (r.sub && !failed && !reading && (lost || (!live && (r.sub.state === "running" || r.sub.state === "async_launched" || subNone)))) {
        r.sub = { ...r.sub, state: null };
        r.status = "no result";
        r.noResult = true;
      }
      r.failed = failed;
      if (failed) fails++;
      if (reading && !ended && !failed) r.reading = true;
      if (c.start != null && t0 != null) r.start = c.start - t0;
      else r.startQ = true;
      // One started in the background came back at once: with no figure of its run, its time is not known.
      const ms = c.subagent?.ms ?? (c.start != null && !c.subagent?.bg && c.end != null ? c.end - c.start : null);
      if (Number.isFinite(ms)) r.dur = ms;
      else if (!r.open && !r.reading && (r.lk === "tool" || r.lk === "subagent" || r.lk === "failed")) r.durQ = true;
    } else if (c.kind === "more") {
      calls += c.count;
      r.lk = "more";
      r.text = `and ${c.count} more call${c.count === 1 ? "" : "s"}`;
      // The reader names and follows the first STEP_CALLS calls of a group; the rest are a
      // count, so whether any of them failed is not known (the failure counts read "N+").
      r.status = "results not kept";
    } else if (c.kind === "context") {
      r.lk = "context";
      r.text = firstLine(c.text) || " ";
      if (c.start != null && t0 != null) r.start = c.start - t0;
      else r.startQ = true;
    }
    if (!timed) { r.start = null; r.dur = null; r.startQ = false; r.durQ = false; }
    rows.push(r);
  });
  if (tr.interrupted) rows.push({ kind: "tr", key: `tr:${key}:stop`, turn, si, lk: "stop", text: "Interrupted", tool: null, status: null, start: timed && tr.end != null ? tr.end - t0 : null, dur: null, startQ: false, durQ: false, failed: false });
  const t1 = tr.end ?? lastEnd;
  const span = t0 != null && t1 != null ? t1 - t0 : null;
  // A turn with no end record that is not running: unknown. Its calls with no result stop at
  // the last recorded event, and the rows say when that was. (An unfinished turn's end time is
  // only its latest model message, so it is activity, not an end.)
  const stale = !live && !reading && !tr.done && !tr.interrupted;
  // The turn's last recorded activity. The heading shows it for a stale turn; a call with no
  // result shows it in any turn that is not running, and says "interrupted" only when the
  // turn is marked so.
  const activity = lastEnd != null || tr.end != null ? Math.max(lastEnd ?? tr.end, tr.end ?? lastEnd) : null;
  const lastAt = stale ? activity : null;
  if (!live) {
    for (const r of rows) {
      if (!(r.lk === "noresult" || r.noResult || (r.open && stale))) continue;
      if (activity != null) r.lastAt = activity;
      if (tr.interrupted) r.interrupted = true;
    }
  }
  // The turn's own counts, for the filter buttons and the status line.
  const cnt = { steps: 0, input: 0, model: 0, tools: 0, failed: 0, user: 0, agent: 0 };
  for (const r of rows) {
    const lane = laneOf(r.lk);
    cnt.steps++;
    if (lane) cnt[lane]++;
    if (r.failed) cnt.failed++;
    if (r.lk === "you") cnt.user++;
    if (r.lk === "agent") cnt.agent++;
  }
  // The heading and its step rows, returned apart (ledgerJoin lists the heading, then
  // its steps). The heading holds the steps (steps), so the timeline reads a turn's steps from
  // them (timeline.js tlRow), and nothing in them holds the heading: no cycle, so a turn's
  // rows thrown away at a rebuild are freed as soon as nothing holds them, with no wait for
  // QuickJS's cycle collector. One array a turn and no number per step: a step's times and
  // flags are its row's, its track worked out by the timeline for a turn it draws
  // (timeline.js tlTracks).
  const head = {
    // going, not live or running: those mark the chat's live rows, which tick a clock (main.js).
    kind: "trh", key, turn, si, n: turn.n, ts: turn.ts ?? null, going: live, calls, fails, timed,
    // A turn with no step times took what the Chat says (durationMs): for one the pane timed
    // itself (Cursor, core/turns.js clockEnd) that is not its end less its prompt's time.
    tokens: stats(turn).tokens, total: tr.end == null || t0 == null || !(tr.done || tr.interrupted) ? null : !timed && turn.durationMs > 0 ? turn.durationMs : tr.end - t0,
    interrupted: Boolean(tr.interrupted), agent: Boolean(turn.agent), stale, lastAt, reading,
    // Calls past what the reader keeps: their failures are not known, so the count is a floor.
    partial: cells.some((c) => c.kind === "more"),
    // Its texts dropped past STEP_MAX when these rows were made (main.js tlSame).
    dropped: turn.stepsDropped ?? 0,
    t0, span, cnt, steps: rows,
    // Its agent writes no end of a turn, and a prompt's time not always (Cursor, core/turns.js
    // clockStart): a length it has is only what the pane saw. So it is no part of the session's
    // time worked, which the turns nobody watched have none of (workedOf), and none of its
    // timeline (timeline.js wallOf).
    ...(s?.clock ? { seen: true } : {}),
    // The keys of its failed calls and of the user's messages, for the session's lists.
    failKeys: rows.filter((r) => r.failed).map((r) => r.key), userKeys: rows.filter((r) => r.lk === "you").map((r) => r.key),
  };
  return { head, steps: rows, fails, calls };
}

// The session's numbers, worked out in one place for whatever draws them: turns, steps
// (rows that are not headings), calls and failures. rows are the ledger's rows.
export function ledgerTotals(rows) {
  const t = newTotals();
  for (const r of rows) addTotals(t, r);
  return t;
}
// The session's numbers before any row: also the rows in each lane, the user's and agents'
// messages, tokens and the time worked (from the headings), and the user's rows in order.
export function newTotals() {
  return { turns: 0, steps: 0, calls: 0, failed: 0, fails: [], partial: [], users: [], heads: [], input: 0, model: 0, tools: 0, user: 0, agent: 0, tokens: 0, worked: 0 };
}
// The time a heading's turn puts into the session's time worked.
const workedOf = (r) => (r.seen ? 0 : r.total ?? r.span ?? 0);
// One row into the session's numbers: a heading brings its whole turn's (its counts and keys,
// made with its rows), so a build adds one object a turn, and a step row adds nothing.
export function addTotals(t, r) {
  if (r.kind !== "trh") return;
  const c = r.cnt ?? {};
  t.turns++;
  t.calls += r.calls;
  t.tokens += r.tokens ?? 0;
  t.worked += workedOf(r);
  t.heads.push(r);
  if (r.partial) t.partial.push(r.key);
  t.steps += c.steps ?? 0;
  t.input += c.input ?? 0;
  t.model += c.model ?? 0;
  t.tools += c.tools ?? 0;
  t.user += c.user ?? 0;
  t.agent += c.agent ?? 0;
  t.failed += c.failed ?? 0;
  for (const k of r.failKeys ?? []) t.fails.push(k);
  for (const k of r.userKeys ?? []) t.users.push(k);
}
// The newest turn's numbers out of t again: the one added last.
export function dropLast(t) {
  const r = t.heads.pop();
  if (!r) return;
  const c = r.cnt ?? {};
  t.turns--;
  t.calls -= r.calls;
  t.tokens -= r.tokens ?? 0;
  t.worked -= workedOf(r);
  if (r.partial) t.partial.pop();
  for (const k of ["steps", "input", "model", "tools", "user", "agent", "failed"]) t[k] -= c[k] ?? 0;
  t.fails.length -= r.failKeys?.length ?? 0;
  t.users.length -= r.userKeys?.length ?? 0;
}
// The numbers of some rows after the ones t has, made apart (newTotals, addTotals), into t.
export function joinTotals(t, o) {
  for (const k of Object.keys(o)) t[k] = Array.isArray(o[k]) ? t[k].concat(o[k]) : t[k] + o[k];
  return t;
}
// The time worked as the clock has it at now (ms): while the newest turn runs, that turn counts
// from its start to now, not to its newest event, so the figure goes on through a long call
// with no event, as the turn's own "Working for" clock does. Never less than what the events
// say (a machine whose clock is behind the session's). With no running turn, or no now, the
// totals' own figure.
export function workedAt(t, going = false, now = null) {
  const h = going && Number.isFinite(now) ? t.heads?.[t.heads.length - 1] : null;
  if (!h?.going || h.t0 == null || h.seen) return t.worked;
  const kept = workedOf(h);
  return t.worked - kept + Math.max(kept, now - h.t0);
}

// ---- every session's rows ----
// Every turn of every session, oldest first, as { x, si, turn }: the session, its place among
// the sessions and the turn.
export function ledgerItems(sessions) {
  const all = [];
  sessions.forEach((x, si) => (x?.turns ?? []).forEach((turn) => all.push({ x, si, turn })));
  return all;
}
// The rows of the turns from the i-th on (all: ledgerItems; outs: each one's ledgerTurn), with a
// divider before each session after the first: the heading, then its steps. heads: an array
// that takes the headings listed, in order, for totals that need no pass over every row.
export function ledgerJoin(all, outs, from = 0, heads = null) {
  const rows = [];
  for (let i = from; i < all.length; i++) {
    const { x, si, turn } = all[i];
    if (si > 0 && turn === x.turns[0]) rows.push({ kind: "sess", key: `sess:${si}`, si, ts: turn.ts ?? null });
    const o = outs[i];
    rows.push(o.head);
    heads?.push(o.head);
    for (const r of o.steps) rows.push(r);
  }
  return rows;
}
// Whether a turn is the last one read so far of a session still being read, with no end read
// yet (ledgerTurn's opts.reading).
export const readingTurn = (x, turn) => !x.loaded && !turn.done && turn === x.turns?.[x.turns.length - 1];
// The whole ledger of some sessions in one call: { rows, totals }, the rows the pane builds a
// slice a draw. going: the newest turn is running by the running rule (turnRunning).
// agent: the sessions' agent, by its key ("claude", "codex", ...). Give it: it is the pane's
// rule for a call with no result time (agentWritesEnds, or else a result time anywhere in the
// session), and with none given a Claude Code session killed in its first call reads as an
// ordinary call. ends: that answer for a session by its place, for a caller that knows better
// (the pane keeps a yes once it saw one); it comes before the agent's.
export function ledgerBuild(sessions, { going = false, agent = null, ends = null } = {}) {
  const all = ledgerItems(sessions);
  const always = agentWritesEnds(agent);
  const endsOf = sessions.map((x, si) => ends?.[si] ?? (always || sessionHasEnds(x)));
  const last = all.length - 1;
  const outs = all.map(({ x, si, turn }, i) => ledgerTurn(x, turn, si, going && i === last, { ends: endsOf[si], reading: readingTurn(x, turn) }));
  const rows = ledgerJoin(all, outs);
  return { rows, totals: ledgerTotals(rows) };
}

// ---- the filters ----
// The rows listed: Input, Model and Tools each take their lane's rows out when off; Failed
// only lists only failed calls, User only only the user's messages (one at a time). A heading
// is listed when any row of its turn is.
export const ALL_ROWS = Object.freeze({ input: true, model: true, tools: true, failed: false, user: false });
export function filterOn(f) { return Boolean(f) && (!f.input || !f.model || !f.tools || f.failed || f.user); }
export function passes(r, f) {
  if (r.kind !== "tr") return true;
  const lane = laneOf(r.lk);
  if (lane && !f[lane]) return false;
  if (f.failed) return r.failed === true;
  if (f.user) return r.lk === "you";
  return true;
}
// The listed rows, and how many steps are listed (n). A row that is not the ledger's (a
// session divider, a note) is kept. With no filter set the rows are the ones given and nothing
// walks them: n is counted only when it is read (the pane, which lists the rows at each
// change of a long session, never reads it).
export function filterRows(rows, f) {
  if (!filterOn(f)) return { rows, get n() { return rows.reduce((k, r) => k + (r.kind === "tr" ? 1 : 0), 0); } };
  const out = [];
  let head = -1;
  let n = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.kind === "trh") { head = i; continue; }
    if (r.kind === "tr") {
      if (!passes(r, f)) continue;
      if (head >= 0) { out.push(rows[head]); head = -1; }
      n++;
    }
    out.push(r);
  }
  return { rows: out, n };
}
// A press on a filter button: a lane turns on or off; Failed only and User only are one at a
// time, and a second press turns it off.
export function toggleFilter(f, key) {
  const now = { ...(f ?? ALL_ROWS) };
  if (key === "failed" || key === "user") {
    const on = !now[key];
    now.failed = false;
    now.user = false;
    now[key] = on;
  } else now[key] = !now[key];
  return now;
}
