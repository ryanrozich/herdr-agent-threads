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
