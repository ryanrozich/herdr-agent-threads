// bun test: the window's link (wslink.js) is made with the daemon that wrote ws.json and no
// other. The file names that daemon's process and run (pid, gen), and hello's answer names those
// of whoever took the connection: a process that took a dead daemon's port and answers hello is
// let go of before any request is sent to it.
import { expect, test } from "bun:test";
import { V } from "../mods/agent-threads/server/protocol.js";
import { parseWsInfo } from "../mods/agent-threads/localsrv.js";
import { WsLink } from "../mods/agent-threads/wslink.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(f, n = 200) {
  for (let i = 0; i < n; i++) { if (f()) return true; await tick(); }
  return Boolean(f());
}
// A socket whose other end answers hello with ok and everything else with an empty ok.
function sock(ok) {
  const q = [];
  let waiter = null;
  const s = {
    ops: [],
    closed: false,
    read() {
      if (q.length) return Promise.resolve(q.shift());
      if (s.closed) return Promise.reject(new Error("closed"));
      return new Promise((res, rej) => { waiter = { res, rej }; });
    },
    write(text) {
      const m = JSON.parse(text);
      s.ops.push(m.op);
      const t = JSON.stringify({ v: V, id: m.id, ok: m.op === "hello" ? ok : m.op === "subscribe" ? { sub: 1 } : {} });
      if (waiter) { const w = waiter; waiter = null; w.res(t); } else q.push(t);
      return Promise.resolve();
    },
    close() { s.closed = true; if (waiter) { const w = waiter; waiter = null; w.rej(new Error("closed")); } },
  };
  return s;
}
const FILE = { host: "127.0.0.1", port: 41234, token: "t", pid: 5100, gen: "run-a" };
const hello = (more) => ({ server: "agent-threads", v: V, pid: 5100, gen: "run-a", ...more });
// A link whose tries find, in turn, these files and these servers.
function linkTo(infos, socks) {
  let i = 0;
  let k = 0;
  return new WsLink({
    info: async () => infos[Math.min(i++, infos.length - 1)],
    connect: async () => socks[Math.min(k++, socks.length - 1)],
    sleep: () => tick(),
    spawn: (f) => { Promise.resolve().then(f); },
    backoff: [0, 0, 0],
  });
}

test("the daemon ws.json names is taken", async () => {
  const s = sock(hello());
  const link = linkTo([FILE], [s]);
  expect(await link.start()).toBe(true);
  expect(s.closed).toBe(false);
  link.close();
});

for (const [who, more] of [["another process", { pid: 6200 }], ["another run under the same pid", { gen: "run-b" }], ["one that names no process or run", { pid: undefined, gen: undefined }]]) {
  test(`${who} that answers hello on the port is closed before any request`, async () => {
    const s = sock(hello(more));
    const link = linkTo([FILE], [s]);
    link.subscribe("A", { addr: { file: "/w/a.jsonl", harness: "claude" }, cursor: () => null, push() {}, lost() {} });
    expect(await link.start()).toBe(false);
    expect(link.up).toBe(false);
    expect(s.closed).toBe(true);
    expect(s.ops).toEqual(["hello"]);
  });
}

test("a ws.json that names no process or run is no server's, and a link given one takes no daemon that names its own", async () => {
  const { pid, gen, ...bare } = FILE;
  const read = (j) => parseWsInfo({ code: 0, stdout: `${JSON.stringify(j)}\n` });
  expect(read(FILE)).toEqual(FILE);
  for (const j of [bare, { ...bare, pid }, { ...bare, gen }]) expect(read(j)).toBe(null);
  const s = sock(hello());
  expect(await linkTo([bare], [s]).start()).toBe(false);
  expect(s.closed).toBe(true);
  expect(s.ops).toEqual(["hello"]);
});

test("a link that dropped goes on with the daemon that is there now, by the file as it is now", async () => {
  const first = sock(hello());
  const other = sock(hello({ pid: 6200, gen: "x" }));
  const second = sock(hello({ pid: 5200, gen: "run-b" }));
  const link = linkTo([FILE, FILE, { ...FILE, pid: 5200, gen: "run-b" }], [first, other, second]);
  expect(await link.start()).toBe(true);
  link.subscribe("A", { addr: { file: "/w/a.jsonl", harness: "claude" }, cursor: () => null, push() {}, lost() {} });
  first.close();
  expect(await waitFor(() => second.ops.includes("subscribe") && link.up)).toBe(true);
  expect(other.ops).toEqual(["hello"]);
  expect(other.closed).toBe(true);
  link.close();
});
