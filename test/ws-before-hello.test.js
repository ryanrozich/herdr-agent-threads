// bun test: what the session server's WebSocket (server/ws.js) takes from a connection that has
// not said hello with its token. All it sends up to that hello is 4 KiB at most, a longer message
// is refused when it is announced and not once it is here, 64 such connections stay open at most,
// and what comes after a refusal is let go. After hello a message may be 8 MiB, as before. Through
// a plain socket, since a WebSocket client sends whole messages only, and with the server in a
// Node of its own, as the daemon is.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";
import { serverDir, sleep } from "./server-harness.js";

setDefaultTimeout(60000);

const TOKEN = "t".repeat(48);
// The listener over the real server; "peak" on its standard input answers the most memory the
// buffers it held on to took since it last was asked, in bytes. It counts from the first time it
// is asked: the collections that takes would slow every other test on a busy machine.
const HOST = `
import { createServer } from ${JSON.stringify(join(serverDir, "index.js"))};
import { listenWs } from ${JSON.stringify(join(serverDir, "ws.js"))};
const w = await listenWs(createServer({}), { token: ${JSON.stringify(TOKEN)} });
let peak = 0;
let on = false;
setInterval(() => { if (!on) return; global.gc(); peak = Math.max(peak, process.memoryUsage().arrayBuffers); }, 10);
process.stdin.on("data", () => { on = true; console.log(peak); peak = 0; });
console.log(w.port);
`;
const host = spawn(process.env.THREADS_NODE ?? "node", ["--expose-gc", "--input-type=module", "-e", HOST], { stdio: ["pipe", "pipe", "inherit"] });
let said = "";
host.stdout.on("data", (d) => { said += d; });
const until = async (f, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await sleep(10); }
  return Boolean(f());
};
async function line() {
  await until(() => said.includes("\n"), 20000);
  const i = said.indexOf("\n");
  const l = said.slice(0, i);
  said = said.slice(i + 1);
  return l;
}
const port = Number(await line());
const peak = async () => { host.stdin.write("peak\n"); return Number(await line()); };

const conns = [];
afterAll(() => { for (const c of conns) c.sock.destroy(); host.kill(); });

// A socket past the WebSocket's handshake. frames: what the server sent, { op, data }. gone: the
// socket is closed. stays: this end stays open after the server closed its own.
function raw(stays = false) {
  return new Promise((resolve) => {
    const c = { sock: connect({ host: "127.0.0.1", port, allowHalfOpen: stays }), frames: [], gone: false };
    conns.push(c);
    let buf = Buffer.alloc(0);
    let up = false;
    c.sock.on("error", () => {});
    c.sock.on("close", () => { c.gone = true; resolve(c); });
    c.sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!up) {
        const i = buf.indexOf("\r\n\r\n");
        if (i < 0) return;
        up = true;
        buf = buf.subarray(i + 4);
        resolve(c);
      }
      while (buf.length >= 2) {
        let n = buf[1] & 0x7f;
        let at = 2;
        if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
        else if (n === 127) { if (buf.length < 10) return; n = buf.readUInt32BE(6); at = 10; }
        if (buf.length < at + n) return;
        c.frames.push({ op: buf[0] & 0x0f, data: buf.subarray(at, at + n) });
        buf = buf.subarray(at + n);
      }
    });
    c.sock.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nSec-WebSocket-Version: 13\r\n\r\n");
  });
}
// The head of a client's frame of n bytes, its mask all zeros, so what follows goes as it is.
function head(op, n, fin = true) {
  const b0 = (fin ? 0x80 : 0) | op;
  if (n < 126) return Buffer.from([b0, 0x80 | n, 0, 0, 0, 0]);
  if (n < 65536) return Buffer.from([b0, 0x80 | 126, n >> 8, n & 255, 0, 0, 0, 0]);
  const h = Buffer.alloc(14);
  h[0] = b0;
  h[1] = 0x80 | 127;
  h.writeUInt32BE(n, 6);
  return h;
}
const say = (c, op, data, fin = true) => c.sock.write(Buffer.concat([head(op, data.length, fin), data]));
const text = (c, msg) => say(c, 0x1, Buffer.from(JSON.stringify(msg)));
const closeCode = (c) => { const f = c.frames.find((x) => x.op === 0x8); return f ? f.data.readUInt16BE(0) : null; };
const answers = (c) => c.frames.filter((f) => f.op === 0x1).map((f) => JSON.parse(f.data.toString()));
const hello = (c, more = {}) => { text(c, { id: "h", v: 1, op: "hello", token: TOKEN, ...more }); return until(() => answers(c)[0]?.ok); };

test("a message of 8 MiB announced before hello closes the connection at once, with none of it sent", async () => {
  const c = await raw();
  c.sock.write(head(0x1, 8 * 1024 * 1024));
  expect(await until(() => closeCode(c) != null, 2000)).toBe(true);
  expect(closeCode(c)).toBe(1009);
  expect(await until(() => c.gone)).toBe(true);
});

test("a first message just over 4 KiB is refused, and a hello under it is taken", async () => {
  const long = await raw();
  text(long, { id: "h", v: 1, op: "hello", token: TOKEN, client: "x".repeat(4096) });
  expect(await until(() => closeCode(long) != null, 2000)).toBe(true);
  expect(closeCode(long)).toBe(1009);
  expect(answers(long)).toEqual([]);
  const short = await raw();
  expect(await hello(short, { client: "x".repeat(3900) })).toBe(true);
});

