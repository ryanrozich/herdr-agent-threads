// agent-threads: core/codex-lines.pl in JavaScript, for a machine without perl. The rules and
// the reasons are there; a change to one needs the same change in the other, and
// test/codex-exit.test.js runs both on the same lines. Lines are latin1 strings, a character a
// byte, with their line end (server/nojq.js eachByteLine). Plain CommonJS for Node 18 or later.
const RUNS = /^(?:exec|wait|shell|shell_command|exec_command|write_stdin|local_shell)$/;
const LOOKS = /^(?:e|f|z|u)?grep$|^(?:rg|ag|ack|diff|cmp)$/;
const PLAIN = /^(?:cd|pwd|echo|printf|true|:)$/;

const PARTS = {
  joined: /\\\n/y, escaped: /\\[^\n]/y, quoted: /'[^']*'|"(?:[^"\\]|\\[\s\S])*"/y, unsure: /<<|[`'"\\]/y,
  toFd: /[<>]&|&>/y, note: /#[^\n]*/y, by: /&&|\|\||\|&?|[;&\n]/y, rest: /[^\\'"`()<>&|;\n#]+|[\s\S]/y,
};
function commands(s) {
  const all = [];
  let now = "";
  let by = ";";
  let depth = 0;
  let at = 0;
  const end = (next) => {
    if (!/\S/.test(now)) return;
    all.push([by, now]);
    now = "";
    by = next;
  };
  const take = (name) => {
    const re = PARTS[name];
    re.lastIndex = at;
    const m = re.exec(s);
    if (m) at = re.lastIndex;
    return m ? m[0] : null;
  };
  while (at < s.length) {
    let t;
    if (take("joined") !== null) now += " ";
    else if (take("escaped") !== null) now += "_";
    else if ((t = take("quoted")) !== null) now += t;
    else if (take("unsure") !== null) return [];
    else if (take("toFd") !== null) now += ">";
    else if (/(?:^|\s)$/.test(now) && take("note") !== null) continue;
    else if (s[at] === "(") { at++; depth++; now += "("; }
    else if (s[at] === ")") { at++; if (--depth < 0) return []; now += ")"; }
    else if ((t = take("by")) !== null) {
      if (depth) now += " ";
      else end(t === "&&" || t === "||" ? t : t[0] === "|" ? "|" : ";");
    } else now += take("rest");
  }
  if (depth) return [];
  end(";");
  return all;
}
function name(command) {
  let c = command.replace(/^\s+/, "");
  for (let was = null; was !== c;) { was = c; c = c.replace(/^[A-Za-z_]\w*=(?:'[^']*'|"[^"$]*"|[^\s'"$()])*\s+/, ""); }
  c = c.replace(/^command\s+(?!-)/, "");
  const w = /^(\S+)/.exec(c)?.[1].replace(/.*\//, "") ?? "";
  if (w !== "git") return w;
  const g = /^\S+\s+(?:-[cC]\s+\S+\s+|--no-pager\s+)*(\S+)/.exec(c)?.[1];
  return g === "grep" || g === "diff" ? g : "git";
}
function looked(s, line) {
  const all = commands(s);
  if (!all.length) return false;
  const names = all.map((c) => name(c[1]));
  if (names.some((n) => /^(?:exit|return|exec)$/.test(n))) return false;
  if (names.some((n, i) => n === "trap" && /\b(?:exit|return)\b/.test(all[i][1]))) return false;
  let by = [];
  if (/\bset\s+(?:[-+]\w+\s+)*-\w*e|errexit|pipefail/.test(s)) by = names.filter((n) => n !== "set");
  else {
    for (let i = all.length - 1; ; i--) {
      by.push(names[i]);
      while (all[i][0] === "|") i--;
      if (all[i][0] !== "&&" || i === 0) break;
    }
  }
  if (!by.length || !LOOKS.test(names.at(-1))) return false;
  if (by.some((n) => !LOOKS.test(n) && !PLAIN.test(n))) return false;
  if (/(?:"|\\n)(?:[^"\\ ]*\/)?(?:ba|z|da)?sh:(?:\d+:| line \d+:| \d+:)/.test(line)) return false;
  return !(by.includes("cd") && /\bcd:(?:\d+:)? /.test(line));
}
const plain = (t) => t.replace(/\\(?:u[0-9A-Fa-f]{4}|(.))/g, (_, c) => (c === undefined ? "?" : c === "n" ? "\n" : /^["\\/]$/.test(c) ? c : " "));
const COMMAND = /"command":\["[^"\\]*","-l?c","/;
// The string from at to its closing quote. By hand: a pattern over a long text can run out of stack.
function stringAt(line, at) {
  let i = at;
  while (i < line.length && line[i] !== '"') i += line[i] === "\\" ? 2 : 1;
  return line.startsWith('"]', i) ? line.slice(at, i) : null;
}
function failed(line) {
  const code = /"exit_code":(-?\d+)/.exec(line)?.[1];
  if (code === undefined) return !line.includes('"status":"completed"');
  if (Number(code) === 0) return false;
  if (Number(code) !== 1) return true;
  const m = COMMAND.exec(line);
  const text = m ? stringAt(line, m.index + m[0].length) : null;
  return !(text !== null && looked(plain(text), line));
}
const ended = (line) => line.includes('"type":"CommandExecution"') && line.includes('"type":"item_completed"');
const stopped = (line) => /"output":(?:\[\{"type":"input_text","text":)?"(?:Script failed|aborted)/.test(line);

const OUT = /"type":"(?:function_call_output|custom_tool_call_output)"/;
const ID = /"call_id":"([0-9A-Za-z_.:|-]{1,200})"/;
const TS = /^\{"timestamp":"([^"\\]{1,40})"/;
const ORD = /^\{"timestamp":"[^"\\]{0,40}","ordinal":(\d+)/;
const FAIL = /\\"exit_code\\":-?[1-9]|"exit_code":-?[1-9]|\\"success\\":false|(?:^|\\n|")(?:Script failed|aborted|Process exited with code [1-9]|Exit code: [1-9])|tool failed/;
const DROP = /"type":"(?:session_meta|world_state|token_usage_record|Reasoning|CommandExecution|FileChange|McpToolCall|DynamicToolCall|Extension|SubAgentActivity|CollabAgentToolCall|ImageView|WebSearch|FunctionCallOutput|ContextCompaction)"/;
// The first argument keeps reasoning lines when it is neither empty nor 0, as perl reads it.
function pre(args, env) {
  const keep = args[0] !== undefined && args[0] !== "" && args[0] !== "0";
  const from = /^\d+$/.test(env.THREADS_FROM_ORDINAL ?? "") ? Number(env.THREADS_FROM_ORDINAL) : null;
  let said = null;
  return (l) => {
    if (from !== null) {
      const m = ORD.exec(l);
      if (!m || Number(m[1]) < from) return "";
    }
    if (OUT.test(l)) {
      const id = ID.exec(l);
      if (!id) return "";
      const ts = TS.exec(l);
      const w = l.slice(0, 4096) + l.slice(-1024);
      said = null;
      return `{"type":"_x","timestamp":${ts ? `"${ts[1]}"` : "null"},"payload":{"call_id":"${id[1]}","f":${FAIL.test(w)}${stopped(w) ? ',"s":true' : ""}}}\n`;
    }
    if (ended(l)) {
      const f = failed(l);
      if (said !== null && (said || !f)) return "";
      said = f;
      return `{"type":"_y","payload":{"f":${f}}}\n`;
    }
    if (DROP.test(l) || (!keep && l.includes('"type":"reasoning"'))) return "";
    said = null;
    return l;
  };
}
const ITEM = /"type":"(?:(function_call|custom_tool_call)|(local_shell_call)|(?:function|custom_tool)_call_output)"/;
function pick(_args, env) {
  const ids = (env.IDS ?? "").split(/\s+/).filter(Boolean);
  const max = Number(env.THREADS_LINE_MAX) || 9e18;
  const named = (l) => !ids.length || ids.some((i) => l.includes(i));
  let open = [];
  const ran = new Map();
  return (l) => {
    if (l.length > max) return "";
    if (ended(l)) {
      const id = open.at(-1);
      if (id !== undefined) ran.set(id, ran.get(id) === true || failed(l));
      return "";
    }
    const m = l.includes('"type":"response_item"') ? ITEM.exec(l) : null;
    const id = m ? ID.exec(l)?.[1] : undefined;
    if (id !== undefined && (m[1] || m[2])) {
      if (m[2] || RUNS.test(/"name":"([^"\\]*)"/.exec(l)?.[1] ?? "")) open.push(id);
    } else if (id !== undefined) {
      open = open.filter((x) => x !== id);
      const r = ran.get(id);
      ran.delete(id);
      if (r !== undefined && named(l)) return `{"type":"_o","f":${r || stopped(l.slice(0, 4096))},"l":${l.replace(/[\r\n]+$/, "")}}\n`;
    }
    return named(l) ? l : "";
  };
}

module.exports = { pre, pick, failed };
