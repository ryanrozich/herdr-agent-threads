// bun test: a long paragraph in an open turn costs a draw little, and a part of it that is done
// stays done. Herdr stops a draw at about 50 ms and nothing of it is kept. Found where a session of
// 3,000 turns ended in one paragraph of 6,000 characters: taking it word by word, a character at a
// time, was 25 ms in Herdr's engine and linking its two parts 15 ms each, in every build of the
// rows, so build after build was stopped at the same turn, and the pane showed no new rows.
import { test, expect } from "bun:test";
import { escapeDollars, linkify, MD_MAX, mdChunks } from "../mods/agent-threads/ui.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { draw, fixture, pane, scripted, settleRows, setup } from "./render-harness.js";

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
  for (let i = 0; i < 1500; i++) part(i);
  part(0);
  part(1500);
  expect(asked.length).toBe(1501);
  part(0);
  expect(asked.length).toBe(1501);
  part(1);
  expect(asked.length).toBe(1502);
  expect(v.linkMemo.get("parts").map.size).toBe(1500);
  // Short replies' links, kept by turn, let go of theirs and not of the parts'.
  for (let i = 0; i < 210; i++) v.linkedSegs(`0:${i}`, [{ kind: "md", text: `ACME-${i}` }]);
  expect(v.linkMemo.size).toBeLessThan(210);
  part(1);
  expect(asked.length).toBe(1502);
});

test("the parts kept are at most 8 million characters, the ones used last", async () => {
  const { v } = await linked();
  let asked = 0;
  v.linkOne = (md) => { asked++; return { md, links: 0 }; };
  v.shapeMax = () => Infinity;
  const part = (i) => v.linkPart(`${i}`.padEnd(1e5, "a"));
  for (let i = 0; i < 40; i++) part(i);
  part(0);
  expect([asked, v.linkMemo.get("parts").map.size]).toEqual([40, 40]);
  part(40);
  part(0);
  expect([asked, v.linkMemo.get("parts").map.size]).toEqual([41, 40]);
  part(1);
  expect(asked).toBe(42);
});

test("a segment drawn in parts is not looked through whole for links, and takes none from the ones after it", async () => {
  const { v, text } = await linked();
  const [long, short] = v.linkedSegs("0:1", [{ kind: "md", text }, { kind: "md", text: "See ACME-7." }]);
  expect(long).toBe(null);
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

test("a long text with no space in it, one part, has its links", async () => {
  const { v } = await linked();
  const text = `${"漢".repeat(1700)}ACME-7${"字".repeat(1900)}`.replace("ACME-7", "。ACME-7。");
  expect(text.length).toBeGreaterThan(MD_MAX);
  const { parts } = v.cutReply("0:1", [{ kind: "md", text }]).cut[0];
  expect([parts.length, parts[0].lk.links]).toEqual([1, 1]);
});

// A session of n turns, turn 100 with a long paragraph full of links, on a clock of the test's own:
// one part's links take 15 ms, more than a draw has for them, and tick is a turn's rows.
async function longTurn(n, { slice = 10, tick = 0 } = {}) {
  const ts = (at) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + at * 1000).toISOString();
  const long = Array.from({ length: 900 }, (_, i) => `ACME-${i} is done.`).join(" ");
  const events = [];
  for (let i = 0; i < n; i++) events.push({ k: "p", o: "human", t: `Ask ${i}`, ts: ts(i * 1000) }, { k: "t", t: i === 100 ? long : `Reply ${i}.` }, { k: "d", ms: 1000, ts: ts(i * 1000 + 5) });
  const { v, cx, s } = await scripted(events);
  v.debug = false;
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "ACME-(\\d+)", url: "https://example.com/ACME-$1" }] }));
  settleRows(v, cx);
  const real = performance.now;
  let clock = real.call(performance) + 1e5;
  performance.now = () => clock;
  v.linkOne = (md) => { clock += 15; return linkify(md, v.links, v.linkCtx()); };
  v.shapeBudget = 12;
  v.buildMax = () => slice;
  const { turnRows } = v;
  v.turnRows = function (...a) { clock += tick; return turnRows.apply(this, a); };
  const key = (i) => `0:${s.turns[i].n}`;
  let at = n * 1000;
  return {
    v, cx, s, key,
    back: () => { performance.now = real; },
    frame: () => { draw(v, cx); cx.flush(0); },
    ask: () => { apply(s, { k: "p", o: "human", t: "One more", ts: ts(at += 20) }); s.version++; },
    // Whether each part of the open reply has its links.
    links: () => v.baseRows.filter((r) => r.kind === "md" && r.key.startsWith(`md:${key(100)}:`)).map((r) => r.links > 0),
    all: mdChunks(long).map(() => true),
  };
}

test("a new prompt right after a turn was opened: the turn has all its links all the same", async () => {
  const p = await longTurn(300);
  try {
    p.v.toggle(p.key(100), p.cx);
    p.frame();
    expect(p.links()).toContain(false);
    p.ask();
    for (let i = 0; i < 40; i++) p.frame();
    expect(p.links()).toEqual(p.all);
    expect(p.all.length).toBe(5);
  } finally { p.back(); }
}, 60000);

test("with many turns open the one owed its links gets them all, and the pane comes to rest", async () => {
  for (const open of [8, 9, 30]) {
    const p = await longTurn(300);
    try {
      for (let i = 0; i < open; i++) p.v.toggle(p.key(100 + i), p.cx);
      for (let i = 0; i < 80; i++) p.frame();
      expect([open, p.links()]).toEqual([open, p.all]);
      const { baseVer, rowBuild } = p.v;
      for (let i = 0; i < 5; i++) p.frame();
      expect([p.v.baseVer === baseVer, p.v.rowBuild === rowBuild, Boolean(p.v.rowJob)]).toEqual([true, true, false]);
    } finally { p.back(); }
  }
}, 60000);

test("prompts that come while an open turn is owed its links are in the list at once, with many turns open too", async () => {
  // Every row takes six slices: built anew for each prompt, they were never done while prompts came.
  for (const open of [1, 9]) {
    const p = await longTurn(900, { slice: 3, tick: 0.02 });
    try {
      for (let i = 1; i < open; i++) { p.v.toggle(p.key(100 + i), p.cx); p.frame(); }
      p.v.toggle(p.key(100), p.cx);
      p.frame();
      const newest = [];
      for (let i = 0; i < 12; i++) {
        p.ask();
        p.frame();
        newest.push(p.v.baseRows.some((r) => r.turn === p.s.turns.at(-1)));
      }
      expect([open, newest]).toEqual([open, newest.map(() => true)]);
      expect(p.links()).toContain(false);
      for (let i = 0; i < 80; i++) p.frame();
      expect([open, p.links()]).toEqual([open, p.all]);
    } finally { p.back(); }
  }
}, 60000);

test("a build of every row that is dropped halfway leaves the open turn owed its links", async () => {
  const p = await longTurn(300, { slice: 3, tick: 0.1 });
  try {
    p.v.toggle(p.key(100), p.cx);
    p.frame();
    expect(p.links()).toContain(false);
    // The look changes and changes back.
    p.v.linksVer++;
    p.frame();
    expect(Boolean(p.v.rowJob)).toBe(true);
    p.v.linksVer--;
    for (let i = 0; i < 20; i++) p.frame();
    expect(p.links()).toEqual(p.all);
  } finally { p.back(); }
}, 60000);
