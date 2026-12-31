// bun test: the list of a session's agents and the count of them (mods/agent-threads/agentlist.js),
// as data (agentGroups, countWords, agoText) and drawn on the render harness. The session is made up.
import { test, expect } from "bun:test";
import { H, handlerAfterId, setup, theme } from "./render-harness.js";

setup();

const { AGENT_MORE, agentCount, agentGroups, agentInk, agentItems, agentPanel, agentStands, agoText, countWords } = await import("../mods/agent-threads/agentlist.js");
const { ratio } = await import("../mods/agent-threads/ui.js");

const NOW = 1_800_000_000_000;
const S = 1000;
const agent = (id, state, ago, more = {}) => ({ id, kind: "subagent", name: `Agent ${id}`, color: null, up: null, state, at: NOW - ago * S, last: { kind: "text", name: null, text: `${id} said this` }, ...more });
const states = (x = {}) => ({ open: 0, done: 0, failed: 0, stopped: 0, ...x });
function reply(list, runs = [], more = {}) {
  const n = states();
  for (const a of list) n[a.state]++;
  return { now: NOW, agents: list, count: list.length, states: n, runs, run_count: runs.length, ...more };
}
const run = (id, state, ago, by, more = {}) => ({ run: id, name: `Run ${id}`, state, count: Object.values(by).reduce((a, b) => a + b, 0), states: states(by), started: null, at: NOW - ago * S, ...more });
const ids = (g) => g.rows.map((r) => r.key.slice(2));
const group = (sum, stands) => sum.groups.find((g) => g.stands === stands);
// Every call a drawing makes, and the texts in it.
function calls(draw) { H.rec = []; const out = draw(); const c = H.rec; H.rec = null; return { out, c }; }
const texts = (c) => c.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
const words = (draw) => texts(calls(draw).c);

test("working comes first, then failed, stopped and done, each with its newest first", () => {
  const sum = agentGroups(reply([agent("old", "done", 90), agent("w1", "open", 40), agent("f", "failed", 20), agent("s", "stopped", 5), agent("new", "done", 10), agent("w2", "open", 12)]), { works: true });
  expect(sum.groups.map((g) => [g.title, g.count, ids(g)])).toEqual([["Working", 2, ["w2", "w1"]], ["Failed", 1, ["f"]], ["Stopped", 1, ["s"]], ["Done", 2, ["new", "old"]]]);
  expect([sum.total, sum.working, sum.failed, sum.stopped, sum.done]).toEqual([6, 2, 1, 1, 2]);
});

test("an open agent is working only while its session runs; after that it was stopped", () => {
  expect([agentStands("open", true), agentStands("open", false)]).toEqual(["working", "stopped"]);
  expect(["done", "failed", "stopped"].map((s) => agentStands(s, true))).toEqual(["done", "failed", "stopped"]);
  const sum = agentGroups(reply([agent("a", "open", 5)], [run("r", "open", 3, { open: 2, done: 1 })]), { works: false });
  expect(sum.groups.map((g) => [g.stands, g.count, ids(g)])).toEqual([["stopped", 3, ["r", "a"]]]);
  expect([sum.working, sum.stopped, sum.done]).toEqual([0, 3, 1]);
});

test("a run is one row, and its agents are counted one by one where they stand", () => {
  const sum = agentGroups(reply([agent("a", "done", 60)], [run("r", "open", 5, { open: 3, done: 4, failed: 2 })]), { works: true });
  expect([sum.total, sum.working, sum.failed, sum.done]).toEqual([10, 3, 2, 5]);
  const [r] = group(sum, "working").rows;
  expect([r.open, r.name, r.tag, r.said, r.bad]).toEqual([{ run: "r" }, "Run r", "workflow", "4 of 9 agents done", "2 failed"]);
  // A run that has ended has nobody at work, whatever its files leave open.
  expect(agentGroups(reply([], [run("e", "stopped", 5, { open: 2, done: 1 })]), { works: true }).working).toBe(0);
});

