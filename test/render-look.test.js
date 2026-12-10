// bun test: how a turn looks, on the render harness (test/render-harness.js): bubble colours,
// names and reading type, a long reply collapsed and opened, the image viewer, the notices and
// the header. Moved whole from render.test.js, in the order they had there; helpers that more
// than one render file uses are in test/render-shared.js.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { reply, fmtTime as fmtTimeForTest } from "../mods/agent-threads/core/turns.js";
import { join } from "node:path";
import { senderLabel } from "../mods/agent-threads/ui.js";

import {
  closed,
  draw,
  editors,
  fixture,
  H,
  herdrSettings,
  hostPlatform,
  keyEv,
  log,
  makeCx,
  MD_MAX,
  mdSources,
  modDir,
  pane,
  pinPane,
  rec,
  root,
  rowHeight,
  settingsWrites,
  setup,
  state,
  theme,
  Threads,
  views,
} from "./render-harness.js";
import {
  afterId,
  VIEW_TURN,
  viewer,
} from "./render-shared.js";

setup();

test("the user's bubble is blue and an agent's amber by default, and the panel's swatches change them", async () => {
  const { v, cx } = await pane(fixture("--extra", "6"));
  const you = () => v.bubbleLook(theme, false);
  const agent = () => v.bubbleLook(theme, true);
  expect(you().style).toMatchObject({ fill: "#2563EB", ink: "#FFFFFF", outline: false });
  // Plain: the theme's text colour at 8%, in the theme's own colours.
  v.prefs = { ...v.prefs, bubbleColor: "plain" };
  expect(you().style).toMatchObject({ fill: "#e6e6e614", ink: theme.foreground, outline: false });
  expect(you().theme).toBe(theme);
  expect(agent().style).toMatchObject({ fill: "#87643A", ink: "#FFFFFF", outline: false });
  // On a coloured fill the text, muted and accent colours are the bubble's ink, so a quote,
  // a command and Show more read on it.
  v.action("bubbleColor:slate", cx);
  expect(you().style).toMatchObject({ fill: "#47648F", ink: "#FFFFFF", outline: false });
  expect(you().theme).toMatchObject({ foreground: "#FFFFFF", accent: "#FFFFFF", background: "#47648F" });
  // Chosen from the panel, slate holds (the change is parsed with the current mark; the
  // file's side is in settings.test.js).
  expect(v.prefs.bubbleColor).toBe("slate");
  v.settingsOpen = true;
  draw(v, cx);
  expect(v.action("bubbleColor:teal", cx)).toBe(true);
  expect(v.prefs.bubbleColor).toBe("teal");
  expect(you().style.fill).toBe("#36706D");
  expect(v.action("agentBubbleColor:#abc", cx)).toBe(true);
  expect(agent().style.fill).toBe("#AABBCC");
  expect(agent().style.ink).toBe("#111111"); // light fill: dark text
  draw(v, cx);
  expect(v.action("bubbleColor:navy", cx)).toBe(false);
  // Plain: the theme's own look, as before the colours.
  v.action("bubbleColor:plain", cx);
  v.action("agentBubbleColor:plain", cx);
  expect(you().theme).toBe(theme);
  expect(you().style.fill).toBe("#e6e6e614");
  expect(agent().style).toMatchObject({ fill: theme.background, outline: true });
  draw(v, cx);
  v.action("resetSettings", cx);
  expect(v.prefs).toMatchObject({ bubbleColor: "blue", agentBubbleColor: "amber", alwaysShowTime: false });
  await new Promise((r) => setTimeout(r, 20));
  draw(v, cx);
});

test("a coloured bubble draws the open message as plain text in its ink, quotes behind their bar; plain draws Markdown", async () => {
  const { v, cx } = await pane(fixture("--only", "0", "--quotes"));
  v.open = new Set(v.current().turns.map((t) => `0:${t.n}`));
  const you = () => v.rows().filter((r) => r.kind === "you").map((r) => v.youMd(r));
  v.action("bubbleColor:teal", cx);
  expect(you().length).toBeGreaterThan(0);
  expect(you().every((y) => y.plain && y.parts)).toBe(true);
  expect(you().some((y) => y.parts.some((p) => p.quote))).toBe(true);
  draw(v, cx);
  v.action("bubbleColor:plain", cx);
  expect(you().every((y) => !y.plain && y.md != null)).toBe(true);
  draw(v, cx);
});

test("a selected turn has no bar on its left: closed, open, or in the outline", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  draw(v, cx);
  // The bar was a 2 px element down the left edge: absolute, top(0), bottom(0), w(2).
  const bars = () => {
    H.rec = [];
    v.render(cx);
    const c = rec;
    H.rec = null;
    let n = 0;
    for (let i = 1; i < c.length; i++) if (c[i][0] === "w" && c[i][1] === 2 && c[i - 1][0] === "bottom" && c[i - 1][1] === 0) n++;
    return n;
  };
  const keys = v.turnKeys(v.rows());
  v.sel = keys[keys.length - 1];
  expect(bars()).toBe(0);
  v.open.add(v.sel);
  v.rowsKey = null;
  expect(bars()).toBe(0);
  v.action("outline:on", cx);
  expect(v.outlined()).toBe(true);
  expect(bars()).toBe(0);
});

test("the quiet turn: no meta line over the bubble; the strip under it shows #n and the time on the selected turn, the time on all with alwaysShowTime", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const strings = (el) => { H.rec = []; el(); const c = rec; H.rec = null; return c.filter((x) => x[0] === "child" && typeof x[1] === "string").map((x) => x[1]); };
  const calls = (el) => { H.rec = []; el(); const c = rec; H.rec = null; return c; };
  const row = v.rows().find((r) => r.kind === "turn" && !r.turn.agent);
  const turn = row.turn;
  const time = fmtTimeForTest(turn.ts);
  v.sel = null;
  let drawn = strings(() => v.rowItem(theme, row, false));
  expect(drawn).not.toContain("User");
  // (The Turn card in the line's hover card is titled "Turn #n"; it shows only under the pointer.)
  expect(drawn.some((x) => x.includes(`#${turn.n}`) && x !== `Turn #${turn.n}`)).toBe(false);
  // The time is drawn for a hover on the message to reveal: the message and its strip are one
  // element, clear at rest and dim while the pointer is on it. No icons on a closed row that
  // is not selected, since its one click opens it.
  expect(drawn).toContain(time);
  const rest = calls(() => v.rowItem(theme, row, false));
  const clear = rest.findIndex((e) => e[0] === "text_color" && e[1] === "#00000000");
  expect(clear).toBeGreaterThan(-1);
  expect(rest.slice(clear).some((e) => e[0] === "text_color" && e[1] === theme.dim)).toBe(true);
  expect(rest.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop())).not.toContain("pin.svg");
  // An open turn's strips are items of their own, so each reveals its icons on its own
  // hover: copy, pin and "#n · time" under the message; copy and quote under the reply.
  const svgs = (el) => calls(el).filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  expect(svgs(() => v.youStrip(theme, turn, row.key, false, "all"))).toEqual(["copy.svg", "pin.svg"]);
  expect(strings(() => v.youStrip(theme, turn, row.key, false, "all"))).toContain(`#${turn.n} · ${time}`);
  expect(svgs(() => v.actsStrip(theme, turn, row.key, false, true))).toEqual(["copy.svg", "quote.svg"]);
  expect(strings(() => v.youStrip(theme, turn, row.key, false))).toEqual([]);
  expect(drawn).toContain(v.workText(turn));
  expect(v.workText(turn)).toMatch(/^Worked for \d/);
  // No stats line under the reply (the hover card's own text aside), and no fill on a selected row.
  const card = new Set(v.detailRows(turn).flat().filter(Boolean));
  expect(drawn.some((x) => / tokens/.test(x) && !card.has(x))).toBe(false);
  v.sel = row.key;
  drawn = strings(() => v.rowItem(theme, row, true));
  expect(drawn).toContain(`#${turn.n} · ${time}`);
  const sel = calls(() => v.rowItem(theme, row, true));
  expect(sel.some((e) => e[0] === "bg" && e[1] === theme.selected)).toBe(false);
  // The selected row's two strips draw their icons: copy and pin under the bubble; copy and
  // quote under the reply.
  const icons = sel.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  for (const i of ["copy.svg", "pin.svg", "quote.svg"]) expect(icons).toContain(i);
  for (const i of ["text-cursor.svg", "square-terminal.svg"]) expect(icons).not.toContain(i);
  // The bubble's width is passed on.
  expect(sel.some((e) => e[0] === "w" && e[1] === row.shape.bubbleW)).toBe(true);
  // Always show time: the time under every bubble, no icons until the turn is selected.
  v.sel = null;
  v.action("alwaysTime", cx);
  expect(v.prefs.alwaysShowTime).toBe(true);
  drawn = strings(() => v.rowItem(theme, row, false));
  expect(drawn).toContain(time);
  expect(calls(() => v.rowItem(theme, row, false)).filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop())).not.toContain("pin.svg");
  v.action("alwaysTime", cx);
  expect(v.prefs.alwaysShowTime).toBe(false);
  // The strips keep their height either way, so selecting a turn moves nothing.
  const h = row.shape.height;
  v.sel = row.key;
  expect(v.rows().find((r) => r.key === row.key).shape.height).toBe(h);
  // An agent's message: its sender over the bubble, its strip on the left.
  const agentTurn = { ...turn, agent: true, sender: { kind: "agent", name: "general-purpose" } };
  const a = calls(() => v.senderLine(theme, agentTurn));
  expect(a.filter((x) => x[0] === "child" && typeof x[1] === "string").map((x) => x[1]).join(" ")).toMatch(/general-purpose/);
  expect(calls(() => v.youStrip(theme, agentTurn, "0:1", true)).some((e) => e[0] === "justify_end")).toBe(false);
  expect(calls(() => v.youStrip(theme, turn, "0:1", true)).some((e) => e[0] === "justify_end")).toBe(true);
  draw(v, cx);
});

