// agent-threads session server, protocol versions 1 and 2: the message checks, the wire form of
// a session and its turns, and the cursor. Pure: no imports and no Node APIs (no Buffer,
// TextEncoder or BigInt), so the mod's main.js can import it inside Herdr as the server imports
// it under Node.
//
// One JSON message per line. A request is { id, op, v, ...fields }; a reply is
// { id, v, ok: {...} } or { id, v, error: { code, message, retry } }, v the request's. No reply
// line is over CAP UTF-8 bytes, its newline included.
//
// Version 2 is version 1 with two rules more: a request field the op does not have is refused
// by name (version 1 ignores it), and detail names its call in `call` only. The mod speaks
// version 1 (V).
//
// An op's revision (capabilities) rises when it gains fields. detail has two: a request with
// rev 2 is answered in fields and pages (server/index.js detailFields), and one with no rev,
// or rev 1, as the first revision answers, calls.sh's own output.
//
// search (sv 1) looks through a session's turns for q, as the pane's own search does
// (core/turns.js matchPlace): { op: "search", ...address, q, stream, seq, after?, limit?, sv? }.
// stream names one searcher (a pane's search field) and seq orders its requests: a request
// with a higher seq on the same stream ends every older one still running there, which then
// answers with the error code "cancelled", as does one that arrives with a seq under the
// stream's newest. The same seq again is the same search's next page. The reply is
// { sv, q, matches: [{ n, in }], count, from, scanned, turns, next, cursor, changed, loaded,
// missing }: matches are turn numbers, oldest first, each with where the text is ("turn",
// "answer" or "question"); count is matches.length; scanned is the last turn looked at; next
// is the after of the next page, or null at the end. A page ends at limit matches (SEARCH_PAGE
// when not given), or at the request's deadline_ms, with partial true and what was found by then
// (revision 3; before it a search past its deadline answered the error timeout).
//
// A searcher that has a result keeps it up with since, the cursor of that result's first page:
// the server then looks only at the turns that changed after that cursor and the ones after
// them, and from says how many of the session's oldest turns it left out. The searcher keeps
// its matches up to from and takes the reply's for the rest. from is 0 for a search of the
// whole session, which is also what a since from another server, or from before the session
// was read again from its top, gets. cursor is the session's state when the page's scan
// started, and changed says the session moved on under the scan: a search with since set to
// that cursor then brings the result up to date.

export const V = 1;
export const VERSIONS = [1, 2];
import { keepsThinking, PROMPT_HEAD } from "../core/thinking.js";
import { keepsSteps, subFile, STEPS_MAX } from "../core/steps.js";
import { CHOICES_MAX } from "../core/locate.js";
import { PIN_LIMIT, PIN_TEXT } from "../core/pinfile.js";

export const CAP = 1048576;
export const OPS = ["hello", "open", "turns", "turn", "detail", "calls", "follow", "cancel", "search", "senders.check", "ledger", "image", "thinking", "steps", "export", "pins", "locate", "agents", "pins.save"];
export const CODES = ["bad_json", "bad_request", "bad_version", "unknown_op", "bad_cursor", "read_failed", "internal", "bad_token", "cancelled", "timeout", "conflict"];
// Whether the same request is worth sending again, by code: no, later, or restart (start the
// pull over, from open or from turns with no next).
export const RETRY = { bad_json: "no", bad_request: "no", bad_version: "no", unknown_op: "no", bad_cursor: "restart", read_failed: "later", internal: "later", bad_token: "no", cancelled: "no", timeout: "later", conflict: "restart" };
export const HARNESSES = ["claude", "codex", "opencode", "pi", "cursor", "antigravity"];
// The kinds of push a subscription sends (server/index.js subscribe).
export const PUSH_KINDS = ["appended", "updated", "replaced", "new", "ended", "matches", "failed"];
// The bounds of the fields that take a number.
export const MAX_IDS = 20;
export const WAIT_MAX = 25000;
export const WAIT_DEFAULT = 20000;
export const MAX_MIN = 65536;
// What a follow's own part of a reply may take beside the page it carries, in bytes.
export const PAGE_ROOM = 65536;
export const DEADLINE_MAX = 120000;
export const MAX_VERSIONS = 16;
// The longest string id sent back, in UTF-8 bytes; a longer one is refused with a null id.
export const MAX_ID = 256;
// search: the method's own version (hello names it in methods.search, a request may carry it
// as sv, and every reply does), the longest query in UTF-8 bytes, and the most matches a page
// holds (the default, and the largest a request may ask for).
export const SEARCH_V = 1;
export const MAX_Q = 1024;
export const SEARCH_PAGE = 2000;
export const SEARCH_PAGE_MAX = 20000;
// Sender rules as a client sends them (open's senders, senders.check's rule): the most entries
// in a list, and the most characters in one of a rule's texts. The rules' own limits (20 rules,
// a pattern of 200 characters) are core/senders.js parseSenders', which notes a rule past them.
export const SENDERS_MAX = 64;
export const RULE_CHARS = 1024;
// The most turns one senders.check reads, and the most it reads when max is not given.
export const CHECK_MAX = 10000;
// turns { from: "end" }: how many turns a page holds at most (limit), how many with no limit,
// and how many characters of its prompt a summary keeps.
export const LIMIT_MAX = 500;
export const LIMIT_DEFAULT = 50;
export const PROMPT_START = 200;
// locate: the most folders and arguments a request names, and the characters in each and in every
// other text of it.
export const FOLDERS_MAX = 8;
export const ARGS_MAX = 256;
export const TEXT_MAX = 4096;
const PID_MAX = 2147483647;

// ledger: the op's own version (hello names it in methods.ledger, a request may carry it as
// lv, and every reply does), the rows in a page when no limit is given, the most a request may
// ask for, and the filter's keys (core/ledger.js ALL_ROWS).
export const LEDGER_V = 1;
export const LEDGER_PAGE = 500;
export const LEDGER_PAGE_MAX = 5000;
export const LEDGER_FILTERS = ["input", "model", "tools", "failed", "user"];
// The totals' lists of row keys (fails, users, partial) go as null when the totals would take
// over one part in this many of the reply's limit.
export const LEDGER_LISTS = 4;
// An image request's page, in bytes of the image before base64 (server/image.js keeps to them).
export const IMAGE_PAGE_MIN = 3072;
export const IMAGE_PAGE_MAX = 720000;

