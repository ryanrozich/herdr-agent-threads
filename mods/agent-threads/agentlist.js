// agent-threads: the list of a session's agents, and the count of them at the top of the Chat.
// Both are made from the session server's reply to `agents` (docs/protocol.md) in two steps:
// agentGroups works out what is said, as data, and agentCount and agentPanel draw it. Nothing
// here asks the server, keeps state or reads a clock: the pane hands in the reply, whether the
// session still runs, the time and what a click does.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { ICON } from "./shared.js";
import { alpha, ratio } from "./ui.js";
import { fmtCount } from "./core/turns.js";
import { flattenMd } from "./core/words.js";

// The groups, in the order they are listed, with their titles. How many rows of each show at
// first: work and faults are what a reader looks for, and of the rest the newest are enough.
export const AGENT_GROUPS = [["working", "Working", 20], ["failed", "Failed", 20], ["stopped", "Stopped", 4], ["done", "Done", 4]];
// How many rows more a press of "Show more" brings: a session can have over a thousand agents.
export const AGENT_MORE = 50;
// An agent stands under the one that started it, set in by this much, twice at most: past that
// a name has no room at 300 px.
const AGENT_IN = 20;
const AGENT_DEPTH = 2;

const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const agents = (n, plus = "") => `${fmtCount(n)}${plus} agent${n === 1 ? "" : "s"}`;

// How long ago, in one part: "now", "40s", "3m", "5h", "2d". "" when the time is not known.
export function agoText(at, now) {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return "";
  const s = Math.floor((now - at) / 1000);
  if (s < 1) return "now";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
}

// Where an agent or a run is listed. The server's `open` says only that nothing on disk ends
// it: it is at work while its session runs, also after the turn that started it has ended, and
// was cut off in a session that no longer runs.
export function agentStands(state, works) {
  if (state === "done" || state === "failed") return state;
  return state === "open" && works ? "working" : "stopped";
}

// The line under a name: what the agent said last, or the call it made after that.
function saidLast(a, stands) {
  const l = a.last;
  if (!l) return stands === "working" ? "Starting" : "";
  // A tool of an MCP server is named by its own last part.
  return l.kind === "call" ? [String(l.name ?? "").replace(/^mcp__.*__/, ""), l.text].filter(Boolean).join(" ") : flattenMd(String(l.text ?? ""));
}

const agentRow = (a, works, now) => {
  const stands = agentStands(a.state, works);
  return { key: `a:${a.id}`, open: { agent: a.id }, name: a.name || a.id, tag: a.kind === "teammate" ? "teammate" : "", stands, said: saidLast(a, stands), bad: stands === "failed" ? "all" : null, ago: agoText(a.at, now), at: a.at ?? 0, up: a.up ?? null, color: a.color ?? null, depth: 0 };
};

// How many stand where, from the server's counts by state.
function standing(states, works) {
  const n = { working: 0, failed: count(states?.failed), stopped: count(states?.stopped), done: count(states?.done) };
  n[agentStands("open", works)] += count(states?.open);
  return n;
}

// Where a run is listed. One that has no end on disk but nobody left at work stands with its
// agents: "Working · 1" over a run with "3 of 3 agents done" would read as a wrong count.
function runStands(r, works) {
  if (r.state !== "open" || count(r.states?.open)) return agentStands(r.state, works);
  return count(r.states?.done) ? "done" : count(r.states?.failed) ? "failed" : agentStands("open", works);
}

// A run is one row: how many of its agents are done, and how many failed.
const runRow = (r, works, now) => {
  const n = count(r.count);
  const failed = count(r.states?.failed);
  const stands = runStands(r, works);
  return { key: `r:${r.run}`, open: { run: r.run }, run: true, name: r.name || "Workflow", tag: "workflow", stands, said: `${fmtCount(count(r.states?.done))} of ${agents(n)} done`, bad: failed ? `${fmtCount(failed)} failed` : stands === "failed" ? "failed" : null, ago: agoText(r.at, now), at: r.at ?? 0, up: null, color: null, depth: 0 };
};

