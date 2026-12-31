// bun test: runs the panel's drawing code with gpui-kit and Herdr replaced by stubs, so an
// error in render() fails here instead of in a window. Every element method returns the same
// chainable stub; .when() and .hover() run their callbacks, and the virtual list draws every
// item. The pane reads synthetic fixtures through the real extractor (exec runs it).
import { test, expect, setSystemTime } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, utimesSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { stats, segments, reply, newSession as newSessionForTest } from "../mods/agent-threads/core/turns.js";
import { join } from "node:path";
import { procTools } from "./proc-tools.js";
import { method } from "./pane-files.js";
import { senderLabel, linkLineRows, cardMarks, cardReveal, statusGroups as statusGroupsForTest } from "../mods/agent-threads/ui.js";

import {
  afterPress,
  app,
  bubbleMax,
  calls,
  chunkIn,
  columnWidth,
  draw,
  drawRange,
  editors,
  endInChunk2,
  extractCalls,
  fixture,
  focusCalls,
  frame,
  H,
  handlerAfterId,
  hcBy,
  heldClock,
  herdrVersion,
  keyBinds,
  keyEv,
  lacking,
  lastList,
  log,
  makeCx,
  marks,
  MD_MAX,
  mdSources,
  never,
  openingPane,
  overlays,
  ownOf,
  pane,
  paneWith,
  PINS,
  rec,
  recordFiles,
  root,
  ROW,
  s1Child,
  scripted,
  settingsWrites,
  settle,
  settleRows,
  setup,
  sliced,
  stamp,
  state,
  svgs,
  theme,
  Threads,
  thumbSize,
  tileRow,
  tooltips,
  until,
  views,
  work,
  worked,
} from "./render-harness.js";
import {
  actionsOf,
  at,
  cardOf,
  done,
  fg,
  idsIn,
  lastLinks,
  lastSenders,
  looked,
  onOf,
  quotePane,
  rootOf,
  RULES,
  rulesPane,
  sendersPane,
  SENDS,
  SESSION_A,
  SESSION_B,
  settleAll,
  settleCx,
  sharedFolder,
  sharedState,
  shownPrompts,
  strsOf,
  typeSender,
} from "./render-shared.js";

setup();

test("every state draws at 240 and 380 px, agents on and off, every card open", { timeout: 30000 }, async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--agents", "--commands", "--latest", "--skill", "--notify", "--langs", "--long"));
  const s = v.current();
  expect(s.loaded).toBe(true);
  expect(s.turns.length).toBeGreaterThan(20);
  for (const width of [240, 380]) {
    v.width = width;
    for (const agents of [false, true]) {
      v.prefs = { ...v.prefs, agentTurns: agents };
      draw(v, cx);
      // every turn open at once, with the whole prompt, reply and latest update
      v.open = new Set(s.turns.map((t) => `0:${t.n}`));
      draw(v, cx);
      v.full = new Set(s.turns.flatMap((t) => [`0:${t.n}`, `l:0:${t.n}`]));
      draw(v, cx);
      v.open.clear(); v.full.clear();
      v.settingsOpen = true; draw(v, cx); v.settingsOpen = false;
      v.query = "review"; draw(v, cx); v.query = "";
      v.toast = { text: "Focused t4 · Claude Code", icon: "square-terminal", at: 1 }; draw(v, cx); v.toast = null;
    }
  }
  const snap = state.shared["threads.debug"].t4;
  expect(snap.detail.some((d) => d.includes("agent:hc:t7 review"))).toBe(true);
  expect(snap.detail.some((d) => d.includes("cmd:/review-pr"))).toBe(true);
  expect(calls).toBeGreaterThan(1000);
});

test("the all-hidden empty state and a running agent turn draw", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--agents", "--open"));
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(v.rows().some((r) => r.kind === "wrow" || r.kind === "working")).toBe(true); // the running turn shows
  v.sel = null; v.fitKey = null; draw(v, cx);
  expect(v.rows().some((r) => r.kind === "wrow")).toBe(true);
  const { v: w, cx: wx } = await pane(fixture("--only", "0", "--agents"));
  // drop the person's own turns, and the agents' replies (an agent turn with a reply of its own
  // stays, its message folded): every turn hidden
  w.current().turns = w.current().turns.filter((t) => t.agent);
  for (const t of w.current().turns) t.after = [];
  w.current().version++;
  draw(w, wx);
  expect(w.turnKeys(w.rows()).length).toBe(0);
  expect(w.counts().hiddenAll).toBeGreaterThan(0);
});

test("focusTerminal targets the pane by id and says so", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  v.focusTerminal(cx);
  expect(v.lastFocus.args).toEqual({ pane: "p1" });
  expect(v.toast.text).toBe("Focused t4 · Claude Code");
  state.terminals = [];
  v.focusTerminal(cx);
  expect(v.lastFocus.result).toBe("closed");
  expect(v.toast.text).toBe("t4 is closed");
});

// A toast drawn in the theme's popover with its border stood about 1.2:1 off the list in a
// dark theme: it blended in. It now takes its colours from toastStyle, by the toast's tone.
test("a toast is drawn in its tone's colours: a fill that stands off the list, an edge and an icon in the tone's colour", async () => {
  const { toastStyle, contrast, TOAST } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await pane(fixture("--only", "2"));
  const drawn = () => { const own = ownOf(frame(v, cx), "th-toast"); const one = (n) => own.find((e) => e[0] === n)?.[1]; return { fill: one("bg"), edge: one("border_color"), ink: own.find((e) => e[0] === "text_color")?.[1], mark: own.filter((e) => e[0] === "text_color")[1]?.[1] }; };
  const cases = [
    [() => v.focusTerminal(cx), "info"], // square-terminal
    [() => v.say("Reply copied", "check", cx), "done"],
    [() => v.say("No reply to select", "alert", cx), "notice"],
    [() => v.say("Couldn't copy", "circle-x", cx), "error"],
    // A toast that says why something was not done gives the tone itself, whatever its icon.
    [() => v.say("Focused t4 · Claude Code · #3 is not in its history", "square-terminal", cx, 3500, "notice"), "notice"],
  ];
  for (const [show, tone] of cases) {
    show();
    expect(v.toast.tone, v.toast.text).toBe(tone);
    const want = toastStyle(theme, tone);
    expect(drawn(), v.toast.text).toEqual(want);
    expect(contrast(want.fill, theme.background)).toBeGreaterThanOrEqual(TOAST.FILL);
  }
  // Not the popover with the theme's border any more.
  expect(drawn().fill).not.toBe(theme.popover);
  expect(drawn().edge).not.toBe(theme.border);
  // A toast set without a tone (an older caller) is drawn by its icon's.
  v.toast = { text: "Couldn't copy", icon: "circle-x", at: 1 };
  expect(drawn()).toEqual(toastStyle(theme, "error"));
  v.toast = null;
});

test("the strip under the reply is copy and quote, and acts only on each icon", async () => {
  const { v } = await pane(fixture("--only", "2"));
  v.sel = v.turnKeys(v.rows())[0];
  v.width = 380;
  // Copy 12–34, Quote 38–60, at any width. No select or terminal icon: s and t are keys.
  expect(v.barHit(20)).toBe("copy");
  expect(v.barHit(50)).toBe("quote");
  expect(v.barHit(75)).toBe(null);
  expect(v.barHit(100)).toBe(null);
  v.width = 240;
  expect(v.barHit(50)).toBe("quote");
  expect(v.barHit(100)).toBe(null);
  const icons = () => { H.rec = []; v.actsStrip(theme, v.findTurn(v.sel), v.sel, true); const c = rec; H.rec = null; return c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop()); };
  expect(icons()).toEqual(["copy.svg", "quote.svg"]);
  // Before Herdr 0.1.13 the formatted reply cannot be selected, so the select icon stays,
  // after quote, as the way there by mouse.
  const was = herdrVersion;
  try {
    H.herdrVersion = "0.1.12"; v.selectableMemo = null;
    expect(v.barHit(75)).toBe("select");
    expect(v.barHit(100)).toBe(null);
    expect(icons()).toEqual(["copy.svg", "quote.svg", "text-cursor.svg"]);
    // No pane shows the terminal: no Quote, so Select moves up beside Copy.
    state.panes = state.panes.filter((p) => p.terminal !== "t4");
    expect(v.barHit(50)).toBe("select");
    expect(v.barHit(75)).toBe(null);
  } finally { H.herdrVersion = was; v.selectableMemo = null; }
  expect(icons()).toEqual(["copy.svg"]);
  // Written as a method of the pane, once, in one of its files (test/pane-files.js).
  expect(method("barHit")).not.toBeNull();
});

test("Select text swaps the formatted reply for a selectable source view, and back", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  v.width = 380;
  const key = v.turnKeys(v.rows())[0];
  v.sel = key;
  expect(v.action("select", cx)).toBe(true);
  expect(v.selecting).toBe(key);
  let kinds = v.rows().map((r) => r.kind);
  expect(kinds).toContain("seltext");
  expect(kinds).not.toContain("md");
  // Herdr 0.1.13 and later: the strip has no select icon, s is the way in.
  expect(v.rowDetail(v.rows().find((r) => r.kind === "copy"))).not.toContain("select");
  expect(v.action("escape", cx)).toBe(true);
  expect(v.selecting).toBe(null);
  kinds = v.rows().map((r) => r.kind);
  expect(kinds).toContain("md");
  expect(kinds).not.toContain("seltext");
  // Closing the card ends it too.
  v.action("select", cx);
  v.toggle(key, cx);
  expect(v.selecting).toBe(null);
  // s returns from Select view even after ↓ moved the selection to another turn, and
  // opens no other turn.
  v.action("select", cx);
  expect(v.selecting).toBe(key);
  const openBefore = [...v.open].sort();
  v.action("next", cx);
  expect(v.sel).not.toBe(key);
  expect(v.action("select", cx)).toBe(true);
  expect(v.selecting).toBe(null);
  expect([...v.open].sort()).toEqual(openBefore);
  expect(v.rows().map((r) => r.kind)).not.toContain("seltext");
});

test("a press in the Select view keeps the editor's selection: the panel does not take the keyboard", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  v.width = 380;
  const key = v.turnKeys(v.rows())[0];
  v.sel = key;
  v.action("select", cx);
  const st = editors.at(-1);
  expect(typeof st.handlers.focus).toBe("function");
  st.handlers.focus();
  expect(v.editorFocused).toBe(true);
  const before = focusCalls;
  v.sel = null;
  v.click(`sx:${key}`, cx);
  // A press in an editor still selects the card (c, q and s act on it), and keeps focus (F6).
  expect(v.sel).toBe(key);
  // A code block with an editor: the same.
  v.code.set(`${key}:1`, { st: { release() {} }, text: "x" });
  v.sel = null;
  v.click(`code:${key}:1`, cx);
  expect(v.sel).toBe(key);
  expect(focusCalls).toBe(before);
  // A code block drawn as plain text (its highlighter failed) has no editor: the panel takes
  // the keyboard and selects the card.
  v.code.set(`${key}:1`, { st: false, text: "x" });
  v.sel = null;
  v.click(`code:${key}:1`, cx);
  expect(v.sel).toBe(key);
  expect(focusCalls).toBe(before + 1);
  v.code.delete(`${key}:1`);
  // A click on another part of the list still takes the keyboard back.
  v.click(`it:${key}:0`, cx);
  expect(focusCalls).toBe(before + 2);
  st.handlers.blur();
  expect(v.editorFocused).toBe(false);
  v.action("escape", cx);
  expect(v.selecting).toBe(null);
});

// F3: the selected running turn's working card is sized with the line heights it draws.
test("the working card's estimate uses the YOU part it draws and the 20 px note lines", async () => {
  const { v } = await pane(fixture("--only", "0", "--agents", "--open"));
  v.prefs = { ...v.prefs, bubbleColor: "plain" }; // Markdown in the message: the plain look
  let seen = 0;
  for (const width of [240, 380, 640]) {
    v.width = width;
    v.fitKey = null;
    const r = v.rows().find((x) => x.kind === "working");
    if (!r) continue;
    seen++;
    const est = v.estimate(r);
    // The smallest it can be: padding, the message's bubble (one line), the strip under it,
    // the live line, one note line, padding.
    expect(est).toBeGreaterThanOrEqual(8 + 16 + 22 + 6 + 16 + 6 + 24 + 6 + 20 + 10);
    // The message is the open turn's YOU part (its estimate until the probe measures it); each
    // note line counts 20 px.
    const g = v.workingGeom(r.turn, r.shape);
    expect(est).toBe(8 + v.youHeight(v.workYou(r)) + 6 + 16 + 6 + 24 + 6 + g.note * 20 + 10);
    H.rec = [];
    v.workingItem(theme, r);
    const lh = rec.filter(([n]) => n === "line_height").map(([, x]) => x);
    // The message is the YOU part's TextView; the note sets 20 px lines.
    expect(rec).toContainEqual(["TextView", `th-you-wyou:${r.key}`]);
    H.rec = null;
    expect(lh).toContain("20px");
  }
  expect(seen).toBe(3);
});

// R3-2: a code block's box is 20 px a line, and sets that line height for its editor.
test("a code block's box and estimate use 20 px lines, and the box sets that line height", async () => {
  const { v } = await pane(fixture("--only", "2", "--langs"));
  v.width = 380;
  const key = v.turnKeys(v.rows()).find((k) => { v.open = new Set([k]); v.fitKey = null; return v.rows().some((r) => r.kind === "code"); });
  expect(key).toBeTruthy();
  const r = v.rows().find((x) => x.kind === "code");
  expect(v.codeBoxH(r)).toBe(r.shown * 20 + 16 + (r.wide ? 10 : 0));
  expect(v.estimate(r)).toBe(v.codeBoxH(r) + (r.caption ? 24 : 0));
  H.rec = [];
  v.partContent(theme, r, false);
  const calls = rec;
  H.rec = null;
  const at = calls.findIndex(([n, x]) => n === "h" && x === v.codeBoxH(r));
  expect(at).toBeGreaterThanOrEqual(0);
  expect(calls.slice(at, at + 12).some(([n, x]) => n === "line_height" && x === "20px")).toBe(true);
});

// R3-1: the probe is hidden by a zero-height clip and opacity 0, not invisible(), so a
// size report made at paint still comes.
test("the probe is clipped and transparent, never invisible()", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  v.width = 380;
  const key = v.turnKeys(v.rows())[0];
  v.toggle(key, cx);
  H.rec = [];
  v.render(cx);
  const calls = rec;
  H.rec = null;
  expect(calls.some(([n]) => n === "invisible")).toBe(false);
  const i = calls.findIndex(([n, x]) => n === "id" && String(x).startsWith("th-probe-"));
  expect(i).toBeGreaterThan(0);
  const before = calls.slice(Math.max(0, i - 40), i).map(([n, x]) => `${n}:${typeof x === "number" || typeof x === "string" ? x : ""}`);
  expect(before).toContain("opacity:0");
  expect(before).toContain("h:0");
});

// A session built from extractor events, put in place of the fixture's.
// test/herdr-still.sh cannot tell from Herdr whether a --do command did anything: Herdr answers
// ok for any agent-threads.<name>. A debug pane says, in its report, which command came last
// and whether the panel acted on it; a pane without debug keeps nothing.
test("a debug pane reports the last command and whether it acted; an unknown one did not", async () => {
  const { v, cx } = await pane(join(root, "test/fixtures/session.jsonl"));
  const last = () => { v.report(); return state.shared["threads.debug"].t4.command; };
  expect(last()).toBeNull();
  v.command("pin", cx);
  expect(last()).toEqual({ n: 1, name: "pin", acted: true });
  v.command("no-such-command", cx);
  expect(last()).toEqual({ n: 2, name: "no-such-command", acted: false });
  v.command("latest", cx);
  expect(last()).toEqual({ n: 3, name: "latest", acted: true });
  // A command with an argument is reported by its own name, the part before the colon; the
  // argument's text never reaches the report.
  v.command("outline:on", cx);
  expect(last()).toMatchObject({ n: 4, name: "outline" });
  v.command("pick:words typed in a search", cx);
  expect(last()).toMatchObject({ n: 5, name: "pick" });
  expect(JSON.stringify(state.shared["threads.debug"])).not.toContain("words typed");
  v.debug = false;
  v.command("first", cx);
  expect(v.lastCommand.n).toBe(5);
});

// The Pinned pane reports under its own key, so the Chat's entry (and its command record,
// which test/herdr-still.sh reads) is never replaced by the Pinned pane's.
test("a debug Pinned pane reports under the terminal plus :pinned; the Chat's entry stays", async () => {
  const { v, cx } = await pane(join(root, "test/fixtures/session.jsonl"));
  v.command("pin", cx);
  v.report();
  const chat = state.shared["threads.debug"].t4;
  expect(chat.command).toMatchObject({ name: "pin", acted: true });
  state.props = { ...state.props, view: "pinned" };
  const w = new Threads();
  w.init(state.props, makeCx());
  await settle(w);
  expect(w.pinnedPane).toBe(true);
  w.report();
  expect(state.shared["threads.debug"]["t4:pinned"]).toBeDefined();
  expect(state.shared["threads.debug"].t4).toEqual(chat);
});

const peer = (text) => `<teammate-message teammate_id="helper-a" color="blue" summary="x">${text}</teammate-message>`;

test("a live agent turn that finishes while hidden hands the selection back (F1)", async () => {
  const { v, cx, s } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: false };
  v.follow = true;
  v.jumpLatest(true);
  expect(v.sel).toBe("0:2"); // the live agent turn shows while it runs
  // It ends with no reply of its own (with one it would stay, its message folded).
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  apply(s, { k: "d", ms: 500, ts: at(3) });
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1"]);
  expect(v.sel).toBe("0:1");
  // A selection forced back onto the hidden turn copies and opens nothing.
  let copied = null;
  cx.write_to_clipboard = (t) => { copied = t; };
  v.sel = "0:2";
  v.copyReply("0:2", cx);
  expect(copied).toBe(null);
  v.action("open", cx);
  expect(v.open.has("0:2")).toBe(false);
});

// The owner, on the rig (Herdr 0.1.15): a closed row's bubble drew "tests foran odd list" and
// "runthe tests". Its lines go to one TextView.html, and Herdr there wraps the text itself and
// draws no break at "<br>", so lines joined by "<br>" alone ran their words together. A soft
// wrap keeps its space; a long token cut across lines is joined back with none.
test("a closed bubble's wrapped lines keep their spaces in the selectable HTML", async () => {
  const prompt = "Add a median function to calc.js with tests for an odd list, an even list and an empty list, run the tests, then run a slow check: sleep 8 && bun test.";
  const path = "src/cart/rounding/order-total/receipt-sum/line-tax/per-item/helpers/median-of-three.js";
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: prompt, ts: at(0) }, { k: "t", t: "Done." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "human", t: `Open ${path} next`, ts: at(2) }, { k: "t", t: "Opened." }, { k: "d", ms: 1000, ts: at(3) },
  ]);
  // Blue bubbles (the default since the settings card) draw plain lines; this checks the plain path.
  v.prefs = { ...v.prefs, bubbleColor: "plain" };
  v.width = 380;
  settleRows(v, cx);
  const shape = (k) => v.rows().find((r) => r.key === k).shape;
  expect(shape("0:1").prompt.length).toBeGreaterThan(2);
  expect(shape("0:2").prompt.some((l) => l.length > 0 && !l.includes(" ") && path.includes(l) && l !== path)).toBe(true);
  views.length = 0;
  draw(v, cx);
  // The text as Herdr 0.1.15 draws it: "<br>" adds nothing, entities read back.
  const drawn = (id) => views.filter((x) => x.id === id || x.id.startsWith(`${id}-`)).map((x) => x.html).join("")
    .replace(/<br>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  expect(drawn("th-sp-p-0:1")).toBe(prompt);
  expect(drawn("th-sp-p-0:2")).toBe(`Open ${path} next`);
  // A slash command's arguments, beside its chip: the token cut across lines joins back whole
  // ("medi an-of-three.js" in review).
  const { v: w, cx: wx } = await scripted([
    { k: "p", o: "human", cmd: true, t: `/review-pr ${path} now`, ts: at(0) }, { k: "t", t: "Reviewed." }, { k: "d", ms: 1000, ts: at(1) },
  ]);
  w.prefs = { ...w.prefs, bubbleColor: "plain" };
  w.width = 380;
  settleRows(w, wx);
  const cs = w.rows().find((r) => r.key === "0:1").shape;
  expect(cs.chip?.label).toBe("/review-pr");
  expect(cs.prompt.some((l) => l.length > 0 && !l.includes(" ") && path.includes(l) && l !== path)).toBe(true);
  views.length = 0;
  draw(w, wx);
  expect(drawn("th-sp-p-0:1")).toBe(`${path} now`);
});

// A long reply with bold, nested lists and links, for the rows a search lists.
const LONG_MD = Array.from({ length: 6 }, (_, i) => `**Step ${i + 1}** moves the tax rounding in [the cart module](https://example.com/acme/cart/blob/main/src/total-${i}.ts) to the order total.\n\n- First change for step ${i + 1}, with **bold words** in it\n  - a nested detail about the receipt sum\n  - another nested detail with \`lineTax()\` in it\n- Second change for step ${i + 1}, a little longer than the first so it wraps`).join("\n\n");

// The owner, 17 Nov, on Codex: with a search on, the newest turn's reply drew as one flat run
// cut mid-word, with no Show more. It was listed only because the prompt it answered together
// with held the match, so its own reply had none. A reply with no match draws as Markdown under
// a search too; one with a match stays flat around it, with the hit marked.
test("under a search, a reply listed for the prompt it answered together with draws as Markdown (Codex)", async () => {
  const { appendFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "threads-fx-"));
  const file = join(dir, "rollout-2026-11-01T09-00-00-00000000-0000-4000-8000-0000000000c9.jsonl");
  let ord = 0;
  let ct = Date.parse("2026-11-01T09:00:00.000Z");
  const line = (type, payload) => `${JSON.stringify({ timestamp: new Date((ct += 1000)).toISOString(), ordinal: ord++, type, payload })}\n`;
  const ask = (turn, text) => line("event_msg", { type: "item_completed", turn_id: turn, item: { type: "UserMessage", content: [{ type: "text", text }] } });
  const say = (text, phase = "final_answer") => line("response_item", { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] });
  const call = () => line("response_item", { type: "function_call", name: "exec_command", arguments: "{}", call_id: `c${ord}` });
  const fin = (ms) => line("event_msg", { type: "task_complete", duration_ms: ms });
  const head = [line("session_meta", { id: "00000000-0000-4000-8000-0000000000c9", cwd: "/tmp/threads-demo" }), line("turn_context", { model: "gpt-5.5-codex", effort: "medium" })];
  for (let i = 0; i < 4; i++) head.push(ask(`t${i}`, `Earlier question ${i} about the cart`), say(`Earlier answer ${i}.`), fin(2000));
  // Two prompts in one Codex turn: the second steers it, and one reply answers both.
  head.push(ask("t9", "Run $ketchup on the cart"), say("Looking at the cart.", "commentary"), call(), ask("t9", "And make the receipt add up the same way"), call());
  writeFileSync(file, head.join(""));
  const { v, cx } = await pane(file);
  v.width = 400;
  v.setQuery("ketchup", cx);
  settleRows(v, cx);
  const s = v.current();
  const n = s.turns.length;
  expect(s.turns.at(-1).done).toBe(false);
  // The turn ends while the search is on.
  appendFileSync(file, say(LONG_MD) + fin(49000));
  v.read(cx);
  await settle(v);
  settleRows(v, cx);
  expect(s.turns[n - 2].answeredBy).toBe(n);
  const row = (k) => v.rows().find((r) => r.key === k);
  expect(v.rows().some((r) => r.kind === "hidden")).toBe(true);
  // The first prompt holds the match; the reply row is listed for it and draws its Markdown.
  expect(row(`0:${n - 1}`).shape.tone).toBe("note");
  const sh = row(`0:${n}`).shape;
  expect(sh.md).toBe(LONG_MD);
  expect(sh.rMore).toBe(false);
  mdSources.length = 0;
  draw(v, cx);
  expect(mdSources.some(([id, md]) => id.startsWith(`th-cmd-cmd:0:${n}`) && md.includes("**bold words**") && md.includes("  - a nested detail"))).toBe(true);
  // A search that the reply itself matches keeps the search's look: flat, around the hit.
  v.setQuery("receipt sum", cx);
  settleRows(v, cx);
  expect(row(`0:${n}`).shape.md).toBeUndefined();
  expect(row(`0:${n}`).shape.reply.join(" ")).toContain("receipt sum");
  // Cleared: Markdown, as before.
  v.setQuery("", cx);
  settleRows(v, cx);
  expect(row(`0:${n}`).shape.md).toBe(LONG_MD);
});

test("under a search, a reply listed for the prompt it answered together with draws as Markdown (Claude Code)", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx, s } = await scripted([
    { k: "p", o: "human", t: "Earlier question about the cart", ts: at(0) }, { k: "t", t: "Earlier answer." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "human", t: "Run ketchup on the cart", ts: at(2) }, { k: "u", n: "Bash", id: "b1" },
    { k: "p", o: "human", t: "And make the receipt add up the same way", ts: at(3) }, { k: "u", n: "Bash", id: "b2" },
  ]);
  v.width = 400;
  v.setQuery("ketchup", cx);
  settleRows(v, cx);
  apply(s, { k: "t", t: LONG_MD });
  apply(s, { k: "d", ms: 49000, ts: at(4) });
  settleRows(v, cx);
  expect(s.turns[1].answeredBy).toBe(3);
  const sh = v.rows().find((r) => r.key === "0:3").shape;
  expect(sh.md).toBe(LONG_MD);
  expect(sh.rMore).toBe(false);
});

// Review of PR 101: a search's hit is the filter's own (the reply as written, all of it), not a
// word in the flattened text. "[code]" and " · " are the flattening's, and a hit past the first
// 2,400 characters, in a code fence or in a link's address is still a hit, shown and marked.
test("under a search, the reply's own text decides flat or Markdown, and a hit anywhere shows marked", async () => {
  const fence = "Here is the fix:\n\n```js\nconst total = items.reduce((a, b) => a + b, 0);\n```\n\n- one\n- two";
  const far = `${"plain words here ".repeat(180)}\n\nAt the end the needle shows up.`;
  const inCode = `${"plain words here ".repeat(180)}\n\n\`\`\`js\nconst haystack = findThimble(pins);\n\`\`\``;
  const inLink = `${"plain words here ".repeat(180)}\n\nSee [the guide](https://example.com/docs/bobbin-guide) for more.`;
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "fix the code", ts: at(0) }, { k: "t", t: fence }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "human", t: "Count the items", ts: at(2) }, { k: "t", t: far }, { k: "d", ms: 1000, ts: at(3) },
    { k: "p", o: "human", t: "Count them again", ts: at(4) }, { k: "t", t: inCode }, { k: "d", ms: 1000, ts: at(5) },
    { k: "p", o: "human", t: "Where is it written", ts: at(6) }, { k: "t", t: inLink }, { k: "d", ms: 1000, ts: at(7) },
  ]);
  v.width = 400;
  const row = (k) => v.rows().find((r) => r.key === k);
  // M1: listed for its prompt; "code" is only in the flattening's "[code]".
  v.setQuery("code", cx);
  settleRows(v, cx);
  expect(row("0:1").shape.md).toBe(fence);
  v.setQuery("·", cx);
  settleRows(v, cx);
  expect(row("0:1")).toBeUndefined();
  // M2: a hit past the first 2,400 characters, in a fence and in a link's address: flat around
  // it, and drawn marked (the hit is a span of its own).
  for (const [q, k] of [["needle", "0:2"], ["Thimble", "0:3"], ["bobbin", "0:4"]]) {
    v.setQuery(q, cx);
    settleRows(v, cx);
    const sh = row(k).shape;
    expect(sh.md).toBeUndefined();
    expect(sh.reply.join(" ").toLowerCase()).toContain(q.toLowerCase());
    H.rec = [];
    draw(v, cx);
    const drawn = rec;
    H.rec = null;
    expect(drawn.some(([n, x]) => n === "child" && x === q)).toBe(true);
  }
});

test("a prompt answered together with a hidden agent message borrows its reply (F2)", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Summarise the failing test", ts: at(0) },
    { k: "p", o: "peer", t: peer("Also check cart.ts"), ts: at(1) },
    { k: "t", t: "The test fails because cart.ts rounds early. Both fixed." },
    { k: "d", ms: 2000, ts: at(2) },
  ]);
  const t1 = v.current().turns[0];
  expect(t1.answeredBy).toBe(2);
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1"]);
  expect(v.shape(t1).reply.join(" ")).toContain("rounds early");
  expect(v.captionParts(t1).some(([, x]) => x === "shared with agent message #2 from helper-a")).toBe(true);
  let copied = null;
  cx.write_to_clipboard = (t) => { copied = t; };
  v.copyReply("0:1", cx);
  expect(copied).toContain("rounds early");
  v.open = new Set(["0:1"]); draw(v, cx);
  expect(v.rows().some((r) => r.kind === "md" && r.md.includes("rounds early"))).toBe(true);
  // With agent messages shown the reply stays on the agent row, and the row points there.
  v.open.clear();
  v.prefs = { ...v.prefs, agentTurns: true };
  draw(v, cx);
  expect(v.shape(t1).reply.join(" ")).toBe("Answered together with #2");
});

test("an agent turn with a reply of its own shows while agent messages are hidden, its message folded to one line", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    // A teammate's message, then a reply the person must see.
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good. The release note needs one more line." }, { k: "d", ms: 800, ts: at(3) },
    // One with no reply of its own stays hidden.
    { k: "p", o: "peer", t: peer("Done here"), ts: at(4) }, { k: "d", ms: 200, ts: at(5) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2"]);
  const rows = v.rows();
  const i = rows.findIndex((r) => r.kind === "turn" && r.key === "0:2");
  // The one line over the row, then the row without the sender or the message.
  expect(rows[i - 1]).toMatchObject({ kind: "afold", key: "af:0:2", turnKey: "0:2", fold: "folded" });
  expect(rows[i].fold).toBe("folded");
  const sh = rows[i].shape;
  expect(v.height(rows[i])).toBe(sh.height - v.foldCut(rows[i]));
  expect(v.foldCut(rows[i])).toBeGreaterThan(sh.p * v.rt().line);
  expect(v.height(rows[i - 1])).toBe(8 + 16);
  const detail = state.shared["threads.debug"].t4.detail;
  expect(detail.some((d) => d.startsWith("afold#2 folded helper-a"))).toBe(true);
  // The counts: one folded, one hidden; the chip's number is both.
  expect(v.counts()).toMatchObject({ foldedAll: 1, hiddenAll: 1 });
  const chip = v.headerButtons().find((b) => b[0] === "th-agents");
  expect(chip[2]).toBe("Show agent messages (1 folded, 1 hidden) (a)");
  // A press on the line shows the message under it, and another folds it again.
  v.click("af:0:2", cx);
  draw(v, cx);
  expect(v.sel).toBe("0:2");
  let r2 = v.rows().find((r) => r.kind === "turn" && r.key === "0:2");
  expect(r2.fold).toBe("shown");
  expect(v.height(r2)).toBe(r2.shape.height - 8 - 16);
  v.click("af:0:2", cx);
  draw(v, cx);
  r2 = v.rows().find((r) => r.kind === "turn" && r.key === "0:2");
  expect(r2.fold).toBe("folded");
  // Open: the line over the reply, and no message part while folded.
  v.open = new Set(["0:2"]);
  draw(v, cx);
  const open = v.rows().filter((r) => r.si === 0 && r.turn?.n === 2).map((r) => r.kind);
  expect(open.slice(0, 2)).toEqual(["head", "afold"]);
  expect(open.includes("you")).toBe(false);
  v.click("af:0:2", cx);
  draw(v, cx);
  expect(v.rows().some((r) => r.kind === "you" && r.turn.n === 2)).toBe(true);
  v.open.clear();
  // A search draws the message whole, so its matches can be seen.
  v.query = "green";
  draw(v, cx);
  expect(v.rows().some((r) => r.kind === "afold")).toBe(false);
  expect(v.turnKeys(v.rows())).toEqual(["0:2"]);
  v.query = "";
  // With agent messages shown (a), every agent message is whole, with no line.
  v.prefs = { ...v.prefs, agentTurns: true };
  draw(v, cx);
  expect(v.rows().some((r) => r.kind === "afold" || r.fold)).toBe(false);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
});

