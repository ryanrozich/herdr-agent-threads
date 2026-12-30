// bun test: a long paragraph in an open turn costs a draw little, and a part of it that is done
// stays done. Herdr stops a draw at about 50 ms and nothing of it is kept. Found where a session of
// 3,000 turns ended in one paragraph of 6,000 characters: taking it word by word, a character at a
// time, was 25 ms in Herdr's engine and linking its two parts 15 ms each, in every build of the
// rows, so build after build was stopped at the same turn, and the pane showed no new rows.
import { test, expect } from "bun:test";
import { escapeDollars, linkify, MD_MAX, mdChunks } from "../mods/agent-threads/ui.js";
import { fixture, pane, setup } from "./render-harness.js";

setup();

const bytes = (s) => Buffer.byteLength(s);
const words = (word, n) => Array.from({ length: n }, (_, i) => `${word}${i}`).join(" ");
// How many characters `run` looks at one by one.
function looked(run) {
  const real = String.prototype.charCodeAt;
  let n = 0;
  String.prototype.charCodeAt = function (i) { n++; return real.call(this, i); };
  try { run(); } finally { String.prototype.charCodeAt = real; }
  return n;
}

test("a long paragraph of plain text is split without a look at each character, another at most twice", () => {
  const plain = words("cart", 900);
  expect(plain.length).toBeGreaterThan(MD_MAX);
  expect(looked(() => mdChunks(escapeDollars(plain)))).toBe(0);
  const many = Array.from({ length: 40 }, () => words("cart", 60)).join("\n\n");
  expect(looked(() => mdChunks(many))).toBe(0);
  const wide = words("café", 900);
  expect(looked(() => mdChunks(wide))).toBeLessThan(wide.length * 3);
});

test("the pieces are the whole paragraph, each starts at a word and has as many words as fit", () => {
  for (const word of ["cart", "café", "漢字", "😀", "a—b"]) for (const max of [MD_MAX, 400, 41]) {
    const text = words(word, 900);
    const parts = mdChunks(text, max);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(text);
    parts.forEach((p, i) => {
      expect(bytes(p)).toBeLessThanOrEqual(max);
      if (!i) return;
      expect(p.startsWith(word)).toBe(true);
      // The first word of this piece had no room in the one before.
      expect(bytes(parts[i - 1]) + bytes(p.match(/\S+\s*/)[0])).toBeGreaterThan(max);
    });
  }
  // A word longer than the room stays whole, with the space after it.
  const long = "x".repeat(60);
  expect(mdChunks(`one ${long}  two`, 40)).toEqual(["one ", `${long}  `, "two"]);
});

test("text whose characters fit and whose bytes do not is split, and paragraphs fill a piece with the blank lines between them counted", () => {
  // 3,000 characters, 9,000 bytes less a few.
  const block = words("漢字漢字", 480).slice(0, 3000).trim();
  expect(block.length).toBeLessThan(MD_MAX);
  expect(mdChunks(block).every((p) => bytes(p) <= MD_MAX)).toBe(true);
  for (const one of ["漢", "漢字漢字漢字漢字漢字", "漢a", "cart", "é"]) {
    const paras = Array.from({ length: 2400 }, () => one);
    const parts = mdChunks(paras.join("\n\n"));
    expect(parts.join("\n\n").split("\n\n")).toEqual(paras);
    const full = Math.floor((MD_MAX + 2) / (bytes(one) + 2));
    expect(parts.slice(0, -1).map((p) => p.split("\n\n").length)).toEqual(parts.slice(0, -1).map(() => full));
  }
});

// A pane with one link rule and the parts of a long reply. asked: the parts looked through for links.
async function linked() {
  const { v } = await pane(fixture("--extra", "2"));
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://example.com/ACME-$1" }] }));
  v.shapeBudget = 1e9; // time enough in every draw, but where a test says none
  v.linkMemo = null;
  v.light = false;
  v.shapeSpent = 0;
  const asked = [];
  v.linkOne = (md) => { asked.push(md); return linkify(md, v.links, v.linkCtx()); };
  const text = Array.from({ length: 900 }, (_, i) => `ACME-${i} is done.`).join(" ");
  const cut = () => { v.shapeSpent = 0; return v.cutReply("0:1", [{ kind: "md", text }]).cut[0].parts; };
  return { v, asked, text, cut };
}

