// bun test: a reader at the end of the Chat stays at the end as the agent writes, with no Jump to
// latest. The end is where a scroll back down by the wheel leaves the list, also after a scroll up
// small enough that the end never left the screen: the next write, a new turn or the running
// turn's working line, then scrolls to show it, the newest turn selected. While the list follows,
// the frame a write comes in, before the scroll to the end lands, shows no pill either.
// What stays: a scroll up that is not taken back leaves the view where it is when a turn comes in
// (the pill shows), and a turn picked just after a scroll down stays picked.
// Made-up sessions only (make-fixture.js), on Herdr's list as simList stands in for it.
import { test, expect } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slug } from "../mods/agent-threads/session.js";
import { H, Threads, draw, fakeMachine, fixture, makeCx, openAt, pane, probeFrame, settle, setup, simList, state, unsliced } from "./render-harness.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
// A session of 956 turns, the newest still running: the file holds the 955 that ended, and the
// running turn's lines come in later, its prompt first, then its tool calls.
function session() {
  const file = fixture("--only", "955", "--open");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const prompts = lines.map((l, i) => [JSON.parse(l), i]).filter(([j]) => j.type === "user" && !j.isMeta && (typeof j.message?.content === "string" || j.message?.content?.some?.((c) => c.type === "text"))).map(([, i]) => i);
  const cut = prompts.at(-1);
  writeFileSync(file, `${lines.slice(0, cut).join("\n")}\n`);
  return { file, prompt: `${lines[cut]}\n`, rest: `${lines.slice(cut + 1).join("\n")}\n` };
}
// Whether the list's last layout shows its very end: the offset as far down as it goes.
function atEnd(v, sim) {
  const f = sim.last();
  const total = f.sizes.reduce((a, b) => a + b, 0);
  return Math.abs(f.off - Math.max(0, total - v.listH)) < 1;
}
// Frames after a write, each with the pill as the next draw shows it.
function frames(v, cx, n) {
  const pills = [];
  for (let k = 0; k < n; k++) { probeFrame(v, cx); pills.push(v.pillShown()); }
  return pills;
}
async function write(v, cx, file, text) {
  appendFileSync(file, text);
  v.read(cx);
  await settle(v);
}
// The pane at the end of the session, following, with Herdr's list under it.
async function atTheEnd(file) {
  const { v, cx } = await pane(file);
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  openAt(v, cx, sim, 650);
  expect(v.current().turns.length).toBe(955);
  return { v, cx, sim };
}
// The reader's wheel: up by px, a frame, then back down to the end, a frame.
function nudge(v, cx, sim, px) {
  sim.wheel(px);
  probeFrame(v, cx);
  // Following stopped at once, with the end still on screen.
  expect([v.follow, v.bottomShown, atEnd(v, sim)]).toEqual([false, true, false]);
  sim.wheel(-px);
  probeFrame(v, cx);
  // The frame the step left by that one asks for (the 120 ms timer redraws).
  probeFrame(v, cx);
  expect(atEnd(v, sim)).toBe(true);
}
const newest = (v) => v.turnKeys(v.rows()).at(-1);

test("a reader back at the end after a small scroll up stays at the end when the agent starts and its working line appears", async () => {
  const { file, prompt } = session();
  const { v, cx, sim } = await atTheEnd(file);
  nudge(v, cx, sim, 40);
  state.terminals[0].status = "working";
  await write(v, cx, file, prompt);
  const pills = frames(v, cx, 12);
  expect(v.current().turns.length).toBe(956);
  expect(pills).toEqual(Array(12).fill(false));
  expect({ follow: v.follow, end: atEnd(v, sim), sel: v.sel }).toEqual({ follow: true, end: true, sel: "0:956" });
  // The running turn's own row is drawn, under the prompt.
  expect(v.rows().some((r) => r.live && r.key === "0:956")).toBe(true);
  H.listWindow = null;
}, 120000);

