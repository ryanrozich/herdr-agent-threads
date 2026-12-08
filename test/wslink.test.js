// bun test: the window's link to this computer's session server (wslink.js) on its own, over a
// stand-in socket that answers at once (no server, no Herdr). The whole path, through the real
// server and the measured gpui-kit WebSocket, is test/ws-local.test.js.
import { expect, test } from "bun:test";
import { V } from "../mods/agent-threads/server/protocol.js";
import { IN_FLIGHT, WsLink } from "../mods/agent-threads/wslink.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(f, n = 200) {
  for (let i = 0; i < n; i++) { if (f()) return true; await tick(); }
  return Boolean(f());
}

// A server that answers hello, subscribe and unsubscribe; holdSub(msg) keeps a subscribe's
// reply back. Each connection is one socket, kept in socks.
function stand(helloOk = { v: V }) {
  const socks = [];
  let subId = 0;
  let holdSub = () => false;
  const connect = async () => {
    const q = [];
    let waiter = null;
    let closed = false;
    const give = (m) => {
      const t = JSON.stringify(m);
      if (waiter) { const w = waiter; waiter = null; w.res(t); } else q.push(t);
    };
    const sock = {
      writes: [],
      give,
      read() {
        if (q.length) return Promise.resolve(q.shift());
        if (closed) return Promise.reject(new Error("closed"));
        return new Promise((res, rej) => { waiter = { res, rej }; });
      },
      write(text) {
        const m = JSON.parse(text);
        sock.writes.push(m);
        if (m.op === "hello") give({ v: V, id: m.id, ok: helloOk });
        else if (m.op === "subscribe") { const r = { v: V, id: m.id, ok: { sub: ++subId } }; if (!holdSub(m)) give(r); }
        else if (m.op === "unsubscribe") give({ v: V, id: m.id, ok: { sub: m.sub } });
        return Promise.resolve();
      },
      close() {
        closed = true;
        if (waiter) { const w = waiter; waiter = null; w.rej(new Error("closed")); }
      },
    };
    socks.push(sock);
    return sock;
  };
  return { socks, connect, hold: (f) => { holdSub = f; } };
}
const sub = (file) => ({ addr: { file, harness: "claude" }, cursor: () => null, push() {}, lost() {} });

test("a pane that lets go of its subscription while the link is still restoring the others tells the server", async () => {
  const s = stand();
  const link = new WsLink({
    info: async () => ({ host: "127.0.0.1", port: 1, token: "t" }),
    connect: s.connect,
    sleep: () => tick(),
    spawn: (f) => { Promise.resolve().then(f); },
    backoff: [0, 0, 0],
  });
  expect(await link.start()).toBe(true);
  link.subscribe("A", sub("a.jsonl"));
  link.subscribe("B", sub("b.jsonl"));
  expect(await waitFor(() => link.subs.get("A")?.id != null && link.subs.get("B")?.id != null)).toBe(true);
  // The connection drops; on the next, B's subscribe is not answered yet, so the link is still
  // restoring when A's has its id.
  s.hold((m) => m.file === "b.jsonl");
  s.socks[0].close();
  expect(await waitFor(() => s.socks.length === 2 && link.subs.get("A")?.id != null)).toBe(true);
  expect(link.state).toBe("retrying");
  const idA = link.subs.get("A").id;
  link.unsubscribe("A");
  expect(await waitFor(() => s.socks[1].writes.some((m) => m.op === "unsubscribe" && m.sub === idA))).toBe(true);
  link.close();
});

// A push as the server sends it (server/ws.js pushAll).
const pushMsg = (seq, sub, kind = "appended") => ({ v: V, push: seq, sub, kind, since: null, ok: {} });
const linkOn = (s) => new WsLink({
  info: async () => ({ host: "127.0.0.1", port: 1, token: "t" }),
  connect: s.connect,
  sleep: () => tick(),
  spawn: (f) => { Promise.resolve().then(f); },
  backoff: [0, 0, 0],
});
const acks = (sock) => sock.writes.filter((m) => m.op === "ack").map((m) => m.upto);

