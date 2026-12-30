// bun test: the settings card, on the render harness (test/render-harness.js): the card
// itself, link rules and sender rules changed on it, rule templates and the status line. Moved
// whole from render.test.js, in the order they had there; helpers that more than one render
// file uses are in test/render-shared.js. The card's keys and its ring are still in
// render.test.js.
import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { sessionStats as sessionStatsForTest, ruleSender } from "../mods/agent-threads/core/turns.js";
import { cardMarks, statusGroups as statusGroupsForTest } from "../mods/agent-threads/ui.js";

import {
  draw,
  fixture,
  focusCalls,
  frame,
  H,
  handlerAfterId,
  keyEv,
  log,
  ownOf,
  pane,
  pinPane,
  rec,
  recordFiles,
  settingsWrites,
  settle,
  setup,
  state,
  stubHas,
  theme,
  tooltips,
} from "./render-harness.js";
import {
  atBottom,
  cardOf,
  done,
  fg,
  idsIn,
  lastLinks,
  lastSenders,
  looked,
  onOf,
  RULES,
  rulesPane,
  sendersPane,
  SENDS,
  SESSION_A,
  SESSION_B,
  settleAll,
  sharedFolder,
  sharedState,
  shownPrompts,
  strsOf,
  typeSender,
} from "./render-shared.js";

setup();

// ---- the settings card (chat-look rounds 8 to 10, trajectory-5 section 9) ----

test("the settings card: over the list, opens at the top with the keyboard, closes on a press outside, the x, Esc or the comma", async () => {
  const { v, cx } = await pane(fixture("--extra", "4"));
  v.width = 545; v.paneW = 573; v.rootH = 700;
  const before = focusCalls;
  v.key(keyEv(","), cx);
  expect(v.settingsOpen).toBe(true);
  expect(focusCalls).toBeGreaterThan(before); // the pane has the keyboard, so one Esc closes it
  let c = frame(v, cx);
  const ids = idsIn(c);
  // A clear layer over the pane, then the card, both after the list: the list does not move.
  expect(ids.indexOf("th-set-catch")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  expect(ids).toEqual(expect.arrayContaining(["th-set-card", "th-set-close", "th-set-foot", "th-set-keys"]));
  // One page: no tab band and no preview band.
  expect(ids.filter((x) => x.startsWith("th-set-tab-") || x === "th-set-preview")).toEqual([]);
  const bodyId = (c) => idsIn(c).find((x) => x.startsWith("th-set-body-"));
  expect(ids).not.toContain("th-top");
  // 440 px at most, 12 px from the pane's right edge, and the pane less 12 px each side when narrower.
  expect(c[c.findIndex((e) => e[0] === "id" && e[1] === "th-set-place") + 3]).toEqual(["right", 12]);
  expect(c[c.findIndex((e) => e[0] === "id" && e[1] === "th-set-place") + 4]).toEqual(["w", 440]);
  v.paneW = 360;
  expect(v.setCardW()).toBe(336);
  v.paneW = 573;
  // A press on the card stays in it; a press anywhere else in the pane closes it, and selects nothing.
  const sel = v.sel;
  let stopped = 0;
  const ev = { ...cx, stop_propagation() { stopped++; } };
  onOf(c, "th-set-card", "on_click")({}, ev);
  expect(v.settingsOpen).toBe(true);
  onOf(c, "th-set-catch", "on_click")({}, ev);
  expect(v.settingsOpen).toBe(false);
  expect(v.sel).toBe(sel);
  expect(stopped).toBe(2);
  // The x.
  v.action("settings", cx);
  c = frame(v, cx);
  const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-close");
  c.slice(at).find((e) => e[0] === "on_click").at(-1)({}, cx);
  expect(v.settingsOpen).toBe(false);
  // Esc, from the list or from the quote key field, which hands the keyboard back.
  v.action("settings", cx);
  v.key(keyEv("escape"), cx);
  expect(v.settingsOpen).toBe(false);
  v.action("settings", cx);
  v.quoteInput.handlers.focus({}, cx);
  expect(v.fieldFocused).toBe("quote");
  const f0 = focusCalls;
  v.key(keyEv("escape"), cx);
  expect([v.settingsOpen, v.fieldFocused]).toEqual([false, null]);
  expect(focusCalls).toBe(f0 + 1);
  // A press in another pane: Herdr's press-outside handler on the card.
  v.action("settings", cx);
  c = frame(v, cx);
  onOf(c, "th-set-card", "on_mouse_down_out")({}, cx);
  expect(v.settingsOpen).toBe(false);
  // The comma again.
  v.key(keyEv(","), cx);
  v.key(keyEv(","), cx);
  expect(v.settingsOpen).toBe(false);
  // It opens at the top each time: its scroll area is a new one (Herdr keeps a scroll
  // position by element id), and the first rows are Text and colors and Text size.
  v.action("settings", cx);
  const first = bodyId(frame(v, cx));
  expect(bodyId(frame(v, cx))).toBe(first);
  v.closeSettings(); v.key(keyEv(","), cx);
  expect(bodyId(frame(v, cx))).not.toBe(first);
  expect(idsIn(cardOf(v)).find((x) => x.startsWith("th-textSize-"))).toBe("th-textSize-minus");
  draw(v, cx);
});

test("one page: Messages, Agent messages, Layout, Links, Keybindings and File, in that order, then Reset once", async () => {
  const { v, cx } = await pane(fixture("--extra", "4", "--agents"));
  v.width = 545; v.paneW = 573; v.rootH = 700;
  v.action("settings", cx);
  const g = cardOf(v);
  const gs = strsOf(g);
  // The page as the owner approved it: each section with its rows, in order. Moving a row or
  // renaming a section is one line here (and one in CARD_SECTIONS). A section's heading is
  // recorded before its rows, so a row belongs to the last heading before it.
  const PAGE = [
    ["Messages", ["Text size", "User message color", "Shorten long messages", "Always show time"]],
    ["Agent messages", ["Show agent messages", "Agent messages on the rail", "Agent message color", "Sender rules"]],
    ["Layout", ["Rail side", "Key hints at the bottom"]],
    ["Links", ["Link rules"]],
    ["Keybindings", ["Quote key"]],
    ["File", ["Copy path"]],
  ];
  const heads = PAGE.map(([name]) => gs.indexOf(name));
  expect(PAGE.filter((_x, n) => heads[n] < 0)).toEqual([]);
  expect(heads).toEqual([...heads].sort((a, b) => a - b));
  PAGE.forEach(([name, labels], n) => {
    let last = heads[n];
    for (const label of labels) {
      const at = gs.indexOf(label);
      expect([name, label, at > last && at < (heads[n + 1] ?? Infinity)]).toEqual([name, label, true]);
      last = at;
    }
  });
  // Then Reset, once, with its line, at the end.
  expect(gs.indexOf("Reset to defaults")).toBeGreaterThan(gs.indexOf("Copy path"));
  expect(gs.indexOf("Link rules, sender rules and the quote key stay.")).toBeGreaterThan(gs.indexOf("Reset to defaults"));
  for (const x of ["Left", "Right"]) expect(gs).toContain(x);
  for (const x of ["General", "Chat", "Text", "Colors", "Text and colors", "Rules and keys", "User messages", "From an agent", "From the user", "Your name", "Message patterns", "Dock side"]) expect(gs).not.toContain(x);
  expect(gs.filter((x) => x === "Reset to defaults")).toHaveLength(1);
  expect(gs.filter((x) => x === "Layout")).toHaveLength(1);
  // Headings in the keys sheet's style, US spelling; the rows have no icons.
  expect(gs).not.toContain("Colours");
  const icons = g.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  for (const gone of ["bot.svg", "clock.svg", "scissors.svg", "fold-horizontal.svg", "move-horizontal.svg"]) expect(icons).not.toContain(gone);
  // A color's name is its dot's tooltip: amber is the agent default now.
  expect(g.some((e) => e[0] === "tooltip" && e[1] === "Amber · default")).toBe(true);
  expect(g.some((e) => e[0] === "tooltip" && e[1] === "Blue · default")).toBe(true);
  // The hidden count sits beside its switch; the two hints that repeated a switch are gone.
  expect(gs.some((x) => /\d+ (hidden|folded)/.test(x))).toBe(true);
  expect(gs).not.toContain("A message's time shows when its turn is selected.");
  // The line counts sit under their switch only while it is on.
  expect(gs).not.toContain("Prompt lines");
  v.action("truncate", cx);
  const on = strsOf(cardOf(v));
  expect(on.indexOf("Prompt lines")).toBeGreaterThan(on.indexOf("Shorten long messages"));
  expect(on.indexOf("Reply lines")).toBeLessThan(on.indexOf("Always show time"));
});

test("no tab band and no preview band at any width or height, and nothing on the card answers to a tab", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--agents"));
  v.action("settings", cx);
  for (const pw of [300, 360, 460, 573, 600, 800, 1200]) {
    for (const h of [260, 420, 900]) {
      v.paneW = pw; v.width = Math.max(240, pw - 28); v.rootH = h;
      const c = cardOf(v);
      expect(idsIn(c).filter((x) => x.startsWith("th-set-tab-") || x === "th-set-preview")).toEqual([]);
      expect(strsOf(c)).not.toContain("From the user");
    }
  }
  expect(v.action("settingsTab:general", cx)).toBe(false);
  expect(v.action("settingsTab:chat", cx)).toBe(false);
  expect("setTab" in v).toBe(false);
  expect(typeof v.cardPreview).toBe("undefined");
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.settingsCard).not.toHaveProperty("tab");
});

test("a switch on the card shows no toast; the a key still says what it did", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--agents"));
  v.action("settings", cx);
  const c = frame(v, cx);
  onOf(c, "th-set-agents", "on_click")({}, cx);
  expect(v.prefs.agentTurns).toBe(true);
  expect(v.toast).toBe(null);
  v.closeSettings();
  v.key(keyEv("a"), cx);
  expect(v.prefs.agentTurns).toBe(false);
  expect(v.toast.text).toBe("Agent messages hidden");
});

test("Reset covers every control on the card, is dim at the defaults, and leaves the quote key and link rules", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.applyPrefs(JSON.stringify({ quoteKey: "y", links: [{ pattern: "X-(\\d+)", url: "https://x.example/$1" }] }));
  v.action("settings", cx);
  const reset = () => { const c = cardOf(v); const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-reset"); return c.slice(at, at + 20); };
  expect(v.prefsDiffer()).toBe(false);
  expect(reset()).toContainEqual(["opacity", 0.45]);
  for (const a of ["agents", "keyHints", "statusLine", "alwaysTime", "truncate", "textSize:+", "promptLines:+", "replyLines:-", "railSide:left", "bubbleColor:teal", "agentBubbleColor:rose"]) v.action(a, cx);
  expect(v.prefsDiffer()).toBe(true);
  expect(reset()).not.toContainEqual(["opacity", 0.45]);
  v.action("resetSettings", cx);
  for (const k of ["textSize", "railSide", "keyHints", "statusLine", "bubbleColor", "agentBubbleColor", "agentTurns", "truncate", "promptLines", "replyLines", "alwaysShowTime"]) expect(v.prefs[k]).toEqual(DEFAULTS_FOR_TEST[k]);
  expect(v.quoteKey).toBe("y");
  expect(v.links.length).toBe(1);
  await new Promise((r) => setTimeout(r, 20));
});
const { DEFAULTS: DEFAULTS_FOR_TEST } = await import("../mods/agent-threads/settings.js");

test("Reset also covers Agent messages on the rail: switched on alone, Reset is lit and turns it back off", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.action("settings", cx);
  expect(v.prefsDiffer()).toBe(false);
  v.action("agentRail", cx);
  expect(v.prefs.agentRail).toBe(true);
  expect(v.prefsDiffer()).toBe(true);
  v.action("resetSettings", cx);
  expect(v.prefs.agentRail).toBe(false);
  expect(v.prefsDiffer()).toBe(false);
  await new Promise((r) => setTimeout(r, 20));
});

test("the file: its path with Copy path, which says Copied in its own place with no toast; no Open, which the mod has no way to do", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.action("settings", cx);
  const c = cardOf(v);
  expect(idsIn(c)).not.toContain("th-set-open");
  expect(strsOf(c)).not.toContain("Open");
  H.log = [];
  onOf(c, "th-set-copy", "on_click")({}, cx);
  expect(cx.clip).toBe(v.prefsPath());
  expect(v.toast).toBe(null);
  expect(strsOf(cardOf(v))).toContain("Copied");
  cx.flush(2000);
  expect(strsOf(cardOf(v))).toContain("Copy path");
  expect(log.filter((x) => x[0] === "open")).toEqual([]);
  expect(v.action("openSettingsFile", cx)).toBe(false);
});

test("the card's foot: the mod's name and version as a plain line, with the commit when install.sh found one, then ? keybindings; not a control", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const { VERSION } = await import("../mods/agent-threads/version.js");
  v.action("settings", cx);
  const own = (c, id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
  // The repo's own build.js, or a copy made without install.sh: the commit is not known, and
  // the tooltip says what that means. (The section's heading is recorded after its rows.)
  let line = own(cardOf(v), "th-set-version");
  expect(strsOf(line)[0]).toBe(`Agent Threads ${VERSION} (commit not known)`);
  expect(tooltips(v, cx)).toContain("Copied without ./install.sh, so the commit is not known: this release or a later commit on main.");
  expect(line.some((e) => e[0] === "on_click" || e[0] === "on_mouse_down")).toBe(false);
  // Installed from the release's tag, then from three commits after it with a change.
  v.build = `v${VERSION}-0-gd7c9cfb`;
  line = own(cardOf(v), "th-set-version");
  expect(strsOf(line)[0]).toBe(`Agent Threads ${VERSION}`);
  v.build = `v${VERSION}-3-gabc1234-dirty`;
  expect(strsOf(own(cardOf(v), "th-set-version"))[0]).toBe(`Agent Threads ${VERSION}, commit: abc1234, with local changes`);
  // A narrow card cuts the line short, so its tooltip is the whole line, with the count.
  expect(tooltips(v, cx)).toContain(`Agent Threads ${VERSION}, commit: abc1234, with local changes, 3 commits after the ${VERSION} release`);
  // It is the card's last row: in the foot under the scroll, after Reset, before "? keybindings",
  // and it truncates rather than pushing the keys out at a narrow card.
  const c = cardOf(v);
  const ids = c.filter((e) => e[0] === "id").map((e) => e[1]);
  expect(ids.indexOf("th-set-version")).toBeGreaterThan(ids.indexOf("th-set-foot"));
  expect(ids.indexOf("th-set-version")).toBeLessThan(ids.indexOf("th-set-keys"));
  const gs = strsOf(c);
  expect(gs.indexOf("Reset to defaults")).toBeLessThan(gs.indexOf(`Agent Threads ${VERSION}, commit: abc1234, with local changes`));
  expect(own(c, "th-set-version").some((e) => e[0] === "truncate")).toBe(true);
  draw(v, cx);
});

test("a field that leaves the screen gives the keyboard back: the Link rules row, Back, or a command, after typing in the quote key field", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.action("settings", cx);
  const into = () => { v.setPage = "main"; v.quoteInput.handlers.focus({}, cx); expect(v.fieldFocused).toBe("quote"); };
  const back = (how) => {
    const f0 = focusCalls;
    how();
    expect(v.fieldFocused).toBe(null);
    expect(focusCalls).toBe(f0 + 1);
    // The panel's keys work again.
    const sel = v.sel;
    v.key(keyEv("k"), cx);
    expect(v.settingsOpen).toBe(true);
    return sel;
  };
  into();
  back(() => onOf(cardOf(v), "th-set-links", "on_click")({}, cx));
  expect(v.setPage).toBe("links");
  into();
  v.setPage = "links";
  back(() => { const c = cardOf(v); const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-back"); c.slice(at).find((e) => e[0] === "on_click").at(-1)({}, cx); });
  into();
  back(() => v.action("settingsPage:links", cx));
  into();
  back(() => onOf(cardOf(v), "th-set-senders", "on_click")({}, cx));
  expect(v.setPage).toBe("senders");
  into();
  back(() => v.action("settingsPage:senders", cx));
});

test("the quote key field: a free letter becomes the key and is written; a taken letter or anything else keeps it, with a note; its letters are not the panel's keys", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.action("settings", cx);
  const q = v.quoteInput;
  expect(q.value()).toBe("q");
  settingsWrites.length = 0;
  H.keepSettings = true;
  // Typed after the old letter: the field keeps the new one alone.
  q.set_value("qy"); q.handlers.change({}, cx);
  expect(q.value()).toBe("y");
  expect(v.quoteKey).toBe("y");
  await new Promise((r) => setTimeout(r, 20));
  expect(JSON.parse(settingsWrites.at(-1)).quoteKey).toBe("y");
  expect(v.quoteNote()).toBe(null);
  // A letter Threads uses.
  q.set_value("yj"); q.handlers.change({}, cx);
  expect(q.value()).toBe("j");
  expect(v.quoteKey).toBe("y");
  expect(v.quoteNote()).toBe("j is a Threads key already. The quote key stays y.");
  expect(strsOf(cardOf(v))).toContain("j is a Threads key already. The quote key stays y.");
  q.set_value(""); q.handlers.change({}, cx);
  expect(v.quoteNote()).toBe("Type one letter. The quote key stays y.");
  q.set_value("7"); q.handlers.change({}, cx);
  expect(v.quoteNote()).toBe("One letter, a to z. The quote key stays y.");
  // While the field has the keyboard, j and the comma are its own.
  q.handlers.focus({}, cx);
  const sel = v.sel;
  v.key(keyEv("j"), cx);
  v.key(keyEv(","), cx);
  expect(v.sel).toBe(sel);
  expect(v.settingsOpen).toBe(true);
  q.handlers.blur({}, cx);
  expect(v.fieldFocused).toBe(null);
  // Opened again, the field shows the key.
  v.closeSettings(); v.action("settings", cx);
  expect(q.value()).toBe("y");
  expect(v.quoteNote()).toBe(null);
  // A key the file sets reaches the field.
  v.applyPrefs(JSON.stringify({ quoteKey: "z" }));
  expect(q.value()).toBe("z");
  // A file value Threads cannot use: the mod's note, under the field.
  v.applyPrefs(JSON.stringify({ quoteKey: "i" }));
  expect(v.quoteNote()).toMatch(/^quoteKey "i" is not a free letter/);
  H.keepSettings = false;
  delete recordFiles[v.prefsPath()];
});

test("key hints at the bottom are off by default; the switch brings the row back, and ? keybindings sits at the card's foot", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  expect(v.prefs.keyHints).toBe(false);
  expect(idsIn(frame(v, cx))).not.toContain("th-footer");
  // Only the status line's 24 px.
  expect(v.footSpace()).toBe(24);
  v.action("settings", cx);
  let c = frame(v, cx);
  onOf(c, "th-set-keys", "on_click")({}, cx);
  expect([v.keysOpen, v.settingsOpen]).toEqual([true, false]);
  v.action("escape", cx);
  v.action("settings", cx);
  c = frame(v, cx);
  onOf(c, "th-set-hints", "on_click")({}, cx);
  expect(v.prefs.keyHints).toBe(true);
  v.footerH = 38;
  expect(idsIn(frame(v, cx))).toContain("th-footer");
  expect(v.footSpace()).toBe(38 + 24);
  await new Promise((r) => setTimeout(r, 20));
});