test("names: none over your message, none over a reply (one agent), who replied in a mixed session, Agent when the session records none", async () => {
  const { v } = await pane(fixture("--extra", "2"));
  const row = v.rows().find((r) => r.kind === "turn" && !r.turn.agent);
  const drawn = (r) => { H.rec = []; v.rowItem(theme, r, true); const c = rec; H.rec = null; return c.filter((x) => x[0] === "child" && typeof x[1] === "string").map((x) => x[1]); };
  expect(v.current().agentName).toBe("shop-agent");
  // No name over your message (the bubble on the right says it is yours), and none over
  // the reply in a session with one agent.
  expect(drawn(row)).not.toContain("User");
  expect(drawn(row)).not.toContain("shop-agent");
  expect(v.lineText(row.turn)).not.toContain("·");
  // A session where more than one agent replied (OpenCode records each turn's agent): who
  // replied leads the line, closed or open.
  const own = v.current().turns.filter((x) => !x.agent);
  own[0].by = "build";
  own[1].by = "plan";
  expect(v.lineText(own[0])).toStartWith("build · ");
  expect(v.lineText(own[1])).toStartWith("plan · ");
  expect(drawn(v.rows().find((r) => r.kind === "turn" && r.turn === own[0]))).toContain("build");
  own[1].by = "build";
  expect(v.lineText(own[0])).not.toContain("build");
  // An agent message never makes the session mixed, and its own caption names no one.
  // (It sits in the session, with another agent's name, so the old check would have named it.)
  const msg = { ...own[1], agent: true, by: "plan" };
  own[0].by = "build";
  v.current().turns.push(msg);
  expect(v.mixedAgents(msg)).toBe(false);
  expect(v.mixedAgents(own[0])).toBe(false);
  v.current().turns.pop();
  delete own[0].by;
  delete own[1].by;
  // The session's agent name moved to the badge's tooltip.
  expect(v.bindingTip()).toContain("agent shop-agent");
  // A name the reply itself records (OpenCode's agent) wins; with neither, "Agent".
  expect(v.agentName({ ...row.turn, by: "plan" })).toBe("plan");
  v.current().agentName = null;
  expect(v.agentName(row.turn)).toBe("Agent");
  // There is no name setting: the settings panel has no name field, and the image viewer
  // heads the user's turn "User".
  v.setSettings(true);
  H.rec = []; v.settingsCard(theme); const panel = rec; H.rec = null;
  expect(panel).not.toContainEqual(["child", "Your name"]);
  expect(v.viewerTurn(row.turn).who).toBe("User");
});


test("an agent message keeps its sender's name over the bubble, and a reply row is the height its parts draw without a name line", async () => {
  const { v, cx } = await pane(fixture("--only", "2", "--agents"));
  v.setAgents(true, cx);
  draw(v, cx);
  const drawn = (r) => { H.rec = []; v.rowItem(theme, r, true); const c = rec; H.rec = null; return c.filter((x) => x[0] === "child" && typeof x[1] === "string").map((x) => x[1]); };
  const msgs = v.rows().filter((r) => r.kind === "turn" && r.turn.agent && r.turn.sender?.name);
  expect(msgs.length).toBeGreaterThan(0);
  for (const r of msgs) expect(drawn(r).some((s) => s.includes(senderLabel(r.turn.sender, v.width)) || s === r.turn.sender.name)).toBe(true);
  // A turn with nothing the reply leaves out: its open caption is the line alone, 6 px down.
  const quiet = v.rows().find((r) => r.kind === "turn" && !r.turn.agent && !r.turn.tools && !r.turn.followups && !v.borrowedFrom(r.turn));
  expect(quiet).toBeTruthy();
  v.toggle(quiet.key, cx);
  const cap = v.rows().find((r) => r.kind === "rhead" && r.turn === quiet.turn);
  expect(v.captionParts(cap.turn)).toEqual([]);
  expect(v.estimate(cap)).toBe(6 + 24);
  v.toggle(quiet.key, cx);
  const md = v.rows().find((r) => r.kind === "turn" && !r.turn.agent && r.shape.md != null);
  expect(md.shape.mdBase).toBe(rowHeight(md.shape.p, 0, (md.shape.pMore ? 1 : 0) + (md.shape.rMore ? 1 : 0)));
  expect(md.shape.mdBase).toBe(8 + 12 + md.shape.p * 22 + 6 + 16 + 6 + 24 + 6 + 6 + 16 + 10 + 18 * ((md.shape.pMore ? 1 : 0) + (md.shape.rMore ? 1 : 0)));
  // An agent's message is taller by its sender line.
  const am = msgs[0];
  expect(am.shape.height).toBeGreaterThan(0);
});