// The rows of one group, newest first, each followed by the agents it started that are in the
// same group: a starter stands where the newest of them does, so that a fresh one is not far
// down under an old one. One whose starter is elsewhere, or that comes round to itself, is a
// row of its own.
function nested(rows) {
  const by = new Map(rows.filter((r) => !r.run).map((r) => [r.open.agent, r]));
  const under = new Map();
  const top = [];
  const placed = new Set();
  for (const r of rows) {
    for (let x = r; x && !placed.has(x.key);) {
      placed.add(x.key);
      const up = x.up === x.open.agent ? null : by.get(x.up) ?? null;
      if (!up) top.push(x);
      else if (under.has(x.up)) under.get(x.up).push(x);
      else under.set(x.up, [x]);
      x = up;
    }
  }
  const out = [];
  const seen = new Set();
  const add = (from) => {
    const todo = [[from, 0]];
    while (todo.length) {
      const [r, depth] = todo.pop();
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      out.push({ ...r, depth: Math.min(depth, AGENT_DEPTH) });
      const kids = r.run ? [] : under.get(r.open.agent) ?? [];
      for (let i = kids.length - 1; i >= 0; i--) todo.push([kids[i], depth + 1]);
    }
  };
  for (const r of top) add(r);
  for (const r of rows) add(r);
  return out;
}

// What the count and the list say of a reply to `agents`:
// { total, working, failed, stopped, done, older, groups: [{ stands, title, count, rows, left, unlisted, inside }] }.
// works: whether the session's terminal still runs, not only its turn: an agent in the
// background goes on after it. For a run's own agents, whether the run is open as well. now: the time on
// the machine the session is on, which is the reply's `now` and what has passed since.
// more: how often "Show more" was pressed, by group.
// The numbers are of agents, those inside a run counted one by one, and of all of them, also of
// those the reply does not list. older: how many runs it left out, whose agents are in no number. left: a group's rows that are not shown yet. unlisted: how many of
// its agents the reply left out, which no press can show. inside: how many of its agents are in
// runs that stand in another group, so that the head's number and the rows under it agree.
export function agentGroups(reply, { works = false, now = reply?.now ?? Date.now(), more = {} } = {}) {
  const list = Array.isArray(reply?.agents) ? reply.agents : [];
  const runs = Array.isArray(reply?.runs) ? reply.runs : [];
  const own = standing(reply?.states, works);
  const n = { ...own };
  let total = count(reply?.count);
  const inside = { working: 0, failed: 0, stopped: 0, done: 0 };
  for (const r of runs) {
    total += count(r.count);
    // An open run is at work with its session; the agents of one that has ended are not.
    for (const [k, x] of Object.entries(standing(r.states, works && r.state === "open"))) {
      n[k] += x;
      if (k !== runStands(r, works)) inside[k] += x;
    }
  }
  // Newest first across agents and runs; the server's order holds between equals.
  const rows = [...list.map((a) => agentRow(a, works, now)), ...runs.map((r) => runRow(r, works, now))].sort((a, b) => b.at - a.at);
  const groups = [];
  for (const [stands, title, first] of AGENT_GROUPS) {
    const all = nested(rows.filter((r) => r.stands === stands));
    const unlisted = Math.max(0, own[stands] - all.filter((r) => !r.run).length);
    // A run with a failed or stopped agent can itself be done, and its row far down: the group
    // says so with no row of its own.
    if (!all.length && !unlisted && !((stands === "failed" || stands === "stopped") && inside[stands])) continue;
    const show = first + AGENT_MORE * count(more[stands]);
    groups.push({ stands, title, count: n[stands], rows: all.slice(0, show), left: Math.max(0, all.length - show), unlisted, inside: inside[stands] });
  }
  return { total, ...n, older: Math.max(0, count(reply?.run_count) - runs.length), groups };
}

