// bun test: when the rows a session's server sent may not be used on for a turn that comes into
// the pane (ledgerkeep.js keepFed): they are another file's, marked by another client's sender
// rules, or older than a change that came while they were on their way. And a Chat back from its
// own Inspector keeps none. Made-up sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { pageOlder } from "../mods/agent-threads/endwin.js";
import { feedOf, feedReady, isOld } from "../mods/agent-threads/ledgerfeed.js";
import { marksAs } from "../mods/agent-threads/ledgerkeep.js";
import { claudeOn, cleanup, CWD, endServer, ID, idle, paneOn, promptLine, replyLine, session, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { cleanup as cleanupLocal, localPane, onReader, onServer, refuseStart, servers } from "./local-harness.js";
import { draw, fakeMachine, H, localMachine, setup } from "./render-harness.js";

setup();
setDefaultTimeout(90000);
afterEach(cleanup);
afterEach(cleanupLocal);

const written = (text) => { const f = join(mkdtempSync(join(tmpdir(), "threads-keep-")), `${ID}.jsonl`); writeFileSync(f, text); return f; };
function whole(v, cx) { for (let i = 0; i < 3000; i++) { draw(v, cx); if (!v.ledgerJob && v.ledgerMemo) break; } return v.ledger(); }
const held = (v) => JSON.parse(JSON.stringify(v.ledger().rows.filter((r) => !isOld(r.key)), (k, x) => (k === "turn" || k === "steps" ? undefined : x)));
// Every row of the turns held is as it would be made anew.
function asAnew(v, cx) {
  whole(v, cx);
  const rows = held(v);
  Object.assign(v, { ledgerMemo: null, ledgerJob: null, turnLedger: new WeakMap() });
  whole(v, cx);
  expect(rows).toEqual(held(v));
  return rows;
}
async function listed(v, cx, s) {
  for (let i = 0; i < 60 && !(feedReady(s) && !feedOf(s).redo && !feedOf(s).out); i++) {
    v.olderCheck(cx);
    await waitFor(() => !feedOf(s).out && idle(v), 5000);
  }
  expect(feedReady(s)).toBe(true);
}
const page = async (v, cx, s, n) => expect((await pageOlder(s, v.endIo(s, cx), n)).got).toBe("came");
const kept = (v, s) => s.turns.filter((t) => v.turnLedger?.has(t)).length;

test("the server stops for good and the file is another one: the rows are the new file's", async () => {
  localMachine();
  const file = written(turnLines(1, 200));
  const { v, cx } = localPane(file, () => { H.state.props.view = "trajectory"; });
  expect(await waitFor(() => onServer(v))).toBe(true);
  draw(v, cx);
  await listed(v, cx, v.current());
  whole(v, cx);
  let free = null;
  let stopped = false;
  const gate = new Promise((r) => { free = r; });
  H.extractHook = async () => { stopped = true; await gate; return null; };
  refuseStart();
  for (const c of servers()) c.kill("SIGTERM");
  writeFileSync(file, turnLines(1, 220, { prompt: (k) => `another ${k}`, reply: (k) => `other words ${k}`, id: "00000000-0000-4000-8000-0000000000aa" }));
  expect(await waitFor(() => stopped, 40000)).toBe(true);
  free();
  expect(await waitFor(() => onReader(v) && v.current().srv === false, 30000)).toBe(true);
  const rows = asAnew(v, cx);
  expect(rows.length).toBe(660);
  expect(rows.filter((r) => r.lk === "you").every((r) => r.text.startsWith("another "))).toBe(true);
});

test("rows marked by another client's sender rules are not used on", async () => {
  const m = fakeMachine("m1");
  const lines = [];
  for (let k = 1; k <= 200; k++) lines.push(promptLine(k, k % 2 ? `[bot${k}] prompt ${k}` : `prompt ${k}`), replyLine(k, `reply ${k}`));
  claudeOn(m, written(`${lines.join("\n")}\n`));
  const st = endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  await listed(v, cx, s);
  whole(v, cx);
  // Another client with a rule of its own opens the session at that server.
  const at = st.reqs.find((r) => r.op === "ledger");
  await st.srv.handle({ v: 1, id: "other", op: "open", file: at.file, harness: at.harness, senders: [{ name: "Relay", prefix: "[{name}] " }] });
  v.read(cx);
  await waitFor(() => idle(v));
  await waitFor(() => feedOf(s).redo > 0, 3000);
  await listed(v, cx, s);
  const before = kept(v, s);
  await page(v, cx, s, 60);
  // Every second turn is marked there, and only those are made anew.
  expect(kept(v, s) - before).toBe(30);
  const rows = asAnew(v, cx);
  expect(rows.filter((r) => r.kind === "trh" && r.agent)).toEqual([]);
});

test("a result that came late, while the rows were on their way, is in the row of a turn that comes in", async () => {
  const [N, K, pad] = [1500, 1440, "q".repeat(180)];
  const more = (ms, type, message, u) => JSON.stringify({ parentUuid: null, cwd: CWD, sessionId: ID, timestamp: new Date(Date.UTC(2026, 10, 1, 9) + 2000 * K + ms).toISOString(), type, message, uuid: `00000000-0000-4000-a00${u}-000000000001` });
  const lines = [];
  for (let k = 1; k <= N; k++) {
    lines.push(promptLine(k, `prompt ${k} ${pad}`));
    if (k === K) lines.push(more(100, "assistant", { id: "msg_late", model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id: "toolu_late", name: "Bash", input: { command: "make" } }], usage: { input_tokens: 1, output_tokens: 1 } }, 1));
    lines.push(replyLine(k, `reply ${k} ${pad}`));
  }
  const m = fakeMachine("m1");
  const file = claudeOn(m, written(`${lines.join("\n")}\n`));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  draw(v, cx);
  // The first two answers with rows are made, and wait for their gate.
  const real = H.rpcHook;
  const go = [];
  const gates = [0, 1].map((i) => new Promise((r) => { go[i] = r; }));
  let n = 0;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "ledger") await gates[n++]; return r; };
  v.olderCheck(cx);
  expect(await waitFor(() => n === 1)).toBe(true);
  appendFileSync(file, `${more(5000000, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_late", content: "Error: broke", is_error: true }] }, 2)}\n`);
  for (let i = 0; i < 20 && !feedOf(s).late; i++) { v.read(cx); await waitFor(() => idle(v)); await sleep(50); }
  expect(feedOf(s).late).toBeGreaterThan(0);
  go[0]();
  expect(await waitFor(() => feedOf(s).hi > 0)).toBe(true);
  await page(v, cx, s, 60);
  expect(droppedOf(s)).toBeLessThan(K);
  go[1]();
  await listed(v, cx, s);
  const rows = asAnew(v, cx);
  expect(rows.filter((r) => r.failed === true).length).toBe(1);
});