test("fragments and pings before hello count together towards the 4 KiB", async () => {
  const parts = await raw();
  say(parts, 0x1, Buffer.alloc(3000, 32), false);
  say(parts, 0x0, Buffer.alloc(3000, 32), false);
  expect(await until(() => closeCode(parts) != null, 2000)).toBe(true);
  expect(closeCode(parts)).toBe(1009);
  const pings = await raw();
  for (let i = 0; i < 100; i++) say(pings, 0x9, Buffer.alloc(100, 65));
  expect(await until(() => closeCode(pings) != null, 2000)).toBe(true);
  expect(closeCode(pings)).toBe(1009);
  // Those that fit were answered, as a ping is.
  const pongs = pings.frames.filter((f) => f.op === 0xa).length;
  expect(pongs).toBeGreaterThan(0);
  expect(pongs * 100).toBeLessThan(4096);
});

test("after hello a message of 1 MiB is read, and so is a ping over 4 KiB", async () => {
  const c = await raw();
  expect(await hello(c)).toBe(true);
  text(c, { id: 2, v: 1, op: "nothing", more: "x".repeat(1024 * 1024) });
  expect(await until(() => answers(c).some((m) => m.id === 2))).toBe(true);
  expect(answers(c).find((m) => m.id === 2).error.code).toBe("unknown_op");
  say(c, 0x9, Buffer.alloc(5000, 65));
  expect(await until(() => c.frames.some((f) => f.op === 0xa && f.data.length === 5000))).toBe(true);
  expect(c.gone).toBe(false);
  // Its 8 MiB limit is the one it had.
  c.sock.write(head(0x1, 8 * 1024 * 1024 + 1));
  expect(await until(() => closeCode(c) === 1009, 2000)).toBe(true);
});

test("64 connections without hello stay open at most, the newest of them, and one that says hello is let in and stays", async () => {
  for (const c of conns) c.sock.destroy();
  const known = await raw();
  expect(await hello(known)).toBe(true);
  const silent = [];
  for (let i = 0; i < 88; i++) silent.push(await raw());
  // Well before the 5 s a connection has for its hello.
  await until(() => silent.filter((c) => !c.gone).length <= 64, 2000);
  expect(silent.map((c) => !c.gone)).toEqual(silent.map((_, i) => i >= 24));
  const late = await raw();
  expect(await hello(late)).toBe(true);
  expect(known.gone).toBe(false);
  text(known, { id: 9, v: 1, op: "nothing" });
  expect(await until(() => answers(known).some((m) => m.id === 9))).toBe(true);
});

test("20 clients that connect at once are all let in, and a burst of 100 that say nothing leaves 64 open", async () => {
  for (const c of conns) c.sock.destroy();
  const clients = await Promise.all(Array.from({ length: 20 }, () => raw()));
  expect(await Promise.all(clients.map((c) => hello(c)))).toEqual(clients.map(() => true));
  const all = await Promise.all(Array.from({ length: 100 }, () => raw()));
  expect(await until(() => all.filter((c) => !c.gone).length <= 64, 2000)).toBe(true);
  expect(all.filter((c) => !c.gone).length).toBe(64);
  expect(clients.some((c) => c.gone)).toBe(false);
});

test("a connection that never makes the handshake is closed, and so is one refused it that stays open", async () => {
  for (const c of conns) c.sock.destroy();
  const plain = (first) => {
    const c = { sock: connect({ host: "127.0.0.1", port, allowHalfOpen: true }), ended: false, gone: false };
    conns.push(c);
    c.sock.on("error", () => {});
    c.sock.on("close", () => { c.gone = true; });
    c.sock.on("end", () => { c.ended = true; });
    // This end is never closed, so only the server lets the socket go.
    c.sock.on("data", () => {});
    if (first) c.sock.write(first);
    return c;
  };
  const silent = plain(null);
  const half = plain("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n");
  const refused = plain("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  await sleep(10500);
  // Nothing was written to these since, so the server ended them of itself.
  expect(await until(() => silent.ended && half.ended)).toBe(true);
  // The refused one got its end with the refusal. That its socket is gone too shows in a write.
  expect(await until(() => { if (!refused.gone) refused.sock.write("x"); return refused.gone; })).toBe(true);
});

test("what a refused connection goes on sending is not kept", async () => {
  // Nothing left open by the tests before, whose buffers would be counted.
  for (const c of conns) c.sock.destroy();
  await sleep(300);
  await peak();
  await sleep(100);
  const before = await peak();
  const c = await raw(true);
  text(c, { id: 1, v: 1, op: "hello", token: "wrong" });
  expect(await until(() => closeCode(c) === 1008)).toBe(true);
  expect(answers(c)[0].error.code).toBe("bad_token");
  await peak();
  // The client leaves its end open and sends a message of 7 MiB, for as long as it is let.
  c.sock.write(head(0x1, 7 * 1024 * 1024));
  const block = Buffer.alloc(65536, 32);
  for (let i = 0; i < 111 && !c.gone; i++) { c.sock.write(block); await sleep(1); }
  await sleep(300);
  // The parts on their way through are counted too, a few at a time: far under what was sent.
  expect((await peak()) - before).toBeLessThan(3 * 1024 * 1024);
  // The server lets the socket go whatever the client does: a later write finds nobody.
  expect(await until(() => { c.sock.write("x"); return c.gone; })).toBe(true);
});