// The words of the count: "22 agents · 4 working · 1 failed". In a narrow pane "4 agents working",
// or "22 agents" when none is; in a tiny one, where that would reach the buttons beside it,
// "22 agents · 4". A "+" follows the total when there are more runs than were listed.
export function countWords(sum, narrow = false, tiny = false) {
  if (narrow && !tiny && sum.working) return [[`${agents(sum.working)} working`, false]];
  const out = [[agents(sum.total, sum.older ? "+" : ""), false]];
  if (sum.working) out.push([narrow ? fmtCount(sum.working) : `${fmtCount(sum.working)} working`, false]);
  if (sum.failed && !narrow) out.push([`${fmtCount(sum.failed)} failed`, true]);
  return out;
}

// A teammate's colour by the name Claude Code gives it, in the theme's own colours. Another
// agent keeps one by its id; red is left out of those, since red says failed here.
const BY_NAME = { red: "ansi1", green: "ansi2", yellow: "ansi3", orange: "ansi3", blue: "ansi4", purple: "ansi5", pink: "ansi5", cyan: "ansi6" };
const BY_ID = ["ansi2", "ansi3", "ansi4", "ansi5", "ansi6"];
export function agentInk(t, r) {
  let h = 0;
  for (let i = 0; i < r.key.length; i++) h = (h * 31 + r.key.charCodeAt(i)) >>> 0;
  const name = Object.hasOwn(BY_NAME, r.color ?? "") ? BY_NAME[r.color] : BY_ID[h % BY_ID.length];
  const bg = t[name] ?? t.muted;
  return { bg, fg: (ratio(t.background, bg) ?? 0) >= (ratio(t.foreground, bg) ?? 0) ? t.background : t.foreground };
}

function agentTile(t, r) {
  const box = div().size(18).mt(1).flex_none().rounded(5).flex().items_center().justify_center();
  if (r.run) return box.bg(t.raised).child(svg(ICON("list")).size(11).text_color(t.muted));
  const ink = agentInk(t, r);
  return box.bg(ink.bg).text_color(ink.fg).text_size(10.5).font_semibold().child(([...r.name.trim()][0] ?? "?").toUpperCase());
}

function agentLine(t, r, { act, picked }) {
  return h_flex().id(`th-agent-${r.key}`).flex_none().ml(r.depth * AGENT_IN).px(6).py(5).gap(8).items_start().min_w(0).rounded(6)
    .when(r.key === picked, (el) => el.bg(t.selected))
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { cx.stop_propagation(); act.open?.(r.open, cx); })
    .child(agentTile(t, r))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(r.name))
          .when(Boolean(r.tag), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(r.tag))))
        .when(Boolean(r.ago), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(r.ago))))
      .when(Boolean(r.said || r.bad), (el) => el.child(h_flex().min_w(0).text_size(12).text_color(r.bad === "all" ? t.blocked : t.muted)
        .child(div().min_w(0).truncate().child(r.said || "Failed"))
        .when(Boolean(r.bad) && r.bad !== "all", (x) => x.child(div().flex_none().text_color(t.blocked).child(`\u00a0· ${r.bad}`))))));
}

// The count at the top of the Chat. null for a session without agents, which looks as it did.
// on: the list or an agent is open. toggle(cx): what a click does.
export function agentCount(t, sum, { narrow = false, tiny = false, on = false, toggle } = {}) {
  if (!sum?.total) return null;
  return h_flex().id("th-agents-count").flex_none().h(22).px(8).items_center().rounded(6).border_1().border_color(t.border)
    .bg(on ? t.selected : t.raised).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(11.5).text_color(t.foreground)
    .tooltip(countWords(sum).map(([text]) => text).join(" · "))
    .on_click((_e, cx) => { cx.stop_propagation(); toggle?.(cx); })
    .children(countWords(sum, narrow, tiny).map(([text, bad], i) => div().when(bad, (el) => el.text_color(t.blocked)).child(i ? `\u00a0· ${text}` : text)));
}

