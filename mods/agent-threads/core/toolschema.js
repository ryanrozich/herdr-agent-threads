// agent-threads: the definition of the tool a call used, as the Inspector's Schema tab shows it.
// Pure data: core/toolschema.sh reads it from the transcript, schemaview.js draws it.
import { num } from "./usage.js";

// The agents that write their tools' definitions into the session. OpenCode, Pi, Cursor and
// Antigravity keep none there.
const KEEPS = new Set(["claude", "codex"]);
export const mayKeepSchema = (harness) => KEEPS.has(harness ?? "claude");

// How many characters of the description are drawn at first (Show more draws the rest, up to
// DESC_PAGE and then four times as many), so the parameters are in view under a long one.
export const DESC_FIRST = 600;
export const DESC_PAGE = 24000;
// How many parameters are listed, how deep, and how many of a parameter's allowed values.
export const PARAMS_MAX = 200;
const DEPTH_MAX = 4;
const VALUES_MAX = 12;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x : []);
const short = (x) => { const s = JSON.stringify(x) ?? ""; return s.length > 80 ? `${s.slice(0, 79)}…` : s; };

// What toolschema.sh printed, or an error where it is not one of its answers.
export function parseSchema(out) {
  const o = JSON.parse(String(out).trim());
  if (o?.k === "none") return { none: true };
  if (o?.k !== "schema" || typeof o.name !== "string") throw new Error("toolschema.sh: no answer");
  return { name: o.name, ns: o.ns ?? null, text: String(o.d ?? "").trim(), cut: o.dlen > Array.from(String(o.d ?? "")).length,
    ...paramRows(o.s), format: formatOf(o.f), big: o.big === true, after: o.after === true };
}
export const parseHas = (out) => JSON.parse(String(out).trim())?.has === true;