test("a group's head says how many of its agents are inside runs listed elsewhere", () => {
  const sum = agentGroups(reply([agent("a", "failed", 60)], [run("r", "done", 5, { done: 7, failed: 2 })]));
  expect(sum.groups.map((g) => [g.stands, g.count, ids(g), g.inside])).toEqual([["failed", 3, ["a"], 2], ["done", 7, ["r"], 0]]);
  expect(words(() => agentPanel(theme, sum))).toContain("2 in workflow runs");
  // "other" where the group shows a run of its own.
  expect(words(() => agentPanel(theme, agentGroups(reply([], [run("r", "done", 5, { done: 7 }), run("q", "failed", 6, { done: 2, failed: 1 })]))))).toContain("2 in other workflow runs");
  expect(words(() => agentPanel(theme, agentGroups(reply([], [run("r", "failed", 5, { done: 1, failed: 1 }), run("q", "done", 6, { done: 2, failed: 1 })]))))).toContain("1 in another workflow run");
  // With no failed agent of its own the group is there still, and leads with nothing else.
  expect(agentGroups(reply([], [run("r", "done", 5, { done: 7, failed: 2 })])).groups.map((g) => [g.stands, g.rows.length, g.inside])).toEqual([["failed", 0, 2], ["done", 1, 0]]);
  expect(agentItems(agentGroups(reply([], [run("r", "done", 5, { done: 7, stopped: 1 })]))).slice(0, 2)).toEqual([{ head: "Stopped · 1" }, { note: "1 in a workflow run" }]);
  expect(agentGroups(reply([], [run("r", "open", 5, { open: 1, done: 7 })]), { works: true }).groups.map((g) => g.stands)).toEqual(["working"]);
});

test("a run with no name on disk, and an agent with none, still have one", () => {
  const sum = agentGroups(reply([agent("a1", "done", 9, { name: null })], [run("r", "done", 5, { done: 1 }, { name: null })]));
  expect(group(sum, "done").rows.map((r) => [r.name, r.tag])).toEqual([["Workflow", "workflow"], ["a1", ""]]);
});

test("an agent stands under the one that started it when both are in the same group", () => {
  const sum = agentGroups(reply([agent("kid", "open", 1, { up: "boss" }), agent("other", "open", 5), agent("boss", "open", 30), agent("grandkid", "open", 2, { up: "kid" }), agent("deep", "open", 3, { up: "grandkid" }), agent("gone", "done", 4, { up: "boss" })]), { works: true });
  expect(group(sum, "working").rows.map((r) => [r.key, r.depth])).toEqual([["a:boss", 0], ["a:kid", 1], ["a:grandkid", 2], ["a:deep", 2], ["a:other", 0]]);
  expect(group(sum, "done").rows.map((r) => [r.key, r.depth])).toEqual([["a:gone", 0]]);
});

test("agents that name each other as starter, or themselves, are each listed once", () => {
  const sum = agentGroups(reply([agent("a", "done", 1, { up: "b" }), agent("b", "done", 2, { up: "a" }), agent("c", "done", 3, { up: "c" })]));
  expect(ids(group(sum, "done")).sort()).toEqual(["a", "b", "c"]);
});

test("a starter stands where the newest agent it started does", () => {
  const busy = Array.from({ length: 25 }, (_, i) => agent(`b${i}`, "open", i + 10));
  const rows = group(agentGroups(reply([agent("fresh", "open", 1, { up: "boss" }), ...busy, agent("older", "open", 50, { up: "boss" }), agent("boss", "open", 900)]), { works: true }), "working").rows;
  expect(rows.slice(0, 4).map((r) => r.key)).toEqual(["a:boss", "a:fresh", "a:older", "a:b0"]);
});

test("a run with no end on disk and nobody left at work stands with its agents", () => {
  const where = (by, works = true) => agentGroups(reply([agent("w", "open", 1)], [run("r", "open", 5, by)]), { works }).groups.map((g) => [g.stands, g.count, ids(g)]);
  expect(where({ done: 3 })).toEqual([["working", 1, ["w"]], ["done", 3, ["r"]]]);
  expect(where({ done: 3 }, false)).toEqual([["stopped", 1, ["w"]], ["done", 3, ["r"]]]);
  expect(where({ failed: 2 })).toEqual([["working", 1, ["w"]], ["failed", 2, ["r"]]]);
  expect(where({ done: 2, open: 1 })).toEqual([["working", 2, ["w", "r"]]]);
});

test("a run that failed with no failed agent says so, and its head has no zero", () => {
  const sum = agentGroups(reply([], [run("r", "failed", 5, { done: 2 })]));
  expect(agentItems(sum).map((x) => x.head ?? x.row.key)).toEqual(["Failed", "r:r"]);
  expect([sum.groups[0].rows[0].said, sum.groups[0].rows[0].bad]).toEqual(["2 of 2 agents done", "failed"]);
});

test("done shows four, and each press of Show more brings the next ones", () => {
  const all = Array.from({ length: 130 }, (_, i) => agent(`d${i}`, "done", i + 1));
  const at = (more) => { const g = group(agentGroups(reply(all), { more }), "done"); return [g.count, g.rows.length, g.left]; };
  expect(at({})).toEqual([130, 4, 126]);
  expect(at({ done: 1 })).toEqual([130, 4 + AGENT_MORE, 126 - AGENT_MORE]);
  expect(at({ done: 9 })).toEqual([130, 130, 0]);
  const tell = (more) => words(() => agentPanel(theme, agentGroups(reply(all), { more }))).filter((x) => /^Show/.test(x));
  expect([tell({}), tell({ done: 2 }), tell({ done: 3 })]).toEqual([["Show 50 more"], ["Show 26 more"], []]);
});