// agents: how many agents, and how many workflow runs, one reply lists (the newest) when no limit
// is given, and at most.
export const AGENTS_DEFAULT = 200;
export const AGENTS_MAX = 500;
// Whose sessions it can list the agents of.
export const AGENTS_OF = ["claude", "codex", "opencode"];
// The ops that read one of those agents' own transcript as a session, when a request names the
// session as always and, beside it, the agent (and the run it belongs to). Over the WebSocket
// subscribe does too.
export const AGENT_READS = ["open", "turns", "turn", "calls", "detail", "follow", "search", "ledger", "image", "thinking"];
// The message of the read_failed such a request gets when that transcript is not there.
export const NO_AGENT = "the agent's transcript is not there";
const AGENT_ID = /^[0-9A-Za-z_-]{1,80}$/;
function agentName(req) {
  if (req.run != null && !(isStr(req.run) && AGENT_ID.test(req.run))) return bad("run must name a workflow run");
  if (req.agent == null) return req.run != null ? bad("run needs agent") : null;
  if (!keepsSteps(req.harness)) return bad("this agent's subagents have no transcript to read");
  if (!isStr(req.agent) || !AGENT_ID.test(req.agent)) return bad("agent must name the subagent");
  return subFile(req.file, req.harness, req.agent) ? null : bad("file must be a session's .jsonl");
}

// The version of the trajectory form an export is in (core/atif.js ATIF_VERSION, which a client
// has no use for beside it; test/server-export.test.js compares the two).
export const ATIF = "ATIF-v1.7";

// The most bytes of JSON the pins of one save take.
export const PINS_BYTES = 65536;
// How deep a pin may be nested, itself counted: a pane's own has 2 levels. The file has a space
// for each level at the start of each line, so a deep one would make it very large.
export const PIN_DEPTH = 8;

// Session keys the header leaves out: the turns go in their own list, the rest is the reader's
// working state, or the pane's own.
export const DROP = ["turns", "calls", "open", "seg", "pendingCmd", "pendingSelf", "xTurn", "from", "back", "clockSeen", "whole", "ran", "id", "file", "on", "senders", "reason", "partial"];
// What the client keeps of its own and never takes from a header.
export const MOD_KEYS = ["id", "file", "on", "senders", "reason", "partial", "loaded", "error", "missing"];

// detail's revisions, the fields only its second takes, and where a page can be asked from.
export const DETAIL_REVS = [1, 2];
const DETAIL_PAGE = ["next", "from", "max"];
export const DETAIL_FROM = ["start", "end"];

const isInt = (x) => Number.isInteger(x);
const isStr = (x) => typeof x === "string";
const bad = (message) => ({ code: "bad_request", message });

// A cursor as the client sends it back: { head: string|null, offset: integer >= 0, seq: string }.
export function isCursor(c) {
  return Boolean(c) && typeof c === "object" && !Array.isArray(c) && (c.head === null || isStr(c.head)) && isInt(c.offset) && c.offset >= 0 && isStr(c.seq);
}

function address(req) {
  if (!isStr(req.file) || !req.file) return bad("file must be a non-empty string");
  if (!HARNESSES.includes(req.harness)) return bad(`harness must be one of ${HARNESSES.join(", ")}`);
  for (const k of ["db", "oid"]) if (k in req && req[k] != null && !isStr(req[k])) return bad(`${k} must be a string`);
  if (req.harness === "opencode" && (!isStr(req.db) || !isStr(req.oid))) return bad("an opencode session needs db and oid");
  return null;
}
function waitMs(req, required = false) {
  if (!("wait_ms" in req) || req.wait_ms == null) return required ? bad("wait_ms is required") : null;
  return isInt(req.wait_ms) && req.wait_ms >= 0 && req.wait_ms <= WAIT_MAX ? null : bad(`wait_ms must be an integer 0..${WAIT_MAX}`);
}
// The machine a pinned session is on, by the name the mod knows it by, for one not on this one.
function onName(req) {
  if (req.on == null) return null;
  return isStr(req.on) && req.on && utf8Length(req.on) <= MAX_ID ? null : bad(`on must be a machine's name of at most ${MAX_ID} bytes, or null`);
}
// A list of pins to save, as the pane has them (pins.js newPin). A field this does not know is
// kept, so a client that sends back what it read loses nothing a later pane wrote.
// Whether x is nested more than left levels deep. It looks no further than that, so no depth is
// too much for it, as one is for JSON.stringify.
const deeper = (x, left) => x != null && typeof x === "object" && (left < 1 || Object.values(x).some((y) => deeper(y, left - 1)));
function pinsShape(pins) {
  if (!Array.isArray(pins)) return bad("pins must be a list");
  if (pins.length > PIN_LIMIT) return bad(`pins must be at most ${PIN_LIMIT}`);
  const ids = new Set();
  for (let i = 0; i < pins.length; i++) {
    const p = pins[i];
    if (!p || typeof p !== "object" || Array.isArray(p)) return bad(`pins[${i}] must be an object`);
    if (deeper(p, PIN_DEPTH)) return bad(`pins[${i}] must be at most ${PIN_DEPTH} levels deep`);
    if (!isStr(p.id) || !p.id || utf8Length(p.id) > MAX_ID) return bad(`pins[${i}].id must be a turn's id`);
    if (ids.has(p.id)) return bad(`pins[${i}].id is in the list twice`);
    ids.add(p.id);
    if (p.n !== null && !(isInt(p.n) && p.n >= 1)) return bad(`pins[${i}].n must be an integer >= 1, or null`);
    if (!isStr(p.text) || p.text.length > PIN_TEXT) return bad(`pins[${i}].text must be a string of at most ${PIN_TEXT} characters`);
    if (!isInt(p.at) || p.at < 0) return bad(`pins[${i}].at must be a time in milliseconds`);
    if (!p.seen || !isInt(p.seen.len) || !isInt(p.seen.fu) || p.seen.len < 0 || p.seen.fu < 0) return bad(`pins[${i}].seen must be { len, fu }, integers >= 0`);
    const a = p.anchor;
    if (a != null && !(Array.isArray(a) && (a.length === 1 || a.length === 2) && isStr(a[0]) && (a[1] == null || isStr(a[1])))) return bad(`pins[${i}].anchor must be [part], [part, place] or null`);
  }
  return utf8Length(JSON.stringify(pins)) <= PINS_BYTES ? null : bad(`pins must take at most ${PINS_BYTES} bytes`);
}
const isId = (x) => (isStr(x) && utf8Length(x) <= MAX_ID) || (typeof x === "number" && Number.isFinite(x));

