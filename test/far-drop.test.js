// bun test: a pane on a session of another machine after the link to it dropped (test/far-link.js).
// The turns written meanwhile are on screen within seconds of the link's return, brought by one
// call: the follow asked again from the pane's own place. test/remote-drop.test.js has the
// banner for a machine read without a session server.
import { test, expect, afterEach } from "bun:test";
import { setup } from "./render-harness.js";
import { FollowPace } from "../mods/agent-threads/farfollow.js";
import { GONE, closeAll, farPane, sleep, until } from "./far-link.js";

setup();
afterEach(closeAll);

test("a link that breaks for two seconds: no banner, and one call brings the turn written meanwhile", async () => {
  const p = await farPane({ waitMs: 5000 });
  p.drop("cut");
  await sleep(500);
  p.write(2);
  await sleep(1500);
  expect(p.v.bannerTitles()).toEqual([]);
  p.clear();
  p.back();
  expect(await until(p.all, 1600)).not.toBe(null);
  // That follow, and the one that waits for the next change.
  await until(() => p.srv.held === 1);
  expect(p.ops()).toEqual(["follow", "follow"]);
  expect(p.others()).toEqual([]);
}, 30000);

test("replies lost with no word: the pane asks again 8 s after the follow was due, and one call brings the turn", async () => {
  const p = await farPane({ waitMs: 1000, rtt: 100 });
  await until(() => p.calls.length > 0);
  p.drop("lost");
  p.write(2);
  await sleep(6000);
  p.clear();
  p.back();
  expect(await until(p.all, 5000)).not.toBe(null);
  await until(() => p.srv.held === 1);
  expect(p.ops()).toEqual(["follow", "follow"]);
  expect(p.others()).toEqual([]);
  expect(p.v.bannerTitles()).toEqual([]);
}, 30000);

test("Herdr is asked for 8 s past the follow's wait, which is 15 s, and 10 while the agent works", async () => {
  for (const [status, wait] of [["idle", 15000], ["working", 10000]]) {
    const p = await farPane({ status, rtt: 0 });
    p.write(2);
    await until(() => p.calls.some((c) => c.op === "follow"));
    const c = p.calls.find((x) => x.op === "follow");
    expect([c.wait_ms, c.asked]).toEqual([wait, wait + 8000]);
    closeAll();
    delete globalThis.__agentThreadsWindow;
  }
}, 30000);

test("a machine gone for longer: the turns stay under the banner, which goes by itself once it answers, with nothing new to read", async () => {
  const p = await farPane({ waitMs: 1000, rtt: 100 });
  const n = p.turns();
  p.drop("cut");
  expect(await until(() => p.v.bannerTitles().length > 0, 8000)).not.toBe(null);
  expect(p.v.bannerTitles()).toEqual(["m1 can't be reached"]);
  expect(p.v.current().lost).toMatchObject({ on: "m1", why: GONE });
  expect(p.turns()).toBe(n);
  p.clear();
  p.back();
  expect(await until(() => p.v.bannerTitles().length === 0, 4000)).not.toBe(null);
  expect(p.v.current().error ?? null).toBe(null);
  expect(p.turns()).toBe(n);
  expect(p.others()).toEqual([]);
}, 30000);

test("a read that starts while the machine is gone for a moment goes on once it is back, with no hello and no banner", async () => {
  const p = await farPane({ waitMs: 5000, rtt: 50 });
  p.drop("cut");
  p.v.read(p.cx);
  await sleep(200);
  p.clear();
  p.back();
  await until(() => !p.v.reading);
  expect(p.v.reading).toBe(false);
  expect(p.v.current().error ?? null).toBe(null);
  expect(p.v.bannerTitles()).toEqual([]);
  expect(p.others()).toEqual([]);
  expect(p.ops()).not.toContain("hello");
}, 30000);

test("a server that ended while the link was down is started or left as before: the pane still gets the turn", async () => {
  const p = await farPane({ waitMs: 5000, rtt: 50 });
  p.drop("cut");
  p.write(2);
  p.srv.down = 7;
  p.back();
  // No server answers there: the machine's own reader takes over.
  expect(await until(p.all, 15000)).not.toBe(null);
  expect(p.v.bannerTitles()).toEqual([]);
}, 30000);

test("a follow that ran out of time is asked again with a short wait and a smaller page, which grows back", () => {
  const pace = new FollowPace();
  expect(pace.next(false)).toEqual({ wait_ms: 15000, page: 262144, limit: 23000 });
  expect(pace.missed(true, 1000)).toBe(false);
  expect(pace.next(false)).toEqual({ wait_ms: 2000, page: 65536, limit: 10000 });
  expect(pace.missed(true, 3999)).toBe(false);
  expect(pace.missed(true, 4000)).toBe(true);
  expect(pace.heard(true)).toBe(true);
  expect(pace.next(true)).toEqual({ wait_ms: 10000, page: 131072, limit: 18000 });
  expect(pace.heard(true)).toBe(false);
  expect(pace.next(true).page).toBe(262144);
  // One that Herdr refused at once says nothing of the link's speed.
  pace.missed(false, 1);
  expect(pace.next(true).page).toBe(262144);
});