// A reference inside the schema ("#/$defs/Item") followed to what it names, with the words
// beside the reference kept.
function deref(node, root) {
  let n = node;
  for (let i = 0; i < 8 && isObj(n) && typeof n.$ref === "string"; i++) {
    let to = n.$ref.startsWith("#/") ? root : null;
    if (to) for (const k of n.$ref.slice(2).split("/")) { const key = k.replace(/~1/g, "/").replace(/~0/g, "~"); to = isObj(to) && Object.hasOwn(to, key) ? to[key] : null; }
    if (!isObj(to)) return n;
    const { $ref: _ref, ...beside } = n;
    n = { ...to, ...beside };
  }
  return n;
}
// The ways a value may be, where the schema gives a choice (anyOf, oneOf).
const choices = (n, root) => [...list(n.anyOf), ...list(n.oneOf)].map((x) => deref(x, root)).filter(isObj);
// A parameter's type in words: "string", "string or null", "list of objects".
export function typeOf(node, root = node, depth = 0) {
  const n = deref(node, root);
  if (!isObj(n) || depth > DEPTH_MAX) return "any";
  const kinds = Array.isArray(n.type) ? n.type : typeof n.type === "string" ? [n.type] : [];
  const one = (k) => {
    if (k !== "array") return k;
    const of = isObj(n.items) ? typeOf(n.items, root, depth + 1) : "any";
    return of === "any" ? "list" : `list of ${of.includes(" or ") ? `(${of})` : of.replace(/^(\w+)/, (w) => (w === "list" ? "lists" : `${w}s`))}`;
  };
  if (kinds.length) return [...new Set(kinds.map(one))].join(" or ");
  const some = choices(n, root);
  if (some.length) return [...new Set(some.map((x) => typeOf(x, root, depth + 1)))].join(" or ");
  if (isObj(n.properties)) return "object";
  if (list(n.enum).length) return [...new Set(n.enum.map((v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v)))].join(" or ");
  if (Object.hasOwn(n, "const")) return n.const === null ? "null" : typeof n.const;
  return "any";
}
// The object whose own parameters a parameter has: itself, a list's items, or the only choice
// that is one.
function inner(node, root, depth = 0) {
  const n = deref(node, root);
  if (!isObj(n) || depth > DEPTH_MAX) return null;
  if (isObj(n.properties)) return n;
  if (isObj(n.items)) return inner(n.items, root, depth + 1);
  const some = choices(n, root).map((x) => inner(x, root, depth + 1)).filter(Boolean);
  return some.length === 1 ? some[0] : null;
}
// What else holds for a value, in one line: its allowed values, its default, its limits.
function limits(n, root) {
  const at = isObj(n.items) && !list(n.enum).length ? deref(n.items, root) : n;
  const out = [];
  const some = [n, at, ...choices(n, root)].map((x) => list(x?.enum)).find((x) => x.length) ?? [];
  if (some.length) out.push(`One of ${some.slice(0, VALUES_MAX).map(short).join(", ")}${some.length > VALUES_MAX ? ` and ${num(some.length - VALUES_MAX)} more` : ""}`);
  if (Object.hasOwn(n, "const")) out.push(`Always ${short(n.const)}`);
  if (Object.hasOwn(n, "default")) out.push(`Default ${short(n.default)}`);
  const span = (lo, hi, unit) => {
    const a = typeof lo === "number" ? num(lo) : null;
    const b = typeof hi === "number" && hi < Number.MAX_SAFE_INTEGER ? num(hi) : null;
    if (a && b) out.push(a === b ? `Exactly ${a}${unit}` : `${a} to ${b}${unit}`);
    else if (a && lo > 0) out.push(`At least ${a}${unit}`);
    else if (b) out.push(`At most ${b}${unit}`);
  };
  span(n.minimum, n.maximum, "");
  if (typeof n.exclusiveMinimum === "number" && n.exclusiveMinimum > Number.MIN_SAFE_INTEGER) out.push(`More than ${num(n.exclusiveMinimum)}`);
  if (typeof n.exclusiveMaximum === "number" && n.exclusiveMaximum < Number.MAX_SAFE_INTEGER) out.push(`Less than ${num(n.exclusiveMaximum)}`);
  span(n.minLength, n.maxLength, " characters");
  span(n.minItems, n.maxItems, " items");
  return out.join(" · ");
}
// The parameters of a JSON Schema as rows, in the schema's order, those of an object right
// under it: { params: [{ name, type, need, text, limits, depth }], more, open }. more: how many
// were left out past PARAMS_MAX. open: the tool takes parameters of any name.
export function paramRows(schema) {
  const params = [];
  let more = 0;
  const walk = (node, depth, path) => {
    const o = inner(node, schema);
    if (!o || depth > DEPTH_MAX || path.includes(o.properties)) return;
    const need = new Set(list(o.required));
    for (const [name, raw] of Object.entries(o.properties)) {
      if (params.length >= PARAMS_MAX) { more++; continue; }
      const n = deref(raw, schema);
      const p = isObj(n) ? n : {};
      params.push({ name, type: typeOf(p, schema), need: need.has(name), text: typeof p.description === "string" ? p.description.trim() : "", limits: limits(p, schema), depth });
      walk(p, depth + 1, [...path, o.properties]);
    }
  };
  if (isObj(schema)) walk(schema, 0, []);
  return { params, more, open: isObj(schema) && !params.length && schema.additionalProperties !== false && schema.additionalProperties !== undefined };
}
// A Codex custom tool takes one text, not parameters: how that text is written.
function formatOf(f) {
  if (!isObj(f)) return null;
  const kind = [f.type, f.syntax].filter((x) => typeof x === "string").join(", ");
  return { kind: kind || "text", text: typeof f.definition === "string" ? f.definition.trim() : "" };
}

// The description's first `n` characters, ended at a line or a word where one is near.
export function headOf(text, n) {
  if (text.length <= n) return text;
  const s = text.slice(0, n);
  const line = s.lastIndexOf("\n");
  const word = s.lastIndexOf(" ");
  const at = line > n * 0.6 ? line : word > n * 0.6 ? word : n - (/[\uD800-\uDBFF]$/.test(s) ? 1 : 0);
  return s.slice(0, at).trimEnd();
}
// The tab's words for a read's entry { st, tool } (null: not read yet): { note } alone while
// there is nothing to show, else { tool, heading, lines } with one dim line for each thing a
// person should know of the definition.
export function schemaView(e, on = null) {
  if (e?.st === "err") return { note: on ? `The tool's definition could not be read on ${on}` : "The tool's definition could not be read", retry: true };
  if (e?.st !== "ok") return { note: "Reading…" };
  if (e.tool.none) return { note: "This session keeps no definition of this tool" };
  const v = e.tool;
  const lines = [];
  if (v.after) lines.push("Written to the session after this call");
  if (v.cut) lines.push("Only the start of the description was read");
  if (v.big) lines.push("The definition is too large to show");
  if (v.more) lines.push(`${num(v.more)} more parameters are not listed`);
  const none = v.params.length || v.format || v.big ? null : v.open ? "Takes parameters of any name" : "No parameters";
  return { tool: v, heading: v.format ? "Input format" : "Parameters", none, lines };
}
