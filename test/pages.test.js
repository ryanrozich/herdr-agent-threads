// bun test: a long text of the Inspector's detail in pages (mods/agent-threads/pages.js): the
// rows a text is drawn as, what the first window of a text shows and the words that say so, a
// Pager's reads, window and what it keeps, the whole text for Copy, and a message's first part.
import { test, expect } from "bun:test";
import {
  FOLD, WIN_ROWS, ROW_H, PAGE, KEEP, OUT_CAP, COPY_PAGE, COPY_MAX, MSG_PAGE,
  chars, foldRows, firstRows, showNote, Pager, readAll, scriptPage, serverPage, msgRows,
} from "../mods/agent-threads/pages.js";

// A text of n lines of uneven length, ending in a line end.
const lines = (n) => `${Array.from({ length: n }, (_, i) => `row ${i} ${"x".repeat(i % 50)}`).join("\n")}\n`;
// A reader that gives text in pages of max characters, keyed by the place of the next.
function pagesOf(text, log = []) {
  return async (key, max) => {
    const from = key ?? 0;
    log.push([from, max]);
    return { text: text.slice(from, from + max), next: from + max < text.length ? from + max : null, lines: text.split("\n").length };
  };
}
// Where Herdr would have the view: at the end of what is read, or at px off.
const atEnd = (p) => ({ off: Math.max(0, p.rows * p.rowH - 400), view: 400, content: p.rows * p.rowH, end: true });
const at = (p, off) => ({ off, view: 400, content: p.rows * p.rowH, end: false });
// Reads until the pager wants nothing at where pos() puts the view; the reads it took.
async function drain(p, pos) {
  for (let n = 0; n < 200; n++) {
    const i = p.want(pos());
    if (i < 0) return n;
    await p.load(i);
  }
  throw new Error("the pager never settled");
}

test("chars counts a character outside the basic plane once, and half a pair alone as one, as jq, the server and the Node reader do", () => {
  expect(chars("")).toBe(0);
  expect(chars("abc")).toBe(3);
  expect(chars("a\u{1F9EA}b")).toBe(3);
  expect(chars("\ud83e")).toBe(1);
  expect(chars("\ud83ex")).toBe(2);
  expect(chars("\ud83e\ud83e\udd16")).toBe(2);
  expect(chars("\udd16x\ud83e")).toBe(3);
});

test("foldRows gives a row for each line, and more rows for a line over FOLD characters", () => {
  expect(foldRows("a\nb\n")).toEqual({ rows: ["a", "b"], carry: "", nls: 2, mid: false });
  expect(foldRows("a\n\nb")).toEqual({ rows: ["a", "", "b"], carry: "", nls: 2, mid: false });
  expect(foldRows("")).toEqual({ rows: [], carry: "", nls: 0, mid: false });
  const long = foldRows("x".repeat(1000));
  expect(long.rows.map((r) => r.length)).toEqual([FOLD, FOLD, 200]);
  expect(long.nls).toBe(0);
  // Never between the halves of one character.
  const pair = foldRows(`${"a".repeat(FOLD - 1)}\u{1F9EA}b`);
  expect(pair.rows).toEqual(["a".repeat(FOLD - 1), "\u{1F9EA}b"]);
});

test("foldRows of a text with more to come keeps what follows the last line end as the carry", () => {
  const a = foldRows("ab\ncd", "", false);
  expect(a).toEqual({ rows: ["ab"], carry: "cd", nls: 1, mid: true });
  const b = foldRows("ef\ngh\n", a.carry, true);
  expect(b.rows).toEqual(["cdef", "gh"]);
  // In pieces of any size, the rows are the ones of the whole text.
  const text = `${lines(300)}${"y".repeat(1900)}\n${lines(40)}tail`;
  for (const size of [1, 7, 399, 400, 401, 5000]) {
    const rows = [];
    let carry = "";
    for (let i = 0; i < text.length; i += size) {
      const f = foldRows(text.slice(i, i + size), carry, i + size >= text.length);
      rows.push(...f.rows);
      carry = f.carry;
    }
    expect(rows).toEqual(foldRows(text).rows);
  }
});

