// agent-threads: the settings card, with its Link rules and Sender rules pages, as methods of the
// pane. The loop at the end of main.js copies each method of CardMethods onto the pane's class, so
// `this` is the pane, as in a method written there. Nothing here keeps state: a method that needs
// one of main.js's own variables stays in main.js.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import * as gpuiBase from "gpui-base";
import { ruleSender, typedTurn, RULE_TEXT, fmtCount } from "./core/turns.js";
import { nextStop, alpha, repoFits, bubbleStyle, BUBBLES, linkPieces, cardMarks, cardScroll, cardReveal, scrollPos, MONO_EM, cutPath } from "./ui.js";
import { DEFAULTS, RANGES, parseLinks, parseSenders, checkSender, ruleFault, templateHost, MAX_RULES, LINK_TEMPLATES, LINK_TYPES, DESCRIPTION_MAX, defaultLinks, writable } from "./settings.js";
import { windowBytes, memoryLine } from "./budget.js";
import { maybe, ICON, TOP_BAND, CARD_BAR_W, CARD_KEYS, tilde, now } from "./shared.js";
const COUNT_MS = 6; // a sender rule's count in the editor, a draw at most (senderMatches)
// The settings card: at most this wide, and the heights of its fixed parts (the title and the
// foot), so its rows get the rest of the room.
const CARD_W = 440;
const CARD_HEAD = 40;
const CARD_FOOT = 40;
// Its gap to the pane's sides and bottom.
const CARD_GAP = 12;
// How far above the pane's bottom the card ends at the least, so a strip of the list stays
// in view under it (the owner's call): 160 in a pane at least CARD_STRIP_MIN tall. Under that
// the strip shrinks a pixel for each pixel the pane loses, so the card keeps its height until
// the strip is down to the foot's space, and then takes the height: shrinking the pane never
// grows the card (TRD-6). 0 makes the card take the height everywhere.
const CARD_STRIP = 160;
const CARD_STRIP_MIN = 514;
// How long a scroll to the ring may wait for the heights it needs (revealRing), in ms. They
// come in the frame after the parts are drawn, so a reveal runs within a frame or two (a draw
// takes 50 ms at the most); past this it is dropped, so it can never land after the user has
// moved on. Time, not frames: frames come only when something redraws.
const REVEAL_WAIT = 250;
// Functions that each build a part of the card's rows, returned by one kid of a column
// (cardCol), so each is a part of its own.
export class CardParts { constructor(kids) { this.kids = kids; } }
// Its bands' side inset: 16 px, or 12 under a 320 px card.
const cardPad = (w) => (w < 320 ? 12 : 16);
// A color dot on the card, across (settings-spacing 2).
const SWATCH = 24;
// The card's keyboard ring: how far outside its control it is drawn (issue 104).
const RING_OUT = 3;
const CARD_BUTTON = { h: 28, px: 10, gap: 6, icon: 14 };
// A link rule's type (settings.js LINK_TYPES) and its icon on the Link rules page.
const LINK_ICON = { custom: "regex", ticket: "ticket", "pull-request": "git-pull-request" };
// The rule editor's fields: key, label, placeholder, the most it takes.
export const RULE_FIELDS = [
  ["name", "Name", "Ticket", 40],
  ["description", "Description", "Optional", DESCRIPTION_MAX],
  ["pattern", "Finds", "A pattern, such as \\bACME-(\\d+)\\b", 200],
  ["url", "Opens", "An address, such as https://tracker.example.com/ACME-$1", 2000],
  ["example", "Example", "Text this rule should link, such as Fixed in ACME-412.", 200],
];
// The Sender rules page's editor: its fields, as RULE_FIELDS. One of Starts with and Pattern
// shows, as its Type says; each keeps its own text.
export const SENDER_FIELDS = [
  ["name", "Name", "Optional", 40],
  ["prefix", "Starts with", "[{name}] ", 100],
  ["pattern", "Pattern", "^From (?<sender>[a-z]+-[a-z-]+):", 200],
  ["example", "Example", "[build-bot] nightly build green on main", 200],
];
// A sender rule's two types: the key it writes, its word, its icon and its line in the editor.
export const SENDER_TYPES = [
  ["prefix", "Starts with", "text-cursor", "Text at the start, with {name} where the sender's name is."],
  ["pattern", "Pattern", "regex", "A regular expression with a group named sender."],
];
// Sender rule templates: each fills a new rule, with Use, under the rules while no rule has
// its type and text (senderTemplatesLeft). by is the rule's type, the key its text is under.
// Name and a colon asks for a hyphen in the name, so "Note:", "TODO:" and a web address
// stay the person's own; any lowercase hyphenated word before a colon counts, so "follow-up:"
// or "re-run:" at the start shows as from that word, as its line in the box says, while
// "Follow-up:" with a capital stays the person's own.
const SENDER_EXAMPLES = {
  brackets: { by: "prefix", line: "[build-bot] at the start of a prompt", rule: { name: "Name in brackets", prefix: "[{name}] ", example: "[build-bot] nightly build green on main" } },
  from: { by: "prefix", line: "From build-bot: at the start of a prompt", rule: { name: "From line", prefix: "From {name}: ", example: "From build-bot: tag the release notes draft" } },
  colon: { by: "pattern", line: "seat-one: or any hyphenated word, so follow-up: too.", rule: { name: "Name and a colon", pattern: "^(?<sender>[a-z][a-z0-9]*-[a-z0-9-]*[a-z0-9]): ", example: "seat-one: 3 changes open, 1 waiting on review" } },
};
// The templates no sender rule in the file has, as [key, template] in the shipped order. A
// template is in use when a rule (on or off, working or not) has its type and its text, with
// spaces at the end of both left out; the name is not compared. A rule's type is the one the
// editor opens it with (openRule).
function senderTemplatesLeft(list) {
  const has = new Set((list ?? []).map((r) => {
    const by = r.pattern && !r.prefix ? "pattern" : "prefix";
    return `${by}\u0000${(r[by] ?? "").trimEnd()}`;
  }));
  return Object.entries(SENDER_EXAMPLES).filter(([, x]) => !has.has(`${x.by}\u0000${x.rule[x.by].trimEnd()}`));
}
// A rule's example with the sender's name marked (as examplePieces draws a link), or null
// when the rule finds no sender in it. The rule reads it as core/turns.js ruleSender does:
// the first line from its first non-space, RULE_TEXT characters.
function senderPieces(rule, text) {
  let a = 0;
  while (a < text.length && a < RULE_TEXT && /\s/.test(text[a])) a++;
  let head = text.slice(a, a + RULE_TEXT);
  const nl = head.indexOf("\n");
  if (nl >= 0) head = head.slice(0, nl);
  rule.re.lastIndex = 0;
  const m = rule.re.exec(head);
  const raw = m?.groups?.sender;
  if (!m || !raw?.trim()) return null;
  const at = a + m.index + m[0].indexOf(raw);
  return [{ t: text.slice(0, at) }, { t: raw, url: true }, { t: text.slice(at + raw.length) }].filter((p) => p.t);
}
// Whether an example runs past what a sender rule reads.
const pastRuleText = (text) => { const t = text.trimStart(); return t.length > RULE_TEXT || t.slice(0, RULE_TEXT).includes("\n"); };
// How long typing may stop before a rule's fault is shown (chat-look round 10).
const REASON_PAUSE = 1500;
// Why a change to the link or sender rules was not written, on the card's File line.
const RULES_NOT_JSON = "settings.json is not valid JSON, so the rule change was not saved. Fix the file first.";
const rulesNotList = (key) => `"${key}" in settings.json is not a list, so the rule change was not saved. Fix the file first.`;
// The fieldFocused value of a rule editor field, before its key: "rule-pattern" on Link
// rules, "rule-sender-pattern" on Sender rules (Esc in either closes the rule).
export const fieldTag = (kind) => (kind === "senders" ? "rule-sender-" : "rule-");
const RULES_MOVED = "The rules in settings.json changed while this change was saved, so it was not saved. The list shows the file now.";
const REGEX_REFERENCE = "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_expressions/Cheatsheet";
export class CardMethods {
  // Opens the card at the top of its one page and gives the pane the keyboard, so one Esc
  // closes it; or closes it.
  setSettings(open, cx = null) {
    if (!open) { this.closeSettings(); return true; }
    this.settingsOpen = true;
    this.readModKeys();
    this.readKeysFile(cx);
    this.filtering = false;
    this.keysOpen = false;
    this.detailsOpen = false;
    this.quietRail();
    this.cardOpens++;
    this.cardPlaces = {};
    this.cardViewH = {};
    this.cardSizes = {};
    this.cardSlots = {};
    // Search and the outline close the card without closeSettings.
    this.ringShow = null;
    this.ringDone = null;
    // A handle keeps its place from the last opening: its mark at 0 (child 1) takes the view
    // back to the top, the way a new opening starts.
    for (const h of Object.values(this.cardScrolls ?? {})) h.scroll_to_item(1);
    this.setPage = "main";
    this.leaveLinks();
    this.quoteDraft = null;
    this.setQuoteField(this.quoteKey);
    this.cardRing = null;
    this.h.focus();
    return true;
  }
  // Closes the card. A field in it that had the keyboard hands it back to the pane; else the
  // pane has it already, or another pane took it with the press that closed the card.
  closeSettings() {
    this.settingsOpen = false;
    this.cardRing = null;
    this.ringShow = null;
    this.ringDone = null;
    this.leaveLinks();
    this.dropField();
  }

  // ---- the settings card's keys (issue 104) ----
  //
  // The pane keeps the keyboard while the card is open; only a text field on the card takes
  // it, while the ring is on that field. Tab and Shift-Tab move a ring through the card's
  // controls in the order they are drawn (cardStop), round the ends, and Enter and Space press
  // the control it is on, as a click does. So the panel's keys and one Esc work whatever the
  // ring is on, and nothing has to hand the keyboard back when the card closes or a control
  // goes. The ring shows only after Tab: a pointer press on the card takes it away, and a press
  // that moves it (ringMove) does nothing without one, so a click never shows a ring.

  // The ring one stop on (1) or back (-1), from the field with the keyboard if one has it (a
  // press in a field leaves the ring where it was, TRD-100), else from the ring. Onto a field,
  // the field takes the keyboard; off one, the pane takes it back.
  moveRing(step) {
    const stops = this.cardStops ?? [];
    const from = stops.find((s) => s.field && s.field.name === this.fieldFocused)?.id ?? this.cardRing ?? null;
    this.ringTo(nextStop(stops.map((s) => s.id), from, step));
    return true;
  }
  ringTo(id) {
    const field = (this.cardStops ?? []).find((s) => s.id === id)?.field ?? null;
    this.cardRing = id;
    this.askReveal();
    if (field) { this.fieldFocused = field.name; this.ruleFieldTook(field.name); field.input.focus(); }
    else if (this.fieldFocused) { this.fieldFocused = null; this.h.focus(); }
  }
  // Enter or Space: the control with the ring, pressed as a click presses it.
  pressRing(cx) {
    const s = (this.cardStops ?? []).find((x) => x.id === this.cardRing);
    if (!s) return false;
    if (s.field) { this.ringTo(s.id); return true; }
    s.press({}, cx);
    return true;
  }
  // Where the ring goes when a press takes its control away; nothing while it is not shown.
  ringMove(id) { if (this.cardRing && id) { this.cardRing = id; this.askReveal(); } }
  // A control the ring can reach, in the order drawn: what Enter and Space do (its click), and
  // for a text field its input and the name fieldFocused takes. The ring is 2 px of the accent,
  // 3 px outside the control and round its corners, over nothing, so the control does not move;
  // a field shows it has the keys with its own accent edge instead (and has them itself). The
  // control with the ring is the one a screen reader hears as focused, where Herdr has the
  // calls (0.1.15 and 0.1.16 do).
  cardStop(el, t, id, press, { radius = 6, label = null, role = "button", field = null } = {}) {
    this.cardStops.push({ id, press, field });
    if (this.cardRing !== id || field) return el;
    let out = el;
    if ("role" in out) out = out.role(role);
    if (label && "accessibility_label" in out) out = out.accessibility_label(label);
    if ("aria_active_descendant" in out) out = out.aria_active_descendant();
    return out.relative().child(div().absolute().top(-RING_OUT).left(-RING_OUT).right(-RING_OUT).bottom(-RING_OUT)
      .rounded(radius + RING_OUT).border_2().border_color(t.accent));
  }
  // A new rule's or an opened rule's first control: its first type, or Change. A sender rule
  // shows its two types while it is new, a link rule while its fields are untouched.
  editorFirst(e) {
    if (e.kind === "senders") return e.at == null || e.typeOpen ? `th-sender-type-${SENDER_TYPES[0][0]}` : "th-sender-type-change";
    return (e.at == null && !e.touched) || e.typeOpen ? `th-rule-type-${LINK_TYPES[0]}` : "th-rule-type-change";
  }
  // A rule's Edit button on its page's list (n counts from 1).
  editStop(kind, n) { return kind === "senders" ? `th-sender-edit-btn-${n}` : `th-rule-edit-btn-${n}`; }
  // Leaving the Link rules or Sender rules page: a rule open in the editor is dropped unkept,
  // and Undo goes. A key being changed (keycard.js) is dropped the same way.
  leaveLinks() {
    this.keyEdit = null;
    this.keyFault = null;
    this.ruleEdit = null;
    this.senderHits = null;
    this.ruleUndo = null;
  }

