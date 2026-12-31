// agent-threads: the Inspector detail's Timing tab, as data. Where a turn's time went (in tools,
// in the model, its longest calls, its calls by tool), and for one call when it ran, how long
// it took, how long it waited and what came of it. Plain JavaScript that takes the Inspector's
// rows (ledger.js ledgerTurn: a heading and its step rows) and returns a sheet (usage.js): no
// Herdr imports, no pane, no colours or px, and nothing read from a file, so the session server
// can run it as the pane does (test/timing.test.js).
//
// Every time here is the session's own: a call's start is when its line was written, its end
// when its result's line was. OpenCode and Antigravity write both on the call itself
// (KEEP_TIMES). No agent's session records when a response began to arrive, so there is no time
// to first token and no tokens per second.

import { fmtClock, fmtTokens } from "./turns.js";
import { laneOf } from "./ledger.js";

// A clock time with its seconds, 12-hour as the pane's other times: "2:02:11 PM".
export function clockText(ms) {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const h = d.getHours();
  const two = (n) => String(n).padStart(2, "0");
  return `${h % 12 || 12}:${two(d.getMinutes())}:${two(d.getSeconds())} ${h < 12 ? "AM" : "PM"}`;
}
// How long something took, to a tenth of a second under ten seconds: "<0.1s", "0.3s", "4.2s",
// "42s", "6m 12s", "1h 04m".
export function tookText(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 100) return "<0.1s";
  if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// A stretch of time that may be none: "0s", never "<0.1s" for nothing.
const spanText = (ms) => (ms > 0 ? tookText(ms) : "0s");

// A row that is one call: not the count of calls the reader did not keep.
const isCall = (r) => r?.kind === "tr" && laneOf(r.lk) === "tools" && r.lk !== "more";
// How long a call was out: from its line to its result's. A subagent's dur is its own figure
// for its run, so its call's time is the stretch its row keeps apart (sub.span), or none.
const outFor = (r) => (r.sub ? r.sub.span ?? null : r.dur ?? null);
// A call's stretch of its turn, in ms from the turn's start: [start, end], or null when either
// is not recorded. span: the turn's own length, which no stretch goes past.
function stretch(r, span) {
  const out = outFor(r);
  if (r.start == null || out == null) return null;
  const end = r.start + out;
  return [r.start, Number.isFinite(span) ? Math.min(end, Math.max(span, r.start)) : end];
}
// The time some call was running, a stretch two calls share counted once.
export function toolTime(steps, span = null) {
  const parts = steps.filter(isCall).map((r) => stretch(r, span)).filter(Boolean).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of parts) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}
// A turn's calls by tool, the most used first and then by name: "Bash 8, Read 4, Edit 2".
// names: the turn's own count by tool (turn.toolNames), which has the calls the rows do not.
export function toolCounts(names) {
  return Object.entries(names ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `${k} ${n}`).join(", ");
}

export const NO_TIMES = "The list has no times for this agent's calls";

