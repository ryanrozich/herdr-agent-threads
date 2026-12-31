// agent-threads: the Inspector detail's Usage tab, as data. What a turn's model responses
// used, split by kind, beside the session's sum so far; and for a text the model wrote, its own
// response's counts. Plain JavaScript that takes the reader's sessions and turns (turns.js)
// and returns a sheet (below): no Herdr imports, no pane, no colours or px, and nothing read
// from a file, so the session server can run it as the pane does (test/usage.test.js).
//
// A sheet is what a tab of figures shows: { blocks, none }. blocks is a list of
// { title, rows, note }: title is the block's heading or null, rows are { label, value } lines
// (with num on a line whose value is a number, which a view sets in a column, and key, the list
// row a press on the line selects, where it has one), and note is one dim
// line under the rows, or null. none is the one line a tab says when it has nothing to show
// (blocks is then empty), else null.

import { cachePct, contextOf, fmtPct, fmtTokens, sizeOnly } from "./turns.js";

// A whole number with a comma between each three digits, made here: the JavaScript engine
// Herdr runs the pane in may have no locale data to group digits with.
export const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const many = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

// One count's numbers added onto a sum.
function add(a, u) {
  a.input += u.i ?? 0;
  a.cacheWrite += u.cc ?? 0;
  a.cacheRead += u.cr ?? 0;
  a.output += u.o ?? 0;
  if (!sizeOnly(u)) a.responses++;
  return a;
}
// The prompt of a turn's newest response, and the window stated with that same count (Codex),
// or none: never a window from an earlier count. The newest is the one the turn names
// (usageLast), since an id of digits alone sorts first among the counts' keys; a turn that
// names none (one read before it did) gives the last key's.
function newest(a, turn) {
  const all = turn?.usage ?? {};
  const u = all[turn?.usageLast] ?? Object.values(all).at(-1);
  if (!u) return a;
  a.context = contextOf(u);
  a.window = u.w > 0 ? u.w : null;
  return a;
}
const zero = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, responses: 0, context: null, window: null });

// Whether a turn has any count, and whether any turn of a session has: a session with none
// (Cursor records no tokens) has no Usage tab.
export const turnCounted = (turn) => { for (const _ in turn?.usage ?? {}) return true; return false; };
export function sessionCounted(s) {
  for (const t of s?.turns ?? []) if (turnCounted(t)) return true;
  return false;
}

// A turn's counts summed: { input, cacheWrite, cacheRead, output, responses, context, window }.
export function turnUsage(turn) {
  const a = zero();
  for (const u of Object.values(turn?.usage ?? {})) add(a, u);
  return newest(a, turn);
}

// The session's counts from its first turn in hand up to and with turn: the same sum, with
// from and to, the numbers of the first and last turn counted, and whole, whether from is the
// session's first turn. dropped: how many of the session's oldest turns the caller let go of
// (the pane's memory guard, budget.js droppedOf), which the turns in hand are numbered after.
export function sessionUsage(s, turn, dropped = 0) {
  const a = zero();
  const turns = s?.turns ?? [];
  let from = null;
  let to = null;
  for (const t of turns) {
    // A turn the session no longer holds as this object (read again since) is found by its number.
    if (t !== turn && turn?.n != null && t.n > turn.n) break;
    from ??= t.n != null ? t.n + dropped : null;
    to = t.n != null ? t.n + dropped : null;
    for (const u of Object.values(t.usage ?? {})) add(a, u);
    newest(a, t);
    if (t === turn) break;
  }
  return { ...a, from, to, whole: !(dropped > 0) && (from == null || from <= 1) };
}

// The count of the response that wrote a text: by is the step's mark (turns.js byOf), the
// response's id, or its place among the turn's counts. null when the turn has no such count:
// the agent wrote none for it, or none has come yet.
export function responseOf(turn, by) {
  if (by == null) return null;
  const usage = turn?.usage ?? {};
  if (typeof by === "string") return Object.hasOwn(usage, by) ? usage[by] : null;
  return Object.values(usage)[by] ?? null;
}