// The owner's fault, 21 Nov: on a long live session, three replies the agent wrote after
// background-task notices were missing; the last thing the Chat showed was the reply before
// them, and the turn's LATEST UPDATE kept only the last of the three. A made-up session of
// that shape, the lines as Claude Code writes them: a slash command the session ran with no
// reply, cut off by a usage limit; a /login (a local command); a typed prompt with a second
// one queued while it worked; then three turns that a task-notification user line started
// (or, with kind "auto-continuation", an auto-continuation line), each ending in a reply
// (the last stops on a stop sequence).
const NOTICE_REPLIES = [
  "The build finished clean: no warnings.",
  "The e2e run has one failure, in the coupon step; it needs your call on the expiry rule.",
  "Staging is deployed and the smoke check passed.",
];
function noticeSession(kind = "task-notification") {
  const at = (s) => new Date(Date.parse("2026-11-20T10:00:00.000Z") + s * 1000).toISOString();
  let n = 0;
  const base = (secs) => ({ uuid: `00000000-0000-4000-9000-${String(++n).padStart(12, "0")}`, timestamp: at(secs), sessionId: "00000000-0000-4000-8000-0000000000f1", isSidechain: false, userType: "external", version: "2.1.316" });
  let msg = 0;
  const usage = { input_tokens: 6, output_tokens: 40, cache_read_input_tokens: 20000, cache_creation_input_tokens: 800 };
  const say = (secs, text, stop = "end_turn") => ({ ...base(secs), type: "assistant", message: { id: `msg_${String(++msg).padStart(6, "0")}`, model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text }], stop_reason: stop, usage } });
  const call = (secs, id, name, input) => ({ ...base(secs), type: "assistant", message: { id: `msg_${String(++msg).padStart(6, "0")}`, model: "claude-opus-5-5", role: "assistant", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage } });
  const result = (secs, id, text) => ({ ...base(secs), type: "user", toolUseResult: { stdout: text }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
  const end = (secs, ms) => [{ ...base(secs), type: "system", subtype: "stop_hook_summary", hookCount: 1 }, { ...base(secs), type: "system", subtype: "turn_duration", durationMs: ms }];
  const notice = (secs, task, summary) => kind === "auto-continuation"
    ? { ...base(secs), type: "user", origin: { kind }, promptSource: "system", message: { role: "user", content: "Continue from where you left off." } }
    : ({ ...base(secs), type: "user", origin: { kind: "task-notification", producer: "session-task" }, promptSource: "system",
    message: { role: "user", content: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>toolu_00000000${task}</tool-use-id>\n<output-file>/tmp/threads-demo/tasks/${task}.output</output-file>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` } });
  const lines = [
    { ...base(0), type: "user", message: { role: "user", content: "<command-name>/review-pr</command-name>\n<command-message>review-pr</command-message>\n<command-args>12</command-args>" } },
    { ...base(0), type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "Review pull request 12." }] } },
    { ...base(1), type: "assistant", isApiErrorMessage: true, error: "rate_limit", message: { id: "msg_000000000e01", model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "You've hit your usage limit · resets 3pm" }], stop_reason: "stop_sequence", usage: { input_tokens: 0, output_tokens: 0 } } },
    { ...base(100), type: "user", isMeta: true, message: { role: "user", content: "<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>" } },
    { ...base(100), type: "user", message: { role: "user", content: "<command-name>/login</command-name>\n<command-message>login</command-message>\n<command-args></command-args>" } },
    { ...base(101), type: "user", message: { role: "user", content: "<local-command-stdout>Login successful</local-command-stdout>" } },
    { ...base(101), type: "system", subtype: "local_command", content: "<local-command-stdout>Login successful</local-command-stdout>", level: "info" },
    { ...base(200), type: "user", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: "Run the checkout tests and fix what fails" } },
    call(204, "toolu_000000000001", "Bash", { command: "bun test checkout" }),
    { type: "queue-operation", operation: "enqueue", timestamp: at(210), sessionId: "s", content: "Also check the cart badge" },
    result(212, "toolu_000000000001", "2 fail"),
    { type: "queue-operation", operation: "remove", timestamp: at(213), sessionId: "s" },
    { ...base(213), type: "attachment", attachment: { type: "queued_command", prompt: "Also check the cart badge", origin: { kind: "human" }, commandMode: "prompt" } },
    say(230, "Fixed both checkout failures, and the cart badge reads the store now."),
    ...end(230, 30000),
    notice(400, "b0000001", 'Background command "bun run build" completed (exit code 0)'),
    say(405, NOTICE_REPLIES[0]),
    ...end(405, 5000),
    notice(500, "b0000002", 'Background command "bun run e2e" completed (exit code 1)'),
    call(503, "toolu_000000000002", "Read", { file_path: "/tmp/threads-demo/tasks/b0000002.output" }),
    result(504, "toolu_000000000002", "1 fail"),
    say(510, NOTICE_REPLIES[1]),
    ...end(510, 10000),
    notice(600, "b0000003", 'Background command "bun run deploy:staging" completed (exit code 0)'),
    say(606, NOTICE_REPLIES[2], "stop_sequence"),
    ...end(606, 6000),
  ];
  const dir = mkdtempSync(join(tmpdir(), "threads-notice-"));
  const file = join(dir, "notice.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}

test("three background updates after a done row keep all three replies, in order, under LATEST UPDATE; the pane reads Done", async () => {
  // Auto-continuations fold into the row above as background updates (task notifications
  // after a finished turn are turns of their own: the next test).
  const { v, cx } = await pane(noticeSession("auto-continuation"));
  draw(v, cx);
  const s = v.current();
  // The wake-ups fold into the queued prompt's row, the one with the reply.
  expect(s.turns.map((t) => t.prompt)).toEqual(["/review-pr 12", "Run the checkout tests and fix what fails", "Also check the cart badge"]);
  const turn = s.turns[2];
  expect(reply(turn)).toBe("Fixed both checkout failures, and the cart badge reads the store now.");
  expect(turn.followups).toBe(3);
  // The reader keeps each update's reply, in order; latest is still the last one.
  expect(turn.updates).toEqual(NOTICE_REPLIES);
  expect(turn.latest).toBe(NOTICE_REPLIES[2]);
  // Opened, the turn's LATEST UPDATE section has all three, in order, after the reply.
  const key = "0:3";
  v.open.add(key);
  draw(v, cx);
  const rows = v.rows().filter((r) => r.key?.endsWith(`:${key}`) || r.key === key);
  const kinds = rows.map((r) => r.kind);
  const late = rows.find((r) => r.kind === "latest");
  expect(kinds.indexOf("lhead")).toBeGreaterThan(kinds.indexOf("md"));
  const md = late.md;
  const at = NOTICE_REPLIES.map((x) => md.indexOf(x));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  const detail = state.shared["threads.debug"].t4.detail;
  expect(detail.some((d) => d.includes("LATEST UPDATE · after 3 background updates"))).toBe(true);
  // With Shorten long messages on, the clamped preview starts from the first of them.
  v.prefs = { ...v.prefs, truncate: true };
  draw(v, cx);
  expect(v.rows().find((r) => r.kind === "latest" && r.key === `lt:${key}`).text.startsWith(NOTICE_REPLIES[0])).toBe(true);
  // Nothing runs or updates, and the pane reads Done.
  expect(v.rows().some((r) => r.kind === "wake" || r.kind === "wrow" || r.kind === "working")).toBe(false);
  expect(turn.done).toBe(true);
  expect(v.agentStateNow()).toMatchObject({ word: "Done" });
});

test("replies after background-task notices show in the Chat, each its own row in order after the reply before them, and the pane reads Done", async () => {
  const { v, cx } = await pane(noticeSession());
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  const s = v.current();
  // The slash command cut off by the limit, the typed prompt and the one queued behind it.
  expect(s.turns.slice(0, 3).map((t) => [t.prompt, t.done])).toEqual([["/review-pr 12", true], ["Run the checkout tests and fix what fails", true], ["Also check the cart badge", true]]);
  expect(s.turns[0].errors).toEqual(["You've hit your usage limit · resets 3pm"]);
  expect(s.turns[1].answeredBy).toBe(3);
  // The Chat's closed rows, in order: each notice's reply after the queued prompt's reply.
  const rows = v.rows().filter((r) => r.kind === "turn");
  const said = rows.map((r) => (r.shape.md ?? r.shape.reply.join(" ")).trim());
  const at = (text) => said.findIndex((x) => x.includes(text));
  const before = at("Fixed both checkout failures");
  expect(before).toBeGreaterThan(-1);
  const after = NOTICE_REPLIES.map(at);
  expect(after).toEqual([before + 1, before + 2, before + 3]);
  // Each is a finished reply under one quiet line, never a bubble with the notice's text.
  const keys = after.map((i) => rows[i].key);
  for (const i of after) {
    expect(rows[i].shape.tone).toBe("reply");
    expect(rows[i].turn.done).toBe(true);
    expect(rows[i].turn.sender.kind).toBe("task-notification");
    expect(rows[i].fold).toBe("folded");
  }
  const detail = () => state.shared["threads.debug"].t4.detail;
  expect(detail().filter((d) => /^afold#[4-6] folded Background task finished/.test(d))).toHaveLength(3);
  // The reply before them is still the queued prompt's, with no background updates on it.
  expect(rows[before].turn.followups).toBe(0);
  expect(v.rows().some((r) => r.kind === "wake" || r.kind === "wrow" || r.kind === "working")).toBe(false);
  expect(v.agentStateNow()).toMatchObject({ word: "Done" });
  // The newest of them is the newest turn, so End lands on it.
  expect(v.turnKeys(v.rows()).at(-1)).toBe(keys[2]);
  // The rail follows Agent messages on the rail (off by default): no tick, and up and down
  // pass over them; turned on, each has its tick and is a stop.
  expect(v.railTurns.map((x) => x.key).filter((k) => keys.includes(k))).toEqual([]);
  expect(keys.map((k) => v.railStop(k))).toEqual([false, false, false]);
  v.prefs = { ...v.prefs, agentRail: true };
  draw(v, cx);
  expect(v.railTurns.map((x) => x.key).filter((k) => keys.includes(k))).toEqual(keys);
  expect(keys.map((k) => v.railStop(k))).toEqual([true, true, true]);
  // With agent messages shown, under a search and opened, the line still stands in for the
  // message: no bubble, no chevron to show one, and a press on it only selects the turn.
  v.prefs = { ...v.prefs, agentRail: false, agentTurns: true };
  draw(v, cx);
  expect(v.rows().filter((r) => r.kind === "turn" && keys.includes(r.key)).map((r) => r.fold)).toEqual(["folded", "folded", "folded"]);
  v.query = "smoke check";
  draw(v, cx);
  expect(v.rows().filter((r) => r.kind === "turn").map((r) => [r.key, r.fold])).toEqual([[keys[2], "folded"]]);
  v.query = "";
  v.open.add(keys[2]);
  draw(v, cx);
  const open = v.rows().filter((r) => r.si === 0 && r.turn?.n === 6).map((r) => r.kind);
  expect(open.slice(0, 2)).toEqual(["head", "afold"]);
  expect(open.includes("you")).toBe(false);
  v.click(`af:${keys[2]}`, cx);
  draw(v, cx);
  expect(v.sel).toBe(keys[2]);
  expect(v.rows().some((r) => r.kind === "you" && r.turn.n === 6)).toBe(false);
  // The outline names it the same way, not with an empty line.
  v.open.clear();
  v.outline = true;
  draw(v, cx);
  expect(JSON.stringify(v.rows().find((r) => r.kind === "line" && r.key === keys[2]).text)).toContain("Background task finished");
  v.outline = false;
});

// The quiet line is a line, not a fold: no chevron on a closed row or in an open turn, where
// a teammate's folded message has one; and the Pinned view names it the same way.
test("a task notification's quiet line has no chevron, closed or open, and its pin reads Background task finished", async () => {
  const { v, cx } = await pane(noticeSession());
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  const row = v.rows().find((r) => r.kind === "turn" && r.turn.n === 6);
  expect(row.fold).toBe("folded");
  const icons = (r) => { H.rec = []; v.foldLine(theme, r); const c = rec; H.rec = null; return svgs(c); };
  expect(icons(row)).toEqual(["bell.svg"]);
  v.open.add(row.key);
  draw(v, cx);
  const af = v.rows().find((r) => r.kind === "afold" && r.turn.n === 6);
  expect(icons(af)).toEqual(["bell.svg"]);
  // A folded agent message from a teammate keeps its chevron, so the test above can fail.
  expect(icons({ ...row, turn: { ...row.turn, sender: { kind: "peer", name: "helper-a" } } })).toContain("chevron-right.svg");
  // Pinned: the line's words where the prompt would be, with the reply under them.
  const sh = v.pinShape(row.turn);
  expect(sh.prompt.join(" ")).toBe("Background task finished");
  expect(sh.tone).toBe("reply");
});

// Text copied from any of the background updates under LATEST UPDATE is that turn's, so q
// quotes it, not only text from the last one.
test("q finds the turn for text copied from an earlier background update, not only the last", async () => {
  const { v, cx } = await pane(noticeSession("auto-continuation"));
  v.selectableMemo = true;
  draw(v, cx);
  const key = v.turnKeys(v.rows()).at(-1);
  expect(v.findTurn(key).updates).toEqual(NOTICE_REPLIES);
  v.sel = key;
  for (const text of [NOTICE_REPLIES[0], "one failure, in the coupon step", NOTICE_REPLIES[2]]) {
    cx.clip = "older text";
    v.notePress(cx);
    cx.clip = text;
    expect(v.copiedPart(cx)).toEqual({ key, text });
  }
});

// While its turn runs, a task notification's row has the same quiet line in place of the
// bubble, closed and selected, and its height leaves the bubble and its strip out.
test("a running task-notification turn draws its quiet line, not a bubble, and its height counts no bubble", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Start the build in the background", ts: at(0) }, { k: "t", t: "Started." }, { k: "s", ts: at(1) },
    { k: "p", o: "task-notification", t: null, ts: at(5) }, { k: "u", n: "Read", id: "toolu_1" },
  ]);
  v.prefs = { ...v.prefs, agentTurns: false };
  state.terminals[0].status = "working";
  draw(v, cx);
  v.sel = "0:1";
  draw(v, cx);
  const r = v.rows().find((x) => x.key === "0:2");
  expect(r.kind).toBe("wrow");
  expect(v.estimate(r)).toBe(ROW.PAD_T + ROW.META + ROW.GAP + ROW.LINE + ROW.GAP + ROW.STATS + ROW.PAD_B);
  H.rec = [];
  views.length = 0;
  v.workingRow(theme, r, true);
  let drawn = rec;
  H.rec = null;
  const strings = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(strings(drawn).join(" ")).toContain("Background task finished");
  expect(strings(drawn).join(" ")).not.toContain("no message text");
  // Selected: the card's line in place of the message and its strip.
  v.sel = "0:2";
  draw(v, cx);
  const w = v.rows().find((x) => x.key === "0:2");
  expect(w.kind).toBe("working");
  const g = v.workingGeom(w.turn, w.shape);
  expect(v.estimate(w)).toBe(ROW.PAD_T + ROW.META + ROW.GAP + ROW.LINE + ROW.GAP + g.note * 20 + ROW.PAD_B);
  H.rec = [];
  v.workingItem(theme, w);
  drawn = rec;
  H.rec = null;
  expect(strings(drawn).join(" ")).toContain("Background task finished");
  expect(strings(drawn).join(" ")).not.toContain("no message text");
  state.terminals[0].status = "idle";
});

test("an agent turn whose reply is shared with the person's prompt stays hidden: the person's row has the reply", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Summarise the failing test", ts: at(0) },
    { k: "p", o: "peer", t: peer("Also check cart.ts"), ts: at(1) },
    { k: "t", t: "The test fails because cart.ts rounds early. Both fixed." },
    { k: "d", ms: 2000, ts: at(2) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1"]);
  expect(v.counts()).toMatchObject({ foldedAll: 0, hiddenAll: 1 });
});

// Sender rules (settings.json senders): typed prompts that are really agents' messages.
// Made-up names and text.
const HOURLY = "build-bot hourly 2026-11-18T01:47:20Z: 3 merged, open 32; nothing needs you.";
const FROM = "From release-checker: two links in the changelog are dead";
const SENDERS = { senders: [{ name: "Hourly report", prefix: "{name} hourly" }, { prefix: "From {name}:" }] };
const senderEvents = () => [
  { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
  // The hourly report, with a reply of its own: folded once a rule marks it.
  { k: "p", o: "human", t: HOURLY, ts: at(2) }, { k: "t", t: "Noted, nothing to do." }, { k: "d", ms: 800, ts: at(3) },
  // The From message, with no reply: hidden once a rule marks it.
  { k: "p", o: "human", t: FROM, ts: at(4) }, { k: "d", ms: 200, ts: at(5) },
];

test("with no sender rules nothing changes: typed prompts stay the person's", async () => {
  const { v, cx } = await scripted(senderEvents());
  v.applyPrefs("{}");
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
  expect(v.rows().some((r) => r.kind === "afold")).toBe(false);
  expect(v.current().turns.every((t) => !t.agent)).toBe(true);
  expect(v.counts()).toMatchObject({ agentAll: 0, foldedAll: 0, hiddenAll: 0 });
  expect(v.settingsLine()).toBe("Link rules · 0 · Quote key · q");
  expect(v.sendersVer).toBe(0);
});

test("a typed prompt a sender rule matches folds, hides and counts as an agent message, and the rule is named", async () => {
  const { v, cx } = await scripted(senderEvents());
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
  const ver = v.current().version;
  // Rules arrive after the rows were built: the turns are marked again and the rows follow.
  v.applyPrefs(JSON.stringify(SENDERS));
  expect(v.current().version).toBe(ver + 1);
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2"]);
  const rows = v.rows();
  const i = rows.findIndex((r) => r.kind === "turn" && r.key === "0:2");
  expect(rows[i - 1]).toMatchObject({ kind: "afold", key: "af:0:2", fold: "folded" });
  const detail = state.shared["threads.debug"].t4.detail;
  expect(detail.some((d) => d.startsWith("afold#2 folded build-bot · matched by rule rule1"))).toBe(true);
  expect(v.counts()).toMatchObject({ agentAll: 2, foldedAll: 1, hiddenAll: 1 });
  expect(v.headerButtons().find((b) => b[0] === "th-agents")[2]).toBe("Show agent messages (1 folded, 1 hidden) (a)");
  expect(v.settingsLine()).toBe("Link rules · 0 · Sender rules · 2 · Quote key · q");
  // Which rule: the folded line's tooltip names it.
  expect(v.ruleTip(v.current().turns[1])).toBe("Typed into the terminal. Sender rule 1 · Hourly report named its sender.");
  expect(tooltips(v, cx)).toContain("Typed into the terminal. Sender rule 1 · Hourly report named its sender.");
  // Shown whole (a), the sender line over the message carries the same tooltip.
  v.prefs = { ...v.prefs, agentTurns: true };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
  expect(state.shared["threads.debug"].t4.detail.some((d) => d.includes("agent:peer:release-checker"))).toBe(true);
  expect(tooltips(v, cx)).toContain("Typed into the terminal. Sender rule 2 · From {name}: named its sender.");
  v.prefs = { ...v.prefs, agentTurns: false };
  // In Pinned: a pinned rule-marked turn carries its sender like any agent message.
  v.sel = "0:2";
  v.action("pin", cx);
  v.setView("pinned");
  H.rec = [];
  v.render(cx);
  const kids = rec.filter(([n]) => n === "child").map(([, x]) => x);
  H.rec = null;
  expect(v.rows().find((r) => r.key === "0:2")?.turn.agent).toBe(true);
  expect(kids).toEqual(expect.arrayContaining(["build-bot", "matched by rule"]));
  v.setView("all");
  // The rules removed: every turn is the person's again, with no stale row kept.
  v.applyPrefs("{}");
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
  expect(v.rows().some((r) => r.kind === "afold")).toBe(false);
  expect(v.counts()).toMatchObject({ agentAll: 0, foldedAll: 0, hiddenAll: 0 });
  expect(v.shape(v.current().turns[1]).blank).toBeFalsy();
});

test("every place that draws an agent message can tell a rule-marked typed prompt from one another agent sent", async () => {
  const { senderOrigin } = await import("../mods/agent-threads/ui.js");
  // Two messages from helper-a: one typed in the terminal and marked by the "From {name}:"
  // rule, one helper-a really sent. What is checked here is that each place has the fact to
  // draw the mark from; the mark itself is checked in the tests that follow.
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "human", t: "From helper-a: the cart tests are green", ts: at(2) }, { k: "t", t: "Thanks." }, { k: "d", ms: 500, ts: at(3) },
    { k: "p", o: "peer", t: peer("The cart tests are green"), ts: at(4) }, { k: "t", t: "Thanks again." }, { k: "d", ms: 500, ts: at(5) },
  ]);
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: true };
  draw(v, cx);
  const [you, typed, sent] = v.current().turns;
  expect([you, typed, sent].map((t) => senderOrigin(t.sender))).toEqual(["you", "rule", "sent"]);
  expect(senderLabel(typed.sender, 400)).not.toBe(senderLabel(sent.sender, 400));
  // Open header and closed rows: the debug list says which.
  v.open = new Set(["0:2", "0:3"]);
  draw(v, cx);
  const detail = () => state.shared["threads.debug"].t4.detail;
  expect(detail().some((d) => d.startsWith("head#2") && d.includes("agent:peer:helper-a") && d.endsWith("from:rule"))).toBe(true);
  expect(detail().some((d) => d.startsWith("head#3") && d.includes("agent:peer:helper-a") && d.endsWith("from:sent"))).toBe(true);
  // The viewer's copy of a turn keeps it.
  expect([v.viewerTurn(you).origin, v.viewerTurn(typed).origin, v.viewerTurn(sent).origin]).toEqual(["you", "rule", "sent"]);
  // The rail: its turns (every tick is made from one) and the card a tick opens. The rail
  // shows from 700 px; the ticks drawn are only those in its window.
  v.width = 700;
  draw(v, cx);
  const entry = (n) => v.railTurns.find((x) => x.turn.n === n);
  expect([senderOrigin(entry(2).turn.sender), senderOrigin(entry(3).turn.sender)]).toEqual(["rule", "sent"]);
  const card = (n) => v.railCard({ turns: [entry(n)], live: false, pinned: false });
  expect([card(2).origin, card(3).origin]).toEqual(["rule", "sent"]);
  // Folded rows (agent messages hidden) and search rows hold the turn itself.
  v.open = new Set();
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(detail().some((d) => d.startsWith("afold#2") && d.includes(" rule2"))).toBe(true);
  expect(detail().some((d) => d.startsWith("afold#3") && !d.includes(" rule"))).toBe(true);
  v.prefs = { ...v.prefs, agentTurns: true };
  v.setQuery("cart tests", cx);
  draw(v, cx);
  const found = v.rows().filter((r) => r.turn && r.kind === "turn");
  expect(found.map((r) => senderOrigin(r.turn.sender))).toEqual(["rule", "sent"]);
  v.setQuery("", cx);
  // Pinned: a pinned turn is drawn from the turn, so it carries the same fact.
  for (const k of ["0:2", "0:3"]) { v.sel = k; v.action("pin", cx); }
  v.setView("pinned");
  draw(v, cx);
  expect(v.rows().filter((r) => r.turn).map((r) => senderOrigin(r.turn.sender))).toEqual(["rule", "sent"]);
  v.setView("all");
});

// The mark on a message a sender rule matched (the designer's option 2, which the owner
// chose): "matched by rule" for the words, the tag icon for the bot, and a 1 px dashed edge on
// the bubble. A message another agent really sent keeps its words, its bot icon and no edge.
const twoKinds = () => scripted([
  { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
  { k: "p", o: "human", t: "From helper-a: the cart tests are green", ts: at(2) }, { k: "t", t: "Thanks." }, { k: "d", ms: 500, ts: at(3) },
  { k: "p", o: "peer", t: peer("The cart tests are green"), ts: at(4) }, { k: "t", t: "Thanks again." }, { k: "d", ms: 500, ts: at(5) },
]);
const recOf = (fn) => { H.rec = []; try { fn(); return rec; } finally { H.rec = null; } };
// The colour each dashed edge was drawn in: the border_color after each border_dashed.
const dashes = (c) => c.flatMap((e, i) => (e[0] === "border_dashed" ? [c.slice(i + 1).find((x) => x[0] === "border_color")?.[1] ?? null] : []));

test("a message a sender rule matched reads \"matched by rule\" with the tag icon, its tooltip says a rule named its sender; a sent one is as before", async () => {
  const { senderIcon, kindWords } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await twoKinds();
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true };
  draw(v, cx);
  const [you, typed, sent] = v.current().turns;
  expect(kindWords(typed.sender)).toBe("matched by rule");
  expect([senderLabel(typed.sender, 400), senderLabel(sent.sender, 400)]).toEqual(["helper-a · matched by rule", "helper-a · agent message"]);
  // Under 300 px the label is the name alone, as today.
  expect([senderLabel(typed.sender, 240), senderLabel(sent.sender, 240)]).toEqual(["helper-a", "helper-a"]);
  expect([senderIcon(typed.sender), senderIcon(sent.sender)]).toEqual(["tag", "bot"]);
  expect([v.youLabel(you), v.youLabel(typed), v.youLabel(sent)]).toEqual(["USER", "FROM HELPER-A · MATCHED BY RULE", "FROM HELPER-A"]);
  expect(v.ruleTip(typed)).toBe("Typed into the terminal. Sender rule 2 · From {name}: named its sender.");
  expect(v.ruleTip(sent)).toBe(null);
  // Closed rows: the name, then the words on their own, so a short label cuts the name and
  // never "matched by rule"; the tag icon over the matched one, the bot over the sent one.
  let c = recOf(() => v.render(cx));
  expect(strsOf(c)).toEqual(expect.arrayContaining(["helper-a", "matched by rule", "agent message"]));
  expect(svgs(c)).toEqual(expect.arrayContaining(["tag.svg", "bot.svg"]));
  expect(c.filter((e) => e[0] === "tooltip").map((e) => e[1])).toContain("Typed into the terminal. Sender rule 2 · From {name}: named its sender.");
  // The words never shrink; the name does.
  const words = c.findIndex((e) => e[0] === "child" && e[1] === "matched by rule");
  expect(c.slice(Math.max(0, words - 4), words).some((e) => e[0] === "flex_none")).toBe(true);
  // Open: the line inside the bubble.
  v.open = new Set(["0:2", "0:3"]);
  c = recOf(() => v.render(cx));
  expect(strsOf(c)).toEqual(expect.arrayContaining(["FROM HELPER-A", "MATCHED BY RULE"]));
  // The debug report, the viewer and Copy follow the label.
  const detail = state.shared["threads.debug"].t4.detail;
  expect(detail.some((d) => d.includes("[helper-a · matched by rule]"))).toBe(true);
  expect(detail.some((d) => d.includes("[helper-a · agent message]"))).toBe(true);
  expect([v.viewerTurn(typed).who, v.viewerTurn(sent).who]).toEqual(["helper-a · matched by rule", "helper-a · agent message"]);
  // Folded (agent messages hidden, each has a reply): the same words and icon on the one line.
  v.open = new Set();
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.detail.some((d) => d.startsWith("afold#2 folded helper-a · matched by rule rule2"))).toBe(true);
  c = recOf(() => v.render(cx));
  expect(svgs(c)).toContain("tag.svg");
});

test("an open bubble is at least as wide as its \"FROM … · MATCHED BY RULE\" line, up to the bubble's limit", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "human", t: "From helper-a: green", ts: at(2) }, { k: "t", t: "Thanks." }, { k: "d", ms: 500, ts: at(3) },
  ]);
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true };
  v.width = 700;
  v.open = new Set(["0:2"]);
  draw(v, cx);
  const r = v.rows().find((x) => x.kind === "you" && x.turn.n === 2);
  // "From helper-a: green" alone makes a bubble of 160 px, the least an agent's has.
  expect(v.youMd(r).bw).toBeGreaterThanOrEqual(260);
  v.width = 240;
  draw(v, cx);
  const narrow = v.rows().find((x) => x.kind === "you" && x.turn.n === 2);
  expect(v.youMd(narrow).bw).toBeLessThanOrEqual(240);
});

test("the dashed edge: on a matched message's bubble, closed and open, in the bubble's ink at 50% or the muted colour on Plain; none on a sent one", async () => {
  const { bubbleStyle } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await twoKinds();
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true, agentBubbleColor: "amber" };
  const amber = bubbleStyle("amber", theme, true);
  draw(v, cx);
  expect(dashes(recOf(() => v.render(cx)))).toEqual([amber.bar]);
  // Open (drawn twice: once more in the hidden probe that measures it). The sent one open
  // beside the closed matched one adds none.
  v.open = new Set(["0:2", "0:3"]);
  draw(v, cx);
  const open = dashes(recOf(() => v.render(cx)));
  expect(open.length).toBeGreaterThanOrEqual(1);
  expect(new Set(open)).toEqual(new Set([amber.bar]));
  v.open = new Set(["0:3"]);
  draw(v, cx);
  expect(dashes(recOf(() => v.render(cx)))).toEqual([amber.bar]);
  // Plain: the dashed edge takes the solid outline's place, in the muted colour; the sent
  // bubble keeps its solid outline.
  v.prefs = { ...v.prefs, agentBubbleColor: "plain" };
  v.open = new Set();
  draw(v, cx);
  const c = recOf(() => v.render(cx));
  expect(dashes(c)).toEqual([theme.muted]);
  expect(c.filter((e) => e[0] === "border_1").length).toBeGreaterThanOrEqual(2);
  // No rules: no edge anywhere.
  v.applyPrefs("{}");
  v.prefs = { ...v.prefs, agentTurns: true, agentBubbleColor: "amber" };
  draw(v, cx);
  expect(dashes(recOf(() => v.render(cx)))).toEqual([]);
});

test("on a Herdr whose elements have no border_dashed, the matched bubble keeps a solid edge in the same colour and the view still draws", async () => {
  const { bubbleStyle } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await twoKinds();
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true, agentBubbleColor: "amber" };
  lacking.add("border_dashed");
  try {
    draw(v, cx);
    const c = recOf(() => v.render(cx));
    expect(c.some((e) => e[0] === "border_dashed")).toBe(false);
    expect(c.some((e) => e[0] === "border_color" && e[1] === bubbleStyle("amber", theme, true).bar)).toBe(true);
  } finally { lacking.delete("border_dashed"); }
});

test("the rail card has a second line for an agent message, matched or sent: its icon and label; none for the person's own", async () => {
  const { v, cx } = await twoKinds();
  v.applyPrefs(JSON.stringify(SENDERS));
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: true };
  v.width = 700;
  draw(v, cx);
  const entry = (n) => v.railTurns.find((x) => x.turn.n === n);
  const k = (n) => ({ key: `0:${n}`, turns: [entry(n)], live: false, pinned: false });
  expect([1, 2, 3].map((n) => v.railCard(k(n)).who)).toEqual([null, "helper-a · matched by rule", "helper-a · agent message"]);
  expect([1, 2, 3].map((n) => v.railCard(k(n)).icon)).toEqual([null, "tag", "bot"]);
  const drawn = (n) => recOf(() => v.railCardView(theme, k(n)));
  expect(svgs(drawn(2))).toContain("tag.svg");
  expect(strsOf(drawn(2))).toEqual(expect.arrayContaining(["helper-a", "matched by rule"]));
  expect(svgs(drawn(3))).toContain("bot.svg");
  expect(strsOf(drawn(3))).toEqual(expect.arrayContaining(["helper-a", "agent message"]));
  expect(svgs(drawn(1))).not.toContain("bot.svg");
  expect(strsOf(drawn(1))).not.toContain("helper-a");
});

test("a sender rule that is not valid shows a note in the panel and is ignored", async () => {
  const { v, cx } = await scripted(senderEvents());
  v.applyPrefs(JSON.stringify({ senders: [{ pattern: "^(?<sender>(a+)+)!" }, { pattern: "^From (\\w+):" }] }));
  expect(v.prefsNotes).toEqual(["Sender rule 1: nested quantifier, as in (a+)+", "Sender rule 2: pattern has no (?<sender>...) group"]);
  expect(v.settingsLine()).toBe("Link rules · 0 · Sender rules · 2 (2 not working) · Quote key · q");
  expect(v.current().turns.every((t) => !t.agent)).toBe(true);
  // The card's Sender rules page shows each on its rule, with the reason.
  v.settingsOpen = true;
  v.setPage = "senders";
  H.rec = [];
  v.render(cx);
  const kids = rec.filter(([n]) => n === "child").map(([, x]) => x);
  H.rec = null;
  expect(kids).toContain("Not working: nested quantifier, as in (a+)+");
  expect(kids).toContain("Not working: pattern has no (?<sender>...) group");
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
});

test("agentRail: off by default, only the person's turns and the running one have rail ticks; the switch puts agent messages on and writes true, then false", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    // A teammate's message with a reply of its own: folded, so it is in the list.
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good. The release note needs one more line." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "human", t: "Add the line", ts: at(4) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(5) },
    // A teammate's message still running: the running turn.
    { k: "p", o: "peer", t: peer("Checking the docs build"), ts: at(6) },
  ]);
  const railKeys = () => (v.railTurns ?? []).map((x) => x.key);
  // A settings file with no agentRail key: the default, off.
  v.applyPrefs(JSON.stringify({ agentTurns: false }));
  expect(v.prefs.agentRail).toBe(false);
  draw(v, cx);
  // The folded agent message stays in the list with no tick; the running one keeps its tick.
  expect(v.rows().some((r) => r.kind === "afold" && r.turnKey === "0:2")).toBe(true);
  expect(railKeys()).toEqual(["0:1", "0:3", "0:4"]);
  // With agent messages shown whole, they stay off the rail too.
  v.prefs = { ...v.prefs, agentTurns: true };
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:3", "0:4"]);
  v.prefs = { ...v.prefs, agentTurns: false };
  // The panel's switch, next to Agent messages, shown off.
  v.settingsOpen = true;
  H.rec = [];
  v.render(cx);
  const ids = rec.filter(([n]) => n === "id").map(([, x]) => x);
  const kids = rec.filter(([n]) => n === "child").map(([, x]) => x);
  H.rec = null;
  expect(ids.indexOf("th-set-agent-rail")).toBe(ids.indexOf("th-set-agents") + 1);
  expect(kids).toContain("Agent messages on the rail");
  v.settingsOpen = false;
  // The switch's knob sits at the end only while it is on.
  const switchOn = () => {
    v.settingsOpen = true;
    H.rec = [];
    v.render(cx);
    const r = rec;
    H.rec = null;
    v.settingsOpen = false;
    const i = r.findIndex((e) => e[0] === "id" && e[1] === "th-set-agent-rail");
    const j = r.findIndex((e, k) => k > i && e[0] === "id");
    return r.slice(i, j < 0 ? undefined : j).some((e) => e[0] === "justify_end");
  };
  expect(switchOn()).toBe(false);
  // On: the switch writes true, and the folded agent message gets its tick. The writes are
  // what the next read finds, as on disk.
  H.keepSettings = true;
  settingsWrites.length = 0;
  v.action("agentRail", cx);
  expect(v.prefs.agentRail).toBe(true);
  await new Promise((r) => setTimeout(r, 20));
  expect(JSON.parse(settingsWrites.at(-1)).agentRail).toBe(true);
  expect(switchOn()).toBe(true);
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:2", "0:3", "0:4"]);
  // Off again: the switch writes false, not a missing key.
  v.action("agentRail", cx);
  expect(v.prefs.agentRail).toBe(false);
  await new Promise((r) => setTimeout(r, 20));
  expect(JSON.parse(settingsWrites.at(-1)).agentRail).toBe(false);
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:3", "0:4"]);
  // A file that holds true keeps agent messages on the rail; one that holds false, off.
  v.applyPrefs(JSON.stringify({ agentTurns: false, agentRail: true }));
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:2", "0:3", "0:4"]);
  // The setting alone changing rebuilds the rail (it is in the rows' key).
  v.prefs = { ...v.prefs, agentRail: false };
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:3", "0:4"]);
  v.prefs = { ...v.prefs, agentRail: true };
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:2", "0:3", "0:4"]);
  v.applyPrefs(JSON.stringify({ agentTurns: false, agentRail: false }));
  draw(v, cx);
  expect(railKeys()).toEqual(["0:1", "0:3", "0:4"]);
  H.keepSettings = false;
  delete recordFiles[v.prefsPath()];
});

test("agentRail alone changing builds the rows again: it is in the rows' key, so the rail follows with nothing else changed", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "human", t: "Add the line", ts: at(4) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(5) },
  ]);
  const railKeys = () => (v.railTurns ?? []).map((x) => x.key);
  for (const debug of [false, true]) {
    v.debug = debug;
    v.prefs = { ...v.prefs, agentTurns: false, agentRail: false };
    draw(v, cx);
    expect(railKeys()).toEqual(["0:1", "0:3"]);
    // Built and kept: a draw with nothing changed keeps the same key and the same rows.
    const key = v.rowsKey;
    const rows = v.baseRows;
    draw(v, cx);
    expect(v.rowsKey).toBe(key);
    expect(v.baseRows).toBe(rows);
    // Only agentRail changes: a new key, and the rail has the agent message's tick.
    v.prefs = { ...v.prefs, agentRail: true };
    draw(v, cx);
    expect(v.rowsKey).not.toBe(key);
    expect(railKeys()).toEqual(["0:1", "0:2", "0:3"]);
    v.prefs = { ...v.prefs, agentRail: false };
    draw(v, cx);
    expect(v.rowsKey).toBe(key);
    expect(railKeys()).toEqual(["0:1", "0:3"]);
  }
});

test("a settings file from a build before agentRail's new default: the first load turns it off and marks the file (look 4), once; the switch's choice after that is kept", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "human", t: "Add the line", ts: at(4) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(5) },
  ]);
  const path = v.prefsPath();
  const railKeys = () => (v.railTurns ?? []).map((x) => x.key);
  const file = () => JSON.parse(recordFiles[path]);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  // A pane opening: what it reads is the file on disk.
  const load = async () => { v.prefsLoaded = false; v.prefsRaw = undefined; v.readPrefs(cx); await settle(); };
  H.keepSettings = true;
  settingsWrites.length = 0;
  try {
    // What an earlier build saved: agentRail true (its default), its mark 3, a key it kept.
    recordFiles[path] = `${JSON.stringify({ agentTurns: false, agentRail: true, railSide: "left", future: "x", look: 3 }, null, 2)}\n`;
    await load();
    expect(v.prefs.agentRail).toBe(false);
    draw(v, cx);
    expect(railKeys()).toEqual(["0:1", "0:3"]);
    // Written once, off, with the mark; the person's other values and unknown keys kept.
    expect(settingsWrites.length).toBe(1);
    expect(file()).toMatchObject({ agentRail: false, railSide: "left", future: "x", look: 4 });
    // The next load finds the mark: no write, nothing changed.
    await load();
    expect(settingsWrites.length).toBe(1);
    expect(v.prefs.agentRail).toBe(false);
    // Turned on: written true, and a reload keeps it.
    v.action("agentRail", cx);
    await settle();
    expect(file()).toMatchObject({ agentRail: true, look: 4 });
    await load();
    expect(v.prefs.agentRail).toBe(true);
    draw(v, cx);
    expect(railKeys()).toEqual(["0:1", "0:2", "0:3"]);
    // A later save of another setting keeps it on.
    const writes = settingsWrites.length;
    v.action("truncate", cx);
    await settle();
    expect(settingsWrites.length).toBe(writes + 1);
    expect(file()).toMatchObject({ agentRail: true, truncate: true, look: 4 });
    await load();
    expect(v.prefs.agentRail).toBe(true);
    // A file already marked is left alone: read as it holds, not written.
    recordFiles[path] = JSON.stringify({ agentRail: true, look: 4 });
    settingsWrites.length = 0;
    await load();
    expect(v.prefs.agentRail).toBe(true);
    expect(settingsWrites.length).toBe(0);
    // A file with no agentRail key (an earlier build's, or written by hand): off.
    recordFiles[path] = JSON.stringify({ agentTurns: false, look: 3 });
    await load();
    expect(v.prefs.agentRail).toBe(false);
    expect(file()).toMatchObject({ agentRail: false, look: 4 });
    recordFiles[path] = JSON.stringify({ agentTurns: false });
    settingsWrites.length = 0;
    await load();
    expect(v.prefs.agentRail).toBe(false);
    // A file written by hand, with no mark, holding true: kept, and not written.
    recordFiles[path] = JSON.stringify({ agentRail: true });
    await load();
    expect(v.prefs.agentRail).toBe(true);
    expect(settingsWrites.length).toBe(0);
    // No file at all: off, and nothing written.
    delete recordFiles[path];
    await load();
    expect(v.prefs.agentRail).toBe(false);
    expect(settingsWrites.length).toBe(0);
    // A write that does not land (the file still holds the old text when read again) is
    // not tried again on that text, so the pane does not write in a loop.
    H.keepSettings = false;
    recordFiles[path] = JSON.stringify({ agentRail: true, look: 3 });
    await load();
    expect(settingsWrites.length).toBe(1);
    v.readPrefs(cx);
    await settle();
    await load();
    expect(settingsWrites.length).toBe(1);
    expect(v.prefs.agentRail).toBe(false);
  } finally {
    H.keepSettings = false;
    delete recordFiles[path];
  }
});

test("a list where no turn has a tick (a finished session of agent messages only, agentRail off): up and down step one turn at a time", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(0) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(1) },
    { k: "p", o: "peer", t: peer("The docs build is green"), ts: at(2) }, { k: "t", t: "Thanks." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "peer", t: peer("Lint is green"), ts: at(4) }, { k: "t", t: "Noted." }, { k: "d", ms: 800, ts: at(5) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
  expect((v.railTurns ?? []).length).toBe(0);
  // Nothing selected: up goes to the newest turn, not the oldest.
  v.sel = null;
  v.action("prev", cx);
  expect(v.sel).toBe("0:3");
  v.action("prev", cx);
  expect(v.sel).toBe("0:2");
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
  v.action("next", cx);
  expect(v.sel).toBe("0:2");
  v.action("next", cx);
  v.action("next", cx);
  expect(v.sel).toBe("0:3");
  // One of the person's turns after them: it has the only tick, so the keys go to it and stay.
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  for (const e of [{ k: "p", o: "human", t: "Thanks, all", ts: at(6) }, { k: "t", t: "Done." }, { k: "d", ms: 500, ts: at(7) }]) apply(v.current(), e);
  v.rowsKey = null;
  draw(v, cx);
  v.sel = "0:2";
  v.action("next", cx);
  expect(v.sel).toBe("0:4");
  v.action("prev", cx);
  expect(v.sel).toBe("0:4");
});

test("the Pinned view: every pin is a stop for up and down, a pinned agent message included, with agentRail off", async () => {
  // No pins from an earlier test: the pane reads pins.json as it opens.
  delete recordFiles[PINS];
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "human", t: "Add the line", ts: at(4) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(5) },
  ]);
  await until(() => v.pinsRead, "the first read of pins.json");
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: false };
  draw(v, cx);
  try {
    for (const k of ["0:1", "0:2", "0:3"]) { v.sel = k; v.action("pin", cx); }
    expect(v.pinnedList().map((p) => p.key)).toEqual(["0:1", "0:2", "0:3"]);
    // In the list the agent message is passed over.
    v.sel = "0:1";
    v.action("next", cx);
    expect(v.sel).toBe("0:3");
    // In the Pinned view it is a stop, both ways.
    v.setView("pinned");
    draw(v, cx);
    expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3"]);
    v.sel = "0:1";
    v.action("next", cx);
    expect(v.sel).toBe("0:2");
    v.action("next", cx);
    expect(v.sel).toBe("0:3");
    v.action("prev", cx);
    expect(v.sel).toBe("0:2");
  } finally {
    v.setView("all");
    delete recordFiles[PINS];
  }
});

test("up and down with a search on stop at every match, an agent message's too, with Agent messages on the rail off", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Is the cart build green", ts: at(0) }, { k: "t", t: "Yes." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "peer", t: peer("Lint passes"), ts: at(4) }, { k: "t", t: "Noted." }, { k: "d", ms: 800, ts: at(5) },
    { k: "p", o: "peer", t: peer("The docs build is green"), ts: at(6) }, { k: "t", t: "Thanks." }, { k: "d", ms: 800, ts: at(7) },
    { k: "p", o: "human", t: "Add the green badge", ts: at(8) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(9) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: false };
  v.query = "green";
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:4", "0:5"]);
  // Up from the newest match goes one match at a time: the two in agent messages are stops.
  v.sel = "0:5";
  const seen = [];
  for (let i = 0; i < 4; i++) { v.action("prev", cx); seen.push(v.sel); }
  expect(seen).toEqual(["0:4", "0:2", "0:1", "0:1"]);
  // And down, the same way back.
  seen.length = 0;
  for (let i = 0; i < 3; i++) { v.action("next", cx); seen.push(v.sel); }
  expect(seen).toEqual(["0:2", "0:4", "0:5"]);
  // With no search the rail decides again: up from turn 5 passes over the agent messages.
  v.query = "";
  draw(v, cx);
  v.sel = "0:5";
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
});

test("up and down follow the rail: with Agent messages on the rail off they pass over agent messages, on they stop at them; the running one is a stop", async () => {
  const { keyAction } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "peer", t: peer("The docs build is green"), ts: at(4) }, { k: "t", t: "Thanks." }, { k: "d", ms: 800, ts: at(5) },
    { k: "p", o: "peer", t: peer("Lint is green"), ts: at(6) }, { k: "t", t: "Noted." }, { k: "d", ms: 800, ts: at(7) },
    { k: "p", o: "human", t: "Add the line", ts: at(8) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(9) },
    // An agent message still running: the running turn.
    { k: "p", o: "peer", t: peer("Checking the release build"), ts: at(10) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: false };
  draw(v, cx);
  expect(v.turnKeys(v.rows())).toEqual(["0:1", "0:2", "0:3", "0:4", "0:5", "0:6"]);
  expect(v.railTurns.map((x) => x.key)).toEqual(["0:1", "0:5", "0:6"]);
  // j and k are the same actions as down and up.
  expect(["j", "down", "k", "up"].map((k) => keyAction(keyEv(k), false, "q"))).toEqual(["next", "next", "prev", "prev"]);
  // Down from turn 1 passes over the three agent messages and brings turn 5 into view.
  v.sel = "0:1";
  v.action("next", cx);
  expect(v.sel).toBe("0:5");
  expect(v.scrollTo).toEqual({ key: "0:5", how: "center" });
  // Up from turn 5 passes over them back to turn 1.
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
  expect(v.scrollTo).toEqual({ key: "0:1", how: "center" });
  // An agent message selected by a click: down goes to the next tick, up to the one before.
  v.sel = "0:3";
  v.action("next", cx);
  expect(v.sel).toBe("0:5");
  v.sel = "0:3";
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
  // The running agent message keeps its tick, so it is a stop; past it, nothing more.
  v.sel = "0:5";
  v.action("next", cx);
  expect(v.sel).toBe("0:6");
  v.action("next", cx);
  expect(v.sel).toBe("0:6");
  v.sel = "0:1";
  v.action("prev", cx);
  expect(v.sel).toBe("0:1");
  // Nothing selected: up goes to the newest stop.
  v.sel = null;
  v.action("prev", cx);
  expect(v.sel).toBe("0:6");
  // With Agent messages on the rail on, down stops at the first agent message.
  v.prefs = { ...v.prefs, agentRail: true };
  draw(v, cx);
  v.sel = "0:1";
  v.action("next", cx);
  expect(v.sel).toBe("0:2");
  // In the outline every row stays a stop.
  v.prefs = { ...v.prefs, agentRail: false };
  v.setOutline(true);
  draw(v, cx);
  v.sel = "0:1";
  v.action("next", cx);
  expect(v.sel).toBe("0:2");
  v.setOutline(false);
});

test("an agent message with no tick, selected by a click, still takes the keys that act on the selected turn", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Rename the cart helper", ts: at(0) }, { k: "t", t: "Renamed." }, { k: "d", ms: 1000, ts: at(1) },
    { k: "p", o: "peer", t: peer("Tests are green on helper-a"), ts: at(2) }, { k: "t", t: "Good. The release note needs one more line." }, { k: "d", ms: 800, ts: at(3) },
    { k: "p", o: "human", t: "Add the line", ts: at(4) }, { k: "t", t: "Added." }, { k: "d", ms: 600, ts: at(5) },
    // A finished agent message last: no tick, so the last stop is turn 3.
    { k: "p", o: "peer", t: peer("Lint is green"), ts: at(6) }, { k: "t", t: "Noted." }, { k: "d", ms: 500, ts: at(7) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: false };
  draw(v, cx);
  expect(v.railTurns.map((x) => x.key)).toEqual(["0:1", "0:3"]);
  // Down from the last stop goes nowhere: the agent message after it has no tick.
  v.sel = "0:3";
  v.action("next", cx);
  expect(v.sel).toBe("0:3");
  // With nothing selected, up goes to the newest stop, not the newest row.
  v.sel = null;
  v.action("prev", cx);
  expect(v.sel).toBe("0:3");
  v.sel = "0:2";
  // Enter opens it.
  expect(v.action("open", cx)).toBe(true);
  expect(v.open.has("0:2")).toBe(true);
  // c copies its reply, and the selection stays on it.
  expect(v.action("copy", cx)).toBe(true);
  expect(v.sel).toBe("0:2");
});

test("a turn answered together with a later one: its line says so, and its note goes to that reply", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "First question", ts: at(0) },
    { k: "p", o: "human", t: "A second thought", ts: at(1) },
    { k: "t", t: "An answer to both." },
    { k: "d", ms: 2000, ts: at(2) },
  ]);
  const t1 = v.current().turns[0];
  expect(t1.answeredBy).toBe(2);
  // No time of its own: not a bare "Worked".
  expect(v.workText(t1)).toBe("Answered with #2");
  expect(v.workText(v.current().turns[1])).toBe("Worked for 2s");
  // Opened, its note is a link (in the accent colour, with a click).
  v.sel = "0:1";
  v.action("open", cx);
  const note = v.rows().find((r) => r.kind === "noreply" && r.key.includes("0:1"));
  expect(note).toBeTruthy();
  H.rec = [];
  v.partContent(theme, note, false);
  const drawn = rec;
  H.rec = null;
  expect(drawn).toContainEqual(["text_color", theme.accent]);
  expect(v.noReplyText(t1)).toContain("Go to that reply");
  // The link opens the answering turn with the start of its reply at the top.
  v.goToAnswer(t1);
  expect(v.sel).toBe("0:2");
  expect(v.open.has("0:2")).toBe(true);
  expect(v.scrollTo).toMatchObject({ key: "md:0:2:0", how: "land" });
  draw(v, cx);
  expect(v.rows().some((r) => r.key === "md:0:2:0")).toBe(true);
});

test("the info icon is always shown: dim, like the line's label, on every turn, accent with its card open, and no handler", async () => {
  const { v } = await pane(fixture("--extra", "2"));
  const keys = v.turnKeys(v.rows());
  const [a, b] = keys.slice(-2);
  v.sel = b;
  expect(v.infoState(a)).toBe("hover");
  expect(v.infoState(b)).toBe("sel");
  const drawn = (state) => { H.rec = []; v.infoIcon(theme, state); const c = rec; H.rec = null; return c; };
  const other = drawn("hover");
  expect(other.filter((e) => e[0] === "text_color")).toEqual([["text_color", theme.dim]]);
  // The label's colour with no fade (about 3:1; at half strength it was under 2:1).
  expect(other.some((e) => e[0] === "opacity")).toBe(false);
  // No hover style and no handler: neither shows on the owner's machine inside a list row.
  expect(other.some((e) => e[0] === "hover" || /^on_/.test(String(e[0])))).toBe(false);
  const sel = drawn("sel");
  expect(sel.filter((e) => e[0] === "text_color")).toEqual([["text_color", theme.dim]]);
  expect(sel.some((e) => e[0] === "opacity")).toBe(false);
  expect(drawn("on").filter((e) => e[0] === "text_color")).toEqual([["text_color", theme.accent]]);
});

test("no list row registers an event handler: Herdr throws on one inside the item renderer", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  draw(v, cx);
  // Two turns with no reply of their own: one answered together with a later turn, one cut
  // off and answered in a later one. Their notes link to the answer.
  const ks = v.turnKeys(v.rows());
  const s = v.current();
  const [t1, t2] = [v.findTurn(ks[1]), v.findTurn(ks[3])];
  t1.after = []; t1.answeredBy = t1.n + 1; v.unshape(t1);
  t2.after = []; t2.answeredIn = t2.n + 1; t2.errors = ["cut off"]; v.unshape(t2);
  expect(s.turns.includes(t1)).toBe(true);
  v.rowsKey = null;
  // Open every turn, select one, and draw every row the list has.
  for (const k of v.turnKeys(v.rows())) v.open.add(k);
  v.sel = v.turnKeys(v.rows()).at(-2);
  const rows = v.rows();
  H.rec = [];
  v.listItems(theme, rows, v.slotsMemo ?? rows.map(() => 40), { start: 0, end: rows.length }, true, false);
  const drawn = rec;
  H.rec = null;
  const handlers = drawn.filter((e) => /^on_/.test(String(e[0])));
  expect(rows.length).toBeGreaterThan(10);
  expect(rows.filter((r) => r.kind === "noreply").length).toBeGreaterThanOrEqual(2);
  expect(handlers.map((e) => e[0])).toEqual([]);
  // The note's link works through the list's own item click.
  v.click(`nr:${ks[1]}`, cx);
  expect(v.sel).toBe(`${ks[1].split(":")[0]}:${t1.n + 1}`);
  expect(v.scrollTo?.key).toBe(`md:${v.sel}:0`);
  expect(v.scrollTo?.how).toBe("land");
  v.click(`nr:${ks[3]}`, cx);
  expect(v.sel).toBe(`${ks[3].split(":")[0]}:${t2.n + 1}`);
});

test("an agent row's sender label leaves room for the time and #n at 240 px (R6)", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "<hc from=\"a-very-long-terminal-name-for-review\">Report: done</hc>", ts: at(0) },
    { k: "t", t: "Thanks." }, { k: "d", ms: 1000, ts: at(1) },
  ]);
  v.prefs = { ...v.prefs, agentTurns: true };
  const t1 = v.current().turns[0];
  t1.followups = 12; t1.n = 128;
  for (const w of [240, 380]) {
    v.width = w;
    const tw = (await import("../mods/agent-threads/ui.js")).replyWidth(w);
    const room = v.labelRoom(t1, tw);
    // icon 12 + label + " · " + #n + " · " + time + bell + gaps fit inside the meta line
    const used = 12 + room + 3 * 6.6 + 8 * 6.6 + 4 * 7.2 + (13 + 2 * 6.6) + 6 * 5;
    expect(used).toBeLessThanOrEqual(tw);
    draw(v, cx);
  }
});

// ---- round 2 ----------------------------------------------------------------------------

const writes = () => log.filter((x) => x[0] === "run" || x[0] === "clipboard").map((x) => (x[0] === "run" ? `${x[1]}${x[2] ? ` ${JSON.stringify(x[2])}` : ""}` : "clipboard"));

test("q quotes the open reply: the clipboard, then pane.focus, then terminal.paste, and nothing else", async () => {
  const { v, cx } = await quotePane();
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  const reply = v.replyText(v.findTurn(v.sel));
  expect(cx.clip).toBe(`${reply.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n")}\n\n`);
  expect(log.find((x) => x[0] === "hc")).toEqual(["hc", "get", "t4", "--json"]);
  expect(v.lastQuote).toMatchObject({ via: "key", source: "reply", gate: "ok", focusOk: true, pasted: true });
  expect(v.lastQuote.text).toBeUndefined();
  expect(v.toast.text).toMatch(/^Quoted 1 line into t4 · focus is in the terminal$/);
  // A second press within 1 s does nothing; an auto-repeat press never does anything.
  H.log = [];
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(writes()).toEqual([]);
  v.quoteAt = 0;
  v.key(keyEv("q", { is_held: true }), cx);
  await settleCx(cx);
  expect(writes()).toEqual([]);
  // There is no quote command: action() does nothing with it.
  expect(v.action("quote", cx)).toBe(false);
  expect(v.action("agent-threads.quote", cx)).toBe(false);
  // debugQuote works only with props.debug.
  v.quoteAt = 0;
  expect(v.action("debugQuote", cx)).toBe(true);
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  v.debug = false;
  v.quoteAt = 0;
  expect(v.action("debugQuote", cx)).toBe(false);
});

test("the quote is never pasted when focus, the program, the status or the terminal is wrong", async () => {
  const cases = [
    ["focus elsewhere", () => { H.afterFocus = () => { H.focusNow = { terminal: "t9" }; }; }, /^Could not focus t4\. Quote copied\.$/],
    ["blocked", () => { state.terminals[0].status = "blocked"; }, /^Claude is waiting on a prompt in t4\. Quote copied\.$/],
    ["a shell", () => { H.hcOut = JSON.stringify({ foreground: { name: "zsh", argv: ["-zsh"] } }); }, /^t4 is at a shell\. Quote copied\.$/],
    ["another program", () => { H.hcOut = JSON.stringify({ foreground: { name: "vim", argv: ["vim"] } }); }, /^t4 is not running claude\. Quote copied\.$/],
    ["closed", () => { state.terminals = []; }, /^t4 is closed\. Quote copied\.$/],
    ["no pane", () => { state.panes = state.panes.filter((p) => p.terminal !== "t4"); }, /^No terminal for this pane\. Quote copied\.$/],
  ];
  for (const [what, setup, toast] of cases) {
    const { v, cx } = await quotePane();
    setup();
    v.key(keyEv("q"), cx);
    await settleCx(cx);
    cx.flush();
    expect(writes().includes("terminal.paste"), what).toBe(false);
    expect(writes()[0], what).toBe("clipboard"); // the quote is left on the clipboard
    expect(v.toast.text, what).toMatch(toast);
    expect(v.lastQuote.pasted, what).toBe(false);
  }
  // A terminal on another machine gets the same checks, through hc get <machine>/<t>: at a
  // shell there, or waiting on a prompt, the quote is only copied.
  for (const [what, setup, toast] of [
    ["a remote shell", () => { H.hcOut = JSON.stringify({ foreground: { name: "zsh", argv: ["-zsh"] } }); }, /^mac\/t4 is at a shell\. Quote copied\.$/],
    ["remote blocked", () => { state.terminals[0].status = "blocked"; }, /^Claude is waiting on a prompt in mac\/t4\. Quote copied\.$/],
  ]) {
    const { v, cx } = await quotePane();
    v.terminal = "mac/t4";
    state.terminals = [{ address: "mac/t4", status: "idle" }];
    state.panes[0].terminal = "mac/t4";
    setup();
    v.quote(cx, "button");
    await settleCx(cx);
    cx.flush();
    expect(log.find((x) => x[0] === "hc"), what).toEqual(["hc", "get", "mac/t4", "--json"]);
    expect(writes(), what).toEqual(["clipboard"]);
    expect(v.toast.text, what).toMatch(toast);
  }
});

test("a quote goes into an agent on another machine as it does here: checked by hc get, then pasted", async () => {
  const { v, cx } = await quotePane();
  v.terminal = "mac/t4";
  state.terminals = [{ address: "mac/t4", status: "idle" }];
  state.panes[0].terminal = "mac/t4";
  // The quote key, its hint and the Quote icon show for a remote terminal too.
  expect(v.quotable()).toBe(true);
  expect(v.acts(v.findTurn(v.sel)).quote).not.toBe(null);
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(log.find((x) => x[0] === "hc")).toEqual(["hc", "get", "mac/t4", "--json"]);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(v.lastQuote).toMatchObject({ gate: "ok", focusOk: true, pasted: true });
  expect(v.toast.text).toMatch(/^Quoted 1 line into mac\/t4/);
  // Focus that never reaches the remote terminal: copied, never pasted.
  const off = await quotePane();
  off.v.terminal = "mac/t4";
  state.terminals = [{ address: "mac/t4", status: "idle" }];
  state.panes[0].terminal = "mac/t4";
  H.afterFocus = () => { H.focusNow = { terminal: "t4" }; };
  off.v.quote(off.cx, "button");
  await settleCx(off.cx);
  off.cx.flush();
  expect(writes().includes("terminal.paste")).toBe(false);
  expect(off.v.toast.text).toBe("Could not focus mac/t4. Quote copied.");
});

test("busy: the paste still goes in, Claude queues it, and the toast says so for 3 s", async () => {
  const { v, cx } = await quotePane();
  state.terminals[0].status = "working";
  v.quote(cx, "button");
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(v.toast.text).toMatch(/^Quoted into t4 · Claude will queue it/);
  expect(cx.timers.some((x) => x.ms === 3000)).toBe(true);
  // Focus that lands a tick later: the paste waits for it.
  const late = await quotePane();
  let n = 0;
  H.afterFocus = () => { H.focusNow = null; };
  const realFocus = () => { n++; if (n === 2) H.focusNow = { terminal: "t4" }; };
  late.v.quote(late.cx, "button");
  await settleCx(late.cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}']);
  realFocus(); late.cx.flush(200, 1); realFocus(); late.cx.flush(200, 1);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(late.v.lastQuote.tries).toBeGreaterThan(0);
});

test("on Herdr 0.1.16 q in Select view quotes the editor's highlight with no ⌘C, and says so when nothing is highlighted", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  v.toggleSelect(key, cx);
  const st = v.selEditor.st;
  // 0.1.16's EditorState tells its highlight, in UTF-16 offsets into the text it was given.
  let range = { start: 0, end: 0 };
  st.selected_range = () => range;
  expect(v.selectHint()).toBe("Select text, then q quotes it · s or Esc returns");
  const text = v.selEditor.text;
  const part = text.split(/\s+/).slice(1, 4).join(" ");
  const at = text.indexOf(part);
  range = { start: at + part.length, end: at }; // dragged right to left
  cx.clip = "rm -rf / from some other window";
  H.log = [];
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(cx.clip).toBe(`> ${part}\n\n`);
  expect(v.lastQuote).toMatchObject({ source: "selection", how: "editor", selectView: true, pasted: true });
  // Nothing highlighted, and nothing from the reply on the clipboard: nothing is pasted.
  range = { start: 5, end: 5 };
  cx.clip = "";
  H.log = [];
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(writes()).toEqual([]);
  expect(v.toast.text).toBe("Nothing highlighted: select text, then q");
  // An editor that throws falls back to the clipboard as before.
  st.selected_range = () => { throw new Error("released"); };
  cx.clip = part;
  H.log = [];
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ how: "clipboard", pasted: true });
  v.width = 240;
  st.selected_range = () => range;
  expect(v.selectHint()).toBe("q quotes the highlight · s returns");
});

test("q quotes what ⌘C copied from another turn on screen, from that turn, and names it; text from outside the pane is still refused", async () => {
  const { v, cx } = await quotePane();
  const [k1, k2] = v.turnKeys(v.rows());
  expect(v.sel).toBe(k1);
  const t2 = v.findTurn(k2);
  // Words from the next turn's reply (a closed row shows its start), not in the open one.
  const part = "no test changes";
  expect(v.replyText(t2)).toContain(part);
  expect(v.replyText(v.findTurn(k1))).not.toContain(part);
  const quoteNow = async () => {
    H.log = [];
    v.quoteAt = 0;
    v.key(keyEv("q"), cx);
    cx.flush();
    await settleCx(cx);
  };
  // A press and drag in the list, then ⌘C: the clipboard changed since the press.
  const copy = (text) => { cx.clip = "older text"; v.notePress(cx); cx.clip = text; };
  // Select view on the open turn, Herdr 0.1.16: its editor has nothing highlighted.
  v.toggleSelect(k1, cx);
  v.selEditor.st.selected_range = () => ({ start: 0, end: 0 });
  drawRange(v, 0); // both turns on screen
  copy(part);
  await quoteNow();
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(cx.clip).toBe(`> ${part}\n\n`);
  expect(v.lastQuote).toMatchObject({ source: "selection", selectView: true, fromTurn: t2.n, pasted: true });
  expect(v.toast.text).toMatch(new RegExp(`^Quoted the selection from #${t2.n} into t4`));
  // The other turn's message too.
  copy("Bump Playwright");
  await quoteNow();
  expect(cx.clip).toBe("> Bump Playwright\n\n");
  expect(v.lastQuote).toMatchObject({ fromTurn: t2.n, pasted: true });
  // Text from outside the pane: nothing is pasted, as before.
  copy("rm -rf / from some other window");
  await quoteNow();
  expect(writes()).toEqual([]);
  expect(v.toast.text).toBe("Nothing highlighted: select text, then q");
  // A turn that is not on screen is not a source.
  v.viewRange = [0, v.rowIndex(k2)];
  copy(part);
  await quoteNow();
  expect(writes()).toEqual([]);
  expect(v.toast.text).toBe("Nothing highlighted: select text, then q");
  // Out of Select view: the open turn is still selected, the copy came from the closed one.
  // ⌘ released says q quotes it and selects that turn; q quotes it, not the open reply.
  v.endSelect();
  drawRange(v, 0);
  copy(part);
  v.toast = null;
  v.cmdUp({ modifiers: { platform: false } }, cx);
  cx.flush();
  expect(v.toast?.text).toBe("Copied 3 words · q quotes them");
  expect(v.sel).toBe(k2);
  v.sel = k1; // the ⌘ release can be missed: q finds the turn itself
  await quoteNow();
  expect(cx.clip).toBe(`> ${part}\n\n`);
  expect(v.lastQuote).toMatchObject({ source: "selection", selectView: false, fromTurn: t2.n, pasted: true });
  expect(v.toast.text).toMatch(new RegExp(`^Quoted the selection from #${t2.n} into t4`));
  // Copied from the selected turn itself: the toast names no turn.
  v.sel = k2;
  copy(part);
  await quoteNow();
  expect(v.lastQuote).toMatchObject({ fromTurn: null, pasted: true });
  expect(v.toast.text).toMatch(/^Quoted the selection into t4/);
});

test("in Select view q quotes what ⌘C copied from the reply, and never the whole reply", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  v.toggleSelect(key, cx);
  expect(v.selecting).toBe(key);
  const reply = v.replyText(v.findTurn(key));
  const part = reply.split(/\s+/).slice(1, 4).join(" ");
  // ⌘C in the editor (its own binding copies the highlight): the panel sees the key, and
  // once the clipboard holds text from this reply, says q quotes it.
  cx.clip = part;
  v.key({ key: "c", keystroke: "cmd-c", modifiers: { platform: true } }, cx);
  cx.flush();
  expect(v.toast.text).toBe("Copied 3 words · q quotes them");
  expect(v.selectCopy).toMatchObject({ ok: true, chars: part.length });
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(cx.clip).toBe(`> ${part}\n\n`);
  expect(v.lastQuote).toMatchObject({ source: "selection", selectView: true, pasted: true });
  expect(v.toast.text).toMatch(/^Quoted the selection into t4/);
  // Highlighted but not copied: the clipboard holds outside text. q pastes nothing, neither
  // that text nor the whole reply, and says how.
  for (const [clip, why] of [["rm -rf / from some other window", "notInReply"], ["", "empty"]]) {
    H.log = [];
    v.quoteAt = 0;
    cx.clip = clip;
    v.key(keyEv("q"), cx);
    cx.flush();
    await settleCx(cx);
    expect(v.lastQuote).toMatchObject({ source: "selection", gate: "nohighlight", why, pasted: false });
    expect(v.toast.text).toBe("Couldn't read the highlight, press ⌘C then q");
    expect(writes()).toEqual([]);
    expect(cx.clip).toBe(clip);
  }
  // ⌘C of outside text says nothing.
  v.toast = null;
  cx.clip = "elsewhere";
  v.key({ key: "c", keystroke: "cmd-c", modifiers: { platform: true } }, cx);
  cx.flush();
  expect(v.toast).toBe(null);
  expect(v.selectCopy.ok).toBe(false);
  // Out of Select view, q quotes the whole reply as before.
  v.endSelect();
  H.log = [];
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "reply", selectView: false, pasted: true });
  v.toggleSelect(key, cx);
  // The footer and the hint say how.
  expect(v.footerHints()).toEqual([["drag", "select"], ["⌘C", "copy"], ["q", "quote"], ["Esc", "back"]]);
  expect(v.selectHint()).toBe("Select text, ⌘C, then q quotes it · s or Esc returns");
  expect(v.rowDetail(v.rows().find((r) => r.kind === "seltext"))).toContain("border:accent");
  v.width = 240;
  expect(v.footerHints()).toEqual([["⌘C", "copy"], ["q", "quote"], ["Esc", "back"]]);
  expect(v.selectHint()).toBe("⌘C, then q quotes it · s returns");
});

