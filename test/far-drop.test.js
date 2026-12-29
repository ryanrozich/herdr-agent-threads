// bun test: a pane on a session of another machine after the link to it dropped (test/far-link.js).
// The turns written meanwhile are on screen within seconds of the link's return, brought by one
// call: the follow asked again from the pane's own place. test/remote-drop.test.js has the
// banner for a machine read without a session server.
import { test, expect, afterEach } from "bun:test";
import { setup, makeCx, unsliced, Threads, H } from "./render-harness.js";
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

test("replies lost with no word: the pane asks once more 8 s after the follow was due, and one call brings the turn", async () => {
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

test("a follow waits 15 s, and 10 while the agent works, with Herdr's own 30 s past that", async () => {
  for (const [status, wait] of [["idle", 15000], ["working", 10000]]) {
    const p = await farPane({ status, rtt: 0 });
    p.write(2);
    await until(() => p.calls.some((c) => c.op === "follow"));
    const c = p.calls.find((x) => x.op === "follow");
    expect([c.wait_ms, c.asked]).toEqual([wait, wait + 30000]);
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

// The clock goes on two minutes with no timer run, as when the computer slept, and Herdr then
// refuses the follow that was out.
for (const status of ["idle", "working"]) {
  test(`the computer slept for two minutes and the link is back after a second (${status}): no banner, and the turn written meanwhile comes`, async () => {
    const p = await farPane({ status });
    const said = new Set();
    const look = setInterval(() => { for (const b of p.v.bannerTitles()) said.add(b); }, 20);
    const real = Date.now;
    Date.now = () => real() + 120000;
    try {
      p.drop("cut");
      p.write(2);
      await sleep(1000);
      p.back();
      expect(await until(p.all, 4000)).not.toBe(null);
      await sleep(1000);
    } finally { clearInterval(look); Date.now = real; }
    expect([...said]).toEqual([]);
  }, 30000);
}

test("a machine that is still gone after the computer slept: the pane says so, after it asked again", async () => {
  const p = await farPane();
  const real = Date.now;
  Date.now = () => real() + 120000;
  try {
    p.clear();
    p.drop("cut");
    await sleep(2000);
    expect(p.v.bannerTitles()).toEqual([]);
    expect(await until(() => p.v.bannerTitles().length > 0, 6000)).not.toBe(null);
    expect(p.v.bannerTitles()).toEqual(["m1 can't be reached"]);
    p.back();
    expect(await until(() => p.v.bannerTitles().length === 0, 5000)).not.toBe(null);
  } finally { Date.now = real; }
}, 30000);

// 9 s for each round trip: longer than a follow is waited for before the next one is sent.
test("a link that answers after nine seconds: the turn comes, and the pane never says the machine can't be reached", async () => {
  const p = await farPane({ waitMs: 1000, rtt: 9000 });
  const said = new Set();
  const look = setInterval(() => { for (const b of p.v.bannerTitles()) said.add(b); }, 50);
  try {
    // The follow that was out answers, and the next one is asked. The turn is there by the time it arrives.
    expect(await until(() => p.calls.length > 0, 10000)).not.toBe(null);
    p.write(2);
    expect(await until(p.all, 13000)).not.toBe(null);
    await sleep(12000);
  } finally { clearInterval(look); }
  expect([...said]).toEqual([]);
}, 60000);

test("two panes on one session, the other one reading a long backlog: the turns come once, beside the page of the follow that was out", async () => {
  const p = await farPane({ rtt: 100 });
  const other = unsliced(new Threads());
  const cx = makeCx();
  cx.sleepHook = sleep;
  other.init(H.state.props, cx);
  try {
    expect(await until(() => other.current()?.loaded && !other.reading, 5000)).not.toBe(null);
    expect(other.current()).toBe(p.v.current());
    p.clear();
    // 100 KB/s, and three pages of turns.
    let free = Date.now();
    const sent = { turns: 0, follow: 0 };
    p.reply = async (req, r) => {
      const n = JSON.stringify(r).length;
      sent[req.op] += n;
      free = Math.max(free, Date.now()) + n / 100;
      await sleep(free - Date.now());
      return r;
    };
    other.read(cx);
    p.write(2, "w ".repeat(40000), 9);
    expect(await until(p.all, 40000)).not.toBe(null);
    await until(() => p.srv.held === 1);
    const all = JSON.stringify(p.v.current().turns).length;
    // The read brings them once. The follow that was out at the change brings a page of its own,
    // and no other does.
    expect(all).toBeGreaterThan(600000);
    expect(sent.turns).toBeLessThan(all * 1.2);
    expect(sent.follow).toBeLessThan(270000);
  } finally { other.close(); }
}, 60000);

// Whether the newest follow is late by now, with a tick for each second until then.
const late = (pace, now) => { let woke = false; pace.wake = () => { woke = true; pace.late(); }; for (let t = pace.seen + 1000; t < now; t += 1000) pace.tick(t); pace.tick(now); return woke; };
const send = (pace, now) => { const n = pace.next(false); pace.add({}, n, new Promise(() => {}), () => {}, now); return n; };
test("a late follow is asked again beside the first, with a short wait and a smaller page, which grows back", () => {
  const pace = new FollowPace();
  expect(send(pace, 0)).toEqual({ wait_ms: 15000, page: 262144, limit: 45000 });
  expect(late(pace, 22999)).toBe(false);
  expect(late(pace, 23000)).toBe(true);
  expect(send(pace, 23000)).toEqual({ wait_ms: 2000, page: 65536, limit: 32000 });
  expect(pace.outs.length).toBe(2);
  expect(late(pace, 33000)).toBe(true);
  // Silent for the whole of the first one's limit: the pane says so.
  send(pace, 33000);
  expect(late(pace, 42999)).toBe(false);
  expect(pace.missed(pace.outs[0], 45000)).toBe(true);
  expect(pace.outs.length).toBe(2);
  expect(pace.heard(true)).toBe(true);
  expect(pace.outs.length).toBe(0);
  expect(pace.next(true)).toEqual({ wait_ms: 10000, page: 131072, limit: 40000 });
  expect(pace.heard(true)).toBe(false);
  expect(pace.next(true).page).toBe(262144);
});

test("follows that Herdr refuses: said from the second one on, after 3 s, and the page stays as it was", () => {
  const pace = new FollowPace();
  send(pace, 0);
  expect(pace.missed(pace.outs[0], 1000)).toBe(false);
  send(pace, 1000);
  expect(pace.missed(pace.outs[0], 3999)).toBe(false);
  send(pace, 3999);
  expect(pace.missed(pace.outs[0], 4000)).toBe(true);
  expect(pace.next(true).page).toBe(262144);
});

test("time asleep counts against no follow: the newest is asked again at once, and refusals start over", () => {
  // Herdr's refusal comes before the first tick after the sleep, or after it.
  for (const first of ["refusal", "tick"]) {
    const pace = new FollowPace();
    send(pace, 0);
    expect(late(pace, 3000)).toBe(false);
    if (first === "tick") {
      let woke = 0;
      pace.wake = () => { woke++; pace.late(); };
      pace.tick(600000);
      expect(woke).toBe(1);
      send(pace, 600000);
    }
    expect(pace.missed(pace.outs[0], 600500)).toBe(false);
    send(pace, 600500);
    expect(pace.missed(pace.outs[0], 601500)).toBe(false);
    send(pace, 601500);
    expect(pace.missed(pace.outs[0], 603500)).toBe(true);
    // Refused before a sleep as well as after it.
    send(pace, 604500);
    expect(pace.missed(pace.outs[0], 900000)).toBe(false);
  }
});

test("an answer that comes after another was taken in its place is still told of", async () => {
  const pace = new FollowPace();
  const strays = [];
  let one;
  pace.add({}, pace.next(false), new Promise((r) => { one = r; }), (f) => strays.push(f));
  pace.late();
  pace.add({}, pace.next(false), Promise.resolve({ woke: "timeout" }), (f) => strays.push(f));
  expect((await pace.first()).f).toEqual({ woke: "timeout" });
  pace.heard(false);
  one({ woke: "new" });
  await sleep(1);
  expect(strays).toEqual([{ woke: "new" }]);
});