test("the card leaves a 160 px strip of the list under it from 514 px up; under that the strip shrinks with the pane", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573;
  v.action("settings", cx);
  const bodyH = () => { const c = cardOf(v); const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-main")); return c.slice(at).find((e) => e[0] === "h")[1]; };
  onOf(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 2000, width: 400 }, cx);
  // 800 px tall: the card ends 160 px above the bottom (top band 32, head 40, foot 40, 2 px border).
  v.rootH = 800;
  expect(bodyH()).toBe(800 - 32 - 160 - (40 + 40 + 2));
  v.rootH = 514;
  expect(bodyH()).toBe(514 - 32 - 160 - (40 + 40 + 2));
  // TRD-6 (#141): under 514 px the strip shrinks a pixel for each pixel the pane loses, so the
  // card keeps its height, down to 12 px above the status line (24 px), at 390 px. Under that
  // the card takes the height.
  v.rootH = 513;
  expect(bodyH()).toBe(513 - 32 - 159 - (40 + 40 + 2));
  v.rootH = 390;
  expect(bodyH()).toBe(390 - 32 - 24 - 12 - (40 + 40 + 2));
  v.rootH = 389;
  expect(bodyH()).toBe(389 - 32 - 24 - 12 - (40 + 40 + 2));
});

// TRD-6 (#141): at 514 px the strip used to drop from 160 px to the foot's space at once, so a
// pane going from 514 to 513 px made the card about 147 px taller.
test("the card never grows when the pane shrinks, with the key hints on or off", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573;
  v.action("settings", cx);
  onOf(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 2000, width: 400 }, cx);
  const box = () => {
    const c = cardOf(v);
    const card = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-place");
    const top = c.slice(card).find((e) => e[0] === "top")[1];
    const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-main"));
    return { top, height: 40 + 40 + 2 + c.slice(at).find((e) => e[0] === "h")[1] };
  };
  for (const hints of [false, true]) {
    v.prefs = { ...v.prefs, keyHints: hints };
    if (hints) v.footerH = 38;
    let last = Infinity;
    // Down to 94 px, the head and foot (82 px) and the gap: under that the card cannot fit.
    for (let h = 900; h >= 94; h--) {
      v.rootH = h;
      const { top, height } = box();
      // A pixel less of pane is never a taller card, and the card stays inside the pane.
      expect([hints, h, height <= last]).toEqual([hints, h, true]);
      expect([hints, h, top + height <= h - 12]).toEqual([hints, h, true]);
      last = height;
    }
  }
});

// TRD-7 (#142): in a pane under about 224 px the card ran past the bottom, cutting off its foot.
test("in a very short pane the card stays inside it: the rows shrink first, then the card moves up, and the head and foot always show", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.width = 545; v.paneW = 573;
  v.action("settings", cx);
  onOf(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 2000, width: 400 }, cx);
  const box = () => {
    const c = cardOf(v);
    const card = c.findIndex((e) => e[0] === "id" && e[1] === "th-set-place");
    const top = c.slice(card).find((e) => e[0] === "top")[1];
    const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-main"));
    return { top, bodyH: c.slice(at).find((e) => e[0] === "h")[1] };
  };
  const fixed = 40 + 40 + 2;
  // 224 px and up: as before, the card under the top band, 12 px above the bottom.
  v.rootH = 224;
  expect(box()).toEqual({ top: 32, bodyH: 224 - 32 - 12 - fixed });
  for (const h of [223, 200, 160, 126]) {
    v.rootH = h;
    const b = box();
    expect([h, b.top, b.bodyH]).toEqual([h, 32, h - 32 - 12 - fixed]);
    expect(b.top + fixed + b.bodyH).toBeLessThanOrEqual(h - 12);
  }
  // Too short for the head and foot under the top band: the rows are gone, and the card moves
  // up over the icons, so its head and foot stay inside the pane.
  for (const h of [125, 110, 94]) {
    v.rootH = h;
    expect([h, box()]).toEqual([h, { top: h - 12 - fixed, bodyH: 0 }]);
  }
  // The key hints keep their room only while the card fits above them.
  v.rootH = 200;
  v.prefs = { ...v.prefs, keyHints: true };
  v.footerH = 38;
  expect(box().bodyH).toBe(200 - 32 - 12 - fixed);
});

test("the card's rows scroll inside it: as tall as they are, up to the room above the key hints", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  // 360 px: under the strip's ramp (TRD-6), so the card ends 12 px above the status line.
  v.width = 545; v.paneW = 573; v.rootH = 360;
  v.action("settings", cx);
  const bodyH = () => { const c = cardOf(v); const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-main")); return c.slice(at).find((e) => e[0] === "h")[1]; };
  // 12 px above the status line (24 px).
  const room = 360 - 32 - 24 - 12 - (40 + 40 + 2);
  expect(bodyH()).toBe(room);
  // Measured shorter than the room: the card is as tall as its rows.
  const c = cardOf(v);
  onOf(c, "th-set-rows-main", "on_size_change")({ height: 120, width: 400 }, cx);
  expect(bodyH()).toBe(120);
  onOf(c, "th-set-rows-main", "on_size_change")({ height: 900, width: 400 }, cx);
  expect(bodyH()).toBe(room);
  // The key hints take their room.
  v.prefs = { ...v.prefs, keyHints: true };
  v.footerH = 38;
  expect(bodyH()).toBe(room - 38);
});

// The outside review of PR 128: the card is one long page, and it scrolled only with a wheel
// or trackpad. The arrows, j, k, Page Up, Page Down, Space, Home and End now scroll it, through
// a ScrollHandle and the 1 px marks after its rows (cardMarks): Herdr can only bring a direct
// child into view, with the smallest scroll.
test("the settings card scrolls by keys: a line, a page, the top or the end; the list under it stays put, and each opening starts at the top", async () => {
  const { v, cx } = await pane(fixture("--extra", "4"));
  v.width = 545; v.paneW = 573; v.rootH = 800;
  v.key(keyEv(","), cx);
  onOf(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 758, width: 440 }, cx);
  const c = cardOf(v);
  const viewH = 800 - 32 - 160 - 82;
  const maxY = 758 - viewH;
  expect(v.cardPlace("main").viewH).toBe(viewH);
  // The marks: 1 px boxes down the rows, after them in the scroll area.
  const marks = cardMarks(758);
  expect(marks[0]).toBe(0);
  expect(marks.at(-1)).toBe(757);
  expect(c.filter((e) => e[0] === "top").map((e) => e[1]).filter((y) => y >= 0 && marks.includes(y)).length).toBeGreaterThanOrEqual(marks.length);
  const h = v.cardScrolls.main;
  const y = () => v.cardPlace("main").y;
  // Where the asked mark puts the view's top: brought up to the bottom edge going down, down
  // to the top edge going up.
  const topBy = (down) => { const m = marks[h.asked.at(-1) - 1]; return down ? m + 1 - viewH : m; };
  const sel = v.sel;
  const asks = () => h.asked.length;
  const press = (k) => { const n = asks(); v.key(keyEv(k), cx); return asks() > n; };
  expect(press("j")).toBe(true);
  expect(Math.abs(y() - 40)).toBeLessThanOrEqual(4);
  expect(topBy(true)).toBe(y());
  expect(press("down")).toBe(true);
  expect(Math.abs(y() - 80)).toBeLessThanOrEqual(8);
  expect(press("k")).toBe(true);
  expect(topBy(false)).toBe(y());
  expect(Math.abs(y() - 40)).toBeLessThanOrEqual(8);
  expect(press("up")).toBe(true);
  expect(y()).toBe(0);
  expect(press("up")).toBe(false); // at the top already
  // A page is the view less a line; here the rows end first.
  expect(press("pagedown")).toBe(true);
  expect(Math.abs(y() - maxY)).toBeLessThanOrEqual(1);
  expect(press("pagedown")).toBe(false);
  expect(press("home")).toBe(true);
  expect(y()).toBe(0);
  expect(h.asked.at(-1)).toBe(1);
  expect(press("space")).toBe(true);
  expect(press("pageup")).toBe(true);
  expect(y()).toBe(0);
  expect(press("end")).toBe(true);
  expect(Math.abs(y() - maxY)).toBeLessThanOrEqual(1);
  // The list under the card did not move, and the card is still open.
  expect(v.sel).toBe(sel);
  expect(v.settingsOpen).toBe(true);
  // The same as commands, for key bindings and for a window no keys reach.
  expect(v.action("settingsScroll:home", cx)).toBe(true);
  expect(y()).toBe(0);
  // The wheel moves the card's place, and the keys go on from there. The rows and the area
  // both hear one wheel event; it counts once.
  const wheel = { delta: { x: 0, y: -100 }, position: { x: 300, y: 300 }, touch_phase: "moved" };
  const c2 = cardOf(v);
  onOf(c2, "th-set-rows-main", "on_scroll_wheel")(wheel, cx);
  onOf(c2, `th-set-body-main-${v.cardOpens}`, "on_scroll_wheel")(wheel, cx);
  expect(y()).toBe(100);
  press("j");
  expect(Math.abs(y() - 140)).toBeLessThanOrEqual(4);
  // Esc still closes; each opening starts at the top on both pages.
  v.key(keyEv("escape"), cx);
  expect(v.settingsOpen).toBe(false);
  expect(v.action("settingsScroll:down", cx)).toBe(false);
  v.key(keyEv(","), cx);
  expect(y()).toBe(0);
  expect(h.asked.at(-1)).toBe(1);
  expect(v.cardScrolls.links.asked.at(-1)).toBe(1);
  // A field with the keyboard keeps its letters: j goes to the field, not the scroll.
  v.fieldFocused = "quote";
  expect(press("j")).toBe(false);
  v.fieldFocused = null;
  // The Link rules page has its own place and handle.
  v.action("settingsPage:links", cx);
  onOf(cardOf(v), "th-set-rows-links", "on_size_change")({ height: 1400, width: 440 }, cx);
  cardOf(v);
  const lh = v.cardScrolls.links;
  const n = lh.asked.length;
  v.key(keyEv("end"), cx);
  expect(lh.asked.length).toBe(n + 1);
  expect(Math.abs(v.cardPlace("links").y - (1400 - v.cardPlace("links").viewH))).toBeLessThanOrEqual(1);
  expect(y()).toBe(0);
  // So has the Sender rules page, and its command takes the card there.
  expect(v.action("settingsPage:senders", cx)).toBe(true);
  expect(v.setPage).toBe("senders");
  onOf(cardOf(v), "th-set-rows-senders", "on_size_change")({ height: 1200, width: 440 }, cx);
  cardOf(v);
  const sh = v.cardScrolls.senders;
  const m = sh.asked.length;
  v.key(keyEv("end"), cx);
  expect(sh.asked.length).toBe(m + 1);
  expect(lh.asked.length).toBe(n + 1);
  expect(Math.abs(v.cardPlace("senders").y - (1200 - v.cardPlace("senders").viewH))).toBeLessThanOrEqual(1);
  expect(Math.abs(v.cardPlace("links").y - (1400 - v.cardPlace("links").viewH))).toBeLessThanOrEqual(1);
  expect(y()).toBe(0);
});

test("on a Herdr with no ScrollHandle the card's keys do nothing to it or to the list, and it has no marks", async () => {
  const { v, cx } = await pane(fixture("--extra", "4"));
  v.width = 545; v.paneW = 573; v.rootH = 800;
  v.cardScrolls = null;
  frame(v, cx);
  v.key(keyEv(","), cx);
  onOf(cardOf(v), "th-set-rows-main", "on_size_change")({ height: 758, width: 440 }, cx);
  const c = cardOf(v);
  const at = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-set-body-main"));
  expect(c.slice(at).some((e) => e[0] === "track_scroll")).toBe(false);
  expect(c.filter((e) => e[0] === "w" && e[1] === 1).length).toBe(0);
  const sel = v.sel;
  expect(sel).toBeTruthy();
  // The selection is on the newest turn: k and Home would move it, were they the list's.
  for (const k of ["k", "up", "home", "j", "pagedown", "end"]) { v.key(keyEv(k), cx); expect(v.sel).toBe(sel); }
  expect(v.cardPlace("main").y).toBe(0);
  expect(v.settingsOpen).toBe(true);
});

test("the card's scrollbar is drawn all the time where Herdr has Scrollbar and its mode, in a strip at the right edge; otherwise the scroll area's own bar", async () => {
  const shown = async () => {
    const { v, cx } = await pane(fixture("--extra", "2"));
    v.width = 545; v.paneW = 573; v.rootH = 800;
    v.key(keyEv(","), cx);
    return cardOf(v);
  };
  let c = await shown();
  expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(true);
  expect(c.some((e) => e[0] === "mode")).toBe(false);
  stubHas.add("mode");
  try {
    c = await shown();
    expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(false);
    expect(c.some((e) => e[0] === "overflow_y_scroll")).toBe(true);
    expect(c).toContainEqual(["mode", "always"]);
    expect(c).toContainEqual(["w", 10]);
  } finally {
    stubHas.delete("mode");
  }
});

// TRD-8 (#143): the Page Up, Page Down and Space chips wrapped onto three lines in a 92 px key
// column, and in a 1150 px window the sheet was cut with nothing to say there was more.
test("the keys sheet: the page keys sit on one line, and a sheet taller than its room draws its scrollbar all the time", async () => {
  const { keySheet } = await import("../mods/agent-threads/ui.js");
  const page = keySheet("q").find(([g]) => g === "Settings card")[1].find(([, what]) => what === "Scroll it a page");
  expect(page[0]).toEqual(["PgUp", "PgDn", "Space"]);
  const sheet = async (h, paneW = 573) => {
    const { v, cx } = await pane(fixture("--extra", "2"));
    v.width = paneW - 28; v.paneW = paneW; v.rootH = h;
    v.action("keys", cx);
    // The whole frame: the sheet is the only card open, and its list is built before it.
    return frame(v, cx);
  };
  // The key column: 128 px, wide enough for the three chips (about 40, 40 and 45 px, 3 px apart).
  let c = await sheet(500);
  expect(c).toContainEqual(["w", 128]);
  expect(c.some((e) => e[0] === "w" && e[1] === 92)).toBe(false);
  // A pane under 520 px keeps the 92 px column, so the descriptions do not wrap more.
  c = await sheet(500, 519);
  expect(c).toContainEqual(["w", 92]);
  expect(c.some((e) => e[0] === "w" && e[1] === 128)).toBe(false);
  c = await sheet(500, 520);
  expect(c).toContainEqual(["w", 128]);
  c = await sheet(500);
  // No Scrollbar mode (Herdr before it): the list's own bar, shown while it scrolls.
  expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(true);
  expect(c.some((e) => e[0] === "mode")).toBe(false);
  stubHas.add("mode");
  try {
    // Taller than its room (a 500 px pane): the bar is drawn all the time, in a 10 px strip.
    c = await sheet(500);
    expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(false);
    expect(c.some((e) => e[0] === "overflow_y_scroll")).toBe(true);
    expect(c).toContainEqual(["mode", "always"]);
    expect(c).toContainEqual(["w", 10]);
    // It fits (a 1400 px pane, with the From anywhere in Herdr group): no bar until it scrolls, as before.
    c = await sheet(1400);
    expect(c.some((e) => e[0] === "mode")).toBe(false);
    expect(c.some((e) => e[0] === "overflow_y_scrollbar")).toBe(true);
  } finally {
    stubHas.delete("mode");
  }
});

// The owner, 17 Nov: pointing at the settings card near the rail set the rail off under it.
// While the card or the keys sheet is open nothing under it takes a hover, a press or the
// wheel (settings-spacing 7). The kit has no call that blocks a hover under a layer, so the
// rail, the list and the rows ask (covered()).
test("nothing under the settings card or the keys sheet reacts: the rail and its cards, the list's press, pointer and wheel, the rows' hovers", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const ks = keys();
  const rail = () => { H.rec = []; v.railView(theme); const r = rec; H.rec = null; return r; };
  const live = (r) => r.filter((e) => ["on_hover", "on_scroll_wheel", "on_click", "tooltip"].includes(e[0])).length;
  const hovers = () => rail().filter((e) => e[0] === "on_hover").map((e) => e[1]).slice(1);
  let hovered = 0;
  const el = { text_color() { return this; }, when(c, f) { return c ? f(this) : this; }, hover() { hovered++; return this; } };
  let stopped = 0;
  const ev = { ...cx, stop_propagation() { stopped++; } };
  expect(live(rail())).toBeGreaterThan(0);
  v.reveal(theme, el);
  expect(hovered).toBe(1);
  for (const side of ["right", "left"]) {
    for (const page of ["main", "links", "senders"]) {
      v.prefs = { ...v.prefs, railSide: side };
      // A tick's card is open when the card opens: it closes, and does not come back after.
      hovers()[1](true, cx);
      expect(v.railHover).toBe(ks[1]);
      v.action("settings", cx);
      v.setPage = page;
      expect(v.settingsOpen).toBe(true);
      expect(v.railHover).toBe(null);
      const r = rail();
      expect(live(r)).toBe(0);
      expect(idsIn(r).some((x) => x.startsWith("th-tick-card-") || x === "th-rail-card")).toBe(false);
      const c = frame(v, cx);
      // The list: a press, the pointer and the wheel do nothing.
      const press = v.pressAt;
      const moved = v.mouseX;
      onOf(c, "threads-body", "on_mouse_move")({ position: { x: 9, y: 9 }, local_position: { x: 9, y: 9 } }, cx);
      onOf(c, "threads-body", "on_mouse_down")({ position: { x: 5, y: 5 }, local_position: { x: 5, y: 5 }, bounds: { width: 500 }, click_count: 2 }, cx);
      expect(v.pressAt).toBe(press);
      expect(v.mouseX).toBe(moved);
      v.follow = true;
      onOf(c, "threads-listbox", "on_scroll_wheel")({ delta: { y: 40 } }, cx);
      expect(v.follow).toBe(true);
      // The rows: no hover fill, no reveal, no info card.
      hovered = 0;
      v.reveal(theme, el);
      expect(hovered).toBe(0);
      expect(c.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-hover-"))).toEqual([]);
      // The wheel over the card or its clear layer stops at the layer, after the card's own
      // scroll (drawn over it) has run.
      stopped = 0;
      onOf(c, "th-set-catch", "on_scroll_wheel")({ delta: { y: 40 } }, ev);
      expect(stopped).toBe(1);
      v.closeSettings();
      expect(live(rail())).toBeGreaterThan(0);
    }
  }
  // The keys sheet too.
  v.action("keys", cx);
  expect(v.keysOpen).toBe(true);
  expect(live(rail())).toBe(0);
  const c = frame(v, cx);
  stopped = 0;
  onOf(c, "th-keys-scrim", "on_scroll_wheel")({ delta: { y: 40 } }, ev);
  expect(stopped).toBe(1);
  v.action("keys", cx);
  expect(live(rail())).toBeGreaterThan(0);
  hovered = 0;
  v.reveal(theme, el);
  expect(hovered).toBe(1);
});