test("a reader back at the end after a small scroll up sees each new turn and tool call without a click", async () => {
  const { file, prompt, rest } = session();
  const { v, cx, sim } = await atTheEnd(file);
  nudge(v, cx, sim, 40);
  state.terminals[0].status = "working";
  const pills = [];
  await write(v, cx, file, prompt);
  pills.push(...frames(v, cx, 6));
  for (const line of rest.split("\n").filter(Boolean)) {
    await write(v, cx, file, `${line}\n`);
    pills.push(...frames(v, cx, 4));
    expect([v.follow, atEnd(v, sim)]).toEqual([true, true]);
  }
  expect(pills.filter(Boolean).length).toBe(0);
  expect(v.sel).toBe(newest(v));
  H.listWindow = null;
}, 120000);

test("while the Chat follows, the frame a new turn comes in shows no Jump to latest before the list lands at its end", async () => {
  const { file, prompt, rest } = session();
  const { v, cx, sim } = await atTheEnd(file);
  state.terminals[0].status = "working";
  await write(v, cx, file, prompt + rest);
  const pills = frames(v, cx, 8);
  expect(pills).toEqual(Array(8).fill(false));
  expect({ follow: v.follow, end: atEnd(v, sim), sel: v.sel }).toEqual({ follow: true, end: true, sel: "0:956" });
  H.listWindow = null;
}, 120000);

test("a scroll up that is not taken back leaves the view where it is when a turn comes in, with Jump to latest", async () => {
  const { file, prompt, rest } = session();
  const { v, cx, sim } = await atTheEnd(file);
  sim.wheel(40);
  probeFrame(v, cx);
  const off = sim.off;
  const sel = v.sel;
  state.terminals[0].status = "working";
  await write(v, cx, file, prompt + rest);
  const pills = frames(v, cx, 8);
  expect({ follow: v.follow, off: sim.off, sel: v.sel, pill: pills.at(-1) }).toEqual({ follow: false, off, sel, pill: true });
  H.listWindow = null;
}, 120000);

test("a turn picked just after a scroll down to the end stays picked when a turn comes in", async () => {
  const { file, prompt, rest } = session();
  const { v, cx, sim } = await atTheEnd(file);
  nudge(v, cx, sim, 40);
  // A press on the turn before the newest, in the next frame, well inside the second after the
  // wheel: no scroll of the pane's own goes with it.
  v.click("0:954", cx);
  probeFrame(v, cx);
  const pick = v.sel;
  expect(pick).toBe("0:954");
  expect(v.follow).toBe(false);
  state.terminals[0].status = "working";
  await write(v, cx, file, prompt + rest);
  frames(v, cx, 6);
  expect([v.follow, v.sel]).toEqual([false, pick]);
  H.listWindow = null;
}, 120000);

// The same on a session running on machine m1, followed there (remote.sh wait).
function claudeOn(m, src) {
  const cwd = "/w/shop";
  const dir = join(m.root, ".claude/projects", slug(cwd));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", "99999997.json"), JSON.stringify({ pid: 99999997, sessionId: ID, cwd }));
  return file;
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}

test("a reader back at the end of a session on another machine sees the new turn without a click", async () => {
  const { file: src, prompt, rest } = session();
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 99999997, cwd: "/w/shop" }, cwd: "/w/shop" }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.waitMs = 1000;
  v.init(H.state.props, cx);
  expect(await waitFor(() => v.prefsLoaded && v.current()?.loaded && !v.reading, 1200)).toBe(true);
  expect(v.current().on).toBe("m1");
  v.debug = false;
  v.listH = 600;
  const sim = simList(v);
  openAt(v, cx, sim, 650);
  nudge(v, cx, sim, 40);
  H.state.terminals[0].status = "working";
  // Written on m1: the wait there returns, and the pane reads it there.
  appendFileSync(file, prompt + rest);
  expect(await waitFor(() => v.current().turns.length === 956 && !v.reading)).toBe(true);
  const pills = frames(v, cx, 8);
  expect(pills).toEqual(Array(8).fill(false));
  expect({ follow: v.follow, end: atEnd(v, sim), sel: v.sel }).toEqual({ follow: true, end: true, sel: "0:956" });
  draw(v, cx);
  H.listWindow = null;
}, 120000);
