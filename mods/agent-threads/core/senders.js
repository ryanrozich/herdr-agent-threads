// Sender rules, with no Herdr in them: the rules a settings file's "senders" list gives
// (parseSenders), the checks a rule's pattern must pass (patternShape, senderCost), and the
// count of the turns a rule marks (countSender). The mod (settings.js, which hands these on
// under the same names) and the session server (server/index.js) both read rules here, so a
// prompt is marked the same in both. turns.js marks a turn by them (ruleSender, markTurn).
import { RULE_TEXT, ruleSender, typedTurn } from "./turns.js";

export const MAX_RULES = 20;
export const EXAMPLE_MAX = 200;

// The pattern shapes that can take exponential time on a near miss, or null: a quantified
// group that holds a quantifier ("(a+)+", "(.*)*", "(\w+){2,}"), or one that holds an
// alternation, whose branches can overlap ("(a|aa)+", "(?:x|\w)*").
export function riskyShape(p) {
  const stack = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "\\") { i++; if (stack.length && /[dDwWsS]/.test(p[i] ?? "") && /[+*{]/.test(p[i + 1] ?? "")) stack[stack.length - 1].q = true; continue; }
    // In JavaScript "[]" and "[^]" are whole classes: a "]" right after "[" or "[^" ends it.
    if (c === "[") { let j = i + 1; if (p[j] === "^") j++; while (j < p.length && p[j] !== "]") { if (p[j] === "\\") j++; j++; } i = j; if (stack.length && /[+*{]/.test(p[i + 1] ?? "")) stack[stack.length - 1].q = true; continue; }
    if (c === "(") { stack.push({ q: false, alt: false }); continue; }
    if (c === "|") { if (stack.length) stack[stack.length - 1].alt = true; continue; }
    if (c === ")") {
      const g = stack.pop() ?? { q: false, alt: false };
      const after = p.slice(i + 1);
      const outer = /^(\+|\*|\{\d*,\d*\}|\{\d{2,}\})/.test(after);
      if (g.q && outer) return "nested quantifier, as in (a+)+";
      if (g.alt && outer) return "alternation under a quantifier, as in (a|aa)+";
      if (stack.length && (g.q || outer)) stack[stack.length - 1].q = true;
      continue;
    }
    if (/[+*]/.test(c) || (c === "{" && /^\{\d*,?\d*\}/.test(p.slice(i)))) { if (stack.length) stack[stack.length - 1].q = true; }
  }
  return null;
}

// A rule's pattern compiled with flags, or why it is refused: over 200 characters, a
// backreference, a nested quantifier or an alternation under a quantifier (riskyShape), not
// valid, or matching empty text. { re } or { why }.
function patternShape(pattern, flags) {
  if (pattern.length > 200) return { why: "pattern over 200 characters" };
  if (/\\[1-9]|\\k</.test(pattern)) return { why: "backreferences are not allowed" };
  const risky = riskyShape(pattern);
  if (risky) return { why: risky };
  let re;
  try { re = new RegExp(pattern, flags); } catch { return { why: "pattern not valid" }; }
  for (const probe of ["", "a", "a b", "#1", " "]) {
    re.lastIndex = 0;
    const m = re.exec(probe);
    if (m && m[0] === "") return { why: "pattern matches empty text" };
  }
  return { re };
}

