// agent-threads: the definition of the tool a call used, as the Inspector's Schema tab shows it.
// Pure data: core/toolschema.sh reads it from the transcript, schemaview.js draws it.
import { num } from "./usage.js";

// The agents that write their tools' definitions into the session. OpenCode, Pi, Cursor and
// Antigravity keep none there.
const KEEPS = new Set(["claude", "codex"]);
export const mayKeepSchema = (harness) => KEEPS.has(harness ?? "claude");

// How many characters of the description are drawn at first (Show more draws the rest, up to
// DESC_PAGE and then four times as many), so the parameters are in view under a long one.
export const DESC_FIRST = 300;
export const DESC_PAGE = 24000;
// How many parameters are listed, how deep, and how many of a parameter's allowed values.
export const PARAMS_MAX = 200;
const DEPTH_MAX = 4;
const VALUES_MAX = 12;
// How much of one parameter's own description is drawn, and of a custom tool's input format.
const PARAM_TEXT = 1000;
const FORMAT_TEXT = 8000;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x : []);
// A number as the schema has it (num alone rounds).
const figure = (n) => (Number.isInteger(n) ? num(n) : String(n));
const short = (y) => { const x = typeof y === "string" ? y.slice(0, 200) : y; const s = JSON.stringify(x) ?? ""; return s.length > 80 ? `${s.slice(0, 79)}…` : s; };

// What toolschema.sh printed, or an error where it is not one of its answers.
export function parseSchema(out) {
  const o = JSON.parse(String(out).trim());
  if (o?.k === "none") return { none: true };
  if (o?.k !== "schema" || typeof o.name !== "string") throw new Error("toolschema.sh: no answer");
  return { name: o.name, ns: o.ns ?? null, text: String(o.d ?? "").trim(), cut: o.dlen > Array.from(String(o.d ?? "")).length,
    ...paramRows(o.s), format: formatOf(o.f), big: o.big === true, after: o.after === true };
}
export const parseHas = (out) => JSON.parse(String(out).trim())?.has === true;

// A schema comes from whoever wrote the tool, so reading one has a budget: how many of its parts
// are looked at in all. A few hundred bytes that refer to themselves over and over could
// otherwise take minutes. Past it, what is left out is said (cut).
// Allowed values have one of their own, in values and characters compared: a list of hundreds
// (time zones, currencies) on many parameters is ordinary.
const PARTS_MAX = 20000;
const VALUES_READ = 3000000;
const reader = (root) => ({ root, left: PARTS_MAX, values: VALUES_READ, cut: false });
const spend = (rd, n) => { rd.values -= n; if (rd.values < 0) rd.cut = true; return rd.values >= 0; };
const sizeOf = (values) => values.reduce((n, x) => n + (typeof x === "string" ? x.length + 1 : 20), 0);

