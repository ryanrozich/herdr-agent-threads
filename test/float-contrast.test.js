// bun test: the surfaces that float over the list with no level of their own (the Jump to
// latest pill, the rail's card, the ? sheet) stand off it as a toast does, on the render
// harness (test/render-harness.js). They were drawn in the theme's popover with its border,
// which a dark theme sets about 1.2:1 and 1.3:1 off its background and a derived light theme
// hardly at all, so each blended into the list under it. They take their colours from
// ui.js floatStyle, a toast's colours (toastStyle) in its plain tone: a fill 1.6:1 off the
// background and an edge at 3:1, with the quiet text on them lifted so it reads no worse
// than it did on the popover.
import { test, expect } from "bun:test";

import { H, draw, fixture, pane, pinPane, setup, state, theme } from "./render-harness.js";

setup();

const ui = await import("../mods/agent-threads/ui.js");
const { contrast, ratio, over, mix, labelColor, TOAST } = ui;

// The themes a toast is checked on (test/ui.test.js), with the colours these surfaces also
// draw: Herdr 0.1.20's two presets as it resolves them (src/settings.rs resolve: a dark
// popover is the background 6% toward white, a light one the background itself, dim the
// background 38% toward the foreground, 56% in a light theme), the render tests' theme, and a
// derived light theme.
const THEMES = {
  "atom-one-dark": { background: "#21252b", foreground: "#eeeeef", popover: "#2e3238", raised: "#35383d", border: "#ffffff18", hover: "#ffffff0e", muted: "#9c9da1", dim: "#6f7175", accent: "#61afef", working: "#e5c07b", blocked: "#e06c75", ansi2: "#98c379", ansi5: "#c678dd" },
  win98: { background: "#ffffff", foreground: "#000000", popover: "#c0c0c0", raised: "#dfdfdf", border: "#808080", hover: "#dfdfdf", muted: "#404040", dim: "#808080", accent: "#000080", working: "#808000", blocked: "#ff0000", ansi2: "#00aa00", ansi5: "#aa00aa" },
  harness: { background: "#1e1e1e", foreground: "#e6e6e6", popover: "#2a2a2a", raised: "#262626", border: "#333333", hover: "#2c2c2c", muted: "#a0a0a0", dim: "#777777", accent: "#4f8cff", working: "#d7a000", blocked: "#e05050", ansi2: "#98c379", ansi5: "#c678dd" },
  "derived light": { background: "#ffffff", foreground: "#1b1b1e", popover: "#ffffff", raised: "#f6f6f6", border: "#00000017", hover: "#0000000c", muted: "#69696a", dim: "#7f7f81", accent: "#0969da", working: "#996700", blocked: "#cf222e", ansi2: "#116329", ansi5: "#8250df" },
};
// What each surface was drawn in: the popover over the background, and the theme's border.
const was = (t) => ({ fill: over(t.popover, t.background), edge: over(t.border, t.background) });
// The themes where that is under the bar on both counts, and the one where it is over it.
const UNDER = ["atom-one-dark", "harness", "derived light"];

// What one view draws, as the harness records it: [method, ...arguments] in the order made.
const recorded = (fn) => { H.rec = []; fn(); const c = H.rec; H.rec = null; return c; };
// The fill and the edge of the element with this id: its first bg and border_color.
const box = (c, id) => {
  const at = c.findIndex((e) => e[0] === "id" && e[1] === id);
  const own = at < 0 ? [] : c.slice(at);
  return { fill: own.find((e) => e[0] === "bg")?.[1], edge: own.find((e) => e[0] === "border_color")?.[1] };
};
// The colour given to the text (or icon) drawn just before this child.
const inkOf = (c, text) => {
  const at = c.findIndex((e) => e[0] === "child" && e[1] === text);
  return at < 0 ? undefined : c.slice(0, at).findLast((e) => e[0] === "text_color")?.[1];
};