test("the footer is one row of the most-used keys with q quote for a local terminal, and ? keybindings last", async () => {
  const { v, cx } = await quotePane();
  const hints = () => v.footerHints().map(([k, l]) => `${k} ${l}`);
  v.width = 573; // the width a Chat opens at
  // → work comes before o outline, which gives way first.
  expect(hints()).toEqual(["↑↓ move", "↵ open", "c copy", "q quote", "/ filter", "p pin", "→ work", "? keybindings"]);
  v.width = 380;
  expect(hints()).toEqual(["↑↓ move", "↵ open", "c copy", "q quote", "? keybindings"]);
  v.toggle(v.sel, cx);
  expect(hints()).not.toContain("s select");
  // What does not fit gives way from the right; ? keybindings stays.
  for (const [w, left] of [[360, ["↑↓ move", "↵ open", "c copy"]], [300, ["↑↓ move", "↵ open"]], [240, ["↑↓ move"]]]) {
    v.width = w;
    expect(hints()).toEqual([...left, "? keybindings"]);
  }
  // quoteKey from the settings file.
  v.width = 380;
  v.applyPrefs('{"quoteKey": "y"}');
  expect(v.quoteKey).toBe("y");
  expect(hints()).toContain("y quote");
  expect(v.settingsLine()).toBe("Link rules · 0 · Quote key · y");
  v.applyPrefs('{"quoteKey": "jj"}');
  expect(v.quoteKey).toBe("q");
  expect(v.prefsNotes[0]).toContain('quoteKey "jj"');
  v.key(keyEv("y"), cx); // y is no longer the quote key
  await settleCx(cx);
  expect(writes()).toEqual([]);
  // The Select-view hint names the key in use.
  v.applyPrefs('{"quoteKey": "y"}');
  v.toggleSelect(v.sel, cx);
  expect(v.selectHint()).toBe("Select text, ⌘C, then y quotes it · s or Esc returns");
});

test("before Herdr 0.1.13 the first click on a formatted reply says how to select, once", async () => {
  const was = herdrVersion;
  H.herdrVersion = "0.1.12";
  try {
    const { v, cx } = await quotePane();
    v.replySelectable();
    H.herdrVersion = "0.1.13";
    const md = v.rows().find((r) => r.kind === "md");
    v.click(md.key, cx);
    expect(v.toast.text).toBe("Press s to select text in this reply");
    v.toast = null;
    v.click(md.key, cx);
    expect(v.toast).toBe(null);
  } finally { H.herdrVersion = was; }
});

test("the formatted reply is selectable from Herdr 0.1.13, and a click there says nothing", async () => {
  const selectable = (v) => {
    views.length = 0;
    const md = v.rows().find((r) => r.kind === "md");
    v.item(theme, md, true, 100);
    return views.flatMap((x) => x.calls).find((c) => c[0] === "selectable")?.[1];
  };
  const { v, cx } = await quotePane();
  expect(selectable(v)).toBe(true);
  v.click(v.rows().find((r) => r.kind === "md").key, cx);
  expect(v.toast).toBe(null);
  const was = herdrVersion;
  H.herdrVersion = "0.1.12";
  try {
    const old = await quotePane();
    old.v.replySelectable();
    H.herdrVersion = "0.1.13";
    expect(selectable(old.v)).toBe(false);
  } finally { H.herdrVersion = was; }
});

test("after ⌘C on the formatted reply q quotes what it copied, as long as the clipboard holds it", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  const reply = v.replyText(v.findTurn(key));
  // A part of the reply, the way Herdr copies it: no Markdown markers.
  const part = reply.replace(/[*_`#>]/g, "").split(/\s+/).filter(Boolean).slice(1, 4).join(" ");
  const quoteNow = async () => {
    H.log = [];
    v.quoteAt = 0;
    v.key(keyEv("q"), cx);
    cx.flush();
    await settleCx(cx);
  };
  // A press and drag in the list, ⌘C (the panel does not see it), then ⌘ released.
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = part;
  v.cmdUp({ modifiers: { platform: false } }, cx);
  cx.flush();
  expect(v.toast.text).toBe("Copied 3 words · q quotes them");
  // Only once for the same text, and not while ⌘ is still down.
  v.toast = null;
  v.cmdUp({ modifiers: { platform: false } }, cx);
  v.cmdUp({ modifiers: { platform: true } }, cx);
  cx.flush();
  expect(v.toast).toBe(null);
  await quoteNow();
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(cx.clip).toBe(`> ${part}\n\n`);
  expect(v.lastQuote).toMatchObject({ source: "selection", selectView: false, pasted: true });
  // The clipboard now holds the quote, so the next q quotes the whole reply.
  await quoteNow();
  expect(v.lastQuote).toMatchObject({ source: "reply", pasted: true });
  // Text from elsewhere says nothing, and q still quotes the whole reply.
  v.toast = null;
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = "rm -rf / from some other window";
  v.cmdUp({ modifiers: {} }, cx);
  cx.flush();
  expect(v.toast).toBe(null);
  await quoteNow();
  expect(v.lastQuote).toMatchObject({ source: "reply", pasted: true });
  // Reply text that was already on the clipboard at the press is not a new copy.
  cx.clip = part;
  v.notePress(cx);
  await quoteNow();
  expect(v.lastQuote).toMatchObject({ source: "reply", pasted: true });
  // No press yet in this pane: the whole reply.
  const fresh = await quotePane();
  fresh.cx.clip = part;
  fresh.v.quoteAt = 0;
  fresh.v.key(keyEv("q"), fresh.cx);
  fresh.cx.flush();
  await settleCx(fresh.cx);
  expect(fresh.v.lastQuote).toMatchObject({ source: "reply" });
});

test("the Quote button's own press does not hide what ⌘C copied, and Copy reply ends it", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  const part = v.replyText(v.findTurn(key)).replace(/[*_`#>]/g, "").split(/\s+/).filter(Boolean).slice(1, 4).join(" ");
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = part;
  v.notePress(cx); // the press on the Quote button
  v.mouseX = v.pressX = v.acts(v.findTurn(key)).quote[0] + 4;
  v.bodyW = v.width;
  v.quoteAt = 0;
  v.click(`cp:${key}`, cx);
  cx.flush();
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "selection", pasted: true });
  cx.clip = "older text";
  v.notePress(cx);
  v.copyReply(key, cx);
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  cx.flush();
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "reply" });
});

