// bun test: the rail and a turn's work, on the render harness (test/render-harness.js): the
// rail's card and clicks, subagents, steps and the levels under them, the floating top, list
// offsets and the probe's share of a frame. Moved whole from render.test.js, in the order they
// had there; helpers that more than one render file uses are in test/render-shared.js.
import { test, expect } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { method, methodFilesText } from "./pane-files.js";
import { railDay, railSwell, RAIL } from "../mods/agent-threads/ui.js";

import {
  alphaForTest,
  closed,
  draw,
  drawRange,
  editors,
  fixture,
  H,
  handlerAfterId,
  hostReads,
  makeCx,
  overlays,
  pane,
  pinPane,
  railLook,
  rec,
  ROW,
  scripted,
  settleRows,
  setup,
  state,
  theme,
  Threads,
  views,
} from "./render-harness.js";
import {
  at,
  cardOf,
  longSession,
  settleCx,
  VIEW_TURN,
  viewer,
} from "./render-shared.js";

setup();

test("the rail card: a hovered tick shows the day, time and number, two lines of its prompt and three of its reply, beside it on the left", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  // The default pane at the reading width, or wider than the column.
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const ks = keys();
  let { ticks } = v.railTicks();
  // Each tick is the trigger of a Popup anchored on its right centre, so the card sits to its left.
  H.rec = []; v.railView(theme); let r = rec; H.rec = null;
  expect(r.filter((e) => e[0] === "Popup").length).toBe(ticks.length);
  expect(r.some((e) => e[0] === "anchor" && e[1] === "right_center")).toBe(true);
  expect(r.some((e) => e[0] === "id" && e[1] === "th-rail-card")).toBe(false);
  expect(r.some((e) => e[0] === "tooltip")).toBe(false);
  // Pointing at a tick opens its card; leaving it closes it.
  // The first hover report is the rail's own (it holds the window); then one per tick.
  const all = r.filter((e) => e[0] === "on_hover").map((e) => e[1]);
  expect(all.length).toBe(ticks.length + 1);
  const hovers = all.slice(1);
  all[0](true, cx);
  expect(v.railOn).toBe(true);
  all[0](false, cx);
  expect(v.railOn).toBe(false);
  hovers[1](true, cx);
  expect(v.railHover).toBe(ks[1]);
  H.rec = []; v.railView(theme); r = rec; H.rec = null;
  expect(r.some((e) => e[0] === "id" && e[1] === "th-rail-card")).toBe(true);
  const turn = v.findTurn(ks[1]);
  const c = v.railCard(ticks[1]);
  // The first line: the day leads (muted), then the time and the number (dim).
  expect(c.day).toBe(railDay(turn.ts));
  expect(c.rest).toMatch(new RegExp(`^\\d{1,2}:\\d\\d\\s[AP]M · #${turn.n}$`));
  expect(r).toContainEqual(["child", c.day]);
  expect(r).toContainEqual(["child", c.rest]);
  expect(c.body.length).toBeGreaterThan(0);
  expect(c.body.length).toBeLessThanOrEqual(2 * 46);
  // The reply on three lines at most, flattened, in the muted colour.
  expect(c.reply.length).toBeGreaterThan(0);
  expect(c.reply.length).toBeLessThanOrEqual(3 * 50);
  expect(c.reply).not.toMatch(/[*`#|]/);
  expect(r).toContainEqual(["child", c.reply]);
  expect(r.some((e) => e[0] === "w" && e[1] === 300)).toBe(true);
  // The peak: the hovered tick at its peak (24 px, 16 in this gutter under 40 px), its
  // neighbours less by the square of how near they are.
  const look = railLook(v.side());
  const ws = r.filter((e) => e[0] === "w").map((e) => e[1]);
  expect(look.peak).toBe(v.side() < 40 ? 16 : 24);
  expect(ws).toContain(look.peak);
  expect(ws).toContain(railSwell(look.mark, look.peak, v.railTicks().L.pitch));
  hovers[0](false, cx);
  expect(v.railHover).toBe(ks[1]);
  // Leaving the tick keeps the card 200 ms, so the pointer can cross to it; then it closes.
  cx.timers.length = 0;
  hovers[1](false, cx);
  expect(v.railHover).toBe(ks[1]);
  expect(cx.timers.map((x) => x.ms)).toEqual([200]);
  cx.timers[0].fn(cx);
  expect(v.railHover).toBe(null);
  // Another tick's hover before the wait ends cancels it.
  hovers[1](true, cx);
  cx.timers.length = 0;
  hovers[1](false, cx);
  hovers[2](true, cx);
  cx.timers[0].fn(cx);
  expect(v.railHover).toBe(ks[2]);
  // The pointer on the card keeps it: the wait finds the card hovered and leaves it open.
  v.railHover = ks[1];
  v.railCardOn = true;
  cx.timers.length = 0;
  hovers[1](false, cx);
  expect(cx.timers.length).toBe(0);
  expect(v.railHover).toBe(ks[1]);
  // The card's pin pins its turn; a second press unpins it.
  H.rec = []; v.railView(theme); const rc = rec; H.rec = null;
  const at = rc.findIndex((e) => e[0] === "id" && e[1] === "th-rail-card-pin");
  expect(at).toBeGreaterThan(-1);
  expect(rc.slice(at).find((e) => e[0] === "tooltip")[1]).toBe(`Pin #${turn.n} (p)`);
  const press = rc.slice(at).find((e) => e[0] === "on_click")[1];
  press({}, cx);
  expect(v.isPinnedTurn(turn)).toBe(true);
  press({}, cx);
  expect(v.isPinnedTurn(turn)).toBe(false);
  v.railCardOn = false;
  v.railHover = null;
  // The test command opens it by turn number, since the test window has no pointer.
  v.debug = true;
  v.action(`debugRailCard:${turn.n}`, cx);
  expect(v.railHover).toBe(ks[1]);
  v.action("debugRailCard:-", cx);
  expect(v.railHover).toBe(null);
  // A pinned turn says so; a tick that stands for several turns names the range.
  v.sel = ks[2];
  v.action("pin", cx);
  ({ ticks } = v.railTicks());
  expect(v.railCard(ticks[2]).pinned).toBe(true);
  expect(v.railCard(ticks[1]).pinned).toBe(false);
  // While a card is open, p pins the card's turn, not the selected one.
  v.railHover = ks[3];
  v.action("pin", cx);
  ({ ticks } = v.railTicks());
  expect(ticks[3].pinned).toBe(true);
  expect(ticks[2].pinned).toBe(true);
  v.railHover = null;
  // Rail side Left: the lane on the left edge, the card anchored on its left centre.
  v.prefs = { ...v.prefs, railSide: "left" };
  v.railHover = ks[1];
  H.rec = []; v.railView(theme); r = rec; H.rec = null;
  expect(r.some((e) => e[0] === "anchor" && e[1] === "left_center")).toBe(true);
  const lk = railLook(v.side());
  expect(r.some((e) => e[0] === "pl" && e[1] === RAIL.CARD_GAP + Math.max(0, lk.peak + lk.right - lk.lane))).toBe(true);
  expect(r).toContainEqual(["left", 0]);
  v.prefs = { ...v.prefs, railSide: "right" };
  v.railHover = null;
  // Every tick is one turn at any height: no tick stands for several.
  v.listH = 12;
  ({ ticks } = v.railTicks());
  expect(ticks.every((k) => k.turns.length === 1)).toBe(true);
});

test("the rail replaces the scrollbar: a tick per turn, on screen brighter, selected longer, pinned in accent; a click goes to the turn; a search dims misses", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  // The default pane at the reading width, or wider than the column.
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  // The task notification's row has no tick while Agent messages on the rail is off.
  const ks = keys().filter((k) => !v.findTurn(k).agent);
  expect(v.railShown()).toBe(true);
  let { L, ticks } = v.railTicks();
  expect(L.pitch).toBe(9);
  expect(ticks.map((k) => k.key)).toEqual(ks);
  // No scrollbar in the body any more, and the rail is drawn in it.
  H.rec = []; v.render(cx); const drawn = rec; H.rec = null;
  expect(drawn.some((e) => e[0] === "id" && e[1] === "th-rail")).toBe(true);
  expect(drawn.some((e) => e[0] === "id" && e[1] === "th-tick-0")).toBe(true);
  // The turns the list drew are on screen; the selected tick is longer, a pinned one accent.
  drawRange(v, 0, 3);
  ({ ticks } = v.railTicks());
  expect(ticks[0].inView).toBe(true);
  expect(ticks.at(-1).inView).toBe(false);
  v.sel = ks[1];
  v.action("pin", cx);
  v.sel = ks[2];
  ({ ticks } = v.railTicks());
  expect(ticks[1].pinned).toBe(true);
  expect(ticks[2].sel).toBe(true);
  H.rec = []; v.railView(theme); const r = rec; H.rec = null;
  expect(r.some((e) => e[0] === "w" && e[1] === railLook(v.side()).sel)).toBe(true);
  // The ticks take their size from the side gutter: in a 960 px pane the text sits well in,
  // so the ticks are 10 px (16 selected), 14 px in, in a 32 px lane.
  v.paneW = 960;
  draw(v, cx);
  expect(v.side()).toBeGreaterThan(56);
  H.rec = []; v.railView(theme); const wide = rec; H.rec = null;
  expect(wide.filter((e) => e[0] === "w").map((e) => e[1])).toEqual(expect.arrayContaining([32, 10, 16]));
  expect(wide.some((e) => e[0] === "right" && e[1] === 14)).toBe(true);
  expect(r.some((e) => e[0] === "bg" && e[1] === theme.accent)).toBe(true);
  // One-line tooltips: number, time, pinned, the prompt's start.
  expect(v.railTip(ticks[1])).toMatch(new RegExp(`^#${v.findTurn(ks[1]).n} · .+ · pinned · `));
  // A click selects the turn and brings it level with the tick: its first line at about the
  // tick's height (railTickY), the turn's top 18 px above that.
  v.follow = true;
  const tickY = v.railTickY(ks[0]);
  expect(tickY).toBeGreaterThan(0);
  expect(tickY).toBeLessThan(v.listH);
  v.railJump(ks[0], cx);
  expect(v.sel).toBe(ks[0]);
  expect(v.follow).toBe(false);
  expect(v.scrollTo).toEqual({ key: ks[0], how: "head", flash: true, at: Math.max(0, tickY - 18) });
  // A search keeps every tick and dims the ones it leaves out.
  const word = v.findTurn(ks[0]).prompt.split(/\s+/).find((w) => w.length > 5);
  v.query = word;
  v.rows();
  ({ ticks } = v.railTicks());
  expect(ticks.length).toBe(ks.length);
  expect(ticks.some((k) => k.miss)).toBe(true);
  expect(ticks[0].miss).toBe(false);
  v.query = "";
  // Not in the outline or the Pinned view.
  v.outline = true;
  expect(v.railShown()).toBe(false);
  v.outline = false;
  v.setView("pinned");
  expect(v.railShown()).toBe(false);
  v.setView("all");
});

test("subagents: their calls are a group of their own, Ran 3 subagents with the bot icon, apart from the commands", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Check the calendar code", ts: at(0) },
    { k: "u", n: "Bash" }, { k: "u", n: "Agent" }, { k: "u", n: "Agent" }, { k: "u", n: "Agent" }, { k: "u", n: "Bash" },
    { k: "t", t: "All three are back." }, { k: "d", ms: 132000, ts: at(3) },
  ]);
  const a = "0:1";
  v.sel = a;
  v.action("open", cx);
  v.click(`rhead:${a}`, cx);
  const grps = v.rows().filter((r) => r.kind === "grp" && r.key.startsWith(`gp:${a}:`));
  expect(grps.map((r) => v.rowDetail(r).replace(/^grp#\d+ /, ""))).toEqual(["Ran 1 command", "Ran 3 subagents", "Ran 1 command"]);
  const icons = (r) => { H.rec = []; v.partContent(theme, r); const c = rec; H.rec = null; return c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop()); };
  expect(icons(grps[1])[0]).toBe("bot.svg");
  expect(icons(grps[0])[0]).toBe("wrench.svg");
  // Opened, one row per subagent with the bot icon.
  v.click(grps[1].key, cx);
  const calls = v.rows().filter((r) => r.kind === "call" && r.key.startsWith(`cl:${a}:1:`));
  expect(calls.map((r) => r.name)).toEqual(["Agent", "Agent", "Agent"]);
  expect(icons(calls[0])).toContain("bot.svg");
  draw(v, cx);
  // A subagent started in the background has no time: its call ended at the launch. One that
  // ran in the foreground returned its report, so its time is the work's.
  const c = { inTs: "2026-11-01T09:00:00.000Z", outTs: "2026-11-01T09:00:02.000Z" };
  expect(v.callTook("Agent", { ...c, out: "Async agent launched successfully. agentId: a1" })).toBe("");
  expect(v.callTook("Agent", { ...c, out: "The range math is right." })).toBe("2s");
  expect(v.callTook("Bash", { ...c, out: "Async agent launched" })).toBe("2s");
});

test("subagents: the synthetic fixture's three Agent calls read as their own group", async () => {
  const { v } = await pane(fixture("--subagents"));
  const turn = v.current().turns.find((t) => t.prompt.startsWith("Review the calendar code"));
  expect(turn.steps.filter((x) => x.k === "group").map((g) => [g.calls, Boolean(g.agent)])).toEqual([
    [["Bash"], false], [["Agent", "Agent", "Agent"], true], [["Bash"], false],
  ]);
});

