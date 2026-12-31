// bun test: the window's link (wslink.js) with a server that is there and says nothing, over a
// stand-in socket and a clock and timers of the test's own (no server, no Herdr). A reply is
// waited for until REPLY_SLACK_MS after the request's own wait and after the last message
// read; then the socket is dropped as one that closed, and the link connects again. One try at
// a connection is given OPEN_MS, and a try that runs out ends the reconnect schedule. The whole
// path, with the real server stopped under a pane, is test/local-silent.test.js.
import { expect, test } from "bun:test";
import { V, WAIT_DEFAULT } from "../mods/agent-threads/server/protocol.js";
import { LATE, OPEN_MS, REPLY_SLACK_MS, WsLink } from "../mods/agent-threads/wslink.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(f, n = 200) {
  for (let i = 0; i < n; i++) { if (f()) return true; await tick(); }
  return Boolean(f());
}

// A clock and one-shot timers: run(ms) moves the clock on and runs what came due, in order.
function clock() {
  const c = { t: 1000, timers: [], asked: 0 };
  c.now = () => c.t;
  c.after = (ms, fn) => { c.asked++; c.timers.push({ at: c.t + ms, fn }); };
  c.run = async (ms) => {
    const end = c.t + ms;
    for (;;) {
      const due = c.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      c.timers.splice(c.timers.indexOf(due), 1);
      c.t = Math.max(c.t, due.at);
      due.fn();
      await tick();
    }
    c.t = end;
    await tick();
  };
  return c;
}

// A server that answers hello and subscribe at once, and any other request only when the test
// says (answer). quiet(true): it answers nothing from then on, hello included.
function stand() {
  const socks = [];
  let subId = 0;
  let quiet = false;
  const connect = async () => {
    const q = [];
    let waiter = null;
    const sock = {
      writes: [], closed: false,
      give(m) {
        const t = JSON.stringify(m);
        if (waiter) { const w = waiter; waiter = null; w.res(t); } else q.push(t);
      },
      answer(op, ok = {}) { const m = sock.writes.findLast((x) => x.op === op); sock.give({ v: V, id: m.id, ok }); },
      read() {
        if (q.length) return Promise.resolve(q.shift());
        if (sock.closed) return Promise.reject(new Error("closed"));
        return new Promise((res, rej) => { waiter = { res, rej }; });
      },
      write(text) {
        const m = JSON.parse(text);
        sock.writes.push(m);
        if (quiet) return Promise.resolve();
        if (m.op === "hello") sock.give({ v: V, id: m.id, ok: { v: V } });
        else if (m.op === "subscribe") sock.give({ v: V, id: m.id, ok: { sub: ++subId } });
        return Promise.resolve();
      },
      close() {
        sock.closed = true;
        if (waiter) { const w = waiter; waiter = null; w.rej(new Error("closed")); }
      },
    };
    socks.push(sock);
    return sock;
  };
  return { socks, connect, quiet: (on) => { quiet = on; } };
}
const INFO = { host: "127.0.0.1", port: 1, token: "t" };
function linkOn(s, c, more = {}) {
  return new WsLink({ info: async () => INFO, connect: s.connect, sleep: () => tick(), spawn: (f) => { Promise.resolve().then(f); }, backoff: [0, 0, 0], after: c.after, now: c.now, ...more });
}
const sub = (file, lost = () => {}) => ({ addr: { file, harness: "claude" }, cursor: () => null, push() {}, lost });
const failed = (p) => p.then(() => null, (e) => e);

test("the bounds: 8 s past a request's own wait for its reply, 15 s for one try at a connection", () => {
  expect(REPLY_SLACK_MS).toBe(8000);
  expect(OPEN_MS).toBe(15000);
  expect(WAIT_DEFAULT).toBe(20000);
});

test("a request with a wait of 2 s that gets no reply and no other message in 10 s has its socket dropped, fails as lost, and the link connects again with its subscription", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  link.subscribe("A", sub("a.jsonl"));
  expect(await waitFor(() => link.subs.get("A")?.id != null)).toBe(true);
  const r = failed(link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 }));
  await tick();
  // Three timers so far: the try's, hello's reply's (which the subscribe's falls under), and
  // this request's, due sooner.
  expect(c.asked).toBe(3);
  // One millisecond short of the 10 s: still waiting, the socket open.
  await c.run(9999);
  expect(s.socks[0].closed).toBe(false);
  expect(link.state).toBe("up");
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  // The reconnect schedule: a new socket, hello, and the subscription sent again.
  expect(await waitFor(() => link.state === "up" && s.socks.length === 2)).toBe(true);
  expect(s.socks[1].writes.map((m) => m.op)).toEqual(["hello", "subscribe"]);
  expect(link.following("A")).toBe(true);
  link.close();
});

