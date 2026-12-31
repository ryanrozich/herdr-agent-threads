// agent-threads: the agents the pane can read, as pure functions (no Herdr imports), so the
// tests run them under bun. What a session's file and an agent's command line say is in
// core/locate.js, which the session server runs too, and is given on from here.
import {
  agyArgv, agyBrain, agyFile, claudeAttach, codexArgvSession, cursorArgv, cursorFolder, cursorRoots, cursorStore, dbOfFile, etimeMs, harnessOfFile,
  idOfFile, openCodeLabel, openCodeTitleMatch, opencodeArgv, opencodeAttach, piArgv, piFolder, piStartMs, pickCodexDaemon, pickOpenCode,
} from "./core/locate.js";
export {
  agyArgv, agyBrain, agyFile, claudeAttach, codexArgvSession, cursorArgv, cursorFolder, cursorRoots, cursorStore, dbOfFile, etimeMs, harnessOfFile,
  idOfFile, openCodeLabel, openCodeTitleMatch, opencodeArgv, opencodeAttach, piArgv, piFolder, piStartMs, pickCodexDaemon, pickOpenCode,
};

export const HARNESS = {
  claude: { key: "claude", name: "Claude Code", short: "Claude", cmd: "claude" },
  codex: { key: "codex", name: "Codex", short: "Codex", cmd: "codex" },
  opencode: { key: "opencode", name: "OpenCode", short: "OpenCode", cmd: "opencode" },
  pi: { key: "pi", name: "Pi", short: "Pi", cmd: "pi" },
  cursor: { key: "cursor", name: "Cursor", short: "Cursor", cmd: "cursor-agent" },
  antigravity: { key: "antigravity", name: "Antigravity", short: "Antigravity", cmd: "agy" },
};

// Agents the pane knows but does not read, and why. Amp keeps its threads on its own servers,
// not on disk, and Threads reads only local files (README, "Why Amp isn't supported").
export const UNREAD = {
  amp: {
    key: "amp", name: "Amp",
    why: "Amp keeps its chats online, on Amp's servers, so Threads cannot read them.",
    // Opened with `open` (macOS), so it must stay a fixed https link.
    url: "https://github.com/ryanrozich/herdr-agent-threads#why-amp-isnt-supported",
  },
};

// Each agent's mark, as Herdr itself draws it (Herdr's bundled icons: LobeHub icons, MIT, and
// Pi's own mark; see ICONS.md). tint: a one-colour mark drawn in white on the tile (svg()),
// else a full-colour one drawn as it is (image()). Claude keeps its own orange tile.
export const MARKS = {
  claude: { icon: "claude-mark", tile: "#d97757", tint: true },
  codex: { icon: "logo-codex", tile: "#1c1d21", tint: false },
  opencode: { icon: "logo-opencode", tile: "#1c1d21", tint: true },
  pi: { icon: "logo-pi", tile: "#1c1d21", tint: true },
  cursor: { icon: "logo-cursor", tile: "#1c1d21", tint: true },
  antigravity: { icon: "logo-antigravity", tile: "#1c1d21", tint: false },
  amp: { icon: "logo-amp", tile: "#1c1d21", tint: false },
};

const base = (p) => (p ?? "").split("/").pop().replace(/^-/, "");
const WRAPPERS = new Set(["node", "bun", "deno"]);
// Whether a foreground program is one of those running a script, as an agent's launcher does.
export const runsScript = (fg) => WRAPPERS.has(base(fg?.argv?.[0] ?? fg?.name)) && (fg?.argv?.length ?? 0) > 1;

// Which agent a terminal's foreground program is, or null. A package manager's launcher runs
// under node, so the script it runs counts too. A process named for a version ("2.1.316") is
// how Claude Code's native build shows up. Pi runs under node and renames its process "pi".
// Cursor's launcher (cursor-agent, also installed as agent) runs node on
// <install>/cursor-agent/versions/<version>/index.js.
export function harnessOf(fg, pane) {
  const argv = fg?.argv ?? [];
  const cmd = base(argv[0] ?? fg?.name);
  const name = base(fg?.name);
  const script = WRAPPERS.has(cmd) ? base(argv[1]).replace(/\.[cm]?js$/, "") : null;
  if (cmd === "cursor-agent" || name === "cursor-agent" || script === "cursor-agent" || pane?.app === "cursor"
    || argv.slice(0, 4).some((a) => CURSOR_SCRIPT.test(a ?? ""))) return "cursor";
  for (const key of ["codex", "opencode", "pi"]) {
    if (cmd === key || name === key || script === key || pane?.app === key) return key;
  }
  // Antigravity's CLI is a native program named agy.
  if (cmd === "agy" || name === "agy" || pane?.app === "antigravity") return "antigravity";
  if (cmd === "claude" || script === "claude" || /^\d+\.\d+\.\d+/.test(fg?.name ?? "") || pane?.app === "claude-code") return "claude";
  return null;
}

// An agent from UNREAD running in the terminal ("amp"), or null.
export function unreadOf(fg, pane) {
  const argv = fg?.argv ?? [];
  const cmd = base(argv[0] ?? fg?.name);
  const name = base(fg?.name);
  const script = WRAPPERS.has(cmd) ? base(argv[1]).replace(/\.[cm]?js$/, "") : null;
  for (const key of Object.keys(UNREAD)) {
    if (cmd === key || name === key || script === key || pane?.app === key || pane?.program?.key === key) return key;
  }
  return null;
}

const CURSOR_SCRIPT = /\/cursor-agent\/versions\/[^/]+\/index\.js$/;

// A folder watch and locate.sh name files under the folder's real path (real). The pane knows
// them under the path it watches (dir), which may go through a symlink: paths under real,
// spelled under dir, so that they compare as strings.
export function underDir(paths, real, dir) {
  if (!real || real === dir) return paths;
  return paths.map((p) => (p.startsWith(`${real}/`) ? `${dir}${p.slice(real.length)}` : p));
}

// Whether a folder watch's changed paths touch this session's file. OpenCode writes to the
// database's -wal file next to it.
export function fileChanged(file, changed) {
  if (!file) return false;
  if (harnessOfFile(file) !== "opencode") return changed.includes(file);
  const db = dbOfFile(file);
  return changed.some((p) => p === db || p === `${db}-wal`);
}

// What a quote pastes as. OpenCode trims a paste it folds into a "[Pasted ~N lines]" chip (three
// lines or more, or over 150 characters), which takes off the blank line that keeps the person's
// reply out of the quote. It leaves a zero-width space on the last line, so that line stays.
export function quotePaste(key, text) {
  if (key !== "opencode") return text;
  const body = text.trim();
  const folds = (body.match(/\n/g)?.length ?? 0) + 1 >= 3 || body.length > 150;
  return folds ? `${text}\u200b` : text;
}

// calls.sh --detail prints no whole input for these: their Input tab shows the summary.
export const NO_WHOLE = new Set(["opencode"]);