test("a build after one that Herdr stopped goes on from the parts whose links that one had found", async () => {
  const { v, asked, text, cut } = await linked();
  const all = mdChunks(text).length;
  expect(all).toBeGreaterThan(3);
  // Herdr stops the build at its third part.
  const { linkOne } = v;
  v.linkOne = (md) => { if (asked.length === 2) throw new Error("stopped"); return linkOne(md); };
  expect(cut).toThrow("stopped");
  v.linkOne = linkOne;
  const parts = cut();
  expect(asked.length).toBe(all);
  expect(new Set(asked).size).toBe(all);
  expect(parts.every((p) => p.lk.links > 0 && p.lk.md.includes("](https://example.com/ACME-"))).toBe(true);
  // And the next build asks for none.
  expect(cut()).toEqual(parts);
  expect(asked.length).toBe(all);
  // Other rules, or another repository: each once more.
  v.linksVer = (v.linksVer ?? 0) + 1;
  cut();
  expect(asked.length).toBe(all * 2);
  v.remote = { ...v.remote, repo: "example/shop" };
  cut();
  expect(asked.length).toBe(all * 3);
});

test("a part past the draw's time shows as written and is asked for again, not kept so", async () => {
  const { v, asked, cut, text } = await linked();
  v.otherLeft = 0;
  v.shapeBudget = -1;
  const parts = cut();
  expect([asked.length, parts.map((p) => p.lk.links).filter(Boolean)]).toEqual([0, []]);
  expect(v.otherLeft).toBe(parts.length);
  v.shapeBudget = 1e9;
  expect(cut().every((p) => p.lk.links > 0)).toBe(true);
  // A running turn's cut is kept only with all its links.
  v.linkMemo = null;
  v.cutKept = null;
  v.shapeSpent = 0;
  v.otherLeft = 0;
  let max = 1;
  v.shapeMax = () => (max-- > 0 ? 0 : -1);
  v.keptCut("0:1", text);
  expect([v.otherLeft > 0, v.cutKept]).toEqual([true, null]);
  delete v.shapeMax;
  v.shapeSpent = 0;
  v.keptCut("0:1", text);
  expect(v.cutKept?.text).toBe(text);
});

test("the parts kept are the ones used last, and a session let go takes them along", async () => {
  const { v, asked } = await linked();
  const part = (i) => { v.shapeSpent = 0; return v.linkPart(`ACME-${i}`); };
  for (let i = 0; i < 400; i++) part(i);
  part(0);
  part(400);
  expect(asked.length).toBe(401);
  part(0);
  expect(asked.length).toBe(401);
  part(1);
  expect(asked.length).toBe(402);
  expect(v.linkMemo.get("parts").map.size).toBe(400);
});

test("a segment drawn in parts is not looked through whole for links, and takes none from the ones after it", async () => {
  const { v, text } = await linked();
  const [long, short] = v.linkedSegs("0:1", [{ kind: "md", text }, { kind: "md", text: "See ACME-7." }]);
  expect(long).toEqual({ md: text, links: 0 });
  expect([short.links, short.md]).toEqual([1, "See [ACME\\-7](https://example.com/ACME-7)."]);
});

test("the time a running answer's parts take is counted once in the draw's", async () => {
  const { v, text } = await linked();
  const real = performance.now;
  let t = real.call(performance);
  const { linkOne } = v;
  v.linkOne = (md) => { t += 3; return linkOne(md); };
  v.cutKept = null;
  performance.now = () => t;
  try { v.keptCut("0:1", text); } finally { performance.now = real; }
  expect(v.shapeSpent).toBeCloseTo(3 * mdChunks(text).length);
});
