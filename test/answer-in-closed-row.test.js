// bun test: the closed row of a question answered together with an agent's message shows that
// reply (borrowedFrom), also when the message comes with a later page of the same read and the
// row was drawn before it.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { draw, fakeMachine, H, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, promptLine, replyLine, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { parseSenders } from "../mods/agent-threads/core/senders.js";

setup();
afterEach(cleanup);

const pad = (k) => "pad ".repeat(k);
// Draws with the reader at the top of the session, far from its end.
function paint(v, cx) {
  for (let i = 0; i < 12; i++) {
    Object.assign(v, { follow: false, sel: "0:5", topKey: "0:5", toBottom: false, scrollTo: null, bottomShown: false });
    draw(v, cx);
    v.rows();
  }
}
// Every row, without its session and turn.
const rowsOf = (v) => v.rows().map(({ s: _s, turn: _t, ...r }) => JSON.stringify(r));

test("questions answered together with an agent's message that a later page brings: their rows are those of a pane opened now", async () => {
  const file = claudeOn(fakeMachine("m1"), session(400));
  endServer("m1", { max: 65536, failSearch: true });
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.senders = parseSenders([{ prefix: "bot {name}:" }]).rules;
  v.remark();
  paint(v, cx);
  const hook = H.rpcHook;
  let pages = 0;
  v.wsTake = () => null;
  H.rpcHook = async (w, req) => {
    if (req.op === "follow") return new Promise(() => {});
    if (req.op === "turns" && req.next) { pages++; paint(v, cx); }
    return hook(w, req);
  };
  const seq = s.cursor.seq;
  const ask = (i) => promptLine(i, `question ${i} ${pad(9000)}`);
  appendFileSync(file, `${[ask(401), ask(402), ask(403), promptLine(404, "bot helper: and this"), replyLine(404, `all four ${pad(12000)}`), ask(405), replyLine(405, "five"), promptLine(406, "last"), replyLine(406, "six")].join("\n")}\n`);
  v.read(cx);
  expect(await waitFor(() => s.cursor.seq !== seq && !v.reading && s.turns.length + droppedOf(s) === 406)).toBe(true);
  expect(pages).toBeGreaterThan(1);
  paint(v, cx);
  const got = rowsOf(v);
  const asked = s.turns.filter((t) => t.prompt.startsWith("question") && t.answeredBy);
  expect(asked.length).toBe(3);
  for (const t of asked) expect(v.replyText(t)).toStartWith("all four");
  // The same rows built from nothing.
  v.dropBuilt();
  v.dropTexts(s);
  Object.assign(v, { rowsKey: null, rowBuild: null, rowJob: null, shapes: new WeakMap() });
  paint(v, cx);
  expect(got).toEqual(rowsOf(v));
});
