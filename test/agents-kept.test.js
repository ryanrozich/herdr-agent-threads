// bun test: what a visit to one of a session's agents leaves as it was, and what the list does with
// the Inspector's place (agentsview.js): after the terminal closed, the Chat's rows, the settings,
// another pane on the terminal, commands, the memory guard. With the real session server and
// made-up files.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { click, has, lines, open, says, session, shows, side, until, words } from "./agents-harness.js";
import { frame, H, keyEv, makeCx, settingsWrites, setup, Threads, unsliced } from "./render-harness.js";
import { cleanup, settingsFile, sleep, turnText } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

// After the harness, which stands in for Herdr's own modules.
const { agentsDue } = await import("../mods/agent-threads/agentsview.js");
const { windowBytes } = await import("../mods/agent-threads/budget.js");
const { AGENTS_KEY } = await import("../mods/agent-threads/shared.js");
const { commandTaker } = await import("../mods/agent-threads/ui.js");

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);
const enter = async (p, S, id = "a2") => { click(p, "th-agents-count"); click(p, `th-agent-a:${id}`); await shows(p, S.of(id)); };
const rows = (v) => v.rowsMemo.map((r) => r.turn?.prompt).filter(Boolean);

test("after the terminal has closed an agent still opens, and the way back leads to the session", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  H.state.terminals = [];
  await until(p, () => v.res.ended === "closed", "the terminal's end");
  await enter(p, S);
  // At work when its file was last written, but nothing runs it now.
  await until(p, () => v.agentIn.stands === "stopped", "its state");
  expect(words(frame(v, cx))).toContain("Stopped");
  click(p, "th-agent-back");
  await shows(p, S.file);
  expect(v.res.ended).toBe("closed");
});

test("the rows after a visit are the session's, also with as many turns and changes as the agent's", async () => {
  settingsFile({ agentTurns: true, agentRail: true });
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  H.state.terminals[0].status = "working";
  await sleep(100);
  frame(v, cx);
  const was = v.current().version;
  await enter(p, S);
  for (let n = 30; v.current().version < was; n++) {
    const at = v.current().version;
    appendFileSync(S.open, lines(says(n, "", { ...side, message: { id: `m${n}`, role: "assistant", model: "claude-haiku-4-5", content: [{ type: "tool_use", id: `toolu_${n}`, name: "Grep", input: { pattern: "x" } }], stop_reason: "tool_use" } })));
    await until(p, () => v.current().version > at, "what it wrote");
  }
  frame(v, cx);
  // Whatever it is made of, the same key must not keep the agent's rows.
  const key = v.rowsKey;
  expect(rows(v)[0]).toBe("Find the rules");
  click(p, "th-agent-back");
  v.agentsClose(cx);
  v.openHeld = () => key;
  frame(v, cx);
  expect(rows(v)[0]).toBe("Add up the cart");
});

test("the settings card's switches for agent messages leave the setting alone in an agent", async () => {
  H.keepSettings = true;
  try {
    settingsFile({ agentTurns: true, agentRail: true });
    const S = session();
    const p = await open(S.file);
    const { v, cx } = p;
    await enter(p, S);
    settingsWrites.length = 0;
    v.action("settings", cx);
    const c = frame(v, cx);
    for (const id of ["th-set-agents", "th-set-agent-rail"]) {
      click(p, id, c);
      expect(v.toast?.text ?? words(frame(v, cx)).join(" ")).toContain("Every message is shown in an agent's chat");
    }
    cx.flush(0, 1);
    await sleep(200);
    expect(settingsWrites).toEqual([]);
    v.closeSettings();
    click(p, "th-agent-back");
    expect([v.prefs.agentTurns, v.prefs.agentRail]).toEqual([true, true]);
  } finally { H.keepSettings = false; }
});