test("firstRows: what the first window shows of a text, as [text, the reader's count, whether the read cut it, what comes back, the words under it]", () => {
  const many = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
  const cases = {
    // The reader counts a line after the last line end (3 here); the text has 2.
    "a short text that ends in a line end": ["a\nb\n", 3, false, { text: "a\nb", shown: 2, total: 2, cut: false, mid: false }],
    "a short text": ["a\nb", 2, false, { shown: 2, total: 2, cut: false }],
    "no text": ["", 0, false, { text: "", cut: false }],
    "more lines than one window": [many, 200, false, { shown: WIN_ROWS, total: 200, cut: true, mid: false }, `Showing ${WIN_ROWS} of 200 lines`],
    "more lines counted than kept": ["a\nb\nc", 900, false, { shown: 3, total: 900, cut: true, mid: false }, "Showing 3 of 900 lines"],
    // Never "1 of 1 lines": no whole line is shown.
    "one long line the read cut": ["x".repeat(OUT_CAP), 1, true, { shown: 0, total: 1, cut: true, mid: true }, "Showing part of one long line"],
    "one line of more rows than a window": ["x".repeat(FOLD * (WIN_ROWS + 5)), 1, false, { shown: 0, total: 1, cut: true, mid: true }, "Showing part of one long line"],
    "a cut inside a line": ["one\ntwo\nthr", 40, true, { text: "one\ntwo\nthr", shown: 2, total: 40, cut: true, mid: true }, "Showing 2 of 40 lines and part of the next"],
  };
  for (const [name, [text, count, cut, want, note]] of Object.entries(cases)) {
    const v = firstRows(text, count, cut);
    expect([name, v]).toMatchObject([name, want]);
    if (note) expect([name, showNote(v.shown, v.total, v.mid)]).toEqual([name, note]);
  }
  expect(firstRows(many, 200).text.split("\n").length).toBe(WIN_ROWS);
  expect(firstRows("x".repeat(OUT_CAP), 1, true).text.split("\n").length).toBe(Math.ceil(OUT_CAP / FOLD));
  expect(showNote(0, 12, true)).toBe("Showing part of the first of 12 lines");
  expect(showNote(1200, 34000, false)).toBe("Showing 1,200 of 34,000 lines");
});

test("a Pager shows the first read until its first page lands, and says it is a part", async () => {
  const text = lines(20000);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, lines: 20001, fetch: pagesOf(text) });
  const seedRows = p.rows;
  expect(seedRows).toBeGreaterThan(WIN_ROWS);
  const w = p.window(at(p, 0));
  expect(w.text).toBe(foldRows(text).rows.slice(0, WIN_ROWS).join("\n"));
  expect(w.note.text).toStartWith("Showing ");
  expect(w.note.text).toContain("of 20,001 lines");
  expect(p.want(at(p, 0))).toBe(0);
});

test("a Pager keeps the rows of the pages near the view only, and reads a page again on the way back", async () => {
  const text = lines(20000);
  const want = foldRows(text).rows;
  const log = [];
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: pagesOf(text, log) });
  await drain(p, () => atEnd(p));
  const pages = p.pages.length;
  expect(pages).toBeGreaterThan(2 * KEEP + 3);
  expect(p.pages.filter((x) => x.rows).length).toBeLessThanOrEqual(KEEP + 2);
  expect(p.held).toBeLessThan((KEEP + 2) * PAGE);
  // Back at the top: the first page is read again, by its own key, and gives the same rows.
  const before = log.length;
  await drain(p, () => at(p, 0));
  expect(log.slice(before)).toEqual([[0, PAGE]]);
  expect(p.window(at(p, 0)).text).toBe(want.slice(0, WIN_ROWS).join("\n"));
  expect(p.rows).toBe(want.length);
  expect(p.pages.filter((x) => x.rows).length).toBeLessThanOrEqual(KEEP + 2);
  // In the middle: whatever was let go there comes back, and the window is the text's rows.
  const mid = Math.floor(want.length / 2) * ROW_H;
  await drain(p, () => at(p, mid));
  const w = p.window(at(p, mid));
  expect(w.a).toBeLessThanOrEqual(Math.floor(mid / ROW_H));
  expect(w.b).toBeGreaterThan(Math.floor(mid / ROW_H) + Math.ceil(400 / ROW_H) - 1);
  expect(w.text).toBe(want.slice(w.a, w.b).join("\n"));
  expect(w.top + (w.b - w.a) * ROW_H + w.bottom).toBe(want.length * ROW_H);
});

