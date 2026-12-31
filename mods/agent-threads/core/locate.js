// agent-threads: which session a terminal's agent is in, in one place for whoever asks: the pane
// for a terminal of its own (main.js resolveOn) and the session server for a client that has no
// Herdr (its op locate). Plain JavaScript with no Herdr imports. First what a session's file and
// an agent's command line say, as pure functions, then the lookup itself (findSession), which
// runs its scripts and reads its one file through what the caller hands it. Nothing here writes,
// and no process's environment is read.
//
// Claude Code, Codex, Pi, Cursor and Antigravity append to a JSONL file. OpenCode keeps every
// session in one SQLite database, so its "file" is "<database>#<session id>".

import { AGY_FILE, PI_FILE, idOfFile } from "./ids.js";

// The session server names a session by its file too, so the id is read in core/ids.js.
export { idOfFile };

const base = (p) => (p ?? "").split("/").pop().replace(/^-/, "");
const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

// ---- Claude Code's files and command line ----

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const validId = (id) => typeof id === "string" && ID_RE.test(id);

// Where Claude Code keeps its files. claudeHome is ~/.claude unless a test pane sets it.
export function claudePaths(home, claudeHome) {
  const root = claudeHome || `${home}/.claude`;
  return {
    root,
    projects: `${root}/projects`,
    sessions: `${root}/sessions`,
    record: (pid) => `${root}/sessions/${pid}.json`,
    project: (cwd) => `${root}/projects/${slug(cwd)}`,
    transcript: (cwd, id) => `${root}/projects/${slug(cwd)}/${id}.jsonl`,
    show: (p) => p.replace(root, claudeHome ? "claude-home" : "~/.claude"),
  };
}

// Claude Code's project folder name for a working directory: every character other than a
// letter or digit becomes "-" (so "/Users/a/.config/x_y" is "-Users-a--config-x-y").
export function slug(cwd) {
  return (cwd ?? "").replace(/[^a-zA-Z0-9]/g, "-");
}

// The session id named on the command line. `--fork-session` writes a new id, so the one
// named is the parent's and does not say which file this process writes.
export function argvSession(argv) {
  const args = argv ?? [];
  if (args.includes("--fork-session")) return null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (["--resume", "-r", "--session-id"].includes(a) && validId(args[i + 1])) return args[i + 1];
    const m = a.match(/^--(?:resume|session-id)=(.+)$/);
    if (m && validId(m[1])) return m[1];
  }
  return null;
}

// The session id in a ~/.claude/sessions/<pid>.json record, or null.
export function recordSession(text) {
  try {
    const id = JSON.parse(text ?? "")?.sessionId;
    return validId(id) ? id : null;
  } catch {
    return null;
  }
}

// What locate.sh session printed: { text (the record), id, file, copy }, or null when there is no
// record there. id is the script's own reading of the record, and file and copy its answers for
// that id, so they stand only where the record read as JSON names the same one.
export function sessionLines(out) {
  if (typeof out !== "string") return null;
  const [id, file, copy, ...rest] = out.split("\n");
  const text = rest.join("\n");
  return text.trim() ? { text, id: recordSession(text) === id ? id : null, file: file || null, copy: copy || null } : null;
}

