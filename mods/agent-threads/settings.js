// agent-threads: the person's settings, in Herdr's per-mod data folder
// ($HERDR_APP_HOME/data/agent-threads/settings.json, outside mods/, so an update or a
// reinstall, which replaces mods/agent-threads/, leaves it alone). A person can edit it by
// hand; the pane watches it and applies a change at once.
//
//   { "textSize": 14, "promptLines": 4, "replyLines": 6, "agentTurns": false, "bubbleColor": "blue",
//     "agentBubbleColor": "amber", "quoteKey": "q",
//     "links": [{ "name": "Issue", "pattern": "\\bACME-(\\d+)\\b", "url": "https://linear.app/acme/issue/ACME-$1" }] }
//
// textSize (12 to 18): the px size of message and reply text (ui.js readType sets its line
// height and line length). promptLines (1 to 10) and replyLines (1 to 12): lines of prompt and of reply preview in a
// collapsed row. agentTurns: show turns another agent, a schedule or the SDK sent.
// agentRail: agent messages the list shows get ticks on the turn rail (false, the default:
// they stay off it and the running turn keeps its tick). A file from a build before this
// default is read with it off once and marked (LOOK); after that the switch keeps the
// person's choice.
// bubbleColor and agentBubbleColor: the fill of the user's and of an agent's message
// bubbles, a preset name (ui.js BUBBLES; "blue" is the user's default, plain before it, and
// "amber" the agent's, plum before it; a file that holds plain or plum keeps it; "plain" is
// the theme's own look) or "#rrggbb".
// truncate: shorten long messages (false, the default: every message and reply shows in full,
// with no Show more anywhere). On, a collapsed row shows promptLines and replyLines of each
// with Show more, and an open turn's message and running reply are cut with Show all.
// alwaysShowTime: keep each message's time under its bubble (false, the default: the time
// shows under the selected turn's bubble only).
// railSide: the side of the list the turn rail sits on, "right" (the default) or "left".
// keyHints: the row of key hints at the pane's foot (false, the default: "? keybindings" at the
// settings card's foot and ? still show every key).
// statusLine: the chat's stats in one row at the pane's very bottom (true, the default).
// width and readingWidth (the Width setting and "Keep the pane at this width") are gone: the
// column steps with the pane (ui.js columnStep). A file from an earlier version that holds
// them reads as any other, with no note; a save keeps them, as it keeps every key it does not
// know.
// viewerReply: the image viewer shows the turn's prompt and reply beside the image (true, the
// default); i in the viewer shows or hides it, and the viewer writes the choice here.
// quoteKey: the key that quotes a reply into the terminal; the settings card writes it.
// links: text patterns shown as links in open cards ($0 to $9 the match and its groups;
// {repo} and {owner} from the terminal's git remote), each with four optional keys: on
// (false skips the rule), type ("custom", "ticket" or "pull-request", the icon it shows;
// anything else reads as custom), description (one line of the person's own, 80 characters
// at most) and example (text the rule should turn into a link, shown on the Link rules
// page). The card's Link rules page writes the whole list. A fresh install (no file) has one
// rule, the pull request rule (DEFAULT_LINKS), switched on; the first write records it.
// senders: rules that mark a typed prompt as an agent message and name its sender
// (parseSenders), each with two optional keys: on (false skips the rule) and example (a
// prompt shown on the Sender rules page). The card's Sender rules page writes the whole
// list. No sender rules ship.
// serverLocal: the settings card's switch under Session server, "Read this computer's sessions
// through the server" (on unless the file holds false: localsrv.js serverWanted): local panes
// read and follow their session through this computer's session server, over its WebSocket.
// Not one of DEFAULTS: written only by the switch, and Reset to defaults leaves it.
// trajectory: the Trajectory's own settings, an object, read by parseTrajectory (TRD-24):
// "dock", where y opens it ("right", the default, or "bottom"), and "height", the bottom
// dock's px height as the owner last dragged it (a whole number from TRAJ_MIN_H, none until
// then). A null value is unset, with no note, as a null quoteKey, links or senders is.
// The Inspector writes both from a key, a button or its own timer, never from a draw
// (trajectoryExtra): the dock when e moves it, the height once a drag has held still.
// "detailWidth" in it is the px width the reader dragged the detail to, for each dock it was
// dragged in ({ "right": 420, "bottom": 560 }; parseDetailWidth reads it, detailWidthPatch
// writes it; none until a drag, and a double press on the detail's edge takes the dock's away).
// A save from the card keeps the object as written, like any key it does not know. The chat's
// keys above are not the Trajectory's.
// This is the only file in the mod that writes, and it writes only this file and pins.json
// beside it (pins.js has the format).

