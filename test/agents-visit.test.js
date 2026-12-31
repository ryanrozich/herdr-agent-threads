// What a visit to one of a session's agents (agentsview.js) leaves alone in the pane it is made in,
// and what the pane asks and draws for the agents. The files and the server are as in
// agents-pane.test.js.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { TEST_LIMIT_MS } from "./limits.js";
import { click, has, open, session, shows, until, words } from "./agents-harness.js";
import { frame, H, keyEv, localMachine, setup } from "./render-harness.js";
import { cleanup, localPane, newWindow, settled, sleep, turnText, written } from "./local-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const enter = async (p, S, id = "a2") => { click(p, "th-agents-count"); click(p, `th-agent-a:${id}`); await shows(p, S.of(id)); };
const seconds = async (p, n, step = 20) => {
  const real = Date.now;
  let t = real();
  Date.now = () => t;
  try { for (let i = 0; i < n; i++) { t += 1000; for (const e of p.cx.everies.filter((x) => x.ms === 1000)) e.fn(p.cx); p.cx.flush(0, 1); await sleep(step); } } finally { Date.now = real; }
};

test("an agent's chat is read as a chat: its messages open and nothing faded, whatever the person has set for the session", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  expect(v.prefs.agentTurns).toBe(false);
  await enter(p, S, "a1");
  let c = frame(v, cx);
  expect([v.res.ended, v.prefs.agentTurns, v.prefs.agentRail]).toEqual(["over", true, true]);
  expect(v.rows().find((r) => r.turn)?.fold ?? null).toBe(null);
  expect(c.some(([n, x]) => n === "opacity" && x === 0.55)).toBe(false);
  // A change to the settings meanwhile is kept, and does not fold them.
  v.applyPrefs(JSON.stringify({ promptLines: 9 }), cx);
  expect([v.prefs.promptLines, v.prefs.agentTurns]).toEqual([9, true]);
  v.action("agents", cx);
  expect([v.prefs.agentTurns, v.toast?.text]).toEqual([true, "Every message is shown in an agent's chat"]);
  click(p, "th-agent-back");
  expect([v.prefs.promptLines, v.prefs.agentTurns, v.prefs.agentRail]).toEqual([9, false, false]);
  await shows(p, S.file);
  // A session that ended is still faded.
  v.agentsOut(cx);
  v.res = { ...v.res, ended: "exited" };
  c = frame(v, cx);
  expect(c.some(([n, x]) => n === "opacity" && x === 0.55)).toBe(true);
});

test("what is open in the session is not open in the agent, and the other way round, nor are the outline and a search's place", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  const sets = () => v.turnSets().map((x) => [...x]);
  v.turnSets().forEach((x, i) => { x.add(`0:1:${i}`); });
  const was = sets();
  v.sel = "0:1";
  v.action("outline:on", cx);
  frame(v, cx);
  await enter(p, S);
  expect([sets().flat(), v.outline]).toEqual([[], false]);
  v.turnSets().forEach((x) => { x.add("0:1:9"); });
  // A search from a turn the reader stood at: leaving it goes back to that turn, which is the agent's.
  Object.assign(v, { query: "rules", filtering: true, follow: false, toBottom: false, scrollTo: null, searchFrom: { key: "0:1" } });
  // One Esc for the search, and one to go back.
  v.agentBack(cx);
  expect([sets(), v.outline, v.scrollTo ?? null, v.query]).toEqual([was, true, null, ""]);
  await shows(p, S.file);
});

test("a visit during which another pane reads older turns: the reader's turn is the same one after it", async () => {
  const S = session();
  let text = "";
  for (let k = 1; k <= 200; k++) text += turnText(k);
  writeFileSync(S.file, text);
  const p = await open(S.file);
  const { v, cx } = p;
  const q = localPane(S.file);
  q.v.width = q.v.paneW = 400;
  await until(q, () => settled(q.v), "the second pane");
  frame(q.v, q.cx);
  const s = v.current();
  expect(q.v.current()).toBe(s);
  const n = s.turns.length;
  const key = `0:${n - 5}`;
  Object.assign(v, { follow: false, sel: key, tsel: key });
  v.open.add(key);
  const { prompt } = v.findTurn(key);
  await enter(p, S);
  q.v.action("first", q.cx);
  await until(q, () => { frame(q.v, q.cx); return s.turns.length > n; }, "older turns");
  v.agentBack(cx);
  expect(v.sel).not.toBe(key);
  expect([v.sel, v.tsel, ...v.open].map((k) => v.findTurn(k)?.prompt)).toEqual([prompt, prompt, prompt]);
});

test("a double click on an agent opens it once, and the way back is to the session", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  click(p, "th-agents-count");
  const c = frame(v, cx);
  const i = c.findIndex(([n, x]) => n === "id" && x === "th-agent-a:a2");
  const press = c.slice(i).find(([n]) => n === "on_click")[1];
  press({}, cx);
  press({}, cx);
  await shows(p, S.of("a2"));
  v.agentBack(cx);
  await shows(p, S.file);
  expect([v.agentIn, has(frame(v, cx), "th-agents-list")]).toEqual([null, true]);
  v.agentsOut(cx);
  expect(v.current().turns.map((t) => t.prompt)).toEqual(["Add up the cart"]);
});