test("subagent states: the group line says how many work and failed, and each row has its mark, time and a model pill when it differs", async () => {
  const { v, cx } = await pane(fixture("--subagents"));
  const turn = v.current().turns.find((t) => t.prompt.startsWith("Review the calendar code"));
  const a = `0:${turn.n}`;
  v.sel = a;
  if (!v.open.has(a)) v.action("open", cx);
  v.click(`rhead:${a}`, cx);
  const grp = v.rows().find((r) => r.kind === "grp" && r.key.startsWith(`gp:${a}:`) && r.step.agent);
  // All back, one failed: past tense, the failed count, no working count.
  expect(v.rowDetail(grp).replace(/^grp#\d+ /, "")).toBe("Ran 3 subagents · 1 failed [failed]");
  // No "background updates" for the notifications that only settled them.
  expect(turn.followups).toBe(0);
  v.click(grp.key, cx);
  const calls = v.rows().filter((r) => r.kind === "call" && r.key.startsWith(`cl:${a}:${grp.gi}:`));
  expect(calls.map((r) => v.rowDetail(r).replace(/^call#\d+ /, "").replace(/ \[(open|closed)\]/, ""))).toEqual([
    "Agent · 48s [completed]", "Agent · 1m 01s [completed]", "Agent (sonnet 5.5) · 12s [failed]",
  ]);
  const icons = (r) => { H.rec = []; v.partContent(theme, r); const c = rec; H.rec = null; return c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop()); };
  expect(icons(calls[0])[0]).toBe("check.svg");
  expect(icons(calls[2])[0]).toBe("circle-x.svg");
  expect(icons(grp)[0]).toBe("circle-x.svg");
});

test("subagent states: still working after the reply, the line says so with the spinner; in an ended session they have no result", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Check the calendar code", ts: at(0) },
    { k: "u", n: "Agent", id: "toolu_a" }, { k: "r", id: "toolu_a", a: "a1", m: null, st: "async_launched" },
    { k: "u", n: "Agent", id: "toolu_b" }, { k: "r", id: "toolu_b", a: "a2", m: null, st: "async_launched" },
    { k: "t", t: "Two reviews are running; I will report back." }, { k: "d", ms: 9000, ts: at(1) },
    { k: "n", a: "a2", st: "stopped", ms: 4000 },
  ]);
  const a = "0:1";
  v.sel = a;
  v.action("open", cx);
  v.click(`rhead:${a}`, cx);
  const grp = () => v.rows().find((r) => r.kind === "grp" && r.step.agent);
  expect(v.rowDetail(grp()).replace(/^grp#\d+ /, "")).toBe("Running 2 subagents · 1 working");
  v.click(grp().key, cx);
  const calls = () => v.rows().filter((r) => r.kind === "call" && r.key.startsWith(`cl:${a}:`));
  expect(calls().map((r) => v.rowDetail(r).replace(/^call#\d+ /, "").replace(/ \[(open|closed)\]/, ""))).toEqual(["Agent [working]", "Agent · 4s [stopped]"]);
  // The terminal has ended: the one with no notification has no result on record.
  v.res.ended = true;
  expect(v.rowDetail(grp()).replace(/^grp#\d+ /, "")).toBe("Ran 2 subagents [open]");
  expect(v.rowDetail(calls()[0])).toContain("[no result]");
});

test("level 1 and 2: a click on an open turn's line opens it to its steps; a group opens to its calls; i opens the Turn card and nothing in the list; a stopped turn says how long it ran", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Fix the cart total", ts: at(0) },
    { k: "u", n: "Read" }, { k: "u", n: "Bash" }, { k: "u", n: "Bash" }, { k: "u", n: "Edit" },
    { k: "t", t: "Fixed the rounding." }, { k: "d", ms: 151000, ts: at(3) },
    { k: "p", o: "human", t: "And the tax line", ts: at(4) }, { k: "u", n: "Grep" }, { k: "i" },
    { k: "p", o: "human", t: "Try again", ts: at(6) }, { k: "t", t: "Done." }, { k: "d", ms: 900, ts: at(7) },
  ]);
  const a = "0:1";
  const kinds = (k = a) => v.rows().filter((r) => r.turn && `${r.si}:${r.turn.n}` === k).map((r) => r.kind);
  v.sel = a;
  v.action("open", cx);
  expect(v.open.has(a)).toBe(true);
  // Closed line: no level 1 parts, a right chevron.
  expect(kinds()).not.toContain("grp");
  const lineOf = () => { H.rec = []; v.partContent?.(theme, v.rows().find((r) => r.key === `rhead:${a}`)); const c = rec; H.rec = null; return c; };
  const svgs = (c) => c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  if (v.partContent) expect(svgs(lineOf())).toContain("chevron-right.svg");
  // A click on the line opens it: the step group, then straight into the reply.
  v.click(`rhead:${a}`, cx);
  expect(v.lineIsOpen(a, false)).toBe(true);
  const ks = kinds();
  expect(ks.indexOf("grp")).toBe(ks.indexOf("rhead") + 1);
  expect(ks.indexOf("md")).toBe(ks.indexOf("grp") + 1);
  expect(ks).not.toContain("stats");
  expect(ks).not.toContain("legend");
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:0`))).toBe("grp#1 Read 1 file, ran 2 commands and edited 1 file");
  // A click on the group opens it to one row per call (level 2), and closes it again.
  v.click(`gp:${a}:0`, cx);
  expect(v.rows().filter((r) => r.kind === "call" && r.key.startsWith(`cl:${a}:`)).map((r) => r.name)).toEqual(["Read", "Bash", "Bash", "Edit"]);
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:0`))).toMatch(/\[open\]$/);
  v.click(`gp:${a}:0`, cx);
  expect(kinds()).not.toContain("call");
  expect(v.rowDetail(v.rows().find((r) => r.key === `rhead:${a}`))).toMatch(/Worked for 2m 31s \[open\]/);
  if (v.partContent) expect(svgs(lineOf())).toContain("chevron-down.svg");
  // i opens the Turn card and changes nothing in the list.
  const open = kinds().join(",");
  v.action("legend", cx);
  expect(v.detailsOpen).toBe(true);
  expect(kinds().join(",")).toBe(open);
  v.action("legend", cx);
  expect(v.detailsOpen).toBe(false);
  // A second click closes the line.
  v.click(`rhead:${a}`, cx);
  expect(kinds()).not.toContain("grp");
  // i on a closed turn leaves it closed.
  const b = "0:3";
  v.sel = b;
  v.action("legend", cx);
  expect(v.open.has(b)).toBe(false);
  expect(v.lineIsOpen(b, false)).toBe(false);
  v.detailsOpen = false;
  // A stopped turn's line says so, in the blocked colour, with no icon.
  const stopped = v.findTurn("0:2");
  expect(stopped.interrupted).toBe(true);
  expect(v.workText(stopped)).toMatch(/^Stopped( after .+)?$/);
  H.rec = []; v.workLine(theme, stopped); const w = rec; H.rec = null;
  const i = w.findIndex((e) => e[0] === "child" && e[1] === v.workText(stopped));
  expect(w.slice(Math.max(0, i - 4), i).some((e) => e[0] === "text_color" && e[1] === theme.blocked)).toBe(true);
  expect(svgs(w)).toEqual(["chevron-right.svg"]);
  expect(v.workText(v.findTurn(a))).toBe("Worked for 2m 31s");
});

test("the running turn's line reads Working for and the clock, then what it has done so far", async () => {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Fix the cart total", ts: new Date(Date.now() - 48000).toISOString() }, { k: "u", n: "Bash" }]);
  v.statusNow = "working";
  const st = v.status;
  v.status = () => "working";
  H.rec = []; v.liveLine(theme, v.findTurn("0:1")); const c = rec; H.rec = null;
  v.status = st;
  const text = c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" ");
  expect(text).toMatch(/^Working for 0:4\d · 1 tool call so far$/);
  draw(v, cx);
});

test("steps: interim text between groups in order; → opens the turn, its line, then its groups; ← backs out a level at a time", async () => {
  const { v, cx } = await scripted([
    { k: "p", o: "human", t: "Fix the cart total", ts: at(0) },
    { k: "t", t: "Looking at the cart." }, { k: "u", n: "Read" }, { k: "u", n: "Grep" },
    { k: "t", t: "Found it. Running the tests." }, { k: "u", n: "Bash" },
    { k: "t", t: "Fixed the rounding." }, { k: "d", ms: 40000, ts: at(1) },
    { k: "p", o: "human", t: "Thanks", ts: at(2) }, { k: "t", t: "You're welcome." }, { k: "d", ms: 900, ts: at(3) },
  ]);
  const a = "0:1";
  const parts = () => v.rows().filter((r) => r.turn && `${r.si}:${r.turn.n}` === a).map((r) => r.kind);
  v.sel = a;
  // → on a closed turn opens it and its line.
  expect(v.action("deeper", cx)).toBe(true);
  expect(v.open.has(a)).toBe(true);
  const p1 = parts();
  const at1 = p1.indexOf("rhead");
  expect(p1.slice(at1, at1 + 5)).toEqual(["rhead", "itext", "grp", "itext", "grp"]);
  expect(p1).not.toContain("stats");
  const its = v.rows().filter((r) => r.kind === "itext" && r.key.startsWith(`it:${a}:`));
  expect(its.map((r) => r.src)).toEqual(["Looking at the cart.", "Found it. Running the tests."]);
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:1`))).toBe("grp#1 Read 1 file and searched 1 time");
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:3`))).toBe("grp#1 Ran 1 command");
  // The interim text is measured like the reply: it is in the probe until measured.
  expect(v.probeRows.some((r) => r.kind === "itext")).toBe(true);
  // → again opens every group; ← closes them, then the line, then the turn.
  v.action("deeper", cx);
  expect(parts().filter((k) => k === "call").length).toBe(3);
  v.action("shallower", cx);
  expect(parts()).not.toContain("call");
  expect(parts()).toContain("grp");
  // A closed group's line has the tool icon and no check: its calls are not read, so it
  // cannot know they passed.
  H.rec = []; v.partContent(theme, v.rows().find((r) => r.key === `gp:${a}:1`), false); const gl = rec; H.rec = null;
  const glyphs = gl.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  expect(glyphs).toContain("wrench.svg");
  expect(glyphs).not.toContain("check.svg");
  v.action("shallower", cx);
  expect(parts()).not.toContain("grp");
  expect(v.open.has(a)).toBe(true);
  v.action("shallower", cx);
  expect(v.open.has(a)).toBe(false);
  // A turn with no tool calls opens to its line and the reply.
  v.sel = "0:2";
  v.action("deeper", cx);
  const p2 = v.rows().filter((r) => r.turn && `${r.si}:${r.turn.n}` === "0:2").map((r) => r.kind);
  expect(p2).not.toContain("grp");
  expect(p2).not.toContain("stats");
  expect(v.lineIsOpen("0:2", false)).toBe(true);
  // Group and call rows are never a pin's reading place.
  const { NOT_A_PLACE } = await import("../mods/agent-threads/pins.js");
  for (const k of ["gp", "cl", "ws"]) expect(NOT_A_PLACE.has(k)).toBe(true);
  draw(v, cx);
});

test("a turn with hundreds of interim texts opens within Herdr's time: links and estimates are kept, new ones wait past the budget, the probe takes a few parts a frame", async () => {
  const steps = [];
  // Past 300 steps (STEP_MAX) the rest join the last group, so this is 150 texts.
  for (let i = 0; i < 300; i++) steps.push({ k: "t", t: `Step ${i} looks at ACME-${i}.\n\nThen the tests again.` }, { k: "u", n: "Read" });
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Refactor the cart", ts: at(0) }, ...steps, { k: "t", t: "Done." }, { k: "d", ms: 40000, ts: at(1) }]);
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://linear.app/acme/issue/ACME-$1" }] }));
  expect(v.links.length).toBe(1);
  let linked = 0;
  const linkOne = v.linkOne.bind(v);
  v.linkOne = (md) => { if (md.startsWith("Step ")) linked++; return linkOne(md); };
  const texts = () => v.rows().filter((r) => r.kind === "itext");
  // Out of time from the start of the draw: each text shows as written with a rough
  // height, and the next frame is asked for.
  v.shapeBudget = -1;
  v.sel = "0:1";
  v.action("deeper", cx);
  expect(texts().length).toBe(150);
  expect(linked).toBe(0);
  expect(texts().every((r) => r.links === 0 && r.md === r.src)).toBe(true);
  expect(v.mdHeights.map.size).toBe(0);
  expect(v.shapeLeft).toBeGreaterThan(0);
  cx.timers = [];
  v.render(cx);
  expect(cx.timers.some((x) => x.ms === 0)).toBe(true);
  // With time again, the next frame links and measures them, once.
  v.shapeBudget = 1e9;
  v.rowsKey = null;
  expect(texts().every((r) => r.links === 1 && r.md.includes("https://linear.app/acme/issue/ACME-"))).toBe(true);
  expect(linked).toBe(150);
  const known = v.mdHeights.map.size;
  expect(known).toBeGreaterThanOrEqual(150);
  // A rebuild of the rows (any other reason) runs neither again.
  v.rowsKey = null;
  texts();
  expect(linked).toBe(150);
  expect(v.mdHeights.map.size).toBe(known);
  // New link rules link them again.
  v.applyPrefs(JSON.stringify({ links: [{ name: "Issue", pattern: "\\bACME-(\\d+)\\b", url: "https://linear.example/ACME-$1" }] }));
  expect(texts().every((r) => r.md.includes("https://linear.example/ACME-"))).toBe(true);
  expect(linked).toBe(300);
  // The probe draws at most 16 parts in a frame, nearest the top of the pane first, and asks
  // for the next frame while parts are left.
  v.meas = new Map();
  v.probeTries = new Map();
  const top = v.baseIndex.get(texts()[75].key);
  v.topKey = texts()[75].key;
  const due = v.probeDue();
  expect(due.length).toBe(16);
  expect(v.probeLeft).toBeGreaterThan(0);
  expect(due.every(([r]) => Math.abs(v.baseIndex.get(r.key) - top) <= 32)).toBe(true);
  // The timer asked for before went with the list above.
  v.probeNext = false;
  cx.timers = [];
  v.render(cx);
  expect(cx.timers.some((x) => x.ms === 16)).toBe(true);
  draw(v, cx);
});

test("subagents open while the turn runs: their rows show without a press, the person's close stays, and the finished turn folds them into one line", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, s, cx } = await scripted([
    { k: "p", o: "human", t: "Review the calendar code", ts: at(0) },
    { k: "u", n: "Bash", id: "toolu_b" },
    { k: "u", n: "Agent", id: "toolu_a" }, { k: "r", id: "toolu_a", a: "a1", m: null, st: "async_launched" },
    { k: "u", n: "Agent", id: "toolu_c" }, { k: "r", id: "toolu_c", a: "a2", m: null, st: "async_launched" },
  ]);
  const a = "0:1";
  const st = v.status;
  v.status = () => "working";
  v.rowsKey = null;
  v.sel = null;
  // The turn's own row is first: "wrow", or "working" once a click selects it.
  const live = () => v.rows().filter((r) => r.turn && `${r.si}:${r.turn.n}` === a).map((r) => r.kind).slice(1);
  // The command group stays one line; the subagents' rows show, then Working….
  expect(live()).toEqual(["grp", "grp", "call", "call", "wspin"]);
  const grp = () => v.rows().find((r) => r.kind === "grp" && r.step.agent);
  expect(v.rowDetail(grp()).replace(/^grp#\d+ /, "")).toBe("Running 2 subagents · 2 working [open]");
  // One more starts: its row joins the block.
  apply(s, { k: "u", n: "Agent", id: "toolu_d" });
  s.version++;
  expect(live()).toEqual(["grp", "grp", "call", "call", "call", "wspin"]);
  // The person closes it: it stays closed while the turn runs.
  v.click(grp().key, cx);
  expect(live()).toEqual(["grp", "grp", "wspin"]);
  apply(s, { k: "n", a: "a1", st: "completed", ms: 3000 });
  s.version++;
  expect(live()).toEqual(["grp", "grp", "wspin"]);
  // Opened again by the person, and closed by ←.
  v.click(grp().key, cx);
  expect(live()).toContain("call");
  v.sel = a;
  v.shallower(cx);
  expect(live()).not.toContain("call");
  // Done: a finished turn's work is closed, and opened, its subagent block is one line.
  apply(s, { k: "t", t: "Started three reviews." });
  apply(s, { k: "d", ms: 9000, ts: at(1) });
  s.version++;
  v.status = st;
  v.rowsKey = null;
  // The person's choices above would stay; forget them to see the finished turn's default.
  v.groupTouched.clear();
  v.groupOpen.clear();
  v.sel = a;
  if (!v.open.has(a)) v.action("open", cx);
  v.click(`rhead:${a}`, cx);
  expect(live().filter((k) => k === "call")).toEqual([]);
  expect(v.rowDetail(grp())).not.toContain("[open]");
});