test("round 6: on macOS, messages and replies take the system face while Herdr's interface font is Geist; reply prose is at 86% strength; the person's own font is followed", async () => {
  const { v } = await pane(fixture("--extra", "2"));
  // Other test files mock "herdr" without window(), and the last mock wins in a full run.
  v.platform = () => hostPlatform;
  const calls = (fn) => { H.rec = []; fn(); const c = rec; H.rec = null; return c; };
  const faces = (c) => c.filter((x) => x[0] === "font_family").map((x) => x[1]);
  const row = v.rows().find((r) => r.kind === "turn" && !r.turn.agent);
  const open = () => { v.open = new Set([row.key]); const rows = v.rows(); v.open = new Set(); return rows; };
  const draw = () => {
    v.renders = (v.renders ?? 0) + 1;
    const rows = open();
    const md = rows.find((r) => r.kind === "md");
    const you = rows.find((r) => r.kind === "you");
    v.open = new Set([row.key]);
    const out = { closed: calls(() => v.rowItem(theme, row, true)), md: calls(() => v.partContent(theme, md, false)), you: calls(() => v.partContent(theme, you, false)) };
    v.open = new Set();
    return out;
  };
  const saved = { ...herdrSettings };
  try {
    // Not macOS: Herdr's interface font stays; the reply is still at 86%.
    H.hostPlatform = "linux";
    let d = draw();
    for (const c of Object.values(d)) expect(faces(c)).not.toContain(".SystemUIFont");
    expect(d.md).toContainEqual(["opacity", 0.86]);
    // macOS with Herdr's own Geist (unset or named): the system face on the closed row's
    // bubble and reply, the open message and the open reply.
    H.hostPlatform = "macos";
    for (const ui of [undefined, "Geist"]) {
      H.herdrSettings = { ...saved, ui_font: ui };
      d = draw();
      for (const c of Object.values(d)) expect(faces(c)).toContain(".SystemUIFont");
      expect(d.md).toContainEqual(["opacity", 0.86]);
      // The person's bubble is not dimmed.
      expect(d.you).not.toContainEqual(["opacity", 0.86]);
    }
    // A font the person set is followed: no face of ours.
    H.herdrSettings = { ...saved, ui_font: "Inter" };
    d = draw();
    for (const c of Object.values(d)) expect(faces(c)).not.toContain(".SystemUIFont");
  } finally {
    H.herdrSettings = saved;
    H.hostPlatform = "linux";
  }
});

test("reading type: message and reply text at the Text size on 1.57 lines, a reading line wide at 960 px, labels unchanged", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const calls = (fn) => { H.rec = []; fn(); const c = rec; H.rec = null; return c; };
  const sizes = (c) => c.filter((x) => x[0] === "text_size").map((x) => x[1]);
  v.forcedWidth = 960; v.width = 960;
  const row = v.rows().find((r) => r.kind === "turn" && !r.turn.agent);
  const c = calls(() => v.rowItem(theme, row, true));
  // The message and the reply at 14 px on 21 px lines; the name, the date and the stats stay small.
  expect(sizes(c)).toEqual(expect.arrayContaining([14, 11.5]));
  expect(c.some((x) => x[0] === "h" && x[1] === 22)).toBe(true);
  // The reply stops at the reading line, about 70 characters, not across the pane.
  const prose = v.prose();
  expect(prose).toBeLessThan(500);
  expect(c.some((x) => x[0] === "max_w" && x[1] === prose)).toBe(true);
  for (const l of row.shape.reply) expect(l.length).toBeLessThanOrEqual(75);
  // An open reply's text: 14 px, 21 px lines, at most the reading line.
  v.open = new Set([row.key]);
  const md = v.rows().find((r) => r.kind === "md");
  const m = calls(() => v.partContent(theme, md, false));
  expect(m).toEqual(expect.arrayContaining([["max_w", prose], ["text_size", 14], ["line_height", "22px"]]));
  // Text size: the stepper goes to 18 and no further, and Reset brings 14 back.
  for (let i = 0; i < 6; i++) v.action("textSize:+", cx);
  expect(v.prefs.textSize).toBe(18);
  expect(v.action("textSize:+", cx)).toBe(false);
  expect(v.rt().line).toBe(28);
  expect(v.prose()).toBeGreaterThan(prose);
  const big = v.rows().find((r) => r.kind === "turn" && !r.turn.agent);
  expect(big.shape.height).toBeGreaterThan(row.shape.height);
  v.action("resetSettings", cx);
  expect(v.prefs.textSize).toBe(14);
  await new Promise((r) => setTimeout(r, 20));
});

test("a collapsed reply draws as Markdown: its block is measured, and the row is the rest plus that measure, image tiles included", async () => {
  const { v, cx } = await pane(fixture("--extra", "3", "--images"));
  v.width = 545;
  draw(v, cx);
  const rows = v.rows().filter((r) => r.kind === "turn" && r.shape.md != null);
  expect(rows.length).toBeGreaterThan(0);
  const withTiles = rows.find((r) => r.shape.thumbs) ?? rows[0];
  const cmd = v.cmdRow(withTiles);
  expect(v.probeRows.some((r) => r.key === cmd.key)).toBe(true);
  const before = v.height(withTiles);
  v.probed(cmd.key, v.partSig(cmd), { width: 500, height: 63 }, cx);
  const after = v.height(withTiles);
  // A row with tiles gives its meta line and tiles to the wtop item over it.
  expect(after).toBe(withTiles.shape.mdBase + 63 - v.splitCut(withTiles));
  if (withTiles.shape.thumbs) {
    const top = v.rows().find((r) => r.key === `imgs:${withTiles.key}`);
    expect(top.kind).toBe("wtop");
    expect(v.height(top) + after).toBe(withTiles.shape.mdBase + 63);
  }
  if (withTiles.shape.thumbs) expect(withTiles.shape.mdBase).toBeGreaterThan(rowHeight(withTiles.shape.p, 0, 0) + 40);
  expect(typeof before).toBe("number");
});

test("the sticky day: the day of the item at the top of the pane, in its own strip, not while a band is at the top", async () => {
  const { v, cx } = await pane(fixture("--extra", "6", "--gap", "43200"));
  v.width = 545;
  draw(v, cx);
  const rows = v.rows();
  const days = rows.map((r, i) => [r, i]).filter(([r]) => r.kind === "day");
  expect(days.length).toBeGreaterThan(1);
  const [d1, i1] = days[1];
  // The band at the top: no sticky.
  v.topKey = d1.key;
  expect(v.stickyDay()).toBe(null);
  // An item in that day further down: its band shows at the top, and a redraw is asked for.
  const inside = rows.slice(i1 + 1).find((r) => r.kind !== "day");
  v.stickyShown = null;
  v.stickyDue = false;
  v.topKey = inside.key;
  v.noteTopDay();
  expect(v.stickyDay()?.key).toBe(d1.key);
  expect(v.stickyDue).toBe(true);
  // The item just before the next band keeps its own day: the pill sits in the strip above the
  // list, so it never covers the band under it.
  const before = rows[days[2] ? days[2][1] - 1 : -1];
  if (before) { v.topKey = before.key; expect(v.stickyDay()?.key).toBe(d1.key); }
  // The drawn pane carries it while the person scrolls (the floating top's pill).
  v.topKey = inside.key;
  v.scrollSeenAt = Date.now();
  H.rec = [];
  v.render(cx);
  const ids = rec.filter(([n]) => n === "id").map(([, x]) => x);
  H.rec = null;
  expect(ids).toContain("th-sticky-day");
});

test("a done turn during a background wake-up keeps its reply, with an Updating line under it, never 'no reply yet'", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const s = v.sessions.at(-1);
  const turn = s.turns.at(-1);
  expect(turn.done).toBe(true);
  // A task notification woke the agent: Herdr says working, the turn is still done.
  state.terminals[0].status = "working";
  s.followActive = true;
  s.followSince = Date.now() - 90 * 1000;
  turn.wakeTools = 3;
  turn.latest = "Checking the job's output.";
  s.version++;
  v.rowsKey = null;
  const rows = v.rows();
  expect(rows.some((r) => r.kind === "wrow" || r.kind === "working")).toBe(false);
  const last = rows.findIndex((r) => r.key === `${v.sessions.length - 1}:${turn.n}`);
  expect(rows[last].kind).toBe("turn");
  expect(rows[last + 1].kind).toBe("wake");
  expect(v.height(rows[last + 1])).toBe(24);
  H.rec = []; v.item(theme, rows[last + 1], false, 13); const wake = rec; H.rec = null;
  const text = wake.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" ");
  expect(text).toMatch(/^Updating · 1:3\d · 3 tool calls · Checking the job's output\.$/);
  // The turn's own row still has its reply, and nothing on screen says "no reply yet".
  H.rec = []; v.rowItem(theme, rows[last], false); const row = rec; H.rec = null;
  expect(JSON.stringify(row)).not.toContain("no reply yet");
  expect(v.liveShown).toBe(true);
  draw(v, cx);
  // The wake-up ends: the line goes.
  s.followActive = false;
  s.version++;
  v.rowsKey = null;
  expect(v.rows().some((r) => r.kind === "wake")).toBe(false);
});

