// agent-threads: what the Summary tab of a call says, as data: the message the call belongs to, what
// came of it, and the start of its input, its output and its times. Plain JavaScript with no Herdr
// imports; sumtab.js draws it.
import { bodyState, callRead, callState } from "./detail.js";
import { resultText } from "./core/timing.js";

// The rows of the input and of the output shown, as they wrap in the detail's width.
export const SUM_INPUT = 6;
export const SUM_OUTPUT = 10;

// The start of a text of total lines in `rows` rows of cols characters: { text, left, cut }. left: how
// many whole lines come after it. cut: whether anything is left out, the end of a long line too.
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
  const left = Math.max(0, (total || src.split("\n").length) - out.length);
  return { text: out.join("\n").trimEnd(), left, cut: part || left > 0 };
}

// The row of the message a call belongs to: the last text the model wrote before it in its turn,
// else what started the turn. null where the list has neither.
export function messageOf(steps, r) {
  const i = (steps ?? []).findIndex((x) => x.key === r.key);
  const before = i < 0 ? [] : steps.slice(0, i);
  return before.findLast((x) => x.lk === "text" || x.lk === "reply") ?? before.findLast((x) => x.lk === "you" || x.lk === "agent") ?? null;
}

// What the tab says of call r, as data: { rows, parts }. rows: { label, value, key, bad }, key a
// list row a press goes to. parts: { tab, count, text, left, cut, say, rows, bad }, tab the tab its
// heading opens. c: the call as the pane has it (main.js calls); timing: its Timing sheet. A failed
// call's output comes before its input.
export function summaryOf({ r, c, steps, timing, tabs, cols, schema = null, open = false, held = false }) {
  const v = c?.view ?? null;
  const read = callRead(c);
  const rows = [];
  const from = messageOf(steps, r);
  if (from) rows.push({ label: from.lk === "text" || from.lk === "reply" ? "Message" : "Prompt", value: String(from.text ?? "").trim() || "no words", key: from.key });
  const facts = new Map((timing?.blocks?.[0]?.rows ?? []).map((x) => [x.label, x.value]));
  const result = resultText(r, read);
  const failed = result === "failed";
  if (result) rows.push({ label: "Result", value: result, bad: failed });
  const part = (tab, cut, n) => {
    const say = bodyState(c, tab, { open, held });
    // Until the read lands the row's own text, the start of the input, stands for it.
    const text = say ? (tab === "input" && r.text ? String(r.text) : null) : cut?.text ?? (tab === "input" ? String(c?.whole ?? c?.input ?? "") : "");
    const p = text ? peek(text, cols, n, cut?.total ?? 0) : { text: null, left: 0, cut: false };
    return { tab, count: say ? 0 : cut?.total ?? 0, ...p, say, bad: tab === "result" && failed };
  };
  const input = part("input", v?.input, SUM_INPUT);
  const output = part("result", v?.result, SUM_OUTPUT);
  const parts = failed ? [output, input] : [input, output];
  if (tabs.includes("steps")) parts.push({ tab: "steps", say: callState({ sub: r.sub }) ?? "Open the tab to read what the subagent did" });
  if (tabs.includes("schema") && schema) parts.push({ tab: "schema", rows: [["Tool", schema.name], ["Does", schema.line], ["Takes", (schema.takes ?? []).join(", ")]].filter((x) => x[1]).map(([label, value]) => ({ label, value })) });
  const times = ["Started", "Took", "Waited"].filter((k) => facts.get(k)).map((k) => ({ label: k, value: facts.get(k) }));
  if (tabs.includes("timing")) parts.push({ tab: "timing", rows: times, say: times.length ? null : "The list has no times for this call" });
  return { rows, parts };
}
