// bun test: an agent opened in the Inspector's pane is a Chat there: its newest turn is the newest one
// its list shows, also with a search open that the newest turn of all is not in. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { click, open, session, shows, until } from "./agents-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { cleanup, localPane, settled, sleep, turnText } from "./local-harness.js";
import { frame, H, setup } from "./render-harness.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);
afterEach(cleanup);

const lines = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => turnText(a + i)).join("");
const sided = (t) => t.replaceAll('"type":"user"', '"isSidechain":true,"type":"user"').replaceAll('"type":"assistant"', '"isSidechain":true,"type":"assistant"');

test("an agent's chat beside the Chat, with a search: Latest and a new turn select a turn its list shows", async () => {
  const S = session();
  writeFileSync(S.file, lines(1, 30));
  writeFileSync(S.of("a1"), sided(lines(1, 30)));
  const p = await open(S.file, () => {
    H.state.props.view = "trajectory";
    H.state.shared["threads.agentsByTerminal"] = { t4: { at: Date.now() + 1e6, own: false } };
  });
  const { v, cx } = p;
  frame(v, cx);
  const chat = localPane(S.file, () => { delete H.state.props.view; });
  await until(chat, () => settled(chat.v), "the Chat");
  click(p, "th-agent-a:a1");
  await shows(p, S.of("a1"));
  const draws = async (n = 6) => {
    for (let i = 0; i < n; i++) {
      frame(v, cx);
      for (const e of cx.everies.filter((y) => y.ms === 1000)) e.fn(cx);
      cx.flush(200, 2);
      await sleep(100);
    }
  };
  // The selected turn, the last one the list shows, and the session's newest.
  const now = () => [v.sel, v.turnKeys(v.allRows()).at(-1), `0:${v.current().turns.at(-1).n}`];
  await draws();
  expect([v.trajPane, v.traj, ...now()]).toEqual([true, false, "0:30", "0:30", "0:30"]);
  v.setQuery("line 29", cx);
  await draws();
  v.jumpLatest(true);
  await draws(2);
  expect(now()).toEqual(["0:29", "0:29", "0:30"]);
  appendFileSync(S.of("a1"), sided(lines(31, 31)));
  await until(p, () => { frame(v, cx); return v.current().turns.at(-1).n === 31; }, "the new turn");
  await draws();
  expect(now()).toEqual(["0:29", "0:29", "0:31"]);
  // With the search closed the newest is in the list again.
  v.setQuery("", cx);
  await draws();
  v.jumpLatest(true);
  await draws(2);
  expect(now()).toEqual(["0:31", "0:31", "0:31"]);
});