test("a request with a deadline of 5 s and no reply has its socket dropped 8 s after that", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  const r = failed(link.request("locate", { harness: "claude", deadline_ms: 5000 }));
  await tick();
  await c.run(12999);
  expect(s.socks[0].closed).toBe(false);
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  link.close();
});

test("a request with no wait of its own is given the server's default, 20 s, and the 8 s after it", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  const r = failed(link.request("detail", { file: "a.jsonl", harness: "claude", n: 1 }));
  await tick();
  await c.run(WAIT_DEFAULT + REPLY_SLACK_MS - 1);
  expect(s.socks[0].closed).toBe(false);
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  link.close();
});

test("a message read meanwhile is a sign of life: the reply is waited for until 8 s after it", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  link.subscribe("A", sub("a.jsonl"));
  expect(await waitFor(() => link.subs.get("A")?.id != null)).toBe(true);
  const r = failed(link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 }));
  await tick();
  // 9 s on a push comes: the 10 s pass with the socket open, and it is dropped 8 s after the push.
  await c.run(9000);
  s.socks[0].give({ v: V, push: 1, sub: link.subs.get("A").id, kind: "appended", since: null, ok: {} });
  await tick();
  await c.run(7999);
  expect(s.socks[0].closed).toBe(false);
  expect(link.state).toBe("up");
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  link.close();
});

test("a reply in time ends the wait: nothing is dropped, and no timer is asked for while no request is out", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  const r = link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 });
  await tick();
  await c.run(5000);
  s.socks[0].answer("turns", { turns: [] });
  expect(await r).toEqual({ turns: [] });
  // The timers out (the try's, the reply's) come due and find nothing to do.
  await c.run(60000);
  expect(s.socks.length).toBe(1);
  expect(s.socks[0].closed).toBe(false);
  expect(link.state).toBe("up");
  expect(c.timers.length).toBe(0);
  const asked = c.asked;
  await c.run(600000);
  expect(c.asked).toBe(asked);
  // The next request is watched again, from its own start.
  const r2 = failed(link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 }));
  await tick();
  expect(c.asked).toBe(asked + 1);
  await c.run(9999);
  expect(s.socks[0].closed).toBe(false);
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r2)?.lost).toBe(true);
  link.close();
});

test("a timer that runs early drops nothing: it is asked for again for the time left", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  const r = failed(link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 }));
  await tick();
  // Every timer out is run now, 4 s in, as a test's flush runs them.
  c.t += 4000;
  for (const x of c.timers.splice(0)) x.fn();
  await tick();
  expect(s.socks[0].closed).toBe(false);
  expect(link.state).toBe("up");
  expect(c.timers.length).toBeGreaterThan(0);
  await c.run(5999);
  expect(s.socks[0].closed).toBe(false);
  await c.run(1);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  link.close();
});

test("a server that takes the connection and never answers hello: the first try ends after 15 s, its socket closed, and the link is down", async () => {
  const s = stand();
  s.quiet(true);
  const c = clock();
  const link = linkOn(s, c);
  const up = link.start();
  expect(await waitFor(() => s.socks[0]?.writes.some((m) => m.op === "hello"))).toBe(true);
  // The timers run early, 4 s in (a test's flush): the try goes on, and is asked about again.
  c.t += 4000;
  for (const x of c.timers.splice(0)) x.fn();
  await tick();
  expect(link.state).toBe("opening");
  expect(s.socks[0].closed).toBe(false);
  await c.run(OPEN_MS - 4000 - 1);
  expect(link.state).toBe("opening");
  expect(s.socks[0].closed).toBe(false);
  await c.run(1);
  expect(link.state).toBe("down");
  expect(s.socks[0].closed).toBe(true);
  expect(link.sock).toBeNull();
  expect(await up).toBe(false);
  expect(s.socks.length).toBe(1);
});