// Two parts that both hold, as one: the words of b, and of a limit both have the narrower one.
const LEAST = ["minimum", "exclusiveMinimum", "minLength", "minItems"];
const MOST = ["maximum", "exclusiveMaximum", "maxLength", "maxItems"];
function join(a, b, rd) {
  rd.left -= Object.keys(a).length + Object.keys(b).length;
  const out = { ...a, ...b };
  for (const k of LEAST) if (typeof a[k] === "number" && typeof b[k] === "number") out[k] = Math.max(a[k], b[k]);
  for (const k of MOST) if (typeof a[k] === "number" && typeof b[k] === "number") out[k] = Math.min(a[k], b[k]);
  if (list(a.enum).length && list(b.enum).length) {
    const has = spend(rd, sizeOf(a.enum) + sizeOf(b.enum)) ? new Set(b.enum.map((x) => JSON.stringify(x))) : null;
    if (has) out.enum = a.enum.filter((x) => has.has(JSON.stringify(x)));
    else delete out.enum;
  }
  if (a.type && b.type) {
    const of = [b.type].flat();
    const both = [a.type].flat().flatMap((x) => (of.includes(x) ? [x] : x === "number" && of.includes("integer") ? ["integer"] : x === "integer" && of.includes("number") ? [x] : []));
    if (both.length) out.type = both.length === 1 ? both[0] : both;
  }
  if (typeof a.pattern === "string" && typeof b.pattern === "string" && a.pattern !== b.pattern) out.pattern = `${a.pattern} and ${b.pattern}`;
  return out;
}
// A part with its references followed ("#/$defs/Item") and what allOf adds joined in, the words
// beside them kept. Its properties stay where they are (fieldsOf reads them). null for what is no
// schema object, or past the budget.
function part(node, rd, depth = 0) {
  if (!isObj(node)) return null;
  if (rd.left <= 0 || depth > 8) { rd.cut = true; return null; }
  rd.left--;
  let n = node;
  for (let i = 0; i < 8 && typeof n.$ref === "string"; i++) {
    let to = n.$ref.startsWith("#") ? rd.root : null;
    for (const k of n.$ref.split("/").slice(1)) { const key = k.replace(/~1/g, "/").replace(/~0/g, "~"); to = isObj(to) && Object.hasOwn(to, key) ? to[key] : null; }
    if (!isObj(to)) break;
    const { $ref: _ref, ...beside } = n;
    // Names beside a reference add to those of what it names, as in allOf.
    if (["properties", "required", "allOf"].some((k) => Object.hasOwn(beside, k))) { n = { allOf: [to, beside] }; break; }
    n = join(to, beside, rd);
  }
  // Its ways count too: whoever reads this part looks at each of them.
  rd.left -= list(n.allOf).length + list(n.anyOf).length + list(n.oneOf).length;
  if (!list(n.allOf).length) return n;
  let out = {};
  for (const x of n.allOf) {
    const { properties: _p, required: _r, allOf: _a, ...rest } = part(x, rd, depth + 1) ?? {};
    out = join(out, rest, rd);
  }
  return join(out, n, rd);
}
// The ways a value may be, where the schema gives a choice (anyOf, oneOf). true is any value.
const choices = (n, rd) => [...list(n.anyOf), ...list(n.oneOf)].map((x) => (x === true ? {} : part(x, rd))).filter(Boolean);
const isNull = (n) => n.type === "null" || (Object.hasOwn(n, "const") && n.const === null);
const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);

// A parameter's type in words: "string", "string or null", "list of objects".
function wordsOf(node, rd, depth = 0) {
  const n = part(node, rd);
  if (!n || depth > DEPTH_MAX) return "any";
  const kinds = Array.isArray(n.type) ? n.type.filter((x) => typeof x === "string") : typeof n.type === "string" ? [n.type] : [];
  const one = (k) => {
    if (k !== "array") return k;
    const of = isObj(n.items) ? wordsOf(n.items, rd, depth + 1) : "any";
    return of === "any" ? "list" : `list of ${of.includes(" or ") ? `(${of})` : of.replace(/^(\w+)/, (w) => (w === "list" ? "lists" : `${w}s`))}`;
  };
  if (kinds.length) return [...new Set(kinds.map(one))].join(" or ");
  const some = choices(n, rd);
  if (some.length) {
    const words = new Set(some.flatMap((x) => wordsOf(x, rd, depth + 1).split(" or ")));
    return words.has("any") ? "any" : [...words].join(" or ");
  }
  if (isObj(n.properties)) return "object";
  if (list(n.enum).length) return !spend(rd, n.enum.length) ? "any" : [...new Set(n.enum.map(kindOf))].join(" or ");
  return Object.hasOwn(n, "const") ? kindOf(n.const) : "any";
}
export const typeOf = (node, root = node) => wordsOf(node, reader(root));