// settings-spacing 1 to 5 and 8: one inset on every band, so the title, the tabs, the labels
// and the foot share a left edge; a 4 px grid; the comma key's cap gone from the head (it is
// in the sliders icon's tooltip and on the keys sheet); readable text no fainter than muted.
test("the card's spacing: a 16 px inset on every band, 40 px head and foot, no tab band, 28 px rows, muted helper text, no comma key in the head", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.width = 545; v.paneW = 573; v.rootH = 700;
  v.action("settings", cx);
  const muted = theme.muted;
  const of = (fn) => { H.rec = []; fn(); const c = rec; H.rec = null; return c; };
  // From an element's id to the next id.
  const own = (c, id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
  const head = of(() => v.cardHead(theme, false, () => {}, 16));
  for (const x of [["h", 40], ["px", 16], ["text_size", 14], ["mr", -5]]) expect(head).toContainEqual(x);
  expect(strsOf(head)).toEqual(["Settings"]);
  expect(of(() => v.cardHead(theme, true, () => {}, 16))).toContainEqual(["ml", -5]);
  expect(typeof v.cardTabs).toBe("undefined");
  const foot = of(() => v.cardFoot(theme, 16));
  for (const x of [["h", 40], ["px", 16], ["text_size", 12], ["text_color", muted]]) expect(foot).toContainEqual(x);
  let c = cardOf(v);
  for (const x of [["px", 16], ["py", 16], ["gap", 20]]) expect(own(c, "th-set-rows-main")).toContainEqual(x);
  // A switch: 32 by 18 with a 14 px knob; off, its track has a muted outline.
  const hints = own(c, "th-set-hints");
  for (const x of [["min_h", 28], ["w", 32], ["h", 18], ["size", 14], ["border_1"], ["border_color", muted]]) expect(hints).toContainEqual(x);
  // The colors: one line beside the name at 440, 24 px dots 2 px apart, Plain with a muted edge.
  expect(own(c, "th-bubbleColor-row")).toContainEqual(["min_h", 28]);
  expect(own(c, "th-bubbleColor-blue")).toContainEqual(["size", 24]);
  expect(own(c, "th-bubbleColor-plain")).toContainEqual(["border_color", muted]);
  // Reset's line is under the button, muted, whole.
  expect(strsOf(c)).toContain("Link rules, sender rules and the quote key stay.");
  // The file's path: muted 11.5 mono, cut at a slash, whole in its tooltip.
  const path = own(c, "th-set-path");
  for (const x of [["text_size", 11.5], ["text_color", muted]]) expect(path).toContainEqual(x);
  const full = path.find((e) => e[0] === "tooltip")[1];
  const shown = strsOf(path).at(-1);
  expect(shown === full || (shown.startsWith("…/") && full.endsWith(shown.slice(1)))).toBe(true);
  // A 336 px card: the dots under the name, 6 px below it.
  v.paneW = 360;
  c = cardOf(v);
  expect(own(c, "th-bubbleColor-row")).toContainEqual(["gap", 6]);
  expect(strsOf(c)).toContain("Copy path");
  // Under 320: a 12 px inset, and Copy.
  v.paneW = 330;
  c = cardOf(v);
  expect(own(c, "th-set-rows-main")).toContainEqual(["px", 12]);
  expect(strsOf(c)).toContain("Copy");
  const narrow = strsOf(own(c, "th-set-path")).at(-1);
  expect(narrow.startsWith("…/")).toBe(true);
  expect(narrow.length).toBeLessThan(full.length);
});

test("the Link rules page, read only: each rule with its type icon, name, description, example and address, On or Off, or why it is not working", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.applyPrefs(JSON.stringify({ links: [
    { name: "Ticket", type: "ticket", description: "Our tracker", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example/ACME-$1", example: "Fixed in ACME-412." },
    { name: "PR", type: "pull-request", pattern: "#(\\d{1,5})\\b", url: "https://git.example/{repo}/pull/$1", example: "See #58.", on: false },
    { name: "Broken", pattern: "x(", url: "https://x.example/$1" },
    { name: "Bare", pattern: "\\bBUG-(\\d+)\\b", url: "https://bugs.example/$1" },
    { name: "Miss", pattern: "\\bZED-(\\d+)\\b", url: "https://z.example/$1", example: "nothing here" },
  ] }));
  v.action("settings", cx);
  const g = strsOf(cardOf(v));
  expect(g).toEqual(expect.arrayContaining(["Link rules", "5", "1 not working"]));
  // The row opens the page.
  onOf(cardOf(v), "th-set-links", "on_click")({}, cx);
  expect(v.setPage).toBe("links");
  const c = cardOf(v);
  const s = strsOf(c);
  expect(idsIn(c)).toContain("th-set-back");
  expect(idsIn(c)).not.toContain("th-set-tab-general"); // no tabs and no preview on the page
  expect(idsIn(c)).not.toContain("th-set-preview");
  for (const x of ["Link rules", "A link rule turns text in a reply into a link. A rule can make ACME-412 open its ticket.", "Rules · 5",
    "Ticket", "Our tracker", "Fixed in ", "ACME-412", "https://tracker.example/ACME-412",
    "PR", "Off", "This session has no repository, so this rule links nothing here.",
    "Broken", "Not working: pattern not valid", "Bare", "No example yet", "\\bBUG-(\\d+)\\b", "Miss", "Finds nothing in its example",
    "When two rules match the same text, the higher one wins."]) expect(s).toContain(x);
  expect(c).toContainEqual(["underline"]);
  // A switch on each rule that runs; a warning mark in its place on one that does not.
  expect(idsIn(c)).toEqual(expect.arrayContaining(["th-rule-on-1", "th-rule-on-2", "th-rule-on-4"]));
  expect(idsIn(c)).not.toContain("th-rule-on-3");
  const icons = c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  expect(icons).toEqual(expect.arrayContaining(["ticket.svg", "git-pull-request.svg", "regex.svg", "alert.svg"]));
  // With the session's repository, the PR rule's example shows its address (and it stays off).
  v.remote = { ...v.remote, repo: "acme/exports", owner: "acme" };
  expect(strsOf(cardOf(v))).toContain("https://git.example/acme/exports/pull/58");
  expect(v.links.map((r) => r.name)).toEqual(["Ticket", "Bare", "Miss"]);
  // Esc closes the card from the page; Back returns to the tabs.
  onOf(cardOf(v), "th-set-back", "on_click")?.({}, cx);
  const back = cardOf(v);
  const at = back.findIndex((e) => e[0] === "id" && e[1] === "th-set-back");
  if (at >= 0) back.slice(at).find((e) => e[0] === "on_click").at(-1)({}, cx);
  expect(v.setPage).toBe("main");
  v.setPage = "links";
  v.key(keyEv("escape"), cx);
  expect(v.settingsOpen).toBe(false);
  // No rules: the page says so.
  v.applyPrefs("{}");
  v.action("settings", cx);
  v.setPage = "links";
  expect(strsOf(cardOf(v))).toContain("No rules yet.");
});

test("a rule that turned slow on a reply shows Not working with the reason on the page and in the count", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.applyPrefs(JSON.stringify({ links: [{ name: "Slowish", pattern: "\\bZ-(\\d+)\\b", url: "https://z.example/$1", example: "Z-1" }] }));
  v.links[0].slow = "too slow on a reply; skipped until the rule changes";
  v.action("settings", cx);
  expect(strsOf(cardOf(v))).toContain("1 not working");
  v.setPage = "links";
  const c = cardOf(v);
  expect(strsOf(c)).toContain("Not working: too slow on a reply; skipped until the rule changes");
  expect(strsOf(c)).not.toContain("Finds nothing in its example");
  // A change to the file compiles it again, and it runs.
  v.applyPrefs(JSON.stringify({ links: [{ name: "Slowish", pattern: "\\bZ-(\\d+)\\b", url: "https://z.example/a/$1", example: "Z-1" }] }));
  expect(v.links[0].slow).toBe(undefined);
});

// ---- link rules changed on the card (chat-look round 10; settings-links) ----

function typeIn(v, k, text, cx) { v.ruleInputs[k].set_value(text); v.ruleInputs[k].handlers.change({}, cx); }

test("a fresh install has the pull request rule, on; the first write records it, and a file without links has none", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  H.keepSettings = true;
  cx.pending = [];
  try {
    v.applyPrefs(null);
    expect(v.linkList.map((r) => [r.name, r.type, r.on, r.why])).toEqual([["Pull request", "pull-request", true, null]]);
    expect(v.links.length).toBe(1);
    v.remote = { ...v.remote, repo: "acme/exports", owner: "acme" };
    expect(v.linkOne("Merged in #58 today.").md).toContain("https://github.com/acme/exports/pull/58");
    settingsWrites.length = 0;
    v.action("textSize:+", cx);
    await settleAll(cx);
    const w = JSON.parse(settingsWrites.at(-1));
    expect(w.links).toEqual([{ name: "Pull request", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1", example: "Merged in #58.", type: "pull-request" }]);
    expect(w.textSize).toBe(15);
    v.applyPrefs(JSON.stringify({ textSize: 14 }));
    expect(v.linkList).toEqual([]);
  } finally { done(v); }
});

test("the switch on a row turns a rule off and on, written to the file; an off rule links nothing and is dimmed with Off", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-on-1", "on_click")({}, cx);
    expect(v.links.map((r) => r.name)).toEqual(["Hash"]);
    await settleAll(cx);
    expect(lastLinks()[0]).toEqual({ ...RULES[0], on: false });
    expect(JSON.parse(settingsWrites.at(-1)).textSize).toBe(15);
    const c = cardOf(v);
    expect(strsOf(c)).toContain("Off");
    expect(v.settingsOpen).toBe(true); // the press stays in the card and opens nothing
    expect(v.ruleEdit).toBe(null);
    onOf(c, "th-rule-on-1", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()[0]).toEqual(RULES[0]);
    expect(v.links.map((r) => r.name)).toEqual(["Ticket", "Hash"]);
  } finally { done(v); }
});

test("Edit and Delete: icon buttons on every row before its switch, with a tooltip and a spoken label; Delete takes the rule at once, and Undo puts it back where it was", async () => {
  const { v, cx } = await rulesPane();
  try {
    let c = cardOf(v);
    // On every row, not only under the pointer, and the row has no hover handler for them.
    expect(idsIn(c)).toEqual(expect.arrayContaining(["th-rule-edit-btn-1", "th-rule-delete-btn-1", "th-rule-edit-btn-2", "th-rule-delete-btn-2"]));
    expect(onOf(c, "th-rule-1", "on_hover")).toBe(null);
    expect(strsOf(c)).not.toContain("Change");
    expect(strsOf(c)).not.toContain("Remove");
    // Name, Edit, Delete, then the switch: the switch stays last, in a 36 by 24 hit area.
    const ids = idsIn(c);
    expect(ids.indexOf("th-rule-edit-btn-1")).toBeLessThan(ids.indexOf("th-rule-delete-btn-1"));
    expect(ids.indexOf("th-rule-delete-btn-1")).toBeLessThan(ids.indexOf("th-rule-on-1"));
    const own = (id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
    for (const [id, tip, icon] of [["th-rule-edit-btn-1", "Edit rule", "pencil"], ["th-rule-delete-btn-1", "Delete rule", "trash"]]) {
      const b = own(id);
      for (const x of [["size", 24], ["rounded", 5], ["text_color", theme.muted], ["tooltip", tip], ["accessibility_label", tip], ["role", "button"]]) expect(b).toContainEqual(x);
      expect(b.some((e) => e[0] === "svg" && String(e[1]).endsWith(`/${icon}.svg`))).toBe(true);
      // Lucide outlines at the mod's 1.5 stroke.
      expect(readFileSync(new URL(`../mods/agent-threads/${icon}.svg`, import.meta.url), "utf8")).toContain('stroke-width="1.5"');
    }
    for (const x of [["w", 36], ["h", 24]]) expect(own("th-rule-on-1")).toContainEqual(x);
    // Edit opens the rule, as a press on the row does.
    onOf(c, "th-rule-edit-btn-1", "on_click")({}, cx);
    expect(v.ruleEdit.at).toBe(0);
    v.closeRule();
    onOf(cardOf(v), "th-rule-delete-btn-1", "on_click")({}, cx);
    expect(v.linkList.map((r) => r.name)).toEqual(["Hash"]);
    await settleAll(cx);
    expect(lastLinks()).toEqual([RULES[1]]);
    c = cardOf(v);
    expect(strsOf(c)).toContain("Deleted Ticket.");
    expect(idsIn(c)).toContain("th-rule-undo-line");
    expect(v.ruleUndo.at).toBe(0); // drawn where the rule was
    onOf(c, "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()).toEqual(RULES);
    expect(strsOf(cardOf(v))).not.toContain("Deleted Ticket.");
    // Undo lasts until the page is left.
    v.removeRule(1, cx);
    expect(v.ruleUndo).not.toBe(null);
    v.action("settingsPage:main", cx);
    expect(v.ruleUndo).toBe(null);
    await settleAll(cx);
  } finally { done(v); }
});

// settings-spacing 6: a rule's card 12 px in, its lines 4 px apart, a 14 px type icon 8 px
// from a 13 px name, readable text muted, cards 8 px apart; nothing pressed under 24 px.
test("Link rules spacing: 12 px cards, muted lines, a 32 px Undo line with a 24 px Undo, 24 px small buttons", async () => {
  const { v, cx } = await rulesPane();
  try {
    let c = cardOf(v);
    const own = (id) => { const at = c.findIndex((e) => e[0] === "id" && e[1] === id); let end = c.findIndex((e, j) => j > at && e[0] === "id"); if (end < 0) end = c.length; return c.slice(at, end); };
    const row = own("th-rule-1");
    for (const x of [["p", 12], ["gap", 4], ["gap", 8], ["size", 14], ["text_size", 13], ["font_semibold"]]) expect(row).toContainEqual(x);
    v.removeRule(0, cx);
    c = cardOf(v);
    for (const x of [["min_h", 32], ["text_color", theme.muted]]) expect(own("th-rule-undo-line")).toContainEqual(x);
    expect(own("th-rule-undo")).toContainEqual(["h", 24]);
    expect(strsOf(c)).toContain("Undo");
    await settleAll(cx);
    H.rec = []; v.miniButton(theme, "x", "Use", () => {}); const m = rec; H.rec = null;
    expect(m).toContainEqual(["h", 24]);
  } finally { done(v); }
});

test("a press on a row opens the rule in place with its fields; Keep rule writes it, keeping keys this version does not know; Esc and Discard drop the change", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    expect(v.ruleEdit.at).toBe(0);
    expect(Object.fromEntries(Object.entries(v.ruleInputs).map(([k, i]) => [k, i.value()]))).toEqual({ name: "Ticket", description: "", pattern: RULES[0].pattern, url: RULES[0].url, example: RULES[0].example });
    let c = cardOf(v);
    const s = strsOf(c);
    for (const x of ["Type", "Ticket key", "Name", "Description", "Finds", "Opens", "Example", "A JavaScript regular expression. Capitals count.", "Reference", "Keep rule", "Discard", "Duplicate", "Delete", "ACME-412", "https://tracker.example/ACME-412"]) expect(s).toContain(x);
    expect(s).not.toContain("Move up"); // the first rule
    expect(idsIn(c)).toContain("th-rule-edit-1");
    expect(idsIn(c)).not.toContain("th-rule-1");
    expect(idsIn(c)).not.toContain("th-rule-add");
    // Open goes to the address, Reference to the pattern sheet, with Herdr's URL opener.
    H.log = [];
    onOf(c, "th-rule-open", "on_click")({}, cx);
    onOf(c, "th-rule-reference", "on_click")({}, cx);
    expect(log.filter((x) => x[0] === "open_url").map((x) => x[1])).toEqual(["https://tracker.example/ACME-412", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_expressions/Cheatsheet"]);
    // A change, kept.
    typeIn(v, "description", "Our tracker", cx);
    typeIn(v, "example", "Shipped ACME-7.", cx);
    expect(strsOf(cardOf(v))).toContain("https://tracker.example/ACME-7");
    v.ruleInputs.name.handlers.submit({}, cx); // Enter in a field keeps it
    expect(v.ruleEdit).toBe(null);
    await settleAll(cx);
    expect(lastLinks()[0]).toEqual({ name: "Ticket", type: "ticket", description: "Our tracker", pattern: RULES[0].pattern, url: RULES[0].url, example: "Shipped ACME-7.", keepMe: 1 });
    expect(strsOf(cardOf(v))).toContain("Our tracker");
    // Esc from a field closes the rule, not the card, and writes nothing.
    const n = settingsWrites.length;
    onOf(cardOf(v), "th-rule-2", "on_click")({}, cx);
    v.ruleInputs.name.handlers.focus({}, cx);
    typeIn(v, "name", "Changed", cx);
    v.key(keyEv("escape"), cx);
    expect([v.ruleEdit, v.settingsOpen, v.fieldFocused]).toEqual([null, true, null]);
    // Esc with no field focused, and Discard, do the same.
    onOf(cardOf(v), "th-rule-2", "on_click")({}, cx);
    v.action("escape", cx);
    expect([v.ruleEdit, v.settingsOpen]).toEqual([null, true]);
    onOf(cardOf(v), "th-rule-2", "on_click")({}, cx);
    c = cardOf(v);
    onOf(c, "th-rule-discard", "on_click")({}, cx);
    expect(v.ruleEdit).toBe(null);
    await settleAll(cx);
    expect(settingsWrites.length).toBe(n);
    expect(v.linkList[1].name).toBe("Hash");
  } finally { done(v); }
});

test("Add rule: three types, Custom first; a type fills an untouched new rule, and after the first change to Finds, Opens or Example it is only the label", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    let c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["New rule, not kept yet", "Custom", "Write it yourself.", "Ticket key", "Pull request", "Links a ticket key such as ACME-412 to its ticket."]));
    expect(idsIn(c).indexOf("th-rule-new")).toBeGreaterThan(idsIn(c).indexOf("th-rule-2"));
    expect(v.ruleEdit.draft.type).toBe("custom");
    expect(strsOf(c)).not.toContain("Duplicate");
    onOf(c, "th-rule-type-ticket", "on_click")({}, cx);
    expect(v.ruleInputs.pattern.value()).toBe("\\bACME-(\\d+)\\b");
    expect(v.ruleInputs.name.value()).toBe("Ticket");
    expect(strsOf(cardOf(v))).toContain("https://tracker.example.com/ACME-412");
    // The rule above takes the same text first, and the line says so.
    expect(strsOf(cardOf(v))).toContain("Ticket is higher in the list and takes this text first. Keep this rule, then Move up to put it above.");
    onOf(cardOf(v), "th-rule-type-custom", "on_click")({}, cx);
    expect([v.ruleInputs.pattern.value(), v.ruleInputs.name.value()]).toEqual(["", ""]);
    // Typed: the three rows fold to one line, and a type no longer fills.
    typeIn(v, "pattern", "\\bBUG-(\\d+)\\b", cx);
    c = cardOf(v);
    expect(idsIn(c)).toContain("th-rule-type-change");
    expect(idsIn(c)).not.toContain("th-rule-type-ticket");
    onOf(c, "th-rule-type-change", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("The label changes; the fields stay.");
    onOf(cardOf(v), "th-rule-type-ticket", "on_click")({}, cx);
    expect(v.ruleInputs.pattern.value()).toBe("\\bBUG-(\\d+)\\b");
    expect(v.ruleEdit.draft.type).toBe("ticket");
    expect(idsIn(cardOf(v))).not.toContain("th-rule-type-ticket");
    typeIn(v, "url", "https://bugs.example/$1", cx);
    typeIn(v, "name", "Bug", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()[2]).toEqual({ name: "Bug", type: "ticket", pattern: "\\bBUG-(\\d+)\\b", url: "https://bugs.example/$1" });
    // The description takes 80 characters at most.
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    typeIn(v, "description", "x".repeat(90), cx);
    expect(v.ruleInputs.description.value().length).toBe(80);
  } finally { done(v); }
});

