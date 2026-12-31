// agent-threads: the jq programs the scripts run, in JavaScript, for a machine with Node and no
// jq. core/lines.sh picks it (jqp, nojq) when jq is not there, or THREADS_NOJQ=1 is set (the
// tests): `node server/nojq.js <program> [jq's arguments]` reads what jq would read on stdin and
// prints what it would print. Of jq's arguments only --arg and --argjson are read; the jq text
// and the other flags are left for jq. Each program follows its jq source line by line, with
// jq's rules: a string's length and slices count characters, `a // b` takes b when a is null,
// false, absent or an error, `$` also matches before a last newline, `\s` is jq's whitespace,
// and a field read of something that is not an object or null is an error, which ends that
// input's output, goes to stderr and makes the exit code 5, as jq's does.
// The programs: extract, extract-codex, extract-pi, extract-cursor, extract-agy (core/*.jq),
// calls-claude, calls-codex, calls-pi, calls-agy (core/calls.sh), raw (jq -R .), an (the Codex
// agent name line), toolschema-claude and toolschema-codex (core/toolschema.sh), and locate.sh's session-ids, codex-meta, claude-bg, pi-name, pi-first and
// cursor-title. test/nojq.test.js runs each against jq on the same input.
// Plain CommonJS for Node 18 or later, the version core/lines.sh asks for.
const fs = require("node:fs");
const codexLines = require("./codexlines.js");

class JqError extends Error {}
const NONE = Symbol("none");
const UNREAD = Symbol("unread");
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
function type(x) {
  if (x === null || x === undefined) return "null";
  if (Array.isArray(x)) return "array";
  return typeof x;
}
const truthy = (x) => x !== null && x !== undefined && x !== false && x !== NONE;
const has = (o, k) => Object.hasOwn(o, k);
// .k: null on null, the field (or null) on an object, an error on anything else.
function get(x, ...ks) {
  let v = x;
  for (const k of ks) {
    if (v === null || v === undefined) v = null;
    else if (typeof k === "number") {
      if (!Array.isArray(v)) throw new JqError(`Cannot index ${type(v)} with number`);
      const i = k < 0 ? v.length + k : k;
      v = i >= 0 && i < v.length ? v[i] : null;
    } else if (isObj(v)) v = has(v, k) ? v[k] : null;
    else throw new JqError(`Cannot index ${type(v)} with "${k}"`);
  }
  return v === undefined ? null : v;
}
// f()?: NONE in place of an error.
function opt(f) {
  try { return f(); } catch (e) { if (e instanceof JqError) return NONE; throw e; }
}
// a // b // ...: the first that is truthy, else the last as it is. As in jq 1.7, an error on
// the left is not an absent value: it ends the input's output (a?, opt, is one that is).
function alt(...fs) {
  for (let i = 0; i < fs.length - 1; i++) {
    const v = fs[i]();
    if (truthy(v)) return v;
  }
  return fs[fs.length - 1]();
}
// .[]?: an array's items, an object's values, else nothing.
function each(x) {
  if (Array.isArray(x)) return x;
  if (isObj(x)) return Object.values(x);
  return [];
}
const SURR = /[\uD800-\uDFFF]/;
function len(x) {
  if (x === null || x === undefined) return 0;
  if (typeof x === "string") return SURR.test(x) ? Array.from(x).length : x.length;
  if (Array.isArray(x)) return x.length;
  if (isObj(x)) return Object.keys(x).length;
  if (typeof x === "number") return Math.abs(x);
  throw new JqError(`${type(x)} has no length`);
}
// .[a:b] on a string (by characters), an array or null.
function slice(x, a, b) {
  if (x === null || x === undefined) return null;
  if (typeof x === "string") {
    if (!SURR.test(x)) return x.slice(a, b);
    return Array.from(x).slice(a, b).join("");
  }
  if (Array.isArray(x)) return x.slice(a, b);
  throw new JqError(`Cannot index ${type(x)} with object`);
}
function tojson(x) { return JSON.stringify(x === undefined ? null : x); }
// n counts the values other than strings written into a text, which jq can write another way
// than JSON.stringify (extract.js writtenAsJq).
const written = { n: 0 };
function tostr(x) {
  if (typeof x === "string") return x;
  written.n++;
  return tojson(x);
}
// "\(x)": a string as it is, anything else as JSON.
const interp = tostr;
// split("\n"): jq gives no parts for an empty string.
function split(s, by) {
  if (typeof s !== "string") throw new JqError(`split input must be a string`);
  return s === "" ? [] : s.split(by);
}
function join(a, by) {
  if (!Array.isArray(a)) throw new JqError(`Cannot iterate over ${type(a)}`);
  return a.map((x) => {
    if (x === null || x === undefined) return "";
    if (typeof x === "string") return x;
    if (typeof x === "number" || typeof x === "boolean") { written.n++; return String(x); }
    throw new JqError(`Cannot join with ${type(x)}`);
  }).join(by);
}
const str = (x, what) => { if (typeof x !== "string") throw new JqError(`${type(x)} cannot be ${what}`); return x; };
const startswith = (s, p) => str(s, "checked for a prefix").startsWith(p);
const lower = (s) => str(s, "lowercased").replace(/[A-Z]/g, (c) => c.toLowerCase());
const upper = (s) => str(s, "uppercased").replace(/[a-z]/g, (c) => c.toUpperCase());