// A sender rule's shape, as the settings file has one: an object whose name, prefix, pattern
// and example are strings of at most RULE_CHARS characters when given, and whose on is a
// boolean. Whether it is a rule that runs is parseSenders' to say (server/index.js).
const RULE_TEXTS = ["name", "prefix", "pattern", "example"];
function ruleShape(r, what) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return bad(`${what} must be an object`);
  for (const k of RULE_TEXTS) {
    if (!(k in r) || r[k] == null) continue;
    if (!isStr(r[k])) return bad(`${what}.${k} must be a string`);
    if (r[k].length > RULE_CHARS) return bad(`${what}.${k} must be at most ${RULE_CHARS} characters`);
  }
  if ("on" in r && r.on != null && typeof r.on !== "boolean") return bad(`${what}.on must be a boolean`);
  return null;
}
function sendersShape(list) {
  if (!Array.isArray(list)) return bad("senders must be a list of rules");
  if (list.length > SENDERS_MAX) return bad(`senders must be at most ${SENDERS_MAX} rules`);
  for (let i = 0; i < list.length; i++) {
    const b = ruleShape(list[i], `senders[${i}]`);
    if (b) return b;
  }
  return null;
}

// What locate is told of an agent process, which any client can send: each goes to a script as
// one argument, or is compared with what one prints. So no text has a control character, and a
// path is absolute (none can be taken for an option).
export const isText = (x) => isStr(x) && x.length <= TEXT_MAX && !/\p{Cc}/u.test(x);
const isPath = (x) => isText(x) && x.startsWith("/");
function agentProcess(req) {
  const text = `of at most ${TEXT_MAX} characters, with no control character`;
  if (req.harness != null && !HARNESSES.includes(req.harness)) return bad(`harness must be null or one of ${HARNESSES.join(", ")}`);
  if (req.pid != null && !(isInt(req.pid) && req.pid >= 1 && req.pid <= PID_MAX)) return bad(`pid must be an integer 1..${PID_MAX} or null`);
  if (req.folders != null && !(Array.isArray(req.folders) && req.folders.length <= FOLDERS_MAX && req.folders.every(isPath))) return bad(`folders must be at most ${FOLDERS_MAX} absolute paths, each ${text}`);
  if (req.argv != null && !(Array.isArray(req.argv) && req.argv.length <= ARGS_MAX && req.argv.every(isText))) return bad(`argv must be at most ${ARGS_MAX} strings, each ${text}`);
  for (const k of ["title", "current"]) if (req[k] != null && !isText(req[k])) return bad(`${k} must be a string ${text}`);
  if (req.labels != null && typeof req.labels !== "boolean") return bad("labels must be a boolean or null");
  for (const k of ["shown", "left"]) if (req[k] != null && !isPath(req[k])) return bad(`${k} must be an absolute path ${text}`);
  return null;
}

// A search's version and words, as the search op and a subscription's search have them.
function searchWords(x) {
  if ("sv" in x && x.sv != null && x.sv !== SEARCH_V) return { code: "bad_version", message: `this server's search is sv ${SEARCH_V}` };
  if (!isStr(x.q) || !x.q) return bad("q must be a non-empty string");
  return utf8Length(x.q) > MAX_Q ? bad(`q must be at most ${MAX_Q} bytes`) : null;
}
// subscribe's search: { q, sv? }. A key it does not have is refused in both versions.
function searchShape(x) {
  if (typeof x !== "object" || Array.isArray(x)) return bad("search must be an object or null");
  for (const k of Object.keys(x)) if (k !== "q" && k !== "sv") return bad(`search has no key ${JSON.stringify(k).slice(0, 80)}`);
  return searchWords(x);
}

// The fields each op takes, beside id, v, op and deadline_ms. Version 2 refuses any other.
const ADDR = ["file", "harness", "db", "oid"];
export const FIELDS = {
  hello: ["hash", "versions", "client", "stats", "answers"],
  open: [...ADDR, "wait_ms", "senders"],
  turns: [...ADDR, "since", "next", "max", "wait_ms", "from", "limit", "summary", "after", "before", "fill", "senders"],
  turn: [...ADDR, "n", "at", "tv", "max", "turn_id"],
  detail: [...ADDR, "call", "tail", "rev", "next", "from", "max"],
  calls: [...ADDR, "ids", "tail"],
  follow: [...ADDR, "cursor", "wait_ms", "page"],
  cancel: ["target"],
  search: [...ADDR, "q", "stream", "seq", "after", "since", "limit", "sv", "senders", "wait_ms"],
  "senders.check": [...ADDR, "rule", "from", "max", "wait_ms"],
  ledger: [...ADDR, "lv", "filter", "next", "limit", "max", "going", "wait_ms"],
  image: [...ADDR, "u", "i", "at", "max"],
  thinking: [...ADDR, "ts", "prompt_head", "n"],
  steps: [...ADDR, "agent"],
  export: [...ADDR, "reasoning", "next", "export", "part", "at", "max"],
  pins: [...ADDR, "on"],
  "pins.save": [...ADDR, "on", "version", "pins"],
  locate: ["harness", "pid", "folders", "argv", "title", "current", "shown", "left", "labels"],
  agents: [...ADDR, "run", "limit", "age"],
  subscribe: [...ADDR, "cursor", "credits", "search"],
  unsubscribe: ["sub"],
  ack: ["upto"],
};
const COMMON = ["id", "v", "op", "deadline_ms"];
function unknownField(req) {
  for (const k of Object.keys(req)) if (!COMMON.includes(k) && !FIELDS[req.op].includes(k) && !((k === "agent" || k === "run") && (AGENT_READS.includes(req.op) || req.op === "subscribe"))) return bad(`unknown field ${JSON.stringify(k).slice(0, 80)}`);
  return null;
}
function deadline(req) {
  if (!("deadline_ms" in req) || req.deadline_ms == null) return null;
  return isInt(req.deadline_ms) && req.deadline_ms >= 1 && req.deadline_ms <= DEADLINE_MAX ? null : bad(`deadline_ms must be an integer 1..${DEADLINE_MAX}`);
}

