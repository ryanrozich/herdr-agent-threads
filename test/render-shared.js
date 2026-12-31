// Helpers that more than one of the render test files uses (render.test.js and the
// render-*.test.js files beside it), on the render harness (test/render-harness.js). Moved
// whole from render.test.js, in the order they had there. A helper only one file uses is in
// that file.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  draw,
  fixture,
  H,
  handlerAfterId,
  keyEv,
  log,
  makeCx,
  pinsIdle,
  pane,
  pinPane,
  rec,
  recordFiles,
  scripted,
  settingsWrites,
  settle,
  state,
  theme,
  Threads,
  until,
} from "./render-harness.js";

export const at = (m) => `2026-11-01T09:${String(m).padStart(2, "0")}:00.000Z`;

export async function settleCx(cx) { await Promise.all(cx.pending); cx.pending = []; }

export async function quotePane(...flags) {
  const r = await pane(fixture("--only", "2", ...flags));
  r.v.width = 380;
  r.v.sel = r.v.turnKeys(r.v.rows())[0];
  r.v.toggle(r.v.sel, r.cx);
  r.cx.pending = []; // the folder watch and command loops never end; wait only for what follows
  H.log = [];
  H.focusNow = null;
  H.hcOut = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 42 } });
  H.afterFocus = (args) => { H.focusNow = { terminal: state.panes.find((p) => p.pane === args?.pane)?.terminal ?? null }; };
  return r;
}

export const SESSION_A = "00000000-0000-4000-8000-00000000000a";
export const SESSION_B = "00000000-0000-4000-8000-00000000000b";
// A claude home with one project folder holding both sessions. B's file is newer, as a busier
// session's is. Each has one made-up turn.
export function sharedFolder() {
  const home = mkdtempSync(join(tmpdir(), "threads-home-"));
  const cwd = "/tmp/threads-shared";
  const folder = join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  execFileSync("mkdir", ["-p", folder, join(home, "sessions")]);
  const write = (id, text, secs) => {
    const file = join(folder, `${id}.jsonl`);
    const at = new Date(Date.parse("2026-11-01T09:00:00Z") + secs * 1000).toISOString();
    writeFileSync(file, `${JSON.stringify({ type: "user", origin: { kind: "human" }, uuid: id, timestamp: at, message: { role: "user", content: text } })}\n`);
    utimesSync(file, new Date(Date.now() + secs * 1000), new Date(Date.now() + secs * 1000));
    return file;
  };
  const a = write(SESSION_A, "Prompt in session A", 0);
  const b = write(SESSION_B, "Prompt in session B", 5);
  const record = (pid, id) => {
    const path = join(home, "sessions", `${pid}.json`);
    const text = JSON.stringify({ pid, sessionId: id, cwd });
    writeFileSync(path, text);
    recordFiles[path] = text;
  };
  return { home, cwd, a, b, record };
}
export function fg(pid, cwd, argv = ["claude"]) {
  return JSON.stringify({ foreground: { name: "claude", argv, pid, cwd }, cwd });
}
export function sharedState(f, terminal) {
  H.state = {
    terminals: [{ address: "t3b", status: "idle", cwd: f.cwd }, { address: "t3c", status: "idle", cwd: f.cwd }],
    panes: ["t3b", "t3c"].map((t) => ({ pane: `p${t}`, tab: "A", terminal: t, app: "claude-code", cwd: f.cwd, program: { key: "claude", name: "Claude Code" } }))
      .concat([{ pane: "pm", tab: "A", terminal: null, mod: "agent-threads" }]),
    props: { terminal, claudeHome: f.home, debug: true }, shared: {},
  };
  const v = new Threads();
  const cx = makeCx();
  v.init(state.props, cx);
  return { v, cx };
}
export async function looked(v) {
  // The watch and command loops never end, so wait on the flags, not on cx.pending.
  await new Promise((r) => setTimeout(r, 30));
  await until(() => !v.resolving && !v.reading, "the lookup");
  await new Promise((r) => setTimeout(r, 30));
  await until(() => !v.resolving && !v.reading, "the read");
}
export const shownPrompts = (v) => v.sessions.flatMap((s) => s.turns.map((t) => t.prompt));

export const saved0 = () => pinsIdle();

export const resized = () => log.filter(([, n]) => n === "layout.resize").map((x) => x[2]);

export async function weightPane(prefs, paneW = 700) {
  const { v, cx } = await pane(fixture("--extra", "2"));
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  v.prefs = { ...v.prefs, textSize: 14, ...prefs };
  v.paneW = paneW;
  v.fitColumn();
  // The fixture has pins: the column would open by itself (its split never comes here).
  v.pinAutoDone = true;
  H.log = [];
  return { v, cx };
}