// The parameters an object has: { props: name to schema, need: the required names, from: the
// properties read }. A list has its items' ones. allOf adds up. Of a choice every way's are listed,
// and only a name every way requires is required; one that several ways have is any of theirs.
// null for what can be no object.
function fieldsOf(node, rd, depth = 0) {
  const n = node === true ? {} : part(node, rd);
  if (!n || depth > DEPTH_MAX) return null;
  const kinds = [n.type].flat().filter((x) => typeof x === "string");
  if (kinds.length && !kinds.includes("object") && !kinds.includes("array")) return null;
  const props = new Map();
  const need = new Set(list(n.required).filter((k) => typeof k === "string"));
  const from = [];
  if (isObj(n.properties)) {
    from.push(n.properties);
    for (const [k, v] of Object.entries(n.properties)) { rd.left--; props.set(k, v); }
  }
  for (const x of list(n.allOf)) {
    const f = fieldsOf(x, rd, depth + 1);
    if (!f) continue;
    from.push(...f.from);
    for (const [k, v] of f.props) if (!props.has(k)) props.set(k, v);
    for (const k of f.need) need.add(k);
  }
  const ways = [...list(n.anyOf), ...list(n.oneOf)].map((x) => fieldsOf(x, rd, depth + 1)).filter(Boolean);
  if (ways.length) {
    const seen = new Map();
    for (const w of ways) { from.push(...w.from); for (const [k, v] of w.props) { rd.left--; seen.set(k, [...(seen.get(k) ?? []), v]); } }
    for (const [k, vs] of seen) if (!props.has(k)) props.set(k, vs.length > 1 ? { anyOf: vs, ...(typeof vs[0]?.description === "string" ? { description: vs[0].description } : {}) } : vs[0]);
    for (const k of ways[0].need) if (ways.every((w) => w.need.has(k))) need.add(k);
  }
  return !from.length && isObj(n.items) ? fieldsOf(n.items, rd, depth + 1) : { props, need, from };
}
// A part whose choice has one way beside null, as that way: the type says the null.
function soleWay(n, rd) {
  if (!n) return n;
  const ways = choices(n, rd).filter((x) => !isNull(x));
  if (ways.length !== 1) return n;
  const { anyOf: _a, oneOf: _o, ...rest } = n;
  return join(ways[0], rest, rd);
}
// The values a parameter is held to, or null where any other is allowed too: its enum or const,
// or those of every way it may be (null aside, which the type says).
function valuesOf(n, rd, depth = 0) {
  if (Object.hasOwn(n, "const")) return [n.const];
  if (list(n.enum).length) return !depth || spend(rd, n.enum.length) ? n.enum : null;
  if (depth > DEPTH_MAX) return null;
  const ways = choices(n, rd).filter((x) => !isNull(x)).map((x) => valuesOf(x, rd, depth + 1));
  return ways.length && ways.every(Boolean) ? [...new Set(ways.flat())] : null;
}
// Whether an object's names are held to some form. A name is a string, so that type holds nothing.
const namesHeld = (n) => isObj(n.propertyNames) && Object.keys(n.propertyNames).some((k) => !["type", "title", "description", "$schema"].includes(k));
const named = (values) => `${values.slice(0, VALUES_MAX).map(short).join(", ")}${values.length > VALUES_MAX ? ` and ${num(values.length - VALUES_MAX)} more` : ""}`;
// What else holds for a value, in one line: its allowed values, its default, its limits.
function limits(part0, rd) {
  const n = soleWay(part0, rd);
  const out = [];
  const own = valuesOf(n, rd);
  // A list whose items are held to some values.
  const item = !own && isObj(n.items) && [n.type ?? "array"].flat().every((x) => x === "array" || x === "null") ? soleWay(part(n.items, rd), rd) : null;
  const some = own ?? (item ? valuesOf(item, rd) : null);
  const orNull = some && choices(own ? part0 : (part(n.items, rd) ?? {}), rd).some(isNull) && !some.includes(null) ? " or null" : "";
  if (some?.length === 1) out.push(`${own ? "Always" : "Each"} ${short(some[0])}${orNull}`);
  else if (some) out.push(`${own ? "One of" : "Each one of"} ${named(some)}${orNull}`);
  if (Object.hasOwn(n, "default")) out.push(`Default ${typeof n.default === "number" ? figure(n.default) : short(n.default)}`);
  // unit: "character" or "item", whose least is worth a word only from 1 on. A whole number's
  // own largest and smallest are no limits.
  const span = (lo, hi, unit = "") => {
    const a = typeof lo === "number" && lo > Number.MIN_SAFE_INTEGER && (!unit || lo > 0) ? lo : null;
    const b = typeof hi === "number" && hi < Number.MAX_SAFE_INTEGER ? hi : null;
    const of = (v) => (unit ? ` ${unit}${v === 1 ? "" : "s"}` : "");
    if (a !== null && b !== null) out.push(a === b ? `Exactly ${figure(a)}${of(a)}` : `${figure(a)} to ${figure(b)}${of(b)}`);
    else if (a !== null) out.push(`At least ${figure(a)}${of(a)}`);
    else if (b !== null) out.push(`At most ${figure(b)}${of(b)}`);
  };
  span(n.minimum, n.maximum);
  if (typeof n.exclusiveMinimum === "number" && n.exclusiveMinimum > Number.MIN_SAFE_INTEGER) out.push(`More than ${figure(n.exclusiveMinimum)}`);
  if (typeof n.exclusiveMaximum === "number" && n.exclusiveMaximum < Number.MAX_SAFE_INTEGER) out.push(`Less than ${figure(n.exclusiveMaximum)}`);
  span(n.minLength, n.maxLength, "character");
  span(n.minItems, n.maxItems, "item");
  if (typeof n.format === "string" && n.format) out.push(`Format ${n.format.slice(0, 80)}`);
  if (typeof n.pattern === "string" && n.pattern) out.push(`Pattern ${n.pattern.length > 80 ? `${n.pattern.slice(0, 79)}…` : n.pattern}`);
  // A map: names of the caller's own choice, or of a few or a form set there, each with a value
  // of one type.
  if (isObj(n.additionalProperties) && !isObj(n.properties)) {
    const of = wordsOf(n.additionalProperties, rd);
    const few = isObj(n.propertyNames) ? valuesOf(part(n.propertyNames, rd) ?? {}, rd) : null;
    out.push(`${few ? `Names ${named(few)}` : namesHeld(n) ? "Names of a set form" : "Any names"}${of === "any" || n.patternProperties ? "" : `, each with ${of}`}`);
  }
  return out.join(" · ");
}
// The parameters of a JSON Schema as rows, in the schema's order, those of an object right
// under it: { params: [{ name, type, need, text, limits, depth }], more, open, deep, over }. more: how
// many were left out past PARAMS_MAX. open: "any" where the tool takes parameters of any name,
// "form" where of names of some form. deep: some were left out for standing too deep. over: the
// budget ended before the schema did.
export function paramRows(schema) {
  const rd = reader(schema);
  const params = [];
  let more = 0;
  let deep = false;
  // owed: places kept for the parameters that still come after the one these stand under.
  const walk = (f, depth, path, owed) => {
    // A name that is required and nowhere described is listed too.
    const all = [...f.props, ...(f.props.size ? [...f.need].filter((k) => !f.props.has(k)).map((k) => [k, {}]) : [])];
    for (const [i, [name, raw]] of all.entries()) {
      if (params.length >= PARAMS_MAX - owed) { more++; continue; }
      const p = part(raw, rd) ?? {};
      const text = typeof p.description === "string" ? p.description.trim() : "";
      const head = headOf(text, PARAM_TEXT);
      params.push({ name, type: wordsOf(p, rd), need: f.need.has(name), text: head.length < text.length ? `${head}…` : text, limits: limits(p, rd), depth });
      const own = fieldsOf(p, rd);
      // A schema that holds itself is listed once.
      if (!own?.props.size || own.from.every((x) => path.includes(x))) continue;
      if (depth >= DEPTH_MAX) deep = true;
      else walk(own, depth + 1, [...path, ...own.from], owed + all.length - i - 1);
    }
  };
  const top = fieldsOf(schema, rd);
  if (top) walk(top, 0, top.from, 0);
  const o = part(schema, rd) ?? {};
  return { params, more, deep, over: rd.cut, open: params.length ? null : namesHeld(o) ? "form" : o.additionalProperties === true || isObj(o.additionalProperties) ? "any" : isObj(o.patternProperties) ? "form" : null };
}
// A Codex custom tool takes one text, not parameters: how that text is written.
function formatOf(f) {
  if (!isObj(f)) return null;
  const kind = [f.type, f.syntax].filter((x) => typeof x === "string").join(", ");
  const text = typeof f.definition === "string" ? f.definition.trim() : "";
  const head = headOf(text, FORMAT_TEXT);
  return { kind: kind || "text", text: head.length < text.length ? `${head}…` : text };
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
  if (v.more) lines.push(`Only ${num(PARAMS_MAX)} of the parameters are listed`);
  if (v.deep) lines.push("Some parameters stand too deep to list");
  if (v.over) lines.push("This definition is too large to list in full");
  const none = v.params.length || v.format || v.big ? null : v.open === "any" ? "Any name is allowed" : v.open ? "Names of a set form are allowed" : "None listed";
  return { tool: v, heading: v.format ? "Input format" : "Parameters", none, lines };
}