test("a connect that never ends: the try ends after 15 s with the link down, and the socket that comes later is closed", async () => {
  const s = stand();
  const c = clock();
  let give;
  const link = linkOn(s, c, { connect: () => new Promise((r) => { give = r; }) });
  const up = link.start();
  expect(await waitFor(() => typeof give === "function")).toBe(true);
  await c.run(OPEN_MS);
  expect(link.state).toBe("down");
  expect(await up).toBe(false);
  const late = await s.connect();
  give(late);
  await tick();
  expect(late.closed).toBe(true);
  expect(late.writes).toEqual([]);
  expect(link.sock).toBeNull();
});

test("the server's info that never comes: the try ends after 15 s with the link down, and nothing is connected when it comes at last", async () => {
  const s = stand();
  const c = clock();
  let give;
  const link = linkOn(s, c, { info: () => new Promise((r) => { give = r; }) });
  const up = link.start();
  expect(await waitFor(() => typeof give === "function")).toBe(true);
  await c.run(OPEN_MS - 1);
  expect(link.state).toBe("opening");
  await c.run(1);
  expect(link.state).toBe("down");
  expect(await up).toBe(false);
  give(INFO);
  await tick();
  expect(s.socks.length).toBe(0);
});

test("on the reconnect schedule a try that runs out of time ends it: no later try is made, the link is down, and its pane hears it once", async () => {
  const s = stand();
  const c = clock();
  const link = linkOn(s, c);
  expect(await link.start()).toBe(true);
  let lost = 0;
  link.subscribe("A", sub("a.jsonl", () => { lost++; }));
  expect(await waitFor(() => link.subs.get("A")?.id != null)).toBe(true);
  // The server stops answering, and a request goes unanswered: the socket is dropped.
  s.quiet(true);
  const r = failed(link.request("turns", { file: "a.jsonl", harness: "claude", wait_ms: 2000 }));
  await tick();
  await c.run(2000 + REPLY_SLACK_MS);
  expect(s.socks[0].closed).toBe(true);
  expect((await r)?.lost).toBe(true);
  // The first try of the schedule connects and gets no hello.
  expect(await waitFor(() => s.socks.length === 2 && s.socks[1].writes.some((m) => m.op === "hello"))).toBe(true);
  expect(link.state).toBe("retrying");
  expect(lost).toBe(0);
  await c.run(OPEN_MS);
  expect(link.state).toBe("down");
  expect(await link.ready()).toBe(false);
  expect(lost).toBe(1);
  expect(s.socks[1].closed).toBe(true);
  // Two more waits were left on the schedule: neither is used.
  await c.run(60000);
  for (let i = 0; i < 20; i++) await tick();
  expect(s.socks.length).toBe(2);
});

test("on the reconnect schedule a try that is refused is followed by the next, as before", async () => {
  const s = stand();
  const c = clock();
  let refuse = 0;
  const link = linkOn(s, c, { connect: (url) => (refuse-- > 0 ? Promise.reject(new Error("refused")) : s.connect(url)) });
  expect(await link.start()).toBe(true);
  refuse = 2;
  s.socks[0].close();
  expect(await waitFor(() => link.state === "up" && s.socks.length === 2)).toBe(true);
  expect(refuse).toBeLessThan(0);
  link.close();
});

test("open() says true, false or late, and a link given no timer bounds nothing", async () => {
  const s = stand();
  const c = clock();
  const a = linkOn(s, c);
  a.state = "opening";
  expect(await a.open()).toBe(true);
  a.close();
  const b = linkOn(s, c, { info: async () => null });
  b.state = "opening";
  expect(await b.open()).toBe(false);
  s.quiet(true);
  const d = linkOn(s, c);
  d.state = "opening";
  const p = d.open();
  let said = null;
  p.then((x) => { said = x; });
  await tick();
  await c.run(OPEN_MS);
  expect(said).toBe(LATE);
  d.close();
  // No after: the same quiet server is waited for without end, as before the bounds.
  const e = new WsLink({ info: async () => INFO, connect: s.connect, sleep: () => tick(), spawn: (f) => { Promise.resolve().then(f); }, backoff: [0], now: c.now });
  const up = e.start();
  let done = false;
  up.then(() => { done = true; });
  const asked = c.asked;
  await c.run(10 * OPEN_MS);
  for (let i = 0; i < 20; i++) await tick();
  expect(done).toBe(false);
  expect(e.state).toBe("opening");
  expect(c.asked).toBe(asked);
  e.close();
  expect(await up).toBe(false);
});