// A turn's heading (h): when it started and ended, how long it took, that time split into the
// time a call was running and the rest, its three longest calls (each row names its list row
// in key, so a press goes to it) and its calls by tool.
export function turnTiming(h) {
  if (!h) return { blocks: [], none: "Nothing recorded" };
  const steps = h.steps ?? [];
  const calls = steps.filter(isCall);
  const rows = [{ label: "Started", value: h.t0 != null ? clockText(h.t0) : "not recorded" }];
  const blocks = [{ title: "This turn", rows, note: null }];
  // In a turn with no step times total may be the time it was watched for (Cursor), so its end is
  // from span, the end less the start, which a row the server sent has too.
  const end = h.total == null || h.t0 == null ? null : h.t0 + (h.timed ? h.total : h.span ?? h.total);
  // A turn still being read claims no end: its end may be in the part not read.
  if (end != null) rows.push({ label: "Ended", value: `${clockText(end)}${h.interrupted ? ", interrupted" : ""}` });
  else if (h.t0 != null && !h.reading) rows.push({ label: "Ended", value: h.going ? "still running" : h.interrupted ? "interrupted, at no recorded time" : "no end recorded" });
  if (h.total != null) rows.push({ label: "Took", value: tookText(h.total) });
  if (h.lastAt != null) rows.push({ label: "Last activity", value: clockText(h.lastAt) });
  const timed = h.timed && calls.some((r) => r.start != null);
  if (timed) {
    const span = h.total ?? h.span ?? null;
    const tools = toolTime(steps, span);
    // Calls whose time is not known: one with no end (never answered, or still running; for
    // a subagent's call, no time on its result's line) or no start (its line has no time),
    // and those the reader counts and does not keep. With any, the time in tools is
    // a floor and the rest of the turn is not all the model's, so no In the model is shown.
    const open = calls.filter((r) => r.start == null || outFor(r) == null).length + Math.max(0, (h.calls ?? calls.length) - calls.length);
    rows.push({ label: "In tools", value: !open ? spanText(tools) : tools > 0 ? `at least ${spanText(tools)}` : "not recorded" });
    if (h.total != null && !open) rows.push({ label: "In the model", value: spanText(h.total - tools) });
    const shared = "In tools is the time some call was running, a stretch two calls share counted once.";
    blocks[0].note = open ? `${shared} ${open === 1 ? "1 call has" : `${open} calls have`} no recorded time, so the rest of the turn is not split.`
      : h.total != null ? `${shared} In the model is the rest of the turn.` : shared;
    const longest = calls.filter((r) => r.dur != null).sort((a, b) => b.dur - a.dur || (a.start ?? 0) - (b.start ?? 0)).slice(0, 3);
    if (longest.length) blocks.push({
      title: longest.length === 1 ? "Longest call" : "Longest calls",
      rows: longest.map((r) => ({ label: r.tool ?? "tool", value: [tookText(r.dur), r.start != null ? `at ${fmtClock(Math.max(0, r.start))}` : null, r.failed ? "failed" : null].filter(Boolean).join(" · "), key: r.key, ...(r.failed ? { bad: true } : {}) })),
      note: null,
    });
  } else if (calls.length) blocks[0].note = NO_TIMES;
  const by = toolCounts(h.turn?.toolNames);
  if (by) blocks.push({ title: "Calls by tool", rows: [{ label: h.calls === 1 ? "1 call" : `${h.calls} calls`, value: by }], note: null });
  return { blocks, none: null };
}

// Whether the pane's read of a call (detail.js callRead) has the call's result where its row has
// no time at all: the turn's reader knows such a call by its name alone, so while the turn runs
// its last call stands as running also once it has ended, and the read settles it.
export const readSettles = (r, read) => read != null && !read.pending && r.start == null && !r.startQ && r.dur == null;

// What came of a call, for its detail (ledger.js detailOf, and the Timing tab). A call with no
// recorded time is not called ok for want of one: its outcome is what read says, the call as the
// pane read it for its detail, and "not recorded" where that says nothing. Blank while it is read.
export function resultText(r, read = null) {
  if (r.failed) return "failed";
  if (r.reading) return "";
  const settled = readSettles(r, read);
  if (r.lk === "running" && !settled) return "Running, no result yet";
  // A background subagent whose end nobody recorded: the call itself came back, and its output is shown.
  const none = r.sub && read && !read.pending ? "not recorded" : "No result";
  if ((r.lk === "noresult" || r.noResult) && !settled) return r.interrupted ? `${none}: the turn was interrupted` : none;
  if (!r.unsaid && (!r.durQ || r.sub?.bg) && (r.dur != null || r.start != null || r.startQ)) return "ok";
  return read?.failed ? "failed" : read?.good ? "ok" : read?.pending ? "" : "not recorded";
}

// The agents, by key, whose sessions say themselves when a call began and ended. Their subagents
// have no figure of their own for a run: the call's time stands for it.
const KEEP_TIMES = new Set(["opencode", "antigravity"]);