test("while the window rests, pushes are held and not acknowledged, so the server stops at its credits; on waking the pane gets them in order and one ack", async () => {
  const s = stand();
  const link = linkOn(s);
  expect(await link.start()).toBe(true);
  const got = [];
  link.subscribe("A", { ...sub("a.jsonl"), push: (m) => got.push(m.push) });
  expect(await waitFor(() => link.subs.get("A")?.id != null)).toBe(true);
  const id = link.subs.get("A").id;
  const sock = s.socks[0];
  sock.give(pushMsg(1, id));
  expect(await waitFor(() => got.length === 1)).toBe(true);
  expect(acks(sock)).toEqual([1]);
  link.rest(true);
  sock.give(pushMsg(2, id));
  sock.give(pushMsg(3, id));
  for (let i = 0; i < 20; i++) await tick();
  // Read (gpui-kit closes a connection at its ninth unread message), but neither given to the
  // pane nor acknowledged.
  expect(got).toEqual([1]);
  expect(acks(sock)).toEqual([1]);
  link.rest(false);
  expect(got).toEqual([1, 2, 3]);
  expect(acks(sock)).toEqual([1, 3]);
  // For the debug report.
  expect(link.heldAll).toBe(2);
  expect(link.lastRest.held).toBe(2);
  // Waking again changes nothing.
  link.rest(false);
  expect(acks(sock)).toEqual([1, 3]);
  link.close();
});

test("pushes held from a connection that dropped while the window rested are not acknowledged on the next one", async () => {
  const s = stand();
  const link = linkOn(s);
  expect(await link.start()).toBe(true);
  const got = [];
  link.subscribe("A", { ...sub("a.jsonl"), push: (m) => got.push(m.push) });
  expect(await waitFor(() => link.subs.get("A")?.id != null)).toBe(true);
  link.rest(true);
  s.socks[0].give(pushMsg(1, link.subs.get("A").id));
  for (let i = 0; i < 20; i++) await tick();
  s.socks[0].close();
  // The subscription is sent again with the pane's cursor on the next connection, which
  // carries everything since: the held push is stale.
  expect(await waitFor(() => s.socks.length === 2 && link.subs.get("A")?.id != null && link.up)).toBe(true);
  link.rest(false);
  expect(got).toEqual([]);
  expect(acks(s.socks[1])).toEqual([]);
  link.close();
});

// A server that answers hello with what it can do, and nothing else until told to.
const HELLO_NEW = { v: V, ops: ["hello", "open", "turns", "turn", "detail", "calls", "follow", "cancel"], capabilities: { hello: { rev: 1 }, turns: { rev: 1 }, turn: { rev: 1 }, cancel: { rev: 1 }, subscribe: { rev: 1 } } };
const HELLO_OLD = { v: V, ops: ["hello", "open", "turns", "turn", "detail", "calls", "follow"] };

test("the link learns from hello what the server can do, from its capabilities or an older server's ops list", async () => {
  const fresh = linkOn(stand(HELLO_NEW));
  expect(fresh.can("cancel")).toBe(false);
  expect(await fresh.start()).toBe(true);
  expect(fresh.can("cancel")).toBe(true);
  expect(fresh.can("turns")).toBe(true);
  expect(fresh.can("search")).toBe(false);
  expect(fresh.can("constructor")).toBe(false);
  fresh.close();
  const old = linkOn(stand(HELLO_OLD));
  expect(await old.start()).toBe(true);
  expect(old.can("turns")).toBe(true);
  expect(old.can("cancel")).toBe(false);
  old.close();
});

test("a closed pane's requests are ended: those not sent fail as cancelled, those sent are named to the server", async () => {
  const s = stand(HELLO_NEW);
  const link = linkOn(s);
  expect(await link.start()).toBe(true);
  const sock = s.socks[0];
  const ends = [];
  const ask = (owner, n) => link.request("turns", { file: `${owner}.jsonl`, harness: "claude", n }, null, owner).then(() => ends.push(`${owner}${n} ok`), (e) => ends.push(`${owner}${n} ${e.code}`));
  // Three go out (IN_FLIGHT), two of pane A's and one of pane B's; A's third and B's second wait.
  ask("A", 1); ask("A", 2); ask("B", 1); ask("A", 3); ask("B", 2);
  const sentIds = () => sock.writes.filter((m) => m.op === "turns").map((m) => m.id);
  const cancels = () => sock.writes.filter((m) => m.op === "cancel");
  expect(sentIds().length).toBe(3);
  expect(link.cancel("A")).toBe(3);
  await tick();
  // The one that waited failed here and was never sent.
  expect(ends).toEqual(["A3 cancelled"]);
  // Every place is taken, so the cancels wait for one: B's request is answered, and they go
  // out ahead of B's second.
  expect(cancels()).toEqual([]);
  sock.give({ v: V, id: sentIds()[2], ok: {} });
  expect(await waitFor(() => cancels().length === 1)).toBe(true);
  expect(sentIds().length).toBe(3);
  expect(cancels().every((m) => m.v === V && m.id != null)).toBe(true);
  // The server answers as it does: cancel's own reply, then the cancelled request's error.
  const answered = new Set();
  for (let i = 0; i < 50 && answered.size < 2; i++) {
    for (const c of cancels()) {
      if (answered.has(c.id)) continue;
      answered.add(c.id);
      sock.give({ v: V, id: c.id, ok: { target: c.target, found: true } });
      sock.give({ v: V, id: c.target, error: { code: "cancelled", message: "the request was cancelled", retry: "no" } });
    }
    await tick();
  }
  // The places they gave back: B's second goes out.
  expect(await waitFor(() => sentIds().length === 4)).toBe(true);
  expect(cancels().map((m) => m.target)).toEqual(sentIds().slice(0, 2));
  expect(ends.sort()).toEqual(["A1 cancelled", "A2 cancelled", "A3 cancelled", "B1 ok"]);
  expect(link.cancel("A")).toBe(0);
  link.close();
});

