// agent-threads: what the Summary tab of a call says, as data: the message the call belongs to, what
// came of it, and the start of its input, its output and its times. Plain JavaScript with no Herdr
// imports; sumtab.js draws it.
import { bodyState, callRead, callState } from "./detail.js";
import { resultText } from "./core/timing.js";
import { jsonPeek } from "./jsonrows.js";

// The rows of the input and of the output shown, as they wrap in the detail's width.
export const SUM_INPUT = 6;
export const SUM_OUTPUT = 10;

// The start of a text (its own lines, not the detail's folded rows) in `rows` rows of cols characters:
// { text, left, cut }. left: how many whole lines come after it, or null where that is not known.
// cut: whether anything is left out, the end of a long line too. total: the lines the whole text has,
// null where only its start is held and nobody counted the rest.
export function peek(text, cols, rows, total = 0) {
  const src = String(text ?? "").trimEnd();
  // No more than this can show, so a long text costs a draw no more than a short one.
  const lines = src.slice(0, (cols + 1) * rows + 1).split("\n");
  const out = [];
  let part = false;
  for (let room = rows, i = 0; i < lines.length && room > 0; i++) {
    const need = Math.max(1, Math.ceil(lines[i].length / cols));
    part = need > room;
    out.push(part ? `${lines[i].slice(0, cols * room - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : lines[i]);
    room -= need;
  }
  const left = total == null ? null : Math.max(0, (total || src.split("\n").length) - out.length);
  return { text: out.join("\n").trimEnd(), left, cut: part || left !== 0 };
}

// The row of the message a call belongs to: the last text the model wrote before it in its turn,
// else what started the turn. null where the list has neither.
export function messageOf(steps, r) {
  const i = (steps ?? []).findIndex((x) => x.key === r.key);
  const before = i < 0 ? [] : steps.slice(0, i);
  return before.findLast((x) => x.lk === "text" || x.lk === "reply") ?? before.findLast((x) => x.lk === "you" || x.lk === "agent") ?? null;
}

// What the tab says of call r, as data: { rows, parts }. rows: { label, value, key, bad }, key a
// list row a press goes to. parts: { tab, count, text, json, left, cut, say, rows, bad }, tab the tab its
// heading opens. c: the call as the pane has it (main.js calls); timing: its Timing sheet. A failed
// call's output comes before its input. wholeDue: the whole input is still to be read, and only its
// 400-character summary is here.
export function summaryOf({ r, c, steps, timing, tabs, cols, schema = null, wholeDue = false, open = false, held = false }) {
  const v = c?.view ?? null;
  const read = callRead(c);
  const rows = [];
  const from = messageOf(steps, r);
  if (from) rows.push({ label: from.lk === "text" || from.lk === "reply" ? "Message" : "Prompt", value: String(from.text ?? "").trim() || "no words", key: from.key });
  const facts = new Map((timing?.blocks?.[0]?.rows ?? []).map((x) => [x.label, x.value]));
  const result = resultText(r, read);
  const failed = result === "failed";
  if (result) rows.push({ label: "Result", value: result, bad: failed });
  // has: the start of its text, as the pane has it. total: its whole line count, null where not known.
  // more: has is itself only the start of it. json: that start in coloured lines (jsonrows.js).
  const part = (tab, has, total, n, more) => {
    let say = bodyState(c, tab, { open, held });
    // The Result line has said that the turn was interrupted, so no result is to come.
    if (r.interrupted && say === "No result yet") say = "No result";
    if (tab === "input" && !say && !has) say = "No input";
    // Until the read lands the row's own text, the start of the input, stands for it.
    const text = say ? (tab === "input" && r.text ? String(r.text) : null) : has;
    const p = text ? peek(text, cols, n, say ? 0 : total) : { text: null, left: 0, cut: false };
    const json = text ? jsonPeek(text, cols - 2, n, more || Boolean(say)) : null;
    // Its lines are not the text's own, so how many of those are left is not said.
    if (json) Object.assign(p, { json: json.lines, cut: !json.all && (!say || p.cut), left: json.all ? 0 : p.left && null });
    if (!say && tab === "input" && v?.summary) say = wholeDue ? "Reading…" : "The summary only";
    return { tab, count: say && !has ? 0 : total ?? 0, ...p, say, bad: tab === "result" && failed };
  };
  // Of an input past what the first read brings, and of a summary cut at its 400 characters, only the
  // start's lines are counted.
  const input = part("input", String(c?.whole ?? c?.input ?? ""), v?.inputOf != null || (v?.summary && String(c.input).length >= 400) ? null : v?.input?.total ?? 0, SUM_INPUT, v?.inputOf != null || (Boolean(v?.summary) && String(c.input).length >= 400));
  const output = part("result", String(c?.out ?? ""), v?.result?.total ?? 0, SUM_OUTPUT, Boolean(v?.outMore));
  const parts = failed ? [output, input] : [input, output];
  if (tabs.includes("steps")) parts.push({ tab: "steps", say: callState({ sub: r.sub }) ?? "Open the tab to read what the subagent did" });
  if (tabs.includes("schema") && schema) parts.push({ tab: "schema", rows: [["Tool", schema.name], ["Does", schema.line], ["Takes", (schema.takes ?? []).join(", ")]].filter((x) => x[1]).map(([label, value]) => ({ label, value })) });
  const times = ["Started", "Took", "Waited"].filter((k) => facts.get(k)).map((k) => ({ label: k, value: facts.get(k) }));
  if (tabs.includes("timing")) parts.push({ tab: "timing", rows: times, say: times.length ? null : output.say === "Reading…" ? "Reading…" : "The list has no times for this call" });
  return { rows, parts };
}