  // ---- link rules and sender rules changed on the card (chat-look round 10) ----
  // One editor serves both pages. kind is the list a rule is in, "links" or "senders", and
  // the file's key that holds it; a rule's row, its editor and its Undo carry their kind.

  // The kind of rule the page shown holds: the Sender rules page's, else the Link rules page's.
  ruleKind() { return this.setPage === "senders" ? "senders" : "links"; }
  inputsOf(kind) { return kind === "senders" ? this.senderInputs : this.ruleInputs; }
  fieldsOf(kind) { return kind === "senders" ? SENDER_FIELDS : RULE_FIELDS; }
  listOf(kind) { return (kind === "senders" ? this.senderList : this.linkList) ?? []; }

  // Whether the card may change rules of a kind: not while the file holds text that is not
  // settings (a hand edit in progress) or that kind is not a list, which a write would replace.
  rulesEditable(kind = this.ruleKind()) {
    return writable(this.prefsRaw) && this.rulesIn(this.prefsRaw, kind) != null;
  }
  // A change to the rules (Delete, Undo, the switch, Keep rule, Move up) while the card may
  // not change them: refused, and the card's File line says why. Returns true when refused.
  rulesRefused(kind = this.ruleKind()) {
    if (this.rulesEditable(kind)) return false;
    this.prefsError = writable(this.prefsRaw) ? rulesNotList(kind) : RULES_NOT_JSON;
    return true;
  }
  // The rules of a kind a settings text holds, as copies to change: for links, the fresh
  // install's rule for no file or an empty one; none for a file without the key (or one that
  // does not parse); null when the key is not a list.
  rulesIn(text, kind) {
    if (text == null || String(text).trim() === "") return kind === "links" ? defaultLinks() : [];
    let raw = null;
    try { raw = JSON.parse(text); } catch { return []; }
    if (raw?.[kind] == null) return [];
    return Array.isArray(raw[kind]) ? raw[kind].map((r) => (r && typeof r === "object" && !Array.isArray(r) ? { ...r } : r)) : null;
  }
  // The rules as the file holds them, as copies to change: the list just written while its
  // save runs, or the fresh install's link rule while there is no file.
  fileRules(kind = this.ruleKind()) {
    const pending = this.rulesPending[kind];
    if (pending) return pending.map((r) => (r && typeof r === "object" ? { ...r } : r));
    return this.rulesIn(this.prefsRaw, kind) ?? [];
  }
  // A list of a kind as the pane's rules now, before the file holds it. The notes of the
  // other kind stay as they were.
  useRules(kind, raw, cx) {
    if (kind === "senders") {
      const p = parseSenders(raw);
      this.senderNotes = p.notes;
      this.setSenders(p.rules, p.list, raw.length, cx);
    } else {
      const l = parseLinks(raw);
      this.linkNotes = l.notes;
      this.setLinks(l.rules, l.list, raw.length);
    }
    // The file's other notes stand: the quote key's, and the Trajectory object's (TRD-24).
    this.prefsNotes = [...(this.quoteFileNote ? [this.quoteFileNote] : []), ...(this.linkNotes ?? []), ...(this.senderNotes ?? []), ...(this.trajNotes ?? [])];
  }
  // Applies a changed list at once, then writes it under its kind (settings.js keeps the
  // rest). The save writes it only over the list it was made from: when the file's list
  // changed meanwhile (a hand edit, another pane) or is no longer a list, nothing is written,
  // the pane shows the file again and the card says why. undo: the Undo line a Delete just
  // set, cleared when that Delete is not written, so Undo cannot add the rule a second time.
  // kept: the rule Keep rule just closed. When its save is refused it opens again where its
  // rule now is, with what was typed, and says why under its buttons (as draft PR 121 does
  // for link rules), while the card is still on its page and no other rule is open.
  writeRules(kind, raw, cx, undo = null, kept = null) {
    const from = JSON.stringify(this.fileRules(kind));
    this.rulesPending[kind] = raw;
    this.useRules(kind, raw, cx);
    this.followRules(raw);
    const fits = (text) => {
      const now = this.rulesIn(text, kind);
      const why = now == null ? rulesNotList(kind) : JSON.stringify(now) !== from ? RULES_MOVED : null;
      if (why && undo && this.ruleUndo === undo) this.ruleUndo = null;
      if (why && kept && !this.ruleEdit && this.settingsOpen && this.setPage === kind) {
        this.ruleEdit = kept;
        for (const [k] of this.fieldsOf(kind)) this.setRuleField(k, kept.draft[k], kind);
      }
      if (why && kept && this.ruleEdit === kept) kept.refused = why;
      return why;
    };
    const chain = this.changePrefs({}, cx, { [kind]: raw }, fits);
    chain.then(() => { if (!this.forgotten && this.rulesPending[kind] === raw) this.rulesPending[kind] = null; });
    return chain;
  }
  // The list changed, here or in the file: the open rule and the Undo line follow their
  // rules by what they hold, not by place (the nearest same rule, for twins). An open rule
  // that is gone from the list (changed in the file, or removed) becomes a new, unkept rule
  // where it was, with what was typed in it.
  followRules(raw) {
    const keys = raw.map((r) => JSON.stringify(r));
    const near = (key, at) => {
      let best = -1;
      keys.forEach((k, i) => { if (k === key && (best < 0 || Math.abs(i - at) < Math.abs(best - at))) best = i; });
      return best;
    };
    const e = this.ruleEdit;
    if (e && e.at != null) {
      const i = near(e.key, e.at);
      if (i >= 0) e.at = i;
      else Object.assign(e, { insertAt: Math.min(e.at, raw.length), at: null, key: null, lost: true, touched: true, typeOpen: false });
    }
    const u = this.ruleUndo;
    if (u) {
      const before = u.prev != null ? near(u.prev, u.at - 1) : -1;
      const after = u.next != null ? near(u.next, u.at) : -1;
      u.at = before >= 0 ? before + 1 : after >= 0 ? after : Math.min(u.at, raw.length);
    }
  }
  // A draft as the file's rule: the keys in a fixed order, the optional ones only when set,
  // and any key this version does not know kept from the rule it replaces. A sender rule
  // keeps the one of prefix and pattern that Matches by names.
  ruleObject(d, base, kind = "links") {
    const o = {};
    if (d.name.trim()) o.name = d.name.trim();
    let known;
    if (kind === "senders") {
      o[d.by] = d[d.by];
      known = ["name", "prefix", "pattern", "example", "on"];
    } else {
      if (d.type !== "custom") o.type = d.type;
      const desc = d.description.replace(/\s+/g, " ").trim();
      if (desc) o.description = desc;
      o.pattern = d.pattern;
      o.url = d.url.trim();
      known = ["name", "type", "description", "pattern", "url", "example", "on"];
    }
    if (d.example) o.example = d.example;
    if (!d.on) o.on = false;
    for (const [k, v] of Object.entries(base && typeof base === "object" ? base : {})) if (!known.includes(k)) o[k] = v;
    return o;
  }
  setRuleField(k, v, kind = this.ruleEdit?.kind ?? "links") {
    this.ruleSetting = true;
    try { this.inputsOf(kind)[k]?.set_value(v ?? ""); } finally { this.ruleSetting = false; }
  }
  // Opens rule `at` (its index in the file) in place, or a new rule (at null) placed at
  // insertAt, blank or filled from `from` (Duplicate). One rule is open at a time.
  openRule(at, from = null, insertAt = null, kind = this.ruleKind()) {
    if (!this.rulesEditable(kind)) return;
    const raw = this.fileRules(kind);
    const senders = kind === "senders";
    let d;
    let base = null;
    if (at != null) {
      const r = this.listOf(kind)[at];
      if (!r) return;
      base = raw[at];
      const name = typeof base?.name === "string" ? base.name : "";
      d = senders
        ? { name, by: r.pattern && !r.prefix ? "pattern" : "prefix", prefix: r.prefix, pattern: r.pattern, example: r.example, on: r.on }
        : { name, description: r.description, pattern: r.pattern, url: r.url, example: r.example, type: r.type, on: r.on };
    } else if (from) d = { ...from, name: from.name ? `${from.name} copy`.slice(0, 40) : "" };
    else if (senders) d = { name: "", by: "prefix", prefix: "", pattern: "", example: "", on: true };
    else d = { name: "", description: "", pattern: "", url: "", example: "", type: "custom", on: true };
    if (this.fieldFocused?.startsWith("rule-")) { this.fieldFocused = null; this.h.focus(); }
    const e = { kind, at, key: at != null ? JSON.stringify(base) : null, lost: false, insertAt: insertAt ?? raw.length, base, draft: d, touched: Boolean(from), typeOpen: false,
      shown: senders ? { prefix: null, pattern: null } : { pattern: null, url: null }, faults: null, result: null, lastGood: null, stale: false, gen: 0, refused: null,
      // The control the ring was on, which it goes back to when the rule closes unkept.
      from: this.cardRing };
    this.ruleEdit = e;
    this.ringMove(this.editorFirst(e));
    // A new rule (Add rule, or Use on a template) opens at the end of the list, which may be
    // out of view: the card scrolls to show as much of it as fits from its first line, ring
    // or no ring.
    if (at == null && !from) this.askReveal(this.editorFirst(e), true);
    for (const [k] of this.fieldsOf(kind)) this.setRuleField(k, d[k], kind);
    this.ruleCheck();
    // A kept rule that is not working says why at once.
    if (at != null) for (const f of Object.keys(e.shown)) e.shown[f] = e.faults[f];
  }
  closeRule() {
    const from = this.ruleEdit?.from;
    this.ruleEdit = null;
    this.senderHits = null;
    if (this.fieldFocused?.startsWith("rule-")) { this.fieldFocused = null; this.h.focus(); }
    this.ringMove(from);
  }
  // A type pressed: in a new rule whose Finds, Opens and Example are untouched it fills them
  // (and the name, unless one was typed); otherwise it is only the label.
  chooseType(k) {
    const e = this.ruleEdit;
    if (e?.kind !== "links" || !LINK_TYPES.includes(k)) return;
    e.draft.type = k;
    if (e.at == null && !e.touched) {
      const tpl = LINK_TEMPLATES[k].rule;
      const names = Object.values(LINK_TEMPLATES).map((x) => x.rule?.name).filter(Boolean);
      for (const f of ["pattern", "url", "example"]) e.draft[f] = tpl?.[f] ?? "";
      if (!e.draft.name || names.includes(e.draft.name)) e.draft.name = tpl?.name ?? "";
      for (const [f] of RULE_FIELDS) this.setRuleField(f, e.draft[f]);
      this.ruleCheck();
    } else e.typeOpen = false;
    this.ringMove(this.editorFirst(e) === "th-rule-type-change" ? "th-rule-type-change" : `th-rule-type-${k}`);
  }
  // A field of the open rule took the keyboard, by a press or by Tab (tag: its fieldFocused
  // name, on either page). The type rows Change opened fold back, as a key in Starts with or
  // Finds folds them, so the fields are where they were before Change; and a ring shown moves
  // onto the field, so Tab goes on from there. With no ring shown, none comes (TRD-100). A new
  // link rule's rows, shown while its fields are untouched, stay.
  ruleFieldTook(tag) {
    const e = this.ruleEdit;
    if (!e) return;
    const head = fieldTag(e.kind);
    const k = tag?.startsWith(head) ? tag.slice(head.length) : null;
    if (!this.fieldsOf(e.kind).some(([f]) => f === k)) return;
    e.typeOpen = false;
    if (this.cardRing) this.cardRing = `th-rule-f-${k}`;
  }
  // A sender rule's type pressed: its field shows, with the text it had, and on a kept rule
  // the two rows fold back to one line.
  chooseSenderType(by) {
    const e = this.ruleEdit;
    if (e?.kind !== "senders" || !SENDER_TYPES.some(([k]) => k === by)) return;
    e.typeOpen = false;
    this.ringMove(e.at == null ? `th-sender-type-${by}` : "th-sender-type-change");
    if (e.draft.by === by) return;
    if (this.fieldFocused?.startsWith("rule-")) { this.fieldFocused = null; this.h.focus(); }
    e.draft.by = by;
    e.shown = { prefix: null, pattern: null };
    this.ruleCheck();
  }
  // Use on a template: a new rule filled from it, its type pressed, not kept until Keep rule.
  // The open rule names the template it started from (ruleShell).
  useSenderExample(k) {
    const x = SENDER_EXAMPLES[k];
    if (!x) return;
    this.openRule(null, null, null, "senders");
    const e = this.ruleEdit;
    if (e?.kind !== "senders") return;
    Object.assign(e.draft, x.rule, { by: x.by });
    e.touched = true;
    e.template = x.rule.name;
    for (const [f] of SENDER_FIELDS) this.setRuleField(f, e.draft[f], "senders");
    this.ruleCheck();
  }
  // A key in one of the rule's fields. Good news at every key; a fault shows when typing
  // stops for REASON_PAUSE, when the field is left or on Keep rule, and once shown it follows
  // the field and goes the moment the rule runs.
  ruleTyped(k, cx, kind = "links") {
    if (this.ruleSetting) return;
    const e = this.ruleEdit;
    if (!e || e.kind !== kind) return;
    const inp = this.inputsOf(kind)[k];
    const max = this.fieldsOf(kind).find((f) => f[0] === k)?.[3] ?? 200;
    let v = String(inp.value() ?? "");
    if (v.length > max) { v = v.slice(0, max); this.setRuleField(k, v, kind); }
    e.draft[k] = v;
    if (k === "pattern" || k === "url" || k === "example" || k === "prefix") { e.touched = true; e.typeOpen = false; }
    this.ruleCheck();
    const gen = ++e.gen;
    this.after(cx, REASON_PAUSE, (cx) => { if (this.ruleEdit === e && e.gen === gen) { this.ruleShow(k); cx.notify(); } });
  }
  // Shows the fault of a field that can have one (Finds and Opens, or Starts with and
  // Pattern), if it has one; an empty field waits for Keep rule.
  ruleShow(k) {
    const e = this.ruleEdit;
    if (!e || !(k in e.shown) || !e.draft[k]) return;
    e.shown[k] = e.faults[k];
  }
  // The open rule's faults, one per field, and what it does to its example. A pattern that
  // does not run keeps the last result that did, dimmed.
  ruleCheck() {
    const e = this.ruleEdit;
    if (e.kind === "senders") return this.senderCheck();
    const d = e.draft;
    const url = d.url.trim();
    const pf = d.pattern ? ruleFault({ pattern: d.pattern, url: "https://example.com/$1" }) : "no pattern";
    const uf = url ? ruleFault({ pattern: "x(\\d)", url }) : "no url";
    e.faults = { pattern: pf ?? (uf ? null : ruleFault({ pattern: d.pattern, url })), url: uf };
    for (const f of ["pattern", "url"]) if (e.shown[f] != null) e.shown[f] = e.faults[f];
    e.repo = this.repoSig();
    if (e.faults.pattern || e.faults.url) { e.stale = true; return; }
    e.result = this.ruleResult(e);
    e.lastGood = e.result;
    e.stale = false;
  }
  // A sender rule's fault, in parseSenders' words, is on the field its type names: the draft
  // alone, as the file would read it (settings.js checkSender).
  senderCheck() {
    const e = this.ruleEdit;
    const d = e.draft;
    const f = d.by;
    const { rule, why } = d[f] ? checkSender({ [f]: d[f] }) : { rule: null, why: `no ${f}` };
    e.faults = { prefix: null, pattern: null, [f]: why };
    for (const k of ["prefix", "pattern"]) if (e.shown[k] != null) e.shown[k] = e.faults[k];
    e.rule = why ? null : rule;
    if (why) { e.stale = true; return; }
    e.result = this.senderResult(e, rule);
    e.lastGood = e.result;
    e.stale = false;
  }
  // What a sender rule does to its example, as the reader would (core/turns.js ruleSender:
  // the first line, its first 100 characters): the example with the sender's name marked and
  // the label a match shows, or no match; a rule higher in the list that takes it first; and
  // whether the example runs past what a rule reads. null with no example.
  senderResult(e, rule) {
    const d = e.draft;
    if (!d.example) return null;
    const past = pastRuleText(d.example);
    const hit = ruleSender([rule], d.example);
    if (!hit) return { past };
    const pos = e.at ?? e.insertAt;
    const above = (this.senders ?? []).filter((r) => r.n - 1 < pos);
    const first = above.length ? ruleSender(above, d.example) : null;
    const beaten = first ? (this.senderList[first.rule - 1]?.name ?? "A rule above") : null;
    return { pieces: senderPieces(rule, d.example) ?? [{ t: d.example }], label: hit.name ? `${hit.name} · matched by rule` : "matched by rule", beaten, past };
  }
  // How many of the prompts typed in this pane's sessions a sender rule matches on its own
  // (a rule above it may take some first), as the reader marks them (turns.js typedTurn and
  // ruleSender): { hits, of }, or null with no rule or no typed prompt, and null while the
  // count is still going. A rule may take many steps on a prompt (settings.js senderCost), so
  // the count runs for COUNT_MS a draw at most and goes on in the next (senderHitsLeft).
  // A turn's prompt never changes and a typed turn stays typed, and turns are only added or
  // cut back to where the session settled (turns.js rewindTail). So for the rule's text each
  // session keeps how far its turns were read and the last turn read: a draw reads only the
  // turns added since, and a session is read again from its start only when its turns were
  // cut back or it is another session. That progress holds the sessions it read, so it goes
  // when the rule closes, the page is left, the pane follows another transcript (pick), or a
  // draw draws no count (render, senderHitsDrawn).
  senderMatches(rule) {
    if (!rule) return null;
    this.senderHitsDrawn = true;
    const rk = `${rule.re.source}/${rule.re.flags}|${rule.named ? 1 : 0}`;
    let c = this.senderHits;
    if (c?.rk !== rk) c = this.senderHits = { rk, per: [], shown: null };
    const fresh = (s) => ({ s, id: s.id, n: 0, last: null, hits: 0, of: 0 });
    c.per = this.sessions.map((s) => c.per.find((p) => p.s === s && p.id === s.id) ?? fresh(s));
    const until = now() + COUNT_MS;
    let hits = 0;
    let of = 0;
    let left = false;
    for (let i = 0; i < c.per.length; i++) {
      let p = c.per[i];
      const turns = p.s.turns;
      if (p.n > turns.length || (p.n && turns[p.n - 1] !== p.last)) p = c.per[i] = fresh(p.s);
      while (!left && p.n < turns.length) {
        const t = (p.last = turns[p.n++]);
        if (!typedTurn(t)) continue;
        p.of++;
        if (ruleSender([rule], t.prompt)) p.hits++;
        if (now() > until) left = true;
      }
      if (p.n < turns.length) left = true;
      hits += p.hits;
      of += p.of;
    }
    // Read by the draw that built this editor (render), and set again only by the next one.
    if (left) { this.senderHitsLeft = true; return null; }
    if (!of) return null;
    if (c.shown?.hits !== hits || c.shown.of !== of) c.shown = { hits, of };
    return c.shown;
  }
  // The line under the open rule's result: how many typed prompts here it matches.
  senderMatchLine(n) {
    if (n.of === 1) return n.hits ? "Matches the one prompt typed in this conversation." : "Does not match the one prompt typed in this conversation.";
    const of = `${fmtCount(n.of)} prompts typed in this conversation`;
    return n.hits ? `Matches ${fmtCount(n.hits)} of the ${of}.` : `Matches none of the ${of}.`;
  }
  // The session's repository changed (another session, another folder) under the open
  // rule: its example's result is worked out again for the new one.
  ruleRepoCheck() {
    const e = this.ruleEdit;
    if (e?.kind !== "links" || e.repo === this.repoSig()) return;
    e.repo = this.repoSig();
    if (!e.stale) e.result = e.lastGood = this.ruleResult(e);
  }
  ruleResult(e) {
    const d = e.draft;
    const url = d.url.trim();
    const rule = { n: 0, name: d.name || "This rule", re: new RegExp(d.pattern, "g"), url, host: templateHost(url), repo: /\{(repo|owner)\}/.test(url) };
    if (!d.example) return { line: "Type an example to see what this rule links." };
    const away = this.repoAway(rule);
    if (away) return { pieces: [{ t: d.example }], under: away };
    const ctx = this.linkCtx();
    const pieces = linkPieces(d.example, [rule], ctx);
    const hit = pieces.find((p) => p.url)?.url ?? null;
    if (!hit) return { pieces, under: "Finds nothing in its example" };
    // A rule higher in the list that takes the same text first.
    const pos = e.at ?? e.insertAt;
    const above = (this.links ?? []).filter((r) => r.n - 1 < pos);
    let beaten = null;
    if (above.length && !linkPieces(d.example, [...above, rule], ctx).some((p) => p.url === hit)) {
      beaten = above.find((r) => linkPieces(d.example, [r], ctx).some((p) => p.url))?.name ?? "A rule above";
    }
    return { pieces, under: hit, url: hit, beaten };
  }
  // Keep rule (or Enter in a field): a rule that would not run stays open with its reasons,
  // and the first faulty field takes the keys.
  keepRule(cx) {
    const e = this.ruleEdit;
    if (!e) return false;
    this.ruleCheck();
    const bad = Object.keys(e.faults).filter((f) => e.faults[f]);
    if (bad.length) {
      for (const f of bad) e.shown[f] = e.faults[f];
      if (this.cardRing) this.cardRing = `th-rule-f-${bad[0]}`;
      this.fieldFocused = `${fieldTag(e.kind)}${bad[0]}`;
      this.inputsOf(e.kind)[bad[0]].focus();
      return false;
    }
    if (this.rulesRefused(e.kind)) { e.refused = this.prefsError; return false; }
    const raw = this.fileRules(e.kind);
    this.followRules(raw);
    const o = this.ruleObject(e.draft, e.base, e.kind);
    const at = e.at ?? Math.min(e.insertAt, raw.length);
    if (e.at != null) raw[e.at] = o;
    else raw.splice(at, 0, o);
    this.closeRule();
    this.ringMove(this.editStop(e.kind, at + 1));
    this.writeRules(e.kind, raw, cx, null, e);
    return true;
  }
  // The switch on a row: off keeps the rule and links (or marks) nothing with it.
  toggleRule(at, cx, kind = this.ruleKind()) {
    if (this.rulesRefused(kind)) return;
    const raw = this.fileRules(kind);
    const o = raw[at];
    if (!o || typeof o !== "object") return;
    if (o.on === false) delete o.on;
    else o.on = false;
    this.writeRules(kind, raw, cx);
  }
  // Remove: gone at once, with Undo in its place until the page is left or another goes.
  removeRule(at, cx, kind = this.ruleKind()) {
    if (this.rulesRefused(kind)) return;
    const raw = this.fileRules(kind);
    if (at < 0 || at >= raw.length) return;
    const key = (r) => (r === undefined ? null : JSON.stringify(r));
    const prev = at > 0 ? key(raw[at - 1]) : null;
    const next = key(raw[at + 1]);
    const [rule] = raw.splice(at, 1);
    // Its neighbors, so Undo puts it back beside them whatever moved meanwhile.
    this.ruleUndo = { kind, at, rule, prev, next, name: this.listOf(kind)[at]?.name ?? `Rule ${at + 1}` };
    if (this.ruleEdit?.at === at) this.closeRule();
    this.ringMove("th-rule-undo");
    this.writeRules(kind, raw, cx, this.ruleUndo);
  }
  undoRemove(cx) {
    const u = this.ruleUndo;
    if (!u || this.rulesRefused(u.kind)) return;
    const raw = this.fileRules(u.kind);
    this.followRules(raw);
    raw.splice(Math.min(u.at, raw.length), 0, u.rule);
    this.ruleUndo = null;
    this.ringMove(this.editStop(u.kind, Math.min(u.at, raw.length - 1) + 1));
    this.writeRules(u.kind, raw, cx);
  }
  // Move up: the open rule one place higher, so it takes text before the rule it passes.
  moveRuleUp(cx) {
    const e = this.ruleEdit;
    if (!e || e.at == null || e.at < 1 || this.rulesRefused(e.kind)) return;
    const raw = this.fileRules(e.kind);
    [raw[e.at - 1], raw[e.at]] = [raw[e.at], raw[e.at - 1]];
    e.at -= 1; // so the twin nearest the new place is the one followed
    if (e.at === 0 && this.cardRing === "th-rule-up") this.cardRing = "th-rule-dup";
    this.writeRules(e.kind, raw, cx);
    this.ruleCheck();
  }
  // Duplicate: a new rule under this one, filled from it, not kept until Keep rule.
  duplicateRule() {
    const e = this.ruleEdit;
    if (!e) return;
    this.openRule(null, { ...e.draft }, (e.at ?? e.insertAt) + 1, e.kind);
    // Discard goes back to where the rule it copies was opened from.
    if (this.ruleEdit) this.ruleEdit.from = e.from;
  }