// jq's \s (Oniguruma's whitespace, which has U+0085 and not U+FEFF) and \S.
const WS = "[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const NWS = "[^\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
// jq's $: the end, or before a last newline.
const END = "(?=\\n?$)";
const re = (src, flags = "") => new RegExp(src.replace(/\\s/g, WS).replace(/\\S/g, NWS), `u${flags}`);
const test = (s, r) => r.test(str(s, "matched"));
const gsub = (s, r, to) => str(s, "matched").replace(r, to);
const sub = gsub;
function capture(s, r) {
  const m = r.exec(str(s, "matched"));
  if (!m) return NONE;
  const g = {};
  for (const [k, v] of Object.entries(m.groups ?? {})) g[k] = v === undefined ? null : v;
  return g;
}
const WS_RUN = re("\\s+", "g");
const LEAD = /^ /u;

function cap(x) {
  if (len(x) > 200000) return `${slice(x, 0, 200000)}\n\n… (cut at 200 KB)`;
  return x;
}
// jq's ordering against 0, for `(.x // 0) > 0`: null and booleans before numbers, strings,
// arrays and objects after.
function gt0(x) {
  if (typeof x === "number") return x > 0;
  return typeof x === "string" || Array.isArray(x) || isObj(x);
}
function tonumber(x) {
  if (typeof x === "number") return x;
  if (typeof x === "string" && /^\s*-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(x)) return Number(x);
  throw new JqError(`Cannot parse ${tojson(x)} as a number`);
}
function fromjson(s) {
  if (typeof s !== "string") throw new JqError(`${type(s)} cannot be parsed as JSON`);
  try { return JSON.parse(s); } catch { throw new JqError("cannot be parsed as JSON"); }
}
// (fromjson? // .)
const parseOr = (s) => { const v = opt(() => fromjson(s)); return truthy(v) ? v : s; };
const eq = (a, b) => tojson(a) === tojson(b);
const inWant = (want, id) => want.some((w) => eq(w, id));

// ---- extract.jq (Claude Code) ----

const own = (o) => o === "human" || o === "peer" || o === "scheduled" || o === "sdk";
function textOf(x) {
  if (typeof x === "string") return x;
  if (Array.isArray(x)) return join(each(x).filter((b) => isObj(b) && b.type === "text").map((b) => get(b, "text")), "\n");
  return "";
}
function imgs(l, c) {
  if (!Array.isArray(c)) return {};
  const m = each(c).filter((b) => isObj(b) && b.type === "image").map((b) => alt(() => get(b, "source", "media_type"), () => ""));
  return m.length > 0 ? { img: m, u: get(l, "uuid"), ids: alt(() => get(l, "imagePasteIds"), () => null) } : {};
}
function tag(s, name) {
  const g = opt(() => capture(s, new RegExp(`<${name}>(?<v>[\\s\\S]*?)</${name}>`, "u")));
  return g === NONE || g.v === null ? "" : g.v;
}
function launch(l, c, emit) {
  const r = get(l, "toolUseResult");
  if (isObj(r) && typeof get(r, "agentId") === "string" && typeof get(r, "status") === "string" && r.status !== "teammate_spawned") {
    const ids = each(c).filter((b) => isObj(b) && b.type === "tool_result").map((b) => get(b, "tool_use_id"));
    const id = alt(() => (ids.length ? ids[0] : null), () => null);
    if (typeof id === "string") emit({ k: "r", id, a: slice(r.agentId, 0, 80), m: alt(() => get(r, "resolvedModel"), () => null), st: slice(r.status, 0, 40),
      ...(typeof r.totalDurationMs === "number" ? { ms: r.totalDurationMs } : {}), ...(typeof r.totalTokens === "number" ? { tok: r.totalTokens } : {}) });
  }
}
function brief(x) {
  let v;
  if (isObj(x)) {
    v = alt(...["command", "file_path", "path", "pattern", "url", "query", "description", "skill", "prompt"].map((k) => () => get(x, k)),
      () => { const s = Object.values(x).filter((y) => typeof y === "string"); return s.length ? s[0] : null; }, () => "");
  } else if (typeof x === "string") v = x;
  else v = "";
  return slice(sub(gsub(slice(tostr(v), 0, 400), WS_RUN, " "), LEAD, ""), 0, 120);
}
const WORDS = /\p{L}|\p{N}/u;
function firstLine(x) {
  if (typeof x !== "string") return null;
  const lines = split(x, "\n").map((s) => sub(sub(gsub(s, WS_RUN, " "), LEAD, ""), / $/u, "")).filter((s) => WORDS.test(s));
  const f = lines.length ? lines[0] : null;
  if (f === null) return null;
  return len(f) > 80 ? `${slice(f, 0, 79)}…` : f;
}
function results(l, c, emit) {
  const n = each(c).filter((b) => isObj(b) && b.type === "tool_result").length;
  for (const b of each(c)) {
    if (!(isObj(b) && b.type === "tool_result" && typeof get(b, "tool_use_id") === "string")) continue;
    let o = null;
    if (n === 1) {
      const ct = get(b, "content");
      let t = null;
      if (typeof ct === "string") t = ct;
      else if (Array.isArray(ct) && isObj(get(ct, 0)) && ct[0].type === "text") t = get(ct[0], "text");
      o = firstLine(t);
    }
    emit({ k: "x", id: b.tool_use_id, ts: get(l, "timestamp"), f: get(b, "is_error") === true, ...(o !== null ? { o } : {}) });
  }
}
const SIDE_TEXT = /(?:^|\n)agentId: [A-Za-z0-9_-]/u;
const SIDE_ID = /(?:^|\n)agentId: (?<a>[A-Za-z0-9_-]{1,80})(?![A-Za-z0-9_-])/gu;
function sideLaunch(c, emit, env) {
  if ((env.THREADS_SIDECHAIN ?? "") !== "1") return;
  for (const b of each(c)) {
    if (!(isObj(b) && b.type === "tool_result" && typeof get(b, "tool_use_id") === "string")) continue;
    const ct = get(b, "content");
    const texts = typeof ct === "string" ? [ct] : Array.isArray(ct) ? each(ct).filter((x) => isObj(x) && x.type === "text").map((x) => tostr(alt(() => get(x, "text"), () => ""))) : [];
    const hits = texts.filter((t) => test(t, SIDE_TEXT));
    const t = hits.length ? hits[hits.length - 1] : null;
    if (t === null) continue;
    const ms = [...t.matchAll(SIDE_ID)].map((m) => m.groups.a);
    const a = ms.length ? ms[ms.length - 1] : null;
    if (a === null) continue;
    emit({ k: "r", id: b.tool_use_id, a, m: null, st: null });
  }
}
function shortResults(l, emit) {
  const ts = get(l, "ts");
  const err = get(l, "err") === true;
  const ids = alt(() => get(l, "ids"), () => []);
  const o = firstLine(get(l, "o"));
  if (!Array.isArray(ids) && !isObj(ids)) throw new JqError(`Cannot iterate over ${type(ids)}`);
  const n = len(ids);
  for (const id of each(ids)) {
    if (typeof id !== "string") continue;
    emit({ k: "x", id, ts, f: n === 1 ? err : err ? null : false, ...(o !== null && n === 1 ? { o } : {}) });
  }
}
function numOrNull(s) { return alt(() => opt(() => tonumber(s)), () => null); }
function notice(t, emit) {
  const a = tag(t, "task-id");
  const st = tag(t, "status");
  const c = tag(t.split("<result>")[0], "tool-use-id");
  if (a !== "" && st !== "") emit({ k: "n", a: slice(a, 0, 80), st: slice(st, 0, 40), ms: numOrNull(tag(t, "duration_ms")), tok: numOrNull(tag(t, "subagent_tokens")), c: c === "" ? null : c });
}
const CMD_START = re("^\\s*<command-(name|message|args)>");
function userEvent(l, emit, env) {
  const c = get(l, "message", "content");
  const ts = () => get(l, "timestamp");
  if (get(l, "toolUseResult") !== null) { launch(l, c, emit); results(l, c, emit); return; }
  if (Array.isArray(c) && c.some((b) => isObj(b) && b.type === "tool_result")) {
    if ((env.THREADS_FORK ?? "") === "1" && c.some((b) => isObj(b) && b.type === "text")) emit({ k: "p", o: "human", ts: ts(), t: cap(textOf(c)) });
    sideLaunch(c, emit, env);
    results(l, c, emit);
    return;
  }
  if (get(l, "isCompactSummary") === true) return;
  if (get(l, "isMeta") === true && (env.THREADS_SKILL ?? "") !== "" && eq(get(l, "uuid"), env.THREADS_SKILL)) { emit({ k: "p", o: "human", ts: ts(), t: cap(textOf(c)) }); return; }
  const sent = get(l, "isMeta") === true ? alt(() => opt(() => get(l, "origin", "kind")), () => null) : null;
  if (sent === "coordinator" && (env.THREADS_SIDECHAIN ?? "") === "1") { emit({ k: "p", o: "peer", ts: ts(), t: cap(textOf(c)) }); return; }
  if (get(l, "isMeta") === true && sent !== "peer") {
    if (typeof get(l, "parentUuid") === "string") emit({ k: "b", pu: l.parentUuid, ...(get(l, "turnOrigin") === "scheduled" ? { o: "scheduled" } : {}) });
    if (get(l, "turnOrigin") === "scheduled") emit({ k: "w", o: "scheduled", ts: ts() });
    return;
  }
  const t = textOf(c);
  const kind = (d) => alt(() => get(l, "origin", "kind"), () => d);
  if (startswith(t, "[Request interrupted")) emit({ k: "i", ts: ts() });
  else if (test(t, CMD_START) && test(t, /<command-name>/u)) {
    emit({ k: "p", cmd: true, o: kind("human"), ts: ts(), u: get(l, "uuid"),
      t: cap([`/${tag(t, "command-name").replace(/^\//u, "")}`, tag(t, "command-args")].filter((x) => x !== "" && x !== "/").join(" ")) });
  } else if (test(t, CMD_START)) {
    if (type(get(l, "origin")) !== "object" && test(t, /^<command-message>/u)) return;
    const o = kind("human");
    const s = gsub(gsub(gsub(t, /<\/?command-(name|message|args)>/gu, " "), WS_RUN, " "), /^ | $/gu, "");
    if (len(s) === 0) return;
    emit({ k: "p", o, ts: ts(), t: own(o) ? cap(s) : null });
  } else if (startswith(t, "<task-notification>")) {
    notice(t, emit);
    const k = opt(() => get(l, "origin", "kind"));
    if (k === NONE) return;
    emit({ k: "p", o: typeof k === "string" ? k : "task-notification", ts: ts(), t: null });
  } else if (type(get(l, "origin")) === "object") {
    const o = kind("human");
    const name = get(l, "origin", "name");
    emit({ k: "p", o, ts: ts(), t: own(o) ? cap(t) : null, ...imgs(l, c), ...(o === "peer" && typeof name === "string" ? { n: slice(name, 0, 80) } : {}) });
  } else if (test(t, /^<(local-command-|bash-|command-message)/u)) return;
  else if (startswith(t, "Another Claude session")) emit({ k: "p", o: "peer", ts: ts(), t: cap(t) });
  else if (len(t) === 0 && Object.keys(imgs(l, c)).length === 0) return;
  else emit({ k: "p", o: "human", ts: ts(), t: cap(t), ...imgs(l, c) });
}
function queuedEvent(l, emit) {
  const a = get(l, "attachment");
  const o = alt(() => opt(() => get(a, "origin", "kind")), () => "human");
  const t = textOf(get(a, "prompt"));
  const img = { uuid: get(l, "uuid"), imagePasteIds: alt(() => get(a, "imagePasteIds"), () => null) };
  const mode = alt(() => get(a, "commandMode"), () => "prompt");
  const ts = () => alt(() => get(l, "timestamp"), () => get(a, "timestamp"));
  if (get(a, "isMeta") === true && o === "scheduled" && mode === "prompt") emit({ k: "w", o: "scheduled", ts: ts() });
  else if (startswith(t, "<task-notification>")) notice(t, emit);
  else if (!own(o) || mode !== "prompt") return;
  else if (get(a, "isMeta") === true && o !== "peer") return;
  else if (len(t) === 0 && Object.keys(imgs(img, get(a, "prompt"))).length === 0) return;
  else {
    const extra = o === "peer" && typeof get(a, "origin", "name") === "string" ? { n: slice(a.origin.name, 0, 80) } : {};
    emit({ k: "p", o, ts: ts(), t: cap(t), ...imgs(img, get(a, "prompt")), ...extra });
  }
}
function endsReply(l) {
  const r = get(l, "message", "stop_reason");
  return (r === "end_turn" || r === "stop_sequence" || r === "refusal") && each(opt(() => get(l, "message", "content"))).some((b) => isObj(b) && b.type === "text");
}
const TRIM = re("^\\s+|\\s+$", "g");
function assistantEvent(l, emit, named) {
  const ts = get(l, "timestamp");
  if (get(l, "message", "model") === "<synthetic>" || get(l, "isApiErrorMessage") === true) {
    emit({ k: "e", t: textOf(get(l, "message", "content")) });
    emit({ k: "s", ts });
    return;
  }
  const end = endsReply(l);
  const mid = get(l, "message", "id");
  const content = opt(() => get(l, "message", "content"));
  for (const b of each(content === NONE ? null : content)) {
    if (!isObj(b)) continue;
    if (b.type === "text") emit({ k: "t", t: cap(alt(() => get(b, "text"), () => "")), ts, ...(end ? { a: 1 } : {}), ...(typeof mid === "string" ? { id: mid } : {}) });
    else if ((named.reasoning ?? "") === "1" && (b.type === "thinking" || b.type === "reasoning" || b.type === "analysis" || b.type === "redacted_thinking")) {
      const r = b.type === "redacted_thinking" ? "" : gsub(tostr(alt(() => get(b, "text"), () => get(b, "thinking"), () => "")), TRIM, "");
      emit(len(r) > 0 ? { k: "h", t: cap(r), ts } : { k: "h", w: 1, ts });
    } else if (b.type === "tool_use") emit({ k: "u", n: get(b, "name"), id: get(b, "id"), ts, in: brief(get(b, "input")) });
  }
  const msg = get(l, "message");
  if (get(msg, "id") !== null && get(msg, "usage") !== null && eq(alt(() => get(l, "apiBlockIndex"), () => 0), 0)) {
    const u = get(msg, "usage");
    const n = (k) => alt(() => get(u, k), () => 0);
    emit({ k: "m", id: msg.id, m: get(msg, "model"), e: alt(() => get(l, "effort"), () => get(l, "perTurnEffort"), () => null), ts,
      u: { i: n("input_tokens"), o: n("output_tokens"), cr: n("cache_read_input_tokens"), cc: n("cache_creation_input_tokens") } });
  }
  if (end) emit({ k: "s", ts });
}
function extract(l, emit, named, env) {
  const ty = get(l, "type");
  if (get(l, "isSidechain") === true && (env.THREADS_SIDECHAIN ?? "") !== "1") return;
  if (ty === "_x") shortResults(l, emit);
  else if (ty === "user") userEvent(l, emit, env);
  else if (ty === "assistant") assistantEvent(l, emit, named);
  else if (ty === "system" && get(l, "subtype") === "turn_duration") emit({ k: "d", ms: get(l, "durationMs"), ts: get(l, "timestamp"), c: 1 });
  else if (ty === "system" && l.subtype === "stop_hook_summary") emit({ k: "s", ts: get(l, "timestamp") });
  else if (ty === "attachment") { const at = opt(() => get(l, "attachment", "type")); if (at !== NONE && at === "queued_command") queuedEvent(l, emit); }
  else if (ty === "system" && l.subtype === "compact_boundary") emit({ k: "c", ts: get(l, "timestamp") });
  else if (ty === "custom-title") emit({ k: "title", t: get(l, "customTitle") });
  else if (ty === "agent-name" && typeof get(l, "agentName") === "string" && len(l.agentName) > 0) emit({ k: "an", t: slice(l.agentName, 0, 80) });
}

// ---- extract-codex.jq ----

const TEXT_TYPE = re(`text${END}`);
function blocksText(x) {
  return join(each(x).filter((b) => isObj(b) && test(lower(get(b, "type")), TEXT_TYPE)).map((b) => alt(() => get(b, "text"), () => "")), "\n");
}
function mimeOfPath(p) {
  const s = lower(p);
  if (s.endsWith(".png")) return "image/png";
  if (s.endsWith(".jpg") || s.endsWith(".jpeg")) return "image/jpeg";
  if (s.endsWith(".gif")) return "image/gif";
  if (s.endsWith(".webp")) return "image/webp";
  return "";
}
function imageType(b) {
  if (b.type === "local_image") return [mimeOfPath(alt(() => get(b, "path"), () => ""))];
  if (b.type === "image") {
    const g = opt(() => capture(alt(() => get(b, "image_url"), () => ""), /^data:(?<m>[^;,]+)/u));
    const m = g === NONE ? NONE : g.m;
    return [truthy(m) ? m : ""];
  }
  return [];
}
function codexPrompt(l, p, emit) {
  const c = alt(() => get(p, "item", "content"), () => []);
  const t = blocksText(c);
  const m = each(c).filter(isObj).flatMap(imageType);
  if (len(t) === 0 && m.length === 0) return;
  const turn = get(p, "turn_id");
  emit({ k: "p", o: "human", ts: get(l, "timestamp"), t: cap(t),
    ...(m.length > 0 && get(l, "ordinal") !== null && turn !== null ? { img: m, u: `${interp(turn)}_${interp(l.ordinal)}` } : {}) });
}
const LC = re(`^-l?c${END}`);
function argv(x) {
  if (!Array.isArray(x)) return x;
  if (get(x, 2) !== null && test(tostr(get(x, 1)), LC)) return x[2];
  return join(x.map(tostr), " ");
}
const PATCH_FILES = /\*\*\* (?:Update|Add|Delete) File: ([^\n]+)/gu;
const CMD_ARG = re('cmd:\\s*"((?:[^"\\\\]|\\\\.)*)"');
function patchOrCmd(i) {
  const files = [...i.matchAll(PATCH_FILES)].map((m) => m[1]);
  const m = CMD_ARG.exec(i);
  const cmd = m ? parseOr(`"${m[1]}"`) : null;
  return { files, cmd };
}
const NONBLANK = re("\\S");
const firstNonBlank = (s) => { const a = split(tostr(s), "\n").filter((x) => test(x, NONBLANK)); return a.length ? a[0] : ""; };
function codexBrief(p) {
  let v;
  if (p.type === "function_call") {
    const a = parseOr(alt(() => get(p, "arguments"), () => ""));
    v = isObj(a)
      ? alt(() => get(a, "cmd"), () => { const c = get(a, "command"); return c === null ? null : argv(c); }, ...["title", "path", "file_path", "query", "url", "message"].map((k) => () => get(a, k)), () => "")
      : a;
  } else if (p.type === "local_shell_call") v = argv(alt(() => get(p, "action", "command"), () => []));
  else {
    const i = slice(tostr(alt(() => get(p, "input"), () => "")), 0, 4000);
    const { files, cmd } = patchOrCmd(i);
    v = files.length !== 0 ? files.join(", ") : truthy(cmd) ? cmd : firstNonBlank(i);
  }
  return slice(sub(gsub(slice(tostr(v), 0, 400), WS_RUN, " "), LEAD, ""), 0, 120);
}
function usage(u) {
  const n = (k) => alt(() => get(u, k), () => 0);
  const i = n("input_tokens");
  const cr = n("cached_input_tokens");
  const cc = n("cache_write_input_tokens");
  return { i: Math.max(i - cr - cc, 0), o: n("output_tokens"), cr, cc };
}
function eventMsg(l, p, emit) {
  const ts = get(l, "timestamp");
  const ty = get(p, "type");
  if (ty === "item_completed" && get(p, "item", "type") === "UserMessage") codexPrompt(l, p, emit);
  else if (ty === "item_completed" && get(p, "item", "type") === "AgentMessage" && typeof get(p, "item", "delivery") === "string") {
    const t = blocksText(get(p, "item", "content"));
    if (len(t) > 0) emit({ k: "t", t: cap(t), ts, ...(get(p, "item", "phase") === "final_answer" ? { a: 1 } : {}) });
  }
  else if (ty === "token_count" && isObj(get(p, "info")) && isObj(get(p, "info", "last_token_usage"))) {
    const w = get(p, "info", "model_context_window");
    const u = usage(p.info.last_token_usage);
    const total = get(p, "info", "last_token_usage", "total_tokens");
    const size = typeof total === "number" ? total : 0;
    emit({ k: "m", id: `t${interp(alt(() => get(p, "info", "total_token_usage", "total_tokens"), () => ts))}`, ts, ...(size > 0 && !u.i && !u.o && !u.cr && !u.cc ? { c: size } : { u }),
      ...(typeof w === "number" && w > 0 ? { w } : {}) });
  } else if (ty === "task_started" && alt(() => opt(() => get(p, "turn_attribution", "turn_trigger")), () => null) === "goal") emit({ k: "w", o: "goal", ts });
  else if (ty === "task_complete") {
    const e = get(p, "error");
    const t = isObj(e) ? get(e, "message") : e;
    if (typeof t === "string" && len(t) > 0) emit({ k: "e", t: cap(t), d: 1 });
    emit({ k: "d", ms: alt(() => get(p, "duration_ms"), () => 0), ts });
  }
  else if (ty === "turn_aborted") emit({ k: "i", ts });
  else if (ty === "error") emit({ k: "e", t: cap(tostr(alt(() => get(p, "message"), () => ""))) });
  else if (ty === "thread_name_updated" && typeof get(p, "thread_name") === "string") emit({ k: "title", t: p.thread_name });
}
function responseItem(l, p, emit, named) {
  const ts = get(l, "timestamp");
  const ty = get(p, "type");
  if (ty === "message" && get(p, "role") === "assistant") {
    const t = blocksText(get(p, "content"));
    if (len(t) > 0) emit({ k: "t", t: cap(t), ts, ...(get(p, "phase") === "final_answer" ? { a: 1 } : {}) });
  } else if (ty === "reasoning" && (named.reasoning ?? "") === "1") {
    const summary = each(opt(() => get(p, "summary")) === NONE ? null : get(p, "summary"));
    const s = summary.filter((x) => get(x, "type") === "summary_text").map((x) => cap(gsub(tostr(get(x, "text")), TRIM, ""))).join("\n\n");
    const content = each(opt(() => get(p, "content")) === NONE ? null : get(p, "content"));
    const r = cap(len(s) > 0 ? s : content.filter((x) => isObj(x) && (x.type === "reasoning_text" || x.type === "text")).map((x) => cap(gsub(tostr(get(x, "text")), TRIM, ""))).join("\n\n"));
    emit(len(r) > 0 ? { k: "h", t: r, ts } : { k: "h", w: 1, ts });
  } else if (ty === "function_call" || ty === "custom_tool_call") emit({ k: "u", n: alt(() => get(p, "name"), () => "tool"), id: get(p, "call_id"), ts, in: codexBrief(p) });
  else if (ty === "web_search_call") emit({ k: "u", n: "web_search", ts, in: slice(tostr(alt(() => get(p, "action", "query"), () => "")), 0, 120) });
  else if (ty === "local_shell_call") emit({ k: "u", n: "shell", id: get(p, "call_id"), ts, in: codexBrief(p) });
  else if (ty === "agent_message" && get(l, "metadata", "inherited_user_message") !== true) {
    const t = blocksText(get(p, "content"));
    if (len(t) > 0) {
      const parts = split(tostr(alt(() => get(p, "author"), () => "agent")), "/");
      emit({ k: "p", o: "peer", ts, t: cap(t), n: slice(parts.length ? parts[parts.length - 1] : null, 0, 80) });
    }
  }
}
function extractCodex(l, emit, named) {
  const p = alt(() => get(l, "payload"), () => ({}));
  const ty = get(l, "type");
  if (ty === "_x") { if (typeof get(p, "call_id") === "string") emit({ k: "x", id: p.call_id, ts: get(l, "timestamp"), f: get(p, "f") === true, ...(get(p, "s") === true ? { s: 1 } : {}) }); }
  else if (ty === "_y") emit({ k: "y", f: get(p, "f") === true });
  else if (ty === "event_msg") eventMsg(l, p, emit);
  else if (ty === "response_item") responseItem(l, p, emit, named);
  else if (ty === "turn_context") emit({ k: "ctx", m: alt(() => get(p, "model"), () => null), e: alt(() => get(p, "effort"), () => null) });
  else if (ty === "compacted") emit({ k: "c", ts: get(l, "timestamp") });
}

// ---- extract-pi.jq ----

function piText(x) {
  if (typeof x === "string") return x;
  return join(each(x).filter((b) => isObj(b) && b.type === "text").map((b) => alt(() => get(b, "text"), () => "")), "\n");
}
const piImages = (x) => (Array.isArray(x) ? x : []).filter((b) => isObj(b) && b.type === "image").map((b) => alt(() => get(b, "mimeType"), () => ""));
const CLIP = re("(?<!\\S)(/private)?(/var/folders/[0-9A-Za-z_+-]+/[0-9A-Za-z_+-]+/T|/tmp)/pi-clipboard-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpeg|jpg|png|gif|webp)", "g");
function piMime(p) {
  const s = lower(p);
  if (s.endsWith(".png")) return "image/png";
  if (s.endsWith(".gif")) return "image/gif";
  if (s.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}
function clips(t) {
  const ms = [...str(t, "matched").matchAll(CLIP)];
  if (ms.length === 0) return { t, paths: [] };
  const rest = [];
  let at = 0;
  for (const m of ms) { rest.push(t.slice(at, m.index)); at = m.index + m[0].length; }
  rest.push(t.slice(at));
  let out = rest[0];
  for (let i = 0; i < ms.length; i++) {
    const r = rest[i + 1] ?? "";
    out += `[Image #${i + 1}]${test(r, re("^\\S")) ? ` ${r}` : r}`;
  }
  return { t: out, paths: ms.map((m) => m[0]) };
}
// extract-pi.jq as_typed: the skill command as it was typed.
const PI_SKILL = /^<skill name="([^"\n]+)" location="[^"\n]+">\nReferences are relative to /;
const PI_SKILL_END = "\n</skill>";
function piTyped(t) {
  const head = PI_SKILL.exec(t);
  if (!head) return t;
  for (let i = t.indexOf(PI_SKILL_END); i >= 0; i = t.indexOf(PI_SKILL_END, i + 1)) {
    const at = i + PI_SKILL_END.length;
    if (at === t.length) return `/skill:${head[1]}`;
    if (t.startsWith("\n\n", at) && t.length > at + 2) return `/skill:${head[1]} ${t.slice(at + 2)}`;
  }
  return t;
}
function piPrompt(l, m, emit) {
  const c = clips(piTyped(piText(get(m, "content"))));
  const blocks = piImages(get(m, "content"));
  const img = [...c.paths.map(piMime), ...blocks];
  if (len(c.t) === 0 && img.length === 0) return;
  const id = get(l, "id");
  emit({ k: "p", o: "human", ts: get(l, "timestamp"), t: cap(c.t),
    ...(img.length > 0 && typeof id === "string" ? { img, u: id, ids: [...c.paths.map((_, i) => i + 1), ...blocks.map(() => null)], src: [...c.paths, ...blocks.map(() => null)] } : {}) });
}
// A thinking block's text, without the words Pi writes where a provider withheld it.
const PI_GONE = "[Reasoning redacted]";
function piThought(b) {
  const t = tostr(alt(() => get(b, "thinking"), () => ""));
  return gsub(get(b, "redacted") === true || t === PI_GONE ? t.split(PI_GONE).join("") : t, TRIM, "");
}
function piReply(l, m, emit, named) {
  const ts = get(l, "timestamp");
  const stop = get(m, "stopReason");
  for (const b of each(opt(() => get(m, "content")) === NONE ? null : get(m, "content"))) {
    if (!isObj(b)) continue;
    if (b.type === "text" && len(alt(() => get(b, "text"), () => "")) > 0) emit({ k: "t", t: cap(b.text), ...(stop === "stop" ? { a: 1 } : {}), ...(typeof l.id === "string" ? { id: l.id } : {}) });
    else if (b.type === "thinking" && (named.reasoning ?? "") === "1") {
      const r = piThought(b);
      emit(len(r) > 0 ? { k: "h", t: cap(r), ts } : { k: "h", w: 1, ts });
    } else if (b.type === "toolCall" && stop !== "error") emit({ k: "u", n: alt(() => get(b, "name"), () => "tool"), id: get(b, "id"), ts });
  }
  const u = alt(() => get(m, "usage"), () => null);
  if (isObj(u) && gt0(alt(() => get(u, "totalTokens"), () => 0))) {
    const n = (k) => alt(() => get(u, k), () => 0);
    const e = alt(() => get(m, "thinkingLevel"), () => "off");
    emit({ k: "m", id: get(l, "id"), m: alt(() => get(m, "model"), () => null), e: e === "off" ? null : e, ts,
      u: { i: n("input"), o: n("output"), cr: n("cacheRead"), cc: n("cacheWrite") } });
  }
  if (stop === "error") emit({ k: "e", t: cap(tostr(alt(() => get(m, "errorMessage"), () => "error"))) });
  if (stop === "aborted") emit({ k: "i", ts, own: 1 });
  else if (stop === "stop") emit({ k: "d", ts });
  else if (stop === "error" || stop === "length") emit({ k: "d", ts, er: get(l, "id"), ...(stop === "length" ? { len: 1 } : {}) });
}
function piResult(id, ts, err, o, ms, emit) {
  if (typeof id !== "string") return;
  const f = firstLine(o);
  emit({ k: "x", id, ts, f: typeof err === "boolean" ? err : null, ...(f !== null ? { o: f } : {}), ...(typeof ms === "number" ? { ms } : {}) });
}
function extractPi(l, emit, named) {
  const ty = get(l, "type");
  if (ty === "message") {
    const m = alt(() => get(l, "message"), () => ({}));
    const role = get(m, "role");
    if (role === "user") piPrompt(l, m, emit);
    else if (role === "assistant") piReply(l, m, emit, named);
    else if (role === "toolResult") {
      const c = get(m, "content");
      const o = typeof c === "string" ? c : Array.isArray(c) && isObj(c[0]) && c[0].type === "text" ? get(c[0], "text") : null;
      piResult(get(m, "toolCallId"), get(l, "timestamp"), get(m, "isError"), o, get(m, "durationMs"), emit);
    }
  } else if (ty === "_x") {
    const ids = get(l, "ids");
    piResult(Array.isArray(ids) ? ids[0] : undefined, get(l, "ts"), get(l, "err"), get(l, "o"), get(l, "ms"), emit);
  } else if (ty === "context_edit" && typeof get(l, "targetId") === "string" && l.replacement === null) emit({ k: "again", id: l.targetId });
  else if (ty === "custom_message") emit({ k: "w", o: "extension", ts: get(l, "timestamp") });
  else if (ty === "compaction") emit({ k: "c", ts: get(l, "timestamp") });
  else if (ty === "session_info" && typeof get(l, "name") === "string" && len(l.name) > 0) emit({ k: "title", t: l.name });
  else if (ty === "model_change") emit({ k: "ctx", m: alt(() => get(l, "modelId"), () => null), e: null });
}

// ---- extract-cursor.jq ----

const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const WHEN = new RegExp(`^[A-Za-z]+, (?<mon>[A-Z][a-z]{2})[a-z]* (?<d>\\d{1,2}), (?<y>\\d{4}), (?<h>\\d{1,2}):(?<min>\\d\\d) (?<ap>AM|PM) \\(UTC(?<sign>[+-])?(?<oh>\\d{1,2})?(:(?<om>\\d\\d))?\\)${END}`, "u");
function when(s) {
  const c = alt(() => capture(s, WHEN), () => null);
  if (c === null || c === NONE || !has(MONTHS, c.mon)) return null;
  const h = (tonumber(c.h) % 12) + (c.ap === "PM" ? 12 : 0);
  const off = (tonumber(alt(() => c.oh, () => "0")) * 60 + tonumber(alt(() => c.om, () => "0"))) * (c.sign === "-" ? -1 : 1);
  const secs = Date.UTC(tonumber(c.y), MONTHS[c.mon] - 1, tonumber(c.d), h, tonumber(c.min), 0) / 1000 - off * 60;
  return `${new Date(secs * 1000).toISOString().slice(0, 19)}Z`;
}
const cursorTexts = (l) => join(each(opt(() => get(l, "message", "content")) === NONE ? null : get(l, "message", "content")).filter((b) => isObj(b) && b.type === "text").map((b) => alt(() => get(b, "text"), () => "")), "\n");
function cursorPrompt(l, emit) {
  const all = cursorTexts(l);
  const tg = alt(() => capture(all, /<timestamp>(?<t>[^<]*)<\/timestamp>/u), () => null);
  const ts = tg && tg !== NONE ? when(tg.t) : null;
  const qg = alt(() => capture(all, /<user_query>\n?(?<q>[\s\S]*?)\n?<\/user_query>/u), () => null);
  const q = qg && qg !== NONE ? qg.q : null;
  const t = truthy(q) ? q : gsub(all, /<timestamp>[^<]*<\/timestamp>\n?/gu, "");
  if (len(t) === 0) return;
  emit({ k: "p", o: "human", t: cap(t), ...(truthy(ts) ? { ts } : {}) });
}
const REDACTED_END = new RegExp(`\\n\\n\\[REDACTED\\]${END}`, "u");
const unredact = (s) => (s === "[REDACTED]" ? "" : sub(s, REDACTED_END, ""));
function extractCursor(l, emit) {
  if (get(l, "role") === "user") { emit({ k: "d" }); cursorPrompt(l, emit); }
  else if (l.role === "assistant") {
    for (const b of each(opt(() => get(l, "message", "content")) === NONE ? null : get(l, "message", "content"))) {
      if (!isObj(b)) continue;
      if (b.type === "text") { const t = unredact(alt(() => get(b, "text"), () => "")); if (len(t) > 0) emit({ k: "t", t: cap(t) }); }
      else if (b.type === "tool_use") emit({ k: "u", n: alt(() => get(b, "name"), () => "tool") });
    }
  } else if (get(l, "type") === "turn_ended") {
    const st = get(l, "status");
    if (st === "aborted") emit({ k: "i" });
    else if (st === "error") { emit({ k: "e", t: cap(tostr(alt(() => get(l, "error"), () => "error"))) }); emit({ k: "d" }); }
    else emit({ k: "d" });
  }
}

// ---- extract-agy.jq ----

const AGY_REQ = /<USER_REQUEST>\n?(?<q>[\s\S]*?)\n?<\/USER_REQUEST>/u;
const AGY_MODEL = new RegExp(`changed setting \`Model Selection\` from [^\\n]*? to (?<to>[^\\n]*?)(?:\\. [A-Z]|\\.?\\n|\\.?${END})`, "u");
const AGY_ME = new RegExp(`^(?<m>[^\\n]+?)(?: \\((?<e>[^)]+)\\))?${END}`, "u");
function agyPrompt(l, emit) {
  const all = alt(() => get(l, "content"), () => "");
  const qg = alt(() => capture(all, AGY_REQ), () => null);
  const q = qg && qg !== NONE ? qg.q : null;
  const mg = alt(() => capture(all, AGY_MODEL), () => null);
  let model = null;
  if (mg && mg !== NONE) {
    model = capture(mg.to, AGY_ME);
    if (model === NONE) return;
  }
  if (model) emit({ k: "ctx", m: model.m, e: model.e });
  const t = truthy(q) ? q : all;
  if (len(t) === 0) return;
  const at = get(l, "created_at");
  emit({ k: "p", o: "human", t: cap(t), ...(truthy(at) ? { ts: at } : {}) });
}
function agyReply(l, emit) {
  const t = get(l, "status") === "PENDING" ? "" : alt(() => get(l, "content"), () => "");
  if (len(t) > 0) emit({ k: "t", t: cap(t) });
  const s = get(l, "step_index");
  const calls = alt(() => get(l, "tool_calls"), () => []);
  const entries = Array.isArray(calls) ? calls.map((v, i) => [i, v]) : isObj(calls) ? Object.entries(calls) : null;
  if (entries === null) throw new JqError(`${type(calls)} has no keys`);
  const at = get(l, "created_at");
  for (const [key, v] of entries) {
    if (!isObj(v)) continue;
    if (typeof s === "number" && typeof key === "string") throw new JqError("number and string cannot be added");
    emit({ k: "u", n: alt(() => get(v, "name"), () => "tool"), ...(typeof s === "number" ? { id: `s${interp(s)}.${interp(key)}`, r: `r${interp(s + 1 + key)}` } : {}), ...(truthy(at) ? { ts: at } : {}) });
  }
  if (alt(() => get(l, "input_tokens"), () => get(l, "output_tokens"), () => get(l, "cache_read_tokens")) !== null) {
    const n = (k) => alt(() => get(l, k), () => 0);
    emit({ k: "m", id: `step-${interp(s)}`, u: { i: n("input_tokens"), o: n("output_tokens"), cr: n("cache_read_tokens"), cc: 0 }, ...(truthy(at) ? { ts: at } : {}) });
  }
  if (get(l, "status") === "ERROR") emit({ k: "e", t: cap(tostr(alt(() => get(l, "error"), () => "error"))) });
  if (len(t) > 0 && len(alt(() => get(l, "tool_calls"), () => [])) === 0) emit({ k: "d", ...(truthy(at) ? { ts: at } : {}) });
}
const AGY_ISO = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/;
const AGY_TIME = new RegExp(`^(Created|Completed) At: [0-9T:.Z+-]{1,40}${END}`, "u");
function agyResult(l, emit) {
  const s = get(l, "step_index");
  const st = upper(tostr(alt(() => get(l, "status"), () => "")));
  if (typeof s !== "number" || st === "RUNNING" || st === "PENDING") return;
  const lines = split(slice(tostr(alt(() => get(l, "content"), () => "")), 0, 400), "\n");
  const body = lines.findIndex((x) => !AGY_TIME.test(x));
  const head = body < 0 ? lines : lines.slice(0, body);
  const times = (k) => head.filter((x) => x.startsWith(k)).map((x) => x.slice(k.length)).filter((x) => AGY_ISO.test(x));
  emit({ k: "x", id: `r${interp(s)}`, at: times("Created At: ")[0] ?? null, ts: times("Completed At: ").at(-1) ?? get(l, "created_at"), f: st === "ERROR" || st === "FAILED" ? true : null });
}
function extractAgy(l, emit) {
  const ty = get(l, "type");
  if (ty === "USER_INPUT" && alt(() => get(l, "source"), () => "USER_EXPLICIT") === "USER_EXPLICIT") { emit({ k: "d" }); agyPrompt(l, emit); }
  else if (ty === "PLANNER_RESPONSE") agyReply(l, emit);
  else if (ty === "_x" || ty === "GENERIC" || ty === "CODE_ACTION") agyResult(l, emit);
}

// ---- calls.sh ----

// calls.sh --page: the part asked for is one page of it, and a result's line says how many
// characters the whole result has. So does one that fills the 24 KB the panel reads.
function page(s, env) {
  const f = Number(env.THREADS_FROM);
  return slice(s, f, f + Number(env.THREADS_MAX));
}
function whole(id, x, env) {
  const w = tostr(x);
  return { id, k: "whole", in: env.THREADS_PART === "in" ? page(w, env) : slice(w, 0, 16384), len: len(w) };
}
const outmore = (s, env) => (env.THREADS_PART === "out" || (env.THREADS_WHOLE !== "1" && env.THREADS_WHOLE !== "2" && len(s) >= 24576) ? { chars: len(s) } : {});
function outcap(s, env) {
  if (env.THREADS_PART === "out") return page(s, env);
  if (env.THREADS_WHOLE === "2") return s;
  if (env.THREADS_WHOLE === "1") return len(s) <= 4194304 ? s : `${slice(s, 0, 4194304)}\n\n… (cut at 4,194,304 characters of ${len(s)})`;
  return slice(s, 0, 24576);
}
const lineCount = (o) => split(o, "\n").length;
function wantOf(named) { return split(str(named.ids ?? "", "split"), " ").filter((x) => x !== ""); }
const contentArray = (l) => { const c = opt(() => get(l, "message", "content")); return Array.isArray(c) ? c : []; };
function callsClaude(l, emit, named, env) {
  if (!(get(l, "type") === "assistant" || l.type === "user")) return;
  const want = wantOf(named);
  const part = (b) => (b.type === "text" ? [get(b, "text")] : b.type === "tool_reference" && typeof get(b, "tool_name") === "string" ? [b.tool_name] : b.type === "image" ? ["[Image]"] : []);
  const text = (x) => (typeof x === "string" ? x : Array.isArray(x) ? join(x.filter(isObj).flatMap(part), "\n") : "");
  for (const b of contentArray(l)) {
    if (!isObj(b)) continue;
    if (b.type === "tool_use" && inWant(want, get(b, "id"))) {
      const input = alt(() => get(b, "input"), () => ({}));
      const pick = isObj(input) ? alt(...["command", "file_path", "path", "pattern", "query", "url", "description", "prompt"].map((k) => () => get(input, k)), () => tojson(input)) : input;
      emit({ id: b.id, k: "in", ts: get(l, "timestamp"), in: slice(tostr(pick), 0, 400) });
      if (env.THREADS_DETAIL === "1") emit(whole(b.id, isObj(input) && typeof get(input, "command") === "string" ? input.command : typeof input === "string" ? input : tojson(input), env));
      if (env.THREADS_ARGS === "1") emit({ id: b.id, k: "args", args: isObj(input) ? input : { value: input }, ...(get(b, "input") === null ? {} : { raw: b.input }) });
    } else if (b.type === "tool_result" && inWant(want, get(b, "tool_use_id"))) {
      const o = text(get(b, "content"));
      emit({ id: b.tool_use_id, k: "out", ts: get(l, "timestamp"), err: get(b, "is_error") === true, out: outcap(o, env), lines: lineCount(o), ...outmore(o, env) });
    }
  }
}
const firstLineOf = firstNonBlank;
function codexInput(p) {
  let v;
  if (p.type === "function_call") {
    const a = parseOr(alt(() => get(p, "arguments"), () => ""));
    v = isObj(a)
      ? alt(() => get(a, "cmd"), () => { const c = get(a, "command"); return c === null ? null : argv(c); },
        ...["title", "path", "file_path", "query", "url", "message"].map((k) => () => get(a, k)),
        () => { const c = get(a, "code"); return c === null ? null : firstLineOf(c); }, () => tojson(a))
      : a;
  } else if (p.type === "local_shell_call") v = argv(alt(() => get(p, "action", "command"), () => []));
  else {
    const i = tostr(alt(() => get(p, "input"), () => ""));
    const { files, cmd } = patchOrCmd(i);
    v = files.length !== 0 ? files.join(", ") : truthy(cmd) ? cmd : firstLineOf(i);
  }
  return slice(tostr(v), 0, 400);
}
function codexText(x) {
  if (typeof x === "string") return x;
  if (Array.isArray(x)) return join(x.filter((b) => isObj(b) && (b.type === "input_text" || b.type === "output_text" || b.type === "text")).map((b) => get(b, "text")), "\n");
  if (x === null || x === undefined) return "";
  return tojson(x);
}
function codexWholeIn(p) {
  if (p.type === "function_call") {
    const a = parseOr(alt(() => get(p, "arguments"), () => ""));
    if (!isObj(a)) return tostr(a);
    if (typeof get(a, "cmd") === "string") return a.cmd;
    if (get(a, "command") !== null) return tostr(argv(a.command));
    return tojson(a);
  }
  if (p.type === "local_shell_call") return tostr(argv(alt(() => get(p, "action", "command"), () => [])));
  return tostr(alt(() => get(p, "input"), () => ""));
}
function tryParse(r) {
  if (typeof r !== "string") throw new JqError(`${type(r)} cannot be parsed as JSON`);
  try { return JSON.parse(r); } catch { return UNREAD; }
}
function codexArgs(p) {
  if (p.type === "function_call") {
    const r = alt(() => get(p, "arguments"), () => "{}");
    const a = typeof r === "string" ? tryParse(r) : r;
    if (a === UNREAD) return { unread: true };
    return isObj(a) ? { args: a } : { args: { value: a } };
  }
  if (p.type === "local_shell_call") return { args: alt(() => get(p, "action"), () => ({})) };
  return { args: { input: tostr(alt(() => get(p, "input"), () => "")) } };
}
const CODEX_ERR = /^(Script failed|aborted)|tool failed|^Process exited with code [1-9]|^Exit code: [1-9]|^\{"chunk_id"[^\n]*"exit_code":[1-9]/u;
function callsCodex(line, emit, named, env) {
  const own = get(line, "type") === "_o";
  const ran = own ? get(line, "f") : null;
  const l = own ? get(line, "l") : line;
  if (!isObj(l)) return;
  if (get(l, "type") !== "response_item") return;
  const want = wantOf(named);
  const p = alt(() => get(l, "payload"), () => ({}));
  const id = get(p, "call_id");
  if (!(typeof id === "string" && inWant(want, id))) return;
  const ts = get(l, "timestamp");
  const ty = get(p, "type");
  if (ty === "function_call" || ty === "custom_tool_call" || ty === "local_shell_call") {
    emit({ id, k: "in", ts, in: codexInput(p) });
    if (env.THREADS_DETAIL === "1") emit(whole(id, codexWholeIn(p), env));
    if (env.THREADS_ARGS === "1") emit({ id, k: "args", ...codexArgs(p) });
  } else if (ty === "function_call_output" || ty === "custom_tool_call_output") {
    const raw = get(p, "output");
    const o = typeof raw === "string" ? parseOr(raw) : raw;
    const t = isObj(o) && has(o, "output") ? codexText(o.output) : codexText(o);
    const err = ran !== null ? ran : (isObj(o) && (!eq(alt(() => opt(() => get(o, "metadata", "exit_code")), () => 0), 0) || get(o, "success") === false))
      || split(t, "\n").slice(0, 8).some((s) => CODEX_ERR.test(s));
    emit({ id, k: "out", ts, err, out: outcap(t, env), lines: lineCount(t), ...outmore(t, env) });
  }
}
function callsPi(l, emit, named, env) {
  if (get(l, "type") !== "message") return;
  const want = wantOf(named);
  const m = alt(() => get(l, "message"), () => ({}));
  const ts = get(l, "timestamp");
  const text = (x) => (typeof x === "string" ? x : Array.isArray(x) ? join(x.filter((b) => isObj(b) && b.type === "text").map((b) => get(b, "text")), "\n") : "");
  if (get(m, "role") === "assistant") {
    const c = alt(() => get(m, "content"), () => NONE);
    for (const b of Array.isArray(c) ? c : []) {
      if (!(isObj(b) && b.type === "toolCall" && inWant(want, alt(() => get(b, "id"), () => "")))) continue;
      const raw = alt(() => get(b, "arguments"), () => ({}));
      const a = typeof raw === "string" ? parseOr(raw) : raw;
      const pick = isObj(a) ? alt(...["command", "path", "file_path", "pattern", "query", "url"].map((k) => () => get(a, k)), () => tojson(a)) : a;
      emit({ id: get(b, "id"), k: "in", ts, in: slice(tostr(pick), 0, 400) });
      if (env.THREADS_DETAIL === "1") emit(whole(b.id, isObj(a) && typeof get(a, "command") === "string" ? a.command : typeof a === "string" ? a : tojson(a), env));
      if (env.THREADS_ARGS === "1") {
        const x = typeof raw === "string" ? tryParse(raw) : raw;
        emit({ id: b.id, k: "args", ...(x === UNREAD ? { unread: true } : isObj(x) ? { args: x } : { args: { value: x } }) });
      }
    }
  } else if (get(m, "role") === "toolResult" && inWant(want, alt(() => get(m, "toolCallId"), () => ""))) {
    const o = text(get(m, "content"));
    const isErr = get(m, "isError");
    const ms = get(m, "durationMs");
    emit({ id: m.toolCallId, k: "out", ts, err: typeof isErr === "boolean" ? isErr : null, out: outcap(o, env), lines: lineCount(o), ...outmore(o, env), ...(typeof ms === "number" ? { ms } : {}) });
  }
}
const AGY_ID = new RegExp(`^s([0-9]+)\\.([0-9]+)${END}`, "u");
const AGY_HEAD = /^(Created|Completed) At: /u;
function agyWant(named) {
  const want = [];
  for (const x of wantOf(named)) {
    const m = AGY_ID.exec(x);
    if (m) want.push({ id: `s${m[1]}.${m[2]}`, s: Number(m[1]), i: Number(m[2]) });
  }
  const calls = {};
  const results = {};
  for (const w of want) {
    (calls[String(w.s)] ??= []).push(w);
    (results[String(w.s + 1 + w.i)] ??= []).push(w);
  }
  return { calls, results };
}
function callsAgy(l, emit, named, env, state) {
  state.agy ??= agyWant(named);
  const { calls, results } = state.agy;
  const key = tostr(get(l, "step_index"));
  const st = upper(tostr(alt(() => get(l, "status"), () => "")));
  if (get(l, "type") === "PLANNER_RESPONSE") {
    for (const w of alt(() => (has(calls, key) ? calls[key] : null), () => [])) {
      const tc = opt(() => get(get(l, "tool_calls"), w.i));
      if (tc === NONE || !truthy(tc) || !isObj(tc)) continue;
      const a = alt(() => get(tc, "args"), () => ({}));
      const pick = isObj(a) ? alt(...["CommandLine", "Path", "query", "Query", "Url", "Message", "TaskId"].map((k) => () => get(a, k)), () => tojson(a)) : a;
      emit({ id: w.id, k: "in", ts: get(l, "created_at"), in: slice(tostr(pick), 0, 400) });
      if (env.THREADS_DETAIL === "1") emit(whole(w.id, isObj(a) && typeof get(a, "CommandLine") === "string" ? a.CommandLine : typeof a === "string" ? a : tojson(a), env));
      if (env.THREADS_ARGS === "1") emit({ id: w.id, k: "args", args: isObj(a) ? a : { value: a } });
    }
  } else if ((l.type === "GENERIC" || l.type === "CODE_ACTION") && st !== "RUNNING" && st !== "PENDING") {
    for (const w of alt(() => (has(results, key) ? results[key] : null), () => [])) {
      const failed = st === "ERROR" || st === "FAILED";
      const lines = split(tostr(alt(() => get(l, "content"), () => "")), "\n");
      let body = lines.findIndex((s) => !AGY_HEAD.test(s));
      if (body < 0) body = lines.length;
      let o = lines.slice(body).join("\n");
      if (o === "" && failed) o = tostr(alt(() => get(l, "error"), () => ""));
      const done = lines.slice(0, body).filter((s) => s.startsWith("Completed At: ")).map((s) => slice(s, 14));
      emit({ id: w.id, k: "out", ts: alt(() => (done.length ? done[done.length - 1] : null), () => get(l, "created_at")), err: failed ? true : null, out: outcap(o, env), lines: lineCount(o), ...outmore(o, env) });
    }
  }
}

// ---- toolschema.sh ----
// A line's parts: each definition it holds {n, ns, d, s, f}, and the call itself {call, n, ns}.
const SCHEMA_MAX = 1000000;
const arr = (x) => (Array.isArray(x) ? x.filter(isObj) : []);
const named1 = (x) => isObj(x) && typeof x.name === "string";
const nil = (x) => x ?? null;
function claudeTool(x) {
  if (!named1(x)) return [];
  const w = isObj(x.schema) ? (truthy(x.schema.input_schema) ? x.schema.input_schema : typeof x.schema.name === "string" ? null : x.schema) : null;
  const d = { n: x.name, ns: null, d: nil(x.description), s: w ?? nil(x.input_schema), f: null };
  return d.d !== null || d.s !== null ? [d] : [];
}
function claudeSchemaParts(l, id) {
  if (l.type === "attachment" && nil(l.agentId) === null && isObj(l.attachment)) {
    const a = l.attachment;
    if (a.type === "prompt_snapshot") return arr(a.tools).flatMap(claudeTool);
    if (a.type === "deferred_tools_delta") return arr(a.surfacedDefinitions).flatMap((x) => claudeTool(x.definition));
    return a.type === "deferred_tools_record" ? arr(a.entries).flatMap(claudeTool) : [];
  }
  if (l.type === "api-request-shape" && nil(l.agentId) === null) return isObj(l.shape) ? arr(l.shape.tools).flatMap(claudeTool) : [];
  if (l.type !== "assistant" || !isObj(l.message)) return [];
  return arr(l.message.content).filter((b) => b.type === "tool_use" && b.id === id && named1(b)).map((b) => ({ call: true, n: b.name, ns: null }));
}
const codexTools = (list, ns) => arr(list).filter(named1).flatMap((x) => (Array.isArray(x.tools) ? codexTools(x.tools, x.name)
  : [{ n: x.name, ns, d: nil(x.description), s: nil(x.parameters), f: nil(x.format) }]));
function codexSchemaParts(l, id) {
  const p = l.type === "response_item" ? l.payload : null;
  if (!isObj(p)) return [];
  if (p.type === "additional_tools") return codexTools(p.tools, null);
  return (p.type === "function_call" || p.type === "custom_tool_call") && p.call_id === id && named1(p) ? [{ call: true, n: p.name, ns: nil(p.namespace) }] : [];
}
// The answer as JSON. Half of a surrogate pair, which stringify writes as an escape, is U+FFFD.
function schemaJson(stdin, parts) {
  if (/(^|\n)"!"\n?$/.test(stdin.slice(-6))) throw new Error("the transcript could not be read");
  return JSON.stringify(findSchema(stdin, parts)).replace(/(\\\\)|\\ud[89a-f][0-9a-f]{2}/g, (_m, two) => two ?? "\ufffd");
}
function schemaOut(p, after) {
  const fits = (x) => x === null || len(JSON.stringify(x)) <= SCHEMA_MAX;
  const t = truthy(p.d) ? tostr(p.d) : "";
  return { k: "schema", name: p.n, ns: p.ns, d: slice(t, 0, 200000), dlen: len(t), s: fits(p.s) ? p.s : null, f: fits(p.f) ? p.f : null, after, ...(fits(p.s) && fits(p.f) ? {} : { big: true }) };
}
function findSchema(text, parts) {
  const seen = new Map();
  let call = null;
  for (const raw of inputLines(text)) {
    let l;
    try { l = JSON.parse(JSON.parse(raw)); } catch { continue; }
    if (!isObj(l)) continue;
    for (const p of parts(l)) {
      const key = `${p.ns ?? ""}\0${p.n}`;
      if (p.call) {
        call = p;
        const hit = seen.get(key) ?? seen.get(`\0${p.n}`) ?? (p.ns === null ? seen.get(`*\0${p.n}`) : null);
        if (hit) return schemaOut(hit, false);
      } else if (!call) seen.set(key, p).set(`*\0${p.n}`, p);
      else if (p.n === call.n && (call.ns === null || p.ns === null || p.ns === call.ns)) return schemaOut(p, true);
    }
  }
  return { k: "none" };
}

// ---- the programs ----

// Each reads lines.sh's output (one JSON string a line) and runs on every line that parses to
// an object, as `(fromjson? // empty) | select(type == "object") | ...` does.
const PER_LINE = {
  extract: (l, emit, named, env) => extract(l, emit, named, env),
  "extract-codex": (l, emit, named) => extractCodex(l, emit, named),
  "extract-pi": (l, emit, named) => extractPi(l, emit, named),
  "extract-cursor": (l, emit) => extractCursor(l, emit),
  "extract-agy": (l, emit) => extractAgy(l, emit),
  "calls-claude": callsClaude,
  "calls-codex": callsCodex,
  "calls-pi": callsPi,
  "calls-agy": callsAgy,
};

function argsOf(argv) {
  const named = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--arg") { named[argv[i + 1]] = argv[i + 2]; i += 2; }
    else if (argv[i] === "--argjson") { named[argv[i + 1]] = JSON.parse(argv[i + 2]); i += 2; }
    else rest.push(argv[i]);
  }
  return { named, rest };
}
// The input's lines, the last one too when it has no newline.
function inputLines(text) {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}
// Runs a per-line program over text: its output lines, the errors, and the exit code, which as
// jq's is 5 only when the last input ended in an error.
function runLines(name, text, named = {}, env = process.env) {
  const prog = PER_LINE[name];
  const out = [];
  const errors = [];
  const state = {};
  let code = 0;
  inputLines(text).forEach((raw, n) => {
    code = 0;
    let s;
    try { s = JSON.parse(raw); } catch { errors.push(`jq: error (at <stdin>:${n + 1}): cannot read the line`); code = 2; return; }
    const l = typeof s === "string" ? opt(() => fromjson(s)) : NONE;
    if (!isObj(l)) return;
    try { prog(l, (x) => out.push(JSON.stringify(x)), named, env, state); } catch (e) {
      if (!(e instanceof JqError)) throw e;
      errors.push(`jq: error (at <stdin>:${n + 1}): ${e.message}`);
      code = 5;
    }
  });
  return { out, errors, code };
}
// jq's @tsv field.
const tsv = (x) => (x === null ? "" : tostr(x).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r"));
// The JSON values in a file's text, one after another, as jq reads a file.
function values(text) {
  const t = text.trim();
  if (t === "") return [];
  try { return [JSON.parse(t)]; } catch { /* more than one value, or none that parses */ }
  const out = [];
  for (const line of t.split("\n")) { if (line.trim()) out.push(JSON.parse(line)); }
  return out;
}
const readText = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
function firstLineOfFile(f) {
  let fd;
  try { fd = fs.openSync(f, "r"); } catch { return null; }
  const parts = [];
  const buf = Buffer.alloc(65536);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const at = buf.subarray(0, n).indexOf(10);
      if (at >= 0) { parts.push(Buffer.from(buf.subarray(0, at))); break; }
      parts.push(Buffer.from(buf.subarray(0, n)));
    }
  } finally { fs.closeSync(fd); }
  return Buffer.concat(parts).toString("utf8");
}