test("a running turn is open while it runs: its steps arrive in order, the group still running says so, Working… closes it; it closes when done unless the person chose", async () => {
  const { apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, s } = await scripted([
    { k: "p", o: "human", t: "Fix the cart total", ts: at(0) }, { k: "t", t: "Looking at the cart." }, { k: "u", n: "Read" }, { k: "u", n: "Bash" },
  ]);
  const a = "0:1";
  const st = v.status;
  v.status = () => "working";
  v.rowsKey = null;
  v.sel = null;
  const live = () => v.rows().filter((r) => r.turn && `${r.si}:${r.turn.n}` === a).map((r) => r.kind);
  expect(live()).toEqual(["wrow", "itext", "grp", "wspin"]);
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:1`))).toBe("grp#1 Reading 1 file and running 1 command");
  // Selecting the running turn swaps its row for the card, with the steps still after it.
  v.sel = a;
  expect(live()).toEqual(["working", "itext", "grp", "wspin"]);
  v.sel = null;
  // More text, then a call: the group before is done, a new one runs.
  apply(s, { k: "t", t: "Now the tests." });
  apply(s, { k: "u", n: "Bash" });
  s.version++;
  expect(live()).toEqual(["wrow", "itext", "grp", "itext", "grp", "wspin"]);
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:1`))).toBe("grp#1 Read 1 file and ran 1 command");
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:3`))).toBe("grp#1 Running 1 command");
  // Text after the last call: nothing runs, so no group says Running.
  apply(s, { k: "t", t: "Fixed." });
  s.version++;
  expect(v.rowDetail(v.rows().find((r) => r.key === `gp:${a}:3`))).toBe("grp#1 Ran 1 command");
  // Waiting for the person: no Working… line.
  v.status = () => "blocked";
  v.rowsKey = null;
  expect(live()).not.toContain("wspin");
  v.status = () => "working";
  // Done: the line closes, and the turn reads as a finished row.
  apply(s, { k: "d", ms: 48000, ts: at(1) });
  s.version++;
  v.status = st;
  v.rowsKey = null;
  expect(live()).toEqual(["turn"]);
  expect(v.lineIsOpen(a, false)).toBe(false);
  // A turn the person opened by hand while it ran stays open after; closed stays closed.
  const r2 = await scripted([{ k: "p", o: "human", t: "Again", ts: at(0) }, { k: "u", n: "Bash" }]);
  r2.v.status = () => "working";
  r2.v.sel = a;
  r2.v.action("shallower", r2.cx);
  expect(r2.v.lineIsOpen(a, true)).toBe(false);
  expect(r2.v.rows().filter((r) => r.turn).map((r) => r.kind)).toEqual(["working"]);
  r2.v.action("deeper", r2.cx);
  expect(r2.v.lineIsOpen(a, true)).toBe(true);
  apply(r2.s, { k: "t", t: "Done." });
  apply(r2.s, { k: "d", ms: 900, ts: at(1) });
  expect(r2.v.lineIsOpen(a, false)).toBe(true);
});

test("level 3: an open group reads its calls from the transcript, in memory; a call opens to its output; a failed call is red; → and ← reach it", async () => {
  // A small synthetic Claude Code transcript: a command with 30 lines of output, a failed
  // command, then a group of one read.
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000c.jsonl");
  const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
  const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content, s, err = false) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: err }] } });
  const long = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const lines = [use("toolu_a1", "Bash", { command: "bun test cart" }, 1), res("toolu_a1", long, 3),
    use("toolu_a2", "Bash", { command: "bun run lint" }, 4), res("toolu_a2", "lint: 2 errors", 5, true),
    use("toolu_a3", "Read", { file_path: "src/cart.ts" }, 7), res("toolu_a3", "export const total = 1;", 7)];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000c", file);
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_a1" }, { k: "u", n: "Bash", id: "toolu_a2" },
    { k: "t", t: "Lint failed; reading the file." }, { k: "u", n: "Read", id: "toolu_a3" },
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const a = "0:1";
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  v.sel = a;
  v.action("deeper", cx);
  // Nothing is read while the groups are closed.
  await settled();
  expect(v.calls.size).toBe(0);
  const detail = (k) => v.rowDetail(v.rows().find((r) => r.key === k));
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Ran 2 commands");
  // → opens the groups: their calls are read, each row shows what it ran and how long it took.
  v.action("deeper", cx);
  await settled();
  expect([...v.calls.keys()].sort()).toEqual(["toolu_a1", "toolu_a2", "toolu_a3"].map((id) => `${file}#${id}`));
  expect(detail(`cl:${a}:0:0`)).toBe("call#1 bun test cart · 2s [closed]");
  expect(detail(`cl:${a}:0:1`)).toBe("call#1 bun run lint · 1s [failed] [closed]");
  // A failed call marks its group too, in the blocked colour.
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Ran 2 commands · 1 failed [failed] [open]");
  H.rec = []; v.partContent?.(theme, v.rows().find((r) => r.key === `cl:${a}:0:1`)); const c1 = rec; H.rec = null;
  if (v.partContent) {
    expect(c1.some((e) => e[0] === "svg" && String(e[1]).endsWith("circle-x.svg"))).toBe(true);
    expect(c1.some((e) => e[0] === "text_color" && e[1] === theme.blocked)).toBe(true);
  }
  // A group of one, open, is the call's own row, with no group line over it.
  expect(v.rows().some((r) => r.key === `gp:${a}:2`)).toBe(false);
  expect(detail(`cl:${a}:2:0`)).toBe("call#1 one src/cart.ts · <0.1s [closed]");
  // A click on a call opens its output: its lines wrap, in a box 12 rows tall that does not
  // scroll (the lines run on, cut, at their full height), and Show all under it is its own
  // list item.
  v.click(`cl:${a}:0:0`, cx);
  expect(detail(`co:${a}:0:0`)).toMatch(/^cout#1 ok lines 30\/30 plain h\d+ \| line 1 ⏎ line 2 ⏎ line 3$/);
  const box = v.rows().find((r) => r.key === `co:${a}:0:0`);
  expect(box).toMatchObject({ rows: 30, shown: 12 });
  expect(v.height(box)).toBe(8 * 2 + 2 + 12 * 16 + 4);
  H.rec = []; v.partContent(theme, box, false); const bc = rec; H.rec = null;
  expect(bc.some((e) => ["overflow_scroll", "overflow_x_scroll", "overflow_y_scrollbar", "whitespace_nowrap"].includes(e[0]))).toBe(false);
  expect(bc.some((e) => e[0] === "h" && e[1] === 30 * 16)).toBe(true);
  const all = v.rows().find((r) => r.key === `oa:${a}:0:0`);
  expect(all).toMatchObject({ kind: "oall", left: 18, all: false });
  expect(v.height(all)).toBe(26);
  H.rec = []; v.partContent(theme, all, false); const ac = rec; H.rec = null;
  expect(ac.some((e) => e[0] === "child" && e[1] === "Show all · 18 more rows")).toBe(true);
  // A click on the box only selects its turn.
  v.click(`co:${a}:0:0`, cx);
  expect(detail(`co:${a}:0:0`)).toMatch(/lines 30\/30/);
  expect(v.rows().find((r) => r.key === `co:${a}:0:0`).shown).toBe(12);
  // Show all shows every row in place; Show less goes back to 12.
  v.click(`oa:${a}:0:0`, cx);
  const opened = v.rows().find((r) => r.key === `co:${a}:0:0`);
  expect(opened.shown).toBe(30);
  expect(v.height(opened)).toBe(8 * 2 + 2 + 30 * 16 + 4);
  expect(v.rows().find((r) => r.key === `oa:${a}:0:0`)).toMatchObject({ all: true });
  v.click(`oa:${a}:0:0`, cx);
  expect(v.rows().find((r) => r.key === `co:${a}:0:0`).shown).toBe(12);
  // → opens every call's output; ← closes the outputs, then the groups.
  v.action("deeper", cx);
  expect(v.rows().filter((r) => r.kind === "cout").length).toBe(3);
  expect(detail(`co:${a}:0:1`)).toMatch(/^cout#1 ok lines 1\/1 plain h\d+ \| lint: 2 errors$/);
  // The read file has a known extension: between frames its output gets a read-only editor
  // that colours it as js and wraps; plain text stays plain.
  const before = editors.length;
  draw(v, cx);
  cx.flush(0);
  draw(v, cx);
  const ed = editors.slice(before).find((e) => e.opts.language === "js");
  expect(ed?.opts).toMatchObject({ readonly: true, soft_wrap: true, value: "export const total = 1;" });
  expect(detail(`co:${a}:2:0`)).toMatch(/ editor js h\d+/);
  expect(detail(`co:${a}:0:1`)).toMatch(/ plain h\d+/);
  v.action("shallower", cx);
  expect(v.rows().some((r) => r.kind === "cout")).toBe(false);
  expect(v.rows().some((r) => r.kind === "call")).toBe(true);
  v.action("shallower", cx);
  expect(v.rows().some((r) => r.kind === "call")).toBe(false);
  // The reads are kept in memory only: nothing was written beside the transcript.
  expect(readdirSync(dir)).toEqual(["00000000-0000-4000-8000-00000000000c.jsonl"]);
  // Agents whose calls are not read yet keep level 2: no output, and a click only selects.
  const { NOT_A_PLACE } = await import("../mods/agent-threads/pins.js");
  expect(NOT_A_PLACE.has("co")).toBe(true);
  draw(v, cx);
});

