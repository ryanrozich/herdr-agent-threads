// agent-threads: pins as data (no Herdr imports), tested under bun. A pin keeps a turn one
// key away while the person reads something newer. The panel draws the pins and saves the
// file (settings.js savePinsText), $HERDR_APP_HOME/data/agent-threads/pins.json:
//
//   { "version": 1, "sessions": { "claude:<session id>": { "at": 1794000000000, "pins": [
//     { "id": "1794000000|abc|1", "n": 7, "text": "first 80 characters of the prompt", "at": 1794000000000,
//       "seen": { "len": 1200, "fu": 0 }, "anchor": ["md", "0.2"] } ] } } }
//
// A session on another machine is keyed "<machine>|claude:<session id>" (remote.js sessionKeyOn),
// so the same session id on two machines keeps two sets of pins.
//
// A turn's number can change when the way rows are built changes, so a pin keeps a
// fingerprint: the prompt's time in seconds, a hash of its text, and a count for repeats.
// n is the number in the whole session, or null in a pin made while only the session's tail
// was read (main.js pinnedAll fills it in).

import { reply, firstLine } from "./core/turns.js";
import { turnIds, turnId } from "./core/ids.js";

// The turn ids live with the reader (core/ids.js); pins and their tests use them from here too.
export { turnIds, turnId };

export const PIN_LIMIT = 7; // the keys 1 to 7
export const PIN_TEXT = 80; // characters of the prompt kept, shown when the turn is gone
const MAX_SESSIONS = 200;
const MAX_AGE = 90 * 86400000;

const validPin = (p) => p && typeof p === "object" && typeof p.id === "string" && p.id !== "";

// { store, error }: store is always usable; error is a note when the text is not a pins
// file, and then a save must leave the file alone. A missing file (null) is not an error.
export function parsePins(text) {
  const store = { version: 1, sessions: {} };
  if (text == null || String(text).trim() === "") return { store, error: null };
  let raw;
  try { raw = JSON.parse(text); } catch { return { store, error: "pins.json is not valid JSON" }; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.sessions || typeof raw.sessions !== "object") return { store, error: "pins.json is not a pins file" };
  for (const [k, rec] of Object.entries(raw.sessions)) {
    const pins = Array.isArray(rec?.pins) ? rec.pins.filter(validPin) : [];
    if (pins.length) store.sessions[k] = { at: Number(rec.at) || 0, pins };
  }
  return { store, error: null };
}

// The file's text. Sessions with no pins are dropped, then any untouched for 90 days, then
// the oldest past 200, so the file stays small.
export function pinsText(store, now = Date.now()) {
  const kept = Object.entries(store.sessions)
    .filter(([, rec]) => rec.pins.length && now - (rec.at || 0) <= MAX_AGE)
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
    .slice(0, MAX_SESSIONS);
  return `${JSON.stringify({ version: 1, sessions: Object.fromEntries(kept) }, null, 1)}\n`;
}