// The version a hello's list picks: the highest the server also speaks, or null.
export function pickVersion(versions) {
  let best = null;
  for (const v of versions) if (VERSIONS.includes(v) && (best == null || v > best)) best = v;
  return best;
}
const hasList = (req) => req.op === "hello" && "versions" in req && req.versions != null;
// The version a request is in, which its reply carries: a hello's pick from its `versions`
// list, else its v; V for one that names no version the server speaks.
export function versionOf(req) {
  if (!req || typeof req !== "object") return V;
  if (hasList(req)) return (Array.isArray(req.versions) ? pickVersion(req.versions) : null) ?? V;
  return VERSIONS.includes(req.v) ? req.v : V;
}
const badVersion = () => ({ code: "bad_version", message: `this server speaks versions ${VERSIONS.join(" and ")}`, versions: VERSIONS });
// The version check: hello may name every version the client speaks in `versions` (its v is
// then not read); any other request names one in v.
function version(req) {
  if (!hasList(req)) return VERSIONS.includes(req.v) ? null : badVersion();
  const list = req.versions;
  if (!Array.isArray(list) || !list.length || list.length > MAX_VERSIONS || !list.every(isInt)) return bad(`versions must be a list of 1 to ${MAX_VERSIONS} integers`);
  return pickVersion(list) == null ? badVersion() : null;
}