// The calls after an element's id, up to the next id, so a test can find its click handler
// or a size set on it.
export function afterId(calls, id) {
  const i = calls.findIndex((e) => e[0] === "id" && e[1] === id);
  if (i < 0) return null;
  const j = calls.findIndex((e, k) => k > i && e[0] === "id");
  return calls.slice(i + 1, j < 0 ? undefined : j);
}
export const VIEW_TURN = {
  n: 4, agent: false, who: "User", when: "9:25 AM · 58s", running: false, asOf: "9:30 AM", cmd: null,
  prompt: "[Image #41] [Image #42] The chips wrap on tablet.\nSee [Image #43] for the phone.", promptCut: 0,
  caption: [["wrench", "3 tool calls (not shown)"]],
  md: "The chips had a fixed width.\n\n- tablet scrolls\n- desktop stays\n\nCosts $5 to $9 a month.", copy: "The chips had a fixed width. (source)", left: 0,
  stats: "58s · 7.9k tokens · opus 5.5 · 3 tool calls", size: 14, fill: "#47648F", outline: false, ink: "#ffffff", sub: "#dce3ee",
};
export function viewer(over = {}) {
  H.state = { terminals: [], panes: [], shared: {}, props: { overlay: "ov7", gallery: { title: "#4", at: 1, panel: true, turn: VIEW_TURN, images: [
    { path: "data/agent-threads/images/f/a-0.png", w: 2000, h: 1247, n: 41 },
    { path: "data/agent-threads/images/f/a-1.png", w: 300, h: 600, n: 42 },
    { path: "data/agent-threads/images/f/a-2.png", w: 0, h: 0, n: 43 },
  ], ...over } } };
  const g = new Threads();
  const cx = makeCx();
  g.init(state.props, cx);
  const calls = () => { H.rec = []; g.render(cx); const r = rec; H.rec = null; return r; };
  const text = () => calls().filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]).join(" | ");
  return { g, cx, calls, text, size: (width, height) => handlerAfterId(calls(), "th-gallery", "on_size_change")({ width, height }, cx) };
}

// A long session over three days: prompts, replies, each turn done.
export async function longSession(n) {
  const ev = [];
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 1 + Math.floor((i * 3) / n), 8, 0) + (i % Math.ceil(n / 3)) * 60000).toISOString();
    ev.push({ k: "p", o: "human", t: `Prompt ${i}: check the cart total for order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the totals round per line, so the cart is off by a cent.` }, { k: "d", ts });
  }
  return scripted(ev);
}

export const rowSig = (v) => v.baseRows.map((r, i) => `${r.kind}|${r.key}|${r.count ?? ""}|${v.baseSizes[i]}`);

export function runningFixture() {
  const file = fixture("--only", "3");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const prompts = lines.map((l, i) => [JSON.parse(l), i]).filter(([j]) => j.type === "user" && !j.isMeta && (typeof j.message?.content === "string" || j.message?.content?.some?.((c) => c.type === "text"))).map(([, i]) => i);
  const cut = prompts[2] + 2; // the third prompt and the start of its reply
  writeFileSync(file, `${lines.slice(0, cut).join("\n")}\n`);
  return { file, rest: `${lines.slice(cut).join("\n")}\n` };
}

export function atBottom(v, cx) {
  draw(v, cx);
  v.toBottom = false;
  v.pinningUntil = 0;
  v.stickStep = null;
  v.upAt = 0;
  v.downAt = 0;
}

// The handler named `name` set on the element with this id, before the next element's id.
export function onOf(calls, id, name) {
  const at = calls.findIndex((e) => e[0] === "id" && e[1] === id);
  if (at < 0) return null;
  for (let j = at + 1; j < calls.length && calls[j][0] !== "id"; j++) if (calls[j][0] === name) return calls[j].at(-1);
  return null;
}
export const strsOf = (calls) => calls.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
export const idsIn = (calls) => calls.filter((e) => e[0] === "id").map((e) => e[1]);
export const cardOf = (v) => { H.rec = []; v.settingsCard(theme); const c = rec; H.rec = null; return c; };

export const RULES = [
  { name: "Ticket", type: "ticket", pattern: "\\bACME-(\\d+)\\b", url: "https://tracker.example/ACME-$1", example: "Fixed in ACME-412.", keepMe: 1 },
  { name: "Hash", pattern: "#(\\d+)", url: "https://h.example/$1", example: "See #58." },
];
export async function rulesPane(rules = RULES) {
  const r = await pane(fixture("--extra", "2"));
  H.keepSettings = true;
  settingsWrites.length = 0;
  r.v.applyPrefs(JSON.stringify({ textSize: 15, links: rules }));
  recordFiles[r.v.prefsPath()] = r.v.prefsRaw;
  r.v.action("settings", r.cx);
  r.v.setPage = "links";
  r.cx.pending = []; // the folder watch never ends: wait only for what follows
  return r;
}
export const settleAll = async (cx) => { for (let i = 0; i < 3; i++) { const p = cx.pending; cx.pending = []; await Promise.all(p); } };
export const lastLinks = () => JSON.parse(settingsWrites.at(-1)).links;