// The owner's go, 17 Nov: highlight by drag in any turn, open or closed. A press and drag
// selects; only a click that does not move opens the turn.
test("a closed turn's message and reply start select by drag, a click that does not move opens it, and q quotes what ⌘C copied from either", async () => {
  const { v, cx } = await quotePane();
  v.prefs = { ...v.prefs, bubbleColor: "plain" }; // Markdown in the message: the plain look
  const keys = v.turnKeys(v.rows());
  const k = keys.find((x) => !v.open.has(x));
  expect(k).toBeTruthy();
  const turn = v.findTurn(k);
  v.toggle(keys.find((x) => v.open.has(x)), cx);
  v.sel = k;
  draw(v, cx);
  const row = v.rows().find((r) => r.key === k);
  expect(row.kind).toBe("turn");
  // Drawn: the message and the reply start are selectable text views.
  const v0 = views.length;
  v.rowItem(theme, row, false);
  const drawn = views.slice(v0);
  const sel = (x) => x.calls.some(([n, on]) => n === "selectable" && on === true);
  const msg = drawn.filter((x) => x.id.startsWith("th-sp-"));
  const rep = drawn.filter((x) => x.id.startsWith("th-cmd-cmd:") || x.id.startsWith("th-sr-"));
  expect(msg.length).toBeGreaterThan(0);
  expect(rep.length).toBeGreaterThan(0);
  expect([...msg, ...rep].every(sel)).toBe(true);
  // A drag selects: the turn is selected and stays closed. A double press too.
  v.sel = keys.find((x) => x !== k);
  v.pressMoved = 40; v.pressCount = 1;
  v.click(k, cx);
  expect([v.sel, v.open.has(k)]).toEqual([k, false]);
  v.pressMoved = 0; v.pressCount = 2;
  v.click(k, cx);
  expect(v.open.has(k)).toBe(false);
  // ⌘C copied part of its message: q quotes that.
  const words = (t) => t.replace(/[*_`#>]/g, "").split(/\s+/).filter(Boolean).slice(1, 4).join(" ");
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = words(turn.prompt);
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "selection", pasted: true });
  // Part of its reply: that.
  cx.clip = "older text";
  v.notePress(cx);
  cx.clip = words(v.replyText(turn));
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "selection", pasted: true });
  // A highlight with nothing copied: a mod cannot read it (Herdr issue 1110), so q quotes the
  // whole reply.
  v.notePress(cx);
  v.quoteAt = 0;
  v.key(keyEv("q"), cx);
  await settleCx(cx);
  expect(v.lastQuote).toMatchObject({ source: "reply", pasted: true });
  // A click that does not move opens it, once the wait for a second press is over.
  v.pressMoved = 0; v.pressCount = 1;
  v.click(k, cx);
  afterPress(cx);
  expect(v.open.has(k)).toBe(true);
  // TextView draws only in the theme's text colour, so a line in any other colour (a quote, an
  // agent's message, a stop's reason) stays a plain line, in its own colour.
  const v2 = views.length;
  v.selLines(theme, theme.background, "th-sp-x", ["muted"], theme.muted, 14, 22);
  v.selLines(theme, theme.background, "th-sp-y", ["ink"], theme.foreground, 14, 22);
  expect(views.slice(v2).map((x) => x.id)).toEqual(["th-sp-y"]);
  // While a search marks its hits, the lines are plain, so the marks still show.
  v.query = turn.prompt.split(/\s+/)[0];
  const v1 = views.length;
  v.rowItem(theme, { ...row, shape: v.shape(turn) }, false);
  expect(views.slice(v1).some((x) => x.id.startsWith("th-sp-"))).toBe(false);
  v.query = "";
});

// Issue 108: a long path in a coloured bubble broke in the middle of a word ("median-of-thr",
// "ee.js"). A closed turn's message breaks a token longer than its line after a "/" or "-",
// in a blue bubble (plain lines) and a plain one (the selectable text) alike.
test("a closed turn's long path breaks after a slash or a hyphen, in a blue bubble and a plain one alike", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-wrap-"));
  const file = join(dir, "f.jsonl");
  const path = "src/cart/rounding/order-total/receipt-sum/line-tax/per-item/helpers/median-of-three.js";
  const hy = "pre-merge-check-for-the-nightly-rounding-and-receipt-totals-run";
  const prompt = `Why does ${path} round down, and does ${hy} see it?`;
  const line = (o, n) => JSON.stringify({ isSidechain: false, timestamp: `2026-11-01T09:00:0${n}.000Z`, uuid: `u${n}`, ...o });
  writeFileSync(file, `${[
    line({ type: "user", origin: { kind: "human" }, message: { role: "user", content: prompt } }, 1),
    line({ type: "assistant", message: { id: "m1", model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "It rounds each line first." }], stop_reason: "end_turn" } }, 2),
  ].join("\n")}\n`);
  const { v, cx } = await pane(file);
  v.width = 460;
  v.prefs = { ...v.prefs, truncate: false };
  const row = () => v.rows().find((r) => r.kind === "turn");
  const strings = () => { H.rec = []; v.rowItem(theme, row(), false); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  // Joined back with the spaces the wrap took out (none after a break inside a token), the
  // lines are the message: nothing lost or added.
  const whole = (ls) => ls.reduce((s, l, i) => s + (i && !/[/-]$/.test(ls[i - 1]) ? " " : "") + l, "");
  const check = (ls) => {
    expect(whole(ls)).toBe(prompt);
    const inToken = ls.slice(0, -1).filter((l, i) => !prompt.includes(`${l} ${ls[i + 1]}`));
    expect(inToken.length).toBeGreaterThan(1);
    for (const l of inToken) expect(l).toMatch(/[/-]$/);
    expect(ls.join("\n")).not.toContain("median-of-thr\n");
  };
  v.action("bubbleColor:blue", cx);
  draw(v, cx);
  const blue = v.shape(row().turn).prompt;
  check(blue);
  // Blue: each line drawn as its own plain line, as shaped.
  const drawn = strings();
  for (const l of blue) expect(drawn).toContain(l);
  // Plain: the same lines in the selectable text.
  v.action("bubbleColor:plain", cx);
  draw(v, cx);
  const plain = v.shape(row().turn).prompt;
  expect(plain).toEqual(blue);
  const v0 = views.length;
  v.rowItem(theme, row(), false);
  const sp = views.slice(v0).find((x) => x.id.startsWith("th-sp-"));
  expect(sp).toBeTruthy();
  for (const l of plain) expect(sp.html).toContain(l);
});

test("the command name is quiet: no fill, muted, foreground when bare, tinted on a hit", async () => {
  const { v } = await quotePane();
  H.rec = [];
  v.chip(theme, theme.background, "/review-pr", 120);
  expect(rec.some(([n]) => n === "bg")).toBe(false);
  expect(rec.filter(([n]) => n === "text_color").map(([, c]) => c)).toEqual([theme.muted]);
  expect(rec.find(([n]) => n === "text_size")[1]).toBe(12.5);
  H.rec = [];
  v.chip(theme, theme.background, "/x", 120, true);
  expect(rec.filter(([n]) => n === "text_color").map(([, c]) => c)).toEqual([theme.foreground]);
  v.query = "review";
  H.rec = [];
  v.chip(theme, theme.background, "/review-pr", 120);
  expect(rec.some(([n, c]) => n === "bg" && c === "#d7a00052")).toBe(true);
  v.query = "";
  H.rec = null;
  // A theme where muted reads under 4.5:1 on the selected row: foreground there only.
  const low = { ...theme, selected: theme.muted };
  expect(v.cmdColor(low, true)).toBe(theme.foreground);
  expect(v.cmdColor(low)).toBe(theme.muted);
});

test("long messages show in full by default: no Show more anywhere, and Shorten long messages brings the cuts back", async () => {
  const { v, cx } = await pane(fixture());
  v.width = 380;
  expect(v.prefs.truncate).toBe(false);
  const long = v.current().turns.find((x) => v.replyText(x).length > 400 && x.done);
  expect(long).toBeTruthy();
  long.prompt = "Please look at this. ".repeat(60);
  v.unshape(long);
  draw(v, cx);
  const strings = (fn) => { H.rec = []; fn(); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  const row = () => v.rows().find((r) => r.turn === long && r.kind === "turn");
  // Off: the whole reply as Markdown and the whole prompt, and no Show more.
  let sh = v.shape(long);
  expect(sh.rMore).toBe(false);
  expect(sh.pMore).toBe(false);
  expect(sh.md.length).toBeGreaterThanOrEqual(v.replyText(long).length - 10);
  expect(strings(() => v.rowItem(theme, row(), false))).not.toContain("Show more");
  // The card: the switch, with no hint that repeats it, and no line steppers while it is off.
  v.action("settings", cx);
  let panel = strings(() => v.render(cx));
  expect(panel).toContain("Shorten long messages");
  expect(panel).not.toContain("Every message and reply shows in full.");
  expect(panel).not.toContain("Reply lines");
  // On: the row is cut to its line limits with Show more, and the steppers show.
  v.action("truncate", cx);
  expect(v.prefs.truncate).toBe(true);
  panel = strings(() => v.render(cx));
  expect(panel).toContain("Reply lines");
  v.settingsOpen = false;
  draw(v, cx);
  sh = v.shape(long);
  expect(sh.rMore || sh.pMore).toBe(true);
  expect(strings(() => v.rowItem(theme, row(), false))).toContain("Show more");
  // Reset to defaults turns it off again.
  v.action("resetSettings", cx);
  expect(v.prefs.truncate).toBe(false);
});

test("prompt quotes: rows draw a bar line within the budget, the card draws Markdown", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--quotes"));
  // Markdown in the message: the plain look. Rows cut to their line limits (Shorten long messages).
  v.prefs = { ...v.prefs, bubbleColor: "plain", agentBubbleColor: "plain", truncate: true };
  v.width = 380;
  draw(v, cx);
  const snap = () => state.shared["threads.debug"].t4;
  const turn = (n) => snap().detail.find((d) => d.startsWith(`turn#${n} `));
  // "> two lines\n\ncomment": one quote line, then the comment's lines.
  expect(turn(3)).toMatch(/^turn#3 p[23]\/r\d q1 h\d+ /);
  expect(turn(3)).toContain("▎The retry path");
  expect(turn(1)).toMatch(/^turn#1 p\d\/r\d q\d qonly /);
  expect(turn(2)).toMatch(/^turn#2 p\d\/r\d h/);
  expect(turn(8)).toMatch(/^turn#8 p\d\/r\d h/); // the fence's ">" lines are code
  // Heights match the units.
  const { rowShape } = await import("../mods/agent-threads/ui.js");
  const t3 = v.current().turns[2];
  expect(v.shape(t3).height).toBe(rowShape({ prompt: t3.prompt.slice(0, 1200), reply: v.shape(t3).reply.join(" "), width: 380, promptLines: v.prefs.promptLines, replyLines: v.prefs.replyLines }).height);
  // With Prompt lines 1 a quote and a comment show the comment only.
  v.prefs = { ...v.prefs, promptLines: 1 };
  draw(v, cx);
  expect(turn(3)).toMatch(/^turn#3 p1\/r\d h/);
  expect(turn(3)).toContain("Cap the retries");
  v.prefs = { ...v.prefs, promptLines: 2 };
  // The open card: TextView Markdown with a blockquote, then the comment.
  mdSources.length = 0;
  v.open = new Set(["0:3"]);
  draw(v, cx);
  // Collapsed, each quote run shows 2 wrapped lines (the first line wraps at 380 px).
  expect(mdSources.find(([id]) => id === "th-you-you:0:3")[1]).toBe("> The retry path still logs a warning when the queue is empty\\. …\n\nCap the retries at five\\, and log once\\.");
  mdSources.length = 0;
  v.full = new Set(["0:3"]);
  draw(v, cx);
  v.full.clear();
  const you = mdSources.find(([id]) => id === "th-you-you:0:3");
  expect(you[1]).toBe("> The retry path still logs a warning when the queue is empty\\.\\\n> It also retries forever\\.\n\nCap the retries at five\\, and log once\\.");
  expect(snap().detail.find((d) => d.startsWith("you#3"))).toMatch(/^you#3 USER md q1 code0 links0 h\d+/);
  // The 40-line quote is clipped to 2 lines with Show all.
  v.open = new Set(["0:9"]);
  draw(v, cx);
  expect(snap().detail.find((d) => d.startsWith("you#9"))).toMatch(/q1 code0 links0 \+\d+ h/);
  // With a filter that matches the prompt, the matches are marked (no TextView for it).
  mdSources.length = 0;
  v.query = "retry";
  v.open = new Set(["0:3"]);
  draw(v, cx);
  expect(mdSources.some(([id]) => id === "th-you-you:0:3")).toBe(false);
  expect(snap().detail.find((d) => d.startsWith("you#3"))).toMatch(/^you#3 USER hl q1/);
  v.query = "";
  // R5: Show all shows a long pasted prompt to its end, and past 200,000 characters says
  // how much it leaves out.
  const t3b = v.current().turns[2];
  const keep = t3b.prompt;
  t3b.prompt = `${"Long pasted log line with words. ".repeat(1500)}TAIL-END`;
  expect(t3b.prompt.length).toBeGreaterThan(32000);
  v.open = new Set(["0:3"]);
  v.full = new Set(["0:3"]);
  mdSources.length = 0;
  draw(v, cx);
  // Longer than Herdr draws in one Markdown view: stacked blocks, each within MD_MAX.
  const youParts = () => mdSources.filter(([id]) => id === "th-you-you:0:3" || id.startsWith("th-you-you:0:3-")).map(([, m]) => m);
  expect(youParts().length).toBeGreaterThan(1);
  expect(youParts().every((m) => Buffer.byteLength(m) <= MD_MAX)).toBe(true);
  let src = youParts().join("\n\n");
  expect(src).toContain("TAIL\\-END");
  expect(src).not.toContain("more characters not shown");
  t3b.prompt = `${"word ".repeat(50000)}end`;
  mdSources.length = 0;
  draw(v, cx);
  src = youParts().join("\n\n");
  expect(src).toMatch(/\*… 50,003 more characters not shown\*$/);
  t3b.prompt = keep;
  v.full.clear();
});

test("pasted output: closed rows keep line breaks, hide the wrapper, draw mono paste rows", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--paste"));
  v.width = 380;
  draw(v, cx);
  const snap = () => state.shared["threads.debug"].t4;
  const turn = (n) => snap().detail.find((d) => d.startsWith(`turn#${n} `));
  const rowsText = () => snap().detail.filter((d) => /^turn#\d /.test(d)).join("\n");
  const strings = (fn) => { H.rec = []; fn(); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  // The issue's example: the label row, then the table's own lines, no wrapper anywhere.
  const d1 = turn(1);
  expect(d1).toMatch(/^turn#1 p10\/r\d h\d+ /);
  expect(d1).toContain("Pasted · 7 lines");
  expect(d1).toContain("│ job      │ runs   │ p95   │");
  expect(rowsText()).not.toContain("pasted_content");
  // A plain multi-line message keeps its line breaks and its blank row.
  expect(turn(3)).toContain("First point. ⏎ Second point. ⏎  ⏎ Third point after a blank line.");
  // ">" inside a paste stays a body row, not a quote.
  expect(turn(2)).toContain("> npm test");
  expect(turn(2)).not.toContain("▎");
  // Heights match a fresh rowShape for the pasted turn and the plain multi-line one.
  const { rowShape } = await import("../mods/agent-threads/ui.js");
  for (const t of [v.current().turns[0], v.current().turns[2]]) {
    expect(v.shape(t).height).toBe(rowShape({ prompt: t.prompt, reply: v.shape(t).reply.join(" "), width: 380, promptLines: 100000, replyLines: 100000 }).height);
    expect(v.shape(t).p).toBe(v.shape(t).prompt.length);
  }
  // The quiet label row is a fixed 12.5 px: it does not follow the reading size, as the
  // open turn's label and docs/reference.md say.
  H.rec = [];
  v.promptBlock(theme, theme.background, v.current().turns[0], { kinds: ["pl", "p"], prompt: ["Pasted · 7 lines", "body"], p: 2 });
  const pasteSizes = rec.filter((e) => e[0] === "text_size").map((e) => e[1]);
  H.rec = null;
  expect(pasteSizes).toEqual([12.5, 12.5]);
  // Shorten long messages on: label and paste rows count against Prompt lines, cut, with
  // Show more under the bubble.
  v.prefs = { ...v.prefs, truncate: true, promptLines: 4 };
  draw(v, cx);
  const t1 = v.current().turns[0];
  expect(turn(1)).toMatch(/^turn#1 p4\/r\d /);
  expect(v.shape(t1).pMore).toBe(true);
  const row = () => v.rows().find((r) => r.turn === t1 && r.kind === "turn");
  expect(strings(() => v.rowItem(theme, row(), false))).toContain("Show more");
  v.prefs = { ...v.prefs, truncate: false };
  draw(v, cx);
  // The plain look draws the open card's prompt as Markdown: one fenced block, wrapper gone.
  v.prefs = { ...v.prefs, bubbleColor: "plain", agentBubbleColor: "plain" };
  mdSources.length = 0;
  v.open = new Set(["0:1"]);
  draw(v, cx);
  const you = mdSources.find(([id]) => id === "th-you-you:0:1");
  expect(you[1]).toContain("```\nJobs over the last hour:");
  expect(you[1]).not.toContain("pasted_content");
  expect(snap().detail.find((d) => d.startsWith("you#1"))).toMatch(/^you#1 USER md q0 code1 links0 h\d+/);
  v.open.clear();
  // Turn 2's paste holds ">" body lines: code inside the fence, never a quote.
  v.open = new Set(["0:2"]);
  draw(v, cx);
  const you2 = mdSources.find(([id]) => id === "th-you-you:0:2");
  expect(you2[1]).toContain("```\n> npm test\n> jest --ci\n```");
  expect(snap().detail.find((d) => d.startsWith("you#2"))).toMatch(/^you#2 USER md q0 code1 links0 h\d+/);
  v.open.clear();
  // The default coloured bubble draws the paste as a mono block under the quiet label,
  // with no Markdown view and no wrapper text.
  v.prefs = { ...v.prefs, bubbleColor: "blue", agentBubbleColor: "amber" };
  mdSources.length = 0;
  v.open = new Set(["0:1"]);
  const kids = strings(() => draw(v, cx));
  expect(mdSources.some(([id]) => id === "th-you-you:0:1")).toBe(false);
  expect(kids).toContain("Pasted · 7 lines");
  expect(kids.join(" ")).not.toContain("pasted_content");
  v.open.clear();
});

test("link rules in a coloured bubble: the open turn lists the prompt's links under the bubble (issue 116)", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--links"));
  v.width = 380;
  v.applyPrefs(JSON.stringify({ links: [
    { name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://linear.app/acme/issue/ACME-$1" },
    { name: "PR", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1" },
  ] }));
  expect(v.prefs.bubbleColor).toBe("blue");
  v.remote = { key: "t4|null", repo: "acme/widgets", owner: "acme", why: "test" };
  v.open = new Set(["0:1"]);
  mdSources.length = 0;
  draw(v, cx);
  const you = v.rows().find((r) => r.kind === "you");
  const y = v.youMd(you);
  // The bubble is plain text in its own ink, so the links go on a line of their own under it,
  // drawn as Markdown, each once.
  expect(y.plain).toBe(true);
  expect(y.linkMd).toContain("[ACME\\-123](https://linear.app/acme/issue/ACME-123)");
  expect(y.linkMd).toContain("(https://github.com/acme/widgets/pull/");
  expect(new Set(y.linkMd.match(/\]\(([^)]+)\)/g)).size).toBe(y.linkMd.match(/\]\(([^)]+)\)/g).length);
  expect(mdSources.some(([id, md]) => id.startsWith("th-ylk-") && md === y.linkMd)).toBe(true);
  const withLinks = v.youHeight(you);
  // The same turn with a plain bubble carries its links inside the bubble and has no link line.
  v.prefs = { ...v.prefs, bubbleColor: "plain" };
  const plain = v.youMd(you);
  expect(plain.plain).toBe(false);
  expect(plain.linkMd).toBe(null);
  v.prefs = { ...v.prefs, bubbleColor: "blue" };
  expect(v.youHeight(you)).toBe(withLinks);
  // With no rule that matches, a coloured bubble has no link line and its height is the same
  // as before this line existed.
  v.applyPrefs(JSON.stringify({ links: [{ name: "None", pattern: "\\bZZZ-(\\d+)\\b", url: "https://z.example/$1" }] }));
  draw(v, cx);
  const bare = v.youMd(v.rows().find((r) => r.kind === "you"));
  expect(bare.linkMd).toBe(null);
  expect(withLinks - v.youHeight(v.rows().find((r) => r.kind === "you"))).toBeGreaterThan(0);
});

test("the link line is in the prompt part's measure key: a measure taken without the line is not used once it draws (PR 120 follow-up)", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--links"));
  v.width = 380;
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://linear.app/acme/issue/ACME-$1" }] }));
  v.open = new Set(["0:1"]);
  draw(v, cx);
  const you = v.rows().find((r) => r.kind === "you");
  // Another session lands on the same part key (the session's place and the turn number): a
  // prompt of the same length, first with no match, measured at 60 px with no line.
  const asTurn = (prompt) => ({ ...you, turn: { ...you.turn, prompt } });
  const before = asTurn("Fix the rounding bug in ACMX-123 today");
  const after = asTurn("Fix the rounding bug in ACME-123 today");
  expect(before.turn.prompt.length).toBe(after.turn.prompt.length);
  expect(v.youMd(before).linkMd).toBe(null);
  v.probed(before.key, v.partSig(before), { width: 300, height: 60 * v.zoom() }, cx);
  expect(v.measured(before)).toBe(60);
  // The same key and length, now with a link line: the old 60 px would put the line over the
  // time strip, so the measure is not used and the slot falls back to the estimate, which
  // counts the line, until the probe measures again.
  expect(v.youMd(after).linkMd).toContain("ACME\\-123");
  expect(v.measured(after)).toBe(null);
  expect(v.youHeight(after)).toBeGreaterThan(v.youHeight(before));
  // The worst case for the line: a prompt of short lines, one ticket key each, makes a narrow
  // bubble and eight links. The line is as wide as the bubble, inside its padding, and its
  // estimate is the whole-link wrap (ui.js linkLineRows, checked against a word wrap in
  // links.test.js), here one link a row.
  const keys = Array.from({ length: 8 }, (_, i) => `ACME-${101 + i}`);
  const y = v.youMd(asTurn(keys.join("\n")));
  expect(y.bw).toBeLessThan(140);
  expect(y.linkH).toBe(4 + 18 * linkLineRows(keys, y.bw - 2 * 10));
  expect(y.linkH).toBeGreaterThanOrEqual(4 + 18 * 8);
});

test("link rules: the open card's reply and prompt carry links, rows never do", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--links"));
  v.width = 380;
  v.applyPrefs(JSON.stringify({ bubbleColor: "plain", agentBubbleColor: "plain", links: [
    { name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://linear.app/acme/issue/ACME-$1" },
    { name: "PR", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1" },
    { pattern: "(a+)+", url: "https://x.example/$1" },
  ] }));
  expect(v.links.length).toBe(2);
  expect(v.settingsLine()).toBe("Link rules · 3 (1 not working) · Quote key · q");
  expect(v.prefsNotes).toEqual(["Link rule 3: nested quantifier, as in (a+)+"]);
  v.remote = { key: "t4|null", repo: "acme/widgets", owner: "acme", why: "test" };
  v.open = new Set(["0:1"]);
  mdSources.length = 0;
  draw(v, cx);
  const md = v.rows().find((r) => r.kind === "md");
  expect(md.links).toBe(2);
  expect(md.md).toContain("[ACME\\-123](https://linear.app/acme/issue/ACME-123)");
  expect(md.md).toContain("[\\#45](https://github.com/acme/widgets/pull/45)");
  // The fence is its own code item, untouched; the last prose part has only a URL, an
  // autolink and code, so it gets no link.
  expect(v.rows().find((r) => r.kind === "code").seg.text).toBe("git log --grep ACME-9");
  // Code blocks wrap (nothing in the list scrolls on its own): the editor's soft_wrap is on,
  // and the box is as tall as its wrapped rows, up to CODE_LINES (12) until Show all.
  const code = v.rows().find((r) => r.kind === "code");
  expect(code).toMatchObject({ rows: 1, shown: 1, more: false });
  expect(v.codeBoxH(code)).toBe(36);
  v.makeCode(code.key.split(":").slice(1, 3).join(":"));
  expect(editors.at(-1).opts).toMatchObject({ soft_wrap: true, readonly: true, value: "git log --grep ACME-9" });
  const long = `cd ~/acme-try && ${"git fetch && ".repeat(12)}./install.sh`;
  const per = v.codePer();
  const shape = v.codeShape(long);
  expect(per).toBe(Math.floor((v.prose() - 18) / (12 * 0.62)));
  expect(shape.rows).toBe((await import("../mods/agent-threads/ui.js")).codeRows(long, per));
  expect(shape.rows).toBeGreaterThan(1);
  expect(shape.shown).toBe(shape.rows);
  expect(shape.more).toBe(false);
  const tall = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  expect(v.codeShape(tall)).toMatchObject({ rows: 20, shown: 12, more: true, all: false });
  expect(v.codeShape(tall, true)).toMatchObject({ rows: 20, shown: 20, more: true, all: true });
  // The label is the fence's language, or nothing: never "code".
  const head = v.rows().find((r) => r.kind === "codehead");
  H.rec = []; v.partContent(theme, head, false); const hs = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); H.rec = null;
  expect(hs).not.toContain("code");
  expect(v.rows().filter((r) => r.kind === "md").at(-1).links).toBe(0);
  const snap = state.shared["threads.debug"].t4;
  expect(snap.detail.find((d) => d.startsWith("md#1"))).toMatch(/^md#1 links 2 h\d+ \| \]\(https:\/\/linear\.app\/acme\/issue\/ACME-123\) \]\(https:\/\/github\.com\/acme\/widgets\/pull\/45\) /);
  expect(snap.detail.find((d) => d.startsWith("you#1"))).toMatch(/ md q1 code0 links3 /);
  expect(snap.links).toMatchObject({ count: 3, valid: 2 });
  // Collapsed rows get no link rules: the reply's own Markdown shows as written, and
  // ACME-123 and #45 stay plain.
  v.open.clear();
  draw(v, cx);
  const row = state.shared["threads.debug"].t4.detail.find((d) => d.startsWith("turn#1"));
  expect(row).not.toContain("[ACME-123](");
  expect(row).not.toContain("[#45](");
  expect(v.shape(v.findTurn("0:1")).md).toContain("[ACME-1](https://x.example/one)");
  // Without a repo, the {repo} rule is skipped: #45 stays plain.
  v.remote = { key: "y", repo: null, owner: null, why: "no git remote origin" };
  v.open = new Set(["0:1"]);
  draw(v, cx);
  expect(v.rows().find((r) => r.kind === "md").links).toBe(1);
  // A save from the panel keeps the rules in the file.
  const { settingsText } = await import("../mods/agent-threads/settings.js");
  expect(JSON.parse(settingsText({ agentTurns: true }, v.prefsRaw)).links.length).toBe(3);
});

test("the repo comes from git remote get-url origin in the terminal's folder", async () => {
  const { v, cx } = await pane(fixture("--only", "1"));
  cx.pending = [];
  const dir = mkdtempSync(join(tmpdir(), "threads-git-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/acme/widgets.git"]);
  v.applyPrefs(JSON.stringify({ links: [{ pattern: "#(\\d+)", url: "https://github.com/{repo}/pull/$1" }] }));
  state.panes[0].cwd = dir;
  v.lookRepo(cx);
  await settleCx(cx);
  expect(v.remote).toMatchObject({ repo: "acme/widgets", owner: "acme", why: "origin on github.com" });
  const none = mkdtempSync(join(tmpdir(), "threads-nogit-"));
  state.panes[0].cwd = none;
  v.lookRepo(cx);
  await settleCx(cx);
  expect(v.remote).toMatchObject({ repo: null, why: "no git remote origin" });
});

// ---- round 3: S1, the read never stalls ---------------------------------------------------

let busyFile = null;
test("debug on: a long session's rows settle, and then no next draw is asked for", async () => {
  const { v, cx } = await pane(fixture("--extra", "300"));
  expect(v.debug).toBe(true);
  draw(v, cx);
  // As on a long session in a slow draw: the rows are built over several draws, and the
  // reshaping time runs out after a turn or two. A new width builds and shapes every row again.
  v.buildMax = () => 0;
  v.shapeBudget = 0;
  // Each slice takes at least 1 ms, and the slices of the last build are counted.
  const build = v.buildRows.bind(v);
  let job = null;
  let slices = 0;
  v.buildRows = (...a) => {
    if (v.rowJob !== job) { job = v.rowJob; slices = 0; }
    slices++;
    const t = performance.now();
    while (performance.now() - t < 1);
    return build(...a);
  };
  // A new width reshapes every row, and a full build of them as well (as a settings change
  // asks for), so the report has a sliced build to time.
  v.width = 380;
  v.rowsKey = null;
  v.render(cx);
  let draws = 0;
  while (cx.timers.length && draws < 1500) {
    cx.timers.splice(0).forEach((x) => x.fn(cx));
    v.render(cx);
    draws++;
  }
  expect(cx.timers).toEqual([]);
  expect(v.rowJob).toBeNull();
  expect(v.staleRows ?? []).toEqual([]);
  expect(v.rows().filter((r) => r.kind === "turn").length).toBeGreaterThan(300);
  // Drawn again with nothing changed: still nothing more to do. The report's build time is
  // the last full build's, over all its slices.
  v.render(cx);
  expect(cx.timers).toEqual([]);
  expect(slices).toBeGreaterThan(1);
  expect(v.buildMs).toBeGreaterThanOrEqual(slices);
  expect(v.timing).toStartWith(`rows ${v.buildMs.toFixed(1)} ms`);
}, 30000);

const busy = () => (busyFile ??= fixture("--busy", "130"));

// Runs in a child bun; the parent test below starts it and checks what it wrote.
// The child's clock (performance.now, which the read's budgets read too: SLICE_MS, BUILD_MS,
// SHAPE_MS) moves only by the work counted, at the interpreter's prices (PRICE). On the wall
// clock the read's last stretch came to 26 to 31 ms against a 30 ms bound, and 40 to 70 ms on
// a busy machine: time spent waiting for a CPU counted as the read's. On this clock each run
// does the same work in the same stretches on any machine, however busy, and more work in a
// stretch still costs more.
test.if(process.env.THREADS_CHILD === "read-timing")("S1 child: read the busy fixture and time each synchronous stretch", async () => {
  for (const [name, n] of [["reshape", "reshapes"], ["turnRows", "built"]]) {
    const f = Threads.prototype[name];
    Threads.prototype[name] = function (...a) { work[n]++; return f.apply(this, a); };
  }
  const realPerf = performance.now.bind(performance);
  performance.now = worked;
  const pcts = [];
  let v;
  H.extractCalls = [];
  // The busy fixture (6.7 MB), or a longer one of THREADS_S1_BUSY turns for S1b.
  const file = process.env.THREADS_S1_BUSY ? fixture("--busy", process.env.THREADS_S1_BUSY) : busy();
  const r = await paneWith(file, (cx, view) => {
    // It times the read's stretches and the draws: the pane's own slices.
    v = sliced(view);
    H.marks = [];
    cx.sleepHook = () => { stamp("out"); return new Promise((res) => setTimeout(() => { stamp("in"); res(); }, 0)); };
    // The read's last notify (in its finally) closes its last stretch.
    cx.notifyHook = () => {
      const h = v.headerText();
      // Other notifies (the settings read) can repeat a percentage; only changes count.
      if (/^Reading… \d+%$/.test(h)) { const p = Number(h.match(/\d+/)[0]); if (p !== pcts.at(-1)) pcts.push(p); }
      if (!v.reading && v.current()?.loaded && marks?.at(-1)?.[0] === "in") stamp("out");
    };
  }, 2000);
  const m = marks;
  H.marks = null;
  // The longest stretch from a resume ("in") to the next hand-off ("out"), or to the end of
  // the read for the last one.
  // most: the most work of each kind in one stretch.
  let longest = 0;
  const most = { lines: 0, events: 0, reshapes: 0, built: 0 };
  for (let i = 1; i < m.length; i++) {
    if (m[i][0] !== "out" || m[i - 1][0] !== "in") continue;
    longest = Math.max(longest, m[i][1] - m[i - 1][1]);
    for (const k in most) most[k] = Math.max(most[k], m[i][2][k] - m[i - 1][2][k]);
  }
  const read = { ...work };
  // B1: the agent toggle rebuilds the rows, and an open card draws with its probe.
  const view = r.v;
  // The time a step takes (for the log) and the work it did.
  const time = (f) => {
    const w = { ...work };
    const a = performance.now();
    f();
    const out = { ms: performance.now() - a };
    for (const k in work) out[k] = work[k] - w[k];
    return out;
  };
  view.rows();
  const toggleOn = time(() => { view.setPrefs({ ...view.prefs, agentTurns: true }); view.rows(); });
  const toggleOff = time(() => { view.setPrefs({ ...view.prefs, agentTurns: false }); view.rows(); });
  // The list draws the rows of one screen at its end, as Herdr does (the stub otherwise draws
  // all 1,305, and each row's own cost, its hover card and its whole reply, adds up past
  // anything Herdr draws). allFrame is the same open frame with every row drawn, for the log.
  H.listWindow = (n) => ({ start: Math.max(0, n - 14), end: n });
  // The rows build can take more than one slice (BUILD_MS, one a frame) once agent turns with
  // replies show: the frames that finish it, before the keys are read.
  for (let k = 0; k < 50 && view.rowJob; k++) view.render(r.cx);
  const keys = view.turnKeys(view.rows());
  view.toggle(keys.at(-2), r.cx);
  const openFrame = time(() => view.render(r.cx));
  const nextFrame = time(() => view.render(r.cx));
  H.listWindow = null;
  view.toggle(keys.at(-3), r.cx);
  const allFrame = time(() => view.render(r.cx));
  performance.now = realPerf;
  require("node:fs").writeFileSync(process.env.THREADS_OUT, JSON.stringify({ longest, most, read, pcts, calls: extractCalls.filter(([o, n]) => !(o === statSync(file).size - 2 ** 21 && n === 2 ** 21)).map(([, n]) => n), size: statSync(file).size, turns: view.current().turns.length, loaded: view.current().loaded, awaits: m.length / 2, toggleOn, toggleOff, openFrame, nextFrame, allFrame }));
}, 120000);

test("S1: the read's longest synchronous stretch is at most 30 ms of work at the interpreter's speed, and the percentage rises chunk by chunk", async () => {
  const r = await s1Child();
  expect(r.loaded).toBe(true);
  expect(r.turns).toBe(1306);
  // The bounds are in ms of work at the interpreter's prices (PRICE, the child's clock), so
  // they are the same in CI, on any machine and under load. The longest stretch is the last:
  // it builds the rows (BUILD_MS) and shapes the turns in view (SHAPE_MS), 18.6 ms here.
  expect(r.longest).toBeLessThanOrEqual(30);
  // The bar rises with every chunk: 2, 4 and then the rest of the 6.7 MB, each call twice the
  // last (READ_CHUNK).
  expect(r.calls).toEqual([2 ** 21, 2 ** 22, 2 ** 23]);
  expect(r.pcts.length).toBe(r.calls.length);
  for (let i = 1; i < r.pcts.length; i++) expect(r.pcts[i]).toBeGreaterThan(r.pcts[i - 1]);
  expect(r.pcts.at(-1)).toBe(100);
  // Showing agent messages shapes about 1,170 rows for the first time, within the draw's
  // shaping time, so the bound is loose. Hiding them and drawing an open card with its probe
  // stay small.
  expect(r.toggleOn.ms).toBeLessThan(200);
  expect(r.toggleOff.ms).toBeLessThan(25);
  expect(r.openFrame.ms).toBeLessThan(50);
  const f = (x) => `${x.ms.toFixed(1)} ms (${x.reshapes} reshaped, ${x.built} built)`;
  console.log(`S1 work, at the interpreter's prices: longest stretch ${r.longest.toFixed(1)} ms over ${r.awaits} awaits, at most ${r.most.lines} lines and ${r.most.events} events in one; percent ${r.pcts.join(", ")}; agents on ${f(r.toggleOn)}, off ${f(r.toggleOff)}; open-card frame ${f(r.openFrame)}, next ${f(r.nextFrame)}; with every row drawn ${f(r.allFrame)}`);
}, 130000);

test("S1: before the first chunk the header says Reading… with no percentage, and the bar is indeterminate", async () => {
  const { v, cx } = await paneWith(busy(), (cx) => { cx.sleepHook = never; }, 0);
  await until(() => v.current(), "a session");
  expect(v.headerText()).toBe("Reading…");
  // The first draw arms the opening, which paints the background alone in its quiet time.
  v.render(cx);
  v.opening.at -= 1000;
  H.rec = [];
  v.render(cx);
  const widths = rec.filter(([n]) => n === "w").map(([, x]) => x);
  H.rec = null;
  expect(widths).toContain("30%"); // the looping bar, never "0%"
  expect(widths).not.toContain("0%");
});

test("S1: a read that dies mid-step restarts after 4 s, with no duplicate turns", async () => {
  let dead = 1;
  const { v, cx } = await paneWith(busy(), (cx) => { cx.sleepHook = () => (dead-- > 0 ? never() : new Promise((r) => setTimeout(r, 0))); }, 0);
  await until(() => dead < 0 || (v.reading && dead === 0), "the dead step", 6000);
  await new Promise((r) => setTimeout(r, 50));
  expect(v.reading).toBe(true);
  expect(v.current().loaded).toBeFalsy();
  const before = v.current().turns.length;
  // The 1 s timer, on a clock the test moves from the hung read's last beat: at 1, 2 and 3 s
  // it does nothing, at 4 s (READ_STALL) it restarts the read. Ticks taken from the real
  // clock counted the test's own run time too: on a slow machine the "3 s" tick already
  // restarted the read, and the "5 s" one then judged the restarted read a second stall.
  const tick = cx.everies.find((x) => x.ms === 1000).fn;
  const real = Date.now;
  const beat = v.readBeat;
  const gen = v.readGen ?? 0;
  try {
    for (let s = 1; s <= 3; s++) {
      Date.now = () => beat + s * 1000;
      tick(cx);
      expect(v.readGen ?? 0).toBe(gen);
    }
    expect(v.reading).toBe(true);
    Date.now = () => beat + 4000;
    tick(cx);
    // Judged once (readGen moves, and again when the new read starts), a first stall.
    expect(v.readGen ?? 0).toBeGreaterThan(gen);
    expect(v.readStalls).toBe(1);
  } finally { Date.now = real; }
  await settle(v, 1000);
  const turns = v.current().turns;
  expect(turns.length).toBe(1306);
  expect(turns.map((t) => t.n)).toEqual(turns.map((_, i) => i + 1));
  expect(new Set(turns.map((t) => `${t.ts}|${t.prompt.slice(0, 80)}`)).size).toBe(1306);
  expect(before).toBeLessThan(1306);
  expect(v.current().error).toBe(null);
  expect(v.headerText()).toMatch(/^1,?\d{3} turns|^\d+ turns/);
  // Two reads of a 1306-turn session: more than bun's 5 s default on a slow machine. The
  // limit only ends a hung run; every wait above ends on what it checks.
}, 60000);

test("S1: a second stall shows Read failed with Retry, and Retry reads the session", async () => {
  let dead = 2;
  let deadNow = false;
  const { v, cx } = await paneWith(busy(), (cx) => { cx.sleepHook = () => { if (deadNow) { deadNow = false; return never(); } return new Promise((r) => setTimeout(r, 0)); }; }, 0);
  const tick = cx.everies.find((x) => x.ms === 1000).fn;
  const real = Date.now;
  // The 1 s timer, on a clock the test moves: one tick a second from now until the watcher
  // judges the hung read (readGen moves), as the real timer would. Real time between the
  // two stalls (the restarted read reaching its dead step, slow on a busy machine) is then
  // never a gap between ticks, so the watcher cannot take it for a sleep (TICK_GAP) and
  // pass over the stall. The bounds only end a run that never gets there.
  const stall = async () => {
    deadNow = true;
    await until(() => !deadNow, "the dead step", 6000);
    const gen = v.readGen ?? 0;
    const base = real();
    try {
      for (let s = 1; (v.readGen ?? 0) === gen; s++) {
        if (s > 40) throw new Error("the watcher never judged the read stalled");
        Date.now = () => base + s * 1000;
        tick(cx);
      }
    } finally { Date.now = real; }
    dead--;
  };
  // The first read dies before its first chunk is in, then the restarted one does too.
  await stall();
  expect(v.reading).toBe(true);
  await stall();
  expect(dead).toBe(0);
  const s = v.current();
  expect(v.reading).toBe(false);
  expect(s.error).toBe("The read stopped before it finished.");
  expect(v.headerText()).toBe("Read failed");
  H.rec = [];
  v.render(cx);
  const ids = rec.filter(([n]) => n === "id").map(([, x]) => x);
  const widths = rec.filter(([n]) => n === "w").map(([, x]) => x);
  H.rec = null;
  expect(ids).toContain("th-retry");
  expect(widths).not.toContain("40%"); // no loading skeleton
  if (s.turns.length) expect(v.bannerTitles()).toContain("Could not read the transcript");
  v.retryRead(cx);
  await settle(v, 1000);
  expect(v.current().turns.length).toBe(1306);
  expect(v.current().error).toBe(null);
  expect(v.headerText()).not.toBe("Read failed");
  // Three reads of a 1306-turn session: more than bun's 5 s default on a busy machine. The
  // limit only ends a hung run; every wait above ends on what it checks.
}, 60000);

// F1: a stall in the middle of applying a chunk, twice. The session must not keep the
// half-applied events, or the next read (a poll, the 5 s timer) applies them again.
test("S1: two stalls mid-apply leave no half-applied chunk, so a later read has no duplicate turns", async () => {
  let kills = 0;
  let view = null;
  // performance.now moves 1 ms a call, so every apply slice runs past SLICE_MS and yields.
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  performance.now = () => (fake += 1);
  try {
    const { v, cx } = await paneWith(busy(), (cx, vv) => {
      view = vv;
      cx.sleepHook = () => {
        if (kills < 2 && view.current()?.partial && view.current().turns.length > 0) { kills++; return never(); }
        return new Promise((r) => setTimeout(r, 0));
      };
    }, 0);
    const tick = cx.everies.find((x) => x.ms === 1000).fn;
    const real = Date.now;
    // The 1 s timer, on a clock the test moves, one tick a second until the watcher judges
    // the hung read (readGen moves), as the real timer would. One tick 5 s ahead of the real
    // clock per stall left the real time between the stalls as the gap between two ticks;
    // on a slow machine that passed TICK_GAP, the watcher took it for a sleep and never
    // judged the second stall. The bounds only end a run that never gets there.
    const stall = async (n) => {
      await until(() => kills >= n, `stall ${n}`, 6000);
      await new Promise((r) => setTimeout(r, 30));
      expect(v.current().partial).toBe(true);
      const gen = v.readGen ?? 0;
      const base = real();
      try {
        for (let s = 1; (v.readGen ?? 0) === gen; s++) {
          if (s > 40) throw new Error("the watcher never judged the read stalled");
          Date.now = () => base + s * 1000;
          tick(cx);
        }
      } finally { Date.now = real; }
    };
    await stall(1);
    expect(v.current().partial).toBe(false); // started over
    await stall(2);
    const s = v.current();
    expect(s.error).toBe("The read stopped before it finished.");
    expect(s.partial).toBe(false);
    expect(s.offset).toBe(0);
    expect(s.turns.length).toBe(0); // the half-applied chunk is gone
    // A plain read (what a poll or the 5 s timer does) now reads the whole file once.
    v.read(cx);
    await settle(v, 1000);
    const turns = v.current().turns;
    expect(turns.length).toBe(1306);
    expect(turns.map((t) => t.n)).toEqual(turns.map((_, i) => i + 1));
    expect(v.current().error).toBe(null);
  } finally { performance.now = realPerf; }
  // Three reads of a 1306-turn session, two of them cut short: more than bun's 5 s default
  // on a slow machine. The limit only ends a hung run.
}, 60000);

// F1, the other path: apply throws midway. The error shows, and no later read repeats events.
test("S1: a throw mid-apply drops the half-applied chunk", async () => {
  const { v, cx } = await paneWith(busy(), null, 1000);
  const s = v.current();
  expect(s.turns.length).toBe(1306);
  // Make the next read apply a chunk that throws after part of it: a fresh start whose
  // sleep hook throws on the first yield while partial.
  const realPerf = performance.now.bind(performance);
  let fake = 0;
  performance.now = () => (fake += 1);
  let thrown = false;
  cx.sleepHook = () => {
    if (!thrown && v.current().partial && v.current().turns.length > 0) { thrown = true; return Promise.reject(new Error("synthetic failure")); }
    return new Promise((r) => setTimeout(r, 0));
  };
  try {
    v.retryRead(cx);
    await until(() => !v.reading, "the failed read", 6000);
  } finally { performance.now = realPerf; }
  expect(thrown).toBe(true);
  expect(v.current().error).toBe("synthetic failure");
  expect(v.current().partial).toBe(false);
  expect(v.current().turns.length).toBe(0);
  v.read(cx);
  await settle(v, 1000);
  expect(v.current().turns.length).toBe(1306);
  expect(v.current().error).toBe(null);
  // Three reads of a 1306-turn session, one cut short: more than bun's 5 s default on a slow
  // machine. The limit only ends a hung run.
}, 60000);

// F4: a loaded session whose extractor call is slow, or a computer that slept, keeps its turns.
test("S1: a slow extractor call or a sleep never wipes a loaded session", async () => {
  const { v, cx } = await paneWith(busy(), null, 1000);
  const s = v.current();
  expect(s.loaded).toBe(true);
  const tick = cx.everies.find((x) => x.ms === 1000).fn;
  const real = Date.now;
  // A read whose extractor call is in flight: the flags read() sets while it awaits exec.
  const hang = (waiting) => { v.reading = true; v.readWaiting = waiting; v.readBeat = real(); v.readGen = (v.readGen ?? 0) + 1; };
  try {
    // 1. The computer slept for a minute during the call: the next tick sees the gap and
    //    starts the clock again.
    hang(true);
    Date.now = () => real(); tick(cx);
    Date.now = () => real() + 60000; tick(cx);
    expect(v.reading).toBe(true);
    expect(s.turns.length).toBe(1306);
    // 2. The call is slow, the timer runs: still waiting at 20 s past the beat.
    for (let k = 1; k <= 20; k++) { Date.now = () => real() + 60000 + k * 1000; tick(cx); }
    expect(v.reading).toBe(true);
    expect(s.loaded).toBe(true);
    // 3. Past EXEC_STALL the read is dropped and started again from its offset.
    for (let k = 21; k <= 31; k++) { Date.now = () => real() + 60000 + k * 1000; tick(cx); }
  } finally { Date.now = real; }
  expect(s.loaded).toBe(true);
  expect(s.turns.length).toBe(1306);
  await settle(v, 1000);
  expect(v.current().turns.length).toBe(1306);
  expect(v.current().error).toBe(null);
});

// ---- round 3: V3a, design px at any zoom --------------------------------------------------


test("V3a: at zoom 0.9 the panel lays out in design px and hands the list the same design px (the list zooms them)", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--latest", "--langs"));
  const key = v.turnKeys(v.rows()).at(-2);
  v.toggle(key, cx);
  const run = (zoom, reported) => {
    H.herdrSettings = { font_family: "Mono", zoom };
    v.forcedWidth = null;
    H.rec = [];
    v.render(cx);
    const calls = rec;
    H.rec = null;
    handlerAfterId(calls, "threads-root", "on_size_change")({ width: reported, height: 800 * zoom }, cx);
    handlerAfterId(calls, "threads-listbox", "on_size_change")({ width: reported, height: 700 * zoom }, cx);
    // Each run is a pane of its own size, not a drag: the column takes it at once (REWRAP_PAUSE_MS).
    v.sizeAt = Date.now() - 1000;
    H.rec = [];
    v.render(cx);
    const drawn = rec;
    H.rec = null;
    return { width: v.width, pane: v.pw(), listH: v.listH, rows: v.rows().map((r) => r.key), est: [...v.sizesMemo], list: lastList, drawn };
  };
  try {
    for (const w of [240, 380, 640]) {
      const one = run(1, w);
      const z = run(0.9, w * 0.9);
      // The pane's width in design px, and the column the turns use: at most fitWidth.
      expect(z.pane).toBeCloseTo(w, 6);
      expect(z.width).toBeCloseTo(columnWidth(w), 6);
      expect(z.listH).toBeCloseTo(700, 6);
      expect(z.rows).toEqual(one.rows);
      expect(z.est).toEqual(one.est);
      // At zoom 1 the list gets the design sizes themselves (whole px).
      expect(one.list.sizes).toEqual(one.est.map((h) => Math.ceil(h)));
      // v_virtual_list scales item sizes by zoom itself (seen drawn at zoom 0.9), so the
      // list gets the same design px as at zoom 1, and each wrapper is its slot.
      expect(z.list.sizes).toEqual(one.list.sizes);
      const hs = z.drawn.filter(([n, x]) => n === "h" && typeof x === "number").map(([, x]) => x);
      for (const slot of z.list.sizes) expect(hs.includes(slot)).toBe(true);
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("V3a: at zoom 0.9 a press in the action bar hits the button drawn there", async () => {
  const { v, cx } = await pane(fixture("--only", "2"));
  const key = v.turnKeys(v.rows())[0];
  v.toggle(key, cx);
  try {
    for (const w of [240, 380, 640]) {
      H.herdrSettings = { font_family: "Mono", zoom: 0.9 };
      v.forcedWidth = null;
      H.rec = [];
      v.render(cx);
      const calls = rec;
      H.rec = null;
      handlerAfterId(calls, "threads-root", "on_size_change")({ width: w * 0.9, height: 720 }, cx);
      v.sizeAt = Date.now() - 1000;
      H.rec = [];
      v.render(cx);
      const down = handlerAfterId(rec, "threads-body", "on_mouse_down");
      H.rec = null;
      // A pane wider than fitWidth centres a column that wide; a press is read in its px.
      const c = columnWidth(w);
      expect(v.width).toBeCloseTo(c, 6);
      const left = (w - c) / 2;
      const g = v.barGeom(v.findTurn(key));
      for (const [name, b] of Object.entries(g)) {
        if (!b) continue;
        down({ local_position: { x: (left + (b[0] + b[1]) / 2) * 0.9, y: 10 }, bounds: { width: w * 0.9 } });
        v.sel = key;
        // Only the hit is checked: the handlers themselves are covered elsewhere.
        const hit = v.barHit(v.pressX, v.findTurn(key));
        expect(hit).toBe(name);
        expect(v.bodyW).toBeCloseTo(c, 6);
      }
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

// ---- round 3: V3b, measured heights, and C1, C3, C5 on top -------------------------------

const PROBED_KINDS = ["you", "rhead", "md", "lhead", "latest", "noreply"];
// Whether a list item is a part of the card for turn key ("0:3": "you:0:3", "md:0:3:1", …).
const partOf = (r, key) => r.key === key || r.key.split(":").slice(1, 3).join(":") === key;
// The probe's entries in a recorded frame: part key -> its on_size_change handler.
function probeEntries(calls) {
  const out = new Map();
  for (let i = 0; i < calls.length; i++) {
    if (calls[i][0] !== "id" || typeof calls[i][1] !== "string" || !calls[i][1].startsWith("th-probe-")) continue;
    const id = calls[i][1];
    out.set(id.slice(9, id.lastIndexOf("-")), handlerAfterId(calls, id, "on_size_change"));
  }
  return out;
}

test("V3b: the open card's text parts are measured in the probe, and the list uses the measure", async () => {
  const { v, cx } = await pane(fixture("--extra", "2", "--latest", "--commands", "--blocks"));
  const latestKey = v.current().turns.find((t) => t.latest && t.latest !== v.replyText(t));
  expect(latestKey).toBeTruthy();
  const key = `0:${latestKey.n}`;
  try {
    for (const zoom of [1, 0.9]) for (const w of [240, 380, 640]) {
      H.herdrSettings = { font_family: "Mono", zoom };
      v.forcedWidth = w; v.width = w;
      v.meas = new Map(); v.probeTries = new Map();
      v.open = new Set([key]);
      const parts = v.rows().filter((r) => PROBED_KINDS.includes(r.kind) && partOf(r, key));
      expect(parts.map((r) => r.kind)).toEqual(expect.arrayContaining(["you", "rhead", "md", "lhead", "latest"]));
      // Each part reports a height in zoomed px; the list then gets that part's size. The
      // probe takes at most 16 parts a frame, so this goes on until it is empty.
      const fed = new Map();
      const probed = new Set();
      const heightOf = (k) => {
        const i = parts.findIndex((r) => r.key === k);
        if (i < 0) return 42;
        return parts[i].kind === "latest" ? 4 * 21 : 40 + i * 13;
      };
      for (let n = 0; n < 20; n++) {
        const probes = probeEntries(frame(v, cx));
        if (!probes.size) break;
        expect(probes.size).toBeLessThanOrEqual(16);
        for (const [k, f] of probes) {
          probed.add(k);
          if (!k.startsWith("cmd:")) fed.set(k, heightOf(k));
          f({ width: v.inner() * zoom, height: heightOf(k) * zoom }, cx);
        }
      }
      // The closed rows' Markdown reply blocks are measured too ("cmd:<key>").
      expect([...probed].filter((k) => !k.startsWith("cmd:")).sort()).toEqual(parts.map((r) => r.key).sort());
      expect(probeEntries(frame(v, cx)).size).toBe(0); // measured parts leave the probe
      const rows = v.rows();
      for (const r of parts) {
        const i = lastList.keys.indexOf(r.key);
        const H = fed.get(r.key);
        // The flat preview's box is drawn 6 px under the heading; the Markdown form (Shorten
        // long messages off) is measured with its margin in it.
        const design = r.kind === "latest" && !r.md ? 6 + H : H;
        expect(v.height(rows[i])).toBe(design);
        expect(lastList.sizes[i]).toBe(Math.ceil(design));
        // No slot is below its measure.
        expect(lastList.sizes[i] / zoom).toBeGreaterThanOrEqual(design - 1e-9);
      }
      // One card: its parts are consecutive items, and only the first and last carry the
      // top and bottom edges.
      const card = rows.map((r, i) => [r, i]).filter(([r]) => partOf(r, key));
      const idx = card.map(([, i]) => i);
      expect(idx).toEqual(idx.map((_, j) => idx[0] + j));
      expect(card[0][0].part).toBe("top");
      expect(card.at(-1)[0].part).toBe("bottom");
      expect(card.slice(1, -1).every(([r]) => !r.part)).toBe(true);
      // The debug report lists each part's estimate, measure and slot.
      v.report();
      const rep = state.shared["threads.debug"].t4;
      expect(rep.zoom).toBe(zoom);
      expect(rep.parts.find((x) => x.startsWith(`rhead:${key} `))).toMatch(/est \d+ · measured: \d+ · slot \d+/);
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

test("V3b: reply, latest and YOU TextViews never scroll; a message over 420 px is cut there with Show all, which a press opens in place", async () => {
  const { v, cx } = await pane(fixture("--extra", "2", "--latest", "--langs", "--long", "--blocks"));
  v.prefs = { ...v.prefs, bubbleColor: "plain", agentBubbleColor: "plain" }; // Markdown in the message: the plain look
  v.open = new Set(v.current().turns.map((t) => `0:${t.n}`));
  v.full = new Set(v.current().turns.flatMap((t) => [`0:${t.n}`, `l:0:${t.n}`]));
  // Every row built first: the build is cut into slices by the clock, so one frame on a busy
  // machine drew only some of them, and the press below found no part to open.
  settleRows(v, cx);
  views.length = 0;
  frame(v, cx);
  const md = views.filter((x) => /^(th-probe-)?th-(md|lmd)-/.test(x.id));
  expect(md.length).toBeGreaterThan(5);
  for (const x of md) expect(x.calls.some(([n, a]) => n === "scrollable" && a === true)).toBe(false);
  const you = views.filter((x) => x.id.startsWith("th-you-"));
  expect(you.length).toBeGreaterThan(0);
  for (const x of you) expect(x.calls.some(([n, a]) => n === "scrollable" && a === true)).toBe(false);
  for (const x of views.filter((y) => y.id.startsWith("th-probe-"))) expect(x.calls.some(([n]) => n === "scrollable")).toBe(false);
  // The 40-line prompt: its first 420 px, cut, no scrolling box, and Show all in the bubble.
  const capped = v.rows().find((r) => r.kind === "you" && v.youMd(r).capped);
  expect(capped).toBeTruthy();
  const drawn = (r) => { H.rec = []; v.partContent(theme, r, false); const d = rec; H.rec = null; return d; };
  let d = drawn(capped);
  expect(d.some(([n]) => n === "overflow_y_scrollbar" || n === "overflow_scroll")).toBe(false);
  expect(d.some(([n, a]) => n === "h" && a === 420)).toBe(true);
  expect(d.some(([n, a]) => n === "child" && a === "Show all")).toBe(true);
  const h0 = v.estimate(capped);
  // A press on the bubble (the list's item click) opens the rest in place; another closes it.
  v.click(capped.key, cx);
  settleRows(v, cx);
  const open = v.rows().find((r) => r.key === capped.key);
  expect(open.all).toBe(true);
  const y = v.youMd(open);
  expect(y).toMatchObject({ capped: false, long: true });
  expect(y.bodyH).toBeGreaterThan(420);
  expect(v.estimate(open)).toBeGreaterThan(h0);
  d = drawn(open);
  expect(d.some(([n, a]) => n === "h" && a === 420)).toBe(false);
  expect(d.some(([n, a]) => n === "child" && a === "Show less")).toBe(true);
  v.click(capped.key, cx);
  settleRows(v, cx);
  expect(v.youMd(v.rows().find((r) => r.key === capped.key)).capped).toBe(true);
});

test("V3b: the first-frame estimate is never under the reading-line reference, and at most a line and 18 px over", async () => {
  const { wrappedLines } = await import("../mods/agent-threads/ui.js");
  const { v, cx } = await pane(fixture("--extra", "4", "--langs", "--edge", "--blocks"));
  v.open = new Set(v.current().turns.map((t) => `0:${t.n}`));
  for (const w of [240, 380, 640]) {
    v.forcedWidth = w; v.width = w; v.meas = new Map();
    // Every row built first: the build is cut into slices by the clock, and rows() outside a
    // draw takes no further slice, so on a busy machine it listed only some of them. The draws
    // measure nothing: the estimates are still the first frame's.
    settleRows(v, cx);
    expect(v.meas.size).toBe(0);
    let n = 0;
    for (const r of v.rows().filter((x) => x.kind === "md")) {
      const blocks = r.src.split(/\n{2,}/);
      // The reading line (14 px text on 21 px lines, at most about 70 characters wide).
      const per = Math.floor(v.prose() / v.charW(6.1));
      const line = v.rt().line;
      const ref = 6 + blocks.reduce((h, b) => h + wrappedLines(b.replace(/[*_`#>]/g, ""), per) * line, 0) + (blocks.length - 1) * v.paraGap();
      const est = v.estimate(r);
      expect(est).toBeGreaterThanOrEqual(ref);
      expect(est).toBeLessThanOrEqual(ref + line + 18);
      n++;
    }
    expect(n).toBeGreaterThan(5);
  }
  draw(v, cx);
});

test("C3: the open card's reply starts with the first block after the last tool call, and copy and quote send that text", async () => {
  const r = await quotePane("--blocks");
  const { v, cx } = r;
  const t = v.current().turns.find((x) => x.prompt === "Explain the retry change in three parts");
  const key = `0:${t.n}`;
  v.sel = key; v.open = new Set([key]);
  mdSources.length = 0; views.length = 0;
  frame(v, cx);
  const md = mdSources.filter(([id]) => id === `th-md-md:${key}:0`);
  expect(md.length).toBe(1);
  expect(md[0][1].startsWith("Opening words of block one")).toBe(true);
  for (const x of views.filter((y) => y.id.startsWith("th-md-"))) expect(x.calls.some(([n]) => n === "scrollable")).toBe(false);
  const want = v.replyText(t);
  expect(want.startsWith("Opening words of block one")).toBe(true);
  v.copyReply(key, cx);
  expect(cx.clip).toBe(want);
  v.quoteAt = 0;
  v.quote(cx, "button", key);
  await settleCx(cx);
  expect(cx.clip).toBe(`${want.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n")}\n\n`);
});

test("C5: LATEST UPDATE is one wrapped block, clamped to whole lines, with Show all only past 6 lines", async () => {
  const { v, cx } = await pane(fixture("--extra", "1", "--latest"));
  v.prefs = { ...v.prefs, truncate: true }; // Shorten long messages
  const t = v.current().turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `0:${t.n}`;
  v.open = new Set([key]);
  try {
    for (const [zoom, reported] of [[1, 380], [0.9, 342]]) {
      H.herdrSettings = { font_family: "Mono", zoom };
      v.forcedWidth = null; v.meas = new Map(); v.probeTries = new Map();
      handlerAfterId(frame(v, cx), "threads-root", "on_size_change")({ width: reported, height: 800 }, cx);
      expect(v.width).toBeCloseTo(columnWidth(380), 6);
      const lt = v.rows().find((r) => r.kind === "latest");
      let calls = frame(v, cx);
      // The probe measures the block at the card's design text width.
      const at = calls.findIndex(([n, x]) => n === "id" && String(x).startsWith(`th-probe-${lt.key}-`));
      expect(calls.slice(at, at + 4).some(([n, x]) => n === "w" && x === v.inner())).toBe(true);
      expect(v.inner()).toBe(columnWidth(380) - 32);
      // One text child, not one per line.
      expect(calls.filter(([n, x]) => n === "child" && x === lt.text).length).toBe(2); // the list and the probe
      const feed = (lines) => probeEntries(calls).get(lt.key)({ width: v.inner() * zoom, height: lines * 22 * zoom }, cx);
      feed(4);
      expect(v.latestBox(lt)).toBe(88);
      expect(v.latestCut(lt)).toBe(false);
      expect(v.height(lt)).toBe(6 + 88);
      calls = frame(v, cx);
      expect(calls.some(([n, x]) => n === "child" && x === "Show all")).toBe(false);
      v.meas = new Map(); v.probeTries = new Map();
      calls = frame(v, cx);
      feed(9);
      expect(v.latestBox(lt)).toBe(132);
      expect(v.latestCut(lt)).toBe(true);
      expect(v.height(lt)).toBe(6 + 132 + 22);
      calls = frame(v, cx);
      expect(calls.some(([n, x]) => n === "child" && x === "Show all")).toBe(true);
      expect(calls.some(([n, x]) => n === "h" && x === 132)).toBe(true);
      // A click on it shows all.
      v.click(lt.key, cx);
      expect(v.full.has(`l:${key}`)).toBe(true);
      v.full.clear();
    }
  } finally { H.herdrSettings = { font_family: "Mono" }; }
});

// The owner, 18 Nov, on the fourth test build: LATEST UPDATE drew as one flat paragraph (a
// table and lists joined with " · ", no bold, no breaks), and with Shorten long messages off
// (the default) there was no Show all to reach the Markdown. Off, it draws as Markdown from the
// start, like the reply above it, with no Show all or Show less; on, the clamped preview stays.
test("LATEST UPDATE draws as Markdown with Shorten long messages off, whole and with no Show all or Show less; on, the clamped preview with Show all", async () => {
  const { v, cx } = await pane(fixture("--extra", "1", "--latest"));
  const s = v.sessions.at(-1);
  const t = s.turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `${v.sessions.length - 1}:${t.n}`;
  const md = "The nightly run finished.\n\n| job | before | after |\n| --- | --- | --- |\n| build | 4m | 3m |\n| tests | 9m | 6m |\n\n**Still open:**\n\n- the flaky cart test\n- the cache key\n\nSee `ci/nightly.yml`.";
  t.latest = md;
  s.version++;
  v.open = new Set([key]);
  const lt = () => { v.rowsKey = null; return v.rows().find((r) => r.kind === "latest" && r.key === `lt:${key}`); };
  const strs = (calls) => calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  // Off (the default): the Markdown, whole.
  v.prefs = { ...v.prefs, truncate: false };
  let r = lt();
  expect(r.md).toBe(md);
  H.rec = []; v.partContent(theme, r, false); let calls = rec; H.rec = null;
  expect(calls.some((e) => e[0] === "TextView" && String(e[1]).startsWith(`th-lmd-${r.key}`))).toBe(true);
  expect(strs(calls)).not.toContain("Show all");
  expect(strs(calls)).not.toContain("Show less");
  expect(strs(calls).some((x) => x.includes(" · "))).toBe(false);
  expect(v.height(r)).toBe(6 + v.mdHeight(md));
  // A click on it changes nothing: there is nothing to show or hide.
  v.click(r.key, cx);
  expect(v.full.has(`l:${key}`)).toBe(false);
  // Past 12,000 characters the rest is not drawn, and a note says how much.
  const long = `${md}\n\n${"More detail on the cart totals. ".repeat(500)}`;
  t.latest = long;
  s.version++;
  r = lt();
  expect(r.md.length).toBeLessThanOrEqual(12000);
  expect(r.md.endsWith(" …")).toBe(true);
  expect(r.left).toBe(long.trim().length - r.md.replace(/\s*…$/, "").length);
  expect(r.left).toBeGreaterThan(3000);
  H.rec = []; v.partContent(theme, r, false); calls = rec; H.rec = null;
  expect(strs(calls)).toContain(`… ${r.left.toLocaleString()} more characters not shown`);
  // On: the clamped one-block preview, as before, with Show all past 6 lines.
  t.latest = md;
  s.version++;
  v.prefs = { ...v.prefs, truncate: true };
  r = lt();
  expect(r.md).toBe(null);
  expect(r.text).not.toContain("|");
  v.full.add(`l:${key}`);
  r = lt();
  expect(r.md).toBe(md);
  H.rec = []; v.partContent(theme, r, false); calls = rec; H.rec = null;
  expect(strs(calls)).toContain("Show less");
});

// The outside review of the fifth build: the Markdown update's measure key held only its length,
// so a measure taken with Shorten long messages off (no Show less row) carried over to Show all
// with it on (a Show less row, 22 px taller), and Show less sat over the next item.
test("LATEST UPDATE: a measure taken whole is not reused after Shorten long messages and Show all, nor across the 12,000 character note", async () => {
  const { v } = await pane(fixture("--extra", "1", "--latest"));
  const s = v.sessions.at(-1);
  const t = s.turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `${v.sessions.length - 1}:${t.n}`;
  t.latest = "The run finished.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- one\n- two";
  s.version++;
  v.open = new Set([key]);
  const lt = () => { v.rowsKey = null; return v.rows().find((r) => r.kind === "latest" && r.key === `lt:${key}`); };
  v.prefs = { ...v.prefs, truncate: false };
  let r = lt();
  v.meas = new Map([[r.key, { h: 120, sig: v.partSig(r) }]]);
  expect(v.measured(r)).toBe(120);
  v.prefs = { ...v.prefs, truncate: true };
  v.full.add(`l:${key}`);
  r = lt();
  expect(r.md).toBe(t.latest);
  expect(r.whole).toBe(false);
  expect(v.measured(r)).toBe(null);
  // A cut text and the same length uncut are different layouts too (the note's line).
  v.full.clear();
  v.prefs = { ...v.prefs, truncate: false };
  r = lt();
  const sigWhole = v.partSig(r);
  expect(v.partSig({ ...r, left: 500 })).not.toBe(sigWhole);
});

// ---- round 3: C2, what the chips mean ------------------------------------------------------

test("Turn card: i opens the selected turn's numbers over the bottom of the pane, follows the selection, and opens nothing in the list", async () => {
  const { v, cx } = await pane(fixture());
  const t = v.current().turns.find((x) => x.compactions > 0 && stats(x).cachePct != null);
  expect(t).toBeTruthy();
  const key = `0:${t.n}`;
  v.sel = key;
  v.width = 380;
  const kinds = () => v.rows().filter((r) => partOf(r, key)).map((r) => r.kind);
  // The numbers are no longer parts of the open work.
  v.open = new Set([key]);
  v.toggleLine(key);
  expect(kinds()).not.toContain("stats");
  expect(kinds()).not.toContain("legend");
  const before = v.rows().map((r) => r.key).join(",");
  v.key(keyEv("i"), cx);
  expect(v.detailsOpen).toBe(true);
  // The list does not change under the card.
  expect(v.rows().map((r) => r.key).join(",")).toBe(before);
  // Context compacted first, then model, tokens, tool calls and cache hit with its counts.
  const rows = v.detailRows(t);
  expect(rows.map((r) => r[0])).toEqual(["Context", "Model", "Tokens", "Tool calls", "Cache hit"]);
  const cache = rows.find((r) => r[0] === "Cache hit");
  expect(cache[1]).toMatch(/^[\d.]+%$/);
  expect(cache[3]).toMatch(/^read [\d,]+ · written [\d,]+ · new input [\d,]+$/);
  expect(rows.find((r) => r[0] === "Tokens")[2]).toMatch(/cache read count\.$/);
  // Elapsed time stays on "Worked for" and is not repeated.
  expect(rows.some((r) => /^\d+[hms]/.test(r[1]))).toBe(false);
  // Drawn over the list with its title, each value and what it means.
  let calls = frame(v, cx);
  const ids = calls.filter(([n]) => n === "id").map((c) => c[1]);
  expect(ids).toContain("th-details");
  expect(calls.some(([n, x]) => n === "child" && x === `Turn #${t.n}`)).toBe(true);
  for (const [, value, what, under] of rows) {
    expect(calls.some(([n, x]) => n === "child" && x === value)).toBe(true);
    expect(calls.some(([n, x]) => n === "child" && x === what)).toBe(true);
    if (under) expect(calls.some(([n, x]) => n === "child" && x === under)).toBe(true);
  }
  // It follows the selection: down shows the next turn's numbers.
  v.key(keyEv("down"), cx);
  expect(v.detailsOpen).toBe(true);
  expect(v.sel).not.toBe(key);
  calls = frame(v, cx);
  expect(calls.some(([n, x]) => n === "child" && x === `Turn #${v.findTurn(v.sel).n}`)).toBe(true);
  // i closes it, and so does Esc, before anything else Esc does.
  v.key(keyEv("i"), cx);
  expect(v.detailsOpen).toBe(false);
  expect(frame(v, cx).some(([n, x]) => n === "id" && x === "th-details")).toBe(false);
  v.sel = key;
  v.key(keyEv("i"), cx);
  v.action("escape", cx);
  expect(v.detailsOpen).toBe(false);
  expect(v.open.has(key)).toBe(true);
  // i on a closed turn opens the card and leaves the turn closed.
  v.open.clear();
  v.key(keyEv("i"), cx);
  expect(v.detailsOpen).toBe(true);
  expect(v.open.has(key)).toBe(false);
  // The ? sheet and the card do not stack.
  v.action("keys", cx);
  expect(v.detailsOpen).toBe(false);
  v.key(keyEv("i"), cx);
  expect(v.keysOpen).toBe(false);
  expect(v.detailsOpen).toBe(true);
  v.action("escape", cx);
  // With nothing selected, i does nothing.
  v.sel = null;
  expect(v.action("legend", cx)).toBe(false);
  expect(v.detailsOpen).toBe(false);
  // A turn without a cache count or compaction lists only what it has.
  const plain = v.current().turns.find((x) => !x.compactions && stats(x).cachePct == null);
  if (plain) {
    const names = v.detailRows(plain).map((r) => r[0]);
    expect(names).not.toContain("Cache hit");
    expect(names).not.toContain("Context");
    expect(names).toContain("Tool calls");
  }
  // The ? sheet names the key; the footer keeps to the most-used keys.
  const { keySheet } = await import("../mods/agent-threads/ui.js");
  expect(keySheet("q").flatMap(([, items]) => items).find(([k]) => k[0] === "i" && k.length === 1)?.[1]).toBe("Show or hide the turn's numbers");
  expect(v.footerHints().map(([k, l]) => `${k} ${l}`)).not.toContain("i explain");
});

test("Turn card: resting the pointer on a line's info icon shows the card, on a closed or an open turn, with no click", async () => {
  const { v } = await pane(fixture());
  const t = v.current().turns.find((x) => x.tools > 0 && x.done);
  const key = `0:${t.n}`;
  v.width = 380;
  v.bodyW = 380;
  const rowOf = (sel) => { H.rec = []; v.rowItem(theme, v.rows().find((r) => r.key === key), sel); const c = rec; H.rec = null; return c; };
  const partOfLine = (probe = false) => { H.rec = []; v.partContent(theme, v.rows().find((r) => r.key === `rhead:${key}`), probe); const c = rec; H.rec = null; return c; };
  const hover = (c) => {
    const i = c.findIndex((e) => e[0] === "HoverCard" && e[1] === `th-hover-${key}`);
    return i < 0 ? null : c.slice(i);
  };
  // A closed turn, not selected and selected: the icon is a HoverCard's trigger, the card its
  // content, anchored under the icon's right edge, with no close mark.
  for (const sel of [null, key]) {
    v.sel = sel;
    const h = hover(rowOf(sel === key));
    expect(h).not.toBeNull();
    expect(h.some((e) => e[0] === "anchor" && e[1] === "top_right")).toBe(true);
    expect(h.some((e) => e[0] === "open_delay")).toBe(true);
    expect(h.some((e) => e[0] === "child" && e[1] === `Turn #${t.n}`)).toBe(true);
    expect(h.some((e) => e[0] === "id" && e[1] === "th-details-hover")).toBe(true);
    expect(h.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop())).not.toContain("x.svg");
  }
  // Hovering opens nothing: no state changes, so the turn stays closed.
  expect(v.detailsOpen).toBe(false);
  expect(v.open.has(key)).toBe(false);
  // An open turn: on its own line item, never in the hidden probe.
  v.open = new Set([key]);
  v.sel = null;
  expect(hover(partOfLine())).not.toBeNull();
  expect(partOfLine(true).some((e) => e[0] === "HoverCard")).toBe(false);
  // While i's card is open, no hover cards, so only one card shows.
  v.sel = key;
  v.detailsOpen = true;
  const c = partOfLine();
  expect(c.some((e) => e[0] === "HoverCard")).toBe(false);
  expect(c.some((e) => e[0] === "Popup" && e[1] === `th-details-${key}`)).toBe(true);
  // A running turn has no settled line, so no card.
  v.detailsOpen = false;
  const run = v.rows().find((r) => r.kind === "turn" && (r.running || r.live));
  if (run) {
    H.rec = []; v.rowItem(theme, run, false); const rc = rec; H.rec = null;
    expect(rc.some((e) => e[0] === "HoverCard")).toBe(false);
  }
});

test("Turn card: every settled Worked for line has the info icon, on the selected turn and under the pointer, and a press on it opens the card beside it", async () => {
  const { v, cx } = await pane(fixture());
  const t = v.current().turns.find((x) => x.tools > 0 && x.done);
  const key = `0:${t.n}`;
  v.width = 380;
  v.bodyW = 380;
  const right = 16 + Math.min(380 - 32, v.prose());
  const partOfLine = () => { H.rec = []; v.partContent(theme, v.rows().find((r) => r.key === `rhead:${key}`), false); const c = rec; H.rec = null; return c; };
  const rowOf = () => { H.rec = []; v.rowItem(theme, v.rows().find((r) => r.key === key), true); const c = rec; H.rec = null; return c; };
  const icons = (c) => c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  // A closed turn: its row's line has the icon, dim, with no fade.
  v.sel = key;
  expect(icons(rowOf())).toContain("info.svg");
  v.sel = null;
  let c = rowOf();
  expect(icons(c)).toContain("info.svg");
  let at = c.findIndex((e) => e[0] === "svg" && String(e[1]).endsWith("info.svg"));
  expect(c.slice(at + 1, at + 5)).toContainEqual(["text_color", theme.dim]);
  expect(c.slice(at + 1, at + 5).some((e) => e[0] === "opacity")).toBe(false);
  // An open turn with its line closed: the icon too.
  v.open = new Set([key]);
  v.sel = key;
  expect(v.lineIsOpen(key, false)).toBe(false);
  expect(v.infoState(key)).toBe("sel");
  expect(icons(partOfLine())).toContain("info.svg");
  v.sel = null;
  expect(v.infoState(key)).toBe("hover");
  c = partOfLine();
  at = c.findIndex((e) => e[0] === "svg" && String(e[1]).endsWith("info.svg"));
  expect(c.slice(at + 1, at + 5)).toContainEqual(["text_color", theme.dim]);
  expect(c.slice(at + 1, at + 5).some((e) => e[0] === "opacity")).toBe(false);
  // A press at the line's right end opens the card on that turn and leaves the line closed.
  v.pressX = right - 6;
  v.click(`rhead:${key}`, cx);
  expect(v.detailsOpen).toBe(true);
  expect(v.sel).toBe(key);
  expect(v.lineIsOpen(key, false)).toBe(false);
  expect(v.infoState(key)).toBe("on");
  // The card is a Popup on the icon, its top right corner under the icon's right edge.
  c = partOfLine();
  const pop = c.findIndex((e) => e[0] === "Popup" && e[1] === `th-details-${key}`);
  expect(pop).toBeGreaterThan(-1);
  expect(c.slice(pop).some((e) => e[0] === "anchor" && e[1] === "top_right")).toBe(true);
  expect(c.some((e) => e[0] === "child" && e[1] === `Turn #${t.n}`)).toBe(true);
  // Never in the hidden probe.
  H.rec = []; v.partContent(theme, v.rows().find((r) => r.key === `rhead:${key}`), true); const pc = rec; H.rec = null;
  expect(pc.some((e) => e[0] === "Popup")).toBe(false);
  // While open, any press closes it and does nothing else: a press on the words of the line
  // does not open the line.
  v.pressX = 40;
  v.click(`rhead:${key}`, cx);
  expect(v.detailsOpen).toBe(false);
  expect(v.lineIsOpen(key, false)).toBe(false);
  // With the card closed, a press on the words opens the line, as before.
  v.pressX = 40;
  v.click(`rhead:${key}`, cx);
  expect(v.lineIsOpen(key, false)).toBe(true);
  // The icon again on the open line: the card, and the line stays open.
  v.pressX = right - 6;
  v.click(`rhead:${key}`, cx);
  expect(v.detailsOpen).toBe(true);
  expect(v.lineIsOpen(key, false)).toBe(true);
  // A press on another item while open closes the card and leaves that item alone.
  const md = v.rows().find((r) => r.kind === "md" && partOf(r, key));
  if (md) {
    v.click(md.key, cx);
    expect(v.detailsOpen).toBe(false);
  }
  // A keyboard press (no position) on the line toggles the line.
  v.pressX = null; v.mouseX = null;
  v.click(`rhead:${key}`, cx);
  expect(v.lineIsOpen(key, false)).toBe(false);
});

test("Turn card: i opens it beside the selected turn's line, brings that line on screen first, and opens upward when the line sits low", async () => {
  const { v, cx } = await pane(fixture());
  // Short closed rows (Shorten long messages), so the made-up 120 px row sizes below match
  // the rows' shapes.
  v.prefs = { ...v.prefs, truncate: true };
  const turns = v.current().turns.filter((x) => x.done);
  const t = turns[turns.length - 2];
  const key = `0:${t.n}`;
  v.width = 380;
  v.sel = key;
  const rows = v.rows();
  v.rowsMemo = rows;
  // A closed turn: the anchor is its row; an open one: its line.
  expect(v.detailsAnchor(key)).toBe(key);
  // Off screen: i asks the list to bring the row on screen.
  const i = rows.findIndex((r) => r.key === key);
  v.viewRange = [i + 1, i + 3];
  v.scrollTo = null;
  v.key(keyEv("i"), cx);
  expect(v.detailsOpen).toBe(true);
  expect(v.scrollTo).toMatchObject({ key, how: "top" });
  v.action("escape", cx);
  // On screen near the top: no scroll, and the card opens down.
  v.viewRange = [i, i + 4];
  v.scrollTo = null;
  v.key(keyEv("i"), cx);
  expect(v.scrollTo).toBe(null);
  expect(v.detailsDir(key, t)).toBe("down");
  // Low in the pane: up.
  v.sizesMemo = rows.map(() => 120);
  v.listH = 600;
  v.viewRange = [Math.max(0, i - 4), i + 1];
  expect(i).toBeGreaterThanOrEqual(4);
  {
    expect(v.detailsDir(key, t)).toBe("up");
    H.rec = []; v.rowItem(theme, v.rows().find((r) => r.key === key), true); const c = rec; H.rec = null;
    expect(c.some((e) => e[0] === "anchor" && e[1] === "bottom_right")).toBe(true);
  }
  v.action("escape", cx);
  // An open turn anchors to its line.
  v.open = new Set([key]);
  v.rowsMemo = v.rows();
  expect(v.detailsAnchor(key)).toBe(`rhead:${key}`);
  // The card's width keeps its left edge in the pane.
  expect(v.cardW()).toBeLessThanOrEqual(Math.min(380 - 32, v.prose()) + 8);
  expect(v.cardH(t)).toBeGreaterThan(100);
});

// ---- round 3: D1 ----------------------------------------------------------------------------

test("D1: LATEST UPDATE draws in muted, or foreground where muted is faint; the chat look has no FINAL REPLY or YOU label", async () => {
  const { v, cx } = await pane(fixture("--extra", "1", "--latest"));
  const t = v.current().turns.find((x) => x.latest && x.latest !== v.replyText(x));
  v.open = new Set([`0:${t.n}`]);
  v.toggleLine(`0:${t.n}`);
  v.width = 380;
  const colourOf = (calls, text) => {
    const i = calls.findIndex(([n, x]) => n === "child" && x === text);
    for (let j = i - 1; j >= 0 && j > i - 8; j--) if (calls[j][0] === "text_color") return calls[j][1];
    return null;
  };
  let calls = frame(v, cx);
  for (const label of ["LATEST UPDATE"]) expect(colourOf(calls, label)).toBe(theme.muted);
  expect(calls.some(([n, x]) => n === "child" && (x === "FINAL REPLY" || x === "YOU" || x === "USER"))).toBe(false);
  // A theme whose muted reads under 4.5:1 on the card: foreground.
  const faint = { ...theme, muted: "#5a5a5a" };
  const real = theme.muted;
  try {
    Object.assign(theme, faint);
    calls = frame(v, cx);
    for (const label of ["LATEST UPDATE"]) expect(colourOf(calls, label)).toBe(theme.foreground);
  } finally { theme.muted = real; }
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.contrast[0]).toMatch(/ card label muted \([\d.]+ on raised\) /);
});

test("the Jump to latest pill, the rail card, the Turn card, the ? sheet and toasts have an opaque fill, at rest and under the pointer", async () => {
  const { v } = await pane(fixture("--only", "2"));
  // Graphite and paper give hover with alpha, and a theme may give popover so.
  for (const th of [
    { ...theme, background: "#1d1f22", popover: "#25272b", hover: "#ffffff0e" },
    { ...theme, background: "#f7f7f5", popover: "#ffffff", hover: "#0000000c" },
    { ...theme, background: "#1d1f22", popover: "#25272bcc", hover: "#ffffff0e" },
  ]) {
    const rest = v.solidFill(th);
    // The pill, the rail card and the ? sheet take their own fill (ui.js floatStyle, in
    // test/float-contrast.test.js), opaque like the fill under the pointer and the edge.
    const float = v.floatLook(th);
    const hover = float.hover;
    for (const c of [rest, float.fill, hover, float.edge]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    // The pill: the opaque fill, and the opaque hover fill in its hover style.
    H.rec = []; v.pillView(th); const pc = rec; H.rec = null;
    expect(pc.some((e) => e[0] === "bg" && e[1] === float.fill)).toBe(true);
    // The stub applies a hover style as it is described, so its fill is recorded too.
    expect(pc).toContainEqual(["bg", hover]);
    expect(pc.some((e) => e[0] === "bg" && String(e[1]).length === 9)).toBe(false);
    // The ? sheet and a toast.
    H.rec = []; v.keySheetView(th); const kc = rec; H.rec = null;
    expect(kc.some((e) => e[0] === "bg" && e[1] === rest)).toBe(true);
    v.toast = { text: "x", at: 1 };
    H.rec = []; v.toastView(th); const tc = rec; H.rec = null;
    v.toast = null;
    // A toast's fill is its own (toastStyle), a step further from the background, and opaque
    // like its edge, even where the theme gives popover with alpha.
    const fills = tc.filter((e) => e[0] === "bg" || e[0] === "border_color").map((e) => e[1]);
    expect(fills.length).toBe(2);
    for (const c of fills) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(fills[0]).not.toBe(rest);
    // The Turn card, opened by i or the pointer on the info icon.
    const turn = v.current().turns.find((x) => x.done);
    H.rec = []; v.detailsCard(th, turn); const dc = rec; H.rec = null;
    expect(dc.some((e) => e[0] === "bg" && e[1] === rest)).toBe(true);
    expect(dc.some((e) => e[0] === "bg" && e[1] === th.popover)).toBe(th.popover === rest);
  }
  // An opaque popover over an opaque background is itself.
  expect(v.solidFill({ ...theme, background: "#1d1f22", popover: "#25272b" })).toBe("#25272b");
  // The rail card.
  expect(method("railCardView")?.text).toContain(".bg(f.fill)");
});

// ---- round 3: B4 hardening -----------------------------------------------------------------

test("B4: a clipboard write that throws says Couldn't copy and marks nothing copied", async () => {
  const { v, cx } = await quotePane("--langs");
  const key = v.sel;
  cx.write_to_clipboard = () => { throw new Error("no pasteboard"); };
  v.copyReply(key, cx);
  expect(v.toast).toMatchObject({ text: "Couldn't copy", icon: "circle-x" });
  expect(v.copied).toBe(null);
  // A code block's Copy, through the same path.
  const t = v.current().turns.find((x) => segments(v.replyText(x)).some((g) => g.kind === "code"));
  const i = segments(v.replyText(t)).findIndex((g) => g.kind === "code");
  v.toast = null;
  v.click(`cc:0:${t.n}:${i}`, cx);
  expect(v.toast.text).toBe("Couldn't copy");
  expect(v.copied).toBe(null);
  // And a write that works marks it copied.
  cx.write_to_clipboard = (x) => { cx.clip = x; };
  v.copyReply(key, cx);
  expect(v.copied?.id).toBe(`reply:${key}`);
});

test("B4: while an editor has the keyboard, navigation keys are the editor's; Esc and s still return", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  v.toggleSelect(key, cx);
  editors.at(-1).handlers.focus();
  expect(v.editorFocused).toBe(true);
  for (const k of ["down", "up", "j", "k", "g", "home", "end", "enter", "space", "[", "]", "/", "t", "a", "c"]) {
    v.key(keyEv(k), cx);
    expect(v.sel, k).toBe(key);
    expect(v.selecting, k).toBe(key);
    expect(v.filtering, k).toBe(false);
  }
  expect(log.filter((x) => x[0] === "run" || x[0] === "clipboard")).toEqual([]);
  v.key(keyEv("escape"), cx);
  expect(v.selecting).toBe(null);
  expect(v.open.has(key)).toBe(true);
  // s also returns.
  v.toggleSelect(key, cx);
  editors.at(-1).handlers.focus();
  v.key(keyEv("s"), cx);
  expect(v.selecting).toBe(null);
});

test("opening a card brings its last part on screen, then its head; closing scrolls only to the row", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--latest", "--langs"));
  const calls = [];
  v.scroll = { scroll_to_bottom() {}, scroll_to_item(i, how) { calls.push([i, how]); } };
  v.render(cx);
  cx.flush();
  calls.length = 0;
  const key = v.turnKeys(v.rows()).at(-3);
  v.toggle(key, cx);
  // The scroll waits while the card's parts are still to be measured (issue 131)...
  expect(v.probeDue().length).toBeGreaterThan(0);
  v.render(cx);
  cx.flush();
  expect(calls).toEqual([]);
  expect(v.scrollTo).toMatchObject({ key, how: "card" });
  // ...and runs once they are.
  v.probeDue = () => [];
  v.render(cx);
  cx.flush();
  const rows = v.rows();
  const head = rows.findIndex((r) => r.key === key);
  let last = head;
  while (last + 1 < rows.length && rows[last + 1].kind !== "head" && rows[last + 1].kind !== "turn" && rows[last + 1].kind !== "spacer" && rows[last + 1].kind !== "wrow") last++;
  expect(rows[head].kind).toBe("head");
  expect(rows[last].kind).toBe("copy");
  expect(calls).toEqual([[last, "top"], [head, "top"]]);
  calls.length = 0;
  v.toggle(key, cx);
  v.render(cx);
  cx.flush();
  expect(calls).toEqual([[v.rows().findIndex((r) => r.key === key), "top"]]);
});

test("the Quote button in Select view quotes what ⌘C copied and leaves the keyboard with the editor", async () => {
  const { v, cx } = await quotePane();
  const key = v.sel;
  v.toggleSelect(key, cx);
  const reply = v.replyText(v.findTurn(key));
  cx.clip = reply.split(/\s+/).slice(2, 5).join(" ");
  const order = [];
  const focus = v.h.focus;
  v.h.focus = () => { order.push("panel focus"); };
  const hit = v.barHit;
  v.barHit = () => "quote";
  try {
    v.editorFocused = true;
    v.click(`cp:${key}`, cx);
    expect(order).toEqual([]);
    cx.flush();
    await settleCx(cx);
    expect(v.lastQuote).toMatchObject({ source: "selection", via: "button", pasted: true });
  } finally { v.h.focus = focus; v.barHit = hit; }
});

test("pasted images: tiles over the message at any width, decoded on first draw, and one click on a tile opens the review", async () => {
  const { v, cx } = await pane(fixture("--extra", "2", "--images"));
  const turns = v.current().turns.filter((t) => t.images.length);
  expect(turns.map((t) => t.images.map((i) => i.n))).toEqual([[1], [2, 3], [4]]);
  expect(turns.every((t) => /^[0-9a-f-]{36}$/.test(t.imgLine))).toBe(true);
  expect(turns[2].prompt).toBe("[Image #4]");
  const two = turns[1];
  const key = `0:${two.n}`;
  // A row of tiles over the bubble: a third of the widest bubble high (56 to 120 px), and a gap.
  for (const [w, size] of [[240, 58], [380, 91], [640, 120]]) {
    v.width = w;
    expect(thumbSize(w)).toBe(size);
    expect(v.shape(two).thumbs).toBe(true);
    expect(v.shape(two).height - v.shape({ ...two, images: [] }).height).toBe(size + ROW.GAP);
  }
  v.width = 380;
  // Nothing is decoded until a row with images is drawn; then one prompt at a time.
  expect(v.imgs?.size ?? 0).toBe(0);
  for (let i = 0; i < 40 && !(turns.every((t) => v.imgState(t) === "ok")); i++) {
    v.render(cx); cx.flush();
    await new Promise((r) => setTimeout(r, 20));
  }
  for (const t of turns) expect(v.imgState(t)).toBe("ok");
  const f = v.imgFile(two, 0);
  expect(f).toEqual({ i: 0, path: `data/agent-threads/images/f/${two.imgLine}-0.png`, w: 300, h: 600 });
  expect(existsSync(join(app, f.path))).toBe(true);
  expect(v.imgFile(two, 1)).toMatchObject({ w: 400, h: 400 });
  // Tiles take their image's shape: a tall one is 0.75 of the height wide, a square one square.
  const L = v.tileLayout(two);
  expect(L.tiles).toEqual([{ i: 0, w: 68, x: 0 }, { i: 1, w: 91, x: 74 }]);
  expect(L.more).toBe(0);
  // At rest the meta line and tiles are an item of their own over the row (wtop), and the
  // two add up to the row's shape.
  v.fitKey = null;
  let rows = v.rows();
  const at = (k) => rows.findIndex((r) => r.key === k);
  expect(rows[at(`imgs:${key}`)]).toMatchObject({ kind: "wtop", turnKey: key });
  expect(rows[at(`imgs:${key}`) + 1]).toMatchObject({ kind: "turn", key, split: true });
  expect(v.height(rows[at(`imgs:${key}`)]) + v.height(rows[at(key)])).toBe(v.shape(two).height);
  // One click on the second tile at rest opens the review at that image. The turn is
  // selected and stays closed, and nothing else changes.
  v.bodyW = 380;
  v.sel = null;
  overlays.length = 0;
  v.pressX = 380 - ROW.PAD_X - 10; // inside the right-hand tile
  v.click(`imgs:${key}`, cx);
  expect(overlays).toHaveLength(1);
  expect(overlays[0]).toMatchObject({ mod: "agent-threads", kind: "dialog", width: 1, height: 1, props: { gallery: { at: 1, title: `#${two.n}` } } });
  expect(overlays[0].props.gallery.images.map((x) => [x.path, x.w, x.h])).toEqual([[f.path, 300, 600], [v.imgFile(two, 1).path, 400, 400]]);
  expect(v.sel).toBe(key);
  expect(v.open.has(key)).toBe(false);
  // The reading panel's copy of the turn: its prompt with the labels, the reply, the stats
  // and the bubble's colours, and the panel shown (settings.json viewerReply).
  const vt = overlays[0].props.gallery.turn;
  expect(overlays[0].props.gallery.panel).toBe(true);
  expect(vt).toMatchObject({ n: two.n, agent: false, who: "User", running: false, md: v.replyText(two), copy: v.replyText(two), stats: v.statsFull(two), caption: v.captionParts(two), size: 14 });
  expect(vt.prompt).toContain("[Image #2] [Image #3]");
  expect(vt.fill).toBe(v.bubbleLook(theme, false).style.fill);
  v.prefs = { ...v.prefs, viewerReply: false };
  overlays.length = 0;
  v.pressX = 380 - ROW.PAD_X - 10;
  v.click(`imgs:${key}`, cx);
  expect(overlays[0].props.gallery.panel).toBe(false);
  v.prefs = { ...v.prefs, viewerReply: true };
  // A press beside the tiles opens the turn, as a press on the rest of its row does.
  overlays.length = 0;
  v.pressX = 40;
  v.click(`imgs:${key}`, cx);
  expect(overlays).toHaveLength(0);
  expect(v.open.has(key)).toBe(true);
  // Open: the tiles over the message, and a tile still opens the review in one click. No
  // larger image shows inside the turn.
  rows = v.rows();
  expect(at(`imgs:${key}`)).toBe(at(key) + 1);
  expect(rows[at(`imgs:${key}`)].kind).toBe("imgs");
  expect(at(`you:${key}`)).toBe(at(`imgs:${key}`) + 1);
  expect(v.height(rows[at(`imgs:${key}`)])).toBe(8 + 91);
  v.pressX = 380 - ROW.PAD_X - 10;
  v.click(`imgs:${key}`, cx);
  expect(overlays).toHaveLength(1);
  expect(overlays[0].props.gallery.at).toBe(1);
  expect(v.open.has(key)).toBe(true);
  expect(v.rows().some((r) => r.kind === "img")).toBe(false);
  // Beside the tiles of an open turn: it stays open and selected.
  v.pressX = 40;
  v.click(`imgs:${key}`, cx);
  expect(v.open.has(key)).toBe(true);
  expect(overlays).toHaveLength(1);
  // Drawn rows and cards hold image elements with the cached paths.
  H.rec = [];
  v.render(cx);
  const drawn = rec; H.rec = null;
  expect(drawn.some(([n]) => n === "size_full")).toBe(true);
});

// A running turn with pasted images (what the owner saw in Codex: the tiles came only once
// the turn ended). Its meta line and tiles are an item of their own over the running row, and
// a press on a tile opens the message's images full window.
test("a running turn shows its pasted images, and a tile opens the viewer", async () => {
  const { v, cx } = await pane(fixture("--extra", "2", "--images"));
  const s = v.current();
  const two = s.turns.find((t) => t.images.length === 2);
  const last = s.turns.at(-1);
  Object.assign(last, { images: two.images, imgLine: two.imgLine, done: false });
  v.unshape(last);
  s.version++;
  v.width = 380;
  v.sel = null; v.fitKey = null;
  const key = `0:${last.n}`;
  let rows = v.rows();
  const at = (k) => rows.findIndex((r) => r.key === k);
  expect(rows[at(`imgs:${key}`)]).toMatchObject({ kind: "wtop", turnKey: key });
  expect(rows[at(`imgs:${key}`) + 1]).toMatchObject({ kind: "wrow", key, split: true });
  // The tiles are 91 px at 380 px, at the top of the row; the row under them starts at its
  // bubble, 6 px down.
  expect(v.height(rows[at(`imgs:${key}`)])).toBe(ROW.PAD_T + 91);
  const wrow = rows[at(key)];
  expect(v.shape(last, true).thumbs).toBeUndefined();
  expect(v.height(wrow)).toBe(v.shape(last, true).height - ROW.PAD_T + ROW.GAP);
  // Decoded on first draw, as in a finished turn.
  for (let i = 0; i < 40 && v.imgState(last) !== "ok"; i++) {
    v.render(cx); cx.flush();
    await new Promise((r) => setTimeout(r, 20));
  }
  expect(v.imgState(last)).toBe("ok");
  H.rec = [];
  draw(v, cx);
  const drawn = rec; H.rec = null;
  expect(drawn.some(([n]) => n === "size_full")).toBe(true);
  expect(state.shared["threads.debug"].t4.detail.some((d) => d.startsWith(`wtop#${last.n} tiles 2`))).toBe(true);
  // Selected, it is the working card, still under its tiles, 24 px shorter than one with no tiles.
  v.sel = key; v.fitKey = null;
  rows = v.rows();
  const card = rows[at(key)];
  expect(card).toMatchObject({ kind: "working", split: true });
  expect(rows[at(key) - 1].kind).toBe("wtop");
  const g = v.workingGeom(last);
  expect(v.estimate(card)).toBe(6 + v.youHeight(v.workYou(card)) + 6 + 16 + 6 + 24 + 6 + g.note * 20 + 10);
  draw(v, cx);
  // A press beside the tiles selects the turn; one on the second tile opens the viewer at it.
  overlays.length = 0;
  v.sel = null;
  v.bodyW = 380;
  v.pressX = 40;
  v.click(`imgs:${key}`, cx);
  expect(overlays).toHaveLength(0);
  expect(v.sel).toBe(key);
  v.pressX = 380 - ROW.PAD_X - 10;
  v.click(`imgs:${key}`, cx);
  expect(overlays).toHaveLength(1);
  expect(overlays[0]).toMatchObject({ kind: "dialog", width: 1, height: 1, props: { gallery: { at: 1, title: `#${last.n}` } } });
  expect(overlays[0].props.gallery.images).toHaveLength(2);
  // No image tile is drawn larger under a running turn.
  expect(v.rows().some((r) => r.kind === "img")).toBe(false);
  // Once it ends it is a closed row, and its tiles stay an item of their own over it.
  last.done = true; v.unshape(last); s.version++; v.fitKey = null;
  rows = v.rows();
  expect(rows[at(key) - 1].kind).toBe("wtop");
  expect(rows[at(key)]).toMatchObject({ kind: "turn", split: true });
  expect(rows[at(key)].shape.thumbs).toBe(true);
});

test("tiles that do not fit the widest bubble end in +N", () => {
  const sq = { w: 400, h: 400 };
  const L = tileRow([sq, sq, sq, sq, sq], 380);
  expect(L.tiles.map((c) => c.i)).toEqual([0, 1]);
  expect(L.more).toBe(3);
  expect(L.width).toBeLessThanOrEqual(bubbleMax(380));
  expect(tileRow([null], 240).tiles).toEqual([{ i: 0, w: 58, x: 0 }]);
});

test("a session over several days draws a day band per day, with its shown turns counted", async () => {
  // Four turns 12 hours apart from 1 Nov 09:12 UTC span three local days in any time zone.
  const { v, cx } = await pane(fixture("--only", "4", "--gap", "43200"));
  draw(v, cx);
  const days = v.rows().filter((r) => r.kind === "day");
  expect(days.length).toBeGreaterThan(1);
  expect(days.reduce((n, r) => n + r.count, 0)).toBe(v.turnKeys(v.rows()).length);
  for (const r of days) {
    expect(r.name).toMatch(/^(Today|Yesterday|[A-Z][a-z]+day \d{1,2} [A-Z][a-z]{2})$/);
    expect(v.height(r)).toBe(46);
  }
  expect(state.shared["threads.debug"].t4.rows.filter((x) => x === "day").length).toBe(days.length);
  // A search shows no day bands.
  v.query = "turn"; draw(v, cx);
  expect(v.rows().some((r) => r.kind === "day")).toBe(false);
});

// ---- two Claude terminals that share a transcript folder --------------------------------

test("each terminal in a shared folder binds its own session, whichever file is newer", async () => {
  const f = sharedFolder();
  f.record(5101, SESSION_A);
  f.record(5102, SESSION_B);
  H.hcBy = { t3c: fg(5101, f.cwd), t3b: fg(5102, f.cwd) };
  const c = sharedState(f, "t3c");
  await looked(c.v);
  expect(c.v.current().file).toEndWith(`${SESSION_A}.jsonl`);
  expect(c.v.res.guess).toBe(false);
  expect(shownPrompts(c.v)).toEqual(["Prompt in session A"]);
  const b = sharedState(f, "t3b");
  await looked(b.v);
  expect(b.v.current().file).toEndWith(`${SESSION_B}.jsonl`);
  // With the record unread, --resume on its command line names the session too.
  delete recordFiles[join(f.home, "sessions/5101.json")];
  hcBy.t3c = fg(5101, f.cwd, ["claude", "--resume", SESSION_A]);
  const again = sharedState(f, "t3c");
  await looked(again.v);
  expect(again.v.res.guess).toBe(false);
  expect(shownPrompts(again.v)).toEqual(["Prompt in session A"]);
  H.hcBy = {};
  H.recordFiles = {};
});

test("a resume in the other terminal does not move a pane to its session", async () => {
  const f = sharedFolder();
  f.record(5101, SESSION_A);
  f.record(5102, SESSION_B);
  H.hcBy = { t3c: fg(5101, f.cwd), t3b: fg(5102, f.cwd) };
  const { v, cx } = sharedState(f, "t3c");
  await looked(v);
  // The other terminal restarts: its old record goes, then a new pid records the same session.
  execFileSync("rm", [join(f.home, "sessions/5102.json")]);
  delete recordFiles[join(f.home, "sessions/5102.json")];
  v.resolve(cx);
  await looked(v);
  expect(shownPrompts(v)).toEqual(["Prompt in session A"]);
  f.record(5103, SESSION_B);
  hcBy.t3b = fg(5103, f.cwd, ["claude", "--resume", SESSION_B]);
  v.resolve(cx);
  await looked(v);
  expect(shownPrompts(v)).toEqual(["Prompt in session A"]);
  // Even a look that cannot read this terminal's record keeps what it was told.
  delete recordFiles[join(f.home, "sessions/5101.json")];
  v.resolve(cx);
  await looked(v);
  expect(shownPrompts(v)).toEqual(["Prompt in session A"]);
  H.hcBy = {};
  H.recordFiles = {};
});

// claude attach <id|name> writes no session record: the background session's own record names
// it, so the pane binds exactly, even from another folder.
test("claude attach binds the claude --bg session its record names", async () => {
  const f = sharedFolder();
  // The background session's record: its process (this one, alive), kind "bg".
  writeFileSync(join(f.home, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, kind: "bg", sessionId: SESSION_A, name: "Fix the cart", cwd: f.cwd }));
  H.hcBy = { t3c: fg(5199, "/tmp/threads-elsewhere", ["claude", "attach", "cart"]) };
  const c = sharedState(f, "t3c");
  await looked(c.v);
  expect(c.v.current().file).toEndWith(`${SESSION_A}.jsonl`);
  expect(c.v.res.guess).toBe(false);
  expect(c.v.res.via).toBe("attach");
  expect(c.v.res.tried.some((x) => x.what === "Background session it attached to" && x.ok)).toBe(true);
  // A name no live background session has: no exact bind.
  H.hcBy = { t3c: fg(5199, f.cwd, ["claude", "attach", "nothing-like-it"]) };
  const d = sharedState(f, "t3c");
  await looked(d.v);
  expect(d.v.res.via).not.toBe("attach");
  expect(d.v.res.tried.some((x) => x.what === "Background session it attached to" && !x.ok)).toBe(true);
  H.hcBy = {};
  H.recordFiles = {};
});

// Plain codex with Codex's app-server daemon: the daemon holds the rollout, the terminal's
// process holds none, and the pane binds through the daemon (THREADS_CODEX_DAEMONS points
// locate.sh at the stand-in daemon only).
test("plain codex binds the session Codex's daemon holds for its folder", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "threads-cx-cwd-")));
  const sessions = realpathSync(mkdtempSync(join(tmpdir(), "threads-cx-sessions-")));
  const id = "00000000-0000-4000-8000-0000000000c7";
  const client = spawn("bash", ["-c", 'exec -a codex sleep 30'], { cwd, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1200));
  const ts = new Date().toISOString();
  const file = join(sessions, `rollout-2026-11-12T09-25-46-${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ timestamp: ts, type: "session_meta", payload: { id, timestamp: ts, cwd, originator: "codex-tui" } })}\n`);
  const daemon = spawn("bash", ["-c", `exec 3<"${file}"; exec -a "codex app-server --listen unix:// --managed-daemon" sleep 30`], { stdio: "ignore" });
  const keep = process.env.THREADS_CODEX_DAEMONS;
  const path = process.env.PATH;
  const tools = procTools();
  tools.add(client, { name: "codex", cwd });
  tools.add(daemon, { files: [file] });
  try {
    await new Promise((r) => setTimeout(r, 400));
    process.env.PATH = tools.path;
    process.env.THREADS_CODEX_DAEMONS = String(daemon.pid);
    H.hcBy = { t5: JSON.stringify({ foreground: { name: "codex", argv: ["codex"], pid: client.pid, cwd }, cwd }) };
    H.state = {
      terminals: [{ address: "t5", status: "idle", cwd }],
      panes: [{ pane: "pt5", tab: "A", terminal: "t5", cwd }, { pane: "pm", tab: "A", terminal: null, mod: "agent-threads" }],
      props: { terminal: "t5", debug: true }, shared: {},
    };
    const v = new Threads();
    v.init(state.props, makeCx());
    await looked(v);
    expect(v.res.kind).toBe("found");
    expect(v.res.via).toBe("daemon");
    expect(v.res.guess).toBe(false);
    expect(v.current().file).toBe(file);
    const steps = v.res.tried.map((x) => [x.what, x.ok]);
    expect(steps).toContainEqual(["Session file the process has open", false]);
    expect(steps).toContainEqual(["Session file the Codex daemon has open", true]);
  } finally {
    if (keep === undefined) delete process.env.THREADS_CODEX_DAEMONS; else process.env.THREADS_CODEX_DAEMONS = keep;
    process.env.PATH = path;
    client.kill();
    daemon.kill();
    H.hcBy = {};
  }
});

// ---- a turn cut off, and answered on the next row ----------------------------------------

test("a row cut off shows Answered in #N, goes there, and search finds the answer from it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-cut-"));
  const file = join(dir, "f.jsonl");
  const line = (o) => JSON.stringify({ isSidechain: false, timestamp: new Date(Date.parse("2026-11-01T09:00:00Z") + 60000 * ++line.n).toISOString(), uuid: `u${line.n}`, ...o });
  line.n = 0;
  const user = (content) => line({ type: "user", origin: { kind: "human" }, message: { role: "user", content } });
  const said = (id, text, model = "claude-opus-5-5", stop = "end_turn") => line({ type: "assistant", message: { id, model, role: "assistant", content: [{ type: "text", text }], stop_reason: stop } });
  writeFileSync(file, `${[
    user("What is a walrus?"),
    said("m0", "No response requested.", "<synthetic>", "stop_sequence"),
    user("You were restarted, carry on"),
    said("m1", "A walrus is a large marine mammal with tusks."),
    user("And an otter?"),
    said("m2", "A small one."),
  ].join("\n")}\n`);
  const { v, cx } = await pane(file);
  const [cut, answer, other] = v.current().turns;
  expect(cut.answeredIn).toBe(2);
  expect(cut.errors).toEqual(["No response requested."]);
  expect([v.shape(cut).reply].flat().join(" ")).toBe("Answered in #2");
  expect(v.shape(cut).tone).toBe("note");
  expect(v.failed(cut)).toBe(false);
  expect(v.noReplyText(cut)).toBe("Answered in #2. This turn itself ended with: No response requested.");
  // Open, the note goes to the answer.
  v.goToAnswer(cut);
  expect(v.sel).toBe("0:2");
  expect(v.scrollTo).toEqual({ key: "0:2", how: "center", flash: true });
  const listed = (q) => { v.query = q; return v.rows().filter((r) => r.kind === "turn").map((r) => r.turn.n); };
  // The answer's words list the row cut off, and its words list the answer.
  expect(listed("marine mammal")).toEqual([1, 2]);
  expect(listed("walrus?")).toEqual([1, 2]);
  expect(listed("otter")).toEqual([3]);
  // The count is the selection's place among the matches, from the newest (TRD-37): the
  // answer, #2, is the newer of the two; under 420 px, the place alone.
  v.query = "marine mammal";
  expect(v.filterCount()).toBe("1 of 2");
  v.query = "";
  draw(v, cx);
  expect(reply(answer)).toStartWith("A walrus");
  expect(reply(other)).toBe("A small one.");
});

// ---- the settings card's keys (issue 104): Tab, Shift-Tab, Enter and Space, and the ring ----

const tabEv = (shift = false) => ({ key: "tab", keystroke: shift ? "shift-tab" : "tab", modifiers: { shift, control: false, alt: false, platform: false, function: false } });
const stopsOf = (v) => { cardOf(v); return v.cardStops.map((s) => s.id); };
const ringed = (c) => idsIn(c).filter((id) => ownOf(c, id).some((e) => e[0] === "top" && e[1] === -3) && ownOf(c, id).some((e) => e[0] === "border_color" && e[1] === theme.accent));
const pressKey = (v, cx, key, extra = {}) => { let stopped = 0; v.key({ ...keyEv(key), ...extra }, { ...cx, stop_propagation() { stopped++; } }); return stopped; };
async function cardPane() {
  const r = await pane(fixture("--extra", "4", "--agents"));
  r.v.width = 545; r.v.paneW = 573; r.v.rootH = 700;
  r.v.action("settings", r.cx);
  return r;
}
const SWATCHES = (key) => ["slate", "plum", "blue", "purple", "teal", "green", "amber", "rose", "gray", "plain"].map((n) => `th-${key}-${n}`);

test("card keys: Tab goes through every control of the card in the order they are drawn, section by section", async () => {
  const { v } = await cardPane();
  expect(stopsOf(v)).toEqual(["th-set-close",
    "th-textSize-minus", "th-textSize-plus", ...SWATCHES("bubbleColor"), "th-set-truncate", "th-set-time",
    "th-set-agents", "th-set-agent-rail", ...SWATCHES("agentBubbleColor"), "th-set-senders",
    "th-rail-left", "th-rail-right", "th-set-hints", "th-set-status",
    "th-set-links", "th-set-quote", "th-set-copy", "th-set-server", "th-set-reset", "th-set-keys"]);
  v.prefs = { ...v.prefs, truncate: true };
  const all = stopsOf(v);
  expect(all.slice(all.indexOf("th-set-truncate"), all.indexOf("th-set-time") + 1))
    .toEqual(["th-set-truncate", "th-promptLines-minus", "th-promptLines-plus", "th-replyLines-minus", "th-replyLines-plus", "th-set-time"]);
});

test("card keys: the Link rules page goes Back, Close, then each rule's Edit, Delete and switch, Add rule, Copy path; an open rule's controls sit in its place", async () => {
  const { v } = await rulesPane();
  try {
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close",
      "th-rule-edit-btn-1", "th-rule-delete-btn-1", "th-rule-on-1", "th-rule-edit-btn-2", "th-rule-delete-btn-2", "th-rule-on-2",
      "th-rule-add", "th-set-copy", "th-set-keys"]);
    v.openRule(1);
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close",
      "th-rule-edit-btn-1", "th-rule-delete-btn-1", "th-rule-on-1",
      "th-rule-type-change", "th-rule-f-name", "th-rule-f-description", "th-rule-f-pattern", "th-rule-reference", "th-rule-f-url", "th-rule-f-example",
      "th-rule-open", "th-rule-keep", "th-rule-discard", "th-rule-up", "th-rule-dup", "th-rule-delete",
      "th-set-copy", "th-set-keys"]);
    v.closeRule();
    v.openRule(null);
    const s = stopsOf(v);
    expect(s.slice(s.indexOf("th-rule-on-2") + 1, s.indexOf("th-set-copy")))
      .toEqual(["th-rule-type-custom", "th-rule-type-ticket", "th-rule-type-pull-request", "th-rule-f-name", "th-rule-f-description", "th-rule-f-pattern", "th-rule-reference", "th-rule-f-url", "th-rule-f-example", "th-rule-keep", "th-rule-discard"]);
    v.closeRule();
    // No rules: the examples' Use buttons, then Add rule.
    v.applyPrefs(JSON.stringify({ textSize: 15, links: [] }));
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close", "th-rule-use-ticket", "th-rule-use-pull-request", "th-rule-add", "th-set-copy", "th-set-keys"]);
  } finally { done(v); }
});

// The card's parts that are not columns report their heights (cardCol); each handler
// carries the part's key: its column's path, a slash, its kid's place, a dot, its place in
// what the kid returned, a colon and the first control it holds. A column that is a kid is
// at its column's path, a slash and its kid's place.
// A section's heading is its first part.
const cardLeaf = (p) => { const s = p.split("/"); return s.length === 3 && /^0\./.test(s[2]) ? 16 : 28; };
const cardWithCx = (v, cx) => { H.rec = []; v.settingsCard(theme, cx); const c = rec; H.rec = null; return c; };
const sizeHandlers = (c) => Object.fromEntries(c.filter((e) => e[0] === "on_size_change" && e[1]?.cardPath).map((e) => [e[1].cardPath, e[1]]));
const parentOf = (p) => p.slice(0, p.lastIndexOf("/"));
const rankOf = (p) => { const [n, j] = p.split("/").at(-1).split(":")[0].split("."); const [a, m] = n.split("-"); return Number(a) * 1000 + Number(m ?? 0) * 10 + Number(j ?? 0); };
// The rows of a frame as drawn: each part that is not a column is leaf(key) tall, and a
// column (the page's rows at its key included) its padding top and bottom (pad(path)), its
// parts and its gaps (gap(path)). The parts report their heights, then the rows theirs.
// Returns the heights by key and path, and parts(path).
function feedSizes(c, cx, leaf, gap, pad = () => 0) {
  const fns = sizeHandlers(c);
  const leaves = Object.keys(fns);
  const cols = new Set();
  for (const l of leaves) for (let q = parentOf(l); q; q = q.includes("/") ? parentOf(q) : "") cols.add(q);
  const parts = (P) => [...leaves.filter((l) => parentOf(l) === P), ...[...cols].filter((q) => q.includes("/") && parentOf(q) === P)].sort((a, b) => rankOf(a) - rankOf(b));
  const H = {};
  const height = (p) => {
    if (H[p] != null) return H[p];
    if (!cols.has(p)) return (H[p] = leaf(p));
    const ks = parts(p);
    return (H[p] = 2 * pad(p) + ks.reduce((s, k) => s + height(k), 0) + gap(p) * Math.max(0, ks.length - 1));
  };
  for (const l of leaves) fns[l]({ width: 400, height: height(l) }, cx);
  for (const q of cols) height(q);
  return { H, parts };
}
// A page's rows: 16 px above and below, sections 20 px apart; inside, gap(path).
const rowsGap = (inner) => (p) => (p.includes("/") ? inner(p) : 20);
const rowsPad = (inner) => (p) => (p.includes("/") ? inner(p) : 16);
// Measures a card page with feedSizes, reports the rows' height, and draws it once more.
function measureCard(v, cx, key, leaf, gap, pad = () => 0) {
  const r = feedSizes(cardWithCx(v, cx), cx, leaf, rowsGap(gap), rowsPad(pad));
  onOf(cardWithCx(v, cx), `th-set-rows-${key}`, "on_size_change")({ height: r.H[key], width: 400 }, cx);
  cardWithCx(v, cx);
  return { ...r, rowsH: r.H[key] };
}

test("card ring: a move to a control out of view scrolls the card to show it in full; one in view, or in the head or foot, scrolls nothing", async () => {
  const { v, cx } = await cardPane();
  try {
    v.rootH = 600;
    const handle = v.cardScrolls.main;
    // Every row 28 px and every heading 16; a section's parts 4 px apart.
    const { H, parts, rowsH } = measureCard(v, cx, "main", cardLeaf, () => 4);
    const top = parts("main");
    const place = v.cardPlace("main");
    expect(place.viewH).toBeLessThan(rowsH);
    // By hand: Text size sits under the first heading; Copy path under the File heading, after
    // five sections and their 20 px gaps; Reset after the seven (the server's is the seventh).
    const before = (n) => 16 + top.slice(0, n).reduce((s, k) => s + H[k] + 20, 0);
    const at = (id) => v.ringSpan(v.cardRoot, v.cardStops.findIndex((s) => s.id === id));
    expect(at("th-textSize-minus")).toEqual([16 + 16 + 4, 16 + 16 + 4 + 28]);
    expect(at("th-set-copy")).toEqual([before(5) + 16 + 4, before(5) + 16 + 4 + 28]);
    expect(at("th-set-reset")).toEqual([before(7), before(7) + 28]);
    expect(at("th-set-close")).toBeNull();
    expect(at("th-set-keys")).toBeNull();
    // Tab through every control and back: after each move the control shows in full, and the
    // card moves only when it did not.
    const toast = v.toast;
    const ids = v.cardStops.map((s) => s.id);
    let moves = 0;
    for (const shift of [...ids.map(() => false), ...ids.map(() => true)]) {
      const was = place.y;
      const asked = handle.asked.length;
      pressKey(v, cx, "tab", tabEv(shift));
      cardWithCx(v, cx);
      cx.flush(0);
      const span = at(v.cardRing);
      if (!span) { expect([v.cardRing, handle.asked.length]).toEqual([v.cardRing, asked]); continue; }
      expect([v.cardRing, span[0] >= place.y && span[1] <= place.y + place.viewH]).toEqual([v.cardRing, true]);
      const shown = span[0] >= was && span[1] <= was + place.viewH;
      expect([v.cardRing, handle.asked.length - asked]).toEqual([v.cardRing, shown ? 0 : 1]);
      if (!shown) moves++;
    }
    expect(moves).toBeGreaterThan(1);
    expect(v.toast).toBe(toast);
    // The debug report says where the view is and where the ringed control is in the rows.
    v.report();
    const card = state.shared["threads.debug"].t4.settingsCard;
    expect(card.view).toEqual({ y: place.y, h: place.viewH });
    expect(card.ringAt).toEqual(at(v.cardRing));
    v.cardRing = "th-set-close";
    v.report();
    expect(state.shared["threads.debug"].t4.settingsCard.ringAt).toBeNull();
  } finally { done(v); }
});

// A card in a 600 px pane, measured, whose ring then moves to Copy path while the height of
// the section before it is not known: the scroll to it waits. feed() reports that height.
async function waitingReveal() {
  const { v, cx } = await cardPane();
  v.rootH = 600;
  const handle = v.cardScrolls.main;
  const { H, parts, rowsH } = measureCard(v, cx, "main", cardLeaf, () => 4);
  // The Link rules row, in the fourth section.
  const gone = parts(parts("main")[3])[1];
  delete v.cardSizes[gone];
  delete v.cardSlots[sizeHandlers(cardWithCx(v, cx))[gone].cardSlot];
  const was = v.cardPlace("main").y;
  v.ringTo("th-set-copy");
  const asked = handle.asked.length;
  cardWithCx(v, cx);
  cx.flush(0);
  expect(handle.asked.length).toBe(asked);
  expect(v.ringShow).toBeTruthy();
  const feed = () => sizeHandlers(cardWithCx(v, cx))[gone]({ width: 400, height: H[gone] }, cx);
  return { v, cx, handle, feed, rowsH, was };
}

test("card ring: a scroll waiting for heights is dropped by the wheel, the scroll keys, another page, closing the card, or 250 ms", async () => {
  const drops = {
    wheel: (v, cx) => onOf(cardWithCx(v, cx), "th-set-rows-main", "on_scroll_wheel")({ delta: { y: -40 }, position: { x: 1, y: 1 } }, cx),
    keys: (v, cx) => v.action("settingsScroll:down", cx),
    page: (v, cx) => { v.setPage = "links"; cardWithCx(v, cx); v.setPage = "main"; },
    time: () => setSystemTime(new Date(Date.now() + 300)),
  };
  for (const [name, drop] of Object.entries(drops)) {
    const { v, cx, handle, feed } = await waitingReveal();
    try {
      drop(v, cx);
      if (name !== "page") cardWithCx(v, cx);
      expect([name, v.ringShow]).toEqual([name, null]);
      const asked = handle.asked.length;
      feed();
      cardWithCx(v, cx);
      cx.flush(0);
      expect([name, handle.asked.length]).toEqual([name, asked]);
      expect(v.cardRing).toBe("th-set-copy");
    } finally { setSystemTime(); done(v); }
  }
  // Closing the card drops it too.
  const { v } = await waitingReveal();
  try {
    v.closeSettings();
    expect(v.ringShow).toBeNull();
  } finally { done(v); }
  // Under 250 ms it still waits, and scrolls once the height comes.
  const w = await waitingReveal();
  try {
    setSystemTime(new Date(Date.now() + 200));
    cardWithCx(w.v, w.cx);
    expect(w.v.ringShow).toBeTruthy();
    const asked = w.handle.asked.length;
    w.feed();
    cardWithCx(w.v, w.cx);
    w.cx.flush(0);
    expect(w.handle.asked.length).toBe(asked + 1);
  } finally { setSystemTime(); done(w.v); }
});

test("card ring: a scroll waits for a height not yet measured, a new height asks for a redraw only while one waits, and the card is asked for the mark the reveal chose", async () => {
  const { v, cx, handle, feed, rowsH, was } = await waitingReveal();
  try {
    let notes = 0;
    cx.notifyHook = () => notes++;
    // Waiting: the missing height arrives and asks for a redraw; that draw scrolls.
    feed();
    expect(notes).toBe(1);
    const place = v.cardPlace("main");
    const asked = handle.asked.length;
    cardWithCx(v, cx);
    const span = v.ringSpan(v.cardRoot, v.cardStops.findIndex((s) => s.id === "th-set-copy"));
    const r = cardReveal(span[0], span[1], was, rowsH, place.viewH);
    expect(r).not.toBeNull();
    cx.flush(0);
    expect(handle.asked.length).toBe(asked + 1);
    expect(handle.asked.at(-1)).toBe(1 + r.mark);
    expect(cardMarks(rowsH)[r.mark]).toBe(r.y + place.viewH - 1);
    expect(place.y).toBe(r.y);
    expect(v.ringShow).toBeNull();
    // Nothing waits now: a changed height is kept, and asks for no redraw.
    const fns = sizeHandlers(cardWithCx(v, cx));
    notes = 0;
    const k = Object.keys(fns).find((p) => p.split("/").length === 3);
    fns[k]({ width: 400, height: 99 }, cx);
    expect(v.cardSizes[k]).toBe(99);
    expect(notes).toBe(0);
  } finally { done(v); }
});

test("card ring: on a rules page the card scrolls to a control inside an open rule, not to the rule's top", async () => {
  const { v, cx } = await rulesPane();
  try {
    v.rootH = 560;
    v.openRule(null);
    const handle = v.cardScrolls.links;
    const { rowsH } = measureCard(v, cx, "links", () => 28, () => 10);
    const place = v.cardPlace("links");
    const at = (id) => v.ringSpan(v.cardRoot, v.cardStops.findIndex((s) => s.id === id));
    // Keep rule is one 28 px row of the open rule, found inside it.
    const keep = at("th-rule-keep");
    expect(keep[1] - keep[0]).toBe(28);
    expect(keep[0]).toBeGreaterThan(at("th-rule-type-custom")[0]);
    expect(at("th-rule-f-example")[0]).toBeGreaterThan(at("th-rule-f-url")[0]);
    expect(rowsH).toBeGreaterThan(place.viewH + 200);
    // Shift-Tab from no ring goes to the last control (? keybindings, in the foot), then back up.
    for (let i = 0; i < 40 && v.cardRing !== "th-rule-keep"; i++) { pressKey(v, cx, "tab", tabEv(true)); cardWithCx(v, cx); cx.flush(0); }
    expect(v.cardRing).toBe("th-rule-keep");
    expect(keep[0] >= place.y && keep[1] <= place.y + place.viewH).toBe(true);
    for (const id of ["th-rule-f-name", "th-rule-type-custom"]) {
      for (let i = 0; i < 40 && v.cardRing !== id; i++) { pressKey(v, cx, "tab", tabEv(true)); cardWithCx(v, cx); cx.flush(0); }
      const s = at(id);
      expect([id, s[0] >= place.y && s[1] <= place.y + place.viewH]).toEqual([id, true]);
    }
    expect(handle.asked.length).toBeGreaterThan(1);
  } finally { done(v); }
});

test("a new sender rule, from a template's Use or from Add rule, scrolls the card to its first line with no ring; a rule opened in place does not", async () => {
  for (const press of ["th-sender-use-colon", "th-rule-add", "th-sender-1"]) {
    const { v, cx } = await sendersPane();
    try {
      v.width = 545; v.paneW = 573; v.rootH = 560;
      measureCard(v, cx, "senders", () => 40, () => 10);
      const handle = v.cardScrolls.senders;
      const place = v.cardPlace("senders");
      expect(place.y).toBe(0);
      expect(v.cardRing).toBe(null);
      onOf(cardWithCx(v, cx), press, "on_click")({}, cx);
      const asked = handle.asked.length;
      measureCard(v, cx, "senders", () => 40, () => 10);
      cx.flush(0);
      const first = v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit));
      const rule = v.ringSpan(v.cardRoot, first, 0, true);
      if (press === "th-sender-1") {
        // Opened in place, at the top: nothing moves.
        expect([press, handle.asked.length, place.y]).toEqual([press, asked, 0]);
        continue;
      }
      // The rule opened under five rules and a template, out of view. It is taller than the
      // view, so the card scrolls it to the top: its first line ("New rule from ..." or "New
      // rule, not kept yet", 11 px in) and as much under it as fits.
      expect(rule[0]).toBeGreaterThan(place.viewH);
      expect(rule[0]).toBeLessThan(v.ringSpan(v.cardRoot, first)[0]);
      expect(rule[1] - rule[0]).toBeGreaterThan(place.viewH);
      expect([press, handle.asked.length - asked]).toEqual([press, 1]);
      expect([press, place.y >= rule[0] && place.y <= rule[0] + 11]).toEqual([press, true]);
    } finally { done(v); }
  }
});

test("on the Link rules page, Add rule scrolls the card to the new rule's first line too", async () => {
  const many = Array.from({ length: 6 }, (_x, i) => ({ name: `Rule ${i + 1}`, pattern: `R${i + 1}-(\\d+)`, url: `https://r.example/${i + 1}/$1`, example: `See R${i + 1}-4.` }));
  const { v, cx } = await rulesPane(many);
  try {
    v.width = 545; v.paneW = 573; v.rootH = 560;
    measureCard(v, cx, "links", () => 40, () => 10);
    const handle = v.cardScrolls.links;
    const place = v.cardPlace("links");
    onOf(cardWithCx(v, cx), "th-rule-add", "on_click")({}, cx);
    const asked = handle.asked.length;
    measureCard(v, cx, "links", () => 40, () => 10);
    cx.flush(0);
    const first = v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit));
    const rule = v.ringSpan(v.cardRoot, first, 0, true);
    expect(rule[0]).toBeGreaterThan(place.viewH);
    expect(handle.asked.length - asked).toBe(1);
    expect(place.y <= rule[0] + 11 && rule[0] + 27 <= place.y + place.viewH).toBe(true);
  } finally { done(v); }
});

test("a new rule's scroll shows its first line even when the view is shorter than the rule", async () => {
  // The rule's length, and its first control's.
  let top = 0;
  let ctrl = 0;
  {
    const { v, cx } = await sendersPane();
    try {
      v.width = 545; v.paneW = 573; v.rootH = 560;
      onOf(cardWithCx(v, cx), "th-sender-use-colon", "on_click")({}, cx);
      measureCard(v, cx, "senders", () => 40, () => 10);
      const first = v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit));
      const [a, b] = v.ringSpan(v.cardRoot, first, 0, true);
      top = b - a;
      const [c, d] = v.ringSpan(v.cardRoot, first);
      ctrl = d - c;
    } finally { done(v); }
  }
  expect(top).toBeGreaterThan(ctrl + 20);
  const { v, cx } = await sendersPane();
  try {
    v.width = 545; v.paneW = 573;
    // A pane whose card view is between the two.
    let h = 150;
    for (; h < 900; h++) { v.rootH = h; cardWithCx(v, cx); const w = v.cardPlace("senders").viewH; if (w > ctrl + 4 && w < top - 30) break; }
    expect(h).toBeLessThan(900);
    measureCard(v, cx, "senders", () => 40, () => 10);
    const place = v.cardPlace("senders");
    onOf(cardWithCx(v, cx), "th-sender-use-colon", "on_click")({}, cx);
    measureCard(v, cx, "senders", () => 40, () => 10);
    cx.flush(0);
    const first = v.cardStops.findIndex((x) => x.id === v.editorFirst(v.ruleEdit));
    const rule = v.ringSpan(v.cardRoot, first, 0, true);
    // The rule's first line in view: the view starts at most the rule's 11 px padding below
    // its top (the card scrolls by marks, so it may not land on the top itself).
    expect(place.y).toBeLessThanOrEqual(rule[0] + 11);
    expect(rule[0] + 11 + 16).toBeLessThanOrEqual(place.y + place.viewH);
  } finally { done(v); }
});

// A stand-in for Herdr's layout and size reports, for rows that change. Each part not a
// column has a height of its own (truth, by the part, so parts differ), and a column is its
// padding, parts and gaps, as the card lays it out. frame() draws the card; a part reports
// its height when Herdr would: by "part", only a part new to it or whose height changed (a
// part that moves does not report); by "place", only a place in a column whose height there
// changed (a new part as tall as the one it replaced does not report). The rows report
// their height when it changed. Then the scroll's timers run.
// A part is known by its column, the first control it and the parts built with it hold,
// and its place among those parts (a part with none, by its place in the column).
function herdrStandIn(v, cx, key, by) {
  const partOf = (fn) => {
    const it = fn.cardItem;
    const [col, at] = fn.cardSlot.split("#");
    return it.to > it.from ? `${col}|${v.cardStops[it.from].id}|${Number(at) - it.first}` : `${col}|#${at}`;
  };
  const truth = (fn) => { let n = 7; for (const ch of partOf(fn)) n = (n * 31 + ch.charCodeAt(0)) % 9973; return 20 + (n % 7) * 6; };
  let fns = {};
  const partH = (node, j) => (node.cols[j] ? colH(node.cols[j]) : truth(fns[node.keys[j]]));
  const colH = (node) => 2 * node.pad + node.keys.reduce((s, _k, j) => s + partH(node, j), 0) + node.gap * Math.max(0, node.keys.length - 1);
  const span = (node, i, y = 0) => {
    const it = node.items.find((x) => i >= x.from && i < x.to);
    if (!it) return null;
    let at = y + node.pad;
    for (let j = 0; j < it.first; j++) at += partH(node, j) + node.gap;
    if (it.child) return span(it.child, i, at);
    let end = at;
    for (let j = it.first; j <= it.last; j++) end += partH(node, j) + (j < it.last ? node.gap : 0);
    return [at, end];
  };
  const seen = new Map();
  let rows = null;
  const frame = () => {
    for (let n = 0; n < 3; n++) {
      const c = cardWithCx(v, cx);
      fns = sizeHandlers(c);
      for (const fn of Object.values(fns)) {
        const h = truth(fn);
        const id = by === "part" ? partOf(fn) : fn.cardSlot;
        if (seen.get(id) !== h) { seen.set(id, h); fn({ width: 400, height: h }, cx); }
      }
      const h = colH(v.cardRoot);
      if (rows !== h) { rows = h; onOf(c, `th-set-rows-${key}`, "on_size_change")({ height: h, width: 400 }, cx); }
      cx.flush(0);
    }
  };
  // Where the control with the ring is in the rows as drawn.
  const ringTruth = () => { fns = sizeHandlers(cardWithCx(v, cx)); return span(v.cardRoot, v.cardStops.findIndex((s) => s.id === v.cardRing)); };
  return { frame, ringTruth };
}

test("card ring: after an open rule above or below the ring closes, or one opened from an example, on both rule pages, the control's place matches the rows as drawn and shows in the view", async () => {
  for (const by of ["part", "place"]) {
    for (const kind of ["links", "senders"]) {
      for (const where of ["above", "below", "example"]) {
        const { v, cx } = kind === "links" ? await rulesPane() : await sendersPane();
        const name = `${by} ${kind} ${where}`;
        try {
          v.rootH = 420;
          const edit = (n) => (kind === "links" ? `th-rule-edit-btn-${n}` : `th-sender-edit-btn-${n}`);
          const use = kind === "links" ? "th-rule-use-ticket" : "th-sender-use-brackets";
          const back = { above: "th-rule-add", below: edit(1), example: use }[where];
          if (where === "example") v.applyPrefs(JSON.stringify({ textSize: 15, [kind]: [] }));
          const { frame, ringTruth } = herdrStandIn(v, cx, kind, by);
          frame();
          // Above: the ring on Add rule, under the list, and the first rule opens in its place.
          // Below: the ring on the first rule's Edit, and the second rule opens in its place.
          // Example: no rules, the ring on the first example's Use, pressed.
          v.ringTo(back);
          frame();
          if (where === "example") pressKey(v, cx, "enter");
          else v.openRule(where === "above" ? 0 : 1, null, null, kind);
          frame();
          expect([name, Boolean(v.ruleEdit)]).toEqual([name, true]);
          const place = v.cardPlace(kind);
          const inView = () => { const s = v.cardView().ringAt; return Boolean(s) && s[0] >= place.y && s[1] <= place.y + place.viewH; };
          expect([name, v.cardView().ringAt]).toEqual([name, ringTruth()]);
          expect([name, inView()]).toEqual([name, true]);
          // Down through the open rule, so the card scrolls with it.
          for (let i = 0; i < 6; i++) { pressKey(v, cx, "tab", tabEv(false)); frame(); }
          expect([name, v.cardView().ringAt, inView()]).toEqual([name, ringTruth(), true]);
          v.closeRule();
          frame();
          expect([name, v.cardRing]).toEqual([name, back]);
          expect([name, v.cardView().ringAt]).toEqual([name, ringTruth()]);
          expect([name, inView()]).toEqual([name, true]);
        } finally { done(v); }
      }
    }
  }
});

test("card ring: when a rule closes and the rows get shorter, the card's place stays inside them, and the next scroll starts from there", async () => {
  for (const back of ["th-set-copy", "th-set-close"]) {
    const { v, cx } = await rulesPane();
    try {
      v.rootH = 700;
      const handle = v.cardScrolls.links;
      const { frame, ringTruth } = herdrStandIn(v, cx, "links", "part");
      frame();
      // The ring on Copy path, near the rows' end, or on Close, in the head; a rule opens
      // above, the ring goes to Copy path, so the card is at the end of the longer rows, and
      // back. Closing the rule takes the ring back there.
      v.ringTo(back);
      frame();
      v.openRule(0);
      frame();
      v.ringTo("th-set-copy");
      frame();
      const place = v.cardPlace("links");
      const long = v.cardBody.h;
      expect(long).toBeGreaterThan(place.viewH);
      expect(place.y).toBeGreaterThan(0);
      v.ringTo(back);
      frame();
      v.closeRule();
      frame();
      // Shorter now: the place is no further than the new end, and the report says so.
      const end = Math.max(0, v.cardBody.h - place.viewH);
      expect([back, v.cardBody.h < long, v.cardRing]).toEqual([back, true, back]);
      expect([back, v.cardView().view.y]).toEqual([back, place.y]);
      expect([back, place.y >= 0 && place.y <= end]).toEqual([back, true]);
      const s = v.cardView().ringAt;
      expect([back, s]).toEqual([back, ringTruth()]);
      if (s) expect([back, s[0] >= place.y && s[1] <= place.y + place.viewH]).toEqual([back, true]);
      // The next moves are worked out from that place.
      for (let i = 0; i < 4; i++) {
        const was = place.y;
        const asked = handle.asked.length;
        pressKey(v, cx, "tab", tabEv(back === "th-set-copy"));
        cardWithCx(v, cx);
        const span = ringTruth();
        cx.flush(0);
        const r = span ? cardReveal(span[0], span[1], was, v.cardBody.h, place.viewH) : null;
        expect([back, v.cardRing, handle.asked.slice(asked)]).toEqual([back, v.cardRing, r ? [1 + r.mark] : []]);
        expect([back, v.cardRing, place.y]).toEqual([back, v.cardRing, r ? r.y : was]);
        frame();
      }
    } finally { done(v); }
  }
});

test("card ring: Space on Shorten long messages adds its line steppers, and Tab goes on through them and on, each shown where it is drawn", async () => {
  for (const by of ["part", "place"]) {
    const { v, cx } = await cardPane();
    try {
      v.rootH = 600;
      const { frame, ringTruth } = herdrStandIn(v, cx, "main", by);
      frame();
      const place = v.cardPlace("main");
      const check = (what) => {
        const s = v.cardView().ringAt;
        expect([by, what, v.cardRing, s]).toEqual([by, what, v.cardRing, ringTruth()]);
        if (s) expect([by, what, v.cardRing, s[0] >= place.y && s[1] <= place.y + place.viewH]).toEqual([by, what, v.cardRing, true]);
      };
      const tab = (shift = false) => { pressKey(v, cx, "tab", tabEv(shift)); frame(); check(shift ? "shift-tab" : "tab"); };
      for (let i = 0; i < 14; i++) tab();
      expect(v.cardRing).toBe("th-set-truncate");
      pressKey(v, cx, "space");
      frame();
      check("space");
      expect([v.prefs.truncate, v.cardRing]).toEqual([true, "th-set-truncate"]);
      const after = ["th-promptLines-minus", "th-promptLines-plus", "th-replyLines-minus", "th-replyLines-plus", "th-set-time", "th-set-agents", "th-set-agent-rail", "th-agentBubbleColor-slate"];
      const spans = { "th-set-truncate": v.cardView().ringAt };
      for (const id of after) { tab(); expect(v.cardRing).toBe(id); spans[id] = v.cardView().ringAt; }
      // Each stepper is found in its own row, 4 px under the one before.
      expect(spans["th-promptLines-minus"][0]).toBe(spans["th-set-truncate"][1] + 4);
      expect(spans["th-promptLines-plus"]).toEqual(spans["th-promptLines-minus"]);
      expect(spans["th-replyLines-minus"][0]).toBe(spans["th-promptLines-minus"][1] + 4);
      expect(spans["th-set-time"][0]).toBe(spans["th-replyLines-minus"][1] + 4);
      // Back up to the switch, off again, and on down past where the steppers were.
      for (let i = 0; i < after.length; i++) tab(true);
      expect(v.cardRing).toBe("th-set-truncate");
      pressKey(v, cx, "space");
      frame();
      check("space off");
      expect(v.prefs.truncate).toBe(false);
      for (const id of ["th-set-time", "th-set-agents", "th-set-agent-rail"]) { tab(); expect(v.cardRing).toBe(id); }
    } finally { done(v); }
  }
});

test("card keys: Tab and Shift-Tab move one ring round the card, the pane keeps the keyboard, and nothing else appears", async () => {
  const { v, cx } = await cardPane();
  const ids = stopsOf(v);
  const before = strsOf(cardOf(v));
  expect(ringed(cardOf(v))).toEqual([]); // opening the card shows no ring
  const toasts = v.toast;
  const f0 = focusCalls;
  expect(pressKey(v, cx, "tab", tabEv())).toBe(1);
  expect(v.cardRing).toBe(ids[0]);
  const c = cardOf(v);
  expect(ringed(c)).toEqual([ids[0]]);
  // The ring: 2 px of the accent, 3 px outside the control, round its corners.
  for (const x of [["absolute"], ["top", -3], ["left", -3], ["right", -3], ["bottom", -3], ["border_2"], ["border_color", theme.accent]]) expect(ownOf(c, ids[0])).toContainEqual(x);
  // Nothing but the ring: the same words, no toast, no new element besides the ring.
  expect(strsOf(c)).toEqual(before);
  expect(v.toast).toBe(toasts);
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.settingsCard.ring).toBe(ids[0]); // for the rig
  pressKey(v, cx, "tab", tabEv());
  expect(v.cardRing).toBe(ids[1]);
  pressKey(v, cx, "tab", tabEv(true));
  pressKey(v, cx, "tab", tabEv(true));
  expect(v.cardRing).toBe(ids.at(-1)); // round the start to the end
  pressKey(v, cx, "tab", tabEv());
  expect(v.cardRing).toBe(ids[0]); // and back
  expect(focusCalls).toBe(f0); // the pane had the keyboard all along
  expect(v.fieldFocused).toBe(null);
  // Shift-Tab with no ring starts at the end.
  v.cardRing = null;
  pressKey(v, cx, "tab", tabEv(true));
  expect(v.cardRing).toBe(ids.at(-1));
  // Ctrl-Tab and Cmd-Tab are Herdr's and the system's.
  v.cardRing = null;
  expect(pressKey(v, cx, "tab", { modifiers: { ...tabEv().modifiers, control: true } })).toBe(0);
  expect(pressKey(v, cx, "tab", { modifiers: { ...tabEv().modifiers, platform: true } })).toBe(0);
  expect(v.cardRing).toBe(null);
  // With the card shut Tab is not the pane's.
  v.closeSettings();
  expect(pressKey(v, cx, "tab", tabEv())).toBe(0);
  expect(v.action("ring:next", cx)).toBe(false);
});

test("card keys: Enter and Space press the control with the ring, as a click does; without a ring they do what they did", async () => {
  const { v, cx } = await cardPane();
  stopsOf(v);
  v.cardRing = "th-set-truncate";
  const was = Boolean(v.prefs.truncate);
  expect(pressKey(v, cx, "enter")).toBeGreaterThan(0); // the key stops here
  expect(Boolean(v.prefs.truncate)).toBe(!was);
  stopsOf(v);
  pressKey(v, cx, "space");
  expect(Boolean(v.prefs.truncate)).toBe(was);
  expect(v.cardRing).toBe("th-set-truncate");
  // A choice, a stepper and a color dot.
  v.cardRing = "th-rail-left"; stopsOf(v); pressKey(v, cx, "enter");
  expect(v.prefs.railSide).toBe("left");
  const size = v.prefs.textSize;
  v.cardRing = "th-textSize-plus"; stopsOf(v); pressKey(v, cx, "enter");
  expect(v.prefs.textSize).toBe(size + 1);
  v.cardRing = "th-bubbleColor-teal"; stopsOf(v); pressKey(v, cx, "enter");
  expect(v.prefs.bubbleColor).toBe("teal");
  const sw = cardOf(v);
  expect(ringed(sw)).toEqual(["th-bubbleColor-teal"]);
  // Round a dot the ring is a rounded square, so it does not read as the chosen color's ring.
  expect(ownOf(sw, "th-bubbleColor-teal")).toContainEqual(["rounded", 8]);
  // The same press through the command the key runs (how the rig drives it).
  v.cardRing = "th-bubbleColor-rose"; stopsOf(v);
  expect(v.action("ring:press", cx)).toBe(true);
  expect(v.prefs.bubbleColor).toBe("rose");
  // No ring: Enter is the list's and Space scrolls the card; no control on the card is pressed.
  v.cardRing = null;
  const prefs = JSON.stringify(v.prefs);
  pressKey(v, cx, "enter");
  pressKey(v, cx, "space");
  expect(JSON.stringify(v.prefs)).toBe(prefs);
  expect(v.cardRing).toBe(null);
});

test("card keys: a text field takes the keyboard while the ring is on it and hands it back to the pane when Tab leaves; Enter and Space stay the field's", async () => {
  const { v, cx } = await cardPane();
  let fieldFocus = 0;
  v.quoteInput.focus = () => { fieldFocus++; };
  stopsOf(v);
  v.cardRing = "th-set-links";
  pressKey(v, cx, "tab", tabEv());
  expect(v.cardRing).toBe("th-set-quote");
  expect([fieldFocus, v.fieldFocused]).toEqual([1, "quote"]);
  // The field shows it has the keys by its own accent edge, not a second ring.
  const c = cardOf(v);
  expect(ringed(c)).toEqual([]);
  expect(ownOf(c, "th-set-quote")).toContainEqual(["border_color", theme.accent]);
  // Space and Enter are the field's: not pressed, not stopped.
  expect(pressKey(v, cx, "space")).toBe(0);
  expect(pressKey(v, cx, "enter")).toBe(0);
  const f0 = focusCalls;
  pressKey(v, cx, "tab", tabEv());
  expect([v.cardRing, v.fieldFocused, focusCalls]).toEqual(["th-set-copy", null, f0 + 1]);
  pressKey(v, cx, "tab", tabEv(true));
  pressKey(v, cx, "tab", tabEv(true));
  expect([v.cardRing, v.fieldFocused]).toEqual(["th-set-links", null]);
  // A field clicked into: Tab goes on from it.
  v.cardRing = null;
  v.quoteInput.handlers.focus({}, cx);
  stopsOf(v);
  pressKey(v, cx, "tab", tabEv());
  expect([v.cardRing, v.fieldFocused]).toEqual(["th-set-copy", null]);
});

test("card keys: where the ring goes when a press takes its control away (Link rules, Back, Edit, Delete, Undo, Keep, Discard)", async () => {
  const { v, cx } = await rulesPane();
  try {
    v.setPage = "main";
    v.cardRing = "th-set-links"; stopsOf(v);
    pressKey(v, cx, "enter");
    expect([v.setPage, v.cardRing]).toEqual(["links", "th-set-back"]);
    stopsOf(v); pressKey(v, cx, "enter");
    expect([v.setPage, v.cardRing]).toEqual(["main", "th-set-links"]);
    v.setPage = "links";
    // Edit: into the rule, at its first control; Esc back to Edit.
    v.cardRing = "th-rule-edit-btn-1"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.at, v.cardRing]).toEqual([0, "th-rule-type-change"]);
    expect(ringed(cardOf(v))).toEqual(["th-rule-type-change"]);
    pressKey(v, cx, "escape");
    expect([v.ruleEdit, v.settingsOpen, v.cardRing]).toEqual([null, true, "th-rule-edit-btn-1"]);
    // Delete: Undo in its place takes the ring; Undo gives it to the rule's Edit again.
    v.cardRing = "th-rule-delete-btn-1"; stopsOf(v); pressKey(v, cx, "enter");
    await settleAll(cx);
    expect(lastLinks()).toEqual([RULES[1]]);
    expect(v.cardRing).toBe("th-rule-undo");
    expect(ringed(cardOf(v))).toEqual(["th-rule-undo"]);
    stopsOf(v); pressKey(v, cx, "space");
    await settleAll(cx);
    expect(lastLinks()).toEqual(RULES);
    expect(v.cardRing).toBe("th-rule-edit-btn-1");
    // Keep rule: back on the kept rule's Edit. Discard of a new rule: back on Add rule.
    v.cardRing = "th-rule-edit-btn-2"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-keep"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-edit-btn-2"]);
    v.cardRing = "th-rule-add"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.at, v.cardRing]).toEqual([null, "th-rule-type-custom"]);
    v.cardRing = "th-rule-discard"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-add"]);
    // Delete from the open rule: Undo again.
    v.cardRing = "th-rule-edit-btn-2"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-delete"; stopsOf(v); pressKey(v, cx, "enter");
    await settleAll(cx);
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-undo"]);
    // Keep rule that would not run: the ring goes to the field that says why, which takes the keys.
    v.cardRing = "th-rule-add"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-keep"; stopsOf(v); pressKey(v, cx, "enter");
    expect(v.ruleEdit).not.toBe(null);
    expect(v.cardRing).toBe("th-rule-f-pattern");
    expect(v.fieldFocused).toBe("rule-pattern");
  } finally { done(v); }
});