// null when req is a well formed request, else { code, message } (bad_version with versions
// too). The id is checked first, so a reply can always carry it back (null when the request
// has none).
export function check(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return bad("a request is a JSON object");
  if (!isStr(req.id) && !(typeof req.id === "number" && Number.isFinite(req.id))) return bad("id must be a string or a number");
  if (isStr(req.id) && utf8Length(req.id) > MAX_ID) return bad(`id must be at most ${MAX_ID} bytes`);
  const ver = version(req);
  if (ver) return ver;
  if (!OPS.includes(req.op)) return { code: "unknown_op", message: isStr(req.op) ? `unknown op ${JSON.stringify(req.op).slice(0, 80)}` : "op must be a string" };
  const strict = versionOf(req) >= 2;
  const extra = (strict && unknownField(req)) || deadline(req);
  if (extra) return extra;
  if (req.op === "hello") {
    if ("client" in req && req.client != null && !isStr(req.client)) return bad("client must be a string");
    if (req.stats != null && typeof req.stats !== "boolean") return bad("stats must be a boolean");
    if (req.answers != null && typeof req.answers !== "boolean") return bad("answers must be a boolean");
    return "hash" in req && req.hash != null && !isStr(req.hash) ? bad("hash must be a string") : null;
  }
  if (req.op === "cancel") return isId(req.target) ? null : bad("target must be a request's id");
  if (req.op === "locate") return agentProcess(req);
  const a = address(req) ?? (AGENT_READS.includes(req.op) ? agentName(req) : null);
  if (a) return a;
  switch (req.op) {
    case "open": return ("senders" in req && req.senders != null ? sendersShape(req.senders) : null) ?? waitMs(req);
    case "senders.check": {
      const r = ruleShape(req.rule, "rule");
      if (r) return r;
      if ("from" in req && req.from != null && !(isInt(req.from) && req.from >= 1)) return bad("from must be an integer >= 1");
      if ("max" in req && req.max != null && !(isInt(req.max) && req.max >= 1 && req.max <= CHECK_MAX)) return bad(`max must be an integer 1..${CHECK_MAX}`);
      return waitMs(req);
    }
    case "turns": {
      if (req.since != null && !isCursor(req.since)) return bad("since must be a cursor or null");
      if (req.next != null && !isStr(req.next)) return bad("next must be a string or null");
      if ("max" in req && req.max != null && !(isInt(req.max) && req.max >= MAX_MIN && req.max <= CAP)) return bad(`max must be an integer ${MAX_MIN}..${CAP}`);
      if (req.from != null && req.from !== "end") return bad('from must be "end" or null');
      if (req.from === "end" && req.since != null) return bad('since does not go with from: "end"');
      if (req.limit != null && !(isInt(req.limit) && req.limit >= 1 && req.limit <= LIMIT_MAX)) return bad(`limit must be an integer 1..${LIMIT_MAX}`);
      if (req.limit != null && req.from !== "end") return bad('limit goes with from: "end"');
      if (req.summary != null && typeof req.summary !== "boolean") return bad("summary must be a boolean");
      if (req.after != null && !(isInt(req.after) && req.after >= 0)) return bad("after must be an integer >= 0");
      if (req.after != null && (req.from !== "end" || req.next != null)) return bad('after goes with from: "end" and no next');
      if (req.before != null && !(isInt(req.before) && req.before >= 2)) return bad("before must be an integer >= 2");
      if (req.before != null && (req.from !== "end" || req.next != null || req.after != null)) return bad('before goes with from: "end" and no next or after');
      if (req.fill != null && !(isInt(req.fill) && req.fill >= MAX_MIN && req.fill <= CAP)) return bad(`fill must be an integer ${MAX_MIN}..${CAP}`);
      if (req.fill != null && req.from !== "end") return bad('fill goes with from: "end"');
      if (req.senders != null) {
        if (req.from !== "end") return bad('senders goes with from: "end"');
        const b = sendersShape(req.senders);
        if (b) return b;
      }
      return waitMs(req);
    }
    case "turn":
      if ("turn_id" in req && req.turn_id != null && !(isStr(req.turn_id) && req.turn_id)) return bad("turn_id must be a turn's id");
      // With an id the number is not read, so a client that has none leaves it out.
      if (req.turn_id == null && (!isInt(req.n) || req.n < 1)) return bad("n must be an integer >= 1");
      if ("at" in req && req.at != null && !(isInt(req.at) && req.at >= 0)) return bad("at must be an integer >= 0");
      if ("tv" in req && req.tv != null && !(isInt(req.tv) && req.tv >= 0)) return bad("tv must be an integer >= 0");
      if (req.max != null && !(isInt(req.max) && req.max >= MAX_MIN && req.max <= CAP)) return bad(`max must be an integer ${MAX_MIN}..${CAP}`);
      return null;
    case "calls":
      if (!Array.isArray(req.ids) || !req.ids.length || !req.ids.every((x) => isStr(x) && x)) return bad("ids must be a list of call ids");
      if (req.ids.length > MAX_IDS) return bad(`at most ${MAX_IDS} ids`);
      return "tail" in req && req.tail != null && typeof req.tail !== "boolean" ? bad("tail must be a boolean") : null;
    case "detail": {
      if ("rev" in req && req.rev != null && !DETAIL_REVS.includes(req.rev)) return bad(`rev must be one of ${DETAIL_REVS.join(", ")}`);
      const paged = req.rev === 2;
      const call = strict || paged ? req.call : callOf(req);
      if (!isStr(call) || !call) return bad(strict || paged ? "call must name the call" : "call (or a string id) must name the call");
      if ("tail" in req && req.tail != null && typeof req.tail !== "boolean") return bad("tail must be a boolean");
      if (!paged) {
        // Version 2 drops no field in silence: the page fields mean nothing to revision 1.
        if (strict) for (const k of DETAIL_PAGE) if (k in req && req[k] != null) return bad(`${k} needs rev 2`);
        return null;
      }
      if (req.next != null && !isStr(req.next)) return bad("next must be a string or null");
      if (req.from != null && !DETAIL_FROM.includes(req.from)) return bad(`from must be one of ${DETAIL_FROM.join(", ")}`);
      if (req.next != null && req.from === "end") return bad("next and from end do not go together");
      if ("max" in req && req.max != null && !(isInt(req.max) && req.max >= MAX_MIN && req.max <= CAP)) return bad(`max must be an integer ${MAX_MIN}..${CAP}`);
      return null;
    }
    case "image":
      // u: the prompt's line (a turn's imgLine); i: which of its images; at: the byte to start at.
      if (!isStr(req.u) || !/^[0-9A-Za-z_-]{1,200}$/.test(req.u)) return bad("u must name the prompt's line");
      if (!isInt(req.i) || req.i < 0) return bad("i must be an integer >= 0");
      if ("at" in req && req.at != null && !(isInt(req.at) && req.at >= 0)) return bad("at must be an integer >= 0");
      if ("max" in req && req.max != null && !(isInt(req.max) && req.max >= IMAGE_PAGE_MIN && req.max <= IMAGE_PAGE_MAX)) return bad(`max must be an integer ${IMAGE_PAGE_MIN}..${IMAGE_PAGE_MAX}`);
      return null;
    case "thinking":
      // The turn is named by its start (ts, as a turn carries it), the start of its prompt and
      // its number from the session's first turn: whichever the client has, and one at least.
      if (!keepsThinking(req.harness)) return bad("this agent's thinking is not read");
      if (req.ts != null && !(isInt(req.ts) && req.ts >= 0)) return bad("ts must be an integer >= 0 or null");
      if (req.prompt_head != null && !(isStr(req.prompt_head) && req.prompt_head.length <= PROMPT_HEAD)) return bad(`prompt_head must be a string of at most ${PROMPT_HEAD} characters`);
      if (req.n != null && !(isInt(req.n) && req.n >= 1)) return bad("n must be an integer >= 1 or null");
      if (req.ts == null && req.prompt_head == null && req.n == null) return bad("one of ts, prompt_head and n is needed");
      return null;
    case "steps":
      if (!keepsSteps(req.harness)) return bad("this agent's subagents have no transcript to read");
      if (!isStr(req.agent) || !/^[0-9A-Za-z_-]{1,80}$/.test(req.agent)) return bad("agent must name the subagent");
      if (!subFile(req.file, req.harness, req.agent)) return bad("file must be a session's .jsonl");
      return null;
    case "export":
      // The export names its session "<db>#<oid>".
      if (req.harness === "opencode" && req.oid.includes("#")) return bad("oid must have no # in it");
      if (req.reasoning != null && typeof req.reasoning !== "boolean") return bad("reasoning must be a boolean");
      if (req.next != null && !isStr(req.next)) return bad("next must be a string or null");
      // A part is named with the export it is of: a step by its step_id, or a field by its name.
      if (req.part != null && !(isInt(req.part) && req.part >= 1) && !(isStr(req.part) && req.part)) return bad("part must be a step_id or a field's name");
      if (req.part != null && !isStr(req.export)) return bad("part needs export, as the page gave it");
      if (req.part != null && req.next != null) return bad("part and next do not go together");
      if (req.at != null && !(isInt(req.at) && req.at >= 0)) return bad("at must be an integer >= 0");
      if (req.part == null && (req.at != null || req.export != null)) return bad("at and export go with part");
      if (req.max != null && !(isInt(req.max) && req.max >= MAX_MIN && req.max <= CAP)) return bad(`max must be an integer ${MAX_MIN}..${CAP}`);
      return null;
    case "pins":
      return onName(req);
    case "pins.save":
      if (!isStr(req.version) || !req.version) return bad("version must be the version the pins were read at");
      return onName(req) ?? pinsShape(req.pins);
    case "agents":
      if (!AGENTS_OF.includes(req.harness)) return bad("this agent's subagents have no transcript to read");
      if (req.harness !== "opencode" && !req.file.endsWith(".jsonl")) return bad("file must be a session's .jsonl");
      if (req.run != null && !(isStr(req.run) && AGENT_ID.test(req.run))) return bad("run must name a workflow run");
      if (req.run != null && !keepsSteps(req.harness)) return bad("this agent has no workflow runs");
      if (req.age != null && !(isInt(req.age) && req.age >= 0)) return bad("age must be an integer >= 0");
      return req.limit != null && !(isInt(req.limit) && req.limit >= 1 && req.limit <= AGENTS_MAX) ? bad(`limit must be an integer 1..${AGENTS_MAX}`) : null;
    case "follow":
      if (!isCursor(req.cursor)) return bad("cursor must be a cursor");
      if (req.page != null && !(isInt(req.page) && req.page >= MAX_MIN && req.page <= CAP - PAGE_ROOM)) return bad(`page must be an integer ${MAX_MIN}..${CAP - PAGE_ROOM}`);
      return waitMs(req, true);
    case "search": {
      const words = searchWords(req);
      if (words) return words;
      if (!isStr(req.stream) || !req.stream || utf8Length(req.stream) > MAX_ID) return bad(`stream must be a non-empty string of at most ${MAX_ID} bytes`);
      if (!isInt(req.seq) || req.seq < 0) return bad("seq must be an integer >= 0");
      if ("after" in req && req.after != null && !(isInt(req.after) && req.after >= 0)) return bad("after must be an integer >= 0");
      if ("since" in req && req.since != null && !isCursor(req.since)) return bad("since must be a cursor or null");
      if ("limit" in req && req.limit != null && !(isInt(req.limit) && req.limit >= 1 && req.limit <= SEARCH_PAGE_MAX)) return bad(`limit must be an integer 1..${SEARCH_PAGE_MAX}`);
      return ("senders" in req && req.senders != null ? sendersShape(req.senders) : null) ?? waitMs(req);
    }
    case "ledger": {
      if ("lv" in req && req.lv != null && req.lv !== LEDGER_V) return { code: "bad_version", message: `this server's ledger is lv ${LEDGER_V}` };
      const f = req.filter;
      if (f != null) {
        if (typeof f !== "object" || Array.isArray(f)) return bad("filter must be an object or null");
        for (const k of Object.keys(f)) {
          if (!LEDGER_FILTERS.includes(k)) return bad(`filter has no key ${JSON.stringify(k).slice(0, 80)}`);
          if (typeof f[k] !== "boolean") return bad(`filter.${k} must be a boolean`);
        }
        if (f.failed && f.user) return bad("filter takes failed or user, not both");
      }
      if (req.next != null && !isStr(req.next)) return bad("next must be a string or null");
      if ("limit" in req && req.limit != null && !(isInt(req.limit) && req.limit >= 1 && req.limit <= LEDGER_PAGE_MAX)) return bad(`limit must be an integer 1..${LEDGER_PAGE_MAX}`);
      if ("max" in req && req.max != null && !(isInt(req.max) && req.max >= MAX_MIN && req.max <= CAP)) return bad(`max must be an integer ${MAX_MIN}..${CAP}`);
      if ("going" in req && req.going != null && typeof req.going !== "boolean") return bad("going must be a boolean");
      return waitMs(req);
    }
  }
  return null;
}