// "1 in a workflow run", "2 in workflow runs", with "other" where the group shows a run itself.
function insideText(g) {
  const other = g.rows.some((r) => r.run);
  return g.inside === 1 ? `1 in ${other ? "another" : "a"} workflow run` : `${fmtCount(g.inside)} in ${other ? "other " : ""}workflow runs`;
}

// The lines of the list, in order: { head }, { row }, { more, stands } and { note }. Each is a
// child of the scrolling part, so a line's index here is the one its scroll handle takes.
export function agentItems(sum) {
  const out = [];
  for (const g of sum?.groups ?? []) {
    // No number where it would be 0: a run that failed as a whole, with no failed agent.
    out.push({ head: g.count ? `${g.title} · ${fmtCount(g.count)}` : g.title });
    for (const row of g.rows) out.push({ row });
    if (g.left > 0) out.push({ more: Math.min(AGENT_MORE, g.left), stands: g.stands });
    else if (g.unlisted > 0) out.push({ note: `${fmtCount(g.unlisted)} older ${g.unlisted === 1 ? "one is" : "ones are"} not listed` });
    if (g.inside > 0) out.push({ note: insideText(g) });
  }
  if (sum?.older) out.push({ note: `${fmtCount(sum.older)} older workflow run${sum.older === 1 ? " is" : "s are"} not listed` });
  return out;
}

function agentItem(t, x, look) {
  if (x.row) return agentLine(t, x.row, look);
  if (x.head) return div().flex_none().px(6).pt(12).pb(4).text_size(11.5).text_color(t.dim).child(x.head);
  if (x.note) return div().flex_none().px(6).py(4).text_size(11.5).text_color(t.dim).child(x.note);
  return h_flex().flex_none().child(div().id(`th-agents-more-${x.stands}`).ml(6).mt(4).h(24).px(8).flex().items_center().rounded(6)
    .bg(t.raised).cursor_pointer().hover((s) => s.bg(alpha(t.foreground, 0.16))).text_size(11.5).text_color(t.foreground)
    .on_click((_e, cx) => { cx.stop_propagation(); look.act.more?.(x.stands, cx); })
    .child(`Show ${x.more} more`));
}

// The list with its head, as wide as it is given. sum: agentGroups' answer, or null before the
// first reply; note: a line in place of the list (why it could not be read); empty: the line
// for a list with nobody in it. picked: the key of the row that is open or selected.
// back: for a run's own agents, the tip of the arrow to where it was opened from. narrow: the
// list stands in the Chat's place, so without a back the arrow leads to the Chat.
// act: open({ agent } or { run }, cx), more(group, cx), back(cx), close(cx).
export function agentPanel(t, sum, { title = "Agents", narrow = false, back = null, note = null, empty = "No agents in this session", picked = null, scroll = null, act = {} } = {}) {
  const button = (id, icon, tip, go) => div().id(id).flex_none().size(24).flex().items_center().justify_center().rounded(5).cursor_pointer()
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
    .on_click((_e, cx) => { cx.stop_propagation(); go?.(cx); })
    .child(svg(ICON(icon)).size(14));
  const say = note ?? (!sum ? "Reading the agents" : sum.total || sum.groups.length || sum.older ? null : empty);
  const body = v_flex().id("th-agents-list").flex_1().min_h(0).px(6).pb(10).overflow_y_scrollbar().when(Boolean(scroll), (el) => el.track_scroll(scroll));
  return v_flex().size_full().min_w(0).min_h(0).bg(t.background)
    .child(h_flex().flex_none().h(38).px(narrow || back ? 8 : 12).gap(6).items_center().border_b_1().border_color(t.border)
      .when(Boolean(back) || narrow, (el) => el.child(button("th-agents-back", "chevron-left", back ?? "Back to the chat", back ? act.back : act.close)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(title))
      .when(!narrow, (el) => el.child(button("th-agents-close", "x", "Close", act.close))))
    .child(say != null
      ? body.child(div().px(6).pt(12).text_size(12.5).text_color(t.muted).child(say))
      : body.children(agentItems(sum).map((x) => agentItem(t, x, { act, picked }))));
}
