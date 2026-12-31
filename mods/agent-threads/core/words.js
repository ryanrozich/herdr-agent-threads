// agent-threads: the words of a row, from a prompt, a reply or a sender: a prompt's first line
// of the person's own words, Markdown flattened to one line, a line cut around a search match,
// and what a turn nobody typed is called. Plain JavaScript with no imports, so the session
// server can load it as the pane does. ui.js gives each of these under its old name.

// A pasted block's wrapper (issue 93): "<pasted_content …>" alone on its line opens one,
// with any or no attributes; where it ends is pasteEnd's. Outside a paste, a closing tag
// alone on its line is dropped (PASTE_CLOSE).
export const PASTE_OPEN = /^ {0,3}<pasted_content\b[^>]*>$/;
export const PASTE_CLOSE = /^ {0,3}<\/pasted_content>$/;
const PASTE_END = "</pasted_content>";
const PASTE_END_LINE = /^\s*<\/pasted_content>\s*$/;
// Where a paste opened just before lines[from] ends: { j, at }, its closing tag at
// lines[j][at], or null when it runs to the end of the text. Up to the next opener line, a
// closing tag alone on its line wins (any spaces around it), or one followed on its line by
// an opener (two pastes with no line break between them), so pasted text that names the
// tag mid-line stays pasted; with none, the first tag anywhere, for a paste that did not end
// in a line break (the tag ends its last line) or has the person's words after the tag on
// its line. With no tag before the next opener, the next closing line after it, as before
// (the opener line is then pasted text). Each line is read at most twice per paste, and a
// later paste's search starts after this one's end, so a prompt reads in linear time.
export function pasteEnd(lines, from) {
  let any = null;
  let j = from;
  for (; j < lines.length; j++) {
    const l = lines[j].replace(/\r$/, "");
    if (PASTE_OPEN.test(l)) break;
    if (PASTE_END_LINE.test(l)) return { j, at: l.indexOf(PASTE_END) };
    const at = l.indexOf(PASTE_END);
    if (at >= 0 && PASTE_OPEN.test(l.slice(at + PASTE_END.length).trim())) return { j, at };
    if (!any && at >= 0) any = { j, at };
  }
  if (any) return any;
  for (; j < lines.length; j++) if (PASTE_END_LINE.test(lines[j].replace(/\r$/, ""))) return { j, at: lines[j].indexOf(PASTE_END) };
  return null;
}
// The closing line of a paste split at its tag: { head, tail }, the body before the tag
// (null when only spaces, its trailing spaces dropped) and the text after it (null when only
// spaces, its leading spaces dropped), which is read as a line of its own.
export function pasteSplit(line, at) {
  const head = line.slice(0, at);
  const tail = line.slice(at + PASTE_END.length).replace(/^\s+/, "");
  return { head: head.trim() ? head.replace(/\s+$/, "") : null, tail: tail.trim() ? tail : null };
}