test("a reply longer than Herdr draws in one Markdown view opens whole: list items within the limit, escaped prices, and plain text if one draws nothing", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const turn = v.sessions.at(-1).turns.at(-1);
  // A made-up reply with the shape of the one that vanished: over 4,096 characters, a table of
  // prices, bold spans between two prices, and a numbered list after "These are the open choices:".
  turn.after = [readFileSync(join(root, "test/fixtures/long-reply.md"), "utf8").trim()];
  v.unshape(turn);
  const key = `${v.sessions.length - 1}:${turn.n}`;
  v.open = new Set([key]);
  v.sel = key;
  v.rowsKey = null;
  // The whole reply, as several list items split at paragraphs, each one Markdown view
  // within the limit. Nothing is cut and there is no Show full reply.
  const md = v.rows().filter((r) => r.kind === "md");
  expect(md.length).toBeGreaterThan(1);
  expect(md.map((r) => r.key)).toEqual(md.map((_, j) => `md:${key}:0.${j}`));
  expect(md.every((r) => Buffer.byteLength(r.src) <= MD_MAX)).toBe(true);
  expect(md.map((r) => r.src).join("\n\n")).toBe(reply(turn));
  expect(v.rows().some((r) => r.kind === "more")).toBe(false);
  expect(v.rows().find((r) => r.kind === "fold")).toMatchObject({ key: `fold:${key}`, left: 0 });
  mdSources.length = 0;
  for (const r of md) v.partContent(theme, r, false);
  expect(mdSources.map(([id]) => id)).toEqual(md.map((r) => `th-md-${r.key}`));
  // Dollar signs are escaped, so the bold between two prices is bold, not math.
  const all = mdSources.map(([, m]) => m).join("\n\n");
  expect(all).toContain("**4,180 map look-ups at \\$0.009 each**");
  expect(all.replace(/\\\$/g, "$")).toBe(reply(turn));
  // Herdr drew a block at no height: it shows as plain text with a note instead of vanishing.
  const last = md.at(-1);
  v.probed(last.key, v.partSig(last), { height: 6 * v.zoom() }, cx);
  expect(v.mdBroken.has(last.key)).toBe(true);
  expect(v.rowDetail(last)).toMatch(/ plain /);
  mdSources.length = 0;
  H.rec = []; v.partContent(theme, last, false); const plain = rec; H.rec = null;
  expect(mdSources.length).toBe(0);
  const text = plain.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" ");
  expect(text).toContain("Herdr could not draw this part as Markdown, so it shows as plain text.");
  expect(text).toContain("the morning van.");
  draw(v, cx);
});

// A synthetic reply of about 10,000 words in prose, lists and a table, with no code fence.
function longProse(words) {
  const out = [];
  let n = 0;
  for (let p = 1; n < words; p++) {
    if (p % 9 === 0) { out.push(`- Step ${p}a: check the route table\n- Step ${p}b: replay the queue\n- Step ${p}c: compare the totals`); n += 21; continue; }
    if (p % 13 === 0) { out.push(`| Stop | Orders |\n|---|---|\n| Depot ${p} | ${p * 3} |\n| Market ${p} | ${p * 2} |`); n += 12; continue; }
    const s = Array.from({ length: 60 }, (_, i) => `word${p}x${i}`).join(" ");
    out.push(`Paragraph ${p}: ${s}.`);
    n += 62;
  }
  out.push("The end of the long reply.");
  return out.join("\n\n");
}

test("a 10,000-word reply with no code fence opens whole as Markdown, lands on its head, Esc collapses it, and the next turn is one down-arrow away", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  const keys = v.turnKeys(v.rows());
  const key = keys.at(-3);
  const next = keys.at(-2);
  const turn = v.findTurn(key);
  const long = longProse(10000);
  expect(long.split(/\s+/).length).toBeGreaterThanOrEqual(10000);
  expect(long).not.toContain("```");
  turn.after = [long];
  v.unshape(turn);
  v.rowsKey = null;
  const calls = [];
  v.scroll = { scroll_to_bottom() {}, scroll_to_item(i, how) { calls.push([i, how]); } };
  v.render(cx);
  cx.flush();
  v.sel = key;
  calls.length = 0;
  // Every part measured, so the scroll does not wait for the probe.
  v.probeDue = () => [];
  v.key(keyEv("enter"), cx);
  v.render(cx);
  cx.flush();
  expect(v.open.has(key)).toBe(true);
  const rows = v.rows();
  const md = rows.filter((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`));
  // Every word is there, as Markdown, in list items Herdr can draw.
  expect(md.length).toBeGreaterThan(15);
  expect(md.every((r) => Buffer.byteLength(r.src) <= MD_MAX)).toBe(true);
  expect(md.map((r) => r.src).join("\n\n")).toBe(long);
  expect(md.at(-1).src).toMatch(/The end of the long reply\.$/);
  mdSources.length = 0;
  for (const r of md) v.partContent(theme, r, false);
  expect(mdSources.length).toBe(md.length);
  expect(rows.some((r) => r.kind === "more")).toBe(false);
  // It ends in a quiet Collapse (Esc) row, with nothing left out.
  const fold = rows.find((r) => r.kind === "fold");
  expect(fold).toMatchObject({ key: `fold:${key}`, left: 0 });
  H.rec = []; v.partContent(theme, fold, false); const ft = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); H.rec = null;
  expect(ft).toEqual(["Collapse", "Esc"]);
  // Opening lands on the turn's head: the card's end first, then its head at the top.
  const head = rows.findIndex((r) => r.key === key);
  expect(rows[head].kind).toBe("head");
  expect(calls.at(-1)).toEqual([head, "top"]);
  // Esc closes it and keeps its row in view, selected.
  calls.length = 0;
  v.key(keyEv("escape"), cx);
  v.render(cx);
  cx.flush();
  expect(v.open.has(key)).toBe(false);
  expect(v.sel).toBe(key);
  expect(calls).toEqual([[v.rows().findIndex((r) => r.key === key), "top"]]);
  // The next turn is one down-arrow away.
  v.key(keyEv("down"), cx);
  expect(v.sel).toBe(next);
  draw(v, cx);
});

test("an open reply past 200,000 characters stops there and says how much is left out; a short one has no Collapse row", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  const keys = v.turnKeys(v.rows());
  const key = keys.at(-2);
  const turn = v.findTurn(key);
  turn.after = [longProse(36000)];
  v.unshape(turn);
  v.sel = key;
  v.toggle(key, cx);
  const rows = v.rows();
  const shown = rows.filter((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`)).reduce((n, r) => n + r.src.length, 0);
  expect(shown).toBeLessThanOrEqual(200005);
  expect(shown).toBeGreaterThan(199000);
  const fold = rows.find((r) => r.kind === "fold");
  // What the cap leaves out: the reply past 200,000 characters, give or take the cut at a word.
  expect(Math.abs(fold.left - (reply(turn).length - 200000))).toBeLessThan(400);
  H.rec = []; v.partContent(theme, fold, false); const ft = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); H.rec = null;
  expect(ft[0]).toBe(`${fold.left.toLocaleString()} more characters are left out here. c copies the whole reply.`);
  expect(v.height(fold)).toBe(8 + 26 + 18);
  // A short reply: nothing after it but the stats.
  const short = keys.at(-1);
  v.toggle(short, cx);
  expect(reply(v.findTurn(short)).length).toBeLessThan(1600);
  expect(v.rows().some((r) => r.kind === "fold" && r.key === `fold:${short}`)).toBe(false);
  draw(v, cx);
});
test("an Amp terminal: Amp isn't supported, why in one line, and a button to the README section", async () => {
  const { UNREAD } = await import("../mods/agent-threads/harness.js");
  H.hcOut = JSON.stringify({ foreground: { name: "amp", argv: ["amp"], pid: 77 } });
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "amp" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "amp", name: "Amp", agent: true } }, { pane: "p2", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "t4", debug: true }, shared: {},
  };
  const v = new Threads();
  const cx = makeCx();
  v.init(state.props, cx);
  for (let i = 0; i < 200 && v.res?.kind !== "unsupported"; i++) await new Promise((r) => setTimeout(r, 25));
  H.hcOut = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 42 } });
  expect(v.res).toMatchObject({ kind: "unsupported", name: "Amp", key: "amp" });
  expect(v.headerText()).toBe("Not readable");
  H.rec = []; v.body(theme, true, cx); const drawn = rec; H.rec = null;
  const strings = drawn.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(strings).toEqual(expect.arrayContaining(["Amp isn't supported", UNREAD.amp.why, "Why Amp isn't supported"]));
  // Amp is not offered among the agents Threads reads.
  expect(strings.join(" ")).not.toMatch(/reads .*Amp/);
  // The button opens the README section, and does nothing else.
  const at = drawn.findIndex((e) => e[0] === "id" && e[1] === "th-why-unread");
  const click = drawn.slice(at).find((e) => e[0] === "on_click")[1];
  H.log = [];
  click({}, cx);
  await new Promise((r) => setTimeout(r, 10));
  expect(log).toEqual([["open", "https://github.com/ryanrozich/herdr-agent-threads#why-amp-isnt-supported"]]);
  expect(UNREAD.amp.url).toMatch(/#why-amp-isnt-supported$/);
});