// The context line: the prompt of the newest response, beside the window where the agent
// states one ("136k of 272k, 50%"), else the tokens alone.
export function contextText(context, window) {
  if (!(context > 0)) return null;
  if (!(window > 0)) return `${num(context)} tokens`;
  return `${fmtTokens(context)} of ${fmtTokens(window)}, ${Math.round((context * 100) / window)}%`;
}

// The four kinds and their total. The total is new input, cache writes and output, as the
// turn's heading and the Chat's status line count tokens: cache reads are not in it.
function kindRows(a) {
  return [
    { label: "New input", value: num(a.input), num: true },
    { label: "Cache write", value: num(a.cacheWrite), num: true },
    { label: "Cache read", value: num(a.cacheRead), num: true },
    { label: "Output", value: num(a.output), num: true },
    { label: "Total", value: num(a.input + a.cacheWrite + a.output), num: true },
  ];
}
const TOTAL_NOTE = "Total is new input, cache writes and output. Cache reads are not in it.";
function sumRows(a) {
  const rows = kindRows(a);
  const pct = cachePct(a.cacheRead, a.input + a.cacheWrite + a.cacheRead);
  if (pct != null) rows.push({ label: "From cache", value: `${fmtPct(pct)} of the prompt` });
  return rows;
}

function turnBlock(turn, title = "This turn") {
  const a = turnUsage(turn);
  const rows = sumRows(a);
  const model = [turn.model, turn.effort].filter(Boolean).join(" · ");
  if (model) rows.push({ label: "Model", value: model });
  rows.push({ label: "Responses", value: many(a.responses, "model response") });
  const ctx = contextText(a.context, a.window);
  if (ctx) rows.push({ label: "Context", value: `${ctx} at the end of the turn` });
  return { title, rows, note: TOTAL_NOTE };
}

// A turn's heading: this turn's counts, then the session's so far. A turn with no count in a
// session that has some says so in place of its block.
export function turnSheet(s, turn, { dropped = 0 } = {}) {
  if (!turn || !sessionCounted(s)) return { blocks: [], none: "This agent's session records no token counts" };
  const blocks = [];
  if (turnCounted(turn)) blocks.push(turnBlock(turn));
  else blocks.push({ title: "This turn", rows: [], note: "The session has no token count for this turn" });
  const all = sessionUsage(s, turn, dropped);
  const rows = sumRows(all);
  rows.push({ label: "Responses", value: many(all.responses, "model response") });
  const span = all.from === all.to ? `turn ${num(all.to ?? 0)}` : `turns ${num(all.from ?? 0)} to ${num(all.to ?? 0)}`;
  blocks.push({
    title: all.whole ? "Session so far" : `Session so far, from turn ${num(all.from ?? 0)}`,
    rows,
    note: all.whole ? `Summed over ${span}.` : `Summed over ${span}, the turns this pane holds. Older turns are not counted.`,
  });
  return { blocks, none: null };
}

// A text the model wrote (a text between calls, or the reply): its own response's counts, then
// the turn's. Where the session does not say which response wrote it, or has no count for
// that response, the first block says so and the turn's counts still show.
export function stepSheet(s, turn, by, { dropped = 0 } = {}) {
  if (!turn || !sessionCounted(s)) return { blocks: [], none: "This agent's session records no token counts" };
  const u = responseOf(turn, by);
  const blocks = [];
  if (u) {
    const rows = kindRows(add(zero(), u));
    const ctx = contextText((u.i ?? 0) + (u.cr ?? 0) + (u.cc ?? 0), u.w > 0 ? u.w : null);
    if (ctx) rows.push({ label: "Context", value: `${ctx} in this response's prompt` });
    // A place, not an id: the session does not name a text's response, so it is taken as the
    // next count written after the text. A response with no count of its own would give its
    // text the count after it, so the line says how the count was found.
    blocks.push({ title: "This response", rows, note: typeof by === "string"
      ? "The model response that wrote this text. One response can also make calls."
      : "The next token count the session wrote after this text: this agent's session does not name the response a text is of." });
  } else {
    blocks.push({ title: "This response", rows: [], note: by == null ? "The session does not say which model response wrote this text" : "The session has no token count for the response that wrote this text" });
  }
  if (turnCounted(turn)) blocks.push(turnBlock(turn, `Turn ${num((turn.n ?? 0) + dropped)}`));
  return { blocks, none: null };
}
