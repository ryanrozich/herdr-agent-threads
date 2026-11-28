// agent-threads: what the Trajectory's rows and detail say about a call, as data. Pure
// JavaScript with no Herdr imports, tested under bun (test/detail.test.js); main.js draws what
// this returns.

// The most characters of a folder's name a row shows, its "…" among them. A list 390 px wide has
// 33 columns for a Bash row's words: 12 for the folder and a gap leave the command 20, and 13
// beside the longest status ("no result"), so the command keeps the larger share.
export const CD_NAME_MAX = 12;

// The narrowest list whose rows name the folder. Under it the command would have fewer columns
// than the name (12 each at about 325 px), so it stands alone.
export const CD_LIST_MIN = 330;
// Whether a list w px wide has the name, its width rounded as the pane's other widths are.
export const cdNamed = (w) => Math.round(w) >= CD_LIST_MIN;

// A leading "cd <folder> &&" or "cd <folder>;". The folder is one plain word, or whole inside
// quotes; what the shell would work out (a variable, a command, a pattern, an escape) is none.
const CD = /^cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s"'$`\\&;|<>()*?[\]{}!]+))\s*(?:&&|;)\s*(?=[^\s&;|])/;

const parts = (path) => String(path).split("/").filter((x) => x && x !== ".");
const abs = (path) => `/${parts(path).join("/")}`;

// A shell call's words for its row: { dir, text }. A cd to the session's own folder (own) is
// left out. A cd to another folder is that folder's last name (dir), the home folder itself "~",
// and dir is null in a list whose width (listW) is under CD_LIST_MIN.
// A relative folder is never own: where the shell stood is not known. A cd whose folder is not
// plain, that goes up ("..") or back ("-"), or that has no command after it, is left in the
// text as it is. text is one line, as the row holds it (ledger.js), up to the 120 characters
// the reader keeps.
export function cdRow(text, own, home, listW = Infinity) {
  const s = String(text ?? "");
  const m = s.startsWith("cd ") ? CD.exec(s) : null;
  if (!m) return { dir: null, text: s };
  const as = { dir: null, text: s };
  let path = m[1] ?? m[2] ?? m[3];
  const bare = m[3] != null;
  const rest = s.slice(m[0].length);
  const out = (name) => ({ dir: cdNamed(listW) ? name : null, text: rest });
  if (path.startsWith("-")) return as;
  if (bare && path.startsWith("~")) {
    if (path !== "~" && path[1] !== "/") return as;
    if (path === "~" && !home) return out("~");
    if (home) path = `${home}/${path.slice(1)}`;
  }
  const names = parts(path);
  if (names.includes("..") || (!names.length && !path.startsWith("/"))) return as;
  if (path.startsWith("/")) {
    const full = abs(path);
    if (own && full === abs(own)) return { dir: null, text: rest };
    if (home && full === abs(home)) return out("~");
  }
  const name = [...(names.at(-1) ?? "/")];
  return out(name.length > CD_NAME_MAX ? `${name.slice(0, CD_NAME_MAX - 1).join("")}…` : name.join(""));
}

// The tooltip of a row whose cd goes to another folder, at every width: the command as the
// reader keeps it (its first 120 characters, a run of spaces as one), since the row may leave
// the name out, cut it, or show a long path's last name alone. null for any other row: a cd to
// the session's own folder is left out because it is the session's, and one that is not plain
// is in the row as it is.
export function cdTip(text, own, home) {
  return cdRow(text, own, home).dir ? String(text) : null;
}

// ---- a call's Input and Result in the detail (slice 2) ----
// What the detail shows of a text, cut once when the read lands and kept with the call's entry,
// never in a draw: at most DETAIL_LINES source lines, each at most DETAIL_LINE_CHARS characters
// with a "…" where it is cut, and DETAIL_CHARS in all. Lines are source lines, so no measure is
// needed: a one-line 24 KB result costs no more than DETAIL_LINE_CHARS to lay out.
export const DETAIL_LINES = 60;
export const DETAIL_LINE_CHARS = 400;
export const DETAIL_CHARS = 4000;
// The detail body's line, in px (12 px text), for the "$" line's rule.
export const DETAIL_LINE_H = 18;
// The heading (34), the tab row (32) and the button line (35) under the list or along the bottom.
export const DETAIL_CHROME_H = 34 + 32 + 35;