import { writeTextFile } from "herdr";
import { TAKEN_LETTERS, bubbleValue, TEXT_SIZE, TEXT_RANGE } from "./ui.js";
import { MOD, PREVIOUS } from "./name.js";
import { serverWanted } from "./localsrv.js";
// Sender rules and the pattern checks link rules share with them are in core/senders.js, which
// has no Herdr in it, so the session server reads the same rules.
import { MAX_RULES, EXAMPLE_MAX, riskyShape, senderCost, SENDER_OPEN, SENDER_STEPS, SENDER_TOTAL, parseSenders, checkSender } from "./core/senders.js";

export { MAX_RULES, senderCost, SENDER_OPEN, SENDER_STEPS, SENDER_TOTAL, parseSenders, checkSender };

export const DEFAULTS = Object.freeze({ textSize: TEXT_SIZE, promptLines: 4, replyLines: 6, agentTurns: false, agentRail: false, bubbleColor: "blue", agentBubbleColor: "amber", viewerReply: true, alwaysShowTime: false, truncate: false, railSide: "right", keyHints: false, statusLine: true });
export const RANGES = Object.freeze({ textSize: TEXT_RANGE, promptLines: [1, 10], replyLines: [1, 12] });
export const FILE = "settings.json";
// "look": 2 marks a file written since the chat look, whose defaults are 4 and 6 lines.
// Builds before it wrote every value on any change, so a file without the mark that holds
// exactly their defaults (2 and 3) reads as the new defaults; the next save adds the mark.
// "look": 3 marks a file written since the quiet look. Builds before it wrote the old
// default, slate, on any change, so a file without the mark that holds slate reads as the
// default (blue); any other colour in it was the user's choice and is kept.
// "look": 4 marks a file written since agent messages left the rail by default. Builds
// before it wrote agentRail: true on any save, so a file with an older mark reads it as off,
// once: the first load writes the file again with the mark (behindLook, main.js readPrefs),
// and from then on the file holds the person's own choice. A file with no mark keeps its
// value: every build that knew agentRail wrote a mark, so that file was written by hand.
// Builds before 4 read any mark of 3 or more as theirs, and their next save writes 3 again:
// after a move back to one, or from a pane still running one, the newer build turns
// agentRail off once more the next time it loads the file.
export const LOOK = 4;

export function settingsDir(appHome) { return `${appHome}/data/${MOD}`; }
export function settingsPath(appHome) { return `${settingsDir(appHome)}/${FILE}`; }
export function pinsPath(appHome) { return `${settingsDir(appHome)}/pins.json`; }

const clampInt = (v, [lo, hi], dflt) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dflt;
};