test("the image gallery: every image of the message full window, Left and Right step and wrap, Esc closes", async () => {
  const { g, cx, text, size } = viewer({ panel: false });
  // Not the launcher, and nothing of the pane starts (no reads, no commands).
  expect(g.launcher).toBeFalsy();
  expect(g.gal.i).toBe(1);
  size(1600, 1000);
  expect(text()).toContain("#4 · Image 2 of 3 · [Image #42] · 300×600");
  g.galleryKey(keyEv("right"), cx);
  expect(text()).toContain("Image 3 of 3 · [Image #43]");
  g.galleryKey(keyEv("right"), cx);
  expect(g.gal.i).toBe(0);
  g.galleryKey(keyEv("left"), cx);
  expect(g.gal.i).toBe(2);
  // With the panel hidden j, k and Space step as before.
  g.galleryKey(keyEv("j"), cx);
  expect(g.gal.i).toBe(0);
  g.galleryKey(keyEv("k"), cx);
  expect(g.gal.i).toBe(2);
  g.galleryKey(keyEv("escape"), cx);
  expect(closed).toContain("ov7");
  expect(() => g.close()).not.toThrow();
});

test("the image viewer shows the turn's prompt and reply beside the image, 500 px wide, and under it when narrow", () => {
  const { g, calls, text, size } = viewer();
  size(1600, 1000);
  let c = calls();
  // Beside the image: the panel is 500 px wide with a hairline on its left.
  expect(afterId(c, "th-gallery-panel")).toContainEqual(["w", 500]);
  expect(afterId(c, "th-gallery-panel")).toContainEqual(["border_l", 1]);
  const t = text();
  // The head, the caption, the stats and Copy reply; the Reply button is on the top line.
  expect(t).toContain("#4 | · | User | 9:25 AM · 58s");
  expect(t).toContain("3 tool calls (not shown)");
  expect(t).toContain("58s · 7.9k tokens · opus 5.5 · 3 tool calls");
  expect(t).toContain("Copy reply");
  expect(t).toContain("Reply");
  expect(t).not.toContain("Left and Right step through");
  // The reply as Markdown, a block per paragraph, dollar signs escaped as in the open card.
  const md = views.filter((x) => x.id.startsWith("th-gallery-md-")).slice(-3).map((x) => x.md);
  expect(md).toEqual(["The chips had a fixed width.", "- tablet scrolls\n- desktop stays", "Costs \\$5 to \\$9 a month."]);
  // Each label in the bubble is its own piece, the one on screen marked.
  const tag = (k) => afterId(c, k) ?? [];
  expect(tag("th-gallery-tag-0-2")).toContainEqual(["child", "[Image #42]"]);
  expect(tag("th-gallery-tag-0-2").some((e) => e[0] === "border_1")).toBe(true);
  expect(tag("th-gallery-tag-0-0").some((e) => e[0] === "border_1")).toBe(false);
  expect(tag("th-gallery-tag-1-1")).toContainEqual(["child", "[Image #43]"]);
  // A thumbnail per image under it, the one on screen ringed.
  for (const j of [0, 1, 2]) expect(afterId(c, `th-gallery-thumb-${j}`)).not.toBe(null);
  // Narrow: the panel docks under the image, 300 px tall, its text at most 560 px wide.
  size(900, 800);
  c = calls();
  expect(afterId(c, "th-gallery-panel")).toContainEqual(["h", 300]);
  expect(afterId(c, "th-gallery-panel")).toContainEqual(["border_t", 1]);
  expect(c).toContainEqual(["pl", 170]);
  expect(g.gal.panel).toBe(true);
});

test("the image viewer: a label or a thumbnail goes to its image, 1 to 9 jump, j and k scroll the reply a block, c copies, i hides and is kept", async () => {
  settingsWrites.length = 0;
  const { g, cx, calls, text, size } = viewer();
  size(1600, 1000);
  const click = (id) => afterId(calls(), id).find((e) => e[0] === "on_click").at(-1)({}, cx);
  click("th-gallery-tag-1-1");
  expect(g.gal.i).toBe(2);
  click("th-gallery-tag-0-0");
  expect(g.gal.i).toBe(0);
  click("th-gallery-thumb-1");
  expect(g.gal.i).toBe(1);
  g.galleryKey(keyEv("3"), cx);
  expect(g.gal.i).toBe(2);
  g.galleryKey(keyEv("9"), cx); // no ninth image
  expect(g.gal.i).toBe(2);
  g.galleryKey(keyEv("home"), cx);
  expect(g.gal.i).toBe(0);
  g.galleryKey(keyEv("end"), cx);
  expect(g.gal.i).toBe(2);
  // j: the message, the caption, three reply blocks and the stats are the panel's six
  // children. Down goes to the end, then back up to the next part, so it lands at the top.
  const h = g.galScroll;
  // The scroll area's own children are the six parts j and k count.
  // (Its children are built first, so its own .children call is the last before the footer.)
  const all = calls();
  const foot = all.findIndex((e) => e[0] === "id" && e[1] === "th-gallery-copy");
  const own = all.slice(all.findIndex((e) => e[0] === "id" && e[1] === "th-gallery-scroll"), foot).filter((e) => e[0] === "children").at(-1);
  expect(own[1]).toHaveLength(g.galleryParts());
  expect(g.galleryParts()).toBe(6);
  g.galleryKey(keyEv("j"), cx);
  expect(g.gal.i).toBe(2); // the image stays
  expect(h.asked).toEqual([5]);
  cx.flush(100);
  expect(h.asked).toEqual([5, 1]);
  g.galleryKey(keyEv("space"), cx);
  cx.flush(100);
  expect(h.asked.slice(-1)).toEqual([2]);
  g.galleryKey(keyEv("k"), cx);
  expect(h.asked.slice(-1)).toEqual([1]);
  // Stepping images leaves the reply where it is.
  g.galleryKey(keyEv("right"), cx);
  expect(g.gal.top).toBe(1);
  // c copies the reply's Markdown source, and the button says so for a moment.
  g.galleryKey(keyEv("c"), cx);
  expect(cx.clip).toBe(VIEW_TURN.copy);
  expect(text()).toContain("Copied");
  cx.flush(2000);
  expect(text()).toContain("Copy reply");
  // i hides the panel and writes the choice for the next viewer; i shows it again.
  g.galleryKey(keyEv("i"), cx);
  expect(g.gal.panel).toBe(false);
  expect(afterId(calls(), "th-gallery-panel")).toBe(null);
  await cx.pending.at(-1);
  expect(JSON.parse(settingsWrites.at(-1)).viewerReply).toBe(false);
  g.galleryKey(keyEv("i"), cx);
  await cx.pending.at(-1);
  expect(g.gal.panel).toBe(true);
  expect(JSON.parse(settingsWrites.at(-1)).viewerReply).toBe(true);
  // The Reply button on the top line does the same.
  click("th-gallery-reply");
  expect(g.gal.panel).toBe(false);
  // The mod commands.
  g.galleryAct("panel", cx);
  expect(g.gal.panel).toBe(true);
});

