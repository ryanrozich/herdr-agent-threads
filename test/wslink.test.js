// bun test: the window's link to this computer's session server (wslink.js) on its own, over a
// stand-in socket that answers at once (no server, no Herdr). The whole path, through the real
// server and the measured gpui-kit WebSocket, is test/ws-local.test.js.
import { expect, test } from "bun:test";
import { V } from "../mods/agent-threads/server/protocol.js";
import { WsLink } from "../mods/agent-threads/wslink.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(f, n = 200) {
  for (let i = 0; i < n; i++) { if (f()) return true; await tick(); }
  return Boolean(f());
}

// A server that answers hello, subscribe and unsubscribe; holdSub(msg) keeps a subscribe's
// reply back. Each connection is one socket, kept in socks.
function stand() {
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
        if (m.op === "hello") give({ v: V, id: m.id, ok: { v: V } });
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