test("a Pager moves its window only when the view nears its edge", async () => {
  const text = lines(5000);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: pagesOf(text) });
  await p.load(0);
  const a = p.window(at(p, 300 * ROW_H)).a;
  expect(p.moved(at(p, 305 * ROW_H))).toBe(false);
  expect(p.window(at(p, 305 * ROW_H)).a).toBe(a);
  expect(p.moved(at(p, 600 * ROW_H))).toBe(true);
  expect(p.window(at(p, 600 * ROW_H)).a).not.toBe(a);
});

test("a Pager starts over once when the reader says its pages are of a read that is gone, and says so when a read fails", async () => {
  const text = lines(9000);
  const want = foldRows(text).rows;
  const real = pagesOf(text);
  let fail = null;
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => { if (fail && key != null) { const e = fail; fail = null; throw e; } return real(key, max); } });
  await p.load(0);
  await p.load(1);
  expect(p.pages.length).toBe(2);
  fail = Object.assign(new Error("gone"), { restart: true });
  expect(await p.load(2)).toBe(true);
  expect(p.pages.length).toBe(0);
  expect(p.err).toBe(null);
  await drain(p, () => atEnd(p));
  expect(p.done).toBe(true);
  expect(p.rowsOf(p.rows - 5, p.rows)).toEqual(want.slice(-5));
  // Any other failure stops the reads, and the note offers Retry.
  const q = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => { if (fail) { const e = fail; fail = null; throw e; } return real(key, max); } });
  await q.load(0);
  fail = new Error("no answer");
  await q.load(1);
  expect(q.err?.message).toBe("no answer");
  expect(q.want(atEnd(q))).toBe(-1);
  const note = q.window(at(q, 0)).note;
  expect(note.retry).toBe(true);
  expect(note.text).toEndWith(" · Could not read more");
  // Retry reads from the start, with the rows read before still there to scroll through.
  const had = q.rows;
  q.retry();
  expect([q.pages.length, q.rows, q.err]).toEqual([0, had, null]);
  await drain(q, () => atEnd(q));
  expect(q.done).toBe(true);
  expect(q.rows).toBe(want.length);
});

test("a text that comes back shorter than it was ends where it ends, and a pager made after another takes its place", async () => {
  let text = lines(20000);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => pagesOf(text)(key, max) });
  await drain(p, () => atEnd(p));
  const had = p.rows;
  const pos = atEnd(p);
  // Read from its start again, the text is 3,000 lines: the rows end there once it is all read.
  text = lines(3000);
  p.retry();
  expect(p.rows).toBe(had);
  await drain(p, () => pos);
  const short = foldRows(text).rows;
  expect([p.done, p.rows]).toEqual([true, short.length]);
  const w = p.window(pos);
  expect([w.a, w.b, w.bottom]).toEqual([short.length - WIN_ROWS, short.length, 0]);
  expect(w.text).toBe(short.slice(-WIN_ROWS).join("\n"));
  // A new pager for the same call's text: the old one's window, row height, width and rows.
  p.measure(w, 700, WIN_ROWS * 23.75);
  const q = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: pagesOf(text) }).after(p);
  expect([q.a, q.rowH, q.wide, q.rows, q.pages.length]).toEqual([p.a, 23.75, 700, short.length, 0]);
  // The view 50 rows into that window: it stays put.
  const pos2 = at(q, (p.a + 50) * 23.75);
  expect(q.window(pos2).a).toBe(p.a);
  await drain(q, () => pos2);
  expect(q.window(pos2).text).toBe(short.slice(p.a, p.a + WIN_ROWS).join("\n"));
});

test("a Pager reads a changed text from its start, and gives up after three tries", async () => {
  let text = lines(9000);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => pagesOf(text)(key, max) });
  await drain(p, () => atEnd(p));
  expect(p.done).toBe(true);
  // The text is another one now: a page read again does not fit, and the text is read anew,
  // with as many rows to scroll through as before until its end is read.
  const had = p.rows;
  text = `new first line\n${"z".repeat(900)}\n${text}`;
  await drain(p, () => at(p, 0));
  expect(p.window(at(p, 0)).text.split("\n")[0]).toBe("new first line");
  expect([p.done, p.rows]).toEqual([false, had]);
  await drain(p, () => atEnd(p));
  expect([p.done, p.rows]).toEqual([true, foldRows(text).rows.length]);
  // A reader whose pages never fit: an error, not an endless read.
  let n = 0;
  const q = new Pager({ seed: "", whole: false, fetch: async () => ({ text: "", next: `t${n++}` }) });
  await drain(q, () => null);
  expect(q.err?.message).toBe("the pages do not fit");
  expect(n).toBe(4);
});