// { text, shown, total, cut }: the text to draw, how many source lines it holds, how many the
// whole text has (lines, when the reader counted more than it kept), and whether any is left out.
export function cutText(text, lines = 0) {
  const all = String(text ?? "").replace(/\n+$/, "").split("\n");
  const total = Math.max(all.length, Number(lines) || 0);
  const out = [];
  let chars = 0;
  let cut = false;
  for (const line of all) {
    if (out.length >= DETAIL_LINES || chars >= DETAIL_CHARS) { cut = true; break; }
    const room = Math.min(DETAIL_LINE_CHARS, DETAIL_CHARS - chars);
    const l = line.length > room ? `${line.slice(0, Math.max(0, room - 1))}…` : line;
    if (l !== line) cut = true;
    out.push(l);
    chars += l.length + 1;
  }
  if (total > out.length) cut = true;
  return { text: out.join("\n"), shown: out.length, total, cut };
}

// A read call's texts for the detail, made once from its cache entry (main.js callEntry) when
// the read lands: the input (the whole one from calls.sh --detail, else the 400-character
// summary, which summary says), the result, and for a shell call the command for the "$" line.
export function callView(c, shell = false) {
  if (!c) return null;
  const whole = typeof c.whole === "string" ? c.whole : null;
  const input = whole ?? (c.input != null ? String(c.input) : null);
  return {
    input: input != null ? cutText(input) : null,
    summary: whole == null && input != null,
    // The whole input's length past what calls.sh printed (16,384 characters), else null.
    inputOf: whole != null && Number(c.wholeLen) > whole.length ? Number(c.wholeLen) : null,
    result: c.out != null ? cutText(c.out, c.lines) : null,
    command: shell && input != null ? input.replace(/\s+/g, " ").trim() : null,
  };
}

// The tab buttons' words: Input, and Result with the result's whole line count once known.
export function tabLabels(view) {
  const n = view?.result?.total;
  return { input: "Input", result: n ? `Result ${n}` : "Result" };
}
// The tab after or before tab: two tabs, round the ends.
export const DETAIL_TABS = ["input", "result"];
export function stepTab(tab, d) {
  const i = Math.max(0, DETAIL_TABS.indexOf(tab));
  return DETAIL_TABS[(i + d + DETAIL_TABS.length) % DETAIL_TABS.length];
}

// How many lines the Result tab's "$" line may take: two, or one where the body under the tabs
// (the detail's height less its heading, tabs and buttons) holds fewer than six lines.
export function dollarRows(detailH) {
  return detailH - DETAIL_CHROME_H < 6 * DETAIL_LINE_H ? 1 : 2;
}
// The "$" line: "$ " and the command, held to rows lines of a body w px wide (about 7.2 px a
// mono character at 12 px), with a "…" where it is cut. The whole command is on the Input tab.
export function dollarText(cmd, w, rows) {
  const per = Math.max(8, Math.floor((w - 24) / 7.2));
  const room = per * rows - 2;
  const c = String(cmd ?? "");
  return `$ ${c.length > room ? `${c.slice(0, Math.max(0, room - 1))}…` : c}`;
}

// What a tab's body says while it has no text to show, from the entry's state and the row's:
// "Reading…" (no entry yet, or a read under way), "Could not read this call" (the read failed,
// or found nothing for a call that ended), "No result yet" (a call with no result in the
// transcript yet), "No output" (an empty result). null when there is text to show.
export function bodyState(c, tab, { open = false } = {}) {
  if (!c || (c.st === "wait" && c.out == null && c.input == null)) return "Reading…";
  if (c.st === "err") return "Could not read this call";
  if (tab === "input") return c.whole != null || c.input != null ? null : c.st === "wait" ? "Reading…" : "No input recorded";
  if (c.out == null) return c.st === "wait" ? "Reading…" : open || c.st === "ok" ? "No result yet" : "Could not read this call";
  return String(c.out).trim() ? null : "No output";
}

// The heading line's figures from the detail's fields (ledger.js detailOf): how long the call
// took, and when it started in the turn. A figure the transcript does not have is left out.
export function callHead(fields) {
  const f = new Map(fields ?? []);
  const took = f.get("Took");
  const started = String(f.get("Started") ?? "").replace(/ into the turn$/, "");
  const t = !took || took === "not recorded" ? null : took === "still running" ? took : `took ${took}`;
  return [t, /^\d/.test(started) ? `at ${started}` : null].filter(Boolean);
}
