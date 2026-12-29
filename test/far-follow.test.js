// bun test: what following a session on another machine costs on a slow link (test/far-link.js: 300 ms
// a round trip). A change comes with the follow that waits for it, so it takes no request of its
// own, and while the agent works the pane's 5 s timer asks for nothing the follow would bring.
import { test, expect, afterEach } from "bun:test";
import { setup } from "./render-harness.js";
import { notePull } from "../mods/agent-threads/farfollow.js";
import { closeAll, farPane, fullRead, sleep, until } from "./far-link.js";

setup();
afterEach(closeAll);

test("a change is on screen with the follow's own reply, and no turns request is sent for it", async () => {
  const p = await farPane();
  p.write(2);
  const took = await until(p.all);
  // Half a round trip: the follow was waiting there.
  expect(took).toBeLessThan(290);
  await until(() => p.srv.held === 1);
  expect(p.ops()).toEqual(["follow"]);
  // The next one starts where the page ended, and the turns are those a full read gives.
  expect(p.calls[0].cursor).toEqual(p.v.current().cursor);
  const want = fullRead(p);
  expect(p.v.current().turns.map((t) => [t.prompt, t.reply])).toEqual(want.map((t) => [t.prompt, t.reply]));
  p.write(3);
  await until(() => p.all() && p.srv.held === 1 && p.calls.length === 2);
  expect(p.ops()).toEqual(["follow", "follow"]);
}, 30000);

test("a server whose follow brings no page is asked for the turns, as before", async () => {
  const p = await farPane({ rtt: 0 });
  p.reply = (_req, r) => { delete r.ok?.page; return r; };
  p.write(2);
  await until(() => p.all() && p.srv.held === 1);
  expect(p.all()).toBe(true);
  expect(p.ops()).toEqual(["turns", "follow"]);
}, 30000);

test("a minute of an agent at work with nothing written sends no turns request beside the follow, and one after half a minute with none", async () => {
  const p = await farPane({ status: "working", rtt: 0 });
  for (let i = 0; i < 5; i++) { p.tick(); await sleep(20); }
  expect(p.ops()).toEqual([]);
  // The safety net: as if the last read was 31 s ago.
  notePull(p.v.current(), Date.now() - 31000);
  p.tick();
  await until(() => !p.v.reading);
  p.tick();
  await sleep(50);
  expect(p.ops()).toEqual(["turns"]);
}, 30000);

test("a follow from a place the pane is past does not hold the timer's read back", async () => {
  const p = await farPane({ status: "working", rtt: 0 });
  // The link loses the follow's reply. A read made since brings the turn.
  p.drop("lost");
  p.write(2);
  await sleep(20);
  p.back();
  p.v.read(p.cx);
  await until(() => p.all() && !p.v.reading);
  p.write(3);
  p.tick();
  await until(p.all);
  expect(p.all()).toBe(true);
  expect(p.ops()).toEqual(["turns", "turns"]);
}, 30000);

test("a turns request the link lost does not hold back the turns a follow brings", async () => {
  const p = await farPane({ rtt: 0 });
  // Lost: only the read. The follow is out already, and its reply comes.
  p.reply = (req, r) => (req.op === "turns" ? new Promise(() => {}) : r);
  p.v.read(p.cx);
  await until(() => p.ops().includes("turns"));
  p.write(2);
  expect(await until(p.all, 3000)).not.toBe(null);
  await until(() => !p.v.reading);
  expect(p.v.reading).toBe(false);
  expect(p.ops().filter((o) => o === "turns").length).toBe(1);
}, 30000);