test("a reader who followed the session follows it after a visit, also when the agent's older turns were read", async () => {
  const S = session();
  let text = "";
  for (let k = 1; k <= 200; k++) text += turnText(k);
  writeFileSync(S.of("a1"), text.replaceAll('"type":"user"', '"isSidechain":true,"type":"user"').replaceAll('"type":"assistant"', '"isSidechain":true,"type":"assistant"'));
  const p = await open(S.file);
  const { v, cx } = p;
  expect(v.follow).toBe(true);
  await enter(p, S, "a1");
  frame(v, cx);
  const n = v.current().turns.length;
  v.action("first", cx);
  await until(p, () => { frame(v, cx); return v.current().turns.length > n; }, "the agent's older turns");
  v.agentBack(cx);
  await shows(p, S.file);
  v.agentsOut(cx);
  expect(v.follow).toBe(true);
});

test("nothing pins in an agent's chat, also not a press on the strip under a message", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  await enter(p, S);
  frame(v, cx);
  v.closedHit = () => "pin";
  v.click("0:1", cx);
  expect([v.togglePin("0:1", cx), Object.keys(v.pinStore.sessions)]).toEqual([true, []]);
  // Nor is there a button for it: the one that is drawn copies.
  v.sel = v.turnKeys(v.rows())[0];
  const icons = () => frame(v, cx).filter(([n]) => n === "svg").map(([, x]) => String(x));
  expect([icons().some((x) => /copy/.test(x)), icons().some((x) => /(^|\/)pin(-off)?\.svg$/.test(x))]).toEqual([true, false]);
});

test("a turn selected in an agent is not selected in the Chat beside it", async () => {
  const S = session();
  const p = await open(S.file, () => { H.state.props.view = "trajectory"; H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() + 1e6, own: false } }; });
  const { v, cx } = p;
  const said = () => JSON.stringify(H.state.shared["threads.turnSel"]?.t4 ?? null);
  click(p, "th-agent-a:a2");
  await shows(p, S.of("a2"));
  const was = said();
  Object.assign(v, { sel: "0:1", tsel: "0:1", selAuto: null, tselAuto: null });
  v.syncSel(cx);
  frame(v, cx);
  expect(said()).toBe(was);
  // The session's own is.
  v.agentBack(cx);
  await shows(p, S.file);
  Object.assign(v, { sel: "0:1", tsel: "0:1", selAuto: null, tselAuto: null });
  v.syncSel(cx);
  expect(said()).not.toBe(was);
});

test("while the list is shown, keys and commands for what it covers do nothing", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  click(p, "th-agents-count");
  const { tsel } = v;
  for (const name of ["down", "next", "open", "first"]) v.command(name, cx);
  expect([v.tsel, has(frame(v, cx), "th-agents-list")]).toEqual([tsel, true]);
  v.command("escape", cx);
  expect(has(frame(v, cx), "th-agents-list")).toBe(false);
});

test("the agents are asked for no more than needed: not by an Inspector that does not show them, and once for quick clicks", async () => {
  const S = session();
  const side = await open(S.file, () => { H.state.props.view = "trajectory"; H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() + 1e6, own: false } }; });
  expect(side.v.agentsPane()).toBe("agents");
  H.state.shared["threads.agentsByTerminal"] = {};
  expect(side.v.agentsPane()).toBe("trajectory");
  await until(side, () => !side.v.agv?.busy, "the last answer");
  const n = written("agents").length;
  await seconds(side, 40);
  expect(written("agents").length).toBe(n);
  await cleanup();
  const p = await open(S.file);
  const { v, cx } = p;
  click(p, "th-agents-count");
  await until(p, () => !v.agv.busy, "the last answer");
  const m = written("agents").length;
  // The one that goes out is for the list.
  for (let i = 0; i < 5; i++) { v.agentsRun(null, cx); v.agentsRun("wf_1", cx); }
  v.agentsRun("wf_1", cx);
  expect(written("agents").length - m).toBeLessThanOrEqual(1);
  // It is asked for as soon as that answer is in, not at the next tick of the pane's clock.
  for (let i = 0; i < 100 && v.agv.one?.run !== "wf_1"; i++) { cx.flush(0, 1); await sleep(50); }
  expect(has(frame(v, cx), "th-agent-a:a3")).toBe(true);
  expect(words(frame(v, cx))).not.toContain("Find the tax rules");
});

test("a pane with nothing new to say of its agents is not drawn again", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  await until(p, () => !v.agv.busy && v.agv.news != null, "an answer");
  frame(v, cx);
  let draws = 0;
  const real = cx.notify;
  cx.notify = () => { draws++; };
  const n = written("agents").length;
  try { await seconds(p, 40, 100); } finally { cx.notify = real; }
  expect(written("agents").length).toBeGreaterThan(n);
  expect(draws).toBe(0);
});

test("an Inspector on its own does not show a list its Chat left behind", async () => {
  const S = session();
  localMachine();
  newWindow();
  const p = localPane(S.file, () => { H.state.props.view = "trajectory"; H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() - 3600000, own: true } }; });
  const { v, cx } = p;
  v.width = v.paneW = 500;
  await until(p, () => settled(v) && !v.agentsWant(), "the list's end");
  const c = frame(v, cx);
  expect([has(c, "th-agents-list"), has(c, "th-traj-heading")]).toEqual([false, true]);
});

test("Esc in an agent goes back at once, with nothing of the session's to close first", async () => {
  const S = session();
  const p = await open(S.file);
  const { v, cx } = p;
  v.sel = "0:1";
  v.action("outline:on", cx);
  await enter(p, S);
  frame(v, cx);
  v.key(keyEv("escape"), cx);
  expect(v.agentIn).toBe(null);
});