  // ---- the settings card (, or the sliders icon) ----
  // A card over the list, under the icons at the top right, CARD_W wide at most (the pane
  // less 12 px each side when narrower). The keys sheet's two pieces: a clear layer over the
  // pane closes it on a press anywhere else in the pane, and the card stops the press. A press
  // in another pane closes it too (on_mouse_down_out), if Herdr delivers it. One page: the
  // title stays put while the rows scroll under it, and the session's line and "? keybindings" sit
  // at the foot. It opens at the top. No preview: a change shows in the list behind the card.
  // Spacing (settings-spacing): every band has the same side inset (cardPad), so the title,
  // the labels and the foot share one left edge and the controls one right edge.
  // While it is open nothing under it reacts (covered()), and the wheel moves only the card:
  // the clear layer keeps the wheel from the list. No scrim, so the colors and the text size
  // are chosen against the real list; the border and a deep shadow mark the layer.
  // The card sits in a place held to the pane by its top and bottom (th-set-place): the card
  // is as tall as its rows up to the height worked out from the pane's measured height
  // (rootH), and when the pane is shorter than that the place's bottom holds it in, with the
  // rows shrinking and scrolling. The head and the foot never shrink, and the place's top still
  // comes from rootH, so a pane with no room for them under that top is not covered. Its scroll
  // works from the height the card asks for, or from the view's measured height when the place
  // held it in below that.
  settingsCard(t, cx = null) {
    const close = (_e, cx) => { cx.stop_propagation(); this.closeSettings(); cx.notify(); };
    // A rules page (Link rules or Sender rules) has the head with Back, and no tabs or preview.
    const page = this.setPage === "links" || this.setPage === "senders" ? this.setPage : null;
    const h = this.rootH ?? 600;
    const fixed = CARD_HEAD + CARD_FOOT + 2;
    // Under the icons at the top, unless the pane is too short for the head and foot there:
    // then the card moves up, so they stay inside the pane (TRD-7).
    const top = Math.max(0, Math.min(this.floating() ? TOP_BAND : 46, h - CARD_GAP - fixed));
    const under = Math.max(this.footSpace() + CARD_GAP, Math.min(CARD_STRIP, h - (CARD_STRIP_MIN - CARD_STRIP)));
    // At least 180 px, over the key hints if it must, but never past the pane's bottom (less
    // the gap): in a very short pane the rows shrink first, to nothing if need be.
    const room = Math.max(Math.min(180, h - top - CARD_GAP), h - top - under);
    const w = this.setCardW();
    const pad = cardPad(w);
    const bodyMax = Math.max(0, room - fixed);
    // The rows' own height, as last drawn on this page and tab, up to the room left.
    const key = page ?? "main";
    const rowsH = this.cardBody?.key === key ? this.cardBody.h : null;
    const bodyH = Math.min(bodyMax, rowsH ?? bodyMax);
    // The place's bottom, from the pane's bottom: where the card ends at the most.
    // At most the foot's space and the gap: the strip of list under the card comes from bodyH
    // alone, so a rootH larger than the pane takes no more than this from the rows' room.
    const inset = Math.min(this.footSpace() + CARD_GAP, Math.max(0, h - top - Math.max(room, fixed)));
    // The view's height: what the card asks for, or less when the last report (h) was below
    // what it asked for then (of), which is the place holding it in. A report equal to what
    // was asked is no limit on rows that grow, and no other report need come for them.
    const seen = this.cardViewH?.[key];
    const viewH = seen && seen.h < seen.of - 1 ? Math.min(bodyH, seen.h) : bodyH;
    // Built top to bottom (the foot last, in place), so the controls take their places in
    // Tab's order as drawn.
    this.cardStops = [];
    const head = this.cardHead(t, page, close, pad);
    const rows = () => (page === "links" ? this.linkRulesRows(t, w) : page === "senders" ? this.senderRulesRows(t, w) : this.settingsRows(t, w));
    const place = this.cardPlace(key);
    place.viewH = viewH;
    const handle = this.cardScrolls?.[key] ?? null;
    // The reader stopped a reveal (stopReveal): the place is where the list is.
    const still = place.still ? scrollPos(handle) : null;
    if (still) place.y = still.off;
    // When the rows get shorter (a rule closes), the place stays inside them, as Herdr's own
    // scroll does; a scroll to the ring is worked out from there.
    if (rowsH != null) place.y = Math.max(0, Math.min(place.y, rowsH - viewH));
    const id = `th-set-body-${key}-${this.cardOpens}`;
    // Child 0 is the rows; the marks after it are what the keys bring into view (cardMarks).
    // Once a reveal is stopped they are all in the middle of the view, so a scroll to one that
    // Herdr has still to do moves nothing. From the place, which is inside the rows: Herdr counts
    // the marks in the height it scrolls, so one below shorter rows would leave the card blank.
    const marks = handle && rowsH ? cardMarks(rowsH).map((y) => (still ? place.y + Math.min(still.view, viewH) / 2 : y)) : [];
    const wheel = (from) => (e, cx) => this.cardWheel(e, key, from, cx);
    // Its height is bodyH, and it shrinks (to nothing at the least) when the place is shorter.
    const view = (size, cx) => {
      const vh = size.height / this.zoom();
      const all = (this.cardViewH ??= {});
      const was = all[key];
      const moved = Math.abs((was?.h ?? -1) - vh) > 1;
      all[key] = { h: vh, of: bodyH };
      // The wheel and the keys count from it now, not from the next draw.
      place.viewH = Math.min(bodyH, vh);
      // The place holds the view in from now on: a reveal just done took the view for taller
      // than it is, so it is asked for again, once (REVEAL_WAIT, and nothing moved since).
      const d = this.ringDone;
      if (vh < bodyH - 1 && !(was && was.h < was.of - 1) && d?.key === key && this.cardPageKey() === key && Date.now() - d.at <= REVEAL_WAIT) {
        this.askReveal(d.id, d.head);
        cx.notify();
      }
      if (moved) cx.notify();
    };
    const body = v_flex().id(id).flex_shrink(1).min_h(0).h(bodyH)
      .when(this.cardBar, (el) => el.overflow_y_scroll()).when(!this.cardBar, (el) => el.overflow_y_scrollbar())
      .when(Boolean(handle), (el) => el.track_scroll(handle))
      .on_scroll_wheel(wheel("area"))
      .child(this.cardCol(v_flex().id(`th-set-rows-${key}`).flex_none().px(pad).py(16).gap(20)
        .on_size_change((size, cx) => {
          const h = size.height / this.zoom();
          if (this.cardBody?.key !== key || Math.abs(this.cardBody.h - h) > 1) { this.cardBody = { key, h, shape: this.cardRoot?.shape ?? null }; cx.notify(); }
        })
        .on_scroll_wheel(wheel("rows")), 20, 16, rows(), key))
      .children(marks.map((y) => div().absolute().top(y).left(0).w(1).h(1)));
    const card = div().id("th-set-catch").absolute().top(0).left(0).right(0).bottom(0)
      .on_click(close)
      // The card's own scroll runs first (it is drawn over this layer); the wheel stops here.
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      // The place: no listeners, so a press under a short card still reaches the layer.
      .child(v_flex().id("th-set-place").absolute().top(top).right(CARD_GAP).w(w).bottom(inset)
      .child(v_flex().id("th-set-card").flex_shrink(1).min_h(fixed).max_h("100%")
        .rounded(8).border_1().border_color(t.border).bg(this.solidFill(t)).shadow_2xl()
        .on_click((_e, cx) => cx.stop_propagation())
        // A pointer press anywhere on the card takes the keyboard ring away.
        .on_mouse_down("left", (_e, cx) => { this.stopReveal(cx); if (this.cardRing) { this.cardRing = null; cx.notify(); } })
        .on_mouse_down_out((_e, cx) => { if (this.settingsOpen) { this.closeSettings(); cx.notify(); } })
        // A press on the bar stops there, before the card's own handler. A press outside the
        // head is heard before the bar gets it, so the head hears that one for the card.
        .child(head.on_mouse_down_out((e, cx) => { if (e.button === "left") this.stopReveal(cx); }))
        // The always-drawn bar sits in a strip at the right edge, so it takes no press meant
        // for a row.
        .child(this.cardBar
          ? v_flex().id(`th-set-strip-${key}-${this.cardOpens}`).relative().flex_shrink(1).min_h(0).h(bodyH).on_size_change(view).child(body)
            .child(div().absolute().top(0).bottom(0).right(0).w(CARD_BAR_W).child(gpuiBase.Scrollbar.vertical(id).mode("always").absolute().top(0).bottom(0).left(0).right(0)))
          : body.on_size_change(view))
        .child(this.cardFoot(t, pad))));
    this.placeRing(cx);
    this.revealRing(cx, key);
    return card;
  }
  // For the debug report: where the card's view is on its page (view: y from the rows' top,
  // and its height) and where the control with the ring is in the rows (ringAt: top and
  // bottom, or null in the head or foot or before it is measured).
  cardView() {
    const key = this.setPage === "links" || this.setPage === "senders" ? this.setPage : "main";
    const place = this.cardPlace(key);
    const i = this.cardRing ? (this.cardStops ?? []).findIndex((s) => s.id === this.cardRing) : -1;
    return { view: { y: place.y, h: place.viewH }, ringAt: i >= 0 && this.cardRoot ? this.ringSpan(this.cardRoot, i) : null };
  }
  // A column of the card's rows whose controls the card can scroll into view for the ring.
  // Its kids (elements, or functions that build an element or a list of them) are built in
  // order, so the ring's stops each one adds are known (from and to in cardStops). A kid
  // that is itself a column is linked (cols), and its height is the sum of its parts; every
  // other part's height is kept as it draws, by the part (cardSizes) and by its place in the
  // column (cardSlots). A part's key is its kid's place in the list it was built from, its
  // place in what that kid returned, and the first control it holds, so a row that comes or
  // goes elsewhere leaves the other parts' heights right. A part that is new and not measured
  // yet takes the height last measured in its place, which Herdr may not report again when
  // it did not change; revealRing checks the sum against the rows' measured height. pad is
  // the column's padding and border at the top and again at the bottom; gap the space
  // between its parts.
  cardCol(el, gap, pad, kids, path = this.cardKidPath ?? "card") {
    const node = { el: null, gap, pad, path, items: [], keys: [], cols: [], shape: "" };
    const els = [];
    const owners = [];
    // A kid that returns CardParts is several kids, each its own part (a row with controls
    // under it, such as Shorten long messages and its line steppers).
    const add = (k, n) => {
      const from = (this.cardStops ?? []).length;
      const at = els.length;
      this.cardKidPath = `${path}/${n}`;
      this.cardColLast = null;
      const out = typeof k === "function" ? k() : k;
      if (out instanceof CardParts) { out.kids.forEach((x, m) => add(x, `${n}-${m}`)); return; }
      const inner = this.cardColLast;
      const list = [out].flat().filter(Boolean);
      if (!list.length) return;
      const to = (this.cardStops ?? []).length;
      const first = to > from ? this.cardStops[from].id : "";
      const col = list.length === 1 && inner?.el === list[0] ? inner : null;
      const item = { from, to, first: at, last: at + list.length - 1, child: col };
      list.forEach((_x, j) => { node.keys.push(`${path}/${n}.${j}:${first}`); node.cols.push(col); owners.push(item); });
      els.push(...list);
      node.items.push(item);
    };
    kids.forEach((k, n) => add(k, n));
    this.cardKidPath = null;
    node.shape = node.keys.map((k, j) => (node.cols[j] ? `${k}{${node.cols[j].shape}}` : k)).join(",");
    const sizes = (this.cardSizes ??= {});
    const slots = (this.cardSlots ??= {});
    const sized = els.map((x, i) => {
      if (node.cols[i]) return x;
      const k = node.keys[i];
      const slot = `${path}#${i}`;
      const onSize = (size, cx) => {
        const h = size.height / this.zoom();
        slots[slot] = h;
        if (Math.abs((sizes[k] ?? -1) - h) <= 0.5) return;
        sizes[k] = h;
        if (this.ringShow) cx.notify();
      };
      // For the tests: the part's key, its place, and the controls it holds (cardItem).
      onSize.cardPath = k;
      onSize.cardSlot = slot;
      onSize.cardItem = owners[i];
      return x.on_size_change(onSize);
    });
    node.el = el.children(sized);
    this.cardColLast = node;
    // The rows' own column (a page's key, no slash) is where a search for the ring starts.
    if (!path.includes("/") && path !== "card") this.cardRoot = node;
    return node.el;
  }
  // The height of a column's part j, and of a whole column: null while one it needs has not
  // been measured.
  cardPartH(node, j) {
    if (node.cols[j]) return this.cardColH(node.cols[j]);
    return this.cardSizes?.[node.keys[j]] ?? this.cardSlots?.[`${node.path}#${j}`] ?? null;
  }
  cardColH(node) {
    let sum = 2 * node.pad;
    for (let j = 0; j < node.keys.length; j++) {
      const h = this.cardPartH(node, j);
      if (h == null) return null;
      sum += h + (j > 0 ? node.gap : 0);
    }
    return sum;
  }
  // Where the control at stop i is in the card's rows: [top, bottom] from the rows' top, or
  // null when it is not in them (the head and foot always show) or a height it needs has not
  // been measured yet.
  ringSpan(node, i, y = 0, head = false) {
    const it = node?.items.find((x) => i >= x.from && i < x.to);
    if (!it) return null;
    let at = y + node.pad;
    for (let j = 0; j < it.first; j++) {
      const h = this.cardPartH(node, j);
      if (h == null) return null;
      at += h + node.gap;
    }
    if (it.child) {
      const span = this.ringSpan(it.child, i, at, head);
      // With head, a control in an open rule stands for the whole rule, so a scroll to it
      // shows as much of the rule as fits, from its first line.
      if (!span || !head || !it.child.ruleShell) return span;
      const h = this.cardColH(it.child);
      return [at, h == null ? span[1] : Math.max(span[1], at + h)];
    }
    let end = at;
    for (let j = it.first; j <= it.last; j++) {
      const h = this.cardPartH(node, j);
      if (h == null) return null;
      end += h + (j < it.last ? node.gap : 0);
    }
    return [at, end];
  }
  // The ring moved: a scroll to it is pending (ringShow), for this page, from now. id: a
  // control to show in place of the ring's; head: the whole open rule holding it (ruleShell),
  // from its first line, as much as fits.
  askReveal(id = null, head = false) { this.ringDone = null; this.ringShow = { key: this.cardPageKey(), at: Date.now(), id, head }; }
  cardPageKey() { return this.setPage === "links" || this.setPage === "senders" ? this.setPage : "main"; }
  // After the ring moves (ringShow), the card scrolls so the control with it shows in full
  // (cardReveal), by bringing one mark into view as the keys do, from the next frame. Nothing
  // moves when it shows already, or for a control in the head or foot. It waits for the
  // heights it needs, for REVEAL_WAIT at the most; the user's own scroll (the wheel or the
  // keys), a press, another page or closing the card drops it, until the timer asks Herdr for
  // the scroll (ringDone is then no longer this one's). From there stopReveal has it.
  revealRing(cx, key) {
    const want = this.ringShow;
    if (!want) return;
    if (want.key !== key || Date.now() - want.at > REVEAL_WAIT) { this.ringShow = null; return; }
    const id = want.id ?? this.cardRing;
    const i = id ? this.cardStops.findIndex((s) => s.id === id) : -1;
    const root = this.cardRoot;
    const handle = this.cardScrolls?.[key] ?? null;
    if (i < 0 || !handle || !root?.items.some((x) => i >= x.from && i < x.to)) { this.ringShow = null; return; }
    // The rows' height as drawn, once it is known to fit their parts as they are now: measured
    // since they last changed, or equal to the sum of their parts. Until then it waits, so a
    // scroll is never worked out from a height a row that came or went has made stale.
    const h = this.cardBody?.key === key ? this.cardBody.h : null;
    const sum = this.cardColH(root);
    const fresh = h != null && sum != null && (Math.abs(h - sum) <= 2 || this.cardBody.shape === root.shape);
    const span = fresh ? this.ringSpan(root, i, 0, want.head) : null;
    if (!span) return;
    this.ringShow = null;
    // Until the view is next found held in (settingsCard), or the reader scrolls or presses.
    const done = this.ringDone = { key, at: Date.now(), id: want.id, head: want.head };
    const place = this.cardPlace(key);
    const r = cardReveal(span[0], span[1], place.y, h, place.viewH);
    if (!r) return;
    const go = () => { place.y = r.y; place.due = Date.now(); place.still = false; handle.scroll_to_item(1 + r.mark); };
    if (cx?.timer) this.after(cx, 0, (cx) => { if (this.ringDone === done) { go(); cx.notify(); } });
    else go();
  }
  // The wheel, a press or another page stops a scroll to the ring. One asked for already (due)
  // can't be taken back: Herdr does it in the second draw after (0.1.20), by where its mark is
  // drawn then. So the marks go where the view is, and the place is read from the list (still, in
  // settingsCard, which cx asks for), until the next scroll is asked for. For REVEAL_WAIT
  // every wheel and press asks for that draw, so the marks keep up with the view. Only with the
  // always-drawn bar, since without it Herdr works the scroll out a draw earlier, and where the
  // list tells its place (scrollPos, Herdr 0.1.18).
  stopReveal(cx = null, key = this.cardPageKey()) {
    this.ringShow = null;
    this.ringDone = null;
    const place = this.cardPlace(key);
    if (!place.due || !this.cardBar) return;
    if (place.still && Date.now() - place.due > REVEAL_WAIT) { place.due = null; return; }
    place.still = true;
    cx?.notify();
  }
  // The ring's control was not drawn this time (a press or a file change took it away, and no
  // press said where the ring goes): the ring goes to the control that now follows where it
  // was, after the last one before it that is still drawn, passing over text fields (which
  // would take the keyboard). It shows from the next frame, which a frame's context asks for.
  placeRing(cx) {
    if (!this.cardRing) return;
    const ids = this.cardStops.map((s) => s.id);
    if (ids.includes(this.cardRing)) { this.ringIds = ids; return; }
    const old = this.ringIds ?? [];
    let j = old.indexOf(this.cardRing);
    if (j < 0) j = old.length;
    let i = 0;
    while (--j >= 0) if (ids.includes(old[j])) { i = ids.indexOf(old[j]) + 1; break; }
    const stops = this.cardStops;
    while (i < stops.length && stops[i].field) i++;
    this.cardRing = stops[i]?.id ?? [...stops].reverse().find((s) => !s.field)?.id ?? null;
    this.askReveal();
    this.ringIds = ids;
    if (cx?.timer) this.after(cx, 0, (cx) => cx.notify());
  }
  setCardW() { return Math.max(200, Math.min(CARD_W, this.pw() - 2 * CARD_GAP)); }
  // Where the card's view is on a page (y, from the top of its rows), as the keys left it and
  // the wheel moved it since, and the view's height as last drawn. A new opening starts over.
  cardPlace(key) { return ((this.cardPlaces ??= {})[key] ??= { y: 0, viewH: 0 }); }
  // A key or a settingsScroll command: the view moves a line, a page, or to the top or end
  // (cardScroll), by bringing one mark into view. Nothing happens on a Herdr with no
  // ScrollHandle, or before the rows have been measured.
  cardScrollBy(kind) {
    this.ringShow = null;
    this.ringDone = null;
    const key = this.cardPageKey();
    const handle = this.cardScrolls?.[key];
    const h = this.cardBody?.key === key ? this.cardBody.h : null;
    const place = this.cardPlace(key);
    const r = handle && h ? cardScroll(kind, place.y, h, place.viewH) : null;
    if (!r) return false;
    place.y = r.y;
    place.due = null;
    place.still = false;
    handle.scroll_to_item(1 + r.mark);
    return true;
  }
  // The wheel or trackpad moved the card: its place follows, so the keys go on from there.
  // The rows and the area both listen (the area's own scrolling may stop the event before
  // the area's listener runs); the same event reaching both counts once.
  cardWheel(e, key, from, cx = null) {
    const dy = Number(e?.delta?.y) || 0;
    if (!dy) return;
    const place = this.cardPlace(key);
    const k = `${e?.position?.x},${e?.position?.y},${dy},${e?.touch_phase}`;
    if (from === "area" && place.wheelKey === k) return;
    place.wheelKey = from === "rows" ? k : null;
    this.stopReveal(cx, key);
    const h = this.cardBody?.key === key ? this.cardBody.h : 0;
    place.y = Math.max(0, Math.min(Math.max(0, h - place.viewH), place.y - dy));
  }

