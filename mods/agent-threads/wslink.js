// agent-threads: the window's one connection to this computer's session server, over its
// WebSocket (server/ws.js), for local panes when the beta switch is on (settings serverLocal).
// main.js keeps it in the window's state (budget.js windowState) and hands it what it needs:
// info() (the server's host, port and token, starting the server when none runs), connect(url)
// (gpui-kit's WebSocket.connect), sleep(ms) and spawn(fn) (a pane's cx: a Herdr mod has no
// timers of its own), and the reconnect schedule.
//
// What gpui-kit's WebSocket does (measured on Herdr 0.1.18) sets how this is written:
// - A write's promise settles about 60 ms after the reply is already there, so no write is
//   awaited: a request is sent, and its reply is matched by id when the reader reads it.
// - The ninth message that comes with no read waiting closes the connection, so one reader loop
//   always has a read waiting, at most IN_FLIGHT requests are out at once, and the server sends
//   at most CREDITS pushes before an ack (each push is acknowledged as soon as it is read).
// - Nothing reconnects by itself. A connection that drops is opened again after BACKOFF (250 ms,
//   1 s, 2 s, 5 s, 10 s), with the server started again if it is gone, and every subscription is
//   sent again with its pane's cursor, so nothing written meanwhile is lost. Once the schedule
//   runs out the link is down, and each subscriber hears lost(): its pane reads with the local
//   reader again.
// - While the window rests (rest(true): Herdr says it is not on screen), pushes are still read,
//   since a read must always be waiting, but they are held, neither given to their panes nor
//   acknowledged. The server sends no more once its credits are used, and a subscription's next
//   push carries everything since the last one it sent (server/index.js take), so on waking
//   (rest(false)) the held pushes go to their panes in order, one ack goes out, and the rest of
//   what changed meanwhile comes as one push. Held pushes of a connection that dropped are
//   stale: the subscriptions are sent again with each pane's cursor.
// - hello's reply says what the server can do (its capabilities, each op by name; a server from
//   before them has an ops list only). cancel(owner) ends the requests a pane has out when it
//   closes: those not sent yet fail here, and those sent are named to the server with cancel,
//   when it has that op, so they stop taking one of the IN_FLIGHT places. A cancel has a reply
//   of its own, so it takes one of those places itself until it is answered, and waits for one
//   when all are taken: the server never owes more than IN_FLIGHT replies. A server without
//   the op is sent nothing, and the requests end by themselves as before.
// No timer functions here: the module loads in Herdr (test/server-terminal.test.js).
import { CREDITS, V, capsOf } from "./server/protocol.js";

export const BACKOFF = [250, 1000, 2000, 5000, 10000];
export const IN_FLIGHT = 3;

const lostError = () => Object.assign(new Error("The connection to this computer's session server was lost"), { lost: true });
const cancelledError = () => Object.assign(new Error("The request was cancelled"), { code: "cancelled", retry: "no" });

export class WsLink {
  constructor({ info, connect, sleep, spawn, backoff = BACKOFF }) {
    Object.assign(this, { info, connect, sleep, spawn, backoff });
    // new, opening, up, retrying or down.
    this.state = "new";
    this.sock = null;
    this.ids = 0;
    this.pending = new Map();
    this.queue = [];
    this.out = 0;
    // Subscribers by key (a pane): { addr, cursor(), push(msg), lost(), id: the server's }.
    this.subs = new Map();
    this.waiters = [];
    this.downAt = null;
    // While the window rests: the pushes read and held, and the socket they came on.
    this.resting = false;
    this.held = [];
    this.heldSock = null;
    // For the debug report: every push held so far, and the last rest's count and end.
    this.heldAll = 0;
    this.lastRest = null;
    // What the server said it can do, by op name (hello's capabilities, else its ops list as
    // revision 1): of the connection that is up, null before the first hello.
    this.caps = null;
  }

  // Whether the server has op: only an op its hello listed is ever sent beyond the ones every
  // server has had.
  can(op) { return Boolean(this.caps && Object.hasOwn(this.caps, op)); }

