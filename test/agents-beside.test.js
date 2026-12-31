// One of a session's agents open beside the Chat, in the Inspector's pane: neither the session nor
// the agent is read whole for it. The files and the server are as in agents-pane.test.js.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { TEST_LIMIT_MS } from "./limits.js";
import { click, has, open, session, shows, until } from "./agents-harness.js";
import { frame, H, setup } from "./render-harness.js";
import { cleanup, localPane, settled, sleep, turnText } from "./local-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
// After the harness has put its stand-ins for Herdr in place.
const { letGo, olderPlan, WIN_KEEP, WIN_PAGE } = await import("../mods/agent-threads/endwin.js");
afterEach(cleanup);

const many = (n) => { let text = ""; for (let k = 1; k <= n; k++) text += turnText(k); return text; };
const beside = async () => {
  const S = session();
  writeFileSync(S.file, many(300));
  writeFileSync(S.of("a1"), many(300).replaceAll('"type":"user"', '"isSidechain":true,"type":"user"').replaceAll('"type":"assistant"', '"isSidechain":true,"type":"assistant"'));
  const p = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() + 1e6, own: false } };
  });
  frame(p.v, p.cx);
  // The Chat it stands beside.
  const q = localPane(S.file, () => { delete H.state.props.view; });
  await until(q, () => settled(q.v), "the Chat");
  frame(q.v, q.cx);
  return { S, ...p, p, q };
};

test("an agent opened beside the Chat leaves the session's older turns, and its own, where they are", async () => {
  const { S, v, cx, p, q } = await beside();
  const s = v.current();
  expect(q.v.current()).toBe(s);
  const n = s.turns.length;
  expect(n).toBeLessThan(300);
  click(p, "th-agent-a:a1");
  await shows(p, S.of("a1"));
  for (let i = 0; i < 12; i++) {
    for (const x of [p, q]) { frame(x.v, x.cx); for (const e of x.cx.everies.filter((y) => y.ms === 1000)) e.fn(x.cx); x.cx.flush(200, 2); }
    await sleep(100);
  }
  expect([s.turns.length, settled(v)]).toEqual([n, true]);
  const a = v.current();
  const held = a.turns.length;
  expect(held).toBeLessThan(300);
  // They come as in any Chat, for a reader who goes back to them.
  v.action("first", cx);
  await until(p, () => { frame(v, cx); return a.turns.length > held; }, "the agent's older turns");
  expect(s.turns.length).toBe(n);
});

test("no turn of an agent goes while its reader is back in it, beside the Chat as in the Chat's own pane", async () => {
  const { S, v, cx, p } = await beside();
  click(p, "th-agent-a:a1");
  await shows(p, S.of("a1"));
  frame(v, cx);
  const s = v.current();
  const caps = v.endOpts(s).caps;
  const one = s.turns[0];
  const was = s.turns;
  s.turns = Array.from({ length: WIN_KEEP + 2 * WIN_PAGE }, (_, i) => ({ ...one, n: i + 1 }));
  Object.assign(v, { follow: true, bottomShown: true });
  expect(olderPlan(v, s, v.endOpts(s))).toBe(null);
  expect(letGo(s, caps, v)).toBeGreaterThan(0);
  v.follow = false;
  expect(letGo(s, caps, v)).toBe(0);
  s.turns = was;
});

test("the Chat closed by its key leaves the list of agents to read, until its pane goes too", async () => {
  const S = session();
  const mod = "agent-threads";
  const { v, cx } = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.panes = [{ pane: "p1", tab: "A", terminal: "t4" }, { pane: "p2", tab: "A", terminal: null, mod }, { pane: "p3", tab: "A", terminal: null, mod }];
    H.state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
    H.state.shared["threads.trajByTerminal"] = { t4: { pane: "p3" } };
    H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() - 60000, own: true } };
    H.focusNow = { pane: "p2", terminal: null };
  });
  const tick = async () => { for (const e of cx.everies.filter((x) => x.ms === 1000)) e.fn(cx); cx.flush(200, 2); await sleep(20); return frame(v, cx); };
  expect(has(await tick(), "th-agents-list")).toBe(true);
  // Herdr's close: the keyboard goes to the pane beside it, which stays for the next press (sideclose.js).
  H.state.panes = H.state.panes.filter((x) => x.pane !== "p2");
  H.focusNow = { pane: "p3", terminal: null };
  const closed = () => H.log.filter(([k, n]) => k === "run" && n === "pane.close").length;
  const n = closed();
  for (let i = 0; i < 3; i++) { const c = await tick(); expect([has(c, "th-agents-list"), has(c, "th-traj-heading")]).toEqual([true, false]); }
  expect(closed()).toBe(n);
  H.focusNow = { pane: "p1", terminal: "t4" };
  await tick();
  expect(closed()).toBe(n + 1);
});