test("level 3: an OpenCode shell call that exits 1 is failed, in 1.x and 2.x; exit 0 and no exit code are not", async () => {
  // OpenCode's shell tool ("bash" in 1.x, "shell" in 2.x) completes whatever its command exits
  // with and keeps the exit code in state.metadata.exit. Synthetic databases, made-up words.
  const { Database } = await import("bun:sqlite");
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
  const ts = (s) => new Date(T0 + s * 1000).toISOString();
  const SID = "ses_000001";
  const calls = [["call_000001", { exit: 1 }, "No such file"], ["call_000002", { exit: 0 }, "gadget"], ["call_000003", {}, "stopped"]];
  const build = (version, shell) => {
    const dir = mkdtempSync(join(tmpdir(), "threads-calls-oc-"));
    const path = join(dir, "opencode.db");
    const db = new Database(path);
    if (version === "1.x") {
      db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
      db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
      db.run("create table part (id text primary key, message_id text, session_id text, data text)");
      db.run("insert into message values ('msg_000001', ?, ?, ?)", [SID, T0, JSON.stringify({ role: "user" })]);
      db.run("insert into message values ('msg_000002', ?, ?, ?)", [SID, T0 + 1000, JSON.stringify({ role: "assistant", parentID: "msg_000001", finish: "stop", time: { created: T0 + 1000, completed: T0 + 9000 } })]);
      calls.forEach(([id, metadata, output], i) => db.run("insert into part values (?, 'msg_000002', ?, ?)", [`prt_00000${i + 1}`, SID,
        JSON.stringify({ type: "tool", tool: shell, callID: id, state: { status: "completed", input: { command: "cat gadget.txt" }, output, metadata, time: { start: T0 + (i + 1) * 1000, end: T0 + (i + 2) * 1000 } } })]));
    } else {
      db.run(`create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text,
        time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)`);
      db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
      db.run("insert into session_message values ('msg_000001', ?, 'user', 1, ?, ?, ?)", [SID, T0, T0, JSON.stringify({ text: "Read the gadget" })]);
      db.run("insert into session_message values ('msg_000002', ?, 'assistant', 2, ?, ?, ?)", [SID, T0 + 1000, T0 + 1000, JSON.stringify({ time: { created: T0 + 1000, completed: T0 + 9000 },
        content: calls.map(([id, metadata, output], i) => ({ type: "tool", id, name: shell, state: { status: "completed", input: { command: "cat gadget.txt" }, content: [{ type: "text", text: output }], metadata }, time: { created: T0 + (i + 1) * 1000, completed: T0 + (i + 2) * 1000 } })) })]);
    }
    db.close();
    return `${path}#${SID}`;
  };
  for (const [version, shell] of [["1.x", "bash"], ["2.x", "shell"]]) {
    const file = build(version, shell);
    const { v, cx } = await pane(fixture("--only", "1"));
    const s = newSession(SID, file);
    for (const e of [{ k: "p", o: "human", t: "Read the gadget", ts: ts(0) }, ...calls.map(([id]) => ({ k: "u", n: shell, id })),
      { k: "t", t: "No gadget." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
    s.loaded = true;
    v.sessions = [s];
    cx.pending = [];
    const a = "0:1";
    const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
    v.sel = a;
    v.action("deeper", cx);
    await settled();
    v.action("deeper", cx);
    await settled();
    const detail = (k) => v.rowDetail(v.rows().find((r) => r.key === k));
    expect([version, detail(`cl:${a}:0:0`)]).toEqual([version, "call#1 cat gadget.txt · 1s [failed] [closed]"]);
    expect([version, detail(`cl:${a}:0:1`)]).toEqual([version, "call#1 cat gadget.txt · 1s [closed]"]);
    expect([version, detail(`cl:${a}:0:2`)]).toEqual([version, "call#1 cat gadget.txt · 1s [closed]"]);
    expect([version, detail(`gp:${a}:0`)]).toEqual([version, "grp#1 Ran 3 commands · 1 failed [failed] [open]"]);
    draw(v, cx);
  }
});

test("level 3: an OpenCode call that is not the shell is not failed by an exit code in its metadata, in 1.x and 2.x; status error still is", async () => {
  // Only the shell tool's exit code says a call failed; any other tool is read by its status.
  // Synthetic databases, made-up words.
  const { Database } = await import("bun:sqlite");
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
  const ts = (s) => new Date(T0 + s * 1000).toISOString();
  const SID = "ses_000001";
  const calls = [["call_000001", "completed", { exit: 1 }, "plum"], ["call_000002", "completed", {}, "pear"], ["call_000003", "error", {}, null]];
  const build = (version) => {
    const dir = mkdtempSync(join(tmpdir(), "threads-calls-oc-"));
    const path = join(dir, "opencode.db");
    const db = new Database(path);
    if (version === "1.x") {
      db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
      db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
      db.run("create table part (id text primary key, message_id text, session_id text, data text)");
      db.run("insert into message values ('msg_000001', ?, ?, ?)", [SID, T0, JSON.stringify({ role: "user" })]);
      db.run("insert into message values ('msg_000002', ?, ?, ?)", [SID, T0 + 1000, JSON.stringify({ role: "assistant", parentID: "msg_000001", finish: "stop", time: { created: T0 + 1000, completed: T0 + 9000 } })]);
      calls.forEach(([id, status, metadata, output], i) => db.run("insert into part values (?, 'msg_000002', ?, ?)", [`prt_00000${i + 1}`, SID,
        JSON.stringify({ type: "tool", tool: "read", callID: id, state: { status, input: { filePath: "fruit.txt" }, ...(output == null ? { error: "File not found: fruit.txt" } : { output }), metadata, time: { start: T0 + (i + 1) * 1000, end: T0 + (i + 2) * 1000 } } })]));
    } else {
      db.run(`create table session_v2 (id text primary key, project_id text, parent_id text, directory text, title text,
        time_created integer, time_updated integer, time_archived integer, time_busy integer, time_idle integer)`);
      db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
      db.run("insert into session_message values ('msg_000001', ?, 'user', 1, ?, ?, ?)", [SID, T0, T0, JSON.stringify({ text: "Read the fruit" })]);
      db.run("insert into session_message values ('msg_000002', ?, 'assistant', 2, ?, ?, ?)", [SID, T0 + 1000, T0 + 1000, JSON.stringify({ time: { created: T0 + 1000, completed: T0 + 9000 },
        content: calls.map(([id, status, metadata, output], i) => ({ type: "tool", id, name: "read", state: { status, input: { filePath: "fruit.txt" },
          ...(output == null ? { error: { type: "unknown", message: "File not found: fruit.txt" } } : { content: [{ type: "text", text: output }] }), metadata },
          time: { created: T0 + (i + 1) * 1000, completed: T0 + (i + 2) * 1000 } })) })]);
    }
    db.close();
    return `${path}#${SID}`;
  };
  for (const version of ["1.x", "2.x"]) {
    const file = build(version);
    const { v, cx } = await pane(fixture("--only", "1"));
    const s = newSession(SID, file);
    for (const e of [{ k: "p", o: "human", t: "Read the fruit", ts: ts(0) }, ...calls.map(([id]) => ({ k: "u", n: "read", id })),
      { k: "t", t: "No fruit." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
    s.loaded = true;
    v.sessions = [s];
    cx.pending = [];
    const a = "0:1";
    const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
    v.sel = a;
    v.action("deeper", cx);
    await settled();
    v.action("deeper", cx);
    await settled();
    const detail = (k) => v.rowDetail(v.rows().find((r) => r.key === k));
    expect([version, detail(`cl:${a}:0:0`)]).toEqual([version, "call#1 fruit.txt · 1s [closed]"]);
    expect([version, detail(`cl:${a}:0:1`)]).toEqual([version, "call#1 fruit.txt · 1s [closed]"]);
    expect([version, detail(`cl:${a}:0:2`)]).toEqual([version, "call#1 fruit.txt · 1s [failed] [closed]"]);
    expect([version, detail(`gp:${a}:0`)]).toEqual([version, "grp#1 Read 3 files · 1 failed [failed] [open]"]);
    draw(v, cx);
  }
});

test("level 3: an Antigravity call whose step is still RUNNING shows no result, not a finished call with the running note as its output", async () => {
  // agy writes a call's GENERIC step as RUNNING while it runs, and a stopped turn keeps it so;
  // the call's result is that step once it is DONE or ERROR. Synthetic transcript, made-up words.
  const { mkdirSync } = await import("node:fs");
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const ID = "00000000-0000-4000-8000-000000000098";
  const dir = join(mkdtempSync(join(tmpdir(), "threads-calls-agy-")), "brain", ID, ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "transcript_full.jsonl");
  const ts = (s) => `2026-01-05T15:07:${String(s).padStart(2, "0")}Z`;
  writeFileSync(file, `${[
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: ts(0), content: "<USER_REQUEST>\nSort the widgets\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: ts(1),
      tool_calls: [{ name: "run_command", args: { CommandLine: "wc -l widgets.txt" } }, { name: "run_command", args: { CommandLine: "sort widgets.txt" } }] },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: ts(3), content: `Created At: ${ts(1)}\nCompleted At: ${ts(3)}\nCommand output:\n3 widgets.txt` },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "RUNNING", created_at: ts(8), content: `Created At: ${ts(3)}\nTool is running as a background task with task id: task-000001` },
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  const a = "0:1";
  const rows = async (done) => {
    const { v, cx } = await pane(fixture("--only", "1"));
    const s = newSession(ID, file);
    for (const e of [{ k: "p", o: "human", t: "Sort the widgets", ts: ts(0) },
      { k: "u", n: "run_command", id: "s1.0" }, { k: "u", n: "run_command", id: "s1.1" }, ...(done ? [{ k: "d", ms: 9000, ts: ts(9) }] : [])]) apply(s, e);
    s.loaded = true;
    v.sessions = [s];
    cx.pending = [];
    const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
    v.sel = a;
    v.action("deeper", cx);
    await settled();
    v.action("deeper", cx);
    await settled();
    v.toggleCall(`${a}:0:0`);
    v.toggleCall(`${a}:0:1`);
    await settled();
    const out = v.rows().filter((r) => /^(gp|cl|co):/.test(r.key ?? "")).map((r) => [r.key, v.rowDetail(r)]);
    draw(v, cx);
    return out;
  };
  // A stopped turn: the group claims no check, and the call has no time and no output. Before,
  // the group read "[ok]", the call "· 7s" (to the step's created_at), and its output was the
  // running note.
  expect(await rows(true)).toEqual([
    [`gp:${a}:0`, "grp#1 Ran 2 commands [open]"],
    [`cl:${a}:0:0`, "call#1 wc -l widgets.txt · 2s [open]"],
    [`co:${a}:0:0`, "cout#1 ok lines 2/2 plain h54 | Command output: ⏎ 3 widgets.txt"],
    [`cl:${a}:0:1`, "call#1 sort widgets.txt [open]"],
    [`co:${a}:0:1`, "cout#1 ok lines 0/0 plain h38"],
  ]);
  // A turn still going: the group names the call that runs, which has no time yet.
  expect((await rows(false)).filter(([k]) => !k.startsWith("co:"))).toEqual([
    [`gp:${a}:0`, "grp#1 Running 2 commands · sort widgets.txt [open]"],
    [`cl:${a}:0:0`, "call#1 wc -l widgets.txt · 2s [closed]"],
    [`cl:${a}:0:1`, "call#1 sort widgets.txt [closed]"],
  ]);
});

test("level 3: an Antigravity FAILED step is failed and shows its error; a step rewritten from ERROR to DONE shows as DONE; a PENDING one shows no result", async () => {
  // Synthetic transcript, made-up words.
  const { mkdirSync } = await import("node:fs");
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const ID = "00000000-0000-4000-8000-000000000099";
  const dir = join(mkdtempSync(join(tmpdir(), "threads-calls-agy-")), "brain", ID, ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "transcript_full.jsonl");
  const ts = (s) => `2026-01-05T15:07:${String(s).padStart(2, "0")}Z`;
  const run = (CommandLine) => ({ name: "run_command", args: { CommandLine } });
  writeFileSync(file, `${[
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: ts(0), content: "<USER_REQUEST>\nSort the widgets\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: ts(1), tool_calls: [run("sort gadget.txt"), run("sort widgets.txt"), run("wc -l widgets.txt")] },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "FAILED", created_at: ts(2), error: "no such file: gadget.txt", content: `Created At: ${ts(1)}\nCompleted At: ${ts(2)}` },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "ERROR", created_at: ts(3), error: "busy", content: `Created At: ${ts(2)}\nCompleted At: ${ts(3)}\nEncountered error in step execution: busy` },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: ts(5), content: `Created At: ${ts(2)}\nCompleted At: ${ts(5)}\nCommand output:\nsorted` },
    { step_index: 4, source: "MODEL", type: "GENERIC", status: "PENDING", created_at: ts(8), content: `Created At: ${ts(5)}\nWaiting for approval` },
  ].map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession(ID, file);
  for (const e of [{ k: "p", o: "human", t: "Sort the widgets", ts: ts(0) },
    { k: "u", n: "run_command", id: "s1.0" }, { k: "u", n: "run_command", id: "s1.1" }, { k: "u", n: "run_command", id: "s1.2" }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const a = "0:1";
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  v.sel = a;
  v.action("deeper", cx);
  await settled();
  v.action("deeper", cx);
  await settled();
  for (const c of [0, 1, 2]) v.toggleCall(`${a}:0:${c}`);
  await settled();
  expect(v.rows().filter((r) => /^(gp|cl|co):/.test(r.key ?? "")).map((r) => [r.key, v.rowDetail(r)])).toEqual([
    [`gp:${a}:0`, "grp#1 Ran 3 commands · 1 failed [failed] [open]"],
    [`cl:${a}:0:0`, "call#1 sort gadget.txt · 1s [failed] [open]"],
    [`co:${a}:0:0`, "cout#1 ok lines 1/1 plain h38 | no such file: gadget.txt"],
    [`cl:${a}:0:1`, "call#1 sort widgets.txt · 4s [open]"],
    [`co:${a}:0:1`, "cout#1 ok lines 2/2 plain h54 | Command output: ⏎ sorted"],
    [`cl:${a}:0:2`, "call#1 wc -l widgets.txt [open]"],
    [`co:${a}:0:2`, "cout#1 ok lines 0/0 plain h38"],
  ]);
  draw(v, cx);
});

test("level 3: a group claims no check or red mark until its calls are read; once read it keeps the check, or the red mark and how many failed", async () => {
  // Two groups: one with a failed command, one where every call worked.
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000e.jsonl");
  const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
  const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content, s, err = false) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: err }] } });
  const lines = [use("toolu_e1", "Bash", { command: "bun test" }, 1), res("toolu_e1", "ok", 2),
    use("toolu_e2", "Bash", { command: "bun run lint" }, 3), res("toolu_e2", "lint: 2 errors", 4, true),
    use("toolu_e3", "Bash", { command: "bun run lint --fix" }, 5), res("toolu_e3", "fixed", 6),
    use("toolu_e4", "Bash", { command: "bun run lint" }, 7), res("toolu_e4", "clean", 8)];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000e", file);
  for (const e of [{ k: "p", o: "human", t: "Fix the lint", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_e1" }, { k: "u", n: "Bash", id: "toolu_e2" },
    { k: "t", t: "Lint failed; fixing it." }, { k: "u", n: "Bash", id: "toolu_e3" }, { k: "u", n: "Bash", id: "toolu_e4" },
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const a = "0:1";
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  const detail = (k) => v.rowDetail(v.rows().find((r) => r.key === k));
  const icons = (k) => {
    H.rec = []; v.partContent?.(theme, v.rows().find((r) => r.key === k)); const c = rec; H.rec = null;
    return { svgs: c.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop()), red: c.some((e) => e[0] === "text_color" && e[1] === theme.blocked), text: c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]) };
  };
  v.sel = a;
  v.action("deeper", cx);
  await settled();
  // Not read yet: the tool icon and "Ran N commands", with no check and nothing red.
  expect(v.calls.size).toBe(0);
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Ran 2 commands");
  expect(detail(`gp:${a}:2`)).toBe("grp#1 Ran 2 commands");
  if (v.partContent) {
    for (const k of [`gp:${a}:0`, `gp:${a}:2`]) {
      const g = icons(k);
      expect(g.svgs).toContain("wrench.svg");
      expect(g.svgs).not.toContain("check.svg");
      expect(g.svgs).not.toContain("circle-x.svg");
      expect(g.red).toBe(false);
    }
  }
  // Opened, the calls are read: the failed group has the red mark and "1 failed", the other a check.
  v.action("deeper", cx);
  await settled();
  expect(v.calls.size).toBe(4);
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Ran 2 commands · 1 failed [failed] [open]");
  expect(detail(`gp:${a}:2`)).toBe("grp#1 Ran 2 commands [ok] [open]");
  // Closed again, they keep it while the calls stay in memory.
  v.action("shallower", cx);
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Ran 2 commands · 1 failed [failed]");
  expect(detail(`gp:${a}:2`)).toBe("grp#1 Ran 2 commands [ok]");
  if (v.partContent) {
    const f = icons(`gp:${a}:0`);
    expect(f.svgs).toContain("circle-x.svg");
    expect(f.red).toBe(true);
    expect(f.text).toContain("· 1 failed");
    const ok = icons(`gp:${a}:2`);
    expect(ok.svgs).toContain("check.svg");
    expect(ok.svgs).not.toContain("wrench.svg");
    expect(ok.red).toBe(false);
  }
});

test("level 3 while a turn runs: the running group names what runs now; an open call read before its output reads it again once the session grows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-calls-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000d.jsonl");
  // One base time for every stamp: taken from the clock at each call, the 19 s between the
  // call and its output grew by however long the test took between the two, and a slow run
  // read 20 s.
  const t0 = Date.now() - 60000;
  const ts = (s) => new Date(t0 + s * 1000).toISOString();
  const use = { type: "assistant", timestamp: ts(1), message: { id: "msg_b1", role: "assistant", content: [{ type: "tool_use", id: "toolu_b1", name: "Bash", input: { command: "bun run e2e" } }] } };
  writeFileSync(file, `${JSON.stringify(use)}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000d", file);
  apply(s, { k: "p", o: "human", t: "Run the e2e suite", ts: ts(0) });
  apply(s, { k: "u", n: "Bash", id: "toolu_b1" });
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  v.statusNow = "working";
  v.status = () => "working";
  const a = "0:1";
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  await settled();
  const detail = (k) => v.rowDetail(v.rows().find((r) => r.key === k));
  // The running turn's line is open: its group says it runs, and what, from the file's end.
  expect(detail(`gp:${a}:0`)).toBe("grp#1 Running 1 command · bun run e2e");
  // Opened, the group of one is its call's row, still running, with no output yet.
  v.click(`gp:${a}:0`, cx);
  await settled();
  expect(detail(`cl:${a}:0:0`)).toBe("call#1 one bun run e2e [closed]");
  v.click(`cl:${a}:0:0`, cx);
  await settled();
  expect(detail(`co:${a}:0:0`)).toMatch(/^cout#1 ok running lines 0\/0 /);
  // Its box says so, not "No output".
  expect(v.rows().find((r) => r.key === `co:${a}:0:0`).going).toBe(true);
  // The output arrives: once the session grows, the open call is read again.
  const res = { type: "user", timestamp: ts(20), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b1", content: "12 passed" }] } };
  writeFileSync(file, `${JSON.stringify(use)}\n${JSON.stringify(res)}\n`);
  s.version = (s.version ?? 0) + 1;
  await settled();
  expect(detail(`cl:${a}:0:0`)).toBe("call#1 one bun run e2e · 19s [open]");
  expect(detail(`co:${a}:0:0`)).toMatch(/^cout#1 ok lines 1\/1 plain h\d+ \| 12 passed$/);
  draw(v, cx);
});

test("the floating top: no header row, the state top left at every width, icons only with the pointer or the keyboard, the rest in settings", async () => {
  const { v, cx } = await pane(fixture("--extra", "30"));
  v.width = 545;
  v.listH = 400;
  v.h.is_focused = () => false;
  state.terminals[0].status = "idle";
  draw(v, cx);
  expect(v.floating()).toBe(true);
  const drawn = () => { H.rec = []; v.render(cx); const c = rec; H.rec = null; return c; };
  const idsOf = (calls) => calls.filter((e) => e[0] === "id").map((e) => e[1]);
  let ids = idsOf(drawn());
  // No header row: no badge and no header text. The state is there, and no icons at rest.
  expect(ids).not.toContain("th-badge");
  expect(ids).toContain("th-state");
  expect(ids).not.toContain("th-search");
  expect(ids).not.toContain("th-settings");
  // The floating top is drawn after the list's box, so it sits over the list.
  expect(ids.indexOf("th-float")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  // The list starts TOP_BAND down, so its first row is not under the state.
  expect(v.rows()[0].kind).toBe("gap");
  expect(v.rows()[0].h).toBe(32);
  // The state keeps its word under 440 px too (the header put a dot on the badge there).
  v.width = 380;
  const strs = (calls) => calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  let calls = drawn();
  expect(idsOf(calls)).toContain("th-state");
  expect(strs(calls)).toContain("Done");
  v.width = 545;
  // Its tooltip names the terminal and session, as the badge's did, and a click goes to the terminal.
  const at = calls.findIndex((e) => e[0] === "id" && e[1] === "th-state");
  const tip = calls.slice(at, at + 14).find((e) => e[0] === "tooltip")?.[1];
  expect(tip).toMatch(/^Claude finished its newest turn · click to go to the terminal \(t\) · .*Reading t4 · session /);
  // The pointer in the pane, or the keyboard in the panel: search, the Trajectory, pinned and settings, in that order.
  v.paneHover = true;
  ids = idsOf(drawn());
  expect(["th-search", "th-traj", "th-pinned", "th-settings"].map((id) => ids.indexOf(id)).every((x, i, a) => x > 0 && (i === 0 || x > a[i - 1]))).toBe(true);
  expect(v.floatButtons().map((b) => [b[0], b[1], b[2].split(" (")[0]])).toEqual([["th-search", "search", "Search"], ["th-traj", "list", "Open the Inspector beside the Chat"], ["th-pinned", "pin", "Open the Pinned column beside Threads"], ["th-settings", "sliders-horizontal", "Settings"]]);
  v.paneHover = false;
  v.h.is_focused = () => true;
  expect(idsOf(drawn())).toContain("th-settings");
  v.h.is_focused = () => false;
  // Settings open: a card over the list, not in its flow (the list does not move). Its foot
  // holds the version line, not the chat's agent, counts and title (the owner, 2026-11-19:
  // the version belongs at the bottom of the settings, the chat's stats somewhere else).
  v.settingsOpen = true;
  calls = drawn();
  ids = idsOf(calls);
  expect(ids).not.toContain("th-top");
  expect(ids.indexOf("th-set-card")).toBeGreaterThan(ids.indexOf("threads-listbox"));
  expect(ids).not.toContain("th-about");
  expect(ids.indexOf("th-set-version")).toBeGreaterThan(ids.indexOf("th-set-foot"));
  // The turn count is in the status line at the pane's foot, not in the card.
  expect(strs(cardOf(v)).some((x) => /^\d+ turns/.test(x))).toBe(false);
  v.settingsOpen = false;
  // A search field opens under the band too.
  v.filtering = true;
  ids = idsOf(drawn());
  expect(ids.indexOf("th-search-field")).toBeGreaterThan(ids.indexOf("th-top"));
  v.filtering = false;
  // The Pinned view keeps its header and has no floating top.
  v.view = "pinned";
  ids = idsOf(drawn());
  expect(ids).not.toContain("th-float");
  expect(ids).toContain("th-pinned-heading");
});

test("the floating top's fade is painted as a gradient where Herdr can, and in steps of alpha before that", async () => {
  const { v } = await pane(fixture("--only", "3"));
  const calls = () => { H.rec = []; v.fadeLayer(theme); const c = rec; H.rec = null; return c; };
  // The test stubs have no PathBuilder: the steps.
  expect(calls().some((e) => e[0] === "id" && e[1] === "th-fade-steps")).toBe(true);
  expect(method("fadeLayer")?.text).toContain("bg.linear_gradient(180, bg.stop(t.background, 55), bg.stop(alpha(t.background, 0), 100))");
});

test("a scroll to a closed turn with pasted images lands on its tiles, the item over its row", async () => {
  const { v, cx } = await pane(fixture("--extra", "6", "--images"));
  v.width = 545;
  v.listH = 400;
  draw(v, cx);
  const two = v.current().turns.find((t) => t.images.length === 2);
  const key = `0:${two.n}`;
  const rows = v.rows();
  const tiles = rows.findIndex((r) => r.key === `imgs:${key}`);
  expect(rows[tiles + 1].key).toBe(key);
  for (const how of ["land", "head"]) {
    const scrolled = [];
    v.scroll = { scroll_to_item: (i, h) => scrolled.push([i, h]), scroll_to_bottom() {} };
    v.scrollTo = { key, how };
    cx.timers = [];
    draw(v, cx);
    cx.flush();
    // The tiles' top just under the floating top (landExact when no earlier item fits).
    const minTop = v.floating() ? 32 : 0;
    expect(v.landed).toMatchObject({ key: `imgs:${key}`, y: minTop });
    expect(scrolled.at(-1)).toEqual([v.landed.j, "top"]);
    expect(v.slotsMemo.slice(v.landed.j, tiles).reduce((x, n) => x + n, 0) - (v.landed.lift ?? 0)).toBe(minTop);
  }
});

test("level 3 lines draw paths from the terminal's working folder, or from ~, and only the drawing changes", async () => {
  const { v } = await pane(fixture("--only", "1"));
  v.res = { ...v.res, cwd: "/home/test/acme-web" };
  expect(v.short("Read /home/test/acme-web/src/admin/export.ts")).toBe("Read src/admin/export.ts");
  expect(v.short("/home/test/notes/a.md")).toBe("~/notes/a.md");
  // Pinned to a transcript (no folder from the search): the terminal's own folder.
  v.res = { ...v.res, cwd: null };
  const term = state.terminals.find((x) => x.address === v.terminal);
  const was = term.cwd;
  term.cwd = "/home/test/acme-web";
  expect(v.short("/home/test/acme-web/src/a.ts")).toBe("src/a.ts");
  term.cwd = null;
  expect(v.short("/home/test/acme-web/src/a.ts")).toBe("~/acme-web/src/a.ts");
  term.cwd = was;
  // The call line, the group's current call and each output line go through it; the
  // transcript and the call entries keep the full text.
  // Read from the pane's methods, in whichever file each is written (test/pane-files.js).
  const src = methodFilesText();
  expect(src).toContain("wrapCap(this.short(callText(r.name, c?.input))");
  expect(src).toContain("current: last?.input ? this.short(callText(");
  expect(src).toContain(".child(this.short(lines.slice(");
});

// Herdr stops a draw that runs past its time (about 50 ms on an M-series Mac) and shows "This
// view could not be re-rendered" until a draw fits. In a session of 2,000 turns every draw
// came near that, so one click more went over.
test("draw time: a session of 2,000 turns draws well inside Herdr's time, and reads Herdr's state a few times a draw", { timeout: 120000 }, async () => {
  const { v, cx } = await pane(fixture("--extra", "2000"));
  expect(v.current().turns.length).toBeGreaterThan(2000);
  v.width = 560; v.rootH = 1100; v.listH = 1000;
  v.debug = false;
  const turns = v.current().turns;
  for (const t of turns.slice(-4, -1)) { const k = `0:${t.n}`; v.open.add(k); v.lineOpen.add(k); v.lineTouched.add(k); }
  v.sel = `0:${turns.at(-1).n}`;
  // Frames until every row is shaped and every part measured, as Herdr's next frames do.
  for (let i = 0; i < 30; i++) {
    v.render(cx);
    if (!(v.shapeLeft > 0) && !(v.probeLeft > 0)) break;
    if (v.shapeLeft > 0) v.rowsKey = null;
  }
  // Herdr's reads, per draw with nothing changed: none per turn. (Here the list draws all of
  // its rows; before the fix this was over 4,000 reads of the settings and 6,000 of panes.)
  for (const k in hostReads) hostReads[k] = 0;
  v.render(cx);
  expect(hostReads.settings).toBeLessThan(100);
  expect(hostReads.panes + hostReads.terminals).toBeLessThan(100);
  // Time, against shares of Herdr's 50 ms: a draw with nothing changed under a fifth, a draw
  // that rebuilds the rows under a half. bun runs this faster than Herdr does, so these are
  // generous; the reads above are the exact check. The best of up to 60 draws, ended by the
  // first under the limit: a busy machine gets under it in some draw, a slow draw in none.
  // The list draws the rows of one screen at its end, as Herdr does.
  H.listWindow = (n) => ({ start: Math.max(0, n - 14), end: n });
  const best = (limit, fn) => { let b = Infinity; for (let i = 0; i < 60 && !(b < limit); i++) { const a = performance.now(); fn(); b = Math.min(b, performance.now() - a); } return b; };
  const still = best(10, () => v.render(cx));
  const rebuild = best(25, () => { v.rowsKey = null; v.render(cx); });
  H.listWindow = null;
  expect(still).toBeLessThan(10);
  expect(rebuild).toBeLessThan(25);
});

test("a reply's table may run wider than the reading line, centred on it, up to the pane less its gutters, open or closed", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  v.paneW = 1400;
  draw(v, cx);
  const keys = v.turnKeys(v.rows());
  const key = keys.at(-2);
  const turn = v.findTurn(key);
  const table = [
    "| Region | Service | Current | Target | Owner and rotation | Notes for the change window |",
    "|---|---|---|---|---|---|",
    "| us-east-1 | checkout-api | 4.12.3 | 4.13.0 | Payments platform, rotation A | Drain traffic through the canary pool first |",
  ].join("\n");
  turn.after = [`Here is the plan:\n\n${table}\n\nWhich region first?`];
  v.unshape(turn);
  v.rowsKey = null;
  draw(v, cx);
  const extraOf = (row) => v.tableExtra(row);
  // Closed: the turn's reply draws its table as a block of its own, wider by extra, half of
  // it on each side.
  let rows = v.rows();
  const closed = rows.find((r) => r.kind === "turn" && r.key === key);
  const extra = extraOf(closed);
  expect(v.pw()).toBeGreaterThan(v.width);
  expect(extra).toBeGreaterThan(0);
  expect(extra % 2).toBe(0);
  // Never past the pane: half fits beside the column on each side, less the gutter.
  // Clear of the rail's lane too, on both sides.
  const lane = v.railShown() ? 32 : 0;
  expect(v.railShown()).toBe(true);
  expect(extra / 2).toBeLessThanOrEqual(v.colLeft() - lane);
  expect(v.colLeft() + ROW.PAD_X + v.prose() + extra / 2).toBeLessThanOrEqual(v.pw() - ROW.PAD_X - lane);
  let at = rows.indexOf(closed);
  H.rec = [];
  v.listItems(theme, rows, rows.map(() => 400), { start: at, end: at + 1 }, true, false);
  let drawn = rec;
  H.rec = null;
  expect(drawn).toContainEqual(["w", v.prose() + extra]);
  expect(drawn).toContainEqual(["ml", -extra / 2]);
  // The item is wider by extra and padded by half on each side, so its other parts stay put.
  expect(drawn).toContainEqual(["max_w", v.width + extra]);
  expect(drawn).toContainEqual(["px", extra / 2]);
  // Open: the table is an item of its own, drawn the same way.
  v.open.add(key);
  v.rowsKey = null;
  draw(v, cx);
  rows = v.rows();
  const md = rows.filter((r) => r.kind === "md" && r.key.startsWith(`md:${key}:`));
  expect(md.map((r) => Boolean(r.table))).toEqual([false, true, false]);
  expect(md[1].src).toBe(table);
  expect(extraOf(md[1])).toBe(extra);
  expect(extraOf(md[0])).toBe(0);
  at = rows.indexOf(md[1]);
  H.rec = [];
  v.listItems(theme, rows, rows.map(() => 400), { start: at, end: at + 1 }, true, false);
  drawn = rec;
  H.rec = null;
  expect(drawn).toContainEqual(["w", v.prose() + extra]);
  expect(v.partSig(md[1])).toContain(`|t${extra}`);
  // A pane no wider than the column leaves the table on the reading line.
  v.paneW = v.width;
  expect(extraOf(md[1])).toBe(0);
});

test("the rail's window: 9 px a tick in a long session, at most 540 px, following the list, faded ends, dots for a pin or the running turn past an end", async () => {
  const { v, cx, keys } = await pinPane("--only", "150", "--gap", "600");
  v.listH = 900;
  draw(v, cx);
  const ks = keys();
  expect(ks.length).toBe(150);
  // Pin an early turn, then follow the newest turn: the window rests at the end.
  v.sel = ks[5];
  v.action("pin", cx);
  v.sel = ks.at(-1);
  v.follow = true;
  let w = v.railTicks();
  expect(w.cut).toBe(true);
  expect(w.ticks.length).toBeLessThanOrEqual(58);
  expect(w.ticks.at(-1).key).toBe(ks.at(-1));
  expect(w.ticks.every((k) => k.turns.length === 1)).toBe(true);
  // The top end is cut, so its three ticks fade; the bottom is the real last turn.
  expect(w.ticks.slice(0, 3).map((k) => k.fade)).toEqual([0.25, 0.5, 0.75]);
  expect(w.ticks.at(-1).fade).toBe(1);
  // The pin above the window shows as a dot there.
  expect(w.dotTop).toEqual({ i: 5, live: false });
  expect(w.dotBottom).toBe(null);
  // Only the window's ticks are drawn, with a row at each end.
  H.rec = []; v.railView(theme); const r = rec; H.rec = null;
  expect(r.filter((e) => e[0] === "id" && String(e[1]).startsWith("th-tick-") && !String(e[1]).startsWith("th-tick-card")).length).toBe(w.ticks.length);
  expect(r).toContainEqual(["id", "th-rail-up"]);
  // Each mark slides a change of width over 90 ms, natively (no timer in the mod).
  expect(r.filter((e) => e[0] === "transition" && e[1] === "width").length).toBe(w.ticks.length);
  expect(r).toContainEqual(["transition", "width", { duration: 90, easing: "ease-out" }]);
  expect(r).toContainEqual(["tooltip", `Pinned #${v.findTurn(ks[5]).n} above`]);
  // A press on the dot brings the pin into the window, and the list stays.
  const scroll = v.scrollTo;
  v.railReveal(5, cx);
  w = v.railTicks();
  expect(w.ticks.some((k) => k.i === 5)).toBe(true);
  expect(v.scrollTo).toBe(scroll);
  // It stays there until the list moves; then the window follows the list again.
  v.follow = false;
  drawRange(v, 100, 106);
  v.viewRange = [100, 106];
  w = v.railTicks();
  expect(w.ticks.some((k) => k.i === 5)).toBe(false);
  const on = w.ticks.filter((k) => k.inView).map((k) => k.i);
  expect(on.length).toBeGreaterThan(0);
  expect(Math.min(...on) - w.top).toBeGreaterThanOrEqual(RAIL.SPARE);
  // While the pointer is on the rail, the window holds where it is.
  const top = w.top;
  v.railOn = true;
  v.viewRange = [0, 4];
  expect(v.railTicks().top).toBe(top);
  v.railOn = false;
  expect(v.railTicks().top).toBe(0);
});

test("the wheel on the rail moves its window a tick at a time and stops there, so the list stays; the pointer on the card holds it too", async () => {
  const { v, cx, keys } = await pinPane("--only", "150", "--gap", "600");
  v.listH = 900;
  draw(v, cx);
  const ks = keys();
  v.sel = ks.at(-1);
  v.follow = true;
  const w = v.railTicks();
  const top = w.top;
  let stopped = 0;
  const wcx = { ...cx, stop_propagation() { stopped++; }, notify() {} };
  // The rail's handler is the one after its hover report.
  H.rec = []; v.railView(theme); const r = rec; H.rec = null;
  const wheel = r.find((e) => e[0] === "on_scroll_wheel")[1];
  // 9 px of upward travel is one tick earlier; 4 px is not yet one, and the rest carries.
  wheel({ delta: { x: 0, y: 4 }, touch_phase: "moved" }, wcx);
  expect(v.railTicks().top).toBe(top);
  wheel({ delta: { x: 0, y: 5 }, touch_phase: "moved" }, wcx);
  expect(v.railOn).toBe(true);
  expect(v.railTicks().top).toBe(top - 1);
  wheel({ delta: { x: 0, y: 27 }, touch_phase: "moved" }, wcx);
  expect(v.railTicks().top).toBe(top - 4);
  // A wheel that counts lines: a line a tick, down towards later turns.
  wheel({ delta: { x: 0, y: -40 }, delta_lines: { x: 0, y: -2 }, touch_phase: "moved" }, wcx);
  expect(v.railTicks().top).toBe(top - 2);
  expect(stopped).toBe(4);
  // The list did not move or stop following.
  expect(v.follow).toBe(true);
  // It never goes past either end.
  wheel({ delta: { x: 0, y: 9000 }, touch_phase: "moved" }, wcx);
  expect(v.railTicks().top).toBe(0);
  wheel({ delta: { x: 0, y: -9000 }, touch_phase: "moved" }, wcx);
  expect(v.railTicks().top).toBe(top);
  // Off the rail the window follows the list again.
  v.railOn = false;
  wheel({ delta: { x: 0, y: 90 }, touch_phase: "moved" }, wcx);
  v.railOn = false;
  expect(v.railTicks().top).toBe(top);
  // The pointer on a card holds the window, and the tick's hover leaving does not close it.
  v.railHover = ks[140];
  v.railCardOn = true;
  wheel({ delta: { x: 0, y: 90 }, touch_phase: "moved" }, wcx);
  v.railOn = false;
  expect(v.railTicks().top).toBe(top - 10);
  v.railCardOn = false;
  expect(v.railTicks().top).toBe(top);
  // A short session has nothing to move: the wheel goes on to the list.
  const short = await pinPane("--extra", "6");
  short.v.listH = 600;
  draw(short.v, short.cx);
  short.v.railTicks();
  stopped = 0;
  short.v.railWheel({ delta: { x: 0, y: 30 }, touch_phase: "moved" }, wcx);
  expect(stopped).toBe(0);
});

// The owner's choice A and B, 16 Nov: nothing inside the list scrolls on its own, since Herdr
// passes the wheel on to the list after an inner box uses it and a row cannot stop it. Code,
// a call's command and a tool's output wrap; a tall code block and a long output show their
// start and Show all, a list item of its own; an output longer than the panel holds opens in
// a viewer outside the list, whose output scrolls on its own and holds the wheel.
test("no list row scrolls on its own: code and commands wrap, Show all opens the rest in place, a long output opens a viewer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-inner-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000d.jsonl");
  const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
  const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content, s) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false }] } });
  const longCmd = `cd ~/acme-web && ${"bun run build --filter=packages/checkout && ".repeat(14)}bun test`;
  const huge = Array.from({ length: 500 }, (_, i) => `ok ${i + 1} cart total rounds once`).join("\n");
  const lines = [use("toolu_b1", "Bash", { command: longCmd }, 1), res("toolu_b1", huge, 3),
    use("toolu_b2", "Bash", { command: "bun run lint" }, 4), res("toolu_b2", "a\nb\nc", 5)];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000d", file);
  const code = Array.from({ length: 30 }, (_, i) => `export const step${i} = ${i};`).join("\n");
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_b1" }, { k: "u", n: "Bash", id: "toolu_b2" },
    { k: "t", t: `Done.\n\n\`\`\`js\n${code}\n\`\`\`` }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const a = "0:1";
  const settled = async () => { for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); } };
  v.sel = a;
  v.toggle(a, cx);
  v.action("deeper", cx);
  await settled();
  v.action("deeper", cx);
  await settled();
  v.click(`cl:${a}:0:0`, cx);
  v.click(`cl:${a}:0:1`, cx);
  await settled();
  const rows = v.rows();
  const drawn = (r) => { H.rec = []; v.partContent(theme, r, false); const d = rec; H.rec = null; return d; };
  const scrolling = (d) => d.some(([n, x]) => ["overflow_scroll", "overflow_x_scroll", "overflow_y_scroll", "overflow_y_scrollbar", "overflow_x_scrollbar"].includes(n) || (n === "scrollable" && x === true));
  // Every row, everything open: no scrolling box, and no handler.
  for (const r of rows) {
    const d = drawn(r);
    expect([r.key, scrolling(d)]).toEqual([r.key, false]);
    expect([r.key, d.filter(([n]) => /^on_/.test(n)).map(([n]) => n)]).toEqual([r.key, []]);
  }
  // The long command wraps, up to 6 lines, its row as tall as its lines; the short one is one line.
  const long = rows.find((r) => r.kind === "call" && r.id === "toolu_b1");
  const sh = v.callShape(long);
  expect(sh.rows).toBe(6);
  expect(sh.text.endsWith("…")).toBe(true);
  expect(v.height(long)).toBe((long.one ? 4 + 22 : 20) + 5 * 16);
  const short = rows.find((r) => r.kind === "call" && r.id === "toolu_b2");
  expect(v.callShape(short).rows).toBe(1);
  expect(v.height(short)).toBe(short.one ? 4 + 22 : 20);
  // The 500-line output is more than the panel holds (400 lines): 12 rows, then a link to
  // open all of it in a viewer.
  const big = rows.find((r) => r.kind === "cout" && r.id === "toolu_b1");
  expect(big.shown).toBe(12);
  const link = rows.find((r) => r.kind === "oall" && r.id === "toolu_b1");
  expect(link).toMatchObject({ view: true, total: 500 });
  expect(drawn(link).some(([n, x]) => n === "child" && x === "Open all 500 lines in a viewer")).toBe(true);
  // The 3-line output needs no Show all.
  expect(rows.some((r) => r.kind === "oall" && r.id === "toolu_b2")).toBe(false);
  // The 30-line code block: 12 rows in view, the editor at its full height inside, then Show all.
  const box = rows.find((r) => r.kind === "code");
  expect(box).toMatchObject({ rows: 30, shown: 12, more: true });
  const bd = drawn(box);
  expect(bd.some(([n, x]) => n === "h" && x === 12 * 20 + 16)).toBe(true);
  expect(bd.some(([n, x]) => n === "h" && x === 30 * 20 + 16)).toBe(true);
  expect(bd.some(([n, x]) => n === "h" && x === 12 * 20 + 6)).toBe(true); // the clip ends at row 12
  const more = rows.find((r) => r.kind === "codeall");
  expect(drawn(more).some(([n, x]) => n === "child" && x === "Show all · 18 more rows")).toBe(true);
  v.click(more.key, cx);
  expect(v.rows().find((r) => r.key === box.key)).toMatchObject({ shown: 30, all: true });
  expect(v.height(v.rows().find((r) => r.key === box.key))).toBe(30 * 20 + 16);
  v.click(more.key, cx);
  expect(v.rows().find((r) => r.key === box.key).shown).toBe(12);
  // The link opens the output viewer outside the list.
  overlays.length = 0;
  v.click(link.key, cx);
  expect(overlays).toHaveLength(1);
  expect(overlays[0]).toMatchObject({ mod: "agent-threads", kind: "dialog", props: { output: { title: "#1 · Bash", lines: 500, total: 500 } } });
  expect(overlays[0].props.output.text).toBe(huge);
  // The viewer: the call, its line count, all of it in a read-only editor that wraps and numbers
  // its lines, in a box that holds the wheel; Esc closes it.
  H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov9", output: overlays[0].props.output } };
  const g = new Threads();
  const gcx = makeCx();
  const before = editors.length;
  g.init(state.props, gcx);
  expect(editors.slice(before).at(-1).opts).toMatchObject({ readonly: true, soft_wrap: true, line_numbers: true, value: huge });
  H.rec = []; g.render(gcx); const gd = rec; H.rec = null;
  const texts = gd.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  expect(texts).toContain("#1 · Bash");
  expect(texts).toContain("500 lines");
  expect(handlerAfterId(gd, "th-output-body", "on_scroll_wheel")).toBeTruthy();
  let stopped = false;
  handlerAfterId(gd, "th-output-body", "on_scroll_wheel")({}, { ...gcx, stop_propagation: () => { stopped = true; } });
  expect(stopped).toBe(true);
  handlerAfterId(gd, "th-output", "on_key_down")({ key: "escape" }, gcx);
  expect(closed).toContain("ov9");
  expect(() => g.close()).not.toThrow();
});