  // Opens the connection once; ready() then resolves to whether it is up.
  start() {
    if (this.state !== "new") return this.ready();
    this.state = "opening";
    this.spawn(async () => {
      const ok = await this.open().catch(() => false);
      if (this.state !== "opening") return;
      this.settle(ok ? "up" : "down");
    });
    return this.ready();
  }
  // true once up, false once down; waits while opening or retrying.
  ready() {
    if (this.state === "up") return Promise.resolve(true);
    if (this.state === "down") return Promise.resolve(false);
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  get up() { return this.state === "up"; }
  settle(state) {
    this.state = state;
    if (state === "down") {
      this.downAt = Date.now();
      for (const sub of this.subs.values()) { try { sub.lost(); } catch { /* the pane's */ } }
    }
    for (const w of this.waiters.splice(0)) w(state === "up");
  }

  // A connection: the server's info, the socket, its reader, then hello with the token.
  async open() {
    const info = await this.info();
    if (!info || this.state === "down") return false;
    const sock = await this.connect(`ws://${info.host}:${info.port}/`).catch(() => null);
    if (!sock) return false;
    if (this.state === "down") { try { sock.close(); } catch { /* closed */ } return false; }
    this.sock = sock;
    this.spawn(() => this.reader(sock));
    const h = await this.request("hello", { token: info.token }).catch(() => null);
    if (h?.v === V && this.sock === sock) {
      this.caps = capsOf(h);
      // methods: what this server's hello names beyond its first ops (remote.js helloMethods).
      this.methods = h.methods ?? null;
      return true;
    }
    this.drop(sock, false);
    return false;
  }

  // One read always waiting, for as long as the socket lives.
  async reader(sock) {
    for (;;) {
      let text;
      try { text = await sock.read(); } catch { break; }
      if (this.sock !== sock) return;
      this.take(text, sock);
    }
    this.drop(sock, true);
  }
  take(text, sock) {
    let m = null;
    try { m = JSON.parse(typeof text === "string" ? text : String(text)); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.push != null) {
      if (this.resting) {
        if (this.heldSock !== sock) { this.held = []; this.heldSock = sock; }
        this.held.push(m);
        this.heldAll++;
        return;
      }
      // Read: acknowledged at once, so the server may send the next.
      this.put(sock, { v: V, op: "ack", upto: m.push });
      this.give(m);
      return;
    }
    const p = m.id != null ? this.pending.get(m.id) : null;
    if (!p) return;
    this.pending.delete(m.id);
    this.out--;
    if (m.error) p.reject(Object.assign(new Error(`This computer's session server said ${m.error.code}: ${m.error.message}`), { code: m.error.code, retry: m.error.retry ?? null }));
    else {
      // Before any later message is read: a subscribe's id, so its first push finds it.
      try { p.onOk?.(m.ok); } catch { /* the caller's */ }
      p.resolve(m.ok);
    }
    this.pump();
  }
  give(m) {
    const sub = [...this.subs.values()].find((x) => x.id === m.sub);
    if (sub) { try { sub.push(m); } catch { /* the pane's */ } }
  }
  // The window rests (true) or is on screen again (false).
  rest(on) {
    on = Boolean(on);
    if (on === this.resting) return;
    this.resting = on;
    if (on) return;
    const held = this.held;
    const sock = this.heldSock;
    this.held = [];
    this.heldSock = null;
    this.lastRest = { held: held.length, at: Date.now() };
    if (!held.length || !sock || sock !== this.sock) return;
    for (const m of held) this.give(m);
    this.put(sock, { v: V, op: "ack", upto: held[held.length - 1].push });
  }
  // A write, never awaited; false when the socket refuses it (closed).
  put(sock, msg) {
    try {
      const w = sock.write(JSON.stringify(msg));
      if (w && typeof w.catch === "function") w.catch(() => {});
      return true;
    } catch { return false; }
  }

  // One request: its ok, or a throw (an error reply, with its code and retry; a lost
  // connection, lost). onOk(ok) runs as the reply is read, before the next message is. owner:
  // whose request it is (a pane), for cancel.
  request(op, fields = {}, onOk = null, owner = null) {
    if (!this.sock || this.state === "down") return Promise.reject(lostError());
    return new Promise((resolve, reject) => {
      this.queue.push({ msg: { id: ++this.ids, op, v: V, ...fields }, resolve, reject, onOk, owner, sock: this.sock });
      this.pump();
    });
  }
  // Ends owner's requests: one not sent yet fails here with the code cancelled; one already
  // sent is named to the server, which answers it cancelled (a server with no cancel op is
  // told nothing, and the request ends when it would have). How many it ended or named.
  cancel(owner) {
    if (owner == null) return 0;
    let n = 0;
    const waiting = this.queue.filter((q) => q.owner === owner);
    this.queue = this.queue.filter((q) => q.owner !== owner);
    for (const q of waiting) { q.reject(cancelledError()); n++; }
    if (!this.sock || !this.can("cancel")) return n;
    const named = [];
    for (const q of this.pending.values()) {
      if (q.owner !== owner || q.sock !== this.sock || q.cancelling) continue;
      q.cancelling = true;
      // The server answers a cancel too, so it goes out as a request does, in one of the
      // IN_FLIGHT places and ahead of what waits: more replies than that are never owed.
      named.push({ msg: { id: ++this.ids, op: "cancel", v: V, target: q.msg.id }, resolve() {}, reject() {}, onOk: null, owner: null, sock: this.sock, target: q.msg.id });
      n++;
    }
    this.queue.unshift(...named);
    this.pump();
    return n;
  }
  pump() {
    while (this.out < IN_FLIGHT && this.queue.length) {
      const q = this.queue.shift();
      if (q.sock !== this.sock) { q.reject(lostError()); continue; }
      // A cancel whose request was answered while it waited for a place has nothing to end.
      if (q.target != null && !this.pending.has(q.target)) continue;
      this.pending.set(q.msg.id, q);
      this.out++;
      if (!this.put(q.sock, q.msg)) { this.drop(q.sock, true); return; }
    }
  }

  // The socket is gone: every request out fails, and an up link tries again (retry).
  drop(sock, retry) {
    if (this.sock !== sock) return;
    this.sock = null;
    try { sock.close(); } catch { /* closed */ }
    const failed = [...this.pending.values(), ...this.queue];
    this.pending.clear();
    this.queue = [];
    this.out = 0;
    for (const sub of this.subs.values()) sub.id = null;
    for (const q of failed) q.reject(lostError());
    if (retry && this.state === "up") {
      this.state = "retrying";
      this.spawn(() => this.retry());
    }
  }
  async retry() {
    for (const ms of this.backoff) {
      await this.sleep(ms);
      if (this.state !== "retrying") return;
      if (!(await this.open().catch(() => false))) continue;
      if (this.state !== "retrying") return;
      const sock = this.sock;
      for (const [key, sub] of this.subs) await this.subscribeNow(key, sub);
      if (this.sock !== sock) continue;
      this.settle("up");
      return;
    }
    if (this.state === "retrying") this.settle("down");
  }

  // Follows one session for key (a pane), replacing what it followed before.
  subscribe(key, sub) {
    this.unsubscribe(key);
    this.subs.set(key, { ...sub, id: null });
    if (this.up) this.subscribeNow(key, this.subs.get(key));
  }
  async subscribeNow(key, sub) {
    const mine = () => this.subs.get(key) === sub;
    const r = await this.request("subscribe", { ...sub.addr, cursor: sub.cursor() ?? null, credits: CREDITS }, (ok) => { if (mine()) sub.id = ok.sub; }).catch(() => null);
    if (r && !mine()) this.request("unsubscribe", { sub: r.sub }).catch(() => {});
  }
  // Whether the server holds key's subscription now: up, and the subscribe was answered with an
  // id on this socket. One still out, or one the server refused, is not followed.
  following(key) { return this.up && this.subs.get(key)?.id != null; }
  unsubscribe(key) {
    const sub = this.subs.get(key);
    if (!sub) return;
    this.subs.delete(key);
    // An id is on the current socket (drop clears them), so the server hears it while the link
    // restores the other subscriptions too.
    if (sub.id != null) this.request("unsubscribe", { sub: sub.id }).catch(() => {});
  }

  // Closes it for good (the window let it go).
  close() {
    const sock = this.sock;
    this.state = "down";
    this.subs.clear();
    this.held = [];
    this.heldSock = null;
    if (sock) this.drop(sock, false);
    for (const w of this.waiters.splice(0)) w(false);
  }
}