test("card keys: the card closing (x, Esc, ? keybindings, a press elsewhere) drops the ring, and the pane keeps or takes back the keyboard", async () => {
  const { v, cx } = await cardPane();
  v.cardRing = "th-set-close"; stopsOf(v);
  pressKey(v, cx, "enter");
  expect([v.settingsOpen, v.cardRing, v.fieldFocused]).toEqual([false, null, null]);
  // It opens again with no ring.
  v.action("settings", cx);
  expect(v.cardRing).toBe(null);
  v.cardRing = "th-set-keys"; stopsOf(v);
  pressKey(v, cx, "space");
  expect([v.settingsOpen, v.keysOpen, v.cardRing]).toEqual([false, true, null]);
  v.action("keys", cx);
  // Esc from a field: the pane takes the keyboard back.
  v.action("settings", cx);
  v.quoteInput.focus = () => {};
  v.cardRing = "th-set-links"; stopsOf(v);
  pressKey(v, cx, "tab", tabEv());
  expect(v.fieldFocused).toBe("quote");
  const f0 = focusCalls;
  pressKey(v, cx, "escape");
  expect([v.settingsOpen, v.cardRing, v.fieldFocused, focusCalls]).toEqual([false, null, null, f0 + 1]);
  // A press in another pane closes it without taking the keyboard from there.
  v.action("settings", cx);
  v.cardRing = "th-set-agents";
  const f1 = focusCalls;
  onOf(frame(v, cx), "th-set-card", "on_mouse_down_out")({}, cx);
  expect([v.settingsOpen, v.cardRing, focusCalls]).toEqual([false, null, f1]);
});