test("a fault shows when typing stops or the field is left, never at a key; once shown it follows each key and goes the moment the rule runs", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-2", "on_click")({}, cx);
    cx.timers = [];
    typeIn(v, "pattern", "#(\\d+", cx);
    let c = cardOf(v);
    expect(strsOf(c).some((x) => x.startsWith("Not working"))).toBe(false);
    // The result line keeps the last one that worked, dimmed.
    expect(strsOf(c)).toContain("https://h.example/58");
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-rule-result");
    expect(c.slice(at, at + 3)).toContainEqual(["opacity", 0.45]);
    // A second key restarts the pause: the first timer finds a newer key and does nothing.
    typeIn(v, "pattern", "#(\\d+x", cx);
    const [first] = cx.timers;
    first.fn(cx);
    expect(v.ruleEdit.shown.pattern).toBe(null);
    cx.flush(REASON_MS);
    expect(strsOf(cardOf(v))).toContain("Not working: pattern not valid");
    expect(cardOf(v)).toContainEqual(["border_color", theme.blocked]);
    // Mended: gone at that key, and the result is back at full strength.
    typeIn(v, "pattern", "#(\\d+)", cx);
    c = cardOf(v);
    expect(strsOf(c).some((x) => x.startsWith("Not working"))).toBe(false);
    const at2 = c.findIndex((e) => e[0] === "id" && e[1] === "th-rule-result");
    expect(c.slice(at2, at2 + 3)).not.toContainEqual(["opacity", 0.45]);
    // Leaving the field shows it at once.
    typeIn(v, "url", "ftp://h.example/$1", cx);
    expect(v.ruleEdit.shown.url).toBe(null);
    v.ruleInputs.url.handlers.blur({}, cx);
    expect(strsOf(cardOf(v))).toContain("Not working: url must start with https:// or http:// and a fixed host; placeholders only in the path");
    // Keep rule does not keep a rule that would not run: it stays open, nothing is written.
    const n = settingsWrites.length;
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.ruleEdit).not.toBe(null);
    await settleAll(cx);
    expect(settingsWrites.length).toBe(n);
    // An empty field is not a fault until Keep rule.
    v.closeRule();
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    v.ruleInputs.pattern.handlers.blur({}, cx);
    cx.flush(REASON_MS);
    expect(v.ruleEdit.shown).toEqual({ pattern: null, url: null });
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.ruleEdit.shown).toEqual({ pattern: "no pattern", url: "no url" });
    expect(strsOf(cardOf(v))).toEqual(expect.arrayContaining(["Not working: no pattern", "Not working: no url"]));
  } finally { done(v); }
});
const REASON_MS = 1500;

test("a kept rule that is not working opens with its reason; Move up and Duplicate", async () => {
  const { v, cx } = await rulesPane([...RULES, { name: "Broken", pattern: "x(", url: "https://x.example/$1" }, { name: "Late", pattern: "ACME-(\\d+)", url: "https://late.example/$1", example: "ACME-9" }]);
  try {
    onOf(cardOf(v), "th-rule-3", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("Not working: pattern not valid");
    v.closeRule();
    onOf(cardOf(v), "th-rule-4", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("Ticket is higher in the list and takes this text first. Move up puts this rule above it.");
    for (let i = 0; i < 3; i++) onOf(cardOf(v), "th-rule-up", "on_click")({}, cx);
    expect(v.ruleEdit.at).toBe(0);
    expect(idsIn(cardOf(v))).not.toContain("th-rule-up");
    expect(strsOf(cardOf(v)).some((x) => x.includes("takes this text first"))).toBe(false);
    await settleAll(cx);
    expect(lastLinks().map((r) => r.name)).toEqual(["Late", "Ticket", "Hash", "Broken"]);
    onOf(cardOf(v), "th-rule-dup", "on_click")({}, cx);
    expect([v.ruleEdit.at, v.ruleEdit.insertAt, v.ruleInputs.name.value()]).toEqual([null, 1, "Late copy"]);
    expect(idsIn(cardOf(v))).toContain("th-rule-type-change"); // a copy is never refilled by a type
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => r.name)).toEqual(["Late", "Late copy", "Ticket", "Hash", "Broken"]);
  } finally { done(v); }
});

test("no rules: the two types that fill a rule in dashed boxes, and Use opens one filled; a file that does not read as settings cannot be changed here", async () => {
  const { v, cx } = await rulesPane([]);
  try {
    let c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["No rules yet.", "Templates, not rules until you keep one", "Ticket key", "Pull request", "Links a number such as #58 to that pull request in this repository.", "Add rule"]));
    expect(c).toContainEqual(["border_dashed"]);
    onOf(c, "th-rule-use-pull-request", "on_click")({}, cx);
    expect(v.ruleEdit.draft.type).toBe("pull-request");
    expect(v.ruleInputs.url.value()).toBe("https://github.com/{repo}/pull/$1");
    expect(strsOf(cardOf(v))).toContain("This session has no repository, so this rule links nothing here.");
    expect(strsOf(cardOf(v))).not.toContain("Templates, not rules until you keep one");
    v.closeRule();
    // A hand edit that does not parse: the rules show, with no switch, no Add rule and no editor.
    v.applyPrefs(JSON.stringify({ links: RULES }));
    v.applyPrefs("{ not json");
    c = cardOf(v);
    expect(idsIn(c)).not.toContain("th-rule-on-1");
    expect(idsIn(c)).not.toContain("th-rule-add");
    expect(strsOf(c)).toContain("The settings file does not read as settings now, so rules change only in the file until it is fixed.");
    v.openRule(0);
    expect(v.ruleEdit).toBe(null);
  } finally { done(v); }
});

// The merge of the settings card with sender rules: a link rule change worked out the notes
// again from the link rules alone, and the sender rules' notes went from the card.
test("a link rule kept, switched or deleted on the card leaves the sender rules and their notes, which show on the Sender rules page", async () => {
  const { v, cx } = await rulesPane();
  try {
    const bad = "Sender rule 1: pattern has no (?<sender>...) group";
    const why = "Not working: pattern has no (?<sender>...) group";
    const onSenders = () => { v.setPage = "senders"; const s = strsOf(cardOf(v)); v.setPage = "links"; return s; };
    const file = JSON.stringify({ textSize: 15, links: RULES, senders: [{ pattern: "^From (\\w+):" }] });
    recordFiles[v.prefsPath()] = file;
    v.applyPrefs(file);
    expect(strsOf(cardOf(v))).not.toContain(bad);
    expect(onSenders()).toContain(why);
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-7.", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.prefsNotes).toContain(bad);
    expect(onSenders()).toContain(why);
    await settleAll(cx);
    expect(lastLinks()[0].example).toBe("Fixed in ACME-7.");
    expect(JSON.parse(settingsWrites.at(-1)).senders).toEqual([{ pattern: "^From (\\w+):" }]);
    for (const press of [() => v.toggleRule(1, cx), () => v.removeRule(1, cx)]) {
      press();
      expect(v.prefsNotes).toContain(bad);
      await settleAll(cx);
      expect(onSenders()).toContain(why);
    }
  } finally { done(v); }
});

const ABCD = ["A", "B", "C", "D"].map((n) => ({ name: n, pattern: `\\b${n}-(\\d+)\\b`, url: `https://${n.toLowerCase()}.example/$1` }));