// The ledger's next-page token: the server's run, the session's version when the page was
// made, and where the next page ends, as a count of the listed rows before it (older than
// every row sent so far), or "e" for the list's end (a build not done yet: ask again).
export const ledgerToken = (gen, version, end) => `${gen}.${version}.${end == null ? "e" : end}`;
export function parseLedgerToken(tok) {
  if (!isStr(tok)) return null;
  const i = tok.lastIndexOf(".");
  const s = i > 0 ? parseSeq(tok.slice(0, i)) : null;
  const tail = tok.slice(i + 1);
  if (!s) return null;
  if (tail === "e") return { ...s, end: null };
  const end = Number(tail);
  if (!isInt(end) || end < 1 || tail !== String(end)) return null;
  return { ...s, end };
}

// A ledger row on the wire, plain JSON: every field core/ledger.js gave the row but the turn
// it was made from (turn) and a heading's own step rows (steps), which a client gets as rows
// of their own. Each row carries n, its turn's number. docs/protocol.md lists the fields.
export function wireRow(r) {
  const out = {};
  for (const k of Object.keys(r)) if (k !== "turn" && k !== "steps" && r[k] !== undefined) out[k] = r[k];
  if (out.n == null && r.turn && isInt(r.turn.n)) out.n = r.turn.n;
  return out;
}
// The session's totals on the wire: every field but heads, the headings themselves.
export function wireTotals(t) {
  const out = {};
  for (const k of Object.keys(t)) if (k !== "heads") out[k] = t[k];
  return out;
}