// From the review: j and k kept a count of their own, so after a wheel scroll they moved the
// reply the wrong way, and held at the end they did nothing on the way back. Now the panel
// measures its parts and the view, follows the wheel, and goes by replyScroll's places.
test("the image viewer: j and k go by the measured parts and follow the wheel; the strip starts at the left; a quick i i saves the last state; a long prompt says how many lines are left out", async () => {
  settingsWrites.length = 0;
  const { g, cx, calls, text, size } = viewer();
  size(1600, 1000);
  const all = calls();
  const after = (id, name) => {
    const i = all.findIndex((e) => e[0] === "id" && e[1] === id);
    for (let j = i + 1; j < all.length && all[j][0] !== "id"; j++) if (all[j][0] === name) return all[j].at(-1);
    return null;
  };
  // Six parts of 100, 30, 300, 300, 300 and 20 px in a 400 px view: they start at 4, 104,
  // 134, 434, 734 and 1034, and the view can go down to 674.
  [100, 30, 300, 300, 300, 20].forEach((height, k) => after(`th-gallery-part-${k}`, "on_size_change")({ width: 400, height }, cx));
  after("th-gallery-scroll", "on_size_change")({ width: 400, height: 400 }, cx);
  const h = g.galScroll;
  const press = (k) => { h.asked.length = 0; g.galleryKey(keyEv(k), cx); cx.flush(200); return [...h.asked]; };
  // Down to the caption: by way of the first part that reaches past it (not the end), then back.
  expect(press("j")).toEqual([3, 1]);
  expect(g.gal.y).toBe(104);
  expect(press("j")).toEqual([3, 2]);
  expect(press("j")).toEqual([4, 3]);
  // Then the end, and nothing further: j at the end does not run on.
  expect(press("j")).toEqual([5]);
  expect(press("j")).toEqual([]);
  // k comes straight back a part at a time.
  expect(press("k")).toEqual([3]);
  expect(g.gal.y).toBe(434);
  // The wheel: 200 px down, then k goes to the start of the part on screen, not the one above.
  // Over a part, the part's listener and then the area's see the same event: it counts once.
  const ev = { delta: { x: 0, y: -200 }, position: { x: 900, y: 400 }, touch_phase: "moved" };
  after("th-gallery-part-3", "on_scroll_wheel")(ev, cx);
  after("th-gallery-scroll", "on_scroll_wheel")({ ...ev }, cx);
  expect(g.gal.y).toBe(634);
  expect(press("k")).toEqual([3]);
  // Back to the top by wheel: j goes to the caption again, not further down.
  after("th-gallery-scroll", "on_scroll_wheel")({ delta: { x: 0, y: 5000 } }, cx);
  expect(g.gal.y).toBe(0);
  expect(press("j")).toEqual([3, 1]);
  // The second step waits for a frame drawn after the first.
  h.asked.length = 0;
  g.galleryKey(keyEv("j"), cx);
  const drawn = g.gal.paints;
  cx.flush(40, 3); // three waits of 30 ms with no frame drawn: still waiting
  expect(h.asked).toEqual([3]);
  calls();
  expect(g.gal.paints).toBe(drawn + 1);
  cx.flush(40);
  expect(h.asked).toEqual([3, 2]);
  // The strip: centred by an auto margin inside the scroll area, so an overflow starts at the left.
  const strip = all.findIndex((e) => e[0] === "id" && e[1] === "th-gallery-strip");
  expect(all.slice(strip, strip + 10).some((e) => e[0] === "justify_center")).toBe(false);
  expect(all.some((e) => e[0] === "mx_auto")).toBe(true);
  // i twice before either save lands: both saves write the state the panel ends in.
  g.galleryKey(keyEv("i"), cx);
  g.galleryKey(keyEv("i"), cx);
  await Promise.all(cx.pending.slice(-2));
  expect(g.gal.panel).toBe(true);
  expect(settingsWrites.length).toBeGreaterThan(0);
  expect(settingsWrites.every((w) => JSON.parse(w).viewerReply === true)).toBe(true);
  // A prompt of 450 lines shows 400 and says how many are left out.
  const long = viewer({ turn: { ...VIEW_TURN, prompt: Array.from({ length: 450 }, (_, i) => `line ${i + 1}`).join("\n") } });
  long.size(1600, 1000);
  expect(long.text()).toContain("50 more lines not shown");
  expect(text()).not.toContain("more lines not shown");
});

// From the side by side with the mock: a code block in the reply has the open turn's head
// (language and Copy) and a highlighting editor, not plain Markdown.
test("the image viewer: a fenced code block in the reply gets the language, a Copy button and a highlighting editor", () => {
  editors.length = 0;
  const md = "The fix:\n\n```css\n.filters { display: flex; }\n```\n\nDone.";
  const { g, cx, calls, text, size } = viewer({ turn: { ...VIEW_TURN, md } });
  size(1600, 1000);
  expect(g.gal.blocks).toHaveLength(3);
  expect(g.gal.code.map((c) => c?.lang ?? null)).toEqual([null, "css", null]);
  expect(editors.at(-1).opts.value).toBe(".filters { display: flex; }");
  expect(editors.at(-1).opts.readonly).toBe(true);
  const all = calls();
  // Only the prose blocks go to Markdown views.
  expect(all.filter((e) => e[0] === "TextView" && String(e[1]).startsWith("th-gallery-md-")).map((e) => e[1])).toEqual(["th-gallery-md-0", "th-gallery-md-2"]);
  expect(text()).toContain("css");
  afterId(all, "th-gallery-code-copy-1").find((e) => e[0] === "on_click").at(-1)({}, cx);
  expect(cx.clip).toBe(".filters { display: flex; }");
  expect(text()).toContain("Copied");
  cx.flush(2000);
  expect(text()).not.toContain("Copied");
  // Still one scroll part per block, so j and k count it.
  expect(g.galleryParts()).toBe(6);
});