test("an open rule follows its rule when the list changes under it: Keep never writes over another rule", async () => {
  const { v, cx } = await rulesPane(ABCD);
  try {
    // Open C, remove A from its row, keep C: C changes, D stays.
    onOf(cardOf(v), "th-rule-3", "on_click")({}, cx);
    v.removeRule(0, cx);
    expect(v.ruleEdit.at).toBe(1);
    typeIn(v, "example", "C-7", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => [r.name, r.example ?? null])).toEqual([["B", null], ["C", "C-7"], ["D", null]]);
    // A hand edit that adds a rule above: the open rule follows it.
    v.applyPrefs(JSON.stringify({ links: ABCD }));
    onOf(cardOf(v), "th-rule-3", "on_click")({}, cx);
    v.applyPrefs(JSON.stringify({ links: [{ name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" }, ...ABCD] }));
    expect(v.ruleEdit.at).toBe(3);
    typeIn(v, "name", "C2", cx);
    v.keepRule(cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => r.name)).toEqual(["X", "A", "B", "C2", "D"]);
    // A hand edit that changes the open rule: it becomes a new rule where it was, typed text kept.
    v.applyPrefs(JSON.stringify({ links: ABCD }));
    onOf(cardOf(v), "th-rule-3", "on_click")({}, cx);
    typeIn(v, "example", "C-9", cx);
    v.applyPrefs(JSON.stringify({ links: [ABCD[0], ABCD[1], { ...ABCD[2], url: "https://c.example/x/$1" }, ABCD[3]] }));
    expect([v.ruleEdit.at, v.ruleEdit.insertAt, v.ruleEdit.lost]).toEqual([null, 2, true]);
    expect(strsOf(cardOf(v))).toContain("This rule changed in the file or was removed. Keep rule adds it as a new rule.");
    v.keepRule(cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => [r.name, r.url])).toEqual([["A", ABCD[0].url], ["B", ABCD[1].url], ["C", ABCD[2].url], ["C", "https://c.example/x/$1"], ["D", ABCD[3].url]]);
  } finally { done(v); }
});

test("Undo puts a removed rule back beside the same neighbor, whatever was added meanwhile", async () => {
  const { v, cx } = await rulesPane(ABCD);
  try {
    v.removeRule(2, cx); // C, after B
    await settleAll(cx);
    // A rule kept above it, here and by hand.
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    v.duplicateRule();
    v.keepRule(cx);
    await settleAll(cx);
    v.applyPrefs(JSON.stringify({ links: [{ name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" }, ...lastLinks()] }));
    recordFiles[v.prefsPath()] = v.prefsRaw;
    expect(v.linkList.map((r) => r.name)).toEqual(["X", "A", "A copy", "B", "D"]);
    v.undoRemove(cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => r.name)).toEqual(["X", "A", "A copy", "B", "C", "D"]);
    // The first rule removed goes back before the rule that followed it.
    v.removeRule(0, cx);
    await settleAll(cx);
    expect(lastLinks()[0].name).toBe("A");
    v.applyPrefs(JSON.stringify({ links: [{ name: "Y", pattern: "\\bY-(\\d+)\\b", url: "https://y.example/$1" }, ...lastLinks()] }));
    recordFiles[v.prefsPath()] = v.prefsRaw;
    v.undoRemove(cx);
    await settleAll(cx);
    expect(lastLinks().map((r) => r.name).slice(0, 3)).toEqual(["Y", "X", "A"]);
  } finally { done(v); }
});

const NOT_LIST = "\"links\" in settings.json is not a list, so the rule change was not saved. Fix the file first.";
const MOVED = "The rules in settings.json changed while this change was saved, so it was not saved. The list shows the file now.";

// Review of PR 97, M2: a hand edit that makes "links" a string is never written over.
test("Undo, Delete and the switch write nothing while \"links\" in the file is not a list, and the card says why", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-delete-btn-1", "on_click")({}, cx);
    await settleAll(cx);
    expect(strsOf(cardOf(v))).toContain("Deleted Ticket.");
    // In an editor "links" becomes the string "oops", and the pane reads it.
    const oops = `${JSON.stringify({ textSize: 15, links: "oops" }, null, 2)}\n`;
    recordFiles[v.prefsPath()] = oops;
    v.applyPrefs(oops);
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(recordFiles[v.prefsPath()]).toBe(oops);
    const c = cardOf(v);
    expect(strsOf(c)).toContain(NOT_LIST);
    expect(strsOf(c)).toContain("\"links\" in the settings file is not a list now, so rules change only in the file until it is fixed.");
    expect(v.ruleUndo).not.toBe(null); // Undo waits for the file to be fixed
    // Delete and the switch are not drawn now; called anyway, they write nothing and say why.
    expect(idsIn(c)).not.toContain("th-rule-delete-btn-2");
    expect(idsIn(c)).not.toContain("th-rule-on-2");
    for (const press of [() => v.removeRule(0, cx), () => v.toggleRule(0, cx)]) {
      v.prefsError = null;
      press();
      await settleAll(cx);
      expect(settingsWrites).toEqual([]);
      expect(v.prefsError).toBe(NOT_LIST);
    }
    expect(recordFiles[v.prefsPath()]).toBe(oops);
    // The file fixed: Undo puts the rule back.
    const fixed = JSON.stringify({ textSize: 15, links: [RULES[1]] });
    recordFiles[v.prefsPath()] = fixed;
    v.applyPrefs(fixed);
    expect(strsOf(cardOf(v))).not.toContain(NOT_LIST);
    onOf(cardOf(v), "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()).toEqual(RULES);
  } finally { done(v); }
});

test("a press that races the hand edit to a non-list \"links\" (the pane has not read it yet) writes nothing and says why", async () => {
  for (const which of ["delete", "switch", "undo"]) {
    const { v, cx } = await rulesPane();
    try {
      H.settingsStale = true;
      if (which === "undo") { v.removeRule(0, cx); await settleAll(cx); }
      const before = v.prefsRaw;
      const oops = JSON.stringify({ textSize: 15, links: "oops" });
      recordFiles[v.prefsPath()] = oops; // on disk, not read yet
      settingsWrites.length = 0;
      const c = cardOf(v);
      expect(v.prefsRaw).toBe(before);
      if (which === "delete") onOf(c, "th-rule-delete-btn-1", "on_click")({}, cx);
      if (which === "switch") onOf(c, "th-rule-on-1", "on_click")({}, cx);
      if (which === "undo") onOf(c, "th-rule-undo", "on_click")({}, cx);
      await settleAll(cx);
      expect(settingsWrites).toEqual([]);
      expect(recordFiles[v.prefsPath()]).toBe(oops);
      // The pane shows the file as it is, and the card says why.
      expect(v.prefsRaw).toBe(oops);
      expect(v.linkList).toEqual([]);
      expect(strsOf(cardOf(v))).toContain(NOT_LIST);
    } finally { done(v); }
  }
});

// Review of PR 97, L1: the card's change to the rules never replaces a newer list in the file.
test("a rule change whose save finds the file's rules changed writes nothing over them; a change to other keys still merges", async () => {
  const { v, cx } = await rulesPane();
  try {
    H.settingsStale = true;
    // An editor adds a rule in the same moment as the switch is pressed.
    const X = { name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" };
    const edited = JSON.stringify({ textSize: 15, links: [X, ...RULES] });
    recordFiles[v.prefsPath()] = edited;
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-on-1", "on_click")({}, cx);
    expect(v.links.map((r) => r.name)).toEqual(["Hash"]); // shown at once
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(recordFiles[v.prefsPath()]).toBe(edited);
    expect(v.linkList.map((r) => [r.name, r.on])).toEqual([["X", true], ["Ticket", true], ["Hash", true]]);
    expect(strsOf(cardOf(v))).toContain(MOVED);
    // From the list it now shows, the same press is written.
    onOf(cardOf(v), "th-rule-on-2", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()).toEqual([X, { ...RULES[0], on: false }, RULES[1]]);
    expect(strsOf(cardOf(v))).not.toContain(MOVED);
    // An editor changes only the text size: the rules match, so the change is written on top.
    const sized = JSON.stringify({ ...JSON.parse(recordFiles[v.prefsPath()]), textSize: 17 });
    recordFiles[v.prefsPath()] = sized;
    v.removeRule(0, cx);
    await settleAll(cx);
    const w = JSON.parse(settingsWrites.at(-1));
    expect(w.links).toEqual([{ ...RULES[0], on: false }, RULES[1]]);
    expect(w.textSize).toBe(17);
    expect(v.prefsError).toBe(null);
  } finally { done(v); }
});

// Second review of PR 97, N1: a Delete whose save is refused leaves no Undo behind, so Undo
// cannot write the rule a second time ("X, Ticket, Ticket, Hash").
test("a Delete that is not saved because the file's rules changed offers no Undo", async () => {
  const { v, cx } = await rulesPane();
  try {
    H.settingsStale = true;
    const X = { name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" };
    const edited = JSON.stringify({ textSize: 15, links: [X, ...RULES] });
    recordFiles[v.prefsPath()] = edited; // an editor adds a rule as Delete is pressed
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-delete-btn-1", "on_click")({}, cx);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(recordFiles[v.prefsPath()]).toBe(edited);
    expect(v.linkList.map((r) => r.name)).toEqual(["X", "Ticket", "Hash"]);
    expect(v.ruleUndo).toBe(null);
    const s = strsOf(cardOf(v));
    expect(s).toContain(MOVED);
    expect(s.some((x) => String(x).startsWith("Deleted "))).toBe(false);
    expect(idsIn(cardOf(v))).not.toContain("th-rule-undo");
    // A Delete that is saved still offers Undo, and Undo puts the rule back once.
    H.settingsStale = false;
    onOf(cardOf(v), "th-rule-delete-btn-2", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()).toEqual([X, RULES[1]]);
    expect(idsIn(cardOf(v))).toContain("th-rule-undo");
    onOf(cardOf(v), "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastLinks()).toEqual([X, ...RULES]);
  } finally { done(v); }
});

// Issue 114: a refused Keep rule said why only on the File line at the foot of the page, which
// a tall open rule can push out of view. The same line shows in the open rule too, under its
// buttons. inRule counts it between Keep rule and the File group, onFile after the File note.
const FILE_NOTE = "Rules are kept under \"links\" in the settings file. A change made there shows here within a second.";
const NOT_LIST_NOTE = "\"links\" in the settings file is not a list now, so rules change only in the file until it is fixed.";
function reasonsOf(c, why) {
  const at = c.flatMap((e, i) => (e[0] === "child" && e[1] === why ? [i] : []));
  const file = c.findIndex((e) => e[0] === "child" && (e[1] === FILE_NOTE || e[1] === NOT_LIST_NOTE));
  const keep = c.findIndex((e) => e[0] === "id" && e[1] === "th-rule-keep");
  return { inRule: at.filter((i) => keep >= 0 && i > keep && i < file).length, onFile: at.filter((i) => i > file).length };
}

test("a Keep rule refused because \"links\" is not a list says why in the open rule too, until the file is fixed or the rule closes", async () => {
  const { v, cx } = await rulesPane();
  try {
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-7.", cx);
    // In an editor "links" becomes a string, and the pane reads it: the open rule stays open.
    const oops = JSON.stringify({ textSize: 15, links: "oops" });
    recordFiles[v.prefsPath()] = oops;
    v.applyPrefs(oops);
    settingsWrites.length = 0;
    expect(reasonsOf(cardOf(v), NOT_LIST)).toEqual({ inRule: 0, onFile: 0 });
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(v.ruleEdit).not.toBe(null);
    expect(reasonsOf(cardOf(v), NOT_LIST)).toEqual({ inRule: 1, onFile: 1 });
    // Discard: the reason stays on the File line only.
    onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
    expect(reasonsOf(cardOf(v), NOT_LIST)).toEqual({ inRule: 0, onFile: 1 });
    // Refused again, then the file fixed: the reason goes from both places, the next Keep is written.
    const fixed = JSON.stringify({ textSize: 15, links: RULES });
    recordFiles[v.prefsPath()] = fixed;
    v.applyPrefs(fixed);
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-8.", cx);
    v.applyPrefs(oops);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(reasonsOf(cardOf(v), NOT_LIST)).toEqual({ inRule: 1, onFile: 1 });
    v.applyPrefs(fixed);
    expect(reasonsOf(cardOf(v), NOT_LIST)).toEqual({ inRule: 0, onFile: 0 });
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(v.ruleEdit).toBe(null);
    expect(lastLinks().map((r) => r.example)).toEqual(["Fixed in ACME-8.", RULES[0].example, RULES[1].example]);
    expect(strsOf(cardOf(v))).not.toContain(NOT_LIST);
  } finally { done(v); }
});

test("a Keep rule whose save finds the file's rules changed opens the rule again with what was typed, and says why in it", async () => {
  const { v, cx } = await rulesPane();
  try {
    H.settingsStale = true;
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-7.", cx);
    const X = { name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" };
    const edited = JSON.stringify({ textSize: 15, links: [X, ...RULES] });
    recordFiles[v.prefsPath()] = edited; // an editor adds a rule as Keep rule is pressed
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.ruleEdit).toBe(null); // closed at once, as for a Keep that is written
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(v.linkList.map((r) => r.name)).toEqual(["X", "Ticket", "Hash"]);
    expect(v.ruleEdit?.at).toBe(1);
    expect(v.ruleInputs.example.value()).toBe("Fixed in ACME-7.");
    expect(reasonsOf(cardOf(v), MOVED)).toEqual({ inRule: 1, onFile: 1 });
    // From the list it now shows, the same Keep is written, and the reason goes.
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(v.ruleEdit).toBe(null);
    expect(lastLinks()).toEqual([X, { ...RULES[0], example: "Fixed in ACME-7." }, RULES[1]]);
    expect(strsOf(cardOf(v))).not.toContain(MOVED);
    // Refused again and closed with Discard: the reason stays on the File line only.
    recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 15, links: [X, RULES[1]] });
    onOf(cardOf(v), "th-rule-3", "on_click")({}, cx);
    typeIn(v, "example", "See #59.", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(v.ruleEdit?.at).toBe(1);
    expect(reasonsOf(cardOf(v), MOVED)).toEqual({ inRule: 1, onFile: 1 });
    onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
    expect(reasonsOf(cardOf(v), MOVED)).toEqual({ inRule: 0, onFile: 1 });
  } finally { done(v); }
});

// Review of PR 97, L2: the open rule's example follows the session's repository.
test("the open rule's example is worked out again when the session's repository changes", async () => {
  const PR = { name: "PR", type: "pull-request", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1", example: "Merged in #58." };
  const { v, cx } = await rulesPane([PR]);
  try {
    v.remote = { key: "t4|null", repo: "acme/exports", owner: "acme", host: "github.com", why: "test" };
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("https://github.com/acme/exports/pull/58");
    // Another session, in another repository: no key is typed in the rule.
    v.remote = { ...v.remote, repo: "acme/billing" };
    frame(v, cx);
    let s = strsOf(cardOf(v));
    expect(s).toContain("https://github.com/acme/billing/pull/58");
    expect(s).not.toContain("https://github.com/acme/exports/pull/58");
    v.remote = { ...v.remote, repo: null, owner: null, why: "no git remote origin" };
    frame(v, cx);
    s = strsOf(cardOf(v));
    expect(s).toContain("This session has no repository, so this rule links nothing here.");
    expect(v.ruleEdit.draft.example).toBe("Merged in #58.");
  } finally { done(v); }
});

test("the settings card stays open and as it was when the pane's session changes", async () => {
  const f = sharedFolder();
  f.record(5101, SESSION_A);
  f.record(5102, SESSION_B);
  H.hcBy = { t3c: fg(5101, f.cwd), t3b: fg(5102, f.cwd) };
  const { v, cx } = sharedState(f, "t3c");
  try {
    await looked(v);
    expect(shownPrompts(v)).toEqual(["Prompt in session A"]);
    v.action("settings", cx);
    v.setPage = "links";
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "name", "Pull", cx);
    const before = idsIn(cardOf(v));
    // The terminal's agent moves to session B (a /clear or a resume).
    f.record(5101, SESSION_B);
    v.resolve(cx);
    await looked(v);
    expect(v.current().file).toEndWith(`${SESSION_B}.jsonl`);
    expect(shownPrompts(v)).toContain("Prompt in session B");
    expect([v.settingsOpen, v.setPage]).toEqual([true, "links"]);
    expect(v.ruleEdit.draft.name).toBe("Pull");
    const c = frame(v, cx);
    expect(idsIn(c)).toEqual(expect.arrayContaining(["th-set-card", "th-rule-keep"]));
    expect(idsIn(cardOf(v))).toEqual(before);
    // Still closes as before.
    v.key(keyEv("escape"), cx);
    v.key(keyEv("escape"), cx);
    expect(v.settingsOpen).toBe(false);
  } finally {
    H.hcBy = {};
    H.recordFiles = {};
  }
});

// Herdr tells a mod pane it lost focus only through its pane's focused flag (read in react);
// there is no blur event for the pane in the API or the stubs.
test("the settings card stays open and as it was when the pane loses focus, and the keys work when it comes back", async () => {
  const { v, cx } = await rulesPane();
  try {
    state.panes[1].focused = true;
    v.react(cx);
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-7.", cx);
    const before = idsIn(cardOf(v));
    // Focus goes to the terminal's pane.
    state.panes[1].focused = false;
    state.panes[0].focused = true;
    v.react(cx);
    const c = frame(v, cx);
    expect([v.settingsOpen, v.setPage, v.ruleEdit?.at]).toEqual([true, "links", 0]);
    expect(v.ruleEdit.draft.example).toBe("Fixed in ACME-7.");
    expect(idsIn(c)).toContain("th-set-card");
    expect(idsIn(cardOf(v))).toEqual(before);
    // Back: the pane takes the keyboard, and Esc closes the rule, then the card.
    state.panes[0].focused = false;
    state.panes[1].focused = true;
    v.react(cx);
    v.key(keyEv("escape"), cx);
    expect(v.ruleEdit).toBe(null);
    expect(v.settingsOpen).toBe(true);
    v.key(keyEv("escape"), cx);
    expect(v.settingsOpen).toBe(false);
  } finally {
    delete state.panes[0].focused;
    delete state.panes[1].focused;
    done(v);
  }
});

test("a rule whose address is on github.com links only when the session's origin is on GitHub; elsewhere it says why", async () => {
  const { v, cx } = await rulesPane([
    { name: "PR", type: "pull-request", pattern: "(?<![\\w&/#])#(\\d{1,5})\\b", url: "https://github.com/{repo}/pull/$1", example: "Merged in #58." },
    { name: "MR", pattern: "!(\\d+)\\b", url: "https://gitlab.com/{repo}/-/merge_requests/$1", example: "See !12." },
  ]);
  try {
    v.remote = { ...v.remote, repo: "acme/exports", owner: "acme", host: "gitlab.com" };
    expect(v.linkOne("Merged in #58 and !12.").md).not.toContain("github.com");
    expect(v.linkOne("Merged in #58 and !12.").md).toContain("https://gitlab.com/acme/exports/-/merge_requests/12");
    expect(strsOf(cardOf(v))).toContain("This repository is on gitlab.com, not GitHub, so this rule links nothing here.");
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("This repository is on gitlab.com, not GitHub, so this rule links nothing here.");
    v.closeRule();
    v.remote = { ...v.remote, host: "github.com" };
    expect(v.linkOne("Merged in #58.").md).toContain("https://github.com/acme/exports/pull/58");
    expect(strsOf(cardOf(v))).toContain("https://github.com/acme/exports/pull/58");
    v.remote = { ...v.remote, host: "ssh.github.com" };
    expect(v.linkOne("Merged in #58.").md).toContain("https://github.com/acme/exports/pull/58");
  } finally { done(v); }
});

// ---- sender rules on the card: the Sender rules page, beside Link rules ----

const SENDER_NOTE = "A sender rule names who sent a prompt that was typed into the terminal. A rule can make \"[build-bot] nightly build green\" show as a message from build-bot.";
const SENDERS_NOT_LIST = "\"senders\" in settings.json is not a list, so the rule change was not saved. Fix the file first.";

const idsAt = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);

test("Agent messages ends with a Sender rules row, with its count and how many are not working; it opens the page, as the command does", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  v.applyPrefs(JSON.stringify({ senders: SENDS }));
  v.action("settings", cx);
  let c = cardOf(v);
  const ids = idsIn(c);
  // After the agent message color's dots, and before Link rules (the next section).
  expect(ids.indexOf("th-set-senders")).toBeGreaterThan(ids.indexOf("th-agentBubbleColor-row"));
  expect(ids.indexOf("th-set-senders")).toBeLessThan(ids.indexOf("th-set-links"));
  // The row's own words (its section's heading is recorded after it, as the last row).
  expect(strsOf(ownOf(c, "th-set-senders")).slice(0, 3)).toEqual(["Sender rules", "5", "1 not working"]);
  expect(ownOf(c, "th-set-senders")).toContainEqual(["text_color", theme.blocked]);
  expect(ownOf(c, "th-set-senders").some((e) => e[0] === "svg" && String(e[1]).endsWith("/chevron-right.svg"))).toBe(true);
  onOf(c, "th-set-senders", "on_click")({}, cx);
  expect(v.setPage).toBe("senders");
  c = cardOf(v);
  expect(strsOf(c)).toContain("Sender rules");
  expect(idsIn(c)).toContain("th-set-back");
  expect(idsIn(c)).not.toContain("th-set-tab-general");
  expect(idsIn(c)).not.toContain("th-set-preview");
  v.report();
  expect(state.shared["threads.debug"].t4.settingsCard.page).toBe("senders");
  onOf(c, "th-set-back", "on_click")({}, cx);
  expect(v.setPage).toBe("main");
  // The command, beside settingsPage:links; only while the card is open.
  expect(v.action("settingsPage:senders", cx)).toBe(true);
  expect(v.setPage).toBe("senders");
  v.action("settingsPage:links", cx);
  expect(v.setPage).toBe("links");
  v.closeSettings();
  expect(v.action("settingsPage:senders", cx)).toBe(false);
  // No rules: None, with nothing in the blocked colour.
  v.applyPrefs("{}");
  v.action("settings", cx);
  expect(strsOf(ownOf(cardOf(v), "th-set-senders")).slice(0, 2)).toEqual(["Sender rules", "None"]);
});

test("the Sender rules page: each rule with its name, what it matches, the sender its example gives, its switch, or why it is not working", async () => {
  const { v, cx } = await sendersPane();
  try {
    const c = cardOf(v);
    const s = strsOf(c);
    for (const x of [SENDER_NOTE, "Rules · 5", "Checker", "Starts with", "From {name}:", "From ", "release-checker", ": two links are dead", "release-checker · matched by rule",
      "Nightly", "Pattern", "^\\[(?<sender>[a-z-]+)\\] ", "Off", "nightly-bot", "] all green", "nightly-bot · matched by rule",
      "Broken", "From:", "Not working: prefix has no {name}; it would mark every prompt that starts with it",
      "Bare", "{name} hourly", "No example yet", "Miss", "nothing here", "Finds no sender in its example",
      "When two rules match the same prompt, the higher one wins.", "Add rule",
      "Rules are kept under \"senders\" in the settings file. A change made there shows here within a second."]) expect(s).toContain(x);
    // The link rules are not on this page.
    expect(s).not.toContain("Ticket");
    expect(s).not.toContain("A link rule turns text in a reply into a link. A rule can make ACME-412 open its ticket.");
    // The sender's name in the example underlined; the type's icon; the tag on what a match shows as.
    expect(c).toContainEqual(["underline"]);
    const icons = c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
    expect(icons).toEqual(expect.arrayContaining(["text-cursor.svg", "regex.svg", "tag.svg", "alert.svg"]));
    expect(readFileSync(new URL("../mods/agent-threads/tag.svg", import.meta.url), "utf8")).toContain('stroke-width="1.5"');
    // A switch on each rule that runs; the warning mark in its place on the refused one.
    expect(idsIn(c)).toEqual(expect.arrayContaining(["th-sender-on-1", "th-sender-on-2", "th-sender-on-4", "th-sender-on-5"]));
    expect(idsIn(c)).not.toContain("th-sender-on-3");
    const card3 = c.slice(idsAt(c, "th-sender-3"), idsAt(c, "th-sender-4"));
    expect(card3.some((e) => e[0] === "svg" && String(e[1]).endsWith("/alert.svg"))).toBe(true);
    expect(strsOf(card3)).toContain("Not working: prefix has no {name}; it would mark every prompt that starts with it");
    // What it matches, in the mono font; Edit and Delete before the switch, as on Link rules.
    expect(c.slice(idsAt(c, "th-sender-1"), idsAt(c, "th-sender-2"))).toContainEqual(["font_family", v.mono()]);
    const ids = idsIn(c);
    expect(ids.indexOf("th-sender-edit-btn-1")).toBeLessThan(ids.indexOf("th-sender-delete-btn-1"));
    expect(ids.indexOf("th-sender-delete-btn-1")).toBeLessThan(ids.indexOf("th-sender-on-1"));
    for (const x of [["tooltip", "Edit rule"], ["accessibility_label", "Edit rule"], ["size", 24]]) expect(ownOf(c, "th-sender-edit-btn-1")).toContainEqual(x);
    for (const x of [["w", 36], ["h", 24]]) expect(ownOf(c, "th-sender-on-1")).toContainEqual(x);
    // The example's result is worked out once, not at every draw.
    const memo = v.senderExample(v.senderList[0]);
    expect(v.senderExample(v.senderList[0])).toBe(memo);
    // Esc closes the card from the page.
    v.key(keyEv("escape"), cx);
    expect(v.settingsOpen).toBe(false);
  } finally { done(v); }
});

test("sender notes that are not about one rule show blocked, and the page then changes rules only in the file; the Link rules page no longer shows sender notes", async () => {
  const { v, cx } = await sendersPane();
  try {
    const bad = JSON.stringify({ textSize: 15, links: RULES, senders: { prefix: "From {name}:" } });
    recordFiles[v.prefsPath()] = bad;
    v.applyPrefs(bad);
    let c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["senders is not a list; no sender rules", "No rules yet.",
      "\"senders\" in the settings file is not a list now, so rules change only in the file until it is fixed."]));
    expect(c).toContainEqual(["text_color", theme.blocked]);
    expect(idsIn(c)).not.toContain("th-rule-add");
    // Called anyway: nothing written, and the card says why.
    settingsWrites.length = 0;
    v.prefsError = null;
    v.toggleRule(0, cx);
    v.openRule(null);
    expect(v.ruleEdit).toBe(null);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(v.prefsError).toBe(SENDERS_NOT_LIST);
    v.setPage = "links";
    expect(strsOf(cardOf(v))).not.toContain("senders is not a list; no sender rules");
    // A file that does not read as settings.
    v.applyPrefs("{ not json");
    v.setPage = "senders";
    c = cardOf(v);
    expect(strsOf(c)).toContain("The settings file does not read as settings now, so rules change only in the file until it is fixed.");
  } finally { done(v); }
});

test("the switch on a sender rule writes \"on\": false and takes it back out, keeping every other key; an off rule marks nothing", async () => {
  const { v, cx } = await sendersPane();
  try {
    const ver = v.sendersVer;
    expect(v.senders.map((r) => r.n)).toEqual([1, 4, 5]);
    onOf(cardOf(v), "th-sender-on-1", "on_click")({}, cx);
    expect(v.senders.map((r) => r.n)).toEqual([4, 5]);
    expect(v.sendersVer).toBe(ver + 1);
    expect(v.ruleEdit).toBe(null); // the press opens nothing
    await settleAll(cx);
    expect(lastSenders()[0]).toEqual({ ...SENDS[0], on: false });
    const w = JSON.parse(settingsWrites.at(-1));
    expect(w.links).toEqual(RULES);
    expect(w.textSize).toBe(15);
    onOf(cardOf(v), "th-sender-on-2", "on_click")({}, cx);
    await settleAll(cx);
    const { on: _off, ...nightly } = SENDS[1];
    expect(lastSenders()[1]).toEqual(nightly);
    expect(v.senders.map((r) => r.n)).toEqual([2, 4, 5]);
    onOf(cardOf(v), "th-sender-on-1", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()[0]).toEqual(SENDS[0]);
  } finally { done(v); }
});

test("Delete takes a sender rule at once with Undo in its place; Undo puts it back; leaving the page drops Undo", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-delete-btn-1", "on_click")({}, cx);
    expect(v.senderList.map((r) => r.name)).toEqual(["Nightly", "Broken", "Bare", "Miss"]);
    await settleAll(cx);
    expect(lastSenders()).toEqual(SENDS.slice(1));
    let c = cardOf(v);
    expect(strsOf(c)).toContain("Deleted Checker.");
    // Drawn where the rule was.
    expect(idsIn(c)).toContain("th-rule-undo-line");
    expect(v.ruleUndo.at).toBe(0);
    onOf(c, "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual(SENDS);
    c = cardOf(v);
    expect(strsOf(c)).not.toContain("Deleted Checker.");
    v.removeRule(1, cx);
    expect(v.ruleUndo).not.toBe(null);
    v.action("settingsPage:main", cx);
    expect(v.ruleUndo).toBe(null);
    await settleAll(cx);
    expect(JSON.parse(settingsWrites.at(-1)).links).toEqual(RULES);
  } finally { done(v); }
});

// The prompts a sender rule may mark: typed in the terminal (not a command), whether a rule
// marked them already or not.
const typedCount = (v) => v.sessions.flatMap((s) => s.turns).filter((t) => !t.cmd && (t.sender.kind === "you" || t.sender.rule != null)).length;
const countLine = (c) => strsOf(ownOf(c, "th-sender-count"));

test("the open sender rule says how many prompts typed here it matches, as it is edited; none for a rule that does not run", async () => {
  const { v, cx } = await sendersPane([], fixture("--extra", "2", "--agents", "--commands"));
  try {
    // Commands and agents' messages are not prompts a rule reads.
    const of = typedCount(v);
    expect(of).toBeGreaterThan(2);
    expect(of).toBeLessThan(v.sessions.flatMap((s) => s.turns).length);
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    // No rule yet: no count.
    expect(idsIn(cardOf(v))).not.toContain("th-sender-count");
    typeSender(v, "prefix", "Bump {name} ", cx);
    expect(countLine(cardOf(v))).toEqual([`Matches 1 of the ${of} prompts typed in this conversation.`]);
    // It follows each key, with no example typed.
    typeSender(v, "prefix", "Zebra {name}:", cx);
    expect(countLine(cardOf(v))).toEqual([`Matches none of the ${of} prompts typed in this conversation.`]);
    onOf(cardOf(v), "th-sender-type-pattern", "on_click")({}, cx);
    typeSender(v, "pattern", "^(?<sender>[A-Z][a-z]+) ", cx);
    const caps = v.sessions.flatMap((s) => s.turns).filter((t) => !t.cmd && (t.sender.kind === "you" || t.sender.rule != null) && /^[A-Z][a-z]+ /.test(t.prompt.trimStart())).length;
    expect(caps).toBeGreaterThan(1);
    expect(countLine(cardOf(v))).toEqual([`Matches ${caps} of the ${of} prompts typed in this conversation.`]);
    // A pattern that does not compile, or has no group named sender: no count at all.
    typeSender(v, "pattern", "^(?<sender>[A-Z", cx);
    expect(idsIn(cardOf(v))).not.toContain("th-sender-count");
    expect(strsOf(cardOf(v)).some((x) => x.startsWith("Matches "))).toBe(false);
    typeSender(v, "pattern", "^[A-Z][a-z]+ ", cx);
    expect(idsIn(cardOf(v))).not.toContain("th-sender-count");
    // One prompt, and thousands.
    expect(v.senderMatchLine({ hits: 1, of: 1 })).toBe("Matches the one prompt typed in this conversation.");
    expect(v.senderMatchLine({ hits: 0, of: 1 })).toBe("Does not match the one prompt typed in this conversation.");
    expect(v.senderMatchLine({ hits: 1200, of: 2005 })).toBe("Matches 1,200 of the 2,005 prompts typed in this conversation.");
    // The count comes after the result, above Keep rule.
    typeSender(v, "pattern", "^(?<sender>[A-Z][a-z]+) ", cx);
    typeSender(v, "example", "Bump deps to the latest", cx);
    const c = cardOf(v);
    expect(idsAt(c, "th-sender-count")).toBeGreaterThan(idsAt(c, "th-rule-result"));
    expect(strsOf(c).indexOf(countLine(c)[0])).toBeLessThan(strsOf(c).indexOf("Keep rule"));
  } finally { done(v); }
});

// A typed prompt to add to a session in a count test (only senderMatches reads it).
const typedTurnOf = (prompt) => ({ prompt, cmd: false, sender: { kind: "you" } });

test("the count takes a prompt a kept rule marked already, is kept for the rule's text, and reads only the turns added since", async () => {
  const { v, cx } = await sendersPane([{ name: "Bump", prefix: "Bump {name} " }]);
  try {
    const marked = v.sessions.flatMap((s) => s.turns).filter((t) => t.sender.rule === 1);
    expect(marked.length).toBe(1);
    const of = typedCount(v);
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    expect(countLine(cardOf(v))).toEqual([`Matches 1 of the ${of} prompts typed in this conversation.`]);
    // The same rule and sessions: the count kept.
    const rule = v.ruleEdit.rule;
    const n = v.senderMatches(rule);
    expect(v.senderMatches(rule)).toBe(n);
    cardOf(v);
    expect(v.senderMatches(rule)).toBe(n);
    // A session event with nothing new: the same count, no turn read again.
    const s = v.current();
    const per = v.senderHits.per.find((p) => p.s === s);
    const read = per.n;
    s.version++;
    expect(v.senderMatches(rule)).toBe(n);
    expect(per.n).toBe(read);
    // A new typed prompt: only it is read.
    s.turns.push(typedTurnOf("Bump Rex the lockfile"));
    s.version++;
    expect(v.senderMatches(rule)).toEqual({ hits: 2, of: of + 1 });
    expect(v.senderHits.per.find((p) => p.s === s)).toBe(per);
    expect(per.n).toBe(read + 1);
    // Turns cut back (turns.js rewindTail) and one read in its place: the session is read
    // again from its start.
    s.turns.length -= 1;
    s.turns.push(typedTurnOf("What next"));
    s.version++;
    expect(v.senderMatches(rule)).toEqual({ hits: 1, of: of + 1 });
    s.turns.length -= 1;
    s.version++;
    expect(v.senderMatches(rule)).toEqual({ hits: 1, of });
    // Another session with the same version and turns: its own count.
    const other = { ...s, id: "another-session", turns: s.turns.map((t) => ({ ...t, prompt: `x ${t.prompt}` })) };
    const was = v.sessions;
    v.sessions = was.map((x) => (x === s ? other : x));
    expect(v.senderMatches(rule)).toEqual({ hits: 0, of });
    v.sessions = was;
    expect(v.senderMatches(rule)).toEqual({ hits: 1, of });
    // Another rule text: worked out again.
    typeSender(v, "prefix", "What {name} ", cx);
    expect(v.senderMatches(v.ruleEdit.rule)).toEqual({ hits: 1, of });
  } finally { done(v); }
});

test("the count reads a prompt as the reader does: its first line, its first 100 characters; no prompt typed shows no line", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    const of = typedCount(v);
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    onOf(cardOf(v), "th-sender-type-pattern", "on_click")({}, cx);
    typeSender(v, "pattern", "Zed (?<sender>[A-Z][a-z]+)", cx);
    const s = v.current();
    s.turns.push(typedTurnOf("Zed Bob, take this"), typedTurnOf("A first line\nZed Bob on the second"),
      typedTurnOf(`${"x".repeat(100)} Zed Bob past the first 100`), typedTurnOf(`${"x".repeat(80)} Zed Bob inside them`));
    s.version++;
    expect(v.senderMatches(v.ruleEdit.rule)).toEqual({ hits: 2, of: of + 4 });
    // No prompt typed in any session: no count and no line, not "0 of 0".
    for (const x of v.sessions) x.turns = x.turns.map((t) => ({ ...t, cmd: true }));
    s.version++;
    expect(v.senderMatches(v.ruleEdit.rule)).toBe(null);
    expect(idsIn(cardOf(v))).not.toContain("th-sender-count");
    expect(strsOf(cardOf(v)).some((x) => /prompts? typed/.test(x))).toBe(false);
  } finally { done(v); }
});

