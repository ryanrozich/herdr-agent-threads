// agent-threads session server: its WebSocket, for the mod on this computer (a Herdr mod has
// gpui-kit's WebSocket client, and no Unix socket). listenWs(server) listens on 127.0.0.1 only,
// on a port the system picks, and resolves to { host, port, token, someoneThere, close }; daemon.js writes the
// port and token to a 0600 file in its lock folder, which `core/rpc.sh --ws` prints for the mod.
//
// One JSON message per WebSocket text message, as protocol.js has them. The first message on a
// connection is hello with the token; anything else, or another token, gets bad_token and the
// connection is closed. Then every op of OPS, answered by id (cancel ends a request this
// connection has out, and the connection's end all of them), and the WebSocket's own
// (protocol.js WS_OPS): subscribe, unsubscribe, and ack, which has no reply (but a version 2
// ack that is refused is answered with the error). A connection
// sends at most `credits` pushes (the last subscribe's, CREDITS by default) that it has not had
// acknowledged: gpui-kit closes a connection at its ninth unread message, and a pane can be
// too busy to read for a while. What changes meanwhile waits in the session, and goes as one
// push once there is credit (index.js subscribe).
//
// A client's program can be gone with its connection still open: Herdr keeps the socket of a pane
// whose code was replaced by a version that does not know it. So a client says in its hello that it
// answers, and one that did and holds a subscription is asked whether it is there when nothing else
// keeps the daemon (someoneThere). Any message is an answer.
//
// The WebSocket itself is written here (RFC 6455, text frames, no extensions), since Node has
// no server for it built in: the handshake, masked frames from the client, fragments, ping, and
// close. A message over WS_MAX (gpui-kit's own limit) closes the connection. Any process on this
// computer can open one, so what one may cost before its hello is bounded: HELLO_MAX bytes after
// the handshake, HELLO_MS from there to the hello and twice that from the connect, and
// HELLO_CONNS such connections at once. Nothing here writes a file.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer as httpServer } from "node:http";
import { CREDITS, NO_AGENT, V, WS_OPS, checkWs, failure, idOf, reply, versionOf } from "./protocol.js";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const WS_MAX = 8 * 1024 * 1024;
export const HOST = "127.0.0.1";
// How long a connection may go without a good hello.
const HELLO_MS = 5000;
// What a connection may send up to its hello, that one included: the bytes of every frame,
// fragments and pings too. A frame that would pass it is refused by the length it announces.
export const HELLO_MAX = 4096;
// How many connections without a good hello stay open at once (one that sent no handshake yet, or
// plain HTTP, counts too). A new one past that closes the oldest, the one likeliest never to say
// it. Far more than the windows a person opens at once, since a link refused at its first try is
// not tried again for minutes (localsrv.js), and still 256 KiB of messages at most.
export const HELLO_CONNS = 64;

// A frame from the server: final, unmasked.
function frame(op, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeUInt32BE(Math.floor(n / 0x100000000), 2); head.writeUInt32BE(n >>> 0, 6); }
  return Buffer.concat([head, payload]);
}

// Reads the client's frames from socket (after head, what came with the handshake): each whole
// text message to onText; close, a bad frame or one too large to onEnd(code). gate: the
// connection's { left, over }: the bytes it may still send before its hello (Infinity after it),
// and whether it has ended. What comes after the end is let go unread.
function readFrames(socket, head, gate, onText, onEnd, onPing) {
  let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = [];
  let partLen = 0;
  let open = false;
  const parse = () => {
    for (;;) {
      if (gate.over) { buf = Buffer.alloc(0); parts = []; return; }
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) {
        if (buf.length < 10) return;
        if (buf.readUInt32BE(2) !== 0) { onEnd(1009); continue; }
        len = buf.readUInt32BE(6);
        at = 10;
      }
      // A client's frames are masked (RFC 6455 5.1).
      if (!masked) { onEnd(1002); continue; }
      if (len > WS_MAX || partLen + len > WS_MAX || at + 4 + len > gate.left) { onEnd(1009); continue; }
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const data = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + len);
      gate.left -= at + 4 + len;
      if (op === 0x8) { onEnd(1000); continue; }
      if (op === 0x9) { onPing(data); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2 || (op === 0x0 && open)) {
        if (op !== 0x0) { parts = []; partLen = 0; open = true; }
        parts.push(data);
        partLen += data.length;
        if (fin) {
          const text = Buffer.concat(parts).toString("utf8");
          parts = [];
          partLen = 0;
          open = false;
          onText(text);
        }
        continue;
      }
      onEnd(1002);
    }
  };
  socket.on("data", (d) => { if (gate.over) return; buf = buf.length ? Buffer.concat([buf, d]) : d; parse(); });
  parse();
}