test("card keys: a pointer press on the card takes the ring away, and a click never shows one", async () => {
  const { v, cx } = await cardPane();
  v.cardRing = "th-set-agents";
  const c = cardOf(v);
  const down = c.find((e) => e[0] === "on_mouse_down" && e[1] === "left" && ownOf(c, "th-set-card").includes(e));
  expect(down).toBeTruthy();
  down.at(-1)({}, cx);
  expect(v.cardRing).toBe(null);
  onOf(cardOf(v), "th-set-truncate", "on_click")({}, cx);
  expect(v.cardRing).toBe(null);
  expect(ringed(cardOf(v))).toEqual([]);
  // A pointer press that opens a rule or deletes one shows no ring either.
  const r = await rulesPane();
  try {
    onOf(cardOf(r.v), "th-rule-edit-btn-1", "on_click")({}, r.cx);
    expect(r.v.cardRing).toBe(null);
    r.v.closeRule();
    onOf(cardOf(r.v), "th-rule-delete-btn-1", "on_click")({}, r.cx);
    await settleAll(r.cx);
    expect(r.v.cardRing).toBe(null);
    expect(ringed(cardOf(r.v))).toEqual([]);
  } finally { done(r.v); }
});

test("card keys: a ring whose control went another way (a file change, a switch) moves to the control now in its place", async () => {
  const { v, cx } = await cardPane();
  v.prefs = { ...v.prefs, truncate: true };
  stopsOf(v);
  v.cardRing = "th-replyLines-plus";
  stopsOf(v);
  v.prefs = { ...v.prefs, truncate: false };
  // This frame draws no ring and takes the control at the ring's place; the next shows it.
  const c = cardOf(v);
  expect(ringed(c)).toEqual([]);
  expect(v.cardRing).toBe("th-set-time");
  expect(ringed(cardOf(v))).toEqual(["th-set-time"]);
  // Drawn with a frame's context, the card asks for the next frame itself.
  v.cardRing = "gone";
  cx.timers = [];
  H.rec = []; v.settingsCard(theme, cx); H.rec = null;
  expect(cx.timers.length).toBe(1);
  cx.timers = [];
});