test("a slow count goes on over draws, asking for each; turns added between draws do not start it again", async () => {
  const { v, cx } = await sendersPane([], fixture("--extra", "60"));
  const clock = performance.now;
  let at = 0;
  try {
    const of = typedCount(v);
    expect(of).toBeGreaterThan(40);
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    typeSender(v, "prefix", "Bump {name} ", cx);
    const { hits } = v.senderMatches(v.ruleEdit.rule);
    v.senderHits = null;
    v.countNext = false;
    // Each clock read moves 4 ms: two prompts a draw.
    performance.now = () => (at += 4);
    const s = v.current();
    const base = s.turns.find((t) => !t.cmd && t.sender.kind === "you");
    let draws = 0;
    let added = 0;
    while (draws < 200) {
      draws++;
      v.render(cx);
      if (!v.countNext) break;
      // No line while the count is going: not a part of it.
      if (draws === 1) expect(idsIn(cardOf(v))).not.toContain("th-sender-count");
      cx.flush(0);
      // An agent at work: a turn read between each draw.
      if (added < 20) { s.turns.push({ ...base, n: s.turns.length + 1, prompt: `Bump Ada step ${added}` }); s.version++; added++; }
    }
    performance.now = clock;
    expect(draws).toBeGreaterThan(10);
    expect(draws).toBeLessThan(100);
    expect(countLine(cardOf(v))).toEqual([`Matches ${hits + added} of the ${of + added} prompts typed in this conversation.`]);
  } finally { performance.now = clock; done(v); }
});

test("a count given up part way asks for no more draws: the draft stops working, Discard, the page left, the card closed", async () => {
  const clock = performance.now;
  let at = 0;
  for (const leave of ["draft", "discard", "page", "card"]) {
    const { v, cx } = await sendersPane([], fixture("--extra", "60"));
    try {
      onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
      typeSender(v, "prefix", "Bump {name} ", cx);
      v.senderHits = null;
      v.countNext = false;
      performance.now = () => (at += 4);
      v.render(cx);
      expect(v.countNext).toBe(true);
      cx.flush(0);
      v.render(cx);
      expect(v.countNext).toBe(true);
      if (leave === "draft") typeSender(v, "prefix", "", cx);
      else if (leave === "discard") onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
      else if (leave === "page") v.action("settingsPage:main", cx);
      else v.action("settings", cx);
      // The draw already asked for, and at most one more; then none.
      cx.flush(0);
      v.render(cx);
      cx.flush(0);
      for (let i = 0; i < 3; i++) {
        v.render(cx);
        expect([leave, v.countNext]).toEqual([leave, false]);
        cx.flush(0);
      }
    } finally { performance.now = clock; done(v); }
  }
});

test("the card's Sender rules row and the settings line keep the number of rules after the editor counted", async () => {
  const { v, cx } = await sendersPane();
  try {
    v.action("settingsPage:main", cx);
    const row = strsOf(ownOf(cardOf(v), "th-set-senders"));
    const settings = v.settingsLine();
    expect(row.slice(0, 2)).toEqual(["Sender rules", String(SENDS.length)]);
    expect(settings).toContain(`Sender rules · ${SENDS.length} `);
    v.setPage = "senders";
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    const of = typedCount(v);
    const line = countLine(cardOf(v));
    expect(line.length).toBe(1);
    expect(line[0]).toContain(`${of} prompts typed`);
    expect(v.settingsLine()).toBe(settings);
    // The settings file read again while the editor is open: both stay right.
    v.applyPrefs(JSON.stringify({ textSize: 15, links: RULES, senders: SENDS }));
    expect(countLine(cardOf(v))).toEqual(line);
    expect(v.settingsLine()).toBe(settings);
    v.action("settingsPage:main", cx);
    expect(strsOf(ownOf(cardOf(v), "th-set-senders"))).toEqual(row);
    expect(v.settingsLine()).toBe(settings);
  } finally { done(v); }
});

test("the Pattern and Finds hints wrap inside the card: the hint's text may shrink, with Reference after it", async () => {
  // The calls on the element right before the hint's text: min_w(0), not flex_none, which
  // kept the text one line wide and ran it past the card's right edge.
  const before = (c, text) => { const i = c.findIndex((x) => x[0] === "child" && x[1] === text); expect(i).toBeGreaterThan(0); return c[i - 1]; };
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-2", "on_click")({}, cx);
    expect(v.ruleEdit.draft.by).toBe("pattern");
    const c = cardOf(v);
    const hint = "A JavaScript regular expression with a group named sender. Capitals count.";
    expect(before(c, hint)).toEqual(["min_w", 0]);
    expect(c.findIndex((x) => x[0] === "child" && x[1] === hint)).toBeLessThan(idsAt(c, "th-rule-reference"));
    expect(c).toContainEqual(["flex_wrap"]);
  } finally { done(v); }
  const r = await rulesPane();
  try {
    onOf(cardOf(r.v), "th-rule-1", "on_click")({}, r.cx);
    expect(before(cardOf(r.v), "A JavaScript regular expression. Capitals count.")).toEqual(["min_w", 0]);
  } finally { done(r.v); }
});

test("the count's progress holds nothing of a session the pane no longer follows, and nothing once the editor is closed", async () => {
  const { v, cx } = await sendersPane([{ name: "Bump", prefix: "Bump {name} " }]);
  const heldOf = (old) => (v.senderHits?.per ?? []).filter((p) => p.s === old || old.turns.includes(p.last)).length;
  try {
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.render(cx);
    const old = v.current();
    expect(heldOf(old)).toBe(1);
    // The pane follows another transcript, with the rule still open.
    v.pick({ path: fixture("--only", "3") }, cx);
    expect(heldOf(old)).toBe(0);
    await settle(v);
    expect(v.current()).not.toBe(old);
    expect(v.ruleEdit?.at).toBe(0);
    v.render(cx);
    expect(heldOf(old)).toBe(0);
    expect(v.senderHits.per.map((p) => p.s)).toEqual(v.sessions);
    // Discard: nothing kept.
    onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
    expect(v.senderHits).toBe(null);
    // The card closed with the rule open: the next draw drops it.
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.render(cx);
    expect(v.senderHits).not.toBe(null);
    v.action("settings", cx);
    expect(v.settingsOpen).toBe(false);
    v.render(cx);
    expect(v.senderHits).toBe(null);
    // The page left with the rule open.
    v.action("settings", cx);
    v.setPage = "senders";
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.render(cx);
    expect(v.senderHits).not.toBe(null);
    v.action("settingsPage:main", cx);
    expect(v.senderHits).toBe(null);
    // A draft that stops running: the draw after it, which counts nothing, drops it.
    v.setPage = "senders";
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.render(cx);
    expect(v.senderHits).not.toBe(null);
    typeSender(v, "prefix", "", cx);
    v.render(cx);
    expect(v.senderHits).toBe(null);
  } finally { done(v); }
});

test("a press on a sender rule opens it in place: Name, Matches by, the prefix, Example and what it does to the example; Keep rule writes it, keeping keys this version does not know", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    expect([v.ruleEdit.kind, v.ruleEdit.at]).toEqual(["senders", 0]);
    expect(Object.fromEntries(Object.entries(v.senderInputs).map(([k, i]) => [k, i.value()]))).toEqual({ name: "Checker", prefix: "From {name}:", pattern: "", example: SENDS[0].example });
    let c = cardOf(v);
    const s = strsOf(c);
    for (const x of ["Type", "Starts with", "Change", "Name", "Example", "It shows in the list, and in the tooltip on a message it matched.",
      "{name} is the sender's name. It ends at the text you put after it, or at a space.", "Read against the first 100 characters of a prompt's first line.",
      "A prompt this rule should match. Type any prompt here to try the rule.", "Matches. It shows as", "release-checker · matched by rule",
      "Keep rule", "Discard", "Duplicate", "Delete"]) expect(s).toContain(x);
    for (const x of ["Move up", "Finds", "Opens", "Description", "Matches by"]) expect(s).not.toContain(x);
    expect(idsIn(c)).toEqual(expect.arrayContaining(["th-rule-edit-1", "th-rule-f-prefix", "th-sender-type-change", "th-rule-result"]));
    for (const x of ["th-rule-f-pattern", "th-sender-1", "th-sender-type-prefix"]) expect(idsIn(c)).not.toContain(x);
    // A kept rule's type is one line with Change; Change shows both, and a choice folds them.
    onOf(c, "th-sender-type-change", "on_click")({}, cx);
    c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["Text at the start, with {name} where the sender's name is.", "A regular expression with a group named sender."]));
    expect(ownOf(c, "th-sender-type-prefix")).toContainEqual(["border_color", theme.accent]);
    onOf(c, "th-sender-type-prefix", "on_click")({}, cx);
    expect(idsIn(cardOf(v))).toContain("th-sender-type-change");
    // The result follows the example at each key.
    typeSender(v, "example", "From helper-a: done", cx);
    expect(strsOf(cardOf(v))).toEqual(expect.arrayContaining(["helper-a", "helper-a · matched by rule"]));
    typeSender(v, "example", "Nothing to see", cx);
    expect(strsOf(cardOf(v))).toContain("No match. This prompt would stay yours.");
    expect(strsOf(cardOf(v))).not.toContain("Only the first 100 characters of the first line are read.");
    // The rule's first line, first 100 characters, as the reader sees it.
    typeSender(v, "example", `${"x".repeat(95)} From helper-a: late`, cx);
    expect(strsOf(cardOf(v))).toEqual(expect.arrayContaining(["No match. This prompt would stay yours.", "Only the first 100 characters of the first line are read."]));
    typeSender(v, "example", "Nothing to see", cx);
    v.senderInputs.name.handlers.submit({}, cx); // Enter in a field keeps it
    expect(v.ruleEdit).toBe(null);
    await settleAll(cx);
    expect(lastSenders()[0]).toEqual({ name: "Checker", prefix: "From {name}:", example: "Nothing to see", keepMe: 1 });
    const w = JSON.parse(settingsWrites.at(-1));
    expect(w.links).toEqual(RULES);
    expect(w.textSize).toBe(15);
    // Esc from a field closes the rule, not the card, and writes nothing; so does Discard.
    const n = settingsWrites.length;
    onOf(cardOf(v), "th-sender-2", "on_click")({}, cx);
    v.senderInputs.name.handlers.focus({}, cx);
    expect(v.fieldFocused).toBe("rule-sender-name");
    typeSender(v, "name", "Changed", cx);
    v.key(keyEv("escape"), cx);
    expect([v.ruleEdit, v.settingsOpen, v.fieldFocused]).toEqual([null, true, null]);
    onOf(cardOf(v), "th-sender-2", "on_click")({}, cx);
    c = cardOf(v);
    expect(v.senderInputs.pattern.value()).toBe(SENDS[1].pattern);
    expect(idsIn(c)).toContain("th-rule-f-pattern");
    onOf(c, "th-rule-discard", "on_click")({}, cx);
    expect(v.ruleEdit).toBe(null);
    await settleAll(cx);
    expect(settingsWrites.length).toBe(n);
  } finally { done(v); }
});