  // The close and back buttons sit 5 px out, so their glyphs (not their boxes) are on the inset.
  // The settings key (,) is in the sliders icon's tooltip and on the keys sheet.
  cardHead(t, page, close, pad) {
    const back = (_e, cx) => { this.dropField(); this.leaveLinks(); this.stopReveal(cx); this.setPage = "main"; this.ringMove(page === "senders" ? "th-set-senders" : "th-set-links"); cx.notify(); };
    return h_flex().flex_none().h(CARD_HEAD).px(pad).gap(8).items_center().border_b(1).border_color(t.border)
      .when(Boolean(page), (el) => el.child(this.cardStop(this.iconButton(t, "th-set-back", "chevron-left", "Back to settings", back).ml(-5), t, "th-set-back", back, { radius: 5, label: "Back to settings" })))
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().text_color(t.foreground).child(page === "links" ? "Link rules" : page === "senders" ? "Sender rules" : "Settings"))
      .child(this.cardStop(this.iconButton(t, "th-set-close", "x", "Close (Esc)", close).mr(-5), t, "th-set-close", close, { radius: 5, label: "Close" }));
  }

  // The card's foot, under the scroll: the mod's name and version (versionRow), and "? keybindings",
  // the way to every key while the key hints are off. The chat's agent, counts and title
  // were here with the floating top; the owner wants the version here, and the chat's stats
  // are now the status line at the pane's foot (statusRow).
  cardFoot(t, pad) {
    const keys = (_e, cx) => { cx.stop_propagation(); this.action("keys", cx); cx.notify(); };
    return h_flex().id("th-set-foot").flex_none().h(CARD_FOOT).px(pad).gap(8).items_center().border_t(1).border_color(t.border)
      .child(this.versionRow(t))
      .child(this.cardStop(h_flex().id("th-set-keys").flex_none().gap(4).items_center().cursor_pointer().tooltip("All keybindings (?)")
        .on_click(keys)
        .child(this.kbd(t, "?")).child(div().flex_none().text_size(12).text_color(t.muted).child("keybindings")), t, "th-set-keys", keys, { radius: 4, label: "All keybindings" }));
  }

  // The pieces every row of the card is made of. A row is 28 px high at least, 4 px from the
  // next in its group; a group's label is 6 px over its first row, and groups are 20 px apart
  // (the rows' gap). Text a person reads is muted at the faintest; dim is for decoration.
  cardKit(t) {
    const label = (text) => div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child(text);
    const note = (text, color = t.muted) => div().text_size(12).line_height("16px").text_color(color).child(text);
    // A group is a column (cardCol); its kids may be functions that build them.
    const group = (title, kids) => this.cardCol(v_flex().gap(4), 4, 0,
      [div().pb(2).text_size(11).font_semibold().text_color(t.muted).child(title), ...kids]);
    // 32 by 18 with a 14 px knob. Off, the track has a `muted` outline, since the track alone
    // barely shows on the card (full `muted`, so the edge reaches 3:1 on light themes too); the
    // outline takes a px of the padding so the knob stays put.
    const toggle = (on) => div().flex_none().w(32).h(18).rounded(9).flex().items_center()
      .when(on, (el) => el.p(2).justify_end().bg(t.ansi5))
      .when(!on, (el) => el.p(1).bg(t.border).border_1().border_color(t.muted))
      .child(div().size(14).rounded(7).bg(on ? t.background : t.muted));
    // A switch row: the whole row flips it.
    const sw = (id, text, on, act, value = null) => {
      const press = (_e, cx) => { cx.stop_propagation(); this.action(act, cx); cx.notify(); };
      return this.cardStop(h_flex().id(id).min_h(28).gap(8).items_center().cursor_pointer()
        .on_click(press)
        .child(label(text))
        .when(Boolean(value), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(value)))
        .child(toggle(on)), t, id, press, { role: "switch", label: text });
    };
    const step = (id, icon, act, ok, name) => {
      const press = (_e, cx) => { cx.stop_propagation(); if (ok) this.action(act, cx); cx.notify(); };
      return this.cardStop(div().id(id).flex_none().size(24).flex().items_center().justify_center().rounded(6)
        .border_1().border_color(t.border).bg(t.background).cursor_pointer()
        .when(!ok, (el) => el.opacity(0.4))
        .hover((s) => s.bg(t.hover))
        .on_click(press)
        .child(svg(ICON(icon)).size(12).text_color(t.muted)), t, id, press, { label: name });
    };
    const stepper = (key, name) => {
      const [lo, hi] = RANGES[key];
      const v = this.prefs[key];
      return h_flex().min_h(28).gap(6).items_center()
        .child(label(name))
        .child(step(`th-${key}-minus`, "minus", `${key}:-`, v > lo, `${name} down`))
        .child(div().flex_none().w(20).text_center().text_size(13).font_family(this.mono()).text_color(t.foreground).child(String(v)))
        .child(step(`th-${key}-plus`, "plus", `${key}:+`, v < hi, `${name} up`));
    };
    // A chooser: each choice its icon and its word, the chosen one filled. 28 px high, as a row.
    const choose = (id, cur, opts, act) => h_flex().flex_none().p(2).gap(2).rounded(6).border_1().border_color(t.border).bg(t.background)
      .children(opts.map(([v, word, icon]) => {
        const press = (_e, cx) => { cx.stop_propagation(); this.action(`${act}:${v}`, cx); cx.notify(); };
        return this.cardStop(h_flex().id(`${id}-${v}`).flex_none().h(22).px(8).gap(5).items_center().rounded(4).cursor_pointer()
          .text_size(12).bg(v === cur ? t.hover : alpha(t.hover, 0)).text_color(v === cur ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(press)
          .child(svg(ICON(icon)).size(13).flex_none())
          .child(word), t, `${id}-${v}`, press, { radius: 4, role: "radio_button" });
      }));
    const row = (text, ctl) => h_flex().min_h(28).gap(8).items_center().flex_wrap().child(label(text)).child(ctl);
    return { label, note, group, sw, stepper, choose, row, toggle };
  }

  // Reset to defaults, once, at the end of the page: every control on the card, faded when
  // every one is at its default. Link rules, sender rules and the keys of the Keybindings
  // section are never touched, which the line under the button says.
  resetRow(t) {
    const differ = this.prefsDiffer();
    const { note } = this.cardKit(t);
    const reset = (_e, cx) => { if (differ) this.action("resetSettings", cx); cx.notify(); };
    return v_flex().gap(6).items_start()
      .child(this.cardStop(this.button(t, "th-set-reset", "Reset to defaults", reset, "refresh", CARD_BUTTON)
        .when(!differ, (el) => el.opacity(0.45)), t, "th-set-reset", (e, cx) => { cx.stop_propagation(); reset(e, cx); }))
      .child(note("Link rules, sender rules and keybindings stay."));
  }
  prefsDiffer() { return CARD_KEYS.some((k) => this.prefs[k] !== DEFAULTS[k]); }
  // Under Reset: what the window's Threads panes hold by the mod's own estimate, beside the
  // guard's limit (budget.js memoryLine). A plain line, not a control and not a setting; a pane
  // outside the window's registry, or a window with no estimate yet, has no line at all.
  memoryRow(t) {
    let line = null;
    try { line = this.mem ? memoryLine(windowBytes()) : null; } catch { line = null; }
    if (!line) return null;
    return div().id("th-set-memory").text_size(12).line_height("16px").text_color(t.muted).tooltip(line.tip).child(line.text);
  }

  // A row that opens a rules page: its name, how many rules the file holds (or None), how
  // many are not working in the blocked color, and a chevron. Each page has its own row
  // method, so the row can move to another section on its own (CARD_SECTIONS).
  pageEntry(t, id, page, name, n, bad) {
    const open = (_e, cx) => { cx.stop_propagation(); this.dropField(); this.leaveLinks(); this.stopReveal(cx); this.setPage = page; this.ringMove("th-set-back"); cx.notify(); };
    return this.cardStop(h_flex().id(id).min_h(28).gap(8).items_center().cursor_pointer().rounded(6)
      .hover((s) => s.bg(t.hover))
      .on_click(open)
      .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child(name))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(n ? String(n) : "None"))
      .when(bad > 0, (el) => el.child(div().flex_none().text_size(12).text_color(t.blocked).child(`${bad} not working`)))
      .child(svg(ICON("chevron-right")).size(13).flex_none().text_color(t.dim)), t, id, open, { label: name });
  }
  linkRulesEntry(t) {
    const bad = (this.linkList ?? []).filter((r) => r.why || r.rule?.slow).length;
    return this.pageEntry(t, "th-set-links", "links", "Link rules", this.linkCount ?? 0, bad);
  }
  senderRulesEntry(t) {
    const bad = (this.senderList ?? []).filter((r) => r.why).length;
    return this.pageEntry(t, "th-set-senders", "senders", "Sender rules", this.senderCount ?? 0, bad);
  }

  // A message color: its name, then a dot for each preset (ui.js BUBBLES) and, when the file
  // holds one, its own #rrggbb. The color's name is the dot's tooltip; the chosen one has a
  // ring. Each dot is 24 px across (a 16 px color in a 2 px ring and 2 px of air), 2 px apart.
  // On one line with the name when they fit beside its 96 px; else the name above and the dots
  // 6 px under it, from the left edge. Plain, and a color drawn as an outline, get a muted
  // edge, since their fill alone barely shows on the card.
  colorRow(t, key, name, w) {
    const cur = this.prefs[key];
    const agent = key === "agentBubbleColor";
    const names = Object.keys(BUBBLES);
    const list = cur.startsWith("#") ? [...names, cur] : names;
    const word = (v) => (v.startsWith("#") ? v : `${v[0].toUpperCase()}${v.slice(1)}`);
    const dotsW = list.length * SWATCH + (list.length - 1) * 2;
    const oneLine = 96 + 8 + dotsW <= w - 2 * cardPad(w);
    const dots = h_flex().flex_none().gap(2).flex_wrap().children(list.map((v) => {
      const st = bubbleStyle(v, t, agent);
      const on = v === cur;
      const press = (_e, cx) => { cx.stop_propagation(); this.action(`${key}:${v}`, cx); cx.notify(); };
      return this.cardStop(div().id(`th-${key}-${v}`).flex_none().size(SWATCH).rounded(SWATCH / 2).p(2).cursor_pointer()
        .border_2().border_color(on ? t.accent : alpha(t.accent, 0))
        .tooltip(`${word(v)}${v === DEFAULTS[key] ? " · default" : ""}`)
        .on_click(press)
        .child(div().size_full().rounded(8).bg(st.fill).border_1().border_color(st.outline || v === "plain" ? t.muted : st.fill)),
      // A rounded square, not a circle, so it is not taken for the chosen color's ring.
      t, `th-${key}-${v}`, press, { radius: 5, role: "radio_button", label: `${name}: ${word(v)}` });
    }));
    const title = div().text_size(13).text_color(t.foreground).child(name);
    return oneLine
      ? h_flex().id(`th-${key}-row`).min_h(28).gap(8).items_center().child(title.flex_1().min_w(96)).child(dots)
      : v_flex().id(`th-${key}-row`).gap(6).child(title).child(dots);
  }

  // The settings file: its path, cut at a slash from its start so it begins with a whole
  // folder (cutPath), with the whole path in its tooltip, and Copy path, which says "Copied"
  // in its own place. Under a 320 px card the button says Copy.
  fileRow(t, w) {
    const copied = this.copied?.id === "settings-path";
    const word = copied ? "Copied" : w < 320 ? "Copy" : "Copy path";
    const path = tilde(this.prefsPath());
    // The button: its padding and border, the icon and its gap, and the word.
    const button = 2 * CARD_BUTTON.px + 2 + CARD_BUTTON.icon + CARD_BUTTON.gap + Math.ceil(word.length * 12 * 0.55);
    const room = w - 2 * cardPad(w) - 6 - button;
    const copy = (_e, cx) => { this.copy(this.prefsPath(), "settings-path", null, cx, true); cx.notify(); };
    return h_flex().gap(6).items_center()
      .child(div().id("th-set-path").flex_1().min_w(0).truncate().text_size(11.5).font_family(this.mono()).text_color(t.muted)
        .tooltip(path).child(cutPath(path, Math.floor(room / (11.5 * MONO_EM)))))
      .child(this.cardStop(this.button(t, "th-set-copy", word, copy, copied ? "check" : "copy", CARD_BUTTON), t, "th-set-copy", (e, cx) => { cx.stop_propagation(); copy(e, cx); }, { label: "Copy the settings file's path" }));
  }

  // The quote key field's note: a letter that cannot be the quote key, and why it stays.
  quoteNote() {
    const d = this.quoteDraft;
    const q = this.quoteKey;
    if (d == null || d === q) return this.quoteFileNote ?? null;
    if (d === "") return `Type one letter. The quote key stays ${q}.`;
    if (/^[a-z]$/.test(d)) return `${d} is a Threads key already. The quote key stays ${q}.`;
    return `One letter, a to z. The quote key stays ${q}.`;
  }

  // The Link rules page: what a link rule is, then each rule in the file with its type's
  // icon, its name, its description, its example with the linked part marked and the address
  // that opens, and its switch (or why the mod will not run it). A press on a row opens the
  // rule in place, as Edit does; Delete takes it at once, with Undo. The rules change on the
  // card and in the file alike. Rule cards are 8 px apart (boxes with borders).
  linkRulesRows(t, w) {
    const { note, group } = this.cardKit(t);
    const list = this.linkList ?? [];
    const e = this.ruleEdit?.kind === "links" ? this.ruleEdit : null;
    const edit = this.rulesEditable("links");
    // Notes on the link rules that are not about one rule ("links is not a list").
    const other = (this.linkNotes ?? []).filter((n) => !/^Link rule \d+:/.test(n));
    // Placed first and built in that order, so Tab takes them as drawn.
    const slots = list.map((_r, i) => (e?.at === i ? "edit" : i));
    if (e && e.at == null) slots.splice(Math.min(e.insertAt, slots.length), 0, "edit");
    if (this.ruleUndo?.kind === "links") slots.splice(Math.min(this.ruleUndo.at, slots.length), 0, "undo");
    const rows = slots.map((x) => () => (x === "edit" ? this.ruleEditor(t) : x === "undo" ? this.undoLine(t) : this.ruleRow(t, list[x], x, edit)));
    const add = (_e, cx) => { this.openRule(null); cx.notify(); };
    return [
      note("A link rule turns text in a reply into a link. A rule can make ACME-412 open its ticket.", t.muted),
      () => group(`Rules${list.length ? ` · ${list.length}` : ""}`, [() => (rows.length ? this.cardCol(v_flex().gap(8), 8, 0, rows) : note("No rules yet."))]),
      () => (!list.length && !e && edit ? this.ruleExamples(t) : null),
      ...other.map((n) => note(n, t.blocked)),
      list.length >= 2 ? note("When two rules match the same text, the higher one wins.") : null,
      () => (edit && !e && list.length < MAX_RULES
        ? h_flex().child(this.cardStop(this.button(t, "th-rule-add", "Add rule", add, "plus", CARD_BUTTON), t, "th-rule-add", (e, cx) => { cx.stop_propagation(); add(e, cx); })) : null),
      () => group("File", [
        note(edit ? "Rules are kept under \"links\" in the settings file. A change made there shows here within a second."
          : writable(this.prefsRaw) ? "\"links\" in the settings file is not a list now, so rules change only in the file until it is fixed."
            : "The settings file does not read as settings now, so rules change only in the file until it is fixed."),
        () => this.fileRow(t, w),
        this.prefsError ? note(this.prefsError, t.blocked) : null,
      ]),
    ].filter(Boolean);
  }

  // A rule's card (settings-spacing 6): 12 px in, its lines 4 px apart. The type's icon, 8 px,
  // the name, then Edit and Delete, always shown (a button that shows only under the pointer
  // cannot be found and pushes the name aside), 4 px apart, then 12 px and the switch in a 36
  // by 24 hit area, at the far right so the switches line up down the list. A rule Threads
  // will not run has its warning mark in the switch's place.
  ruleRow(t, r, i, edit = false) {
    const { toggle } = this.cardKit(t);
    const why = r.why ?? r.rule?.slow ?? null;
    const bad = why != null;
    const ex = this.ruleExample(r);
    const open = (_e, cx) => { cx.stop_propagation(); this.openRule(i); cx.notify(); };
    const del = (_e, cx) => { cx.stop_propagation(); this.removeRule(i, cx); cx.notify(); };
    const flip = (_e, cx) => { cx.stop_propagation(); this.toggleRule(i, cx); cx.notify(); };
    const end = (id) => div().when(Boolean(id), (el) => el.id(id)).flex_none().w(36).h(24).ml(4).flex().items_center().justify_center();
    return v_flex().id(`th-rule-${r.n}`).p(12).gap(4).rounded(6).border_1()
      .border_color(bad ? alpha(t.blocked, 0.55) : t.border).when(bad, (el) => el.bg(alpha(t.blocked, 0.07)))
      .when(edit, (el) => el.cursor_pointer().on_click(open))
      .child(h_flex().gap(8).items_center()
        .child(svg(ICON(LINK_ICON[r.type] ?? "regex")).size(14).flex_none().text_color(t.dim).when(!bad && !r.on, (el) => el.opacity(0.55)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(!bad && !r.on ? t.muted : t.foreground).child(r.name))
        .when(!bad && !r.on, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child("Off")))
        .when(edit, (el) => el.child(h_flex().flex_none().gap(4)
          .child(this.cardStop(this.ruleIcon(t, `th-rule-edit-btn-${r.n}`, "pencil", "Edit rule", open), t, `th-rule-edit-btn-${r.n}`, open, { radius: 5 }))
          .child(this.cardStop(this.ruleIcon(t, `th-rule-delete-btn-${r.n}`, "trash", "Delete rule", del, true), t, `th-rule-delete-btn-${r.n}`, del, { radius: 5 }))))
        .child(bad ? end(null).child(svg(ICON("alert")).size(14).text_color(t.blocked))
          : edit ? this.cardStop(end(`th-rule-on-${r.n}`).cursor_pointer().tooltip(r.on ? "Switch off" : "Switch on")
            .on_click(flip)
            .child(toggle(r.on)), t, `th-rule-on-${r.n}`, flip, { radius: 5, role: "switch", label: `${r.name}: ${r.on ? "on" : "off"}` })
            : div().flex_none().text_size(12).text_color(t.muted).child(r.on ? "On" : "Off")))
      .child(v_flex().gap(4).when(!bad && !r.on, (el) => el.opacity(0.55))
        .when(Boolean(r.description), (el) => el.child(div().text_size(12).text_color(t.muted).child(r.description)))
        .child(this.examplePieces(t, ex))
        .when(Boolean(ex.under), (el) => el.child(div().min_w(0).truncate().text_size(11).font_family(this.mono()).text_color(t.muted).child(ex.under))))
      .when(bad, (el) => el.child(div().text_size(12).text_color(t.blocked).child(`Not working: ${why}`)));
  }

  // Edit and Delete on a rule's card: a 24 px icon button, the icon dim with no fill at rest;
  // under the pointer the hover fill and the foreground, or for Delete the blocked color on a
  // 12% tint of it. Its tooltip is also what a screen reader says.
  ruleIcon(t, id, icon, tip, onClick, danger = false) {
    // `muted` at rest, not `dim`: a control a person has to find needs 3:1 on light themes too.
    return div().id(id).flex_none().size(24).flex().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(t.muted)
      .hover((s) => (danger ? s.bg(alpha(t.blocked, 0.12)).text_color(t.blocked) : s.bg(t.hover).text_color(t.foreground)))
      .tooltip(tip).accessibility_label(tip).role("button")
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(svg(ICON(icon)).size(14));
  }

  // An example as a reply would show it, the part a rule links underlined in the accent.
  examplePieces(t, ex) {
    return ex.pieces
      ? h_flex().flex_wrap().text_size(12).text_color(t.muted).children(ex.pieces.map((p) => (p.url
        ? div().flex_none().underline().text_color(t.accent).child(p.t)
        : div().flex_none().whitespace_nowrap().child(p.t))))
      : div().text_size(12).text_color(t.muted).child(ex.line);
  }

  // A small bordered button inside a rule (Use, Open, the type's Change): 24 px high, the
  // least anything pressed is.
  miniButton(t, id, label, onClick) {
    return div().id(id).flex_none().h(24).px(8).flex().items_center().rounded(6).cursor_pointer()
      .border_1().border_color(t.border).bg(t.background).text_size(12).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(label);
  }

  // Where a deleted rule was: a quiet dashed line, 32 px high, with Undo as a 24 px text button.
  // No confirm step: Undo is the way back.
  undoLine(t) {
    const undo = (_e, cx) => { cx.stop_propagation(); this.undoRemove(cx); cx.notify(); };
    return h_flex().id("th-rule-undo-line").min_h(32).pl(12).pr(4).gap(8).items_center().rounded(6).border_1().border_dashed().border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(`Deleted ${this.ruleUndo.name}.`))
      .child(this.cardStop(div().id("th-rule-undo").flex_none().h(24).px(8).flex().items_center().rounded(5).cursor_pointer()
        .text_size(12).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_click(undo)
        .child("Undo"), t, "th-rule-undo", undo, { radius: 5 }));
  }

  // No rules: the two types that fill a rule, in dashed boxes. Use opens a new rule with that
  // type pressed.
  ruleExamples(t) {
    return this.cardCol(v_flex().gap(6), 6, 0, [
      div().text_size(11).font_semibold().text_color(t.muted).child("Templates, not rules until you keep one"),
      ...["ticket", "pull-request"].map((k) => () => {
        const tpl = LINK_TEMPLATES[k];
        const use = (_e, cx) => { this.openRule(null); this.chooseType(k); cx.notify(); };
        return h_flex().id(`th-rule-example-${k}`).p(12).gap(8).items_center().rounded(6).border_1().border_dashed().border_color(t.border)
          .child(svg(ICON(LINK_ICON[k])).size(14).flex_none().text_color(t.dim))
          .child(v_flex().flex_1().min_w(0).gap(4)
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child(tpl.word))
            .child(div().text_size(12).text_color(t.muted).child(tpl.line)))
          .child(this.miniStop(t, `th-rule-use-${k}`, "Use", use, `Use ${tpl.word}`));
      })]);
  }

  // The open rule: Type, then Name, Description, Finds, Opens and Example, the line that says
  // what the rule does to its example, and Keep rule with the rest. A Keep rule that was not
  // saved has the File line's reason under the buttons too, while the File line shows it: a
  // tall rule can push the foot of the page out of view (issue 114).
  ruleEditor(t) {
    const e = this.ruleEdit;
    const d = e.draft;
    const { note } = this.cardKit(t);
    const isNew = e.at == null;
    const label = (text) => this.ruleLabel(t, text);
    // Built as each field draws, so Reference takes its place after Finds. The hint's text
    // may shrink and wrap (min_w(0)), so in a narrow card it wraps inside the card, with
    // Reference after it or on the line under it.
    const hints = {
      description: () => note("It shows under the name in the list."),
      pattern: () => h_flex().flex_wrap().gap(4).text_size(12).text_color(t.muted)
        .child(div().min_w(0).child("A JavaScript regular expression. Capitals count."))
        .child(this.referenceLink(t)),
      url: () => note("An address that starts with https://. $1 puts in what the first ( ) found; {repo} is this session's repository."),
    };
    const field = ([k, name]) => this.ruleField(t, e, k, name, hints[k]);
    const typeRows = (isNew && !e.touched) || e.typeOpen;
    const tpl = LINK_TEMPLATES[d.type] ?? LINK_TEMPLATES.custom;
    const typeBlock = () => (typeRows
      ? this.cardCol(v_flex().gap(4), 4, 0, [label("Type"), ...LINK_TYPES.map((k) => () => {
          const on = d.type === k;
          const x = LINK_TEMPLATES[k];
          const choose = (_e, cx) => { cx.stop_propagation(); this.chooseType(k); cx.notify(); };
          return this.cardStop(h_flex().id(`th-rule-type-${k}`).p(6).gap(8).items_center().rounded(5).cursor_pointer().border_1()
            .border_color(on ? t.accent : t.border).bg(on ? t.hover : t.background)
            .hover((s) => s.bg(t.hover))
            .on_click(choose)
            .child(svg(ICON(LINK_ICON[k])).size(13).flex_none().text_color(on ? t.foreground : t.dim))
            .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(x.word))
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(x.line)), t, `th-rule-type-${k}`, choose, { radius: 5, role: "radio_button", label: x.word });
        }), !isNew || e.touched ? note("The label changes; the fields stay.") : null])
      : h_flex().gap(6).items_center()
        .child(label("Type"))
        .child(svg(ICON(LINK_ICON[d.type] ?? "regex")).size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(tpl.word))
        .child(this.miniStop(t, "th-rule-type-change", "Change", (_e, cx) => { e.typeOpen = true; this.ringMove(`th-rule-type-${d.type}`); cx.notify(); }, "Change the type")));
    const fields = RULE_FIELDS.map((f) => () => field(f));
    const r = e.stale ? e.lastGood : e.result;
    const result = () => r
      ? v_flex().id("th-rule-result").gap(2).when(e.stale, (el) => el.opacity(0.45))
        .child(this.examplePieces(t, r))
        .when(Boolean(r.under), (el) => el.child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).font_family(this.mono()).text_color(t.muted).child(r.under))
          .when(Boolean(r.url) && !e.stale, (el2) => el2.child(this.miniStop(t, "th-rule-open", "Open", (_e, cx) => { cx.open_url?.(r.url); }, "Open the example's link")))))
        .when(Boolean(r.beaten) && !e.stale, (el) => el.child(note(this.beatenLine(e, r.beaten, "takes this text first"), t.muted)))
      : null;
    return this.ruleShell(t, e, [typeBlock, ...fields, result, () => this.ruleButtons(t, e),
      () => (this.refusedHere(e) ? this.cardKit(t).note(e.refused, t.blocked) : null)]);
  }

  // The parts both rule editors share. A field's label.
  ruleLabel(t, text) { return div().text_size(11.5).font_medium().text_color(t.muted).child(text); }
  // A mini button (Use, Open, Change) as a ring stop.
  miniStop(t, id, word, press, name = null) { return this.cardStop(this.miniButton(t, id, word, press), t, id, press, { label: name }); }
  // Reference under Finds or Pattern: MDN's regular expression cheat sheet.
  referenceLink(t) {
    const open = (_e, cx) => { cx.stop_propagation(); cx.open_url?.(REGEX_REFERENCE); };
    return this.cardStop(div().id("th-rule-reference").flex_none().underline().cursor_pointer().tooltip(REGEX_REFERENCE)
      .on_click(open)
      .child("Reference"), t, "th-rule-reference", open, { radius: 3, role: "link", label: "Regular expression reference" });
  }
  // A field: its label, its box (the accent while it has the keys, the blocked color while
  // its fault shows), its fault as "Not working: why", and its hint.
  // The hint is a function, so a control in it takes its ring stop after the field's.
  ruleField(t, e, k, name, hint) {
    const { note } = this.cardKit(t);
    const shown = e.shown[k] ?? null;
    const tag = `${fieldTag(e.kind)}${k}`;
    const input = this.inputsOf(e.kind)[k];
    return v_flex().gap(3)
      .child(this.ruleLabel(t, name))
      .child(this.cardStop(h_flex().id(`th-rule-f-${k}`).h(26).px(7).items_center().rounded(5).border_1()
        .border_color(shown ? t.blocked : this.fieldFocused === tag ? t.accent : t.border).bg(t.background)
        .child(maybe(Input.new(input), "tab_stop", false).w_full().h_full().text_size(12.5).text_color(t.foreground)
          .when(k === "pattern" || k === "url" || k === "prefix", (el) => el.font_family(this.mono()))),
      t, `th-rule-f-${k}`, null, { field: { input, name: tag } }))
      .when(Boolean(shown), (el) => el.child(note(`Not working: ${shown}`, t.blocked)))
      .when(Boolean(hint), (el) => el.child(hint()));
  }
  // A rule higher in the list that takes the example first, and how to put this one above it.
  beatenLine(e, name, what) {
    return `${name} is higher in the list and ${what}. ${e.at != null && e.at > 0 ? "Move up puts this rule above it." : "Keep this rule, then Move up to put it above."}`;
  }
  // The open rule's box: the accent border, and over a new rule the line that says it is not kept.
  // A column (cardCol), 10 px in and a 1 px edge, its parts 10 px apart.
  ruleShell(t, e, kids) {
    const isNew = e.at == null;
    const el = this.cardCol(v_flex().id(isNew ? "th-rule-new" : `th-rule-edit-${e.at + 1}`).p(10).gap(10).rounded(6).border_1().border_color(t.accent), 10, 11, [
      isNew ? div().text_size(11).font_semibold().text_color(e.lost ? t.blocked : t.muted)
        .child(e.lost ? "This rule changed in the file or was removed. Keep rule adds it as a new rule."
          : e.template ? `New rule from ${e.template}, not kept yet` : "New rule, not kept yet") : null,
      ...kids]);
    // Its column, for a scroll to its top (ringSpan head).
    this.cardColLast.ruleShell = true;
    return el;
  }
  // Keep rule, Discard, and on a kept rule Move up (not the first), Duplicate and Delete.
  // Whether the open rule shows why its Keep rule was not saved: while the File line shows
  // that same reason. It goes when the file is fixed, the next Keep is saved, or the rule
  // closes. The same text in a second place, where the person is looking: a tall open rule
  // can push the File line out of view.
  refusedHere(e) { return Boolean(e.refused) && e.refused === this.prefsError; }
  ruleButtons(t, e) {
    const isNew = e.at == null;
    const big = (id, word, press, icon) => this.cardStop(this.button(t, id, word, press, icon, CARD_BUTTON), t, id, press);
    return h_flex().gap(6).flex_wrap()
      .child(big("th-rule-keep", "Keep rule", (_e, cx) => { this.keepRule(cx); cx.notify(); }, "check"))
      .child(big("th-rule-discard", "Discard", (_e, cx) => { this.closeRule(); cx.notify(); }, null))
      .when(!isNew && e.at > 0, (el) => el.child(big("th-rule-up", "Move up", (_e, cx) => { this.moveRuleUp(cx); cx.notify(); }, "chevron-up")))
      .when(!isNew, (el) => el
        .child(big("th-rule-dup", "Duplicate", (_e, cx) => { this.duplicateRule(); cx.notify(); }, "copy"))
        .child(big("th-rule-delete", "Delete", (_e, cx) => { this.removeRule(e.at, cx, e.kind); cx.notify(); }, "trash")));
  }

  // The Sender rules page, on the Link rules page's pattern: what a sender rule is, then
  // each rule in the file as a card (senderRow), the two examples with Use when there are
  // none, Add rule, a note not about one rule ("senders is not a list") in the blocked color
  // above File, and File. A press on a card opens the rule in place, as Edit does; Delete
  // takes it at once, with Undo.
  senderRulesRows(t, w) {
    const { note, group } = this.cardKit(t);
    const list = this.senderList ?? [];
    const e = this.ruleEdit?.kind === "senders" ? this.ruleEdit : null;
    const edit = this.rulesEditable("senders");
    const other = (this.senderNotes ?? []).filter((n) => !/^Sender rule \d+:/.test(n));
    // Placed first and built in that order, so Tab takes them as drawn.
    const slots = list.map((_r, i) => (e?.at === i ? "edit" : i));
    if (e && e.at == null) slots.splice(Math.min(e.insertAt, slots.length), 0, "edit");
    if (this.ruleUndo?.kind === "senders") slots.splice(Math.min(this.ruleUndo.at, slots.length), 0, "undo");
    const rows = slots.map((x) => () => (x === "edit" ? this.senderEditor(t) : x === "undo" ? this.undoLine(t) : this.senderRow(t, list[x], x, edit)));
    const add = (_e, cx) => { this.openRule(null, null, null, "senders"); cx.notify(); };
    return [
      note("A sender rule names who sent a prompt that was typed into the terminal. A rule can make \"[build-bot] nightly build green\" show as a message from build-bot.", t.muted),
      () => group(`Rules${list.length ? ` · ${list.length}` : ""}`, [() => (rows.length ? this.cardCol(v_flex().gap(8), 8, 0, rows) : note("No rules yet."))]),
      list.length >= 2 ? note("When two rules match the same prompt, the higher one wins.") : null,
      () => (edit && !e && list.length < MAX_RULES ? this.senderExamples(t, list) : null),
      () => (edit && !e && list.length < MAX_RULES
        ? h_flex().child(this.cardStop(this.button(t, "th-rule-add", "Add rule", add, "plus", CARD_BUTTON), t, "th-rule-add", (e, cx) => { cx.stop_propagation(); add(e, cx); })) : null),
      ...other.map((n) => note(n, t.blocked)),
      () => group("File", [
        note(edit ? "Rules are kept under \"senders\" in the settings file. A change made there shows here within a second."
          : writable(this.prefsRaw) ? "\"senders\" in the settings file is not a list now, so rules change only in the file until it is fixed."
            : "The settings file does not read as settings now, so rules change only in the file until it is fixed."),
        () => this.fileRow(t, w),
        this.prefsError ? note(this.prefsError, t.blocked) : null,
      ]),
    ].filter(Boolean);
  }

  // A sender rule's card, the box a link rule's has (ruleRow): 12 px in, lines 4 px apart.
  // Line 1: its type's icon (text-cursor for Starts with, regex for Pattern), its name (its
  // text when it has none), Off, Edit, Delete, and the switch at the far right, or the
  // warning mark in its place on a rule the mod will not run. Then its example with the
  // sender's name underlined, or "No example yet"; with the tag icon, what a match shows as,
  // or "Finds no sender in its example"; "Starts with" or "Pattern" and its text in the code
  // font, in a small box so a space at its end shows; and on a refused rule, why.
  senderRow(t, r, i, edit = false) {
    const { toggle } = this.cardKit(t);
    const bad = r.why != null;
    const off = !bad && !r.on;
    const ex = this.senderExample(r);
    const pattern = Boolean(r.pattern) && !r.prefix;
    const open = (_e, cx) => { cx.stop_propagation(); this.openRule(i, null, null, "senders"); cx.notify(); };
    const del = (_e, cx) => { cx.stop_propagation(); this.removeRule(i, cx, "senders"); cx.notify(); };
    const flip = (_e, cx) => { cx.stop_propagation(); this.toggleRule(i, cx, "senders"); cx.notify(); };
    const end = (id) => div().when(Boolean(id), (el) => el.id(id)).flex_none().w(36).h(24).ml(4).flex().items_center().justify_center();
    const text = r.prefix || r.pattern;
    return v_flex().id(`th-sender-${r.n}`).p(12).gap(4).rounded(6).border_1()
      .border_color(bad ? alpha(t.blocked, 0.55) : t.border).when(bad, (el) => el.bg(alpha(t.blocked, 0.07)))
      .when(edit, (el) => el.cursor_pointer().on_click(open))
      .child(h_flex().gap(8).items_center()
        .child(svg(ICON(pattern ? "regex" : "text-cursor")).size(14).flex_none().text_color(t.dim).when(off, (el) => el.opacity(0.55)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(off ? t.muted : t.foreground).child(r.name))
        .when(off, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child("Off")))
        .when(edit, (el) => el.child(h_flex().flex_none().gap(4)
          .child(this.cardStop(this.ruleIcon(t, `th-sender-edit-btn-${r.n}`, "pencil", "Edit rule", open), t, `th-sender-edit-btn-${r.n}`, open, { radius: 5 }))
          .child(this.cardStop(this.ruleIcon(t, `th-sender-delete-btn-${r.n}`, "trash", "Delete rule", del, true), t, `th-sender-delete-btn-${r.n}`, del, { radius: 5 }))))
        .child(bad ? end(null).child(svg(ICON("alert")).size(14).text_color(t.blocked))
          : edit ? this.cardStop(end(`th-sender-on-${r.n}`).cursor_pointer().tooltip(r.on ? "Switch off" : "Switch on")
            .on_click(flip)
            .child(toggle(r.on)), t, `th-sender-on-${r.n}`, flip, { radius: 5, role: "switch", label: `${r.name}: ${r.on ? "on" : "off"}` })
            : div().flex_none().text_size(12).text_color(t.muted).child(r.on ? "On" : "Off")))
      .child(v_flex().gap(4).when(off, (el) => el.opacity(0.55))
        .child(this.examplePieces(t, ex))
        .when(Boolean(ex.label), (el) => el.child(this.matchedLine(t, ex.label)))
        .when(Boolean(ex.under), (el) => el.child(div().text_size(12).text_color(t.muted).child(ex.under)))
        .when(Boolean(text), (el) => el.child(this.senderText(t, pattern ? "Pattern" : "Starts with", text))))
      .when(bad, (el) => el.child(div().text_size(12).text_color(t.blocked).child(`Not working: ${r.why}`)));
  }
  // What a match shows as: the tag icon and the label, in the accent.
  matchedLine(t, label, lead = null) {
    return h_flex().gap(6).items_center().min_w(0)
      .child(svg(ICON("tag")).size(13).flex_none().text_color(lead ? t.muted : t.accent))
      .when(Boolean(lead), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(lead)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.accent).child(label));
  }
  // "Starts with" or "Pattern", then the rule's text in the code font in a small box.
  senderText(t, word, text) {
    return h_flex().gap(6).items_center().min_w(0)
      .child(div().flex_none().text_size(11.5).font_family(this.mono()).text_color(t.muted).child(word))
      .child(div().min_w(0).truncate().px(4).rounded(3).border_1().border_color(t.border).bg(t.background)
        .text_size(11.5).font_family(this.mono()).text_color(t.foreground).child(text));
  }

  // What a sender rule does to its own example, kept until the list changes, in the shape
  // examplePieces draws: { pieces (the sender's name marked), label } on a match,
  // { pieces, under: "Finds no sender in its example" }, or { line: "No example yet" }. A
  // refused rule shows its example as it is.
  senderExample(r) {
    const k = this.senderListVer ?? 0;
    if (this.senderExKey !== k) { this.senderExKey = k; this.senderExMemo = new Map(); }
    const hit = this.senderExMemo.get(r);
    if (hit) return hit;
    let out;
    if (!r.example) out = { line: "No example yet" };
    else if (!r.rule) out = { pieces: [{ t: r.example }] };
    else {
      const m = ruleSender([r.rule], r.example);
      out = m ? { pieces: senderPieces(r.rule, r.example) ?? [{ t: r.example }], label: m.name ? `${m.name} · matched by rule` : "matched by rule" }
        : { pieces: [{ t: r.example }], under: "Finds no sender in its example" };
    }
    this.senderExMemo.set(r, out);
    return out;
  }

  // The templates no rule in the file has, under the rules, in dashed boxes, each with Use;
  // when every one is in use, a line says so.
  senderExamples(t, list) {
    const left = senderTemplatesLeft(list);
    if (!left.length) return div().id("th-sender-templates-used").text_size(12.5).text_color(t.muted).child("Every template is in use.");
    return this.cardCol(v_flex().gap(6), 6, 0, [
      div().text_size(11).font_semibold().text_color(t.muted).child("Templates, not rules until you keep one"),
      ...left.map(([k, x]) => () => h_flex().id(`th-sender-example-${k}`).p(12).gap(8).items_center().rounded(6).border_1().border_dashed().border_color(t.border)
        .child(svg(ICON(SENDER_TYPES.find(([b]) => b === x.by)[2])).size(14).flex_none().text_color(t.dim))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(x.rule.name))
          .child(div().text_size(12).text_color(t.muted).child(x.line)))
        .child(this.miniStop(t, `th-sender-use-${k}`, "Use", (_e, cx) => { this.useSenderExample(k); cx.notify(); }, "Start a new rule from this template")))]);
  }

  // Why a rule that needs the session's repository links nothing here, or null.
  repoAway(rule) {
    if (!rule?.repo) return null;
    if (!this.remote.repo) return "This session has no repository, so this rule links nothing here.";
    if (!repoFits(rule, this.linkCtx())) return `This repository is on ${this.remote.host}, not GitHub, so this rule links nothing here.`;
    return null;
  }

  // What a rule does to its own example, kept until the rules or the repository change:
  // { pieces, under } when it makes a link (the address under), or { line, under }.
  ruleExample(r) {
    const k = `${this.linksVer}|${this.linkListVer ?? 0}|${this.repoSig()}`;
    if (this.ruleExKey !== k) { this.ruleExKey = k; this.ruleExMemo = new Map(); }
    if (r.rule?.slow) return r.example ? { pieces: [{ t: r.example }], under: null } : { line: "No example yet", under: r.pattern || null };
    const hit = this.ruleExMemo.get(r);
    if (hit) return hit;
    let out;
    if (!r.example) out = { line: "No example yet", under: r.pattern || null };
    else if (!r.rule) out = { pieces: [{ t: r.example }], under: null };
    else if (this.repoAway(r.rule)) out = { pieces: [{ t: r.example }], under: this.repoAway(r.rule) };
    else {
      const pieces = linkPieces(r.example, [r.rule], this.linkCtx());
      const url = pieces.find((p) => p.url)?.url ?? null;
      out = url ? { pieces, under: url } : { pieces, under: "Finds nothing in its example" };
    }
    this.ruleExMemo.set(r, out);
    return out;
  }
}