test("a Chat back from its own Inspector keeps no rows for the turns that come", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(300));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  v.enterTraj();
  draw(v, cx);
  await listed(v, cx, s);
  whole(v, cx);
  expect(kept(v, s)).toBeGreaterThan(0);
  v.leaveTraj();
  draw(v, cx);
  await page(v, cx, s, 60);
  expect(kept(v, s)).toBe(0);
});

test("a server's rows mark a turn as this window does only with the same agent, sender and rule", () => {
  const rows = (agent, first) => ({ head: { agent }, steps: [first] });
  const mine = { agent: null, sender: { kind: "you" } };
  const bot = { agent: "bot", sender: { name: "bot" } };
  const ruled = { agent: "bot", sender: { name: "bot", rule: 0 } };
  const notice = { agent: "bot", sender: { kind: "notice", name: "bot" } };
  expect(marksAs(rows(false, { sender: null }), mine)).toBe(true);
  expect(marksAs(rows(true, { sender: "bot" }), bot)).toBe(true);
  expect(marksAs(rows(true, { sender: "bot", rule: true }), ruled)).toBe(true);
  expect(marksAs(rows(true, { notice: true, sender: null }), notice)).toBe(true);
  // The heading alone, the sender alone, the rule alone.
  expect(marksAs(rows(true, { sender: null }), mine)).toBe(false);
  expect(marksAs(rows(false, { notice: true }), notice)).toBe(false);
  expect(marksAs(rows(true, { sender: "other" }), bot)).toBe(false);
  expect(marksAs(rows(true, { sender: "bot", rule: true }), bot)).toBe(false);
  expect(marksAs(rows(true, { sender: "bot" }), ruled)).toBe(false);
});