// One connection: hello first, then requests, subscriptions and their pushes. known(): its hello
// was good. conns: the open connections, this one with them until it ends.
function serveConn(socket, head, server, tokenOk, track, known, conns) {
  let authed = false;
  let ended = false;
  const gate = { left: HELLO_MAX, over: false };
  const subs = new Map();
  // The connection's own requests (index.js connection): cancel ends one of them, and the
  // connection's end all of them.
  const requests = server.connection({ ws: true });
  let seq = 0;
  let acked = 0;
  let credits = CREDITS;
  let flushing = false;
  const write = (text) => { if (!ended) socket.write(frame(0x1, Buffer.from(text, "utf8"))); };
  // For someoneThere. heard: called at the client's next message.
  const conn = { answers: false, heard: null, follows: () => subs.size > 0, ask: () => write(`{"v":${V},"ask":"there"}`) };
  conns.add(conn);
  const end = (code = 1000) => {
    if (ended) return;
    ended = true;
    gate.over = true;
    conns.delete(conn);
    clearTimeout(helloTimer);
    const held = subs.size > 0;
    for (const s of subs.values()) s.close();
    subs.clear();
    requests.close();
    // The daemon looks again at whether it is idle: its idle check may have come while these held it.
    if (held) track(Promise.resolve());
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    try { socket.end(frame(0x8, p)); } catch { /* gone */ }
    setTimeout(() => { try { socket.destroy(); } catch { /* gone */ } }, 1000).unref?.();
  };
  const helloTimer = setTimeout(() => end(1008), HELLO_MS);
  helloTimer.unref?.();
  socket.on("error", () => end(1011));
  socket.on("close", () => end(1000));
  // Every subscription's next event, while the connection has credit.
  const pushAll = () => {
    for (let any = true; any && !ended && seq - acked < credits;) {
      any = false;
      for (const [id, sub] of subs) {
        if (seq - acked >= credits) break;
        const ev = sub.take();
        if (!ev) continue;
        seq++;
        write(`{"v":${sub.v},"push":${seq},"sub":${id},"kind":${JSON.stringify(ev.kind)},"since":${JSON.stringify(ev.since ?? null)},"ok":${ev.ok}}`);
        any = true;
      }
    }
  };
  // Changes that come together go as one push.
  const flush = () => {
    if (flushing || ended) return;
    flushing = true;
    setImmediate(() => { flushing = false; pushAll(); });
  };
  const onText = (text) => {
    if (ended) return;
    conn.heard?.();
    let req = null;
    try { req = JSON.parse(text); } catch { req = null; }
    if (!authed) {
      if (req?.op !== "hello" || !tokenOk(req.token)) {
        write(JSON.stringify(failure(idOf(req), "bad_token", "the first message must be hello with this server's token", versionOf(req))));
        end(1008);
        return;
      }
      authed = true;
      conn.answers = req.answers === true;
      gate.left = Number.POSITIVE_INFINITY;
      clearTimeout(helloTimer);
      known();
    }
    if (!req) { write(JSON.stringify(failure(null, "bad_json", "the message is not JSON"))); return; }
    if (WS_OPS.includes(req.op)) {
      const bad = checkWs(req);
      if (bad) {
        const { code, message, ...more } = bad;
        // ack has no reply in version 1, not even a refusal. Version 2 answers one it refuses
        // (an ack carries no id, so with id null): an ack dropped in silence stops the pushes.
        if (req.op !== "ack" || req.v >= 2) write(JSON.stringify(failure(idOf(req), code, message, versionOf(req), more)));
        return;
      }
      if (req.op === "ack") { acked = Math.min(seq, Math.max(acked, req.upto)); pushAll(); return; }
      if (req.op === "unsubscribe") {
        subs.get(req.sub)?.close();
        subs.delete(req.sub);
        write(JSON.stringify(reply(req.id, { sub: req.sub }, req.v)));
        // As in end(): the daemon looks again at whether it is idle.
        track(Promise.resolve());
        return;
      }
      if (req.credits) credits = req.credits;
      // One of the session's agents is looked up first; the subscription begins when it is found.
      if (req.agent != null) {
        // Past the request's deadline it is refused, and a late answer begins nothing.
        let over = false;
        const refuse = (code, message) => { if (!over && !ended) write(JSON.stringify(failure(idOf(req), code, message, req.v))); over = true; };
        const timer = req.deadline_ms == null ? null : setTimeout(() => refuse("timeout", "the request ran past its deadline"), req.deadline_ms);
        track(server.sided(req).then((own) => {
          if (!own) throw new Error(NO_AGENT);
          if (!over && !ended) subscribed(own);
        }).catch((err) => refuse("read_failed", err.message)).finally(() => clearTimeout(timer)));
        return;
      }
      subscribed(req);
      return;
    }
    const { token: _token, ...rest } = req;
    track(requests.handle(rest).then(write));
  };
  const subscribed = (req) => {
    let sub;
    try { sub = server.subscribe(req, flush); } catch (err) { write(JSON.stringify(failure(idOf(req), "internal", String(err?.message ?? err).slice(0, 200), req.v))); return; }
    // Its pushes carry the version the subscribe was sent in.
    sub.v = req.v;
    subs.set(sub.id, sub);
    write(JSON.stringify(reply(req.id, { sub: sub.id, credits, ...sub.about }, req.v)));
    flush();
    // The daemon's idle time starts again: it may be asking the clients that were here before.
    track(Promise.resolve());
  };
  readFrames(socket, head, gate, onText, end, (data) => { if (!ended) socket.write(frame(0xa, data)); });
}