test("a Pager let go holds nothing, and a read still out lands nowhere", async () => {
  const text = lines(9000);
  let open = null;
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: () => new Promise((resolve) => { open = resolve; }) });
  const job = p.load(0);
  p.release();
  open({ text: text.slice(0, PAGE), next: PAGE });
  expect(await job).toBe(false);
  expect(p.rows).toBe(0);
  expect(p.held).toBe(0);
  expect(p.want(null)).toBe(-1);
});

test("readAll gives the whole text in pages of COPY_PAGE, and says when it stopped at COPY_MAX", async () => {
  const text = lines(60000);
  const log = [];
  const all = await readAll(pagesOf(text, log));
  expect(all.whole).toBe(true);
  expect(all.text).toBe(text);
  expect(log.every(([, max]) => max === COPY_PAGE)).toBe(true);
  expect(log.length).toBe(Math.ceil(text.length / COPY_PAGE));
  const huge = "h".repeat(COPY_MAX + COPY_PAGE * 2);
  const part = await readAll(pagesOf(huge));
  expect(part.whole).toBe(false);
  expect(part.text.length).toBe(COPY_MAX);
  expect(await readAll(pagesOf(text), () => false)).toBe(null);
});

test("readAll starts over once on pages that are gone, and passes any other failure on", async () => {
  const text = lines(60000);
  const real = pagesOf(text);
  let fails = 1;
  const once = (key, max) => { if (key != null && fails-- > 0) throw Object.assign(new Error("gone"), { restart: true }); return real(key, max); };
  expect((await readAll(once)).text).toBe(text);
  const always = (key, max) => { if (key != null) throw Object.assign(new Error("gone"), { restart: true }); return real(key, max); };
  await expect(readAll(always)).rejects.toThrow("gone");
  await expect(readAll(() => { throw new Error("no answer"); })).rejects.toThrow("no answer");
});

test("scriptPage reads a page from calls.sh's lines, and the place of the one after it", () => {
  const out = [
    JSON.stringify({ id: "c1", k: "in", in: "ls" }),
    JSON.stringify({ id: "c1", k: "whole", in: "bcd", len: 6 }),
    "not json",
    JSON.stringify({ id: "c2", k: "out", out: "other", lines: 1, chars: 5 }),
    JSON.stringify({ id: "c1", k: "out", out: "x\u{1F9EA}y", lines: 9, chars: 40 }),
  ].join("\n");
  expect(scriptPage(out, "c1", "out", 10)).toEqual({ text: "x\u{1F9EA}y", next: 13, lines: 9 });
  expect(scriptPage(out, "c1", "in", 1)).toEqual({ text: "bcd", next: 4, lines: 0 });
  expect(scriptPage(out, "c1", "in", 3)).toEqual({ text: "bcd", next: null, lines: 0 });
  expect(scriptPage(out, "c2", "out", 0)).toEqual({ text: "other", next: null, lines: 1 });
  // No such part, or a script from before --page (no whole length on its line).
  expect(() => scriptPage(out, "c3", "out", 0)).toThrow("no page");
  expect(() => scriptPage(JSON.stringify({ id: "c1", k: "out", out: "x", lines: 1 }), "c1", "out", 0)).toThrow("no page");
});

test("serverPage reads a page from the server's detail at revision 2, an empty result too, and takes no result or a file that is gone as a failed read", () => {
  expect(serverPage({ output: "abc", next: "tok", lines: 7 })).toEqual({ text: "abc", next: "tok", lines: 7 });
  expect(serverPage({ output: "", next: null })).toEqual({ text: "", next: null, lines: 0 });
  expect(() => serverPage({ code: 0, stdout: "" })).toThrow("no page");
  expect(() => serverPage(null)).toThrow("no page");
  for (const state of ["pending", "none"]) expect(() => serverPage({ state, output: "", next: null, lines: 0, missing: false })).toThrow("the call has no result");
  // A result that is empty is a page: the three states a result can have.
  for (const state of ["ok", "failed", "unknown"]) expect(serverPage({ state, output: "", next: null })).toEqual({ text: "", next: null, lines: 0 });
  expect(() => serverPage({ missing: true, output: "", next: null })).toThrow("the session file is gone");
});