// What the server has still to answer: each request and each cancel written brings one reply.
const unanswered = (sock, replied) => sock.writes.filter((m) => m.op !== "hello" && m.op !== "ack" && !replied.has(m.id)).length;

test("a cancel takes one of the three places in flight, so no more than three replies are ever owed", async () => {
  const s = stand(HELLO_NEW);
  const link = linkOn(s);
  expect(await link.start()).toBe(true);
  const sock = s.socks[0];
  const replied = new Set();
  const ends = [];
  for (const n of [1, 2, 3]) link.request("follow", { file: "A.jsonl", harness: "claude", n }, null, "A").then(() => ends.push(`${n} ok`), (e) => ends.push(`${n} ${e.code}`));
  const ids = sock.writes.filter((m) => m.op === "follow").map((m) => m.id);
  expect(ids.length).toBe(IN_FLIGHT);
  // All three places are A's: its cancels wait for a place, and none is written yet.
  expect(link.cancel("A")).toBe(3);
  await tick();
  expect(sock.writes.filter((m) => m.op === "cancel")).toEqual([]);
  expect(unanswered(sock, replied)).toBe(IN_FLIGHT);
  // Asking again names nothing twice.
  expect(link.cancel("A")).toBe(0);
  // The first answers by itself: its cancel is never sent, and the next one's goes out.
  const answer = (m) => { replied.add(m.id); sock.give(m); };
  answer({ v: V, id: ids[0], ok: { woke: "timeout" } });
  expect(await waitFor(() => sock.writes.some((m) => m.op === "cancel"))).toBe(true);
  let peak = unanswered(sock, replied);
  for (let i = 0; i < 50 && ends.length < 3; i++) {
    for (const c of sock.writes.filter((m) => m.op === "cancel" && !replied.has(m.id))) {
      answer({ v: V, id: c.id, ok: { target: c.target, found: true } });
      answer({ v: V, id: c.target, error: { code: "cancelled", message: "the request was cancelled", retry: "no" } });
    }
    await tick();
    peak = Math.max(peak, unanswered(sock, replied));
  }
  expect(peak).toBeLessThanOrEqual(IN_FLIGHT);
  expect(ends.sort()).toEqual(["1 ok", "2 cancelled", "3 cancelled"]);
  expect(sock.writes.filter((m) => m.op === "cancel").map((m) => m.target)).toEqual(ids.slice(1));
  expect(link.out).toBe(0);
  link.close();
});

test("a server with no cancel op is sent none, and an error carries the server's retry", async () => {
  const s = stand(HELLO_OLD);
  const link = linkOn(s);
  expect(await link.start()).toBe(true);
  const sock = s.socks[0];
  let err = null;
  link.request("turns", { file: "a.jsonl", harness: "claude" }, null, "A").catch((e) => { err = e; });
  await tick();
  expect(link.cancel("A")).toBe(0);
  expect(sock.writes.some((m) => m.op === "cancel")).toBe(false);
  const id = sock.writes.find((m) => m.op === "turns").id;
  sock.give({ v: V, id, error: { code: "read_failed", message: "The extractor stopped", retry: "later" } });
  expect(await waitFor(() => err != null)).toBe(true);
  expect(err.code).toBe("read_failed");
  expect(err.retry).toBe("later");
  link.close();
});