// { values, error }: values always complete; error is a one-line note when the text is not
// a JSON object (the defaults apply then). A missing file (null) is not an error.
export function parseSettings(text) {
  if (text == null || String(text).trim() === "") return { values: { ...DEFAULTS }, error: null };
  let raw;
  try { raw = JSON.parse(text); } catch { return { values: { ...DEFAULTS }, error: "settings.json is not valid JSON; using defaults" }; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { values: { ...DEFAULTS }, error: "settings.json is not a JSON object; using defaults" };
  const old = raw.look == null && raw.promptLines === 2 && raw.replyLines === 3;
  const bubble = bubbleValue(raw.bubbleColor);
  const slate = bubble === "slate" && !(Number(raw.look) >= 3);
  const railOld = raw.look != null && !(Number(raw.look) >= 4);
  return {
    values: {
      textSize: clampInt(raw.textSize, RANGES.textSize, DEFAULTS.textSize),
      promptLines: old ? DEFAULTS.promptLines : clampInt(raw.promptLines, RANGES.promptLines, DEFAULTS.promptLines),
      replyLines: old ? DEFAULTS.replyLines : clampInt(raw.replyLines, RANGES.replyLines, DEFAULTS.replyLines),
      agentTurns: typeof raw.agentTurns === "boolean" ? raw.agentTurns : DEFAULTS.agentTurns,
      agentRail: !railOld && typeof raw.agentRail === "boolean" ? raw.agentRail : DEFAULTS.agentRail,
      bubbleColor: slate ? DEFAULTS.bubbleColor : bubble ?? DEFAULTS.bubbleColor,
      agentBubbleColor: bubbleValue(raw.agentBubbleColor) ?? DEFAULTS.agentBubbleColor,
      viewerReply: typeof raw.viewerReply === "boolean" ? raw.viewerReply : DEFAULTS.viewerReply,
      alwaysShowTime: typeof raw.alwaysShowTime === "boolean" ? raw.alwaysShowTime : DEFAULTS.alwaysShowTime,
      truncate: typeof raw.truncate === "boolean" ? raw.truncate : DEFAULTS.truncate,
      railSide: raw.railSide === "left" || raw.railSide === "right" ? raw.railSide : DEFAULTS.railSide,
      keyHints: typeof raw.keyHints === "boolean" ? raw.keyHints : DEFAULTS.keyHints,
      statusLine: typeof raw.statusLine === "boolean" ? raw.statusLine : DEFAULTS.statusLine,
    },
    error: null,
  };
}

// ---- keys kept apart from the values: quoteKey, links and senders ----
// They stay out of the values above, so a save made from the panel (which writes
// {...file, ...values}) keeps them exactly as they were written, even mid-edit. The card's
// quote key field writes quoteKey alone, as an extra (settingsText).

// quoteKey: one lowercase letter a–z the panel does not already use. Anything else falls
// back to q, with a note. { key, note }.
export function parseQuoteKey(v) {
  if (v == null) return { key: "q", note: null };
  if (typeof v === "string" && /^[a-z]$/.test(v) && !TAKEN_LETTERS.includes(v)) return { key: v, note: null };
  const shown = typeof v === "string" ? JSON.stringify(v.slice(0, 12)) : String(JSON.stringify(v)).slice(0, 12);
  return { key: "q", note: `quoteKey ${shown} is not a free letter a–z (taken: ${TAKEN_LETTERS.join(" ")}); using q` };
}

const now = () => globalThis.performance?.now?.() ?? Date.now();

// The template's host, or null when the template is not literal "https://" or "http://"
// and a fixed host (no "@", no placeholder), with placeholders only after the path starts.
export function templateHost(url) {
  const m = /^https?:\/\/([^/?#\s]+)(\/.*)?$/.exec(String(url ?? ""));
  if (!m || /[@${}\\]/.test(m[1]) || !m[2]) return null;
  if (/\{(?!(repo|owner)\})/.test(m[2])) return null;
  return m[1].toLowerCase();
}

// A rule's type: the icon the Link rules page shows for it, and nothing else.
export const LINK_TYPES = Object.freeze(["custom", "ticket", "pull-request"]);
export const DESCRIPTION_MAX = 80;

// links: [{ name, pattern, url, on?, type?, description?, example? }] → { rules, notes, list }.
// A rule is not working, with a note, when
// it has no pattern or URL, the pattern is over 200 characters, does not compile, matches
// the empty string, has a nested quantifier, an alternation under a quantifier or a
// backreference, takes over 5 ms on a hostile probe (up to 33 characters) or over 3 ms on a run of one kind of
// character (up to 2,048), its URL template is not a fixed http(s) host, or it is past the 20th.
// Each kept rule: { n, name, re (global), url, host, repo (uses {repo} or {owner}) }. A rule
// with on: false is kept out of rules (it links nothing and takes no text from the rules
// below it) and has no note. list: one entry a rule in the file, for the Link rules page:
// { n, name, type, description, example, on, pattern, url, why (null when it works), rule }.
export function parseLinks(raw) {
  const rules = [];
  const notes = [];
  const list = [];
  if (raw == null) return { rules, notes, list };
  if (!Array.isArray(raw)) return { rules, notes: ["links is not a list; no link rules"], list };
  raw.forEach((r, i) => {
    const n = i + 1;
    const o = r && typeof r === "object" && !Array.isArray(r) ? r : {};
    const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
    const entry = {
      n, name: text(o.name, 40) || `Rule ${n}`, type: LINK_TYPES.includes(o.type) ? o.type : "custom",
      description: text(o.description, DESCRIPTION_MAX), example: typeof o.example === "string" ? o.example.slice(0, EXAMPLE_MAX) : "",
      on: o.on !== false, pattern: typeof o.pattern === "string" ? o.pattern : "", url: typeof o.url === "string" ? o.url : "", why: null, rule: null,
    };
    list.push(entry);
    const why = linkFault(r, i);
    if (why) { entry.why = why; notes.push(`Link rule ${n}: ${why}`); return; }
    entry.rule = { n, name: entry.name, re: new RegExp(entry.pattern, "g"), url: entry.url, host: templateHost(entry.url), repo: /\{(repo|owner)\}/.test(entry.url) };
    if (entry.on) rules.push(entry.rule);
  });
  return { rules, notes, list };
}

// The three types, each with its line for the chooser and, for two, the rule it fills a new
// one with. The ticket rule's address is a stand-in for the person's own tracker.
export const LINK_TEMPLATES = Object.freeze({
  custom: Object.freeze({ word: "Custom", line: "Write it yourself.", rule: null }),
  ticket: Object.freeze({ word: "Ticket key", line: "Links a ticket key such as ACME-412 to its ticket.",
    rule: Object.freeze({ name: "Ticket", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example.com/ACME-$1", example: "Fixed in ACME-412." }) }),
  "pull-request": Object.freeze({ word: "Pull request", line: "Links a number such as #58 to that pull request in this repository.",
    rule: Object.freeze({ name: "Pull request", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1", example: "Merged in #58." }) }),
});
// What a fresh install starts with: the pull request rule, on. It needs only the session's
// repository (a terminal folder with an origin on GitHub).
export function defaultLinks() {
  return [{ ...LINK_TEMPLATES["pull-request"].rule, type: "pull-request" }];
}
// No file yet, or an empty one: what a fresh install starts from.
const fresh = (text) => text == null || String(text).trim() === "";

// Why a rule would not run, for the card's rule editor; null when it would.
export function ruleFault(r) { return linkFault(r, 0); }

// Why rule i cannot run, in the words the page and the notes use, or null when it can.
function linkFault(r, i) {
  if (i >= MAX_RULES) return `past the ${MAX_RULES}th rule; ignored`;
  if (!r || typeof r !== "object") return "not an object";
  const { pattern, url } = r;
  if (typeof pattern !== "string" || !pattern) return "no pattern";
  if (typeof url !== "string" || !url) return "no url";
  if (pattern.length > 200) return "pattern over 200 characters";
  if (/\\[1-9]|\\k</.test(pattern)) return "backreferences are not allowed";
  const risky = riskyShape(pattern);
  if (risky) return risky;
  let re;
  try { re = new RegExp(pattern, "g"); } catch { return "pattern not valid"; }
  for (const probe of ["", "a", "a b", "#1", " "]) {
    re.lastIndex = 0;
    const m = re.exec(probe);
    if (m && m[0] === "") return "pattern matches empty text";
  }
  if (!templateHost(url)) return "url must start with https:// or http:// and a fixed host; placeholders only in the path";
  // Hostile probes of growing length, two characters at a time, stopping at the first one
  // over 5 ms: a pattern whose time grows exponentially is caught at a length where one
  // probe still costs only a few times the last (a long first probe would hang on it).
  const lit = (/^(?:[A-Za-z0-9_-]|\\.)+/.exec(pattern)?.[0] ?? "").replace(/\\(.)/g, "$1").slice(0, 8) || "a";
  for (let len = 12; len <= 32; len += 2) {
    for (const probe of [`${"a".repeat(len)}!`, `${"1".repeat(len)}!`, `${lit.repeat(Math.ceil(len / lit.length))}!`, `${"#".repeat(len)}!`, `${" ".repeat(len)}!`]) {
      if (runTime(re, probe, 5) > 5) return "too slow on a short test text; disabled";
    }
  }
  // Long runs of one kind of character: quantifiers side by side that can take the same
  // characters ("\s*\s*Q", "\w+\w+X") cost polynomial time on a near miss, which the short
  // probes miss and nested-group shapes do not show. Lengths grow by half from 16 to 2,048,
  // stopping at the first probe over 3 ms (each step costs at most a few times the last),
  // and the whole check stops at 100 ms of run time (1 s on the clock, for a machine that
  // is very busy). A plain pattern runs these in about a millisecond.
  const start = now();
  let spent = 0;
  for (const unit of [" ", "a", "1", "a1 _-.", "#", lit]) {
    for (let len = 16; len <= LONG_PROBE; len = Math.ceil(len * 1.5)) {
      const probe = `${unit.repeat(Math.ceil(len / unit.length)).slice(0, len)}!`;
      const t = runTime(re, probe, 3);
      spent += t;
      if (t > 3 || spent > 100 || now() - start > 1000) return SLOW_LONG;
    }
  }
  return null;
}
// How long one search of probe takes, in ms. A run over limit is timed twice more and the
// fastest counts: a pause from the machine's load or a garbage collection lands on one run,
// while a slow pattern is slow every time.
function runTime(re, probe, limit) {
  let best = Number.POSITIVE_INFINITY;
  for (let k = 0; k < 3 && best > limit; k++) {
    const t0 = now();
    re.lastIndex = 0;
    re.exec(probe);
    best = Math.min(best, now() - t0);
  }
  return best;
}
const LONG_PROBE = 2048;
export const SLOW_LONG = "too slow on long text; disabled";

// The Trajectory's two docks, and the bottom dock's least height in Herdr px (round 7: the
// heading, the filter bar and a few rows). TRD-87: it starts at 45% of the tab, never under this.
export const TRAJ_DOCKS = Object.freeze(["right", "bottom"]);
export const TRAJ_MIN_H = 270;
// The file's "trajectory" object: { dock, height, notes }. dock: "right" when missing or not one
// of TRAJ_DOCKS; height: null when missing, a whole number of px when it is a number, never
// under TRAJ_MIN_H. A value that is there and not used gets a note.
export function parseTrajectory(t) {
  const notes = [];
  if (t == null) return { dock: "right", height: null, notes };
  if (typeof t !== "object" || Array.isArray(t)) return { dock: "right", height: null, notes: ["trajectory is not an object; using its defaults"] };
  let dock = "right";
  if (TRAJ_DOCKS.includes(t.dock)) dock = t.dock;
  else if (t.dock != null) notes.push(`trajectory.dock ${JSON.stringify(t.dock)} is not "right" or "bottom"; using "right"`);
  let height = null;
  if (typeof t.height === "number" && Number.isFinite(t.height) && t.height > 0) {
    height = Math.round(t.height);
    if (height < TRAJ_MIN_H) { notes.push(`trajectory.height ${height} is under ${TRAJ_MIN_H} px; using ${TRAJ_MIN_H}`); height = TRAJ_MIN_H; }
  } else if (t.height != null) notes.push(`trajectory.height ${JSON.stringify(t.height)} is not a px height; using the default`);
  return { dock, height, notes };
}

// The widths the reader dragged the Inspector's detail to, from the file's trajectory object:
// { widths: { right, bottom }, notes }. A width is a whole number of px, or null when the dock
// has none; the layout holds it to what the pane has room for (ledger.js detailFit). A value
// that is there and not used gets a note. A trajectory that is no object has parseTrajectory's.
const isObj = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
export function parseDetailWidth(t) {
  const widths = { right: null, bottom: null };
  const notes = [];
  const d = isObj(t) ? t.detailWidth : null;
  if (d == null) return { widths, notes };
  if (!isObj(d)) return { widths, notes: ["trajectory.detailWidth is not an object; using the default widths"] };
  for (const dock of TRAJ_DOCKS) {
    const v = d[dock];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) widths[dock] = Math.round(v);
    else if (v != null) notes.push(`trajectory.detailWidth.${dock} ${JSON.stringify(v)} is not a px width; using the default`);
  }
  return { widths, notes };
}
// What a save writes for a drag of the detail's edge (settingsText's extra, given the file as
// it is then): the file's trajectory object with the dock's width set to px, or taken away
// (null), and everything else in it as written.
export function detailWidthPatch(dock, px) {
  return (file) => {
    const t = isObj(file.trajectory) ? file.trajectory : {};
    const { [dock]: _was, ...rest } = isObj(t.detailWidth) ? t.detailWidth : {};
    const { detailWidth: _all, ...others } = t;
    const widths = px == null ? rest : { ...rest, [dock]: px };
    return { trajectory: Object.keys(widths).length ? { ...others, detailWidth: widths } : others };
  };
}

// What a save writes for a change to the Inspector's dock or height ({ dock } or { height };
// settingsText's extra, given the file as it is then): the file's "trajectory" object with the
// change on top. The object's other keys are the file's own at the moment of the write, so a
// save that waited its turn, or wrote again over a file that had changed, takes nothing back
// that was saved in between (a height, a detail's width), and keys this version does not know
// are kept.
export function trajectoryExtra(patch) {
  return (file) => ({ trajectory: { ...(isObj(file?.trajectory) ? file.trajectory : {}), ...patch } });
}

// quoteKey, links, senders and the Trajectory's object from the file's text, with their
// notes. Text that does not parse gives the defaults (parseSettings reports that).
export function parseExtras(text) {
  let raw = null;
  try { raw = JSON.parse(text ?? ""); } catch { /* reported by parseSettings */ }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {};
  if (fresh(text)) raw = { links: defaultLinks() };
  const quote = parseQuoteKey(raw.quoteKey);
  const links = parseLinks(raw.links);
  const senders = parseSenders(raw.senders);
  const traj = parseTrajectory(raw.trajectory);
  const wide = parseDetailWidth(raw.trajectory);
  const trajNotes = [...traj.notes, ...wide.notes];
  return {
    quoteKey: quote.key, quoteNote: quote.note, links: links.rules, linkList: links.list, senders: senders.rules, senderList: senders.list,
    notes: [...(quote.note ? [quote.note] : []), ...links.notes, ...senders.notes, ...trajNotes], linkNotes: links.notes, senderNotes: senders.notes, trajNotes,
    trajectory: { dock: traj.dock, height: traj.height }, detailWidth: wide.widths,
    serverLocal: serverWanted(raw),
    linkCount: Array.isArray(raw.links) ? raw.links.length : 0,
    senderCount: Array.isArray(raw.senders) ? raw.senders.length : 0,
  };
}

// Whether the file's text is a settings object with a mark older than LOOK, so the first
// load writes it again with the current mark. No mark (a file written by hand) and text that
// does not parse are left as they are.
export function behindLook(text) {
  let raw = null;
  try { raw = JSON.parse(text ?? ""); } catch { return false; }
  return raw?.look != null && !(Number(raw.look) >= LOOK);
}

// The file's text for a set of values. Keys this version does not know are kept, so a
// newer version's settings survive a change made here. extra: keys written as they are
// (the card's quote key, { quoteKey: "y" }), or a function that gives them for the file being
// written over (detailWidthPatch), so a key it changes part of keeps the rest.
export function settingsText(values, previous, extra = null) {
  let keep = fresh(previous) ? { links: defaultLinks() } : {};
  try { const p = JSON.parse(previous ?? ""); if (p && typeof p === "object" && !Array.isArray(p)) keep = p; } catch { /* replaced */ }
  if (extra) keep = { ...keep, ...(typeof extra === "function" ? extra(keep) : extra) };
  const { values: v } = parseSettings(JSON.stringify({ ...keep, ...values, look: LOOK }));
  return `${JSON.stringify({ ...keep, ...v, look: LOOK }, null, 2)}\n`;
}

// Whether a save may replace the file: not while it holds text that is not a settings
// object (a hand edit in progress), which a save would wipe.
export function writable(text) {
  return text == null || String(text).trim() === "" || parseSettings(text).error == null;
}

export const NOT_SAVED = "settings.json is not valid JSON, so it was left as it is; the change applies until the file is fixed";

// Writes the settings file. expected: the text last read (null when there was no file),
// so a save never overwrites a change made in an editor meanwhile; Herdr rejects a stale
// snapshot and the caller reads again. Refuses (rejects with NOT_SAVED) while the file's
// text does not parse.
export function saveSettings(appHome, values, expected, extra = null) {
  if (!writable(expected)) return Promise.reject(new Error(NOT_SAVED));
  return writeTextFile(settingsPath(appHome), settingsText(values, expected, extra), expected ?? null);
}

// Writes the pins file. expected: its text as just read (null when there was no file), so a
// save from one pane never overwrites another pane's; Herdr rejects a stale snapshot.
export function savePinsText(appHome, text, expected) {
  return writeTextFile(pinsPath(appHome), text, expected ?? null);
}

// A settings file saved under one of the mod's earlier names (name.js PREVIOUS), adopted
// once when this name has none, so a rename keeps a person's settings and link rules.
// read: Herdr's readTextFile. Returns the adopted text, or null. The old file is left as
// it was; the copy is the settings file's own write.
export async function adoptPrevious(appHome, read) {
  for (const old of PREVIOUS) {
    const text = await read(`${appHome}/data/${old}/settings.json`).catch(() => null);
    if (text == null || !String(text).trim()) continue;
    await copySettings(appHome, text).catch(() => null);
    return text;
  }
  return null;
}
function copySettings(appHome, text) {
  return writeTextFile(settingsPath(appHome), text, null);
}

// Herdr's own file of the person's keys, beside the layouts. The mod changes the lines of its two
// keys there and no other (keysfile.js), only when the person asks for it on the settings card.
export function keysPath(appHome) { return `${appHome}/keys.json`; }
// expected: the text the change was worked out on. Herdr refuses the write when the file has
// changed since.
export function saveKeysText(appHome, text, expected) {
  return writeTextFile(keysPath(appHome), text, expected);
}