test("the numbers are of all agents, also when the reply lists fewer", () => {
  const cut = reply([agent("w", "open", 1), agent("d", "done", 2)], [], { count: 1343, states: states({ open: 1, done: 1340, failed: 2 }) });
  const sum = agentGroups(cut, { works: true });
  expect(countWords(sum).map(([x]) => x)).toEqual(["1,343 agents", "1 working", "2 failed"]);
  expect(sum.groups.map((g) => [g.stands, g.count, g.rows.length, g.unlisted])).toEqual([["working", 1, 1, 0], ["failed", 2, 0, 2], ["done", 1340, 1, 1339]]);
  const said = words(() => agentPanel(theme, sum));
  expect(said).toContain("1,339 older ones are not listed");
  expect(said).toContain("2 older ones are not listed");
  // Not while a press can still show some of the listed ones.
  const more = agentGroups(reply(Array.from({ length: 6 }, (_, i) => agent(`d${i}`, "done", i)), [], { count: 9, states: states({ done: 9 }) }));
  expect([more.groups[0].left, more.groups[0].unlisted]).toEqual([2, 3]);
  expect(words(() => agentPanel(theme, more)).filter((x) => /not listed/.test(x))).toEqual([]);
});

test("more runs than were listed put a plus on the total", () => {
  const sum = agentGroups(reply([], [run("r", "done", 1, { done: 9 })], { run_count: 700 }));
  expect(countWords(sum)).toEqual([["9+ agents", false]]);
  expect(agentItems(sum).at(-1)).toEqual({ note: "699 older workflow runs are not listed" });
});

test("the count says who works and who failed, and at 300 px only how many work", () => {
  const sum = agentGroups(reply([agent("a", "open", 1), agent("b", "failed", 2)]), { works: true });
  expect(countWords(sum)).toEqual([["2 agents", false], ["1 working", false], ["1 failed", true]]);
  // In a narrow pane who works; the bare number only where that has no room.
  expect(countWords(sum, true)).toEqual([["1 agent working", false]]);
  expect(countWords(sum, true, true)).toEqual([["2 agents", false], ["1", false]]);
  const two = agentGroups(reply([agent("a", "open", 1), agent("b", "open", 2), agent("c", "done", 3)]), { works: true });
  expect(countWords(two, true)).toEqual([["2 agents working", false]]);
  for (const tiny of [false, true]) expect(countWords(agentGroups(reply([agent("a", "done", 1), agent("b", "failed", 2)])), true, tiny)).toEqual([["2 agents", false]]);
  expect(countWords(agentGroups(reply([agent("a", "done", 1)])))).toEqual([["1 agent", false]]);
});

test("a session without agents has no count, and its list says so", () => {
  const none = agentGroups(reply([]));
  expect(agentCount(theme, none)).toBeNull();
  expect(agentCount(theme, null)).toBeNull();
  expect(words(() => agentPanel(theme, none))).toEqual(["Agents", "No agents in this session"]);
  expect(words(() => agentPanel(theme, null))).toEqual(["Agents", "Reading the agents"]);
  expect(words(() => agentPanel(theme, null, { note: "Not readable" }))).toEqual(["Agents", "Not readable"]);
});

test("a row says what the agent said last, or the call it made after that", () => {
  const said = (a) => agentGroups(reply([a]), { works: true }).groups[0].rows[0].said;
  expect(said(agent("a", "done", 1))).toBe("a said this");
  expect(said(agent("a", "done", 1, { last: { kind: "text", name: null, text: "Two files: **cart/total.ts** and `cart/receipt.ts`" } }))).toBe("Two files: cart/total.ts and cart/receipt.ts");
  // A call's words are not Markdown.
  expect(said(agent("a", "open", 1, { last: { kind: "call", name: "Bash", text: "ls **/*.ts" } }))).toBe("Bash ls **/*.ts");
  expect(said(agent("a", "open", 1, { last: { kind: "call", name: "Read", text: "cart/total.ts" } }))).toBe("Read cart/total.ts");
  expect(said(agent("a", "open", 1, { last: { kind: "call", name: "mcp__tracker__get_issue", text: null } }))).toBe("get_issue");
  expect([said(agent("a", "open", 1, { last: null })), said(agent("a", "done", 1, { last: null }))]).toEqual(["Starting", ""]);
  expect(words(() => agentPanel(theme, agentGroups(reply([agent("f", "failed", 1, { last: null })]))))).toContain("Failed");
});