// ---- a prompt's first line ----
// One row per turn: its number, time, the first line of the prompt and a pin mark. The
// first line is the person's own words: quote lines ("> ") and fenced code are passed over,
// and a prompt that is only a quote or code shows its first line. With a search, the text around the
// first match, as a collapsed row shows it.
export function outlineText(prompt, q = "") {
  const text = String(prompt ?? "");
  if (q) return around(text.replace(/\s+/g, " ").trim(), q).slice(0, 240);
  let fence = false;
  let paste = false;
  let own = null;
  let code = null;
  let end = null;
  let carry = null;
  const lines = text.split("\n");
  for (let li = 0; li < lines.length || carry != null;) {
    const at = carry != null ? -1 : li;
    const raw = carry ?? lines[li++];
    carry = null;
    const l = raw.trim();
    // A pasted block is passed over like fenced code, its first body line the fallback. Text
    // after its closing tag on the same line is read as the next line.
    if (paste) {
      if (end && at === end.j) {
        const { head, tail } = pasteSplit(raw.replace(/\r$/, ""), end.at);
        paste = false;
        end = null;
        if (head) code ??= head.trim();
        carry = tail;
      } else if (l) code ??= l;
      continue;
    }
    if (/^(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (!l) continue;
    if (fence) { code ??= l; continue; }
    if (PASTE_OPEN.test(l)) { paste = true; end = pasteEnd(lines, li); continue; }
    if (!l.startsWith(">")) { own = l; break; }
    code ??= l.replace(/^(>\s?)+/, "");
  }
  return (own ?? code ?? "").slice(0, 240);
}

// Where q is in text, case ignored: [start, end] of each match, as positions in text itself.
// The match is found in the lowercased copy, which is longer than the text where a letter's
// lowercase form is ("İ" becomes two characters), so its positions are taken back. A match
// that starts or ends inside such a form covers the whole letter.
export function* matchRanges(text, q) {
  const s = text ?? "";
  const needle = (q ?? "").toLowerCase();
  if (!needle) return;
  const low = s.toLowerCase();
  // No letter's lowercase form is shorter, so equal lengths mean equal positions.
  let from = null;
  let to = null;
  if (low.length !== s.length) {
    from = [];
    to = [];
    let at = 0;
    for (const c of s) {
      for (let k = c.toLowerCase().length; k > 0; k--) { from.push(at); to.push(at + c.length); }
      at += c.length;
    }
  }
  for (let i = low.indexOf(needle); i >= 0; i = low.indexOf(needle, i + needle.length)) {
    yield from ? [from[i], to[i + needle.length - 1]] : [i, i + needle.length];
  }
}

// One line of text that keeps the first match in view: the start is cut to "…" plus
// `lead` characters before the match, from a word's start when one begins in them (a match
// inside a long token, such as an address, keeps the token's cut end).
export function around(text, q, lead = 18) {
  const s = text ?? "";
  const i = matchRanges(s, q).next().value?.[0] ?? -1;
  if (i <= lead) return s;
  const t = s.slice(i - lead);
  const sp = t.search(/\s/);
  return `…${sp >= 0 && sp < lead ? t.slice(sp + 1) : t}`;
}

// Markdown as one line of plain words, up to max characters: marks dropped, a fenced block as
// "[code]", bullets and table cells joined with a middle dot.
export function flattenMd(md, max = Infinity) {
  const parts = [];
  let have = 0;
  const src = String(md ?? "");
  const budget = Number.isFinite(max) ? max * 8 + 512 : Infinity;
  let read = 0;
  let at = 0;
  while (at <= src.length && have <= max && read < budget) {
    let nl = src.indexOf("\n", at);
    if (nl < 0) nl = src.length;
    let raw = src.slice(at, nl);
    if (read + raw.length > budget) raw = raw.slice(0, budget - read);
    read += raw.length + 1;
    at = nl + 1;
    const f = raw.match(/^\s*(```+|~~~+)/);
    if (f) {
      // The closing line: the same character, at least as many, and nothing else.
      parts.push({ t: "[code]", bullet: false });
      const ch = f[1][0] === "`" ? "`" : "~";
      const close = new RegExp(`\\n[ \\t]*\\${ch}{${f[1].length},}[ \\t]*(?=\\r?\\n|$)`, "g");
      close.lastIndex = nl;
      const c = close.exec(src);
      if (!c) break;
      at = c.index + c[0].length + 1;
      continue;
    }
    let l = raw.replace(/^\s*(>\s*)+/, "");
    // A table row: its cells joined with a middle dot, as bullets are; its rule line goes.
    if (/^\s*\|.*\|\s*$/.test(l)) {
      if (/^[\s|:-]+$/.test(l)) continue;
      const cells = l.trim().slice(1, -1).split("|").map((c) => c.replace(/\*\*|__|`/g, "").trim()).filter(Boolean);
      for (const c of cells) { parts.push({ t: c, bullet: true }); have += c.length + 3; }
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/.test(l) && !/^\s*([-*_]\s*){3,}$/.test(l);
    l = l.replace(/^\s*#{1,6}\s+/, "").replace(/^\s*([-*+]|\d+[.)])\s+/, "").replace(/^\s*([-*_]\s*){3,}$/, "");
    l = l.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "")
      .replace(/(^|[\s(])[*_]+(?=\S)/g, "$1").replace(/(\S)[*_]+(?=[\s).,;:!?]|$)/g, "$1").trim();
    if (l) { parts.push({ t: l, bullet }); have += l.length + 1; }
  }
  let out = "";
  parts.forEach((p, i) => {
    if (i === 0) out = p.t;
    else out += (p.bullet && parts[i - 1].bullet ? " · " : " ") + p.t;
  });
  return out.replace(/\s+/g, " ").trim();
}

// ---- agent turns ----
const KIND_WORDS = {
  hc: "hc report", peer: "agent message", scheduled: "Scheduled", sdk: "SDK",
  "task-notification": "Background task finished", "auto-continuation": "Auto-continuation", goal: "Goal", compacted: "Conversation compacted",
  extension: "Extension",
};
// A turn a task notification started after the turn before it ended (core/turns.js): it has
// no message, so one quiet line, "Background task finished", stands where its bubble would
// be, closed, open, running or searched; the notice's own text is never shown. Work that
// started by itself (turn.self: "Goal", "Scheduled", "Extension", "Conversation compacted") is drawn the same way.
export function noticeTurn(turn) {
  return (turn?.sender?.kind === "task-notification" || turn?.self === true) && !String(turn.prompt ?? "").trim();
}
// A turn's message as the pane shows it. A turn that began before the part of a very large file
// read so far (headless: endwin.js marks it) has none until the rest is read, and says so.
export const HEADLESS = "Loading the message…";
export const messageOf = (turn) => (turn?.headless ? HEADLESS : turn?.prompt);
// A typed prompt a sender rule matched says so ("matched by rule"), whatever kind the rule
// gave it: the session has no sender for it, only the rule's reading of its text.
export function kindWords(sender) {
  if (!sender) return "Background agent";
  if (sender.rule != null) return "matched by rule";
  if (sender.kind === "hc" && sender.request) return "hc request";
  return KIND_WORDS[sender.kind] ?? "Background agent";
}
