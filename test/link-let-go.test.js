// bun test: what a pane on this computer's session server lets go of (issue 418). A pane that
// goes from a local session to one on another machine, or to one another pane already reads,
// ends its subscription to the session it left, so the server follows only what panes show. The
// switch turned off while the window still looks for the server starts no server afterwards,
// and a link opened meanwhile still gets one. The server is the real daemon in a home of the
// test's own (localMachine), over the harness's stand-in for gpui-kit's WebSocket.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, fakeMachine, localMachine, wsLog, wsSockets, H } from "./render-harness.js";
import { cleanup, expected, hellos, localPane, msg, onReader, onServer, serverCalls, settled, sleep, turnText, turnsOf, waitFor, written } from "./local-harness.js";
import { claudeOn, session } from "./endwin-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";

setup();
afterEach(cleanup);

const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const link = () => windowState().ws ?? null;
// The server's name for the subscription a pane got: its subscribe's reply.
const subOf = (file) => {
  const id = written("subscribe").findLast((m) => m.file === file)?.id;
  return wsLog.filter((e) => e.kind === "read").map(msg).find((m) => m.id === id)?.ok?.sub ?? null;
};
const pushesOf = (sub) => wsLog.filter((e) => e.kind === "read").map(msg).filter((m) => m.push != null && m.sub === sub).length;
// Whether the server said it ended that subscription.
const ended = (sub) => {
  const id = written("unsubscribe").find((m) => m.sub === sub)?.id;
  return id != null && wsLog.some((e) => e.kind === "read" && msg(e).id === id && msg(e).ok?.sub === sub);
};
// The pane shows the session at file, on this computer or on machine on, as a lookup would bring it.
function show(v, cx, file, on = null) {
  v.resolveGen = (v.resolveGen ?? 0) + 1;
  Object.assign(v, { pinned: file, pinnedOn: on, pinnedVia: "picked" });
  v.resolve(cx);
}

test("a pane that goes to a session on another machine ends its subscription, and what is written to the one it left is no longer pushed", async () => {
  localMachine();
  const m1 = fakeMachine("m1");
  const there = claudeOn(m1, session(4));
  const file = fixture("--only", "3");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(await waitFor(() => subOf(file) != null)).toBe(true);
  const sub = subOf(file);
  // It is followed: a turn comes as a push.
  appendFileSync(file, turnText(1));
  expect(await waitFor(() => pushesOf(sub) > 0 && settled(v) && v.current().turns.length === 4)).toBe(true);
  show(v, cx, there, "m1");
  expect(await waitFor(() => v.current()?.on === "m1" && settled(v), 30000)).toBe(true);
  expect(v.current().turns.length).toBe(4);
  expect(await waitFor(() => ended(sub), 5000)).toBe(true);
  const before = pushesOf(sub);
  appendFileSync(file, turnText(2));
  await sleep(1500);
  expect(pushesOf(sub)).toBe(before);
}, 90000);

test("a pane that goes to a session another pane already shows ends its subscription to the one it left, and follows again when it comes back", async () => {
  localMachine();
  const f1 = fixture("--only", "3");
  const f2 = fixture("--only", "6");
  const a = localPane(f1);
  expect(await waitFor(() => onServer(a.v))).toBe(true);
  const b = localPane(f2);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(await waitFor(() => subOf(f1) != null && subOf(f2) != null)).toBe(true);
  const [one, two] = [subOf(f1), subOf(f2)];
  a.v.pick({ path: f2 }, a.cx);
  expect(await waitFor(() => settled(a.v) && a.v.current() === b.v.current())).toBe(true);
  expect(await waitFor(() => ended(one), 5000)).toBe(true);
  // The other pane's subscription is its own.
  expect(ended(two)).toBe(false);
  const before = pushesOf(one);
  appendFileSync(f1, turnText(1));
  appendFileSync(f2, turnText(2));
  expect(await waitFor(() => pushesOf(two) > 0 && settled(b.v) && b.v.current().turns.length === 7)).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(f2));
  expect(pushesOf(one)).toBe(before);
  a.v.pick({ path: f1 }, a.cx);
  expect(await waitFor(() => onServer(a.v) && a.v.current().file === f1 && a.v.current().turns.length === 4)).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(f1));
  expect(written("subscribe").filter((x) => x.file === f1).length).toBe(2);
}, 90000);