test("a rail click lands the turn level with its tick, clear of the floating top; a narrow pane hides the rail", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const ks = keys();
  expect(v.railShown()).toBe(true);
  // The ticks are centred in the list's box, so the middle one is near the middle.
  const mid = ks[Math.floor(ks.length / 2)];
  expect(Math.abs(v.railTickY(mid) - 300)).toBeLessThan(60);
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]), scroll_to_bottom() {} };
  v.railJump(mid, cx);
  const want = v.scrollTo.at;
  draw(v, cx);
  cx.flush();
  const rows = v.rows();
  const slots = v.slotsMemo;
  const head = rows.findIndex((r) => r.key === mid);
  const [j, how] = scrolled.at(-1);
  // Where the turn's top lands: under the items from j, or centred.
  const y = how === "center" ? (600 - slots[head]) / 2 : slots.slice(j, head).reduce((x, n) => x + n, 0);
  expect(y).toBeGreaterThanOrEqual(32);
  const best = Math.min(...[0, ...Array.from({ length: head }, (_, k) => slots.slice(head - 1 - k, head).reduce((x, n) => x + n, 0))]
    .filter((z) => z >= 32 && z + Math.min(slots[head], 48) <= 600).map((z) => Math.abs(z - want)));
  expect(Math.abs(y - want)).toBeLessThanOrEqual(best);
  // A pane too narrow for a whole 70 character line beside the rail's gutter hides the rail: 549 px at 14 px text.
  const { railMinPane } = await import("../mods/agent-threads/ui.js");
  expect(v.prefs.textSize).toBe(14);
  expect(railMinPane(14)).toBe(549);
  v.paneW = 548;
  expect(v.railShown()).toBe(false);
  v.paneW = 549;
  expect(v.railShown()).toBe(true);
  // The default pane at the reading width (573 px) keeps it.
  v.paneW = 573;
  expect(v.railShown()).toBe(true);
});