test("card keys: Change, a type, Move up and Duplicate keep the ring on the open rule", async () => {
  const { v, cx } = await rulesPane();
  try {
    v.cardRing = "th-rule-edit-btn-2"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-type-change"; stopsOf(v); pressKey(v, cx, "enter");
    expect(v.cardRing).toBe("th-rule-type-custom"); // its own type's row
    expect(stopsOf(v)).toContain("th-rule-type-custom");
    v.cardRing = "th-rule-type-ticket"; pressKey(v, cx, "space");
    expect([v.ruleEdit.draft.type, v.cardRing]).toEqual(["ticket", "th-rule-type-change"]);
    // Move up to the top: the button goes, Duplicate beside it takes the ring.
    v.cardRing = "th-rule-up"; stopsOf(v); pressKey(v, cx, "enter");
    await settleAll(cx);
    expect([v.ruleEdit.at, v.cardRing]).toEqual([0, "th-rule-dup"]);
    expect(ringed(cardOf(v))).toEqual(["th-rule-dup"]);
    // Duplicate: the copy opens under it at its first control; Discard goes back where the first opened from.
    stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit.at, v.cardRing]).toEqual([null, "th-rule-type-change"]);
    v.cardRing = "th-rule-discard"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-edit-btn-2"]);
  } finally { done(v); }
});

// The Sender rules page (and its row on the card) take the ring as the Link rules page does.

test("card keys: the Sender rules page goes Back, Close, each rule's Edit, Delete and switch (none on a rule that is not working), each template's Use, Add rule, Copy path; an open rule's controls sit in its place", async () => {
  const { v } = await sendersPane();
  try {
    const rows = (ns) => ns.flatMap((n) => [`th-sender-edit-btn-${n}`, `th-sender-delete-btn-${n}`, ...(n === 3 ? [] : [`th-sender-on-${n}`])]);
    // From line is in use (rule 1 has its text), so two templates are left.
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close", ...rows([1, 2, 3, 4, 5]), "th-sender-use-brackets", "th-sender-use-colon", "th-rule-add", "th-set-copy", "th-set-keys"]);
    // A kept rule found by its pattern: Change, Name, Pattern and its Reference, Example, the buttons.
    v.openRule(1, null, null, "senders");
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close", ...rows([1]),
      "th-sender-type-change", "th-rule-f-name", "th-rule-f-pattern", "th-rule-reference", "th-rule-f-example",
      "th-rule-keep", "th-rule-discard", "th-rule-up", "th-rule-dup", "th-rule-delete",
      ...rows([3, 4, 5]), "th-set-copy", "th-set-keys"]);
    v.closeRule();
    // A new rule, under the list: both types, then Starts with in place of Pattern.
    v.openRule(null, null, null, "senders");
    const s = stopsOf(v);
    expect(s.slice(s.indexOf("th-sender-on-5") + 1, s.indexOf("th-set-copy")))
      .toEqual(["th-sender-type-prefix", "th-sender-type-pattern", "th-rule-f-name", "th-rule-f-prefix", "th-rule-f-example", "th-rule-keep", "th-rule-discard"]);
    v.closeRule();
    // No rules: the examples' Use buttons, then Add rule.
    v.applyPrefs(JSON.stringify({ textSize: 15, senders: [] }));
    expect(stopsOf(v)).toEqual(["th-set-back", "th-set-close", "th-sender-use-brackets", "th-sender-use-from", "th-sender-use-colon", "th-rule-add", "th-set-copy", "th-set-keys"]);
  } finally { done(v); }
});

test("card keys: on Sender rules the ring follows a press the way it does on Link rules (the row, Back, Edit, Change, a type, the switch, Delete, Undo, Keep, Discard, Use)", async () => {
  const { v, cx } = await sendersPane();
  try {
    v.setPage = "main";
    v.cardRing = "th-set-senders"; stopsOf(v);
    pressKey(v, cx, "enter");
    expect([v.setPage, v.cardRing]).toEqual(["senders", "th-set-back"]);
    stopsOf(v); pressKey(v, cx, "space");
    expect([v.setPage, v.cardRing]).toEqual(["main", "th-set-senders"]);
    v.setPage = "senders";
    // Edit: into the rule at Change; Change to its own type's row; the other type folds the
    // rows back, and the ring goes to Change; Esc back to Edit.
    v.cardRing = "th-sender-edit-btn-1"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.at, v.cardRing]).toEqual([0, "th-sender-type-change"]);
    expect(ringed(cardOf(v))).toEqual(["th-sender-type-change"]);
    pressKey(v, cx, "enter");
    expect(v.cardRing).toBe("th-sender-type-prefix");
    expect(stopsOf(v)).toContain("th-sender-type-prefix");
    v.cardRing = "th-sender-type-pattern"; pressKey(v, cx, "space");
    expect([v.ruleEdit.draft.by, v.cardRing]).toEqual(["pattern", "th-sender-type-change"]);
    pressKey(v, cx, "escape");
    expect([v.ruleEdit, v.settingsOpen, v.cardRing]).toEqual([null, true, "th-sender-edit-btn-1"]);
    // The switch: pressed in place.
    v.cardRing = "th-sender-on-1"; stopsOf(v); pressKey(v, cx, "space");
    await settleAll(cx);
    expect(lastSenders()[0].on).toBe(false);
    expect(v.cardRing).toBe("th-sender-on-1");
    // Delete: Undo takes the ring; Undo gives it to the rule's Edit again.
    v.cardRing = "th-sender-delete-btn-2"; stopsOf(v); pressKey(v, cx, "enter");
    await settleAll(cx);
    expect(lastSenders().map((r) => r.name)).toEqual(["Checker", "Broken", "Bare", "Miss"]);
    expect(v.cardRing).toBe("th-rule-undo");
    expect(ringed(cardOf(v))).toEqual(["th-rule-undo"]);
    stopsOf(v); pressKey(v, cx, "enter");
    await settleAll(cx);
    expect(lastSenders().map((r) => r.name)).toEqual(["Checker", "Nightly", "Broken", "Bare", "Miss"]);
    expect(v.cardRing).toBe("th-sender-edit-btn-2");
    // Keep rule: back on the kept rule's Edit. Add rule, then Discard: back on Add rule.
    v.cardRing = "th-sender-edit-btn-4"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-keep"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-sender-edit-btn-4"]);
    v.cardRing = "th-rule-add"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.kind, v.ruleEdit?.at, v.cardRing]).toEqual(["senders", null, "th-sender-type-prefix"]);
    v.cardRing = "th-rule-discard"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit, v.cardRing]).toEqual([null, "th-rule-add"]);
    // Keep rule that would not run: the ring goes to the field that says why, which takes the keys.
    let focused = 0;
    v.senderInputs.prefix.focus = () => { focused++; };
    v.cardRing = "th-rule-add"; stopsOf(v); pressKey(v, cx, "enter");
    v.cardRing = "th-rule-keep"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.kind, v.cardRing, v.fieldFocused, focused]).toEqual(["senders", "th-rule-f-prefix", "rule-sender-prefix", 1]);
    // Shift-Tab out of the field: back to Name, which takes the keys in its place.
    let named = 0;
    v.senderInputs.name.focus = () => { named++; };
    stopsOf(v); pressKey(v, cx, "tab", tabEv(true));
    expect([v.cardRing, v.fieldFocused, named]).toEqual(["th-rule-f-name", "rule-sender-name", 1]);
    pressKey(v, cx, "escape");
    expect([v.ruleEdit, v.settingsOpen]).toEqual([null, true]);
    // No rules: Use opens the example's rule at its first control.
    v.applyPrefs(JSON.stringify({ textSize: 15, senders: [] }));
    v.cardRing = "th-sender-use-from"; stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit?.kind, v.cardRing]).toEqual(["senders", "th-sender-type-prefix"]);
  } finally { done(v); }
});

// TRD-100: on a kept rule, Change opens the two type rows above Name and pushes the fields
// down, so a press aimed at Starts with can land in Name. A press reaches the mod as the
// field's focus event; the ring stayed on the type row, the rows stayed open, and Tab stepped
// from the type row. The rule here is a Duplicate copy, kept, opened again after the page was
// left, with the rows open by Change and the ring on its own type's row.
async function keptCopyPicker(ring = true) {
  const r = await sendersPane();
  const { v, cx } = r;
  onOf(cardOf(v), "th-sender-edit-btn-1", "on_click")({}, cx);
  onOf(cardOf(v), "th-rule-dup", "on_click")({}, cx);
  onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
  await settleAll(cx);
  v.action("settingsPage:main", cx);
  v.action("settingsPage:senders", cx);
  onOf(cardOf(v), "th-sender-edit-btn-2", "on_click")({}, cx);
  v.cardRing = ring ? "th-sender-type-change" : null;
  onOf(cardOf(v), "th-sender-type-change", "on_click")({}, cx);
  expect([v.ruleEdit.at, v.ruleEdit.draft.name, v.ruleEdit.typeOpen, v.cardRing]).toEqual([1, "Checker copy", true, ring ? "th-sender-type-prefix" : null]);
  return r;
}

test("TRD-100: a press in Name of a kept copy with its type rows open folds the rows and takes the ring; with no ring shown, none comes", async () => {
  let { v, cx } = await keptCopyPicker();
  try {
    v.senderInputs.name.handlers.focus({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing, v.fieldFocused]).toEqual([false, "th-rule-f-name", "rule-sender-name"]);
    const c = cardOf(v);
    expect(idsIn(c)).toContain("th-sender-type-change");
    expect(idsIn(c)).not.toContain("th-sender-type-pattern");
  } finally { done(v); }
  ({ v, cx } = await keptCopyPicker(false));
  try {
    v.senderInputs.name.handlers.focus({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing, v.fieldFocused]).toEqual([false, null, "rule-sender-name"]);
  } finally { done(v); }
});

test("TRD-100: after a press in Name folds the type rows, the parts above Starts with are the ones drawn before Change, so a second press at the same place lands in Starts with and takes the keys", async () => {
  const { v, cx } = await keptCopyPicker();
  try {
    // What sits above Starts with in the open rule, as drawn: its ids and its words.
    const above = () => {
      const c = cardOf(v);
      const ids = idsIn(c);
      const strs = strsOf(c);
      return {
        ids: ids.slice(ids.indexOf("th-rule-edit-2"), ids.indexOf("th-rule-f-prefix")),
        strs: strs.slice(strs.indexOf("Type"), strs.lastIndexOf("Starts with")),
      };
    };
    expect(above().ids).toContain("th-sender-type-pattern");
    v.senderInputs.name.handlers.focus({}, cx);
    const folded = above();
    // Before Change: the same rule, opened again with its type on one line.
    v.closeRule();
    onOf(cardOf(v), "th-sender-edit-btn-2", "on_click")({}, cx);
    expect(folded).toEqual(above());
    expect(folded.ids).not.toContain("th-sender-type-pattern");
    // The press where Name was is now in Starts with, which takes the keys and the text.
    v.senderInputs.prefix.handlers.focus({}, cx);
    expect([v.fieldFocused, v.ruleEdit.typeOpen]).toEqual(["rule-sender-prefix", false]);
    typeSender(v, "prefix", "mail from {name}:", cx);
    expect(v.ruleEdit.draft.prefix).toBe("mail from {name}:");
  } finally { done(v); }
});

test("TRD-100: a press in Starts with of a kept copy with its type rows open folds them and takes the ring; a key edits it and Keep rule writes it", async () => {
  const { v, cx } = await keptCopyPicker();
  try {
    v.senderInputs.prefix.handlers.focus({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing, v.fieldFocused]).toEqual([false, "th-rule-f-prefix", "rule-sender-prefix"]);
    typeSender(v, "prefix", "mail from {name}:", cx);
    expect(v.ruleEdit.draft.prefix).toBe("mail from {name}:");
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()[1]).toEqual({ name: "Checker copy", prefix: "mail from {name}:", example: SENDS[0].example });
    expect(lastSenders()[0]).toEqual(SENDS[0]);
  } finally { done(v); }
});

test("TRD-100: Tab steps from the field a press gave the keyboard, not from a ring left on a type row; Shift-Tab goes back", async () => {
  const { v, cx } = await keptCopyPicker();
  try {
    v.senderInputs.name.handlers.focus({}, cx);
    stopsOf(v); pressKey(v, cx, "tab");
    expect([v.cardRing, v.fieldFocused]).toEqual(["th-rule-f-prefix", "rule-sender-prefix"]);
    stopsOf(v); pressKey(v, cx, "tab", tabEv(true));
    expect([v.cardRing, v.fieldFocused]).toEqual(["th-rule-f-name", "rule-sender-name"]);
  } finally { done(v); }
});

test("TRD-100: on Link rules too, Tab steps from a field a press gave the keyboard while the ring is on another control", async () => {
  const { v, cx } = await rulesPane();
  try {
    v.cardRing = "th-rule-edit-btn-1"; stopsOf(v); pressKey(v, cx, "enter");
    expect(v.cardRing).toBe("th-rule-type-change");
    v.ruleInputs.name.handlers.focus({}, cx);
    const s = stopsOf(v);
    const next = s[s.indexOf("th-rule-f-name") + 1];
    expect(next).toMatch(/^th-rule-f-/);
    pressKey(v, cx, "tab");
    expect([v.cardRing, v.fieldFocused]).toEqual([next, `rule-${next.slice(10)}`]);
  } finally { done(v); }
});