test("before: the popover and the theme's border are under the bar in a dark and a derived light theme, and over it where a theme sets its own", () => {
  const got = Object.fromEntries(Object.entries(THEMES).map(([name, t]) => [name, [contrast(was(t).fill, t.background), contrast(was(t).edge, t.background)]]));
  expect(got).toEqual({ "atom-one-dark": [1.19, 1.34], win98: [1.82, 3.95], harness: [1.16, 1.32], "derived light": [1, 1.23] });
  for (const name of UNDER) {
    expect(got[name][0], name).toBeLessThan(TOAST.FILL);
    expect(got[name][1], name).toBeLessThan(TOAST.EDGE);
  }
});

test("floatStyle: the fill stands 1.6:1 off the background and the edge reads at 3:1 on it, in a dark and a light theme", () => {
  expect(typeof ui.floatStyle).toBe("function");
  for (const [name, t] of Object.entries(THEMES)) {
    const s = ui.floatStyle(t);
    expect(contrast(s.fill, t.background), name).toBeGreaterThanOrEqual(TOAST.FILL);
    expect(ratio(s.edge, t.background), name).toBeGreaterThanOrEqual(TOAST.EDGE);
    // A toast's fill and ink, so the two read as one family; the edge is the theme's border,
    // stepped toward the foreground, not a level's colour.
    const toast = ui.toastStyle(t, "info");
    expect([s.fill, s.ink], name).toEqual([toast.fill, toast.ink]);
    expect(s.edge, name).toBe(ui.toastStyle(t, "plain").edge);
    // Opaque: the list must not show through, at rest or under the pointer.
    for (const c of [s.fill, s.edge, s.hover]) expect(c, name).toMatch(/^#[0-9a-f]{6}$/);
  }
  expect(Object.fromEntries(Object.entries(THEMES).map(([name, t]) => { const s = ui.floatStyle(t); return [name, [s.fill, contrast(s.fill, t.background), s.edge, contrast(s.edge, t.background)]]; }))).toEqual({
    "atom-one-dark": ["#44474c", 1.65, "#6d7074", 3.09],
    win98: ["#c0c0c0", 1.82, "#808080", 3.95],
    harness: ["#404040", 1.61, "#696969", 3.04],
    "derived light": ["#cbcbcb", 1.62, "#828283", 3.84],
  });
});

test("floatStyle: the text on the fill reads no worse than it did on the popover, and the main text stays at 7:1", () => {
  expect(typeof ui.floatStyle).toBe("function");
  for (const [name, t] of Object.entries(THEMES)) {
    const s = ui.floatStyle(t);
    const old = was(t).fill;
    const label = labelColor(t.ansi5, t.foreground, t.background);
    expect(s.ink, name).toBe(t.foreground);
    expect(ratio(s.ink, s.fill), name).toBeGreaterThanOrEqual(7);
    for (const [key, from] of [["muted", t.muted], ["dim", t.dim], ["accent", t.accent], ["label", label]]) {
      expect(ratio(s[key], s.fill), `${name} ${key}`).toBeGreaterThanOrEqual(ratio(from, old));
    }
    // Left as they were, the quiet colours would have lost contrast on a fill that moved.
    if (UNDER.includes(name)) {
      expect(ratio(t.muted, s.fill), name).toBeLessThan(ratio(t.muted, old));
      expect(s.muted, name).not.toBe(t.muted);
    }
  }
  const dark = ui.floatStyle(THEMES["atom-one-dark"]);
  expect([dark.muted, dark.dim, dark.accent, dark.label]).toEqual(["#b9b9bc", "#888a8d", "#a0cbef", "#d4a1e3"]);
  expect(contrast(THEMES["atom-one-dark"].muted, was(THEMES["atom-one-dark"]).fill)).toBe(4.76);
  expect(contrast(dark.muted, dark.fill)).toBe(4.77);
  // A colour the foreground itself cannot match on the new fill: the foreground.
  const loud = ui.floatStyle({ ...THEMES["atom-one-dark"], muted: "#ffffff" });
  expect(loud.muted).toBe("#eeeeef");
  // A colour that does not parse, or is not given, is left as it is.
  expect(ui.floatStyle({ ...THEMES["atom-one-dark"], muted: "var(--muted)", dim: undefined })).toMatchObject({ muted: "var(--muted)", dim: undefined });
});

test("floatStyle: a theme whose popover and border already stand out keeps them and its text colours", () => {
  expect(typeof ui.floatStyle).toBe("function");
  const w = THEMES.win98;
  expect(ui.floatStyle(w)).toMatchObject({ fill: w.popover, edge: w.border, ink: w.foreground, muted: w.muted, dim: w.dim, accent: w.accent, label: labelColor(w.ansi5, w.foreground, w.background) });
  // Colours that do not parse: the old look.
  const odd = { ...THEMES["atom-one-dark"], background: "var(--bg)" };
  expect(ui.floatStyle(odd)).toEqual({ fill: odd.popover, edge: odd.border, ink: odd.foreground, hover: odd.popover, muted: odd.muted, dim: odd.dim, accent: odd.accent, label: odd.ansi5 });
});

test("floatStyle: the fill under the pointer is never nearer the background than the fill at rest", () => {
  expect(typeof ui.floatStyle).toBe("function");
  const got = {};
  for (const [name, t] of Object.entries(THEMES)) {
    const s = ui.floatStyle(t);
    expect(ratio(s.hover, t.background), name).toBeGreaterThan(ratio(s.fill, t.background));
    expect(ratio(s.ink, s.hover), name).toBeGreaterThanOrEqual(TOAST.TEXT);
    got[name] = [s.hover, contrast(over(t.hover, was(t).fill), t.background), contrast(s.hover, t.background)];
  }
  // The colour, what the pill was under the pointer, and what it is.
  expect(got).toEqual({ "atom-one-dark": ["#4e5156", 1.41, 1.93], win98: ["#b1b1b1", 1.33, 2.14], harness: ["#4d4d4d", 1.19, 1.97], "derived light": ["#c1c1c1", 1.11, 1.8] });
  // A hover with alpha that moves the fill away from the background is the theme's own, over the fill.
  for (const name of ["atom-one-dark", "derived light"]) expect(ui.floatStyle(THEMES[name]).hover, name).toBe(over(THEMES[name].hover, ui.floatStyle(THEMES[name]).fill));
  // An opaque hover set against the popover would put the surface back near the background
  // (the render tests' theme, and win98, whose hover is lighter than its popover on white):
  // the fill steps toward the foreground. So does a theme with no hover.
  for (const name of ["harness", "win98"]) {
    const t = THEMES[name];
    const s = ui.floatStyle(t);
    expect(ratio(over(t.hover, s.fill), t.background), name).toBeLessThan(ratio(s.fill, t.background));
    expect(s.hover, name).toBe(mix(s.fill, s.ink, ui.FLOAT_HOVER));
    expect(ui.floatStyle({ ...t, hover: undefined }).hover, name).toBe(s.hover);
  }
  // A popover that already stands out, with a border that does not and an opaque hover near
  // the background: the popover is kept, and the pointer still does not bring it back.
  const kept = ui.floatStyle({ ...THEMES.harness, popover: "#404040" });
  expect([kept.fill, kept.hover]).toEqual(["#404040", "#4d4d4d"]);
  // A theme whose text only just reads on the fill takes no step under the pointer.
  const low = { ...THEMES["atom-one-dark"], foreground: "#8a8f98", hover: undefined };
  const s = ui.floatStyle(low);
  expect(s.hover).toBe(s.fill);
  expect(ratio(s.ink, s.fill)).toBeGreaterThanOrEqual(TOAST.TEXT);
  expect(ratio(s.ink, mix(s.fill, s.ink, ui.FLOAT_HOVER))).toBeLessThan(TOAST.TEXT);
});

test("the Jump to latest pill is drawn 1.6:1 off the list with an edge at 3:1, and a step further under the pointer", async () => {
  const { v } = await pane(fixture("--only", "2"));
  for (const name of UNDER) {
    const t = { ...theme, ...THEMES[name] };
    const c = recorded(() => v.pillView(t));
    const { fill, edge } = box(c, "th-latest-pill");
    expect(contrast(fill, t.background), name).toBeGreaterThanOrEqual(TOAST.FILL);
    expect(ratio(edge, t.background), name).toBeGreaterThanOrEqual(TOAST.EDGE);
    const s = ui.floatStyle(t);
    expect({ fill, edge }, name).toEqual({ fill: s.fill, edge: s.edge });
    // Its label in the foreground, its arrow in the lifted muted, and the hover fill (the
    // stub applies a hover style as it is described, so its fill is recorded too).
    expect(c.filter((e) => e[0] === "text_color").map((e) => e[1]), name).toEqual([s.ink, s.muted]);
    expect(c.filter((e) => e[0] === "bg").map((e) => e[1]), name).toEqual([s.fill, s.hover]);
    expect(ratio(s.muted, s.fill), name).toBeGreaterThanOrEqual(ratio(t.muted, was(t).fill));
  }
  // A theme that sets its own popover and border keeps them.
  const w = { ...theme, ...THEMES.win98 };
  expect(box(recorded(() => v.pillView(w)), "th-latest-pill")).toEqual({ fill: w.popover, edge: w.border });
});

test("the rail's card is drawn 1.6:1 off the list with an edge at 3:1, and its quiet text reads as well as it did", async () => {
  const { v, cx } = await pinPane("--extra", "6", "--agents");
  v.prefs = { ...v.prefs, agentTurns: true, agentRail: true };
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const { ticks } = v.railTicks();
  const mine = ticks.find((k) => { const c = v.railCard(k); return !c.who && c.day && c.reply; });
  const agent = ticks.find((k) => v.railCard(k).who);
  expect(mine).toBeDefined();
  expect(agent).toBeDefined();
  for (const name of UNDER) {
    const t = { ...theme, ...THEMES[name] };
    const c = recorded(() => v.railCardView(t, mine));
    const { fill, edge } = box(c, "th-rail-card");
    expect(contrast(fill, t.background), name).toBeGreaterThanOrEqual(TOAST.FILL);
    expect(ratio(edge, t.background), name).toBeGreaterThanOrEqual(TOAST.EDGE);
    const s = ui.floatStyle(t);
    expect({ fill, edge }, name).toEqual({ fill: s.fill, edge: s.edge });
    // The day and the reply in the lifted muted, the time and number in the lifted dim, the
    // prompt in the foreground: none in a colour that reads worse than it did on the popover.
    const card = v.railCard(mine);
    expect([inkOf(c, card.day), inkOf(c, "·"), inkOf(c, card.rest), inkOf(c, card.body), inkOf(c, card.reply)], name).toEqual([s.muted, s.dim, s.dim, s.ink, s.muted]);
    const inks = c.filter((e) => e[0] === "text_color").map((e) => e[1]);
    for (const ink of inks) expect([s.ink, s.muted, s.dim, s.accent], `${name} ${ink}`).toContain(ink);
    expect(inks, name).not.toContain(t.muted);
    expect(inks, name).not.toContain(t.dim);
    // The pin: dim at rest and the foreground on the step fill under the pointer; accent
    // once pinned.
    const pin = c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-rail-card-pin"));
    expect(pin.filter((e) => e[0] === "text_color").slice(0, 2).map((e) => e[1]), name).toEqual([s.dim, s.ink]);
    expect(pin.find((e) => e[0] === "bg")?.[1], name).toBe(s.hover);
    // An agent message's icon and label, in the label colour lifted for the fill.
    const a = recorded(() => v.railCardView(t, agent));
    const label = labelColor(t.ansi5, t.foreground, t.background);
    expect(a.filter((e) => e[0] === "text_color").map((e) => e[1]), name).toContain(s.label);
    expect(ratio(s.label, s.fill), name).toBeGreaterThanOrEqual(ratio(label, was(t).fill));
  }
  // A pinned turn's pin is the accent, lifted for the fill.
  v.sel = mine.key;
  v.action("pin", cx);
  const pinned = v.railTicks().ticks.find((k) => k.key === mine.key);
  expect(v.railCard(pinned).pinned).toBe(true);
  const t = { ...theme, ...THEMES.harness };
  const c = recorded(() => v.railCardView(t, pinned));
  const pin = c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-rail-card-pin"));
  expect(pin.find((e) => e[0] === "text_color")?.[1]).toBe(ui.floatStyle(t).accent);
  // A theme that sets its own popover and border keeps them.
  const w = { ...theme, ...THEMES.win98 };
  expect(box(recorded(() => v.railCardView(w, mine)), "th-rail-card")).toEqual({ fill: w.popover, edge: w.border });
});

test("the ? sheet is drawn 1.6:1 off the list with an edge at 3:1, and its group names read as well as they did", async () => {
  const { v } = await pane(fixture("--only", "2"));
  for (const name of UNDER) {
    const t = { ...theme, ...THEMES[name] };
    const c = recorded(() => v.keySheetView(t));
    const { fill, edge } = box(c, "th-keys");
    expect(contrast(fill, t.background), name).toBeGreaterThanOrEqual(TOAST.FILL);
    expect(ratio(edge, t.background), name).toBeGreaterThanOrEqual(TOAST.EDGE);
    const s = ui.floatStyle(t);
    expect({ fill, edge }, name).toEqual({ fill: s.fill, edge: s.edge });
    // The scrim behind it is still the background at 60%.
    expect(box(c, "th-keys-scrim").fill, name).toBe(ui.alpha(t.background, 0.6));
    // The title and each key's words in the foreground, the group names in the lifted muted.
    expect(inkOf(c, "Keys"), name).toBe(s.ink);
    const groups = ui.keySheet(v.quoteKey, { outline: true });
    expect(inkOf(c, groups[0][0]), name).toBe(s.muted);
    expect(inkOf(c, groups[0][1][0][1]), name).toBe(s.ink);
    expect(c.filter((e) => e[0] === "text_color").map((e) => e[1]), name).not.toContain(t.muted);
    // The close button's mark, dim at rest, lifted like the rest.
    const close = c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-keys-close"));
    expect(close.find((e) => e[0] === "text_color")?.[1], name).toBe(s.dim);
    // A key's chip keeps its own fill (raised) and its text on it.
    expect(c.filter((e) => e[0] === "bg").map((e) => e[1]), name).toContain(t.raised);
  }
  // A theme that sets its own popover and border keeps them, and its dim.
  const w = { ...theme, ...THEMES.win98 };
  const c = recorded(() => v.keySheetView(w));
  expect(box(c, "th-keys")).toEqual({ fill: w.popover, edge: w.border });
  expect(c.slice(c.findIndex((e) => e[0] === "id" && e[1] === "th-keys-close")).find((e) => e[0] === "text_color")?.[1]).toBe(w.dim);
});

test("the debug report's contrast list gives the pill's, the rail card's and the ? sheet's edge and muted text", async () => {
  expect(typeof ui.floatStyle).toBe("function");
  const { v, cx } = await pane(fixture("--only", "2"));
  draw(v, cx);
  const line = state.shared["threads.debug"].t4.contrast[0];
  const s = ui.floatStyle(theme);
  expect(line).toContain(`, pill, rail card and key sheet edge ${contrast(s.edge, theme.background)}, muted ${contrast(s.muted, s.fill)}`);
});