test("Add rule: Start of the prompt or Pattern; a draft that would not run says why when the field is left, and is never kept", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-rule-add", "on_click")({}, cx);
    let c = cardOf(v);
    expect(strsOf(c)).toContain("New rule, not kept yet");
    expect(idsIn(c).indexOf("th-rule-new")).toBeGreaterThan(idsIn(c).indexOf("th-sender-5"));
    expect(v.ruleEdit.draft.by).toBe("prefix");
    expect(strsOf(c)).toEqual(expect.arrayContaining(["Text at the start, with {name} where the sender's name is.", "A regular expression with a group named sender."]));
    // An empty field is not a fault until Keep rule.
    onOf(c, "th-rule-keep", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("Not working: no prefix");
    onOf(cardOf(v), "th-sender-type-pattern", "on_click")({}, cx);
    expect(v.ruleEdit.draft.by).toBe("pattern");
    c = cardOf(v);
    expect(idsIn(c)).toEqual(expect.arrayContaining(["th-rule-f-pattern", "th-sender-type-prefix"])); // a new rule keeps both rows
    expect(idsIn(c)).not.toContain("th-rule-f-prefix");
    // No reason at a key; leaving the field shows it.
    typeSender(v, "pattern", "^From (\\w+):", cx);
    expect(strsOf(cardOf(v))).not.toContain("Not working: pattern has no (?<sender>...) group");
    v.senderInputs.pattern.handlers.blur({}, cx);
    expect(strsOf(cardOf(v))).toContain("Not working: pattern has no (?<sender>...) group");
    // A draft that will not run shows no result: the reason is under its field.
    typeSender(v, "example", "From nightly-bot: ok", cx);
    expect(idsIn(cardOf(v))).not.toContain("th-rule-result");
    const n = settingsWrites.length;
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.ruleEdit).not.toBe(null);
    await settleAll(cx);
    expect(settingsWrites.length).toBe(n);
    // Mended: the reason goes at that key, and the example says who it is from.
    typeSender(v, "pattern", "^From (?<sender>[a-z]+-[a-z]+):", cx);
    expect(v.ruleEdit.shown).toEqual({ prefix: null, pattern: null });
    expect(strsOf(cardOf(v))).not.toContain("Not working: pattern has no (?<sender>...) group");
    expect(strsOf(cardOf(v))).toContain("nightly-bot · matched by rule");
    // A rule higher in the list takes the same prompt first, and the line says so.
    expect(strsOf(cardOf(v))).toContain("Checker is higher in the list and takes this prompt first. Keep this rule, then Move up to put it above.");
    typeSender(v, "name", "Seat", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()[5]).toEqual({ name: "Seat", pattern: "^From (?<sender>[a-z]+-[a-z]+):", example: "From nightly-bot: ok" });
    expect(lastSenders().slice(0, 5)).toEqual(SENDS);
  } finally { done(v); }
});

test("a refused sender rule opens with its reason; Move up and Duplicate", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-3", "on_click")({}, cx);
    expect(strsOf(cardOf(v))).toContain("Not working: prefix has no {name}; it would mark every prompt that starts with it");
    v.closeRule();
    onOf(cardOf(v), "th-sender-5", "on_click")({}, cx);
    onOf(cardOf(v), "th-rule-up", "on_click")({}, cx);
    expect(v.ruleEdit.at).toBe(3);
    await settleAll(cx);
    expect(lastSenders().map((r) => r.name)).toEqual(["Checker", "Nightly", "Broken", "Miss", "Bare"]);
    onOf(cardOf(v), "th-rule-dup", "on_click")({}, cx);
    expect([v.ruleEdit.at, v.ruleEdit.insertAt, v.senderInputs.name.value()]).toEqual([null, 4, "Miss copy"]);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders().map((r) => r.name)).toEqual(["Checker", "Nightly", "Broken", "Miss", "Miss copy", "Bare"]);
  } finally { done(v); }
});

test("a change to the senders in the file shows on the page and the open rule follows it; leaving the page drops an unkept rule", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-4", "on_click")({}, cx);
    typeSender(v, "example", "helper-a hourly 2026-11-18T01:00:00Z", cx);
    const added = JSON.stringify({ textSize: 15, links: RULES, senders: [{ name: "Top", prefix: "[{name}] " }, ...SENDS] });
    recordFiles[v.prefsPath()] = added;
    v.applyPrefs(added);
    expect(v.ruleEdit.at).toBe(4);
    expect(strsOf(cardOf(v))).toContain("Top");
    expect(v.senders.map((r) => r.label)).toEqual(["Top", "Checker", "Bare", "Miss"]);
    v.keepRule(cx);
    await settleAll(cx);
    expect(lastSenders()[4]).toEqual({ name: "Bare", prefix: "{name} hourly", example: "helper-a hourly 2026-11-18T01:00:00Z" });
    expect(lastSenders()[0].name).toBe("Top");
    // Leaving the page, to Link rules or back to the card, drops a rule not kept.
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.action("settingsPage:links", cx);
    expect(v.ruleEdit).toBe(null);
    v.setPage = "senders";
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    v.action("settingsPage:main", cx);
    expect([v.ruleEdit, v.setPage]).toEqual([null, "main"]);
    v.setPage = "senders";
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    onOf(cardOf(v), "th-set-back", "on_click")({}, cx);
    expect(v.ruleEdit).toBe(null);
  } finally { done(v); }
});

// A Keep rule the file refuses (the owner, 18 Nov: as draft PR 121 does for link rules): the
// open rule says why under its buttons, the File line's reason in the same red, and what was
// typed is kept. inRule counts the reason between Keep rule and the File group, onFile after
// the File note. The editor is shared, so link rules behave the same.
const fileNotes = (kind) => [`Rules are kept under "${kind}" in the settings file. A change made there shows here within a second.`,
  `"${kind}" in the settings file is not a list now, so rules change only in the file until it is fixed.`];
function reasonIn(c, why, kind) {
  const at = c.flatMap((e, i) => (e[0] === "child" && e[1] === why ? [i] : []));
  const file = c.findIndex((e) => e[0] === "child" && fileNotes(kind).includes(e[1]));
  const keep = c.findIndex((e) => e[0] === "id" && e[1] === "th-rule-keep");
  return { inRule: at.filter((i) => keep >= 0 && i > keep && i < file).length, onFile: at.filter((i) => i > file).length };
}
const SENDERS_MOVED = "The rules in settings.json changed while this change was saved, so it was not saved. The list shows the file now.";

test("a sender Keep rule refused because \"senders\" is not a list stays open with what was typed and says why under its buttons, until the file is fixed or the rule closes", async () => {
  const { v, cx } = await sendersPane();
  try {
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    typeSender(v, "example", "From helper-a: done", cx);
    const oops = JSON.stringify({ textSize: 15, links: RULES, senders: "oops" });
    recordFiles[v.prefsPath()] = oops;
    v.applyPrefs(oops);
    settingsWrites.length = 0;
    expect(reasonIn(cardOf(v), SENDERS_NOT_LIST, "senders")).toEqual({ inRule: 0, onFile: 0 });
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect(v.ruleEdit?.kind).toBe("senders");
    expect(v.senderInputs.example.value()).toBe("From helper-a: done");
    expect(reasonIn(cardOf(v), SENDERS_NOT_LIST, "senders")).toEqual({ inRule: 1, onFile: 1 });
    // Discard: the reason stays on the File line only.
    onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
    expect(reasonIn(cardOf(v), SENDERS_NOT_LIST, "senders")).toEqual({ inRule: 0, onFile: 1 });
    // Refused again, then the file fixed: the reason goes from both places, and Keep writes.
    const fixed = JSON.stringify({ textSize: 15, links: RULES, senders: SENDS });
    recordFiles[v.prefsPath()] = fixed;
    v.applyPrefs(fixed);
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    typeSender(v, "example", "From helper-b: done", cx);
    v.applyPrefs(oops);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(reasonIn(cardOf(v), SENDERS_NOT_LIST, "senders")).toEqual({ inRule: 1, onFile: 1 });
    v.applyPrefs(fixed);
    expect(reasonIn(cardOf(v), SENDERS_NOT_LIST, "senders")).toEqual({ inRule: 0, onFile: 0 });
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(v.ruleEdit).toBe(null);
    expect(lastSenders()[0].example).toBe("From helper-b: done");
    expect(strsOf(cardOf(v))).not.toContain(SENDERS_NOT_LIST);
  } finally { done(v); }
});

test("a sender Keep rule whose save finds the file's rules changed opens again where its rule now is, with what was typed, and says why in it", async () => {
  const { v, cx } = await sendersPane();
  try {
    H.settingsStale = true;
    onOf(cardOf(v), "th-sender-1", "on_click")({}, cx);
    typeSender(v, "example", "From helper-a: done", cx);
    const X = { name: "Top", prefix: "[{name}] " };
    recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 15, links: RULES, senders: [X, ...SENDS] }); // an editor adds a rule as Keep rule is pressed
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    expect(v.ruleEdit).toBe(null); // closed at once, as for a Keep that is written
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect((v.senderList ?? []).map((r) => r.name)).toEqual(["Top", "Checker", "Nightly", "Broken", "Bare", "Miss"]);
    expect([v.ruleEdit?.kind, v.ruleEdit?.at]).toEqual(["senders", 1]);
    expect(v.senderInputs.example.value()).toBe("From helper-a: done");
    expect(reasonIn(cardOf(v), SENDERS_MOVED, "senders")).toEqual({ inRule: 1, onFile: 1 });
    // From the list it now shows, the same Keep is written, and the reason goes.
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(v.ruleEdit).toBe(null);
    expect(lastSenders()[0]).toEqual(X);
    expect(lastSenders()[1]).toEqual({ ...SENDS[0], example: "From helper-a: done" });
    expect(strsOf(cardOf(v))).not.toContain(SENDERS_MOVED);
    // Refused while the card has gone to another page: nothing opens.
    recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 15, links: RULES, senders: SENDS });
    onOf(cardOf(v), "th-sender-2", "on_click")({}, cx);
    typeSender(v, "example", "[nightly-bot] red", cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    v.setPage = "links";
    await settleAll(cx);
    expect(v.ruleEdit).toBe(null);
  } finally { done(v); }
});

test("link rules share the editor: a Keep rule whose save finds the file's rules changed opens again with what was typed, and says why in it", async () => {
  const { v, cx } = await rulesPane();
  try {
    H.settingsStale = true;
    onOf(cardOf(v), "th-rule-1", "on_click")({}, cx);
    typeIn(v, "example", "Fixed in ACME-7.", cx);
    const X = { name: "X", pattern: "\\bX-(\\d+)\\b", url: "https://x.example/$1" };
    recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 15, links: [X, ...RULES] });
    settingsWrites.length = 0;
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(settingsWrites).toEqual([]);
    expect([v.ruleEdit?.kind, v.ruleEdit?.at]).toEqual(["links", 1]);
    expect(v.ruleInputs.example.value()).toBe("Fixed in ACME-7.");
    expect(reasonIn(cardOf(v), MOVED, "links")).toEqual({ inRule: 1, onFile: 1 });
    onOf(cardOf(v), "th-rule-discard", "on_click")({}, cx);
    expect(reasonIn(cardOf(v), MOVED, "links")).toEqual({ inRule: 0, onFile: 1 });
  } finally { done(v); }
});

test("Reset leaves sender rules alone, and its note names them", async () => {
  const { v, cx } = await sendersPane();
  try {
    v.setPage = "main";
    expect(strsOf(cardOf(v)).filter((x) => x === "Link rules, sender rules and the quote key stay.")).toHaveLength(1);
    v.action("textSize:+", cx);
    await settleAll(cx);
    v.action("resetSettings", cx);
    await settleAll(cx);
    const w = JSON.parse(settingsWrites.at(-1));
    expect(w.senders).toEqual(SENDS);
    expect(w.links).toEqual(RULES);
    expect(v.senders.map((r) => r.n)).toEqual([1, 4, 5]);
  } finally { done(v); }
});

test("no sender rules: the templates in dashed boxes, and Use opens a new rule filled from one", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    let c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["No rules yet.", "Templates, not rules until you keep one", "Name in brackets", "[build-bot] at the start of a prompt",
      "From line", "From build-bot: at the start of a prompt", "Add rule"]));
    expect(strsOf(c)).not.toContain("When two rules match the same prompt, the higher one wins.");
    expect(c).toContainEqual(["border_dashed"]);
    onOf(c, "th-sender-use-brackets", "on_click")({}, cx);
    expect([v.ruleEdit.kind, v.ruleEdit.at, v.senderInputs.name.value(), v.senderInputs.prefix.value()]).toEqual(["senders", null, "Name in brackets", "[{name}] "]);
    c = cardOf(v);
    expect(strsOf(c)).toContain("build-bot · matched by rule");
    expect(strsOf(c)).not.toContain("Templates, not rules until you keep one");
    onOf(c, "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([{ name: "Name in brackets", prefix: "[{name}] ", example: "[build-bot] nightly build green on main" }]);
    // A rule with no name shows its text as its name.
    const bare = JSON.stringify({ textSize: 15, links: RULES, senders: [{ prefix: "From {name}: " }] });
    recordFiles[v.prefsPath()] = bare;
    v.applyPrefs(bare);
    expect(strsOf(cardOf(v)).filter((x) => x === "From {name}: ").length).toBe(2);
  } finally { done(v); }
});


// The sender rule templates the Sender rules page shows, by key, in order.
const TEMPLATES = ["brackets", "from", "colon"];
const templatesOn = (c) => TEMPLATES.filter((k) => idsIn(c).includes(`th-sender-example-${k}`));
const TEMPLATE_RULES = {
  brackets: { name: "Name in brackets", prefix: "[{name}] ", example: "[build-bot] nightly build green on main" },
  from: { name: "From line", prefix: "From {name}: ", example: "From build-bot: tag the release notes draft" },
  colon: { name: "Name and a colon", pattern: "^(?<sender>[a-z][a-z0-9]*-[a-z0-9-]*[a-z0-9]): ", example: "seat-one: 3 changes open, 1 waiting on review" },
};

test("templates: the ones not in use stay on the page under the rules after a rule is kept", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    expect(templatesOn(cardOf(v))).toEqual(TEMPLATES);
    onOf(cardOf(v), "th-sender-use-brackets", "on_click")({}, cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([TEMPLATE_RULES.brackets]);
    const c = cardOf(v);
    expect(strsOf(c)).toEqual(expect.arrayContaining(["Rules · 1", "Templates, not rules until you keep one", "From line", "Name and a colon", "Add rule"]));
    // Name and a colon's line says what else it takes.
    expect(strsOf(c)).toContain("seat-one: or any hyphenated word, so follow-up: too.");
    expect(templatesOn(c)).toEqual(["from", "colon"]);
    // Under the rules, before Add rule.
    expect(idsAt(c, "th-sender-example-from")).toBeGreaterThan(idsAt(c, "th-sender-1"));
    expect(idsAt(c, "th-sender-example-colon")).toBeLessThan(idsAt(c, "th-rule-add"));
    expect(strsOf(c).indexOf("Templates, not rules until you keep one")).toBeLessThan(strsOf(c).indexOf("Add rule"));
    // Hidden while a rule is open, as Add rule is.
    onOf(c, "th-rule-add", "on_click")({}, cx);
    expect(templatesOn(cardOf(v))).toEqual([]);
  } finally { done(v); }
});

test("templates: one comes back when no rule has its text, and Undo takes it away again", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    onOf(cardOf(v), "th-sender-use-from", "on_click")({}, cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([TEMPLATE_RULES.from]);
    expect(templatesOn(cardOf(v))).toEqual(["brackets", "colon"]);
    onOf(cardOf(v), "th-sender-delete-btn-1", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([]);
    expect(templatesOn(cardOf(v))).toEqual(TEMPLATES);
    onOf(cardOf(v), "th-rule-undo", "on_click")({}, cx);
    await settleAll(cx);
    expect(templatesOn(cardOf(v))).toEqual(["brackets", "colon"]);
  } finally { done(v); }
});

test("templates: a rule kept with its text changed leaves its template in place; the open rule names the template until it is kept", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    onOf(cardOf(v), "th-sender-use-from", "on_click")({}, cx);
    typeSender(v, "name", "Relay notes", cx);
    typeSender(v, "prefix", "From {name} via relay: ", cx);
    expect(strsOf(cardOf(v))).toContain("New rule from From line, not kept yet");
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([{ name: "Relay notes", prefix: "From {name} via relay: ", example: TEMPLATE_RULES.from.example }]);
    expect(templatesOn(cardOf(v))).toEqual(TEMPLATES);
  } finally { done(v); }
});

test("templates: with every one in use, one line says so and Add rule opens a blank rule", async () => {
  const { v, cx } = await sendersPane(TEMPLATES.map((k) => TEMPLATE_RULES[k]));
  try {
    const c = cardOf(v);
    expect(templatesOn(c)).toEqual([]);
    expect(strsOf(c)).toContain("Every template is in use.");
    expect(strsOf(c)).not.toContain("Templates, not rules until you keep one");
    expect(idsAt(c, "th-sender-templates-used")).toBeLessThan(idsAt(c, "th-rule-add"));
    onOf(c, "th-rule-add", "on_click")({}, cx);
    expect(v.ruleEdit.draft).toEqual({ name: "", by: "prefix", prefix: "", pattern: "", example: "", on: true });
    expect(strsOf(cardOf(v))).toContain("New rule, not kept yet");
    expect(strsOf(cardOf(v))).not.toContain("Every template is in use.");
  } finally { done(v); }
});

test("templates: Use fills a new rule with the template's type, name, text and example, names it on its first line, and writes nothing", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    for (const [k, by] of [["from", "prefix"], ["colon", "pattern"]]) {
      onOf(cardOf(v), `th-sender-use-${k}`, "on_click")({}, cx);
      const x = TEMPLATE_RULES[k];
      expect([v.ruleEdit.at, v.ruleEdit.draft.by]).toEqual([null, by]);
      expect(Object.fromEntries(["name", by, "example"].map((f) => [f, v.senderInputs[f].value()]))).toEqual(x);
      const c = cardOf(v);
      expect(strsOf(c)).toContain(`New rule from ${x.name}, not kept yet`);
      expect(strsOf(c)).not.toContain("New rule, not kept yet");
      expect(idsIn(c)).toContain(`th-sender-type-${by}`);
      expect(strsOf(c)).toContain("Matches. It shows as");
      expect(settingsWrites).toEqual([]);
      // Discard: the page as it was, the template still there.
      onOf(c, "th-rule-discard", "on_click")({}, cx);
      expect(templatesOn(cardOf(v))).toEqual(TEMPLATES);
      expect(settingsWrites).toEqual([]);
    }
  } finally { done(v); }
});

test("templates: Name and a colon reads a name with a hyphen and a colon, and leaves the person's own notes theirs", async () => {
  const { v, cx } = await sendersPane([]);
  try {
    onOf(cardOf(v), "th-sender-use-colon", "on_click")({}, cx);
    onOf(cardOf(v), "th-rule-keep", "on_click")({}, cx);
    await settleAll(cx);
    expect(lastSenders()).toEqual([TEMPLATE_RULES.colon]);
    // As the reader marks a typed prompt with the kept rules.
    expect(ruleSender(v.senders, "seat-one: 3 changes open")).toMatchObject({ kind: "peer", name: "seat-one", rule: 1, ruleLabel: "Name and a colon" });
    // Any lowercase hyphenated word before a colon counts, as the template's line says.
    for (const word of ["follow-up", "re-run", "pre-commit"]) expect(ruleSender(v.senders, `${word}: the tests please`)).toMatchObject({ kind: "peer", name: word });
    for (const own of ["Follow-up: the tests please", "Note: check the flaky test", "note: check the flaky test", "fix: the build on main", "TODO: rename the flag", "https://example.com/build: look", "seat-one 3 changes open"]) expect([own, ruleSender(v.senders, own)]).toEqual([own, null]);
  } finally { done(v); }
});