test("how long ago is counted from the server's clock, in one part", () => {
  const at = (s) => agoText(NOW - s * S, NOW);
  expect([0, -30, 1, 59, 60, 3599, 3600, 86399, 86400 * 3].map(at)).toEqual(["now", "now", "1s", "59s", "1m", "59m", "1h", "23h", "3d"]);
  expect([agoText(null, NOW), agoText(NOW, undefined)]).toEqual(["", ""]);
  expect(agentGroups(reply([agent("a", "done", 180)])).groups[0].rows[0].ago).toBe("3m");
});

test("a click opens the agent or the run, shows more, and closes", () => {
  const done = Array.from({ length: 6 }, (_, i) => agent(`d${i}`, "done", i + 10));
  const got = [];
  const act = { open: (x) => got.push(x), more: (g) => got.push(g), close: () => got.push("close") };
  const cx = { stop_propagation() {} };
  const press = (id, opts = {}) => {
    const { c } = calls(() => agentPanel(theme, agentGroups(reply(done, [run("r", "done", 1, { done: 2 })])), { act, ...opts }));
    const at = c.findIndex(([n, x]) => n === "id" && x === id);
    expect(at).toBeGreaterThan(-1);
    c.slice(at).find(([n]) => n === "on_click")[1]({}, cx);
  };
  press("th-agent-r:r"); press("th-agent-a:d0"); press("th-agents-more-done"); press("th-agents-close"); press("th-agents-back", { narrow: true });
  expect(got).toEqual([{ run: "r" }, { agent: "d0" }, "done", "close", "close"]);
  const { c } = calls(() => agentCount(theme, agentGroups(reply(done)), { toggle: () => got.push("count") }));
  handlerAfterId(c, "th-agents-count", "on_click")?.({}, cx) ?? c.find(([n]) => n === "on_click")[1]({}, cx);
  expect(got.filter((x) => x === "count").length).toBeGreaterThan(0);
});

test("a run's own list goes back to the list at both widths, and names an empty one", () => {
  const cx = { stop_propagation() {} };
  for (const narrow of [false, true]) {
    const got = [];
    const { c } = calls(() => agentPanel(theme, agentGroups(reply([])), { title: "Review", narrow, back: "Back to the list", empty: "No agents in this run", act: { back: () => got.push("back"), close: () => got.push("close") } }));
    expect(texts(c)).toEqual(["Review", "No agents in this run"]);
    expect(c.some(([n, x]) => n === "tooltip" && x === "Back to the list")).toBe(true);
    c.slice(c.findIndex(([n, x]) => n === "id" && x === "th-agents-back")).find(([n]) => n === "on_click")[1]({}, cx);
    expect(got).toEqual(["back"]);
    expect(c.some(([n, x]) => n === "id" && x === "th-agents-close")).toBe(!narrow);
  }
});

test("the picked row alone is marked", () => {
  const sum = agentGroups(reply([agent("a", "done", 1), agent("b", "done", 2)], [run("r", "done", 3, { done: 9 })]));
  const marks = (picked) => calls(() => agentPanel(theme, sum, { picked })).c.filter(([n, x]) => n === "bg" && x === theme.selected).length;
  expect([marks("a:b"), marks("r:r"), marks(null)]).toEqual([1, 1, 0]);
});

test("the count tells all of it when the pointer rests on it, also at 300 px", () => {
  const { c } = calls(() => agentCount(theme, agentGroups(reply([agent("a", "open", 1), agent("b", "failed", 2)]), { works: true }), { narrow: true }));
  expect(c.find(([n]) => n === "tooltip")[1]).toBe("2 agents · 1 working · 1 failed");
});

test("a tile's letter reads on its colour, and an agent without a colour is never red", () => {
  const light = { ...theme, background: "#ffffff", foreground: "#1f1f1f" };
  for (const t of [theme, light]) for (let i = 0; i < 40; i++) {
    const ink = agentInk(t, { key: `a:${i}`, color: null });
    expect(ink.bg).not.toBe(t.ansi1);
    expect(ratio(ink.fg, ink.bg)).toBeGreaterThan(3);
  }
  expect(agentInk(theme, { key: "a:x", color: "red" }).bg).toBe(theme.ansi1);
  expect(agentInk(theme, { key: "a:x", color: "toString" })).toEqual(agentInk(theme, { key: "a:x", color: null }));
});

test("a reply with parts missing draws, and an unknown state is not called done", () => {
  for (const x of [{}, { agents: null }, { agents: [{ id: "a" }], count: 1 }, { runs: [{ run: "r" }], run_count: 1 }]) expect(() => agentPanel(theme, agentGroups(x))).not.toThrow();
  expect(agentGroups({ agents: [{ id: "a", state: "paused" }], count: 1 }, { works: true }).groups[0].stands).toBe("stopped");
});