test("a second pane on the terminal takes over the session, and never the agent another pane shows", async () => {
  const S = session();
  const p = await open(S.file);
  H.state.panes.push({ pane: "p9", tab: "A", terminal: null, mod: "agent-threads" });
  const second = async () => {
    H.state.props = { terminal: p.v.terminal, debug: true };
    const w = unsliced(new Threads());
    const cx = makeCx();
    w.init(H.state.props, cx);
    for (let i = 0; i < 5; i++) { cx.flush(200, 2); await sleep(50); }
    const got = [w.pinned ?? null, w.current()?.file ?? null];
    w.close();
    return got;
  };
  p.v.pinnedVia = "named";
  expect(await second()).toEqual([null, S.file]);
  await enter(p, S);
  expect(await second()).toEqual([null, null]);
});

test("a command for the search or the outline goes to the agent that is open beside the Chat", () => {
  const panes = [{ pane: "chat", mod: "agent-threads" }, { pane: "side", mod: "agent-threads", focused: true }];
  const maps = { byTerminal: { t4: { pane: "chat" } }, trajByTerminal: { t4: { pane: "side" } }, pinnedByTerminal: {}, sideIds: new Set(["side"]) };
  const taker = (name, agents) => panes.filter((me) => commandTaker({ panes, me, ...maps, side: me.pane === "side", name, agents })).map((x) => x.pane).join();
  const all = ["filter", "filter:tax", "outline", "agents", "pinned", "latest"];
  expect(all.map((n) => taker(n, { t4: { agent: true } }))).toEqual(["side", "side", "side", "side", "chat", "side"]);
  for (const agents of [null, {}, { t4: { agent: false } }, { t5: { agent: true } }]) expect(all.map((n) => taker(n, agents))).toEqual(["chat", "chat", "chat", "chat", "chat", "side"]);
});

test("what is shared about the list says whether an agent is open in it", async () => {
  const S = session();
  const p = await open(S.file);
  const said = () => H.state.shared[AGENTS_KEY]?.[p.v.terminal]?.agent ?? null;
  click(p, "th-agents-count");
  expect(said()).toBe(null);
  click(p, "th-agent-a:a2");
  await shows(p, S.of("a2"));
  expect(said()).toBe(true);
  click(p, "th-agent-back");
  expect(said()).toBe(false);
});

test("after an update of the mod with an agent open the list stands there, and nothing says that an agent is", async () => {
  const S = session();
  // As the build before leaves it.
  const p = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.shared[AGENTS_KEY] = { t4: { at: Date.now() + 1e6, own: true, agent: true } };
  });
  expect(has(frame(p.v, p.cx), "th-agents-list")).toBe(true);
  expect(H.state.shared[AGENTS_KEY].t4).toMatchObject({ own: true, agent: false });
});

test("the memory guard counts the session that is held through a visit", async () => {
  const S = session();
  let text = "";
  for (let k = 1; k <= 200; k++) text += turnText(k);
  writeFileSync(S.file, text);
  const p = await open(S.file);
  const { v } = p;
  await enter(p, S);
  expect(windowBytes()).toBeGreaterThan(200000);
  expect(windowBytes(v.mem) + v.heldBytes()).toBe(windowBytes());
});

test("the Inspector's own key leaves the list, and opens the Inspector the next time", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  click(p, "th-agents-count");
  expect(has(frame(v, cx), "th-agents-list")).toBe(true);
  v.command("trajectory", cx);
  expect(v.traj).toBe(false);
  v.command("trajectory", cx);
  expect([v.traj, has(frame(v, cx), "th-agents-list")]).toEqual([true, false]);
  // Its pane beside the Chat was closed another way, a moment ago.
  v.command("trajectory", cx);
  v.agentsSet({ at: Date.now(), own: true });
  v.command("trajectory", cx);
  expect([v.traj, has(frame(v, cx), "th-agents-list")]).toEqual([true, false]);
});

test("a turn's card closes on the way to an agent and back, so Esc leads back at once", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  frame(v, cx);
  v.sel = "0:1";
  v.action("legend", cx);
  expect(v.detailsOpen).toBe(true);
  await enter(p, S, "a1");
  expect(v.detailsOpen).toBe(false);
  v.detailsOpen = true;
  click(p, "th-agent-back");
  expect(v.detailsOpen).toBe(false);
  await shows(p, S.file);
  await enter(p, S, "a1").catch(() => {});
  if (!v.agentIn) { click(p, "th-agent-a:a1"); await shows(p, S.of("a1")); }
  v.key(keyEv("escape"), cx);
  expect(v.agentIn).toBe(null);
});