// One call (r, a step row of heading h): when it started, as a clock time and into its turn,
// when it ended, how long it took, how long it waited after the step before it ended, and what
// came of it. The line under them says where the times come from. read: as for resultText. In a
// turn with no step times it can still say how long the call took. agent: the session's, by key.
export function callTiming(h, r, read = null, agent = null) {
  if (!h || !isCall(r)) return { blocks: [], none: "Nothing recorded" };
  const steps = h.steps ?? [];
  const rows = [{ label: "Turn", value: `${h.n}` }];
  const timedTurn = h.timed && steps.some((x) => isCall(x) && x.start != null);
  const at = h.t0 != null && r.start != null ? h.t0 + r.start : null;
  const cut = r.lk === "noresult" || r.noResult || (r.open && r.lastAt != null) || r.interrupted;
  if (timedTurn) {
    rows.push({ label: "Started", value: at != null ? `${clockText(at)}, ${fmtClock(Math.max(0, r.start))} into the turn` : "not recorded" });
    // A subagent's time is its own figure for its run, which may not be the time from the
    // call's line to its result's, so no end is worked out from it.
    if (at != null && r.dur != null && !r.sub) rows.push({ label: "Ended", value: clockText(at + r.dur) });
    if (!(cut && r.dur == null)) rows.push({ label: "Took", value: r.dur != null ? tookText(r.dur) : r.reading ? "" : r.lk === "running" || r.open || r.sub?.state === "running" ? "still running" : "not recorded" });
    const wait = waited(steps, r);
    if (wait != null) rows.push({ label: "Waited", value: wait });
  } else if (read?.ms != null && !r.sub?.bg && (!r.open || readSettles(r, read))) rows.push({ label: "Took", value: tookText(read.ms) });
  const result = resultText(r, read);
  rows.push({ label: "Result", value: result, ...(result === "failed" ? { bad: true } : {}) });
  if (r.lastAt != null) rows.push({ label: "Last activity", value: clockText(r.lastAt) });
  if (r.sub) rows.push({ label: "Subagent", value: [r.sub.state, r.sub.tokens ? `${fmtTokens(r.sub.tokens)} tok` : null].filter(Boolean).join(" · ") || "no state recorded" });
  const note = !timedTurn ? NO_TIMES
    : KEEP_TIMES.has(agent) ? (r.sub && r.dur != null ? "The start is the session's own time stamp. Took is the time until the subagent's call came back."
      : "The times are the session's own: when the call began and when it ended.")
    : r.sub && r.dur != null ? "The start is the session's own time stamp. Took is the subagent's own figure for how long it ran."
    : agent === "pi" ? "The times are the session's own time stamps, and for calls Pi made at once its own figure for how long each ran."
    : "The times are the session's own time stamps: when the call's line and its result's line were written.";
  return { blocks: [{ title: "This call", rows, note }], none: null };
}

// How long a call waited: from the end of the step before it to its start. The step before is
// the latest one, among those listed before it, that had ended when the call started: a call's
// end, or the time a text or the prompt was written. A call that started while an earlier one
// was still running did not wait on it, and the line says so. null where it cannot be told:
// the times are not recorded, or an earlier call has no start or no end the rows know (one never answered,
// or a subagent, whose time is its own figure for its run and not when its call came back), so
// it may have been running still.
function waited(steps, r) {
  if (r.start == null) return null;
  let last = null;
  let over = false;
  for (const x of steps) {
    if (x.key === r.key) break;
    if (isCall(x) && (x.start == null || x.dur == null || x.sub)) return null;
    if (x.lk === "more") return null;
    if (x.start == null) continue;
    const end = isCall(x) ? x.start + x.dur : x.start;
    if (end > r.start) { over = true; continue; }
    last = last == null ? end : Math.max(last, end);
  }
  if (over) return "none: it started while another call was running";
  return last == null ? null : spanText(r.start - last);
}