test("templates: a template is in use when a rule has its type and its text, case and all, on or off, working or not; spaces at the end and the name are not compared", async () => {
  const cases = [
    [[{ name: "Mine", prefix: "[{name}] " }], ["from", "colon"]],
    [[{ prefix: "[{name}] ", on: false }], ["from", "colon"]],
    [[{ prefix: "From {name}:" }], ["brackets", "colon"]],
    [[{ prefix: "From {name}:   " }], ["brackets", "colon"]],
    [[{ pattern: `${TEMPLATE_RULES.colon.pattern.trimEnd()}` }], ["brackets", "from"]],
    // Not working (both texts): its type is the one the editor opens it with.
    [[{ prefix: "[{name}] ", pattern: "x" }], ["from", "colon"]],
    // Another type with the same text, or another text.
    [[{ pattern: "[{name}] " }], TEMPLATES],
    [[{ prefix: TEMPLATE_RULES.colon.pattern }], TEMPLATES],
    [[{ prefix: "[{name}]: " }], TEMPLATES],
    [[{ prefix: " [{name}] " }], TEMPLATES],
    // Case counts, as it does when the rule reads a prompt.
    [[{ prefix: "from {name}: " }], TEMPLATES],
    [[{ prefix: "FROM {name}: " }], TEMPLATES],
    [[{ pattern: TEMPLATE_RULES.colon.pattern.replace("[a-z]", "[A-Z]") }], TEMPLATES],
  ];
  for (const [senders, left] of cases) {
    const { v } = await sendersPane(senders);
    try { expect([senders, templatesOn(cardOf(v))]).toEqual([senders, left]); } finally { done(v); }
  }
});


// Issue 131, the owner's third report: in an open turn whose reply ends in a numbered list, above
// its LATEST UPDATE, a press in the list's fourth item jumped the list so the item went above the
// top of the pane. The pane was following the newest turn, a prompt just sent, and its reply came
// in during the drag. A drag that selects text left following on, so the growing reply (and then
// a new turn) pulled the view to the bottom under the pointer.
function selectFixture() {
  const file = fixture("--only", "1", "--latest");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const reply = "Here is where things stand.\n\n**Waiting on you:**\n\n1. The staging login: press Enter, then approve it.\n2. The chart colours: pick one of the three.\n3. A word on the cache change.\n4. The old `acme-web-v1` folder: keep it or remove it.";
  const update = "The nightly export ran clean and stays on.\n\nTwo of the four changes are in. The other two follow, then the docs.\n\nThe staging login still waits for you.";
  for (const j of lines) {
    const c = j.message?.content;
    if (j.type !== "assistant" || !Array.isArray(c)) continue;
    for (const b of c) {
      if (b.type !== "text") continue;
      if (b.text.startsWith("Started the export")) b.text = reply;
      else if (b.text.startsWith("The export finished")) b.text = update;
    }
  }
  const human = lines.find((j) => j.type === "user" && j.origin?.kind === "human");
  const said = lines.findLast((j) => j.type === "assistant" && j.message?.content?.some?.((b) => b.type === "text"));
  const last = lines.findLast((j) => j.uuid);
  const id = (n) => `00000000-0000-4000-9000-0000000009${String(n).padStart(2, "0")}`;
  const next = { ...human, promptId: id(1), uuid: id(2), parentUuid: last.uuid, timestamp: "2026-11-01T09:25:00.000Z", turnPosition: { promptIndex: 3, turnIndex: 4 }, message: { role: "user", content: "Merge the cache change when it is ready" } };
  const text = (n, t, at) => ({ ...said, uuid: id(n), parentUuid: id(n - 1), timestamp: at, requestId: `req_9${n}`, message: { ...said.message, id: `msg_9${n}`, stop_reason: null, content: [{ type: "text", text: t }] } });
  const body = lines.filter((j) => j.type !== "last-prompt");
  writeFileSync(file, `${[...body, next].map((j) => JSON.stringify(j)).join("\n")}\n`);
  const grow = `${JSON.stringify(text(3, "Checking the cache change now. The tests are running.", "2026-11-01T09:25:20.000Z"))}\n`;
  return { file, grow };
}

test("a drag that selects text in an open turn stops following: the newest reply growing under it does not move the list (issue 131)", async () => {
  const { appendFileSync } = await import("node:fs");
  const { file, grow } = selectFixture();
  const { v, cx } = await pane(file);
  const turns = v.current().turns;
  expect(turns.length).toBe(3);
  const t = turns.find((x) => x.latest && x.latest !== v.replyText(x));
  const key = `0:${t.n}`;
  expect(v.replyText(t)).toContain("4. The old `acme-web-v1` folder");
  expect(t.latest.split("\n\n").length).toBe(3);
  v.open = new Set([key]);
  expect(v.follow).toBe(true);
  atBottom(v, cx);
  const md = v.rows().find((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`));
  expect(md).toBeTruthy();
  expect(v.rows().some((r) => r.kind === "latest" && r.key === `lt:${key}`)).toBe(true);
  // The frames so far asked for the bottom (following, on load): those scrolls run first.
  cx.flush();
  const scrolls = [];
  v.scroll = { scroll_to_bottom() { scrolls.push("bottom"); }, scroll_to_item(i, how) { scrolls.push([i, how]); } };
  // The press in item 4 and a drag along it, past DRAG_SLOP. The release has not come yet.
  const calls = frame(v, cx);
  // That draw is before the drag, at the end and following: it may hold the end (askEnd).
  scrolls.length = 0;
  const ev = (p) => ({ position: p, local_position: p, bounds: { width: v.width, height: 800 }, modifiers: {} });
  handlerAfterId(calls, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 300 }), button: "left", click_count: 1 }, cx);
  for (let i = 1; i <= 6; i++) handlerAfterId(calls, "threads-body", "on_mouse_move")(ev({ x: 120 + 30 * i, y: 300 }), cx);
  expect(v.selectGesture()).toBe(true);
  // The newest turn's reply comes in during the drag.
  appendFileSync(file, grow);
  v.read(cx);
  await settle(v);
  expect(v.current().turns.at(-1).reply ?? v.replyText(v.current().turns.at(-1))).toContain("The tests are running");
  draw(v, cx);
  cx.flush();
  expect(v.toBottom).toBe(false);
  expect(v.follow).toBe(false);
  expect(scrolls).not.toContain("bottom");
  // The release lands on the reply: the open turn is selected and stays where it is.
  v.click(md.key, cx);
  expect(v.sel).toBe(key);
  expect(v.open.has(key)).toBe(true);
  // A scroll to the bottom asked for by the frame just before the drag (its 16 ms timer still
  // queued when the drag passes DRAG_SLOP) does not run either.
  v.follow = true;
  atBottom(v, cx);
  cx.flush();
  scrolls.length = 0;
  v.toBottom = true;
  const calls1 = frame(v, cx);
  expect(v.toBottom).toBe(false);
  handlerAfterId(calls1, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 300 }), button: "left", click_count: 1 }, cx);
  for (let i = 1; i <= 6; i++) handlerAfterId(calls1, "threads-body", "on_mouse_move")(ev({ x: 120 + 30 * i, y: 300 }), cx);
  cx.flush();
  expect(scrolls).not.toContain("bottom");
  v.click(md.key, cx);
  // The hold is counted, not timed (the review of 6224a42). A clock that steps back after a
  // hold, or a hold and a request in the same millisecond, must not drop a later request.
  const realNow = Date.now;
  try {
    const t = realNow();
    Date.now = () => t;
    v.follow = true;
    v.holdForSelect();
    v.follow = true;
    v.toBottom = true;
    scrolls.length = 0;
    frame(v, cx);
    cx.flush();
    expect(scrolls).toContain("bottom");
    Date.now = () => t - 60000;
    v.follow = true;
    v.toBottom = true;
    scrolls.length = 0;
    frame(v, cx);
    cx.flush();
    expect(scrolls).toContain("bottom");
  } finally { Date.now = realNow; }
  // A double press (a word) stops following straight away, before any move.
  v.follow = true;
  atBottom(v, cx);
  const calls2 = frame(v, cx);
  handlerAfterId(calls2, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 300 }), button: "left", click_count: 2 }, cx);
  expect(v.follow).toBe(false);
  // A press that does not move is not a selection: following stays as it was until the click.
  v.follow = true;
  atBottom(v, cx);
  const calls3 = frame(v, cx);
  handlerAfterId(calls3, "threads-body", "on_mouse_down")({ ...ev({ x: 120, y: 300 }), button: "left", click_count: 1 }, cx);
  handlerAfterId(calls3, "threads-body", "on_mouse_move")(ev({ x: 121, y: 300 }), cx);
  expect(v.follow).toBe(true);
});

// The status line (the owner, 2026-11-19: the chat's stats in a slim line at the very bottom).
test("the status line: the chat's stats in one row at the very bottom, on by default, under the key hints; its switch takes it and its room away", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.paneW = 640;
  expect(v.prefs.statusLine).toBe(true);
  const row = (c) => {
    const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-status");
    if (at < 0) return null;
    let end = c.findIndex((e, i) => i > at && e[0] === "id" && !String(e[1]).startsWith("th-status"));
    if (end < 0) end = c.length;
    return c.slice(at, end);
  };
  const c = frame(v, cx);
  const r = row(c);
  expect(r).not.toBe(null);
  const s = v.current();
  const n = v.counts();
  const turns = `${n.shownCur} turns`;
  const texts = r.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(texts[0].startsWith(turns)).toBe(true);
  // The same numbers the reply stats use, summed over the session.
  expect(v.statusStats()).toEqual({ turns: n.shownCur, hidden: n.hiddenCur, ...sessionStatsForTest(s.turns) });
  // Summed once: the same object until the session changes, then the new turn counts too.
  expect(v.statusStats().tools).toBe(v.statusStats().tools);
  const memo = v.statusMemo;
  v.statusStats();
  expect(v.statusMemo).toBe(memo);
  s.turns.push({ ...s.turns[s.turns.length - 1], tools: 5, usage: { zz: { i: 7, o: 3, cr: 0, cc: 0 } } });
  s.version++;
  expect(v.statusStats().tools).toBe(sessionStatsForTest(s.turns).tools);
  expect(v.statusStats().context).toBe(7);
  expect(v.statusStats().tokens).toBe(sessionStatsForTest(s.turns).tokens);
  s.turns.pop();
  s.version++;
  expect(v.statusStats()).toEqual({ turns: v.counts().shownCur, hidden: v.counts().hiddenCur, ...sessionStatsForTest(s.turns) });
  // One centred, small, muted row of a fixed height, and nothing in it takes a click.
  expect(r).toContainEqual(["justify_center"]);
  expect(r).toContainEqual(["h", 24]);
  expect(r.some((e) => e[0] === "on_click" || e[0] === "on_mouse_down" || e[0] === "tooltip")).toBe(false);
  expect(v.footSpace()).toBe(24);
  // Under the list, and under the key hints when they are on.
  let ids = idsIn(c);
  expect(ids.indexOf("th-status")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  v.prefs = { ...v.prefs, keyHints: true };
  v.footerH = 38;
  ids = idsIn(frame(v, cx));
  expect(ids.indexOf("th-status")).toBeGreaterThan(ids.indexOf("th-footer"));
  expect(v.footSpace()).toBe(38 + 24);
  // The settings switch takes the row away, and the room it took.
  v.action("statusLine", cx);
  expect(v.prefs.statusLine).toBe(false);
  expect(idsIn(frame(v, cx))).not.toContain("th-status");
  expect(v.footSpace()).toBe(38);
  // The card names it in Layout.
  v.action("settings", cx);
  expect(idsIn(frame(v, cx))).toContain("th-set-status");
  await new Promise((res) => setTimeout(res, 20));
});

test("the status line shows nothing before the session is read, and at 360 px keeps the turns and drops the rest in order", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.paneW = 360;
  const texts = () => { const c = frame(v, cx); const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-status"); return at < 0 ? null : c.slice(at).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  expect(texts()[0]).toBe(statusGroupsForTest(v.statusStats(), 360)[0].text);
  expect(v.statusGroupsShown().map((g) => g.text)).toEqual(statusGroupsForTest(v.statusStats(), 360).map((g) => g.text));
  const s = v.current();
  s.loaded = false;
  expect(texts()).toBe(null);
  expect(v.footSpace()).toBe(0);
  s.loaded = true;
});

test("the status line's sums follow a session switch, a rewind and a session read again with the same counts", async () => {
  const { v } = await pane(fixture("--extra", "3"));
  const s = v.current();
  const want = (x) => ({ turns: v.counts().shownCur, hidden: v.counts().hiddenCur, ...sessionStatsForTest(x.turns) });
  expect(v.statusStats()).toEqual(want(s));
  // Another session becomes the current one: its own sums, not the first one's.
  const other = { ...s, id: "other-session", turns: s.turns.slice(0, 2).map((t) => ({ ...t, tools: t.tools + 4 })), version: s.version };
  v.sessions = [...v.sessions, other];
  expect(v.statusStats()).toEqual(want(other));
  v.sessions = v.sessions.slice(0, -1);
  expect(v.statusStats()).toEqual(want(s));
  // A rewind cuts the list back to its settled turns; the turns read again differ.
  const n = s.turns.length;
  s.turns.length = 1;
  s.version++;
  expect(v.statusStats()).toEqual(want(s));
  while (s.turns.length < n) s.turns.push({ ...s.turns[0], done: true, tools: 9, usage: { r: { i: 11, o: 2, cr: 0, cc: 0 } } });
  s.version++;
  expect(v.statusStats()).toEqual(want(s));
  expect(v.statusStats().context).toBe(11);
  // Read again from the start (a new turns list) to the same id, version and count.
  const version = s.version;
  s.turns = s.turns.map((t) => ({ ...t, tools: 1, usage: { q: { i: 3, o: 1, cr: 0, cc: 0 } } }));
  s.version = version;
  expect(v.statusStats()).toEqual(want(s));
  expect(v.statusStats().context).toBe(3);
});

// TRD-17: where the newest count states the model's window (Codex), the status line ends with a
// ring filled to the share used and the percent; with no window stated, no ring.
test("the status line ends with Codex's context ring and percent, and has none without a stated window", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.paneW = 900;
  const s = v.current();
  const row = () => { const c = frame(v, cx); const at = c.findIndex((e) => e[0] === "id" && e[1] === "th-status"); return at < 0 ? [] : c.slice(at); };
  const rings = () => row().filter((e) => e[0] === "svg" && /\/ring-\d\.svg$/.test(String(e[1]))).map((e) => String(e[1]).split("/").pop());
  const texts = () => row().filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(rings()).toEqual([]);
  const last = s.turns[s.turns.length - 1];
  last.usage = { ...last.usage, zz: { i: 51680, o: 4, cr: 0, cc: 0, w: 258400 } };
  // The turn names its newest count (core/turns.js usageLast), as the reader does for one that comes.
  last.usageLast = "zz";
  s.version++;
  expect(rings()).toEqual(["ring-2.svg"]);
  // The count and the percent in one group, behind the ring (TRD-17: the count always shows).
  expect(texts().at(-1)).toBe("51.7k context · 20%");
  // In the text's colour, where the other icons are dim.
  const r = row();
  const at = r.findIndex((e) => e[0] === "svg" && String(e[1]).endsWith("/ring-2.svg"));
  expect(r.slice(at, at + 4)).toContainEqual(["text_color", theme.muted]);
  // At 360 px the count and percent still show, with the turns.
  v.paneW = 360;
  expect(rings()).toEqual(["ring-2.svg"]);
  expect(texts().at(-1)).toBe("51.7k context · 20%");
  v.paneW = 900;
  // A newer count with no window: the ring goes, the context count stays.
  last.usage = { ...last.usage, zzz: { i: 52000, o: 4, cr: 0, cc: 0 } };
  last.usageLast = "zzz";
  s.version++;
  expect(rings()).toEqual([]);
  expect(texts().at(-1)).toBe("52k context");
});

// TRD-31: a line the reader skipped shows as one dim note after the turn it fell in, or at the
// session's head before the first turn, and nowhere in the outline or a search.
test("a skipped line shows as one dim note after its turn, or at the head", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  draw(v, cx);
  const s = v.current();
  const turn = s.turns[1];
  const keyOf = `${v.sessions.indexOf(s)}:${turn.n}`;
  const base = v.rows().filter((r) => r.kind === "note").length;
  turn.skipped = { lines: 1, bytes: 300e6 };
  s.version++;
  let rows = v.rows();
  const at = rows.findIndex((r) => r.key === `skip:${keyOf}`);
  expect(at).toBeGreaterThan(0);
  expect(rows[at]).toMatchObject({ kind: "note", text: "A line of 300 MB was left out here, too long to read" });
  // After the turn's own rows and before the next turn.
  expect(rows.slice(0, at).some((r) => r.key === keyOf)).toBe(true);
  const next = `${v.sessions.indexOf(s)}:${s.turns[2].n}`;
  expect(rows.slice(at).some((r) => r.key === next)).toBe(true);
  expect(rows.filter((r) => r.kind === "note").length).toBe(base + 1);
  // Drawn as the other notes are: dim text, and not a turn the keys stop on.
  H.rec = [];
  v.item(theme, rows[at], false);
  const c = rec;
  H.rec = null;
  expect(c).toContainEqual(["text_color", theme.dim]);
  expect(v.turnKeys(rows)).not.toContain(`skip:${keyOf}`);
  // Before the first turn: at the head.
  s.skippedHead = { lines: 1, bytes: 70 * 1048576 };
  s.version++;
  rows = v.rows();
  const head = rows.findIndex((r) => r.key === `skip:${v.sessions.indexOf(s)}:head`);
  expect(head).toBeGreaterThanOrEqual(0);
  expect(head).toBeLessThan(rows.findIndex((r) => r.kind === "turn" && r.s === s));
  // A search shows matching turns only: no notes.
  v.query = s.turns[1].prompt.slice(0, 12);
  expect(v.filterText()).not.toBe("");
  expect(v.rows().some((r) => r.key === keyOf)).toBe(true);
  expect(v.rows().some((r) => String(r.key).startsWith("skip:"))).toBe(false);
  v.query = "";
  // The outline is one line per turn: no notes.
  v.action("outline", cx);
  expect(v.rows().some((r) => String(r.key).startsWith("skip:"))).toBe(false);
  v.action("outline", cx);
  // A restart (the session read again from the top) clears the head note and the debug count,
  // so the re-read counts the line once.
  s.skipped = { lines: 1, bytes: 70 * 1048576 };
  v.restart(s);
  expect([s.skippedHead, s.skipped]).toEqual([null, null]);
});