// Programs that are not per line: what each prints, from its arguments and stdin.
const OTHER = {
  // jq -R .: each line as a JSON string.
  raw: ({ stdin }) => inputLines(stdin).map((l) => JSON.stringify(l)),
  // extract.sh's Codex agent name line: {k: "an", t: $t[0:80]}.
  an: ({ named }) => [JSON.stringify({ k: "an", t: slice(named.t ?? "", 0, 80) })],
  // toolschema.sh: one line, the definition of the tool the call $id used.
  "toolschema-claude": ({ named, stdin }) => [schemaJson(stdin, (l) => claudeSchemaParts(l, named.id))],
  "toolschema-codex": ({ named, stdin }) => [schemaJson(stdin, (l) => codexSchemaParts(l, named.id))],
  // locate.sh held: each record's sessionId (paths on stdin), as jq -r '.sessionId // empty'.
  // Its paths come NUL-separated, so a folder name with a newline stays one path.
  "session-ids": ({ stdin }) => stdin.split("\0").filter((f) => f !== "").flatMap((f) => {
    const t = readText(f);
    if (t === null) return [];
    let vs;
    try { vs = values(t); } catch { return []; }
    const out = [];
    for (const v of vs) {
      const id = opt(() => get(v, "sessionId"));
      if (id === NONE) break;
      if (truthy(id)) out.push(tostr(id));
    }
    return out;
  }),
  // locate.sh codex-meta: each file's first line, its folder, start, originator and subagent mark.
  "codex-meta": ({ rest }) => rest.flatMap((f) => {
    let st;
    try { st = fs.statSync(f); } catch { return []; }
    if (!st.isFile()) return [];
    const line = firstLineOfFile(f);
    if (line === null) return [];
    let v;
    try { v = JSON.parse(line); } catch { return []; }
    const r = opt(() => {
      const p = get(v, "payload");
      const src = get(p, "source");
      return { path: f, mtime: Math.floor(st.mtimeMs / 1000) * 1000, cwd: alt(() => get(p, "cwd"), () => null),
        ts: alt(() => get(p, "timestamp"), () => get(v, "timestamp"), () => null), origin: alt(() => get(p, "originator"), () => null),
        sub: (isObj(src) && has(src, "subagent")) || get(p, "thread_source") === "subagent" };
    });
    return r === NONE ? [] : [JSON.stringify(r)];
  }),
  // locate.sh claude-bg: each live-able bg record as pid, session id and name, tab separated.
  "claude-bg": ({ rest }) => rest.flatMap((f) => {
    try { if (!fs.statSync(f).isFile()) return []; } catch { return []; }
    const t = readText(f);
    if (t === null) return [];
    let vs;
    try { vs = values(t); } catch { return []; }
    const out = [];
    for (const v of vs) {
      const r = opt(() => (get(v, "kind") === "bg" && alt(() => get(v, "sessionId"), () => "") !== "" ? [tostr(alt(() => get(v, "pid"), () => 0)), get(v, "sessionId"), alt(() => get(v, "name"), () => "")] : null));
      if (r === NONE) break;
      if (r) out.push(r.map(tsv).join("\t"));
    }
    return out;
  }),
  // locate.sh pi-label: a session_info line's name (jq -r '.name // empty').
  "pi-name": ({ stdin }) => inputLines(stdin).flatMap((line) => {
    let v;
    try { v = JSON.parse(line); } catch { return []; }
    const n = opt(() => get(v, "name"));
    return truthy(n) ? [tostr(n)] : [];
  }),
  // locate.sh pi-label: the first prompt's text, 100 characters.
  "pi-first": ({ stdin }) => inputLines(stdin).flatMap((line) => {
    let v;
    try { v = JSON.parse(line); } catch { return []; }
    const r = opt(() => {
      const c = get(v, "message", "content");
      const t = typeof c === "string" ? c : join(each(c).filter((b) => get(b, "type") === "text").map((b) => get(b, "text")), " ");
      return slice(typeof t === "string" ? piTyped(t) : t, 0, 100);
    });
    return r === NONE ? [] : [tostr(r)];
  }),
  // locate.sh cursor-label: a prompt event's text on one line, 100 characters.
  "cursor-title": ({ stdin }) => inputLines(stdin).flatMap((line) => {
    let v;
    try { v = JSON.parse(line); } catch { return []; }
    if (!isObj(v) || v.k !== "p") return [];
    const r = opt(() => slice(gsub(get(v, "t"), WS_RUN, " "), 0, 100));
    return r === NONE ? [] : [tostr(r)];
  }),
};

