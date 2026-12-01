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
// A word that starts with # is a comment: neither the folder nor the command after it.
const CD = /^cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s"'$`\\&;|<>()*?[\]{}!#][^\s"'$`\\&;|<>()*?[\]{}!]*))\s*(?:&&|;)\s*(?=[^\s&;|#])/;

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