// Issue 117: a long code line ran past the panel's right edge. The viewer's code wraps as
// the open turn's does: the editor's soft_wrap is on and the box is as tall as the wrapped
// rows at the panel's text width (452 px at 1460 wide: 58 characters a row).
test("the image viewer: a long code line in the reply wraps inside the panel, and the box has room for its rows", () => {
  editors.length = 0;
  const code = "@media (min-width: 640px) {\n  .filters { display: flex; flex-wrap: nowrap; overflow-x: auto; }\n}";
  const md = `The fix:\n\n\`\`\`css\n${code}\n\`\`\``;
  const { calls, size } = viewer({ turn: { ...VIEW_TURN, md } });
  size(1460, 1150);
  expect(editors.at(-1).opts).toMatchObject({ value: code, readonly: true, soft_wrap: true });
  // Three lines, the middle one two rows: four rows of 20 px and the 16 px inset.
  const box = afterId(calls(), "th-gallery-code-copy-1");
  expect(box.some(([n, x]) => n === "h" && x === 4 * 20 + 16)).toBe(true);
  // A plain block (no editor) wraps too, and scrolls only down.
  const plain = viewer({ turn: { ...VIEW_TURN, md } });
  plain.g.gal.code[1].st = false;
  plain.size(1460, 1150);
  const drawn = afterId(plain.calls(), "th-gallery-code-1");
  expect(drawn.some(([n]) => n === "whitespace_nowrap")).toBe(false);
  expect(drawn.some(([n]) => n === "overflow_scroll")).toBe(false);
  expect(drawn.some(([n]) => n === "overflow_y_scroll")).toBe(true);
});

test("the image viewer opens with the panel as settings.json last left it, and a running turn says its reply is as of the open", () => {
  const off = viewer({ panel: false });
  off.size(1600, 1000);
  expect(afterId(off.calls(), "th-gallery-panel")).toBe(null);
  const run = viewer({ turn: { ...VIEW_TURN, running: true, md: "", copy: "" } });
  run.size(1600, 1000);
  const t = run.text();
  expect(t).toContain("Still running · the reply as of 9:30 AM");
  expect(t).toContain("No reply yet.");
  // Nothing to copy: c does nothing.
  run.g.galleryKey(keyEv("c"), run.cx);
  expect(run.cx.clip).toBe(null);
  // Herdr before 0.1.15 has no ScrollHandle: the reply scrolls with the wheel, and j, k and
  // Space step the images as before.
  const old = viewer();
  old.g.galScroll = null;
  old.size(1600, 1000);
  expect(old.text()).toContain("i hides the reply");
  old.g.galleryKey(keyEv("j"), old.cx);
  expect(old.g.gal.i).toBe(2);
  old.g.galleryAct("down", old.cx);
  expect(old.g.gal.i).toBe(0);
  // No turn (an older pane's props): no panel and no Reply button, as before.
  const none = viewer({ turn: undefined, panel: true });
  none.size(1600, 1000);
  expect(none.g.gal.panel).toBe(false);
  expect(afterId(none.calls(), "th-gallery-reply")).toBe(null);
});