// What hello answers for each op: its revision, which rises when the op gains a field, and the
// bounds of its fields. ws: the WebSocket's three ops too, which a line does not have.
export function capabilities(ws = false) {
  const caps = {
    hello: { rev: 3, max_versions: MAX_VERSIONS },
    open: { rev: 2, wait_max: WAIT_MAX, wait_default: WAIT_DEFAULT, senders_max: SENDERS_MAX, rule_chars: RULE_CHARS },
    turns: { rev: 6, wait_max: WAIT_MAX, wait_default: WAIT_DEFAULT, max_min: MAX_MIN, max_max: CAP, limit_max: LIMIT_MAX, limit_default: LIMIT_DEFAULT, senders_max: SENDERS_MAX, rule_chars: RULE_CHARS },
    turn: { rev: 3, max_min: MAX_MIN, max_max: CAP },
    detail: { rev: 2, max_min: MAX_MIN, max_max: CAP },
    calls: { rev: 1, max_ids: MAX_IDS },
    follow: { rev: 2, wait_max: WAIT_MAX, page_min: MAX_MIN, page_max: CAP - PAGE_ROOM },
    cancel: { rev: 1 },
    search: { rev: 3, sv: SEARCH_V, max_q: MAX_Q, limit_default: SEARCH_PAGE, limit_max: SEARCH_PAGE_MAX, senders_max: SENDERS_MAX, rule_chars: RULE_CHARS, wait_max: WAIT_MAX, wait_default: WAIT_DEFAULT },
    "senders.check": { rev: 1, max_max: CHECK_MAX, rule_chars: RULE_CHARS, wait_max: WAIT_MAX, wait_default: WAIT_DEFAULT },
    ledger: { rev: 1, lv: LEDGER_V, limit_default: LEDGER_PAGE, limit_max: LEDGER_PAGE_MAX, max_min: MAX_MIN, max_max: CAP, wait_max: WAIT_MAX, wait_default: WAIT_DEFAULT },
    image: { rev: 1, max_min: IMAGE_PAGE_MIN, max_max: IMAGE_PAGE_MAX },
    thinking: { rev: 1, prompt_chars: PROMPT_HEAD },
    steps: { rev: 1, steps_max: STEPS_MAX },
    export: { rev: 1, atif: ATIF, max_min: MAX_MIN, max_max: CAP },
    pins: { rev: 1, limit: PIN_LIMIT },
    "pins.save": { rev: 1, limit: PIN_LIMIT, max_bytes: PINS_BYTES },
    locate: { rev: 1, folders_max: FOLDERS_MAX, args_max: ARGS_MAX, text_max: TEXT_MAX, choices_max: CHOICES_MAX },
    agents: { rev: 4, harnesses: AGENTS_OF, limit_default: AGENTS_DEFAULT, limit_max: AGENTS_MAX, reads: AGENT_READS },
  };
  if (ws) caps.agents.reads = [...AGENT_READS, "subscribe"];
  if (ws) Object.assign(caps, { subscribe: { rev: 2, credits_default: CREDITS, credits_max: CREDITS_MAX, sv: SEARCH_V, max_q: MAX_Q }, unsubscribe: { rev: 1 }, ack: { rev: 1 } });
  return caps;
}

// What a hello reply says the server can do, by op name, for a client: its capabilities, or
// for a server from before them its ops list, each as revision 1.
export function capsOf(hello) {
  const caps = hello?.capabilities;
  if (caps && typeof caps === "object" && !Array.isArray(caps)) return caps;
  const out = {};
  for (const op of Array.isArray(hello?.ops) ? hello.ops : []) if (typeof op === "string") out[op] = { rev: 1 };
  return out;
}

// The WebSocket's own ops (server/ws.js), on top of OPS: subscribe { file, harness, cursor,
// credits? } answers { sub } and from then on pushes the session's changes, { v, push: seq, sub,
// kind, since, ok } (v the subscribe's) with kind appended or updated (ok: what turns { since } would answer),
// replaced, new (ok.fresh: transcripts new in the folder) or ended (the file is gone); at most
// `credits` pushes go out that the client has not acknowledged with ack { upto: seq }, which
// has no reply; unsubscribe { sub } ends one. With search: { q } the pushes are that search's
// (kind matches, server/searchpush.js) in place of the session's turns. The first message on a connection is hello with
// the token (bad_token otherwise).
export const WS_OPS = ["subscribe", "unsubscribe", "ack"];
export const CREDITS = 4;
export const CREDITS_MAX = 6;
export function checkWs(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return bad("a request is a JSON object");
  if (!VERSIONS.includes(req.v)) return badVersion();
  const extra = (req.v >= 2 && unknownField(req)) || deadline(req);
  if (extra) return extra;
  if (req.op === "ack") return isInt(req.upto) && req.upto >= 0 ? null : bad("upto must be an integer >= 0");
  if (!isStr(req.id) && !(typeof req.id === "number" && Number.isFinite(req.id))) return bad("id must be a string or a number");
  if (req.op === "unsubscribe") return isInt(req.sub) ? null : bad("sub must be an integer");
  const a = address(req) ?? agentName(req);
  if (a) return a;
  if (req.cursor != null && !isCursor(req.cursor)) return bad("cursor must be a cursor or null");
  if ("credits" in req && req.credits != null && !(isInt(req.credits) && req.credits >= 1 && req.credits <= CREDITS_MAX)) return bad(`credits must be an integer 1..${CREDITS_MAX}`);
  return req.search != null ? searchShape(req.search) : null;
}

// detail names its call in `id`, the request's own id: so detail's call id travels as `call`
// when a client builds it with rpcReq, and as `id` only in a hand-written request. See callOf.
export const callOf = (req) => (isStr(req.call) ? req.call : req.id);

// The id a reply carries: the request's, or null for none or one over MAX_ID.
export const idOf = (req) => (req && typeof req === "object" && ((isStr(req.id) && utf8Length(req.id) <= MAX_ID) || (typeof req.id === "number" && Number.isFinite(req.id))) ? req.id : null);
// v: the request's version (versionOf); more: an error's own fields (bad_version's versions).
export const reply = (id, ok, v = V) => ({ id: id ?? null, v, ok });
export const failure = (id, code, message, v = V, more = null) => ({ id: id ?? null, v, error: { code, message: String(message ?? ""), retry: RETRY[code] ?? "no", ...more } });