test("an agent is looked for on its session's machine, also after a lookup that failed", async () => {
  const S = session();
  const { v, cx } = await open(S.file);
  v.current().on = "mini";
  v.res = { kind: "error", error: "x" };
  v.agentsIo = () => ({ caps: { agents: { rev: 4 } }, ask: async () => ({}) });
  v.agentOpen("a2", cx);
  expect(v.pinnedOn).toBe("mini");
});

test("a reply that names no runs is no fault", () => {
  const a = { at: 1, version: 1, took: 0, busy: 0, all: { now: 5, agents: [] } };
  expect(agentsDue(a, { now: 3000, shown: false, version: 1 })).toBe(false);
});

// A Chat with room beside it, and the pane there as Herdr and the Inspector's own map have it.
const beside = (v, open) => {
  H.state.panes = H.state.panes.filter((x) => x.pane !== "side");
  if (open) H.state.panes.push({ pane: "side", tab: "A", terminal: null, mod: "agent-threads" });
  H.state.shared["threads.trajByTerminal"] = open ? { [v.terminal]: { pane: "side" } } : {};
};
const closed = () => H.log.filter(([k, name]) => k === "run" && name === "pane.close").map(([, , x]) => x.pane);

test("the pane that was opened for the list closes with the count's next click, and an Inspector that was there stays", async () => {
  const S = session();
  const p = await open(S.file);
  const { v } = p;
  const want = () => H.state.shared[AGENTS_KEY]?.[v.terminal] ?? null;
  for (const there of [false, true]) {
    H.log.length = 0;
    beside(v, there);
    v.openTraj = () => true;
    click(p, "th-agents-count");
    expect(want()?.own).toBe(!there);
    beside(v, true);
    click(p, "th-agents-count");
    expect([want(), closed()]).toEqual([null, there ? [] : ["side"]]);
  }
});

test("the list's own x closes the pane that was opened for it, and gives an Inspector its place back", async () => {
  const S = session();
  const p = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.shared[AGENTS_KEY] = { t4: { at: Date.now() + 1e6, own: false } };
  });
  const { v, cx } = p;
  for (const own of [true, false]) {
    let shut = 0;
    v.closeInspector = () => { shut++; return true; };
    v.agentsSet({ at: Date.now(), own });
    v.agentsClose(cx);
    expect([shut, v.agentsWant(), v.traj]).toEqual([own ? 1 : 0, null, true]);
  }
});

test("the Chat forgets the list once its pane is gone, but not while that pane is still opening", async () => {
  const S = session();
  const { v, cx } = await open(S.file);
  beside(v, false);
  v.agentsSet({ at: Date.now(), own: true });
  v.agentsTick(cx);
  expect(v.agentsWant()).not.toBe(null);
  v.agentsSet({ at: Date.now() - 9000, own: true });
  v.agentsTick(cx);
  expect(v.agentsWant()).toBe(null);
});

test("another program in the terminal during a visit ends the agent's work", async () => {
  const S = session();
  const p = await open(S.file);
  const { v } = p;
  await enter(p, S);
  await until(p, () => v.agentIn.stands === "working", "its state");
  v.agentIn.program = "another";
  v.agentStood();
  expect(v.agentIn.stands).toBe("stopped");
});

test("the count in a narrow pane says who works, and is short only where the buttons beside it need the room", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  const said = (w) => {
    v.pw = () => w;
    const c = frame(v, cx);
    const i = c.findIndex(([n, x]) => n === "id" && x === "th-agents-count");
    return c.slice(i).filter(([n]) => n === "child").slice(0, 2).map(([, x]) => x).filter((x) => typeof x === "string");
  };
  expect(said(439)[0]).toBe("1 agent working");
  expect(said(380)[0]).toBe("1 agent working");
  for (const w of [379, 440]) expect(said(w)[0]).toMatch(/^\d+ agents$/);
  expect([said(379)[1], said(440)[1]]).toEqual(["\u00a0· 1", "\u00a0· 1 working"]);
});