// Candidates for a guess: transcripts in the folder, newest first, minus the ones another
// live Claude process is writing (held: session ids from the other live records).
export function candidates(files, held, max = 5) {
  const out = [];
  for (const f of files) {
    const id = (f.path ?? f).split("/").pop().replace(/\.jsonl$/, "");
    if (held.has(id)) continue;
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

// ---- the other agents' files and command lines ----

// Cursor writes a chat to <data>/projects/<folder>/agent-transcripts/<id>/<id>.jsonl.
const CURSOR_FILE = /\/agent-transcripts\/([^/]+)\/\1\.jsonl$/;

export function harnessOfFile(file) {
  const f = file ?? "";
  if (f.includes(".db#")) return "opencode";
  if (CURSOR_FILE.test(f)) return "cursor";
  if (AGY_FILE.test(f)) return "antigravity";
  if (PI_FILE.test(f)) return "pi";
  return /\/rollout-[^/]*\.jsonl$/.test(f) ? "codex" : "claude";
}

// When a Pi session began, from its file name, in ms, or null.
export function piStartMs(file) {
  const m = PI_FILE.exec(file ?? "");
  if (!m) return null;
  const t = Date.parse(m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z"));
  return Number.isNaN(t) ? null : t;
}

// The folder Pi keeps a working directory's sessions in, under its sessions folder: the path
// without its leading "/", with "/", "\\" and ":" made "-", between "--" and "--".
export function piFolder(sessions, cwd) {
  return `${sessions}/--${String(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

// The session named on a Pi command line: { id, path, cont }. --session takes a path or an id
// (or the start of one), --session-id names the new session's id, and --fork writes a new
// session from the named one, so it names nothing. cont is --continue, the folder's newest.
export function piArgv(argv) {
  const args = argv ?? [];
  if (args.includes("--fork") || args.includes("--no-session")) return { id: null, path: null, cont: false };
  let named = null;
  let cont = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--session" || a === "--session-id") named = args[i + 1] ?? null;
    else if (a.startsWith("--session=") || a.startsWith("--session-id=")) named = a.slice(a.indexOf("=") + 1);
    else if (a === "-c" || a === "--continue") cont = true;
  }
  if (!named) return { id: null, path: null, cont };
  if (named.endsWith(".jsonl")) return { id: idOfFile(named), path: named, cont: false };
  return { id: /^[0-9A-Za-z_-]+$/.test(named) ? named : null, path: null, cont: false };
}

// The folder Cursor keeps a working directory's transcripts in, under its data folder: every
// run of characters other than letters and digits made one "-", with none at either end.
export function cursorFolder(data, cwd) {
  const name = String(cwd).replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  return `${data}/projects/${name}/agent-transcripts`;
}

// The chat a Cursor process has open, from its store's path
// (<data>/chats/<folder hash>/<chat id>/store.db): { data, id }, or null.
export function cursorStore(path) {
  const m = /^(.+)\/chats\/[^/]+\/([0-9A-Za-z_-]+)\/store\.db$/.exec(path ?? "");
  return m ? { data: m[1], id: m[2] } : null;
}

// Where to look for a Cursor chat's transcript, in order. Transcripts live under Cursor's data
// folder (~/.cursor, or CURSOR_DATA_DIR), in projects/. The open store names a second
// folder: older builds keep it in the same data folder (<data>/chats), and newer ones keep it
// under ~/.config/cursor/chats while the transcripts stay in ~/.cursor/projects.
export function cursorRoots(dataDir, store) {
  return [...new Set([dataDir, store?.data].filter(Boolean))];
}

// The chat named on a Cursor command line: { id, cont }. --resume takes a chat id, or none to
// pick one in the terminal; --continue is the folder's newest chat.
export function cursorArgv(argv) {
  const args = argv ?? [];
  let id = null;
  let cont = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--resume") {
      const next = args[i + 1] ?? "";
      if (/^[0-9A-Za-z_-]{8,}$/.test(next)) id = next;
    } else if (a.startsWith("--resume=")) id = a.slice(9);
    else if (a === "--continue") cont = true;
  }
  return { id: /^[0-9A-Za-z_-]{8,}$/.test(id ?? "") ? id : null, cont };
}

// The transcript of an Antigravity conversation, under its data folder.
export function agyFile(data, id) {
  return `${data}/brain/${id}/.system_generated/logs/transcript_full.jsonl`;
}

// The conversation an Antigravity process has open, from a folder it holds open
// (<data>/brain/<id>): { data, id }, or null.
export function agyBrain(path) {
  const m = /^(.+)\/brain\/([0-9A-Za-z_-]{8,})\/?$/.exec(path ?? "");
  return m ? { data: m[1], id: m[2] } : null;
}

// The conversation named on an agy command line: { id, cont }. --conversation <id> resumes
// one; -c or --continue the most recent.
export function agyArgv(argv) {
  const args = argv ?? [];
  let id = null;
  let cont = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--conversation") id = args[i + 1] ?? null;
    else if (a.startsWith("--conversation=")) id = a.slice(15);
    else if (a === "-c" || a === "--continue") cont = true;
  }
  return { id: /^[0-9A-Za-z_-]{8,}$/.test(id ?? "") ? id : null, cont };
}

// The database of an OpenCode "file".
export function dbOfFile(file) {
  const f = file ?? "";
  const i = f.lastIndexOf("#");
  return i < 0 ? f : f.slice(0, i);
}

const CODEX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The id in `codex resume <id>`. `codex fork` writes a new session, so its id says nothing
// about which file this process writes.
export function codexArgvSession(argv) {
  const args = argv ?? [];
  const at = args.indexOf("resume");
  if (at < 0) return null;
  return args.slice(at + 1).find((a) => CODEX_ID.test(a)) ?? null;
}

// Plain codex (no --no-daemon) runs its session in Codex's app-server daemon, so the daemon,
// not the terminal's process, holds the session file open. Of the files Codex's app servers
// hold ({ path, mtime, cwd, ts, sub, origin }, locate.sh codex-held and codex-meta), the
// terminal's is a terminal session (originator codex-tui; the ChatGPT app's threads are
// "Codex Desktop"), not a subagent's, in its folder, that began after the process started
// (startedAt, ms; 5 s early is allowed for the clocks). Of those the newest written: after /new
// that is the new one. Older sessions only when the command line resumes one (resumed).
// With another Codex terminal in the folder (peers) any pick is a guess, with the choices
// newest first, and the pane stays on the session it shows (current, an id) while it fits.
// unsure makes any pick a guess: there is no process to count the others by.
// { file, guess, choices }.
export function pickCodexDaemon(files, cwds, startedAt, { peers = 0, current = null, resumed = false, unsure = false } = {}) {
  const here = (files ?? []).filter((f) => f && !f.sub && f.path && cwds.includes(f.cwd) && (f.origin == null || /tui/i.test(f.origin)))
    .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
  const since = startedAt == null ? here : here.filter((f) => {
    const t = Date.parse(f.ts ?? "");
    return Number.isFinite(t) && t >= startedAt - 5000;
  });
  const pool = since.length ? since : resumed ? here : [];
  if (!pool.length) return { file: null, guess: false, choices: [] };
  const guess = peers > 0 || !since.length || unsure;
  const stay = guess && current ? pool.find((f) => f.path.includes(current)) : null;
  return { file: (stay ?? pool[0]).path, guess, choices: guess ? pool : [] };
}

// "claude attach <id|name>" opens a background session (claude --bg) in the terminal and
// writes no session record of its own: the short id or part of the name, or null.
export function claudeAttach(argv) {
  const args = argv ?? [];
  const at = args.indexOf("attach");
  if (at < 0 || at > 2) return null;
  const q = args[at + 1];
  return q && !q.startsWith("-") ? q : null;
}

// "opencode attach <url> [--dir <folder>]": the server's URL and the folder named, or null.
// The sessions are the server's, kept under --dir when given, else under the folder the server
// runs in.
export function opencodeAttach(argv) {
  const args = argv ?? [];
  const at = args.indexOf("attach");
  if (at < 0) return null;
  let url = null;
  let dir = null;
  for (let i = at + 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--dir") dir = args[++i] ?? null;
    else if (a.startsWith("--dir=")) dir = a.slice(6);
    else if (!url && /^https?:\/\//.test(a)) url = a;
  }
  if (!url) return null;
  let port = null;
  let local = false;
  try {
    const u = new URL(url);
    port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
    local = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(u.hostname);
  } catch { /* not a URL */ }
  return { url, dir, port, local };
}

// The session named on an OpenCode command line: { id, cont }. --fork writes a new session
// from the named one, so the id is dropped. cont is --continue, the folder's newest session.
export function opencodeArgv(argv) {
  const args = argv ?? [];
  const fork = args.includes("--fork");
  let id = null;
  let cont = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-s" || a === "--session") id = args[i + 1] ?? null;
    else if (a.startsWith("--session=")) id = a.slice(10);
    else if (a === "-c" || a === "--continue") cont = true;
  }
  return { id: !fork && /^ses_[0-9A-Za-z]+$/.test(id ?? "") ? id : null, cont };
}

// "1-02:03:04", "02:03:04" or "03:04" (ps -o etime=) in milliseconds, or null.
export function etimeMs(text) {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(text ?? "");
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3]) * 60 + Number(m[4])) * 1000;
}

// OpenCode records no process for a session, so a terminal's session comes from its folder:
// sessions updated since this process started are the ones it could be writing.
//   list: the folder's root sessions, newest update first, { id, created, updated, busy }, with
//   busy (2.x only) when its last turn began.
//   startMs: when the process started, or null. peers: other OpenCode processes in the folder.
//   argv: opencodeArgv(). cur: the id the pane shows now, or null.
// Returns { id, guess, via, choices }, with id null when no session belongs to it yet (a fresh
// process writes nothing until the first prompt). With a peer the match is only a guess.
export function pickOpenCode(list, startMs, peers, argv, cur, termTitle) {
  const named = openCodeTitleMatch(list, termTitle);
  if (named) return { id: named.id, guess: false, via: "title", choices: [] };
  if (argv?.id) return { id: argv.id, guess: false, via: "argv", choices: [] };
  const live = startMs == null ? list.slice(0, 1) : list.filter((x) => x.updated >= startMs - 2000);
  if (!live.length) {
    if (argv?.cont && list.length) return { id: list[0].id, guess: true, via: "cwd", choices: list.slice(0, 5) };
    return { id: null, guess: false, via: null, choices: list.slice(0, 5) };
  }
  if (peers > 0) {
    // Two terminals could own any of these: stay on the one shown while it stays live.
    const stay = live.find((x) => x.id === cur);
    return { id: (stay ?? live[0]).id, guess: true, via: "cwd", choices: live.slice(0, 5) };
  }
  // Alone in the folder: its newest session, which is the one /new just made. OpenCode 2.x
  // keeps every session the terminal opened as a tab, so there the one whose turn began last.
  const at = (x) => Math.max(x.created ?? 0, x.busy ?? 0);
  const newest = live.reduce((a, b) => (at(b) > at(a) ? b : a));
  return { id: newest.id, guess: false, via: "folder", choices: [] };
}

// OpenCode titles its terminal "OC | <session title>", cut to "<start>…" when long, and plain
// "OpenCode" until the session has a title. The one session in the folder that title fits, or
// null when none or several do.
export function openCodeTitleMatch(list, termTitle) {
  const m = /^OC \| (.+)$/.exec(String(termTitle ?? ""));
  if (!m) return null;
  const start = m[1].replace(/(…|\.\.\.)$/, "");
  const cut = start !== m[1];
  const fits = list.filter((x) => (cut ? String(x.title ?? "").startsWith(start) : x.title === start));
  return fits.length === 1 ? fits[0] : null;
}

// A picker row's name: the session's title, or its first prompt while it has only the default title.
export function openCodeLabel(x) {
  const title = String(x.title ?? "");
  const text = !title || /^New session\b/.test(title) ? String(x.first ?? "") : title;
  return text.replace(/\s+/g, " ").trim() || title || null;
}

// ---- the lookup ----
//
// io, what a caller hands the lookup:
//   script(name, args)  what a script of the mod prints ("locate.sh", "core/opencode.sh"),
//                       trimmed, or null when it exits with anything but 0
//   read(path)          a text file's content, or null
//   session(root, pid)  optional, for a machine where each call is slow: what "locate.sh session"
//                       prints, as it is, or null
//   home                the home folder where the session is
//   claude              Claude Code's folders there (claudePaths)
//   key(path)           the file's key across machines (codexMeta)
//   tilde(path)         a folder as a step's detail shows it

const locate = (io, ...args) => io.script("locate.sh", args);

async function listFolder(io, dir) {
  const out = await locate(io, "list", dir);
  return (out ?? "").split("\n").filter(Boolean).map((l) => {
    const [mtime, size, ...rest] = l.split(" ");
    return { mtime: Number(mtime) * 1000, size: Number(size), path: rest.join(" ") };
  });
}

// A Codex session file's first line never changes: its folder, start and origin, by the
// file's key (io.key).
const codexMeta = new Map();

// The last write of each file, in ms, by path (locate.sh mtimes).
export async function listMtimes(io, files) {
  const out = await locate(io, "mtimes", ...files);
  const m = new Map();
  for (const l of (out ?? "").split("\n")) {
    const at = l.indexOf(" ");
    if (at > 0) m.set(l.slice(at + 1), Number(l.slice(0, at)) * 1000);
  }
  return m;
}

async function heldIds(io, root, pid) {
  const out = await locate(io, "held", root, String(pid ?? ""));
  return new Set((out ?? "").split("\n").filter(Boolean));
}

// The session of one agent process:
//   harness  the agent that runs, or null when none does (the folder's Claude Code sessions are
//            then only choices)
//   argv     its command line; pid: its process, or null
//   cwd      the folder it runs in, or null; cwds: every spelling of it, that one first
//   title    the terminal's title (OpenCode)
//   current  the id of the session the client shows now, or null; shown: that session's file;
//            left: the file it left for that one, when it came to it as a copy
//   strict   the op locate's client, which knows less than a pane and may spell a path otherwise:
//            a pick with no live process to go by is a guess, the session of the id it shows is
//            no copy of it, and a file the command line names is found only when it is there
// { kind: "found", id, file, via, guess, choices }, with a guess's choices newest first
// ({ mtime, size, path, label }); { kind: "pending", id, via, watch } for a session not written
// yet, with the folder to watch; or { kind: "none", choices }. unsure: see blind. tried: what was looked at, as
// { what, detail, ok }, with at a time in ms that ends the detail. copyOf, copied and leftId: see
// findClaude.
export function findSession(io, q) {
  const f = { cwds: [], argv: [], pid: null, cwd: null, title: null, current: null, shown: null, left: null, strict: false, ...q };
  switch (f.harness) {
    case "codex": return findCodex(io, f);
    case "pi": return findPi(io, f);
    case "cursor": return findCursor(io, f);
    case "opencode": return findOpenCode(io, f);
    case "antigravity": return findAntigravity(io, f);
  }
  return findClaude(io, f);
}

// A lookup's result as the op locate answers it: every field there, null where it says nothing,
// and the newest CHOICES_MAX choices. moved: the session found is the one shown, gone on in a copy.
// A name is cut to LABEL_CHARS. An id is a file's or a database's own text and can't be cut: a
// choice with one over ID_CHARS, which no agent writes, is left out. The session's own id can be
// as long as an argument (ARG_CHARS).
export const CHOICES_MAX = 20;
const LABEL_CHARS = 100;
const ID_CHARS = 255;
const ARG_CHARS = 4096;
export function foundWire(r) {
  const fits = (id, max = ID_CHARS) => (id?.length ?? 0) <= max;
  if (!fits(r.id, ARG_CHARS) || !fits(r.leftId, ARG_CHARS)) return foundWire({ kind: "none", choices: r.choices, tried: r.tried });
  return {
    kind: r.kind, id: r.id ?? null, file: r.file ?? null, via: r.via ?? null, guess: Boolean(r.guess), unsure: Boolean(r.unsure),
    choices: (r.choices ?? []).map((c) => ({ id: idOfFile(c.path), file: c.path, mtime: c.mtime, size: c.size ?? null, label: labelOf(c.label) })).filter((c) => fits(c.id)).slice(0, CHOICES_MAX),
    watch: r.watch ?? null, moved: Boolean(r.copyOf), copied: r.copied ?? null, left_id: r.leftId ?? null, tried: r.tried,
  };
}

// A session's name as the op gives it: its first LABEL_CHARS characters, never half a surrogate
// pair, or null when it has none.
export function labelOf(text) {
  const s = text ?? "";
  if (s.length <= LABEL_CHARS) return s || null;
  const c = s.charCodeAt(LABEL_CHARS - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? LABEL_CHARS - 1 : LABEL_CHARS);
}

// How many other agents of the kind run in the folder, by ask, the script that counts them. For a
// strict lookup null when they could not all be looked at, and none are counted for a process of
// unknown age, whose session is a guess without that (it looks at every agent process there).
async function countPeers({ pid, cwd, strict }, age, ask) {
  if (!pid || !cwd || (strict && age == null)) return 0;
  const out = await ask(String(pid), cwd, ...(strict ? ["sure"] : []));
  return strict && !/^\d+$/.test(out ?? "") ? null : Number(out) || 0;
}

// Whether a strict lookup could not tell how long the process has run or which others there are: a
// guess made then is unsure, and a client that sees more of the machine may know better.
const blind = ({ strict }, age, peers) => strict && (age == null || peers == null);

// pickOpenCode for a process that has run for age ms, or null when that is not known: then nothing
// tells which of the folder's sessions is meant, and for a strict lookup the newest is a guess,
// with the choices. The one shown stays while it is a choice. Peers that could not be counted
// (null) are taken to be there.
function pickSession({ strict, current }, list, age, peers, argv, title) {
  const pick = pickOpenCode(list, age == null ? null : Date.now() - age, peers ?? 1, argv, current, title);
  if (!strict || age != null || pick.via !== "folder") return pick;
  const choices = list.slice(0, 5);
  return { id: (choices.find((x) => x.id === current) ?? choices[0]).id, guess: true, via: "cwd", choices };
}

// In this order: the pid's <claude home>/sessions/<pid>.json, then --resume/--session-id in argv,
// then the transcripts for the folder (a guess, with up to five to choose from).
async function findClaude(io, { harness, argv, pid, cwd, cwds, current, shown, left, strict }) {
  const live = harness != null;
  const P = io.claude;
  const tried = {};
  const fromArgv = argvSession(argv);
  tried.argv = {
    what: "Session id in arguments", ok: Boolean(fromArgv),
    detail: fromArgv ? fromArgv.slice(0, 8) : argv.includes("--fork-session") ? "--fork-session writes a new id" : "no --resume or --session-id",
  };
  let id = null;
  let via = null;
  let told = null;
  if (live && pid) {
    const path = P.record(pid);
    // Where a call is slow (io.session), its record, its transcript and that one's copy come in one.
    if (io.session) told = sessionLines(await io.session(P.root, pid));
    const text = told ? told.text : await io.read(path);
    id = recordSession(text);
    tried.record = { what: "Live session record", detail: `${P.show(path)}${id ? ` · ${id.slice(0, 8)}` : text == null ? " missing" : " names no session"}`, ok: Boolean(id) };
    if (id) via = "record";
  } else {
    tried.record = { what: "Live session record", detail: "no claude process to look up", ok: false };
  }
  if (!id && fromArgv) { id = fromArgv; via = "argv"; }
  // claude attach <id|name>: a background session (claude --bg), whose own record names it.
  const attach = claudeAttach(argv);
  if (!id && attach && base(argv[0]) === "claude") {
    const sid = await locate(io, "claude-bg", P.sessions, attach);
    tried.attach = { what: "Background session it attached to", detail: sid ? sid.slice(0, 8) : `no claude --bg session ${attach}`, ok: Boolean(sid) };
    if (sid) { id = sid; via = "attach"; }
  }
  const order = () => ["argv", "record", "attach", "copy", "file", "newest"].map((k) => tried[k]).filter(Boolean);
  if (id) {
    if (told?.id !== id) told = null;
    let file = told ? told.file : await locate(io, "find", P.root, id);
    if (file) {
      // Claude Code went on in a copy of the conversation under a new id (after a login to
      // another account), and its record can still name the id it left: the newest copy
      // written after that file, unless another live claude records it (issue 540).
      const copy = told ? told.copy : await locate(io, "copy", P.root, file, String(pid ?? ""));
      const recorded = id;
      if (copy) {
        tried.copy = { what: "Copy Claude Code went on in", detail: `${idOfFile(copy).slice(0, 8)} · the session record still names ${id.slice(0, 8)}`, ok: true };
        id = idOfFile(copy);
        file = copy;
      }
      // Another file than the one shown that went on from its end is its copy (copyOf): it takes
      // that session's place in the pane (adopt), where a /clear's new session follows it.
      const other = shown && current && shown !== file && !(strict && id === current);
      const back = Boolean(other && left && left === file);
      const moved = back || (other && (await locate(io, "same-start", shown, file)));
      if (moved && !copy) tried.copy = back ? { what: "Session Claude Code went back to", detail: `${id.slice(0, 8)} · the pane left it for its copy`, ok: true } : { what: "Copy Claude Code went on in", detail: `${id.slice(0, 8)} · the session record names it`, ok: true };
      // copied: which of the two the lookup saw, for the debug report ("left": the record
      // still names the session Claude Code left; "named": it names the copy; "back": it names
      // the session the pane had left for a copy).
      return { kind: "found", id, file, via, guess: false, ...(moved ? { copyOf: current } : {}), ...(copy ? { copied: "left", leftId: recorded } : back ? { copied: "back" } : moved ? { copied: "named" } : {}), tried: order() };
    }
    tried.file = { what: "Transcript for that id", detail: `${id.slice(0, 8)}….jsonl not written yet`, ok: false };
    // A fresh claude writes its transcript with the first prompt.
    if (live) return { kind: "pending", id, via, tried: order(), watch: P.projects };
  }
  let choices = [];
  if (cwd) {
    let dir = null;
    for (const c of cwds) if (!dir) dir = await locate(io, "folder", P.projects, slug(c));
    for (const c of cwds) if (!dir) dir = await locate(io, "folder", P.projects, slug(c), JSON.stringify(c).slice(1, -1));
    const files = dir ? await listFolder(io, dir) : [];
    choices = candidates(files, files.length ? await heldIds(io, P.root, pid) : new Set(), 5);
    tried.newest = {
      what: "Newest transcript in project folder", ok: choices.length === 1,
      detail: !choices.length ? `none for ${io.tilde(cwd)}`
        : choices.length === 1 ? `${idOfFile(choices[0].path).slice(0, 8)} · modified `
          : `${choices.length} candidates in ${io.tilde(cwd)}, too close to call`,
      ...(choices.length === 1 ? { at: choices[0].mtime } : {}),
    };
    if (choices.length && live)
      return { kind: "found", id: idOfFile(choices[0].path), file: choices[0].path, via: "cwd", guess: true, choices, tried: order() };
  } else {
    tried.newest = { what: "Newest transcript in project folder", detail: "the terminal reports no folder", ok: false };
  }
  return { kind: "none", tried: order(), choices };
}

// A Codex process keeps its session file open, which names it exactly (codex --no-daemon).
// Plain codex runs the session in Codex's app-server daemon, which holds the file instead
// (pickCodexDaemon). Codex writes no file until the first prompt, so a process with none is
// waiting for one.
async function findCodex(io, f) {
  const { argv, pid, cwd, cwds, current } = f;
  const open = pid ? await locate(io, "codex-open", String(pid)) : null;
  const openStep = { what: "Session file the process has open", detail: open ? idOfFile(open).slice(0, 8) : "none", ok: Boolean(open) };
  if (open) return { kind: "found", id: idOfFile(open), file: open, via: "open file", guess: false, tried: [openStep] };
  const named = codexArgvSession(argv);
  if (named) {
    const file = await locate(io, "codex-find", named);
    if (file) return { kind: "found", id: named, file, via: "argv", guess: false, tried: [openStep] };
  }
  // The files Codex's app servers hold; each one's first line is read once (codexMeta).
  const paths = ((await locate(io, "codex-held")) ?? "").split("\n").filter(Boolean);
  const fresh = paths.filter((p) => !codexMeta.has(io.key(p)));
  if (fresh.length) {
    for (const l of ((await locate(io, "codex-meta", ...fresh)) ?? "").split("\n")) {
      try { const m = JSON.parse(l); codexMeta.set(io.key(m.path), m); } catch { /* not a line */ }
    }
    if (codexMeta.size > 500) for (const k of [...codexMeta.keys()].slice(0, 250)) codexMeta.delete(k);
  }
  const mtimes = paths.length ? await listMtimes(io, paths) : new Map();
  const held = paths.map((p) => codexMeta.get(io.key(p))).filter(Boolean).map((m) => ({ ...m, mtime: mtimes.get(m.path) ?? m.mtime }));
  const age = pid ? etimeMs(await locate(io, "etime", String(pid))) : null;
  const where = cwds ?? [cwd].filter(Boolean);
  const resumed = (argv ?? []).includes("resume");
  const near = held.some((x) => where.includes(x.cwd));
  const peers = near ? await countPeers(f, age, (...args) => locate(io, "codex-peers", ...args)) : 0;
  const pick = pickCodexDaemon(held, where, age == null ? null : Date.now() - age, { peers, current, resumed, unsure: blind(f, age, peers) });
  const daemonStep = {
    what: "Session file the Codex daemon has open",
    detail: !pick.file ? "none yet" : `${idOfFile(pick.file).slice(0, 8)}${pick.choices.length ? ` · ${pick.choices.length} in this folder` : ""}${peers ? ` · ${plural(peers + 1, "Codex terminal")} here` : ""}`,
    ok: Boolean(pick.file),
  };
  const tried = [openStep, daemonStep];
  const choices = pick.choices.map((x) => ({ mtime: x.mtime, size: null, path: x.path }));
  if (pick.file) return { kind: "found", id: idOfFile(pick.file), file: pick.file, via: "daemon", guess: pick.guess, ...(pick.guess && blind(f, age, peers) ? { unsure: true } : {}), choices, tried };
  const watch = await locate(io, "codex-dir");
  return { kind: "pending", id: null, via: null, tried, watch };
}

// OpenCode records no process for a session, so the terminal title, its folder and its start time
// decide (pickOpenCode).
async function findOpenCode(io, f) {
  const { argv, pid, title } = f;
  let { cwds } = f;
  const script = (...args) => io.script("core/opencode.sh", args);
  const db = await script("db");
  if (!db) return { kind: "none", tried: [{ what: "OpenCode's database", detail: "not found", ok: false }], choices: [] };
  // opencode attach <url>: the sessions are the server's, under --dir or the server's folder.
  const attach = opencodeAttach(argv);
  const tried = [];
  if (attach) {
    const dir = attach.dir ?? (attach.local ? await script("server-dir", String(attach.port)) : null);
    tried.push({ what: "Folder of the OpenCode server", detail: dir ? io.tilde(dir) : attach.local ? "server not found" : `${attach.url} is on another machine`, ok: Boolean(dir) });
    if (dir) cwds = [dir, dir.replace(/^\/private(?=\/(tmp|var|etc)\/)/, ""), ...cwds];
  }
  const lines = (await script("sessions", db, ...cwds)) ?? "";
  const list = lines.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const age = pid ? etimeMs(await locate(io, "etime", String(pid))) : null;
  const peers = await countPeers(f, age, (...args) => script("peers", ...args));
  const file = (id) => `${db}#${id}`;
  const pick = pickSession(f, list, age, peers, opencodeArgv(argv), title);
  const step = {
    what: "Sessions in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 12)}${peers ? ` · ${plural(peers + 1, "OpenCode terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = pick.choices.map((x) => ({ mtime: x.updated, size: null, path: file(x.id), label: openCodeLabel(x) }));
  tried.push(step);
  if (!pick.id) return { kind: "pending", id: null, via: null, tried, watch: dirname(db), choices };
  return { kind: "found", id: pick.id, file: file(pick.id), via: pick.via, guess: pick.guess, ...(pick.guess && blind(f, age, peers) ? { unsure: true } : {}), choices, tried };
}

// Pi keeps no session file open and records no process, so its sessions folder for the working
// directory, the process's start time and the command line decide, as for OpenCode
// (pickOpenCode). Pi writes only the session it is on, so a file's last write is when its last
// turn ran.
async function findPi(io, f) {
  const { argv, pid, cwd, cwds, current, strict } = f;
  const root = (await locate(io, "pi-dir")) ?? `${io.home}/.pi/agent/sessions`;
  const named = piArgv(argv);
  const age = pid ? etimeMs(await locate(io, "etime", String(pid))) : null;
  // When it started, worked out once: the calls after this one can take seconds.
  const began = age == null ? null : Date.now() - age;
  const folder = async (dirs) => {
    let dir = null;
    let files = [];
    for (const d of dirs) {
      if (files.length) break;
      dir = d;
      files = (await listFolder(io, dir)).filter((x) => harnessOfFile(x.path) === "pi" || piStartMs(x.path) != null);
    }
    return { dir, list: files.map((x) => ({ id: idOfFile(x.path), path: x.path, created: piStartMs(x.path) ?? x.mtime, updated: x.mtime, busy: x.mtime })) };
  };
  const others = () => countPeers(f, age, (...args) => locate(io, "pi-peers", ...args));
  // The session it is on now, when that is one it made (/new) after the one the command line names,
  // the file path, last written at written; else null. Pi writes only the session it is on, so it
  // goes from one (on: the one the pane shows, or the named one) to one that is written later. The
  // named one is not written once that one is made; one of those made since can be gone back to. A
  // tool that runs Pi makes sessions in the folder too, while on waits for the call's result
  // (pi-calls), so a result that came since the list was made is a reason to stay. With another Pi
  // there, or where that can't be told, a new one could be the other's, and it stays where it is.
  const made = async (list, path, written) => {
    if (began == null) return null;
    const since = list.filter((x) => x.path !== path && x.created >= began);
    const cur = since.find((x) => x.id === current && x.updated >= written) ?? null;
    const on = cur ?? { path, updated: written };
    const last = since.filter((x) => x.path !== on.path && x.updated > on.updated && (cur || written <= x.created + 2000))
      .reduce((x, y) => (x && (x.updated - y.updated || x.created - y.created) >= 0 ? x : y), null);
    // A call left there by a Pi that was killed is no reason: this one has not written that file yet.
    const its = on.updated >= began - 2000;
    const goes = last && (await locate(io, "pi-peers", String(pid), cwd ?? "", "sure")) === "0" && (!its || (await locate(io, "pi-calls", on.path)) === "no")
      && (await listMtimes(io, [on.path])).get(on.path) === on.updated;
    const next = goes ? last : cur;
    if (!next) return null;
    return { kind: "found", id: next.id, file: next.path, via: "folder", guess: false, choices: [], tried: [{ what: "Session made since the process started", detail: next.id.slice(0, 8), ok: true }] };
  };
  // --session <path>: that file. One not written yet reads as missing until it is.
  if (named.path) {
    const file = named.path.startsWith("/") || !cwd ? named.path : `${cwd}/${named.path}`;
    const id = idOfFile(file);
    const at = file.startsWith("/") && (strict || age != null) ? (await listMtimes(io, [file])).get(file) ?? null : null;
    // Pi makes the next session beside this one or, from 1.12, in the folder's own place.
    const lists = at == null || age == null ? [] : await Promise.all([[dirname(file) || "/"], cwds.map((c) => piFolder(root, c))].map(folder));
    const all = new Map(lists.flatMap((x) => x.list).reverse().map((x) => [x.id, x]));
    const now = lists.length ? await made([...all.values()], file, at) : null;
    if (now) return now;
    if (!strict) return { kind: "found", id: named.id, file, via: "argv", guess: false, tried: [] };
    const tried = [{ what: "Session file the command line names", detail: at != null ? id.slice(0, 8) : "not written yet", ok: at != null }];
    if (at != null) return { kind: "found", id, file, via: "argv", guess: false, tried };
    return { kind: "pending", id, via: "argv", tried, watch: file.startsWith("/") ? dirname(file) || "/" : root };
  }
  const { dir, list } = await folder(cwds.map((c) => piFolder(root, c)));
  const byId = named.id ? list.find((x) => x.id === named.id || x.id.startsWith(named.id)) : null;
  const now = byId && (await made(list, byId.path, byId.updated));
  if (now) return now;
  const peers = await others();
  const pick = pickSession(f, list, began == null ? null : Date.now() - began, peers, { id: byId?.id ?? null, cont: named.cont }, null);
  const step = {
    what: "Sessions in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 8)}${peers ? ` · ${plural(peers + 1, "Pi terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = await Promise.all(pick.choices.map(async (x) => ({ mtime: x.updated, size: null, path: x.path, label: (await locate(io, "pi-label", x.path)) || null })));
  const found = pick.id && list.find((x) => x.id === pick.id);
  // A fresh Pi writes its file with the first reply; the folder may not exist before then.
  if (!found) return { kind: "pending", id: null, via: null, tried: [step], watch: list.length ? dir : root, choices };
  return { kind: "found", id: found.id, file: found.path, via: pick.via, guess: pick.guess, ...(pick.guess && blind(f, age, peers) ? { unsure: true } : {}), choices, tried: [step] };
}

// A Cursor process keeps its chat's store open, and the store's path names the chat id; its
// transcript is written with the first reply, under Cursor's data folder (cursorRoots). Without that, --resume <id>,
// else the folder's newest transcript since the process started, as for Pi.
async function findCursor(io, f) {
  const { argv, pid, cwds } = f;
  const store = pid ? cursorStore(await locate(io, "cursor-open", String(pid))) : null;
  const openStep = { what: "Chat the process has open", detail: store ? store.id.slice(0, 8) : "none", ok: Boolean(store) };
  // The transcripts' folder first: a newer Cursor keeps the store elsewhere (cursorRoots).
  const roots = cursorRoots((await locate(io, "cursor-dir")) ?? `${io.home}/.cursor`, store);
  const data = roots[0];
  const named = cursorArgv(argv);
  const id = store?.id ?? named.id;
  if (id) {
    let file = null;
    for (const r of roots) if (!file) file = await locate(io, "cursor-find", r, id);
    const via = store ? "open file" : "argv";
    if (file) return { kind: "found", id, file, via, guess: false, tried: [openStep] };
    if (store) return { kind: "pending", id, via, tried: [openStep], watch: `${data}/projects` };
  }
  let dir = null;
  let files = [];
  for (const c of cwds) {
    if (files.length) break;
    dir = cursorFolder(data, c);
    const out = await locate(io, "cursor-list", dir);
    files = (out ?? "").split("\n").filter(Boolean).map((l) => {
      const [mtime, size, ...rest] = l.split(" ");
      return { mtime: Number(mtime) * 1000, size: Number(size), path: rest.join(" ") };
    });
  }
  const list = files.map((f) => ({ id: idOfFile(f.path), path: f.path, created: f.mtime, updated: f.mtime, busy: f.mtime }));
  const age = pid ? etimeMs(await locate(io, "etime", String(pid))) : null;
  const peers = await countPeers(f, age, (...args) => locate(io, "cursor-peers", ...args));
  const pick = pickSession(f, list, age, peers, { id: null, cont: named.cont }, null);
  const step = {
    what: "Chats in this folder since the process started",
    detail: !pick.id ? "none yet" : `${pick.id.slice(0, 8)}${peers ? ` · ${plural(peers + 1, "Cursor terminal")} here` : ""}`,
    ok: Boolean(pick.id),
  };
  const choices = await Promise.all(pick.choices.map(async (x) => ({ mtime: x.updated, size: null, path: x.path, label: (await locate(io, "cursor-label", x.path)) || null })));
  const found = pick.id && list.find((x) => x.id === pick.id);
  if (!found) return { kind: "pending", id: null, via: null, tried: [openStep, step], watch: files.length ? dir : `${data}/projects`, choices };
  return { kind: "found", id: found.id, file: found.path, via: pick.via, guess: pick.guess, ...(pick.guess && blind(f, age, peers) ? { unsure: true } : {}), choices, tried: [openStep, step] };
}

// An agy process keeps its conversation's folder open (<data>/brain/<id>), which names it
// exactly; its transcript is written with the first prompt. Else --conversation <id>.
async function findAntigravity(io, { argv, pid }) {
  const brain = pid ? agyBrain(await locate(io, "agy-open", String(pid))) : null;
  const openStep = { what: "Conversation the process has open", detail: brain ? brain.id.slice(0, 8) : "none yet", ok: Boolean(brain) };
  const data = brain?.data ?? (await locate(io, "agy-dir")) ?? `${io.home}/.gemini/antigravity-cli`;
  const id = brain?.id ?? agyArgv(argv).id;
  if (!id) return { kind: "pending", id: null, via: null, tried: [openStep], watch: `${data}/brain` };
  const file = agyFile(data, id);
  const via = brain ? "open file" : "argv";
  const written = (await listFolder(io, dirname(file))).some((f) => f.path.endsWith("/transcript_full.jsonl"));
  if (!written) return { kind: "pending", id, via, tried: [openStep], watch: `${data}/brain` };
  return { kind: "found", id, file, via, guess: false, tried: [openStep] };
}