export function done(v) { H.keepSettings = false; H.settingsStale = false; delete recordFiles[v.prefsPath()]; }

export const SENDS = [
  { name: "Checker", prefix: "From {name}:", example: "From release-checker: two links are dead", keepMe: 1 },
  { name: "Nightly", pattern: "^\\[(?<sender>[a-z-]+)\\] ", example: "[nightly-bot] all green", on: false },
  { name: "Broken", prefix: "From:" },
  { name: "Bare", prefix: "{name} hourly" },
  { name: "Miss", prefix: "Status {name}:", example: "nothing here" },
];

export async function sendersPane(senders = SENDS, file = null) {
  const r = await pane(file ?? fixture("--extra", "2"));
  H.keepSettings = true;
  settingsWrites.length = 0;
  r.v.applyPrefs(JSON.stringify({ textSize: 15, links: RULES, senders }));
  recordFiles[r.v.prefsPath()] = r.v.prefsRaw;
  r.v.action("settings", r.cx);
  r.v.setPage = "senders";
  r.cx.pending = []; // the folder watch never ends: wait only for what follows
  return r;
}
export const lastSenders = () => JSON.parse(settingsWrites.at(-1)).senders;
export function typeSender(v, k, text, cx) { v.senderInputs[k].set_value(text); v.senderInputs[k].handlers.change({}, cx); }

export const rootOf = (v, cx) => { H.rec = []; v.render(cx); const c = rec; H.rec = null; return c; };
export const actionsOf = (c) => Object.fromEntries(c.filter((e) => e[0] === "on_action").map((e) => [e[1], e[2]]));