// The most work a sender pattern can take on one prompt, worked out from the pattern alone
// and never timed, so neither a slow machine nor a pause can change it. A regular
// expression with no backreference and no nested repeat (both refused before this) tries
// each way of splitting the text between its repeats at most once from each start: the
// count of those ways, bounded by the RULE_TEXT characters a rule ever sees, bounds its
// steps. { open, steps }: open is the number of open-ended repeats (*, + and {n,}); steps
// counts every place the matcher can stand at every part of the pattern, as if every
// character matched, so it is an upper bound. A lookahead or lookbehind is tried once each
// time it is reached and never backed into. Stops counting past stop, or 1e12.
export function senderCost(pattern, room = RULE_TEXT, stop = Infinity) {
  let i = 0;
  let open = 0;
  const p = pattern;
  // The pattern as a tree: { alt: [seq] }, a seq is a list of items, an item is
  // { kind: "char" | "start" | "zero" | "look" | "group", alt?, min, max }.
  const parseAlt = () => {
    const alt = [parseSeq()];
    while (p[i] === "|") { i++; alt.push(parseSeq()); }
    return alt;
  };
  const parseSeq = () => {
    const seq = [];
    while (i < p.length && p[i] !== "|" && p[i] !== ")") {
      const item = parseAtom();
      const q = /^(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/.exec(p.slice(i));
      if (q) {
        i += q[0].length;
        if (q[1]) { item.min = q[1] === "+" ? 1 : 0; item.max = q[1] === "?" ? 1 : Infinity; } else { item.min = Number(q[2]); item.max = q[3] ? (q[4] ? Number(q[4]) : Infinity) : item.min; }
        if (item.max === Infinity) open++;
      }
      seq.push(item);
    }
    return seq;
  };
  const parseAtom = () => {
    const c = p[i];
    if (c === "(") {
      const m = /^\(\?(?:[:=!]|<[=!]|<[A-Za-z_$][\w$]*>)/.exec(p.slice(i));
      const look = m && /^\(\?(?:[=!]|<[=!])$/.test(m[0]);
      i += m ? m[0].length : 1;
      const alt = parseAlt();
      i++; // ")"
      return { kind: look ? "look" : "group", alt, min: 1, max: 1 };
    }
    if (c === "[") {
      // "[]" (nothing) and "[^]" (any character) are whole classes in JavaScript.
      let j = i + 1;
      if (p[j] === "^") j++;
      while (j < p.length && p[j] !== "]") { if (p[j] === "\\") j++; j++; }
      i = j + 1;
      return { kind: "char", min: 1, max: 1 };
    }
    if (c === "\\") {
      const e = p[i + 1] ?? "";
      i += 2;
      if (e === "b" || e === "B") return { kind: "zero", min: 1, max: 1 };
      if (e === "u" && /^[0-9A-Fa-f]{4}/.test(p.slice(i))) i += 4;
      else if (e === "x" && /^[0-9A-Fa-f]{2}/.test(p.slice(i))) i += 2;
      else if (e === "c" && /^[A-Za-z]/.test(p[i] ?? "")) i++;
      return { kind: "char", min: 1, max: 1 };
    }
    i++;
    if (c === "^") return { kind: "start", min: 1, max: 1 };
    if (c === "$") return { kind: "zero", min: 1, max: 1 };
    return { kind: "char", min: 1, max: 1 };
  };
  const tree = parseAlt();
  const CAP = 1e12;
  const size = room + 1;
  const STOP = {};
  let spent = 0;
  const add = (n) => { spent = Math.min(CAP, spent + n); if (spent > stop) throw STOP; };
  const sum = (d) => { let s = 0; for (let x = 0; x < size; x++) s += d[x]; return Math.min(CAP, s); };
  const unit = () => { const d = new Float64Array(size); d[0] = 1; return d; };
  // The steps a group or lookaround takes once, from one place, kept apart from spent.
  const alone = (alt) => { const before = spent; const d = runAlt(alt, unit(), false); const c = spent - before; spent = before; return { d, c }; };
  // d[x]: the number of paths that stand x characters into the head. abs: x counts from the
  // head's start, so ^ keeps only 0 (inside a repeat it counts from where the repeat began).
  const runAlt = (alt, d, abs) => {
    if (alt.length === 1) return runSeq(alt[0], d, abs);
    const out = new Float64Array(size);
    for (const seq of alt) { const r = runSeq(seq, d, abs); for (let x = 0; x < size; x++) out[x] = Math.min(CAP, out[x] + r[x]); }
    return out;
  };
  const runSeq = (seq, d, abs) => {
    for (const item of seq) d = item.min === 1 && item.max === 1 ? once(item, d, abs) : repeat(item, d, abs);
    return d;
  };
  const once = (item, d, abs) => {
    const n = sum(d);
    add(n);
    if (item.kind === "char") { const out = new Float64Array(size); out.set(d.subarray(0, room), 1); return out; }
    if (item.kind === "start") { if (!abs) return d; const out = new Float64Array(size); out[0] = d[0]; return out; }
    if (item.kind === "look") { if (n) add(n * alone(item.alt).c); return d; }
    if (item.kind === "zero") return d;
    return runAlt(item.alt, d, abs);
  };
  const repeat = (item, d, abs) => {
    if (item.kind === "char") {
      // min times, then up to max - min more: each path ends anywhere in that window.
      for (let k = 0; k < Math.min(item.min, size); k++) d = once(item, d, abs);
      if (item.min >= size) return new Float64Array(size);
      const span = Math.min(item.max - item.min, room);
      const out = new Float64Array(size);
      let win = 0;
      for (let x = 0; x < size; x++) { win += d[x]; if (x > span) win -= d[x - span - 1]; out[x] = Math.min(CAP, win); }
      add(sum(out));
      return out;
    }
    if (item.kind !== "group") { add(sum(d) * Math.min(item.min, size)); return d; }
    // A group of fixed shape (no repeat inside a repeated group gets this far): one time of
    // it from one place (rel), min times, then each further time while the head lasts. A
    // further time that takes no text ends the repeat, as in JavaScript.
    const rel = alone(item.alt);
    const at = [];
    for (let k = 0; k < size; k++) if (rel.d[k]) at.push(k, rel.d[k]);
    const step = (from, skip0) => {
      add(sum(from) * (1 + rel.c));
      const out = new Float64Array(size);
      for (let x = 0; x < size; x++) {
        if (!from[x]) continue;
        for (let j = 0; j < at.length; j += 2) if ((at[j] || !skip0) && x + at[j] < size) out[x + at[j]] = Math.min(CAP, out[x + at[j]] + from[x] * at[j + 1]);
      }
      return out;
    };
    for (let k = 0; k < Math.min(item.min, size + 1); k++) d = step(d, false);
    if (item.min > size + 1 && sum(d) > 0) add(CAP);
    const out = d.slice();
    for (let k = item.min; k < item.max && sum(d) > 0; k++) {
      d = step(d, true);
      for (let x = 0; x < size; x++) out[x] = Math.min(CAP, out[x] + d[x]);
    }
    return out;
  };
  try { runAlt(tree, new Float64Array(size).fill(1), true); } catch (e) { if (e !== STOP) throw e; }
  return { open, steps: spent };
}
// The most open-ended repeats a sender pattern may have, and the most steps (senderCost).
export const SENDER_OPEN = 3;
export const SENDER_STEPS = 1e6;
// The most steps all sender rules together may take on one prompt: rules past it are dropped.
export const SENDER_TOTAL = 2e6;

// senders: [{ name?, prefix } or { name?, pattern }] → { rules, notes, list }. A typed prompt one
// matches is an agent message (core/turns.js ruleSender). A prefix is literal text at the
// prompt's start with one {name} in it, the sender: "[{name}] ". A pattern is a JavaScript
// regular expression with a named group "sender": "^\\[(?<sender>[a-z-]+)\\] ".
// A rule is dropped, with a note, when it has both or neither, a prefix is over 100
// characters, has no {name} (it would mark every prompt that starts with it, "From:" or
// "ab", with no sender), holds {name} twice or has under 2 characters besides it, a pattern
// is not valid, has no sender group, fails a check link patterns have (patternShape), has
// more than SENDER_OPEN open-ended repeats, or could take more than SENDER_STEPS steps on a
// prompt, or would take the rules so far past SENDER_TOTAL steps between them (senderCost;
// a prefix rule counts too), so one prompt costs a bounded time whatever the rules
// prompt (senderCost), or it is past the 20th. Each kept rule: { n, label (its name, else
// its prefix or pattern), re, named (true: the match names the sender) }. No clock is read,
// so the same file always gives the same rules. No rule ships.
// Two optional keys: on (false keeps the rule out of rules, so it marks nothing; it is still
// checked, takes no part of the step budget, and stays on the page) and example (a prompt
// shown on the Sender rules page, never used to mark). list: one entry a rule in the file,
// for the page: { n, name and label (its name, else its prefix or pattern, else "Rule n"),
// on, prefix, pattern, example, why (null when it works), rule (compiled, also when off) }.
export function parseSenders(raw, cost = senderCost) {
  const rules = [];
  const notes = [];
  const list = [];
  if (raw == null) return { rules, notes, list };
  if (!Array.isArray(raw)) return { rules, notes: ["senders is not a list; no sender rules"], list };
  let spent = 0;
  // The step count, or why it could not be had: an error in the counter refuses this one
  // rule and leaves the others alone.
  const counted = (source) => {
    try {
      const c = cost(source, RULE_TEXT, SENDER_STEPS);
      if (!Number.isFinite(c?.open) || !(c?.steps >= 0)) throw new Error("no count");
      return c;
    } catch {
      return { why: "could not be checked; ignored" };
    }
  };
  raw.forEach((r, i) => {
    const n = i + 1;
    const o = r && typeof r === "object" && !Array.isArray(r) ? r : {};
    const str = (v) => (typeof v === "string" ? v : "");
    const named = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    const entry = {
      n, name: named || `Rule ${n}`, label: named || `Rule ${n}`, on: o.on !== false, prefix: str(o.prefix), pattern: str(o.pattern),
      example: str(o.example).slice(0, EXAMPLE_MAX), why: null, rule: null,
    };
    list.push(entry);
    const no = (why) => { entry.why = why; notes.push(`Sender rule ${n}: ${why}`); };
    // An off rule is compiled for the page and kept out of the rules and the budget.
    const keep = (rule, steps) => {
      if (!entry.on) { entry.rule = rule; return; }
      if (spent + steps > SENDER_TOTAL) return no("the rules before it and this one could take over 2 million steps between them on a prompt; ignored");
      spent += steps;
      entry.rule = rule;
      rules.push(rule);
    };
    if (i >= MAX_RULES) return no(`past the ${MAX_RULES}th rule; ignored`);
    if (!r || typeof r !== "object") return no("not an object");
    const { prefix, pattern } = r;
    const hasPrefix = typeof prefix === "string" && prefix !== "";
    const hasPattern = typeof pattern === "string" && pattern !== "";
    if (hasPrefix === hasPattern) return no(hasPrefix ? "has both a prefix and a pattern; use one" : "no prefix or pattern");
    const label = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 40) : (hasPrefix ? prefix : pattern).slice(0, 60);
    // A rule with no name shows its text as its name, on the page as in the tooltip.
    entry.name = entry.label = label;
    if (hasPrefix) {
      if (prefix.length > 100) return no("prefix over 100 characters");
      const parts = prefix.split("{name}");
      if (parts.length > 2) return no("{name} more than once");
      if (parts.length < 2) return no("prefix has no {name}; it would mark every prompt that starts with it");
      if (parts.join("").trim().length < 2) return no("prefix needs 2 characters or more besides {name}");
      const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // The name runs to the text after it, or to a space or the end when it ends the prefix.
      const name = parts[1] ? "(?<sender>\\S{1,60}?)" : "(?<sender>\\S{1,60})(?=\\s|$)";
      const source = `^${esc(parts[0])}${name}${esc(parts[1])}`;
      const c = counted(source);
      if (c.why) return no(c.why);
      keep({ n, label, re: new RegExp(source), named: true }, c.steps);
      return;
    }
    const shape = patternShape(pattern, "");
    if (shape.why) return no(shape.why);
    if (!senderGroup(pattern)) return no("pattern has no (?<sender>...) group");
    const c = counted(pattern);
    if (c.why) return no(c.why);
    if (c.open > SENDER_OPEN) return no(`${c.open} open-ended repeats (*, + or {n,}); ${SENDER_OPEN} at most`);
    if (c.steps > SENDER_STEPS) return no(`could take too long on a prompt (over a million steps on its first ${RULE_TEXT} characters): start it with ^, or use fewer repeats`);
    keep({ n, label, re: shape.re, named: true }, c.steps);
  });
  return { rules, notes, list };
}

// A rule from the Sender rules page's editor, alone, as the file would read it (on or off):
// { rule (compiled, or null), why (null when it would run) }.
export function checkSender(r) {
  const { list } = parseSenders([{ ...r, on: true }]);
  return { rule: list[0].rule, why: list[0].why };
}

// Whether a valid pattern has a group named sender: an empty match of it or of nothing
// lists every named group, matched or not, so "\\(?<sender>" or "[(?<sender>]" does not count.
function senderGroup(pattern) {
  try { return "sender" in (new RegExp(`(?:${pattern})|`).exec("")?.groups ?? {}); } catch { return false; }
}

// How many of a session's typed turns one rule matches on its own (a rule above it in a list
// may take some first), as the reader marks them (turns.js typedTurn and ruleSender), from
// turns[from] for at most max turns, and until the clock passes until (checked after each
// turn): { hits, of (the typed turns read), last (the newest matching turn's number, or null),
// next (the place to go on from, or turns.length when done) }.
export function countSender(turns, rule, from = 0, max = Infinity, until = Infinity, clock = () => globalThis.performance?.now?.() ?? Date.now()) {
  let hits = 0;
  let of = 0;
  let last = null;
  let i = from;
  const end = Math.min(turns.length, from + max);
  while (i < end) {
    const t = turns[i++];
    if (!t || !typedTurn(t)) continue;
    of++;
    if (ruleSender([rule], t.prompt)) { hits++; last = t.n; }
    if (until !== Infinity && clock() > until) break;
  }
  return { hits, of, last, next: i };
}
