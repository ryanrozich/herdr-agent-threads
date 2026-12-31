// agent-threads: pins.json as text, for the pane (pins.js, which has the format) and the session
// server (server/pins.js). Plain JavaScript with no Herdr imports.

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
