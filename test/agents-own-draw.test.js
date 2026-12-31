// bun test: a question about a session's agents that begins after another one's answer. The answer can come over
// the link another pane opened, inside that pane's timer: Herdr gives a task begun in there to that pane, and a
// draw it asks for goes there (ownpane.js). The run's list then came with the pane's next own draw.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { click, has, open, session, until } from "./agents-harness.js";
import { frame, setup } from "./render-harness.js";
import { cleanup } from "./local-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

test("the list of a run asked for meanwhile is drawn in the pane it belongs to", async () => {
  // Whose timer runs, and which pane each draw asked for went to.
  let turn = "own";
  const drawn = [];
  const p = await open(session().file, (_v, cx) => {
    const as = (who) => Object.assign(Object.create(cx), { notify: () => drawn.push(who) });
    cx.spawn = (fn) => fn(as(turn));
  });
  const { v, cx } = p;
  click(p, "th-agents-count");
  await until(p, () => has(frame(v, cx), "th-agents-list") && !v.agv.busy && !v.resolving, "the list, with no question out");
  const { all } = v.agv;
  const asked = [];
  v.agentsIo = () => ({ caps: {}, ask: async (f) => {
    asked.push(f.run ?? null);
    // Its reader opens the run while the first one is out, whose answer comes in the other pane's timer.
    if (!f.run) { v.agv.run = "wf_1"; turn = "other"; }
    return f.run ? { ...all, agents: [] } : { ...all, states: {}, runs: [] };
  } });
  v.agentsAsk = () => true;
  drawn.length = 0;
  v.agentsRead(cx, v.current(), v.agv, "x");
  await until(p, () => v.agv.one, "the run's list");
  turn = "own";
  expect(asked).toEqual([null, null, "wf_1"]);
  expect(drawn).toContain("own");
  expect(drawn).not.toContain("other");
});