// Herdr's row as the pair meets it: px panes take their px, weight panes share what is left
// by weight; layout.resize from the log is applied at each step. Widths are Herdr px (the
// measured width and the 2 px frame). A drag is drag_to's rule: beside a px pane only that
// pane's px is set (the left one's when both are px); two weights trade weight with each
// other alone.
export function pairRow(total, sizes) {
  const row = { total, order: Object.keys(sizes), size: { ...sizes }, seen: 0 };
  row.widths = () => {
    const px = row.order.filter((id) => row.size[id].px != null);
    // gap: the px each divider takes (Herdr gives it back when a pane closes).
    const room = row.total - px.reduce((s, id) => s + row.size[id].px, 0) - (row.gap ?? 0) * (row.order.length - 1);
    const sw = row.order.filter((id) => row.size[id].px == null).reduce((s, id) => s + row.size[id].weight, 0);
    // colStep: the column at a weight lands on a multiple of it (as a column on the rig stayed
    // 2 px short at two weights 0.4% apart).
    // bias: px a pane at a weight lands wide by (as the Chat on the rig landed 2 px wide of
    // what its weights asked, within the weigh loop's 2 px).
    const at = (id) => { const x = (room * row.size[id].weight) / sw; return (row.colStep && id === "p3" ? Math.round(x / row.colStep) * row.colStep : Math.round(x)) + (row.bias?.[id] ?? 0); };
    return Object.fromEntries(row.order.map((id) => [id, row.size[id].px ?? at(id)]));
  };
  row.apply = () => {
    for (; row.seen < log.length; row.seen++) {
      const [kind, name, a] = log[row.seen];
      if (kind !== "run" || name !== "layout.resize" || !row.size[a.id]) continue;
      row.size[a.id] = a.px != null ? { px: a.px } : { weight: a.weight };
    }
  };
  // Herdr closes a pane: its weight goes to the pane before it.
  row.close = (id) => {
    const i = row.order.indexOf(id);
    const before = row.order[i - 1];
    if (row.size[id].weight != null && row.size[before]?.weight != null) row.size[before] = { weight: row.size[before].weight + row.size[id].weight };
    row.order.splice(i, 1);
    delete row.size[id];
  };
  row.drag = (left, dx) => {
    const i = row.order.indexOf(left);
    const right = row.order[i + 1];
    const w = row.widths();
    const L = row.size[left];
    const R = row.size[right];
    if (L.px != null) row.size[left] = { px: w[left] + dx };
    else if (R.px != null) row.size[right] = { px: w[right] - dx };
    else {
      const s = L.weight + R.weight;
      row.size[left] = { weight: (s * (w[left] + dx)) / (w[left] + w[right]) };
      row.size[right] = { weight: (s * (w[right] - dx)) / (w[left] + w[right]) };
    }
  };
  // A drag as Herdr pull request 1365 would make it: the two panes beside the divider set
  // (each keeping its kind, px rounded), and every other visible weight pane's weight set to
  // its width in px, so after it every weight in the row is in px units.
  row.drag1365 = (left, dx) => {
    const right = row.order[row.order.indexOf(left) + 1];
    const w = row.widths();
    const to = { [left]: w[left] + dx, [right]: w[right] - dx };
    for (const id of row.order) {
      const px = to[id] ?? w[id];
      if (row.size[id].px != null) { if (id in to) row.size[id] = { px: Math.round(px) }; }
      else row.size[id] = { weight: px };
    }
  };
  return row;
}
// The Chat (v, p2) and its Pinned column (w, p3) beside the terminal (p1), on a clock the
// test moves. step(ms): Herdr applies the asks, lays the row out, each pane hears its width
// (as on_size_change) and draws; deferred writes run.
// opts.total: the row's width; opts.weighed: the Chat on a weight it set, with its row's line
// known (as after the mod's own sizing), in place of px. opts.zoom: Herdr's zoom, with each
// pane hearing its width through its own on_size_change in zoomed px. The row itself is in
// layout.resize px, the unit the mod sends: Herdr 0.1.16 keeps a px span unzoomed and draws
// it at zoom times px (window.rs sized), and its drag works in the same unzoomed px, so these
// are the design px the mod measures (size.width / zoom).
export async function pairPanes(chat = 722, opts = {}) {
  const { v, cx } = await pinPane("--extra", "6");
  v.debug = false;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  // opts.bottom: a Trajectory pane (p5) along the bottom of the tab, in a split of its own
  // under the row (TRD-24), so not in pairRow's widths.
  if (opts.bottom) {
    state.panes.push({ pane: "p5", tab: "A", terminal: null, mod: "agent-threads" });
    state.shared["threads.trajByTerminal"] = { t4: { pane: "p5", dock: "bottom" } };
  }
  let now = 1_000_000;
  const real = Date.now;
  Date.now = () => now;
  const total = opts.total ?? 1806;
  const row = pairRow(total, { p1: { weight: 0.5 }, p2: { px: chat } });
  if (opts.weighed) {
    const wc = (0.5 * chat) / (total - chat);
    row.size.p2 = { weight: wc };
    v.weightNow = wc;
    v.weighLine = { a: 1 / total, b: 0.5 / total };
  }
  const panesSeen = [];
  const z = opts.zoom ?? 1;
  if (z !== 1) H.herdrSettings = { font_family: "Mono", zoom: z };
  let heard = 0;
  const onSize = new Map();
  const hear = (x, c, id) => {
    const wd = row.widths()[id] - 2;
    // Herdr calls the size handler of the last frame drawn, then draws the next.
    const h = z !== 1 ? onSize.get(x) : null;
    if (h) { heard++; h({ width: wd * z, height: 800 * z }, c); }
    else if (Math.abs(wd - (x.paneW ?? -9)) > 1) { x.paneW = wd; x.sizeAt = now; x.fitColumn(); x.shareWidth(); }
    if (z !== 1) H.rec = [];
    draw(x, c);
    if (z !== 1) { onSize.set(x, handlerAfterId(rec, "threads-root", "on_size_change")); H.rec = null; }
    c.flush(0);
  };
  const t = { v, cx, row, w: null, cxw: null, frames: panesSeen, now: () => now, heard: () => heard, restore: () => { Date.now = real; H.herdrSettings = { font_family: "Mono" }; } };
  t.step = (ms = 100) => {
    now += ms;
    row.apply();
    hear(v, cx, "p2");
    if (t.w && row.size.p3) hear(t.w, t.cxw, "p3");
    row.apply();
    panesSeen.push({ at: now, ...row.widths(), sizes: JSON.parse(JSON.stringify(row.size)) });
  };
  t.run = (ms, every = 100) => { for (let s = 0; s < ms; s += every) t.step(every); };
  hear(v, cx, "p2");
  // v opens the column: the split applies, the new pane goes in at the column's px.
  H.log = [];
  v.key(keyEv("v"), cx);
  row.apply();
  row.order.push("p3");
  row.size.p3 = { weight: 0.5 };
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  // The new pane's first width, by which the Chat sees that a terminal shares the row (alone.js).
  state.shared["threads.width"] = { ...state.shared["threads.width"], p3: row.widths().p3 - 2 };
  v.settleSplit(cx);
  row.apply();
  const props = state.props;
  state.props = { ...props, view: "pinned" };
  const w = new Threads();
  const cxw = makeCx();
  w.init(state.props, cxw);
  await settle(w);
  w.debug = false;
  state.props = props;
  t.w = w;
  t.cxw = cxw;
  return t;
}
