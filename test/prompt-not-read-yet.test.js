// bun test: a very large session shows its end first, while the rest of its file is read. When
// its newest turn began before that part, the pane has the turn with no message yet
// (mods/agent-threads/endwin.js openEnd, showTail). It drew an empty bubble there, with "#…"
// under it. Now quiet words with no fill say in the bubble's room that the message is loading,
// closed, open and running, until it is there, and nothing else in the pane moves. The server is
// the real one, in this process (test/endwin-harness.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, frame, itemWords, openAt, settleList, simList, theme, H } from "./render-harness.js";
import { ID, CWD, claudeOn, cleanup, endServer, heldRead, idle, paneOn, promptLine, replyLine, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { ledgerTurn } from "../mods/agent-threads/core/ledger.js";

setup();
afterEach(cleanup);

const LINE = "Loading the message…";
const ASKED = "Please count the shelves";
const at = (i) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + i * 1000).toISOString();
const base = (i, k) => ({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: at(i), uuid: `10000000-0000-4000-8000-${String(i * 10 + k).padStart(12, "0")}` });
// One call and its result, long enough that a few dozen of them fill the end that is read first.
const call = (i, pad = 0) => [
  { ...base(i, 0), type: "assistant", message: { id: `call_${i}`, model: "stub-1", role: "assistant", content: [{ type: "tool_use", id: `tu_${i}`, name: "Bash", input: { command: `count shelf ${i}` } }], usage: { input_tokens: 1, output_tokens: 1 } } },
  { ...base(i, 1), type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu_${i}`, content: `shelf ${i} ${"x".repeat(900 + pad)}` }] } },
].map((l) => JSON.stringify(l)).join("\n");
// A session of short turns, then one whose message is far before the end of the file. ended:
// that turn has its reply and its end. pad: how much longer each result is.
function longTurn(ended, { pad = 0, reply = "There are 120 shelves.", before = 5, asked = ASKED } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-headless-")), `${ID}.jsonl`);
  const lines = [turnLines(1, before).trimEnd(), promptLine(before + 1, asked)];
  for (let i = 80; i < 200; i++) lines.push(call(i, pad));
  if (ended) lines.push(replyLine(110, reply));
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
async function tailPane(ended = true, opts = {}) {
  const file = claudeOn(fakeMachine("m1"), longTurn(ended, opts));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail);
  const s = v.current();
  // The case at hand: one turn, begun before the part that is read.
  expect([s.endTail.partial, s.turns.length, s.turns[0].prompt]).toEqual([true, 1, ""]);
  expect(s.turns[0].tools).toBeGreaterThan(5);
  return { v, cx, s, held, file };
}
const whole = (v) => waitFor(() => !v.current().endTail && idle(v), 30000);
// What the turns' rows are made of, in order, and the texts among it.
const made = (v) => v.rows().filter((r) => r.turn).flatMap((r) => itemWords(v, r));
const texts = (v) => made(v).filter((e) => typeof e[1] === "string").map((e) => e[1]);
// How many bubbles are filled with the person's colour.
const bubbles = (v) => { const { fill } = v.bubbleLook(theme, false).style; return made(v).filter((e) => e[0] === "bg" && e[1] === fill).length; };
const numbered = (v) => texts(v).filter((x) => x.startsWith("#…"));

test("a closed turn whose message is not read yet says so with no bubble, then has its message", async () => {
  const { v, cx, held } = await tailPane();
  try {
    for (const sel of [null, "0:1"]) {
      v.sel = sel;
      frame(v, cx);
      expect([sel, bubbles(v), numbered(v)]).toEqual([sel, 0, []]);
      expect(texts(v)).toContain(LINE);
      expect(texts(v)).not.toContain("(empty prompt)");
    }
    held.release();
    expect(await whole(v)).toBe(true);
    frame(v, cx);
    expect(bubbles(v)).toBe(6);
    expect(texts(v)).not.toContain(LINE);
    expect(texts(v)).toContain(ASKED);
  } finally {
    held.release();
  }
}, 60000);

test("open, the turn says so over its steps", async () => {
  const { v, cx, held } = await tailPane();
  try {
    v.toggle("0:1", cx);
    // Plain draws a message as Markdown, in the text's own colour: not these words.
    for (const bubbleColor of ["plain", v.prefs.bubbleColor]) {
      v.prefs = { ...v.prefs, bubbleColor };
      frame(v, cx);
      expect(v.open.has("0:1")).toBe(true);
      expect([bubbles(v), numbered(v)]).toEqual([0, []]);
      const you = itemWords(v, v.rows().find((r) => r.kind === "you"));
      expect(you.map((e) => e[1])).toContain(LINE);
      expect(you).toContainEqual(["text_color", theme.dim]);
    }
    held.release();
    expect(await whole(v)).toBe(true);
    frame(v, cx);
    // The turn stays open, under its number in the whole session, with its message.
    expect(v.open.has("0:6")).toBe(true);
    expect(texts(v)).not.toContain(LINE);
    expect(bubbles(v)).toBe(6);
  } finally {
    held.release();
  }
}, 60000);

test("a running turn says so over its live line, selected or not", async () => {
  const { v, cx, held } = await tailPane(false);
  try {
    for (const [sel, kind] of [[null, "wrow"], ["0:1", "working"]]) {
      v.sel = sel;
      frame(v, cx);
      expect([v.rows().find((r) => r.turn).kind, bubbles(v), numbered(v)]).toEqual([kind, 0, []]);
      expect(texts(v)).toContain(LINE);
    }
    held.release();
    expect(await whole(v)).toBe(true);
    v.sel = null;
    frame(v, cx);
    expect(texts(v)).toContain(ASKED);
    expect(texts(v)).not.toContain(LINE);
  } finally {
    held.release();
  }
}, 60000);

test("the outline and the Inspector have the same words, and the hidden strip takes no press", async () => {
  const { v, cx, s, held } = await tailPane();
  try {
    v.outline = true;
    frame(v, cx);
    expect(JSON.stringify(v.rows().find((r) => r.kind === "line").text)).toContain(LINE);
    v.outline = false;
    expect(ledgerTurn(s, s.turns[0], 0).steps[0]).toMatchObject({ lk: "you", text: LINE });
    expect(v.pinShape(s.turns[0]).prompt.join(" ")).toBe(LINE);
    // Where the pin and the copy icon of another turn are: closed (told by where the strip starts),
    // and open.
    frame(v, cx);
    expect(v.stripTop(v.rows().find((r) => r.kind === "turn"))).toBe(null);
    v.toggle("0:1", cx);
    for (let x = 0; x < v.width; x += 6) { v.pressX = x; v.click("us:0:1", cx); expect(v.lastBarHit.hit).toBe(null); }
    expect(v.pinnedAll()).toEqual([]);
  } finally {
    held.release();
  }
}, 60000);

test("a turn that comes in while the message is loading takes that turn's place", async () => {
  const { v, cx, held, file } = await tailPane();
  try {
    appendFileSync(file, turnLines(200, 200));
    expect(await waitFor(() => { v.read(cx); return v.current().turns.at(-1)?.prompt === "prompt 200"; }, 20000)).toBe(true);
    frame(v, cx);
    expect(v.current().endTail?.partial).toBe(false);
    expect(texts(v)).not.toContain(LINE);
    expect(bubbles(v)).toBe(1);
  } finally {
    held.release();
  }
}, 60000);

test("the same with no session server, when the pane reads the end of the file itself", async () => {
  // Over one read (2 MiB) after the message. The machine's sh holds the read from the top.
  const held = heldRead();
  const { PATH, SPAWN_HOLD } = held.opts.env;
  process.env.SPAWN_HOLD = SPAWN_HOLD;
  claudeOn(fakeMachine("m1", { path: PATH }), longTurn(true, { pad: 30000 }));
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.endTail);
    expect([v.current().srv ?? false, v.current().endTail.partial, v.current().turns.length]).toEqual([false, true, 1]);
    frame(v, cx);
    expect(bubbles(v)).toBe(0);
    expect(texts(v)).toContain(LINE);
    // It stays so for as long as the rest is not read.
    await sleep(400);
    expect(v.current().endTail.partial).toBe(true);
    held.release();
    expect(await whole(v)).toBe(true);
    frame(v, cx);
    expect(texts(v)).toContain(ASKED);
    expect(texts(v)).not.toContain(LINE);
  } finally {
    held.release();
    delete process.env.SPAWN_HOLD;
  }
}, 90000);

// A reader who scrolled up to the start of the turn. The rows held for them are the same ones
// before and after: the list gets 30 turns above and 30 more px at most move what is on screen.
const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the reply, some words.`).join("\n\n");
for (const [name, open] of [["closed", false], ["open", true]]) {
  test(`what is on screen stays when the message comes in, for a reader at the start of the ${name} turn`, async () => {
    const { v, cx, held } = await tailPane(true, { before: 30, reply: LONG });
    try {
      const sim = simList(v);
      v.listH = 120;
      openAt(v, cx, sim, 520);
      if (open) { v.toggle("0:1", cx); settleList(v, cx, sim); }
      sim.wheel(1e6);
      settleList(v, cx, sim);
      expect(v.follow).toBe(false);
      // Each row of the turn on screen, by its kind, and how far its top is from the list's.
      const see = () => {
        const l = sim.last();
        const out = {};
        let y = -l.off;
        v.rowsMemo.forEach((r, i) => { if (r.turn === v.current().turns.at(-1) && y + l.sizes[i] > 0 && y < 120) out[r.kind] = Math.round(y); y += l.sizes[i]; });
        return out;
      };
      const was = see();
      expect(Object.keys(was).length).toBeGreaterThan(0);
      held.release();
      expect(await whole(v)).toBe(true);
      settleList(v, cx, sim);
      const is = see();
      expect(sim.off).toBeGreaterThan(1000);
      expect(Object.keys(is)).toEqual(Object.keys(was));
      for (const k of Object.keys(was)) expect(Math.abs(is[k] - was[k])).toBeLessThanOrEqual(30);
      expect(texts(v)).not.toContain(LINE);
    } finally {
      H.listWindow = null;
      held.release();
    }
  }, 90000);
}