test("msgRows draws a message MSG_PAGE characters at a time, to a line's end where one is near", () => {
  expect(msgRows("short", MSG_PAGE)).toEqual({ text: "short", more: false });
  const text = `${"w".repeat(MSG_PAGE - 100)}\n${"v".repeat(900)}`;
  expect(msgRows(text, MSG_PAGE)).toEqual({ text: "w".repeat(MSG_PAGE - 100), more: true });
  expect(msgRows(text, MSG_PAGE * 4)).toEqual({ text, more: false });
  const flat = "f".repeat(MSG_PAGE + 1);
  expect(msgRows(flat, MSG_PAGE)).toEqual({ text: "f".repeat(MSG_PAGE), more: true });
});

test("a Pager whose text is all read still says when a page let go cannot be read again, with Retry", async () => {
  const text = lines(20000);
  let fail = false;
  const real = pagesOf(text);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => { if (fail) throw new Error("no answer"); return real(key, max); } });
  await drain(p, () => atEnd(p));
  expect(p.done).toBe(true);
  expect(p.window(atEnd(p)).note).toBe(null);
  // Back at the top, the first page was let go and its read fails.
  fail = true;
  await drain(p, () => at(p, 0));
  expect(p.err?.message).toBe("no answer");
  expect(p.window(at(p, 0)).note).toEqual({ text: "Could not read some rows again", earlier: false, later: false, retry: true });
  // Retry reads it from its start, and the line is gone once all of it is there.
  fail = false;
  p.retry();
  await drain(p, () => atEnd(p));
  expect([p.done, p.err ?? null, p.window(atEnd(p)).note]).toEqual([true, null, null]);
});

test("a Pager reads a text anew when a page comes back with other words in as many rows", async () => {
  let text = lines(20000);
  const p = new Pager({ seed: text.slice(0, OUT_CAP), whole: false, fetch: (key, max) => pagesOf(text)(key, max) });
  await drain(p, () => atEnd(p));
  expect(p.done).toBe(true);
  // The same length and the same line ends, other words.
  text = text.replaceAll("row", "ROW");
  await drain(p, () => at(p, 0));
  await drain(p, () => atEnd(p));
  await drain(p, () => at(p, 0));
  expect(p.window(at(p, 0)).text.split("\n")[0]).toBe("ROW 0 ");
  const mid = Math.floor(p.rows / 2) * ROW_H;
  await drain(p, () => at(p, mid));
  expect(p.window(at(p, mid)).text.includes("row")).toBe(false);
});

test("readAll never gives more than COPY_MAX characters, however the pages fall", async () => {
  // Pages a little under COPY_PAGE, as the server's are: the last one read crosses the limit
  // and is also the text's last.
  const page = COPY_PAGE - 4096;
  const text = "s".repeat(COPY_MAX + 5000);
  const short = async (key) => { const from = key ?? 0; return { text: text.slice(from, from + page), next: from + page < text.length ? from + page : null }; };
  const part = await readAll(short);
  expect([part.whole, part.text.length, part.chars]).toEqual([false, COPY_MAX, COPY_MAX]);
  // Exactly the limit, and one under it, are whole.
  for (const n of [COPY_MAX, COPY_MAX - 1]) {
    const all = await readAll(pagesOf("e".repeat(n)));
    expect([all.whole, all.text.length, all.chars]).toEqual([true, n, n]);
  }
});

test("readAll counts its limit in characters, so a text of pairs under the limit is copied whole", async () => {
  // 3,000,000 characters that are each a pair: 6,000,000 code units, under COPY_MAX characters.
  const text = "\ud83e\udd16".repeat(3000000);
  const byChars = async (key, max) => { const from = key ?? 0; return { text: text.slice(from * 2, (from + max) * 2), next: (from + max) * 2 < text.length ? from + max : null }; };
  const all = await readAll(byChars);
  expect([all.whole, all.chars, all.text.length]).toEqual([true, 3000000, 6000000]);
  // Over the limit it stops at COPY_MAX characters, on a whole pair.
  const more = "\ud83e\udd16".repeat(COPY_MAX + 10);
  const big = async (key, max) => { const from = key ?? 0; return { text: more.slice(from * 2, (from + max) * 2), next: (from + max) * 2 < more.length ? from + max : null }; };
  const part = await readAll(big);
  expect([part.whole, part.chars, part.text.length, part.text.endsWith("\ud83e\udd16")]).toEqual([false, COPY_MAX, COPY_MAX * 2, true]);
});