// Listens on HOST, on a port the system picks. track(promise): each request while it runs (the
// daemon does not idle out meanwhile). close: its connections end too, so none is answered by a
// server that is closing.
export function listenWs(server, { token = randomBytes(24).toString("hex"), track = (p) => p } = {}) {
  const want = Buffer.from(token, "utf8");
  const tokenOk = (t) => {
    if (typeof t !== "string") return false;
    const got = Buffer.from(t, "utf8");
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const http = httpServer((_req, res) => { res.writeHead(426, { "Content-Type": "text/plain" }); res.end("WebSocket only\n"); });
  // The connections without a good hello, oldest first.
  const strangers = new Set();
  const conns = new Set();
  // Whether anyone is there of the connections that hold a subscription: each is asked, and the first
  // message from one of them says so. None in ms says no. When any of them did not say it answers,
  // that one is taken to be there and nobody is asked.
  const someoneThere = (ms) => new Promise((resolve) => {
    const held = [...conns].filter((c) => c.follows());
    if (!held.length || held.some((c) => !c.answers)) { resolve(true); return; }
    const done = (yes) => { clearTimeout(late); for (const c of held) if (c.heard === heard) c.heard = null; resolve(yes); };
    const heard = () => done(true);
    // After a process that stood still the timer runs before what came meanwhile is read: that first.
    const late = setTimeout(() => setImmediate(() => done(false)), ms);
    for (const c of held) { c.heard = heard; c.ask(); }
  });
  const sockets = new Set();
  http.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    strangers.add(socket);
    // One that never asks for the WebSocket, or was refused it and stays: serveConn's own wait for
    // the hello starts at the handshake.
    const wait = setTimeout(() => { if (strangers.has(socket)) socket.destroy(); }, 2 * HELLO_MS);
    wait.unref?.();
    socket.once("close", () => { clearTimeout(wait); strangers.delete(socket); });
    if (strangers.size <= HELLO_CONNS) return;
    const [oldest] = strangers;
    strangers.delete(oldest);
    oldest.destroy();
  });
  http.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const key = req.headers["sec-websocket-key"];
    if (String(req.headers.upgrade ?? "").toLowerCase() !== "websocket" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    serveConn(socket, head, server, tokenOk, track, () => strangers.delete(socket), conns);
  });
  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, HOST, () => {
      const { port } = http.address();
      resolve({ host: HOST, port, token, someoneThere, close: () => { http.close(); for (const socket of sockets) socket.destroy(); } });
    });
  });
}