test("the list's day pill floats over the top while scrolling and goes 1.5 s after; the Pinned view keeps its strip", async () => {
  const { v, cx } = await pane(fixture("--extra", "6", "--gap", "43200"));
  v.width = 545;
  draw(v, cx);
  const rows = v.rows();
  expect(rows.some((r) => r.kind === "day")).toBe(true);
  const idsOf = (calls) => calls.filter((e) => e[0] === "id").map((e) => e[1]);
  H.rec = []; draw(v, cx); let calls = rec; H.rec = null;
  // No strip above the list: the list's box is the first thing under the root.
  expect(idsOf(calls)).not.toContain("th-day-strip");
  // Scrolled into a day: the pill shows only while the person scrolls.
  const inDay = rows.find((r, i) => i > 0 && rows[i - 1].kind !== "day" && r.kind !== "day" && rows[i + 1]?.kind !== "day" && rows.slice(0, i).some((x) => x.kind === "day"));
  v.topKey = inDay.key;
  expect(v.stickyDay()).not.toBe(null);
  H.rec = []; draw(v, cx); calls = rec; H.rec = null;
  expect(idsOf(calls)).not.toContain("th-sticky-day");
  v.topKey = inDay.key;
  v.listWheel({ delta: { y: 40 } });
  expect(v.dayPillShown()).toBe(true);
  // (The stub list draws every item, which moves topKey to the first; the pane reads the day
  // before the list draws.)
  v.topKey = inDay.key;
  H.rec = []; draw(v, cx); calls = rec; H.rec = null;
  const ids = idsOf(calls);
  // In the floating top, drawn after the list's box, so it sits over the list.
  expect(ids.indexOf("th-sticky-day")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  expect(ids.indexOf("th-float")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  // 1.5 s after the last scroll the timer takes it away.
  v.scrollSeenAt = Date.now() - 1600;
  expect(v.dayPillShown()).toBe(false);
  // The Pinned view keeps the strip of its own above the list.
  v.view = "pinned";
  expect(v.floating()).toBe(false);
});

// ---- design-review picks (2026-11-11) -----------------------------------------------------

test("a pinned turn shows its pin number at the end of its line, as in the Pinned view", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  const k = keys();
  for (const i of [3, 1]) { v.sel = k[i]; v.action("pin", cx); }
  v.width = 545;
  const texts = (r) => { H.rec = []; v.item(theme, r, true, 200); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  const row = (key) => v.rows().find((r) => r.key === key && r.kind === "turn");
  // Pinned 3 then 1: numbered oldest first, so the list shows 1 and 2 beside the pin, like the column.
  expect(v.pinNumber(row(k[1]).turn)).toBe(1);
  expect(texts(row(k[1]))).toContain("1");
  expect(texts(row(k[3]))).toContain("2");
  expect(v.pinNumber(row(k[0]).turn)).toBe(null);
  expect(texts(row(k[0]))).not.toContain("1");
  // The open turn's line carries it too, and unpinning drops it.
  v.toggle(k[1], cx);
  const line = v.rows().find((r) => r.kind === "rhead" && r.key === `rhead:${k[1]}`);
  H.rec = []; v.partContent(theme, line, false); const hs = rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); H.rec = null;
  expect(hs).toContain("1");
  expect(v.lineText(line.turn)).toContain("[pin 1]");
  // Unpinning the first renumbers the other.
  v.sel = k[1]; v.action("pin", cx);
  expect(v.pinNumber(v.findTurn(k[3]))).toBe(1);
  expect(v.pinNumber(v.findTurn(k[1]))).toBe(null);
  draw(v, cx);
});

test("the first-run notice and the unsupported note name every agent Threads reads, Antigravity included", async () => {
  const g = new Threads();
  const cx = makeCx();
  H.state = { terminals: [], panes: [{ pane: "p9", tab: "A", terminal: null }], props: { overlay: "ov9" }, shared: {} };
  H.focusNow = { pane: "p9" };
  H.log = [];
  g.init(state.props, cx);
  cx.flush(10);
  const n = log.find((x) => x[0] === "notify")?.[1];
  expect(n.body).toBe("Focus a Claude Code, Codex, OpenCode, Pi, Cursor or Antigravity terminal first, then open Threads beside it.");
  // It says what could not be done, so Herdr's toast shows it as a warning.
  expect(n.level).toBe("warning");
  const src = readFileSync(join(modDir, "main.js"), "utf8");
  expect(src).toContain("Threads reads ${AGENT_NAMES.replace(");
  expect("Claude Code, Codex, OpenCode, Pi, Cursor or Antigravity".replace(/ or ([^ ]+)$/, " and $1")).toBe("Claude Code, Codex, OpenCode, Pi, Cursor and Antigravity");
});

test("the header shows the agent's state beside the badge: Working, Needs you, Done or Exited, and nothing it cannot know", async () => {
  // The header is drawn in the Pinned view; the list's floating top has a test of its own.
  const { HARNESS } = await import("../mods/agent-threads/harness.js");
  const { v, cx } = await pane(fixture("--only", "3"));
  v.width = 545;
  const word = () => v.agentStateNow()?.word ?? null;
  const ids = () => { H.rec = []; v.header(theme); const c = rec; H.rec = null; return c.filter((e) => e[0] === "id").map((e) => e[1]); };
  const strs = () => { H.rec = []; v.header(theme); const c = rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
  // Claude Code reports its status to Herdr.
  expect(v.current().turns.at(-1).done).toBe(true);
  state.terminals[0].status = "idle";
  expect(word()).toBe("Done");
  expect(strs()).toContain("Done");
  expect(ids()).toContain("th-state");
  state.terminals[0].status = "working";
  expect(word()).toBe("Working");
  state.terminals[0].status = "blocked";
  expect(word()).toBe("Needs you");
  expect(v.stateTip(v.agentStateNow())).toBe("Claude is waiting for you in the terminal");
  state.terminals[0].status = "idle";
  // The header text keeps its room: the layout counts the state's width.
  const withState = v.headerLayout().text;
  v.res = { ...v.res, ended: "exited" };
  expect(word()).toBe("Exited");
  v.res = { ...v.res, ended: null };
  // Under 440 px the word goes and a dot sits on the badge's corner; its tooltip says it.
  v.width = 380;
  expect(ids()).not.toContain("th-state");
  expect(ids()).toContain("th-state-dot");
  expect(v.badgeTip()).toMatch(/^Done: Claude finished its newest turn · click to go to the terminal \(t\) · Reading t4/);
  v.width = 545;
  expect(ids()).not.toContain("th-state-dot");
  expect(withState).toBeGreaterThan(100);
  // An agent that reports no status (Codex here): the transcript says only that the newest
  // turn ended. A running turn gets no word, even while Herdr says "working".
  v.agent = () => HARNESS.codex;
  state.terminals[0].status = "working";
  expect(word()).toBe("Done");
  expect(v.stateTip(v.agentStateNow())).toBe("Codex finished its newest turn. Codex reports no live status, so this is read from the transcript.");
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  apply(v.current(), { k: "p", o: "human", t: "One more change", ts: "2026-11-01T10:00:00.000Z" });
  expect(v.current().turns.at(-1).done).toBeFalsy();
  expect(word()).toBe(null);
  expect(ids()).not.toContain("th-state");
  state.terminals[0].status = "blocked";
  expect(word()).toBe(null);
  draw(v, cx);
  expect(JSON.parse(JSON.stringify(state.shared["threads.debug"].t4)).state).toBe(null);
});

test("a click on the header's state goes to the terminal as t does, and its tooltip says so; under 440 px the badge takes the click", async () => {
  const { v, cx } = await pane(fixture("--only", "3"));
  v.width = 545;
  state.terminals[0].status = "blocked";
  expect(v.agentStateNow().word).toBe("Needs you");
  const head = () => { H.rec = []; v.header(theme); const c = rec; H.rec = null; return c; };
  // The handler and tooltip a chain set after .id(id), before the next element's id.
  const after = (calls, id, name) => {
    const at = calls.findIndex((e) => e[0] === "id" && e[1] === id);
    if (at < 0) return null;
    const end = calls.findIndex((e, i) => i > at && e[0] === "id");
    return calls.slice(at, end < 0 ? undefined : end).find((e) => e[0] === name)?.at(-1) ?? null;
  };
  // The tooltip and the click are set before the chip's children, so look between its id and its dot.
  const chip = (calls, name) => {
    const at = calls.findIndex((e) => e[0] === "id" && e[1] === "th-state");
    return calls.slice(at, at + 14).find((e) => e[0] === name)?.at(-1) ?? null;
  };
  let h = head();
  expect(chip(h, "tooltip")).toBe("Claude is waiting for you in the terminal · click to go to the terminal (t)");
  expect(h.slice(h.findIndex((e) => e[0] === "id" && e[1] === "th-state")).slice(0, 14).some((e) => e[0] === "cursor_pointer")).toBe(true);
  const click = chip(h, "on_click");
  expect(typeof click).toBe("function");
  H.log = [];
  v.lastFocus = null;
  click({}, cx);
  expect(log.filter((e) => e[1] === "pane.focus")).toEqual([["run", "pane.focus", { pane: "p1" }]]);
  expect(v.toast.text).toBe("Focused t4 · Claude Code");
  draw(v, cx);
  expect(state.shared["threads.debug"].t4.lastFocus.args).toEqual({ pane: "p1" });
  // The same call as the t key.
  const byClick = { ...v.lastFocus, at: 0 };
  v.key(keyEv("t"), cx);
  expect({ ...v.lastFocus, at: 0 }).toEqual(byClick);
  // Under 440 px the dot sits on the badge's corner; the badge takes the click and says so.
  v.width = 380;
  h = head();
  expect(h.some((e) => e[0] === "id" && e[1] === "th-state")).toBe(false);
  expect(h.some((e) => e[0] === "id" && e[1] === "th-state-dot")).toBe(true);
  expect(v.badgeTip()).toMatch(/^Needs you: Claude is waiting for you in the terminal · click to go to the terminal \(t\) · Reading t4/);
  const badgeClick = after(h, "th-badge", "on_click");
  expect(typeof badgeClick).toBe("function");
  H.log = [];
  badgeClick({}, cx);
  expect(log.filter((e) => e[1] === "pane.focus")).toEqual([["run", "pane.focus", { pane: "p1" }]]);
  // With no state to show, the badge is only its tooltip.
  v.agentStateNow = () => null;
  expect(after(head(), "th-badge", "on_click")).toBe(null);
  expect(v.badgeTip()).not.toContain("click to go to the terminal");
});

test("the list's header has no pin button, so the session's title gets its room; a Pinned view keeps it", async () => {
  const { headerButtonWidth } = await import("../mods/agent-threads/ui.js");
  const { v, cx, keys } = await pinPane("--extra", "6", "--agents");
  v.sel = keys()[0];
  v.action("pin", cx);
  for (const width of [260, 300, 380, 440, 545, 640]) {
    v.width = width;
    expect(v.headerButtons().map((b) => b[0])).not.toContain("th-pin");
    H.rec = []; v.header(theme); const h = rec; H.rec = null;
    expect(h.some((e) => e[0] === "id" && e[1] === "th-pin")).toBe(false);
    draw(v, cx);
    expect(state.shared["threads.debug"].t4.headerButtons.some((b) => b.startsWith("th-pin|") || b.startsWith("th-pin:"))).toBe(false);
  }
  // The text's room: the pane less its padding, the badge (and state) and the buttons, with
  // no 24 px pin button and its 8 px gap among them.
  expect(headerButtonWidth(null) + 8).toBe(32);
  const room = () => {
    const L = v.headerLayout();
    return L.width - 20 - (L.badge + 8) - v.headerButtons().reduce((sum, b) => sum + headerButtonWidth(b[6]) + 8, 0);
  };
  const texts = {};
  for (const width of [380, 545]) {
    v.width = width;
    expect(v.headerLayout().text).toBe(room());
    texts[width] = v.headerLayout().text;
  }
  // Before, with the pin button: 119 at 380 px and 162 at 545 (where the state chip, now
  // 10 px wider for its hover fill, takes 10 of the 32 back). At 545 px the Jump to latest
  // button, now a pill below the list, gives its 24 px and 8 px gap to the text too.
  expect(texts).toEqual({ 380: 119 + 32, 545: 162 + 22 + 32 });
  // In a Pinned view every row is a pin, and a closed one has no pin of its own to click,
  // so the header keeps its pin button there, as Unpin for the selected pin.
  v.width = 380;
  v.setView("pinned");
  expect(v.headerButtons().find((b) => b[0] === "th-pin")?.[2]).toMatch(/^Unpin #\d+ \(p\)$/);
  v.setView("all");
});