// The line filters extract.sh and calls.sh run in perl before jq, for a machine without perl.
// They work on bytes, as perl does under LC_ALL=C: a line is read as Latin-1, so every byte is
// one character and goes out as the same byte. The input is read a piece at a time, since a
// transcript can be larger than one string may be.
function eachByteLine(onLine) {
  const buf = Buffer.alloc(1 << 20);
  let carry = [];
  for (;;) {
    let n;
    try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) {
      if (e.code === "EAGAIN") continue;
      if (e.code === "EOF") break;
      throw e;
    }
    if (n === 0) break;
    let from = 0;
    for (let nl = buf.indexOf(10, 0); nl !== -1 && nl < n; nl = buf.indexOf(10, from)) {
      carry.push(Buffer.from(buf.subarray(from, nl + 1)));
      onLine((carry.length === 1 ? carry[0] : Buffer.concat(carry)).toString("latin1"));
      carry = [];
      from = nl + 1;
    }
    if (from < n) carry.push(Buffer.from(buf.subarray(from, n)));
  }
  if (carry.length) onLine(Buffer.concat(carry).toString("latin1"));
}
const X_ID = /"tool_use_id":"([0-9A-Za-z_.:|-]{1,200})"/g;
const X_TS = /"timestamp":"(\d{4}-\d\d-\d\dT[0-9:.]{1,20}Z?)"/;
const X_TEXT = /"content":(?:"|\[\{"type":"text","text":")((?:[^"\\]|\\[^\n]){0,600})/;
const X_HALF = /(?<!\\)((?:\\\\)*)\\u(?:[dD][89abAB][0-9A-Fa-f]{2}|[0-9A-Fa-f]{0,3})$/;
const PI_ID = /"toolCallId":"([0-9A-Za-z_.:|+/=-]{1,1000})"/;
const PI_RESULT = /^\{"type":"message",(?:"(?:id|parentId|timestamp)":(?:null|"[^"]*"),)*"message":\{"role":"toolResult"/;
const PI_ERR = /^"isError":(true|false)(?:,"durationMs":(\d{1,15}(?:\.\d{1,20})?))?,"timestamp":\d{1,20}(?:(,"nestedCalls":\{"calls":)|\}\}[\r\n]*$)/;
const AGY_TYPE = /"type":"([^"\\]*)"/;
const AGY_TIMES = /"content":"((?:(?:Created|Completed) At: [0-9T:.Z+-]{1,40}(?:\\n|(?=")))+)/;
const BYTES = {
  // extract.sh, Claude Code: a result line becomes a short "_x" line (its time, its calls'
  // ids, is_error, and for one call the first 600 characters of its text as written).
  "pre-claude": () => (l) => {
    if (!l.includes('"type":"tool_result"') || l.includes('"agentId":"')) return l;
    const ids = [...l.matchAll(X_ID)].map((m) => m[1]);
    if (!ids.length) return "";
    const ts = X_TS.exec(l);
    let o = "";
    const m = ids.length === 1 ? X_TEXT.exec(l) : null;
    if (m) {
      let t = m[1];
      // Cut before its end: a character, an escape or half a surrogate pair cut there is dropped.
      if (l[m.index + m[0].length] !== '"') {
        t = t.replace(/[\xC0-\xFF][\x80-\xBF]*$/, "");
        while (X_HALF.test(t)) t = t.replace(X_HALF, "$1");
      }
      o = `,"o":"${t}"`;
    }
    return `{"type":"_x","ts":${ts ? `"${ts[1]}"` : "null"},"ids":[${ids.map((i) => `"${i}"`).join(",")}],"err":${l.includes('"is_error":true')}${o}}\n`;
  },
  // extract.sh, Pi: a toolResult line becomes a short "_x" line (its time, its call's id, isError,
  // how long the call ran, and the first 600 characters of its text as written), where the
  // message's role and its end stand as Pi writes them (extract.sh says when its isError is
  // surely the message's own). Another line stays whole.
  "pre-pi": () => (l) => {
    if (!PI_RESULT.test(l)) return l;
    const i = l.lastIndexOf('"isError":');
    const end = i < 0 ? null : PI_ERR.exec(l.slice(i, i + 200));
    if (!end || (end[3] && l.indexOf('"isError":') !== i)) return l;
    const id = PI_ID.exec(l);
    if (!id) return "";
    const ts = X_TS.exec(l);
    let o = "";
    const m = X_TEXT.exec(l);
    if (m) {
      let t = m[1];
      if (l[m.index + m[0].length] !== '"') {
        t = t.replace(/[\xC0-\xFF][\x80-\xBF]*$/, "");
        while (X_HALF.test(t)) t = t.replace(X_HALF, "$1");
      }
      o = `,"o":"${t}"`;
    }
    return `{"type":"_x","ts":${ts ? `"${ts[1]}"` : "null"},"ids":["${id[1]}"],"err":${end[1]}${end[2] ? `,"ms":${end[2]}` : ""}${o}}\n`;
  },
  // extract.sh and calls.sh, Codex (core/codex-lines.pl).
  "pre-codex": codexLines.pre,
  "pick-codex": codexLines.pick,
  // extract.sh, Antigravity: a tool's step becomes a short "_x" line, its output left out.
  "pre-agy": () => (l) => {
    const y = AGY_TYPE.exec(l)?.[1];
    if (y !== "GENERIC" && y !== "CODE_ACTION") return l;
    const n = /"step_index":(\d+)/.exec(l);
    if (!n) return "";
    const at = /"created_at":"([0-9T:.Z+-]{1,40})"/.exec(l);
    const h = AGY_TIMES.exec(l);
    return `{"type":"_x","step_index":${n[1]},"status":"${/"status":"([A-Za-z_]{1,40})"/.exec(l)?.[1] ?? ""}","created_at":${at ? `"${at[1]}"` : "null"},"content":"${h ? h[1] : ""}"}\n`;
  },
  // calls.sh: the lines that name one of the ids in IDS, and are no longer than
  // THREADS_LINE_MAX bytes when that is set.
  "pick-ids": (_args, env) => {
    const ids = (env.IDS ?? "").split(/\s+/).filter(Boolean);
    const max = Number(env.THREADS_LINE_MAX) || 9e18;
    return (l) => ((!ids.length || ids.some((i) => l.includes(i))) && l.length <= max ? l : "");
  },
};
function runBytes(name, args, env) {
  const f = BYTES[name](args, env);
  let out = [];
  let size = 0;
  const flush = () => { if (size) fs.writeSync(1, Buffer.from(out.join(""), "latin1")); out = []; size = 0; };
  eachByteLine((l) => {
    const r = f(l);
    if (r === "") return;
    out.push(r);
    size += r.length;
    if (size > 1 << 20) flush();
  });
  flush();
}

function main() {
  const [name, ...argv] = process.argv.slice(2);
  if (BYTES[name]) return runBytes(name, argv, process.env);
  const { named, rest } = argsOf(argv);
  const needsStdin = PER_LINE[name] || ["raw", "session-ids", "pi-name", "pi-first", "cursor-title", "toolschema-claude", "toolschema-codex"].includes(name);
  if (!PER_LINE[name] && !OTHER[name]) { process.stderr.write(`nojq: no program ${name}\n`); process.exit(2); }
  const stdin = needsStdin ? fs.readFileSync(0, "utf8") : "";
  if (PER_LINE[name]) {
    const { out, errors, code } = runLines(name, stdin, named);
    if (out.length) process.stdout.write(`${out.join("\n")}\n`);
    for (const e of errors) process.stderr.write(`${e}\n`);
    process.exitCode = code;
    return;
  }
  const out = OTHER[name]({ rest: rest.filter((a) => !a.startsWith("-") || a === "-"), named, stdin });
  if (out.length) process.stdout.write(`${out.join("\n")}\n`);
}

module.exports = { runLines, OTHER, PER_LINE, BYTES, JqError, written, piTyped, codexBrief };
if (require.main === module) main();