// The owner's fault on PR 73, 16 Nov: a click on a tick whose turn had a tall turn above it,
// and was itself taller than the pane, put the turn at the very top with its first lines
// under the top row. The list can only put an item's top at its top edge, and no earlier item
// started near the tick; the turn now lands level with it (landExact, one frame of lift).
test("a rail click lands a tall turn level with its tick when the turn above it is tall too", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.paneW = 675;
  v.listH = 1000;
  draw(v, cx);
  const ks = keys();
  const mid = ks[Math.floor(ks.length / 2)];
  const prev = ks[ks.indexOf(mid) - 1];
  // Both turns are long: a 30-line prompt each, and the one above with a long reply.
  for (const k of [prev, mid]) {
    const turn = v.findTurn(k);
    turn.prompt = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of the long paste about the checkout total`).join("\n");
    v.unshape(turn);
  }
  v.rowsKey = null;
  draw(v, cx);
  let rows = v.rows();
  let slots = v.slotsMemo;
  const head = rows.findIndex((r) => r.key === mid);
  const want = Math.round(Math.max(32, v.railTickY(mid) - 8 - 10));
  // The case: the item above is taller than the room over the tick, and the turn is taller
  // than the pane, so no item's top lands within a line of the tick.
  expect(slots[head - 1]).toBeGreaterThan(want + 22);
  expect(slots[head]).toBeGreaterThan(1000 - want);
  const scrolled = [];
  v.scroll = { scroll_to_item: (i, how) => scrolled.push([i, how]), scroll_to_bottom() {} };
  cx.timers = [];
  v.railJump(mid, cx);
  draw(v, cx);
  expect(v.landed).toMatchObject({ key: mid, y: want, how: "top" });
  const { j, lift } = v.landed;
  expect(j).toBe(head - 1);
  expect(lift).toBe(slots[head - 1] - want);
  // The scroll to the earlier item comes with its lift on the first row, for that frame.
  const first = slots[0];
  cx.flush(48);
  expect(scrolled.at(-1)).toEqual([j, "top"]);
  expect(v.landLift).toBe(lift);
  draw(v, cx);
  expect(v.slotsMemo[0]).toBe(first + lift);
  // The list kept its offset in px (top of item j plus lift): with the lift gone, the turn's
  // top is want px down, the end of the turn above over it.
  cx.flush(120);
  expect(v.landLift).toBe(0);
  draw(v, cx);
  rows = v.rows();
  slots = v.slotsMemo;
  expect(slots[0]).toBe(first);
  const offset = slots.slice(0, j).reduce((x, n) => x + n, 0) + lift;
  const top = slots.slice(0, head).reduce((x, n) => x + n, 0);
  expect(top - offset).toBe(want);
});

test("listOffset: a scroll lands as Herdr lands it, the list's ends hold it, and the rows drawn put right a scroll the pane missed", async () => {
  const { listOffset } = await import("../mods/agent-threads/ui.js");
  // Five rows of 100 px in a list 250 px tall: tops 0 to 400, the end at 500.
  const pre = [0, 100, 200, 300, 400, 500];
  const H = 250;
  expect(listOffset(pre, 150, H, null, -1)).toBe(150);
  // The end: its bottom at the bottom edge.
  expect(listOffset(pre, 0, H, { end: true }, -1)).toBe(250);
  // scroll_to_bottom is the near edge for the last row: with a last row taller than the list
  // and its top above the top edge, Herdr puts its top there, short of the end.
  expect(listOffset([0, 100, 700], 0, H, { end: true }, -1)).toBe(450);
  expect(listOffset([0, 100, 700], 300, H, { end: true }, -1)).toBe(100);
  // To the near edge: row 3 below the view goes to the bottom edge, row 1 above it to the top
  // edge, row 2 on screen stays where it is.
  expect(listOffset(pre, 0, H, { i: 3, how: "top" }, -1)).toBe(150);
  expect(listOffset(pre, 180, H, { i: 1, how: "top" }, -1)).toBe(100);
  expect(listOffset(pre, 150, H, { i: 2, how: "top" }, -1)).toBe(150);
  // Row 2's middle at the list's middle.
  expect(listOffset(pre, 0, H, { i: 2, how: "center" }, -1)).toBe(125);
  // A row the list does not have asks nothing.
  expect(listOffset(pre, 150, H, { i: 5, how: "top" }, -1)).toBe(150);
  expect(listOffset(pre, 150, H, { i: -1, how: "top" }, -1)).toBe(150);
  // Held to the list: not above its start, not past its end, 0 in a list the pane holds.
  expect(listOffset(pre, -40, H, null, -1)).toBe(0);
  expect(listOffset(pre, 400, H, null, -1)).toBe(250);
  expect(listOffset([0, 100, 200], 50, H, null, -1)).toBe(0);
  // The pane thought 150, but row 2 is the first drawn: its top is at or above the top edge
  // and its bottom below it.
  expect(listOffset(pre, 150, H, null, 2)).toBe(200);
  expect(listOffset(pre, 240, H, null, 2)).toBe(240);
  expect(listOffset(pre, 20, H, null, 1)).toBe(100);
  expect(listOffset(pre, 210, H, null, 1)).toBe(199.5);
  // Ten rows: Herdr draws to two rows past the first whose bottom is past the bottom edge. At
  // 120 that is row 3 (bottom 400 past 370), so rows 1 to 4: row 3's bottom is past the edge
  // and row 2's is not, which puts the offset at 50 or more and under 150, and row 1's top
  // makes it 100 or more and under 200: 100 to 149.5, half a px inside the strict bounds.
  const ten = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
  expect(listOffset(ten, 120, H, null, 1, 5)).toBe(120);
  expect(listOffset(ten, 180, H, null, 1, 5)).toBe(149.5);
  expect(listOffset(ten, 90, H, null, 1, 5)).toBe(100);
  expect(listOffset(ten, 40, H, null, 0, 5)).toBe(50);
  // Drawn to the list's end says nothing of the bottom edge; rows that cannot be drawn
  // together leave the first row's bound alone.
  expect(listOffset(ten, 730, H, null, 7, 10)).toBe(730);
  expect(listOffset(ten, 300, H, null, 1, 9)).toBe(199.5);
  // After a scroll: the scroll first, then the first row drawn.
  expect(listOffset(pre, 0, H, { i: 2, how: "center" }, 1)).toBe(125);
  expect(listOffset(pre, 0, H, { i: 2, how: "center" }, 2)).toBe(200);
  // No such row: nothing to go by.
  expect(listOffset(pre, 150, H, null, 5)).toBe(150);
});

test("placeAt: the row at the top edge, the last whose top is at or above it, and the share of it above the edge", async () => {
  const { placeAt } = await import("../mods/agent-threads/ui.js");
  const pre = [0, 100, 200, 260, 400];
  expect(placeAt(pre, 0)).toEqual({ i: 0, share: 0 });
  expect(placeAt(pre, 50)).toEqual({ i: 0, share: 0.5 });
  expect(placeAt(pre, 100)).toEqual({ i: 1, share: 0 });
  expect(placeAt(pre, 230)).toEqual({ i: 2, share: 0.5 });
  expect(placeAt(pre, 260)).toEqual({ i: 3, share: 0 });
  expect(placeAt(pre, 330)).toEqual({ i: 3, share: 0.5 });
  // Past the end: the last row, all of it above the edge. Above the start: the first.
  expect(placeAt(pre, 900)).toEqual({ i: 3, share: 1 });
  expect(placeAt(pre, -5)).toEqual({ i: 0, share: 0 });
  // A row of no height has no share.
  expect(placeAt([0, 0, 100], 0)).toEqual({ i: 1, share: 0 });
});

test("anchorPlan: one layout brings the offset to the place asked, with the least lift, as Herdr lands each kind of scroll", async () => {
  const { anchorPlan, listOffset } = await import("../mods/agent-threads/ui.js");
  // Rows 40, 100, 60, 220, 60, 120, 100, 300 px.
  const pre = [0, 40, 140, 200, 420, 480, 600, 700, 1000];
  // There already, and the end.
  expect(anchorPlan(pre, 300, 300, 300)).toBe(null);
  expect(anchorPlan(pre, 700, 100, 300)).toEqual({ end: true, lift: 0 });
  // Up: the top row at the top edge, 10 px lower for a frame (the middle would take 130).
  expect(anchorPlan(pre, 150, 400, 300)).toEqual({ j: 2, how: "top", lift: 10 });
  // Down: the row that will cross the bottom edge (row 5, from 480) given 70 px for the
  // layout, so its bottom is at the bottom edge: no lift, nothing on screen off.
  expect(anchorPlan(pre, 250, 100, 300)).toEqual({ j: 5, how: "top", lift: 0, slot: { i: 5, h: 70 } });
  // Down into a row taller than the list, which starts above the top edge: its middle at the
  // middle, at a height that keeps its bottom below the bottom edge.
  expect(anchorPlan([0, 50, 100, 1100, 1150, 1200], 500, 200, 300)).toEqual({ j: 2, how: "center", lift: 0, slot: { i: 2, h: 1100 } });
  // Up a short way inside a tall row, near the start: row 0 made shorter for the frame, kept
  // above the view, puts row 1's top at the top edge.
  expect(anchorPlan([0, 400, 800, 1200], 30, 90, 300)).toEqual({ j: 1, how: "top", lift: -370 });
  // The start itself: nothing to put anywhere but the start at the top.
  expect(anchorPlan([0, 400, 800, 1200], 0, 90, 300)).toEqual({ j: 0, how: "top", lift: 0 });
  // Also where a row's middle at the middle would do with a lift of 107.
  expect(anchorPlan([0, 32, 84, 302, 533, 900, 1400], 0, 500, 600)).toEqual({ j: 0, how: "top", lift: 0 });
  // Every plan lands where it was asked, as listOffset lands it: the lifted rows for the
  // layout, then the lift taken away with the offset left in px.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let checked = 0;
  let slotChecked = 0;
  for (let k = 0; k < 400; k++) {
    const n = 4 + Math.floor(rnd() * 30);
    const p = [0];
    for (let i = 0; i < n; i++) p.push(p[i] + 20 + Math.round(rnd() * (rnd() < 0.1 ? 900 : 200)));
    const H = 200 + Math.round(rnd() * 500);
    const room = Math.max(0, p[n] - H);
    if (!room) continue;
    const want = Math.round(rnd() * room);
    const off = Math.round(rnd() * room);
    const plan = anchorPlan(p, want, off, H);
    if (Math.abs(want - off) < 0.5) { expect(plan).toBe(null); continue; }
    expect(plan).not.toBe(null);
    if (plan.end) { expect(want).toBeGreaterThanOrEqual(room - 0.5); continue; }
    if (plan.slot) {
      // Down: nothing lifted; every row on screen keeps its place in that layout, the row at
      // the bottom edge keeps its bottom below it, and the offset lands at want.
      const { i, h } = plan.slot;
      expect(want > off).toBe(true);
      expect(plan.lift).toBe(0);
      expect(p[i] < want + H && p[i] + h >= want + H - 0.5).toBe(true);
      const d = h - (p[i + 1] - p[i]);
      const slotted = p.map((x, r) => (r > i ? x + d : x));
      const got = listOffset(slotted, off, H, { i: plan.j, how: plan.how }, -1, -1);
      expect(Math.abs(got - want)).toBeLessThanOrEqual(0.5);
      slotChecked++;
      checked++;
      continue;
    }
    if (plan.j === 0) continue;
    // Row 0 keeps 1 px at least, and when made shorter it is above the view.
    expect(p[1] + plan.lift).toBeGreaterThanOrEqual(1);
    if (plan.lift < 0) expect(want).toBeGreaterThanOrEqual(p[1] + plan.lift);
    // Up only: a lift moves what is on screen for the layout.
    expect(want < off).toBe(true);
    const lifted = p.map((x, i) => (i >= 1 ? x + plan.lift : x));
    const got = listOffset(lifted, off, H, { i: plan.j, how: plan.how }, -1, -1);
    expect(Math.abs(got - want)).toBeLessThanOrEqual(0.5);
    checked++;
  }
  expect(checked).toBeGreaterThan(300);
  expect(slotChecked).toBeGreaterThan(100);
});

test("landExact: the nearest earlier item at least want above, lifted by the rest", async () => {
  const { landExact } = await import("../mods/agent-threads/ui.js");
  // Item 3 to 300 px down: item 2 (40) is short of it, item 1 (40 + 600) past it by 340.
  expect(landExact([100, 600, 40, 900], 3, 300)).toEqual({ j: 1, how: "top", y: 300, lift: 340 });
  // An exact fit needs no lift.
  expect(landExact([100, 260, 40, 900], 3, 300)).toEqual({ j: 1, how: "top", y: 300, lift: 0 });
  // Want 0: the item itself at the top.
  expect(landExact([100, 600], 1, 0)).toEqual({ j: 1, how: "top", y: 0, lift: 0 });
  // Everything above is shorter than want: the list's start at the top.
  expect(landExact([50, 60, 900], 2, 300)).toEqual({ j: 0, how: "top", y: 110, lift: 0 });
});

test("Rail side lists Left on the left and Right on the right", async () => {
  const { v, cx } = await pinPane("--extra", "2");
  v.action("settings", cx);
  H.rec = [];
  v.settingsCard(theme);
  const ids = rec.filter((e) => e[0] === "id" && /^th-rail-(left|right)$/.test(e[1])).map((e) => e[1]);
  const icons = rec.filter((e) => e[0] === "svg").map((e) => String(e[1]).split("/").pop());
  H.rec = null;
  expect(ids).toEqual(["th-rail-left", "th-rail-right"]);
  expect(icons).toEqual(expect.arrayContaining(["panel-left.svg", "panel-right.svg"]));
});

// The owner's experiment, 17 Nov: "If you clicked it, the line would briefly extend, then
// flash, and they would all fade out together so you see which one you clicked on."
test("a clicked rail tick grows, then shrinks back over the flash's fade, and both are dropped together", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const ks = keys();
  const look = railLook(v.side());
  const mark = () => {
    H.rec = []; v.railView(theme); const r = rec; H.rec = null;
    const at = r.findIndex((e) => e[0] === "id" && e[1] === "th-mark-1");
    const calls = r.slice(at, at + 12);
    return { r, w: calls.find((e) => e[0] === "w")[1], tr: calls.find((e) => e[0] === "transition") };
  };
  const at = mark();
  const click = at.r.slice(at.r.findIndex((e) => e[0] === "id" && e[1] === "th-tick-1")).find((e) => e[0] === "on_click")[1];
  cx.timers = [];
  click({}, cx);
  // Out to the grow width at the usual slide.
  expect(v.railGrow).toEqual({ key: ks[1], on: true });
  let m = mark();
  expect(m.w).toBe(look.grow);
  expect(look.grow).toBe(v.side() < 40 ? 24 : 36);
  expect(m.tr).toEqual(["transition", "width", { duration: 90, easing: "ease-out" }]);
  // The scroll lands and flashes the turn; when the flash starts to fade, the tick shrinks back
  // over the same 1200 ms.
  cx.timers = [];
  v.flashTurn(ks[1], cx);
  cx.flush(140);
  expect(v.railGrow.on).toBe(true);
  cx.flush(180);
  expect(v.flash.on).toBe(false);
  expect(v.railGrow).toEqual({ key: ks[1], on: false });
  m = mark();
  expect(m.w).toBe(look.sel);
  expect(m.tr).toEqual(["transition", "width", { duration: 1200, easing: "ease-out" }]);
  // Both are dropped together.
  cx.flush(1500);
  expect(v.flash).toBe(null);
  expect(v.railGrow).toBe(null);
  expect(mark().tr).toEqual(["transition", "width", { duration: 90, easing: "ease-out" }]);
  // With no flash (the jump found nothing), the tick shrinks after 2 s and is dropped.
  cx.timers = [];
  click({}, cx);
  expect(v.railGrow.on).toBe(true);
  const keep = cx.timers.find((x) => x.ms === 2000);
  cx.timers = [];
  keep.fn(cx);
  expect(v.railGrow).toEqual({ key: ks[1], on: false });
  expect(cx.timers.map((x) => x.ms)).toEqual([1260]);
  cx.timers[0].fn(cx);
  expect(v.railGrow).toBe(null);
});

// The owner, 17 Nov: "it would be cool if the card went away when we click on it so it doesn't
// obscure what we're pulling up."
test("a click on a rail tick closes its card, and it stays closed while the pointer stays on that tick", async () => {
  const { v, cx, keys } = await pinPane("--extra", "6");
  v.paneW = Math.max(573, v.width + 80);
  v.listH = 600;
  draw(v, cx);
  const ks = keys();
  const handlers = () => {
    H.rec = []; v.railView(theme); const r = rec; H.rec = null;
    const hovers = r.filter((e) => e[0] === "on_hover").map((e) => e[1]).slice(1);
    const at = r.findIndex((e) => e[0] === "id" && e[1] === "th-tick-1");
    const click = r.slice(at).find((e) => e[0] === "on_click")[1];
    return { r, hovers, click };
  };
  let h = handlers();
  h.hovers[1](true, cx);
  expect(v.railHover).toBe(ks[1]);
  h = handlers();
  expect(h.r.some((e) => e[0] === "id" && e[1] === "th-rail-card")).toBe(true);
  // The pointer moved onto the card and back: the card's hover is on.
  v.railCardOn = true;
  h.click({}, cx);
  expect(v.railHover).toBe(null);
  expect(v.railCardOn).toBe(false);
  expect(v.sel).toBe(ks[1]);
  expect(v.scrollTo).toMatchObject({ key: ks[1], flash: true });
  h = handlers();
  expect(h.r.some((e) => e[0] === "id" && e[1] === "th-rail-card")).toBe(false);
  // A hover report for the same tick while the pointer is still on it does not reopen it.
  h.hovers[1](true, cx);
  expect(v.railHover).toBe(null);
  // Leaving the tick and coming back opens it as before; so does another tick.
  cx.timers = [];
  h.hovers[1](false, cx);
  expect(cx.timers.length).toBe(0);
  h.hovers[1](true, cx);
  expect(v.railHover).toBe(ks[1]);
  h.click({}, cx);
  expect(v.railHover).toBe(null);
  h.hovers[2](true, cx);
  expect(v.railHover).toBe(ks[2]);
});

// The owner's idea, 16 Nov: after a jump, the pair landed on gets a soft tint that fades out
// fast, to draw the eye to it. It changes no row and redraws nothing for the fade: Herdr runs
// the opacity transition itself.
test("a jump flashes the turn it lands on: an accent tint on its items, faded by a transition, then gone", async () => {
  const { v, cx, keys } = await pinPane("--extra", "4");
  draw(v, cx);
  const ks = keys();
  const key = ks[1];
  v.open = new Set([key]);
  v.rowsKey = null;
  draw(v, cx);
  v.scroll = { scroll_to_item() {}, scroll_to_bottom() {} };
  const rowsKey = v.rowsKey;
  cx.timers = [];
  v.railJump(key, cx);
  draw(v, cx);
  // Nothing before the scroll is done.
  expect(v.flash ?? null).toBe(null);
  const rows = v.rows();
  const mine = rows.map((r, i) => [r, i]).filter(([r]) => r.turn && `${r.si}:${r.turn.n}` === key).map(([, i]) => i);
  expect(mine.length).toBeGreaterThan(3); // an open turn: several items
  const layers = () => {
    H.rec = [];
    v.listItems(theme, rows, rows.map(() => 100), { start: 0, end: rows.length }, true, false);
    const c = rec; H.rec = null;
    return c.map((e, i) => [e, i]).filter(([e]) => e[0] === "id" && String(e[1]).startsWith("th-flash-")).map(([e, i]) => ({ id: e[1], calls: c.slice(i, i + 12) }));
  };
  cx.flush(140);
  expect(v.flash).toMatchObject({ key, on: true });
  let ls = layers();
  // One layer per item of that turn, and none on the others.
  expect(ls.length).toBe(mine.length);
  for (const l of ls) {
    expect(l.calls).toContainEqual(["bg", alphaForTest(theme.accent, 0.14)]);
    expect(l.calls).toContainEqual(["opacity", 1]);
    expect(l.calls).toContainEqual(["transition", "opacity", { duration: 1200, easing: "ease-out" }]);
  }
  cx.flush(180);
  expect(v.flash.on).toBe(false);
  ls = layers();
  for (const l of ls) expect(l.calls).toContainEqual(["opacity", 0]);
  cx.flush(900);
  expect(v.flash).not.toBe(null);
  cx.flush(1500);
  expect(v.flash).toBe(null);
  expect(layers()).toHaveLength(0);
  // The rows were never rebuilt for it.
  expect(v.rowsKey).toBe(rowsKey);
  // A pin return, #n in the search and Go to that reply flash too; a plain move does not.
  v.action("prev", cx);
  expect(v.scrollTo?.flash).toBeFalsy();
});

// The owner's fault, 16 Nov: a prompt typed while the agent worked (Claude Code queues it and
// writes it as a queued_command attachment) showed only its quote line, as plain text, while
// its turn ran and was selected.
test("a queued prompt that opens with a quote shows whole on the running turn's card, the quote behind its bar", async () => {
  const prompt = [
    "> The checkout total rounds each line before it sums them, so a cart of three items at 3.335 shows a cent more than the receipt does.",
    "I think the rounding should happen once, at the end, the way the receipt does it.",
    "Can you check where the line totals are built?",
    "",
    "The receipt code is in billing/receipt.ts and the cart code is in cart/total.ts.",
    "Both use the same money helper but call it at different points.",
    "Keep the helper as it is.",
    "",
    "Which of the two should change?",
  ].join("\n");
  const at = (s) => `2026-11-16T10:00:${String(s).padStart(2, "0")}.000Z`;
  const lines = [
    { type: "user", uuid: "u1", timestamp: at(0), sessionId: "s", origin: { kind: "human" }, message: { role: "user", content: "Fix the cart total" } },
    { type: "assistant", uuid: "a1", timestamp: at(5), sessionId: "s", message: { id: "m1", role: "assistant", stop_reason: "tool_use", content: [{ type: "text", text: "Looking at the cart." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "cart/total.ts" } }] } },
    { type: "queue-operation", operation: "enqueue", timestamp: at(20), sessionId: "s", content: prompt },
    { type: "user", uuid: "u2", timestamp: at(25), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "queue-operation", operation: "remove", timestamp: at(26), sessionId: "s", content: prompt },
    { type: "attachment", uuid: "q1", timestamp: at(26), sessionId: "s", attachment: { type: "queued_command", prompt, origin: { kind: "human" }, humanTurn: true, commandMode: "prompt" } },
  ];
  const dir = mkdtempSync(join(tmpdir(), "threads-queued-"));
  const file = join(dir, "q.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { v, cx } = await pane(file);
  draw(v, cx);
  const turn = v.current().turns.at(-1);
  // The reader keeps all of it.
  expect(turn.prompt).toBe(prompt);
  // Running and selected: the working card.
  const key = v.turnKeys(v.rows()).at(-1);
  v.sel = key;
  const r = v.rows().find((x) => x.key === key);
  expect(r.kind).toBe("working");
  v.prefs = { ...v.prefs, bubbleColor: "plain" }; // Markdown in the bubble: the plain look
  H.rec = [];
  views.length = 0;
  v.workingItem(theme, r);
  const drawn = rec;
  H.rec = null;
  // The open turn's YOU part, whole, as Markdown: the quote in full as a blockquote, and the
  // owner's three paragraphs kept apart (the closed row's lines ran them together).
  expect(drawn).toContainEqual(["TextView", `th-you-wyou:${key}`]);
  const md = views.find((x) => x.id === `th-you-wyou:${key}`).md.replace(/\\(?!\n)/g, "");
  for (const w of ["I think the rounding", "billing/receipt", "Keep the helper", "Which of the two should change?"]) expect(md).toContain(w);
  expect(md).toMatch(/^> /);
  expect(md.split(/\n{2,}/).length).toBeGreaterThanOrEqual(3);
  // Its height is the YOU part's: the probe's measure once it reports, the estimate till then.
  const y = v.workYou(r);
  const rest = 8 + 6 + 16 + 6 + 24 + 6 + v.workingGeom(r.turn, r.shape).note * 20 + 10;
  expect(v.estimate(r)).toBe(rest + v.youHeight(y));
  expect(v.probeRows.some((x) => x.key === `wyou:${key}`)).toBe(true);
  v.probed(`wyou:${key}`, v.partSig(y), { height: 300 * v.zoom() }, cx);
  expect(v.estimate(r)).toBe(rest + 300);
  // Not selected, it is the one-line row, and its message is still measured for the card.
  v.sel = null;
  expect(v.rows().find((x) => x.key === key).kind).toBe("wrow");
  expect(v.probeRows.some((x) => x.key === `wyou:${key}`)).toBe(true);
});

// The owner's fault, 16 Nov: the viewer drew a quote as "> " text. A run of quote lines is drawn as
// the bubble draws it: no marker, muted, behind one bar.
test("the image viewer draws a prompt's quote without its marker, muted, behind one bar beside the run", () => {
  const prompt = "> The chips wrap on tablet and the receipt line breaks.\n> They also clip on the phone.\nI think the width is fixed. [Image #41]\n\nWhich file sets it?";
  const { calls, size } = viewer({ turn: { ...VIEW_TURN, prompt } });
  size(1600, 1000);
  const drawn = calls();
  const strings = drawn.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  const all = strings.join(" ");
  expect(all).toContain("The chips wrap on tablet");
  expect(all).toContain("They also clip on the phone.");
  expect(all).toContain("Which file sets it?");
  expect(strings.some((x) => /^ {0,3}>/.test(x))).toBe(false);
  // One bar for the run of two quote lines: an absolute box 2 px wide.
  const bars = drawn.filter((e, i) => e[0] === "absolute" && drawn.slice(i, i + 8).some((x) => x[0] === "w" && x[1] === 2));
  expect(bars.length).toBe(1);
  // The quote is in the bubble's muted ink; the person's own words in its ink.
  expect(drawn.some((e) => e[0] === "text_color" && e[1] === VIEW_TURN.sub)).toBe(true);
});

test("a rebuild keeps a closed turn's rows until the turn or the look changes, with the size a new measure gives", async () => {
  const { v, cx } = await pane(fixture("--extra", "30"));
  for (let i = 0; i < 40; i++) draw(v, cx);
  const keys = v.turnKeys(v.rows());
  const rowOf = (k) => v.baseRows.find((r) => r.kind === "turn" && r.key === k);
  const sizeOf = (k) => v.baseSizes[v.baseRows.indexOf(rowOf(k))];
  const [a, b] = [keys.at(-10), keys.at(-6)];
  // A closed turn whose reply is Markdown, measured by the probe.
  const c = keys.slice(-5, -1).find((k) => rowOf(k)?.shape?.md != null);
  const before = { a: rowOf(a), b: rowOf(b), c: rowOf(c) };
  expect(before.a && before.b && before.c).toBeTruthy();
  // Opening another turn rebuilds the rows: the closed ones are the same objects.
  v.open.add(keys.at(-8));
  draw(v, cx);
  expect(rowOf(a)).toBe(before.a);
  expect(rowOf(b)).toBe(before.b);
  // The reader changed one turn (a new version): only that one is built again.
  const tb = v.findTurn(b);
  tb.after = [`${tb.after?.[0] ?? ""}\n\nOne more line from the agent.`];
  tb.v += 1;
  // The reader moves the session version with the turn.
  v.current().version++;
  v.open.delete(keys.at(-8));
  draw(v, cx);
  expect(rowOf(a)).toBe(before.a);
  expect(rowOf(b)).not.toBe(before.b);
  expect(rowOf(b).shape).not.toBe(before.b.shape);
  // A new measure of a closed turn's reply: its kept row takes the measured size, so the
  // next build keeps the row with that size.
  const rc = rowOf(c);
  const part = v.cmdFor(rc);
  v.probed(part.key, v.partSig(part), { height: 400 * v.zoom() }, cx);
  v.open.add(keys.at(-8));
  // The next build of every row.
  v.rowsKey = null;
  draw(v, cx);
  expect(rowOf(c)).toBe(rc);
  expect(sizeOf(c)).toBe(rc.shape.mdBase + 400);
  // A new width: every row is built again.
  const wa = rowOf(a);
  v.width += 40;
  for (let i = 0; i < 20; i++) draw(v, cx);
  expect(rowOf(a)).not.toBe(wa);
});

test("opening or closing a turn, or a part of one, puts only its rows in place, the same as building every row", async () => {
  // Ten days of turns: day bands, and the places a later build can start (marks) after them.
  const { v, cx } = await pane(fixture("--extra", "250", "--gap", "3600", "--images"));
  for (let i = 0; i < 40; i++) { if (v.shapeLeft > 0) v.reshapeDue = true; draw(v, cx); }
  const keys = v.turnKeys(v.rows());
  const marks = () => JSON.stringify(v.rowBuild.marks.map((m) => [m.ti, m.row, m.dayRow]));
  const view = (rows, sizes) => rows.map((r, i) => `${r.key} ${r.kind} ${sizes[i]}`);
  const full = () => {
    // The same state built from nothing.
    const w = { rows: v.baseRows, sizes: v.baseSizes, index: v.baseIndex, build: v.rowBuild, key: v.rowsKey };
    v.rowBuild = null; v.rowsKey = null; v.rowJob = null;
    v.rows();
    while (v.rowJob) { v.renders++; v.rows(); }
    const got = { rows: view(v.baseRows, v.baseSizes), index: [...v.baseIndex].sort().join(), marks: marks() };
    Object.assign(v, { baseRows: w.rows, baseSizes: w.sizes, baseIndex: w.index, rowBuild: w.build, rowsKey: w.key, fitKey: null });
    return got;
  };
  let spliced = 0;
  const step = (name, fn) => {
    fn();
    const was = v.rowBuild;
    v.rows();
    if (v.rowBuild !== was && v.rowBuild.sessions === was.sessions) spliced++;
    const want = full();
    expect({ name, rows: view(v.baseRows, v.baseSizes) }).toEqual({ name, rows: want.rows });
    expect([...v.baseIndex].sort().join()).toBe(want.index);
    expect(marks()).toBe(want.marks);
    for (const [k, i] of v.baseIndex) expect(v.baseRows[i].key).toBe(k);
  };
  expect(v.rowBuild.marks.length).toBeGreaterThan(3);
  const a = keys.at(-120);
  const b = keys.at(-5);
  step("open a", () => v.open.add(a));
  step("open b", () => v.open.add(b));
  const g = v.baseRows.find((r) => r.kind === "grp" && r.key.startsWith(`gp:${b}:`));
  if (g) step("open a group of b", () => v.setGroup(`${b}:${g.gi}`, true));
  step("close a", () => v.open.delete(a));
  step("whole prompt of b", () => v.full.add(b));
  step("close b", () => { v.open.delete(b); v.full.delete(b); });
  step("open the first", () => v.open.add(keys[0]));
  step("close it", () => v.open.delete(keys[0]));
  // New call details with nothing open: the rows stay as they are.
  step("new call details", () => { v.callVer = (v.callVer ?? 0) + 1; });
  // The same parts open in another order.
  step("open a and b", () => { v.open.add(a); v.open.add(b); });
  step("same, other order", () => { v.open.delete(a); v.open.add(a); });
  // Estimates left out of time in open turns: those turns are built again, not every row.
  step("again", () => { v.againOpen = true; v.rowsKey = "again"; });
  expect(spliced).toBeGreaterThanOrEqual(6);
});

// PR 72 and 75 together: the running card draws the open turn's YOU part, so a message past
// 420 px is cut there with Show all, and a press on the card opens it in place.
test("the running card's message past 420 px is cut with Show all, and a press on the card shows it whole", async () => {
  const prompt = Array.from({ length: 40 }, (_, i) => `step ${i + 1}: cart total recomputed for order ${1000 + i}`).join("\n");
  const at = (s) => `2026-11-16T10:00:${String(s).padStart(2, "0")}.000Z`;
  const lines = [
    { type: "user", uuid: "u1", timestamp: at(0), sessionId: "s", origin: { kind: "human" }, message: { role: "user", content: prompt } },
    { type: "assistant", uuid: "a1", timestamp: at(5), sessionId: "s", message: { id: "m1", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "cart/total.ts" } }] } },
  ];
  const dir = mkdtempSync(join(tmpdir(), "threads-runlong-"));
  const file = join(dir, "r.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { v, cx } = await pane(file);
  draw(v, cx);
  const key = v.turnKeys(v.rows()).at(-1);
  v.sel = key;
  let r = v.rows().find((x) => x.key === key);
  expect(r.kind).toBe("working");
  expect(v.youMd(v.workYou(r))).toMatchObject({ long: true, capped: true });
  const h0 = v.estimate(r);
  v.click(key, cx);
  r = v.rows().find((x) => x.key === key);
  expect(r.kind).toBe("working");
  expect(v.youMd(v.workYou(r))).toMatchObject({ long: true, capped: false });
  expect(v.estimate(r)).toBeGreaterThan(h0);
  expect(v.open.has(key)).toBe(false);
  v.click(key, cx);
  expect(v.youMd(v.workYou(v.rows().find((x) => x.key === key))).capped).toBe(true);
});

test("while a long session's first rows are still built, the pane says it is reading, not that nothing was typed", async () => {
  const { v, cx } = await pane(fixture("--extra", "300", "--agents"));
  v.prefs = { ...v.prefs, agentTurns: false };
  draw(v, cx);
  // The first build of the rows, in slices, as after reading a long session.
  v.baseRows = null; v.rowsKey = null; v.rowJob = null;
  const max = v.buildMax;
  v.buildMax = () => 0;
  const said = [];
  const { empty, loading } = v;
  v.empty = function (...a) { said.push(a[2]); return empty.apply(this, a); };
  v.loading = function (...a) { said.push(a[1]); return loading.apply(this, a); };
  v.render(cx);
  expect(v.rowJob).toBeTruthy();
  expect(said.some((x) => /^Reading session/.test(x))).toBe(true);
  expect(said).not.toContain("No user messages yet");
  // Once built, the turns.
  v.buildMax = max;
  for (let i = 0; i < 60 && v.rowJob; i++) { v.renders++; v.render(cx); }
  said.length = 0;
  v.render(cx);
  expect(v.rowJob).toBeNull();
  expect(v.turnKeys(v.rows()).length).toBeGreaterThan(0);
  expect(said).toEqual([]);
});

test("the probe looks at no more than its share of rows a frame: a part far from the top is found over frames, then nothing is due; the nearest parts stay first", async () => {
  const { v, cx } = await longSession(2000);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  // Every part measured but the first turn's, far above the top at the end of the list.
  const parts = v.baseRows.map((r) => (r.kind === "turn" && r.shape?.md != null ? v.cmdFor(r) : null)).filter(Boolean);
  expect(parts.length).toBeGreaterThan(500);
  v.meas = new Map(parts.slice(1).map((p) => [p.key, { sig: v.partSig(p), h: 20 }]));
  v.probeTries = new Map();
  v.probeQuiet = null;
  v.probeWalk = null;
  v.topKey = v.baseRows.at(-1).key;
  v.measVer = (v.measVer ?? 0) + 1;
  const sig = v.partSig.bind(v);
  let sigs = 0;
  v.partSig = (...a) => { sigs++; return sig(...a); };
  let found = null;
  let calls = 0;
  for (; calls < 20 && !found; calls++) {
    sigs = 0;
    const due = v.probeDue();
    // At most 300 rows, of which only turns with a reply are parts.
    expect(sigs).toBeLessThanOrEqual(300);
    if (!due.length) expect(v.probeLeft).toBe(1);
    found = due.find(([r]) => r.key === parts[0].key) ?? null;
  }
  expect(found).toBeTruthy();
  expect(calls).toBeGreaterThan(1);
  // Measured: the walk goes on from the rows it knows are clean, finds nothing, and the
  // probe is quiet.
  v.meas.set(parts[0].key, { sig: v.partSig(parts[0]), h: 20 });
  v.measVer++;
  sigs = 0;
  expect(v.probeDue().length).toBe(0);
  expect(sigs).toBeLessThanOrEqual(300);
  expect(v.probeLeft).toBe(0);
  sigs = 0;
  expect(v.probeDue().length).toBe(0);
  expect(sigs).toBe(0);
});

test("the probe's walk goes on past measured rows while measures keep coming in", async () => {
  const { v, cx } = await longSession(2000);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  const parts = v.baseRows.map((r) => (r.kind === "turn" && r.shape?.md != null ? v.cmdFor(r) : null)).filter(Boolean);
  v.meas = new Map(parts.slice(1).map((p) => [p.key, { sig: v.partSig(p), h: 20 }]));
  v.probeTries = new Map();
  v.probeQuiet = null;
  v.probeWalk = null;
  v.topKey = v.baseRows.at(-1).key;
  let found = false;
  // A measure of some part comes in every frame, as while the newest parts are measured.
  for (let i = 0; i < 40 && !found; i++) {
    found = v.probeDue().some(([r]) => r.key === parts[0].key);
    v.measVer = (v.measVer ?? 0) + 1;
  }
  expect(found).toBe(true);
});

test("the probe's walk starts over at the top when the rows change, and asks again for a part that has not reported", async () => {
  const { v, cx } = await longSession(300);
  v.debug = false;
  v.width = 545;
  settleRows(v, cx);
  v.meas = new Map();
  v.probeTries = new Map();
  v.probeQuiet = null;
  v.probeWalk = null;
  const turns = v.baseRows.filter((r) => r.kind === "turn");
  v.topKey = turns[150].key;
  const first = v.probeDue().map(([r]) => r.key);
  expect(first.length).toBe(16);
  // Not reported yet: the same parts again, nearest first (up to three tries each).
  expect(v.probeDue().map(([r]) => r.key)).toEqual(first);
  // The rows changed: from the top again.
  v.probeList();
  expect(v.probeDue().map(([r]) => r.key)).toEqual(first);
});

// Mermaid, first step (agreed 17 Nov): a "View diagram" line under a mermaid code block in an
// open turn opens the diagram drawn as text art in the output viewer, unwrapped. A kind the
// renderer cannot draw opens the source with a plain note.
test("View diagram under a mermaid block opens it as text art; a kind it cannot draw shows the source with a note", async () => {
  const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  const s = newSession("00000000-0000-4000-8000-00000000000e", "/nonexistent/e.jsonl");
  const flow = "flowchart LR\n  A[Cart]-->B{Total ok?}\n  B -->|yes| C[Pay]";
  const pie = 'pie title Orders\n  "web" : 3\n  "app" : 2';
  for (const e of [{ k: "p", o: "human", t: "Draw the checkout", ts: ts(0) },
    { k: "t", t: `Here.\n\n\`\`\`mermaid\n${flow}\n\`\`\`\n\nAnd the split:\n\n\`\`\`Mermaid\n${pie}\n\`\`\`\n\n\`\`\`js\nconst a = 1;\n\`\`\`` },
    { k: "d", ms: 4000, ts: ts(4) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  cx.pending = [];
  const a = "0:1";
  v.sel = a;
  v.toggle(a, cx);
  for (let i = 0; i < 6; i++) { draw(v, cx); cx.flush(0); await settleCx(cx); }
  const rows = v.rows();
  // One View diagram per mermaid block (the fence's language in any case), none under the js.
  const links = rows.filter((r) => r.kind === "mview");
  expect(links.map((r) => r.key)).toEqual([`mv:${a}:1`, `mv:${a}:3`]);
  const at = (k) => rows.findIndex((r) => r.key === k);
  expect(at(`mv:${a}:1`)).toBe(at(`code:${a}:1`) + 1);
  expect(v.height(links[0])).toBe(26); // as tall as Show all
  H.rec = []; v.partContent(theme, links[0], false); const d = rec; H.rec = null;
  expect(d.some(([n, x]) => n === "child" && x === "View diagram")).toBe(true);
  expect(d.filter(([n]) => /^on_/.test(n))).toEqual([]);
  // A press opens the drawing: the boxes and the arrow's label, no source, unwrapped.
  overlays.length = 0;
  v.click(links[0].key, cx);
  expect(v.sel).toBe(a);
  expect(overlays).toHaveLength(1);
  const o = overlays[0].props.output;
  expect(o).toMatchObject({ title: "#1 · Diagram", note: "", wrap: false, numbers: false, lang: "text" });
  expect(o.text).toContain("│ Cart ├───►│ Total ok? ├─yes►│ Pay │");
  // No line starts with a plain space, which the editor would draw indent guides in.
  expect(o.text).not.toMatch(/^ /m);
  expect(o.text).not.toContain("flowchart");
  H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov7", output: o } };
  const g = new Threads();
  const gcx = makeCx();
  const before = editors.length;
  g.init(state.props, gcx);
  expect(editors.slice(before).at(-1).opts).toMatchObject({ readonly: true, soft_wrap: false, line_numbers: false, value: o.text });
  // A pie chart: the source, wrapped, under a note that names what can be drawn.
  overlays.length = 0;
  v.click(links[1].key, cx);
  const p = overlays[0].props.output;
  expect(p).toMatchObject({ title: "#1 · Mermaid source", wrap: true, numbers: true, text: pie });
  expect(p.note).toBe('Threads can draw flowchart, state, sequence, class, ER and XY chart diagrams, not "pie". The source is below.');
  H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov8", output: p } };
  const h = new Threads();
  const hcx = makeCx();
  h.init(state.props, hcx);
  H.rec = []; h.render(hcx); const hd = rec; H.rec = null;
  expect(hd.some(([n, x]) => n === "child" && x === p.note)).toBe(true);
});
