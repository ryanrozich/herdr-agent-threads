// The line shapes the fixture maker (make-fixture.js) writes and the player (play-fixture.js)
// reads: a slash command's line, an interrupt, and which lines start a turn of the Chat.

export const INTERRUPTED = "[Request interrupted";

// A slash command line's text, in either tag order.
export function commandText(name, args = "", order = "name") {
  const n = `<command-name>${name}</command-name>`;
  const m = `<command-message>${name.slice(1)}</command-message>`;
  const a = `<command-args>${args}</command-args>`;
  return order === "name" ? `${n}\n${m}\n${a}` : `${m}\n${n}\n${a}`;
}

const OWN = ["human", "peer", "scheduled", "sdk"];
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");
const tag = (text, name) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? "";

// The prompt on a transcript line, as { text, command, notice }, or null. The rules are the
// mod's (core/extract.jq), for the lines a synthetic session holds.
function promptOn(line) {
  if (line.isSidechain) return null;
  const a = line.attachment;
  if (line.type === "attachment" && a?.type === "queued_command") {
    const kind = a.origin?.kind ?? "human";
    const text = textOf(a.prompt);
    const typed = (a.commandMode ?? "prompt") === "prompt" && OWN.includes(kind) && (!a.isMeta || kind === "peer");
    return typed && text && !text.startsWith("<task-notification>") ? { text } : null;
  }
  const content = line.message?.content;
  if (line.type !== "user" || line.toolUseResult != null || line.isCompactSummary) return null;
  if (Array.isArray(content) && content.some((b) => b?.type === "tool_result")) return null;
  if (line.isMeta && line.origin?.kind !== "peer") return null;
  const text = textOf(content);
  if (text.startsWith(INTERRUPTED) || line.origin?.kind === "auto-continuation") return null;
  if (/^\s*<command-(name|message|args)>/.test(text) && text.includes("<command-name>")) {
    const name = tag(text, "command-name").replace(/^\//, "");
    return { text: [`/${name}`, tag(text, "command-args")].filter(Boolean).join(" "), command: true };
  }
  if (text.startsWith("<task-notification>")) return { text, notice: true };
  if (!line.origin && /^<(local-command-|bash-|command-message)/.test(text)) return null;
  const image = Array.isArray(content) && content.some((b) => b?.type === "image");
  return text || image ? { text } : null;
}

// The turns in a transcript's lines (parsed), as { at: the index of the line that starts it,
// text: its prompt }. A command starts one only when Claude answers it, and a task
// notification only once the turn above has ended.
export function turnStarts(lines) {
  const starts = [];
  let command = null;
  let ended = true;
  const start = (turn) => { starts.push(turn); command = null; ended = false; };
  lines.forEach((line, at) => {
    if (!line) return;
    const p = promptOn(line);
    if (p?.command) command = { at, text: p.text };
    else if (p && (!p.notice || ended)) start({ at, text: p.text });
    else if (line.type === "assistant" && command) start(command);
    if ((line.type === "system" && (line.subtype === "turn_duration" || line.subtype === "stop_hook_summary")) || textOf(line.message?.content).startsWith(INTERRUPTED)) ended = true;
  });
  return starts;
}