// What the file holds now, with what this pane did to the pins of its unsaved sessions on top:
// pin by pin, since another pane can have pinned, unpinned or read on in the same session. base
// is the file as this pane last knew it, so what differs from it in ours is this pane's doing.
export function mergePins(base, ours, fresh, dirty) {
  const sessions = { ...fresh.sessions };
  for (const k of dirty) {
    const rec = mergeSession(base.sessions[k], ours.sessions[k], fresh.sessions[k]);
    if (rec) sessions[k] = rec;
    else delete sessions[k];
  }
  return { version: 1, sessions };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function mergeSession(was, mine, now) {
  // Nobody else changed them: this pane's, in its order.
  if (same(was?.pins ?? [], now?.pins ?? [])) return mine;
  const byId = (rec) => new Map((rec?.pins ?? []).map((p) => [p.id, p]));
  const [old, own, there] = [byId(was), byId(mine), byId(now)];
  // Unpinned on either side is unpinned; what either side added stays.
  const pins = [...there.values()].filter((p) => own.has(p.id) || !old.has(p.id)).map((p) => (own.has(p.id) ? mergePin(old.get(p.id), own.get(p.id), p) : p));
  for (const p of own.values()) if (!there.has(p.id) && !old.has(p.id)) pins.push(p);
  return { at: Math.max(mine?.at || 0, now?.at || 0), pins };
}
// The pin as the file has it, with the fields this pane changed.
function mergePin(was, mine, now) {
  const out = { ...now };
  for (const f of new Set([...Object.keys(was ?? {}), ...Object.keys(mine)])) {
    if (same(was?.[f], mine[f])) continue;
    if (f in mine) out[f] = mine[f];
    else delete out[f];
  }
  return out;
}

// When a pin's turn was asked, for the Pinned view's time order: the turn's own time, or the
// time in the pin's fingerprint while its session is still being read or the turn is gone.
export function pinTime(pin, turn) {
  if (turn?.ts) return turn.ts;
  const sec = Number(String(pin?.id ?? "").split("|")[0]);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : Number.POSITIVE_INFINITY;
}
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
// Pins oldest first: by time, then session, then turn number. The saved order (the order
// they were pinned) does not matter, so a file saved before this order loads in it as is.
export function byTime(a, b) {
  return cmp(pinTime(a.pin, a.turn), pinTime(b.pin, b.turn)) || cmp(a.si ?? 0, b.si ?? 0) || cmp(a.turn?.n ?? 0, b.turn?.n ?? 0);
}
export function seenOf(turn) { return { len: reply(turn).length, fu: turn.followups ?? 0 }; }

// before: the counts of the turns a trim let go (budget.js idsBefore).
export function newPin(turns, turn, now = Date.now(), before = null) {
  return { id: turnId(turns, turn, before), n: turn.n, text: firstLine(turn.prompt ?? "").slice(0, PIN_TEXT), at: now, seen: seenOf(turn) };
}

// The pin's turn as a sentence names it: its number in the whole session, or words for a pin
// made while the session's numbers were not known yet (n is null until they are).
export const pinName = (pin, words = "this turn") => (pin.n == null ? words : `#${pin.n}`);

// gone: the session is fully read and the turn is not in it. loading: not read yet. beyond:
// read, but the session keeps only its newest turns (budget.js trim let go of the first
// dropped) and the pin's number n, in the whole session, is one of those.
export function pinState({ turn, loaded, live, seen, n = 0, dropped = 0 }) {
  if (!turn) return !loaded ? "loading" : dropped > 0 && (n ?? 0) <= dropped ? "beyond" : "gone";
  if (live) return "live";
  const now = seenOf(turn);
  return now.len > (seen?.len ?? 0) || now.fu > (seen?.fu ?? 0) ? "new" : "quiet";
}

// A list item as a place in its turn, or null when the item is in another turn. A place
// names the part and not the turn's number or session index, which can change.
export function partOf(itemKey, turnKey) {
  if (itemKey === turnKey) return ["head"];
  const m = String(itemKey).split(":");
  if (`${m[1]}:${m[2]}` !== turnKey) return null;
  return [m[0], m[3] ?? null];
}

// Parts of an open turn that are not a reading place: the stats, their legend, the action
// bar, the Collapse row, and the line a return puts above a place. Scrolling down past a turn
// leaves one of these at the top of the pane last, and a return there would show only the
// end of the reply, with the prompt out of view.
export const NOT_A_PLACE = new Set(["gp", "cl", "co", "ws", "st", "lg", "cp", "fold", "more", "resume"]);

// Whether a return to this place starts at the turn's head: a place in the head, the
// message, an image, the caption or the reply's first block, a place a build before this one
// saved at the end of the turn, and no place at all. A later reply block or the latest
// update is a place further down.
export function placeAtTop(anchor) {
  if (!anchor) return true;
  const [kind, sub] = anchor;
  if (kind === "md" || kind === "cc" || kind === "code") return String(sub ?? "0").split(".")[0] === "0";
  return kind !== "lh" && kind !== "lt";
}

// The list item a place shows as: a code block's place is its header, and the latest
// update's is its label, so the line above a place sits over the whole block.
export function placeItem(anchor) {
  if (!anchor) return anchor;
  if (anchor[0] === "code") return ["cc", anchor[1]];
  if (anchor[0] === "lt") return ["lh", null];
  return anchor;
}

// The list items that show a place, best first. A reply drawn as one block and as
// paragraphs has different items (the pane may have been resized), so each stands in for
// the other. Empty for the head, which the panel scrolls to as a whole card.
export function partKeys(anchor, turnKey) {
  if (!anchor || anchor[0] === "head") return [];
  const [kind, sub] = anchor;
  const key = (s) => `${kind}:${turnKey}${s != null ? `:${s}` : ""}`;
  const out = [key(sub)];
  if (kind === "md" && sub != null) out.push(String(sub).includes(".") ? key(String(sub).split(".")[0]) : key(`${sub}.0`));
  return out;
}