test("TRD-100: on a kept link rule with its Change rows open, a press in a field folds the rows and takes a shown ring; with no ring shown, none comes", async () => {
  let { v, cx } = await rulesPane();
  try {
    v.cardRing = "th-rule-edit-btn-2"; stopsOf(v); pressKey(v, cx, "enter");
    stopsOf(v); pressKey(v, cx, "enter");
    expect([v.ruleEdit.at, v.ruleEdit.typeOpen, v.cardRing]).toEqual([1, true, "th-rule-type-custom"]);
    expect(idsIn(cardOf(v))).toContain("th-rule-type-ticket");
    v.ruleInputs.pattern.handlers.focus({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing, v.fieldFocused]).toEqual([false, "th-rule-f-pattern", "rule-pattern"]);
    const c = cardOf(v);
    expect(idsIn(c)).toContain("th-rule-type-change");
    expect(idsIn(c)).not.toContain("th-rule-type-ticket");
    // Tab goes on from the field pressed into.
    const s = stopsOf(v);
    pressKey(v, cx, "tab");
    expect(v.cardRing).toBe(s[s.indexOf("th-rule-f-pattern") + 1]);
  } finally { done(v); }
  ({ v, cx } = await rulesPane());
  try {
    onOf(cardOf(v), "th-rule-edit-btn-2", "on_click")({}, cx);
    onOf(cardOf(v), "th-rule-type-change", "on_click")({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing]).toEqual([true, null]);
    v.ruleInputs.name.handlers.focus({}, cx);
    expect([v.ruleEdit.typeOpen, v.cardRing, v.fieldFocused]).toEqual([false, null, "rule-name"]);
    // A sender field's focus does nothing to an open link rule.
    onOf(cardOf(v), "th-rule-type-change", "on_click")({}, cx);
    v.senderInputs.name.handlers.focus({}, cx);
    expect(v.ruleEdit.typeOpen).toBe(true);
  } finally { done(v); }
});

test("TRD-100: on a new rule, not kept yet, a press in Name leaves its type rows open, on Sender rules and on Link rules", async () => {
  let { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    expect([v.ruleEdit.kind, v.ruleEdit.at]).toEqual(["senders", null]);
    v.senderInputs.name.handlers.focus({}, cx);
    expect(v.fieldFocused).toBe("rule-sender-name");
    const c = cardOf(v);
    expect(idsIn(c)).toContain("th-sender-type-prefix");
    expect(idsIn(c)).toContain("th-sender-type-pattern");
    expect(idsIn(c)).not.toContain("th-sender-type-change");
  } finally { done(v); }
  ({ v, cx } = await rulesPane());
  try {
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    expect([v.ruleEdit.kind, v.ruleEdit.at, v.ruleEdit.touched]).toEqual(["links", null, false]);
    v.ruleInputs.name.handlers.focus({}, cx);
    expect(v.fieldFocused).toBe("rule-name");
    const c = cardOf(v);
    expect(idsIn(c)).toContain("th-rule-type-custom");
    expect(idsIn(c)).toContain("th-rule-type-ticket");
    expect(idsIn(c)).not.toContain("th-rule-type-change");
  } finally { done(v); }
});

test("TRD-100: Tab steps from the quote key field a press gave the keyboard, not from the ring on another control", async () => {
  const { v, cx } = await rulesPane();
  try {
    v.setPage = "main";
    const s = stopsOf(v);
    const at = s.indexOf("th-set-quote");
    expect(at).toBeGreaterThan(2);
    v.cardRing = s[1];
    v.quoteInput.handlers.focus({}, cx);
    expect([v.cardRing, v.fieldFocused]).toEqual([s[1], "quote"]);
    stopsOf(v); pressKey(v, cx, "tab");
    expect([v.cardRing, v.fieldFocused]).toEqual([s[at + 1], null]);
    v.cardRing = s[1];
    v.quoteInput.handlers.focus({}, cx);
    stopsOf(v); pressKey(v, cx, "tab", tabEv(true));
    expect(v.cardRing).toBe(s[at - 1]);
  } finally { done(v); }
});

test("TRD-100: the keyboard alone on a kept copy: Change, its type rows, Tab into Name folds them, Tab to Starts with, a key, Enter keeps it", async () => {
  const { v, cx } = await keptCopyPicker();
  try {
    stopsOf(v); pressKey(v, cx, "tab");
    expect([v.cardRing, v.ruleEdit.typeOpen]).toEqual(["th-sender-type-pattern", true]);
    stopsOf(v); pressKey(v, cx, "tab");
    expect([v.cardRing, v.fieldFocused, v.ruleEdit.typeOpen]).toEqual(["th-rule-f-name", "rule-sender-name", false]);
    stopsOf(v); pressKey(v, cx, "tab");
    expect([v.cardRing, v.fieldFocused]).toEqual(["th-rule-f-prefix", "rule-sender-prefix"]);
    typeSender(v, "prefix", "mail from {name}:", cx);
    v.senderInputs.prefix.handlers.submit({}, cx);
    await settleAll(cx);
    expect(lastSenders()[1].prefix).toBe("mail from {name}:");
    expect(v.cardRing).toBe("th-sender-edit-btn-2");
    // Shift-Tab from Name back into the open rows, and a type chosen there, as before.
    stopsOf(v); pressKey(v, cx, "enter");
    stopsOf(v); pressKey(v, cx, "enter");
    expect([v.cardRing, v.ruleEdit.typeOpen]).toEqual(["th-sender-type-prefix", true]);
    v.cardRing = "th-sender-type-pattern"; stopsOf(v); pressKey(v, cx, "space");
    expect([v.ruleEdit.draft.by, v.ruleEdit.typeOpen, v.cardRing]).toEqual(["pattern", false, "th-sender-type-change"]);
  } finally { done(v); }
});

// ---- the settings card's bound Tab (issue 104): the window takes plain Tab before on_key_down ----

const CARD_BOUND = [
  { keystroke: "tab", action: "agent-threads.ringNext", context: "ThreadsCard" },
  { keystroke: "shift-tab", action: "agent-threads.ringBack", context: "ThreadsCard" },
];

test("card bound keys: Tab and Shift-Tab are bound once for every pane, to the ring's actions, in the card's key context", async () => {
  const a = await cardPane();
  const b = await cardPane();
  b.v.action("settings", b.cx);
  b.v.action("settings", b.cx);
  expect(keyBinds).toEqual([CARD_BOUND]);
  a.v.report();
  expect(state.shared["threads.debug"].t4.settingsCard.keys).toBe(2);
});

test("card bound keys: when init's call throws, a second pane's init asks nothing, the card's first opening installs the keys, and later openings ask nothing", async () => {
  // A fresh copy of the mod, so its keys have not been installed by another test's pane.
  const { default: Fresh } = await import("../mods/agent-threads/main.js?card-keys-retry");
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", transcript: fixture("--extra", "2"), debug: true }, shared: {},
  };
  const v = new Fresh();
  const cx = makeCx();
  const asked = [];
  cx.bind_keys = (list) => { asked.push(list); if (asked.length === 1) throw new Error("not from init"); return list.length; };
  v.init(state.props, cx);
  await settle(v);
  expect(asked).toEqual([CARD_BOUND]);
  // Another Threads pane starts before the card opens: its init does not spend the try.
  const v2 = new Fresh();
  v2.init(state.props, cx);
  await settle(v2);
  expect(asked).toEqual([CARD_BOUND]);
  done(v2);
  v.action("settings", cx);
  expect(asked).toEqual([CARD_BOUND, CARD_BOUND]);
  v.report();
  expect(state.shared["threads.debug"].t4.settingsCard.keys).toBe(2);
  v.action("settings", cx);
  v.action("settings", cx);
  expect(asked).toEqual([CARD_BOUND, CARD_BOUND]);
  done(v);
});

test("card bound keys: the pane's root is the ThreadsCard key context, with the ring's actions, only while the card is open", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const shut = rootOf(v, cx);
  expect(shut.filter((e) => e[0] === "key_context")).toEqual([]);
  expect(actionsOf(shut)).toEqual({});
  v.action("settings", cx);
  const open = rootOf(v, cx);
  expect(open.filter((e) => e[0] === "key_context")).toEqual([["key_context", "ThreadsCard"]]);
  expect(Object.keys(actionsOf(open)).sort()).toEqual(["agent-threads.ringBack", "agent-threads.ringNext"]);
  v.action("settings", cx);
  expect(rootOf(v, cx).filter((e) => e[0] === "key_context")).toEqual([]);
});

test("card bound keys: the bound actions move the ring as Tab and Shift-Tab do in on_key_down, and nothing else appears", async () => {
  const { v, cx } = await cardPane();
  const ids = stopsOf(v);
  const run = (name) => { let stopped = 0, told = 0; actionsOf(rootOf(v, cx))[name]({ action: name }, { ...cx, stop_propagation() { stopped++; }, notify() { told++; } }); return [v.cardRing, stopped, told]; };
  const byKey = (shift) => { pressKey(v, cx, "tab", tabEv(shift)); return v.cardRing; };
  const toast = v.toast;
  expect(run("agent-threads.ringNext")).toEqual([ids[0], 1, 1]);
  expect(run("agent-threads.ringNext")).toEqual([ids[1], 1, 1]);
  expect(run("agent-threads.ringBack")).toEqual([ids[0], 1, 1]);
  expect(run("agent-threads.ringBack")).toEqual([ids.at(-1), 1, 1]);
  const actions = [];
  v.cardRing = null;
  for (const n of ["agent-threads.ringNext", "agent-threads.ringNext", "agent-threads.ringBack", "agent-threads.ringBack"]) actions.push(run(n)[0]);
  const keys = [];
  v.cardRing = null;
  for (const s of [false, false, true, true]) keys.push(byKey(s));
  expect(actions).toEqual(keys);
  expect(v.toast).toBe(toast);
  // A field with the keyboard: the bound Tab takes the ring on out of it, as the key does.
  v.cardRing = "th-set-quote"; v.fieldFocused = "quote";
  expect(run("agent-threads.ringNext")[0]).toBe(ids[ids.indexOf("th-set-quote") + 1]);
  expect(v.fieldFocused).toBeNull();
});

test("card bound keys: the card's fields are kept out of the window's Tab order", async () => {
  const { v } = await cardPane();
  const stops = (c) => c.filter((e) => e[0] === "tab_stop");
  expect(stops(cardOf(v))).toEqual([["tab_stop", false]]); // the quote key field
  const r = await rulesPane();
  try {
    r.v.openRule(1);
    const fields = stopsOf(r.v).filter((id) => id.startsWith("th-rule-f-"));
    expect(fields.length).toBeGreaterThan(1);
    expect(stops(cardOf(r.v))).toEqual(fields.map(() => ["tab_stop", false]));
  } finally { done(r.v); }
});

test("card bound keys: the debug report says where the keyboard is: the pane, a card field, or elsewhere", async () => {
  const { v, cx } = await cardPane();
  const at = () => { v.report(); return state.shared["threads.debug"].t4.keyboard; };
  let focused = true;
  v.h = { focus() {}, is_focused: () => focused };
  expect(at()).toBe("pane");
  focused = false;
  expect(at()).toBe("elsewhere");
  v.quoteInput.handlers.focus(null, cx);
  expect(at()).toBe("field:quote");
  v.quoteInput.handlers.blur(null, cx);
  expect(at()).toBe("elsewhere");
  v.fieldFocused = "rule-name";
  expect(at()).toBe("field:rule-name");
  // A handle without is_focused (an older Herdr) is never read as the pane's.
  v.h = { focus() {} };
  v.fieldFocused = null;
  expect(at()).toBe("elsewhere");
});

// ---- the opening (TRD-94): the pane's first session opens at its end, still ----
// The text a draw gave its elements.
const drawnText = (calls) => calls.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
// Frames until the opening has shown the list (as Herdr draws: timers due, then a draw).
function openFrames(v, cx, n = 300) {
  const frames = [];
  for (let k = 0; k < n && v.openActive(); k++) { cx.flush(16); frames.push(frame(v, cx)); v.report(); }
  return frames;
}

test("the opening: while the session is read there are no rows and no scrolling, only the loading state; a turn whose end is in a later chunk is never running", async () => {
  const { v, cx, go } = await openingPane(endInChunk2(), chunkIn);
  go(chunkIn);
  await until(() => v.current().offset > 0 && v.opening?.peek, "the first chunk");
  const s = v.current();
  expect(s.loaded).toBeFalsy();
  // The first chunk ends inside the turn: it has no end yet, and it is not the running turn.
  expect(s.turns.length).toBe(1);
  expect(s.turns[0].done).toBe(false);
  expect(v.isLive(s, 0, 0)).toBe(false);
  // Nor does the loading state say the agent is working: that waits for the whole read.
  expect(v.openInfo(s).working).toBe(false);
  // Within the quiet time, the background alone (the header says Reading…); then the loading
  // state. No list either way.
  H.lastList = null;
  const painted = v.opening.painted;
  v.opening.painted = false;
  v.opening.at = Date.now();
  expect(drawnText(frame(v, cx)).filter((x) => !/^Reading…/.test(x))).toEqual([]);
  v.opening.painted = painted;
  v.opening.at -= 1000;
  const said = drawnText(frame(v, cx));
  expect(lastList).toBeNull();
  expect(said).toContain("Reading this session");
  expect(said.join("|")).not.toMatch(/No reply yet|Working|Running/);
  // The status row says Reading, with no percentage: the loading state below says how much.
  expect(v.headerText()).toBe("Reading…");
  expect(said.filter((x) => /^Reading…/.test(x))).toEqual(["Reading…"]);
  // A wheel, a key and a press change nothing while it reads.
  const sel = v.sel;
  v.listWheel({ delta: { y: 120 } });
  v.key(keyEv("k"), cx);
  v.click("0:1", cx);
  expect([v.sel, v.follow]).toEqual([sel, true]);
  go(() => false);
  await settle(v);
  openFrames(v, cx);
  expect(v.openActive()).toBe(false);
  expect(s.turns[0].done).toBe(true);
  expect(v.isLive(s, 0, 0)).toBe(false);
});

test("the opening: the list shows at its end, still, with every row shaped (no empty bubbles), and the end held while parts above are measured", async () => {
  H.listWindow = (n) => ({ start: Math.max(0, n - 12), end: n });
  try {
    const { v, cx, go } = await openingPane(busy());
    v.opening.at -= 1000;
    draw(v, cx);
    expect(v.opening.painted).toBe(true);
    go(() => false);
    await settle(v);
    let bottoms = 0;
    const asked = [];
    v.scroll = { scroll_to_bottom() { bottoms++; }, scroll_to_item() {} };
    const frames = [];
    const states = [];
    while (v.openActive() && frames.length < 300) {
      cx.flush(16);
      const b0 = bottoms;
      const hidden = v.current().loaded;
      frames.push(frame(v, cx));
      asked.push(bottoms > b0);
      // Read but not shown yet: still Reading, and no Done (nor any state) before the list.
      if (hidden && v.openActive()) states.push([v.headerText(), v.agentStateNow(), drawnText(frames.at(-1)).includes("Done"), drawnText(frames.at(-1)).includes("Reading…")]);
      v.report();
    }
    expect(states.length).toBeGreaterThan(0);
    for (const x of states) expect(x).toEqual(["Reading…", null, false, true]);
    expect(v.openActive()).toBe(false);
    // The end is asked for in every frame drawn hidden, and in the one that shows the list.
    expect(asked.every(Boolean)).toBe(true);
    // Shown: the state is the agent's again.
    expect(v.agentStateNow()?.word).toBe("Done");
    expect(v.headerText()).not.toBe("Reading…");
    // Every frame before was the list hidden under the loading state.
    for (const f of frames.slice(0, -1)) expect(drawnText(f)).toContain("Reading this session");
    // Shown: built, shaped, at the end, with no blank shape anywhere in the list.
    expect(v.rowJob).toBeNull();
    expect(v.rowsMemo.some((r) => r.shape?.blank)).toBe(false);
    expect(v.bottomShown).toBe(true);
    expect(v.partsWaiting(v.rowsMemo, ...v.viewRange)).toBe(false);
    // Each condition alone holds it back: a part in view unmeasured, the end off screen, or a
    // draw that did not have every row.
    const rows = v.rowsMemo;
    expect(v.openReady(rows)).toBe(true);
    const pw = v.partsWaiting;
    v.partsWaiting = () => true;
    expect(v.openReady(rows)).toBe(false);
    v.partsWaiting = pw;
    v.bottomShown = false;
    expect(v.openReady(rows)).toBe(false);
    v.bottomShown = true;
    const lr = v.lastRange;
    v.lastRange = `${String(lr).split("/")[0]}/${rows.length - 1}`;
    expect(v.openReady(rows)).toBe(false);
    v.lastRange = lr;
    // A rows build still going, a row left with an old shape, a row left to reshape.
    const job = v.rowJob;
    v.rowJob = { made: "up" };
    expect(v.openReady(rows)).toBe(false);
    v.rowJob = job;
    const stale = v.staleRows;
    v.staleRows = [rows.length - 1];
    expect(v.openReady(rows)).toBe(false);
    v.staleRows = stale;
    const left = v.shapeLeft;
    v.shapeLeft = 1;
    expect(v.openReady(rows)).toBe(false);
    v.shapeLeft = left;
    expect(v.openReady(rows)).toBe(true);
    // Parts above the end are still to measure: each frame asks for the end in that frame.
    expect(v.probeLeft).toBeGreaterThan(0);
    expect(v.openHold).toBe(true);
    bottoms = 0;
    for (let k = 0; k < 3; k++) draw(v, cx);
    expect(bottoms).toBe(3);
    expect(v.follow).toBe(true);
    // The frame that finds nothing left still asks: its slots carry the last measures.
    v.probeDue = () => { v.probeLeft = 0; return []; };
    bottoms = 0;
    draw(v, cx);
    expect(bottoms).toBe(1);
    expect(v.openHold).toBe(false);
  } finally { H.listWindow = null; }
});

test("the opening: a scroll up while parts above wait takes the place on screen and keeps it through the next wheels, until they are measured", async () => {
  H.listWindow = (n) => ({ start: Math.max(0, n - 12), end: n });
  try {
    const { v, cx, go } = await openingPane(busy());
    v.opening.at -= 1000;
    draw(v, cx);
    go(() => false);
    await settle(v);
    openFrames(v, cx);
    expect(v.openHold).toBe(true);
    v.listH = 600;
    v.listWheel({ delta: { y: 120 } });
    expect(v.follow).toBe(false);
    expect(v.anchor?.open).toBe(true);
    expect(v.openHold).toBe(false);
    draw(v, cx);
    const a = v.anchor;
    // A place still to take for a new column width (rows: anchorDue) is dropped with the old
    // one (dropAnchor): the wheel's own place is the one held.
    v.anchorDue = true;
    v.listWheel({ delta: { y: 60 } });
    expect(v.anchorDue).toBe(false);
    draw(v, cx);
    // Taken again at the new place, not let go by the wheel.
    expect(v.anchor?.open).toBe(true);
    expect(v.anchor).not.toBe(a);
    expect(v.holdDone()).not.toBe("scroll");
    // A wheel past the one it was taken at does not let it go either (an ordinary anchor goes).
    v.wheelN = v.anchor.wheels + 2;
    expect(v.holdDone()).not.toBe("scroll");
    v.anchor.open = false;
    expect(v.holdDone()).toBe("scroll");
  } finally { H.listWindow = null; }
});

test("the opening: a list ready within the quiet time is shown at once, and the loading state never paints", async () => {
  // Within the quiet time, however long this machine takes: the clock stands still (as in the
  // openTick test below).
  setSystemTime(new Date());
  try {
    const { v, cx, go } = await openingPane(fixture("--extra", "3"));
    go(() => false);
    await settle(v);
    // Drawn hidden under the background alone until what it shows is measured, then shown.
    const said = openFrames(v, cx).flatMap(drawnText);
    expect(v.openActive()).toBe(false);
    expect(v.opening.painted).toBe(false);
    expect(said).not.toContain("Reading this session");
    expect(v.turnKeys(v.rows()).length).toBeGreaterThan(0);
  } finally { setSystemTime(); }
});

test("the opening: the loading state's tokens are the status line's, and the newest prompt from the file's end is the newest one typed", async () => {
  const { v, go } = await openingPane(busy(), chunkIn);
  go(chunkIn);
  await until(() => v.opening?.newest, "the newest prompt");
  const s = v.current();
  expect(s.loaded).toBeFalsy();
  const early = v.opening.newest;
  // The bar never goes back.
  v.openInfo(s);
  const pct = v.opening.pct;
  const off = s.offset;
  s.offset = 1;
  expect(v.openInfo(s).pct).toBe(pct);
  s.offset = off;
  go(() => false);
  await settle(v);
  const { newestPrompt } = await import("../mods/agent-threads/ui.js");
  expect(early).toEqual(newestPrompt(s.turns));
  // The count takes 5 ms a draw (OPEN_COUNT_MS): on a busy machine one draw is not all of it.
  await until(() => v.openInfo(s) && v.opening.v, "the whole count");
  const info = v.openInfo(s);
  expect(info.tokens).toBe(v.statusStats().tokens);
  expect(info.tokens).toBeGreaterThan(0);
  // The status line's own words for them, at a width that has room for its tokens.
  const tokens = statusGroupsForTest(v.statusStats(), 2000).find((g) => g.key === "tokens")?.text ?? "";
  const { openLines } = await import("../mods/agent-threads/ui.js");
  expect(tokens.startsWith(openLines(info)[6].match(/· ([^·]+ tokens)/)[1])).toBe(true);
});

test("the opening: a session whose last turn runs says Working now once read, by the running turn's own test", async () => {
  const { v, cx, go } = await openingPane(fixture("--extra", "3", "--open"));
  go(() => false);
  await settle(v);
  draw(v, cx);
  const s = v.current();
  const last = s.turns.length - 1;
  expect(v.isLive(s, 0, last)).toBe(true);
  expect(v.openInfo(s).working).toBe(true);
  const { openLines } = await import("../mods/agent-threads/ui.js");
  expect(openLines(v.openInfo(s))[4]).toMatch(/ · Working now$/);
});

test("the opening: with nothing left to measure, the frame that shows the list and the one after still ask for the end (their slots carry the last measures)", async () => {
  const { v, cx, go } = await openingPane(fixture("--extra", "3"));
  go(() => false);
  await settle(v);
  v.probeDue = () => { v.probeLeft = 0; return []; };
  v.partsWaiting = () => false;
  let bottoms = 0;
  v.scroll = { scroll_to_bottom() { bottoms++; }, scroll_to_item() {} };
  const asked = [];
  // Frames until one is drawn with the list already shown.
  for (let was = true, k = 0; was && k < 300; k++) {
    cx.flush(16);
    const b0 = bottoms;
    was = v.openActive();
    frame(v, cx);
    asked.push([was, bottoms > b0]);
    v.report();
  }
  expect(v.openActive()).toBe(false);
  // Every frame up to and including the one that showed it, then the next one.
  expect(asked.length).toBeGreaterThanOrEqual(2);
  expect(asked.every(([, b]) => b)).toBe(true);
  expect(asked.at(-1)[0]).toBe(false);
  expect(v.openHold).toBe(false);
});

// The opening ends with any state other than its own once the session is read, failed or gone:
// the status row is the session's again, the agent's state shows, and the list's keys act.
function openEnded(v, cx, text) {
  for (let k = 0; k < 60; k++) { cx.flush(16); const f = frame(v, cx); v.report(); if (k === 59) expect(drawnText(f)).toContain(text); }
  expect(v.openActive()).toBe(false);
  expect(v.headerText()).not.toBe("Reading…");
  expect(v.headerText()).not.toBe("");
  v.filtering = false;
  v.key(keyEv("/"), cx);
  expect(v.filtering).toBe(true);
  v.filtering = false;
}

test("the opening ends when every turn read is hidden (No user messages yet): Done shows, and keys act", async () => {
  const file = fixture("--only", "0", "--agents");
  const { v, cx, go } = await openingPane(file, (v) => v.current()?.offset > 0);
  go((v) => v.current()?.offset > 0);
  await until(() => v.current().offset > 0, "the first chunk");
  expect(v.openActive()).toBe(true);
  // Only agent turns with no reply, and agent messages off: every turn is hidden.
  const s = v.current();
  s.turns = s.turns.filter((t) => t.agent);
  for (const t of s.turns) t.after = [];
  s.version++;
  go(() => false);
  await settle(v);
  expect(v.prefs.agentTurns).toBe(false);
  openEnded(v, cx, "No user messages yet");
  expect(v.counts().hiddenAll).toBeGreaterThan(0);
  expect(v.agentStateNow()).not.toBeNull();
});

test("the opening ends when the session is read with no turns (No turns yet: a new session's first line only)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-open-"));
  const file = join(dir, "e.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "summary", summary: "Made-up cart work", leafUuid: "u0" })}\n`);
  const { v, cx, go } = await openingPane(file);
  expect(v.openActive()).toBe(true);
  go(() => false);
  await settle(v);
  expect(v.current().turns.length).toBe(0);
  openEnded(v, cx, "No turns yet");
  expect(v.headerText()).toBe("0 turns");
});

test("the opening ends when the read fails before any turn (Couldn't read this session, with Retry)", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  H.extractHook = async () => { await gate; return { code: 3, stdout: "", stderr: "made-up failure" }; };
  try {
    const { v, cx } = await openingPane(busy());
    expect(v.openActive()).toBe(true);
    release();
    await until(() => v.current()?.error && !v.reading, "the failed read");
    openEnded(v, cx, "Couldn't read this session");
    expect(v.headerText()).toBe("Read failed");
  } finally { H.extractHook = null; }
});

test("the opening ends when the sessions are dropped and resolving finds none", async () => {
  const { v, cx, go } = await openingPane(busy(), (v) => v.current()?.offset > 0);
  expect(v.openActive()).toBe(true);
  // What a pick leaves (pick: the sessions dropped), then a resolution that found nothing.
  v.resolveGen = (v.resolveGen ?? 0) + 1;
  v.sessions = [];
  v.res = { kind: "none", tried: [], choices: [] };
  go(() => false);
  for (let k = 0; k < 10; k++) { cx.flush(16); frame(v, cx); v.report(); }
  expect(v.headerText()).toBe("No session");
  expect(v.openActive()).toBe(false);
  expect(v.headerText()).not.toBe("Reading…");
  v.filtering = false;
  v.key(keyEv("/"), cx);
  expect(v.filtering).toBe(true);
});

test("the opening: a frame when the quiet time ends paints the loading state, with nothing else asking for one (openTick)", async () => {
  // The quiet time is 300 ms of the clock (OPEN_QUIET_MS), and this test is about what happens
  // inside it and at its end. On the real clock a slow machine took longer than that to open the
  // pane (318 ms, seen in CI), and the quiet time was over before the test looked. So the clock
  // stands still here (setSystemTime; the harness's own waits count rounds, not time) and
  // moves only where the test moves it.
  const t0 = Date.now();
  setSystemTime(new Date(t0));
  try {
    const { v, cx } = await openingPane(busy());
    const o = v.opening;
    // Inside the quiet time: nothing painted yet.
    expect(o.at).toBe(t0);
    expect(o.painted).toBe(false);
    // One timer for the end of the quiet time, and nothing else drawing meanwhile.
    const tick = cx.timers.filter((x) => x.ms === 310);
    expect(tick.length).toBe(1);
    let notified = 0;
    cx.notifyHook = () => { notified++; };
    // A frame 1 ms before its end still paints nothing.
    setSystemTime(new Date(t0 + 299));
    expect(drawnText(frame(v, cx))).not.toContain("Reading this session");
    expect(o.painted).toBe(false);
    // Its end: the timer asks for a frame, and that frame paints the loading state.
    setSystemTime(new Date(t0 + 310));
    cx.timers = cx.timers.filter((x) => x !== tick[0]);
    tick[0].fn(cx);
    expect(notified).toBe(1);
    cx.notifyHook = null;
    expect(drawnText(frame(v, cx))).toContain("Reading this session");
    expect(o.painted).toBe(true);
  } finally { setSystemTime(); }
});

test("the opening: a read started over part way never shows less than was shown (MB with the bar, turns, prompts, tool calls, tokens)", async () => {
  const { openLines } = await import("../mods/agent-threads/ui.js");
  const { v, go } = await openingPane(busy(), (v) => v.current()?.offset > 0 && v.current().turns.length > 3);
  go((v) => v.current()?.offset > 0 && v.current().turns.length > 3);
  await until(() => v.current().offset > 0 && v.current().turns.length > 3, "the first chunks");
  const s = v.current();
  // busy() has no tool counts in its status figures: 7 before, as a session with tools would.
  const stats = v.countRead.bind(v);
  v.countRead = (x) => { const c = stats(x); return { ...c, sums: { ...c.sums, tools: 7 } }; };
  const was = v.openInfo(s);
  const shown = openLines(was);
  expect(was.turns).toBeGreaterThan(3);
  expect(was.prompts).toBeGreaterThan(0);
  expect(was.tools).toBeGreaterThan(0);
  expect(was.tokens).toBeGreaterThan(0);
  // As a stall's recovery or a replaced file does: the session from the top again.
  v.restart(s);
  s.offset = 1;
  s.version++;
  v.countRead = (x) => { const c = stats(x); return { ...c, sums: { ...c.sums, tools: 0 } }; };
  const now = v.openInfo(s);
  for (const k of ["offset", "size", "pct", "turns", "prompts", "tools", "tokens"]) expect(now[k]).toBe(was[k]);
  expect(openLines(now).slice(1, 3)).toEqual(shown.slice(1, 3));
  expect(openLines(now)[6]).toBe(shown[6]);
  go(() => false);
});

test("the opening: last active is the file's last write at the first chunk, and again once the read ends", async () => {
  // A copy of the shared busy fixture, whose time is changed below.
  const file = join(mkdtempSync(join(tmpdir(), "threads-open-")), "b.jsonl");
  writeFileSync(file, readFileSync(busy()));
  const { v, go } = await openingPane(file, chunkIn);
  go(chunkIn);
  await until(() => v.opening?.mtime, "the first stat");
  const first = v.opening.mtime;
  // A write while it is read (as a live session's), with the size the same.
  const later = new Date(first + 90 * 60000);
  utimesSync(file, later, later);
  go(() => false);
  await settle(v);
  await until(() => v.opening.mtime !== first, "the stat at the end");
  expect(Math.abs(v.opening.mtime - later.getTime())).toBeLessThan(2000);
});

test("the opening: read, with its first rows still being built, keeps the loading state (no other state ends it)", async () => {
  const { v, cx, go } = await openingPane(busy());
  v.opening.at -= 1000;
  go(() => false);
  await settle(v);
  expect(v.openActive()).toBe(true);
  // As the first slice of a rows build leaves it: a job going on and no row yet.
  const rows = v.rows;
  v.rows = () => { v.rowJob = { made: "up" }; v.baseRows = []; return []; };
  try {
    const said = drawnText(frame(v, cx));
    expect(said).toContain("Reading this session");
    expect(v.openActive()).toBe(true);
  } finally { v.rows = rows; v.rowJob = null; v.baseRows = null; }
});

test("the opening: a new session on the list while the first is read starts from its own figures, not the first one's peaks", async () => {
  const { openLines } = await import("../mods/agent-threads/ui.js");
  const { v, go } = await openingPane(busy(), (v) => chunkIn(v) && v.current().turns.length > 3);
  go((v) => chunkIn(v) && v.current().turns.length > 3);
  await until(() => v.current().offset > 0 && v.current().turns.length > 3 && v.opening?.mtime && v.opening?.newest, "the first chunks, stat and peek");
  const was = v.openInfo(v.current());
  expect(was.turns).toBeGreaterThan(3);
  expect(was.pct).toBeGreaterThan(0);
  expect(was.active).toBeGreaterThan(0);
  expect(was.newest?.text).toBeTruthy();
  // A /clear part way: a new session of 5 KB, nothing of it read yet, on the same list.
  const n = newSessionForTest("made-up-new", join(mkdtempSync(join(tmpdir(), "threads-open-")), "n.jsonl"));
  n.size = 5000;
  v.sessions.push(n);
  expect(v.current()).toBe(n);
  const now = v.openInfo(n);
  expect([now.offset, now.size, now.pct, now.turns]).toEqual([0, 5000, null, 0]);
  // In the frame before its read starts: no last write and no newest prompt of the first's.
  expect([now.active, now.newest]).toEqual([null, null]);
  expect(openLines(now)[7]).toBe("");
  expect(openLines(now)[1]).not.toContain("of");
  expect(openLines(now)[1]).toBe("5 KB");
  expect(openLines(now)[2]).toBe("");
  go(() => false);
});

test("the opening: a new session on the list with the same version and turn count as the first sums its own figures, never keeps the first one's", async () => {
  const { v, go } = await openingPane(busy(), (v) => v.current()?.offset > 0 && v.current().turns.length > 3);
  go((v) => v.current()?.offset > 0 && v.current().turns.length > 3);
  await until(() => v.current().offset > 0 && v.current().turns.length > 3, "the first chunks");
  const first = v.current();
  const stats = v.countRead.bind(v);
  v.countRead = (x) => { const c = stats(x); return { ...c, sums: { ...c.sums, any: true, tools: 7, input: 7000, cacheWrite: 0, output: 0 } }; };
  const was = v.openInfo(first);
  expect([was.tools, was.tokens]).toEqual([7, 7000]);
  // A /clear part way: a new session whose version, turn count and read state match the
  // first's, with its own model and figures.
  const n = newSessionForTest("made-up-new", join(mkdtempSync(join(tmpdir(), "threads-open-")), "n.jsonl"));
  n.turns = first.turns.map((t) => ({ ...t, model: "made-up-model-b" }));
  n.version = first.version;
  n.loaded = first.loaded;
  n.offset = first.offset;
  n.size = first.size;
  v.sessions.push(n);
  expect(v.current()).toBe(n);
  v.countRead = (x) => { const c = stats(x); return { ...c, sums: { ...c.sums, any: true, tools: 3, input: 300, cacheWrite: 0, output: 0 } }; };
  const now = v.openInfo(n);
  expect([now.tools, now.tokens, now.model]).toEqual([3, 300, "made-up-model-b"]);
  go(() => false);
});

test("the opening: a new session on the list while the first is read shows its own last write and newest prompt, never the first one's", async () => {
  const { openLines } = await import("../mods/agent-threads/ui.js");
  const { v, cx, go } = await openingPane(busy(), chunkIn);
  go(chunkIn);
  await until(() => v.opening?.mtime && v.opening?.newest, "the first session's stat and peek");
  const first = v.current();
  const was = { mtime: v.opening.mtime, newest: v.opening.newest.text };
  expect(openLines(v.openInfo(first))[7]).toMatch(/^Newest prompt/);
  // A /clear part way: another session, over a chunk so the loading state stays up and its
  // end is peeked, its newest prompt in other words, last written two days before the first.
  const file = join(mkdtempSync(join(tmpdir(), "threads-open-")), "second.jsonl");
  writeFileSync(file, readFileSync(busy(), "utf8").replaceAll(was.newest, "Sort the made-up changelog by date"));
  const old = new Date(was.mtime - 2 * 86400000);
  utimesSync(file, old, old);
  // What the opening holds when the second's first chunk is in, before its peek, with no
  // frame drawn in between: the reset is the read's, not the next frame's.
  const atPeek = [];
  const peek = v.openPeek.bind(v);
  v.openPeek = (s, cx) => { atPeek.push({ s, mtime: v.opening.mtime, newest: v.opening.newest }); peek(s, cx); };
  v.adopt({ kind: "found", id: "made-up-second", file, live: true }, cx);
  const second = v.current();
  expect(second).not.toBe(first);
  // Its first chunk: stat and peek again, for this session.
  go((v) => v.current() === second && chunkIn(v));
  await until(() => second.offset > 0 && v.opening.newest && v.opening.mtime, "the second session's stat and peek");
  expect(atPeek.map((x) => [x.s === second, x.mtime, x.newest])).toEqual([[true, null, null]]);
  expect(v.openActive()).toBe(true);
  const info = v.openInfo(second);
  expect(Math.abs(info.active - old.getTime())).toBeLessThan(2000);
  expect(info.newest.text).toBe("Sort the made-up changelog by date");
  expect(openLines(info)[8]).toBe("Sort the made-up changelog by date");
  // A stat of the first session that comes back late lands nowhere.
  v.openStat(first, cx);
  await new Promise((r) => setTimeout(r, 300));
  expect(Math.abs(v.opening.mtime - old.getTime())).toBeLessThan(2000);
  go(() => false);
}, 20000);

test("the opening: the first session's stat and peek that come back after another session took the list land nowhere", async () => {
  const n = newSessionForTest("made-up-new", join(mkdtempSync(join(tmpdir(), "threads-open-")), "n.jsonl"));
  n.size = 5000;
  let switched = false;
  // At the first chunk's pause, its stat and peek just asked for: the list changes there.
  const hold = (v) => {
    if (!switched && v.opening?.peek) {
      switched = true;
      v.sessions.push(n);
      v.openInfo(n);
    }
    return switched; // the steps before that chunk is in go on
  };
  const { v, go } = await openingPane(busy(), hold);
  go(hold);
  await until(() => switched, "the first chunk");
  expect(v.current()).toBe(n);
  // Long enough for both to come back (each is one short call).
  await new Promise((r) => setTimeout(r, 600));
  expect([v.opening.mtime, v.opening.newest]).toEqual([null, null]);
  go(() => false);
});

test("a later session still being read, with no loading state over it, shows no running turn before a later chunk has the turn's end", async () => {
  // The rows on screen, as Herdr's list draws them: with every row of the busy fixture drawn
  // in each frame, the frames to the end of the opening took 15 s, and over 30 s on CI.
  H.listWindow = (n) => ({ start: Math.max(0, n - 12), end: n });
  try {
    let second = null;
    const { v, cx, go } = await openingPane(busy(), (v) => second != null && v.current() === second && second.offset > 0);
    v.opening.at -= 1000;
    go((v) => second != null && v.current() === second && second.offset > 0);
    await settle(v);
    // On a held clock, the same frames on any machine: on the real one a busy machine needed
    // more of them, as each slice of the rows did less.
    heldClock(() => openFrames(v, cx));
    expect(v.openActive()).toBe(false);
    // A new session (a /clear) whose first turn ends in its second chunk, held after the first.
    v.adopt({ kind: "found", id: "made-up-second", file: endInChunk2(), live: true }, cx);
    second = v.current();
    await until(() => second.offset > 0, "the second session's first chunk");
    expect([Boolean(second.loaded), second.turns.length, second.turns[0].done]).toEqual([false, 1, false]);
    expect(v.isLive(second, 1, 0)).toBe(false);
    // Not the running turn: no live row, and no working card.
    const rows = v.rows();
    expect(rows.filter((r) => r.live || r.running).map((r) => r.kind)).toEqual([]);
    expect(drawnText(frame(v, cx)).join("|")).not.toMatch(/No reply yet|Working/);
    go(() => false);
    await settle(v);
    expect(second.turns[0].done).toBe(true);
  } finally { H.listWindow = null; }
}, 30000);

test("the agent message counts follow a session's read ending: a running agent turn counted hidden while read is shown once it is", async () => {
  const { v } = await pane(fixture("--extra", "2"));
  const s = v.current();
  v.prefs = { ...v.prefs, agentTurns: false };
  // The newest turn an agent message, still running, as a read leaves it before its end.
  const t = s.turns[s.turns.length - 1];
  t.agent = true;
  t.sender = { kind: "agent", name: "made-up-bot" };
  t.done = false;
  s.loaded = false;
  const before = v.counts();
  // The read ends: loaded, and nothing else about the turns changes.
  s.loaded = true;
  expect(v.isLive(s, v.sessions.length - 1, s.turns.length - 1)).toBe(true);
  const after = v.counts();
  v.countsKey = null;
  const fresh = v.counts();
  expect(after).toEqual(fresh);
  expect(fresh).not.toEqual(before);
});