// UTF-8 bytes of a string, by hand (no TextEncoder in Herdr): a lone surrogate counts 3, as
// U+FFFD would.
export function utf8Length(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length && str.charCodeAt(i + 1) >= 0xdc00 && str.charCodeAt(i + 1) <= 0xdfff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// The cursor's seq and the next-page token. A gen holds no dot (base36 and a hyphen).
export const seqOf = (gen, version) => `${gen}.${version}`;
export function parseSeq(seq) {
  if (!isStr(seq)) return null;
  const i = seq.lastIndexOf(".");
  const version = Number(seq.slice(i + 1));
  if (i <= 0 || !isInt(version) || version < 0 || seq.slice(i + 1) !== String(version)) return null;
  return { gen: seq.slice(0, i), version };
}
export const cursorOf = (s, gen) => ({ head: s.head ?? null, offset: s.offset ?? 0, seq: seqOf(gen, s.version ?? 0) });
export const nextToken = (gen, version, n) => `${gen}.${version}.${n}`;
export function parseNext(tok) {
  if (!isStr(tok)) return null;
  const i = tok.lastIndexOf(".");
  const n = Number(tok.slice(i + 1));
  const s = i > 0 ? parseSeq(tok.slice(0, i)) : null;
  if (!s || !isInt(n) || n < 1 || tok.slice(i + 1) !== String(n)) return null;
  return { ...s, n };
}

// The wire form. JSON.stringify loses parts of a turn and a session, so these are encoded, and
// nothing else:
//   a Map            { $map: [[k, v], ...] }
//   a Set            { $set: [...] }
//   a Float32Array   { $f32: [...] }     (the loading chart's buckets, core/burn.js)
//   an array with own keys that are not indexes (turn.after.marked, after.note,
//                    latestParts.marked)   { $arr: [...], $p: { key: value } }
//   turn.finals      { $steps: [i, ...] }: the same objects as turn.steps[i], rebuilt as
//                    references (a final no longer in steps travels whole in its place)
//   NaN, Infinity    { $num: "NaN" | "Infinity" | "-Infinity" }
//   undefined        dropped from an object (as JSON does); in an array { $u: 1 }
//   one of the session's turns inside its header (s.guess.turn)   { $turn: n }, given back
//                    as that turn by fromWire(x, turns)
// A plain object key that starts with "$" gets one more "$" in front, taken off again by
// fromWire, so a marker key never meets one from a transcript.
const MARKS = new Set(["$map", "$set", "$f32", "$arr", "$steps", "$num", "$u", "$turn"]);

function wireNum(x) {
  if (Number.isFinite(x)) return x;
  return { $num: Number.isNaN(x) ? "NaN" : x > 0 ? "Infinity" : "-Infinity" };
}
function ownExtra(a) {
  const keys = [];
  for (const k of Object.keys(a)) if (!(String(k >>> 0) === k && k >>> 0 !== 4294967295)) keys.push(k);
  return keys;
}
function wireObject(x, refs) {
  const out = {};
  for (const k of Object.keys(x)) {
    const v = x[k];
    if (v === undefined) continue;
    const key = k.startsWith("$") ? `$${k}` : k;
    if (k === "finals" && Array.isArray(v) && Array.isArray(x.steps)) {
      out[key] = { $steps: v.map((f) => { const i = x.steps.indexOf(f); return i >= 0 ? i : toWire(f, refs); }) };
    } else out[key] = toWire(v, refs);
  }
  return out;
}
// refs: a Map of objects to send as { $turn: n } (wireSession's turns).
export function toWire(x, refs = null) {
  if (typeof x === "number") return wireNum(x);
  if (x === null || typeof x !== "object") return typeof x === "function" ? undefined : x;
  if (refs instanceof Map && refs.has(x)) return { $turn: refs.get(x) };
  if (Array.isArray(x)) {
    const list = x.map((v) => (v === undefined ? { $u: 1 } : toWire(v, refs)));
    const extra = ownExtra(x);
    if (!extra.length) return list;
    const p = {};
    for (const k of extra) if (x[k] !== undefined) p[k.startsWith("$") ? `$${k}` : k] = toWire(x[k], refs);
    return { $arr: list, $p: p };
  }
  // undefined inside a Map or a Set goes as { $u: 1 }, as in an array.
  const item = (v) => (v === undefined ? { $u: 1 } : toWire(v, refs));
  if (x instanceof Map) return { $map: [...x].map(([k, v]) => [item(k), item(v)]) };
  if (x instanceof Set) return { $set: [...x].map(item) };
  if (typeof Float32Array !== "undefined" && x instanceof Float32Array) return { $f32: Array.from(x, wireNum) };
  return wireObject(x, refs);
}

function markOf(x) {
  const keys = Object.keys(x);
  if (keys.length === 1 && MARKS.has(keys[0])) return keys[0];
  if (keys.length === 2 && "$arr" in x && "$p" in x) return "$arr";
  return null;
}
// turns: the session's turns, for a header's { $turn: n } (kept as it is without them).
export function fromWire(x, turns = null) {
  const W = (y) => fromWire(y, turns);
  if (x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map(W);
  switch (markOf(x)) {
    case "$map": return new Map(x.$map.map(([k, v]) => [W(k), W(v)]));
    case "$set": return new Set(x.$set.map(W));
    case "$f32": return Float32Array.from(x.$f32.map(W));
    case "$num": return Number(x.$num);
    case "$u": return undefined;
    case "$turn": return turns ? turns[x.$turn - 1] : x;
    case "$arr": {
      const a = x.$arr.map(W);
      for (const k of Object.keys(x.$p)) a[k.startsWith("$$") ? k.slice(1) : k] = W(x.$p[k]);
      return a;
    }
    case "$steps": return x; // only inside an object with steps: rebuilt there
  }
  const out = {};
  for (const k of Object.keys(x)) {
    const key = k.startsWith("$$") ? k.slice(1) : k;
    const v = x[k];
    if (key === "finals" && v && typeof v === "object" && markOf(v) === "$steps") continue;
    out[key] = W(v);
  }
  if (x.finals && typeof x.finals === "object" && markOf(x.finals) === "$steps") {
    const steps = Array.isArray(out.steps) ? out.steps : [];
    out.finals = x.finals.$steps.map((i) => (typeof i === "number" ? steps[i] : W(i)));
  }
  return out;
}

// The session header: every own key of s but DROP, in wire form, plus openN, the numbers of
// the open turns. A turn of s inside it goes as { $turn: n }: decode it with
// fromWire(header, turns) once the turns are in.
export function wireSession(s) {
  const h = {};
  for (const k of Object.keys(s)) if (!DROP.includes(k)) h[k] = s[k];
  const refs = new Map((s.turns ?? []).map((t) => [t, t?.n]));
  const out = toWire(h, refs);
  out.openN = (s.open ?? []).map((t) => t?.n).filter((n) => isInt(n));
  return out;
}
